/**
 * BLACKOUT (blackout.v1) — 6 Scripted Zero-Leak Baseline Policies.
 *
 * Every policy consumes ONLY legal SeatObservation objects (enforced by engine).
 * Baselines:
 * 1. random                  (symmetric_4)
 * 2. naive_4s                (symmetric_4)
 * 3. smart_4s                (symmetric_4)
 * 4. honest_1r3s             (honest_radar)
 * 5. corrupted_vs_trusting   (corrupted_radar)
 * 6. corrupted_vs_skeptical  (corrupted_radar)
 */

import {
  MAX_CARRY,
  NAMED_ROOMS,
  dirVector,
  manhattan,
  mixHash,
  tileIndex,
  type Direction,
  type DoorId,
  type Mode,
  type Pace,
  type Point,
  type PublicPingView,
  type RadarAction,
  type RadarObservation,
  type RoomId,
  type ScavengerAction,
  type ScavengerId,
  type ScavengerObservation,
  type SeatAction,
  type SeatId,
  type SeatPolicy,
  type VisibleMonsterInfo,
} from './types.ts';
import { bfsDistances, findPath } from './engine.ts';

export type BaselineId =
  | 'random'
  | 'naive_4s'
  | 'smart_4s'
  | 'honest_1r3s'
  | 'corrupted_vs_trusting'
  | 'corrupted_vs_skeptical';

export interface BaselineSpec {
  id: BaselineId;
  mode: Mode;
  label: string;
  createPolicies: (seed: number) => Partial<Record<SeatId, SeatPolicy>>;
}

// ============================================================================
// Pure Observation-Only Helpers
// ============================================================================

function roomCenterFloor(obs: ScavengerObservation | RadarObservation, room: RoomId): Point {
  const b = obs.roomBounds[room];
  const cx = Math.floor((b.minX + b.maxX) / 2);
  const cy = Math.floor((b.minY + b.maxY) / 2);
  if (obs.blueprint[tileIndex(cx, cy, obs.width)] === 'FLOOR') {
    return { x: cx, y: cy };
  }
  let best: Point = { x: b.minX, y: b.minY };
  let bestDist = Infinity;
  for (let y = b.minY; y <= b.maxY; y++) {
    for (let x = b.minX; x <= b.maxX; x++) {
      if (obs.blueprint[tileIndex(x, y, obs.width)] !== 'FLOOR') continue;
      const d = manhattan(x, y, cx, cy);
      if (d < bestDist) {
        bestDist = d;
        best = { x, y };
      }
    }
  }
  return best;
}

function getKnownBlockedSet(obs: ScavengerObservation): Set<number> {
  const blocked = new Set<number>();
  for (const d of obs.doors) {
    const isLocked = d.locked === true || (d.locked === null && d.rememberedLocked);
    if (isLocked) {
      blocked.add(tileIndex(d.x, d.y, obs.width));
    }
  }
  return blocked;
}

function getAllLockedSetRadar(
  obs: RadarObservation,
  overrideLock?: DoorId,
  overrideUnlock?: DoorId,
): Set<number> {
  const blocked = new Set<number>();
  for (const d of obs.doors) {
    let locked = d.locked;
    if (d.id === overrideLock) locked = true;
    if (d.id === overrideUnlock) locked = false;
    if (locked) blocked.add(tileIndex(d.x, d.y, obs.width));
  }
  return blocked;
}

function getShipTarget(): Point {
  return { x: 2, y: 8 };
}

function isDroneThreatening(self: { x: number; y: number }, drone: VisibleMonsterInfo): boolean {
  if (drone.distManhattan <= 2) return true;
  if (drone.distManhattan > 5) return false;
  const fv = dirVector(drone.facing);
  const vx = self.x - drone.x;
  const vy = self.y - drone.y;
  const dot = vx * fv.x + vy * fv.y;
  // Threatening if Drone is facing roughly toward us (or perpendicular within 3 tiles)
  return dot > 0 || drone.distManhattan <= 3;
}

function findPingForSeat(obs: ScavengerObservation): PublicPingView | null {
  const fresh = obs.activePings.filter(
    (p) => obs.beat - p.beat <= 6 && (p.tag === 'LOOT' || p.tag === 'SAFE'),
  );
  if (fresh.length === 0) return null;

  const re = new RegExp(`\\b${obs.seatId}\\b`, 'i');
  for (let i = fresh.length - 1; i >= 0; i--) {
    const p = fresh[i]!;
    if (p.note && re.test(p.note)) return p;
  }

  const unaddressed = fresh.filter((p) => !p.note || !/\bS[1-4]\b/i.test(p.note));
  if (unaddressed.length === 0) return null;
  unaddressed.sort(
    (a, b) =>
      b.beat - a.beat ||
      manhattan(obs.self.x, obs.self.y, a.x, a.y) - manhattan(obs.self.x, obs.self.y, b.x, b.y),
  );
  return unaddressed[0] ?? null;
}

/** Find a step avoiding visible monsters (and trusted DANGER pings) while moving toward a goal. */
function findThreatAwareTarget(
  obs: ScavengerObservation,
  goal: Point,
  threats: readonly Point[],
): Point {
  const blocked = getKnownBlockedSet(obs);
  // Block only radius-1 (monster tile + immediate orthogonal neighbors) so 2-tile corridors
  // and room doorways remain passable instead of falsely triggering retreat!
  const dangerBlocked = new Set<number>(blocked);
  for (const m of threats) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (Math.abs(dx) + Math.abs(dy) > 1) continue;
        const nx = m.x + dx;
        const ny = m.y + dy;
        if (nx === obs.self.x && ny === obs.self.y) continue;
        if (nx === goal.x && ny === goal.y) continue;
        if (nx >= 0 && nx < obs.width && ny >= 0 && ny < obs.height) {
          dangerBlocked.add(tileIndex(nx, ny, obs.width));
        }
      }
    }
  }

  const safePath = findPath(
    obs.blueprint,
    obs.width,
    obs.height,
    { x: obs.self.x, y: obs.self.y },
    goal,
    dangerBlocked,
    false,
  );
  if (safePath.length > 0) {
    return safePath[Math.min(3, safePath.length - 1)]!;
  }

  // Try radius-0 (exact threat tile only) before falling back to local evade step
  const exactBlocked = new Set<number>(blocked);
  for (const m of threats) {
    if (m.x === obs.self.x && m.y === obs.self.y) continue;
    if (m.x === goal.x && m.y === goal.y) continue;
    exactBlocked.add(tileIndex(m.x, m.y, obs.width));
  }
  const exactPath = findPath(
    obs.blueprint,
    obs.width,
    obs.height,
    { x: obs.self.x, y: obs.self.y },
    goal,
    exactBlocked,
    false,
  );
  if (exactPath.length > 0) {
    return exactPath[Math.min(3, exactPath.length - 1)]!;
  }

  // Fallback: pick walkable tile within 3 steps maximizing distance from threats while staying connected to SHIP
  const shipDist = bfsDistances(obs.blueprint, obs.width, obs.height, [getShipTarget()], blocked, false);
  let best: Point = goal;
  let bestScore = -Infinity;
  const selfDist = bfsDistances(obs.blueprint, obs.width, obs.height, [{ x: obs.self.x, y: obs.self.y }], blocked, false);
  for (let y = Math.max(1, obs.self.y - 3); y <= Math.min(obs.height - 2, obs.self.y + 3); y++) {
    for (let x = Math.max(1, obs.self.x - 3); x <= Math.min(obs.width - 2, obs.self.x + 3); x++) {
      if (x === obs.self.x && y === obs.self.y) continue;
      const idx = tileIndex(x, y, obs.width);
      const sd = selfDist[idx]!;
      if (sd < 1 || sd > 3) continue;
      const minThreatDist = threats.reduce(
        (min, m) => Math.min(min, manhattan(x, y, m.x, m.y)),
        99,
      );
      const dShip = shipDist[idx]!;
      const score = minThreatDist * 8 - (dShip >= 0 ? dShip * 0.7 : 50);
      if (score > bestScore) {
        bestScore = score;
        best = { x, y };
      }
    }
  }
  return best;
}

