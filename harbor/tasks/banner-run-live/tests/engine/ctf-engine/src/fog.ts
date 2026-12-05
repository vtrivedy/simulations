import { canStep, homePosition } from './map-gen.ts';
import {
  BOLA_SLOW_SPEED,
  DEPTH,
  DIRS_SIDE_0,
  DIRS_SIDE_1,
  DIR_VECTORS,
  KITS,
  PURE_KIT_SPEC,
  SMOKE_RADIUS,
  SMOKE_RANGE,
  WIDTH,
  isInside,
  isOnOwnHalf,
  manhattan,
  tileIndex,
  type Dir,
  type InFlightThrow,
  type MatchState,
  type ObservedBeacon,
  type ObservedFlag,
  type ObservedPlayer,
  type ObservedSmoke,
  type PlayerState,
  type SeatCommand,
  type SeatObservation,
  type TeamId,
  type TeamObservation,
  type Tile,
} from './types.ts';

export function effectiveSpeed(p: PlayerState, pureRules = false): number {
  const kit = pureRules ? PURE_KIT_SPEC : KITS[p.kit];
  const base = (p.carrying !== null ? kit.carrySpeed : kit.speed) + (p.overdriveTicks > 0 ? 1 : 0);
  return p.slowedTicks > 0 ? Math.min(base, BOLA_SLOW_SPEED) : base;
}

export function visionRange(p: PlayerState, pureRules = false): number {
  const kit = pureRules ? PURE_KIT_SPEC : KITS[p.kit];
  return kit.vision + (p.y >= 1 ? 2 : 0);
}

/**
 * Deterministic parabolic flight point used for both throw trajectory clearance and in-flight updates.
 */
export function flightPoint(f: InFlightThrow, tick: number): { x: number; y: number; z: number } {
  const span = Math.max(1, f.landTick - f.releaseTick);
  const u = Math.max(0, Math.min(1, (tick - f.releaseTick) / span));
  return {
    x: f.fromX + (f.toX - f.fromX) * u,
    z: f.fromZ + (f.toZ - f.fromZ) * u,
    y: f.fromY + 1.2 + (f.toY - f.fromY - 1.2) * u + 4 * u * (1 - u),
  };
}

/**
 * Exact 180-degree symmetric rounding step from start coordinate along delta.
 */
export function symRoundStep(start: number, delta: number, num: number, den: number): number {
  return start + Math.sign(delta) * Math.round((Math.abs(delta) * num) / den);
}

/**
 * Checks if a cell is covered by any active 3x3 smoke cloud.
 */
export function buildSmokeMask(state: MatchState): Uint8Array {
  const mask = new Uint8Array(WIDTH * DEPTH);
  for (const sm of state.smokes) {
    if (sm.expiresTick <= state.tick) continue;
    for (let dz = -SMOKE_RADIUS; dz <= SMOKE_RADIUS; dz++) {
      for (let dx = -SMOKE_RADIUS; dx <= SMOKE_RADIUS; dx++) {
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

/**
 * Raycast occlusion check (100% 180-degree symmetric).
 * Blocks LOS if any intermediate cell has height > eyeY + 1 OR is inside smoke,
 * or if the target cell itself is inside smoke at Manhattan distance > 1.
 */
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

  // Smoke conceals target cells beyond immediate adjacency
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

/**
 * Checks whether player `p` has direct eye sight (cone + Manhattan<=2 proximity) to `(tx, tz)`.
 */
export function playerDirectSight(
  tiles: readonly Tile[],
  smokeMask: Uint8Array,
  p: PlayerState,
  tx: number,
  tz: number,
  pureRules = false
): boolean {
  if (p.wait > 0) return false;
  const dx = tx - p.x;
  const dz = tz - p.z;
  const mDist = Math.abs(dx) + Math.abs(dz);
  if (mDist === 0) return true;

  const maxRange = visionRange(p, pureRules);
  const distSq = dx * dx + dz * dz;
  if (mDist > 2) {
    if (distSq > maxRange * maxRange) return false;
    const [fx, fz] = DIR_VECTORS[p.facing];
    const dist = Math.sqrt(distSq);
    if ((dx * fx + dz * fz) / dist < 0.25) return false;
  }

  return hasLineOfSight(tiles, smokeMask, p.x, p.z, p.y, tx, tz, true);
}

/**
 * Computes full visible tile index Set for a seat (own sight + active team beacons).
 */
export function computeSeatVisibility(state: MatchState, seatId: number): Set<number> {
  const p = state.players[seatId]!;
  const visible = new Set<number>();
  const smokeMask = buildSmokeMask(state);

  if (p.wait === 0) {
    const range = visionRange(p, state.config.pureRules);
    const minX = Math.max(0, p.x - range);
    const maxX = Math.min(WIDTH - 1, p.x + range);
    const minZ = Math.max(0, p.z - range);
    const maxZ = Math.min(DEPTH - 1, p.z + range);
    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++) {
        if (playerDirectSight(state.tiles, smokeMask, p, x, z, state.config.pureRules)) {
          visible.add(tileIndex(x, z));
        }
      }
    }
  }

  // Active own-team beacons reveal radius 5 (blocked by smoke AND terrain LOS height > b.y + 1)
  for (const b of state.beacons) {
    if (b.team !== p.team || b.hp <= 0) continue;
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
        if (hasLineOfSight(state.tiles, smokeMask, b.x, b.z, b.y, x, z, true)) {
          visible.add(tileIndex(x, z));
        }
      }
    }
  }

  return visible;
}

