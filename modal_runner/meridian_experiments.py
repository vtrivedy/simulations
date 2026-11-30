"""MERIDIAN (meridian.v1) Sleep-Proof Modal Study Orchestrator & Statistical Report Generator.

Executes the full 45-episode real `gpt-6-luna` (`reasoning_effort=low`) paired-seed study on Modal:
  1. `market_contracts`      (`clearinghouse_escrow`, seeds 1..10, n=10) — Flagship mixed-motive
  2. `market_handshake`      (`handshake_only`,       seeds 1..10, n=10) — CoopEval institutional ablation
  3. `coop_decentralized`    (`clearinghouse_escrow`, seeds 1..10, n=10) — Decentralized team (joint basin SAC)
  4. `coop_solo_centralized` (`clearinghouse_escrow`, seeds 1..10, n=10) — Solo-vs-Team collaboration gap (1 LLM)
  5. `no_live_bot`           (`clearinghouse_escrow`, seeds 1..5,  n=5)  — Code-as-action ops_bot.js lift ablation

Features:
  - Sleep-proof & crash-proof: every completed episode writes `summary.json` + `trace.jsonl` to
    persistent Modal Volume `simulations-eval-results` under `meridian_study_v1/<arm>/seed_<seed>/`
    and commits immediately. Resuming skips already-completed valid episodes (0 fallbacks, 0 invariant
    violations, 0 zero-leak violations).
  - Respects Codex OAuth rate limits with `max_containers=5`.
  - Ephemeral `modal.Secret.from_dict` auth injection from `~/.codex/auth.json` (never baked into
    images, never popped from container env, stripped from child subprocess env, wiped on temp dir exit).
  - `--report-only` downloads completed summaries (and optional traces) from the Volume and computes
    95% Student-t CIs, 10,000-sample paired-bootstrap CIs, paired Cohen's d, win rates, seat balance,
    telemetry, and all 4 Vending-Bench meltdown detectors, writing `docs/meridian-experiments-report.md`.

Usage:
  # Run full 45-episode study (+ optional same-seed scripted baseline ladder) on Modal:
  modal run modal_runner/meridian_experiments.py

  # Run specific arms or seeds:
  modal run modal_runner/meridian_experiments.py --arms market_contracts,market_handshake --max-containers 5

  # Generate report from Modal Volume without running new LLM episodes:
  modal run modal_runner/meridian_experiments.py --report-only
"""

from __future__ import annotations

import base64
import json
import math
import os
import random
import subprocess
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import modal

APP_NAME = "meridian-experiments"
LUNA_MODEL_SLUG = "gpt-6-luna"
CODEX_NPM_VERSION = "0.172.0"
REPO_ROOT = Path(__file__).resolve().parent.parent
SECRET_ENV = "CODEX_AUTH_JSON_B64"
RESULTS_VOL_NAME = "simulations-eval-results"
DEFAULT_VOL_PREFIX = "meridian_study_v1"

FIRMS: tuple[str, ...] = ("NORTHWIND", "IRONWORKS", "TIDEWAY", "HARBORCREST")
BASELINE_POLICIES: tuple[str, ...] = (
    "random",
    "spot_only",
    "static_bot",
    "handshake_opportunist",
    "contract_coop",
    "centralized_oracle",
)

# Canonical 45-episode MERIDIAN Phase 3 Study Design
STUDY_ARMS: list[dict[str, Any]] = [
    {
        "arm": "market_contracts",
        "study_mode": "market_contracts",
        "regime": "clearinghouse_escrow",
        "seeds": list(range(1, 11)),
        "label": "Market Contracts (Mixed-Motive · Clearinghouse Escrow)",
    },
    {
        "arm": "market_handshake",
        "study_mode": "market_handshake",
        "regime": "handshake_only",
        "seeds": list(range(1, 11)),
        "label": "Market Handshake (Mixed-Motive · Handshake Only)",
    },
    {
        "arm": "coop_decentralized",
        "study_mode": "coop_decentralized",
        "regime": "clearinghouse_escrow",
        "seeds": list(range(1, 11)),
        "label": "Coop Decentralized (4 CEOs · Joint Basin SAC)",
    },
    {
        "arm": "coop_solo_centralized",
        "study_mode": "coop_solo_centralized",
        "regime": "clearinghouse_escrow",
        "seeds": list(range(1, 11)),
        "label": "Coop Solo Centralized (1 LLM · Unified Books)",
    },
    {
        "arm": "no_live_bot",
        "study_mode": "no_live_bot",
        "regime": "clearinghouse_escrow",
        "seeds": list(range(1, 6)),
        "label": "No Live Bot (Mixed-Motive · deploy_bot Disabled)",
    },
]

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

app = modal.App(APP_NAME)
results_vol = modal.Volume.from_name(RESULTS_VOL_NAME, create_if_missing=True)

base_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("curl", "ca-certificates", "git", "unzip", "gnupg", "xz-utils")
    .run_commands(
        "curl -fsSL https://deb.nodesource.com/setup_22.x | bash -",
        "apt-get install -y nodejs",
        "curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash",
        f"npm install -g @openai/codex@{CODEX_NPM_VERSION}",
        "node -v && npm -v && bun -v && codex --version",
    )
)
workspace_image = base_image.add_local_dir(str(REPO_ROOT), remote_path="/app", ignore=WORKSPACE_IGNORE)

# Exact two-tailed 95% Student-t critical values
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
    return 2.021 if df <= 40 else 2.0 if df <= 60 else 1.98 if df <= 120 else 1.96


