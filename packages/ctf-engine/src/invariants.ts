import { fnv1a64Hex } from './rng.ts';
import {
  BEACON_MAX_HP,
  DEPTH,
  WIDTH,
  isInside,
  tileIndex,
  type MatchState,
} from './types.ts';

export interface InvariantCheckResult {
  ok: boolean;
  violations: string[];
}

/**
 * Verifies all structural & gameplay invariants of a MatchState.
 */
export function checkInvariants(state: MatchState): InvariantCheckResult {
  const violations: string[] = [];

  if (state.tiles.length !== WIDTH * DEPTH) {
    violations.push(`Tile count mismatch: expected ${WIDTH * DEPTH}, got ${state.tiles.length}`);
  }
  const expectedSeats = state.config.teamSize * 2;
  if (state.players.length !== expectedSeats) {
    violations.push(`Player count mismatch: expected ${expectedSeats}, got ${state.players.length}`);
  }
  if (state.tick < 0 || state.tick > state.config.limit) {
    violations.push(`Tick out of range: ${state.tick} (limit ${state.config.limit})`);
  }
  if (state.period !== 1 && state.period !== 2) {
    violations.push(`Invalid period: ${String(state.period)}`);
  }
  if (state.score[0] < 0 || state.score[1] < 0 || !Number.isInteger(state.score[0]) || !Number.isInteger(state.score[1])) {
    violations.push(`Invalid score: ${JSON.stringify(state.score)}`);
  }

  const carriedByPlayer = new Map<number, number>();
  for (const p of state.players) {
    if (!isInside(p.x, p.z)) {
      violations.push(`Player ${p.id} out of bounds at (${p.x},${p.z})`);
    } else {
      const tile = state.tiles[tileIndex(p.x, p.z)]!;
      if (p.wait === 0) {
        if (tile.kind === 'void') {
          violations.push(`Active player ${p.id} standing on void at (${p.x},${p.z})`);
        }
        if (p.y !== tile.height) {
          violations.push(`Active player ${p.id} height ${p.y} != tile height ${tile.height} at (${p.x},${p.z})`);
        }
      }
    }
    if (p.planks < 0 || p.demos < 0 || p.beacons < 0 || p.smokes < 0) {
      violations.push(`Player ${p.id} has negative inventory`);
    }
    if (p.wait < 0 || p.bolaCooldown < 0 || p.tagCooldown < 0 || p.slowedTicks < 0 || p.overdriveTicks < 0) {
      violations.push(`Player ${p.id} has negative timer`);
    }
    if (p.hp < 0 || p.hp > p.maxHp || (p.wait === 0 && p.hp < 1)) {
      violations.push(`Player ${p.id} has invalid hp ${p.hp}/${p.maxHp} (wait=${p.wait})`);
    }
    if (p.wait > 0 && p.carrying !== null) {
      violations.push(`Respawning player ${p.id} still carrying flag ${p.carrying}`);
    }
    if (p.carrying !== null) {
      carriedByPlayer.set(p.id, p.carrying);
    }
  }

  for (const f of state.flags) {
    if (!isInside(f.x, f.z)) {
      violations.push(`Flag ${f.team} out of bounds at (${f.x},${f.z})`);
    }
    if (f.carrier !== null) {
      if (f.flight !== null) {
        violations.push(`Flag ${f.team} has both carrier ${f.carrier} and active flight`);
      }
      const carrier = state.players[f.carrier];
      if (!carrier) {
        violations.push(`Flag ${f.team} has invalid carrier ${f.carrier}`);
      } else {
        if (carrier.carrying !== f.team) {
          violations.push(`Flag ${f.team} carrier ${carrier.id} carrying=${String(carrier.carrying)}`);
        }
        if (carrier.x !== f.x || carrier.z !== f.z) {
          violations.push(`Flag ${f.team} position (${f.x},${f.z}) != carrier (${carrier.x},${carrier.z})`);
        }
        carriedByPlayer.delete(carrier.id);
      }
    } else if (f.flight === null && isInside(f.x, f.z)) {
      const tile = state.tiles[tileIndex(f.x, f.z)]!;
      if (tile.kind === 'void') {
        violations.push(`Loose flag ${f.team} resting on void at (${f.x},${f.z})`);
      }
    }
  }

  if (carriedByPlayer.size > 0) {
    for (const [pid, fTeam] of carriedByPlayer) {
      violations.push(`Player ${pid} claims carrying flag ${fTeam}, but flag does not reference carrier`);
    }
  }

  const beaconCoords = new Set<number>();
  for (const b of state.beacons) {
    if (!isInside(b.x, b.z)) {
      violations.push(`Beacon ${b.id} out of bounds at (${b.x},${b.z})`);
      continue;
    }
    const idx = tileIndex(b.x, b.z);
    if (beaconCoords.has(idx)) {
      violations.push(`Duplicate beacon at (${b.x},${b.z})`);
    }
    beaconCoords.add(idx);
    const tile = state.tiles[idx]!;
    if (tile.kind === 'void') {
      violations.push(`Beacon ${b.id} resting on void at (${b.x},${b.z})`);
    }
    if (b.hp <= 0 || b.hp > BEACON_MAX_HP) {
      violations.push(`Beacon ${b.id} invalid hp ${b.hp}`);
    }
  }

  for (const sm of state.smokes) {
    if (!isInside(sm.x, sm.z)) {
      violations.push(`Smoke ${sm.id} out of bounds at (${sm.x},${sm.z})`);
    }
    if (sm.expiresTick <= state.tick) {
      violations.push(`Expired smoke ${sm.id} still active at tick ${state.tick}`);
    }
  }

  return { ok: violations.length === 0, violations };
}

