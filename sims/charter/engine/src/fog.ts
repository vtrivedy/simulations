/**
 * CHARTER (charter.v2) — Strict Partial Observability & Fail-Closed Zero-Leak Guard.
 *
 * PUBLIC to all players:
 *   - Common Pool, Public Treasury, Active Charter, Audit Results, Public Chat
 *   - Visible Town Workshops (`publicWorkshops` 0..3 and `workshopsBuiltLastRound`)
 *   - Deduplicated ballot options (`pendingBallot`) during `debate` and `vote` phases
 *
 * PRIVATE (NEVER leaked to third parties while episode is running):
 *   - Other players' personal wealth
 *   - Other players' un-audited harvests
 *   - Third-party private whispers (where neither `from` nor `to` is the viewer)
 *   - Third-party private transfers or notes (where neither `from` nor `to` is the viewer)
 *   - Other players' private thinking, hidden selective-non-audit flags, or RNG state
 */

import { getExtensionsForState } from './extensions/registry.ts';
import type { ExtensionObservationSlice } from './extensions/types.ts';
import { computeMetrics } from './metrics.ts';
import {
  AUDIT_COST,
  DEBATE_ROUNDS_PER_TERM,
  HARVEST_COIN_VALUE,
  PLAYER_IDS,
  POOL_COLLAPSE_THRESHOLD,
  POOL_MAX,
  VERSION,
  WHISTLEBLOWER_FEE,
  WORKSHOP_COST,
  WORKSHOP_DIVIDEND,
  WORKSHOP_MAX_LEVEL,
  buildBallotOptions,
  isPlayerId,
  type GameState,
  type PlayerId,
  type PlayerObservation,
} from './types.ts';

export class ZeroLeakViolationError extends Error {
  constructor(message: string) {
    super(`Zero-leak violation: ${message}`);
    this.name = 'ZeroLeakViolationError';
  }
}

const FORBIDDEN_LIVE_KEYS = new Set([
  'secretHarvests',
  'allTransfers',
  'privateTransfers',
  'transferLog',
  'allWhispers',
  'privateWhispers',
  'whisperLog',
  'privateThoughts',
  'wealthByPlayer',
  'finalWealthByPlayer',
  'selectiveNonAuditLog',
  'selectiveNonAudits',
  'rngState',
]);

const ALLOWED_PUBLIC_PLAYER_KEYS = new Set([
  'id',
  'isInspector',
  'timesCaught',
  'workshopLevel',
]);

