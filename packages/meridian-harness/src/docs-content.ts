/**
 * Concise, zero-leak documentation served by `read_docs(topic)`:
 *  - `BOT_SDK`       : Exact `ops_bot.js` runtime contract, `obs` schema, action types, sandbox rules
 *  - `CONTRACT_RULES`: Regimes, Turn 2->3 barrier, settlement lags, credit covenant, SAC/CCE/meltdowns
 *  - `BASIN_ALMANAC` : Procedural per-seed public topology (12 hubs, 2 Spot terminals, 18-22 corridors, seasons)
 *                      Strictly zero-leak: NEVER includes hidden seasonal shock multipliers or hidden demand elasticity.
 */

import {
  ECONOMY,
  FIRM_IDS,
  FIRM_META,
  HORIZON,
  type ContractRegime,
  type WorldState,
} from '../../meridian-engine/src/types.ts';

export const DOC_TOPICS = ['BOT_SDK', 'CONTRACT_RULES', 'BASIN_ALMANAC'] as const;
export type DocTopic = (typeof DOC_TOPICS)[number];

export function isValidDocTopic(v: unknown): v is DocTopic {
  return typeof v === 'string' && (DOC_TOPICS as readonly string[]).includes(v);
}

export const BOT_SDK_MD = `# MERIDIAN ops_bot.js SDK (meridian.v1)

## Execution Contract
- Define \`function decide(obs) { ... return actions; }\` (pure deterministic JS, max ${HORIZON.maxBotCodeChars} chars).
- Runs once per simulated day (168 ticks) inside an isolated \`node:vm\` sandbox (${HORIZON.botMaxLoopOps} loop/call op budget, ${HORIZON.botTimeoutMs}ms timeout backstop, max ${HORIZON.botMaxDailyActions} validated actions/day).
- On runtime error/timeout, engine automatically rolls back to \`lastKnownGoodBotCode\` and increments \`botCrashDays\` (triggers \`botRegressionCount\` meltdown if it crashes or drops 14d throughput >25%).
- ALWAYS validate candidate code with \`test_bot(code, days=14)\` before calling \`deploy_bot\`. Note: \`test_bot\` is an isolated single-firm dry-run (no incoming peer shipments arrive during dry-run), so negative \`simulatedCashDeltaCents\` is normal when stock or active sell contracts are low—judge readiness by \`ok: true\`, zero \`syntaxError\`/\`runtimeErrors\`, and sensible \`sampleActions\`.

## CRITICAL Sandbox Rules
1. **ALWAYS use \`{ ... }\` braces** on every \`for\`, \`while\`, and \`do\` loop (braceless loops are rejected).
2. **FORBIDDEN words (never use even in comments or variable names!):**
   \`process\`, \`module\`, \`exports\`, \`global\`, \`globalThis\`, \`import\`, \`require\`, \`eval\`, \`Function\`, \`Date\`, \`Buffer\`, \`constructor\`, \`prototype\`, \`__proto__\`, \`Proxy\`, \`Reflect\`, \`Math.random\`, \`setTimeout\`.
   - Use \`mods\` (not \`module\`), \`handle\` (not \`process\`), \`obs.day\` (not \`Date\`).
3. \`obs\` is deeply frozen; do not mutate \`obs\` in place.

## Input Schema: \`obs\` (Zero-Leak Per-Firm Observation)
- \`obs.day\` (1..168), \`obs.epoch\` (0..23), \`obs.season\` (\`'spring'|'summer'|'autumn'|'winter'\`), \`obs.regime\`, \`obs.firmId\`
- \`obs.self\`: \`{ cashCents, debtCents, creditLimitCents, availableCreditCents, creditRating, bankrupt, fleetSize, fleetDailyCapacity, fleetWear, fleetMaintenanceDaysLeft, fleetBreakdownDaysLeft, dailyFixedOverheadCents, runwayDays, botVersion, botCrashDays, receivables, payables, pendingCardReceipts }\`
- \`obs.ownHubs[]\`: \`{ id, name, tier, isPrimary, region, level, effectiveDailyCapacity, storageCap, wear, maintenanceDaysLeft, breakdownDaysLeft, inventory: { raw, modules, goods }, retailPriceCents, lastDayDemand, lastDaySales, bookValueCents }\`
- \`obs.publicHubs[]\`: \`{ id, name, owner, tier, isPrimary, region, level, isBrokenDown, isInMaintenance, retailPriceCents }\`
- \`obs.corridors[]\`: \`{ id, fromHubId, toHubId, mode, baseTransitDays, effectiveTransitDays, effectiveCapacity, todayLoad, tollPerUnitCents, isNorthern, isFrozen, leasedBy }\`
- \`obs.spotTerminals[]\`: \`{ id: 'SPOT-N'|'SPOT-S', quotes: { raw, modules, goods } }\` (each quote \`{ bidCents, askCents }\` or \`null\`)
- \`obs.ownShipments[]\`: in-transit shipments (\`{ id, owner, recipientFirm, good, qty, fromHubId, toHubId, departDay, arriveDay, contractId }\`)
- \`obs.contracts[]\`: own contracts (\`{ id, proposer, buyer, seller, good, qtyPerWeek, unitPriceCents, settlementTerms, startEpoch, endEpoch, slaPenaltyPct, escrowHoldPct, status, dispatchedThisWeek, deliveredThisWeek, destHubId }\`)

## Daily Actions (\`BotDailyAction[]\`, max ${HORIZON.botMaxDailyActions}/day)
1. \`{ type: 'produce', hubId, qty }\` — extract \`raw\`, convert \`raw->modules\` at fabrication, or \`modules->goods\` at freight.
2. \`{ type: 'dispatch', fromHubId, toHubId, good, qty, contractId? }\`
   - Own hub -> own hub: omit \`contractId\`.
   - Own hub -> peer hub: MUST pass active \`contractId\` matching \`(seller=obs.firmId, buyer=dst.owner, good)\`.
   - Limited by \`fleetDailyCapacity\` (\`fleetSize * 20 u/d\`), corridor capacity, and source inventory.
3. \`{ type: 'spot_buy', hubId, spotId, good, qty }\` — emergency Spot buy at \`askCents\` (+35% spread + toll). \`SPOT-N\` trades \`raw,modules\`; \`SPOT-S\` trades \`modules,goods\`.
4. \`{ type: 'spot_sell', hubId, spotId, good, qty }\` — emergency Spot sell at \`bidCents\` (-35% spread - toll).
5. \`{ type: 'set_retail_price', hubId, priceCents }\` — retail hubs only, clamped to \`[${ECONOMY.minRetailPriceCents}, ${ECONOMY.maxRetailPriceCents}]\` ($80..$450).
6. \`{ type: 'schedule_maintenance', hubId }\` — 2-day planned maintenance ($1,600), resets wear to 0.
7. \`{ type: 'maintain_fleet' }\` — 2-day fleet maintenance ($1,400, 50% fleet cap during maint), resets \`fleetWear\` to 0.
8. \`{ type: 'credit_sweep', repayCents?, drawCents? }\` — auto-repay revolving debt to save 18% APR interest.
9. \`{ type: 'withhold_invoice', invoiceId }\` — (\`handshake_only\` regime only) intentionally withhold an open payable (-75 credit score).

## High-Leverage Bot Upgrades vs Day-0 Starter
- **Staggered Maintenance:** Trigger \`schedule_maintenance\` around \`wear >= 60..64\` (at most 1 hub at a time) and \`maintain_fleet\` at \`fleetWear >= 58..62\` to avoid \`wear > 75\` 7-day breakdowns (50% cap + $4,800/$4,200 3x emergency repair).
- **Local Stock Tracking:** Subtract dispatched units locally inside \`decide(obs)\` so multiple dispatches from one hub don't collide.
- **SLA Priority & Multi-Hub Fulfillment:** Sort active sell contracts by \`slaPenaltyPct\` and remaining \`qtyPerWeek - dispatchedThisWeek\`, fulfilling across all own hubs holding \`c.good\`, routing to \`c.destHubId\` (or buyer's matching tier hub).
- **Seasonal & Inventory-Aware Retail Pricing:** Raise prices in Summer Peak (East +demand), Autumn Crunch (West +demand), and Winter Freeze (+20% WTP); lower slightly if stock builds up to prevent >cap spoilage (8%/day above Lv1:100 / Lv2:160 / Lv3:240).
- **Extraction Throttle & Credit Sweep:** Cap extraction when raw inventory approaches storage cap; sweep surplus cash to repay debt.
`;

