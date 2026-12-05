import { parentPort, workerData } from 'node:worker_threads';
import {
  DEPTH,
  compileTeamBot,
  runMatch,
  tileIndex,
  verifyMapConnectivity,
  type KitId,
  type MapFamily,
  type MatchState,
  type ReplayFrame,
  type TeamId,
  type VerbTelemetry,
} from '../../ctf-engine/src/index.ts';
import { BASELINE_BY_ID, type BaselineId } from '../src/baselines.ts';
import { CHEESE_BOT_BY_ID, type CheeseBotId } from './cheese-bots.ts';

export interface DiagnosticMatchSpec {
  id: string;
  block: 'baseline_rr' | 'cheese_vs_baseline' | 'cheese_vs_cheese';
  ember: string;
  tide: string;
  seed: number;
  family: MapFamily;
  swapSides?: boolean;
}

export interface DiagnosticMatchResult {
  id: string;
  block: DiagnosticMatchSpec['block'];
  ember: string;
  tide: string;
  seed: number;
  family: MapFamily;
  score: [number, number];
  firstHalfScore: [number, number];
  secondHalfScore: [number, number];
  winner: TeamId | 'draw';
  emberPoints: number;
  tidePoints: number;
  telemetry: VerbTelemetry;
  tagsByKit: {
    runner: [number, number];
    engineer: [number, number];
    interceptor: [number, number];
  };
  carrierTags: [number, number];
  voidFalls: [number, number];
  throwsOverChasm: [number, number];
  riverDisconnectedBeats: number;
  firstDisconnectedBeat: number | null;
  minWalkableCrossings: number;
  endWalkableCrossings: number;
  maxBeaconsAlive: [number, number];
  maxActiveSmokes: number;
  elapsedMs: number;
}

function resolveControllerSpec(id: string): { kits: readonly KitId[]; code: string } {
  const base = (BASELINE_BY_ID as Record<string, (typeof BASELINE_BY_ID)[BaselineId] | undefined>)[id];
  if (base) return { kits: base.kits, code: base.code };
  const cheese = (CHEESE_BOT_BY_ID as Record<string, (typeof CHEESE_BOT_BY_ID)[CheeseBotId] | undefined>)[id];
  if (cheese) return { kits: cheese.kits, code: cheese.code };
  throw new Error(`Unknown entrant: ${id}`);
}

function countWalkableRiverCrossings(state: MatchState): number {
  let count = 0;
  for (let z = 0; z < DEPTH; z++) {
    let ok = true;
    for (let x = 22; x <= 25; x++) {
      if (state.tiles[tileIndex(x, z)]!.kind === 'void') {
        ok = false;
        break;
      }
    }
    if (ok) count++;
  }
  return count;
}

