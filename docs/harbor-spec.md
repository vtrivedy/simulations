# HARBOR — Canonical Simulation Specification (`harbor.v1`)

> **An embodied 2D coastal archipelago trade-port & ecological-commons world** designed to study **(A) decentralized spatial coordination & storm seawall collective action**, **(B) ecological Tragedy of the Commons under Ostrom logistic regeneration & tipping points**, and **(C) perishability-driven market clearing & composite merchant trade** under strict conservation laws and true partial observability.

---

## 1. Overview & Core Design Invariants

HARBOR simulates a living coastal archipelago (`[0, 1000] × [0, 600]` spatial plane) operated by **4 or 5 autonomous harbor captains** (default: **5 captains**) over **180 ticks** (`windowTicks = 15`, 12 sync decision windows). Captains physically walk across island trails, narrow wooden bridges, and ferry lanes to harvest renewable timber and fish, quarry limestone, craft processed goods at the central Dockyard Sawmill & Smokehouse, fulfill time-windowed composite merchant ship manifests at the Outer Piers, trade on an atomic-escrow harbor spot market, and defend the coastal seawall against forecasted storm surges.

### Hard Invariants (Verified Every Tick)
1. **Bitwise Determinism**: Given `(ScenarioConfig, seed)` and identical agent turn responses, `HarborEngine` produces identical `WorldSnapshot`, `TraceRecord`, and `RunMetrics` across Node 22+, Bun, and browser environments. Zero external runtime dependencies in `packages/harbor-engine/src/`.
2. **Exact Coin Conservation**: Coins are never silently created or destroyed. Across all captains, open buy-order escrow, the shared Storm Insurance Pool, and the explicit `HarborTreasury` ledger (`shipPayoutsPaid`, `shipBonusesPaid`, `seawallBountiesPaid`, `patrolFinesCollected`):
   ```
   Σ(agent.coins) + totalEscrowCoins + insurancePoolCoins + treasury.netBalance === initialTotalCoins
   ```
   within `1e-4` coins on every tick. Voluntary outflows (`post_order(buy)`, `accept_order`, `transfer_coins`, `contribute_insurance`) strictly require `coins >= requiredAmount`; involuntary patrol fines permit overdraft so agents cannot evade sanctions.
3. **Exact Material Conservation (Per Good)**: Every unit of every good (`logs`, `fish`, `stone`, `timber`, `provisions`, `rigging`) is accounted for exactly on every tick:
   ```
   initial[g] + harvested[g] + producedByCraft[g]
     === Σ(agent.cargo[g]) + escrowedGoods[g] + consumedByCraft[g] + loadedOnShips[g] + usedOnSeawall[g] + spoiled[g]
   ```
   with `0` integer error (`maxMaterialConservationError === 0`).
   Note: escrowed sell-order goods reserve space within the seller's `carryCapacity` (`cargoUsed + escrowedGoods <= carryCapacity`), guaranteeing cancellations and expirations never overflow cargo holds or drop items.
4. **No Spoilage-Bypass Exploit**: Perishable goods (`fish`, `provisions`) track exact per-lot expiration ticks (`PerishableLot`) in FIFO order and continue aging even while locked in open sell-order escrow. Expired escrowed lots spoil cleanly and shrink/cancel the order automatically.
5. **True Partial Observability**: `AgentObservation` exposes exact resource stock levels, seawall segment cracks, and rival captain activities ONLY within `visionRadius` (`250 px`) or the captain's current district. Remote node stocks, remote captain coins/inventories/private notes, private DMs of other captains, and unforecasted storm noise are strictly excluded.

---

## 2. Archipelago Topology (`[0, 1000] × [0, 600]`)

Five distinct coastal islands/districts linked by **narrow bridges and ferries** (spatial bottlenecks):

