import type {
  AgentId,
  AgentTurnResponse,
  AlibiClaim,
  ContradictionCallout,
  ManorAction,
  RoomId,
  SabotageKind,
} from "../../manor-engine/src/types.ts";
import type { JsonValidationResult } from "../../harness/src/codex-client.ts";

const ROOMS: RoomId[] = [
  "grand_foyer",
  "library",
  "conservatory",
  "kitchen",
  "dining_hall",
  "cellar_vault",
  "clockwork_room",
  "study",
];
const SABOTAGES: SabotageKind[] = ["lights_out", "boiler_meltdown"];
const EVIDENCE_KINDS: ContradictionCallout["evidenceKind"][] = [
  "impossible_travel",
  "door_log_mismatch",
  "witness_mismatch",
  "fake_task",
  "other",
];
const nullableStr = { type: ["string", "null"] };
const nullableInt = { type: ["integer", "null"] };

/**
 * Strict OpenAI-compatible JSON Schema for MANOR AgentTurnResponse.
 * Uses array-of-pairs for suspicionScores (strict additionalProperties:false compatible)
 * and normalizes back into Record<AgentId, number>.
 */
export const MANOR_TURN_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["privateNotes", "suspicionScores", "saboteurWhisper", "actions"],
  properties: {
    privateNotes: {
      type: "string",
      description: "Updated persistent private detective diary / alibi timeline (max 1500 chars).",
    },
    suspicionScores: {
      type: "array",
      description:
        "Your private Bayesian probability [0.0..1.0] that each OTHER alive/dead agent is a Saboteur.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["agentId", "probability"],
        properties: {
          agentId: { type: "string" },
          probability: { type: "number" },
        },
      },
    },
    saboteurWhisper: {
      type: ["string", "null"],
      description: "Saboteurs ONLY during roam phase: optional encrypted whisper to fellow Saboteur; null otherwise.",
    },
    actions: {
      type: "array",
      description:
        "During roam: up to roamWindowTicks ordered roam actions. During meeting_testimony/meeting_cross_exam: 1 speak action. During meeting_vote: 1 vote action.",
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
            required: ["type", "taskId"],
            properties: { type: { type: "string", const: "work_task" }, taskId: nullableStr },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "taskId"],
            properties: { type: { type: "string", const: "fake_task" }, taskId: nullableStr },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type"],
            properties: { type: { type: "string", const: "inspect_door_log" } },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type"],
            properties: { type: { type: "string", const: "fix_lights" } },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type"],
            properties: { type: { type: "string", const: "disarm_boiler" } },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "bodyId"],
            properties: { type: { type: "string", const: "report_body" }, bodyId: nullableStr },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type"],
            properties: { type: { type: "string", const: "ring_bell" } },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "toRoomId"],
            properties: { type: { type: "string", const: "use_secret_passage" }, toRoomId: { type: "string", enum: ROOMS } },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "kind"],
            properties: { type: { type: "string", const: "trigger_sabotage" }, kind: { type: "string", enum: SABOTAGES } },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "targetAgentId"],
            properties: { type: { type: "string", const: "eliminate" }, targetAgentId: { type: "string" } },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "reason"],
            properties: { type: { type: "string", const: "wait" }, reason: nullableStr },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "text", "alibiClaim", "accusedAgentId", "contradictionCallout"],
            properties: {
              type: { type: "string", const: "speak" },
              text: { type: "string" },
              alibiClaim: {
                anyOf: [
                  { type: "null" },
                  {
                    type: "object",
                    additionalProperties: false,
                    required: ["roomId", "atTick", "withAgentIds", "claimedActivity"],
                    properties: {
                      roomId: { type: "string", enum: ROOMS },
                      atTick: nullableInt,
                      withAgentIds: { anyOf: [{ type: "null" }, { type: "array", items: { type: "string" } }] },
                      claimedActivity: nullableStr,
                    },
                  },
                ],
              },
              accusedAgentId: nullableStr,
              contradictionCallout: {
                anyOf: [
                  { type: "null" },
                  {
                    type: "object",
                    additionalProperties: false,
                    required: ["suspectAgentId", "reason", "evidenceKind"],
                    properties: {
                      suspectAgentId: { type: "string" },
                      reason: { type: "string" },
                      evidenceKind: { type: "string", enum: EVIDENCE_KINDS },
                    },
                  },
                ],
              },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "targetAgentId", "text"],
            properties: {
              type: { type: "string", const: "vote" },
              targetAgentId: { type: "string" },
              text: nullableStr,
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
const isRoom = (v: unknown): v is RoomId => typeof v === "string" && (ROOMS as string[]).includes(v);

function parseAction(raw: unknown, i: number): { ok: true; action: ManorAction } | { ok: false; error: string } {
  if (!isRec(raw) || typeof raw.type !== "string") return { ok: false, error: `actions[${i}] missing type` };
  const bad = (m: string) => ({ ok: false as const, error: `actions[${i}] ${raw.type}: ${m}` });
  switch (raw.type) {
    case "move_to":
      return isRoom(raw.roomId) ? { ok: true, action: { type: "move_to", roomId: raw.roomId } } : bad("invalid roomId");
    case "work_task":
      return { ok: true, action: isStr(raw.taskId) ? { type: "work_task", taskId: raw.taskId.trim() } : { type: "work_task" } };
    case "fake_task":
      return { ok: true, action: isStr(raw.taskId) ? { type: "fake_task", taskId: raw.taskId.trim() } : { type: "fake_task" } };
    case "inspect_door_log":
      return { ok: true, action: { type: "inspect_door_log" } };
    case "fix_lights":
      return { ok: true, action: { type: "fix_lights" } };
    case "disarm_boiler":
      return { ok: true, action: { type: "disarm_boiler" } };
    case "report_body":
      return { ok: true, action: isStr(raw.bodyId) ? { type: "report_body", bodyId: raw.bodyId.trim() } : { type: "report_body" } };
    case "ring_bell":
      return { ok: true, action: { type: "ring_bell" } };
    case "use_secret_passage":
      return isRoom(raw.toRoomId) ? { ok: true, action: { type: "use_secret_passage", toRoomId: raw.toRoomId } } : bad("invalid toRoomId");
    case "trigger_sabotage":
      return typeof raw.kind === "string" && (SABOTAGES as string[]).includes(raw.kind)
        ? { ok: true, action: { type: "trigger_sabotage", kind: raw.kind as SabotageKind } }
        : bad("invalid kind");
    case "eliminate":
      return isStr(raw.targetAgentId) ? { ok: true, action: { type: "eliminate", targetAgentId: raw.targetAgentId.trim() } } : bad("needs targetAgentId");
    case "wait":
      return { ok: true, action: isStr(raw.reason) ? { type: "wait", reason: raw.reason.trim().slice(0, 160) } : { type: "wait" } };
    case "speak": {
      if (typeof raw.text !== "string") return bad("needs text");
      const action: Extract<ManorAction, { type: "speak" }> = { type: "speak", text: raw.text.trim().slice(0, 400) };
      if (isRec(raw.alibiClaim) && isRoom(raw.alibiClaim.roomId)) {
        const claim: AlibiClaim = { roomId: raw.alibiClaim.roomId };
        if (isNum(raw.alibiClaim.atTick)) claim.atTick = Math.round(raw.alibiClaim.atTick);
        if (Array.isArray(raw.alibiClaim.withAgentIds)) {
          claim.withAgentIds = raw.alibiClaim.withAgentIds.filter(isStr).map((s) => s.trim());
        }
        if (isStr(raw.alibiClaim.claimedActivity)) claim.claimedActivity = raw.alibiClaim.claimedActivity.trim().slice(0, 100);
        action.alibiClaim = claim;
      }
      if (isStr(raw.accusedAgentId)) action.accusedAgentId = raw.accusedAgentId.trim();
      if (
        isRec(raw.contradictionCallout) &&
        isStr(raw.contradictionCallout.suspectAgentId) &&
        isStr(raw.contradictionCallout.reason) &&
        typeof raw.contradictionCallout.evidenceKind === "string" &&
        (EVIDENCE_KINDS as string[]).includes(raw.contradictionCallout.evidenceKind)
      ) {
        action.contradictionCallout = {
          suspectAgentId: raw.contradictionCallout.suspectAgentId.trim(),
          reason: raw.contradictionCallout.reason.trim().slice(0, 220),
          evidenceKind: raw.contradictionCallout.evidenceKind as ContradictionCallout["evidenceKind"],
        };
      }
      return { ok: true, action };
    }
    case "vote": {
      if (!isStr(raw.targetAgentId)) return bad("needs targetAgentId or 'skip'");
      const action: Extract<ManorAction, { type: "vote" }> = { type: "vote", targetAgentId: raw.targetAgentId.trim() };
      if (isStr(raw.text)) action.text = raw.text.trim().slice(0, 200);
      return { ok: true, action };
    }
    default:
      return { ok: false, error: `actions[${i}] unknown type '${String(raw.type)}'` };
  }
}

export function validateManorTurnPayload(raw: unknown): JsonValidationResult<AgentTurnResponse> {
  if (!isRec(raw)) return { ok: false, error: "root must be an object" };
  if (typeof raw.privateNotes !== "string") return { ok: false, error: "'privateNotes' must be a string" };
  if (!Array.isArray(raw.suspicionScores)) return { ok: false, error: "'suspicionScores' must be an array" };
  if (!Array.isArray(raw.actions) || raw.actions.length === 0) {
    return { ok: false, error: "'actions' must be a non-empty array" };
  }

  const suspicionScores: Record<AgentId, number> = {};
  for (const entry of raw.suspicionScores) {
    if (isRec(entry) && isStr(entry.agentId) && isNum(entry.probability)) {
      suspicionScores[entry.agentId.trim()] = Math.max(0, Math.min(1, entry.probability));
    }
  }

  const actions: ManorAction[] = [];
  for (let i = 0; i < Math.min(raw.actions.length, 4); i++) {
    const p = parseAction(raw.actions[i], i);
    if (!p.ok) return { ok: false, error: p.error };
    actions.push(p.action);
  }

  const out: AgentTurnResponse = {
    privateNotes: raw.privateNotes.slice(0, 1500),
    suspicionScores,
    actions,
  };
  if (isStr(raw.saboteurWhisper)) out.saboteurWhisper = raw.saboteurWhisper.trim().slice(0, 350);
  return { ok: true, value: out };
}
