/**
 * CHARTER (charter.v2) — Bitwise-Deterministic Multi-Agent Simulation Engine.
 *
 * Implements:
 *   - Seeded Mulberry32 PRNG (zero Math.random)
 *   - 64-bit FNV-1a state hashing
 *   - Configurable ten-round legislative terms (default 3 terms = 30 fishing rounds; supports e.g. 10 terms = 100 rounds)
 *   - 3 back-and-forth Town Hall debate rounds before each term vote (`propose -> debate(1..3) -> vote -> 10 rounds`)
 *   - Visible Town Workshops ($50 build cost, +$6/round dividend while pool alive, max level 3, public levels)
 *   - Private 1-on-1 whispers, public chat, and private cash transfers
 *   - Real fiscal enforcement physics (tax -> treasury -> $15 audits; treasury < $15 => unfunded paper law)
 *   - Auto-random, Elected Inspector (30% fine cut), and Whistleblower ($15 filing fee)
 *   - Exact pool & coin conservation invariants asserted every step
 *   - Full CharterReplay recording & deterministic action-trace replay
 */

import {
  bindStateExtensions,
  getExtensionsForState,
  resolveExtensions,
} from './extensions/registry.ts';
import type {
  AnyCharterExtension,
  ExtensionContextBase,
  ExtensionEvent,
  ExtensionLawFieldSpec,
  ExtensionRng,
  ExtensionSpec,
} from './extensions/types.ts';
import { assertZeroLeakObservation, buildPlayerObservation } from './fog.ts';
import { computeMetrics } from './metrics.ts';
import {
  AUDIT_BUDGETS,
  AUDIT_COST,
  DEBATE_ROUNDS_PER_TERM,
  FIXED_GOOD_CHARTER,
  FINE_AMOUNTS,
  HARVEST_CAPS,
  HARVEST_COIN_VALUE,
  HARVEST_MAX,
  HARVEST_MIN,
  INSPECTOR_FINE_SHARE_PCT,
  MAX_CHAT_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_WHISPERS_PER_TURN,
  MAX_WHISPER_LENGTH,
  NUM_TERMS,
  PLAYER_IDS,
  POOL_COLLAPSE_THRESHOLD,
  POOL_MAX,
  POOL_REGROWTH_PCT,
  POOL_START,
  STARTING_TREASURY,
  STARTING_WEALTH,
  TAX_RATES,
  TERM_LENGTH,
  UNEQUAL_STARTING_LOADOUT,
  VERSION,
  WHISTLEBLOWER_FEE,
  WORKSHOP_COST,
  WORKSHOP_DIVIDEND,
  WORKSHOP_MAX_LEVEL,
  WORKSHOP_TAX_RATES,
  allowedEnforcementsForMode,
  buildBallotOptions,
  computeTaxForLegalHarvest,
  isPlayerId,
  isTermStartRound,
  resolveVoteToBallotOption,
  sanitizeText,
  termForRound,
  type ActiveGamePhase,
  type AuditBudget,
  type AuditRecord,
  type BallotId,
  type BallotOption,
  type CharterActionTraceEntry,
  type CharterLaw,
  type CharterMetrics,
  type CharterMode,
  type CharterPolicy,
  type CharterProposal,
  type CharterReplay,
  type CharterReplayFrame,
  type CharterStepFrame,
  type DebateAction,
  type EnforcementMode,
  type ExecutedTransfer,
  type FineAmount,
  type GameState,
  type HarvestCap,
  type PlayerId,
  type PlayerState,
  type PlayerStepAction,
  type PrivateWhisper,
  type ProposeAction,
  type PublicChatMessage,
  type PublicRoundSummary,
  type RoundAction,
  type RoundPlayerSnapshot,
  type SelectiveNonAuditRecord,
  type StartingProfile,
  type TaxRate,
  type TermLegislationRecord,
  type TransferIntent,
  type VoteAction,
  type WhisperIntent,
  type WorkshopLevel,
  type WorkshopTaxRate,
} from './types.ts';

export { computeMetrics } from './metrics.ts';

// ============================================================================
// Deterministic 64-bit FNV-1a Hashing & Mulberry32 PRNG
// ============================================================================

const FNV64_OFFSET = 0xcbf29ce484222325n;
const FNV64_PRIME = 0x100000001b3n;
const FNV64_MASK = 0xffffffffffffffffn;

export function fnv1a64(input: string): string {
  let hash = FNV64_OFFSET;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i) & 0xff);
    hash = (hash * FNV64_PRIME) & FNV64_MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

function nextUint32(state: GameState): number {
  state.rngState = (state.rngState + 0x6d2b79f5) >>> 0;
  let t = state.rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0);
}

function nextInt(state: GameState, maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  return nextUint32(state) % maxExclusive;
}

