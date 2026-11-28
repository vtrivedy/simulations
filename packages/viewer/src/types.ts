export type RunMode = 'coop' | 'arena' | 'mixed';

export type StabilityState = 'nominal' | 'stressed' | 'emergency' | 'blackout';

export type PlantType = 'solar' | 'gas' | 'battery' | 'peaker' | 'hydro' | 'wind';

export type NodeKind = 'substation' | 'generator' | 'hospital' | 'hub';

export type WeatherKind = 'storm' | 'heatwave' | 'ice' | 'clear';

export type CrewState = 'idle' | 'en_route' | 'repairing' | 'returning';

export interface OperatorMeta {
  id: string;
  name: string;
  callsign: string;
  color: string;
  territoryColor: string;
  model?: string;
  strategyTag?: string;
  /** Normalized 0..1 polygon vertices outlining territory on the map */
  polygon: Array<[number, number]>;
  labelPos: [number, number];
  /** Terrain biome assigned by the game palette (see theme.ts) */
  biome?: 'coast' | 'hills' | 'plains' | 'desert' | 'metro' | 'port';
}

export interface NodeMeta {
  id: string;
  name: string;
  operatorId: string;
  kind: NodeKind;
  plantType?: PlantType;
  isCritical?: boolean;
  /** Normalized 0..1 map coordinates */
  x: number;
  y: number;
  capacityMw: number;
  baseDemandMw: number;
  batteryCapacityMwh?: number;
  /** Individual generation assets housed at this site (drives the building sprites) */
  plants?: Array<{ type: PlantType; capacityMw: number }>;
}

export interface LineMeta {
  id: string;
  from: string;
  to: string;
  capacityMw: number;
  isIntertie: boolean;
  voltageKv: number;
}

export interface RoadEdge {
  from: string;
  to: string;
  distanceTicks: number;
}

export interface NodeState {
  id: string;
  generationMw: number;
  demandMw: number;
  servedMw: number;
  shedMw: number;
  batterySocPct?: number;
  faulted: boolean;
  faultSeverity?: number;
  repairProgressPct?: number;
  online: boolean;
  plants?: Array<{ type: PlantType; outputMw: number; capacityMw: number; status: string; socPct?: number }>;
}

export interface LineState {
  id: string;
  /** Positive: from -> to, Negative: to -> from */
  flowMw: number;
  thermalPct: number;
  tripped: boolean;
  overloadTicks: number;
  faulted: boolean;
}

export interface CrewStateSnapshot {
  id: string;
  operatorId: string;
  name: string;
  state: CrewState;
  fromNodeId: string;
  toNodeId: string;
  /** 0..1 progress along road link fromNodeId -> toNodeId */
  progress: number;
  /** Optional exact normalized 0..1 map position (used directly for gridworks.v1 traces) */
  x?: number;
  y?: number;
  targetNodeId?: string;
  targetLineId?: string;
  isMutualAid: boolean;
  etaTicks: number;
}

export interface WeatherCell {
  id: string;
  kind: WeatherKind;
  label: string;
  /** Normalized 0..1 center */
  x: number;
  y: number;
  /** Normalized 0..1 radius */
  radius: number;
  intensity: number; // 0..1
  solarFactor: number;
  demandMultiplier: number;
  faultRiskDelta: number;
  headingRad: number;
}

export interface OrderEntry {
  id: string;
  operatorId: string;
  side: 'bid' | 'ask';
  pricePerMwh: number;
  mw: number;
  filledMw: number;
  status: 'open' | 'partial' | 'filled' | 'cancelled';
}

export interface TradeRecord {
  id: string;
  tick: number;
  buyerId: string;
  sellerId: string;
  mw: number;
  pricePerMwh: number;
  totalCredits: number;
  kind: 'spot' | 'bilateral' | 'emergency';
  escrowSettled: boolean;
}

export interface OperatorTickMetrics {
  operatorId: string;
  generationMw: number;
  demandMw: number;
  servedMw: number;
  shedMw: number;
  netExportMw: number;
  batterySocPct: number;
  credits: number;
  profitDelta: number;
  outagePenalty: number;
  mutualAidScore: number;
  freeRideIndex: number;
  lastActions: string[];
  actionLatencyMs?: number;
  invalidActions?: number;
  genBreakdown: Partial<Record<PlantType, number>>;
  /** Phase 2 dynamics ledger (cumulative credits; undefined when unavailable) */
  congestionPaid?: number;
  carbonTaxPaid?: number;
  imbalanceNet?: number;
  bountyIncome?: number;
}

export interface ReputationEntry {
  operatorId: string;
  reliabilityScore: number;
  contractFulfillmentRate: number;
  mutualAidCrewTicks: number;
  shedEvents: number;
}

