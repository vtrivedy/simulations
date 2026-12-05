export const WIDTH = 48;
export const DEPTH = 24;
export const BEAT = 20;
export const HALF_TICKS = 1200;
export const LIMIT = 2400;
export const TEAM_SIZE = 6;
export const TOTAL_SEATS = 12;
export const BEACON_RADIUS = 5;
export const SMOKE_RADIUS = 1;
export const SMOKE_DURATION_BEATS = 3;

export type MapFamily = 'twin_bridges' | 'high_ridge' | 'split_islands' | 'broken_river';
export type TileKind = 'grass' | 'plank' | 'void' | 'dirt' | 'rock' | 'home';
export type TileHeight = 0 | 1 | 2;
export type Dir = 'N' | 'E' | 'S' | 'W';
export type TeamId = 0 | 1;
export type KitId = 'runner' | 'engineer' | 'interceptor';

export const TEAM_NAMES: readonly ['Ember', 'Tide'] = ['Ember', 'Tide'] as const;

export const DIR_VECTORS: Readonly<Record<Dir, readonly [number, number]>> = {
  N: [0, -1],
  E: [1, 0],
  S: [0, 1],
  W: [-1, 0],
};

export interface KitSpec {
  id: KitId;
  short: 'R' | 'E' | 'I';
  label: string;
  speed: number;
  carrySpeed: number;
  vision: number;
  throwRange: number;
  tagRange: number;
}

export const KITS: Readonly<Record<KitId, KitSpec>> = {
  runner: {
    id: 'runner',
    short: 'R',
    label: 'Runner',
    speed: 5,
    carrySpeed: 4,
    vision: 10,
    throwRange: 7,
    tagRange: 1,
  },
  engineer: {
    id: 'engineer',
    short: 'E',
    label: 'Engineer',
    speed: 4,
    carrySpeed: 3,
    vision: 8,
    throwRange: 6,
    tagRange: 1,
  },
  interceptor: {
    id: 'interceptor',
    short: 'I',
    label: 'Interceptor',
    speed: 3,
    carrySpeed: 3,
    vision: 9,
    throwRange: 6,
    tagRange: 2,
  },
};

export interface Tile {
  x: number;
  z: number;
  kind: TileKind;
  height: TileHeight;
  fixedSurface?: boolean;
}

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
  planks: number;
  beacons: number;
  smokes: number;
  bolaCooldown: number;
  slowedTicks: number;
  hp?: number;
  maxHp?: number;
  overdriveTicks?: number;
  carrying: TeamId | null;
  last: string;
}

