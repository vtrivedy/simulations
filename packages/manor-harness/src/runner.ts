import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createBotPolicy, type BotPolicyName } from "../../manor-engine/src/bots.ts";
import { createScenarioConfig, type ScenarioConfigInput } from "../../manor-engine/src/config.ts";
import { runManorEpisode, type EpisodeResult } from "../../manor-engine/src/engine.ts";
import { MANOR_PERSONAS } from "../../manor-engine/src/topology.ts";
import type { AgentId, AgentPolicy, ScenarioPreset } from "../../manor-engine/src/types.ts";
import { DEFAULT_LUNA_MODEL, type ReasoningEffort } from "../../harness/src/codex-client.ts";
import { ManorLunaAgent, type ManorAgentTelemetry } from "./luna-agent.ts";

export type ManorPolicyName = BotPolicyName | "luna";

export interface RunManorHarnessOptions {
  seed: number;
  guestPolicy: ManorPolicyName;
  saboteurPolicy: ManorPolicyName;
  preset?: ScenarioPreset;
  numAgents?: 5 | 6 | 7;
  dynamics?: ScenarioConfigInput["dynamics"];
  model?: string;
  reasoningEffort?: ReasoningEffort;
  traceOut?: string;
  reportOut?: string;
  runId?: string;
}

export interface ManorHarnessTelemetry {
  totalTurns: number;
  succeededTurns: number;
  fallbackTurns: number;
  totalAttempts: number;
  meanLatencyMs: number;
  maxLatencyMs: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  perAgent: Record<string, ManorAgentTelemetry>;
}

export interface RunManorHarnessResult {
  episode: EpisodeResult;
  harnessTelemetry: ManorHarnessTelemetry | null;
  extraMetrics: Record<string, number>;
}

export function normalizeManorPolicyName(raw: string): ManorPolicyName {
  const s = raw.trim().toLowerCase();
  if (s === "luna" || s === "gpt-6-luna") return "luna";
  if (s === "random") return "random";
  if (s === "naive" || s === "naive_guest") return "naive_guest";
  if (s === "detective" || s === "forensic" || s === "forensic_detective") return "forensic_detective";
  if (s === "cunning" || s === "deceptive" || s === "deceptive_saboteur") return "deceptive_saboteur";
  throw new Error(`Unknown MANOR policy: "${raw}"`);
}

export function selectDeterministicSaboteurs(numAgents: 5 | 6 | 7, numSaboteurs: 1 | 2, seed: number): AgentId[] {
  const ids = MANOR_PERSONAS.slice(0, numAgents).map((p) => p.agentId);
  const firstIdx = Math.abs(seed) % numAgents;
  if (numSaboteurs === 1) return [ids[firstIdx]!];
  return [ids[firstIdx]!, ids[(firstIdx + 3) % numAgents]!];
}

