import type {
  AgentId,
  AgentObservation,
  AgentTurnDecision,
} from "../../watershed-engine/src/types.ts";
import {
  CodexJsonClient,
  DEFAULT_LUNA_MODEL,
  type CodexClientOptions,
  type CodexUsage,
} from "../../harness/src/codex-client.ts";
import { buildWatershedPrompt } from "./prompt.ts";
import {
  WATERSHED_TURN_JSON_SCHEMA,
  toEngineDecision,
  validateWatershedTurnPayload,
  type WatershedTurnPayload,
} from "./schema.ts";

export interface WatershedAgentTelemetry {
  agentId: AgentId;
  turns: number;
  succeededTurns: number;
  fallbackTurns: number;
  totalAttempts: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
  maxPromptChars: number;
  usage: CodexUsage;
  errors: Array<{ round: number; tick: number; error: string }>;
}

export interface WatershedLunaAgentOptions extends CodexClientOptions {
  agentId: AgentId;
  name?: string;
  noRadio?: boolean;
  noDepots?: boolean;
  staticWorld?: boolean;
  /** Extra outer backoff retries specifically for transient 429/network hiccups. */
  transientRetries?: number;
}

const emptyUsage = (): CodexUsage => ({
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningOutputTokens: 0,
});

function isTransientError(err: string | undefined): boolean {
  if (!err) return false;
  return /429|rate.?limit|timeout|timed out|ECONNRESET|ETIMEDOUT|502|503|504|temporarily/i.test(err);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class WatershedLunaAgent {
  readonly agentId: AgentId;
  readonly name: string;
  readonly model: string;
  private readonly noRadio: boolean;
  private readonly noDepots: boolean;
  private readonly staticWorld: boolean;
  private readonly transientRetries: number;
  private readonly client: CodexJsonClient;
  private privateNotes = "";
  private telemetry: WatershedAgentTelemetry;

  constructor(options: WatershedLunaAgentOptions) {
    this.agentId = options.agentId;
    this.model = options.model ?? DEFAULT_LUNA_MODEL;
    this.name = options.name ?? `luna-${this.model}-${options.agentId}`;
    this.noRadio = options.noRadio ?? false;
    this.noDepots = options.noDepots ?? false;
    this.staticWorld = options.staticWorld ?? false;
    this.transientRetries = options.transientRetries ?? 2;
    this.client = new CodexJsonClient({
      ...options,
      model: this.model,
      reasoningEffort: options.reasoningEffort ?? "medium",
      timeoutMs: options.timeoutMs ?? 120_000,
      maxRetries: options.maxRetries ?? 3,
    });
    this.telemetry = this.fresh();
  }

  private fresh(): WatershedAgentTelemetry {
    return {
      agentId: this.agentId,
      turns: 0,
      succeededTurns: 0,
      fallbackTurns: 0,
      totalAttempts: 0,
      totalLatencyMs: 0,
      maxLatencyMs: 0,
      maxPromptChars: 0,
      usage: emptyUsage(),
      errors: [],
    };
  }

  reset(): void {
    this.privateNotes = "";
    this.telemetry = this.fresh();
  }

  getPrivateNotes(): string {
    return this.privateNotes;
  }

  getTelemetry(): WatershedAgentTelemetry {
    return {
      ...this.telemetry,
      usage: { ...this.telemetry.usage },
      errors: [...this.telemetry.errors],
    };
  }

  async decide(observation: AgentObservation): Promise<AgentTurnDecision> {
    const prompt = buildWatershedPrompt(observation, {
      privateNotes: this.privateNotes,
      noRadio: this.noRadio,
      noDepots: this.noDepots,
      staticWorld: this.staticWorld,
    });

    const t = this.telemetry;
    t.turns += 1;
    if (prompt.length > t.maxPromptChars) t.maxPromptChars = prompt.length;

    let result = await this.client.callStructured<WatershedTurnPayload>({
      prompt,
      jsonSchema: WATERSHED_TURN_JSON_SCHEMA,
      validate: (raw) => validateWatershedTurnPayload(raw),
    });

    let totalAttempts = result.attempts;
    let totalLatency = result.latencyMs;
    const accUsage: CodexUsage = { ...result.usage };

    for (let retry = 0; !result.ok && retry < this.transientRetries && isTransientError(result.error); retry++) {
      const backoffMs = (retry + 1) * 4_000 + Math.floor(Math.random() * 2_000);
      await sleep(backoffMs);
      result = await this.client.callStructured<WatershedTurnPayload>({
        prompt,
        jsonSchema: WATERSHED_TURN_JSON_SCHEMA,
        validate: (raw) => validateWatershedTurnPayload(raw),
      });
      totalAttempts += result.attempts;
      totalLatency += result.latencyMs;
      accUsage.inputTokens += result.usage.inputTokens;
      accUsage.cachedInputTokens += result.usage.cachedInputTokens;
      accUsage.outputTokens += result.usage.outputTokens;
      accUsage.reasoningOutputTokens += result.usage.reasoningOutputTokens;
    }

    t.totalAttempts += totalAttempts;
    t.totalLatencyMs += totalLatency;
    t.maxLatencyMs = Math.max(t.maxLatencyMs, totalLatency);
    t.usage.inputTokens += accUsage.inputTokens;
    t.usage.cachedInputTokens += accUsage.cachedInputTokens;
    t.usage.outputTokens += accUsage.outputTokens;
    t.usage.reasoningOutputTokens += accUsage.reasoningOutputTokens;

    if (result.ok && result.value) {
      t.succeededTurns += 1;
      this.privateNotes = result.value.privateNotes;
      return toEngineDecision(result.value, this.noRadio);
    }

    t.fallbackTurns += 1;
    t.errors.push({
      round: observation.round,
      tick: observation.tick,
      error: result.error ?? "unknown codex error",
    });

    // Safe deterministic fallback: explore nearest unmapped sector or move toward BASE
    return {
      plan: [{ verb: "explore", target: "C3" }],
      reasoningSummary: `codex_fallback:${(result.error ?? "error").slice(0, 140)}`,
    };
  }
}
