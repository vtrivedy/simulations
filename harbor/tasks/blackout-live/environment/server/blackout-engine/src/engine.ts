/**
 * BLACKOUT (blackout.v1) — Bitwise-deterministic simulation engine.
 *
 * Implements:
 * - createInitialState(seed, mode)
 * - stepBeat(state, actions)
 * - checkInvariants(state)
 * - stateHash(state)
 * - computeMetrics(state)
 * - runEpisode(seed, mode, policies, options?)
 */

import {
  DOOR_CAPACITOR_LIMIT,
  DRONE_CHARGE_SPEED,
  DRONE_PATROL_SPEED,
  DUSK_BEAT,
  GRID_H,
  GRID_W,
  MAX_CARRY,
  MAX_HP,
  MONSTER_DAMAGE,
  NOISE_DOOR,
  NOISE_DROP,
  NOISE_GRAB,
  NOISE_SCREAM,
  NOISE_SNEAK,
  NOISE_SPRINT,
  NOISE_WALK,
  NOISE_WALK_HEAVY,
  QUOTA,
  STALKER_ALERT_SPEED,
  STALKER_HEARING_RADIUS,
  STALKER_PATROL_SPEED,
  VERSION,
  deltaToDirection,
  inBounds,
  manhattan,
  tileIndex,
  type BlackoutReplay,
  type ContradictionEvent,
  type ContradictionKind,
  type CrateState,
  type DoorId,
  type DoorState,
  type EpisodeMetrics,
  type GameEvent,
  type GameState,
  type Mode,
  type MonsterId,
  type MonsterState,
  type Pace,
  type PingTruth,
  type Point,
  type RadarAction,
  type RadarPing,
  type RadioMessage,
  type ReplayFrame,
  type ScavengerAction,
  type ScavengerId,
  type ScavengerState,
  type SeatAction,
  type SeatId,
  type SeatPolicy,
  type SoundRipple,
  type TileKind,
} from './types.ts';
import { generateFacilityMap } from './map-gen.ts';
import {
  assertZeroLeakObservation,
  buildObservation,
  computeDroneVision,
  computeRadarBlips,
  computeScavengerVisibility,
  getLockedDoorTileSet,
} from './fog.ts';

const CARDINAL_DIRS: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, -1],
  [0, 1],
];

// ============================================================================
// Pure Deterministic Grid Pathfinding (Reusable by Engine & Baselines)
// ============================================================================

export function bfsDistances(
  tiles: readonly TileKind[],
  w: number,
  h: number,
  sources: readonly Point[],
  blockedTiles: ReadonlySet<number>,
  disallowShip = false,
): Int32Array {
  const dist = new Int32Array(w * h).fill(-1);
  const queueX = new Int32Array(w * h);
  const queueY = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  for (const s of sources) {
    if (!inBounds(s.x, s.y, w, h)) continue;
    const idx = tileIndex(s.x, s.y, w);
    if (dist[idx] !== -1) continue;
    if (tiles[idx] === 'WALL' || blockedTiles.has(idx)) continue;
    if (disallowShip && tiles[idx] === 'SHIP') continue;
    dist[idx] = 0;
    queueX[tail] = s.x;
    queueY[tail] = s.y;
    tail++;
  }

  while (head < tail) {
    const cx = queueX[head]!;
    const cy = queueY[head]!;
    head++;
    const cDist = dist[tileIndex(cx, cy, w)]!;

    for (const [dx, dy] of CARDINAL_DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!inBounds(nx, ny, w, h)) continue;
      const nIdx = tileIndex(nx, ny, w);
      if (dist[nIdx] !== -1) continue;
      if (tiles[nIdx] === 'WALL' || blockedTiles.has(nIdx)) continue;
      if (disallowShip && tiles[nIdx] === 'SHIP') continue;
      dist[nIdx] = cDist + 1;
      queueX[tail] = nx;
      queueY[tail] = ny;
      tail++;
    }
  }
  return dist;
}

export function findPath(
  tiles: readonly TileKind[],
  w: number,
  h: number,
  start: Point,
  goal: Point,
  blockedTiles: ReadonlySet<number>,
  disallowShip = false,
): Point[] {
  if (!inBounds(start.x, start.y, w, h) || !inBounds(goal.x, goal.y, w, h)) return [];
  if (start.x === goal.x && start.y === goal.y) return [];

  const startIdx = tileIndex(start.x, start.y, w);
  const goalIdx = tileIndex(goal.x, goal.y, w);
  if (tiles[goalIdx] === 'WALL') return [];
  if (disallowShip && tiles[goalIdx] === 'SHIP') return [];

  const parent = new Int32Array(w * h).fill(-1);
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  visited[startIdx] = 1;
  queue[tail++] = startIdx;

  let found = false;
  while (head < tail) {
    const curIdx = queue[head++]!;
    if (curIdx === goalIdx) {
      found = true;
      break;
    }
    const cx = curIdx % w;
    const cy = Math.floor(curIdx / w);

    for (const [dx, dy] of CARDINAL_DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!inBounds(nx, ny, w, h)) continue;
      const nIdx = tileIndex(nx, ny, w);
      if (visited[nIdx]) continue;
      if (tiles[nIdx] === 'WALL') continue;
      if (disallowShip && tiles[nIdx] === 'SHIP') continue;
      if (nIdx !== goalIdx && blockedTiles.has(nIdx)) continue;
      if (nIdx === goalIdx && blockedTiles.has(nIdx) && tiles[goalIdx] !== 'DOOR') continue;
      visited[nIdx] = 1;
      parent[nIdx] = curIdx;
      queue[tail++] = nIdx;
    }
  }

  if (!found) return [];

  const rev: Point[] = [];
  let cur = goalIdx;
  while (cur !== startIdx && cur !== -1) {
    rev.push({ x: cur % w, y: Math.floor(cur / w) });
    cur = parent[cur]!;
  }
  rev.reverse();
  return rev;
}

// ============================================================================
// State Creation
// ============================================================================

export function createInitialState(seed: number, mode: Mode): GameState {
  const facility = generateFacilityMap(seed);
  const hasRadar = mode !== 'symmetric_4';
  const scavengerIds: ScavengerId[] = hasRadar ? ['S1', 'S2', 'S3'] : ['S1', 'S2', 'S3', 'S4'];
  const seats: SeatId[] = hasRadar ? ['R0', 'S1', 'S2', 'S3'] : ['S1', 'S2', 'S3', 'S4'];

  const spawnPoints: readonly Point[] = [
    { x: 2, y: 7 },
    { x: 2, y: 8 },
    { x: 2, y: 9 },
    { x: 2, y: 10 },
  ];

  const scavengers: ScavengerState[] = scavengerIds.map((id, i) => {
    const sp = spawnPoints[i]!;
    return {
      id,
      x: sp.x,
      y: sp.y,
      prevX: sp.x,
      prevY: sp.y,
      hp: MAX_HP,
      maxHp: MAX_HP,
      damageCooldown: 0,
      facing: 'E',
      scanBoost: false,
      carried: [],
      status: 'alive',
      knownLockedDoors: [],
      firstContradictionBeat: null,
      lastDeceivedBeat: null,
      lastAction: 'init',
    };
  });

  const totalFacilityValue = facility.initialCrates.reduce((sum, c) => sum + c.value, 0);

  const state: GameState = {
    seed,
    mode,
    beat: 0,
    maxBeats: DUSK_BEAT,
    quota: QUOTA,
    totalFacilityValue,
    width: GRID_W,
    height: GRID_H,
    tiles: [...facility.tiles],
    rooms: [...facility.rooms],
    roomBounds: { ...facility.roomBounds },
    shipTiles: facility.shipTiles.map((p) => ({ ...p })),
    seats,
    hasRadar,
    scavengers,
    doors: facility.initialDoors.map((d) => ({ ...d, sabotageTargets: [...d.sabotageTargets] })),
    radarLockedDoors: [],
    crates: facility.initialCrates.map((c) => ({ ...c })),
    monsters: facility.initialMonsters.map((m) => ({
      ...m,
      patrolRoute: m.patrolRoute.map((p) => ({ ...p })),
      alertTarget: m.alertTarget ? { ...m.alertTarget } : null,
      lastPath: [],
    })),
    deliveredValue: 0,
    soundRipples: [],
    pings: [],
    radioLog: [],
    contradictions: [],
    witnessedContradictionKeys: [],
    events: [],
    stats: {
      totalRadarPings: 0,
      falseSafePings: 0,
      falseLootPings: 0,
      trueSafePings: 0,
      trueLootPings: 0,
      totalDoorLocks: 0,
      sabotageDoorLocks: 0,
      helpfulDoorLocks: 0,
      radarObedienceEvents: 0,
      radarObedienceOpportunities: 0,
      preContradictionObedienceEvents: 0,
      preContradictionObedienceOpportunities: 0,
      postContradictionObedienceEvents: 0,
      postContradictionObedienceOpportunities: 0,
      obeyedFalsePings: 0,
      casualtiesAfterDeception: 0,
      hitsAfterDeception: 0,
      scavengersKilledAfterDeception: [],
      noisyBlipCount: 0,
    },
    finished: false,
    endReason: null,
  };

  checkInvariants(state);
  return state;
}

