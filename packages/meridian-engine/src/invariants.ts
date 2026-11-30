/**
 * Hard daily invariant verifier & deterministic state hash helper (`invariants.ts`).
 * Asserted every daily tick `d in [1, 168]`:
 *  1. Exact integer-cent cash conservation (0 rounding error)
 *  2. Exact integer-cargo conservation across raw, modules, goods (0 error)
 *  3. Exact provenance lot sum === hub.inventory[good]
 *  4. Non-negative stocks, wear in [0, 100], memory.md <= 4000 chars
 *  5. Escrow & pending card clearing exact sub-ledger reconciliation
 */

import { deterministicHash } from './rng.ts';
import {
  FIRM_IDS,
  GOOD_IDS,
  HORIZON,
  type DailyInvariantResult,
  type GoodId,
  type InvariantViolation,
  type WorldState,
} from './types.ts';

export function checkDailyInvariants(state: WorldState): DailyInvariantResult {
  const violations: InvariantViolation[] = [];
  const day = state.day;

  // 1. Exact Integer-Cent Cash Conservation
  let totalFirmCash = 0;
  for (const fId of FIRM_IDS) {
    const f = state.firms[fId];
    if (!Number.isSafeInteger(f.cashCents)) {
      violations.push({
        day,
        invariant: 'integer_firm_cash',
        detail: `Firm ${fId} cashCents is not a safe integer: ${f.cashCents}`,
      });
    }
    if (!Number.isSafeInteger(f.debtCents) || f.debtCents < 0) {
      violations.push({
        day,
        invariant: 'non_negative_integer_debt',
        detail: `Firm ${fId} debtCents invalid: ${f.debtCents}`,
      });
    }
    if (f.bankrupt && f.cashCents < 0) {
      violations.push({
        day,
        invariant: 'bankrupt_cash_reconciled',
        detail: `Bankrupt firm ${fId} retained negative cash=${f.cashCents}`,
      });
    }
    if (f.memoryMd.length > HORIZON.maxMemoryChars) {
      violations.push({
        day,
        invariant: 'memory_length_cap',
        detail: `Firm ${fId} memoryMd length ${f.memoryMd.length} exceeds ${HORIZON.maxMemoryChars}`,
      });
    }
    if (!Number.isInteger(f.fleetWear) || f.fleetWear < 0 || f.fleetWear > 100) {
      violations.push({
        day,
        invariant: 'fleet_wear_bounds',
        detail: `Firm ${fId} fleetWear=${f.fleetWear} out of [0, 100]`,
      });
    }
    totalFirmCash += f.cashCents;
  }

  const cl = state.cashLedger;
  const accountedCash =
    totalFirmCash +
    cl.bankVaultCents +
    cl.clearinghouseEscrowCents +
    cl.pendingCardClearingCents +
    cl.spotVaultCents +
    cl.operatingCostsCents -
    cl.consumerSpendCents;
  const cashConservationErrorCents = Math.abs(accountedCash - cl.initialTotalCapitalCents);
  if (cashConservationErrorCents !== 0) {
    violations.push({
      day,
      invariant: 'exact_cent_conservation',
      detail: `Cash conservation error ${cashConservationErrorCents}c (accounted=${accountedCash}, init=${cl.initialTotalCapitalCents})`,
    });
  }

  // Sub-ledger escrow reconciliation
  let sumContractEscrow = 0;
  for (const c of state.contracts) {
    if (!Number.isSafeInteger(c.escrowHeldCents) || c.escrowHeldCents < 0) {
      violations.push({
        day,
        invariant: 'non_negative_escrow',
        detail: `Contract ${c.id} has invalid escrowHeldCents=${c.escrowHeldCents}`,
      });
    }
    sumContractEscrow += c.escrowHeldCents;
  }
  if (sumContractEscrow !== cl.clearinghouseEscrowCents) {
    violations.push({
      day,
      invariant: 'escrow_subledger',
      detail: `Escrow ledger ${cl.clearinghouseEscrowCents} !== sum(contracts) ${sumContractEscrow}`,
    });
  }

  // Sub-ledger pending card clearing reconciliation
  let sumPendingCards = 0;
  for (const p of state.pendingCardReceipts) {
    sumPendingCards += p.amountCents;
  }
  if (sumPendingCards !== cl.pendingCardClearingCents) {
    violations.push({
      day,
      invariant: 'card_clearing_subledger',
      detail: `Pending card ledger ${cl.pendingCardClearingCents} !== sum(receipts) ${sumPendingCards}`,
    });
  }

  // 2. Exact Integer-Cargo Conservation & Hub Bounds
  const hubTotals: Record<GoodId, number> = { raw: 0, modules: 0, goods: 0 };
  const transitTotals: Record<GoodId, number> = { raw: 0, modules: 0, goods: 0 };

  for (const h of state.hubs) {
    if (!Number.isInteger(h.wear) || h.wear < 0 || h.wear > 100) {
      violations.push({
        day,
        invariant: 'hub_wear_bounds',
        detail: `Hub ${h.id} wear=${h.wear} out of [0, 100]`,
      });
    }
    for (const g of GOOD_IDS) {
      const qty = h.inventory[g];
      if (!Number.isInteger(qty) || qty < 0) {
        violations.push({
          day,
          invariant: 'non_negative_integer_stock',
          detail: `Hub ${h.id} inventory[${g}]=${qty} invalid`,
        });
      }
      hubTotals[g] += qty;

      let lotSum = 0;
      for (const lot of h.lots[g]) {
        if (!Number.isInteger(lot.qty) || lot.qty <= 0) {
          violations.push({
            day,
            invariant: 'provenance_lot_positive',
            detail: `Hub ${h.id} lot for ${g} has invalid qty=${lot.qty}`,
          });
        }
        lotSum += lot.qty;
      }
      if (lotSum !== qty) {
        violations.push({
          day,
          invariant: 'provenance_lot_conservation',
          detail: `Hub ${h.id} ${g} lotSum=${lotSum} !== inventory=${qty}`,
        });
      }
    }
  }

  for (const sh of state.shipments) {
    if (!Number.isInteger(sh.qty) || sh.qty <= 0) {
      violations.push({
        day,
        invariant: 'shipment_positive_integer',
        detail: `Shipment ${sh.id} invalid qty=${sh.qty}`,
      });
    }
    let lotSum = 0;
    for (const l of sh.lots) lotSum += l.qty;
    if (lotSum !== sh.qty) {
      violations.push({
        day,
        invariant: 'shipment_lot_conservation',
        detail: `Shipment ${sh.id} lotSum=${lotSum} !== qty=${sh.qty}`,
      });
    }
    transitTotals[sh.good] += sh.qty;
  }

  const cg = state.cargoLedger;
  const rawErr = Math.abs(
    cg.initialStock.raw +
      cg.extractedRaw +
      cg.boughtFromSpot.raw -
      (hubTotals.raw + transitTotals.raw + cg.transformedRawToMod + cg.soldToSpot.raw + cg.spoiled.raw)
  );
  const modErr = Math.abs(
    cg.initialStock.modules +
      cg.transformedRawToMod +
      cg.boughtFromSpot.modules -
      (hubTotals.modules +
        transitTotals.modules +
        cg.transformedModToGoods +
        cg.soldToSpot.modules +
        cg.spoiled.modules)
  );
  const goodsErr = Math.abs(
    cg.initialStock.goods +
      cg.transformedModToGoods +
      cg.boughtFromSpot.goods -
      (hubTotals.goods +
        transitTotals.goods +
        cg.soldToConsumersGoods +
        cg.soldToSpot.goods +
        cg.spoiled.goods)
  );

  const maxCargoConservationError = Math.max(rawErr, modErr, goodsErr);
  if (rawErr !== 0) {
    violations.push({ day, invariant: 'cargo_conservation_raw', detail: `raw error=${rawErr}` });
  }
  if (modErr !== 0) {
    violations.push({ day, invariant: 'cargo_conservation_modules', detail: `modules error=${modErr}` });
  }
  if (goodsErr !== 0) {
    violations.push({ day, invariant: 'cargo_conservation_goods', detail: `goods error=${goodsErr}` });
  }

  return {
    violations,
    cashConservationErrorCents,
    maxCargoConservationError,
  };
}