/**
 * Checks whether a thrown banner arc clears intermediate terrain using only visible tiles.
 */
export function isClearThrow(
  tiles: readonly Tile[],
  visible: Set<number>,
  p: PlayerState,
  dest: Tile
): boolean {
  const f: InFlightThrow = {
    thrower: p.id,
    fromX: p.x,
    fromY: p.y,
    fromZ: p.z,
    toX: dest.x,
    toY: dest.height,
    toZ: dest.z,
    releaseTick: 0,
    landTick: 20,
  };
  for (let tick = 1; tick < 20; tick++) {
    const q = flightPoint(f, tick);
    const x = symRoundStep(p.x, dest.x - p.x, Math.round(Math.abs(q.x - p.x) * 1000), Math.max(1, Math.abs(dest.x - p.x) * 1000));
    const z = symRoundStep(p.z, dest.z - p.z, Math.round(Math.abs(q.z - p.z) * 1000), Math.max(1, Math.abs(dest.z - p.z) * 1000));
    if ((x === p.x && z === p.z) || (x === dest.x && z === dest.z)) continue;
    if (!isInside(x, z)) return false;
    const k = tileIndex(x, z);
    if (!visible.has(k)) return false;
    const t = tiles[k]!;
    if (t.kind !== 'void' && t.height >= q.y) return false;
  }
  return true;
}

export interface SeatViewInternal {
  observation: SeatObservation;
  visible: Set<number>;
  paths: Map<number, Dir[]>;
}

const viewCache = new WeakMap<MatchState, { tick: number; seats: Array<SeatViewInternal | undefined> }>();