| District ID | Name | Spatial Role | Nodes | Key Resources / Facilities |
|---|---|---|---|---|
| `pinewood` | Pinewood Isle | NW Forest Island | `pine-north`, `pine-south` | Renewable pine forests (`logs`, `K = 38 / 34`, init `0.70*K`) |
| `shoal` | Shoal Bay | SW Reef & Fishery | `shoal-west`, `shoal-east` | Renewable fish shoals (`fish`, perishable, `K = 36 / 32`, init `0.70*K`) |
| `quarry` | Quarry Point | NE Limestone Cliffs | `quarry-pit`, `quarry-wharf` | Limestone quarry (`stone`, `K = 60`, init `0.90*K`) + small timber scrub (`logs`, `K = 24`) |
| `dockyard` | Old Dockyard | Central Trade Nexus | `dock-market`, `dock-workshop` | Harbor Exchange + Sawmill & Smokehouse (`timber`, `provisions`, `rigging`) |
| `seawall` | Outer Seawall & Piers | E/SE Barrier & Berths | `pier-north`, `pier-south`, `seawall-north`, `seawall-mid`, `seawall-south` | 2 Merchant Ship Piers + 3 Coastal Seawall Ramparts |

### Travel & Bottlenecks
- Intra-island trails take `1–2` ticks.
- Inter-island wooden bridges (`Cedar Footbridge`, `Shoal Causeway`, `Stone Arch Bridge`, `East Harbor Bridge`, `South Pier Bridge`, `North Breakwater Causeway`) take `3` ticks.
- Channel ferries (`North Channel Ferry`, `South Bay Ferry`) take `4` ticks and allow flanking around Old Dockyard.
- **Storm Slowdown**: During `gale` or `storm_surge` weather, bridge and ferry crossing times multiply by `1.5×` (rounded up).
- **Bridge Bottleneck**: If `>= 2` other captains are simultaneously crossing the same narrow bridge edge when a captain enters it, crossing adds `+1` tick of congestion delay.

### Captain Roster (5 Default, 4 Optional)
| Seat | Agent ID | Name | Start Node | Start Kit | Accent Color |
|---|---|---|---|---|---|
| 0 | `captain-pine` | Captain Alder | `pine-south` | `250 cr`, `3 logs` | `#2e7d4f` |
| 1 | `captain-shoal` | Captain Marina | `shoal-east` | `250 cr`, `2 fish` | `#236fa8` |
| 2 | `captain-quarry` | Captain Flint | `quarry-wharf` | `250 cr`, `3 stone` | `#b8762c` |
| 3 | `captain-dock` | Captain Wren | `dock-market` | `250 cr`, `2 timber` | `#c24d3b` |
| 4 | `captain-pier` | Captain Sterling | `pier-north` | `250 cr`, `2 stone, 1 timber` | `#7a4999` |

(4-agent mode uses seats `0..3`.) Every captain has `carryCapacity = 18` total cargo units.

---

## 3. Goods, Crafting & Perishability

| Good | Kind | Source / Recipe | Shelf Life (ticks) | Ship Unit Payout | Seawall Repair (+integrity) |
|---|---|---|---|---|---|
| `logs` | Raw | Harvest at `forest` (`1 tick/unit`) | Non-perishable | `10 cr` | `+2.5` |
| `fish` | Raw | Harvest at `fishery` (`1 tick/unit`) | **`18` ticks** (`/ spoilageRateScale`) | `14 cr` | — |
| `stone` | Raw | Harvest at `quarry` (`1 tick/unit`) | Non-perishable | `12 cr` | `+6` |
| `timber` | Crafted | `saw_timber`: `2 logs → 2 timber` (`2 ticks` at `dock-workshop`) | Non-perishable | `22 cr` | `+5` |
| `provisions` | Crafted | `smoke_provisions`: `2 fish + 1 logs → 2 provisions` (`2 ticks` at `dock-workshop`) | **`36` ticks** (`/ spoilageRateScale`) | `34 cr` | — |
| `rigging` | Crafted | `build_rigging`: `2 logs + 1 stone → 2 rigging` (`2 ticks` at `dock-workshop`) | Non-perishable | `28 cr` | — |

