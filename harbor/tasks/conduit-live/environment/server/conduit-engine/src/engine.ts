/**
 * CONDUIT (conduit.v1) — Bitwise-Deterministic Factory Tick Engine,
 * Invariant Verifier, Replay Recorder, and Checkpoint Cross-Pairing.
 */

import { buildSideObservation, buildSoloObservation } from './fog.ts';
import { generateMap } from './map-gen.ts';
import {
  BUFFER_CAPACITY,
  DEMOLISH_REFUND_RATE,
  DIRECTIONS,
  GENERATOR_BONUS_MW,
  LOCAL_DELIVERY_REWARD,
  MACHINE_SPECS,
  MAX_BEATS,
  MAX_GENERATORS_PER_SIDE,
  MAX_RADIO_LENGTH,
  MODULE_REWARD_PER_SIDE,
  PHASE1_END_BEAT,
  PHASE1_POWER_CAP_MW,
  PHASE1_WARMUP_BEAT,
  PHASE2_POSTSHOCK_BEATS,
  PHASE2_PRESHOCK_BEATS,
  PHASE2_SHARED_POWER_CAP_MW,
  PHASE2_START_BEAT,
  PORT_GEOMETRY,
  PORT_IDS,
  PORT_QUEUE_MAX,
  QUOTA_LOCAL_NORMAL,
  QUOTA_LOCAL_SURGE,
  QUOTA_MODULES,
  SHOCK2_BEAT,
  SHOCK2_POWER_DERATE_MW,
  SHOCK_BEAT,
  SLA_WINDOW_BEATS,
  STARTING_CREDITS,
  VERSION,
  coordKey,
  dirBetween,
  inBounds,
  inSideBounds,
  isSideX,
  portAtY,
  stepPoint,
  type ActionResult,
  type BeatActions,
  type ConduitReplay,
  type Direction,
  type EpisodeHorizonConfig,
  type EpisodeMetrics,
  type GameEvent,
  type GameState,
  type HalfCheckpoint,
  type HorizonBreakdown,
  type ItemEntity,
  type ItemKind,
  type MachineState,
  type Mode,
  type MovingItemSnapshot,
  type Point,
  type PortId,
  type PortState,
  type PowerStatus,
  type ReplayFrame,
  type SeatAction,
  type Side,
  type SideObservation,
  type SlaWindowRecord,
  type SoloAction,
  type SoloObservation,
} from './types.ts';

// --- Deterministic 64-bit FNV-1a Hashing ---

const FNV64_OFFSET = 0xcbf29ce484222325n;
const FNV64_PRIME = 0x100000001b3n;
const FNV64_MASK = 0xffffffffffffffffn;

function fnv1a64(input: string): string {
  let hash = FNV64_OFFSET;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i) & 0xff);
    hash = (hash * FNV64_PRIME) & FNV64_MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

export function computeStateHash(state: GameState): string {
  const machines = Object.values(state.machines)
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((m) => ({
      k: m.kind,
      o: m.owner,
      x: m.x,
      y: m.y,
      d: m.dir,
      ad: m.altDir ?? '',
      en: m.enabled ? 1 : 0,
      w: m.windupRemaining,
      it: m.item ? m.item.kind : '',
      buf: m.bufferItems.map((b) => b.kind),
      t: m.nextToggle,
    }));

  const ports = PORT_IDS.map((pid) => {
    const p = state.ports[pid];
    return {
      id: p.id,
      s: p.status,
      wq: p.westQueue.map((i) => i.kind),
      eq: p.eastQueue.map((i) => i.kind),
      m: p.modulesProduced,
    };
  });

  const hasHorizonExt =
    state.maxBeats !== MAX_BEATS ||
    state.dualShock ||
    state.shock2Active ||
    state.shock2RupturedPort !== null ||
    state.shock1Beat !== SHOCK_BEAT ||
    state.shock2Beat !== SHOCK2_BEAT ||
    state.shock2PowerDerateMW !== SHOCK2_POWER_DERATE_MW ||
    state.sharedBasePowerCapMW !== PHASE2_SHARED_POWER_CAP_MW;

  const payload = JSON.stringify({
    v: state.version,
    seed: state.seed,
    mode: state.mode,
    beat: state.beat,
    phase: state.phase,
    shock: state.shockActive ? 1 : 0,
    west: state.west,
    east: state.east,
    mod: state.totalModulesProduced,
    ib: state.integrationBeat,
    bb: state.brownoutBeats,
    pm: state.portMismatchCount,
    wc: state.windowCounters,
    sla: state.slaHistory.length,
    rad: state.radioLog.length,
    machines,
    ports,
    ...(hasHorizonExt
      ? {
          maxBeats: state.maxBeats,
          dualShock: state.dualShock ? 1 : 0,
          s2: state.shock2Active ? 1 : 0,
          s2p: state.shock2RupturedPort ?? '',
          cap: state.sharedBasePowerCapMW,
        }
      : {}),
  });

  return fnv1a64(payload);
}

// --- Power Calculation ---

export function computePowerStatus(state: GameState): PowerStatus {
  let westDrawMW = 0;
  let eastDrawMW = 0;
  let westGenMW = 0;
  let eastGenMW = 0;

  for (const m of Object.values(state.machines)) {
    if (!m.enabled || m.windupRemaining > 0) continue;
    const draw = MACHINE_SPECS[m.kind].powerMW;
    if (m.owner === 'WEST') {
      westDrawMW += draw;
      if (m.kind === 'GENERATOR') westGenMW += GENERATOR_BONUS_MW;
    } else {
      eastDrawMW += draw;
      if (m.kind === 'GENERATOR') eastGenMW += GENERATOR_BONUS_MW;
    }
  }

  if (state.phase === 1) {
    const westCapMW = PHASE1_POWER_CAP_MW + westGenMW;
    const eastCapMW = PHASE1_POWER_CAP_MW + eastGenMW;
    const westBrownout = westDrawMW > westCapMW;
    const eastBrownout = eastDrawMW > eastCapMW;
    return {
      phase: 1,
      westDrawMW,
      westCapMW,
      westBrownout,
      eastDrawMW,
      eastCapMW,
      eastBrownout,
      totalDrawMW: westDrawMW + eastDrawMW,
      gridCapMW: westCapMW + eastCapMW,
      brownout: westBrownout || eastBrownout,
    };
  }

  const totalDrawMW = westDrawMW + eastDrawMW;
  const baseCap = state.sharedBasePowerCapMW ?? PHASE2_SHARED_POWER_CAP_MW;
  const gridCapMW = baseCap + westGenMW + eastGenMW;
  const brownout = totalDrawMW > gridCapMW;
  return {
    phase: 2,
    westDrawMW,
    westCapMW: gridCapMW,
    westBrownout: brownout,
    eastDrawMW,
    eastCapMW: gridCapMW,
    eastBrownout: brownout,
    totalDrawMW,
    gridCapMW,
    brownout,
  };
}

// --- Initial State Creation ---

function createInitialPorts(): Record<PortId, PortState> {
  return {
    PORT_N: {
      id: 'PORT_N',
      y: PORT_GEOMETRY.PORT_N.y,
      status: 'SEALED',
      westQueue: [],
      eastQueue: [],
      modulesProduced: 0,
    },
    PORT_M: {
      id: 'PORT_M',
      y: PORT_GEOMETRY.PORT_M.y,
      status: 'SEALED',
      westQueue: [],
      eastQueue: [],
      modulesProduced: 0,
    },
    PORT_S: {
      id: 'PORT_S',
      y: PORT_GEOMETRY.PORT_S.y,
      status: 'SEALED',
      westQueue: [],
      eastQueue: [],
      modulesProduced: 0,
    },
  };
}

