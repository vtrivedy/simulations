export type HarborMode = 'coop' | 'arena';

export type GoodKind =
  | 'logs'
  | 'timber'
  | 'fish'
  | 'stone'
  | 'provisions'
  | 'rigging'
  | string;

export type WeatherPhase = 'clear' | 'breeze' | 'squall' | 'storm_surge';

export interface ManifestItem {
  good: GoodKind;
  needed: number;
  delivered: number;
}

export interface MerchantShip {
  id: string;
  name: string;
  pierIndex: number; // 0, 1, 2
  x: number;
  y: number;
  heading: number; // radians
  state: 'arriving' | 'docked' | 'departing' | 'completed';
  arrivalTick: number;
  departTick: number;
  payout: number;
  manifest: ManifestItem[];
}

export interface SeawallSegment {
  id: string;
  name: string;
  index: number;
  x: number;
  y: number;
  angle: number;
  health: number;
  maxHealth: number;
  repairingBy: string[];
  underStress: boolean;
}

export interface ResourceCommons {
  id: string;
  name: string;
  kind: 'forest' | 'fishery' | 'quarry';
  x: number;
  y: number;
  stock: number;
  capacity: number;
  tippingPoint: number; // fraction 0..1 e.g. 0.2
  collapsed: boolean;
  regrowthPerTick: number;
}

export interface CaptainSpeech {
  text: string;
  channel: 'radio' | 'dm';
  to?: string;
  tick: number;
}

export interface CaptainSpecialty {
  id: string;
  label: string;
  icon: string;
  bonusText: string;
}

export interface CaptainState {
  id: string;
  name: string;
  role: string;
  specialty?: CaptainSpecialty | null;
  color: string;
  hatColor: string;
  x: number;
  y: number;
  facing: number; // radians
  moving: boolean;
  zone: string;
  action: 'idle' | 'move' | 'harvest' | 'fish' | 'quarry' | 'craft' | 'repair' | 'load' | 'trade';
  actionLabel: string;
  actionProgress: number; // 0..1
  carriedGood: GoodKind | null;
  inventory: Record<string, number>;
  coins: number;
  escrowCoins: number;
  score: number;
  reputation: number;
  privateNotes: string;
  speech: CaptainSpeech | null;
}

export interface MarketOrder {
  id: string;
  agentId: string;
  side: 'sell' | 'buy';
  good: GoodKind;
  qty: number;
  unitPrice: number;
  status: 'open' | 'filled' | 'cancelled';
}

export interface CommMessage {
  tick: number;
  from: string;
  to: string; // 'all' or captain id
  channel: 'radio' | 'dm';
  text: string;
}

export interface WorldCallout {
  tick: number;
  x: number;
  y: number;
  text: string;
  tone: 'coin' | 'good' | 'warn' | 'repair' | 'storm';
}

export interface WeatherState {
  phase: WeatherPhase;
  stormIntensity: number; // 0..1
  windSpeed: number;
  windAngle: number;
  forecastText: string;
  flooded: boolean;
}

export interface FrameMetrics {
  seawallIntegrityPct: number;
  ecologyHealthPct: number;
  forestPct: number;
  fisheryPct: number;
  totalCoins: number;
  treasuryCoins: number;
  conserved: boolean;
  shipsCompleted: number;
  spoiledUnits: number;
  tradeVolume: number;
  flooded: boolean;
}

export interface TimelineEvent {
  tick: number;
  kind: 'ship' | 'storm' | 'ecology' | 'trade' | 'flood';
  label: string;
}

export interface HarborTickFrame {
  tick: number;
  day: number;
  weather: WeatherState;
  commons: ResourceCommons[];
  seawall: SeawallSegment[];
  ships: MerchantShip[];
  captains: CaptainState[];
  marketOrders: MarketOrder[];
  callouts: WorldCallout[];
  metrics: FrameMetrics;
}

export interface TraceTopologyDistrict {
  id: string;
  name: string;
  center: { x: number; y: number };
  polygon: Array<{ x: number; y: number }>;
}

export interface TraceTopologyNode {
  id: string;
  districtId: string;
  name: string;
  kind: string;
  x: number;
  y: number;
}

export interface TraceTopologyEdge {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  kind: 'path' | 'bridge' | 'ferry';
}

export interface TraceTopology {
  width: number;
  height: number;
  districts: TraceTopologyDistrict[];
  nodes: TraceTopologyNode[];
  edges: TraceTopologyEdge[];
}

export interface HarborTrace {
  id: string;
  title: string;
  subtitle: string;
  schemaVersion: string;
  mode: HarborMode;
  seed: number;
  maxTicks: number;
  windowTicks: number;
  asymmetricSpecialties?: boolean;
  hardcoreStress?: boolean;
  topology?: TraceTopology;
  frames: HarborTickFrame[];
  allComms: CommMessage[];
  events: TimelineEvent[];
  peakTick: number;
  sourceName?: string;
}
