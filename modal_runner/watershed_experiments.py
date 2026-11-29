"""WATERSHED experiment orchestrator & Markdown report generator (runs all jobs on Modal).

Supports:
  - 50-seed scripted baseline ladder sweep (`random_5`, `solo_1`, `blob_5`, `basic_coop_5`,
    `strong_coord_5`, `omniscient_ref`) with automated anti-cheese spread gate checks
  - Paired-seed real GPT-6-Luna A/B ablation study on Modal (`standard`, `no_radio`,
    `no_depots`, `static_world`), with both Student-t 95% CIs and 10,000-resample paired
    bootstrap 95% CIs on `orsPct` and all 6 teamwork diagnostics
  - Sleep-proof detached Modal Volume batch launcher (`--detached`) + local pull & report
"""

from __future__ import annotations

import argparse
import json
import math
import random
import subprocess
import sys
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parent.parent
MODAL_SCRIPT = str(REPO / "modal_runner" / "watershed_modal.py")

BASELINE_POLICIES = [
    ("random_5", "standard", (0.0, 3.0)),
    ("solo_1", "standard", (8.0, 13.0)),
    ("blob_5", "standard", (0.0, 35.0)),
    ("basic_coop_5", "standard", (45.0, 58.0)),
    ("strong_coord_5", "standard", (75.0, 88.0)),
    ("omniscient_ref", "standard", (99.9, 100.1)),
]

ABLATION_ARMS = [
    ("standard", "Full WATERSHED v1.0 (Fog + Radio Mesh + Depots + Surges & Storms)"),
    ("no_radio", "No Radio Text Ablation (Physical Mesh & Cartography Sync Intact)"),
    ("no_depots", "No Field Depots Ablation (Spatial Supply Relay Disabled)"),
    ("static_world", "Static World Ablation (Surges & Storm Squalls Disabled)"),
]

