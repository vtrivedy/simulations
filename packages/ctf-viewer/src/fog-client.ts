/**
 * Exact client-side port of `packages/ctf-engine/src/fog.ts` visibility & LOS logic.
 * Guarantees 100% parity between rendered Fog-of-War, Vision Cones, Beacon Radar,
 * and Smoke LOS Occlusion in the viewer and the engine's zero-leak observations.
 */
import {
  DEPTH,
  DIR_VECTORS,
  KITS,
  SMOKE_RADIUS,
  WIDTH,
  isInside,
  tileIndex,
  type PlayerState,
  type ReplayFrame,
  type TeamId,
  type Tile,
} from './types';

export function visionRange(p: PlayerState): number {
  const kit = KITS[p.kit];
  return kit.vision + (p.y >= 1 ? 2 : 0);
}

export function symRoundStep(start: number, delta: number, num: number, den: number): number {
  return start + Math.sign(delta) * Math.round((Math.abs(delta) * num) / den);
}

export function buildSmokeMask(frame: ReplayFrame): Uint8Array {
  const mask = new Uint8Array(WIDTH * DEPTH);
  for (const sm of frame.smokes) {
    if (sm.expiresTick <= frame.tick) continue;
    const r = sm.radius ?? SMOKE_RADIUS;
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const sx = sm.x + dx;
        const sz = sm.z + dz;
        if (isInside(sx, sz)) {
          mask[tileIndex(sx, sz)] = 1;
        }
      }
    }
  }
  return mask;
}

export function hasLineOfSight(
  tiles: readonly Tile[],
  smokeMask: Uint8Array,
  fromX: number,
  fromZ: number,
  eyeY: number,
  toX: number,
  toZ: number,
  checkTerrain: boolean
): boolean {
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  const mDist = Math.abs(dx) + Math.abs(dz);
  if (mDist === 0) return true;

  if (mDist > 1 && smokeMask[tileIndex(toX, toZ)] === 1) {
    return false;
  }

  const dist = Math.hypot(dx, dz);
  const steps = Math.max(2, Math.ceil(dist * 2));
  for (let j = 1; j < steps; j++) {
    const u = symRoundStep(fromX, dx, j, steps);
    const v = symRoundStep(fromZ, dz, j, steps);
    if ((u === fromX && v === fromZ) || (u === toX && v === toZ)) continue;
    if (!isInside(u, v)) return false;
    const k = tileIndex(u, v);
    if (smokeMask[k] === 1) return false;
    if (checkTerrain && tiles[k]!.height > eyeY + 1) return false;
  }
  return true;
}

export function playerDirectSight(
  tiles: readonly Tile[],
  smokeMask: Uint8Array,
  p: PlayerState,
  tx: number,
  tz: number
): boolean {
  if (p.wait > 0) return false;
  const dx = tx - p.x;
  const dz = tz - p.z;
  const mDist = Math.abs(dx) + Math.abs(dz);
  if (mDist === 0) return true;

  const maxRange = visionRange(p);
  const distSq = dx * dx + dz * dz;
  if (mDist > 2) {
    if (distSq > maxRange * maxRange) return false;
    const [fx, fz] = DIR_VECTORS[p.facing];
    const dist = Math.sqrt(distSq);
    if ((dx * fx + dz * fz) / dist < 0.25) return false;
  }

  return hasLineOfSight(tiles, smokeMask, p.x, p.z, p.y, tx, tz, true);
}

export interface VisibilityMasks {
  /** 1 = visible by direct player eye cone */
  direct: Uint8Array;
  /** 1 = visible by team sensor beacon */
  beacon: Uint8Array;
  /** 1 = visible by either direct eye or beacon */
  combined: Uint8Array;
  /** 1 = inside an active smoke cloud */
  smoke: Uint8Array;
  /** 1 = would be in cone/beacon range if not blocked by smoke */
  smokeBlocked: Uint8Array;
}

