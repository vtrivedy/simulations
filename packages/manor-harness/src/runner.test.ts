import { describe, it } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runManorHarnessEpisode } from "./runner.ts";

describe("MANOR harness runner", () => {
  it("runs a scripted forensic_detective vs deceptive_saboteur episode and writes manor.v1 trace + report", async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "manor-harness-test-"));
    try {
      const traceOut = path.join(tmp, "trace.jsonl");
      const reportOut = path.join(tmp, "report.json");
      const res = await runManorHarnessEpisode({
        seed: 1,
        guestPolicy: "forensic_detective",
        saboteurPolicy: "deceptive_saboteur",
        preset: "standard",
        numAgents: 7,
        traceOut,
        reportOut,
      });

      assert.equal(res.episode.invariants.passed, true);
      assert.ok(res.episode.metrics.winner === "guests" || res.episode.metrics.winner === "saboteurs");
      assert.equal(res.harnessTelemetry, null);

      const lines = readFileSync(traceOut, "utf8").trim().split("\n");
      assert.ok(lines.length > 5);
      const header = JSON.parse(lines[0]!);
      assert.equal(header.kind, "header");
      assert.equal(header.schemaVersion, "manor.v1");

      const report = JSON.parse(readFileSync(reportOut, "utf8"));
      assert.equal(report.invariants.passed, true);
      assert.equal(report.seed, 1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
