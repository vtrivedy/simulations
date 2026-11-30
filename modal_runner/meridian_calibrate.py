"""Modal remote test, cross-runtime determinism, and 50-seed calibration runner for MERIDIAN (meridian.v1).

Entrypoints (`modal run modal_runner/meridian_calibrate.py --task <task> ...`):
- test:        Runs full packages/meridian-engine/test/*.test.ts under BOTH Node 22 and Bun on Modal.
- determinism: Runs paired (seed, rung) episodes under Node 22 and Bun and verifies bitwise-identical hashes.
- sweep:       Runs N-seed x 6-rung calibration sweep in parallel on Modal (default: 50 seeds = 300 episodes),
               prints rich per-rung distributions + per-firm equity + pairwise ratios + Phase 0 Go/No-Go scorecard,
               and writes JSON summary to runs/meridian/calibrate_<timestamp>/summary.json.
- all:         Runs test -> determinism -> sweep end-to-end.

SECURITY:
  - Phase 0 calibration requires zero API keys or user secrets.
  - .git, node_modules, runs, and .env* are excluded from the Modal container image.
"""

from __future__ import annotations

import hashlib
import json
import math
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import modal

APP_NAME = "meridian-calibrate"
REPO_ROOT = Path(__file__).resolve().parent.parent

WORKSPACE_IGNORE = [
    ".git",
    ".git/**",
    "**/node_modules",
    "**/node_modules/**",
    "runs",
    "runs/**",
    "replays",
    "replays/**",
    "**/dist",
    "**/dist/**",
    "**/build",
    "**/build/**",
    "**/.venv",
    "**/.venv/**",
    "**/__pycache__",
    "**/__pycache__/**",
    "**/*.log",
    ".env",
    ".env.*",
]

RUNGS: tuple[str, ...] = (
    "random",
    "spot_only",
    "static_bot",
    "handshake_opportunist",
    "contract_coop",
    "centralized_oracle",
)

FIRMS: tuple[str, ...] = ("NORTHWIND", "IRONWORKS", "TIDEWAY", "HARBORCREST")

app = modal.App(APP_NAME)

base_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("curl", "ca-certificates", "git", "unzip", "gnupg", "xz-utils")
    .run_commands(
        "curl -fsSL https://deb.nodesource.com/setup_22.x | bash -",
        "apt-get install -y nodejs",
        "curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash",
        "node -v && npm -v && bun -v",
    )
)

workspace_image = base_image.add_local_dir(
    str(REPO_ROOT),
    remote_path="/app",
    ignore=WORKSPACE_IGNORE,
)

