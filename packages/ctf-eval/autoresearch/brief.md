# Banner Run v2 — Researcher Brief

## Goal
Improve `team/controller.js` and `configs/train.json` to maximize your paired-seat score (`0–100`) and Bradley-Terry Elo across all three map families (`twin_bridges`, `high_ridge`, `split_islands`).

## Controller API (`team/controller.js`)
Define `function decideTeam(obs, mem)` (no imports/exports, no `Math.random`, no `Date`, and always wrap `for`/`while`/`do` loop bodies in `{ ... }`):
- **Input `obs` (`TeamObservation`)**:
  - `obs.tick`, `obs.beat`, `obs.period` (`1 | 2`), `obs.halfTicks` (`1200`), `obs.limit` (`2400`), `obs.timeLeft`, `obs.halfTimeLeft`
  - `obs.team` (`0 | 1`), `obs.side` (`0 | 1`, flips at halftime!), `obs.score` (`[ember, tide]`)
  - `obs.home` (`[x, z]`), `obs.enemyHome` (`[x, z]`)
  - `obs.seats`: array of 6 `SeatObservation` objects (`seat.id`, `seat.self`, `seat.tiles`, `seat.players`, `seat.flags`, `seat.beacons`, `seat.smokes`, `seat.options`)
  - `obs.visibleTiles`, `obs.visiblePlayers`, `obs.visibleFlags`, `obs.visibleBeacons`, `obs.visibleSmokes`, `obs.inbox`, `obs.memory`
- **Output**: `{ seats: [ { command, message? }, ... ], memory?: <JSON <= 2048 chars> }`
  - Every `command` MUST be selected from that seat's `seat.options` list (any invalid command degrades to `wait` and counts as a fault).
- **Op Budget**: `50_000` instrumented loop/function ops per beat (`DEFAULT_MAX_OPS_PER_BEAT = 50_000`).

## Kit Configuration (`configs/train.json`)
Set `"kits"` to an array of exactly 6 kit IDs from `"runner"`, `"engineer"`, `"interceptor"`, plus any custom strategy parameters your controller reads or encodes.

## Starter Controller Known Weaknesses
The starter in `team/controller.js` (~45 LOC) is intentionally minimal and suffers from:
1. **No chasm / bridge navigation**: Greedily minimizes Manhattan distance to `enemyHome` / `home`, causing seats to stall at the central chasm (`x = 22..25`) or height-2 dirt walls.
2. **Zero gadget or engineering usage**: Never places planks to repair 1-plank shortcut gaps, never plants vision beacons, never drops smoke screens (which block all tags and bolas), never uses `bola`, and never demos bridges.
3. **Zero relay coordination**: Never executes `throw` (6–7 tile lead passes) or adjacent `pass` handoffs, failing to outrun defenders or leap across the central chasm (note Runner carry speed is 4 vs speed 5, while Engineer/Interceptor carry speed is 3).
4. **No defensive structure or halftime adaptation**: Uses all 6 seats identically without dedicated Interceptors (the only kit that can tag empty-handed intruders, with a 2-beat tag cooldown) or carrier prioritization.

## Practice Panel & Commands
- Public practice anchors: `rush_runners`, `fortress_turtle`, `engineer_bridge`, `relay_pass`.
- Workflow:
  - `ar budget` — check remaining compute budget.
  - `ar check` — free static security screen + 1-match dry-run (must report 0 faults).
  - `ar run <name> --seconds <S>` — evaluate your current editable files against the practice panel and record results.
  - `ar eval <name>` — run public practice evaluation on a completed run.
  - `ar watch <name>` — inspect play-by-play highlights, verb breakdown, and failure diagnostics.
  - `ar submit --note "..."` — register your best working controller.
  - `ar finalize` — close the session for final held-out ladder grading.
