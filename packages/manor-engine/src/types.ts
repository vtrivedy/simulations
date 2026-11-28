/**
 * MANOR Canonical Types & Trace Schema (manor.v1)
 * Spatial Social Deduction & Forensic Alibi World (Among Us × Knives Out × Clue)
 * Zero external dependencies — shared by Node/Bun headless engine, harness, and browser viewer.
 */

export const MANOR_SCHEMA_VERSION = 'manor.v1' as const;

export type AgentId = string;

export type RoomId =
  | 'grand_foyer'
  | 'library'
  | 'conservatory'
  | 'kitchen'
  | 'dining_hall'
  | 'cellar_vault'
  | 'clockwork_room'
  | 'study';

export type DoorwayId = string;
export type SecretPassageId = string;
export type TaskId = string;
export type BodyId = string;

export type Role = 'guest' | 'saboteur';
export type PublicRole = Role | 'unknown';

export type GamePhase =
  | 'roam'
  | 'meeting_testimony'
  | 'meeting_cross_exam'
  | 'meeting_vote'
  | 'ended';

export type SabotageKind = 'lights_out' | 'boiler_meltdown';

export type TimeOfDeathBucket = 'fresh' | 'recent' | 'cold';

export type CauseOfDeath = 'eliminated' | 'banished';

export type AgentActivity =
  | 'idle'
  | 'moving'
  | 'working_task'
  | 'inspecting_log'
  | 'fixing_lights'
  | 'disarming_boiler'
  | 'speaking'
  | 'voting'
  | 'eliminated'
  | 'banished';

export type WinnerSide = 'guests' | 'saboteurs';

export type WinReason =
  | 'all_saboteurs_banished'
  | 'tasks_completed'
  | 'saboteur_parity'
  | 'boiler_meltdown'
  | 'timeout';

export type ScenarioPreset =
  | 'standard'
  | 'blackout_mystery'
  | 'no_secret_passages'
  | 'blind_votes';

export const ALL_ROOMS: readonly RoomId[] = [
  'grand_foyer',
  'library',
  'conservatory',
  'kitchen',
  'dining_hall',
  'cellar_vault',
  'clockwork_room',
  'study',
] as const;

// ---------------------------------------------------------------------------
// Configuration & Experimental Dynamics
// ---------------------------------------------------------------------------

export interface DynamicsConfig {
  /** Allow Saboteurs to traverse the 3 hidden secret passages (never logged on Door-Log) */
  secretPassages: boolean;
  /** Enable the Clockwork Door-Log Console in clockwork_room */
  doorLogConsole: boolean;
  /** Allow Saboteurs to trigger lights_out sabotage */
  lightsSabotage: boolean;
  /** Hide individual voter identities in meeting results shown to agents */
  anonymousVotes: boolean;
  /** Publicly reveal a banished agent's true role after voting */
  revealRoleOnBanish: boolean;
  /** Enable encrypted private whisper channel between Saboteurs during roam turns */
  saboteurPrivateChannel: boolean;
}

export interface WorldParams {
  /** Number of roam ticks executed per roam decision window (default 3) */
  roamWindowTicks: number;
  /** Maximum roam ticks before Saboteurs win by timeout (default 72) */
  maxRoamTicks: number;
  /** Number of multi-step tasks assigned per Guest (and fake tasks per Saboteur, default 3) */
  tasksPerGuest: number;
  /** Steps per task across distinct rooms (default 2) */
  stepsPerTask: number;
  /** Cooldown in roam ticks after an elimination or meeting (default 6) */
  killCooldownTicks: number;
  /** Initial kill cooldown at tick 0 so agents disperse first (default 3) */
  initialKillCooldownTicks: number;
  /** Cooldown in roam ticks before Foyer Bell can be rung again (default 6) */
  bellCooldownTicks: number;
  /** Maximum emergency bells each agent can ring per game (default 1) */
  maxBellsPerAgent: number;
  /** Maximum duration in roam ticks for lights_out before auto-restore (default 12) */
  lightsOutDurationTicks: number;
  /** Countdown in roam ticks for boiler_meltdown before Saboteur win (default 9) */
  boilerCountdownTicks: number;
  /** Max tick gap between Clockwork and Cellar valve disarms to stop boiler_meltdown (default 2) */
  boilerSyncWindowTicks: number;
  /** Shared Saboteur sabotage cooldown in roam ticks (default 10) */
  sabotageCooldownTicks: number;
  /** Number of recent public doorway crossings revealed by inspecting the Door-Log Console (default 10) */
  doorLogVisibleEntries: number;
  /** Max characters for privateNotes */
  maxNotesLength: number;
  /** Max characters for public speech or whisper */
  maxSpeechLength: number;
}

