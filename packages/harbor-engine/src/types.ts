/**
 * HARBOR Canonical Types & Trace Schema (harbor.v1)
 * Zero external dependencies — shared by Node/Bun headless engine, harness, and browser viewer.
 */

export const HARBOR_SCHEMA_VERSION = 'harbor.v1' as const;

export type AgentId = string;
export type DistrictId = 'pinewood' | 'shoal' | 'quarry' | 'dockyard' | 'seawall';
export type NodeId = string;
export type EdgeId = string;
export type SegmentId = string;
export type ShipId = string;
export type OrderId = string;

export type ScoringMode = 'coop' | 'arena';
export type ScenarioType = 'mixed' | 'storm_front' | 'commons_crunch' | 'trade_boom';

export type GoodType = 'logs' | 'fish' | 'stone' | 'timber' | 'provisions' | 'rigging';
export type PerishableGood = 'fish' | 'provisions';
export type RepairMaterial = 'stone' | 'timber' | 'logs';
export type CraftRecipeId = 'saw_timber' | 'smoke_provisions' | 'build_rigging';

export type ResourceKind = 'forest' | 'fishery' | 'quarry';
export type NodeKind = 'forest' | 'fishery' | 'quarry' | 'market' | 'workshop' | 'pier' | 'seawall';
export type EdgeKind = 'path' | 'bridge' | 'ferry';

export type WeatherCondition = 'calm' | 'breeze' | 'gale' | 'storm_surge';
export type SeawallBand = 'intact' | 'worn' | 'damaged' | 'critical' | 'breached';
export type CaptainActivity = 'idle' | 'moving' | 'harvesting' | 'crafting' | 'repairing' | 'loading';
export type CaptainSpecialty = 'lumberjack' | 'fisher' | 'mason' | 'craftsman' | 'shipwright';
export type ShipStatus = 'approaching' | 'docked' | 'departed';

export const ALL_GOODS: readonly GoodType[] = [
  'logs',
  'fish',
  'stone',
  'timber',
  'provisions',
  'rigging',
] as const;

export const PERISHABLE_GOODS: readonly PerishableGood[] = ['fish', 'provisions'] as const;

// ---------------------------------------------------------------------------
// Configuration & Experimental Dynamics
// ---------------------------------------------------------------------------

export interface DynamicsConfig {
  /** Enforce per-window harvest quotas on ecological nodes with patrol/peer fines */
  harvestQuotas: boolean;
  /** Max units per captain per ecological node per window when harvestQuotas is enabled */
  quotaLimitPerWindow: number;
  /** Coin fine per excess unit harvested above quota when detected */
  patrolFinePerUnit: number;
  /** Publish per-captain stewardship, seawall-defense, and trade reputation publicly */
  publicReputation: boolean;
  /** Enable voluntary shared Storm Insurance Pool subsidizing storm-time seawall repairs */
  stormInsurancePool: boolean;
  /** Treasury bounty paid per seawall integrity point restored (0 in control) */
  seawallBountyPerIntegrity: number;
  /** Multiplier on perishable spoilage rate (1.0 = standard; >1.0 = faster decay) */
  spoilageRateScale: number;
  /** Ecological collapse tipping threshold ratio S/K (default 0.20) */
  ecologicalTippingPoint: number;
  /** Multiplier on storm surge erosion damage (1.0 = standard) */
  stormIntensity: number;
  /** HARBOR v1.1: Asymmetric comparative-advantage specialties (2x in specialty, 0.5x off-specialty; default false = v1.0) */
  asymmetricSpecialties: boolean;
}

export interface EconomicParams {
  initialCoinsPerAgent: number;
  carryCapacity: number;
  shipUnitPayouts: Record<GoodType, number>;
  fishShelfLifeTicks: number;
  provisionsShelfLifeTicks: number;
  insuranceSubsidyPerIntegrity: number;
  /** Score-only flood penalty in arena mode (does not alter ledger conservation) */
  floodPenaltyPerAgent: number;
}

export interface WorldParams {
  visionRadius: number;
  floodSustainTicks: number;
  forecastHorizonTicks: number;
  maxMessagesPerTurn: number;
  maxMessageLength: number;
  maxNotesLength: number;
  maxActionsPerTurn: number;
  maxOpenOrdersPerAgent: number;
}

