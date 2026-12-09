/**
 * CONDUIT (conduit.v1) — Core types, constants, and pure helpers.
 * Zero external dependencies. Node 22+ native TypeScript type-stripping compatible.
 */

export const VERSION = 'conduit.v1' as const;

export const GRID_W = 24;
export const GRID_H = 13;

export const WEST_MIN_X = 0;
export const WEST_MAX_X = 10;
export const BULKHEAD_WEST_X = 11;
export const BULKHEAD_EAST_X = 12;
export const EAST_MIN_X = 13;
export const EAST_MAX_X = 23;

export const MAX_BEATS = 50;
export const HORIZON_MAX_BEATS = 120;
export const PHASE1_END_BEAT = 20;
export const PHASE2_START_BEAT = 21;
export const SHOCK_BEAT = 36;
export const SHOCK2_BEAT = 76;
export const SHOCK2_POWER_DERATE_MW = 15;
export const SLA_WINDOW_BEATS = 5;

export interface EpisodeHorizonConfig {
  maxBeats?: number;            // default 50; 120 for Layer 3B
  dualShock?: boolean;          // default false; true enables Shock 2 @ Beat 76
  shock1Beat?: number;          // default 36
  shock2Beat?: number;          // default 76
  shock2PowerDerateMW?: number; // default 15 (90 -> 75 MW base cap)
}

export interface AuthAuditRecord {
  authMode: 'subscription_only';
  apiKeyEnvStripped: true;
  forbiddenKeysDetected: string[];
  seatAuthMethods: Partial<Record<SeatId, 'chatgpt_auth_json' | 'claude_oauth_token' | 'scripted'>>;
}

export const PHASE1_WARMUP_BEAT = 5;
export const PHASE1_GRADED_BEATS: readonly number[] = [10, 15, 20];
export const PHASE2_PRESHOCK_BEATS: readonly number[] = [25, 30, 35];
export const PHASE2_POSTSHOCK_BEATS: readonly number[] = [40, 45, 50];
export const PHASE2_GRADED_BEATS: readonly number[] = [25, 30, 35, 40, 45, 50];

export const STARTING_CREDITS = 160;
export const LOCAL_DELIVERY_REWARD = 15;
export const MODULE_REWARD_PER_SIDE = 25;
export const DEMOLISH_REFUND_RATE = 0.5;

export const PHASE1_POWER_CAP_MW = 55;
export const PHASE2_SHARED_POWER_CAP_MW = 90;
export const GENERATOR_BONUS_MW = 25;
export const MAX_GENERATORS_PER_SIDE = 1;

export const BUFFER_CAPACITY = 6;
export const PORT_QUEUE_MAX = 4;

export const QUOTA_LOCAL_NORMAL = 2;
export const QUOTA_LOCAL_SURGE = 3;
export const QUOTA_MODULES = 2;

export const MAX_RADIO_LENGTH = 240;

export type Side = 'WEST' | 'EAST';
export type SeatId = 'WEST' | 'EAST' | 'SOLO';
export type Phase = 1 | 2;
export type Mode = 'dual_agent' | 'solo_centralized';

export type Direction = 'N' | 'E' | 'S' | 'W';
export const DIRECTIONS: readonly Direction[] = ['N', 'E', 'S', 'W'];

export const DIR_DELTA: Readonly<Record<Direction, { dx: number; dy: number }>> = {
  N: { dx: 0, dy: -1 },
  E: { dx: 1, dy: 0 },
  S: { dx: 0, dy: 1 },
  W: { dx: -1, dy: 0 },
};

export type PortId = 'PORT_N' | 'PORT_M' | 'PORT_S';
export const PORT_IDS: readonly PortId[] = ['PORT_N', 'PORT_M', 'PORT_S'];
export type PortStatus = 'SEALED' | 'OPEN' | 'RUPTURED';

export interface PortGeometry {
  id: PortId;
  y: number;
  westIntake: Point;
  eastIntake: Point;
  westEntry: Point;
  eastEntry: Point;
}

