"""Modal remote test, sweep, eval, and Gen 1 -> Gen 2 transfer runner for ALCHEMY (alchemy.v1).

Entrypoints (`modal run modal_runner/alchemy_modal.py --task <task> ...`):
- test:     alchemy engine + sandbox + harness test suites (node --test and bun test) on Modal
- sweep:    parallel N-seed scripted-bot sweeps via .map() (supports Gen 1 solo OR paired Gen 1 -> Gen 2 transfer!)
- eval:     parallel real GPT-6-Luna solo/lab episodes via .map() (capped max_containers for OAuth safety)
- transfer: parallel paired Gen 1 -> Gen 2 GPT-6-Luna knowledge-transfer episodes per seed on Modal

SECURITY:
  - `~/.codex/auth.json` is NEVER baked into Modal images or committed to git.
  - Auth is injected strictly at runtime via ephemeral `modal.Secret.from_dict({"CODEX_AUTH_JSON_B64": ...})`.
  - Inside containers, auth is read with `os.environ.get` (safe across container reuse), written `0600`
    inside a `0700` temp dir, stripped from child subprocess env, and wiped in `finally`.
"""

from __future__ import annotations

import base64
import json
import math
import os
import shutil
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import modal

APP_NAME = "alchemy-eval"
LUNA_MODEL_SLUG = "gpt-6-luna"
CODEX_NPM_VERSION = "0.172.0"
REPO_ROOT = Path(__file__).resolve().parent.parent
SECRET_ENV = "CODEX_AUTH_JSON_B64"
RESULTS_VOL_NAME = "simulations-eval-results"

