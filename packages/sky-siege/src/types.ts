/**
 * Sky Siege — Core types, constants, and helpers (zero external dependencies).
 *
 * 30×30 Floating Sky Grid with exact 90° rotational symmetry R(x, z) = (29 - z, x).
 * 4 Teams × 2 Autonomous Players = 8 Seats (0..7).
 */

export const MAP_SIZE = 30;
export const TEAM_COUNT = 4;
export const SEAT_COUNT = 8;

export type TeamId = 0 | 1 | 2 | 3;
export type SeatId = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const TEAM_NAMES: readonly [string, string, string, string] = [
  'Red',
  'Blue',
  'Green',
  'Yellow',
];

export const TEAM_CODES: readonly [string, string, string, string] = ['R', 'B', 'G', 'Y'];

export const SEAT_TAGS: readonly [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
] = ['R0', 'R1', 'B2', 'B3', 'G4', 'G5', 'Y6', 'Y7'];

export type TileKind =
  | 'void'
  | 'island_0'
  | 'island_1'
  | 'island_2'
  | 'island_3'
  | 'bed_0'
  | 'bed_1'
  | 'bed_2'
  | 'bed_3'
  | 'gold_pad'
  | 'stone'
  | 'obsidian_trim'
  | 'wool_0'
  | 'wool_1'
  | 'wool_2'
  | 'wool_3';

export type ShopItemId = 'sword' | 'shield' | 'bomb';

export const SHOP_COSTS: Readonly<Record<ShopItemId, number>> = {
  sword: 5,
  shield: 2,
  bomb: 4,
};

export interface SkySiegeConfig {
  maxBeats: number;
  suddenDeathBeat: number;
  visionRadius: number;
  startingGold: number;
  maxHp: number;
  basicSwordDamage: number;
  goldSwordDamage: number;
  bombSplashDamage: number;
  bombRange: number;
  breakRange: number;
  meleeRange: number;
  attackGapCloseSteps: number;
  moveStepsPerBeat: number;
  padCollectRange: number;
  padGoldCap: number;
  respawnBeats: number;
  giveRange: number;
}

export const DEFAULT_CONFIG: SkySiegeConfig = {
  maxBeats: 55,
  suddenDeathBeat: 35,
  visionRadius: 13,
  startingGold: 4,
  maxHp: 3,
  basicSwordDamage: 1,
  goldSwordDamage: 2,
  bombSplashDamage: 2,
  bombRange: 4,
  breakRange: 2,
  meleeRange: 2,
  attackGapCloseSteps: 3,
  moveStepsPerBeat: 4,
  padCollectRange: 2,
  padGoldCap: 6,
  respawnBeats: 3,
  giveRange: 4,
};

export interface Point {
  x: number;
  z: number;
}

export interface IslandSpec {
  team: TeamId;
  name: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  bed: Point;
  homePad: Point;
  spawns: readonly [Point, Point];
}

export interface GoldPadState {
  id: string;
  kind: 'home' | 'center';
  team: TeamId | null;
  x: number;
  z: number;
  gold: number;
  maxGold: number;
}

export interface BedState {
  team: TeamId;
  x: number;
  z: number;
  alive: boolean;
  shield: boolean;
  brokenAtBeat: number | null;
  brokenBySeat: SeatId | null;
}

export type PlayerStatus = 'alive' | 'respawning' | 'eliminated';

export interface PlayerStats {
  kills: number;
  finalKills: number;
  voidKills: number;
  deaths: number;
  bedsBroken: number;
  shieldsBroken: number;
  goldCollected: number;
  goldLooted: number;
  goldShared: number;
  blocksPlaced: number;
  blocksBroken: number;
  bombsUsed: number;
  swordsBought: number;
  shieldsBought: number;
}

export interface PlayerState {
  seatId: SeatId;
  tag: string;
  team: TeamId;
  x: number;
  z: number;
  hp: number;
  maxHp: number;
  status: PlayerStatus;
  respawnTimer: number;
  gold: number;
  hasGoldSword: boolean;
  bombs: number;
  stats: PlayerStats;
}

export type ActionOp = 'move' | 'bridge' | 'attack' | 'break' | 'bomb' | 'buy' | 'give' | 'wait';

export interface SeatAction {
  op: ActionOp;
  x?: number;
  z?: number;
  target?: string;
  item?: ShopItemId;
  amount?: number;
  chat_team?: string;
  chat_all?: string;
}

