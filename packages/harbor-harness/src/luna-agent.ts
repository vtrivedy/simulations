import type { AgentObservation, AgentPolicy, AgentTurnResponse } from "../../harbor-engine/src/types.ts";
import {
  CodexJsonClient,
  DEFAULT_LUNA_MODEL,
  type CodexClientOptions,
  type CodexUsage,
} from "../../harness/src/codex-client.ts";
import { buildHarborPrompt } from "./prompt.ts";
import { HARBOR_TURN_JSON_SCHEMA, validateHarborTurnPayload } from "./schema.ts";

export interface HarborAgentTelemetry {
  turns: number;
  succeededTurns: number;
  fallbackTurns: number;
  totalAttempts: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
  usage: CodexUsage;
  errors: Array<{ tick: number; windowIndex: number; error: string }>;
}

export interface HarborLunaAgentOptions extends CodexClientOptions {
  name?: string;
}

const emptyUsage = (): CodexUsage => ({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 });

/** HARBOR captain backed by `codex exec` (GPT-6-Luna by default) with strict JSON output + retry/fallback. */
export class HarborLunaAgent implements AgentPolicy {
  readonly name: string;
  readonly model: string;
  private readonly client: CodexJsonClient;
  private telemetry: HarborAgentTelemetry = this.fresh();

  constructor(options: HarborLunaAgentOptions = {}) {
    this.model = options.model ?? DEFAULT_LUNA_MODEL;
    this.name = options.name ?? `codex-${this.model}`;
    this.client = new CodexJsonClient({ ...options, model: this.model });
  }

  private fresh(): HarborAgentTelemetry {
    return {
      turns: 0,
      succeededTurns: 0,
      fallbackTurns: 0,
      totalAttempts: 0,
      totalLatencyMs: 0,
      maxLatencyMs: 0,
      usage: emptyUsage(),
      errors: [],
    };
  }

  reset(): void {
    this.telemetry = this.fresh();
  }

  getTelemetry(): HarborAgentTelemetry {
    return { ...this.telemetry, usage: { ...this.telemetry.usage }, errors: [...this.telemetry.errors] };
  }

  async decide(observation: AgentObservation): Promise<AgentTurnResponse> {
    const result = await this.client.callStructured<AgentTurnResponse>({
      prompt: buildHarborPrompt(observation),
      jsonSchema: HARBOR_TURN_JSON_SCHEMA,
      validate: (raw) => validateHarborTurnPayload(raw),
    });

    const t = this.telemetry;
    t.turns += 1;
    t.totalAttempts += result.attempts;
    t.totalLatencyMs += result.latencyMs;
    t.maxLatencyMs = Math.max(t.maxLatencyMs, result.latencyMs);
    t.usage.inputTokens += result.usage.inputTokens;
    t.usage.cachedInputTokens += result.usage.cachedInputTokens;
    t.usage.outputTokens += result.usage.outputTokens;
    t.usage.reasoningOutputTokens += result.usage.reasoningOutputTokens;

    const usage = {
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      cachedInputTokens: result.usage.cachedInputTokens,
      reasoningOutputTokens: result.usage.reasoningOutputTokens,
    };

    if (result.ok && result.value) {
      t.succeededTurns += 1;
      return { ...result.value, latencyMs: result.latencyMs, usage };
    }

    t.fallbackTurns += 1;
    t.errors.push({ tick: observation.tick, windowIndex: observation.windowIndex, error: result.error ?? "unknown error" });
    return {
      privateNotes: observation.privateNotes,
      messages: [],
      actions: [{ type: "noop", reason: `codex_fallback:${(result.error ?? "error").slice(0, 140)}` }],
      latencyMs: result.latencyMs,
      usage,
    };
  }
}