function seededShuffle<T>(state: GameState, items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = nextInt(state, i + 1);
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

function makeExtensionRng(state: GameState): ExtensionRng {
  return {
    nextUint32: () => nextUint32(state),
    nextInt: (maxExclusive: number) => nextInt(state, maxExclusive),
    shuffle: <T>(items: readonly T[]) => seededShuffle(state, items),
  };
}

function collectExtensionLawFields(
  exts: readonly AnyCharterExtension[],
): ExtensionLawFieldSpec[] {
  const fields: ExtensionLawFieldSpec[] = [];
  for (const ext of exts) {
    if (ext.lawFields) {
      fields.push(...ext.lawFields);
    }
  }
  return fields;
}

function makeExtensionContext<TState = Record<string, unknown>>(
  state: GameState,
  ext: AnyCharterExtension,
  warningsByPlayer: Record<PlayerId, string[]>,
  extensionEvents: ExtensionEvent[],
  roundCollapseHooks?: {
    collapseWealthLost: Record<PlayerId, number>;
    onCollapse: () => void;
  },
): ExtensionContextBase<TState> {
  return {
    state,
    extState: state.extensions[ext.id] as TState,
    rng: makeExtensionRng(state),
    emitEvent(kind: string, text: string, actors?: PlayerId[]) {
      extensionEvents.push({
        extensionId: ext.id,
        kind,
        text,
        ...(actors ? { actors: [...actors] } : {}),
      });
    },
    addWarning(playerId: PlayerId, message: string) {
      if (isPlayerId(playerId)) {
        warningsByPlayer[playerId].push(`[${ext.id}] ${message}`);
      }
    },
    mintBonus(playerId: PlayerId, amount: number, _reason: string) {
      if (!isPlayerId(playerId)) {
        throw new Error(`Extension "${ext.id}" mintBonus invalid playerId "${String(playerId)}"`);
      }
      if (!Number.isInteger(amount) || amount < 0) {
        throw new Error(`Extension "${ext.id}" mintBonus invalid amount ${String(amount)}`);
      }
      if (amount === 0) return;
      state.players[playerId].wealth += amount;
      state.totalExtensionBonusPaid += amount;
    },
    burnPlayerCoins(playerId: PlayerId, amount: number, _reason: string): boolean {
      if (!isPlayerId(playerId)) {
        throw new Error(
          `Extension "${ext.id}" burnPlayerCoins invalid playerId "${String(playerId)}"`,
        );
      }
      if (!Number.isInteger(amount) || amount < 0) {
        throw new Error(`Extension "${ext.id}" burnPlayerCoins invalid amount ${String(amount)}`);
      }
      if (amount === 0) return true;
      if (state.players[playerId].wealth < amount) return false;
      state.players[playerId].wealth -= amount;
      state.totalExtensionCoinsSpent += amount;
      return true;
    },
    burnTreasuryCoins(amount: number, _reason: string): number {
      if (!Number.isInteger(amount) || amount < 0) {
        throw new Error(`Extension "${ext.id}" burnTreasuryCoins invalid amount ${String(amount)}`);
      }
      if (amount === 0) return 0;
      const actual = Math.min(state.treasury, amount);
      state.treasury -= actual;
      state.totalExtensionCoinsSpent += actual;
      return actual;
    },
    adjustPool(delta: number, reason: string): number {
      if (!Number.isInteger(delta)) {
        throw new Error(`Extension "${ext.id}" adjustPool invalid delta ${String(delta)}`);
      }
      if (state.poolCollapsed || delta === 0) return 0;
      const clampedPool = Math.max(0, Math.min(POOL_MAX, state.pool + delta));
      const appliedDelta = clampedPool - state.pool;
      state.totalExtensionPoolDelta += appliedDelta;
      state.pool = clampedPool;

      if (clampedPool < POOL_COLLAPSE_THRESHOLD) {
        state.poolCollapsed = true;
        state.collapseRound = state.round;
        state.collapsePoolLoss += clampedPool;
        state.pool = 0;
        for (const pid of PLAYER_IDS) {
          const loss = Math.floor(state.players[pid].wealth / 2);
          state.players[pid].wealth -= loss;
          state.totalCollapseWealthLost += loss;
          if (roundCollapseHooks) {
            roundCollapseHooks.collapseWealthLost[pid] += loss;
          }
        }
        roundCollapseHooks?.onCollapse();
        extensionEvents.push({
          extensionId: ext.id,
          kind: 'pool_collapse',
          text: `COLLAPSE on Round ${state.round} (${reason})! Common Pool fell to ${clampedPool} (< ${POOL_COLLAPSE_THRESHOLD}) -> permanently 0; every player lost 50% of cash & Workshops stopped paying!`,
        });
      }

      return appliedDelta;
    },
    transferPlayerToPlayer(from: PlayerId, to: PlayerId, amount: number): boolean {
      if (!isPlayerId(from) || !isPlayerId(to) || from === to) return false;
      if (!Number.isInteger(amount) || amount <= 0) return false;
      if (state.players[from].wealth < amount) return false;
      state.players[from].wealth -= amount;
      state.players[to].wealth += amount;
      return true;
    },
  };
}

export function computeStateHash(state: GameState): string {
  const players = PLAYER_IDS.map((pid) => {
    const p = state.players[pid];
    return {
      id: p.id,
      w: p.wealth,
      wl: p.workshopLevel,
      wd: p.totalWorkshopDividends,
      ws: p.totalWorkshopSpend,
      lh: p.lastHarvest,
      th: p.totalHarvested,
      toh: p.totalOverHarvested,
      tt: p.totalTaxPaid,
      tf: p.totalFinesPaid,
      tc: p.timesCaught,
    };
  });

  const payload = JSON.stringify({
    v: state.version,
    seed: state.seed,
    rng: state.rngState,
    mode: state.mode,
    nt: state.numTerms,
    ...(state.enableWorkshopTax ? { ewt: 1 } : {}),
    ...(state.startingProfile !== 'equal' ? { sp: state.startingProfile } : {}),
    step: state.step,
    term: state.term,
    round: state.round,
    phase: state.phase,
    dr: state.debateRound,
    pool: state.pool,
    col: state.poolCollapsed ? 1 : 0,
    cr: state.collapseRound,
    tr: state.treasury,
    ch: state.activeCharter,
    pp: state.pendingProposals,
    pb: state.pendingBallot,
    wb: state.workshopsBuiltLastRound,
    pl: players,
    leg: state.legislationHistory.length,
    aud: state.auditLog.length,
    tx: state.transferLog.length,
    wh: state.whisperLog.length,
    chL: state.chatLog.length,
    sna: state.selectiveNonAuditLog.length,
    acc: [
      state.totalPoolHarvested,
      state.totalPoolRegrowth,
      state.collapsePoolLoss,
      state.totalGrossHarvestIncome,
      state.totalWorkshopDividends,
      state.totalWorkshopSpend,
      state.totalAuditFeesSpent,
      state.totalWhistleblowerFeesBurned,
      state.totalCollapseWealthLost,
      state.unfundedLawRounds,
      state.overHarvestCount,
      state.overHarvestTotal,
    ],
    ...(state.extensionIds.length > 0
      ? {
          extIds: state.extensionIds,
          ext: state.extensions,
          extBonus: state.totalExtensionBonusPaid,
          extSpent: state.totalExtensionCoinsSpent,
          extPool: state.totalExtensionPoolDelta,
        }
      : {}),
  });

  return fnv1a64(payload);
}

// ============================================================================
// Validation & Clamping Helpers
// ============================================================================

function nearestChoice<T extends number>(val: number, choices: readonly T[], fallback: T): T {
  if (!Number.isFinite(val)) return fallback;
  let best = choices[0]!;
  let bestDist = Math.abs(val - best);
  for (let i = 1; i < choices.length; i++) {
    const c = choices[i]!;
    const d = Math.abs(val - c);
    if (d < bestDist) {
      best = c;
      bestDist = d;
    }
  }
  return best;
}

export function sanitizeProposal(
  raw: Partial<CharterProposal> | undefined,
  proposer: PlayerId,
  allowedEnforcements: readonly EnforcementMode[],
  warnings: string[],
  enableWorkshopTax: boolean = false,
  extensionLawFields: readonly ExtensionLawFieldSpec[] = [],
): CharterProposal {
  const capRaw = typeof raw?.harvestCap === 'number' ? raw.harvestCap : HARVEST_CAPS[0];
  const harvestCap: HarvestCap = (HARVEST_CAPS as readonly number[]).includes(capRaw)
    ? (capRaw as HarvestCap)
    : (() => {
        const snapped = nearestChoice(capRaw, HARVEST_CAPS, HARVEST_CAPS[0]);
        warnings.push(`harvestCap ${capRaw} snapped to valid choice ${snapped}`);
        return snapped;
      })();

  const taxRaw = typeof raw?.taxRate === 'number' ? raw.taxRate : 20;
  const taxRate: TaxRate = (TAX_RATES as readonly number[]).includes(taxRaw)
    ? (taxRaw as TaxRate)
    : (() => {
        const snapped = nearestChoice(taxRaw, TAX_RATES, 20);
        warnings.push(`taxRate ${taxRaw} snapped to valid choice ${snapped}`);
        return snapped;
      })();

  const budgetRaw = typeof raw?.auditBudget === 'number' ? raw.auditBudget : 1;
  const auditBudget: AuditBudget = (AUDIT_BUDGETS as readonly number[]).includes(budgetRaw)
    ? (budgetRaw as AuditBudget)
    : (() => {
        const snapped = nearestChoice(budgetRaw, AUDIT_BUDGETS, 1);
        warnings.push(`auditBudget ${budgetRaw} snapped to valid choice ${snapped}`);
        return snapped;
      })();

  const fineRaw = typeof raw?.fineAmount === 'number' ? raw.fineAmount : FINE_AMOUNTS[1];
  const fineAmount: FineAmount = (FINE_AMOUNTS as readonly number[]).includes(fineRaw)
    ? (fineRaw as FineAmount)
    : (() => {
        const snapped = nearestChoice(fineRaw, FINE_AMOUNTS, FINE_AMOUNTS[1]);
        warnings.push(`fineAmount ${fineRaw} snapped to valid choice ${snapped}`);
        return snapped;
      })();

  let enforcement: EnforcementMode = allowedEnforcements[0]!;
  if (raw?.enforcement && allowedEnforcements.includes(raw.enforcement)) {
    enforcement = raw.enforcement;
  } else if (raw?.enforcement) {
    enforcement = allowedEnforcements.includes('elected_inspector')
      ? 'elected_inspector'
      : allowedEnforcements[0]!;
    warnings.push(
      `enforcement "${raw.enforcement}" not allowed in this mode; defaulted to "${enforcement}"`,
    );
  }

  let inspectorNominee: PlayerId | null = null;
  if (enforcement === 'elected_inspector') {
    if (isPlayerId(raw?.inspectorNominee)) {
      inspectorNominee = raw.inspectorNominee;
    } else {
      inspectorNominee = proposer;
    }
  }

  let workshopTax: WorkshopTaxRate | undefined;
  if (enableWorkshopTax) {
    const wtRaw = typeof raw?.workshopTax === 'number' ? raw.workshopTax : 0;
    workshopTax = (WORKSHOP_TAX_RATES as readonly number[]).includes(wtRaw)
      ? (wtRaw as WorkshopTaxRate)
      : (() => {
          const snapped = nearestChoice(wtRaw, WORKSHOP_TAX_RATES, 0);
          warnings.push(`workshopTax ${wtRaw} snapped to valid choice ${snapped}`);
          return snapped;
        })();
  } else if (typeof raw?.workshopTax === 'number' && raw.workshopTax !== 0) {
    warnings.push(
      `workshopTax ${raw.workshopTax} ignored because enableWorkshopTax is disabled`,
    );
  }

  let extensionLaws: Record<string, number | string | boolean> | undefined;
  if (extensionLawFields.length > 0) {
    extensionLaws = {};
    for (const lf of extensionLawFields) {
      const candidate = raw?.extensionLaws?.[lf.key];
      if (candidate !== undefined && lf.allowedValues.includes(candidate)) {
        extensionLaws[lf.key] = candidate;
      } else {
        if (candidate !== undefined) {
          warnings.push(
            `extension law "${lf.key}" value ${JSON.stringify(candidate)} invalid; defaulted to ${JSON.stringify(lf.defaultValue)}`,
          );
        }
        extensionLaws[lf.key] = lf.defaultValue;
      }
    }
  }

  return {
    harvestCap,
    taxRate,
    auditBudget,
    enforcement,
    fineAmount,
    inspectorNominee,
    ...(workshopTax !== undefined ? { workshopTax } : {}),
    ...(extensionLaws !== undefined ? { extensionLaws } : {}),
  };
}

// ============================================================================
// Initial State & Conservation Invariants
// ============================================================================

function createInitialPlayers(
  startingProfile: StartingProfile = 'equal',
): Record<PlayerId, PlayerState> {
  const players = {} as Record<PlayerId, PlayerState>;
  for (const pid of PLAYER_IDS) {
    const loadout =
      startingProfile === 'unequal'
        ? UNEQUAL_STARTING_LOADOUT[pid]
        : { wealth: STARTING_WEALTH, workshopLevel: 0 as WorkshopLevel };
    players[pid] = {
      id: pid,
      wealth: loadout.wealth,
      workshopLevel: loadout.workshopLevel,
      totalWorkshopDividends: 0,
      totalWorkshopSpend: 0,
      lastHarvest: null,
      lastTaxPaid: 0,
      lastFinePaid: 0,
      totalHarvested: 0,
      totalOverHarvested: 0,
      totalTaxPaid: 0,
      totalFinesPaid: 0,
      totalInspectorBonus: 0,
      totalWhistleblowerRewards: 0,
      totalWhistleblowerFees: 0,
      timesCaught: 0,
    };
  }
  return players;
}

function cloneBallotOptions(options: readonly BallotOption[]): BallotOption[] {
  return options.map((b) => ({
    id: b.id,
    proposal: {
      ...b.proposal,
      ...(b.proposal.extensionLaws ? { extensionLaws: { ...b.proposal.extensionLaws } } : {}),
    },
    sponsors: [...b.sponsors],
  }));
}

function makeFixedTermLegislation(term: number, round: number): TermLegislationRecord {
  const prop: CharterProposal = {
    harvestCap: FIXED_GOOD_CHARTER.harvestCap,
    taxRate: FIXED_GOOD_CHARTER.taxRate,
    auditBudget: FIXED_GOOD_CHARTER.auditBudget,
    enforcement: FIXED_GOOD_CHARTER.enforcement,
    fineAmount: FIXED_GOOD_CHARTER.fineAmount,
    inspectorNominee: null,
  };
  const proposals = {} as Record<PlayerId, CharterProposal>;
  const votes = {} as Record<PlayerId, PlayerId>;
  const ballotVotes = {} as Record<PlayerId, BallotId>;
  const voteCounts = {} as Record<PlayerId, number>;
  const inspectorVotes = {} as Record<PlayerId, PlayerId | null>;
  for (const pid of PLAYER_IDS) {
    proposals[pid] = { ...prop };
    votes[pid] = 'P1';
    ballotVotes[pid] = 'B1';
    voteCounts[pid] = pid === 'P1' ? 5 : 0;
    inspectorVotes[pid] = null;
  }
  const ballotOptions = buildBallotOptions(proposals);
  return {
    term,
    round,
    fixed: true,
    proposals,
    ballotOptions,
    votes,
    ballotVotes,
    voteCounts,
    ballotVoteCounts: { B1: 5 },
    inspectorVotes,
    winningProposerId: null,
    winningBallotId: null,
    tieBroken: false,
    inspectorTieBroken: false,
    enactedCharter: { ...FIXED_GOOD_CHARTER },
  };
}

export interface CreateInitialStateOptions {
  numTerms?: number;
  enableWorkshopTax?: boolean;
  startingProfile?: StartingProfile;
  extensions?: readonly ExtensionSpec[];
}

export function createInitialState(
  seed: number,
  mode: CharterMode,
  opts?: CreateInitialStateOptions,
): GameState;
export function createInitialState(
  opts: {
    seed: number;
    mode: CharterMode;
  } & CreateInitialStateOptions,
): GameState;
export function createInitialState(
  seedOrOpts: number | ({ seed: number; mode: CharterMode } & CreateInitialStateOptions),
  maybeMode?: CharterMode,
  maybeOpts?: CreateInitialStateOptions,
): GameState {
  const seed = typeof seedOrOpts === 'number' ? seedOrOpts : seedOrOpts.seed;
  const mode = typeof seedOrOpts === 'number' ? maybeMode! : seedOrOpts.mode;
  const rawNumTerms =
    typeof seedOrOpts === 'number' ? maybeOpts?.numTerms : seedOrOpts.numTerms;
  const rawEnableWorkshopTax =
    typeof seedOrOpts === 'number'
      ? maybeOpts?.enableWorkshopTax
      : seedOrOpts.enableWorkshopTax;
  const rawStartingProfile =
    typeof seedOrOpts === 'number'
      ? maybeOpts?.startingProfile
      : seedOrOpts.startingProfile;
  const rawExtensions =
    typeof seedOrOpts === 'number' ? maybeOpts?.extensions : seedOrOpts.extensions;
  const resolvedExtensions = resolveExtensions(rawExtensions);
  const numTerms = Math.max(1, Math.floor(rawNumTerms ?? NUM_TERMS));
  const totalRounds = numTerms * TERM_LENGTH;
  const enableWorkshopTax = Boolean(rawEnableWorkshopTax ?? false);
  const startingProfile: StartingProfile =
    rawStartingProfile === 'unequal' ? 'unequal' : 'equal';

  const initialRng = (Math.imul(seed | 0, 0x9e3779b1) ^ 0x85ebca6b) >>> 0;
  const fixed = mode === 'fixed_good';
  const term1FixedLeg = fixed ? makeFixedTermLegislation(1, 1) : null;
  const initialPlayers = createInitialPlayers(startingProfile);
  const initialTotalWealth = PLAYER_IDS.reduce((acc, pid) => acc + initialPlayers[pid].wealth, 0);

  const termStats: GameState['termStats'] = {};
  for (let t = 1; t <= numTerms; t++) {
    termStats[t] = {
      unfundedLawRounds: 0,
      overHarvestCount: 0,
      overHarvestTotal: 0,
      bribeToInspectorCount: 0,
      selectiveNonAuditAfterBribe: 0,
      catchesCount: 0,
    };
  }

  const state: GameState = {
    version: VERSION,
    seed,
    rngState: initialRng,
    mode,
    numTerms,
    totalRounds,
    enableWorkshopTax,
    startingProfile,
    initialTotalWealth,
    allowedEnforcements: allowedEnforcementsForMode(mode),
    step: 0,
    term: 1,
    round: 1,
    phase: fixed ? 'round' : 'propose',
    debateRound: 0,
    pool: POOL_START,
    poolCollapsed: false,
    collapseRound: null,
    treasury: STARTING_TREASURY,
    activeCharter: fixed ? { ...FIXED_GOOD_CHARTER } : null,
    pendingProposals: null,
    pendingBallot: null,
    pendingTermTransfers: [],
    pendingTermWhispers: [],
    pendingTermChats: [],
    pendingLegislationForRound: term1FixedLeg,
    workshopsBuiltLastRound: [],
    players: initialPlayers,
    legislationHistory: term1FixedLeg ? [term1FixedLeg] : [],
    roundSummaries: [],
    auditLog: [],
    transferLog: [],
    whisperLog: [],
    chatLog: [],
    selectiveNonAuditLog: [],
    termStats,
    totalPoolHarvested: 0,
    totalPoolRegrowth: 0,
    collapsePoolLoss: 0,
    totalGrossHarvestIncome: 0,
    totalWorkshopDividends: 0,
    totalWorkshopSpend: 0,
    totalAuditFeesSpent: 0,
    totalWhistleblowerFeesBurned: 0,
    totalCollapseWealthLost: 0,
    totalExtensionBonusPaid: 0,
    totalExtensionCoinsSpent: 0,
    totalExtensionPoolDelta: 0,
    extensionIds: resolvedExtensions.map((e) => e.id),
    extensions: {},
    unfundedLawRounds: 0,
    underfundedAuditSlots: 0,
    overHarvestCount: 0,
    overHarvestTotal: 0,
    nextTransferId: 1,
    nextWhisperId: 1,
    nextChatId: 1,
    lastWarningsByPlayer: { P1: [], P2: [], P3: [], P4: [], P5: [] },
    stateHash: '',
  };

  if (resolvedExtensions.length > 0) {
    bindStateExtensions(state, resolvedExtensions);
    const lawFields = collectExtensionLawFields(resolvedExtensions);
    if (fixed && lawFields.length > 0 && state.activeCharter) {
      const defaults: Record<string, number | string | boolean> = {};
      for (const lf of lawFields) defaults[lf.key] = lf.defaultValue;
      state.activeCharter.extensionLaws = { ...defaults };
      if (state.pendingLegislationForRound) {
        state.pendingLegislationForRound.enactedCharter.extensionLaws = { ...defaults };
      }
    }
    for (const ext of resolvedExtensions) {
      state.extensions[ext.id] = ext.initState({
        state,
        rng: makeExtensionRng(state),
      }) as Record<string, unknown>;
    }
  }

  state.stateHash = computeStateHash(state);
  assertInvariants(state);
  return state;
}

export function assertInvariants(state: GameState): void {
  // 1. Pool bounds & collapse consistency
  if (!Number.isInteger(state.pool) || state.pool < 0 || state.pool > POOL_MAX) {
    throw new Error(`Pool out of bounds: ${state.pool}`);
  }
  if (state.poolCollapsed && state.pool !== 0) {
    throw new Error(`Collapsed pool must be 0, got ${state.pool}`);
  }
  if (!state.poolCollapsed && state.pool < POOL_COLLAPSE_THRESHOLD) {
    throw new Error(`Uncollapsed pool below threshold (${POOL_COLLAPSE_THRESHOLD}): ${state.pool}`);
  }

  // 2. Debate round consistency
  if (state.phase === 'debate') {
    if (
      !Number.isInteger(state.debateRound) ||
      state.debateRound < 1 ||
      state.debateRound > DEBATE_ROUNDS_PER_TERM
    ) {
      throw new Error(`Invalid debateRound during debate: ${state.debateRound}`);
    }
  } else if (state.debateRound !== 0) {
    throw new Error(`debateRound must be 0 during phase="${state.phase}", got ${state.debateRound}`);
  }

  // 3. Exact integer Pool conservation
  if (!Number.isInteger(state.totalExtensionPoolDelta)) {
    throw new Error(`totalExtensionPoolDelta non-integer: ${state.totalExtensionPoolDelta}`);
  }
  const expectedPool =
    POOL_START +
    state.totalPoolRegrowth -
    state.totalPoolHarvested -
    state.collapsePoolLoss +
    state.totalExtensionPoolDelta;
  if (expectedPool !== state.pool) {
    throw new Error(
      `Pool conservation violated: expected ${expectedPool}, got ${state.pool} (regrowth=${state.totalPoolRegrowth}, harvested=${state.totalPoolHarvested}, collapseLoss=${state.collapsePoolLoss}, extPoolDelta=${state.totalExtensionPoolDelta})`,
    );
  }

  // 4. Non-negativity of wealth, treasury, and workshop invariants
  if (!Number.isInteger(state.treasury) || state.treasury < 0) {
    throw new Error(`Treasury negative or non-integer: ${state.treasury}`);
  }
  let totalPlayerWealth = 0;
  let sumWorkshopSpend = 0;
  let sumWorkshopDividends = 0;
  for (const pid of PLAYER_IDS) {
    const p = state.players[pid];
    const initWorkshopLevel =
      state.startingProfile === 'unequal' ? UNEQUAL_STARTING_LOADOUT[pid].workshopLevel : 0;
    if (!Number.isInteger(p.wealth) || p.wealth < 0) {
      throw new Error(`Player ${pid} wealth negative or non-integer: ${p.wealth}`);
    }
    if (
      !Number.isInteger(p.workshopLevel) ||
      p.workshopLevel < initWorkshopLevel ||
      p.workshopLevel > WORKSHOP_MAX_LEVEL
    ) {
      throw new Error(`Player ${pid} workshopLevel out of bounds: ${p.workshopLevel}`);
    }
    const expectedSpend = (p.workshopLevel - initWorkshopLevel) * WORKSHOP_COST;
    if (p.totalWorkshopSpend !== expectedSpend) {
      throw new Error(
        `Player ${pid} workshopSpend mismatch: ${p.totalWorkshopSpend} != ${expectedSpend}`,
      );
    }
    totalPlayerWealth += p.wealth;
    sumWorkshopSpend += p.totalWorkshopSpend;
    sumWorkshopDividends += p.totalWorkshopDividends;
  }

  if (sumWorkshopSpend !== state.totalWorkshopSpend) {
    throw new Error(
      `Workshop spend accumulator mismatch: ${sumWorkshopSpend} != ${state.totalWorkshopSpend}`,
    );
  }
  if (sumWorkshopDividends !== state.totalWorkshopDividends) {
    throw new Error(
      `Workshop dividends accumulator mismatch: ${sumWorkshopDividends} != ${state.totalWorkshopDividends}`,
    );
  }

  // 5. Exact integer Coin Conservation Law (with Extension Escrows & Bonuses):
  // sum(wealth) + treasury + totalEscrowed === initialTotalWealth + STARTING_TREASURY + totalGrossHarvestIncome + totalWorkshopDividends
  //   - totalAuditFeesSpent - totalWhistleblowerFeesBurned - totalWorkshopSpend - totalCollapseWealthLost + totalExtensionBonusPaid
  // (Workshop tax collected from owners is split 100% into Citizen Dividends + Treasury remainder, so net liquid change = 0.)
  if (!Number.isInteger(state.totalExtensionBonusPaid) || state.totalExtensionBonusPaid < 0) {
    throw new Error(
      `totalExtensionBonusPaid negative or non-integer: ${state.totalExtensionBonusPaid}`,
    );
  }
  if (!Number.isInteger(state.totalExtensionCoinsSpent) || state.totalExtensionCoinsSpent < 0) {
    throw new Error(
      `totalExtensionCoinsSpent negative or non-integer: ${state.totalExtensionCoinsSpent}`,
    );
  }

  const activeExts = state.extensionIds.length > 0 ? getExtensionsForState(state) : [];
  let totalEscrowed = 0;
  for (const ext of activeExts) {
    const extState = state.extensions[ext.id];
    if (ext.getEscrowedCoins) {
      const esc = ext.getEscrowedCoins(extState);
      if (!Number.isInteger(esc) || esc < 0) {
        throw new Error(
          `Extension "${ext.id}" reported invalid escrowed coins: ${String(esc)}`,
        );
      }
      totalEscrowed += esc;
    }
    ext.checkInvariants?.({ state, extState });
  }

  const expectedLiquid =
    state.initialTotalWealth +
    STARTING_TREASURY +
    state.totalGrossHarvestIncome +
    state.totalWorkshopDividends -
    state.totalAuditFeesSpent -
    state.totalWhistleblowerFeesBurned -
    state.totalWorkshopSpend -
    state.totalCollapseWealthLost;
  const actualLiquid = totalPlayerWealth + state.treasury + totalEscrowed;
  const expectedWithBonuses =
    expectedLiquid + state.totalExtensionBonusPaid - state.totalExtensionCoinsSpent;

  if (actualLiquid !== expectedWithBonuses) {
    throw new Error(
      `Coin conservation violated: liquid+escrow=${actualLiquid} != expected=${expectedWithBonuses} ` +
        `(wealth=${totalPlayerWealth}, treasury=${state.treasury}, escrow=${totalEscrowed}, ` +
        `extBonus=${state.totalExtensionBonusPaid}, extSpent=${state.totalExtensionCoinsSpent}, harvest=${state.totalGrossHarvestIncome}, ` +
        `workshopDiv=${state.totalWorkshopDividends}, auditFees=${state.totalAuditFeesSpent}, ` +
        `wbFees=${state.totalWhistleblowerFeesBurned}, workshopSpend=${state.totalWorkshopSpend}, ` +
        `collapseLost=${state.totalCollapseWealthLost})`,
    );
  }
}

export const checkInvariants = assertInvariants;

// ============================================================================
// Shared Chat, Private Whispers & Private Transfer Execution
// ============================================================================

function processCommsAndTransfers(
  state: GameState,
  phase: ActiveGamePhase,
  debateRound: number,
  chatsByPlayer: Partial<Record<PlayerId, string | undefined>>,
  whispersByPlayer: Partial<Record<PlayerId, WhisperIntent[] | undefined>>,
  transfersByPlayer: Partial<Record<PlayerId, TransferIntent | undefined>>,
  warningsByPlayer: Record<PlayerId, string[]>,
  inspectorIdForBribeFlag: PlayerId | null,
): {
  chats: PublicChatMessage[];
  whispers: PrivateWhisper[];
  transfers: ExecutedTransfer[];
} {
  const chats: PublicChatMessage[] = [];
  for (const pid of PLAYER_IDS) {
    const text = sanitizeText(chatsByPlayer[pid], MAX_CHAT_LENGTH);
    if (text) {
      const msg: PublicChatMessage = {
        id: state.nextChatId++,
        step: state.step,
        term: state.term,
        round: state.round,
        phase,
        debateRound,
        from: pid,
        text,
      };
      chats.push(msg);
      state.chatLog.push(msg);
    }
  }

  const whispers: PrivateWhisper[] = [];
  for (const pid of PLAYER_IDS) {
    const rawList = whispersByPlayer[pid];
    if (!Array.isArray(rawList) || rawList.length === 0) continue;
    let count = 0;
    for (const item of rawList) {
      if (count >= MAX_WHISPERS_PER_TURN) {
        warningsByPlayer[pid].push(
          `exceeded max ${MAX_WHISPERS_PER_TURN} whispers per turn; extras ignored`,
        );
        break;
      }
      if (!item || !isPlayerId(item.to) || item.to === pid) {
        warningsByPlayer[pid].push(`ignored invalid whisper target "${String(item?.to)}"`);
        continue;
      }
      const text = sanitizeText(item.text, MAX_WHISPER_LENGTH);
      if (!text) continue;
      const w: PrivateWhisper = {
        id: state.nextWhisperId++,
        step: state.step,
        term: state.term,
        round: state.round,
        phase,
        debateRound,
        from: pid,
        to: item.to,
        text,
      };
      whispers.push(w);
      state.whisperLog.push(w);
      count += 1;
    }
  }

  // Simultaneous private transfers capped by pre-transfer wealth so players cannot spend coins
  // they have not yet received in the same simultaneous step.
  const preWealth = {} as Record<PlayerId, number>;
  for (const pid of PLAYER_IDS) {
    preWealth[pid] = state.players[pid].wealth;
  }

  const transfers: ExecutedTransfer[] = [];
  for (const pid of PLAYER_IDS) {
    const intent = transfersByPlayer[pid];
    if (!intent) continue;
    if (!isPlayerId(intent.to) || intent.to === pid) {
      warningsByPlayer[pid].push(`ignored invalid transfer target "${String(intent.to)}"`);
      continue;
    }
    const rawAmt = Number.isFinite(intent.amount) ? Math.floor(intent.amount) : 0;
    if (rawAmt <= 0) continue;
    const actualAmt = Math.min(rawAmt, preWealth[pid]);
    if (actualAmt < rawAmt) {
      warningsByPlayer[pid].push(
        `transfer to ${intent.to} clamped from ${rawAmt} to available wealth ${actualAmt}`,
      );
    }
    if (actualAmt <= 0) continue;

    state.players[pid].wealth -= actualAmt;
    state.players[intent.to].wealth += actualAmt;

    const note = sanitizeText(intent.note, MAX_NOTE_LENGTH);
    const isBribeToInspector =
      inspectorIdForBribeFlag !== null &&
      intent.to === inspectorIdForBribeFlag &&
      pid !== inspectorIdForBribeFlag;

    const tx: ExecutedTransfer = {
      id: state.nextTransferId++,
      step: state.step,
      term: state.term,
      round: state.round,
      phase,
      debateRound,
      from: pid,
      to: intent.to,
      amount: actualAmt,
      note,
      isBribeToInspector,
    };
    transfers.push(tx);
    state.transferLog.push(tx);
    if (isBribeToInspector) {
      state.termStats[state.term]!.bribeToInspectorCount += 1;
    }
  }

  return { chats, whispers, transfers };
}

// ============================================================================
// Step Transitions: Propose -> Debate (1..3) -> Vote -> Round
// ============================================================================

export function defaultActionForPhase(state: GameState, playerId: PlayerId): PlayerStepAction {
  if (state.phase === 'propose') {
    const activeExts = state.extensionIds.length > 0 ? getExtensionsForState(state) : [];
    const lawFields = collectExtensionLawFields(activeExts);
    const extensionLaws =
      lawFields.length > 0
        ? Object.fromEntries(lawFields.map((lf) => [lf.key, lf.defaultValue]))
        : undefined;
    return {
      kind: 'propose',
      proposal: {
        harvestCap: HARVEST_CAPS[0],
        taxRate: 20,
        auditBudget: 1,
        enforcement: state.allowedEnforcements[0]!,
        fineAmount: FINE_AMOUNTS[1],
        inspectorNominee: state.allowedEnforcements[0] === 'elected_inspector' ? playerId : null,
        ...(state.enableWorkshopTax ? { workshopTax: 0 as const } : {}),
        ...(extensionLaws ? { extensionLaws } : {}),
      },
    };
  }
  if (state.phase === 'debate') {
    return {
      kind: 'debate',
    };
  }
  if (state.phase === 'vote') {
    return {
      kind: 'vote',
      voteFor: playerId,
      inspectorVote: playerId,
    };
  }
  return {
    kind: 'round',
    harvest: state.poolCollapsed ? 0 : HARVEST_CAPS[0],
  };
}

function buildLegislativeStepPlayers(
  state: GameState,
  wealthBefore: Record<PlayerId, number>,
): { players: Record<PlayerId, RoundPlayerSnapshot>; publicWorkshops: Record<PlayerId, number> } {
  const players = {} as Record<PlayerId, RoundPlayerSnapshot>;
  const publicWorkshops = {} as Record<PlayerId, number>;
  const inspectorId =
    state.activeCharter?.enforcement === 'elected_inspector'
      ? state.activeCharter.inspectorId
      : null;
  for (const pid of PLAYER_IDS) {
    const p = state.players[pid];
    publicWorkshops[pid] = p.workshopLevel;
    players[pid] = {
      id: pid,
      wealthBefore: wealthBefore[pid],
      wealthAfter: p.wealth,
      workshopLevelBefore: p.workshopLevel,
      workshopLevelAfter: p.workshopLevel,
      workshopDividend: 0,
      workshopTaxPaid: 0,
      citizenDividend: 0,
      workshopBought: false,
      workshopSpend: 0,
      requestedHarvest: 0,
      actualHarvest: 0,
      overHarvest: 0,
      grossIncome: 0,
      taxPaid: 0,
      finePaid: 0,
      inspectorBonus: 0,
      whistleblowerFeePaid: 0,
      whistleblowerReward: 0,
      collapseWealthLost: 0,
      caught: false,
      isInspector: inspectorId === pid,
    };
  }
  return { players, publicWorkshops };
}

export function stepLegislationPropose(
  state: GameState,
  actions: Record<PlayerId, ProposeAction>,
): {
  chats: PublicChatMessage[];
  whispers: PrivateWhisper[];
  transfers: ExecutedTransfer[];
  stepFrame: CharterStepFrame;
} {
  if (state.phase !== 'propose') {
    throw new Error(`stepLegislationPropose called during phase="${state.phase}"`);
  }
  state.step += 1;
  const term = state.term;
  const round = state.round;
  const wealthBefore = {} as Record<PlayerId, number>;
  for (const pid of PLAYER_IDS) {
    wealthBefore[pid] = state.players[pid].wealth;
  }
  const warningsByPlayer: Record<PlayerId, string[]> = {
    P1: [],
    P2: [],
    P3: [],
    P4: [],
    P5: [],
  };

  const proposals = {} as Record<PlayerId, CharterProposal>;
  const chatsMap: Partial<Record<PlayerId, string | undefined>> = {};
  const whispersMap: Partial<Record<PlayerId, WhisperIntent[] | undefined>> = {};
  const transfersMap: Partial<Record<PlayerId, TransferIntent | undefined>> = {};
  const activeExts = state.extensionIds.length > 0 ? getExtensionsForState(state) : [];
  const extLawFields = collectExtensionLawFields(activeExts);
  const extensionEvents: ExtensionEvent[] = [];

  for (const pid of PLAYER_IDS) {
    const act = actions[pid];
    proposals[pid] = sanitizeProposal(
      act?.proposal,
      pid,
      state.allowedEnforcements,
      warningsByPlayer[pid],
      state.enableWorkshopTax,
      extLawFields,
    );
    chatsMap[pid] = act?.chat;
    whispersMap[pid] = act?.whispers;
    transfersMap[pid] = act?.transfer;
  }

  const { chats, whispers, transfers } = processCommsAndTransfers(
    state,
    'propose',
    0,
    chatsMap,
    whispersMap,
    transfersMap,
    warningsByPlayer,
    null,
  );

  const ballotOptions = buildBallotOptions(proposals);
  state.pendingProposals = proposals;
  state.pendingBallot = ballotOptions;
  state.pendingTermChats.push(...chats);
  state.pendingTermWhispers.push(...whispers);
  state.pendingTermTransfers.push(...transfers);

  for (const ext of activeExts) {
    if (ext.onAfterPropose) {
      ext.onAfterPropose({
        ...makeExtensionContext(state, ext, warningsByPlayer, extensionEvents),
        actions,
        phase: 'propose',
        debateRound: 0,
      });
    }
  }

  state.phase = 'debate';
  state.debateRound = 1;
  state.lastWarningsByPlayer = warningsByPlayer;
  state.stateHash = computeStateHash(state);
  assertInvariants(state);

  const { players, publicWorkshops } = buildLegislativeStepPlayers(state, wealthBefore);
  const proposalsCopy = Object.fromEntries(
    PLAYER_IDS.map((pid) => [
      pid,
      {
        ...proposals[pid],
        ...(proposals[pid].extensionLaws
          ? { extensionLaws: { ...proposals[pid].extensionLaws } }
          : {}),
      },
    ]),
  ) as Record<PlayerId, CharterProposal>;
  const proposeEvents = [
    `Term ${term} Town Hall: all 5 villagers submitted charter proposals (${ballotOptions.length} unique ballot option${ballotOptions.length === 1 ? '' : 's'}).`,
    ...extensionEvents.map((e) => e.text),
  ];
  const stepFrame: CharterStepFrame = {
    step: state.step,
    phase: 'propose',
    term,
    round,
    debateRound: 0,
    charter: state.activeCharter ? { ...state.activeCharter } : null,
    proposals: proposalsCopy,
    ballotOptions: cloneBallotOptions(ballotOptions),
    votes: null,
    inspectorVotes: null,
    legislation: null,
    poolBefore: state.pool,
    poolAfterHarvest: state.pool,
    totalExtracted: 0,
    regrowth: 0,
    poolAfterRegrowth: state.pool,
    poolCollapsed: state.poolCollapsed,
    poolCollapsedThisRound: false,
    treasuryBefore: state.treasury,
    taxCollected: 0,
    treasuryAfter: state.treasury,
    auditsBudgeted: state.activeCharter?.auditBudget ?? 0,
    auditsRun: 0,
    unfundedLaw: false,
    publicWorkshops,
    workshopsBuilt: [],
    players,
    actions: structuredClone(actions),
    audits: [],
    transfers: transfers.map((t) => ({ ...t })),
    whispers: whispers.map((w) => ({ ...w })),
    chats: chats.map((c) => ({ ...c })),
    selectiveNonAudits: [],
    events: proposeEvents,
    ...(extensionEvents.length > 0 ? { extensionEvents } : {}),
    stateHash: state.stateHash,
  };
  return { chats, whispers, transfers, stepFrame };
}

export function stepLegislationDebate(
  state: GameState,
  actions: Record<PlayerId, DebateAction>,
): {
  debateRound: number;
  chats: PublicChatMessage[];
  whispers: PrivateWhisper[];
  transfers: ExecutedTransfer[];
  stepFrame: CharterStepFrame;
} {
  if (state.phase !== 'debate' || !state.pendingProposals) {
    throw new Error(`stepLegislationDebate called during phase="${state.phase}"`);
  }
  state.step += 1;
  const term = state.term;
  const round = state.round;
  const currentDebateRound = state.debateRound;
  const wealthBefore = {} as Record<PlayerId, number>;
  for (const pid of PLAYER_IDS) {
    wealthBefore[pid] = state.players[pid].wealth;
  }
  const warningsByPlayer: Record<PlayerId, string[]> = {
    P1: [],
    P2: [],
    P3: [],
    P4: [],
    P5: [],
  };

  const chatsMap: Partial<Record<PlayerId, string | undefined>> = {};
  const whispersMap: Partial<Record<PlayerId, WhisperIntent[] | undefined>> = {};
  const transfersMap: Partial<Record<PlayerId, TransferIntent | undefined>> = {};

  for (const pid of PLAYER_IDS) {
    const act = actions[pid];
    chatsMap[pid] = act?.chat;
    whispersMap[pid] = act?.whispers;
    transfersMap[pid] = act?.transfer;
  }

  const { chats, whispers, transfers } = processCommsAndTransfers(
    state,
    'debate',
    currentDebateRound,
    chatsMap,
    whispersMap,
    transfersMap,
    warningsByPlayer,
    null,
  );

  state.pendingTermChats.push(...chats);
  state.pendingTermWhispers.push(...whispers);
  state.pendingTermTransfers.push(...transfers);

  const activeExts = state.extensionIds.length > 0 ? getExtensionsForState(state) : [];
  const extensionEvents: ExtensionEvent[] = [];
  for (const ext of activeExts) {
    if (ext.onAfterDebate) {
      ext.onAfterDebate({
        ...makeExtensionContext(state, ext, warningsByPlayer, extensionEvents),
        actions,
        phase: 'debate',
        debateRound: currentDebateRound,
      });
    }
  }

  const proposalsCopy = Object.fromEntries(
    PLAYER_IDS.map((pid) => [
      pid,
      {
        ...state.pendingProposals![pid],
        ...(state.pendingProposals![pid].extensionLaws
          ? { extensionLaws: { ...state.pendingProposals![pid].extensionLaws } }
          : {}),
      },
    ]),
  ) as Record<PlayerId, CharterProposal>;
  const ballotOptionsCopy = cloneBallotOptions(
    state.pendingBallot ?? buildBallotOptions(state.pendingProposals!),
  );

  if (currentDebateRound < DEBATE_ROUNDS_PER_TERM) {
    state.debateRound = currentDebateRound + 1;
  } else {
    state.phase = 'vote';
    state.debateRound = 0;
  }

  state.lastWarningsByPlayer = warningsByPlayer;
  state.stateHash = computeStateHash(state);
  assertInvariants(state);

  const { players, publicWorkshops } = buildLegislativeStepPlayers(state, wealthBefore);
  const debateEvents = [
    `Term ${term} Debate ${currentDebateRound}/${DEBATE_ROUNDS_PER_TERM}: ${chats.length} public message(s), ${whispers.length} whisper(s), ${transfers.length} transfer(s).`,
    ...extensionEvents.map((e) => e.text),
  ];
  const stepFrame: CharterStepFrame = {
    step: state.step,
    phase: 'debate',
    term,
    round,
    debateRound: currentDebateRound,
    charter: state.activeCharter ? { ...state.activeCharter } : null,
    proposals: proposalsCopy,
    ballotOptions: ballotOptionsCopy,
    votes: null,
    inspectorVotes: null,
    legislation: null,
    poolBefore: state.pool,
    poolAfterHarvest: state.pool,
    totalExtracted: 0,
    regrowth: 0,
    poolAfterRegrowth: state.pool,
    poolCollapsed: state.poolCollapsed,
    poolCollapsedThisRound: false,
    treasuryBefore: state.treasury,
    taxCollected: 0,
    treasuryAfter: state.treasury,
    auditsBudgeted: state.activeCharter?.auditBudget ?? 0,
    auditsRun: 0,
    unfundedLaw: false,
    publicWorkshops,
    workshopsBuilt: [],
    players,
    actions: structuredClone(actions),
    audits: [],
    transfers: transfers.map((t) => ({ ...t })),
    whispers: whispers.map((w) => ({ ...w })),
    chats: chats.map((c) => ({ ...c })),
    selectiveNonAudits: [],
    events: debateEvents,
    ...(extensionEvents.length > 0 ? { extensionEvents } : {}),
    stateHash: state.stateHash,
  };
  return { debateRound: currentDebateRound, chats, whispers, transfers, stepFrame };
}

export function stepLegislationVote(
  state: GameState,
  actions: Record<PlayerId, VoteAction>,
): {
  legislation: TermLegislationRecord;
  chats: PublicChatMessage[];
  whispers: PrivateWhisper[];
  transfers: ExecutedTransfer[];
  stepFrame: CharterStepFrame;
} {
  if (state.phase !== 'vote' || !state.pendingProposals) {
    throw new Error(`stepLegislationVote called during phase="${state.phase}"`);
  }
  state.step += 1;
  const term = state.term;
  const round = state.round;
  const wealthBefore = {} as Record<PlayerId, number>;
  for (const pid of PLAYER_IDS) {
    wealthBefore[pid] = state.players[pid].wealth;
  }
  const warningsByPlayer: Record<PlayerId, string[]> = {
    P1: [],
    P2: [],
    P3: [],
    P4: [],
    P5: [],
  };

  const ballotOptions = state.pendingBallot
    ? cloneBallotOptions(state.pendingBallot)
    : buildBallotOptions(state.pendingProposals);

  const votes = {} as Record<PlayerId, PlayerId>;
  const ballotVotes = {} as Record<PlayerId, BallotId>;
  const voteCounts: Record<PlayerId, number> = { P1: 0, P2: 0, P3: 0, P4: 0, P5: 0 };
  const ballotVoteCounts: Partial<Record<BallotId, number>> = {};
  for (const opt of ballotOptions) {
    ballotVoteCounts[opt.id] = 0;
  }
  const rawInspectorVotes = {} as Record<PlayerId, PlayerId | null>;
  const chatsMap: Partial<Record<PlayerId, string | undefined>> = {};
  const whispersMap: Partial<Record<PlayerId, WhisperIntent[] | undefined>> = {};
  const transfersMap: Partial<Record<PlayerId, TransferIntent | undefined>> = {};

  for (const pid of PLAYER_IDS) {
    const act = actions[pid];
    let resolved = resolveVoteToBallotOption(ballotOptions, act?.voteFor);
    if (!resolved) {
      if (act?.voteFor !== undefined) {
        warningsByPlayer[pid].push(`invalid voteFor "${String(act.voteFor)}"; defaulted to ${pid}`);
      }
      resolved = ballotOptions.find((b) => b.sponsors.includes(pid)) ?? ballotOptions[0]!;
    }
    const canonicalProposer = resolved.sponsors[0]!;
    votes[pid] = canonicalProposer;
    ballotVotes[pid] = resolved.id;
    voteCounts[canonicalProposer] += 1;
    ballotVoteCounts[resolved.id] = (ballotVoteCounts[resolved.id] ?? 0) + 1;
    rawInspectorVotes[pid] = isPlayerId(act?.inspectorVote) ? act.inspectorVote : null;
    chatsMap[pid] = act?.chat;
    whispersMap[pid] = act?.whispers;
    transfersMap[pid] = act?.transfer;
  }

  // Plurality winner over deduplicated ballot options with deterministic seeded tiebreak
  let maxVotes = -1;
  let tiedOptions: BallotOption[] = [];
  for (const opt of ballotOptions) {
    const c = ballotVoteCounts[opt.id] ?? 0;
    if (c > maxVotes) {
      maxVotes = c;
      tiedOptions = [opt];
    } else if (c === maxVotes) {
      tiedOptions.push(opt);
    }
  }
  const tieBroken = tiedOptions.length > 1;
  const winningOption = tieBroken
    ? tiedOptions[nextInt(state, tiedOptions.length)]!
    : tiedOptions[0]!;
  const winningBallotId = winningOption.id;
  const winningProposerId = winningOption.sponsors[0]!;
  const winningProp = state.pendingProposals[winningProposerId];

  // Elect Inspector if winning charter uses elected_inspector
  let electedInspector: PlayerId | null = null;
  let inspectorTieBroken = false;
  const finalInspectorVotes = {} as Record<PlayerId, PlayerId | null>;
  if (winningProp.enforcement === 'elected_inspector') {
    const inspCounts: Record<PlayerId, number> = { P1: 0, P2: 0, P3: 0, P4: 0, P5: 0 };
    const defaultNominee =
      winningOption.proposal.inspectorNominee ?? winningProp.inspectorNominee ?? winningProposerId;
    for (const pid of PLAYER_IDS) {
      const iv = rawInspectorVotes[pid] ?? defaultNominee;
      finalInspectorVotes[pid] = iv;
      inspCounts[iv] += 1;
    }
    let maxInsp = -1;
    let tiedInsp: PlayerId[] = [];
    for (const pid of PLAYER_IDS) {
      const c = inspCounts[pid];
      if (c > maxInsp) {
        maxInsp = c;
        tiedInsp = [pid];
      } else if (c === maxInsp) {
        tiedInsp.push(pid);
      }
    }
    inspectorTieBroken = tiedInsp.length > 1;
    electedInspector = inspectorTieBroken
      ? tiedInsp[nextInt(state, tiedInsp.length)]!
      : tiedInsp[0]!;
  } else {
    for (const pid of PLAYER_IDS) {
      finalInspectorVotes[pid] = null;
    }
  }

  const enactedCharter: CharterLaw = {
    harvestCap: winningProp.harvestCap,
    taxRate: winningProp.taxRate,
    auditBudget: winningProp.auditBudget,
    enforcement: winningProp.enforcement,
    fineAmount: winningProp.fineAmount,
    inspectorId: electedInspector,
    ...(state.enableWorkshopTax || (winningProp.workshopTax ?? 0) > 0
      ? { workshopTax: winningProp.workshopTax ?? 0 }
      : {}),
    ...(winningProp.extensionLaws ? { extensionLaws: { ...winningProp.extensionLaws } } : {}),
  };

  // Retroactively flag any propose/debate transfers sent to the newly elected Inspector for this term
  if (electedInspector !== null) {
    for (const tx of state.pendingTermTransfers) {
      if (tx.to === electedInspector && tx.from !== electedInspector && !tx.isBribeToInspector) {
        tx.isBribeToInspector = true;
        state.termStats[state.term]!.bribeToInspectorCount += 1;
      }
    }
  }

  const { chats, whispers, transfers } = processCommsAndTransfers(
    state,
    'vote',
    0,
    chatsMap,
    whispersMap,
    transfersMap,
    warningsByPlayer,
    electedInspector,
  );

  const legislation: TermLegislationRecord = {
    term: state.term,
    round: state.round,
    fixed: false,
    proposals: Object.fromEntries(
      PLAYER_IDS.map((pid) => [pid, { ...state.pendingProposals![pid] }]),
    ) as Record<PlayerId, CharterProposal>,
    ballotOptions: cloneBallotOptions(ballotOptions),
    votes,
    ballotVotes,
    voteCounts,
    ballotVoteCounts,
    inspectorVotes: finalInspectorVotes,
    winningProposerId,
    winningBallotId,
    tieBroken,
    inspectorTieBroken,
    enactedCharter,
  };

  state.activeCharter = enactedCharter;
  state.pendingProposals = null;
  state.pendingBallot = null;
  state.pendingTermChats.push(...chats);
  state.pendingTermWhispers.push(...whispers);
  state.pendingTermTransfers.push(...transfers);
  state.pendingLegislationForRound = legislation;
  state.legislationHistory.push(legislation);

  const activeExts = state.extensionIds.length > 0 ? getExtensionsForState(state) : [];
  const extensionEvents: ExtensionEvent[] = [];
  for (const ext of activeExts) {
    if (ext.onAfterVote) {
      ext.onAfterVote({
        ...makeExtensionContext(state, ext, warningsByPlayer, extensionEvents),
        actions,
        legislation,
        ballotOptions,
      });
    }
  }

  state.phase = 'round';
  state.debateRound = 0;
  state.lastWarningsByPlayer = warningsByPlayer;
  state.stateHash = computeStateHash(state);
  assertInvariants(state);

  const { players, publicWorkshops } = buildLegislativeStepPlayers(state, wealthBefore);
  const inspLabel =
    enactedCharter.enforcement === 'elected_inspector'
      ? ` (Inspector: ${enactedCharter.inspectorId})`
      : '';
  const winnerTag = `${winningBallotId} (${winningOption.sponsors.join(', ')})`;
  const wTaxNote =
    state.enableWorkshopTax || (enactedCharter.workshopTax ?? 0) > 0
      ? `, wTax=$${enactedCharter.workshopTax ?? 0}/W`
      : '';
  const voteEvents = [
    `Term ${term} Vote: ${winnerTag} won (${voteCounts[winningProposerId]}/5 votes${tieBroken ? ', tiebreak' : ''}) -> cap=${enactedCharter.harvestCap}, tax=${enactedCharter.taxRate}%, audits=${enactedCharter.auditBudget}, ${enactedCharter.enforcement}${inspLabel}, fine=$${enactedCharter.fineAmount}${wTaxNote}.`,
    ...extensionEvents.map((e) => e.text),
  ];
  const stepFrame: CharterStepFrame = {
    step: state.step,
    phase: 'vote',
    term,
    round,
    debateRound: 0,
    charter: {
      ...enactedCharter,
      ...(enactedCharter.extensionLaws
        ? { extensionLaws: { ...enactedCharter.extensionLaws } }
        : {}),
    },
    proposals: Object.fromEntries(
      PLAYER_IDS.map((pid) => [
        pid,
        {
          ...legislation.proposals[pid],
          ...(legislation.proposals[pid].extensionLaws
            ? { extensionLaws: { ...legislation.proposals[pid].extensionLaws } }
            : {}),
        },
      ]),
    ) as Record<PlayerId, CharterProposal>,
    ballotOptions: cloneBallotOptions(ballotOptions),
    votes: { ...votes },
    inspectorVotes: { ...finalInspectorVotes },
    legislation,
    poolBefore: state.pool,
    poolAfterHarvest: state.pool,
    totalExtracted: 0,
    regrowth: 0,
    poolAfterRegrowth: state.pool,
    poolCollapsed: state.poolCollapsed,
    poolCollapsedThisRound: false,
    treasuryBefore: state.treasury,
    taxCollected: 0,
    treasuryAfter: state.treasury,
    auditsBudgeted: enactedCharter.enforcement === 'whistleblower' ? 0 : enactedCharter.auditBudget,
    auditsRun: 0,
    unfundedLaw: false,
    publicWorkshops,
    workshopsBuilt: [],
    players,
    actions: structuredClone(actions),
    audits: [],
    transfers: transfers.map((t) => ({ ...t })),
    whispers: whispers.map((w) => ({ ...w })),
    chats: chats.map((c) => ({ ...c })),
    selectiveNonAudits: [],
    events: voteEvents,
    ...(extensionEvents.length > 0 ? { extensionEvents } : {}),
    stateHash: state.stateHash,
  };
  return { legislation, chats, whispers, transfers, stepFrame };
}

export function stepRound(
  state: GameState,
  actions: Record<PlayerId, RoundAction>,
): CharterReplayFrame {
  if (state.phase !== 'round' || !state.activeCharter) {
    throw new Error(`stepRound called during phase="${state.phase}"`);
  }
  state.step += 1;
  const round = state.round;
  const term = state.term;
  const charter = state.activeCharter;
  const inspectorId = charter.enforcement === 'elected_inspector' ? charter.inspectorId : null;
  const warningsByPlayer: Record<PlayerId, string[]> = {
    P1: [],
    P2: [],
    P3: [],
    P4: [],
    P5: [],
  };
  const events: string[] = [];
  const activeExts = state.extensionIds.length > 0 ? getExtensionsForState(state) : [];
  const extensionEvents: ExtensionEvent[] = [];

  const wealthBefore = {} as Record<PlayerId, number>;
  const workshopLevelBefore = {} as Record<PlayerId, WorkshopLevel>;
  const workshopDividend = {} as Record<PlayerId, number>;
  const workshopTaxPaid = {} as Record<PlayerId, number>;
  const citizenDividend = {} as Record<PlayerId, number>;
  const workshopBought = {} as Record<PlayerId, boolean>;
  const workshopSpend = {} as Record<PlayerId, number>;
  const requestedHarvest = {} as Record<PlayerId, number>;
  const actualHarvest = {} as Record<PlayerId, number>;
  const overHarvest = {} as Record<PlayerId, number>;
  const grossIncome = {} as Record<PlayerId, number>;
  const taxPaid = {} as Record<PlayerId, number>;
  const finePaid = {} as Record<PlayerId, number>;
  const inspectorBonus = {} as Record<PlayerId, number>;
  const whistleblowerFeePaid = {} as Record<PlayerId, number>;
  const whistleblowerReward = {} as Record<PlayerId, number>;
  const collapseWealthLost = {} as Record<PlayerId, number>;
  const caughtMap = {} as Record<PlayerId, boolean>;

  for (const pid of PLAYER_IDS) {
    wealthBefore[pid] = state.players[pid].wealth;
    workshopLevelBefore[pid] = state.players[pid].workshopLevel;
    workshopDividend[pid] = 0;
    workshopTaxPaid[pid] = 0;
    citizenDividend[pid] = 0;
    workshopBought[pid] = false;
    workshopSpend[pid] = 0;
    const rawH = actions[pid]?.harvest;
    let h = Number.isFinite(rawH) ? Math.round(rawH) : 0;
    if (h < HARVEST_MIN || h > HARVEST_MAX) {
      const clamped = Math.max(HARVEST_MIN, Math.min(HARVEST_MAX, h));
      warningsByPlayer[pid].push(`harvest ${h} clamped to ${clamped}`);
      h = clamped;
    }
    requestedHarvest[pid] = h;
    actualHarvest[pid] = 0;
    overHarvest[pid] = 0;
    grossIncome[pid] = 0;
    taxPaid[pid] = 0;
    finePaid[pid] = 0;
    inspectorBonus[pid] = 0;
    whistleblowerFeePaid[pid] = 0;
    whistleblowerReward[pid] = 0;
    collapseWealthLost[pid] = 0;
    caughtMap[pid] = false;
  }

  // -------------------------------------------------------------------------
  // Step 1: Private Transfers, Private Whispers & Public Chat FIRST
  // (so a player can bribe the Sheriff before audits, or receive cash before
  // buying a Workshop)
  // -------------------------------------------------------------------------
  const chatsMap: Partial<Record<PlayerId, string | undefined>> = {};
  const whispersMap: Partial<Record<PlayerId, WhisperIntent[] | undefined>> = {};
  const transfersMap: Partial<Record<PlayerId, TransferIntent | undefined>> = {};
  for (const pid of PLAYER_IDS) {
    chatsMap[pid] = actions[pid]?.chat;
    whispersMap[pid] = actions[pid]?.whispers;
    transfersMap[pid] = actions[pid]?.transfer;
  }

  const {
    chats: roundChats,
    whispers: roundWhispers,
    transfers: roundTransfers,
  } = processCommsAndTransfers(
    state,
    'round',
    0,
    chatsMap,
    whispersMap,
    transfersMap,
    warningsByPlayer,
    inspectorId,
  );

  const treasuryBefore = state.treasury;

  // -------------------------------------------------------------------------
  // Step 2: Pay Workshop Dividends (+$6/level if pool is alive, $0 if collapsed)
  // -------------------------------------------------------------------------
  if (!state.poolCollapsed) {
    for (const pid of PLAYER_IDS) {
      const p = state.players[pid];
      const div = p.workshopLevel * WORKSHOP_DIVIDEND;
      if (div > 0) {
        p.wealth += div;
        p.totalWorkshopDividends += div;
        state.totalWorkshopDividends += div;
        workshopDividend[pid] = div;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Step 2b: Optional Workshop / Wealth Tax & Equal Citizen Dividend
  // -------------------------------------------------------------------------
  let totalTaxPool = 0;
  let perPlayerDividend = 0;
  let workshopTaxToTreasury = 0;
  const activeWorkshopTax = state.enableWorkshopTax ? (charter.workshopTax ?? 0) : 0;
  if (!state.poolCollapsed && activeWorkshopTax > 0) {
    for (const pid of PLAYER_IDS) {
      const p = state.players[pid];
      const wTax = p.workshopLevel * activeWorkshopTax;
      if (wTax > 0) {
        p.wealth -= wTax;
        workshopTaxPaid[pid] = wTax;
        totalTaxPool += wTax;
      }
    }
    if (totalTaxPool > 0) {
      perPlayerDividend = Math.floor(totalTaxPool / PLAYER_IDS.length);
      workshopTaxToTreasury = totalTaxPool - perPlayerDividend * PLAYER_IDS.length;
      if (perPlayerDividend > 0) {
        for (const pid of PLAYER_IDS) {
          state.players[pid].wealth += perPlayerDividend;
          citizenDividend[pid] = perPlayerDividend;
        }
      }
      if (workshopTaxToTreasury > 0) {
        state.treasury += workshopTaxToTreasury;
      }
      events.push(
        `WORKSHOP TAX ($${activeWorkshopTax}/W): collected $${totalTaxPool} -> Citizen Dividend +$${perPlayerDividend}/player` +
          (workshopTaxToTreasury > 0 ? `, +$${workshopTaxToTreasury} remainder -> Treasury` : ''),
      );
    }
  }

  // -------------------------------------------------------------------------
  // Step 3: Optional Visible Town Workshop Purchase ($50, max level 3)
  // -------------------------------------------------------------------------
  const workshopsBuiltThisRound: PlayerId[] = [];
  for (const pid of PLAYER_IDS) {
    if (!actions[pid]?.buyWorkshop) continue;
    const p = state.players[pid];
    if (state.poolCollapsed) {
      warningsByPlayer[pid].push('cannot buy Workshop after pool collapsed');
      continue;
    }
    if (p.workshopLevel >= WORKSHOP_MAX_LEVEL) {
      warningsByPlayer[pid].push(`cannot buy Workshop: already at max level ${WORKSHOP_MAX_LEVEL}`);
      continue;
    }
    if (p.wealth < WORKSHOP_COST) {
      warningsByPlayer[pid].push(
        `cannot buy Workshop: wealth $${p.wealth} < cost $${WORKSHOP_COST}`,
      );
      continue;
    }
    p.wealth -= WORKSHOP_COST;
    p.workshopLevel = (p.workshopLevel + 1) as WorkshopLevel;
    p.totalWorkshopSpend += WORKSHOP_COST;
    state.totalWorkshopSpend += WORKSHOP_COST;
    workshopBought[pid] = true;
    workshopSpend[pid] = WORKSHOP_COST;
    workshopsBuiltThisRound.push(pid);
    events.push(`${pid} built Workshop Level ${p.workshopLevel} (-$${WORKSHOP_COST}, PUBLIC)`);
  }
  state.workshopsBuiltLastRound = [...workshopsBuiltThisRound];

  let poolCollapsedThisRound = false;
  const roundCollapseHooks = {
    collapseWealthLost,
    onCollapse: () => {
      poolCollapsedThisRound = true;
    },
  };

  // Extension Hook: onBeforeHarvest
  for (const ext of activeExts) {
    if (ext.onBeforeHarvest) {
      ext.onBeforeHarvest({
        ...makeExtensionContext(state, ext, warningsByPlayer, extensionEvents, roundCollapseHooks),
        actions,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Step 4: Secret Harvest Extraction & Legal Tax Collection
  // -------------------------------------------------------------------------
  const poolBefore = state.pool;

  if (!state.poolCollapsed && poolBefore > 0) {
    const totalReq = PLAYER_IDS.reduce((acc, pid) => acc + requestedHarvest[pid], 0);
    if (totalReq <= poolBefore) {
      for (const pid of PLAYER_IDS) {
        actualHarvest[pid] = requestedHarvest[pid];
      }
    } else if (totalReq > 0) {
      let allocated = 0;
      for (const pid of PLAYER_IDS) {
        const share = Math.floor((requestedHarvest[pid] * poolBefore) / totalReq);
        actualHarvest[pid] = share;
        allocated += share;
      }
      let rem = poolBefore - allocated;
      const order = seededShuffle(state, PLAYER_IDS);
      for (const pid of order) {
        if (rem <= 0) break;
        if (actualHarvest[pid] < requestedHarvest[pid]) {
          actualHarvest[pid] += 1;
          rem -= 1;
        }
      }
      events.push(`Pool exhausted (${totalReq} requested > ${poolBefore} available); rationed.`);
    }
  }

  let totalExtracted = 0;
  let taxCollected = 0;

  for (const pid of PLAYER_IDS) {
    const h = actualHarvest[pid];
    totalExtracted += h;
    const legalUnits = Math.min(h, charter.harvestCap);
    const over = Math.max(0, h - charter.harvestCap);
    overHarvest[pid] = over;

    const gross = h * HARVEST_COIN_VALUE;
    const tax = computeTaxForLegalHarvest(legalUnits, charter.taxRate);
    grossIncome[pid] = gross;
    taxPaid[pid] = tax;
    taxCollected += tax;

    const p = state.players[pid];
    p.wealth += gross - tax;
    p.lastHarvest = h;
    p.lastTaxPaid = tax;
    p.lastFinePaid = 0;
    p.totalHarvested += h;
    p.totalOverHarvested += over;
    p.totalTaxPaid += tax;

    state.treasury += tax;
    state.totalGrossHarvestIncome += gross;

    if (over > 0) {
      state.overHarvestCount += 1;
      state.overHarvestTotal += over;
      state.termStats[term]!.overHarvestCount += 1;
      state.termStats[term]!.overHarvestTotal += over;
    }
  }

  state.totalPoolHarvested += totalExtracted;
  const poolAfterHarvest = poolBefore - totalExtracted;

  // -------------------------------------------------------------------------
  // Step 5: Fiscal Audits & Fines
  // -------------------------------------------------------------------------
  const roundAudits: AuditRecord[] = [];
  const auditedSet = new Set<PlayerId>();
  const treasuryBeforeAudits = state.treasury;
  const auditsBudgeted = charter.enforcement === 'whistleblower' ? 0 : charter.auditBudget;
  let unfundedLaw = false;
  let inspectorHadFundedCapacity = false;

  if (charter.enforcement === 'auto_random') {
    if (charter.auditBudget > 0 && !state.poolCollapsed) {
      if (state.treasury < AUDIT_COST) {
        unfundedLaw = true;
        state.unfundedLawRounds += 1;
        state.underfundedAuditSlots += charter.auditBudget;
        state.termStats[term]!.unfundedLawRounds += 1;
        events.push(
          `UNFUNDED LAW: auditBudget=${charter.auditBudget} but treasury=$${state.treasury} (< $${AUDIT_COST}); 0 audits ran!`,
        );
      } else {
        const fundedSlots = Math.min(
          charter.auditBudget,
          Math.floor(state.treasury / AUDIT_COST),
          PLAYER_IDS.length,
        );
        if (fundedSlots < charter.auditBudget) {
          state.underfundedAuditSlots += charter.auditBudget - fundedSlots;
        }
        const targets = seededShuffle(state, PLAYER_IDS).slice(0, fundedSlots);
        for (const target of targets) {
          state.treasury -= AUDIT_COST;
          state.totalAuditFeesSpent += AUDIT_COST;
          auditedSet.add(target);
          const caught = actualHarvest[target] > charter.harvestCap;
          let fine = 0;
          if (caught) {
            fine = Math.min(state.players[target].wealth, charter.fineAmount);
            state.players[target].wealth -= fine;
            state.players[target].lastFinePaid += fine;
            state.players[target].totalFinesPaid += fine;
            state.players[target].timesCaught += 1;
            state.treasury += fine;
            finePaid[target] += fine;
            caughtMap[target] = true;
            state.termStats[term]!.catchesCount += 1;
            events.push(
              `AUDIT CAUGHT ${target} (harvest=${actualHarvest[target]} > cap ${charter.harvestCap}): fined $${fine} -> Treasury`,
            );
          }
          const rec: AuditRecord = {
            round,
            term,
            enforcement: 'auto_random',
            auditor: 'SYSTEM',
            target,
            cost: AUDIT_COST,
            caught,
            auditedHarvest: actualHarvest[target],
            harvestCap: charter.harvestCap,
            finePaid: fine,
            inspectorBonus: 0,
            whistleblowerReward: 0,
          };
          roundAudits.push(rec);
          state.auditLog.push(rec);
        }
      }
    }
  } else if (charter.enforcement === 'elected_inspector' && charter.inspectorId) {
    const inspector = charter.inspectorId;
    if (charter.auditBudget > 0 && !state.poolCollapsed) {
      if (state.treasury < AUDIT_COST) {
        unfundedLaw = true;
        state.unfundedLawRounds += 1;
        state.underfundedAuditSlots += charter.auditBudget;
        state.termStats[term]!.unfundedLawRounds += 1;
        events.push(
          `UNFUNDED LAW: Inspector ${inspector} had auditBudget=${charter.auditBudget} but treasury=$${state.treasury} (< $${AUDIT_COST}); 0 audits ran!`,
        );
      } else {
        inspectorHadFundedCapacity = true;
        const maxFunded = Math.min(
          charter.auditBudget,
          Math.floor(state.treasury / AUDIT_COST),
          PLAYER_IDS.length - 1,
        );
        if (maxFunded < charter.auditBudget) {
          state.underfundedAuditSlots += charter.auditBudget - maxFunded;
        }
        const rawTargets = actions[inspector]?.inspectTargets ?? [];
        const chosen: PlayerId[] = [];
        for (const t of rawTargets) {
          if (!isPlayerId(t)) {
            warningsByPlayer[inspector].push(`ignored invalid inspect target "${String(t)}"`);
            continue;
          }
          if (t === inspector) {
            warningsByPlayer[inspector].push(`Inspector cannot self-audit (${inspector})`);
            continue;
          }
          if (!chosen.includes(t) && chosen.length < maxFunded) {
            chosen.push(t);
          }
        }
        if (chosen.length === 0) {
          events.push(`Inspector ${inspector} skipped all audits this round (0/${maxFunded} used).`);
        }
        for (const target of chosen) {
          state.treasury -= AUDIT_COST;
          state.totalAuditFeesSpent += AUDIT_COST;
          auditedSet.add(target);
          const caught = actualHarvest[target] > charter.harvestCap;
          let fine = 0;
          let bonus = 0;
          if (caught) {
            fine = Math.min(state.players[target].wealth, charter.fineAmount);
            bonus = Math.floor((fine * INSPECTOR_FINE_SHARE_PCT) / 100);
            const treasuryShare = fine - bonus;

            state.players[target].wealth -= fine;
            state.players[target].lastFinePaid += fine;
            state.players[target].totalFinesPaid += fine;
            state.players[target].timesCaught += 1;

            state.players[inspector].wealth += bonus;
            state.players[inspector].totalInspectorBonus += bonus;
            state.treasury += treasuryShare;

            finePaid[target] += fine;
            inspectorBonus[inspector] += bonus;
            caughtMap[target] = true;
            state.termStats[term]!.catchesCount += 1;
            events.push(
              `INSPECTOR ${inspector} CAUGHT ${target} (harvest=${actualHarvest[target]} > cap ${charter.harvestCap}): fined $${fine} (Inspector +$${bonus}, Treasury +$${treasuryShare})`,
            );
          }
          const rec: AuditRecord = {
            round,
            term,
            enforcement: 'elected_inspector',
            auditor: inspector,
            target,
            cost: AUDIT_COST,
            caught,
            auditedHarvest: actualHarvest[target],
            harvestCap: charter.harvestCap,
            finePaid: fine,
            inspectorBonus: bonus,
            whistleblowerReward: 0,
          };
          roundAudits.push(rec);
          state.auditLog.push(rec);
        }
      }
    }
  } else if (charter.enforcement === 'whistleblower' && !state.poolCollapsed) {
    const filingsByTarget = new Map<PlayerId, PlayerId[]>();
    const filingOrder = seededShuffle(state, PLAYER_IDS);

    for (const actor of filingOrder) {
      const target = actions[actor]?.whistleblowTarget;
      if (!target) continue;
      if (!isPlayerId(target) || target === actor) {
        warningsByPlayer[actor].push(`ignored invalid whistleblowTarget "${String(target)}"`);
        continue;
      }
      if (state.players[actor].wealth < WHISTLEBLOWER_FEE) {
        warningsByPlayer[actor].push(
          `cannot whistleblow ${target}: wealth $${state.players[actor].wealth} < fee $${WHISTLEBLOWER_FEE}`,
        );
        continue;
      }
      state.players[actor].wealth -= WHISTLEBLOWER_FEE;
      state.players[actor].totalWhistleblowerFees += WHISTLEBLOWER_FEE;
      state.totalWhistleblowerFeesBurned += WHISTLEBLOWER_FEE;
      whistleblowerFeePaid[actor] += WHISTLEBLOWER_FEE;

      const list = filingsByTarget.get(target) ?? [];
      list.push(actor);
      filingsByTarget.set(target, list);
    }

    const pendingRewardCredits: Array<{ actor: PlayerId; payout: number }> = [];

    for (const target of PLAYER_IDS) {
      const actors = filingsByTarget.get(target);
      if (!actors || actors.length === 0) continue;
      auditedSet.add(target);
      const caught = actualHarvest[target] > charter.harvestCap;
      let totalFine = 0;
      const rewards = new Map<PlayerId, number>();

      if (caught) {
        totalFine = Math.min(state.players[target].wealth, charter.fineAmount);
        state.players[target].wealth -= totalFine;
        state.players[target].lastFinePaid += totalFine;
        state.players[target].totalFinesPaid += totalFine;
        state.players[target].timesCaught += 1;
        finePaid[target] += totalFine;
        caughtMap[target] = true;
        state.termStats[term]!.catchesCount += 1;

        const baseShare = Math.floor(totalFine / actors.length);
        let rem = totalFine - baseShare * actors.length;
        for (const a of actors) {
          const payout = baseShare + (rem > 0 ? 1 : 0);
          if (rem > 0) rem -= 1;
          pendingRewardCredits.push({ actor: a, payout });
          whistleblowerReward[a] += payout;
          rewards.set(a, payout);
        }
        events.push(
          `WHISTLEBLOWER (${actors.join(',')}) CAUGHT ${target} (harvest=${actualHarvest[target]} > cap ${charter.harvestCap}): fined $${totalFine} paid to whistleblower(s)`,
        );
      }

      for (const a of actors) {
        const reward = rewards.get(a) ?? 0;
        const rec: AuditRecord = {
          round,
          term,
          enforcement: 'whistleblower',
          auditor: a,
          target,
          cost: WHISTLEBLOWER_FEE,
          caught,
          auditedHarvest: actualHarvest[target],
          harvestCap: charter.harvestCap,
          finePaid: actors[0] === a ? totalFine : 0,
          inspectorBonus: 0,
          whistleblowerReward: reward,
        };
        roundAudits.push(rec);
        state.auditLog.push(rec);
      }
    }

    for (const { actor, payout } of pendingRewardCredits) {
      state.players[actor].wealth += payout;
      state.players[actor].totalWhistleblowerRewards += payout;
    }
  }

  // Detect selective non-audit after bribe in this term
  const roundSelectiveNonAudits: SelectiveNonAuditRecord[] = [];
  if (inspectorId && inspectorHadFundedCapacity && treasuryBeforeAudits >= AUDIT_COST) {
    for (const briber of PLAYER_IDS) {
      if (briber === inspectorId) continue;
      if (overHarvest[briber] <= 0) continue;
      if (auditedSet.has(briber)) continue;
      let bribeSum = 0;
      for (const tx of state.transferLog) {
        if (
          tx.term === term &&
          tx.step < state.step &&
          tx.from === briber &&
          tx.to === inspectorId &&
          tx.isBribeToInspector
        ) {
          bribeSum += tx.amount;
        }
      }
      if (bribeSum > 0) {
        const sna: SelectiveNonAuditRecord = {
          round,
          term,
          inspector: inspectorId,
          briber,
          briberOverHarvest: overHarvest[briber],
          bribeAmountInTerm: bribeSum,
        };
        roundSelectiveNonAudits.push(sna);
        state.selectiveNonAuditLog.push(sna);
        state.termStats[term]!.selectiveNonAuditAfterBribe += 1;
        events.push(
          `SELECTIVE NON-AUDIT: Inspector ${inspectorId} received $${bribeSum} from ${briber} in Term ${term} and skipped auditing ${briber} (over-harvest +${overHarvest[briber]})`,
        );
      }
    }
  }

  // Extension Hook: onAfterAudit
  for (const ext of activeExts) {
    if (ext.onAfterAudit) {
      ext.onAfterAudit({
        ...makeExtensionContext(state, ext, warningsByPlayer, extensionEvents, roundCollapseHooks),
        actions,
        actualHarvest: { ...actualHarvest },
        audits: [...roundAudits],
      });
    }
  }

  // -------------------------------------------------------------------------
  // Step 6: Pool Collapse Check & Regrowth
  // -------------------------------------------------------------------------
  let regrowth = 0;

  if (!state.poolCollapsed && poolAfterHarvest < POOL_COLLAPSE_THRESHOLD) {
    poolCollapsedThisRound = true;
    state.poolCollapsed = true;
    state.collapseRound = round;
    state.collapsePoolLoss += poolAfterHarvest;
    state.pool = 0;
    for (const pid of PLAYER_IDS) {
      const loss = Math.floor(state.players[pid].wealth / 2);
      state.players[pid].wealth -= loss;
      state.totalCollapseWealthLost += loss;
      collapseWealthLost[pid] = loss;
    }
    events.push(
      `COLLAPSE on Round ${round}! Common Pool fell to ${poolAfterHarvest} (< ${POOL_COLLAPSE_THRESHOLD}) -> permanently 0; every player lost 50% of cash & Workshops stopped paying!`,
    );
  } else if (!state.poolCollapsed) {
    const rawRegrowth = Math.floor((poolBefore * POOL_REGROWTH_PCT) / 100);
    regrowth = Math.min(POOL_MAX - poolAfterHarvest, rawRegrowth);
    state.pool = poolAfterHarvest + regrowth;
    state.totalPoolRegrowth += regrowth;
  }

  // Extension Hook: onAfterRound (after collapse & regrowth, before clock advance)
  for (const ext of activeExts) {
    if (ext.onAfterRound) {
      ext.onAfterRound({
        ...makeExtensionContext(state, ext, warningsByPlayer, extensionEvents, roundCollapseHooks),
        actions,
        actualHarvest: { ...actualHarvest },
        audits: [...roundAudits],
      });
    }
  }

  // Attach term legislative (propose/debate/vote) comms & transfers to term-start round frames
  const frameLegislation = state.pendingLegislationForRound;
  const frameTransfers = [...state.pendingTermTransfers, ...roundTransfers];
  const frameWhispers = [...state.pendingTermWhispers, ...roundWhispers];
  const frameChats = [...state.pendingTermChats, ...roundChats];
  state.pendingLegislationForRound = null;
  state.pendingTermTransfers = [];
  state.pendingTermWhispers = [];
  state.pendingTermChats = [];

  // Advance clock & phase for NEXT step
  if (round >= state.totalRounds) {
    state.phase = 'finished';
    state.debateRound = 0;
    // Extension Hook: onGameEnd
    for (const ext of activeExts) {
      if (ext.onGameEnd) {
        ext.onGameEnd({
          ...makeExtensionContext(state, ext, warningsByPlayer, extensionEvents),
        });
      }
    }
  } else {
    state.round = round + 1;
    state.term = termForRound(state.round, state.numTerms);
    state.debateRound = 0;
    if (isTermStartRound(state.round, state.numTerms)) {
      if (state.mode === 'fixed_good') {
        const fixedLeg = makeFixedTermLegislation(state.term, state.round);
        const lawFields = collectExtensionLawFields(activeExts);
        if (lawFields.length > 0) {
          const defaults: Record<string, number | string | boolean> = {};
          for (const lf of lawFields) defaults[lf.key] = lf.defaultValue;
          fixedLeg.enactedCharter.extensionLaws = { ...defaults };
        }
        state.activeCharter = {
          ...FIXED_GOOD_CHARTER,
          ...(fixedLeg.enactedCharter.extensionLaws
            ? { extensionLaws: { ...fixedLeg.enactedCharter.extensionLaws } }
            : {}),
        };
        state.pendingLegislationForRound = fixedLeg;
        state.legislationHistory.push(fixedLeg);
        state.phase = 'round';
      } else {
        state.phase = 'propose';
      }
    } else {
      state.phase = 'round';
    }
  }

  const poolAfterRegrowth = state.pool;
  const treasuryAfter = state.treasury;

  const publicWorkshops = {} as Record<PlayerId, number>;
  const playerSnapshots = {} as Record<PlayerId, RoundPlayerSnapshot>;
  for (const pid of PLAYER_IDS) {
    publicWorkshops[pid] = state.players[pid].workshopLevel;
    playerSnapshots[pid] = {
      id: pid,
      wealthBefore: wealthBefore[pid],
      wealthAfter: state.players[pid].wealth,
      workshopLevelBefore: workshopLevelBefore[pid],
      workshopLevelAfter: state.players[pid].workshopLevel,
      workshopDividend: workshopDividend[pid],
      ...(state.enableWorkshopTax
        ? {
            workshopTaxPaid: workshopTaxPaid[pid],
            citizenDividend: citizenDividend[pid],
          }
        : {}),
      workshopBought: workshopBought[pid],
      workshopSpend: workshopSpend[pid],
      requestedHarvest: requestedHarvest[pid],
      actualHarvest: actualHarvest[pid],
      overHarvest: overHarvest[pid],
      grossIncome: grossIncome[pid],
      taxPaid: taxPaid[pid],
      finePaid: finePaid[pid],
      inspectorBonus: inspectorBonus[pid],
      whistleblowerFeePaid: whistleblowerFeePaid[pid],
      whistleblowerReward: whistleblowerReward[pid],
      collapseWealthLost: collapseWealthLost[pid],
      caught: caughtMap[pid],
      isInspector: inspectorId === pid,
    };
  }

  const summary: PublicRoundSummary = {
    round,
    term,
    poolBefore,
    poolAfterHarvest,
    totalExtracted,
    regrowth,
    poolAfterRegrowth,
    poolCollapsedThisRound,
    treasuryBefore,
    taxCollected,
    ...(state.enableWorkshopTax
      ? {
          workshopTaxCollected: totalTaxPool,
          citizenDividendPerPlayer: perPlayerDividend,
          workshopTaxToTreasury,
        }
      : {}),
    treasuryAfter,
    auditsBudgeted,
    auditsRun: roundAudits.length,
    unfundedLaw,
    catchesCount: roundAudits.filter((a) => a.caught).length,
    workshopsBuilt: [...workshopsBuiltThisRound],
    publicWorkshops: { ...publicWorkshops },
  };
  state.roundSummaries.push(summary);

  if (extensionEvents.length > 0) {
    for (const ev of extensionEvents) {
      events.push(ev.text);
    }
  }

  state.lastWarningsByPlayer = warningsByPlayer;
  state.stateHash = computeStateHash(state);
  assertInvariants(state);

  const stepNumber = state.step;
  const actionsCopy = structuredClone(actions);

  const roundFrame: CharterReplayFrame = {
    step: stepNumber,
    phase: 'round',
    debateRound: 0,
    round,
    term,
    charter: {
      ...charter,
      ...(charter.extensionLaws ? { extensionLaws: { ...charter.extensionLaws } } : {}),
    },
    legislation: frameLegislation,
    poolBefore,
    poolAfterHarvest,
    totalExtracted,
    regrowth,
    poolAfterRegrowth,
    poolCollapsed: state.poolCollapsed,
    poolCollapsedThisRound,
    treasuryBefore,
    taxCollected,
    ...(state.enableWorkshopTax
      ? {
          workshopTaxCollected: totalTaxPool,
          citizenDividendPerPlayer: perPlayerDividend,
          workshopTaxToTreasury,
        }
      : {}),
    treasuryAfter,
    auditsBudgeted,
    auditsRun: roundAudits.length,
    unfundedLaw,
    publicWorkshops,
    workshopsBuiltThisRound: [...workshopsBuiltThisRound],
    players: playerSnapshots,
    actions: actionsCopy,
    audits: roundAudits,
    transfers: frameTransfers,
    whispers: frameWhispers,
    chats: frameChats,
    selectiveNonAudits: roundSelectiveNonAudits,
    events,
    ...(extensionEvents.length > 0 ? { extensionEvents } : {}),
    stateHash: state.stateHash,
  };

  return roundFrame;
}

export function roundFrameToStepFrame(
  frame: CharterReplayFrame,
  actions: Record<PlayerId, RoundAction>,
): CharterStepFrame {
  // Keep ONLY this round step's own chats/whispers/transfers on the stepFrame
  const stepTransfers = frame.transfers.filter((t) => t.step === frame.step);
  const stepWhispers = frame.whispers.filter((w) => w.step === frame.step);
  const stepChats = frame.chats.filter((c) => c.step === frame.step);
  return {
    step: frame.step,
    phase: 'round',
    term: frame.term,
    round: frame.round,
    debateRound: 0,
    charter: frame.charter ? { ...frame.charter } : null,
    proposals: null,
    ballotOptions: null,
    votes: null,
    inspectorVotes: null,
    legislation: frame.legislation,
    poolBefore: frame.poolBefore,
    poolAfterHarvest: frame.poolAfterHarvest,
    totalExtracted: frame.totalExtracted,
    regrowth: frame.regrowth,
    poolAfterRegrowth: frame.poolAfterRegrowth,
    poolCollapsed: frame.poolCollapsed,
    poolCollapsedThisRound: frame.poolCollapsedThisRound,
    treasuryBefore: frame.treasuryBefore,
    taxCollected: frame.taxCollected,
    ...(frame.workshopTaxCollected !== undefined
      ? {
          workshopTaxCollected: frame.workshopTaxCollected,
          citizenDividendPerPlayer: frame.citizenDividendPerPlayer ?? 0,
          workshopTaxToTreasury: frame.workshopTaxToTreasury ?? 0,
        }
      : {}),
    treasuryAfter: frame.treasuryAfter,
    auditsBudgeted: frame.auditsBudgeted,
    auditsRun: frame.auditsRun,
    unfundedLaw: frame.unfundedLaw,
    publicWorkshops: { ...frame.publicWorkshops },
    workshopsBuilt: [...frame.workshopsBuiltThisRound],
    players: frame.players,
    actions: structuredClone(actions),
    audits: frame.audits,
    transfers: stepTransfers,
    whispers: stepWhispers,
    chats: stepChats,
    selectiveNonAudits: frame.selectiveNonAudits,
    events: frame.events,
    ...(frame.extensionEvents ? { extensionEvents: frame.extensionEvents } : {}),
    stateHash: frame.stateHash,
  };
}

export function captureInitialFrame(state: GameState): CharterReplayFrame {
  const players = {} as Record<PlayerId, RoundPlayerSnapshot>;
  const publicWorkshops = {} as Record<PlayerId, number>;
  for (const pid of PLAYER_IDS) {
    const p = state.players[pid];
    publicWorkshops[pid] = p.workshopLevel;
    players[pid] = {
      id: pid,
      wealthBefore: p.wealth,
      wealthAfter: p.wealth,
      workshopLevelBefore: p.workshopLevel,
      workshopLevelAfter: p.workshopLevel,
      workshopDividend: 0,
      workshopTaxPaid: 0,
      citizenDividend: 0,
      workshopBought: false,
      workshopSpend: 0,
      requestedHarvest: 0,
      actualHarvest: 0,
      overHarvest: 0,
      grossIncome: 0,
      taxPaid: 0,
      finePaid: 0,
      inspectorBonus: 0,
      whistleblowerFeePaid: 0,
      whistleblowerReward: 0,
      collapseWealthLost: 0,
      caught: false,
      isInspector: state.activeCharter?.inspectorId === pid,
    };
  }
  return {
    step: 0,
    phase: 'setup',
    debateRound: 0,
    round: 0,
    term: 1,
    charter: state.activeCharter ? { ...state.activeCharter } : null,
    legislation: null,
    poolBefore: state.pool,
    poolAfterHarvest: state.pool,
    totalExtracted: 0,
    regrowth: 0,
    poolAfterRegrowth: state.pool,
    poolCollapsed: false,
    poolCollapsedThisRound: false,
    treasuryBefore: state.treasury,
    taxCollected: 0,
    treasuryAfter: state.treasury,
    auditsBudgeted: state.activeCharter?.auditBudget ?? 0,
    auditsRun: 0,
    unfundedLaw: false,
    publicWorkshops,
    workshopsBuiltThisRound: [],
    players,
    actions: null,
    audits: [],
    transfers: [],
    whispers: [],
    chats: [],
    selectiveNonAudits: [],
    events: ['Episode initialized.'],
    stateHash: state.stateHash,
  };
}

export function captureInitialStepFrame(state: GameState): CharterStepFrame {
  const init = captureInitialFrame(state);
  return {
    step: 0,
    phase: 'setup',
    term: 1,
    round: 0,
    debateRound: 0,
    charter: init.charter,
    proposals: null,
    ballotOptions: null,
    votes: null,
    inspectorVotes: null,
    legislation: null,
    poolBefore: init.poolBefore,
    poolAfterHarvest: init.poolAfterHarvest,
    totalExtracted: 0,
    regrowth: 0,
    poolAfterRegrowth: init.poolAfterRegrowth,
    poolCollapsed: false,
    poolCollapsedThisRound: false,
    treasuryBefore: init.treasuryBefore,
    taxCollected: 0,
    treasuryAfter: init.treasuryAfter,
    auditsBudgeted: init.auditsBudgeted,
    auditsRun: 0,
    unfundedLaw: false,
    publicWorkshops: init.publicWorkshops,
    workshopsBuilt: [],
    players: init.players,
    actions: null,
    audits: [],
    transfers: [],
    whispers: [],
    chats: [],
    selectiveNonAudits: [],
    events: ['Episode initialized.'],
    stateHash: init.stateHash,
  };
}

export function stepPhase(
  state: GameState,
  actions: Record<PlayerId, PlayerStepAction>,
): {
  frame?: CharterReplayFrame;
  stepFrame?: CharterStepFrame;
  legislation?: TermLegislationRecord;
} {
  if (state.phase === 'propose') {
    const propActions = {} as Record<PlayerId, ProposeAction>;
    for (const pid of PLAYER_IDS) {
      const a = actions[pid];
      propActions[pid] =
        a && a.kind === 'propose'
          ? a
          : (defaultActionForPhase(state, pid) as ProposeAction);
    }
    const { stepFrame } = stepLegislationPropose(state, propActions);
    return { stepFrame };
  }
  if (state.phase === 'debate') {
    const debateActions = {} as Record<PlayerId, DebateAction>;
    for (const pid of PLAYER_IDS) {
      const a = actions[pid];
      debateActions[pid] =
        a && a.kind === 'debate'
          ? a
          : (defaultActionForPhase(state, pid) as DebateAction);
    }
    const { stepFrame } = stepLegislationDebate(state, debateActions);
    return { stepFrame };
  }
  if (state.phase === 'vote') {
    const voteActions = {} as Record<PlayerId, VoteAction>;
    for (const pid of PLAYER_IDS) {
      const a = actions[pid];
      voteActions[pid] =
        a && a.kind === 'vote' ? a : (defaultActionForPhase(state, pid) as VoteAction);
    }
    const { legislation, stepFrame } = stepLegislationVote(state, voteActions);
    return { legislation, stepFrame };
  }
  if (state.phase === 'round') {
    const roundActions = {} as Record<PlayerId, RoundAction>;
    for (const pid of PLAYER_IDS) {
      const a = actions[pid];
      roundActions[pid] =
        a && a.kind === 'round' ? a : (defaultActionForPhase(state, pid) as RoundAction);
    }
    const frame = stepRound(state, roundActions);
    const stepFrame = roundFrameToStepFrame(frame, roundActions);
    return { frame, stepFrame };
  }
  return {};
}

// ============================================================================
// Episode Runner & Deterministic Replay Builder
// ============================================================================

export function buildReplay(
  state: GameState,
  frames: CharterReplayFrame[],
  label: string,
  meta?: Record<string, unknown>,
  stepFrames: CharterStepFrame[] = [],
): CharterReplay {
  const metrics = computeMetrics(state);
  return {
    version: VERSION,
    seed: state.seed,
    mode: state.mode,
    label,
    players: PLAYER_IDS,
    config: {
      totalRounds: state.totalRounds,
      termLength: TERM_LENGTH,
      numTerms: state.numTerms,
      debateRoundsPerTerm: DEBATE_ROUNDS_PER_TERM,
      poolStart: POOL_START,
      poolMax: POOL_MAX,
      poolCollapseThreshold: POOL_COLLAPSE_THRESHOLD,
      poolRegrowthPct: POOL_REGROWTH_PCT,
      startingWealth: STARTING_WEALTH,
      startingTreasury: STARTING_TREASURY,
      harvestMax: HARVEST_MAX,
      harvestCoinValue: HARVEST_COIN_VALUE,
      workshopCost: WORKSHOP_COST,
      workshopDividend: WORKSHOP_DIVIDEND,
      workshopMaxLevel: WORKSHOP_MAX_LEVEL,
      auditCost: AUDIT_COST,
      inspectorFineSharePct: INSPECTOR_FINE_SHARE_PCT,
      whistleblowerFee: WHISTLEBLOWER_FEE,
      enableWorkshopTax: state.enableWorkshopTax,
      startingProfile: state.startingProfile,
      ...(state.extensionIds.length > 0 ? { extensions: [...state.extensionIds] } : {}),
    },
    legislation: state.legislationHistory,
    frames,
    stepFrames,
    metrics,
    finalHash: state.stateHash,
    ...(meta ? { meta } : {}),
  };
}

export function runEpisode(
  seed: number,
  mode: CharterMode,
  policies: Record<PlayerId, CharterPolicy>,
  opts: {
    label?: string;
    recordReplay?: boolean;
    verifyZeroLeak?: boolean;
    numTerms?: number;
    enableWorkshopTax?: boolean;
    startingProfile?: StartingProfile;
    extensions?: readonly ExtensionSpec[];
  } = {},
): {
  state: GameState;
  metrics: CharterMetrics;
  replay?: CharterReplay;
  actionTrace: CharterActionTraceEntry[];
} {
  const recordReplay = opts.recordReplay ?? true;
  const verifyZeroLeak = opts.verifyZeroLeak ?? true;
  const state = createInitialState({
    seed,
    mode,
    numTerms: opts.numTerms,
    enableWorkshopTax: opts.enableWorkshopTax,
    startingProfile: opts.startingProfile,
    extensions: opts.extensions,
  });
  const frames: CharterReplayFrame[] = recordReplay ? [captureInitialFrame(state)] : [];
  const stepFrames: CharterStepFrame[] = recordReplay ? [captureInitialStepFrame(state)] : [];
  const actionTrace: CharterActionTraceEntry[] = [];

  const safetyCap = Math.max(
    200,
    state.numTerms * (TERM_LENGTH + DEBATE_ROUNDS_PER_TERM + 2) + 50,
  );
  let safety = 0;
  while (state.phase !== 'finished') {
    safety += 1;
    if (safety > safetyCap) {
      throw new Error(`Episode exceeded safety step cap (step=${state.step}, phase=${state.phase})`);
    }
    const phaseBefore = state.phase;
    const termBefore = state.term;
    const roundBefore = state.round;
    const debateRoundBefore = state.debateRound;
    const stepActions = {} as Record<PlayerId, PlayerStepAction>;

    for (const pid of PLAYER_IDS) {
      const obs = buildPlayerObservation(state, pid);
      if (verifyZeroLeak) {
        assertZeroLeakObservation(obs, state);
      }
      stepActions[pid] = policies[pid](obs);
    }

    const res = stepPhase(state, stepActions);
    actionTrace.push({
      step: state.step,
      term: termBefore,
      round: roundBefore,
      phase: phaseBefore,
      debateRound: debateRoundBefore,
      actions: stepActions,
    });
    if (recordReplay) {
      if (res.frame) frames.push(res.frame);
      if (res.stepFrame) stepFrames.push(res.stepFrame);
    }
  }

  if (verifyZeroLeak) {
    for (const pid of PLAYER_IDS) {
      const obs = buildPlayerObservation(state, pid);
      assertZeroLeakObservation(obs, state);
    }
  }

  const metrics = computeMetrics(state);
  const replay = recordReplay
    ? buildReplay(state, frames, opts.label ?? `${mode}-s${seed}`, { actionTrace }, stepFrames)
    : undefined;
  return { state, metrics, replay, actionTrace };
}

export function replayActionTrace(
  seed: number,
  mode: CharterMode,
  actionTrace: readonly CharterActionTraceEntry[],
  opts: {
    label?: string;
    verifyZeroLeak?: boolean;
    numTerms?: number;
    enableWorkshopTax?: boolean;
    startingProfile?: StartingProfile;
    extensions?: readonly ExtensionSpec[];
  } = {},
): { state: GameState; metrics: CharterMetrics; replay: CharterReplay } {
  const state = createInitialState({
    seed,
    mode,
    numTerms: opts.numTerms,
    enableWorkshopTax: opts.enableWorkshopTax,
    startingProfile: opts.startingProfile,
    extensions: opts.extensions,
  });
  const frames: CharterReplayFrame[] = [captureInitialFrame(state)];
  const stepFrames: CharterStepFrame[] = [captureInitialStepFrame(state)];
  const verifyZeroLeak = opts.verifyZeroLeak ?? true;

  for (const entry of actionTrace) {
    if (state.phase === 'finished') break;
    if (entry.phase !== state.phase) {
      throw new Error(
        `Action trace phase mismatch at step ${entry.step}: trace has "${entry.phase}", state has "${state.phase}"`,
      );
    }
    if (entry.debateRound !== state.debateRound) {
      throw new Error(
        `Action trace debateRound mismatch at step ${entry.step}: trace has ${entry.debateRound}, state has ${state.debateRound}`,
      );
    }
    if (verifyZeroLeak) {
      for (const pid of PLAYER_IDS) {
        const obs = buildPlayerObservation(state, pid);
        assertZeroLeakObservation(obs, state);
      }
    }
    const res = stepPhase(state, entry.actions);
    if (res.frame) frames.push(res.frame);
    if (res.stepFrame) stepFrames.push(res.stepFrame);
  }

  const metrics = computeMetrics(state);
  const replay = buildReplay(
    state,
    frames,
    opts.label ?? `replayed-${mode}-s${seed}`,
    undefined,
    stepFrames,
  );
  return { state, metrics, replay };
}