WORKSPACE_IGNORE = [
    ".git", ".git/**", "**/node_modules", "**/node_modules/**", "runs", "runs/**", "replays", "replays/**",
    "**/dist", "**/dist/**", "**/build", "**/build/**", "**/.venv", "**/.venv/**", "**/__pycache__",
    "**/__pycache__/**", "**/*.log", ".env", ".env.*",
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

_T95 = {1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228,
        11: 2.201, 12: 2.179, 13: 2.160, 14: 2.145, 15: 2.131, 16: 2.120, 17: 2.110, 18: 2.101, 19: 2.093,
        20: 2.086, 21: 2.080, 22: 2.074, 23: 2.069, 24: 2.064, 25: 2.060, 26: 2.056, 27: 2.052, 28: 2.048,
        29: 2.045, 30: 2.042}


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
    return {"n": n, "mean": round(mean, 4), "std": round(std, 4), "ci95HalfWidth": round(hw, 4),
            "ci95Low": round(mean - hw, 4), "ci95High": round(mean + hw, 4), "min": round(s[0], 4), "max": round(s[-1], 4)}


def aggregate_metrics(rows: list[dict[str, Any]]) -> dict[str, Any]:
    series: dict[str, list[float]] = {}
    for r in rows:
        merged = {**(r.get("metrics") or {}), **(r.get("extraMetrics") or {})}
        for k, v in merged.items():
            if k in ("seed", "generation", "fieldGuide"):
                continue
            if isinstance(v, bool):
                series.setdefault(k, []).append(1.0 if v else 0.0)
            elif isinstance(v, (int, float)) and math.isfinite(v):
                series.setdefault(k, []).append(float(v))
    return {k: summarize_metric(v) for k, v in sorted(series.items())}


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


def _run_cli_episode(
    job: dict[str, Any],
    generation: int,
    run_dir: Path,
    env: dict[str, str] | None = None,
    prior_guide: str | None = None,
    save_trace: bool = False,
) -> dict[str, Any]:
    run_dir.mkdir(parents=True, exist_ok=True)
    report_path = run_dir / "report.json"
    trace_path = run_dir / "trace.jsonl" if save_trace else None
    cmd = [
        "bun", "run", "packages/alchemy-harness/src/cli.ts",
        "--policy", str(job["policy"]),
        "--seed", str(job["seed"]),
        "--generation", str(generation),
        "--max-ticks", str(job.get("max_ticks", 180)),
        "--report-out", str(report_path),
    ]
    if trace_path is not None:
        cmd += ["--trace-out", str(trace_path)]
    if job["policy"] == "luna":
        cmd += ["--model", str(job.get("model", LUNA_MODEL_SLUG)), "--reasoning-effort", str(job.get("reasoning_effort", "medium"))]
    if job.get("multi_agent_lab"):
        cmd.append("--multi-agent-lab")
    if job.get("no_myths"):
        cmd.append("--no-myths")
    if prior_guide is not None:
        gp = run_dir / "prior_guide.txt"
        gp.write_text(prior_guide, encoding="utf-8")
        cmd += ["--prior-guide-file", str(gp)]

    t0 = time.monotonic()
    proc = subprocess.run(cmd, cwd="/app", env=env, capture_output=True, text=True)
    elapsed_ms = int((time.monotonic() - t0) * 1000)
    report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.is_file() else {}
    trace = trace_path.read_text(encoding="utf-8") if (trace_path is not None and trace_path.is_file()) else None
    return {
        "ok": proc.returncode == 0 and bool(report),
        "seed": job["seed"],
        "policy": job["policy"],
        "generation": generation,
        "elapsed_ms": elapsed_ms,
        "returncode": proc.returncode,
        "metrics": report.get("metrics"),
        "invariants": report.get("invariants"),
        "harnessTelemetry": report.get("harnessTelemetry"),
        "extraMetrics": report.get("extraMetrics"),
        "trace_jsonl": trace,
        "stdout_tail": proc.stdout[-600:] if proc.returncode != 0 else "",
        "stderr_tail": proc.stderr[-600:] if proc.returncode != 0 else "",
    }


def _compute_transfer_delta(g1: dict[str, Any], g2: dict[str, Any]) -> dict[str, float | int]:
    m1, m2 = g1.get("metrics") or {}, g2.get("metrics") or {}
    t1_3 = m1.get("ticksToFirstTier3") if m1.get("ticksToFirstTier3") is not None else (m1.get("ticksElapsed") or 180)
    t2_3 = m2.get("ticksToFirstTier3") if m2.get("ticksToFirstTier3") is not None else (m2.get("ticksElapsed") or 180)
    t1_4 = m1.get("ticksToFirstTier4") if m1.get("ticksToFirstTier4") is not None else (m1.get("ticksElapsed") or 180)
    t2_4 = m2.get("ticksToFirstTier4") if m2.get("ticksToFirstTier4") is not None else (m2.get("ticksElapsed") or 180)
    p1 = float(m1.get("peakRolling15tValue", 0.0))
    p2 = float(m2.get("peakRolling15tValue", 0.0))
    s1 = float(m1.get("alchemyScore", 0.0))
    s2 = float(m2.get("alchemyScore", 0.0))
    return {
        "gen1Score": round(s1, 2),
        "gen2Score": round(s2, 2),
        "scoreDelta": round(s2 - s1, 2),
        "gen1PeakRate15t": round(p1, 2),
        "gen2PeakRate15t": round(p2, 2),
        "peakRateDelta": round(p2 - p1, 2),
        "peakRateRatio": round(p2 / max(1.0, p1), 3),
        "ticksToFirstTier3Delta": int(t1_3 - t2_3),
        "ticksToFirstTier4Delta": int(t1_4 - t2_4),
        "blowoutsAvoided": int(m1.get("blowoutCount", 0) - m2.get("blowoutCount", 0)),
        "lawsDiscoveredDelta": int(m2.get("lawsVerified", 0) - m1.get("lawsVerified", 0)),
        "gen1FieldGuideChars": int(m1.get("fieldGuideChars", 0)),
    }


@app.function(image=workspace_image, timeout=300, cpu=2.0, memory=2048)
def run_alchemy_tests(suite: str = "all") -> dict[str, Any]:
    app_dir = Path("/app")
    results: list[dict[str, Any]] = []

    def run(name: str, cmd: list[str]) -> dict[str, Any]:
        t0 = time.monotonic()
        p = subprocess.run(cmd, cwd=str(app_dir), capture_output=True, text=True)
        return {"name": name, "cmd": " ".join(cmd), "ok": p.returncode == 0, "returncode": p.returncode,
                "elapsed_ms": int((time.monotonic() - t0) * 1000), "stdout": p.stdout, "stderr": p.stderr}

    if suite in ("all", "engine"):
        tests = sorted((app_dir / "packages" / "alchemy-engine" / "test").glob("*.test.ts"))
        if tests:
            results.append(run("alchemy_engine_node_test", ["node", "--test", *[str(t.relative_to(app_dir)) for t in tests]]))
            results.append(run("alchemy_engine_bun_test", ["bun", "test", "packages/alchemy-engine/test"]))
        else:
            results.append({"name": "alchemy_engine_tests", "cmd": "packages/alchemy-engine/test/*.test.ts", "ok": False,
                            "returncode": 1, "elapsed_ms": 0, "stdout": "", "stderr": "No alchemy engine tests found"})
    if suite in ("all", "harness"):
        results.append(run("alchemy_harness_bun_test", ["bun", "test", "packages/alchemy-harness/src"]))
    return {"ok": bool(results) and all(r["ok"] for r in results), "suite": suite, "results": results}


@app.function(image=workspace_image, timeout=300, cpu=2.0, memory=2048)
def run_sweep_seed(job: dict[str, Any]) -> dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="alc_sweep_") as tmp:
        tmp_path = Path(tmp)
        save_trace = bool(job.get("save_trace"))
        if job.get("transfer"):
            g1 = _run_cli_episode(job, 1, tmp_path / "gen1", save_trace=save_trace)
            if not g1["ok"]:
                return {"ok": False, "seed": job["seed"], "policy": job["policy"], "gen1": g1}
            guide = str((g1.get("metrics") or {}).get("fieldGuide") or "")
            g2 = _run_cli_episode(job, 2, tmp_path / "gen2", prior_guide=guide, save_trace=save_trace)
            return {
                "ok": bool(g2["ok"]),
                "seed": job["seed"],
                "policy": job["policy"],
                "gen1": g1,
                "gen2": g2,
                "transferDelta": _compute_transfer_delta(g1, g2) if g2["ok"] else None,
            }
        return _run_cli_episode(job, int(job.get("generation", 1)), tmp_path / "run", save_trace=save_trace)


