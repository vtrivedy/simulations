import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBatchEpisodes, runHarborEpisode } from "./runner.ts";

const noopRunner = (usage = { input_tokens: 500, cached_input_tokens: 200, output_tokens: 50, reasoning_output_tokens: 5 }) =>
  async () => ({
    exitCode: 0,
    stdout: JSON.stringify({ type: "turn.completed", usage }),
    stderr: "",
    outputText: JSON.stringify({
      privateNotes: "holding",
      messages: [{ channel: "public", toAgentId: null, text: "Harbor quiet, trading fish." }],
      actions: [{ type: "noop", reason: "mock_hold" }],
    }),
    timedOut: false,
  });

describe("harbor harness runner", () => {
  test("scripted sustainable_coop episode: invariants pass and trace is canonical harbor.v1 JSONL", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hb-harness-"));
    try {
      const tracePath = join(dir, "trace.jsonl");
      const reportPath = join(dir, "report.json");
      const out = await runHarborEpisode({
        seed: 3, policy: "sustainable_coop", maxTicks: 45, traceOutPath: tracePath, reportOutPath: reportPath,
      });
      expect(out.episode.invariants.passed).toBe(true);
      const lines = (await readFile(tracePath, "utf-8")).trim().split("\n");
      expect(JSON.parse(lines[0]!)).toMatchObject({ kind: "header", schemaVersion: "harbor.v1" });
      expect(JSON.parse(lines[lines.length - 1]!).kind).toBe("summary");
      const report = JSON.parse(await readFile(reportPath, "utf-8"));
      expect(report.invariants.passed).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("5 mocked Luna captains think concurrently each window with telemetry + comms", async () => {
    let active = 0;
    let peak = 0;
    const base = noopRunner();
    const out = await runHarborEpisode({
      seed: 4, policy: "luna", maxTicks: 30, windowTicks: 15,
      customCodexRunner: async (req) => {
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
    expect(out.harnessTelemetry.usage.inputTokens).toBe(5000);
    expect(out.episode.metrics.publicMessageCount).toBe(10);
  });

  test("roster by home district mixes Luna with bots; arena adds seat-normalized Luna/bot means", async () => {
    const out = await runHarborEpisode({
      seed: 5, policy: "sustainable_coop", roster: { pinewood: "luna", shoal: "luna" }, scoringMode: "arena",
      maxTicks: 30, customCodexRunner: noopRunner(),
    });
    expect(Object.keys(out.harnessTelemetry.perAgent)).toHaveLength(2);
    expect(out.seatNormalized?.lunaMean).not.toBeNull();
    expect(out.seatNormalized?.botMean).not.toBeNull();
    expect(out.extraMetrics.seatNormLuna).toBeDefined();
    expect(Object.keys(out.seatNormalized?.perAgent ?? {})).toHaveLength(5);
  });

  test("reference policy has exactly zero seat-normalized delta", async () => {
    const out = await runHarborEpisode({ seed: 6, policy: "sustainable_coop", scoringMode: "arena", maxTicks: 30 });
    expect(out.seatNormalized?.meanSeatNormalizedScore).toBe(0);
    expect(out.seatNormalized?.lunaMean).toBeNull();
  });

  test("multi-seed batch aggregates 95% CIs across scalar metrics", async () => {
    const b = await runBatchEpisodes({ seeds: [1, 2, 3], policy: "greedy", maxTicks: 45 });
    expect(b.allInvariantsPassed).toBe(true);
    expect(b.aggregate.coopScore?.n).toBe(3);
    expect(b.aggregate.survived?.n).toBe(3);
  });
});
