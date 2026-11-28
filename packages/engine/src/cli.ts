#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  GridWorksEngine,
  computeSeatReference,
  createBaselineBot,
  seatNormalize,
  type AgentId,
  type AgentPolicy,
  type BaselineBotName,
  type RunMetrics,
  type ScenarioType,
  type ScoringMode,
} from './index.ts';

function parseArgs(argv: string[]): { command: string; flags: Record<string, string> } {
  const command = argv[0] ?? 'run';
  const flags: Record<string, string> = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = 'true';
      }
    }
  }
  return { command, flags };
}

function buildPolicies(agentIds: AgentId[], botSpec: string, seed: number): Record<AgentId, AgentPolicy> {
  const parts = botSpec.split(',').map((s) => s.trim()) as BaselineBotName[];
  const out: Record<AgentId, AgentPolicy> = {};
  agentIds.forEach((id, idx) => {
    const name = parts[idx % parts.length] ?? 'coop';
    out[id] = createBaselineBot(name, seed + idx * 17);
  });
  return out;
}

function meanAndCi95(values: number[]): { mean: number; ci95: number } {
  if (values.length === 0) return { mean: 0, ci95: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  if (values.length === 1) return { mean, ci95: 0 };
  const variance =
    values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (values.length - 1);
  const se = Math.sqrt(variance / values.length);
  // Student-t 95% critical approximation (1.96 for large N, slightly wider for small N)
  const tCrit = values.length <= 10 ? 2.262 : values.length <= 30 ? 2.045 : 1.96;
  return { mean, ci95: tCrit * se };
}

async function runSingle(flags: Record<string, string>) {
  const seed = Number(flags.seed ?? 42);
  const numRegions = Number(flags.regions ?? 5) as 4 | 5 | 6;
  const maxTicks = Number(flags.ticks ?? 180);
  const windowTicks = Number(flags.window ?? 15);
  const scoringMode = (flags.mode ?? 'coop') as ScoringMode;
  const scenarioType = (flags.scenario ?? 'mixed') as ScenarioType;
  const botSpec = flags.bot ?? 'coop';
  const outPath = flags.out;

  const engine = new GridWorksEngine({
    seed,
    numRegions,
    maxTicks,
    windowTicks,
    scoringMode,
    scenarioType,
    dynamics: {
      publicReputation: flags.publicReputation === 'true',
      congestionPricing: flags.congestionPricing === 'true',
      batteryDegradation: flags.batteryDegradation === 'true',
      contractDefaultPenaltyMultiplier: Number(flags.defaultPenalty ?? 0),
      carbonTaxPerMwt: Number(flags.carbonTax ?? 0),
      mutualAidBountyCredits: Number(flags.mutualAidBounty ?? 0),
      imbalancePricing: flags.imbalancePricing === 'true',
      imbalanceSurchargePerMwt: Number(flags.imbalanceSurcharge ?? 25),
      standingOrders: flags.standingOrders === 'true',
      shockIntensity: Number(flags.shockIntensity ?? 1.0),
      lineCapacityScale: Number(flags.lineCapacityScale ?? 1.0),
    },
  });

  const policies = buildPolicies(engine.getAgentIds(), botSpec, seed);
  const result = await engine.runEpisode(policies, {
    createdAt: new Date().toISOString(),
  });

  if (outPath) {
    const abs = resolve(outPath);
    mkdirSync(dirname(abs), { recursive: true });
    const jsonl = result.records.map((r) => JSON.stringify(r)).join('\n') + '\n';
    writeFileSync(abs, jsonl, 'utf8');
  }

  const m = result.metrics;
  console.log(
    JSON.stringify(
      {
        runId: result.runId,
        bot: botSpec,
        seed,
        mode: scoringMode,
        scenario: scenarioType,
        survived: m.survived,
        blackoutTick: m.blackoutTick,
        coopScore: m.coopScore,
        demandServedPct: m.demandServedPct,
        criticalDemandServedPct: m.criticalDemandServedPct,
        minFrequencyHz: m.minFrequencyHz,
        tradeCount: m.tradeCount,
        totalTradedMwt: m.totalTradedMwt,
        meanTradePrice: m.meanTradePrice,
        shockPriceElasticity: m.shockPriceElasticity,
        mutualAidDispatches: m.mutualAidDispatches,
        mutualAidCrewTicks: m.mutualAidCrewTicks,
        faultCount: m.faultCount,
        repairedFaultCount: m.repairedFaultCount,
        cascadeTripCount: m.cascadeTripCount,
        standingOrderTriggers: m.standingOrderTriggers,
        meanFaultToRepairLatencyTicks: m.meanFaultToRepairLatencyTicks,
        invariantsPassed: result.invariants.passed,
        maxCreditError: result.invariants.maxCreditError,
        maxPowerFlowErrorMw: result.invariants.maxPowerFlowErrorMw,
        tracePath: outPath ? resolve(outPath) : null,
      },
      null,
      2,
    ),
  );

  if (!result.invariants.passed) {
    console.error('INVARIANT VIOLATIONS:', result.invariants.violations.slice(0, 5));
    process.exitCode = 1;
  }
}

async function runSweep(flags: Record<string, string>) {
  const seedsCount = Number(flags.seeds ?? 20);
  const startSeed = Number(flags.startSeed ?? 1);
  const numRegions = Number(flags.regions ?? 5) as 4 | 5 | 6;
  const maxTicks = Number(flags.ticks ?? 180);
  const windowTicks = Number(flags.window ?? 15);
  const scoringMode = (flags.mode ?? 'coop') as ScoringMode;
  const scenarioType = (flags.scenario ?? 'mixed') as ScenarioType;
  const bots = (flags.bots ?? 'random,greedy,coop,strategic').split(',').map((s) => s.trim());

  const summary: Record<string, unknown> = {};
  let anyInvariantFailure = false;
  const seatNormalizeOn = flags.seatNormalize === 'true';
  const referenceCache = new Map<number, Awaited<ReturnType<typeof computeSeatReference>>>();

  for (const bot of bots) {
    const metricsList: RunMetrics[] = [];
    const seatDeltas: number[] = [];
    let invFailures = 0;
    let maxCreditErr = 0;
    let maxPfErr = 0;

    for (let i = 0; i < seedsCount; i++) {
      const seed = startSeed + i;
      const engine = new GridWorksEngine({
        seed,
        numRegions,
        maxTicks,
        windowTicks,
        scoringMode,
        scenarioType,
        dynamics: {
          shockIntensity: Number(flags.shockIntensity ?? 1.0),
          lineCapacityScale: Number(flags.lineCapacityScale ?? 1.0),
          congestionPricing: flags.congestionPricing === 'true',
          publicReputation: flags.publicReputation === 'true',
          carbonTaxPerMwt: Number(flags.carbonTax ?? 0),
          mutualAidBountyCredits: Number(flags.mutualAidBounty ?? 0),
          imbalancePricing: flags.imbalancePricing === 'true',
          imbalanceSurchargePerMwt: Number(flags.imbalanceSurcharge ?? 25),
          standingOrders: flags.standingOrders === 'true',
        },
      });
      const policies = buildPolicies(engine.getAgentIds(), bot, seed);
      const res = await engine.runEpisode(policies);
      metricsList.push(res.metrics);
      if (seatNormalizeOn) {
        let ref = referenceCache.get(seed);
        if (!ref) {
          ref = await computeSeatReference(engine.config, 'coop');
          referenceCache.set(seed, ref);
        }
        seatDeltas.push(seatNormalize(res.metrics, ref).meanSeatNormalizedScore);
      }
      if (!res.invariants.passed) {
        invFailures += 1;
        anyInvariantFailure = true;
      }
      maxCreditErr = Math.max(maxCreditErr, res.invariants.maxCreditError);
      maxPfErr = Math.max(maxPfErr, res.invariants.maxPowerFlowErrorMw);
    }

    const survivalRate =
      (metricsList.filter((m) => m.survived).length / Math.max(1, metricsList.length)) * 100;
    const coop = meanAndCi95(metricsList.map((m) => m.coopScore));
    const served = meanAndCi95(metricsList.map((m) => m.demandServedPct));
    const critServed = meanAndCi95(metricsList.map((m) => m.criticalDemandServedPct));
    const totalProfit = meanAndCi95(
      metricsList.map((m) =>
        Object.values(m.perAgent).reduce((acc, a) => acc + a.arenaScore, 0) /
        Math.max(1, Object.keys(m.perAgent).length),
      ),
    );
    const trades = meanAndCi95(metricsList.map((m) => m.tradeCount));
    const aidTicks = meanAndCi95(metricsList.map((m) => m.mutualAidCrewTicks));
    const relayTriggers = meanAndCi95(metricsList.map((m) => m.standingOrderTriggers));
    const cascades = meanAndCi95(metricsList.map((m) => m.cascadeTripCount));
    const latencies = metricsList
      .map((m) => m.meanFaultToRepairLatencyTicks)
      .filter((v): v is number => v !== null);
    const latency = meanAndCi95(latencies);
    const elasticities = metricsList
      .map((m) => m.shockPriceElasticity)
      .filter((v): v is number => v !== null);
    const elasticity = meanAndCi95(elasticities);

    summary[bot] = {
      seeds: seedsCount,
      survivalRatePct: Number(survivalRate.toFixed(1)),
      coopScore: `${coop.mean.toFixed(2)} ± ${coop.ci95.toFixed(2)}`,
      meanArenaScore: `${totalProfit.mean.toFixed(0)} ± ${totalProfit.ci95.toFixed(0)}`,
      demandServedPct: `${served.mean.toFixed(2)} ± ${served.ci95.toFixed(2)}`,
      criticalServedPct: `${critServed.mean.toFixed(2)} ± ${critServed.ci95.toFixed(2)}`,
      tradesPerRun: `${trades.mean.toFixed(1)} ± ${trades.ci95.toFixed(1)}`,
      mutualAidTicks: `${aidTicks.mean.toFixed(1)} ± ${aidTicks.ci95.toFixed(1)}`,
      cascadeTrips: `${cascades.mean.toFixed(2)} ± ${cascades.ci95.toFixed(2)}`,
      standingOrderTriggers: `${relayTriggers.mean.toFixed(1)} ± ${relayTriggers.ci95.toFixed(1)}`,
      repairLatencyTicks:
        latencies.length > 0 ? `${latency.mean.toFixed(1)} ± ${latency.ci95.toFixed(1)}` : 'n/a',
      shockPriceElasticity:
        elasticities.length > 0
          ? `${elasticity.mean.toFixed(3)} ± ${elasticity.ci95.toFixed(3)}`
          : 'n/a',
      seatNormalizedArenaScore: seatNormalizeOn
        ? (() => {
            const ci = meanAndCi95(seatDeltas);
            return `${ci.mean.toFixed(0)} ± ${ci.ci95.toFixed(0)} (vs coop-bot reference per seat)`;
          })()
        : 'off (pass --seatNormalize true)',
      invariantFailures: invFailures,
      maxCreditError: Number(maxCreditErr.toExponential(2)),
      maxPowerFlowErrorMw: Number(maxPfErr.toExponential(2)),
    };
  }

  console.log(JSON.stringify({ scenarioType, scoringMode, numRegions, summary }, null, 2));
  if (anyInvariantFailure) {
    process.exitCode = 1;
  }
}

const { command, flags } = parseArgs(process.argv.slice(2));
if (command === 'sweep') {
  await runSweep(flags);
} else {
  await runSingle(flags);
}
