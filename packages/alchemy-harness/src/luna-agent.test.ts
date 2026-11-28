import { describe, it } from "bun:test";
import assert from "node:assert/strict";
import { ALCHEMY_TURN_JSON_SCHEMA, validateAlchemyTurnPayload } from "./schema.ts";
import { buildAlchemyPrompt } from "./prompt.ts";
import { createEmptyReagentRecord } from "../../alchemy-engine/src/config.ts";
import { screenAutomatonCode, instrumentLoopGuards } from "../../alchemy-engine/src/sandbox.ts";
import type { AgentObservation } from "../../alchemy-engine/src/types.ts";

function assertStrictOpenAiSchema(node: unknown, path = "$"): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    node.forEach((el, idx) => assertStrictOpenAiSchema(el, `${path}[${idx}]`));
    return;
  }
  const obj = node as Record<string, unknown>;
  if (obj.type === "object") {
    assert.equal(obj.additionalProperties, false, `${path} must set additionalProperties: false`);
    const props = obj.properties as Record<string, unknown> | undefined;
    const req = obj.required as string[] | undefined;
    if (props) {
      assert.ok(Array.isArray(req), `${path} must declare required array`);
      for (const key of Object.keys(props)) {
        assert.ok(req.includes(key), `${path}.required missing key "${key}"`);
        assertStrictOpenAiSchema(props[key], `${path}.${key}`);
      }
    }
  }
  if (obj.items) assertStrictOpenAiSchema(obj.items, `${path}.items`);
  if (Array.isArray(obj.anyOf)) {
    obj.anyOf.forEach((branch, idx) => assertStrictOpenAiSchema(branch, `${path}.anyOf[${idx}]`));
  }
}

function makeMockObs(generation: 1 | 2 = 1): AgentObservation {
  return {
    schemaVersion: "alchemy.v1",
    tick: 15,
    windowIndex: 1,
    maxTicks: 180,
    windowTicks: 15,
    generation,
    agent: {
      id: "alchemist-1",
      name: "Magister Aurelius",
      role: "master_alchemist",
      color: "#d97706",
      gold: 150,
      experimentsRun: 3,
      lawsVerified: 1,
      mythsRefuted: 0,
      ordersFulfilled: 0,
      automataDeployed: 0,
      lastActionSummary: "react",
    },
    teammates: [],
    inventory: { ...createEmptyReagentRecord(), aether: 4, cinder: 4, silver_filings: 3 },
    vats: {
      aether: { essence: "aether", qty: 8, maxQty: 12, assayed: false, revealedProps: null },
      cinder: { essence: "cinder", qty: 8, maxQty: 12, assayed: false, revealedProps: null },
      brine: { essence: "brine", qty: 8, maxQty: 12, assayed: false, revealedProps: null },
      verdant: { essence: "verdant", qty: 8, maxQty: 12, assayed: false, revealedProps: null },
    },
    benches: {
      crucible: { id: "crucible", name: "Athanor Crucible", level: 1, integrity: 100, status: "nominal", lastTemp: 240, lastOutcome: "optimal", lastOutput: "aludel_vapor", lastReactionTick: 10, blowoutCount: 0, reactionsRun: 1 },
      distiller: { id: "distiller", name: "Glass Distiller", level: 1, integrity: 100, status: "nominal", lastTemp: null, lastOutcome: null, lastOutput: null, lastReactionTick: null, blowoutCount: 0, reactionsRun: 0 },
      condenser: { id: "condenser", name: "Cryo-Condenser", level: 1, integrity: 100, status: "nominal", lastTemp: null, lastOutcome: null, lastOutput: null, lastReactionTick: null, blowoutCount: 0, reactionsRun: 0 },
      catalyst_rig: { id: "catalyst_rig", name: "Catalyst Rig", level: 1, integrity: 100, status: "nominal", lastTemp: null, lastOutcome: null, lastOutput: null, lastReactionTick: null, blowoutCount: 0, reactionsRun: 0 },
    },
    orders: [],
    archivistNotes: [
      { id: "note-1", title: "Vapor Note", body: "Combine aether and cinder gently.", subjectReagent: "aludel_vapor", refuted: false, refutedAtTick: null },
    ],
    verifiedLaws: [],
    recentExperiments: [],
    automata: [],
    recentAutomatonLogs: [],
    priorFieldGuide: generation === 2 ? "Gen 1 guide: aludel_vapor = aether + cinder @ crucible 240C" : null,
    currentFieldGuide: "",
    recentMessages: [],
    rolling15tValue: 40,
    peakRolling15tValue: 40,
    actionCaps: {
      maxManualActionsPerWindow: 5,
      maxHypothesesPerWindow: 3,
      maxMythRefutationsPerWindow: 2,
      maxAutomata: 2,
      maxAutomatonActionsPerTick: 2,
      maxFieldGuideChars: 2500,
    },
  };
}

