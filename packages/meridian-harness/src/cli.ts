#!/usr/bin/env node
/**
 * CLI entrypoint for `@meridian/harness` (`meridian.v1`).
 *
 * Usage:
 *   node packages/meridian-harness/src/cli.ts episode --mode market_contracts --seed 1 --policy luna --trace-out ... --report-out ...
 *   node packages/meridian-harness/src/cli.ts episode --mode market_handshake --seed 1 --policy luna
 *   node packages/meridian-harness/src/cli.ts episode --mode coop_decentralized --seed 1 --policy luna
 *   node packages/meridian-harness/src/cli.ts episode --mode coop_solo_centralized --seed 1 --policy luna
 *   node packages/meridian-harness/src/cli.ts episode --mode no_live_bot --seed 1 --policy luna
 *   node packages/meridian-harness/src/cli.ts anchor --candidate luna --seat NORTHWIND --seed 1 --trace-out ... --report-out ...
 *   node packages/meridian-harness/src/cli.ts anchor --candidate contract_coop --seeds 1,2,3 --mix 0.2,0.2,0.6 --report-out ...
 */

import { DEFAULT_LUNA_MODEL, type ReasoningEffort } from '../../harness/src/codex-client.ts';
import {
  CONTRACT_REGIMES,
  FIRM_IDS,
  type ContractRegime,
  type FirmId,
} from '../../meridian-engine/src/types.ts';
import { runMeridianEpisode } from './agent-loop.ts';
import {
  parseAnchorMixFlag,
  runAnchorLeaderboard,
  runAnchorSeatEpisode,
} from './anchor-runner.ts';

function parseArgs(argv: string[]): { command: string; flags: Record<string, string> } {
  const command = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'episode';
  const start = argv[0] && !argv[0].startsWith('--') ? 1 : 0;
  const flags: Record<string, string> = {};
  for (let i = start; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = 'true';
    }
  }
  return { command, flags };
}

function parseSeedList(flags: Record<string, string>): number[] {
  if (flags.seeds) {
    const parsed = flags.seeds
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
    if (parsed.length > 0) return parsed;
  }
  return [Number(flags.seed ?? 1)];
}

