import { readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_LUNA_MODEL, type ReasoningEffort } from "../../harness/src/codex-client.ts";
import { normalizeAlchemyPolicyName, runAlchemyHarnessEpisode } from "./runner.ts";

function parseArgs(argv: string[]): Record<string, string> {
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[k] = next;
        i++;
      } else {
        flags[k] = "true";
      }
    }
  }
  return flags;
}

async function main(): Promise<void> {
  const flags = parseArgs(process.argv.slice(2));
  const seed = Number(flags.seed ?? "1");
  const policy = normalizeAlchemyPolicyName(flags.policy ?? "automated_master");
  const generation = (Number(flags.generation ?? "1") === 2 ? 2 : 1) as 1 | 2;
  const maxTicks = Number(flags["max-ticks"] ?? "180");
  const multiAgentLab = flags["multi-agent-lab"] === "true";
  const enableMyths = flags["no-myths"] !== "true";
  const model = flags.model ?? DEFAULT_LUNA_MODEL;
  const reasoningEffort = (flags["reasoning-effort"] ?? flags.effort ?? "medium") as ReasoningEffort;
  const priorFieldGuide = flags["prior-guide-file"]
    ? readFileSync(flags["prior-guide-file"], "utf8")
    : undefined;

  const outDir = flags["out-dir"];
  const traceOut =
    flags["trace-out"] ??
    (outDir ? path.join(outDir, `seed_${seed}_${policy}_gen${generation}.jsonl`) : undefined);
  const reportOut = flags["report-out"] ?? (outDir ? path.join(outDir, "summary.json") : undefined);

  const res = await runAlchemyHarnessEpisode({
    seed,
    policy,
    generation,
    priorFieldGuide,
    multiAgentLab,
    enableMyths,
    maxTicks,
    model,
    reasoningEffort,
    traceOut,
    reportOut,
    runId: flags["run-id"],
  });

  console.log(
    JSON.stringify({
      seed,
      policy,
      generation,
      alchemyScore: res.episode.metrics.alchemyScore,
      peakRolling15tValue: res.episode.metrics.peakRolling15tValue,
      lawsVerified: res.episode.metrics.lawsVerified,
      mythsRefuted: res.episode.metrics.mythsRefuted,
      blowoutCount: res.episode.metrics.blowoutCount,
      automatonActionsExecuted: res.episode.metrics.automatonActionsExecuted,
      fieldGuideChars: res.episode.metrics.fieldGuideChars,
      invariantsPassed: res.episode.invariants.passed,
      lunaTurns: res.harnessTelemetry?.totalTurns ?? 0,
      lunaFallbacks: res.harnessTelemetry?.fallbackTurns ?? 0,
    })
  );

  if (!res.episode.invariants.passed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
