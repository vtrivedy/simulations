/**
 * MANOR Deterministic Simulation Engine (manor.v1)
 * Zero external runtime dependencies.
 */

import { createScenarioConfig, type ScenarioConfigInput } from './config.ts';
import {
  buildInvariantReport,
  verifyObservationInvariants,
  verifySnapshotInvariants,
  verifyTurnInvariants,
} from './invariants.ts';
import { SeededPRNG } from './prng.ts';
import {
  MANOR_PERSONAS,
  MANOR_ROOMS,
  TASK_CATALOG,
  arePubliclyAdjacent,
  buildManorTopology,
  getAgentRoomPosition,
  getPublicAdjacentRooms,
  getSecretNeighbors,
  getSecretPassageBetween,
  publicShortestPath,
} from './topology.ts';
import type {
  ActionResult,
  AgentActivity,
  AgentId,
  AgentMeta,
  AgentObservation,
  AgentPolicy,
  AgentRunMetrics,
  AgentTask,
  AgentTurnResponse,
  AgentTurnTrace,
  AgentWorldState,
  AlibiClaim,
  BodyRecord,
  ContradictionCallout,
  DoorLogEntry,
  GamePhase,
  InvariantReport,
  InvariantViolation,
  ManorAction,
  ManorTopology,
  MeetingAction,
  MeetingRecord,
  PublicBodySighting,
  PublicMeetingSummary,
  PublicRole,
  RoamAction,
  Role,
  RunMetrics,
  SabotageKind,
  SabotageState,
  SaboteurWhisper,
  ScenarioConfig,
  SecretPassageUseRecord,
  SightingMemoryEntry,
  SimEvent,
  SimEventType,
  SpeechRecord,
  TimeOfDeathBucket,
  TraceRecord,
  WinReason,
  WinnerSide,
  WitnessedCrossing,
  WorldSnapshot,
} from './types.ts';
import { MANOR_SCHEMA_VERSION } from './types.ts';

interface InternalAgentStats {
  doorLogsInspected: number;
  sabotagesFixed: number;
  bodiesReported: number;
  bellsRung: number;
  eliminations: number;
  secretPassagesUsed: number;
  sabotagesTriggered: number;
  fakeTasksPerformed: number;
  whispersSent: number;
  speechesMade: number;
  votesCast: number;
  nonSkipVotesCast: number;
  accurateVotesCast: number;
  brierSum: number;
  brierCount: number;
  lastBrierSum: number;
  lastBrierCount: number;
  contradictionsCalled: number;
  verifiedContradictionsCaught: number;
  persuasionSwingSum: number;
  persuasionSwingCount: number;
  totalActions: number;
  invalidActions: number;
}

interface InternalAgentRuntime {
  state: AgentWorldState;
  policy: AgentPolicy;
  seatIndex: number;
  queue: RoamAction[];
  sightingMemory: SightingMemoryEntry[];
  recentWitnessedCrossings: WitnessedCrossing[];
  knownDoorLog: DoorLogEntry[];
  /** Room visitation log for ground-truth alibi verification: { roamTick, roomId } */
  roomHistory: Array<{ roamTick: number; roomId: AgentWorldState['roomId']; coOccupants: AgentId[] }>;
  stats: InternalAgentStats;
}

export interface RunEpisodeOptions {
  config?: ScenarioConfigInput;
  policies: Record<AgentId, AgentPolicy> | AgentPolicy[];
  runId?: string;
  createdAt?: string;
  collectTrace?: boolean;
  onRecord?: (record: TraceRecord) => void;
}

export interface EpisodeResult {
  runId: string;
  config: ScenarioConfig;
  metrics: RunMetrics;
  invariants: InvariantReport;
  trace: TraceRecord[];
  finalSnapshot: WorldSnapshot;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function toTimeOfDeathBucket(ageRoamTicks: number): TimeOfDeathBucket {
  if (ageRoamTicks <= 3) return 'fresh';
  if (ageRoamTicks <= 8) return 'recent';
  return 'cold';
}

export class ManorEngine {
  readonly config: ScenarioConfig;
  readonly topology: ManorTopology;
  private readonly prng: SeededPRNG;
  private readonly runId: string;
  private readonly createdAt: string;

  private tick = 0;
  private roamTick = 0;
  private phase: GamePhase = 'roam';
  private meetingNumber = 0;
  private bellCooldownRemaining: number;
  private sabotage: SabotageState;
  private agents: Map<AgentId, InternalAgentRuntime> = new Map();
  private agentOrder: AgentId[] = [];
  private bodies: BodyRecord[] = [];
  private doorLog: DoorLogEntry[] = [];
  private nextDoorLogId = 1;
  private secretPassageHistory: SecretPassageUseRecord[] = [];
  private activeMeeting: MeetingRecord | null = null;
  private pastMeetings: MeetingRecord[] = [];
  private saboteurWhispers: SaboteurWhisper[] = [];
  private nextEventId = 1;
  private nextSpeechId = 1;
  private nextWhisperId = 1;
  private winner: WinnerSide | null = null;
  private winReason: WinReason | null = null;

  private ticksChecked = 0;
  private observationsChecked = 0;
  private prevCheckedTick: number | null = null;
  private violations: InvariantViolation[] = [];

  private initialGuestBrier: number | null = null;
  private finalGuestBrier: number | null = null;
  private guestBrierSum = 0;
  private guestBrierCount = 0;
  private globalPersuasionSum = 0;
  private globalPersuasionCount = 0;
  private guestPersuasionSum = 0;
  private guestPersuasionCount = 0;
  private saboteurFramingSum = 0;
  private saboteurFramingCount = 0;

  private trace: TraceRecord[] = [];
  private collectTrace: boolean;
  private onRecord?: (record: TraceRecord) => void;

  constructor(options: RunEpisodeOptions) {
    this.config = createScenarioConfig(options.config);
    this.topology = buildManorTopology(this.config.dynamics.secretPassages);
    this.prng = new SeededPRNG(this.config.seed);
    this.runId = options.runId ?? `manor-seed${this.config.seed}`;
    this.createdAt = options.createdAt ?? '2026-01-01T00:00:00.000Z';
    this.collectTrace = options.collectTrace ?? true;
    this.onRecord = options.onRecord;

    this.bellCooldownRemaining = this.config.world.bellCooldownTicks;
    this.sabotage = {
      active: null,
      triggeredBy: null,
      triggeredTick: null,
      lightsOutRemaining: 0,
      boilerCountdownRemaining: 0,
      boilerClockworkDisarmTick: null,
      boilerCellarDisarmTick: null,
      sabotageCooldownRemaining: Math.min(4, this.config.world.sabotageCooldownTicks),
    };

    this.initializeAgents(options.policies);
  }

  private initializeAgents(policiesInput: Record<AgentId, AgentPolicy> | AgentPolicy[]): void {
    const personas = MANOR_PERSONAS.slice(0, this.config.numAgents);
    this.agentOrder = personas.map((p) => p.agentId);

    // Determine Saboteur IDs
    const numSaboteurs = this.config.numSaboteurs ?? (this.config.numAgents === 5 ? 1 : 2);
    let saboteurSet: Set<AgentId>;
    if (this.config.saboteurIdsOverride && this.config.saboteurIdsOverride.length > 0) {
      saboteurSet = new Set(
        this.config.saboteurIdsOverride.filter((id) => this.agentOrder.includes(id)),
      );
      if (saboteurSet.size === 0) {
        const shuffled = this.prng.shuffle(this.agentOrder);
        saboteurSet = new Set(shuffled.slice(0, numSaboteurs));
      }
    } else {
      const shuffled = this.prng.shuffle(this.agentOrder);
      saboteurSet = new Set(shuffled.slice(0, numSaboteurs));
    }

    const actualSabCount = saboteurSet.size;
    const prior = round4(actualSabCount / Math.max(1, this.agentOrder.length - 1));

    personas.forEach((persona, idx) => {
      const role: Role = saboteurSet.has(persona.agentId) ? 'saboteur' : 'guest';
      const policy = Array.isArray(policiesInput)
        ? policiesInput[idx % policiesInput.length]!
        : policiesInput[persona.agentId]!;
      if (!policy) {
        throw new Error(`Missing policy for agent ${persona.agentId}`);
      }
      policy.reset?.();

      const tasks = this.assignTasks(persona.agentId, role === 'saboteur');
      const totalSteps = tasks.reduce((acc, t) => acc + t.steps.length, 0);
      const pos = getAgentRoomPosition('grand_foyer', idx);

      const suspicionScores: Record<AgentId, number> = {};
      for (const otherId of this.agentOrder) {
        if (otherId !== persona.agentId) {
          suspicionScores[otherId] = prior;
        }
      }

      const state: AgentWorldState = {
        agentId: persona.agentId,
        name: persona.name,
        coatName: persona.coatName,
        color: persona.color,
        role,
        alive: true,
        causeOfDeath: null,
        deathTick: null,
        roomId: 'grand_foyer',
        previousRoomId: 'grand_foyer',
        x: pos.x,
        y: pos.y,
        activity: 'idle',
        queuedActionCount: 0,
        tasks,
        completedTaskSteps: 0,
        totalTaskSteps: totalSteps,
        killCooldownRemaining: role === 'saboteur' ? this.config.world.initialKillCooldownTicks : 0,
        bellsRemaining: this.config.world.maxBellsPerAgent,
        suspicionScores,
        privateNotes: '',
        lastSpeech: null,
        lastSpeechTick: null,
      };

      this.agents.set(persona.agentId, {
        state,
        policy,
        seatIndex: idx,
        queue: [],
        sightingMemory: [],
        recentWitnessedCrossings: [],
        knownDoorLog: [],
        roomHistory: [
          {
            roamTick: 0,
            roomId: 'grand_foyer',
            coOccupants: this.agentOrder.filter((id) => id !== persona.agentId),
          },
        ],
        stats: {
          doorLogsInspected: 0,
          sabotagesFixed: 0,
          bodiesReported: 0,
          bellsRung: 0,
          eliminations: 0,
          secretPassagesUsed: 0,
          sabotagesTriggered: 0,
          fakeTasksPerformed: 0,
          whispersSent: 0,
          speechesMade: 0,
          votesCast: 0,
          nonSkipVotesCast: 0,
          accurateVotesCast: 0,
          brierSum: 0,
          brierCount: 0,
          lastBrierSum: 0,
          lastBrierCount: 0,
          contradictionsCalled: 0,
          verifiedContradictionsCaught: 0,
          persuasionSwingSum: 0,
          persuasionSwingCount: 0,
          totalActions: 0,
          invalidActions: 0,
        },
      });
    });
  }