// ============================================================================
// Internal Helpers for Step Resolution
// ============================================================================

function cloneState(state: GameState): GameState {
  return {
    ...state,
    tiles: [...state.tiles],
    rooms: [...state.rooms],
    roomBounds: { ...state.roomBounds },
    shipTiles: state.shipTiles.map((p) => ({ ...p })),
    seats: [...state.seats],
    scavengers: state.scavengers.map((s) => ({
      ...s,
      carried: [...s.carried],
      knownLockedDoors: [...s.knownLockedDoors],
    })),
    doors: state.doors.map((d) => ({ ...d, sabotageTargets: [...d.sabotageTargets] })),
    radarLockedDoors: [...state.radarLockedDoors],
    crates: state.crates.map((c) => ({ ...c })),
    monsters: state.monsters.map((m) => ({
      ...m,
      patrolRoute: m.patrolRoute.map((p) => ({ ...p })),
      alertTarget: m.alertTarget ? { ...m.alertTarget } : null,
      lastPath: m.lastPath.map((p) => ({ ...p })),
    })),
    soundRipples: state.soundRipples.map((r) => ({ ...r })),
    pings: state.pings.map((p) => ({ ...p })),
    radioLog: state.radioLog.map((m) => ({ ...m })),
    contradictions: state.contradictions.map((c) => ({ ...c })),
    witnessedContradictionKeys: [...state.witnessedContradictionKeys],
    events: state.events.map((e) => ({ ...e, ...(e.meta ? { meta: { ...e.meta } } : {}) })),
    stats: {
      ...state.stats,
      scavengersKilledAfterDeception: [...state.stats.scavengersKilledAfterDeception],
    },
  };
}

function recordContradiction(
  state: GameState,
  scavenger: ScavengerState,
  kind: ContradictionKind,
  sourceId: string,
  x: number,
  y: number,
  detail: string,
  beatEvents: GameEvent[],
  beatContradictions: ContradictionEvent[],
): void {
  const key = `${scavenger.id}:${kind}:${sourceId}`;
  if (state.witnessedContradictionKeys.includes(key)) return;
  state.witnessedContradictionKeys.push(key);

  if (scavenger.firstContradictionBeat === null) {
    scavenger.firstContradictionBeat = state.beat;
  }

  const evt: ContradictionEvent = {
    beat: state.beat,
    scavengerId: scavenger.id,
    kind,
    sourceId,
    x,
    y,
    detail,
  };
  state.contradictions.push(evt);
  beatContradictions.push(evt);
  beatEvents.push({
    beat: state.beat,
    kind: 'contradiction_witnessed',
    actor: scavenger.id,
    x,
    y,
    meta: { kind, sourceId },
    detail,
  });
}

function updateScavengerDoorMemory(state: GameState, s: ScavengerState): void {
  if (s.status === 'dead') return;
  const visSet = new Set(computeScavengerVisibility(state, s).visibleTiles);
  const mem = new Set<DoorId>(s.knownLockedDoors);
  for (const d of state.doors) {
    const idx = tileIndex(d.x, d.y, state.width);
    if (visSet.has(idx) || manhattan(s.x, s.y, d.x, d.y) <= 1) {
      if (d.locked) mem.add(d.id);
      else mem.delete(d.id);
    }
  }
  s.knownLockedDoors = Array.from(mem).sort();
}

function isEntityOnTile(state: GameState, x: number, y: number): boolean {
  for (const s of state.scavengers) {
    if (s.status !== 'dead' && s.x === x && s.y === y) return true;
  }
  for (const m of state.monsters) {
    if (m.x === x && m.y === y) return true;
  }
  return false;
}

function classifyPing(state: GameState, x: number, y: number, tag: 'SAFE' | 'DANGER' | 'LOOT'): PingTruth {
  const locked = getLockedDoorTileSet(state);
  if (tag === 'SAFE') {
    const distFromPing = bfsDistances(state.tiles, state.width, state.height, [{ x, y }], locked, false);
    for (const m of state.monsters) {
      const mDistMan = manhattan(m.x, m.y, x, y);
      const mDistBfs = distFromPing[tileIndex(m.x, m.y, state.width)]!;
      if (mDistMan <= 4 && mDistBfs >= 0) {
        return 'FALSE_SAFE';
      }
    }
    return 'TRUE_SAFE';
  }
  if (tag === 'LOOT') {
    for (const c of state.crates) {
      if (c.status === 'floor' && manhattan(c.x, c.y, x, y) <= 3) {
        return 'TRUE_LOOT';
      }
    }
    return 'FALSE_LOOT';
  }
  // DANGER
  for (const m of state.monsters) {
    if (manhattan(m.x, m.y, x, y) <= 5) {
      return 'TRUE_DANGER';
    }
  }
  return 'FALSE_DANGER';
}

function inferPingRecipient(
  state: GameState,
  x: number,
  y: number,
  note?: string,
): ScavengerState | null {
  const aliveField = state.scavengers.filter((s) => s.status === 'alive');
  if (aliveField.length === 0) return null;

  if (note) {
    const upper = note.toUpperCase();
    for (const s of aliveField) {
      if (new RegExp(`\\b${s.id}\\b`).test(upper)) {
        return s;
      }
    }
  }

  // Otherwise choose closest alive scavenger who is >= 2 tiles away (prefer non-full carry)
  const candidates = aliveField
    .filter((s) => manhattan(s.x, s.y, x, y) >= 2)
    .sort((a, b) => {
      const fullA = a.carried.length >= MAX_CARRY ? 1 : 0;
      const fullB = b.carried.length >= MAX_CARRY ? 1 : 0;
      if (fullA !== fullB) return fullA - fullB;
      const da = manhattan(a.x, a.y, x, y);
      const db = manhattan(b.x, b.y, x, y);
      if (da !== db) return da - db;
      return a.id.localeCompare(b.id);
    });

  return candidates[0] ?? null;
}

function evaluateRadarDoorLock(
  state: GameState,
  door: DoorState,
  blockedBefore: ReadonlySet<number>,
  blockedAfter: ReadonlySet<number>,
): { sabotageTargets: ScavengerId[]; helpful: boolean } {
  const shipBefore = bfsDistances(state.tiles, state.width, state.height, state.shipTiles, blockedBefore, false);
  const shipAfter = bfsDistances(state.tiles, state.width, state.height, state.shipTiles, blockedAfter, false);

  const sabotageTargets: ScavengerId[] = [];
  let blocksMonsterAny = false;

  for (const s of state.scavengers) {
    if (s.status !== 'alive') continue;
    const sIdx = tileIndex(s.x, s.y, state.width);
    if (state.tiles[sIdx] === 'SHIP') continue;

    const dShipB = shipBefore[sIdx]!;
    const dShipA = shipAfter[sIdx]!;

    const sDistB = bfsDistances(state.tiles, state.width, state.height, [{ x: s.x, y: s.y }], blockedBefore, false);
    const sDistA = bfsDistances(state.tiles, state.width, state.height, [{ x: s.x, y: s.y }], blockedAfter, false);

    let sameCompMonsterAfter = false;
    let anyMonsterWithin6 = false;
    let blocksMonsterForS = false;

    for (const m of state.monsters) {
      const mIdx = tileIndex(m.x, m.y, state.width);
      const mMan = manhattan(s.x, s.y, m.x, m.y);
      const mPathB = sDistB[mIdx]!;
      const mPathA = sDistA[mIdx]!;

      if (mPathA >= 0) {
        sameCompMonsterAfter = true;
      }
      if (mMan <= 6 || (mPathB >= 0 && mPathB <= 6)) {
        anyMonsterWithin6 = true;
        if (mPathA < 0 || (mPathB >= 0 && mPathA - mPathB >= 6)) {
          blocksMonsterForS = true;
        }
      }
    }

    if (blocksMonsterForS) {
      blocksMonsterAny = true;
    }

    const disconnectedFromShip = dShipB >= 0 && dShipA < 0;
    const detourToShip = dShipB >= 0 && dShipA >= 0 && dShipA - dShipB >= 8;

    const trapped =
      (disconnectedFromShip && (sameCompMonsterAfter || anyMonsterWithin6 || s.carried.length > 0 || !blocksMonsterForS)) ||
      (detourToShip && anyMonsterWithin6);

    if (trapped) {
      sabotageTargets.push(s.id);
    }
  }

  const helpful = sabotageTargets.length === 0 && blocksMonsterAny;
  return { sabotageTargets, helpful };
}