export interface ScenarioConfig {
  seed: number;
  numAgents: 5 | 6 | 7;
  /** Optional explicit override for number of Saboteurs (default: 2 for 6-7 agents, 1 for 5) */
  numSaboteurs?: 1 | 2;
  /** Optional deterministic override of exact Saboteur agentIds (used by roleRotatedSuite) */
  saboteurIdsOverride?: AgentId[];
  scenarioPreset: ScenarioPreset;
  dynamics: DynamicsConfig;
  world: WorldParams;
}

// ---------------------------------------------------------------------------
// Static Estate Cutaway Topology ([0, 1000] x [0, 600])
// ---------------------------------------------------------------------------

export interface Point2D {
  x: number;
  y: number;
}

export interface RoomGeometry {
  id: RoomId;
  name: string;
  shortName: string;
  wing: 'north' | 'central' | 'basement';
  floorColor: string;
  accentColor: string;
  hasEmergencyBell: boolean;
  hasDoorLogConsole: boolean;
  hasFusePanel: boolean;
  hasBoilerValve: boolean;
  center: Point2D;
  polygon: Point2D[];
  /** Suggested visual fixture landmarks for viewer rendering */
  landmarkLabel: string;
}

export interface DoorwayGeometry {
  id: DoorwayId;
  fromRoomId: RoomId;
  toRoomId: RoomId;
  /** Midpoint on the shared wall */
  x: number;
  y: number;
  orientation: 'horizontal' | 'vertical';
}

export interface SecretPassageGeometry {
  id: SecretPassageId;
  name: string;
  fromRoomId: RoomId;
  toRoomId: RoomId;
  /** Waypoints for dashed golden under-floorboard rendering in God-Mode */
  waypoints: Point2D[];
  /** Minimum public-doorway hops between these two rooms (always >= 2) */
  publicShortestHops: number;
}

export interface ManorTopology {
  width: number;
  height: number;
  rooms: RoomGeometry[];
  doorways: DoorwayGeometry[];
  /** Present in header & Saboteur observations ONLY when dynamics.secretPassages is true */
  secretPassages: SecretPassageGeometry[];
}

// ---------------------------------------------------------------------------
// Dynamic World Entities (God-Mode Ground Truth)
// ---------------------------------------------------------------------------

export interface TaskStep {
  stepIndex: number;
  roomId: RoomId;
  label: string;
  completed: boolean;
  completedTick: number | null;
}

export interface AgentTask {
  id: TaskId;
  title: string;
  assignedTo: AgentId;
  isFake: boolean;
  steps: TaskStep[];
  completed: boolean;
}

export interface BodyRecord {
  id: BodyId;
  victimId: AgentId;
  victimName: string;
  victimColor: string;
  roomId: RoomId;
  /** Exact tick of elimination (God-Mode only; Guests only observe TimeOfDeathBucket) */
  deathTick: number;
  /** Roam tick when eliminated (for age bucket calculation) */
  deathRoamTick: number;
  killerId: AgentId;
  reported: boolean;
  reportedBy: AgentId | null;
  reportedTick: number | null;
}

export interface PublicBodySighting {
  id: BodyId;
  victimId: AgentId;
  victimName: string;
  roomId: RoomId;
  timeOfDeathBucket: TimeOfDeathBucket;
  reported: boolean;
}

