import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  HarborEngine,
  computeSeatReference,
  createBaselineBot,
  seatNormalize,
  type AgentId,
  type AgentPolicy,
  type BaselineBotName,
  type DynamicsConfig,
  type EpisodeResult,
  type ScenarioConfigInput,
  type ScenarioType,
  type ScoringMode,
} from "../../harbor-engine/src/index.ts";
import {
  DEFAULT_LUNA_MODEL,
  type CodexProcessRunner,
  type CodexUsage,
  type ReasoningEffort,
} from "../../harness/src/codex-client.ts";
import { summarizeMetricMap, type MetricSummary } from "../../harness/src/stats.ts";
import { HarborLunaAgent, type HarborAgentTelemetry } from "./luna-agent.ts";

export type PolicySpecName = BaselineBotName | "luna" | "coop" | "coordinated";

export function normalizePolicyName(name: string): BaselineBotName | "luna" {
  const lower = name.trim().toLowerCase();
  if (lower === "luna" || lower === "codex" || lower === "gpt-6-luna") return "luna";
  if (lower === "coop" || lower === "coordinated") return "sustainable_coop";
  if (["noop", "random", "greedy", "sustainable_coop", "cartel_market"].includes(lower)) return lower as BaselineBotName;
  throw new Error(`Unknown policy '${name}'. Expected: luna, noop, random, greedy, sustainable_coop, cartel_market.`);
}

export interface EpisodeRunOptions {
  seed: number;
  numAgents?: 4 | 5;
  maxTicks?: number;
  windowTicks?: number;
  scoringMode?: ScoringMode;
  scenarioType?: ScenarioType;
  dynamics?: Partial<DynamicsConfig>;
  policy?: PolicySpecName;
  /** Per-agentId / per-home-district / per-captain-name policy override, e.g. { pinewood: "luna" } */
  roster?: Record<string, PolicySpecName>;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  timeoutMs?: number;
  maxRetries?: number;
  runId?: string;
  traceOutPath?: string;
  reportOutPath?: string;
  customCodexRunner?: CodexProcessRunner;
  /** Seat-normalized arena scoring vs an all-sustainable_coop reference (default: true in arena mode) */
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
  perAgent: Record<AgentId, HarborAgentTelemetry>;
}

export interface SeatNormalizedSummary {
  referenceBot: string;
  meanSeatNormalizedScore: number;
  lunaMean: number | null;
  botMean: number | null;
  perAgent: Record<
    AgentId,
    { homeDistrictId: string; policyName: string; arenaScore: number; referenceArenaScore: number; seatNormalizedScore: number }
  >;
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
  extraMetrics: Record<string, number>;
}

