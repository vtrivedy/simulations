import { describe, it } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAlchemyGenerationalTransfer, runAlchemyHarnessEpisode } from "./runner.ts";

describe("ALCHEMY harness runner", () => {
  it("runs a scripted systematic_scientist episode and writes alchemy.v1 trace + report", async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "alchemy-harness-test-"));
    try {
      const traceOut = path.join(tmp, "trace.jsonl");
      const reportOut = path.join(tmp, "summary.json");
      const res = await runAlchemyHarnessEpisode({
        seed: 1,
        policy: "systematic_scientist",
        generation: 1,
        traceOut,
        reportOut,
      });

      assert.equal(res.episode.invariants.passed, true);
      assert.ok(res.episode.metrics.alchemyScore > 0);
      assert.equal(res.harnessTelemetry, null);

      const lines = readFileSync(traceOut, "utf8").trim().split("\n");
      assert.ok(lines.length > 20);
      const header = JSON.parse(lines[0]!);
      assert.equal(header.kind, "header");
      assert.equal(header.schemaVersion, "alchemy.v1");

      const report = JSON.parse(readFileSync(reportOut, "utf8"));
      assert.equal(report.invariants.passed, true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("runs Gen 1 -> Gen 2 knowledge transfer cleanly", async () => {
    const { gen1, gen2, delta } = await runAlchemyGenerationalTransfer({
      seed: 2,
      policy: "automated_master",
    });
    assert.equal(gen1.episode.invariants.passed, true);
    assert.equal(gen2.episode.invariants.passed, true);
    assert.equal(delta.seed, 2);
    assert.ok(gen1.episode.metrics.fieldGuideChars > 0);
  });
});
