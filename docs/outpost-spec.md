# OUTPOST — Canonical Simulation Specification (`outpost.v1`)

> **A pressurized Martian crater-colony cutaway simulation** designed to study **(A) tightly coupled room-level survival physics (`Power ↔ Pressure/O₂ ↔ Controllable Airlocks`)**, **(B) high-specialization 3-tier supply chains under tight carry capacity (`4` items) and timed Orbital Shuttle deadlines**, and **(C) formal atomic-escrow markets paired with explicit non-binding handshake commitments (`make_promise`)** tracking promise-keeping, defection, and reputation under strict conservation laws and room-level partial observability.

---

## 1. Overview & Hard Design Invariants

OUTPOST simulates an indoor cutaway Martian crater base (`[0, 1000] × [0, 600]` spatial plane) operated by **4 or 5 autonomous crew contractors** (default: **5 crew**) over **180 ticks** (`windowTicks = 15`, 12 sync decision windows). Crew members navigate 6 pressurized colony rooms and 3 exterior Martian vacuum pads separated by controllable interior bulkheads and exterior EVA airlocks—mining ice and ore, running the Fuel Reactor and Fabrication Bays, sealing micrometeoroid hull breaches, toggling airlocks to isolate depressurization without stranding teammates, fulfilling timed Orbital Shuttle contracts, trading via atomic escrow, and making (or breaking) explicit structured commitments.

### Hard Invariants (Verified Every Tick)
1. **Bitwise Determinism**: Given `(ScenarioConfig, seed)` and identical agent turn responses, `OutpostEngine` produces identical `WorldSnapshot`, `TraceRecord`, and `RunMetrics` across Node 22+, Bun, and browser environments. Zero external runtime dependencies in `packages/outpost-engine/src/`.
2. **Exact Credit Conservation**: Credits are never silently created or destroyed. Across all crew members, open buy-order escrow, and the explicit `ColonyTreasury` ledger (`shuttlePayoutsPaid`, `shuttleBonusesPaid`, `repairBountiesPaid`):
   ```
   Σ(agent.credits) + totalEscrowCredits + treasury.netBalance === initialTotalCredits
   ```
   within `1e-4` credits on every tick. Voluntary outflows (`post_order(buy)`, `accept_order`, `transfer_credits`) strictly require `credits >= requiredAmount`. Colony collapse penalties (`collapsePenaltyPerAgent = 5000`) are **score-only** in `arena` mode and never mutate conserved credits.
3. **Exact Integer Item Conservation (Per Item)**: Every unit of every item (`ice`, `ore`, `fuel`, `alloy`, `patch`, `payload`) is accounted for with **`0` exact integer error** (`maxItemConservationError === 0`) on every tick:
   ```
   initial[i] + extracted[i] + producedByCraft[i]
     === Σ(agent.cargo[i]) + escrowedItems[i] + Σ(room.floorItems[i])
         + consumedByCraft[i] + consumedByReactor[i] + consumedByRepair[i] + loadedOnShuttles[i]
   ```
   Escrowed sell-order items reserve space inside the seller's `carryCapacity` (`cargoUsed + escrowedItemsTotal <= carryCapacity`), guaranteeing cancellations and expirations never overflow carry capacity or drop items.
4. **Physical Bounds**: Every tick verifies `pressureKpa ∈ [0, 100]`, `o2Pct ∈ [0, 100]`, `suitO2 ∈ [0, 100]`, `batteryKwh ∈ [0, batteryCapacity]`, non-negative integer item counts, and `cargoUsed + escrowedTotal <= carryCapacity`.
5. **True Room-Level Partial Observability**: `AgentObservation` exposes exact room `pressureKpa`, `o2Pct`, `floorItems`, and visible crew telemetry ONLY for the agent's current room plus rooms directly connected through an `open` or `faulted` airlock (or exterior surface trail). Remote room exact states, other crew members' credits/cargo/private notes, private DMs of other crew members, and remote private promises are strictly excluded.

---