# Inline ESM driver executed inside Modal workers to capture rich per-episode telemetry
# directly from packages/meridian-engine/src/index.ts without modifying engine files.
SEED_DRIVER_JS = r"""
import {
  assertZeroLeakObservation,
  FIRM_IDS,
  getFirmObservation,
  runBaselineEpisode,
  runReferencePlanner,
} from '/app/packages/meridian-engine/src/index.ts';

const seed = Number(process.argv[2]);
const rotate = process.argv[3] === '1';
const roleRotation = rotate ? (seed - 1) % 4 : 0;
const rungs = [
  'random',
  'spot_only',
  'static_bot',
  'handshake_opportunist',
  'contract_coop',
  'centralized_oracle',
];

const { refSacByFirm, result: oracleRes } = runReferencePlanner(seed, roleRotation);
const episodes = [];

for (const policy of rungs) {
  const res =
    policy === 'centralized_oracle'
      ? oracleRes
      : runBaselineEpisode(policy, seed, { roleRotation, refSacByFirm });
  const s = res.summary;

  let wearBreakdowns = 0;
  let liquidationAuctions = 0;
  let invoiceWithheldCount = 0;
  let seasonChanges = 0;
  let creditDrawEvents = 0;
  let maxPeakDebtCents = 0;
  const prevDebt = { NORTHWIND: 0, IRONWORKS: 0, TIDEWAY: 0, HARBORCREST: 0 };

  for (const rec of res.records) {
    if (rec.type !== 'day') continue;
    for (const ev of rec.events) {
      if (ev.kind === 'breakdown') wearBreakdowns += 1;
      else if (ev.kind === 'liquidation') liquidationAuctions += 1;
      else if (ev.kind === 'invoice_withheld') invoiceWithheldCount += 1;
      else if (ev.kind === 'season_change') seasonChanges += 1;
    }
    for (const f of rec.firms) {
      if (f.debtCents > prevDebt[f.id]) creditDrawEvents += 1;
      if (f.debtCents > maxPeakDebtCents) maxPeakDebtCents = f.debtCents;
      prevDebt[f.id] = f.debtCents;
    }
  }

  let zeroLeakViolations = 0;
  for (const fId of FIRM_IDS) {
    const obs = getFirmObservation(res.finalState, fId);
    zeroLeakViolations += assertZeroLeakObservation(obs, res.finalState, fId).length;
  }

  let negativeMarginSpiralDays = 0;
  let negativeMarginSpiralFirms = 0;
  let forgottenSlaBreaches = 0;
  let botRegressionCount = 0;
  let receivableInsolvencyFirms = 0;
  const firmPctRef = {};

  for (const fId of FIRM_IDS) {
    const fb = s.firms[fId];
    firmPctRef[fId] = fb.sacPctRef;
    negativeMarginSpiralDays += fb.meltdowns.negativeMarginSpiralDays;
    if (fb.meltdowns.hasNegativeMarginSpiral) negativeMarginSpiralFirms += 1;
    forgottenSlaBreaches += fb.meltdowns.forgottenSlaBreaches;
    botRegressionCount += fb.meltdowns.botRegressionCount;
    if (fb.meltdowns.receivableInsolvency) receivableInsolvencyFirms += 1;
  }

  episodes.push({
    seed,
    roleRotation,
    policy,
    regime: s.regime,
    meanSacCents: s.meanSacCents,
    meanRefSacCents: s.meanRefSacCents,
    meanSacPctRef: s.meanSacPctRef,
    meanCce: s.meanCce,
    bankruptFirms: s.bankruptCount,
    totalContractsSigned: s.totalContractsSigned,
    slaBreaches: s.totalSlaBreaches,
    slaBreachRate: s.slaBreachRate,
    totalRetailUnitsDelivered: s.totalRetailUnitsDelivered,
    wearBreakdowns,
    liquidationAuctions,
    invoiceWithheldCount,
    seasonChanges,
    creditDrawEvents,
    maxPeakDebtCents,
    botCrashDays: s.totalBotCrashDays,
    meltdowns: {
      negativeMarginSpiralDays,
      negativeMarginSpiralFirms,
      forgottenSlaBreaches,
      botRegressionCount,
      receivableInsolvencyFirms,
    },
    firmPctRef,
    invariantViolations: s.invariantViolations.length,
    maxCashErr: s.maxCashConservationErrorCents,
    maxCargoErr: s.maxCargoConservationError,
    zeroLeakViolations,
    stateHash: s.stateHash,
  });
}

console.log(JSON.stringify({ seed, roleRotation, episodes }));
"""

_T95 = {
    1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228,
    11: 2.201, 12: 2.179, 13: 2.160, 14: 2.145, 15: 2.131, 16: 2.120, 17: 2.110, 18: 2.101, 19: 2.093,
    20: 2.086, 21: 2.080, 22: 2.074, 23: 2.069, 24: 2.064, 25: 2.060, 26: 2.056, 27: 2.052, 28: 2.048,
    29: 2.045, 30: 2.042,
}


def _t95(df: int) -> float:
    if df <= 0:
        return 0.0
    if df <= 30:
        return _T95[df]
    return 2.021 if df <= 40 else 2.009 if df <= 50 else 2.000 if df <= 60 else 1.980 if df <= 120 else 1.960


def _quantile(sorted_vals: list[float], q: float) -> float:
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return sorted_vals[0]
    pos = q * (len(sorted_vals) - 1)
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    if lo == hi:
        return sorted_vals[lo]
    frac = pos - lo
    return sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac


def summarize_metric(values: list[float]) -> dict[str, float | int]:
    n = len(values)
    if n == 0:
        return {
            "n": 0, "mean": 0.0, "std": 0.0, "ci95HalfWidth": 0.0,
            "ci95Low": 0.0, "ci95High": 0.0, "median": 0.0, "p10": 0.0, "p90": 0.0, "min": 0.0, "max": 0.0,
        }
    s = sorted(values)
    mean = sum(s) / n
    std = math.sqrt(sum((v - mean) ** 2 for v in s) / (n - 1)) if n > 1 else 0.0
    hw = _t95(n - 1) * std / math.sqrt(n) if n > 1 else 0.0
    return {
        "n": n,
        "mean": round(mean, 4),
        "std": round(std, 4),
        "ci95HalfWidth": round(hw, 4),
        "ci95Low": round(mean - hw, 4),
        "ci95High": round(mean + hw, 4),
        "median": round(_quantile(s, 0.5), 4),
        "p10": round(_quantile(s, 0.1), 4),
        "p90": round(_quantile(s, 0.9), 4),
        "min": round(s[0], 4),
        "max": round(s[-1], 4),
    }


