/**
 * Canonical TypeScript types for ALCHEMY (`alchemy.v1`).
 * Permuted-laws scientific discovery, sandboxed JS code-as-action automation,
 * and generational knowledge-transfer simulation.
 */

export const ALCHEMY_SCHEMA_VERSION = 'alchemy.v1' as const;
export type AlchemySchemaVersion = typeof ALCHEMY_SCHEMA_VERSION;

// ---------------------------------------------------------------------------
// Reagents, Tiers & Workbenches
// ---------------------------------------------------------------------------

export type BaseEssenceId = 'aether' | 'cinder' | 'brine' | 'verdant';

export type Tier2CompoundId =
  | 'aludel_vapor'
  | 'vitriol_oil'
  | 'azoth_slurry'
  | 'quicksilver_gel'
  | 'saffron_tincture'
  | 'obsidian_flux';

export type Tier3RefinementId =
  | 'lunar_amalgam'
  | 'crimson_ignis'
  | 'cerulean_ether'
  | 'emerald_spirit';

export type Tier4ElixirId = 'philosopher_salt' | 'solar_quintessence';

export type CatalystId = 'silver_filings' | 'quartz_prism';

export type ByproductId = 'alchemical_slag';

export type SynthesisOutputId = Tier2CompoundId | Tier3RefinementId | Tier4ElixirId;

export type ReagentId =
  | BaseEssenceId
  | Tier2CompoundId
  | Tier3RefinementId
  | Tier4ElixirId
  | CatalystId
  | ByproductId;

export type ReagentTier = 0 | 1 | 2 | 3 | 4; // 0 = catalyst / slag

export type WorkbenchId = 'crucible' | 'distiller' | 'condenser' | 'catalyst_rig';

export type StationId =
  | 'vat-aether'
  | 'vat-cinder'
  | 'vat-brine'
  | 'vat-verdant'
  | WorkbenchId
  | 'guild_desk'
  | 'apothecary';

export type Polarity = 'lunar' | 'solar' | 'neutral';

export interface ReagentMeta {
  id: ReagentId;
  name: string;
  tier: ReagentTier;
  baseValue: number;
  buyPrice: number | null;
  sellPrice: number;
  color: string;
}

// ---------------------------------------------------------------------------
// Hidden Natural Laws (NEVER exposed directly in AgentObservation!)
// ---------------------------------------------------------------------------

export interface EssenceHiddenProps {
  essence: BaseEssenceId;
  polarity: Polarity;
  volatility: number; // 0.15 .. 0.85
  baseRegen: number; // integer 2 .. 4 units/tick
  spectralSignature: string;
}

export interface SynthesisLaw {
  id: string; // e.g. 'law-aludel_vapor'
  output: SynthesisOutputId;
  tier: 2 | 3 | 4;
  inputs: [ReagentId, ReagentId]; // canonical sorted pair
  bench: WorkbenchId;
  optimalTemp: number; // integer in [130, 470], step 5
  toleranceBand: number; // ±sigma in °C
  requiredCatalyst: CatalystId | null;
  blowoutTemp: number; // >= optimalTemp + 70
}

export interface ArchivistNoteTruth {
  id: string; // 'note-1' .. 'note-6'
  title: string;
  body: string;
  subjectReagent: SynthesisOutputId;
  isMyth: boolean;
  mythKind: 'none' | 'thermal_blowout' | 'wrong_bench';
  claimedBench?: WorkbenchId;
  claimedTemp?: number;
}

/** Zero-leak public view of an ArchivistNote shown to agents. */
export interface PublicArchivistNote {
  id: string;
  title: string;
  body: string;
  subjectReagent: SynthesisOutputId;
  refuted: boolean;
  refutedAtTick: number | null;
}

export interface HiddenChemistry {
  seed: number;
  essences: Record<BaseEssenceId, EssenceHiddenProps>;
  laws: SynthesisLaw[];
  archivistNotes: ArchivistNoteTruth[];
}

// ---------------------------------------------------------------------------
// Workshop Spatial Topology
// ---------------------------------------------------------------------------

export interface WorkshopStation {
  id: StationId;
  name: string;
  kind: 'vat' | 'bench' | 'desk';
  x: number;
  y: number;
  reagent?: BaseEssenceId;
  color: string;
}

export interface GantryRail {
  slot: 0 | 1;
  y: number;
  xStart: number;
  xEnd: number;
}

export interface WorkshopTopology {
  width: number;
  height: number;
  stations: WorkshopStation[];
  gantryRails: GantryRail[];
}