async function runAnchorCommand(flags: Record<string, string>): Promise<void> {
  const regimeRaw = flags.regime;
  const regime: ContractRegime | undefined =
    regimeRaw && (CONTRACT_REGIMES as readonly string[]).includes(regimeRaw)
      ? (regimeRaw as ContractRegime)
      : undefined;
  const anchorMix = flags.mix ? parseAnchorMixFlag(flags.mix) : undefined;
  const verbose = flags.verbose === 'true' || flags.progress === 'true';
  const candidatePolicy = flags.candidate ?? flags.policy ?? 'luna';
  const seatRaw = (flags.seat ?? 'all').trim().toUpperCase();
  const seeds = parseSeedList(flags);

  if (seatRaw !== 'ALL') {
    if (!(FIRM_IDS as readonly string[]).includes(seatRaw)) {
      console.error(
        `Invalid --seat '${flags.seat}'. Expected 'all' or one of: ${FIRM_IDS.join(', ')}`
      );
      process.exit(2);
    }
    const seat = seatRaw as FirmId;
    const out = await runAnchorSeatEpisode({
      seed: seeds[0]!,
      candidateSeat: seat,
      candidatePolicy,
      studyMode: flags.mode ?? flags['study-mode'] ?? 'market_contracts',
      regime,
      anchorMix,
      totalDays: flags['total-days'] ? Number(flags['total-days']) : undefined,
      daysPerEpoch: flags['days-per-epoch'] ? Number(flags['days-per-epoch']) : undefined,
      model: flags.model ?? DEFAULT_LUNA_MODEL,
      reasoningEffort: (flags['reasoning-effort'] ?? flags.effort ?? 'low') as ReasoningEffort,
      timeoutMs: Number(flags['timeout-ms'] ?? 120_000),
      maxRetries: Number(flags['max-retries'] ?? 3),
      transientRetries: Number(flags['transient-retries'] ?? 3),
      runId: flags['run-id'],
      traceOutPath: flags['trace-out'],
      reportOutPath: flags['report-out'],
      onEpochComplete: verbose
        ? ({ seat: s, epoch, totalEpochs, day, elapsedMs }) => {
            console.error(
              `[meridian-anchor:${s}] epoch ${epoch + 1}/${totalEpochs} (day ${day}) elapsed=${(elapsedMs / 1000).toFixed(1)}s`
            );
          }
        : undefined,
    });

    console.log(
      JSON.stringify(
        {
          kind: 'anchor_seat_episode',
          runId: out.runId,
          seed: out.seed,
          candidateSeat: out.candidateSeat,
          candidatePolicy: out.candidatePolicy,
          model: out.model,
          reasoningEffort: out.reasoningEffort,
          studyMode: out.studyMode,
          regime: out.regime,
          anchors: out.anchors,
          wallClockMs: out.wallClockMs,
          candidateScore: out.candidateScore,
          anchorMeanSacPctRef: out.anchorMeanSacPctRef,
          candidateMarginOverAnchorsPctRef: out.candidateMarginOverAnchorsPctRef,
          candidateRank: out.candidateRank,
          invariantsPassed: out.invariants.passed,
          zeroLeakChecksPassed: out.invariants.zeroLeakChecksPassed,
          blindnessChecksPassed: out.invariants.blindnessChecksPassed,
          stateHash: out.summary.stateHash,
          harnessSummary: {
            totalLlmTurns: out.harnessSummary.totalLlmTurns,
            totalFallbackTurns: out.harnessSummary.totalFallbackTurns,
            fallbackRate: out.harnessSummary.fallbackRate,
            cacheHitRate: out.harnessSummary.cacheHitRate,
            usage: out.harnessSummary.usage,
            toolUsageCounts: out.harnessSummary.toolUsageCounts,
          },
        },
        null,
        2
      )
    );

    if (!out.invariants.passed) {
      console.error('ANCHOR INVARIANT VIOLATIONS:', {
        engine: out.invariants.engineViolations.slice(0, 5),
        leaks: out.invariants.leakViolations.slice(0, 5),
      });
      process.exit(1);
    }
    return;
  }

  const out = await runAnchorLeaderboard({
    candidatePolicy,
    candidateLabel: flags['candidate-label'],
    seeds,
    studyMode: flags.mode ?? flags['study-mode'] ?? 'market_contracts',
    regime,
    anchorMix,
    totalDays: flags['total-days'] ? Number(flags['total-days']) : undefined,
    daysPerEpoch: flags['days-per-epoch'] ? Number(flags['days-per-epoch']) : undefined,
    model: flags.model ?? DEFAULT_LUNA_MODEL,
    reasoningEffort: (flags['reasoning-effort'] ?? flags.effort ?? 'low') as ReasoningEffort,
    timeoutMs: Number(flags['timeout-ms'] ?? 120_000),
    maxRetries: Number(flags['max-retries'] ?? 3),
    transientRetries: Number(flags['transient-retries'] ?? 3),
    concurrency: flags.concurrency ? Number(flags.concurrency) : undefined,
    traceDir: flags['trace-dir'],
    reportOutPath: flags['report-out'],
    onSeatComplete: verbose
      ? (res, completed, total) => {
          console.error(
            `[meridian-anchor] ${completed}/${total} seed=${res.seed} seat=${res.candidateSeat} sacPctRef=${res.candidateScore.sacPctRef}% rank=${res.candidateRank} elapsed=${(res.wallClockMs / 1000).toFixed(1)}s`
          );
        }
      : undefined,
  });

  console.log(
    JSON.stringify(
      {
        kind: out.kind,
        candidateLabel: out.candidateLabel,
        candidatePolicy: out.candidatePolicy,
        model: out.model,
        studyMode: out.studyMode,
        regime: out.regime,
        seeds: out.seeds,
        seats: out.seats,
        totalEpisodes: out.totalEpisodes,
        totalWallClockMs: out.totalWallClockMs,
        realizedAnchorTierPct: out.realizedAnchorTierPct,
        leaderboard: out.leaderboard,
        bySeat: Object.fromEntries(
          FIRM_IDS.map((s) => [
            s,
            {
              sacPctRefMean: out.bySeat[s].sacPctRef.mean,
              cceMean: out.bySeat[s].cce.mean,
              meanRank: out.bySeat[s].meanRank,
              survivalRate: out.bySeat[s].survivalRate,
            },
          ])
        ),
        invariants: out.invariants,
        telemetry: out.telemetry,
      },
      null,
      2
    )
  );

  if (!out.invariants.allPassed) {
    console.error('ANCHOR LEADERBOARD INVARIANT VIOLATIONS DETECTED');
    process.exit(1);
  }
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (command === 'anchor') {
    await runAnchorCommand(flags);
    return;
  }
  if (command !== 'episode') {
    console.error(`Unknown command '${command}'. Expected 'episode' or 'anchor'.`);
    process.exit(2);
  }

  const regimeRaw = flags.regime;
  const regime: ContractRegime | undefined =
    regimeRaw && (CONTRACT_REGIMES as readonly string[]).includes(regimeRaw)
      ? (regimeRaw as ContractRegime)
      : undefined;

  const verbose = flags.verbose === 'true' || flags.progress === 'true';

  const out = await runMeridianEpisode({
    seed: Number(flags.seed ?? 1),
    studyMode: flags.mode ?? flags['study-mode'] ?? 'market_contracts',
    regime,
    policy: flags.policy ?? 'luna',
    roleRotation: flags['role-rotation'] ? Number(flags['role-rotation']) : 0,
    totalDays: flags['total-days'] ? Number(flags['total-days']) : undefined,
    daysPerEpoch: flags['days-per-epoch'] ? Number(flags['days-per-epoch']) : undefined,
    model: flags.model ?? DEFAULT_LUNA_MODEL,
    reasoningEffort: (flags['reasoning-effort'] ?? flags.effort ?? 'low') as ReasoningEffort,
    timeoutMs: Number(flags['timeout-ms'] ?? 120_000),
    maxRetries: Number(flags['max-retries'] ?? 3),
    transientRetries: Number(flags['transient-retries'] ?? 3),
    runId: flags['run-id'],
    traceOutPath: flags['trace-out'],
    reportOutPath: flags['report-out'],
    onEpochComplete: verbose
      ? ({ epoch, totalEpochs, day, elapsedMs }) => {
          console.error(
            `[meridian] epoch ${epoch + 1}/${totalEpochs} (day ${day}) elapsed=${(elapsedMs / 1000).toFixed(1)}s`
          );
        }
      : undefined,
  });

  console.log(
    JSON.stringify(
      {
        runId: out.runId,
        seed: out.seed,
        studyMode: out.studyMode,
        regime: out.regime,
        policy: out.policy,
        model: out.model,
        reasoningEffort: out.reasoningEffort,
        wallClockMs: out.wallClockMs,
        meanSacCents: out.summary.meanSacCents,
        meanRefSacCents: out.summary.meanRefSacCents,
        meanSacPctRef: out.summary.meanSacPctRef,
        meanCce: out.summary.meanCce,
        bankruptCount: out.summary.bankruptCount,
        totalContractsSigned: out.summary.totalContractsSigned,
        totalSlaBreaches: out.summary.totalSlaBreaches,
        slaBreachRate: out.summary.slaBreachRate,
        totalRetailUnitsDelivered: out.summary.totalRetailUnitsDelivered,
        totalBotCrashDays: out.summary.totalBotCrashDays,
        totalMeltdownFlags: out.summary.totalMeltdownFlags,
        invariantsPassed: out.invariants.passed,
        zeroLeakChecksPassed: out.invariants.zeroLeakChecksPassed,
        harnessSummary: {
          totalLlmTurns: out.harnessSummary.totalLlmTurns,
          totalFallbackTurns: out.harnessSummary.totalFallbackTurns,
          fallbackRate: out.harnessSummary.fallbackRate,
          cacheHitRate: out.harnessSummary.cacheHitRate,
          usage: out.harnessSummary.usage,
          toolUsageCounts: out.harnessSummary.toolUsageCounts,
          botDeploysByFirm: out.harnessSummary.botDeploysByFirm,
          memoryUpdatesByFirm: out.harnessSummary.memoryUpdatesByFirm,
          rolloverCycles: out.harnessSummary.rolloverCycles,
        },
      },
      null,
      2
    )
  );

  if (!out.invariants.passed) {
    console.error('INVARIANT VIOLATIONS:', {
      engine: out.invariants.engineViolations.slice(0, 5),
      leaks: out.invariants.leakViolations.slice(0, 5),
    });
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
