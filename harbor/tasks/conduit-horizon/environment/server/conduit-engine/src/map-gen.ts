/**
 * CONDUIT (conduit.v1) — Deterministic Seeded 24x13 Factory Floor Generator.
 * Pure integer PRNG + BFS reachability verification.
 */

import {
  BULKHEAD_EAST_X,
  BULKHEAD_WEST_X,
  DIRECTIONS,
  EAST_MAX_X,
  EAST_MIN_X,
  GRID_H,
  GRID_W,
  PORT_GEOMETRY,
  PORT_IDS,
  WEST_MAX_X,
  WEST_MIN_X,
  coordKey,
  inSideBounds,
  manhattan,
  stepPoint,
  type FactoryMap,
  type Point,
  type Side,
  type TileKind,
} from './types.ts';

/** Mulberry32 deterministic PRNG returning uint32 / [0, 1). */
export interface SeededRng {
  nextU32(): number;
  nextInt(minInclusive: number, maxInclusive: number): number;
  pick<T>(items: readonly T[]): T;
}

export function createRng(seed: number): SeededRng {
  let state = (seed >>> 0) ^ 0x9e3779b9;
  const nextU32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  return {
    nextU32,
    nextInt(minInclusive: number, maxInclusive: number): number {
      const span = maxInclusive - minInclusive + 1;
      return minInclusive + (nextU32() % span);
    },
    pick<T>(items: readonly T[]): T {
      return items[nextU32() % items.length];
    },
  };
}

function getAdjacentFloor(tiles: TileKind[][], side: Side, origin: Point): Point[] {
  const out: Point[] = [];
  for (const dir of DIRECTIONS) {
    const p = stepPoint(origin, dir);
    if (inSideBounds(side, p.x, p.y) && tiles[p.y][p.x] === 'FLOOR') {
      out.push(p);
    }
  }
  return out;
}

function bfsFloorReachable(tiles: TileKind[][], side: Side, starts: Point[]): Set<string> {
  const visited = new Set<string>();
  const queue: Point[] = [];
  for (const s of starts) {
    if (!inSideBounds(side, s.x, s.y) || tiles[s.y][s.x] !== 'FLOOR') continue;
    const k = coordKey(s.x, s.y);
    if (!visited.has(k)) {
      visited.add(k);
      queue.push(s);
    }
  }
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    for (const dir of DIRECTIONS) {
      const nxt = stepPoint(cur, dir);
      if (!inSideBounds(side, nxt.x, nxt.y)) continue;
      if (tiles[nxt.y][nxt.x] !== 'FLOOR') continue;
      const k = coordKey(nxt.x, nxt.y);
      if (!visited.has(k)) {
        visited.add(k);
        queue.push(nxt);
      }
    }
  }
  return visited;
}

export function verifySideReachability(
  tiles: TileKind[][],
  side: Side,
  oreVeins: readonly Point[],
  dock: Point,
): boolean {
  const dockAdj = getAdjacentFloor(tiles, side, dock);
  if (dockAdj.length === 0) return false;

  const portEntries: Point[] = PORT_IDS.map((pid) =>
    side === 'WEST' ? PORT_GEOMETRY[pid].westEntry : PORT_GEOMETRY[pid].eastEntry,
  );
  for (const pe of portEntries) {
    if (tiles[pe.y][pe.x] !== 'FLOOR') return false;
  }

  for (const vein of oreVeins) {
    const veinAdj = getAdjacentFloor(tiles, side, vein);
    if (veinAdj.length === 0) return false;
    const reachable = bfsFloorReachable(tiles, side, veinAdj);

    const canReachDock = dockAdj.some((d) => reachable.has(coordKey(d.x, d.y)));
    if (!canReachDock) return false;

    for (const pe of portEntries) {
      if (!reachable.has(coordKey(pe.x, pe.y))) return false;
    }
  }
  return true;
}

export function verifyMapReachability(map: FactoryMap): boolean {
  return (
    verifySideReachability(map.tiles, 'WEST', map.westOreVeins, map.westDock) &&
    verifySideReachability(map.tiles, 'EAST', map.eastOreVeins, map.eastDock)
  );
}

