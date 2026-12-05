# Banner Run v2 — Mode A Autoresearch Contract

## Normative Specification

1. **Task Objective**: Produce a deterministic JavaScript 6-seat team controller (`team/controller.js`) and kit/parameter configuration (`configs/train.json`) that maximizes paired-seat match win rate and Bradley-Terry Elo in Banner Run v2 across all three symmetric map families (`twin_bridges`, `high_ridge`, `split_islands`).
2. **Editable Surface**: Researchers may modify ONLY `team/controller.js`, `configs/train.json`, and `configs/smoke.json`. Read-only workspace files (`instructions.md`, `game_rules/**`, `engine/**`) are SHA-256 verified by the host broker on every sync.
3. **Sandbox & Determinism Invariants**:
   - Every submitted controller MUST pass the 5-layer defense-in-depth sandbox (`screenBotCode`, loop/recursion instrumentation with `50_000` ops/beat cap, isolated `node:vm` realm with no `Math.random`, no `Date`, no host globals, and legal-option validation).
   - Braceless `for`/`while`/`do` loops are rejected by loop-guard instrumentation.
   - Any fault or illegal command degrades that seat to `wait` and increments fault telemetry; `ar check` requires 0 faults and 0 illegal commands.
4. **Fog-of-War & Symmetry Guarantee**:
   - Every beat observation (`TeamObservation`) is strictly zero-leak: it contains only tiles, players, flags, beacons, and smoke clouds visible to the 6 seats of that team or its active beacons.
   - Every match plays two halves (60 beats per half, 120 beats total) with an automatic halftime side swap, and all official evaluations pair every seed with swapped team assignments (`Ember` vs `Tide` and `Tide` vs `Ember`).
5. **Budget Accounting & Handoff**:
   - Compute is accounted via `ComputeLedger` (`allocated_worker_wall_time`) with upfront reservation and provider-authoritative settlement.
   - `ar check` is free ($0 / 0s). `ar run` and `ar eval` execute paired practice matches against the public practice panel (`rush_runners`, `fortress_turtle`, `engineer_bridge`, `relay_pass`) and atomically publish verified metrics and highlights to `FolderVolume` (`MANIFEST.json` last).
6. **Post-Freeze Evaluation**:
   - After session finalization (`ar finalize`), final grading generates a fresh cryptographically random 64-bit seed bank disjoint from all practice/training seeds, runs paired matches against the full 6-rung calibrated ladder, and computes Bradley-Terry Elo (anchored at `fortress_turtle = 0.0`) plus cluster-bootstrapped 95% confidence intervals (clustering by map/seed unit).

## What This Contract Does Not Claim

- **No claim of human-level esports optimality**: The 6-rung scripted ladder is a calibrated reference ladder, not an upper bound on Banner Run v2 strategy.
- **No claim of transfer to continuous-time physics or 3D rendering**: Banner Run v2 is a discrete 48x24 grid simulation with 20 sub-ticks per beat.
- **No claim of resistance against host-level compromise outside the broker boundary**: The sandbox isolates untrusted JS controllers during match execution; container/VM isolation of the researcher shell is enforced by the outer execution environment (`ar_harness` / Harbor).
- **No claim of non-deterministic / stochastic policy support**: `Math.random` and wall-clock `Date` are disabled by design; randomized tactics must use deterministic hashing of `(obs.beat, seat.id, ...)`.
