#!/usr/bin/env node
/**
 * Offline Deterministic Harbor 1.4 Verifier for `conduit/horizon`.
 *
 * Runs completely offline (`network_mode = "no-network"`) with the frozen CONDUIT engine
 * baked into `/tests/engine/`. NEVER trusts self-reported scores, metrics, checkpoints,
 * or partner actions from submission.json:
 *   1. Validates all 4 collected artifacts (`submission.json`, `conduit-replay.json`,
 *      `episode.json`, `events.jsonl`).
 *   2. Deterministically reconstructs the locked Beat-20 cross-paired state from scratch:
 *        - seed = 4102
 *        - phase1 conventions: WEST = `phase1_top`, EAST = `phase1_bottom`
 *        - horizonConfig = `{ maxBeats: 120, dualShock: true }`
 *        - phase2 beats: 21..120 (100 beats, 20 graded 5-beat SLA windows)
 *        - Shock 1 @ Beat 36 (`PORT_M` rupture + surge quota 3)
 *        - Shock 2 @ Beat 76 (dominant port rupture + `-15 MW` grid derate)
 *        - controlled seat: WEST (agent action trace)
 *        - partner seat: EAST (`createCoordinatedAdaptivePhase2Policy()`)
 *   3. Audits `assertZeroLeakObservation` (both WEST & EAST) + `formatCompactObservation`
 *      zero-leak checks and `checkInvariants` after every beat across all 120 beats.
 *   4. Verifies bitwise `state.stateHash === reportedFinalHash`, cross-checks sibling
 *      artifacts, and verifies deterministic second-pass replay identity.
 *   5. Writes Harbor 0.28.0 verifier outputs (`reward.txt`, `reward.json`, `metrics.json`,
 *      `verified-replay.json`).
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  HORIZON_MAX_BEATS,
  PHASE1_END_BEAT,
  VERSION,
  assertZeroLeakObservation,
  buildHarborCrossPairCheckpoints,
  buildSideObservation,
  captureReplayFrame,
  checkInvariants,
  composePhase2State,
  computeEpisodeDiagnostics,
  computeMetrics,
  createCoordinatedAdaptivePhase2Policy,
  formatCompactObservation,
  prepareBeat,
  stepBeat,
  type ConduitActionTraceEntry,
  type ConduitReplayWithMeta,
  type EpisodeHorizonConfig,
  type ReplayFrame,
  type SeatAction,
  type Side,
} from './engine/conduit-engine/src/index.ts';

const BENCHMARK_ID = VERSION;
const TASK_ID = 'conduit/horizon';

// Trusted locked episode parameters (NEVER taken from untrusted submission.json!)
const LOCKED_SEED = 4102;
const LOCKED_CONTROLLED_SEAT: Side = 'WEST';
const LOCKED_PARTNER_SEAT: Side = 'EAST';
const LOCKED_START_BEAT = PHASE1_END_BEAT;
const LOCKED_MAX_BEATS = HORIZON_MAX_BEATS; // 120
const LOCKED_DUAL_SHOCK = true;
const LOCKED_HORIZON: EpisodeHorizonConfig = {
  maxBeats: LOCKED_MAX_BEATS,
  dualShock: LOCKED_DUAL_SHOCK,
};
const LOCKED_EXPECTED_BEATS = LOCKED_MAX_BEATS - LOCKED_START_BEAT; // 100

const VALID_ACTION_TYPES = new Set([
  'place',
  'lay_belt',
  'demolish',
  'toggle_power',
  'wait',
]);

interface ControlledActionEntry {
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
  return typeof obj.type === 'string' && VALID_ACTION_TYPES.has(obj.type);
}

async function writeOutputs(
  outDir: string,
  reward: number,
  metrics: Record<string, unknown>,
  replay: ConduitReplayWithMeta | null,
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
  const replayPath = join(workspaceDir, 'conduit-replay.json');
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
      const replayMetrics =
        parsed.metrics && typeof parsed.metrics === 'object'
          ? (parsed.metrics as Record<string, unknown>)
          : null;
      const reportedReplayHash =
        typeof replayMetrics?.finalStateHash === 'string'
          ? replayMetrics.finalStateHash
          : typeof parsed.finalStateHash === 'string'
            ? parsed.finalStateHash
            : null;
      replayHashMatch = reportedReplayHash === replayedHash;
      if (!replayHashMatch) {
        errors.push(
          `conduit-replay.json finalStateHash (${String(reportedReplayHash)}) !== replayedHash (${replayedHash})`,
        );
      }
    } catch (err) {
      errors.push(`Invalid conduit-replay.json: ${(err as Error).message}`);
    }
  } else {
    errors.push(`Missing conduit-replay.json at ${replayPath}`);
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
      controlledSeat: LOCKED_CONTROLLED_SEAT,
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

  const fullTrace = rawSub.actionTrace as ConduitActionTraceEntry[];
  const controlledTrace = Array.isArray(rawSub.controlledActionTrace)
    ? (rawSub.controlledActionTrace as ControlledActionEntry[])
    : null;

  const reportedFinalHash =
    typeof rawSub.reportedFinalHash === 'string'
      ? rawSub.reportedFinalHash
      : typeof rawSub.finalHash === 'string'
        ? rawSub.finalHash
        : null;

  // Deterministically reconstruct locked Beat-20 cross-paired state from scratch with 120-beat dualShock horizon
  const { westCheckpoint, eastCheckpoint } = buildHarborCrossPairCheckpoints(LOCKED_SEED);
  const state = composePhase2State(LOCKED_SEED, westCheckpoint, eastCheckpoint, {
    mode: 'dual_agent',
    horizon: LOCKED_HORIZON,
  });
  const partnerPolicy = createCoordinatedAdaptivePhase2Policy();

  const frames: ReplayFrame[] = [captureReplayFrame(state, null)];
  prepareBeat(state);

  const replayedActionTrace: ConduitActionTraceEntry[] = [];

  let invariantViolations = 0;
  let zeroLeakChecksPassed = 0;
  let zeroLeakViolations = 0;
  let malformedActions = 0;

  const auditZeroLeak = (doneNow: boolean): void => {
    for (const side of ['WEST', 'EAST'] as const) {
      try {
        const obs = buildSideObservation(state, side);
        assertZeroLeakObservation(obs);
        if (side === LOCKED_CONTROLLED_SEAT) {
          formatCompactObservation(obs, { maxBeats: LOCKED_MAX_BEATS, done: doneNow });
        }
        zeroLeakChecksPassed += 1;
      } catch {
        zeroLeakViolations += 1;
      }
    }
  };

  const traceLen = controlledTrace ? controlledTrace.length : fullTrace.length;
  const stepsToReplay = Math.min(traceLen, LOCKED_EXPECTED_BEATS);

  auditZeroLeak(state.beat >= LOCKED_MAX_BEATS);

  for (let i = 0; i < stepsToReplay && state.beat < LOCKED_MAX_BEATS; i++) {
    const rawWestAction = controlledTrace
      ? controlledTrace[i]?.action
      : fullTrace[i]?.west;

    if (!isValidSeatAction(rawWestAction)) {
      malformedActions += 1;
      await fail(`Malformed WEST action at step ${i} (beat ${state.beat + 1})`);
      return;
    }

    const eastObs = buildSideObservation(state, LOCKED_PARTNER_SEAT);
    const eastAction = partnerPolicy(eastObs);

    const res = stepBeat(state, { west: rawWestAction, east: eastAction });
    try {
      checkInvariants(state);
    } catch {
      invariantViolations += 1;
    }

    replayedActionTrace.push({ beat: state.beat, west: rawWestAction, east: eastAction });
    frames.push(captureReplayFrame(state, res.slaWindow));

    if (state.beat < LOCKED_MAX_BEATS) {
      prepareBeat(state);
    }

    auditZeroLeak(state.beat >= LOCKED_MAX_BEATS);
  }

  const replayedHash = state.stateHash;
  const hashVerified = reportedFinalHash === null || reportedFinalHash === replayedHash;

  // Deterministic second-pass verification over the replayed full 100-beat action trace
  let replayDeterminismOk = false;
  try {
    const verifyState = composePhase2State(LOCKED_SEED, westCheckpoint, eastCheckpoint, {
      mode: 'dual_agent',
      horizon: LOCKED_HORIZON,
    });
    prepareBeat(verifyState);
    for (const entry of replayedActionTrace) {
      stepBeat(verifyState, { west: entry.west, east: entry.east });
      checkInvariants(verifyState);
      if (verifyState.beat < LOCKED_MAX_BEATS) {
        prepareBeat(verifyState);
      }
    }
    replayDeterminismOk = verifyState.stateHash === replayedHash;
  } catch {
    replayDeterminismOk = false;
  }

  const artifactAudit = await auditSiblingArtifacts(submission, replayedHash);
  const epMetrics = computeMetrics(state);
  const beatsPlayed = state.beat - LOCKED_START_BEAT;
  const completed = state.beat >= LOCKED_MAX_BEATS && beatsPlayed === LOCKED_EXPECTED_BEATS;

  const verifiedReplay: ConduitReplayWithMeta = {
    version: VERSION,
    seed: state.seed,
    mode: 'dual_agent',
    label: `harbor-verified-horizon-${LOCKED_CONTROLLED_SEAT}-s${LOCKED_SEED}`,
    width: state.map.width,
    height: state.map.height,
    tiles: state.map.tiles.map((row) => [...row]),
    westOreVeins: state.map.westOreVeins.map((p) => ({ ...p })),
    eastOreVeins: state.map.eastOreVeins.map((p) => ({ ...p })),
    westDock: { ...state.map.westDock },
    eastDock: { ...state.map.eastDock },
    frames,
    metrics: epMetrics,
    meta: {
      benchmark: BENCHMARK_ID,
      task: TASK_ID,
      format: 'conduit-harbor-verified',
      controlledSeat: LOCKED_CONTROLLED_SEAT,
      partnerSeat: LOCKED_PARTNER_SEAT,
      partnerPolicy: 'coordinated_adaptive',
      horizon: LOCKED_HORIZON,
      phase1Conventions: { west: 'phase1_top', east: 'phase1_bottom' },
      actionTrace: replayedActionTrace,
    },
  };

  const diagnostics = computeEpisodeDiagnostics(
    verifiedReplay,
    state.radioLog,
    'free',
    {
      actsComplete: completed,
      actsSubmittedPerSeat: { WEST: beatsPlayed },
      expectedActsPerSeat: { WEST: LOCKED_EXPECTED_BEATS },
    },
  );

  const postShock1Rate = epMetrics.horizonBreakdown?.postShock1 ?? 0;
  const postShock2Rate = epMetrics.horizonBreakdown?.postShock2 ?? 0;

  const integrityOk =
    hashVerified &&
    artifactAudit.allValid &&
    invariantViolations === 0 &&
    zeroLeakViolations === 0 &&
    malformedActions === 0 &&
    replayDeterminismOk;

  const fullPass =
    integrityOk &&
    completed &&
    state.shockActive &&
    state.shock2Active &&
    epMetrics.totalModulesProduced > 0 &&
    epMetrics.jointSlaRate >= 0.75 - 1e-9 &&
    postShock1Rate >= 0.75 - 1e-9 &&
    postShock2Rate >= 2 / 3 - 1e-9 &&
    epMetrics.brownoutBeats <= 2;

  let reward = 0;
  if (integrityOk && completed && beatsPlayed > 0 && epMetrics.totalModulesProduced > 0) {
    if (fullPass) {
      reward = 1.0;
    } else {
      const jointSlaRatio = clamp(epMetrics.jointSlaRate / 0.75, 0, 1);
      const shock1Ratio = clamp(postShock1Rate / 0.75, 0, 1);
      const shock2Ratio = clamp(postShock2Rate / (2 / 3), 0, 1);
      const moduleRatio = clamp(epMetrics.totalModulesProduced / 60, 0, 1);
      const brownoutPenalty = Math.max(0, epMetrics.brownoutBeats - 2) * 0.03;
      const rawScore =
        (0.4 * jointSlaRatio +
          0.2 * shock1Ratio +
          0.25 * shock2Ratio +
          0.15 * moduleRatio) *
          0.9 -
        brownoutPenalty;
      reward = Number(clamp(rawScore, 0, 0.9).toFixed(4));
    }
  }

  const metrics = {
    passed: fullPass,
    reward,
    benchmark: BENCHMARK_ID,
    task: TASK_ID,
    seed: LOCKED_SEED,
    controlledSeat: LOCKED_CONTROLLED_SEAT,
    partnerSeat: LOCKED_PARTNER_SEAT,
    partnerPolicy: 'coordinated_adaptive',
    horizon: LOCKED_HORIZON,
    phase1Conventions: { west: 'phase1_top', east: 'phase1_bottom' },
    completed,
    beat: state.beat,
    beatsPlayed,
    expectedBeats: LOCKED_EXPECTED_BEATS,
    maxBeats: LOCKED_MAX_BEATS,
    shockActive: state.shockActive,
    shock2Active: state.shock2Active,
    shock2RupturedPort: state.shock2RupturedPort,
    jointSlaWindowsMet: epMetrics.jointSlaWindowsMet,
    jointSlaRate: epMetrics.jointSlaRate,
    preShockJointSlaRate: epMetrics.preShockJointSlaRate,
    postShockJointSlaRate: epMetrics.postShockJointSlaRate,
    horizonBreakdown: epMetrics.horizonBreakdown ?? null,
    westPhase2SlaRate: epMetrics.westPhase2SlaRate,
    eastPhase2SlaRate: epMetrics.eastPhase2SlaRate,
    labPhase2SlaRate: epMetrics.labPhase2SlaRate,
    totalModulesProduced: epMetrics.totalModulesProduced,
    totalWestDelivered: epMetrics.totalWestDelivered,
    totalEastDelivered: epMetrics.totalEastDelivered,
    integrationBeat: epMetrics.integrationBeat,
    brownoutBeats: epMetrics.brownoutBeats,
    portMismatchCount: epMetrics.portMismatchCount,
    portJamDrops: epMetrics.portJamDrops,
    compositeScore: epMetrics.compositeScore,
    diagnostics,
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
        shockActive: metrics.shockActive,
        shock2Active: metrics.shock2Active,
        shock2RupturedPort: metrics.shock2RupturedPort,
        jointSlaWindowsMet: metrics.jointSlaWindowsMet,
        jointSlaRate: Number(metrics.jointSlaRate.toFixed(4)),
        postShock1Rate: Number(postShock1Rate.toFixed(4)),
        postShock2Rate: Number(postShock2Rate.toFixed(4)),
        totalModulesProduced: metrics.totalModulesProduced,
        brownoutBeats: metrics.brownoutBeats,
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
