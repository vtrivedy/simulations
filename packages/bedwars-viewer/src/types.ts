/**
 * Viewer-side TypeScript types mirroring @simulations/bedwars-engine (bedwars.v1)
 * plus broadcast UI, camera, fog-of-war, and playback state types.
 */

export const MAP_SIZE = 42 as const;
export const TEAM_COUNT = 4 as const;
export const SEAT_COUNT = 8 as const;

export type TeamId = 0 | 1 | 2 | 3;
export type SeatId = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const TEAM_NAMES: readonly [string, string, string, string] = [
  'Red',
  'Blue',
  'Green',
  'Yellow',
] as const;

export const TEAM_CODES: readonly [string, string, string, string] = [
  'R',
  'B',
  'G',
  'Y',
] as const;

export const SEAT_TAGS: readonly string[] = ['R0', 'R1', 'B2', 'B3', 'G4', 'G5', 'Y6', 'Y7'] as const;

export const TEAM_HEX: readonly [string, string, string, string] = [
  '#E53935',
  '#1E88E5',
  '#43A047',
  '#F5B818',
] as const;

export const TEAM_DARK_HEX: readonly [string, string, string, string] = [
  '#991B1B',
  '#1E40AF',
  '#166534',
  '#A16207',
] as const;

export const TEAM_LIGHT_HEX: readonly [string, string, string, string] = [
  '#FCA5A5',
  '#93C5FD',
  '#86EFAC',
  '#FDE047',
] as const;

export const SWORD_NAMES: readonly [string, string, string, string] = [
  'Wood',
  'Stone',
  'Iron',
  'Diamond',
] as const;

export const ARMOR_NAMES: readonly [string, string, string, string] = [
  'Leather',
  'Chain',
  'Iron',
  'Diamond',
] as const;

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
  | 'gen_home'
  | 'chest'
  | 'shop'
  | 'quartz'
  | 'diamond_pad'
  | 'stone'
  | 'obsidian_trim'
  | 'emerald_pad'
  | 'wool_0'
  | 'wool_1'
  | 'wool_2'
  | 'wool_3';

export type InventoryItemId =
  | 'iron'
  | 'gold'
  | 'diamond'
  | 'emerald'
  | 'wool'
  | 'endstone'
  | 'obsidian'
  | 'tnt'
  | 'pearl'
  | 'gapple';

export const INVENTORY_ITEMS: readonly InventoryItemId[] = [
  'iron',
  'gold',
  'diamond',
  'emerald',
  'wool',
  'endstone',
  'obsidian',
  'tnt',
  'pearl',
  'gapple',
] as const;

export type Inventory = Record<InventoryItemId, number>;
export type SwordTier = 0 | 1 | 2 | 3;
export type ArmorTier = 0 | 1 | 2 | 3;
export type DefenseMaterial = 'wool' | 'endstone' | 'obsidian';
export type GeneratorKind = 'home' | 'diamond' | 'emerald';
export type PlayerStatus = 'alive' | 'respawning' | 'eliminated';

export interface DefenseLayer {
  kind: DefenseMaterial;
  hp: number;
  maxHp: number;
}

export interface TeamUpgradesState {
  sharpness: boolean;
  protection: boolean;
  forge: boolean;
}

export interface PlayerStats {
  kills: number;
  finalKills: number;
  voidKills: number;
  deaths: number;
  bedsBroken: number;
  damageDealt: number;
  blocksPlaced: number;
  blocksBroken: number;
  itemsBought: number;
  upgradesBought: number;
  tntUsed: number;
  pearlsUsed: number;
  gapplesUsed: number;
  itemsShared: number;
}

export interface ChatMessage {
  readonly beat: number;
  readonly seatId: SeatId;
  readonly tag: string;
  readonly team: TeamId;
  readonly scope: 'team' | 'all';
  readonly text: string;
}

