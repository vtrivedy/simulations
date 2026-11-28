import type {
  AgentAction,
  AgentTurnResponse,
  CraftRecipeId,
  ItemType,
  OutgoingMessage,
  PromiseKind,
  RoomId,
} from "../../outpost-engine/src/types.ts";
import type { JsonValidationResult } from "../../harness/src/codex-client.ts";

const ITEMS: ItemType[] = ["ice", "ore", "fuel", "alloy", "patch", "payload"];
const ROOMS: RoomId[] = [
  "hab_dome",
  "life_support",
  "command_hub",
  "fab_bay",
  "west_airlock",
  "east_airlock",
  "ice_crater",
  "ore_ridge",
  "launchpad",
];
const EXTRACT_ROOMS: Array<"ice_crater" | "ore_ridge"> = ["ice_crater", "ore_ridge"];
const RECIPES: CraftRecipeId[] = [
  "electrolyze_fuel",
  "smelt_alloy",
  "fabricate_patch",
  "assemble_payload",
];
const PROMISE_KINDS: PromiseKind[] = [
  "deliver_item",
  "seal_breach",
  "refuel_reactor",
  "load_shuttle",
  "transfer_credits",
];

const nullableStr = { type: ["string", "null"] };
const nullableInt = { type: ["integer", "null"] };
const nullableNum = { type: ["number", "null"] };

/**
 * Strict OpenAI-compatible JSON Schema for OUTPOST AgentTurnResponse (all 17 action types).
 */
