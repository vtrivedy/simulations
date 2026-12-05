import { createRng } from './rng.ts';
import {
  DEPTH,
  DIRS_SIDE_0,
  DIR_VECTORS,
  WIDTH,
  isInside,
  mirrorCoord,
  tileIndex,
  type MapFamily,
  type TeamId,
  type TeamSize,
  type Tile,
  type TileHeight,
  type TileKind,
} from './types.ts';

const STANDARD_PEDESTALS: readonly [readonly [number, number], readonly [number, number]] = [
  [3, 11],
  [44, 12],
] as const;

const BROKEN_RIVER_PEDESTALS: readonly [readonly [number, number], readonly [number, number]] = [
  [10, 11],
  [37, 12],
] as const;

const STANDARD_SIDE_0_SPAWNS: readonly (readonly [number, number])[] = [
  [5, 4],
  [5, 8],
  [5, 11],
  [5, 15],
  [5, 19],
  [7, 11],
] as const;

const STANDARD_SIDE_0_SPAWNS_3V3: readonly (readonly [number, number])[] = [
  [5, 4],
  [5, 11],
  [5, 19],
] as const;

const STANDARD_SIDE_0_SPAWNS_4V4: readonly (readonly [number, number])[] = [
  [5, 4],
  [5, 19],
  [5, 11],
  [7, 11],
] as const;

const BROKEN_RIVER_SIDE_0_SPAWNS: readonly (readonly [number, number])[] = [
  [12, 6],
  [12, 10],
  [14, 11],
  [14, 12],
  [12, 14],
  [12, 17],
] as const;

const BROKEN_RIVER_SIDE_0_SPAWNS_3V3: readonly (readonly [number, number])[] = [
  [13, 5],
  [14, 11],
  [13, 18],
] as const;

const BROKEN_RIVER_SIDE_0_SPAWNS_4V4: readonly (readonly [number, number])[] = [
  [13, 4],
  [13, 19],
  [14, 11],
  [13, 12],
] as const;

function side0SpawnsFor(
  family: MapFamily,
  teamSize: TeamSize
): readonly (readonly [number, number])[] {
  if (family === 'broken_river') {
    if (teamSize === 3) return BROKEN_RIVER_SIDE_0_SPAWNS_3V3;
    if (teamSize === 4) return BROKEN_RIVER_SIDE_0_SPAWNS_4V4;
    return BROKEN_RIVER_SIDE_0_SPAWNS;
  }
  if (teamSize === 3) return STANDARD_SIDE_0_SPAWNS_3V3;
  if (teamSize === 4) return STANDARD_SIDE_0_SPAWNS_4V4;
  return STANDARD_SIDE_0_SPAWNS;
}

/**
 * Exact 180-degree rotationally symmetric home pedestals per map family.
 */
export function pedestalsForFamily(
  family: MapFamily = 'twin_bridges'
): readonly [readonly [number, number], readonly [number, number]] {
  return family === 'broken_river' ? BROKEN_RIVER_PEDESTALS : STANDARD_PEDESTALS;
}

/**
 * Exact 180-degree rotationally symmetric spawn slots per map family ([side0, side1]).
 */
export function spawnsForFamily(
  family: MapFamily = 'twin_bridges',
  teamSize: TeamSize = 6
): readonly [readonly (readonly [number, number])[], readonly (readonly [number, number])[]] {
  const side0 = side0SpawnsFor(family, teamSize);
  const side1 = side0.map(([sx, sz]) => mirrorCoord(sx, sz) as readonly [number, number]);
  return [side0, side1];
}

/**
 * Exact 180-degree rotationally symmetric home pedestal for a side.
 */
export function homePosition(side: TeamId, family: MapFamily = 'twin_bridges'): [number, number] {
  const [h0, h1] = pedestalsForFamily(family);
  return side === 0 ? [h0[0], h0[1]] : [h1[0], h1[1]];
}

/**
 * Exact 180-degree rotationally symmetric spawn slots.
 * Seat slot (id % teamSize) on Side 1 is the exact 180-degree mirror of slot (id % teamSize) on Side 0.
 */