function addPlayerSight(
  tiles: readonly Tile[],
  smokeMask: Uint8Array,
  emptySmoke: Uint8Array,
  p: PlayerState,
  out: VisibilityMasks
): void {
  if (p.wait > 0) return;
  const range = visionRange(p);
  const minX = Math.max(0, p.x - range);
  const maxX = Math.min(WIDTH - 1, p.x + range);
  const minZ = Math.max(0, p.z - range);
  const maxZ = Math.min(DEPTH - 1, p.z + range);
  for (let z = minZ; z <= maxZ; z++) {
    for (let x = minX; x <= maxX; x++) {
      const k = tileIndex(x, z);
      if (playerDirectSight(tiles, smokeMask, p, x, z)) {
        out.direct[k] = 1;
        out.combined[k] = 1;
      } else if (smokeMask[k] === 0 && playerDirectSight(tiles, emptySmoke, p, x, z)) {
        out.smokeBlocked[k] = 1;
      }
    }
  }
}

function addTeamBeacons(
  tiles: readonly Tile[],
  smokeMask: Uint8Array,
  emptySmoke: Uint8Array,
  frame: ReplayFrame,
  team: TeamId,
  out: VisibilityMasks
): void {
  for (const b of frame.beacons) {
    if (b.team !== team || b.hp <= 0) continue;
    const r = b.radius;
    const rSq = r * r;
    const minX = Math.max(0, b.x - r);
    const maxX = Math.min(WIDTH - 1, b.x + r);
    const minZ = Math.max(0, b.z - r);
    const maxZ = Math.min(DEPTH - 1, b.z + r);
    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++) {
        const dx = x - b.x;
        const dz = z - b.z;
        if (dx * dx + dz * dz > rSq) continue;
        const k = tileIndex(x, z);
        if (hasLineOfSight(tiles, smokeMask, b.x, b.z, b.y, x, z, true)) {
          out.beacon[k] = 1;
          out.combined[k] = 1;
        } else if (smokeMask[k] === 0 && hasLineOfSight(tiles, emptySmoke, b.x, b.z, b.y, x, z, true)) {
          out.smokeBlocked[k] = 1;
        }
      }
    }
  }
}

const EMPTY_SMOKE = new Uint8Array(WIDTH * DEPTH);

export function computePerspectiveVisibility(
  tiles: readonly Tile[],
  frame: ReplayFrame,
  mode: 'all' | 'ember' | 'tide' | 'seat',
  seatId: number | null
): VisibilityMasks {
  const smoke = buildSmokeMask(frame);
  const out: VisibilityMasks = {
    direct: new Uint8Array(WIDTH * DEPTH),
    beacon: new Uint8Array(WIDTH * DEPTH),
    combined: new Uint8Array(WIDTH * DEPTH),
    smoke,
    smokeBlocked: new Uint8Array(WIDTH * DEPTH),
  };

  if (mode === 'all') {
    out.combined.fill(1);
    // Still compute per-team direct/beacon for Vision Cones overlay!
    for (const p of frame.players) {
      addPlayerSight(tiles, smoke, EMPTY_SMOKE, p, out);
    }
    addTeamBeacons(tiles, smoke, EMPTY_SMOKE, frame, 0, out);
    addTeamBeacons(tiles, smoke, EMPTY_SMOKE, frame, 1, out);
    return out;
  }

  if (mode === 'seat' && seatId !== null) {
    const p = frame.players.find((pl) => pl.id === seatId) ?? frame.players[seatId];
    if (p) {
      addPlayerSight(tiles, smoke, EMPTY_SMOKE, p, out);
      addTeamBeacons(tiles, smoke, EMPTY_SMOKE, frame, p.team, out);
    }
    return out;
  }

  const team: TeamId = mode === 'ember' ? 0 : 1;
  for (const p of frame.players) {
    if (p.team === team) {
      addPlayerSight(tiles, smoke, EMPTY_SMOKE, p, out);
    }
  }
  addTeamBeacons(tiles, smoke, EMPTY_SMOKE, frame, team, out);
  return out;
}

/** Parabolic throw flight point matching `ctf-engine/src/fog.ts` */
export function flightPoint(
  fromX: number,
  fromY: number,
  fromZ: number,
  toX: number,
  toY: number,
  toZ: number,
  u: number
): { x: number; y: number; z: number } {
  const clamped = Math.max(0, Math.min(1, u));
  return {
    x: fromX + (toX - fromX) * clamped,
    z: fromZ + (toZ - fromZ) * clamped,
    y: fromY + 1.2 + (toY - fromY - 1.2) * clamped + 4 * clamped * (1 - clamped),
  };
}
