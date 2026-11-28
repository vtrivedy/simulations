#!/usr/bin/env bun
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { DynamicsConfig, ScenarioType, ScoringMode } from "../../outpost-engine/src/types.ts";
import { DEFAULT_LUNA_MODEL, type ReasoningEffort } from "../../harness/src/codex-client.ts";
import { runBatchEpisodes, runOutpostEpisode, type PolicySpecName } from "./runner.ts";

function parseArgs(argv: string[]): { command: string; flags: Record<string, string> } {
  const command = argv[0] ?? "episode";
  const flags: Record<string, string> = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[key] = next;
      i++;
    } else flags[key] = "true";
  }
  return { command, flags };
}

const parseJson = <T>(raw: string | undefined): T | undefined => (raw && raw.trim() ? (JSON.parse(raw) as T) : undefined);

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const common = {
    numAgents: Number(flags.agents ?? 5) as 4 | 5,
    maxTicks: Number(flags["max-ticks"] ?? 180),
    windowTicks: Number(flags["window-ticks"] ?? 15),
    scoringMode: (flags.mode ?? "coop") as ScoringMode,
    scenarioType: (flags.scenario ?? "mixed") as ScenarioType,
    dynamics: parseJson<Partial<DynamicsConfig>>(flags["dynamics-json"]),
    policy: (flags.policy ?? "luna") as PolicySpecName,
    roster: parseJson<Record<string, PolicySpecName>>(flags["roster-json"]),
    model: flags.model ?? DEFAULT_LUNA_MODEL,
    reasoningEffort: (flags["reasoning-effort"] ?? "medium") as ReasoningEffort,
    timeoutMs: Number(flags["timeout-ms"] ?? 90_000),
    maxRetries: Number(flags["max-retries"] ?? 2),
  };

  if (command === "episode") {
    const out = await runOutpostEpisode({
      ...common,
      seed: Number(flags.seed ?? 1),
      runId: flags["run-id"],
      traceOutPath: flags["trace-out"],
      reportOutPath: flags["report-out"],
    });
    const m = out.episode.metrics;
    console.log(
      JSON.stringify(
        {
          runId: out.runId, seed: out.seed, policy: out.policy, model: out.model, wallClockMs: out.wallClockMs,
          survived: m.survived, coopScore: m.coopScore, shuttlesCompleted: m.shuttlesCompleted, tradeCount: m.tradeCount,
          promisesFulfilled: m.totalPromisesFulfilled, betrayals: m.totalBetrayals, invariantsPassed: out.episode.invariants.passed,
          harnessTelemetry: {
            totalCodexTurns: out.harnessTelemetry.totalCodexTurns,
            totalFallbackTurns: out.harnessTelemetry.totalFallbackTurns,
            meanLatencyMs: out.harnessTelemetry.meanLatencyMs,
            usage: out.harnessTelemetry.usage,
          },
        },
        null,
        2,
      ),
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
      : Array.from({ length: Number(flags["num-seeds"] ?? 5) }, (_, i) => Number(flags["seed-start"] ?? 1) + i);
    const summary = await runBatchEpisodes({ ...common, seeds, traceDir: flags["trace-dir"] });
    if (flags["report-out"]) {
      await mkdir(dirname(flags["report-out"]), { recursive: true });
      await writeFile(flags["report-out"], JSON.stringify(summary, null, 2), "utf-8");
    }
    console.log(JSON.stringify({ policy: summary.policy, seeds: summary.seeds, allInvariantsPassed: summary.allInvariantsPassed, aggregate: summary.aggregate }, null, 2));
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
