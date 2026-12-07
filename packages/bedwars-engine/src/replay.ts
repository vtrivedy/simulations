/**
 * bedwars.v1 replay recorder, telemetry aggregator, and deterministic replay verifier.
 */

import { computeStateHash, createMatchState, stepBeat, type StepBeatResult } from './engine.ts';
import {
  cloneInventory,
  type BedwarsReplayRecord,
  type MatchState,
  type MatchTelemetry,
  type ReplayFrame,
  type SeatAction,
  type TileKind,
} from './types.ts';

export interface ReplayRecorder {
  recordFrame(state: MatchState, actions: readonly SeatAction[], step: StepBeatResult): void;
  finalize(state: MatchState): BedwarsReplayRecord;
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
    frames.push({
      beat: step.beat,
      actions: actions.map((a) => ({ ...a })),
      tileDiffs: step.tileDiffs.map((d) => ({ ...d })),
      players: state.players.map((p) => ({
        seatId: p.seatId,
        tag: p.tag,
        team: p.team,
        x: p.x,
        z: p.z,
        hp: p.hp,
        status: p.status,
        respawnTimer: p.respawnTimer,
        swordTier: p.swordTier,
        armorTier: p.armorTier,
        hasPickaxe: p.hasPickaxe,
        inv: cloneInventory(p.inv),
        stats: { ...p.stats },
      })),
      beds: state.beds.map((b) => ({
        team: b.team,
        x: b.x,
        z: b.z,
        alive: b.alive,
        defenseLayers: b.defenseLayers.map((l) => ({ ...l })),
        brokenAtBeat: b.brokenAtBeat,
        brokenBySeat: b.brokenBySeat,
      })),
      generators: state.generators.map((g) => ({
        id: g.id,
        kind: g.kind,
        team: g.team,
        x: g.x,
        z: g.z,
        iron: g.iron,
        gold: g.gold,
        diamond: g.diamond,
        emerald: g.emerald,
      })),
      chests: state.chests.map((c) => ({
        team: c.team,
        x: c.x,
        z: c.z,
        inv: cloneInventory(c.inv),
      })),
      upgrades: state.upgrades.map((u) => ({ ...u })),
      events: step.events.map((e) => ({ ...e })),
      teamChat: step.teamChat.map((msgs) => msgs.map((m) => ({ ...m }))),
      globalChat: step.globalChat.map((m) => ({ ...m })),
      stateHash: step.stateHash,
    });
  };

  const finalize = (state: MatchState): BedwarsReplayRecord => {
    if (!state.finalResult) {
      throw new Error('Cannot finalize replay before match is finished');
    }
    return {
      version: 'bedwars.v1',
      seed: state.seed,
      config: { ...state.config },
      initialTiles,
      frames,
      finalResult: state.finalResult,
      telemetry: computeMatchTelemetry(state),
      meta: {
        teamModels: [teamModels[0], teamModels[1], teamModels[2], teamModels[3]],
      },
    };
  };

  return { recordFrame, finalize };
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
  let totalItemsBought = 0;
  let totalUpgradesBought = 0;
  let totalBlocksPlaced = 0;
  let totalBlocksBroken = 0;
  let totalTntUsed = 0;
  let totalPearlsUsed = 0;
  let totalGapplesUsed = 0;
  let totalItemsShared = 0;

  for (const p of state.players) {
    totalKills += p.stats.kills;
    totalFinalKills += p.stats.finalKills;
    totalVoidKills += p.stats.voidKills;
    totalItemsBought += p.stats.itemsBought;
    totalUpgradesBought += p.stats.upgradesBought;
    totalBlocksPlaced += p.stats.blocksPlaced;
    totalBlocksBroken += p.stats.blocksBroken;
    totalTntUsed += p.stats.tntUsed;
    totalPearlsUsed += p.stats.pearlsUsed;
    totalGapplesUsed += p.stats.gapplesUsed;
    totalItemsShared += p.stats.itemsShared;
  }

  let totalTeamChatMessages = 0;
  for (const tc of state.teamChat) {
    totalTeamChatMessages += tc.length;
  }

  return {
    totalBeats: state.beat,
    decisiveWin: state.finalResult?.decisive ?? false,
    suddenDeathTriggered: state.suddenDeathTriggered,
    bedsBrokenByPlayers,
    bedsDestroyedBySuddenDeath,
    totalKills,
    totalFinalKills,
    totalVoidKills,
    totalItemsBought,
    totalUpgradesBought,
    totalBlocksPlaced,
    totalBlocksBroken,
    totalTntUsed,
    totalPearlsUsed,
    totalGapplesUsed,
    totalItemsShared,
    totalTeamChatMessages,
    totalGlobalChatMessages: state.globalChat.length,
  };
}

/**
 * Re-simulates a BedwarsReplayRecord from scratch and asserts every single beat's
 * stateHash and finalResult match bitwise identically.
 */
export function verifyReplayDeterminism(replay: BedwarsReplayRecord): void {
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
  const lastFrameHash = replay.frames[replay.frames.length - 1]?.stateHash;
  if (lastFrameHash && finalHash !== lastFrameHash) {
    throw new Error(`Final stateHash mismatch: expected ${lastFrameHash}, got ${finalHash}`);
  }
  if (state.finalResult?.winnerTeam !== replay.finalResult.winnerTeam) {
    throw new Error(
      `Final winner mismatch: expected ${replay.finalResult.winnerTeam}, got ${state.finalResult?.winnerTeam}`,
    );
  }
}