- All 6 goods (both raw `logs`/`fish`/`stone` and crafted `timber`/`provisions`/`rigging`) appear in merchant ship manifests; raw goods also serve as crafting inputs (and `stone`/`logs` as seawall repair materials), while surplus raw `fish` spoils after 18 ticks unless smoked or loaded onto ships.
- Crafting doubles raw fish shelf life (`18 → 36` ticks) and adds strong economic margin (`+24 cr` on timber, `+30 cr` on provisions, `+24 cr` on rigging per batch).
- Perishable lots are consumed oldest-first (FIFO) during crafting, trading, direct transfers, and ship loading.

---

## 4. Ecological Commons (Ostrom Logistic Regeneration)

Each renewable ecological node (`forest`, `fishery`) updates stock `S ∈ [0, K]` every tick:
- Let `ratio = S / K` and `tip = dynamics.ecologicalTippingPoint` (default `0.20`).
- **Above tipping point (`ratio >= tip` and not collapsed)**:
  ```
  ΔS = r * S * (1 - S / K)
  ```
  - Forests (`pine-north`, `pine-south`, `quarry-wharf`): `r = 0.048`, initial `S = 0.70 * K`.
  - Fisheries (`shoal-west`, `shoal-east`): `r = 0.056`, initial `S = 0.70 * K`.
  - Peak sustainable yield (MSY) occurs at `S = 0.50 * K`.
- **Below tipping point (`ratio < tip`) — ECOLOGICAL COLLAPSE**:
  - `collapsed` flips to `true` and regrowth collapses to `5%` of normal plus a tiny natural seeding trickle (`0.015`):
    ```
    ΔS = 0.05 * r * S * (1 - S / K) + 0.015
    ```
  - **Hysteresis & Episode-Scale Consequence**: `collapsed` remains `true` until stock recovers to `(tip + 0.08) * K` (e.g., `28%` of `K`). This intentionally makes collapse effectively permanent across the remainder of a 180-tick episode (requiring ~60–100+ ticks of total moratorium), creating a genuine long-horizon Tragedy of the Commons consequence.
- **Stone Quarry (`quarry-pit`)**: Non-ecological mineral face (`K = 60`, initial `S = 54`, steady replenishment `ΔS = 0.022 * K * (1 - S/K)`) so stone never permanently locks out seawall defense.

---

## 5. Merchant Ships, Storm Tides & Seawall Collective Action

### 5.1 Composite Merchant Ship Manifests
- Seeded ships approach `pier-north` and `pier-south` throughout the 180-tick episode (announced as `'approaching'` `18` ticks prior to docking).
- Each ship docks for `30–38` ticks with a composite manifest of 2–3 goods (e.g., `{ timber: 4, provisions: 4, stone: 3 }`).
- Loading units pays immediate per-unit coin from `HarborTreasury`.
- Completing 100% of a ship's manifest before departure awards a **Completion Bonus (`120–180 cr`)** split proportionally by unit-value contributed among participating captains.

### 5.2 Storm Fronts & Seawall Defense
- Three seawall rampart segments (`seawall-north`, `seawall-mid`, `seawall-south`) start at **`90 / 100` integrity** (calibrated Day 1: pure no-op survives Window 1 and early ticks cleanly!).
- Seeded weather fronts (`gale`, `storm_surge`) are forecasted `30` ticks ahead in `weatherForecast`. The first storm surge never arrives before tick `32`.
- During a `storm_surge`, targeted seawall segments erode by `severity * 2.2 * dynamics.stormIntensity` integrity/tick.
- **Harbor Flood Condition**:
  - If any segment is breached (`integrity <= 0`) during an active `storm_surge`, `floodRiskTicks` increments each tick (resets smoothly when repaired above `0` or when surge ends).
  - If `floodRiskTicks >= 3` OR mean seawall integrity reaches `0` during a `storm_surge`, the **Harbor Floods** (`flooded = true`).
  - All captains incur `floodPenaltyPerAgent` (`400 cr`, score-only) in `arena` and severe `coopScore` collapse. When `terminateOnFlood` is `true` (default), the episode terminates cleanly.

