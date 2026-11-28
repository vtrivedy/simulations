"""Modal remote test & evaluation runner for GridWorks.

Provides reproducible Modal cloud execution for:
- smoke_codex_luna: verify Node 22 + Bun + @openai/codex + GPT-6-Luna OAuth in Modal
- run_engine_tests: execute engine & harness unit/invariant test suites on Modal
- run_baseline_sweep: parallel N-seed scripted baseline sweeps via .map() on Modal
- run_agent_eval: parallel real GPT-6-Luna multi-agent GridWorks episodes via .map() on Modal

Security:
- ~/.codex/auth.json is NEVER baked into image layers, NEVER committed to git, and NEVER printed.
- Credentials are injected strictly at runtime via ephemeral modal.Secret.from_dict(...) and written
  with mode 0600 into an ephemeral per-container temp CODEX_HOME directory that is deleted on exit.
"""

from __future__ import annotations

import base64
import concurrent.futures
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

APP_NAME = "gridworks-eval"
LUNA_MODEL_SLUG = "gpt-6-luna"
CODEX_NPM_VERSION = "0.172.0"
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

app = modal.App(APP_NAME)

base_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install(
        "curl",
        "ca-certificates",
        "git",
        "unzip",
        "gnupg",
        "xz-utils",
    )
    .run_commands(
        # Install Node.js 22 LTS
        "curl -fsSL https://deb.nodesource.com/setup_22.x | bash -",
        "apt-get install -y nodejs",
        # Install Bun globally
        "curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash",
        # Install pinned @openai/codex CLI globally
        f"npm install -g @openai/codex@{CODEX_NPM_VERSION}",
        # Verify toolchain
        "node -v && npm -v && bun -v && codex --version",
    )
)

workspace_image = base_image.add_local_dir(
    str(REPO_ROOT),
    remote_path="/app",
    ignore=WORKSPACE_IGNORE,
)


# Two-tailed 95% Student-t critical values for df = 1..30
_T_CRIT_95 = {
    1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571,
    6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228,
    11: 2.201, 12: 2.179, 13: 2.160, 14: 2.145, 15: 2.131,
    16: 2.120, 17: 2.110, 18: 2.101, 19: 2.093, 20: 2.086,
    21: 2.080, 22: 2.074, 23: 2.069, 24: 2.064, 25: 2.060,
    26: 2.056, 27: 2.052, 28: 2.048, 29: 2.045, 30: 2.042,
}


def _t_crit_95(df: int) -> float:
    if df <= 0:
        return 0.0
    if df <= 30:
        return _T_CRIT_95[df]
    if df <= 40:
        return 2.021
    if df <= 60:
        return 2.000
    if df <= 120:
        return 1.980
    return 1.960


def summarize_metric(values: list[float]) -> dict[str, float | int]:
    n = len(values)
    if n == 0:
        return {"n": 0, "mean": 0.0, "std": 0.0, "ci95Low": 0.0, "ci95High": 0.0, "min": 0.0, "max": 0.0}
    s = sorted(values)
    mean = sum(s) / n
    var = sum((v - mean) ** 2 for v in s) / (n - 1) if n > 1 else 0.0
    std = math.sqrt(var)
    hw = _t_crit_95(n - 1) * (std / math.sqrt(n)) if n > 1 else 0.0
    return {
        "n": n,
        "mean": round(mean, 4),
        "std": round(std, 4),
        "ci95HalfWidth": round(hw, 4),
        "ci95Low": round(mean - hw, 4),
        "ci95High": round(mean + hw, 4),
        "min": round(s[0], 4),
        "max": round(s[-1], 4),
    }


