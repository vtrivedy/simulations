import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBatchEpisodes, runGridWorksEpisode } from "./runner.ts";

describe("gridworks harness episode & batch runner", () => {
  test("runs scripted coop baseline episode with exact invariants and canonical JSONL trace", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gw-harness-test-"));
    try {
      const tracePath = join(dir, "trace.jsonl");
      const reportPath = join(dir, "report.json");
      const out = await runGridWorksEpisode({
        seed: 42,
        policy: "coop",
        scoringMode: "coop",
        scenarioType: "mixed",
        maxTicks: 45,
        windowTicks: 15,
        traceOutPath: tracePath,
        reportOutPath: reportPath,
      });

      expect(out.episode.invariants.passed).toBe(true);
      expect(out.episode.metrics.ticksElapsed).toBeGreaterThan(0);

      const lines = (await readFile(tracePath, "utf-8")).trim().split("\n");
      const first = JSON.parse(lines[0]!) as { kind: string; schemaVersion: string };
      const last = JSON.parse(lines[lines.length - 1]!) as { kind: string };
      expect(first.kind).toBe("header");
      expect(first.schemaVersion).toBe("gridworks.v1");
      expect(last.kind).toBe("summary");

      const report = JSON.parse(await readFile(reportPath, "utf-8")) as { invariants: { passed: boolean } };
      expect(report.invariants.passed).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("runs 5 parallel mocked Luna agents concurrently across decision windows with notes & comms", async () => {
    let activeCalls = 0;
    let peakConcurrency = 0;

    const out = await runGridWorksEpisode({
      seed: 7,
      policy: "luna",
      scoringMode: "arena",
      scenarioType: "mixed",
      numRegions: 5,
      maxTicks: 30,
      windowTicks: 15,
      dynamics: { shockIntensity: 0 },
      customCodexRunner: async (req) => {
        activeCalls += 1;
        if (activeCalls > peakConcurrency) peakConcurrency = activeCalls;
        await new Promise((r) => setTimeout(r, 15));
        activeCalls -= 1;

        const reply = {
          privateNotes: "Tracking frequency and tie-line loads.",
          messages: [
            { channel: "public", toAgentId: null, text: "Status nominal, open to spot offers." },
          ],
          actions: [{ type: "noop", reason: "mock_hold" }],
        };
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            type: "turn.completed",
            usage: {
              input_tokens: 500,
              cached_input_tokens: 200,
              output_tokens: 50,
              reasoning_output_tokens: 5,
            },
          }),
          stderr: "",
          outputText: JSON.stringify(reply),
          timedOut: false,
        };
      },
    });

    expect(peakConcurrency).toBe(5);
    expect(out.episode.invariants.passed).toBe(true);
    expect(out.harnessTelemetry.totalCodexTurns).toBe(10); // 5 agents * 2 windows
    expect(out.harnessTelemetry.totalFallbackTurns).toBe(0);
    expect(out.harnessTelemetry.usage.inputTokens).toBe(5000);
    expect(out.harnessTelemetry.usage.cachedInputTokens).toBe(2000);
    expect(out.episode.metrics.publicMessageCount).toBe(10);
  });

  test("seat-normalized arena score is exactly 0 for the reference policy and reports Luna vs bot means", async () => {
    const ref = await runGridWorksEpisode({
      seed: 5,
      policy: "coop",
      scoringMode: "arena",
      maxTicks: 30,
      windowTicks: 15,
    });
    expect(ref.seatNormalized?.meanSeatNormalizedScore).toBe(0);
    expect(ref.seatNormalized?.lunaMean).toBeNull();
    expect(ref.seatNormalized?.botMean).toBe(0);

    const mixed = await runGridWorksEpisode({
      seed: 5,
      policy: "coop",
      roster: { west: "luna", central: "luna" },
      scoringMode: "arena",
      maxTicks: 30,
      windowTicks: 15,
      customCodexRunner: async () => ({
        exitCode: 0,
        stdout: "",
        stderr: "",
        outputText: JSON.stringify({ privateNotes: "", messages: [], actions: [{ type: "noop", reason: null }] }),
        timedOut: false,
      }),
    });
    expect(mixed.seatNormalized?.lunaMean).not.toBeNull();
    expect(mixed.seatNormalized?.botMean).not.toBeNull();
    expect(Object.keys(mixed.seatNormalized?.perAgent ?? {})).toHaveLength(5);
  });

  test("supports mixed roster (Luna + scripted bots) and multi-seed batch 95% CIs", async () => {
    const batch = await runBatchEpisodes({
      seeds: [1, 2, 3],
      policy: "strategic",
      roster: { west: "luna" },
      scoringMode: "arena",
      maxTicks: 30,
      windowTicks: 15,
      customCodexRunner: async () => ({
        exitCode: 0,
        stdout: JSON.stringify({
          type: "turn.completed",
          usage: { input_tokens: 100, output_tokens: 20 },
        }),
        stderr: "",
        outputText: JSON.stringify({
          privateNotes: "Competing as west",
          messages: [],
          actions: [{ type: "noop", reason: null }],
        }),
        timedOut: false,
      }),
    });

    expect(batch.allInvariantsPassed).toBe(true);
    expect(batch.runs).toHaveLength(3);
    expect(batch.aggregate.coopScore?.n).toBe(3);
    // Only 1 agent (west) is Luna -> 2 windows per seed = 2 codex turns per seed
    expect(batch.runs[0]?.harnessTelemetry.totalCodexTurns).toBe(2);
  });
});