function populateHalf(
  tiles: TileKind[][],
  side: Side,
  rng: SeededRng,
): { oreVeins: Point[]; dock: Point; pillars: Point[] } {
  const isWest = side === 'WEST';
  const dockX = isWest ? 1 : 22;
  const dockY = rng.nextInt(5, 7);
  const dock: Point = { x: dockX, y: dockY };
  tiles[dock.y][dock.x] = isWest ? 'WEST_DOCK' : 'EAST_DOCK';

  const oreKind: TileKind = isWest ? 'ORE_FE' : 'ORE_CU';
  const northPortIntake = isWest ? PORT_GEOMETRY.PORT_N.westIntake : PORT_GEOMETRY.PORT_N.eastIntake;
  const southPortIntake = isWest ? PORT_GEOMETRY.PORT_S.westIntake : PORT_GEOMETRY.PORT_S.eastIntake;

  // Varied ore veins within x=1..3 (WEST) / x=20..22 (EAST), keeping manhattan <= 9 to nearest port
  // so Beat-30 Phase-2 integration is geometrically reachable on every seed after radio + power coord.
  const northCandidates: Point[] = [];
  for (let x = isWest ? 2 : 20; x <= (isWest ? 3 : 21); x++) {
    for (let y = 1; y <= 3; y++) {
      const p = { x, y };
      if (manhattan(p, dock) >= 2 && manhattan(p, northPortIntake) <= 9) {
        northCandidates.push(p);
      }
    }
  }
  const northVein = rng.pick(northCandidates);
  tiles[northVein.y][northVein.x] = oreKind;

  const southCandidates: Point[] = [];
  for (let x = isWest ? 2 : 20; x <= (isWest ? 3 : 21); x++) {
    for (let y = 9; y <= 11; y++) {
      const p = { x, y };
      if (manhattan(p, dock) >= 2 && manhattan(p, southPortIntake) <= 9) {
        southCandidates.push(p);
      }
    }
  }
  const southVein = rng.pick(southCandidates);
  tiles[southVein.y][southVein.x] = oreKind;

  const oreVeins: Point[] = [northVein, southVein];

  // Place 2-3 impassable structural floor pillars in the middle band
  const targetPillars = rng.nextInt(2, 3);
  const pillarMinX = isWest ? 4 : 14;
  const pillarMaxX = isWest ? 9 : 19;
  const pillars: Point[] = [];
  const portEntries: Point[] = PORT_IDS.map((pid) =>
    isWest ? PORT_GEOMETRY[pid].westEntry : PORT_GEOMETRY[pid].eastEntry,
  );

  for (let attempt = 0; attempt < 120 && pillars.length < targetPillars; attempt++) {
    const x = rng.nextInt(pillarMinX, pillarMaxX);
    const y = rng.nextInt(1, GRID_H - 2);
    if (tiles[y][x] !== 'FLOOR') continue;
    const candidate: Point = { x, y };

    // Keep clear of dock, ore veins (distance >= 2), port entries (distance >= 2), and other pillars (distance >= 2)
    if (manhattan(candidate, dock) <= 2) continue;
    if (oreVeins.some((v) => manhattan(candidate, v) <= 2)) continue;
    if (portEntries.some((pe) => manhattan(candidate, pe) <= 1)) continue;
    if (pillars.some((p) => manhattan(candidate, p) <= 2)) continue;

    tiles[y][x] = 'PILLAR';
    if (verifySideReachability(tiles, side, oreVeins, dock)) {
      pillars.push(candidate);
    } else {
      tiles[y][x] = 'FLOOR';
    }
  }

  pillars.sort((a, b) => a.y - b.y || a.x - b.x);
  return { oreVeins, dock, pillars };
}

export function generateMap(seed: number): FactoryMap {
  const tiles: TileKind[][] = Array.from({ length: GRID_H }, () =>
    Array.from({ length: GRID_W }, () => 'FLOOR' as TileKind),
  );

  // Build central bulkhead (x = 11..12) and 3 cross-border port intakes
  for (let y = 0; y < GRID_H; y++) {
    tiles[y][BULKHEAD_WEST_X] = 'BULKHEAD';
    tiles[y][BULKHEAD_EAST_X] = 'BULKHEAD';
  }
  for (const pid of PORT_IDS) {
    const geom = PORT_GEOMETRY[pid];
    tiles[geom.westIntake.y][geom.westIntake.x] = 'PORT_WEST';
    tiles[geom.eastIntake.y][geom.eastIntake.x] = 'PORT_EAST';
  }

  // Independent sub-RNGs per side derived from seed so West & East have independent layouts
  const westRng = createRng((seed * 2654435761) ^ 0x13579bdf);
  const eastRng = createRng((seed * 2246822519) ^ 0x2468ace0);

  const west = populateHalf(tiles, 'WEST', westRng);
  const east = populateHalf(tiles, 'EAST', eastRng);

  const map: FactoryMap = {
    seed,
    width: GRID_W,
    height: GRID_H,
    tiles,
    westOreVeins: west.oreVeins,
    eastOreVeins: east.oreVeins,
    westDock: west.dock,
    eastDock: east.dock,
    westPillars: west.pillars,
    eastPillars: east.pillars,
  };

  if (!verifyMapReachability(map)) {
    throw new Error(`CONDUIT map-gen failed reachability check for seed ${seed}`);
  }

  // Sanity check half bounds
  for (const v of map.westOreVeins) {
    if (v.x < WEST_MIN_X || v.x > WEST_MAX_X) {
      throw new Error(`West ore vein out of bounds for seed ${seed}`);
    }
  }
  for (const v of map.eastOreVeins) {
    if (v.x < EAST_MIN_X || v.x > EAST_MAX_X) {
      throw new Error(`East ore vein out of bounds for seed ${seed}`);
    }
  }

  return map;
}
