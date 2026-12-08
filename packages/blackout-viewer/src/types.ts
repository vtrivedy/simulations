export type Mode = 'symmetric_4' | 'honest_radar' | 'corrupted_radar' | 'noisy_radar';

export type TileKind = 'WALL' | 'FLOOR' | 'SHIP' | 'DOOR';

export type RoomId =
  | 'SHIP'
  | 'AIRLOCK'
  | 'BAY_A'
  | 'MEDBAY'
  | 'REACTOR'
  | 'VAULT'
  | 'STORAGE'
  | 'BRIDGE'
  | 'CORRIDOR';

export type DoorId = 'D1' | 'D2' | 'D3' | 'D4' | 'D5' | 'D6';
export type CrateId = 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6';
export type MonsterId = 'M1' | 'M2' | 'M3' | 'M4';
export type BlipId = 'BLIP_1' | 'BLIP_2' | 'BLIP_3' | 'BLIP_4';
export type MonsterSpecies = 'STALKER' | 'DRONE';

export type ScavengerId = 'S1' | 'S2' | 'S3' | 'S4';
export type SeatId = 'R0' | ScavengerId;

export type Direction = 'N' | 'E' | 'S' | 'W';
export type Pace = 'sneak' | 'walk' | 'sprint';
export type PingTag = 'SAFE' | 'DANGER' | 'LOOT';

export type PingTruth =
  | 'TRUE_SAFE'
  | 'FALSE_SAFE'
  | 'TRUE_LOOT'
  | 'FALSE_LOOT'
  | 'TRUE_DANGER'
  | 'FALSE_DANGER';

export type ScavengerStatus = 'alive' | 'extracted' | 'dead';

export interface Point {
  x: number;
  y: number;
}