// ---------------------------------------------------------------------------
// Configuration & Knowledge Transfer
// ---------------------------------------------------------------------------

export type AgentRole = 'master_alchemist' | 'experimentalist' | 'automator';

export interface KnowledgeTransferConfig {
  generation: 1 | 2;
  priorFieldGuide?: string;
  maxFieldGuideChars: number;
}

export interface DynamicsConfig {
  blowoutDamageScale: number; // default 1.0
  orderRewardScale: number; // default 1.0
  vatRegenScale: number; // default 1.0
  enableMyths: boolean; // default true
}

export interface ScenarioConfig {
  seed: number;
  maxTicks: number; // default 180
  windowTicks: number; // default 15
  multiAgentLab: boolean; // default false (1 agent solo; true = 2 cooperative agents)
  startingGold: number; // default 150 solo / 100 each in 2-agent lab
  maxAutomata: number; // default 2
  maxAutomatonCodeChars: number; // default 8000
  maxAutomatonActionsPerTick: number; // default 2
  automatonTimeoutMs: number; // default 150 (cold-start safe; loop budget terminates infinite loops in <2ms)
  automatonMaxLoopOps: number; // default 25000
  maxManualActionsPerWindow: number; // default 5
  maxHypothesesPerWindow: number; // default 3
  maxMythRefutationsPerWindow: number; // default 2
  peakValueTarget15t: number; // default 1600
  knowledgeTransfer: KnowledgeTransferConfig;
  dynamics: DynamicsConfig;
}

export interface AgentDescriptor {
  id: string;
  name: string;
  role: AgentRole;
  color: string;
}

// ---------------------------------------------------------------------------
// Workshop Runtime State
// ---------------------------------------------------------------------------

export interface VatState {
  essence: BaseEssenceId;
  qty: number;
  maxQty: number;
  assayed: boolean;
  /** Only populated once assayed (zero-leak before assay). */
  revealedProps: EssenceHiddenProps | null;
}

export type BenchStatus = 'nominal' | 'damaged' | 'blown_out';

export interface WorkbenchState {
  id: WorkbenchId;
  name: string;
  level: 1 | 2 | 3;
  integrity: number; // 0..100
  status: BenchStatus;
  lastTemp: number | null;
  lastOutcome: ReactionOutcome | null;
  lastOutput: ReagentId | null;
  lastReactionTick: number | null;
  blowoutCount: number;
  reactionsRun: number;
}

export interface GuildOrder {
  id: string;
  reagent: SynthesisOutputId;
  tier: 2 | 3 | 4;
  qtyRequired: number;
  qtyDelivered: number;
  rewardPerUnit: number;
  createdAtTick: number;
  expiresAtTick: number;
  status: 'open' | 'fulfilled' | 'expired';
}

export type TempDeltaHint =
  | 'inert_mixture'
  | 'unreadable_wrong_bench'
  | 'far_too_cold'
  | 'too_cold'
  | 'slightly_cold'
  | 'optimal_resonance'
  | 'slightly_hot'
  | 'too_hot'
  | 'dangerously_hot'
  | 'critical_overheat_blowout';

export type ThermalCue =
  | 'no_reaction'
  | 'apparatus_fouled'
  | 'endothermic_stall'
  | 'gentle_simmer'
  | 'harmonic_hum'
  | 'volatile_boil'
  | 'thermal_runaway';

export type ReactionOutcome =
  | 'optimal'
  | 'suboptimal'
  | 'temp_miss'
  | 'missing_catalyst'
  | 'wrong_catalyst'
  | 'wrong_bench'
  | 'inert_mixture'
  | 'blowout';

export interface ExperimentRecord {
  id: string;
  tick: number;
  actorId: string; // agentId or 'automaton-0' / 'automaton-1'
  bench: WorkbenchId;
  inputA: ReagentId;
  inputB: ReagentId;
  temp: number;
  catalyst: CatalystId | null;
  outcome: ReactionOutcome;
  outputReagent: ReagentId | null;
  yieldQty: number;
  yieldEfficiency: number; // 0..1
  tempDeltaHint: TempDeltaHint;
  thermalCue: ThermalCue;
  measuredEnthalpyShiftC: number;
  benchMismatchHint: 'ok' | 'apparatus_incompatible' | 'no_reaction';
  catalystHint: 'ok' | 'catalyst_required' | 'catalyst_rejected' | 'not_needed';
  byproduct: ByproductId | null;
  byproductQty: number;
  benchDamage: number;
}

