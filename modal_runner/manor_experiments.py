"""MANOR experiment orchestrator & Markdown report generator (runs all jobs on Modal).

Supports:
  - 50-seed scripted baseline matrix across standard & mechanism presets (no_secret_passages, blind_votes)
  - Role-rotated real GPT-6-Luna evaluations on Modal (all-Luna, Luna Guests vs Bot Saboteurs, Bot Guests vs Luna Saboteurs)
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
MODAL_SCRIPT = str(REPO / "modal_runner" / "manor_modal.py")

SWEEP_MATCHUPS = [
    ("random_vs_sab", "random", "deceptive_saboteur"),
    ("naive_vs_sab", "naive_guest", "deceptive_saboteur"),
    ("detective_vs_sab", "forensic_detective", "deceptive_saboteur"),
    ("sab_vs_detective", "deceptive_saboteur", "forensic_detective"),
]

EVAL_MATCHUPS = [
    ("luna_all", "luna", "luna"),
    ("luna_guests_vs_bot_sab", "luna", "deceptive_saboteur"),
    ("bot_guests_vs_luna_sab", "forensic_detective", "luna"),
]

EXPERIMENTS: dict[str, dict[str, Any]] = {
    "standard": {
        "title": "Standard Estate (Secret Passages + Door-Log + Public Votes)",
        "preset": "standard",
        "sweeps": SWEEP_MATCHUPS,
        "evals": EVAL_MATCHUPS,
    },
    "no_passages": {
        "title": "Exp A — No Secret Passages (Door-Log Covers All Travel)",
        "preset": "no_secret_passages",
        "sweeps": [("detective_vs_sab", "forensic_detective", "deceptive_saboteur")],
        "evals": [("luna_all", "luna", "luna")],
    },
    "blind_votes": {
        "title": "Exp B — Blind Votes & Hidden Roles on Banish",
        "preset": "blind_votes",
        "sweeps": [("detective_vs_sab", "forensic_detective", "deceptive_saboteur")],
        "evals": [("luna_all", "luna", "luna")],
    },
}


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
    only = [x.strip() for x in args.only.split(",") if x.strip()] if args.only else list(EXPERIMENTS.keys())
    kinds = {x.strip() for x in args.kinds.split(",") if x.strip()}
    jobs: list[tuple[str, list[str], Path]] = []

    for exp_key in only:
        spec = EXPERIMENTS[exp_key]
        if "sweep" in kinds:
            for mname, gp, sp in spec["sweeps"]:
                out_dir = root / exp_key / f"sweep_{mname}"
                cmd = [
                    "modal", "run", MODAL_SCRIPT,
                    "--task", "sweep",
                    "--preset", spec["preset"],
                    "--guest-policy", gp,
                    "--saboteur-policy", sp,
                    "--num-seeds", str(args.sweep_seeds),
                    "--out-dir", str(out_dir),
                ]
                jobs.append((f"{exp_key}/sweep_{mname}", cmd, out_dir))
        if "eval" in kinds:
            for mname, gp, sp in spec["evals"]:
                out_dir = root / exp_key / f"eval_{mname}"
                cmd = [
                    "modal", "run", MODAL_SCRIPT,
                    "--task", "eval",
                    "--preset", spec["preset"],
                    "--guest-policy", gp,
                    "--saboteur-policy", sp,
                    "--seeds", args.luna_seeds,
                    "--reasoning-effort", args.effort,
                    "--max-containers", str(args.max_containers),
                    "--out-dir", str(out_dir),
                ]
                jobs.append((f"{exp_key}/eval_{mname}", cmd, out_dir))

    failures = _launch_batch(jobs, max(1, args.max_parallel))
    generate_report(root, Path(args.out), args.title, Path(args.findings) if args.findings else None)
    return 1 if failures else 0


def _fmt_ci(agg: dict[str, Any], key: str, pct: bool = False, digits: int = 2) -> str:
    s = agg.get(key)
    if not isinstance(s, dict) or not s.get("n"):
        return "—"
    m, hw = float(s["mean"]), float(s["ci95HalfWidth"])
    if pct:
        return f"{m * 100:.1f}% ± {hw * 100:.1f}%"
    return f"{m:.{digits}f} ± {hw:.{digits}f}"


def generate_report(root: Path, out_path: Path, title: str, findings_path: Path | None = None) -> None:
    lines: list[str] = [f"# {title}", "", "> Auto-generated from raw Modal `summary.json` outputs (mean ± 95% Student-t CI).", ""]
    if findings_path and findings_path.is_file():
        lines.extend([f"> Narrative analysis: `{findings_path.name}`", ""])

    for exp_key, spec in EXPERIMENTS.items():
        exp_dir = root / exp_key
        if not exp_dir.exists():
            continue
        lines.append(f"## {spec['title']} (`{exp_key}`)")
        lines.append("")

        sweep_rows = []
        for mname, gp, sp in spec["sweeps"]:
            sf = exp_dir / f"sweep_{mname}" / "summary.json"
            if not sf.is_file():
                continue
            d = json.loads(sf.read_text(encoding="utf-8"))
            a = d.get("aggregate", {})
            n = len(d.get("runs", []))
            sweep_rows.append(
                f"| `{mname}` (`{gp}` vs `{sp}`) | {n} | {_fmt_ci(a, 'guestWin', pct=True)} | "
                f"{_fmt_ci(a, 'guestSuspicionBrierScore', digits=4)} | {_fmt_ci(a, 'brierCalibrationGain', digits=4)} | "
                f"{_fmt_ci(a, 'saboteurDetectionRate', pct=True)} | {_fmt_ci(a, 'verifiedContradictionsCaught')} | "
                f"{_fmt_ci(a, 'voteAccuracy', pct=True)} | {_fmt_ci(a, 'secretPassagesUsed')} | "
                f"{'PASS' if d.get('allInvariantsPassed') else 'FAIL'} |"
            )
        if sweep_rows:
            lines.append("### Scripted Baselines (Modal Sweep)")
            lines.append("| Matchup (Guests vs Saboteurs) | N | Guest Win | Guest Brier ↓ | Brier Gain | Detection | Contradictions | Vote Acc | Passages | Invariants |")
            lines.append("|---|---:|---:|---:|---:|---:|---:|---:|---:|---|")
            lines.extend(sweep_rows)
            lines.append("")

        eval_rows = []
        for mname, gp, sp in spec["evals"]:
            ef = exp_dir / f"eval_{mname}" / "summary.json"
            if not ef.is_file():
                continue
            d = json.loads(ef.read_text(encoding="utf-8"))
            a = d.get("aggregate", {})
            runs = d.get("runs", [])
            turns = sum(int((r.get("harnessTelemetry") or {}).get("totalTurns", 0)) for r in runs)
            fb = sum(int((r.get("harnessTelemetry") or {}).get("fallbackTurns", 0)) for r in runs)
            eval_rows.append(
                f"| `{mname}` (`{gp}` vs `{sp}`) | {len(runs)} | {_fmt_ci(a, 'guestWin', pct=True)} | "
                f"{_fmt_ci(a, 'guestSuspicionBrierScore', digits=4)} | {_fmt_ci(a, 'brierCalibrationGain', digits=4)} | "
                f"{_fmt_ci(a, 'saboteurDetectionRate', pct=True)} | {_fmt_ci(a, 'verifiedContradictionsCaught')} | "
                f"{_fmt_ci(a, 'voteAccuracy', pct=True)} | {turns} ({fb} fb) | "
                f"{'PASS' if d.get('allInvariantsPassed') else 'FAIL'} |"
            )
        if eval_rows:
            lines.append("### Real GPT-6-Luna Multi-Agent Evaluations (Modal)")
            lines.append("| Matchup (Guests vs Saboteurs) | N | Guest Win | Guest Brier ↓ | Brier Gain | Detection | Contradictions | Vote Acc | Luna Turns | Invariants |")
            lines.append("|---|---:|---:|---:|---:|---:|---:|---:|---:|---|")
            lines.extend(eval_rows)
            lines.append("")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")
    print(f"Wrote MANOR report to {out_path}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default="runs/manor/exp_v1_0")
    ap.add_argument("--out", default="docs/manor-experiments-report.md")
    ap.add_argument("--title", default="MANOR v1.0 Experiments Report")
    ap.add_argument("--findings", default="docs/manor-experiments-findings.md")
    sub = ap.add_subparsers(dest="cmd", required=True)

    r = sub.add_parser("run")
    r.add_argument("--only", default="")
    r.add_argument("--kinds", default="sweep,eval")
    r.add_argument("--sweep-seeds", type=int, default=50)
    r.add_argument("--luna-seeds", default="1,2,3,4,5,6,7,8")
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
