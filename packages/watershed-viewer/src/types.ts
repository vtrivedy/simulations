export interface Coord {
  x: number;
  y: number;
}

export type TerrainType = 'water' | 'floodplain' | 'meadow' | 'woods' | 'ridge' | 'cliff';
export type AgentId = 'alder' | 'birch' | 'cedar' | 'delta' | 'ember';
export type RadioStatus = 'BASE_MESH' | 'LOCAL_WALKIE' | 'OFF_GRID';
export type ActionState =
  | 'moving'
  | 'trailing'
  | 'building'
  | 'calibrating'
  | 'ready_hold'
  | 'repairing'
  | 'staggered'
  | 'idle';
export type BeaconState = 'dormant' | 'calibrated_offline' | 'online' | 'submerged';

export interface CrossingDef {
  id: string; // X1..X8
  width: 1 | 2; // 1 = Ford, 2 = Main Crossing
  waterTiles: Coord[];
  abutments: [Coord, Coord]; // exact dry bank stance coordinates
}

export interface LandmarkDef {
  id: string;
  name: string;
  x: number;
  y: number;
}

export interface OverlookDef {
  id: string; // V1..V10
  x: number;
  y: number;
}

export interface BeaconDef {
  id: string; // B1..B9, S1..S3
  tier: 1 | 2 | 3;
  x: number;
  y: number;
  basinWave: 0 | 1 | 2;
}

export interface CacheDef {
  id: string; // C1..C3
  x: number;
  y: number;
  initialStock: 4;
}

export interface TraceHeader {
  type: 'header';
  version: 'watershed-1.0';
  seed: number;
  width: number; // 48
  height: number; // 48
  meta: {
    label: string;
    condition: string;
    model?: string;
    orsReferenceScore: number;
  };
  terrain: TerrainType[][];
  basinWave: (0 | 1 | 2)[][];
  base: Coord;
  landmarks: LandmarkDef[];
  crossings: CrossingDef[];
  overlooks: OverlookDef[];
  beacons: BeaconDef[];
  caches: CacheDef[];
}

export interface AgentTickState {
  id: AgentId;
  x: number;
  y: number;
  supply: 0 | 1 | 2;
  intentVerb: string;
  actionState: ActionState;
  inMesh: boolean;
  radioStatus: RadioStatus;
  offgridQueueCount: 0 | 1;
  targetCoord?: Coord;
}

export interface BridgeTickState {
  crossingId: string;
  progress: number;
  maxProgress: 3 | 4;
  built: boolean;
  braced: boolean;
  washedOut: boolean;
}

export interface RelayTickState {
  id: string;
  x: number;
  y: number;
  onRidge: boolean;
  built: boolean;
  progress: number;
  jammed: boolean;
}

export interface DepotTickState {
  id: string;
  x: number;
  y: number;
  stock: number; // 0..6
  built: boolean;
  progress: number;
}

export interface CacheTickState {
  id: string;
  stock: number; // 0..4
}

export interface BeaconTickState {
  id: string;
  state: BeaconState;
  progress: number;
  maxProgress: 3 | 4;
}

export interface RadioEdge {
  from: Coord;
  to: Coord;
  kind: 'mesh' | 'beacon_link' | 'jammed_cut';
}

export interface RadioPulse {
  fromAgent: string;
  toAgents: string[];
  text: string;
}

export interface SyncHold {
  siteId: string;
  siteKind: 'beacon' | 'bridge';
  x: number;
  y: number;
  slots: { slot: 0 | 1; agentId: string }[];
  progress: number;
  maxProgress: 3 | 4;
}

export interface Telegraph {
  kind: 'surge' | 'storm';
  waveOrIndex: number;
  roundsLeft: 0 | 1 | 2;
  corridor?: { axis: 'x' | 'y'; min: number; max: number };
  affectedIds: string[];
}

export interface FogDelta {
  perAgentRevealed: Record<string, number[]>;
  meshMergedAgents: string[];
  meshRevealed: number[];
}

export interface VisualEvent {
  salience: 1 | 2 | 3;
  kind: string;
  caption: string;
  coord?: Coord;
}

export interface TickFrame {
  type: 'tick';
  tick: number; // 0..200
  round: number; // 1..20
  score: number;
  orsPct: number;
  onlineBeacons: number;
  agents: AgentTickState[];
  trailsAdded: Coord[];
  bridges: BridgeTickState[];
  relays: RelayTickState[];
  depots: DepotTickState[];
  caches: CacheTickState[];
  beacons: BeaconTickState[];
  radioEdges: RadioEdge[];
  radioPulses: RadioPulse[];
  syncHolds: SyncHold[];
  telegraphs: Telegraph[];
  fogDelta: FogDelta;
  events: VisualEvent[];
}

export interface RoundDecision {
  agentId: string;
  plan: { verb: string; target?: string }[];
  radio?: string;
  reasoningSummary: string;
  invalidReason?: string;
}

export interface RoundDecisionSnapshot {
  type: 'round_decisions';
  round: number;
  decisions: RoundDecision[];
}

export interface TraceSummary {
  type: 'summary';
  totalScore: number;
  orsReferenceScore: number;
  orsPct: number;
  onlineBeaconsFinal: number;
  uniqueBeaconsActivated: number;
  invalidActionCount: number;
  maxSupplyConservationError: number;
  diagnostics: {
    cartographyEfficiency: number;
    overlapWaste: number;
    roleSpecialization: number;
    syncEfficiency: number;
    meshUptime: number;
    relayLeverage: number;
    crossAgentInfraROI: number;
    hazardResilience: number;
  };
}

export type TraceRecord = TraceHeader | TickFrame | RoundDecisionSnapshot | TraceSummary;

export interface MilestoneMarker {
  tick: number;
  kind: 'beacon' | 'bridge' | 'relay' | 'hazard';
  caption: string;
  coord?: Coord;
}

export interface StoryCaptionEntry {
  tick: number;
  kind: string;
  salience: 1 | 2 | 3;
  caption: string;
  coord?: Coord;
}

export interface RadioLogEntry {
  tick: number;
  round: number;
  fromAgent: string;
  toAgents: string[];
  text: string;
}

export interface LoadedTrace {
  header: TraceHeader;
  frames: TickFrame[];
  decisionsByRound: Map<number, RoundDecision[]>;
  summary?: TraceSummary;
  /** Precomputed cumulative boolean grid (width*height) per frame index */
  trailsAtFrame: Uint8Array[];
  /** Precomputed Base-connected charted fog_mesh (width*height) per frame index */
  fogMeshAtFrame: Uint8Array[];
  /** Precomputed personal knownMap per agent per frame index */
  fogAgentsAtFrame: Record<AgentId, Uint8Array>[];
  /** Wave 1 & Wave 2 surge activation tick (null if static_world / never surged) */
  surgeWave1Tick: number | null;
  surgeWave2Tick: number | null;
  /** Active story caption carried cleanly to every frame index */
  storyAtFrame: StoryCaptionEntry[];
  /** Key timeline milestone markers */
  milestones: MilestoneMarker[];
  /** Full chronological radio log for contextual inspector */
  radioLog: RadioLogEntry[];
}

export type SelectedEntity =
  | { kind: 'agent'; id: AgentId }
  | { kind: 'beacon'; id: string }
  | { kind: 'crossing'; id: string }
  | { kind: 'relay'; id: string }
  | { kind: 'depot'; id: string }
  | { kind: 'cache'; id: string }
  | { kind: 'overlook'; id: string }
  | { kind: 'base'; id: 'BASE' };