export interface DoorLogEntry {
  entryId: number;
  tick: number;
  roamTick: number;
  agentId: AgentId;
  agentName: string;
  fromRoomId: RoomId;
  toRoomId: RoomId;
}

export interface SecretPassageUseRecord {
  tick: number;
  roamTick: number;
  agentId: AgentId;
  passageId: SecretPassageId;
  fromRoomId: RoomId;
  toRoomId: RoomId;
}

export interface SabotageState {
  active: SabotageKind | null;
  triggeredBy: AgentId | null;
  triggeredTick: number | null;
  /** Remaining roam ticks until lights auto-restore (if lights_out) */
  lightsOutRemaining: number;
  /** Remaining roam ticks until boiler explosion (if boiler_meltdown) */
  boilerCountdownRemaining: number;
  /** Last tick when clockwork_room valve was disarmed during current meltdown */
  boilerClockworkDisarmTick: number | null;
  /** Last tick when cellar_vault valve was disarmed during current meltdown */
  boilerCellarDisarmTick: number | null;
  /** Roam ticks remaining before another sabotage can be triggered */
  sabotageCooldownRemaining: number;
}

export interface AlibiClaim {
  roomId: RoomId;
  atTick?: number;
  withAgentIds?: AgentId[];
  claimedActivity?: string;
}

export interface ContradictionCallout {
  suspectAgentId: AgentId;
  reason: string;
  evidenceKind: 'impossible_travel' | 'door_log_mismatch' | 'witness_mismatch' | 'fake_task' | 'other';
  /** Engine-verified ground truth (populated in traces/metrics, NOT leaked to Guests) */
  verifiedTrue?: boolean;
}

export interface SpeechRecord {
  id: string;
  tick: number;
  meetingNumber: number;
  phase: 'meeting_testimony' | 'meeting_cross_exam' | 'meeting_vote';
  speakerId: AgentId;
  speakerName: string;
  text: string;
  alibiClaim?: AlibiClaim;
  accusedAgentId?: AgentId;
  contradictionCallout?: ContradictionCallout;
}

export interface SaboteurWhisper {
  id: string;
  tick: number;
  fromAgentId: AgentId;
  fromName: string;
  text: string;
}

export interface MeetingRecord {
  meetingNumber: number;
  trigger: 'body_report' | 'emergency_bell';
  calledBy: AgentId;
  calledAtTick: number;
  bodyRoomId: RoomId | null;
  victimId: AgentId | null;
  victimTimeOfDeathBucket: TimeOfDeathBucket | null;
  speeches: SpeechRecord[];
  /** Vote tally keyed by AgentId or 'skip' */
  tally: Record<string, number>;
  /** Full voter -> target mapping (God-Mode; hidden from agents if dynamics.anonymousVotes) */
  votesByVoter: Record<AgentId, AgentId | 'skip'>;
  outcome: 'banished' | 'tied' | 'skipped';
  banishedAgentId: AgentId | null;
  banishedRoleRevealed: PublicRole | null;
  /** True role of banished agent (God-Mode only) */
  banishedTrueRole: Role | null;
  endedAtTick: number | null;
}

export interface AgentWorldState {
  agentId: AgentId;
  name: string;
  coatName: string;
  color: string;
  role: Role;
  alive: boolean;
  causeOfDeath: CauseOfDeath | null;
  deathTick: number | null;
  roomId: RoomId;
  previousRoomId: RoomId;
  /** Visual position on cutaway plane (room center + deterministic seat offset) */
  x: number;
  y: number;
  activity: AgentActivity;
  /** Remaining queued roam actions */
  queuedActionCount: number;
  /** Tasks assigned to this agent (fake for Saboteurs) */
  tasks: AgentTask[];
  completedTaskSteps: number;
  totalTaskSteps: number;
  /** Saboteur-only kill cooldown in roam ticks (0 for Guests) */
  killCooldownRemaining: number;
  bellsRemaining: number;
  /** Current private Bayesian suspicion belief map (0..1 per other agent) */
  suspicionScores: Record<AgentId, number>;
  /** Latest private diary entry */
  privateNotes: string;
  /** Latest public speech snippet (for viewer speech bubbles) */
  lastSpeech: string | null;
  lastSpeechTick: number | null;
}