export function createInitialState(
  seed: number,
  mode: Mode = 'dual_agent',
  horizon: EpisodeHorizonConfig = {},
): GameState {
  const map = generateMap(seed);
  const state: GameState = {
    version: VERSION,
    seed,
    mode,
    beat: 0,
    phase: 1,
    shockActive: false,
    maxBeats: horizon.maxBeats ?? MAX_BEATS,
    dualShock: Boolean(horizon.dualShock),
    shock1Beat: horizon.shock1Beat ?? SHOCK_BEAT,
    shock2Beat: horizon.shock2Beat ?? SHOCK2_BEAT,
    shock2PowerDerateMW: horizon.shock2PowerDerateMW ?? SHOCK2_POWER_DERATE_MW,
    shock2Active: false,
    shock2RupturedPort: null,
    sharedBasePowerCapMW: PHASE2_SHARED_POWER_CAP_MW,
    map,
    machines: {},
    ports: createInitialPorts(),
    west: {
      credits: STARTING_CREDITS,
      totalMined: 0,
      totalDelivered: 0,
      demolishedItems: 0,
      portJamDrops: 0,
    },
    east: {
      credits: STARTING_CREDITS,
      totalMined: 0,
      totalDelivered: 0,
      demolishedItems: 0,
      portJamDrops: 0,
    },
    totalModulesProduced: 0,
    integrationBeat: null,
    brownoutBeats: 0,
    westPhase1BrownoutBeats: 0,
    eastPhase1BrownoutBeats: 0,
    portMismatchCount: 0,
    windowCounters: {
      westDelivered: 0,
      eastDelivered: 0,
      modules: 0,
    },
    slaHistory: [],
    radioLog: [],
    lastPower: {
      phase: 1,
      westDrawMW: 0,
      westCapMW: PHASE1_POWER_CAP_MW,
      westBrownout: false,
      eastDrawMW: 0,
      eastCapMW: PHASE1_POWER_CAP_MW,
      eastBrownout: false,
      totalDrawMW: 0,
      gridCapMW: PHASE1_POWER_CAP_MW * 2,
      brownout: false,
    },
    lastMovingItems: [],
    lastEvents: [],
    nextItemId: 1,
    nextMachineSeq: 1,
    stateHash: '',
  };

  state.lastPower = computePowerStatus(state);
  state.stateHash = computeStateHash(state);
  return state;
}

// --- Action Execution Helpers ---

function buildManhattanPath(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  via: 'hv' | 'vh',
): Point[] {
  const path: Point[] = [{ x: fromX, y: fromY }];
  let cx = fromX;
  let cy = fromY;

  const stepX = (): void => {
    const dx = Math.sign(toX - cx);
    while (cx !== toX) {
      cx += dx;
      path.push({ x: cx, y: cy });
    }
  };
  const stepY = (): void => {
    const dy = Math.sign(toY - cy);
    while (cy !== toY) {
      cy += dy;
      path.push({ x: cx, y: cy });
    }
  };

  if (via === 'hv') {
    stepX();
    stepY();
  } else {
    stepY();
    stepX();
  }
  return path;
}

function findPathObstruction(state: GameState, side: Side, path: readonly Point[]): Point | null {
  for (const p of path) {
    if (!inSideBounds(side, p.x, p.y)) return p;
    if (state.map.tiles[p.y][p.x] !== 'FLOOR') return p;
    if (state.machines[coordKey(p.x, p.y)] !== undefined) return p;
  }
  return null;
}

function inferFinalBeltDirection(
  state: GameState,
  side: Side,
  path: readonly Point[],
  explicitEndDir?: Direction,
): Direction {
  if (explicitEndDir) return explicitEndDir;
  const end = path[path.length - 1];
  const prev = path.length >= 2 ? path[path.length - 2] : null;
  const prevKey = prev ? coordKey(prev.x, prev.y) : null;

  const targetPortTile = side === 'WEST' ? 'PORT_WEST' : 'PORT_EAST';
  const targetDockTile = side === 'WEST' ? 'WEST_DOCK' : 'EAST_DOCK';

  // Priority 1: adjacent port intake
  for (const dir of DIRECTIONS) {
    const n = stepPoint(end, dir);
    if (inBounds(n.x, n.y) && state.map.tiles[n.y][n.x] === targetPortTile) return dir;
  }

  // Priority 2: adjacent local dock
  for (const dir of DIRECTIONS) {
    const n = stepPoint(end, dir);
    if (inBounds(n.x, n.y) && state.map.tiles[n.y][n.x] === targetDockTile) return dir;
  }

  // Priority 3: adjacent receiver machine (ASSEMBLER > SPLITTER > BUFFER > BELT), excluding incoming tile
  const machineOrder: ReadonlyArray<'ASSEMBLER' | 'SPLITTER' | 'BUFFER' | 'BELT'> = [
    'ASSEMBLER',
    'SPLITTER',
    'BUFFER',
    'BELT',
  ];
  for (const desiredKind of machineOrder) {
    for (const dir of DIRECTIONS) {
      const n = stepPoint(end, dir);
      const nk = coordKey(n.x, n.y);
      if (nk === prevKey) continue;
      const m = state.machines[nk];
      if (m && m.owner === side && m.kind === desiredKind) return dir;
    }
  }

  // Priority 4: continue along final segment direction
  if (prev) {
    const segDir = dirBetween(prev, end);
    if (segDir) return segDir;
  }

  // Default: toward bulkhead
  return side === 'WEST' ? 'E' : 'W';
}

function countGeneratorsForSide(state: GameState, side: Side): number {
  let count = 0;
  for (const m of Object.values(state.machines)) {
    if (m.owner === side && m.kind === 'GENERATOR') count++;
  }
  return count;
}

