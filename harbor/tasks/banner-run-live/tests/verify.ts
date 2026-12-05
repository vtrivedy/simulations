#!/usr/bin/env node
/**
 * Offline Deterministic Harbor 1.4 Verifier for `banner-run/live`.
 *
 * Runs completely offline (`network_mode = "no-network"`) with the frozen engine baked into `/tests/`.
 * NEVER trusts self-reported scores or winners from `/episode/workspace/submission.json`:
 *  1. Loads `actionTrace` from `/episode/workspace/submission.json`.
 *  2. Reconstructs the locked task match from scratch (`seed = 404`, `broken_river`,
 *     `pureRules = true`, `teamSize = 4`, `beats = 40`, `halfTicks = 400`, `limit = 800`,
 *     Ember vs Tide `rush_runners`).
 *  3. Validates every beat's Ember commands strictly against legal `seat.options`, steps the
 *     trusted engine against the compiled Tide opponent, and audits `checkInvariants` +
 *     `assertZeroLeakTeamObservation` on every beat.
 *  4. Verifies `stateHash(state)` matches any reported `finalHash` (detects tampering).
 *  5. Writes Harbor 0.28.0 outputs:
 *     - `/logs/verifier/reward.txt`           : scalar float in [0.0, 1.0]
 *     - `/logs/verifier/reward.json`          : ONLY flat finite numeric values!
 *     - `/logs/verifier/metrics.json`         : full replayed telemetry & integrity proof
 *     - `/logs/verifier/verified-replay.json` : viewer-ready ReplayRecord JSON
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  BEAT,
  DEFAULT_TEAM_KITS_4V4,
  MAX_RADIO_CHARS,
  assertZeroLeakTeamObservation,
  checkInvariants,
  compileTeamBot,
  computeFlagProgressTiebreak,
  createMatch,
  observeTeam,
  sameCommand,
  setTeamMemory,
  stateHash,
  stepBeat,
  type KitId,
  type MatchConfig,
  type ReplayFrame,
  type ReplayRecord,
  type SeatCommand,
  type SeatDecision,
  type TeamId,
  type Tile,
  type TileDiff,
} from './engine/ctf-engine/src/index.ts';
import { BASELINE_BY_ID } from './engine/ctf-eval/src/baselines.ts';

const BENCHMARK_ID = 'banner-run.v2';
const TASK_ID = 'banner-run/live';

// Trusted locked match parameters (never taken from untrusted submission.json!)
const LOCKED_SEED = 404;
const LOCKED_FAMILY = 'broken_river' as const;
const LOCKED_TEAM_SIZE = 4 as const;
const LOCKED_BEATS = 40;
const LOCKED_HALF_TICKS = Math.floor(LOCKED_BEATS / 2) * BEAT; // 400 (20 beats/half)
const LOCKED_LIMIT = LOCKED_BEATS * BEAT; // 800 (40 beats total)
const LOCKED_OPPONENT = 'rush_runners' as const;

interface ActionTraceEntry {
  beat: number;
  tick?: number;
  orders: Record<string, { command?: SeatCommand; message?: string }>;
  planNote?: string;
}

function parseArgs(argv: string[]): { submission: string; output: string } {
  let submission = '/episode/workspace/submission.json';
  let output = '/logs/verifier';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--submission' && argv[i + 1]) {
      submission = argv[++i]!;
    } else if (a === '--output' && argv[i + 1]) {
      output = argv[++i]!;
    }
  }
  return { submission: resolve(submission), output: resolve(output) };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function computeTileDiffs(prev: readonly Tile[], next: readonly Tile[]): TileDiff[] {
  const diffs: TileDiff[] = [];
  for (let i = 0; i < next.length; i++) {
    const a = prev[i]!;
    const b = next[i]!;
    if (a.kind !== b.kind || a.height !== b.height) {
      diffs.push({ x: b.x, z: b.z, kind: b.kind, height: b.height });
    }
  }
  return diffs;
}

function adaptKits(kits: readonly KitId[], teamSize: number): KitId[] {
  if (kits.length === teamSize) return [...kits];
  if (kits.length > teamSize) return kits.slice(0, teamSize);
  const out = [...kits];
  while (out.length < teamSize) out.push('runner');
  return out;
}

async function writeOutputs(
  outDir: string,
  reward: number,
  metrics: Record<string, unknown>,
  replay: Record<string, unknown> | null
): Promise<void> {
  await mkdir(outDir, { recursive: true });
  const safeReward = Number(clamp(Number.isFinite(reward) ? reward : 0, 0, 1).toFixed(4));
  await writeFile(join(outDir, 'reward.txt'), `${safeReward.toFixed(4)}\n`, 'utf8');
  await writeFile(join(outDir, 'reward.json'), `${JSON.stringify({ reward: safeReward }, null, 2)}\n`, 'utf8');
  await writeFile(join(outDir, 'metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
  if (replay) {
    await writeFile(join(outDir, 'verified-replay.json'), `${JSON.stringify(replay)}\n`, 'utf8');
  }
}

async function main(): Promise<void> {
  const t0 = performance.now();
  const { submission, output } = parseArgs(process.argv.slice(2));

  const fail = async (reason: string) => {
    const metrics = {
      passed: false,
      reward: 0,
      benchmark: BENCHMARK_ID,
      task: TASK_ID,
      submissionPath: submission,
      fault: reason,
      elapsedMs: Math.round(performance.now() - t0),
    };
    await writeOutputs(output, 0, metrics, null);
    console.log(JSON.stringify(metrics, null, 2));
  };

  if (!existsSync(submission)) {
    await fail(`Missing submission file: ${submission}`);
    return;
  }

  let rawSub: Record<string, unknown>;
  try {
    rawSub = JSON.parse(await readFile(submission, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    await fail(`Invalid submission JSON: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  if (!Array.isArray(rawSub.actionTrace)) {
    await fail('Submission JSON missing `actionTrace` array');
    return;
  }

  const trace = rawSub.actionTrace as ActionTraceEntry[];
  const reportedFinalHash = typeof rawSub.finalHash === 'string' ? rawSub.finalHash : null;

  const cfg: MatchConfig = {
    family: LOCKED_FAMILY,
    teamSize: LOCKED_TEAM_SIZE,
    pureRules: true,
    halfTicks: LOCKED_HALF_TICKS,
    limit: LOCKED_LIMIT,
    kits: [DEFAULT_TEAM_KITS_4V4, adaptKits(BASELINE_BY_ID[LOCKED_OPPONENT].kits, LOCKED_TEAM_SIZE)],
  };

  const state = createMatch(LOCKED_SEED, cfg);
  const initialConfig = structuredClone(state.config);
  const initialTiles = state.tiles.map((t) => ({ ...t }));
  const oppBot = compileTeamBot(BASELINE_BY_ID[LOCKED_OPPONENT].code);
  if (!oppBot.ok) {
    oppBot.dispose();
    throw new Error(`Failed to compile locked opponent bot: ${oppBot.error ?? 'unknown'}`);
  }

  const frames: ReplayFrame[] = [];
  let illegalCommands = 0;
  let invariantViolations = 0;
  let zeroLeakChecksPassed = 0;
  let zeroLeakViolations = 0;

  try {
    const stepsToReplay = Math.min(trace.length, LOCKED_BEATS);
    for (let b = 0; b < stepsToReplay && !state.done; b++) {
      const entry = trace[b];
      if (!entry || typeof entry !== 'object' || typeof entry.orders !== 'object' || entry.orders === null) {
        await fail(`Malformed actionTrace entry at beat ${b}`);
        return;
      }

      const emberObs = observeTeam(state, 0);
      const tideObs = observeTeam(state, 1);

      for (const team of [0, 1] as const) {
        try {
          assertZeroLeakTeamObservation(state, team, team === 0 ? emberObs : tideObs);
          zeroLeakChecksPassed += 1;
        } catch {
          zeroLeakViolations += 1;
        }
      }

      const emberDecisions: SeatDecision[] = emberObs.seats.map((seat) => {
        const rawOrder = entry.orders[String(seat.id)];
        const cmd = rawOrder?.command;
        let legal: SeatCommand | null = null;
        if (cmd && typeof cmd === 'object' && typeof cmd.op === 'string') {
          legal = seat.options.find((opt) => sameCommand(opt, cmd)) ?? null;
        }
        if (!legal) {
          if (cmd && cmd.op !== 'wait') {
            illegalCommands += 1;
          }
          legal = { op: 'wait' };
        }
        const msg =
          typeof rawOrder?.message === 'string' && rawOrder.message.trim()
            ? rawOrder.message.trim().slice(0, MAX_RADIO_CHARS)
            : undefined;
        return msg ? { command: legal, message: msg } : { command: legal };
      });

      const oppRes = oppBot.decide(tideObs, tideObs.memory);
      if (oppRes.hasMemoryUpdate) setTeamMemory(state, 1, oppRes.memory);
      if (!oppRes.ok) state.telemetry.faults[1] += oppRes.faults;
      else if (oppRes.illegalCommands > 0) {
        state.telemetry.illegalCommands[1] += oppRes.illegalCommands;
        state.telemetry.faults[1] += 1;
      }

      const allOrders: SeatDecision[] = [...emberDecisions, ...oppRes.decisions];
      const prevTiles = state.tiles.map((t) => ({ ...t }));
      const eventStart = state.events.length;
      const beatIndex = state.turn;

      stepBeat(state, allOrders);
      const inv = checkInvariants(state);
      if (!inv.ok) invariantViolations += inv.violations.length;

      frames.push({
        beat: beatIndex,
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
        beacons: state.beacons.map((bc) => ({ ...bc })),
        smokes: state.smokes.map((sm) => ({ ...sm })),
        powerups: state.powerups.map((pw) => ({ ...pw })),
        tileDiffs: computeTileDiffs(prevTiles, state.tiles),
        orders: allOrders,
        radio: [
          state.inboxes[0].map((m) => ({ ...m })),
          state.inboxes[1].map((m) => ({ ...m })),
        ],
        events: state.events.slice(eventStart).map((ev) => ({ ...ev })),
        stateHash: stateHash(state),
      });
    }
  } finally {
    oppBot.dispose();
  }

  const replayedHash = stateHash(state);
  const hashVerified = reportedFinalHash === null || reportedFinalHash === replayedHash;
  const completed = state.done;
  const winner: TeamId | 'draw' =
    state.score[0] > state.score[1] ? 0 : state.score[1] > state.score[0] ? 1 : 'draw';
  const flagProgress = computeFlagProgressTiebreak(state);

  const captures = state.telemetry.captures[0];
  const steals = state.telemetry.steals[0];
  const planksPlaced = state.telemetry.planksPlaced[0];
  const tagsLanded = state.telemetry.tagsLanded[0];

  const integrityOk = hashVerified && invariantViolations === 0 && zeroLeakViolations === 0;
  let reward = 0;
  if (integrityOk && state.turn > 0) {
    const completionScale = completed ? 1.0 : Math.min(0.75, state.turn / LOCKED_BEATS);
    if (winner === 0 && completed && illegalCommands === 0) {
      reward = 1.0;
    } else if (winner === 0) {
      reward = Number(clamp(0.85 * completionScale, 0, 0.95).toFixed(4));
    } else if (winner === 'draw') {
      const base =
        0.4 +
        0.15 * Math.min(1, captures) +
        0.15 * Math.min(1, steals / 2) +
        0.1 * Math.min(1, planksPlaced / 2);
      reward = Number(clamp(base * completionScale, 0, 0.75).toFixed(4));
    } else {
      const base =
        0.15 * Math.min(1, steals / 2) +
        0.1 * Math.min(1, planksPlaced / 2) +
        0.05 * Math.min(1, tagsLanded / 2);
      reward = Number(clamp(base * completionScale, 0, 0.3).toFixed(4));
    }
  }

  const replayRecord: ReplayRecord & Record<string, unknown> = {
    version: 'ctf.v2',
    seed: LOCKED_SEED,
    family: LOCKED_FAMILY,
    config: initialConfig,
    initialTiles,
    controllerHashes: ['live-commander-verified', BASELINE_BY_ID[LOCKED_OPPONENT].id],
    finalScore: [state.score[0], state.score[1]],
    winner,
    finalHash: replayedHash,
    telemetry: structuredClone(state.telemetry),
    frames,
    label: `Live Commander vs ${LOCKED_OPPONENT} (seed ${LOCKED_SEED}, ${state.score[0]}-${state.score[1]})`,
    teamModels: ['live-commander', LOCKED_OPPONENT],
    meta: {
      benchmark: BENCHMARK_ID,
      task: TASK_ID,
      format: 'pure-4v4',
      pureRules: true,
      teamModels: ['live-commander', LOCKED_OPPONENT],
      seed: LOCKED_SEED,
    },
  };

  const metrics = {
    passed: integrityOk && completed && winner === 0 && illegalCommands === 0,
    reward,
    benchmark: BENCHMARK_ID,
    task: TASK_ID,
    seed: LOCKED_SEED,
    family: LOCKED_FAMILY,
    opponent: LOCKED_OPPONENT,
    completed,
    beatsPlayed: state.turn,
    totalBeats: LOCKED_BEATS,
    score: [state.score[0], state.score[1]],
    winner,
    flagProgress,
    captures,
    steals,
    planksPlaced,
    tagsLanded,
    illegalCommands,
    integrity: {
      hashVerified,
      reportedFinalHash,
      replayedHash,
      invariantViolations,
      zeroLeakChecksPassed,
      zeroLeakViolations,
    },
    elapsedMs: Math.round(performance.now() - t0),
  };

  await writeOutputs(output, reward, metrics, replayRecord);

  console.log(
    JSON.stringify(
      {
        passed: metrics.passed,
        reward: metrics.reward,
        completed: metrics.completed,
        beatsPlayed: metrics.beatsPlayed,
        score: metrics.score,
        winner: metrics.winner,
        hashVerified,
        illegalCommands,
        elapsedMs: metrics.elapsedMs,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