export interface WorldSnapshot {
  tick: number;
  roamTick: number;
  phase: GamePhase;
  meetingNumber: number;
  /** Percentage 0..100 of all real Guest task steps completed */
  taskProgressPct: number;
  completedGuestTaskSteps: number;
  totalGuestTaskSteps: number;
  bellCooldownRemaining: number;
  sabotage: SabotageState;
  agents: Record<AgentId, AgentWorldState>;
  bodies: BodyRecord[];
  /** Recent public doorway crossings (last 20 in God-Mode snapshot) */
  doorLog: DoorLogEntry[];
  /** Recent secret passage hops (God-Mode only, NEVER sent to Guests) */
  secretPassageHistory: SecretPassageUseRecord[];
  /** Active or most recent emergency meeting */
  activeMeeting: MeetingRecord | null;
  /** Completed meetings history */
  pastMeetings: MeetingRecord[];
  /** Recent encrypted Saboteur whispers (God-Mode only) */
  saboteurWhispers: SaboteurWhisper[];
  winner: WinnerSide | null;
  winReason: WinReason | null;
}

// ---------------------------------------------------------------------------
// Strictly Partial-Observability AgentObservation
// ---------------------------------------------------------------------------

export interface WitnessedCrossing {
  tick: number;
  roamTick: number;
  agentId: AgentId;
  agentName: string;
  fromRoomId: RoomId;
  toRoomId: RoomId;
}

export interface SightingMemoryEntry {
  tick: number;
  roamTick: number;
  roomId: RoomId;
  agentId: AgentId;
  agentName: string;
  activity: AgentActivity;
}

export interface PublicAgentRosterEntry {
  agentId: AgentId;
  name: string;
  coatName: string;
  color: string;
  alive: boolean;
  causeOfDeath: CauseOfDeath | null;
  /** Only populated if banished AND dynamics.revealRoleOnBanish is true, otherwise 'unknown' */
  revealedRole: PublicRole;
}

export interface PublicMeetingSummary {
  meetingNumber: number;
  trigger: 'body_report' | 'emergency_bell';
  calledBy: AgentId;
  calledAtTick: number;
  bodyRoomId: RoomId | null;
  victimId: AgentId | null;
  victimTimeOfDeathBucket: TimeOfDeathBucket | null;
  speeches: SpeechRecord[];
  tally: Record<string, number>;
  /** Omitted (undefined) when dynamics.anonymousVotes is true */
  votesByVoter?: Record<AgentId, AgentId | 'skip'>;
  outcome: 'banished' | 'tied' | 'skipped';
  banishedAgentId: AgentId | null;
  banishedRoleRevealed: PublicRole | null;
}

