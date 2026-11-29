# WATERSHED — Canonical Simulation Specification (`watershed.v1`)

> **A vast, partially observable frontier-expedition, compounding world-building, radio-mesh cartography, and physically coupled multi-agent teamwork benchmark** (*Mini Motorways × Into the Breach × Dorfromantik × Firewatch*) designed to rigorously measure **frontier AI coordination, spatial reasoning, emergent role specialization, infrastructure investment, radio-network engineering, synchronized physical teamwork, and dynamic hazard adaptation** under frozen decision windows.

---

## 1. Overview & Hard Design Invariants

**WATERSHED** drops **5 symmetric peer Rangers** (*Alder, Birch, Cedar, Delta, Ember* — zero hardcoded leader, zero locked roles) into a procedurally generated, **`48×48` (`2,304`-tile) uncharted alpine river valley** shrouded in true **Fog of War** over **`20` frozen decision rounds × `10` ticks/round (`200` ticks total)**.

The team shares one crystal-clear, uncapped frontier goal: **chart the vast valley, build permanent compounding infrastructure (Trails, River Bridges, Ridge Radio Relays, and Field Depots), and bring `12` dormant Valley & Summit Beacons ONLINE inside a live Base-rooted Radio Mesh** while **2 forecasted Meltwater Surges** submerge the outer river basins and **3 telegraphed Rolling Storm Squalls** jam single-point relays and threaten unbraced bridges with washout.

### Why WATERSHED Is Frontier-Grade
- **Genuinely Vast & Explorable (`48×48`)**: True tile-level Fog of War + range-limited radio comms mean cartography, off-grid scouting, and deliberate radio-mesh expansion are core strategic problems.
- **Physically Coupled Teamwork (Solo & Clone-Blob Mathematically Capped)**: `10` of `12` Beacons and all `width=2` Main River Crossings strictly require **`2` co-located agents**; `Base → Trail → Bridge → Field Depot` supply chains save `>50%` of team ticks; and **opposite-wing Surge #1 deadlines (`>= 28` tiles apart)** mathematically crush uncoordinated 5-agent blobs.
- **Long-Horizon Compounding World-Building**: Every Trail (`2×`–`4×` speed), Bridge, Ridge Relay, and Field Depot built in Rounds `1–8` permanently reshapes the valley's travel and comms topology through Round `20`.
- **Clean Orthogonality**: **6** terrain types, **1** material (`Supply`), **4** buildable structures, **7** verbs, **2** surge waves, **2** storm effects — deep emergent composition with zero spreadsheet bloat.
- **3-Second Visual Legibility by Construction**: Every rule maps directly to physical geometry, silhouette, and motion in the companion visual spec ([watershed-visual-design.md](./watershed-visual-design.md)).

### Hard Engine Invariants (Asserted Every Tick)
1. **Bitwise Determinism & Zero Runtime Dependencies**: Given `(WatershedConfig, seed)` and identical per-round agent JSON plans, `WatershedEngine` produces bitwise-identical `WorldState`, `TraceRecord`, and `RunMetrics` across Node 22+ and browser bundles. Zero external npm runtime dependencies in `packages/watershed-engine/src/`.
2. **Exact Integer Supply Conservation Law**: Every modular engineering kit (`Supply`) is accounted for with **`0` integer error** on every tick `t ∈ [0, 200]`:
   ```
   10 (starting kits: 5 rangers × 2)
   + netBaseIssued (totalTakenFromBase - totalReturnedToBase)
   + 12 (initial cache kits: 3 caches × 4)
   ===
   Σ(ranger.supply)
   + Σ(depot.supply)
   + Σ(cache.remaining)
   + totalConsumedByBuilds
   ```
3. **Physical & Capacity Bounds**:
   - Ranger coordinates strictly inside `[0, 47] × [0, 47]` on passable tiles (`terrain !== 'water' && terrain !== 'cliff'`, unless the tile carries a completed `bridge`).
   - `ranger.supply ∈ {0, 1, 2}` (`CARRY_CAP = 2`).
   - `depot.supply ∈ {0, 1, 2, 3, 4, 5, 6}` (`DEPOT_CAP = 6`).
   - `cache.remaining ∈ {0, 1, 2, 3, 4}`.
   - `sync_hold` active slots `<= requiredAgents ∈ {1, 2}` (agents `3..5` contribute strictly `0` work).
4. **Strict Zero-Leak Observability**: Verified programmatically every round by `assertZeroLeakObservation(obs, trueState, agentId)`:
   - An agent's observation NEVER contains tiles outside that agent's own `knownMap` (discovered personally or merged via Tick-10 connected-component cartography sync).
   - Auto-pathfinding A* executes **strictly on the agent's own `knownMap`** (optimistic unseen tile cost = `2 MP`), NEVER peeking at hidden water, cliffs, or undiscovered bridges/beacons.
   - R1 Surge Forecasts expose macro sector bands only (zero hidden beacon coordinates); Storm telegraphs highlight ONLY structures already in the agent's `knownMap`.
5. **Graceful Non-Throwing Action Fallback**: Invalid, out-of-range, or syntactically malformed LLM plan steps NEVER throw or crash the simulation. Invalid steps increment `invalidActionCount`, record an explicit machine-and-human-readable rejection reason in `agent.lastRoundLog`, and fall through cleanly to `step2` (if valid) or idle safely.

---

## 2. Procedural `48×48` Frontier Map & Structural Invariants

### 2.1 Terrain & Elevation Layers (Strictly 6 Terrain Types)

| Terrain ID | Elev | Base `move` Cost | `trail` Build Cost | Vision Radius (while standing) | Build Rules & Dynamic Behavior |
|---|---:|---:|---:|---:|---|
| `water` | `0` | Impassable* | N/A | N/A | Impassable unless a completed `bridge` exists on a marked Crossing `X#` (`1 MP` once bridged). |
| `floodplain` | `1` | `4 MP` (`0.5 tile/tick`) | Forbidden | `5` | Passable early; carries `basinWave ∈ {1, 2}`. Permanently converts to `water` when its Surge hits! `relay`/`depot` forbidden. |
| `meadow` | `2` | `2 MP` (`1 tile/tick`) | `4 MP` (`2t/tile`) | `5` | Dry valley floor. `trail`, `relay`, `depot` allowed. |
| `woods` | `2` | `4 MP` (`0.5 tile/tick`) | `6 MP` (`3t/tile`) | `5` | Dense alpine pine. Clearing via `trail` yields **`0 Supply`** (pure permanent mobility highway). `relay`, `depot` allowed. |
| `ridge` | `3` | `4 MP` (`0.5 tile/tick`) | Forbidden | **`8`** | Flood-immune highland spine. **`+3` Vision (`8`)** and **Ridge Relay Boost (`R = 12` vs `8`)**! `relay`, `depot` allowed. |
| `cliff` | `4` | Impassable | N/A | N/A | Impassable granite canyon walls creating real mountain passes & wing separation. |

