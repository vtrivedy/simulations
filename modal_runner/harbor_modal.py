"""Modal remote test & evaluation runner for HARBOR (harbor.v1).

Entrypoints (`modal run modal_runner/harbor_modal.py --task <task> ...`):
- test:  harbor engine + harbor harness unit/invariant suites (node --test and bun test) on Modal
- sweep: parallel N-seed scripted-bot sweeps via .map()
- eval:  parallel real GPT-6-Luna multi-agent episodes via .map() (Codex OAuth)

Security: ~/.codex/auth.json is never baked into an image, committed, or printed. It is injected at
invocation time as an ephemeral modal.Secret.from_dict(...) and written 0600 into a per-episode temp
CODEX_HOME that is deleted on exit; the secret env var is stripped from every child process.
Self-contained on purpose (no import of modal_app.py) so containers need nothing but /app.
"""

from __future__ import annotations

import base64
import json
import math
import os
import subprocess
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import modal

APP_NAME = "harbor-eval"
LUNA_MODEL_SLUG = "gpt-6-luna"
CODEX_NPM_VERSION = "0.172.0"
REPO_ROOT = Path(__file__).resolve().parent.parent
SECRET_ENV = "CODEX_AUTH_JSON_B64"

WORKSPACE_IGNORE = [
    ".git", ".git/**", "**/node_modules", "**/node_modules/**", "runs", "runs/**", "replays", "replays/**",
    "**/dist", "**/dist/**", "**/build", "**/build/**", "**/.venv", "**/.venv/**", "**/__pycache__",
    "**/__pycache__/**", "**/*.log", ".env", ".env.*",
]

app = modal.App(APP_NAME)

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
    """95% t-CI for every scalar numeric/bool metric present in RunMetrics (+ extraMetrics)."""
    series: dict[str, list[float]] = {}
    for r in results:
        merged = {**(r.get("metrics") or {}), **(r.get("extraMetrics") or {})}
        for k, v in merged.items():
            if isinstance(v, bool):
                series.setdefault(k, []).append(1.0 if v else 0.0)
            elif isinstance(v, (int, float)) and math.isfinite(v) and k not in ("seed", "maxTicks"):
                series.setdefault(k, []).append(float(v))
    return {k: summarize_metric(v) for k, v in sorted(series.items())}


def _make_codex_auth_secret() -> modal.Secret:
    path = Path(os.environ.get("CODEX_AUTH_PATH", Path.home() / ".codex" / "auth.json"))
    if not path.is_file():
        raise FileNotFoundError(f"Codex auth file not found at {path}. Run `codex login` locally first.")
    raw = path.read_bytes()
    parsed = json.loads(raw.decode("utf-8"))
    if not isinstance(parsed, dict) or ("tokens" not in parsed and "OPENAI_API_KEY" not in parsed):
        raise ValueError("Codex auth.json is missing expected credential fields.")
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
        "bun", "run", "packages/harbor-harness/src/cli.ts", "episode",
        "--policy", str(job["policy"]),
        "--seed", str(job["seed"]),
        "--mode", str(job["mode"]),
        "--scenario", str(job["scenario"]),
        "--agents", str(job["agents"]),
        "--max-ticks", str(job["max_ticks"]),
        "--window-ticks", str(job["window_ticks"]),
        "--report-out", str(report_path),
    ]
    if job.get("policy") == "luna" or job.get("roster_json"):
        cmd += ["--model", str(job.get("model", LUNA_MODEL_SLUG)), "--reasoning-effort", str(job.get("reasoning_effort", "low"))]
    if trace_path is not None:
        cmd += ["--trace-out", str(trace_path)]
    if job.get("dynamics_json"):
        cmd += ["--dynamics-json", str(job["dynamics_json"])]
    if job.get("roster_json"):
        cmd += ["--roster-json", str(job["roster_json"])]
    return cmd


