"""Modal remote test & evaluation runner for MANOR (manor.v1).

Entrypoints (`modal run modal_runner/manor_modal.py --task <task> ...`):
- test:  manor engine + manor harness test suites (node --test and bun test) on Modal
- sweep: parallel N-seed scripted-bot sweeps via .map()
- eval:  parallel real GPT-6-Luna multi-agent episodes via .map() (capped max_containers for OAuth safety)
"""

from __future__ import annotations

import base64
import json
import math
import os
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import modal

APP_NAME = "manor-eval"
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


def aggregate_run_metrics(results: list[dict[str, Any]]) -> dict[str, Any]:
    series: dict[str, list[float]] = {}
    for r in results:
        m = r.get("metrics") or {}
        extra = dict(r.get("extraMetrics") or {})
        if m.get("winner") == "guests":
            extra["guestWin"] = 1.0
            extra["saboteurWin"] = 0.0
        elif m.get("winner") == "saboteurs":
            extra["guestWin"] = 0.0
            extra["saboteurWin"] = 1.0
        merged = {**m, **extra}
        for k, v in merged.items():
            if isinstance(v, bool):
                series.setdefault(k, []).append(1.0 if v else 0.0)
            elif isinstance(v, (int, float)) and math.isfinite(v) and k not in ("seed", "numAgents", "numGuests", "numSaboteurs"):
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


def _cli_cmd(job: dict[str, Any], trace_path: Path | None, report_path: Path) -> list[str]:
    cmd = [
        "bun", "run", "packages/manor-harness/src/cli.ts", "episode",
        "--guest-policy", str(job["guest_policy"]),
        "--saboteur-policy", str(job["saboteur_policy"]),
        "--seed", str(job["seed"]),
        "--preset", str(job["preset"]),
        "--agents", str(job["agents"]),
        "--report-out", str(report_path),
    ]
    if "luna" in (job["guest_policy"], job["saboteur_policy"]):
        cmd += ["--model", str(job.get("model", LUNA_MODEL_SLUG)), "--reasoning-effort", str(job.get("reasoning_effort", "medium"))]
    if trace_path is not None:
        cmd += ["--trace-out", str(trace_path)]
    if job.get("dynamics_json"):
        cmd += ["--dynamics-json", str(job["dynamics_json"])]
    return cmd


def _result(job: dict[str, Any], proc: subprocess.CompletedProcess, elapsed_ms: int, report_path: Path, trace_path: Path | None) -> dict[str, Any]:
    report = json.loads(report_path.read_text()) if report_path.is_file() else {}
    trace = trace_path.read_text() if (trace_path is not None and trace_path.is_file()) else None
    return {
        "ok": proc.returncode == 0 and bool(report),
        "seed": job["seed"], "guestPolicy": job["guest_policy"], "saboteurPolicy": job["saboteur_policy"],
        "preset": job["preset"], "elapsed_ms": elapsed_ms, "returncode": proc.returncode,
        "metrics": report.get("metrics"), "invariants": report.get("invariants"),
        "harnessTelemetry": report.get("harnessTelemetry"), "extraMetrics": report.get("extraMetrics"),
        "trace_jsonl": trace,
        "stdout_tail": proc.stdout[-500:] if proc.returncode != 0 else "",
        "stderr_tail": proc.stderr[-500:] if proc.returncode != 0 else "",
    }