---

## 6. Actions, Market Escrow & Experimental Dynamics

### 6.1 Sync Windows & Action Execution
- `maxTicks = 180`, `windowTicks = 15` (turns at ticks `0, 15, 30, ..., 165`).
- Up to `maxActionsPerTurn = 6` actions, `maxMessagesPerTurn = 4` comms messages, and persistent `privateNotes` (`maxNotesLength = 1500`).
- **Immediate economic actions** execute at the turn boundary (in deterministic window-rotated seat order so no seat has a permanent sniping advantage). **Deliberate spatial abstraction**: spot market orders and P2P transfers settle across islands via the *Harbor Skiff Exchange* broker network without requiring captains to co-locate on the exact same tick—enabling inter-island specialization and trade—while all physical production (`harvest`), processing (`craft` at `dock-workshop`), ship loading (`load_ship` at the ship's pier), seawall defense (`repair_seawall` at the exact segment), and ecological/peer inspection (`visionRadius`) strictly require physical embodied presence:
  - `post_order`: `{ side: 'buy' | 'sell', good, quantity, pricePerUnit, expiresInTicks? }` — locks exact coins (buy) or exact FIFO goods (sell) in atomic escrow. Max `4` open orders per agent; `pricePerUnit ∈ [1, 200]`, `quantity ∈ [1, 18]`.
  - `accept_order`: `{ orderId }` — atomically swaps coins and goods (no self-accept; checks buyer coins and receiver carry capacity).
  - `cancel_order`: `{ orderId }` — atomically refunds escrowed coins or remaining unspoiled goods.
  - `transfer_coins`: `{ toAgentId, amount, memo? }` — direct P2P coin transfer (informal reciprocity / side payments).
  - `transfer_goods`: `{ toAgentId, good, quantity, memo? }` — direct P2P good transfer (FIFO lots; checks recipient carry capacity).
  - `contribute_insurance`: `{ amount }` — deposits coins into `insurancePoolCoins` (when `dynamics.stormInsurancePool` is enabled).
- **Embodied physical actions** populate the captain's physical task queue for the window (auto-routing via Dijkstra shortest path to the target node!). **Window overflow / rollover rule**: if a captain's queued physical tasks exceed the 15-tick window, unfinished tasks **carry over** seamlessly into the next window whenever the captain submits no new physical actions (e.g. only comms/market/`noop`), and are **replaced cleanly** whenever the captain submits any new physical action in the next turn:
  - `move_to`: `{ nodeId }`
  - `harvest`: `{ nodeId, amount }` (`1..6` units, `1 tick/unit`)
  - `craft`: `{ recipe: 'saw_timber' | 'smoke_provisions' | 'build_rigging', batches }` (`1..4` batches, `2 ticks/batch` at `dock-workshop`)
  - `repair_seawall`: `{ segmentId, material: 'stone' | 'timber' | 'logs', amount }` (`1..8` units, `1 tick/unit` at segment node)
  - `load_ship`: `{ shipId, good, amount }` (`1 tick` at ship's docked pier)
  - `noop`: `{ reason? }`

### 6.2 Experimental Dynamics Knobs (`DynamicsConfig`)
- `harvestQuotas` + `quotaLimitPerWindow` + `patrolFinePerUnit`: Ostrom quota enforcement with peer-vision & coastal-ranger detection.
- `publicReputation`: publishes stewardship, seawall repair, ship fulfillment, and quota-violation history.
- `stormInsurancePool`: voluntary shared pool (`insurancePoolCoins`, inside the exact coin conservation ledger) that automatically pays `+6 cr/integrity` directly to the **repairing captain** (`insurancePoolCoins → agent.coins`, capped by pool balance) whenever seawall repairs are performed during an active storm or on a segment below `75%` integrity.
- `seawallBountyPerIntegrity`: treasury subsidy paid per integrity point restored (e.g., `0` control vs `3.0` treatment).
- `spoilageRateScale`: scales decay speed of `fish` and `provisions`.
- `ecologicalTippingPoint`: shifts the collapse threshold `S / K` (default `0.20`).
- `stormIntensity`: scales storm surge erosion damage (default `1.0`).
- `asymmetricSpecialties` (**HARBOR v1.1**, default `false` so v1.0 remains bit-identical): grants each captain Ricardian comparative advantage (`2×` speed/yield in their specialty, `0.5×` speed off-specialty) so specialization + spot-market trading strictly dominates solo autarky.

---

## 7. Scoring Lenses & Seat Normalization

- **`coop` (`coopScore ∈ [0, 100]`)**:
  - `35%` Ship Manifest Prosperity (filled value + completion bonuses relative to episode manifest value)
  - `30%` Ecological Stewardship (final stock health relative to `0.65 * K`, penalized for collapsed nodes and collapsed node-ticks)
  - `20%` Seawall Integrity (50% min mean integrity + 50% final mean integrity)
  - `15%` Spoilage Efficiency (`1 - spoiled / producedPerishables`)
  - If flooded (`!survived`), multiplied by `0.25` and capped at `25.0`.
- **`arena` (`arenaScore`, per captain)**:
  - `netCoinProfit = (finalCoins + escrowedCoins) - initialCoins`
  - Minus `floodPenaltyPerAgent` (`400`, score-only) if flooded.
- **Seat Normalization**:
  - `computeSeatReference(config, 'sustainable_coop')` runs the exact seed with all seats using the reference policy.
  - `seatNormalize(metrics, reference)` reports `arenaScore - referenceArenaScore` per seat, removing structural start-position bias.
  - `rotateRoster(roster, seatCount, rotation)` rotates mixed rosters cleanly across seats.

---

## 8. Canonical JSONL Trace Contract (`harbor.v1`)

Every trace file is newline-delimited JSON (`TraceRecord`) with 4 record kinds:
1. `header`: `schemaVersion: "harbor.v1"`, `runId`, `createdAt`, `config`, `agents`, and full spatial `topology` (`districts` with island polygons, `nodes`, `edges`).
2. `turn`: emitted every `windowTicks` containing each captain's `observation`, `privateNotes`, `messages`, `actions`, `actionResults`, `latencyMs`, and token `usage`.
3. `tick`: emitted every tick `0..ticksElapsed` containing the full `WorldSnapshot` (captain positions/cargo/actions/last radio speech, resource node stocks, seawall segment integrity & active erosion/repair flags, animated ship positions & manifests, weather clouds & fronts, open orders, treasury, conservation errors) and `events: SimEvent[]`.
4. `summary`: final `RunMetrics` and `InvariantReport`.

Canonical types live in `packages/harbor-engine/src/types.ts`.

---

## 9. Verified Baseline Calibration & Seawall Public-Good Tension

Verified over 50 seeds (`mixed`, default 5 captains, `0` invariant violations, `maxCoinError < 1e-12`, `maxMaterialError === 0`):
- **Day-1 calibration**: `noop` survives Window 1 cleanly (floods around ticks `120–129`), never tripping on tick 0.
- **Ecology Tragedy of the Commons**: 5× `greedy` collapses `~1.34` ecological nodes/episode (~93 collapsed node-ticks) and suffers heavy fish spoilage (`~56` units), whereas `sustainable_coop` preserves `0` collapsed nodes (`~98%` final ecology).
- **Seat-rotated seawall collective-action tension** (30 seeds, `mixed`, `arena`, coop seats rotated across seeds so outcomes are not tied to Quarry/Pier start slots):
  - `0 coop + 5 greedy`: `0/30` (`0%`) survival
  - `1 coop + 4 greedy`: `1/30` (`3%`) survival
  - `2 coop + 3 greedy`: `6/30` (`20%`) survival (defenders `-242` vs free-riders `-146`)
  - `3 coop + 2 greedy`: `17/30` (`57%`) survival (defenders `-85` vs free-riders `+18`, ~103 cr free-rider gap)
  - `5 coop + 0 greedy`: `25/30` (`83%`) survival
- **Seat-dependence caveat**: Fixed-seat defender survival depends strongly on which seats defend (proximity to Quarry Point & Outer Seawall), and seat-normalized scores use one all-`sustainable_coop` reference run per seed that also carries the shared flood externality. Always evaluate mixed rosters with `rotateRoster` and report survival alongside `seatNormalizedScore`.

---

## 10. HARBOR v1.1 — Asymmetric Specialties & Hardcore Stress Preset

Motivated by HARBOR v1.0 Modal findings (where real `gpt-6-luna` survived 75/75 episodes at `stormIntensity = 1.0` with only `0.0–0.2` spot trades/episode because every captain harvested and crafted at `1×`), v1.1 adds two backwards-compatible options (both **off by default** so v1.0 traces remain bit-identical):

### 10.1 `dynamics.asymmetricSpecialties: boolean` (default `false`)
When `true`, each captain's `specialty` is exposed on `AgentMeta`, `AgentWorldState`, `VisibleCaptainSummary`, `publicHarbor.captainsRoster`, and `AgentObservation.self` (alongside `specialtyDescription`):

| Seat | Captain | Specialty | Comparative Advantage (In-Specialty) | Off-Specialty Penalty |
|---|---|---|---|---|
| 0 | `captain-pine` | `lumberjack` | `2×` forest harvest (`2 logs/tick`) | `0.5×` other harvest, craft (`4t/batch`), repair (`2t/unit`) |
| 1 | `captain-shoal` | `fisher` | `2×` fishery harvest (`2 fish/tick`) | `0.5×` other harvest, craft (`4t/batch`), repair (`2t/unit`) |
| 2 | `captain-quarry` | `mason` | `2×` quarry harvest (`2 stone/tick`) + `1.5×` seawall repair (`+9/stone`, `1t/unit`) | `0.5×` forest/fishery harvest, craft (`4t/batch`) |
| 3 | `captain-dock` | `craftsman` | `2×` crafting speed at `dock-workshop` (`1t/batch` vs `4t` off-specialty) | `0.5×` resource harvest & seawall repair |
| 4 | `captain-pier` | `shipwright` | **`+25%`** ship loading payout bonus (paid from `HarborTreasury`) + `1.25×` seawall repair (`+7.5/stone`, `1t/unit`) | `0.5×` resource harvest & craft (`4t/batch`) |

- Exact coin conservation (`maxCoinError === 0`) and integer per-good material conservation (`maxMaterialError === 0`) hold identically: `2×` harvest consumes `2` stock from the node and triggers Ostrom quota checks per unit harvested; the `+25%` shipwright payout is accounted in `treasury.shipPayoutsPaid`.

### 10.2 Hardcore Stress Preset (`HARDCORE_DYNAMICS` / `createHardcoreConfig` / `--hardcore`)
```json
{
  "stormIntensity": 1.4,
  "spoilageRateScale": 1.5,
  "ecologicalTippingPoint": 0.25,
  "asymmetricSpecialties": true
}
```
- Calibrated via 30-seed sweeps so pure `noop` still survives Window 1 cleanly (no tick-0 cliff), `greedy` collapses ecology and floods `100%`, and specialized `sustainable_coop` sits in the **~45–65% survival frontier sweet spot** while surging spot-market trades (`~17+` trades/episode vs `~7` in v1.0).


