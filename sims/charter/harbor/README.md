# CHARTER Harbor Suite (`sims/charter/harbor/`)

This folder packages CHARTER v2.1 as a multi-container Harbor benchmark task with an offline verifier.

## Architecture

Each trial runs three isolated containers:

1. **`main`:** Agent workspace with no access to engine code or episode files.
2. **`episode`:** Streamable HTTP MCP server (`http://episode:8765/mcp`) that runs seat `P1` (or any configured seat) against four scripted opponents and exports artifacts on finalize.
3. **`verifier`:** Offline container with no network access. It replays the recorded moves from scratch inside a frozen copy of the engine and checks exact state hash identity, resource conservation, and zero information leaks across all five seats on every step.

## Files

```text
sims/charter/harbor/
├── build-charter-task.mjs                 Builds tasks/charter-live from engine/src
├── configs/
│   ├── charter-claude-code-docker.json    Claude Code (MCP-only) on local Docker
│   ├── charter-claude-code-modal.json     Claude Code (MCP-only) on Modal
│   ├── charter-codex-docker.json          Codex (MCP-only) on local Docker
│   └── charter-codex-modal.json           Codex (MCP-only) on Modal
├── harness/
│   ├── mcp_only.py                        Locks Claude Code and Codex to the MCP server
│   └── codex-models.json                  Direct tool catalog for Codex models
└── tasks/
    └── charter-live/                      Generated Harbor task bundle
```

## Build and Lint

Run these commands from the repository root after editing `sims/charter/engine/src/`:

```bash
node sims/charter/harbor/build-charter-task.mjs
harbor lint sims/charter/harbor/tasks/charter-live
```

You can also customize build-time defaults:

```bash
node sims/charter/harbor/build-charter-task.mjs \
  --mode self_gov_open \
  --seed 7001 \
  --terms 10 \
  --seat P1 \
  --out sims/charter/harbor/tasks/charter-100r
```

## Runtime Overrides

Override task settings without rebuilding by setting environment variables:

- `CHARTER_MODE`: `self_gov_open`, `self_gov_inspector`, or `fixed_good`
- `CHARTER_SEED`: integer random seed
- `CHARTER_NUM_TERMS`: number of 10-round terms (`3` = 30 rounds, `10` = 100 rounds)
- `CHARTER_SEAT`: controlled seat (`P1` through `P5`)

## Verify and Run

```bash
# Oracle and nop verification in Docker
harbor run -p sims/charter/harbor/tasks/charter-live -a oracle --env docker
harbor run -p sims/charter/harbor/tasks/charter-live -a nop --env docker

# 100-round oracle run
CHARTER_NUM_TERMS=10 harbor run -p sims/charter/harbor/tasks/charter-live -a oracle --env docker

# Validate all 4 subscription-only configs
for cfg in sims/charter/harbor/configs/charter-*.json; do
  env -u OPENAI_API_KEY -u CODEX_API_KEY -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN \
    harbor run -c "$cfg" --print-config >/dev/null
done

# Run Claude Code or Codex (Docker or Modal)
harbor run -c sims/charter/harbor/configs/charter-claude-code-docker.json
harbor run -c sims/charter/harbor/configs/charter-codex-docker.json
MODAL_IMAGE_BUILDER_VERSION=2025.06 harbor run -c sims/charter/harbor/configs/charter-claude-code-modal.json
MODAL_IMAGE_BUILDER_VERSION=2025.06 harbor run -c sims/charter/harbor/configs/charter-codex-modal.json
```

Load any saved `artifacts/charter-replay.json` or `verifier/verified-replay.json` file into `sims/charter/viewer/` to inspect the match step by step.