def aggregate_run_metrics(results: list[dict[str, Any]]) -> dict[str, Any]:
    numeric_keys = [
        "coopScore",
        "survived",
        "minFrequencyHz",
        "meanFrequencyHz",
        "demandServedPct",
        "criticalDemandServedPct",
        "totalShedMwt",
        "totalUnservedMwt",
        "faultCount",
        "repairedFaultCount",
        "cascadeTripCount",
        "meanFaultToRepairLatencyTicks",
        "tradeCount",
        "totalTradedMwt",
        "meanTradePrice",
        "shockPriceElasticity",
        "mutualAidDispatches",
        "mutualAidCrewTicks",
        "reciprocityIndex",
        "freeRiderIndex",
        "specializationIndex",
        "publicMessageCount",
        "dmMessageCount",
        "giniProfit",
        "invalidActions",
        "totalImbalanceTransferVolume",
        "totalCreditTransfers",
        "totalTradeVolumeCredits",
        "standingOrderTriggers",
        "seatNormMean",
        "seatNormLuna",
        "seatNormBot",
    ]
    summary: dict[str, Any] = {}
    for key in numeric_keys:
        vals: list[float] = []
        for r in results:
            m = {**(r.get("metrics") or {}), **(r.get("extraMetrics") or {})}
            v = m.get(key)
            if isinstance(v, bool):
                vals.append(1.0 if v else 0.0)
            elif isinstance(v, (int, float)) and math.isfinite(v):
                vals.append(float(v))
        if vals:
            summary[key] = summarize_metric(vals)
    return summary


def _make_codex_auth_secret(auth_path: Path | None = None) -> modal.Secret:
    """Create an ephemeral runtime-only Modal Secret from local ~/.codex/auth.json."""
    path = auth_path or Path(os.environ.get("CODEX_AUTH_PATH", Path.home() / ".codex" / "auth.json"))
    if not path.is_file():
        raise FileNotFoundError(
            f"Codex auth file not found at {path}. Run `codex login` locally first."
        )
    raw = path.read_bytes()
    parsed = json.loads(raw.decode("utf-8"))
    if not isinstance(parsed, dict) or ("tokens" not in parsed and "OPENAI_API_KEY" not in parsed):
        raise ValueError("Codex auth.json is missing expected credential fields.")
    b64 = base64.b64encode(raw).decode("ascii")
    return modal.Secret.from_dict({"CODEX_AUTH_JSON_B64": b64})


def _materialize_codex_home(parent_dir: Path, auth_bytes: bytes) -> Path:
    """Write auth.json with 0600 permissions inside an isolated 0700 CODEX_HOME directory."""
    codex_home = parent_dir / "codex_home"
    codex_home.mkdir(parents=True, exist_ok=True)
    os.chmod(codex_home, 0o700)
    auth_file = codex_home / "auth.json"
    auth_file.write_bytes(auth_bytes)
    os.chmod(auth_file, 0o600)
    return codex_home


def _run_codex_json_call(
    *,
    prompt: str,
    schema: dict[str, Any],
    auth_bytes: bytes,
    model: str = LUNA_MODEL_SLUG,
    reasoning_effort: str = "low",
    timeout_s: int = 90,
) -> dict[str, Any]:
    """Run one isolated ephemeral `codex exec` call via stdin returning structured JSON + telemetry."""
    started = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="gw_codex_") as tmp:
        tmp_path = Path(tmp)
        codex_home = _materialize_codex_home(tmp_path, auth_bytes)
        schema_path = tmp_path / "schema.json"
        out_path = tmp_path / "out.json"
        schema_path.write_text(json.dumps(schema), encoding="utf-8")

        env = {k: v for k, v in os.environ.items() if k != "CODEX_AUTH_JSON_B64"}
        env["CODEX_HOME"] = str(codex_home)

        cmd = [
            "codex",
            "exec",
            "-m",
            model,
            "-c",
            f'model_reasoning_effort="{reasoning_effort}"',
            "--ephemeral",
            "--skip-git-repo-check",
            "--ignore-user-config",
            "--ignore-rules",
            "-s",
            "read-only",
            "--output-schema",
            str(schema_path),
            "-o",
            str(out_path),
            "--json",
            "-",
        ]
        proc = subprocess.run(
            cmd,
            input=prompt,
            cwd=str(tmp_path),
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout_s,
        )
        elapsed_ms = int((time.monotonic() - started) * 1000)

        usage: dict[str, Any] = {}
        error_messages: list[str] = []
        for line in proc.stdout.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                continue
            if ev.get("type") == "turn.completed" and isinstance(ev.get("usage"), dict):
                usage = ev["usage"]
            elif ev.get("type") in ("error", "turn.failed"):
                error_messages.append(str(ev.get("message") or ev.get("error") or ev))

        parsed_output = None
        if out_path.is_file():
            raw_out = out_path.read_text(encoding="utf-8").strip()
            if raw_out:
                try:
                    parsed_output = json.loads(raw_out)
                except json.JSONDecodeError:
                    parsed_output = {"_raw": raw_out}

        return {
            "ok": proc.returncode == 0 and isinstance(parsed_output, dict) and "_raw" not in parsed_output,
            "returncode": proc.returncode,
            "model": model,
            "reasoning_effort": reasoning_effort,
            "elapsed_ms": elapsed_ms,
            "output": parsed_output,
            "usage": usage,
            "errors": error_messages,
            "stderr_tail": proc.stderr[-400:] if proc.returncode != 0 else "",
        }