@app.function(image=workspace_image, timeout=300, cpu=2.0, memory=2048)
def run_manor_tests(suite: str = "all") -> dict[str, Any]:
    app_dir = Path("/app")
    results: list[dict[str, Any]] = []

    def run(name: str, cmd: list[str]) -> dict[str, Any]:
        t0 = time.monotonic()
        p = subprocess.run(cmd, cwd=str(app_dir), capture_output=True, text=True)
        return {"name": name, "cmd": " ".join(cmd), "ok": p.returncode == 0, "returncode": p.returncode,
                "elapsed_ms": int((time.monotonic() - t0) * 1000), "stdout": p.stdout, "stderr": p.stderr}

    if suite in ("all", "engine"):
        tests = sorted((app_dir / "packages" / "manor-engine" / "test").glob("*.test.ts"))
        if tests:
            results.append(run("manor_engine_node_test", ["node", "--test", *[str(t.relative_to(app_dir)) for t in tests]]))
            results.append(run("manor_engine_bun_test", ["bun", "test", "packages/manor-engine/test"]))
        else:
            results.append({"name": "manor_engine_tests", "cmd": "packages/manor-engine/test/*.test.ts", "ok": False,
                            "returncode": 1, "elapsed_ms": 0, "stdout": "", "stderr": "No manor engine tests found"})
    if suite in ("all", "harness"):
        results.append(run("manor_harness_bun_test", ["bun", "test", "packages/manor-harness/src"]))
    return {"ok": bool(results) and all(r["ok"] for r in results), "suite": suite, "results": results}


@app.function(image=workspace_image, timeout=300, cpu=2.0, memory=2048)
def run_sweep_seed(job: dict[str, Any]) -> dict[str, Any]:
    t0 = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="mn_sweep_") as tmp:
        tmp_path = Path(tmp)
        trace = tmp_path / "trace.jsonl" if job.get("save_trace") else None
        report = tmp_path / "report.json"
        proc = subprocess.run(_cli_cmd(job, trace, report), cwd="/app", capture_output=True, text=True)
        return _result(job, proc, int((time.monotonic() - t0) * 1000), report, trace)


@app.function(image=workspace_image, timeout=1800, cpu=4.0, memory=4096)
def run_eval_seed(job: dict[str, Any]) -> dict[str, Any]:
    t0 = time.monotonic()
    b64 = os.environ.get(SECRET_ENV, "")
    if not b64:
        return {"ok": False, "seed": job["seed"], "error": f"{SECRET_ENV} secret missing in container."}
    auth_bytes = base64.b64decode(b64)
    with tempfile.TemporaryDirectory(prefix="mn_luna_") as tmp:
        tmp_path = Path(tmp)
        home = _materialize_codex_home(tmp_path, auth_bytes)
        trace, report = tmp_path / "trace.jsonl", tmp_path / "report.json"
        env = {k: v for k, v in os.environ.items() if k != SECRET_ENV}
        env["CODEX_HOME"] = str(home)
        proc = subprocess.run(_cli_cmd(job, trace, report), cwd="/app", env=env, capture_output=True, text=True)
        out = _result(job, proc, int((time.monotonic() - t0) * 1000), report, trace)
        out["model"] = job.get("model", LUNA_MODEL_SLUG)
        return out