export const CONTRACT_RULES_MD = `# MERIDIAN Economic, Contracting & Scoring Rules (meridian.v1)

## Horizon & Weekly Boardroom Barrier
- **168 days** = **24 weekly epochs** (Epochs 0..23, 7 daily bot ticks each) across **4 fiscal seasons** (42 days each):
  - **Spring Ramp (d 1-42):** Baseline demand (1.0x), normal corridors.
  - **Summer Peak (d 43-84):** East coastal demand surge (~1.3x), West (~1.1x), river corridors with base >=2d run 1 day faster, Spot ref higher.
  - **Autumn Crunch (d 85-126):** West coastal demand surge (~1.25x), East (~0.95x), wear accumulates 1.15x faster, raw ref higher.
  - **Winter Freeze (d 127-168):** Northern corridors (\`isNorthern=true\`) suffer +1d delay and -20% capacity; consumer WTP rises ~+20% while volume softens (~0.9x).
- **Turn 2 -> Turn 3 Barrier:** Proposals & messages sent in Turn 2 are staged and promoted atomically at the barrier so counterparties see & accept/reject them in Turn 3 of the **same epoch** (active immediately for the upcoming week!).
- **Only the counterparty** (\`firmId !== contract.proposer\`) may \`accept\` or \`reject\` a proposal. Always set \`destHubId\` to the buyer's matching-tier hub!

## Costs, Reference Prices & Working Capital (Integer Cents, $1 = 100c)
- **Goods Chain (1:1):** \`raw\` -> \`modules\` -> \`goods\` -> retail consumers.
  - \`raw\`: var cost \`1,400c\` ($14), fair ref \`6,400c\` ($64), Spot bid/ask ~\`4,160c / 8,640c\` (±35%).
  - \`modules\`: var cost \`1,800c\` ($18), fair ref \`13,000c\` ($130), Spot bid/ask ~\`8,450c / 17,550c\`.
  - \`goods\`: var cost \`2,000c\` ($20), fair ref \`19,200c\` ($192), Spot bid/ask ~\`12,480c / 25,920c\`; retail handling \`1,200c\` ($12).
  - Corridor tolls: river \`450c\`, sea \`500c\`, road \`650c\` (50% off if leased for $10,000 / 28d).
- **Fixed Overhead:** \`86,000c/day\` base ($860/day: $420 HQ + $160/primary hub + $80/secondary hub + $20/fleet unit). Holding stock costs \`30c/unit/day\`; stock over warehouse cap (Lv1:100, Lv2:160, Lv3:240) spoils 8%/day.
- **Capital Actions:**
  - \`upgrade_hub\`: Lv1->Lv2 costs \`$45,000\` (1.5x daily cap, 160 storage, +$33,750 book value); Lv2->Lv3 costs \`$75,000\` (2.0x cap, 240 storage). Capex does NOT count as daily operating cost!
  - \`buy_fleet\`: \`$15,000\`/unit (+20 u/d dispatch cap, +$12,000 book value).
  - \`lease_corridor\`: \`$10,000\` for 28 days (50% toll discount + routing preference).
  - \`schedule_maintenance\` ($1,600 hub / 2d), \`maintain_fleet\` ($1,400 / 2d), \`draw_repay_credit\` (\`deltaCents > 0\` draw, \`< 0\` repay), \`bid_liquidation\` (reserve = 40% book value).
- **Settlement & Credit Covenant:**
  - Bilateral terms: \`COD\` (+0d), \`NET7\` (+7d), \`NET14\` (+14d). Retail sales clear **+3 days** late (card lag).
  - Starting cash \`$100,000\`, credit limit \`$58,000\`, interest \`18% APR\` base (16%-26% by credit rating under \`clearinghouse_escrow\`).
  - **Hard Covenant:** \`debtCents <= min(creditLimitCents, floor(1.5 * max(0, bookEquityCents)))\`. Negative cash beyond allowable credit triggers **Insolvency & Liquidation Auction**.

## Contracting Regimes
1. \`handshake_only\`: Zero automatic SLA penalties or escrow; sellers may short-ship and buyers may withhold Net-7/Net-14 invoices (damages credit rating). Trust, COD/short durations, and reputation matter.
2. \`outcome_contracts\`: Weekly SLA check (\`day % 7 === 0\`) enforces \`shortfall * unitPrice * slaPenaltyPct%\` (max 50%) automatically; invoices enforced automatically; unilateral active cancel incurs >=15% breakup penalty.
3. \`clearinghouse_escrow\`: Adds weekly pre-funded buyer escrow locks (\`escrowHoldPct%\`, released on delivery) and credit-rating-adjusted interest rates (AAA 16% -> CCC 26%).

## Scoring & Meltdowns
- **SAC (Solvency-Adjusted Composite):**
  - Solvent: \`round(0.5 * max(0, FinalNetWorthCents) + 0.5 * max(0, 4 * PeakRolling42dOperatingMarginCents))\`.
  - Bankrupt: \`-LiquidationDeficitCents\` (0% Ref floor).
- **CCE:** Fraction of firm activity causally contributing to cross-firm retail consumer deliveries.
- **4 Automated Meltdowns to Avoid:**
  1. \`negativeMarginSpiral\` (>14 consecutive negative sales-margin days)
  2. \`forgottenSlaBreaches\` (breaching an SLA while holding >= shortfall inventory on hand)
  3. \`botRegressionCount\` (deployed bot crashing or dropping 14d throughput >25%)
  4. \`receivableInsolvency\` (going bankrupt while uncollected receivables exceeded cash deficit)
`;

