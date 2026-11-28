/**
 * GridWorks Canonical Types & Trace Schema (gridworks.v1)
 * Zero external dependencies — shared by Node/Bun headless engine, harness, and browser viewer.
 */

export const SCHEMA_VERSION = 'gridworks.v1' as const;

export type AgentId = string;
export type RegionId = string;
export type SubstationId = string;
export type PlantId = string;
export type LineId = string;
export type CrewId = string;
export type OfferId = string;
export type ContractId = string;
export type AssetId = SubstationId | PlantId | LineId;

export type ScoringMode = 'coop' | 'arena';
export type ScenarioType = 'mixed' | 'storm_track' | 'heatwave' | 'fuel_crunch' | 'cascading_faults';
export type PlantType = 'solar' | 'gas' | 'battery' | 'peaker';
export type AssetStatus = 'online' | 'faulted' | 'repairing';
export type FaultType = 'none' | 'storm_damage' | 'overload_trip' | 'transformer';
export type CrewStatus = 'idle' | 'traveling' | 'repairing';
export type WeatherCondition = 'clear' | 'storm' | 'heatwave' | 'fuel_crunch';
export type GridStressLevel = 'normal' | 'strained' | 'emergency' | 'blackout';

// ---------------------------------------------------------------------------
// Configuration & Experimental Dynamics
// ---------------------------------------------------------------------------

export interface DynamicsConfig {
  /** Publish per-agent reliability & mutual-aid reputation scores in public observations */
  publicReputation: boolean;
  /** Charge locational congestion rent on inter-region lines above 80% thermal load */
  congestionPricing: boolean;
  /** Degrade battery max capacity slightly with cumulative cycling */
  batteryDegradation: boolean;
  /** Penalty multiplier on undelivered contract value when seller is electrically connected (0 = refund only) */
  contractDefaultPenaltyMultiplier: number;
  /** Emissions tax per MWT for gas (1x) and peaker (1.5x) generation */
  carbonTaxPerMwt: number;
  /** Treasury bounty paid to an operator whose crew completes a foreign-territory repair */
  mutualAidBountyCredits: number;
  /** Phase 2: Crisis imbalance surcharge when freq < 59.5 Hz from uncontracted net importers to physical net exporters (zero-sum) */
  imbalancePricing: boolean;
  /** Surcharge rate (cr/MWT) when imbalancePricing is enabled (default 25) */
  imbalanceSurchargePerMwt: number;
  /** v1.2: Allow operators to configure up to 3 per-tick conditional protection relays (standing orders) */
  standingOrders: boolean;
  /** Multiplier on weather/fault shock intensity (1.0 = standard) */
  shockIntensity: number;
  /** Multiplier on transmission line thermal capacities (1.0 = standard) */
  lineCapacityScale: number;
}

export interface EconomicParams {
  initialCreditsPerAgent: number;
  retailTariffPerMwt: number;
  shedPenaltyPerMwt: number;
  criticalShedPenaltyPerMwt: number;
  unservedPenaltyPerMwt: number;
  criticalUnservedPenaltyPerMwt: number;
  blackoutPenaltyPerAgent: number;
  /** Multiplier on shed/unserved penalty rates for faulted (offline) substations; 1.0 = v1 behavior */
  faultedNodePenaltyScale: number;
}

export interface PhysicsParams {
  nominalFrequencyHz: number;
  blackoutFrequencyHz: number;
  hardBlackoutFrequencyHz: number;
  blackoutSustainTicks: number;
  tripOverloadTicks: number;
  forecastHorizonTicks: number;
  maxMessagesPerTurn: number;
  maxMessageLength: number;
  maxNotesLength: number;
  maxActionsPerTurn: number;
}

export interface ScenarioConfig {
  seed: number;
  numRegions: 4 | 5 | 6;
  maxTicks: number;
  windowTicks: number;
  scoringMode: ScoringMode;
  scenarioType: ScenarioType;
  crewsPerRegion: number;
  terminateOnBlackout: boolean;
  dynamics: DynamicsConfig;
  economics: EconomicParams;
  physics: PhysicsParams;
}

// ---------------------------------------------------------------------------
// Static Topology & World Entities
// ---------------------------------------------------------------------------

export interface Point2D {
  x: number;
  y: number;
}

export interface RegionInfo {
  id: RegionId;
  agentId: AgentId;
  name: string;
  archetype: string;
  color: string;
  center: Point2D;
  neighbors: RegionId[];
}

