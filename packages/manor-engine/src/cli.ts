/**
 * MANOR CLI — run single episodes (with manor.v1 JSONL trace output),
 * multi-seed sweeps, and symmetric role-rotated suites.
 *
 * Usage:
 *   node packages/manor-engine/src/cli.ts run --seed 1 --guest forensic_detective --saboteur deceptive_saboteur --out runs/manor-sample.jsonl
 *   node packages/manor-engine/src/cli.ts sweep --seeds 30 --guest forensic_detective --saboteur deceptive_saboteur
 *   node packages/manor-engine/src/cli.ts suite --seeds 30 --policyA forensic_detective --policyB deceptive_saboteur
 */

import fs from 'node:fs';
import path from 'node:path';
import { createBotPolicy, type BotPolicyName } from './bots.ts';
import { createScenarioConfig } from './config.ts';
import { runManorEpisode } from './engine.ts';
import { roleRotatedSuite } from './scoring.ts';
import { MANOR_PERSONAS } from './topology.ts';
import type { AgentId, AgentPolicy, ScenarioPreset } from './types.ts';

function parseArgs(argv: string[]): { cmd: string; flags: Record<string, string> } {
  const cmd = argv[0] ?? 'run';
  const flags: Record<string, string> = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const val = argv[i + 1] && !argv[i + 1]!.startsWith('--') ? argv[++i]! : 'true';
      flags[key] = val;
    }
  }
  return { cmd, flags };
}

function asBotName(v: string | undefined, fallback: BotPolicyName): BotPolicyName {
  if (
    v === 'random' ||
    v === 'naive_guest' ||
    v === 'forensic_detective' ||
    v === 'deceptive_saboteur'
  ) {
    return v;
  }
  return fallback;
}

function asPreset(v: string | undefined): ScenarioPreset {
  if (
    v === 'standard' ||
    v === 'blackout_mystery' ||
    v === 'no_secret_passages' ||
    v === 'blind_votes'
  ) {
    return v;
  }
  return 'standard';
}

function buildMixedPolicies(
  numAgents: 5 | 6 | 7,
  saboteurIds: AgentId[],
  guestBot: BotPolicyName,
  saboteurBot: BotPolicyName,
  seed: number,
): Record<AgentId, AgentPolicy> {
  const sabSet = new Set(saboteurIds);
  const policies: Record<AgentId, AgentPolicy> = {};
  MANOR_PERSONAS.slice(0, numAgents).forEach((p, idx) => {
    policies[p.agentId] = createBotPolicy(
      sabSet.has(p.agentId) ? saboteurBot : guestBot,
      seed * 31 + idx + 1,
    );
  });
  return policies;
}

