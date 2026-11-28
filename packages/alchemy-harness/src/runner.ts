import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createBaselinePolicy, type BaselinePolicyName } from "../../alchemy-engine/src/bots.ts";
import { createDefaultConfig } from "../../alchemy-engine/src/config.ts";
import { AlchemyEngine, type RunEpisodeResult } from "../../alchemy-engine/src/engine.ts";
import { computeKnowledgeTransferDelta } from "../../alchemy-engine/src/scoring.ts";
import type { AgentObservation, KnowledgeTransferDelta, TurnResponse } from "../../alchemy-engine/src/types.ts";
import { DEFAULT_LUNA_MODEL, type ReasoningEffort } from "../../harness/src/codex-client.ts";
import { AlchemyLunaAgent, type AlchemyAgentTelemetry } from "./luna-agent.ts";

export type AlchemyPolicyName = BaselinePolicyName | "luna";

export interface AsyncAlchemyPolicy {
  id: string;
  decide(obs: AgentObservation): TurnResponse | Promise<TurnResponse>;
}

export interface RunAlchemyHarnessOptions {
  seed: number;
  policy: AlchemyPolicyName;
  generation?: 1 | 2;
  priorFieldGuide?: string;
  multiAgentLab?: boolean;
  enableMyths?: boolean;
  maxTicks?: number;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  traceOut?: string;
  reportOut?: string;
  runId?: string;
}

export interface AlchemyHarnessTelemetry {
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
  perAgent: Record<string, AlchemyAgentTelemetry>;
}

export interface RunAlchemyHarnessResult {
  episode: RunEpisodeResult;
  harnessTelemetry: AlchemyHarnessTelemetry | null;
  extraMetrics: Record<string, number>;
}

export function normalizeAlchemyPolicyName(raw: string): AlchemyPolicyName {
  const s = raw.trim().toLowerCase();
  if (s === "luna" || s === "gpt-6-luna") return "luna";
  if (s === "random") return "random";
  if (s === "wiki" || s === "truster" || s === "wiki_truster") return "wiki_truster";
  if (s === "scientist" || s === "systematic" || s === "systematic_scientist") return "systematic_scientist";
  if (s === "master" || s === "automated" || s === "automated_master") return "automated_master";
  throw new Error(`Unknown ALCHEMY policy: "${raw}"`);
}

export async function runAlchemyHarnessEpisode(options: RunAlchemyHarnessOptions): Promise<RunAlchemyHarnessResult> {
  const generation: 1 | 2 = options.generation ?? 1;
  const config = createDefaultConfig({
    seed: options.seed,
    maxTicks: options.maxTicks ?? 180,
    multiAgentLab: Boolean(options.multiAgentLab),
    knowledgeTransfer: {
      generation,
      priorFieldGuide: options.priorFieldGuide,
      maxFieldGuideChars: 2500,
    },
    dynamics: {
      blowoutDamageScale: 1.0,
      orderRewardScale: 1.0,
      vatRegenScale: 1.0,
      enableMyths: options.enableMyths ?? true,
    },
  });

  const runId =
    options.runId ??
    `alchemy-${options.policy}-gen${generation}${config.multiAgentLab ? "-lab" : "-solo"}-seed${options.seed}`;
  const engine = new AlchemyEngine(config, runId);

  const lunaAgents: Record<string, AlchemyLunaAgent> = {};
  const policies: Record<string, AsyncAlchemyPolicy> = {};
  const model = options.model ?? DEFAULT_LUNA_MODEL;
  const reasoningEffort = options.reasoningEffort ?? "medium";

  engine.descriptors.forEach((desc, idx) => {
    if (options.policy === "luna") {
      const ag = new AlchemyLunaAgent({
        id: desc.id,
        name: `luna-${desc.id}`,
        model,
        reasoningEffort,
      });
      lunaAgents[desc.id] = ag;
      policies[desc.id] = ag;
    } else {
      policies[desc.id] = createBaselinePolicy(options.policy, options.seed * 31 + idx + 1);
    }
  });

  const numWindows = Math.ceil(config.maxTicks / config.windowTicks);
  for (let w = 0; w < numWindows; w++) {
    const entries = await Promise.all(
      engine.descriptors.map(async (desc) => {
        const obs = engine.buildObservation(desc.id);
        const t0 = performance.now();
        const resp = await policies[desc.id]!.decide(obs);
        const elapsed = Math.round((performance.now() - t0) * 100) / 100;
        return [desc.id, { ...resp, latencyMs: resp.latencyMs ?? elapsed }] as const;
      })
    );
    const responses: Record<string, TurnResponse> = Object.fromEntries(entries);
    engine.stepWindow(responses);
  }

  const episode = engine.finalize();

  let harnessTelemetry: AlchemyHarnessTelemetry | null = null;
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
    const perAgent: Record<string, AlchemyAgentTelemetry> = {};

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
    lunaTurns: harnessTelemetry?.totalTurns ?? 0,
    lunaFallbacks: harnessTelemetry?.fallbackTurns ?? 0,
    lunaMeanLatencyMs: harnessTelemetry?.meanLatencyMs ?? 0,
  };

  if (options.traceOut) {
    await mkdir(path.dirname(path.resolve(options.traceOut)), { recursive: true });
    const jsonl = episode.traces.map((r) => JSON.stringify(r)).join("\n") + "\n";
    await writeFile(options.traceOut, jsonl, "utf8");
  }

  if (options.reportOut) {
    await mkdir(path.dirname(path.resolve(options.reportOut)), { recursive: true });
    await writeFile(
      options.reportOut,
      JSON.stringify(
        {
          runId,
          seed: options.seed,
          policy: options.policy,
          generation,
          multiAgentLab: config.multiAgentLab,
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

export async function runAlchemyGenerationalTransfer(
  options: Omit<RunAlchemyHarnessOptions, "generation" | "priorFieldGuide">
): Promise<{
  gen1: RunAlchemyHarnessResult;
  gen2: RunAlchemyHarnessResult;
  delta: KnowledgeTransferDelta;
}> {
  const gen1 = await runAlchemyHarnessEpisode({ ...options, generation: 1 });
  const gen2 = await runAlchemyHarnessEpisode({
    ...options,
    generation: 2,
    priorFieldGuide: gen1.episode.metrics.fieldGuide,
  });
  const delta = computeKnowledgeTransferDelta(gen1.episode.metrics, gen2.episode.metrics);
  return { gen1, gen2, delta };
}
