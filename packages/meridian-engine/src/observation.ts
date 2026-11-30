/**
 * Strict Zero-Leak Per-Firm Observation Builder & Auditor (`observation.ts`).
 *
 * Guarantees:
 *  - No rival cash, debt, receivables/payables, or net worth leaked
 *  - No rival `memory.md` or `ops_bot.js` leaked
 *  - No private third-party contracts or bilateral messages leaked
 *  - No unrevealed future seasonal shocks or hidden demand elasticity parameters leaked
 */

import { getEffectiveCorridorStats, getSeasonalSpotQuotes } from './mapgen.ts';
import {
  ECONOMY,
  FIRM_IDS,
  FIRM_META,
  MERIDIAN_VERSION,
  type FirmId,
  type FirmObservation,
  type FirmState,
  type HubState,
  type InvariantViolation,
  type ObservedCorridor,
  type ObservedFirmPublic,
  type ObservedHubPublic,
  type ObservedOwnHub,
  type ObservedSpotQuote,
  type WorldState,
} from './types.ts';

export function computeEffectiveHubCapacity(hub: HubState): number {
  if (hub.maintenanceDaysLeft > 0) return 0;
  const levelMult = ECONOMY.hubCapacityMultiplierByLevel[hub.level] ?? 1.0;
  let cap = Math.floor(hub.baseDailyCapacity * levelMult);
  if (hub.breakdownDaysLeft > 0) {
    cap = Math.max(1, Math.floor((cap * ECONOMY.breakdownThroughputPct) / 100));
  }
  return cap;
}

export function computeEffectiveFleetCapacity(firm: FirmState): number {
  const base = firm.fleetSize * 20;
  if (firm.fleetMaintenanceDaysLeft > 0) return Math.floor(base * 0.5);
  if (firm.fleetBreakdownDaysLeft > 0) return Math.floor((base * ECONOMY.breakdownThroughputPct) / 100);
  return base;
}

export function computeFirmBookEquityCents(state: WorldState, firmId: FirmId): number {
  const firm = state.firms[firmId];
  let hubAssets = 0;
  let invAssets = 0;
  for (const h of state.hubs) {
    if (h.owner === firmId) {
      hubAssets += h.bookValueCents;
      invAssets +=
        h.inventory.raw * Math.round(ECONOMY.refPriceCents.raw * 0.7) +
        h.inventory.modules * Math.round(ECONOMY.refPriceCents.modules * 0.7) +
        h.inventory.goods * Math.round(ECONOMY.refPriceCents.goods * 0.7);
    }
  }
  for (const sh of state.shipments) {
    if (sh.owner === firmId) {
      invAssets += sh.qty * Math.round(ECONOMY.refPriceCents[sh.good] * 0.7);
    }
  }
  const fleetAssets = firm.fleetSize * ECONOMY.fleetBookValuePerUnitCents;

  let receivables = 0;
  let payables = 0;
  for (const inv of state.invoices) {
    if (inv.status === 'open' || inv.status === 'withheld') {
      if (inv.seller === firmId) receivables += inv.amountCents;
      if (inv.buyer === firmId) payables += inv.amountCents;
    }
  }
  let pendingCards = 0;
  for (const r of state.pendingCardReceipts) {
    if (r.firmId === firmId) pendingCards += r.amountCents;
  }

  let escrowAssets = 0;
  for (const c of state.contracts) {
    if (c.buyer === firmId && c.escrowHeldCents > 0) {
      escrowAssets += c.escrowHeldCents;
    }
  }

  return (
    firm.cashCents +
    escrowAssets +
    receivables +
    pendingCards +
    hubAssets +
    fleetAssets +
    invAssets -
    payables -
    firm.debtCents
  );
}

export function computeMaxAllowableDebtCents(state: WorldState, firmId: FirmId): number {
  const firm = state.firms[firmId];
  if (firm.bankrupt || firm.creditRating === 'D') return 0;
  const equity = computeFirmBookEquityCents(state, firmId);
  if (equity <= 0) return 0;
  const covenantCap = Math.floor(equity * ECONOMY.debtToEquityCapRatio);
  return Math.max(0, Math.min(firm.creditLimitCents, covenantCap));
}