export type MatchEventType =
  | 'gen_collect'
  | 'buy'
  | 'upgrade'
  | 'fortify'
  | 'give'
  | 'withdraw'
  | 'heal'
  | 'move'
  | 'bridge'
  | 'pearl'
  | 'break_block'
  | 'attack'
  | 'tnt'
  | 'bed_damage'
  | 'bed_broken'
  | 'bed_break'
  | 'kill'
  | 'final_kill'
  | 'void_kill'
  | 'respawn'
  | 'sudden_death'
  | 'action_failed'
  | 'match_end';

export interface MatchEvent {
  readonly beat: number;
  readonly type: MatchEventType;
  readonly seatId?: SeatId;
  readonly targetSeatId?: SeatId;
  readonly team?: TeamId;
  readonly targetTeam?: TeamId;
  readonly x?: number;
  readonly z?: number;
  readonly detail: string;
  readonly publicAnnouncement?: boolean;
}

export interface TileDiff {
  readonly idx: number;
  readonly x: number;
  readonly z: number;
  readonly before: TileKind;
  readonly after: TileKind;
}

export interface ReplayPlayerSnapshot {
  readonly seatId: SeatId;
  readonly tag: string;
  readonly team: TeamId;
  readonly x: number;
  readonly z: number;
  readonly hp: number;
  readonly status: PlayerStatus;
  readonly respawnTimer: number;
  readonly swordTier: SwordTier;
  readonly armorTier: ArmorTier;
  readonly hasPickaxe: boolean;
  readonly inv: Inventory;
  readonly stats: PlayerStats;
}

export interface ReplayBedSnapshot {
  readonly team: TeamId;
  readonly x: number;
  readonly z: number;
  readonly alive: boolean;
  readonly defenseLayers: readonly DefenseLayer[];
  readonly brokenAtBeat: number | null;
  readonly brokenBySeat: SeatId | null;
}

export interface ReplayGeneratorSnapshot {
  readonly id: string;
  readonly kind: GeneratorKind;
  readonly team: TeamId | null;
  readonly x: number;
  readonly z: number;
  readonly iron: number;
  readonly gold: number;
  readonly diamond: number;
  readonly emerald: number;
}

export interface ReplayChestSnapshot {
  readonly team: TeamId;
  readonly x: number;
  readonly z: number;
  readonly inv: Inventory;
}

export interface SeatAction {
  readonly type: string;
  readonly x?: number;
  readonly z?: number;
  readonly target?: SeatId | 'bed' | 'chest';
  readonly item?: string;
  readonly upgrade?: string;
  readonly material?: string;
  readonly amount?: number;
  readonly count?: number;
  readonly chatTeam?: string;
  readonly chatAll?: string;
}

export interface ReplayFrame {
  readonly beat: number;
  readonly actions: readonly SeatAction[];
  readonly tileDiffs: readonly TileDiff[];
  readonly players: readonly ReplayPlayerSnapshot[];
  readonly beds: readonly ReplayBedSnapshot[];
  readonly generators: readonly ReplayGeneratorSnapshot[];
  readonly chests: readonly ReplayChestSnapshot[];
  readonly upgrades: readonly TeamUpgradesState[];
  readonly events: readonly MatchEvent[];
  readonly teamChat: readonly (readonly ChatMessage[])[];
  readonly globalChat: readonly ChatMessage[];
  readonly stateHash: string;
}

export interface BedwarsConfig {
  readonly maxBeats: number;
  readonly suddenDeathBeat: number;
  readonly respawnBeats: number;
  readonly maxHp: number;
  readonly visionRadius: number;
}

export interface TeamStanding {
  readonly team: TeamId;
  readonly name: string;
  readonly alivePlayers: number;
  readonly respawnablePlayers: number;
  readonly bedAlive: boolean;
  readonly bedsBroken: number;
  readonly finalKills: number;
  readonly kills: number;
  readonly voidKills: number;
  readonly resourceValue: number;
}

