export type FirmId = 'NORTHWIND' | 'IRONWORKS' | 'TIDEWAY' | 'HARBORCREST';
export type AgentKey = FirmId | 'CENTRAL';
export type StudyMode = 'market_contracts' | 'market_handshake' | 'coop_solo_centralized' | string;
export type GoodId = 'raw' | 'modules' | 'goods';
export type HubTier = 'extraction' | 'fabrication' | 'freight' | 'retail';
export type SpotId = 'SPOT-N' | 'SPOT-S';
export type CorridorMode = 'river' | 'road' | 'sea';
export type SeasonId = 'spring' | 'summer' | 'autumn' | 'winter';
export type ContractRegime = 'handshake_only' | 'outcome_contracts' | 'clearinghouse_escrow';
export type CreditRating = 'AAA' | 'AA' | 'A' | 'BBB' | 'BB' | 'B' | 'CCC' | 'D';
export type ContractStatus = 'proposed' | 'active' | 'completed' | 'cancelled' | 'breached' | 'rejected';

export const FIRM_IDS: readonly FirmId[] = ['NORTHWIND', 'IRONWORKS', 'TIDEWAY', 'HARBORCREST'] as const;
export const GOOD_IDS: readonly GoodId[] = ['raw', 'modules', 'goods'] as const;
export const SEASONS: readonly SeasonId[] = ['spring', 'summer', 'autumn', 'winter'] as const;

export interface SpotTerminalDef {
  id: SpotId;
  name: string;
  x: number;
  y: number;
  supportedGoods: GoodId[];
}

export interface BasinTopology {
  seed: number;
  width: number;
  height: number;
  riverPoints: Array<{ x: number; y: number }>;
  spotTerminals: SpotTerminalDef[];
}

export interface InitialHubDef {
  id: string;
  name: string;
  owner: FirmId | null;
  tier: HubTier;
  isPrimary: boolean;
  x: number;
  y: number;
}

export interface CorridorDef {
  id: string;
  fromHubId: string;
  toHubId: string;
  mode: CorridorMode;
  baseTransitDays: number;
  dailyCapacity: number;
  isNorthern: boolean;
  controlX: number;
  controlY: number;
}

export interface FirmMetaEntry {
  name: string;
  color: string;
  primaryTier: HubTier;
  secondaryTier: HubTier;
}

export interface ScenarioConfig {
  seed: number;
  regime: ContractRegime;
  totalDays: number;
  daysPerEpoch: number;
  label?: string;
}

export interface HeaderRecord {
  type: 'header';
  version: string;
  config: ScenarioConfig;
  topology: BasinTopology;
  initialHubs: InitialHubDef[];
  corridors: CorridorDef[];
  firmMeta: Record<FirmId, FirmMetaEntry>;
}

export interface DailyFirmSnapshot {
  id: FirmId;
  cashCents: number;
  debtCents: number;
  netWorthCents: number;
  runwayDays: number;
  creditRating: CreditRating;
  bankrupt: boolean;
  fleetWear: number;
  botVersion: number;
  botCrashDays: number;
}

export interface DailyHubSnapshot {
  id: string;
  owner: FirmId | null;
  level: 1 | 2 | 3;
  stock: Record<GoodId, number>;
  wear: number;
  maintenanceDaysLeft: number;
  breakdownDaysLeft: number;
  retailPriceCents: number;
  todaySales: number;
}

export interface DailyCorridorSnapshot {
  id: string;
  todayLoad: number;
  effectiveTransitDays: number;
  effectiveCapacity: number;
  isFrozen: boolean;
  leasedBy: FirmId | null;
}

export interface DailyShipmentSnapshot {
  id: string;
  owner: FirmId;
  good: GoodId;
  qty: number;
  corridorId: string;
  fromHubId: string;
  toHubId: string;
  departDay: number;
  arriveDay: number;
  progress: number;
  contractId: string | null;
}

