/**
 * Sky Siege — 30×30 Floating Sky Arena generator with exact 90° rotational symmetry.
 *
 * Symmetry transform: R(x, z) = (29 - z, x)
 *   - Team 0 Red    (NW): (2..6,   2..6),   Bed (3,3),   Home Gold Pad (5,5),   Spawns (4,5), (5,4)
 *   - Team 1 Blue   (NE): (23..27, 2..6),   Bed (26,3),  Home Gold Pad (24,5),  Spawns (24,4), (25,5)
 *   - Team 2 Green  (SE): (23..27, 23..27), Bed (26,26), Home Gold Pad (24,24), Spawns (25,24), (24,25)
 *   - Team 3 Yellow (SW): (2..6,   23..27), Bed (3,26),  Home Gold Pad (5,24),  Spawns (5,25), (4,24)
 *   - Center Gold Mine Island: 6×6 at (12..17, 12..17), stone interior + obsidian_trim border,
 *     4 symmetric Center Gold Pads at (14,14), (15,14), (15,15), (14,15).
 */

import {
  MAP_SIZE,
  TEAM_NAMES,
  bedTileForTeam,
  islandTileForTeam,
  tileIndex,
  type BedState,
  type GoldPadState,
  type IslandSpec,
  type Point,
  type TeamId,
  type TileKind,
} from './types.ts';

export function rotate90(p: Point): Point {
  return { x: MAP_SIZE - 1 - p.z, z: p.x };
}

export function rotatePointK(p: Point, k: number): Point {
  let cur: Point = { x: p.x, z: p.z };
  const steps = ((k % 4) + 4) % 4;
  for (let i = 0; i < steps; i++) {
    cur = rotate90(cur);
  }
  return cur;
}

export function rotateTileKind90(tile: TileKind): TileKind {
  if (tile.startsWith('island_')) {
    const t = parseInt(tile.slice(7), 10);
    return `island_${(t + 1) % 4}` as TileKind;
  }
  if (tile.startsWith('bed_')) {
    const t = parseInt(tile.slice(4), 10);
    return `bed_${(t + 1) % 4}` as TileKind;
  }
  if (tile.startsWith('wool_')) {
    const t = parseInt(tile.slice(5), 10);
    return `wool_${(t + 1) % 4}` as TileKind;
  }
  return tile;
}

export const CENTER_ISLAND_BOUNDS = {
  minX: 12,
  maxX: 17,
  minZ: 12,
  maxZ: 17,
} as const;

export const CENTER_GOLD_PADS: readonly Point[] = [
  { x: 14, z: 14 },
  { x: 15, z: 14 },
  { x: 15, z: 15 },
  { x: 14, z: 15 },
];

export interface ArenaSpec {
  mapSize: number;
  islands: readonly [IslandSpec, IslandSpec, IslandSpec, IslandSpec];
  centerBounds: typeof CENTER_ISLAND_BOUNDS;
  centerPads: readonly Point[];
  tiles: TileKind[];
  beds: BedState[];
  goldPads: GoldPadState[];
}

function buildIslandSpec(team: TeamId): IslandSpec {
  // Derive every team island strictly by applying R^team to Team 0 Red!
  const corners = [
    rotatePointK({ x: 2, z: 2 }, team),
    rotatePointK({ x: 6, z: 6 }, team),
  ];
  const minX = Math.min(corners[0]!.x, corners[1]!.x);
  const maxX = Math.max(corners[0]!.x, corners[1]!.x);
  const minZ = Math.min(corners[0]!.z, corners[1]!.z);
  const maxZ = Math.max(corners[0]!.z, corners[1]!.z);

  const bed = rotatePointK({ x: 3, z: 3 }, team);
  const homePad = rotatePointK({ x: 5, z: 5 }, team);
  const spawn0 = rotatePointK({ x: 4, z: 5 }, team);
  const spawn1 = rotatePointK({ x: 5, z: 4 }, team);

  return {
    team,
    name: TEAM_NAMES[team],
    minX,
    maxX,
    minZ,
    maxZ,
    bed,
    homePad,
    spawns: [spawn0, spawn1],
  };
}

export const TEAM_ISLANDS: readonly [IslandSpec, IslandSpec, IslandSpec, IslandSpec] = [
  buildIslandSpec(0),
  buildIslandSpec(1),
  buildIslandSpec(2),
  buildIslandSpec(3),
];

export function isOnHomeIsland(team: TeamId, x: number, z: number): boolean {
  const isl = TEAM_ISLANDS[team];
  return x >= isl.minX && x <= isl.maxX && z >= isl.minZ && z <= isl.maxZ;
}