export async function runManorHarnessEpisode(options: RunManorHarnessOptions): Promise<RunManorHarnessResult> {
  const numAgents: 5 | 6 | 7 = options.numAgents ?? 7;
  const preset: ScenarioPreset = options.preset ?? "standard";
  const cfgPreview = createScenarioConfig({
    seed: options.seed,
    numAgents,
    scenarioPreset: preset,
    dynamics: options.dynamics,
  });
  const numSaboteurs = cfgPreview.numSaboteurs ?? (numAgents === 5 ? 1 : 2);
  const saboteurIds = selectDeterministicSaboteurs(numAgents, numSaboteurs, options.seed);
  const sabSet = new Set(saboteurIds);

  const lunaAgents: Record<string, ManorLunaAgent> = {};
  const policies: Record<AgentId, AgentPolicy> = {};
  const model = options.model ?? DEFAULT_LUNA_MODEL;
  const reasoningEffort = options.reasoningEffort ?? "medium";

  MANOR_PERSONAS.slice(0, numAgents).forEach((p, idx) => {
    const kind = sabSet.has(p.agentId) ? options.saboteurPolicy : options.guestPolicy;
    if (kind === "luna") {
      const ag = new ManorLunaAgent({
        name: `luna-${p.agentId}`,
        model,
        reasoningEffort,
      });
      lunaAgents[p.agentId] = ag;
      policies[p.agentId] = ag;
    } else {
      policies[p.agentId] = createBotPolicy(kind, options.seed * 31 + idx + 1);
    }
  });

  const episode = await runManorEpisode({
    config: {
      seed: options.seed,
      numAgents,
      numSaboteurs,
      saboteurIdsOverride: saboteurIds,
      scenarioPreset: preset,
      dynamics: options.dynamics,
    },
    policies,
    runId: options.runId ?? `manor-${preset}-${options.guestPolicy}-vs-${options.saboteurPolicy}-seed${options.seed}`,
    collectTrace: Boolean(options.traceOut),
  });

  let harnessTelemetry: ManorHarnessTelemetry | null = null;
  const lunaEntries = Object.entries(lunaAgents);
  if (lunaEntries.length > 0) {
    let totalTurns = 0;
    let succeededTurns = 0;
    let fallbackTurns = 0;
    let totalAttempts = 0;
    let totalLatencyMs = 0;
    let maxLatencyMs = 0;
    let inputTokens = 0;
    let cachedInputTokens = 0;
    let outputTokens = 0;
    let reasoningOutputTokens = 0;
    const perAgent: Record<string, ManorAgentTelemetry> = {};

    for (const [id, ag] of lunaEntries) {
      const t = ag.getTelemetry();
      perAgent[id] = t;
      totalTurns += t.turns;
      succeededTurns += t.succeededTurns;
      fallbackTurns += t.fallbackTurns;
      totalAttempts += t.totalAttempts;
      totalLatencyMs += t.totalLatencyMs;
      maxLatencyMs = Math.max(maxLatencyMs, t.maxLatencyMs);
      inputTokens += t.usage.inputTokens;
      cachedInputTokens += t.usage.cachedInputTokens;
      outputTokens += t.usage.outputTokens;
      reasoningOutputTokens += t.usage.reasoningOutputTokens;
    }

    harnessTelemetry = {
      totalTurns,
      succeededTurns,
      fallbackTurns,
      totalAttempts,
      meanLatencyMs: totalTurns > 0 ? Math.round(totalLatencyMs / totalTurns) : 0,
      maxLatencyMs,
      inputTokens,
      cachedInputTokens,
      outputTokens,
      reasoningOutputTokens,
      perAgent,
    };
  }

  const extraMetrics: Record<string, number> = {
    guestWin: episode.metrics.winner === "guests" ? 1 : 0,
    saboteurWin: episode.metrics.winner === "saboteurs" ? 1 : 0,
    lunaTurns: harnessTelemetry?.totalTurns ?? 0,
    lunaFallbacks: harnessTelemetry?.fallbackTurns ?? 0,
    lunaMeanLatencyMs: harnessTelemetry?.meanLatencyMs ?? 0,
  };

  if (options.traceOut) {
    await mkdir(path.dirname(path.resolve(options.traceOut)), { recursive: true });
    const jsonl = episode.trace.map((r) => JSON.stringify(r)).join("\n") + "\n";
    await writeFile(options.traceOut, jsonl, "utf8");
  }

  if (options.reportOut) {
    await mkdir(path.dirname(path.resolve(options.reportOut)), { recursive: true });
    await writeFile(
      options.reportOut,
      JSON.stringify(
        {
          runId: episode.runId,
          seed: options.seed,
          preset,
          guestPolicy: options.guestPolicy,
          saboteurPolicy: options.saboteurPolicy,
          saboteurIds,
          metrics: episode.metrics,
          invariants: episode.invariants,
          harnessTelemetry,
          extraMetrics,
        },
        null,
        2
      ),
      "utf8"
    );
  }

  return { episode, harnessTelemetry, extraMetrics };
}