const KIND_CODE: Record<string, string> = {
  grass: 'g',
  plank: 'p',
  void: 'v',
  dirt: 'd',
  rock: 'r',
  home: 'h',
};

/**
 * Bitwise-deterministic canonical state hash (16-hex FNV-1a 64-bit).
 * Identical across Node 22 and Bun 1.2.
 */
export function stateHash(state: MatchState): string {
  const parts: string[] = [];
  parts.push(`t:${state.tick}|u:${state.turn}|p:${state.period}|d:${state.done ? 1 : 0}|s:${state.score[0]},${state.score[1]}`);

  // Compact tile string
  let tileStr = '';
  for (let i = 0; i < state.tiles.length; i++) {
    const t = state.tiles[i]!;
    tileStr += (KIND_CODE[t.kind] ?? '?') + String(t.height);
  }
  parts.push(tileStr);

  // Players
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i]!;
    parts.push(
      `P${p.id}:${p.team}:${p.side}:${p.kit}:${p.x},${p.z},${p.y}:${p.facing}:w${p.wait}:hp${p.hp}/${p.maxHp}:od${p.overdriveTicks}:pl${p.planks}:dm${p.demos}:b${p.beacons}:sm${p.smokes}:bc${p.bolaCooldown}:tc${p.tagCooldown}:sl${p.slowedTicks}:c${p.carrying ?? 'n'}`
    );
  }

  // Flags
  for (const f of state.flags) {
    const fl = f.flight
      ? `${f.flight.thrower}:${f.flight.fromX},${f.flight.fromZ}->${f.flight.toX},${f.flight.toZ}@${f.flight.releaseTick}-${f.flight.landTick}`
      : 'n';
    const fy = f.flightY === null ? 'n' : String(Math.round(f.flightY * 1000));
    parts.push(`F${f.team}:${f.x},${f.z}:h${f.home[0]},${f.home[1]}:c${f.carrier ?? 'n'}:fl${fl}:y${fy}`);
  }

  // Beacons (canonical sort by id)
  const beacons = [...state.beacons].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const b of beacons) {
    parts.push(`B${b.id}:${b.team}:${b.x},${b.z},${b.y}:hp${b.hp}`);
  }

  // Smokes (canonical sort by id)
  const smokes = [...state.smokes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const sm of smokes) {
    parts.push(`S${sm.id}:${sm.team}:${sm.x},${sm.z}:e${sm.expiresTick}`);
  }

  // Powerups (canonical sort by id)
  if (state.powerups.length > 0) {
    const powerups = [...state.powerups].sort((a, b) => a.id - b.id);
    for (const pw of powerups) {
      parts.push(`U${pw.id}:${pw.kind}:${pw.x},${pw.z}:${pw.active ? 1 : 0}`);
    }
  }

  return fnv1a64Hex(parts.join(';'));
}
