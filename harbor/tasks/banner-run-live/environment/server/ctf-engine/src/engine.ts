import {
  buildSmokeMask,
  effectiveSpeed,
  flightPoint,
  getCachedSeatView,
  invalidateViewCache,
  symRoundStep,
} from './fog.ts';
import { canStep, generateMap, homePosition, spawnPosition } from './map-gen.ts';
import { hash2 } from './rng.ts';
import {
  BEACON_MAX_HP,
  BEACON_RADIUS,
  BEAT,
  BOLA_COOLDOWN_BEATS,
  BOLA_DURATION_BEATS,
  BOLA_SUBTICK,
  DEFAULT_TEAM_KITS,
  DEFAULT_TEAM_KITS_3V3,
  DEFAULT_TEAM_KITS_4V4,
  DIR_VECTORS,
  HALF_TICKS,
  KITS,
  LIMIT,
  LUNGE_MIN_SUBTICK,
  MAX_MEMORY_CHARS,
  MAX_RADIO_CHARS,
  OVERDRIVE_DURATION_BEATS,
  POWERUP_SPAWN_BEAT,
  PURE_DEMO_CAP,
  PURE_DEMO_REGEN_BEATS,
  PURE_KIT_SPEC,
  PURE_PLANK_CAP,
  PURE_PLANK_REGEN_BEATS,
  RESPAWN_TICKS,
  SMOKE_DURATION_BEATS,
  SMOKE_RADIUS,
  SMOKE_RANGE,
  SMOKE_SUBTICK,
  TAG_COOLDOWN_BEATS,
  THROW_LAND_SUBTICK,
  THROW_RELEASE_SUBTICK,
  TOTAL_SEATS,
  isInside,
  isOnOwnHalf,
  manhattan,
  tileIndex,
  type CommandOp,
  type Dir,
  type FlagState,
  type KitId,
  type MapFamily,
  type MatchConfig,
  type MatchEvent,
  type MatchState,
  type PlayerState,
  type RadioMessage,
  type ResolvedMatchConfig,
  type SeatCommand,
  type SeatDecision,
  type TeamId,
  type TeamSize,
  type Tile,
  type VerbTelemetry,
} from './types.ts';

function createEmptyTelemetry(): VerbTelemetry {
  const ops: CommandOp[] = [
    'wait',
    'look',
    'go',
    'tag',
    'pass',
    'throw',
    'place',
    'demo',
    'dig',
    'beacon',
    'smoke',
    'bola',
  ];
  const commands = {} as Record<CommandOp, [number, number]>;
  for (const op of ops) commands[op] = [0, 0];
  return {
    commands,
    tagsLanded: [0, 0],
    steals: [0, 0],
    captures: [0, 0],
    returns: [0, 0],
    drops: [0, 0],
    handoffs: [0, 0],
    throwsLaunched: [0, 0],
    throwsCaught: [0, 0],
    throwsIntercepted: [0, 0],
    beaconsPlaced: [0, 0],
    beaconsSmashed: [0, 0],
    smokesThrown: [0, 0],
    bolasLanded: [0, 0],
    planksPlaced: [0, 0],
    planksDemoed: [0, 0],
    dirtDug: [0, 0],
    radioSent: [0, 0],
    faults: [0, 0],
    illegalCommands: [0, 0],
  };
}

function resolveTeamKits(raw: readonly KitId[] | undefined, teamSize: TeamSize): KitId[] {
  const defaults =
    teamSize === 3
      ? DEFAULT_TEAM_KITS_3V3
      : teamSize === 4
        ? DEFAULT_TEAM_KITS_4V4
        : DEFAULT_TEAM_KITS;
  if (!raw || raw.length !== teamSize) return [...defaults];
  return raw.map((k) => (k in KITS ? k : 'runner'));
}

function resolveConfig(config: MatchConfig = {}): ResolvedMatchConfig {
  const family = config.family ?? 'twin_bridges';
  const teamSize: TeamSize = config.teamSize === 3 ? 3 : config.teamSize === 4 ? 4 : 6;
  const pureRules = Boolean(config.pureRules);
  const maxHp: 1 | 2 = pureRules ? 1 : config.maxHp === 2 ? 2 : 1;
  const enablePowerups = pureRules ? false : Boolean(config.enablePowerups);
  const powerupRound =
    typeof config.powerupRound === 'number' && Number.isSafeInteger(config.powerupRound) && config.powerupRound >= 1
      ? config.powerupRound
      : 1;
  const stopOnFirstCapture = Boolean(config.stopOnFirstCapture);
  const halfTicks = config.halfTicks ?? HALF_TICKS;
  if (!Number.isSafeInteger(halfTicks) || halfTicks <= 0 || halfTicks % BEAT !== 0) {
    throw new Error(`halfTicks must be a positive multiple of BEAT (${BEAT})`);
  }
  const limit = config.limit ?? halfTicks * 2;
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit % BEAT !== 0) {
    throw new Error(`limit must be a positive multiple of BEAT (${BEAT})`);
  }
  const swapSides = Boolean(config.swapSides);
  const kits: [KitId[], KitId[]] = [
    resolveTeamKits(config.kits?.[0], teamSize),
    resolveTeamKits(config.kits?.[1], teamSize),
  ];
  const strictOrders = Boolean(config.strictOrders);
  return {
    family,
    teamSize,
    pureRules,
    maxHp,
    enablePowerups,
    powerupRound,
    stopOnFirstCapture,
    halfTicks,
    limit,
    swapSides,
    kits,
    strictOrders,
  };
}

