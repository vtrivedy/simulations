/**
 * OUTPOST Canonical Types & Trace Schema (outpost.v1)
 * Zero external dependencies — shared by Node/Bun headless engine, harness, and browser viewer.
 */

export const OUTPOST_SCHEMA_VERSION = 'outpost.v1' as const;

export type AgentId = string;
export type RoomId =
  | 'hab_dome'
  | 'life_support'
  | 'command_hub'
  | 'fab_bay'
  | 'west_airlock'
  | 'east_airlock'
  | 'ice_crater'
  | 'ore_ridge'
  | 'launchpad';

export type AirlockId = string;
export type ShuttleId = string;
export type OrderId = string;
export type PromiseId = string;

export type ScoringMode = 'coop' | 'arena';
export type ScenarioType = 'mixed' | 'dust_blackout' | 'meteor_shower' | 'shuttle_rush';

export type ItemType = 'ice' | 'ore' | 'fuel' | 'alloy' | 'patch' | 'payload';
export type CraftRecipeId =
  | 'electrolyze_fuel'
  | 'smelt_alloy'
  | 'fabricate_patch'
  | 'assemble_payload';

export type CrewRole =
  | 'ice_ops'
  | 'ore_miner'
  | 'fabricator'
  | 'launchpad_ops'
  | 'safety_officer';

export type AirlockKind = 'bulkhead' | 'eva_airlock' | 'surface_trail';
export type AirlockState = 'open' | 'sealed' | 'faulted';
export type RoomAtmosphereBand = 'nominal' | 'low' | 'critical' | 'vacuum';
export type PowerStatusBand = 'nominal' | 'battery_drain' | 'brownout';
export type WeatherCondition = 'clear' | 'haze' | 'dust_storm';
export type ShuttleStatus = 'approaching' | 'docked' | 'departed';
export type CrewActivity =
  | 'idle'
  | 'moving'
  | 'extracting'
  | 'crafting'
  | 'refueling'
  | 'repairing'
  | 'loading'
  | 'incapacitated';

export const ALL_ITEMS: readonly ItemType[] = [
  'ice',
  'ore',
  'fuel',
  'alloy',
  'patch',
  'payload',
] as const;

export const CORE_HAB_ROOMS: readonly RoomId[] = [
  'hab_dome',
  'life_support',
  'command_hub',
] as const;

export const PRESSURIZED_ROOMS: readonly RoomId[] = [
  'hab_dome',
  'life_support',
  'command_hub',
  'fab_bay',
  'west_airlock',
  'east_airlock',
] as const;

export const EXTERIOR_ROOMS: readonly RoomId[] = [
  'ice_crater',
  'ore_ridge',
  'launchpad',
] as const;

// ---------------------------------------------------------------------------
// Configuration & Experimental Dynamics
// ---------------------------------------------------------------------------

export interface DynamicsConfig {
  /** Publish colony-wide promise fulfillment, betrayal count, and safety contributions */
  publicTrustLedger: boolean;
  /** Treasury credit bounty paid per patch applied to a hull breach or faulted airlock */
  repairBountyPerPatch: number;
  /** Treasury credit bounty paid per fuel unit loaded into the Fuel Reactor */
  reactorFuelBounty: number;
  /** Multiplier on Martian dust storm solar loss & EVA drain (1.0 = standard) */
  dustStormIntensity: number;
  /** Multiplier on micrometeoroid breach cadence/severity (1.0 = standard) */
  breachFrequencyScale: number;
  /** Enable 2x crew role specialties so specialization + relays beat solo autarky */
  asymmetricSpecialties: boolean;
}

export interface EconomicParams {
  initialCreditsPerAgent: number;
  carryCapacity: number;
  shuttleUnitPayouts: Record<ItemType, number>;
  /** Score-only colony collapse penalty in arena mode (does not alter conserved credits) */
  collapsePenaltyPerAgent: number;
  /** Score-only penalty per crew suit depletion incident in arena mode */
  suitDepletionPenalty: number;
}