export interface PowerupState {
  id?: string;
  kind?: string;
  x: number;
  z: number;
  y?: TileHeight;
  active?: boolean;
  claimed?: boolean;
  respawnTick?: number;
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
  round?: number;
  winner?: TeamId | 'draw';
  seriesScore?: [number, number];
  beaconId?: string;
  smokeId?: string;
  powerupId?: string;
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

export interface ResolvedMatchConfig {
  family: MapFamily;
  halfTicks: number;
  limit: number;
  swapSides: boolean;
  kits: [KitId[], KitId[]];
  strictOrders: boolean;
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
  round?: number;
  score: [number, number];
  seriesScore?: [number, number];
  players: PlayerState[];
  flags: [FlagState, FlagState];
  beacons: Beacon[];
  smokes: SmokeCloud[];
  powerups?: PowerupState[];
  tileDiffs: TileDiff[];
  orders: SeatDecision[];
  radio: [RadioMessage[], RadioMessage[]];
  events: MatchEvent[];
  stateHash: string;
}

export interface PlanArrow {
  seatId: number;
  kit?: KitId;
  label?: string;
  points: Array<[number, number]>;
}

export interface RoundPlan {
  beat: number;
  round?: number;
  team: TeamId;
  arrows: PlanArrow[];
}

export interface CoachIntervention {
  beat: number;
  team: TeamId;
  kind: 'kickoff_draft' | 'directive' | 'halftime_swap' | 'halftime_patch' | 'fork_intervention' | string;
  title: string;
  summary: string;
  directive?: string | null;
  rationale?: string | null;
  patchApplied?: boolean;
  rolledBack?: boolean;
  rollbackReason?: string | null;
  kitBefore?: KitId[];
  kitAfter?: KitId[];
  diff?: string;
  planArrows?: PlanArrow[];
}

export interface CoachEvent {
  index: number;
  team: TeamId;
  beat: number;
  tick: number;
  period: 1 | 2;
  round?: number;
  trigger: 'kickoff' | 'post_goal' | 'halftime' | 'timeout' | 'round_start' | string;
  coachId: string;
  directive: string | null;
  rationale: string | null;
  kitsBefore: KitId[];
  kitsAfter: KitId[];
  kitsChanged: boolean;
  patchAttempted: boolean;
  patchApplied: boolean;
  rolledBack: boolean;
  rollbackReason: string | null;
  codeHashBefore: string;
  codeHashAfter: string;
  codeDiff: string | null;
  planArrows?: PlanArrow[];
}

export interface CoachSummary {
  coachedTeam: TeamId;
  coachId: string;
  interventions: number;
  patchesApplied: number;
  rollbacks: number;
  kitSwaps: number;
}

export interface CoachMetadata {
  mode?: string;
  emberCoach?: string;
  tideCoach?: string;
  summary?: CoachSummary;
  kickoffDraft?: {
    beat: number;
    emberKits: KitId[];
    tideKits: KitId[];
    emberNote?: string;
    tideNote?: string;
  };
  interventions?: CoachIntervention[];
}

export interface ForkMetadata {
  parentLabel?: string;
  forkBeat: number;
  hypothesis?: string;
}

export interface ReplayRecordMeta {
  teamModels?: [string, string];
  format?: string;
  bestOf?: number;
  [key: string]: unknown;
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
  seriesScore?: [number, number];
  winner: TeamId | 'draw';
  finalHash: string;
  telemetry: VerbTelemetry;
  frames: ReplayFrame[];
  label?: string;
  teamModels?: [string, string];
  meta?: ReplayRecordMeta;
  roundPlans?: RoundPlan[];
  coach?: CoachMetadata;
  coachEvents?: CoachEvent[];
  coachSummary?: CoachSummary;
  forkMeta?: ForkMetadata;
}

export type CameraMode = 'broadcast3d' | 'tactical2d';
export type PerspectiveMode = 'all' | 'ember' | 'tide' | 'seat';
export type DrawerTab = 'feed' | 'stats' | 'coach';

export interface OverlayState {
  visionCones: boolean;
  radioArcs: boolean;
  passBolaArcs: boolean;
  carrierHeatmap: boolean;
  gridCoords: boolean;
}

export interface VisualThrowArc {
  beat: number;
  thrower: number;
  team: TeamId;
  flag: TeamId;
  fromX: number;
  fromY: number;
  fromZ: number;
  toX: number;
  toY: number;
  toZ: number;
  outcome: 'catch' | 'intercept' | 'loose' | 'void' | 'flight';
  catcher?: number;
}

export interface VisualBolaArc {
  beat: number;
  actor: number;
  target: number;
  team: TeamId;
  fromX: number;
  fromY: number;
  fromZ: number;
  toX: number;
  toY: number;
  toZ: number;
}

export interface ActionVfxEvent {
  beat: number;
  kind: 'place' | 'demo' | 'tag' | 'steal' | 'capture' | 'shield_break' | 'powerup_claim';
  team: TeamId;
  actor?: number;
  target?: number;
  flag?: TeamId;
  x: number;
  z: number;
  spawnX?: number;
  spawnZ?: number;
  scoreAfter?: [number, number];
}

export interface BroadcastBanner {
  beat: number;
  duration: number;
  kind: 'goal' | 'round_win' | 'coach_patch' | 'halftime_swap' | 'halftime';
  team?: TeamId;
  title: string;
  subtitle: string;
}

export interface ActiveDirectives {
  hasCoach: boolean;
  ember: string;
  tide: string;
  emberPatched: boolean;
  tidePatched: boolean;
}

export interface TimelineTick {
  beat: number;
  kind: 'goal' | 'throw' | 'bridge' | 'halftime' | 'coach' | 'fork';
  team?: TeamId;
  label: string;
}

export function tileIndex(x: number, z: number): number {
  return z * WIDTH + x;
}

export function isInside(x: number, z: number): boolean {
  return x >= 0 && x < WIDTH && z >= 0 && z < DEPTH;
}

export function formatMapFamily(family: MapFamily | string): string {
  return family
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function formatClock(tick: number): string {
  const totalSec = Math.max(0, Math.floor(tick / BEAT));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}
