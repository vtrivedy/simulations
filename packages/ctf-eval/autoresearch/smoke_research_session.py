#!/usr/bin/env python3
"""End-to-end Mode A GAR autoresearch smoke test for Banner Run v2.

Runs a scripted researcher through:
  LocalBox + Broker + real ``python3 -m ar_harness.box.ar`` CLI subprocesses:
    ar budget -> ar check (starter) -> ar run starter_v1 -> ar eval starter_v1
    -> ar watch starter_v1 -> upgrade team/controller.js -> ar check (upgraded)
    -> ar run tactical_v2 -> ar eval tactical_v2 -> ar submit -> ar finalize
    -> post-freeze disjoint private grading (grade_private)

Proves measurable public + private score & Bradley-Terry Elo lift and 100%
ar_harness compliance.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any

HERE = Path(__file__).resolve().parent
EVAL_PKG_ROOT = HERE.parent
REPO_ROOT = EVAL_PKG_ROOT.parent.parent
AR_HARNESS_ROOT = REPO_ROOT / "packages" / "ar-harness"

if str(AR_HARNESS_ROOT) not in sys.path:
    sys.path.insert(0, str(AR_HARNESS_ROOT))
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from ar_harness import budget as budgets
from ar_harness import rulebook_check, transport, workspace
from ar_harness.broker import Broker
from backend import BannerRunBackend


def _load_upgraded_controller_code() -> tuple[str, list[str]]:
    """Load the calibrated adaptive_tactician controller via Node 22 for the scripted upgrade step."""
    script = (
        "import('./packages/ctf-eval/src/baselines.ts').then(m => {"
        "  const b = m.BASELINE_BY_ID.adaptive_tactician;"
        "  console.log(JSON.stringify({ code: b.code, kits: b.kits }));"
        "});"
    )
    proc = subprocess.run(
        ["node", "-e", script],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        check=True,
    )
    data = json.loads(proc.stdout)
    return str(data["code"]), list(data["kits"])


def _run_ar_cli(ar_root: Path, ws_dir: Path, *args: str) -> dict[str, Any]:
    env = dict(os.environ)
    env["AR_ROOT"] = str(ar_root)
    env["AR_WORKSPACE"] = str(ws_dir)
    existing_pp = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{AR_HARNESS_ROOT}:{existing_pp}" if existing_pp else str(AR_HARNESS_ROOT)
    proc = subprocess.run(
        [sys.executable, "-m", "ar_harness.box.ar", *args],
        env=env,
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    try:
        parsed = json.loads(proc.stdout)
    except ValueError as exc:
        raise RuntimeError(
            f"ar {' '.join(args)} produced non-JSON output (rc={proc.returncode}): stdout={proc.stdout!r} stderr={proc.stderr!r}"
        ) from exc
    if proc.returncode != 0 or "error" in parsed:
        raise RuntimeError(f"ar {' '.join(args)} failed (rc={proc.returncode}): {json.dumps(parsed)}")
    return parsed


def run_smoke_session() -> dict[str, Any]:
    # 1. Verify contract & rulebook offline first
    contract_check = rulebook_check.validate_contract(HERE / "game_rules", HERE / "benchmark.json")
    assert contract_check["ok"], f"Rulebook/contract validation failed: {contract_check}"

    game_rules = {
        p.name: p.read_text(encoding="utf-8")
        for p in sorted((HERE / "game_rules").glob("*.md"))
    }
    starter_code = (HERE / "starter" / "team" / "controller.js").read_text(encoding="utf-8")
    starter_train_cfg = (HERE / "starter" / "configs" / "train.json").read_text(encoding="utf-8")
    starter_smoke_cfg = (HERE / "starter" / "configs" / "smoke.json").read_text(encoding="utf-8")
    instructions = (HERE / "brief.md").read_text(encoding="utf-8")

    with tempfile.TemporaryDirectory(prefix="ctf-mode-a-smoke-") as tmp:
        root = Path(tmp)
        ws_dir = root / "workspace"
        session_dir = root / "session"
        ar_dir = root / "ar"

        manifest = workspace.stage_workspace(
            ws_dir,
            instructions=instructions,
            game_rules=game_rules,
            engine_files={"README.txt": "Banner Run v2 deterministic 6v6 CTF engine (48x24, 120 beats).\n"},
            team_files={"controller.js": starter_code},
            config_files={
                "train.json": starter_train_cfg,
                "smoke.json": starter_smoke_cfg,
            },
            notes="# Researcher Lab Notes\n",
        )

        backend = BannerRunBackend(
            root / "backend",
            ws_dir,
            budget_mode=budgets.SECONDS,
            total_budget=240.0,
            min_run_seconds=5.0,
        )
        stop_event = threading.Event()
        try:
            brk = Broker(
                session_dir,
                backend,
                manifest,
                config={
                    "workspace_dir": ws_dir,
                    "variant": "recipe",
                    "default_config": "configs/train.json",
                    "allowed_configs": ("configs/train.json", "configs/smoke.json"),
                    "deadline": time.time() + 1800.0,
                    "use_budget": False,
                },
            )
            box = transport.LocalBox(
                ar_dir,
                workspace_root=ws_dir,
                box_config={
                    "variant": "recipe",
                    "editable": manifest["editable"],
                    "configs": ["configs/train.json", "configs/smoke.json"],
                },
            )

            server = threading.Thread(
                target=transport.serve_loop,
                args=(box, brk, stop_event),
                kwargs={"poll_interval": 0.02},
                daemon=True,
            )
            server.start()

            # Step 1: ar budget
            budget_before = _run_ar_cli(ar_dir, ws_dir, "budget")

            # Step 2: ar check (starter)
            check_starter = _run_ar_cli(ar_dir, ws_dir, "check", "--config", "configs/smoke.json")
            assert check_starter["ok"] and check_starter["faults"] == 0

            # Step 3: ar run + ar eval (starter)
            run_starter = _run_ar_cli(
                ar_dir, ws_dir, "run", "starter_v1", "--seconds", "40", "--config", "configs/smoke.json", "--seed", "1"
            )
            eval_starter = _run_ar_cli(ar_dir, ws_dir, "eval", "starter_v1")

            # Step 4: ar watch (observe why starter failed!)
            watch_starter = _run_ar_cli(ar_dir, ws_dir, "watch", "starter_v1")
            assert len(watch_starter.get("diagnostics", [])) > 0, "Expected diagnostics in ar watch"

            # Step 5: Upgrade team/controller.js & configs based on watch diagnostics
            upgraded_code, upgraded_kits = _load_upgraded_controller_code()
            (ws_dir / "team" / "controller.js").write_text(upgraded_code, encoding="utf-8")
            upgraded_cfg = {
                "kits": upgraded_kits,
                "practice_seeds_per_opponent": 1,
                "params": {"aggression": 0.85, "relay_min_advance": 5, "smoke_on_grab": True},
            }
            (ws_dir / "configs" / "train.json").write_text(json.dumps(upgraded_cfg, indent=2) + "\n", encoding="utf-8")
            (ws_dir / "configs" / "smoke.json").write_text(json.dumps(upgraded_cfg, indent=2) + "\n", encoding="utf-8")

            # Step 6: ar check (upgraded)
            check_upgraded = _run_ar_cli(ar_dir, ws_dir, "check", "--config", "configs/smoke.json")
            assert check_upgraded["ok"] and check_upgraded["faults"] == 0

            # Step 7: ar run + ar eval (upgraded)
            run_upgraded = _run_ar_cli(
                ar_dir, ws_dir, "run", "tactical_v2", "--seconds", "40", "--config", "configs/smoke.json", "--seed", "2"
            )
            eval_upgraded = _run_ar_cli(ar_dir, ws_dir, "eval", "tactical_v2")
            watch_upgraded = _run_ar_cli(ar_dir, ws_dir, "watch", "tactical_v2")

            # Step 8: ar submit + ar finalize
            submit_reply = _run_ar_cli(
                ar_dir,
                ws_dir,
                "submit",
                "--note",
                "Upgraded starter to full-kit tactical controller (chasm routing, beacons, smoke, bola, relay throws)",
            )
            finalize_reply = _run_ar_cli(ar_dir, ws_dir, "finalize")
            assert finalize_reply["finalized"] is True

            stop_event.set()
            server.join(timeout=2.0)

            # Verify handoff volume integrity and read-only workspace integrity
            collected = backend.volume.collect("tactical_v2", root / "collected_tactical_v2")
            assert "metrics.json" in collected and "controller.js" in collected
            workspace.verify_readonly_files(ws_dir, manifest)

            # Step 9: Post-freeze disjoint private grading comparing starter vs submitted upgraded controller
            starter_kits = json.loads(starter_train_cfg)["kits"]
            sub_dir = session_dir / submit_reply["submitted"]["path"] / "files"
            sub_code = (sub_dir / "team" / "controller.js").read_text(encoding="utf-8")
            sub_kits = json.loads((sub_dir / "configs" / "train.json").read_text(encoding="utf-8"))["kits"]

            private_grade = backend.grade_private(
                {
                    "starter_candidate": {"code": starter_code, "kits": starter_kits},
                    "submitted_candidate": {"code": sub_code, "kits": sub_kits},
                },
                seed_count=3,
            )

            starter_pub = float(eval_starter["score_0_100"])
            upgraded_pub = float(eval_upgraded["score_0_100"])
            starter_priv = private_grade["candidates"]["starter_candidate"]
            upgraded_priv = private_grade["candidates"]["submitted_candidate"]

            public_lift = round(upgraded_pub - starter_pub, 2)
            private_score_lift = round(upgraded_priv["score_0_100"] - starter_priv["score_0_100"], 2)
            private_elo_lift = round(upgraded_priv["elo"] - starter_priv["elo"], 2)

            assert public_lift > 10.0, f"Expected public score lift > 10, got {public_lift}"
            assert private_score_lift > 10.0, f"Expected private score lift > 10, got {private_score_lift}"
            assert private_elo_lift > 50.0, f"Expected private Elo lift > 50, got {private_elo_lift}"
            assert upgraded_priv["faults"] == 0, f"Submitted controller had faults: {upgraded_priv['faults']}"

            return {
                "ok": True,
                "contract_ok": contract_check["ok"],
                "budget_before_seconds": budget_before.get("budget_seconds"),
                "budget_after": backend.budget(),
                "starter": {
                    "public_eval_score": starter_pub,
                    "diagnostics_count": len(watch_starter.get("diagnostics", [])),
                    "private_score_0_100": starter_priv["score_0_100"],
                    "private_ci_95": starter_priv["ci_95"],
                    "private_elo": starter_priv["elo"],
                    "faults": starter_priv["faults"],
                },
                "upgraded": {
                    "public_eval_score": upgraded_pub,
                    "diagnostics": watch_upgraded.get("diagnostics", []),
                    "private_score_0_100": upgraded_priv["score_0_100"],
                    "private_ci_95": upgraded_priv["ci_95"],
                    "private_elo": upgraded_priv["elo"],
                    "verb_telemetry": upgraded_priv["verb_telemetry"],
                    "faults": upgraded_priv["faults"],
                },
                "lift": {
                    "public_score_delta": public_lift,
                    "private_score_delta": private_score_lift,
                    "private_elo_delta": private_elo_lift,
                },
                "private_bank_sha256": private_grade["private_bank_sha256"],
                "private_ladder_elos": private_grade["elos"],
                "submission_sha": submit_reply["submitted"]["bundle_sha"],
                "handoff_files": sorted(collected.keys()),
            }
        finally:
            stop_event.set()
            backend.close()


if __name__ == "__main__":
    summary = run_smoke_session()
    print(json.dumps(summary, indent=2, sort_keys=True))