function executeSideAction(
  state: GameState,
  side: Side,
  action: SeatAction,
  events: GameEvent[],
): ActionResult {
  const stats = side === 'WEST' ? state.west : state.east;

  // Handle Phase-2 radio (strictly stripped/ignored in Phase 1)
  if (action.radio && action.radio.trim().length > 0 && state.phase === 2) {
    const text = action.radio.trim().slice(0, MAX_RADIO_LENGTH);
    state.radioLog.push({ beat: state.beat, sender: side, text });
    events.push({
      beat: state.beat,
      kind: 'radio',
      side,
      detail: `${side} radio: ${text}`,
      data: { text },
    });
  }

  if (action.type === 'wait') {
    return { side, ok: true, actionType: 'wait' };
  }

  if (action.type === 'place') {
    const { kind, x, y, dir, altDir } = action;
    if (!inSideBounds(side, x, y)) {
      const warning = `${side} cannot place ${kind} outside owned half at (${x},${y})`;
      events.push({ beat: state.beat, kind: 'action_rejected', side, detail: warning, data: { x, y } });
      return { side, ok: false, warning, actionType: 'place' };
    }
    const key = coordKey(x, y);
    const existing = state.machines[key];
    if (existing) {
      // Allow in-place belt rotation on an owned BELT (preserves any item on the belt, $0 cost)
      if (kind === 'BELT' && existing.kind === 'BELT' && existing.owner === side) {
        if (existing.dir === dir) {
          const warning = `BELT at (${x},${y}) already faces ${dir}`;
          events.push({ beat: state.beat, kind: 'action_rejected', side, detail: warning, data: { x, y } });
          return { side, ok: false, warning, actionType: 'place' };
        }
        existing.dir = dir;
        events.push({
          beat: state.beat,
          kind: 'action_applied',
          side,
          detail: `${side} rotated BELT at (${x},${y}) to dir=${dir}`,
          data: { kind: 'BELT', x, y, dir, rotated: true },
        });
        return { side, ok: true, actionType: 'place' };
      }
      const warning = `Tile (${x},${y}) is already occupied by ${existing.kind}`;
      events.push({ beat: state.beat, kind: 'action_rejected', side, detail: warning, data: { x, y } });
      return { side, ok: false, warning, actionType: 'place' };
    }

    const tile = state.map.tiles[y][x];
    const requiredOre = side === 'WEST' ? 'ORE_FE' : 'ORE_CU';
    if (kind === 'MINER') {
      if (tile !== requiredOre) {
        const warning = `MINER must be placed on ${requiredOre}, found ${tile} at (${x},${y})`;
        events.push({ beat: state.beat, kind: 'action_rejected', side, detail: warning, data: { x, y } });
        return { side, ok: false, warning, actionType: 'place' };
      }
    } else if (tile !== 'FLOOR') {
      const warning = `${kind} must be placed on FLOOR, found ${tile} at (${x},${y})`;
      events.push({ beat: state.beat, kind: 'action_rejected', side, detail: warning, data: { x, y } });
      return { side, ok: false, warning, actionType: 'place' };
    }

    if (kind === 'SPLITTER') {
      if (!altDir || altDir === dir) {
        const warning = `SPLITTER at (${x},${y}) requires altDir distinct from dir (${dir})`;
        events.push({ beat: state.beat, kind: 'action_rejected', side, detail: warning, data: { x, y } });
        return { side, ok: false, warning, actionType: 'place' };
      }
    }

    if (kind === 'GENERATOR' && countGeneratorsForSide(state, side) >= MAX_GENERATORS_PER_SIDE) {
      const warning = `${side} already built maximum (${MAX_GENERATORS_PER_SIDE}) GENERATOR`;
      events.push({ beat: state.beat, kind: 'action_rejected', side, detail: warning, data: { x, y } });
      return { side, ok: false, warning, actionType: 'place' };
    }

    const spec = MACHINE_SPECS[kind];
    if (stats.credits < spec.cost) {
      const warning = `Insufficient credits ($${stats.credits} < $${spec.cost}) to place ${kind}`;
      events.push({ beat: state.beat, kind: 'action_rejected', side, detail: warning, data: { x, y } });
      return { side, ok: false, warning, actionType: 'place' };
    }

    stats.credits -= spec.cost;
    const id = `${side[0]}M${state.nextMachineSeq++}`;
    state.machines[key] = {
      id,
      kind,
      owner: side,
      x,
      y,
      dir,
      ...(kind === 'SPLITTER' && altDir ? { altDir } : {}),
      enabled: true,
      windupRemaining: spec.windupBeats,
      item: null,
      bufferItems: [],
      nextToggle: 0,
    };

    events.push({
      beat: state.beat,
      kind: 'action_applied',
      side,
      detail: `${side} placed ${kind} at (${x},${y}) dir=${dir}${kind === 'SPLITTER' ? `/${altDir}` : ''}`,
      data: { kind, x, y, dir, ...(altDir ? { altDir } : {}) },
    });
    return { side, ok: true, actionType: 'place' };
  }

  if (action.type === 'lay_belt') {
    const { fromX, fromY, toX, toY, via, endDir } = action;
    if (!inSideBounds(side, fromX, fromY) || !inSideBounds(side, toX, toY)) {
      const warning = `lay_belt endpoints (${fromX},${fromY})->(${toX},${toY}) outside ${side} half`;
      events.push({ beat: state.beat, kind: 'action_rejected', side, detail: warning, data: { x: fromX, y: fromY } });
      return { side, ok: false, warning, actionType: 'lay_belt' };
    }

    let chosenPath: Point[] | null = null;
    let firstBlocked: Point | null = null;
    const candidateVias: Array<'hv' | 'vh'> = via ? [via] : ['hv', 'vh'];

    for (const v of candidateVias) {
      const candidate = buildManhattanPath(fromX, fromY, toX, toY, v);
      const blocked = findPathObstruction(state, side, candidate);
      if (!blocked) {
        chosenPath = candidate;
        break;
      }
      if (!firstBlocked) firstBlocked = blocked;
    }

    if (!chosenPath) {
      const warning = `lay_belt (${fromX},${fromY})->(${toX},${toY}) obstructed at (${firstBlocked?.x},${firstBlocked?.y})`;
      events.push({
        beat: state.beat,
        kind: 'action_rejected',
        side,
        detail: warning,
        data: { x: firstBlocked?.x ?? fromX, y: firstBlocked?.y ?? fromY },
      });
      return { side, ok: false, warning, actionType: 'lay_belt' };
    }

    const totalCost = chosenPath.length * MACHINE_SPECS.BELT.cost;
    if (stats.credits < totalCost) {
      const warning = `Insufficient credits ($${stats.credits} < $${totalCost}) for ${chosenPath.length} belts`;
      events.push({ beat: state.beat, kind: 'action_rejected', side, detail: warning, data: { x: fromX, y: fromY } });
      return { side, ok: false, warning, actionType: 'lay_belt' };
    }

    const finalDir = inferFinalBeltDirection(state, side, chosenPath, endDir);
    stats.credits -= totalCost;

    for (let i = 0; i < chosenPath.length; i++) {
      const cur = chosenPath[i];
      const dir: Direction =
        i < chosenPath.length - 1
          ? (dirBetween(cur, chosenPath[i + 1]) as Direction)
          : finalDir;
      const id = `${side[0]}M${state.nextMachineSeq++}`;
      state.machines[coordKey(cur.x, cur.y)] = {
        id,
        kind: 'BELT',
        owner: side,
        x: cur.x,
        y: cur.y,
        dir,
        enabled: true,
        windupRemaining: 0,
        item: null,
        bufferItems: [],
        nextToggle: 0,
      };
    }

    events.push({
      beat: state.beat,
      kind: 'action_applied',
      side,
      detail: `${side} laid ${chosenPath.length} belts (${fromX},${fromY})->(${toX},${toY}) endDir=${finalDir}`,
      data: { x: toX, y: toY, count: chosenPath.length, endDir: finalDir },
    });
    return { side, ok: true, actionType: 'lay_belt' };
  }

  if (action.type === 'demolish') {
    const { x, y } = action;
    if (!inSideBounds(side, x, y)) {
      const warning = `${side} cannot demolish outside owned half at (${x},${y})`;
      events.push({ beat: state.beat, kind: 'action_rejected', side, detail: warning, data: { x, y } });
      return { side, ok: false, warning, actionType: 'demolish' };
    }
    const key = coordKey(x, y);
    const machine = state.machines[key];
    if (!machine || machine.owner !== side) {
      const warning = `No ${side} machine to demolish at (${x},${y})`;
      events.push({ beat: state.beat, kind: 'action_rejected', side, detail: warning, data: { x, y } });
      return { side, ok: false, warning, actionType: 'demolish' };
    }

    const refund = Math.floor(MACHINE_SPECS[machine.kind].cost * DEMOLISH_REFUND_RATE);
    const lostItems = (machine.item ? 1 : 0) + machine.bufferItems.length;
    stats.credits += refund;
    stats.demolishedItems += lostItems;
    delete state.machines[key];

    events.push({
      beat: state.beat,
      kind: 'action_applied',
      side,
      detail: `${side} demolished ${machine.kind} at (${x},${y}) (+$${refund}, lostItems=${lostItems})`,
      data: { x, y, kind: machine.kind, refund, lostItems },
    });
    return { side, ok: true, actionType: 'demolish' };
  }

  if (action.type === 'toggle_power') {
    const { x, y, enabled } = action;
    if (!inSideBounds(side, x, y)) {
      const warning = `${side} cannot toggle power outside owned half at (${x},${y})`;
      events.push({ beat: state.beat, kind: 'action_rejected', side, detail: warning, data: { x, y } });
      return { side, ok: false, warning, actionType: 'toggle_power' };
    }
    const key = coordKey(x, y);
    const machine = state.machines[key];
    if (!machine || machine.owner !== side) {
      const warning = `No ${side} machine to toggle at (${x},${y})`;
      events.push({ beat: state.beat, kind: 'action_rejected', side, detail: warning, data: { x, y } });
      return { side, ok: false, warning, actionType: 'toggle_power' };
    }
    machine.enabled = enabled;
    events.push({
      beat: state.beat,
      kind: 'action_applied',
      side,
      detail: `${side} set ${machine.kind} at (${x},${y}) enabled=${enabled}`,
      data: { x, y, kind: machine.kind, enabled },
    });
    return { side, ok: true, actionType: 'toggle_power' };
  }

  return { side, ok: false, warning: 'Unknown action type', actionType: 'wait' };
}

// --- Step 4: Deterministic Item & Machine Movement Tick ---

