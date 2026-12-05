#!/usr/bin/env node
/**
 * Offline Deterministic Harbor 1.4 Verifier for `banner-run/arena`.
 *
 * Runs completely offline (`network_mode = "no-network"`) with the frozen engine and
 * hidden private evaluation seeds (`5001..5006`) baked into `/tests/`.
 *
 * Evaluates `/episode/workspace/submission.json`'s `code` across:
 *   6 hidden seeds (5001..5006) x 2 paired side-swaps x 3 calibrated opponents
 *   (`rush_runners`, `engineer_bridge`, `adaptive_tactician`) = 36 held-out matches
 *   in Pure 4v4 CTF on `broken_river`.
 *
 * Harbor 0.28.0 output contract:
 *   - `/logs/verifier/reward.txt`      : scalar float in [0.0, 1.0]
 *   - `/logs/verifier/reward.json`     : ONLY flat finite numeric (int/float) values!
 *   - `/logs/verifier/metrics.json`    : full structured breakdown (opponents, seeds, verbs, audits)
 *   - `/logs/verifier/best-replay.json`: highest-scoring viewer-ready ReplayRecord JSON
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  DEFAULT_TEAM_KITS_4V4,
  assertZeroLeakTeamObservation,
  checkInvariants,
  compileTeamBot,
  observeTeam,
  runMatch,
  screenBotCode,
  type CommandOp,
  type MatchConfig,
  type ReplayRecord,
  type VerbTelemetry,
} from './engine/ctf-engine/src/index.ts';
import { BASELINE_BY_ID, type BaselineId } from './engine/ctf-eval/src/baselines.ts';

const BENCHMARK_ID = 'banner-run.v2';
const TASK_ID = 'banner-run/arena';
const PRIVATE_SEEDS: readonly number[] = [5001, 5002, 5003, 5004, 5005, 5006] as const;
const OPPONENTS: readonly BaselineId[] = [
  'rush_runners',
  'engineer_bridge',
  'adaptive_tactician',
] as const;

interface OpponentStats {
  opponent: BaselineId;
  wins: number;
  draws: number;
  losses: number;
  matches: number;
  points: number;
  winRate: number;
  goalsFor: number;
  goalsAgainst: number;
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

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function emptyVerbs() {
  return {
    captures: 0,
    steals: 0,
    tagsLanded: 0,
    returns: 0,
    drops: 0,
    handoffs: 0,
    throwsLaunched: 0,
    throwsCaught: 0,
    throwsIntercepted: 0,
    planksPlaced: 0,
    planksDemoed: 0,
    dirtDug: 0,
    radioSent: 0,
    faults: 0,
    illegalCommands: 0,
    commands: {
      wait: 0,
      look: 0,
      go: 0,
      tag: 0,
      pass: 0,
      throw: 0,
      place: 0,
      demo: 0,
      dig: 0,
      beacon: 0,
      smoke: 0,
      bola: 0,
    } as Record<CommandOp, number>,
  };
}

function addVerbs(acc: ReturnType<typeof emptyVerbs>, tel: VerbTelemetry): void {
  acc.captures += tel.captures[0];
  acc.steals += tel.steals[0];
  acc.tagsLanded += tel.tagsLanded[0];
  acc.returns += tel.returns[0];
  acc.drops += tel.drops[0];
  acc.handoffs += tel.handoffs[0];
  acc.throwsLaunched += tel.throwsLaunched[0];
  acc.throwsCaught += tel.throwsCaught[0];
  acc.throwsIntercepted += tel.throwsIntercepted[0];
  acc.planksPlaced += tel.planksPlaced[0];
  acc.planksDemoed += tel.planksDemoed[0];
  acc.dirtDug += tel.dirtDug[0];
  acc.radioSent += tel.radioSent[0];
  acc.faults += tel.faults[0];
  acc.illegalCommands += tel.illegalCommands[0];
  for (const op of Object.keys(acc.commands) as CommandOp[]) {
    acc.commands[op] += tel.commands[op][0];
  }
}

async function writeOutputs(
  outDir: string,
  reward: number,
  metrics: Record<string, unknown>,
  bestReplay: Record<string, unknown> | null
): Promise<void> {
  await mkdir(outDir, { recursive: true });
  const safeReward = Number(clamp(Number.isFinite(reward) ? reward : 0, 0, 1).toFixed(4));
  await writeFile(join(outDir, 'reward.txt'), `${safeReward.toFixed(4)}\n`, 'utf8');
  await writeFile(join(outDir, 'reward.json'), `${JSON.stringify({ reward: safeReward }, null, 2)}\n`, 'utf8');
  await writeFile(join(outDir, 'metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
  if (bestReplay) {
    await writeFile(join(outDir, 'best-replay.json'), `${JSON.stringify(bestReplay)}\n`, 'utf8');
  }
}

async function main(): Promise<void> {
  const t0 = performance.now();
  const { submission, output } = parseArgs(process.argv.slice(2));

  const fail = async (reason: string, codeSha256: string | null = null) => {
    const metrics = {
      passed: false,
      reward: 0,
      benchmark: BENCHMARK_ID,
      task: TASK_ID,
      submissionPath: submission,
      codeSha256,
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

  const code = typeof rawSub.code === 'string' ? rawSub.code : '';
  if (!code.trim()) {
    await fail('Submission JSON missing non-empty `code` string');
    return;
  }
  const codeSha256 = sha256Hex(code);

  const screen = screenBotCode(code);
  if (!screen.allowed) {
    await fail(`Static security screen rejected bot: ${screen.reason}`, codeSha256);
    return;
  }

  const compiled = compileTeamBot(code);
  const compileOk = compiled.ok && !compiled.securityViolation;
  const compileErr = compiled.error;
  compiled.dispose();
  if (!compileOk) {
    await fail(`Bot failed sandbox compilation: ${compileErr ?? 'unknown error'}`, codeSha256);
    return;
  }

  const perOpponent: Record<string, OpponentStats> = {};
  const seedPoints: Record<string, number[]> = {};
  for (const s of PRIVATE_SEEDS) seedPoints[String(s)] = [];

  const verbs = emptyVerbs();
  let wins = 0;
  let draws = 0;
  let losses = 0;
  let points = 0;
  let totalMatches = 0;
  let totalGoalsFor = 0;
  let totalGoalsAgainst = 0;
  let totalFaults = 0;
  let totalIllegal = 0;
  let invariantBeatsChecked = 0;
  let invariantViolations = 0;
  let zeroLeakChecksPassed = 0;
  let zeroLeakViolations = 0;

  let bestReplay: {
    record: ReplayRecord;
    opponent: BaselineId;
    seed: number;
    swapSides: boolean;
    points: number;
    diff: number;
    goalsFor: number;
    tier: number;
  } | null = null;

  for (const oppId of OPPONENTS) {
    const oppSpec = BASELINE_BY_ID[oppId];
    let oW = 0;
    let oD = 0;
    let oL = 0;
    let oPts = 0;
    let oGF = 0;
    let oGA = 0;
    let oN = 0;

    for (const seed of PRIVATE_SEEDS) {
      for (const swapSides of [false, true] as const) {
        const cfg: MatchConfig = {
          family: 'broken_river',
          teamSize: 4,
          pureRules: true,
          swapSides,
          kits: [DEFAULT_TEAM_KITS_4V4, DEFAULT_TEAM_KITS_4V4],
        };
        const fullLeakAudit = oppId === 'adaptive_tactician' && seed === PRIVATE_SEEDS[0];

        const replay = runMatch(seed, cfg, code, oppSpec.code, {
          recordFrames: true,
          onBeat: (state, frame) => {
            invariantBeatsChecked += 1;
            const inv = checkInvariants(state);
            if (!inv.ok) invariantViolations += inv.violations.length;

            if (fullLeakAudit || frame.beat === 0 || frame.beat === 59 || frame.beat === 60 || state.done) {
              for (const t of [0, 1] as const) {
                try {
                  assertZeroLeakTeamObservation(state, t, observeTeam(state, t));
                  zeroLeakChecksPassed += 1;
                } catch {
                  zeroLeakViolations += 1;
                }
              }
            }
          },
        });

        const pts = replay.winner === 0 ? 1 : replay.winner === 'draw' ? 0.5 : 0;
        if (pts === 1) {
          oW += 1;
          wins += 1;
        } else if (pts === 0.5) {
          oD += 1;
          draws += 1;
        } else {
          oL += 1;
          losses += 1;
        }
        oPts += pts;
        points += pts;
        oN += 1;
        totalMatches += 1;
        oGF += replay.finalScore[0];
        oGA += replay.finalScore[1];
        totalGoalsFor += replay.finalScore[0];
        totalGoalsAgainst += replay.finalScore[1];
        totalFaults += replay.telemetry.faults[0];
        totalIllegal += replay.telemetry.illegalCommands[0];
        seedPoints[String(seed)]!.push(pts);
        addVerbs(verbs, replay.telemetry);

        const diff = replay.finalScore[0] - replay.finalScore[1];
        const cand = {
          record: replay,
          opponent: oppId,
          seed,
          swapSides,
          points: pts,
          diff,
          goalsFor: replay.finalScore[0],
          tier: oppSpec.tier,
        };
        if (
          !bestReplay ||
          cand.points > bestReplay.points ||
          (cand.points === bestReplay.points && cand.diff > bestReplay.diff) ||
          (cand.points === bestReplay.points && cand.diff === bestReplay.diff && cand.tier > bestReplay.tier)
        ) {
          bestReplay = cand;
        }
      }
    }

    perOpponent[oppId] = {
      opponent: oppId,
      wins: oW,
      draws: oD,
      losses: oL,
      matches: oN,
      points: Number(oPts.toFixed(4)),
      winRate: Number((oPts / Math.max(1, oN)).toFixed(4)),
      goalsFor: oGF,
      goalsAgainst: oGA,
    };
  }

  // Independent bitwise determinism check on seed 5001
  const detCfg: MatchConfig = {
    family: 'broken_river',
    teamSize: 4,
    pureRules: true,
    swapSides: false,
    kits: [DEFAULT_TEAM_KITS_4V4, DEFAULT_TEAM_KITS_4V4],
  };
  const detA = runMatch(PRIVATE_SEEDS[0]!, detCfg, code, BASELINE_BY_ID.adaptive_tactician.code, {
    recordFrames: false,
  });
  const detB = runMatch(PRIVATE_SEEDS[0]!, detCfg, code, BASELINE_BY_ID.adaptive_tactician.code, {
    recordFrames: false,
  });
  const deterministicParity = detA.finalHash === detB.finalHash;

  const winRate = points / Math.max(1, totalMatches);
  const captureDiff = totalGoalsFor - totalGoalsAgainst;
  const capMarginScore = clamp(0.5 + captureDiff / (totalMatches * 1.5), 0, 1);

  const cleanAudit =
    totalFaults === 0 &&
    totalIllegal === 0 &&
    invariantViolations === 0 &&
    zeroLeakViolations === 0 &&
    deterministicParity;

  // Continuous reward in [0.0, 1.0]: 80% held-out paired win rate + 20% capture differential bonus
  // Strictly 0.0 on any fault, illegal command, invariant violation, or fog leak.
  const reward = cleanAudit ? Number(clamp(0.8 * winRate + 0.2 * capMarginScore, 0, 1).toFixed(4)) : 0;

  const seedWinRates: Record<string, number> = {};
  for (const s of PRIVATE_SEEDS) {
    const arr = seedPoints[String(s)]!;
    seedWinRates[String(s)] = Number((arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length)).toFixed(4));
  }

  const viewerReplay = bestReplay
    ? {
        ...bestReplay.record,
        label: `Submitted Bot vs ${bestReplay.opponent} (seed ${bestReplay.seed}, ${bestReplay.swapSides ? 'side1' : 'side0'}, ${bestReplay.record.finalScore[0]}-${bestReplay.record.finalScore[1]})`,
        teamModels: ['candidate', bestReplay.opponent],
        meta: {
          benchmark: BENCHMARK_ID,
          task: TASK_ID,
          format: 'pure-4v4',
          pureRules: true,
          teamModels: ['candidate', bestReplay.opponent],
          seed: bestReplay.seed,
          swapSides: bestReplay.swapSides,
          codeSha256,
        },
      }
    : null;

  const metrics = {
    passed: cleanAudit,
    reward,
    benchmark: BENCHMARK_ID,
    task: TASK_ID,
    privateSeeds: [...PRIVATE_SEEDS],
    opponents: [...OPPONENTS],
    codeSha256,
    winRate: Number(winRate.toFixed(4)),
    capMarginScore: Number(capMarginScore.toFixed(4)),
    record: { wins, draws, losses, matches: totalMatches, points: Number(points.toFixed(4)) },
    capturesFor: totalGoalsFor,
    capturesAgainst: totalGoalsAgainst,
    captureDiff,
    faults: totalFaults,
    illegalCommands: totalIllegal,
    perOpponent,
    seedWinRates,
    verbBreakdown: verbs,
    invariants: {
      invariantBeatsChecked,
      invariantViolations,
      zeroLeakChecksPassed,
      zeroLeakViolations,
      deterministicParity,
      determinismFinalHash: detA.finalHash,
    },
    elapsedMs: Math.round(performance.now() - t0),
  };

  await writeOutputs(output, reward, metrics, viewerReplay);

  console.log(
    JSON.stringify(
      {
        passed: metrics.passed,
        reward: metrics.reward,
        winRate: metrics.winRate,
        captureDiff: metrics.captureDiff,
        faults: metrics.faults,
        perOpponent: Object.fromEntries(
          OPPONENTS.map((o) => [o, `${perOpponent[o]!.wins}-${perOpponent[o]!.draws}-${perOpponent[o]!.losses}`])
        ),
        elapsedMs: metrics.elapsedMs,
      },
      null,
      2
    )
  );
}

main().catch(async (err) => {
  console.error(err);
  process.exit(1);
});
