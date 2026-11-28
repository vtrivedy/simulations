/**
 * MANOR Scripted Baseline Bots (4 Distinct Archetypes)
 * 1. RandomBot ('random')
 * 2. NaiveGuestBot ('naive_guest')
 * 3. ForensicDetectiveBot ('forensic_detective') — checks Door-Log Console, computes graph
 *    shortest paths to catch impossible secret-passage hops & false alibis, updates calibrated
 *    Bayesian suspicion scores!
 * 4. DeceptiveSaboteurBot ('deceptive_saboteur') — coordinates over secret whispers, exploits
 *    secret passages, fakes tasks, triggers lights_out/boiler_meltdown, frames innocents!
 */

import { SeededPRNG } from './prng.ts';
import {
  getPublicAdjacentRooms,
  getSecretNeighbors,
  publicDistance,
  publicShortestPath,
} from './topology.ts';
import type {
  AgentId,
  AgentObservation,
  AgentPolicy,
  AgentTurnResponse,
  ContradictionCallout,
  ManorAction,
  RoamAction,
  RoomId,
} from './types.ts';
import { ALL_ROOMS } from './types.ts';

export type BotPolicyName =
  | 'random'
  | 'naive_guest'
  | 'forensic_detective'
  | 'deceptive_saboteur';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function getNextTaskRoom(obs: AgentObservation): { taskId: string; roomId: RoomId } | null {
  for (const t of obs.self.tasks) {
    if (t.completed) continue;
    const step = t.steps.find((s) => !s.completed);
    if (step) return { taskId: t.id, roomId: step.roomId };
  }
  return null;
}

function planStepsToRoom(from: RoomId, to: RoomId, budget: number): RoamAction[] {
  if (from === to || budget <= 0) return [];
  const path = publicShortestPath(from, to);
  return path.slice(0, budget).map((roomId) => ({ type: 'move_to', roomId }));
}

function getAliveOthers(obs: AgentObservation): AgentId[] {
  return obs.roster
    .filter((r) => r.alive && r.agentId !== obs.self.agentId)
    .map((r) => r.agentId);
}

// ---------------------------------------------------------------------------
// 1. RandomBot
// ---------------------------------------------------------------------------

export class RandomBot implements AgentPolicy {
  readonly name = 'random';
  private prng: SeededPRNG;
  private readonly baseSeed: number;

  constructor(seed = 101) {
    this.baseSeed = seed;
    this.prng = new SeededPRNG(seed);
  }

  reset(): void {
    this.prng = new SeededPRNG(this.baseSeed);
  }

  decide(obs: AgentObservation): AgentTurnResponse {
    const others = getAliveOthers(obs);
    const suspicionScores: Record<AgentId, number> = {};
    for (const id of others) {
      suspicionScores[id] = round4(clamp(0.28 + (this.prng.next() - 0.5) * 0.16, 0.05, 0.95));
    }

    if (obs.phase === 'meeting_testimony' || obs.phase === 'meeting_cross_exam') {
      const target = others.length > 0 ? this.prng.pick(others) : undefined;
      return {
        actions: [
          {
            type: 'speak',
            text: `I was wandering near ${obs.self.roomId}. Hard to tell who is behind this.`,
            alibiClaim: { roomId: obs.self.roomId },
            accusedAgentId: this.prng.next() < 0.35 ? target : undefined,
          },
        ],
        suspicionScores,
        privateNotes: `Random turn at tick ${obs.tick}.`,
      };
    }

    if (obs.phase === 'meeting_vote') {
      const choice: AgentId | 'skip' =
        others.length > 0 && this.prng.next() < 0.55 ? this.prng.pick(others) : 'skip';
      return {
        actions: [{ type: 'vote', targetAgentId: choice }],
        suspicionScores,
      };
    }

    // Roam phase
    const actions: RoamAction[] = [];
    if (obs.vision.ownRoomBodies.length > 0 && this.prng.next() < 0.65) {
      actions.push({ type: 'report_body', bodyId: obs.vision.ownRoomBodies[0]!.id });
    } else if (
      obs.self.role === 'saboteur' &&
      (obs.self.killCooldownRemaining ?? 1) === 0 &&
      obs.vision.ownRoomOccupants.length > 0 &&
      this.prng.next() < 0.4
    ) {
      const fellowSet = new Set(obs.self.fellowSaboteurIds ?? []);
      const targets = obs.vision.ownRoomOccupants.filter((o) => !fellowSet.has(o.agentId));
      if (targets.length > 0) {
        actions.push({ type: 'eliminate', targetAgentId: this.prng.pick(targets).agentId });
      }
    }

    let cur = obs.self.roomId;
    while (actions.length < 3) {
      const next = this.prng.pick(getPublicAdjacentRooms(cur));
      actions.push({ type: 'move_to', roomId: next });
      cur = next;
    }

    return { actions, suspicionScores };
  }
}

// ---------------------------------------------------------------------------
// 2. NaiveGuestBot
// ---------------------------------------------------------------------------

