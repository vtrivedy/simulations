/**
 * Canonical types for WATERSHED (`watershed.v1` / `watershed-1.0` trace contract).
 * Matches `docs/watershed-spec.md` Section 11 and `docs/watershed-visual-design.md` Section 7
 * character-for-character.
 */

export interface Coord {
  x: number;
  y: number;
}

export type TerrainType =
  | 'water'
  | 'floodplain'
  | 'meadow'
  | 'woods'
  | 'ridge'
  | 'cliff';

export type RadioStatus = 'BASE_MESH' | 'LOCAL_WALKIE' | 'OFF_GRID';

export type AgentId = 'alder' | 'birch' | 'cedar' | 'delta' | 'ember';

export const AGENT_IDS: readonly AgentId[] = [
  'alder',
  'birch',
  'cedar',
  'delta',
  'ember',
] as const;

export const AGENT_NAMES: Record<AgentId, string> = {
  alder: 'Alder',
  birch: 'Birch',
  cedar: 'Cedar',
  delta: 'Delta',
  ember: 'Ember',
};

export const MAP_WIDTH = 48 as const;
export const MAP_HEIGHT = 48 as const;
export const MAX_ROUNDS = 20 as const;
export const TICKS_PER_ROUND = 10 as const;
export const MAX_TICKS = 200 as const;
export const CARRY_CAP = 2 as const;
export const DEPOT_CAP = 6 as const;
export const CACHE_INITIAL_STOCK = 4 as const;
export const MP_PER_TICK = 2 as const;

export const RADIO_RADIUS_BASE = 10 as const;
export const RADIO_RADIUS_LOW_RELAY = 8 as const;
export const RADIO_RADIUS_RIDGE_RELAY = 12 as const;
export const RADIO_RADIUS_WALKIE = 5 as const;

export const VISION_RADIUS_DEFAULT = 5 as const;
export const VISION_RADIUS_RIDGE = 8 as const;
export const VISION_RADIUS_RELAY = 5 as const;

export const BEACON_RATES: Record<1 | 2 | 3, number> = { 1: 1, 2: 2, 3: 4 };
export const BEACON_BONUSES: Record<1 | 2 | 3, number> = { 1: 80, 2: 200, 3: 450 };
export const BEACON_COSTS: Record<1 | 2 | 3, { agents: 1 | 2; supply: number; duration: 3 | 4 }> = {
  1: { agents: 1, supply: 1, duration: 3 },
  2: { agents: 2, supply: 1, duration: 4 },
  3: { agents: 2, supply: 2, duration: 4 },
};

export const BRIDGE_COSTS: Record<1 | 2, { agents: 1 | 2; supply: number; duration: 3 | 4 }> = {
  1: { agents: 1, supply: 2, duration: 3 },
  2: { agents: 2, supply: 3, duration: 4 },
};

export const RELAY_COST = { agents: 1 as const, supply: 1, duration: 3 as const };
export const DEPOT_COST = { agents: 1 as const, supply: 1, duration: 2 as const };
export const REPAIR_RELAY_DURATION = 2 as const;
export const BRACE_BRIDGE_DURATION = 3 as const;

export type VerbName =
  | 'explore'
  | 'move'
  | 'trail'
  | 'build'
  | 'calibrate'
  | 'supply'
  | 'repair';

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

export type BuildKind = 'relay' | 'depot' | 'bridge';
export type SupplyMode = 'take' | 'drop';

export interface PlanStep {
  verb: VerbName;
  target?: string | [number, number] | Coord;
  kind?: BuildKind;
  mode?: SupplyMode;
  amount?: number;
}

export interface AgentTurnDecision {
  plan: PlanStep[];
  radio?: string;
  reasoningSummary?: string;
}

export interface WatershedConfig {
  seed: number;
  label?: string;
  condition?: string;
  model?: string;
  /** Ablation: disable radio text messages while preserving physical radio mesh & cartography sync. */
  noRadio?: boolean;
  /** Ablation: forbid building Field Depots. */
  noDepots?: boolean;
  /** Ablation: disable Meltwater Surges and Storm Squalls. */
  staticWorld?: boolean;
  /** Optional precomputed ORS denominator for trace metadata (if omitted, computed or filled on export). */
  orsReferenceScore?: number;
}

export interface LandmarkDef {
  id: string;
  name: string;
  x: number;
  y: number;
}

