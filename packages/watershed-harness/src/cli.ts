#!/usr/bin/env bun
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { WatershedConfig } from "../../watershed-engine/src/types.ts";
import { DEFAULT_LUNA_MODEL, type ReasoningEffort } from "../../harness/src/codex-client.ts";
import { runWatershedBatch, runWatershedEpisode } from "./runner.ts";

function parseArgs(argv: string[]): { command: string; flags: Record<string, string> } {
  const command = argv[0] && !argv[0].startsWith("--") ? argv[0] : "episode";
  const start = argv[0] && !argv[0].startsWith("--") ? 1 : 0;
  const flags: Record<string, string> = {};
  for (let i = start; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = "true";
    }
  }
  return { command, flags };
}

const parseJson = <T>(raw: string | undefined): T | undefined =>
  raw && raw.trim() ? (JSON.parse(raw) as T) : undefined;

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const common = {
    policy: flags.policy ?? "luna",
    condition: flags.condition ?? "standard",
    configOverrides: parseJson<Partial<WatershedConfig>>(flags["config-json"]),
    model: flags.model ?? DEFAULT_LUNA_MODEL,
    reasoningEffort: (flags["reasoning-effort"] ?? flags.effort ?? "medium") as ReasoningEffort,
    timeoutMs: Number(flags["timeout-ms"] ?? 120_000),
    maxRetries: Number(flags["max-retries"] ?? 3),
    transientRetries: Number(flags["transient-retries"] ?? 2),
  };

  if (command === "episode") {
    const out = await runWatershedEpisode({
      ...common,
      seed: Number(flags.seed ?? 1),
      runId: flags["run-id"],
      traceOutPath: flags["trace-out"],
      reportOutPath: flags["report-out"],
    });
    console.log(
      JSON.stringify(
        {
          runId: out.runId,
          seed: out.seed,
          policy: out.policy,
          condition: out.condition,
          model: out.model,
          wallClockMs: out.wallClockMs,
          totalScore: out.metrics.totalScore,
          orsReferenceScore: out.metrics.orsReferenceScore,
          orsPct: out.metrics.orsPct,
          onlineBeaconsFinal: out.metrics.onlineBeaconsFinal,
          uniqueBeaconsActivated: out.metrics.uniqueBeaconsActivated,
          invalidActionCount: out.metrics.invalidActionCount,
          invariantsPassed: out.invariants.passed,
          diagnostics: out.metrics.diagnostics,
          harnessTelemetry: {
            totalCodexTurns: out.harnessTelemetry.totalCodexTurns,
            totalFallbackTurns: out.harnessTelemetry.totalFallbackTurns,
            meanLatencyMs: out.harnessTelemetry.meanLatencyMs,
            maxPromptChars: out.harnessTelemetry.maxPromptChars,
            usage: out.harnessTelemetry.usage,
          },
        },
        null,
        2,
      ),
    );
    if (!out.invariants.passed) {
      console.error("INVARIANT VIOLATIONS:", out.invariants.violations.slice(0, 5));
      process.exit(1);
    }
    return;
  }

  if (command === "batch") {
    const seeds = flags.seeds
      ? flags.seeds.split(",").map((s) => Number(s.trim()))
      : Array.from({ length: Number(flags["num-seeds"] ?? 5) }, (_, i) => Number(flags["seed-start"] ?? 1) + i);
    const summary = await runWatershedBatch({
      ...common,
      seeds,
      traceDir: flags["trace-dir"],
    });
    if (flags["report-out"]) {
      await mkdir(dirname(flags["report-out"]), { recursive: true });
      await writeFile(flags["report-out"], JSON.stringify(summary, null, 2), "utf-8");
    }
    console.log(
      JSON.stringify(
        {
          policy: summary.policy,
          condition: summary.condition,
          seeds: summary.seeds,
          allInvariantsPassed: summary.allInvariantsPassed,
          orsPct: summary.aggregate.orsPct,
          totalScore: summary.aggregate.totalScore,
        },
        null,
        2,
      ),
    );
    if (!summary.allInvariantsPassed) process.exit(1);
    return;
  }

  console.error(`Unknown command '${command}'. Use 'episode' or 'batch'.`);
  process.exit(2);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
