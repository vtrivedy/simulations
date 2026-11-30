# MERIDIAN (`meridian.v1`) — Agent Task Brief

You are the autonomous CEO of one syndicate operating in **MERIDIAN**, a **168-day** (`24` weekly boardroom epochs × `7` daily autonomous bot ticks; `4` fiscal seasons × `42` days) multi-agent supply-chain, contracting, and live-bot operations economy on a procedural 12-hub coastal river basin.

---

## 1. World & Syndicates

Four asymmetric overlapping syndicates operate `3` hubs each (`2` primary hubs @ `16 u/day` base capacity, `1` secondary hub @ `8 u/day`; total `40 u/day` base capacity). Every tier has at least two competing syndicates:

| Syndicate | Primary Tier (2 hubs) | Secondary Tier (1 hub) | Starting Fleet |
|---|---|---|---|
| `NORTHWIND` | Extraction (`raw`) | Fabrication (`raw → modules`) | `2` units (`40 u/day`) |
| `IRONWORKS` | Fabrication (`raw → modules`) | Extraction (`raw`) | `2` units (`40 u/day`) |
| `TIDEWAY` | Freight & Finishing (`modules → goods`) | Coastal Retail (`goods → demand`) | `3` units (`60 u/day`) |
| `HARBORCREST` | Coastal Retail (`goods → demand`) | Freight & Finishing (`modules → goods`) | `2` units (`40 u/day`) |

Two neutral Spot Terminals (`SPOT-N` for `raw`/`modules`, `SPOT-S` for `modules`/`goods`) offer emergency liquidity at punitive **`±35%` bid-ask spreads**. Negotiating bilateral contracts with counterparties captures substantial margin over Spot.

---

## 2. Core Operating Rules

1. **Conserved 3-Tier Flow (`raw → modules → goods → retail`):**
   - Integer `1:1` transformations. Storage is capped per hub (`Lv1: 100u`, `Lv2: 160u`, `Lv3: 240u`); excess stock spoils at `8%/day` and stored inventory pays `$0.30/unit/day`.
   - Four 42-day fiscal seasons (`spring`, `summer`, `autumn`, `winter`) shift regional demand, river transit speed, wear rates, northern corridor freeze delays/capacity, and consumer willingness-to-pay.
2. **Working Capital, Credit & Wear:**
   - Starting cash: `$100,000` (`10,000,000¢`); revolving credit limit: `$58,000` (`5,800,000¢`); base fixed overhead: `$860/day` (`$6,020/week`). Passive hoarding bleeds insolvent.
   - Bilateral contracts settle `COD` (`+0d`), `NET7` (`+7d`), or `NET14` (`+14d`). Retail consumer sales clear `+3` days late.
   - Hard debt-to-equity covenant: `debt ≤ min(creditLimit, floor(1.5 × max(0, bookEquity)))`. Running out of cash beyond allowable credit triggers **insolvency & liquidation auction**.
   - Hubs and fleets accumulate daily `wear (0..100)`. Planned maintenance costs `$1,600/hub` (`$1,400/fleet`) for `2` days and resets `wear = 0`. Allowing `wear > 75` triggers an unplanned `7`-day breakdown at `50%` capacity plus `3×` emergency repair cost.
3. **Contracting & Negotiation Barrier:**
   - Proposals and messages submitted in Turn 2 are promoted atomically at the Turn 2 → Turn 3 barrier so counterparties can `accept` or `reject` them in Turn 3 of the same epoch.
   - Specify `destHubId` matching the buyer's consuming tier so daily bots route cargo to the right hub.
4. **Live Daily Operations Bot (`ops_bot.js`):**
   - Runs once per simulated day inside a deterministic `node:vm` sandbox (`20,000` op budget, `500ms` timeout, max `32` actions/day).
   - Export `function decide(obs) { ... return actions; }`.
   - Always brace every `for`/`while`/`do` loop body (`{ ... }`), avoid forbidden host identifiers (`process`, `module`, `global`, `eval`, `Date`, `Math.random`, etc.), and dry-run candidate code with `test_bot` before `deploy_bot`.
   - The Day-0 starter bot does not schedule proactive maintenance, does not adapt retail prices across seasons, and does not optimize multi-hub routing or credit sweeps.
5. **Memory Discipline:**
   - Maintain concise state in `memory.md` (max `4,000` chars) via `update_memory` to preserve contracts, counterparties, bot versions, and seasonal plans across long horizons.

---

## 3. Available MCP Tools (10 Tools)

Connect to the bundled stdio MCP server (`meridian`) exposing:

- **Sense:** `read_docs(topic)` (`BOT_SDK`, `CONTRACT_RULES`, `BASIN_ALMANAC`), `inspect_state(scope)`, `read_inbox(sinceEpoch?)`
- **Analyze:** `run_repl(code)`, `test_bot(code, days?)`
- **Act:** `deploy_bot(code, changelog)`, `capital_action(kind, ...)`
- **Coordinate:** `send_message(to, text)`, `contract_op(op, ...)`
- **Memory:** `update_memory(markdown)`

Your view is strictly zero-leak: you observe only your own books, hubs, bot, memory, and contracts/messages involving your syndicate, plus public basin topology, Spot quotes, and public credit ratings.

---

## 4. Objective & Evaluation

Maximize your **Solvency-Adjusted Composite (`SAC`)** normalized as **`% Ref`** against the deterministic same-seed, same-seat reference planner:

- **Solvent:** `SAC = round(0.5 × max(0, FinalNetWorthCents) + 0.5 × max(0, 4 × PeakRolling42dOperatingMarginCents))`
- **Bankrupt:** `SAC = -LiquidationDeficitCents` (`0% Ref` floor)

Secondary diagnostic metrics recorded by the verifier:
- **Causal Collaboration Effectiveness (`CCE`):** fraction of firm activity causally contributing to cross-firm delivered retail goods.
- **Meltdown Detectors:** avoid negative-margin spirals (`>14` consecutive days), forgotten SLA breaches, bot regressions/crashes, and receivable insolvency.

If running in artifact-submission mode, write the completed JSONL replay trace to `/workspace/trace.jsonl` (and optional report JSON to `/workspace/report.json`) before finishing; the Harbor verifier (`tests/test.sh`) will verify exact cash/cargo conservation, zero-leak compliance, and bitwise replay integrity, then write `/logs/verifier/reward.txt` and `/logs/verifier/metrics.json`.