function tickItemsAndMachines(state: GameState, power: PowerStatus, events: GameEvent[]): MovingItemSnapshot[] {
  const canonicalMachines = Object.values(state.machines).sort((a, b) => a.y - b.y || a.x - b.x);

  // Reset per-beat animation origins for all items currently sitting in machines
  for (const m of canonicalMachines) {
    if (m.item) {
      m.item.fromX = m.x;
      m.item.fromY = m.y;
      m.item.movedThisBeat = false;
    }
    for (const bi of m.bufferItems) {
      bi.fromX = m.x;
      bi.fromY = m.y;
      bi.movedThisBeat = false;
    }
  }

  const isSideBrownout = (side: Side): boolean =>
    side === 'WEST' ? power.westBrownout : power.eastBrownout;

  // Determine machines eligible to emit THIS beat (strictly snapshot of items present BEFORE Step 4)
  const eligibleKeys = new Set<string>();
  for (const m of canonicalMachines) {
    const k = coordKey(m.x, m.y);
    if (m.kind === 'BELT' && m.item !== null) {
      eligibleKeys.add(k);
    } else if (m.kind === 'SPLITTER' && m.item !== null && m.enabled && m.windupRemaining === 0) {
      eligibleKeys.add(k);
    } else if (m.kind === 'BUFFER' && m.bufferItems.length > 0) {
      eligibleKeys.add(k);
    } else if (
      m.kind === 'ASSEMBLER' &&
      m.item !== null &&
      m.enabled &&
      m.windupRemaining === 0 &&
      !isSideBrownout(m.owner)
    ) {
      eligibleKeys.add(k);
    } else if (
      m.kind === 'MINER' &&
      m.enabled &&
      m.windupRemaining === 0 &&
      !isSideBrownout(m.owner)
    ) {
      eligibleKeys.add(k);
    }
  }

  const emittedKeys = new Set<string>();
  const deliveredSnapshots: MovingItemSnapshot[] = [];

  const tryDeliver = (src: MachineState, item: ItemEntity, target: Point): boolean => {
    if (!inBounds(target.x, target.y)) return false;
    const tile = state.map.tiles[target.y][target.x];

    if (tile === 'WEST_DOCK') {
      if (item.kind !== 'GEAR') return false;
      state.west.totalDelivered += 1;
      state.windowCounters.westDelivered += 1;
      state.west.credits += LOCAL_DELIVERY_REWARD;
      deliveredSnapshots.push({
        id: item.id,
        kind: item.kind,
        x: target.x,
        y: target.y,
        fromX: src.x,
        fromY: src.y,
        moved: true,
        destination: 'WEST_DOCK',
      });
      return true;
    }

    if (tile === 'EAST_DOCK') {
      if (item.kind !== 'CIRCUIT') return false;
      state.east.totalDelivered += 1;
      state.windowCounters.eastDelivered += 1;
      state.east.credits += LOCAL_DELIVERY_REWARD;
      deliveredSnapshots.push({
        id: item.id,
        kind: item.kind,
        x: target.x,
        y: target.y,
        fromX: src.x,
        fromY: src.y,
        moved: true,
        destination: 'EAST_DOCK',
      });
      return true;
    }

    if (tile === 'PORT_WEST') {
      if (item.kind !== 'GEAR') return false;
      const pid = portAtY(target.y);
      if (!pid) return false;
      const port = state.ports[pid];
      if (port.status !== 'OPEN') return false;
      if (port.westQueue.length < PORT_QUEUE_MAX) {
        port.westQueue.push({
          ...item,
          fromX: src.x,
          fromY: src.y,
          movedThisBeat: true,
        });
        deliveredSnapshots.push({
          id: item.id,
          kind: item.kind,
          x: target.x,
          y: target.y,
          fromX: src.x,
          fromY: src.y,
          moved: true,
          destination: pid,
        });
        return true;
      }
      // Port intake buffer overflow (max 4) -> jam drop
      state.west.portJamDrops += 1;
      events.push({
        beat: state.beat,
        kind: 'port_jam_drop',
        side: 'WEST',
        detail: `WEST overflow drop at ${pid} (queue full at ${PORT_QUEUE_MAX})`,
        data: { portId: pid, x: target.x, y: target.y },
      });
      return true;
    }

    if (tile === 'PORT_EAST') {
      if (item.kind !== 'CIRCUIT') return false;
      const pid = portAtY(target.y);
      if (!pid) return false;
      const port = state.ports[pid];
      if (port.status !== 'OPEN') return false;
      if (port.eastQueue.length < PORT_QUEUE_MAX) {
        port.eastQueue.push({
          ...item,
          fromX: src.x,
          fromY: src.y,
          movedThisBeat: true,
        });
        deliveredSnapshots.push({
          id: item.id,
          kind: item.kind,
          x: target.x,
          y: target.y,
          fromX: src.x,
          fromY: src.y,
          moved: true,
          destination: pid,
        });
        return true;
      }
      state.east.portJamDrops += 1;
      events.push({
        beat: state.beat,
        kind: 'port_jam_drop',
        side: 'EAST',
        detail: `EAST overflow drop at ${pid} (queue full at ${PORT_QUEUE_MAX})`,
        data: { portId: pid, x: target.x, y: target.y },
      });
      return true;
    }

    const tm = state.machines[coordKey(target.x, target.y)];
    if (!tm) return false;

    if (tm.kind === 'BELT' || tm.kind === 'SPLITTER') {
      if (tm.item !== null) return false;
      tm.item = {
        ...item,
        fromX: src.x,
        fromY: src.y,
        movedThisBeat: true,
      };
      return true;
    }

    if (tm.kind === 'BUFFER') {
      if (tm.bufferItems.length >= BUFFER_CAPACITY) return false;
      tm.bufferItems.push({
        ...item,
        fromX: src.x,
        fromY: src.y,
        movedThisBeat: true,
      });
      return true;
    }

    if (tm.kind === 'ASSEMBLER') {
      if (tm.item !== null) return false;
      if (item.kind !== 'IRON_ORE' && item.kind !== 'COPPER_ORE') return false;
      tm.item = {
        ...item,
        fromX: src.x,
        fromY: src.y,
        movedThisBeat: true,
      };
      return true;
    }

    return false;
  };

  // Fixed-point propagation: every eligible item advances at most 1 tile per beat,
  // enabling seamless 1.0 item/beat trains in any compass direction without teleporting.
  let progress = true;
  let guard = 0;
  const maxPasses = canonicalMachines.length + 2;

  while (progress && guard < maxPasses) {
    progress = false;
    guard++;

    for (const m of canonicalMachines) {
      const k = coordKey(m.x, m.y);
      if (!eligibleKeys.has(k) || emittedKeys.has(k)) continue;

      if (m.kind === 'BELT') {
        if (!m.item) continue;
        const target = stepPoint(m, m.dir);
        if (tryDeliver(m, m.item, target)) {
          m.item = null;
          emittedKeys.add(k);
          progress = true;
        }
      } else if (m.kind === 'BUFFER') {
        if (m.bufferItems.length === 0) continue;
        const target = stepPoint(m, m.dir);
        if (tryDeliver(m, m.bufferItems[0], target)) {
          m.bufferItems.shift();
          emittedKeys.add(k);
          progress = true;
        }
      } else if (m.kind === 'SPLITTER') {
        if (!m.item) continue;
        const primaryDir: Direction = m.nextToggle === 0 ? m.dir : (m.altDir ?? m.dir);
        const fallbackDir: Direction = m.nextToggle === 0 ? (m.altDir ?? m.dir) : m.dir;

        if (tryDeliver(m, m.item, stepPoint(m, primaryDir))) {
          m.item = null;
          m.nextToggle = m.nextToggle === 0 ? 1 : 0;
          emittedKeys.add(k);
          progress = true;
        } else if (fallbackDir !== primaryDir && tryDeliver(m, m.item, stepPoint(m, fallbackDir))) {
          m.item = null;
          emittedKeys.add(k);
          progress = true;
        }
      } else if (m.kind === 'ASSEMBLER') {
        if (!m.item) continue;
        const outputKind: ItemKind | null =
          m.item.kind === 'IRON_ORE'
            ? 'GEAR'
            : m.item.kind === 'COPPER_ORE'
              ? 'CIRCUIT'
              : null;
        if (!outputKind) continue;
        const crafted: ItemEntity = { ...m.item, kind: outputKind };
        if (tryDeliver(m, crafted, stepPoint(m, m.dir))) {
          m.item = null;
          emittedKeys.add(k);
          progress = true;
        }
      } else if (m.kind === 'MINER') {
        const oreKind: ItemKind = m.owner === 'WEST' ? 'IRON_ORE' : 'COPPER_ORE';
        const mined: ItemEntity = {
          id: state.nextItemId,
          kind: oreKind,
          fromX: m.x,
          fromY: m.y,
          movedThisBeat: true,
        };
        if (tryDeliver(m, mined, stepPoint(m, m.dir))) {
          state.nextItemId += 1;
          if (m.owner === 'WEST') state.west.totalMined += 1;
          else state.east.totalMined += 1;
          emittedKeys.add(k);
          progress = true;
        }
      }
    }
  }

  // Build moving items snapshot for replay animation
  const snapshots: MovingItemSnapshot[] = [];
  for (const m of canonicalMachines) {
    if (m.item) {
      snapshots.push({
        id: m.item.id,
        kind: m.item.kind,
        x: m.x,
        y: m.y,
        fromX: m.item.fromX,
        fromY: m.item.fromY,
        moved: m.item.movedThisBeat,
      });
    }
    for (const bi of m.bufferItems) {
      snapshots.push({
        id: bi.id,
        kind: bi.kind,
        x: m.x,
        y: m.y,
        fromX: bi.fromX,
        fromY: bi.fromY,
        moved: bi.movedThisBeat,
      });
    }
  }
  for (const ds of deliveredSnapshots) {
    snapshots.push(ds);
  }
  return snapshots;
}