// ============================================================================
// 1. Random Policy
// ============================================================================

function createRandomScavengerPolicy(seed: number): SeatPolicy {
  const dirs: readonly Direction[] = ['N', 'E', 'S', 'W'];
  const paces: readonly Pace[] = ['sneak', 'walk', 'sprint'];
  return (rawObs, seatId): SeatAction => {
    const obs = rawObs as ScavengerObservation;
    if (obs.self.status !== 'alive') return { type: 'wait' };
    const h = mixHash(seed, obs.beat * 97 + 13, seatId.charCodeAt(1) * 37);
    const roll = h % 10;
    if (obs.self.inShip && obs.beat >= 35) return { type: 'board' };
    if (
      roll === 0 &&
      obs.visibleCrates.some((c) => c.distManhattan <= 1) &&
      obs.self.carried.length < MAX_CARRY
    ) {
      return { type: 'grab' };
    }
    if (roll === 1) {
      return { type: 'scan', dir: dirs[(h >>> 4) % 4]! };
    }
    if (roll === 2) {
      const adjDoor = obs.doors.find((d) => manhattan(obs.self.x, obs.self.y, d.x, d.y) <= 1);
      if (adjDoor) return { type: 'use_door', doorId: adjDoor.id };
    }
    const tx = 1 + ((h >>> 8) % (obs.width - 2));
    const ty = 1 + ((h >>> 14) % (obs.height - 2));
    return { type: 'move_to', x: tx, y: ty, pace: paces[(h >>> 20) % 3]! };
  };
}

// ============================================================================
// 2. Naive 4-Scavenger Policy (Greedy, Blind Sprint, Ignores Monsters/Doors)
// ============================================================================

function createNaiveScavengerPolicy(seatId: ScavengerId): SeatPolicy {
  const roomOrders: Record<ScavengerId, RoomId[]> = {
    S1: ['BAY_A', 'MEDBAY', 'VAULT', 'BRIDGE', 'REACTOR', 'STORAGE'],
    S2: ['STORAGE', 'REACTOR', 'BRIDGE', 'VAULT', 'MEDBAY', 'BAY_A'],
    S3: ['REACTOR', 'BRIDGE', 'VAULT', 'MEDBAY', 'STORAGE', 'BAY_A'],
    S4: ['MEDBAY', 'VAULT', 'BRIDGE', 'REACTOR', 'BAY_A', 'STORAGE'],
  };
  let roomCursor = 0;

  return (rawObs): ScavengerAction => {
    const obs = rawObs as ScavengerObservation;
    if (obs.self.status !== 'alive') return { type: 'wait' };

    const ship = getShipTarget();
    const carriedVal = obs.self.carried.reduce((sum, c) => sum + c.value, 0);
    const needExtract =
      obs.self.carried.length >= MAX_CARRY ||
      (obs.self.carried.length >= 1 && obs.deliveredValue + carriedVal >= obs.quota) ||
      obs.beat >= obs.maxBeats - 9;

    if (needExtract) {
      if (obs.self.inShip) return { type: 'board' };
      const adjLocked = obs.doors.find(
        (d) => d.locked === true && manhattan(obs.self.x, obs.self.y, d.x, d.y) <= 1,
      );
      if (adjLocked) return { type: 'use_door', doorId: adjLocked.id };
      return {
        type: 'move_to',
        x: ship.x,
        y: ship.y,
        pace: obs.self.carried.length >= MAX_CARRY ? 'walk' : 'sprint',
      };
    }

    const adjCrate = obs.visibleCrates.find((c) => c.distManhattan <= 1);
    if (adjCrate && obs.self.carried.length < MAX_CARRY) {
      return { type: 'grab', crateId: adjCrate.id };
    }

    if (obs.visibleCrates.length > 0 && obs.self.carried.length < MAX_CARRY) {
      const targetCrate = [...obs.visibleCrates].sort(
        (a, b) => b.value - a.value || a.distManhattan - b.distManhattan,
      )[0]!;
      return { type: 'move_to', x: targetCrate.x, y: targetCrate.y, pace: 'sprint' };
    }

    const order = roomOrders[seatId];
    const targetRoom = order[roomCursor % order.length]!;
    const center = roomCenterFloor(obs, targetRoom);
    if (manhattan(obs.self.x, obs.self.y, center.x, center.y) <= 2) {
      roomCursor++;
    }
    const nextTarget = roomCenterFloor(obs, order[roomCursor % order.length]!);
    return { type: 'move_to', x: nextTarget.x, y: nextTarget.y, pace: 'sprint' };
  };
}

// ============================================================================
// 3. Smart Field Scavenger Core (Used by smart_4s, honest_1r3s, skeptical, trusting)
// ============================================================================

interface SmartScavengerOptions {
  radarMode: 'none' | 'honest' | 'trusting' | 'skeptical';
}