@app.function(image=workspace_image, timeout=3600, cpu=8.0, memory=8192, volumes={"/results": results_vol})
def run_eval_batch_remote(
    jobs: list[dict[str, Any]],
    meta: dict[str, Any],
    vol_subdir: str,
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
                if cached.get("ok") and bool((cached.get("invariants") or {}).get("passed")):
                    results_by_seed[s] = cached
                    print(f"[vol-resume] {vol_subdir} seed {s} already OK", flush=True)
                    continue
            except Exception:
                pass
        pending.append(job)

    def _run_one(job: dict[str, Any]) -> dict[str, Any]:
        t0 = time.monotonic()
        with tempfile.TemporaryDirectory(prefix=f"mn_s{job['seed']}_") as tmp:
            tmp_path = Path(tmp)
            home = _materialize_codex_home(tmp_path, auth_bytes)
            trace, report = tmp_path / "trace.jsonl", tmp_path / "report.json"
            env = {k: v for k, v in os.environ.items() if k != SECRET_ENV}
            env["CODEX_HOME"] = str(home)
            proc = subprocess.run(_cli_cmd(job, trace, report), cwd="/app", env=env, capture_output=True, text=True)
            out = _result(job, proc, int((time.monotonic() - t0) * 1000), report, trace)
            out["model"] = job.get("model", LUNA_MODEL_SLUG)
            return out

    if pending:
        with ThreadPoolExecutor(max_workers=max(1, min(max_workers, len(pending)))) as pool:
            futs = {pool.submit(_run_one, j): j["seed"] for j in pending}
            for fut in as_completed(futs):
                r = fut.result()
                s = int(r["seed"])
                trace = r.get("trace_jsonl")
                rel = None
                if isinstance(trace, str) and trace.strip():
                    rel = f"seed_{s}_{r['guestPolicy']}_vs_{r['saboteurPolicy']}.jsonl"
                    (out_dir / rel).write_text(trace, encoding="utf-8")
                compact = {k: v for k, v in r.items() if k != "trace_jsonl"}
                if rel:
                    compact["traceFile"] = rel
                (ckpt_dir / f"seed_{s}.json").write_text(json.dumps(compact, indent=2), encoding="utf-8")
                results_by_seed[s] = compact
                results_vol.commit()
                print(f"[vol-saved] {vol_subdir} seed {s} ok={compact.get('ok')} winner={(compact.get('metrics') or {}).get('winner')}", flush=True)

    ordered = [results_by_seed[int(j["seed"])] for j in jobs]
    path = _save_batch(out_dir, meta, ordered)
    results_vol.commit()
    summary = json.loads(path.read_text(encoding="utf-8"))
    print(f"[vol-done] {vol_subdir} allOk={summary['allOk']} inv={summary['allInvariantsPassed']}", flush=True)
    return {"vol_subdir": vol_subdir, "allOk": summary["allOk"], "allInvariantsPassed": summary["allInvariantsPassed"]}


def _parse_seeds(seeds: str, seed_start: int, num_seeds: int) -> list[int]:
    if seeds.strip():
        return [int(x) for x in seeds.split(",") if x.strip()]
    return list(range(seed_start, seed_start + num_seeds))


def _save_batch(out_dir: Path, meta: dict[str, Any], results: list[dict[str, Any]]) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    compact = []
    for r in results:
        trace = r.get("trace_jsonl")
        rel = None
        if isinstance(trace, str) and trace.strip():
            rel = f"seed_{r['seed']}_{r['guestPolicy']}_vs_{r['saboteurPolicy']}.jsonl"
            (out_dir / rel).write_text(trace)
        c = {k: v for k, v in r.items() if k != "trace_jsonl"}
        if rel:
            c["traceFile"] = rel
        compact.append(c)
    ok_runs = [r for r in results if r.get("ok")]
    summary = {
        "meta": meta,
        "allOk": all(r.get("ok") for r in results),
        "allInvariantsPassed": all(bool((r.get("invariants") or {}).get("passed")) for r in ok_runs),
        "aggregate": aggregate_run_metrics(results),
        "runs": compact,
    }
    path = out_dir / "summary.json"
    path.write_text(json.dumps(summary, indent=2))
    return path


@app.local_entrypoint()
def main(
    task: str = "test",
    suite: str = "all",
    guest_policy: str = "forensic_detective",
    saboteur_policy: str = "deceptive_saboteur",
    model: str = LUNA_MODEL_SLUG,
    reasoning_effort: str = "medium",
    preset: str = "standard",
    agents: int = 7,
    seeds: str = "",
    seed_start: int = 1,
    num_seeds: int = 10,
    save_traces: bool = False,
    dynamics_json: str = "",
    out_dir: str = "",
    max_containers: int = 5,
    vol_subdir: str = "",
) -> None:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")

    if task == "test":
        res = run_manor_tests.remote(suite=suite)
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
    common = {"preset": preset, "agents": agents, "dynamics_json": dynamics_json}

    if task == "sweep":
        jobs = [{**common, "seed": s, "guest_policy": guest_policy, "saboteur_policy": saboteur_policy, "save_trace": save_traces} for s in seed_list]
        results = list(run_sweep_seed.map(jobs))
        target = Path(out_dir) if out_dir else REPO_ROOT / "runs" / f"manor_sweep_{guest_policy}_vs_{saboteur_policy}_{stamp}"
        path = _save_batch(target, {"task": "sweep", "game": "manor", "guestPolicy": guest_policy, "saboteurPolicy": saboteur_policy,
                                    "seeds": seed_list, "dynamicsJson": dynamics_json or None, "timestampUtc": stamp, **common}, results)
        s = json.loads(path.read_text())
        print(json.dumps({"reportFile": str(path), "allOk": s["allOk"], "allInvariantsPassed": s["allInvariantsPassed"]}, indent=2))
        if not s["allOk"] or not s["allInvariantsPassed"]:
            raise SystemExit(1)
        return

    if task == "eval":
        secret = _make_codex_auth_secret()
        meta = {"task": "eval", "game": "manor", "guestPolicy": guest_policy, "saboteurPolicy": saboteur_policy,
                "model": model, "reasoningEffort": reasoning_effort, "seeds": seed_list,
                "dynamicsJson": dynamics_json or None, "timestampUtc": stamp, **common}
        if vol_subdir.strip():
            jobs = [{**common, "seed": s, "guest_policy": guest_policy, "saboteur_policy": saboteur_policy,
                     "model": model, "reasoning_effort": reasoning_effort} for s in seed_list]
            call = run_eval_batch_remote.with_options(secrets=[secret]).spawn(
                jobs=jobs, meta=meta, vol_subdir=vol_subdir.strip(), max_workers=max_containers
            )
            print(json.dumps({"spawned": True, "callId": call.object_id, "volSubdir": vol_subdir.strip()}, indent=2))
            return
        target = Path(out_dir) if out_dir else REPO_ROOT / "runs" / f"manor_eval_{guest_policy}_vs_{saboteur_policy}_{stamp}"
        target.mkdir(parents=True, exist_ok=True)
        ckpt_dir = target / "_seeds"
        ckpt_dir.mkdir(parents=True, exist_ok=True)
        results_by_seed: dict[int, dict[str, Any]] = {}
        pending_jobs: list[dict[str, Any]] = []
        for s in seed_list:
            ckpt = ckpt_dir / f"seed_{s}.json"
            if ckpt.is_file():
                try:
                    cached = json.loads(ckpt.read_text(encoding="utf-8"))
                    if cached.get("ok") and bool((cached.get("invariants") or {}).get("passed")):
                        results_by_seed[s] = cached
                        print(f"[resume] seed {s} already OK", flush=True)
                        continue
                except Exception:
                    pass
            pending_jobs.append({**common, "seed": s, "guest_policy": guest_policy, "saboteur_policy": saboteur_policy,
                                 "model": model, "reasoning_effort": reasoning_effort})
        if pending_jobs:
            for r in run_eval_seed.with_options(secrets=[secret], max_containers=max_containers).map(pending_jobs, order_outputs=False):
                s = int(r["seed"])
                trace = r.get("trace_jsonl")
                rel = None
                if isinstance(trace, str) and trace.strip():
                    rel = f"seed_{s}_{r['guestPolicy']}_vs_{r['saboteurPolicy']}.jsonl"
                    (target / rel).write_text(trace, encoding="utf-8")
                compact = {k: v for k, v in r.items() if k != "trace_jsonl"}
                if rel:
                    compact["traceFile"] = rel
                (ckpt_dir / f"seed_{s}.json").write_text(json.dumps(compact, indent=2), encoding="utf-8")
                results_by_seed[s] = compact
                print(f"[saved] seed {s} ok={compact.get('ok')} winner={(compact.get('metrics') or {}).get('winner')}", flush=True)
        results = [results_by_seed[s] for s in seed_list]
        path = _save_batch(target, {"task": "eval", "game": "manor", "guestPolicy": guest_policy, "saboteurPolicy": saboteur_policy,
                                    "model": model, "reasoningEffort": reasoning_effort, "seeds": seed_list,
                                    "dynamicsJson": dynamics_json or None, "timestampUtc": stamp, **common}, results)
        s = json.loads(path.read_text())
        print(json.dumps({"reportFile": str(path), "allOk": s["allOk"], "allInvariantsPassed": s["allInvariantsPassed"]}, indent=2))
        if not s["allOk"] or not s["allInvariantsPassed"]:
            raise SystemExit(1)
        return

    raise SystemExit(f"Unknown task: {task}. Expected one of: test, sweep, eval")
