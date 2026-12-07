/**
 * Core types, constants, catalogs, actions, and replay schema (bedwars.v1)
 * for the deterministic 4-Team Minecraft BedWars voxel engine.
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

export const SEAT_TAGS: readonly [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
] = ['R0', 'R1', 'B2', 'B3', 'G4', 'G5', 'Y6', 'Y7'] as const;

export function teamOfSeat(seatId: SeatId): TeamId {
  return Math.floor(seatId / 2) as TeamId;
}

export function teammateOfSeat(seatId: SeatId): SeatId {
  return (seatId ^ 1) as SeatId;
}

export function teamSeats(team: TeamId): readonly [SeatId, SeatId] {
  return [(team * 2) as SeatId, (team * 2 + 1) as SeatId];
}

export interface Point {
  readonly x: number;
  readonly z: number;
}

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

export type CurrencyItemId = 'iron' | 'gold' | 'diamond' | 'emerald';

export type InventoryItemId =
  | CurrencyItemId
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

export const SWORD_DAMAGE: readonly [number, number, number, number] = [4, 6, 8, 10] as const;
export const SWORD_NAMES: readonly [string, string, string, string] = [
  'wood',
  'stone',
  'iron',
  'diamond',
] as const;

export const ARMOR_REDUCTION: readonly [number, number, number, number] = [0, 1, 2, 3] as const;
export const ARMOR_NAMES: readonly [string, string, string, string] = [
  'leather',
  'chain',
  'iron',
  'diamond',
] as const;

export type ShopItemId =
  | 'wool'
  | 'endstone'
  | 'obsidian'
  | 'stone_sword'
  | 'iron_sword'
  | 'diamond_sword'
  | 'chain_armor'
  | 'iron_armor'
  | 'diamond_armor'
  | 'pickaxe'
  | 'tnt'
  | 'pearl'
  | 'gapple';

export interface ShopItemSpec {
  readonly id: ShopItemId;
  readonly currency: CurrencyItemId;
  readonly cost: number;
  readonly kind: 'stack' | 'sword' | 'armor' | 'pickaxe';
  readonly grantItem?: InventoryItemId;
  readonly grantAmount?: number;
  readonly tier?: 1 | 2 | 3;
}

export const SHOP_CATALOG: Readonly<Record<ShopItemId, ShopItemSpec>> = {
  wool: { id: 'wool', currency: 'iron', cost: 4, kind: 'stack', grantItem: 'wool', grantAmount: 16 },
  endstone: {
    id: 'endstone',
    currency: 'iron',
    cost: 24,
    kind: 'stack',
    grantItem: 'endstone',
    grantAmount: 4,
  },
  obsidian: {
    id: 'obsidian',
    currency: 'emerald',
    cost: 4,
    kind: 'stack',
    grantItem: 'obsidian',
    grantAmount: 4,
  },
  stone_sword: { id: 'stone_sword', currency: 'iron', cost: 10, kind: 'sword', tier: 1 },
  iron_sword: { id: 'iron_sword', currency: 'gold', cost: 7, kind: 'sword', tier: 2 },
  diamond_sword: { id: 'diamond_sword', currency: 'emerald', cost: 4, kind: 'sword', tier: 3 },
  chain_armor: { id: 'chain_armor', currency: 'iron', cost: 24, kind: 'armor', tier: 1 },
  iron_armor: { id: 'iron_armor', currency: 'gold', cost: 12, kind: 'armor', tier: 2 },
  diamond_armor: { id: 'diamond_armor', currency: 'emerald', cost: 6, kind: 'armor', tier: 3 },
  pickaxe: { id: 'pickaxe', currency: 'iron', cost: 10, kind: 'pickaxe' },
  tnt: { id: 'tnt', currency: 'gold', cost: 4, kind: 'stack', grantItem: 'tnt', grantAmount: 1 },
  pearl: { id: 'pearl', currency: 'emerald', cost: 4, kind: 'stack', grantItem: 'pearl', grantAmount: 1 },
  gapple: {
    id: 'gapple',
    currency: 'gold',
    cost: 3,
    kind: 'stack',
    grantItem: 'gapple',
    grantAmount: 1,
  },
} as const;

export type TeamUpgradeId = 'sharpness' | 'protection' | 'forge';

export interface TeamUpgradeSpec {
  readonly id: TeamUpgradeId;
  readonly costDiamonds: number;
  readonly description: string;
}

export const TEAM_UPGRADES: Readonly<Record<TeamUpgradeId, TeamUpgradeSpec>> = {
  sharpness: { id: 'sharpness', costDiamonds: 4, description: '+2 melee damage for team' },
  protection: { id: 'protection', costDiamonds: 4, description: '+2 armor reduction for team' },
  forge: { id: 'forge', costDiamonds: 3, description: '+5 iron/beat and +1 gold/beat at home gen' },
} as const;

export type DefenseMaterial = 'wool' | 'endstone' | 'obsidian';

export interface DefenseMaterialSpec {
  readonly kind: DefenseMaterial;
  readonly itemCost: number;
  readonly maxHp: number;
}

export const DEFENSE_SPECS: Readonly<Record<DefenseMaterial, DefenseMaterialSpec>> = {
  wool: { kind: 'wool', itemCost: 8, maxHp: 2 },
  endstone: { kind: 'endstone', itemCost: 4, maxHp: 4 },
  obsidian: { kind: 'obsidian', itemCost: 4, maxHp: 8 },
} as const;

export const MAX_DEFENSE_LAYERS = 3 as const;

export interface DefenseLayer {
  kind: DefenseMaterial;
  hp: number;
  maxHp: number;
}

export interface BedState {
  readonly team: TeamId;
  readonly x: number;
  readonly z: number;
  alive: boolean;
  defenseLayers: DefenseLayer[];
  brokenAtBeat: number | null;
  brokenBySeat: SeatId | null;
}

export type GeneratorKind = 'home' | 'diamond' | 'emerald';

export interface GeneratorState {
  readonly id: string;
  readonly kind: GeneratorKind;
  readonly team: TeamId | null;
  readonly x: number;
  readonly z: number;
  iron: number;
  gold: number;
  diamond: number;
  emerald: number;
}

export interface TeamChestState {
  readonly team: TeamId;
  readonly x: number;
  readonly z: number;
  inv: Inventory;
}

export interface TeamUpgradesState {
  sharpness: boolean;
  protection: boolean;
  forge: boolean;
}

export interface IslandBounds {
  readonly team: TeamId;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly bed: Point;
  readonly gen: Point;
  readonly chest: Point;
  readonly shop: Point;
  readonly spawns: readonly [Point, Point];
}

export type PlayerStatus = 'alive' | 'respawning' | 'eliminated';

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

export interface PlayerState {
  readonly seatId: SeatId;
  readonly tag: string;
  readonly team: TeamId;
  readonly spawnX: number;
  readonly spawnZ: number;
  x: number;
  z: number;
  hp: number;
  readonly maxHp: number;
  status: PlayerStatus;
  respawnTimer: number;
  swordTier: SwordTier;
  armorTier: ArmorTier;
  hasPickaxe: boolean;
  inv: Inventory;
  stats: PlayerStats;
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
  | 'kill'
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

export interface ActionChat {
  readonly chatTeam?: string;
  readonly chatAll?: string;
}

export type SeatAction =
  | ({ readonly type: 'wait' } & ActionChat)
  | ({ readonly type: 'move'; readonly x: number; readonly z: number } & ActionChat)
  | ({ readonly type: 'bridge'; readonly x: number; readonly z: number } & ActionChat)
  | ({ readonly type: 'break'; readonly x: number; readonly z: number } & ActionChat)
  | ({ readonly type: 'attack'; readonly target: SeatId | 'bed' } & ActionChat)
  | ({ readonly type: 'break_bed' } & ActionChat)
  | ({ readonly type: 'buy'; readonly item: ShopItemId; readonly count?: number } & ActionChat)
  | ({ readonly type: 'upgrade'; readonly upgrade: TeamUpgradeId } & ActionChat)
  | ({ readonly type: 'fortify'; readonly material: DefenseMaterial } & ActionChat)
  | ({ readonly type: 'tnt'; readonly x?: number; readonly z?: number } & ActionChat)
  | ({ readonly type: 'pearl'; readonly x: number; readonly z: number } & ActionChat)
  | ({ readonly type: 'heal' } & ActionChat)
  | ({
      readonly type: 'give';
      readonly target: SeatId | 'chest';
      readonly item: InventoryItemId;
      readonly amount: number;
    } & ActionChat)
  | ({ readonly type: 'withdraw'; readonly item: InventoryItemId; readonly amount: number } & ActionChat);

export interface BedwarsConfig {
  readonly maxBeats: number;
  readonly suddenDeathBeat: number;
  readonly respawnBeats: number;
  readonly maxHp: number;
  readonly visionRadius: number;
  readonly moveRange: number;
  readonly attackCloseRange: number;
  readonly meleeRange: number;
  readonly bedBreakRange: number;
  readonly tntRange: number;
  readonly pearlRange: number;
  readonly genCollectRange: number;
  readonly bridgeKnockbackHpThreshold: number;
  readonly healAmount: number;
  readonly homeIronPerBeat: number;
  readonly homeIronForgePerBeat: number;
  readonly homeIronCap: number;
  readonly homeGoldInterval: number;
  readonly homeGoldCap: number;
  readonly diamondInterval: number;
  readonly diamondCap: number;
  readonly emeraldInterval: number;
  readonly emeraldCap: number;
}

export const DEFAULT_CONFIG: BedwarsConfig = {
  maxBeats: 60,
  suddenDeathBeat: 45,
  respawnBeats: 3,
  maxHp: 20,
  visionRadius: 16,
  moveRange: 4,
  attackCloseRange: 2,
  meleeRange: 2,
  bedBreakRange: 2,
  tntRange: 3,
  pearlRange: 14,
  genCollectRange: 2,
  bridgeKnockbackHpThreshold: 6,
  healAmount: 8,
  homeIronPerBeat: 3,
  homeIronForgePerBeat: 5,
  homeIronCap: 24,
  homeGoldInterval: 2,
  homeGoldCap: 10,
  diamondInterval: 4,
  diamondCap: 4,
  emeraldInterval: 5,
  emeraldCap: 3,
};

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

export interface MatchState {
  readonly seed: number;
  readonly config: BedwarsConfig;
  beat: number;
  suddenDeathTriggered: boolean;
  finished: boolean;
  finalResult: FinalResult | null;
  tiles: TileKind[];
  readonly islands: readonly [IslandBounds, IslandBounds, IslandBounds, IslandBounds];
  beds: [BedState, BedState, BedState, BedState];
  generators: GeneratorState[];
  chests: [TeamChestState, TeamChestState, TeamChestState, TeamChestState];
  upgrades: [TeamUpgradesState, TeamUpgradesState, TeamUpgradesState, TeamUpgradesState];
  players: [
    PlayerState,
    PlayerState,
    PlayerState,
    PlayerState,
    PlayerState,
    PlayerState,
    PlayerState,
    PlayerState,
  ];
  events: MatchEvent[];
  teamChat: [ChatMessage[], ChatMessage[], ChatMessage[], ChatMessage[]];
  globalChat: ChatMessage[];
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
  readonly finalResult: FinalResult;
  readonly telemetry: MatchTelemetry;
  readonly meta: {
    readonly teamModels: readonly [string, string, string, string];
  };
}

export function createEmptyInventory(): Inventory {
  return {
    iron: 0,
    gold: 0,
    diamond: 0,
    emerald: 0,
    wool: 0,
    endstone: 0,
    obsidian: 0,
    tnt: 0,
    pearl: 0,
    gapple: 0,
  };
}

export function cloneInventory(inv: Inventory): Inventory {
  return { ...inv };
}

export function createEmptyPlayerStats(): PlayerStats {
  return {
    kills: 0,
    finalKills: 0,
    voidKills: 0,
    deaths: 0,
    bedsBroken: 0,
    damageDealt: 0,
    blocksPlaced: 0,
    blocksBroken: 0,
    itemsBought: 0,
    upgradesBought: 0,
    tntUsed: 0,
    pearlsUsed: 0,
    gapplesUsed: 0,
    itemsShared: 0,
  };
}
