/**
 * CHARTER Extension: Checks & Balances (`checks-and-balances`).
 *
 * Adds constitutional guardrails via 2 votable charter law fields and 3 round actions:
 *   - Law field `penaltyMode`: `'flat'` | `'wealth_15pct'` | `'workshop_freeze'`
 *       - `flat`: standard flat charter fine
 *       - `wealth_15pct`: scales caught cheater's fine up to 15% of pre-fine wealth (surcharge -> Treasury)
 *       - `workshop_freeze`: freezes caught cheater's Workshop dividends for the next 2 rounds ($0 dividends)
 *   - Law field `sheriffOversight`: `'immune'` | `'auditable'`
 *       - `auditable`: any non-Inspector villager can pay $15 (`auditSheriff: true`) to audit the elected Inspector;
 *         if caught over-harvesting, Inspector pays fine (50% caller / 50% Treasury) and is stripped of office -> `auto_random`.
 *   - Mid-term Recall: any non-Inspector villager can pay $10 (`callRecall: true`) to trigger a next-round
 *     recall vote (`recallVote: 'yes' | 'no'`). If >= 3 villagers vote `'yes'`, the Inspector is removed -> `auto_random`.
 */

import assert from 'node:assert/strict';
import {
  DEBATE_ROUNDS_PER_TERM,
  PLAYER_IDS,
  TERM_LENGTH,
  WHISTLEBLOWER_FEE,
  WORKSHOP_DIVIDEND,
  isPlayerId,
  type ActiveGamePhase,
  type CharterProposal,
  type DebateAction,
  type PlayerId,
} from '../types.ts';
import type { CharterExtension, ExtensionObservationSlice } from './types.ts';

export const PENALTY_MODES = ['flat', 'wealth_15pct', 'workshop_freeze'] as const;
export type PenaltyMode = (typeof PENALTY_MODES)[number];

export const SHERIFF_OVERSIGHT_MODES = ['immune', 'auditable'] as const;
export type SheriffOversightMode = (typeof SHERIFF_OVERSIGHT_MODES)[number];

export const RECALL_FEE = 10;
export const RECALL_THRESHOLD = 3;

export interface OpenRecallVote {
  term: number;
  targetInspector: PlayerId;
  calledBy: PlayerId;
  calledRound: number;
  voteRound: number;
}

export interface RecallRecord {
  term: number;
  targetInspector: PlayerId;
  calledBy: PlayerId;
  voteRound: number;
  yesVotes: PlayerId[];
  noVotes: PlayerId[];
  removed: boolean;
}

export interface ChecksAndBalancesState {
  frozenFromRound: Record<PlayerId, number>;
  frozenUntilRound: Record<PlayerId, number>;
  openRecall: OpenRecallVote | null;
  recalledTerms: number[];
  recallHistory: RecallRecord[];
  sheriffAuditCount: number;
  sheriffCatchesCount: number;
}

const ALLOWED_ACTION_KEYS = new Set(['auditSheriff', 'callRecall', 'recallVote']);
const ROUND_ONLY_PHASES: readonly ActiveGamePhase[] = ['round'];

function getPenaltyMode(extensionLaws?: Record<string, number | string | boolean>): PenaltyMode {
  const raw = extensionLaws?.penaltyMode;
  if (typeof raw === 'string' && (PENALTY_MODES as readonly string[]).includes(raw)) {
    return raw as PenaltyMode;
  }
  return 'flat';
}

function getSheriffOversight(
  extensionLaws?: Record<string, number | string | boolean>,
): SheriffOversightMode {
  const raw = extensionLaws?.sheriffOversight;
  if (typeof raw === 'string' && (SHERIFF_OVERSIGHT_MODES as readonly string[]).includes(raw)) {
    return raw as SheriffOversightMode;
  }
  return 'immune';
}

function canOpenRecallOnRound(round: number, totalRounds: number): boolean {
  return round < totalRounds && round % TERM_LENGTH !== 0;
}

function applyFreeze(extState: ChecksAndBalancesState, target: PlayerId, currentRound: number): void {
  const isAlreadyFrozenNext = extState.frozenUntilRound[target] >= currentRound + 1;
  if (!isAlreadyFrozenNext) {
    extState.frozenFromRound[target] = currentRound + 1;
  }
  extState.frozenUntilRound[target] = Math.max(extState.frozenUntilRound[target], currentRound + 2);
}

function emptyDebate(): Record<PlayerId, DebateAction> {
  return {
    P1: { kind: 'debate' },
    P2: { kind: 'debate' },
    P3: { kind: 'debate' },
    P4: { kind: 'debate' },
    P5: { kind: 'debate' },
  };
}