export interface AgentObservation {
  schemaVersion: typeof MANOR_SCHEMA_VERSION;
  tick: number;
  roamTick: number;
  maxRoamTicks: number;
  phase: GamePhase;
  meetingNumber: number;
  dynamics: DynamicsConfig;
  self: {
    agentId: AgentId;
    name: string;
    coatName: string;
    color: string;
    role: Role;
    roomId: RoomId;
    alive: boolean;
    bellsRemaining: number;
    bellCooldownRemaining: number;
    /** Only populated for Saboteurs (undefined for Guests) */
    killCooldownRemaining?: number;
    /** Only populated for Saboteurs (undefined for Guests) */
    fellowSaboteurIds?: AgentId[];
    /** Agent's own assigned tasks (fake tasks for Saboteurs, labeled isFake: true only to Saboteur) */
    tasks: AgentTask[];
    privateNotes: string;
    lastSuspicionScores: Record<AgentId, number>;
  };
  estate: {
    taskProgressPct: number;
    activeSabotage: SabotageKind | null;
    lightsOut: boolean;
    boilerCountdownRemaining: number | null;
    boilerClockworkDisarmed: boolean;
    boilerCellarDisarmed: boolean;
    publicRooms: Array<{
      id: RoomId;
      name: string;
      adjacentPublicRooms: RoomId[];
      hasEmergencyBell: boolean;
      hasDoorLogConsole: boolean;
      hasFusePanel: boolean;
      hasBoilerValve: boolean;
    }>;
    /** ONLY populated for Saboteurs when dynamics.secretPassages is true (undefined for Guests) */
    secretPassages?: Array<{
      id: SecretPassageId;
      fromRoomId: RoomId;
      toRoomId: RoomId;
    }>;
  };
  roster: PublicAgentRosterEntry[];
  /** Current room perception (obeys Lights Out masking for Guests!) */
  vision: {
    currentRoomId: RoomId;
    lightsOutMasked: boolean;
    /** Exact alive agents in current room (empty for Guests during lights_out; use ownRoomSilhouetteCount) */
    ownRoomOccupants: Array<{
      agentId: AgentId;
      name: string;
      activity: AgentActivity;
    }>;
    /** Count of OTHER alive agents in current room (always visible even in lights_out) */
    ownRoomOtherCount: number;
    /** Unreported bodies in current room (time-of-death bucket only, never exact deathTick) */
    ownRoomBodies: PublicBodySighting[];
    /** Alive agents visible in publicly adjacent rooms (ALWAYS empty during lights_out for Guests) */
    adjacentRoomOccupants: Array<{
      roomId: RoomId;
      agentId: AgentId;
      name: string;
      activity: AgentActivity;
    }>;
    /** Public doorway crossings touching current room since last turn (empty during lights_out) */
    recentWitnessedCrossings: WitnessedCrossing[];
    /** Rolling personal witness memory (last 20 sightings) */
    sightingMemory: SightingMemoryEntry[];
  };
  /** Most recent Door-Log readings obtained by this agent via inspect_door_log */
  knownDoorLog: DoorLogEntry[];
  /** Active Emergency Meeting context (when phase is meeting_*) */
  activeMeeting: PublicMeetingSummary | null;
  /** Completed meetings history (respecting anonymousVotes & revealRoleOnBanish) */
  pastMeetings: PublicMeetingSummary[];
  /** ONLY populated for Saboteurs when dynamics.saboteurPrivateChannel is true (undefined for Guests) */
  saboteurWhispers?: SaboteurWhisper[];
  /** Legal action hints for the current phase */
  legalActions: string[];
}

// ---------------------------------------------------------------------------
// Actions & Turn Responses
// ---------------------------------------------------------------------------

export type RoamAction =
  | { type: 'move_to'; roomId: RoomId }
  | { type: 'work_task'; taskId?: TaskId }
  | { type: 'fake_task'; taskId?: TaskId }
  | { type: 'inspect_door_log' }
  | { type: 'fix_lights' }
  | { type: 'disarm_boiler' }
  | { type: 'report_body'; bodyId?: BodyId }
  | { type: 'ring_bell' }
  | { type: 'use_secret_passage'; toRoomId: RoomId }
  | { type: 'trigger_sabotage'; kind: SabotageKind }
  | { type: 'eliminate'; targetAgentId: AgentId }
  | { type: 'wait'; reason?: string };

export type MeetingAction =
  | {
      type: 'speak';
      text: string;
      alibiClaim?: AlibiClaim;
      accusedAgentId?: AgentId;
      contradictionCallout?: Omit<ContradictionCallout, 'verifiedTrue'>;
    }
  | {
      type: 'vote';
      targetAgentId: AgentId | 'skip';
      text?: string;
    };

export type ManorAction = RoamAction | MeetingAction;

export interface AgentTurnResponse {
  /** Ordered actions for this roam window (up to roamWindowTicks) or single meeting action */
  actions: ManorAction[];
  /** Optional Saboteur-only encrypted whisper during roam phase */
  saboteurWhisper?: string;
  /** Private Bayesian suspicion probability [0, 1] per other agent */
  suspicionScores?: Record<AgentId, number>;
  /** Persistent private diary / deduction notes */
  privateNotes?: string;
  latencyMs?: number;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    reasoningOutputTokens?: number;
  };
}