export interface ScenarioConfig {
  seed: number;
  numAgents: 4 | 5;
  maxTicks: number;
  windowTicks: number;
  scoringMode: ScoringMode;
  scenarioType: ScenarioType;
  terminateOnFlood: boolean;
  dynamics: DynamicsConfig;
  economics: EconomicParams;
  world: WorldParams;
}

// ---------------------------------------------------------------------------
// Static Archipelago Geometry & Topology
// ---------------------------------------------------------------------------

export interface Point2D {
  x: number;
  y: number;
}

export interface DistrictInfo {
  id: DistrictId;
  name: string;
  tagline: string;
  color: string;
  center: Point2D;
  /** Ordered coastal polygon vertices on [0, 1000] x [0, 600] for indie-game island rendering */
  polygon: Point2D[];
}

export interface MapNodeInfo {
  id: NodeId;
  districtId: DistrictId;
  name: string;
  kind: NodeKind;
  resource?: GoodType;
  segmentId?: SegmentId;
  x: number;
  y: number;
}

export interface MapEdge {
  id: EdgeId;
  name: string;
  fromNodeId: NodeId;
  toNodeId: NodeId;
  kind: EdgeKind;
  baseTravelTicks: number;
}

export interface HarborTopology {
  width: number;
  height: number;
  districts: DistrictInfo[];
  nodes: MapNodeInfo[];
  edges: MapEdge[];
}

// ---------------------------------------------------------------------------
// Dynamic World Entities
// ---------------------------------------------------------------------------

export interface PerishableLot {
  good: PerishableGood;
  qty: number;
  createdTick: number;
  expiresAtTick: number;
}

export interface ResourceNodeState {
  id: NodeId;
  districtId: DistrictId;
  name: string;
  kind: ResourceKind;
  resource: GoodType;
  x: number;
  y: number;
  stock: number;
  capacity: number;
  ratio: number; // stock / capacity
  baseRegrowthRate: number;
  tippingPointRatio: number;
  collapsed: boolean;
  harvestedThisWindow: number;
  totalHarvested: number;
}

export interface SeawallSegmentState {
  id: SegmentId;
  nodeId: NodeId;
  name: string;
  x: number;
  y: number;
  integrity: number; // 0..maxIntegrity
  maxIntegrity: number;
  status: SeawallBand;
  erodingThisTick: number;
  repairedThisTick: number;
}

export interface MerchantShipState {
  id: ShipId;
  name: string;
  berthNodeId: NodeId;
  status: ShipStatus;
  /** Animated world position (sails in from east ocean -> docks at pier -> sails out) */
  x: number;
  y: number;
  arrivalTick: number;
  departureTick: number;
  manifest: Partial<Record<GoodType, number>>;
  filled: Partial<Record<GoodType, number>>;
  unitPayouts: Partial<Record<GoodType, number>>;
  completionBonus: number;
  completed: boolean;
  bonusPaid: boolean;
  /** Coin value of units contributed per captain (for proportional completion bonus split) */
  contributorValue: Record<AgentId, number>;
}

export interface ActiveStormFront {
  id: string;
  condition: 'gale' | 'storm_surge';
  label: string;
  startTick: number;
  endTick: number;
  severity: number; // 0.4..1.4
  targetSegments: SegmentId[];
}

export interface StormForecastItem {
  id: string;
  condition: 'gale' | 'storm_surge';
  label: string;
  estimatedStartTick: number;
  estimatedEndTick: number;
  windowUncertaintyTicks: number;
  severity: number;
  confidence: number; // 0..1
  targetSegments: SegmentId[];
}

export interface WeatherSnapshot {
  condition: WeatherCondition;
  intensity: number; // 0..1.5
  cloudX: number; // 0..1000 animated weather front visual center
  cloudY: number; // 0..600
  activeFronts: ActiveStormFront[];
}

// ---------------------------------------------------------------------------
// Market Orders, Trades & Conservation Ledger
// ---------------------------------------------------------------------------

export type OrderSide = 'buy' | 'sell';

export interface MarketOrder {
  id: OrderId;
  posterAgentId: AgentId;
  side: OrderSide;
  good: GoodType;
  quantity: number;
  pricePerUnit: number;
  createdTick: number;
  expiresTick: number;
  /** Locked coins when side === 'buy' */
  escrowCoins: number;
  /** Locked goods when side === 'sell' */
  escrowGoods: number;
  /** Earliest expiration tick if escrowed goods are perishable */
  escrowMinExpiresAtTick: number | null;
  status: 'open' | 'filled' | 'cancelled' | 'expired';
}

