import type { AgentObservation, TurnResponse } from "../../alchemy-engine/src/types.ts";
import {
  CodexJsonClient,
  DEFAULT_LUNA_MODEL,
  type CodexClientOptions,
  type CodexUsage,
} from "../../harness/src/codex-client.ts";
import { buildAlchemyPrompt } from "./prompt.ts";
import { ALCHEMY_TURN_JSON_SCHEMA, validateAlchemyTurnPayload } from "./schema.ts";

export interface AlchemyAgentTelemetry {
  turns: number;
  succeededTurns: number;
  fallbackTurns: number;
  totalAttempts: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
  usage: CodexUsage;
  errors: Array<{ tick: number; error: string }>;
}

export interface AlchemyLunaAgentOptions extends CodexClientOptions {
  id?: string;
  name?: string;
}

const emptyUsage = (): CodexUsage => ({
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningOutputTokens: 0,
});

export class AlchemyLunaAgent {
  readonly id: string;
  readonly name: string;
  readonly model: string;
  private readonly client: CodexJsonClient;
  private privateNotes = "";
  private telemetry: AlchemyAgentTelemetry = this.fresh();

  constructor(options: AlchemyLunaAgentOptions = {}) {
    this.model = options.model ?? DEFAULT_LUNA_MODEL;
    this.id = options.id ?? `codex-${this.model}`;
    this.name = options.name ?? `codex-${this.model}`;
    this.client = new CodexJsonClient({ ...options, model: this.model });
  }

  private fresh(): AlchemyAgentTelemetry {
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
    this.privateNotes = "";
    this.telemetry = this.fresh();
  }

  getTelemetry(): AlchemyAgentTelemetry {
    return { ...this.telemetry, usage: { ...this.telemetry.usage }, errors: [...this.telemetry.errors] };
  }

  async decide(observation: AgentObservation): Promise<TurnResponse> {
    const result = await this.client.callStructured<TurnResponse>({
      prompt: buildAlchemyPrompt(observation, this.privateNotes),
      jsonSchema: ALCHEMY_TURN_JSON_SCHEMA,
      validate: (raw) => validateAlchemyTurnPayload(raw),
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
      promptTokens: result.usage.inputTokens,
      completionTokens: result.usage.outputTokens,
      totalTokens: result.usage.inputTokens + result.usage.outputTokens,
      inputTokens: result.usage.inputTokens,
      cachedInputTokens: result.usage.cachedInputTokens,
      outputTokens: result.usage.outputTokens,
      reasoningOutputTokens: result.usage.reasoningOutputTokens,
    };

    if (result.ok && result.value) {
      t.succeededTurns += 1;
      if (typeof result.value.privateNotes === "string") {
        this.privateNotes = result.value.privateNotes;
      }
      return { ...result.value, latencyMs: result.latencyMs, usage };
    }

    t.fallbackTurns += 1;
    t.errors.push({ tick: observation.tick, error: result.error ?? "unknown error" });
    return {
      privateNotes: this.privateNotes,
      messages: [],
      actions: [{ type: "noop", reason: `codex_fallback:${(result.error ?? "err").slice(0, 100)}` }],
      latencyMs: result.latencyMs,
      usage,
    };
  }
}
