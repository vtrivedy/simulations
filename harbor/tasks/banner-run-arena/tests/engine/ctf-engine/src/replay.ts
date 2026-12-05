import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { applyHalftimeKits, createMatch, setTeamMemory, stepBeat } from './engine.ts';
import { observeTeam } from './fog.ts';
import { stateHash } from './invariants.ts';
import { fnv1a64Hex } from './rng.ts';
import {
  compileTeamBot,
  validateTeamDecision,
  type CompiledTeamBot,
  type SandboxOptions,
} from './sandbox.ts';
import {
  BEAT,
  TOTAL_SEATS,
  type KitId,
  type MatchConfig,
  type MatchState,
  type ReplayFrame,
  type ReplayRecord,
  type SeatDecision,
  type TeamDecision,
  type TeamId,
  type TeamObservation,
  type Tile,
  type TileDiff,
} from './types.ts';

export type NativeTeamController = (obs: TeamObservation, memory: unknown) => TeamDecision;
export type TeamController = NativeTeamController | CompiledTeamBot | string;

export interface HalftimeHookContext {
  state: MatchState;
  beat: number;
  emberObs: TeamObservation;
  tideObs: TeamObservation;
}

export interface HalftimeAdjustment {
  emberKits?: readonly KitId[];
  tideKits?: readonly KitId[];
  emberController?: TeamController;
  tideController?: TeamController;
}

export interface RunMatchOptions {
  sandboxOptions?: SandboxOptions;
  onBeat?: (state: MatchState, frame: ReplayFrame) => void;
  onHalftime?: (ctx: HalftimeHookContext) => HalftimeAdjustment | void;
  recordFrames?: boolean;
}

interface ActiveController {
  kind: 'native' | 'sandbox';
  hash: string;
  ownedSandbox: boolean;
  nativeFn?: NativeTeamController;
  bot?: CompiledTeamBot;
}

function isCompiledBot(c: TeamController): c is CompiledTeamBot {
  return typeof c === 'object' && c !== null && typeof (c as CompiledTeamBot).decide === 'function';
}

function resolveController(
  ctrl: TeamController,
  sandboxOptions?: SandboxOptions
): ActiveController {
  if (typeof ctrl === 'string') {
    const bot = compileTeamBot(ctrl, sandboxOptions);
    return { kind: 'sandbox', hash: bot.codeHash, ownedSandbox: true, bot };
  }
  if (isCompiledBot(ctrl)) {
    return { kind: 'sandbox', hash: ctrl.codeHash, ownedSandbox: false, bot: ctrl };
  }
  const hash = fnv1a64Hex(ctrl.toString());
  return { kind: 'native', hash, ownedSandbox: false, nativeFn: ctrl };
}

function disposeController(ac: ActiveController): void {
  if (ac.ownedSandbox && ac.bot) {
    ac.bot.dispose();
  }
}

function invokeController(
  ac: ActiveController,
  state: MatchState,
  team: TeamId,
  obs: TeamObservation
): SeatDecision[] {
  if (ac.kind === 'sandbox' && ac.bot) {
    const res = ac.bot.decide(obs, obs.memory);
    if (res.hasMemoryUpdate) {
      setTeamMemory(state, team, res.memory);
    }
    if (!res.ok) {
      state.telemetry.faults[team] += res.faults;
    } else if (res.illegalCommands > 0) {
      state.telemetry.illegalCommands[team] += res.illegalCommands;
      state.telemetry.faults[team] += 1;
    }
    return res.decisions;
  }

  if (ac.nativeFn) {
    try {
      const raw = ac.nativeFn(obs, obs.memory);
      const validated = validateTeamDecision(obs, raw);
      if (validated.hasMemoryUpdate) {
        setTeamMemory(state, team, validated.memory);
      }
      if (validated.illegalCommands > 0) {
        state.telemetry.illegalCommands[team] += validated.illegalCommands;
        state.telemetry.faults[team] += 1;
      }
      return validated.decisions;
    } catch {
      state.telemetry.faults[team] += 1;
      return obs.seats.map(() => ({ command: { op: 'wait' as const } }));
    }
  }

  return obs.seats.map(() => ({ command: { op: 'wait' as const } }));
}

function computeTileDiffs(prevTiles: readonly Tile[], nextTiles: readonly Tile[]): TileDiff[] {
  const diffs: TileDiff[] = [];
  for (let i = 0; i < nextTiles.length; i++) {
    const a = prevTiles[i]!;
    const b = nextTiles[i]!;
    if (a.kind !== b.kind || a.height !== b.height) {
      diffs.push({ x: b.x, z: b.z, kind: b.kind, height: b.height });
    }
  }
  return diffs;
}