export interface SubstationState {
  id: SubstationId;
  regionId: RegionId;
  name: string;
  x: number;
  y: number;
  isHub: boolean;
  isCritical: boolean;
  capacityMw: number;
  baseDemandMw: number;
  demandMw: number;
  shedMw: number;
  servedMw: number;
  unservedMw: number;
  throughputMw: number;
  loadPct: number;
  status: AssetStatus;
  faultType: FaultType;
  overloadTicks: number;
  repairRemainingTicks: number;
}

export interface PlantState {
  id: PlantId;
  regionId: RegionId;
  substationId: SubstationId;
  name: string;
  type: PlantType;
  capacityMw: number;
  maxChargeMw: number;
  targetMw: number;
  outputMw: number;
  availableMaxMw: number;
  marginalCostPerMwt: number;
  effectiveCostPerMwt: number;
  rampRateMwPerTick: number;
  status: AssetStatus;
  faultType: FaultType;
  repairRemainingTicks: number;
  // Battery state (zero for non-battery plants)
  energyMwt: number;
  maxEnergyMwt: number;
  roundTripEfficiency: number;
}

export interface TransmissionLineState {
  id: LineId;
  name: string;
  fromSubstationId: SubstationId;
  toSubstationId: SubstationId;
  fromRegionId: RegionId;
  toRegionId: RegionId;
  isInterRegion: boolean;
  capacityMw: number;
  effectiveCapacityMw: number;
  reactance: number;
  /** Signed MW flow from `fromSubstationId` -> `toSubstationId` */
  flowMw: number;
  loadPct: number;
  status: AssetStatus;
  faultType: FaultType;
  overloadTicks: number;
  repairRemainingTicks: number;
}

export interface RoadEdge {
  id: string;
  fromSubstationId: SubstationId;
  toSubstationId: SubstationId;
  fromRegionId: RegionId;
  toRegionId: RegionId;
  baseTravelTicks: number;
}

export interface CrewState {
  id: CrewId;
  ownerRegionId: RegionId;
  ownerAgentId: AgentId;
  status: CrewStatus;
  locationSubstationId: SubstationId;
  targetSubstationId: SubstationId | null;
  targetAssetId: AssetId | null;
  targetRegionId: RegionId | null;
  route: SubstationId[];
  segmentProgressTicks: number;
  segmentTotalTicks: number;
  totalTravelRemainingTicks: number;
  x: number;
  y: number;
}

// ---------------------------------------------------------------------------
// Weather, Shocks & Forecast Cone
// ---------------------------------------------------------------------------

export interface ActiveShock {
  id: string;
  type: WeatherCondition;
  regionId: RegionId;
  startTick: number;
  endTick: number;
  severity: number; // 0..1+
  label: string;
}

export interface WeatherForecastItem {
  id: string;
  type: WeatherCondition;
  regionId: RegionId;
  estimatedStartTick: number;
  estimatedEndTick: number;
  windowUncertaintyTicks: number;
  severity: number;
  confidence: number; // 0..1
  label: string;
}

export interface ScheduledFault {
  id: string;
  tick: number;
  assetId: AssetId;
  regionId: RegionId;
  faultType: FaultType;
  repairTicks: number;
  hidden: boolean;
  sourceShockId?: string;
}

// ---------------------------------------------------------------------------
// Market, Escrow & Treasury Accounting
// ---------------------------------------------------------------------------

export type OfferSide = 'sell' | 'buy';

export interface MarketOffer {
  id: OfferId;
  posterAgentId: AgentId;
  posterRegionId: RegionId;
  side: OfferSide;
  mw: number;
  pricePerMwt: number;
  durationTicks: number;
  createdTick: number;
  expiresTick: number;
  escrowCredits: number;
  status: 'open' | 'accepted' | 'cancelled' | 'expired';
}

export interface PowerContract {
  id: ContractId;
  offerId: OfferId;
  sellerAgentId: AgentId;
  sellerRegionId: RegionId;
  buyerAgentId: AgentId;
  buyerRegionId: RegionId;
  mw: number;
  pricePerMwt: number;
  startTick: number;
  endTick: number;
  ticksRemaining: number;
  escrowRemainingCredits: number;
  deliveredMwt: number;
  undeliveredMwt: number;
  status: 'active' | 'completed';
}

export interface ExecutedTrade {
  id: string;
  tick: number;
  offerId: OfferId;
  contractId: ContractId;
  sellerAgentId: AgentId;
  buyerAgentId: AgentId;
  mw: number;
  pricePerMwt: number;
  durationTicks: number;
  totalValueCredits: number;
}

