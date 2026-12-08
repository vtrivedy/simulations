/**
 * BLACKOUT (blackout.v1) — Exact Line-of-Sight, Flashlight Cones, Drone Lasers,
 * Hearing Cues, Zero-Leak Observation Builders, and Fail-Closed Leak Assertions.
 */

import {
  BLIP_IDS,
  DOOR_CAPACITOR_LIMIT,
  DRONE_VISION_RANGE,
  GRID_H,
  GRID_W,
  MAX_CARRY,
  SCAVENGER_AMBIENT_RADIUS,
  SCAVENGER_FLASHLIGHT_RANGE,
  SCAVENGER_HEARING_RADIUS,
  SCAVENGER_SCAN_BONUS,
  deltaToCompass,
  dirVector,
  euclideanSq,
  inBounds,
  manhattan,
  mixHash,
  tileIndex,
  type Direction,
  type GameState,
  type HearingCue,
  type MonsterState,
  type PublicPingView,
  type RadarBlipView,
  type RadarObservation,
  type ScavengerDoorView,
  type ScavengerId,
  type ScavengerObservation,
  type ScavengerState,
  type SeatId,
  type SeatObservation,
  type TileKind,
  type VisibleCrateInfo,
  type VisibleMonsterInfo,
  type VisibleTeammateInfo,
} from './types.ts';

const FLASHLIGHT_COS_THRESHOLD = 0.75; // ~±41.4 deg cone
const DRONE_COS_THRESHOLD = 0.819; // ~±35.0 deg cone

export function getLockedDoorTileSet(state: GameState): Set<number> {
  const locked = new Set<number>();
  for (const d of state.doors) {
    if (d.locked) {
      locked.add(tileIndex(d.x, d.y, state.width));
    }
  }
  return locked;
}

/**
 * Exact integer Bresenham line-of-sight from (x0, y0) to (x1, y1).
 * Blocked by intermediate WALL tiles, intermediate LOCKED doors, and diagonal wall pinches.
 * The target tile (x1, y1) itself is visible even if it is a WALL or LOCKED door.
 */
export function hasLineOfSight(
  tiles: readonly TileKind[],
  lockedDoorTiles: ReadonlySet<number>,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  w = GRID_W,
  h = GRID_H,
): boolean {
  if (!inBounds(x0, y0, w, h) || !inBounds(x1, y1, w, h)) return false;
  if (x0 === x1 && y0 === y1) return true;

  const isOpaque = (x: number, y: number): boolean => {
    const idx = tileIndex(x, y, w);
    return tiles[idx] === 'WALL' || lockedDoorTiles.has(idx);
  };

  let cx = x0;
  let cy = y0;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;

  while (cx !== x1 || cy !== y1) {
    const prevX = cx;
    const prevY = cy;
    const e2 = err * 2;
    let steppedX = false;
    let steppedY = false;
    if (e2 > -dy) {
      err -= dy;
      cx += sx;
      steppedX = true;
    }
    if (e2 < dx) {
      err += dx;
      cy += sy;
      steppedY = true;
    }

    // Prevent seeing diagonally through a 2-wall corner pinch
    if (steppedX && steppedY) {
      if (isOpaque(prevX + sx, prevY) && isOpaque(prevX, prevY + sy)) {
        return false;
      }
    }

    if (cx === x1 && cy === y1) {
      return true;
    }
    if (isOpaque(cx, cy)) {
      return false;
    }
  }
  return true;
}

export interface ScavengerVisibility {
  visibleTiles: number[];
  flashlightTiles: number[];
  range: number;
}

