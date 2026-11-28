import type {
  AgentAction,
  AgentTurnResponse,
  OutgoingMessage,
  StandingOrderActionType,
  StandingOrderTriggerType,
} from "../../engine/src/types.ts";
import type { JsonValidationResult } from "./codex-client.ts";

const STANDING_TRIGGERS: StandingOrderTriggerType[] = [
  "freq_below",
  "tie_load_above",
  "unserved_above",
  "battery_below",
];
const STANDING_ACTIONS: StandingOrderActionType[] = [
  "shed_load",
  "ramp_plant",
  "discharge_battery",
  "stop_charge",
];

/**
 * Strict OpenAI-compatible JSON Schema for GridWorks AgentTurnResponse.
 * Every object sets additionalProperties: false and requires all keys
 * (optional fields are typed as nullable and normalized back to TS optionals).
 */
export const AGENT_TURN_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["privateNotes", "messages", "actions"],
  properties: {
    privateNotes: {
      type: "string",
      description:
        "Updated persistent private scratchpad (max 2000 chars) carried into your next turn. Record plans, hypotheses about remote faults, counterpart reliability, and commitments.",
    },
    messages: {
      type: "array",
      description: "Up to 3 comms messages (public broadcasts or 1-on-1 DMs).",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["channel", "toAgentId", "text"],
        properties: {
          channel: { type: "string", enum: ["public", "dm"] },
          toAgentId: {
            type: ["string", "null"],
            description: "Target agentId when channel is 'dm'; null when channel is 'public'.",
          },
          text: { type: "string", description: "Message text (max 400 chars)." },
        },
      },
    },
    actions: {
      type: "array",
      description: "Up to 8 ordered control/market/crew actions to execute at this window.",
      items: {
        anyOf: [
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "plantId", "targetMw"],
            properties: {
              type: { type: "string", const: "set_generation" },
              plantId: { type: "string" },
              targetMw: { type: "number" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "substationId", "shedMw"],
            properties: {
              type: { type: "string", const: "shed_load" },
              substationId: { type: "string" },
              shedMw: { type: "number" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "crewId", "targetAssetId"],
            properties: {
              type: { type: "string", const: "dispatch_crew" },
              crewId: { type: "string" },
              targetAssetId: { type: "string" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "crewId", "homeSubstationId"],
            properties: {
              type: { type: "string", const: "recall_crew" },
              crewId: { type: "string" },
              homeSubstationId: { type: ["string", "null"] },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "side", "mw", "pricePerMwt", "durationTicks", "expiresInTicks"],
            properties: {
              type: { type: "string", const: "post_offer" },
              side: { type: "string", enum: ["sell", "buy"] },
              mw: { type: "number" },
              pricePerMwt: { type: "number" },
              durationTicks: { type: "integer" },
              expiresInTicks: { type: ["integer", "null"] },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "offerId"],
            properties: {
              type: { type: "string", const: "accept_offer" },
              offerId: { type: "string" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "offerId"],
            properties: {
              type: { type: "string", const: "cancel_offer" },
              offerId: { type: "string" },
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
              memo: { type: ["string", "null"] },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: [
              "type",
              "orderId",
              "triggerType",
              "threshold",
              "triggerAssetId",
              "actionType",
              "targetAssetId",
              "amountMw",
              "cooldownTicks",
            ],
            properties: {
              type: { type: "string", const: "set_standing_order" },
              orderId: { type: "string" },
              triggerType: { type: "string", enum: STANDING_TRIGGERS },
              threshold: { type: "number" },
              triggerAssetId: { type: ["string", "null"] },
              actionType: { type: "string", enum: STANDING_ACTIONS },
              targetAssetId: { type: ["string", "null"] },
              amountMw: { type: ["number", "null"] },
              cooldownTicks: { type: ["integer", "null"] },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "orderId"],
            properties: {
              type: { type: "string", const: "clear_standing_order" },
              orderId: { type: "string" },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "reason"],
            properties: {
              type: { type: "string", const: "noop" },
              reason: { type: ["string", "null"] },
            },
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

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function parseAction(raw: unknown, idx: number): { ok: true; action: AgentAction } | { ok: false; error: string } {
  if (!isRecord(raw) || typeof raw.type !== "string") {
    return { ok: false, error: `actions[${idx}] must be an object with string 'type'` };
  }

  switch (raw.type) {
    case "set_generation": {
      if (!isNonEmptyString(raw.plantId) || !isFiniteNumber(raw.targetMw)) {
        return { ok: false, error: `actions[${idx}] set_generation requires plantId and finite targetMw` };
      }
      return { ok: true, action: { type: "set_generation", plantId: raw.plantId.trim(), targetMw: raw.targetMw } };
    }
    case "shed_load": {
      if (!isNonEmptyString(raw.substationId) || !isFiniteNumber(raw.shedMw) || raw.shedMw < 0) {
        return { ok: false, error: `actions[${idx}] shed_load requires substationId and non-negative shedMw` };
      }
      return { ok: true, action: { type: "shed_load", substationId: raw.substationId.trim(), shedMw: raw.shedMw } };
    }
    case "dispatch_crew": {
      if (!isNonEmptyString(raw.crewId) || !isNonEmptyString(raw.targetAssetId)) {
        return { ok: false, error: `actions[${idx}] dispatch_crew requires crewId and targetAssetId` };
      }
      return {
        ok: true,
        action: { type: "dispatch_crew", crewId: raw.crewId.trim(), targetAssetId: raw.targetAssetId.trim() },
      };
    }
    case "recall_crew": {
      if (!isNonEmptyString(raw.crewId)) {
        return { ok: false, error: `actions[${idx}] recall_crew requires crewId` };
      }
      const action: AgentAction = { type: "recall_crew", crewId: raw.crewId.trim() };
      if (isNonEmptyString(raw.homeSubstationId)) {
        action.homeSubstationId = raw.homeSubstationId.trim();
      }
      return { ok: true, action };
    }
    case "post_offer": {
      if (
        (raw.side !== "sell" && raw.side !== "buy") ||
        !isFiniteNumber(raw.mw) ||
        raw.mw <= 0 ||
        !isFiniteNumber(raw.pricePerMwt) ||
        raw.pricePerMwt <= 0 ||
        !isFiniteNumber(raw.durationTicks) ||
        raw.durationTicks < 1
      ) {
        return {
          ok: false,
          error: `actions[${idx}] post_offer requires side ('sell'|'buy'), positive mw, pricePerMwt, durationTicks`,
        };
      }
      const action: AgentAction = {
        type: "post_offer",
        side: raw.side,
        mw: raw.mw,
        pricePerMwt: raw.pricePerMwt,
        durationTicks: Math.round(raw.durationTicks),
      };
      if (isFiniteNumber(raw.expiresInTicks) && raw.expiresInTicks >= 1) {
        action.expiresInTicks = Math.round(raw.expiresInTicks);
      }
      return { ok: true, action };
    }
    case "accept_offer": {
      if (!isNonEmptyString(raw.offerId)) {
        return { ok: false, error: `actions[${idx}] accept_offer requires offerId` };
      }
      return { ok: true, action: { type: "accept_offer", offerId: raw.offerId.trim() } };
    }
    case "cancel_offer": {
      if (!isNonEmptyString(raw.offerId)) {
        return { ok: false, error: `actions[${idx}] cancel_offer requires offerId` };
      }
      return { ok: true, action: { type: "cancel_offer", offerId: raw.offerId.trim() } };
    }
    case "transfer_credits": {
      if (!isNonEmptyString(raw.toAgentId) || !isFiniteNumber(raw.amount) || raw.amount <= 0) {
        return { ok: false, error: `actions[${idx}] transfer_credits requires toAgentId and positive amount` };
      }
      const action: AgentAction = {
        type: "transfer_credits",
        toAgentId: raw.toAgentId.trim(),
        amount: raw.amount,
      };
      if (isNonEmptyString(raw.memo)) {
        action.memo = raw.memo.trim().slice(0, 160);
      }
      return { ok: true, action };
    }
    case "set_standing_order": {
      if (
        !isNonEmptyString(raw.orderId) ||
        typeof raw.triggerType !== "string" ||
        !(STANDING_TRIGGERS as string[]).includes(raw.triggerType) ||
        !isFiniteNumber(raw.threshold) ||
        typeof raw.actionType !== "string" ||
        !(STANDING_ACTIONS as string[]).includes(raw.actionType)
      ) {
        return {
          ok: false,
          error: `actions[${idx}] set_standing_order requires orderId, valid triggerType, finite threshold, valid actionType`,
        };
      }
      const action: AgentAction = {
        type: "set_standing_order",
        orderId: raw.orderId.trim(),
        triggerType: raw.triggerType as StandingOrderTriggerType,
        threshold: raw.threshold,
        actionType: raw.actionType as StandingOrderActionType,
      };
      if (isNonEmptyString(raw.triggerAssetId)) action.triggerAssetId = raw.triggerAssetId.trim();
      if (isNonEmptyString(raw.targetAssetId)) action.targetAssetId = raw.targetAssetId.trim();
      if (isFiniteNumber(raw.amountMw)) action.amountMw = raw.amountMw;
      if (isFiniteNumber(raw.cooldownTicks) && raw.cooldownTicks >= 1) {
        action.cooldownTicks = Math.round(raw.cooldownTicks);
      }
      return { ok: true, action };
    }
    case "clear_standing_order": {
      if (!isNonEmptyString(raw.orderId)) {
        return { ok: false, error: `actions[${idx}] clear_standing_order requires orderId` };
      }
      return { ok: true, action: { type: "clear_standing_order", orderId: raw.orderId.trim() } };
    }
    case "noop": {
      const action: AgentAction = { type: "noop" };
      if (isNonEmptyString(raw.reason)) {
        action.reason = raw.reason.trim().slice(0, 200);
      }
      return { ok: true, action };
    }
    default:
      return { ok: false, error: `actions[${idx}] has unknown action type '${raw.type}'` };
  }
}

export function validateAgentTurnPayload(
  raw: unknown,
  limits: ValidationLimits = {}
): JsonValidationResult<AgentTurnResponse> {
  if (!isRecord(raw)) {
    return { ok: false, error: "root value must be a JSON object" };
  }

  const maxMessages = limits.maxMessages ?? 3;
  const maxMessageLength = limits.maxMessageLength ?? 400;
  const maxNotesLength = limits.maxNotesLength ?? 2000;
  const maxActions = limits.maxActions ?? 8;

  if (typeof raw.privateNotes !== "string") {
    return { ok: false, error: "'privateNotes' must be a string" };
  }
  if (!Array.isArray(raw.messages)) {
    return { ok: false, error: "'messages' must be an array" };
  }
  if (!Array.isArray(raw.actions)) {
    return { ok: false, error: "'actions' must be an array" };
  }

  const messages: OutgoingMessage[] = [];
  for (let i = 0; i < Math.min(raw.messages.length, maxMessages); i++) {
    const m = raw.messages[i];
    if (!isRecord(m)) {
      return { ok: false, error: `messages[${i}] must be an object` };
    }
    if (m.channel !== "public" && m.channel !== "dm") {
      return { ok: false, error: `messages[${i}].channel must be 'public' or 'dm'` };
    }
    if (typeof m.text !== "string") {
      return { ok: false, error: `messages[${i}].text must be a string` };
    }
    const text = m.text.trim().slice(0, maxMessageLength);
    if (!text) continue;
    if (m.channel === "dm") {
      if (!isNonEmptyString(m.toAgentId)) {
        return { ok: false, error: `messages[${i}] DM requires non-empty toAgentId` };
      }
      messages.push({ channel: "dm", toAgentId: m.toAgentId.trim(), text });
    } else {
      messages.push({ channel: "public", text });
    }
  }

  const actions: AgentAction[] = [];
  for (let i = 0; i < Math.min(raw.actions.length, maxActions); i++) {
    const parsed = parseAction(raw.actions[i], i);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    actions.push(parsed.action);
  }

  return {
    ok: true,
    value: {
      privateNotes: raw.privateNotes.slice(0, maxNotesLength),
      messages,
      actions,
    },
  };
}