export function spawnPosition(
  seatId: number,
  side: TeamId,
  family: MapFamily = 'twin_bridges',
  teamSize: TeamSize = 6
): { x: number; z: number } {
  const slot = ((seatId % teamSize) + teamSize) % teamSize;
  const side0 = side0SpawnsFor(family, teamSize);
  const [sx, sz] = side0[slot]!;
  if (side === 0) {
    return { x: sx, z: sz };
  }
  const [mx, mz] = mirrorCoord(sx, sz);
  return { x: mx, z: mz };
}

function setSym(
  tiles: Tile[],
  x: number,
  z: number,
  kind: TileKind,
  height: TileHeight,
  fixedSurface = false
): void {
  if (!isInside(x, z)) return;
  const [mx, mz] = mirrorCoord(x, z);
  const idxA = tileIndex(x, z);
  const idxB = tileIndex(mx, mz);
  tiles[idxA] = fixedSurface
    ? { x, z, kind, height, fixedSurface: true }
    : { x, z, kind, height };
  tiles[idxB] = fixedSurface
    ? { x: mx, z: mz, kind, height, fixedSurface: true }
    : { x: mx, z: mz, kind, height };
}

function isProtectedCoord(x: number, z: number, family: MapFamily = 'twin_bridges'): boolean {
  const [h0x, h0z] = homePosition(0, family);
  const [h1x, h1z] = homePosition(1, family);
  if (Math.abs(x - h0x) <= 1 && Math.abs(z - h0z) <= 1) return true;
  if (Math.abs(x - h1x) <= 1 && Math.abs(z - h1z) <= 1) return true;
  for (const ts of [6, 4, 3] as const) {
    for (let slot = 0; slot < ts; slot++) {
      const s0 = spawnPosition(slot, 0, family, ts);
      const s1 = spawnPosition(slot, 1, family, ts);
      if ((x === s0.x && z === s0.z) || (x === s1.x && z === s1.z)) return true;
    }
  }
  if (family === 'broken_river') {
    // Keep bridgehead approaches clear on both banks for all 3 equal 1-plank crossings (z=4, 11/12, 19)
    if ((x === 21 || x === 26) && (z === 4 || z === 11 || z === 12 || z === 19)) return true;
  }
  return false;
}

function setSymSafe(
  tiles: Tile[],
  x: number,
  z: number,
  kind: TileKind,
  height: TileHeight,
  fixedSurface = false,
  family: MapFamily = 'twin_bridges'
): void {
  const [mx, mz] = mirrorCoord(x, z);
  if (isProtectedCoord(x, z, family) || isProtectedCoord(mx, mz, family)) return;
  setSym(tiles, x, z, kind, height, fixedSurface);
}

function buildTwinBridges(tiles: Tile[], seed: number): void {
  const rng = createRng(seed ^ 0x13579bdf);

  // Central chasm x = 22..25
  for (let z = 0; z < DEPTH; z++) {
    for (let x = 22; x <= 23; x++) {
      setSym(tiles, x, z, 'void', 0);
    }
  }

  // Twin primary flank bridges (2 tiles wide: northZ & symmetric southZ are indestructible core spans;
  // adjacent lane northZ + 1 remains destructible)
  const northZ = rng.nextInt(3, 5);
  for (let x = 22; x <= 25; x++) {
    setSym(tiles, x, northZ, 'plank', 0, true);
    setSym(tiles, x, northZ + 1, 'plank', 0);
  }

  // Secondary complete mid-lane crossing
  const midZ = rng.nextInt(8, 9);
  for (let x = 22; x <= 25; x++) {
    setSym(tiles, x, midZ, 'plank', 0);
  }

  // Center express 1-plank gap crossings:
  // z = 11 has planks at 22, 23, 25 and void at 24; mirror z = 12 has planks at 25, 24, 22 and void at 23.
  setSym(tiles, 22, 11, 'plank', 0);
  setSym(tiles, 23, 11, 'plank', 0);
  setSym(tiles, 25, 11, 'plank', 0);
  setSym(tiles, 24, 11, 'void', 0);

  // Elevated lookout platforms near bridges (height 1 ramps + height 2 perch)
  const overlookX = rng.nextInt(17, 19);
  const overlookZ = northZ + 2;
  setSymSafe(tiles, overlookX, overlookZ, 'rock', 2, true);
  setSymSafe(tiles, overlookX - 1, overlookZ, 'grass', 1);
  setSymSafe(tiles, overlookX, overlookZ + 1, 'grass', 1);

  // Mid-field elevation terrace
  const terraceX = rng.nextInt(12, 14);
  const terraceZ = rng.nextInt(4, 7);
  setSymSafe(tiles, terraceX, terraceZ, 'grass', 1);
  setSymSafe(tiles, terraceX + 1, terraceZ, 'grass', 1);
  setSymSafe(tiles, terraceX, terraceZ + 1, 'rock', 2, true);

  // Destructible dirt cover walls protecting approaches & flanks
  const dirtX1 = rng.nextInt(9, 11);
  const dirtZ1 = rng.nextInt(9, 12);
  for (let dz = -1; dz <= 1; dz++) {
    setSymSafe(tiles, dirtX1, dirtZ1 + dz, 'dirt', 2);
  }

  const dirtX2 = rng.nextInt(15, 18);
  const dirtZ2 = rng.nextInt(14, 18);
  setSymSafe(tiles, dirtX2, dirtZ2, 'dirt', 2);
  setSymSafe(tiles, dirtX2, dirtZ2 + 1, 'dirt', 2);

  // Indestructible rock pillars for tactical LOS breaks
  const pillarCount = 4;
  for (let i = 0; i < pillarCount; i++) {
    const px = rng.nextInt(8, 20);
    const pz = rng.nextInt(2, 21);
    // Avoid blocking bridgeheads directly
    if (px >= 20 && (pz === northZ || pz === northZ + 1 || pz === midZ || pz === 11 || pz === 12)) {
      continue;
    }
    setSymSafe(tiles, px, pz, 'rock', 2, true);
  }
}