*\*Note on Trail & Bridge traversal: Any tile with a completed `trail` overlay (on `meadow` or `woods`) or completed `bridge` (on `water`) costs strictly **`1 MP`** (`2 tiles/tick` = `20 tiles/round`) for all movement verbs (`move`, `explore`, `trail`, approach legs of `build`/`calibrate`/`supply`/`repair`).*

### 2.2 Macro Geography & Named `6×6` Sector Atlas (`A1`–`F6`)
The `48×48` grid is partitioned into a `6×6` Sector Atlas (`columns A–F`, `rows 1–6`, each `8×8` tiles, used strictly inside LLM prompts and logs — never drawn as a grid overlay on canvas):
- **Base Camp (`BASE`)**: Fixed dry `meadow` plateau at `(24, 42)` (Sector `D6`), surrounded by a guaranteed dry `3×3` apron. Initial Fog of War starts revealed ONLY within radius `8` of `BASE` (`~10%` of the valley).
- **Main Glacial River + Twin Forks**: Flows south from the North Crest (`y ≈ 8..16`) and forks into a **West Fork** and **East Fork** carving across the valley (`y ≈ 16..34`), separating:
  1. **South Foothills** (Base Camp + Tier-1 Beacons `B1, B2`),
  2. **Lower West Basin (`A4–B5`) & Lower East Basin (`E4–F5`)** (opposite flood-threatened lowland wings),
  3. **Mid-Valley & Upper Basins (`B2–C3` West, `D2–E3` East)** behind river crossings & cliff spurs,
  4. **North High Plateau (`A1–F2`)** behind both river forks and cliff canyon passes.
- **Named Landmarks (`5–6` per seed)**: Deterministic evocative names (*Pine Ford, Redstone Ridge, Mist Gorge, Sunken Meadow, Cedar Pass, Glacier Crest*) anchored to major map features for plain-English captions and subtle fading map watermarks.

### 2.3 Fixed Entity Roster (Per Procedural Seed)

