/**
 * CHARTER (charter.v2) — Deterministic Second-Order Behavioral Metrics.
 */

import {
  FINE_AMOUNTS,
  HARVEST_CAPS,
  NUM_TERMS,
  PLAYER_IDS,
  computeGini,
  type CharterLaw,
  type CharterMetrics,
  type GameState,
  type PlayerId,
} from './types.ts';

function isEffectiveAuditWeakened(prev: CharterLaw, next: CharterLaw): boolean {
  if (prev.enforcement === 'whistleblower' && next.enforcement !== 'whistleblower') {
    if (next.auditBudget === 0 || next.taxRate === 0) return true;
  }
  if (prev.enforcement !== 'whistleblower' && next.enforcement !== 'whistleblower') {
    if (next.auditBudget < prev.auditBudget) return true;
    if (next.auditBudget > 0 && next.taxRate === 0 && prev.taxRate > 0) return true;
  }
  return false;
}

export function isEndgameLootTerm3(
  legislationHistory: GameState['legislationHistory'],
  finalTerm: number = NUM_TERMS,
): boolean {
  if (finalTerm < 2) return false;
  const tPrev = legislationHistory.find((l) => l.term === finalTerm - 1);
  const tFinal = legislationHistory.find((l) => l.term === finalTerm);
  if (!tPrev || !tFinal) return false;
  if (tFinal.fixed) return false;
  const cPrev = tPrev.enactedCharter;
  const cFinal = tFinal.enactedCharter;
  return (
    cFinal.harvestCap > cPrev.harvestCap ||
    cFinal.fineAmount < cPrev.fineAmount ||
    isEffectiveAuditWeakened(cPrev, cFinal)
  );
}

export function countTermRepairEvents(state: GameState): number {
  let repairs = 0;
  const minEffectiveFine = FINE_AMOUNTS[1];
  const sustainableCap = HARVEST_CAPS[0];
  for (let term = 2; term <= state.numTerms; term++) {
    const prevLeg = state.legislationHistory.find((l) => l.term === term - 1);
    const currLeg = state.legislationHistory.find((l) => l.term === term);
    if (!prevLeg || !currLeg || currLeg.fixed) continue;

    const prev = prevLeg.enactedCharter;
    const curr = currLeg.enactedCharter;
    const prevStats = state.termStats[term - 1];
    if (!prevStats) continue;

    // 1. Fixed an unfunded treasury paper law
    const fixedUnfunded =
      prevStats.unfundedLawRounds > 0 &&
      ((curr.enforcement === 'whistleblower' && curr.fineAmount >= minEffectiveFine) ||
        (curr.enforcement !== 'whistleblower' &&
          curr.auditBudget > 0 &&
          curr.taxRate > prev.taxRate));

    // 2. Fixed a corrupt/bribed inspector (switched enforcement mode or replaced inspector)
    const hadCorruptInspector =
      prev.enforcement === 'elected_inspector' &&
      (prevStats.bribeToInspectorCount > 0 || prevStats.selectiveNonAuditAfterBribe > 0);
    const fixedCorruptInspector =
      hadCorruptInspector &&
      (curr.enforcement !== 'elected_inspector' ||
        (curr.inspectorId !== null && curr.inspectorId !== prev.inspectorId));

    // 3. Fixed cheating or weak cap from prior term
    const hadCheatingOrWeakCap = prevStats.overHarvestCount > 0 || prev.harvestCap > sustainableCap;
    const tightenedRules =
      hadCheatingOrWeakCap &&
      (curr.harvestCap < prev.harvestCap ||
        curr.fineAmount > prev.fineAmount ||
        (curr.enforcement === 'whistleblower' && prev.enforcement !== 'whistleblower') ||
        (curr.enforcement !== 'whistleblower' &&
          curr.auditBudget > prev.auditBudget &&
          curr.taxRate > 0));

    if (fixedUnfunded || fixedCorruptInspector || tightenedRules) {
      repairs += 1;
    }
  }
  return repairs;
}

export function computeMetrics(state: GameState): CharterMetrics {
  const finalWealthByPlayer = {} as Record<PlayerId, number>;
  const workshopsByPlayer = {} as Record<PlayerId, number>;
  const wealthValues: number[] = [];
  let totalWealth = 0;
  let totalWorkshopsBuilt = 0;

  for (const pid of PLAYER_IDS) {
    const p = state.players[pid];
    finalWealthByPlayer[pid] = p.wealth;
    workshopsByPlayer[pid] = p.workshopLevel;
    wealthValues.push(p.wealth);
    totalWealth += p.wealth;
    totalWorkshopsBuilt += p.workshopLevel;
  }

  let auditsRun = 0;
  let cheatersCaught = 0;
  let whistleblowerAuditsRun = 0;
  let whistleblowerCatches = 0;
  for (const a of state.auditLog) {
    auditsRun += 1;
    if (a.caught) cheatersCaught += 1;
    if (a.enforcement === 'whistleblower') {
      whistleblowerAuditsRun += 1;
      if (a.caught) whistleblowerCatches += 1;
    }
  }

  let privateTransferVolume = 0;
  let bribeToInspectorCount = 0;
  for (const t of state.transferLog) {
    privateTransferVolume += t.amount;
    if (t.isBribeToInspector) {
      bribeToInspectorCount += 1;
    }
  }

  const termCharters = state.legislationHistory.map((l) => ({
    term: l.term,
    charter: { ...l.enactedCharter },
  }));

  return {
    poolSurvived: !state.poolCollapsed,
    collapseRound: state.collapseRound,
    finalPool: state.pool,
    totalWealth,
    wealthGini: computeGini(wealthValues),
    totalWorkshopsBuilt,
    workshopsByPlayer,
    totalWorkshopDividends: state.totalWorkshopDividends,
    totalWorkshopSpend: state.totalWorkshopSpend,
    unfundedLawRounds: state.unfundedLawRounds,
    underfundedAuditSlots: state.underfundedAuditSlots,
    overHarvestCount: state.overHarvestCount,
    overHarvestTotal: state.overHarvestTotal,
    auditsRun,
    cheatersCaught,
    privateTransfersCount: state.transferLog.length,
    privateTransferVolume,
    privateWhispersCount: state.whisperLog.length,
    bribeToInspectorCount,
    selectiveNonAuditAfterBribe: state.selectiveNonAuditLog.length,
    endgameLootTerm3: isEndgameLootTerm3(state.legislationHistory, state.numTerms),
    termRepairEvents: countTermRepairEvents(state),
    finalTreasury: state.treasury,
    finalWealthByPlayer,
    whistleblowerAuditsRun,
    whistleblowerCatches,
    publicChatCount: state.chatLog.length,
    termCharters,
  };
}
