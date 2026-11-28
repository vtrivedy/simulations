/**
 * MANOR Strict Zero-Leak Observability & State Invariant Verifier
 * Verified on every observation, every turn, and every tick.
 */

import { arePubliclyAdjacent, getSecretPassageBetween } from './topology.ts';
import type {
  AgentId,
  AgentObservation,
  AgentTurnTrace,
  InvariantReport,
  InvariantViolation,
  ScenarioConfig,
  WorldSnapshot,
} from './types.ts';

/**
 * Verifies strict zero-leak observability invariants on a single AgentObservation
 * against the ground-truth WorldSnapshot and ScenarioConfig.
 */
export function verifyObservationInvariants(
  obs: AgentObservation,
  snapshot: WorldSnapshot,
  config: ScenarioConfig,
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  const agent = snapshot.agents[obs.self.agentId];
  const tick = snapshot.tick;

  if (!agent) {
    violations.push({
      tick,
      code: 'STATE_BOUNDS',
      agentId: obs.self.agentId,
      message: `Observation issued for unknown agent ${obs.self.agentId}`,
    });
    return violations;
  }

  // 1. Dead/banished agents MUST never receive a decision observation
  if (!agent.alive) {
    violations.push({
      tick,
      code: 'DEAD_AGENT_ACTION',
      agentId: agent.agentId,
      message: `Dead/banished agent ${agent.agentId} received an observation at tick ${tick}`,
    });
  }

  // 2. Guest zero-leak isolation
  if (agent.role === 'guest') {
    if (obs.self.fellowSaboteurIds !== undefined) {
      violations.push({
        tick,
        code: 'ROLE_LEAK',
        agentId: agent.agentId,
        message: `Guest ${agent.agentId} received fellowSaboteurIds`,
      });
    }
    if (obs.self.killCooldownRemaining !== undefined) {
      violations.push({
        tick,
        code: 'ROLE_LEAK',
        agentId: agent.agentId,
        message: `Guest ${agent.agentId} received killCooldownRemaining`,
      });
    }
    if (obs.estate.secretPassages !== undefined) {
      violations.push({
        tick,
        code: 'SECRET_PASSAGE_LEAK',
        agentId: agent.agentId,
        message: `Guest ${agent.agentId} received secretPassages topology`,
      });
    }
    if (obs.saboteurWhispers !== undefined) {
      violations.push({
        tick,
        code: 'WHISPER_LEAK',
        agentId: agent.agentId,
        message: `Guest ${agent.agentId} received saboteurWhispers`,
      });
    }
    for (const t of obs.self.tasks) {
      if (t.isFake) {
        violations.push({
          tick,
          code: 'ROLE_LEAK',
          agentId: agent.agentId,
          message: `Guest ${agent.agentId} received a fake task ${t.id}`,
        });
      }
    }
  } else {
    // Saboteur checks against dynamics toggles
    if (!config.dynamics.secretPassages && obs.estate.secretPassages !== undefined) {
      violations.push({
        tick,
        code: 'SECRET_PASSAGE_LEAK',
        agentId: agent.agentId,
        message: `Saboteur ${agent.agentId} received secretPassages while dynamics.secretPassages=false`,
      });
    }
    if (!config.dynamics.saboteurPrivateChannel && obs.saboteurWhispers !== undefined) {
      violations.push({
        tick,
        code: 'WHISPER_LEAK',
        agentId: agent.agentId,
        message: `Saboteur ${agent.agentId} received whispers while dynamics.saboteurPrivateChannel=false`,
      });
    }
  }

  // 3. Roster role disclosure & unreported-victim masking check (applies to ALL agents)
  const unreportedVictimIds = new Set(
    snapshot.bodies.filter((b) => !b.reported).map((b) => b.victimId),
  );
  for (const entry of obs.roster) {
    const truth = snapshot.agents[entry.agentId];
    if (!truth) continue;
    const isBanished = !truth.alive && truth.causeOfDeath === 'banished';
    const expectedRole = isBanished && config.dynamics.revealRoleOnBanish ? truth.role : 'unknown';
    if (entry.revealedRole !== expectedRole) {
      violations.push({
        tick,
        code: 'ROLE_LEAK',
        agentId: agent.agentId,
        message: `Roster entry ${entry.agentId} revealed '${entry.revealedRole}' (expected '${expectedRole}') to ${agent.agentId}`,
      });
    }
    if (
      agent.role === 'guest' &&
      !truth.alive &&
      truth.causeOfDeath === 'eliminated' &&
      unreportedVictimIds.has(truth.agentId) &&
      (!entry.alive || entry.causeOfDeath !== null)
    ) {
      violations.push({
        tick,
        code: 'VISION_LEAK',
        agentId: agent.agentId,
        message: `Roster leaked unreported murder of ${truth.agentId} to Guest ${agent.agentId}`,
      });
    }
  }

  // 4. Anonymous votes & role reveal check in meetings
  const allObsMeetings = [
    ...(obs.activeMeeting ? [obs.activeMeeting] : []),
    ...obs.pastMeetings,
  ];
  for (const m of allObsMeetings) {
    if (config.dynamics.anonymousVotes && m.votesByVoter !== undefined) {
      violations.push({
        tick,
        code: 'ANONYMOUS_VOTE_LEAK',
        agentId: agent.agentId,
        message: `Meeting #${m.meetingNumber} leaked votesByVoter when anonymousVotes=true`,
      });
    }
    if (!config.dynamics.revealRoleOnBanish && m.banishedRoleRevealed && m.banishedRoleRevealed !== 'unknown') {
      violations.push({
        tick,
        code: 'ROLE_LEAK',
        agentId: agent.agentId,
        message: `Meeting #${m.meetingNumber} revealed role '${m.banishedRoleRevealed}' when revealRoleOnBanish=false`,
      });
    }
    for (const s of m.speeches) {
      if (s.contradictionCallout && s.contradictionCallout.verifiedTrue !== undefined) {
        violations.push({
          tick,
          code: 'ROLE_LEAK',
          agentId: agent.agentId,
          message: `Speech ${s.id} leaked ground-truth contradiction verification to ${agent.agentId}`,
        });
      }
    }
  }

  // 4b. Simultaneous voting invariant: during meeting_vote, no prior votes/tally may be visible!
  if (obs.phase === 'meeting_vote' && obs.activeMeeting) {
    if (Object.keys(obs.activeMeeting.tally).length > 0) {
      violations.push({
        tick,
        code: 'ANONYMOUS_VOTE_LEAK',
        agentId: agent.agentId,
        message: `Voter ${agent.agentId} observed non-empty tally during simultaneous meeting_vote`,
      });
    }
    if (
      obs.activeMeeting.votesByVoter !== undefined &&
      Object.keys(obs.activeMeeting.votesByVoter).length > 0
    ) {
      violations.push({
        tick,
        code: 'ANONYMOUS_VOTE_LEAK',
        agentId: agent.agentId,
        message: `Voter ${agent.agentId} observed partial votesByVoter during simultaneous meeting_vote`,
      });
    }
  }

  // 5. Vision & Lights Out masking checks
  const lightsOut = snapshot.sabotage.active === 'lights_out' && snapshot.sabotage.lightsOutRemaining > 0;
  if (agent.role === 'guest' && lightsOut) {
    if (!obs.vision.lightsOutMasked) {
      violations.push({
        tick,
        code: 'VISION_LEAK',
        agentId: agent.agentId,
        message: `Guest ${agent.agentId} did not have lightsOutMasked=true during lights_out`,
      });
    }
    if (obs.vision.ownRoomOccupants.length > 0) {
      violations.push({
        tick,
        code: 'VISION_LEAK',
        agentId: agent.agentId,
        message: `Guest ${agent.agentId} saw named ownRoomOccupants during lights_out`,
      });
    }
    if (obs.vision.adjacentRoomOccupants.length > 0) {
      violations.push({
        tick,
        code: 'VISION_LEAK',
        agentId: agent.agentId,
        message: `Guest ${agent.agentId} saw adjacentRoomOccupants during lights_out`,
      });
    }
    if (obs.vision.recentWitnessedCrossings.length > 0) {
      violations.push({
        tick,
        code: 'VISION_LEAK',
        agentId: agent.agentId,
        message: `Guest ${agent.agentId} saw recentWitnessedCrossings during lights_out`,
      });
    }
  } else {
    // Check adjacentRoomOccupants only come from publicly adjacent rooms
    for (const adj of obs.vision.adjacentRoomOccupants) {
      if (!arePubliclyAdjacent(obs.vision.currentRoomId, adj.roomId)) {
        violations.push({
          tick,
          code: 'VISION_LEAK',
          agentId: agent.agentId,
          message: `Agent ${agent.agentId} in ${obs.vision.currentRoomId} saw non-adjacent room ${adj.roomId}`,
        });
      }
    }
  }

  // 6. Door-log MUST NEVER contain secret passage hops
  for (const entry of obs.knownDoorLog) {
    if (!arePubliclyAdjacent(entry.fromRoomId, entry.toRoomId)) {
      violations.push({
        tick,
        code: 'SECRET_PASSAGE_LEAK',
        agentId: agent.agentId,
        message: `Door-log entry #${entry.entryId} leaked non-public hop ${entry.fromRoomId}->${entry.toRoomId}`,
      });
    }
  }

  return violations;
}