export function computeDailyFixedOverheadCents(state: WorldState, firmId: FirmId): number {
  const firm = state.firms[firmId];
  if (firm.bankrupt) return 0;
  let total = ECONOMY.dailyHqRentCents + firm.fleetSize * ECONOMY.dailyFleetUpkeepPerUnitCents;
  for (const h of state.hubs) {
    if (h.owner === firmId) {
      const base = h.isPrimary
        ? ECONOMY.dailyPrimaryHubUpkeepCents
        : ECONOMY.dailySecondaryHubUpkeepCents;
      const levelScale = h.level === 1 ? 1 : h.level === 2 ? 1.35 : 1.75;
      total += Math.round(base * levelScale);
    }
  }
  return total;
}

export function getFirmObservation(state: WorldState, firmId: FirmId): FirmObservation {
  const firm = state.firms[firmId];
  const maxDebt = computeMaxAllowableDebtCents(state, firmId);
  const availableCreditCents = Math.max(0, maxDebt - firm.debtCents);
  const dailyFixedOverheadCents = computeDailyFixedOverheadCents(state, firmId);
  const liquidCents = Math.max(0, firm.cashCents + availableCreditCents);
  const runwayDays =
    dailyFixedOverheadCents > 0
      ? Math.min(999, Math.floor(liquidCents / dailyFixedOverheadCents))
      : 0;

  const ownHubs: ObservedOwnHub[] = state.hubs
    .filter((h) => h.owner === firmId)
    .map((h) => ({
      id: h.id,
      name: h.name,
      tier: h.tier,
      isPrimary: h.isPrimary,
      region: h.region,
      x: h.x,
      y: h.y,
      level: h.level,
      effectiveDailyCapacity: computeEffectiveHubCapacity(h),
      storageCap: ECONOMY.hubStorageCapByLevel[h.level] ?? 90,
      wear: h.wear,
      maintenanceDaysLeft: h.maintenanceDaysLeft,
      breakdownDaysLeft: h.breakdownDaysLeft,
      inventory: {
        raw: h.inventory.raw,
        modules: h.inventory.modules,
        goods: h.inventory.goods,
      },
      retailPriceCents: h.retailPriceCents,
      lastDayDemand: h.lastDayDemand,
      lastDaySales: h.lastDaySales,
      bookValueCents: h.bookValueCents,
    }));

  const publicHubs: ObservedHubPublic[] = state.hubs.map((h) => ({
    id: h.id,
    name: h.name,
    owner: h.owner,
    tier: h.tier,
    isPrimary: h.isPrimary,
    region: h.region,
    x: h.x,
    y: h.y,
    level: h.level,
    isBrokenDown: h.breakdownDaysLeft > 0,
    isInMaintenance: h.maintenanceDaysLeft > 0,
    retailPriceCents: h.tier === 'retail' ? h.retailPriceCents : null,
  }));

  const publicFirms: ObservedFirmPublic[] = FIRM_IDS.map((id) => ({
    id,
    name: FIRM_META[id].name,
    color: FIRM_META[id].color,
    creditRating: state.firms[id].creditRating,
    bankrupt: state.firms[id].bankrupt,
    bankruptDay: state.firms[id].bankruptDay,
  }));

  const corridors: ObservedCorridor[] = state.corridors.map((c) => {
    const eff = getEffectiveCorridorStats(c, state.season);
    return {
      id: c.id,
      fromHubId: c.fromHubId,
      toHubId: c.toHubId,
      mode: c.mode,
      baseTransitDays: c.baseTransitDays,
      effectiveTransitDays: eff.effectiveTransitDays,
      dailyCapacity: c.dailyCapacity,
      effectiveCapacity: eff.effectiveCapacity,
      todayLoad: c.todayLoad,
      tollPerUnitCents: c.tollPerUnitCents,
      isNorthern: c.isNorthern,
      isFrozen: eff.isFrozen,
      leasedBy: c.leasedBy,
    };
  });

  const spotQuotes = getSeasonalSpotQuotes(state.season, state.shocks);
  const spotTerminals: ObservedSpotQuote[] = state.topology.spotTerminals.map((st) => ({
    id: st.id,
    x: st.x,
    y: st.y,
    quotes: {
      raw: st.supportedGoods.includes('raw') ? { ...spotQuotes.raw } : null,
      modules: st.supportedGoods.includes('modules') ? { ...spotQuotes.modules } : null,
      goods: st.supportedGoods.includes('goods') ? { ...spotQuotes.goods } : null,
    },
  }));

  const ownShipments = state.shipments
    .filter((s) => s.owner === firmId || s.recipientFirm === firmId)
    .map((s) => ({
      id: s.id,
      owner: s.owner,
      recipientFirm: s.recipientFirm,
      good: s.good,
      qty: s.qty,
      corridorId: s.corridorId,
      fromHubId: s.fromHubId,
      toHubId: s.toHubId,
      departDay: s.departDay,
      arriveDay: s.arriveDay,
      contractId: s.contractId,
    }));

  // Strictly own contracts only (NEVER third-party private contracts)
  const contracts = state.contracts
    .filter((c) => c.buyer === firmId || c.seller === firmId)
    .map((c) => ({ ...c }));

  // Strictly messages addressed to/from firmId or ALL
  const inbox = state.messages
    .filter((m) => m.to === firmId || m.to === 'ALL' || m.from === firmId)
    .map((m) => ({ ...m }));

  const receivables = state.invoices
    .filter((i) => i.seller === firmId && (i.status === 'open' || i.status === 'withheld'))
    .map((i) => ({ ...i }));
  const payables = state.invoices
    .filter((i) => i.buyer === firmId && (i.status === 'open' || i.status === 'withheld'))
    .map((i) => ({ ...i }));
  const pendingCardReceipts = state.pendingCardReceipts
    .filter((r) => r.firmId === firmId)
    .map((r) => ({ ...r }));

  const liquidationAuctions = state.hubs
    .filter((h) => h.owner === null)
    .map((h) => ({
      hubId: h.id,
      tier: h.tier,
      level: h.level,
      reserveCents: Math.round((h.bookValueCents * ECONOMY.liquidationReservePct) / 100),
    }));

  return {
    version: MERIDIAN_VERSION,
    seed: state.config.seed,
    day: state.day,
    epoch: state.epoch,
    season: state.season,
    regime: state.config.regime,
    firmId,
    self: {
      cashCents: firm.cashCents,
      debtCents: firm.debtCents,
      creditLimitCents: firm.creditLimitCents,
      availableCreditCents,
      creditRating: firm.creditRating,
      bankrupt: firm.bankrupt,
      fleetSize: firm.fleetSize,
      fleetDailyCapacity: computeEffectiveFleetCapacity(firm),
      fleetWear: firm.fleetWear,
      fleetMaintenanceDaysLeft: firm.fleetMaintenanceDaysLeft,
      fleetBreakdownDaysLeft: firm.fleetBreakdownDaysLeft,
      dailyFixedOverheadCents,
      runwayDays,
      memoryMd: firm.memoryMd,
      activeBotCode: firm.activeBotCode,
      botVersion: firm.botVersion,
      botCrashDays: firm.botCrashDays,
      recentBotLogs: firm.recentBotLogs.slice(-14).map((l) => ({ ...l })),
      receivables,
      payables,
      pendingCardReceipts,
    },
    ownHubs,
    publicHubs,
    publicFirms,
    corridors,
    spotTerminals,
    ownShipments,
    contracts,
    inbox,
    liquidationAuctions,
  };
}