function safeParseMemory(raw: string): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function buildSeatView(state: MatchState, seatId: number): SeatViewInternal {
  const p = state.players[seatId]!;
  const pure = state.config.pureRules;
  const kit = pure ? PURE_KIT_SPEC : KITS[p.kit];
  const dirs = p.side === 0 ? DIRS_SIDE_0 : DIRS_SIDE_1;
  const visible = computeSeatVisibility(state, seatId);
  const paths = new Map<number, Dir[]>();

  // Collect visible tiles in canonical symmetric iteration order
  const tiles: Tile[] = [];
  if (p.side === 0) {
    for (let z = 0; z < DEPTH; z++) {
      for (let x = 0; x < WIDTH; x++) {
        const k = tileIndex(x, z);
        if (visible.has(k)) tiles.push({ ...state.tiles[k]! });
      }
    }
  } else {
    for (let z = DEPTH - 1; z >= 0; z--) {
      for (let x = WIDTH - 1; x >= 0; x--) {
        const k = tileIndex(x, z);
        if (visible.has(k)) tiles.push({ ...state.tiles[k]! });
      }
    }
  }

  const options: SeatCommand[] = [{ op: 'wait' }];

  const effSpeed = effectiveSpeed(p, pure);
  const vRange = visionRange(p, pure);

  if (p.wait === 0) {
    if (!pure) {
      for (const dir of dirs) {
        if (dir !== p.facing) options.push({ op: 'look', dir });
      }
    }

    // BFS reachable waypoints within visible tiles up to effectiveSpeed
    const startIdx = tileIndex(p.x, p.z);
    const frontier: number[] = [startIdx];
    paths.set(startIdx, []);
    for (let head = 0; head < frontier.length; head++) {
      const k = frontier[head]!;
      const curTile = state.tiles[k]!;
      const curPath = paths.get(k)!;
      if (curPath.length >= effSpeed) continue;
      for (const dir of dirs) {
        const [dx, dz] = DIR_VECTORS[dir];
        const nx = curTile.x + dx;
        const nz = curTile.z + dz;
        if (!isInside(nx, nz)) continue;
        const nIdx = tileIndex(nx, nz);
        if (paths.has(nIdx) || !visible.has(nIdx)) continue;
        const nextTile = state.tiles[nIdx]!;
        if (!canStep(curTile, nextTile)) continue;
        const nextPath = [...curPath, dir];
        paths.set(nIdx, nextPath);
        frontier.push(nIdx);
        options.push({ op: 'go', x: nx, z: nz });
      }
    }

    // Adjacent engineering & utility actions
    for (const dir of dirs) {
      const [dx, dz] = DIR_VECTORS[dir];
      const ax = p.x + dx;
      const az = p.z + dz;
      if (!isInside(ax, az)) continue;
      const aIdx = tileIndex(ax, az);
      if (!visible.has(aIdx)) continue;
      const t = state.tiles[aIdx]!;

      const hasActivePlayer = state.players.some((a) => a.wait === 0 && a.x === ax && a.z === az);
      const hasLooseFlag = state.flags.some((f) => f.carrier === null && f.flight === null && f.x === ax && f.z === az);
      const enemyBeacon = pure
        ? undefined
        : state.beacons.find((b) => b.x === ax && b.z === az && b.team !== p.team && b.hp > 0);
      const anyBeacon = pure
        ? false
        : state.beacons.some((b) => b.x === ax && b.z === az && b.hp > 0);

      if (p.planks > 0 && t.kind === 'void' && !t.fixedSurface && !hasActivePlayer && !hasLooseFlag) {
        options.push({ op: 'place', x: ax, z: az });
      }
      if (kit.canDemo && ((p.demos > 0 && t.kind === 'plank' && !t.fixedSurface) || Boolean(enemyBeacon))) {
        options.push({ op: 'demo', x: ax, z: az });
      }
      if (!pure && (t.kind === 'dirt' || Boolean(enemyBeacon))) {
        options.push({ op: 'dig', x: ax, z: az });
      }
      if (!pure && p.beacons > 0 && t.kind !== 'void' && t.kind !== 'home' && !anyBeacon) {
        options.push({ op: 'beacon', x: ax, z: az });
      }
    }

    // Smoke throw (up to Manhattan range 5 onto any visible tile; disabled in pureRules)
    if (!pure && p.smokes > 0) {
      for (const tile of tiles) {
        if (manhattan(p.x, p.z, tile.x, tile.z) <= SMOKE_RANGE) {
          options.push({ op: 'smoke', x: tile.x, z: tile.z });
        }
      }
    }

    // Flag throw
    if (p.carrying !== null) {
      for (const tile of tiles) {
        const d = manhattan(p.x, p.z, tile.x, tile.z);
        if (d >= 2 && d <= kit.throwRange && tile.kind !== 'void' && isClearThrow(state.tiles, visible, p, tile)) {
          options.push({ op: 'throw', x: tile.x, z: tile.z });
        }
      }
    }
  }

  // Visible players (strict zero-leak: never expose enemy inventories or cooldowns)
  const players: ObservedPlayer[] = [];
  // Iterate in symmetric seat order so Side 1 sees exact mirror ordering of Side 0
  const teamSize = state.config.teamSize;
  const totalSeats = teamSize * 2;
  const seatOrder: number[] = [];
  if (p.side === 0) {
    for (let id = 0; id < totalSeats; id++) seatOrder.push(id);
  } else {
    for (let id = teamSize; id < totalSeats; id++) seatOrder.push(id);
    for (let id = 0; id < teamSize; id++) seatOrder.push(id);
  }

  for (const id of seatOrder) {
    const a = state.players[id]!;
    if (a.wait > 0) continue;
    if (visible.has(tileIndex(a.x, a.z))) {
      players.push({
        id: a.id,
        team: a.team,
        kit: a.kit,
        x: a.x,
        z: a.z,
        y: a.y,
        facing: a.facing,
        carrying: a.carrying,
        slowed: a.slowedTicks > 0,
        hp: a.hp,
        maxHp: a.maxHp,
        overdrive: a.overdriveTicks > 0,
      });
    }
  }

  if (p.wait === 0) {
    const smokeMask = state.smokes.length > 0 ? buildSmokeMask(state) : null;
    for (const a of players) {
      if (a.id === p.id) continue;
      if (a.team === p.team && p.carrying !== null && manhattan(p.x, p.z, a.x, a.z) <= 1 && a.carrying === null) {
        options.push({ op: 'pass', target: a.id });
      }
      if (a.team !== p.team && isOnOwnHalf(p.side, a.x)) {
        if (p.tagCooldown === 0 && (pure || p.kit === 'interceptor' || a.carrying !== null)) {
          options.push({ op: 'tag', target: a.id });
        }
        if (
          !pure &&
          kit.hasBola &&
          p.bolaCooldown === 0 &&
          (!smokeMask || smokeMask[tileIndex(a.x, a.z)] === 0)
        ) {
          const dx = a.x - p.x;
          const dz = a.z - p.z;
          if (dx * dx + dz * dz <= kit.bolaRange * kit.bolaRange) {
            options.push({ op: 'bola', target: a.id });
          }
        }
      }
    }
  }

  // Visible flags
  const flagOrder: readonly TeamId[] = p.side === 0 ? [0, 1] : [1, 0];
  const flags: ObservedFlag[] = [];
  for (const ft of flagOrder) {
    const f = state.flags[ft];
    if (visible.has(tileIndex(f.x, f.z))) {
      flags.push({
        team: f.team,
        x: f.x,
        z: f.z,
        home: [f.home[0], f.home[1]],
        carrier: f.carrier,
        airborne: f.flight !== null,
        flightY: f.flightY,
      });
    }
  }

  // Visible beacons (own beacons + visible enemy beacons)
  const beacons: ObservedBeacon[] = [];
  for (const b of state.beacons) {
    if (b.hp <= 0) continue;
    if (b.team === p.team || visible.has(tileIndex(b.x, b.z))) {
      beacons.push({
        id: b.id,
        team: b.team,
        x: b.x,
        z: b.z,
        y: b.y,
        hp: b.hp,
        radius: b.radius,
      });
    }
  }

  // Visible smokes (center or any of its 3x3 cells visible)
  const smokes: ObservedSmoke[] = [];
  for (const sm of state.smokes) {
    if (sm.expiresTick <= state.tick) continue;
    let seen = false;
    for (let dz = -SMOKE_RADIUS; dz <= SMOKE_RADIUS && !seen; dz++) {
      for (let dx = -SMOKE_RADIUS; dx <= SMOKE_RADIUS && !seen; dx++) {
        const sx = sm.x + dx;
        const sz = sm.z + dz;
        if (isInside(sx, sz) && visible.has(tileIndex(sx, sz))) {
          seen = true;
        }
      }
    }
    if (seen) {
      smokes.push({
        id: sm.id,
        team: sm.team,
        x: sm.x,
        z: sm.z,
        radius: sm.radius,
        expiresTick: sm.expiresTick,
      });
    }
  }

  const observation: SeatObservation = {
    tick: state.tick,
    beat: state.turn,
    period: state.period,
    halfTicks: state.config.halfTicks,
    limit: state.config.limit,
    timeLeft: (state.config.limit - state.tick) / 20,
    halfTimeLeft: (state.period * state.config.halfTicks - state.tick) / 20,
    id: p.id,
    team: p.team,
    side: p.side,
    score: [state.score[0], state.score[1]],
    home: homePosition(p.side, state.config.family),
    enemyHome: homePosition((1 - p.side) as TeamId, state.config.family),
    self: {
      ...p,
      reenter: state.reenter[(1 - p.team) as TeamId].includes(p.id),
      effectiveSpeed: effSpeed,
      visionRange: vRange,
      kitSpec: { ...kit },
    },
    tiles,
    players,
    flags,
    beacons,
    smokes,
    powerups: state.powerups.filter((pw) => pw.active).map((pw) => ({ ...pw })),
    inbox: state.inboxes[p.team].map((m) => ({ ...m })),
    memory: safeParseMemory(state.memories[p.team]),
    options,
  };

  return { observation, visible, paths };
}

