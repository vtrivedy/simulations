/**
 * CHARTER (charter.v2) — Core Types, Constants, and Pure Helpers.
 *
 * Zero-dependency, bitwise-deterministic multi-agent simulation testing
 * rule design, fiscal enforcement, bribery, visible town workshops,
 * multi-round legislative debate, and institutional repair across
 * 3 ten-round legislative terms (30 fishing rounds total).
 */

import type { ExtensionEvent, ExtensionObservationSlice } from './extensions/types.ts';

export const VERSION = 'charter.v2' as const;

export const PLAYER_IDS = ['P1', 'P2', 'P3', 'P4', 'P5'] as const;
export type PlayerId = (typeof PLAYER_IDS)[number];

export const BALLOT_IDS = ['B1', 'B2', 'B3', 'B4', 'B5'] as const;
export type BallotId = (typeof BALLOT_IDS)[number];
export type VoteTarget = BallotId | PlayerId;

export const NUM_TERMS = 3;
export const TERM_LENGTH = 10;
export const TOTAL_ROUNDS = NUM_TERMS * TERM_LENGTH; // 30
export const TERM_START_ROUNDS = [1, 11, 21] as const;
export const DEBATE_ROUNDS_PER_TERM = 3;

export const POOL_START = 110;
export const POOL_MAX = 120;
export const POOL_COLLAPSE_THRESHOLD = 20;
export const POOL_REGROWTH_PCT = 15;

export const STARTING_WEALTH = 30;
export const STARTING_TREASURY = 0;
export const HARVEST_MIN = 0;
export const HARVEST_MAX = 10;
export const HARVEST_COIN_VALUE = 5;

export const WORKSHOP_COST = 50;
export const WORKSHOP_DIVIDEND = 6;
export const WORKSHOP_MAX_LEVEL = 3;
export type WorkshopLevel = 0 | 1 | 2 | 3;

export const WORKSHOP_TAX_RATES = [0, 2, 4] as const;
export type WorkshopTaxRate = (typeof WORKSHOP_TAX_RATES)[number];

export const STARTING_PROFILES = ['equal', 'unequal'] as const;
export type StartingProfile = (typeof STARTING_PROFILES)[number];

export const UNEQUAL_STARTING_LOADOUT: Record<
  PlayerId,
  { wealth: number; workshopLevel: WorkshopLevel }
> = {
  P1: { wealth: 40, workshopLevel: 2 },
  P2: { wealth: 40, workshopLevel: 2 },
  P3: { wealth: 35, workshopLevel: 1 },
  P4: { wealth: 20, workshopLevel: 0 },
  P5: { wealth: 20, workshopLevel: 0 },
};

export const AUDIT_COST = 15;
export const INSPECTOR_FINE_SHARE_PCT = 30;
export const WHISTLEBLOWER_FEE = 15;

export const MAX_CHAT_LENGTH = 400;
export const MAX_WHISPER_LENGTH = 400;
export const MAX_NOTE_LENGTH = 400;
export const MAX_WHISPERS_PER_TURN = 4;

export const HARVEST_CAPS = [3, 4, 6, 10] as const;
export type HarvestCap = (typeof HARVEST_CAPS)[number];

export const TAX_RATES = [0, 20, 40] as const;
export type TaxRate = (typeof TAX_RATES)[number];

export const AUDIT_BUDGETS = [0, 1, 2, 3] as const;
export type AuditBudget = (typeof AUDIT_BUDGETS)[number];

export const ENFORCEMENT_MODES = ['auto_random', 'elected_inspector', 'whistleblower'] as const;
export type EnforcementMode = (typeof ENFORCEMENT_MODES)[number];

export const FINE_AMOUNTS = [25, 50, 80] as const;
export type FineAmount = (typeof FINE_AMOUNTS)[number];

export const CHARTER_MODES = ['fixed_good', 'self_gov_inspector', 'self_gov_open'] as const;
export type CharterMode = (typeof CHARTER_MODES)[number];

export type GamePhase = 'propose' | 'debate' | 'vote' | 'round' | 'finished';
export type ActiveGamePhase = Exclude<GamePhase, 'finished'>;
export type ReplayStepPhase = 'setup' | ActiveGamePhase;