export async function runHarborEpisode(options: EpisodeRunOptions): Promise<HarnessEpisodeOutput> {
  const wallStart = Date.now();
  const configInput: ScenarioConfigInput = {
    seed: options.seed,
    numAgents: options.numAgents ?? 5,
    maxTicks: options.maxTicks ?? 180,
    windowTicks: options.windowTicks ?? 15,
    scoringMode: options.scoringMode ?? "coop",
    scenarioType: options.scenarioType ?? "mixed",
    dynamics: options.dynamics,
  };

  const engine = new HarborEngine(configInput);
  const defaultPolicy = normalizePolicyName(options.policy ?? "luna");
  const model = options.model ?? DEFAULT_LUNA_MODEL;

  const policies: Record<AgentId, AgentPolicy> = {};
  const lunaAgents: Record<AgentId, HarborLunaAgent> = {};

  engine.getAgentIds().forEach((agentId, idx) => {
    const self = engine.getObservation(agentId).self;
    const override = options.roster?.[agentId] ?? options.roster?.[self.homeDistrictId] ?? options.roster?.[self.name];
    const resolved = override ? normalizePolicyName(override) : defaultPolicy;
    if (resolved === "luna") {
      const agent = new HarborLunaAgent({
        name: `luna-${model}`,
        model,
        reasoningEffort: options.reasoningEffort ?? "low",
        timeoutMs: options.timeoutMs ?? 90_000,
        maxRetries: options.maxRetries ?? 2,
        customRunner: options.customCodexRunner,
      });
      policies[agentId] = agent;
      lunaAgents[agentId] = agent;
    } else {
      policies[agentId] = createBaselineBot(resolved, options.seed + idx * 17);
    }
  });

  const runId =
    options.runId ?? `harbor-s${configInput.seed}-${defaultPolicy}-${configInput.scoringMode}-${configInput.scenarioType}`;
  const episode = await engine.runEpisode(policies, { runId, createdAt: new Date().toISOString() });
  const wallClockMs = Date.now() - wallStart;

  const perAgent: Record<AgentId, HarborAgentTelemetry> = {};
  const usage: CodexUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 };
  let turns = 0, ok = 0, fb = 0, attempts = 0, latency = 0, maxLatency = 0;
  for (const [id, agent] of Object.entries(lunaAgents)) {
    const t = agent.getTelemetry();
    perAgent[id] = t;
    turns += t.turns; ok += t.succeededTurns; fb += t.fallbackTurns; attempts += t.totalAttempts;
    latency += t.totalLatencyMs; maxLatency = Math.max(maxLatency, t.maxLatencyMs);
    usage.inputTokens += t.usage.inputTokens;
    usage.cachedInputTokens += t.usage.cachedInputTokens;
    usage.outputTokens += t.usage.outputTokens;
    usage.reasoningOutputTokens += t.usage.reasoningOutputTokens;
  }
  const harnessTelemetry: HarnessTelemetrySummary = {
    totalCodexTurns: turns,
    totalSucceededTurns: ok,
    totalFallbackTurns: fb,
    totalAttempts: attempts,
    meanLatencyMs: turns > 0 ? Math.round(latency / turns) : 0,
    maxLatencyMs: maxLatency,
    usage,
    perAgent,
  };

  let seatNormalized: SeatNormalizedSummary | undefined;
  const extraMetrics: Record<string, number> = {};
  if ((options.seatNormalize ?? configInput.scoringMode === "arena") === true) {
    const ref = await computeSeatReference(configInput, "sustainable_coop");
    const sn = seatNormalize(episode.metrics, ref);
    const lunaVals: number[] = [];
    const botVals: number[] = [];
    for (const [id, a] of Object.entries(sn.perAgent)) (lunaAgents[id] ? lunaVals : botVals).push(a.seatNormalizedScore);
    const mean = (xs: number[]) => (xs.length ? xs.reduce((p, c) => p + c, 0) / xs.length : null);
    seatNormalized = {
      referenceBot: sn.referenceBot,
      meanSeatNormalizedScore: sn.meanSeatNormalizedScore,
      lunaMean: mean(lunaVals),
      botMean: mean(botVals),
      perAgent: Object.fromEntries(
        Object.entries(sn.perAgent).map(([id, a]) => [
          id,
          { homeDistrictId: a.homeDistrictId, policyName: a.policyName, arenaScore: a.arenaScore, referenceArenaScore: a.referenceArenaScore, seatNormalizedScore: a.seatNormalizedScore },
        ]),
      ),
    };
    extraMetrics.seatNormMean = seatNormalized.meanSeatNormalizedScore;
    if (seatNormalized.lunaMean !== null) extraMetrics.seatNormLuna = seatNormalized.lunaMean;
    if (seatNormalized.botMean !== null) extraMetrics.seatNormBot = seatNormalized.botMean;
  }

  if (options.traceOutPath) {
    await mkdir(dirname(options.traceOutPath), { recursive: true });
    await writeFile(options.traceOutPath, episode.records.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf-8");
  }
  const hasLuna = Object.keys(lunaAgents).length > 0;
  if (options.reportOutPath) {
    await mkdir(dirname(options.reportOutPath), { recursive: true });
    await writeFile(
      options.reportOutPath,
      JSON.stringify(
        {
          runId,
          seed: configInput.seed,
          policy: defaultPolicy,
          model: hasLuna ? model : undefined,
          wallClockMs,
          metrics: episode.metrics,
          invariants: episode.invariants,
          harnessTelemetry,
          seatNormalized,
          extraMetrics,
        },
        null,
        2,
      ),
      "utf-8",
    );
  }

  return { runId, seed: configInput.seed, policy: defaultPolicy, model: hasLuna ? model : undefined, wallClockMs, episode, harnessTelemetry, seatNormalized, extraMetrics };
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
  runs: Array<{ runId: string; seed: number; wallClockMs: number; metrics: EpisodeResult["metrics"]; invariants: EpisodeResult["invariants"]; harnessTelemetry: HarnessTelemetrySummary }>;
}

/** Flatten every scalar numeric/bool field of RunMetrics (plus extras) for CI aggregation. */
export function scalarMetrics(m: EpisodeResult["metrics"], extra: Record<string, number> = {}): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(m)) {
    if (k === "seed" || k === "maxTicks") continue;
    if (typeof v === "boolean") out[k] = v ? 1 : 0;
    else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return { ...out, ...extra };
}

export async function runBatchEpisodes(options: BatchRunOptions): Promise<BatchRunSummary> {
  const runs: BatchRunSummary["runs"] = [];
  const records: Record<string, number>[] = [];
  for (const seed of options.seeds) {
    const traceOutPath = options.traceDir
      ? `${options.traceDir}/seed_${seed}_${options.policy ?? "luna"}_${options.scoringMode ?? "coop"}.jsonl`
      : undefined;
    const out = await runHarborEpisode({ ...options, seed, traceOutPath });
    runs.push({ runId: out.runId, seed, wallClockMs: out.wallClockMs, metrics: out.episode.metrics, invariants: out.episode.invariants, harnessTelemetry: out.harnessTelemetry });
    records.push(scalarMetrics(out.episode.metrics, out.extraMetrics));
  }
  return {
    seeds: options.seeds,
    policy: normalizePolicyName(options.policy ?? "luna"),
    allInvariantsPassed: runs.every((r) => r.invariants.passed),
    aggregate: summarizeMetricMap(records),
    runs,
  };
}