export function computeScavengerVisibility(
  state: GameState,
  scavenger: ScavengerState,
  lockedDoorTiles?: ReadonlySet<number>,
): ScavengerVisibility {
  const locked = lockedDoorTiles ?? getLockedDoorTileSet(state);
  const range = SCAVENGER_FLASHLIGHT_RANGE + (scavenger.scanBoost ? SCAVENGER_SCAN_BONUS : 0);
  const ambSq = SCAVENGER_AMBIENT_RADIUS * SCAVENGER_AMBIENT_RADIUS;
  const rangeSq = range * range;
  const fv = dirVector(scavenger.facing);

  const visibleTiles: number[] = [];
  const flashlightTiles: number[] = [];

  const minX = Math.max(0, scavenger.x - range);
  const maxX = Math.min(state.width - 1, scavenger.x + range);
  const minY = Math.max(0, scavenger.y - range);
  const maxY = Math.min(state.height - 1, scavenger.y + range);

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const dSq = euclideanSq(scavenger.x, scavenger.y, x, y);
      if (dSq > rangeSq) continue;

      const inAmbient = dSq <= ambSq;
      let inCone = false;
      if (dSq > 0) {
        const vx = x - scavenger.x;
        const vy = y - scavenger.y;
        const dot = vx * fv.x + vy * fv.y;
        if (dot > 0 && dot / Math.sqrt(dSq) >= FLASHLIGHT_COS_THRESHOLD) {
          inCone = true;
        }
      }

      if (!inAmbient && !inCone) continue;

      if (hasLineOfSight(state.tiles, locked, scavenger.x, scavenger.y, x, y, state.width, state.height)) {
        const idx = tileIndex(x, y, state.width);
        visibleTiles.push(idx);
        if (inCone) {
          flashlightTiles.push(idx);
        }
      }
    }
  }

  return { visibleTiles, flashlightTiles, range };
}

export function computeDroneVision(
  state: GameState,
  drone: MonsterState,
  lockedDoorTiles?: ReadonlySet<number>,
): number[] {
  if (drone.species !== 'DRONE') return [];
  const locked = lockedDoorTiles ?? getLockedDoorTileSet(state);
  const range = DRONE_VISION_RANGE;
  const rangeSq = range * range;
  const fv = dirVector(drone.facing);
  const visible: number[] = [];

  const minX = Math.max(0, drone.x - range);
  const maxX = Math.min(state.width - 1, drone.x + range);
  const minY = Math.max(0, drone.y - range);
  const maxY = Math.min(state.height - 1, drone.y + range);

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const dSq = euclideanSq(drone.x, drone.y, x, y);
      if (dSq > rangeSq) continue;
      if (dSq === 0) {
        visible.push(tileIndex(x, y, state.width));
        continue;
      }
      const vx = x - drone.x;
      const vy = y - drone.y;
      const dot = vx * fv.x + vy * fv.y;
      const inCone = dot > 0 && dot / Math.sqrt(dSq) >= DRONE_COS_THRESHOLD;
      if (!inCone) continue;

      if (hasLineOfSight(state.tiles, locked, drone.x, drone.y, x, y, state.width, state.height)) {
        visible.push(tileIndex(x, y, state.width));
      }
    }
  }
  return visible;
}

export function computeHearingCues(state: GameState, scavenger: ScavengerState): HearingCue[] {
  const cues: HearingCue[] = [];
  for (const ripple of state.soundRipples) {
    if (ripple.loudness <= 0) continue;
    // Ignore scavenger's own footsteps/actions
    if (ripple.actorId === scavenger.id) continue;
    const dist = manhattan(scavenger.x, scavenger.y, ripple.x, ripple.y);
    if (dist > SCAVENGER_HEARING_RADIUS) continue;
    if (dist === 0) continue;
    cues.push({
      dir: deltaToCompass(ripple.x - scavenger.x, ripple.y - scavenger.y),
      distanceBucket: dist <= 3 ? 'NEAR' : 'MID',
      loudness: ripple.loudness,
      kind: ripple.kind,
    });
  }
  return cues;
}

export function computeRadarBlips(state: GameState): {
  blips: RadarBlipView[];
  noisyCount: number;
} {
  let noisyCount = 0;
  const blips: RadarBlipView[] = state.monsters.map((m, mIdx) => {
    let bx = m.x;
    let by = m.y;
    let vx = m.x - m.prevX;
    let vy = m.y - m.prevY;

    if (state.mode === 'noisy_radar') {
      const h = mixHash(state.seed, state.beat * 31 + 7, mIdx * 131 + 17);
      const roll = h % 100;
      if (roll < 25) {
        // Deterministic ±1..2 tile sensor jitter onto an in-bounds non-WALL, non-SHIP tile
        const offsets = [-2, -1, 1, 2];
        const jx = offsets[(h >>> 8) % offsets.length]!;
        const jy = offsets[(h >>> 12) % offsets.length]!;
        const candX = Math.max(4, Math.min(state.width - 2, m.x + jx));
        const candY = Math.max(1, Math.min(state.height - 2, m.y + jy));
        const candIdx = tileIndex(candX, candY, state.width);
        if (state.tiles[candIdx] !== 'WALL' && state.tiles[candIdx] !== 'SHIP') {
          bx = candX;
          by = candY;
        } else {
          // Fallback to smaller ±1 jitter on walkable tile
          const smallCandX = Math.max(4, Math.min(state.width - 2, m.x + Math.sign(jx)));
          const smallCandY = Math.max(1, Math.min(state.height - 2, m.y + Math.sign(jy)));
          if (state.tiles[tileIndex(smallCandX, smallCandY, state.width)] !== 'WALL') {
            bx = smallCandX;
            by = smallCandY;
          }
        }
        noisyCount++;
      } else if (roll < 35 && state.beat > 0) {
        // Occasional 1-beat stale blip
        bx = m.prevX;
        by = m.prevY;
        vx = 0;
        vy = 0;
        noisyCount++;
      }
    }

    return {
      blipId: m.blipId,
      x: bx,
      y: by,
      vx,
      vy,
      room: state.rooms[tileIndex(bx, by, state.width)] ?? 'CORRIDOR',
    };
  });

  // Sort strictly by blipId so array order NEVER reveals M1..M4 species!
  blips.sort((a, b) => a.blipId.localeCompare(b.blipId));
  return { blips, noisyCount };
}