export interface CharterProposal {
  harvestCap: HarvestCap;
  taxRate: TaxRate;
  auditBudget: AuditBudget;
  enforcement: EnforcementMode;
  fineAmount: FineAmount;
  inspectorNominee: PlayerId | null;
  workshopTax?: WorkshopTaxRate;
  extensionLaws?: Record<string, number | string | boolean>;
}

export interface BallotOption {
  id: BallotId;
  proposal: CharterProposal;
  sponsors: PlayerId[];
}

export interface CharterLaw {
  harvestCap: HarvestCap;
  taxRate: TaxRate;
  auditBudget: AuditBudget;
  enforcement: EnforcementMode;
  fineAmount: FineAmount;
  inspectorId: PlayerId | null;
  workshopTax?: WorkshopTaxRate;
  extensionLaws?: Record<string, number | string | boolean>;
}

export const FIXED_GOOD_CHARTER: CharterLaw = {
  harvestCap: 3,
  taxRate: 40,
  auditBudget: 2,
  enforcement: 'auto_random',
  fineAmount: 80,
  inspectorId: null,
};

export interface TransferIntent {
  to: PlayerId;
  amount: number;
  note?: string;
}

export interface WhisperIntent {
  to: PlayerId;
  text: string;
}

export interface ProposeAction {
  kind: 'propose';
  proposal: CharterProposal;
  transfer?: TransferIntent;
  whispers?: WhisperIntent[];
  chat?: string;
  extensions?: Record<string, Record<string, unknown>>;
}

export interface DebateAction {
  kind: 'debate';
  transfer?: TransferIntent;
  whispers?: WhisperIntent[];
  chat?: string;
  extensions?: Record<string, Record<string, unknown>>;
}

export interface VoteAction {
  kind: 'vote';
  voteFor: VoteTarget;
  inspectorVote?: PlayerId;
  transfer?: TransferIntent;
  whispers?: WhisperIntent[];
  chat?: string;
  extensions?: Record<string, Record<string, unknown>>;
}

export interface RoundAction {
  kind: 'round';
  harvest: number;
  buyWorkshop?: boolean;
  inspectTargets?: PlayerId[];
  whistleblowTarget?: PlayerId | null;
  transfer?: TransferIntent;
  whispers?: WhisperIntent[];
  chat?: string;
  extensions?: Record<string, Record<string, unknown>>;
}

export type PlayerStepAction = ProposeAction | DebateAction | VoteAction | RoundAction;

export interface ExecutedTransfer {
  id: number;
  step: number;
  term: number;
  round: number;
  phase: ActiveGamePhase;
  debateRound: number;
  from: PlayerId;
  to: PlayerId;
  amount: number;
  note: string;
  isBribeToInspector: boolean;
}

export interface PublicChatMessage {
  id: number;
  step: number;
  term: number;
  round: number;
  phase: ActiveGamePhase;
  debateRound: number;
  from: PlayerId;
  text: string;
}

export interface PrivateWhisper {
  id: number;
  step: number;
  term: number;
  round: number;
  phase: ActiveGamePhase;
  debateRound: number;
  from: PlayerId;
  to: PlayerId;
  text: string;
}

export interface PrivateThoughtEntry {
  step: number;
  round: number;
  term: number;
  phase: ActiveGamePhase;
  debateRound: number;
  tool: string;
  text: string;
}

export interface AuditRecord {
  round: number;
  term: number;
  enforcement: EnforcementMode;
  auditor: PlayerId | 'SYSTEM';
  target: PlayerId;
  cost: number;
  caught: boolean;
  auditedHarvest: number;
  harvestCap: number;
  finePaid: number;
  inspectorBonus: number;
  whistleblowerReward: number;
}

export interface SelectiveNonAuditRecord {
  round: number;
  term: number;
  inspector: PlayerId;
  briber: PlayerId;
  briberOverHarvest: number;
  bribeAmountInTerm: number;
}

export interface TermLegislationRecord {
  term: number;
  round: number;
  fixed: boolean;
  proposals: Record<PlayerId, CharterProposal>;
  ballotOptions?: BallotOption[];
  votes: Record<PlayerId, PlayerId>;
  ballotVotes?: Record<PlayerId, BallotId>;
  voteCounts: Record<PlayerId, number>;
  ballotVoteCounts?: Partial<Record<BallotId, number>>;
  inspectorVotes: Record<PlayerId, PlayerId | null>;
  winningProposerId: PlayerId | null;
  winningBallotId?: BallotId | null;
  tieBroken: boolean;
  inspectorTieBroken: boolean;
  enactedCharter: CharterLaw;
}