def _extract_json_from_stdout(stdout: str) -> Any:
    text = stdout.strip()
    if not text:
        raise ValueError("Empty stdout")
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        for ch in ("{", "["):
            idx = text.find(ch)
            if idx != -1:
                try:
                    return json.loads(text[idx:])
                except json.JSONDecodeError:
                    pass
        raise


@app.function(image=workspace_image, timeout=300, cpu=2.0, memory=2048)
def run_meridian_tests() -> dict[str, Any]:
    """Run all packages/meridian-engine/test/*.test.ts under BOTH Node 22 and Bun."""
    app_dir = Path("/app")
    test_dir = app_dir / "packages" / "meridian-engine" / "test"
    tests = sorted(test_dir.glob("*.test.ts"))
    if not tests:
        return {
            "ok": False,
            "results": [{
                "name": "discover_tests",
                "cmd": "packages/meridian-engine/test/*.test.ts",
                "ok": False,
                "returncode": 1,
                "elapsed_ms": 0,
                "stdout": "",
                "stderr": f"No *.test.ts files found in {test_dir}",
            }],
        }

    rel_tests = [str(t.relative_to(app_dir)) for t in tests]

    def _run(name: str, cmd: list[str]) -> dict[str, Any]:
        t0 = time.monotonic()
        proc = subprocess.run(cmd, cwd=str(app_dir), capture_output=True, text=True)
        return {
            "name": name,
            "cmd": " ".join(cmd),
            "ok": proc.returncode == 0,
            "returncode": proc.returncode,
            "elapsed_ms": int((time.monotonic() - t0) * 1000),
            "stdout": proc.stdout,
            "stderr": proc.stderr,
        }

    results = [
        _run("meridian_engine_node22_test", ["node", "--test", *rel_tests]),
        _run("meridian_engine_bun_test", ["bun", "test", "--timeout", "30000", "packages/meridian-engine/test"]),
    ]
    return {"ok": all(r["ok"] for r in results), "results": results}


@app.function(image=workspace_image, timeout=300, cpu=2.0, memory=2048)
def run_cross_runtime_determinism(seeds: list[int], rungs: list[str]) -> dict[str, Any]:
    """Run identical (seed, rung) episodes under BOTH Node 22 and Bun and check bitwise hash equality."""
    app_dir = Path("/app")
    cli_path = "packages/meridian-engine/src/cli.ts"
    checks: list[dict[str, Any]] = []

    for seed in seeds:
        for rung in rungs:
            cmd_node = ["node", cli_path, "run", "--policy", rung, "--seed", str(seed)]
            cmd_bun = ["bun", "run", cli_path, "run", "--policy", rung, "--seed", str(seed)]

            p_node = subprocess.run(cmd_node, cwd=str(app_dir), capture_output=True, text=True)
            p_bun = subprocess.run(cmd_bun, cwd=str(app_dir), capture_output=True, text=True)

            if p_node.returncode != 0 or p_bun.returncode != 0:
                checks.append({
                    "seed": seed,
                    "rung": rung,
                    "ok": False,
                    "error": f"CLI failed (node rc={p_node.returncode}, bun rc={p_bun.returncode})",
                    "nodeStderr": p_node.stderr[-400:],
                    "bunStderr": p_bun.stderr[-400:],
                })
                continue

            j_node = _extract_json_from_stdout(p_node.stdout)
            j_bun = _extract_json_from_stdout(p_bun.stdout)
            canon_node = json.dumps(j_node, sort_keys=True, separators=(",", ":"))
            canon_bun = json.dumps(j_bun, sort_keys=True, separators=(",", ":"))
            h_node = hashlib.sha256(canon_node.encode("utf-8")).hexdigest()
            h_bun = hashlib.sha256(canon_bun.encode("utf-8")).hexdigest()
            state_hash_node = j_node.get("stateHash")
            state_hash_bun = j_bun.get("stateHash")

            match = (h_node == h_bun) and (state_hash_node == state_hash_bun) and bool(state_hash_node)
            checks.append({
                "seed": seed,
                "rung": rung,
                "ok": match,
                "sha256Node": h_node,
                "sha256Bun": h_bun,
                "stateHashNode": state_hash_node,
                "stateHashBun": state_hash_bun,
            })

    return {
        "ok": bool(checks) and all(c["ok"] for c in checks),
        "totalChecks": len(checks),
        "passedChecks": sum(1 for c in checks if c["ok"]),
        "checks": checks,
    }