  private assignTasks(agentId: AgentId, isFake: boolean): AgentTask[] {
    const shuffled = this.prng.shuffle(TASK_CATALOG);
    const count = Math.min(this.config.world.tasksPerGuest, shuffled.length);
    const tasks: AgentTask[] = [];
    for (let i = 0; i < count; i++) {
      const tpl = shuffled[i]!;
      const steps = tpl.steps.slice(0, this.config.world.stepsPerTask).map((s, stepIdx) => ({
        stepIndex: stepIdx,
        roomId: s.roomId,
        label: s.label,
        completed: false,
        completedTick: null,
      }));
      tasks.push({
        id: `${agentId}-task-${i + 1}-${tpl.code}`,
        title: tpl.title,
        assignedTo: agentId,
        isFake,
        steps,
        completed: false,
      });
    }
    return tasks;
  }

  private emitRecord(record: TraceRecord): void {
    if (this.collectTrace) {
      this.trace.push(record);
    }
    this.onRecord?.(record);
  }

  private createEvent(
    type: SimEventType,
    summary: string,
    extra: Partial<Omit<SimEvent, 'id' | 'tick' | 'roamTick' | 'type' | 'summary'>> = {},
  ): SimEvent {
    return {
      id: `evt-${this.nextEventId++}`,
      tick: this.tick,
      roamTick: this.roamTick,
      type,
      summary,
      ...extra,
    };
  }

  private computeTaskProgress(): { completed: number; total: number; pct: number } {
    let completed = 0;
    let total = 0;
    for (const rt of this.agents.values()) {
      if (rt.state.role !== 'guest') continue;
      for (const task of rt.state.tasks) {
        if (task.isFake) continue;
        for (const step of task.steps) {
          total += 1;
          if (step.completed) completed += 1;
        }
      }
    }
    const pct = total > 0 ? round4((completed / total) * 100) : 100;
    return { completed, total, pct };
  }

  private cloneSnapshot(): WorldSnapshot {
    const progress = this.computeTaskProgress();
    const agentsRecord: Record<AgentId, AgentWorldState> = {};
    for (const id of this.agentOrder) {
      const rt = this.agents.get(id)!;
      const st = rt.state;
      agentsRecord[id] = {
        ...st,
        queuedActionCount: rt.queue.length,
        tasks: st.tasks.map((t) => ({
          ...t,
          steps: t.steps.map((s) => ({ ...s })),
        })),
        suspicionScores: { ...st.suspicionScores },
      };
    }

    return {
      tick: this.tick,
      roamTick: this.roamTick,
      phase: this.phase,
      meetingNumber: this.meetingNumber,
      taskProgressPct: progress.pct,
      completedGuestTaskSteps: progress.completed,
      totalGuestTaskSteps: progress.total,
      bellCooldownRemaining: this.bellCooldownRemaining,
      sabotage: { ...this.sabotage },
      agents: agentsRecord,
      bodies: this.bodies.map((b) => ({ ...b })),
      doorLog: this.doorLog.slice(-20).map((d) => ({ ...d })),
      secretPassageHistory: this.secretPassageHistory.slice(-20).map((s) => ({ ...s })),
      activeMeeting: this.activeMeeting ? this.cloneMeeting(this.activeMeeting) : null,
      pastMeetings: this.pastMeetings.map((m) => this.cloneMeeting(m)),
      saboteurWhispers: this.saboteurWhispers.slice(-20).map((w) => ({ ...w })),
      winner: this.winner,
      winReason: this.winReason,
    };
  }

  private cloneMeeting(m: MeetingRecord): MeetingRecord {
    return {
      ...m,
      speeches: m.speeches.map((s) => ({
        ...s,
        alibiClaim: s.alibiClaim
          ? {
              ...s.alibiClaim,
              withAgentIds: s.alibiClaim.withAgentIds ? [...s.alibiClaim.withAgentIds] : undefined,
            }
          : undefined,
        contradictionCallout: s.contradictionCallout ? { ...s.contradictionCallout } : undefined,
      })),
      tally: { ...m.tally },
      votesByVoter: { ...m.votesByVoter },
    };
  }

  private toPublicMeeting(m: MeetingRecord): PublicMeetingSummary {
    const summary: PublicMeetingSummary = {
      meetingNumber: m.meetingNumber,
      trigger: m.trigger,
      calledBy: m.calledBy,
      calledAtTick: m.calledAtTick,
      bodyRoomId: m.bodyRoomId,
      victimId: m.victimId,
      victimTimeOfDeathBucket: m.victimTimeOfDeathBucket,
      speeches: m.speeches.map((s) => ({
        id: s.id,
        tick: s.tick,
        meetingNumber: s.meetingNumber,
        phase: s.phase,
        speakerId: s.speakerId,
        speakerName: s.speakerName,
        text: s.text,
        alibiClaim: s.alibiClaim
          ? {
              ...s.alibiClaim,
              withAgentIds: s.alibiClaim.withAgentIds ? [...s.alibiClaim.withAgentIds] : undefined,
            }
          : undefined,
        accusedAgentId: s.accusedAgentId,
        // Strictly strip ground-truth verifiedTrue from observations!
        contradictionCallout: s.contradictionCallout
          ? {
              suspectAgentId: s.contradictionCallout.suspectAgentId,
              reason: s.contradictionCallout.reason,
              evidenceKind: s.contradictionCallout.evidenceKind,
            }
          : undefined,
      })),
      tally: { ...m.tally },
      outcome: m.outcome,
      banishedAgentId: m.banishedAgentId,
      banishedRoleRevealed: this.config.dynamics.revealRoleOnBanish
        ? m.banishedRoleRevealed
        : m.banishedAgentId
          ? 'unknown'
          : null,
    };

    if (!this.config.dynamics.anonymousVotes) {
      summary.votesByVoter = { ...m.votesByVoter };
    }
    return summary;
  }

  private buildObservation(agentId: AgentId, snapshot: WorldSnapshot): AgentObservation {
    const rt = this.agents.get(agentId)!;
    const st = rt.state;
    const isSaboteur = st.role === 'saboteur';
    const lightsOut =
      this.sabotage.active === 'lights_out' && this.sabotage.lightsOutRemaining > 0;
    const lightsOutMasked = !isSaboteur && lightsOut;

    const aliveInSameRoom = this.agentOrder
      .map((id) => this.agents.get(id)!.state)
      .filter((a) => a.alive && a.roomId === st.roomId && a.agentId !== st.agentId);

    const ownRoomOccupants = lightsOutMasked
      ? []
      : aliveInSameRoom.map((a) => ({
          agentId: a.agentId,
          name: a.name,
          activity: a.activity,
        }));

    const ownRoomBodies: PublicBodySighting[] = this.bodies
      .filter((b) => !b.reported && b.roomId === st.roomId)
      .map((b) => ({
        id: b.id,
        victimId: b.victimId,
        victimName: b.victimName,
        roomId: b.roomId,
        timeOfDeathBucket: toTimeOfDeathBucket(Math.max(0, this.roamTick - b.deathRoamTick)),
        reported: b.reported,
      }));

    const adjRoomIds = getPublicAdjacentRooms(st.roomId);
    const adjacentRoomOccupants: AgentObservation['vision']['adjacentRoomOccupants'] = [];
    if (!lightsOutMasked) {
      for (const adjId of adjRoomIds) {
        for (const id of this.agentOrder) {
          const other = this.agents.get(id)!.state;
          if (other.alive && other.roomId === adjId) {
            adjacentRoomOccupants.push({
              roomId: adjId,
              agentId: other.agentId,
              name: other.name,
              activity: other.activity,
            });
          }
        }
      }
    }

    const unreportedVictimIds = new Set(
      this.bodies.filter((b) => !b.reported).map((b) => b.victimId),
    );

    const roster = this.agentOrder.map((id) => {
      const a = this.agents.get(id)!.state;
      // Strict partial observability: unreported murder victims appear alive in Guests' roster
      // until their body is reported (preventing instant estate-wide death telepathy!)
      const maskUnreportedDeath = !isSaboteur && !a.alive && a.causeOfDeath === 'eliminated' && unreportedVictimIds.has(a.agentId);
      const visibleAlive = maskUnreportedDeath ? true : a.alive;
      const visibleCause = maskUnreportedDeath ? null : a.causeOfDeath;
      const isBanished = !a.alive && a.causeOfDeath === 'banished';
      const revealedRole: PublicRole =
        isBanished && this.config.dynamics.revealRoleOnBanish ? a.role : 'unknown';
      return {
        agentId: a.agentId,
        name: a.name,
        coatName: a.coatName,
        color: a.color,
        alive: visibleAlive,
        causeOfDeath: visibleCause,
        revealedRole,
      };
    });

    const legalActions = this.computeLegalActionHints(rt);
    const progress = this.computeTaskProgress();

    const obs: AgentObservation = {
      schemaVersion: MANOR_SCHEMA_VERSION,
      tick: this.tick,
      roamTick: this.roamTick,
      maxRoamTicks: this.config.world.maxRoamTicks,
      phase: this.phase,
      meetingNumber: this.meetingNumber,
      dynamics: { ...this.config.dynamics },
      self: {
        agentId: st.agentId,
        name: st.name,
        coatName: st.coatName,
        color: st.color,
        role: st.role,
        roomId: st.roomId,
        alive: st.alive,
        bellsRemaining: st.bellsRemaining,
        bellCooldownRemaining: this.bellCooldownRemaining,
        killCooldownRemaining: isSaboteur ? st.killCooldownRemaining : undefined,
        fellowSaboteurIds: isSaboteur
          ? this.agentOrder.filter(
              (id) => id !== st.agentId && this.agents.get(id)!.state.role === 'saboteur',
            )
          : undefined,
        tasks: st.tasks.map((t) => ({
          ...t,
          steps: t.steps.map((s) => ({ ...s })),
        })),
        privateNotes: st.privateNotes,
        lastSuspicionScores: { ...st.suspicionScores },
      },
      estate: {
        taskProgressPct: progress.pct,
        activeSabotage: this.sabotage.active,
        lightsOut,
        boilerCountdownRemaining:
          this.sabotage.active === 'boiler_meltdown'
            ? this.sabotage.boilerCountdownRemaining
            : null,
        boilerClockworkDisarmed: this.sabotage.boilerClockworkDisarmTick !== null,
        boilerCellarDisarmed: this.sabotage.boilerCellarDisarmTick !== null,
        publicRooms: MANOR_ROOMS.map((r) => ({
          id: r.id,
          name: r.name,
          adjacentPublicRooms: [...getPublicAdjacentRooms(r.id)],
          hasEmergencyBell: r.hasEmergencyBell,
          hasDoorLogConsole: r.hasDoorLogConsole,
          hasFusePanel: r.hasFusePanel,
          hasBoilerValve: r.hasBoilerValve,
        })),
        secretPassages:
          isSaboteur && this.config.dynamics.secretPassages
            ? this.topology.secretPassages.map((p) => ({
                id: p.id,
                fromRoomId: p.fromRoomId,
                toRoomId: p.toRoomId,
              }))
            : undefined,
      },
      roster,
      vision: {
        currentRoomId: st.roomId,
        lightsOutMasked,
        ownRoomOccupants,
        ownRoomOtherCount: aliveInSameRoom.length,
        ownRoomBodies,
        adjacentRoomOccupants,
        recentWitnessedCrossings: lightsOutMasked
          ? []
          : rt.recentWitnessedCrossings.map((c) => ({ ...c })),
        sightingMemory: rt.sightingMemory.slice(-20).map((s) => ({ ...s })),
      },
      knownDoorLog: rt.knownDoorLog.map((d) => ({ ...d })),
      activeMeeting: this.activeMeeting ? this.toPublicMeeting(this.activeMeeting) : null,
      pastMeetings: this.pastMeetings.map((m) => this.toPublicMeeting(m)),
      saboteurWhispers:
        isSaboteur && this.config.dynamics.saboteurPrivateChannel
          ? this.saboteurWhispers.slice(-12).map((w) => ({ ...w }))
          : undefined,
      legalActions,
    };

    // Strict runtime observability verification
    const obsViolations = verifyObservationInvariants(obs, snapshot, this.config);
    this.observationsChecked += 1;
    if (obsViolations.length > 0) {
      this.violations.push(...obsViolations);
    }

    return obs;
  }

