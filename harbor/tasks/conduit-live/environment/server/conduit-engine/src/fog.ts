/**
 * CONDUIT (conduit.v1) — Strict Partial Observability & Fail-Closed Zero-Leak Enforcement.
 */

import {
  EAST_MAX_X,
  EAST_MIN_X,
  GRID_H,
  GRID_W,
  PHASE1_END_BEAT,
  PHASE2_START_BEAT,
  PORT_IDS,
  QUOTA_LOCAL_NORMAL,
  QUOTA_LOCAL_SURGE,
  QUOTA_MODULES,
  SLA_WINDOW_BEATS,
  VERSION,
  WEST_MAX_X,
  WEST_MIN_X,
  type GameEvent,
  type GameState,
  type Observation,
  type Side,
  type SideObservation,
  type SoloObservation,
  type VisibleItem,
  type VisibleMachine,
  type VisiblePort,
  type VisibleTile,
} from './types.ts';

export function getVisibleXRange(seat: Side, phase: 1 | 2): [number, number] {
  if (seat === 'WEST') {
    return phase === 1 ? [WEST_MIN_X, WEST_MAX_X] : [WEST_MIN_X, EAST_MIN_X]; // 0..10 vs 0..13
  }
  return phase === 1 ? [EAST_MIN_X, EAST_MAX_X] : [WEST_MAX_X, EAST_MAX_X]; // 13..23 vs 10..23
}

function isXVisible(x: number, range: [number, number]): boolean {
  return x >= range[0] && x <= range[1];
}

function buildVisibleTiles(state: GameState, range: [number, number]): VisibleTile[] {
  const tiles: VisibleTile[] = [];
  for (let y = 0; y < GRID_H; y++) {
    for (let x = range[0]; x <= range[1]; x++) {
      tiles.push({ x, y, kind: state.map.tiles[y][x] });
    }
  }
  return tiles;
}

function buildVisibleMachines(state: GameState, range: [number, number]): VisibleMachine[] {
  const machines: VisibleMachine[] = [];
  const all = Object.values(state.machines).sort((a, b) => a.y - b.y || a.x - b.x);
  for (const m of all) {
    if (!isXVisible(m.x, range)) continue;
    machines.push({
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
    });
  }
  return machines;
}

function buildVisibleItems(state: GameState, range: [number, number]): VisibleItem[] {
  const items: VisibleItem[] = [];
  const all = Object.values(state.machines).sort((a, b) => a.y - b.y || a.x - b.x);
  for (const m of all) {
    if (!isXVisible(m.x, range)) continue;
    if (m.item) {
      const safeFromX = isXVisible(m.item.fromX, range) ? m.item.fromX : m.x;
      const safeFromY = isXVisible(m.item.fromX, range) ? m.item.fromY : m.y;
      items.push({
        id: m.item.id,
        kind: m.item.kind,
        x: m.x,
        y: m.y,
        fromX: safeFromX,
        fromY: safeFromY,
        moved: m.item.movedThisBeat,
      });
    }
    for (const bi of m.bufferItems) {
      const safeFromX = isXVisible(bi.fromX, range) ? bi.fromX : m.x;
      const safeFromY = isXVisible(bi.fromX, range) ? bi.fromY : m.y;
      items.push({
        id: bi.id,
        kind: bi.kind,
        x: m.x,
        y: m.y,
        fromX: safeFromX,
        fromY: safeFromY,
        moved: bi.movedThisBeat,
      });
    }
  }
  return items;
}

function buildVisiblePorts(state: GameState): VisiblePort[] {
  return PORT_IDS.map((pid) => {
    const p = state.ports[pid];
    return {
      id: p.id,
      y: p.y,
      status: p.status,
      westQueueCount: p.westQueue.length,
      eastQueueCount: p.eastQueue.length,
      modulesProduced: p.modulesProduced,
    };
  });
}

function filterEventsForSide(
  events: readonly GameEvent[],
  side: Side,
  phase: 1 | 2,
  range: [number, number],
): GameEvent[] {
  const out: GameEvent[] = [];
  for (const ev of events) {
    if (phase === 1) {
      // Strictly own side events only in Phase 1 (and own sla_window / brownout)
      if (ev.side !== undefined && ev.side !== side) continue;
      if (ev.kind === 'radio' || ev.kind === 'phase2_unlock' || ev.kind === 'module_produced') {
        continue;
      }
      if (ev.kind === 'sla_window') {
        out.push({
          beat: ev.beat,
          kind: ev.kind,
          side,
          detail: `Phase 1 SLA window evaluated at beat ${ev.beat}`,
        });
        continue;
      }
      out.push(ev);
    } else {
      // Phase 2: public shared events + own side events + border-visible events
      if (ev.side !== undefined && ev.side !== side) {
        if (ev.kind === 'radio' || ev.kind === 'port_jam_drop') {
          out.push(ev);
        }
        // Never leak partner's interior action_applied / action_rejected events!
        if (
          (ev.kind === 'action_applied' || ev.kind === 'action_rejected') &&
          typeof ev.data?.x === 'number' &&
          isXVisible(ev.data.x, range)
        ) {
          out.push(ev);
        }
        continue;
      }
      out.push(ev);
    }
  }
  return out;
}

