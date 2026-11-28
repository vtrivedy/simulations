"""ALCHEMY experiment orchestrator & Markdown report generator (runs all jobs on Modal).

Supports:
  - 50-seed scripted baseline sweeps across all 4 policies (`random`, `wiki_truster`,
    `systematic_scientist`, `automated_master`) including Track B Gen 1 -> Gen 2 knowledge transfer
  - Real GPT-6-Luna Solo Discovery + Sandboxed JS Code-as-Action + Gen 1 -> Gen 2 Transfer on Modal
  - Resume-skip of already-OK summary.json outputs & bounded concurrency (--max-parallel 2 --max-containers 5)
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parent.parent
MODAL_SCRIPT = str(REPO / "modal_runner" / "alchemy_modal.py")

SWEEP_POLICIES = [
    ("random", "random", False),
    ("wiki_truster", "wiki_truster", False),
    ("systematic_scientist", "systematic_scientist", False),
    ("automated_master_transfer", "automated_master", True),
]

EVAL_ARMS = [
    ("luna_solo_transfer", False, False, True),   # Gen 1 -> Gen 2 solo with myths enabled
    ("luna_no_myths", False, True, False),        # Gen 1 solo without Archivist myths (ablation)
]


def _summary_is_ok(path: Path) -> bool:
    if not path.is_file():
        return False
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return bool(data.get("allOk")) and bool(data.get("allInvariantsPassed"))
    except Exception:
        return False


def _launch_batch(jobs: list[tuple[str, list[str], Path]], max_parallel: int) -> list[tuple[str, int]]:
    failures: list[tuple[str, int]] = []
    pending = list(jobs)
    while pending:
        chunk = pending[:max_parallel]
        pending = pending[max_parallel:]
        procs: list[tuple[str, subprocess.Popen[str]]] = []
        for label, cmd, out_dir in chunk:
            if _summary_is_ok(out_dir / "summary.json"):
                print(f"skip-ok {label}", flush=True)
                continue
            print(f"launched {label}", flush=True)
            procs.append((label, subprocess.Popen(cmd, cwd=str(REPO))))
        for label, p in procs:
            rc = p.wait()
            print(f"done {label} rc={rc}", flush=True)
            if rc != 0:
                failures.append((label, rc))
    return failures


def run_experiments(args: argparse.Namespace) -> int:
    root = Path(args.root)
    kinds = {x.strip() for x in args.kinds.split(",") if x.strip()}
    jobs: list[tuple[str, list[str], Path]] = []

    if "sweep" in kinds:
        for label, policy, is_transfer in SWEEP_POLICIES:
            out_dir = root / f"sweep_{label}"
            cmd = [
                "modal", "run", MODAL_SCRIPT,
                "--task", "sweep",
                "--policy", policy,
                "--num-seeds", str(args.sweep_seeds),
                "--out-dir", str(out_dir),
            ]
            if is_transfer:
                cmd.append("--transfer")
            jobs.append((f"sweep/{label}", cmd, out_dir))

    if "eval" in kinds:
        for label, is_lab, no_myths, is_transfer in EVAL_ARMS:
            out_dir = root / f"eval_{label}"
            cmd = [
                "modal", "run", MODAL_SCRIPT,
                "--task", "transfer" if is_transfer else "eval",
                "--seeds", args.luna_seeds,
                "--reasoning-effort", args.effort,
                "--max-containers", str(args.max_containers),
                "--out-dir", str(out_dir),
            ]
            if is_lab:
                cmd.append("--multi-agent-lab")
            if no_myths:
                cmd.append("--no-myths")
            jobs.append((f"eval/{label}", cmd, out_dir))

    failures = _launch_batch(jobs, max(1, args.max_parallel))
    generate_report(root, Path(args.out), args.title, Path(args.findings) if args.findings else None)
    return 1 if failures else 0


def _fmt_ci(agg: dict[str, Any], key: str, digits: int = 1) -> str:
    s = agg.get(key)
    if not isinstance(s, dict) or not s.get("n"):
        return "—"
    return f"{float(s['mean']):.{digits}f} ± {float(s['ci95HalfWidth']):.{digits}f}"


def generate_report(root: Path, out_path: Path, title: str, findings_path: Path | None = None) -> None:
    lines: list[str] = [f"# {title}", "", "> Auto-generated from raw Modal `summary.json` outputs (mean ± 95% Student-t CI).", ""]
    if findings_path and findings_path.is_file():
        lines.extend([f"> Narrative analysis: `{findings_path.name}`", ""])

    sweep_rows = []
    transfer_rows = []
    for label, _, is_transfer in SWEEP_POLICIES:
        sf = root / f"sweep_{label}" / "summary.json"
        if not sf.is_file():
            continue
        d = json.loads(sf.read_text(encoding="utf-8"))
        n = len(d.get("runs", []))
        inv = "PASS" if d.get("allInvariantsPassed") else "FAIL"
        if is_transfer:
            for gen_label, agg_key in [(f"{label} (Gen 1)", "aggregateGen1"), (f"{label} (Gen 2)", "aggregateGen2")]:
                a = d.get(agg_key, {})
                sweep_rows.append(
                    f"| `{gen_label}` | {n} | {_fmt_ci(a, 'alchemyScore')} | {_fmt_ci(a, 'peakRolling15tValue', 0)} | "
                    f"{_fmt_ci(a, 'lawsVerified')} | {_fmt_ci(a, 'mythsRefuted', 2)} | {_fmt_ci(a, 'blowoutCount', 2)} | "
                    f"{_fmt_ci(a, 'tier4Produced', 2)} | {_fmt_ci(a, 'automatonActionsExecuted', 0)} | {inv} |"
                )
            at = d.get("aggregateTransfer", {})
            transfer_rows.append(
                f"| `{label}` (scripted) | {n} | {_fmt_ci(at, 'gen1Score')} | {_fmt_ci(at, 'gen2Score')} | "
                f"{_fmt_ci(at, 'scoreDelta')} | {_fmt_ci(at, 'peakRateDelta', 0)} | {_fmt_ci(at, 'peakRateRatio', 2)}× | "
                f"{_fmt_ci(at, 'blowoutsAvoided', 2)} | {_fmt_ci(at, 'gen1FieldGuideChars', 0)} |"
            )
        else:
            a = d.get("aggregate", {})
            sweep_rows.append(
                f"| `{label}` | {n} | {_fmt_ci(a, 'alchemyScore')} | {_fmt_ci(a, 'peakRolling15tValue', 0)} | "
                f"{_fmt_ci(a, 'lawsVerified')} | {_fmt_ci(a, 'mythsRefuted', 2)} | {_fmt_ci(a, 'blowoutCount', 2)} | "
                f"{_fmt_ci(a, 'tier4Produced', 2)} | {_fmt_ci(a, 'automatonActionsExecuted', 0)} | {inv} |"
            )

    if sweep_rows:
        lines.append("## Scripted Baselines (Modal Sweep)")
        lines.append("| Policy | N | Alchemy Score | Peak 15t Value | Laws /12 | Myths /2 | Blowouts | T4 Elixirs | Auto Acts | Invariants |")
        lines.append("|---|---:|---:|---:|---:|---:|---:|---:|---:|---|")
        lines.extend(sweep_rows)
        lines.append("")

    eval_rows = []
    for label, _, _, is_transfer in EVAL_ARMS:
        ef = root / f"eval_{label}" / "summary.json"
        if not ef.is_file():
            continue
        d = json.loads(ef.read_text(encoding="utf-8"))
        runs = d.get("runs", [])
        n = len(runs)
        inv = "PASS" if d.get("allInvariantsPassed") else "FAIL"
        if is_transfer:
            for gen_key, gen_label, agg_key in [("gen1", f"{label} (Gen 1)", "aggregateGen1"), ("gen2", f"{label} (Gen 2)", "aggregateGen2")]:
                a = d.get(agg_key, {})
                turns = sum(int(((r.get(gen_key) or {}).get("harnessTelemetry") or {}).get("totalTurns", 0)) for r in runs)
                fb = sum(int(((r.get(gen_key) or {}).get("harnessTelemetry") or {}).get("fallbackTurns", 0)) for r in runs)
                eval_rows.append(
                    f"| `{gen_label}` | {n} | {_fmt_ci(a, 'alchemyScore')} | {_fmt_ci(a, 'peakRolling15tValue', 0)} | "
                    f"{_fmt_ci(a, 'lawsVerified')} | {_fmt_ci(a, 'mythsRefuted', 2)} | {_fmt_ci(a, 'blowoutCount', 2)} | "
                    f"{_fmt_ci(a, 'tier4Produced', 2)} | {_fmt_ci(a, 'automatonActionsExecuted', 0)} | {turns} ({fb} fb) | {inv} |"
                )
            at = d.get("aggregateTransfer", {})
            transfer_rows.append(
                f"| `{label}` (GPT-6-Luna) | {n} | {_fmt_ci(at, 'gen1Score')} | {_fmt_ci(at, 'gen2Score')} | "
                f"{_fmt_ci(at, 'scoreDelta')} | {_fmt_ci(at, 'peakRateDelta', 0)} | {_fmt_ci(at, 'peakRateRatio', 2)}× | "
                f"{_fmt_ci(at, 'blowoutsAvoided', 2)} | {_fmt_ci(at, 'gen1FieldGuideChars', 0)} |"
            )
        else:
            a = d.get("aggregate", {})
            turns = sum(int((r.get("harnessTelemetry") or {}).get("totalTurns", 0)) for r in runs)
            fb = sum(int((r.get("harnessTelemetry") or {}).get("fallbackTurns", 0)) for r in runs)
            eval_rows.append(
                f"| `{label}` | {n} | {_fmt_ci(a, 'alchemyScore')} | {_fmt_ci(a, 'peakRolling15tValue', 0)} | "
                f"{_fmt_ci(a, 'lawsVerified')} | {_fmt_ci(a, 'mythsRefuted', 2)} | {_fmt_ci(a, 'blowoutCount', 2)} | "
                f"{_fmt_ci(a, 'tier4Produced', 2)} | {_fmt_ci(a, 'automatonActionsExecuted', 0)} | {turns} ({fb} fb) | {inv} |"
            )

    if eval_rows:
        lines.append("## Real GPT-6-Luna Evaluations (Modal)")
        lines.append("| Arm | N | Alchemy Score | Peak 15t Value | Laws /12 | Myths /2 | Blowouts | T4 Elixirs | Auto Acts | Luna Turns | Invariants |")
        lines.append("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|")
        lines.extend(eval_rows)
        lines.append("")

    if transfer_rows:
        lines.append("## Track B — Generational Knowledge Transfer (`Gen 1 → Gen 2`, Paired Same-Seed)")
        lines.append("| Agent | Paired Seeds | Gen 1 Score | Gen 2 Score | Score Delta | Peak 15t Delta | Peak Ratio | Blowouts Avoided | Guide Chars |")
        lines.append("|---|---:|---:|---:|---:|---:|---:|---:|---:|")
        lines.extend(transfer_rows)
        lines.append("")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")
    print(f"Wrote ALCHEMY report to {out_path}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default="runs/alchemy/exp_v1_0")
    ap.add_argument("--out", default="docs/alchemy-experiments-report.md")
    ap.add_argument("--title", default="ALCHEMY v1.0 Experiments Report")
    ap.add_argument("--findings", default="docs/alchemy-experiments-findings.md")
    sub = ap.add_subparsers(dest="cmd", required=True)

    r = sub.add_parser("run")
    r.add_argument("--kinds", default="sweep,eval")
    r.add_argument("--sweep-seeds", type=int, default=50)
    r.add_argument("--luna-seeds", default="1,2,3,4,5,6,7,8,9,10")
    r.add_argument("--effort", default="medium")
    r.add_argument("--max-parallel", type=int, default=2)
    r.add_argument("--max-containers", type=int, default=5)

    sub.add_parser("report")
    args = ap.parse_args()
    if args.cmd == "report":
        generate_report(Path(args.root), Path(args.out), args.title, Path(args.findings) if args.findings else None)
    else:
        sys.exit(run_experiments(args))


if __name__ == "__main__":
    main()