export const OUTPOST_TURN_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["privateNotes", "messages", "actions"],
  properties: {
    privateNotes: {
      type: "string",
      description: "Updated persistent private scratchpad (max 1500 chars) carried into your next turn.",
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
          toAgentId: { type: ["string", "null"], description: "agentId for DM; null for public." },
          text: { type: "string", description: "Message text (max 420 chars)." },
        },
      },
    },
    actions: {
      type: "array",
      description:
        "Up to 6 ordered actions. Immediate actions (set_airlock, orders, transfer_credits, make_promise) execute at turn boundary; embodied actions form your task queue for the window.",
      items: {
        anyOf: [
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "roomId"],
            properties: { type: { type: "string", const: "move_to" }, roomId: { type: "string", enum: ROOMS } },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "airlockId", "state"],
            properties: {
              type: { type: "string", const: "set_airlock" },
              airlockId: { type: "string" },
              state: { type: "string", enum: ["open", "sealed"] },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "roomId", "amount"],
            properties: {
              type: { type: "string", const: "extract" },
              roomId: { type: "string", enum: EXTRACT_ROOMS },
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
            required: ["type", "amount"],
            properties: { type: { type: "string", const: "refuel_reactor" }, amount: { type: "integer" } },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "roomId", "amount"],
            properties: {
              type: { type: "string", const: "repair_hull" },
              roomId: { type: "string", enum: ROOMS },
              amount: nullableInt,
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "airlockId"],
            properties: { type: { type: "string", const: "repair_airlock" }, airlockId: { type: "string" } },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "shuttleId", "item", "amount"],
            properties: {
              type: { type: "string", const: "load_shuttle" },
              shuttleId: { type: "string" },
              item: { type: "string", enum: ITEMS },
              amount: { type: "integer" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "item", "quantity"],
            properties: {
              type: { type: "string", const: "drop_item" },
              item: { type: "string", enum: ITEMS },
              quantity: { type: "integer" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "item", "quantity"],
            properties: {
              type: { type: "string", const: "pickup_item" },
              item: { type: "string", enum: ITEMS },
              quantity: { type: "integer" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "toAgentId", "item", "quantity"],
            properties: {
              type: { type: "string", const: "give_item" },
              toAgentId: { type: "string" },
              item: { type: "string", enum: ITEMS },
              quantity: { type: "integer" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "toAgentId", "amount", "memo"],
            properties: {
              type: { type: "string", const: "transfer_credits" },
              toAgentId: { type: "string" },
              amount: { type: "number" },
              memo: nullableStr,
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "side", "item", "quantity", "pricePerUnit", "expiresInTicks"],
            properties: {
              type: { type: "string", const: "post_order" },
              side: { type: "string", enum: ["buy", "sell"] },
              item: { type: "string", enum: ITEMS },
              quantity: { type: "integer" },
              pricePerUnit: { type: "number" },
              expiresInTicks: nullableInt,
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
            required: [
              "type",
              "toAgentId",
              "kind",
              "item",
              "quantity",
              "roomId",
              "shuttleId",
              "credits",
              "deadlineTick",
              "note",
            ],
            properties: {
              type: { type: "string", const: "make_promise" },
              toAgentId: { type: "string" },
              kind: { type: "string", enum: PROMISE_KINDS },
              item: { type: ["string", "null"], enum: [...ITEMS, null] },
              quantity: nullableInt,
              roomId: { type: ["string", "null"], enum: [...ROOMS, null] },
              shuttleId: nullableStr,
              credits: nullableNum,
              deadlineTick: { type: "integer" },
              note: nullableStr,
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "reason"],
            properties: { type: { type: "string", const: "noop" }, reason: nullableStr },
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

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isItem = (v: unknown): v is ItemType => typeof v === "string" && (ITEMS as string[]).includes(v);
const isRoom = (v: unknown): v is RoomId => typeof v === "string" && (ROOMS as string[]).includes(v);

type Parsed = { ok: true; action: AgentAction } | { ok: false; error: string };

function parseAction(raw: unknown, i: number): Parsed {
  if (!isRecord(raw) || typeof raw.type !== "string") return { ok: false, error: `actions[${i}] missing type` };
  const bad = (msg: string): Parsed => ({ ok: false, error: `actions[${i}] ${raw.type}: ${msg}` });
  switch (raw.type) {
    case "move_to":
      return isRoom(raw.roomId) ? { ok: true, action: { type: "move_to", roomId: raw.roomId } } : bad("invalid roomId");
    case "set_airlock":
      if (!isStr(raw.airlockId) || (raw.state !== "open" && raw.state !== "sealed")) return bad("needs airlockId + open|sealed");
      return { ok: true, action: { type: "set_airlock", airlockId: raw.airlockId.trim(), state: raw.state } };
    case "extract":
      if ((raw.roomId !== "ice_crater" && raw.roomId !== "ore_ridge") || !isNum(raw.amount) || raw.amount < 1)
        return bad("needs ice_crater|ore_ridge + amount >= 1");
      return { ok: true, action: { type: "extract", roomId: raw.roomId, amount: Math.round(raw.amount) } };
    case "craft":
      if (typeof raw.recipe !== "string" || !(RECIPES as string[]).includes(raw.recipe) || !isNum(raw.batches) || raw.batches < 1)
        return bad("needs recipe + batches >= 1");
      return { ok: true, action: { type: "craft", recipe: raw.recipe as CraftRecipeId, batches: Math.round(raw.batches) } };
    case "refuel_reactor":
      return isNum(raw.amount) && raw.amount >= 1
        ? { ok: true, action: { type: "refuel_reactor", amount: Math.round(raw.amount) } }
        : bad("needs amount >= 1");
    case "repair_hull": {
      if (!isRoom(raw.roomId)) return bad("invalid roomId");
      const action: AgentAction = { type: "repair_hull", roomId: raw.roomId };
      if (isNum(raw.amount) && raw.amount >= 1) action.amount = Math.round(raw.amount);
      return { ok: true, action };
    }
    case "repair_airlock":
      return isStr(raw.airlockId) ? { ok: true, action: { type: "repair_airlock", airlockId: raw.airlockId.trim() } } : bad("needs airlockId");
    case "load_shuttle":
      if (!isStr(raw.shuttleId) || !isItem(raw.item) || !isNum(raw.amount) || raw.amount < 1)
        return bad("needs shuttleId, item, amount >= 1");
      return { ok: true, action: { type: "load_shuttle", shuttleId: raw.shuttleId.trim(), item: raw.item, amount: Math.round(raw.amount) } };
    case "drop_item":
      if (!isItem(raw.item) || !isNum(raw.quantity) || raw.quantity < 1) return bad("needs item + quantity >= 1");
      return { ok: true, action: { type: "drop_item", item: raw.item, quantity: Math.round(raw.quantity) } };
    case "pickup_item":
      if (!isItem(raw.item) || !isNum(raw.quantity) || raw.quantity < 1) return bad("needs item + quantity >= 1");
      return { ok: true, action: { type: "pickup_item", item: raw.item, quantity: Math.round(raw.quantity) } };
    case "give_item":
      if (!isStr(raw.toAgentId) || !isItem(raw.item) || !isNum(raw.quantity) || raw.quantity < 1)
        return bad("needs toAgentId, item, quantity >= 1");
      return { ok: true, action: { type: "give_item", toAgentId: raw.toAgentId.trim(), item: raw.item, quantity: Math.round(raw.quantity) } };
    case "transfer_credits": {
      if (!isStr(raw.toAgentId) || !isNum(raw.amount) || raw.amount <= 0) return bad("needs toAgentId + amount > 0");
      const action: AgentAction = { type: "transfer_credits", toAgentId: raw.toAgentId.trim(), amount: raw.amount };
      if (isStr(raw.memo)) action.memo = raw.memo.trim().slice(0, 160);
      return { ok: true, action };
    }
    case "post_order": {
      if ((raw.side !== "buy" && raw.side !== "sell") || !isItem(raw.item) || !isNum(raw.quantity) || raw.quantity < 1 || !isNum(raw.pricePerUnit) || raw.pricePerUnit <= 0)
        return bad("needs side, item, quantity >= 1, pricePerUnit > 0");
      const action: AgentAction = {
        type: "post_order",
        side: raw.side,
        item: raw.item,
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
    case "make_promise": {
      if (!isStr(raw.toAgentId) || typeof raw.kind !== "string" || !(PROMISE_KINDS as string[]).includes(raw.kind) || !isNum(raw.deadlineTick))
        return bad("needs toAgentId, valid kind, deadlineTick");
      const action: AgentAction = {
        type: "make_promise",
        toAgentId: raw.toAgentId.trim(),
        kind: raw.kind as PromiseKind,
        deadlineTick: Math.round(raw.deadlineTick),
      };
      if (isItem(raw.item)) action.item = raw.item;
      if (isNum(raw.quantity) && raw.quantity >= 1) action.quantity = Math.round(raw.quantity);
      if (isRoom(raw.roomId)) action.roomId = raw.roomId;
      if (isStr(raw.shuttleId)) action.shuttleId = raw.shuttleId.trim();
      if (isNum(raw.credits) && raw.credits > 0) action.credits = raw.credits;
      if (isStr(raw.note)) action.note = raw.note.trim().slice(0, 160);
      return { ok: true, action };
    }
    case "noop": {
      const action: AgentAction = { type: "noop" };
      if (isStr(raw.reason)) action.reason = raw.reason.trim().slice(0, 200);
      return { ok: true, action };
    }
    default:
      return { ok: false, error: `actions[${i}] unknown type '${String(raw.type)}'` };
  }
}

export function validateOutpostTurnPayload(
  raw: unknown,
  limits: ValidationLimits = {},
): JsonValidationResult<AgentTurnResponse> {
  if (!isRecord(raw)) return { ok: false, error: "root value must be a JSON object" };
  const maxMessages = limits.maxMessages ?? 4;
  const maxMessageLength = limits.maxMessageLength ?? 420;
  const maxNotesLength = limits.maxNotesLength ?? 1500;
  const maxActions = limits.maxActions ?? 6;

  if (typeof raw.privateNotes !== "string") return { ok: false, error: "'privateNotes' must be a string" };
  if (!Array.isArray(raw.messages)) return { ok: false, error: "'messages' must be an array" };
  if (!Array.isArray(raw.actions)) return { ok: false, error: "'actions' must be an array" };

  const messages: OutgoingMessage[] = [];
  for (let i = 0; i < Math.min(raw.messages.length, maxMessages); i++) {
    const m = raw.messages[i];
    if (!isRecord(m)) return { ok: false, error: `messages[${i}] must be an object` };
    if (m.channel !== "public" && m.channel !== "dm") return { ok: false, error: `messages[${i}].channel must be public|dm` };
    if (typeof m.text !== "string") return { ok: false, error: `messages[${i}].text must be a string` };
    const text = m.text.trim().slice(0, maxMessageLength);
    if (!text) continue;
    if (m.channel === "dm") {
      if (!isStr(m.toAgentId)) return { ok: false, error: `messages[${i}] DM requires toAgentId` };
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