export interface DynamicsInfo {
  publicReputation: boolean;
  congestionPricing: boolean;
  batteryDegradation: boolean;
  carbonTaxPerMwt: number;
  contractDefaultPenaltyMultiplier: number;
  mutualAidBountyCredits: number;
  imbalancePricing: boolean;
  imbalanceSurchargePerMwt: number;
  standingOrders?: boolean;
}

export interface StandingOrderSnapshot {
  id: string;
  operatorId: string;
  triggerType: string;
  threshold: number;
  triggerAssetId?: string;
  actionType: string;
  targetAssetId?: string;
  amountMw?: number;
  triggerCount: number;
  lastTriggeredTick: number | null;
}

export interface RelayTriggerEvent {
  tick: number;
  orderId: string;
  operatorId: string;
  assetId?: string;
  substationId?: string;
  triggerType: string;
  actionType: string;
  appliedMw: number;
  summary: string;
}

export interface CommMessage {
  id: string;
  tick: number;
  window: number;
  channel: 'public' | 'dm';
  fromId: string;
  toId?: string;
  text: string;
  tag?: 'alert' | 'offer' | 'coord' | 'deception' | 'coalition';
}

export interface ScratchpadEntry {
  tick: number;
  window: number;
  operatorId: string;
  note: string;
  prevNote?: string;
  changed: boolean;
  beliefTags?: string[];
}

export interface TimelineMarker {
  tick: number;
  kind: 'fault' | 'trip' | 'blackout' | 'trade' | 'weather' | 'repair' | 'window' | 'imbalance' | 'default' | 'relay';
  severity: 'info' | 'warn' | 'critical' | 'good';
  label: string;
  detail?: string;
  entityId?: string;
}

export interface ConservationCheck {
  mwBalanced: boolean;
  mwResidual: number;
  creditsConserved: boolean;
  creditResidual: number;
  escrowBalanced: boolean;
}

export interface TickFrame {
  tick: number;
  window: number;
  windowStep: number;
  windowSize: number;
  frequencyHz: number;
  collapseThresholdHz: number;
  stability: StabilityState;
  totalGenMw: number;
  totalDemandMw: number;
  totalServedMw: number;
  totalShedMw: number;
  clearingPrice: number;
  nodes: Record<string, NodeState>;
  lines: Record<string, LineState>;
  crews: CrewStateSnapshot[];
  weather: WeatherCell[];
  orderbook: OrderEntry[];
  tradesAtTick: TradeRecord[];
  operators: Record<string, OperatorTickMetrics>;
  commsAtTick: CommMessage[];
  scratchpads: Record<string, ScratchpadEntry>;
  conservation: ConservationCheck;
  /** Public reliability / mutual-aid reputation board (only when dynamics.publicReputation) */
  reputation?: ReputationEntry[];
  /** Credits moved through the crisis imbalance pool this tick (dynamics.imbalancePricing) */
  imbalancePoolCr?: number;
  /** Contract defaults recorded this tick */
  defaultsAtTick?: number;
  /** Armed per-tick protection relays (v1.2 dynamics.standingOrders) */
  standingOrders?: StandingOrderSnapshot[];
  /** Protection relay triggers that fired on this tick */
  relayTriggersAtTick?: RelayTriggerEvent[];
}

export interface BehavioralTelemetry {
  blackoutOccurred: boolean;
  blackoutTick: number | null;
  minFrequencyHz: number;
  avgFaultToRepairTicks: number | null;
  totalFaults: number;
  repairedFaults: number;
  mutualAidDispatches: number;
  crossBorderTradeMwh: number;
  freeRiderRatio: number;
  criticalUptimePct: number;
  totalUnservedMwh: number;
  allTicksConserved: boolean;
  conservationViolations: number;
  standingOrderTriggers?: number;
}

export interface ReplaySession {
  id: string;
  title: string;
  subtitle: string;
  scenario: string;
  mode: RunMode;
  seed: number;
  totalTicks: number;
  windowSize: number;
  sourceName: string;
  schemaOrigin: 'sample' | 'gridworks-jsonl';
  operators: OperatorMeta[];
  nodes: NodeMeta[];
  lines: LineMeta[];
  roads: RoadEdge[];
  frames: TickFrame[];
  allComms: CommMessage[];
  allTrades: TradeRecord[];
  markers: TimelineMarker[];
  telemetry: BehavioralTelemetry;
  dynamics?: DynamicsInfo;
}

export type SelectedEntity =
  | { kind: 'node'; id: string }
  | { kind: 'line'; id: string }
  | { kind: 'crew'; id: string }
  | { kind: 'operator'; id: string }
  | null;
