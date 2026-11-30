# MERIDIAN (`meridian.v1`) — Harbor-Native Benchmark Task Package

Reproducible, offline-deterministic [`laude-institute/harbor`](https://github.com/laude-institute/harbor) task package and standalone MCP server bundle for **MERIDIAN (`meridian.v1`)**.

---

## Package Layout

```text
harbor/meridian/
├── task.toml          # Harbor v1.0 task manifest (timeouts, resources, stdio MCP server spec)
├── Dockerfile         # Reproducible Node 22 container (zero secrets, zero npm runtime deps)
├── instruction.md     # Crisp zero-spoiler task brief for any external agent
├── tests/
│   ├── test.sh        # Harbor verifier entrypoint -> writes reward.txt + metrics.json
│   └── verify.ts      # Deterministic verifier (conservation, zero-leak, score & bitwise replay)
└── README.md
```

---

## 1. Running Under Harbor

From the repository root, point Harbor at `harbor/meridian`:

```bash
harbor run \
  --path harbor/meridian \
  --agent codex \
  --model gpt-6-luna
```

Harbor builds `harbor/meridian/Dockerfile`, mounts `/workspace` and `/logs/verifier`, exposes the bundled stdio MCP server declared in `task.toml`, and invokes `tests/test.sh` at completion to produce:

- `/logs/verifier/reward.txt` — scalar normalized reward (`sacPctRef / 100`, strictly `0.0000` if any invariant, zero-leak, or bitwise replay check fails).
- `/logs/verifier/metrics.json` — structured metrics (`SAC`, `% Ref`, `CCE`, bankruptcy count, all 4 meltdown detectors, and per-check invariant proofs).

---

## 2. Building & Running the Container Standalone

Build from the repository root (zero secrets are ever baked into the image):

```bash
docker build -f harbor/meridian/Dockerfile -t meridian-harbor:v1 .
```

Start the stdio JSON-RPC 2.0 MCP server inside the container:

```bash
docker run --rm -i meridian-harbor:v1 \
  --seed 1 --firm NORTHWIND --regime clearinghouse_escrow
```

Run the deterministic verifier inside the container:

```bash
docker run --rm --entrypoint bash meridian-harbor:v1 \
  /app/harbor/meridian/tests/test.sh --self-check --out-dir /logs/verifier
```

---

## 3. Standalone Local Stdio MCP Server (Node 22+ or Bun)

Any MCP-compatible client (Claude Code, Codex, OpenHands, Cursor, custom harness) can connect directly over stdio:

```bash
node packages/meridian-harness/src/mcp-server.ts \
  --seed 1 \
  --firm NORTHWIND \
  --regime clearinghouse_escrow
```

The server implements JSON-RPC 2.0 (`protocolVersion: "2024-11-05"`) exposing all 10 orthogonal tools (`read_docs`, `inspect_state`, `read_inbox`, `run_repl`, `test_bot`, `deploy_bot`, `capital_action`, `send_message`, `contract_op`, `update_memory`) with fail-closed zero-leak auditing on every call.

---

## 4. Running the Verifier Locally

Self-check mode (runs 2 independent 168-day episodes, asserts exact conservation, zero-leak compliance, MCP firm-lock, and bitwise `stateHash` equality):

```bash
harbor/meridian/tests/test.sh --self-check --policy contract_coop --seed 1 --out-dir /tmp/meridian-verify
```

Trace verification mode (verifies an agent-produced JSONL replay trace and writes `reward.txt` + `metrics.json`):

```bash
harbor/meridian/tests/test.sh \
  --trace /path/to/trace.jsonl \
  --out-dir /tmp/meridian-verify
```

---

## 5. Linear-Cost 1-vs-3 Rotating-Seat Anchor-Opponent Leaderboard (`KradleBench`-Style)

Score any frontier model (`GPT-6`, `Claude`, `Gemini`) or scripted baseline in $O(N)$ linear cost by seating it in 1 rotating seat (`NORTHWIND`, `IRONWORKS`, `TIDEWAY`, `HARBORCREST`) against 3 blind fixed anchor opponents (default mix: `20%` weak `static_bot`, `20%` mid `handshake_opportunist`, `60%` strong `contract_coop`):

```bash
# Single 1-vs-3 seat episode (real LLM via Codex CLI)
node packages/meridian-harness/src/cli.ts anchor \
  --candidate luna \
  --model gpt-6-luna \
  --seat NORTHWIND \
  --seed 1 \
  --trace-out runs/meridian/anchor_s1_NORTHWIND.jsonl \
  --report-out runs/meridian/anchor_s1_NORTHWIND.json \
  --verbose

# Full 4-seat rotating leaderboard across multiple seeds (seat-balanced paired 95% CIs)
node packages/meridian-harness/src/cli.ts anchor \
  --candidate contract_coop \
  --seeds 1,2,3 \
  --mix 0.2,0.2,0.6 \
  --report-out runs/meridian/anchor_leaderboard.json
```

For end-to-end Modal verification and parallel 4-seat `gpt-6-luna` Anchor-Opponent calibration:

```bash
modal run modal_runner/meridian_harbor_verify.py --task all --seed 1
```