function buildHighRidge(tiles: Tile[], seed: number): void {
  const rng = createRng(seed ^ 0x2468ace1);

  // Central chasm x = 22..25
  for (let z = 0; z < DEPTH; z++) {
    for (let x = 22; x <= 23; x++) {
      setSym(tiles, x, z, 'void', 0);
    }
  }

  // Elevated central spine ridge on both banks (x = 18..21 mirrored to 26..29)
  for (let z = 6; z <= 17; z++) {
    setSymSafe(tiles, 19, z, 'grass', 1);
    setSymSafe(tiles, 20, z, 'grass', 1);
    setSymSafe(tiles, 21, z, 'grass', 1);
  }
  // Ramps up from west/east onto the ridge at multiple z slots
  for (const rz of [6, 10, 13, 17]) {
    setSymSafe(tiles, 18, rz, 'grass', 1);
  }

  // Sniper perches (height 2) along ridge flanks with height 1 adjacency
  const perchZ1 = rng.nextInt(7, 9);
  const perchZ2 = rng.nextInt(14, 16);
  setSymSafe(tiles, 20, perchZ1, 'rock', 2, true);
  setSymSafe(tiles, 20, perchZ2, 'rock', 2, true);

  // Destructible dirt breastworks along x = 18 blocking direct sight across ridge
  for (const bz of [8, 9, 11, 12, 15, 16]) {
    setSymSafe(tiles, 18, bz, 'dirt', 2);
  }

  // High central bridge across chasm at height 1 (z = 11 and mirrored z = 12)
  for (let x = 22; x <= 25; x++) {
    setSym(tiles, x, 11, 'plank', 1);
  }

  // Low flank complete crossings at north/south (indestructible core spans)
  const flankZ = rng.nextInt(2, 4);
  for (let x = 22; x <= 25; x++) {
    setSym(tiles, x, flankZ, 'plank', 0, true);
  }

  // Mid-ridge 1-plank gap shortcut at z = 7 (mirrored z = 16)
  setSym(tiles, 22, 7, 'plank', 1);
  setSym(tiles, 23, 7, 'plank', 1);
  setSym(tiles, 25, 7, 'plank', 1);
  setSym(tiles, 24, 7, 'void', 0);

  // Base cover walls (dirt) & rock anchors
  const coverX = rng.nextInt(10, 12);
  const coverZ = rng.nextInt(9, 13);
  setSymSafe(tiles, coverX, coverZ, 'dirt', 2);
  setSymSafe(tiles, coverX, coverZ + 1, 'dirt', 2);

  for (let i = 0; i < 4; i++) {
    const rx = rng.nextInt(9, 16);
    const rz = rng.nextInt(2, 21);
    setSymSafe(tiles, rx, rz, 'rock', rng.nextInt(1, 2) as TileHeight, true);
  }
}