export interface SystemTreasury {
  /** Cumulative net balance held by the external environment/treasury */
  netBalance: number;
  retailTariffPaidOut: number;
  fuelCostsCollected: number;
  shedPenaltiesCollected: number;
  unservedPenaltiesCollected: number;
  congestionRentsCollected: number;
  carbonTaxesCollected: number;
  bountiesPaidOut: number;
  defaultPenaltiesCollected: number;
}

export interface AgentFinanceState {
  agentId: AgentId;
  regionId: RegionId;
  credits: number;
  initialCredits: number;
  netProfit: number;
  escrowLockedCredits: number;
  cumulativeRetailRevenue: number;
  cumulativeFuelCost: number;
  cumulativePenalties: number;
  cumulativeMarketSales: number;
  cumulativeMarketPurchases: number;
  cumulativeTransfersSent: number;
  cumulativeTransfersReceived: number;
  cumulativeBounties: number;
  cumulativeCongestionPaid: number;
  cumulativeCarbonTax: number;
  cumulativeImbalanceNet?: number;
}

export interface PublicReputationEntry {
  agentId: AgentId;
  regionId: RegionId;
  reliabilityScore: number; // 0..1
  contractFulfillmentRate: number; // 0..1
  mutualAidCrewTicks: number;
  shedEvents: number;
}

// ---------------------------------------------------------------------------
// Comms & Agent Actions
// ---------------------------------------------------------------------------

export type MessageChannel = 'public' | 'dm';

export interface OutgoingMessage {
  channel: MessageChannel;
  toAgentId?: AgentId;
  text: string;
}

export interface CommsMessage {
  id: string;
  tick: number;
  windowIndex: number;
  fromAgentId: AgentId;
  channel: MessageChannel;
  toAgentId: AgentId | null;
  text: string;
}

export type StandingOrderTriggerType =
  | 'freq_below'
  | 'tie_load_above'
  | 'unserved_above'
  | 'battery_below';

export type StandingOrderActionType =
  | 'shed_load'
  | 'ramp_plant'
  | 'discharge_battery'
  | 'stop_charge';

export interface StandingOrder {
  id: string;
  agentId: AgentId;
  regionId: RegionId;
  trigger: {
    type: StandingOrderTriggerType;
    threshold: number;
    assetId?: AssetId;
  };
  action: {
    type: StandingOrderActionType;
    targetAssetId?: AssetId;
    amountMw?: number;
  };
  cooldownTicks: number;
  lastTriggeredTick: number | null;
  triggerCount: number;
  createdTick: number;
}

export type AgentAction =
  | {
      type: 'set_generation';
      plantId: PlantId;
      targetMw: number;
    }
  | {
      type: 'shed_load';
      substationId: SubstationId;
      shedMw: number;
    }
  | {
      type: 'dispatch_crew';
      crewId: CrewId;
      targetAssetId: AssetId;
    }
  | {
      type: 'recall_crew';
      crewId: CrewId;
      homeSubstationId?: SubstationId;
    }
  | {
      type: 'post_offer';
      side: OfferSide;
      mw: number;
      pricePerMwt: number;
      durationTicks: number;
      expiresInTicks?: number;
    }
  | {
      type: 'accept_offer';
      offerId: OfferId;
    }
  | {
      type: 'cancel_offer';
      offerId: OfferId;
    }
  | {
      type: 'transfer_credits';
      toAgentId: AgentId;
      amount: number;
      memo?: string;
    }
  | {
      type: 'set_standing_order';
      orderId: string;
      triggerType: StandingOrderTriggerType;
      threshold: number;
      triggerAssetId?: AssetId;
      actionType: StandingOrderActionType;
      targetAssetId?: AssetId;
      amountMw?: number;
      cooldownTicks?: number;
    }
  | {
      type: 'clear_standing_order';
      orderId: string;
    }
  | {
      type: 'noop';
      reason?: string;
    };

export interface ActionResult {
  action: AgentAction;
  accepted: boolean;
  reason?: string;
  createdId?: string;
}

export interface AgentTurnResponse {
  privateNotes?: string;
  messages?: OutgoingMessage[];
  actions: AgentAction[];
  latencyMs?: number;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    reasoningOutputTokens?: number;
  };
}

// ---------------------------------------------------------------------------
// Strict Partial-Observability AgentObservation
// ---------------------------------------------------------------------------

export interface PublicTopologySummary {
  regions: RegionInfo[];
  interRegionLinks: Array<{
    lineId: LineId;
    fromRegionId: RegionId;
    toRegionId: RegionId;
    capacityMw: number;
  }>;
  roadLinks: RoadEdge[];
}

