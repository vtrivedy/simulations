/**
 * Viewer-side TypeScript types mirroring @simulations/sky-siege (`skysiege.v1`)
 * plus broadcast UI, camera, fog-of-war, and playback state types.
 */

export const MAP_SIZE = 30 as const;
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
export type PlayerStatus = 'alive' | 'respawning' | 'eliminated';
export type ActionOp = 'move' | 'bridge' | 'attack' | 'break' | 'bomb' | 'buy' | 'give' | 'wait';

export interface SkySiegeConfig {
  readonly maxBeats: number;
  readonly suddenDeathBeat: number;
  readonly visionRadius: number;
  readonly startingGold: number;
  readonly maxHp: number;
  readonly basicSwordDamage: number;
  readonly goldSwordDamage: number;
  readonly bombSplashDamage: number;
  readonly bombRange: number;
  readonly breakRange: number;
  readonly meleeRange: number;
  readonly attackGapCloseSteps: number;
  readonly moveStepsPerBeat: number;
  readonly padCollectRange: number;
  readonly padGoldCap: number;
  readonly respawnBeats: number;
  readonly giveRange: number;
}

export interface GoldPadSnapshot {
  readonly id: string;
  readonly kind: 'home' | 'center';
  readonly team: TeamId | null;
  readonly x: number;
  readonly z: number;
  readonly gold: number;
  readonly maxGold: number;
}

export interface BedSnapshot {
  readonly team: TeamId;
  readonly x: number;
  readonly z: number;
  readonly alive: boolean;
  readonly shield: boolean;
  readonly brokenAtBeat: number | null;
  readonly brokenBySeat: SeatId | null;
}

export interface PlayerStats {
  readonly kills: number;
  readonly finalKills: number;
  readonly voidKills: number;
  readonly deaths: number;
  readonly bedsBroken: number;
  readonly shieldsBroken: number;
  readonly goldCollected: number;
  readonly goldLooted: number;
  readonly goldShared: number;
  readonly blocksPlaced: number;
  readonly blocksBroken: number;
  readonly bombsUsed: number;
  readonly swordsBought: number;
  readonly shieldsBought: number;
}

export interface PlayerSnapshot {
  readonly seatId: SeatId;
  readonly tag: string;
  readonly team: TeamId;
  readonly x: number;
  readonly z: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly status: PlayerStatus;
  readonly respawnTimer: number;
  readonly gold: number;
  readonly hasGoldSword: boolean;
  readonly bombs: number;
  readonly stats: PlayerStats;
}

export interface SeatAction {
  readonly op: ActionOp;
  readonly x?: number;
  readonly z?: number;
  readonly target?: string;
  readonly item?: ShopItemId;
  readonly amount?: number;
  readonly chat_team?: string;
  readonly chat_all?: string;
}

export interface TileDiff {
  readonly x: number;
  readonly z: number;
  readonly from: TileKind;
  readonly to: TileKind;
}

export interface ChatMessage {
  readonly beat: number;
  readonly seatId: SeatId;
  readonly tag: string;
  readonly team: TeamId;
  readonly text: string;
}

export type MatchEventKind =
  | 'gold_collected'
  | 'give'
  | 'buy'
  | 'bridge_place'
  | 'tile_break'
  | 'break_block'
  | 'bomb_blast'
  | 'bomb'
  | 'attack_hit'
  | 'attack'
  | 'kill'
  | 'final_kill'
  | 'void_kill'
  | 'bed_shield_broken'
  | 'bed_destroyed'
  | 'bed_broken'
  | 'respawn'
  | 'sudden_death'
  | 'action_failed'
  | 'match_end';

export interface MatchEvent {
  readonly beat: number;
  readonly kind: MatchEventKind;
  readonly actorSeat?: SeatId;
  readonly targetSeat?: SeatId;
  readonly targetTeam?: TeamId;
  readonly x?: number;
  readonly z?: number;
  readonly amount?: number;
  readonly item?: string;
  readonly reason?: string;
  readonly detail: string;
}

export interface TeamStanding {
  readonly rank: number;
  readonly team: TeamId;
  readonly teamName: string;
  readonly activePlayers: number;
  readonly alivePlayers: number;
  readonly bedAlive: boolean;
  readonly bedShield: boolean;
  readonly bedsBroken: number;
  readonly finalKills: number;
  readonly kills: number;
  readonly voidKills: number;
  readonly gold: number;
}

export interface FinalResult {
  readonly winnerTeam: TeamId;
  readonly winnerName: string;
  readonly reason: 'last_team_standing' | 'max_beats_tiebreak';
  readonly lastTeamStanding: boolean;
  readonly decisive: boolean;
  readonly beatsPlayed: number;
  readonly standings: readonly TeamStanding[];
}

export interface ReplayFrame {
  readonly beat: number;
  readonly actions: readonly SeatAction[];
  readonly tileDiffs: readonly TileDiff[];
  readonly players: readonly PlayerSnapshot[];
  readonly beds: readonly BedSnapshot[];
  readonly goldPads: readonly GoldPadSnapshot[];
  readonly events: readonly MatchEvent[];
  readonly teamChat: readonly (readonly ChatMessage[])[];
  readonly globalChat: readonly ChatMessage[];
  readonly stateHash: string;
}

export interface MatchTelemetry {
  readonly totalBeats: number;
  readonly decisiveWin: boolean;
  readonly lastTeamStanding: boolean;
  readonly suddenDeathTriggered: boolean;
  readonly bedsBrokenByPlayers: number;
  readonly bedsDestroyedBySuddenDeath: number;
  readonly totalKills: number;
  readonly totalFinalKills: number;
  readonly totalVoidKills: number;
  readonly totalSwordsBought: number;
  readonly totalShieldsBought: number;
  readonly totalBombsUsed: number;
  readonly totalBlocksPlaced: number;
  readonly totalBlocksBroken: number;
  readonly totalGoldCollected: number;
  readonly totalGoldLooted: number;
  readonly totalGoldShared: number;
  readonly totalTeamChatMessages: number;
  readonly totalGlobalChatMessages: number;
}

export interface SkySiegeReplayRecord {
  readonly version: 'skysiege.v1';
  readonly seed: number;
  readonly mapSize: number;
  readonly config: SkySiegeConfig;
  readonly initialTiles: readonly TileKind[];
  readonly frames: readonly ReplayFrame[];
  readonly finished: boolean;
  readonly finalResult: FinalResult | null;
  readonly telemetry: MatchTelemetry;
  readonly meta?: {
    readonly teamModels?: readonly [string, string, string, string];
    readonly mode?: string;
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
  readonly kind: 'bed' | 'bomb' | 'void_kill' | 'final_kill' | 'sudden_death';
  readonly label: string;
  readonly team?: TeamId;
}

export interface LoadedReplay {
  readonly id: string;
  readonly label: string;
  readonly record: SkySiegeReplayRecord;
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

export interface SkySiegeViewerHandle {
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
  loadRecord(record: SkySiegeReplayRecord, label?: string, id?: string): void;
  resetCamera(): void;
}

declare global {
  interface Window {
    __skySiegeViewer?: SkySiegeViewerHandle;
  }
}
