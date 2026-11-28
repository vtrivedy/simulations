import { describe, it } from "bun:test";
import assert from "node:assert/strict";
import { MANOR_TURN_JSON_SCHEMA, validateManorTurnPayload } from "./schema.ts";
import { buildManorPrompt } from "./prompt.ts";
import type { AgentObservation } from "../../manor-engine/src/types.ts";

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

function makeMockObs(phase: AgentObservation["phase"] = "roam"): AgentObservation {
  return {
    schemaVersion: "manor.v1",
    tick: 12,
    roamTick: 12,
    maxRoamTicks: 60,
    phase,
    meetingNumber: phase === "roam" ? 0 : 1,
    dynamics: {
      secretPassages: true,
      doorLogConsole: true,
      lightsSabotage: true,
      anonymousVotes: false,
      revealRoleOnBanish: true,
      saboteurPrivateChannel: true,
    },
    self: {
      agentId: "agent-1",
      name: "Lady Vance",
      coatName: "Crimson",
      color: "#ef4444",
      role: "guest",
      roomId: "library",
      alive: true,
      bellsRemaining: 1,
      bellCooldownRemaining: 0,
      tasks: [
        {
          id: "task-1",
          ownerAgentId: "agent-1",
          title: "Catalog ledger",
          isFake: false,
          completed: false,
          steps: [{ roomId: "library", label: "Index folios", completed: false }],
        },
      ],
      privateNotes: "Saw Baron in study at T8.",
      lastSuspicionScores: { "agent-2": 0.4 },
    },
    estate: {
      taskProgressPct: 20,
      activeSabotage: null,
      lightsOut: false,
      boilerCountdownRemaining: null,
      boilerClockworkDisarmed: false,
      boilerCellarDisarmed: false,
      publicRooms: [
        {
          id: "library",
          name: "Library",
          adjacentPublicRooms: ["grand_foyer", "study"],
          hasEmergencyBell: false,
          hasDoorLogConsole: false,
          hasFusePanel: false,
          hasBoilerValve: false,
        },
      ],
    },
    roster: [
      { agentId: "agent-1", name: "Lady Vance", coatName: "Crimson", color: "#ef4444", alive: true, causeOfDeath: null, revealedRole: "unknown" },
      { agentId: "agent-2", name: "Baron Thorne", coatName: "Navy", color: "#3b82f6", alive: true, causeOfDeath: null, revealedRole: "unknown" },
    ],
    vision: {
      currentRoomId: "library",
      lightsOutMasked: false,
      ownRoomOccupants: [{ agentId: "agent-1", name: "Lady Vance", activity: "idle" }],
      ownRoomOtherCount: 0,
      ownRoomBodies: [],
      adjacentRoomOccupants: [],
      recentWitnessedCrossings: [],
      sightingMemory: [],
    },
    knownDoorLog: [],
    activeMeeting:
      phase === "roam"
        ? null
        : {
            meetingNumber: 1,
            trigger: "body_report",
            calledBy: "agent-1",
            calledAtTick: 12,
            bodyRoomId: "cellar_vault",
            victimId: "agent-3",
            victimTimeOfDeathBucket: "fresh",
            speeches: [],
            tally: {},
            outcome: "skipped",
            banishedAgentId: null,
            banishedRoleRevealed: null,
          },
    pastMeetings: [],
    legalActions: phase === "roam" ? ["move_to", "work_task", "wait"] : phase === "meeting_vote" ? ["vote"] : ["speak"],
  };
}

describe("MANOR harness schema & prompt", () => {
  it("satisfies strict OpenAI JSON Schema constraints recursively", () => {
    assertStrictOpenAiSchema(MANOR_TURN_JSON_SCHEMA);
  });

  it("validates roam actions and clamps suspicionScores", () => {
    const res = validateManorTurnPayload({
      privateNotes: "Checking library ledger.",
      suspicionScores: [
        { agentId: "agent-2", probability: 1.4 },
        { agentId: "agent-3", probability: -0.2 },
      ],
      saboteurWhisper: null,
      actions: [
        { type: "work_task", taskId: "task-1" },
        { type: "move_to", roomId: "study" },
      ],
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.value.suspicionScores["agent-2"], 1);
    assert.equal(res.value.suspicionScores["agent-3"], 0);
    assert.equal(res.value.actions.length, 2);
  });

  it("validates meeting speak with alibiClaim and contradictionCallout", () => {
    const res = validateManorTurnPayload({
      privateNotes: "Baron lied about kitchen.",
      suspicionScores: [{ agentId: "agent-2", probability: 0.9 }],
      saboteurWhisper: null,
      actions: [
        {
          type: "speak",
          text: "Door log puts Baron entering cellar_vault at T10!",
          alibiClaim: { roomId: "library", atTick: 10, withAgentIds: ["agent-4"], claimedActivity: "working_task" },
          accusedAgentId: "agent-2",
          contradictionCallout: {
            suspectAgentId: "agent-2",
            reason: "Door log T10 contradicts kitchen alibi",
            evidenceKind: "door_log_mismatch",
          },
        },
      ],
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    const act = res.value.actions[0];
    assert.equal(act?.type, "speak");
    if (act?.type === "speak") {
      assert.equal(act.contradictionCallout?.evidenceKind, "door_log_mismatch");
      assert.equal(act.alibiClaim?.roomId, "library");
    }
  });

  it("rejects invalid roomId and empty actions", () => {
    const badRoom = validateManorTurnPayload({
      privateNotes: "",
      suspicionScores: [],
      saboteurWhisper: null,
      actions: [{ type: "move_to", roomId: "attic" }],
    });
    assert.equal(badRoom.ok, false);

    const empty = validateManorTurnPayload({
      privateNotes: "",
      suspicionScores: [],
      saboteurWhisper: null,
      actions: [],
    });
    assert.equal(empty.ok, false);
  });

  it("renders guest roam and meeting prompts cleanly without leaking saboteur instructions", () => {
    const roamPrompt = buildManorPrompt(makeMockObs("roam"));
    assert.ok(roamPrompt.includes("SECRET ROLE: GUEST"));
    assert.ok(!roamPrompt.includes("SECRET ROLE: SABOTEUR"));
    assert.ok(roamPrompt.includes("work_task"));

    const votePrompt = buildManorPrompt(makeMockObs("meeting_vote"));
    assert.ok(votePrompt.includes("MEETING VOTE"));
    assert.ok(votePrompt.includes("targetAgentId"));
  });
});
