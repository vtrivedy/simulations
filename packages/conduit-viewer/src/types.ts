export const VERSION = 'conduit.v1' as const;

export const GRID_W = 24;
export const GRID_H = 13;

export const WEST_MIN_X = 0;
export const WEST_MAX_X = 10;
export const BULKHEAD_WEST_X = 11;
export const BULKHEAD_EAST_X = 12;
export const EAST_MIN_X = 13;
export const EAST_MAX_X = 23;

export const PHASE1_END_BEAT = 20;
export const PHASE2_START_BEAT = 21;
export const SHOCK_BEAT = 36;
export const MAX_BEATS = 50;

export const PHASE2_GRADED_BEATS: readonly number[] = [25, 30, 35, 40, 45, 50];
export const PHASE2_SHARED_POWER_CAP_MW = 90;
export const BUFFER_CAPACITY = 6;
export const PORT_QUEUE_MAX = 4;
export const QUOTA_LOCAL_NORMAL = 2;
export const QUOTA_LOCAL_SURGE = 3;
export const QUOTA_MODULES = 2;

export type Side = 'WEST' | 'EAST';
export type Phase = 1 | 2;
export type Mode = 'dual_agent' | 'solo_centralized';
export type Direction = 'N' | 'E' | 'S' | 'W';
export type PortId = 'PORT_N' | 'PORT_M' | 'PORT_S';
export type PortStatus = 'SEALED' | 'OPEN' | 'RUPTURED';

export const PORT_IDS: readonly PortId[] = ['PORT_N', 'PORT_M', 'PORT_S'];
export const PORT_Y: Readonly<Record<PortId, number>> = {
  PORT_N: 2,
  PORT_M: 6,
  PORT_S: 10,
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

export interface Point {
  x: number;
  y: number;
}

export interface ReplayMachine {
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

export interface ReplayPortSnapshot {
  status: PortStatus;
  westQueue: ItemKind[];
  eastQueue: ItemKind[];
  modulesProduced: number;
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

export interface RadioMessage {
  beat: number;
  sender: Side;
  text: string;
}

export interface GameEvent {
  beat: number;
  kind:
    | 'phase2_unlock'
    | 'shock_port_m_rupture'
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
}

export interface ReplayFrame {
  beat: number;
  phase: Phase;
  shockActive: boolean;
  machines: ReplayMachine[];
  movingItems: MovingItemSnapshot[];
  ports: Record<PortId, ReplayPortSnapshot>;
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

export interface ReplayManifestEntry {
  file: string;
  label: string;
  seed?: number;
  mode?: Mode;
}

export interface ReplayManifest {
  default?: string;
  replays: ReplayManifestEntry[];
}
