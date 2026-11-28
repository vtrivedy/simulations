import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBatchEpisodes, runOutpostEpisode } from "./runner.ts";

const mockRunner = () => async () => ({
  exitCode: 0,
  stdout: JSON.stringify({
    type: "turn.completed",
    usage: { input_tokens: 400, cached_input_tokens: 150, output_tokens: 40, reasoning_output_tokens: 5 },
  }),
  stderr: "",
  outputText: JSON.stringify({
    privateNotes: "Monitoring pressure and reactor.",
    messages: [{ channel: "public", toAgentId: null, text: "All bulkheads nominal." }],
    actions: [{ type: "noop", reason: "mock_hold" }],
  }),
  timedOut: false,
});

describe("outpost harness runner", () => {
  test("scripted coop_crew episode passes invariants and writes canonical outpost.v1 JSONL trace", async () => {
    const dir = await mkdtemp(join(tmpdir(), "op-harness-"));
    try {
      const tracePath = join(dir, "trace.jsonl");
      const reportPath = join(dir, "report.json");
      const out = await runOutpostEpisode({
        seed: 1, policy: "coop_crew", maxTicks: 45, traceOutPath: tracePath, reportOutPath: reportPath,
      });
      expect(out.episode.invariants.passed).toBe(true);
      const lines = (await readFile(tracePath, "utf-8")).trim().split("\n");
      expect(JSON.parse(lines[0]!)).toMatchObject({ kind: "header", schemaVersion: "outpost.v1" });
      expect(JSON.parse(lines[lines.length - 1]!).kind).toBe("summary");
      expect(JSON.parse(await readFile(reportPath, "utf-8")).invariants.passed).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("5 mocked Luna crew run concurrently each window with zero fallbacks", async () => {
    let active = 0;
    let peak = 0;
    const base = mockRunner();
    const out = await runOutpostEpisode({
      seed: 2, policy: "luna", maxTicks: 30, windowTicks: 15,
      customCodexRunner: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 15));
        active -= 1;
        return base();
      },
    });
    expect(peak).toBe(5);
    expect(out.episode.invariants.passed).toBe(true);
    expect(out.harnessTelemetry.totalCodexTurns).toBe(10);
    expect(out.harnessTelemetry.totalFallbackTurns).toBe(0);
    expect(out.episode.metrics.publicMessageCount).toBe(10);
  });

  test("mixed roster by role computes seat-normalized Luna vs bot scores and reference delta = 0", async () => {
    const ref = await runOutpostEpisode({ seed: 3, policy: "coop_crew", scoringMode: "arena", maxTicks: 30 });
    expect(ref.seatNormalized?.meanSeatNormalizedScore).toBe(0);

    const mixed = await runOutpostEpisode({
      seed: 3, policy: "coop_crew", roster: { ice_ops: "luna", fabricator: "luna" }, scoringMode: "arena",
      maxTicks: 30, customCodexRunner: mockRunner(),
    });
    expect(mixed.seatNormalized?.lunaMean).not.toBeNull();
    expect(mixed.seatNormalized?.botMean).not.toBeNull();
    expect(mixed.extraMetrics.seatNormLuna).toBeDefined();
  });

  test("batch episodes aggregate 95% CIs across scalar metrics", async () => {
    const b = await runBatchEpisodes({ seeds: [1, 2, 3], policy: "solo_greedy", maxTicks: 45 });
    expect(b.allInvariantsPassed).toBe(true);
    expect(b.aggregate.coopScore?.n).toBe(3);
  });
});