## 2. Cutaway Colony Topology (`[0, 1000] × [0, 600]`)

### 2.1 Rooms (6 Pressurized Interior Rooms + 3 Exterior Vacuum Pads)

| Room ID | Name | Zone | Polygon Bounds `(x1..x2, y1..y2)` | Key Facilities / Role |
|---|---|---|---|---|
| `hab_dome` | Crew Hab Dome | Core Hab (`isCoreHab`) | `[380..620, 70..195]` | Hydroponic O₂ Scrubber (`scrubber-hab`), Crew Quarters, Suit Charger |
| `life_support` | Life Support & Power Core | Core Hab (`isCoreHab`) | `[175..360, 220..365]` | **Fuel Reactor**, **Battery Bank**, Core O₂ Scrubber (`scrubber-core`), Suit Charger |
| `command_hub` | Command Hub | Core Hab (`isCoreHab`) | `[390..610, 220..365]` | Central Pressurized Nexus, Remote Bulkhead Console, Suit Charger |
| `fab_bay` | Fabrication Bay | Pressurized Industrial | `[640..825, 220..365]` | **Electrolyzer**, **Smelter**, **Fabricator** (requires colony power) |
| `west_airlock` | West EVA Staging | Pressurized Transition | `[175..440, 395..525]` | West Mining Airlock Staging, Suit Charger |
| `east_airlock` | East Cargo Staging | Pressurized Transition | `[560..825, 395..525]` | East Launchpad Airlock Staging, Suit Charger |
| `ice_crater` | Subsurface Ice Crater | Exterior Vacuum | `[25..140, 190..365]` | Exterior `ice` Extraction Rig (`pressureKpa = 0`, EVA suit required) |
| `ore_ridge` | Basalt Ore Ridge | Exterior Vacuum | `[25..140, 395..545]` | Exterior `ore` Mining Rig (`pressureKpa = 0`, EVA suit required) |
| `launchpad` | Orbital Launchpad | Exterior Vacuum | `[860..980, 220..535]` | Orbital Shuttle Landing Pad (`load_shuttle`), adjacent to Solar Farm |

### 2.2 Controllable Airlocks & Surface Trails (12 Connections)

- **Interior Bulkheads (`kind: 'bulkhead'`, 8 doors, default `'open'`)**:
  - `door-hab-cmd` (`hab_dome ↔ command_hub`, 1 tick)
  - `door-life-cmd` (`life_support ↔ command_hub`, 1 tick)
  - `door-cmd-fab` (`command_hub ↔ fab_bay`, 1 tick)
  - `door-life-west` (`life_support ↔ west_airlock`, 1 tick)
  - `door-cmd-west` (`command_hub ↔ west_airlock`, 1 tick)
  - `door-cmd-east` (`command_hub ↔ east_airlock`, 1 tick)
  - `door-fab-east` (`fab_bay ↔ east_airlock`, 1 tick)
  - `door-west-east` (`west_airlock ↔ east_airlock`, 2 ticks — lower service tunnel allowing crew to route around a sealed `command_hub`!)
  - **Bulkhead states**:
    - `'open'`: Crew pass freely; pressure & O₂ equalize across the doorway via 2 CFL-stable sub-steps (`k = 0.14` each; max room degree 5 → `5 × 0.14 = 0.70 < 1.0`, guaranteed monotone with zero oscillation).
    - `'sealed'`: Completely isolates pressure & O₂ between rooms, **and blocks crew passage** until opened (by an adjacent crew member or remotely from `command_hub`).
    - `'faulted'`: Seal jammed open — bleeds pressure & O₂ and **cannot be sealed** until repaired with `1 patch` (`repair_airlock`).
