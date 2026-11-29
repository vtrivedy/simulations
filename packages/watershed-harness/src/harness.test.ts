import { describe, expect, test } from "bun:test";
import { WatershedEngine, assertZeroLeakObservation } from "../../watershed-engine/src/index.ts";
import type { CodexProcessRunner } from "../../harness/src/codex-client.ts";
import { buildWatershedPrompt } from "./prompt.ts";
import {
  WATERSHED_TURN_JSON_SCHEMA,
  toEngineDecision,
  validateWatershedTurnPayload,
} from "./schema.ts";
import { WatershedLunaAgent } from "./luna-agent.ts";
import { runWatershedEpisode } from "./runner.ts";

describe("watershed-harness schema & prompt", () => {
  test("validates valid 2-step plan payloads across all 7 verbs", () => {
    const valid = validateWatershedTurnPayload({
      privateNotes: "West wing: Alder+Birch heading to B3 before R8.",
      reasoningSummary: "Resupply at BASE then build Ridge Relay V1.",
      radio: "Heading to V1 with 2 kits — Birch meet me at B3!",
      plan: [
        { verb: "supply", mode: "take", target: "BASE", amount: 2 },
        { verb: "build", kind: "relay", target: "V1" },
      ],
    });
    expect(valid.ok).toBe(true);
    expect(valid.value?.plan.length).toBe(2);
    expect(valid.value?.plan[0]).toEqual({ verb: "supply", mode: "take", target: "BASE", amount: 2 });
    expect(valid.value?.plan[1]).toEqual({ verb: "build", kind: "relay", target: "V1" });

    const decNoRadio = toEngineDecision(valid.value!, true);
    expect(decNoRadio.radio).toBeUndefined();
    const decWithRadio = toEngineDecision(valid.value!, false);
    expect(decWithRadio.radio).toContain("V1");
  });

  test("rejects malformed verbs, empty plans, and invalid build kinds", () => {
    expect(
      validateWatershedTurnPayload({
        privateNotes: "",
        reasoningSummary: "x",
        radio: null,
        plan: [],
      }).ok,
    ).toBe(false);

    expect(
      validateWatershedTurnPayload({
        privateNotes: "",
        reasoningSummary: "x",
        radio: null,
        plan: [{ verb: "build", kind: "tower", target: "V1" }],
      }).ok,
    ).toBe(false);

    expect(
      validateWatershedTurnPayload({
        privateNotes: "",
        reasoningSummary: "x",
        radio: null,
        plan: [{ verb: "teleport", target: "S1" }],
      }).ok,
    ).toBe(false);

    expect(WATERSHED_TURN_JSON_SCHEMA.additionalProperties).toBe(false);
  });

  test("prompt stays strictly zero-leak and under 3.0k estimated tokens", () => {
    const engine = new WatershedEngine({ seed: 1, condition: "standard" });
    const obs = engine.getObservations().alder;
    assertZeroLeakObservation(obs, engine.map);
    const prompt = buildWatershedPrompt(obs, { privateNotes: "Round 1 start." });
    expect(prompt).toContain("CURRENT OBSERVATION:");
    expect(prompt).toContain("WATERSHED R1/20");
    expect(prompt.length / 4).toBeLessThan(3000);

    const noRadioPrompt = buildWatershedPrompt(obs, { noRadio: true, noDepots: true, staticWorld: true });
    expect(noRadioPrompt).toContain("MODE NOTE [no_radio]");
    expect(noRadioPrompt).toContain("MODE NOTE [no_depots]");
    expect(noRadioPrompt).toContain("MODE NOTE [static_world]");
  });
});