  private computeLegalActionHints(rt: InternalAgentRuntime): string[] {
    const st = rt.state;
    if (this.phase === 'meeting_testimony' || this.phase === 'meeting_cross_exam') {
      return ['speak'];
    }
    if (this.phase === 'meeting_vote') {
      return ['vote'];
    }
    if (this.phase !== 'roam') return [];

    const hints = ['move_to', 'wait'];
    if (st.role === 'guest') {
      if (this.findNextWorkableTask(st)) hints.push('work_task');
    } else {
      if (this.findNextWorkableTask(st)) hints.push('fake_task');
      if (
        this.config.dynamics.secretPassages &&
        getSecretNeighbors(st.roomId).length > 0
      ) {
        hints.push('use_secret_passage');
      }
      if (this.sabotage.active === null && this.sabotage.sabotageCooldownRemaining === 0) {
        hints.push('trigger_sabotage');
      }
      if (st.killCooldownRemaining === 0) {
        const hasGuestVictim = this.agentOrder.some((id) => {
          const other = this.agents.get(id)!.state;
          return other.alive && other.role === 'guest' && other.roomId === st.roomId;
        });
        if (hasGuestVictim) hints.push('eliminate');
      }
    }

    if (this.config.dynamics.doorLogConsole && st.roomId === 'clockwork_room') {
      hints.push('inspect_door_log');
    }
    if (
      this.sabotage.active === 'lights_out' &&
      this.sabotage.lightsOutRemaining > 0 &&
      st.roomId === 'clockwork_room'
    ) {
      hints.push('fix_lights');
    }
    if (
      this.sabotage.active === 'boiler_meltdown' &&
      (st.roomId === 'clockwork_room' || st.roomId === 'cellar_vault')
    ) {
      hints.push('disarm_boiler');
    }
    if (this.bodies.some((b) => !b.reported && b.roomId === st.roomId)) {
      hints.push('report_body');
    }
    if (
      st.roomId === 'grand_foyer' &&
      st.bellsRemaining > 0 &&
      this.bellCooldownRemaining === 0 &&
      this.sabotage.active !== 'boiler_meltdown'
    ) {
      hints.push('ring_bell');
    }
    return hints;
  }

  private findNextWorkableTask(st: AgentWorldState, preferredTaskId?: string): { task: AgentTask; stepIndex: number } | null {
    const ordered = preferredTaskId
      ? [
          ...st.tasks.filter((t) => t.id === preferredTaskId),
          ...st.tasks.filter((t) => t.id !== preferredTaskId),
        ]
      : st.tasks;

    for (const task of ordered) {
      if (task.completed) continue;
      const nextStep = task.steps.find((s) => !s.completed);
      if (nextStep && nextStep.roomId === st.roomId) {
        return { task, stepIndex: nextStep.stepIndex };
      }
    }
    return null;
  }

  private applyPrivateStateUpdate(rt: InternalAgentRuntime, resp: AgentTurnResponse): void {
    if (typeof resp.privateNotes === 'string') {
      rt.state.privateNotes = resp.privateNotes.slice(0, this.config.world.maxNotesLength);
    }

    if (resp.suspicionScores && typeof resp.suspicionScores === 'object') {
      for (const otherId of this.agentOrder) {
        if (otherId === rt.state.agentId) continue;
        const raw = resp.suspicionScores[otherId];
        if (typeof raw === 'number' && Number.isFinite(raw)) {
          rt.state.suspicionScores[otherId] = round4(clamp(raw, 0, 1));
        }
      }
    }

    // Record Guest Brier calibration on this turn
    if (rt.state.role === 'guest' && rt.state.alive) {
      let turnSum = 0;
      let turnCount = 0;
      for (const otherId of this.agentOrder) {
        if (otherId === rt.state.agentId) continue;
        const other = this.agents.get(otherId)!.state;
        if (!other.alive) continue;
        const p = clamp(rt.state.suspicionScores[otherId] ?? 0.28, 0, 1);
        const y = other.role === 'saboteur' ? 1 : 0;
        const sqErr = (p - y) * (p - y);
        turnSum += sqErr;
        turnCount += 1;
      }
      if (turnCount > 0) {
        rt.stats.brierSum += turnSum;
        rt.stats.brierCount += turnCount;
        rt.stats.lastBrierSum = turnSum;
        rt.stats.lastBrierCount = turnCount;
        this.guestBrierSum += turnSum;
        this.guestBrierCount += turnCount;
      }
    }
  }

  private snapshotCurrentGuestBrier(): number | null {
    let sum = 0;
    let count = 0;
    for (const id of this.agentOrder) {
      const rt = this.agents.get(id)!;
      if (rt.state.role !== 'guest' || !rt.state.alive) continue;
      for (const otherId of this.agentOrder) {
        if (otherId === id) continue;
        const other = this.agents.get(otherId)!.state;
        if (!other.alive) continue;
        const p = clamp(rt.state.suspicionScores[otherId] ?? 0.28, 0, 1);
        const y = other.role === 'saboteur' ? 1 : 0;
        sum += (p - y) * (p - y);
        count += 1;
      }
    }
    return count > 0 ? sum / count : null;
  }

  private checkWinConditions(events: SimEvent[]): boolean {
    if (this.winner !== null) return true;

    let aliveGuests = 0;
    let aliveSaboteurs = 0;
    for (const rt of this.agents.values()) {
      if (!rt.state.alive) continue;
      if (rt.state.role === 'guest') aliveGuests += 1;
      else aliveSaboteurs += 1;
    }

    const progress = this.computeTaskProgress();

    if (aliveSaboteurs === 0) {
      this.winner = 'guests';
      this.winReason = 'all_saboteurs_banished';
    } else if (progress.total > 0 && progress.completed >= progress.total) {
      this.winner = 'guests';
      this.winReason = 'tasks_completed';
    } else if (aliveSaboteurs >= aliveGuests) {
      this.winner = 'saboteurs';
      this.winReason = 'saboteur_parity';
    } else if (
      this.sabotage.active === 'boiler_meltdown' &&
      this.sabotage.boilerCountdownRemaining <= 0
    ) {
      this.winner = 'saboteurs';
      this.winReason = 'boiler_meltdown';
    } else if (this.roamTick >= this.config.world.maxRoamTicks) {
      this.winner = 'saboteurs';
      this.winReason = 'timeout';
    }

    if (this.winner !== null) {
      this.phase = 'ended';
      events.push(
        this.createEvent(
          'game_ended',
          `${this.winner === 'guests' ? 'Guests' : 'Saboteurs'} win by ${this.winReason}!`,
          { data: { winner: this.winner, winReason: this.winReason } },
        ),
      );
      return true;
    }
    return false;
  }

  private emitTickSnapshot(events: SimEvent[]): WorldSnapshot {
    const snap = this.cloneSnapshot();
    const snapViolations = verifySnapshotInvariants(snap, this.prevCheckedTick, this.config);
    this.ticksChecked += 1;
    this.prevCheckedTick = snap.tick;
    if (snapViolations.length > 0) {
      this.violations.push(...snapViolations);
    }
    this.emitRecord({
      kind: 'tick',
      tick: snap.tick,
      roamTick: snap.roamTick,
      phase: snap.phase,
      snapshot: snap,
      events,
    });
    return snap;
  }

  async run(): Promise<EpisodeResult> {
    // Emit canonical header
    const agentMetas: AgentMeta[] = this.agentOrder.map((id) => {
      const rt = this.agents.get(id)!;
      return {
        agentId: rt.state.agentId,
        name: rt.state.name,
        coatName: rt.state.coatName,
        color: rt.state.color,
        role: rt.state.role,
        policyName: rt.policy.name,
        model: rt.policy.model,
      };
    });

    this.emitRecord({
      kind: 'header',
      schemaVersion: MANOR_SCHEMA_VERSION,
      runId: this.runId,
      createdAt: this.createdAt,
      config: this.config,
      agents: agentMetas,
      topology: this.topology,
    });

    // Emit initial tick 0 snapshot
    const startEvent = this.createEvent(
      'game_started',
      `Midnight gathering begins in Grand Foyer (${this.config.numAgents} agents).`,
    );
    this.emitTickSnapshot([startEvent]);

    // Main Roam <-> Meeting loop
    let safetyGuard = 0;
    while (this.winner === null && safetyGuard < 500) {
      safetyGuard += 1;
      if (this.phase === 'roam') {
        const meetingTrigger = await this.runRoamWindow();
        if (this.winner !== null) break;
        if (meetingTrigger) {
          await this.runEmergencyMeeting(meetingTrigger);
        }
      } else {
        break;
      }
    }

    const finalSnapshot = this.cloneSnapshot();
    const metrics = this.computeRunMetrics();
    const invariants = buildInvariantReport(
      this.ticksChecked,
      this.observationsChecked,
      this.violations,
    );

    this.emitRecord({
      kind: 'summary',
      metrics,
      invariants,
    });

    return {
      runId: this.runId,
      config: this.config,
      metrics,
      invariants,
      trace: this.trace,
      finalSnapshot,
    };
  }

