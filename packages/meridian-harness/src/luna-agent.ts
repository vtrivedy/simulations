/**
 * GPT-6-Luna Structured Tool-Call Client, JSON Schema, and Strict 3-Epoch Sliding Window
 * (`luna-agent.ts`) for MERIDIAN (`meridian.v1`).
 *
 * Key properties:
 *  - Strict OpenAI/Codex `--output-schema` JSON Schema covering all 10 orthogonal tools.
 *  - Reuses `CodexJsonClient` (isolated per-call CODEX_HOME, zero secret leaks, token & cache telemetry).
 *  - Outer transient backoff retries for 429/5xx/timeouts (zero silent fallbacks).
 *  - Enforces strict 3-epoch sliding conversation window (`W-2, W-1, W`), evicting older epochs
 *    so ONLY `memory.md` (<= 4,000 chars) survives across the 8 forced context rollovers.
 */

import {
  CodexJsonClient,
  DEFAULT_LUNA_MODEL,
  type CodexClientOptions,
  type CodexUsage,
  type JsonValidationResult,
  type ReasoningEffort,
} from '../../harness/src/codex-client.ts';
import {
  FIRM_IDS,
  GOOD_IDS,
  SETTLEMENT_TERMS,
  type FirmId,
} from '../../meridian-engine/src/types.ts';
import { DOC_TOPICS } from './docs-content.ts';
import { MERIDIAN_TOOL_NAMES, type MeridianToolName } from './mcp-server.ts';

export interface ToolCallSpec {
  tool: MeridianToolName;
  args: Record<string, unknown>;
}

export interface MeridianTurnPayload {
  reasoningSummary: string;
  commitTurn2: boolean;
  toolCalls: ToolCallSpec[];
}

export interface EpochWindowEntry {
  epoch: number;
  summaryText: string;
}

export interface MeridianAgentTelemetry {
  agentKey: string;
  turns: number;
  succeededTurns: number;
  fallbackTurns: number;
  totalAttempts: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
  maxPromptChars: number;
  usage: CodexUsage;
  cacheHitRate: number;
  evictedEpochs: number[];
  errors: Array<{ epoch: number; turn: 1 | 2 | 3; error: string }>;
}

export interface MeridianLunaAgentOptions extends CodexClientOptions {
  agentKey: string;
  allowMultiFirmControl?: boolean;
  /** Extra outer exponential backoff retries for transient 429/network/timeout errors. */
  transientRetries?: number;
  /** Sliding conversation window size in epochs (default 3: W-2, W-1, W). */
  slidingWindowEpochs?: number;
}

const nullableStr = { type: ['string', 'null'] };
const nullableInt = { type: ['integer', 'null'] };
const nullableFirmId = { anyOf: [{ type: 'null' }, { type: 'string', enum: [...FIRM_IDS] }] };
const nullableGoodId = { anyOf: [{ type: 'null' }, { type: 'string', enum: [...GOOD_IDS] }] };
const nullableTerms = { anyOf: [{ type: 'null' }, { type: 'string', enum: [...SETTLEMENT_TERMS] }] };

/**
 * Strict OpenAI-compatible JSON Schema for MERIDIAN multi-tool turns.
 * Every object sets `additionalProperties: false` and lists all properties in `required`.
 */