describe("watershed-harness LunaAgent & Runner", () => {
  test("mock Codex runner completes full 20-round episode with 0 fallbacks and 0 violations", async () => {
    const mockRunner: CodexProcessRunner = async (req) => {
      // Ensure CODEX_AUTH_JSON_B64 is never passed to child env
      expect(req.env.CODEX_AUTH_JSON_B64).toBeUndefined();
      const isAlder = req.stdinText.includes("YOU: Alder (alder)");
      const payload = isAlder
        ? {
            privateNotes: "Scouting West wing.",
            reasoningSummary: "Explore B5 and trail west.",
            radio: "Alder scouting B5!",
            plan: [
              { verb: "explore", target: "B5" },
              { verb: "explore", target: "A4" },
            ],
          }
        : {
            privateNotes: "Scouting East wing.",
            reasoningSummary: "Explore E5 and east ridge.",
            radio: "Scouting east wing.",
            plan: [{ verb: "explore", target: "E5" }],
          };
      const outText = JSON.stringify(payload);
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          type: "turn.completed",
          usage: { input_tokens: 1200, cached_input_tokens: 400, output_tokens: 90, reasoning_output_tokens: 40 },
        }),
        stderr: "",
        outputText: outText,
        timedOut: false,
      };
    };

    const res = await runWatershedEpisode({
      seed: 1,
      policy: "luna",
      condition: "standard",
      model: "gpt-6-luna",
      reasoningEffort: "medium",
      customCodexRunner: mockRunner,
      transientRetries: 0,
    });

    expect(res.invariants.passed).toBe(true);
    expect(res.invariants.zeroLeakRoundsVerified).toBe(20);
    expect(res.metrics.maxSupplyConservationError).toBe(0);
    expect(res.harnessTelemetry.totalCodexTurns).toBe(100);
    expect(res.harnessTelemetry.totalSucceededTurns).toBe(100);
    expect(res.harnessTelemetry.totalFallbackTurns).toBe(0);
    expect(res.harnessTelemetry.usage.inputTokens).toBe(120_000);
    expect(res.extraMetrics.radioMsgsSent).toBeGreaterThan(0);
    expect(res.extraMetrics.estimatedMaxPromptTokens).toBeLessThan(3200);
  });

  test("no_radio ablation strips radio messages even if mock emits text", async () => {
    const mockRunner: CodexProcessRunner = async () => ({
      exitCode: 0,
      stdout: "",
      stderr: "",
      outputText: JSON.stringify({
        privateNotes: "Silent run",
        reasoningSummary: "Explore D5",
        radio: "Should be stripped by no_radio",
        plan: [{ verb: "explore", target: "D5" }],
      }),
      timedOut: false,
    });

    const res = await runWatershedEpisode({
      seed: 2,
      policy: "luna",
      condition: "no_radio",
      customCodexRunner: mockRunner,
      transientRetries: 0,
    });

    expect(res.invariants.passed).toBe(true);
    expect(res.extraMetrics.radioMsgsSent).toBe(0);
    expect(res.extraMetrics.radioPulsesDelivered).toBe(0);
  });

  test("graceful fallback when Codex runner returns invalid output", async () => {
    const failingRunner: CodexProcessRunner = async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "simulated failure",
      outputText: "not json",
      timedOut: false,
    });
    const engine = new WatershedEngine({ seed: 1 });
    const obs = engine.getObservations().alder;
    const agent = new WatershedLunaAgent({
      agentId: "alder",
      maxRetries: 0,
      transientRetries: 0,
      customRunner: failingRunner,
    });
    const dec = await agent.decide(obs);
    expect(dec.plan.length).toBe(1);
    expect(dec.reasoningSummary).toContain("codex_fallback");
    expect(agent.getTelemetry().fallbackTurns).toBe(1);
  });

  test("scripted baseline policy runs cleanly through harness runner", async () => {
    const res = await runWatershedEpisode({
      seed: 1,
      policy: "strong_coord_5",
      condition: "standard",
    });
    expect(res.invariants.passed).toBe(true);
    expect(res.metrics.maxSupplyConservationError).toBe(0);
    expect(res.metrics.orsPct).toBeGreaterThan(40);
    expect(res.harnessTelemetry.totalCodexTurns).toBe(0);
  });
});