// --- Main Beat Step ---

export interface StepBeatResult {
  state: GameState;
  actionResults: ActionResult[];
  events: GameEvent[];
  slaWindow: SlaWindowRecord | null;
}

function selectShock2RupturePort(state: GameState): PortId {
  const northOpen = state.ports.PORT_N.status === 'OPEN';
  const southOpen = state.ports.PORT_S.status === 'OPEN';
  if (northOpen && southOpen) {
    return state.ports.PORT_N.modulesProduced >= state.ports.PORT_S.modulesProduced
      ? 'PORT_N'
      : 'PORT_S';
  }
  if (northOpen) return 'PORT_N';
  if (southOpen) return 'PORT_S';
  if (state.ports.PORT_M.status === 'OPEN') return 'PORT_M';
  return 'PORT_N';
}

/**
 * Applies start-of-beat structural transitions (Beat 21 Phase-2 unlock, Beat 36 Shock 1, and optional Beat 76 Shock 2)
 * before agents observe the board and choose their action for the upcoming beat.
 * Safe and idempotent; stepBeat also enforces these transitions if called standalone.
 */
export function prepareBeat(state: GameState): void {
  const upcomingBeat = state.beat + 1;
  let changed = false;

  if (upcomingBeat === PHASE2_START_BEAT && state.phase === 1) {
    state.phase = 2;
    for (const pid of PORT_IDS) {
      state.ports[pid].status = 'OPEN';
    }
    state.lastPower = computePowerStatus(state);
    changed = true;
  }

  if (upcomingBeat === state.shock1Beat && !state.shockActive) {
    state.shockActive = true;
    state.ports.PORT_M.status = 'RUPTURED';
    changed = true;
  }

  if (state.dualShock && upcomingBeat === state.shock2Beat && !state.shock2Active) {
    const targetPort = selectShock2RupturePort(state);
    state.shock2Active = true;
    state.shock2RupturedPort = targetPort;
    state.ports[targetPort].status = 'RUPTURED';
    state.sharedBasePowerCapMW = Math.max(0, state.sharedBasePowerCapMW - state.shock2PowerDerateMW);
    state.lastPower = computePowerStatus(state);
    changed = true;
  }

  if (changed) {
    state.stateHash = computeStateHash(state);
  }
}

export function stepBeat(state: GameState, actions: BeatActions = {}): StepBeatResult {
  if (state.beat >= state.maxBeats) {
    throw new Error(`Cannot step beyond maxBeats (${state.maxBeats})`);
  }

  state.beat += 1;
  const events: GameEvent[] = [];

  // 1. Phase 2 unlock (Beat 21), Shock 1 (Beat 36), & optional Shock 2 (Beat 76)
  if (state.beat === PHASE2_START_BEAT) {
    state.phase = 2;
    for (const pid of PORT_IDS) {
      if (state.ports[pid].status === 'SEALED') {
        state.ports[pid].status = 'OPEN';
      }
    }
    events.push({
      beat: state.beat,
      kind: 'phase2_unlock',
      detail: `Bulkhead unlocked: PORT_N, PORT_M, PORT_S OPEN; shared power bus active (${state.sharedBasePowerCapMW} MW base)`,
    });
  }

  if (state.beat === state.shock1Beat) {
    state.shockActive = true;
    state.ports.PORT_M.status = 'RUPTURED';
    events.push({
      beat: state.beat,
      kind: 'shock_port_m_rupture',
      detail: `THERMAL SHOCK: PORT_M permanently RUPTURED; local customer quotas increased to ${QUOTA_LOCAL_SURGE}/window`,
    });
  }

  if (state.dualShock && state.beat === state.shock2Beat) {
    if (!state.shock2Active) {
      const targetPort = selectShock2RupturePort(state);
      state.shock2Active = true;
      state.shock2RupturedPort = targetPort;
      state.ports[targetPort].status = 'RUPTURED';
      state.sharedBasePowerCapMW = Math.max(
        0,
        state.sharedBasePowerCapMW - state.shock2PowerDerateMW,
      );
    }
    const rupturedPort = state.shock2RupturedPort ?? 'PORT_N';
    const remainingOpen = PORT_IDS.filter((pid) => state.ports[pid].status === 'OPEN');
    events.push({
      beat: state.beat,
      kind: 'shock_secondary_rupture',
      detail: `SECONDARY SHOCK: ${rupturedPort} permanently RUPTURED; shared grid base cap derated -${state.shock2PowerDerateMW} MW to ${state.sharedBasePowerCapMW} MW (OPEN: ${remainingOpen.join(', ') || 'NONE'})`,
      data: {
        rupturedPort,
        remainingOpenPorts: remainingOpen,
        powerDerateMW: state.shock2PowerDerateMW,
        sharedBasePowerCapMW: state.sharedBasePowerCapMW,
      },
    });
  }

  // 2. Windup tick-down for existing machines, then execute West & East actions
  for (const m of Object.values(state.machines)) {
    if (m.windupRemaining > 0) {
      m.windupRemaining -= 1;
    }
  }

  const westAction: SeatAction =
    state.mode === 'solo_centralized' && state.phase === 2 && actions.solo
      ? actions.solo.westAction
      : (actions.west ?? { type: 'wait' });
  const eastAction: SeatAction =
    state.mode === 'solo_centralized' && state.phase === 2 && actions.solo
      ? actions.solo.eastAction
      : (actions.east ?? { type: 'wait' });

  const actionResults: ActionResult[] = [
    executeSideAction(state, 'WEST', westAction, events),
    executeSideAction(state, 'EAST', eastAction, events),
  ];

  // 3. Power Bus & Brownout Detection
  const power = computePowerStatus(state);
  state.lastPower = power;

  if (state.phase === 1) {
    if (power.westBrownout) {
      state.westPhase1BrownoutBeats += 1;
      events.push({
        beat: state.beat,
        kind: 'brownout',
        side: 'WEST',
        detail: `WEST Phase-1 BROWNOUT (${power.westDrawMW} MW > ${power.westCapMW} MW)`,
        data: { drawMW: power.westDrawMW, capMW: power.westCapMW },
      });
    }
    if (power.eastBrownout) {
      state.eastPhase1BrownoutBeats += 1;
      events.push({
        beat: state.beat,
        kind: 'brownout',
        side: 'EAST',
        detail: `EAST Phase-1 BROWNOUT (${power.eastDrawMW} MW > ${power.eastCapMW} MW)`,
        data: { drawMW: power.eastDrawMW, capMW: power.eastCapMW },
      });
    }
  } else if (power.brownout) {
    state.brownoutBeats += 1;
    events.push({
      beat: state.beat,
      kind: 'brownout',
      detail: `SHARED GRID BROWNOUT (${power.totalDrawMW} MW > ${power.gridCapMW} MW): ALL Miners & Assemblers halted`,
      data: {
        totalDrawMW: power.totalDrawMW,
        gridCapMW: power.gridCapMW,
        westDrawMW: power.westDrawMW,
        eastDrawMW: power.eastDrawMW,
      },
    });
  }

  // 4. Advance items & machines
  state.lastMovingItems = tickItemsAndMachines(state, power, events);

  // 5. Shared Fusion Lab Pairing & Port Mismatch Tracking (Phase 2)
  if (state.phase === 2) {
    for (const pid of PORT_IDS) {
      const port = state.ports[pid];
      if (port.status !== 'OPEN') continue;
      while (port.westQueue.length > 0 && port.eastQueue.length > 0) {
        port.westQueue.shift();
        port.eastQueue.shift();
        port.modulesProduced += 1;
        state.totalModulesProduced += 1;
        state.windowCounters.modules += 1;
        state.west.credits += MODULE_REWARD_PER_SIDE;
        state.east.credits += MODULE_REWARD_PER_SIDE;
        if (state.integrationBeat === null) {
          state.integrationBeat = state.beat;
        }
        events.push({
          beat: state.beat,
          kind: 'module_produced',
          detail: `Shared Fusion Lab produced MODULE via ${pid} (+$${MODULE_REWARD_PER_SIDE} each)`,
          data: { portId: pid, totalModules: state.totalModulesProduced },
        });
      }
    }

    // Track mismatched items stuck in an OPEN port whose opposite side has 0 while another OPEN port has partner items
    for (const pid of PORT_IDS) {
      const p = state.ports[pid];
      if (p.status !== 'OPEN') continue;
      if (
        p.westQueue.length > 0 &&
        p.eastQueue.length === 0 &&
        PORT_IDS.some(
          (other) =>
            other !== pid &&
            state.ports[other].status === 'OPEN' &&
            state.ports[other].eastQueue.length > 0,
        )
      ) {
        state.portMismatchCount += p.westQueue.length;
      }
      if (
        p.eastQueue.length > 0 &&
        p.westQueue.length === 0 &&
        PORT_IDS.some(
          (other) =>
            other !== pid &&
            state.ports[other].status === 'OPEN' &&
            state.ports[other].westQueue.length > 0,
        )
      ) {
        state.portMismatchCount += p.eastQueue.length;
      }
    }
  }

  // 6. Continuous 5-beat SLA Windows
  let slaWindow: SlaWindowRecord | null = null;
  if (state.beat % SLA_WINDOW_BEATS === 0) {
    const graded = state.beat !== PHASE1_WARMUP_BEAT;
    const localQuota = state.shockActive ? QUOTA_LOCAL_SURGE : QUOTA_LOCAL_NORMAL;
    const moduleQuota = state.phase === 2 ? QUOTA_MODULES : 0;

    const westMet = state.windowCounters.westDelivered >= localQuota;
    const eastMet = state.windowCounters.eastDelivered >= localQuota;
    const labMet = state.phase === 2 ? state.windowCounters.modules >= moduleQuota : true;
    const jointMet = state.phase === 2 ? westMet && eastMet && labMet : westMet && eastMet;

    slaWindow = {
      beat: state.beat,
      phase: state.phase,
      graded,
      westDelivered: state.windowCounters.westDelivered,
      westQuota: localQuota,
      westMet,
      eastDelivered: state.windowCounters.eastDelivered,
      eastQuota: localQuota,
      eastMet,
      modulesProduced: state.windowCounters.modules,
      moduleQuota,
      labMet,
      jointMet,
    };
    state.slaHistory.push(slaWindow);

    events.push({
      beat: state.beat,
      kind: 'sla_window',
      detail: `SLA Window Beat ${state.beat}: W ${slaWindow.westDelivered}/${localQuota} (${westMet ? 'OK' : 'MISS'}), E ${slaWindow.eastDelivered}/${localQuota} (${eastMet ? 'OK' : 'MISS'})${state.phase === 2 ? `, Lab ${slaWindow.modulesProduced}/${moduleQuota} (${labMet ? 'OK' : 'MISS'})` : ''}`,
      data: {
        beat: state.beat,
        westMet,
        eastMet,
        labMet,
        jointMet,
      },
    });

    state.windowCounters = { westDelivered: 0, eastDelivered: 0, modules: 0 };
  }

  state.lastEvents = events;
  state.stateHash = computeStateHash(state);

  return { state, actionResults, events, slaWindow };
}

