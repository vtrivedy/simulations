"""Strict MCP-only Harbor 0.28+ harness adapters for multi-agent simulation tasks.

Locks Codex and Claude Code exclusively to the single Streamable HTTP MCP server
declared in `task.toml` (e.g. `ctf`, `bw`, or `ss`) — zero shell, zero file access,
zero code execution, zero web search — following the `vtrivedy/puzzle-bench` MCP-only pattern.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import shlex

os.environ.setdefault("MODAL_IMAGE_BUILDER_VERSION", "2025.06")

from harbor.agents.installed.claude_code import ClaudeCode as HarborClaudeCode
from harbor.agents.installed.codex import Codex as HarborCodex

CODEX_NON_MCP_FEATURES = (
    "unified_exec",
    "shell_tool",
    "view_image",
    "image_generation",
    "browser_use",
    "browser_use_external",
    "computer_use",
    "in_app_browser",
    "apps",
    "plugins",
    "skill_search",
    "tool_suggest",
    "hooks",
    "goals",
    "sleep_tool",
    "multi_agent",
    "code_mode_host",
    "code_mode_interrupt",
)

def tools_note(server_name: str) -> str:
    return (
        f"For this task your ONLY tools are the MCP tools provided by the `{server_name}` "
        "MCP server. Solve and play the match using those MCP tools alone. You have no shell, "
        "no filesystem access, no code execution, and no web access."
    )


def _single_http_server(servers):
    if len(servers) != 1 or servers[0].transport != "streamable-http" or not servers[0].name:
        raise ValueError(
            "MCP-only mode requires exactly one Streamable HTTP MCP server declared in task.toml."
        )
    return servers[0]


CODEX_CATALOG = Path(__file__).with_name("codex-models.json")
_REMOTE_CODEX_CATALOG = "/tmp/mcp-only-codex-model-catalog.json"
CLAUDE_MCP_OUTPUT_TOKENS = "1000000"


def codex_direct_catalog(model: str) -> dict:
    """Disable Codex code-mode `exec`/`wait`, `apply_patch`, and `clock` for `model`."""
    catalog = json.loads(CODEX_CATALOG.read_text())
    entry = next((m for m in catalog["models"] if m["slug"] == model), None)
    if entry is None:
        raise ValueError(f"No Codex catalog entry for {model!r} in {CODEX_CATALOG.name}.")
    entry.update(
        tool_mode="direct",
        apply_patch_tool_type=None,
        experimental_supported_tools=[
            t for t in entry.get("experimental_supported_tools", []) if t != "clock"
        ],
    )
    return catalog


def codex_mcp_only_flags(
    server_name: str = "ctf",
    catalog_path: str = _REMOTE_CODEX_CATALOG,
) -> list[str]:
    flags = [
        "-c", "web_search=disabled",
        "-c", f'features.code_mode.direct_only_tool_namespaces=["mcp__{server_name}"]',
        "-c", "agents.enabled=false",
        "-c", "tools.experimental_request_user_input.enabled=false",
        "-c", f'model_catalog_json="{catalog_path}"',
        "-c", "tool_output_token_limit=1000000",
        "-c", "skills.include_instructions=false",
        "-c", "include_permissions_instructions=false",
        "-c", "include_environment_context=false",
        "-c", "include_collaboration_mode_instructions=false",
        "-c", f"developer_instructions={json.dumps(tools_note(server_name))}",
    ]
    for feature in CODEX_NON_MCP_FEATURES:
        flags += ["--disable", feature]
    return flags


def _is_truthy(value: str | bool | None) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return False


def _env_lookup(agent, key: str, runtime_env: dict[str, str] | None = None) -> str | None:
    if runtime_env and key in runtime_env:
        return runtime_env[key]
    get_env = getattr(agent, "_get_env", None)
    if callable(get_env):
        return get_env(key)
    return os.environ.get(key)


def _has_forced_env_key(agent, keys: tuple[str, ...]) -> str | None:
    for attr in ("_resolved_env_vars", "_extra_env"):
        mapping = getattr(agent, attr, None)
        if isinstance(mapping, dict):
            for key in keys:
                val = mapping.get(key)
                if isinstance(val, str) and val.strip():
                    return key
    return None


def _validate_codex_subscription_auth(agent, runtime_env: dict[str, str] | None = None) -> Path:
    forced = _has_forced_env_key(agent, ("OPENAI_API_KEY", "CODEX_API_KEY"))
    if forced:
        raise ValueError(
            f"CODEX_FORCE_AUTH_JSON=true forbids forced API key {forced!r}."
        )
    if getattr(agent, "_model_api_key_name", None):
        raise ValueError(
            "CODEX_FORCE_AUTH_JSON=true forbids explicit model_api_key_name."
        )
    auth_path_raw = _env_lookup(agent, "CODEX_AUTH_JSON_PATH", runtime_env)
    auth_path = (
        Path(auth_path_raw).expanduser()
        if auth_path_raw
        else (Path.home() / ".codex" / "auth.json")
    )
    if not auth_path.is_file():
        raise ValueError(
            f"CODEX_FORCE_AUTH_JSON=true requires an existing Codex auth.json at {auth_path}."
        )
    try:
        data = json.loads(auth_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(
            f"CODEX_FORCE_AUTH_JSON=true failed to parse {auth_path}: {exc}"
        ) from exc
    if not isinstance(data, dict):
        raise ValueError(f"Codex auth file {auth_path} must contain a JSON object.")
    if data.get("auth_mode") != "chatgpt":
        raise ValueError(
            f"Codex auth file {auth_path} must have auth_mode == 'chatgpt', got {data.get('auth_mode')!r}."
        )
    if not data.get("tokens"):
        raise ValueError(
            f"Codex auth file {auth_path} is missing subscription tokens."
        )
    if str(data.get("OPENAI_API_KEY") or "").strip():
        raise ValueError(
            f"Codex auth file {auth_path} must not contain a non-empty OPENAI_API_KEY."
        )
    return auth_path


def _validate_claude_subscription_auth(agent, runtime_env: dict[str, str] | None = None) -> str:
    forced = _has_forced_env_key(agent, ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"))
    if forced:
        raise ValueError(
            f"CLAUDE_FORCE_OAUTH=true forbids forced API key {forced!r}."
        )
    if getattr(agent, "_model_api_key_name", None):
        raise ValueError(
            "CLAUDE_FORCE_OAUTH=true forbids explicit model_api_key_name."
        )
    oauth_token = (_env_lookup(agent, "CLAUDE_CODE_OAUTH_TOKEN", runtime_env) or "").strip()
    if not oauth_token:
        raise ValueError(
            "CLAUDE_FORCE_OAUTH=true requires a non-empty CLAUDE_CODE_OAUTH_TOKEN."
        )
    return oauth_token


class CodexMcpOnly(HarborCodex):
    """Harbor Codex adapter restricted strictly to the task's single Streamable HTTP MCP server."""

    async def run(self, instruction, environment, context):
        if _is_truthy(_env_lookup(self, "CODEX_FORCE_AUTH_JSON")):
            _validate_codex_subscription_auth(self)
        active_model = self._base_config.get("model") or self.model_name.split("/")[-1]
        catalog = self.logs_dir / "model-catalog.json"
        catalog.write_text(json.dumps(codex_direct_catalog(active_model)))
        await environment.upload_file(catalog, _REMOTE_CODEX_CATALOG)
        catalog.unlink()
        await super().run(instruction, environment, context)

    async def exec_as_agent(self, environment, command, env=None, cwd=None, timeout_sec=None):
        force_auth_json = _is_truthy(_env_lookup(self, "CODEX_FORCE_AUTH_JSON", env))
        if force_auth_json:
            _validate_codex_subscription_auth(self, env)
            if env is not None:
                env = {
                    k: v
                    for k, v in env.items()
                    if k not in ("OPENAI_API_KEY", "CODEX_API_KEY")
                }
        if "codex exec " in command:
            server = _single_http_server(self.mcp_servers)
            flags = codex_mcp_only_flags(server_name=server.name)
            enable = "--json --enable unified_exec "
            if enable in command:
                command = command.replace(enable, "--json " + shlex.join(flags) + " ", 1)
            elif "--json " in command:
                command = command.replace("--json ", "--json " + shlex.join(flags) + " ", 1)
            if force_auth_json and "OPENAI_API_KEY=" not in command:
                command = command.replace(
                    "codex exec ", "OPENAI_API_KEY= CODEX_API_KEY= codex exec ", 1
                )
        return await super().exec_as_agent(environment, command, env=env, cwd=cwd, timeout_sec=timeout_sec)