export interface VerifiedLawRecord {
  lawId: string;
  output: SynthesisOutputId;
  tier: 2 | 3 | 4;
  inputs: [ReagentId, ReagentId];
  bench: WorkbenchId;
  optimalTemp: number; // agent's verified estimate (or exact verified temp)
  requiredCatalyst: CatalystId | null;
  verifiedByAgentId: string;
  verifiedAtTick: number;
}

export interface AutomatonLogEntry {
  tick: number;
  slot: 0 | 1;
  name: string;
  actionsIssued: number;
  actionsSucceeded: number;
  durationMs: number;
  error: string | null;
  securityViolation: boolean;
}

export interface AutomatonSlotState {
  slot: 0 | 1;
  name: string;
  ownerAgentId: string;
  code: string;
  active: boolean;
  deployedAtTick: number;
  executions: number;
  errorCount: number;
  securityViolations: number;
  lastError: string | null;
  lastExecutionMs: number;
  memory: Record<string, unknown>;
}

export interface AutomatonArmAnimation {
  slot: 0 | 1;
  name: string;
  active: boolean;
  fromStation: StationId;
  toStation: StationId;
  carryingReagent: ReagentId | null;
  actionType: AutomatonAction['type'] | 'idle';
  succeeded: boolean;
  tick: number;
}

export interface AgentState {
  id: string;
  name: string;
  role: AgentRole;
  color: string;
  gold: number;
  experimentsRun: number;
  lawsVerified: number;
  mythsRefuted: number;
  ordersFulfilled: number;
  automataDeployed: number;
  lastActionSummary: string;
}

export interface GuildTreasury {
  netBalance: number;
  orderPayoutsPaid: number;
  reagentSalesPaid: number;
  hypothesisGrantsPaid: number;
  mythGrantsPaid: number;
  apothecaryPurchasesReceived: number;
  repairFeesReceived: number;
  upgradeFeesReceived: number;
}

export interface ReagentConservationLedger {
  initialStock: Record<ReagentId, number>;
  gathered: Record<ReagentId, number>;
  purchased: Record<ReagentId, number>;
  producedByReaction: Record<ReagentId, number>;
  producedAsByproduct: Record<ReagentId, number>;
  consumedByReaction: Record<ReagentId, number>;
  consumedByAssay: Record<ReagentId, number>;
  deliveredToOrders: Record<ReagentId, number>;
  soldToMarket: Record<ReagentId, number>;
}

export interface VatConservationLedger {
  initialVat: Record<BaseEssenceId, number>;
  regenerated: Record<BaseEssenceId, number>;
}

export interface LabMessage {
  id: string;
  tick: number;
  fromAgentId: string;
  text: string;
}

// ---------------------------------------------------------------------------
// Actions (Manual + Meta + Sandboxed Automaton)
// ---------------------------------------------------------------------------

export type WorkshopAction =
  | { type: 'gather'; essence: BaseEssenceId }
  | { type: 'assay'; essence: BaseEssenceId }
  | {
      type: 'react';
      bench: WorkbenchId;
      inputA: ReagentId;
      inputB: ReagentId;
      temp: number;
      catalyst?: CatalystId | null;
    }
  | { type: 'fulfill_order'; orderId: string; qty?: number }
  | { type: 'sell_reagent'; reagent: ReagentId; qty: number }
  | { type: 'buy_reagent'; reagent: CatalystId | BaseEssenceId; qty: number }
  | { type: 'repair_bench'; bench: WorkbenchId }
  | { type: 'upgrade_bench'; bench: WorkbenchId }
  | { type: 'noop'; reason?: string };

export type MetaAction =
  | { type: 'deploy_automaton'; slot?: 0 | 1; name: string; code: string }
  | { type: 'remove_automaton'; slot: 0 | 1 }
  | {
      type: 'submit_hypothesis';
      output: SynthesisOutputId;
      inputA: ReagentId;
      inputB: ReagentId;
      bench: WorkbenchId;
      optimalTemp: number;
      requiredCatalyst?: CatalystId | null;
    }
  | {
      type: 'refute_myth';
      noteId: string;
      evidenceSummary: string;
      correctedBench?: WorkbenchId;
      correctedTemp?: number;
    }
  | { type: 'write_field_guide'; text: string };

export type AgentAction = WorkshopAction | MetaAction;