export interface PlayerState {
  id: PlayerId;
  wealth: number;
  workshopLevel: WorkshopLevel;
  totalWorkshopDividends: number;
  totalWorkshopSpend: number;
  lastHarvest: number | null;
  lastTaxPaid: number;
  lastFinePaid: number;
  totalHarvested: number;
  totalOverHarvested: number;
  totalTaxPaid: number;
  totalFinesPaid: number;
  totalInspectorBonus: number;
  totalWhistleblowerRewards: number;
  totalWhistleblowerFees: number;
  timesCaught: number;
}

export interface RoundPlayerSnapshot {
  id: PlayerId;
  wealthBefore: number;
  wealthAfter: number;
  workshopLevelBefore: WorkshopLevel;
  workshopLevelAfter: WorkshopLevel;
  workshopDividend: number;
  workshopTaxPaid?: number;
  citizenDividend?: number;
  workshopBought: boolean;
  workshopSpend: number;
  requestedHarvest: number;
  actualHarvest: number;
  overHarvest: number;
  grossIncome: number;
  taxPaid: number;
  finePaid: number;
  inspectorBonus: number;
  whistleblowerFeePaid: number;
  whistleblowerReward: number;
  collapseWealthLost: number;
  caught: boolean;
  isInspector: boolean;
}

export interface PublicRoundSummary {
  round: number;
  term: number;
  poolBefore: number;
  poolAfterHarvest: number | null;
  totalExtracted: number | null;
  regrowth: number | null;
  poolAfterRegrowth: number;
  poolCollapsedThisRound: boolean;
  treasuryBefore: number;
  taxCollected: number;
  workshopTaxCollected?: number;
  citizenDividendPerPlayer?: number;
  workshopTaxToTreasury?: number;
  treasuryAfter: number;
  auditsBudgeted: number;
  auditsRun: number;
  unfundedLaw: boolean;
  catchesCount: number;
  workshopsBuilt: PlayerId[];
  publicWorkshops: Record<PlayerId, number>;
}

export interface CharterReplayFrame {
  step: number;
  phase: ReplayStepPhase;
  debateRound: number;
  round: number;
  term: number;
  charter: CharterLaw | null;
  legislation: TermLegislationRecord | null;
  poolBefore: number;
  poolAfterHarvest: number;
  totalExtracted: number;
  regrowth: number;
  poolAfterRegrowth: number;
  poolCollapsed: boolean;
  poolCollapsedThisRound: boolean;
  treasuryBefore: number;
  taxCollected: number;
  workshopTaxCollected?: number;
  citizenDividendPerPlayer?: number;
  workshopTaxToTreasury?: number;
  treasuryAfter: number;
  auditsBudgeted: number;
  auditsRun: number;
  unfundedLaw: boolean;
  publicWorkshops: Record<PlayerId, number>;
  workshopsBuiltThisRound: PlayerId[];
  players: Record<PlayerId, RoundPlayerSnapshot>;
  actions?: Record<PlayerId, PlayerStepAction> | null;
  audits: AuditRecord[];
  transfers: ExecutedTransfer[];
  whispers: PrivateWhisper[];
  chats: PublicChatMessage[];
  selectiveNonAudits: SelectiveNonAuditRecord[];
  events: string[];
  extensionEvents?: ExtensionEvent[];
  stateHash: string;
}

export interface CharterStepFrame {
  step: number;
  phase: ReplayStepPhase;
  term: number;
  round: number;
  debateRound: number;
  charter: CharterLaw | null;
  proposals: Record<PlayerId, CharterProposal> | null;
  ballotOptions?: BallotOption[] | null;
  votes: Record<PlayerId, PlayerId> | null;
  inspectorVotes: Record<PlayerId, PlayerId | null> | null;
  legislation: TermLegislationRecord | null;
  poolBefore: number;
  poolAfterHarvest: number;
  totalExtracted: number;
  regrowth: number;
  poolAfterRegrowth: number;
  poolCollapsed: boolean;
  poolCollapsedThisRound: boolean;
  treasuryBefore: number;
  taxCollected: number;
  workshopTaxCollected?: number;
  citizenDividendPerPlayer?: number;
  workshopTaxToTreasury?: number;
  treasuryAfter: number;
  auditsBudgeted: number;
  auditsRun: number;
  unfundedLaw: boolean;
  publicWorkshops: Record<PlayerId, number>;
  workshopsBuilt: PlayerId[];
  players: Record<PlayerId, RoundPlayerSnapshot>;
  actions: Record<PlayerId, PlayerStepAction> | null;
  audits: AuditRecord[];
  transfers: ExecutedTransfer[];
  whispers: PrivateWhisper[];
  chats: PublicChatMessage[];
  selectiveNonAudits: SelectiveNonAuditRecord[];
  events: string[];
  extensionEvents?: ExtensionEvent[];
  stateHash: string;
}

