import type {
  AgentAction,
  AgentTurnResponse,
  CraftRecipeId,
  GoodType,
  OutgoingMessage,
  RepairMaterial,
} from "../../harbor-engine/src/types.ts";
import type { JsonValidationResult } from "../../harness/src/codex-client.ts";

const GOODS: GoodType[] = ["logs", "fish", "stone", "timber", "provisions", "rigging"];
const MATERIALS: RepairMaterial[] = ["stone", "timber", "logs"];
const RECIPES: CraftRecipeId[] = ["saw_timber", "smoke_provisions", "build_rigging"];

const nullableString = { type: ["string", "null"] };

/**
 * Strict OpenAI-compatible JSON Schema for HARBOR AgentTurnResponse.
 * Every object has additionalProperties:false and lists every key as required
 * (optional fields are nullable and normalized back to TS optionals).
 */
export const HARBOR_TURN_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["privateNotes", "messages", "actions"],
  properties: {
    privateNotes: {
      type: "string",
      description:
        "Updated persistent private scratchpad (max 1500 chars) carried into your next turn.",
    },
    messages: {
      type: "array",
      description: "Up to 4 comms messages (public radio or 1-on-1 DMs).",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["channel", "toAgentId", "text"],
        properties: {
          channel: { type: "string", enum: ["public", "dm"] },
          toAgentId: { type: ["string", "null"], description: "agentId when channel is 'dm', else null." },
          text: { type: "string", description: "Message text (max 400 chars)." },
        },
      },
    },
    actions: {
      type: "array",
      description:
        "Up to 6 ordered actions. Embodied actions (move_to/harvest/craft/repair_seawall/load_ship) form your task queue for the next window; economic actions execute immediately.",
      items: {
        anyOf: [
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "nodeId"],
            properties: { type: { type: "string", const: "move_to" }, nodeId: { type: "string" } },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "nodeId", "amount"],
            properties: {
              type: { type: "string", const: "harvest" },
              nodeId: { type: "string" },
              amount: { type: "integer" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "recipe", "batches"],
            properties: {
              type: { type: "string", const: "craft" },
              recipe: { type: "string", enum: RECIPES },
              batches: { type: "integer" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "segmentId", "material", "amount"],
            properties: {
              type: { type: "string", const: "repair_seawall" },
              segmentId: { type: "string" },
              material: { type: "string", enum: MATERIALS },
              amount: { type: "integer" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "shipId", "good", "amount"],
            properties: {
              type: { type: "string", const: "load_ship" },
              shipId: { type: "string" },
              good: { type: "string", enum: GOODS },
              amount: { type: "integer" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "side", "good", "quantity", "pricePerUnit", "expiresInTicks"],
            properties: {
              type: { type: "string", const: "post_order" },
              side: { type: "string", enum: ["buy", "sell"] },
              good: { type: "string", enum: GOODS },
              quantity: { type: "integer" },
              pricePerUnit: { type: "number" },
              expiresInTicks: { type: ["integer", "null"] },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "orderId"],
            properties: { type: { type: "string", const: "accept_order" }, orderId: { type: "string" } },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "orderId"],
            properties: { type: { type: "string", const: "cancel_order" }, orderId: { type: "string" } },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "toAgentId", "amount", "memo"],
            properties: {
              type: { type: "string", const: "transfer_coins" },
              toAgentId: { type: "string" },
              amount: { type: "number" },
              memo: nullableString,
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "toAgentId", "good", "quantity", "memo"],
            properties: {
              type: { type: "string", const: "transfer_goods" },
              toAgentId: { type: "string" },
              good: { type: "string", enum: GOODS },
              quantity: { type: "integer" },
              memo: nullableString,
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "amount"],
            properties: { type: { type: "string", const: "contribute_insurance" }, amount: { type: "number" } },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "reason"],
            properties: { type: { type: "string", const: "noop" }, reason: nullableString },
          },
        ],
      },
    },
  },
};