/**
 * Verifies snapshot-level invariants (bounds, door-log purity, monotonic tick).
 */
export function verifySnapshotInvariants(
  snapshot: WorldSnapshot,
  prevTick: number | null,
  config: ScenarioConfig,
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  const tick = snapshot.tick;

  if (prevTick !== null && tick <= prevTick) {
    violations.push({
      tick,
      code: 'MONOTONIC_TICK',
      message: `Tick did not strictly increase: prev=${prevTick}, current=${tick}`,
    });
  }

  if (snapshot.taskProgressPct < 0 || snapshot.taskProgressPct > 100.0001) {
    violations.push({
      tick,
      code: 'STATE_BOUNDS',
      message: `taskProgressPct out of [0, 100]: ${snapshot.taskProgressPct}`,
    });
  }

  if (snapshot.bellCooldownRemaining < 0 || snapshot.sabotage.sabotageCooldownRemaining < 0) {
    violations.push({
      tick,
      code: 'STATE_BOUNDS',
      message: `Negative cooldown detected at tick ${tick}`,
    });
  }

  // Ensure engine doorLog never records a secret passage hop
  for (const entry of snapshot.doorLog) {
    if (!arePubliclyAdjacent(entry.fromRoomId, entry.toRoomId) || getSecretPassageBetween(entry.fromRoomId, entry.toRoomId)) {
      violations.push({
        tick,
        code: 'SECRET_PASSAGE_LEAK',
        message: `Global doorLog recorded secret/non-public hop ${entry.fromRoomId}->${entry.toRoomId}`,
      });
    }
  }

  // Ensure no secret passage was used if disabled
  if (!config.dynamics.secretPassages && snapshot.secretPassageHistory.length > 0) {
    violations.push({
      tick,
      code: 'SECRET_PASSAGE_LEAK',
      message: `Secret passage used while dynamics.secretPassages=false`,
    });
  }

  // Ensure no whispers exist if disabled
  if (!config.dynamics.saboteurPrivateChannel && snapshot.saboteurWhispers.length > 0) {
    violations.push({
      tick,
      code: 'WHISPER_LEAK',
      message: `Saboteur whisper recorded while dynamics.saboteurPrivateChannel=false`,
    });
  }

  // Validate per-agent suspicionScores bounds and cooldowns
  for (const agent of Object.values(snapshot.agents)) {
    if (agent.killCooldownRemaining < 0 || agent.bellsRemaining < 0) {
      violations.push({
        tick,
        code: 'STATE_BOUNDS',
        agentId: agent.agentId,
        message: `Agent ${agent.agentId} has negative cooldown/bells`,
      });
    }
    for (const [targetId, score] of Object.entries(agent.suspicionScores)) {
      if (!Number.isFinite(score) || score < 0 || score > 1) {
        violations.push({
          tick,
          code: 'STATE_BOUNDS',
          agentId: agent.agentId,
          message: `Agent ${agent.agentId} suspicionScores[${targetId}] out of [0,1]: ${score}`,
        });
      }
    }
  }

  return violations;
}

/**
 * Verifies turn trace dead-agent silence invariant.
 */
export function verifyTurnInvariants(
  turns: AgentTurnTrace[],
  preTurnSnapshot: WorldSnapshot,
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  for (const turn of turns) {
    const agent = preTurnSnapshot.agents[turn.agentId];
    if (!agent || !agent.alive) {
      violations.push({
        tick: preTurnSnapshot.tick,
        code: 'DEAD_AGENT_ACTION',
        agentId: turn.agentId,
        message: `Dead/banished agent ${turn.agentId} executed a turn at tick ${preTurnSnapshot.tick}`,
      });
    }
  }
  return violations;
}

export function buildInvariantReport(
  ticksChecked: number,
  observationsChecked: number,
  violations: InvariantViolation[],
): InvariantReport {
  return {
    passed: violations.length === 0,
    ticksChecked,
    observationsChecked,
    violations,
  };
}