export interface TileDiff {
  x: number;
  z: number;
  from: TileKind;
  to: TileKind;
}

export interface ChatMessage {
  beat: number;
  seatId: SeatId;
  tag: string;
  team: TeamId;
  text: string;
}

export type MatchEventKind =
  | 'gold_collected'
  | 'give'
  | 'buy'
  | 'bridge_place'
  | 'tile_break'
  | 'bomb_blast'
  | 'attack_hit'
  | 'kill'
  | 'void_kill'
  | 'bed_shield_broken'
  | 'bed_destroyed'
  | 'respawn'
  | 'sudden_death'
  | 'action_failed'
  | 'match_end';

export interface MatchEvent {
  beat: number;
  kind: MatchEventKind;
  actorSeat?: SeatId;
  targetSeat?: SeatId;
  targetTeam?: TeamId;
  x?: number;
  z?: number;
  amount?: number;
  item?: string;
  reason?: string;
  detail: string;
}

export interface TeamStanding {
  rank: number;
  team: TeamId;
  teamName: string;
  activePlayers: number;
  alivePlayers: number;
  bedAlive: boolean;
  bedShield: boolean;
  bedsBroken: number;
  finalKills: number;
  kills: number;
  voidKills: number;
  gold: number;
}

export interface FinalResult {
  winnerTeam: TeamId;
  winnerName: string;
  reason: 'last_team_standing' | 'max_beats_tiebreak';
  lastTeamStanding: boolean;
  decisive: boolean;
  beatsPlayed: number;
  standings: TeamStanding[];
}

export interface MatchState {
  seed: number;
  beat: number;
  config: SkySiegeConfig;
  tiles: TileKind[];
  players: PlayerState[];
  beds: BedState[];
  goldPads: GoldPadState[];
  teamChat: [ChatMessage[], ChatMessage[], ChatMessage[], ChatMessage[]];
  globalChat: ChatMessage[];
  suddenDeathTriggered: boolean;
  finished: boolean;
  finalResult: FinalResult | null;
}

export interface VisibleEnemy {
  seatId: SeatId;
  tag: string;
  team: TeamId;
  teamName: string;
  x: number;
  z: number;
  hp: number;
  maxHp: number;
  gold: number;
  hasGoldSword: boolean;
  bombs: number;
  onWool: boolean;
  distManhattan: number;
  distEuclidean: number;
}

export interface VisibleGoldPad {
  id: string;
  kind: 'home' | 'center';
  team: TeamId | null;
  x: number;
  z: number;
  gold: number;
  maxGold: number;
  distManhattan: number;
}

export interface PublicBedSummary {
  team: TeamId;
  teamName: string;
  x: number;
  z: number;
  alive: boolean;
  /** Only known if own bed or within visionRadius; null means hidden in fog. */
  shield: boolean | null;
  distManhattan: number;
}

export interface PublicPlayerSummary {
  seatId: SeatId;
  tag: string;
  team: TeamId;
  status: PlayerStatus;
  respawnTimer: number;
}

export interface TeammateSummary {
  seatId: SeatId;
  tag: string;
  x: number;
  z: number;
  hp: number;
  maxHp: number;
  status: PlayerStatus;
  respawnTimer: number;
  gold: number;
  hasGoldSword: boolean;
  bombs: number;
  onHomeIsland: boolean;
  distManhattan: number;
}

export interface SeatObservation {
  beat: number;
  maxBeats: number;
  suddenDeathBeat: number;
  suddenDeathActive: boolean;
  finished: boolean;
  visionRadius: number;
  self: {
    seatId: SeatId;
    tag: string;
    team: TeamId;
    teamName: string;
    x: number;
    z: number;
    hp: number;
    maxHp: number;
    status: PlayerStatus;
    respawnTimer: number;
    gold: number;
    hasGoldSword: boolean;
    bombs: number;
    onHomeIsland: boolean;
    onWool: boolean;
    affordableNow: ShopItemId[];
    stats: PlayerStats;
  };
  teammate: TeammateSummary;
  /** 30×30 grid where tiles outside visionRadius are null (strict zero-leak fog). */
  grid: (TileKind | null)[][];
  visibleEnemies: VisibleEnemy[];
  visibleGoldPads: VisibleGoldPad[];
  beds: PublicBedSummary[];
  scoreboard: PublicPlayerSummary[];
  /** Private team chat ONLY for self.team. */
  teamChat: ChatMessage[];
  /** Public diplomacy chat for all 8 players. */
  globalChat: ChatMessage[];
}