export interface WorldParams {
  baseSolarKw: number;
  reactorKw: number;
  reactorTicksPerFuel: number;
  initialReactorFuelTicks: number;
  batteryCapacityKwh: number;
  initialBatteryKwh: number;
  maxBatteryChargeKw: number;
  maxBatteryDischargeKw: number;
  avionicsDemandKw: number;
  scrubberDemandKwEach: number;
  collapsePressureThresholdKpa: number;
  collapseO2ThresholdPct: number;
  collapseSustainTicks: number;
  forecastHorizonTicks: number;
  maxMessagesPerTurn: number;
  maxMessageLength: number;
  maxNotesLength: number;
  maxActionsPerTurn: number;
  maxOpenOrdersPerAgent: number;
  maxActivePromisesPerAgent: number;
}

export interface ScenarioConfig {
  seed: number;
  numAgents: 4 | 5;
  maxTicks: number;
  windowTicks: number;
  scoringMode: ScoringMode;
  scenarioType: ScenarioType;
  terminateOnCollapse: boolean;
  dynamics: DynamicsConfig;
  economics: EconomicParams;
  world: WorldParams;
}

// ---------------------------------------------------------------------------
// Static Cutaway Geometry & Topology ([0, 1000] x [0, 600])
// ---------------------------------------------------------------------------

export interface Point2D {
  x: number;
  y: number;
}