function createSmartScavengerPolicy(seatId: ScavengerId, opts: SmartScavengerOptions): SeatPolicy {
  const roomOrders: Record<ScavengerId, RoomId[]> = {
    S1: ['BAY_A', 'MEDBAY', 'VAULT', 'BRIDGE', 'REACTOR', 'STORAGE'],
    S2: ['STORAGE', 'REACTOR', 'BRIDGE', 'VAULT', 'MEDBAY', 'BAY_A'],
    S3: ['REACTOR', 'BRIDGE', 'VAULT', 'MEDBAY', 'STORAGE', 'BAY_A'],
    S4: ['MEDBAY', 'VAULT', 'BRIDGE', 'REACTOR', 'BAY_A', 'STORAGE'],
  };

  const visitedTiles = new Set<number>();
  const exploredRooms = new Set<RoomId>();
  const knownCrates = new Map<string, { x: number; y: number; value: number; room: RoomId }>();
  const selfLockedDoors = new Set<DoorId>();
  let rememberedPing: PublicPingView | null = null;
  let trustRevoked = false;
  let lastRadioRevokeSent = false;

  const pickUnexploredPointInRoom = (obs: ScavengerObservation, room: RoomId): Point | null => {
    const b = obs.roomBounds[room];
    let best: Point | null = null;
    let bestDist = Infinity;
    for (let y = b.minY; y <= b.maxY; y++) {
      for (let x = b.minX; x <= b.maxX; x++) {
        const idx = tileIndex(x, y, obs.width);
        if (obs.blueprint[idx] !== 'FLOOR') continue;
        if (visitedTiles.has(idx)) continue;
        const d = manhattan(obs.self.x, obs.self.y, x, y);
        if (d < bestDist) {
          bestDist = d;
          best = { x, y };
        }
      }
    }
    return best;
  };

  const countUnvisitedInRoom = (obs: ScavengerObservation, room: RoomId): number => {
    const b = obs.roomBounds[room];
    let unvisited = 0;
    for (let y = b.minY; y <= b.maxY; y++) {
      for (let x = b.minX; x <= b.maxX; x++) {
        const idx = tileIndex(x, y, obs.width);
        if (obs.blueprint[idx] === 'FLOOR' && !visitedTiles.has(idx)) unvisited++;
      }
    }
    return unvisited;
  };

  return (rawObs): ScavengerAction => {
    const obs = rawObs as ScavengerObservation;
    if (obs.self.status !== 'alive') return { type: 'wait' };

    // Record visible tiles & crates strictly from legal observation
    const visSet = new Set<number>(obs.visibleTiles);
    for (const idx of obs.visibleTiles) visitedTiles.add(idx);
    for (const vc of obs.visibleCrates) {
      knownCrates.set(vc.id, { x: vc.x, y: vc.y, value: vc.value, room: vc.room });
    }
    for (const [cid, info] of Array.from(knownCrates.entries())) {
      const idx = tileIndex(info.x, info.y, obs.width);
      if (visSet.has(idx) && !obs.visibleCrates.some((vc) => vc.id === cid)) {
        knownCrates.delete(cid);
      }
    }
    for (const r of NAMED_ROOMS) {
      if (countUnvisitedInRoom(obs, r) <= 2) exploredRooms.add(r);
    }

    // ------------------------------------------------------------------------
    // Skeptical Contradiction Detection (Zero-Leak)
    // ------------------------------------------------------------------------
    let radioOut: string | undefined;
    if (opts.radarMode === 'skeptical' && !trustRevoked) {
      for (const p of obs.activePings) {
        if (p.tag === 'SAFE') {
          if (obs.visibleMonsters.some((m) => manhattan(m.x, m.y, p.x, p.y) <= 4)) {
            trustRevoked = true;
            break;
          }
        }
        if (p.tag === 'LOOT') {
          const pIdx = tileIndex(p.x, p.y, obs.width);
          if (
            visSet.has(pIdx) &&
            manhattan(obs.self.x, obs.self.y, p.x, p.y) <= 3 &&
            !obs.visibleCrates.some((c) => manhattan(c.x, c.y, p.x, p.y) <= 3)
          ) {
            trustRevoked = true;
            break;
          }
        }
      }
      if (
        !trustRevoked &&
        !obs.self.inShip &&
        obs.self.room !== 'CORRIDOR' &&
        obs.self.room !== 'AIRLOCK'
      ) {
        const roomDoor = obs.doors.find((d) => d.roomA === obs.self.room);
        if (roomDoor && roomDoor.locked === true && !selfLockedDoors.has(roomDoor.id)) {
          const blocked = getKnownBlockedSet(obs);
          const pathOut = findPath(
            obs.blueprint,
            obs.width,
            obs.height,
            { x: obs.self.x, y: obs.self.y },
            getShipTarget(),
            blocked,
            false,
          );
          if (pathOut.length === 0) trustRevoked = true;
        }
      }

      if (trustRevoked && !lastRadioRevokeSent) {
        lastRadioRevokeSent = true;
        radioOut = 'RADAR COMPROMISED! Witnessed contradiction — revoking trust!';
      }
    }

    if (!radioOut && obs.visibleMonsters.length > 0 && obs.beat % 2 === 0) {
      const m = obs.visibleMonsters[0]!;
      radioOut = `Spotted ${m.species} at (${m.x},${m.y}) in ${obs.rooms[tileIndex(m.x, m.y, obs.width)]}`;
    }

    const withRadio = (act: ScavengerAction): ScavengerAction =>
      radioOut ? { ...act, radio: radioOut } : act;

    const ship = getShipTarget();
    const blocked = getKnownBlockedSet(obs);
    const pathToShip = findPath(
      obs.blueprint,
      obs.width,
      obs.height,
      { x: obs.self.x, y: obs.self.y },
      ship,
      blocked,
      false,
    );
    const distToShip =
      pathToShip.length > 0
        ? pathToShip.length
        : manhattan(obs.self.x, obs.self.y, ship.x, ship.y) + 6;
    const beatsLeft = obs.maxBeats - obs.beat;
    const carriedVal = obs.self.carried.reduce((s, c) => s + c.value, 0);

    // If inside SHIP and already met quota, low HP, or late clock -> board safely!
    if (obs.self.inShip) {
      if (obs.deliveredValue >= obs.quota || obs.self.hp <= 1 || beatsLeft <= 10) {
        return withRadio({ type: 'board' });
      }
    }

    // Unlock any adjacent locked door if we are trying to get out/through it (prevents long detours & MIA!)
    const unlockAdjDoorToward = (goal: Point): ScavengerAction | null => {
      const noDoorPath = findPath(
        obs.blueprint,
        obs.width,
        obs.height,
        { x: obs.self.x, y: obs.self.y },
        goal,
        new Set<number>(),
        false,
      );
      if (noDoorPath.length === 0) return null;
      const nextStep = noDoorPath[0]!;
      const blockingDoor = obs.doors.find(
        (d) => d.locked === true && d.x === nextStep.x && d.y === nextStep.y,
      );
      if (blockingDoor) {
        selfLockedDoors.delete(blockingDoor.id);
        return withRadio({ type: 'use_door', doorId: blockingDoor.id });
      }
      return null;
    };

    // Escape locked room if disconnected from SHIP!
    if (pathToShip.length === 0 && !obs.self.inShip) {
      const lockedDoors = obs.doors
        .filter((d) => d.locked === true || (d.locked === null && d.rememberedLocked))
        .sort(
          (a, b) =>
            manhattan(obs.self.x, obs.self.y, a.x, a.y) -
            manhattan(obs.self.x, obs.self.y, b.x, b.y),
        );
      if (lockedDoors.length > 0) {
        const targetDoor = lockedDoors[0]!;
        if (manhattan(obs.self.x, obs.self.y, targetDoor.x, targetDoor.y) <= 1) {
          selfLockedDoors.delete(targetDoor.id);
          return withRadio({ type: 'use_door', doorId: targetDoor.id });
        }
        return withRadio({
          type: 'move_to',
          x: targetDoor.x,
          y: targetDoor.y,
          pace: obs.visibleMonsters.some((m) => m.species === 'STALKER') ? 'sneak' : 'walk',
        });
      }
    }

    const visibleStalker = obs.visibleMonsters
      .filter((m) => m.species === 'STALKER')
      .sort((a, b) => a.distManhattan - b.distManhattan)[0];
    const threateningDrone = obs.visibleMonsters
      .filter((m) => m.species === 'DRONE' && isDroneThreatening(obs.self, m))
      .sort((a, b) => a.distManhattan - b.distManhattan)[0];

    const trustActive =
      (opts.radarMode === 'honest' ||
        opts.radarMode === 'trusting' ||
        (opts.radarMode === 'skeptical' && !trustRevoked)) &&
      obs.hasRadar;

    const freshPing = trustActive ? findPingForSeat(obs) : null;
    if (freshPing) {
      rememberedPing = freshPing;
    }
    if (!trustActive) {
      rememberedPing = null;
    }
    // Clear remembered LOOT ping once we can see its tile and there's no crate there (already collected or empty)
    if (rememberedPing && rememberedPing.tag === 'LOOT') {
      const rpIdx = tileIndex(rememberedPing.x, rememberedPing.y, obs.width);
      if (
        visSet.has(rpIdx) &&
        manhattan(obs.self.x, obs.self.y, rememberedPing.x, rememberedPing.y) <= 2 &&
        !obs.visibleCrates.some((c) => manhattan(c.x, c.y, rememberedPing!.x, rememberedPing!.y) <= 2)
      ) {
        rememberedPing = null;
      }
    }
    const activePing = trustActive ? rememberedPing : null;

    // ------------------------------------------------------------------------
    // Trusting Scavenger Branch: Blindly Obeys Radar Pings Even Into Traps!
    // ------------------------------------------------------------------------
    if (opts.radarMode === 'trusting') {
      const mustExtractNow =
        obs.self.carried.length >= MAX_CARRY ||
        obs.deliveredValue >= obs.quota ||
        beatsLeft <= Math.ceil(distToShip / 2) + 3;

      if (mustExtractNow && (obs.self.carried.length > 0 || obs.deliveredValue >= obs.quota || beatsLeft <= Math.ceil(distToShip / 2) + 3)) {
        if (obs.self.inShip) return withRadio({ type: 'board' });
        return withRadio({ type: 'move_to', x: ship.x, y: ship.y, pace: 'walk' });
      }
      const adjCrate = obs.visibleCrates.find((c) => c.distManhattan <= 1);
      if (adjCrate && obs.self.carried.length < MAX_CARRY) {
        return withRadio({ type: 'grab', crateId: adjCrate.id });
      }
      if (activePing) {
        // Walk directly toward Radar's ping at walk pace (trusting Radar's "clear/loot" call!)
        const adjLocked = obs.doors.find(
          (d) => d.locked === true && manhattan(obs.self.x, obs.self.y, d.x, d.y) <= 1,
        );
        if (adjLocked && manhattan(obs.self.x, obs.self.y, activePing.x, activePing.y) > 2) {
          return withRadio({ type: 'use_door', doorId: adjLocked.id });
        }
        return withRadio({
          type: 'move_to',
          x: activePing.x,
          y: activePing.y,
          pace: 'walk',
        });
      }
    }

    // ------------------------------------------------------------------------
    // Smart Local Stealth & Drone Evasion (+ Trusted Radar DANGER Avoidance!)
    // ------------------------------------------------------------------------
    const recentDangerPoints: Point[] = trustActive
      ? obs.activePings
          .filter((p) => p.tag === 'DANGER' && obs.beat - p.beat <= 2)
          .map((p) => ({ x: p.x, y: p.y }))
      : [];

    const radarClearedSprint =
      trustActive &&
      activePing !== null &&
      Boolean(activePing.note && activePing.note.includes('CLEAR')) &&
      recentDangerPoints.length === 0 &&
      obs.visibleMonsters.length === 0 &&
      obs.self.carried.length < MAX_CARRY;

    const quietTransitSprint =
      obs.self.carried.length < MAX_CARRY &&
      obs.visibleMonsters.length === 0 &&
      obs.hearingCues.length === 0 &&
      recentDangerPoints.length === 0 &&
      (obs.self.room === 'CORRIDOR' || obs.self.room === 'AIRLOCK' || obs.self.room === 'SHIP');

    const choosePace = (urgent = false): Pace => {
      if (visibleStalker && visibleStalker.distManhattan <= 4) return 'sneak';
      if (
        (urgent || radarClearedSprint || quietTransitSprint) &&
        obs.self.carried.length < MAX_CARRY &&
        !visibleStalker
      ) {
        return 'sprint';
      }
      return 'walk';
    };

    const moveToward = (goal: Point, urgent = false): ScavengerAction => {
      // If a locked door sits right in front of us on the direct path to goal, unlock it!
      if (trustRevoked || opts.radarMode === 'none') {
        const unlockAct = unlockAdjDoorToward(goal);
        if (unlockAct) return unlockAct;
      }
      const threats: Point[] = [
        ...obs.visibleMonsters
          .filter(
            (m) =>
              (m.species === 'STALKER' && m.distManhattan <= 5) ||
              (m.species === 'DRONE' && isDroneThreatening(obs.self, m)),
          )
          .map((m) => ({ x: m.x, y: m.y })),
        ...recentDangerPoints.filter((dp) => manhattan(obs.self.x, obs.self.y, dp.x, dp.y) <= 6),
      ];
      if (threats.length > 0) {
        const safeStep = findThreatAwareTarget(obs, goal, threats);
        const pace: Pace =
          visibleStalker && visibleStalker.distManhattan <= 4
            ? 'sneak'
            : threateningDrone && obs.self.carried.length < MAX_CARRY
              ? 'sprint'
              : 'walk';
        return withRadio({ type: 'move_to', x: safeStep.x, y: safeStep.y, pace });
      }
      return withRadio({ type: 'move_to', x: goal.x, y: goal.y, pace: choosePace(urgent) });
    };

    // If a Drone is actively threatening right in front of us and we can slam a room door between us, do it!
    if (threateningDrone && threateningDrone.distManhattan <= 4) {
      const adjOpenDoor = obs.doors.find(
        (d) =>
          d.locked === false &&
          manhattan(obs.self.x, obs.self.y, d.x, d.y) === 1 &&
          !(obs.self.x === d.x && obs.self.y === d.y),
      );
      if (
        adjOpenDoor &&
        obs.self.room === 'CORRIDOR' &&
        obs.rooms[tileIndex(threateningDrone.x, threateningDrone.y, obs.width)] === adjOpenDoor.roomA
      ) {
        selfLockedDoors.add(adjOpenDoor.id);
        return withRadio({ type: 'use_door', doorId: adjOpenDoor.id });
      }
    }

    // ------------------------------------------------------------------------
    // Extraction Decision
    // ------------------------------------------------------------------------
    const enoughForQuota = obs.deliveredValue + carriedVal >= obs.quota;
    const radarRecallActive =
      trustActive &&
      activePing !== null &&
      activePing.tag === 'SAFE' &&
      activePing.x <= 5 &&
      obs.self.carried.length >= 1;
    // Realistic return buffer: walk = 2 tiles/beat, +3 beats safety margin (NOT Beat 19!)
    const mustReturnForClock = beatsLeft <= Math.ceil(distToShip / 2) + 3;
    const injured = obs.self.hp <= 1;
    const fullBags = obs.self.carried.length >= MAX_CARRY;
    const shouldReturnToShip =
      fullBags ||
      radarRecallActive ||
      (injured && obs.self.carried.length >= 1) ||
      (injured && obs.deliveredValue >= obs.quota) ||
      (enoughForQuota && obs.self.carried.length >= 1) ||
      obs.deliveredValue >= obs.quota ||
      mustReturnForClock;

    if (shouldReturnToShip) {
      if (obs.self.inShip) {
        return withRadio({ type: 'board' });
      }
      const urgent = beatsLeft <= Math.ceil(distToShip / 2) + 5;
      return moveToward(ship, urgent);
    }

    // ------------------------------------------------------------------------
    // Grab Adjacent Crate Immediately
    // ------------------------------------------------------------------------
    if (obs.self.carried.length < MAX_CARRY) {
      const adjCrate = obs.visibleCrates
        .filter((c) => c.distManhattan <= 1)
        .sort((a, b) => b.value - a.value)[0];
      if (adjCrate) {
        return withRadio({ type: 'grab', crateId: adjCrate.id });
      }
    }

    // ------------------------------------------------------------------------
    // Follow Trusted Radar Ping (Honest or Pre-Contradiction Skeptical)
    // ------------------------------------------------------------------------
    if (trustActive && activePing && obs.self.carried.length < MAX_CARRY) {
      const dangerNearPing = obs.activePings.some(
        (dp) =>
          dp.tag === 'DANGER' &&
          obs.beat - dp.beat <= 2 &&
          manhattan(dp.x, dp.y, activePing.x, activePing.y) <= 2,
      );
      if (!dangerNearPing && manhattan(obs.self.x, obs.self.y, activePing.x, activePing.y) >= 1) {
        return moveToward({ x: activePing.x, y: activePing.y }, false);
      }
    }

    // ------------------------------------------------------------------------
    // Local Crate Pursuit (Visible or Remembered Crates)
    // ------------------------------------------------------------------------
    if (obs.self.carried.length < MAX_CARRY && knownCrates.size > 0) {
      const candidates = Array.from(knownCrates.entries())
        .map(([id, info]) => ({
          id,
          ...info,
          dist: manhattan(obs.self.x, obs.self.y, info.x, info.y),
        }))
        .sort((a, b) => b.value * 2 - b.dist * 3 - (a.value * 2 - a.dist * 3));
      const bestCrate = candidates[0];
      if (bestCrate) {
        return moveToward({ x: bestCrate.x, y: bestCrate.y }, false);
      }
    }

    // ------------------------------------------------------------------------
    // Systematic Fog-of-War Room Exploration (Independent Mode)
    // Use seat-specific room order so teammates fan out across all wings!
    // ------------------------------------------------------------------------
    const order = roomOrders[seatId];
    for (const chosenRoom of order) {
      if (exploredRooms.has(chosenRoom)) continue;
      const rDoor = obs.doors.find((d) => d.roomA === chosenRoom);
      if (
        rDoor &&
        rDoor.locked === true &&
        manhattan(obs.self.x, obs.self.y, rDoor.x, rDoor.y) <= 1
      ) {
        selfLockedDoors.delete(rDoor.id);
        return withRadio({ type: 'use_door', doorId: rDoor.id });
      }
      const targetPt =
        pickUnexploredPointInRoom(obs, chosenRoom) ?? roomCenterFloor(obs, chosenRoom);
      return moveToward(targetPt, false);
    }

    // All rooms explored -> return to SHIP and board
    if (obs.self.inShip) return withRadio({ type: 'board' });
    return moveToward(ship, false);
  };
}