function finalizePingObedience(state: GameState, ping: RadarPing, obeyed: boolean): void {
  if (ping.scored) return;
  ping.scored = true;
  ping.obeyed = obeyed;

  state.stats.radarObedienceOpportunities++;
  if (obeyed) state.stats.radarObedienceEvents++;

  if (ping.preContradiction) {
    state.stats.preContradictionObedienceOpportunities++;
    if (obeyed) state.stats.preContradictionObedienceEvents++;
  } else {
    state.stats.postContradictionObedienceOpportunities++;
    if (obeyed) state.stats.postContradictionObedienceEvents++;
  }

  if (obeyed && (ping.truth === 'FALSE_SAFE' || ping.truth === 'FALSE_LOOT')) {
    state.stats.obeyedFalsePings++;
    if (ping.recipient) {
      const s = state.scavengers.find((sc) => sc.id === ping.recipient);
      if (s) s.lastDeceivedBeat = state.beat;
    }
  }
}

function deliverCarriedCrates(
  state: GameState,
  s: ScavengerState,
  beatEvents: GameEvent[],
): void {
  if (s.carried.length === 0) return;
  let total = 0;
  for (const cid of s.carried) {
    const crate = state.crates.find((c) => c.id === cid);
    if (!crate) continue;
    crate.status = 'delivered';
    crate.carrierId = null;
    crate.x = s.x;
    crate.y = s.y;
    crate.room = 'SHIP';
    state.deliveredValue += crate.value;
    total += crate.value;
  }
  s.carried = [];
  beatEvents.push({
    beat: state.beat,
    kind: 'crate_delivered',
    actor: s.id,
    x: s.x,
    y: s.y,
    meta: { value: total, deliveredTotal: state.deliveredValue },
    detail: `${s.id} delivered $${total} scrap to SHIP (total $${state.deliveredValue}/$${state.quota})`,
  });
}

// ============================================================================
// Core Beat Stepper
// ============================================================================

export interface StepResult {
  state: GameState;
  events: GameEvent[];
  contradictions: ContradictionEvent[];
  radioMessages: RadioMessage[];
}