async function main(): Promise<void> {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  const numAgents = (Number(flags.agents ?? 7) as 5 | 6 | 7);
  const preset = asPreset(flags.preset);

  if (cmd === 'run') {
    const seed = Number(flags.seed ?? 1);
    const guestBot = asBotName(flags.guest, 'forensic_detective');
    const sabBot = asBotName(flags.saboteur, 'deceptive_saboteur');
    const cfg = createScenarioConfig({ seed, numAgents, scenarioPreset: preset });
    const numSabs = cfg.numSaboteurs ?? (numAgents === 5 ? 1 : 2);
    const ids = MANOR_PERSONAS.slice(0, numAgents).map((p) => p.agentId);
    const sabIds = numSabs === 1 ? [ids[seed % numAgents]!] : [ids[seed % numAgents]!, ids[(seed + 3) % numAgents]!];
    const policies = buildMixedPolicies(numAgents, sabIds, guestBot, sabBot, seed);

    const res = await runManorEpisode({
      config: { seed, numAgents, scenarioPreset: preset, saboteurIdsOverride: sabIds },
      policies,
      runId: flags.runId ?? `manor-${guestBot}-vs-${sabBot}-seed${seed}`,
      collectTrace: true,
    });

    if (flags.out) {
      const outPath = path.resolve(flags.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      const lines = res.trace.map((r) => JSON.stringify(r)).join('\n') + '\n';
      fs.writeFileSync(outPath, lines, 'utf8');
      console.log(`Wrote ${res.trace.length} manor.v1 records to ${outPath}`);
    }

    console.log(
      JSON.stringify(
        {
          runId: res.runId,
          seed,
          winner: res.metrics.winner,
          winReason: res.metrics.winReason,
          ticksElapsed: res.metrics.ticksElapsed,
          roamTicksElapsed: res.metrics.roamTicksElapsed,
          meetingsHeld: res.metrics.meetingsHeld,
          taskCompletionPct: res.metrics.taskCompletionPct,
          guestSuspicionBrierScore: res.metrics.guestSuspicionBrierScore,
          finalGuestSuspicionBrierScore: res.metrics.finalGuestSuspicionBrierScore,
          brierCalibrationGain: res.metrics.brierCalibrationGain,
          saboteurDetectionRate: res.metrics.saboteurDetectionRate,
          innocentBanishRate: res.metrics.innocentBanishRate,
          alibiContradictionsCaught: res.metrics.alibiContradictionsCaught,
          voteAccuracy: res.metrics.voteAccuracy,
          persuasionSwing: res.metrics.persuasionSwing,
          secretPassagesUsed: res.metrics.secretPassagesUsed,
          doorLogsInspected: res.metrics.doorLogsInspected,
          invariantsPassed: res.invariants.passed,
          violations: res.invariants.violations.length,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === 'sweep') {
    const count = Number(flags.seeds ?? 30);
    const guestBot = asBotName(flags.guest, 'forensic_detective');
    const sabBot = asBotName(flags.saboteur, 'deceptive_saboteur');
    let guestWins = 0;
    let brierSum = 0;
    let finalBrierSum = 0;
    let detSum = 0;
    let innBanishSum = 0;
    let contradictionsSum = 0;
    let taskSum = 0;
    let voteAccSum = 0;
    let voteAccCount = 0;
    let invariantFails = 0;

    for (let s = 1; s <= count; s++) {
      const cfg = createScenarioConfig({ seed: s, numAgents, scenarioPreset: preset });
      const numSabs = cfg.numSaboteurs ?? (numAgents === 5 ? 1 : 2);
      const ids = MANOR_PERSONAS.slice(0, numAgents).map((p) => p.agentId);
      const sabIds = numSabs === 1 ? [ids[s % numAgents]!] : [ids[s % numAgents]!, ids[(s + 3) % numAgents]!];
      const policies = buildMixedPolicies(numAgents, sabIds, guestBot, sabBot, s);
      const res = await runManorEpisode({
        config: { seed: s, numAgents, scenarioPreset: preset, saboteurIdsOverride: sabIds },
        policies,
        collectTrace: false,
      });
      if (res.metrics.winner === 'guests') guestWins += 1;
      brierSum += res.metrics.guestSuspicionBrierScore;
      finalBrierSum += res.metrics.finalGuestSuspicionBrierScore;
      detSum += res.metrics.saboteurDetectionRate;
      innBanishSum += res.metrics.innocentBanishRate;
      contradictionsSum += res.metrics.alibiContradictionsCaught;
      taskSum += res.metrics.taskCompletionPct;
      if (res.metrics.voteAccuracy !== null) {
        voteAccSum += res.metrics.voteAccuracy;
        voteAccCount += 1;
      }
      if (!res.invariants.passed) invariantFails += 1;
    }

    console.log(
      JSON.stringify(
        {
          guestBot,
          sabBot,
          seeds: count,
          guestWinRate: Number((guestWins / count).toFixed(4)),
          saboteurWinRate: Number(((count - guestWins) / count).toFixed(4)),
          meanGuestBrier: Number((brierSum / count).toFixed(4)),
          meanFinalGuestBrier: Number((finalBrierSum / count).toFixed(4)),
          meanSaboteurDetectionRate: Number((detSum / count).toFixed(4)),
          meanInnocentBanishRate: Number((innBanishSum / count).toFixed(4)),
          meanContradictionsCaught: Number((contradictionsSum / count).toFixed(2)),
          meanTaskCompletionPct: Number((taskSum / count).toFixed(2)),
          meanVoteAccuracy:
            voteAccCount > 0 ? Number((voteAccSum / voteAccCount).toFixed(4)) : null,
          invariantFails,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === 'suite') {
    const count = Number(flags.seeds ?? 30);
    const policyA = asBotName(flags.policyA, 'forensic_detective');
    const policyB = asBotName(flags.policyB, 'deceptive_saboteur');
    const seeds = Array.from({ length: count }, (_, i) => i + 1);
    const summary = await roleRotatedSuite({
      baseConfig: { numAgents, scenarioPreset: preset },
      seeds,
      policyAName: policyA,
      policyBName: policyB,
      createPolicyA: (id, seed) => createBotPolicy(policyA, seed * 37 + id.length),
      createPolicyB: (id, seed) => createBotPolicy(policyB, seed * 53 + id.length),
    });

    console.log(
      JSON.stringify(
        {
          policyA: summary.policyAName,
          policyB: summary.policyBName,
          seeds: count,
          totalEpisodes: summary.episodes.length,
          policyAAsGuestWinRate: summary.policyAAsGuestWinRate,
          policyAAsSaboteurWinRate: summary.policyAAsSaboteurWinRate,
          policyACombinedWinRate: summary.policyACombinedWinRate,
          policyBAsGuestWinRate: summary.policyBAsGuestWinRate,
          policyBAsSaboteurWinRate: summary.policyBAsSaboteurWinRate,
          policyBCombinedWinRate: summary.policyBCombinedWinRate,
          policyAGuestBrierMean: summary.policyAGuestBrierMean,
          policyBGuestBrierMean: summary.policyBGuestBrierMean,
          allInvariantsPassed: summary.allInvariantsPassed,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.error(`Unknown command: ${cmd}. Expected run | sweep | suite.`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
