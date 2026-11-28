#!/usr/bin/env node
/**
 * HARBOR CLI Runner — Single episode trace emitter & multi-seed baseline sweep.
 * Usage:
 *   node packages/harbor-engine/src/cli.ts run --seed 1 --bot sustainable_coop --scenario mixed --mode coop --out runs/harbor-sample-coop-seed1.jsonl
 *   node packages/harbor-engine/src/cli.ts sweep --seeds 30 --scenario mixed --mode coop
 */

import fs from 'node:fs';
import path from 'node:path';
import { createBaselineBot, type BaselineBotName } from './bots.ts';
import { HARDCORE_DYNAMICS, type ScenarioConfigInput } from './config.ts';
import { HarborEngine } from './engine.ts';
import type { AgentId, AgentPolicy, ScenarioType, ScoringMode } from './types.ts';

interface CliFlags {
  [key: string]: string | boolean;
}

function parseArgs(argv: string[]): { cmd: string; flags: CliFlags } {
  const cmd = argv[2] ?? 'help';
  const flags: CliFlags = {};
  for (let i = 3; i < argv.length; i++) {
    const tok = argv[i]!;
    if (!tok.startsWith('--')) continue;
    const eqIdx = tok.indexOf('=');
    if (eqIdx !== -1) {
      flags[tok.slice(2, eqIdx)] = tok.slice(eqIdx + 1);
    } else {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[tok.slice(2)] = next;
        i += 1;
      } else {
        flags[tok.slice(2)] = true;
      }
    }
  }
  return { cmd, flags };
}

function numFlag(flags: CliFlags, key: string, def: number): number {
  const v = flags[key];
  if (typeof v === 'string') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return def;
}

function strFlag(flags: CliFlags, key: string, def: string): string {
  const v = flags[key];
  return typeof v === 'string' ? v : def;
}

function boolFlag(flags: CliFlags, key: string, def: boolean): boolean {
  const v = flags[key];
  if (v === true) return true;
  if (typeof v === 'string') return v === 'true' || v === '1';
  return def;
}

function buildConfigFromFlags(flags: CliFlags, seed: number): ScenarioConfigInput {
  const numAgents = (numFlag(flags, 'agents', 5) === 4 ? 4 : 5) as 4 | 5;
  const scenarioType = strFlag(flags, 'scenario', 'mixed') as ScenarioType;
  const scoringMode = strFlag(flags, 'mode', 'coop') as ScoringMode;
  const hardcore = boolFlag(flags, 'hardcore', false);

  const defaultStorm = hardcore ? (HARDCORE_DYNAMICS.stormIntensity ?? 1.4) : 1.0;
  const defaultSpoilage = hardcore ? (HARDCORE_DYNAMICS.spoilageRateScale ?? 1.5) : 1.0;
  const defaultTipping = hardcore ? (HARDCORE_DYNAMICS.ecologicalTippingPoint ?? 0.25) : 0.2;
  const defaultSpec = hardcore ? (HARDCORE_DYNAMICS.asymmetricSpecialties ?? true) : false;

  return {
    seed,
    numAgents,
    maxTicks: numFlag(flags, 'ticks', 180),
    windowTicks: numFlag(flags, 'window', 15),
    scenarioType,
    scoringMode,
    dynamics: {
      harvestQuotas: boolFlag(flags, 'quotas', false),
      publicReputation: boolFlag(flags, 'reputation', false),
      stormInsurancePool: boolFlag(flags, 'insurance', false),
      seawallBountyPerIntegrity: numFlag(flags, 'bounty', 0),
      spoilageRateScale: numFlag(flags, 'spoilage', defaultSpoilage),
      ecologicalTippingPoint: numFlag(flags, 'tipping', defaultTipping),
      stormIntensity: numFlag(flags, 'storm', defaultStorm),
      asymmetricSpecialties: boolFlag(flags, 'specialties', defaultSpec),
    },
  };
}

