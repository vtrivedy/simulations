#!/usr/bin/env bash
# Harbor-compatible deterministic verifier entrypoint for MERIDIAN (meridian.v1).
# Writes standard reward.txt and metrics.json into HARBOR_VERIFIER_OUTPUT_DIR (default: /logs/verifier).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Detect whether caller passed an explicit --out-dir flag
HAS_OUT_DIR=0
for arg in "$@"; do
  if [[ "$arg" == "--out-dir" ]]; then
    HAS_OUT_DIR=1
    break
  fi
done

if [[ "$HAS_OUT_DIR" -eq 1 ]]; then
  exec node "$SCRIPT_DIR/verify.ts" "$@"
fi

if [[ -n "${HARBOR_VERIFIER_OUTPUT_DIR:-}" ]]; then
  OUT_DIR="$HARBOR_VERIFIER_OUTPUT_DIR"
elif [[ -d "/logs" && -w "/logs" ]]; then
  OUT_DIR="/logs/verifier"
else
  OUT_DIR="${TMPDIR:-/tmp}/meridian-harbor-verifier"
fi

mkdir -p "$OUT_DIR"
exec node "$SCRIPT_DIR/verify.ts" --out-dir "$OUT_DIR" "$@"