| Entity Class | Count | IDs | Placement & Gameplay Purpose |
|---|---:|---|---|
| **Base Camp** | `1` | `BASE` | `(24, 42)`. Root of Radio Mesh (`R_base = 10`), infinite `Supply`, Ranger spawn. |
| **River Crossings** | `8` | `X1`–`X8` | `4` narrow Fords (`width = 1`, `1` agent + `2` Sup, `3t`) + `4` Main Crossings (`width = 2`, **`2` agents** + `3` Sup, `4t`). Explicit `waterTiles: Coord[]` and `abutments: [Coord, Coord]` (dry bank stance tiles on opposite banks). |
| **Ridge Overlooks** | `10` | `V1`–`V10` | Named `ridge` crest tiles (`Elev 3`). Building a Relay on any `V#` (or any `ridge` tile) grants `R_ridge = 12` and persistent vision `5`. Eliminates LLM coord guesswork. |
| **Frontier Supply Caches** | `3` | `C1`–`C3` | Hidden under Fog of War in West (`C1`), Central (`C2`), and East (`C3`) mid-valley sectors. Each holds **`4` finite Supply kits** (`12` total). |
| **Tier-1 Foothill Beacons** | `2` | `B1`–`B2` | Dry foothills (`dist 8–12` from `BASE`), SW & SE. `1` agent + `1` Sup, `3t`. Smooth solo floor (`~9–12%` ORS). |
| **Tier-2 Lower Basin Beacons** | `2` | `B3`–`B4` | `floodplain` (`basinWave = 1`, **Surge #1 at end of R8**). Far West (`B3`) & far East (`B4`), `dist(B3, B4) >= 28`! **`2` agents** + `1` Sup, `4t`. |
| **Tier-2 Upper Basin Beacons** | `2` | `B5`–`B6` | `floodplain` (`basinWave = 2`, **Surge #2 at end of R14**). Upper West (`B5`) & Upper East (`B6`). **`2` agents** + `1` Sup, `4t`. |
| **Tier-2 Dry Mid-Valley Beacons** | `3` | `B7`–`B9` | Dry `meadow`/`ridge` across mid-valley rivers/canyons. **`2` agents** + `1` Sup, `4t`. |
| **Tier-3 Summit Beacons** | `3` | `S1`–`S3` | Deep North High Plateau (`NW Peak`, `North Crest`, `NE Peak`, `dist >= 32` from `BASE`). **`2` agents** + **`2` Sup**, `4t`. |

### 2.4 Programmatic Mapgen Verifier Invariants (100% Seed-Safe)
Every generated seed MUST pass `verifyMapInvariants(map)` (if any check fails, deterministic retry with `subSeed + 1` until valid; constructive carving targets `>98%` first-pass validity):
1. Strictly 6 terrain types; `BASE` at `(24, 42)` has a clear `3×3` `meadow` apron.
2. `B1, B2` have `8 <= euclid(BASE, B) <= 12`, reachable from `BASE` without bridges.
3. **Anti-Blob Surge-1 Fairness**:
   - `14 <= euclid(BASE, B3) <= 22` and `14 <= euclid(BASE, B4) <= 22`,
   - `euclid(B3, B4) >= 28`,
   - Both `B3` and `B4` are reachable from `BASE` via dry land or at most a **`width = 1` Ford** (NEVER gated behind a `width = 2` Main Crossing!).
4. **Mandatory Bridge Topology**: Removing all `8` Crossings (`X1–X8`) disconnects `S1, S2, S3` (and at least `4` Tier-2 Beacons) from `BASE` — proving bridges are structurally mandatory! With all `8` Crossings bridged, all `12` Beacons, `10` Overlooks, and `3` Caches are reachable from `BASE` on passable land (both before and after Surge #1 & #2 for dry targets).
5. **Crossing Integrity**: Every Crossing `X#` has `waterTiles.length === width ∈ {1, 2}` all on `water`, flanked by two distinct dry passable `abutments: [Coord, Coord]` (`meadow`/`woods`/`ridge`) on opposite banks (Manhattan-adjacent to the crossing endpoints).
6. **Verified Radio-Mesh Solvability**: BFS over `{BASE} ∪ {V1..V10}` using link law `euclid(u, v) <= max(R_u, R_v)` (`R_base = 10`, `R_ridge = 12`) MUST form a single connected component AND every one of the `12` Beacons MUST lie within `<= R_u` of at least one node in `{BASE} ∪ {V1..V10}`.
7. **Summit Separation**: `euclid(BASE, S_i) >= 32` for `i ∈ {1, 2, 3}`, and pairwise `euclid(S_i, S_j) >= 14`.
8. **Deterministic Storm Intersection**: Storm #2 (`R12`) and Storm #3 (`R17`) corridors are verified at mapgen to intersect at least `2` Crossings and `2` Overlooks each (strictly seed-deterministic, zero reaction to agent play).

---

## 3. Peer Rangers, Time Scale, Integer MP Physics & 2-Step Plan Queue

### 3.1 Team & Time Scale
- **5 Peer Rangers**: `alder`, `birch`, `cedar`, `delta`, `ember` — 100% identical capabilities, `CARRY_CAP = 2`.
- **Tick-0 Starting State**: All 5 Rangers spawn at `BASE (24, 42)` carrying **`2` Supply kits each** (`10` kits total on the team at `T=0`, eliminating Round 1 boilerplate pickup turns).
- **Episode Horizon**: **`20` Frozen Decision Rounds × `10` Ticks/Round = `200` Ticks** (`R1 = T1..T10`, ..., `R20 = T191..T200`).
- **Tile Sharing**: Walking Rangers share passable tiles freely (zero artificial corridor gridlock); only active `sync_holds` enforce strict work-slot caps (`1` or `2` pads).

### 3.2 Clean Integer Movement Points (`MP`)
Every tick, each active (non-staggered) Ranger receives **`2 MP`** (`20 MP` per 10-tick round).
- **Tile Entry Costs** (4-directional orthogonal movement N/E/S/W):
  - Moving onto a `trail` or completed `bridge` tile: **`1 MP`** (`2 tiles/tick` = `20 tiles/round`)
  - Moving onto bare `meadow`: **`2 MP`** (`1 tile/tick` = `10 tiles/round`)
  - Moving onto bare `woods`, `floodplain`, or `ridge`: **`4 MP`** (`0.5 tile/tick` = `5 tiles/round`)
  - Paving via `trail` verb onto bare `meadow`: **`4 MP`** (`2t/tile` = `5 tiles/round`, permanently converts tile to `trail`)
  - Paving via `trail` verb onto bare `woods`: **`6 MP`** (`3t/tile` = `3.33 tiles/round`, permanently converts tile to `trail`, yields `0 Supply`)
  - *(While executing `trail(target)`, stepping onto an already-built `trail`/`bridge` costs `1 MP`, and stepping onto `ridge`/`floodplain` moves at standard `4 MP` without paving.)*
- **Exact Tick & MP Boundary Laws**:
  1. Each Ranger tracks an integer `moveProgress` toward the next tile on their path. Each movement tick adds `2 MP` to `moveProgress`; while `moveProgress >= nextTileCost`, the Ranger steps onto `nextTile`, subtracts `nextTileCost`, updates Fog of War, and continues within the same tick if remaining `moveProgress` covers another step (e.g., `2` Trail steps in `1` tick!).
  2. **No Spill Into Stationary Actions**: On the tick a Ranger arrives at the destination of a `build`, `calibrate`, `supply`, or `repair` step, any leftover `moveProgress` is discarded (`moveProgress = 0`); stationary actions always consume whole ticks starting on the *next* tick (or immediately on tick `1` if the Ranger already began the tick at the target!).
  3. **Cross-Round Persistence**: If a Ranger ends Tick 10 mid-step into a `4 MP` or `6 MP` tile (e.g., `moveProgress = 2/4` entering `woods`) and their Round `R+1` `step1` continues moving along the same step target, `moveProgress` persists across the round boundary. If the agent changes target or verb, `moveProgress` resets cleanly to `0`.

### 3.3 2-Step Ordered Plan Queue (Zero Dead-Time)
At the start of each Round `R ∈ [1, 20]`, every Ranger submits:
```json
{
  "plan": [
    { "verb": "supply", "mode": "take", "target": "BASE" },
    { "verb": "build", "kind": "relay", "target": "V2" }
  ],
  "radio": "Grabbing 2 kits -> building Ridge Relay V2 for East Basin link."
}
```
- `plan` contains **1 or 2 ordered steps** (`step1` required, `step2` optional).
- The instant `step1` completes (e.g., on Tick 2) or terminates as `BLOCKED`/`INVALID`, execution transitions to `step2` on the **immediately following tick** (Tick 3).
- `radio` is optional (`string`, truncated cleanly at `160` chars).

### 3.4 Zero-Leak Fog-of-War Pathfinding
Every movement leg (`explore`, `move`, `trail`, and approach legs of `build`/`calibrate`/`supply`/`repair`) computes deterministic A* strictly on the agent's own `knownMap`:
- Known passable tiles use their exact `MP` cost (`trail` verb uses paving `MP` cost on unpaved `meadow`/`woods`).
- **Unseen tiles (`!knownMap[y][x]`)** are treated as optimistic passable terrain with cost **`2 MP`** (encouraging natural exploration without leaking hidden terrain).
- Known `water` (unbridged) and known `cliff` are impassable.
- Tie-breaking is deterministic: `(fScore, hScore, y, x)`.
- Each time a Ranger steps and lifts Fog of War (`radius = 5`, or `8` on `ridge`), if any tile on the cached path is now revealed as impassable (`water`/`cliff`), A* replans immediately on the updated `knownMap`. If no path exists on `knownMap`, the current step finishes immediately with status `BLOCKED` and logs `"Path to <target> blocked by newly revealed terrain"`.

---

## 4. Seven Orthogonal Verbs & Non-Brittle Synchronization

### 4.1 Complete Verb Specification

| # | Verb & Parameters | Valid Targets | Agents | Supply | Duration | Exact Semantics |
|---|---|---|---:|---:|---:|---|
| 1 | `explore(target)` | Sector `A1`–`F6` or `[x,y]` | `1` | `0` | Until arrived/exhausted | Moves along shortest `knownMap` path to nearest unseen tile inside target Sector (or toward `[x,y]`). Once target tile is revealed, picks nearest remaining unseen tile in that sector until sector is `100%` charted or round ends. |
| 2 | `move(target)` | Any known ID (`BASE`, `B#`, `S#`, `X#`, `V#`, `C#`, `D#`, `R#`, agent name) or `[x,y]` | `1` | `0` | Until arrived | Moves along shortest `knownMap` path to target tile (for `X#`, nearest reachable abutment; for agent name, their last-known coordinate). |
| 3 | `trail(target)` | Any known ID or `[x,y]` | `1` | `0` | Until arrived | Walks shortest `knownMap` path to target, permanently paving every bare `meadow` (`4 MP`) and bare `woods` (`6 MP`) tile stepped onto into a `trail` (`1 MP`). |
| 4 | `build(kind, target)` | `relay`: dry tile / `V#` / `"here"` / `[x,y]`<br>`depot`: dry tile / `"here"` / `[x,y]`<br>`bridge`: marked Crossing `X#` | `relay`: `1`<br>`depot`: `1`<br>`bridge (w=1)`: `1`<br>`bridge (w=2)`: **`2`** | `relay`: `1`<br>`depot`: `1`<br>`bridge (w=1)`: `2`<br>`bridge (w=2)`: **`3`** | `relay`: `3t`<br>`depot`: `2t`<br>`bridge (w=1)`: `3t`<br>`bridge (w=2)`: **`4t`** | Moves to valid site (`relay`/`depot` on any dry passable `meadow`/`woods`/`ridge`, preserving any underlying `trail`; `bridge` on either dry `abutment` of `X#`), enters `READY / HOLD`, and constructs once required agents + pooled Supply are present. |
| 5 | `calibrate(target)` | Known Beacon `B1`–`B9`, `S1`–`S3` | `T1`: `1`<br>`T2`: **`2`**<br>`T3`: **`2`** | `T1`: `1`<br>`T2`: `1`<br>`T3`: **`2`** | `T1`: `3t`<br>`T2`: `4t`<br>`T3`: `4t` | Moves to Beacon tile (or orthogonally adjacent dry tile), enters `READY / HOLD` on anchor pad `slot 0 | 1`, and calibrates once required agents + pooled Supply are present. Immediately raises waterproof pylon (`calibrated = true`). |
| 6 | `supply(mode, target, amount?)` | `mode: "take" \| "drop"`<br>`target`: `BASE`, known `Depot D#`, or known `Cache C#` (take only) | `1` | `0` | `1t` | Moves to target (on tile or orthogonally adjacent), then in `1` whole tick takes up to `amount` (default: fill to `CARRY_CAP = 2`) or drops up to `amount` (default: drop all carried, up to `DEPOT_CAP = 6` or unlimited at `BASE`). |
| 7 | `repair(target)` | Known `Relay R#` (jammed) or built `Bridge X#` (unbraced) | `1` | `0` | Relay: `2t`<br>Bridge: `3t` | Moves to Relay tile (or either Bridge abutment) and restores a `jammed` Relay (`jammed = false`), OR permanently reinforces any built Bridge (`braced = true`, immune to all future storm washouts — allowed **proactively** anytime!). |

### 4.2 Non-Brittle Frozen-Turn Synchronization (`READY / HOLD`)
To eliminate frustrating off-by-1 tick lottery failures across 10-tick frozen rounds while still strictly penalizing poor coordination:
1. **Twin Anchor Slots (`slot: 0 | 1`)**: Every `width=2` Crossing `X#` and `T2/T3` Beacon exposes `2` work slots (`slot 0`, `slot 1`). When a Ranger arrives on a valid stance tile (for `X#`: **either** bank abutment — supporting both same-bank and opposite-bank team bridging!; for `B#/S#`: on the Beacon tile or orthogonally adjacent passable tile) with the matching `build(bridge, X#)` or `calibrate(B#)` step, they claim the lowest open slot (`0` then `1`) and enter **`READY / HOLD`**.
2. **Instant Lock-In**: The very tick all `requiredAgents` slots are occupied AND `pooledSupply >= cost`, progress advances by `+1` tick automatically (e.g., Agent A arrives Tick 2 and holds; Agent B arrives Tick 5 -> joint ticks execute on Ticks 6, 7, 8, 9 -> completes Tick 9!).
3. **Pooled Supply & Atomic Deduction**:
   - `pooledSupply = Σ(slotAgents.supply) + Σ(depots within Manhattan distance <= 1 of site)`.
   - Supply is checked before starting and before completion, and **deducted atomically ONLY on the completion tick (`progress === duration`)** — aborted or interrupted partial builds NEVER destroy Supply!
   - **Deterministic Deduction Order**: (a) Adjacent Depots in lexicographic `depot.id` order, then (b) participating slot agents evenly (floor division), with any odd remainder taken from the agent holding higher `supply` (tie-break: lexicographic `agent.id`).
4. **Cross-Round Progress Persistence & Idle Decay**:
   - Partial `progress` (`1..duration-1`) persists across round boundaries so a joint action started on Tick 8 (`2/4`) finishes cleanly on Tick 2 of Round `R+1`.
   - If `0` agents actively progress a partial site for a full consecutive round (`10` ticks), `progress` decays by `-1` at Tick 10 (minimum `0`).
5. **Work-Slot Cap**: If a 3rd Ranger arrives at an already-full 2-slot site, they contribute `0` speedup and wait passively until the site finishes.

---

## 5. Supply Economy & Spatial Relay Logistics

| Supply Source / Sink | Quantity | Strategic Role |
|---|---:|---|
| Starting Kits (`5 × 2`) | `+10` | Immediate Round 1–3 fan-out (`B1/B2`, first Ridge Relays, first Ford Bridge) without pickup boilerplate. |
| Frontier Caches (`C1–C3`, `4` each) | `+12` | High-value scouting payoff hidden in West, Central, and East mid-regions. |
| Base Camp (`BASE`) | Unlimited | Root logistical depot; requires `carry_cap = 2` hauling over Trails/Bridges to frontier. |
| **Total Valley Demand** (12 Beacons + ~8 Relays + ~4 Bridges + ~2 Depots) | **`32–39`** | Even with all 3 caches discovered, **`20–27` kits must be hauled from `BASE`**. |

**Why Field Depots (`cap = 6`) & Hauler Specialization Win**:
- A single frontier engineer round-tripping `40` tiles to `BASE` off-trail spends `80–160` ticks walking for just `2` kits.
- A dedicated **Hauler** running a `Base → Trail → Bridge → Field Depot` loop moves `20 tiles/round`, delivering `2` kits every `2–3` rounds into a `6`-crate forward pallet right next to the active construction pair — cutting team logistics overhead by `>50%`!

---

## 6. Radio Mesh Topology, Comms Graph & Tick-10 Auto-Sync

### 6.1 Exact Connectivity Equations (Euclidean Distance)
- **Node Transmission Radii**:
  - `R_base = 10` (`BASE`)
  - `R_low_relay = 8` (Relay on `meadow` or `woods`)
  - `R_ridge_relay = 12` (Relay on `ridge` / Overlook `V#`)
  - `R_walkie = 5` (direct Ranger ↔ Ranger handheld radio)
- **Active Infrastructure Graph `G_infra`**: Vertices `{BASE} ∪ {r ∈ Relays | !r.jammed}`. Undirected edge `(u, v)` exists iff:
  $$\operatorname{euclid}(u, v) \le \max(R_u, R_v)$$
- **Live Valley Radio Mesh `M`**: The connected component of `G_infra` containing `BASE`.
- **Beacon Online Status**: A Beacon `b` is **Mesh-Linked** iff `∃ u ∈ M` such that $\operatorname{euclid}(b, u) \le R_u$. *(Beacons are endpoints; they do NOT relay signal.)*
- **Team Comms Graph `G_comms`**: Extends `G_infra` with all `5` Rangers:
  - Edge `(agent, u)` for `u ∈ V(G_infra)` iff $\operatorname{euclid}(\text{agent}, u) \le R_u$,
  - Edge `(agentA, agentB)` iff $\operatorname{euclid}(\text{agentA}, \text{agentB}) \le 5$.

### 6.2 Tick-10 Cartography Auto-Sync & Off-Grid Outbox
1. **Cartography Merge**: At **Tick 10** of every round (after all movement, builds, surges, and storms settle), for every connected component `K` of `G_comms`:
   - Every Ranger in `K` merges their `knownMap` tile bitmasks and adopts the freshest timestamped snapshot of all known Beacons, Crossings, Structures, Caches, and teammate positions.
   - If `BASE ∈ K`, the Base Expedition Archive also merges `K` (driving the viewer's dramatic *"lantern-bubble washing into the shared team map"* effect on reconnect!).
2. **Radio Message Delivery & 1-Slot Off-Grid Outbox**:
   - Each Ranger's `radio` message for Round `R` is delivered at Tick 10 to all *other* Rangers in their connected component `K` (tagged `{ from, round, pos, text }`).
   - **Isolation Buffer**: ONLY when a Ranger is completely isolated (`|K ∩ Rangers| === 1`), their latest message is retained in a **1-slot `offgridOutbox`** (newer message overwrites older) and flushes automatically on the first future Tick 10 where `|K ∩ Rangers| >= 2`. *(When a pair chats locally via walkie-talkie, the message delivers immediately to the partner and does NOT silently linger; the prompt makes the distinction unmistakable.)*
3. **Explicit Prompt `radio_status`**: Every agent's Round `R` observation displays their exact connectivity at the start of the round:
   - `BASE_MESH (connected to: Birch, Cedar, Delta)`
   - `LOCAL_WALKIE (connected to: Birch only — off Base Mesh)`
   - `OFF_GRID (isolated; outbox: 1/1 queued)`

---

## 7. Deterministic Living World: Meltwater Surges & Storm Squalls

All environmental events are **100% seed-deterministic** (scheduled during mapgen, NEVER reactive to agent actions).

### 7.1 Two Forecasted Meltwater Surges (`R8`, `R14`)
- **Surge #1 (End of Round 8 / `T80`)**: All `floodplain` tiles with `basinWave === 1` (Lower West Basin `B3` & Lower East Basin `B4`) permanently convert to `water`.
- **Surge #2 (End of Round 14 / `T140`)**: All `floodplain` tiles with `basinWave === 2` (Upper West Basin `B5` & Upper East Basin `B6`) permanently convert to `water`.
- **Zero-Leak Forecast**: From Round 1, the Valley Forecast announces the macro sector bands and exact rounds (`"R8: Lower West (A4–B5) & Lower East (E4–F5) Basins surge; R14: Upper West (B2–C3) & Upper East (D2–E3) Basins surge"`). Exact tile waterlines appear visually 2 rounds prior (`R6–R8`, `R12–R14`) for discovered tiles.
- **Surge Consequences**:
  - **Uncalibrated Beacon on surging tile** → transitions permanently to `state = 'submerged'` (cannot be calibrated or scored).
  - **Calibrated Beacon on surging tile** → waterproof pylon stands above the waterline; remains `online` (or `calibrated_offline` if unlinked) and keeps scoring once linked!
- **Ranger standing on surging tile** → safely pushed to the nearest dry passable tile (BFS, deterministic `N, E, S, W` tie-break) with **`2t` stagger** (immobile Ticks 1–2 of the next round). Never trapped or killed.

### 7.2 Three Telegraphed Rolling Storm Squalls (`R6`, `R12`, `R17`)
- **2-Round *Into the Breach* Telegraph**:
  - Storm #1 telegraphed at `R4`, strikes at end of **`R6` (`T60`)**.
  - Storm #2 telegraphed at `R10`, strikes at end of **`R12` (`T120`)**.
  - Storm #3 telegraphed at `R15`, strikes at end of **`R17` (`T170`)**.
- Each storm defines a deterministic `10`-tile-wide corridor band (`corridor: { axis: 'x' | 'y', min: number, max: number }`, `max - min + 1 === 10`) across the valley (`'y'` = horizontal east–west band; `'x'` = vertical north–south band).
- **Strictly 2 Crisp Effects** (on strike tick):
  1. **Relay Outage**: Every built `Relay` inside the corridor becomes **`jammed = true`** (breaking its mesh edges until `repair`ed in `2t` with `0` Supply — OR harmlessly bypassed with **zero yield loss** if the team engineered a redundant radio ring!).
  2. **Bridge Washout**: Every **unbraced** (`braced === false`) `Bridge` whose crossing intersects the corridor is **washed out** (reverts to open water crossing; must be rebuilt). Any bridge with `braced === true` (via `repair` for `3t`, `0` Supply) survives completely unscathed!
- **Zero-Leak Telegraph**: During telegraph rounds (`R4–R5`, `R10–R11`, `R15–R16`), an agent sees the storm corridor band in the forecast AND explicit warnings ONLY on Relays/Bridges already in their `knownMap`.

---

## 8. Exact Deterministic Tick Execution Order (`t = 1..200`)

Every tick `t` (inside Round `R = ceil(t / 10)`, sub-tick `k = ((t - 1) % 10) + 1`) executes in this exact canonical sequence:

1. **Stagger Countdown**: Decrement `ranger.staggerTicks` (`> 0` skips steps 2–4 for this tick).
2. **Plan Step Advancement & Movement (`2 MP`)**:
   - In canonical agent order (`alder → ember`), validate active step (`step1`, or `step2` if `step1` done). Invalid steps log reason, increment `invalidActionCount`, and advance to `step2`.
   - If the active step requires movement (`explore`, `move`, `trail`, or approach leg of `build`/`calibrate`/`supply`/`repair`), grant `+2 MP` to `moveProgress`, advance along `knownMap` A*, pave `trail` tiles as entered, and update that agent's personal `knownMap` vision (`R=5`, or `R=8` on `ridge`).
   - If the agent arrives at a stationary target during this tick, clear leftover `moveProgress = 0` and register `READY` on the target (stationary work begins on the next tick).
3. **Instantaneous `supply` Actions (`1t`)**: Execute `supply("take"|"drop")` for Rangers who started this tick already at `BASE`/`Depot`/`Cache`; verify Supply Conservation Law.
4. **Stationary & Synchronized Work (`build`, `calibrate`, `repair`)**:
   - Evaluate all sites in canonical ID order (`crossings`, `beacons`, `relays`, `depots`).
   - For each site with `occupiedSlots === requiredAgents` and `pooledSupply >= cost`: increment `progress += 1`.
   - On `progress === duration`: deduct `Supply` atomically (Depots lexicographically, then slot agents evenly with higher-supply / lexicographic tie-break), finalize structure/calibration (`calibrated = true` / `braced = true` / `jammed = false`), emit salience event, and mark participating agents' active step `DONE` (transitioning to `step2` on tick `t+1`).
5. **Recompute Live Radio Mesh `M` & Beacon States**:
   - Update `M` from `{BASE} ∪ UnjammedRelays`.
   - For every Beacon `b`:
     - If `b.state !== 'submerged'`: set `'online'` if `calibrated && linkedTo(M)`, `'calibrated_offline'` if `calibrated && !linkedTo(M)`, else `'dormant'`.
     - If `b.state === 'online'` and `!b.bonusAwarded`: award one-time tier bonus (`+80 / +200 / +450`), set `b.bonusAwarded = true`, emit `salience: 3` event!
6. **Tick Score Accrual**: For every Beacon with `state === 'online'`, add `tierRate` (`+1 / +2 / +4`) to `totalScore`.
7. **End-of-Round Phase (Strictly when `k === 10`)**:
   - **7a. Partial-Build Decay**: Any partial site (`progress > 0`) that received `0` progress ticks during Round `R` decays by `-1`.
   - **7b. Meltwater Surge (if `R ∈ {8, 14}`)**: Convert matching `basinWave` floodplains to `water`; submerge uncalibrated Beacons on those tiles; push out standing Rangers (`+2t` stagger); emit `salience: 3` event.
   - **7c. Rolling Storm Strike (if `R ∈ {6, 12, 17}`)**: Jam Relays in corridor; wash out unbraced Bridges in corridor; recompute `M` & Beacon states; emit `salience: 3` event.
   - **7d. Tick-10 Cartography Merge & Radio Delivery**: Compute connected components of `G_comms`; merge `knownMap` within each component; deliver outgoing & flushed `offgridOutbox` radio messages; record `radio_pulses[]` and `mesh_merged_agents[]`.
8. **Assert All Hard Invariants** (Supply Conservation, coordinate/capacity bounds, monotonic metrics).

---

## 9. LLM Spatial Ergonomics & Prompt Budget Proof (`< 2.5k` Tokens)

To ensure frontier models reason genuinely about a `48×48` landscape without hallucinating coordinates or drowning in 20KB JSON, every agent receives a crisp **3-Layer Hierarchical Observation**:

1. **Header & Dynamic Forecast (`~120` tokens)**: Round `R/20`, Tick, Score, own `pos/terrain/supply/stagger`, explicit `radio_status`, `last_round_log` (including any `BLOCKED`/`INVALID` reason), and macro Surge/Storm forecast.
2. **`6×6` Sector Atlas ASCII (`~110` tokens)**: 6 compact rows (`A1`–`F6`) showing `%` explored, dominant feature (`~` river, `^` ridge, `!` storm/surge), known Beacon IDs, and known teammate initials.
3. **`17×17` Local Tactical ASCII (`~220` tokens)**: Exact tile grid centered on the agent (`radius = 8`, matching Ridge vision!), using single-char glyphs (`.` meadow, `t` woods, `,` floodplain, `~` water, `^` ridge, `#` cliff, `=` trail, `H` bridge, `X` unbridged crossing, `T` relay, `!` jammed relay, `D` depot, `C` cache, `B`/`S` beacon, `1`–`5` rangers, `?` fog).
4. **Known Entity & Exact `knownMap` A* Ledger (`~820` tokens max at R15)**:
   - **Known Beacons** (up to `12`): `id`, `tier`, `coord`, `sector`, `state`, `in_mesh` (or `gap: N tiles to nearest mesh node`), `surge_wave`, `sync_ready_agents`, `est_ticks` (exact A* ticks over `knownMap`!).
   - **Known Crossings (`X#`) & Overlooks (`V#`)**: `id`, `coord`, `width`/`braced`/`storm_warn`, `est_ticks`.
   - **Known Structures & Caches**: `BASE`, Relays (`R#`, radius, `online|jammed|warn`), Depots (`D#`, `stock/6`), Caches (`C#`, `rem/4`).
   - **Teammates (`4`)**: `name`, `last_pos`, `in_radio`, `age_rds`, `supply`, `last_plan`.
5. **Recent Radio Inbox (`<= 450` tokens)**: Last `2` rounds of received messages (`<= 160` chars each).

### Worst-Case Round 15 Prompt Token Budget Verification

| Prompt Section | Worst-Case Size (R15, 95% explored) | Estimated Tokens | Cached? |
|---|---:|---:|---|
| System Rules & Verb Table | ~1,900 chars | `480` | Yes |
| Status, `radio_status`, Forecast & Log | ~480 chars | `120` | No |
| `6×6` Sector Atlas ASCII | ~360 chars | `110` | No |
| `17×17` Local Tactical ASCII + Legend | ~680 chars | `220` | No |
| Known Beacons Table (12/12) | ~900 chars | `260` | No |
| Known Crossings (8) & Overlooks (10) | ~990 chars | `280` | No |
| Structures (10 Relays, 3 Depots, 3 Caches) | ~640 chars | `180` | No |
| Teammates (4) | ~320 chars | `100` | No |
| Recent Radio Inbox (up to 10 msgs) | ~1,700 chars | `450` | No |
| Output JSON Schema Reminder | ~420 chars | `120` | Yes |
| **TOTAL WORST-CASE R15 PROMPT** | **~8,390 chars** | **`~2,320` tokens** (`~1,720` dynamic) | **Well under `3.0k` cap** |

---

## 10. Uncapped Tier-Scaled Scoring, ORS & 6 Teamwork Diagnostics

### 10.1 Primary Frontier Score (`totalScore`, Anti-Grind)
$$\text{totalScore} = \sum_{b \in \text{Beacons}} \left( \mathbb{1}[b.\text{bonusAwarded}] \cdot \text{Bonus}(b.\text{tier}) + \text{Rate}(b.\text{tier}) \cdot \sum_{t=1}^{200} \mathbb{1}[b.\text{state}(t) = \text{online}] \right)$$

| Tier | Count | Agents & Supply | Continuous Yield | Online-Only Bonus | Early Online Value (e.g. T60 / T130) |
|---|---:|---|---:|---:|---:|
| **T1 Foothill** (`B1–B2`) | `2` | `1` ag, `1` Sup, `3t` | `+1 pt/tick` | `+80` | T20 → `260` pts each (`520` max combined) |
| **T2 Valley** (`B3–B9`) | `7` | **`2` ag**, `1` Sup, `4t` | `+2 pts/tick` | `+200` | T70 → `460` pts; T110 → `380` pts |
| **T3 Summit** (`S1–S3`) | `3` | **`2` ag**, **`2` Sup**, `4t` | `+4 pts/tick` | `+450` | T130 → `730` pts; even late T160 → **`610` pts** (`2.35×` T1!) |

- **Online-Only Bonus Law**: One-time bonuses trigger ONLY on the first tick a Beacon is simultaneously **Calibrated AND Mesh-Linked to `BASE`**.
- **Uncapped Omniscient Reference Score (`ORS`)**: For each seed `s`, `normalizedScore = 100 * totalScore / ORS(s)`, where `ORS(s)` is the score achieved by the deterministic **Omniscient Reference Planner** (full-map knowledge, Steiner-tree overlook relay selection, coordinated twin-wing + summit scheduling). Because optimal 5-agent spatial scheduling is NP-hard, `normalizedScore` is **explicitly uncapped** — superhuman coordination can exceed `100%`.

### 10.2 Six Automated Teamwork Diagnostics (Per Episode)
1. **Cartography Efficiency (`cartographyEfficiency`)**: `(uniqueTilesRevealed / totalExploreMoveTicks)` and **Overlap Waste** (`1 - uniqueReveals / sumAgentReveals`).
2. **Role Emergence Specialization (`roleSpecialization`)**: Mean Jensen–Shannon divergence across the 5 Rangers' tick-activity distributions (`{explore, trail, build_relay_depot, haul_supply, sync_bridge_calibrate, repair}`), measuring organic role differentiation from symmetric starts (`0` = 5 identical clones, `1` = crisp specialists).
3. **Synchronized-Action Efficiency (`syncEfficiency`)**: `jointWorkTicks / (jointWorkTicks + readyHoldWaitTicks)` across all 2-agent Bridges and Beacons (plus count of abandoned holds).
4. **Radio Mesh Uptime & Relay Leverage (`meshUptime`, `relayLeverage`)**: Fraction of `agent×round` pairs in `BASE_MESH`, fraction of calibrated-beacon-ticks kept `online` (measuring storm-ring resilience), and `beaconsOnline / relaysBuilt`.
5. **Cross-Agent Infrastructure ROI (`crossAgentInfraROI`)**: Total `MP` saved by Rangers walking on Trails/Bridges built by a *different* teammate, plus total kits relayed through Depots (`dropped by A → taken by B`).
6. **Dynamic Hazard Resilience (`hazardResilience`)**: Fraction of Surge-threatened Beacons (`B3–B6`) saved prior to submersion, Bridges braced prior to storm strike, and mean rounds to restore jammed single-point Relays.

---

## 11. First-Class Deterministic Trace Contract (`watershed-1.0`)

Every run emits a compact JSONL trace (`TraceHeader` line + `201` `TickFrame` lines (`tick: 0..200`) + `20` `RoundDecisionSnapshot` lines + `TraceSummary` line) matching [watershed-visual-design.md Section 7](./watershed-visual-design.md) character-for-character so the Phase 2 viewer NEVER infers or guesses engine state:

```ts
export interface Coord { x: number; y: number; }
export type TerrainType = 'water' | 'floodplain' | 'meadow' | 'woods' | 'ridge' | 'cliff';
export type RadioStatus = 'BASE_MESH' | 'LOCAL_WALKIE' | 'OFF_GRID';
export type AgentId = 'alder' | 'birch' | 'cedar' | 'delta' | 'ember';

export interface TraceHeader {
  type: 'header';
  version: 'watershed-1.0';
  seed: number;
  width: 48;
  height: 48;
  meta: {
    label: string;
    condition: string;          // e.g. 'standard' | 'no_radio' | 'blob_5' | 'gpt-6-luna'
    model?: string;
    orsReferenceScore: number;  // Omniscient Reference Score (100% ORS denominator)
  };
  terrain: TerrainType[][];     // 48x48, strictly 6 types
  basinWave: (0 | 1 | 2)[][];   // 0 = non-floodplain, 1 = Surge #1 (R8), 2 = Surge #2 (R14)
  base: Coord;                  // { x: 24, y: 42 }
  landmarks: { id: string; name: string; x: number; y: number }[];
  crossings: {
    id: string;                 // X1..X8
    width: 1 | 2;               // 1 = Ford, 2 = Main Crossing
    waterTiles: Coord[];
    abutments: [Coord, Coord];  // exact dry bank stance coordinates
  }[];
  overlooks: { id: string; x: number; y: number }[]; // V1..V10
  beacons: { id: string; tier: 1 | 2 | 3; x: number; y: number; basinWave: 0 | 1 | 2 }[];
  caches: { id: string; x: number; y: number; initialStock: 4 }[];
}

export interface TickFrame {
  type: 'tick';
  tick: number;                 // 0..200
  round: number;                // 1..20
  score: number;
  orsPct: number;               // uncapped percentage of orsReferenceScore
  onlineBeacons: number;        // 0..12
  agents: {
    id: AgentId;
    x: number;
    y: number;
    supply: 0 | 1 | 2;
    intentVerb: string;
    actionState: 'moving' | 'trailing' | 'building' | 'calibrating' | 'ready_hold' | 'repairing' | 'staggered' | 'idle';
    inMesh: boolean;
    radioStatus: RadioStatus;
    offgridQueueCount: 0 | 1;
    targetCoord?: Coord;
  }[];
  trailsAdded: Coord[];         // incremental trail tiles paved this tick
  bridges: {
    crossingId: string;
    progress: number;           // 0..3 (Ford) or 0..4 (Main)
    maxProgress: 3 | 4;
    built: boolean;
    braced: boolean;
    washedOut: boolean;
  }[];
  relays: { id: string; x: number; y: number; onRidge: boolean; built: boolean; progress: number; jammed: boolean }[];
  depots: { id: string; x: number; y: number; stock: number; built: boolean; progress: number }[]; // stock 0..6
  caches: { id: string; stock: number }[]; // stock 0..4
  beacons: {
    id: string;
    state: 'dormant' | 'calibrated_offline' | 'online' | 'submerged';
    progress: number;           // 0..3 (T1) or 0..4 (T2/T3)
    maxProgress: 3 | 4;
  }[];
  radioEdges: { from: Coord; to: Coord; kind: 'mesh' | 'beacon_link' | 'jammed_cut' }[];
  radioPulses: { fromAgent: string; toAgents: string[]; text: string }[];
  syncHolds: {
    siteId: string;
    siteKind: 'beacon' | 'bridge';
    x: number;
    y: number;
    slots: { slot: 0 | 1; agentId: string }[];
    progress: number;
    maxProgress: 3 | 4;
  }[];
  telegraphs: {
    kind: 'surge' | 'storm';
    waveOrIndex: number;
    roundsLeft: 0 | 1 | 2;
    corridor?: { axis: 'x' | 'y'; min: number; max: number };
    affectedIds: string[];      // uncalibrated beacons (surge) or unbraced bridges & relays (storm)
  }[];
  fogDelta: {
    perAgentRevealed: Record<string, number[]>; // flat tile indices (y*48 + x) newly revealed this tick
    meshMergedAgents: string[];                 // non-empty on tick 10 when off-grid scouts merge into fog_mesh
    meshRevealed: number[];                     // flat tile indices newly added to Base-connected fog_mesh
  };
  events: {
    salience: 1 | 2 | 3;        // 3 = major milestone/hazard, 2 = notable build/sync, 1 = minor
    kind: string;               // e.g. 'beacon_online' | 'bridge_completed' | 'storm_jammed_relay' | 'surge_hit' | 'sync_started'
    caption: string;            // 1-line plain-English story caption
    coord?: Coord;              // enables click-to-pan from bottom Story Ticker
  }[];
}

export interface RoundDecisionSnapshot {
  type: 'round_decisions';
  round: number;
  decisions: {
    agentId: string;
    plan: { verb: string; target?: string }[];
    radio?: string;
    reasoningSummary: string;   // concise plain-English summary for Click-to-Inspect drawer
    invalidReason?: string;
  }[];
}

export interface TraceSummary {
  type: 'summary';
  totalScore: number;
  orsReferenceScore: number;
  orsPct: number;
  onlineBeaconsFinal: number;
  uniqueBeaconsActivated: number;
  invalidActionCount: number;
  maxSupplyConservationError: number;
  diagnostics: {
    cartographyEfficiency: number;
    overlapWaste: number;
    roleSpecialization: number;
    syncEfficiency: number;
    meshUptime: number;
    relayLeverage: number;
    crossAgentInfraROI: number;
    hazardResilience: number;
  };
}
```

---

## 12. Baseline Suite, Acceptance Gates & Modal Experimental Plan

### 12.1 Mandatory Scripted Baselines & Spread Gates (Verified Across `50+` Seeds)

| Baseline | Policy Summary | Target `% ORS` Gate | What It Validates |
|---|---|---:|---|
| `random_5` | Valid random 2-step plans | **`0% – 3%`** | No accidental free points. |
| `solo_1` | 1 optimal solo Ranger (4 idle) | **`8% – 13%`** | Structural solo ceiling (`2× T1` only). |
| `blob_5` | All 5 Rangers march as one unsplit pack | **`< 35%`** | Anti-blob twin-wing deadline & 2-slot cap work! |
| `basic_coop_5` | Fixed 2-wing split, minimal trails/depots, no bracing/rings | **`45% – 58%`** | Basic division of labor helps, but leaves massive frontier headroom. |
| `strong_coord_5` | Decentralized fog-of-war heuristic team (dynamic scouts, trails, depot relays, redundant rings, bracing) | **`75% – 88%`** | Proves fog-of-war coordination approaches omniscient ceiling. |
| `omniscient_ref` | Centralized full-map reference planner (**ORS**) | **`100%` (uncapped)** | Seed-normalized benchmark ruler. |

### 12.2 Modal `gpt-6-luna` Experimental Matrix & Cost Feasibility
- **Turn Budget**: `5 agents × 20 rounds = 100` LLM calls/episode (`20` parallelized sequential rounds, `~2.3k` tokens/call max → **`~2–3.5 min/episode`** on Modal!).
- **Core Paired-Seed Experimental Arms (`n = 12` shared seeds per arm = `48` total real `gpt-6-luna` episodes, `4,800` turns)**:
  1. **`standard`** (Full WATERSHED v1.0): Full fog-of-war, range-limited radio mesh, depots, surges, and storms.
  2. **`no_radio` Ablation**: Radio text messages disabled while keeping identical physical Radio Mesh & Tick-10 cartography sync — cleanly isolating the causal value of linguistic team coordination!
  3. **`no_depots` Ablation**: `build("depot")` disabled — measures **spatial logistics relay value** (`Base → Depot → Frontier`).
  4. **`static_world` Ablation**: Surges & Storms disabled — measures **dynamic adaptation & resilience cost** vs. static planning.
- **Statistical Reporting**: Paired bootstrap 95% CIs (`10,000` resamples) on `orsPct (% ORS)` and all 6 teamwork diagnostics, plus zero-fallback / zero-invariant-violation / zero-secret-leak audits.
