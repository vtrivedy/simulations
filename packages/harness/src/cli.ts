#!/usr/bin/env bun
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { DynamicsConfig, ScenarioType, ScoringMode } from "../../engine/src/types.ts";
import { DEFAULT_LUNA_MODEL, type ReasoningEffort } from "./codex-client.ts";
import {
  runBatchEpisodes,
  runGridWorksEpisode,
  type PolicySpecName,
} from "./runner.ts";

function parseArgs(argv: string[]): { command: string; flags: Record<string, string> } {
  const command = argv[0] ?? "episode";
  const flags: Record<string, string> = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = "true";
      }
    }
  }
  return { command, flags };
}

function parseJsonFlag<T>(raw: string | undefined): T | undefined {
  if (!raw || !raw.trim()) return undefined;
  return JSON.parse(raw) as T;
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const policy = (flags.policy ?? "luna") as PolicySpecName;
  const model = flags.model ?? DEFAULT_LUNA_MODEL;
  const reasoningEffort = (flags["reasoning-effort"] ?? "low") as ReasoningEffort;
  const scoringMode = (flags.mode ?? "coop") as ScoringMode;
  const scenarioType = (flags.scenario ?? "mixed") as ScenarioType;
  const numRegions = Number(flags.regions ?? 5) as 4 | 5 | 6;
  const maxTicks = Number(flags["max-ticks"] ?? 180);
  const windowTicks = Number(flags["window-ticks"] ?? 15);
  const timeoutMs = Number(flags["timeout-ms"] ?? 90_000);
  const maxRetries = Number(flags["max-retries"] ?? 2);
  const dynamics = parseJsonFlag<Partial<DynamicsConfig>>(flags["dynamics-json"]);
  const roster = parseJsonFlag<Record<string, PolicySpecName>>(flags["roster-json"]);

  if (command === "episode") {
    const seed = Number(flags.seed ?? 42);
    const out = await runGridWorksEpisode({
      seed,
      numRegions,
      maxTicks,
      windowTicks,
      scoringMode,
      scenarioType,
      dynamics,
      policy,
      roster,
      model,
      reasoningEffort,
      timeoutMs,
      maxRetries,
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
          model: out.model,
          wallClockMs: out.wallClockMs,
          survived: out.episode.metrics.survived,
          coopScore: out.episode.metrics.coopScore,
          demandServedPct: out.episode.metrics.demandServedPct,
          tradeCount: out.episode.metrics.tradeCount,
          mutualAidCrewTicks: out.episode.metrics.mutualAidCrewTicks,
          invariantsPassed: out.episode.invariants.passed,
          harnessTelemetry: {
            totalCodexTurns: out.harnessTelemetry.totalCodexTurns,
            totalFallbackTurns: out.harnessTelemetry.totalFallbackTurns,
            meanLatencyMs: out.harnessTelemetry.meanLatencyMs,
            usage: out.harnessTelemetry.usage,
          },
        },
        null,
        2
      )
    );

    if (!out.episode.invariants.passed) {
      console.error("INVARIANT VIOLATIONS:", out.episode.invariants.violations.slice(0, 5));
      process.exit(1);
    }
    return;
  }

  if (command === "batch") {
    const seeds = flags.seeds
      ? flags.seeds.split(",").map((s) => Number(s.trim()))
      : Array.from(
          { length: Number(flags["num-seeds"] ?? 5) },
          (_, i) => Number(flags["seed-start"] ?? 1) + i
        );

    const summary = await runBatchEpisodes({
      seeds,
      numRegions,
      maxTicks,
      windowTicks,
      scoringMode,
      scenarioType,
      dynamics,
      policy,
      roster,
      model,
      reasoningEffort,
      timeoutMs,
      maxRetries,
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
          seeds: summary.seeds,
          allInvariantsPassed: summary.allInvariantsPassed,
          aggregate: summary.aggregate,
        },
        null,
        2
      )
    );

    if (!summary.allInvariantsPassed) {
      process.exit(1);
    }
    return;
  }

  console.error(`Unknown command '${command}'. Use 'episode' or 'batch'.`);
  process.exit(2);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
