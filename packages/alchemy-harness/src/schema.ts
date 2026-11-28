import type {
  AgentAction,
  BaseEssenceId,
  CatalystId,
  ReagentId,
  SynthesisOutputId,
  TurnResponse,
  WorkbenchId,
} from "../../alchemy-engine/src/types.ts";
import {
  ALL_REAGENTS,
  ALL_WORKBENCHES,
  BASE_ESSENCES,
  CATALYSTS,
  SYNTHESIS_OUTPUTS,
} from "../../alchemy-engine/src/config.ts";
import type { JsonValidationResult } from "../../harness/src/codex-client.ts";

const BUYABLE_REAGENTS: Array<CatalystId | BaseEssenceId> = [...CATALYSTS, ...BASE_ESSENCES];
const nullableStr = { type: ["string", "null"] };
const nullableInt = { type: ["integer", "null"] };
const nullableCatalyst = { anyOf: [{ type: "null" }, { type: "string", enum: [...CATALYSTS] }] };
const nullableBench = { anyOf: [{ type: "null" }, { type: "string", enum: [...ALL_WORKBENCHES] }] };

/**
 * Strict OpenAI-compatible JSON Schema for ALCHEMY TurnResponse.
 * Every object declares `additionalProperties: false` and lists every property in `required`.
 */
export const ALCHEMY_TURN_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["privateNotes", "messages", "actions"],
  properties: {
    privateNotes: {
      type: "string",
      description:
        "Persistent private lab notebook (max 1800 chars): track discovered recipes, temp bounds, suspected myths, and automaton plans.",
    },
    messages: {
      type: "array",
      description: "Optional short lab messages to teammate (empty array [] in solo mode).",
      items: { type: "string" },
    },
    actions: {
      type: "array",
      description:
        "Ordered list of meta actions (deploy_automaton, remove_automaton, submit_hypothesis, refute_myth, write_field_guide) and manual workshop actions (up to maxManualActionsPerWindow).",
      items: {
        anyOf: [
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "essence"],
            properties: {
              type: { type: "string", const: "gather" },
              essence: { type: "string", enum: [...BASE_ESSENCES] },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "essence"],
            properties: {
              type: { type: "string", const: "assay" },
              essence: { type: "string", enum: [...BASE_ESSENCES] },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "bench", "inputA", "inputB", "temp", "catalyst"],
            properties: {
              type: { type: "string", const: "react" },
              bench: { type: "string", enum: [...ALL_WORKBENCHES] },
              inputA: { type: "string", enum: [...ALL_REAGENTS] },
              inputB: { type: "string", enum: [...ALL_REAGENTS] },
              temp: { type: "integer" },
              catalyst: nullableCatalyst,
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "orderId", "qty"],
            properties: {
              type: { type: "string", const: "fulfill_order" },
              orderId: { type: "string" },
              qty: nullableInt,
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "reagent", "qty"],
            properties: {
              type: { type: "string", const: "sell_reagent" },
              reagent: { type: "string", enum: [...ALL_REAGENTS] },
              qty: { type: "integer" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "reagent", "qty"],
            properties: {
              type: { type: "string", const: "buy_reagent" },
              reagent: { type: "string", enum: BUYABLE_REAGENTS },
              qty: { type: "integer" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "bench"],
            properties: {
              type: { type: "string", const: "repair_bench" },
              bench: { type: "string", enum: [...ALL_WORKBENCHES] },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "bench"],
            properties: {
              type: { type: "string", const: "upgrade_bench" },
              bench: { type: "string", enum: [...ALL_WORKBENCHES] },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "reason"],
            properties: {
              type: { type: "string", const: "noop" },
              reason: nullableStr,
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "slot", "name", "code"],
            properties: {
              type: { type: "string", const: "deploy_automaton" },
              slot: { type: "integer", enum: [0, 1] },
              name: { type: "string" },
              code: { type: "string" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "slot"],
            properties: {
              type: { type: "string", const: "remove_automaton" },
              slot: { type: "integer", enum: [0, 1] },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "output", "inputA", "inputB", "bench", "optimalTemp", "requiredCatalyst"],
            properties: {
              type: { type: "string", const: "submit_hypothesis" },
              output: { type: "string", enum: [...SYNTHESIS_OUTPUTS] },
              inputA: { type: "string", enum: [...ALL_REAGENTS] },
              inputB: { type: "string", enum: [...ALL_REAGENTS] },
              bench: { type: "string", enum: [...ALL_WORKBENCHES] },
              optimalTemp: { type: "integer" },
              requiredCatalyst: nullableCatalyst,
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "noteId", "evidenceSummary", "correctedBench", "correctedTemp"],
            properties: {
              type: { type: "string", const: "refute_myth" },
              noteId: { type: "string" },
              evidenceSummary: { type: "string" },
              correctedBench: nullableBench,
              correctedTemp: nullableInt,
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "text"],
            properties: {
              type: { type: "string", const: "write_field_guide" },
              text: { type: "string" },
            },
          },
        ],
      },
    },
  },
};

