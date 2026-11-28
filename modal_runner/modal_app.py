"""Modal remote test & evaluation runner for GridWorks.

Provides reproducible Modal cloud execution for:
- smoke_codex_luna: verify Node 22 + Bun + @openai/codex + GPT-6-Luna OAuth in Modal
- run_engine_tests: execute engine unit & invariant test suites on Modal (wired once packages/engine lands)
- run_baseline_sweep: parallel N-seed scripted baseline sweeps via .map() on Modal
- run_agent_eval: parallel real GPT-6-Luna multi-agent GridWorks episodes on Modal

Security:
- ~/.codex/auth.json is NEVER baked into image layers, NEVER committed to git, and NEVER printed.
- Credentials are injected strictly at runtime via ephemeral modal.Secret.from_dict(...) and written
  with mode 0600 into an ephemeral per-call/per-container temp CODEX_HOME directory that is deleted
  after execution.
"""

from __future__ import annotations

import base64
import concurrent.futures
import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any

import modal

APP_NAME = "gridworks-eval"
LUNA_MODEL_SLUG = "gpt-6-luna"
CODEX_NPM_VERSION = "0.172.0"
REPO_ROOT = Path(__file__).resolve().parent.parent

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


def _make_codex_auth_secret(auth_path: Path | None = None) -> modal.Secret:
    """Create an ephemeral runtime-only Modal Secret from local ~/.codex/auth.json.

    Never writes secrets to disk, image layers, or stdout.
    """
    path = auth_path or Path(os.environ.get("CODEX_AUTH_PATH", Path.home() / ".codex" / "auth.json"))
    if not path.is_file():
        raise FileNotFoundError(
            f"Codex auth file not found at {path}. Run `codex login` locally first."
        )
    raw = path.read_bytes()
    # Validate JSON structure without logging any values
    parsed = json.loads(raw.decode("utf-8"))
    if not isinstance(parsed, dict) or ("tokens" not in parsed and "OPENAI_API_KEY" not in parsed):
        raise ValueError("Codex auth.json is missing expected credential fields.")
    b64 = base64.b64encode(raw).decode("ascii")
    return modal.Secret.from_dict({"CODEX_AUTH_JSON_B64": b64})


def _materialize_codex_home(parent_dir: Path, auth_bytes: bytes) -> Path:
    """Write auth.json with 0600 permissions inside an isolated CODEX_HOME directory."""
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
    """Run one isolated ephemeral `codex exec` call returning structured JSON + usage telemetry."""
    started = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="gw_codex_") as tmp:
        tmp_path = Path(tmp)
        codex_home = _materialize_codex_home(tmp_path, auth_bytes)
        schema_path = tmp_path / "schema.json"
        out_path = tmp_path / "out.json"
        schema_path.write_text(json.dumps(schema), encoding="utf-8")

        env = {
            k: v
            for k, v in os.environ.items()
            if k != "CODEX_AUTH_JSON_B64"
        }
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
            prompt,
        ]
        proc = subprocess.run(
            cmd,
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
    b64 = os.environ.pop("CODEX_AUTH_JSON_B64", "")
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

    # Verify concurrent parallel codex exec calls with isolated CODEX_HOME dirs
    parallel_prompts = [
        (
            "region_north",
            'Do NOT run any tools. Return JSON with agent_id="region_north", status="ok", action_mw=25.',
        ),
        (
            "region_south",
            'Do NOT run any tools. Return JSON with agent_id="region_south", status="ok", action_mw=75.',
        ),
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


@app.local_entrypoint()
def main(
    task: str = "smoke",
    model: str = LUNA_MODEL_SLUG,
    reasoning_effort: str = "low",
) -> None:
    if task == "smoke":
        secret = _make_codex_auth_secret()
        fn = smoke_codex_luna.with_options(secrets=[secret])
        result = fn.remote(model=model, reasoning_effort=reasoning_effort)
        print(json.dumps(result, indent=2))
        if not result.get("ok"):
            raise SystemExit(1)
    else:
        raise SystemExit(f"Unknown task: {task}. Supported right now: smoke")