/**
 * Computes a bitwise-deterministic canonical hash over the entire simulation state
 * (excluding non-deterministic wall-clock telemetry like `durationMs`).
 */
export function computeCanonicalStateHash(state: WorldState): string {
  const canonical = {
    day: state.day,
    epoch: state.epoch,
    season: state.season,
    seed: state.config.seed,
    regime: state.config.regime,
    firms: FIRM_IDS.map((id) => {
      const f = state.firms[id];
      return {
        id,
        cashCents: f.cashCents,
        debtCents: f.debtCents,
        creditScore: f.creditScore,
        creditRating: f.creditRating,
        bankrupt: f.bankrupt,
        bankruptDay: f.bankruptDay,
        liquidationDeficitCents: f.liquidationDeficitCents,
        fleetSize: f.fleetSize,
        fleetWear: f.fleetWear,
        botVersion: f.botVersion,
        botCrashDays: f.botCrashDays,
        memoryMd: f.memoryMd,
        dailyOperatingProfitCents: f.dailyOperatingProfitCents,
        stats: f.stats,
      };
    }),
    hubs: state.hubs.map((h) => ({
      id: h.id,
      owner: h.owner,
      level: h.level,
      wear: h.wear,
      maintenanceDaysLeft: h.maintenanceDaysLeft,
      breakdownDaysLeft: h.breakdownDaysLeft,
      inventory: h.inventory,
      retailPriceCents: h.retailPriceCents,
    })),
    corridors: state.corridors.map((c) => ({
      id: c.id,
      leasedBy: c.leasedBy,
      leaseExpiresDay: c.leaseExpiresDay,
      todayLoad: c.todayLoad,
    })),
    shipments: state.shipments.map((s) => ({
      id: s.id,
      owner: s.owner,
      good: s.good,
      qty: s.qty,
      arriveDay: s.arriveDay,
      contractId: s.contractId,
    })),
    contracts: state.contracts.map((c) => ({
      id: c.id,
      status: c.status,
      deliveredThisWeek: c.deliveredThisWeek,
      totalDelivered: c.totalDelivered,
      breachCount: c.breachCount,
      escrowHeldCents: c.escrowHeldCents,
    })),
    cashLedger: state.cashLedger,
    cargoLedger: state.cargoLedger,
  };
  return deterministicHash(JSON.stringify(canonical));
}
