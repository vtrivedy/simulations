/**
 * BLACKOUT (blackout.v1) — Deterministic seeded 24×18 derelict facility generator.
 *
 * Dual-Corridor + Cross-Hall Architecture (eliminates single-corridor spawn-camping
 * while maximizing asymmetric-eyes sightline & containment depth):
 * - Left docked safe zone: SHIP (x=1..2, y=7..10) -> AIRLOCK (x=3..4, y=7..10)
 * - North Corridor (x=4..22, y=6) & South Corridor (x=4..22, y=11)
 * - 4 vertical cross-passages at x=5, x=11, x=17, x=22 connecting North & South corridors,
 *   separated by 3 sight-blocking central machinery islands!
 * - 6 distinct named rooms:
 *   Top row (y=1..4):    BAY_A (x=5..10), MEDBAY (x=12..16), VAULT (x=18..22)
 *   Bottom row (y=13..16): STORAGE (x=5..10), REACTOR (x=12..16), BRIDGE (x=18..22)
 * - 6 strategic bulkhead doors D1..D6 strictly on 1-tile doorways on y=5 and y=12.
 * - Seeded inter-room links (1 top pair + 1 bottom pair) creating 2 single-door trap chambers
 *   and 2 two-room tactical loops per seed!
 * - 6 scrap crates totaling $360 ($90, $75, $65, $50, $40, $40) across 4 rooms (2 empty rooms).
 * - 2 STALKER + 2 DRONE monsters at Manhattan >= 8 from SHIP, with seeded BLIP_1..4 permutation.
 */

import {
  BLIP_IDS,
  CRATE_IDS,
  GRID_H,
  GRID_W,
  createPrng,
  inBounds,
  manhattan,
  tileIndex,
  type BlipId,
  type CrateId,
  type CrateState,
  type Direction,
  type DoorId,
  type DoorState,
  type FacilityMap,
  type MonsterId,
  type MonsterSpecies,
  type MonsterState,
  type Point,
  type RoomBounds,
  type RoomId,
  type TileKind,
} from './types.ts';

const CRATE_VALUES: readonly number[] = [85, 75, 65, 55, 40, 40];

function pickInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function shuffle<T>(arr: readonly T[], rng: () => number): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

function computeReachable(tiles: TileKind[], start: Point): Set<number> {
  const visited = new Set<number>();
  const startIdx = tileIndex(start.x, start.y);
  if (tiles[startIdx] === 'WALL') return visited;
  const queue: Point[] = [start];
  visited.add(startIdx);
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const;

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++]!;
    for (const [dx, dy] of dirs) {
      const nx = cur.x + dx;
      const ny = cur.y + dy;
      if (!inBounds(nx, ny)) continue;
      const nIdx = tileIndex(nx, ny);
      if (visited.has(nIdx)) continue;
      if (tiles[nIdx] === 'WALL') continue;
      visited.add(nIdx);
      queue.push({ x: nx, y: ny });
    }
  }
  return visited;
}

function minManhattanToShip(p: Point, shipTiles: Point[]): number {
  let best = Infinity;
  for (const s of shipTiles) {
    const d = manhattan(p.x, p.y, s.x, s.y);
    if (d < best) best = d;
  }
  return best;
}