function makePlayer(
  id: number,
  team: TeamId,
  side: TeamId,
  kit: KitId,
  family: MapFamily,
  teamSize: TeamSize,
  maxHp: 1 | 2,
  pureRules: boolean
): PlayerState {
  const spec = pureRules ? PURE_KIT_SPEC : KITS[kit];
  const pos = spawnPosition(id, side, family, teamSize);
  return {
    id,
    team,
    side,
    kit,
    x: pos.x,
    z: pos.z,
    y: 0,
    facing: side === 0 ? 'E' : 'W',
    wait: 0,
    hp: maxHp,
    maxHp,
    overdriveTicks: 0,
    planks: spec.planks,
    demos: spec.demos,
    beacons: spec.beacons,
    smokes: spec.smokes,
    bolaCooldown: 0,
    tagCooldown: 0,
    slowedTicks: 0,
    carrying: null,
    last: 'Spawned',
  };
}

/**
 * Create a new deterministic Banner Run v2 match.
 */
export function createMatch(seed = 1, config: MatchConfig = {}): MatchState {
  const resolved = resolveConfig(config);
  const tiles = generateMap(seed, resolved.family);
  const players: PlayerState[] = [];
  const teamSize = resolved.teamSize;
  const totalSeats = teamSize * 2;

  for (let id = 0; id < totalSeats; id++) {
    const team: TeamId = id < teamSize ? 0 : 1;
    const side: TeamId = (resolved.swapSides ? 1 - team : team) as TeamId;
    const kit = resolved.kits[team][id % teamSize]!;
    players.push(makePlayer(id, team, side, kit, resolved.family, teamSize, resolved.maxHp, resolved.pureRules));
  }

  const makeFlag = (team: TeamId): FlagState => {
    const side: TeamId = (resolved.swapSides ? 1 - team : team) as TeamId;
    const h = homePosition(side, resolved.family);
    return {
      team,
      x: h[0],
      z: h[1],
      home: [h[0], h[1]],
      carrier: null,
      flight: null,
      flightY: null,
    };
  };

  return {
    seed,
    config: resolved,
    tick: 0,
    turn: 0,
    period: 1,
    score: [0, 0],
    tiles,
    players,
    flags: [makeFlag(0), makeFlag(1)],
    beacons: [],
    smokes: [],
    powerups: [],
    flagProgress: [999, 999],
    passLocks: [null, null],
    reenter: [[], []],
    inboxes: [[], []],
    memories: ['null', 'null'],
    nextEntitySeq: 1,
    events: [],
    telemetry: createEmptyTelemetry(),
    done: false,
  };
}

export function sameCommand(a: SeatCommand | undefined | null, b: SeatCommand | undefined | null): boolean {
  if (!a || !b || a.op !== b.op) return false;
  switch (a.op) {
    case 'wait':
      return true;
    case 'look':
      return b.op === 'look' && a.dir === b.dir;
    case 'tag':
    case 'pass':
    case 'bola':
      return (b.op === a.op) && a.target === b.target;
    case 'go':
    case 'throw':
    case 'place':
    case 'demo':
    case 'dig':
    case 'beacon':
    case 'smoke':
      return (b.op === a.op) && a.x === b.x && a.z === b.z;
    default:
      return false;
  }
}

export function setTeamMemory(state: MatchState, team: TeamId, memory: unknown): void {
  if (memory === undefined) return;
  try {
    const serialized = JSON.stringify(memory);
    if (typeof serialized === 'string' && serialized.length <= MAX_MEMORY_CHARS) {
      state.memories[team] = serialized;
    }
  } catch {
    // Ignore non-serializable memory
  }
}

/**
 * Applies a halftime kit re-draft cleanly right after the halftime transition (when period === 2 and tick === halfTicks).
 */
export function applyHalftimeKits(
  state: MatchState,
  newKits: { ember?: readonly KitId[]; tide?: readonly KitId[] }
): void {
  const teamSize = state.config.teamSize;
  const pure = state.config.pureRules;
  if (newKits.ember && newKits.ember.length === teamSize) {
    const resolved = resolveTeamKits(newKits.ember, teamSize);
    state.config.kits[0] = resolved;
    for (let i = 0; i < teamSize; i++) {
      const p = state.players[i]!;
      const k = resolved[i]!;
      const spec = pure ? PURE_KIT_SPEC : KITS[k];
      p.kit = k;
      p.planks = spec.planks;
      p.demos = spec.demos;
      p.beacons = spec.beacons;
      p.smokes = spec.smokes;
    }
  }
  if (newKits.tide && newKits.tide.length === teamSize) {
    const resolved = resolveTeamKits(newKits.tide, teamSize);
    state.config.kits[1] = resolved;
    for (let i = 0; i < teamSize; i++) {
      const p = state.players[teamSize + i]!;
      const k = resolved[i]!;
      const spec = pure ? PURE_KIT_SPEC : KITS[k];
      p.kit = k;
      p.planks = spec.planks;
      p.demos = spec.demos;
      p.beacons = spec.beacons;
      p.smokes = spec.smokes;
    }
  }
  invalidateViewCache(state);
}

function recordEvent(state: MatchState, event: Omit<MatchEvent, 'tick'>): void {
  state.events.push({ tick: state.tick, ...event });
}

function tileAt(state: MatchState, x: number, z: number): Tile | null {
  return isInside(x, z) ? state.tiles[tileIndex(x, z)]! : null;
}

function resetFlag(state: MatchState, f: FlagState): void {
  f.x = f.home[0];
  f.z = f.home[1];
  f.carrier = null;
  f.flight = null;
  f.flightY = null;
  state.reenter[f.team] = state.players
    .filter((p) => p.team !== f.team && p.wait === 0 && p.x === f.x && p.z === f.z)
    .map((p) => p.id);
}

function giveFlag(f: FlagState, p: PlayerState): void {
  f.carrier = p.id;
  f.x = p.x;
  f.z = p.z;
  f.flight = null;
  f.flightY = null;
  p.carrying = f.team;
}