function buildSplitIslands(tiles: Tile[], seed: number): void {
  const rng = createRng(seed ^ 0x9e3779b1);

  // Main central chasm x = 22..25
  for (let z = 0; z < DEPTH; z++) {
    for (let x = 22; x <= 23; x++) {
      setSym(tiles, x, z, 'void', 0);
    }
  }

  // Inner water channels x = 15..16 (mirrored 31..32) creating forward islands at x = 17..21
  for (let z = 1; z <= 22; z++) {
    setSymSafe(tiles, 15, z, 'void', 0);
    setSymSafe(tiles, 16, z, 'void', 0);
  }
  // Horizontal canal splitting north & south forward islands at z = 10..11? Keep z = 11..12 as center stepping stone!
  for (let x = 17; x <= 21; x++) {
    setSymSafe(tiles, x, 9, 'void', 0);
    setSymSafe(tiles, x, 14, 'void', 0);
  }

  // Bridges from mainland (x=14) to north island, center island, and south island
  // Mark northLinkZ (and its mirror) + center z=11 (and mirror z=12) fixedSurface so core routes cannot be severed
  const northLinkZ = rng.nextInt(3, 6);
  const southLinkZ = rng.nextInt(16, 19);
  for (let x = 15; x <= 16; x++) {
    setSym(tiles, x, northLinkZ, 'plank', 0, true);
    setSym(tiles, x, 11, 'plank', 0, true);
    setSym(tiles, x, southLinkZ, 'plank', 0);
  }

  // 1-plank shortcut across inner canal between north island & center island
  setSym(tiles, 19, 9, 'void', 0); // already void; flanking tiles at z=8,10 are grass so 1 plank connects them!

  // Crossings across main central chasm x = 22..25:
  // 1) North island crossing (complete, fixedSurface) + mirror south island crossing (complete, fixedSurface)
  const crossNorthZ = rng.nextInt(4, 6);
  for (let x = 22; x <= 25; x++) {
    setSym(tiles, x, crossNorthZ, 'plank', 0, true);
  }
  // 2) Center island crossing at z = 11 (complete, fixedSurface; mirror z = 12 also fixedSurface)
  for (let x = 22; x <= 25; x++) {
    setSym(tiles, x, 11, 'plank', 0, true);
  }
  // 3) Mid-island 1-plank gap crossing at z = 7 (mirrored z = 16)
  setSym(tiles, 22, 7, 'plank', 0);
  setSym(tiles, 23, 7, 'plank', 0);
  setSym(tiles, 25, 7, 'plank', 0);
  setSym(tiles, 24, 7, 'void', 0);

  // Elevated lookout points on islands (height 1 grass + height 2 rock perch)
  setSymSafe(tiles, 19, 5, 'grass', 1);
  setSymSafe(tiles, 19, 6, 'rock', 2, true);
  setSymSafe(tiles, 19, 12, 'grass', 1);
  setSymSafe(tiles, 19, 18, 'grass', 1);

  // Dirt cover walls on islands and mainland approaches
  const wallX = rng.nextInt(10, 12);
  const wallZ = rng.nextInt(8, 14);
  setSymSafe(tiles, wallX, wallZ, 'dirt', 2);
  setSymSafe(tiles, wallX, wallZ + 1, 'dirt', 2);
  setSymSafe(tiles, 18, 11, 'dirt', 2);

  // Mainland rock pillars
  for (let i = 0; i < 3; i++) {
    const rx = rng.nextInt(8, 13);
    const rz = rng.nextInt(2, 21);
    setSymSafe(tiles, rx, rz, 'rock', 2, true);
  }
}