def _result(job: dict[str, Any], proc: subprocess.CompletedProcess, elapsed_ms: int, report_path: Path, trace_path: Path | None) -> dict[str, Any]:
    report = json.loads(report_path.read_text()) if report_path.is_file() else {}
    trace = trace_path.read_text() if (trace_path is not None and trace_path.is_file()) else None
    return {
        "ok": proc.returncode == 0 and bool(report),
        "seed": job["seed"], "policy": job["policy"], "mode": job["mode"], "scenario": job["scenario"],
        "elapsed_ms": elapsed_ms, "returncode": proc.returncode,
        "metrics": report.get("metrics"), "invariants": report.get("invariants"),
        "harnessTelemetry": report.get("harnessTelemetry"), "extraMetrics": report.get("extraMetrics"),
        "seatNormalized": report.get("seatNormalized"),
        "trace_jsonl": trace,
        "stdout_tail": proc.stdout[-500:] if proc.returncode != 0 else "",
        "stderr_tail": proc.stderr[-500:] if proc.returncode != 0 else "",
    }


@app.function(image=workspace_image, timeout=300, cpu=2.0, memory=2048)
def run_harbor_tests(suite: str = "all") -> dict[str, Any]:
    app_dir = Path("/app")
    results: list[dict[str, Any]] = []

    def run(name: str, cmd: list[str]) -> dict[str, Any]:
        t0 = time.monotonic()
        p = subprocess.run(cmd, cwd=str(app_dir), capture_output=True, text=True)
        return {"name": name, "cmd": " ".join(cmd), "ok": p.returncode == 0, "returncode": p.returncode,
                "elapsed_ms": int((time.monotonic() - t0) * 1000), "stdout": p.stdout, "stderr": p.stderr}

    if suite in ("all", "engine"):
        tests = sorted((app_dir / "packages" / "harbor-engine" / "test").glob("*.test.ts"))
        if tests:
            results.append(run("harbor_engine_node_test", ["node", "--test", *[str(t.relative_to(app_dir)) for t in tests]]))
            results.append(run("harbor_engine_bun_test", ["bun", "test", "packages/harbor-engine/test"]))
        else:
            results.append({"name": "harbor_engine_tests", "cmd": "packages/harbor-engine/test/*.test.ts", "ok": False,
                            "returncode": 1, "elapsed_ms": 0, "stdout": "", "stderr": "No harbor engine tests found"})
    if suite in ("all", "harness"):
        results.append(run("harbor_harness_bun_test", ["bun", "test", "packages/harbor-harness/src"]))
    return {"ok": bool(results) and all(r["ok"] for r in results), "suite": suite, "results": results}


@app.function(image=workspace_image, timeout=300, cpu=2.0, memory=2048)
def run_sweep_seed(job: dict[str, Any]) -> dict[str, Any]:
    t0 = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="hb_sweep_") as tmp:
        tmp_path = Path(tmp)
        trace = tmp_path / "trace.jsonl" if job.get("save_trace") else None
        report = tmp_path / "report.json"
        proc = subprocess.run(_cli_cmd(job, trace, report), cwd="/app", capture_output=True, text=True)
        return _result(job, proc, int((time.monotonic() - t0) * 1000), report, trace)


