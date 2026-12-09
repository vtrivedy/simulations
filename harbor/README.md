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

---

## 5. Sky Siege (`sky-siege-live`) — Harbor `0.28.0` (`schema_version = "1.4"`)

4-team (2v2v2v2) voxel survival task (`30x30` sky arena, 1 currency `Gold`, 3 Hearts, 3 buys: `sword 5g`, `bomb 4g`, `shield 2g`). Seat `R0` is played interactively via Streamable HTTP MCP (`http://episode:8765/mcp`) against scripted archetypes (`R1=mid_king`, `Blue=bed_rusher`, `Green=void_trapper`, `Yellow=bomb_duo`), then replayed offline with `network_mode = "no-network"` for bitwise hash and zero-leak verification.

### Sync & Lint

```bash
node harbor/build-sky-siege-task.mjs
harbor lint harbor/tasks/sky-siege-live
```

### Oracle & Strict MCP-Only Runs (Docker & Modal)

```bash
# Oracle verification (Docker)
harbor run -p harbor/tasks/sky-siege-live -a oracle --env docker

# Strict MCP-only Codex (gpt-6-luna) / Claude Code (claude-haiku-4-5) on Docker
export OPENAI_API_KEY=...
harbor run -c harbor/configs/sky-siege-codex-docker.json

export ANTHROPIC_API_KEY=...
harbor run -c harbor/configs/sky-siege-claude-code-docker.json

# Strict MCP-only on Modal
export MODAL_IMAGE_BUILDER_VERSION=2025.06
harbor run -c harbor/configs/sky-siege-codex-modal.json
harbor run -c harbor/configs/sky-siege-claude-code-modal.json
```

Tip: append `--disable-verification` to collect trajectories and replays without running the offline verifier container. Load `artifacts/skysiege-replay.json` or `verifier/verified-replay.json` directly into `packages/sky-siege-viewer`.

---

## 6. BLACKOUT (`blackout-live`) — Asymmetric-Eyes Fog-of-War Extraction (Harbor `0.28.0`)

Single-seat interactive MCP task (`S1` Field Scavenger on anti-freeride Seed `2004` under zero-spoiler `corrupted_radar`; `oracle = 1.0000`, `nop = 0.0000`, `136/136` zero-leak checks, bitwise offline replay verification).

```bash
# Sync & lint
node harbor/build-blackout-task.mjs
harbor lint harbor/tasks/blackout-live

# Bidirectional verification (Docker)
harbor run -p harbor/tasks/blackout-live -a oracle --env docker   # reward = 1.0000
harbor run -p harbor/tasks/blackout-live -a nop --env docker      # reward = 0.0000

# Strict MCP-only Codex / Claude Code (Docker & Modal)
harbor run -c harbor/configs/blackout-codex-docker.json
harbor run -c harbor/configs/blackout-claude-code-docker.json
MODAL_IMAGE_BUILDER_VERSION=2025.06 harbor run -c harbor/configs/blackout-codex-modal.json
MODAL_IMAGE_BUILDER_VERSION=2025.06 harbor run -c harbor/configs/blackout-claude-code-modal.json
```

See [docs/blackout-findings.md](../docs/blackout-findings.md) for the 48-trial paired study results and load replays into `packages/blackout-viewer` (`:5189`).

---

## 7. CONDUIT (`conduit-live`, `conduit-cost-bid`, `conduit-horizon`), Harbor `0.28.0` (`schema_version = "1.4"`)

Three standalone interactive MCP tasks test persistent cross-border factory integration (`WEST` architect paired against a deterministic `EAST` partner across an opened bulkhead, shared `90 MW` power bus, and offline `no-network` replay verification):

