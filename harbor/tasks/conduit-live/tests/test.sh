#!/bin/bash
set -eu
exec node /tests/verify.ts --submission /episode/workspace/submission.json --output /logs/verifier
