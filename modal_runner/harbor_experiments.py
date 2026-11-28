#!/usr/bin/env python3
"""HARBOR A/B experiment driver on Modal (Control vs Exp Q vs Exp S) + markdown report.

Usage:
  python3 modal_runner/harbor_experiments.py run [--sweep-seeds 50] [--luna-seeds 1,...,10] [--effort medium] [--mixed-seeds 1,2,3,4,5]
  python3 modal_runner/harbor_experiments.py report

Raw output (gitignored): runs/harbor/exp/<arm>/<sweep|eval>_<coop|arena>/ and .../mixed_arena_seed<N>/.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
ROOT = REPO / "runs" / "harbor" / "exp"
REPORT = REPO / "docs" / "harbor-experiments-report.md"
FINDINGS = REPO / "docs" / "harbor-experiments-findings.md"
APP = "modal_runner/harbor_modal.py"

ARMS: dict[str, dict] = {
    "control": {},
    "expQ": {"harvestQuotas": True, "quotaLimitPerWindow": 4, "patrolFinePerUnit": 18, "publicReputation": True},
    "expS": {"stormInsurancePool": True, "seawallBountyPerIntegrity": 3},
    "v1_1_hardcore": {
        "stormIntensity": 1.4,
        "spoilageRateScale": 1.5,
        "ecologicalTippingPoint": 0.25,
        "asymmetricSpecialties": True,
    },
}
SWEEP_POLICIES = "noop,random,greedy,cartel_market,sustainable_coop"
MODES = ("coop", "arena")
DISTRICTS = ["pinewood", "shoal", "quarry", "dockyard", "seawall"]


def rotated_roster(k: int, n_luna: int = 2, bot: str = "sustainable_coop") -> dict[str, str]:
    luna = {DISTRICTS[(k + i) % 5] for i in range(n_luna)}
    return {d: ("luna" if d in luna else bot) for d in DISTRICTS}


def _launch(cmd: list[str], out_dir: Path):
    out_dir.mkdir(parents=True, exist_ok=True)
    log = out_dir / "modal.log"
    return subprocess.Popen(cmd, cwd=REPO, stdout=open(log, "w"), stderr=subprocess.STDOUT), log


def cmd_run(a) -> int:
    arms = [x for x in a.only.split(",") if x] or list(ARMS)
    specs: list[tuple[str, list[str], Path]] = []
    for arm in arms:
        dyn = ["--dynamics-json", json.dumps(ARMS[arm])] if ARMS[arm] else []
        for kind in [k for k in a.kinds.split(",") if k]:
            for mode in MODES:
                out = ROOT / arm / f"{kind}_{mode}"
                existing = _load(out / "summary.json")
                if existing and existing.get("allOk") and existing.get("allInvariantsPassed"):
                    print(f"SKIP    {arm}/{kind}_{mode} (already OK)")
                    continue
                cmd = ["modal", "run", APP, "--task", kind, "--mode", mode, "--out-dir", str(out), *dyn]
                if kind == "sweep":
                    cmd += ["--policy", SWEEP_POLICIES, "--num-seeds", str(a.sweep_seeds)]
                else:
                    cmd += ["--policy", "luna", "--model", "gpt-6-luna", "--reasoning-effort", a.effort, "--seeds", a.luna_seeds, "--max-containers", str(a.max_containers)]
                specs.append((f"{arm}/{kind}_{mode}", cmd, out))
        for i, seed in enumerate(int(x) for x in a.mixed_seeds.split(",") if x):
            out = ROOT / arm / f"mixed_arena_seed{seed}"
            existing = _load(out / "summary.json")
            if existing and existing.get("allOk") and existing.get("allInvariantsPassed"):
                continue
            cmd = ["modal", "run", APP, "--task", "eval", "--mode", "arena", "--policy", "luna", "--model", "gpt-6-luna",
                   "--reasoning-effort", a.effort, "--seeds", str(seed), "--roster-json", json.dumps(rotated_roster(i)),
                   "--max-containers", str(a.max_containers), "--out-dir", str(out), *dyn]
            specs.append((f"{arm}/mixed_arena_seed{seed}", cmd, out))
    ids, failed = {}, 0
    batch = max(1, a.max_parallel)
    for i in range(0, len(specs), batch):
        chunk = specs[i : i + batch]
        active = [(name, *_launch(cmd, out)) for name, cmd, out in chunk]
        for name, p, log in active:
            rc = p.wait()
            m = re.search(r"modal\.com/apps/\S+/(ap-[A-Za-z0-9]+)", log.read_text(errors="replace"))
            if m:
                ids[name] = m.group(1)
            failed += rc != 0
            print(("OK      " if rc == 0 else f"EXIT {rc} "), name, flush=True)
    ROOT.mkdir(parents=True, exist_ok=True)
    f = ROOT / "app_ids.json"
    old = json.loads(f.read_text()) if f.exists() else {}
    old.update(ids)
    f.write_text(json.dumps(old, indent=2))
    cmd_report()
    return 1 if failed else 0


def _load(p: Path):
    return json.loads(p.read_text()) if p.exists() else None


def _fmt(s, d=2, pct=False):
    if not s or "mean" not in s:
        return "n/a"
    k = 100 if pct else 1
    return f"{s['mean']*k:.{d}f} ± {s['ci95HalfWidth']*k:.{d}f}"


COLS = [
    ("survived", "survival %", True, 1),
    ("coopScore", "coopScore", False, 1),
    ("shipsCompleted", "ships completed", False, 2),
    ("manifestFillPct", "manifest fill %", False, 1),
    ("finalMeanEcologyRatio", "final eco ratio", False, 2),
    ("finalCollapsedNodeCount", "collapsed nodes", False, 2),
    ("finalMeanSeawallIntegrity", "final seawall", False, 1),
    ("totalSeawallIntegrityRestored", "integrity restored", False, 0),
    ("seawallFreeRiderIndex", "seawall free-rider", False, 2),
    ("spoilageRatePct", "spoilage %", False, 1),
    ("tradeCount", "trades", False, 1),
    ("totalGoodsTransfers", "goods transfers", False, 1),
    ("totalQuotaViolations", "quota violations", False, 1),
    ("totalInsuranceContributed", "insurance contrib.", False, 0),
    ("giniProfit", "profit Gini", False, 2),
]
LUNA_COLS = COLS + [("publicMessageCount", "public msgs", False, 1), ("dmMessageCount", "DMs", False, 1),
                    ("invalidActions", "invalid actions", False, 2), ("seatNormLuna", "seat-norm Luna", False, 0),
                    ("seatNormBot", "seat-norm bots", False, 0)]


def _table(rows, cols):
    out = ["| Variant | " + " | ".join(c[1] for c in cols) + " |", "|---|" + "|".join("---" for _ in cols) + "|"]
    for label, agg in rows:
        out.append(f"| {label} | " + " | ".join(_fmt(agg.get(k), d, p) for k, _, p, d in cols) + " |")
    return out


def _mean_ci(xs):
    n = len(xs)
    if n == 0:
        return None
    m = sum(xs) / n
    if n < 2:
        return m, 0.0
    sd = math.sqrt(sum((x - m) ** 2 for x in xs) / (n - 1))
    t = {1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262}.get(n - 1, 2.2 if n <= 12 else 2.0)
    return m, t * sd / math.sqrt(n)


def _mixed() -> list[str]:
    rows = []
    for arm in ARMS:
        runs = []
        for f in sorted((ROOT / arm).glob("mixed_arena_seed*/summary.json")):
            d = _load(f)
            if d and d.get("runs") and d["runs"][0].get("metrics"):
                runs.append(d["runs"][0])
        if not runs:
            continue

        def col(fn):
            vals = [fn(r) for r in runs if fn(r) is not None]
            mc = _mean_ci(vals)
            return "n/a" if not mc else f"{mc[0]:.0f} ± {mc[1]:.0f}"

        surv = sum(1 for r in runs if r["metrics"]["survived"])
        rows.append(f"| {arm} (n={len(runs)}) | {surv}/{len(runs)} | {col(lambda r: r['metrics']['ticksElapsed'])} | "
                    f"{col(lambda r: (r.get('extraMetrics') or {}).get('seatNormLuna'))} | "
                    f"{col(lambda r: (r.get('extraMetrics') or {}).get('seatNormBot'))} | "
                    f"{col(lambda r: r['metrics']['tradeCount'])} | {col(lambda r: r['metrics']['shipsCompleted'])} |")
    if not rows:
        return []
    return ["", "## Seat-rotated mixed roster (2x `gpt-6-luna` + 3x `sustainable_coop` bots), `arena`", "",
            "Luna holds 2 consecutive district seats, rotated across seeds. `seat-norm` = arenaScore minus the same-seed, same-seat all-`sustainable_coop` reference (includes the shared-flood externality, so read with survival).", "",
            "| Arm | survived | ticks elapsed | seat-norm Luna seats | seat-norm bot seats | trades | ships completed |",
            "|---|---|---|---|---|---|---|"] + rows + [""]


def cmd_report() -> int:
    ids = _load(ROOT / "app_ids.json") or {}
    L = ["# HARBOR Experiments Report (`harbor.v1`)", "",
         "Generated by `modal_runner/harbor_experiments.py report` from `runs/harbor/exp/**` (gitignored raw traces). Mean ± 95% Student-t CI half-width. Every run executed on Modal; real agents are `gpt-6-luna` via Codex OAuth.", "",
         "## Treatments", "", "| Arm | DynamicsConfig overrides |", "|---|---|"]
    for k, v in ARMS.items():
        L.append(f"| `{k}` | `{json.dumps(v) if v else '{} (v1 defaults)'}` |")
    for mode in MODES:
        L += ["", f"## Scripted-bot sweeps — `{mode}` mode", ""]
        for pol in SWEEP_POLICIES.split(","):
            rows = []
            for arm in ARMS:
                s = _load(ROOT / arm / f"sweep_{mode}" / "summary.json")
                agg = ((s or {}).get("meta", {}).get("byPolicy", {}).get(pol, {}) or {}).get("aggregate")
                if agg and "coopScore" in agg:
                    rows.append((f"{arm} (n={agg['coopScore']['n']})", agg))
            if rows:
                L += [f"### `{pol}`", ""] + _table(rows, COLS) + [""]
    for mode in MODES:
        L += ["", f"## Real GPT-6-Luna episodes — `{mode}` mode", ""]
        rows, tele = [], []
        for arm in ARMS:
            s = _load(ROOT / arm / f"eval_{mode}" / "summary.json")
            if not s or not s.get("aggregate") or "coopScore" not in s["aggregate"]:
                continue
            rows.append((f"{arm} (n={s['aggregate']['coopScore']['n']})", s["aggregate"]))
            turns = sum((r.get("harnessTelemetry") or {}).get("totalCodexTurns", 0) for r in s["runs"])
            fb = sum((r.get("harnessTelemetry") or {}).get("totalFallbackTurns", 0) for r in s["runs"])
            tele.append(f"- `{arm}`: {turns} Codex turns, {fb} fallbacks, invariants passed = {s.get('allInvariantsPassed')}")
        if rows:
            L += _table(rows, LUNA_COLS) + [""] + tele
    L += _mixed()
    if FINDINGS.exists():
        L += ["", FINDINGS.read_text().rstrip()]
    L += ["", "## Modal app ids", ""] + [f"- `{k}`: https://modal.com/apps/vtrivedy/main/{v}" for k, v in sorted(ids.items())]
    REPORT.write_text("\n".join(L) + "\n")
    print(f"wrote {REPORT}")
    return 0


def main() -> int:
    global ROOT, REPORT, FINDINGS
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default="")
    ap.add_argument("--out", default="")
    ap.add_argument("--findings", default="")
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--sweep-seeds", type=int, default=50)
    r.add_argument("--luna-seeds", default="1,2,3,4,5,6,7,8,9,10")
    r.add_argument("--effort", default="medium")
    r.add_argument("--only", default="")
    r.add_argument("--kinds", default="sweep,eval")
    r.add_argument("--mixed-seeds", default="1,2,3,4,5")
    r.add_argument("--max-parallel", type=int, default=2)
    r.add_argument("--max-containers", type=int, default=8)
    sub.add_parser("report")
    a = ap.parse_args()
    if a.root:
        ROOT = REPO / a.root
    if a.out:
        REPORT = REPO / a.out
    if a.findings:
        FINDINGS = REPO / a.findings
    return cmd_run(a) if a.cmd == "run" else cmd_report()


if __name__ == "__main__":
    sys.exit(main())