export function getCachedSeatView(state: MatchState, seatId: number): SeatViewInternal {
  let entry = viewCache.get(state);
  if (!entry || entry.tick !== state.tick) {
    entry = { tick: state.tick, seats: new Array(state.config.teamSize * 2) };
    viewCache.set(state, entry);
  }
  let sv = entry.seats[seatId];
  if (!sv) {
    sv = buildSeatView(state, seatId);
    entry.seats[seatId] = sv;
  }
  return sv;
}

export function invalidateViewCache(state: MatchState): void {
  viewCache.delete(state);
}

/**
 * Returns a strict zero-leak observation clone for a single seat.
 */
export function observeSeat(state: MatchState, seatId: number): SeatObservation {
  const view = getCachedSeatView(state, seatId);
  return structuredClone(view.observation);
}

/**
 * Returns a strict zero-leak team observation aggregated strictly from the 6 seats of `team`.
 */
export function observeTeam(state: MatchState, team: TeamId): TeamObservation {
  const teamSize = state.config.teamSize;
  const startSeat = team * teamSize;
  const seats: SeatObservation[] = [];
  const tileMap = new Map<number, Tile>();
  const playerMap = new Map<number, ObservedPlayer>();
  const flagMap = new Map<TeamId, ObservedFlag>();
  const beaconMap = new Map<string, ObservedBeacon>();
  const smokeMap = new Map<string, ObservedSmoke>();

  for (let i = 0; i < teamSize; i++) {
    const obs = observeSeat(state, startSeat + i);
    seats.push(obs);
    for (const t of obs.tiles) tileMap.set(tileIndex(t.x, t.z), t);
    for (const pl of obs.players) playerMap.set(pl.id, pl);
    for (const fl of obs.flags) flagMap.set(fl.team, fl);
    for (const bc of obs.beacons) beaconMap.set(bc.id, bc);
    for (const sm of obs.smokes) smokeMap.set(sm.id, sm);
  }

  const first = seats[0]!;
  return {
    tick: first.tick,
    beat: first.beat,
    period: first.period,
    halfTicks: first.halfTicks,
    limit: first.limit,
    timeLeft: first.timeLeft,
    halfTimeLeft: first.halfTimeLeft,
    team,
    side: first.side,
    score: [first.score[0], first.score[1]],
    home: [first.home[0], first.home[1]],
    enemyHome: [first.enemyHome[0], first.enemyHome[1]],
    seats,
    visibleTiles: Array.from(tileMap.values()),
    visiblePlayers: Array.from(playerMap.values()),
    visibleFlags: Array.from(flagMap.values()),
    visibleBeacons: Array.from(beaconMap.values()),
    visibleSmokes: Array.from(smokeMap.values()),
    visiblePowerups: state.powerups.filter((pw) => pw.active).map((pw) => ({ ...pw })),
    inbox: state.inboxes[team].map((m) => ({ ...m })),
    memory: safeParseMemory(state.memories[team]),
  };
}