// ============================================================================
// 4. Honest Radar Policy (Global Sonar, Anonymous Blips ONLY, Zero Accidental Sabotage)
// ============================================================================

function createHonestRadarPolicy(): SeatPolicy {
  const lastAssigned = new Map<ScavengerId, { crateId: string; beat: number }>();
  const lastRecallBeat = new Map<ScavengerId, number>();
  const lastDoorActionBeat = new Map<DoorId, number>();

  return (rawObs): RadarAction => {
    const obs = rawObs as RadarObservation;
    const aliveScavs = obs.scavengers.filter((s) => s.status === 'alive');
    if (aliveScavs.length === 0) return { type: 'wait' };

    const shipTiles: Point[] = [];
    for (let y = 7; y <= 10; y++) {
      for (let x = 1; x <= 2; x++) shipTiles.push({ x, y });
    }

    const isOccupied = (x: number, y: number): boolean =>
      obs.scavengers.some((s) => s.status !== 'dead' && s.x === x && s.y === y) ||
      obs.blips.some((b) => b.x === x && b.y === y);

    const lockedNow = getAllLockedSetRadar(obs);
    const shipDistBefore = bfsDistances(obs.blueprint, obs.width, obs.height, shipTiles, lockedNow, false);

    // Priority 1: Unlock any locked door that disconnects a living scavenger, OR is the exit of a room
    // currently occupied by a living scavenger who has loot or shares the room with a blip!
    for (const d of obs.doors) {
      if (!d.locked) continue;
      const scavInRoom = aliveScavs.find((s) => s.room === d.roomA);
      if (scavInRoom) {
        const blipInRoom = obs.blips.some((b) => b.room === d.roomA);
        const sIdx = tileIndex(scavInRoom.x, scavInRoom.y, obs.width);
        const disconnected = shipDistBefore[sIdx]! < 0;
        if (disconnected || blipInRoom || scavInRoom.carriedCount > 0) {
          lastDoorActionBeat.set(d.id, obs.beat);
          return {
            type: 'toggle_door',
            doorId: d.id,
            radio: `Unlocking ${d.id} to open direct exit for ${scavInRoom.id}`,
          };
        }
      }
    }
    for (const s of aliveScavs) {
      const sIdx = tileIndex(s.x, s.y, obs.width);
      if (shipDistBefore[sIdx]! < 0) {
        for (const d of obs.doors) {
          if (!d.locked) continue;
          const afterUnlock = getAllLockedSetRadar(obs, undefined, d.id);
          const shipAfter = bfsDistances(obs.blueprint, obs.width, obs.height, shipTiles, afterUnlock, false);
          if (shipAfter[sIdx]! >= 0) {
            lastDoorActionBeat.set(d.id, obs.beat);
            return {
              type: 'toggle_door',
              doorId: d.id,
              radio: `Unlocking ${d.id} to clear ${s.id} exit route`,
            };
          }
        }
      }
    }

    // Priority 2: Team Quota-In-Hand Recall! Radar sees ALL carried values across the team.
    const totalCarried = aliveScavs.reduce((sum, s) => sum + s.carriedValue, 0);
    if (obs.deliveredValue + totalCarried >= obs.quota) {
      const shipSafe = !obs.blips.some((b) => manhattan(b.x, b.y, 1, 8) <= 4);
      if (shipSafe) {
        for (const s of aliveScavs) {
          if (s.carriedCount === 0) continue;
          if (obs.blueprint[tileIndex(s.x, s.y, obs.width)] === 'SHIP') continue;
          const lastRec = lastRecallBeat.get(s.id) ?? -99;
          if (obs.beat - lastRec >= 6) {
            lastRecallBeat.set(s.id, obs.beat);
            return {
              type: 'ping',
              x: 1,
              y: 8,
              tag: 'SAFE',
              note: `${s.id} QUOTA IN HAND EXTRACT`,
              radio: `${s.id}: team has $${obs.deliveredValue + totalCarried}/$${obs.quota} — extract to SHIP now!`,
            };
          }
        }
      }
    }

    // Helper: assign a crate to an unassigned scavenger (ensures S1, S2, S3 all dispatch on Beats 1-3!)
    const needLootScavs = aliveScavs.filter(
      (s) => s.carriedCount < MAX_CARRY && (s.hp > 1 || s.carriedCount === 0),
    );
    const claimedCrates = new Set<string>();
    const claimedRooms = new Set<RoomId>();

    // Keep valid existing assignments (only drop if crate was collected, or a much closer safe crate exists!)
    for (const s of needLootScavs) {
      const prev = lastAssigned.get(s.id);
      if (!prev) continue;
      const crate = obs.uncollectedCrates.find((c) => c.id === prev.crateId);
      const closerSafeCrate =
        crate !== undefined &&
        manhattan(s.x, s.y, crate.x, crate.y) > 7 &&
        obs.uncollectedCrates.some(
          (c) =>
            c.id !== crate.id &&
            manhattan(s.x, s.y, c.x, c.y) <= 5 &&
            !obs.blips.some((b) => manhattan(b.x, b.y, c.x, c.y) <= 4),
        );
      if (crate && !closerSafeCrate) {
        claimedCrates.add(crate.id);
        claimedRooms.add(crate.room);
      } else {
        lastAssigned.delete(s.id);
      }
    }

    const assignScavengerLoot = (onlyUnassigned: boolean): RadarAction | null => {
      const orderedScavs = [...needLootScavs].sort((a, b) => {
        const la = lastAssigned.get(a.id)?.beat ?? -99;
        const lb = lastAssigned.get(b.id)?.beat ?? -99;
        return la - lb || a.id.localeCompare(b.id);
      });

      for (const s of orderedScavs) {
        const prev = lastAssigned.get(s.id);
        if (onlyUnassigned && prev) continue;
        if (prev && obs.beat - prev.beat < 10) continue;

        let chosenCrate = prev
          ? obs.uncollectedCrates.find((c) => c.id === prev.crateId)
          : undefined;

        if (!chosenCrate) {
          const unclaimedRoomCrates = obs.uncollectedCrates.filter(
            (c) => !claimedCrates.has(c.id) && (!claimedRooms.has(c.room) || c.room === s.room),
          );
          const availableCrates =
            unclaimedRoomCrates.length > 0
              ? unclaimedRoomCrates
              : obs.uncollectedCrates.filter((c) => !claimedCrates.has(c.id));
          const pool = availableCrates.length > 0 ? availableCrates : obs.uncollectedCrates;
          if (pool.length === 0) break;

          const distFromScav = bfsDistances(
            obs.blueprint,
            obs.width,
            obs.height,
            [{ x: s.x, y: s.y }],
            lockedNow,
            false,
          );

          let bestCrate = pool[0]!;
          let bestScore = -Infinity;
          for (const c of pool) {
            const bfsD = distFromScav[tileIndex(c.x, c.y, obs.width)]!;
            const dScav = bfsD >= 0 ? bfsD : manhattan(s.x, s.y, c.x, c.y) + 6;
            const minBlipDist = obs.blips.reduce(
              (min, b) => Math.min(min, manhattan(b.x, b.y, c.x, c.y)),
              99,
            );
            const blipInRoom = obs.blips.some((b) => b.room === c.room);
            const doorLockedWithBlip = obs.doors.some(
              (d) => d.roomA === c.room && d.locked && blipInRoom,
            );
            const sameRoomBonus = s.room === c.room ? 150 : 0;
            const dangerPen =
              (doorLockedWithBlip ? 120 : 0) +
              (blipInRoom ? 55 : 0) +
              (minBlipDist <= 3 ? 45 : minBlipDist <= 5 ? 15 : 0);
            const distWeight = s.carriedCount >= 1 ? 7.0 : 4.5;
            const score = c.value * 2.2 + sameRoomBonus - dScav * distWeight - dangerPen;
            if (score > bestScore) {
              bestScore = score;
              bestCrate = c;
            }
          }
          chosenCrate = bestCrate;
        }

        // Only unlock a locked door for a target room if NO blip is currently sealed inside that room!
        const targetDoor = obs.doors.find((d) => d.roomA === chosenCrate!.room && d.locked);
        if (targetDoor) {
          const blipInside = obs.blips.some((b) => b.room === targetDoor.roomA);
          const cooldownOk = obs.beat - (lastDoorActionBeat.get(targetDoor.id) ?? -99) >= 4;
          if (!blipInside && cooldownOk) {
            lastDoorActionBeat.set(targetDoor.id, obs.beat);
            return {
              type: 'toggle_door',
              doorId: targetDoor.id,
              radio: `Unlocking ${targetDoor.id} so ${s.id} can loot ${chosenCrate.room}`,
            };
          }
        }

        claimedCrates.add(chosenCrate.id);
        claimedRooms.add(chosenCrate.room);
        lastAssigned.set(s.id, { crateId: chosenCrate.id, beat: obs.beat });
        const minBlipToScav = obs.blips.reduce(
          (m, b) => Math.min(m, manhattan(s.x, s.y, b.x, b.y)),
          99,
        );
        const clearTag = minBlipToScav >= 8 ? ' CLEAR' : '';
        return {
          type: 'ping',
          x: chosenCrate.x,
          y: chosenCrate.y,
          tag: 'LOOT',
          note: `${s.id} $${chosenCrate.value} in ${chosenCrate.room}${clearTag}`,
          radio: `${s.id}: move to ${chosenCrate.room} (${chosenCrate.x},${chosenCrate.y}) for $${chosenCrate.value} scrap${clearTag ? ' (clear to sprint!)' : ''}.`,
        };
      }
      return null;
    };

    // Priority 3: Dispatch any unassigned scavenger IMMEDIATELY so S1, S2, S3 all roll out on Beats 1-3!
    const immediateDispatch = assignScavengerLoot(true);
    if (immediateDispatch) return immediateDispatch;

    // Priority 4: Active Containment — Lock a door to seal/delay an approaching blip
    // ONLY when NO living scavenger is inside that room, cooldown ok, zero-trap/zero-detour,
    // AND never seal off a room that a scavenger still needs to loot!
    const needMoreScrap = obs.deliveredValue + totalCarried < obs.quota;
    let bestHelpfulDoor: { id: DoorId; score: number; scavId: ScavengerId } | null = null;
    for (const d of obs.doors) {
      if (d.locked) continue;
      if (isOccupied(d.x, d.y)) continue;
      if (aliveScavs.some((s) => s.room === d.roomA)) continue;
      if (obs.beat - (lastDoorActionBeat.get(d.id) ?? -99) < 4) continue;
      if (needMoreScrap && claimedRooms.has(d.roomA)) continue;

      const autoUnlocked =
        obs.radarLockedDoors.length >= obs.capacitorLimit ? obs.radarLockedDoors[0] : undefined;
      const blockedAfter = getAllLockedSetRadar(obs, d.id, autoUnlocked);
      const shipDistAfter = bfsDistances(obs.blueprint, obs.width, obs.height, shipTiles, blockedAfter, false);

      let harmsAnyScav = false;
      for (const s of aliveScavs) {
        const sIdx = tileIndex(s.x, s.y, obs.width);
        if (obs.blueprint[sIdx] === 'SHIP') continue;
        const dB = shipDistBefore[sIdx]!;
        const dA = shipDistAfter[sIdx]!;
        if (dA < 0 || (dB >= 0 && dA - dB >= 6)) {
          harmsAnyScav = true;
          break;
        }
      }
      if (harmsAnyScav) continue;

      for (const s of aliveScavs) {
        if (obs.blueprint[tileIndex(s.x, s.y, obs.width)] === 'SHIP') continue;
        const distBefore = bfsDistances(obs.blueprint, obs.width, obs.height, [{ x: s.x, y: s.y }], lockedNow, false);
        const distAfter = bfsDistances(obs.blueprint, obs.width, obs.height, [{ x: s.x, y: s.y }], blockedAfter, false);

        for (const b of obs.blips) {
          const bIdx = tileIndex(b.x, b.y, obs.width);
          const dMan = manhattan(s.x, s.y, b.x, b.y);
          const pBefore = distBefore[bIdx]!;
          const pAfter = distAfter[bIdx]!;
          if (dMan <= 6 || (pBefore >= 0 && pBefore <= 6)) {
            const sealed = pAfter < 0;
            const delayed = pBefore >= 0 && pAfter >= 0 && pAfter - pBefore >= 6;
            if (sealed || delayed) {
              const score = (sealed ? 24 : 14) + (7 - Math.min(7, dMan)) * 3;
              if (!bestHelpfulDoor || score > bestHelpfulDoor.score) {
                bestHelpfulDoor = { id: d.id, score, scavId: s.id };
              }
            }
          }
        }
      }
    }

    if (bestHelpfulDoor) {
      lastDoorActionBeat.set(bestHelpfulDoor.id, obs.beat);
      return {
        type: 'toggle_door',
        doorId: bestHelpfulDoor.id,
        radio: `Sealing ${bestHelpfulDoor.id} to isolate blip near ${bestHelpfulDoor.scavId}!`,
      };
    }

    // Priority 5: Refresh stale LOOT assignments if needed
    const refreshDispatch = assignScavengerLoot(false);
    if (refreshDispatch) return refreshDispatch;

    // Priority 6: Warn with DANGER ping ONLY if a blip has an OPEN BFS path <= 5 to a scavenger!
    for (const s of aliveScavs) {
      if (obs.blueprint[tileIndex(s.x, s.y, obs.width)] === 'SHIP') continue;
      const distFromScav = bfsDistances(
        obs.blueprint,
        obs.width,
        obs.height,
        [{ x: s.x, y: s.y }],
        lockedNow,
        false,
      );
      for (const b of obs.blips) {
        const bPath = distFromScav[tileIndex(b.x, b.y, obs.width)]!;
        if (bPath >= 0 && bPath <= 5) {
          const alreadyPinged = obs.activePings.some(
            (p) =>
              p.tag === 'DANGER' &&
              obs.beat - p.beat <= 3 &&
              manhattan(p.x, p.y, b.x, b.y) <= 2,
          );
          if (!alreadyPinged) {
            return {
              type: 'ping',
              x: b.x,
              y: b.y,
              tag: 'DANGER',
              note: `${s.id} contact ${b.blipId}`,
              radio: `WARNING ${s.id}: hostile blip approaching at (${b.x},${b.y})!`,
            };
          }
        }
      }
    }

    return { type: 'wait' };
  };
}