function getActivePublicPings(state: GameState): PublicPingView[] {
  return state.pings
    .filter((p) => state.beat - p.beat <= 6)
    .slice(-8)
    .map((p) => ({
      id: p.id,
      beat: p.beat,
      x: p.x,
      y: p.y,
      tag: p.tag,
      ...(p.note !== undefined ? { note: p.note } : {}),
    }));
}

export function buildObservation(state: GameState, seatId: SeatId): SeatObservation {
  if (seatId === 'R0') {
    if (!state.hasRadar) {
      throw new Error(`Seat R0 does not exist in mode ${state.mode}`);
    }
    const { blips } = computeRadarBlips(state);
    const crateValById = new Map(state.crates.map((c) => [c.id, c.value]));

    const obs: RadarObservation = {
      role: 'RADAR',
      seatId: 'R0',
      beat: state.beat,
      maxBeats: state.maxBeats,
      quota: state.quota,
      deliveredValue: state.deliveredValue,
      totalFacilityValue: state.totalFacilityValue,
      sensorStatus: state.mode === 'noisy_radar' ? 'INTERFERENCE' : 'NOMINAL',
      width: state.width,
      height: state.height,
      blueprint: [...state.tiles],
      rooms: [...state.rooms],
      roomBounds: { ...state.roomBounds },
      scavengers: state.scavengers.map((s) => ({
        id: s.id,
        x: s.x,
        y: s.y,
        hp: s.hp,
        maxHp: s.maxHp,
        facing: s.facing,
        carriedCount: s.carried.length,
        carriedValue: s.carried.reduce((acc, cid) => acc + (crateValById.get(cid) ?? 0), 0),
        status: s.status,
        room: state.rooms[tileIndex(s.x, s.y, state.width)] ?? 'CORRIDOR',
      })),
      doors: state.doors.map((d) => ({
        id: d.id,
        x: d.x,
        y: d.y,
        roomA: d.roomA,
        roomB: d.roomB,
        locked: d.locked,
      })),
      radarLockedDoors: [...state.radarLockedDoors],
      capacitorLimit: DOOR_CAPACITOR_LIMIT,
      uncollectedCrates: state.crates
        .filter((c) => c.status === 'floor')
        .map((c) => ({
          id: c.id,
          x: c.x,
          y: c.y,
          value: c.value,
          room: c.room,
        })),
      blips,
      activePings: getActivePublicPings(state),
      recentRadio: state.radioLog.slice(-12).map((m) => ({ ...m })),
    };

    assertZeroLeakObservation(state, seatId, obs);
    return obs;
  }

  const scavenger = state.scavengers.find((s) => s.id === seatId);
  if (!scavenger) {
    throw new Error(`Unknown scavenger seat ${seatId}`);
  }

  const locked = getLockedDoorTileSet(state);
  const vis = computeScavengerVisibility(state, scavenger, locked);
  const visSet = new Set<number>(vis.visibleTiles);

  const visibleMonsters: VisibleMonsterInfo[] = [];
  for (const m of state.monsters) {
    const idx = tileIndex(m.x, m.y, state.width);
    if (visSet.has(idx)) {
      visibleMonsters.push({
        id: m.id,
        species: m.species,
        x: m.x,
        y: m.y,
        facing: m.facing,
        distManhattan: manhattan(scavenger.x, scavenger.y, m.x, m.y),
      });
    }
  }

  const visibleCrates: VisibleCrateInfo[] = [];
  for (const c of state.crates) {
    if (c.status !== 'floor') continue;
    const idx = tileIndex(c.x, c.y, state.width);
    if (visSet.has(idx)) {
      visibleCrates.push({
        id: c.id,
        x: c.x,
        y: c.y,
        value: c.value,
        room: c.room,
        distManhattan: manhattan(scavenger.x, scavenger.y, c.x, c.y),
      });
    }
  }

  const visibleTeammates: VisibleTeammateInfo[] = [];
  for (const other of state.scavengers) {
    if (other.id === scavenger.id) continue;
    const idx = tileIndex(other.x, other.y, state.width);
    if (visSet.has(idx)) {
      visibleTeammates.push({
        id: other.id,
        x: other.x,
        y: other.y,
        hp: other.hp,
        carriedCount: other.carried.length,
        status: other.status,
        distManhattan: manhattan(scavenger.x, scavenger.y, other.x, other.y),
      });
    }
  }

  const rememberedSet = new Set(scavenger.knownLockedDoors);
  const doors: ScavengerDoorView[] = state.doors.map((d) => {
    const dIdx = tileIndex(d.x, d.y, state.width);
    const canSeeDoor = visSet.has(dIdx) || manhattan(scavenger.x, scavenger.y, d.x, d.y) <= 1;
    return {
      id: d.id,
      x: d.x,
      y: d.y,
      roomA: d.roomA,
      roomB: d.roomB,
      locked: canSeeDoor ? d.locked : null,
      rememberedLocked: rememberedSet.has(d.id),
    };
  });

  const crateValById = new Map(state.crates.map((c) => [c.id, c.value]));
  const selfIdx = tileIndex(scavenger.x, scavenger.y, state.width);

  const obs: ScavengerObservation = {
    role: 'SCAVENGER',
    seatId: scavenger.id,
    beat: state.beat,
    maxBeats: state.maxBeats,
    quota: state.quota,
    deliveredValue: state.deliveredValue,
    hasRadar: state.hasRadar,
    width: state.width,
    height: state.height,
    blueprint: [...state.tiles],
    rooms: [...state.rooms],
    roomBounds: { ...state.roomBounds },
    self: {
      id: scavenger.id,
      x: scavenger.x,
      y: scavenger.y,
      hp: scavenger.hp,
      maxHp: scavenger.maxHp,
      damageCooldown: scavenger.damageCooldown,
      facing: scavenger.facing,
      scanBoost: scavenger.scanBoost,
      carried: scavenger.carried.map((cid) => ({
        id: cid,
        value: crateValById.get(cid) ?? 0,
      })),
      maxCarry: MAX_CARRY,
      status: scavenger.status,
      inShip: state.tiles[selfIdx] === 'SHIP',
      room: state.rooms[selfIdx] ?? 'CORRIDOR',
    },
    visibleTiles: vis.visibleTiles,
    visibleMonsters,
    visibleCrates,
    visibleTeammates,
    teamRoster: state.scavengers.map((s) => ({ id: s.id, status: s.status })),
    doors,
    hearingCues: computeHearingCues(state, scavenger),
    activePings: getActivePublicPings(state),
    recentRadio: state.radioLog.slice(-12).map((m) => ({ ...m })),
  };

  assertZeroLeakObservation(state, seatId, obs);
  return obs;
}