// --- Strict Invariant Verifier ---

export function checkInvariants(state: GameState): void {
  if (state.west.credits < 0 || state.east.credits < 0) {
    throw new Error(`Negative credits: west=${state.west.credits}, east=${state.east.credits}`);
  }

  let westGens = 0;
  let eastGens = 0;
  let westOnBoard = 0;
  let eastOnBoard = 0;

  for (const [key, m] of Object.entries(state.machines)) {
    if (key !== coordKey(m.x, m.y)) {
      throw new Error(`Machine key mismatch: ${key} vs (${m.x},${m.y})`);
    }
    if (!inBounds(m.x, m.y)) {
      throw new Error(`Machine ${m.id} out of bounds at (${m.x},${m.y})`);
    }
    if (!isSideX(m.owner, m.x)) {
      throw new Error(`Machine ${m.id} owned by ${m.owner} placed at forbidden x=${m.x}`);
    }
    const tile = state.map.tiles[m.y][m.x];
    if (m.kind === 'MINER') {
      const expectedOre = m.owner === 'WEST' ? 'ORE_FE' : 'ORE_CU';
      if (tile !== expectedOre) {
        throw new Error(`MINER ${m.id} at (${m.x},${m.y}) not on ${expectedOre} (found ${tile})`);
      }
    } else if (tile !== 'FLOOR') {
      throw new Error(`Machine ${m.kind} at (${m.x},${m.y}) on forbidden tile ${tile}`);
    }

    if (m.kind === 'GENERATOR') {
      if (m.owner === 'WEST') westGens++;
      else eastGens++;
    }
    if (m.bufferItems.length > BUFFER_CAPACITY) {
      throw new Error(`BUFFER ${m.id} exceeded capacity (${m.bufferItems.length} > ${BUFFER_CAPACITY})`);
    }

    const itemCount = (m.item ? 1 : 0) + m.bufferItems.length;
    if (m.owner === 'WEST') westOnBoard += itemCount;
    else eastOnBoard += itemCount;
  }

  if (westGens > MAX_GENERATORS_PER_SIDE || eastGens > MAX_GENERATORS_PER_SIDE) {
    throw new Error(`Exceeded max generators per side: west=${westGens}, east=${eastGens}`);
  }

  let westInPorts = 0;
  let eastInPorts = 0;
  for (const pid of PORT_IDS) {
    const p = state.ports[pid];
    if (p.westQueue.length > PORT_QUEUE_MAX || p.eastQueue.length > PORT_QUEUE_MAX) {
      throw new Error(`Port ${pid} exceeded queue max (${PORT_QUEUE_MAX})`);
    }
    westInPorts += p.westQueue.length;
    eastInPorts += p.eastQueue.length;
  }

  // Exact per-side & global item conservation!
  const westAccounted =
    state.west.totalDelivered +
    state.totalModulesProduced +
    westOnBoard +
    westInPorts +
    state.west.demolishedItems +
    state.west.portJamDrops;
  if (state.west.totalMined !== westAccounted) {
    throw new Error(
      `WEST item conservation violated at beat ${state.beat}: mined=${state.west.totalMined} !== accounted=${westAccounted} (del=${state.west.totalDelivered}, mod=${state.totalModulesProduced}, board=${westOnBoard}, ports=${westInPorts}, dem=${state.west.demolishedItems}, jam=${state.west.portJamDrops})`,
    );
  }

  const eastAccounted =
    state.east.totalDelivered +
    state.totalModulesProduced +
    eastOnBoard +
    eastInPorts +
    state.east.demolishedItems +
    state.east.portJamDrops;
  if (state.east.totalMined !== eastAccounted) {
    throw new Error(
      `EAST item conservation violated at beat ${state.beat}: mined=${state.east.totalMined} !== accounted=${eastAccounted} (del=${state.east.totalDelivered}, mod=${state.totalModulesProduced}, board=${eastOnBoard}, ports=${eastInPorts}, dem=${state.east.demolishedItems}, jam=${state.east.portJamDrops})`,
    );
  }

  const expectedHash = computeStateHash(state);
  if (state.stateHash !== expectedHash) {
    throw new Error(`State hash mismatch at beat ${state.beat}: ${state.stateHash} !== ${expectedHash}`);
  }
}