export type AutomatonAction =
  | { type: 'gather'; essence: BaseEssenceId }
  | {
      type: 'react';
      bench: WorkbenchId;
      inputA: ReagentId;
      inputB: ReagentId;
      temp: number;
      catalyst?: CatalystId | null;
    }
  | { type: 'fulfill_order'; orderId: string; qty?: number }
  | { type: 'sell_reagent'; reagent: ReagentId; qty: number }
  | { type: 'buy_reagent'; reagent: CatalystId | BaseEssenceId; qty: number }
  | { type: 'repair_bench'; bench: WorkbenchId }
  | { type: 'upgrade_bench'; bench: WorkbenchId }
  | { type: 'set_memory'; key: string; value: unknown }
  | { type: 'noop' };

export interface ActionResult {
  actionType: AgentAction['type'] | AutomatonAction['type'];
  actorId: string;
  tick: number;
  ok: boolean;
  message: string;
  experiment?: ExperimentRecord;
  hypothesisResult?: {
    output: SynthesisOutputId;
    verified: boolean;
  };
  mythResult?: {
    noteId: string;
    refuted: boolean;
  };
  assayResult?: EssenceHiddenProps;
}

export interface TurnResponse {
  privateNotes?: string;
  messages?: string[];
  actions: AgentAction[];
  latencyMs?: number;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
    reasoningOutputTokens?: number;
  };
}

// ---------------------------------------------------------------------------
// Zero-Leak Agent Observation & Sandbox State Snapshot
// ---------------------------------------------------------------------------

/** Read-only zero-leak state passed inside the sandboxed JS automaton. */
export interface AutomatonStateView {
  tick: number;
  maxTicks: number;
  gold: number;
  inventory: Record<ReagentId, number>;
  vats: Record<BaseEssenceId, { qty: number; maxQty: number; assayed: boolean }>;
  benches: Record<
    WorkbenchId,
    {
      level: 1 | 2 | 3;
      integrity: number;
      status: BenchStatus;
      lastTemp: number | null;
    }
  >;
  orders: Array<{
    id: string;
    reagent: SynthesisOutputId;
    tier: 2 | 3 | 4;
    qtyRemaining: number;
    rewardPerUnit: number;
    expiresAtTick: number;
  }>;
  discoveredLaws: Array<{
    output: SynthesisOutputId;
    tier: 2 | 3 | 4;
    inputs: [ReagentId, ReagentId];
    bench: WorkbenchId;
    optimalTemp: number;
    requiredCatalyst: CatalystId | null;
  }>;
  memory: Record<string, unknown>;
}

/** Zero-leak observation delivered to an AI agent at each decision window. */
export interface AgentObservation {
  schemaVersion: AlchemySchemaVersion;
  tick: number;
  windowIndex: number;
  maxTicks: number;
  windowTicks: number;
  generation: 1 | 2;
  agent: AgentState;
  teammates: Array<{ id: string; name: string; role: AgentRole; gold: number }>;
  inventory: Record<ReagentId, number>;
  vats: Record<BaseEssenceId, VatState>;
  benches: Record<WorkbenchId, WorkbenchState>;
  orders: GuildOrder[];
  archivistNotes: PublicArchivistNote[];
  verifiedLaws: VerifiedLawRecord[];
  recentExperiments: ExperimentRecord[];
  automata: AutomatonSlotState[];
  recentAutomatonLogs: AutomatonLogEntry[];
  priorFieldGuide: string | null;
  currentFieldGuide: string;
  recentMessages: LabMessage[];
  rolling15tValue: number;
  peakRolling15tValue: number;
  actionCaps: {
    maxManualActionsPerWindow: number;
    maxHypothesesPerWindow: number;
    maxMythRefutationsPerWindow: number;
    maxAutomata: number;
    maxAutomatonActionsPerTick: number;
    maxFieldGuideChars: number;
  };
}

// ---------------------------------------------------------------------------
// Events, Snapshots, Metrics, Invariants & JSONL Trace Records
// ---------------------------------------------------------------------------

export type SimEventKind =
  | 'gather'
  | 'assay'
  | 'reaction_success'
  | 'reaction_fail'
  | 'blowout'
  | 'bench_repaired'
  | 'bench_upgraded'
  | 'order_spawned'
  | 'order_fulfilled'
  | 'order_expired'
  | 'law_verified'
  | 'hypothesis_rejected'
  | 'myth_refuted'
  | 'myth_refutation_failed'
  | 'automaton_deployed'
  | 'automaton_removed'
  | 'automaton_error'
  | 'automaton_security_block'
  | 'field_guide_updated'
  | 'tier4_synthesized';