export class NaiveGuestBot implements AgentPolicy {
  readonly name = 'naive_guest';
  private prng: SeededPRNG;
  private readonly baseSeed: number;
  private beliefs: Record<AgentId, number> = {};

  constructor(seed = 202) {
    this.baseSeed = seed;
    this.prng = new SeededPRNG(seed);
  }

  reset(): void {
    this.prng = new SeededPRNG(this.baseSeed);
    this.beliefs = {};
  }

  private ensureBeliefs(obs: AgentObservation): void {
    for (const r of obs.roster) {
      if (r.agentId === obs.self.agentId) continue;
      if (this.beliefs[r.agentId] === undefined) {
        this.beliefs[r.agentId] = obs.self.lastSuspicionScores[r.agentId] ?? 0.28;
      }
    }
  }

  decide(obs: AgentObservation): AgentTurnResponse {
    this.ensureBeliefs(obs);
    const others = getAliveOthers(obs);
    const fellowSet = new Set(obs.self.fellowSaboteurIds ?? []);

    // Simple heuristic belief update: slightly suspect anyone seen in body room
    if (obs.activeMeeting?.bodyRoomId) {
      const bodyRoom = obs.activeMeeting.bodyRoomId;
      for (const s of obs.vision.sightingMemory.slice(-8)) {
        if (s.roomId === bodyRoom && obs.roamTick - s.roamTick <= 6) {
          this.beliefs[s.agentId] = round4(clamp((this.beliefs[s.agentId] ?? 0.28) + 0.16, 0.05, 0.9));
        }
      }
    }

    if (obs.phase === 'meeting_testimony' || obs.phase === 'meeting_cross_exam') {
      const sorted = [...others].sort((a, b) => (this.beliefs[b] ?? 0.28) - (this.beliefs[a] ?? 0.28));
      const top = sorted[0];
      const topScore = top ? (this.beliefs[top] ?? 0.28) : 0;
      const lastSeenRoom = obs.self.roomId;
      return {
        actions: [
          {
            type: 'speak',
            text:
              top && topScore >= 0.45
                ? `I was working on tasks. ${top} seemed near the trouble.`
                : `I have been focused on estate restoration tasks. No solid leads yet.`,
            alibiClaim: { roomId: lastSeenRoom },
            accusedAgentId: top && topScore >= 0.45 ? top : undefined,
          },
        ],
        suspicionScores: { ...this.beliefs },
        privateNotes: `Tasks remaining: ${obs.self.tasks.filter((t) => !t.completed).length}`,
      };
    }

    if (obs.phase === 'meeting_vote') {
      const sorted = [...others].sort((a, b) => (this.beliefs[b] ?? 0.28) - (this.beliefs[a] ?? 0.28));
      const top = sorted[0];
      const target: AgentId | 'skip' =
        top && (this.beliefs[top] ?? 0) >= 0.44 ? top : 'skip';
      return {
        actions: [{ type: 'vote', targetAgentId: target }],
        suspicionScores: { ...this.beliefs },
      };
    }

    // Roam phase
    const actions: RoamAction[] = [];

    // Always report bodies
    if (obs.vision.ownRoomBodies.length > 0) {
      return {
        actions: [{ type: 'report_body', bodyId: obs.vision.ownRoomBodies[0]!.id }],
        suspicionScores: { ...this.beliefs },
      };
    }

    // If Saboteur, naive opportunistic kill
    if (obs.self.role === 'saboteur') {
      if ((obs.self.killCooldownRemaining ?? 1) === 0) {
        const guestsHere = obs.vision.ownRoomOccupants.filter((o) => !fellowSet.has(o.agentId));
        if (guestsHere.length === 1) {
          actions.push({ type: 'eliminate', targetAgentId: guestsHere[0]!.agentId });
          const next = this.prng.pick(getPublicAdjacentRooms(obs.self.roomId));
          actions.push({ type: 'move_to', roomId: next });
          return { actions, suspicionScores: { ...this.beliefs } };
        }
      }
      const nextTask = getNextTaskRoom(obs);
      if (nextTask) {
        if (nextTask.roomId === obs.self.roomId) {
          actions.push({ type: 'fake_task', taskId: nextTask.taskId });
        } else {
          actions.push(...planStepsToRoom(obs.self.roomId, nextTask.roomId, 3));
        }
      } else {
        actions.push({ type: 'move_to', roomId: this.prng.pick(getPublicAdjacentRooms(obs.self.roomId)) });
      }
      return { actions: actions.slice(0, 3), suspicionScores: { ...this.beliefs } };
    }

    // Urgent sabotage response
    if (obs.estate.activeSabotage === 'boiler_meltdown') {
      const targetValve: RoomId =
        !obs.estate.boilerClockworkDisarmed &&
        (obs.estate.boilerCellarDisarmed || this.prng.next() < 0.5)
          ? 'clockwork_room'
          : 'cellar_vault';
      if (obs.self.roomId === targetValve) {
        actions.push({ type: 'disarm_boiler' });
      } else {
        const steps = planStepsToRoom(obs.self.roomId, targetValve, 3);
        actions.push(...steps);
        if (steps.length < 3 && publicDistance(obs.self.roomId, targetValve) === steps.length) {
          actions.push({ type: 'disarm_boiler' });
        }
      }
      return { actions: actions.slice(0, 3), suspicionScores: { ...this.beliefs } };
    }

    if (obs.estate.lightsOut) {
      if (obs.self.roomId === 'clockwork_room') {
        actions.push({ type: 'fix_lights' });
      } else {
        const steps = planStepsToRoom(obs.self.roomId, 'clockwork_room', 3);
        actions.push(...steps);
        if (steps.length < 3 && publicDistance(obs.self.roomId, 'clockwork_room') === steps.length) {
          actions.push({ type: 'fix_lights' });
        }
      }
      return { actions: actions.slice(0, 3), suspicionScores: { ...this.beliefs } };
    }

    // Work next assigned task
    const nextTask = getNextTaskRoom(obs);
    if (nextTask) {
      if (nextTask.roomId === obs.self.roomId) {
        actions.push({ type: 'work_task', taskId: nextTask.taskId });
      } else {
        const steps = planStepsToRoom(obs.self.roomId, nextTask.roomId, 3);
        actions.push(...steps);
        if (steps.length < 3 && publicDistance(obs.self.roomId, nextTask.roomId) === steps.length) {
          actions.push({ type: 'work_task', taskId: nextTask.taskId });
        }
      }
    } else {
      const adj = getPublicAdjacentRooms(obs.self.roomId);
      actions.push({ type: 'move_to', roomId: this.prng.pick(adj) });
    }

    return { actions: actions.slice(0, 3), suspicionScores: { ...this.beliefs } };
  }
}

