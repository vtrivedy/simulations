import { describe, expect, test } from "bun:test";
import {
  CodexJsonClient,
  DEFAULT_LUNA_MODEL,
  extractJsonCandidate,
  parseCodexEvents,
} from "./codex-client.ts";
import { summarizeMetric, summarizeMetricMap } from "./stats.ts";

describe("codex-client", () => {
  test("extractJsonCandidate handles clean JSON, fences, and surrounding prose", () => {
    expect(extractJsonCandidate('{"a":1}')).toBe('{"a":1}');
    expect(extractJsonCandidate('```json\n{"a": 2}\n```')).toBe('{"a": 2}');
    expect(extractJsonCandidate('Here you go: {"a": 3} thanks')).toBe('{"a": 3}');
  });

  test("parseCodexEvents extracts token usage and agent message", () => {
    const stdout = [
      JSON.stringify({ type: "thread.started", thread_id: "t1" }),
      JSON.stringify({
        type: "item.completed",
        item: { id: "i0", type: "agent_message", text: '{"ok":true}' },
      }),
      JSON.stringify({
        type: "turn.completed",
        usage: {
          input_tokens: 1000,
          cached_input_tokens: 500,
          output_tokens: 40,
          reasoning_output_tokens: 10,
        },
      }),
    ].join("\n");

    const parsed = parseCodexEvents(stdout);
    expect(parsed.lastAgentMessage).toBe('{"ok":true}');
    expect(parsed.usage).toEqual({
      inputTokens: 1000,
      cachedInputTokens: 500,
      outputTokens: 40,
      reasoningOutputTokens: 10,
    });
    expect(parsed.errors).toEqual([]);
  });

  test("CodexJsonClient retries on malformed output and accumulates usage", async () => {
    let calls = 0;
    const sent: string[] = [];
    const client = new CodexJsonClient({
      model: DEFAULT_LUNA_MODEL,
      maxRetries: 2,
      customRunner: async (request) => {
        sent.push(request.stdinText);
        calls++;
        if (calls === 1) {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              type: "turn.completed",
              usage: { input_tokens: 100, output_tokens: 10 },
            }),
            stderr: "",
            outputText: "not valid json",
            timedOut: false,
          };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            type: "turn.completed",
            usage: { input_tokens: 120, cached_input_tokens: 80, output_tokens: 15 },
          }),
          stderr: "",
          outputText: '{"decision":"bid","mw":25}',
          timedOut: false,
        };
      },
    });

    const res = await client.callStructured<{ decision: string; mw: number }>({
      prompt: "test prompt",
      jsonSchema: { type: "object" },
      validate: (raw) => {
        if (
          raw &&
          typeof raw === "object" &&
          typeof (raw as Record<string, unknown>).decision === "string" &&
          typeof (raw as Record<string, unknown>).mw === "number"
        ) {
          return { ok: true, value: raw as { decision: string; mw: number } };
        }
        return { ok: false, error: "missing decision or mw" };
      },
    });

    expect(res.ok).toBe(true);
    expect(res.attempts).toBe(2);
    expect(sent[0]).toBe("test prompt");
    expect(sent[1]).toContain("[RETRY 2/3]");
    expect(res.acceptedPrompt).toBe(sent[1]);
    expect(res.value).toEqual({ decision: "bid", mw: 25 });
    expect(res.usage.inputTokens).toBe(220);
    expect(res.usage.cachedInputTokens).toBe(80);
    expect(res.usage.outputTokens).toBe(25);
  });

  test("CodexJsonClient fails cleanly after exhausting retries", async () => {
    const client = new CodexJsonClient({
      maxRetries: 1,
      customRunner: async () => ({
        exitCode: 1,
        stdout: "",
        stderr: "rate limited",
        outputText: "",
        timedOut: false,
      }),
    });

    const res = await client.callStructured({
      prompt: "test",
      jsonSchema: { type: "object" },
    });

    expect(res.ok).toBe(false);
    expect(res.attempts).toBe(2);
    expect(res.value).toBeNull();
    expect(res.error).toContain("rate limited");
  });
});

describe("stats", () => {
  test("summarizeMetric computes mean, std, median, and 95% Student-t CI", () => {
    const s = summarizeMetric([10, 12, 14, 16]);
    expect(s.n).toBe(4);
    expect(s.mean).toBeCloseTo(13, 6);
    expect(s.median).toBeCloseTo(13, 6);
    expect(s.min).toBe(10);
    expect(s.max).toBe(16);
    // sample std of [10,12,14,16] = sqrt(20/3) = 2.581988897
    expect(s.std).toBeCloseTo(2.5819889, 5);
    // se = std / 2 = 1.2909944, t_crit(df=3) = 3.182
    expect(s.ci95HalfWidth).toBeCloseTo(3.182 * (Math.sqrt(20 / 3) / 2), 4);
  });

  test("summarizeMetricMap aggregates records by key", () => {
    const map = summarizeMetricMap([
      { score: 10, blackout: 0 },
      { score: 20, blackout: 1 },
    ]);
    expect(map.score?.mean).toBe(15);
    expect(map.blackout?.mean).toBe(0.5);
  });
});
