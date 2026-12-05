export const WIDTH = 48;
export const DEPTH = 24;
export const BEAT = 20;
export const HALF_TICKS = 1200;
export const LIMIT = 2400;

export const TEAM_SIZE = 6;
export const TOTAL_SEATS = 12;
export type TeamSize = 3 | 4 | 6;
export const OVERDRIVE_DURATION_BEATS = 5;
export const POWERUP_SPAWN_BEAT = 6;

export const MAX_RADIO_CHARS = 240;
export const MAX_MEMORY_CHARS = 2048;

export const BEACON_RADIUS = 5;
export const BEACON_MAX_HP = 2;

export const SMOKE_RANGE = 5;
export const SMOKE_RADIUS = 1; // 3x3 cloud (dx, dz in [-1, 1])
export const SMOKE_DURATION_BEATS = 3;
export const SMOKE_SUBTICK = 2;

export const BOLA_RANGE = 4;
export const BOLA_SLOW_SPEED = 2;
export const BOLA_DURATION_BEATS = 1;
export const BOLA_COOLDOWN_BEATS = 6;

export const TAG_COOLDOWN_BEATS = 2;
export const LUNGE_MIN_SUBTICK = 5;

export const RESPAWN_TICKS = BEAT;
export const THROW_RELEASE_SUBTICK = 4;
export const THROW_LAND_SUBTICK = 14;
export const BOLA_SUBTICK = 4;

export type MapFamily = 'twin_bridges' | 'high_ridge' | 'split_islands' | 'broken_river';
export const MAP_FAMILIES: readonly MapFamily[] = [
  'twin_bridges',
  'high_ridge',
  'split_islands',
  'broken_river',
] as const;

export type TileKind = 'grass' | 'plank' | 'void' | 'dirt' | 'rock' | 'home';
export type TileHeight = 0 | 1 | 2;

export interface Tile {
  x: number;
  z: number;
  kind: TileKind;
  height: TileHeight;
  fixedSurface?: boolean;
}

export type Dir = 'N' | 'E' | 'S' | 'W';
export const DIRS_SIDE_0: readonly Dir[] = ['N', 'E', 'S', 'W'] as const;
export const DIRS_SIDE_1: readonly Dir[] = ['S', 'W', 'N', 'E'] as const;

export const DIR_VECTORS: Readonly<Record<Dir, readonly [number, number]>> = {
  N: [0, -1],
  E: [1, 0],
  S: [0, 1],
  W: [-1, 0],
};

export const OPPOSITE_DIR: Readonly<Record<Dir, Dir>> = {
  N: 'S',
  E: 'W',
  S: 'N',
  W: 'E',
};

export type TeamId = 0 | 1;
export const TEAM_NAMES: readonly ['Ember', 'Tide'] = ['Ember', 'Tide'] as const;

export type KitId = 'runner' | 'engineer' | 'interceptor';
export const KIT_IDS: readonly KitId[] = ['runner', 'engineer', 'interceptor'] as const;

export interface KitSpec {
  id: KitId;
  speed: number;
  carrySpeed: number;
  vision: number;
  throwRange: number;
  tagRange: number;
  planks: number;
  demos: number;
  beacons: number;
  smokes: number;
  hasBola: boolean;
  bolaRange: number;
  canDemo: boolean;
}

export const KITS: Readonly<Record<KitId, KitSpec>> = {
  runner: {
    id: 'runner',
    speed: 5,
    carrySpeed: 4,
    vision: 10,
    throwRange: 7,
    tagRange: 1,
    planks: 1,
    demos: 0,
    beacons: 0,
    smokes: 0,
    hasBola: false,
    bolaRange: 0,
    canDemo: false,
  },
  engineer: {
    id: 'engineer',
    speed: 4,
    carrySpeed: 3,
    vision: 8,
    throwRange: 6,
    tagRange: 1,
    planks: 5,
    demos: 4,
    beacons: 2,
    smokes: 2,
    hasBola: false,
    bolaRange: 0,
    canDemo: true,
  },
  interceptor: {
    id: 'interceptor',
    speed: 3,
    carrySpeed: 3,
    vision: 9,
    throwRange: 6,
    tagRange: 2,
    planks: 1,
    demos: 0,
    beacons: 0,
    smokes: 0,
    hasBola: true,
    bolaRange: BOLA_RANGE,
    canDemo: false,
  },
};

export const PURE_PLANK_CAP = 4;
export const PURE_DEMO_CAP = 3;
export const PURE_PLANK_REGEN_BEATS = 5;
export const PURE_DEMO_REGEN_BEATS = 6;

export const PURE_KIT_SPEC: Readonly<KitSpec> = {
  id: 'runner',
  speed: 4,
  carrySpeed: 3,
  vision: 10,
  throwRange: 6,
  tagRange: 1,
  planks: 2,
  demos: 2,
  beacons: 0,
  smokes: 0,
  hasBola: false,
  bolaRange: 0,
  canDemo: true,
};