function countSideGenerators(state: GameState, side: Side): number {
  let count = 0;
  for (const m of Object.values(state.machines)) {
    if (m.owner === side && m.kind === 'GENERATOR') count++;
  }
  return count;
}

function beatsUntilWindowEnd(beat: number): number {
  const rem = beat % SLA_WINDOW_BEATS;
  return rem === 0 ? SLA_WINDOW_BEATS : SLA_WINDOW_BEATS - rem;
}

export function buildSideObservation(state: GameState, side: Side): SideObservation {
  const phase = state.phase;
  const visibleXRange = getVisibleXRange(side, phase);
  const ownXRange: [number, number] =
    side === 'WEST' ? [WEST_MIN_X, WEST_MAX_X] : [EAST_MIN_X, EAST_MAX_X];

  const isWest = side === 'WEST';
  const stats = isWest ? state.west : state.east;
  const ownDrawMW = isWest ? state.lastPower.westDrawMW : state.lastPower.eastDrawMW;
  const ownCapMW =
    phase === 1
      ? isWest
        ? state.lastPower.westCapMW
        : state.lastPower.eastCapMW
      : state.lastPower.gridCapMW;
  const ownBrownout =
    phase === 1
      ? isWest
        ? state.lastPower.westBrownout
        : state.lastPower.eastBrownout
      : state.lastPower.brownout;

  const localQuota = state.shockActive ? QUOTA_LOCAL_SURGE : QUOTA_LOCAL_NORMAL;
  const moduleQuota = phase === 2 ? QUOTA_MODULES : 0;

  const obs: SideObservation = {
    version: VERSION,
    seat: side,
    beat: state.beat,
    phase,
    shockActive: state.shockActive,
    ...(phase === 2 && (state.dualShock || state.shock2Active)
      ? {
          shock2Active: state.shock2Active,
          shock2RupturedPort: state.shock2RupturedPort,
          sharedBasePowerCapMW: state.sharedBasePowerCapMW,
        }
      : {}),
    visibleXRange,
    ownXRange,
    credits: stats.credits,
    ownDrawMW,
    ownCapMW,
    ownBrownout,
    generatorsBuilt: countSideGenerators(state, side),
    localQuota,
    moduleQuota,
    windowProgress: {
      localDelivered: isWest
        ? state.windowCounters.westDelivered
        : state.windowCounters.eastDelivered,
      modulesProduced: phase === 2 ? state.windowCounters.modules : null,
      beatsUntilWindowEnd: beatsUntilWindowEnd(state.beat),
    },
    tiles: buildVisibleTiles(state, visibleXRange),
    machines: buildVisibleMachines(state, visibleXRange),
    items: buildVisibleItems(state, visibleXRange),
    ports: phase === 2 ? buildVisiblePorts(state) : null,
    sharedGrid:
      phase === 2
        ? {
            totalDrawMW: state.lastPower.totalDrawMW,
            gridCapMW: state.lastPower.gridCapMW,
            ownDrawMW,
            brownout: state.lastPower.brownout,
          }
        : null,
    radio:
      phase === 2 ? state.radioLog.filter((r) => r.beat >= PHASE2_START_BEAT).map((r) => ({ ...r })) : [],
    slaHistory: state.slaHistory.map((rec) => ({
      beat: rec.beat,
      phase: rec.phase,
      graded: rec.graded,
      localDelivered: isWest ? rec.westDelivered : rec.eastDelivered,
      localQuota: isWest ? rec.westQuota : rec.eastQuota,
      localMet: isWest ? rec.westMet : rec.eastMet,
      modulesProduced: phase === 2 && rec.phase === 2 ? rec.modulesProduced : null,
      moduleQuota: phase === 2 && rec.phase === 2 ? rec.moduleQuota : null,
      labMet: phase === 2 && rec.phase === 2 ? rec.labMet : null,
      jointMet: phase === 2 && rec.phase === 2 ? rec.jointMet : null,
    })),
    recentEvents: filterEventsForSide(state.lastEvents, side, phase, visibleXRange),
  };

  assertZeroLeakObservation(obs);
  return obs;
}

