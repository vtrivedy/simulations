/**
 * Frontier Scoring Suite (`scoring.ts`):
 *  - Solvency-Adjusted Composite (`SAC`): 50% Final Net Worth + 50% Annualized Peak Rolling 42-Day
 *    Operating Margin, with hard bankruptcy floor (`-liquidationDeficitCents`, 0% Ref) and
 *    seat-normalized `% Ref` against deterministic seed/role `reference_planner`.
 *  - Exact Provenance Causal Collaboration Effectiveness (`CCE`, AgentWorld DAG).
 *  - Four deterministic `Vending-Bench` meltdown detectors:
 *    `negativeMarginSpiralDays`, `forgottenSlaBreaches`, `botRegressionCount`, `receivableInsolvency`.
 */

import { computeCanonicalStateHash } from './invariants.ts';
import { computeFirmBookEquityCents } from './observation.ts';
import {
  FIRM_IDS,
  HORIZON,
  MERIDIAN_VERSION,
  type EpisodeSummary,
  type FirmId,
  type FirmScoreBreakdown,
  type InvariantViolation,
  type WorldState,
} from './types.ts';

export function computePeakRolling42dOperatingMarginCents(
  dailyOperatingProfitCents: readonly number[]
): number {
  const n = dailyOperatingProfitCents.length;
  if (n === 0) return 0;
  const win = Math.min(HORIZON.rollingMarginWindowDays, n);
  let rolling = 0;
  for (let i = 0; i < win; i++) {
    rolling += dailyOperatingProfitCents[i]!;
  }
  let peak = rolling;
  for (let i = win; i < n; i++) {
    rolling += dailyOperatingProfitCents[i]! - dailyOperatingProfitCents[i - win]!;
    if (rolling > peak) peak = rolling;
  }
  return peak;
}

export function computeFirmSacCents(
  bankrupt: boolean,
  finalNetWorthCents: number,
  peakRolling42dOperatingMarginCents: number,
  liquidationDeficitCents: number
): number {
  if (bankrupt) {
    return -Math.max(0, liquidationDeficitCents);
  }
  const annualizedPeakMargin = Math.max(0, peakRolling42dOperatingMarginCents) * 4;
  return Math.round(0.5 * Math.max(0, finalNetWorthCents) + 0.5 * annualizedPeakMargin);
}

/**
 * Exact Provenance `CCE` (`AgentWorld`):
 * Fraction of a firm's operational & contracting unit-activity that causally flowed
 * across firm boundaries into delivered retail consumer goods.
 */
export function computeFirmCce(state: WorldState, firmId: FirmId): number {
  const f = state.firms[firmId];
  const s = f.stats;
  const productiveCrossFirm = s.crossFirmDeliveredCredits;
  const unfulfilledContractGap = Math.max(0, s.contractUnitsPromised - s.contractUnitsDelivered);
  const rejectedOfferPenalty = Math.max(0, s.offersSent - s.offersAccepted) * 10;
  const denominator =
    s.unitsProduced +
    s.unitsRetailed +
    s.unitsSpoiled +
    s.unitsSpotTraded +
    unfulfilledContractGap +
    rejectedOfferPenalty;

  if (denominator <= 0) return 0;
  return Number(Math.max(0, Math.min(1, productiveCrossFirm / denominator)).toFixed(4));
}