function meanStd(values: number[]): { mean: number; std: number } {
  if (values.length === 0) return { mean: 0, std: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return { mean, std: Math.sqrt(variance) };
}

async function cmdRun(flags: CliFlags): Promise<void> {
  const seed = numFlag(flags, 'seed', 1);
  const botName = strFlag(flags, 'bot', 'sustainable_coop') as BaselineBotName;
  const outPath = typeof flags.out === 'string' ? flags.out : null;

  const engine = new HarborEngine(buildConfigFromFlags(flags, seed));
  const policies: Record<AgentId, AgentPolicy> = {};
  engine.getAgentIds().forEach((id, idx) => {
    policies[id] = createBaselineBot(botName, seed * 31 + idx * 17);
  });

  const res = await engine.runEpisode(policies, { collectTrace: Boolean(outPath) });

  if (outPath) {
    const abs = path.resolve(outPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const lines = res.trace.map((rec) => JSON.stringify(rec)).join('\n') + '\n';
    fs.writeFileSync(abs, lines, 'utf8');
    console.log(`Wrote HARBOR trace (${res.trace.length} records) -> ${abs}`);
  }

  const m = res.metrics;
  const meanArena =
    Object.values(m.perAgent).reduce((s, a) => s + a.arenaScore, 0) /
    Math.max(1, Object.keys(m.perAgent).length);

  console.log(
    JSON.stringify(
      {
        runId: res.runId,
        bot: botName,
        seed: m.seed,
        scenario: m.scenarioType,
        mode: m.scoringMode,
        survived: m.survived,
        floodTick: m.floodTick,
        coopScore: m.coopScore,
        meanArenaScore: Math.round(meanArena * 100) / 100,
        manifestFillPct: m.manifestFillPct,
        shipsCompleted: `${m.shipsCompleted}/${m.shipsArrived}`,
        finalEcologyRatio: m.finalMeanEcologyRatio,
        collapsedNodes: m.finalCollapsedNodeCount,
        finalSeawall: m.finalMeanSeawallIntegrity,
        spoiledUnits: m.totalSpoiledUnits,
        trades: m.tradeCount,
        invariantsPassed: res.invariants.passed,
        maxCoinError: res.invariants.maxCoinError,
        maxMaterialError: res.invariants.maxMaterialError,
      },
      null,
      2,
    ),
  );

  if (!res.invariants.passed) {
    console.error('INVARIANT VIOLATIONS:', res.invariants.violations.slice(0, 10));
    process.exitCode = 1;
  }
}

async function cmdSweep(flags: CliFlags): Promise<void> {
  const numSeeds = numFlag(flags, 'seeds', 20);
  const startSeed = numFlag(flags, 'start-seed', 1);
  const includeNoop = boolFlag(flags, 'include-noop', false);
  const jsonOut = boolFlag(flags, 'json', false);

  const bots: BaselineBotName[] = includeNoop
    ? ['noop', 'random', 'greedy', 'sustainable_coop', 'cartel_market']
    : ['random', 'greedy', 'sustainable_coop', 'cartel_market'];

  const rows: Array<Record<string, unknown>> = [];
  let totalInvariantFailures = 0;
  let globalMaxCoinErr = 0;
  let globalMaxMatErr = 0;

  for (const botName of bots) {
    const survivedArr: number[] = [];
    const coopArr: number[] = [];
    const arenaArr: number[] = [];
    const ecoArr: number[] = [];
    const collapsedArr: number[] = [];
    const wallArr: number[] = [];
    const fillArr: number[] = [];
    const spoilArr: number[] = [];
    const tradeArr: number[] = [];

    for (let s = startSeed; s < startSeed + numSeeds; s++) {
      const engine = new HarborEngine(buildConfigFromFlags(flags, s));
      const policies: Record<AgentId, AgentPolicy> = {};
      engine.getAgentIds().forEach((id, idx) => {
        policies[id] = createBaselineBot(botName, s * 31 + idx * 17);
      });
      const res = await engine.runEpisode(policies, { collectTrace: false });
      if (!res.invariants.passed) totalInvariantFailures += 1;
      if (res.invariants.maxCoinError > globalMaxCoinErr) {
        globalMaxCoinErr = res.invariants.maxCoinError;
      }
      if (res.invariants.maxMaterialError > globalMaxMatErr) {
        globalMaxMatErr = res.invariants.maxMaterialError;
      }

      const m = res.metrics;
      const meanArena =
        Object.values(m.perAgent).reduce((sum, a) => sum + a.arenaScore, 0) /
        Object.keys(m.perAgent).length;

      survivedArr.push(m.survived ? 100 : 0);
      coopArr.push(m.coopScore);
      arenaArr.push(meanArena);
      ecoArr.push(m.finalMeanEcologyRatio * 100);
      collapsedArr.push(m.finalCollapsedNodeCount);
      wallArr.push(m.finalMeanSeawallIntegrity);
      fillArr.push(m.manifestFillPct);
      spoilArr.push(m.totalSpoiledUnits);
      tradeArr.push(m.tradeCount);
    }

    const surv = meanStd(survivedArr);
    const coop = meanStd(coopArr);
    const arena = meanStd(arenaArr);
    const eco = meanStd(ecoArr);
    const col = meanStd(collapsedArr);
    const wall = meanStd(wallArr);
    const fill = meanStd(fillArr);
    const spoil = meanStd(spoilArr);
    const trd = meanStd(tradeArr);

    rows.push({
      bot: botName,
      seeds: numSeeds,
      survivalPct: Math.round(surv.mean * 10) / 10,
      coopScore: `${coop.mean.toFixed(2)} ± ${coop.std.toFixed(2)}`,
      arenaScore: `${arena.mean.toFixed(1)} ± ${arena.std.toFixed(1)}`,
      manifestFillPct: `${fill.mean.toFixed(1)}%`,
      finalEcoPct: `${eco.mean.toFixed(1)}%`,
      collapsedNodes: col.mean.toFixed(2),
      finalSeawall: wall.mean.toFixed(1),
      spoiled: spoil.mean.toFixed(1),
      trades: trd.mean.toFixed(1),
    });
  }

  if (jsonOut) {
    console.log(
      JSON.stringify(
        {
          totalInvariantFailures,
          globalMaxCoinErr,
          globalMaxMatErr,
          rows,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `\nHARBOR Sweep (${numSeeds} seeds, scenario=${strFlag(flags, 'scenario', 'mixed')}, mode=${strFlag(flags, 'mode', 'coop')})`,
    );
    console.table(rows);
    console.log(
      `Invariant failures: ${totalInvariantFailures} | maxCoinErr: ${globalMaxCoinErr} | maxMaterialErr: ${globalMaxMatErr}`,
    );
  }

  if (totalInvariantFailures > 0) {
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const { cmd, flags } = parseArgs(process.argv);
  if (cmd === 'run') {
    await cmdRun(flags);
  } else if (cmd === 'sweep') {
    await cmdSweep(flags);
  } else {
    console.log(`HARBOR Engine CLI
Commands:
  run   --seed 1 --bot sustainable_coop --scenario mixed --mode coop [--hardcore] [--specialties] [--out runs/harbor-sample.jsonl]
  sweep --seeds 30 --scenario mixed --mode coop [--hardcore] [--specialties] [--include-noop] [--quotas] [--bounty 3] [--insurance] [--json]
`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