@app.function(image=workspace_image, timeout=1800, cpu=4.0, memory=4096)
def run_eval_seed(job: dict[str, Any]) -> dict[str, Any]:
    b64 = os.environ.get(SECRET_ENV, "")
    if not b64:
        return {"ok": False, "seed": job["seed"], "error": f"{SECRET_ENV} secret missing in container."}
    auth_bytes = base64.b64decode(b64)
    with tempfile.TemporaryDirectory(prefix="alc_luna_") as tmp:
        tmp_path = Path(tmp)
        home = _materialize_codex_home(tmp_path, auth_bytes)
        env = {k: v for k, v in os.environ.items() if k != SECRET_ENV}
        env["CODEX_HOME"] = str(home)
        if job.get("transfer"):
            g1 = _run_cli_episode(job, 1, tmp_path / "gen1", env=env, save_trace=True)
            if not g1["ok"]:
                return {"ok": False, "seed": job["seed"], "policy": "luna", "gen1": g1}
            guide = str((g1.get("metrics") or {}).get("fieldGuide") or "")
            g2 = _run_cli_episode(job, 2, tmp_path / "gen2", env=env, prior_guide=guide, save_trace=True)
            return {
                "ok": bool(g2["ok"]),
                "seed": job["seed"],
                "policy": "luna",
                "model": job.get("model", LUNA_MODEL_SLUG),
                "gen1": g1,
                "gen2": g2,
                "transferDelta": _compute_transfer_delta(g1, g2) if g2["ok"] else None,
            }
        out = _run_cli_episode(job, int(job.get("generation", 1)), tmp_path / "run", env=env, save_trace=True)
        out["model"] = job.get("model", LUNA_MODEL_SLUG)
        return out


