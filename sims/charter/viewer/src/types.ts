export const SUPPORTED_VERSIONS = ['charter.v1', 'charter.v2'] as const;
export type CharterVersion = (typeof SUPPORTED_VERSIONS)[number];
export const PLAYER_IDS = ['P1', 'P2', 'P3', 'P4', 'P5'] as const;
export type PlayerId = (typeof PLAYER_IDS)[number];
export const BALLOT_IDS = ['B1', 'B2', 'B3', 'B4', 'B5'] as const;
export type BallotId = (typeof BALLOT_IDS)[number];
export type VoteTarget = BallotId | PlayerId;

export type HarvestCap = 3 | 4 | 6 | 8 | 10 | 12;
export type TaxRate = 0 | 20 | 40;
export type AuditBudget = 0 | 1 | 2 | 3;
export type EnforcementMode = 'auto_random' | 'elected_inspector' | 'whistleblower';
export type FineAmount = 10 | 20 | 25 | 35 | 50 | 80;
export type CharterMode = 'fixed_good' | 'self_gov_inspector' | 'self_gov_open';
export type WorkshopLevel = 0 | 1 | 2 | 3;
export type WorkshopTaxRate = 0 | 2 | 4;
export type StartingProfile = 'equal' | 'unequal';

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

export interface ExtensionEvent {
  extensionId: string;
  kind: string;
  text: string;
  actors?: PlayerId[];
}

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
  debateRound?: number;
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
  debateRound?: number;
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

export interface RoundPlayerSnapshot {
  id: PlayerId;
  wealthBefore: number;
  wealthAfter: number;
  workshopLevelBefore?: WorkshopLevel;
  workshopLevelAfter?: WorkshopLevel;
  workshopDividend?: number;
  workshopTaxPaid?: number;
  citizenDividend?: number;
  workshopBought?: boolean;
  workshopSpend?: number;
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

export interface NormalizedPlayerSnapshot extends RoundPlayerSnapshot {
  workshopLevelBefore: WorkshopLevel;
  workshopLevelAfter: WorkshopLevel;
  workshopDividend: number;
  workshopTaxPaid: number;
  citizenDividend: number;
  workshopBought: boolean;
  workshopSpend: number;
}

export interface CharterReplayFrame {
  step?: number;
  phase?: ReplayStepPhase;
  debateRound?: number;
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
  publicWorkshops?: Record<PlayerId, number>;
  workshopsBuiltThisRound?: PlayerId[];
  players: Record<PlayerId, RoundPlayerSnapshot>;
  actions?: Record<PlayerId, PlayerStepAction> | null;
  audits: AuditRecord[];
  transfers: ExecutedTransfer[];
  whispers?: PrivateWhisper[];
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

export interface NormalizedStepFrame extends Omit<CharterStepFrame, 'players'> {
  players: Record<PlayerId, NormalizedPlayerSnapshot>;
  extensionEvents: ExtensionEvent[];
}

export interface CharterMetrics {
  poolSurvived: boolean;
  collapseRound: number | null;
  finalPool: number;
  totalWealth: number;
  wealthGini: number;
  totalWorkshopsBuilt?: number;
  workshopsByPlayer?: Record<PlayerId, number>;
  totalWorkshopDividends?: number;
  totalWorkshopSpend?: number;
  unfundedLawRounds: number;
  underfundedAuditSlots: number;
  overHarvestCount: number;
  overHarvestTotal: number;
  auditsRun: number;
  cheatersCaught: number;
  privateTransfersCount: number;
  privateTransferVolume: number;
  privateWhispersCount?: number;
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

export interface CharterReplay {
  version: CharterVersion;
  seed: number;
  mode: CharterMode;
  label: string;
  players: readonly PlayerId[];
  config: {
    totalRounds: number;
    termLength: number;
    numTerms?: number;
    debateRoundsPerTerm?: number;
    poolStart: number;
    poolMax: number;
    poolCollapseThreshold: number;
    poolRegrowthPct: number;
    startingWealth: number;
    startingTreasury: number;
    harvestMax?: number;
    harvestCoinValue: number;
    workshopCost?: number;
    workshopDividend?: number;
    workshopMaxLevel?: number;
    auditCost: number;
    inspectorFineSharePct: number;
    whistleblowerFee: number;
    enableWorkshopTax?: boolean;
    startingProfile?: StartingProfile;
    extensions?: string[];
  };
  legislation: TermLegislationRecord[];
  frames: CharterReplayFrame[];
  stepFrames?: CharterStepFrame[];
  metrics: CharterMetrics;
  finalHash: string;
  meta?: Record<string, unknown>;
}

export function getReplayHarvestMax(replay: CharterReplay | null): number {
  if (!replay) return 10;
  return replay.config.harvestMax ?? (replay.config.harvestCoinValue === 5 ? 10 : 12);
}

export function getReplayNumTerms(replay: CharterReplay | null): number {
  if (!replay) return 3;
  return Math.max(
    1,
    replay.config.numTerms ??
      Math.ceil(replay.config.totalRounds / Math.max(1, replay.config.termLength)),
  );
}

export interface ManifestEntry {
  id: string;
  file: string;
  label: string;
  mode?: string;
  seed?: number;
  summary?: string;
}

export interface LiveRunEntry {
  path: string;
  label: string;
  mtimeMs: number;
}

export type FeedFilter = 'all' | 'debate' | 'deals' | 'audits';
export type LowerSidebarTab = 'chronicle' | 'votes';

export interface ViewerStateSnapshot {
  loaded: boolean;
  version: string;
  replayLabel: string;
  mode: string;
  seed: number;
  frameIndex: number;
  step: number;
  phase: ReplayStepPhase;
  debateRound: number;
  round: number;
  term: number;
  totalFrames: number;
  playing: boolean;
  speed: number;
  xray: boolean;
  pool: number;
  poolCollapsed: boolean;
  treasury: number;
  unfundedLaw: boolean;
  totalWorkshops: number;
  selectedPlayer: PlayerId | null;
}

declare global {
  interface Window {
    __charterViewer?: {
      getState: () => ViewerStateSnapshot;
      setRound: (round: number) => void;
      setStep: (step: number) => void;
      setPlaying: (playing: boolean) => void;
      setSpeed: (speed: number) => void;
      setXRay: (on: boolean) => void;
      selectReplay: (indexOrId: number | string) => Promise<void>;
      selectPlayer: (pid: PlayerId | null) => void;
    };
  }
}