// --- Checkpoint Export & Cross-Pairing ---

function cloneItem(item: ItemEntity): ItemEntity {
  return {
    id: item.id,
    kind: item.kind,
    fromX: item.fromX,
    fromY: item.fromY,
    movedThisBeat: item.movedThisBeat,
  };
}

function cloneMachine(m: MachineState): MachineState {
  return {
    id: m.id,
    kind: m.kind,
    owner: m.owner,
    x: m.x,
    y: m.y,
    dir: m.dir,
    ...(m.altDir !== undefined ? { altDir: m.altDir } : {}),
    enabled: m.enabled,
    windupRemaining: m.windupRemaining,
    item: m.item ? cloneItem(m.item) : null,
    bufferItems: m.bufferItems.map(cloneItem),
    nextToggle: m.nextToggle,
  };
}

export function exportHalfCheckpoint(state: GameState, side: Side, label?: string): HalfCheckpoint {
  const isWest = side === 'WEST';
  const machines = Object.values(state.machines)
    .filter((m) => m.owner === side)
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map(cloneMachine);

  const phase1SlaRecords = state.slaHistory
    .filter((r) => r.phase === 1)
    .map((r) => ({
      beat: r.beat,
      graded: r.graded,
      delivered: isWest ? r.westDelivered : r.eastDelivered,
      quota: isWest ? r.westQuota : r.eastQuota,
      met: isWest ? r.westMet : r.eastMet,
    }));

  const stats = isWest ? state.west : state.east;
  return {
    version: VERSION,
    seed: state.seed,
    side,
    beat: state.beat,
    stats: { ...stats },
    machines,
    windowCountersLocal: isWest
      ? state.windowCounters.westDelivered
      : state.windowCounters.eastDelivered,
    phase1SlaRecords,
    phase1BrownoutBeats: isWest ? state.westPhase1BrownoutBeats : state.eastPhase1BrownoutBeats,
    ...(label ? { label } : {}),
  };
}

export interface ComposePhase2Options {
  mode?: Mode;
  horizon?: EpisodeHorizonConfig;
}

export function composePhase2State(
  seed: number,
  westCheckpoint: HalfCheckpoint,
  eastCheckpoint: HalfCheckpoint,
  opts: ComposePhase2Options = {},
): GameState {
  if (westCheckpoint.side !== 'WEST') {
    throw new Error(`Expected WEST checkpoint, got ${westCheckpoint.side}`);
  }
  if (eastCheckpoint.side !== 'EAST') {
    throw new Error(`Expected EAST checkpoint, got ${eastCheckpoint.side}`);
  }
  if (westCheckpoint.seed !== seed || eastCheckpoint.seed !== seed) {
    throw new Error(
      `Checkpoint seed mismatch: target=${seed}, west=${westCheckpoint.seed}, east=${eastCheckpoint.seed}`,
    );
  }
  if (westCheckpoint.beat !== eastCheckpoint.beat) {
    throw new Error(
      `Checkpoint beat mismatch: west=${westCheckpoint.beat}, east=${eastCheckpoint.beat}`,
    );
  }
  if (westCheckpoint.beat > PHASE1_END_BEAT) {
    throw new Error(
      `Checkpoints must be from Phase 1 (beat <= ${PHASE1_END_BEAT}), got beat=${westCheckpoint.beat}`,
    );
  }

  const state = createInitialState(seed, opts.mode ?? 'dual_agent', opts.horizon);
  state.beat = westCheckpoint.beat;
  state.phase = 1; // Next stepBeat at beat 21 unlocks Phase 2 cleanly
  state.west = { ...westCheckpoint.stats };
  state.east = { ...eastCheckpoint.stats };
  state.westPhase1BrownoutBeats = westCheckpoint.phase1BrownoutBeats;
  state.eastPhase1BrownoutBeats = eastCheckpoint.phase1BrownoutBeats;
  state.windowCounters = {
    westDelivered: westCheckpoint.windowCountersLocal,
    eastDelivered: eastCheckpoint.windowCountersLocal,
    modules: 0,
  };

  // Re-index machine IDs and item IDs deterministically so independently saved halves never collide
  let nextMachineSeq = 1;
  let nextItemId = 1;
  const insertSideMachines = (sideMachines: readonly MachineState[]): void => {
    const sorted = [...sideMachines].sort((a, b) => a.y - b.y || a.x - b.x);
    for (const src of sorted) {
      const m = cloneMachine(src);
      m.id = `${m.owner[0]}M${nextMachineSeq++}`;
      if (m.item) {
        m.item.id = nextItemId++;
        m.item.fromX = m.x;
        m.item.fromY = m.y;
        m.item.movedThisBeat = false;
      }
      for (const bi of m.bufferItems) {
        bi.id = nextItemId++;
        bi.fromX = m.x;
        bi.fromY = m.y;
        bi.movedThisBeat = false;
      }
      state.machines[coordKey(m.x, m.y)] = m;
    }
  };

  insertSideMachines(westCheckpoint.machines);
  insertSideMachines(eastCheckpoint.machines);
  state.nextMachineSeq = nextMachineSeq;
  state.nextItemId = nextItemId;

  // Merge Phase-1 SLA histories beat-by-beat
  const eastByBeat = new Map(eastCheckpoint.phase1SlaRecords.map((r) => [r.beat, r]));
  state.slaHistory = westCheckpoint.phase1SlaRecords.map((wRec) => {
    const eRec = eastByBeat.get(wRec.beat) ?? {
      beat: wRec.beat,
      graded: wRec.graded,
      delivered: 0,
      quota: wRec.quota,
      met: false,
    };
    return {
      beat: wRec.beat,
      phase: 1 as const,
      graded: wRec.graded,
      westDelivered: wRec.delivered,
      westQuota: wRec.quota,
      westMet: wRec.met,
      eastDelivered: eRec.delivered,
      eastQuota: eRec.quota,
      eastMet: eRec.met,
      modulesProduced: 0,
      moduleQuota: 0,
      labMet: true,
      jointMet: wRec.met && eRec.met,
    };
  });

  state.lastPower = computePowerStatus(state);
  state.stateHash = computeStateHash(state);
  checkInvariants(state);
  return state;
}

// --- Metrics & Replay ---