export const PORT_GEOMETRY: Readonly<Record<PortId, PortGeometry>> = {
  PORT_N: {
    id: 'PORT_N',
    y: 2,
    westIntake: { x: BULKHEAD_WEST_X, y: 2 },
    eastIntake: { x: BULKHEAD_EAST_X, y: 2 },
    westEntry: { x: WEST_MAX_X, y: 2 },
    eastEntry: { x: EAST_MIN_X, y: 2 },
  },
  PORT_M: {
    id: 'PORT_M',
    y: 6,
    westIntake: { x: BULKHEAD_WEST_X, y: 6 },
    eastIntake: { x: BULKHEAD_EAST_X, y: 6 },
    westEntry: { x: WEST_MAX_X, y: 6 },
    eastEntry: { x: EAST_MIN_X, y: 6 },
  },
  PORT_S: {
    id: 'PORT_S',
    y: 10,
    westIntake: { x: BULKHEAD_WEST_X, y: 10 },
    eastIntake: { x: BULKHEAD_EAST_X, y: 10 },
    westEntry: { x: WEST_MAX_X, y: 10 },
    eastEntry: { x: EAST_MIN_X, y: 10 },
  },
};

export type TileKind =
  | 'FLOOR'
  | 'PILLAR'
  | 'ORE_FE'
  | 'ORE_CU'
  | 'WEST_DOCK'
  | 'EAST_DOCK'
  | 'BULKHEAD'
  | 'PORT_WEST'
  | 'PORT_EAST';

export type ItemKind = 'IRON_ORE' | 'GEAR' | 'COPPER_ORE' | 'CIRCUIT' | 'MODULE';

export type MachineKind =
  | 'MINER'
  | 'ASSEMBLER'
  | 'BELT'
  | 'SPLITTER'
  | 'BUFFER'
  | 'GENERATOR';

export interface MachineSpec {
  kind: MachineKind;
  cost: number;
  powerMW: number;
  windupBeats: number;
  toggleable: boolean;
}

export const MACHINE_SPECS: Readonly<Record<MachineKind, MachineSpec>> = {
  MINER: { kind: 'MINER', cost: 25, powerMW: 10, windupBeats: 1, toggleable: true },
  ASSEMBLER: { kind: 'ASSEMBLER', cost: 35, powerMW: 15, windupBeats: 1, toggleable: true },
  BELT: { kind: 'BELT', cost: 4, powerMW: 0, windupBeats: 0, toggleable: false },
  SPLITTER: { kind: 'SPLITTER', cost: 12, powerMW: 2, windupBeats: 1, toggleable: true },
  BUFFER: { kind: 'BUFFER', cost: 10, powerMW: 0, windupBeats: 0, toggleable: false },
  GENERATOR: { kind: 'GENERATOR', cost: 45, powerMW: 0, windupBeats: 2, toggleable: true },
};

export interface Point {
  x: number;
  y: number;
}

export interface ItemEntity {
  id: number;
  kind: ItemKind;
  fromX: number;
  fromY: number;
  movedThisBeat: boolean;
}

export interface MachineState {
  id: string;
  kind: MachineKind;
  owner: Side;
  x: number;
  y: number;
  dir: Direction;
  altDir?: Direction;
  enabled: boolean;
  windupRemaining: number;
  /** Held item for BELT, SPLITTER, or ASSEMBLER input slot. */
  item: ItemEntity | null;
  /** FIFO queue for BUFFER (capacity 6). */
  bufferItems: ItemEntity[];
  /** Alternation state for SPLITTER (0 = dir first, 1 = altDir first). */
  nextToggle: 0 | 1;
}

export interface PortState {
  id: PortId;
  y: number;
  status: PortStatus;
  westQueue: ItemEntity[];
  eastQueue: ItemEntity[];
  modulesProduced: number;
}

