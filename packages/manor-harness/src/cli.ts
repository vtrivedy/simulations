import { DEFAULT_LUNA_MODEL, type ReasoningEffort } from "../../harness/src/codex-client.ts";
import type { ScenarioPreset } from "../../manor-engine/src/types.ts";
import { normalizeManorPolicyName, runManorHarnessEpisode } from "./runner.ts";

function parseArgs(argv: string[]): { cmd: string; flags: Record<string, string> } {
  const cmd = argv[0] && !argv[0].startsWith("--") ? argv[0] : "episode";
  const start = argv[0] && !argv[0].startsWith("--") ? 1 : 0;
  const flags: Record<string, string> = {};
  for (let i = start; i < argv.length; i++) {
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
  return { cmd, flags };
}

async function main(): Promise<void> {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  if (cmd !== "episode") {
    throw new Error(`Unknown command: ${cmd}. Use: episode`);
  }

  const seed = Number(flags.seed ?? "1");
  const guestPolicy = normalizeManorPolicyName(flags["guest-policy"] ?? flags.guest ?? "forensic_detective");
  const saboteurPolicy = normalizeManorPolicyName(flags["saboteur-policy"] ?? flags.saboteur ?? "deceptive_saboteur");
  const preset = (flags.preset ?? "standard") as ScenarioPreset;
  const numAgents = Number(flags.agents ?? "7") as 5 | 6 | 7;
  const model = flags.model ?? DEFAULT_LUNA_MODEL;
  const reasoningEffort = (flags["reasoning-effort"] ?? flags.effort ?? "medium") as ReasoningEffort;
  const dynamics = flags["dynamics-json"] ? JSON.parse(flags["dynamics-json"]) : undefined;

  const res = await runManorHarnessEpisode({
    seed,
    guestPolicy,
    saboteurPolicy,
    preset,
    numAgents,
    dynamics,
    model,
    reasoningEffort,
    traceOut: flags["trace-out"],
    reportOut: flags["report-out"],
    runId: flags["run-id"],
  });

  console.log(
    JSON.stringify({
      runId: res.episode.runId,
      seed,
      preset,
      guestPolicy,
      saboteurPolicy,
      winner: res.episode.metrics.winner,
      winReason: res.episode.metrics.winReason,
      roamTicksElapsed: res.episode.metrics.roamTicksElapsed,
      meetingsHeld: res.episode.metrics.meetingsHeld,
      guestBrier: res.episode.metrics.guestSuspicionBrierScore,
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