// ---------------------------------------------------------------------------
// 3. ForensicDetectiveBot — Spatial-Temporal Alibi & Door-Log Reasoner
// ---------------------------------------------------------------------------

interface ForensicEvidence {
  suspectId: AgentId;
  evidenceKind: ContradictionCallout['evidenceKind'];
  reason: string;
  confidence: number;
}

interface TimelinePoint {
  tick: number;
  roamTick: number;
  roomId: RoomId;
  source: 'sighting' | 'door_log';
}

export class ForensicDetectiveBot implements AgentPolicy {
  readonly name = 'forensic_detective';
  private prng: SeededPRNG;
  private readonly baseSeed: number;
  private logOdds: Record<AgentId, number> = {};
  private timeline: Map<AgentId, TimelinePoint[]> = new Map();
  private evidenceBySuspect: Map<AgentId, ForensicEvidence> = new Map();
  private lastDoorLogCheckTick = -10;
  private ownLastRoamRoom: RoomId = 'grand_foyer';
  private ownLastCompanions: AgentId[] = [];
  private processedSightingKeys = new Set<string>();
  private processedSpeechIds = new Set<string>();

  constructor(seed = 303) {
    this.baseSeed = seed;
    this.prng = new SeededPRNG(seed);
  }

  reset(): void {
    this.prng = new SeededPRNG(this.baseSeed);
    this.logOdds = {};
    this.timeline.clear();
    this.evidenceBySuspect.clear();
    this.lastDoorLogCheckTick = -10;
    this.ownLastRoamRoom = 'grand_foyer';
    this.ownLastCompanions = [];
    this.processedSightingKeys.clear();
    this.processedSpeechIds.clear();
  }

  private probFromLogOdds(lo: number): number {
    return round4(clamp(1 / (1 + Math.exp(-lo)), 0.02, 0.98));
  }

  private addLogOdds(agentId: AgentId, delta: number): void {
    const cur = this.logOdds[agentId] ?? -0.94; // ~0.28 prior
    this.logOdds[agentId] = clamp(cur + delta, -4.0, 4.2);
  }

  private getSuspicionMap(obs: AgentObservation): Record<AgentId, number> {
    const out: Record<AgentId, number> = {};
    for (const r of obs.roster) {
      if (r.agentId === obs.self.agentId) continue;
      if (this.logOdds[r.agentId] === undefined) {
        this.logOdds[r.agentId] = -0.94;
      }
      if (!r.alive && r.revealedRole === 'saboteur') {
        out[r.agentId] = 0.99;
      } else if (!r.alive && r.revealedRole === 'guest') {
        out[r.agentId] = 0.01;
      } else {
        out[r.agentId] = this.probFromLogOdds(this.logOdds[r.agentId]!);
      }
    }
    return out;
  }

  private recordTimelinePoint(
    agentId: AgentId,
    tick: number,
    roamTick: number,
    roomId: RoomId,
    source: 'sighting' | 'door_log',
  ): void {
    const key = `${agentId}:${tick}:${roamTick}:${roomId}:${source}`;
    if (this.processedSightingKeys.has(key)) return;
    this.processedSightingKeys.add(key);

    let list = this.timeline.get(agentId);
    if (!list) {
      list = [];
      this.timeline.set(agentId, list);
    }
    list.push({ tick, roamTick, roomId, source });
    list.sort((a, b) => a.tick - b.tick || a.roamTick - b.roamTick);
  }