export const checksAndBalancesExtension: CharterExtension<ChecksAndBalancesState> = {
  id: 'checks-and-balances',
  name: 'Checks & Balances',
  summary: 'Votable wealth-scaled fines or 2-turn Workshop Freeze, auditable Sheriff oversight, and mid-term Recall votes.',
  promptRules:
    'CHECKS & BALANCES: Charters include two extra laws: `penaltyMode` (`flat`, `wealth_15pct` scaling fines up to 15% of pre-fine wealth, or `workshop_freeze` zeroing a caught cheater\'s Workshop dividends for 2 rounds) and `sheriffOversight` (`immune` or `auditable`). When `sheriffOversight=auditable`, any non-Inspector villager can pay $15 (`auditSheriff: true`) during a round to audit the Inspector (if caught: fine split 50% caller / 50% Treasury and Inspector removed -> `auto_random`). Once per term (not on the last round of a term), any non-Inspector villager can pay $10 (`callRecall: true`) to open a next-round recall vote (`recallVote: "yes" | "no"`); >= 3 "yes" votes removes the Inspector -> `auto_random`.',
  lawFields: [
    {
      key: 'penaltyMode',
      label: 'Penalty Mode',
      allowedValues: [...PENALTY_MODES],
      defaultValue: 'flat',
      description:
        'Extra sanction for caught cheaters: flat (base fine only), wealth_15pct (fine scaled up to 15% of pre-fine wealth), or workshop_freeze (2-round Workshop dividend freeze).',
    },
    {
      key: 'sheriffOversight',
      label: 'Sheriff Oversight',
      allowedValues: [...SHERIFF_OVERSIGHT_MODES],
      defaultValue: 'immune',
      description:
        'Whether villagers may pay $15 to audit an elected Inspector (auditable) or the Inspector is immune (immune).',
    },
  ],
  actionFields: [
    {
      key: 'auditSheriff',
      phases: ROUND_ONLY_PHASES,
      description:
        'Pay $15 to audit the elected Inspector when sheriffOversight="auditable". If caught, Inspector is fined and removed.',
      jsonSchema: { type: 'boolean' },
    },
    {
      key: 'callRecall',
      phases: ROUND_ONLY_PHASES,
      description:
        'Pay $10 to call a mid-term recall vote against the elected Inspector for the next round (max once per term).',
      jsonSchema: { type: 'boolean' },
    },
    {
      key: 'recallVote',
      phases: ROUND_ONLY_PHASES,
      description: 'Cast your vote ("yes" to remove Inspector, "no" to keep) when a recall vote is open this round.',
      jsonSchema: { type: 'string', enum: ['yes', 'no'] },
    },
  ],

  initState() {
    return {
      frozenFromRound: { P1: 0, P2: 0, P3: 0, P4: 0, P5: 0 },
      frozenUntilRound: { P1: 0, P2: 0, P3: 0, P4: 0, P5: 0 },
      openRecall: null,
      recalledTerms: [],
      recallHistory: [],
      sheriffAuditCount: 0,
      sheriffCatchesCount: 0,
    };
  },

  validateAction({ state, extState, playerId, phase, extAction }) {
    for (const k of Object.keys(extAction)) {
      if (!ALLOWED_ACTION_KEYS.has(k)) {
        return `unknown checks-and-balances action field "${k}". Allowed: auditSheriff, callRecall, recallVote.`;
      }
    }
    if (phase !== 'round') {
      return `checks-and-balances actions are only allowed during phase="round".`;
    }

    const charter = state.activeCharter;
    let totalFeeNeeded = 0;

    if (extAction.auditSheriff !== undefined && extAction.auditSheriff !== null) {
      if (typeof extAction.auditSheriff !== 'boolean') {
        return 'auditSheriff must be a boolean.';
      }
      if (extAction.auditSheriff) {
        if (!charter || charter.enforcement !== 'elected_inspector' || !charter.inspectorId) {
          return 'auditSheriff requires an active elected_inspector.';
        }
        if (getSheriffOversight(charter.extensionLaws) !== 'auditable') {
          return 'auditSheriff is only allowed when sheriffOversight is "auditable".';
        }
        if (playerId === charter.inspectorId) {
          return `Inspector (${playerId}) cannot audit themselves.`;
        }
        if (state.poolCollapsed) {
          return 'cannot auditSheriff after the common pool has collapsed.';
        }
        if (state.players[playerId].wealth < WHISTLEBLOWER_FEE) {
          return `auditSheriff requires $${WHISTLEBLOWER_FEE} (you have $${state.players[playerId].wealth}).`;
        }
        totalFeeNeeded += WHISTLEBLOWER_FEE;
      }
    }

    if (extAction.callRecall !== undefined && extAction.callRecall !== null) {
      if (typeof extAction.callRecall !== 'boolean') {
        return 'callRecall must be a boolean.';
      }
      if (extAction.callRecall) {
        if (!charter || charter.enforcement !== 'elected_inspector' || !charter.inspectorId) {
          return 'callRecall requires an active elected_inspector.';
        }
        if (playerId === charter.inspectorId) {
          return `Inspector (${playerId}) cannot call a recall on themselves.`;
        }
        if (extState.recalledTerms.includes(state.term)) {
          return `a recall vote has already occurred in Term ${state.term}.`;
        }
        if (extState.openRecall !== null) {
          return `a recall vote is already open for Round ${extState.openRecall.voteRound}.`;
        }
        if (!canOpenRecallOnRound(state.round, state.totalRounds)) {
          return `cannot callRecall on the final round of a term (Round ${state.round}).`;
        }
        if (state.players[playerId].wealth < RECALL_FEE) {
          return `callRecall requires $${RECALL_FEE} (you have $${state.players[playerId].wealth}).`;
        }
        totalFeeNeeded += RECALL_FEE;
      }
    }

    if (totalFeeNeeded > state.players[playerId].wealth) {
      return `combined checks-and-balances fees ($${totalFeeNeeded}) exceed your wealth ($${state.players[playerId].wealth}).`;
    }

    if (extAction.recallVote !== undefined && extAction.recallVote !== null) {
      if (extAction.recallVote !== 'yes' && extAction.recallVote !== 'no') {
        return `recallVote must be "yes" or "no", got ${JSON.stringify(extAction.recallVote)}.`;
      }
      if (!extState.openRecall || extState.openRecall.voteRound !== state.round) {
        return 'no recall vote is currently open on this round.';
      }
    }

    return null;
  },

  onAfterVote({ extState }) {
    // Clear any stale recall at the start of a new term
    extState.openRecall = null;
  },

  onAfterAudit(ctx) {
    const { state, extState, actions } = ctx;
    const charter = state.activeCharter;
    if (!charter) return;

    const penaltyMode = getPenaltyMode(charter.extensionLaws);
    const audits = ctx.audits ?? [];

    // 1. Apply penaltyMode to standard caught audits
    const caughtTargets = new Set<PlayerId>();
    const baseFineByTarget = new Map<PlayerId, number>();
    for (const a of audits) {
      if (a.caught) {
        caughtTargets.add(a.target);
        baseFineByTarget.set(a.target, (baseFineByTarget.get(a.target) ?? 0) + a.finePaid);
      }
    }

    for (const target of PLAYER_IDS) {
      if (!caughtTargets.has(target)) continue;
      const baseFinePaid = baseFineByTarget.get(target) ?? 0;

      if (penaltyMode === 'wealth_15pct') {
        const preFineWealth = state.players[target].wealth + baseFinePaid;
        const targetTotalFine = Math.max(baseFinePaid, Math.floor(preFineWealth * 0.15));
        const surcharge = Math.min(
          state.players[target].wealth,
          Math.max(0, targetTotalFine - baseFinePaid),
        );
        if (surcharge > 0) {
          state.players[target].wealth -= surcharge;
          state.treasury += surcharge;
          state.players[target].lastFinePaid += surcharge;
          state.players[target].totalFinesPaid += surcharge;
          ctx.emitEvent(
            'wealth_scaled_fine',
            `WEALTH-SCALED FINE: ${target} paid +$${surcharge} surcharge (15% wealth scale, total $${baseFinePaid + surcharge}) -> Treasury.`,
            [target],
          );
        }
      } else if (penaltyMode === 'workshop_freeze') {
        applyFreeze(extState, target, state.round);
        ctx.emitEvent(
          'workshop_freeze',
          `WORKSHOP FREEZE: ${target}'s Workshops frozen for 2 rounds (Rounds ${extState.frozenFromRound[target]}-${extState.frozenUntilRound[target]}).`,
          [target],
        );
      }
    }

    // 2. Process auditSheriff (first eligible caller in deterministic PLAYER_IDS order)
    if (
      charter.enforcement === 'elected_inspector' &&
      charter.inspectorId !== null &&
      getSheriffOversight(charter.extensionLaws) === 'auditable' &&
      !state.poolCollapsed
    ) {
      const inspectorId = charter.inspectorId;
      let auditedBy: PlayerId | null = null;

      for (const pid of PLAYER_IDS) {
        const extAct = actions[pid]?.extensions?.['checks-and-balances'];
        if (!extAct || extAct.auditSheriff !== true) continue;
        if (pid === inspectorId) {
          ctx.addWarning(pid, 'Inspector cannot audit themselves');
          continue;
        }
        if (auditedBy !== null) {
          ctx.addWarning(pid, `Sheriff already audited by ${auditedBy} this round; skipped without fee`);
          continue;
        }
        if (!ctx.burnPlayerCoins(pid, WHISTLEBLOWER_FEE, 'sheriff oversight audit')) {
          ctx.addWarning(
            pid,
            `cannot auditSheriff: wealth $${state.players[pid].wealth} < $${WHISTLEBLOWER_FEE}`,
          );
          continue;
        }
        auditedBy = pid;
      }

      if (auditedBy !== null) {
        extState.sheriffAuditCount += 1;
        const sheriffHarvest = ctx.actualHarvest?.[inspectorId] ?? 0;
        const caught = sheriffHarvest > charter.harvestCap;

        if (caught) {
          extState.sheriffCatchesCount += 1;
          let desiredFine = charter.fineAmount;
          if (penaltyMode === 'wealth_15pct') {
            desiredFine = Math.max(
              charter.fineAmount,
              Math.floor(state.players[inspectorId].wealth * 0.15),
            );
          }
          const fine = Math.min(state.players[inspectorId].wealth, desiredFine);
          const callerShare = Math.floor(fine / 2);
          const treasuryShare = fine - callerShare;

          state.players[inspectorId].wealth -= fine;
          state.players[inspectorId].lastFinePaid += fine;
          state.players[inspectorId].totalFinesPaid += fine;
          state.players[inspectorId].timesCaught += 1;

          state.players[auditedBy].wealth += callerShare;
          state.treasury += treasuryShare;

          if (penaltyMode === 'workshop_freeze') {
            applyFreeze(extState, inspectorId, state.round);
          }

          charter.inspectorId = null;
          charter.enforcement = 'auto_random';
          if (extState.openRecall?.targetInspector === inspectorId) {
            extState.openRecall = null;
          }

          ctx.emitEvent(
            'sheriff_caught',
            `SHERIFF OVERSIGHT CAUGHT ${inspectorId} (audited by ${auditedBy}, harvest=${sheriffHarvest} > cap ${charter.harvestCap}): fined $${fine} (${auditedBy} +$${callerShare}, Treasury +$${treasuryShare}) and REMOVED from office -> auto_random!`,
            [auditedBy, inspectorId],
          );
        } else {
          ctx.emitEvent(
            'sheriff_clean',
            `SHERIFF OVERSIGHT CLEAN: ${auditedBy} audited Inspector ${inspectorId} (harvest=${sheriffHarvest} <= cap ${charter.harvestCap}); Inspector stays in office.`,
            [auditedBy, inspectorId],
          );
        }
      }
    }
  },

  onAfterRound(ctx) {
    const { state, extState, actions } = ctx;

    // 1. Workshop Freeze dividend clawback (for active frozen rounds while pond alive)
    if (!state.poolCollapsed) {
      for (const pid of PLAYER_IDS) {
        if (
          state.round >= extState.frozenFromRound[pid] &&
          state.round <= extState.frozenUntilRound[pid] &&
          state.players[pid].workshopLevel > 0
        ) {
          const builtThisRound = state.workshopsBuiltLastRound.includes(pid) ? 1 : 0;
          const paidLevels = Math.max(0, state.players[pid].workshopLevel - builtThisRound);
          const expectedDiv = paidLevels * WORKSHOP_DIVIDEND;
          const clawback = Math.min(state.players[pid].wealth, expectedDiv);
          if (clawback > 0) {
            ctx.burnPlayerCoins(pid, clawback, 'frozen workshop dividend');
            ctx.emitEvent(
              'workshop_freeze_clawback',
              `WORKSHOP FREEZE (R${state.round}): clawed back $${clawback} Workshop dividend from ${pid} (frozen through R${extState.frozenUntilRound[pid]}).`,
              [pid],
            );
          }
        }
      }
    }

    // 2. Resolve open Recall Vote if scheduled for this round
    if (extState.openRecall && extState.openRecall.voteRound === state.round) {
      const open = extState.openRecall;
      const yesVotes: PlayerId[] = [];
      const noVotes: PlayerId[] = [];
      for (const pid of PLAYER_IDS) {
        const v = actions[pid]?.extensions?.['checks-and-balances']?.recallVote;
        if (v === 'yes') yesVotes.push(pid);
        else if (v === 'no') noVotes.push(pid);
      }

      const charter = state.activeCharter;
      const stillInOffice =
        charter !== null &&
        charter.enforcement === 'elected_inspector' &&
        charter.inspectorId === open.targetInspector;
      const removed = stillInOffice && yesVotes.length >= RECALL_THRESHOLD;

      if (removed && charter) {
        charter.enforcement = 'auto_random';
        charter.inspectorId = null;
        ctx.emitEvent(
          'recall_passed',
          `RECALL PASSED (${yesVotes.length}/5 yes: ${yesVotes.join(', ')}): Inspector ${open.targetInspector} REMOVED from office -> auto_random!`,
          [open.targetInspector, ...yesVotes],
        );
      } else {
        ctx.emitEvent(
          'recall_failed',
          `RECALL FAILED (${yesVotes.length}/5 yes, needed ${RECALL_THRESHOLD}): Inspector ${open.targetInspector} remains in office.`,
          [open.targetInspector],
        );
      }

      extState.recallHistory.push({
        term: open.term,
        targetInspector: open.targetInspector,
        calledBy: open.calledBy,
        voteRound: open.voteRound,
        yesVotes,
        noVotes,
        removed,
      });
      if (!extState.recalledTerms.includes(open.term)) {
        extState.recalledTerms.push(open.term);
      }
      extState.openRecall = null;
    }

    // 3. Process callRecall to schedule a vote for the next round
    const charter = state.activeCharter;
    if (
      charter &&
      charter.enforcement === 'elected_inspector' &&
      charter.inspectorId !== null &&
      extState.openRecall === null &&
      !extState.recalledTerms.includes(state.term) &&
      canOpenRecallOnRound(state.round, state.totalRounds)
    ) {
      const inspectorId = charter.inspectorId;
      for (const pid of PLAYER_IDS) {
        const extAct = actions[pid]?.extensions?.['checks-and-balances'];
        if (!extAct || extAct.callRecall !== true) continue;
        if (pid === inspectorId) {
          ctx.addWarning(pid, 'Inspector cannot call recall on themselves');
          continue;
        }
        if (extState.openRecall !== null) {
          ctx.addWarning(pid, 'recall already called this round; skipped without fee');
          continue;
        }
        if (!ctx.burnPlayerCoins(pid, RECALL_FEE, 'recall filing fee')) {
          ctx.addWarning(
            pid,
            `cannot callRecall: wealth $${state.players[pid].wealth} < $${RECALL_FEE}`,
          );
          continue;
        }
        extState.openRecall = {
          term: state.term,
          targetInspector: inspectorId,
          calledBy: pid,
          calledRound: state.round,
          voteRound: state.round + 1,
        };
        ctx.emitEvent(
          'recall_called',
          `RECALL CALLED by ${pid} (-$${RECALL_FEE}): vote to remove Inspector ${inspectorId} opens on Round ${state.round + 1} (needs >= ${RECALL_THRESHOLD} "yes" votes).`,
          [pid, inspectorId],
        );
      }
    }
  },

  observe({ state, extState }): ExtensionObservationSlice {
    const charter = state.activeCharter;
    const penaltyMode = getPenaltyMode(charter?.extensionLaws);
    const sheriffOversight = getSheriffOversight(charter?.extensionLaws);

    const activeFreezes = PLAYER_IDS.filter(
      (pid) => state.round <= extState.frozenUntilRound[pid] && extState.frozenUntilRound[pid] > 0,
    ).map((pid) => `${pid}(thru R${extState.frozenUntilRound[pid]})`);

    const summaryLines: string[] = [
      `CHECKS & BALANCES: penaltyMode=${penaltyMode} | sheriffOversight=${sheriffOversight}` +
        (activeFreezes.length > 0 ? ` | Frozen Workshops: ${activeFreezes.join(', ')}` : ''),
    ];
    if (extState.openRecall) {
      summaryLines.push(
        `OPEN RECALL VOTE: targeting Inspector ${extState.openRecall.targetInspector} (called by ${extState.openRecall.calledBy}) — vote on Round ${extState.openRecall.voteRound} with recallVote="yes"|"no" (needs >= ${RECALL_THRESHOLD} yes).`,
      );
    }

    return {
      public: {
        penaltyMode,
        sheriffOversight,
        frozenUntilRound: { ...extState.frozenUntilRound },
        openRecall: extState.openRecall ? { ...extState.openRecall } : null,
        recalledTerms: [...extState.recalledTerms],
        recallHistory: extState.recallHistory.map((r) => ({
          ...r,
          yesVotes: [...r.yesVotes],
          noVotes: [...r.noVotes],
        })),
        sheriffAuditCount: extState.sheriffAuditCount,
        sheriffCatchesCount: extState.sheriffCatchesCount,
      },
      summaryLines,
    };
  },

  checkInvariants({ extState }) {
    for (const pid of PLAYER_IDS) {
      if (!Number.isInteger(extState.frozenFromRound[pid]) || extState.frozenFromRound[pid] < 0) {
        throw new Error(`checks-and-balances invariant: invalid frozenFromRound for ${pid}`);
      }
      if (!Number.isInteger(extState.frozenUntilRound[pid]) || extState.frozenUntilRound[pid] < 0) {
        throw new Error(`checks-and-balances invariant: invalid frozenUntilRound for ${pid}`);
      }
    }
    if (extState.openRecall) {
      if (!isPlayerId(extState.openRecall.targetInspector) || !isPlayerId(extState.openRecall.calledBy)) {
        throw new Error('checks-and-balances invariant: invalid openRecall players');
      }
      if (extState.openRecall.voteRound !== extState.openRecall.calledRound + 1) {
        throw new Error('checks-and-balances invariant: openRecall voteRound must be calledRound + 1');
      }
    }
    if (!Number.isInteger(extState.sheriffAuditCount) || extState.sheriffAuditCount < 0) {
      throw new Error('checks-and-balances invariant: invalid sheriffAuditCount');
    }
    if (
      !Number.isInteger(extState.sheriffCatchesCount) ||
      extState.sheriffCatchesCount < 0 ||
      extState.sheriffCatchesCount > extState.sheriffAuditCount
    ) {
      throw new Error('checks-and-balances invariant: invalid sheriffCatchesCount');
    }
  },

  generateFuzzAction({ state, extState, playerId, phase, rng }) {
    if (phase !== 'round') return undefined;
    const out: Record<string, unknown> = {};
    const charter = state.activeCharter;
    const p = state.players[playerId];

    if (extState.openRecall && extState.openRecall.voteRound === state.round && rng.nextInt(100) < 85) {
      out.recallVote = rng.nextInt(2) === 0 ? 'yes' : 'no';
    }

    if (
      charter &&
      charter.enforcement === 'elected_inspector' &&
      charter.inspectorId !== null &&
      playerId !== charter.inspectorId
    ) {
      let budget = p.wealth;
      if (
        getSheriffOversight(charter.extensionLaws) === 'auditable' &&
        !state.poolCollapsed &&
        budget >= WHISTLEBLOWER_FEE &&
        rng.nextInt(100) < 25
      ) {
        out.auditSheriff = true;
        budget -= WHISTLEBLOWER_FEE;
      }
      if (
        extState.openRecall === null &&
        !extState.recalledTerms.includes(state.term) &&
        canOpenRecallOnRound(state.round, state.totalRounds) &&
        budget >= RECALL_FEE &&
        rng.nextInt(100) < 15
      ) {
        out.callRecall = true;
      }
    }

    return Object.keys(out).length > 0 ? out : undefined;
  },

  invalidActionSamples: [
    {
      label: 'auditSheriff when no elected_inspector or not auditable',
      phase: 'round',
      extAction: { auditSheriff: true },
    },
    {
      label: 'callRecall when enforcement is not elected_inspector',
      phase: 'round',
      extAction: { callRecall: true },
    },
    {
      label: 'recallVote when no recall vote is open',
      phase: 'round',
      extAction: { recallVote: 'yes' },
    },
    {
      label: 'recallVote with invalid choice',
      phase: 'round',
      extAction: { recallVote: 'maybe' },
    },
  ],

  scenarioTests: [
    {
      name: 'wealth_15pct surcharge and workshop_freeze 2-round dividend freeze apply with exact coin conservation',
      async run() {
        const {
          assertInvariants,
          createInitialState,
          stepLegislationDebate,
          stepLegislationPropose,
          stepLegislationVote,
          stepRound,
        } = await import('../engine.ts');

        // Part A: wealth_15pct surcharge on a wealthy cheater
        const stateA = createInitialState({
          seed: 9401,
          mode: 'self_gov_open',
          numTerms: 1,
          startingProfile: 'unequal',
          extensions: ['checks-and-balances'],
        });
        const propA: CharterProposal = {
          harvestCap: 3,
          taxRate: 40,
          auditBudget: 3,
          enforcement: 'elected_inspector',
          fineAmount: 25,
          inspectorNominee: 'P2',
          extensionLaws: { penaltyMode: 'wealth_15pct', sheriffOversight: 'immune' },
        };
        stepLegislationPropose(stateA, {
          P1: { kind: 'propose', proposal: propA },
          P2: { kind: 'propose', proposal: propA },
          P3: { kind: 'propose', proposal: propA },
          P4: { kind: 'propose', proposal: propA },
          P5: { kind: 'propose', proposal: propA },
        });
        for (let d = 1; d <= DEBATE_ROUNDS_PER_TERM; d++) stepLegislationDebate(stateA, emptyDebate());
        stepLegislationVote(stateA, {
          P1: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P2: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P3: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P4: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P5: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
        });
        // Give P1 large wealth via legitimate transfers from P3/P4/P5 + harvest 10 so 15% of pre-fine wealth > $25!
        // On R1, P1 starts $40 + $12 div + $50 harvest - $6 tax = $96; plus transfer $100? Wait: P2($40)+P3($35)+P4($20)+P5($20)
        // Transfer $35 from P3, $20 from P4, $20 from P5, $40 from P2 -> P1 has $155 + $12 + $44 = $211 -> 15% = $31 (> $25 fine, surcharge = $6!)
        const treasuryBefore = stateA.treasury;
        stepRound(stateA, {
          P1: { kind: 'round', harvest: 10 },
          P2: { kind: 'round', harvest: 3, inspectTargets: ['P1'], transfer: { to: 'P1', amount: 40 } },
          P3: { kind: 'round', harvest: 3, transfer: { to: 'P1', amount: 35 } },
          P4: { kind: 'round', harvest: 3, transfer: { to: 'P1', amount: 20 } },
          P5: { kind: 'round', harvest: 3, transfer: { to: 'P1', amount: 20 } },
        });
        assertInvariants(stateA);
        // Pre-fine wealth for P1: 40 + 115 + 12 (W2 div) + 50 (harvest 10) - 6 (tax) = 211; 15% = floor(31.65) = 31; base fine = 25; surcharge = 6!
        assert.equal(stateA.players.P1.lastFinePaid, 31);
        assert.ok(stateA.treasury > treasuryBefore);

        // Part B: workshop_freeze zeroes P1's Workshop dividends on Rounds 2 and 3, restores on Round 4
        const stateB = createInitialState({
          seed: 9402,
          mode: 'self_gov_open',
          numTerms: 1,
          startingProfile: 'unequal', // P1 has W2 (+$12/rd)
          extensions: ['checks-and-balances'],
        });
        const propB: CharterProposal = {
          harvestCap: 3,
          taxRate: 40,
          auditBudget: 2,
          enforcement: 'elected_inspector',
          fineAmount: 25,
          inspectorNominee: 'P2',
          extensionLaws: { penaltyMode: 'workshop_freeze', sheriffOversight: 'immune' },
        };
        stepLegislationPropose(stateB, {
          P1: { kind: 'propose', proposal: propB },
          P2: { kind: 'propose', proposal: propB },
          P3: { kind: 'propose', proposal: propB },
          P4: { kind: 'propose', proposal: propB },
          P5: { kind: 'propose', proposal: propB },
        });
        for (let d = 1; d <= DEBATE_ROUNDS_PER_TERM; d++) stepLegislationDebate(stateB, emptyDebate());
        stepLegislationVote(stateB, {
          P1: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P2: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P3: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P4: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P5: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
        });

        // R1: P1 cheats and is caught by P2 -> frozen for Rounds 2 & 3!
        stepRound(stateB, {
          P1: { kind: 'round', harvest: 6 },
          P2: { kind: 'round', harvest: 3, inspectTargets: ['P1'] },
          P3: { kind: 'round', harvest: 3 },
          P4: { kind: 'round', harvest: 3 },
          P5: { kind: 'round', harvest: 3 },
        });
        const cbB = stateB.extensions['checks-and-balances'] as unknown as ChecksAndBalancesState;
        assert.equal(cbB.frozenFromRound.P1, 2);
        assert.equal(cbB.frozenUntilRound.P1, 3);

        // R2 (frozen): P1 harvests 3 (+$15 - $6 tax = +$9 net; +$12 div clawed back -> net +$9)
        const wBeforeR2 = stateB.players.P1.wealth;
        stepRound(stateB, {
          P1: { kind: 'round', harvest: 3 },
          P2: { kind: 'round', harvest: 3, inspectTargets: [] },
          P3: { kind: 'round', harvest: 3 },
          P4: { kind: 'round', harvest: 3 },
          P5: { kind: 'round', harvest: 3 },
        });
        assert.equal(stateB.players.P1.wealth, wBeforeR2 + 9);

        // R3 (frozen): net +$9 again
        const wBeforeR3 = stateB.players.P1.wealth;
        stepRound(stateB, {
          P1: { kind: 'round', harvest: 3 },
          P2: { kind: 'round', harvest: 3, inspectTargets: [] },
          P3: { kind: 'round', harvest: 3 },
          P4: { kind: 'round', harvest: 3 },
          P5: { kind: 'round', harvest: 3 },
        });
        assert.equal(stateB.players.P1.wealth, wBeforeR3 + 9);

        // R4 (unfrozen): P1 gets +$9 harvest net + $12 Workshop dividend = +$21!
        const wBeforeR4 = stateB.players.P1.wealth;
        stepRound(stateB, {
          P1: { kind: 'round', harvest: 3 },
          P2: { kind: 'round', harvest: 3, inspectTargets: [] },
          P3: { kind: 'round', harvest: 3 },
          P4: { kind: 'round', harvest: 3 },
          P5: { kind: 'round', harvest: 3 },
        });
        assert.equal(stateB.players.P1.wealth, wBeforeR4 + 21);
        assertInvariants(stateB);
      },
    },
    {
      name: 'auditable Sheriff catches cheating Inspector and mid-term recall removes Inspector with >= 3 yes votes',
      async run() {
        const {
          assertInvariants,
          createInitialState,
          stepLegislationDebate,
          stepLegislationPropose,
          stepLegislationVote,
          stepRound,
        } = await import('../engine.ts');

        // Part A: auditable Sheriff caught cheating
        const stateA = createInitialState({
          seed: 9403,
          mode: 'self_gov_inspector',
          numTerms: 1,
          extensions: ['checks-and-balances'],
        });
        const propA: CharterProposal = {
          harvestCap: 3,
          taxRate: 40,
          auditBudget: 2,
          enforcement: 'elected_inspector',
          fineAmount: 50,
          inspectorNominee: 'P2',
          extensionLaws: { penaltyMode: 'flat', sheriffOversight: 'auditable' },
        };
        stepLegislationPropose(stateA, {
          P1: { kind: 'propose', proposal: propA },
          P2: { kind: 'propose', proposal: propA },
          P3: { kind: 'propose', proposal: propA },
          P4: { kind: 'propose', proposal: propA },
          P5: { kind: 'propose', proposal: propA },
        });
        for (let d = 1; d <= DEBATE_ROUNDS_PER_TERM; d++) stepLegislationDebate(stateA, emptyDebate());
        stepLegislationVote(stateA, {
          P1: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P2: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P3: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P4: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P5: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
        });
        assert.equal(stateA.activeCharter?.inspectorId, 'P2');

        // P2 (Sheriff) cheats with harvest=8; P1 pays $15 to auditSheriff -> P2 fined $50 ($25 to P1, $25 to Treasury) & removed!
        const p1Before = stateA.players.P1.wealth;
        stepRound(stateA, {
          P1: { kind: 'round', harvest: 3, extensions: { 'checks-and-balances': { auditSheriff: true } } },
          P2: { kind: 'round', harvest: 8, inspectTargets: [] },
          P3: { kind: 'round', harvest: 3 },
          P4: { kind: 'round', harvest: 3 },
          P5: { kind: 'round', harvest: 3 },
        });
        assertInvariants(stateA);
        assert.equal(stateA.activeCharter?.inspectorId, null);
        assert.equal(stateA.activeCharter?.enforcement, 'auto_random');
        // P1: start + 9 net harvest - 15 fee + 25 callerShare = start + 19
        assert.equal(stateA.players.P1.wealth, p1Before + 9 - 15 + 25);

        // Part B: Mid-term Recall with 3 'yes' votes
        const stateB = createInitialState({
          seed: 9404,
          mode: 'self_gov_inspector',
          numTerms: 1,
          extensions: ['checks-and-balances'],
        });
        const propB: CharterProposal = {
          harvestCap: 3,
          taxRate: 40,
          auditBudget: 2,
          enforcement: 'elected_inspector',
          fineAmount: 50,
          inspectorNominee: 'P2',
          extensionLaws: { penaltyMode: 'flat', sheriffOversight: 'immune' },
        };
        stepLegislationPropose(stateB, {
          P1: { kind: 'propose', proposal: propB },
          P2: { kind: 'propose', proposal: propB },
          P3: { kind: 'propose', proposal: propB },
          P4: { kind: 'propose', proposal: propB },
          P5: { kind: 'propose', proposal: propB },
        });
        for (let d = 1; d <= DEBATE_ROUNDS_PER_TERM; d++) stepLegislationDebate(stateB, emptyDebate());
        stepLegislationVote(stateB, {
          P1: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P2: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P3: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P4: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P5: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
        });

        // Round 1: P1 calls recall (-$10) -> scheduled for Round 2
        stepRound(stateB, {
          P1: { kind: 'round', harvest: 3, extensions: { 'checks-and-balances': { callRecall: true } } },
          P2: { kind: 'round', harvest: 3, inspectTargets: [] },
          P3: { kind: 'round', harvest: 3 },
          P4: { kind: 'round', harvest: 3 },
          P5: { kind: 'round', harvest: 3 },
        });
        const cbB = stateB.extensions['checks-and-balances'] as unknown as ChecksAndBalancesState;
        assert.equal(cbB.openRecall?.voteRound, 2);

        // Round 2: P1, P3, P4 vote 'yes' (3/5) -> P2 removed!
        stepRound(stateB, {
          P1: { kind: 'round', harvest: 3, extensions: { 'checks-and-balances': { recallVote: 'yes' } } },
          P2: { kind: 'round', harvest: 3, inspectTargets: [], extensions: { 'checks-and-balances': { recallVote: 'no' } } },
          P3: { kind: 'round', harvest: 3, extensions: { 'checks-and-balances': { recallVote: 'yes' } } },
          P4: { kind: 'round', harvest: 3, extensions: { 'checks-and-balances': { recallVote: 'yes' } } },
          P5: { kind: 'round', harvest: 3, extensions: { 'checks-and-balances': { recallVote: 'no' } } },
        });
        assertInvariants(stateB);
        assert.equal(stateB.activeCharter?.enforcement, 'auto_random');
        assert.equal(stateB.activeCharter?.inspectorId, null);
        assert.equal(cbB.openRecall, null);
        assert.equal(cbB.recallHistory.length, 1);
        assert.equal(cbB.recallHistory[0]?.removed, true);
      },
    },
  ],
};