export function isOnCenterIsland(x: number, z: number): boolean {
  return (
    x >= CENTER_ISLAND_BOUNDS.minX &&
    x <= CENTER_ISLAND_BOUNDS.maxX &&
    z >= CENTER_ISLAND_BOUNDS.minZ &&
    z <= CENTER_ISLAND_BOUNDS.maxZ
  );
}

export function buildArena(padGoldCap = 6): ArenaSpec {
  const tiles: TileKind[] = new Array<TileKind>(MAP_SIZE * MAP_SIZE).fill('void');

  // 1. Place 4 symmetric Team Home Islands
  const beds: BedState[] = [];
  const goldPads: GoldPadState[] = [];

  for (const isl of TEAM_ISLANDS) {
    const islTile = islandTileForTeam(isl.team);
    for (let z = isl.minZ; z <= isl.maxZ; z++) {
      for (let x = isl.minX; x <= isl.maxX; x++) {
        tiles[tileIndex(x, z)] = islTile;
      }
    }
    tiles[tileIndex(isl.bed.x, isl.bed.z)] = bedTileForTeam(isl.team);
    tiles[tileIndex(isl.homePad.x, isl.homePad.z)] = 'gold_pad';

    beds.push({
      team: isl.team,
      x: isl.bed.x,
      z: isl.bed.z,
      alive: true,
      shield: false,
      brokenAtBeat: null,
      brokenBySeat: null,
    });

    goldPads.push({
      id: `home_${isl.team}`,
      kind: 'home',
      team: isl.team,
      x: isl.homePad.x,
      z: isl.homePad.z,
      gold: 0,
      maxGold: padGoldCap,
    });
  }

  // 2. Place 6×6 Center Gold Mine Island with obsidian_trim border & stone interior
  for (let z = CENTER_ISLAND_BOUNDS.minZ; z <= CENTER_ISLAND_BOUNDS.maxZ; z++) {
    for (let x = CENTER_ISLAND_BOUNDS.minX; x <= CENTER_ISLAND_BOUNDS.maxX; x++) {
      const isBorder =
        x === CENTER_ISLAND_BOUNDS.minX ||
        x === CENTER_ISLAND_BOUNDS.maxX ||
        z === CENTER_ISLAND_BOUNDS.minZ ||
        z === CENTER_ISLAND_BOUNDS.maxZ;
      tiles[tileIndex(x, z)] = isBorder ? 'obsidian_trim' : 'stone';
    }
  }

  // 3. Place 4 symmetric Center Gold Pads
  CENTER_GOLD_PADS.forEach((p, idx) => {
    tiles[tileIndex(p.x, p.z)] = 'gold_pad';
    goldPads.push({
      id: `center_${idx}`,
      kind: 'center',
      team: null,
      x: p.x,
      z: p.z,
      gold: 0,
      maxGold: padGoldCap,
    });
  });

  return {
    mapSize: MAP_SIZE,
    islands: TEAM_ISLANDS,
    centerBounds: CENTER_ISLAND_BOUNDS,
    centerPads: CENTER_GOLD_PADS,
    tiles,
    beds,
    goldPads,
  };
}

/**
 * Verifies exact 90° rotational symmetry of the initial arena tiles, beds, pads, and spawns.
 */
export function assertArenaRotationalSymmetry(arena: ArenaSpec): void {
  for (let z = 0; z < MAP_SIZE; z++) {
    for (let x = 0; x < MAP_SIZE; x++) {
      const t = arena.tiles[tileIndex(x, z)]!;
      const r = rotate90({ x, z });
      const rt = arena.tiles[tileIndex(r.x, r.z)]!;
      const expected = rotateTileKind90(t);
      if (rt !== expected) {
        throw new Error(
          `Symmetry violation at (${x},${z})=${t} -> R=(${r.x},${r.z})=${rt} (expected ${expected})`,
        );
      }
    }
  }
  for (let team = 0; team < 4; team++) {
    const next = (team + 1) % 4;
    const isl = arena.islands[team]!;
    const nextIsl = arena.islands[next]!;
    const rBed = rotate90(isl.bed);
    if (rBed.x !== nextIsl.bed.x || rBed.z !== nextIsl.bed.z) {
      throw new Error(`Bed symmetry violation for team ${team}`);
    }
    const rPad = rotate90(isl.homePad);
    if (rPad.x !== nextIsl.homePad.x || rPad.z !== nextIsl.homePad.z) {
      throw new Error(`Home pad symmetry violation for team ${team}`);
    }
    for (let i = 0; i < 2; i++) {
      const rSpawn = rotate90(isl.spawns[i]!);
      if (rSpawn.x !== nextIsl.spawns[i]!.x || rSpawn.z !== nextIsl.spawns[i]!.z) {
        throw new Error(`Spawn ${i} symmetry violation for team ${team}`);
      }
    }
  }
}