function cloneTiles(tiles: readonly Tile[]): Tile[] {
  return tiles.map((t) => ({ ...t }));
}

function makeFrame(
  state: MatchState,
  beat: number,
  prevTiles: readonly Tile[],
  orders: SeatDecision[],
  eventStartIdx: number
): ReplayFrame {
  return {
    beat,
    tick: state.tick,
    period: state.period,
    score: [state.score[0], state.score[1]],
    players: state.players.map((p) => ({ ...p })),
    flags: [
      {
        ...state.flags[0],
        home: [state.flags[0].home[0], state.flags[0].home[1]],
        flight: state.flags[0].flight ? { ...state.flags[0].flight } : null,
      },
      {
        ...state.flags[1],
        home: [state.flags[1].home[0], state.flags[1].home[1]],
        flight: state.flags[1].flight ? { ...state.flags[1].flight } : null,
      },
    ],
    beacons: state.beacons.map((b) => ({ ...b })),
    smokes: state.smokes.map((sm) => ({ ...sm })),
    powerups: state.powerups.map((pw) => ({ ...pw })),
    tileDiffs: computeTileDiffs(prevTiles, state.tiles),
    orders: orders.map((o) => (o.message ? { command: { ...o.command }, message: o.message } : { command: { ...o.command } })),
    radio: [
      state.inboxes[0].map((m) => ({ ...m })),
      state.inboxes[1].map((m) => ({ ...m })),
    ],
    events: state.events.slice(eventStartIdx).map((e) => ({ ...e })),
    stateHash: stateHash(state),
  };
}

function continueMatch(
  state: MatchState,
  initialConfig: MatchState['config'],
  initialTiles: Tile[],
  priorFrames: ReplayFrame[],
  emberCtrl: TeamController,
  tideCtrl: TeamController,
  options: RunMatchOptions = {},
  initialHalftimeKits?: [KitId[], KitId[]]
): ReplayRecord {
  let activeEmber = resolveController(emberCtrl, options.sandboxOptions);
  let activeTide = resolveController(tideCtrl, options.sandboxOptions);
  const controllerHashes: [string, string] = [activeEmber.hash, activeTide.hash];
  const recordFrames = options.recordFrames !== false;
  const frames: ReplayFrame[] = [...priorFrames];
  let halftimeKits: [KitId[], KitId[]] | undefined = initialHalftimeKits;
  let prevTiles = cloneTiles(state.tiles);

  try {
    while (!state.done) {
      const beatIndex = state.turn;
      const eventStart = state.events.length;
      const emberObs = observeTeam(state, 0);
      const tideObs = observeTeam(state, 1);

      const emberOrders = invokeController(activeEmber, state, 0, emberObs);
      const tideOrders = invokeController(activeTide, state, 1, tideObs);
      const allOrders: SeatDecision[] = [...emberOrders, ...tideOrders];

      stepBeat(state, allOrders);

      // Halftime hook fires immediately after the beat that crosses halfTicks
      if (
        state.period === 2 &&
        state.tick === state.config.halfTicks &&
        !state.done &&
        options.onHalftime
      ) {
        const postEmberObs = observeTeam(state, 0);
        const postTideObs = observeTeam(state, 1);
        const adj = options.onHalftime({
          state,
          beat: state.turn,
          emberObs: postEmberObs,
          tideObs: postTideObs,
        });
        if (adj) {
          if (adj.emberKits || adj.tideKits) {
            applyHalftimeKits(state, { ember: adj.emberKits, tide: adj.tideKits });
            halftimeKits = [[...state.config.kits[0]], [...state.config.kits[1]]];
          }
          if (adj.emberController) {
            disposeController(activeEmber);
            activeEmber = resolveController(adj.emberController, options.sandboxOptions);
          }
          if (adj.tideController) {
            disposeController(activeTide);
            activeTide = resolveController(adj.tideController, options.sandboxOptions);
          }
        }
      }

      if (recordFrames || options.onBeat) {
        const frame = makeFrame(state, beatIndex, prevTiles, allOrders, eventStart);
        if (recordFrames) frames.push(frame);
        options.onBeat?.(state, frame);
      }
      prevTiles = cloneTiles(state.tiles);
    }
  } finally {
    disposeController(activeEmber);
    disposeController(activeTide);
  }

  const winner: TeamId | 'draw' =
    state.score[0] > state.score[1]
      ? 0
      : state.score[1] > state.score[0]
        ? 1
        : 'draw';

  return {
    version: 'ctf.v2',
    seed: state.seed,
    family: initialConfig.family,
    config: structuredClone(initialConfig),
    initialTiles,
    controllerHashes,
    ...(halftimeKits ? { halftimeKits } : {}),
    finalScore: [state.score[0], state.score[1]],
    winner,
    finalHash: stateHash(state),
    telemetry: structuredClone(state.telemetry),
    frames,
  };
}