function buildBrokenRiver(tiles: Tile[], seed: number): void {
  const rng = createRng(seed ^ 0x51a7c3d9);

  // Full central river x = 22..25 (void)
  for (let z = 0; z < DEPTH; z++) {
    for (let x = 22; x <= 23; x++) {
      setSym(tiles, x, z, 'void', 0);
    }
  }

  // 3 EQUAL spaced 1-plank crossings across x = 22..25 (ALL fixedSurface = false; ZERO walkable at tick 0)
  // 1) North Crossing (z = 4): planks at x = 22, 23, 25; 1-plank gap at (24, 4)
  // 2) South Crossing (z = 19): exact 180-deg mirror -> planks at x = 22, 24, 25; 1-plank gap at (23, 19)
  setSym(tiles, 22, 4, 'plank', 0, false);
  setSym(tiles, 23, 4, 'plank', 0, false);
  setSym(tiles, 25, 4, 'plank', 0, false);
  setSym(tiles, 24, 4, 'void', 0, false);

  // 3) Center Crossings (z = 11 & mirror z = 12):
  //    z = 11: planks at x = 22, 23, 25; 1-plank gap at (24, 11)
  //    z = 12: exact 180-deg mirror -> planks at x = 22, 24, 25; 1-plank gap at (23, 12)
  setSym(tiles, 22, 11, 'plank', 0, false);
  setSym(tiles, 23, 11, 'plank', 0, false);
  setSym(tiles, 25, 11, 'plank', 0, false);
  setSym(tiles, 24, 11, 'void', 0, false);

  // Symmetric tactical cover in x = 15..20 (and mirror x = 27..32);
  // outer bands x = 0..9 and x = 38..47 remain clean open grass, and x = 21 / 26 bridgeheads stay clear.
  // Two height-1 scouting hills per half overlooking the river crossings
  const hillNorthX = rng.nextInt(18, 19);
  const hillNorthZ = rng.nextInt(7, 8);
  setSymSafe(tiles, hillNorthX, hillNorthZ, 'grass', 1, false, 'broken_river');
  setSymSafe(tiles, hillNorthX + 1, hillNorthZ, 'grass', 1, false, 'broken_river');

  const hillSouthX = rng.nextInt(17, 19);
  const hillSouthZ = rng.nextInt(15, 16);
  setSymSafe(tiles, hillSouthX, hillSouthZ, 'grass', 1, false, 'broken_river');

  // Destructible dirt cover screens between spawns and river
  const dirtX1 = rng.nextInt(15, 16);
  const dirtZ1 = rng.nextInt(8, 10);
  setSymSafe(tiles, dirtX1, dirtZ1, 'dirt', 2, false, 'broken_river');
  setSymSafe(tiles, dirtX1, dirtZ1 + 1, 'dirt', 2, false, 'broken_river');

  const dirtX2 = rng.nextInt(18, 20);
  const dirtZ2 = rng.nextInt(14, 16);
  setSymSafe(tiles, dirtX2, dirtZ2, 'dirt', 2, false, 'broken_river');

  // Indestructible rock pillars for LOS & flank cover (never blocking crossing lanes z = 4, 11, 12, 19)
  for (let i = 0; i < 3; i++) {
    const rx = rng.nextInt(15, 20);
    const rz = rng.nextInt(2, 21);
    if (rz === 4 || rz === 11 || rz === 12 || rz === 19) continue;
    setSymSafe(tiles, rx, rz, 'rock', 2, true, 'broken_river');
  }
}

export function canStep(from: Tile, to: Tile): boolean {
  return to.kind !== 'void' && to.height - from.height <= 1;
}

/**
 * Verifies exact 180-degree rotational symmetry across all 48x24 tiles.
 */
export function verifyMapSymmetry(tiles: readonly Tile[]): { ok: boolean; error: string | null } {
  if (tiles.length !== WIDTH * DEPTH) {
    return { ok: false, error: `Expected ${WIDTH * DEPTH} tiles, got ${tiles.length}` };
  }
  for (let z = 0; z < DEPTH; z++) {
    for (let x = 0; x < WIDTH; x++) {
      const a = tiles[tileIndex(x, z)]!;
      const [mx, mz] = mirrorCoord(x, z);
      const b = tiles[tileIndex(mx, mz)]!;
      if (a.kind !== b.kind || a.height !== b.height || Boolean(a.fixedSurface) !== Boolean(b.fixedSurface)) {
        return {
          ok: false,
          error: `Symmetry break at (${x},${z}) [${a.kind}:${a.height}] vs (${mx},${mz}) [${b.kind}:${b.height}]`,
        };
      }
    }
  }
  return { ok: true, error: null };
}