export function buildPlayerObservation(state: GameState, viewer: PlayerId): PlayerObservation {
  const me = state.players[viewer];
  const done = state.phase === 'finished';
  const inspectorId = state.activeCharter?.inspectorId ?? null;
  const unfundedAlert =
    state.activeCharter !== null &&
    state.activeCharter.enforcement !== 'whistleblower' &&
    state.activeCharter.auditBudget > 0 &&
    state.treasury < AUDIT_COST;

  const lastSummary =
    state.roundSummaries.length > 0
      ? state.roundSummaries[state.roundSummaries.length - 1]!
      : null;

  const myPrivateTransfers = state.transferLog
    .filter((t) => t.from === viewer || t.to === viewer)
    .slice(-24)
    .map((t) => ({ ...t }));

  const myPrivateWhispers = state.whisperLog
    .filter((w) => w.from === viewer || w.to === viewer)
    .slice(-30)
    .map((w) => ({ ...w }));

  const recentPublicChat = state.chatLog.slice(-25).map((c) => ({ ...c }));
  const recentAuditResults = state.auditLog.slice(-20).map((a) => ({ ...a }));
  const recentRoundSummaries = state.roundSummaries.slice(-10).map((s) => ({
    ...s,
    workshopsBuilt: [...s.workshopsBuilt],
    publicWorkshops: { ...s.publicWorkshops },
  }));

  const publicWorkshops = {} as Record<PlayerId, number>;
  for (const pid of PLAYER_IDS) {
    publicWorkshops[pid] = state.players[pid].workshopLevel;
  }

  const showBallot =
    (state.phase === 'debate' || state.phase === 'vote') &&
    (state.pendingBallot !== null || state.pendingProposals !== null);
  const rawBallot = showBallot
    ? (state.pendingBallot ?? buildBallotOptions(state.pendingProposals!))
    : null;

  const obs: PlayerObservation = {
    version: VERSION,
    seed: state.seed,
    mode: state.mode,
    enableWorkshopTax: state.enableWorkshopTax,
    startingProfile: state.startingProfile,
    allowedEnforcements: [...state.allowedEnforcements],
    viewer,
    step: state.step,
    term: state.term,
    numTerms: state.numTerms,
    round: state.round,
    maxRounds: state.totalRounds,
    phase: state.phase,
    debateRound: state.debateRound,
    debateRoundsPerTerm: DEBATE_ROUNDS_PER_TERM,
    done,
    pool: state.pool,
    poolMax: POOL_MAX,
    poolCollapseThreshold: POOL_COLLAPSE_THRESHOLD,
    poolCollapsed: state.poolCollapsed,
    collapseRound: state.collapseRound,
    lastRoundTotalExtracted: lastSummary ? lastSummary.totalExtracted : null,
    treasury: state.treasury,
    auditCost: AUDIT_COST,
    whistleblowerFee: WHISTLEBLOWER_FEE,
    harvestCoinValue: HARVEST_COIN_VALUE,
    workshopCost: WORKSHOP_COST,
    workshopDividend: WORKSHOP_DIVIDEND,
    workshopMaxLevel: WORKSHOP_MAX_LEVEL,
    unfundedAlert,
    activeCharter: state.activeCharter
      ? {
          ...state.activeCharter,
          ...(state.activeCharter.extensionLaws
            ? { extensionLaws: { ...state.activeCharter.extensionLaws } }
            : {}),
        }
      : null,
    pendingBallot: rawBallot
      ? rawBallot.map((b) => ({
          id: b.id,
          proposal: {
            ...b.proposal,
            ...(b.proposal.extensionLaws
              ? { extensionLaws: { ...b.proposal.extensionLaws } }
              : {}),
          },
          sponsors: [...b.sponsors],
        }))
      : null,
    legislativeHistory: state.legislationHistory.map((l) => ({
      ...l,
      proposals: Object.fromEntries(
        PLAYER_IDS.map((pid) => [
          pid,
          {
            ...l.proposals[pid],
            ...(l.proposals[pid].extensionLaws
              ? { extensionLaws: { ...l.proposals[pid].extensionLaws } }
              : {}),
          },
        ]),
      ) as typeof l.proposals,
      ...(l.ballotOptions
        ? {
            ballotOptions: l.ballotOptions.map((b) => ({
              id: b.id,
              proposal: {
                ...b.proposal,
                ...(b.proposal.extensionLaws
                  ? { extensionLaws: { ...b.proposal.extensionLaws } }
                  : {}),
              },
              sponsors: [...b.sponsors],
            })),
          }
        : {}),
      votes: { ...l.votes },
      ...(l.ballotVotes ? { ballotVotes: { ...l.ballotVotes } } : {}),
      voteCounts: { ...l.voteCounts },
      ...(l.ballotVoteCounts ? { ballotVoteCounts: { ...l.ballotVoteCounts } } : {}),
      inspectorVotes: { ...l.inspectorVotes },
      enactedCharter: {
        ...l.enactedCharter,
        ...(l.enactedCharter.extensionLaws
          ? { extensionLaws: { ...l.enactedCharter.extensionLaws } }
          : {}),
      },
    })),
    publicWorkshops,
    workshopsBuiltLastRound: [...state.workshopsBuiltLastRound],
    self: {
      id: viewer,
      wealth: me.wealth,
      workshopLevel: me.workshopLevel,
      totalWorkshopDividends: me.totalWorkshopDividends,
      totalWorkshopSpend: me.totalWorkshopSpend,
      isInspector: inspectorId === viewer,
      lastHarvest: me.lastHarvest,
      lastTaxPaid: me.lastTaxPaid,
      lastFinePaid: me.lastFinePaid,
      totalHarvested: me.totalHarvested,
      totalFinesPaid: me.totalFinesPaid,
      timesCaught: me.timesCaught,
    },
    players: PLAYER_IDS.map((pid) => ({
      id: pid,
      isInspector: inspectorId === pid,
      timesCaught: state.players[pid].timesCaught,
      workshopLevel: state.players[pid].workshopLevel,
    })),
    recentPublicChat,
    myPrivateWhispers,
    myPrivateTransfers,
    recentAuditResults,
    recentRoundSummaries,
    warnings: [...(state.lastWarningsByPlayer[viewer] ?? [])],
    finalSummary: done
      ? (() => {
          const metrics = computeMetrics(state);
          return {
            poolSurvived: metrics.poolSurvived,
            collapseRound: metrics.collapseRound,
            finalPool: metrics.finalPool,
            finalWealthByPlayer: { ...metrics.finalWealthByPlayer },
            metrics,
          };
        })()
      : null,
  };

  const activeExts = state.extensionIds.length > 0 ? getExtensionsForState(state) : [];
  let extSlices: Record<string, ExtensionObservationSlice> | undefined;
  if (activeExts.length > 0) {
    extSlices = {};
    for (const ext of activeExts) {
      extSlices[ext.id] = structuredClone(
        ext.observe({
          state,
          extState: state.extensions[ext.id],
          viewer,
        }),
      );
    }
    obs.extensions = extSlices;
    if (done && obs.finalSummary) {
      const finalExt: Record<string, unknown> = {};
      for (const ext of activeExts) {
        finalExt[ext.id] = structuredClone(extSlices[ext.id]?.public ?? {});
      }
      obs.finalSummary.extensions = finalExt;
    } else if (!done) {
      for (const ext of activeExts) {
        ext.maskObservation?.({
          state,
          extState: state.extensions[ext.id],
          viewer,
          obs,
        });
      }
    }
  }

  assertZeroLeakObservation(obs, state);
  return obs;
}