function runSingleDiagnosticMatch(spec: DiagnosticMatchSpec): DiagnosticMatchResult {
  const t0 = performance.now();
  const emberSpec = resolveControllerSpec(spec.ember);
  const tideSpec = resolveControllerSpec(spec.tide);

  const emberBot = compileTeamBot(emberSpec.code, { timeoutMs: 120 });
  const tideBot = compileTeamBot(tideSpec.code, { timeoutMs: 120 });

  let firstHalfScore: [number, number] = [0, 0];
  let capturedHalftime = false;

  const tagsByKit: DiagnosticMatchResult['tagsByKit'] = {
    runner: [0, 0],
    engineer: [0, 0],
    interceptor: [0, 0],
  };
  const carrierTags: [number, number] = [0, 0];
  const voidFalls: [number, number] = [0, 0];
  const throwsOverChasm: [number, number] = [0, 0];

  let riverDisconnectedBeats = 0;
  let firstDisconnectedBeat: number | null = null;
  let minWalkableCrossings = 99;
  let endWalkableCrossings = 0;
  const maxBeaconsAlive: [number, number] = [0, 0];
  let maxActiveSmokes = 0;

  try {
    const replay = runMatch(
      spec.seed,
      {
        family: spec.family,
        kits: [[...emberSpec.kits], [...tideSpec.kits]],
        swapSides: Boolean(spec.swapSides),
      },
      emberBot,
      tideBot,
      {
        recordFrames: false,
        sandboxOptions: { timeoutMs: 120 },
        onBeat: (state: MatchState, frame: ReplayFrame) => {
          if (!capturedHalftime && state.period === 2 && state.tick === state.config.halfTicks) {
            firstHalfScore = [state.score[0], state.score[1]];
            capturedHalftime = true;
          }

          // Track carrier drops by (tick, actor) so we know which tags hit flag carriers!
          const dropSet = new Set<string>();
          for (const ev of frame.events) {
            if (ev.type === 'drop' && ev.actor !== undefined) {
              dropSet.add(`${ev.tick}:${ev.actor}`);
            }
          }

          for (const ev of frame.events) {
            if (ev.type === 'tag' && ev.actor !== undefined && ev.team !== undefined) {
              const actorPl = state.players[ev.actor];
              if (actorPl) {
                tagsByKit[actorPl.kit][ev.team]++;
              }
              if (ev.target !== undefined && dropSet.has(`${ev.tick}:${ev.target}`)) {
                carrierTags[ev.team]++;
              }
            } else if (ev.type === 'void_fall' && ev.team !== undefined) {
              voidFalls[ev.team]++;
            } else if (ev.type === 'throw' && ev.actor !== undefined && ev.team !== undefined && ev.x !== undefined) {
              const thrower = state.players[ev.actor];
              if (thrower) {
                const fromX = thrower.x;
                const toX = ev.x;
                if ((fromX >= 24 && toX <= 21) || (fromX <= 23 && toX >= 26)) {
                  throwsOverChasm[ev.team]++;
                }
              }
            }
          }

          // River connectivity & crossings
          const crossings = countWalkableRiverCrossings(state);
          if (crossings < minWalkableCrossings) minWalkableCrossings = crossings;
          endWalkableCrossings = crossings;
          if (crossings === 0) {
            if (!verifyMapConnectivity(state.tiles).ok) {
              riverDisconnectedBeats++;
              if (firstDisconnectedBeat === null) {
                firstDisconnectedBeat = frame.beat;
              }
            }
          }

          // Active beacons & smokes
          let b0 = 0;
          let b1 = 0;
          for (const b of state.beacons) {
            if (b.team === 0) b0++;
            else b1++;
          }
          if (b0 > maxBeaconsAlive[0]) maxBeaconsAlive[0] = b0;
          if (b1 > maxBeaconsAlive[1]) maxBeaconsAlive[1] = b1;
          if (state.smokes.length > maxActiveSmokes) maxActiveSmokes = state.smokes.length;
        },
      }
    );

    const secondHalfScore: [number, number] = [
      replay.finalScore[0] - firstHalfScore[0],
      replay.finalScore[1] - firstHalfScore[1],
    ];
    const emberPoints = replay.winner === 0 ? 1 : replay.winner === 'draw' ? 0.5 : 0;
    const tidePoints = 1 - emberPoints;

    return {
      id: spec.id,
      block: spec.block,
      ember: spec.ember,
      tide: spec.tide,
      seed: spec.seed,
      family: spec.family,
      score: replay.finalScore,
      firstHalfScore,
      secondHalfScore,
      winner: replay.winner,
      emberPoints,
      tidePoints,
      telemetry: replay.telemetry,
      tagsByKit,
      carrierTags,
      voidFalls,
      throwsOverChasm,
      riverDisconnectedBeats,
      firstDisconnectedBeat,
      minWalkableCrossings,
      endWalkableCrossings,
      maxBeaconsAlive,
      maxActiveSmokes,
      elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  } finally {
    emberBot.dispose();
    tideBot.dispose();
  }
}

const specs = workerData as DiagnosticMatchSpec[];
const results = specs.map(runSingleDiagnosticMatch);
parentPort?.postMessage(results);