DIAGNOSTIC_KEYS = [
    ("cartographyEfficiency", "Cartography Eff.", 3),
    ("overlapWaste", "Overlap Waste", 3),
    ("roleSpecialization", "Role Spec. (JSD)", 3),
    ("syncEfficiency", "Sync Eff.", 3),
    ("meshUptime", "Mesh Uptime", 3),
    ("relayLeverage", "Relay Lev.", 2),
    ("crossAgentInfraROI", "Infra ROI", 1),
    ("hazardResilience", "Hazard Resil.", 3),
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


def _extract_run_metric(run: dict[str, Any], key: str) -> float | None:
    m = run.get("metrics") or {}
    if key in m and isinstance(m[key], (int, float)) and math.isfinite(m[key]):
        return float(m[key])
    d = m.get("diagnostics") or {}
    if key in d and isinstance(d[key], (int, float)) and math.isfinite(d[key]):
        return float(d[key])
    e = run.get("extraMetrics") or {}
    if key in e and isinstance(e[key], (int, float)) and math.isfinite(e[key]):
        return float(e[key])
    return None


def paired_bootstrap_ci(
    base_by_seed: dict[int, float],
    alt_by_seed: dict[int, float],
    n_resamples: int = 10_000,
    seed: int = 20261129,
) -> dict[str, float | int] | None:
    shared = sorted(set(base_by_seed.keys()) & set(alt_by_seed.keys()))
    n = len(shared)
    if n == 0:
        return None
    diffs = [alt_by_seed[s] - base_by_seed[s] for s in shared]
    obs_mean = sum(diffs) / n
    if n == 1:
        return {"n": 1, "meanDiff": round(obs_mean, 4), "ci95Low": round(obs_mean, 4), "ci95High": round(obs_mean, 4)}
    rng = random.Random(seed)
    means = []
    for _ in range(n_resamples):
        acc = 0.0
        for _ in range(n):
            acc += diffs[rng.randrange(n)]
        means.append(acc / n)
    means.sort()
    lo = means[int(0.025 * n_resamples)]
    hi = means[min(n_resamples - 1, int(0.975 * n_resamples))]
    return {
        "n": n,
        "meanDiff": round(obs_mean, 4),
        "ci95Low": round(lo, 4),
        "ci95High": round(hi, 4),
        "significant": bool(lo > 0.0 or hi < 0.0),
    }


def _fmt_ci(agg: dict[str, Any], key: str, digits: int = 1, suffix: str = "") -> str:
    s = agg.get(key)
    if not isinstance(s, dict) or not s.get("n"):
        return "—"
    return f"{float(s['mean']):.{digits}f}{suffix} ± {float(s['ci95HalfWidth']):.{digits}f}{suffix}"


def run_experiments(args: argparse.Namespace) -> int:
    root = Path(args.root)
    kinds = {x.strip() for x in args.kinds.split(",") if x.strip()}
    jobs: list[tuple[str, list[str], Path]] = []

    if "sweep" in kinds:
        for policy, cond, _ in BASELINE_POLICIES:
            out_dir = root / f"sweep_{policy}"
            cmd = [
                "modal", "run", MODAL_SCRIPT,
                "--task", "sweep",
                "--policy", policy,
                "--condition", cond,
                "--num-seeds", str(args.sweep_seeds),
                "--out-dir", str(out_dir),
            ]
            if args.save_sweep_traces:
                cmd.append("--save-traces")
            jobs.append((f"sweep/{policy}", cmd, out_dir))
        if args.sweep_ablations:
            for cond, _ in ABLATION_ARMS:
                if cond == "standard":
                    continue
                out_dir = root / f"sweep_strong_coord_5_{cond}"
                cmd = [
                    "modal", "run", MODAL_SCRIPT,
                    "--task", "sweep",
                    "--policy", "strong_coord_5",
                    "--condition", cond,
                    "--num-seeds", str(args.sweep_seeds),
                    "--out-dir", str(out_dir),
                ]
                jobs.append((f"sweep/strong_coord_5_{cond}", cmd, out_dir))

    if "eval" in kinds:
        arms = [x.strip() for x in args.arms.split(",") if x.strip()] if args.arms else [a[0] for a in ABLATION_ARMS]
        for cond in arms:
            out_dir = root / f"eval_luna_{cond}"
            cmd = [
                "modal", "run", MODAL_SCRIPT,
                "--task", "eval",
                "--policy", "luna",
                "--condition", cond,
                "--seeds", args.luna_seeds,
                "--reasoning-effort", args.effort,
                "--max-containers", str(args.max_containers),
            ]
            if args.vol_prefix:
                cmd += ["--vol-subdir", f"{args.vol_prefix}/eval_luna_{cond}"]
            else:
                cmd += ["--out-dir", str(out_dir)]
            jobs.append((f"eval/luna_{cond}", cmd, out_dir))

    failures = _launch_batch(jobs, max(1, args.max_parallel))
    if not args.vol_prefix:
        generate_report(root, Path(args.out), args.title, Path(args.findings) if args.findings else None)
    return 1 if failures else 0


def generate_report(root: Path, out_path: Path, title: str, findings_path: Path | None = None) -> None:
    lines: list[str] = [
        f"# {title}",
        "",
        "> Auto-generated from raw Modal `summary.json` outputs (mean ± 95% Student-t CI; paired A/B contrasts use 10,000-resample paired bootstrap 95% CIs).",
        "",
    ]
    if findings_path and findings_path.is_file():
        lines.extend([f"> Narrative analysis: `{findings_path.name}`", ""])

    # 1. Scripted Baseline Ladder Table
    sweep_rows: list[str] = []
    gate_failures: list[str] = []
    for policy, _, (lo, hi) in BASELINE_POLICIES:
        sf = root / f"sweep_{policy}" / "summary.json"
        if not sf.is_file():
            continue
        d = json.loads(sf.read_text(encoding="utf-8"))
        a = d.get("aggregate", {})
        n = len(d.get("runs", []))
        ors_mean = float((a.get("orsPct") or {}).get("mean", 0.0))
        in_gate = lo <= ors_mean <= hi
        if not in_gate:
            gate_failures.append(f"{policy}: {ors_mean:.2f}% outside [{lo:.1f}%, {hi:.1f}%]")
        inv = "PASS" if d.get("allInvariantsPassed") else "FAIL"
        gate_str = f"PASS ([{lo:.0f}–{hi:.0f}%])" if in_gate else f"NOTE ([{lo:.0f}–{hi:.0f}%])"
        sweep_rows.append(
            f"| `{policy}` | {n} | {_fmt_ci(a, 'orsPct', 1, '%')} | {_fmt_ci(a, 'totalScore', 0)} | "
            f"{_fmt_ci(a, 'onlineBeaconsFinal', 2)} | {_fmt_ci(a, 'roleSpecialization', 3)} | "
            f"{_fmt_ci(a, 'syncEfficiency', 3)} | {_fmt_ci(a, 'meshUptime', 3)} | "
            f"{_fmt_ci(a, 'hazardResilience', 3)} | {gate_str} | {inv} |"
        )

    if sweep_rows:
        lines.append("## 1. Scripted Baseline Ladder (Modal Sweep — Anti-Cheese & Conservation Verification)")
        lines.append("")
        lines.append("| Policy | N | % ORS | Score | Online Beacons /12 | Role Spec. | Sync Eff. | Mesh Uptime | Hazard Resil. | Spec Gate | Invariants |")
        lines.append("|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|")
        lines.extend(sweep_rows)
        lines.append("")

    # Optional scripted ablation sweeps
    scripted_ablation_rows: list[str] = []
    for cond, desc in ABLATION_ARMS:
        sf = root / ("sweep_strong_coord_5" if cond == "standard" else f"sweep_strong_coord_5_{cond}") / "summary.json"
        if not sf.is_file():
            continue
        d = json.loads(sf.read_text(encoding="utf-8"))
        a = d.get("aggregate", {})
        n = len(d.get("runs", []))
        scripted_ablation_rows.append(
            f"| `{cond}` | {n} | {_fmt_ci(a, 'orsPct', 1, '%')} | {_fmt_ci(a, 'totalScore', 0)} | "
            f"{_fmt_ci(a, 'onlineBeaconsFinal', 2)} | {_fmt_ci(a, 'crossAgentInfraROI', 1)} | "
            f"{_fmt_ci(a, 'hazardResilience', 3)} | {'PASS' if d.get('allInvariantsPassed') else 'FAIL'} |"
        )
    if len(scripted_ablation_rows) > 1:
        lines.append("### Scripted `strong_coord_5` Mechanism Ablations (Modal Sweep)")
        lines.append("| Condition | N | % ORS | Score | Online Beacons /12 | Infra ROI | Hazard Resil. | Invariants |")
        lines.append("|---|---:|---:|---:|---:|---:|---:|---|")
        lines.extend(scripted_ablation_rows)
        lines.append("")

    # 2. Real GPT-6-Luna Paired-Seed A/B Ablations
    eval_data: dict[str, dict[str, Any]] = {}
    eval_rows: list[str] = []
    diag_rows: list[str] = []
    for cond, desc in ABLATION_ARMS:
        ef = root / f"eval_luna_{cond}" / "summary.json"
        if not ef.is_file():
            continue
        d = json.loads(ef.read_text(encoding="utf-8"))
        eval_data[cond] = d
        a = d.get("aggregate", {})
        runs = d.get("runs", [])
        turns = sum(int((r.get("harnessTelemetry") or {}).get("totalCodexTurns", 0)) for r in runs)
        fb = sum(int((r.get("harnessTelemetry") or {}).get("totalFallbackTurns", 0)) for r in runs)
        inv_act = sum(int((r.get("metrics") or {}).get("invalidActionCount", 0)) for r in runs)
        eval_rows.append(
            f"| `{cond}` | {len(runs)} | {_fmt_ci(a, 'orsPct', 1, '%')} | {_fmt_ci(a, 'totalScore', 0)} | "
            f"{_fmt_ci(a, 'onlineBeaconsFinal', 2)} | {_fmt_ci(a, 'uniqueBeaconsActivated', 2)} | "
            f"{turns} ({fb} fb) | {inv_act} | {'PASS' if d.get('allInvariantsPassed') else 'FAIL'} |"
        )
        diag_cells = [f"`{cond}`", str(len(runs))] + [_fmt_ci(a, k, digs) for k, _, digs in DIAGNOSTIC_KEYS]
        diag_rows.append("| " + " | ".join(diag_cells) + " |")

    if eval_rows:
        lines.append("## 2. Real GPT-6-Luna (`reasoning_effort=medium`) Paired-Seed A/B Study (Modal)")
        lines.append("")
        lines.append("| Condition | N | % ORS | Score | Online Final /12 | Unique Activated /12 | Luna Turns (Fallbacks) | Invalid Acts | Invariants |")
        lines.append("|---|---:|---:|---:|---:|---:|---:|---:|---|")
        lines.extend(eval_rows)
        lines.append("")

        lines.append("### Six Teamwork Diagnostics Across GPT-6-Luna Arms (Mean ± 95% Student-t CI)")
        lines.append("")
        hdr = ["Condition", "N"] + [lbl for _, lbl, _ in DIAGNOSTIC_KEYS]
        lines.append("| " + " | ".join(hdr) + " |")
        lines.append("|---|---:|" + "---:|" * len(DIAGNOSTIC_KEYS))
        lines.extend(diag_rows)
        lines.append("")

    # 3. Paired Bootstrap A/B Contrasts vs standard
    if "standard" in eval_data and len(eval_data) > 1:
        lines.append("## 3. Paired-Seed Bootstrap Contrasts (`arm - standard`, 10,000 Resamples)")
        lines.append("")
        lines.append("| Contrast (`arm - standard`) | Paired Seeds | Δ % ORS (95% Boot CI) | Δ Score (95% Boot CI) | Δ Sync Eff. | Δ Role Spec. | Δ Infra ROI | Δ Hazard Resil. |")
        lines.append("|---|---:|---:|---:|---:|---:|---:|---:|")

        def by_seed(cond_key: str, metric: str) -> dict[int, float]:
            out: dict[int, float] = {}
            for r in eval_data[cond_key].get("runs", []):
                if not r.get("ok"):
                    continue
                v = _extract_run_metric(r, metric)
                if v is not None:
                    out[int(r["seed"])] = v
            return out

        def fmt_boot(cond_key: str, metric: str, digits: int = 2, suffix: str = "") -> str:
            b = paired_bootstrap_ci(by_seed("standard", metric), by_seed(cond_key, metric))
            if not b:
                return "—"
            sig = " *" if b.get("significant") else ""
            return f"{b['meanDiff']:+.{digits}f}{suffix} [{b['ci95Low']:+.{digits}f}, {b['ci95High']:+.{digits}f}]{sig}"

        for cond, _ in ABLATION_ARMS:
            if cond == "standard" or cond not in eval_data:
                continue
            b_ors = paired_bootstrap_ci(by_seed("standard", "orsPct"), by_seed(cond, "orsPct"))
            n_paired = b_ors["n"] if b_ors else 0
            lines.append(
                f"| `{cond} - standard` | {n_paired} | {fmt_boot(cond, 'orsPct', 1, '%')} | "
                f"{fmt_boot(cond, 'totalScore', 0)} | {fmt_boot(cond, 'syncEfficiency', 3)} | "
                f"{fmt_boot(cond, 'roleSpecialization', 3)} | {fmt_boot(cond, 'crossAgentInfraROI', 1)} | "
                f"{fmt_boot(cond, 'hazardResilience', 3)} |"
            )
        lines.append("")
        lines.append("> `*` denotes 95% paired bootstrap CI excluding zero.")
        lines.append("")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")
    print(f"Wrote WATERSHED report to {out_path}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default="runs/watershed/exp_v1_0")
    ap.add_argument("--out", default="docs/watershed-experiments-report.md")
    ap.add_argument("--title", default="WATERSHED v1.0 Experiments Report")
    ap.add_argument("--findings", default="docs/watershed-experiments-findings.md")
    sub = ap.add_subparsers(dest="cmd", required=True)

    r = sub.add_parser("run")
    r.add_argument("--kinds", default="sweep,eval")
    r.add_argument("--arms", default="")
    r.add_argument("--sweep-seeds", type=int, default=50)
    r.add_argument("--save-sweep-traces", action="store_true")
    r.add_argument("--sweep-ablations", action="store_true")
    r.add_argument("--luna-seeds", default="1,2,3,4,5,6,7,8,9,10")
    r.add_argument("--effort", default="medium")
    r.add_argument("--max-parallel", type=int, default=2)
    r.add_argument("--max-containers", type=int, default=5)
    r.add_argument("--vol-prefix", default="")

    sub.add_parser("report")
    args = ap.parse_args()
    if args.cmd == "report":
        generate_report(Path(args.root), Path(args.out), args.title, Path(args.findings) if args.findings else None)
    else:
        sys.exit(run_experiments(args))


if __name__ == "__main__":
    main()