export interface CrossingDef {
  id: string; // X1..X8
  width: 1 | 2;
  waterTiles: Coord[];
  abutments: [Coord, Coord];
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

export interface SurgeScheduleDef {
  wave: 1 | 2;
  round: number; // 8 or 14
  sectorBands: string[];
}

export interface StormCorridor {
  axis: 'x' | 'y';
  min: number;
  max: number;
}

export interface StormScheduleDef {
  id: string; // STORM_1..STORM_3
  index: 1 | 2 | 3;
  telegraphRound: number; // 4, 10, 15
  strikeRound: number; // 6, 12, 17
  corridor: StormCorridor;
}

export interface GeneratedMap {
  seed: number;
  effectiveSubSeed: number;
  width: 48;
  height: 48;
  terrain: TerrainType[][];
  basinWave: (0 | 1 | 2)[][];
  base: Coord;
  landmarks: LandmarkDef[];
  crossings: CrossingDef[];
  overlooks: OverlookDef[];
  beacons: BeaconDef[];
  caches: CacheDef[];
  surges: SurgeScheduleDef[];
  storms: StormScheduleDef[];
}

export interface RadioMessage {
  from: AgentId;
  round: number;
  pos: Coord;
  text: string;
}

export interface KnownEntityMemory {
  beacons: Record<string, {
    id: string;
    tier: 1 | 2 | 3;
    x: number;
    y: number;
    basinWave: 0 | 1 | 2;
    state: BeaconState;
    progress: number;
    maxProgress: 3 | 4;
    seenRound: number;
  }>;
  crossings: Record<string, {
    id: string;
    width: 1 | 2;
    waterTiles: Coord[];
    abutments: [Coord, Coord];
    built: boolean;
    braced: boolean;
    washedOut: boolean;
    progress: number;
    maxProgress: 3 | 4;
    seenRound: number;
  }>;
  overlooks: Record<string, { id: string; x: number; y: number; seenRound: number }>;
  caches: Record<string, { id: string; x: number; y: number; stock: number; seenRound: number }>;
  relays: Record<string, {
    id: string;
    x: number;
    y: number;
    onRidge: boolean;
    built: boolean;
    progress: number;
    jammed: boolean;
    seenRound: number;
  }>;
  depots: Record<string, {
    id: string;
    x: number;
    y: number;
    stock: number;
    built: boolean;
    progress: number;
    seenRound: number;
  }>;
  teammates: Record<AgentId, {
    id: AgentId;
    x: number;
    y: number;
    supply: number;
    lastPlanSummary: string;
    seenRound: number;
  }>;
}

export interface AgentObservation {
  agentId: AgentId;
  round: number;
  tick: number;
  score: number;
  onlineBeacons: number;
  self: {
    x: number;
    y: number;
    terrain: TerrainType;
    onTrail: boolean;
    supply: 0 | 1 | 2;
    staggerTicks: number;
    radioStatus: RadioStatus;
    connectedTeammates: AgentId[];
    offgridQueueCount: 0 | 1;
  };
  lastRoundLog: string[];
  forecast: {
    upcomingSurges: { wave: 1 | 2; round: number; roundsLeft: number; sectorBands: string[] }[];
    activeStormTelegraphs: {
      id: string;
      strikeRound: number;
      roundsLeft: number;
      corridor: StormCorridor;
      affectedKnownRelays: string[];
      affectedKnownUnbracedBridges: string[];
    }[];
  };
  sectorAtlasAscii: string;
  localMapAscii: string;
  knownBeacons: {
    id: string;
    tier: 1 | 2 | 3;
    x: number;
    y: number;
    sector: string;
    state: BeaconState;
    inMesh: boolean;
    meshGapTiles: number;
    basinWave: 0 | 1 | 2;
    progress: number;
    maxProgress: 3 | 4;
    readyAgents: AgentId[];
    estTicks: number | null;
  }[];
  knownCrossings: {
    id: string;
    width: 1 | 2;
    abutments: [Coord, Coord];
    sector: string;
    built: boolean;
    braced: boolean;
    washedOut: boolean;
    stormWarn: boolean;
    progress: number;
    maxProgress: 3 | 4;
    readyAgents: AgentId[];
    estTicks: number | null;
  }[];
  knownOverlooks: {
    id: string;
    x: number;
    y: number;
    sector: string;
    hasRelay: boolean;
    estTicks: number | null;
  }[];
  knownRelays: {
    id: string;
    x: number;
    y: number;
    radius: 8 | 12;
    built: boolean;
    jammed: boolean;
    inBaseMesh: boolean;
    stormWarn: boolean;
    estTicks: number | null;
  }[];
  knownDepots: {
    id: string;
    x: number;
    y: number;
    stock: number;
    built: boolean;
    estTicks: number | null;
  }[];
  knownCaches: {
    id: string;
    x: number;
    y: number;
    stock: number;
    estTicks: number | null;
  }[];
  teammates: {
    id: AgentId;
    x: number;
    y: number;
    sector: string;
    inRadio: boolean;
    ageRounds: number;
    supply: number;
    lastPlanSummary: string;
  }[];
  recentRadio: RadioMessage[];
  /** Compact formatted prompt string (<3k tokens worst-case at R15). */
  promptText: string;
  /** Known tile boolean mask (48x48 flat length 2304) strictly for this agent — zero unseen data. */
  knownMask: Uint8Array;
  /** Terrain strictly on known tiles (null on unseen tiles). */
  knownTerrain: (TerrainType | null)[];
  /** Trail mask strictly on known tiles. */
  knownTrails: Uint8Array;
}

// ============================================================================
// First-Class Deterministic Trace Contract (`watershed-1.0`)
// ============================================================================

export interface TraceHeader {
  type: 'header';
  version: 'watershed-1.0';
  seed: number;
  width: 48;
  height: 48;
  meta: {
    label: string;
    condition: string;
    model?: string;
    orsReferenceScore: number;
  };
  terrain: TerrainType[][];
  basinWave: (0 | 1 | 2)[][];
  base: Coord;
  landmarks: { id: string; name: string; x: number; y: number }[];
  crossings: {
    id: string;
    width: 1 | 2;
    waterTiles: Coord[];
    abutments: [Coord, Coord];
  }[];
  overlooks: { id: string; x: number; y: number }[];
  beacons: { id: string; tier: 1 | 2 | 3; x: number; y: number; basinWave: 0 | 1 | 2 }[];
  caches: { id: string; x: number; y: number; initialStock: 4 }[];
}

export interface TickFrame {
  type: 'tick';
  tick: number; // 0..200
  round: number; // 1..20
  score: number;
  orsPct: number;
  onlineBeacons: number; // 0..12
  agents: {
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
  }[];
  trailsAdded: Coord[];
  bridges: {
    crossingId: string;
    progress: number;
    maxProgress: 3 | 4;
    built: boolean;
    braced: boolean;
    washedOut: boolean;
  }[];
  relays: {
    id: string;
    x: number;
    y: number;
    onRidge: boolean;
    built: boolean;
    progress: number;
    jammed: boolean;
  }[];
  depots: {
    id: string;
    x: number;
    y: number;
    stock: number;
    built: boolean;
    progress: number;
  }[];
  caches: { id: string; stock: number }[];
  beacons: {
    id: string;
    state: BeaconState;
    progress: number;
    maxProgress: 3 | 4;
  }[];
  radioEdges: { from: Coord; to: Coord; kind: 'mesh' | 'beacon_link' | 'jammed_cut' }[];
  radioPulses: { fromAgent: string; toAgents: string[]; text: string }[];
  syncHolds: {
    siteId: string;
    siteKind: 'beacon' | 'bridge';
    x: number;
    y: number;
    slots: { slot: 0 | 1; agentId: string }[];
    progress: number;
    maxProgress: 3 | 4;
  }[];
  telegraphs: {
    kind: 'surge' | 'storm';
    waveOrIndex: number;
    roundsLeft: 0 | 1 | 2;
    corridor?: StormCorridor;
    affectedIds: string[];
  }[];
  fogDelta: {
    perAgentRevealed: Record<string, number[]>;
    meshMergedAgents: string[];
    meshRevealed: number[];
  };
  events: {
    salience: 1 | 2 | 3;
    kind: string;
    caption: string;
    coord?: Coord;
  }[];
}

export interface RoundDecisionSnapshot {
  type: 'round_decisions';
  round: number;
  decisions: {
    agentId: string;
    plan: { verb: string; target?: string }[];
    radio?: string;
    reasoningSummary: string;
    invalidReason?: string;
  }[];
}

export interface TeamworkDiagnostics {
  cartographyEfficiency: number;
  overlapWaste: number;
  roleSpecialization: number;
  syncEfficiency: number;
  meshUptime: number;
  relayLeverage: number;
  crossAgentInfraROI: number;
  hazardResilience: number;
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
  diagnostics: TeamworkDiagnostics;
}

export type TraceRecord = TraceHeader | TickFrame | RoundDecisionSnapshot | TraceSummary;

export interface PolicyContext {
  round: number;
  observations: Record<AgentId, AgentObservation>;
  /** Provided ONLY to `omniscient_ref` policy; undefined for all fair decentralized policies & LLMs! */
  omniscientState?: OmniscientSnapshot;
}

export interface OmniscientSnapshot {
  map: GeneratedMap;
  tick: number;
  round: number;
  trails: Uint8Array;
  agents: Record<AgentId, { x: number; y: number; supply: 0 | 1 | 2; staggerTicks: number }>;
  bridges: Record<string, { built: boolean; braced: boolean; washedOut: boolean; progress: number }>;
  relays: { id: string; x: number; y: number; onRidge: boolean; built: boolean; jammed: boolean }[];
  depots: { id: string; x: number; y: number; stock: number; built: boolean }[];
  caches: Record<string, { x: number; y: number; stock: number }>;
  beacons: Record<string, { state: BeaconState; calibrated: boolean; progress: number; tier: 1 | 2 | 3; x: number; y: number; basinWave: 0 | 1 | 2 }>;
  activeStormCorridors: StormCorridor[];
}

export interface TeamPolicy {
  name: string;
  isOmniscient?: boolean;
  decideRound(ctx: PolicyContext): Record<AgentId, AgentTurnDecision>;
}