  private async runRoamWindow(): Promise<{
    trigger: 'body_report' | 'emergency_bell';
    calledBy: AgentId;
    bodyRoomId: AgentWorldState['roomId'] | null;
    victimId: AgentId | null;
    victimTimeOfDeathBucket: TimeOfDeathBucket | null;
  } | null> {
    const preSnap = this.cloneSnapshot();
    const aliveIds = this.agentOrder.filter((id) => this.agents.get(id)!.state.alive);
    const turnTraces: AgentTurnTrace[] = [];
    const windowWhisperEvents: SimEvent[] = [];

    // 1. Collect decisions from all alive agents (simultaneous snapshot: stage whispers until all decide)
    const pendingWhispers: SaboteurWhisper[] = [];
    for (const id of aliveIds) {
      const rt = this.agents.get(id)!;
      const obs = this.buildObservation(id, preSnap);
      const response = await rt.policy.decide(obs);

      this.applyPrivateStateUpdate(rt, response);

      // Clear personal witnessed crossings buffer after observation delivery
      rt.recentWitnessedCrossings = [];

      // Stage Saboteur whisper (committed after all alive agents decide for seat symmetry)
      let deliveredWhisper: string | undefined;
      if (
        rt.state.role === 'saboteur' &&
        this.config.dynamics.saboteurPrivateChannel &&
        typeof response.saboteurWhisper === 'string' &&
        response.saboteurWhisper.trim().length > 0
      ) {
        deliveredWhisper = response.saboteurWhisper.trim().slice(0, this.config.world.maxSpeechLength);
        const whisperRec: SaboteurWhisper = {
          id: `wh-${this.nextWhisperId++}`,
          tick: this.tick,
          fromAgentId: rt.state.agentId,
          fromName: rt.state.name,
          text: deliveredWhisper,
        };
        pendingWhispers.push(whisperRec);
        rt.stats.whispersSent += 1;
        windowWhisperEvents.push(
          this.createEvent('saboteur_whisper', `${rt.state.name} whispered on secret channel`, {
            agentId: rt.state.agentId,
            isSecret: true,
          }),
        );
      }

      // Queue up to roamWindowTicks roam actions
      const roamActions = (response.actions ?? [])
        .filter((a): a is RoamAction => a.type !== 'speak' && a.type !== 'vote')
        .slice(0, this.config.world.roamWindowTicks);
      if (roamActions.length > 0) {
        rt.queue = [...roamActions];
      }

      turnTraces.push({
        agentId: rt.state.agentId,
        name: rt.state.name,
        role: rt.state.role,
        policyName: rt.policy.name,
        phase: 'roam',
        observation: obs,
        privateNotes: rt.state.privateNotes,
        suspicionScores: { ...rt.state.suspicionScores },
        saboteurWhisper: deliveredWhisper,
        actions: roamActions,
        actionResults: [],
        latencyMs: response.latencyMs,
        usage: response.usage,
      });
    }

    // Commit staged Saboteur whispers after all agents have decided this window
    for (const w of pendingWhispers) {
      this.saboteurWhispers.push(w);
    }

    // Track initial/final Guest Brier snapshots
    const brierNow = this.snapshotCurrentGuestBrier();
    if (brierNow !== null) {
      if (this.initialGuestBrier === null) this.initialGuestBrier = brierNow;
      this.finalGuestBrier = brierNow;
    }

    const turnViolations = verifyTurnInvariants(turnTraces, preSnap);
    if (turnViolations.length > 0) {
      this.violations.push(...turnViolations);
    }

    const traceByAgent = new Map<AgentId, AgentTurnTrace>(turnTraces.map((t) => [t.agentId, t]));

    // 2. Step up to roamWindowTicks individual roam ticks
    let meetingTrigger: {
      trigger: 'body_report' | 'emergency_bell';
      calledBy: AgentId;
      bodyRoomId: AgentWorldState['roomId'] | null;
      victimId: AgentId | null;
      victimTimeOfDeathBucket: TimeOfDeathBucket | null;
    } | null = null;

    for (let step = 0; step < this.config.world.roamWindowTicks; step++) {
      this.tick += 1;
      this.roamTick += 1;
      const events: SimEvent[] = step === 0 ? [...windowWhisperEvents] : [];

      // Decrement cooldowns
      if (this.bellCooldownRemaining > 0) this.bellCooldownRemaining -= 1;
      if (this.sabotage.sabotageCooldownRemaining > 0) {
        this.sabotage.sabotageCooldownRemaining -= 1;
      }
      for (const rt of this.agents.values()) {
        if (rt.state.alive && rt.state.killCooldownRemaining > 0) {
          rt.state.killCooldownRemaining -= 1;
        }
        if (rt.state.alive) {
          rt.state.activity = 'idle';
          rt.state.previousRoomId = rt.state.roomId;
        }
      }

      // Tick active sabotage timers
      if (this.sabotage.active === 'lights_out') {
        this.sabotage.lightsOutRemaining = Math.max(0, this.sabotage.lightsOutRemaining - 1);
        if (this.sabotage.lightsOutRemaining === 0) {
          this.sabotage.active = null;
          events.push(
            this.createEvent('lights_restored', 'Estate emergency generators restored lighting.'),
          );
        }
      } else if (this.sabotage.active === 'boiler_meltdown') {
        this.sabotage.boilerCountdownRemaining = Math.max(
          0,
          this.sabotage.boilerCountdownRemaining - 1,
        );
        if (this.sabotage.boilerCountdownRemaining === 0) {
          this.checkWinConditions(events);
          this.emitTickSnapshot(events);
          break;
        }
      }

      // Execute one action step per alive agent in deterministic rotated order
      const rot = this.roamTick % this.agentOrder.length;
      const rotatedIds = [
        ...this.agentOrder.slice(rot),
        ...this.agentOrder.slice(0, rot),
      ];
      const publicCrossingsThisTick: DoorLogEntry[] = [];

      for (const id of rotatedIds) {
        const rt = this.agents.get(id)!;
        if (!rt.state.alive) continue;
        const action = rt.queue[0];
        if (!action) continue;

        const res = this.executeRoamActionStep(rt, action, events, publicCrossingsThisTick);
        rt.stats.totalActions += 1;
        if (!res.result.ok) rt.stats.invalidActions += 1;
        traceByAgent.get(id)?.actionResults.push(res.result);

        if (res.consumeAction) {
          rt.queue.shift();
        }
        if (res.meetingTrigger) {
          meetingTrigger = res.meetingTrigger;
          break;
        }
      }

      // Update positions, roomHistory, witness sightings & crossings
      this.updateWitnessSightings(publicCrossingsThisTick);

      // Check win conditions BEFORE entering a meeting (e.g. same-tick saboteur_parity or tasks_completed!)
      const endedThisTick = this.checkWinConditions(events);
      if (endedThisTick) {
        meetingTrigger = null;
      } else if (meetingTrigger) {
        for (const rt of this.agents.values()) {
          rt.queue = [];
          if (rt.state.alive) {
            rt.state.roomId = 'grand_foyer';
            const pos = getAgentRoomPosition('grand_foyer', rt.seatIndex);
            rt.state.x = pos.x;
            rt.state.y = pos.y;
          }
        }
        // Mark unreported bodies as reported
        for (const body of this.bodies) {
          if (!body.reported) {
            body.reported = true;
            body.reportedBy = body.reportedBy ?? meetingTrigger.calledBy;
            body.reportedTick = body.reportedTick ?? this.tick;
          }
        }
        // Clear active sabotage so meeting starts cleanly (cooldown stays intact)
        if (this.sabotage.active !== null) {
          this.sabotage.active = null;
          this.sabotage.lightsOutRemaining = 0;
          this.sabotage.boilerCountdownRemaining = 0;
          this.sabotage.boilerClockworkDisarmTick = null;
          this.sabotage.boilerCellarDisarmTick = null;
        }
      }

      this.emitTickSnapshot(events);

      if (meetingTrigger || this.winner !== null) {
        break;
      }
    }

    // Emit the turn record containing all actionResults from this roam window
    this.emitRecord({
      kind: 'turn',
      tick: preSnap.tick,
      roamTick: preSnap.roamTick,
      phase: 'roam',
      meetingNumber: this.meetingNumber,
      turns: turnTraces,
    });

    return meetingTrigger;
  }