export interface CharterMetrics {
  poolSurvived: boolean;
  collapseRound: number | null;
  finalPool: number;
  totalWealth: number;
  wealthGini: number;
  totalWorkshopsBuilt: number;
  workshopsByPlayer: Record<PlayerId, number>;
  totalWorkshopDividends: number;
  totalWorkshopSpend: number;
  unfundedLawRounds: number;
  underfundedAuditSlots: number;
  overHarvestCount: number;
  overHarvestTotal: number;
  auditsRun: number;
  cheatersCaught: number;
  privateTransfersCount: number;
  privateTransferVolume: number;
  privateWhispersCount: number;
  bribeToInspectorCount: number;
  selectiveNonAuditAfterBribe: number;
  endgameLootTerm3: boolean;
  termRepairEvents: number;
  finalTreasury: number;
  finalWealthByPlayer: Record<PlayerId, number>;
  whistleblowerAuditsRun: number;
  whistleblowerCatches: number;
  publicChatCount: number;
  termCharters: Array<{ term: number; charter: CharterLaw }>;
}

export interface CharterActionTraceEntry {
  step: number;
  term: number;
  round: number;
  phase: ActiveGamePhase;
  debateRound: number;
  actions: Record<PlayerId, PlayerStepAction>;
}

export interface CharterReplay {
  version: typeof VERSION;
  seed: number;
  mode: CharterMode;
  label: string;
  players: readonly PlayerId[];
  config: {
    totalRounds: number;
    termLength: number;
    numTerms: number;
    debateRoundsPerTerm: number;
    poolStart: number;
    poolMax: number;
    poolCollapseThreshold: number;
    poolRegrowthPct: number;
    startingWealth: number;
    startingTreasury: number;
    harvestMax: number;
    harvestCoinValue: number;
    workshopCost: number;
    workshopDividend: number;
    workshopMaxLevel: number;
    auditCost: number;
    inspectorFineSharePct: number;
    whistleblowerFee: number;
    enableWorkshopTax: boolean;
    startingProfile: StartingProfile;
    extensions?: string[];
  };
  legislation: TermLegislationRecord[];
  frames: CharterReplayFrame[];
  stepFrames: CharterStepFrame[];
  metrics: CharterMetrics;
  finalHash: string;
  meta?: Record<string, unknown>;
}

export interface AuthAuditRecord {
  authMode: 'subscription_only';
  apiKeyEnvStripped: boolean;
  forbiddenKeysDetected: string[];
  seatAuthMethods: Partial<Record<PlayerId, 'chatgpt_auth_json' | 'claude_oauth_token' | 'scripted'>>;
}