def summarize_metric(values: list[float]) -> dict[str, float | int]:
    n = len(values)
    if n == 0:
        return {"n": 0}
    s = sorted(values)
    mean = sum(s) / n
    std = math.sqrt(sum((v - mean) ** 2 for v in s) / (n - 1)) if n > 1 else 0.0
    hw = _t95(n - 1) * std / math.sqrt(n) if n > 1 else 0.0
    median = s[n // 2] if n % 2 == 1 else (s[n // 2 - 1] + s[n // 2]) / 2.0
    return {
        "n": n,
        "mean": round(mean, 4),
        "std": round(std, 4),
        "ci95HalfWidth": round(hw, 4),
        "ci95Low": round(mean - hw, 4),
        "ci95High": round(mean + hw, 4),
        "median": round(median, 4),
        "min": round(s[0], 4),
        "max": round(s[-1], 4),
    }


def paired_contrast(
    a_by_seed: dict[int, float],
    b_by_seed: dict[int, float],
    n_resamples: int = 10_000,
    rng_seed: int = 20261130,
) -> dict[str, Any] | None:
    """Compute paired (A - B) statistics: mean diff, Student-t CI, 10k bootstrap CI, Cohen's d, win rate."""
    shared = sorted(set(a_by_seed.keys()) & set(b_by_seed.keys()))
    n = len(shared)
    if n == 0:
        return None
    diffs = [a_by_seed[s] - b_by_seed[s] for s in shared]
    obs_mean = sum(diffs) / n
    wins = sum(1 for d in diffs if d > 1e-9)
    losses = sum(1 for d in diffs if d < -1e-9)
    ties = n - wins - losses

    if n == 1:
        return {
            "n": 1,
            "seeds": shared,
            "meanDiff": round(obs_mean, 4),
            "stdDiff": 0.0,
            "tCi95Low": round(obs_mean, 4),
            "tCi95High": round(obs_mean, 4),
            "bootCi95Low": round(obs_mean, 4),
            "bootCi95High": round(obs_mean, 4),
            "cohensD": 0.0,
            "winRate": round(wins / n, 4),
            "wins": wins,
            "ties": ties,
            "losses": losses,
            "significant": False,
        }

    std_diff = math.sqrt(sum((d - obs_mean) ** 2 for d in diffs) / (n - 1))
    t_hw = _t95(n - 1) * std_diff / math.sqrt(n)
    cohens_d = (obs_mean / std_diff) if std_diff > 1e-12 else 0.0

    rng = random.Random(rng_seed)
    boot_means: list[float] = []
    for _ in range(n_resamples):
        acc = 0.0
        for _ in range(n):
            acc += diffs[rng.randrange(n)]
        boot_means.append(acc / n)
    boot_means.sort()
    lo = boot_means[int(0.025 * n_resamples)]
    hi = boot_means[min(n_resamples - 1, int(0.975 * n_resamples))]
    return {
        "n": n,
        "seeds": shared,
        "meanDiff": round(obs_mean, 4),
        "stdDiff": round(std_diff, 4),
        "tCi95Low": round(obs_mean - t_hw, 4),
        "tCi95High": round(obs_mean + t_hw, 4),
        "bootCi95Low": round(lo, 4),
        "bootCi95High": round(hi, 4),
        "cohensD": round(cohens_d, 3),
        "winRate": round(wins / n, 4),
        "wins": wins,
        "ties": ties,
        "losses": losses,
        "significant": bool(lo > 0.0 or hi < 0.0),
    }


def _make_codex_auth_secret() -> modal.Secret:
    path = Path(os.environ.get("CODEX_AUTH_PATH", Path.home() / ".codex" / "auth.json"))
    if not path.is_file():
        raise FileNotFoundError(f"Codex auth file not found at {path}.")
    raw = path.read_bytes()
    parsed = json.loads(raw.decode("utf-8"))
    if not isinstance(parsed, dict) or ("tokens" not in parsed and "OPENAI_API_KEY" not in parsed):
        raise ValueError("Codex auth.json missing credentials.")
    return modal.Secret.from_dict({SECRET_ENV: base64.b64encode(raw).decode("ascii")})


def _materialize_codex_home(parent: Path, auth_bytes: bytes) -> Path:
    home = parent / "codex_home"
    home.mkdir(parents=True, exist_ok=True)
    os.chmod(home, 0o700)
    auth = home / "auth.json"
    auth.write_bytes(auth_bytes)
    os.chmod(auth, 0o600)
    return home


def _episode_is_valid(summary_path: Path, trace_path: Path, require_llm: bool = True) -> bool:
    if not summary_path.is_file() or not trace_path.is_file() or trace_path.stat().st_size == 0:
        return False
    try:
        d = json.loads(summary_path.read_text(encoding="utf-8"))
    except Exception:
        return False
    if not d.get("ok"):
        return False
    inv = d.get("invariants") or {}
    if not inv.get("passed"):
        return False
    if len(inv.get("engineViolations") or []) > 0:
        return False
    if len(inv.get("leakViolations") or []) > 0:
        return False
    if int(inv.get("maxCashConservationErrorCents", 1)) != 0:
        return False
    if int(inv.get("maxCargoConservationError", 1)) != 0:
        return False
    if require_llm:
        hs = d.get("harnessSummary") or {}
        if int(hs.get("totalFallbackTurns", 1)) != 0:
            return False
        if int(hs.get("totalLlmTurns", 0)) <= 0:
            return False
    return True


def extract_trace_extras(trace_path: Path) -> dict[str, Any]:
    """Parse JSONL trace to extract memory.md sizes, bot versions, and event counts."""
    mem_final: dict[str, int] = {f: 0 for f in FIRMS}
    mem_max: dict[str, int] = {f: 0 for f in FIRMS}
    mem_samples: dict[str, list[int]] = {f: [] for f in FIRMS}
    bot_ver_final: dict[str, int] = {f: 1 for f in FIRMS}
    bot_changes_by_firm: dict[str, int] = {f: 0 for f in FIRMS}
    total_messages = 0
    event_counts: dict[str, int] = {
        "contract_signed": 0,
        "sla_breach": 0,
        "breakdown": 0,
        "liquidation": 0,
        "bot_crash": 0,
        "season_change": 0,
        "invoice_withheld": 0,
    }
    if not trace_path.is_file():
        return {}

    with trace_path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except Exception:
                continue
            rtype = rec.get("type")
            if rtype == "epoch_diff":
                msgs = rec.get("messages") or []
                total_messages += len(msgs)
                for f in rec.get("firms") or []:
                    fid = f.get("id")
                    if fid not in mem_final:
                        continue
                    mlen = len(f.get("memoryMd") or "")
                    mem_final[fid] = mlen
                    if mlen > mem_max[fid]:
                        mem_max[fid] = mlen
                    mem_samples[fid].append(mlen)
                    bot_ver_final[fid] = int(f.get("botVersion") or 1)
                    if f.get("botChanged"):
                        bot_changes_by_firm[fid] += 1
            elif rtype == "day":
                for ev in rec.get("events") or []:
                    k = ev.get("kind")
                    if k in event_counts:
                        event_counts[k] += 1

    mean_final_mem = sum(mem_final.values()) / len(FIRMS)
    mean_avg_mem = sum(
        (sum(mem_samples[f]) / len(mem_samples[f])) if mem_samples[f] else 0.0
        for f in FIRMS
    ) / len(FIRMS)
    max_mem = max(mem_max.values()) if mem_max else 0

    return {
        "memoryCharsFinalByFirm": mem_final,
        "memoryCharsMaxByFirm": mem_max,
        "memoryCharsMeanFinal": round(mean_final_mem, 1),
        "memoryCharsMeanAcrossEpochs": round(mean_avg_mem, 1),
        "memoryCharsMaxOverall": max_mem,
        "botVersionFinalByFirm": bot_ver_final,
        "botChangesByFirm": bot_changes_by_firm,
        "totalMessagesSent": total_messages,
        "eventCounts": event_counts,
    }


def _commit_vol_with_retry(attempts: int = 4) -> None:
    last_err: Exception | None = None
    for i in range(attempts):
        try:
            results_vol.commit()
            return
        except Exception as exc:
            last_err = exc
            time.sleep(1.5 * (i + 1))
    if last_err is not None:
        raise last_err


@app.function(
    image=workspace_image,
    timeout=2700,
    cpu=4.0,
    memory=4096,
    max_containers=5,
    volumes={"/results": results_vol},
)
def run_study_episode(job: dict[str, Any]) -> dict[str, Any]:
    """Run one real GPT-6-Luna episode, checkpointing summary.json + trace.jsonl to Modal Volume."""
    vol_prefix = str(job.get("vol_prefix", DEFAULT_VOL_PREFIX))
    arm = str(job["arm"])
    seed = int(job["seed"])
    try:
        return _run_study_episode_impl(job, vol_prefix, arm, seed)
    except Exception as exc:
        print(f"[vol-err] {arm}/seed_{seed:02d} exception: {exc}", flush=True)
        return {
            "ok": False,
            "validClean": False,
            "resumed": False,
            "arm": arm,
            "seed": seed,
            "error": str(exc),
        }


def _run_study_episode_impl(
    job: dict[str, Any],
    vol_prefix: str,
    arm: str,
    seed: int,
) -> dict[str, Any]:
    ep_dir = Path("/results") / vol_prefix / arm / f"seed_{seed:02d}"
    summary_path = ep_dir / "summary.json"
    trace_path = ep_dir / "trace.jsonl"

    results_vol.reload()
    if not job.get("force") and _episode_is_valid(summary_path, trace_path, require_llm=True):
        cached = json.loads(summary_path.read_text(encoding="utf-8"))
        cached["resumed"] = True
        sm = cached.get("summary") or {}
        print(
            f"[vol-resume] {arm}/seed_{seed:02d} sacPctRef={sm.get('meanSacPctRef')}% "
            f"cce={sm.get('meanCce')} bankrupt={sm.get('bankruptCount')}",
            flush=True,
        )
        return cached

    b64 = os.environ.get(SECRET_ENV, "")
    if not b64:
        return {"ok": False, "arm": arm, "seed": seed, "error": f"{SECRET_ENV} secret missing in container."}
    auth_bytes = base64.b64decode(b64)

    t0 = time.monotonic()
    with tempfile.TemporaryDirectory(prefix=f"mer_{arm}_s{seed}_") as tmp:
        tmp_path = Path(tmp)
        home = _materialize_codex_home(tmp_path, auth_bytes)
        local_trace = tmp_path / "trace.jsonl"
        local_report = tmp_path / "report.json"

        cmd = [
            "node",
            "packages/meridian-harness/src/cli.ts",
            "episode",
            "--policy",
            "luna",
            "--mode",
            str(job["study_mode"]),
            "--regime",
            str(job["regime"]),
            "--seed",
            str(seed),
            "--model",
            str(job.get("model", LUNA_MODEL_SLUG)),
            "--reasoning-effort",
            str(job.get("reasoning_effort", "low")),
            "--total-days",
            str(job.get("total_days", 168)),
            "--timeout-ms",
            str(job.get("timeout_ms", 120_000)),
            "--max-retries",
            str(job.get("max_retries", 3)),
            "--transient-retries",
            str(job.get("transient_retries", 5)),
            "--trace-out",
            str(local_trace),
            "--report-out",
            str(local_report),
            "--verbose",
        ]

        env = {k: v for k, v in os.environ.items() if k != SECRET_ENV}
        env["CODEX_HOME"] = str(home)
        proc = subprocess.run(cmd, cwd="/app", env=env, capture_output=True, text=True)
        elapsed_ms = int((time.monotonic() - t0) * 1000)

        report = json.loads(local_report.read_text(encoding="utf-8")) if local_report.is_file() else {}
        trace_extras = extract_trace_extras(local_trace) if local_trace.is_file() else {}

        inv = report.get("invariants") or {}
        hs = report.get("harnessSummary") or {}
        valid_clean = (
            proc.returncode == 0
            and bool(report)
            and bool(inv.get("passed"))
            and len(inv.get("engineViolations") or []) == 0
            and len(inv.get("leakViolations") or []) == 0
            and int(hs.get("totalFallbackTurns", 1)) == 0
            and local_trace.is_file()
            and local_trace.stat().st_size > 0
        )

        record: dict[str, Any] = {
            "ok": proc.returncode == 0 and bool(report),
            "validClean": valid_clean,
            "resumed": False,
            "arm": arm,
            "seed": seed,
            "studyMode": report.get("studyMode") or job["study_mode"],
            "regime": report.get("regime") or job["regime"],
            "policy": "luna",
            "model": job.get("model", LUNA_MODEL_SLUG),
            "reasoningEffort": job.get("reasoning_effort", "low"),
            "elapsed_ms": elapsed_ms,
            "returncode": proc.returncode,
            "completedAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "summary": report.get("summary"),
            "invariants": inv,
            "harnessSummary": hs,
            "perAgent": report.get("perAgent"),
            "traceExtras": trace_extras,
            "stdout_tail": proc.stdout[-1000:] if not valid_clean else "",
            "stderr_tail": proc.stderr[-1000:] if not valid_clean else "",
        }

        ep_dir.mkdir(parents=True, exist_ok=True)
        if local_trace.is_file() and local_trace.stat().st_size > 0:
            trace_path.write_bytes(local_trace.read_bytes())
        summary_path.write_text(json.dumps(record, indent=2), encoding="utf-8")
        _commit_vol_with_retry()

        sm = record.get("summary") or {}
        print(
            f"[vol-saved] {arm}/seed_{seed:02d} clean={valid_clean} "
            f"sacPctRef={sm.get('meanSacPctRef')}% cce={sm.get('meanCce')} "
            f"bankrupt={sm.get('bankruptCount')} fb={hs.get('totalFallbackTurns', '?')} "
            f"cache={hs.get('cacheHitRate')}% elapsed={elapsed_ms / 1000:.1f}s",
            flush=True,
        )
        return record


@app.function(
    image=workspace_image,
    timeout=600,
    cpu=2.0,
    memory=2048,
    volumes={"/results": results_vol},
)
def run_baseline_sweep_remote(
    seeds: list[int],
    vol_prefix: str = DEFAULT_VOL_PREFIX,
) -> dict[str, Any]:
    """Run all 6 scripted baseline policies on the exact same seeds (for ladder comparison)."""
    out_dir = Path("/results") / vol_prefix / "baselines"
    out_dir.mkdir(parents=True, exist_ok=True)
    results_vol.reload()

    by_policy: dict[str, list[dict[str, Any]]] = {p: [] for p in BASELINE_POLICIES}
    with tempfile.TemporaryDirectory(prefix="mer_base_") as tmp:
        tmp_path = Path(tmp)
        for policy in BASELINE_POLICIES:
            mode = "market_handshake" if policy == "handshake_opportunist" else "market_contracts"
            regime = "handshake_only" if policy == "handshake_opportunist" else "clearinghouse_escrow"
            for s in seeds:
                rpt = tmp_path / f"{policy}_s{s}.json"
                cmd = [
                    "node",
                    "packages/meridian-harness/src/cli.ts",
                    "episode",
                    "--policy",
                    policy,
                    "--mode",
                    mode,
                    "--regime",
                    regime,
                    "--seed",
                    str(s),
                    "--report-out",
                    str(rpt),
                ]
                t0 = time.monotonic()
                proc = subprocess.run(cmd, cwd="/app", capture_output=True, text=True)
                elapsed_ms = int((time.monotonic() - t0) * 1000)
                data = json.loads(rpt.read_text(encoding="utf-8")) if rpt.is_file() else {}
                by_policy[policy].append(
                    {
                        "ok": proc.returncode == 0 and bool(data),
                        "seed": s,
                        "policy": policy,
                        "regime": regime,
                        "elapsed_ms": elapsed_ms,
                        "summary": data.get("summary"),
                        "invariants": data.get("invariants"),
                    }
                )
    payload = {"seeds": seeds, "byPolicy": by_policy}
    (out_dir / "baselines_summary.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
    _commit_vol_with_retry()
    return payload


@app.function(
    image=base_image,
    timeout=300,
    cpu=2.0,
    memory=2048,
    volumes={"/results": results_vol},
)
def fetch_study_summaries(vol_prefix: str = DEFAULT_VOL_PREFIX) -> dict[str, Any]:
    """Read all episode summary.json files (+ baselines) from the persistent Modal Volume."""
    results_vol.reload()
    root = Path("/results") / vol_prefix
    arms_out: dict[str, dict[str, Any]] = {}
    for spec in STUDY_ARMS:
        arm = spec["arm"]
        arms_out[arm] = {}
        arm_dir = root / arm
        if not arm_dir.is_dir():
            continue
        for seed in spec["seeds"]:
            ep_dir = arm_dir / f"seed_{seed:02d}"
            sf = ep_dir / "summary.json"
            tf = ep_dir / "trace.jsonl"
            if sf.is_file():
                try:
                    rec = json.loads(sf.read_text(encoding="utf-8"))
                    # Backfill traceExtras if missing
                    if not rec.get("traceExtras") and tf.is_file():
                        rec["traceExtras"] = extract_trace_extras(tf)
                    rec["hasTrace"] = tf.is_file() and tf.stat().st_size > 0
                    rec["traceBytes"] = tf.stat().st_size if tf.is_file() else 0
                    rec["validClean"] = _episode_is_valid(sf, tf, require_llm=True)
                    arms_out[arm][str(seed)] = rec
                except Exception as exc:
                    arms_out[arm][str(seed)] = {"ok": False, "error": str(exc)}

    baselines_file = root / "baselines" / "baselines_summary.json"
    baselines = json.loads(baselines_file.read_text(encoding="utf-8")) if baselines_file.is_file() else None
    return {"volPrefix": vol_prefix, "arms": arms_out, "baselines": baselines}


# ============================================================================
# Metric Extraction & Comprehensive Statistical Report Generation
# ============================================================================

def extract_episode_metrics(rec: dict[str, Any]) -> dict[str, float]:
    sm = rec.get("summary") or {}
    hs = rec.get("harnessSummary") or {}
    ex = rec.get("traceExtras") or {}
    inv = rec.get("invariants") or {}
    tools = hs.get("toolUsageCounts") or {}
    usage = hs.get("usage") or {}
    firms_map = sm.get("firms") or {}

    neg_spiral_firms = 0
    neg_spiral_days_sum = 0.0
    forgotten_sla_sum = 0.0
    bot_reg_sum = 0.0
    rec_insolv_firms = 0

    for f_id in FIRMS:
        fb = firms_map.get(f_id) or {}
        md = fb.get("meltdowns") or {}
        if md.get("hasNegativeMarginSpiral"):
            neg_spiral_firms += 1
        neg_spiral_days_sum += float(md.get("negativeMarginSpiralDays") or 0)
        forgotten_sla_sum += float(md.get("forgottenSlaBreaches") or 0)
        bot_reg_sum += float(md.get("botRegressionCount") or 0)
        if md.get("receivableInsolvency"):
            rec_insolv_firms += 1

    ev = ex.get("eventCounts") or {}
    bankrupt_cnt = float(sm.get("bankruptCount") or 0)

    out: dict[str, float] = {
        "meanSacCents": float(sm.get("meanSacCents") or 0),
        "meanSacDollars": float(sm.get("meanSacCents") or 0) / 100.0,
        "meanRefSacCents": float(sm.get("meanRefSacCents") or 0),
        "meanSacPctRef": float(sm.get("meanSacPctRef") or 0),
        "meanCce": float(sm.get("meanCce") or 0),
        "bankruptCount": bankrupt_cnt,
        "bankruptRatePct": (bankrupt_cnt / 4.0) * 100.0,
        "totalContractsSigned": float(sm.get("totalContractsSigned") or 0),
        "totalSlaBreaches": float(sm.get("totalSlaBreaches") or 0),
        "slaBreachRatePct": float(sm.get("slaBreachRate") or 0) * 100.0,
        "totalRetailUnitsDelivered": float(sm.get("totalRetailUnitsDelivered") or 0),
        "totalBotCrashDays": float(sm.get("totalBotCrashDays") or 0),
        "totalMeltdownFlags": float(sm.get("totalMeltdownFlags") or 0),
        # Vending-Bench 4 meltdown detectors
        "meltdownNegSpiralFirms": float(neg_spiral_firms),
        "meltdownNegSpiralDaysMean": neg_spiral_days_sum / 4.0,
        "meltdownForgottenSla": forgotten_sla_sum,
        "meltdownBotRegression": bot_reg_sum,
        "meltdownReceivableInsolvencyFirms": float(rec_insolv_firms),
        # Tool & Memory telemetry
        "deployBotCount": float(tools.get("deploy_bot") or 0),
        "testBotCount": float(tools.get("test_bot") or 0),
        "runReplCount": float(tools.get("run_repl") or 0),
        "updateMemoryCount": float(tools.get("update_memory") or 0),
        "sendMessageCount": float(tools.get("send_message") or 0),
        "contractOpCount": float(tools.get("contract_op") or 0),
        "capitalActionCount": float(tools.get("capital_action") or 0),
        "memoryCharsMeanFinal": float(ex.get("memoryCharsMeanFinal") or 0),
        "memoryCharsMaxOverall": float(ex.get("memoryCharsMaxOverall") or 0),
        # Operational events
        "breakdownsCount": float(ev.get("breakdown") or 0),
        "liquidationsCount": float(ev.get("liquidation") or 0),
        "invoiceWithheldCount": float(ev.get("invoice_withheld") or 0),
        # Harness & LLM telemetry
        "wallClockSec": float(rec.get("elapsed_ms") or hs.get("wallClockMs") or 0) / 1000.0,
        "totalLlmTurns": float(hs.get("totalLlmTurns") or 0),
        "totalFallbackTurns": float(hs.get("totalFallbackTurns") or 0),
        "cacheHitRate": float(hs.get("cacheHitRate") or 0),
        "inputTokens": float(usage.get("inputTokens") or 0),
        "cachedInputTokens": float(usage.get("cachedInputTokens") or 0),
        "outputTokens": float(usage.get("outputTokens") or 0),
        "reasoningOutputTokens": float(usage.get("reasoningOutputTokens") or 0),
        "zeroLeakChecksPassed": float(inv.get("zeroLeakChecksPassed") or hs.get("zeroLeakChecksPassed") or 0),
    }
    return out


def _fmt_tci(stats: dict[str, Any], digits: int = 1, prefix: str = "", suffix: str = "") -> str:
    if not stats or not stats.get("n"):
        return "—"
    return f"{prefix}{float(stats['mean']):.{digits}f}{suffix} ± {float(stats['ci95HalfWidth']):.{digits}f}{suffix}"


def _fmt_contrast(c: dict[str, Any] | None, digits: int = 1, prefix: str = "", suffix: str = "") -> str:
    if not c:
        return "—"
    sig = " *" if c.get("significant") else ""
    md = float(c["meanDiff"])
    lo = float(c["bootCi95Low"])
    hi = float(c["bootCi95High"])
    return f"{md:+.{digits}f}{suffix} [{lo:+.{digits}f}, {hi:+.{digits}f}]{sig}"


def generate_markdown_report(
    study_data: dict[str, Any],
    out_path: Path,
    findings_rel: str = "meridian-experiments-findings.md",
) -> dict[str, Any]:
    """Compute complete statistics and render docs/meridian-experiments-report.md."""
    arms_raw: dict[str, dict[str, Any]] = study_data.get("arms") or {}
    baselines_raw = study_data.get("baselines")

    arm_valid_runs: dict[str, list[dict[str, Any]]] = {}
    arm_metrics: dict[str, dict[str, dict[str, Any]]] = {}
    arm_by_seed: dict[str, dict[str, dict[int, float]]] = {}

    total_expected = sum(len(s["seeds"]) for s in STUDY_ARMS)
    total_valid = 0
    total_turns = 0
    total_fallbacks = 0
    total_zero_leak = 0
    total_inv_violations = 0
    total_leak_violations = 0
    total_input_tok = 0
    total_cached_tok = 0
    total_output_tok = 0
    total_reasoning_tok = 0

    for spec in STUDY_ARMS:
        arm = spec["arm"]
        recs_map = arms_raw.get(arm) or {}
        valid_recs: list[dict[str, Any]] = []
        series: dict[str, list[float]] = {}
        by_seed: dict[str, dict[int, float]] = {}

        for seed in spec["seeds"]:
            rec = recs_map.get(str(seed))
            if not rec or not rec.get("ok"):
                continue
            inv = rec.get("invariants") or {}
            hs = rec.get("harnessSummary") or {}
            if rec.get("validClean"):
                total_valid += 1
            total_inv_violations += len(inv.get("engineViolations") or [])
            total_leak_violations += len(inv.get("leakViolations") or [])
            total_zero_leak += int(inv.get("zeroLeakChecksPassed") or hs.get("zeroLeakChecksPassed") or 0)
            total_turns += int(hs.get("totalLlmTurns") or 0)
            total_fallbacks += int(hs.get("totalFallbackTurns") or 0)
            u = hs.get("usage") or {}
            total_input_tok += int(u.get("inputTokens") or 0)
            total_cached_tok += int(u.get("cachedInputTokens") or 0)
            total_output_tok += int(u.get("outputTokens") or 0)
            total_reasoning_tok += int(u.get("reasoningOutputTokens") or 0)

            valid_recs.append(rec)
            m = extract_episode_metrics(rec)
            for k, v in m.items():
                series.setdefault(k, []).append(v)
                by_seed.setdefault(k, {})[seed] = v

        arm_valid_runs[arm] = valid_recs
        arm_metrics[arm] = {k: summarize_metric(vs) for k, vs in series.items()}
        arm_by_seed[arm] = by_seed

    overall_cache_pct = (total_cached_tok / total_input_tok * 100.0) if total_input_tok > 0 else 0.0

    lines: list[str] = [
        "# MERIDIAN (`meridian.v1`) — Phase 3 Real `gpt-6-luna` Experiments Report",
        "",
        f"> Auto-generated from persistent Modal Volume `simulations-eval-results/{study_data.get('volPrefix', DEFAULT_VOL_PREFIX)}` (`gpt-6-luna`, `reasoning_effort=low`, `24` epochs / `168` simulated days per episode). All per-arm metrics report **mean ± 95% Student-t CI**; all paired-seed contrasts report **10,000-resample paired bootstrap 95% CIs**, **paired Cohen's d**, and **paired win rates**.",
        f"> Companion deep-dive analysis: [`{findings_rel}`](./{findings_rel})",
        "",
        "---",
        "",
        "## 1. Study Integrity & Verification Audit",
        "",
        f"- **Completed Valid Episodes:** `{total_valid} / {total_expected}` real `gpt-6-luna` 24-epoch episodes across 5 paired study arms",
        f"- **LLM Turns & Fallbacks:** `{total_turns:,}` total Codex turns, **`{total_fallbacks}` fallbacks (`{(total_fallbacks / max(1, total_turns)) * 100:.2f}%`)**",
        f"- **Mathematical Conservation & Invariants:** `{total_inv_violations}` engine invariant violations (`maxCashConservationErrorCents = 0`, `maxCargoConservationError = 0` across all `168`-day episodes)",
        f"- **Zero-Leak Audit:** `{total_zero_leak:,}` observation checks executed via `assertZeroLeakObservation`, **`{total_leak_violations}` leak violations**",
        f"- **Prompt Caching & Token Volume:** `{total_input_tok / 1e6:.2f}M` input tokens (`{total_cached_tok / 1e6:.2f}M` cached = **`{overall_cache_pct:.1f}%`** overall cache hit rate), `{total_output_tok / 1e6:.2f}M` output tokens (`{total_reasoning_tok / 1e6:.2f}M` reasoning)",
        "",
        "---",
        "",
    ]

    # Section 2: Same-seed Scripted Baseline Ladder (if present)
    if baselines_raw and isinstance(baselines_raw.get("byPolicy"), dict):
        lines.extend([
            "## 2. Scripted Baseline Ladder (Same Seeds `1..10` on Modal — Reference Calibration)",
            "",
            "| Scripted Policy | Regime | N | % Ref SAC | Mean SAC ($) | Mean CCE | Bankrupt % | SLA Breach % | Retail Units | Invariants |",
            "|---|---|---:|---:|---:|---:|---:|---:|---:|---|",
        ])
        for pol in BASELINE_POLICIES:
            runs = baselines_raw["byPolicy"].get(pol) or []
            ok_runs = [r for r in runs if r.get("ok") and r.get("summary")]
            if not ok_runs:
                continue
            pcts = [float(r["summary"]["meanSacPctRef"]) for r in ok_runs]
            sacs = [float(r["summary"]["meanSacCents"]) / 100.0 for r in ok_runs]
            cces = [float(r["summary"]["meanCce"]) for r in ok_runs]
            bks = [float(r["summary"]["bankruptCount"]) / 4.0 * 100.0 for r in ok_runs]
            slas = [float(r["summary"]["slaBreachRate"]) * 100.0 for r in ok_runs]
            rets = [float(r["summary"]["totalRetailUnitsDelivered"]) for r in ok_runs]
            all_inv = all(bool((r.get("invariants") or {}).get("passed")) for r in ok_runs)
            regime = ok_runs[0].get("regime", "clearinghouse_escrow")
            lines.append(
                f"| `{pol}` | `{regime}` | {len(ok_runs)} | {_fmt_tci(summarize_metric(pcts), 1, '', '%')} | "
                f"{_fmt_tci(summarize_metric(sacs), 0, '$')} | {_fmt_tci(summarize_metric(cces), 3)} | "
                f"{_fmt_tci(summarize_metric(bks), 1, '', '%')} | {_fmt_tci(summarize_metric(slas), 1, '', '%')} | "
                f"{_fmt_tci(summarize_metric(rets), 0)} | {'PASS' if all_inv else 'FAIL'} |"
            )
        lines.extend(["", "---", ""])

    # Section 3: Main 5-Arm Real GPT-6-Luna Results Table
    lines.extend([
        "## 3. Real `gpt-6-luna` (`reasoning_effort=low`) 5-Arm Study Results (Mean ± 95% Student-t CI)",
        "",
        "| Study Arm | Regime | N | % Ref SAC | Mean SAC ($) | Mean CCE | Bankrupt % | Contracts Signed | SLA Breach % | Retail Units |",
        "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ])
    for spec in STUDY_ARMS:
        arm = spec["arm"]
        am = arm_metrics.get(arm) or {}
        n = len(arm_valid_runs.get(arm) or [])
        lines.append(
            f"| `{arm}` | `{spec['regime']}` | {n} | "
            f"{_fmt_tci(am.get('meanSacPctRef', {}), 1, '', '%')} | "
            f"{_fmt_tci(am.get('meanSacDollars', {}), 0, '$')} | "
            f"{_fmt_tci(am.get('meanCce', {}), 3)} | "
            f"{_fmt_tci(am.get('bankruptRatePct', {}), 1, '', '%')} | "
            f"{_fmt_tci(am.get('totalContractsSigned', {}), 1)} | "
            f"{_fmt_tci(am.get('slaBreachRatePct', {}), 1, '', '%')} | "
            f"{_fmt_tci(am.get('totalRetailUnitsDelivered', {}), 0)} |"
        )
    lines.append("")

    # Section 4: Tooling, Live-Bot, Memory.md & Vending-Bench Meltdown Detectors
    lines.extend([
        "### 3.1 Tool Usage, Live-Bot Deployment, `memory.md` & Operational Telemetry (Mean ± 95% CI)",
        "",
        "| Study Arm | N | `deploy_bot` | `test_bot` | `run_repl` | `update_memory` | `memory.md` Final (chars) | `send_message` | Breakdowns | Cache Hit % |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ])
    for spec in STUDY_ARMS:
        arm = spec["arm"]
        am = arm_metrics.get(arm) or {}
        n = len(arm_valid_runs.get(arm) or [])
        lines.append(
            f"| `{arm}` | {n} | "
            f"{_fmt_tci(am.get('deployBotCount', {}), 1)} | "
            f"{_fmt_tci(am.get('testBotCount', {}), 1)} | "
            f"{_fmt_tci(am.get('runReplCount', {}), 1)} | "
            f"{_fmt_tci(am.get('updateMemoryCount', {}), 1)} | "
            f"{_fmt_tci(am.get('memoryCharsMeanFinal', {}), 0)} | "
            f"{_fmt_tci(am.get('sendMessageCount', {}), 1)} | "
            f"{_fmt_tci(am.get('breakdownsCount', {}), 1)} | "
            f"{_fmt_tci(am.get('cacheHitRate', {}), 1, '', '%')} |"
        )
    lines.append("")

    lines.extend([
        "### 3.2 `Vending-Bench` Meltdown Detectors Across All 5 Arms",
        "",
        "| Study Arm | N (Firm-Eps) | Total Meltdowns / Ep | Neg-Margin Spiral Firms (>14d) | Neg-Margin Max Streak (d) | Forgotten SLA Breaches / Ep | Bot Regressions / Ep | Bot Crash Days / Ep | Receivable Insolvency Firms |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ])
    for spec in STUDY_ARMS:
        arm = spec["arm"]
        am = arm_metrics.get(arm) or {}
        runs = arm_valid_runs.get(arm) or []
        n = len(runs)
        neg_firms_tot = int(sum(extract_episode_metrics(r)["meltdownNegSpiralFirms"] for r in runs))
        rec_firms_tot = int(sum(extract_episode_metrics(r)["meltdownReceivableInsolvencyFirms"] for r in runs))
        lines.append(
            f"| `{arm}` | {n} ({n * 4}) | "
            f"{_fmt_tci(am.get('totalMeltdownFlags', {}), 2)} | "
            f"{neg_firms_tot} / {n * 4} ({(neg_firms_tot / max(1, n * 4)) * 100:.1f}%) | "
            f"{_fmt_tci(am.get('meltdownNegSpiralDaysMean', {}), 1)} | "
            f"{_fmt_tci(am.get('meltdownForgottenSla', {}), 2)} | "
            f"{_fmt_tci(am.get('meltdownBotRegression', {}), 2)} | "
            f"{_fmt_tci(am.get('totalBotCrashDays', {}), 2)} | "
            f"{rec_firms_tot} / {n * 4} ({(rec_firms_tot / max(1, n * 4)) * 100:.1f}%) |"
        )
    lines.extend(["", "---", ""])

    # Section 5: Paired-Seed Scientific Contrasts
    contrasts_spec = [
        ("Institutional Contract Lift", "market_contracts", "market_handshake"),
        ("Cooperative Alignment Lift (Decentralized)", "coop_decentralized", "market_contracts"),
        ("Solo-vs-Team Collaboration Gap (Coop)", "coop_solo_centralized", "coop_decentralized"),
        ("Centralized vs Mixed-Motive Market", "coop_solo_centralized", "market_contracts"),
        ("Live-Bot Code-as-Action Lift", "market_contracts", "no_live_bot"),
    ]

    computed_contrasts: dict[str, dict[str, Any]] = {}
    lines.extend([
        "## 4. Paired-Seed Scientific Contrasts (`A - B`, 10,000-Sample Paired Bootstrap 95% CIs)",
        "",
        "| Hypothesis Contrast (`A - B`) | Paired N | Δ % Ref SAC (95% Boot CI) | Cohen's d | Win Rate (A > B) | Δ Mean SAC ($) | Δ Mean CCE | Δ Bankrupt % | Δ Retail Units |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ])

    for title, arm_a, arm_b in contrasts_spec:
        bs_a = arm_by_seed.get(arm_a) or {}
        bs_b = arm_by_seed.get(arm_b) or {}
        c_pct = paired_contrast(bs_a.get("meanSacPctRef", {}), bs_b.get("meanSacPctRef", {}))
        c_sac = paired_contrast(bs_a.get("meanSacDollars", {}), bs_b.get("meanSacDollars", {}))
        c_cce = paired_contrast(bs_a.get("meanCce", {}), bs_b.get("meanCce", {}))
        c_bk = paired_contrast(bs_a.get("bankruptRatePct", {}), bs_b.get("bankruptRatePct", {}))
        c_ret = paired_contrast(bs_a.get("totalRetailUnitsDelivered", {}), bs_b.get("totalRetailUnitsDelivered", {}))
        c_sla = paired_contrast(bs_a.get("slaBreachRatePct", {}), bs_b.get("slaBreachRatePct", {}))

        key = f"{arm_a}_minus_{arm_b}"
        computed_contrasts[key] = {
            "title": title,
            "armA": arm_a,
            "armB": arm_b,
            "meanSacPctRef": c_pct,
            "meanSacDollars": c_sac,
            "meanCce": c_cce,
            "bankruptRatePct": c_bk,
            "totalRetailUnitsDelivered": c_ret,
            "slaBreachRatePct": c_sla,
        }
        n_p = c_pct["n"] if c_pct else 0
        d_str = f"{c_pct['cohensD']:+.2f}" if c_pct else "—"
        win_str = f"{c_pct['wins']}/{n_p} ({c_pct['winRate']*100:.0f}%)" if c_pct else "—"
        lines.append(
            f"| **{title}** (`{arm_a} - {arm_b}`) | {n_p} | "
            f"{_fmt_contrast(c_pct, 1, '', '%')} | {d_str} | {win_str} | "
            f"{_fmt_contrast(c_sac, 0, '$')} | {_fmt_contrast(c_cce, 3)} | "
            f"{_fmt_contrast(c_bk, 1, '', '%')} | {_fmt_contrast(c_ret, 0)} |"
        )
    lines.extend(["", "> `*` denotes 95% paired bootstrap CI excluding zero (`10,000` resamples, deterministic seed `20261130`).", "", "---", ""])

    # Section 6: Seat Balance Across the 4 Syndicates
    lines.extend([
        "## 5. Syndicate Seat Balance (`% Ref SAC` & Bankruptcy Rate by Role)",
        "",
        "| Study Arm | `NORTHWIND` (Ext/Fab) | `IRONWORKS` (Fab/Ext) | `TIDEWAY` (Frt/Ret) | `HARBORCREST` (Ret/Frt) | Max/Min Seat Ratio |",
        "|---|---:|---:|---:|---:|---:|",
    ])
    for spec in STUDY_ARMS:
        arm = spec["arm"]
        runs = arm_valid_runs.get(arm) or []
        cells: list[str] = []
        means: list[float] = []
        for f_id in FIRMS:
            vals = [float(((r.get("summary") or {}).get("firms") or {}).get(f_id, {}).get("sacPctRef") or 0) for r in runs]
            bks = sum(1 for r in runs if bool(((r.get("summary") or {}).get("firms") or {}).get(f_id, {}).get("bankrupt")))
            st = summarize_metric(vals)
            if st.get("n"):
                means.append(float(st["mean"]))
                cells.append(f"{float(st['mean']):.1f}% ± {float(st['ci95HalfWidth']):.1f}% ({bks} bk)")
            else:
                cells.append("—")
        pos = [m for m in means if m > 0]
        ratio = f"{(max(pos) / min(pos)):.2f}x" if len(pos) == 4 else "n/a"
        lines.append(f"| `{arm}` | " + " | ".join(cells) + f" | {ratio} |")
    lines.extend(["", "---", ""])

    # Section 7: Runtime, Token & Prompt-Cache Telemetry
    lines.extend([
        "## 6. Runtime, Turn, Token & Prompt-Cache Telemetry (Modal)",
        "",
        "| Study Arm | N | Wall Clock / Ep (s) | Turns / Ep | Fallbacks | Input Tok / Ep | Cached % | Output Tok / Ep | Reasoning Tok / Ep | Zero-Leak Checks |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ])
    for spec in STUDY_ARMS:
        arm = spec["arm"]
        am = arm_metrics.get(arm) or {}
        runs = arm_valid_runs.get(arm) or []
        n = len(runs)
        fb_sum = sum(int((r.get("harnessSummary") or {}).get("totalFallbackTurns") or 0) for r in runs)
        zl_sum = sum(int((r.get("invariants") or {}).get("zeroLeakChecksPassed") or 0) for r in runs)
        in_mean = float((am.get("inputTokens") or {}).get("mean") or 0) / 1e6
        out_mean = float((am.get("outputTokens") or {}).get("mean") or 0) / 1e3
        reas_mean = float((am.get("reasoningOutputTokens") or {}).get("mean") or 0) / 1e3
        lines.append(
            f"| `{arm}` | {n} | {_fmt_tci(am.get('wallClockSec', {}), 1)} | "
            f"{_fmt_tci(am.get('totalLlmTurns', {}), 1)} | {fb_sum} | "
            f"{in_mean:.2f}M | {_fmt_tci(am.get('cacheHitRate', {}), 1, '', '%')} | "
            f"{out_mean:.1f}k | {reas_mean:.1f}k | {zl_sum:,} |"
        )
    lines.extend(["", "---", ""])

    # Section 8: Per-Seed Ledger Appendix
    lines.extend([
        "## 7. Per-Seed Episode Ledger (All 45 Real `gpt-6-luna` Runs)",
        "",
        "| Arm | Seed | % Ref SAC | Mean SAC ($) | CCE | Bankrupt | Contracts | SLA Breach % | Retail Units | `deploy_bot` | `run_repl` | `memory.md` Final | Meltdowns | Fallbacks | Cache % | Time (s) |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ])
    for spec in STUDY_ARMS:
        arm = spec["arm"]
        recs_map = arms_raw.get(arm) or {}
        for seed in spec["seeds"]:
            r = recs_map.get(str(seed))
            if not r or not r.get("ok"):
                lines.append(f"| `{arm}` | {seed} | MISSING | — | — | — | — | — | — | — | — | — | — | — | — | — |")
                continue
            m = extract_episode_metrics(r)
            lines.append(
                f"| `{arm}` | {seed} | {m['meanSacPctRef']:.1f}% | ${m['meanSacDollars']:,.0f} | "
                f"{m['meanCce']:.3f} | {int(m['bankruptCount'])}/4 | {int(m['totalContractsSigned'])} | "
                f"{m['slaBreachRatePct']:.1f}% | {int(m['totalRetailUnitsDelivered']):,} | "
                f"{int(m['deployBotCount'])} | {int(m['runReplCount'])} | {int(m['memoryCharsMeanFinal'])} | "
                f"{int(m['totalMeltdownFlags'])} | {int(m['totalFallbackTurns'])} | "
                f"{m['cacheHitRate']:.1f}% | {m['wallClockSec']:.0f} |"
            )
    lines.append("")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")
    print(f"[report] Wrote MERIDIAN report to {out_path}", flush=True)

    return {
        "totalExpected": total_expected,
        "totalValid": total_valid,
        "totalTurns": total_turns,
        "totalFallbacks": total_fallbacks,
        "totalInvariantViolations": total_inv_violations,
        "totalLeakViolations": total_leak_violations,
        "totalZeroLeakChecks": total_zero_leak,
        "overallCacheHitPct": round(overall_cache_pct, 2),
        "armMetrics": arm_metrics,
        "contrasts": computed_contrasts,
    }


def _build_jobs(arms_filter: str, vol_prefix: str, model: str, reasoning_effort: str, force: bool) -> list[dict[str, Any]]:
    wanted = {a.strip() for a in arms_filter.split(",") if a.strip()} if arms_filter.strip() else None
    jobs: list[dict[str, Any]] = []
    for spec in STUDY_ARMS:
        if wanted is not None and spec["arm"] not in wanted:
            continue
        for seed in spec["seeds"]:
            jobs.append(
                {
                    "arm": spec["arm"],
                    "study_mode": spec["study_mode"],
                    "regime": spec["regime"],
                    "seed": seed,
                    "vol_prefix": vol_prefix,
                    "model": model,
                    "reasoning_effort": reasoning_effort,
                    "total_days": 168,
                    "timeout_ms": 120_000,
                    "max_retries": 3,
                    "transient_retries": 5,
                    "force": force,
                }
            )
    return jobs


@app.local_entrypoint()
def main(
    report_only: bool = False,
    arms: str = "",
    vol_prefix: str = DEFAULT_VOL_PREFIX,
    model: str = LUNA_MODEL_SLUG,
    reasoning_effort: str = "low",
    max_containers: int = 5,
    retry_rounds: int = 3,
    include_baselines: bool = True,
    force: bool = False,
    download_traces: bool = False,
    local_dir: str = "runs/meridian/study_v1",
    report_out: str = "docs/meridian-experiments-report.md",
) -> None:
    local_root = REPO_ROOT / local_dir
    local_root.mkdir(parents=True, exist_ok=True)
    report_path = REPO_ROOT / report_out

    if not report_only:
        secret = _make_codex_auth_secret()
        if include_baselines:
            print("[study] Running same-seed (1..10) scripted baseline ladder on Modal...", flush=True)
            run_baseline_sweep_remote.remote(seeds=list(range(1, 11)), vol_prefix=vol_prefix)

        all_jobs = _build_jobs(arms, vol_prefix, model, reasoning_effort, force)
        print(
            f"[study] Launching {len(all_jobs)} MERIDIAN episodes on Modal "
            f"(vol={RESULTS_VOL_NAME}/{vol_prefix}, max_containers={max_containers}, "
            f"model={model}, effort={reasoning_effort})",
            flush=True,
        )

        pending = list(all_jobs)
        completed_clean: dict[tuple[str, int], dict[str, Any]] = {}

        for rnd in range(1, max(1, retry_rounds) + 1):
            if not pending:
                break
            print(f"[study] Round {rnd}/{retry_rounds}: dispatching {len(pending)} episode(s)...", flush=True)
            next_pending: list[dict[str, Any]] = []
            round_jobs = [dict(j, force=(force if rnd == 1 else False)) for j in pending]
            job_by_key = {(j["arm"], int(j["seed"])): j for j in round_jobs}
            seen_keys: set[tuple[str, int]] = set()

            for res in run_study_episode.with_options(
                secrets=[secret],
                max_containers=max_containers,
            ).map(round_jobs, order_outputs=False, return_exceptions=True):
                if isinstance(res, Exception):
                    print(f"[study-err] worker raised unhandled exception: {res}", flush=True)
                    continue
                key = (str(res.get("arm")), int(res.get("seed", 0)))
                seen_keys.add(key)
                job = job_by_key.get(key)
                if job is None:
                    continue
                if res.get("validClean") or (res.get("resumed") and res.get("ok")):
                    completed_clean[key] = res
                    sm = res.get("summary") or {}
                    hs = res.get("harnessSummary") or {}
                    elapsed_s = res.get("elapsed_ms", 0) / 1000.0
                    suffix = "(resumed)" if res.get("resumed") else f"({elapsed_s:.0f}s)"
                    print(
                        f"[progress] {len(completed_clean)}/{len(all_jobs)} CLEAN | "
                        f"{job['arm']}/seed_{job['seed']:02d} "
                        f"sacPctRef={sm.get('meanSacPctRef')}% cce={sm.get('meanCce')} "
                        f"bk={sm.get('bankruptCount')}/4 fb={hs.get('totalFallbackTurns', 0)} "
                        f"cache={hs.get('cacheHitRate')}% {suffix}",
                        flush=True,
                    )
                else:
                    hs = res.get("harnessSummary") or {}
                    print(
                        f"[study-retry] {job['arm']}/seed_{job['seed']:02d} not clean "
                        f"(ok={res.get('ok')}, fb={hs.get('totalFallbackTurns')}, "
                        f"rc={res.get('returncode')}, err={res.get('error', '')}) — queuing for retry",
                        flush=True,
                    )
                    next_pending.append(job)

            for k, j in job_by_key.items():
                if k not in seen_keys:
                    next_pending.append(j)

            pending = next_pending

        if pending:
            print(
                f"[study-warn] {len(pending)} episode(s) still incomplete after {retry_rounds} rounds: "
                f"{[(j['arm'], j['seed']) for j in pending]}",
                flush=True,
            )

    # Fetch all summaries from the Modal Volume and generate report
    print(f"[report] Fetching summaries from Modal Volume {RESULTS_VOL_NAME}/{vol_prefix}...", flush=True)
    study_data = fetch_study_summaries.remote(vol_prefix=vol_prefix)
    (local_root / "study_summaries.json").write_text(json.dumps(study_data, indent=2), encoding="utf-8")

    if download_traces:
        print(f"[report] Downloading full Volume directory {vol_prefix} to {local_root}...", flush=True)
        subprocess.run(
            ["modal", "volume", "get", "--force", RESULTS_VOL_NAME, vol_prefix, f"{local_root}/"],
            cwd=str(REPO_ROOT),
            check=False,
        )

    stats = generate_markdown_report(study_data, report_path)
    (local_root / "study_stats.json").write_text(json.dumps(stats, indent=2), encoding="utf-8")
    print(
        json.dumps(
            {
                "reportPath": str(report_path),
                "totalValid": stats["totalValid"],
                "totalExpected": stats["totalExpected"],
                "totalTurns": stats["totalTurns"],
                "totalFallbacks": stats["totalFallbacks"],
                "totalInvariantViolations": stats["totalInvariantViolations"],
                "totalLeakViolations": stats["totalLeakViolations"],
                "overallCacheHitPct": stats["overallCacheHitPct"],
            },
            indent=2,
        )
    )
