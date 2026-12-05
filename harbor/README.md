# Banner Run v2 (`banner-run.v2`) — Harbor 1.4 Benchmark Suite

Self-contained [`laude-institute/harbor`](https://github.com/laude-institute/harbor) (`harbor>=0.28.0`, `schema_version = "1.4"`) multi-container benchmark suite for **Banner Run v2 — Pure 4v4 Capture-the-Flag on Broken River (`broken_river`)**.

Matches the isolated two-container + offline-verifier Harbor 1.4 architecture:
- **`main` container**: Minimal agent workspace (`node:22-slim`, `/workspace`) with zero access to engine internals or private evaluation seeds.
- **`episode` container**: Isolated Streamable HTTP MCP server (`http://episode:8765/mcp`) with collector `/finalize` and artifact export (`/episode/workspace/submission.json`, `/episode/episode.json`, `/episode/events.jsonl`).
- **`verifier` container (`environment_mode = "separate"`, `network_mode = "no-network"`)**: Completely offline Node 22 evaluator with frozen engine and hidden private seeds baked into `/tests/`.

---

## Layout

```text
harbor/
├── build-tasks.mjs                    # Deterministic bundler -> syncs engine & MCP server into tasks
├── configs/
│   ├── codex-docker.json              # Codex on local Docker
│   ├── codex-modal.json               # Codex on Modal (native Harbor multi-container)
│   ├── claude-code-docker.json        # Claude Code on local Docker
│   └── claude-code-modal.json         # Claude Code on Modal
├── tasks/
│   ├── banner-run-arena/              # Bot-engineering task (36 held-out private matches)
│   └── banner-run-live/               # Live 4v4 team commander task (40-beat replayed match)
└── README.md
```

---

## 1. Sync Standalone Task Bundles & Lint

Whenever `packages/ctf-engine/src/` or `packages/ctf-eval/src/` changes, refresh the self-contained task bundles and lint both tasks:

```bash
node harbor/build-tasks.mjs
harbor lint harbor/tasks/banner-run-arena harbor/tasks/banner-run-live
```

---

## 2. Quickstart: Oracle Verification (Local Docker)

Verify both tasks end-to-end with Harbor's built-in `oracle` agent (`harbor>=0.28.0`):

```bash
# Arena (bot-engineering task -> submits Pure 4v4 oracle bot, grades on 6 hidden seeds x 2 sides x 3 opponents)
harbor run -p harbor/tasks/banner-run-arena -a oracle --env docker

# Live (40-beat interactive 4v4 commander -> replays actionTrace offline, verifies hash & win)
harbor run -p harbor/tasks/banner-run-live -a oracle --env docker
```

---

## 3. Running Codex & Claude Code (Docker & Modal)

### Local Docker (`--env docker`)

```bash
# Codex
export OPENAI_API_KEY=...
harbor run -c harbor/configs/codex-docker.json

# Claude Code
export ANTHROPIC_API_KEY=...
harbor run -c harbor/configs/claude-code-docker.json
```

### Modal Cloud (`--env modal`)

Harbor natively runs multi-container `docker-compose.yaml` tasks on Modal with `MODAL_IMAGE_BUILDER_VERSION=2025.06`:

```bash
export MODAL_IMAGE_BUILDER_VERSION=2025.06

# Codex on Modal
export OPENAI_API_KEY=...
harbor run -c harbor/configs/codex-modal.json

# Claude Code on Modal
export ANTHROPIC_API_KEY=...
harbor run -c harbor/configs/claude-code-modal.json
```

Single-task CLI overrides also work directly:

```bash
harbor run -p harbor/tasks/banner-run-arena -a codex -m openai/gpt-6-luna --env docker
harbor run -p harbor/tasks/banner-run-live -a claude-code -m anthropic/claude-sonnet-4-5 --env modal
```

---

## 4. Inspecting Trajectories, Metrics & Replays in `ctf-viewer`

Every Harbor trial writes structured outputs under `jobs/<job-name>/<trial-id>/`:

- `verifier/reward.txt` — scalar reward in `[0.0, 1.0]`.
- `verifier/reward.json` — flat numeric reward breakdown (Harbor 0.28.0 schema).
- `verifier/metrics.json` — rich per-opponent W-D-L, per-seed scores, verb telemetry, and invariant/zero-leak proofs.
- `verifier/best-replay.json` (`banner-run-arena`) or `verifier/verified-replay.json` & `artifacts/live-replay.json` (`banner-run-live`) — viewer-ready `ctf.v2` replays.
- `artifacts/episode/events.jsonl` & `artifacts/episode/episode.json` — full MCP tool call trace and episode summary.

Load any saved `.json` replay directly into `packages/ctf-viewer` (drag-and-drop or open via the viewer's file picker) to scrub beat-by-beat through fog-of-war, bridge builds/demos, tags, and relay throws!
