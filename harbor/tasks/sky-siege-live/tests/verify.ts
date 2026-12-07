#!/usr/bin/env node
/**
 * Offline Deterministic Harbor 1.4 Verifier for `sky-siege/live`.
 *
 * Runs completely offline (`network_mode = "no-network"`) with the frozen Sky Siege engine
 * baked into `/tests/engine/`. NEVER trusts self-reported scores or winners from submission.json:
 *   1. Loads `actionTrace` from `/episode/workspace/submission.json`.
 *   2. Reconstructs the locked 4-Team Sky Siege match from scratch:
 *        - seed = 3030, maxBeats = 55, suddenDeathBeat = 35
 *        - Seat 0 (R0) = agent actionTrace
 *        - Seat 1 (R1) = mid_king
 *        - Blue (B2, B3) = bed_rusher
 *        - Green (G4, G5) = void_trapper
 *        - Yellow (Y6, Y7) = bomb_duo
 *   3. Audits `assertZeroLeakObservation` + `assertStateInvariants` on every beat.
 *   4. Verifies `computeStateHash(state)` matches `reportedFinalHash` (detects tampering)
 *      and verifies `verifyReplayDeterminism` on the produced replay.
 *   5. Writes Harbor 0.28.0 verifier outputs:
 *        - `/logs/verifier/reward.txt`
 *        - `/logs/verifier/reward.json` (flat finite numeric values only!)
 *        - `/logs/verifier/metrics.json`
 *        - `/logs/verifier/verified-replay.json`
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  SEAT_COUNT,
  TEAM_COUNT,
  TEAM_NAMES,
  assertStateInvariants,
  assertZeroLeakObservation,
  computeMatchTelemetry,
  computeStandings,
  computeStateHash,
  createBaselinePolicy,
  createMatchState,
  createReplayRecorder,
  observeSeat,
  stepBeat,
  verifyReplayDeterminism,
  type BaselineArchetype,
  type SeatAction,
  type SeatId,
  type SeatPolicy,
} from './engine/sky-siege/src/index.ts';

const BENCHMARK_ID = 'skysiege.v1';
const TASK_ID = 'sky-siege/live';

// Trusted locked match parameters (NEVER taken from untrusted submission.json!)
const LOCKED_SEED = 3030;
const LOCKED_MAX_BEATS = 55;
const LOCKED_SUDDEN_DEATH_BEAT = 35;
const LOCKED_CONTROLLED_SEAT: SeatId = 0;
const LOCKED_MATE_ARCHETYPE: BaselineArchetype = 'mid_king';
const LOCKED_RIVAL_ARCHETYPES: readonly [BaselineArchetype, BaselineArchetype, BaselineArchetype] = [
  'bed_rusher',
  'void_trapper',
  'bomb_duo',
];

interface ActionTraceEntry {
  beat: number;
  action: SeatAction;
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

function isValidSeatAction(raw: unknown): raw is SeatAction {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  return typeof obj.op === 'string' && obj.op.length > 0;
}

async function writeOutputs(
  outDir: string,
  reward: number,
  metrics: Record<string, unknown>,
  replay: Record<string, unknown> | null,
): Promise<void> {
  await mkdir(outDir, { recursive: true });
  const safeReward = Number(clamp(Number.isFinite(reward) ? reward : 0, 0, 1).toFixed(4));
  await writeFile(join(outDir, 'reward.txt'), `${safeReward.toFixed(4)}\n`, 'utf8');
  await writeFile(
    join(outDir, 'reward.json'),
    `${JSON.stringify({ reward: safeReward }, null, 2)}\n`,
    'utf8',
  );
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
    await fail(`Invalid submission JSON: ${(err as Error).message}`);
    return;
  }

  if (!Array.isArray(rawSub.actionTrace)) {
    await fail('Submission JSON missing `actionTrace` array');
    return;
  }

  const trace = rawSub.actionTrace as ActionTraceEntry[];
  const reportedFinalHash =
    typeof rawSub.reportedFinalHash === 'string'
      ? rawSub.reportedFinalHash
      : typeof rawSub.finalHash === 'string'
        ? rawSub.finalHash
        : null;

  const state = createMatchState(LOCKED_SEED, {
    maxBeats: LOCKED_MAX_BEATS,
    suddenDeathBeat: LOCKED_SUDDEN_DEATH_BEAT,
  });

  const teamModels: readonly [string, string, string, string] = [
    `agent+${LOCKED_MATE_ARCHETYPE}`,
    LOCKED_RIVAL_ARCHETYPES[0],
    LOCKED_RIVAL_ARCHETYPES[1],
    LOCKED_RIVAL_ARCHETYPES[2],
  ];
  const recorder = createReplayRecorder(state, teamModels);

  const botPolicies = new Map<SeatId, SeatPolicy>();
  botPolicies.set(1, createBaselinePolicy(LOCKED_MATE_ARCHETYPE, LOCKED_SEED, 1));
  for (let t = 1; t < TEAM_COUNT; t++) {
    const arch = LOCKED_RIVAL_ARCHETYPES[t - 1]!;
    const s0 = (t * 2) as SeatId;
    const s1 = (t * 2 + 1) as SeatId;
    botPolicies.set(s0, createBaselinePolicy(arch, LOCKED_SEED, s0));
    botPolicies.set(s1, createBaselinePolicy(arch, LOCKED_SEED, s1));
  }

  let invariantViolations = 0;
  let zeroLeakChecksPassed = 0;
  let zeroLeakViolations = 0;
  let malformedActions = 0;

  const stepsToReplay = Math.min(trace.length, LOCKED_MAX_BEATS);
  for (let b = 0; b < stepsToReplay && !state.finished; b++) {
    const entry = trace[b];
    if (!entry || typeof entry !== 'object' || !isValidSeatAction(entry.action)) {
      malformedActions += 1;
      await fail(`Malformed actionTrace entry at beat ${b}`);
      return;
    }

    const actions: SeatAction[] = [];
    for (let s = 0; s < SEAT_COUNT; s++) {
      const sid = s as SeatId;
      const obs = observeSeat(state, sid);
      try {
        assertZeroLeakObservation(state, sid, obs);
        zeroLeakChecksPassed += 1;
      } catch {
        zeroLeakViolations += 1;
      }

      if (sid === LOCKED_CONTROLLED_SEAT) {
        actions.push(entry.action);
      } else if (state.players[sid]!.status === 'alive') {
        actions.push(botPolicies.get(sid)!(obs, sid));
      } else {
        actions.push({ op: 'wait' });
      }
    }

    const step = stepBeat(state, actions);
    try {
      assertStateInvariants(state);
    } catch {
      invariantViolations += 1;
    }
    recorder.recordFrame(state, actions, step);
  }

  const replayedHash = computeStateHash(state);
  const hashVerified = reportedFinalHash === null || reportedFinalHash === replayedHash;
  const completed = state.finished && state.finalResult !== null;

  let replayDeterminismOk = false;
  let verifiedReplay: Record<string, unknown> | null = null;
  if (completed) {
    const rec = recorder.finalize(state, 'sky-siege-harbor-verified');
    try {
      verifyReplayDeterminism(rec);
      replayDeterminismOk = true;
    } catch {
      replayDeterminismOk = false;
    }
    verifiedReplay = {
      ...rec,
      meta: {
        ...rec.meta,
        benchmark: BENCHMARK_ID,
        task: TASK_ID,
        format: 'sky-siege-harbor-verified',
      },
    };
  }

  const standings = state.finalResult?.standings ?? computeStandings(state);
  const redStandingIdx = standings.findIndex((st) => st.team === 0);
  const redStanding = standings[redStandingIdx]!;
  const winnerTeam = state.finalResult?.winnerTeam ?? null;
  const redWon = completed && winnerTeam === 0;

  const integrityOk =
    hashVerified &&
    invariantViolations === 0 &&
    zeroLeakViolations === 0 &&
    malformedActions === 0 &&
    (!completed || replayDeterminismOk);

  let reward = 0;
  if (integrityOk && state.beat > 0) {
    const completionScale = completed ? 1.0 : Math.min(0.65, state.beat / LOCKED_MAX_BEATS);
    if (redWon) {
      reward = 1.0;
    } else {
      const rankBase = redStandingIdx === 1 ? 0.55 : redStandingIdx === 2 ? 0.3 : 0.1;
      const bonus =
        0.1 * Math.min(1, redStanding.bedsBroken / 2) +
        0.05 * Math.min(1, redStanding.finalKills / 2) +
        0.05 * Math.min(1, redStanding.kills / 3);
      reward = Number(clamp((rankBase + bonus) * completionScale, 0, 0.75).toFixed(4));
    }
  }

  const metrics = {
    passed: integrityOk && redWon,
    reward,
    benchmark: BENCHMARK_ID,
    task: TASK_ID,
    seed: LOCKED_SEED,
    completed,
    beatsPlayed: state.beat,
    maxBeats: LOCKED_MAX_BEATS,
    winnerTeam,
    winnerName: winnerTeam !== null ? TEAM_NAMES[winnerTeam] : null,
    redRank: redStandingIdx + 1,
    redBedsBroken: redStanding.bedsBroken,
    redFinalKills: redStanding.finalKills,
    redKills: redStanding.kills,
    standings,
    telemetry: computeMatchTelemetry(state),
    integrity: {
      hashVerified,
      reportedFinalHash,
      replayedHash,
      invariantViolations,
      zeroLeakChecksPassed,
      zeroLeakViolations,
      replayDeterminismOk,
    },
    elapsedMs: Math.round(performance.now() - t0),
  };

  await writeOutputs(output, reward, metrics, verifiedReplay);

  console.log(
    JSON.stringify(
      {
        passed: metrics.passed,
        reward: metrics.reward,
        completed: metrics.completed,
        beatsPlayed: metrics.beatsPlayed,
        winnerName: metrics.winnerName,
        redRank: metrics.redRank,
        hashVerified,
        replayDeterminismOk,
        elapsedMs: metrics.elapsedMs,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
