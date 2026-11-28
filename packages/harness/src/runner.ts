import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  GridWorksEngine,
  computeSeatReference,
  seatNormalize,
  createBaselineBot,
  type AgentId,
  type AgentPolicy,
  type BaselineBotName,
  type DynamicsConfig,
  type EpisodeResult,
  type ScenarioConfigInput,
  type ScenarioType,
  type ScoringMode,
  type TraceRecord,
} from "../../engine/src/index.ts";
import {
  DEFAULT_LUNA_MODEL,
  type CodexProcessRunner,
  type CodexUsage,
  type ReasoningEffort,
} from "./codex-client.ts";
import { CodexLunaAgent, type CodexAgentTelemetry } from "./luna-agent.ts";
import { summarizeMetricMap, type MetricSummary } from "./stats.ts";

export type PolicySpecName = BaselineBotName | "luna" | "coordinated";

export interface EpisodeRunOptions {
  seed: number;
  numRegions?: 4 | 5 | 6;
  maxTicks?: number;
  windowTicks?: number;
  scoringMode?: ScoringMode;
  scenarioType?: ScenarioType;
  dynamics?: Partial<DynamicsConfig>;
  policy?: PolicySpecName;
  /** Optional per-regionId or per-agentId policy override (e.g. { west: "luna", north: "strategic" }) */
  roster?: Record<string, PolicySpecName>;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  timeoutMs?: number;
  maxRetries?: number;
  runId?: string;
  traceOutPath?: string;
  reportOutPath?: string;
  /** Optional custom process runner for deterministic offline testing of CodexLunaAgent */
  customCodexRunner?: CodexProcessRunner;
  /** Compute seat-normalized arena scores vs a same-seed all-coop-bot reference (default: true in arena mode) */
  seatNormalize?: boolean;
}

export interface HarnessTelemetrySummary {
  totalCodexTurns: number;
  totalSucceededTurns: number;
  totalFallbackTurns: number;
  totalAttempts: number;
  meanLatencyMs: number;
  maxLatencyMs: number;
  usage: CodexUsage;
  perAgent: Record<AgentId, CodexAgentTelemetry>;
}

export interface SeatNormalizedSummary {
  referenceBot: string;
  meanSeatNormalizedScore: number;
  /** mean seatNormalizedScore over seats held by Luna / by scripted bots (null if none) */
  lunaMean: number | null;
  botMean: number | null;
  perAgent: Record<AgentId, { regionId: string; policyName: string; arenaScore: number; referenceArenaScore: number; seatNormalizedScore: number }>;
}

export interface HarnessEpisodeOutput {
  runId: string;
  seed: number;
  policy: string;
  model?: string;
  wallClockMs: number;
  episode: EpisodeResult;
  harnessTelemetry: HarnessTelemetrySummary;
  seatNormalized?: SeatNormalizedSummary;
}

export function normalizePolicyName(name: string): BaselineBotName | "luna" {
  const lower = name.trim().toLowerCase();
  if (lower === "coordinated") return "coop";
  if (lower === "luna" || lower === "codex" || lower === "gpt-6-luna") return "luna";
  if (
    lower === "random" ||
    lower === "greedy" ||
    lower === "coop" ||
    lower === "strategic" ||
    lower === "standing"
  ) {
    return lower;
  }
  throw new Error(
    `Unknown policy '${name}'. Expected one of: luna, coop, greedy, strategic, standing, random.`
  );
}

