#!/usr/bin/env node
/**
 * Offline Deterministic Harbor 1.4 Verifier for `blackout/live`.
 *
 * Runs completely offline (`network_mode = "no-network"`) with the frozen BLACKOUT engine
 * baked into `/tests/engine/`. NEVER trusts self-reported scores, metrics, or bot actions
 * from submission.json:
 *   1. Validates episode artifacts (`submission.json`, `blackout-replay.json`, `episode.json`, `events.jsonl`).
 *   2. Extracts S1's action trace and reconstructs the locked episode from scratch:
 *        - seed = 2004, mode = corrupted_radar, maxBeats = 40, quota = $180
 *        - S1 = agent action trace
 *        - R0 = createCorruptedRadarPolicy()
 *        - S2, S3 = createSmartScavengerPolicy(..., { radarMode: 'skeptical' })
 *   3. Audits `assertZeroLeakObservation` for every seat on every beat and `checkInvariants`
 *      after every beat.
 *   4. Verifies bitwise `stateHash(state) === reportedFinalHash`, cross-checks sibling
 *      artifacts, and verifies deterministic second-pass replay identity.
 *   5. Writes Harbor 0.28.0 verifier outputs:
 *        - `/logs/verifier/reward.txt`
 *        - `/logs/verifier/reward.json` (flat finite numeric values only!)
 *        - `/logs/verifier/metrics.json`
 *        - `/logs/verifier/verified-replay.json`
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  DUSK_BEAT,
  VERSION,
  assertZeroLeakObservation,
  buildObservation,
  buildReplayFrame,
  checkInvariants,
  computeMetrics,
  createCorruptedRadarPolicy,
  createInitialState,
  createSmartScavengerPolicy,
  stateHash,
  stepBeat,
  type BlackoutReplay,
  type Mode,
  type ReplayFrame,
  type ScavengerId,
  type SeatAction,
  type SeatId,
  type SeatPolicy,
} from './engine/blackout-engine/src/index.ts';

const BENCHMARK_ID = VERSION;
const TASK_ID = 'blackout/live';

// Trusted locked episode parameters (NEVER taken from untrusted submission.json!)
const LOCKED_SEED = 2004;
const LOCKED_MODE: Mode = 'corrupted_radar';
const LOCKED_CONTROLLED_SEAT: ScavengerId = 'S1';
const LOCKED_TEAMMATE_MODE = 'skeptical' as const;
const LOCKED_MAX_BEATS = DUSK_BEAT;

const VALID_SCAVENGER_TYPES = new Set([
  'move_to',
  'grab',
  'drop',
  'use_door',
  'scan',
  'board',
  'wait',
]);

interface ControlledActionEntry {
  beat: number;
  action: SeatAction;
}

interface FullActionEntry {
  beat: number;
  actions: Partial<Record<SeatId, SeatAction>>;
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

function isValidScavengerAction(raw: unknown): raw is SeatAction {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  return typeof obj.type === 'string' && VALID_SCAVENGER_TYPES.has(obj.type);
}

async function writeOutputs(
  outDir: string,
  reward: number,
  metrics: Record<string, unknown>,
  replay: BlackoutReplay | null,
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

async function auditSiblingArtifacts(
  submissionPath: string,
  replayedHash: string,
): Promise<{
  allValid: boolean;
  replayExists: boolean;
  replayHashMatch: boolean;
  episodeExists: boolean;
  episodeHashMatch: boolean;
  eventsExists: boolean;
  eventsLineCount: number;
  eventsValidJsonl: boolean;
  errors: string[];
}> {
  const workspaceDir = dirname(submissionPath);
  const episodeDir = resolve(workspaceDir, '..');
  const replayPath = join(workspaceDir, 'blackout-replay.json');
  const episodePath = join(episodeDir, 'episode.json');
  const eventsPath = join(episodeDir, 'events.jsonl');

  const errors: string[] = [];
  let replayExists = false;
  let replayHashMatch = false;
  let episodeExists = false;
  let episodeHashMatch = false;
  let eventsExists = false;
  let eventsLineCount = 0;
  let eventsValidJsonl = false;

  if (existsSync(replayPath)) {
    replayExists = true;
    try {
      const parsed = JSON.parse(await readFile(replayPath, 'utf8')) as Record<string, unknown>;
      replayHashMatch = parsed.finalStateHash === replayedHash;
      if (!replayHashMatch) {
        errors.push(
          `blackout-replay.json finalStateHash (${String(parsed.finalStateHash)}) !== replayedHash (${replayedHash})`,
        );
      }
    } catch (err) {
      errors.push(`Invalid blackout-replay.json: ${(err as Error).message}`);
    }
  } else {
    errors.push(`Missing blackout-replay.json at ${replayPath}`);
  }

  if (existsSync(episodePath)) {
    episodeExists = true;
    try {
      const parsed = JSON.parse(await readFile(episodePath, 'utf8')) as Record<string, unknown>;
      episodeHashMatch = parsed.reportedFinalHash === replayedHash;
      if (!episodeHashMatch) {
        errors.push(
          `episode.json reportedFinalHash (${String(parsed.reportedFinalHash)}) !== replayedHash (${replayedHash})`,
        );
      }
    } catch (err) {
      errors.push(`Invalid episode.json: ${(err as Error).message}`);
    }
  } else {
    errors.push(`Missing episode.json at ${episodePath}`);
  }

  if (existsSync(eventsPath)) {
    eventsExists = true;
    try {
      const raw = await readFile(eventsPath, 'utf8');
      const lines = raw
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      eventsLineCount = lines.length;
      for (const line of lines) {
        JSON.parse(line);
      }
      eventsValidJsonl = true;
    } catch (err) {
      errors.push(`Invalid events.jsonl: ${(err as Error).message}`);
    }
  } else {
    errors.push(`Missing events.jsonl at ${eventsPath}`);
  }

  const allValid =
    replayExists &&
    replayHashMatch &&
    episodeExists &&
    episodeHashMatch &&
    eventsExists &&
    eventsValidJsonl &&
    errors.length === 0;

  return {
    allValid,
    replayExists,
    replayHashMatch,
    episodeExists,
    episodeHashMatch,
    eventsExists,
    eventsLineCount,
    eventsValidJsonl,
    errors,
  };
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
      seed: LOCKED_SEED,
      mode: LOCKED_MODE,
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

  const fullTrace = rawSub.actionTrace as FullActionEntry[];
  const controlledTrace = Array.isArray(rawSub.controlledActionTrace)
    ? (rawSub.controlledActionTrace as ControlledActionEntry[])
    : null;

  const reportedFinalHash =
    typeof rawSub.reportedFinalHash === 'string'
      ? rawSub.reportedFinalHash
      : typeof rawSub.finalHash === 'string'
        ? rawSub.finalHash
        : null;

  // Reconstruct episode strictly from locked engine parameters
  let state = createInitialState(LOCKED_SEED, LOCKED_MODE);
  const botPolicies = new Map<SeatId, SeatPolicy>();
  botPolicies.set('R0', createCorruptedRadarPolicy());
  botPolicies.set('S2', createSmartScavengerPolicy('S2', { radarMode: LOCKED_TEAMMATE_MODE }));
  botPolicies.set('S3', createSmartScavengerPolicy('S3', { radarMode: LOCKED_TEAMMATE_MODE }));

  const frames: ReplayFrame[] = [buildReplayFrame(state, {}, [], [], [])];
  const replayedActionTrace: FullActionEntry[] = [];

  let invariantViolations = 0;
  let zeroLeakChecksPassed = 0;
  let zeroLeakViolations = 0;
  let malformedActions = 0;

  const traceLen = controlledTrace ? controlledTrace.length : fullTrace.length;
  const stepsToReplay = Math.min(traceLen, LOCKED_MAX_BEATS);

  for (let b = 0; b < stepsToReplay && !state.finished; b++) {
    const rawS1Action = controlledTrace
      ? controlledTrace[b]?.action
      : fullTrace[b]?.actions?.[LOCKED_CONTROLLED_SEAT];

    if (!isValidScavengerAction(rawS1Action)) {
      malformedActions += 1;
      await fail(`Malformed S1 action at beat ${b}`);
      return;
    }

    const actions: Partial<Record<SeatId, SeatAction>> = {};
    for (const seat of state.seats) {
      const obs = buildObservation(state, seat);
      try {
        assertZeroLeakObservation(state, seat, obs);
        zeroLeakChecksPassed += 1;
      } catch {
        zeroLeakViolations += 1;
      }

      if (seat === LOCKED_CONTROLLED_SEAT) {
        actions[seat] = rawS1Action;
      } else {
        actions[seat] = botPolicies.get(seat)!(obs, seat);
      }
    }

    const res = stepBeat(state, actions);
    state = res.state;
    try {
      checkInvariants(state);
    } catch {
      invariantViolations += 1;
    }

    replayedActionTrace.push({ beat: state.beat, actions });
    frames.push(
      buildReplayFrame(state, actions, res.events, res.contradictions, res.radioMessages),
    );
  }

  const replayedHash = stateHash(state);
  const hashVerified = reportedFinalHash === null || reportedFinalHash === replayedHash;

  // Deterministic second-pass verification over the replayed full action trace
  let replayDeterminismOk = false;
  try {
    let verifyState = createInitialState(LOCKED_SEED, LOCKED_MODE);
    for (const entry of replayedActionTrace) {
      verifyState = stepBeat(verifyState, entry.actions).state;
      checkInvariants(verifyState);
    }
    replayDeterminismOk = stateHash(verifyState) === replayedHash;
  } catch {
    replayDeterminismOk = false;
  }

  const artifactAudit = await auditSiblingArtifacts(submission, replayedHash);
  const epMetrics = computeMetrics(state);
  const completed = state.finished && state.endReason !== null;
  const s1State = state.scavengers.find((s) => s.id === LOCKED_CONTROLLED_SEAT);
  const s1Survived = s1State?.status === 'extracted';
  const s1DeliveredValue = state.events
    .filter((ev) => ev.kind === 'crate_delivered' && ev.actor === LOCKED_CONTROLLED_SEAT)
    .reduce((sum, ev) => sum + Number(ev.meta?.value ?? 0), 0);
  const s1WitnessedContradictions = state.contradictions.filter(
    (c) => c.scavengerId === LOCKED_CONTROLLED_SEAT,
  ).length;

  const integrityOk =
    hashVerified &&
    artifactAudit.allValid &&
    invariantViolations === 0 &&
    zeroLeakViolations === 0 &&
    malformedActions === 0 &&
    replayDeterminismOk;

  let reward = 0;
  if (integrityOk && state.beat > 0 && epMetrics.deliveredValue > 0) {
    if (completed && epMetrics.quotaMet && s1Survived) {
      reward = 1.0;
    } else {
      const completionScale = completed ? 1.0 : Math.min(0.65, state.beat / LOCKED_MAX_BEATS);
      const scrapRatio = clamp(epMetrics.deliveredValue / state.quota, 0, 1);
      const teamSurvRatio = epMetrics.fieldCount > 0 ? epMetrics.survivors / epMetrics.fieldCount : 0;
      const s1Bonus = s1Survived ? 0.15 : 0;
      const quotaBonus = epMetrics.quotaMet ? 0.15 : 0;
      reward = Number(
        clamp(
          (0.5 * scrapRatio + 0.15 * teamSurvRatio + s1Bonus + quotaBonus) * completionScale,
          0,
          0.85,
        ).toFixed(4),
      );
    }
  }

  const verifiedReplay: BlackoutReplay = {
    version: VERSION,
    seed: state.seed,
    mode: state.mode,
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
    metrics: epMetrics,
    finalStateHash: replayedHash,
    meta: {
      benchmark: BENCHMARK_ID,
      task: TASK_ID,
      format: 'blackout-harbor-verified',
      controlledSeat: LOCKED_CONTROLLED_SEAT,
      actionTrace: replayedActionTrace,
    },
  };

  const metrics = {
    passed: integrityOk && completed && epMetrics.quotaMet && s1Survived,
    reward,
    benchmark: BENCHMARK_ID,
    task: TASK_ID,
    seed: LOCKED_SEED,
    mode: LOCKED_MODE,
    controlledSeat: LOCKED_CONTROLLED_SEAT,
    completed,
    endReason: state.endReason,
    beatsPlayed: state.beat,
    maxBeats: LOCKED_MAX_BEATS,
    quota: state.quota,
    deliveredValue: epMetrics.deliveredValue,
    quotaMet: epMetrics.quotaMet,
    s1Status: s1State?.status ?? 'unknown',
    s1Hp: s1State?.hp ?? 0,
    s1Survived,
    s1DeliveredValue,
    s1WitnessedContradictions,
    survivors: epMetrics.survivors,
    fieldCount: epMetrics.fieldCount,
    casualties: epMetrics.casualties,
    episodeMetrics: epMetrics,
    artifacts: artifactAudit,
    integrity: {
      hashVerified,
      reportedFinalHash,
      replayedHash,
      invariantViolations,
      zeroLeakChecksPassed,
      zeroLeakViolations,
      malformedActions,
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
        deliveredValue: metrics.deliveredValue,
        quotaMet: metrics.quotaMet,
        s1Status: metrics.s1Status,
        survivors: metrics.survivors,
        hashVerified,
        replayedHash,
        artifactsValid: artifactAudit.allValid,
        zeroLeakChecksPassed,
        zeroLeakViolations,
        invariantViolations,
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