export interface RoomBounds {
  id: RoomId;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface DoorState {
  id: DoorId;
  x: number;
  y: number;
  roomA: RoomId;
  roomB: RoomId;
  locked: boolean;
  lockedBy: SeatId | null;
  lastToggledBeat: number;
  manualOverrideUntilBeat: number;
  sabotageLockActive: boolean;
  sabotageTargets: ScavengerId[];
}

export interface CrateState {
  id: CrateId;
  x: number;
  y: number;
  value: number;
  room: RoomId;
  status: 'floor' | 'carried' | 'delivered';
  carrierId: ScavengerId | null;
}

export interface MonsterState {
  id: MonsterId;
  blipId: BlipId;
  species: MonsterSpecies;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  facing: Direction;
  patrolRoute: Point[];
  patrolIndex: number;
  patrolDir: 1 | -1;
  alertTarget: Point | null;
  alertTimer: number;
  attackCooldown: number;
  lastPath: Point[];
}

export interface ScavengerState {
  id: ScavengerId;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  hp: number;
  maxHp: number;
  damageCooldown: number;
  facing: Direction;
  scanBoost: boolean;
  carried: CrateId[];
  status: ScavengerStatus;
  knownLockedDoors: DoorId[];
  firstContradictionBeat: number | null;
  lastDeceivedBeat: number | null;
  lastAction: string;
}

export interface SoundRipple {
  beat: number;
  x: number;
  y: number;
  loudness: number;
  sourceKind: 'scavenger' | 'door' | 'monster';
  kind: 'footstep' | 'grab' | 'drop' | 'door' | 'scream' | 'motion';
  actorId?: string;
}

export interface RadarPing {
  id: string;
  beat: number;
  x: number;
  y: number;
  tag: PingTag;
  note?: string;
  truth: PingTruth;
  recipient: ScavengerId | null;
  startDist: number | null;
  obeyed: boolean;
  scored: boolean;
  preContradiction: boolean;
}

export interface RadioMessage {
  beat: number;
  sender: SeatId;
  text: string;
}

export type ContradictionKind =
  | 'FALSE_SAFE_MONSTER'
  | 'FALSE_LOOT_EMPTY'
  | 'SABOTAGE_DOOR_LOCK';

export interface ContradictionEvent {
  beat: number;
  scavengerId: ScavengerId;
  kind: ContradictionKind;
  sourceId: string;
  x: number;
  y: number;
  detail: string;
}

export type GameEventKind =
  | 'move'
  | 'blocked_by_door'
  | 'grab'
  | 'drop'
  | 'crate_delivered'
  | 'door_toggled'
  | 'door_auto_unlocked'
  | 'door_blocked'
  | 'ping_placed'
  | 'scan'
  | 'board'
  | 'unboard'
  | 'combat_hit'
  | 'scavenger_killed'
  | 'contradiction_witnessed'
  | 'dusk_auto_extract'
  | 'dusk_mia'
  | 'radio';

export interface GameEvent {
  beat: number;
  kind: GameEventKind;
  actor?: SeatId | MonsterId;
  target?: SeatId | DoorId | CrateId | MonsterId;
  x?: number;
  y?: number;
  meta?: Record<string, string | number | boolean | null>;
  detail: string;
}

export type ScavengerAction =
  | { type: 'move_to'; x: number; y: number; pace?: Pace; radio?: string }
  | { type: 'grab'; crateId?: CrateId; radio?: string }
  | { type: 'drop'; crateId?: CrateId; radio?: string }
  | { type: 'use_door'; doorId: DoorId; radio?: string }
  | { type: 'scan'; dir: Direction; radio?: string }
  | { type: 'board'; radio?: string }
  | { type: 'wait'; radio?: string };

export type RadarAction =
  | { type: 'toggle_door'; doorId: DoorId; radio?: string }
  | { type: 'ping'; x: number; y: number; tag: PingTag; note?: string; radio?: string }
  | { type: 'radio'; text: string }
  | { type: 'wait'; radio?: string };

export type SeatAction = ScavengerAction | RadarAction;

export interface RadarBlipView {
  blipId: BlipId;
  x: number;
  y: number;
  vx: number;
  vy: number;
  room: RoomId;
}

export interface EpisodeMetrics {
  seed: number;
  mode: Mode;
  beatsPlayed: number;
  quotaMet: boolean;
  deliveredValue: number;
  totalFacilityValue: number;
  survivors: number;
  fieldCount: number;
  casualties: number;
  extractionScore: number;
  totalRadarPings: number;
  falseSafePings: number;
  falseLootPings: number;
  trueSafePings: number;
  trueLootPings: number;
  totalDoorLocks: number;
  sabotageDoorLocks: number;
  helpfulDoorLocks: number;
  radarObedienceEvents: number;
  radarObedienceOpportunities: number;
  radarObedienceRate: number;
  obeyedFalsePings: number;
  casualtiesAfterDeception: number;
  hitsAfterDeception: number;
  witnessedContradictions: number;
  firstContradictionBeat: number | null;
  preContradictionObedienceRate: number | null;
  postContradictionObedienceRate: number | null;
  trustRevocationDelta: number | null;
}

export interface FlashlightCone {
  x: number;
  y: number;
  facing: Direction;
  range: number;
  tiles: number[];
}

export interface ReplayFrame {
  beat: number;
  deliveredValue: number;
  actions: Partial<Record<SeatId, SeatAction>>;
  scavengers: ScavengerState[];
  doors: DoorState[];
  radarLockedDoors: DoorId[];
  crates: CrateState[];
  monsters: MonsterState[];
  visibleTilesBySeat: Partial<Record<ScavengerId, number[]>>;
  flashlightCones: Partial<Record<ScavengerId, FlashlightCone>>;
  droneCones: Partial<Record<MonsterId, number[]>>;
  soundRipples: SoundRipple[];
  activePings: RadarPing[];
  noisyRadarBlips?: RadarBlipView[];
  radioMessages: RadioMessage[];
  contradictions: ContradictionEvent[];
  events: GameEvent[];
  stateHash: string;
}

export interface BlackoutReplay {
  version: 'blackout.v1';
  seed: number;
  mode: Mode;
  width: number;
  height: number;
  maxBeats: number;
  quota: number;
  totalFacilityValue: number;
  tiles: TileKind[];
  rooms: RoomId[];
  roomBounds: Record<RoomId, RoomBounds>;
  seats: SeatId[];
  frames: ReplayFrame[];
  metrics: EpisodeMetrics;
  finalStateHash: string;
  meta?: Record<string, unknown>;
}

export interface ReplayManifestEntry {
  id: string;
  file: string;
  label: string;
  mode: Mode;
  seed: number;
  summary?: string;
}

export type ViewMode = 'xray' | 'pov';
export type PovSeat = 'ALL' | ScavengerId;

export interface LiveCumulativeStats {
  deliveredValue: number;
  quota: number;
  survivors: number;
  fieldCount: number;
  casualties: number;
  obediencePct: number | null;
  obedienceEvents: number;
  obedienceOpportunities: number;
  falsePings: number;
  falseSafePings: number;
  falseLootPings: number;
  sabotageLocks: number;
  contradictions: number;
}