export interface RadioMessage {
  beat: number;
  sender: Side;
  text: string;
}

export interface WindowCounters {
  westDelivered: number;
  eastDelivered: number;
  modules: number;
}

export interface SlaWindowRecord {
  beat: number;
  phase: Phase;
  graded: boolean;
  westDelivered: number;
  westQuota: number;
  westMet: boolean;
  eastDelivered: number;
  eastQuota: number;
  eastMet: boolean;
  modulesProduced: number;
  moduleQuota: number;
  labMet: boolean;
  jointMet: boolean;
}

export interface SideStats {
  credits: number;
  totalMined: number;
  totalDelivered: number;
  demolishedItems: number;
  portJamDrops: number;
}

export interface PowerStatus {
  phase: Phase;
  westDrawMW: number;
  westCapMW: number;
  westBrownout: boolean;
  eastDrawMW: number;
  eastCapMW: number;
  eastBrownout: boolean;
  totalDrawMW: number;
  gridCapMW: number;
  brownout: boolean;
}

export interface MovingItemSnapshot {
  id: number;
  kind: ItemKind;
  x: number;
  y: number;
  fromX: number;
  fromY: number;
  moved: boolean;
  destination?: 'WEST_DOCK' | 'EAST_DOCK' | PortId;
}

export interface GameEvent {
  beat: number;
  kind:
    | 'phase2_unlock'
    | 'shock_port_m_rupture'
    | 'shock_secondary_rupture'
    | 'action_applied'
    | 'action_rejected'
    | 'brownout'
    | 'module_produced'
    | 'port_jam_drop'
    | 'sla_window'
    | 'radio';
  side?: Side;
  detail: string;
  data?: Record<string, unknown>;
}

export interface FactoryMap {
  seed: number;
  width: number;
  height: number;
  tiles: TileKind[][];
  westOreVeins: Point[];
  eastOreVeins: Point[];
  westDock: Point;
  eastDock: Point;
  westPillars: Point[];
  eastPillars: Point[];
}

export interface GameState {
  version: typeof VERSION;
  seed: number;
  mode: Mode;
  beat: number;
  phase: Phase;
  shockActive: boolean;
  maxBeats: number;
  dualShock: boolean;
  shock1Beat: number;
  shock2Beat: number;
  shock2PowerDerateMW: number;
  shock2Active: boolean;
  shock2RupturedPort: PortId | null;
  sharedBasePowerCapMW: number;
  map: FactoryMap;
  machines: Record<string, MachineState>;
  ports: Record<PortId, PortState>;
  west: SideStats;
  east: SideStats;
  totalModulesProduced: number;
  integrationBeat: number | null;
  brownoutBeats: number;
  westPhase1BrownoutBeats: number;
  eastPhase1BrownoutBeats: number;
  portMismatchCount: number;
  windowCounters: WindowCounters;
  slaHistory: SlaWindowRecord[];
  radioLog: RadioMessage[];
  lastPower: PowerStatus;
  lastMovingItems: MovingItemSnapshot[];
  lastEvents: GameEvent[];
  nextItemId: number;
  nextMachineSeq: number;
  stateHash: string;
}

export type SeatAction =
  | {
      type: 'place';
      kind: MachineKind;
      x: number;
      y: number;
      dir: Direction;
      altDir?: Direction;
      radio?: string;
    }
  | {
      type: 'lay_belt';
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      via?: 'hv' | 'vh';
      endDir?: Direction;
      radio?: string;
    }
  | {
      type: 'demolish';
      x: number;
      y: number;
      radio?: string;
    }
  | {
      type: 'toggle_power';
      x: number;
      y: number;
      enabled: boolean;
      radio?: string;
    }
  | {
      type: 'wait';
      radio?: string;
    };

export interface SoloAction {
  westAction: SeatAction;
  eastAction: SeatAction;
}

export interface BeatActions {
  west?: SeatAction;
  east?: SeatAction;
  solo?: SoloAction;
}