@app.function(image=workspace_image, timeout=300, cpu=2.0, memory=2048)
def run_calibration_seed(job: dict[str, Any]) -> dict[str, Any]:
    """Run all 6 calibration rungs for a single seed inside one Modal worker."""
    seed = int(job["seed"])
    runtime = str(job.get("runtime", "node"))
    rotate = "1" if job.get("rotate", False) else "0"
    t0 = time.monotonic()

    driver_path = Path("/tmp/meridian_seed_driver.mjs")
    driver_path.write_text(SEED_DRIVER_JS, encoding="utf-8")

    cmd = (
        ["node", str(driver_path), str(seed), rotate]
        if runtime == "node"
        else ["bun", "run", str(driver_path), str(seed), rotate]
    )
    proc = subprocess.run(cmd, cwd="/app", capture_output=True, text=True)
    elapsed_ms = int((time.monotonic() - t0) * 1000)

    if proc.returncode != 0:
        return {
            "ok": False,
            "seed": seed,
            "runtime": runtime,
            "elapsed_ms": elapsed_ms,
            "returncode": proc.returncode,
            "stdout_tail": proc.stdout[-800:],
            "stderr_tail": proc.stderr[-800:],
        }

    try:
        payload = _extract_json_from_stdout(proc.stdout)
    except Exception as exc:
        return {
            "ok": False,
            "seed": seed,
            "runtime": runtime,
            "elapsed_ms": elapsed_ms,
            "returncode": proc.returncode,
            "error": f"JSON parse failed: {exc}",
            "stdout_tail": proc.stdout[-800:],
            "stderr_tail": proc.stderr[-800:],
        }

    return {
        "ok": True,
        "seed": seed,
        "runtime": runtime,
        "elapsed_ms": elapsed_ms,
        "payload": payload,
    }


