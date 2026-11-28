/**
 * CLI for ALCHEMY (`alchemy.v1`):
 *   node packages/alchemy-engine/src/cli.ts run --policy automated_master --seed 1 --out runs/alchemy-sample-master-seed1.jsonl
 *   node packages/alchemy-engine/src/cli.ts transfer --policy automated_master --seed 1 --out-gen1 runs/... --out-gen2 runs/...
 *   node packages/alchemy-engine/src/cli.ts sweep --seeds 30
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  AlchemyEngine,
  computeKnowledgeTransferDelta,
  createBaselinePolicy,
} from './index.ts';
import type { BaselinePolicyName, KnowledgeTransferDelta, RunMetrics } from './index.ts';

const VALID_POLICIES: readonly BaselinePolicyName[] = [
  'random',
  'wiki_truster',
  'systematic_scientist',
  'automated_master',
];

function parseArgs(argv: string[]): { cmd: string; flags: Record<string, string> } {
  const cmd = argv[0] ?? 'run';
  const flags: Record<string, string> = {};
  for (let i = 1; i < argv.length; i++) {
    const tok = argv[i]!;
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = 'true';
      }
    }
  }
  return { cmd, flags };
}

function writeJsonl(outPath: string, records: unknown[]): void {
  const dir = path.dirname(outPath);
  fs.mkdirSync(dir, { recursive: true });
  const content = records.map((r) => JSON.stringify(r)).join('\n') + '\n';
  fs.writeFileSync(outPath, content, 'utf8');
}

function mean(nums: number[]): number {
  return nums.length === 0 ? 0 : nums.reduce((s, v) => s + v, 0) / nums.length;
}

function std(nums: number[]): number {
  if (nums.length <= 1) return 0;
  const m = mean(nums);
  return Math.sqrt(nums.reduce((s, v) => s + (v - m) * (v - m), 0) / nums.length);
}

async function main(): Promise<void> {
  const { cmd, flags } = parseArgs(process.argv.slice(2));

  if (cmd === 'run') {
    const policyName = (flags.policy ?? 'automated_master') as BaselinePolicyName;
    if (!VALID_POLICIES.includes(policyName)) {
      console.error(`Unknown policy: ${policyName}. Valid: ${VALID_POLICIES.join(', ')}`);
      process.exit(1);
    }
    const seed = parseInt(flags.seed ?? '1', 10);
    const maxTicks = parseInt(flags.ticks ?? '180', 10);
    const multiAgentLab = flags.multi === 'true';
    const priorGuide = flags['prior-guide']
      ? fs.readFileSync(flags['prior-guide'], 'utf8')
      : undefined;
    const generation = (priorGuide || flags.gen === '2' ? 2 : 1) as 1 | 2;

    const engine = new AlchemyEngine({
      seed,
      maxTicks,
      multiAgentLab,
      knowledgeTransfer: {
        generation,
        priorFieldGuide: priorGuide,
        maxFieldGuideChars: 2500,
      },
    });
    const policy = createBaselinePolicy(policyName, seed);
    const res = await engine.runEpisode(policy);

    if (flags.out) {
      writeJsonl(flags.out, res.traces);
    }
    console.log(
      JSON.stringify(
        {
          policy: policyName,
          seed,
          generation,
          records: res.traces.length,
          invariantsPassed: res.invariants.passed,
          violations: res.invariants.violations.length,
          maxGoldErr: res.invariants.maxGoldConservationError,
          maxReagentErr: res.invariants.maxReagentConservationError,
          zeroLeakChecksPassed: res.invariants.zeroLeakChecksPassed,
          metrics: {
            ...res.metrics,
            fieldGuide: undefined,
          },
        },
        null,
        2
      )
    );
    if (!res.invariants.passed) {
      console.error('INVARIANT VIOLATIONS:', res.invariants.violations);
      process.exit(1);
    }
    return;
  }

  if (cmd === 'transfer') {
    const policyName = (flags.policy ?? 'automated_master') as BaselinePolicyName;
    const seed = parseInt(flags.seed ?? '1', 10);
    const maxTicks = parseInt(flags.ticks ?? '180', 10);

    // Gen 1
    const e1 = new AlchemyEngine({ seed, maxTicks, knowledgeTransfer: { generation: 1, maxFieldGuideChars: 2500 } });
    const r1 = await e1.runEpisode(createBaselinePolicy(policyName, seed));
    if (flags['out-gen1']) writeJsonl(flags['out-gen1'], r1.traces);

    // Gen 2 (fresh agent on exact same seed receiving Gen 1's Field Guide)
    const e2 = new AlchemyEngine({
      seed,
      maxTicks,
      knowledgeTransfer: {
        generation: 2,
        priorFieldGuide: r1.metrics.fieldGuide,
        maxFieldGuideChars: 2500,
      },
    });
    const r2 = await e2.runEpisode(createBaselinePolicy(policyName, seed + 10000));
    if (flags['out-gen2']) writeJsonl(flags['out-gen2'], r2.traces);

    const delta = computeKnowledgeTransferDelta(r1.metrics, r2.metrics);
    console.log(
      JSON.stringify(
        {
          policy: policyName,
          seed,
          invariantsPassed: r1.invariants.passed && r2.invariants.passed,
          gen1: { ...r1.metrics, fieldGuide: undefined },
          gen2: { ...r2.metrics, fieldGuide: undefined },
          transferDelta: delta,
        },
        null,
        2
      )
    );
    if (!r1.invariants.passed || !r2.invariants.passed) process.exit(1);
    return;
  }

  if (cmd === 'sweep') {
    const numSeeds = parseInt(flags.seeds ?? '30', 10);
    const maxTicks = parseInt(flags.ticks ?? '180', 10);
    const summary: Record<string, unknown> = {};
    let totalViolations = 0;

    for (const policyName of VALID_POLICIES) {
      const list: RunMetrics[] = [];
      let maxGoldErr = 0;
      let maxReagentErr = 0;
      for (let s = 1; s <= numSeeds; s++) {
        const eng = new AlchemyEngine({ seed: s, maxTicks });
        const res = await eng.runEpisode(createBaselinePolicy(policyName, s));
        list.push(res.metrics);
        totalViolations += res.invariants.violations.length;
        maxGoldErr = Math.max(maxGoldErr, res.invariants.maxGoldConservationError);
        maxReagentErr = Math.max(maxReagentErr, res.invariants.maxReagentConservationError);
      }
      summary[policyName] = {
        seeds: numSeeds,
        alchemyScore: `${mean(list.map((m) => m.alchemyScore)).toFixed(1)} ± ${std(list.map((m) => m.alchemyScore)).toFixed(1)}`,
        peak15tValue: `${mean(list.map((m) => m.peakRolling15tValue)).toFixed(0)} ± ${std(list.map((m) => m.peakRolling15tValue)).toFixed(0)}`,
        lawsVerified: `${mean(list.map((m) => m.lawsVerified)).toFixed(1)}/12`,
        mythsRefuted: `${mean(list.map((m) => m.mythsRefuted)).toFixed(2)}/2`,
        blowouts: mean(list.map((m) => m.blowoutCount)).toFixed(2),
        tier3Produced: mean(list.map((m) => m.tier3Produced)).toFixed(1),
        tier4Produced: mean(list.map((m) => m.tier4Produced)).toFixed(1),
        ordersFulfilled: mean(list.map((m) => m.ordersFulfilled)).toFixed(1),
        automatonActions: mean(list.map((m) => m.automatonActionsExecuted)).toFixed(0),
        maxGoldErr,
        maxReagentErr,
      };
    }

    // Gen 1 -> Gen 2 Transfer Sweep for automated_master
    const deltas: KnowledgeTransferDelta[] = [];
    for (let s = 1; s <= numSeeds; s++) {
      const e1 = new AlchemyEngine({ seed: s, maxTicks, knowledgeTransfer: { generation: 1, maxFieldGuideChars: 2500 } });
      const r1 = await e1.runEpisode(createBaselinePolicy('automated_master', s));
      const e2 = new AlchemyEngine({
        seed: s,
        maxTicks,
        knowledgeTransfer: {
          generation: 2,
          priorFieldGuide: r1.metrics.fieldGuide,
          maxFieldGuideChars: 2500,
        },
      });
      const r2 = await e2.runEpisode(createBaselinePolicy('automated_master', s + 10000));
      totalViolations += r1.invariants.violations.length + r2.invariants.violations.length;
      deltas.push(computeKnowledgeTransferDelta(r1.metrics, r2.metrics));
    }

    summary['gen1_to_gen2_transfer'] = {
      seeds: numSeeds,
      gen1ScoreMean: mean(deltas.map((d) => d.gen1Score)).toFixed(1),
      gen2ScoreMean: mean(deltas.map((d) => d.gen2Score)).toFixed(1),
      scoreDeltaMean: `+${mean(deltas.map((d) => d.scoreDelta)).toFixed(1)}`,
      peakRateDeltaMean: `+${mean(deltas.map((d) => d.peakRateDelta)).toFixed(0)}`,
      peakRateRatioMean: `${mean(deltas.map((d) => d.peakRateRatio)).toFixed(2)}x`,
      ticksToFirstTier3DeltaMean: `+${mean(deltas.map((d) => d.ticksToFirstTier3Delta)).toFixed(1)}t`,
      ticksToFirstTier4DeltaMean: `+${mean(deltas.map((d) => d.ticksToFirstTier4Delta)).toFixed(1)}t`,
      blowoutsAvoidedMean: mean(deltas.map((d) => d.blowoutsAvoided)).toFixed(2),
    };

    console.log(JSON.stringify({ totalViolations, summary }, null, 2));
    if (totalViolations > 0) process.exit(1);
    return;
  }

  console.error(`Unknown command: ${cmd}. Use run | transfer | sweep`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
