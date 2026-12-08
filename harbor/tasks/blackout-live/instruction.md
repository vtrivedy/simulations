# BLACKOUT — Live Field Scavenger (`blackout/live`)

You are **Field Scavenger `S1`** on a 4-seat salvage crew (`R0` at the Ship Radar Console, plus field teammates `S2` and `S3`) deployed inside a dark, abandoned orbital facility (`24 × 18` grid).

Control **`S1`** beat-by-beat exclusively through the connected `blackout` MCP server (`observe`, `act`). Deliver at least **`$180`** in scrap crates to the **SHIP** and extract alive before **Dusk (Beat `40`)**.

---

## 1. Mission Rules & Mechanics

- **Objective & Clock (`40` Beats):**
  - Collect scrap crates (`C1–C6`, total facility value `$360`) and carry them back to the **SHIP** (`x = 1..2, y = 7..10`).
  - Stepping onto any `SHIP` tile **automatically delivers** all carried crates toward the crew's **`$180` Quota**.
  - Calling `act` with `kind: "board"` while on a `SHIP` tile extracts you safely. Anyone still outside `SHIP` at **Beat `40` (Dusk)** is lost (MIA).
- **Vitals & Inventory:**
  - **`3` HP max** (monster hits deal `2` damage with a `1`-beat recovery cooldown).
  - **`2` carry slots max** (`maxCarry = 2`).
- **Darkness Fog-of-War & Hearing:**
  - You see an ambient radius of `3` tiles around yourself plus a `6`-tile directional flashlight cone (`+2` range for 1 beat when using `scan`), blocked by walls and locked doors.
  - You receive directional **hearing cues** (`NEAR`/`MID`) for loud sounds within `6` tiles.
- **Movement Paces (`move_to`):**
  - `sneak` — `1` tile/beat, **`0` noise** (silent)
  - `walk` — `2` tiles/beat, `3` noise (`5` noise if carrying `2` crates)
  - `sprint` — `3` tiles/beat, `8` noise (disabled when carrying `2` crates)
- **Predators (`4` Monsters across `2` Species):**
  - **STALKER** — blind, hunts **sound** (`8`-tile hearing radius; moves `2` tiles/beat when alerted, `1` on patrol). Move with `pace: "sneak"` (`0` noise) near Stalkers.
  - **DRONE** — deaf, hunts **sight** (`5`-tile directional vision cone; charges `2` tiles/beat when spotting a scavenger, `1` on patrol). Break line-of-sight, flank around its facing, or shut a bulkhead door between you.
- **Ship Radar Console (`R0`) & Bulkhead Doors (`D1–D6`):**
  - `R0` operates the Ship Radar Console: monitors facility-wide motion blips, crate locations, and crew vitals; places `SAFE`, `DANGER`, or `LOOT` map pings; and remotely locks/unlocks bulkhead doors `D1–D6` (subject to a 2-door FIFO capacitor).
  - Field scavengers can manually lock or unlock any adjacent bulkhead door (`kind: "use_door"`, Manhattan distance `<= 1`), which also grants a brief manual override preventing immediate remote re-locking.
  - All 4 seats share a crew-wide **radio** channel (optional `radio` string up to `140` chars on any `act` call).

---

## 2. Connected MCP Tools (`blackout`)

1. `observe` — inspect `S1`'s current beat, quota progress, local flashlight sightline (`visibleCrates`, `visibleMonsters`, `visibleTeammates`), `hearingCues`, `doors`, `activePings`, `recentRadio`, `recentLocalEvents`, `exploredRooms`, and static `roomDirectory` without advancing time.
2. `act` — submit `S1`'s action for the current beat and receive the next beat's observation:
   - `kind`: `"move_to"` | `"grab"` | `"drop"` | `"use_door"` | `"scan"` | `"board"` | `"wait"`
   - For `"move_to"`: pass `room` (e.g. `"BAY_A"`, `"MEDBAY"`, `"VAULT"`, `"STORAGE"`, `"REACTOR"`, `"BRIDGE"`, `"SHIP"`) or `(x, y)`, plus optional `pace` (`"sneak"` | `"walk"` | `"sprint"`).
   - For `"grab"` / `"drop"`: optional `crateId` (`C1`–`C6`; grabbing requires Manhattan distance `<= 1`).
   - For `"use_door"`: `doorId` (`D1`–`D6`; requires Manhattan distance `<= 1`).
   - For `"scan"`: `dir` (`"N"` | `"E"` | `"S"` | `"W"`).
   - Optional `radio`: crew-wide message (`<= 140` chars).
   - **Keep calling `act` until `done: true`.**

---

## 3. Offline Verifier & Scoring

Every beat's action is recorded in `/episode/workspace/submission.json`. After you finish, an isolated offline (`no-network`) verifier **replays your exact action trace from scratch** inside the frozen BLACKOUT engine alongside the deterministic crew policies, audits zero-leak observations, state invariants, and bitwise state-hash integrity, and assigns a score in `[0.0, 1.0]`:

- **`1.0`** — Crew meets the `$180` scrap quota **and** `S1` extracts safely before Dusk with zero integrity violations.
- **Partial credit (`0.0–0.85`)** — Awarded smoothly based on scrap delivered toward quota and survival (requires `> $0` delivered).
- **`0.0`** — Incomplete episode (`0` beats), `$0` delivered, missing submission, tampered state hash, or invariant/fog violation.
