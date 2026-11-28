#!/usr/bin/env node
/**
 * OUTPOST CLI Runner — Single episode trace emitter & multi-seed baseline sweep.
 * Usage:
 *   node packages/outpost-engine/src/cli.ts run --seed 1 --bot coop_crew --scenario mixed --mode coop --out runs/outpost-sample-coop-seed1.jsonl
 *   node packages/outpost-engine/src/cli.ts sweep --seeds 30 --scenario mixed --mode coop
 */

import fs from 'node:fs';
import path from 'node:path';
import { BASELINE_BOT_NAMES, createBaselineBot, type BaselineBotName } from './bots.ts';
import type { ScenarioConfigInput } from './config.ts';
import { OutpostEngine } from './engine.ts';
import { rotateRoster } from './scoring.ts';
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

  return {
    seed,
    numAgents,
    maxTicks: numFlag(flags, 'ticks', 180),
    windowTicks: numFlag(flags, 'window', 15),
    scenarioType,
    scoringMode,
    dynamics: {
      publicTrustLedger: boolFlag(flags, 'trust-ledger', false),
      repairBountyPerPatch: numFlag(flags, 'repair-bounty', 0),
      reactorFuelBounty: numFlag(flags, 'reactor-bounty', 0),
      dustStormIntensity: numFlag(flags, 'dust', scenarioType === 'dust_blackout' ? 1.25 : 1.0),
      breachFrequencyScale: numFlag(flags, 'breaches', scenarioType === 'meteor_shower' ? 1.35 : 1.0),
      asymmetricSpecialties: boolFlag(flags, 'specialties', true),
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
  const botName = strFlag(flags, 'bot', 'coop_crew') as BaselineBotName;
  const rosterFlag = typeof flags.roster === 'string' ? flags.roster : null;
  const outPath = typeof flags.out === 'string' ? flags.out : null;

  const engine = new OutpostEngine(buildConfigFromFlags(flags, seed));
  const ids = engine.getAgentIds();
  const policies: Record<AgentId, AgentPolicy> = {};

  if (rosterFlag) {
    const names = rosterFlag.split(',').map((s) => s.trim()) as BaselineBotName[];
    const assigned = rotateRoster(names, ids.length, numFlag(flags, 'rotation', 0));
    ids.forEach((id, idx) => {
      policies[id] = createBaselineBot(assigned[idx]!, seed * 31 + idx * 17);
    });
  } else {
    ids.forEach((id, idx) => {
      policies[id] = createBaselineBot(botName, seed * 31 + idx * 17);
    });
  }

  const res = await engine.runEpisode(policies, { collectTrace: Boolean(outPath) });

  if (outPath) {
    const abs = path.resolve(outPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const lines = res.trace.map((rec) => JSON.stringify(rec)).join('\n') + '\n';
    fs.writeFileSync(abs, lines, 'utf8');
    console.log(`Wrote OUTPOST trace (${res.trace.length} records) -> ${abs}`);
  }

  const m = res.metrics;
  const meanArena =
    Object.values(m.perAgent).reduce((s, a) => s + a.arenaScore, 0) /
    Math.max(1, Object.keys(m.perAgent).length);

  console.log(
    JSON.stringify(
      {
        seed: m.seed,
        bot: rosterFlag ?? botName,
        scenario: m.scenarioType,
        mode: m.scoringMode,
        survived: m.survived,
        collapseTick: m.collapseTick,
        collapseReason: m.collapseReason,
        coopScore: m.coopScore,
        meanArenaScore: Math.round(meanArena * 100) / 100,
        shuttlesCompleted: `${m.shuttlesCompleted}/${m.shuttlesArrived}`,
        manifestFillPct: m.manifestFillPct,
        minCorePressureKpa: m.minCorePressureKpa,
        minCoreO2Pct: m.minCoreO2Pct,
        breachesSealed: `${m.totalBreachesSealed}/${m.totalBreachesOccurred}`,
        reactorFuelAdded: m.totalReactorFuelAdded,
        brownoutTicks: m.brownoutTicks,
        trades: m.tradeCount,
        promises: `${m.promisesFulfilled}/${m.promisesMade} (betrayals=${m.betrayalCount})`,
        invariantsPassed: res.invariants.passed,
        maxCreditError: res.invariants.maxCreditError,
        maxItemError: res.invariants.maxItemError,
      },
      null,
      2,
    ),
  );
}

async function cmdSweep(flags: CliFlags): Promise<void> {
  const numSeeds = numFlag(flags, 'seeds', 30);
  const startSeed = numFlag(flags, 'start-seed', 1);
  const botsFlag = typeof flags.bots === 'string' ? flags.bots : null;
  const bots = botsFlag
    ? (botsFlag.split(',').map((s) => s.trim()) as BaselineBotName[])
    : [...BASELINE_BOT_NAMES];

  const rows: Array<Record<string, unknown>> = [];

  for (const botName of bots) {
    let survivedCount = 0;
    let invFailures = 0;
    const coopScores: number[] = [];
    const arenaScores: number[] = [];
    const fillPcts: number[] = [];
    const collapseTicks: number[] = [];
    const trades: number[] = [];
    const betrayals: number[] = [];
    const fulfilled: number[] = [];
    const promisesMade: number[] = [];

    for (let i = 0; i < numSeeds; i++) {
      const seed = startSeed + i;
      const engine = new OutpostEngine(buildConfigFromFlags(flags, seed));
      const policies: Record<AgentId, AgentPolicy> = {};
      engine.getAgentIds().forEach((id, idx) => {
        policies[id] = createBaselineBot(botName, seed * 31 + idx * 17);
      });
      const res = await engine.runEpisode(policies, { collectTrace: false });
      const m = res.metrics;
      if (m.survived) survivedCount += 1;
      if (m.collapseTick !== null) collapseTicks.push(m.collapseTick);
      if (!res.invariants.passed) invFailures += 1;
      coopScores.push(m.coopScore);
      const meanArena =
        Object.values(m.perAgent).reduce((s, a) => s + a.arenaScore, 0) /
        Math.max(1, Object.keys(m.perAgent).length);
      arenaScores.push(meanArena);
      fillPcts.push(m.manifestFillPct);
      trades.push(m.tradeCount);
      betrayals.push(m.betrayalCount);
      fulfilled.push(m.promisesFulfilled);
      promisesMade.push(m.promisesMade);
    }

    const coop = meanStd(coopScores);
    const arena = meanStd(arenaScores);
    const fill = meanStd(fillPcts);
    const tr = meanStd(trades);
    const bt = meanStd(betrayals);
    const fl = meanStd(fulfilled);
    const pm = meanStd(promisesMade);
    const ct = meanStd(collapseTicks);

    rows.push({
      bot: botName,
      seeds: numSeeds,
      survRate: `${survivedCount}/${numSeeds} (${Math.round((survivedCount / numSeeds) * 100)}%)`,
      coopScore: `${coop.mean.toFixed(1)} ± ${coop.std.toFixed(1)}`,
      meanArena: `${arena.mean.toFixed(1)} ± ${arena.std.toFixed(1)}`,
      manifestFillPct: `${fill.mean.toFixed(1)}%`,
      avgCollapseTick: collapseTicks.length > 0 ? ct.mean.toFixed(1) : '—',
      tradesPerEp: tr.mean.toFixed(1),
      promisesPerEp: `${fl.mean.toFixed(1)}/${pm.mean.toFixed(1)} (betray=${bt.mean.toFixed(1)})`,
      invFailures,
    });
  }

  console.table(rows);
}

async function main(): Promise<void> {
  const { cmd, flags } = parseArgs(process.argv);
  if (cmd === 'run') {
    await cmdRun(flags);
  } else if (cmd === 'sweep') {
    await cmdSweep(flags);
  } else {
    console.log(
      'OUTPOST CLI\n' +
        '  run   --seed 1 --bot coop_crew --scenario mixed --mode coop [--out runs/outpost.jsonl] [--trust-ledger]\n' +
        '  sweep --seeds 30 --scenario mixed --mode coop [--bots noop,random,solo_greedy,coop_crew,opportunist_market] [--trust-ledger]',
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