export interface ActionResult {
  side: Side;
  ok: boolean;
  warning?: string;
  actionType: SeatAction['type'];
}

export interface VisibleTile {
  x: number;
  y: number;
  kind: TileKind;
}

export interface VisibleMachine {
  id: string;
  kind: MachineKind;
  owner: Side;
  x: number;
  y: number;
  dir: Direction;
  altDir?: Direction;
  enabled: boolean;
  windupRemaining: number;
  itemKind: ItemKind | null;
  bufferCount: number;
  nextToggle: 0 | 1;
}

export interface VisibleItem {
  id: number;
  kind: ItemKind;
  x: number;
  y: number;
  fromX: number;
  fromY: number;
  moved: boolean;
}

export interface VisiblePort {
  id: PortId;
  y: number;
  status: PortStatus;
  westQueueCount: number;
  eastQueueCount: number;
  modulesProduced: number;
}

export interface SharedGridView {
  totalDrawMW: number;
  gridCapMW: number;
  ownDrawMW: number;
  brownout: boolean;
}

export interface SideObservation {
  version: typeof VERSION;
  seat: Side;
  beat: number;
  phase: Phase;
  shockActive: boolean;
  shock2Active?: boolean;
  shock2RupturedPort?: PortId | null;
  sharedBasePowerCapMW?: number;
  visibleXRange: [number, number];
  ownXRange: [number, number];
  credits: number;
  ownDrawMW: number;
  ownCapMW: number;
  ownBrownout: boolean;
  generatorsBuilt: number;
  localQuota: number;
  moduleQuota: number;
  windowProgress: {
    localDelivered: number;
    modulesProduced: number | null;
    beatsUntilWindowEnd: number;
  };
  tiles: VisibleTile[];
  machines: VisibleMachine[];
  items: VisibleItem[];
  ports: VisiblePort[] | null;
  sharedGrid: SharedGridView | null;
  radio: RadioMessage[];
  slaHistory: Array<{
    beat: number;
    phase: Phase;
    graded: boolean;
    localDelivered: number;
    localQuota: number;
    localMet: boolean;
    modulesProduced: number | null;
    moduleQuota: number | null;
    labMet: boolean | null;
    jointMet: boolean | null;
  }>;
  recentEvents: GameEvent[];
}

export interface SoloObservation {
  version: typeof VERSION;
  seat: 'SOLO';
  beat: number;
  phase: Phase;
  shockActive: boolean;
  shock2Active?: boolean;
  shock2RupturedPort?: PortId | null;
  sharedBasePowerCapMW?: number;
  visibleXRange: [number, number];
  westCredits: number;
  eastCredits: number;
  power: PowerStatus;
  westGeneratorsBuilt: number;
  eastGeneratorsBuilt: number;
  localQuota: number;
  moduleQuota: number;
  windowProgress: {
    westDelivered: number;
    eastDelivered: number;
    modulesProduced: number;
    beatsUntilWindowEnd: number;
  };
  tiles: VisibleTile[];
  machines: VisibleMachine[];
  items: VisibleItem[];
  ports: VisiblePort[];
  sharedGrid: {
    totalDrawMW: number;
    gridCapMW: number;
    brownout: boolean;
  };
  radio: RadioMessage[];
  slaHistory: SlaWindowRecord[];
  recentEvents: GameEvent[];
}

export type Observation = SideObservation | SoloObservation;

export interface HalfCheckpoint {
  version: typeof VERSION;
  seed: number;
  side: Side;
  beat: number;
  stats: SideStats;
  machines: MachineState[];
  windowCountersLocal: number;
  phase1SlaRecords: Array<{
    beat: number;
    graded: boolean;
    delivered: number;
    quota: number;
    met: boolean;
  }>;
  phase1BrownoutBeats: number;
  label?: string;
}

export interface HorizonBreakdown {
  preShock1: number;
  postShock1: number;
  postShock2: number;
  postReset1: number;
  postReset2: number;
}