/**
 * Runs a complete deterministic Banner Run v2 match from tick 0 to `limit`.
 */
export function runMatch(
  seed: number,
  config: MatchConfig,
  emberController: TeamController,
  tideController: TeamController,
  options: RunMatchOptions = {}
): ReplayRecord {
  const state = createMatch(seed, config);
  const initialConfig = structuredClone(state.config);
  const initialTiles = cloneTiles(state.tiles);
  return continueMatch(
    state,
    initialConfig,
    initialTiles,
    [],
    emberController,
    tideController,
    options
  );
}

export interface ForkOverrides {
  emberController: TeamController;
  tideController: TeamController;
  ordersAtBeat?: SeatDecision[];
  kits?: { ember?: readonly KitId[]; tide?: readonly KitId[] };
  onHalftime?: RunMatchOptions['onHalftime'];
  onBeat?: RunMatchOptions['onBeat'];
  sandboxOptions?: SandboxOptions;
  recordFrames?: boolean;
}

/**
 * Exact Astra-style counterfactual fork from any beat index of an existing ReplayRecord.
 * Reconstructs the exact state at `beatIndex` by replaying recorded orders and verifying
 * `stateHash` parity before continuing with overridden controllers/orders.
 */
export function forkAtBeat(
  replay: ReplayRecord,
  beatIndex: number,
  overrides: ForkOverrides
): ReplayRecord {
  if (!Number.isInteger(beatIndex) || beatIndex < 0 || beatIndex > replay.frames.length) {
    throw new Error(`Invalid fork beatIndex ${beatIndex} (frames: ${replay.frames.length})`);
  }

  const state = createMatch(replay.seed, replay.config);
  const initialConfig = structuredClone(state.config);
  const initialTiles = cloneTiles(state.tiles);
  const priorFrames: ReplayFrame[] = [];

  for (let b = 0; b < beatIndex; b++) {
    const recFrame = replay.frames[b]!;
    stepBeat(state, recFrame.orders);
    if (
      replay.halftimeKits &&
      state.period === 2 &&
      state.tick === state.config.halfTicks &&
      !state.done
    ) {
      applyHalftimeKits(state, {
        ember: replay.halftimeKits[0],
        tide: replay.halftimeKits[1],
      });
    }
    const h = stateHash(state);
    if (h !== recFrame.stateHash) {
      throw new Error(
        `Fork replay divergence at beat ${b}: expected hash ${recFrame.stateHash}, got ${h}`
      );
    }
    priorFrames.push(structuredClone(recFrame));
  }

  if (overrides.kits) {
    applyHalftimeKits(state, overrides.kits);
  }

  // Optional single-beat order override at the exact fork beat
  if (overrides.ordersAtBeat && !state.done) {
    const totalSeats = state.config.teamSize * 2;
    if (overrides.ordersAtBeat.length !== totalSeats) {
      throw new Error(`ordersAtBeat must contain ${totalSeats} SeatDecisions`);
    }
    const prevTiles = cloneTiles(state.tiles);
    const eventStart = state.events.length;
    const bIdx = state.turn;
    stepBeat(state, overrides.ordersAtBeat);
    const frame = makeFrame(state, bIdx, prevTiles, overrides.ordersAtBeat, eventStart);
    if (overrides.recordFrames !== false) priorFrames.push(frame);
    overrides.onBeat?.(state, frame);
  }

  return continueMatch(
    state,
    initialConfig,
    initialTiles,
    priorFrames,
    overrides.emberController,
    overrides.tideController,
    {
      sandboxOptions: overrides.sandboxOptions,
      onHalftime: overrides.onHalftime,
      onBeat: overrides.onBeat,
      recordFrames: overrides.recordFrames,
    },
    replay.halftimeKits
  );
}

/**
 * Save a ReplayRecord as gzip-compressed JSON.
 */
export function saveReplayGz(filePath: string, replay: ReplayRecord): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const json = JSON.stringify(replay);
  const gz = gzipSync(Buffer.from(json, 'utf8'));
  writeFileSync(filePath, gz);
}

/**
 * Load a gzip-compressed ReplayRecord from disk.
 */
export function loadReplayGz(filePath: string): ReplayRecord {
  const gz = readFileSync(filePath);
  const json = gunzipSync(gz).toString('utf8');
  return JSON.parse(json) as ReplayRecord;
}

export { BEAT };
