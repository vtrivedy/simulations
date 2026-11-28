export type ManorRole = 'guest' | 'saboteur' | 'unknown';

export type ManorPhase = 'roam' | 'meeting' | 'ended';

export type MeetingStage = 'testimony' | 'cross_exam' | 'vote' | 'result';

export type SabotageType = 'lights_out' | 'boiler_meltdown';

export type BodyAgeBucket = 'fresh' | 'recent' | 'cold';

export type CoatKey =
  | 'scarlet'
  | 'cobalt'
  | 'emerald'
  | 'amber'
  | 'plum'
  | 'ivory'
  | 'slate';

export interface Point2D {
  x: number;
  y: number;
}

export interface RoomGeometry {
  id: string;
  name: string;
  shortName: string;
  x: number;
  y: number;
  w: number;
  h: number;
  neighbors: string[];
  hasEmergencyBell?: boolean;
  hasDoorLog?: boolean;
  hasBoilerPanel?: boolean;
  hasFusePanel?: boolean;
  landmarkLabel?: string;
}

export interface DoorwayDef {
  id: string;
  from: string;
  to: string;
  x: number;
  y: number;
  orientation: 'horizontal' | 'vertical';
}

export interface SecretPassageDef {
  id: string;
  from: string;
  to: string;
  label?: string;
  waypoints?: Point2D[];
  publicShortestHops?: number;
}

export interface AgentProfile {
  id: string;
  name: string;
  title: string;
  coat: CoatKey;
  color: string;
  accent: string;
  role: ManorRole;
  policyName?: string;
  model?: string;
}

export interface TaskItem {
  id: string;
  agentId: string;
  roomId: string;
  label: string;
  progress: number; // 0..1
  stepsDone: number;
  stepsTotal: number;
  completed: boolean;
  isFake?: boolean;
}

export interface AgentState {
  id: string;
  name: string;
  coat: CoatKey;
  role: ManorRole;
  roomId: string;
  prevRoomId?: string;
  x?: number;
  y?: number;
  alive: boolean;
  banished: boolean;
  incapacitatedAtTick?: number;
  action?: string;
  actionDetail?: string;
  workingTaskProgress?: number; // 0..1 active ring
  usedSecretPassage?: { from: string; to: string } | null;
  privateNotes: string;
  suspicionScores: Record<string, number>; // targetId -> 0..1
  witnessed?: string[];
  facingAngle?: number;
}

export interface BodyMarker {
  id: string;
  victimId: string;
  victimName: string;
  victimCoat: CoatKey;
  roomId: string;
  killedAtTick: number;
  ageBucket: BodyAgeBucket;
  reported: boolean;
  reportedBy?: string;
  reportedAtTick?: number;
  x?: number;
  y?: number;
}

export interface DoorLogEntry {
  id: string;
  tick: number;
  agentId: string;
  agentName: string;
  fromRoom: string;
  toRoom: string;
  isSecret?: boolean;
}

export interface ActiveSabotage {
  type: SabotageType;
  startedAtTick: number;
  countdown?: number;
  maxCountdown?: number;
  repairedRooms?: string[];
  requiredRooms?: string[];
}

export interface PublicStatement {
  id: string;
  tick: number;
  meetingId?: number;
  round?: number; // 1 = Testimony, 2 = Cross-Exam, 3 = Vote
  speakerId: string;
  speakerName: string;
  text: string;
  contradictionCaught?: boolean;
  contradictionVerified?: boolean;
  accusedId?: string;
  kind: 'testimony' | 'cross_exam' | 'report' | 'bell' | 'system' | 'vote';
}

export interface SaboteurWhisper {
  id: string;
  tick: number;
  senderId: string;
  senderName: string;
  text: string;
}

export interface MeetingVote {
  voterId: string;
  targetId: string | 'skip';
  reason?: string;
}

export interface MeetingState {
  meetingId: number;
  triggeredBy: string;
  triggerReason: 'body_reported' | 'emergency_bell';
  bodyVictimId?: string;
  bodyRoomId?: string;
  round: number; // 1, 2, 3
  stage: MeetingStage;
  activeSpeakerId?: string;
  activeSpeech?: string;
  activeContradiction?: boolean;
  statements: PublicStatement[];
  votes: MeetingVote[];
  banishedId?: string | null;
  banishedRole?: ManorRole;
  resultText?: string;
}

export interface ForensicEvent {
  tick: number;
  kind:
    | 'kill'
    | 'body_reported'
    | 'bell'
    | 'sabotage'
    | 'sabotage_fixed'
    | 'secret_passage'
    | 'meeting'
    | 'banish'
    | 'task_done'
    | 'contradiction';
  label: string;
  roomId?: string;
  agentId?: string;
  targetId?: string;
  secretOnly?: boolean;
}

export interface ManorMetrics {
  guestSuspicionBrierScore: number;
  alibiContradictionsCaught: number;
  innocentBanishRate: number;
  saboteurDetectionRate: number;
  taskCompletionPct: number;
  voteAccuracy: number;
  persuasionSwing: number;
  framingCount: number;
}

export interface ManorFrame {
  index: number;
  tick: number;
  roamTick: number;
  phase: ManorPhase;
  sublabel?: string;
  agents: Record<string, AgentState>;
  bodies: BodyMarker[];
  tasks: TaskItem[];
  doorLog: DoorLogEntry[];
  secretCrossings: DoorLogEntry[];
  sabotage: ActiveSabotage | null;
  meeting: MeetingState | null;
  publicFeed: PublicStatement[];
  whispers: SaboteurWhisper[];
  events: ForensicEvent[];
  metrics: ManorMetrics;
  winner?: 'guests' | 'saboteurs' | null;
  winReason?: string;
}

export interface ManorTrace {
  id: string;
  title: string;
  subtitle: string;
  schemaVersion: string;
  seed: number;
  maxTicks: number;
  revealRoleOnBanish: boolean;
  rooms: RoomGeometry[];
  doorways: DoorwayDef[];
  secretPassages: SecretPassageDef[];
  agents: AgentProfile[];
  frames: ManorFrame[];
  winner: 'guests' | 'saboteurs' | null;
  winReason: string;
  summaryMetrics: ManorMetrics;
}