function bfsReachable(tiles: readonly Tile[], startX: number, startZ: number): Uint8Array {
  const startIdx = tileIndex(startX, startZ);
  const visited = new Uint8Array(WIDTH * DEPTH);
  const startTile = tiles[startIdx];
  if (!startTile || startTile.kind === 'void') return visited;
  const queue: number[] = [startIdx];
  visited[startIdx] = 1;

  for (let head = 0; head < queue.length; head++) {
    const curIdx = queue[head]!;
    const cur = tiles[curIdx]!;
    if (cur.kind === 'void') continue;
    for (const dir of DIRS_SIDE_0) {
      const [dx, dz] = DIR_VECTORS[dir];
      const nx = cur.x + dx;
      const nz = cur.z + dz;
      if (!isInside(nx, nz)) continue;
      const nIdx = tileIndex(nx, nz);
      if (visited[nIdx]) continue;
      const next = tiles[nIdx]!;
      if (!canStep(cur, next)) continue;
      visited[nIdx] = 1;
      queue.push(nIdx);
    }
  }
  return visited;
}

/**
 * Verifies the broken_river design invariants:
 *  - Exact 180-degree rotational symmetry
 *  - Zero fixedSurface planks in the river (x = 22..25)
 *  - Zero complete bridges at tick 0 (home pedestals disconnected at tick 0)
 *  - Placing 1 plank at ANY of the 3 lanes ((24, 4), (24, 11), or (23, 19)) connects both
 *    pedestals (10, 11) <-> (37, 12) and all spawns (both 3v3 and 6v6).
 */
export function verifyBrokenRiverDesign(tiles: readonly Tile[]): { ok: boolean; error: string | null } {
  const sym = verifyMapSymmetry(tiles);
  if (!sym.ok) return sym;

  for (let z = 0; z < DEPTH; z++) {
    for (let x = 22; x <= 25; x++) {
      const t = tiles[tileIndex(x, z)]!;
      if (t.kind === 'plank' && t.fixedSurface) {
        return { ok: false, error: `broken_river river plank (${x},${z}) must not have fixedSurface` };
      }
    }
  }

  const [h0x, h0z] = homePosition(0, 'broken_river');
  const [h1x, h1z] = homePosition(1, 'broken_river');

  const visited0 = bfsReachable(tiles, h0x, h0z);
  if (visited0[tileIndex(h1x, h1z)]) {
    return { ok: false, error: 'broken_river must have 0 complete bridges at tick 0' };
  }

  // Verify placing 1 plank at ANY of the 3 equal crossings connects both pedestals and all spawns
  const gapCoords: readonly (readonly [number, number])[] = [
    [24, 4],
    [24, 11],
    [23, 19],
  ];

  for (const [gx, gz] of gapCoords) {
    if (tiles[tileIndex(gx, gz)]!.kind !== 'void') {
      return { ok: false, error: `broken_river expected 1-plank gap at (${gx},${gz})` };
    }
    const patched = tiles.map((t) =>
      t.x === gx && t.z === gz ? { x: gx, z: gz, kind: 'plank' as const, height: 0 as const } : t
    );
    const visitedPatched = bfsReachable(patched, h0x, h0z);
    if (!visitedPatched[tileIndex(h1x, h1z)]) {
      return {
        ok: false,
        error: `Placing 1 plank at (${gx},${gz}) did not connect (${h0x},${h0z}) and (${h1x},${h1z})`,
      };
    }

    for (const ts of [6, 4, 3] as const) {
      for (const side of [0, 1] as const) {
        for (let slot = 0; slot < ts; slot++) {
          const sp = spawnPosition(slot, side, 'broken_river', ts);
          const t = tiles[tileIndex(sp.x, sp.z)]!;
          if (t.kind === 'void' || t.height !== 0) {
            return {
              ok: false,
              error: `broken_river ${ts}v${ts} spawn (${sp.x},${sp.z}) has invalid terrain ${t.kind}:${t.height}`,
            };
          }
          if (!visitedPatched[tileIndex(sp.x, sp.z)]) {
            return {
              ok: false,
              error: `broken_river ${ts}v${ts} spawn (${sp.x},${sp.z}) is disconnected via (${gx},${gz})`,
            };
          }
        }
      }
    }
  }

  return { ok: true, error: null };
}