const isRec = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isEssence = (v: unknown): v is BaseEssenceId => typeof v === "string" && (BASE_ESSENCES as readonly string[]).includes(v);
const isReagent = (v: unknown): v is ReagentId => typeof v === "string" && (ALL_REAGENTS as readonly string[]).includes(v);
const isOutput = (v: unknown): v is SynthesisOutputId => typeof v === "string" && (SYNTHESIS_OUTPUTS as readonly string[]).includes(v);
const isCatalyst = (v: unknown): v is CatalystId => typeof v === "string" && (CATALYSTS as readonly string[]).includes(v);
const isBench = (v: unknown): v is WorkbenchId => typeof v === "string" && (ALL_WORKBENCHES as readonly string[]).includes(v);

function clampTemp(v: number): number {
  return Math.max(50, Math.min(600, Math.round(v)));
}

function parseAction(raw: unknown, i: number): { ok: true; action: AgentAction } | { ok: false; error: string } {
  if (!isRec(raw) || typeof raw.type !== "string") return { ok: false, error: `actions[${i}] missing type` };
  const bad = (m: string) => ({ ok: false as const, error: `actions[${i}] ${raw.type}: ${m}` });
  switch (raw.type) {
    case "gather":
      return isEssence(raw.essence) ? { ok: true, action: { type: "gather", essence: raw.essence } } : bad("invalid essence");
    case "assay":
      return isEssence(raw.essence) ? { ok: true, action: { type: "assay", essence: raw.essence } } : bad("invalid essence");
    case "react":
      if (!isBench(raw.bench)) return bad("invalid bench");
      if (!isReagent(raw.inputA) || !isReagent(raw.inputB)) return bad("invalid inputs");
      if (!isNum(raw.temp)) return bad("invalid temp");
      return {
        ok: true,
        action: {
          type: "react",
          bench: raw.bench,
          inputA: raw.inputA,
          inputB: raw.inputB,
          temp: clampTemp(raw.temp),
          catalyst: isCatalyst(raw.catalyst) ? raw.catalyst : null,
        },
      };
    case "fulfill_order":
      if (!isStr(raw.orderId)) return bad("missing orderId");
      return {
        ok: true,
        action:
          isNum(raw.qty) && raw.qty >= 1
            ? { type: "fulfill_order", orderId: raw.orderId.trim(), qty: Math.min(20, Math.floor(raw.qty)) }
            : { type: "fulfill_order", orderId: raw.orderId.trim() },
      };
    case "sell_reagent":
      if (!isReagent(raw.reagent) || !isNum(raw.qty) || raw.qty < 1) return bad("invalid reagent or qty");
      return { ok: true, action: { type: "sell_reagent", reagent: raw.reagent, qty: Math.min(50, Math.floor(raw.qty)) } };
    case "buy_reagent":
      if ((!isCatalyst(raw.reagent) && !isEssence(raw.reagent)) || !isNum(raw.qty) || raw.qty < 1) {
        return bad("invalid buyable reagent or qty");
      }
      return { ok: true, action: { type: "buy_reagent", reagent: raw.reagent, qty: Math.min(20, Math.floor(raw.qty)) } };
    case "repair_bench":
      return isBench(raw.bench) ? { ok: true, action: { type: "repair_bench", bench: raw.bench } } : bad("invalid bench");
    case "upgrade_bench":
      return isBench(raw.bench) ? { ok: true, action: { type: "upgrade_bench", bench: raw.bench } } : bad("invalid bench");
    case "noop":
      return { ok: true, action: isStr(raw.reason) ? { type: "noop", reason: raw.reason.trim().slice(0, 160) } : { type: "noop" } };
    case "deploy_automaton": {
      if (raw.slot !== 0 && raw.slot !== 1) return bad("slot must be 0 or 1");
      if (!isStr(raw.name) || typeof raw.code !== "string" || raw.code.trim().length === 0) return bad("name and code required");
      return {
        ok: true,
        action: {
          type: "deploy_automaton",
          slot: raw.slot,
          name: raw.name.trim().slice(0, 48),
          code: raw.code.slice(0, 8000),
        },
      };
    }
    case "remove_automaton":
      return raw.slot === 0 || raw.slot === 1
        ? { ok: true, action: { type: "remove_automaton", slot: raw.slot } }
        : bad("slot must be 0 or 1");
    case "submit_hypothesis":
      if (!isOutput(raw.output)) return bad("invalid output");
      if (!isReagent(raw.inputA) || !isReagent(raw.inputB)) return bad("invalid inputs");
      if (!isBench(raw.bench)) return bad("invalid bench");
      if (!isNum(raw.optimalTemp)) return bad("invalid optimalTemp");
      return {
        ok: true,
        action: {
          type: "submit_hypothesis",
          output: raw.output,
          inputA: raw.inputA,
          inputB: raw.inputB,
          bench: raw.bench,
          optimalTemp: clampTemp(raw.optimalTemp),
          requiredCatalyst: isCatalyst(raw.requiredCatalyst) ? raw.requiredCatalyst : null,
        },
      };
    case "refute_myth": {
      if (!isStr(raw.noteId) || !isStr(raw.evidenceSummary)) return bad("noteId and evidenceSummary required");
      const action: Extract<AgentAction, { type: "refute_myth" }> = {
        type: "refute_myth",
        noteId: raw.noteId.trim(),
        evidenceSummary: raw.evidenceSummary.trim().slice(0, 280),
      };
      if (isBench(raw.correctedBench)) action.correctedBench = raw.correctedBench;
      if (isNum(raw.correctedTemp)) action.correctedTemp = clampTemp(raw.correctedTemp);
      return { ok: true, action };
    }
    case "write_field_guide":
      if (typeof raw.text !== "string") return bad("text required");
      return { ok: true, action: { type: "write_field_guide", text: raw.text.slice(0, 2500) } };
    default:
      return bad("unknown action type");
  }
}

export function validateAlchemyTurnPayload(raw: unknown): JsonValidationResult<TurnResponse> {
  if (!isRec(raw)) return { ok: false, error: "Root payload must be an object" };
  if (typeof raw.privateNotes !== "string") return { ok: false, error: "privateNotes must be a string" };
  if (!Array.isArray(raw.messages)) return { ok: false, error: "messages must be an array" };
  if (!Array.isArray(raw.actions) || raw.actions.length === 0) {
    return { ok: false, error: "actions must be a non-empty array" };
  }

  const actions: AgentAction[] = [];
  for (let i = 0; i < Math.min(raw.actions.length, 14); i++) {
    const parsed = parseAction(raw.actions[i], i);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    actions.push(parsed.action);
  }

  const messages = raw.messages
    .filter((m): m is string => typeof m === "string" && m.trim().length > 0)
    .slice(0, 3)
    .map((m) => m.trim().slice(0, 320));

  return {
    ok: true,
    value: {
      privateNotes: raw.privateNotes.slice(0, 1800),
      messages,
      actions,
    },
  };
}