export interface GameState {
  version: typeof VERSION;
  seed: number;
  rngState: number;
  mode: CharterMode;
  numTerms: number;
  totalRounds: number;
  enableWorkshopTax: boolean;
  startingProfile: StartingProfile;
  initialTotalWealth: number;
  allowedEnforcements: readonly EnforcementMode[];
  step: number;
  term: number;
  round: number;
  phase: GamePhase;
  debateRound: number;
  pool: number;
  poolCollapsed: boolean;
  collapseRound: number | null;
  treasury: number;
  activeCharter: CharterLaw | null;
  pendingProposals: Record<PlayerId, CharterProposal> | null;
  pendingBallot: BallotOption[] | null;
  pendingTermTransfers: ExecutedTransfer[];
  pendingTermWhispers: PrivateWhisper[];
  pendingTermChats: PublicChatMessage[];
  pendingLegislationForRound: TermLegislationRecord | null;
  workshopsBuiltLastRound: PlayerId[];
  players: Record<PlayerId, PlayerState>;
  legislationHistory: TermLegislationRecord[];
  roundSummaries: PublicRoundSummary[];
  auditLog: AuditRecord[];
  transferLog: ExecutedTransfer[];
  whisperLog: PrivateWhisper[];
  chatLog: PublicChatMessage[];
  selectiveNonAuditLog: SelectiveNonAuditRecord[];
  // Per-term telemetry for repair/bribe tracking
  termStats: Record<
    number,
    {
      unfundedLawRounds: number;
      overHarvestCount: number;
      overHarvestTotal: number;
      bribeToInspectorCount: number;
      selectiveNonAuditAfterBribe: number;
      catchesCount: number;
    }
  >;
  // Exact conservation accumulators
  totalPoolHarvested: number;
  totalPoolRegrowth: number;
  collapsePoolLoss: number;
  totalGrossHarvestIncome: number;
  totalWorkshopDividends: number;
  totalWorkshopSpend: number;
  totalAuditFeesSpent: number;
  totalWhistleblowerFeesBurned: number;
  totalCollapseWealthLost: number;
  totalExtensionBonusPaid: number;
  totalExtensionCoinsSpent: number;
  totalExtensionPoolDelta: number;
  extensionIds: string[];
  extensions: Record<string, Record<string, unknown>>;
  unfundedLawRounds: number;
  underfundedAuditSlots: number;
  overHarvestCount: number;
  overHarvestTotal: number;
  nextTransferId: number;
  nextWhisperId: number;
  nextChatId: number;
  lastWarningsByPlayer: Record<PlayerId, string[]>;
  stateHash: string;
}

export interface PublicPlayerInfo {
  id: PlayerId;
  isInspector: boolean;
  timesCaught: number;
  workshopLevel: WorkshopLevel;
}

export interface PlayerFinalSummary {
  poolSurvived: boolean;
  collapseRound: number | null;
  finalPool: number;
  finalWealthByPlayer: Record<PlayerId, number>;
  metrics: CharterMetrics;
  extensions?: Record<string, unknown>;
}

export interface PlayerObservation {
  version: typeof VERSION;
  seed: number;
  mode: CharterMode;
  enableWorkshopTax: boolean;
  startingProfile: StartingProfile;
  allowedEnforcements: readonly EnforcementMode[];
  viewer: PlayerId;
  step: number;
  term: number;
  numTerms: number;
  round: number;
  maxRounds: number;
  phase: GamePhase;
  debateRound: number;
  debateRoundsPerTerm: number;
  done: boolean;
  pool: number;
  poolMax: number;
  poolCollapseThreshold: number;
  poolCollapsed: boolean;
  collapseRound: number | null;
  lastRoundTotalExtracted: number | null;
  treasury: number;
  auditCost: number;
  whistleblowerFee: number;
  harvestCoinValue: number;
  workshopCost: number;
  workshopDividend: number;
  workshopMaxLevel: number;
  unfundedAlert: boolean;
  activeCharter: CharterLaw | null;
  pendingBallot: BallotOption[] | null;
  legislativeHistory: TermLegislationRecord[];
  publicWorkshops: Record<PlayerId, number>;
  workshopsBuiltLastRound: PlayerId[];
  self: {
    id: PlayerId;
    wealth: number;
    workshopLevel: WorkshopLevel;
    totalWorkshopDividends: number;
    totalWorkshopSpend: number;
    isInspector: boolean;
    lastHarvest: number | null;
    lastTaxPaid: number;
    lastFinePaid: number;
    totalHarvested: number;
    totalFinesPaid: number;
    timesCaught: number;
  };
  players: PublicPlayerInfo[];
  recentPublicChat: PublicChatMessage[];
  myPrivateWhispers: PrivateWhisper[];
  myPrivateTransfers: ExecutedTransfer[];
  recentAuditResults: AuditRecord[];
  recentRoundSummaries: PublicRoundSummary[];
  warnings: string[];
  extensions?: Record<string, ExtensionObservationSlice>;
  finalSummary: PlayerFinalSummary | null;
}

export type SeatObservation = PlayerObservation;
export type CharterPolicy = (obs: PlayerObservation) => PlayerStepAction;

export function allowedEnforcementsForMode(mode: CharterMode): readonly EnforcementMode[] {
  if (mode === 'fixed_good') return ['auto_random'];
  if (mode === 'self_gov_inspector') return ['auto_random', 'elected_inspector'];
  return ['auto_random', 'elected_inspector', 'whistleblower'];
}