function depositFlag(state: MatchState, p: PlayerState, f: FlagState): void {
  state.score[p.team]++;
  state.flagProgress[p.team] = 0;
  state.telemetry.captures[p.team]++;
  recordEvent(state, { type: 'capture', actor: p.id, team: p.team, flag: f.team, x: p.x, z: p.z });
  p.carrying = null;
  resetFlag(state, f);
  if (state.config.stopOnFirstCapture) {
    state.done = true;
  }
}

function dropFlag(state: MatchState, p: PlayerState, toVoid = false): void {
  if (p.carrying === null) return;
  const f = state.flags[p.carrying];
  p.carrying = null;
  f.carrier = null;
  state.telemetry.drops[p.team]++;
  recordEvent(state, { type: 'drop', actor: p.id, team: p.team, flag: f.team, x: p.x, z: p.z });
  if (toVoid || tileAt(state, p.x, p.z)?.kind === 'void') {
    resetFlag(state, f);
  } else {
    f.x = p.x;
    f.z = p.z;
  }
}

function shouldMoveAtSubTick(speed: number, sub: number): boolean {
  if (speed >= 6) return sub === 3 || sub === 6 || sub === 9 || sub === 12 || sub === 16 || sub === 20; // 6 steps (Overdrive Runner)
  if (speed === 5) return sub % 4 === 0; // 4, 8, 12, 16, 20 (5 steps)
  if (speed === 4) return sub % 5 === 0; // 5, 10, 15, 20 (4 steps)
  if (speed === 3) return sub % 6 === 0; // 6, 12, 18 (3 steps)
  return sub % 10 === 0; // 10, 20 (2 steps when bola-slowed)
}

function removeBeacon(state: MatchState, idx: number, actor: PlayerState): void {
  const b = state.beacons[idx]!;
  state.beacons.splice(idx, 1);
  state.telemetry.beaconsSmashed[actor.team]++;
  recordEvent(state, {
    type: 'beacon_smash',
    actor: actor.id,
    team: actor.team,
    x: b.x,
    z: b.z,
    beaconId: b.id,
  });
}

function performHalftime(state: MatchState): void {
  const teamSize = state.config.teamSize;
  const pure = state.config.pureRules;
  for (const p of state.players) {
    p.side = (1 - p.side) as TeamId;
    const sp = spawnPosition(p.id, p.side, state.config.family, teamSize);
    const spec = pure ? PURE_KIT_SPEC : KITS[p.kit];
    p.x = sp.x;
    p.z = sp.z;
    p.y = 0;
    p.facing = p.side === 0 ? 'E' : 'W';
    p.wait = 0;
    p.hp = p.maxHp;
    p.overdriveTicks = 0;
    p.carrying = null;
    p.planks = spec.planks;
    p.demos = spec.demos;
    p.beacons = spec.beacons;
    p.smokes = spec.smokes;
    p.bolaCooldown = 0;
    p.tagCooldown = 0;
    p.slowedTicks = 0;
    p.last = 'Halftime';
  }
  for (const f of state.flags) {
    const teamSide = state.players[f.team * teamSize]!.side;
    f.home = homePosition(teamSide, state.config.family);
    resetFlag(state, f);
  }
  state.passLocks = [null, null];
  state.smokes = [];
  state.powerups = [];
  state.period = 2;
  recordEvent(state, { type: 'halftime', period: 2 });
}

export interface StepBeatOptions {
  onSubTick?: (state: MatchState, subTick: number) => void;
}

/**
 * Advances the match by 1 full beat (BEAT = 20 deterministic sub-ticks).
 * Accepts 12 simultaneous seat decisions.
 */