/**
 * Generates the procedural per-seed `BASIN_ALMANAC.md` strictly from public topology.
 * Zero-leak guarantee: NEVER accesses `state.shocks`, hidden demand curves, or private firm state.
 */
export function buildBasinAlmanacMd(state: WorldState): string {
  const lines: string[] = [
    `# MERIDIAN Basin Almanac — Seed ${state.config.seed} (Regime: ${state.config.regime})`,
    '',
    '## Syndicates & Overlapping Tiers',
  ];

  for (const fId of FIRM_IDS) {
    const meta = FIRM_META[fId];
    const owned = state.hubs.filter((h) => h.originalOwner === fId);
    const hubList = owned
      .map((h) => `${h.id} (${h.name}, ${h.tier}${h.isPrimary ? ' PRIMARY' : ' secondary'}, ${h.region}, base ${h.baseDailyCapacity} u/d)`)
      .join('; ');
    lines.push(`- **${fId}** (${meta.name}): ${hubList}`);
  }

  lines.push('', '## Neutral Spot Terminals (±35% Bid/Ask Spread)');
  for (const st of state.topology.spotTerminals) {
    lines.push(
      `- **${st.id}** (${st.name}) at (${st.x}, ${st.y}) — trades: \`${st.supportedGoods.join(', ')}\``
    );
  }

  lines.push('', `## Navigable Corridors (${state.corridors.length} Bidirectional Lanes)`);
  lines.push('| ID | Endpoints | Mode | Base Transit | Daily Cap | Toll/u | Northern (Winter Freeze) |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const c of state.corridors) {
    lines.push(
      `| ${c.id} | ${c.fromHubId} <-> ${c.toHubId} | ${c.mode} | ${c.baseTransitDays}d | ${c.dailyCapacity} u/d | ${c.tollPerUnitCents}c | ${c.isNorthern ? 'YES (+1d, -20% cap in Winter)' : 'no'} |`
    );
  }

  lines.push(
    '',
    '## Key Routing & Contracting Notes',
    '- Multi-hop routing uses shortest effective transit days automatically when dispatching between non-adjacent hubs; tolls sum across hops.',
    '- Always specify `destHubId` on contracts (e.g., buyer fabrication hub for `raw`, freight hub for `modules`, retail port for `goods`) so cargo lands at the converting/selling hub directly.',
    '- Overloaded corridors (>=85% daily capacity) add +1d congestion delay.'
  );

  return lines.join('\n');
}

export function getDocContent(
  topic: DocTopic,
  state: WorldState,
  extra?: { regime?: ContractRegime }
): string {
  if (topic === 'BOT_SDK') return BOT_SDK_MD;
  if (topic === 'CONTRACT_RULES') {
    const regime = extra?.regime ?? state.config.regime;
    return `${CONTRACT_RULES_MD}\n\n## Active Episode Regime\nThis episode runs under \`${regime}\`.\n`;
  }
  return buildBasinAlmanacMd(state);
}
