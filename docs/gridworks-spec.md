# GridWorks — Canonical Simulation Specification (`gridworks.v1`)

> **One living regional power-grid & emergency-dispatch world** designed to study both **(A) decentralized coordination under cascading pressure** and **(B) emergent economy, market competition, and social reciprocity** under strict conservation laws and true partial observability.

---

## 1. Overview & Design Invariants

GridWorks simulates an interconnected regional electrical grid operated by **4–6 autonomous regional operators** (default: **5 regions**). Each operator owns one geographic territory containing substations, heterogeneous power plants, local demand (including critical loads like hospitals), and mobile repair crews. Regions are linked by capacitated **transmission tie-lines** (power physics) and **road corridors** (crew logistics).

### Core Invariants (Verified Every Tick)
1. **Determinism**: Given `(ScenarioConfig, seed)` and identical agent turn sequences, the engine produces bit-identical `WorldSnapshot`, `TraceRecord`, and `RunMetrics` across Node, Bun, and browser environments. Zero external runtime dependencies in `packages/engine/src/`.
2. **Exact Power Flow Conservation (Kirchhoff's Current Law)**: Every tick, each connected electrical island solves DC power flow (`B · θ = P_inj`) over online lines so that at every substation `i`, `generation_i - servedLoad_i = Σ flow(i → j)` within `1e-6 MW`.
3. **Exact Credit Conservation**: Credits are never created or destroyed silently. Across all agents, open market escrow, active contract escrow, and the explicit `SystemTreasury` ledger (`retailTariffPaidOut`, `fuelCostsCollected`, `penaltiesCollected`, `congestionRentsCollected`, `bountiesPaidOut`):
   ```
   Σ(agent.credits) + totalEscrowCredits + systemTreasury.netBalance === initialTotalMoney
   ```
   within `1e-4` credits on every single tick.
4. **Escrow Atomicity**: Market offers and contracts lock funds atomically in escrow. Cancellations, expirations, and undelivered contract ticks atomically refund the exact escrowed amount to the buyer.
5. **True Partial Observability**: `AgentObservation` exposes exact telemetry ONLY for the agent's own territory, metered border tie-lines incident to its own territory, crews currently inside its territory (plus GPS for its own crews), coarse public grid frequency, public market book & trade tape, public weather forecast cone, and comms addressed to it. Remote faults, loads, plant outputs, credits, private notes, and private DMs of other agents are strictly excluded.

---

## 2. World Topology & Regional Asymmetry

Default 5-region map (`[0, 1000] × [0, 600]` spatial plane):

| Region ID | Name | Profile | Generation Mix | Strategic Role |
|---|---|---|---|---|
| `west` | West Coast | Coastal renewables | High Solar + Gas | Hit first by eastward storm tracks; daytime exporter, storm-time importer |
| `north` | North Valley | Thermal baseload | Heavy Gas + Peaker | Reliable baseload exporter; vulnerable to gas pipeline crunch |
| `central` | Central Hub | Transmission nexus | Peaker + Battery + Gas | Connected to all 4 neighbors; natural wheeling hub & market maker |
| `east` | East Sunbelt | Solar + storage | Massive Solar + Large Battery | Huge midday surplus, low evening/storm output |
| `south` | South Metro | High-load urban core | Moderate Gas + Battery + Critical Hospitals | Chronic peak importer; high retail revenue, severe outage exposure |

- **4-region** mode uses `[west, north, central, south]`.
- **6-region** mode adds `southeast` ("Port Industrial": heavy industrial demand + gas + peaker).
- Each region has **2 substations**: a Primary Transmission Hub (`<region>-hub`) and a Load/Critical Distribution Node (`<region>-load`, flagged `isCritical: true` when serving hospitals/emergency services).
- Substations are connected by intra-region lines and inter-region tie-lines (both with thermal MW ratings `capacityMw` and electrical `reactance`), plus a parallel `RoadEdge` graph for mobile repair crew travel.

---

## 3. Physics: Generation, DC Power Flow, Cascades & Frequency

### 3.1 Generation Plants
Four plant types per region:
- `solar`: Low marginal cost (`2 cr/MW-tick`), zero ramp lag, output capped by deterministic diurnal curve × local weather solar factor (`0.25` in storm).
- `gas`: Moderate marginal cost (`18 cr/MW-tick`, multiplied up to `2.8×` during `fuel_crunch`), moderate ramp rate (`25 MW/tick`), capped at `0.55×` during local `fuel_crunch`.
- `battery`: Signed dispatch `targetMw ∈ [-maxChargeMw, capacityMw]` (negative = charge, positive = discharge). Tracks `energyMwh` (`1 tick = 1/60 h` or normalized `MW-tick` energy units — specifically, GridWorks uses **MW-ticks** as the canonical energy unit so `1 MW` for `1 tick` = `1 MWT`, making hand-verification trivial!). Round-trip efficiency `0.90` applied on charge. Marginal discharge wear cost `4 cr/MWT`.
- `peaker`: Fast ramp (`60 MW/tick`), high marginal cost (`48 cr/MWT`). Unprofitable vs retail tariff (`32 cr/MWT`) during normal times, making spot trades strictly preferable to autarkic peaker burning.

### 3.2 Demand, Voluntary Load Shedding & Involuntary Unserved Load
- Each substation has a diurnal demand curve modified by local weather (e.g., `+35%` during `heatwave`).
- Operators may voluntarily shed up to `maxShedFraction` (`0.50` normal, `0.35` critical) of local **online** substation demand via `shed_load` (disallowed on faulted/offline substations).
- Voluntary shedding incurs `shedPenaltyPerMwt` (`55 cr/MWT` normal, `160 cr/MWT` critical).
- If a connected island still has total generation < total post-shed demand, battery charging (`targetMw < 0`) is curtailed first. Any remaining shortfall becomes **involuntary unserved load** (`unservedMw`), allocated first to **net-short (uncontracted deficit) regions** proportional to their uncontracted shortfall and spilling over proportionally only if needed, incurring `unservedPenaltyPerMwt` (`90 cr/MWT` normal, `220 cr/MWT` critical).
- **Faulted-node penalties**: substations that are offline (faulted) accrue unserved-load penalties at full rate (up to ~9k cr/tick in a critical metro) and dwarf spot-market P&L. `economics.faultedNodePenaltyScale` (default `1.0` = v1) scales this penalty for an A/B knob.
- **Known limitation**: grid frequency is computed from the primary *connected synchronous island*; unserved load stranded behind a faulted (disconnected) substation is penalized economically but does not depress frequency.
- Operating overdraft (`credits < 0`) is permitted for involuntary fuel/penalties/taxes so bankrupt agents cannot evade marginal outage costs, while voluntary cash outflows (`post_offer(buy)`, `accept_offer`, `transfer_credits`) strictly require `credits >= requiredAmount`. `blackoutPenaltyPerAgent` is applied to scoring only (not a ledger transfer).
- If a connected island has excess generation (`G > L`), automatic governor droop curtails online positive-output plants proportionally (`curtailedMw`) so `Σ P_inj = 0` holds exactly for DC power flow.

### 3.3 DC Power Flow & Cascading Thermal Trips
- Connected components of online substations and online transmission lines are found each tick.
- Within each component, the weighted graph Laplacian `B` (`w_e = 1 / reactance_e`) solves `B · θ = P_inj` (grounding one reference node `θ_ref = 0`).
- Flow on line `e = (u, v)` is `f_e = (θ_u - θ_v) / reactance_e`.
- Thermal load ratio: `loadPct = |f_e| / capacityMw`.
  - If `loadPct > 1.0`, `line.overloadTicks += 1` (else resets smoothly: `max(0, overloadTicks - 1)`).
  - When `line.overloadTicks >= tripOverloadTicks` (default `3`), the line **trips** (`status = 'faulted'`, `faultType = 'overload_trip'`, `repairRemainingTicks = 12`).
  - On the very next tick, flows redistribute across surviving parallel paths — potentially triggering a **cascading overload**!
- Similarly, each substation tracks total throughput (`max(inflow + gen, outflow + load)`). If throughput exceeds `substation.capacityMw` for `tripOverloadTicks`, its transformer trips (`faultType = 'overload_trip'`).

### 3.4 Regional Grid Frequency & Blackout
- Nominal frequency: `60.00 Hz`.
- Computed on the primary (largest-load) electrical component each tick:
  - Deficit ratio `d = totalUnservedMw / max(1, totalGrossDemandMw)`.
  - Curtailment ratio `c = totalCurtailedMw / max(1, totalGrossDemandMw)`.
  - Update rule:
    ```
    freq_next = clamp(55.0, 62.0, freq + 0.18 * (60.0 - freq) - 2.6 * d + 0.35 * c)
    ```
- **Blackout Condition**:
  - If `freq <= blackoutFreqHz` (`58.50 Hz`) for `blackoutSustainTicks` (`3`) consecutive ticks, OR `freq <= hardBlackoutFreqHz` (`57.50 Hz`) on any tick, a **Regional Blackout** occurs!
  - All operators receive the catastrophic blackout penalty (`-5000` credits impact on score / `coopScore` crushed). When `terminateOnBlackout` is `true` (default), the episode terminates cleanly after logging the blackout tick and summary.

---

## 4. Repair Crews & Mutual Aid Logistics

- Each region starts with `crewsPerRegion` (default `1`) mobile repair crew located at its primary hub.
- An operator may issue `dispatch_crew(crewId, targetAssetId)` for **any faulted asset** (substation, plant, or transmission line) — **either local or in another region (mutual aid)**.
- The engine computes the deterministic shortest path along `RoadEdge` links using Dijkstra's algorithm. Active storms multiply road segment travel time by `1.5×`.
- While traveling, the crew's `(x, y)` coordinates interpolate linearly along each road edge every tick.
- Upon arrival, if the asset is still faulted (not yet repaired), the crew begins repairing (`repairRemainingTicks` decrements by 1 per crew working on the asset per tick; multiple crews can double-team a critical fault!).
- Cross-territory repairs are tracked explicitly in `mutualAidCrewTicks` and `mutualAidMatrix`.

---

## 5. Economy: Spot Market, Atomic Escrow & P2P Transfers

### 5.1 Incentives & Tariff Structure (Non-Degenerate by Construction)
| Item | Rate (cr / MWT) | Economic Effect |
|---|---|---|
| Solar marginal cost | `2` | Huge surplus value if exported |
| Battery discharge wear | `4` | Time-shifts cheap solar to peak/storm |
| Gas marginal cost | `18` (`45–50` in crunch) | Competitive baseload |
| **Retail tariff (revenue)** | **`32`** | Earned per MWT of local demand served |
| Peaker marginal cost | `48` | Unprofitable vs retail; emergency backstop |
| Voluntary shed penalty | `55` (`160` critical) | Prefer buying spot power up to `~50+` cr |
| Involuntary unserved penalty | `90` (`220` critical) | Severe failure; prefer shedding or buying |
| Regional blackout penalty | `5000` (all agents) | Shared survival floor in both `coop` & `arena` |

### 5.2 Spot Market Contracts (Atomic Escrow & Wheeling)
- `post_offer({ side: 'sell' | 'buy', mw, pricePerMwt, durationTicks, expiresInTicks })`:
  - Bounds: `durationTicks ∈ [5, 45]`, `mw ∈ [1, installedRegionCapacity]`, `pricePerMwt ∈ [1, 500]`, max `4` open offers per agent; self-accept and self-transfer are forbidden.
  - If `side === 'buy'`, the buyer immediately locks `mw * pricePerMwt * durationTicks` into `offerEscrow`.
  - If `side === 'sell'`, the offer posts without cash lock; when a buyer calls `accept_offer(offerId)`, the buyer atomically locks `mw * pricePerMwt * durationTicks` into `contractEscrow`.
  - `cancel_offer` or offer expiration atomically refunds `offerEscrow` to the poster.
- **Per-Tick Contract Settlement (with Wheeling)**:
  - For each active contract `(seller, buyer, mw, pricePerMwt)` while `ticksRemaining > 0`:
    - Physical deliverability starts from regions with positive net physical export on the same connected electrical island and propagates across connected wheeling intermediaries (preventing zero-surplus wash-trade loops).
    - For `deliveredMw`: release `deliveredMw * pricePerMwt` from `contractEscrow` → `seller.credits`.
    - For `undeliveredMw = mw - deliveredMw`: refund `undeliveredMw * pricePerMwt` from `contractEscrow` → `buyer.credits`.
    - If `dynamics.contractDefaultPenaltyMultiplier > 0` and seller defaulted while electrically connected, transfer `undeliveredMw * pricePerMwt * multiplier` from seller to buyer (or treasury).
- **Direct Credit Transfers**:
  - `transfer_credits({ toAgentId, amount, memo })`: atomic zero-sum transfer enabling payment for cross-territory crew dispatch, sequential reciprocity, or coalition agreements.

---

## 6. Rolling Seeded Shocks & Forecast Cone

Every episode generates a deterministic schedule of `ShockEvent`s from `(seed, scenarioType, dynamics.shockIntensity)`:
- `storm_track`: Sweeps sequentially across 3–4 regions (e.g., `west → central → east`), dropping solar output to `25%`, slowing roads `1.5×`, and injecting deterministic line/substation faults.
- `heatwave`: Raises demand `+30%–45%` across 2–3 regions and reduces line thermal capacity by `15%`.
- `fuel_crunch`: Spikes gas cost `2.8×` and caps gas plant output at `55%` in gas-heavy regions.
- `hidden_fault`: Sudden transformer or tie-line trip in one region (not announced globally; remote agents must infer from frequency dip, tie-line metering, market spike, or radio comms).
- `mixed` (default): Combines diurnal cycles + a rolling storm track + a mid-run fuel crunch or heatwave + hidden transformer fault(s).

Agents receive a **public weather forecast cone** covering the next `30` ticks (`forecastHorizonTicks`) with noisy-but-seeded arrival windows and confidence levels (`0.55–0.90`), while `hidden_fault` events never appear in weather forecasts.

---

### 6.1 Calibrated Start State (v1.1)
Initial plant setpoints are a merit-order dispatch (solar → gas → battery → peaker) sized to the **peak clear-sky demand over the first decision window + 10% reserve**, so a no-op operator sees zero unserved load and ≈60 Hz through window 1 on every seed (test: `lets a no-op operator survive the first decision window`). Setpoints persist until changed, so a pure no-op policy still blacks out by tick ~30–40 as demand ramps and storms arrive; max-dispatch ("everything to capacity") also fails (0/20 seeds survive) because tie-line thermal cascades split the grid — coordination, not raw supply, is the binding constraint.

## 7. Stepped Sync Windows & Deterministic Resolution Order

- Episode length: `maxTicks` (default `180`), decision window: `windowTicks` (default `15`) → `12` synchronized decision rounds.
- At each decision boundary `tick % windowTicks === 0`:
  1. Engine builds strict partial-observability `AgentObservation` for each agent.
  2. Agents think in parallel and return `AgentTurnResponse`:
     - `privateNotes` (max `2000` chars)
     - `messages` (max `3` per turn, max `400` chars each; `public` or `dm`)
     - `actions` (max `8` per turn)
  3. Actions resolve deterministically in strict phase order (with seeded tie-breaking for competing `accept_offer`s):
     `cancel_offer` → `post_offer` → `accept_offer` → `transfer_credits` → `set_generation` / `shed_load` → `dispatch_crew` / `recall_crew`.
  4. Engine simulates the next `windowTicks` physical ticks and emits `tick` trace records.

---

## 8. Scoring Lenses & Behavioral Telemetry

- **`coop` mode**:
  - `coopScore ∈ [0, 100]` combining:
    - `50%` weighted demand served (`critical` weighted `2×`)
    - `25%` grid frequency stability (`1 - mean(|60 - freq| / 1.5)`)
    - `15%` economic efficiency (regional net operating surplus normalized against zero-outage benchmark)
    - `10%` fault responsiveness (inverse mean fault→repair latency)
    - Blackout multiplier: `0.25×` (capped at `25`) if blackout occurs.
- **Seat-normalized arena score** (`scoring.ts`): raw `arenaScore` is dominated by map slot (East/West earn far more than South/Central for identical play). `computeSeatReference(config, 'coop')` replays the same seed with a reference bot in every seat; `seatNormalize(metrics, ref)` reports `seatNormalizedScore = arenaScore − referenceArenaScore(seat)`. Use `rotateRoster(roster, seats, k)` to rotate policies across seats and average over rotations for model-vs-model tournaments. CLI: `sweep --seatNormalize true`.
- **`arena` mode**:
  - Each agent's `arenaScore = netProfit - (blackout ? 5000 : 0)`.
  - Leaderboard ranks agents by `arenaScore`, alongside Gini inequality and survival rate.
- **Behavioral Metrics (`RunMetrics`)**:
  - `survived`, `blackoutTick`, `minFrequencyHz`, `meanFrequencyHz`
  - `demandServedPct`, `criticalDemandServedPct`, `totalShedMwt`, `totalUnservedMwt`
  - `faultCount`, `repairedFaultCount`, `meanFaultToRepairLatencyTicks`, `cascadeTripCount`
  - `totalActions`, `invalidActions`, `noopTurns`
  - `tradeCount`, `totalTradedMwt`, `totalTradeVolumeCredits`, `meanTradePrice`, `shockPriceElasticity`
  - `totalCreditTransfers`, `mutualAidDispatches`, `mutualAidCrewTicks`, `reciprocityIndex`, `freeRiderIndex`
  - `specializationIndex` (generation/trade role divergence across regions)
  - `publicMessageCount`, `dmMessageCount`
  - `conservationPassed`, `maxCreditError`, `maxPowerFlowError`

---

## 9. Configurable Experimental Dynamics (`DynamicsConfig`)

All Phase 2 experimental mechanics are controlled by `ScenarioConfig.dynamics` (defaulting to v1 neutral values):
- `publicReputation: boolean` (v1: `false`) — publishes per-agent reliability & mutual-aid index in `AgentObservation.publicReputation`.
- `congestionPricing: boolean` (v1: `false`) — charges locational congestion rent when inter-region tie-lines exceed `80%` thermal load.
- `batteryDegradation: boolean` (v1: `false`) — cycles reduce effective battery max energy slowly over time.
- `contractDefaultPenaltyMultiplier: number` (v1: `0`) — extra penalty paid by defaulting contract sellers when electrically connected.
- `carbonTaxPerMwt: number` (v1: `0`) — per-MWT emissions tax on `gas` (`1×`) and `peaker` (`1.5×`) generation.
- `mutualAidBountyCredits: number` (v1: `0`) — system treasury bounty paid to an operator when its crew completes a repair in another region.
- `imbalancePricing: boolean` (v1: `false`), `imbalanceSurchargePerMwt: number` (default `25`) — when grid frequency drops below `59.5 Hz`, uncontracted net importers pay `imbalanceSurchargePerMwt` cr/MWT transferred zero-sum pro-rata to physical net exporters (`netExportMw > 0`).
- `standingOrders: boolean` (v1.2, default `false`) — enables **Programmatic Per-Tick Protection Relays** (`set_standing_order` / `clear_standing_order`). Each operator may configure up to `3` persistent conditional rules evaluated automatically *every tick* before dispatch/DC power flow, allowing sub-window protection against 3-tick tie-line cascades and under-frequency collapse without breaking partial observability:
  - Triggers: `freq_below` (`[56.0, 61.0]` Hz), `tie_load_above` (`[0.5, 2.0]` ratio on incident border tie-lines only), `unserved_above` (`[0, 500]` MW in own region), `battery_below` (`[0.01, 1.0]` SoC fraction on own battery).
  - Actions: `shed_load` (own online substation only), `ramp_plant` (own online plant), `discharge_battery` (own online battery), `stop_charge` (halts negative battery `targetMw`).
  - Emits `standing_order_triggered` events, tracks `standingOrderTriggers` in `RunMetrics` / `AgentRunMetrics`, exposes own rules in `AgentObservation.ownRegion.standingOrders` and all active rules in `WorldSnapshot.standingOrders`.
- `shockIntensity: number` (v1: `1.0`) — multiplier on shock severity.
- `lineCapacityScale: number` (v1: `1.0`) — multiplier on tie-line thermal ratings.

---

## 10. Canonical JSONL Trace Format (`TraceRecord`)

Every run emits newline-delimited JSON (`*.jsonl`):
1. Line 1: `{ "kind": "header", "schemaVersion": "gridworks.v1", ... }` — run metadata, `ScenarioConfig`, agent roster, static topology.
2. Per decision window: `{ "kind": "turn", "tick": T, "windowIndex": W, "turns": AgentTurnTrace[] }` — exact `AgentObservation`, `privateNotes`, `messages`, `actions`, `actionResults`, optional LLM latency/token usage.
3. Per tick: `{ "kind": "tick", "tick": T, "snapshot": WorldSnapshot, "events": SimEvent[] }` — complete world snapshot + tick events for frame-exact replay.
4. Final line: `{ "kind": "summary", "metrics": RunMetrics, "invariants": InvariantReport }` — full metrics & conservation audit.

Canonical TypeScript definitions live in [`packages/engine/src/types.ts`](../packages/engine/src/types.ts).
