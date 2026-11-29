import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  AGENT_IDS,
  WatershedEngine,
  assertZeroLeakObservation,
  createBaselinePolicy,
  type AgentId,
  type AgentTurnDecision,
  type BaselinePolicyName,
  type EpisodeResult,
  type TraceSummary,
  type WatershedConfig,
} from "../../watershed-engine/src/index.ts";
import {
  DEFAULT_LUNA_MODEL,
  type CodexProcessRunner,
  type CodexUsage,
  type ReasoningEffort,
} from "../../harness/src/codex-client.ts";
import { summarizeMetricMap, type MetricSummary } from "../../harness/src/stats.ts";
import { WatershedLunaAgent, type WatershedAgentTelemetry } from "./luna-agent.ts";

export type WatershedConditionName = "standard" | "no_radio" | "no_depots" | "static_world";
export type WatershedPolicySpec = BaselinePolicyName | "luna";

const BASELINE_SET = new Set<string>([
  "random_5",
  "solo_1",
  "blob_5",
  "basic_coop_5",
  "strong_coord_5",
  "omniscient_ref",
]);

export function normalizePolicyName(name: string): WatershedPolicySpec {
  const lower = name.trim().toLowerCase();
  if (lower === "luna" || lower === "codex" || lower === "gpt-6-luna") return "luna";
  if (BASELINE_SET.has(lower)) return lower as BaselinePolicyName;
  throw new Error(
    `Unknown WATERSHED policy '${name}'. Expected: luna, random_5, solo_1, blob_5, basic_coop_5, strong_coord_5, omniscient_ref.`,
  );
}

export function resolveConditionFlags(condition: string): {
  condition: WatershedConditionName;
  noRadio: boolean;
  noDepots: boolean;
  staticWorld: boolean;
} {
  const lower = condition.trim().toLowerCase();
  if (lower === "standard") {
    return { condition: "standard", noRadio: false, noDepots: false, staticWorld: false };
  }
  if (lower === "no_radio") {
    return { condition: "no_radio", noRadio: true, noDepots: false, staticWorld: false };
  }
  if (lower === "no_depots") {
    return { condition: "no_depots", noRadio: false, noDepots: true, staticWorld: false };
  }
  if (lower === "static_world") {
    return { condition: "static_world", noRadio: false, noDepots: false, staticWorld: true };
  }
  throw new Error(
    `Unknown WATERSHED condition '${condition}'. Expected: standard, no_radio, no_depots, static_world.`,
  );
}

export interface WatershedEpisodeOptions {
  seed: number;
  policy?: string;
  condition?: string;
  configOverrides?: Partial<WatershedConfig>;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  timeoutMs?: number;
  maxRetries?: number;
  transientRetries?: number;
  runId?: string;
  traceOutPath?: string;
  reportOutPath?: string;
  customCodexRunner?: CodexProcessRunner;
}

export interface WatershedInvariantsReport {
  passed: boolean;
  zeroLeakRoundsVerified: number;
  maxSupplyConservationError: number;
  violations: string[];
}

export interface WatershedHarnessTelemetry {
  totalCodexTurns: number;
  totalSucceededTurns: number;
  totalFallbackTurns: number;
  totalAttempts: number;
  meanLatencyMs: number;
  maxLatencyMs: number;
  maxPromptChars: number;
  usage: CodexUsage;
  perAgent: Record<AgentId, WatershedAgentTelemetry>;
}

export interface WatershedEpisodeOutput {
  runId: string;
  seed: number;
  policy: WatershedPolicySpec;
  condition: WatershedConditionName;
  model?: string;
  wallClockMs: number;
  episode: EpisodeResult;
  metrics: TraceSummary;
  invariants: WatershedInvariantsReport;
  harnessTelemetry: WatershedHarnessTelemetry;
  extraMetrics: Record<string, number>;
}

/**
 * Computes the fixed canonical standard ORS reference score for a given seed.
 * Keeping the denominator fixed across paired A/B arms guarantees zero denominator drift.
 */
export function computeStandardOrsReference(seed: number): number {
  const orsEngine = new WatershedEngine({
    seed,
    condition: "omniscient_ref",
    noRadio: false,
    noDepots: false,
    staticWorld: false,
  });
  const res = orsEngine.runEpisode(createBaselinePolicy("omniscient_ref", seed));
  return Math.max(1, res.summary.totalScore);
}