def claude_mcp_only_flags(servers, *, allow_oauth: bool = False) -> list[str]:
    server = _single_http_server(servers)
    config = {"mcpServers": {server.name: {"type": "http", "url": server.url}}}
    isolation = ["--setting-sources", "", "--disable-slash-commands"] if allow_oauth else ["--bare"]
    return [
        *isolation,
        "--tools", "",
        "--strict-mcp-config",
        "--mcp-config", json.dumps(config),
        "--append-system-prompt", tools_note(server.name),
    ]


class ClaudeCodeMcpOnly(HarborClaudeCode):
    """Harbor Claude Code adapter restricted strictly to the task's single Streamable HTTP MCP server."""

    async def run(self, instruction, environment, context):
        if _is_truthy(_env_lookup(self, "CLAUDE_FORCE_OAUTH")):
            _validate_claude_subscription_auth(self)
        await super().run(instruction, environment, context)

    async def exec_as_agent(self, environment, command, env=None, cwd=None, timeout_sec=None):
        marker = "claude --verbose --output-format=stream-json "
        force_oauth = _is_truthy(_env_lookup(self, "CLAUDE_FORCE_OAUTH", env))
        if force_oauth:
            _validate_claude_subscription_auth(self, env)
            env_map = {
                k: v
                for k, v in (env or {}).items()
                if k not in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")
            }
            if marker in command:
                flags = claude_mcp_only_flags(self.mcp_servers, allow_oauth=True)
                command = command.replace(
                    marker,
                    "unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN; "
                    + marker
                    + shlex.join(flags)
                    + " ",
                    1,
                )
                env = {**env_map, "MAX_MCP_OUTPUT_TOKENS": CLAUDE_MCP_OUTPUT_TOKENS}
            elif env is not None:
                env = env_map
        elif marker in command:
            env_map = env or {}
            allow_oauth = bool(env_map.get("CLAUDE_CODE_OAUTH_TOKEN")) and not env_map.get("ANTHROPIC_API_KEY")
            flags = claude_mcp_only_flags(self.mcp_servers, allow_oauth=allow_oauth)
            command = command.replace(marker, marker + shlex.join(flags) + " ", 1)
            env = {**env_map, "MAX_MCP_OUTPUT_TOKENS": CLAUDE_MCP_OUTPUT_TOKENS}
        return await super().exec_as_agent(environment, command, env=env, cwd=cwd, timeout_sec=timeout_sec)

    def _resolved_model_name(self):
        return self.model_name.split("/")[-1] if self.model_name else super()._resolved_model_name()