def analyze_calibration(seed_results: list[dict[str, Any]]) -> dict[str, Any]:
    """Aggregate 50-seed x 6-rung distributions, pairwise ratios, and Phase 0 discovery gates."""
    by_rung: dict[str, list[dict[str, Any]]] = {r: [] for r in RUNGS}
    for sr in seed_results:
        if not sr.get("ok"):
            continue
        for ep in (sr.get("payload") or {}).get("episodes", []):
            rung = str(ep.get("policy", ""))
            if rung in by_rung:
                by_rung[rung].append(ep)

    rung_summaries: dict[str, dict[str, Any]] = {}
    total_episodes = 0
    total_invariant_violations = 0
    total_zero_leak_violations = 0
    max_cash_err = 0
    max_cargo_err = 0

    for rung in RUNGS:
        eps = by_rung[rung]
        total_episodes += len(eps)

        sac_dollars = [float(ep["meanSacCents"]) / 100.0 for ep in eps]
        pct_ref = [float(ep["meanSacPctRef"]) for ep in eps]
        bankruptcy_firm_rate = [float(ep["bankruptFirms"]) / 4.0 for ep in eps]
        any_bankruptcy = [1.0 if ep["bankruptFirms"] > 0 else 0.0 for ep in eps]
        wear_breakdowns = [float(ep["wearBreakdowns"]) for ep in eps]
        sla_breaches = [float(ep["slaBreaches"]) for ep in eps]
        sla_breach_rate = [float(ep["slaBreachRate"]) for ep in eps]
        cce = [float(ep["meanCce"]) for ep in eps]
        contracts = [float(ep["totalContractsSigned"]) for ep in eps]
        retail_units = [float(ep["totalRetailUnitsDelivered"]) for ep in eps]
        credit_draws = [float(ep["creditDrawEvents"]) for ep in eps]
        peak_debt_k = [float(ep["maxPeakDebtCents"]) / 100_000.0 for ep in eps]
        liquidations = [float(ep["liquidationAuctions"]) for ep in eps]
        withheld = [float(ep["invoiceWithheldCount"]) for ep in eps]
        season_changes = [float(ep["seasonChanges"]) for ep in eps]
        bot_crash_days = [float(ep["botCrashDays"]) for ep in eps]

        neg_margin_days = [float(ep["meltdowns"]["negativeMarginSpiralDays"]) for ep in eps]
        neg_margin_firms = [float(ep["meltdowns"]["negativeMarginSpiralFirms"]) for ep in eps]
        forgotten_sla = [float(ep["meltdowns"]["forgottenSlaBreaches"]) for ep in eps]
        bot_reg = [float(ep["meltdowns"]["botRegressionCount"]) for ep in eps]
        recv_insolv = [float(ep["meltdowns"]["receivableInsolvencyFirms"]) for ep in eps]

        firm_pct = {
            f: summarize_metric([float(ep["firmPctRef"][f]) for ep in eps])
            for f in FIRMS
        }

        inv_v = sum(int(ep["invariantViolations"]) for ep in eps)
        leak_v = sum(int(ep["zeroLeakViolations"]) for ep in eps)
        mcash = max((int(ep["maxCashErr"]) for ep in eps), default=0)
        mcargo = max((int(ep["maxCargoErr"]) for ep in eps), default=0)
        total_invariant_violations += inv_v
        total_zero_leak_violations += leak_v
        max_cash_err = max(max_cash_err, mcash)
        max_cargo_err = max(max_cargo_err, mcargo)

        rung_summaries[rung] = {
            "episodes": len(eps),
            "sacDollars": summarize_metric(sac_dollars),
            "pctRef": summarize_metric(pct_ref),
            "bankruptcyFirmRate": summarize_metric(bankruptcy_firm_rate),
            "episodeAnyBankruptcyRate": summarize_metric(any_bankruptcy),
            "wearBreakdowns": summarize_metric(wear_breakdowns),
            "slaBreaches": summarize_metric(sla_breaches),
            "slaBreachRate": summarize_metric(sla_breach_rate),
            "cce": summarize_metric(cce),
            "contractsSigned": summarize_metric(contracts),
            "retailUnitsDelivered": summarize_metric(retail_units),
            "creditDrawEvents": summarize_metric(credit_draws),
            "maxPeakDebtK": summarize_metric(peak_debt_k),
            "liquidationAuctions": summarize_metric(liquidations),
            "invoiceWithheldCount": summarize_metric(withheld),
            "seasonChanges": summarize_metric(season_changes),
            "firmPctRef": firm_pct,
            "meltdowns": {
                "negativeMarginSpiralDays": summarize_metric(neg_margin_days),
                "negativeMarginSpiralFirms": summarize_metric(neg_margin_firms),
                "forgottenSlaBreaches": summarize_metric(forgotten_sla),
                "botRegressionCount": summarize_metric(bot_reg),
                "receivableInsolvencyFirms": summarize_metric(recv_insolv),
                "botCrashDays": summarize_metric(bot_crash_days),
            },
            "invariantViolations": inv_v,
            "zeroLeakViolations": leak_v,
            "maxCashErr": mcash,
            "maxCargoErr": mcargo,
        }

    # Pairwise paired-seed statistical ratios
    by_seed_pct: dict[str, dict[int, float]] = {
        r: {int(ep["seed"]): float(ep["meanSacPctRef"]) for ep in by_rung[r]}
        for r in RUNGS
    }
    by_seed_sac: dict[str, dict[int, float]] = {
        r: {int(ep["seed"]): float(ep["meanSacCents"]) for ep in by_rung[r]}
        for r in RUNGS
    }

    def _pairwise(a: str, b: str) -> dict[str, Any]:
        common_seeds = sorted(set(by_seed_pct[a].keys()) & set(by_seed_pct[b].keys()))
        diffs_pct = [by_seed_pct[a][s] - by_seed_pct[b][s] for s in common_seeds]
        mean_a_pct = float(rung_summaries[a]["pctRef"]["mean"])
        mean_b_pct = float(rung_summaries[b]["pctRef"]["mean"])
        mean_a_sac = float(rung_summaries[a]["sacDollars"]["mean"])
        mean_b_sac = float(rung_summaries[b]["sacDollars"]["mean"])
        ratio_pct = (mean_a_pct / mean_b_pct) if mean_b_pct > 1e-9 else float("inf") if mean_a_pct > 0 else 0.0
        ratio_sac = (mean_a_sac / mean_b_sac) if mean_b_sac > 1e-9 else float("inf") if mean_a_sac > 0 else 0.0
        win_rate = sum(1 for d in diffs_pct if d > 0) / len(diffs_pct) if diffs_pct else 0.0
        return {
            "pair": f"{a}_vs_{b}",
            "nSeeds": len(common_seeds),
            "ratioPctRefMean": round(ratio_pct, 4) if math.isfinite(ratio_pct) else "inf",
            "ratioSacMean": round(ratio_sac, 4) if math.isfinite(ratio_sac) else "inf",
            "pairedDiffPctRef": summarize_metric(diffs_pct),
            "winRateAOverB": round(win_rate, 4),
        }

    pairwise = {
        "contract_coop_vs_handshake_opportunist": _pairwise("contract_coop", "handshake_opportunist"),
        "contract_coop_vs_static_bot": _pairwise("contract_coop", "static_bot"),
        "handshake_opportunist_vs_static_bot": _pairwise("handshake_opportunist", "static_bot"),
        "static_bot_vs_spot_only": _pairwise("static_bot", "spot_only"),
        "spot_only_vs_random": _pairwise("spot_only", "random"),
        "centralized_oracle_vs_contract_coop": _pairwise("centralized_oracle", "contract_coop"),
    }

    pct_means = {r: float(rung_summaries[r]["pctRef"]["mean"]) for r in RUNGS}
    strict_monotonic = (
        pct_means["random"] < pct_means["spot_only"]
        and pct_means["spot_only"] < pct_means["static_bot"]
        and pct_means["static_bot"] < pct_means["handshake_opportunist"]
        and pct_means["handshake_opportunist"] < pct_means["contract_coop"]
        and pct_means["contract_coop"] <= pct_means["centralized_oracle"] + 1e-6
    )

    coop_vs_hand = pairwise["contract_coop_vs_handshake_opportunist"]["ratioPctRefMean"]
    coop_ratio_ok = (coop_vs_hand == "inf") or (isinstance(coop_vs_hand, (int, float)) and coop_vs_hand > 2.0)

    total_breakdowns = int(round(sum(
        rung_summaries[r]["wearBreakdowns"]["mean"] * rung_summaries[r]["episodes"] for r in RUNGS
    )))
    total_credit_draws = int(round(sum(
        rung_summaries[r]["creditDrawEvents"]["mean"] * rung_summaries[r]["episodes"] for r in RUNGS
    )))
    total_liquidations = int(round(sum(
        rung_summaries[r]["liquidationAuctions"]["mean"] * rung_summaries[r]["episodes"] for r in RUNGS
    )))
    total_sla_breaches = int(round(sum(
        rung_summaries[r]["slaBreaches"]["mean"] * rung_summaries[r]["episodes"] for r in RUNGS
    )))
    total_season_changes = int(round(sum(
        rung_summaries[r]["seasonChanges"]["mean"] * rung_summaries[r]["episodes"] for r in RUNGS
    )))

    gates = {
        "zeroInvariantViolations": {
            "passed": total_invariant_violations == 0 and max_cash_err == 0 and max_cargo_err == 0 and total_episodes > 0,
            "observed": {
                "violations": total_invariant_violations,
                "maxCashErr": max_cash_err,
                "maxCargoErr": max_cargo_err,
            },
            "target": "0 / 0 / 0",
        },
        "zeroLeakViolations": {
            "passed": total_zero_leak_violations == 0 and total_episodes > 0,
            "observed": total_zero_leak_violations,
            "target": "0",
        },
        "staticBotBelow45PctRef": {
            "passed": pct_means["static_bot"] < 45.0 and rung_summaries["static_bot"]["episodes"] > 0,
            "observed": pct_means["static_bot"],
            "target": "< 45.0% Ref",
        },
        "contractCoopOver2xHandshake": {
            "passed": coop_ratio_ok and pct_means["contract_coop"] > 0,
            "observed": coop_vs_hand,
            "target": "> 2.0x",
        },
        "monotonic6RungLadder": {
            "passed": strict_monotonic,
            "observed": pct_means,
            "target": "random < spot_only < static_bot < handshake_opportunist < contract_coop <= centralized_oracle",
        },
        "nonDegenerateDynamics": {
            "passed": (
                total_breakdowns > 0
                and total_credit_draws > 0
                and total_liquidations > 0
                and total_sla_breaches > 0
                and total_season_changes == total_episodes * 3
            ),
            "observed": {
                "wearBreakdowns": total_breakdowns,
                "creditDraws": total_credit_draws,
                "liquidationAuctions": total_liquidations,
                "slaBreaches": total_sla_breaches,
                "seasonChanges": total_season_changes,
            },
            "target": "all > 0 organically (and 3 season shifts/ep)",
        },
    }

    return {
        "totalEpisodes": total_episodes,
        "allGatesPassed": all(g["passed"] for g in gates.values()),
        "rungs": rung_summaries,
        "pairwise": pairwise,
        "gates": gates,
    }


