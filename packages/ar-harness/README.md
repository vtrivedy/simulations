# `ar-harness`

Reusable, zero-external-dependency Python 3.12 simulation and autoresearch harness core.

## Modules

- `ar_harness.budget` — Frozen list pricing (`PRICE`), dual modes (`seconds` serial vs `usd` parallel), worker shape weighting, and wall-clock limit derivation (`wall_seconds_for`).
- `ar_harness.ledger` — Thread-safe SQLite (`BEGIN IMMEDIATE`, WAL mode) three-clock compute ledger with immutable `budget_mode`, upfront full-grant reservation, `spent` vs `held` vs `allocatable` + plain-English `reading`, provider-authoritative settlement, 0-cost `abandon_unstarted`, quote-breach circuit breaker, and anti-backdating milestone capture on `record_submission`.
- `ar_harness.policy` — `source_identity` vs `code_identity` (`.py`/`.ts`/`.js`), `0o400` release bindings (`bind_release` / `verify_release`), and non-reusable `0o400` run bindings (`bind_run`).
- `ar_harness.workspace` — Canonical workspace staging (`instructions.md`, `game_rules/`, `engine/`, `team/`, `configs/`, `NOTES.md`), strict `safe_relpath`, syntax/JSON validation (`validate_payload`), and verified host sync (`sync_to_host`).
- `ar_harness.handoff` — Atomic `MANIFEST.json`-last off-clock artifact handoff (`HandoffVolume`, `FolderVolume`) plus WAL-safe mirroring (`mirror_wal_safe`) and stale sidecar pruning (`prune_stale_sidecars`).
- `ar_harness.pause` — Non-finalizing pause/resume protocol with UUID-deduplicated `pause.request`, content-addressed `pauses/NNN/seed.json`, and stale-request absorption on resume.
- `ar_harness.broker` — Single-authority Host Broker (`Broker`), `Backend` ABC, and offline `FakeBackend` with deadline enforcement, early-finalize refusal (`FINALIZE_FLOOR = 0.10`, `WALL_MARGIN_SECONDS = 600.0`), Harbor `resumable()`, `automatic_answer()`, and `error` vs `job_error` separation.
- `ar_harness.transport` & `ar_harness.box.ar` — Pull-based filesystem mailbox (`LocalBox`, `serve_once`) and stdlib-only box CLI (`WAIT_SECONDS = 300.0`, clean `KeyboardInterrupt` exit 130, `AR_WORKSPACE` snapshot override).
- `ar_harness.tournament` — Post-freeze disjoint 64-bit private seed banks (`generate_private_bank`), 2-stage sparse Bradley-Terry Elo (`fit_bradley_terry`, `plan_stage_a`, `plan_stage_b`), paired cluster bootstrap CIs (`cluster_bootstrap_ci`), and hierarchical variance decomposition (`hierarchical_analyze`) retaining forfeits at 0 points.
- `ar_harness.rulebook_check` — Zero-import offline validator for `game_rules/**/*.md` and `benchmark.json`.

## CLI

```bash
PYTHONPATH=packages/ar-harness python3 -m ar_harness demo
PYTHONPATH=packages/ar-harness python3 -m ar_harness check-rulebook path/to/game_rules --benchmark path/to/benchmark.json
PYTHONPATH=packages/ar-harness python3 -m ar_harness verify-release path/to/release
PYTHONPATH=packages/ar-harness python3 -m ar_harness status path/to/session
PYTHONPATH=packages/ar-harness python3 -m ar_harness tournament results.json --anchor starter
```

## Testing

```bash
PYTHONPATH=packages/ar-harness python3 -m unittest discover -s packages/ar-harness/tests -v
```