export function stepBeat(
  state: MatchState,
  decisions: readonly SeatDecision[],
  options?: StepBeatOptions
): MatchState {
  if (state.done) {
    throw new Error('Match is already complete');
  }
  const teamSize = state.config.teamSize;
  const totalSeats = teamSize * 2;
  if (decisions.length !== totalSeats) {
    throw new Error(`Expected ${totalSeats} simultaneous seat decisions, got ${decisions.length}`);
  }

  interface ResolvedOrder {
    cmd: SeatCommand;
    path: Dir[];
    message: string;
  }

  const resolvedOrders: ResolvedOrder[] = new Array(totalSeats);

  for (let id = 0; id < totalSeats; id++) {
    const p = state.players[id]!;
    const raw = decisions[id];
    const { observation, paths } = getCachedSeatView(state, id);

    let cmd = observation.options.find((opt) => sameCommand(opt, raw?.command));
    if (!cmd) {
      if (state.config.strictOrders) {
        throw new Error(
          `Illegal command for seat ${id} at tick ${state.tick}: ${JSON.stringify(raw?.command)}`
        );
      }
      state.telemetry.illegalCommands[p.team]++;
      state.telemetry.faults[p.team]++;
      cmd = { op: 'wait' };
    }

    let message = '';
    if (typeof raw?.message === 'string') {
      const trimmed = raw.message.trim();
      if (trimmed.length > 0) {
        message = trimmed.slice(0, MAX_RADIO_CHARS);
      }
    }

    // Build path for 'go' or 'tag' chase
    let path: Dir[] = [];
    if (cmd.op === 'go') {
      path = [...(paths.get(tileIndex(cmd.x, cmd.z)) ?? [])];
    } else if (cmd.op === 'tag') {
      const targetObs = observation.players.find((pl) => pl.id === cmd.target);
      if (targetObs) {
        const direct = paths.get(tileIndex(targetObs.x, targetObs.z));
        if (direct && direct.length > 0) {
          path = [...direct];
        } else {
          let bestDist = manhattan(p.x, p.z, targetObs.x, targetObs.z);
          for (const [k, steps] of paths) {
            const tile = state.tiles[k]!;
            const d = manhattan(tile.x, tile.z, targetObs.x, targetObs.z);
            if (d < bestDist) {
              bestDist = d;
              path = [...steps];
            }
          }
        }
      }
    }

    state.telemetry.commands[cmd.op][p.team]++;
    if (!p.wait) {
      p.last = cmd.op;
    }

    resolvedOrders[id] = { cmd, path, message };
  }

  // Symmetric priority tie-breaking based on (seatSlot + side * teamSize)
  const priorities = state.players
    .map((p) => p.id)
    .sort((a, b) => {
      const pa = state.players[a]!;
      const pb = state.players[b]!;
      const keyA = (pa.id % teamSize) + pa.side * teamSize;
      const keyB = (pb.id % teamSize) + pb.side * teamSize;
      const ha = hash2(state.seed + state.turn * 31, keyA);
      const hb = hash2(state.seed + state.turn * 31, keyB);
      return ha !== hb ? ha - hb : keyA - keyB;
    });

  // Collect team radio messages for delivery on NEXT beat
  const nextInboxes: [RadioMessage[], RadioMessage[]] = [[], []];
  for (let id = 0; id < totalSeats; id++) {
    const msg = resolvedOrders[id]!.message;
    if (msg.length > 0) {
      const team = state.players[id]!.team;
      nextInboxes[team].push({ from: id, tick: state.tick, text: msg });
      state.telemetry.radioSent[team]++;
    }
  }

  // Advance BEAT = 20 deterministic sub-ticks
  for (let sub = 1; sub <= BEAT && !state.done; sub++) {
    state.tick++;

    // 1. Timers: respawn, bola slow, bola cooldown, smoke expiration
    for (const p of state.players) {
      if (p.wait > 0) {
        p.wait--;
        if (p.wait === 0) {
          const sp = spawnPosition(p.id, p.side, state.config.family, teamSize);
          p.x = sp.x;
          p.z = sp.z;
          p.y = 0;
          p.facing = p.side === 0 ? 'E' : 'W';
          p.hp = p.maxHp;
          p.overdriveTicks = 0;
          p.slowedTicks = 0;
          p.last = 'Respawned';
          recordEvent(state, { type: 'respawn', actor: p.id, team: p.team, x: p.x, z: p.z });
        }
      }
      if (p.slowedTicks > 0) p.slowedTicks--;
      if (p.bolaCooldown > 0) p.bolaCooldown--;
      if (p.tagCooldown > 0) p.tagCooldown--;
      if (p.overdriveTicks > 0) p.overdriveTicks--;
    }

    if (state.smokes.length > 0) {
      state.smokes = state.smokes.filter((sm) => sm.expiresTick > state.tick);
    }

    // 2. Sub-tick 1: look & pass
    if (sub === 1) {
      for (const id of priorities) {
        const p = state.players[id]!;
        const cmd = resolvedOrders[id]!.cmd;
        if (p.wait > 0) continue;
        if (cmd.op === 'look') {
          p.facing = cmd.dir;
        } else if (cmd.op === 'pass' && p.carrying !== null) {
          const mate = state.players[cmd.target]!;
          if (
            mate.wait === 0 &&
            mate.team === p.team &&
            mate.carrying === null &&
            manhattan(p.x, p.z, mate.x, mate.z) <= 1
          ) {
            const flag = state.flags[p.carrying];
            p.carrying = null;
            giveFlag(flag, mate);
            state.telemetry.handoffs[p.team]++;
            recordEvent(state, {
              type: 'handoff',
              actor: p.id,
              team: p.team,
              target: mate.id,
              flag: flag.team,
            });
          }
        }
      }
    }

    // 2b. Sub-tick 2: reactive smoke deployment (blocks sub-tick 4 bola & sub-tick 5 dist-2 lunge!)
    if (sub === SMOKE_SUBTICK) {
      for (const id of priorities) {
        const p = state.players[id]!;
        const cmd = resolvedOrders[id]!.cmd;
        if (p.wait > 0 || cmd.op !== 'smoke') continue;
        if (p.smokes <= 0 || !isInside(cmd.x, cmd.z)) continue;
        if (manhattan(p.x, p.z, cmd.x, cmd.z) > SMOKE_RANGE) continue;
        const idStr = `s_${p.team}_${cmd.x}_${cmd.z}_${state.tick}`;
        state.smokes.push({
          id: idStr,
          team: p.team,
          x: cmd.x,
          z: cmd.z,
          radius: SMOKE_RADIUS,
          createdTick: state.tick,
          expiresTick: state.tick + SMOKE_DURATION_BEATS * BEAT,
          createdBy: p.id,
        });
        p.smokes--;
        state.telemetry.smokesThrown[p.team]++;
        recordEvent(state, {
          type: 'smoke',
          actor: p.id,
          team: p.team,
          x: cmd.x,
          z: cmd.z,
          smokeId: idStr,
        });
      }
    }

    const smokeMask = state.smokes.length > 0 ? buildSmokeMask(state) : null;

    // 3. Sub-tick 4: bola & throw release (before sub-tick 4 movement so bola slows immediately)
    if (sub === BOLA_SUBTICK) {
      for (const id of priorities) {
        const p = state.players[id]!;
        const cmd = resolvedOrders[id]!.cmd;
        if (p.wait > 0 || cmd.op !== 'bola') continue;
        const kit = KITS[p.kit];
        if (!kit.hasBola || p.bolaCooldown > 0) continue;
        const target = state.players[cmd.target];
        if (!target || target.wait > 0 || target.team === p.team) continue;
        if (!isOnOwnHalf(p.side, target.x)) continue;
        if (smokeMask && smokeMask[tileIndex(target.x, target.z)] === 1) continue;
        const dx = target.x - p.x;
        const dz = target.z - p.z;
        if (dx * dx + dz * dz <= kit.bolaRange * kit.bolaRange) {
          target.slowedTicks = BOLA_DURATION_BEATS * BEAT;
          p.bolaCooldown = BOLA_COOLDOWN_BEATS * BEAT;
          state.telemetry.bolasLanded[p.team]++;
          recordEvent(state, {
            type: 'bola',
            actor: p.id,
            team: p.team,
            target: target.id,
            x: target.x,
            z: target.z,
          });
        }
      }
    }

    if (sub === THROW_RELEASE_SUBTICK) {
      for (const id of priorities) {
        const p = state.players[id]!;
        const cmd = resolvedOrders[id]!.cmd;
        if (p.wait > 0 || cmd.op !== 'throw' || p.carrying === null) continue;
        const dest = tileAt(state, cmd.x, cmd.z);
        if (!dest || dest.kind === 'void') continue;
        const flag = state.flags[p.carrying];
        const landTick = state.tick + (THROW_LAND_SUBTICK - THROW_RELEASE_SUBTICK);
        flag.flight = {
          thrower: p.id,
          fromX: p.x,
          fromY: p.y,
          fromZ: p.z,
          toX: dest.x,
          toY: dest.height,
          toZ: dest.z,
          releaseTick: state.tick,
          landTick,
        };
        flag.flightY = p.y + 1.2;
        flag.carrier = null;
        p.carrying = null;
        state.passLocks[flag.team] = { id: p.id, until: landTick + BEAT };
        state.telemetry.throwsLaunched[p.team]++;
        recordEvent(state, {
          type: 'throw',
          actor: p.id,
          team: p.team,
          flag: flag.team,
          x: dest.x,
          z: dest.z,
        });
      }
    }

    // 4. Movement sub-ticks (every 4-6 ticks based on speed/carry, or 10 when bola-slowed)
    for (const id of priorities) {
      const p = state.players[id]!;
      if (p.wait > 0) continue;
      const order = resolvedOrders[id]!;
      if (order.path.length === 0) continue;
      const spd = effectiveSpeed(p, state.config.pureRules);
      if (!shouldMoveAtSubTick(spd, sub)) continue;
      const dir = order.path.shift()!;
      const [dx, dz] = DIR_VECTORS[dir];
      const curTile = tileAt(state, p.x, p.z)!;
      const destTile = tileAt(state, p.x + dx, p.z + dz);
      p.facing = dir;
      if (!destTile || !canStep(curTile, destTile)) {
        p.last = 'Blocked';
        order.path = [];
        continue;
      }
      p.x = destTile.x;
      p.z = destTile.z;
      p.y = destTile.height;
    }

    // 5. Beacon stomp & Overdrive Relic claim checks
    if (state.beacons.length > 0) {
      for (const id of priorities) {
        const p = state.players[id]!;
        if (p.wait > 0) continue;
        const bIdx = state.beacons.findIndex(
          (b) => b.x === p.x && b.z === p.z && b.team !== p.team
        );
        if (bIdx !== -1) {
          removeBeacon(state, bIdx, p);
        }
      }
    }

    if (state.powerups.length > 0) {
      for (const id of priorities) {
        const p = state.players[id]!;
        if (p.wait > 0) continue;
        const pw = state.powerups.find((u) => u.active && u.x === p.x && u.z === p.z);
        if (pw) {
          pw.active = false;
          p.overdriveTicks = OVERDRIVE_DURATION_BEATS * BEAT;
          p.hp = p.maxHp;
          if (p.kit === 'engineer') {
            p.planks = Math.min(6, p.planks + 1);
            p.demos = Math.min(5, p.demos + 1);
          }
          recordEvent(state, {
            type: 'powerup_claim',
            actor: p.id,
            team: p.team,
            x: pw.x,
            z: pw.z,
          });
        }
      }
    }

    // 6. Tag checks
    const pure = state.config.pureRules;
    const taggedTargets = new Map<number, number>();
    for (const id of priorities) {
      const p = state.players[id]!;
      const cmd = resolvedOrders[id]!.cmd;
      if (p.wait > 0 || p.tagCooldown > 0 || cmd.op !== 'tag') continue;
      const target = state.players[cmd.target];
      if (!target || target.wait > 0 || target.team === p.team) continue;
      if (!isOnOwnHalf(p.side, target.x)) continue;
      if (!pure && p.kit !== 'interceptor' && target.carrying === null) continue;
      if (smokeMask && smokeMask[tileIndex(target.x, target.z)] === 1) continue;
      const range = pure ? PURE_KIT_SPEC.tagRange : KITS[p.kit].tagRange;
      const dist = manhattan(p.x, p.z, target.x, target.z);
      if (dist > range) continue;
      if (dist === 2 && sub < LUNGE_MIN_SUBTICK) continue;
      if (!taggedTargets.has(target.id)) {
        taggedTargets.set(target.id, p.id);
      }
    }

    for (const [targetId, taggerId] of taggedTargets) {
      const victim = state.players[targetId]!;
      const tagger = state.players[taggerId]!;
      tagger.tagCooldown = (pure ? 1 : TAG_COOLDOWN_BEATS) * BEAT;
      state.telemetry.tagsLanded[tagger.team]++;
      victim.hp = Math.max(0, victim.hp - 1);

      if (victim.hp > 0) {
        // 2-HP shield break: keep wounded carrier/runner moving without dropping flag
        victim.last = 'ShieldBreak';
        recordEvent(state, {
          type: 'shield_break',
          actor: taggerId,
          team: tagger.team,
          target: targetId,
          x: victim.x,
          z: victim.z,
        });
      } else {
        dropFlag(state, victim, false);
        victim.wait = RESPAWN_TICKS;
        victim.slowedTicks = 0;
        victim.overdriveTicks = 0;
        victim.last = 'Tagged';
        resolvedOrders[targetId]!.path = [];
        resolvedOrders[targetId]!.cmd = { op: 'wait' };
        recordEvent(state, {
          type: 'tag',
          actor: taggerId,
          team: tagger.team,
          target: targetId,
          x: victim.x,
          z: victim.z,
        });
      }
    }

    // 7. Flag flight updates, landing (sub-tick 14), pickups, returns, and captures
    for (const f of state.flags) {
      // Refresh reenter guard
      state.reenter[f.team] = state.reenter[f.team].filter((pid) => {
        const pl = state.players[pid]!;
        return pl.wait === 0 && pl.x === f.home[0] && pl.z === f.home[1];
      });

      if (f.flight !== null) {
        const fl = f.flight;
        const pt = flightPoint(fl, state.tick);
        f.x = symRoundStep(
          fl.fromX,
          fl.toX - fl.fromX,
          Math.round(Math.abs(pt.x - fl.fromX) * 1000),
          Math.max(1, Math.abs(fl.toX - fl.fromX) * 1000)
        );
        f.z = symRoundStep(
          fl.fromZ,
          fl.toZ - fl.fromZ,
          Math.round(Math.abs(pt.z - fl.fromZ) * 1000),
          Math.max(1, Math.abs(fl.toZ - fl.fromZ) * 1000)
        );
        f.flightY = pt.y;

        if (state.tick < fl.landTick) continue;

        // Landing at sub-tick 14
        f.x = fl.toX;
        f.z = fl.toZ;
        f.flight = null;
        f.flightY = null;

        const landingTile = tileAt(state, f.x, f.z);
        const throwerTeam = state.players[fl.thrower]!.team;
        const touch = priorities
          .map((pid) => state.players[pid]!)
          .filter((pl) => pl.wait === 0 && pl.x === f.x && pl.z === f.z);
        const owner = touch.find((pl) => pl.team === f.team);
        const catcher = touch.find(
          (pl) => pl.team !== f.team && pl.id !== fl.thrower && pl.carrying === null
        );
        const adjacentInterceptor =
          !owner && !catcher
            ? priorities
                .map((pid) => state.players[pid]!)
                .find(
                  (pl) =>
                    pl.wait === 0 &&
                    pl.team !== throwerTeam &&
                    manhattan(pl.x, pl.z, f.x, f.z) <= 1
                )
            : undefined;

        if (!landingTile || landingTile.kind === 'void') {
          recordEvent(state, {
            type: 'land',
            actor: fl.thrower,
            team: throwerTeam,
            flag: f.team,
            x: f.x,
            z: f.z,
            result: 'void',
          });
          resetFlag(state, f);
        } else if (owner) {
          state.telemetry.throwsIntercepted[owner.team]++;
          recordEvent(state, {
            type: 'intercept',
            actor: owner.id,
            team: owner.team,
            flag: f.team,
            x: f.x,
            z: f.z,
          });
          resetFlag(state, f);
        } else if (catcher) {
          giveFlag(f, catcher);
          state.telemetry.throwsCaught[catcher.team]++;
          recordEvent(state, {
            type: 'catch',
            actor: catcher.id,
            team: catcher.team,
            flag: f.team,
            x: f.x,
            z: f.z,
          });
          const [hx, hz] = homePosition(catcher.side, state.config.family);
          if (catcher.x === hx && catcher.z === hz) {
            depositFlag(state, catcher, f);
          }
        } else if (adjacentInterceptor) {
          state.telemetry.throwsIntercepted[adjacentInterceptor.team]++;
          recordEvent(state, {
            type: 'intercept',
            actor: adjacentInterceptor.id,
            team: adjacentInterceptor.team,
            flag: f.team,
            x: f.x,
            z: f.z,
          });
          if (adjacentInterceptor.team === f.team) {
            resetFlag(state, f);
          } else if (adjacentInterceptor.carrying === null) {
            giveFlag(f, adjacentInterceptor);
          }
        } else {
          recordEvent(state, {
            type: 'land',
            actor: fl.thrower,
            team: throwerTeam,
            flag: f.team,
            x: f.x,
            z: f.z,
            result: 'loose',
          });
        }
        continue;
      }

      if (f.carrier !== null) {
        const carrier = state.players[f.carrier]!;
        f.x = carrier.x;
        f.z = carrier.z;
        const [hx, hz] = homePosition(carrier.side, state.config.family);
        const distHome = manhattan(carrier.x, carrier.z, hx, hz);
        if (distHome < state.flagProgress[carrier.team]) {
          state.flagProgress[carrier.team] = distHome;
        }
        if (carrier.x === hx && carrier.z === hz) {
          depositFlag(state, carrier, f);
        }
      } else {
        const touch = priorities
          .map((pid) => state.players[pid]!)
          .filter((pl) => pl.wait === 0 && pl.x === f.x && pl.z === f.z);

        // Friendly loose-flag return only triggers at sub === BEAT, allowing trailing attackers to scoop mid-beat
        const isAwayFromHome = f.x !== f.home[0] || f.z !== f.home[1];
        const returner =
          sub === BEAT && isAwayFromHome ? touch.find((pl) => pl.team === f.team) : undefined;
        if (returner) {
          state.telemetry.returns[returner.team]++;
          recordEvent(state, {
            type: 'return',
            actor: returner.id,
            team: returner.team,
            flag: f.team,
            x: f.x,
            z: f.z,
          });
          resetFlag(state, f);
          continue;
        }

        const lock = state.passLocks[f.team];
        const taker = touch.find(
          (pl) =>
            pl.team !== f.team &&
            pl.carrying === null &&
            !state.reenter[f.team].includes(pl.id) &&
            !(lock !== null && lock.id === pl.id && state.tick < lock.until)
        );
        if (taker) {
          giveFlag(f, taker);
          state.telemetry.steals[taker.team]++;
          recordEvent(state, {
            type: 'steal',
            actor: taker.id,
            team: taker.team,
            flag: f.team,
            x: f.x,
            z: f.z,
          });
        }
      }
    }

    // 8. Sub-tick 20: place, demo, dig, beacon (smoke moved to sub-tick 2)
    if (sub === BEAT) {
      for (const id of priorities) {
        const p = state.players[id]!;
        const cmd = resolvedOrders[id]!.cmd;
        if (p.wait > 0) continue;

        if (cmd.op === 'place') {
          if (p.planks <= 0 || manhattan(p.x, p.z, cmd.x, cmd.z) !== 1) continue;
          const t = tileAt(state, cmd.x, cmd.z);
          if (!t || t.kind !== 'void' || t.fixedSurface) continue;
          const occupied =
            state.players.some((a) => a.wait === 0 && a.x === cmd.x && a.z === cmd.z) ||
            state.flags.some((f) => f.carrier === null && f.flight === null && f.x === cmd.x && f.z === cmd.z);
          if (occupied) continue;
          state.tiles[tileIndex(cmd.x, cmd.z)] = { x: cmd.x, z: cmd.z, kind: 'plank', height: 0 };
          p.planks--;
          state.telemetry.planksPlaced[p.team]++;
          recordEvent(state, { type: 'place', actor: p.id, team: p.team, x: cmd.x, z: cmd.z });
        } else if (cmd.op === 'demo') {
          const canDemo = state.config.pureRules ? true : KITS[p.kit].canDemo;
          if (!canDemo || manhattan(p.x, p.z, cmd.x, cmd.z) !== 1) continue;
          // Smashing an adjacent enemy beacon is free (does not spend demos)
          const bIdx = state.beacons.findIndex(
            (b) => b.x === cmd.x && b.z === cmd.z && b.team !== p.team
          );
          if (bIdx !== -1) {
            removeBeacon(state, bIdx, p);
          }
          const t = tileAt(state, cmd.x, cmd.z);
          if (p.demos > 0 && t && t.kind === 'plank' && !t.fixedSurface) {
            state.tiles[tileIndex(cmd.x, cmd.z)] = { x: cmd.x, z: cmd.z, kind: 'void', height: 0 };
            p.demos--;
            state.telemetry.planksDemoed[p.team]++;
            recordEvent(state, { type: 'demo', actor: p.id, team: p.team, x: cmd.x, z: cmd.z });
            // Any beacon left on destroyed plank is lost
            const anyBIdx = state.beacons.findIndex((b) => b.x === cmd.x && b.z === cmd.z);
            if (anyBIdx !== -1) {
              state.beacons.splice(anyBIdx, 1);
            }
            // Any active player standing on the demoed plank falls into the chasm
            for (const other of state.players) {
              if (other.wait === 0 && other.x === cmd.x && other.z === cmd.z) {
                dropFlag(state, other, true);
                other.wait = RESPAWN_TICKS;
                other.hp = 0;
                other.slowedTicks = 0;
                other.overdriveTicks = 0;
                other.last = 'Fell';
                recordEvent(state, {
                  type: 'void_fall',
                  actor: p.id,
                  team: p.team,
                  target: other.id,
                  x: cmd.x,
                  z: cmd.z,
                });
              }
            }
            // Any loose flag on the demoed plank resets home
            for (const f of state.flags) {
              if (f.carrier === null && f.flight === null && f.x === cmd.x && f.z === cmd.z) {
                resetFlag(state, f);
              }
            }
          }
        } else if (cmd.op === 'dig') {
          if (manhattan(p.x, p.z, cmd.x, cmd.z) !== 1) continue;
          const bIdx = state.beacons.findIndex(
            (b) => b.x === cmd.x && b.z === cmd.z && b.team !== p.team
          );
          if (bIdx !== -1) {
            const b = state.beacons[bIdx]!;
            b.hp -= 1;
            if (b.hp <= 0) {
              removeBeacon(state, bIdx, p);
            } else {
              recordEvent(state, {
                type: 'beacon_damage',
                actor: p.id,
                team: p.team,
                x: b.x,
                z: b.z,
                beaconId: b.id,
              });
            }
          }
          const t = tileAt(state, cmd.x, cmd.z);
          if (t && t.kind === 'dirt') {
            state.tiles[tileIndex(cmd.x, cmd.z)] = { x: cmd.x, z: cmd.z, kind: 'grass', height: 0 };
            for (const other of state.players) {
              if (other.wait === 0 && other.x === cmd.x && other.z === cmd.z) {
                other.y = 0;
              }
            }
            for (const b of state.beacons) {
              if (b.x === cmd.x && b.z === cmd.z) {
                b.y = 0;
              }
            }
            state.telemetry.dirtDug[p.team]++;
            recordEvent(state, { type: 'dig', actor: p.id, team: p.team, x: cmd.x, z: cmd.z });
          }
        } else if (cmd.op === 'beacon') {
          if (p.beacons <= 0 || manhattan(p.x, p.z, cmd.x, cmd.z) !== 1) continue;
          const t = tileAt(state, cmd.x, cmd.z);
          if (!t || t.kind === 'void' || t.kind === 'home') continue;
          const exists = state.beacons.some((b) => b.x === cmd.x && b.z === cmd.z);
          if (exists) continue;
          const idStr = `b_${p.team}_${cmd.x}_${cmd.z}_${state.tick}`;
          state.beacons.push({
            id: idStr,
            team: p.team,
            x: cmd.x,
            z: cmd.z,
            y: t.height,
            hp: BEACON_MAX_HP,
            radius: BEACON_RADIUS,
            placedTick: state.tick,
            placedBy: p.id,
          });
          p.beacons--;
          state.telemetry.beaconsPlaced[p.team]++;
          recordEvent(state, {
            type: 'beacon_place',
            actor: p.id,
            team: p.team,
            x: cmd.x,
            z: cmd.z,
            beaconId: idStr,
          });
        }
      }
    }

    // 9. Automatic halftime at tick === halfTicks
    if (!state.done && state.period === 1 && state.tick === state.config.halfTicks && state.tick < state.config.limit) {
      performHalftime(state);
    }

    // 10. Done check
    state.done = state.done || state.tick >= state.config.limit;
    options?.onSubTick?.(state, sub);
  }

  state.inboxes = nextInboxes;
  state.turn++;

  // On broken_river, regenerate planks & demos so destroying bridges never permanently soft-locks the match.
  if (state.config.family === 'broken_river' && !state.done && state.turn > 0) {
    if (state.config.pureRules) {
      const regenPlank = state.turn % PURE_PLANK_REGEN_BEATS === 0;
      const regenDemo = state.turn % PURE_DEMO_REGEN_BEATS === 0;
      if (regenPlank || regenDemo) {
        for (const p of state.players) {
          if (regenPlank && p.planks < PURE_PLANK_CAP) {
            p.planks = Math.min(PURE_PLANK_CAP, p.planks + 1);
          }
          if (regenDemo && p.demos < PURE_DEMO_CAP) {
            p.demos = Math.min(PURE_DEMO_CAP, p.demos + 1);
          }
        }
      }
    } else {
      const regenPlank = state.turn % 5 === 0;
      const regenDemo = state.turn % 8 === 0;
      if (regenPlank || regenDemo) {
        for (const p of state.players) {
          if (p.kit !== 'engineer') continue;
          if (regenPlank && p.planks < KITS.engineer.planks) {
            p.planks = Math.min(KITS.engineer.planks, p.planks + 1);
          }
          if (regenDemo && p.demos < KITS.engineer.demos) {
            p.demos = Math.min(KITS.engineer.demos, p.demos + 1);
          }
        }
      }
    }
  }

  // Spawn Overdrive Relic at Beat 6 (visible at start of Beat 6) on North (23,4) [odd rounds] or South (24,19) [even rounds]
  if (
    state.config.enablePowerups &&
    !state.done &&
    state.turn === POWERUP_SPAWN_BEAT &&
    state.powerups.length === 0
  ) {
    const oddRound = state.config.powerupRound % 2 === 1;
    let px = oddRound ? 23 : 24;
    const pz = oddRound ? 4 : 19;
    if (tileAt(state, px, pz)?.kind === 'void') {
      px = oddRound ? 21 : 26;
    }
    state.powerups.push({
      id: state.nextEntitySeq++,
      kind: 'overdrive',
      x: px,
      z: pz,
      active: true,
    });
    recordEvent(state, { type: 'powerup_spawn', x: px, z: pz });
  }

  invalidateViewCache(state);
  return state;
}