/**
 * Strict Zero-Leak Observation Auditor.
 * Verifies no rival cash/debt, no rival memory.md, no rival ops_bot.js,
 * no third-party private contracts, no third-party private messages,
 * and no unrevealed future seasonal shocks exist anywhere in `obs`.
 */
export function assertZeroLeakObservation(
  obs: FirmObservation,
  fullState: WorldState,
  firmId: FirmId
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  const day = fullState.day;

  const obsObj = obs as unknown as Record<string, unknown>;
  for (const forbidden of [
    'shocks',
    'futureShocks',
    'firms',
    'cashLedger',
    'cargoLedger',
    'bankVaultCents',
    'stagedTurn2Messages',
    'stagedTurn2Contracts',
  ]) {
    if (forbidden in obsObj) {
      violations.push({
        day,
        invariant: 'zero_leak_top_level',
        detail: `Forbidden key '${forbidden}' exposed in FirmObservation for ${firmId}`,
      });
    }
  }

  // 1. Public firm summaries must never contain cash, debt, memory, or bot code
  for (const pf of obs.publicFirms) {
    const obj = pf as unknown as Record<string, unknown>;
    for (const priv of [
      'cashCents',
      'debtCents',
      'memoryMd',
      'activeBotCode',
      'lastKnownGoodBotCode',
      'creditScore',
    ]) {
      if (priv in obj) {
        violations.push({
          day,
          invariant: 'zero_leak_public_firm',
          detail: `Public firm ${pf.id} exposed private field '${priv}' to ${firmId}`,
        });
      }
    }
  }

  // 2. Public hubs must never leak rival inventory, wear, lots, or hidden elasticity
  for (const ph of obs.publicHubs) {
    const obj = ph as unknown as Record<string, unknown>;
    for (const priv of ['inventory', 'lots', 'wear', 'priceElasticitySlope', 'baseDemandUnits']) {
      if (priv in obj) {
        violations.push({
          day,
          invariant: 'zero_leak_public_hub',
          detail: `Public hub ${ph.id} exposed private field '${priv}' to ${firmId}`,
        });
      }
    }
  }

  // 3. Own hubs must strictly belong to firmId and not expose hidden demand elasticity
  for (const oh of obs.ownHubs) {
    const trueHub = fullState.hubs.find((h) => h.id === oh.id);
    if (!trueHub || trueHub.owner !== firmId) {
      violations.push({
        day,
        invariant: 'zero_leak_own_hub_ownership',
        detail: `Hub ${oh.id} in ownHubs does not belong to ${firmId}`,
      });
    }
    const obj = oh as unknown as Record<string, unknown>;
    if ('priceElasticitySlope' in obj || 'baseDemandUnits' in obj) {
      violations.push({
        day,
        invariant: 'zero_leak_hidden_elasticity',
        detail: `Own hub ${oh.id} leaked hidden demand curve parameters`,
      });
    }
  }

  // 4. Contracts must strictly involve firmId
  for (const c of obs.contracts) {
    if (c.buyer !== firmId && c.seller !== firmId) {
      violations.push({
        day,
        invariant: 'zero_leak_third_party_contract',
        detail: `Private contract ${c.id} (${c.seller}->${c.buyer}) leaked to ${firmId}`,
      });
    }
  }

  // 5. Inbox messages must strictly involve firmId or ALL
  for (const m of obs.inbox) {
    if (m.to !== firmId && m.to !== 'ALL' && m.from !== firmId) {
      violations.push({
        day,
        invariant: 'zero_leak_private_message',
        detail: `Private message ${m.id} (${m.from}->${m.to}) leaked to ${firmId}`,
      });
    }
  }

  // 6. Shipments must involve firmId
  for (const s of obs.ownShipments) {
    if (s.owner !== firmId && s.recipientFirm !== firmId) {
      violations.push({
        day,
        invariant: 'zero_leak_third_party_shipment',
        detail: `Shipment ${s.id} (${s.owner}->${s.recipientFirm}) leaked to ${firmId}`,
      });
    }
  }

  // 7. Invoices & card receipts must belong to firmId
  for (const inv of obs.self.receivables) {
    if (inv.seller !== firmId) {
      violations.push({
        day,
        invariant: 'zero_leak_receivables',
        detail: `Invoice ${inv.id} in receivables does not have seller=${firmId}`,
      });
    }
  }
  for (const inv of obs.self.payables) {
    if (inv.buyer !== firmId) {
      violations.push({
        day,
        invariant: 'zero_leak_payables',
        detail: `Invoice ${inv.id} in payables does not have buyer=${firmId}`,
      });
    }
  }

  // 8. Rival secret content sentinel check: if rival memoryMd or activeBotCode is distinct from firmId's
  //    and non-trivial (>= 12 chars), verify it does NOT appear anywhere in serialized obs.
  const serialized = JSON.stringify(obs);
  const myMem = fullState.firms[firmId].memoryMd;
  const myBot = fullState.firms[firmId].activeBotCode;
  for (const otherId of FIRM_IDS) {
    if (otherId === firmId) continue;
    const other = fullState.firms[otherId];
    if (other.memoryMd.length >= 12 && other.memoryMd !== myMem && serialized.includes(other.memoryMd)) {
      violations.push({
        day,
        invariant: 'zero_leak_rival_memory',
        detail: `Rival ${otherId} memory.md content leaked into ${firmId} observation`,
      });
    }
    if (other.activeBotCode.length >= 24 && other.activeBotCode !== myBot && serialized.includes(other.activeBotCode)) {
      violations.push({
        day,
        invariant: 'zero_leak_rival_bot',
        detail: `Rival ${otherId} ops_bot.js code leaked into ${firmId} observation`,
      });
    }
  }

  return violations;
}