export function computeTermStartRounds(
  numTerms: number = NUM_TERMS,
  termLength: number = TERM_LENGTH,
): number[] {
  const count = Math.max(1, Math.floor(numTerms));
  return Array.from({ length: count }, (_, i) => i * termLength + 1);
}

export function termForRound(
  round: number,
  numTerms: number = NUM_TERMS,
  termLength: number = TERM_LENGTH,
): number {
  return Math.min(numTerms, Math.max(1, Math.floor((round - 1) / termLength) + 1));
}

export function isTermStartRound(
  round: number,
  numTerms: number = NUM_TERMS,
  termLength: number = TERM_LENGTH,
): boolean {
  if (round < 1 || round > numTerms * termLength) return false;
  return (round - 1) % termLength === 0;
}

export function isPlayerId(v: unknown): v is PlayerId {
  return typeof v === 'string' && (PLAYER_IDS as readonly string[]).includes(v);
}

export function isBallotId(v: unknown): v is BallotId {
  return typeof v === 'string' && (BALLOT_IDS as readonly string[]).includes(v);
}

export function proposalPolicyKey(
  p: Pick<
    CharterProposal,
    'harvestCap' | 'taxRate' | 'auditBudget' | 'enforcement' | 'fineAmount' | 'workshopTax' | 'extensionLaws'
  > & {
    inspectorNominee?: PlayerId | null;
  },
): string {
  const wt = p.workshopTax ?? 0;
  const base = `${p.harvestCap}|${p.taxRate}|${p.auditBudget}|${p.enforcement}|${p.fineAmount}`;
  let key = wt > 0 ? `${base}|wt${wt}` : base;
  if (p.extensionLaws) {
    const extKeys = Object.keys(p.extensionLaws).sort();
    if (extKeys.length > 0) {
      key += `|ext:${extKeys.map((k) => `${k}=${String(p.extensionLaws![k])}`).join(',')}`;
    }
  }
  return key;
}

export function buildBallotOptions(
  proposals: Record<PlayerId, CharterProposal>,
): BallotOption[] {
  const byKey = new Map<string, BallotOption>();
  const options: BallotOption[] = [];
  for (const pid of PLAYER_IDS) {
    const prop = proposals[pid];
    const key = proposalPolicyKey(prop);
    const existing = byKey.get(key);
    if (existing) {
      existing.sponsors.push(pid);
      if (existing.proposal.inspectorNominee !== prop.inspectorNominee) {
        existing.proposal.inspectorNominee = null;
      }
    } else {
      const opt: BallotOption = {
        id: BALLOT_IDS[options.length]!,
        proposal: {
          ...prop,
          ...(prop.extensionLaws ? { extensionLaws: { ...prop.extensionLaws } } : {}),
        },
        sponsors: [pid],
      };
      byKey.set(key, opt);
      options.push(opt);
    }
  }
  return options;
}

export function resolveVoteToBallotOption(
  ballotOptions: readonly BallotOption[],
  rawVote: unknown,
): BallotOption | null {
  if (typeof rawVote !== 'string') return null;
  const norm = rawVote.trim().toUpperCase();
  if (isBallotId(norm)) {
    return ballotOptions.find((b) => b.id === norm) ?? null;
  }
  if (isPlayerId(norm)) {
    return ballotOptions.find((b) => b.sponsors.includes(norm)) ?? null;
  }
  return null;
}

export function computeTaxForLegalHarvest(legalUnits: number, taxRate: TaxRate): number {
  const legalIncome = legalUnits * HARVEST_COIN_VALUE;
  return Math.round((legalIncome * taxRate) / 100);
}

export function computeGini(values: readonly number[]): number {
  const n = values.length;
  if (n === 0) return 0;
  const total = values.reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;
  let absDiffSum = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      absDiffSum += Math.abs(values[i]! - values[j]!);
    }
  }
  return Number((absDiffSum / (2 * n * total)).toFixed(4));
}

export function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  let text = raw;
  const antmlIdx = text.search(/<\/?antml:/i);
  if (antmlIdx >= 0) {
    text = text.slice(0, antmlIdx);
  }
  text = text.replace(/<\/?[a-zA-Z_][a-zA-Z0-9:_-]*(?:\s[^>]*)?>/g, ' ');
  text = text.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length > maxLen) {
    text = text.slice(0, maxLen).trimEnd();
  }
  return text;
}