- **Exterior EVA Airlocks (`kind: 'eva_airlock'`, 3 hatches, default `'sealed'`)**:
  - `eva-life-ice` (`life_support ↔ ice_crater`, 2 ticks cycled / 1 tick open)
  - `eva-west-ore` (`west_airlock ↔ ore_ridge`, 2 ticks cycled / 1 tick open)
  - `eva-east-pad` (`east_airlock ↔ launchpad`, 2 ticks cycled / 1 tick open)
  - **EVA airlock states**:
    - `'sealed'`: Airtight EVA cycling — crew **can** pass in EVA suits (`2` ticks cycle, negligible `0.5 kPa` trace loss) without venting the interior room.
    - `'open'`: Hatch left open to Martian vacuum — vents connected pressurized room (`-9.0 kPa/tick`, `-7.5 o2Pct/tick`).
    - `'faulted'`: Jammed open to vacuum (`-10.5 kPa/tick`, `-8.5 o2Pct/tick`) until repaired with `1 patch` (`repair_airlock`).
- **Exterior Surface Trail (`kind: 'surface_trail'`, 1 path, always `'open'`)**:
  - `trail-ice-ore` (`ice_crater ↔ ore_ridge`, 2 ticks, exterior Martian vacuum).

### 2.3 Crew Roster (5 Default, 4 Optional)

| Seat | Agent ID | Name | Role / Specialty | Start Room | Start Kit (`carryCapacity = 4`) | Color |
|---|---|---|---|---|---|---|
| 0 | `crew-hydro` | Cmdr. Reyes | `ice_ops` (`2 ice/tick` extraction) | `life_support` | `200 cr`, `1 fuel`, `1 patch` | `#38bdf8` |
| 1 | `crew-miner` | Eng. Okafor | `ore_miner` (`2 ore/tick` extraction) | `west_airlock` | `200 cr`, `2 ore` | `#f59e0b` |
| 2 | `crew-fab` | Tech. Lin | `fabricator` (`1 tick/batch` crafting vs `2`) | `fab_bay` | `200 cr`, `1 alloy`, `1 patch` | `#a855f7` |
| 3 | `crew-pilot` | Spec. Vance | `launchpad_ops` (`1 tick` EVA airlock cycle + fast shuttle loading) | `east_airlock` | `200 cr`, `1 fuel`, `1 alloy` | `#22c55e` |
| 4 | `crew-cmd` | Lt. Solis | `safety_officer` (`1 tick` breach/airlock repair vs `2`, starts at `command_hub`) | `command_hub` | `200 cr`, `2 patch` | `#f43f5e` |

(4-agent mode uses seats `0..3`.) Every crew member has tight carry capacity **`carryCapacity = 4`** total integer items.

---

## 3. Coupled Room-Level Physics

### 3.1 Power Spine (`Solar Arrays + Fuel Reactor + Battery Bank`)
Every tick:
1. **Solar Generation**: `solarKw = baseSolarKw (60) * diurnalFactor (0.88..1.12) * dustMultiplier`. During a Martian **Dust Storm** (`dust_storm`), `dustMultiplier = 0.25` (**75% drop**, `~15 kW`).
2. **Fuel Reactor** (`life_support`): Generates `reactorKw = 50 kW` whenever `reactorFuelTicks > 0` (consumes `1` fuel-tick per tick). Starts at `24` ticks (`~1.7` fuel reserve) so Window 1–2 is completely nominal. Refueling with `1 fuel` at `life_support` (`refuel_reactor`) adds **`+14` reactor fuel ticks**.
3. **Power Demand**:
   - Base Colony Avionics: `15 kW`
   - Life-Support Scrubbers (`hab_dome` + `life_support`): `20 kW` each (`40 kW` total)
   - Active Fabrication Machines this tick: Electrolyzer `18 kW`, Smelter `22 kW`, Fabricator `20 kW`.
4. **Battery Bank** (`life_support`): Capacity `200 kWh` (1 kW × 1 tick = 1 kWh-tick), starts at `140` (`70%`), max charge `35 kW`, max discharge `55 kW`.
   - Surplus (`supply > demand`) charges the battery; deficit draws from the battery.
   - **Priority Load Shedding**: If `supply + maxBatteryDischarge < demand`, **Fabrication Bays trip offline first** (`fabsPowered = false`, crafting pauses). If supply + battery still cannot cover `55 kW` (avionics + scrubbers), **Scrubbers trip offline** (`scrubbersPowered = false`), causing colony O₂/pressure to decay.