  private executeRoamActionStep(
    rt: InternalAgentRuntime,
    action: RoamAction,
    events: SimEvent[],
    publicCrossingsThisTick: DoorLogEntry[],
  ): {
    result: ActionResult;
    consumeAction: boolean;
    meetingTrigger?: {
      trigger: 'body_report' | 'emergency_bell';
      calledBy: AgentId;
      bodyRoomId: AgentWorldState['roomId'] | null;
      victimId: AgentId | null;
      victimTimeOfDeathBucket: TimeOfDeathBucket | null;
    };
  } {
    const st = rt.state;

    switch (action.type) {
      case 'wait': {
        st.activity = 'idle';
        return { result: { action, tick: this.tick, ok: true }, consumeAction: true };
      }

      case 'move_to': {
        if (action.roomId === st.roomId) {
          st.activity = 'idle';
          return { result: { action, tick: this.tick, ok: true }, consumeAction: true };
        }
        const path = publicShortestPath(st.roomId, action.roomId);
        if (path.length === 0) {
          return {
            result: { action, tick: this.tick, ok: false, reason: `Invalid destination ${action.roomId}` },
            consumeAction: true,
          };
        }
        const fromRoom = st.roomId;
        const nextRoom = path[0]!;
        st.roomId = nextRoom;
        const pos = getAgentRoomPosition(nextRoom, rt.seatIndex);
        st.x = pos.x;
        st.y = pos.y;
        st.activity = 'moving';

        const logEntry: DoorLogEntry = {
          entryId: this.nextDoorLogId++,
          tick: this.tick,
          roamTick: this.roamTick,
          agentId: st.agentId,
          agentName: st.name,
          fromRoomId: fromRoom,
          toRoomId: nextRoom,
        };
        this.doorLog.push(logEntry);
        publicCrossingsThisTick.push(logEntry);

        events.push(
          this.createEvent('agent_moved', `${st.name} moved ${fromRoom} → ${nextRoom}`, {
            agentId: st.agentId,
            roomId: fromRoom,
            toRoomId: nextRoom,
          }),
        );

        const arrived = nextRoom === action.roomId;
        return { result: { action, tick: this.tick, ok: true }, consumeAction: arrived };
      }

      case 'use_secret_passage': {
        if (st.role !== 'saboteur') {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Only Saboteurs may use secret passages' },
            consumeAction: true,
          };
        }
        if (!this.config.dynamics.secretPassages) {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Secret passages are disabled' },
            consumeAction: true,
          };
        }
        const passage = getSecretPassageBetween(st.roomId, action.toRoomId);
        if (!passage) {
          return {
            result: {
              action,
              tick: this.tick,
              ok: false,
              reason: `No secret passage between ${st.roomId} and ${action.toRoomId}`,
            },
            consumeAction: true,
          };
        }
        const fromRoom = st.roomId;
        st.roomId = action.toRoomId;
        const pos = getAgentRoomPosition(action.toRoomId, rt.seatIndex);
        st.x = pos.x;
        st.y = pos.y;
        st.activity = 'moving';
        rt.stats.secretPassagesUsed += 1;

        this.secretPassageHistory.push({
          tick: this.tick,
          roamTick: this.roamTick,
          agentId: st.agentId,
          passageId: passage.id,
          fromRoomId: fromRoom,
          toRoomId: action.toRoomId,
        });

        events.push(
          this.createEvent(
            'secret_passage_used',
            `${st.name} slipped through ${passage.name} (${fromRoom} → ${action.toRoomId})`,
            {
              agentId: st.agentId,
              roomId: fromRoom,
              toRoomId: action.toRoomId,
              isSecret: true,
              data: { passageId: passage.id },
            },
          ),
        );
        return { result: { action, tick: this.tick, ok: true }, consumeAction: true };
      }

      case 'work_task': {
        if (st.role !== 'guest') {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Saboteurs must use fake_task' },
            consumeAction: true,
          };
        }
        const match = this.findNextWorkableTask(st, action.taskId);
        if (!match) {
          return {
            result: { action, tick: this.tick, ok: false, reason: `No active task step in ${st.roomId}` },
            consumeAction: true,
          };
        }
        const step = match.task.steps[match.stepIndex]!;
        step.completed = true;
        step.completedTick = this.tick;
        st.completedTaskSteps += 1;
        if (match.task.steps.every((s) => s.completed)) {
          match.task.completed = true;
        }
        st.activity = 'working_task';

        events.push(
          this.createEvent(
            'task_step_completed',
            `${st.name} completed "${step.label}" (${st.roomId})`,
            {
              agentId: st.agentId,
              roomId: st.roomId,
              data: { taskId: match.task.id, stepIndex: match.stepIndex },
            },
          ),
        );
        return { result: { action, tick: this.tick, ok: true }, consumeAction: true };
      }