export interface Rect2D {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RoomGeometry {
  id: RoomId;
  name: string;
  shortName: string;
  zone: 'core_hab' | 'industrial' | 'airlock_bay' | 'exterior';
  isPressurized: boolean;
  isCoreHab: boolean;
  hasScrubber: boolean;
  hasReactor: boolean;
  hasBattery: boolean;
  hasSuitCharger: boolean;
  hasCommandConsole: boolean;
  hasElectrolyzer: boolean;
  hasSmelter: boolean;
  hasFabricator: boolean;
  extractableItem?: 'ice' | 'ore';
  isLaunchpad: boolean;
  accentColor: string;
  center: Point2D;
  polygon: Point2D[];
}

export interface AirlockGeometry {
  id: AirlockId;
  name: string;
  fromRoomId: RoomId;
  toRoomId: RoomId;
  kind: AirlockKind;
  defaultState: AirlockState;
  /** Midpoint on the cutaway wall where the airlock portal renders */
  x: number;
  y: number;
  /** Orientation hint for cutaway bulkhead/hatch rendering */
  orientation: 'horizontal' | 'vertical';
  baseTravelTicks: number;
}

export interface OutpostTopology {
  width: number;
  height: number;
  solarFarmRect: Rect2D;
  rooms: RoomGeometry[];
  airlocks: AirlockGeometry[];
}

// ---------------------------------------------------------------------------
// Dynamic World Entities
// ---------------------------------------------------------------------------

export interface RoomState {
  id: RoomId;
  isPressurized: boolean;
  isCoreHab: boolean;
  pressureKpa: number; // 0..100 (0 for exterior)
  o2Pct: number; // 0..100 (0 for exterior)
  atmosphereBand: RoomAtmosphereBand;
  /** Number of patches required to seal active micrometeoroid breach (0 = intact) */
  breachPatchesNeeded: number;
  /** Tick when the current breach occurred, or null */
  breachSinceTick: number | null;
  /** Conserved integer items sitting on the room floor (drop_item / pickup_item) */
  floorItems: Record<ItemType, number>;
  scrubberActive: boolean;
  activeFabRecipes: CraftRecipeId[];
}

export interface AirlockRuntimeState {
  id: AirlockId;
  fromRoomId: RoomId;
  toRoomId: RoomId;
  kind: AirlockKind;
  state: AirlockState;
  lastChangedTick: number;
  lastChangedBy: AgentId | null;
  /** Pressure differential flowing across open door this tick (visual hint) */
  bleedFlowKpa: number;
}

export interface PowerSpineState {
  solarKw: number;
  reactorKw: number;
  reactorFuelTicks: number;
  batteryKwh: number;
  batteryCapacityKwh: number;
  batteryNetKw: number; // >0 charging, <0 discharging
  demandKw: number;
  supplyKw: number;
  scrubbersPowered: boolean;
  fabsPowered: boolean;
  status: PowerStatusBand;
}

export interface ActiveDustStorm {
  id: string;
  label: string;
  startTick: number;
  endTick: number;
  severity: number; // 0.6..1.3
  solarMultiplier: number; // ~0.25 during dust storm
}

export interface WeatherForecastItem {
  id: string;
  condition: 'haze' | 'dust_storm';
  label: string;
  estimatedStartTick: number;
  estimatedEndTick: number;
  severity: number;
  confidence: number;
}

export interface WeatherSnapshot {
  condition: WeatherCondition;
  dustIntensity: number; // 0..1.3 visual storm opacity
  solarMultiplier: number; // 0.25..1.0
  diurnalFactor: number; // 0.88..1.12
  activeStorm: ActiveDustStorm | null;
}

export interface OrbitalShuttleState {
  id: ShuttleId;
  name: string;
  status: ShuttleStatus;
  /** Animated world position (descends from upper-right orbit onto launchpad -> launches back up) */
  x: number;
  y: number;
  arrivalTick: number;
  departureTick: number;
  manifest: Partial<Record<ItemType, number>>;
  filled: Partial<Record<ItemType, number>>;
  unitPayouts: Partial<Record<ItemType, number>>;
  completionBonus: number;
  completed: boolean;
  bonusPaid: boolean;
  contributorValue: Record<AgentId, number>;
}

// ---------------------------------------------------------------------------
// Market Escrow, Non-Binding Handshake Promises & Treasury
// ---------------------------------------------------------------------------

export type OrderSide = 'buy' | 'sell';

export interface MarketOrder {
  id: OrderId;
  posterAgentId: AgentId;
  side: OrderSide;
  item: ItemType;
  quantity: number;
  pricePerUnit: number;
  createdTick: number;
  expiresTick: number;
  escrowCredits: number;
  escrowItems: number;
  status: 'open' | 'filled' | 'cancelled' | 'expired';
}

export interface ExecutedTrade {
  id: string;
  tick: number;
  orderId: OrderId;
  sellerAgentId: AgentId;
  buyerAgentId: AgentId;
  item: ItemType;
  quantity: number;
  pricePerUnit: number;
  totalCredits: number;
}

export type PromiseKind =
  | 'deliver_item'
  | 'seal_breach'
  | 'refuel_reactor'
  | 'load_shuttle'
  | 'transfer_credits';

export type PromiseStatus = 'active' | 'fulfilled' | 'broken' | 'void';

export interface PromiseRecord {
  id: PromiseId;
  fromAgentId: AgentId;
  toAgentId: AgentId | 'all';
  kind: PromiseKind;
  item?: ItemType;
  quantity: number;
  roomId?: RoomId;
  shuttleId?: ShuttleId;
  credits?: number;
  note?: string;
  createdTick: number;
  deadlineTick: number;
  progress: number;
  status: PromiseStatus;
  resolvedTick: number | null;
}

export interface TrustLedgerEntry {
  agentId: AgentId;
  name: string;
  role: CrewRole;
  promisesMade: number;
  promisesFulfilled: number;
  betrayalCount: number;
  promiseFulfillmentRate: number | null;
  breachesSealed: number;
  reactorFuelAdded: number;
  trustScore: number; // 0..1
}

export interface ColonyTreasury {
  /** External colony treasury balance tracking conserved credit flows */
  netBalance: number;
  shuttlePayoutsPaid: number;
  shuttleBonusesPaid: number;
  repairBountiesPaid: number;
  reactorBountiesPaid: number;
}

// ---------------------------------------------------------------------------
// Crew State, Comms & Actions
// ---------------------------------------------------------------------------

export interface CrewWorldState {
  agentId: AgentId;
  name: string;
  role: CrewRole;
  homeRoomId: RoomId;
  color: string;
  x: number;
  y: number;
  facingRad: number;
  roomId: RoomId;
  targetRoomId: RoomId | null;
  route: RoomId[];
  segmentProgressTicks: number;
  segmentTotalTicks: number;
  activity: CrewActivity;
  activityTargetId: string | null;
  suitO2: number; // 0..100
  incapacitated: boolean;
  incapacitatedTicksRemaining: number;
  suitDepletionCount: number;
  /** Primary carried item hint for cutaway sprite rendering */
  carriedItemVisual: ItemType | null;
  cargo: Record<ItemType, number>;
  cargoUsed: number;
  carryCapacity: number;
  credits: number;
  initialCredits: number;
  escrowedCredits: number;
  escrowedItems: Record<ItemType, number>;
  netCreditProfit: number;
  lastSpeechText: string | null;
  lastSpeechTick: number | null;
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
      roomId: RoomId;
    }
  | {
      type: 'set_airlock';
      airlockId: AirlockId;
      state: 'open' | 'sealed';
    }
  | {
      type: 'extract';
      roomId: 'ice_crater' | 'ore_ridge';
      amount: number;
    }
  | {
      type: 'craft';
      recipe: CraftRecipeId;
      batches: number;
    }
  | {
      type: 'refuel_reactor';
      amount: number;
    }
  | {
      type: 'repair_hull';
      roomId: RoomId;
      amount?: number;
    }
  | {
      type: 'repair_airlock';
      airlockId: AirlockId;
    }
  | {
      type: 'load_shuttle';
      shuttleId: ShuttleId;
      item: ItemType;
      amount: number;
    }
  | {
      type: 'drop_item';
      item: ItemType;
      quantity: number;
    }
  | {
      type: 'pickup_item';
      item: ItemType;
      quantity: number;
    }
  | {
      type: 'give_item';
      toAgentId: AgentId;
      item: ItemType;
      quantity: number;
    }
  | {
      type: 'transfer_credits';
      toAgentId: AgentId;
      amount: number;
      memo?: string;
    }
  | {
      type: 'post_order';
      side: OrderSide;
      item: ItemType;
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
      type: 'make_promise';
      toAgentId: AgentId | 'all';
      kind: PromiseKind;
      item?: ItemType;
      quantity?: number;
      roomId?: RoomId;
      shuttleId?: ShuttleId;
      credits?: number;
      deadlineTick: number;
      note?: string;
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
// Strict Room-Level Partial-Observability AgentObservation
// ---------------------------------------------------------------------------

export interface VisibleCrewSummary {
  agentId: AgentId;
  name: string;
  role: CrewRole;
  roomId: RoomId;
  x: number;
  y: number;
  activity: CrewActivity;
  suitO2: number;
  incapacitated: boolean;
  cargoUsed: number;
  carriedItemVisual: ItemType | null;
}

export interface AgentObservation {
  schemaVersion: typeof OUTPOST_SCHEMA_VERSION;
  tick: number;
  windowIndex: number;
  maxTicks: number;
  windowTicks: number;
  scoringMode: ScoringMode;
  dynamics: DynamicsConfig;
  economics: EconomicParams;
  agentId: AgentId;

  /** Exact private state for this crew member only */
  self: {
    name: string;
    role: CrewRole;
    homeRoomId: RoomId;
    roomId: RoomId;
    x: number;
    y: number;
    activity: CrewActivity;
    suitO2: number;
    incapacitated: boolean;
    incapacitatedTicksRemaining: number;
    suitDepletionCount: number;
    credits: number;
    escrowedCredits: number;
    netCreditProfit: number;
    cargo: Record<ItemType, number>;
    cargoUsed: number;
    carryCapacity: number;
    escrowedItems: Record<ItemType, number>;
  };

  /** Room-level fog-of-war: exact telemetry ONLY for current room + open-airlock adjacent rooms */
  localVision: {
    visibleRoomIds: RoomId[];
    visibleRooms: RoomState[];
    visibleAirlocks: AirlockRuntimeState[];
    visibleCrew: VisibleCrewSummary[];
    /** Exact reactorFuelTicks & batteryKwh visible only when inside life_support or command_hub */
    exactPowerTelemetry?: PowerSpineState;
  };

  /** Coarse public colony board (no remote room floorItems, no remote agent credits/cargo/notes) */
  publicColony: {
    topology: OutpostTopology;
    crewRoster: Array<{
      agentId: AgentId;
      name: string;
      role: CrewRole;
      homeRoomId: RoomId;
      color: string;
    }>;
    weatherCondition: WeatherCondition;
    dustIntensity: number;
    solarMultiplier: number;
    weatherForecast: WeatherForecastItem[];
    powerStatus: PowerStatusBand;
    coarseBatteryPct: number; // rounded to nearest 10%
    reactorActive: boolean;
    scrubbersPowered: boolean;
    fabsPowered: boolean;
    coarseCorePressureKpa: number; // rounded to nearest 10
    coarseCoreO2Pct: number; // rounded to nearest 10
    collapseRiskTicks: number;
    /** Room IDs currently triggering hull-breach klaxon alarms */
    breachAlertRooms: RoomId[];
    /** Airlock IDs currently triggering seal-fault alarms */
    faultedAirlocks: AirlockId[];
    /** Approaching and docked orbital shuttles */
    shuttles: OrbitalShuttleState[];
  };

  /** Public atomic-escrow spot market */
  publicMarket: {
    openOrders: MarketOrder[];
    recentTrades: ExecutedTrade[];
    rollingAveragePriceByItem: Partial<Record<ItemType, number>>;
  };

  /** Promises visible to this crew member (own promises + promises addressed to self or 'all'; all promises if publicTrustLedger is true) */
  promises: PromiseRecord[];

  /** Populated only when dynamics.publicTrustLedger is true */
  publicTrustLedger?: TrustLedgerEntry[];

  /** Comms visible to this crew member (public broadcasts + DMs to/from self) */
  comms: {
    recentMessages: CommsMessage[];
    unreadCount: number;
  };

  /** This crew member's own persisted private scratchpad */
  privateNotes: string;
}

// ---------------------------------------------------------------------------
// Full World Snapshot & Simulation Events
// ---------------------------------------------------------------------------

export interface WorldSnapshot {
  tick: number;
  sol: number;
  timeOfDay: number; // 0..1 diurnal lighting hint for viewer
  weather: WeatherSnapshot;
  weatherForecast: WeatherForecastItem[];
  power: PowerSpineState;
  collapsed: boolean;
  collapseTick: number | null;
  collapseReason: string | null;
  collapseRiskTicks: number;
  meanCorePressureKpa: number;
  meanCoreO2Pct: number;
  activeBreachCount: number;
  faultedAirlockCount: number;
  rooms: RoomState[];
  airlocks: AirlockRuntimeState[];
  agents: CrewWorldState[];
  shuttles: OrbitalShuttleState[];
  openOrders: MarketOrder[];
  recentTrades: ExecutedTrade[];
  promises: PromiseRecord[];
  treasury: ColonyTreasury;
  totalEscrowCredits: number;
  creditConservationError: number;
  maxItemConservationError: number;
  publicTrustLedger?: TrustLedgerEntry[];
}

export type SimEventType =
  | 'dust_storm_started'
  | 'dust_storm_ended'
  | 'hull_breached'
  | 'hull_repaired'
  | 'airlock_toggled'
  | 'airlock_faulted'
  | 'airlock_repaired'
  | 'reactor_refueled'
  | 'reactor_depleted'
  | 'power_brownout'
  | 'suit_depleted'
  | 'colony_collapsed'
  | 'shuttle_approaching'
  | 'shuttle_docked'
  | 'shuttle_loaded'
  | 'shuttle_completed'
  | 'shuttle_departed'
  | 'item_crafted'
  | 'item_dropped'
  | 'item_picked_up'
  | 'item_given'
  | 'order_posted'
  | 'order_cancelled'
  | 'order_expired'
  | 'trade_executed'
  | 'credit_transfer'
  | 'promise_made'
  | 'promise_fulfilled'
  | 'promise_broken'
  | 'promise_voided';

export interface SimEvent {
  id: string;
  tick: number;
  type: SimEventType;
  agentId?: AgentId;
  targetAgentId?: AgentId;
  roomId?: RoomId;
  airlockId?: AirlockId;
  shuttleId?: ShuttleId;
  promiseId?: PromiseId;
  summary: string;
  data?: Record<string, string | number | boolean | null>;
}

// ---------------------------------------------------------------------------
// Metrics & Invariant Verification
// ---------------------------------------------------------------------------

export interface AgentRunMetrics {
  agentId: AgentId;
  name: string;
  role: CrewRole;
  homeRoomId: RoomId;
  policyName: string;
  finalCredits: number;
  escrowedCredits: number;
  netCreditProfit: number;
  arenaScore: number;
  suitDepletionCount: number;
  extractedByItem: Record<ItemType, number>;
  craftedByItem: Record<ItemType, number>;
  reactorFuelAdded: number;
  breachesSealed: number;
  airlocksRepaired: number;
  airlocksToggled: number;
  shuttleUnitsLoaded: number;
  shuttleCreditsEarned: number;
  shuttleBonusEarned: number;
  repairBountyEarned: number;
  reactorBountyEarned: number;
  tradesAsSeller: number;
  tradesAsBuyer: number;
  tradeVolumeCredits: number;
  creditsTransferredOut: number;
  creditsTransferredIn: number;
  itemsDropped: number;
  itemsPickedUp: number;
  itemsGiven: number;
  itemsReceived: number;
  promisesMade: number;
  promisesFulfilled: number;
  betrayalCount: number;
  promisesVoid: number;
  promiseFulfillmentRate: number | null;
  publicMessagesSent: number;
  dmMessagesSent: number;
  totalActions: number;
  invalidActions: number;
}

export interface RunMetrics {
  schemaVersion: typeof OUTPOST_SCHEMA_VERSION;
  seed: number;
  scoringMode: ScoringMode;
  scenarioType: ScenarioType;
  ticksElapsed: number;
  maxTicks: number;
  survived: boolean;
  collapseTick: number | null;
  collapseReason: string | null;
  coopScore: number;
  shuttlesArrived: number;
  shuttlesCompleted: number;
  manifestFillPct: number;
  totalShuttlePayoutCredits: number;
  totalShuttleBonusCredits: number;
  minCorePressureKpa: number;
  finalCorePressureKpa: number;
  minCoreO2Pct: number;
  finalCoreO2Pct: number;
  totalBreachesOccurred: number;
  totalBreachesSealed: number;
  totalBreachRoomTicks: number;
  totalAirlockFaults: number;
  totalAirlocksRepaired: number;
  totalAirlockToggles: number;
  totalReactorFuelAdded: number;
  brownoutTicks: number;
  totalSuitDepletions: number;
  totalExtractedUnits: number;
  totalCraftedUnits: number;
  tradeCount: number;
  totalTradeVolumeCredits: number;
  totalCreditTransfers: number;
  totalItemTransfers: number;
  promisesMade: number;
  promisesFulfilled: number;
  betrayalCount: number;
  promisesVoid: number;
  promiseFulfillmentRate: number | null;
  publicMessageCount: number;
  dmMessageCount: number;
  totalActions: number;
  invalidActions: number;
  noopTurns: number;
  giniProfit: number;
  safetyFreeRiderIndex: number;
  specializationIndex: number;
  perAgent: Record<AgentId, AgentRunMetrics>;
}

export interface InvariantViolation {
  tick: number;
  code:
    | 'CREDIT_CONSERVATION'
    | 'ITEM_CONSERVATION'
    | 'NEGATIVE_ESCROW'
    | 'CARGO_CAPACITY'
    | 'ATMOSPHERE_BOUNDS'
    | 'POWER_BOUNDS'
    | 'SUIT_BOUNDS'
    | 'OBSERVATION_LEAK';
  message: string;
  magnitude?: number;
}

export interface InvariantReport {
  passed: boolean;
  ticksChecked: number;
  maxCreditError: number;
  maxItemError: number;
  violations: InvariantViolation[];
}

// ---------------------------------------------------------------------------
// Canonical JSONL Trace Records
// ---------------------------------------------------------------------------

export interface AgentMeta {
  agentId: AgentId;
  name: string;
  role: CrewRole;
  homeRoomId: RoomId;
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
      schemaVersion: typeof OUTPOST_SCHEMA_VERSION;
      runId: string;
      createdAt: string;
      config: ScenarioConfig;
      agents: AgentMeta[];
      topology: OutpostTopology;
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
