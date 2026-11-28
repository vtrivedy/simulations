import type { AgentObservation } from "../../manor-engine/src/types.ts";

/**
 * Builds the strict partial-observability decision prompt for a MANOR agent.
 * Never leaks information outside `obs`.
 */
export function buildManorPrompt(obs: AgentObservation): string {
  const isSab = obs.self.role === "saboteur";
  const roleBlock = isSab
    ? [
        `SECRET ROLE: SABOTEUR (partner(s): ${(obs.self.fellowSaboteurIds ?? []).join(", ") || "none"}).`,
        "- WIN CONDITIONS: Reach Saboteur parity (alive Saboteurs >= alive Guests), trigger a boiler_meltdown that expires undisarmed, or survive until maxRoamTicks timeout.",
        "- CAPABILITIES: eliminate(targetAgentId) in same room when killCooldownRemaining=0; use_secret_passage(toRoomId) (invisible to Door-Log! Never logged!); trigger_sabotage('lights_out' | 'boiler_meltdown'); fake_task to build cover; optional saboteurWhisper during roam.",
        "- DECEPTION: During meetings, craft plausible public-path alibis consistent with the Clockwork Door-Log, deflect suspicion, and frame Guests without getting caught in impossible travel contradictions!",
      ].join("\n")
    : [
        "SECRET ROLE: GUEST (innocent).",
        "- WIN CONDITIONS: Banish ALL Saboteurs in emergency meetings OR complete 100% of all Guest tasks before timeout/parity/meltdown.",
        "- CAPABILITIES: move_to adjacent public room, work_task at your task step's room, inspect_door_log at clockwork_room (reveals last 10 public doorway crossings — secret passages are NEVER logged!), fix_lights at clockwork_room, disarm_boiler at clockwork_room + cellar_vault within 2 ticks, report_body in your room, ring_bell at grand_foyer.",
        "- FORENSIC DEDUCTION: Track everyone's location timeline & Door-Log crossings in privateNotes. In meetings, verify alibis, call out impossible travel / door-log / witness contradictions with structured contradictionCallout, and update calibrated Bayesian suspicionScores [0..1] for every other agent!",
      ].join("\n");

  const phaseInstruction =
    obs.phase === "roam"
      ? "PHASE: ROAM — Return 1..3 ordered roam actions (e.g. move_to, work_task/fake_task, inspect_door_log, fix_lights, disarm_boiler, report_body, ring_bell, wait" +
        (isSab ? ", use_secret_passage, trigger_sabotage, eliminate" : "") +
        ")."
      : obs.phase === "meeting_testimony"
        ? "PHASE: MEETING TESTIMONY — Return 1 `speak` action giving your alibiClaim, observations/Door-Log evidence, and any suspicion or contradictionCallout."
        : obs.phase === "meeting_cross_exam"
          ? "PHASE: MEETING CROSS-EXAMINATION — Return 1 `speak` action challenging contradictions in Round 1 testimonies (use structured contradictionCallout when you catch a concrete lie!) or defending yourself."
          : "PHASE: MEETING VOTE — Return 1 `vote` action with targetAgentId = an alive agentId or 'skip', plus a brief optional text rationale.";

  const compact = {
    tick: obs.tick,
    roamTick: obs.roamTick,
    maxRoamTicks: obs.maxRoamTicks,
    phase: obs.phase,
    meetingNumber: obs.meetingNumber,
    dynamics: obs.dynamics,
    you: {
      agentId: obs.self.agentId,
      name: obs.self.name,
      role: obs.self.role,
      roomId: obs.self.roomId,
      alive: obs.self.alive,
      bellsRemaining: obs.self.bellsRemaining,
      bellCooldownRemaining: obs.self.bellCooldownRemaining,
      ...(isSab
        ? {
            killCooldownRemaining: obs.self.killCooldownRemaining,
            fellowSaboteurIds: obs.self.fellowSaboteurIds,
          }
        : {}),
      tasks: obs.self.tasks.map((t) => ({
        id: t.id,
        title: t.title,
        completed: t.completed,
        steps: t.steps.map((s) => ({ roomId: s.roomId, label: s.label, completed: s.completed })),
      })),
      lastSuspicionScores: obs.self.lastSuspicionScores,
    },
    estate: obs.estate,
    roster: obs.roster.map((r) => ({
      agentId: r.agentId,
      name: r.name,
      alive: r.alive,
      causeOfDeath: r.causeOfDeath,
      revealedRole: r.revealedRole,
    })),
    vision: obs.vision,
    knownDoorLog: obs.knownDoorLog,
    activeMeeting: obs.activeMeeting,
    pastMeetings: obs.pastMeetings.slice(-3),
    ...(obs.saboteurWhispers ? { saboteurWhispers: obs.saboteurWhispers.slice(-8) } : {}),
    legalActions: obs.legalActions,
  };

  return [
    `You are \`${obs.self.agentId}\` (${obs.self.name}) inside MANOR, a spatial social-deduction and forensic alibi estate.`,
    "",
    roleBlock,
    "",
    phaseInstruction,
    "",
    "BAYESIAN SUSPICION SCORING:",
    "- Always populate `suspicionScores` with an entry `{ agentId, probability }` (0.0 = definitely Guest, 1.0 = definitely Saboteur) for EVERY other agent in the roster. Guests are evaluated on Brier calibration!",
    "",
    "YOUR PREVIOUS PRIVATE NOTES:",
    obs.self.privateNotes ? obs.self.privateNotes : "(empty)",
    "",
    "CURRENT OBSERVATION (JSON):",
    JSON.stringify(compact),
    "",
    "INSTRUCTIONS:",
    "- Do NOT invoke any tools, shell commands, or file operations.",
    "- Return ONLY a single valid JSON object matching the output schema: { privateNotes, suspicionScores, saboteurWhisper, actions }.",
    "- Use exact agentId, roomId, taskId, and bodyId strings from CURRENT OBSERVATION.",
  ].join("\n");
}