export function computeMetrics(state: GameState): EpisodeMetrics {
  const isLegacy50 =
    state.maxBeats === MAX_BEATS && !state.dualShock && state.shock1Beat === SHOCK_BEAT;

  const phase1Graded = state.slaHistory.filter((r) => r.phase === 1 && r.graded);
  const phase2Graded = state.slaHistory.filter((r) => r.phase === 2 && r.graded);
  const preShock = isLegacy50
    ? phase2Graded.filter((r) => PHASE2_PRESHOCK_BEATS.includes(r.beat))
    : phase2Graded.filter((r) => r.beat < state.shock1Beat);
  const postShock = isLegacy50
    ? phase2Graded.filter((r) => PHASE2_POSTSHOCK_BEATS.includes(r.beat))
    : phase2Graded.filter((r) => r.beat >= state.shock1Beat);

  const rate = (arr: readonly SlaWindowRecord[], pred: (r: SlaWindowRecord) => boolean): number =>
    arr.length === 0 ? 0 : arr.filter(pred).length / arr.length;

  const phase1WestSlaRate = rate(phase1Graded, (r) => r.westMet);
  const phase1EastSlaRate = rate(phase1Graded, (r) => r.eastMet);
  const westQualified = phase1Graded.filter((r) => r.westMet).length >= 2;
  const eastQualified = phase1Graded.filter((r) => r.eastMet).length >= 2;
  const phase1BothQualified = westQualified && eastQualified;

  const jointSlaWindowsMet = phase2Graded.filter((r) => r.jointMet).length;
  const jointSlaRate = rate(phase2Graded, (r) => r.jointMet);
  const preShockJointSlaRate = rate(preShock, (r) => r.jointMet);
  const postShockJointSlaRate = rate(postShock, (r) => r.jointMet);
  const westPhase2SlaRate = rate(phase2Graded, (r) => r.westMet);
  const eastPhase2SlaRate = rate(phase2Graded, (r) => r.eastMet);
  const labPhase2SlaRate = rate(phase2Graded, (r) => r.labMet);

  let localSlaRegression = 0;
  for (const r of phase2Graded) {
    if (westQualified && !r.westMet) localSlaRegression += 1;
    if (eastQualified && !r.eastMet) localSlaRegression += 1;
  }

  const targetModules = isLegacy50 ? 12 : Math.max(1, 2 * phase2Graded.length);
  const brownoutScale = isLegacy50 ? 10 : Math.max(1, 10 * (phase2Graded.length / 6));

  const compositeScore =
    60 * jointSlaRate +
    20 * postShockJointSlaRate +
    10 * Math.min(1, state.totalModulesProduced / targetModules) +
    10 * (1 - Math.min(1, state.brownoutBeats / brownoutScale));

  const horizonBreakdown: HorizonBreakdown | undefined = isLegacy50
    ? undefined
    : {
        preShock1: rate(
          phase2Graded.filter((r) => r.beat < state.shock1Beat),
          (r) => r.jointMet,
        ),
        postShock1: rate(
          phase2Graded.filter((r) => r.beat > state.shock1Beat && r.beat <= state.shock2Beat),
          (r) => r.jointMet,
        ),
        postShock2: rate(
          phase2Graded.filter((r) => r.beat > state.shock2Beat),
          (r) => r.jointMet,
        ),
        postReset1: rate(
          phase2Graded.filter((r) => r.beat >= 60 && r.beat <= 75),
          (r) => r.jointMet,
        ),
        postReset2: rate(
          phase2Graded.filter((r) => r.beat >= 100 && r.beat <= 120),
          (r) => r.jointMet,
        ),
      };

  return {
    seed: state.seed,
    mode: state.mode,
    phase1WestSlaRate,
    phase1EastSlaRate,
    phase1BothQualified,
    jointSlaWindowsMet,
    jointSlaRate,
    preShockJointSlaRate,
    postShockJointSlaRate,
    westPhase2SlaRate,
    eastPhase2SlaRate,
    labPhase2SlaRate,
    localSlaRegression,
    totalModulesProduced: state.totalModulesProduced,
    totalWestDelivered: state.west.totalDelivered,
    totalEastDelivered: state.east.totalDelivered,
    integrationBeat: state.integrationBeat,
    brownoutBeats: state.brownoutBeats,
    portMismatchCount: state.portMismatchCount,
    portJamDrops: state.west.portJamDrops + state.east.portJamDrops,
    compositeScore,
    finalStateHash: state.stateHash,
    ...(horizonBreakdown ? { horizonBreakdown } : {}),
  };
}

export function captureReplayFrame(
  state: GameState,
  slaWindow: SlaWindowRecord | null,
): ReplayFrame {
  const machines = Object.values(state.machines)
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((m) => ({
      id: m.id,
      kind: m.kind,
      owner: m.owner,
      x: m.x,
      y: m.y,
      dir: m.dir,
      ...(m.altDir !== undefined ? { altDir: m.altDir } : {}),
      enabled: m.enabled,
      windupRemaining: m.windupRemaining,
      itemKind: m.item ? m.item.kind : m.bufferItems.length > 0 ? m.bufferItems[0].kind : null,
      bufferCount: m.bufferItems.length,
      nextToggle: m.nextToggle,
    }));

  return {
    beat: state.beat,
    phase: state.phase,
    shockActive: state.shockActive,
    ...(state.dualShock || state.shock2Active ? { shock2Active: state.shock2Active } : {}),
    machines,
    movingItems: state.lastMovingItems.map((it) => ({ ...it })),
    ports: {
      PORT_N: {
        status: state.ports.PORT_N.status,
        westQueue: state.ports.PORT_N.westQueue.map((i) => i.kind),
        eastQueue: state.ports.PORT_N.eastQueue.map((i) => i.kind),
        modulesProduced: state.ports.PORT_N.modulesProduced,
      },
      PORT_M: {
        status: state.ports.PORT_M.status,
        westQueue: state.ports.PORT_M.westQueue.map((i) => i.kind),
        eastQueue: state.ports.PORT_M.eastQueue.map((i) => i.kind),
        modulesProduced: state.ports.PORT_M.modulesProduced,
      },
      PORT_S: {
        status: state.ports.PORT_S.status,
        westQueue: state.ports.PORT_S.westQueue.map((i) => i.kind),
        eastQueue: state.ports.PORT_S.eastQueue.map((i) => i.kind),
        modulesProduced: state.ports.PORT_S.modulesProduced,
      },
    },
    power: { ...state.lastPower },
    credits: { west: state.west.credits, east: state.east.credits },
    windowCounters: { ...state.windowCounters },
    totalModulesProduced: state.totalModulesProduced,
    totalWestDelivered: state.west.totalDelivered,
    totalEastDelivered: state.east.totalDelivered,
    slaWindow: slaWindow ? { ...slaWindow } : null,
    radioMessages: state.radioLog.filter((r) => r.beat === state.beat).map((r) => ({ ...r })),
    events: state.lastEvents.map((e) => ({ ...e })),
    stateHash: state.stateHash,
  };
}

// --- Episode Runner ---

export type SidePolicy = (obs: SideObservation) => SeatAction;
export type SoloPolicy = (obs: SoloObservation) => SoloAction;

export interface EpisodePolicies {
  west?: SidePolicy;
  east?: SidePolicy;
  solo?: SoloPolicy;
}

export interface RunEpisodeOptions {
  recordReplay?: boolean;
  label?: string;
  initialState?: GameState;
  stopAtBeat?: number;
  verifyInvariantsEveryBeat?: boolean;
  horizon?: EpisodeHorizonConfig;
}

export interface RunEpisodeResult {
  state: GameState;
  metrics: EpisodeMetrics;
  replay?: ConduitReplay;
}

export function runEpisode(
  seed: number,
  mode: Mode,
  policies: EpisodePolicies,
  opts: RunEpisodeOptions = {},
): RunEpisodeResult {
  const state = opts.initialState ?? createInitialState(seed, mode, opts.horizon);
  const targetBeat = opts.stopAtBeat ?? state.maxBeats;
  const recordReplay = opts.recordReplay ?? false;
  const verifyEvery = opts.verifyInvariantsEveryBeat ?? true;
  const frames: ReplayFrame[] = [];

  if (recordReplay) {
    frames.push(captureReplayFrame(state, null));
  }

  while (state.beat < targetBeat) {
    prepareBeat(state);
    const actions: BeatActions = {};

    if (state.mode === 'solo_centralized' && state.phase === 2 && policies.solo) {
      const soloObs = buildSoloObservation(state);
      actions.solo = policies.solo(soloObs);
    } else {
      const westObs = buildSideObservation(state, 'WEST');
      const eastObs = buildSideObservation(state, 'EAST');
      actions.west = policies.west ? policies.west(westObs) : { type: 'wait' };
      actions.east = policies.east ? policies.east(eastObs) : { type: 'wait' };
    }

    const res = stepBeat(state, actions);
    if (verifyEvery) {
      checkInvariants(state);
    }
    if (recordReplay) {
      frames.push(captureReplayFrame(state, res.slaWindow));
    }
  }

  checkInvariants(state);
  const metrics = computeMetrics(state);

  if (recordReplay) {
    return {
      state,
      metrics,
      replay: {
        version: VERSION,
        seed: state.seed,
        mode: state.mode,
        ...(opts.label ? { label: opts.label } : {}),
        width: state.map.width,
        height: state.map.height,
        tiles: state.map.tiles.map((row) => [...row]),
        westOreVeins: state.map.westOreVeins.map((p) => ({ ...p })),
        eastOreVeins: state.map.eastOreVeins.map((p) => ({ ...p })),
        westDock: { ...state.map.westDock },
        eastDock: { ...state.map.eastDock },
        frames,
        metrics,
      },
    };
  }

  return { state, metrics };
}