export interface ReplayFrame {
  beat: number;
  actions: SeatAction[];
  tileDiffs: TileDiff[];
  players: PlayerState[];
  beds: BedState[];
  goldPads: GoldPadState[];
  events: MatchEvent[];
  teamChat: [ChatMessage[], ChatMessage[], ChatMessage[], ChatMessage[]];
  globalChat: ChatMessage[];
  stateHash: string;
}

export interface MatchTelemetry {
  totalBeats: number;
  decisiveWin: boolean;
  lastTeamStanding: boolean;
  suddenDeathTriggered: boolean;
  bedsBrokenByPlayers: number;
  bedsDestroyedBySuddenDeath: number;
  totalKills: number;
  totalFinalKills: number;
  totalVoidKills: number;
  totalSwordsBought: number;
  totalShieldsBought: number;
  totalBombsUsed: number;
  totalBlocksPlaced: number;
  totalBlocksBroken: number;
  totalGoldCollected: number;
  totalGoldLooted: number;
  totalGoldShared: number;
  totalTeamChatMessages: number;
  totalGlobalChatMessages: number;
}

export interface SkySiegeReplayRecord {
  version: 'skysiege.v1';
  seed: number;
  mapSize: number;
  config: SkySiegeConfig;
  initialTiles: TileKind[];
  frames: ReplayFrame[];
  finished: boolean;
  finalResult: FinalResult | null;
  telemetry: MatchTelemetry;
  meta: {
    teamModels: [string, string, string, string];
    mode?: string;
  };
}

export type BaselineArchetype = 'mid_king' | 'bed_rusher' | 'void_trapper' | 'bomb_duo';

export const BASELINE_ARCHETYPES: readonly BaselineArchetype[] = [
  'mid_king',
  'bed_rusher',
  'void_trapper',
  'bomb_duo',
];

export type SeatPolicy = (obs: SeatObservation, seatId: SeatId) => SeatAction;

// ============================================================================
// Pure Utility Helpers
// ============================================================================

export function teamOfSeat(seatId: SeatId): TeamId {
  return Math.floor(seatId / 2) as TeamId;
}

export function teammateOfSeat(seatId: SeatId): SeatId {
  return (seatId ^ 1) as SeatId;
}

export function seatsOfTeam(team: TeamId): readonly [SeatId, SeatId] {
  return [(team * 2) as SeatId, (team * 2 + 1) as SeatId];
}

export function inBounds(x: number, z: number): boolean {
  return x >= 0 && x < MAP_SIZE && z >= 0 && z < MAP_SIZE;
}

export function tileIndex(x: number, z: number): number {
  return z * MAP_SIZE + x;
}

export function manhattan(x1: number, z1: number, x2: number, z2: number): number {
  return Math.abs(x1 - x2) + Math.abs(z1 - z2);
}

export function euclideanSq(x1: number, z1: number, x2: number, z2: number): number {
  const dx = x1 - x2;
  const dz = z1 - z2;
  return dx * dx + dz * dz;
}

export function isWoolTile(tile: TileKind | null): boolean {
  return tile === 'wool_0' || tile === 'wool_1' || tile === 'wool_2' || tile === 'wool_3';
}

export function isSolidTile(tile: TileKind | null): boolean {
  return tile !== null && tile !== 'void';
}

export function woolTileForTeam(team: TeamId): TileKind {
  return `wool_${team}` as TileKind;
}

export function islandTileForTeam(team: TeamId): TileKind {
  return `island_${team}` as TileKind;
}

export function bedTileForTeam(team: TeamId): TileKind {
  return `bed_${team}` as TileKind;
}

export function createEmptyPlayerStats(): PlayerStats {
  return {
    kills: 0,
    finalKills: 0,
    voidKills: 0,
    deaths: 0,
    bedsBroken: 0,
    shieldsBroken: 0,
    goldCollected: 0,
    goldLooted: 0,
    goldShared: 0,
    blocksPlaced: 0,
    blocksBroken: 0,
    bombsUsed: 0,
    swordsBought: 0,
    shieldsBought: 0,
  };
}