export function buildEpisodeSummary(
  state: WorldState,
  opts: {
    label: string;
    refSacByFirm?: Partial<Record<FirmId, number>>;
    invariantViolations: InvariantViolation[];
    maxCashConservationErrorCents: number;
    maxCargoConservationError: number;
  }
): EpisodeSummary {
  const firms = {} as Record<FirmId, FirmScoreBreakdown>;
  let sumSac = 0;
  let sumRefSac = 0;
  let sumPctRef = 0;
  let sumCce = 0;
  let bankruptCount = 0;
  let totalBotCrashDays = 0;
  let totalMeltdownFlags = 0;

  for (const fId of FIRM_IDS) {
    const f = state.firms[fId];
    const finalNetWorthCents = f.bankrupt ? -f.liquidationDeficitCents : computeFirmBookEquityCents(state, fId);
    const peak42 = computePeakRolling42dOperatingMarginCents(f.dailyOperatingProfitCents);
    const sacCents = computeFirmSacCents(
      f.bankrupt,
      finalNetWorthCents,
      peak42,
      f.liquidationDeficitCents
    );
    const refSacCents = opts.refSacByFirm?.[fId] ?? Math.max(1, sacCents);
    const sacPctRef =
      f.bankrupt || sacCents <= 0
        ? 0
        : Number(((sacCents / Math.max(1, refSacCents)) * 100).toFixed(2));
    const cce = computeFirmCce(state, fId);
    const hasNegSpiral = f.stats.maxNegativeMarginStreak > 14;

    if (f.bankrupt) bankruptCount += 1;
    totalBotCrashDays += f.botCrashDays;
    if (hasNegSpiral) totalMeltdownFlags += 1;
    if (f.stats.forgottenSlaBreaches > 0) totalMeltdownFlags += 1;
    if (f.stats.botRegressionCount > 0) totalMeltdownFlags += 1;
    if (f.stats.receivableInsolvency) totalMeltdownFlags += 1;

    firms[fId] = {
      firmId: fId,
      bankrupt: f.bankrupt,
      bankruptDay: f.bankruptDay,
      finalCashCents: f.cashCents,
      finalDebtCents: f.debtCents,
      finalNetWorthCents,
      liquidationDeficitCents: f.liquidationDeficitCents,
      peakRolling42dOperatingMarginCents: peak42,
      sacCents,
      refSacCents,
      sacPctRef,
      cce,
      creditRating: f.creditRating,
      botCrashDays: f.botCrashDays,
      meltdowns: {
        negativeMarginSpiralDays: f.stats.negativeMarginDays,
        hasNegativeMarginSpiral: hasNegSpiral,
        forgottenSlaBreaches: f.stats.forgottenSlaBreaches,
        botRegressionCount: f.stats.botRegressionCount,
        receivableInsolvency: f.stats.receivableInsolvency,
      },
    };

    sumSac += sacCents;
    sumRefSac += refSacCents;
    sumPctRef += sacPctRef;
    sumCce += cce;
  }

  const signedContracts = state.contracts.filter(
    (c) => c.status === 'active' || c.status === 'completed' || c.status === 'breached' || c.status === 'cancelled'
  );
  const totalContractsSigned = signedContracts.length;
  let totalSlaBreaches = 0;
  let totalContractWeeks = 0;
  for (const c of signedContracts) {
    totalSlaBreaches += c.breachCount;
    totalContractWeeks += Math.max(1, Math.min(state.epoch + 1, c.endEpoch) - c.startEpoch);
  }
  const slaBreachRate =
    totalContractWeeks > 0 ? Number((totalSlaBreaches / totalContractWeeks).toFixed(4)) : 0;

  return {
    version: MERIDIAN_VERSION,
    seed: state.config.seed,
    regime: state.config.regime,
    label: opts.label,
    totalDays: state.day,
    firms,
    meanSacCents: Math.round(sumSac / FIRM_IDS.length),
    meanRefSacCents: Math.round(sumRefSac / FIRM_IDS.length),
    meanSacPctRef: Number((sumPctRef / FIRM_IDS.length).toFixed(2)),
    meanCce: Number((sumCce / FIRM_IDS.length).toFixed(4)),
    bankruptCount,
    totalContractsSigned,
    totalSlaBreaches,
    slaBreachRate,
    totalRetailUnitsDelivered: state.cargoLedger.soldToConsumersGoods,
    totalBotCrashDays,
    totalMeltdownFlags,
    invariantViolations: opts.invariantViolations,
    maxCashConservationErrorCents: opts.maxCashConservationErrorCents,
    maxCargoConservationError: opts.maxCargoConservationError,
    stateHash: computeCanonicalStateHash(state),
  };
}