export async function runWatershedEpisode(options: WatershedEpisodeOptions): Promise<WatershedEpisodeOutput> {
  const wallStart = Date.now();
  const policy = normalizePolicyName(options.policy ?? "luna");
  const condFlags = resolveConditionFlags(options.condition ?? "standard");
  const model = options.model ?? DEFAULT_LUNA_MODEL;

  const orsRef = options.configOverrides?.orsReferenceScore ?? computeStandardOrsReference(options.seed);
  const noRadio = options.configOverrides?.noRadio ?? condFlags.noRadio;
  const noDepots = options.configOverrides?.noDepots ?? condFlags.noDepots;
  const staticWorld = options.configOverrides?.staticWorld ?? condFlags.staticWorld;

  const runId = options.runId ?? `watershed-s${options.seed}-${policy}-${condFlags.condition}`;
  const label =
    options.configOverrides?.label ??
    (policy === "luna"
      ? `WATERSHED ${model} (${condFlags.condition}, seed ${options.seed})`
      : `WATERSHED ${policy} (${condFlags.condition}, seed ${options.seed})`);

  const engine = new WatershedEngine({
    seed: options.seed,
    label,
    condition: policy === "luna" ? `${model}:${condFlags.condition}` : `${policy}:${condFlags.condition}`,
    model: policy === "luna" ? model : undefined,
    noRadio,
    noDepots,
    staticWorld,
    orsReferenceScore: orsRef,
  });

  const violations: string[] = [];
  let zeroLeakRoundsVerified = 0;

  const lunaAgents: Partial<Record<AgentId, WatershedLunaAgent>> = {};
  let episode: EpisodeResult;

  if (policy === "luna") {
    for (const id of AGENT_IDS) {
      lunaAgents[id] = new WatershedLunaAgent({
        agentId: id,
        model,
        reasoningEffort: options.reasoningEffort ?? "medium",
        timeoutMs: options.timeoutMs ?? 120_000,
        maxRetries: options.maxRetries ?? 3,
        transientRetries: options.transientRetries ?? 2,
        noRadio,
        noDepots,
        staticWorld,
        customRunner: options.customCodexRunner,
      });
    }

    while (!engine.isFinished()) {
      const observations = engine.getObservations();
      for (const id of AGENT_IDS) {
        try {
          assertZeroLeakObservation(observations[id], engine.map);
        } catch (err) {
          violations.push(err instanceof Error ? err.message : String(err));
        }
      }
      zeroLeakRoundsVerified += 1;

      const entries = await Promise.all(
        AGENT_IDS.map(async (id) => [id, await lunaAgents[id]!.decide(observations[id])] as const),
      );
      const decisions = Object.fromEntries(entries) as Record<AgentId, AgentTurnDecision>;
      engine.stepRound(decisions);
    }
    episode = engine.finalizeTrace(orsRef);
  } else {
    const bot = createBaselinePolicy(policy, options.seed);
    while (!engine.isFinished()) {
      const observations = engine.getObservations();
      for (const id of AGENT_IDS) {
        try {
          assertZeroLeakObservation(observations[id], engine.map);
        } catch (err) {
          violations.push(err instanceof Error ? err.message : String(err));
        }
      }
      zeroLeakRoundsVerified += 1;
      const decisions = bot.decideRound({
        round: engine.getCurrentRound(),
        observations,
        omniscientState: bot.isOmniscient ? engine.getOmniscientSnapshot() : undefined,
      });
      engine.stepRound(decisions);
    }
    episode = engine.finalizeTrace(orsRef);
  }

  const wallClockMs = Date.now() - wallStart;

  if (episode.summary.maxSupplyConservationError !== 0) {
    violations.push(`maxSupplyConservationError=${episode.summary.maxSupplyConservationError}`);
  }
  if (episode.frames.length !== 201) {
    violations.push(`expected 201 tick frames, got ${episode.frames.length}`);
  }
  if (episode.decisions.length !== 20) {
    violations.push(`expected 20 round decision snapshots, got ${episode.decisions.length}`);
  }

  const perAgent = {} as Record<AgentId, WatershedAgentTelemetry>;
  const usage: CodexUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 };
  let turns = 0;
  let ok = 0;
  let fb = 0;
  let attempts = 0;
  let latency = 0;
  let maxLatency = 0;
  let maxPromptChars = 0;

  for (const id of AGENT_IDS) {
    const ag = lunaAgents[id];
    if (!ag) continue;
    const t = ag.getTelemetry();
    perAgent[id] = t;
    turns += t.turns;
    ok += t.succeededTurns;
    fb += t.fallbackTurns;
    attempts += t.totalAttempts;
    latency += t.totalLatencyMs;
    maxLatency = Math.max(maxLatency, t.maxLatencyMs);
    maxPromptChars = Math.max(maxPromptChars, t.maxPromptChars);
    usage.inputTokens += t.usage.inputTokens;
    usage.cachedInputTokens += t.usage.cachedInputTokens;
    usage.outputTokens += t.usage.outputTokens;
    usage.reasoningOutputTokens += t.usage.reasoningOutputTokens;
  }

  const harnessTelemetry: WatershedHarnessTelemetry = {
    totalCodexTurns: turns,
    totalSucceededTurns: ok,
    totalFallbackTurns: fb,
    totalAttempts: attempts,
    meanLatencyMs: turns > 0 ? Math.round(latency / turns) : 0,
    maxLatencyMs: maxLatency,
    maxPromptChars,
    usage,
    perAgent,
  };

  // Compute extra operational metrics from the final frame & trace
  const finalFrame = episode.frames[episode.frames.length - 1]!;
  const builtBridges = finalFrame.bridges.filter((b) => b.built).length;
  const bracedBridges = finalFrame.bridges.filter((b) => b.built && b.braced).length;
  const washedOutBridges = finalFrame.bridges.filter((b) => b.washedOut).length;
  const builtRelays = finalFrame.relays.filter((r) => r.built).length;
  const builtDepots = finalFrame.depots.filter((d) => d.built).length;
  const submergedBeacons = finalFrame.beacons.filter((b) => b.state === "submerged").length;
  const trailsPaved = episode.frames.reduce((acc, f) => acc + f.trailsAdded.length, 0);
  const radioMsgsSent = episode.decisions.reduce(
    (acc, d) => acc + d.decisions.filter((x) => typeof x.radio === "string" && x.radio.length > 0).length,
    0,
  );
  const radioPulsesDelivered = episode.frames.reduce((acc, f) => acc + f.radioPulses.length, 0);

  const extraMetrics: Record<string, number> = {
    builtBridges,
    bracedBridges,
    washedOutBridges,
    builtRelays,
    builtDepots,
    submergedBeacons,
    trailsPaved,
    radioMsgsSent,
    radioPulsesDelivered,
    fallbackTurns: fb,
    maxPromptChars,
    estimatedMaxPromptTokens: Math.ceil(maxPromptChars / 4),
  };

  const invariants: WatershedInvariantsReport = {
    passed: violations.length === 0,
    zeroLeakRoundsVerified,
    maxSupplyConservationError: episode.summary.maxSupplyConservationError,
    violations,
  };

  if (options.traceOutPath) {
    await mkdir(dirname(options.traceOutPath), { recursive: true });
    const jsonl = episode.records.map((r) => JSON.stringify(r)).join("\n") + "\n";
    await writeFile(options.traceOutPath, jsonl, "utf-8");
  }

  if (options.reportOutPath) {
    await mkdir(dirname(options.reportOutPath), { recursive: true });
    await writeFile(
      options.reportOutPath,
      JSON.stringify(
        {
          runId,
          seed: options.seed,
          policy,
          condition: condFlags.condition,
          model: policy === "luna" ? model : undefined,
          wallClockMs,
          metrics: episode.summary,
          invariants,
          harnessTelemetry,
          extraMetrics,
        },
        null,
        2,
      ),
      "utf-8",
    );
  }

  return {
    runId,
    seed: options.seed,
    policy,
    condition: condFlags.condition,
    model: policy === "luna" ? model : undefined,
    wallClockMs,
    episode,
    metrics: episode.summary,
    invariants,
    harnessTelemetry,
    extraMetrics,
  };
}