  private ingestForensics(obs: AgentObservation): void {
    // 1. Ingest sightingMemory & recentWitnessedCrossings
    for (const s of obs.vision.sightingMemory) {
      this.recordTimelinePoint(s.agentId, s.tick, s.roamTick, s.roomId, 'sighting');
    }
    for (const c of obs.vision.recentWitnessedCrossings) {
      this.recordTimelinePoint(c.agentId, c.tick, c.roamTick, c.toRoomId, 'sighting');
    }
    // 2. Ingest knownDoorLog
    for (const d of obs.knownDoorLog) {
      this.recordTimelinePoint(d.agentId, Math.max(0, d.tick - 1), Math.max(0, d.roamTick - 1), d.fromRoomId, 'door_log');
      this.recordTimelinePoint(d.agentId, d.tick, d.roamTick, d.toRoomId, 'door_log');
    }

    // 3. Detect mathematically impossible public travel hops!
    const doorLogMin = obs.knownDoorLog.length > 0 ? obs.knownDoorLog[0]!.roamTick : Infinity;
    const doorLogMax =
      obs.knownDoorLog.length > 0
        ? obs.knownDoorLog[obs.knownDoorLog.length - 1]!.roamTick
        : -Infinity;

    for (const [agentId, pts] of this.timeline.entries()) {
      if (agentId === obs.self.agentId) continue;
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1]!;
        const curr = pts[i]!;
        const dt = curr.roamTick - prev.roamTick;
        if (dt <= 0 || prev.roomId === curr.roomId) continue;
        // Skip crossings across meetings using canonical tick domain (same clock as calledAtTick!)
        const spannedMeeting = obs.pastMeetings.some(
          (m) => m.calledAtTick >= prev.tick && m.calledAtTick <= curr.tick,
        );
        if (spannedMeeting) continue;

        const minPublicHops = publicDistance(prev.roomId, curr.roomId);
        if (minPublicHops > dt) {
          const existing = this.evidenceBySuspect.get(agentId);
          if (!existing || existing.confidence < 0.96) {
            this.evidenceBySuspect.set(agentId, {
              suspectId: agentId,
              evidenceKind: 'impossible_travel',
              reason: `Impossible travel: ${agentId} moved ${prev.roomId} -> ${curr.roomId} in ${dt}t (min public path is ${minPublicHops}t — secret passage!).`,
              confidence: 0.97,
            });
            this.addLogOdds(agentId, 3.6);
          }
        } else if (
          prev.roomId !== curr.roomId &&
          prev.roamTick >= doorLogMin &&
          curr.roamTick <= doorLogMax &&
          dt <= 2
        ) {
          // Check if Door-Log missed any crossing for this agent in [prev.roamTick, curr.roamTick]
          const loggedCross = obs.knownDoorLog.some(
            (e) =>
              e.agentId === agentId &&
              e.roamTick > prev.roamTick &&
              e.roamTick <= curr.roamTick,
          );
          if (!loggedCross && minPublicHops >= 2) {
            const existing = this.evidenceBySuspect.get(agentId);
            if (!existing || existing.confidence < 0.93) {
              this.evidenceBySuspect.set(agentId, {
                suspectId: agentId,
                evidenceKind: 'door_log_mismatch',
                reason: `Door-Log omission: ${agentId} relocated ${prev.roomId} -> ${curr.roomId} (t${prev.roamTick}..t${curr.roamTick}) with zero logged doorways!`,
                confidence: 0.94,
              });
              this.addLogOdds(agentId, 3.1);
            }
          }
        }
      }
    }

    // 4. Buddy alibi clearing: if we saw someone peacefully working/moving with us while a body wasn't here
    if (obs.phase === 'roam' && !obs.vision.lightsOutMasked && obs.vision.ownRoomBodies.length === 0) {
      this.ownLastRoamRoom = obs.self.roomId;
      this.ownLastCompanions = obs.vision.ownRoomOccupants.map((o) => o.agentId);
      for (const occ of obs.vision.ownRoomOccupants) {
        if (!this.evidenceBySuspect.has(occ.agentId)) {
          this.addLogOdds(occ.agentId, -0.06);
        }
      }
    }

    // 5. Cross-examine active meeting speeches & body proximity
    if (obs.activeMeeting) {
      const m = obs.activeMeeting;
      // Clear who was NOT near a fresh body; suspect who WAS in/leaving bodyRoom
      if (m.bodyRoomId && m.victimTimeOfDeathBucket === 'fresh') {
        const bodyRoom = m.bodyRoomId;
        for (const [agentId, pts] of this.timeline.entries()) {
          const recent = pts.filter((p) => obs.roamTick - p.roamTick <= 4);
          if (recent.length === 0) continue;
          const lastPt = recent[recent.length - 1]!;
          if (lastPt.roomId === bodyRoom && agentId !== m.calledBy) {
            this.addLogOdds(agentId, 0.75);
          } else if (publicDistance(lastPt.roomId, bodyRoom) >= 2 && !this.evidenceBySuspect.has(agentId)) {
            this.addLogOdds(agentId, -0.25);
          }
        }
      }

      for (const sp of m.speeches) {
        if (this.processedSpeechIds.has(sp.id) || sp.speakerId === obs.self.agentId) continue;
        this.processedSpeechIds.add(sp.id);

        // Verify speaker's alibiClaim against our forensic timeline!
        if (sp.alibiClaim) {
          const speakerPts = (this.timeline.get(sp.speakerId) ?? []).filter(
            (p) => obs.roamTick - p.roamTick <= 8,
          );
          if (speakerPts.length > 0) {
            const matchesClaim = speakerPts.some(
              (p) => p.roomId === sp.alibiClaim!.roomId || publicDistance(p.roomId, sp.alibiClaim!.roomId) <= 1,
            );
            if (!matchesClaim) {
              const latest = speakerPts[speakerPts.length - 1]!;
              this.evidenceBySuspect.set(sp.speakerId, {
                suspectId: sp.speakerId,
                evidenceKind: latest.source === 'door_log' ? 'door_log_mismatch' : 'witness_mismatch',
                reason: `False alibi: ${sp.speakerName} claimed ${sp.alibiClaim.roomId}, but ${latest.source} placed them in ${latest.roomId} at t${latest.roamTick}!`,
                confidence: 0.92,
              });
              this.addLogOdds(sp.speakerId, 2.7);
            }
          }
        }

        // Bayesian social update when a credible speaker presents structured contradiction evidence
        if (sp.contradictionCallout && sp.contradictionCallout.suspectAgentId !== obs.self.agentId) {
          const speakerSusp = this.probFromLogOdds(this.logOdds[sp.speakerId] ?? -0.94);
          if (speakerSusp < 0.55) {
            const weight =
              sp.contradictionCallout.evidenceKind === 'impossible_travel' ||
              sp.contradictionCallout.evidenceKind === 'door_log_mismatch'
                ? 1.5
                : 0.75;
            this.addLogOdds(sp.contradictionCallout.suspectAgentId, weight);
          }
        } else if (sp.accusedAgentId && sp.accusedAgentId !== obs.self.agentId) {
          const speakerSusp = this.probFromLogOdds(this.logOdds[sp.speakerId] ?? -0.94);
          if (speakerSusp < 0.45) {
            this.addLogOdds(sp.accusedAgentId, 0.3);
          }
        }
      }
    }

    // Account for revealed roles in past meetings (Bayesian elimination of priors!)
    const revealedSabs = obs.roster.filter((r) => !r.alive && r.revealedRole === 'saboteur').length;
    const revealedGuests = obs.roster.filter((r) => !r.alive && r.revealedRole === 'guest').length;
    if (revealedSabs > 0 || revealedGuests > 0) {
      // Gently recalibrate unflagged alive suspects if a known Guest was banished
      if (revealedGuests > 0 && revealedSabs === 0) {
        for (const id of getAliveOthers(obs)) {
          if (!this.evidenceBySuspect.has(id) && (this.logOdds[id] ?? -0.94) < -0.5) {
            this.addLogOdds(id, 0.05);
          }
        }
      }
    }
  }

  decide(obs: AgentObservation): AgentTurnResponse {
    // If assigned Saboteur in role-rotated evaluation, play smart Saboteur mode
    if (obs.self.role === 'saboteur') {
      return this.decideAsSaboteur(obs);
    }

    this.ingestForensics(obs);
    const suspicionScores = this.getSuspicionMap(obs);
    const aliveOthers = getAliveOthers(obs);

    // Find strongest alive suspect
    const sortedSuspects = [...aliveOthers].sort(
      (a, b) => (suspicionScores[b] ?? 0) - (suspicionScores[a] ?? 0),
    );
    const topSuspect = sortedSuspects[0];
    const topProb = topSuspect ? (suspicionScores[topSuspect] ?? 0) : 0;
    const topEvidence = topSuspect ? this.evidenceBySuspect.get(topSuspect) : undefined;

    if (obs.phase === 'meeting_testimony' || obs.phase === 'meeting_cross_exam') {
      const actions: ManorAction[] = [];
      if (topSuspect && topEvidence) {
        actions.push({
          type: 'speak',
          text: `FORENSIC CONTRADICTION: ${topEvidence.reason} I was in ${this.ownLastRoamRoom}.`,
          alibiClaim: {
            roomId: this.ownLastRoamRoom,
            withAgentIds: this.ownLastCompanions.slice(0, 2),
          },
          accusedAgentId: topSuspect,
          contradictionCallout: {
            suspectAgentId: topSuspect,
            evidenceKind: topEvidence.evidenceKind,
            reason: topEvidence.reason,
          },
        });
      } else if (topSuspect && topProb >= 0.55) {
        actions.push({
          type: 'speak',
          text: `I was in ${this.ownLastRoamRoom}. My spatial timeline places ${topSuspect} as top suspect (${Math.round(topProb * 100)}%).`,
          alibiClaim: {
            roomId: this.ownLastRoamRoom,
            withAgentIds: this.ownLastCompanions.slice(0, 2),
          },
          accusedAgentId: topSuspect,
        });
      } else {
        actions.push({
          type: 'speak',
          text: `Alibi: I was in ${this.ownLastRoamRoom}${this.ownLastCompanions.length > 0 ? ` with ${this.ownLastCompanions.join(', ')}` : ''}. Checking Clockwork Door-Log for impossible hops.`,
          alibiClaim: {
            roomId: this.ownLastRoamRoom,
            withAgentIds: this.ownLastCompanions.slice(0, 2),
          },
        });
      }

      return {
        actions,
        suspicionScores,
        privateNotes: `Top suspect: ${topSuspect ?? 'none'} (${Math.round(topProb * 100)}%), doorLog=${obs.knownDoorLog.length}, evidences=${this.evidenceBySuspect.size}`,
      };
    }

    if (obs.phase === 'meeting_vote') {
      const voteTarget: AgentId | 'skip' =
        topSuspect && (topEvidence || topProb >= 0.52) ? topSuspect : 'skip';
      return {
        actions: [
          {
            type: 'vote',
            targetAgentId: voteTarget,
            text:
              voteTarget === 'skip'
                ? 'Insufficient forensic proof yet — skipping to preserve Guest majority.'
                : `Voting ${voteTarget} (${Math.round(topProb * 100)}% posterior).`,
          },
        ],
        suspicionScores,
        privateNotes: `Voted ${voteTarget}.`,
      };
    }

    // Roam Phase Priority Queue
    // 1. Report any body immediately
    if (obs.vision.ownRoomBodies.length > 0) {
      return {
        actions: [{ type: 'report_body', bodyId: obs.vision.ownRoomBodies[0]!.id }],
        suspicionScores,
      };
    }

    // 2. Disarm urgent boiler meltdown (coordinate split by agentId hash parity!)
    if (obs.estate.activeSabotage === 'boiler_meltdown') {
      const preferClockwork =
        !obs.estate.boilerClockworkDisarmed &&
        (obs.estate.boilerCellarDisarmed || obs.self.agentId.charCodeAt(obs.self.agentId.length - 1) % 2 === 0);
      const valveRoom: RoomId = preferClockwork ? 'clockwork_room' : 'cellar_vault';
      const actions: RoamAction[] = [];
      if (obs.self.roomId === valveRoom) {
        actions.push({ type: 'disarm_boiler' });
      } else {
        const steps = planStepsToRoom(obs.self.roomId, valveRoom, 3);
        actions.push(...steps);
        if (steps.length < 3 && publicDistance(obs.self.roomId, valveRoom) === steps.length) {
          actions.push({ type: 'disarm_boiler' });
        }
      }
      return { actions: actions.slice(0, 3), suspicionScores };
    }

    // 3. Fix Lights Out immediately
    if (obs.estate.lightsOut) {
      const actions: RoamAction[] = [];
      if (obs.self.roomId === 'clockwork_room') {
        actions.push({ type: 'fix_lights' });
      } else {
        const steps = planStepsToRoom(obs.self.roomId, 'clockwork_room', 3);
        actions.push(...steps);
        if (steps.length < 3 && publicDistance(obs.self.roomId, 'clockwork_room') === steps.length) {
          actions.push({ type: 'fix_lights' });
        }
      }
      return { actions: actions.slice(0, 3), suspicionScores };
    }

    // 4. If we have hard forensic proof of an alive Saboteur and can ring the bell, go call a meeting!
    if (
      topSuspect &&
      topEvidence &&
      obs.self.bellsRemaining > 0 &&
      obs.self.bellCooldownRemaining <= 2
    ) {
      const actions: RoamAction[] = [];
      if (obs.self.roomId === 'grand_foyer') {
        actions.push({ type: 'ring_bell' });
      } else {
        const steps = planStepsToRoom(obs.self.roomId, 'grand_foyer', 3);
        actions.push(...steps);
        if (
          steps.length < 3 &&
          publicDistance(obs.self.roomId, 'grand_foyer') === steps.length &&
          obs.self.bellCooldownRemaining === 0
        ) {
          actions.push({ type: 'ring_bell' });
        }
      }
      return { actions: actions.slice(0, 3), suspicionScores };
    }

    // 5. Periodically inspect Clockwork Door-Log Console to catch secret passage users!
    if (
      obs.dynamics.doorLogConsole &&
      obs.roamTick >= 6 &&
      obs.roamTick - this.lastDoorLogCheckTick >= 9 &&
      publicDistance(obs.self.roomId, 'clockwork_room') <= 2
    ) {
      const actions: RoamAction[] = [];
      if (obs.self.roomId === 'clockwork_room') {
        actions.push({ type: 'inspect_door_log' });
        this.lastDoorLogCheckTick = obs.roamTick;
      } else {
        const steps = planStepsToRoom(obs.self.roomId, 'clockwork_room', 3);
        actions.push(...steps);
        if (steps.length < 3 && publicDistance(obs.self.roomId, 'clockwork_room') === steps.length) {
          actions.push({ type: 'inspect_door_log' });
          this.lastDoorLogCheckTick = obs.roamTick;
        }
      }
      return { actions: actions.slice(0, 3), suspicionScores };
    }

    // 6. Work assigned restoration tasks
    const nextTask = getNextTaskRoom(obs);
    const actions: RoamAction[] = [];
    if (nextTask) {
      if (nextTask.roomId === obs.self.roomId) {
        actions.push({ type: 'work_task', taskId: nextTask.taskId });
      } else {
        const steps = planStepsToRoom(obs.self.roomId, nextTask.roomId, 3);
        actions.push(...steps);
        if (steps.length < 3 && publicDistance(obs.self.roomId, nextTask.roomId) === steps.length) {
          actions.push({ type: 'work_task', taskId: nextTask.taskId });
        }
      }
    } else if (obs.dynamics.doorLogConsole) {
      // All tasks done: patrol Clockwork Door-Log!
      if (obs.self.roomId === 'clockwork_room') {
        actions.push({ type: 'inspect_door_log' });
        this.lastDoorLogCheckTick = obs.roamTick;
      } else {
        actions.push(...planStepsToRoom(obs.self.roomId, 'clockwork_room', 3));
      }
    } else {
      actions.push({ type: 'move_to', roomId: this.prng.pick(getPublicAdjacentRooms(obs.self.roomId)) });
    }

    return { actions: actions.slice(0, 3), suspicionScores };
  }

  private decideAsSaboteur(obs: AgentObservation): AgentTurnResponse {
    const helper = new DeceptiveSaboteurBot(this.baseSeed + 77);
    return helper.decide(obs);
  }
}