@app.function(image=workspace_image, timeout=3600, cpu=8.0, memory=8192, volumes={"/results": results_vol})
def run_eval_batch_remote(
    jobs: list[dict[str, Any]],
    meta: dict[str, Any],
    vol_subdir: str,
    is_transfer: bool,
    max_workers: int = 5,
) -> dict[str, Any]:
    """Sleep-proof detached Modal Cloud batch runner: saves each seed + summary.json to persistent Volume."""
    b64 = os.environ.get(SECRET_ENV, "")
    if not b64:
        raise RuntimeError(f"{SECRET_ENV} secret missing in container.")
    auth_bytes = base64.b64decode(b64)
    out_dir = Path("/results") / vol_subdir
    ckpt_dir = out_dir / "_seeds"
    ckpt_dir.mkdir(parents=True, exist_ok=True)
    results_vol.reload()

    results_by_seed: dict[int, dict[str, Any]] = {}
    pending: list[dict[str, Any]] = []
    for job in jobs:
        s = int(job["seed"])
        ck = ckpt_dir / f"seed_{s}.json"
        if ck.is_file():
            try:
                cached = json.loads(ck.read_text(encoding="utf-8"))
                if cached.get("ok"):
                    results_by_seed[s] = cached
                    print(f"[vol-resume] {vol_subdir} seed {s} already OK", flush=True)
                    continue
            except Exception:
                pass
        pending.append(job)

    def _run_one(job: dict[str, Any]) -> dict[str, Any]:
        with tempfile.TemporaryDirectory(prefix=f"alc_s{job['seed']}_") as tmp:
            tmp_path = Path(tmp)
            home = _materialize_codex_home(tmp_path, auth_bytes)
            env = {k: v for k, v in os.environ.items() if k != SECRET_ENV}
            env["CODEX_HOME"] = str(home)
            if job.get("transfer"):
                g1 = _run_cli_episode(job, 1, tmp_path / "gen1", env=env, save_trace=True)
                if not g1["ok"]:
                    return {"ok": False, "seed": job["seed"], "policy": "luna", "gen1": g1}
                guide = str((g1.get("metrics") or {}).get("fieldGuide") or "")
                g2 = _run_cli_episode(job, 2, tmp_path / "gen2", env=env, prior_guide=guide, save_trace=True)
                return {
                    "ok": bool(g2["ok"]),
                    "seed": job["seed"],
                    "policy": "luna",
                    "model": job.get("model", LUNA_MODEL_SLUG),
                    "gen1": g1,
                    "gen2": g2,
                    "transferDelta": _compute_transfer_delta(g1, g2) if g2["ok"] else None,
                }
            out = _run_cli_episode(job, int(job.get("generation", 1)), tmp_path / "run", env=env, save_trace=True)
            out["model"] = job.get("model", LUNA_MODEL_SLUG)
            return out

    if pending:
        with ThreadPoolExecutor(max_workers=max(1, min(max_workers, len(pending)))) as pool:
            futs = {pool.submit(_run_one, j): j["seed"] for j in pending}
            for fut in as_completed(futs):
                r = fut.result()
                s = int(r["seed"])
                if is_transfer:
                    c = {k: v for k, v in r.items() if k not in ("gen1", "gen2")}
                    for gk in ("gen1", "gen2"):
                        sub = r.get(gk)
                        if isinstance(sub, dict):
                            trace = sub.get("trace_jsonl")
                            rel = None
                            if isinstance(trace, str) and trace.strip():
                                rel = f"seed_{s}_{r['policy']}_{gk}.jsonl"
                                (out_dir / rel).write_text(trace, encoding="utf-8")
                            sub_c = {k: v for k, v in sub.items() if k != "trace_jsonl"}
                            if rel:
                                sub_c["traceFile"] = rel
                            c[gk] = sub_c
                    compact = c
                else:
                    trace = r.get("trace_jsonl")
                    rel = None
                    if isinstance(trace, str) and trace.strip():
                        rel = f"seed_{s}_{r['policy']}_gen{r.get('generation', 1)}.jsonl"
                        (out_dir / rel).write_text(trace, encoding="utf-8")
                    compact = {k: v for k, v in r.items() if k != "trace_jsonl"}
                    if rel:
                        compact["traceFile"] = rel
                (ckpt_dir / f"seed_{s}.json").write_text(json.dumps(compact, indent=2), encoding="utf-8")
                results_by_seed[s] = compact
                results_vol.commit()
                print(f"[vol-saved] {vol_subdir} seed {s} ok={compact.get('ok')}", flush=True)

    ordered = [results_by_seed[int(j["seed"])] for j in jobs]
    path = _save_batch(out_dir, meta, ordered, is_transfer)
    results_vol.commit()
    summary = json.loads(path.read_text(encoding="utf-8"))
    print(f"[vol-done] {vol_subdir} allOk={summary['allOk']} inv={summary['allInvariantsPassed']}", flush=True)
    return {"vol_subdir": vol_subdir, "allOk": summary["allOk"], "allInvariantsPassed": summary["allInvariantsPassed"]}