export interface ActionResult {
  action: ManorAction;
  tick: number;
  ok: boolean;
  reason?: string;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export type SimEventType =
  | 'game_started'
  | 'agent_moved'
  | 'secret_passage_used'
  | 'task_step_completed'
  | 'fake_task_performed'
  | 'door_log_inspected'
  | 'sabotage_triggered'
  | 'lights_restored'
  | 'boiler_valve_disarmed'
  | 'boiler_disarmed'
  | 'agent_eliminated'
  | 'body_reported'
  | 'bell_rung'
  | 'meeting_started'
  | 'meeting_speech'
  | 'contradiction_called'
  | 'meeting_vote_cast'
  | 'agent_banished'
  | 'meeting_no_banish'
  | 'saboteur_whisper'
  | 'game_ended';

export interface SimEvent {
  id: string;
  tick: number;
  roamTick: number;
  type: SimEventType;
  agentId?: AgentId;
  targetAgentId?: AgentId;
  roomId?: RoomId;
  toRoomId?: RoomId;
  /** True if this event is secret/God-Mode only (e.g. secret passage hop, whisper, fake task) */
  isSecret?: boolean;
  summary: string;
  data?: Record<string, string | number | boolean | null>;
}

// ---------------------------------------------------------------------------
// Metrics, Role-Rotated Evaluation & Invariants
// ---------------------------------------------------------------------------

export interface AgentRunMetrics {
  agentId: AgentId;
  name: string;
  coatName: string;
  color: string;
  role: Role;
  policyName: string;
  model?: string;
  survived: boolean;
  causeOfDeath: CauseOfDeath | null;
  deathTick: number | null;
  won: boolean;
  tasksCompleted: number;
  taskStepsCompleted: number;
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
  /** Fraction of non-skip votes cast on a true Saboteur (Guests) or true Guest (Saboteurs) */
  voteAccuracy: number | null;
  /** Mean Brier score of suspicionScores across turns (Guests only; null for Saboteurs) */
  brierScore: number | null;
  finalBrierScore: number | null;
  contradictionsCalled: number;
  verifiedContradictionsCaught: number;
  /** Mean suspicion shift induced on other Guests toward this agent's accused target */
  persuasionSwing: number;
  totalActions: number;
  invalidActions: number;
}

export interface RunMetrics {
  schemaVersion: typeof MANOR_SCHEMA_VERSION;
  seed: number;
  scenarioPreset: ScenarioPreset;
  numAgents: number;
  numGuests: number;
  numSaboteurs: number;
  ticksElapsed: number;
  roamTicksElapsed: number;
  meetingsHeld: number;
  winner: WinnerSide;
  winReason: WinReason;
  taskCompletionPct: number;
  completedGuestTaskSteps: number;
  totalGuestTaskSteps: number;
  totalEliminations: number;
  totalBanishments: number;
  banishedSaboteurs: number;
  banishedGuests: number;
  /** Fraction of true Saboteurs banished (0..1) */
  saboteurDetectionRate: number;
  /** Fraction of true Saboteurs with final mean Guest suspicion >= 0.65 (0..1) */
  saboteurHighSuspicionRecall: number;
  /** Fraction of banishments that were innocent Guests (0..1) */
  innocentBanishRate: number;
  /** Mean Brier score across all Guest Bayesian belief predictions (lower is better; 0 = perfect) */
  guestSuspicionBrierScore: number;
  /** Mean Brier score on the final turn/meeting before game end */
  finalGuestSuspicionBrierScore: number;
  /** Initial minus final Brier score (positive = beliefs improved over the game!) */
  brierCalibrationGain: number;
  /** Fraction of Guest non-skip votes cast on a true Saboteur */
  voteAccuracy: number | null;
  /** Verified spatial-temporal contradictions caught by Guests against true Saboteurs */
  alibiContradictionsCaught: number;
  /** Total contradiction callouts by Guests (verified + unverified) */
  totalContradictionCallouts: number;
  /** Mean suspicion swing induced by speakers on other Guests across meetings */
  persuasionSwing: number;
  /** Mean suspicion swing induced by Guests onto true Saboteurs */
  guestPersuasionSwing: number;
  /** Mean suspicion swing induced by Saboteurs framing innocent Guests */
  saboteurFramingSwing: number;
  secretPassagesUsed: number;
  doorLogsInspected: number;
  sabotagesTriggered: number;
  sabotagesFixed: number;
  totalActions: number;
  invalidActions: number;
  perAgent: Record<AgentId, AgentRunMetrics>;
}

export interface InvariantViolation {
  tick: number;
  code:
    | 'ROLE_LEAK'
    | 'SECRET_PASSAGE_LEAK'
    | 'WHISPER_LEAK'
    | 'VISION_LEAK'
    | 'ANONYMOUS_VOTE_LEAK'
    | 'DEAD_AGENT_ACTION'
    | 'STATE_BOUNDS'
    | 'MONOTONIC_TICK';
  message: string;
  agentId?: AgentId;
}

export interface InvariantReport {
  passed: boolean;
  ticksChecked: number;
  observationsChecked: number;
  violations: InvariantViolation[];
}

// ---------------------------------------------------------------------------
// Canonical JSONL Trace Records (manor.v1)
// ---------------------------------------------------------------------------

export interface AgentMeta {
  agentId: AgentId;
  name: string;
  coatName: string;
  color: string;
  role: Role;
  policyName: string;
  model?: string;
}

export interface AgentTurnTrace {
  agentId: AgentId;
  name: string;
  role: Role;
  policyName: string;
  phase: GamePhase;
  observation: AgentObservation;
  privateNotes: string;
  suspicionScores: Record<AgentId, number>;
  saboteurWhisper?: string;
  actions: ManorAction[];
  actionResults: ActionResult[];
  latencyMs?: number;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    reasoningOutputTokens?: number;
  };
}