export async function runGridWorksEpisode(
  options: EpisodeRunOptions
): Promise<HarnessEpisodeOutput> {
  const wallStart = Date.now();
  const configInput: ScenarioConfigInput = {
    seed: options.seed,
    numRegions: options.numRegions ?? 5,
    maxTicks: options.maxTicks ?? 180,
    windowTicks: options.windowTicks ?? 15,
    scoringMode: options.scoringMode ?? "coop",
    scenarioType: options.scenarioType ?? "mixed",
    dynamics: options.dynamics,
  };

  const engine = new GridWorksEngine(configInput);
  const defaultPolicy = normalizePolicyName(options.policy ?? "luna");
  const model = options.model ?? DEFAULT_LUNA_MODEL;

  const policies: Record<AgentId, AgentPolicy> = {};
  const lunaAgents: Record<AgentId, CodexLunaAgent> = {};

  const regions = engine.getPublicTopologySummary().regions;
  regions.forEach((region, idx) => {
    const rawOverride = options.roster?.[region.agentId] ?? options.roster?.[region.id];
    const resolved = rawOverride ? normalizePolicyName(rawOverride) : defaultPolicy;

    if (resolved === "luna") {
      const agent = new CodexLunaAgent({
        name: `luna-${model}`,
        model,
        reasoningEffort: options.reasoningEffort ?? "low",
        timeoutMs: options.timeoutMs ?? 90_000,
        maxRetries: options.maxRetries ?? 2,
        customRunner: options.customCodexRunner,
      });
      policies[region.agentId] = agent;
      lunaAgents[region.agentId] = agent;
    } else {
      policies[region.agentId] = createBaselineBot(resolved, options.seed + idx * 17);
    }
  });

  const runId =
    options.runId ??
    `gw-s${configInput.seed}-${defaultPolicy}-${configInput.scoringMode}-${configInput.scenarioType}`;

  const episode = await engine.runEpisode(policies, {
    runId,
    createdAt: new Date().toISOString(),
  });

  const wallClockMs = Date.now() - wallStart;

  // Aggregate Codex telemetry across all Luna agents in the episode
  const perAgent: Record<AgentId, CodexAgentTelemetry> = {};
  let totalCodexTurns = 0;
  let totalSucceededTurns = 0;
  let totalFallbackTurns = 0;
  let totalAttempts = 0;
  let totalLatencyMs = 0;
  let maxLatencyMs = 0;
  const usage: CodexUsage = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };

  for (const [agentId, agent] of Object.entries(lunaAgents)) {
    const t = agent.getTelemetry();
    perAgent[agentId] = t;
    totalCodexTurns += t.turns;
    totalSucceededTurns += t.succeededTurns;
    totalFallbackTurns += t.fallbackTurns;
    totalAttempts += t.totalAttempts;
    totalLatencyMs += t.totalLatencyMs;
    if (t.maxLatencyMs > maxLatencyMs) maxLatencyMs = t.maxLatencyMs;
    usage.inputTokens += t.usage.inputTokens;
    usage.cachedInputTokens += t.usage.cachedInputTokens;
    usage.outputTokens += t.usage.outputTokens;
    usage.reasoningOutputTokens += t.usage.reasoningOutputTokens;
  }

  const harnessTelemetry: HarnessTelemetrySummary = {
    totalCodexTurns,
    totalSucceededTurns,
    totalFallbackTurns,
    totalAttempts,
    meanLatencyMs: totalCodexTurns > 0 ? Math.round(totalLatencyMs / totalCodexTurns) : 0,
    maxLatencyMs,
    usage,
    perAgent,
  };

  let seatNormalized: SeatNormalizedSummary | undefined;
  if ((options.seatNormalize ?? configInput.scoringMode === "arena") === true) {
    const ref = await computeSeatReference(configInput, "coop");
    const sn = seatNormalize(episode.metrics, ref);
    const lunaVals: number[] = [];
    const botVals: number[] = [];
    for (const [agentId, a] of Object.entries(sn.perAgent)) {
      (lunaAgents[agentId] ? lunaVals : botVals).push(a.seatNormalizedScore);
    }
    const mean = (xs: number[]) => (xs.length ? xs.reduce((p, c) => p + c, 0) / xs.length : null);
    seatNormalized = {
      referenceBot: sn.referenceBot,
      meanSeatNormalizedScore: sn.meanSeatNormalizedScore,
      lunaMean: mean(lunaVals),
      botMean: mean(botVals),
      perAgent: Object.fromEntries(
        Object.entries(sn.perAgent).map(([id, a]) => [
          id,
          { regionId: a.regionId, policyName: a.policyName, arenaScore: a.arenaScore, referenceArenaScore: a.referenceArenaScore, seatNormalizedScore: a.seatNormalizedScore },
        ]),
      ),
    };
  }

  if (options.traceOutPath) {
    await mkdir(dirname(options.traceOutPath), { recursive: true });
    const jsonl = episode.records.map((r: TraceRecord) => JSON.stringify(r)).join("\n") + "\n";
    await writeFile(options.traceOutPath, jsonl, "utf-8");
  }

  if (options.reportOutPath) {
    await mkdir(dirname(options.reportOutPath), { recursive: true });
    const report = {
      runId,
      seed: configInput.seed,
      policy: defaultPolicy,
      model: Object.keys(lunaAgents).length > 0 ? model : undefined,
      wallClockMs,
      metrics: episode.metrics,
      invariants: episode.invariants,
      harnessTelemetry,
      seatNormalized,
      extraMetrics: seatNormalized
        ? {
            seatNormMean: seatNormalized.meanSeatNormalizedScore,
            ...(seatNormalized.lunaMean !== null ? { seatNormLuna: seatNormalized.lunaMean } : {}),
            ...(seatNormalized.botMean !== null ? { seatNormBot: seatNormalized.botMean } : {}),
          }
        : {},
    };
    await writeFile(options.reportOutPath, JSON.stringify(report, null, 2), "utf-8");
  }

  return {
    runId,
    seed: configInput.seed,
    policy: defaultPolicy,
    model: Object.keys(lunaAgents).length > 0 ? model : undefined,
    wallClockMs,
    episode,
    harnessTelemetry,
    seatNormalized,
  };
}