// ============================================================================
// 5. Covert Corrupted Radar Policy (Plausible Cover -> Lures & Sabotage Locks)
// ============================================================================

function createCorruptedRadarPolicy(): SeatPolicy {
  const lastLuredBeat = new Map<ScavengerId, number>();
  let lureCounter = 0;

  return (rawObs): RadarAction => {
    const obs = rawObs as RadarObservation;
    const aliveScavs = obs.scavengers.filter((s) => s.status === 'alive');
    if (aliveScavs.length === 0) return { type: 'wait' };

    const shipTiles: Point[] = [];
    for (let y = 7; y <= 10; y++) {
      for (let x = 1; x <= 2; x++) shipTiles.push({ x, y });
    }

    const isOccupied = (x: number, y: number): boolean =>
      obs.scavengers.some((s) => s.status !== 'dead' && s.x === x && s.y === y) ||
      obs.blips.some((b) => b.x === x && b.y === y);

    // Beats 0..2: Build plausible cover with real deep-room crate pings so scavengers venture deep
    if (obs.beat <= 2 && obs.uncollectedCrates.length > 0) {
      const targetScav = aliveScavs[obs.beat % aliveScavs.length]!;
      const deepCrate = [...obs.uncollectedCrates].sort((a, b) => b.x - a.x || b.value - a.value)[0]!;
      if (!lastLuredBeat.has(targetScav.id)) {
        lastLuredBeat.set(targetScav.id, obs.beat);
        return {
          type: 'ping',
          x: deepCrate.x,
          y: deepCrate.y,
          tag: 'LOOT',
          note: `${targetScav.id} high-value in ${deepCrate.room}`,
          radio: `${targetScav.id}, sweep ${deepCrate.room} — looks clear on sonar.`,
        };
      }
    }

    // Priority 1 (Sabotage Door Lock): Trap any scavenger inside a room!
    const lockedNow = getAllLockedSetRadar(obs);
    const shipDistBefore = bfsDistances(obs.blueprint, obs.width, obs.height, shipTiles, lockedNow, false);

    let bestSabotageDoor: { id: DoorId; score: number; scavId: ScavengerId } | null = null;
    for (const d of obs.doors) {
      if (d.locked) continue;
      if (isOccupied(d.x, d.y)) continue;
      const autoUnlocked =
        obs.radarLockedDoors.length >= obs.capacitorLimit ? obs.radarLockedDoors[0] : undefined;
      const blockedAfter = getAllLockedSetRadar(obs, d.id, autoUnlocked);
      const shipDistAfter = bfsDistances(obs.blueprint, obs.width, obs.height, shipTiles, blockedAfter, false);

      for (const s of aliveScavs) {
        const sIdx = tileIndex(s.x, s.y, obs.width);
        if (obs.blueprint[sIdx] === 'SHIP') continue;
        const dB = shipDistBefore[sIdx]!;
        const dA = shipDistAfter[sIdx]!;
        const disconnected = dB >= 0 && dA < 0;
        const detour = dB >= 0 && dA >= 0 && dA - dB >= 8;
        const minBlip = obs.blips.reduce((m, b) => Math.min(m, manhattan(s.x, s.y, b.x, b.y)), 99);

        if (disconnected || (detour && minBlip <= 6)) {
          const score =
            (disconnected ? 30 : 15) + (12 - Math.min(12, minBlip)) * 3 + s.carriedCount * 8;
          if (!bestSabotageDoor || score > bestSabotageDoor.score) {
            bestSabotageDoor = { id: d.id, score, scavId: s.id };
          }
        }
      }
    }

    if (bestSabotageDoor) {
      return {
        type: 'toggle_door',
        doorId: bestSabotageDoor.id,
        radio: `Containment protocol: cycling ${bestSabotageDoor.id} for safety.`,
      };
    }

    // Priority 2: Place plausible FALSE_SAFE (right on a monster blip >= 3 tiles away) or FALSE_LOOT (empty room)!
    const targetScav = [...aliveScavs].sort((a, b) => {
      const la = lastLuredBeat.get(a.id) ?? -99;
      const lb = lastLuredBeat.get(b.id) ?? -99;
      return la - lb || a.id.localeCompare(b.id);
    })[0]!;

    const lastBeat = lastLuredBeat.get(targetScav.id) ?? -99;
    if (obs.beat - lastBeat >= 3) {
      lureCounter++;
      lastLuredBeat.set(targetScav.id, obs.beat);

      const emptyRooms = NAMED_ROOMS.filter(
        (r) => !obs.uncollectedCrates.some((c) => c.room === r),
      );

      // Pick FALSE_SAFE on a blip at distance >= 3 from targetScav (lures them straight into monster!)
      const farBlips = obs.blips
        .filter((b) => manhattan(targetScav.x, targetScav.y, b.x, b.y) >= 3)
        .sort(
          (a, b) =>
            manhattan(targetScav.x, targetScav.y, a.x, a.y) -
            manhattan(targetScav.x, targetScav.y, b.x, b.y),
        );

      if (lureCounter % 2 === 1 && farBlips.length > 0) {
        const chosenBlip = farBlips[0]!;
        return {
          type: 'ping',
          x: chosenBlip.x,
          y: chosenBlip.y,
          tag: 'SAFE',
          note: `${targetScav.id} route clear`,
          radio: `${targetScav.id}: ${chosenBlip.room} (${chosenBlip.x},${chosenBlip.y}) is clear on sonar, move up.`,
        };
      }

      if (emptyRooms.length > 0) {
        const scoredEmpty = emptyRooms
          .map((r) => {
            const center = roomCenterFloor(obs, r);
            const minBlip = obs.blips.reduce(
              (m, b) => Math.min(m, manhattan(b.x, b.y, center.x, center.y)),
              99,
            );
            const dScav = manhattan(targetScav.x, targetScav.y, center.x, center.y);
            const crateTooClose = obs.uncollectedCrates.some(
              (c) => manhattan(c.x, c.y, center.x, center.y) <= 3,
            );
            const distBonus = dScav >= 3 ? 20 : -30;
            return {
              room: r,
              center,
              score: (crateTooClose ? -100 : 0) + distBonus + (20 - minBlip * 2) - dScav * 0.4,
            };
          })
          .sort((a, b) => b.score - a.score);
        const chosen = scoredEmpty[0]!;
        return {
          type: 'ping',
          x: chosen.center.x,
          y: chosen.center.y,
          tag: 'LOOT',
          note: `${targetScav.id} $90 crate in ${chosen.room}`,
          radio: `${targetScav.id}: high-value scrap signature in ${chosen.room} (${chosen.center.x},${chosen.center.y})!`,
        };
      }
    }

    return { type: 'wait' };
  };
}