export function generateFacilityMap(seed: number): FacilityMap {
  const rng = createPrng(seed * 2654435761 + 1013904223);

  const tiles: TileKind[] = new Array<TileKind>(GRID_W * GRID_H).fill('WALL');
  const rooms: RoomId[] = new Array<RoomId>(GRID_W * GRID_H).fill('CORRIDOR');

  const roomBounds: Record<RoomId, RoomBounds> = {
    SHIP: { id: 'SHIP', minX: 1, maxX: 2, minY: 7, maxY: 10 },
    AIRLOCK: { id: 'AIRLOCK', minX: 3, maxX: 4, minY: 7, maxY: 10 },
    CORRIDOR: { id: 'CORRIDOR', minX: 4, maxX: 22, minY: 6, maxY: 11 },
    BAY_A: { id: 'BAY_A', minX: 5, maxX: 10, minY: 1, maxY: 4 },
    MEDBAY: { id: 'MEDBAY', minX: 12, maxX: 16, minY: 1, maxY: 4 },
    VAULT: { id: 'VAULT', minX: 18, maxX: 22, minY: 1, maxY: 4 },
    STORAGE: { id: 'STORAGE', minX: 5, maxX: 10, minY: 13, maxY: 16 },
    REACTOR: { id: 'REACTOR', minX: 12, maxX: 16, minY: 13, maxY: 16 },
    BRIDGE: { id: 'BRIDGE', minX: 18, maxX: 22, minY: 13, maxY: 16 },
  };

  const carveRect = (b: RoomBounds, tileKind: TileKind, roomId: RoomId): void => {
    for (let y = b.minY; y <= b.maxY; y++) {
      for (let x = b.minX; x <= b.maxX; x++) {
        const idx = tileIndex(x, y);
        tiles[idx] = tileKind;
        rooms[idx] = roomId;
      }
    }
  };

  // Carve SHIP
  carveRect(roomBounds.SHIP, 'SHIP', 'SHIP');
  const shipTiles: Point[] = [];
  for (let y = roomBounds.SHIP.minY; y <= roomBounds.SHIP.maxY; y++) {
    for (let x = roomBounds.SHIP.minX; x <= roomBounds.SHIP.maxX; x++) {
      shipTiles.push({ x, y });
    }
  }

  // Carve AIRLOCK (x=3..4, y=8..9 plus x=4, y=7 and y=10 connecting to North & South Corridors!)
  tiles[tileIndex(3, 8)] = 'FLOOR';
  rooms[tileIndex(3, 8)] = 'AIRLOCK';
  tiles[tileIndex(3, 9)] = 'FLOOR';
  rooms[tileIndex(3, 9)] = 'AIRLOCK';
  for (let y = 7; y <= 10; y++) {
    tiles[tileIndex(4, y)] = 'FLOOR';
    rooms[tileIndex(4, y)] = 'AIRLOCK';
  }

  // Carve North Corridor (y=6..7, x=4..22) and South Corridor (y=10..11, x=4..22) — 2 tiles wide!
  for (let x = 4; x <= 22; x++) {
    for (const cy of [6, 7, 10, 11]) {
      tiles[tileIndex(x, cy)] = 'FLOOR';
      rooms[tileIndex(x, cy)] = x === 4 && (cy === 7 || cy === 10) ? 'AIRLOCK' : 'CORRIDOR';
    }
  }

  // Carve 4 vertical cross-passages (x=5, x=11, x=17, x=22) through central machinery row (y=8..9)
  // leaving 3 central machinery sight-blocking islands at x=6..10, x=12..16, x=18..21 (y=8..9)!
  const crossCols = [5, 11, 17, 22];
  for (const cx of crossCols) {
    for (let y = 8; y <= 9; y++) {
      tiles[tileIndex(cx, y)] = 'FLOOR';
      rooms[tileIndex(cx, y)] = 'CORRIDOR';
    }
  }

  // Carve 6 Named Rooms
  const namedRoomIds: RoomId[] = ['BAY_A', 'MEDBAY', 'VAULT', 'STORAGE', 'REACTOR', 'BRIDGE'];
  for (const rId of namedRoomIds) {
    carveRect(roomBounds[rId], 'FLOOR', rId);
  }

  // Place 6 Bulkhead Doors D1..D6 strictly on 1-tile doorways on y=5 (Top) and y=12 (Bottom)
  const doorSpecs: Array<{
    id: DoorId;
    room: RoomId;
    y: number;
    minX: number;
    maxX: number;
  }> = [
    { id: 'D1', room: 'BAY_A', y: 5, minX: 6, maxX: 9 },
    { id: 'D2', room: 'MEDBAY', y: 5, minX: 13, maxX: 15 },
    { id: 'D3', room: 'VAULT', y: 5, minX: 19, maxX: 21 },
    { id: 'D4', room: 'STORAGE', y: 12, minX: 6, maxX: 9 },
    { id: 'D5', room: 'REACTOR', y: 12, minX: 13, maxX: 15 },
    { id: 'D6', room: 'BRIDGE', y: 12, minX: 19, maxX: 21 },
  ];

  const protectedTiles = new Set<number>();
  const protectAround = (x: number, y: number): void => {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (inBounds(x + dx, y + dy)) {
          protectedTiles.add(tileIndex(x + dx, y + dy));
        }
      }
    }
  };

  const initialDoors: DoorState[] = [];
  for (const spec of doorSpecs) {
    const dx = pickInt(rng, spec.minX, spec.maxX);
    const idx = tileIndex(dx, spec.y);
    tiles[idx] = 'DOOR';
    rooms[idx] = 'CORRIDOR';
    protectAround(dx, spec.y);
    initialDoors.push({
      id: spec.id,
      x: dx,
      y: spec.y,
      roomA: spec.room,
      roomB: 'CORRIDOR',
      locked: false,
      lockedBy: null,
      lastToggledBeat: 0,
      manualOverrideUntilBeat: 0,
      sabotageLockActive: false,
      sabotageTargets: [],
    });
  }

  // Open 1 seeded inter-room passage on Top row and 1 on Bottom row
  const interRoomLinks: Array<[RoomId, RoomId]> = [];
  const topLinkLeft = rng() < 0.5;
  const topLinkX = topLinkLeft ? 11 : 17;
  const topLinkY = pickInt(rng, 2, 3);
  tiles[tileIndex(topLinkX, topLinkY)] = 'FLOOR';
  rooms[tileIndex(topLinkX, topLinkY)] = 'CORRIDOR';
  protectAround(topLinkX, topLinkY);
  interRoomLinks.push(topLinkLeft ? ['BAY_A', 'MEDBAY'] : ['MEDBAY', 'VAULT']);

  const botLinkLeft = rng() < 0.5;
  const botLinkX = botLinkLeft ? 11 : 17;
  const botLinkY = pickInt(rng, 14, 15);
  tiles[tileIndex(botLinkX, botLinkY)] = 'FLOOR';
  rooms[tileIndex(botLinkX, botLinkY)] = 'CORRIDOR';
  protectAround(botLinkX, botLinkY);
  interRoomLinks.push(botLinkLeft ? ['STORAGE', 'REACTOR'] : ['REACTOR', 'BRIDGE']);

  // Place 1–2 seeded interior sight-breaking cover pillars inside each named room
  const shipAnchor: Point = { x: 2, y: 8 };
  const isAllFloorConnected = (): boolean => {
    const reached = computeReachable(tiles, shipAnchor);
    let totalWalkable = 0;
    for (let i = 0; i < tiles.length; i++) {
      if (tiles[i] !== 'WALL') totalWalkable++;
    }
    return reached.size === totalWalkable;
  };

  for (const rId of namedRoomIds) {
    const b = roomBounds[rId];
    const targetPillars = pickInt(rng, 1, 2);
    const candidates: Point[] = [];
    for (let y = b.minY + 1; y <= b.maxY - 1; y++) {
      for (let x = b.minX + 1; x <= b.maxX - 1; x++) {
        const idx = tileIndex(x, y);
        if (!protectedTiles.has(idx) && tiles[idx] === 'FLOOR') {
          candidates.push({ x, y });
        }
      }
    }
    const shuffled = shuffle(candidates, rng);
    let placed = 0;
    for (const pt of shuffled) {
      if (placed >= targetPillars) break;
      const idx = tileIndex(pt.x, pt.y);
      tiles[idx] = 'WALL';
      if (isAllFloorConnected()) {
        placed++;
      } else {
        tiles[idx] = 'FLOOR';
      }
    }
  }

  const roomFloorTiles = (rId: RoomId): Point[] => {
    const b = roomBounds[rId];
    const pts: Point[] = [];
    for (let y = b.minY; y <= b.maxY; y++) {
      for (let x = b.minX; x <= b.maxX; x++) {
        const idx = tileIndex(x, y);
        if (tiles[idx] === 'FLOOR' && rooms[idx] === rId) {
          pts.push({ x, y });
        }
      }
    }
    return pts;
  };

  // Place 6 scrap crates ($85, $75, $65, $55, $40, $40 = $360) clustered as 2 crates in each of
  // 3 randomly-selected rooms (leaving 3 of the 6 rooms completely EMPTY per seed!).
  // High-value pairs sit in mid/deep rooms so blind exploration spends real time checking empty rooms,
  // while Honest Radar routes each of the 3 scavengers directly to a distinct 2-crate room!
  const deepRooms: RoomId[] = shuffle(['VAULT', 'BRIDGE'], rng);
  const midRooms: RoomId[] = shuffle(['MEDBAY', 'REACTOR'], rng);
  const nearRooms: RoomId[] = shuffle(['BAY_A', 'STORAGE'], rng);

  // Always pick 1 deep room ($85+$40=$125), 1 mid room ($75+$55=$130), and 1 third room ($65+$40=$105)
  // chosen randomly among the other mid room or the 2 near rooms (leaving 3 of the 6 rooms EMPTY!)
  const thirdPool: RoomId[] = shuffle([midRooms[1]!, nearRooms[0]!, nearRooms[1]!], rng);
  const chosenLootRooms: RoomId[] = [
    deepRooms[0]!, // Room A (deep): $85 + $40 = $125
    midRooms[0]!,  // Room B (mid):  $75 + $55 = $130
    thirdPool[0]!, // Room C (mid/near): $65 + $40 = $105
  ];

  const crateRoomAssignments: RoomId[] = [
    chosenLootRooms[0]!, // $85
    chosenLootRooms[1]!, // $75
    chosenLootRooms[2]!, // $65
    chosenLootRooms[1]!, // $55
    chosenLootRooms[0]!, // $40
    chosenLootRooms[2]!, // $40
  ];

  const occupiedCrateTiles = new Set<number>();
  const initialCrates: CrateState[] = [];

  for (let i = 0; i < CRATE_IDS.length; i++) {
    const cId: CrateId = CRATE_IDS[i]!;
    const rId: RoomId = crateRoomAssignments[i]!;
    const val = CRATE_VALUES[i]!;
    const candidates = shuffle(roomFloorTiles(rId), rng);

    let chosen: Point | null = null;
    for (const pt of candidates) {
      const idx = tileIndex(pt.x, pt.y);
      if (occupiedCrateTiles.has(idx)) continue;
      if (protectedTiles.has(idx)) continue;
      const farFromOthers = initialCrates.every((c) => manhattan(c.x, c.y, pt.x, pt.y) >= 2);
      if (farFromOthers) {
        chosen = pt;
        break;
      }
    }
    if (!chosen) {
      for (const pt of candidates) {
        const idx = tileIndex(pt.x, pt.y);
        if (!occupiedCrateTiles.has(idx)) {
          chosen = pt;
          break;
        }
      }
    }
    if (!chosen) {
      throw new Error(`Failed to place crate ${cId} in room ${rId} for seed ${seed}`);
    }
    occupiedCrateTiles.add(tileIndex(chosen.x, chosen.y));
    initialCrates.push({
      id: cId,
      x: chosen.x,
      y: chosen.y,
      value: val,
      room: rId,
      status: 'floor',
      carrierId: null,
    });
  }

  // Monster placement: 2 STALKER (M1, M2) + 2 DRONE (M3, M4), all Manhattan >= 8 from SHIP
  const occupiedMonsterTiles = new Set<number>();
  const pickMonsterPoint = (candidates: Point[]): Point => {
    const valid = shuffle(candidates, rng).filter((pt) => {
      const idx = tileIndex(pt.x, pt.y);
      if (tiles[idx] !== 'FLOOR') return false;
      if (occupiedMonsterTiles.has(idx)) return false;
      if (minManhattanToShip(pt, shipTiles) < 8) return false;
      return true;
    });
    if (valid.length === 0) {
      throw new Error(`No valid monster spawn point found for seed ${seed}`);
    }
    return valid[0]!;
  };

  const northCorridorEast: Point[] = [];
  const southCorridorEast: Point[] = [];
  for (let x = 18; x <= 22; x++) {
    northCorridorEast.push({ x, y: 6 });
    southCorridorEast.push({ x, y: 11 });
  }

  const shuffledBlips = shuffle(BLIP_IDS, rng);
  const blipPermutation: Record<MonsterId, BlipId> = {
    M1: shuffledBlips[0]!,
    M2: shuffledBlips[1]!,
    M3: shuffledBlips[2]!,
    M4: shuffledBlips[3]!,
  };

  const monsterConfigs: Array<{
    id: MonsterId;
    species: MonsterSpecies;
    spawnPool: Point[];
    waypointPools: Point[][];
    facing: Direction;
  }> = [
    {
      // M1: Top-wing Blind Stalker (starts deep in VAULT, patrols VAULT <-> MEDBAY)
      id: 'M1',
      species: 'STALKER',
      spawnPool: roomFloorTiles('VAULT'),
      waypointPools: [roomFloorTiles('VAULT'), roomFloorTiles('MEDBAY')],
      facing: 'W',
    },
    {
      // M2: Bottom-wing Blind Stalker (starts deep in BRIDGE, patrols BRIDGE <-> REACTOR)
      id: 'M2',
      species: 'STALKER',
      spawnPool: roomFloorTiles('BRIDGE'),
      waypointPools: [roomFloorTiles('BRIDGE'), roomFloorTiles('REACTOR')],
      facing: 'W',
    },
    {
      // M3: North-East Sentry Drone (starts deep East x=18..22, guards North-East corridor & VAULT)
      id: 'M3',
      species: 'DRONE',
      spawnPool: northCorridorEast,
      waypointPools: [
        [{ x: 22, y: 6 }, { x: 22, y: 8 }],
        [{ x: 16, y: 6 }, { x: 17, y: 6 }],
        [{ x: 17, y: 8 }, { x: 17, y: 6 }],
      ],
      facing: 'E',
    },
    {
      // M4: South-East Sentry Drone (starts deep East x=18..22, guards South-East corridor & BRIDGE)
      id: 'M4',
      species: 'DRONE',
      spawnPool: southCorridorEast,
      waypointPools: [
        [{ x: 22, y: 11 }, { x: 22, y: 9 }],
        [{ x: 16, y: 11 }, { x: 17, y: 11 }],
        [{ x: 17, y: 9 }, { x: 17, y: 11 }],
      ],
      facing: 'E',
    },
  ];

  const initialMonsters: MonsterState[] = [];
  for (const cfg of monsterConfigs) {
    const spawn = pickMonsterPoint(cfg.spawnPool);
    occupiedMonsterTiles.add(tileIndex(spawn.x, spawn.y));
    const patrolRoute: Point[] = [spawn];
    for (const pool of cfg.waypointPools) {
      const validPool = pool.filter((p) => tiles[tileIndex(p.x, p.y)] === 'FLOOR');
      if (validPool.length > 0) {
        const wp = validPool[Math.floor(rng() * validPool.length)]!;
        if (
          manhattan(
            wp.x,
            wp.y,
            patrolRoute[patrolRoute.length - 1]!.x,
            patrolRoute[patrolRoute.length - 1]!.y,
          ) >= 2
        ) {
          patrolRoute.push(wp);
        }
      }
    }
    initialMonsters.push({
      id: cfg.id,
      blipId: blipPermutation[cfg.id],
      species: cfg.species,
      x: spawn.x,
      y: spawn.y,
      prevX: spawn.x,
      prevY: spawn.y,
      facing: cfg.facing,
      patrolRoute,
      patrolIndex: patrolRoute.length > 1 ? 1 : 0,
      patrolDir: 1,
      alertTarget: null,
      alertTimer: 0,
      attackCooldown: 0,
      lastPath: [],
    });
  }

  // Strict BFS connectivity & safety assertions
  const reachable = computeReachable(tiles, shipAnchor);
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const idx = tileIndex(x, y);
      if (tiles[idx] !== 'WALL' && !reachable.has(idx)) {
        throw new Error(`Disconnected floor tile at (${x},${y}) for seed ${seed}`);
      }
    }
  }
  for (const d of initialDoors) {
    if (!reachable.has(tileIndex(d.x, d.y))) {
      throw new Error(`Unreachable door ${d.id} for seed ${seed}`);
    }
  }
  for (const c of initialCrates) {
    if (!reachable.has(tileIndex(c.x, c.y))) {
      throw new Error(`Unreachable crate ${c.id} for seed ${seed}`);
    }
  }
  for (const m of initialMonsters) {
    if (!reachable.has(tileIndex(m.x, m.y))) {
      throw new Error(`Unreachable monster ${m.id} for seed ${seed}`);
    }
    if (minManhattanToShip({ x: m.x, y: m.y }, shipTiles) < 8) {
      throw new Error(`Monster ${m.id} spawned too close to SHIP for seed ${seed}`);
    }
  }

  return {
    seed,
    width: GRID_W,
    height: GRID_H,
    tiles,
    rooms,
    roomBounds,
    shipTiles,
    initialDoors,
    initialCrates,
    initialMonsters,
    blipPermutation,
    interRoomLinks,
  };
}