export const DEFAULT_TEAM_KITS: readonly KitId[] = [
  'runner',
  'runner',
  'engineer',
  'engineer',
  'interceptor',
  'interceptor',
] as const;

export const DEFAULT_TEAM_KITS_3V3: readonly KitId[] = [
  'runner',
  'engineer',
  'interceptor',
] as const;

export const DEFAULT_TEAM_KITS_4V4: readonly KitId[] = [
  'runner',
  'runner',
  'engineer',
  'interceptor',
] as const;

export type SeatCommand =
  | { op: 'wait' }
  | { op: 'look'; dir: Dir }
  | { op: 'go'; x: number; z: number }
  | { op: 'tag'; target: number }
  | { op: 'pass'; target: number }
  | { op: 'throw'; x: number; z: number }
  | { op: 'place'; x: number; z: number }
  | { op: 'demo'; x: number; z: number }
  | { op: 'dig'; x: number; z: number }
  | { op: 'beacon'; x: number; z: number }
  | { op: 'smoke'; x: number; z: number }
  | { op: 'bola'; target: number };

export type CommandOp = SeatCommand['op'];

export interface SeatDecision {
  command: SeatCommand;
  message?: string;
}

export interface TeamDecision {
  seats: Record<number, SeatDecision> | SeatDecision[];
  memory?: unknown;
}

export interface PlayerState {
  id: number;
  team: TeamId;
  side: TeamId;
  kit: KitId;
  x: number;
  z: number;
  y: TileHeight;
  facing: Dir;
  wait: number;
  hp: number;
  maxHp: number;
  overdriveTicks: number;
  planks: number;
  demos: number;
  beacons: number;
  smokes: number;
  bolaCooldown: number;
  tagCooldown: number;
  slowedTicks: number;
  carrying: TeamId | null;
  last: string;
}

export interface Powerup {
  id: number;
  kind: 'overdrive';
  x: number;
  z: number;
  active: boolean;
}

export interface InFlightThrow {
  thrower: number;
  fromX: number;
  fromY: TileHeight;
  fromZ: number;
  toX: number;
  toY: TileHeight;
  toZ: number;
  releaseTick: number;
  landTick: number;
}

export interface FlagState {
  team: TeamId;
  x: number;
  z: number;
  home: [number, number];
  carrier: number | null;
  flight: InFlightThrow | null;
  flightY: number | null;
}

export interface Beacon {
  id: string;
  team: TeamId;
  x: number;
  z: number;
  y: TileHeight;
  hp: number;
  radius: number;
  placedTick: number;
  placedBy: number;
}

export interface SmokeCloud {
  id: string;
  team: TeamId;
  x: number;
  z: number;
  radius: number;
  createdTick: number;
  expiresTick: number;
  createdBy: number;
}

export interface RadioMessage {
  from: number;
  tick: number;
  text: string;
}

export interface MatchEvent {
  tick: number;
  type: string;
  actor?: number;
  team?: TeamId;
  target?: number;
  x?: number;
  z?: number;
  flag?: TeamId;
  result?: string;
  period?: number;
  beaconId?: string;
  smokeId?: string;
}

export interface VerbTelemetry {
  commands: Record<CommandOp, [number, number]>;
  tagsLanded: [number, number];
  steals: [number, number];
  captures: [number, number];
  returns: [number, number];
  drops: [number, number];
  handoffs: [number, number];
  throwsLaunched: [number, number];
  throwsCaught: [number, number];
  throwsIntercepted: [number, number];
  beaconsPlaced: [number, number];
  beaconsSmashed: [number, number];
  smokesThrown: [number, number];
  bolasLanded: [number, number];
  planksPlaced: [number, number];
  planksDemoed: [number, number];
  dirtDug: [number, number];
  radioSent: [number, number];
  faults: [number, number];
  illegalCommands: [number, number];
}

export interface MatchConfig {
  family?: MapFamily;
  teamSize?: TeamSize;
  pureRules?: boolean;
  maxHp?: 1 | 2;
  enablePowerups?: boolean;
  powerupRound?: number;
  stopOnFirstCapture?: boolean;
  halfTicks?: number;
  limit?: number;
  swapSides?: boolean;
  kits?: [readonly KitId[], readonly KitId[]];
  strictOrders?: boolean;
}

export interface ResolvedMatchConfig {
  family: MapFamily;
  teamSize: TeamSize;
  pureRules: boolean;
  maxHp: 1 | 2;
  enablePowerups: boolean;
  powerupRound: number;
  stopOnFirstCapture: boolean;
  halfTicks: number;
  limit: number;
  swapSides: boolean;
  kits: [KitId[], KitId[]];
  strictOrders: boolean;
}