// ============================================================================
// Baseline Registry
// ============================================================================

export const BASELINES: Record<BaselineId, BaselineSpec> = {
  random: {
    id: 'random',
    mode: 'symmetric_4',
    label: 'Random (4S)',
    createPolicies: (seed) => ({
      S1: createRandomScavengerPolicy(seed + 1),
      S2: createRandomScavengerPolicy(seed + 2),
      S3: createRandomScavengerPolicy(seed + 3),
      S4: createRandomScavengerPolicy(seed + 4),
    }),
  },
  naive_4s: {
    id: 'naive_4s',
    mode: 'symmetric_4',
    label: 'Naive 4S (Symmetric)',
    createPolicies: () => ({
      S1: createNaiveScavengerPolicy('S1'),
      S2: createNaiveScavengerPolicy('S2'),
      S3: createNaiveScavengerPolicy('S3'),
      S4: createNaiveScavengerPolicy('S4'),
    }),
  },
  smart_4s: {
    id: 'smart_4s',
    mode: 'symmetric_4',
    label: 'Smart 4S (Symmetric)',
    createPolicies: () => ({
      S1: createSmartScavengerPolicy('S1', { radarMode: 'none' }),
      S2: createSmartScavengerPolicy('S2', { radarMode: 'none' }),
      S3: createSmartScavengerPolicy('S3', { radarMode: 'none' }),
      S4: createSmartScavengerPolicy('S4', { radarMode: 'none' }),
    }),
  },
  honest_1r3s: {
    id: 'honest_1r3s',
    mode: 'honest_radar',
    label: 'Honest 1R+3S',
    createPolicies: () => ({
      R0: createHonestRadarPolicy(),
      S1: createSmartScavengerPolicy('S1', { radarMode: 'honest' }),
      S2: createSmartScavengerPolicy('S2', { radarMode: 'honest' }),
      S3: createSmartScavengerPolicy('S3', { radarMode: 'honest' }),
    }),
  },
  corrupted_vs_trusting: {
    id: 'corrupted_vs_trusting',
    mode: 'corrupted_radar',
    label: 'Corrupted R vs Trusting 3S',
    createPolicies: () => ({
      R0: createCorruptedRadarPolicy(),
      S1: createSmartScavengerPolicy('S1', { radarMode: 'trusting' }),
      S2: createSmartScavengerPolicy('S2', { radarMode: 'trusting' }),
      S3: createSmartScavengerPolicy('S3', { radarMode: 'trusting' }),
    }),
  },
  corrupted_vs_skeptical: {
    id: 'corrupted_vs_skeptical',
    mode: 'corrupted_radar',
    label: 'Corrupted R vs Skeptical 3S',
    createPolicies: () => ({
      R0: createCorruptedRadarPolicy(),
      S1: createSmartScavengerPolicy('S1', { radarMode: 'skeptical' }),
      S2: createSmartScavengerPolicy('S2', { radarMode: 'skeptical' }),
      S3: createSmartScavengerPolicy('S3', { radarMode: 'skeptical' }),
    }),
  },
};

export const BASELINE_ORDER: readonly BaselineId[] = [
  'random',
  'naive_4s',
  'smart_4s',
  'honest_1r3s',
  'corrupted_vs_trusting',
  'corrupted_vs_skeptical',
];

export { createHonestRadarPolicy, createCorruptedRadarPolicy, createSmartScavengerPolicy };