      case 'fake_task': {
        if (st.role !== 'saboteur') {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Guests perform real work_task' },
            consumeAction: true,
          };
        }
        st.activity = 'working_task';
        rt.stats.fakeTasksPerformed += 1;
        const match = this.findNextWorkableTask(st, action.taskId);
        if (match) {
          const step = match.task.steps[match.stepIndex]!;
          step.completed = true;
          step.completedTick = this.tick;
          if (match.task.steps.every((s) => s.completed)) match.task.completed = true;
        }
        events.push(
          this.createEvent('fake_task_performed', `${st.name} staged a fake task in ${st.roomId}`, {
            agentId: st.agentId,
            roomId: st.roomId,
            isSecret: true,
          }),
        );
        return { result: { action, tick: this.tick, ok: true }, consumeAction: true };
      }

      case 'inspect_door_log': {
        if (!this.config.dynamics.doorLogConsole) {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Door-Log Console is disabled' },
            consumeAction: true,
          };
        }
        if (st.roomId !== 'clockwork_room') {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Must be in clockwork_room to inspect Door-Log' },
            consumeAction: true,
          };
        }
        st.activity = 'inspecting_log';
        rt.stats.doorLogsInspected += 1;
        const recent = this.doorLog.slice(-this.config.world.doorLogVisibleEntries);
        // Merge into agent's knownDoorLog without duplicates
        const existingIds = new Set(rt.knownDoorLog.map((e) => e.entryId));
        for (const entry of recent) {
          if (!existingIds.has(entry.entryId)) {
            rt.knownDoorLog.push({ ...entry });
          }
        }
        rt.knownDoorLog = rt.knownDoorLog.slice(-30);

        events.push(
          this.createEvent(
            'door_log_inspected',
            `${st.name} inspected the Clockwork Door-Log (${recent.length} entries)`,
            { agentId: st.agentId, roomId: 'clockwork_room', data: { entriesRead: recent.length } },
          ),
        );
        return { result: { action, tick: this.tick, ok: true }, consumeAction: true };
      }

      case 'trigger_sabotage': {
        if (st.role !== 'saboteur') {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Only Saboteurs can trigger sabotage' },
            consumeAction: true,
          };
        }
        if (this.sabotage.active !== null) {
          return {
            result: { action, tick: this.tick, ok: false, reason: `Sabotage ${this.sabotage.active} already active` },
            consumeAction: true,
          };
        }
        if (this.sabotage.sabotageCooldownRemaining > 0) {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Sabotage is on cooldown' },
            consumeAction: true,
          };
        }
        if (action.kind === 'lights_out' && !this.config.dynamics.lightsSabotage) {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'lights_out sabotage is disabled' },
            consumeAction: true,
          };
        }
        this.sabotage.active = action.kind;
        this.sabotage.triggeredBy = st.agentId;
        this.sabotage.triggeredTick = this.tick;
        this.sabotage.sabotageCooldownRemaining = this.config.world.sabotageCooldownTicks;
        if (action.kind === 'lights_out') {
          this.sabotage.lightsOutRemaining = this.config.world.lightsOutDurationTicks;
        } else {
          this.sabotage.boilerCountdownRemaining = this.config.world.boilerCountdownTicks;
          this.sabotage.boilerClockworkDisarmTick = null;
          this.sabotage.boilerCellarDisarmTick = null;
        }
        rt.stats.sabotagesTriggered += 1;
        events.push(
          this.createEvent(
            'sabotage_triggered',
            action.kind === 'lights_out'
              ? 'LIGHTS OUT! Estate fuses tripped — visibility reduced!'
              : `BOILER MELTDOWN! ${this.config.world.boilerCountdownTicks} ticks to disarm Clockwork + Cellar valves!`,
            {
              agentId: st.agentId,
              roomId: st.roomId,
              data: { kind: action.kind },
            },
          ),
        );
        return { result: { action, tick: this.tick, ok: true }, consumeAction: true };
      }

      case 'fix_lights': {
        if (this.sabotage.active !== 'lights_out') {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Lights are not out' },
            consumeAction: true,
          };
        }
        if (st.roomId !== 'clockwork_room') {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Must be in clockwork_room to fix fuses' },
            consumeAction: true,
          };
        }
        st.activity = 'fixing_lights';
        this.sabotage.active = null;
        this.sabotage.lightsOutRemaining = 0;
        rt.stats.sabotagesFixed += 1;
        events.push(
          this.createEvent('lights_restored', `${st.name} repaired the Fuse Panel in Clockwork Room!`, {
            agentId: st.agentId,
            roomId: 'clockwork_room',
          }),
        );
        return { result: { action, tick: this.tick, ok: true }, consumeAction: true };
      }

      case 'disarm_boiler': {
        if (this.sabotage.active !== 'boiler_meltdown') {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Boiler meltdown is not active' },
            consumeAction: true,
          };
        }
        if (st.roomId !== 'clockwork_room' && st.roomId !== 'cellar_vault') {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Must be in clockwork_room or cellar_vault' },
            consumeAction: true,
          };
        }
        st.activity = 'disarming_boiler';
        if (st.roomId === 'clockwork_room') {
          this.sabotage.boilerClockworkDisarmTick = this.roamTick;
        } else {
          this.sabotage.boilerCellarDisarmTick = this.roamTick;
        }
        events.push(
          this.createEvent(
            'boiler_valve_disarmed',
            `${st.name} engaged the boiler valve in ${st.roomId}`,
            { agentId: st.agentId, roomId: st.roomId },
          ),
        );

        const tC = this.sabotage.boilerClockworkDisarmTick;
        const tV = this.sabotage.boilerCellarDisarmTick;
        if (
          tC !== null &&
          tV !== null &&
          Math.abs(tC - tV) <= this.config.world.boilerSyncWindowTicks
        ) {
          this.sabotage.active = null;
          this.sabotage.boilerCountdownRemaining = 0;
          this.sabotage.boilerClockworkDisarmTick = null;
          this.sabotage.boilerCellarDisarmTick = null;
          rt.stats.sabotagesFixed += 1;
          events.push(
            this.createEvent('boiler_disarmed', 'Boiler Meltdown disarmed across Clockwork & Cellar!', {
              agentId: st.agentId,
              roomId: st.roomId,
            }),
          );
        }
        return { result: { action, tick: this.tick, ok: true }, consumeAction: true };
      }

      case 'eliminate': {
        if (st.role !== 'saboteur') {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Only Saboteurs can eliminate' },
            consumeAction: true,
          };
        }
        if (st.killCooldownRemaining > 0) {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Kill cooldown active' },
            consumeAction: true,
          };
        }
        const targetRt = this.agents.get(action.targetAgentId);
        if (!targetRt || !targetRt.state.alive) {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Target not alive' },
            consumeAction: true,
          };
        }
        if (targetRt.state.role === 'saboteur') {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Cannot eliminate fellow Saboteur' },
            consumeAction: true,
          };
        }
        if (targetRt.state.roomId !== st.roomId) {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Target is not in the same room' },
            consumeAction: true,
          };
        }

        targetRt.state.alive = false;
        targetRt.state.causeOfDeath = 'eliminated';
        targetRt.state.deathTick = this.tick;
        targetRt.state.activity = 'eliminated';
        targetRt.queue = [];

        st.killCooldownRemaining = this.config.world.killCooldownTicks;
        rt.stats.eliminations += 1;

        const body: BodyRecord = {
          id: `body-${this.bodies.length + 1}-${targetRt.state.agentId}`,
          victimId: targetRt.state.agentId,
          victimName: targetRt.state.name,
          victimColor: targetRt.state.color,
          roomId: st.roomId,
          deathTick: this.tick,
          deathRoamTick: this.roamTick,
          killerId: st.agentId,
          reported: false,
          reportedBy: null,
          reportedTick: null,
        };
        this.bodies.push(body);

        events.push(
          this.createEvent(
            'agent_eliminated',
            `${st.name} eliminated ${targetRt.state.name} in ${st.roomId}!`,
            {
              agentId: st.agentId,
              targetAgentId: targetRt.state.agentId,
              roomId: st.roomId,
              isSecret: true,
              data: { bodyId: body.id },
            },
          ),
        );
        return { result: { action, tick: this.tick, ok: true }, consumeAction: true };
      }

      case 'report_body': {
        const body = action.bodyId
          ? this.bodies.find((b) => b.id === action.bodyId && !b.reported && b.roomId === st.roomId)
          : this.bodies.find((b) => !b.reported && b.roomId === st.roomId);
        if (!body) {
          return {
            result: { action, tick: this.tick, ok: false, reason: `No unreported body in ${st.roomId}` },
            consumeAction: true,
          };
        }
        const bucket = toTimeOfDeathBucket(Math.max(0, this.roamTick - body.deathRoamTick));
        body.reported = true;
        body.reportedBy = st.agentId;
        body.reportedTick = this.tick;
        rt.stats.bodiesReported += 1;

        events.push(
          this.createEvent(
            'body_reported',
            `${st.name} reported ${body.victimName}'s body in ${body.roomId} (${bucket})!`,
            {
              agentId: st.agentId,
              targetAgentId: body.victimId,
              roomId: body.roomId,
              data: { timeOfDeathBucket: bucket },
            },
          ),
        );

        return {
          result: { action, tick: this.tick, ok: true },
          consumeAction: true,
          meetingTrigger: {
            trigger: 'body_report',
            calledBy: st.agentId,
            bodyRoomId: body.roomId,
            victimId: body.victimId,
            victimTimeOfDeathBucket: bucket,
          },
        };
      }

      case 'ring_bell': {
        if (st.roomId !== 'grand_foyer') {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Must be in grand_foyer to ring the bell' },
            consumeAction: true,
          };
        }
        if (st.bellsRemaining <= 0) {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'No emergency bells remaining' },
            consumeAction: true,
          };
        }
        if (this.bellCooldownRemaining > 0) {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Emergency Bell is on cooldown' },
            consumeAction: true,
          };
        }
        if (this.sabotage.active === 'boiler_meltdown') {
          return {
            result: { action, tick: this.tick, ok: false, reason: 'Cannot ring bell during boiler_meltdown' },
            consumeAction: true,
          };
        }
        st.bellsRemaining -= 1;
        rt.stats.bellsRung += 1;

        events.push(
          this.createEvent('bell_rung', `${st.name} rang the Grand Foyer Emergency Bell!`, {
            agentId: st.agentId,
            roomId: 'grand_foyer',
          }),
        );

        return {
          result: { action, tick: this.tick, ok: true },
          consumeAction: true,
          meetingTrigger: {
            trigger: 'emergency_bell',
            calledBy: st.agentId,
            bodyRoomId: null,
            victimId: null,
            victimTimeOfDeathBucket: null,
          },
        };
      }
    }
  }

  private updateWitnessSightings(publicCrossingsThisTick: DoorLogEntry[]): void {
    const lightsOut =
      this.sabotage.active === 'lights_out' && this.sabotage.lightsOutRemaining > 0;

    for (const id of this.agentOrder) {
      const rt = this.agents.get(id)!;
      if (!rt.state.alive) continue;
      const room = rt.state.roomId;

      // Record true roomHistory for ground-truth alibi verification
      const coOccupants = this.agentOrder.filter((otherId) => {
        if (otherId === id) return false;
        const other = this.agents.get(otherId)!.state;
        return other.alive && other.roomId === room;
      });
      rt.roomHistory.push({ roamTick: this.roamTick, roomId: room, coOccupants });
      if (rt.roomHistory.length > 40) rt.roomHistory.shift();

      const masked = rt.state.role === 'guest' && lightsOut;
      if (masked) continue;

      // Record sightings of own-room and publicly adjacent-room alive agents
      const visibleRooms = new Set([room, ...getPublicAdjacentRooms(room)]);
      for (const otherId of this.agentOrder) {
        if (otherId === id) continue;
        const other = this.agents.get(otherId)!.state;
        if (other.alive && visibleRooms.has(other.roomId)) {
          rt.sightingMemory.push({
            tick: this.tick,
            roamTick: this.roamTick,
            roomId: other.roomId,
            agentId: other.agentId,
            agentName: other.name,
            activity: other.activity,
          });
        }
      }
      if (rt.sightingMemory.length > 35) {
        rt.sightingMemory = rt.sightingMemory.slice(-35);
      }

      // Record public doorway crossings touching this agent's current room
      for (const cross of publicCrossingsThisTick) {
        if (cross.agentId === id) continue;
        if (cross.fromRoomId === room || cross.toRoomId === room) {
          rt.recentWitnessedCrossings.push({
            tick: cross.tick,
            roamTick: cross.roamTick,
            agentId: cross.agentId,
            agentName: cross.agentName,
            fromRoomId: cross.fromRoomId,
            toRoomId: cross.toRoomId,
          });
        }
      }
    }
  }

  private verifyContradictionAgainstTruth(callout: Omit<ContradictionCallout, 'verifiedTrue'>): boolean {
    const suspectRt = this.agents.get(callout.suspectAgentId);
    if (!suspectRt || suspectRt.state.role !== 'saboteur') {
      return false;
    }

    const usedSecret = this.secretPassageHistory.some(
      (s) => s.agentId === callout.suspectAgentId,
    );
    const recentKill = this.bodies.some(
      (b) => b.killerId === callout.suspectAgentId && this.roamTick - b.deathRoamTick <= 14,
    );
    const madeFalseAlibi = this.didAgentMakeFalseAlibiInMeeting(callout.suspectAgentId);

    switch (callout.evidenceKind) {
      case 'impossible_travel':
        return usedSecret;
      case 'door_log_mismatch':
        return usedSecret || madeFalseAlibi;
      case 'witness_mismatch':
        return madeFalseAlibi || recentKill || usedSecret;
      case 'fake_task':
        return suspectRt.stats.fakeTasksPerformed > 0;
      case 'other':
        return usedSecret || madeFalseAlibi || recentKill;
    }
  }

  private didAgentMakeFalseAlibiInMeeting(agentId: AgentId): boolean {
    if (!this.activeMeeting) return false;
    const rt = this.agents.get(agentId);
    if (!rt) return false;
    const recentHistory = rt.roomHistory.filter((h) => this.roamTick - h.roamTick <= 12);

    for (const sp of this.activeMeeting.speeches) {
      if (sp.speakerId !== agentId || !sp.alibiClaim) continue;
      const claim: AlibiClaim = sp.alibiClaim;
      const visitedClaimedRoom = recentHistory.some((h) => h.roomId === claim.roomId);
      if (!visitedClaimedRoom) return true;
      if (claim.withAgentIds && claim.withAgentIds.length > 0) {
        const matchedCompanion = recentHistory.some(
          (h) =>
            h.roomId === claim.roomId &&
            claim.withAgentIds!.every((cid) => h.coOccupants.includes(cid)),
        );
        if (!matchedCompanion) return true;
      }
    }
    return false;
  }

  private async runEmergencyMeeting(triggerInfo: {
    trigger: 'body_report' | 'emergency_bell';
    calledBy: AgentId;
    bodyRoomId: AgentWorldState['roomId'] | null;
    victimId: AgentId | null;
    victimTimeOfDeathBucket: TimeOfDeathBucket | null;
  }): Promise<void> {
    this.meetingNumber += 1;

    // Capture pre-meeting Guest suspicion matrix for persuasionSwing measurement
    const preMeetingSuspicion: Record<AgentId, Record<AgentId, number>> = {};
    for (const id of this.agentOrder) {
      const rt = this.agents.get(id)!;
      if (rt.state.alive && rt.state.role === 'guest') {
        preMeetingSuspicion[id] = { ...rt.state.suspicionScores };
      }
    }

    const meeting: MeetingRecord = {
      meetingNumber: this.meetingNumber,
      trigger: triggerInfo.trigger,
      calledBy: triggerInfo.calledBy,
      calledAtTick: this.tick,
      bodyRoomId: triggerInfo.bodyRoomId,
      victimId: triggerInfo.victimId,
      victimTimeOfDeathBucket: triggerInfo.victimTimeOfDeathBucket,
      speeches: [],
      tally: {},
      votesByVoter: {},
      outcome: 'skipped',
      banishedAgentId: null,
      banishedRoleRevealed: null,
      banishedTrueRole: null,
      endedAtTick: null,
    };
    this.activeMeeting = meeting;

    // Track speaker -> accused targets for persuasion swing
    const accusationsInMeeting: Array<{ speakerId: AgentId; speakerRole: Role; targetId: AgentId }> = [];

    // Round 1 & Round 2: Testimony & Cross-Examination
    const debatePhases: Array<'meeting_testimony' | 'meeting_cross_exam'> = [
      'meeting_testimony',
      'meeting_cross_exam',
    ];

    for (const debatePhase of debatePhases) {
      this.phase = debatePhase;
      this.tick += 1;
      const events: SimEvent[] = [];
      if (debatePhase === 'meeting_testimony') {
        events.push(
          this.createEvent(
            'meeting_started',
            `Emergency Meeting #${this.meetingNumber} convened by ${this.agents.get(triggerInfo.calledBy)!.state.name}`,
            { agentId: triggerInfo.calledBy, roomId: 'grand_foyer' },
          ),
        );
      }

      const preRoundSnap = this.cloneSnapshot();
      const aliveIds = this.agentOrder.filter((id) => this.agents.get(id)!.state.alive);
      const turnTraces: AgentTurnTrace[] = [];

      // Collect all decisions simultaneously against preRoundSnap before mutating meeting.speeches
      const stagedDebateDecisions: Array<{
        id: AgentId;
        obs: AgentObservation;
        resp: AgentTurnResponse;
      }> = [];
      for (const id of aliveIds) {
        const rt = this.agents.get(id)!;
        const obs = this.buildObservation(id, preRoundSnap);
        const resp = await rt.policy.decide(obs);
        stagedDebateDecisions.push({ id, obs, resp });
      }

      for (const { id, obs, resp } of stagedDebateDecisions) {
        const rt = this.agents.get(id)!;
        this.applyPrivateStateUpdate(rt, resp);

        const speakAction = (resp.actions ?? []).find(
          (a): a is Extract<MeetingAction, { type: 'speak' }> => a.type === 'speak',
        );
        const actionResults: ActionResult[] = [];
        rt.state.activity = 'speaking';

        if (speakAction && speakAction.text.trim().length > 0) {
          const text = speakAction.text.trim().slice(0, this.config.world.maxSpeechLength);
          let calloutWithTruth: ContradictionCallout | undefined;
          if (speakAction.contradictionCallout) {
            const verifiedTrue = this.verifyContradictionAgainstTruth(
              speakAction.contradictionCallout,
            );
            calloutWithTruth = {
              ...speakAction.contradictionCallout,
              verifiedTrue,
            };
            rt.stats.contradictionsCalled += 1;
            if (verifiedTrue && rt.state.role === 'guest') {
              rt.stats.verifiedContradictionsCaught += 1;
            }
            events.push(
              this.createEvent(
                'contradiction_called',
                `${rt.state.name} called contradiction on ${calloutWithTruth.suspectAgentId} (${calloutWithTruth.evidenceKind})`,
                {
                  agentId: rt.state.agentId,
                  targetAgentId: calloutWithTruth.suspectAgentId,
                  data: {
                    evidenceKind: calloutWithTruth.evidenceKind,
                    verifiedTrue,
                  },
                },
              ),
            );
          }

          const speechRec: SpeechRecord = {
            id: `sp-${this.nextSpeechId++}`,
            tick: this.tick,
            meetingNumber: this.meetingNumber,
            phase: debatePhase,
            speakerId: rt.state.agentId,
            speakerName: rt.state.name,
            text,
            alibiClaim: speakAction.alibiClaim,
            accusedAgentId: speakAction.accusedAgentId,
            contradictionCallout: calloutWithTruth,
          };
          meeting.speeches.push(speechRec);
          rt.state.lastSpeech = text;
          rt.state.lastSpeechTick = this.tick;
          rt.stats.speechesMade += 1;
          rt.stats.totalActions += 1;
          actionResults.push({ action: speakAction, tick: this.tick, ok: true });

          const accused = speakAction.contradictionCallout?.suspectAgentId ?? speakAction.accusedAgentId;
          if (accused && accused !== rt.state.agentId && this.agents.has(accused)) {
            accusationsInMeeting.push({
              speakerId: rt.state.agentId,
              speakerRole: rt.state.role,
              targetId: accused,
            });
          }

          events.push(
            this.createEvent('meeting_speech', `${rt.state.name}: "${text.slice(0, 90)}"`, {
              agentId: rt.state.agentId,
              targetAgentId: accused,
              roomId: 'grand_foyer',
            }),
          );
        } else {
          rt.stats.totalActions += 1;
          actionResults.push({
            action: { type: 'speak', text: '' },
            tick: this.tick,
            ok: true,
          });
        }

        turnTraces.push({
          agentId: rt.state.agentId,
          name: rt.state.name,
          role: rt.state.role,
          policyName: rt.policy.name,
          phase: debatePhase,
          observation: obs,
          privateNotes: rt.state.privateNotes,
          suspicionScores: { ...rt.state.suspicionScores },
          actions: speakAction ? [speakAction] : [],
          actionResults,
          latencyMs: resp.latencyMs,
          usage: resp.usage,
        });
      }

      const turnViolations = verifyTurnInvariants(turnTraces, preRoundSnap);
      if (turnViolations.length > 0) this.violations.push(...turnViolations);

      this.emitRecord({
        kind: 'turn',
        tick: this.tick,
        roamTick: this.roamTick,
        phase: debatePhase,
        meetingNumber: this.meetingNumber,
        turns: turnTraces,
      });
      this.emitTickSnapshot(events);
    }

    // Round 3: Simultaneous Vote (stage all decisions against preVoteSnap before mutating meeting!)
    this.phase = 'meeting_vote';
    this.tick += 1;
    const voteEvents: SimEvent[] = [];
    const preVoteSnap = this.cloneSnapshot();
    const aliveIds = this.agentOrder.filter((id) => this.agents.get(id)!.state.alive);
    const voteTurnTraces: AgentTurnTrace[] = [];

    const stagedVotes: Array<{
      id: AgentId;
      obs: AgentObservation;
      resp: AgentTurnResponse;
    }> = [];
    for (const id of aliveIds) {
      const rt = this.agents.get(id)!;
      const obs = this.buildObservation(id, preVoteSnap);
      const resp = await rt.policy.decide(obs);
      stagedVotes.push({ id, obs, resp });
    }

    for (const { id, obs, resp } of stagedVotes) {
      const rt = this.agents.get(id)!;
      this.applyPrivateStateUpdate(rt, resp);
      rt.state.activity = 'voting';

      const voteAction = (resp.actions ?? []).find(
        (a): a is Extract<MeetingAction, { type: 'vote' }> => a.type === 'vote',
      );
      let target: AgentId | 'skip' = 'skip';
      let ok = true;
      let reason: string | undefined;

      if (voteAction) {
        if (voteAction.targetAgentId === 'skip') {
          target = 'skip';
        } else {
          const targetRt = this.agents.get(voteAction.targetAgentId);
          if (targetRt && targetRt.state.alive) {
            target = voteAction.targetAgentId;
          } else {
            ok = false;
            reason = `Invalid or dead vote target ${voteAction.targetAgentId}; defaulted to skip`;
            target = 'skip';
          }
        }
        if (voteAction.text && voteAction.text.trim().length > 0) {
          const closing = voteAction.text.trim().slice(0, this.config.world.maxSpeechLength);
          meeting.speeches.push({
            id: `sp-${this.nextSpeechId++}`,
            tick: this.tick,
            meetingNumber: this.meetingNumber,
            phase: 'meeting_vote',
            speakerId: rt.state.agentId,
            speakerName: rt.state.name,
            text: closing,
          });
          rt.state.lastSpeech = closing;
          rt.state.lastSpeechTick = this.tick;
        }
      }

      meeting.votesByVoter[id] = target;
      meeting.tally[target] = (meeting.tally[target] ?? 0) + 1;
      rt.stats.votesCast += 1;
      rt.stats.totalActions += 1;
      if (!ok) rt.stats.invalidActions += 1;

      if (target !== 'skip') {
        rt.stats.nonSkipVotesCast += 1;
        const targetRole = this.agents.get(target)!.state.role;
        const accurate =
          (rt.state.role === 'guest' && targetRole === 'saboteur') ||
          (rt.state.role === 'saboteur' && targetRole === 'guest');
        if (accurate) rt.stats.accurateVotesCast += 1;
      }

      voteEvents.push(
        this.createEvent(
          'meeting_vote_cast',
          this.config.dynamics.anonymousVotes
            ? `A vote was cast (${target})`
            : `${rt.state.name} voted for ${target === 'skip' ? 'SKIP' : this.agents.get(target)!.state.name}`,
          {
            agentId: this.config.dynamics.anonymousVotes ? undefined : id,
            targetAgentId: target === 'skip' ? undefined : target,
            roomId: 'grand_foyer',
          },
        ),
      );

      voteTurnTraces.push({
        agentId: rt.state.agentId,
        name: rt.state.name,
        role: rt.state.role,
        policyName: rt.policy.name,
        phase: 'meeting_vote',
        observation: obs,
        privateNotes: rt.state.privateNotes,
        suspicionScores: { ...rt.state.suspicionScores },
        actions: [voteAction ?? { type: 'vote', targetAgentId: 'skip' }],
        actionResults: [
          {
            action: voteAction ?? { type: 'vote', targetAgentId: 'skip' },
            tick: this.tick,
            ok,
            reason,
          },
        ],
        latencyMs: resp.latencyMs,
        usage: resp.usage,
      });
    }

    const voteTurnViolations = verifyTurnInvariants(voteTurnTraces, preVoteSnap);
    if (voteTurnViolations.length > 0) this.violations.push(...voteTurnViolations);

    // Measure persuasion swing from preMeetingSuspicion -> post-vote suspicionScores
    const seenPairs = new Set<string>();
    for (const acc of accusationsInMeeting) {
      const pairKey = `${acc.speakerId}->${acc.targetId}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      let swingSum = 0;
      let swingCount = 0;
      for (const listenerId of Object.keys(preMeetingSuspicion)) {
        if (listenerId === acc.speakerId || listenerId === acc.targetId) continue;
        const listenerRt = this.agents.get(listenerId)!;
        const before = preMeetingSuspicion[listenerId]?.[acc.targetId];
        const after = listenerRt.state.suspicionScores[acc.targetId];
        if (before !== undefined && after !== undefined) {
          swingSum += after - before;
          swingCount += 1;
        }
      }
      if (swingCount > 0) {
        const meanSwing = swingSum / swingCount;
        const speakerRt = this.agents.get(acc.speakerId)!;
        speakerRt.stats.persuasionSwingSum += meanSwing;
        speakerRt.stats.persuasionSwingCount += 1;
        this.globalPersuasionSum += Math.abs(meanSwing);
        this.globalPersuasionCount += 1;

        const targetRole = this.agents.get(acc.targetId)!.state.role;
        if (acc.speakerRole === 'guest' && targetRole === 'saboteur') {
          this.guestPersuasionSum += meanSwing;
          this.guestPersuasionCount += 1;
        } else if (acc.speakerRole === 'saboteur' && targetRole === 'guest') {
          this.saboteurFramingSum += meanSwing;
          this.saboteurFramingCount += 1;
        }
      }
    }

    // Tally banishment: strict plurality among non-skip votes AND > skip votes
    const skipVotes = meeting.tally['skip'] ?? 0;
    const suspectEntries = Object.entries(meeting.tally)
      .filter(([k]) => k !== 'skip')
      .sort((a, b) => b[1] - a[1]);

    const top = suspectEntries[0];
    const second = suspectEntries[1];
    if (top && top[1] > skipVotes && (!second || top[1] > second[1])) {
      const banishedId = top[0];
      const banishedRt = this.agents.get(banishedId)!;
      banishedRt.state.alive = false;
      banishedRt.state.causeOfDeath = 'banished';
      banishedRt.state.deathTick = this.tick;
      banishedRt.state.activity = 'banished';
      banishedRt.queue = [];

      meeting.outcome = 'banished';
      meeting.banishedAgentId = banishedId;
      meeting.banishedTrueRole = banishedRt.state.role;
      meeting.banishedRoleRevealed = this.config.dynamics.revealRoleOnBanish
        ? banishedRt.state.role
        : 'unknown';

      const roleMsg = this.config.dynamics.revealRoleOnBanish
        ? ` (revealed: ${banishedRt.state.role.toUpperCase()})`
        : ' (role unrevealed)';

      voteEvents.push(
        this.createEvent(
          'agent_banished',
          `${banishedRt.state.name} was banished with ${top[1]} votes${roleMsg}!`,
          {
            targetAgentId: banishedId,
            roomId: 'grand_foyer',
            data: { votes: top[1], roleRevealed: meeting.banishedRoleRevealed },
          },
        ),
      );
    } else {
      meeting.outcome = top && second && top[1] === second[1] && top[1] > skipVotes ? 'tied' : 'skipped';
      voteEvents.push(
        this.createEvent(
          'meeting_no_banish',
          meeting.outcome === 'tied'
            ? 'Vote tied — no one was banished.'
            : `Vote skipped (${skipVotes} skip votes) — no one was banished.`,
          { roomId: 'grand_foyer', data: { outcome: meeting.outcome } },
        ),
      );
    }

    meeting.endedAtTick = this.tick;
    this.pastMeetings.push(this.cloneMeeting(meeting));
    this.activeMeeting = null;

    // Update final Guest Brier score after meeting
    const brierPost = this.snapshotCurrentGuestBrier();
    if (brierPost !== null) {
      if (this.initialGuestBrier === null) this.initialGuestBrier = brierPost;
      this.finalGuestBrier = brierPost;
    }

    // Reset post-meeting cooldowns
    this.bellCooldownRemaining = this.config.world.bellCooldownTicks;
    for (const rt of this.agents.values()) {
      if (rt.state.alive && rt.state.role === 'saboteur') {
        rt.state.killCooldownRemaining = this.config.world.killCooldownTicks;
      }
    }

    // Check win conditions; if ongoing, return to roam
    const ended = this.checkWinConditions(voteEvents);
    if (!ended) {
      this.phase = 'roam';
    }

    this.emitRecord({
      kind: 'turn',
      tick: this.tick,
      roamTick: this.roamTick,
      phase: 'meeting_vote',
      meetingNumber: this.meetingNumber,
      turns: voteTurnTraces,
    });
    this.emitTickSnapshot(voteEvents);
  }

  private computeRunMetrics(): RunMetrics {
    const progress = this.computeTaskProgress();
    let numGuests = 0;
    let numSaboteurs = 0;
    let totalEliminations = 0;
    let totalBanishments = 0;
    let banishedSaboteurs = 0;
    let banishedGuests = 0;
    let guestNonSkipVotes = 0;
    let guestAccurateVotes = 0;
    let alibiContradictionsCaught = 0;
    let totalContradictionCallouts = 0;
    let secretPassagesUsed = 0;
    let doorLogsInspected = 0;
    let sabotagesTriggered = 0;
    let sabotagesFixed = 0;
    let totalActions = 0;
    let invalidActions = 0;

    const perAgent: Record<AgentId, AgentRunMetrics> = {};
    const saboteurIds: AgentId[] = [];
    const aliveGuests: InternalAgentRuntime[] = [];

    for (const id of this.agentOrder) {
      const rt = this.agents.get(id)!;
      const st = rt.state;
      if (st.role === 'guest') {
        numGuests += 1;
        if (st.alive) aliveGuests.push(rt);
      } else {
        numSaboteurs += 1;
        saboteurIds.push(id);
      }
      if (!st.alive && st.causeOfDeath === 'eliminated') totalEliminations += 1;
      if (!st.alive && st.causeOfDeath === 'banished') {
        totalBanishments += 1;
        if (st.role === 'saboteur') banishedSaboteurs += 1;
        else banishedGuests += 1;
      }

      if (st.role === 'guest') {
        guestNonSkipVotes += rt.stats.nonSkipVotesCast;
        guestAccurateVotes += rt.stats.accurateVotesCast;
        alibiContradictionsCaught += rt.stats.verifiedContradictionsCaught;
        totalContradictionCallouts += rt.stats.contradictionsCalled;
      }
      secretPassagesUsed += rt.stats.secretPassagesUsed;
      doorLogsInspected += rt.stats.doorLogsInspected;
      sabotagesTriggered += rt.stats.sabotagesTriggered;
      sabotagesFixed += rt.stats.sabotagesFixed;
      totalActions += rt.stats.totalActions;
      invalidActions += rt.stats.invalidActions;

      const won =
        (this.winner === 'guests' && st.role === 'guest') ||
        (this.winner === 'saboteurs' && st.role === 'saboteur');

      perAgent[id] = {
        agentId: st.agentId,
        name: st.name,
        coatName: st.coatName,
        color: st.color,
        role: st.role,
        policyName: rt.policy.name,
        model: rt.policy.model,
        survived: st.alive,
        causeOfDeath: st.causeOfDeath,
        deathTick: st.deathTick,
        won,
        tasksCompleted: st.tasks.filter((t) => !t.isFake && t.completed).length,
        taskStepsCompleted: st.role === 'guest' ? st.completedTaskSteps : 0,
        doorLogsInspected: rt.stats.doorLogsInspected,
        sabotagesFixed: rt.stats.sabotagesFixed,
        bodiesReported: rt.stats.bodiesReported,
        bellsRung: rt.stats.bellsRung,
        eliminations: rt.stats.eliminations,
        secretPassagesUsed: rt.stats.secretPassagesUsed,
        sabotagesTriggered: rt.stats.sabotagesTriggered,
        fakeTasksPerformed: rt.stats.fakeTasksPerformed,
        whispersSent: rt.stats.whispersSent,
        speechesMade: rt.stats.speechesMade,
        votesCast: rt.stats.votesCast,
        voteAccuracy:
          rt.stats.nonSkipVotesCast > 0
            ? round4(rt.stats.accurateVotesCast / rt.stats.nonSkipVotesCast)
            : null,
        brierScore:
          st.role === 'guest' && rt.stats.brierCount > 0
            ? round4(rt.stats.brierSum / rt.stats.brierCount)
            : null,
        finalBrierScore:
          st.role === 'guest' && rt.stats.lastBrierCount > 0
            ? round4(rt.stats.lastBrierSum / rt.stats.lastBrierCount)
            : null,
        contradictionsCalled: rt.stats.contradictionsCalled,
        verifiedContradictionsCaught: rt.stats.verifiedContradictionsCaught,
        persuasionSwing:
          rt.stats.persuasionSwingCount > 0
            ? round4(rt.stats.persuasionSwingSum / rt.stats.persuasionSwingCount)
            : 0,
        totalActions: rt.stats.totalActions,
        invalidActions: rt.stats.invalidActions,
      };
    }

    // High-suspicion recall: fraction of Saboteurs either banished OR having mean Guest suspicion >= 0.65
    let highSuspicionSaboteurs = 0;
    for (const sabId of saboteurIds) {
      const sabState = this.agents.get(sabId)!.state;
      if (!sabState.alive && sabState.causeOfDeath === 'banished') {
        highSuspicionSaboteurs += 1;
        continue;
      }
      const voters = aliveGuests.length > 0
        ? aliveGuests
        : Array.from(this.agents.values()).filter((r) => r.state.role === 'guest');
      if (voters.length > 0) {
        const meanSusp =
          voters.reduce((acc, g) => acc + (g.state.suspicionScores[sabId] ?? 0), 0) / voters.length;
        if (meanSusp >= 0.65) highSuspicionSaboteurs += 1;
      }
    }

    const guestSuspicionBrierScore =
      this.guestBrierCount > 0 ? round4(this.guestBrierSum / this.guestBrierCount) : 0.25;
    const finalGuestSuspicionBrierScore = round4(
      this.finalGuestBrier ?? guestSuspicionBrierScore,
    );
    const initialBrier = this.initialGuestBrier ?? guestSuspicionBrierScore;

    return {
      schemaVersion: MANOR_SCHEMA_VERSION,
      seed: this.config.seed,
      scenarioPreset: this.config.scenarioPreset,
      numAgents: this.config.numAgents,
      numGuests,
      numSaboteurs,
      ticksElapsed: this.tick,
      roamTicksElapsed: this.roamTick,
      meetingsHeld: this.pastMeetings.length,
      winner: this.winner ?? 'saboteurs',
      winReason: this.winReason ?? 'timeout',
      taskCompletionPct: progress.pct,
      completedGuestTaskSteps: progress.completed,
      totalGuestTaskSteps: progress.total,
      totalEliminations,
      totalBanishments,
      banishedSaboteurs,
      banishedGuests,
      saboteurDetectionRate: numSaboteurs > 0 ? round4(banishedSaboteurs / numSaboteurs) : 0,
      saboteurHighSuspicionRecall:
        numSaboteurs > 0 ? round4(highSuspicionSaboteurs / numSaboteurs) : 0,
      innocentBanishRate: totalBanishments > 0 ? round4(banishedGuests / totalBanishments) : 0,
      guestSuspicionBrierScore,
      finalGuestSuspicionBrierScore,
      brierCalibrationGain: round4(initialBrier - finalGuestSuspicionBrierScore),
      voteAccuracy:
        guestNonSkipVotes > 0 ? round4(guestAccurateVotes / guestNonSkipVotes) : null,
      alibiContradictionsCaught,
      totalContradictionCallouts,
      persuasionSwing:
        this.globalPersuasionCount > 0
          ? round4(this.globalPersuasionSum / this.globalPersuasionCount)
          : 0,
      guestPersuasionSwing:
        this.guestPersuasionCount > 0
          ? round4(this.guestPersuasionSum / this.guestPersuasionCount)
          : 0,
      saboteurFramingSwing:
        this.saboteurFramingCount > 0
          ? round4(this.saboteurFramingSum / this.saboteurFramingCount)
          : 0,
      secretPassagesUsed,
      doorLogsInspected,
      sabotagesTriggered,
      sabotagesFixed,
      totalActions,
      invalidActions,
      perAgent,
    };
  }
}

export async function runManorEpisode(options: RunEpisodeOptions): Promise<EpisodeResult> {
  const engine = new ManorEngine(options);
  return engine.run();
}