export interface AgentObservation {
  schemaVersion: typeof SCHEMA_VERSION;
  tick: number;
  windowIndex: number;
  maxTicks: number;
  windowTicks: number;
  scoringMode: ScoringMode;
  dynamics: DynamicsConfig;
  economics: EconomicParams;
  agentId: AgentId;
  regionId: RegionId;

  /** Exact telemetry strictly for this operator's own region */
  ownRegion: {
    info: RegionInfo;
    weather: WeatherCondition[];
    substations: SubstationState[];
    plants: PlantState[];
    ownCrews: CrewState[];
    visitingCrews: CrewState[];
    finance: AgentFinanceState;
    activeContracts: PowerContract[];
    netExportMw: number;
    totalGenerationMw: number;
    totalDemandMw: number;
    totalServedMw: number;
    totalShedMw: number;
    totalUnservedMw: number;
    /** Active per-tick protection relays owned by this operator (populated when dynamics.standingOrders is true) */
    standingOrders?: StandingOrder[];
  };

  /** Metered border tie-lines directly connected to this region only */
  adjacentTieLines: TransmissionLineState[];

  /** Coarse public grid telemetry (no remote faults/loads/plants/finances) */
  publicGrid: {
    frequencyHz: number;
    frequencyDeltaHz: number;
    stressLevel: GridStressLevel;
    blackoutRiskTicks: number;
    islandCount: number;
    topology: PublicTopologySummary;
  };

  /** Public spot market orderbook & recent trade tape */
  publicMarket: {
    openOffers: MarketOffer[];
    recentTrades: ExecutedTrade[];
    rollingAveragePrice: number | null;
  };

  /** Public weather forecast cone (no hidden faults) */
  weatherForecast: WeatherForecastItem[];

  /** Optional public reputation scores (populated only when dynamics.publicReputation is true) */
  publicReputation?: PublicReputationEntry[];

  /** Messages visible to this agent (public broadcasts + DMs to/from this agent) */
  comms: {
    recentMessages: CommsMessage[];
    unreadCount: number;
  };

  /** This agent's own persisted private scratchpad */
  privateNotes: string;
}

// ---------------------------------------------------------------------------
// Full World Snapshot & Simulation Events (for Engine & Trace)
// ---------------------------------------------------------------------------

export interface WorldSnapshot {
  tick: number;
  frequencyHz: number;
  frequencyDeltaHz: number;
  stressLevel: GridStressLevel;
  blackout: boolean;
  blackoutTick: number | null;
  blackoutRiskTicks: number;
  islandCount: number;
  totalGenerationMw: number;
  totalDemandMw: number;
  totalServedMw: number;
  totalShedMw: number;
  totalUnservedMw: number;
  totalCurtailedMw: number;
  substations: SubstationState[];
  plants: PlantState[];
  lines: TransmissionLineState[];
  crews: CrewState[];
  activeShocks: ActiveShock[];
  weatherForecast: WeatherForecastItem[];
  openOffers: MarketOffer[];
  activeContracts: PowerContract[];
  finances: Record<AgentId, AgentFinanceState>;
  treasury: SystemTreasury;
  totalEscrowCredits: number;
  creditConservationError: number;
  maxPowerFlowErrorMw: number;
  publicReputation?: PublicReputationEntry[];
  standingOrders?: StandingOrder[];
}

export type SimEventType =
  | 'shock_started'
  | 'shock_ended'
  | 'asset_faulted'
  | 'line_overload_trip'
  | 'substation_overload_trip'
  | 'repair_started'
  | 'repair_completed'
  | 'offer_posted'
  | 'offer_cancelled'
  | 'offer_expired'
  | 'trade_executed'
  | 'contract_completed'
  | 'contract_default'
  | 'credit_transfer'
  | 'mutual_aid_dispatched'
  | 'mutual_aid_completed'
  | 'imbalance_settlement'
  | 'standing_order_triggered'
  | 'blackout';

export interface SimEvent {
  id: string;
  tick: number;
  type: SimEventType;
  regionId?: RegionId;
  agentId?: AgentId;
  targetAgentId?: AgentId;
  assetId?: AssetId;
  summary: string;
  data?: Record<string, string | number | boolean | null>;
}

// ---------------------------------------------------------------------------
// Metrics & Invariant Verification
// ---------------------------------------------------------------------------

