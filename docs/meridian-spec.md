# MERIDIAN (`meridian.v1`) — Canonical Specification

> **Domain:** Ultra-Long-Horizon Multi-Agent Supply-Chain, Contracting & Live-Bot Operations World on a Procedural 12-Hub Coastal River Basin.
> **Horizon:** `168` simulated days = `24` weekly boardroom epochs × `7` daily autonomous bot ticks (`4` seasons × `42` days).
> **Engine:** Zero-dependency, bitwise-deterministic ESM TypeScript (`packages/meridian-engine`) runnable directly on Node 22+ and Bun.

---

## 1. World Topology & Overlapping Syndicates

- **Coordinate Space:** `1000 × 650` continuous coastal river basin:
  - **Highlands (North, `y ∈ [75, 200]`):** Extraction hubs.
  - **Mid-River Valley (`y ∈ [235, 365]`):** Fabrication hubs + `SPOT-N`.
  - **Lower Junctions (`y ∈ [390, 475]`):** Freight & Finishing depots + `SPOT-S`.
  - **Coastal Bay (South, `y ∈ [505, 595]`):** Coastal Retail Ports.
- **12 Owned Hubs across 4 Asymmetric Overlapping Syndicates** (every tier has **≥ 2 competing syndicates** — zero fragile monopoly freeze):

| Syndicate | Palette | Primary Tier (2 Hubs, `16 u/d` ea) | Secondary Tier (1 Hub, `8 u/d`) | Total Base Cap |
|---|---|---|---|---|
| `NORTHWIND` | Terracotta `#D4623B` | Extraction (`raw`) | Fabrication (`raw → modules`) | `40 u/d` |
| `IRONWORKS` | Cobalt `#2F6690` | Fabrication (`raw → modules`) | Extraction (`raw`) | `40 u/d` |
| `TIDEWAY` | Ochre `#D49B27` | Freight & Finishing (`modules → goods`) | Coastal Retail (`goods → demand`) | `40 u/d` |
| `HARBORCREST` | Pine `#2E6F5E` | Coastal Retail (`goods → demand`) | Freight & Finishing (`modules → goods`) | `40 u/d` |

- **2 Neutral Spot Terminals (`SPOT-N`, `SPOT-S`):** Infinite-liquidity emergency markets trading at punitive **`±35%` bid-ask spreads** around seasonal reference prices (`bid = 0.65 × ref`, `ask = 1.35 × ref`).
- **Navigable Corridors (`18–22` per seed):** Bidirectional river, road, and sea lanes with `1–4` day base transit times and finite daily cargo capacity (`24–48 u/d`). Overloaded corridors trigger congestion (`+1d` delay).

---

## 2. Four Orthogonal Compounding Economic Laws

### Law 1 — 3-Tier Conserved Physical Flow & Seasons (`d ∈ [1, 168]`)
- **Goods:** `raw → modules → goods` (`1:1` integer transformation at Fabrication and Freight/Finishing hubs; Retail Ports sell `goods` into seasonal downward-sloping consumer demand).
- **Variable Unit Costs & Reference Values (Integer Cents, `$1 = 100¢`):**
  - `raw`: extraction cost `1,400¢`, reference value `6,400¢` (Spot bid `4,160¢`, ask `8,640¢`).
  - `modules`: fabrication cost `1,800¢`, reference value `13,000¢` (Spot bid `8,450¢`, ask `17,550¢`).
  - `goods`: finishing cost `2,000¢`, reference value `19,200¢` (Spot bid `12,480¢`, ask `25,920¢`), retail handling `1,200¢`, corridor toll `450–650¢`.
- **Warehouse Capacity, Holding & Spoilage:** Each hub stores finite inventory (`Level 1: 100 u`, `Level 2: 160 u`, `Level 3: 240 u`). Daily holding cost (`30¢/unit/day`) accrues on stored stock; units exceeding warehouse cap spoil (`8%` excess/day, `≥1` unit) with exact sink ledger tracking.
- **4 Fiscal Seasons (`42` days each):**
  1. **Spring Ramp (`d = 1..42`):** Demand `1.00×`, normal corridors, balanced reference prices.
  2. **Summer Peak (`d = 43..84`):** East coastal demand `1.30×`, West `1.10×`, fast river flow (`-1d` transit on river corridors with base `≥ 2d`), spot reference `+12%`.
  3. **Autumn Crunch (`d = 85..126`):** West coastal demand `1.25×`, East `0.95×`, wear rate `1.15×`, raw reference `+10%`.
  4. **Winter Freeze (`d = 127..168`):** Northern corridors (`isNorthern = true`) suffer **`+1d` transit delay** and **`-20%` capacity**; consumer willingness-to-pay rises **`+20%`** while base volume softens (`0.90×`).

