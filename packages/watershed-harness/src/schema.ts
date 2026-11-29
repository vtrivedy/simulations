import type {
  AgentTurnDecision,
  BuildKind,
  PlanStep,
  SupplyMode,
} from "../../watershed-engine/src/types.ts";
import type { JsonValidationResult } from "../../harness/src/codex-client.ts";

export interface WatershedTurnPayload {
  privateNotes: string;
  reasoningSummary: string;
  radio: string | null;
  plan: PlanStep[];
}

const BUILD_KINDS: BuildKind[] = ["relay", "depot", "bridge"];
const SUPPLY_MODES: SupplyMode[] = ["take", "drop"];

/**
 * Strict OpenAI-compatible JSON Schema for WATERSHED round decisions.
 * Every object sets `additionalProperties: false` and lists all properties in `required`.
 */
export const WATERSHED_TURN_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["privateNotes", "reasoningSummary", "radio", "plan"],
  properties: {
    privateNotes: {
      type: "string",
      description: "Updated persistent private expedition notes (max 1000 chars).",
    },
    reasoningSummary: {
      type: "string",
      description: "Concise 1-line plain-English summary of your intent this round (max 240 chars).",
    },
    radio: {
      type: ["string", "null"],
      description: "Optional concise team radio message (max 160 chars), or null if silent / no_radio mode.",
    },
    plan: {
      type: "array",
      minItems: 1,
      maxItems: 2,
      description: "1 or 2 ordered plan steps (step2 executes immediately when step1 completes or blocks).",
      items: {
        anyOf: [
          {
            type: "object",
            additionalProperties: false,
            required: ["verb", "target"],
            properties: {
              verb: { type: "string", const: "explore" },
              target: { type: "string", description: "Sector A1..F6 or coordinate 'x,y'." },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["verb", "target"],
            properties: {
              verb: { type: "string", const: "move" },
              target: { type: "string", description: "Known entity ID (BASE, B#, S#, X#, V#, C#, D#, R#, agentId) or 'x,y'." },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["verb", "target"],
            properties: {
              verb: { type: "string", const: "trail" },
              target: { type: "string", description: "Known entity ID or 'x,y' to walk while paving permanent 1 MP trail." },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["verb", "kind", "target"],
            properties: {
              verb: { type: "string", const: "build" },
              kind: { type: "string", enum: BUILD_KINDS },
              target: { type: "string", description: "For relay/depot: V#, 'here', or 'x,y'. For bridge: crossing ID X#." },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["verb", "target"],
            properties: {
              verb: { type: "string", const: "calibrate" },
              target: { type: "string", description: "Known Beacon ID (B1..B9, S1..S3)." },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["verb", "mode", "target", "amount"],
            properties: {
              verb: { type: "string", const: "supply" },
              mode: { type: "string", enum: SUPPLY_MODES },
              target: { type: "string", description: "BASE, known Depot D#, or known Cache C# (take only)." },
              amount: { type: ["integer", "null"], description: "Optional kit count (1..6) or null for default full take/drop." },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["verb", "target"],
            properties: {
              verb: { type: "string", const: "repair" },
              target: { type: "string", description: "Known jammed Relay R# (2t) or built Bridge X# to brace (3t)." },
            },
          },
        ],
      },
    },
  },
};

const isRec = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function parseTarget(raw: unknown): PlanStep["target"] | null {
  if (typeof raw === "string") {
    const t = raw.trim();
    return t.length > 0 ? t : null;
  }
  if (Array.isArray(raw) && raw.length === 2 && isNum(raw[0]) && isNum(raw[1])) {
    return [Math.round(raw[0]), Math.round(raw[1])];
  }
  if (isRec(raw) && isNum(raw.x) && isNum(raw.y)) {
    return { x: Math.round(raw.x), y: Math.round(raw.y) };
  }
  return null;
}

function parsePlanStep(raw: unknown, idx: number): { ok: true; step: PlanStep } | { ok: false; error: string } {
  if (!isRec(raw) || typeof raw.verb !== "string") {
    return { ok: false, error: `plan[${idx}] missing string verb` };
  }
  const verb = raw.verb.trim().toLowerCase();
  const target = parseTarget(raw.target);

  switch (verb) {
    case "explore":
    case "move":
    case "trail":
    case "calibrate":
    case "repair":
      if (!target) return { ok: false, error: `plan[${idx}] ${verb} requires non-empty target` };
      return { ok: true, step: { verb, target } };
    case "build": {
      const kind = typeof raw.kind === "string" ? raw.kind.trim().toLowerCase() : "";
      if (!(BUILD_KINDS as string[]).includes(kind)) {
        return { ok: false, error: `plan[${idx}] build requires kind in relay|depot|bridge` };
      }
      if (!target) return { ok: false, error: `plan[${idx}] build requires non-empty target` };
      return { ok: true, step: { verb: "build", kind: kind as BuildKind, target } };
    }
    case "supply": {
      const mode = typeof raw.mode === "string" ? raw.mode.trim().toLowerCase() : "";
      if (!(SUPPLY_MODES as string[]).includes(mode)) {
        return { ok: false, error: `plan[${idx}] supply requires mode in take|drop` };
      }
      if (!target) return { ok: false, error: `plan[${idx}] supply requires non-empty target` };
      const step: PlanStep = { verb: "supply", mode: mode as SupplyMode, target };
      if (isNum(raw.amount) && raw.amount > 0) {
        step.amount = Math.max(1, Math.min(6, Math.round(raw.amount)));
      }
      return { ok: true, step };
    }
    default:
      return { ok: false, error: `plan[${idx}] unknown verb '${raw.verb}'` };
  }
}

export function validateWatershedTurnPayload(raw: unknown): JsonValidationResult<WatershedTurnPayload> {
  if (!isRec(raw)) return { ok: false, error: "root must be a JSON object" };
  if (typeof raw.privateNotes !== "string") return { ok: false, error: "'privateNotes' must be a string" };
  if (typeof raw.reasoningSummary !== "string") return { ok: false, error: "'reasoningSummary' must be a string" };
  if (raw.radio !== null && raw.radio !== undefined && typeof raw.radio !== "string") {
    return { ok: false, error: "'radio' must be a string or null" };
  }
  if (!Array.isArray(raw.plan) || raw.plan.length === 0) {
    return { ok: false, error: "'plan' must be a non-empty array of 1..2 steps" };
  }

  const steps: PlanStep[] = [];
  for (let i = 0; i < Math.min(raw.plan.length, 2); i++) {
    const parsed = parsePlanStep(raw.plan[i], i);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    steps.push(parsed.step);
  }

  const radioClean = typeof raw.radio === "string" && raw.radio.trim().length > 0
    ? raw.radio.trim().slice(0, 160)
    : null;

  return {
    ok: true,
    value: {
      privateNotes: raw.privateNotes.slice(0, 1000),
      reasoningSummary: raw.reasoningSummary.trim().slice(0, 240) || "Executing plan",
      radio: radioClean,
      plan: steps,
    },
  };
}

export function toEngineDecision(payload: WatershedTurnPayload, noRadio = false): AgentTurnDecision {
  return {
    plan: payload.plan,
    ...(!noRadio && payload.radio ? { radio: payload.radio } : {}),
    reasoningSummary: payload.reasoningSummary,
  };
}