export function flattenSummaryMetrics(summary: TraceSummary, extra: Record<string, number> = {}): Record<string, number> {
  return {
    totalScore: summary.totalScore,
    orsReferenceScore: summary.orsReferenceScore,
    orsPct: summary.orsPct,
    onlineBeaconsFinal: summary.onlineBeaconsFinal,
    uniqueBeaconsActivated: summary.uniqueBeaconsActivated,
    invalidActionCount: summary.invalidActionCount,
    maxSupplyConservationError: summary.maxSupplyConservationError,
    ...summary.diagnostics,
    ...extra,
  };
}

export interface WatershedBatchOptions extends Omit<WatershedEpisodeOptions, "seed" | "runId" | "traceOutPath" | "reportOutPath"> {
  seeds: number[];
  traceDir?: string;
}

export interface WatershedBatchSummary {
  seeds: number[];
  policy: WatershedPolicySpec;
  condition: WatershedConditionName;
  allInvariantsPassed: boolean;
  aggregate: Record<string, MetricSummary>;
  runs: Array<{
    runId: string;
    seed: number;
    wallClockMs: number;
    metrics: TraceSummary;
    invariants: WatershedInvariantsReport;
    harnessTelemetry: WatershedHarnessTelemetry;
    extraMetrics: Record<string, number>;
  }>;
}

export async function runWatershedBatch(options: WatershedBatchOptions): Promise<WatershedBatchSummary> {
  const runs: WatershedBatchSummary["runs"] = [];
  const records: Record<string, number>[] = [];
  const policy = normalizePolicyName(options.policy ?? "luna");
  const condFlags = resolveConditionFlags(options.condition ?? "standard");

  for (const seed of options.seeds) {
    const traceOutPath = options.traceDir
      ? `${options.traceDir}/seed_${seed}_${policy}_${condFlags.condition}.jsonl`
      : undefined;
    const out = await runWatershedEpisode({ ...options, seed, traceOutPath });
    runs.push({
      runId: out.runId,
      seed,
      wallClockMs: out.wallClockMs,
      metrics: out.metrics,
      invariants: out.invariants,
      harnessTelemetry: out.harnessTelemetry,
      extraMetrics: out.extraMetrics,
    });
    records.push(flattenSummaryMetrics(out.metrics, out.extraMetrics));
  }

  return {
    seeds: options.seeds,
    policy,
    condition: condFlags.condition,
    allInvariantsPassed: runs.every((r) => r.invariants.passed),
    aggregate: summarizeMetricMap(records),
    runs,
  };
}
