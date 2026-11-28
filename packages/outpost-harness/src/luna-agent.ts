import type { AgentObservation, AgentPolicy, AgentTurnResponse } from "../../outpost-engine/src/types.ts";
import {
  CodexJsonClient,
  DEFAULT_LUNA_MODEL,
  type CodexClientOptions,
  type CodexUsage,
} from "../../harness/src/codex-client.ts";
import { buildOutpostPrompt } from "./prompt.ts";
import { OUTPOST_TURN_JSON_SCHEMA, validateOutpostTurnPayload } from "./schema.ts";

export interface OutpostAgentTelemetry {
  turns: number;
  succeededTurns: number;
  fallbackTurns: number;
  totalAttempts: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
  usage: CodexUsage;
  errors: Array<{ tick: number; windowIndex: number; error: string }>;
}

export interface OutpostLunaAgentOptions extends CodexClientOptions {
  name?: string;
}

const emptyUsage = (): CodexUsage => ({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 });

export class OutpostLunaAgent implements AgentPolicy {
  readonly name: string;
  readonly model: string;
  private readonly client: CodexJsonClient;
  private telemetry: OutpostAgentTelemetry = this.fresh();

  constructor(options: OutpostLunaAgentOptions = {}) {
    this.model = options.model ?? DEFAULT_LUNA_MODEL;
    this.name = options.name ?? `codex-${this.model}`;
    this.client = new CodexJsonClient({ ...options, model: this.model });
  }

  private fresh(): OutpostAgentTelemetry {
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

  getTelemetry(): OutpostAgentTelemetry {
    return { ...this.telemetry, usage: { ...this.telemetry.usage }, errors: [...this.telemetry.errors] };
  }

  async decide(observation: AgentObservation): Promise<AgentTurnResponse> {
    const result = await this.client.callStructured<AgentTurnResponse>({
      prompt: buildOutpostPrompt(observation),
      jsonSchema: OUTPOST_TURN_JSON_SCHEMA,
      validate: (raw) => validateOutpostTurnPayload(raw),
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