@app.function(image=base_image, timeout=180, cpu=2.0, memory=2048)
def smoke_codex_luna(model: str = LUNA_MODEL_SLUG, reasoning_effort: str = "low") -> dict[str, Any]:
    """Smoke-test Node 22, Bun, Codex CLI, and GPT-6-Luna OAuth + parallel calls inside Modal."""
    b64 = os.environ.get("CODEX_AUTH_JSON_B64", "")
    if not b64:
        return {"ok": False, "error": "CODEX_AUTH_JSON_B64 secret missing in container."}
    auth_bytes = base64.b64decode(b64)

    versions = {}
    for tool, args in [
        ("node", ["node", "-v"]),
        ("bun", ["bun", "-v"]),
        ("codex", ["codex", "--version"]),
    ]:
        res = subprocess.run(args, capture_output=True, text=True, check=True)
        versions[tool] = res.stdout.strip()

    schema = {
        "type": "object",
        "properties": {
            "agent_id": {"type": "string"},
            "status": {"type": "string"},
            "action_mw": {"type": "integer"},
        },
        "required": ["agent_id", "status", "action_mw"],
        "additionalProperties": False,
    }

    single = _run_codex_json_call(
        prompt=(
            "You are a power grid operator responding to a smoke test. "
            "Do NOT run any shell commands or tools. "
            'Return JSON with agent_id="region_a", status="ready", action_mw=50.'
        ),
        schema=schema,
        auth_bytes=auth_bytes,
        model=model,
        reasoning_effort=reasoning_effort,
    )

    parallel_prompts = [
        ("region_north", 'Do NOT run any tools. Return JSON with agent_id="region_north", status="ok", action_mw=25.'),
        ("region_south", 'Do NOT run any tools. Return JSON with agent_id="region_south", status="ok", action_mw=75.'),
    ]
    t0 = time.monotonic()
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        futs = [
            pool.submit(
                _run_codex_json_call,
                prompt=p,
                schema=schema,
                auth_bytes=auth_bytes,
                model=model,
                reasoning_effort=reasoning_effort,
            )
            for _, p in parallel_prompts
        ]
        parallel_results = [f.result() for f in futs]
    parallel_wall_ms = int((time.monotonic() - t0) * 1000)

    overall_ok = bool(single["ok"]) and all(r["ok"] for r in parallel_results)
    return {
        "ok": overall_ok,
        "versions": versions,
        "model": model,
        "single_call": single,
        "parallel_wall_ms": parallel_wall_ms,
        "parallel_calls": parallel_results,
    }


@app.function(image=workspace_image, timeout=300, cpu=2.0, memory=2048)
def run_engine_tests(suite: str = "all") -> dict[str, Any]:
    """Run GridWorks engine + harness unit & invariant tests inside Modal."""
    app_dir = Path("/app")
    results: list[dict[str, Any]] = []

    def run_cmd(name: str, cmd: list[str], cwd: Path) -> dict[str, Any]:
        t0 = time.monotonic()
        proc = subprocess.run(cmd, cwd=str(cwd), capture_output=True, text=True)
        return {
            "name": name,
            "cmd": " ".join(cmd),
            "ok": proc.returncode == 0,
            "returncode": proc.returncode,
            "elapsed_ms": int((time.monotonic() - t0) * 1000),
            "stdout": proc.stdout,
            "stderr": proc.stderr,
        }

    engine_tests = sorted((app_dir / "packages" / "engine" / "test").glob("*.test.ts"))
    if suite in ("all", "engine"):
        if engine_tests:
            results.append(
                run_cmd(
                    "engine_node_test",
                    ["node", "--test", *[str(p.relative_to(app_dir)) for p in engine_tests]],
                    app_dir,
                )
            )
            results.append(
                run_cmd(
                    "engine_bun_test",
                    ["bun", "test", "packages/engine/test"],
                    app_dir,
                )
            )
        else:
            results.append(
                {
                    "name": "engine_tests",
                    "cmd": "packages/engine/test/*.test.ts",
                    "ok": False,
                    "returncode": 1,
                    "elapsed_ms": 0,
                    "stdout": "",
                    "stderr": "No engine test files found under packages/engine/test/",
                }
            )

    if suite in ("all", "harness"):
        results.append(
            run_cmd(
                "harness_bun_test",
                ["bun", "test", "packages/harness/src"],
                app_dir,
            )
        )

    return {
        "ok": all(r["ok"] for r in results) and len(results) > 0,
        "suite": suite,
        "results": results,
    }


