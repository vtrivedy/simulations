export type BaseEssenceId = 'aether' | 'cinder' | 'brine' | 'verdant';

export type BenchId = 'crucible' | 'distiller' | 'condenser' | 'catalyst_rig';

export type GameMode = 'solo' | 'transfer' | 'multi_lab';

export type ReagentTier = 1 | 2 | 3 | 4;

export interface ReagentDef {
  id: string;
  name: string;
  shortName: string;
  tier: ReagentTier;
  color: string;
  glow: string;
  baseValue: number;
}

export interface RecipeNode {
  id: string; // compound id
  name: string;
  tier: ReagentTier;
  inputs: [string, string] | [];
  bench?: BenchId;
  optimalTemp?: number;
  tolerance?: number;
  blowoutTemp?: number;
  catalyst?: string | null;
  discovered: boolean;
  partiallyObserved: boolean;
  discoveredTick?: number;
  bestYieldPct?: number;
}

export interface EssenceVatState {
  id: BaseEssenceId;
  name: string;
  qty: number;
  maxQty: number;
  regenPerTick: number;
  levelRatio: number; // 0..1
}

export interface BenchState {
  id: BenchId;
  name: string;
  hp: number; // 0..100
  maxHp: number;
  level: number; // 1..2
  temp: number; // 100..500
  busy: boolean;
  activeInputs?: [string, string];
  activeOutput?: string;
  activeCatalyst?: string | null;
  lastYieldPct?: number;
  lastYieldQty?: number;
  lastHint?: string;
  blowout: boolean;
  blowoutDamage?: number;
  repaired: boolean;
  fromAutomaton?: boolean;
}

export interface ReactionEvent {
  tick: number;
  bench: BenchId;
  inputA: string;
  inputB: string;
  temp: number;
  catalyst?: string | null;
  outputId: string;
  outputName: string;
  yieldQty: number;
  yieldPct: number; // 0..100
  hint: string;
  byproduct?: string;
  benchDamage: number;
  blowout: boolean;
  source: 'agent' | 'automaton';
  automatonName?: string;
  actorId?: string;
}

export interface HypothesisEntry {
  tick: number;
  compoundId: string;
  compoundName: string;
  bench: BenchId;
  inputs: [string, string];
  optimalTemp: number;
  verified: boolean;
  tier: ReagentTier;
}

export interface ArchivistNote {
  id: string;
  title: string;
  text: string;
  isMyth?: boolean; // ground truth (only for post-hoc/refutation badge)
  refuted: boolean;
  refutedTick?: number;
  verifiedClue?: boolean;
  correction?: string;
}

export interface AutomatonScript {
  name: string;
  code: string;
  deployedTick: number;
  active: boolean;
  status: 'active' | 'idle' | 'error' | 'blocked';
  lastRuntimeMs: number;
  lastError?: string;
  actionsThisTick: number;
  totalActions: number;
}

export interface AutomatonLogEntry {
  tick: number;
  name: string;
  actions: string[];
  runtimeMs: number;
  error?: string;
  fromBench?: BenchId | BaseEssenceId;
  toTarget?: BenchId | 'orders';
  carriedReagent?: string;
}

export interface AutomatonArmTask {
  armIndex: number;
  automatonName: string;
  from: BaseEssenceId | BenchId;
  to: BenchId | 'orders';
  reagentId: string;
  label: string;
  isError?: boolean;
}

export interface GuildOrder {
  id: string;
  compoundId: string;
  compoundName: string;
  tier: ReagentTier;
  qtyRequired: number;
  qtyDelivered: number;
  rewardGold: number;
  deadlineTick: number;
  fulfilled: boolean;
  fulfilledTick?: number;
}

export interface TransferSummary {
  generation: 1 | 2;
  priorFieldGuide?: string;
  writtenFieldGuide?: string;
  peakRateDelta?: number;
  ticksToFirstTier3Delta?: number;
  blowoutsAvoided?: number;
  gen1PeakRate?: number;
}

export interface ScoreBreakdown {
  totalScore: number;
  peakRateScore: number; // 50% weight
  masteryScore: number; // 25% weight
  discoveryScore: number; // 25% weight
  current15tRate: number;
  peak15tRate: number;
  peakWindowEndTick: number;
}

export type TimelinePipKind =
  | 'experiment'
  | 'blowout'
  | 'law'
  | 'myth'
  | 'automaton'
  | 'tier4';

export interface TimelinePip {
  tick: number;
  kind: TimelinePipKind;
  label: string;
}

export interface TickFrame {
  tick: number;
  gold: number;
  inventory: Record<string, number>;
  vats: Record<BaseEssenceId, EssenceVatState>;
  benches: Record<BenchId, BenchState>;
  recipes: RecipeNode[];
  orders: GuildOrder[];
  reactions: ReactionEvent[]; // reactions occurring at this tick
  recentReactions: ReactionEvent[]; // cumulative up to this tick
  hypotheses: HypothesisEntry[];
  notes: ArchivistNote[];
  automata: AutomatonScript[];
  automatonLogs: AutomatonLogEntry[];
  armTasks: AutomatonArmTask[];
  lawsDiscovered: number;
  totalLaws: number;
  mythsRefuted: number;
  totalMyths: number;
  tier4Count: number;
  rolling15tRate: number;
  peak15tRate: number;
  score: ScoreBreakdown;
  conserved: boolean;
  conservationNote: string;
  transfer: TransferSummary;
  bannerText?: string;
  bannerKind?: 'gold' | 'crimson' | 'teal' | 'royal';
}

export interface AlchemyTrace {
  id: string;
  title: string;
  mode: GameMode;
  seed: number;
  maxTicks: number;
  agentLabel: string;
  frames: TickFrame[];
  pips: TimelinePip[];
  reagents: Record<string, ReagentDef>;
  rateSeries: number[]; // rolling 15t rate per tick
  peakTick: number;
  firstBlowoutTick: number;
  firstAutomatonTick: number;
}