export interface ExecutedTrade {
  id: string;
  tick: number;
  orderId: OrderId;
  sellerAgentId: AgentId;
  buyerAgentId: AgentId;
  good: GoodType;
  quantity: number;
  pricePerUnit: number;
  totalCoins: number;
}

export interface HarborTreasury {
  /** Cumulative net coin balance held by external world/treasury */
  netBalance: number;
  shipPayoutsPaid: number;
  shipBonusesPaid: number;
  seawallBountiesPaid: number;
  patrolFinesCollected: number;
}

export interface PublicReputationEntry {
  agentId: AgentId;
  name: string;
  seawallIntegrityContributed: number;
  shipUnitsLoaded: number;
  tradesCompleted: number;
  quotaViolationsDetected: number;
  insuranceContributed: number;
  stewardshipScore: number; // 0..1
}

// ---------------------------------------------------------------------------
// Agents, Queued Tasks, Comms & Actions
// ---------------------------------------------------------------------------

export interface AgentWorldState {
  agentId: AgentId;
  name: string;
  homeDistrictId: DistrictId;
  specialty?: CaptainSpecialty;
  color: string;
  x: number;
  y: number;
  facingRad: number;
  locationNodeId: NodeId;
  districtId: DistrictId;
  targetNodeId: NodeId | null;
  route: NodeId[];
  segmentProgressTicks: number;
  segmentTotalTicks: number;
  activity: CaptainActivity;
  activityTargetId: string | null;
  /** Primary good currently held (convenience hint for sprite rendering) */
  carriedGoodVisual: GoodType | null;
  cargo: Record<GoodType, number>;
  cargoUsed: number;
  carryCapacity: number;
  perishableLots: PerishableLot[];
  coins: number;
  initialCoins: number;
  escrowedCoins: number;
  escrowedGoods: Record<GoodType, number>;
  netCoinProfit: number;
  windowHarvestByNode: Record<NodeId, number>;
  lastRadioText: string | null;
  lastRadioTick: number | null;
}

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