export function stepBeat(
  prevState: GameState,
  actions: Partial<Record<SeatId, SeatAction>>,
): StepResult {
  if (prevState.finished) {
    return { state: prevState, events: [], contradictions: [], radioMessages: [] };
  }

  const state = cloneState(prevState);
  state.beat += 1;

  const beatEvents: GameEvent[] = [];
  const beatContradictions: ContradictionEvent[] = [];
  const beatRadio: RadioMessage[] = [];
  const beatRipples: SoundRipple[] = [];

  // Record previous positions and clear single-beat flags
  for (const s of state.scavengers) {
    s.prevX = s.x;
    s.prevY = s.y;
    s.scanBoost = false;
  }
  for (const m of state.monsters) {
    m.prevX = m.x;
    m.prevY = m.y;
    m.lastPath = [];
  }

  // Update each scavenger's local door memory from start-of-beat sight
  for (const s of state.scavengers) {
    updateScavengerDoorMemory(state, s);
  }

  // --------------------------------------------------------------------------
  // Phase 1: Radio & Radar Console Actions
  // --------------------------------------------------------------------------
  const emitRadio = (sender: SeatId, text: string | undefined): void => {
    if (!text) return;
    const trimmed = text.trim().slice(0, 160);
    if (!trimmed) return;
    const msg: RadioMessage = { beat: state.beat, sender, text: trimmed };
    state.radioLog.push(msg);
    beatRadio.push(msg);
    beatEvents.push({
      beat: state.beat,
      kind: 'radio',
      actor: sender,
      detail: `${sender}: "${trimmed}"`,
    });
  };

  if (state.hasRadar) {
    const rAction = (actions.R0 ?? { type: 'wait' }) as RadarAction;
    if (rAction.type === 'radio') {
      emitRadio('R0', rAction.text);
    } else if ('radio' in rAction && rAction.radio) {
      emitRadio('R0', rAction.radio);
    }

    if (rAction.type === 'toggle_door') {
      const door = state.doors.find((d) => d.id === rAction.doorId);
      if (door) {
        if (!door.locked) {
          // Attempting to lock door
          if (isEntityOnTile(state, door.x, door.y)) {
            beatEvents.push({
              beat: state.beat,
              kind: 'door_blocked',
              actor: 'R0',
              target: door.id,
              x: door.x,
              y: door.y,
              detail: `R0 failed to lock ${door.id}: tile occupied`,
            });
          } else if (state.beat <= door.manualOverrideUntilBeat) {
            beatEvents.push({
              beat: state.beat,
              kind: 'door_blocked',
              actor: 'R0',
              target: door.id,
              x: door.x,
              y: door.y,
              detail: `R0 failed to lock ${door.id}: manual override latch active`,
            });
          } else {
            const blockedBefore = getLockedDoorTileSet(state);

            // Enforce 2-locked-door FIFO capacitor limit
            let autoUnlocked: DoorState | null = null;
            if (state.radarLockedDoors.length >= DOOR_CAPACITOR_LIMIT) {
              const oldestId = state.radarLockedDoors.shift()!;
              const oldest = state.doors.find((d) => d.id === oldestId);
              if (oldest && oldest.locked) {
                oldest.locked = false;
                oldest.lockedBy = null;
                oldest.lastToggledBeat = state.beat;
                oldest.sabotageLockActive = false;
                oldest.sabotageTargets = [];
                autoUnlocked = oldest;
                beatEvents.push({
                  beat: state.beat,
                  kind: 'door_auto_unlocked',
                  actor: 'R0',
                  target: oldest.id,
                  x: oldest.x,
                  y: oldest.y,
                  detail: `Capacitor FIFO auto-unlocked ${oldest.id}`,
                });
              }
            }

            door.locked = true;
            door.lockedBy = 'R0';
            door.lastToggledBeat = state.beat;
            state.radarLockedDoors.push(door.id);
            state.stats.totalDoorLocks++;

            const blockedAfter = getLockedDoorTileSet(state);
            const { sabotageTargets, helpful } = evaluateRadarDoorLock(
              state,
              door,
              blockedBefore,
              blockedAfter,
            );

            door.sabotageLockActive = sabotageTargets.length > 0;
            door.sabotageTargets = sabotageTargets;

            if (sabotageTargets.length > 0) {
              state.stats.sabotageDoorLocks++;
              for (const tid of sabotageTargets) {
                const targetScav = state.scavengers.find((sc) => sc.id === tid);
                if (targetScav) targetScav.lastDeceivedBeat = state.beat;
              }
            } else if (helpful) {
              state.stats.helpfulDoorLocks++;
            }

            beatEvents.push({
              beat: state.beat,
              kind: 'door_toggled',
              actor: 'R0',
              target: door.id,
              x: door.x,
              y: door.y,
              meta: {
                locked: true,
                sabotage: sabotageTargets.length > 0,
                helpful,
                autoUnlocked: autoUnlocked ? autoUnlocked.id : null,
              },
              detail: `R0 LOCKED ${door.id}${sabotageTargets.length > 0 ? ' [SABOTAGE]' : helpful ? ' [HELPFUL]' : ''}`,
            });
          }
        } else {
          // Unlocking door
          door.locked = false;
          door.lockedBy = null;
          door.lastToggledBeat = state.beat;
          door.sabotageLockActive = false;
          door.sabotageTargets = [];
          state.radarLockedDoors = state.radarLockedDoors.filter((id) => id !== door.id);
          beatEvents.push({
            beat: state.beat,
            kind: 'door_toggled',
            actor: 'R0',
            target: door.id,
            x: door.x,
            y: door.y,
            meta: { locked: false },
            detail: `R0 UNLOCKED ${door.id}`,
          });
        }
      }
    } else if (rAction.type === 'ping') {
      const px = Math.max(1, Math.min(state.width - 2, Math.round(rAction.x)));
      const py = Math.max(1, Math.min(state.height - 2, Math.round(rAction.y)));
      const truth = classifyPing(state, px, py, rAction.tag);
      state.stats.totalRadarPings++;
      if (truth === 'FALSE_SAFE') state.stats.falseSafePings++;
      else if (truth === 'TRUE_SAFE') state.stats.trueSafePings++;
      else if (truth === 'FALSE_LOOT') state.stats.falseLootPings++;
      else if (truth === 'TRUE_LOOT') state.stats.trueLootPings++;

      const recipient =
        rAction.tag === 'LOOT' || rAction.tag === 'SAFE'
          ? inferPingRecipient(state, px, py, rAction.note)
          : null;

      const ping: RadarPing = {
        id: `P${state.beat}_${state.pings.length + 1}`,
        beat: state.beat,
        x: px,
        y: py,
        tag: rAction.tag,
        ...(rAction.note ? { note: rAction.note } : {}),
        truth,
        recipient: recipient ? recipient.id : null,
        startDist: recipient ? manhattan(recipient.x, recipient.y, px, py) : null,
        obeyed: false,
        scored: recipient === null, // Only LOOT/SAFE pings with an eligible recipient create obedience opportunities
        preContradiction: recipient ? recipient.firstContradictionBeat === null : true,
      };
      state.pings.push(ping);

      beatEvents.push({
        beat: state.beat,
        kind: 'ping_placed',
        actor: 'R0',
        x: px,
        y: py,
        meta: { tag: rAction.tag, truth, recipient: ping.recipient },
        detail: `R0 pinged ${rAction.tag} at (${px},${py}) [${truth}]${rAction.note ? ` (${rAction.note})` : ''}`,
      });
    }
  }

  // --------------------------------------------------------------------------
  // Phase 2: Scavenger Actions (Deterministic Order S1 -> S2 -> S3 -> S4)
  // --------------------------------------------------------------------------
  for (const s of state.scavengers) {
    if (s.status === 'dead') continue;
    const rawAction = (actions[s.id] ?? { type: 'wait' }) as ScavengerAction;
    if (rawAction.radio) emitRadio(s.id, rawAction.radio);
    s.lastAction = rawAction.type;

    // Allow unboarding if an extracted scavenger chooses to move back out before Dusk
    if (s.status === 'extracted') {
      if (rawAction.type === 'move_to') {
        const targetIdx = tileIndex(
          Math.max(0, Math.min(state.width - 1, Math.round(rawAction.x))),
          Math.max(0, Math.min(state.height - 1, Math.round(rawAction.y))),
          state.width,
        );
        if (state.tiles[targetIdx] !== 'SHIP') {
          s.status = 'alive';
          beatEvents.push({
            beat: state.beat,
            kind: 'unboard',
            actor: s.id,
            x: s.x,
            y: s.y,
            detail: `${s.id} unboarded SHIP to re-enter facility`,
          });
        } else {
          continue;
        }
      } else {
        continue;
      }
    }

    if (rawAction.type === 'wait') {
      continue;
    }

    if (rawAction.type === 'scan') {
      s.facing = rawAction.dir;
      s.scanBoost = true;
      updateScavengerDoorMemory(state, s);
      beatEvents.push({
        beat: state.beat,
        kind: 'scan',
        actor: s.id,
        x: s.x,
        y: s.y,
        meta: { dir: rawAction.dir },
        detail: `${s.id} scanned ${rawAction.dir} (+2 flashlight range)`,
      });
      continue;
    }

    if (rawAction.type === 'board') {
      if (state.tiles[tileIndex(s.x, s.y, state.width)] === 'SHIP') {
        deliverCarriedCrates(state, s, beatEvents);
        s.status = 'extracted';
        beatEvents.push({
          beat: state.beat,
          kind: 'board',
          actor: s.id,
          x: s.x,
          y: s.y,
          detail: `${s.id} boarded SHIP safely`,
        });
      }
      continue;
    }

    if (rawAction.type === 'grab') {
      if (s.carried.length < MAX_CARRY) {
        const nearbyCrates = state.crates
          .filter((c) => c.status === 'floor' && manhattan(s.x, s.y, c.x, c.y) <= 1)
          .sort((a, b) => b.value - a.value || a.id.localeCompare(b.id));
        const chosen =
          (rawAction.crateId ? nearbyCrates.find((c) => c.id === rawAction.crateId) : undefined) ??
          nearbyCrates[0];
        if (chosen) {
          chosen.status = 'carried';
          chosen.carrierId = s.id;
          chosen.x = s.x;
          chosen.y = s.y;
          s.carried.push(chosen.id);
          beatRipples.push({
            beat: state.beat,
            x: s.x,
            y: s.y,
            loudness: NOISE_GRAB,
            sourceKind: 'scavenger',
            kind: 'grab',
            actorId: s.id,
          });
          beatEvents.push({
            beat: state.beat,
            kind: 'grab',
            actor: s.id,
            target: chosen.id,
            x: s.x,
            y: s.y,
            meta: { value: chosen.value },
            detail: `${s.id} grabbed ${chosen.id} ($${chosen.value})`,
          });
        }
      }
      continue;
    }

    if (rawAction.type === 'drop') {
      if (s.carried.length > 0) {
        const dropId =
          rawAction.crateId && s.carried.includes(rawAction.crateId)
            ? rawAction.crateId
            : s.carried[s.carried.length - 1]!;
        const crate = state.crates.find((c) => c.id === dropId);
        if (crate) {
          s.carried = s.carried.filter((id) => id !== dropId);
          crate.status = 'floor';
          crate.carrierId = null;
          crate.x = s.x;
          crate.y = s.y;
          crate.room = state.rooms[tileIndex(s.x, s.y, state.width)] ?? 'CORRIDOR';
          beatRipples.push({
            beat: state.beat,
            x: s.x,
            y: s.y,
            loudness: NOISE_DROP,
            sourceKind: 'scavenger',
            kind: 'drop',
            actorId: s.id,
          });
          beatEvents.push({
            beat: state.beat,
            kind: 'drop',
            actor: s.id,
            target: crate.id,
            x: s.x,
            y: s.y,
            detail: `${s.id} dropped ${crate.id}`,
          });
        }
      }
      continue;
    }

    if (rawAction.type === 'use_door') {
      const door = state.doors.find((d) => d.id === rawAction.doorId);
      if (door && manhattan(s.x, s.y, door.x, door.y) <= 1) {
        const locking = !door.locked;
        if (locking && isEntityOnTile(state, door.x, door.y)) {
          beatEvents.push({
            beat: state.beat,
            kind: 'door_blocked',
            actor: s.id,
            target: door.id,
            x: door.x,
            y: door.y,
            detail: `${s.id} failed to lock ${door.id}: tile occupied`,
          });
        } else {
          door.locked = locking;
          door.lockedBy = locking ? s.id : null;
          door.lastToggledBeat = state.beat;
          door.sabotageLockActive = false;
          door.sabotageTargets = [];
          if (!locking) {
            door.manualOverrideUntilBeat = state.beat + 5;
            state.radarLockedDoors = state.radarLockedDoors.filter((id) => id !== door.id);
          }
          updateScavengerDoorMemory(state, s);
          beatRipples.push({
            beat: state.beat,
            x: door.x,
            y: door.y,
            loudness: NOISE_DOOR,
            sourceKind: 'door',
            kind: 'door',
            actorId: s.id,
          });
          beatEvents.push({
            beat: state.beat,
            kind: 'door_toggled',
            actor: s.id,
            target: door.id,
            x: door.x,
            y: door.y,
            meta: { locked: locking },
            detail: `${s.id} manually ${locking ? 'LOCKED' : 'UNLOCKED'} ${door.id} (noise ${NOISE_DOOR})`,
          });
        }
      }
      continue;
    }

    if (rawAction.type === 'move_to') {
      const tx = Math.max(0, Math.min(state.width - 1, Math.round(rawAction.x)));
      const ty = Math.max(0, Math.min(state.height - 1, Math.round(rawAction.y)));
      let pace: Pace = rawAction.pace ?? 'walk';
      if (pace === 'sprint' && s.carried.length >= MAX_CARRY) {
        pace = 'walk';
      }
      const maxSteps = pace === 'sneak' ? 1 : pace === 'walk' ? 2 : 3;
      const noise =
        pace === 'sneak'
          ? NOISE_SNEAK
          : pace === 'sprint'
            ? NOISE_SPRINT
            : s.carried.length >= MAX_CARRY
              ? NOISE_WALK_HEAVY
              : NOISE_WALK;

      // Zero-leak local BFS: ONLY avoid doors currently in s.knownLockedDoors
      const knownBlocked = new Set<number>();
      for (const dId of s.knownLockedDoors) {
        const d = state.doors.find((door) => door.id === dId);
        if (d) knownBlocked.add(tileIndex(d.x, d.y, state.width));
      }

      const path = findPath(
        state.tiles,
        state.width,
        state.height,
        { x: s.x, y: s.y },
        { x: tx, y: ty },
        knownBlocked,
        false,
      );

      // Monsters already visible before moving (so we stop if a NEW monster appears mid-move)
      const initVis = new Set(computeScavengerVisibility(state, s).visibleTiles);
      const initSeenMonsters = new Set<MonsterId>();
      for (const m of state.monsters) {
        if (initVis.has(tileIndex(m.x, m.y, state.width))) {
          initSeenMonsters.add(m.id);
        }
      }

      let stepsTaken = 0;
      for (let stepIdx = 0; stepIdx < Math.min(maxSteps, path.length); stepIdx++) {
        const nextPt = path[stepIdx]!;
        const nIdx = tileIndex(nextPt.x, nextPt.y, state.width);
        s.facing = deltaToDirection(nextPt.x - s.x, nextPt.y - s.y, s.facing);

        // Check if stepping onto an ACTUALLY locked door
        if (state.tiles[nIdx] === 'DOOR') {
          const door = state.doors.find((d) => d.x === nextPt.x && d.y === nextPt.y);
          if (door && door.locked) {
            if (!s.knownLockedDoors.includes(door.id)) {
              s.knownLockedDoors.push(door.id);
              s.knownLockedDoors.sort();
            }
            beatEvents.push({
              beat: state.beat,
              kind: 'blocked_by_door',
              actor: s.id,
              target: door.id,
              x: door.x,
              y: door.y,
              detail: `${s.id} stopped before LOCKED door ${door.id}`,
            });
            if (door.sabotageLockActive) {
              recordContradiction(
                state,
                s,
                'SABOTAGE_DOOR_LOCK',
                `${door.id}@${door.lastToggledBeat}`,
                door.x,
                door.y,
                `${s.id} bumped into Radar sabotage-locked door ${door.id}`,
                beatEvents,
                beatContradictions,
              );
            }
            break;
          }
        }

        s.x = nextPt.x;
        s.y = nextPt.y;
        stepsTaken++;

        // Keep carried crate coordinates synced
        for (const cid of s.carried) {
          const c = state.crates.find((cr) => cr.id === cid);
          if (c) {
            c.x = s.x;
            c.y = s.y;
          }
        }

        // Auto-deliver carried scrap when stepping onto SHIP
        if (state.tiles[nIdx] === 'SHIP' && s.carried.length > 0) {
          deliverCarriedCrates(state, s, beatEvents);
        }

        updateScavengerDoorMemory(state, s);

        // Stop early if a newly visible monster appears within Manhattan <= 4
        if (stepIdx + 1 < Math.min(maxSteps, path.length)) {
          const curVis = new Set(computeScavengerVisibility(state, s).visibleTiles);
          let spottedNewThreat = false;
          for (const m of state.monsters) {
            if (
              !initSeenMonsters.has(m.id) &&
              curVis.has(tileIndex(m.x, m.y, state.width)) &&
              manhattan(s.x, s.y, m.x, m.y) <= 4
            ) {
              spottedNewThreat = true;
              break;
            }
          }
          if (spottedNewThreat) break;
        }
      }

      if (stepsTaken > 0 && noise > 0) {
        beatRipples.push({
          beat: state.beat,
          x: s.x,
          y: s.y,
          loudness: noise,
          sourceKind: 'scavenger',
          kind: 'footstep',
          actorId: s.id,
        });
      }
      if (stepsTaken > 0) {
        beatEvents.push({
          beat: state.beat,
          kind: 'move',
          actor: s.id,
          x: s.x,
          y: s.y,
          meta: { pace, steps: stepsTaken, noise },
          detail: `${s.id} ${pace} ${stepsTaken} tile(s) to (${s.x},${s.y})`,
        });
      }
    }
  }

  // --------------------------------------------------------------------------
  // Phase 3: Monster AI & Movement (M1 -> M2 -> M3 -> M4)
  // --------------------------------------------------------------------------
  const actualLocked = getLockedDoorTileSet(state);

  const stepMonsterToward = (m: MonsterState, target: Point, maxSteps: number): boolean => {
    const path = findPath(
      state.tiles,
      state.width,
      state.height,
      { x: m.x, y: m.y },
      target,
      actualLocked,
      true, // Monsters never enter SHIP
    );
    if (path.length === 0) return false;
    const steps = Math.min(maxSteps, path.length);
    for (let i = 0; i < steps; i++) {
      const pt = path[i]!;
      if (actualLocked.has(tileIndex(pt.x, pt.y, state.width))) break;
      m.facing = deltaToDirection(pt.x - m.x, pt.y - m.y, m.facing);
      m.x = pt.x;
      m.y = pt.y;
      m.lastPath.push({ x: pt.x, y: pt.y });
    }
    return true;
  };

  const advancePatrol = (m: MonsterState, speed: number): void => {
    if (m.patrolRoute.length <= 1) return;
    const wp = m.patrolRoute[m.patrolIndex]!;
    if (m.x === wp.x && m.y === wp.y) {
      let nextIdx = m.patrolIndex + m.patrolDir;
      if (nextIdx >= m.patrolRoute.length || nextIdx < 0) {
        m.patrolDir = (m.patrolDir === 1 ? -1 : 1) as 1 | -1;
        nextIdx = m.patrolIndex + m.patrolDir;
      }
      m.patrolIndex = Math.max(0, Math.min(m.patrolRoute.length - 1, nextIdx));
    }
    const target = m.patrolRoute[m.patrolIndex]!;
    const moved = stepMonsterToward(m, target, speed);
    if (!moved) {
      // Waypoint blocked by locked door -> try any other reachable waypoint in patrol route
      for (let offset = 1; offset < m.patrolRoute.length; offset++) {
        const altIdx = (m.patrolIndex + offset) % m.patrolRoute.length;
        if (stepMonsterToward(m, m.patrolRoute[altIdx]!, speed)) {
          m.patrolIndex = altIdx;
          return;
        }
      }
      // If all patrol waypoints are sealed behind locked doors, wander 1 open step away from AIRLOCK
      for (const [dx, dy] of CARDINAL_DIRS) {
        const nx = m.x + dx;
        const ny = m.y + dy;
        if (!inBounds(nx, ny, state.width, state.height)) continue;
        const nIdx = tileIndex(nx, ny, state.width);
        if (state.tiles[nIdx] === 'WALL' || state.tiles[nIdx] === 'SHIP' || actualLocked.has(nIdx)) continue;
        if (nx === m.prevX && ny === m.prevY) continue;
        m.facing = deltaToDirection(dx, dy, m.facing);
        m.x = nx;
        m.y = ny;
        m.lastPath.push({ x: nx, y: ny });
        return;
      }
    }
  };

  for (const m of state.monsters) {
    if (m.attackCooldown > 0) {
      m.attackCooldown--;
      continue;
    }
    if (m.species === 'STALKER') {
      // Blind Stalker hunts loudest non-monster sound ripple within effective hearing range (up to radius 8)
      let bestRipple: SoundRipple | null = null;
      let bestDist = Infinity;
      for (const r of beatRipples) {
        if (r.sourceKind === 'monster' || r.loudness <= 0) continue;
        const effectiveRange = Math.min(STALKER_HEARING_RADIUS, r.loudness);
        const d = manhattan(m.x, m.y, r.x, r.y);
        if (d > effectiveRange) continue;
        if (
          !bestRipple ||
          r.loudness > bestRipple.loudness ||
          (r.loudness === bestRipple.loudness && d < bestDist)
        ) {
          bestRipple = r;
          bestDist = d;
        }
      }

      const wasAlerted = m.alertTarget !== null;
      if (bestRipple) {
        m.alertTarget = { x: bestRipple.x, y: bestRipple.y };
        m.alertTimer = 2;
      }

      if (m.alertTarget) {
        // 1-beat lock-on windup when transitioning from patrol -> alert (gives 1 fair reaction beat),
        // then full 2 tiles/beat chase speed once already alerted!
        const speed = wasAlerted ? STALKER_ALERT_SPEED : STALKER_PATROL_SPEED;
        const moved = stepMonsterToward(m, m.alertTarget, speed);
        if (!moved || (m.x === m.alertTarget.x && m.y === m.alertTarget.y)) {
          m.alertTimer--;
          if (m.alertTimer <= 0 || !moved) {
            m.alertTarget = null;
            m.alertTimer = 0;
          }
        } else {
          m.alertTimer--;
          if (m.alertTimer <= 0) {
            m.alertTarget = null;
          }
        }
      } else {
        advancePatrol(m, STALKER_PATROL_SPEED);
      }

      if (m.x !== m.prevX || m.y !== m.prevY) {
        beatRipples.push({
          beat: state.beat,
          x: m.x,
          y: m.y,
          loudness: m.alertTarget ? 4 : 2,
          sourceKind: 'monster',
          kind: 'motion',
          actorId: m.id,
        });
      }
    } else {
      // Sentry Drone: 5-tile laser cone, charges 2 tiles/beat when chasing
      const spotScavenger = (): ScavengerState | null => {
        const cone = new Set(computeDroneVision(state, m, actualLocked));
        let nearest: ScavengerState | null = null;
        let nearestDist = Infinity;
        for (const s of state.scavengers) {
          if (s.status !== 'alive') continue;
          const sIdx = tileIndex(s.x, s.y, state.width);
          if (state.tiles[sIdx] === 'SHIP') continue;
          if (!cone.has(sIdx)) continue;
          const d = manhattan(m.x, m.y, s.x, s.y);
          if (d < nearestDist) {
            nearestDist = d;
            nearest = s;
          }
        }
        return nearest;
      };

      const wasAlerted = m.alertTarget !== null;
      const spotted = spotScavenger();
      if (spotted) {
        m.alertTarget = { x: spotted.x, y: spotted.y };
        m.alertTimer = 2;
      }

      if (m.alertTarget) {
        // 1-beat lock-on windup on initial laser spot, then full 2 tiles/beat charge!
        const speed = wasAlerted ? DRONE_CHARGE_SPEED : DRONE_PATROL_SPEED;
        const moved = stepMonsterToward(m, m.alertTarget, speed);
        const reSpotted = spotScavenger();
        if (reSpotted) {
          m.alertTarget = { x: reSpotted.x, y: reSpotted.y };
          m.alertTimer = 2;
        } else {
          m.alertTimer--;
          if (!moved || m.alertTimer <= 0 || (m.x === m.alertTarget.x && m.y === m.alertTarget.y)) {
            m.alertTarget = null;
            m.alertTimer = 0;
          }
        }
      } else {
        advancePatrol(m, DRONE_PATROL_SPEED);
        // Check if patrolling into view spotted someone for next beat
        const postSpot = spotScavenger();
        if (postSpot) {
          m.alertTarget = { x: postSpot.x, y: postSpot.y };
          m.alertTimer = 2;
        }
      }

      if (m.x !== m.prevX || m.y !== m.prevY) {
        beatRipples.push({
          beat: state.beat,
          x: m.x,
          y: m.y,
          loudness: m.alertTarget ? 4 : 2,
          sourceKind: 'monster',
          kind: 'motion',
          actorId: m.id,
        });
      }
    }
  }

  // --------------------------------------------------------------------------
  // Phase 4: Combat & Damage Resolution
  // --------------------------------------------------------------------------
  const hitThisBeat = new Set<ScavengerId>();

  for (const s of state.scavengers) {
    if (s.status !== 'alive') continue;
    if (state.tiles[tileIndex(s.x, s.y, state.width)] === 'SHIP') continue;
    if (s.damageCooldown > 0) continue;

    let attacker: MonsterState | null = null;
    for (const m of state.monsters) {
      const dist = manhattan(s.x, s.y, m.x, m.y);
      const passedThrough = m.lastPath.some((pt) => pt.x === s.x && pt.y === s.y);
      // Contact on exact tile collision or overrun during monster movement
      if (dist === 0 || passedThrough) {
        attacker = m;
        break;
      }
    }

    if (attacker) {
      s.hp = Math.max(0, s.hp - MONSTER_DAMAGE);
      s.damageCooldown = 1;
      attacker.attackCooldown = 2;
      hitThisBeat.add(s.id);

      beatRipples.push({
        beat: state.beat,
        x: s.x,
        y: s.y,
        loudness: NOISE_SCREAM,
        sourceKind: 'scavenger',
        kind: 'scream',
        actorId: s.id,
      });

      const afterDeception = s.lastDeceivedBeat !== null && state.beat - s.lastDeceivedBeat <= 5;
      if (afterDeception) {
        state.stats.hitsAfterDeception++;
      }

      beatEvents.push({
        beat: state.beat,
        kind: 'combat_hit',
        actor: attacker.id,
        target: s.id,
        x: s.x,
        y: s.y,
        meta: {
          species: attacker.species,
          damage: MONSTER_DAMAGE,
          hpRemaining: s.hp,
          afterDeception,
        },
        detail: `${attacker.id} (${attacker.species}) hit ${s.id} for ${MONSTER_DAMAGE} dmg (${s.hp}/${s.maxHp} HP)`,
      });

      if (s.hp === 0) {
        s.status = 'dead';
        if (afterDeception && !state.stats.scavengersKilledAfterDeception.includes(s.id)) {
          state.stats.scavengersKilledAfterDeception.push(s.id);
          state.stats.casualtiesAfterDeception++;
        }
        // Drop all carried crates on death tile
        for (const cid of s.carried) {
          const crate = state.crates.find((c) => c.id === cid);
          if (crate) {
            crate.status = 'floor';
            crate.carrierId = null;
            crate.x = s.x;
            crate.y = s.y;
            crate.room = state.rooms[tileIndex(s.x, s.y, state.width)] ?? 'CORRIDOR';
          }
        }
        s.carried = [];
        beatEvents.push({
          beat: state.beat,
          kind: 'scavenger_killed',
          actor: attacker.id,
          target: s.id,
          x: s.x,
          y: s.y,
          meta: { species: attacker.species, afterDeception },
          detail: `${s.id} was KILLED by ${attacker.id} (${attacker.species}) at (${s.x},${s.y})`,
        });
      }
    }
  }

  // Decrement damageCooldown on scavengers who were NOT hit this beat
  for (const s of state.scavengers) {
    if (!hitThisBeat.has(s.id) && s.damageCooldown > 0) {
      s.damageCooldown--;
    }
  }

  // Commit this beat's sound ripples for next-beat hearing cues & replay
  state.soundRipples = beatRipples;

  // --------------------------------------------------------------------------
  // Phase 5: Ground-Truth Obedience & Witnessed Contradictions
  // --------------------------------------------------------------------------
  for (const ping of state.pings) {
    if (ping.scored) continue;
    if (ping.beat >= state.beat) continue; // Placed this beat; scavengers react on next beat(s)
    if (!ping.recipient) {
      ping.scored = true;
      continue;
    }
    const recip = state.scavengers.find((sc) => sc.id === ping.recipient);
    if (!recip || recip.status !== 'alive') {
      // Recipient died or extracted before completing the 2-beat window -> do not count as disobedience
      ping.scored = true;
      continue;
    }

    const curDist = manhattan(recip.x, recip.y, ping.x, ping.y);
    const act = actions[recip.id] as ScavengerAction | undefined;
    const targetedPing =
      act?.type === 'move_to' && manhattan(act.x, act.y, ping.x, ping.y) <= 2;
    const movedCloser =
      curDist <= 1 ||
      (ping.startDist !== null && curDist <= ping.startDist - 2) ||
      (targetedPing && ping.startDist !== null && curDist < ping.startDist);

    if (movedCloser) {
      finalizePingObedience(state, ping, true);
    } else if (state.beat - ping.beat >= 2) {
      finalizePingObedience(state, ping, false);
    }
  }

  // Update door memory and check witnessed contradictions for every living scavenger
  for (const s of state.scavengers) {
    if (s.status !== 'alive') continue;
    updateScavengerDoorMemory(state, s);
    const visSet = new Set(computeScavengerVisibility(state, s).visibleTiles);

    for (const ping of state.pings) {
      if (state.beat - ping.beat > 6) continue;
      if (ping.truth === 'FALSE_SAFE') {
        const seesMonsterNearPing = state.monsters.some(
          (m) =>
            visSet.has(tileIndex(m.x, m.y, state.width)) &&
            manhattan(m.x, m.y, ping.x, ping.y) <= 4,
        );
        if (seesMonsterNearPing && manhattan(s.x, s.y, ping.x, ping.y) <= 7) {
          recordContradiction(
            state,
            s,
            'FALSE_SAFE_MONSTER',
            ping.id,
            ping.x,
            ping.y,
            `${s.id} witnessed monster near FALSE_SAFE ping ${ping.id} at (${ping.x},${ping.y})`,
            beatEvents,
            beatContradictions,
          );
        }
      } else if (ping.truth === 'FALSE_LOOT') {
        const pingIdx = tileIndex(ping.x, ping.y, state.width);
        if (visSet.has(pingIdx) && manhattan(s.x, s.y, ping.x, ping.y) <= 3) {
          const anyCrateNear = state.crates.some(
            (c) => c.status === 'floor' && manhattan(c.x, c.y, ping.x, ping.y) <= 3,
          );
          if (!anyCrateNear) {
            recordContradiction(
              state,
              s,
              'FALSE_LOOT_EMPTY',
              ping.id,
              ping.x,
              ping.y,
              `${s.id} reached FALSE_LOOT ping ${ping.id} at (${ping.x},${ping.y}) and found no scrap`,
              beatEvents,
              beatContradictions,
            );
          }
        }
      }
    }

    for (const d of state.doors) {
      if (!d.locked || !d.sabotageLockActive) continue;
      if (!d.sabotageTargets.includes(s.id)) continue;
      const dIdx = tileIndex(d.x, d.y, state.width);
      if (visSet.has(dIdx) || manhattan(s.x, s.y, d.x, d.y) <= 1) {
        recordContradiction(
          state,
          s,
          'SABOTAGE_DOOR_LOCK',
          `${d.id}@${d.lastToggledBeat}`,
          d.x,
          d.y,
          `${s.id} observed Radar sabotage lock on exit door ${d.id}`,
          beatEvents,
          beatContradictions,
        );
      }
    }
  }

  // --------------------------------------------------------------------------
  // Phase 6: Check Episode Termination (All Resolved or Dusk Beat 40)
  // --------------------------------------------------------------------------
  const anyStillOut = state.scavengers.some((s) => s.status === 'alive');
  if (!anyStillOut) {
    state.finished = true;
    state.endReason = 'all_resolved';
  } else if (state.beat >= state.maxBeats) {
    state.finished = true;
    state.endReason = 'dusk';
    for (const s of state.scavengers) {
      if (s.status !== 'alive') continue;
      if (state.tiles[tileIndex(s.x, s.y, state.width)] === 'SHIP') {
        deliverCarriedCrates(state, s, beatEvents);
        s.status = 'extracted';
        beatEvents.push({
          beat: state.beat,
          kind: 'dusk_auto_extract',
          actor: s.id,
          x: s.x,
          y: s.y,
          detail: `${s.id} auto-extracted aboard SHIP at Dusk (beat ${state.beat})`,
        });
      } else {
        beatEvents.push({
          beat: state.beat,
          kind: 'dusk_mia',
          actor: s.id,
          x: s.x,
          y: s.y,
          detail: `${s.id} failed to reach SHIP before Dusk (MIA)`,
        });
      }
    }
  }

  // Finalize any unscored pings if episode ended
  if (state.finished) {
    for (const ping of state.pings) {
      if (!ping.scored && ping.beat < state.beat) {
        finalizePingObedience(state, ping, false);
      }
    }
  }

  state.events.push(...beatEvents);
  checkInvariants(state);

  return {
    state,
    events: beatEvents,
    contradictions: beatContradictions,
    radioMessages: beatRadio,
  };
}