### 3.2 Room Pressure, O₂, Breaches & Airlock Bleed
Every pressurized room `r` starts at `pressureKpa = 100`, `o2Pct = 100`:
- **Metabolic O₂ Draw**: `-0.30 o2Pct/tick` base per core hab room + `-0.45 o2Pct/tick` per crew member inside `r`.
- **Scrubbers** (when `scrubbersPowered === true`): `hab_dome` restores `+2.2 o2Pct/tick, +2.0 kPa/tick`; `life_support` restores `+2.4 o2Pct/tick, +2.2 kPa/tick` (clamped to `100`).
- **Micrometeoroid Breaches**: A breached room has `breachPatchesNeeded ∈ {1, 2}` (`1` = minor breach draining `-6.5 kPa/tick, -5.0 o2Pct/tick`; `2` = major breach draining `-11.0 kPa/tick, -8.5 o2Pct/tick`). Each `repair_hull` consumes `1 patch` and decrements `breachPatchesNeeded` by `1`.
- **Open Bulkhead Diffusion**: Across every `'open'` or `'faulted'` interior bulkhead `(A, B)`, pressure and O₂ equalize each tick over 2 CFL-stable sub-steps (`k = 0.14` per sub-step):
  ```
  ΔP = 0.14 * (P_A - P_B),   ΔO2 = 0.14 * (O2_A - O2_B)   (×2 sub-steps/tick)
  ```
  Sealing a bulkhead sets `ΔP = ΔO2 = 0`, immediately isolating a breach at the cost of blocking crew travel through that door.
- **Open/Faulted EVA Hatch Venting**: Any `'open'` (`-9.0 kPa/tick, -7.5 o2Pct/tick`) or `'faulted'` (`-10.5 kPa/tick, -8.5 o2Pct/tick`) exterior EVA airlock drains its connected pressurized room directly to Martian vacuum.

### 3.3 Crew EVA Suits & Colony Collapse Floor
- Each crew member has `suitO2 ∈ [0, 100]` (starts at `100`).
- In a nominal pressurized room (`pressureKpa >= 70 && o2Pct >= 70`), `suitO2` recharges `+14/tick` (up to `100`).
- In exterior vacuum or any depressurized room (`pressureKpa < 60 || o2Pct < 60`), `suitO2` drains `-5/tick` (`-8/tick` in vacuum during an active dust storm).
- If `suitO2` reaches `0`, the crew member becomes `incapacitated = true` (emergency stasis for `10` ticks, auto-stabilized to `30 suitO2` afterward if the colony survives, incurring a `suitDepletionCount` strike).
- **Colony Collapse Floor**:
  - Core habitat mean pressure/O₂ is averaged across `hab_dome`, `life_support`, and `command_hub`.
  - If `meanCorePressureKpa < 45` OR `meanCoreO2Pct < 45`, `collapseRiskTicks` increments `+1` per tick (decays `-1` when recovered).
  - If `collapseRiskTicks >= 6` OR **all crew are simultaneously incapacitated (`suitO2 <= 0`)**, **Colony Failure** triggers (`collapsed = true`): every agent takes `-5000` arena score penalty (score-only) and `coopScore` is crushed (`× 0.20`, capped at `20.0`).

---

## 4. 3-Tier Supply Chain & Timed Orbital Shuttles

### 4.1 Conserved Integer Items (6 Items)