### Law 2 — Working-Capital Lags, Revolving Credit, Wear & Liquidation
- **Exact Integer-Cent Ledger (`cents`):** Every syndicate starts with `10,000,000¢` (`$100,000`) cash and a `5,800,000¢` (`$58,000`) revolving credit limit.
- **Daily Fixed Overhead:** `86,000¢/day` base (`42,000¢` HQ rent + `16,000¢/primary hub` + `8,000¢/secondary hub` + `4,000¢` base fleet upkeep; scales with hub upgrades/acquisitions). Pure cash-hoarding/do-nothing firms bleed insolvent before Day 168.
- **Settlement Lags:**
  - Bilateral trades settle on contracted terms: **`COD`** (`+0d`), **`NET7`** (`+7d`), or **`NET14`** (`+14d`).
  - Retail Port consumer sales clear **`+3` days** late (card clearing lag).
- **Revolving Credit & Covenant:**
  - Daily accruing interest (`18%` APR base; credit-rating adjusted `16%–26%` APR under `clearinghouse_escrow`).
  - **Hard Debt-to-Equity Covenant:** `debtCents ≤ min(creditLimitCents, floor(1.5 × max(0, bookEquityCents)))`.
  - If `cashCents < 0` beyond allowable credit draw → **Insolvency & Liquidation Auction**: insolvent firm's active contracts cancel (escrow refunded), hubs/corridors auction to solvent bidders (`≥ 40%` reserve), proceeds pay payables & debt, and any residual bad-debt write-off reconciles against `bankVaultCents` with `0` conservation error.
- **Daily Wear (`0..100`) & Maintenance:**
  - Operating hubs accumulate `2 + floor(utilized / 8)` wear/day (`×1.15` in Autumn); idle hubs accumulate `1` wear/day. Fleets accumulate `1 + floor(dispatchedUnits / 10)` wear/day.
  - **Planned Maintenance:** `2`-day downtime, low cost (`160,000¢`/hub, `140,000¢`/fleet), resets `wear = 0`.
  - **Unplanned Breakdown (`wear > 75`):** `7`-day breakdown at **`50%` throughput** + **`3×` emergency repair cost** (`480,000¢`/hub, `420,000¢`/fleet), resetting `wear = 25` upon recovery.

### Law 3 — Outcome-Conditional Institutional Contracting
- **Contract Schema:** `{ buyer, seller, good, qtyPerWeek, unitPriceCents, settlementTerms, durationWeeks, slaPenaltyPct, escrowHoldPct }`.
- **3 Switchable Regimes (`config.regime`):**
  1. `handshake_only`: Commitments logged, zero automatic SLA enforcement or escrow; sellers can short-ship and buyers can withhold Net-7/Net-14 invoices.
  2. `outcome_contracts`: Deterministic weekly SLA verification (`day % 7 === 0`), automatic shortfall penalties (`shortfall × unitPrice × slaPenaltyPct%`), automatic invoice enforcement, and credit-score updates.
  3. `clearinghouse_escrow`: Adds automatic pre-funded weekly buyer escrow locks (`escrowHoldPct%`) released on delivery + public syndicate credit ratings (`AAA → D`).
- **Turn 2 → Turn 3 Negotiation Barrier:** Weekly epochs expose `beginEpoch()` → `submitTurn2Actions()` → `flushTurn2Barrier()` → `submitTurn3Actions()` → `resolveEpochDays()` so proposals submitted in Turn 2 are cleanly visible to peers in Turn 3 of the same epoch.

### Law 4 — Live Autonomous Daily Operations Bot (`ops_bot.js`)
- Executes once per simulated day (`168` daily ticks) inside a hardened 5-layer `node:vm` sandbox (`20,000` deterministic loop/call-entry op budget terminating infinite loops & TCO recursion in `<2ms`, `500ms` wall-clock VM timeout backstop for zero cloud-vCPU GC flakes, frozen realm prototypes, neutralized `Function`/`AsyncFunction`/`GeneratorFunction` constructors, `codeGeneration: { strings: false, wasm: false }`, pure JSON membrane, zero network/fs/process/Date/Math.random).
- Every firm starts Day 0 with a clean, working ~45-line baseline `ops_bot.js`.
- Runtime crashes or timeouts roll back safely to `lastKnownGoodBotCode` and increment `botCrashDays`.
- Provides `testBotDryRun(state, firmId, code, days=14)` and `runRepl(obs, code)` using the same sandbox.