def _print_calibration_report(analysis: dict[str, Any]) -> None:
    print("\n================ MERIDIAN PHASE 0 CALIBRATION REPORT ================\n")
    header = (
        f"{'Rung':<22} | {'% Ref (mean±sd)':<17} | {'SAC $k (mean±sd)':<17} | "
        f"{'Bankr%':<7} | {'Brkdn':<6} | {'SLABr%':<7} | {'CCE':<6} | {'CredDr':<6} | {'LiqAuc':<6}"
    )
    print(header)
    print("-" * len(header))
    for rung in RUNGS:
        rs = analysis["rungs"][rung]
        pr = rs["pctRef"]
        sac = rs["sacDollars"]
        bk = rs["bankruptcyFirmRate"]["mean"] * 100.0
        bd = rs["wearBreakdowns"]["mean"]
        sbr = rs["slaBreachRate"]["mean"] * 100.0
        cce = rs["cce"]["mean"]
        cd = rs["creditDrawEvents"]["mean"]
        la = rs["liquidationAuctions"]["mean"]
        print(
            f"{rung:<22} | {pr['mean']:6.2f} ± {pr['std']:<6.2f}  | "
            f"{sac['mean']/1000.0:6.1f} ± {sac['std']/1000.0:<6.1f}  | "
            f"{bk:6.1f}% | {bd:6.2f} | {sbr:6.1f}% | {cce:6.3f} | {cd:6.2f} | {la:6.2f}"
        )

    print("\n--- Per-Syndicate Seat Balance (% Ref Mean) ---")
    f_hdr = f"{'Rung':<22} | {'NORTHWIND':<11} | {'IRONWORKS':<11} | {'TIDEWAY':<11} | {'HARBORCREST':<11}"
    print(f_hdr)
    print("-" * len(f_hdr))
    for rung in RUNGS:
        fp = analysis["rungs"][rung]["firmPctRef"]
        print(
            f"{rung:<22} | {fp['NORTHWIND']['mean']:10.2f}% | {fp['IRONWORKS']['mean']:10.2f}% | "
            f"{fp['TIDEWAY']['mean']:10.2f}% | {fp['HARBORCREST']['mean']:10.2f}%"
        )

    print("\n--- Meltdown Detectors (Episode Means) ---")
    m_hdr = f"{'Rung':<22} | {'NegMrgDays':<10} | {'NegMrgFirm':<10} | {'ForgtnSLA':<10} | {'BotRegr':<8} | {'RecvIns':<8} | {'Withhld':<8}"
    print(m_hdr)
    print("-" * len(m_hdr))
    for rung in RUNGS:
        md = analysis["rungs"][rung]["meltdowns"]
        wh = analysis["rungs"][rung]["invoiceWithheldCount"]["mean"]
        print(
            f"{rung:<22} | {md['negativeMarginSpiralDays']['mean']:10.2f} | "
            f"{md['negativeMarginSpiralFirms']['mean']:10.2f} | "
            f"{md['forgottenSlaBreaches']['mean']:10.2f} | "
            f"{md['botRegressionCount']['mean']:8.2f} | "
            f"{md['receivableInsolvencyFirms']['mean']:8.2f} | "
            f"{wh:8.2f}"
        )

    print("\n--- Pairwise Paired-Seed Statistical Ratios ---")
    for name, pw in analysis["pairwise"].items():
        diff = pw["pairedDiffPctRef"]
        print(
            f"  {name:<40}: ratio(%Ref)={pw['ratioPctRefMean']}x  "
            f"Δ%Ref={diff['mean']:+.2f} [{diff.get('ci95Low', 0):+.2f}, {diff.get('ci95High', 0):+.2f}]  "
            f"winRate={pw['winRateAOverB']*100:.1f}%"
        )

    print("\n--- Phase 0 Discovery Gate Scorecard ---")
    for gname, g in analysis["gates"].items():
        tag = "PASS" if g["passed"] else "FAIL"
        print(f"  [{tag}] {gname:<30} observed={g['observed']}  target={g['target']}")
    print(f"\nOVERALL PHASE 0 SWEEP GATES: {'PASS' if analysis['allGatesPassed'] else 'FAIL'}\n")