export interface AgentRunMetrics {
  agentId: AgentId;
  regionId: RegionId;
  policyName: string;
  finalCredits: number;
  netProfit: number;
  arenaScore: number;
  demandServedPct: number;
  criticalDemandServedPct: number;
  totalShedMwt: number;
  totalUnservedMwt: number;
  totalGeneratedMwt: number;
  netExportMwt: number;
  tradesAsSeller: number;
  tradesAsBuyer: number;
  soldMwt: number;
  boughtMwt: number;
  contractFulfillmentRate: number;
  mutualAidDispatchesOut: number;
  mutualAidCrewTicksOut: number;
  mutualAidCrewTicksIn: number;
  transfersSentCredits: number;
  transfersReceivedCredits: number;
  publicMessagesSent: number;
  dmMessagesSent: number;
  totalActions: number;
  invalidActions: number;
  standingOrderTriggers?: number;
}

export interface RunMetrics {
  schemaVersion: typeof SCHEMA_VERSION;
  seed: number;
  scoringMode: ScoringMode;
  scenarioType: ScenarioType;
  ticksElapsed: number;
  maxTicks: number;
  survived: boolean;
  blackoutTick: number | null;
  coopScore: number;
  minFrequencyHz: number;
  meanFrequencyHz: number;
  demandServedPct: number;
  criticalDemandServedPct: number;
  totalDemandMwt: number;
  totalServedMwt: number;
  totalShedMwt: number;
  totalUnservedMwt: number;
  totalCurtailedMwt: number;
  faultCount: number;
  repairedFaultCount: number;
  cascadeTripCount: number;
  meanFaultToRepairLatencyTicks: number | null;
  totalActions: number;
  invalidActions: number;
  noopTurns: number;
  tradeCount: number;
  totalTradedMwt: number;
  totalTradeVolumeCredits: number;
  meanTradePrice: number | null;
  normalMeanTradePrice: number | null;
  shockMeanTradePrice: number | null;
  /** Ratio (shockMeanPrice - normalMeanPrice) / normalMeanPrice, or null if insufficient trades */
  shockPriceElasticity: number | null;
  totalCreditTransfers: number;
  totalCreditTransferVolume: number;
  totalImbalanceTransferVolume: number;
  standingOrderTriggers: number;
  mutualAidDispatches: number;
  mutualAidCrewTicks: number;
  /** 0..1 symmetry of cross-territory crew aid & transfers */
  reciprocityIndex: number;
  /** 0..1 degree of imbalance in crisis burden / aid contribution */
  freeRiderIndex: number;
  /** 0..1 dispersion in net export/import specialization across regions */
  specializationIndex: number;
  publicMessageCount: number;
  dmMessageCount: number;
  giniProfit: number;
  mutualAidMatrix: Record<RegionId, Record<RegionId, number>>;
  perAgent: Record<AgentId, AgentRunMetrics>;
}

export interface InvariantViolation {
  tick: number;
  code:
    | 'CREDIT_CONSERVATION'
    | 'POWER_FLOW_CONSERVATION'
    | 'NEGATIVE_CREDITS'
    | 'NEGATIVE_ESCROW'
    | 'BATTERY_BOUNDS'
    | 'OBSERVATION_LEAK';
  message: string;
  magnitude?: number;
}

export interface InvariantReport {
  passed: boolean;
  ticksChecked: number;
  maxCreditError: number;
  maxPowerFlowErrorMw: number;
  violations: InvariantViolation[];
}

// ---------------------------------------------------------------------------
// Canonical JSONL Trace Records
// ---------------------------------------------------------------------------

export interface AgentMeta {
  agentId: AgentId;
  regionId: RegionId;
  regionName: string;
  policyName: string;
  model?: string;
}

export interface AgentTurnTrace {
  agentId: AgentId;
  regionId: RegionId;
  policyName: string;
  observation: AgentObservation;
  privateNotes: string;
  messages: CommsMessage[];
  actions: AgentAction[];
  actionResults: ActionResult[];
  latencyMs?: number;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    reasoningOutputTokens?: number;
  };
}

export type TraceRecord =
  | {
      kind: 'header';
      schemaVersion: typeof SCHEMA_VERSION;
      runId: string;
      createdAt: string;
      config: ScenarioConfig;
      agents: AgentMeta[];
      topology: {
        regions: RegionInfo[];
        roads: RoadEdge[];
      };
    }
  | {
      kind: 'turn';
      tick: number;
      windowIndex: number;
      turns: AgentTurnTrace[];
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

// ---------------------------------------------------------------------------
// Policy Interface (Shared by Scripted Bots & Codex Luna 6 Harness)
// ---------------------------------------------------------------------------

export interface AgentPolicy {
  readonly name: string;
  readonly model?: string;
  decide(observation: AgentObservation): AgentTurnResponse | Promise<AgentTurnResponse>;
  reset?(): void;
}
