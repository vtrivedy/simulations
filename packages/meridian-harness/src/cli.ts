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
 */

import { DEFAULT_LUNA_MODEL, type ReasoningEffort } from '../../harness/src/codex-client.ts';
import { CONTRACT_REGIMES, type ContractRegime } from '../../meridian-engine/src/types.ts';
import { runMeridianEpisode } from './agent-loop.ts';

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

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (command !== 'episode') {
    console.error(`Unknown command '${command}'. Expected 'episode'.`);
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