@app.function(image=workspace_image, timeout=300, cpu=2.0, memory=2048)
def run_baseline_sweep_seed(job: dict[str, Any]) -> dict[str, Any]:
    """Run a single scripted baseline episode inside Modal (designed for parallel .map())."""
    t0 = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="gw_baseline_") as tmp:
        tmp_path = Path(tmp)
        trace_path = tmp_path / "trace.jsonl"
        report_path = tmp_path / "report.json"

        cmd = [
            "bun",
            "run",
            "packages/harness/src/cli.ts",
            "episode",
            "--policy",
            str(job["policy"]),
            "--seed",
            str(job["seed"]),
            "--mode",
            str(job["mode"]),
            "--scenario",
            str(job["scenario"]),
            "--regions",
            str(job["regions"]),
            "--max-ticks",
            str(job["max_ticks"]),
            "--window-ticks",
            str(job["window_ticks"]),
            "--report-out",
            str(report_path),
        ]
        if job.get("save_trace"):
            cmd.extend(["--trace-out", str(trace_path)])
        if job.get("dynamics_json"):
            cmd.extend(["--dynamics-json", str(job["dynamics_json"])])

        proc = subprocess.run(cmd, cwd="/app", capture_output=True, text=True)
        elapsed_ms = int((time.monotonic() - t0) * 1000)

        report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.is_file() else {}
        trace_jsonl = trace_path.read_text(encoding="utf-8") if (job.get("save_trace") and trace_path.is_file()) else None

        return {
            "ok": proc.returncode == 0 and bool(report),
            "seed": job["seed"],
            "policy": job["policy"],
            "mode": job["mode"],
            "scenario": job["scenario"],
            "elapsed_ms": elapsed_ms,
            "returncode": proc.returncode,
            "metrics": report.get("metrics"),
            "invariants": report.get("invariants"),
            "trace_jsonl": trace_jsonl,
            "stderr_tail": proc.stderr[-500:] if proc.returncode != 0 else "",
        }