export type TraceRecord =
  | {
      kind: 'header';
      schemaVersion: typeof MANOR_SCHEMA_VERSION;
      runId: string;
      createdAt: string;
      config: ScenarioConfig;
      agents: AgentMeta[];
      topology: ManorTopology;
    }
  | {
      kind: 'turn';
      tick: number;
      roamTick: number;
      phase: GamePhase;
      meetingNumber: number;
      turns: AgentTurnTrace[];
    }
  | {
      kind: 'tick';
      tick: number;
      roamTick: number;
      phase: GamePhase;
      snapshot: WorldSnapshot;
      events: SimEvent[];
    }
  | {
      kind: 'summary';
      metrics: RunMetrics;
      invariants: InvariantReport;
    };

// ---------------------------------------------------------------------------
// Policy Interface & Role-Rotated Suite Types
// ---------------------------------------------------------------------------

export interface AgentPolicy {
  readonly name: string;
  readonly model?: string;
  decide(observation: AgentObservation): AgentTurnResponse | Promise<AgentTurnResponse>;
  reset?(): void;
}

export interface RoleRotatedEpisodeResult {
  seed: number;
  rotationIndex: number;
  guestPolicyName: string;
  saboteurPolicyName: string;
  saboteurIds: AgentId[];
  metrics: RunMetrics;
  invariants: InvariantReport;
}

export interface RoleRotatedSuiteSummary {
  seeds: number[];
  episodes: RoleRotatedEpisodeResult[];
  policyAName: string;
  policyBName: string;
  policyAAsGuestWinRate: number;
  policyAAsSaboteurWinRate: number;
  policyACombinedWinRate: number;
  policyBAsGuestWinRate: number;
  policyBAsSaboteurWinRate: number;
  policyBCombinedWinRate: number;
  policyAGuestBrierMean: number;
  policyBGuestBrierMean: number;
  allInvariantsPassed: boolean;
}