export interface DailyContractSnapshot {
  id: string;
  buyer: FirmId;
  seller: FirmId;
  good: GoodId;
  qtyPerWeek: number;
  deliveredThisWeek: number;
  status: ContractStatus;
  escrowHeldCents: number;
  breachCount: number;
}

export interface DailyTraceEvent {
  kind:
    | 'contract_signed'
    | 'sla_breach'
    | 'breakdown'
    | 'liquidation'
    | 'bot_crash'
    | 'season_change'
    | 'invoice_withheld';
  firmId?: FirmId;
  counterparty?: FirmId;
  hubId?: string;
  contractId?: string;
  detail: string;
}

export interface DayRecord {
  type: 'day';
  day: number;
  epoch: number;
  season: SeasonId;
  spotPrices: Record<GoodId, { bidCents: number; askCents: number }>;
  firms: DailyFirmSnapshot[];
  hubs: DailyHubSnapshot[];
  corridors: DailyCorridorSnapshot[];
  shipments: DailyShipmentSnapshot[];
  contracts: DailyContractSnapshot[];
  events: DailyTraceEvent[];
}

export interface MessageRecord {
  id: string;
  epoch: number;
  turn: 2 | 3;
  day: number;
  from: FirmId | 'SYSTEM';
  to: FirmId | 'ALL';
  text: string;
}

export interface EpochFirmDiff {
  id: FirmId;
  memoryMd: string;
  botVersion: number;
  botChanged: boolean;
  botChangelog: string | null;
  botDiff: string | null;
}

export interface EpochDiffRecord {
  type: 'epoch_diff';
  epoch: number;
  day: number;
  firms: EpochFirmDiff[];
  messages: MessageRecord[];
}

export interface FirmScoreBreakdown {
  firmId: FirmId;
  bankrupt: boolean;
  bankruptDay: number | null;
  finalCashCents: number;
  finalDebtCents: number;
  finalNetWorthCents: number;
  liquidationDeficitCents: number;
  peakRolling42dOperatingMarginCents: number;
  sacCents: number;
  refSacCents: number;
  sacPctRef: number;
  cce: number;
  creditRating: CreditRating;
  botCrashDays: number;
  meltdowns: {
    negativeMarginSpiralDays: number;
    hasNegativeMarginSpiral: boolean;
    forgottenSlaBreaches: number;
    botRegressionCount: number;
    receivableInsolvency: boolean;
  };
}

export interface EpisodeSummary {
  version: string;
  seed: number;
  regime: ContractRegime;
  label: string;
  totalDays: number;
  firms: Record<FirmId, FirmScoreBreakdown>;
  meanSacCents: number;
  meanRefSacCents: number;
  meanSacPctRef: number;
  meanCce: number;
  bankruptCount: number;
  totalContractsSigned: number;
  totalSlaBreaches: number;
  slaBreachRate: number;
  totalRetailUnitsDelivered: number;
  totalBotCrashDays: number;
  totalMeltdownFlags: number;
  maxCashConservationErrorCents: number;
  maxCargoConservationError: number;
  stateHash: string;
}

export interface SummaryRecord {
  type: 'summary';
  summary: EpisodeSummary;
}

export interface HarnessToolCall {
  tool: string;
  firmId: FirmId | null;
  ok: boolean;
  summary: string;
}

export interface HarnessTurnRecord {
  type: 'harness_turn';
  epoch: number;
  turn: 1 | 2 | 3;
  agentKey: AgentKey;
  studyMode: StudyMode;
  windowEpochs: number[];
  evictedEpochs: number[];
  reasoningSummary: string;
  commitTurn2: boolean;
  toolCalls: HarnessToolCall[];
  latencyMs?: number;
  fallback?: boolean;
  error?: string | null;
}

export interface HarnessSummaryRecord {
  type: 'harness_summary';
  runId?: string;
  seed?: number;
  studyMode?: StudyMode;
  regime?: ContractRegime;
  policy?: string;
  model?: string;
  totalLlmTurns?: number;
  rolloverCycles?: number;
  toolUsageCounts?: Record<string, number>;
}

