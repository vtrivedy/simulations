import type {
  AgentObservation,
  AgentPolicy,
  AgentTurnResponse,
} from "../../engine/src/types.ts";
import {
  CodexJsonClient,
  DEFAULT_LUNA_MODEL,
  type CodexClientOptions,
  type CodexUsage,
} from "./codex-client.ts";
import { buildAgentPrompt } from "./prompt.ts";
import { AGENT_TURN_JSON_SCHEMA, validateAgentTurnPayload } from "./schema.ts";

export interface CodexAgentTelemetry {
  turns: number;
  succeededTurns: number;
  fallbackTurns: number;
  totalAttempts: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
  usage: CodexUsage;
  errors: Array<{ tick: number; windowIndex: number; error: string }>;
}

export interface CodexLunaAgentOptions extends CodexClientOptions {
  name?: string;
}

export class CodexLunaAgent implements AgentPolicy {
  readonly name: string;
  readonly model: string;
  private readonly client: CodexJsonClient;
  private telemetry: CodexAgentTelemetry;

  constructor(options: CodexLunaAgentOptions = {}) {
    this.model = options.model ?? DEFAULT_LUNA_MODEL;
    this.name = options.name ?? `codex-${this.model}`;
    this.client = new CodexJsonClient({
      ...options,
      model: this.model,
    });
    this.telemetry = this.createEmptyTelemetry();
  }

  private createEmptyTelemetry(): CodexAgentTelemetry {
    return {
      turns: 0,
      succeededTurns: 0,
      fallbackTurns: 0,
      totalAttempts: 0,
      totalLatencyMs: 0,
      maxLatencyMs: 0,
      usage: {
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningOutputTokens: 0,
      },
      errors: [],
    };
  }

  reset(): void {
    this.telemetry = this.createEmptyTelemetry();
  }

  getTelemetry(): CodexAgentTelemetry {
    return {
      ...this.telemetry,
      usage: { ...this.telemetry.usage },
      errors: [...this.telemetry.errors],
    };
  }

  async decide(observation: AgentObservation): Promise<AgentTurnResponse> {
    const prompt = buildAgentPrompt(observation);
    const result = await this.client.callStructured<AgentTurnResponse>({
      prompt,
      jsonSchema: AGENT_TURN_JSON_SCHEMA,
      validate: (raw) => validateAgentTurnPayload(raw),
    });

    this.telemetry.turns += 1;
    this.telemetry.totalAttempts += result.attempts;
    this.telemetry.totalLatencyMs += result.latencyMs;
    if (result.latencyMs > this.telemetry.maxLatencyMs) {
      this.telemetry.maxLatencyMs = result.latencyMs;
    }
    this.telemetry.usage.inputTokens += result.usage.inputTokens;
    this.telemetry.usage.cachedInputTokens += result.usage.cachedInputTokens;
    this.telemetry.usage.outputTokens += result.usage.outputTokens;
    this.telemetry.usage.reasoningOutputTokens += result.usage.reasoningOutputTokens;

    if (result.ok && result.value) {
      this.telemetry.succeededTurns += 1;
      return {
        ...result.value,
        latencyMs: result.latencyMs,
        usage: {
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          cachedInputTokens: result.usage.cachedInputTokens,
          reasoningOutputTokens: result.usage.reasoningOutputTokens,
        },
      };
    }

    this.telemetry.fallbackTurns += 1;
    this.telemetry.errors.push({
      tick: observation.tick,
      windowIndex: observation.windowIndex,
      error: result.error ?? "unknown error",
    });

    return {
      privateNotes: observation.privateNotes,
      messages: [],
      actions: [
        {
          type: "noop",
          reason: `codex_fallback:${(result.error ?? "error").slice(0, 140)}`,
        },
      ],
      latencyMs: result.latencyMs,
      usage: {
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        cachedInputTokens: result.usage.cachedInputTokens,
        reasoningOutputTokens: result.usage.reasoningOutputTokens,
      },
    };
  }
}