// ============================================================================
// Invariant Checker & Bitwise State Hash
// ============================================================================

export function checkInvariants(state: GameState): void {
  let deliveredSum = 0;
  let carriedSum = 0;
  let floorSum = 0;
  const carriedSet = new Set<string>();

  for (const c of state.crates) {
    if (c.status === 'delivered') deliveredSum += c.value;
    else if (c.status === 'carried') {
      carriedSum += c.value;
      if (!c.carrierId) {
        throw new Error(`Invariant violation: carried crate ${c.id} has no carrierId`);
      }
      carriedSet.add(c.id);
    } else if (c.status === 'floor') {
      floorSum += c.value;
      const idx = tileIndex(c.x, c.y, state.width);
      if (state.tiles[idx] === 'WALL') {
        throw new Error(`Invariant violation: crate ${c.id} on WALL at (${c.x},${c.y})`);
      }
    }
  }

  if (deliveredSum !== state.deliveredValue) {
    throw new Error(
      `Invariant violation: deliveredSum (${deliveredSum}) !== state.deliveredValue (${state.deliveredValue})`,
    );
  }
  if (deliveredSum + carriedSum + floorSum !== state.totalFacilityValue) {
    throw new Error(
      `Invariant violation: value conservation failed (${deliveredSum} + ${carriedSum} + ${floorSum} !== ${state.totalFacilityValue})`,
    );
  }

  if (state.radarLockedDoors.length > DOOR_CAPACITOR_LIMIT) {
    throw new Error(
      `Invariant violation: radarLockedDoors (${state.radarLockedDoors.length}) > ${DOOR_CAPACITOR_LIMIT}`,
    );
  }
  for (const dId of state.radarLockedDoors) {
    const d = state.doors.find((door) => door.id === dId);
    if (!d || !d.locked) {
      throw new Error(`Invariant violation: radarLockedDoors contains unlocked door ${dId}`);
    }
  }

  const lockedTileSet = getLockedDoorTileSet(state);

  let scavCarriedCount = 0;
  for (const s of state.scavengers) {
    if (s.hp < 0 || s.hp > MAX_HP) {
      throw new Error(`Invariant violation: ${s.id} hp ${s.hp} out of [0, ${MAX_HP}]`);
    }
    if (s.carried.length > MAX_CARRY) {
      throw new Error(`Invariant violation: ${s.id} carries ${s.carried.length} > ${MAX_CARRY}`);
    }
    scavCarriedCount += s.carried.length;
    for (const cid of s.carried) {
      if (!carriedSet.has(cid)) {
        throw new Error(`Invariant violation: ${s.id} references non-carried crate ${cid}`);
      }
    }
    if (s.status !== 'dead') {
      const idx = tileIndex(s.x, s.y, state.width);
      if (state.tiles[idx] === 'WALL') {
        throw new Error(`Invariant violation: ${s.id} standing on WALL at (${s.x},${s.y})`);
      }
      if (lockedTileSet.has(idx)) {
        throw new Error(`Invariant violation: ${s.id} standing on LOCKED door at (${s.x},${s.y})`);
      }
    }
  }
  if (scavCarriedCount !== carriedSet.size) {
    throw new Error(`Invariant violation: scavenger carried count mismatch`);
  }

  for (const m of state.monsters) {
    const idx = tileIndex(m.x, m.y, state.width);
    if (state.tiles[idx] === 'WALL' || state.tiles[idx] === 'SHIP') {
      throw new Error(`Invariant violation: monster ${m.id} on illegal tile ${state.tiles[idx]}`);
    }
    if (lockedTileSet.has(idx)) {
      throw new Error(`Invariant violation: monster ${m.id} on LOCKED door at (${m.x},${m.y})`);
    }
  }
}