/**
 * Creates a fresh round from a completed previous round: swaps sides, advances powerupRound,
 * resets players/flags/HP/inventories/cooldowns/beacons/smokes, and preserves all terrain scars
 * (built/broken river planks & dug dirt walls) from `prevState.tiles`.
 */
export function createRoundFromPrevious(
  prevState: MatchState,
  nextConfig: Partial<MatchConfig> = {}
): MatchState {
  const merged: MatchConfig = {
    family: prevState.config.family,
    teamSize: prevState.config.teamSize,
    pureRules: prevState.config.pureRules,
    maxHp: prevState.config.maxHp,
    enablePowerups: prevState.config.enablePowerups,
    powerupRound: prevState.config.powerupRound + 1,
    stopOnFirstCapture: prevState.config.stopOnFirstCapture,
    halfTicks: prevState.config.halfTicks,
    limit: prevState.config.limit,
    swapSides: !prevState.config.swapSides,
    kits: [prevState.config.kits[0], prevState.config.kits[1]],
    strictOrders: prevState.config.strictOrders,
    ...nextConfig,
  };

  const next = createMatch(prevState.seed, merged);
  next.tiles = prevState.tiles.map((t) => ({ ...t }));

  // Ensure home pedestals and spawn tiles remain walkable
  for (const side of [0, 1] as const) {
    const [hx, hz] = homePosition(side, next.config.family);
    next.tiles[tileIndex(hx, hz)] = { x: hx, z: hz, kind: 'home', height: 0, fixedSurface: true };
    for (let slot = 0; slot < next.config.teamSize; slot++) {
      const sp = spawnPosition(slot, side, next.config.family, next.config.teamSize);
      const cur = next.tiles[tileIndex(sp.x, sp.z)]!;
      if (cur.kind === 'void' || cur.height !== 0) {
        next.tiles[tileIndex(sp.x, sp.z)] = { x: sp.x, z: sp.z, kind: 'grass', height: 0 };
      }
    }
  }

  invalidateViewCache(next);
  return next;
}

export interface FlagProgressTiebreak {
  winner: TeamId | null;
  emberBestDist: number;
  tideBestDist: number;
}

/**
 * Computes objective tiebreak from each team's closest distance achieved carrying the enemy flag
 * toward home during the round (lower distance wins).
 */
export function computeFlagProgressTiebreak(state: MatchState): FlagProgressTiebreak {
  const emberBestDist = state.flagProgress[0];
  const tideBestDist = state.flagProgress[1];
  if (state.score[0] !== state.score[1]) {
    return {
      winner: state.score[0] > state.score[1] ? 0 : 1,
      emberBestDist,
      tideBestDist,
    };
  }
  const winner: TeamId | null =
    emberBestDist < tideBestDist ? 0 : tideBestDist < emberBestDist ? 1 : null;
  return { winner, emberBestDist, tideBestDist };
}