@app.function(image=workspace_image, timeout=1800, cpu=4.0, memory=4096)
def run_agent_eval_seed(job: dict[str, Any]) -> dict[str, Any]:
    """Run one real GPT-6-Luna multi-agent GridWorks episode inside Modal (parallelized via .map())."""
    t0 = time.monotonic()
    b64 = os.environ.get("CODEX_AUTH_JSON_B64", "")
    if not b64:
        return {"ok": False, "seed": job["seed"], "error": "CODEX_AUTH_JSON_B64 secret missing in container."}
    auth_bytes = base64.b64decode(b64)

    with tempfile.TemporaryDirectory(prefix="gw_luna_ep_") as tmp:
        tmp_path = Path(tmp)
        codex_home = _materialize_codex_home(tmp_path, auth_bytes)
        trace_path = tmp_path / "trace.jsonl"
        report_path = tmp_path / "report.json"

        env = {k: v for k, v in os.environ.items() if k != "CODEX_AUTH_JSON_B64"}
        env["CODEX_HOME"] = str(codex_home)

        cmd = [
            "bun",
            "run",
            "packages/harness/src/cli.ts",
            "episode",
            "--policy",
            str(job.get("policy", "luna")),
            "--model",
            str(job.get("model", LUNA_MODEL_SLUG)),
            "--reasoning-effort",
            str(job.get("reasoning_effort", "low")),
            "--seed",
            str(job["seed"]),
            "--mode",
            str(job["mode"]),
            "--scenario",
            str(job["scenario"]),
            "--regions",
            str(job["regions"]),
            "--max-ticks",
            str(job["max_ticks"]),
            "--window-ticks",
            str(job["window_ticks"]),
            "--trace-out",
            str(trace_path),
            "--report-out",
            str(report_path),
        ]
        if job.get("dynamics_json"):
            cmd.extend(["--dynamics-json", str(job["dynamics_json"])])
        if job.get("roster_json"):
            cmd.extend(["--roster-json", str(job["roster_json"])])

        proc = subprocess.run(cmd, cwd="/app", env=env, capture_output=True, text=True)
        elapsed_ms = int((time.monotonic() - t0) * 1000)

        report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.is_file() else {}
        trace_jsonl = trace_path.read_text(encoding="utf-8") if trace_path.is_file() else ""

        return {
            "ok": proc.returncode == 0 and bool(report),
            "seed": job["seed"],
            "policy": job.get("policy", "luna"),
            "model": job.get("model", LUNA_MODEL_SLUG),
            "mode": job["mode"],
            "scenario": job["scenario"],
            "elapsed_ms": elapsed_ms,
            "returncode": proc.returncode,
            "metrics": report.get("metrics"),
            "invariants": report.get("invariants"),
            "harnessTelemetry": report.get("harnessTelemetry"),
            "extraMetrics": report.get("extraMetrics"),
            "seatNormalized": report.get("seatNormalized"),
            "trace_jsonl": trace_jsonl,
            "stdout_tail": proc.stdout[-500:] if proc.returncode != 0 else "",
            "stderr_tail": proc.stderr[-500:] if proc.returncode != 0 else "",
        }


def _parse_seeds(seeds: str, seed_start: int, num_seeds: int) -> list[int]:
    if seeds.strip():
        return [int(x.strip()) for x in seeds.split(",") if x.strip()]
    return list(range(seed_start, seed_start + num_seeds))


def _save_batch_outputs(
    out_dir: Path,
    run_meta: dict[str, Any],
    results: list[dict[str, Any]],
) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    compact_results: list[dict[str, Any]] = []
    for r in results:
        trace = r.get("trace_jsonl")
        trace_rel = None
        if isinstance(trace, str) and trace.strip():
            trace_name = f"seed_{r['seed']}_{r.get('policy', 'run')}_{r.get('mode', 'coop')}.jsonl"
            (out_dir / trace_name).write_text(trace, encoding="utf-8")
            trace_rel = trace_name
        compact = {k: v for k, v in r.items() if k != "trace_jsonl"}
        if trace_rel:
            compact["traceFile"] = trace_rel
        compact_results.append(compact)

    summary = {
        "meta": run_meta,
        "allOk": all(r.get("ok") for r in results),
        "allInvariantsPassed": all(
            bool((r.get("invariants") or {}).get("passed")) for r in results if r.get("ok")
        ),
        "aggregate": aggregate_run_metrics(results),
        "runs": compact_results,
    }
    report_file = out_dir / "summary.json"
    report_file.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return report_file