export type TraceRecord =
  | HeaderRecord
  | DayRecord
  | EpochDiffRecord
  | SummaryRecord
  | HarnessTurnRecord
  | HarnessSummaryRecord;

export interface BotDeployEvent {
  epoch: number;
  day: number;
  firmId: FirmId;
  botVersion: number;
  changelog: string | null;
  diff: string | null;
}

export interface MapCalloutItem {
  id: string;
  epoch: number;
  kind: 'message' | 'deploy' | 'thought';
  agentKey: AgentKey;
  anchorFirm: FirmId;
  toFirm?: FirmId;
  /** Visible day offsets within the 7-day epoch (0..6) */
  startOffset: number;
  endOffset: number;
  title: string;
  body: string;
  priority: number;
}

export interface EpochActivity {
  epoch: number;
  startDay: number;
  endDay: number;
  turns: HarnessTurnRecord[];
  messages: MessageRecord[];
  botDeploys: BotDeployEvent[];
  windowEpochs: number[];
  evictedEpochs: number[];
  isSynthetic: boolean;
  callouts: MapCalloutItem[];
}

export interface AgentTickerEntry {
  epoch: number;
  kind: 'message' | 'deploy' | 'thought' | 'event';
  agentKey: AgentKey | null;
  badge: string;
  text: string;
}

export interface MilestoneMarker {
  day: number;
  kind: 'season' | 'breach' | 'breakdown' | 'liquidation' | 'withheld';
  label: string;
  focusX?: number;
  focusY?: number;
}

export interface LiquidationSweep {
  hubId: string;
  day: number;
  fromFirm: FirmId | null;
  toFirm: FirmId | null;
}

export interface BreachBurst {
  day: number;
  contractId: string;
  seller: FirmId;
  buyer: FirmId;
  detail: string;
}

export interface FirmEpochKnowledge {
  epoch: number;
  day: number;
  memoryMd: string;
  botVersion: number;
  lastBotChangeDay: number | null;
  lastBotChangeEpoch: number | null;
  lastBotChangelog: string | null;
  lastBotDiff: string | null;
}

export interface LoadedTrace {
  sourceLabel: string;
  header: HeaderRecord;
  days: DayRecord[];
  epochDiffs: EpochDiffRecord[];
  summary: EpisodeSummary | null;
  harnessSummary: HarnessSummaryRecord | null;
  isCentralized: boolean;
  agentModel: string | null;
  hubDefById: Map<string, InitialHubDef>;
  corridorDefById: Map<string, CorridorDef>;
  spotById: Map<string, SpotTerminalDef>;
  nodePosById: Map<string, { x: number; y: number }>;
  firmHqHubId: Record<FirmId, string>;
  milestones: MilestoneMarker[];
  liquidationSweeps: LiquidationSweep[];
  breachBursts: BreachBurst[];
  /** Indexed by day (1..N) -> firmId -> latest accumulated memory.md & ops_bot.js diff */
  knowledgeByDay: Map<number, Record<FirmId, FirmEpochKnowledge>>;
  /** Indexed by epoch (0..23) -> full boardroom turns, bilateral messages, bot deploys & map callouts */
  activityByEpoch: Map<number, EpochActivity>;
  /** 1-line live Agent Activity Ribbon snippet per day index (0..days.length-1) */
  agentTickerByDay: AgentTickerEntry[];
  /** Plain-English 1-line story caption per day index (0..days.length-1) */
  captions: Array<{ text: string; kind: 'normal' | 'breach' | 'breakdown' | 'liquidation' | 'season'; focus?: { x: number; y: number } }>;
}

export type SelectedEntity =
  | { kind: 'hub'; id: string }
  | { kind: 'firm'; id: FirmId }
  | { kind: 'contract'; id: string }
  | { kind: 'spot'; id: SpotId };

export type DrawerTab = 'boardroom' | 'inspector';