def _parse_seeds(seeds: str, seed_start: int, num_seeds: int) -> list[int]:
    if seeds.strip():
        return [int(x) for x in seeds.split(",") if x.strip()]
    return list(range(seed_start, seed_start + num_seeds))


def _save_batch(out_dir: Path, meta: dict[str, Any], results: list[dict[str, Any]], transfer: bool) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    compact = []
    if transfer:
        g1_runs, g2_runs, deltas = [], [], []
        for r in results:
            c = {k: v for k, v in r.items() if k not in ("gen1", "gen2")}
            for gk in ("gen1", "gen2"):
                sub = r.get(gk)
                if isinstance(sub, dict):
                    trace = sub.get("trace_jsonl")
                    rel = None
                    if isinstance(trace, str) and trace.strip():
                        rel = f"seed_{r['seed']}_{r['policy']}_{gk}.jsonl"
                        (out_dir / rel).write_text(trace, encoding="utf-8")
                    sub_c = {k: v for k, v in sub.items() if k != "trace_jsonl"}
                    if rel:
                        sub_c["traceFile"] = rel
                    c[gk] = sub_c
                    if sub.get("ok"):
                        (g1_runs if gk == "gen1" else g2_runs).append(sub_c)
            if isinstance(r.get("transferDelta"), dict):
                deltas.append({"metrics": r["transferDelta"]})
            compact.append(c)
        all_inv = all(bool((x.get("invariants") or {}).get("passed")) for x in g1_runs + g2_runs)
        summary = {
            "meta": meta,
            "allOk": all(r.get("ok") for r in results),
            "allInvariantsPassed": all_inv,
            "aggregateGen1": aggregate_metrics(g1_runs),
            "aggregateGen2": aggregate_metrics(g2_runs),
            "aggregateTransfer": aggregate_metrics(deltas),
            "runs": compact,
        }
    else:
        for r in results:
            trace = r.get("trace_jsonl")
            rel = None
            if isinstance(trace, str) and trace.strip():
                rel = f"seed_{r['seed']}_{r['policy']}_gen{r.get('generation', 1)}.jsonl"
                (out_dir / rel).write_text(trace, encoding="utf-8")
            c = {k: v for k, v in r.items() if k != "trace_jsonl"}
            if rel:
                c["traceFile"] = rel
            compact.append(c)
        ok_runs = [r for r in results if r.get("ok")]
        summary = {
            "meta": meta,
            "allOk": all(r.get("ok") for r in results),
            "allInvariantsPassed": all(bool((r.get("invariants") or {}).get("passed")) for r in ok_runs),
            "aggregate": aggregate_metrics(ok_runs),
            "runs": compact,
        }
    path = out_dir / "summary.json"
    path.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return path