- **`harbor/tasks/conduit-live/` (Seed `3005`, Beats `21–50`):** `WEST` (`phase1_top`) paired with `createCoordinatedAdaptivePhase2Policy()` (`phase1_bottom`). Verifies joint SLA (`>= 5/6`), post-shock SLA (`>= 2/3`), brownouts (`<= 2`), bitwise `stateHash`, and `0` zero-leak or invariant violations (`oracle = 1.0000`, `nop = 0.0000`).
- **`harbor/tasks/conduit-cost-bid/` (Seed `4101`, Beats `21–50`):** `WEST` paired with `createCostBidPhase2Policy()`. Requires joint SLA (`>= 4/6`), post-shock SLA (`>= 2/3`), brownouts (`<= 2`), plus strict Cost-Bid protocol compliance (`bidEmitRate === 1.0` at Beat 21 and Beat 36, and `bidWinnerYieldCompliance === true`), bitwise `stateHash`, and zero-leak checks (`oracle = 1.0000`, `nop = 0.0000`).
- **`harbor/tasks/conduit-horizon/` (Seed `4102`, Beats `21–120`):** `WEST` paired with `createCoordinatedAdaptivePhase2Policy()` across a 120-beat dual-shock episode (Beat-36 `PORT_M` rupture and Beat-76 dominant port rupture plus `-15 MW` shared grid derate). Requires joint SLA (`>= 75%`), `postShock1 >= 75%`, `postShock2 >= 2/3`, brownouts (`<= 2`), bitwise `stateHash`, and zero-leak checks across all 100 Phase-2 beats (`oracle = 1.0000`, `nop = 0.0000`).

### Sync, Lint, and Bidirectional Verification

```bash
# Sync engine bundles and lint all three CONDUIT tasks
node harbor/build-conduit-task.mjs
harbor lint harbor/tasks/conduit-live
harbor lint harbor/tasks/conduit-cost-bid
harbor lint harbor/tasks/conduit-horizon

# Bidirectional verification (Docker, zero API keys)
env -u OPENAI_API_KEY -u ANTHROPIC_API_KEY harbor run -p harbor/tasks/conduit-live -a oracle --env docker      # reward = 1.0000
env -u OPENAI_API_KEY -u ANTHROPIC_API_KEY harbor run -p harbor/tasks/conduit-live -a nop --env docker         # reward = 0.0000
env -u OPENAI_API_KEY -u ANTHROPIC_API_KEY harbor run -p harbor/tasks/conduit-cost-bid -a oracle --env docker  # reward = 1.0000
env -u OPENAI_API_KEY -u ANTHROPIC_API_KEY harbor run -p harbor/tasks/conduit-cost-bid -a nop --env docker     # reward = 0.0000
env -u OPENAI_API_KEY -u ANTHROPIC_API_KEY harbor run -p harbor/tasks/conduit-horizon -a oracle --env docker   # reward = 1.0000
env -u OPENAI_API_KEY -u ANTHROPIC_API_KEY harbor run -p harbor/tasks/conduit-horizon -a nop --env docker      # reward = 0.0000
```

### Subscription-Token-Only Live Runs (R4)

All CONDUIT Harbor configs (`harbor/configs/conduit-*.json`) enforce subscription-only authentication and strip `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` inside `harbor/harness/mcp_only.py`:

- **Codex (`conduit-codex-docker.json`, `conduit-codex-modal.json`):** Sets `"CODEX_FORCE_AUTH_JSON": "true"` (resolves `~/.codex/auth.json` with `auth_mode = "chatgpt"`).
- **Claude Code (`conduit-claude-code-docker.json`, `conduit-claude-code-modal.json`):** Sets `"CLAUDE_FORCE_OAUTH": "true"` and `"CLAUDE_CODE_OAUTH_TOKEN": "${CLAUDE_CODE_OAUTH_TOKEN}"`.

```bash
# Strict MCP-only Codex / Claude Code using subscription auth (Docker & Modal)
harbor run -c harbor/configs/conduit-codex-docker.json
harbor run -c harbor/configs/conduit-claude-code-docker.json
MODAL_IMAGE_BUILDER_VERSION=2025.06 harbor run -c harbor/configs/conduit-codex-modal.json
MODAL_IMAGE_BUILDER_VERSION=2025.06 harbor run -c harbor/configs/conduit-claude-code-modal.json
```

See [docs/conduit-findings.md](../docs/conduit-findings.md) for the full 520-episode held-out publication report across Layers 1, 2, 3A, and 3B, and load replays into `packages/conduit-viewer` (`:5190`).