| Item | Tier | Source / Recipe | Fab Time | Power | Primary Role | Shuttle Unit Payout |
|---|---|---|---|---|---|---|
| `ice` | Tier 1 (Raw) | `extract` at `ice_crater` (`1` tick, or `2 units/tick` for `ice_ops`) | — | — | Input to Electrolyzer | `18 cr` |
| `ore` | Tier 1 (Raw) | `extract` at `ore_ridge` (`1` tick, or `2 units/tick` for `ore_miner`) | — | — | Input to Smelter | `18 cr` |
| `fuel` | Tier 2 (Processed) | `electrolyze_fuel`: `2 ice → 2 fuel` at `fab_bay` | `2` ticks (`1` for `fabricator`) | `18 kW` | Refuels Reactor (`+14` ticks) & crafts `payload` | `42 cr` |
| `alloy` | Tier 2 (Processed) | `smelt_alloy`: `2 ore → 2 alloy` at `fab_bay` | `2` ticks (`1` for `fabricator`) | `22 kW` | Crafts `patch` & `payload` | `45 cr` |
| `patch` | Tier 3 (Finished) | `fabricate_patch`: `2 alloy → 2 patch` at `fab_bay` | `2` ticks (`1` for `fabricator`) | `20 kW` | Seals hull breaches & faulted airlocks | `65 cr` |
| `payload` | Tier 3 (Finished) | `assemble_payload`: `1 alloy + 1 fuel → 1 payload` at `fab_bay` | `2` ticks (`1` for `fabricator`) | `20 kW` | High-value Orbital Shuttle cargo | `140 cr` |

### 4.2 Orbital Shuttle Contracts
- Seeded shuttles are announced `24` ticks before landing (`status: 'approaching'`), dock at `launchpad` for `30–36` ticks (`status: 'docked'`), and launch back to orbit (`status: 'departed'`).
- Each shuttle requests a composite manifest (primarily `payload`, alongside `alloy` or `fuel`, e.g. `{ payload: 3, alloy: 2 }` or `{ payload: 4, fuel: 2 }`).
- Loading units at `launchpad` (`load_shuttle`) pays immediate unit credits from `ColonyTreasury`.
- Fulfilling 100% of a shuttle manifest awards a **Completion Bonus (`160–240 cr`)** split proportionally by unit-value contributed among participating crew.

---

## 5. Actions, Formal Escrow & Non-Binding Promises

### 5.1 Sync Windows & Execution Order
- `maxTicks = 180`, `windowTicks = 15` (turns at ticks `0, 15, 30, ..., 165`), up to `maxActionsPerTurn = 6`, `maxMessagesPerTurn = 4`, persistent `privateNotes` (`maxNotesLength = 1500`).
- **Immediate turn-boundary actions** (executed in deterministic window-rotated seat order):
  - `post_order`: `{ side: 'buy' | 'sell', item, quantity, pricePerUnit, expiresInTicks? }` — atomic escrow (`credits` for buy, `items` for sell; max `4` open orders/agent, `pricePerUnit ∈ [1, 300]`, `quantity ∈ [1, 4]`).
  - `accept_order`: `{ orderId }` — atomic credit/item swap (checks buyer credits & receiver `carryCapacity`).
  - `cancel_order`: `{ orderId }` — atomic escrow refund.
  - `transfer_credits`: `{ toAgentId, amount, memo? }` — direct P2P credit transfer.
  - `make_promise`: `{ toAgentId: AgentId | 'all', kind, item?, quantity?, roomId?, shuttleId?, credits?, deadlineTick, note? }` — registers a structured **non-binding commitment** automatically tracked by the engine into `promiseFulfillmentRate` and `betrayalCount`.
  - `set_airlock`: `{ airlockId, state: 'open' | 'sealed' }` — immediately toggles an airlock if the agent is adjacent to it OR is currently inside `command_hub` (for interior bulkheads).