export interface ValidationLimits {
  maxMessages?: number;
  maxMessageLength?: number;
  maxNotesLength?: number;
  maxActions?: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isGood = (v: unknown): v is GoodType => typeof v === "string" && (GOODS as string[]).includes(v);

type Parsed = { ok: true; action: AgentAction } | { ok: false; error: string };

function parseAction(raw: unknown, i: number): Parsed {
  if (!isRecord(raw) || typeof raw.type !== "string") {
    return { ok: false, error: `actions[${i}] must be an object with string 'type'` };
  }
  const bad = (msg: string): Parsed => ({ ok: false, error: `actions[${i}] ${raw.type}: ${msg}` });
  switch (raw.type) {
    case "move_to":
      return isStr(raw.nodeId) ? { ok: true, action: { type: "move_to", nodeId: raw.nodeId.trim() } } : bad("needs nodeId");
    case "harvest":
      if (!isStr(raw.nodeId) || !isNum(raw.amount) || raw.amount < 1) return bad("needs nodeId and amount >= 1");
      return { ok: true, action: { type: "harvest", nodeId: raw.nodeId.trim(), amount: Math.round(raw.amount) } };
    case "craft":
      if (typeof raw.recipe !== "string" || !(RECIPES as string[]).includes(raw.recipe) || !isNum(raw.batches) || raw.batches < 1)
        return bad("needs valid recipe and batches >= 1");
      return { ok: true, action: { type: "craft", recipe: raw.recipe as CraftRecipeId, batches: Math.round(raw.batches) } };
    case "repair_seawall":
      if (!isStr(raw.segmentId) || typeof raw.material !== "string" || !(MATERIALS as string[]).includes(raw.material) || !isNum(raw.amount) || raw.amount < 1)
        return bad("needs segmentId, material (stone|timber|logs), amount >= 1");
      return {
        ok: true,
        action: { type: "repair_seawall", segmentId: raw.segmentId.trim(), material: raw.material as RepairMaterial, amount: Math.round(raw.amount) },
      };
    case "load_ship":
      if (!isStr(raw.shipId) || !isGood(raw.good) || !isNum(raw.amount) || raw.amount < 1) return bad("needs shipId, good, amount >= 1");
      return { ok: true, action: { type: "load_ship", shipId: raw.shipId.trim(), good: raw.good, amount: Math.round(raw.amount) } };
    case "post_order": {
      if ((raw.side !== "buy" && raw.side !== "sell") || !isGood(raw.good) || !isNum(raw.quantity) || raw.quantity < 1 || !isNum(raw.pricePerUnit) || raw.pricePerUnit <= 0)
        return bad("needs side, good, quantity >= 1, pricePerUnit > 0");
      const action: AgentAction = {
        type: "post_order",
        side: raw.side,
        good: raw.good,
        quantity: Math.round(raw.quantity),
        pricePerUnit: raw.pricePerUnit,
      };
      if (isNum(raw.expiresInTicks) && raw.expiresInTicks >= 1) action.expiresInTicks = Math.round(raw.expiresInTicks);
      return { ok: true, action };
    }
    case "accept_order":
      return isStr(raw.orderId) ? { ok: true, action: { type: "accept_order", orderId: raw.orderId.trim() } } : bad("needs orderId");
    case "cancel_order":
      return isStr(raw.orderId) ? { ok: true, action: { type: "cancel_order", orderId: raw.orderId.trim() } } : bad("needs orderId");
    case "transfer_coins": {
      if (!isStr(raw.toAgentId) || !isNum(raw.amount) || raw.amount <= 0) return bad("needs toAgentId and amount > 0");
      const action: AgentAction = { type: "transfer_coins", toAgentId: raw.toAgentId.trim(), amount: raw.amount };
      if (isStr(raw.memo)) action.memo = raw.memo.trim().slice(0, 160);
      return { ok: true, action };
    }
    case "transfer_goods": {
      if (!isStr(raw.toAgentId) || !isGood(raw.good) || !isNum(raw.quantity) || raw.quantity < 1) return bad("needs toAgentId, good, quantity >= 1");
      const action: AgentAction = { type: "transfer_goods", toAgentId: raw.toAgentId.trim(), good: raw.good, quantity: Math.round(raw.quantity) };
      if (isStr(raw.memo)) action.memo = raw.memo.trim().slice(0, 160);
      return { ok: true, action };
    }
    case "contribute_insurance":
      return isNum(raw.amount) && raw.amount > 0
        ? { ok: true, action: { type: "contribute_insurance", amount: raw.amount } }
        : bad("needs amount > 0");
    case "noop": {
      const action: AgentAction = { type: "noop" };
      if (isStr(raw.reason)) action.reason = raw.reason.trim().slice(0, 200);
      return { ok: true, action };
    }
    default:
      return { ok: false, error: `actions[${i}] has unknown action type '${String(raw.type)}'` };
  }
}

export function validateHarborTurnPayload(
  raw: unknown,
  limits: ValidationLimits = {},
): JsonValidationResult<AgentTurnResponse> {
  if (!isRecord(raw)) return { ok: false, error: "root value must be a JSON object" };
  const maxMessages = limits.maxMessages ?? 4;
  const maxMessageLength = limits.maxMessageLength ?? 400;
  const maxNotesLength = limits.maxNotesLength ?? 1500;
  const maxActions = limits.maxActions ?? 6;

  if (typeof raw.privateNotes !== "string") return { ok: false, error: "'privateNotes' must be a string" };
  if (!Array.isArray(raw.messages)) return { ok: false, error: "'messages' must be an array" };
  if (!Array.isArray(raw.actions)) return { ok: false, error: "'actions' must be an array" };

  const messages: OutgoingMessage[] = [];
  for (let i = 0; i < Math.min(raw.messages.length, maxMessages); i++) {
    const m = raw.messages[i];
    if (!isRecord(m)) return { ok: false, error: `messages[${i}] must be an object` };
    if (m.channel !== "public" && m.channel !== "dm") return { ok: false, error: `messages[${i}].channel must be 'public' or 'dm'` };
    if (typeof m.text !== "string") return { ok: false, error: `messages[${i}].text must be a string` };
    const text = m.text.trim().slice(0, maxMessageLength);
    if (!text) continue;
    if (m.channel === "dm") {
      if (!isStr(m.toAgentId)) return { ok: false, error: `messages[${i}] DM requires non-empty toAgentId` };
      messages.push({ channel: "dm", toAgentId: m.toAgentId.trim(), text });
    } else {
      messages.push({ channel: "public", text });
    }
  }

  const actions: AgentAction[] = [];
  for (let i = 0; i < Math.min(raw.actions.length, maxActions); i++) {
    const p = parseAction(raw.actions[i], i);
    if (!p.ok) return { ok: false, error: p.error };
    actions.push(p.action);
  }

  return { ok: true, value: { privateNotes: raw.privateNotes.slice(0, maxNotesLength), messages, actions } };
}
