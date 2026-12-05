"""CLI entry point for ``python -m ar_harness``: status, check-rulebook, verify-release, tournament, demo."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
import tempfile
import time
from typing import Any

from ar_harness import (
    broker as broker_mod,
    budget as budget_mod,
    policy,
    rulebook_check,
    tournament,
    transport,
    workspace,
)
from ar_harness.ledger import ComputeLedger


def cmd_status(args: argparse.Namespace) -> int:
    session_dir = Path(args.session).resolve()
    out: dict[str, Any] = {"session": str(session_dir)}
    session_file = session_dir / "session.json"
    if session_file.is_file():
        out["session_state"] = json.loads(session_file.read_text(encoding="utf-8"))
    pause_file = session_dir / "pause.json"
    if pause_file.is_file():
        out["pause_state"] = json.loads(pause_file.read_text(encoding="utf-8"))
    ledger_candidates = [
        session_dir / "ledger.sqlite3",
        session_dir / "backend" / "ledger.sqlite3",
        session_dir / "research" / "ledger.sqlite3",
    ]
    for db in ledger_candidates:
        if db.is_file():
            with ComputeLedger(db) as led:
                out["budget"] = led.budget()
                out["jobs"] = led.list_jobs()
                out["submissions"] = led.list_submissions()
                out["milestones"] = led.list_milestones()
            break
    print(json.dumps(out, indent=2, sort_keys=True))
    return 0


def cmd_check_rulebook(args: argparse.Namespace) -> int:
    result = rulebook_check.validate_contract(args.rules_dir, args.benchmark)
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0 if result["ok"] else 1


def cmd_verify_release(args: argparse.Namespace) -> int:
    try:
        record = policy.verify_release(
            args.release,
            source_paths=args.source or None,
            code_only=bool(args.code_only),
        )
    except (ValueError, FileNotFoundError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        return 1
    print(json.dumps({"ok": True, "release": record["release"], "sha256": record["sha256"]}, indent=2))
    return 0


def cmd_tournament(args: argparse.Namespace) -> int:
    data = json.loads(Path(args.results).read_text(encoding="utf-8"))
    rows = data["results"] if isinstance(data, dict) and "results" in data else data
    elos = tournament.fit_bradley_terry(rows, anchors=args.anchor or None)
    ranked = sorted(elos.items(), key=lambda kv: (-kv[1], kv[0]))
    out: dict[str, Any] = {
        "elos": elos,
        "leaderboard": [{"entrant": name, "elo": elo} for name, elo in ranked],
    }
    if args.plan_stage_b:
        out["stage_b_pairs"] = [list(p) for p in tournament.plan_stage_b(elos, k_neighbors=args.k_neighbors)]
    print(json.dumps(out, indent=2, sort_keys=True))
    return 0


def cmd_demo(args: argparse.Namespace) -> int:
    """Run a self-contained offline rehearsal of workspace -> broker -> box -> handoff -> tournament."""
    with tempfile.TemporaryDirectory(prefix="ar-harness-demo-") as tmp:
        root = Path(tmp)
        ws_dir = root / "workspace"
        manifest = workspace.stage_workspace(
            ws_dir,
            instructions="Improve team/agent.py and configs/train.json.\n",
            game_rules={"README.md": "# Demo Rules\n\nWin the match cleanly.\n"},
            engine_files={"sim.py": "def step(state): return state\n"},
            team_files={"agent.py": "def act(obs):\n    return 0\n"},
            config_files={
                "train.json": json.dumps({"lr": 0.001, "seed": 1}, indent=2) + "\n",
                "smoke.json": json.dumps({"lr": 0.001, "seed": 1}, indent=2) + "\n",
            },
        )
        backend = broker_mod.FakeBackend(
            root / "backend",
            budget_mode=budget_mod.SECONDS,
            total_budget=100.0,
            min_run_seconds=10.0,
        )
        try:
            brk = broker_mod.Broker(
                root / "session",
                backend,
                manifest,
                config={
                    "workspace_dir": ws_dir,
                    "variant": "recipe",
                    "deadline": time.time() + 3600.0,
                    "use_budget": False,
                },
            )
            box = transport.LocalBox(
                root / "ar",
                workspace_root=ws_dir,
                box_config={"variant": "recipe", "editable": manifest["editable"]},
            )
            payload = {rel: (ws_dir / rel).read_text(encoding="utf-8") for rel in manifest["editable"]}
            run_reply = brk.handle({"op": "run", "name": "demo1", "seconds": 40.0, "files": payload})
            sub_reply = brk.handle({"op": "submit", "files": payload, "note": "demo baseline"})
            fin_reply = brk.handle({"op": "finalize"})
            collected = backend.volume.collect("demo1", root / "collected")
            elos = tournament.fit_bradley_terry(
                [("starter", "demo1", 2.0, 10.0), ("starter", "anchor", 5.0, 10.0), ("demo1", "anchor", 8.0, 10.0)],
                anchors=["anchor"],
            )
            summary = {
                "ok": True,
                "run": {"name": run_reply["name"], "status": run_reply["status"]},
                "budget": brk.handle({"op": "budget"}),
                "submission": sub_reply["submitted"]["bundle_sha"],
                "finalized": fin_reply["finalized"],
                "handoff_verified_files": sorted(collected.keys()),
                "sample_elos": elos,
                "box_alive": box.alive(),
            }
        finally:
            backend.close()
    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="ar-harness", description="Zero-dependency autoresearch harness CLI.")
    sub = p.add_subparsers(dest="command", required=True)

    c = sub.add_parser("status", help="Inspect session state, pause state, and compute ledger")
    c.add_argument("session", help="Path to session directory")
    c.set_defaults(func=cmd_status)

    c = sub.add_parser("check-rulebook", help="Validate game_rules/**/*.md and optional benchmark.json offline")
    c.add_argument("rules_dir", help="Path to game_rules directory")
    c.add_argument("--benchmark", default=None, help="Optional path to benchmark.json")
    c.set_defaults(func=cmd_check_rulebook)

    c = sub.add_parser("verify-release", help="Verify a sealed release and its .harness.json binding")
    c.add_argument("release", help="Path to release directory")
    c.add_argument("--source", action="append", default=[], help="Source path(s) used for identity hashing")
    c.add_argument("--code-only", action="store_true", help="Check code_identity only (.py/.ts/.js)")
    c.set_defaults(func=cmd_verify_release)

    c = sub.add_parser("tournament", help="Fit Bradley-Terry Elo rankings from match results JSON")
    c.add_argument("results", help="Path to JSON file containing match results")
    c.add_argument("--anchor", action="append", default=[], help="Anchor entrant(s) pinned to mean 0 Elo")
    c.add_argument("--plan-stage-b", action="store_true", help="Also emit Stage B nearest-neighbor pairs")
    c.add_argument("--k-neighbors", type=int, default=24)
    c.set_defaults(func=cmd_tournament)

    c = sub.add_parser("demo", help="Run a self-contained offline harness rehearsal")
    c.set_defaults(func=cmd_demo)

    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())