export const MERIDIAN_TURN_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['reasoningSummary', 'commitTurn2', 'toolCalls'],
  properties: {
    reasoningSummary: {
      type: 'string',
      description: 'Concise 1-2 sentence summary of your strategic reasoning this turn (max 280 chars).',
    },
    commitTurn2: {
      type: 'boolean',
      description:
        'Turn 1 only: set true to skip Turn 2 and commit directly to the barrier if you do not need to inspect Sense/Analyze tool outputs before negotiating. Set false when calling read_docs/inspect_state/run_repl/test_bot and you want Turn 2 to act on their outputs. Ignored on Turn 2 and Turn 3.',
    },
    toolCalls: {
      type: 'array',
      description: 'Ordered batch of 0..20 tool calls from the 10 MERIDIAN tools.',
      items: {
        anyOf: [
          {
            type: 'object',
            additionalProperties: false,
            required: ['tool', 'topic'],
            properties: {
              tool: { type: 'string', const: 'read_docs' },
              topic: { type: 'string', enum: [...DOC_TOPICS] },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['tool', 'scope', 'firmId'],
            properties: {
              tool: { type: 'string', const: 'inspect_state' },
              scope: {
                type: 'string',
                enum: ['summary', 'hubs', 'corridors', 'contracts', 'finances', 'books', 'bot', 'all'],
              },
              firmId: nullableFirmId,
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['tool', 'sinceEpoch', 'firmId'],
            properties: {
              tool: { type: 'string', const: 'read_inbox' },
              sinceEpoch: nullableInt,
              firmId: nullableFirmId,
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['tool', 'code', 'firmId'],
            properties: {
              tool: { type: 'string', const: 'run_repl' },
              code: { type: 'string' },
              firmId: nullableFirmId,
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['tool', 'code', 'days', 'firmId'],
            properties: {
              tool: { type: 'string', const: 'test_bot' },
              code: { type: 'string' },
              days: nullableInt,
              firmId: nullableFirmId,
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['tool', 'code', 'changelog', 'firmId'],
            properties: {
              tool: { type: 'string', const: 'deploy_bot' },
              code: { type: 'string' },
              changelog: { type: 'string' },
              firmId: nullableFirmId,
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['tool', 'kind', 'hubId', 'corridorId', 'count', 'deltaCents', 'bidCents', 'firmId'],
            properties: {
              tool: { type: 'string', const: 'capital_action' },
              kind: {
                type: 'string',
                enum: [
                  'upgrade_hub',
                  'lease_corridor',
                  'buy_fleet',
                  'schedule_maintenance',
                  'maintain_fleet',
                  'draw_repay_credit',
                  'bid_liquidation',
                ],
              },
              hubId: nullableStr,
              corridorId: nullableStr,
              count: nullableInt,
              deltaCents: nullableInt,
              bidCents: nullableInt,
              firmId: nullableFirmId,
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['tool', 'to', 'text', 'firmId'],
            properties: {
              tool: { type: 'string', const: 'send_message' },
              to: { type: 'string', enum: [...FIRM_IDS, 'ALL'] },
              text: { type: 'string' },
              firmId: nullableFirmId,
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: [
              'tool',
              'op',
              'buyer',
              'seller',
              'good',
              'qtyPerWeek',
              'unitPriceCents',
              'settlementTerms',
              'durationWeeks',
              'slaPenaltyPct',
              'escrowHoldPct',
              'destHubId',
              'contractId',
              'compensationCents',
              'firmId',
            ],
            properties: {
              tool: { type: 'string', const: 'contract_op' },
              op: { type: 'string', enum: ['propose', 'accept', 'reject', 'cancel', 'settle_dispute'] },
              buyer: nullableFirmId,
              seller: nullableFirmId,
              good: nullableGoodId,
              qtyPerWeek: nullableInt,
              unitPriceCents: nullableInt,
              settlementTerms: nullableTerms,
              durationWeeks: nullableInt,
              slaPenaltyPct: nullableInt,
              escrowHoldPct: nullableInt,
              destHubId: nullableStr,
              contractId: nullableStr,
              compensationCents: nullableInt,
              firmId: nullableFirmId,
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['tool', 'markdown', 'firmId'],
            properties: {
              tool: { type: 'string', const: 'update_memory' },
              markdown: { type: 'string' },
              firmId: nullableFirmId,
            },
          },
        ],
      },
    },
  },
};

const isRec = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function stripNulls(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'tool' || v === null || v === undefined) continue;
    out[k] = v;
  }
  return out;
}

export function validateMeridianTurnPayload(raw: unknown): JsonValidationResult<MeridianTurnPayload> {
  if (!isRec(raw)) {
    return { ok: false, error: 'root must be a JSON object' };
  }
  if (typeof raw.reasoningSummary !== 'string') {
    return { ok: false, error: "'reasoningSummary' must be a string" };
  }
  if (raw.commitTurn2 !== undefined && typeof raw.commitTurn2 !== 'boolean') {
    return { ok: false, error: "'commitTurn2' must be a boolean" };
  }
  if (!Array.isArray(raw.toolCalls)) {
    return { ok: false, error: "'toolCalls' must be an array" };
  }

  const toolCalls: ToolCallSpec[] = [];
  const limit = Math.min(raw.toolCalls.length, 32);
  for (let i = 0; i < limit; i++) {
    const item = raw.toolCalls[i];
    if (!isRec(item) || typeof item.tool !== 'string') {
      return { ok: false, error: `toolCalls[${i}] missing string 'tool'` };
    }
    if (!(MERIDIAN_TOOL_NAMES as readonly string[]).includes(item.tool)) {
      return { ok: false, error: `toolCalls[${i}] unknown tool '${item.tool}'` };
    }
    // Support both flat args (matching MERIDIAN_TURN_JSON_SCHEMA) and nested `args` (for convenience in mock tests)
    const args = isRec(item.args) ? stripNulls(item.args) : stripNulls(item);
    toolCalls.push({
      tool: item.tool as MeridianToolName,
      args,
    });
  }

  return {
    ok: true,
    value: {
      reasoningSummary: raw.reasoningSummary.trim().slice(0, 280) || 'Turn complete',
      commitTurn2: Boolean(raw.commitTurn2),
      toolCalls,
    },
  };
}

function emptyUsage(): CodexUsage {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
}

function isTransientError(err: string | undefined): boolean {
  if (!err) return false;
  return /429|rate.?limit|timeout|timed out|ECONNRESET|ETIMEDOUT|502|503|504|temporarily|overload|socket hang up/i.test(
    err
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface TurnCallOutcome {
  ok: boolean;
  payload: MeridianTurnPayload;
  fallback: boolean;
  error: string | null;
  latencyMs: number;
  attempts: number;
  usage: CodexUsage;
  cacheHitRate: number;
}

export class MeridianLunaAgent {
  readonly agentKey: string;
  readonly model: string;
  readonly reasoningEffort: ReasoningEffort;
  readonly slidingWindowEpochs: number;
  private readonly transientRetries: number;
  private readonly client: CodexJsonClient;

  private windowHistory: EpochWindowEntry[] = [];
  private evictedEpochs: number[] = [];
  private telemetry: MeridianAgentTelemetry;

  constructor(options: MeridianLunaAgentOptions) {
    this.agentKey = options.agentKey;
    this.model = options.model ?? DEFAULT_LUNA_MODEL;
    this.reasoningEffort = options.reasoningEffort ?? 'low';
    this.slidingWindowEpochs = Math.max(1, options.slidingWindowEpochs ?? 3);
    this.transientRetries = options.transientRetries ?? 3;
    this.client = new CodexJsonClient({
      ...options,
      model: this.model,
      reasoningEffort: this.reasoningEffort,
      timeoutMs: options.timeoutMs ?? 120_000,
      maxRetries: options.maxRetries ?? 3,
    });
    this.telemetry = this.freshTelemetry();
  }

  private freshTelemetry(): MeridianAgentTelemetry {
    return {
      agentKey: this.agentKey,
      turns: 0,
      succeededTurns: 0,
      fallbackTurns: 0,
      totalAttempts: 0,
      totalLatencyMs: 0,
      maxLatencyMs: 0,
      maxPromptChars: 0,
      usage: emptyUsage(),
      cacheHitRate: 0,
      evictedEpochs: [],
      errors: [],
    };
  }

  reset(): void {
    this.windowHistory = [];
    this.evictedEpochs = [];
    this.telemetry = this.freshTelemetry();
  }

  /**
   * Enforces the strict 3-epoch sliding conversation window (`W-2, W-1, W`):
   * evicts every completed epoch `< currentEpoch - (slidingWindowEpochs - 1)`.
   */
  pruneWindowForEpoch(currentEpoch: number): { windowEpochs: number[]; newlyEvicted: number[] } {
    const minKeep = currentEpoch - (this.slidingWindowEpochs - 1);
    const newlyEvicted: number[] = [];
    const kept: EpochWindowEntry[] = [];
    for (const entry of this.windowHistory) {
      if (entry.epoch < minKeep) {
        newlyEvicted.push(entry.epoch);
        if (!this.evictedEpochs.includes(entry.epoch)) {
          this.evictedEpochs.push(entry.epoch);
        }
      } else {
        kept.push(entry);
      }
    }
    this.windowHistory = kept;
    this.telemetry.evictedEpochs = [...this.evictedEpochs];
    return {
      windowEpochs: [...this.windowHistory.map((e) => e.epoch), currentEpoch],
      newlyEvicted,
    };
  }

  recordCompletedEpoch(epoch: number, summaryText: string): void {
    this.windowHistory = this.windowHistory.filter((e) => e.epoch !== epoch);
    this.windowHistory.push({ epoch, summaryText });
    this.windowHistory.sort((a, b) => a.epoch - b.epoch);
  }

  getWindowEntries(): readonly EpochWindowEntry[] {
    return this.windowHistory;
  }

  getEvictedEpochs(): readonly number[] {
    return this.evictedEpochs;
  }

  getTelemetry(): MeridianAgentTelemetry {
    const u = this.telemetry.usage;
    const cacheHitRate =
      u.inputTokens > 0 ? Number(((u.cachedInputTokens / u.inputTokens) * 100).toFixed(2)) : 0;
    return {
      ...this.telemetry,
      usage: { ...u },
      cacheHitRate,
      evictedEpochs: [...this.evictedEpochs],
      errors: [...this.telemetry.errors],
    };
  }

  async executeTurn(prompt: string, meta: { epoch: number; turn: 1 | 2 | 3 }): Promise<TurnCallOutcome> {
    const t = this.telemetry;
    t.turns += 1;
    if (prompt.length > t.maxPromptChars) t.maxPromptChars = prompt.length;

    let result = await this.client.callStructured<MeridianTurnPayload>({
      prompt,
      jsonSchema: MERIDIAN_TURN_JSON_SCHEMA,
      validate: validateMeridianTurnPayload,
    });

    let totalAttempts = result.attempts;
    let totalLatency = result.latencyMs;
    const accUsage: CodexUsage = { ...result.usage };

    for (
      let retry = 0;
      !result.ok && retry < this.transientRetries && isTransientError(result.error);
      retry++
    ) {
      const backoffMs = (retry + 1) * 4_000 + Math.floor(Math.random() * 2_000);
      await sleep(backoffMs);
      result = await this.client.callStructured<MeridianTurnPayload>({
        prompt,
        jsonSchema: MERIDIAN_TURN_JSON_SCHEMA,
        validate: validateMeridianTurnPayload,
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
    t.cacheHitRate =
      t.usage.inputTokens > 0
        ? Number(((t.usage.cachedInputTokens / t.usage.inputTokens) * 100).toFixed(2))
        : 0;

    const turnCacheHitRate =
      accUsage.inputTokens > 0
        ? Number(((accUsage.cachedInputTokens / accUsage.inputTokens) * 100).toFixed(2))
        : 0;

    if (result.ok && result.value) {
      t.succeededTurns += 1;
      return {
        ok: true,
        payload: result.value,
        fallback: false,
        error: null,
        latencyMs: totalLatency,
        attempts: totalAttempts,
        usage: accUsage,
        cacheHitRate: turnCacheHitRate,
      };
    }

    const errMsg = result.error ?? 'unknown codex error';
    t.fallbackTurns += 1;
    t.errors.push({ epoch: meta.epoch, turn: meta.turn, error: errMsg });

    // Explicit non-silent failure fallback (logged in trace & telemetry)
    return {
      ok: false,
      payload: {
        reasoningSummary: `CODEX_FALLBACK: ${errMsg.slice(0, 180)}`,
        commitTurn2: true,
        toolCalls: [],
      },
      fallback: true,
      error: errMsg,
      latencyMs: totalLatency,
      attempts: totalAttempts,
      usage: accUsage,
      cacheHitRate: turnCacheHitRate,
    };
  }
}

export function isFirmIdValue(v: unknown): v is FirmId {
  return typeof v === 'string' && (FIRM_IDS as readonly string[]).includes(v);
}