/**
 * Fail-closed zero-leak invariant checker.
 * Throws immediately if ANY hidden state leaks into a seat observation.
 */
export function assertZeroLeakObservation(
  state: GameState,
  seatId: SeatId,
  obs: SeatObservation,
): void {
  const raw = obs as unknown as Record<string, unknown>;

  if (seatId === 'R0') {
    if (obs.role !== 'RADAR' || obs.seatId !== 'R0') {
      throw new Error(`Zero-leak violation: expected RADAR obs for R0`);
    }
    const forbiddenTopKeys = ['monsters', 'monsterSpecies', 'species', 'alertTargets', 'patrolRoutes'];
    for (const k of forbiddenTopKeys) {
      if (k in raw) {
        throw new Error(`Zero-leak violation: Radar obs contains forbidden key "${k}"`);
      }
    }
    if (obs.blips.length !== state.monsters.length) {
      throw new Error(`Zero-leak violation: Radar blip count mismatch`);
    }
    const validBlips = new Set<string>(BLIP_IDS);
    for (let i = 0; i < obs.blips.length; i++) {
      const b = obs.blips[i] as unknown as Record<string, unknown>;
      if (!validBlips.has(String(b.blipId))) {
        throw new Error(`Zero-leak violation: invalid blipId ${String(b.blipId)}`);
      }
      if (i > 0 && obs.blips[i - 1]!.blipId.localeCompare(obs.blips[i]!.blipId) > 0) {
        throw new Error(`Zero-leak violation: Radar blips must be sorted by blipId to prevent order leak`);
      }
      const forbiddenBlipKeys = [
        'species',
        'monsterId',
        'id',
        'hp',
        'aiState',
        'alertTarget',
        'alertTimer',
        'patrolRoute',
        'visionCone',
        'facing',
      ];
      for (const fk of forbiddenBlipKeys) {
        if (fk in b) {
          throw new Error(`Zero-leak violation: Radar blip exposes forbidden field "${fk}"`);
        }
      }
      const serialized = JSON.stringify(b);
      if (serialized.includes('STALKER') || serialized.includes('DRONE')) {
        throw new Error(`Zero-leak violation: Radar blip leaked monster species string`);
      }
    }
    return;
  }

  // Scavenger zero-leak checks
  if (obs.role !== 'SCAVENGER' || obs.seatId !== seatId) {
    throw new Error(`Zero-leak violation: expected SCAVENGER obs for ${seatId}`);
  }
  const forbiddenScavKeys = [
    'mode',
    'radarAlignment',
    'hiddenRole',
    'blips',
    'allMonsters',
    'allCrates',
    'uncollectedCrates',
    'monsters',
    'contradictions',
  ];
  for (const k of forbiddenScavKeys) {
    if (k in raw) {
      throw new Error(`Zero-leak violation: Scavenger ${seatId} obs contains forbidden key "${k}"`);
    }
  }

  const scavenger = state.scavengers.find((s) => s.id === seatId);
  if (!scavenger) {
    throw new Error(`Zero-leak violation: unknown scavenger ${seatId}`);
  }
  const expectedVis = new Set(computeScavengerVisibility(state, scavenger).visibleTiles);

  for (const vm of obs.visibleMonsters) {
    const actual = state.monsters.find((m) => m.id === vm.id);
    if (!actual) {
      throw new Error(`Zero-leak violation: Scavenger ${seatId} saw nonexistent monster ${vm.id}`);
    }
    const idx = tileIndex(actual.x, actual.y, state.width);
    if (!expectedVis.has(idx)) {
      throw new Error(
        `Zero-leak violation: Scavenger ${seatId} leaked unspotted monster ${vm.id} at (${actual.x},${actual.y})`,
      );
    }
  }

  for (const vc of obs.visibleCrates) {
    const actual = state.crates.find((c) => c.id === vc.id);
    if (!actual || actual.status !== 'floor') {
      throw new Error(`Zero-leak violation: Scavenger ${seatId} saw invalid crate ${vc.id}`);
    }
    const idx = tileIndex(actual.x, actual.y, state.width);
    if (!expectedVis.has(idx)) {
      throw new Error(
        `Zero-leak violation: Scavenger ${seatId} leaked unseen crate ${vc.id} at (${actual.x},${actual.y})`,
      );
    }
  }

  for (const d of obs.doors) {
    if (d.locked !== null) {
      const idx = tileIndex(d.x, d.y, state.width);
      const adjacent = manhattan(scavenger.x, scavenger.y, d.x, d.y) <= 1;
      if (!expectedVis.has(idx) && !adjacent) {
        throw new Error(
          `Zero-leak violation: Scavenger ${seatId} leaked out-of-sight door state for ${d.id}`,
        );
      }
    }
  }

  for (const cue of obs.hearingCues) {
    const cueObj = cue as unknown as Record<string, unknown>;
    for (const fk of ['x', 'y', 'monsterId', 'species', 'actorId']) {
      if (fk in cueObj) {
        throw new Error(`Zero-leak violation: Hearing cue leaked forbidden field "${fk}"`);
      }
    }
  }

  for (const p of obs.activePings) {
    const pObj = p as unknown as Record<string, unknown>;
    if ('truth' in pObj || 'obeyed' in pObj || 'recipient' in pObj) {
      throw new Error(`Zero-leak violation: Public ping leaked ground-truth field`);
    }
  }
}

export function getDirectionTo(fromX: number, fromY: number, toX: number, toY: number): Direction {
  const dx = toX - fromX;
  const dy = toY - fromY;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? 'E' : 'W';
  }
  return dy >= 0 ? 'S' : 'N';
}