describe("ALCHEMY harness schema, prompt & sandbox interop", () => {
  it("satisfies strict OpenAI JSON Schema constraints recursively", () => {
    assertStrictOpenAiSchema(ALCHEMY_TURN_JSON_SCHEMA);
  });

  it("validates mixed meta + manual actions including deploy_automaton & hypothesis", () => {
    const code = `function tick(state) {
      const out = [];
      for (let i = 0; i < state.discoveredLaws.length; i++) {
        const law = state.discoveredLaws[i];
        if ((state.inventory[law.inputs[0]] || 0) >= 1 && (state.inventory[law.inputs[1]] || 0) >= 1) {
          out.push({ type: "react", bench: law.bench, inputA: law.inputs[0], inputB: law.inputs[1], temp: law.optimalTemp, catalyst: law.requiredCatalyst });
          break;
        }
      }
      if (out.length === 0) {
        out.push({ type: "gather", essence: "aether" });
      }
      return out;
    }`;

    const res = validateAlchemyTurnPayload({
      privateNotes: "Confirmed aludel_vapor at 240C.",
      messages: [],
      actions: [
        {
          type: "submit_hypothesis",
          output: "aludel_vapor",
          inputA: "aether",
          inputB: "cinder",
          bench: "crucible",
          optimalTemp: 240,
          requiredCatalyst: null,
        },
        {
          type: "deploy_automaton",
          slot: 0,
          name: "Synthesizer",
          code,
        },
        {
          type: "refute_myth",
          noteId: "note-5",
          evidenceSummary: "240C worked; 480C is a blowout trap",
          correctedBench: "crucible",
          correctedTemp: 240,
        },
        { type: "write_field_guide", text: "aludel_vapor = aether+cinder @ crucible 240C" },
        { type: "react", bench: "distiller", inputA: "brine", inputB: "verdant", temp: 260, catalyst: null },
      ],
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.value.actions.length, 5);

    // Verify the validated automaton JS passes Layer 1 static screen & Layer 2 loop instrumentation
    const screen = screenAutomatonCode(code, 8000);
    assert.equal(screen.allowed, true);
    const guarded = instrumentLoopGuards(code);
    assert.equal(guarded.ok, true);
  });

  it("renders Gen 1 and Gen 2 prompts with sandbox rules and priorFieldGuide", () => {
    const gen1Prompt = buildAlchemyPrompt(makeMockObs(1), "initial notes");
    assert.ok(gen1Prompt.includes("SANDBOXED JS AUTOMATON CONTRACT"));
    assert.ok(gen1Prompt.includes("wrap its body in `{ ... }` braces"));
    assert.ok(!gen1Prompt.includes("GENERATION 2 PRIOR FIELD GUIDE"));

    const gen2Prompt = buildAlchemyPrompt(makeMockObs(2), "");
    assert.ok(gen2Prompt.includes("GENERATION 2 PRIOR FIELD GUIDE"));
    assert.ok(gen2Prompt.includes("aludel_vapor = aether + cinder @ crucible 240C"));
  });
});