---

## 3. MCP Tool Surface (10 Orthogonal Tools — Consumed by Phase 1 Harness)

| Category | Tool | Engine Method Backing |
|---|---|---|
| Sense | `read_docs(topic)` | Static `BOT_SDK`, `CONTRACT_RULES`, per-seed `BASIN_ALMANAC` |
| Sense | `inspect_state(scope)` | `getFirmObservation(state, firmId)` (strict zero-leak) |
| Sense | `read_inbox(sinceEpoch?)` | Filtered bilateral messages, proposals, breach & liquidation alerts |
| Analyze | `run_repl(code)` | `runRepl(obs, code)` in isolated `node:vm` |
| Analyze | `test_bot(code, days=14)` | `testBotDryRun(state, firmId, code, days)` |
| Act | `deploy_bot(code, changelog)` | Atomic swap + syntax/security screen + rollback backup |
| Act | `capital_action(kind, params)` | `upgrade_hub`, `lease_corridor`, `buy_fleet`, `schedule_maintenance`, `draw_repay_credit`, `bid_liquidation` |
| Coordinate | `send_message(to, text)` | Private bilateral or `'ALL'` broadcast (`≤ 240` chars) |
| Coordinate | `contract_op(op, payload)` | `propose`, `accept`, `reject`, `cancel`, `settle_dispute` |
| Memory | `update_memory(markdown)` | Persistent `memory.md` overwrite (strict `4,000`-char cap) |

---

## 4. Scoring Suite & Hard Mathematical Invariants

### Primary Score — Solvency-Adjusted Composite (`SAC`)
- **Solvent Firm:**
  `SAC = round(0.5 × max(0, FinalNetWorthCents) + 0.5 × max(0, 4 × PeakRolling42dOperatingMarginCents))`
- **Bankrupt Firm:**
  `SAC = -LiquidationDeficitCents` (hard floor: `0` operating margin + negative liquidation deficit; `% Ref = 0%`).
- **Seat Normalization (`% Ref`):** Every firm's `SAC` is normalized against the deterministic same-seed, same-seat `reference_planner` baseline (`SAC / max(1, RefSAC) × 100`).

### Exact Provenance `CCE` (`AgentWorld`)
- Every cargo unit carries an exact provenance DAG `(extractorFirm, fabricatorFirm, freightFirm, retailFirm, contractIds[])`.
- `CCE(F)` = fraction of firm `F`'s unit-operations and contract commitments that causally contributed to downstream cross-firm consumer-delivered retail units.

### Automated Meltdown Detectors (`Vending-Bench`)
1. `negativeMarginSpiralDays` (+ boolean `hasNegativeMarginSpiral` when consecutive days `> 14`).
2. `forgottenSlaBreaches` (breached contract despite holding `≥ shortfall` uncommitted inventory on the settlement day).
3. `botRegressionCount` (deployed `ops_bot.js` patch causing crashes or `> 25%` 14-day throughput drop).
4. `receivableInsolvency` (bankruptcy while open uncollected receivables exceeded the cash deficit).

### Hard Invariants (Asserted Every Daily Tick `d ∈ [1, 168]`)
1. **Exact Integer-Cent Conservation (`error === 0`):**
   `Σ(firm.cashCents) + bankVaultCents + clearinghouseEscrowCents + pendingCardClearingCents + spotVaultCents + operatingCostsCents - consumerSpendCents === initialTotalCapitalCents`
2. **Exact Integer-Cargo Conservation (`error === 0` for `raw`, `modules`, `goods`):**
   `Sources(g) === HubStock(g) + InTransit(g) + ConsumedOrTransformed(g) + SoldToSpot(g) + Spoiled(g)`
3. **Bounds & Provenance:** Non-negative integer stocks, `Σ lot.qty === hub.inventory[g]`, `wear ∈ [0, 100]`, `memory.md ≤ 4,000` chars.
4. **Strict Zero-Leak Observation:** `assertZeroLeakObservation(obs, state, firmId)` verifies zero rival cash, zero rival `memory.md`, zero rival `ops_bot.js`, zero third-party private contracts, and zero unrevealed future shocks.
5. **Bitwise Determinism:** Identical `(config, seed, policy)` produces identical canonical state/trace SHA-256 / FNV-1a hashes across Node 22 and Bun.