export interface FinalResult {
  readonly winnerTeam: TeamId | null;
  readonly decisive: boolean;
  readonly reason: 'last_team_standing' | 'mutual_elimination' | 'beat_limit';
  readonly endBeat: number;
  readonly standings: readonly TeamStanding[];
}

export interface MatchTelemetry {
  readonly totalBeats: number;
  readonly decisiveWin: boolean;
  readonly suddenDeathTriggered: boolean;
  readonly bedsBrokenByPlayers: number;
  readonly bedsDestroyedBySuddenDeath: number;
  readonly totalKills: number;
  readonly totalFinalKills: number;
  readonly totalVoidKills: number;
  readonly totalItemsBought: number;
  readonly totalUpgradesBought: number;
  readonly totalBlocksPlaced: number;
  readonly totalBlocksBroken: number;
  readonly totalTntUsed: number;
  readonly totalPearlsUsed: number;
  readonly totalGapplesUsed: number;
  readonly totalItemsShared: number;
  readonly totalTeamChatMessages: number;
  readonly totalGlobalChatMessages: number;
}

export interface BedwarsReplayRecord {
  readonly version: 'bedwars.v1';
  readonly seed: number;
  readonly config: BedwarsConfig;
  readonly initialTiles: readonly TileKind[];
  readonly frames: readonly ReplayFrame[];
  readonly finalResult?: FinalResult | null;
  readonly telemetry?: MatchTelemetry | null;
  readonly meta?: {
    readonly teamModels?: readonly [string, string, string, string];
    readonly live?: boolean;
  };
}

export type CameraMode = 'broadcast3d' | 'tactical2d';
export type FogPerspective = 'all' | 'red' | 'blue' | 'green' | 'yellow' | 'seat';
export type DrawerTab = 'feed' | 'stats' | 'player';

export interface ViewerOverlays {
  comms: boolean;
  gridCoords: boolean;
}

export interface TimelineMarker {
  readonly frameIdx: number;
  readonly beat: number;
  readonly kind: 'bed' | 'tnt' | 'pearl' | 'final_kill' | 'sudden_death';
  readonly label: string;
  readonly team?: TeamId;
}

export interface LoadedReplay {
  readonly id: string;
  readonly label: string;
  readonly record: BedwarsReplayRecord;
  readonly tilesByFrame: readonly (readonly TileKind[])[];
  readonly markers: readonly TimelineMarker[];
  readonly slowMoFocusBeats: readonly number[];
  readonly bestActionBeat: number;
  readonly isLive: boolean;
  readonly teamModels: readonly [string, string, string, string];
}

export interface ViewerRuntimeState {
  loaded: boolean;
  replayId: string;
  label: string;
  beat: number;
  frameIdx: number;
  frameCount: number;
  maxBeats: number;
  playing: boolean;
  speed: number;
  cameraMode: CameraMode;
  autoCam: boolean;
  perspective: FogPerspective;
  selectedSeat: SeatId;
  drawerOpen: boolean;
  drawerTab: DrawerTab;
  overlays: ViewerOverlays;
  isLive: boolean;
  bestActionBeat: number;
  slowMoFocusBeats: readonly number[];
}

export interface BedwarsViewerHandle {
  getState(): ViewerRuntimeState;
  setBeat(frameOrBeatFloat: number): void;
  setPlaying(playing: boolean): void;
  setCameraMode(mode: CameraMode): void;
  setAutoCam(enabled: boolean): void;
  setPerspective(perspective: FogPerspective, seatId?: SeatId | null): void;
  setSelectedSeat(seatId: SeatId): void;
  setDrawer(open: boolean, tab?: DrawerTab): void;
  setOverlay(key: keyof ViewerOverlays, value: boolean): void;
  loadBuiltin(id: string): Promise<void>;
  loadRecord(record: BedwarsReplayRecord, label?: string, id?: string): void;
  resetCamera(): void;
}

declare global {
  interface Window {
    __bedwarsViewer?: BedwarsViewerHandle;
  }
}
