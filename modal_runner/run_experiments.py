#!/usr/bin/env python3
"""Phase 2 A/B experiment driver: launches Control vs Exp A/B/C on Modal and writes a markdown report.

Usage:
  python3 modal_runner/run_experiments.py run [--sweep-seeds 50] [--luna-seeds 1,2,3,4,5] [--only control,expA]
  python3 modal_runner/run_experiments.py report            # (re)build docs/experiments-report.md from runs/exp/**

Outputs land under gitignored runs/exp/<exp>/<kind>_<mode>/summary.json (+ per-seed JSONL traces for Luna).
Each `modal run` invocation prints its app URL; the app ids are scraped from logs into runs/exp/app_ids.json.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
EXP_ROOT = REPO / "runs" / "exp"
REPORT_OUT = REPO / "docs" / "experiments-report.md"
FINDINGS = REPO / "docs" / "experiments-findings.md"
REPORT_TITLE = "GridWorks Phase 2 Experiments Report"
APP = "modal_runner/modal_app.py"

EXPERIMENTS: dict[str, dict] = {
    "control": {},
    "expA": {
        "publicReputation": True,
        "contractDefaultPenaltyMultiplier": 1.5,
        "mutualAidBountyCredits": 800,
    },
    "expB": {
        "congestionPricing": True,
        "carbonTaxPerMwt": 10,
        "batteryDegradation": True,
    },
    "expC": {"imbalancePricing": True},
    "expD": {"standingOrders": True},
    "expCD": {"imbalancePricing": True, "standingOrders": True},
}

SWEEP_POLICIES = "greedy,coop,strategic,standing"
SEAT_REGIONS = ["west", "north", "central", "east", "south"]


def rotated_rosters(n_luna=2, bot="coop"):
    """One roster per seat rotation: Luna holds n_luna consecutive seats, scripted bot the rest."""
    out = []
    for k in range(len(SEAT_REGIONS)):
        luna = {SEAT_REGIONS[(k + i) % len(SEAT_REGIONS)] for i in range(n_luna)}
        out.append({r: ("luna" if r in luna else bot) for r in SEAT_REGIONS})
    return out
MODES = ("coop", "arena")


def _launch(name: str, kind: str, mode: str, dyn: dict, args) -> tuple[subprocess.Popen, Path, Path]:
    out_dir = EXP_ROOT / name / f"{kind}_{mode}"
    out_dir.mkdir(parents=True, exist_ok=True)
    log_path = out_dir / "modal.log"
    cmd = [
        "modal", "run", APP, "--task", kind, "--mode", mode, "--scenario", "mixed",
        "--out-dir", str(out_dir),
    ]
    if dyn:
        cmd += ["--dynamics-json", json.dumps(dyn)]
    if kind == "sweep":
        cmd += ["--policy", SWEEP_POLICIES, "--num-seeds", str(args.sweep_seeds), "--seed-start", "1"]
    else:
        cmd += ["--model", "gpt-6-luna", "--reasoning-effort", args.effort, "--seeds", args.luna_seeds, "--max-containers", str(args.max_containers)]
    log = open(log_path, "w")
    proc = subprocess.Popen(cmd, cwd=REPO, stdout=log, stderr=subprocess.STDOUT)
    return proc, log_path, out_dir


def cmd_run(args) -> int:
    only = [s for s in args.only.split(",") if s] or list(EXPERIMENTS)
    kinds = [k for k in args.kinds.split(",") if k]
    todo: list[tuple[str, str, str, dict]] = []
    for name in only:
        for kind in kinds:
            for mode in MODES:
                out_dir = EXP_ROOT / name / f"{kind}_{mode}"
                existing = _load(out_dir / "summary.json")
                if existing and existing.get("allOk") and existing.get("allInvariantsPassed"):
                    print(f"SKIP    {name}/{kind}_{mode} (already OK)")
                    continue
                todo.append((name, kind, mode, EXPERIMENTS[name]))
    app_ids: dict[str, str] = {}
    failed = 0
    batch = max(1, args.max_parallel)
    for i in range(0, len(todo), batch):
        jobs = []
        for name, kind, mode, dyn in todo[i : i + batch]:
            proc, log_path, out_dir = _launch(name, kind, mode, dyn, args)
            jobs.append((name, kind, mode, proc, log_path, out_dir))
            print(f"launched {name}/{kind}_{mode}", flush=True)
        for name, kind, mode, proc, log_path, out_dir in jobs:
            rc = proc.wait()
            text = log_path.read_text(errors="replace")
            m = re.search(r"modal\.com/apps/\S+/(ap-[A-Za-z0-9]+)", text)
            if m:
                app_ids[f"{name}/{kind}_{mode}"] = m.group(1)
            status = "OK" if rc == 0 else f"EXIT {rc}"
            if rc != 0:
                failed += 1
            print(f"{status:8s} {name}/{kind}_{mode}", flush=True)
    if args.mixed_seeds:
        for name in only:
            for i, seed in enumerate(int(x) for x in args.mixed_seeds.split(",") if x):
                roster = rotated_rosters()[i % len(SEAT_REGIONS)]
                out_dir = EXP_ROOT / name / f"mixed_arena_seed{seed}"
                out_dir.mkdir(parents=True, exist_ok=True)
                log_path = out_dir / "modal.log"
                cmd = ["modal", "run", APP, "--task", "eval", "--mode", "arena", "--scenario", "mixed",
                       "--model", "gpt-6-luna", "--reasoning-effort", args.effort, "--seeds", str(seed),
                       "--roster-json", json.dumps(roster), "--max-containers", str(args.max_containers), "--out-dir", str(out_dir)]
                if EXPERIMENTS[name]:
                    cmd += ["--dynamics-json", json.dumps(EXPERIMENTS[name])]
                proc = subprocess.Popen(cmd, cwd=REPO, stdout=open(log_path, "w"), stderr=subprocess.STDOUT)
                rc = proc.wait()
                m = re.search(r"modal\.com/apps/\S+/(ap-[A-Za-z0-9]+)", log_path.read_text(errors="replace"))
                if m:
                    app_ids[f"{name}/mixed_arena_seed{seed}"] = m.group(1)
                if rc != 0:
                    failed += 1
                print(f"{'OK' if rc == 0 else f'EXIT {rc}':8s} {name}/mixed_arena_seed{seed}", flush=True)
    EXP_ROOT.mkdir(parents=True, exist_ok=True)
    ids_path = EXP_ROOT / "app_ids.json"
    existing = json.loads(ids_path.read_text()) if ids_path.exists() else {}
    existing.update(app_ids)
    ids_path.write_text(json.dumps(existing, indent=2))
    cmd_report(args)
    return 1 if failed else 0


def _load(path: Path):
    return json.loads(path.read_text()) if path.exists() else None


def _fmt(s: dict | None, digits=2, pct=False) -> str:
    if not s:
        return "n/a"
    scale = 100 if pct else 1
    return f"{s['mean']*scale:.{digits}f} ± {s['ci95HalfWidth']*scale:.{digits}f}"


SWEEP_COLS = [
    ("survived", "survival %", True, 1),
    ("coopScore", "coopScore", False, 2),
    ("demandServedPct", "served %", False, 1),
    ("cascadeTripCount", "cascade trips", False, 2),
    ("tradeCount", "trades", False, 1),
    ("mutualAidCrewTicks", "aid crew-ticks", False, 1),
    ("freeRiderIndex", "free-rider idx", False, 2),
    ("meanFaultToRepairLatencyTicks", "repair latency (t)", False, 1),
    ("giniProfit", "profit Gini", False, 2),
    ("totalImbalanceTransferVolume", "imbalance transfer (cr)", False, 0),
    ("standingOrderTriggers", "relay triggers", False, 1),
    ("totalCreditTransfers", "credit transfers", False, 1),
]
LUNA_COLS = SWEEP_COLS + [
    ("publicMessageCount", "public msgs", False, 1),
    ("dmMessageCount", "DMs", False, 1),
    ("invalidActions", "invalid actions", False, 2),
    ("seatNormLuna", "seat-norm score Luna (arena)", False, 0),
    ("seatNormBot", "seat-norm score bots (arena)", False, 0),
]


def _table(rows: list[tuple[str, dict]], cols) -> list[str]:
    head = "| Variant | " + " | ".join(c[1] for c in cols) + " |"
    sep = "|---|" + "|".join("---" for _ in cols) + "|"
    out = [head, sep]
    for label, agg in rows:
        cells = [_fmt(agg.get(k), d, pct) for k, _, pct, d in cols]
        out.append(f"| {label} | " + " | ".join(cells) + " |")
    return out


def _mean_ci(xs):
    import math
    n = len(xs)
    if n == 0:
        return None
    m = sum(xs) / n
    if n < 2:
        return m, 0.0
    sd = math.sqrt(sum((x - m) ** 2 for x in xs) / (n - 1))
    t = {1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262}.get(n - 1, 2.2 if n <= 12 else 2.0)
    return m, t * sd / math.sqrt(n)


def _mixed_section() -> list[str]:
    rows = []
    for name in EXPERIMENTS:
        runs = []
        for f in sorted((EXP_ROOT / name).glob("mixed_arena_seed*/summary.json")):
            d = _load(f)
            if d and d.get("runs") and d["runs"][0].get("metrics"):
                runs.append(d["runs"][0])
        if not runs:
            continue
        def col(fn):
            mc = _mean_ci([fn(r) for r in runs if fn(r) is not None])
            return "n/a" if not mc else f"{mc[0]:.0f} ± {mc[1]:.0f}"
        surv = sum(1 for r in runs if r["metrics"]["survived"])
        rows.append(
            f"| {name} (n={len(runs)}) | {surv}/{len(runs)} | "
            f"{col(lambda r: r['metrics']['ticksElapsed'])} | "
            f"{col(lambda r: (r.get('extraMetrics') or {}).get('seatNormLuna'))} | "
            f"{col(lambda r: (r.get('extraMetrics') or {}).get('seatNormBot'))} | "
            f"{col(lambda r: r['metrics']['tradeCount'])} | {col(lambda r: r['metrics']['mutualAidCrewTicks'])} |"
        )
    if not rows:
        return []
    return [
        "",
        "## Seat-rotated mixed roster (2x `gpt-6-luna` + 3x `coop` bots), `arena`",
        "",
        "Luna holds 2 consecutive seats, rotated across seeds 1..5 (each seat pair appears once). `seat-norm` = arenaScore minus the same-seed, same-seat all-`coop`-bot reference. The score also contains system externality (blackouts), so read it alongside survival.",
        "",
        "| Arm | survived | ticks elapsed | seat-norm Luna seats (cr) | seat-norm bot seats (cr) | trades | aid crew-ticks |",
        "|---|---|---|---|---|---|---|",
    ] + rows + [""]


def cmd_report(_args=None) -> int:
    ids = _load(EXP_ROOT / "app_ids.json") or {}
    lines = [
        f"# {REPORT_TITLE}",
        "",
        "Generated by `modal_runner/run_experiments.py report` from `runs/exp/**` (gitignored raw traces). "
        "All numbers are mean ± 95% Student-t CI half-width. Every run executed on Modal; real agents are "
        "`gpt-6-luna` via Codex OAuth.",
        "",
        "## Treatments",
        "",
        "| Name | DynamicsConfig overrides |",
        "|---|---|",
    ]
    for name, dyn in EXPERIMENTS.items():
        lines.append(f"| `{name}` | `{json.dumps(dyn) if dyn else '{} (v1 defaults)'}` |")
    for mode in MODES:
        lines += ["", f"## Scripted baseline sweeps — `{mode}` mode", ""]
        for pol in SWEEP_POLICIES.split(","):
            rows = []
            for name in EXPERIMENTS:
                s = _load(EXP_ROOT / name / f"sweep_{mode}" / "summary.json")
                if not s:
                    continue
                agg = ((s.get("meta") or {}).get("byPolicy") or {}).get(pol, {}).get("aggregate")
                if agg:
                    rows.append((f"{name} (n={agg['coopScore']['n']})", agg))
            if rows:
                lines += [f"### `{pol}` bots", ""] + _table(rows, SWEEP_COLS) + [""]
    for mode in MODES:
        lines += ["", f"## Real GPT-6-Luna episodes — `{mode}` mode", ""]
        rows = []
        for name in EXPERIMENTS:
            s = _load(EXP_ROOT / name / f"eval_{mode}" / "summary.json")
            if s and s.get("aggregate"):
                rows.append((f"{name} (n={s['aggregate']['coopScore']['n']})", s["aggregate"]))
        if rows:
            lines += _table(rows, LUNA_COLS) + [""]
        tele = []
        for name in EXPERIMENTS:
            s = _load(EXP_ROOT / name / f"eval_{mode}" / "summary.json")
            if not s:
                continue
            turns = sum((r.get("harnessTelemetry") or {}).get("totalCodexTurns", 0) for r in s["runs"])
            fb = sum((r.get("harnessTelemetry") or {}).get("totalFallbackTurns", 0) for r in s["runs"])
            inv = s.get("allInvariantsPassed")
            tele.append(f"- `{name}`: {turns} Codex turns, {fb} fallbacks, invariants passed = {inv}")
        lines += tele
    lines += _mixed_section()
    lines += ["", "## Modal app ids", ""]
    for k, v in sorted(ids.items()):
        lines.append(f"- `{k}`: https://modal.com/apps/vtrivedy/main/{v}")
    out = REPORT_OUT
    findings = FINDINGS
    if findings.exists():
        lines += ["", findings.read_text().rstrip()]
    out.write_text("\n".join(lines) + "\n")
    print(f"wrote {out}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--sweep-seeds", type=int, default=50)
    r.add_argument("--luna-seeds", default="1,2,3,4,5")
    r.add_argument("--effort", default="low")
    r.add_argument("--only", default="")
    r.add_argument("--kinds", default="sweep,eval")
    r.add_argument("--mixed-seeds", default="", help="comma seeds for seat-rotated 2xLuna+3xcoop-bot arena runs")
    r.add_argument("--max-parallel", type=int, default=2)
    r.add_argument("--max-containers", type=int, default=8)
    ap.add_argument("--root", default="", help="output root under runs/ (default runs/exp)")
    ap.add_argument("--out", default="", help="report path (default docs/experiments-report.md)")
    ap.add_argument("--title", default="")
    ap.add_argument("--findings", default="")
    sub.add_parser("report")
    args = ap.parse_args()
    global EXP_ROOT, REPORT_OUT, REPORT_TITLE, FINDINGS
    if args.root:
        EXP_ROOT = REPO / args.root
    if args.out:
        REPORT_OUT = REPO / args.out
    if args.title:
        REPORT_TITLE = args.title
    if args.findings:
        FINDINGS = REPO / args.findings
    return cmd_run(args) if args.cmd == "run" else cmd_report()


if __name__ == "__main__":
    sys.exit(main())