/**
 * Verifies BFS connectivity between both home pedestals and all 12 spawn positions.
 * For `broken_river`, validates that bridges are intentionally 1 plank from completion.
 */
export function verifyMapConnectivity(
  tiles: readonly Tile[],
  family: MapFamily = 'twin_bridges'
): { ok: boolean; error: string | null } {
  if (family === 'broken_river') {
    return verifyBrokenRiverDesign(tiles);
  }

  const [h0x, h0z] = homePosition(0, family);
  const [h1x, h1z] = homePosition(1, family);
  const visited = bfsReachable(tiles, h0x, h0z);

  if (!visited[tileIndex(h1x, h1z)]) {
    return { ok: false, error: `Home pedestals (${h0x},${h0z}) and (${h1x},${h1z}) are not BFS-connected` };
  }

  for (const side of [0, 1] as const) {
    for (let slot = 0; slot < 6; slot++) {
      const sp = spawnPosition(slot, side, family);
      const t = tiles[tileIndex(sp.x, sp.z)]!;
      if (t.kind === 'void' || t.height !== 0) {
        return { ok: false, error: `Spawn (${sp.x},${sp.z}) has invalid terrain ${t.kind}:${t.height}` };
      }
      if (!visited[tileIndex(sp.x, sp.z)]) {
        return { ok: false, error: `Spawn (${sp.x},${sp.z}) is disconnected from home pedestal` };
      }
    }
  }

  return { ok: true, error: null };
}

/**
 * Generate a 48x24 Banner Run v2 map with exact 180-degree rotational symmetry
 * and guaranteed BFS connectivity (or 1-plank bridgeability for `broken_river`).
 */
export function generateMap(seed: number, family: MapFamily = 'twin_bridges'): Tile[] {
  const tiles: Tile[] = new Array(WIDTH * DEPTH);
  for (let z = 0; z < DEPTH; z++) {
    for (let x = 0; x < WIDTH; x++) {
      tiles[tileIndex(x, z)] = { x, z, kind: 'grass', height: 0 };
    }
  }

  if (family === 'twin_bridges') {
    buildTwinBridges(tiles, seed);
  } else if (family === 'high_ridge') {
    buildHighRidge(tiles, seed);
  } else if (family === 'split_islands') {
    buildSplitIslands(tiles, seed);
  } else if (family === 'broken_river') {
    buildBrokenRiver(tiles, seed);
  } else {
    throw new Error(`Unknown map family: ${String(family)}`);
  }

  // Enforce clean home pedestals & spawns (symmetric, for 6v6, 4v4, and 3v3)
  const [h0x, h0z] = homePosition(0, family);
  setSym(tiles, h0x, h0z, 'home', 0, true);
  for (const ts of [6, 4, 3] as const) {
    for (let slot = 0; slot < ts; slot++) {
      const s0 = spawnPosition(slot, 0, family, ts);
      setSym(tiles, s0.x, s0.z, 'grass', 0);
    }
  }

  // Repair fallback if random rock/dirt ever severed connectivity (preserves symmetry!)
  const conn = verifyMapConnectivity(tiles, family);
  if (!conn.ok) {
    if (family === 'broken_river') {
      // Clear symmetric mainland corridors to the center-north/south bridgeheads without bridging the river
      for (let x = 10; x <= 21; x++) {
        const t = tiles[tileIndex(x, 11)]!;
        if (t.height > 1) setSym(tiles, x, 11, 'grass', 0);
      }
    } else {
      // Carve symmetric guaranteed corridor at z = 11 (mirrored z = 12)
      for (let x = 3; x <= 44; x++) {
        const t = tiles[tileIndex(x, 11)]!;
        if (t.kind === 'void') {
          setSym(tiles, x, 11, 'plank', 0, true);
        } else if (t.height > 1) {
          setSym(tiles, x, 11, 'grass', 0);
        }
      }
    }
    setSym(tiles, h0x, h0z, 'home', 0, true);
  }

  const symCheck = verifyMapSymmetry(tiles);
  if (!symCheck.ok) {
    throw new Error(`Generated map failed symmetry invariant: ${symCheck.error}`);
  }
  const connCheck = verifyMapConnectivity(tiles, family);
  if (!connCheck.ok) {
    throw new Error(`Generated map failed connectivity invariant: ${connCheck.error}`);
  }

  return tiles;
}
