/**
 * Sky Siege — `skysiege.v1` replay recorder, telemetry aggregator, and deterministic replay verifier.
 */

import { computeStateHash, createMatchState, stepBeat, type StepBeatResult } from './engine.ts';
import type {
  MatchState,
  MatchTelemetry,
  ReplayFrame,
  SeatAction,
  SkySiegeReplayRecord,
  TileKind,
} from './types.ts';

export function buildReplayFrame(
  state: MatchState,
  actions: readonly SeatAction[],
  step: StepBeatResult,
): ReplayFrame {
  return {
    beat: step.beat,
    actions: actions.map((a) => ({ ...a })),
    tileDiffs: step.tileDiffs.map((d) => ({ ...d })),
    players: state.players.map((p) => ({
      ...p,
      stats: { ...p.stats },
    })),
    beds: state.beds.map((b) => ({ ...b })),
    goldPads: state.goldPads.map((g) => ({ ...g })),
    events: step.events.map((e) => ({ ...e })),
    teamChat: [
      step.teamChat[0].map((m) => ({ ...m })),
      step.teamChat[1].map((m) => ({ ...m })),
      step.teamChat[2].map((m) => ({ ...m })),
      step.teamChat[3].map((m) => ({ ...m })),
    ],
    globalChat: step.globalChat.map((m) => ({ ...m })),
    stateHash: step.stateHash,
  };
}

export function computeMatchTelemetry(state: MatchState): MatchTelemetry {
  let bedsBrokenByPlayers = 0;
  let bedsDestroyedBySuddenDeath = 0;
  for (const bed of state.beds) {
    if (!bed.alive) {
      if (bed.brokenBySeat !== null) {
        bedsBrokenByPlayers += 1;
      } else {
        bedsDestroyedBySuddenDeath += 1;
      }
    }
  }

  let totalKills = 0;
  let totalFinalKills = 0;
  let totalVoidKills = 0;
  let totalSwordsBought = 0;
  let totalShieldsBought = 0;
  let totalBombsUsed = 0;
  let totalBlocksPlaced = 0;
  let totalBlocksBroken = 0;
  let totalGoldCollected = 0;
  let totalGoldLooted = 0;
  let totalGoldShared = 0;

  for (const p of state.players) {
    totalKills += p.stats.kills;
    totalFinalKills += p.stats.finalKills;
    totalVoidKills += p.stats.voidKills;
    totalSwordsBought += p.stats.swordsBought;
    totalShieldsBought += p.stats.shieldsBought;
    totalBombsUsed += p.stats.bombsUsed;
    totalBlocksPlaced += p.stats.blocksPlaced;
    totalBlocksBroken += p.stats.blocksBroken;
    totalGoldCollected += p.stats.goldCollected;
    totalGoldLooted += p.stats.goldLooted;
    totalGoldShared += p.stats.goldShared;
  }

  let totalTeamChatMessages = 0;
  for (const tc of state.teamChat) {
    totalTeamChatMessages += tc.length;
  }

  return {
    totalBeats: state.beat,
    decisiveWin: state.finalResult?.decisive ?? false,
    lastTeamStanding: state.finalResult?.lastTeamStanding ?? false,
    suddenDeathTriggered: state.suddenDeathTriggered,
    bedsBrokenByPlayers,
    bedsDestroyedBySuddenDeath,
    totalKills,
    totalFinalKills,
    totalVoidKills,
    totalSwordsBought,
    totalShieldsBought,
    totalBombsUsed,
    totalBlocksPlaced,
    totalBlocksBroken,
    totalGoldCollected,
    totalGoldLooted,
    totalGoldShared,
    totalTeamChatMessages,
    totalGlobalChatMessages: state.globalChat.length,
  };
}

export interface ReplayRecorder {
  recordFrame(state: MatchState, actions: readonly SeatAction[], step: StepBeatResult): void;
  snapshot(state: MatchState, mode?: string): SkySiegeReplayRecord;
  finalize(state: MatchState, mode?: string): SkySiegeReplayRecord;
}

export function createReplayRecorder(
  initialState: MatchState,
  teamModels: readonly [string, string, string, string] = ['bot-0', 'bot-1', 'bot-2', 'bot-3'],
): ReplayRecorder {
  const initialTiles: TileKind[] = initialState.tiles.slice();
  const frames: ReplayFrame[] = [];

  const recordFrame = (
    state: MatchState,
    actions: readonly SeatAction[],
    step: StepBeatResult,
  ): void => {
    frames.push(buildReplayFrame(state, actions, step));
  };

  const snapshot = (state: MatchState, mode?: string): SkySiegeReplayRecord => ({
    version: 'skysiege.v1',
    seed: state.seed,
    mapSize: 30,
    config: { ...state.config },
    initialTiles,
    frames,
    finished: state.finished,
    finalResult: state.finalResult,
    telemetry: computeMatchTelemetry(state),
    meta: {
      teamModels: [teamModels[0], teamModels[1], teamModels[2], teamModels[3]],
      ...(mode ? { mode } : {}),
    },
  });

  const finalize = (state: MatchState, mode?: string): SkySiegeReplayRecord => {
    if (!state.finished || !state.finalResult) {
      throw new Error('Cannot finalize replay before match is finished');
    }
    return snapshot(state, mode);
  };

  return { recordFrame, snapshot, finalize };
}

/**
 * Re-simulates a `skysiege.v1` replay from scratch and asserts every beat's
 * stateHash and finalResult match bitwise identically.
 */
export function verifyReplayDeterminism(replay: SkySiegeReplayRecord): void {
  if (replay.version !== 'skysiege.v1') {
    throw new Error(`Unexpected replay version: ${String(replay.version)}`);
  }
  const state = createMatchState(replay.seed, replay.config);
  for (const frame of replay.frames) {
    const step = stepBeat(state, frame.actions);
    if (step.stateHash !== frame.stateHash) {
      throw new Error(
        `Replay determinism mismatch at beat ${frame.beat}: expected ${frame.stateHash}, got ${step.stateHash}`,
      );
    }
  }
  const finalHash = computeStateHash(state);
  const lastHash = replay.frames[replay.frames.length - 1]?.stateHash;
  if (lastHash && finalHash !== lastHash) {
    throw new Error(`Final hash mismatch: expected ${lastHash}, got ${finalHash}`);
  }
  if (replay.finalResult && state.finalResult?.winnerTeam !== replay.finalResult.winnerTeam) {
    throw new Error(
      `Final winner mismatch: expected ${replay.finalResult.winnerTeam}, got ${state.finalResult?.winnerTeam}`,
    );
  }
}