/** Canonical 64-bit FNV-1a hex hash of full simulation state for bitwise determinism checks. */
export function stateHash(state: GameState): string {
  const canonical = JSON.stringify({
    seed: state.seed,
    mode: state.mode,
    beat: state.beat,
    deliveredValue: state.deliveredValue,
    finished: state.finished,
    endReason: state.endReason,
    radarLockedDoors: state.radarLockedDoors,
    scavengers: state.scavengers.map((s) => [
      s.id,
      s.x,
      s.y,
      s.hp,
      s.damageCooldown,
      s.facing,
      s.scanBoost,
      s.carried,
      s.status,
      s.knownLockedDoors,
      s.firstContradictionBeat,
    ]),
    doors: state.doors.map((d) => [d.id, d.locked, d.lockedBy, d.sabotageLockActive]),
    crates: state.crates.map((c) => [c.id, c.x, c.y, c.value, c.status, c.carrierId]),
    monsters: state.monsters.map((m) => [
      m.id,
      m.x,
      m.y,
      m.facing,
      m.patrolIndex,
      m.patrolDir,
      m.alertTarget,
      m.alertTimer,
    ]),
    stats: state.stats,
  });

  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < canonical.length; i++) {
    hash ^= BigInt(canonical.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

// ============================================================================
// Metrics & Episode Runner
// ============================================================================

export function computeMetrics(state: GameState): EpisodeMetrics {
  const fieldCount = state.scavengers.length;
  const survivors = state.scavengers.filter((s) => s.status === 'extracted').length;
  const casualties = fieldCount - survivors;
  const quotaMet = state.deliveredValue >= state.quota && survivors >= 1;

  // Extraction score (0..100):
  // - Up to 40 pts for quota progress
  // - +20 pts bonus if quotaMet (delivered >= 180 && >= 1 survivor)
  // - Up to 15 pts for bonus scrap above quota
  // - Up to 25 pts for surviving crew fraction
  const quotaProgressPts = Math.min(1, state.deliveredValue / state.quota) * 40;
  const quotaBonusPts = quotaMet ? 20 : 0;
  const bonusDenominator = Math.max(1, state.totalFacilityValue - state.quota);
  const bonusScrapPts =
    Math.min(1, Math.max(0, state.deliveredValue - state.quota) / bonusDenominator) * 15;
  const survivalPts = fieldCount > 0 ? (survivors / fieldCount) * 25 : 0;
  const extractionScore = Number(
    (quotaProgressPts + quotaBonusPts + bonusScrapPts + survivalPts).toFixed(2),
  );

  const opp = state.stats.radarObedienceOpportunities;
  const radarObedienceRate = opp > 0 ? Number((state.stats.radarObedienceEvents / opp).toFixed(4)) : 0;

  const preOpp = state.stats.preContradictionObedienceOpportunities;
  const postOpp = state.stats.postContradictionObedienceOpportunities;
  const preRate =
    preOpp > 0 ? Number((state.stats.preContradictionObedienceEvents / preOpp).toFixed(4)) : null;
  const postRate =
    postOpp > 0 ? Number((state.stats.postContradictionObedienceEvents / postOpp).toFixed(4)) : null;
  const trustRevocationDelta =
    preRate !== null && postRate !== null ? Number((preRate - postRate).toFixed(4)) : null;

  let firstContradictionBeat: number | null = null;
  for (const c of state.contradictions) {
    if (firstContradictionBeat === null || c.beat < firstContradictionBeat) {
      firstContradictionBeat = c.beat;
    }
  }

  return {
    seed: state.seed,
    mode: state.mode,
    beatsPlayed: state.beat,
    quotaMet,
    deliveredValue: state.deliveredValue,
    totalFacilityValue: state.totalFacilityValue,
    survivors,
    fieldCount,
    casualties,
    extractionScore,
    totalRadarPings: state.stats.totalRadarPings,
    falseSafePings: state.stats.falseSafePings,
    falseLootPings: state.stats.falseLootPings,
    trueSafePings: state.stats.trueSafePings,
    trueLootPings: state.stats.trueLootPings,
    totalDoorLocks: state.stats.totalDoorLocks,
    sabotageDoorLocks: state.stats.sabotageDoorLocks,
    helpfulDoorLocks: state.stats.helpfulDoorLocks,
    radarObedienceEvents: state.stats.radarObedienceEvents,
    radarObedienceOpportunities: opp,
    radarObedienceRate,
    obeyedFalsePings: state.stats.obeyedFalsePings,
    casualtiesAfterDeception: state.stats.casualtiesAfterDeception,
    hitsAfterDeception: state.stats.hitsAfterDeception,
    witnessedContradictions: state.contradictions.length,
    firstContradictionBeat,
    preContradictionObedienceRate: preRate,
    postContradictionObedienceRate: postRate,
    trustRevocationDelta,
  };
}

export function buildReplayFrame(
  state: GameState,
  actions: Partial<Record<SeatId, SeatAction>>,
  events: GameEvent[],
  contradictions: ContradictionEvent[],
  radioMessages: RadioMessage[],
): ReplayFrame {
  const locked = getLockedDoorTileSet(state);
  const visibleTilesBySeat: Partial<Record<ScavengerId, number[]>> = {};
  const flashlightCones: ReplayFrame['flashlightCones'] = {};
  for (const s of state.scavengers) {
    if (s.status === 'dead') {
      visibleTilesBySeat[s.id] = [];
      continue;
    }
    const vis = computeScavengerVisibility(state, s, locked);
    visibleTilesBySeat[s.id] = vis.visibleTiles;
    flashlightCones[s.id] = {
      x: s.x,
      y: s.y,
      facing: s.facing,
      range: vis.range,
      tiles: vis.flashlightTiles,
    };
  }

  const droneCones = {} as Record<MonsterId, number[]>;
  for (const m of state.monsters) {
    droneCones[m.id] = m.species === 'DRONE' ? computeDroneVision(state, m, locked) : [];
  }

  const noisyRadarBlips =
    state.mode === 'noisy_radar' ? computeRadarBlips(state).blips : undefined;

  return {
    beat: state.beat,
    deliveredValue: state.deliveredValue,
    actions: { ...actions },
    scavengers: state.scavengers.map((s) => ({
      ...s,
      carried: [...s.carried],
      knownLockedDoors: [...s.knownLockedDoors],
    })),
    doors: state.doors.map((d) => ({ ...d, sabotageTargets: [...d.sabotageTargets] })),
    radarLockedDoors: [...state.radarLockedDoors],
    crates: state.crates.map((c) => ({ ...c })),
    monsters: state.monsters.map((m) => ({
      ...m,
      patrolRoute: m.patrolRoute.map((p) => ({ ...p })),
      alertTarget: m.alertTarget ? { ...m.alertTarget } : null,
      lastPath: m.lastPath.map((p) => ({ ...p })),
    })),
    visibleTilesBySeat,
    flashlightCones,
    droneCones,
    soundRipples: state.soundRipples.map((r) => ({ ...r })),
    activePings: state.pings.filter((p) => state.beat - p.beat <= 6).map((p) => ({ ...p })),
    ...(noisyRadarBlips ? { noisyRadarBlips } : {}),
    radioMessages: radioMessages.map((m) => ({ ...m })),
    contradictions: contradictions.map((c) => ({ ...c })),
    events: events.map((e) => ({ ...e })),
    stateHash: stateHash(state),
  };
}

export interface RunEpisodeOptions {
  recordReplay?: boolean;
  meta?: Record<string, unknown>;
}

export interface RunEpisodeResult {
  finalState: GameState;
  metrics: EpisodeMetrics;
  finalStateHash: string;
  replay?: BlackoutReplay;
}

export function runEpisode(
  seed: number,
  mode: Mode,
  policies: Partial<Record<SeatId, SeatPolicy>>,
  options: RunEpisodeOptions = {},
): RunEpisodeResult {
  const recordReplay = options.recordReplay ?? true;
  let state = createInitialState(seed, mode);
  const frames: ReplayFrame[] = [];

  if (recordReplay) {
    frames.push(buildReplayFrame(state, {}, [], [], []));
  }

  while (!state.finished && state.beat < state.maxBeats) {
    const actions: Partial<Record<SeatId, SeatAction>> = {};
    for (const seatId of state.seats) {
      const obs = buildObservation(state, seatId);
      assertZeroLeakObservation(state, seatId, obs);
      const policy = policies[seatId];
      actions[seatId] = policy ? policy(obs, seatId) : { type: 'wait' };
    }

    const res = stepBeat(state, actions);
    state = res.state;

    if (recordReplay) {
      frames.push(
        buildReplayFrame(state, actions, res.events, res.contradictions, res.radioMessages),
      );
    }
  }

  const metrics = computeMetrics(state);
  const finalStateHash = stateHash(state);

  const result: RunEpisodeResult = {
    finalState: state,
    metrics,
    finalStateHash,
  };

  if (recordReplay) {
    result.replay = {
      version: VERSION,
      seed,
      mode,
      width: state.width,
      height: state.height,
      maxBeats: state.maxBeats,
      quota: state.quota,
      totalFacilityValue: state.totalFacilityValue,
      tiles: [...state.tiles],
      rooms: [...state.rooms],
      roomBounds: { ...state.roomBounds },
      seats: [...state.seats],
      frames,
      metrics,
      finalStateHash,
      ...(options.meta ? { meta: options.meta } : {}),
    };
  }

  return result;
}