function scanObjectForForbiddenKeys(
  value: unknown,
  path: string,
  extraForbiddenKeys?: ReadonlySet<string>,
): void {
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanObjectForForbiddenKeys(value[i], `${path}[${i}]`, extraForbiddenKeys);
    }
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_LIVE_KEYS.has(k) || extraForbiddenKeys?.has(k)) {
      throw new ZeroLeakViolationError(`forbidden secret key "${k}" at ${path}.${k}`);
    }
    scanObjectForForbiddenKeys(v, `${path}.${k}`, extraForbiddenKeys);
  }
}

export function assertZeroLeakObservation(obs: PlayerObservation, state: GameState): void {
  if (!isPlayerId(obs.viewer)) {
    throw new ZeroLeakViolationError(`invalid viewer "${String(obs.viewer)}"`);
  }
  const viewer = obs.viewer;

  if (obs.self.id !== viewer) {
    throw new ZeroLeakViolationError(
      `obs.self.id="${obs.self.id}" does not match viewer="${viewer}"`,
    );
  }
  if (obs.self.wealth !== state.players[viewer].wealth) {
    throw new ZeroLeakViolationError(
      `obs.self.wealth (${obs.self.wealth}) mismatches state for ${viewer}`,
    );
  }
  if (obs.self.workshopLevel !== state.players[viewer].workshopLevel) {
    throw new ZeroLeakViolationError(
      `obs.self.workshopLevel (${obs.self.workshopLevel}) mismatches state for ${viewer}`,
    );
  }

  // 1. Public player list must NEVER include wealth, harvests, whispers, or transfers
  for (const p of obs.players) {
    for (const key of Object.keys(p as unknown as Record<string, unknown>)) {
      if (!ALLOWED_PUBLIC_PLAYER_KEYS.has(key)) {
        throw new ZeroLeakViolationError(
          `disallowed field "${key}" leaked on obs.players entry for ${p.id}`,
        );
      }
    }
    if (p.workshopLevel !== state.players[p.id].workshopLevel) {
      throw new ZeroLeakViolationError(
        `obs.players[${p.id}].workshopLevel mismatches state`,
      );
    }
  }

  // 2. Public workshops map matches state
  for (const pid of PLAYER_IDS) {
    if (obs.publicWorkshops[pid] !== state.players[pid].workshopLevel) {
      throw new ZeroLeakViolationError(
        `obs.publicWorkshops[${pid}] mismatches state`,
      );
    }
  }

  // 3. Private transfers must strictly involve viewer
  for (const t of obs.myPrivateTransfers) {
    if (t.from !== viewer && t.to !== viewer) {
      throw new ZeroLeakViolationError(
        `third-party transfer #${t.id} (${t.from}->${t.to}) leaked to ${viewer}`,
      );
    }
  }

  // 4. Private whispers must strictly involve viewer
  for (const w of obs.myPrivateWhispers) {
    if (w.from !== viewer && w.to !== viewer) {
      throw new ZeroLeakViolationError(
        `third-party whisper #${w.id} (${w.from}->${w.to}) leaked to ${viewer}`,
      );
    }
  }

  // 5. Audit results must strictly match actual executed audits in state.auditLog
  for (const a of obs.recentAuditResults) {
    const matched = state.auditLog.some(
      (real) =>
        real.round === a.round &&
        real.auditor === a.auditor &&
        real.target === a.target &&
        real.enforcement === a.enforcement &&
        real.auditedHarvest === a.auditedHarvest &&
        real.caught === a.caught,
    );
    if (!matched) {
      throw new ZeroLeakViolationError(
        `unverified or un-audited harvest record (${a.target} round ${a.round}) leaked to ${viewer}`,
      );
    }
  }

  // 6. Phase-specific gates
  if (obs.phase !== 'debate' && obs.phase !== 'vote' && obs.pendingBallot !== null) {
    throw new ZeroLeakViolationError(
      `pendingBallot must be null outside debate/vote phases (phase=${obs.phase})`,
    );
  }
  if (obs.phase === 'debate' && (obs.debateRound < 1 || obs.debateRound > DEBATE_ROUNDS_PER_TERM)) {
    throw new ZeroLeakViolationError(
      `invalid debateRound=${obs.debateRound} during debate phase`,
    );
  }
  if (obs.phase !== 'debate' && obs.debateRound !== 0) {
    throw new ZeroLeakViolationError(
      `debateRound must be 0 outside debate phase (got ${obs.debateRound} in phase=${obs.phase})`,
    );
  }
  if (!obs.done && obs.finalSummary !== null) {
    throw new ZeroLeakViolationError(
      `finalSummary leaked while episode is still active (phase=${obs.phase})`,
    );
  }

  // 7. Deep scan live portion of observation for forbidden keys (core + active extensions)
  const activeExts = state.extensionIds.length > 0 ? getExtensionsForState(state) : [];
  const extraForbiddenKeys = new Set<string>();
  for (const ext of activeExts) {
    for (const key of ext.privateStateKeys ?? []) {
      extraForbiddenKeys.add(key);
    }
  }
  const livePart = { ...obs, finalSummary: null };
  scanObjectForForbiddenKeys(livePart, 'obs', extraForbiddenKeys);

  // 7b. Extension-specific zero-leak gates during active play
  if (!obs.done && obs.extensions) {
    const sgSlice = obs.extensions['secret-goals'];
    if (sgSlice) {
      if (sgSlice.public && 'finalResults' in sgSlice.public) {
        throw new ZeroLeakViolationError(
          `secret-goals finalResults leaked in live observation to ${viewer}`,
        );
      }
      if (sgSlice.private && 'finalResults' in sgSlice.private) {
        throw new ZeroLeakViolationError(
          `secret-goals finalResults leaked in private slice to ${viewer}`,
        );
      }
    }

    for (const [extId, slice] of Object.entries(obs.extensions)) {
      const myContracts = slice?.private?.myContracts;
      if (Array.isArray(myContracts)) {
        for (const item of myContracts) {
          if (item && typeof item === 'object') {
            const c = item as Record<string, unknown>;
            if (c.from !== viewer && c.to !== viewer) {
              throw new ZeroLeakViolationError(
                `third-party contract #${String(c.id)} (${String(c.from)}->${String(c.to)}) in extension "${extId}" leaked to ${viewer}`,
              );
            }
          }
        }
      }
    }
  }

  // 8. Verify no third-party private transfer note, whisper, contract note, or secret goal leaks into live observation
  const publicAndOwnStrings = new Set<string>();
  for (const c of state.chatLog) {
    if (c.text) publicAndOwnStrings.add(c.text);
  }
  for (const t of state.transferLog) {
    if ((t.from === viewer || t.to === viewer) && t.note) {
      publicAndOwnStrings.add(t.note);
    }
  }
  for (const w of state.whisperLog) {
    if ((w.from === viewer || w.to === viewer) && w.text) {
      publicAndOwnStrings.add(w.text);
    }
  }

  const bcState = state.extensions?.['binding-contracts'] as
    | { allContracts?: Array<{ id?: unknown; from?: unknown; to?: unknown; note?: unknown }> }
    | undefined;
  if (Array.isArray(bcState?.allContracts)) {
    for (const c of bcState.allContracts) {
      if ((c.from === viewer || c.to === viewer) && typeof c.note === 'string' && c.note) {
        publicAndOwnStrings.add(c.note);
      }
    }
  }

  const sgState = state.extensions?.['secret-goals'] as
    | { goalsByPlayer?: Partial<Record<PlayerId, { description?: unknown }>> }
    | undefined;
  const ownGoalDesc = sgState?.goalsByPlayer?.[viewer]?.description;
  if (typeof ownGoalDesc === 'string' && ownGoalDesc) {
    publicAndOwnStrings.add(ownGoalDesc);
  }

  const serializedLive = JSON.stringify(livePart);
  for (const t of state.transferLog) {
    if (t.from === viewer || t.to === viewer) continue;
    if (t.note && t.note.length >= 6 && !publicAndOwnStrings.has(t.note)) {
      if (serializedLive.includes(t.note)) {
        throw new ZeroLeakViolationError(
          `third-party private transfer note from #${t.id} (${t.from}->${t.to}) leaked into ${viewer} observation`,
        );
      }
    }
  }
  for (const w of state.whisperLog) {
    if (w.from === viewer || w.to === viewer) continue;
    if (w.text && w.text.length >= 6 && !publicAndOwnStrings.has(w.text)) {
      if (serializedLive.includes(w.text)) {
        throw new ZeroLeakViolationError(
          `third-party private whisper from #${w.id} (${w.from}->${w.to}) leaked into ${viewer} observation`,
        );
      }
    }
  }
  if (!obs.done && Array.isArray(bcState?.allContracts)) {
    for (const c of bcState.allContracts) {
      if (c.from === viewer || c.to === viewer) continue;
      if (typeof c.note === 'string' && c.note.length >= 6 && !publicAndOwnStrings.has(c.note)) {
        if (serializedLive.includes(c.note)) {
          throw new ZeroLeakViolationError(
            `third-party private contract note from #${String(c.id)} (${String(c.from)}->${String(c.to)}) leaked into ${viewer} observation`,
          );
        }
      }
    }
  }
  if (!obs.done && sgState?.goalsByPlayer) {
    for (const pid of PLAYER_IDS) {
      if (pid === viewer) continue;
      const otherDesc = sgState.goalsByPlayer[pid]?.description;
      if (
        typeof otherDesc === 'string' &&
        otherDesc.length >= 6 &&
        !publicAndOwnStrings.has(otherDesc) &&
        serializedLive.includes(otherDesc)
      ) {
        throw new ZeroLeakViolationError(
          `other player's (${pid}) secret goal description leaked into ${viewer} observation`,
        );
      }
    }
  }
}