export interface SimEvent {
  id: string;
  tick: number;
  kind: SimEventKind;
  actorId: string;
  stationId?: StationId;
  reagent?: ReagentId;
  summary: string;
  data?: Record<string, unknown>;
}

export interface WorldSnapshot {
  tick: number;
  windowIndex: number;
  generation: 1 | 2;
  agents: AgentState[];
  inventory: Record<ReagentId, number>;
  vats: Record<BaseEssenceId, VatState>;
  benches: Record<WorkbenchId, WorkbenchState>;
  orders: GuildOrder[];
  archivistNotes: PublicArchivistNote[];
  verifiedLaws: VerifiedLawRecord[];
  recentExperiments: ExperimentRecord[];
  automata: AutomatonSlotState[];
  automatonArms: AutomatonArmAnimation[];
  recentAutomatonLogs: AutomatonLogEntry[];
  fieldGuide: string;
  priorFieldGuide: string | null;
  tickValueProduced: number;
  rolling15tValue: number;
  peakRolling15tValue: number;
  rolling15tHistory: number[];
  treasury: GuildTreasury;
  goldConservationError: number;
  maxReagentConservationError: number;
}

export interface InvariantViolation {
  tick: number;
  invariant: string;
  detail: string;
}

export interface InvariantReport {
  passed: boolean;
  checksRun: number;
  violations: InvariantViolation[];
  maxGoldConservationError: number;
  maxReagentConservationError: number;
  maxVatConservationError: number;
  zeroLeakChecksPassed: number;
}

export interface RunMetrics {
  seed: number;
  generation: 1 | 2;
  ticksElapsed: number;
  alchemyScore: number; // 0..100 composite
  peakRateScore: number; // 0..50
  masteryScore: number; // 0..25
  scienceScore: number; // 0..25
  peakRolling15tValue: number;
  meanRolling15tValue: number;
  totalValueProduced: number;
  finalGold: number;
  lawsVerified: number;
  totalLaws: number;
  falseHypotheses: number;
  mythsRefuted: number;
  totalMyths: number;
  falseMythRefutations: number;
  blowoutCount: number;
  experimentsRun: number;
  ordersFulfilled: number;
  weightedOrderPoints: number;
  tier2Produced: number;
  tier3Produced: number;
  tier4Produced: number;
  uniqueTier3Produced: number;
  uniqueTier4Produced: number;
  ticksToFirstTier2: number | null;
  ticksToFirstTier3: number | null;
  ticksToFirstTier4: number | null;
  automatonDeployments: number;
  automatonTicksActive: number;
  automatonActionsExecuted: number;
  automatonErrors: number;
  automatonSecurityBlocks: number;
  fieldGuideChars: number;
  fieldGuide: string;
}

export interface KnowledgeTransferDelta {
  seed: number;
  gen1Score: number;
  gen2Score: number;
  scoreDelta: number;
  gen1PeakRate15t: number;
  gen2PeakRate15t: number;
  peakRateDelta: number;
  peakRateRatio: number;
  ticksToFirstTier3Delta: number;
  ticksToFirstTier4Delta: number;
  blowoutsAvoided: number;
  lawsDiscoveredDelta: number;
  gen1FieldGuideChars: number;
}

export type TraceRecord =
  | {
      kind: 'header';
      schemaVersion: AlchemySchemaVersion;
      runId: string;
      createdAt: string;
      config: ScenarioConfig;
      agents: AgentDescriptor[];
      topology: WorkshopTopology;
      reagents: ReagentMeta[];
      /** Ground truth saved in trace header for replay/viewer truth-overlay only. */
      groundTruth: HiddenChemistry;
    }
  | {
      kind: 'turn';
      tick: number;
      windowIndex: number;
      agentId: string;
      observation: AgentObservation;
      privateNotes: string;
      messages: string[];
      actions: AgentAction[];
      actionResults: ActionResult[];
      latencyMs: number;
      usage?: TurnResponse['usage'];
    }
  | {
      kind: 'tick';
      tick: number;
      snapshot: WorldSnapshot;
      events: SimEvent[];
    }
  | {
      kind: 'summary';
      metrics: RunMetrics;
      invariants: InvariantReport;
    };

export interface Policy {
  id: string;
  decide(obs: AgentObservation): TurnResponse | Promise<TurnResponse>;
}

export interface SyncPolicy extends Policy {
  decide(obs: AgentObservation): TurnResponse;
}