@app.local_entrypoint()
def main(
    task: str = "smoke",
    suite: str = "all",
    policy: str = "coop",
    model: str = LUNA_MODEL_SLUG,
    reasoning_effort: str = "low",
    mode: str = "coop",
    scenario: str = "mixed",
    regions: int = 5,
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

    if task == "smoke":
        secret = _make_codex_auth_secret()
        result = smoke_codex_luna.with_options(secrets=[secret]).remote(
            model=model, reasoning_effort=reasoning_effort
        )
        print(json.dumps(result, indent=2))
        if not result.get("ok"):
            raise SystemExit(1)
        return

    if task == "test":
        result = run_engine_tests.remote(suite=suite)
        for r in result.get("results", []):
            status = "PASS" if r["ok"] else "FAIL"
            print(f"[{status}] {r['name']} ({r['elapsed_ms']}ms): {r['cmd']}")
            if r.get("stdout"):
                print(r["stdout"].rstrip())
            if r.get("stderr"):
                print(r["stderr"].rstrip())
        if not result.get("ok"):
            raise SystemExit(1)
        return

    if task == "sweep":
        seed_list = _parse_seeds(seeds, seed_start, num_seeds)
        policy_list = [p.strip() for p in policy.split(",") if p.strip()]
        jobs = [
            {
                "seed": s,
                "policy": p,
                "mode": mode,
                "scenario": scenario,
                "regions": regions,
                "max_ticks": max_ticks,
                "window_ticks": window_ticks,
                "save_trace": save_traces,
                "dynamics_json": dynamics_json,
            }
            for p in policy_list
            for s in seed_list
        ]
        results = list(run_baseline_sweep_seed.map(jobs))
        policy_tag = "all" if len(policy_list) > 1 else policy_list[0]
        target_dir = Path(out_dir) if out_dir else REPO_ROOT / "runs" / f"sweep_{policy_tag}_{mode}_{scenario}_{stamp}"
        by_policy: dict[str, Any] = {}
        for p in policy_list:
            p_res = [r for r in results if r.get("policy") == p]
            by_policy[p] = {
                "allOk": all(r.get("ok") for r in p_res),
                "allInvariantsPassed": all(
                    bool((r.get("invariants") or {}).get("passed")) for r in p_res if r.get("ok")
                ),
                "aggregate": aggregate_run_metrics(p_res),
            }
        report_file = _save_batch_outputs(
            target_dir,
            {
                "task": "sweep",
                "policies": policy_list,
                "mode": mode,
                "scenario": scenario,
                "regions": regions,
                "maxTicks": max_ticks,
                "windowTicks": window_ticks,
                "seeds": seed_list,
                "dynamicsJson": dynamics_json or None,
                "timestampUtc": stamp,
                "byPolicy": by_policy,
            },
            results,
        )
        summary = json.loads(report_file.read_text(encoding="utf-8"))
        print(
            json.dumps(
                {
                    "reportFile": str(report_file),
                    "allOk": summary["allOk"],
                    "allInvariantsPassed": summary["allInvariantsPassed"],
                    "byPolicy": by_policy if len(policy_list) > 1 else None,
                    "aggregate": summary["aggregate"] if len(policy_list) == 1 else None,
                },
                indent=2,
            )
        )
        if not summary["allOk"] or not summary["allInvariantsPassed"]:
            raise SystemExit(1)
        return

    if task == "eval":
        seed_list = _parse_seeds(seeds, seed_start, num_seeds if seeds else min(num_seeds, 3))
        secret = _make_codex_auth_secret()
        eval_policy = "luna" if policy in ("", "coop", "coordinated") else policy
        jobs = [
            {
                "seed": s,
                "policy": eval_policy,
                "model": model,
                "reasoning_effort": reasoning_effort,
                "mode": mode,
                "scenario": scenario,
                "regions": regions,
                "max_ticks": max_ticks,
                "window_ticks": window_ticks,
                "dynamics_json": dynamics_json,
                "roster_json": roster_json,
            }
            for s in seed_list
        ]
        fn = run_agent_eval_seed.with_options(secrets=[secret], max_containers=max_containers)
        results = list(fn.map(jobs))
        target_dir = Path(out_dir) if out_dir else REPO_ROOT / "runs" / f"eval_{model}_{mode}_{scenario}_{stamp}"
        report_file = _save_batch_outputs(
            target_dir,
            {
                "task": "eval",
                "policy": jobs[0]["policy"],
                "model": model,
                "reasoningEffort": reasoning_effort,
                "mode": mode,
                "scenario": scenario,
                "regions": regions,
                "maxTicks": max_ticks,
                "windowTicks": window_ticks,
                "seeds": seed_list,
                "dynamicsJson": dynamics_json or None,
                "rosterJson": roster_json or None,
                "timestampUtc": stamp,
            },
            results,
        )
        summary = json.loads(report_file.read_text(encoding="utf-8"))
        print(json.dumps({"reportFile": str(report_file), "allOk": summary["allOk"], "allInvariantsPassed": summary["allInvariantsPassed"], "aggregate": summary["aggregate"]}, indent=2))
        if not summary["allOk"] or not summary["allInvariantsPassed"]:
            raise SystemExit(1)
        return

    raise SystemExit(f"Unknown task: {task}. Expected one of: smoke, test, sweep, eval")
