import type { AgentObservation, AgentPolicy, AgentTurnResponse } from "../../manor-engine/src/types.ts";
import {
  CodexJsonClient,
  DEFAULT_LUNA_MODEL,
  type CodexClientOptions,
  type CodexUsage,
} from "../../harness/src/codex-client.ts";
import { buildManorPrompt } from "./prompt.ts";
import { MANOR_TURN_JSON_SCHEMA, validateManorTurnPayload } from "./schema.ts";

export interface ManorAgentTelemetry {
  turns: number;
  succeededTurns: number;
  fallbackTurns: number;
  totalAttempts: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
  usage: CodexUsage;
  errors: Array<{ tick: number; phase: string; error: string }>;
}

export interface ManorLunaAgentOptions extends CodexClientOptions {
  name?: string;
}

const emptyUsage = (): CodexUsage => ({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 });

export class ManorLunaAgent implements AgentPolicy {
  readonly name: string;
  readonly model: string;
  private readonly client: CodexJsonClient;
  private telemetry: ManorAgentTelemetry = this.fresh();

  constructor(options: ManorLunaAgentOptions = {}) {
    this.model = options.model ?? DEFAULT_LUNA_MODEL;
    this.name = options.name ?? `codex-${this.model}`;
    this.client = new CodexJsonClient({ ...options, model: this.model });
  }

  private fresh(): ManorAgentTelemetry {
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

  getTelemetry(): ManorAgentTelemetry {
    return { ...this.telemetry, usage: { ...this.telemetry.usage }, errors: [...this.telemetry.errors] };
  }

  async decide(observation: AgentObservation): Promise<AgentTurnResponse> {
    const result = await this.client.callStructured<AgentTurnResponse>({
      prompt: buildManorPrompt(observation),
      jsonSchema: MANOR_TURN_JSON_SCHEMA,
      validate: (raw) => validateManorTurnPayload(raw),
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
    t.errors.push({ tick: observation.tick, phase: observation.phase, error: result.error ?? "unknown error" });
    const fallbackAction =
      observation.phase === "meeting_vote"
        ? ({ type: "vote", targetAgentId: "skip", text: "fallback_skip" } as const)
        : observation.phase === "meeting_testimony" || observation.phase === "meeting_cross_exam"
          ? ({ type: "speak", text: "No comment this round." } as const)
          : ({ type: "wait", reason: `codex_fallback:${(result.error ?? "err").slice(0, 100)}` } as const);

    return {
      privateNotes: observation.self.privateNotes,
      suspicionScores: observation.self.lastSuspicionScores,
      actions: [fallbackAction],
      latencyMs: result.latencyMs,
      usage,
    };
  }
}