export interface PassLock {
  id: number;
  until: number;
}

export interface MatchState {
  seed: number;
  config: ResolvedMatchConfig;
  tick: number;
  turn: number;
  period: 1 | 2;
  score: [number, number];
  tiles: Tile[];
  players: PlayerState[];
  flags: [FlagState, FlagState];
  beacons: Beacon[];
  smokes: SmokeCloud[];
  powerups: Powerup[];
  flagProgress: [number, number];
  passLocks: [PassLock | null, PassLock | null];
  reenter: [number[], number[]];
  inboxes: [RadioMessage[], RadioMessage[]];
  memories: [string, string];
  nextEntitySeq: number;
  events: MatchEvent[];
  telemetry: VerbTelemetry;
  done: boolean;
}

export interface ObservedPlayer {
  id: number;
  team: TeamId;
  kit: KitId;
  x: number;
  z: number;
  y: TileHeight;
  facing: Dir;
  carrying: TeamId | null;
  slowed: boolean;
  hp: number;
  maxHp: number;
  overdrive: boolean;
}

export interface ObservedFlag {
  team: TeamId;
  x: number;
  z: number;
  home: [number, number];
  carrier: number | null;
  airborne: boolean;
  flightY: number | null;
}

export interface ObservedBeacon {
  id: string;
  team: TeamId;
  x: number;
  z: number;
  y: TileHeight;
  hp: number;
  radius: number;
}

export interface ObservedSmoke {
  id: string;
  team: TeamId;
  x: number;
  z: number;
  radius: number;
  expiresTick: number;
}

export interface SeatSelfObservation extends PlayerState {
  reenter: boolean;
  effectiveSpeed: number;
  visionRange: number;
  kitSpec: KitSpec;
}

export interface SeatObservation {
  tick: number;
  beat: number;
  period: 1 | 2;
  halfTicks: number;
  limit: number;
  timeLeft: number;
  halfTimeLeft: number;
  id: number;
  team: TeamId;
  side: TeamId;
  score: [number, number];
  home: [number, number];
  enemyHome: [number, number];
  self: SeatSelfObservation;
  tiles: Tile[];
  players: ObservedPlayer[];
  flags: ObservedFlag[];
  beacons: ObservedBeacon[];
  smokes: ObservedSmoke[];
  powerups: Powerup[];
  inbox: RadioMessage[];
  memory: unknown;
  options: SeatCommand[];
}

export interface TeamObservation {
  tick: number;
  beat: number;
  period: 1 | 2;
  halfTicks: number;
  limit: number;
  timeLeft: number;
  halfTimeLeft: number;
  team: TeamId;
  side: TeamId;
  score: [number, number];
  home: [number, number];
  enemyHome: [number, number];
  seats: SeatObservation[];
  visibleTiles: Tile[];
  visiblePlayers: ObservedPlayer[];
  visibleFlags: ObservedFlag[];
  visibleBeacons: ObservedBeacon[];
  visibleSmokes: ObservedSmoke[];
  visiblePowerups: Powerup[];
  inbox: RadioMessage[];
  memory: unknown;
}

export interface TileDiff {
  x: number;
  z: number;
  kind: TileKind;
  height: TileHeight;
}

export interface ReplayFrame {
  beat: number;
  tick: number;
  period: 1 | 2;
  score: [number, number];
  players: PlayerState[];
  flags: [FlagState, FlagState];
  beacons: Beacon[];
  smokes: SmokeCloud[];
  powerups: Powerup[];
  tileDiffs: TileDiff[];
  orders: SeatDecision[];
  radio: [RadioMessage[], RadioMessage[]];
  events: MatchEvent[];
  stateHash: string;
}

export interface ReplayRecord {
  version: 'ctf.v2';
  seed: number;
  family: MapFamily;
  config: ResolvedMatchConfig;
  initialTiles: Tile[];
  controllerHashes: [string, string];
  halftimeKits?: [KitId[], KitId[]];
  finalScore: [number, number];
  winner: TeamId | 'draw';
  finalHash: string;
  telemetry: VerbTelemetry;
  frames: ReplayFrame[];
}

export function tileIndex(x: number, z: number): number {
  return z * WIDTH + x;
}

export function isInside(x: number, z: number): boolean {
  return x >= 0 && x < WIDTH && z >= 0 && z < DEPTH;
}

export function manhattan(ax: number, az: number, bx: number, bz: number): number {
  return Math.abs(ax - bx) + Math.abs(az - bz);
}

export function isOnOwnHalf(side: TeamId, x: number): boolean {
  return side === 0 ? x < WIDTH / 2 : x >= WIDTH / 2;
}

export function mirrorCoord(x: number, z: number): [number, number] {
  return [WIDTH - 1 - x, DEPTH - 1 - z];
}