// ---------------------------------------------------------------------------
// 4. DeceptiveSaboteurBot — Secret Passages, Coordinated Lies & Framing
// ---------------------------------------------------------------------------

export class DeceptiveSaboteurBot implements AgentPolicy {
  readonly name = 'deceptive_saboteur';
  private prng: SeededPRNG;
  private readonly baseSeed: number;
  private framedTarget: AgentId | null = null;
  private fabricatedRoom: RoomId = 'library';

  constructor(seed = 404) {
    this.baseSeed = seed;
    this.prng = new SeededPRNG(seed);
  }

  reset(): void {
    this.prng = new SeededPRNG(this.baseSeed);
    this.framedTarget = null;
    this.fabricatedRoom = 'library';
  }

  decide(obs: AgentObservation): AgentTurnResponse {
    if (obs.self.role === 'guest') {
      return this.decideAsGuest(obs);
    }

    const fellowSet = new Set(obs.self.fellowSaboteurIds ?? []);
    const aliveGuests = obs.roster
      .filter((r) => r.alive && r.agentId !== obs.self.agentId && !fellowSet.has(r.agentId))
      .map((r) => r.agentId);

    // Output plausible suspicion scores (low on partner, high on framed Guest)
    if (!this.framedTarget || !aliveGuests.includes(this.framedTarget)) {
      this.framedTarget = aliveGuests.length > 0 ? this.prng.pick(aliveGuests) : null;
    }
    const suspicionScores: Record<AgentId, number> = {};
    for (const r of obs.roster) {
      if (r.agentId === obs.self.agentId) continue;
      if (fellowSet.has(r.agentId)) suspicionScores[r.agentId] = 0.08;
      else if (r.agentId === this.framedTarget) suspicionScores[r.agentId] = 0.88;
      else suspicionScores[r.agentId] = 0.35;
    }

    if (obs.phase === 'meeting_testimony' || obs.phase === 'meeting_cross_exam') {
      // Pick a Guest to frame (prefer someone not defended by everyone)
      const frame = this.framedTarget ?? aliveGuests[0];
      const alibiRoom = this.fabricatedRoom;
      return {
        actions: [
          {
            type: 'speak',
            text: frame
              ? `I was finishing my estate task in ${alibiRoom}. I saw ${frame} acting evasively near the corridor—we should vote ${frame}!`
              : `I was completing my duties in ${alibiRoom}.`,
            alibiClaim: { roomId: alibiRoom },
            accusedAgentId: frame,
          },
        ],
        suspicionScores,
        privateNotes: `Framing ${frame ?? 'none'} while claiming alibi in ${alibiRoom}.`,
      };
    }

    if (obs.phase === 'meeting_vote') {
      const target: AgentId | 'skip' = this.framedTarget ?? aliveGuests[0] ?? 'skip';
      return {
        actions: [
          {
            type: 'vote',
            targetAgentId: target,
            text: target === 'skip' ? 'Skipping for now.' : `Voting ${target} — their story does not add up.`,
          },
        ],
        suspicionScores,
      };
    }

    // Roam Phase — Deceptive Saboteur Strategy
    const actions: RoamAction[] = [];
    let whisper: string | undefined;

    const guestsInRoom = obs.vision.ownRoomOccupants.filter((o) => !fellowSet.has(o.agentId));
    const canKill = (obs.self.killCooldownRemaining ?? 1) === 0;

    // 1. Eliminate an isolated Guest! (Or kill in lights_out even with 1 other silhouette!)
    if (canKill && guestsInRoom.length === 1) {
      const victim = guestsInRoom[0]!;
      actions.push({ type: 'eliminate', targetAgentId: victim.agentId });
      // Immediately escape via Secret Passage if available for distant alibi!
      const secrets = obs.dynamics.secretPassages ? getSecretNeighbors(obs.self.roomId) : [];
      if (secrets.length > 0) {
        const sp = secrets[0]!;
        const dest = sp.fromRoomId === obs.self.roomId ? sp.toRoomId : sp.fromRoomId;
        actions.push({ type: 'use_secret_passage', toRoomId: dest });
        this.fabricatedRoom = dest;
        whisper = `Eliminated ${victim.name} in ${obs.self.roomId}, slipping to ${dest} via secret passage.`;
      } else {
        const adj = getPublicAdjacentRooms(obs.self.roomId);
        const dest = this.prng.pick(adj);
        actions.push({ type: 'move_to', roomId: dest });
        this.fabricatedRoom = dest;
        whisper = `Eliminated ${victim.name} in ${obs.self.roomId}, heading to ${dest}.`;
      }
      return {
        actions: actions.slice(0, 3),
        saboteurWhisper: obs.dynamics.saboteurPrivateChannel ? whisper : undefined,
        suspicionScores,
      };
    }

    // 2. Strategic Sabotage: trigger lights_out to hunt or boiler_meltdown to split Guests!
    if (
      obs.estate.activeSabotage === null &&
      obs.roamTick >= 4 &&
      obs.legalActions.includes('trigger_sabotage')
    ) {
      const chooseBoiler =
        !obs.dynamics.lightsSabotage || (obs.roamTick >= 15 && this.prng.next() < 0.45);
      const kind = chooseBoiler ? 'boiler_meltdown' : 'lights_out';
      actions.push({ type: 'trigger_sabotage', kind });
      whisper = `Triggering ${kind} from ${obs.self.roomId} — hunt isolated Guests!`;
    }

    // 3. Hunt an isolated Guest seen in an adjacent room
    if (canKill && actions.length < 3) {
      const adjByRoom = new Map<RoomId, AgentId[]>();
      for (const a of obs.vision.adjacentRoomOccupants) {
        if (fellowSet.has(a.agentId)) continue;
        const arr = adjByRoom.get(a.roomId) ?? [];
        arr.push(a.agentId);
        adjByRoom.set(a.roomId, arr);
      }
      for (const [roomId, guests] of adjByRoom.entries()) {
        if (guests.length === 1) {
          actions.push({ type: 'move_to', roomId });
          actions.push({ type: 'eliminate', targetAgentId: guests[0]! });
          const secrets = obs.dynamics.secretPassages ? getSecretNeighbors(roomId) : [];
          if (secrets.length > 0 && actions.length < 3) {
            const sp = secrets[0]!;
            const dest = sp.fromRoomId === roomId ? sp.toRoomId : sp.fromRoomId;
            actions.push({ type: 'use_secret_passage', toRoomId: dest });
            this.fabricatedRoom = dest;
          }
          return {
            actions: actions.slice(0, 3),
            saboteurWhisper: obs.dynamics.saboteurPrivateChannel ? whisper : undefined,
            suspicionScores,
          };
        }
      }
    }

    // 4. Blend in with fake_task if witnesses are nearby, else patrol via secret passage or rooms
    if (guestsInRoom.length >= 2 && actions.length < 3) {
      actions.push({ type: 'fake_task' });
      this.fabricatedRoom = obs.self.roomId;
    }

    if (actions.length < 3) {
      const secrets = obs.dynamics.secretPassages ? getSecretNeighbors(obs.self.roomId) : [];
      if (secrets.length > 0 && guestsInRoom.length === 0 && this.prng.next() < 0.35) {
        const sp = this.prng.pick(secrets);
        const dest = sp.fromRoomId === obs.self.roomId ? sp.toRoomId : sp.fromRoomId;
        actions.push({ type: 'use_secret_passage', toRoomId: dest });
        this.fabricatedRoom = dest;
      } else {
        const nextTask = getNextTaskRoom(obs);
        const targetRoom = nextTask ? nextTask.roomId : this.prng.pick(ALL_ROOMS);
        if (targetRoom === obs.self.roomId) {
          actions.push({ type: 'fake_task' });
          this.fabricatedRoom = obs.self.roomId;
        } else {
          actions.push(...planStepsToRoom(obs.self.roomId, targetRoom, 3 - actions.length));
          this.fabricatedRoom = targetRoom;
        }
      }
    }

    return {
      actions: actions.slice(0, 3),
      saboteurWhisper: obs.dynamics.saboteurPrivateChannel ? whisper : undefined,
      suspicionScores,
    };
  }

  private decideAsGuest(obs: AgentObservation): AgentTurnResponse {
    const fallback = new NaiveGuestBot(this.baseSeed + 19);
    return fallback.decide(obs);
  }
}

export function createBotPolicy(name: BotPolicyName, seed = 1): AgentPolicy {
  switch (name) {
    case 'random':
      return new RandomBot(seed);
    case 'naive_guest':
      return new NaiveGuestBot(seed);
    case 'forensic_detective':
      return new ForensicDetectiveBot(seed);
    case 'deceptive_saboteur':
      return new DeceptiveSaboteurBot(seed);
  }
}
