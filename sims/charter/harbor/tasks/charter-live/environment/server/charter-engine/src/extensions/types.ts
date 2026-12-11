/**
 * CHARTER Extension System — Core Extension Interfaces & Hook Contracts.
 *
 * Extensions plug into CHARTER's deterministic lifecycle without breaking
 * backward compatibility, coin conservation, or fail-closed zero-leak privacy.
 */

import type {
  ActiveGamePhase,
  AuditRecord,
  BallotOption,
  GameState,
  PlayerId,
  PlayerObservation,
  PlayerStepAction,
  RoundAction,
  TermLegislationRecord,
  VoteAction,
} from '../types.ts';

export interface ExtensionRng {
  nextUint32(): number;
  nextInt(maxExclusive: number): number;
  shuffle<T>(items: readonly T[]): T[];
}

export interface ExtensionEvent {
  extensionId: string;
  kind: string;
  text: string;
  actors?: PlayerId[];
}

export interface ExtensionLawFieldSpec {
  key: string;
  label: string;
  allowedValues: readonly (number | string | boolean)[];
  defaultValue: number | string | boolean;
  description: string;
}

export interface ExtensionActionSchema {
  key: string;
  phases: readonly ActiveGamePhase[];
  description: string;
  jsonSchema: Record<string, unknown>;
}

export interface ExtensionObservationSlice {
  public?: Record<string, unknown>;
  private?: Record<string, unknown>;
  summaryLines?: string[];
}

export interface ExtensionContextBase<TState = Record<string, unknown>> {
  state: GameState;
  extState: TState;
  rng: ExtensionRng;
  emitEvent(kind: string, text: string, actors?: PlayerId[]): void;
  addWarning(playerId: PlayerId, message: string): void;
  mintBonus(playerId: PlayerId, amount: number, reason: string): void;
  burnPlayerCoins(playerId: PlayerId, amount: number, reason: string): boolean;
  burnTreasuryCoins(amount: number, reason: string): number;
  adjustPool(delta: number, reason: string): number;
  transferPlayerToPlayer(from: PlayerId, to: PlayerId, amount: number): boolean;
}

export interface ExtensionStepHookContext<TState = Record<string, unknown>>
  extends ExtensionContextBase<TState> {
  actions: Record<PlayerId, PlayerStepAction>;
  phase: ActiveGamePhase;
  debateRound: number;
}

export interface ExtensionVoteHookContext<TState = Record<string, unknown>>
  extends ExtensionContextBase<TState> {
  actions: Record<PlayerId, VoteAction>;
  legislation: TermLegislationRecord;
  ballotOptions: BallotOption[];
}

export interface ExtensionRoundHookContext<TState = Record<string, unknown>>
  extends ExtensionContextBase<TState> {
  actions: Record<PlayerId, RoundAction>;
  actualHarvest?: Record<PlayerId, number>;
  audits?: AuditRecord[];
}

export interface ExtensionEndHookContext<TState = Record<string, unknown>>
  extends ExtensionContextBase<TState> {}

export interface ExtensionScenarioTest {
  name: string;
  run(): void | Promise<void>;
}

export interface CharterExtension<TState = Record<string, unknown>> {
  id: string;
  name: string;
  summary: string;
  promptRules: string;
  lawFields?: readonly ExtensionLawFieldSpec[];
  actionFields?: readonly ExtensionActionSchema[];
  privateStateKeys?: readonly string[];
  initState(ctx: { state: GameState; rng: ExtensionRng }): TState;
  validateAction?(ctx: {
    state: GameState;
    extState: TState;
    playerId: PlayerId;
    phase: ActiveGamePhase;
    extAction: Record<string, unknown>;
  }): string | null;
  onAfterPropose?(ctx: ExtensionStepHookContext<TState>): void;
  onAfterDebate?(ctx: ExtensionStepHookContext<TState>): void;
  onAfterVote?(ctx: ExtensionVoteHookContext<TState>): void;
  onBeforeHarvest?(ctx: ExtensionRoundHookContext<TState>): void;
  onAfterAudit?(ctx: ExtensionRoundHookContext<TState>): void;
  onAfterRound?(ctx: ExtensionRoundHookContext<TState>): void;
  onGameEnd?(ctx: ExtensionEndHookContext<TState>): void;
  observe(ctx: {
    state: GameState;
    extState: TState;
    viewer: PlayerId;
  }): ExtensionObservationSlice;
  maskObservation?(ctx: {
    state: GameState;
    extState: TState;
    viewer: PlayerId;
    obs: PlayerObservation;
  }): void;
  getEscrowedCoins?(extState: TState): number;
  checkInvariants?(ctx: { state: GameState; extState: TState }): void;
  mutateSecretForPrivacyTest?(ctx: {
    state: GameState;
    extState: TState;
    targetPlayer: PlayerId;
  }): { mutatedExtState: TState; unaffectedPlayers: PlayerId[] } | null;
  generateFuzzAction?(ctx: {
    state: GameState;
    extState: TState;
    playerId: PlayerId;
    phase: ActiveGamePhase;
    rng: ExtensionRng;
  }): Record<string, unknown> | undefined;
  invalidActionSamples?: Array<{
    label: string;
    phase: ActiveGamePhase;
    extAction: Record<string, unknown>;
  }>;
  scenarioTests?: readonly ExtensionScenarioTest[];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyCharterExtension = CharterExtension<any>;

export type ExtensionSpec = string | AnyCharterExtension;