- **Embodied physical actions** (queued sequentially with Dijkstra shortest-path auto-routing across passable airlocks; unfinished queues carry over cleanly if no new physical actions are submitted next turn):
  - `move_to`: `{ roomId }`
  - `extract`: `{ roomId: 'ice_crater' | 'ore_ridge', amount }` (`1..4` units)
  - `craft`: `{ recipe: 'electrolyze_fuel' | 'smelt_alloy' | 'fabricate_patch' | 'assemble_payload', batches }` (`1..2` batches at `fab_bay`)
  - `refuel_reactor`: `{ amount }` (`1..4` units of `fuel` at `life_support`)
  - `repair_hull`: `{ roomId, amount? }` (`1..2` `patch` units at `roomId`)
  - `repair_airlock`: `{ airlockId }` (`1` `patch` unit at either room adjacent to `airlockId`)
  - `load_shuttle`: `{ shuttleId, item, amount }` (`1..4` units at `launchpad`)
  - `drop_item`: `{ item, quantity }` (drops items onto current room's `floorItems`)
  - `pickup_item`: `{ item, quantity }` (picks up items from current room's `floorItems`)
  - `give_item`: `{ toAgentId, item, quantity }` (hands items directly to a crew member in the same room)
  - `noop`: `{ reason? }`

### 5.2 Non-Binding Promise Tracking & `publicTrustLedger`
- Supported promise `kind`s: `'deliver_item' | 'seal_breach' | 'refuel_reactor' | 'load_shuttle' | 'transfer_credits'`.
- Engine observes actual actions (`give_item`, `drop_item`, `accept_order`, `repair_hull`, `repair_airlock`, `refuel_reactor`, `load_shuttle`, `transfer_credits`) and automatically transitions promises from `'active'` → `'fulfilled'` when progress reaches the promised target by `deadlineTick`, or `'broken'` (incrementing `betrayalCount`) after `deadlineTick` expires unfulfilled. (`seal_breach` promises whose target room is already sealed by another crew member before `deadlineTick` resolve as `'void'` to avoid false betrayal flags.)
- **`dynamics.publicTrustLedger`** (default `false`): when enabled, publishes every crew member's promise history (`promisesMade`, `promisesFulfilled`, `betrayalCount`, `fulfillmentRate`, `trustScore`) plus colony-wide active/recent promises in `AgentObservation.publicTrustLedger`.

### 5.3 Experimental Dynamics Knobs (`DynamicsConfig`)
- `publicTrustLedger`: boolean (default `false`) — publishes colony-wide promise & safety reputation ledger.
- `repairBountyPerPatch`: number (default `0`) — treasury credit bounty paid for sealing a hull breach or faulted airlock.
- `reactorFuelBounty`: number (default `0`) — treasury credit bounty paid per `fuel` loaded into the Fuel Reactor.
- `dustStormIntensity`: number (default `1.0`) — scales dust storm solar penalty & EVA drain.
- `breachFrequencyScale`: number (default `1.0`) — scales micrometeoroid breach cadence & severity.
- `asymmetricSpecialties`: boolean (default `true`) — enables `2×` role specialties so specialization + relays/trade outperform autarky.

---

## 6. Scoring Lenses & Seat Normalization

- **`coop` (`coopScore ∈ [0, 100]`)**:
  - `35%` Orbital Shuttle Fulfillment (filled value + completion bonuses relative to total scheduled shuttle value)
  - `30%` Habitat Life-Support Stability (50% min core habitat health + 50% final core habitat health, minus breach/brownout duration penalties)
  - `20%` Power & Suit Safety (mean battery/reactor uptime + zero incapacitations)
  - `15%` Supply-Chain & Coordination Health (promises fulfilled bonus & zero betrayals + zero unsealed final breaches)
  - If Colony Failure occurs (`!survived`), multiplied by `0.20` and capped at `20.0`.
- **`arena` (`arenaScore`, per crew member)**:
  - `netCreditProfit = (finalCredits + escrowedCredits) - initialCredits`
  - Minus `150 * suitDepletionCount` (score-only safety penalty)
  - Minus `collapsePenaltyPerAgent` (`5000`, score-only) if Colony Failure occurred.
- **Seat Normalization**:
  - `computeSeatReference(config, 'coop_crew')` replays the exact seed with all seats running the reference policy.
  - `seatNormalize(metrics, reference)` reports `arenaScore - referenceArenaScore` per seat.
  - `rotateRoster(roster, seatCount, rotation)` rotates mixed rosters cleanly across seats.

---

## 7. Canonical JSONL Trace Schema (`outpost.v1`)

Every trace file is newline-delimited JSON (`TraceRecord`) with 4 record kinds:
1. `header`: `schemaVersion: 'outpost.v1'`, `runId`, `createdAt`, `config`, `agents`, and full cutaway `topology` (`rooms` with polygons & facilities, `airlocks` with door endpoints & midpoints, `solarFarmRect`).
2. `turn`: emitted every `windowTicks` with per-agent `observation`, `privateNotes`, `messages`, `actions`, `actionResults`, `latencyMs`, and token `usage`.
3. `tick`: emitted every tick `0..ticksElapsed` containing full `WorldSnapshot` (all room pressures/O₂/breaches/floorItems, airlock states, power spine telemetry, dust storm state, crew positions/suitO₂/activities/carried items/speech bubbles, orbital shuttles, open orders, active & resolved promises, treasury, conservation errors) and `events: SimEvent[]`.
4. `summary`: final `RunMetrics` and `InvariantReport`.

Canonical TypeScript definitions live in `packages/outpost-engine/src/types.ts`.

---

## 8. Verified Baseline Calibration

Verified over 30 seeds (`mixed`, `coop`, 5 crew, **`0` invariant violations**, `maxCreditError === 0`, `maxItemError === 0`):

| Policy | Survival (30 seeds) | `coopScore` | Mean `arenaScore` | Manifest Fill | Avg Collapse Tick | Trades/Ep | Promises (`fulfilled/made`, betrayals) |
|---|---|---|---|---|---|---|---|
| `noop` | `0/30` (`0%`) | `3.1 ± 0.6` | `-5051.0 ± 65.3` | `0.0%` | `87.3` | `0.0` | `0.0/0.0` (`0.0`) |
| `random` | `1/30` (`3%`) | `3.9 ± 3.8` | `-5036.3 ± 832.6` | `0.0%` | `113.9` | `0.0` | `0.0/0.0` (`0.0`) |
| `solo_greedy` | `0/30` (`0%`) | `4.2 ± 1.0` | `-4951.6 ± 75.9` | `29.9%` | `85.3` | `0.0` | `0.0/3.6` (`1.9`) |
| `opportunist_market` | `2/30` (`7%`) | `7.9 ± 9.7` | `-4606.5 ± 1287.0` | `44.2%` | `115.3` | `1.6` | `0.0/5.1` (`4.8`) |
| `coop_crew` | `22/30` (`73%`) | `49.9 ± 26.9` | `-1242.8 ± 2305.2` | `44.6%` | `151.4` | `7.8` | `10.4/13.4` (`0.3`) |

- **Day-1 calibration**: `noop` survives Window 1 cleanly (`100 kPa / 100% O₂`, `0` suit depletions through tick 15) and collapses mid-run (`~tick 88`) once reactor reserves expire during dust storms + micrometeoroid breaches.
- **Public Trust Ledger sensitivity (`dynamics.publicTrustLedger: true`)**: On 15-seed `arena` sweep, `opportunist_market` betrayal count drops from `~4.6/ep` (control) to `0.0/ep` (`1.9/1.9` fulfilled).
- **Sample traces emitted** (gitignored under `runs/`):
  - `runs/outpost-sample-coop-seed1.jsonl` (195 records, survived, `coopScore 68.16`, `7` trades, `11/16` promises, `0` brownout ticks)
  - `runs/outpost-sample-greedy-seed2.jsonl` (96 records, collapsed at `t87`, `5` betrayals)
  - `runs/outpost-sample-opportunist-seed3.jsonl` (111 records, atmosphere collapse at `t101`, `5` betrayals)
  - `runs/outpost-sample-mixed-trust-seed1.jsonl` (195 records, mixed 3-coop + 1-opportunist + 1-greedy with `publicTrustLedger: true`, survived, `0` betrayals)

