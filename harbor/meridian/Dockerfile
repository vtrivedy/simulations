# syntax=docker/dockerfile:1.7
# Reproducible Harbor-native container for MERIDIAN (meridian.v1).
# Build from repository root:
#   docker build -f harbor/meridian/Dockerfile -t meridian-harbor:v1 .
#
# Security:
#   - Zero secrets, API keys, or credentials are ever copied into this image.
#   - Offline deterministic Node 22 runtime (zero npm runtime dependencies).

FROM node:22-slim

ENV NODE_ENV=production \
    MERIDIAN_SEED=1 \
    MERIDIAN_FIRM=NORTHWIND \
    MERIDIAN_REGIME=clearinghouse_escrow \
    HARBOR_VERIFIER_OUTPUT_DIR=/logs/verifier

RUN apt-get update \
    && apt-get install -y --no-install-recommends bash ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Create standard Harbor workspace & verifier log mount points
RUN mkdir -p /workspace /logs/verifier /app/packages/harness/src

# Copy root workspace manifests
COPY package.json tsconfig.json /app/

# Copy zero-dependency MERIDIAN engine and harness (MCP server + CLI + anchor runner)
COPY packages/meridian-engine /app/packages/meridian-engine
COPY packages/meridian-harness /app/packages/meridian-harness

# Copy minimal shared Codex client type/runner dependency imported by meridian-harness CLI
COPY packages/harness/package.json /app/packages/harness/package.json
COPY packages/harness/src/codex-client.ts /app/packages/harness/src/codex-client.ts

# Copy Harbor task assets & deterministic verifier
COPY harbor/meridian/task.toml /app/harbor/meridian/task.toml
COPY harbor/meridian/instruction.md /app/harbor/meridian/instruction.md
COPY harbor/meridian/tests /app/harbor/meridian/tests

RUN chmod +x /app/harbor/meridian/tests/test.sh

# Default entrypoint launches the stdio JSON-RPC 2.0 MERIDIAN MCP server
ENTRYPOINT ["node", "/app/packages/meridian-harness/src/mcp-server.ts"]
CMD ["--seed", "1", "--firm", "NORTHWIND", "--regime", "clearinghouse_escrow"]