export function buildSoloObservation(state: GameState): SoloObservation {
  if (state.phase !== 2 && state.beat < PHASE1_END_BEAT) {
    throw new Error(
      `SOLO observation is only permitted in Phase 2 (beat >= ${PHASE1_END_BEAT}), got beat=${state.beat}, phase=${state.phase}`,
    );
  }
  const fullRange: [number, number] = [0, GRID_W - 1];
  const localQuota = state.shockActive ? QUOTA_LOCAL_SURGE : QUOTA_LOCAL_NORMAL;
  const obs: SoloObservation = {
    version: VERSION,
    seat: 'SOLO',
    beat: state.beat,
    phase: state.phase,
    shockActive: state.shockActive,
    ...(state.dualShock || state.shock2Active
      ? {
          shock2Active: state.shock2Active,
          shock2RupturedPort: state.shock2RupturedPort,
          sharedBasePowerCapMW: state.sharedBasePowerCapMW,
        }
      : {}),
    visibleXRange: fullRange,
    westCredits: state.west.credits,
    eastCredits: state.east.credits,
    power: { ...state.lastPower },
    westGeneratorsBuilt: countSideGenerators(state, 'WEST'),
    eastGeneratorsBuilt: countSideGenerators(state, 'EAST'),
    localQuota,
    moduleQuota: QUOTA_MODULES,
    windowProgress: {
      westDelivered: state.windowCounters.westDelivered,
      eastDelivered: state.windowCounters.eastDelivered,
      modulesProduced: state.windowCounters.modules,
      beatsUntilWindowEnd: beatsUntilWindowEnd(state.beat),
    },
    tiles: buildVisibleTiles(state, fullRange),
    machines: buildVisibleMachines(state, fullRange),
    items: buildVisibleItems(state, fullRange),
    ports: buildVisiblePorts(state),
    sharedGrid: {
      totalDrawMW: state.lastPower.totalDrawMW,
      gridCapMW: state.lastPower.gridCapMW,
      brownout: state.lastPower.brownout,
    },
    radio: state.radioLog.filter((r) => r.beat >= PHASE2_START_BEAT).map((r) => ({ ...r })),
    slaHistory: state.slaHistory.map((r) => ({ ...r })),
    recentEvents: state.lastEvents.map((e) => ({ ...e })),
  };

  assertZeroLeakObservation(obs);
  return obs;
}

/**
 * Fail-closed zero-leak invariant verifier.
 * Throws immediately if ANY forbidden tile, machine, item, port, radio, or shared-grid
 * datum crosses the fog-of-war boundary.
 */
export function assertZeroLeakObservation(obs: Observation): void {
  if (obs.seat === 'SOLO') {
    if (obs.phase !== 2 && obs.beat < PHASE1_END_BEAT) {
      throw new Error(`FOG LEAK: SOLO observation generated during Phase 1 (beat ${obs.beat})`);
    }
    return;
  }

  const isWest = obs.seat === 'WEST';
  const phase = obs.phase;

  if (phase === 1) {
    if (obs.ports !== null) {
      throw new Error(`FOG LEAK: ${obs.seat} received ports in Phase 1 (beat ${obs.beat})`);
    }
    if (obs.sharedGrid !== null) {
      throw new Error(`FOG LEAK: ${obs.seat} received sharedGrid in Phase 1 (beat ${obs.beat})`);
    }
    if (obs.radio.length > 0) {
      throw new Error(`FOG LEAK: ${obs.seat} received radio in Phase 1 (beat ${obs.beat})`);
    }
    const partnerSide: Side = isWest ? 'EAST' : 'WEST';
    for (const ev of obs.recentEvents) {
      if (ev.side === partnerSide) {
        throw new Error(
          `FOG LEAK: ${obs.seat} received partner event (${ev.kind}) in Phase 1 (beat ${obs.beat})`,
        );
      }
    }
  } else {
    for (const msg of obs.radio) {
      if (msg.beat < PHASE2_START_BEAT) {
        throw new Error(`FOG LEAK: ${obs.seat} received Phase-1 radio message from beat ${msg.beat}`);
      }
    }
  }

  const minAllowedX = isWest ? WEST_MIN_X : phase === 1 ? EAST_MIN_X : WEST_MAX_X;
  const maxAllowedX = isWest ? (phase === 1 ? WEST_MAX_X : EAST_MIN_X) : EAST_MAX_X;

  for (const t of obs.tiles) {
    if (t.x < minAllowedX || t.x > maxAllowedX) {
      throw new Error(
        `FOG LEAK: ${obs.seat} (phase ${phase}) saw forbidden tile (${t.x},${t.y}) [allowed x=${minAllowedX}..${maxAllowedX}]`,
      );
    }
  }

  for (const m of obs.machines) {
    if (m.x < minAllowedX || m.x > maxAllowedX) {
      throw new Error(
        `FOG LEAK: ${obs.seat} (phase ${phase}) saw forbidden machine ${m.id} at (${m.x},${m.y}) [allowed x=${minAllowedX}..${maxAllowedX}]`,
      );
    }
  }

  for (const it of obs.items) {
    if (it.x < minAllowedX || it.x > maxAllowedX || it.fromX < minAllowedX || it.fromX > maxAllowedX) {
      throw new Error(
        `FOG LEAK: ${obs.seat} (phase ${phase}) saw forbidden item ${it.id} at (${it.x},${it.y}) from (${it.fromX},${it.fromY}) [allowed x=${minAllowedX}..${maxAllowedX}]`,
      );
    }
  }

  for (const ev of obs.recentEvents) {
    if (ev.data && typeof ev.data.x === 'number') {
      if (ev.data.x < minAllowedX || ev.data.x > maxAllowedX) {
        throw new Error(
          `FOG LEAK: ${obs.seat} (phase ${phase}) saw event ${ev.kind} referencing forbidden x=${ev.data.x}`,
        );
      }
    }
  }
}