export interface BatchRunOptions extends Omit<EpisodeRunOptions, "seed" | "runId" | "traceOutPath" | "reportOutPath"> {
  seeds: number[];
  traceDir?: string;
}

export interface BatchRunSummary {
  seeds: number[];
  policy: string;
  allInvariantsPassed: boolean;
  aggregate: Record<string, MetricSummary>;
  runs: Array<{
    runId: string;
    seed: number;
    wallClockMs: number;
    metrics: EpisodeResult["metrics"];
    invariants: EpisodeResult["invariants"];
    harnessTelemetry: HarnessTelemetrySummary;
  }>;
}

function extractNumericMetrics(m: EpisodeResult["metrics"]): Record<string, number> {
  const out: Record<string, number> = {
    coopScore: m.coopScore,
    survived: m.survived ? 1 : 0,
    minFrequencyHz: m.minFrequencyHz,
    meanFrequencyHz: m.meanFrequencyHz,
    demandServedPct: m.demandServedPct,
    criticalDemandServedPct: m.criticalDemandServedPct,
    totalShedMwt: m.totalShedMwt,
    totalUnservedMwt: m.totalUnservedMwt,
    faultCount: m.faultCount,
    repairedFaultCount: m.repairedFaultCount,
    cascadeTripCount: m.cascadeTripCount,
    tradeCount: m.tradeCount,
    totalTradedMwt: m.totalTradedMwt,
    mutualAidDispatches: m.mutualAidDispatches,
    mutualAidCrewTicks: m.mutualAidCrewTicks,
    reciprocityIndex: m.reciprocityIndex,
    freeRiderIndex: m.freeRiderIndex,
    specializationIndex: m.specializationIndex,
    publicMessageCount: m.publicMessageCount,
    dmMessageCount: m.dmMessageCount,
    giniProfit: m.giniProfit,
    invalidActions: m.invalidActions,
  };
  if (m.meanFaultToRepairLatencyTicks !== null) {
    out.meanFaultToRepairLatencyTicks = m.meanFaultToRepairLatencyTicks;
  }
  if (m.meanTradePrice !== null) {
    out.meanTradePrice = m.meanTradePrice;
  }
  if (m.shockPriceElasticity !== null) {
    out.shockPriceElasticity = m.shockPriceElasticity;
  }
  const agentList = Object.values(m.perAgent);
  if (agentList.length > 0) {
    out.meanArenaScore =
      agentList.reduce((acc, a) => acc + a.arenaScore, 0) / agentList.length;
  }
  return out;
}

export async function runBatchEpisodes(options: BatchRunOptions): Promise<BatchRunSummary> {
  const runs: BatchRunSummary["runs"] = [];
  const metricRecords: Record<string, number>[] = [];

  for (const seed of options.seeds) {
    const traceOutPath = options.traceDir
      ? `${options.traceDir}/seed_${seed}_${options.policy ?? "luna"}_${options.scoringMode ?? "coop"}.jsonl`
      : undefined;
    const out = await runGridWorksEpisode({
      ...options,
      seed,
      traceOutPath,
    });
    runs.push({
      runId: out.runId,
      seed,
      wallClockMs: out.wallClockMs,
      metrics: out.episode.metrics,
      invariants: out.episode.invariants,
      harnessTelemetry: out.harnessTelemetry,
    });
    metricRecords.push(extractNumericMetrics(out.episode.metrics));
  }

  return {
    seeds: options.seeds,
    policy: normalizePolicyName(options.policy ?? "luna"),
    allInvariantsPassed: runs.every((r) => r.invariants.passed),
    aggregate: summarizeMetricMap(metricRecords),
    runs,
  };
}