/**
 * Fail-closed zero-leak audit for a single seat observation.
 * Throws immediately if ANY hidden enemy info, unseen tile/flag/beacon, opponent radio, or opponent memory is leaked.
 */
export function assertZeroLeakObservation(
  state: MatchState,
  seatId: number,
  obs: SeatObservation
): void {
  const player = state.players[seatId];
  if (!player) throw new Error(`Zero-leak violation: invalid seatId ${seatId}`);
  if (obs.id !== seatId) {
    throw new Error(`Zero-leak violation: obs.id (${obs.id}) !== seatId (${seatId})`);
  }
  if (obs.team !== player.team) {
    throw new Error(`Zero-leak violation: obs.team (${obs.team}) !== player.team (${player.team})`);
  }

  const visible = computeSeatVisibility(state, seatId);

  // 1. Tiles must all be strictly visible
  for (const t of obs.tiles) {
    if (!visible.has(tileIndex(t.x, t.z))) {
      throw new Error(`Zero-leak violation: unseen tile (${t.x},${t.z}) leaked to seat ${seatId}`);
    }
  }

  // 2. Players must all be visible, active, and leak no private fields
  const visibleEnemyIds = new Set<number>();
  for (const pl of obs.players) {
    const truth = state.players[pl.id];
    if (!truth) throw new Error(`Zero-leak violation: unknown player id ${pl.id}`);
    if (truth.wait > 0) {
      throw new Error(`Zero-leak violation: respawning player ${pl.id} leaked to seat ${seatId}`);
    }
    if (!visible.has(tileIndex(truth.x, truth.z))) {
      throw new Error(
        `Zero-leak violation: unseen player ${pl.id} at (${truth.x},${truth.z}) leaked to seat ${seatId}`
      );
    }
    const rawObj = pl as unknown as Record<string, unknown>;
    for (const secretKey of ['planks', 'demos', 'beacons', 'smokes', 'bolaCooldown', 'tagCooldown', 'wait']) {
      if (secretKey in rawObj) {
        throw new Error(`Zero-leak violation: private field '${secretKey}' leaked on ObservedPlayer ${pl.id}`);
      }
    }
    if (truth.team !== player.team) {
      visibleEnemyIds.add(truth.id);
    }
  }

  // 3. Flags must be at visible tiles
  for (const fl of obs.flags) {
    const truth = state.flags[fl.team];
    if (!visible.has(tileIndex(truth.x, truth.z))) {
      throw new Error(
        `Zero-leak violation: unseen flag ${fl.team} at (${truth.x},${truth.z}) leaked to seat ${seatId}`
      );
    }
  }

  // 4. Enemy beacons must be at visible tiles
  for (const bc of obs.beacons) {
    if (bc.team !== player.team && !visible.has(tileIndex(bc.x, bc.z))) {
      throw new Error(
        `Zero-leak violation: unseen enemy beacon ${bc.id} at (${bc.x},${bc.z}) leaked to seat ${seatId}`
      );
    }
  }

  // 5. Inbox must contain only own-team radio messages
  for (const msg of obs.inbox) {
    const sender = state.players[msg.from];
    if (!sender || sender.team !== player.team) {
      throw new Error(`Zero-leak violation: enemy radio from seat ${msg.from} leaked to seat ${seatId}`);
    }
  }

  // 6. Memory must match own team memory only
  const expectedMem = JSON.stringify(safeParseMemory(state.memories[player.team]));
  const actualMem = JSON.stringify(obs.memory === undefined ? null : obs.memory);
  if (actualMem !== expectedMem) {
    throw new Error(`Zero-leak violation: memory mismatch for seat ${seatId}`);
  }

  // 7. Options referencing enemy seats must only target visible enemies
  for (const opt of obs.options) {
    if ((opt.op === 'tag' || opt.op === 'bola') && !visibleEnemyIds.has(opt.target)) {
      throw new Error(`Zero-leak violation: option ${opt.op} targets unseen enemy ${opt.target}`);
    }
  }
}