@app.function(image=workspace_image, timeout=1800, cpu=4.0, memory=4096)
def run_eval_seed(job: dict[str, Any]) -> dict[str, Any]:
    t0 = time.monotonic()
    # Read WITHOUT popping: Modal reuses containers across .map() inputs (see GridWorks fix ea5dc13).
    b64 = os.environ.get(SECRET_ENV, "")
    if not b64:
        return {"ok": False, "seed": job["seed"], "error": f"{SECRET_ENV} secret missing in container."}
    auth_bytes = base64.b64decode(b64)
    with tempfile.TemporaryDirectory(prefix="hb_luna_") as tmp:
        tmp_path = Path(tmp)
        home = _materialize_codex_home(tmp_path, auth_bytes)
        trace, report = tmp_path / "trace.jsonl", tmp_path / "report.json"
        env = {k: v for k, v in os.environ.items() if k != SECRET_ENV}
        env["CODEX_HOME"] = str(home)
        proc = subprocess.run(_cli_cmd(job, trace, report), cwd="/app", env=env, capture_output=True, text=True)
        out = _result(job, proc, int((time.monotonic() - t0) * 1000), report, trace)
        out["model"] = job.get("model", LUNA_MODEL_SLUG)
        return out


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
            rel = f"seed_{r['seed']}_{r.get('policy', 'run')}_{r.get('mode', 'coop')}.jsonl"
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
    policy: str = "sustainable_coop",
    model: str = LUNA_MODEL_SLUG,
    reasoning_effort: str = "low",
    mode: str = "coop",
    scenario: str = "mixed",
    agents: int = 5,
    max_ticks: int = 180,
    window_ticks: int = 15,
    seeds: str = "",
    seed_start: int = 1,
    num_seeds: int = 10,
    save_traces: bool = False,
    dynamics_json: str = "",
    roster_json: str = "",
    out_dir: str = "",
    max_containers: int = 10,
) -> None:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")

    if task == "test":
        res = run_harbor_tests.remote(suite=suite)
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
    common = {"mode": mode, "scenario": scenario, "agents": agents, "max_ticks": max_ticks,
              "window_ticks": window_ticks, "dynamics_json": dynamics_json}

    if task == "sweep":
        pols = [p.strip() for p in policy.split(",") if p.strip()]
        jobs = [{**common, "seed": s, "policy": p, "save_trace": save_traces} for p in pols for s in seed_list]
        results = list(run_sweep_seed.map(jobs))
        tag = "all" if len(pols) > 1 else pols[0]
        target = Path(out_dir) if out_dir else REPO_ROOT / "runs" / f"harbor_sweep_{tag}_{mode}_{scenario}_{stamp}"
        by_policy = {}
        for p in pols:
            pr = [r for r in results if r.get("policy") == p]
            by_policy[p] = {"allOk": all(r.get("ok") for r in pr),
                            "allInvariantsPassed": all(bool((r.get("invariants") or {}).get("passed")) for r in pr if r.get("ok")),
                            "aggregate": aggregate_run_metrics(pr)}
        path = _save_batch(target, {"task": "sweep", "game": "harbor", "policies": pols, "seeds": seed_list, "dynamicsJson": dynamics_json or None,
                                    "timestampUtc": stamp, "byPolicy": by_policy, **{k: v for k, v in common.items() if k != "dynamics_json"}}, results)
        s = json.loads(path.read_text())
        print(json.dumps({"reportFile": str(path), "allOk": s["allOk"], "allInvariantsPassed": s["allInvariantsPassed"]}, indent=2))
        if not s["allOk"] or not s["allInvariantsPassed"]:
            raise SystemExit(1)
        return

    if task == "eval":
        secret = _make_codex_auth_secret()
        pol = "luna" if policy in ("", "sustainable_coop", "coop", "coordinated") else policy
        jobs = [{**common, "seed": s, "policy": pol, "model": model, "reasoning_effort": reasoning_effort, "roster_json": roster_json}
                for s in seed_list]
        results = list(run_eval_seed.with_options(secrets=[secret], max_containers=max_containers).map(jobs))
        target = Path(out_dir) if out_dir else REPO_ROOT / "runs" / f"harbor_eval_{model}_{mode}_{scenario}_{stamp}"
        path = _save_batch(target, {"task": "eval", "game": "harbor", "policy": pol, "model": model, "reasoningEffort": reasoning_effort,
                                    "seeds": seed_list, "dynamicsJson": dynamics_json or None, "rosterJson": roster_json or None,
                                    "timestampUtc": stamp, **{k: v for k, v in common.items() if k != "dynamics_json"}}, results)
        s = json.loads(path.read_text())
        print(json.dumps({"reportFile": str(path), "allOk": s["allOk"], "allInvariantsPassed": s["allInvariantsPassed"]}, indent=2))
        if not s["allOk"] or not s["allInvariantsPassed"]:
            raise SystemExit(1)
        return

    raise SystemExit(f"Unknown task: {task}. Expected one of: test, sweep, eval")
