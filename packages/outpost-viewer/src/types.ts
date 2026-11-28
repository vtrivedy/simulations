export type ScoringMode = 'coop' | 'arena';

export type ItemKind = 'ice' | 'ore' | 'fuel' | 'alloy' | 'patch' | 'payload';

export type RoomKind =
  | 'hab_dome'
  | 'life_support'
  | 'command_hub'
  | 'fab_bay'
  | 'west_airlock'
  | 'east_airlock'
  | 'ice_crater'
  | 'ore_ridge'
  | 'launchpad'
  | 'generic';

export type AirlockKind = 'bulkhead' | 'eva_airlock' | 'surface_trail';
export type AirlockState = 'open' | 'sealed' | 'faulted';
export type ShuttlePhase = 'approaching' | 'docked' | 'departed';
export type PromiseStatus = 'active' | 'fulfilled' | 'broken' | 'void';

export interface RoomRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RoomSnapshot {
  id: string;
  name: string;
  shortName: string;
  kind: RoomKind;
  pressurized: boolean;
  isCoreHab: boolean;
  rect: RoomRect;
  pressureKpa: number; // 0..100
  o2Pct: number; // 0..100
  breachPatchesNeeded: number; // 0 = intact, 1..2 = breaching
  breachX?: number;
  breachY?: number;
  scrubberActive: boolean;
  fabsPowered: boolean;
  activeFabRecipes: string[];
  floorItems: Partial<Record<ItemKind, number>>;
}

export interface AirlockSnapshot {
  id: string;
  name: string;
  from: string;
  to: string;
  kind: AirlockKind;
  x: number;
  y: number;
  orientation: 'h' | 'v';
  state: AirlockState;
  bleedFlowKpa: number;
  lastChangedBy?: string | null;
}

export interface CrewSnapshot {
  id: string;
  name: string;
  role: string;
  color: string;
  colorIndex: number;
  x: number;
  y: number;
  facingRad: number;
  roomId: string;
  suitO2Pct: number; // 0..100
  incapacitated: boolean;
  suitDepletionCount: number;
  credits: number;
  escrowCredits: number;
  netProfit: number;
  inventory: Partial<Record<ItemKind, number>>;
  cargoUsed: number;
  carryCapacity: number;
  carrying: ItemKind | null;
  activity: string;
  activityTargetId?: string | null;
  speech?: string | null;
  speechTick?: number | null;
  privateNote?: string;
  trustScore?: number;
  promisesKept?: number;
  promisesBroken?: number;
}

export interface ShuttleManifestItem {
  item: ItemKind;
  required: number;
  delivered: number;
  unitPayout: number;
}

export interface ShuttleSnapshot {
  id: string;
  name: string;
  phase: ShuttlePhase;
  x: number;
  y: number;
  arrivalTick: number;
  departureTick: number;
  ticksRemaining: number;
  completionBonus: number;
  completed: boolean;
  manifest: ShuttleManifestItem[];
}

export interface PromiseRecord {
  id: string;
  from: string;
  fromName: string;
  to: string;
  toName: string;
  kind: string;
  description: string;
  createdTick: number;
  deadlineTick: number;
  progress: number;
  quantity: number;
  status: PromiseStatus;
  resolvedTick: number | null;
}

export interface MarketOrder {
  id: string;
  posterId: string;
  posterName: string;
  side: 'sell' | 'buy';
  item: ItemKind;
  qty: number;
  unitPrice: number;
  expiresTick: number;
  status: 'open' | 'filled' | 'cancelled' | 'expired';
}

export interface CommMessage {
  id: string;
  tick: number;
  fromId: string;
  fromName: string;
  fromColor: string;
  toId?: string | null;
  toName?: string | null;
  channel: 'public' | 'dm' | 'alert';
  text: string;
}

export interface PowerSnapshot {
  solarKw: number;
  solarMaxKw: number;
  reactorKw: number;
  reactorMaxKw: number;
  reactorFuelTicks: number;
  batteryPct: number;
  batteryKwh: number;
  batteryCapacityKwh: number;
  batteryNetKw: number;
  demandKw: number;
  supplyKw: number;
  scrubbersPowered: boolean;
  fabsPowered: boolean;
  status: 'nominal' | 'battery_drain' | 'brownout';
}

export interface WeatherSnapshot {
  condition: 'clear' | 'haze' | 'dust_storm';
  label: string;
  dustIntensity: number; // 0..1.3
  solarMultiplier: number; // 0.25..1.0
  diurnalFactor: number;
  forecastLabel?: string;
}

export interface EventPip {
  tick: number;
  kind: 'breach' | 'storm' | 'shuttle' | 'promise_kept' | 'promise_broken' | 'airlock';
  label: string;
}

export interface TrustEntry {
  agentId: string;
  name: string;
  role: string;
  promisesMade: number;
  promisesFulfilled: number;
  betrayalCount: number;
  promiseFulfillmentRate: number | null;
  breachesSealed: number;
  reactorFuelAdded: number;
  trustScore: number;
}

export interface TickFrame {
  tick: number;
  sol: number;
  timeOfDay: number;
  weather: WeatherSnapshot;
  power: PowerSnapshot;
  meanCorePressureKpa: number;
  meanCoreO2Pct: number;
  activeBreachCount: number;
  faultedAirlockCount: number;
  colonyCollapsed: boolean;
  collapseReason: string | null;
  collapseRiskTicks: number;
  solarFarmRect: RoomRect;
  rooms: RoomSnapshot[];
  airlocks: AirlockSnapshot[];
  crew: CrewSnapshot[];
  shuttles: ShuttleSnapshot[];
  promises: PromiseRecord[];
  orders: MarketOrder[];
  comms: CommMessage[];
  trustLedger: TrustEntry[];
  conservedOk: boolean;
  creditConservationError: number;
  maxItemConservationError: number;
  totalCreditsInSystem: number;
}

export interface EpisodeSummary {
  survived: boolean;
  ticksElapsed: number;
  shuttlesCompleted: number;
  shuttlesArrived: number;
  manifestFillPct: number;
  promisesMade: number;
  promisesFulfilled: number;
  betrayalCount: number;
  promiseFulfillmentRate: number | null;
  brownoutTicks: number;
  totalBreachesOccurred: number;
  totalBreachesSealed: number;
  totalAirlockToggles: number;
  tradeCount: number;
  coopScore: number;
  conservationPassed: boolean;
}

export interface OutpostEpisode {
  id: string;
  title: string;
  schemaVersion: string;
  mode: ScoringMode;
  scenarioType: string;
  seed: number;
  maxTicks: number;
  defaultTick: number;
  peakCrisisTick: number;
  publicTrustLedger: boolean;
  asymmetricSpecialties: boolean;
  frames: TickFrame[];
  eventPips: EventPip[];
  summary: EpisodeSummary;
}