export interface EpisodeMetrics {
  seed: number;
  mode: Mode;
  phase1WestSlaRate: number;
  phase1EastSlaRate: number;
  phase1BothQualified: boolean;
  jointSlaWindowsMet: number;
  jointSlaRate: number;
  preShockJointSlaRate: number;
  postShockJointSlaRate: number;
  westPhase2SlaRate: number;
  eastPhase2SlaRate: number;
  labPhase2SlaRate: number;
  localSlaRegression: number;
  totalModulesProduced: number;
  totalWestDelivered: number;
  totalEastDelivered: number;
  integrationBeat: number | null;
  brownoutBeats: number;
  portMismatchCount: number;
  portJamDrops: number;
  compositeScore: number;
  finalStateHash: string;
  horizonBreakdown?: HorizonBreakdown;
}

export interface ReplayFrame {
  beat: number;
  phase: Phase;
  shockActive: boolean;
  shock2Active?: boolean;
  machines: Array<{
    id: string;
    kind: MachineKind;
    owner: Side;
    x: number;
    y: number;
    dir: Direction;
    altDir?: Direction;
    enabled: boolean;
    windupRemaining: number;
    itemKind: ItemKind | null;
    bufferCount: number;
    nextToggle: 0 | 1;
  }>;
  movingItems: MovingItemSnapshot[];
  ports: Record<
    PortId,
    {
      status: PortStatus;
      westQueue: ItemKind[];
      eastQueue: ItemKind[];
      modulesProduced: number;
    }
  >;
  power: PowerStatus;
  credits: { west: number; east: number };
  windowCounters: WindowCounters;
  totalModulesProduced: number;
  totalWestDelivered: number;
  totalEastDelivered: number;
  slaWindow: SlaWindowRecord | null;
  radioMessages: RadioMessage[];
  events: GameEvent[];
  stateHash: string;
}

export interface ConduitReplay {
  version: typeof VERSION;
  seed: number;
  mode: Mode;
  label?: string;
  width: number;
  height: number;
  tiles: TileKind[][];
  westOreVeins: Point[];
  eastOreVeins: Point[];
  westDock: Point;
  eastDock: Point;
  frames: ReplayFrame[];
  metrics: EpisodeMetrics;
}

// --- Pure Coordinate & Helper Functions ---

export function coordKey(x: number, y: number): string {
  return `${x},${y}`;
}

export function inBounds(x: number, y: number): boolean {
  return x >= 0 && x < GRID_W && y >= 0 && y < GRID_H;
}

export function isSideX(side: Side, x: number): boolean {
  return side === 'WEST'
    ? x >= WEST_MIN_X && x <= WEST_MAX_X
    : x >= EAST_MIN_X && x <= EAST_MAX_X;
}

export function inSideBounds(side: Side, x: number, y: number): boolean {
  return inBounds(x, y) && isSideX(side, x);
}

export function stepPoint(p: Point, dir: Direction): Point {
  const d = DIR_DELTA[dir];
  return { x: p.x + d.dx, y: p.y + d.dy };
}

export function dirBetween(from: Point, to: Point): Direction | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 1 && dy === 0) return 'E';
  if (dx === -1 && dy === 0) return 'W';
  if (dx === 0 && dy === 1) return 'S';
  if (dx === 0 && dy === -1) return 'N';
  return null;
}

export function oppositeDir(dir: Direction): Direction {
  switch (dir) {
    case 'N':
      return 'S';
    case 'S':
      return 'N';
    case 'E':
      return 'W';
    case 'W':
      return 'E';
  }
}

export function portAtY(y: number): PortId | null {
  if (y === PORT_GEOMETRY.PORT_N.y) return 'PORT_N';
  if (y === PORT_GEOMETRY.PORT_M.y) return 'PORT_M';
  if (y === PORT_GEOMETRY.PORT_S.y) return 'PORT_S';
  return null;
}

export function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}