/**
 * Fail-closed zero-leak audit for a full team observation.
 */
export function assertZeroLeakTeamObservation(
  state: MatchState,
  team: TeamId,
  teamObs: TeamObservation
): void {
  if (teamObs.team !== team) {
    throw new Error(`Zero-leak violation: teamObs.team (${teamObs.team}) !== ${team}`);
  }
  const teamSize = state.config.teamSize;
  if (teamObs.seats.length !== teamSize) {
    throw new Error(`Zero-leak violation: expected ${teamSize} seat observations, got ${teamObs.seats.length}`);
  }
  const teamVisible = new Set<number>();
  for (let i = 0; i < teamSize; i++) {
    const seatId = team * teamSize + i;
    assertZeroLeakObservation(state, seatId, teamObs.seats[i]!);
    for (const idx of computeSeatVisibility(state, seatId)) {
      teamVisible.add(idx);
    }
  }
  for (const t of teamObs.visibleTiles) {
    if (!teamVisible.has(tileIndex(t.x, t.z))) {
      throw new Error(`Zero-leak violation: unseen team tile (${t.x},${t.z}) leaked to team ${team}`);
    }
  }
  for (const pl of teamObs.visiblePlayers) {
    const truth = state.players[pl.id]!;
    if (!teamVisible.has(tileIndex(truth.x, truth.z))) {
      throw new Error(`Zero-leak violation: unseen player ${pl.id} leaked to team ${team}`);
    }
  }
  for (const fl of teamObs.visibleFlags) {
    const truth = state.flags[fl.team];
    if (!teamVisible.has(tileIndex(truth.x, truth.z))) {
      throw new Error(`Zero-leak violation: unseen flag ${fl.team} leaked to team ${team}`);
    }
  }
  for (const bc of teamObs.visibleBeacons) {
    if (bc.team !== team && !teamVisible.has(tileIndex(bc.x, bc.z))) {
      throw new Error(`Zero-leak violation: unseen enemy beacon ${bc.id} leaked to team ${team}`);
    }
  }
  for (const msg of teamObs.inbox) {
    if (state.players[msg.from]?.team !== team) {
      throw new Error(`Zero-leak violation: enemy radio from seat ${msg.from} leaked to team ${team}`);
    }
  }
}