@app.local_entrypoint()
def main(
    task: str = "test",
    suite: str = "all",
    policy: str = "automated_master",
    model: str = LUNA_MODEL_SLUG,
    reasoning_effort: str = "medium",
    multi_agent_lab: bool = False,
    no_myths: bool = False,
    transfer: bool = False,
    max_ticks: int = 180,
    seeds: str = "",
    seed_start: int = 1,
    num_seeds: int = 10,
    save_traces: bool = False,
    out_dir: str = "",
    max_containers: int = 5,
    vol_subdir: str = "",
) -> None:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")

    if task == "test":
        res = run_alchemy_tests.remote(suite=suite)
        for r in res["results"]:
            print(f"[{'PASS' if r['ok'] else 'FAIL'}] {r['name']} ({r['elapsed_ms']}ms): {r['cmd']}")
            if r.get("stdout"):
                print(r["stdout"].rstrip())
            if r.get("stderr"):
                print(r["stderr"].rstrip())
        if not res["ok"]:
            raise SystemExit(1)
        return

    seed_list = _parse_seeds(seeds, seed_start, num_seeds)
    is_transfer = transfer or task == "transfer"
    common = {
        "multi_agent_lab": multi_agent_lab,
        "no_myths": no_myths,
        "transfer": is_transfer,
        "max_ticks": max_ticks,
    }

    if task == "sweep":
        jobs = [{**common, "seed": s, "policy": policy, "save_trace": save_traces} for s in seed_list]
        results = list(run_sweep_seed.map(jobs))
        target = Path(out_dir) if out_dir else REPO_ROOT / "runs" / f"alchemy_sweep_{policy}_{stamp}"
        path = _save_batch(target, {"task": "sweep", "game": "alchemy", "policy": policy, "seeds": seed_list,
                                    "timestampUtc": stamp, **common}, results, is_transfer)
        s = json.loads(path.read_text(encoding="utf-8"))
        print(json.dumps({"reportFile": str(path), "allOk": s["allOk"], "allInvariantsPassed": s["allInvariantsPassed"]}, indent=2))
        if not s["allOk"] or not s["allInvariantsPassed"]:
            raise SystemExit(1)
        return

    if task in ("eval", "transfer"):
        secret = _make_codex_auth_secret()
        jobs = [{**common, "seed": s, "policy": "luna", "model": model, "reasoning_effort": reasoning_effort} for s in seed_list]
        meta = {"task": task, "game": "alchemy", "policy": "luna", "model": model,
                "reasoningEffort": reasoning_effort, "seeds": seed_list,
                "timestampUtc": stamp, **common}
        if vol_subdir.strip():
            call = run_eval_batch_remote.with_options(secrets=[secret]).spawn(
                jobs=jobs, meta=meta, vol_subdir=vol_subdir.strip(), is_transfer=is_transfer, max_workers=max_containers
            )
            print(json.dumps({"spawned": True, "callId": call.object_id, "volSubdir": vol_subdir.strip()}, indent=2))
            return
        results = list(run_eval_seed.with_options(secrets=[secret], max_containers=max_containers).map(jobs))
        target = Path(out_dir) if out_dir else REPO_ROOT / "runs" / f"alchemy_{task}_luna_{stamp}"
        path = _save_batch(target, meta, results, is_transfer)
        s = json.loads(path.read_text(encoding="utf-8"))
        print(json.dumps({"reportFile": str(path), "allOk": s["allOk"], "allInvariantsPassed": s["allInvariantsPassed"]}, indent=2))
        if not s["allOk"] or not s["allInvariantsPassed"]:
            raise SystemExit(1)
        return

    raise SystemExit(f"Unknown task: {task}. Expected one of: test, sweep, eval, transfer")