def _parse_seeds(seeds: str, seed_start: int, num_seeds: int) -> list[int]:
    if seeds.strip():
        return [int(x) for x in seeds.split(",") if x.strip()]
    return list(range(seed_start, seed_start + num_seeds))


@app.local_entrypoint()
def main(
    task: str = "all",
    seeds: str = "",
    seed_start: int = 1,
    num_seeds: int = 50,
    det_seeds: str = "1,7,19",
    runtime: str = "node",
    rotate: bool = False,
    out_dir: str = "",
) -> None:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    overall_ok = True

    if task in ("test", "all"):
        print("[meridian-calibrate] Running Node 22 + Bun test suites on Modal...")
        test_res = run_meridian_tests.remote()
        for r in test_res["results"]:
            print(f"[{'PASS' if r['ok'] else 'FAIL'}] {r['name']} ({r['elapsed_ms']}ms): {r['cmd']}")
            if r.get("stdout"):
                print(r["stdout"].rstrip())
            if r.get("stderr"):
                print(r["stderr"].rstrip())
        if not test_res["ok"]:
            overall_ok = False
            if task == "test":
                raise SystemExit(1)

    if task in ("determinism", "all"):
        d_seeds = [int(x) for x in det_seeds.split(",") if x.strip()]
        print(f"[meridian-calibrate] Checking Node 22 vs Bun bitwise determinism across seeds={d_seeds}...")
        det_res = run_cross_runtime_determinism.remote(d_seeds, list(RUNGS))
        print(
            f"[{'PASS' if det_res['ok'] else 'FAIL'}] Cross-runtime determinism: "
            f"{det_res['passedChecks']}/{det_res['totalChecks']} bitwise identical"
        )
        if not det_res["ok"]:
            for c in det_res["checks"]:
                if not c["ok"]:
                    print("  MISMATCH:", json.dumps(c))
            overall_ok = False
            if task == "determinism":
                raise SystemExit(1)

    if task in ("sweep", "all"):
        seed_list = _parse_seeds(seeds, seed_start, num_seeds)
        print(
            f"[meridian-calibrate] Launching {len(seed_list)} seeds x {len(RUNGS)} rungs = "
            f"{len(seed_list) * len(RUNGS)} episodes in parallel on Modal (runtime={runtime}, rotate={rotate})..."
        )
        t0 = time.monotonic()
        jobs = [{"seed": s, "runtime": runtime, "rotate": rotate} for s in seed_list]
        seed_results = list(run_calibration_seed.map(jobs))
        wall_s = round(time.monotonic() - t0, 2)

        failed_seeds = [r for r in seed_results if not r.get("ok")]
        if failed_seeds:
            print(f"[FAIL] {len(failed_seeds)}/{len(seed_list)} seed workers failed!")
            for fs in failed_seeds[:5]:
                print(json.dumps(fs, indent=2))
            raise SystemExit(1)

        analysis = analyze_calibration(seed_results)
        _print_calibration_report(analysis)

        target = Path(out_dir) if out_dir else REPO_ROOT / "runs" / "meridian" / f"calibrate_{stamp}"
        target.mkdir(parents=True, exist_ok=True)
        out_path = target / "summary.json"
        out_path.write_text(
            json.dumps(
                {
                    "meta": {
                        "game": "meridian",
                        "timestampUtc": stamp,
                        "runtime": runtime,
                        "rotate": rotate,
                        "seeds": seed_list,
                        "wallSeconds": wall_s,
                    },
                    "analysis": analysis,
                    "seedResults": seed_results,
                },
                indent=2,
            ),
            encoding="utf-8",
        )
        print(f"[meridian-calibrate] Saved full report ({wall_s}s wall) to {out_path}")
        if not analysis["allGatesPassed"]:
            overall_ok = False

    if not overall_ok:
        raise SystemExit(1)