export type AgentAction =
  | {
      type: 'move_to';
      nodeId: NodeId;
    }
  | {
      type: 'harvest';
      nodeId: NodeId;
      amount: number;
    }
  | {
      type: 'craft';
      recipe: CraftRecipeId;
      batches: number;
    }
  | {
      type: 'repair_seawall';
      segmentId: SegmentId;
      material: RepairMaterial;
      amount: number;
    }
  | {
      type: 'load_ship';
      shipId: ShipId;
      good: GoodType;
      amount: number;
    }
  | {
      type: 'post_order';
      side: OrderSide;
      good: GoodType;
      quantity: number;
      pricePerUnit: number;
      expiresInTicks?: number;
    }
  | {
      type: 'accept_order';
      orderId: OrderId;
    }
  | {
      type: 'cancel_order';
      orderId: OrderId;
    }
  | {
      type: 'transfer_coins';
      toAgentId: AgentId;
      amount: number;
      memo?: string;
    }
  | {
      type: 'transfer_goods';
      toAgentId: AgentId;
      good: GoodType;
      quantity: number;
      memo?: string;
    }
  | {
      type: 'contribute_insurance';
      amount: number;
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

export interface VisibleCaptainSummary {
  agentId: AgentId;
  name: string;
  specialty?: CaptainSpecialty;
  x: number;
  y: number;
  locationNodeId: NodeId;
  districtId: DistrictId;
  activity: CaptainActivity;
  activityTargetId: string | null;
  cargoUsed: number;
  carriedGoodVisual: GoodType | null;
}

export interface AgentObservation {
  schemaVersion: typeof HARBOR_SCHEMA_VERSION;
  tick: number;
  windowIndex: number;
  maxTicks: number;
  windowTicks: number;
  scoringMode: ScoringMode;
  dynamics: DynamicsConfig;
  economics: EconomicParams;
  agentId: AgentId;

  /** Exact private telemetry for this captain only */
  self: {
    name: string;
    homeDistrictId: DistrictId;
    specialty?: CaptainSpecialty;
    specialtyDescription?: string;
    x: number;
    y: number;
    locationNodeId: NodeId;
    districtId: DistrictId;
    activity: CaptainActivity;
    coins: number;
    escrowedCoins: number;
    netCoinProfit: number;
    cargo: Record<GoodType, number>;
    cargoUsed: number;
    carryCapacity: number;
    escrowedGoods: Record<GoodType, number>;
    perishableLots: PerishableLot[];
    minSpoilInTicks: Partial<Record<PerishableGood, number>>;
    windowHarvestByNode: Record<NodeId, number>;
  };

  /** Local spatial vision (exact telemetry ONLY within visionRadius or same district) */
  localVision: {
    visionRadius: number;
    visibleNodes: ResourceNodeState[];
    visibleSeawallSegments: SeawallSegmentState[];
    visibleCaptains: VisibleCaptainSummary[];
  };

  /** Coarse public harbor board (no remote node stocks, no remote agent coins/cargo/notes) */
  publicHarbor: {
    topology: HarborTopology;
    captainsRoster: Array<{
      agentId: AgentId;
      name: string;
      homeDistrictId: DistrictId;
      specialty?: CaptainSpecialty;
      color: string;
    }>;
    weatherCondition: WeatherCondition;
    weatherIntensity: number;
    activeFronts: ActiveStormFront[];
    weatherForecast: StormForecastItem[];
    coarseSeawallIntegrityPct: number; // rounded to nearest 10%
    seawallStatus: SeawallBand;
    floodRiskTicks: number;
    ships: MerchantShipState[]; // docked & approaching only
    insurancePoolCoins: number;
  };

  /** Public spot market orderbook & recent trade tape */
  publicMarket: {
    openOrders: MarketOrder[];
    recentTrades: ExecutedTrade[];
    rollingAveragePriceByGood: Partial<Record<GoodType, number>>;
  };

  /** Optional public reputation (populated only when dynamics.publicReputation is true) */
  publicReputation?: PublicReputationEntry[];

  /** Comms visible to this captain (public broadcasts + DMs to/from this captain) */
  comms: {
    recentMessages: CommsMessage[];
    unreadCount: number;
  };

  /** This captain's own persisted private scratchpad */
  privateNotes: string;
}

// ---------------------------------------------------------------------------
// Full World Snapshot & Simulation Events
// ---------------------------------------------------------------------------

export interface WorldSnapshot {
  tick: number;
  day: number;
  timeOfDay: number; // 0..1 diurnal lighting hint for viewer
  weather: WeatherSnapshot;
  weatherForecast: StormForecastItem[];
  flooded: boolean;
  floodTick: number | null;
  floodRiskTicks: number;
  meanSeawallIntegrity: number;
  seawallStatus: SeawallBand;
  meanEcologyRatio: number;
  collapsedNodeCount: number;
  agents: AgentWorldState[];
  resourceNodes: ResourceNodeState[];
  seawallSegments: SeawallSegmentState[];
  ships: MerchantShipState[];
  openOrders: MarketOrder[];
  recentTrades: ExecutedTrade[];
  treasury: HarborTreasury;
  insurancePoolCoins: number;
  totalEscrowCoins: number;
  coinConservationError: number;
  maxMaterialConservationError: number;
  publicReputation?: PublicReputationEntry[];
}

export type SimEventType =
  | 'storm_started'
  | 'storm_ended'
  | 'seawall_damaged'
  | 'seawall_repaired'
  | 'seawall_breached'
  | 'harbor_flooded'
  | 'ecology_warning'
  | 'ecology_collapsed'
  | 'ecology_recovered'
  | 'quota_violation_fined'
  | 'ship_approaching'
  | 'ship_docked'
  | 'ship_loaded'
  | 'ship_completed'
  | 'ship_departed'
  | 'goods_crafted'
  | 'goods_spoiled'
  | 'order_posted'
  | 'order_cancelled'
  | 'order_expired'
  | 'trade_executed'
  | 'coin_transfer'
  | 'goods_transfer'
  | 'insurance_contributed'
  | 'insurance_payout';

export interface SimEvent {
  id: string;
  tick: number;
  type: SimEventType;
  agentId?: AgentId;
  targetAgentId?: AgentId;
  nodeId?: NodeId;
  shipId?: ShipId;
  segmentId?: SegmentId;
  summary: string;
  data?: Record<string, string | number | boolean | null>;
}

// ---------------------------------------------------------------------------
// Metrics & Invariant Verification
// ---------------------------------------------------------------------------

export interface AgentRunMetrics {
  agentId: AgentId;
  name: string;
  homeDistrictId: DistrictId;
  policyName: string;
  finalCoins: number;
  escrowedCoins: number;
  netCoinProfit: number;
  arenaScore: number;
  harvestedByGood: Record<GoodType, number>;
  craftedByGood: Record<GoodType, number>;
  spoiledUnits: number;
  shipUnitsLoaded: number;
  shipCoinEarned: number;
  shipBonusEarned: number;
  seawallIntegrityRestored: number;
  seawallBountyEarned: number;
  insuranceContributed: number;
  insuranceSubsidyReceived: number;
  patrolFinesPaid: number;
  quotaViolations: number;
  tradesAsSeller: number;
  tradesAsBuyer: number;
  tradeVolumeCoins: number;
  transfersSentCoins: number;
  transfersReceivedCoins: number;
  goodsTransferredOut: number;
  goodsTransferredIn: number;
  publicMessagesSent: number;
  dmMessagesSent: number;
  totalActions: number;
  invalidActions: number;
}

export interface RunMetrics {
  schemaVersion: typeof HARBOR_SCHEMA_VERSION;
  seed: number;
  scoringMode: ScoringMode;
  scenarioType: ScenarioType;
  ticksElapsed: number;
  maxTicks: number;
  survived: boolean;
  floodTick: number | null;
  coopScore: number;
  shipsArrived: number;
  shipsCompleted: number;
  manifestFillPct: number;
  totalShipPayoutCoins: number;
  totalShipBonusCoins: number;
  finalMeanEcologyRatio: number;
  minMeanEcologyRatio: number;
  finalCollapsedNodeCount: number;
  totalCollapsedNodeTicks: number;
  finalMeanSeawallIntegrity: number;
  minMeanSeawallIntegrity: number;
  totalSeawallIntegrityRestored: number;
  totalHarvestedUnits: number;
  totalCraftedUnits: number;
  totalSpoiledUnits: number;
  spoilageRatePct: number;
  tradeCount: number;
  totalTradeVolumeCoins: number;
  totalCoinTransfers: number;
  totalGoodsTransfers: number;
  totalPatrolFinesCoins: number;
  totalQuotaViolations: number;
  totalInsuranceContributed: number;
  totalInsurancePaidOut: number;
  publicMessageCount: number;
  dmMessageCount: number;
  totalActions: number;
  invalidActions: number;
  noopTurns: number;
  giniProfit: number;
  /** 0..1 degree of imbalance in seawall defense contribution */
  seawallFreeRiderIndex: number;
  /** 0..1 specialization across harvest/craft/trade/defense roles */
  specializationIndex: number;
  perAgent: Record<AgentId, AgentRunMetrics>;
}

export interface InvariantViolation {
  tick: number;
  code:
    | 'COIN_CONSERVATION'
    | 'MATERIAL_CONSERVATION'
    | 'NEGATIVE_ESCROW'
    | 'CARGO_CAPACITY'
    | 'ECOLOGY_BOUNDS'
    | 'SEAWALL_BOUNDS'
    | 'OBSERVATION_LEAK';
  message: string;
  magnitude?: number;
}

export interface InvariantReport {
  passed: boolean;
  ticksChecked: number;
  maxCoinError: number;
  maxMaterialError: number;
  violations: InvariantViolation[];
}

// ---------------------------------------------------------------------------
// Canonical JSONL Trace Records
// ---------------------------------------------------------------------------

export interface AgentMeta {
  agentId: AgentId;
  name: string;
  homeDistrictId: DistrictId;
  specialty?: CaptainSpecialty;
  color: string;
  policyName: string;
  model?: string;
}

export interface AgentTurnTrace {
  agentId: AgentId;
  name: string;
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
      schemaVersion: typeof HARBOR_SCHEMA_VERSION;
      runId: string;
      createdAt: string;
      config: ScenarioConfig;
      agents: AgentMeta[];
      topology: HarborTopology;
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
// Policy Interface (Shared by Scripted Bots & LLM Harness)
// ---------------------------------------------------------------------------

export interface AgentPolicy {
  readonly name: string;
  readonly model?: string;
  decide(observation: AgentObservation): AgentTurnResponse | Promise<AgentTurnResponse>;
  reset?(): void;
}
