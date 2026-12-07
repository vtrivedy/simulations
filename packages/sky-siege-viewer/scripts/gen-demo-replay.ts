/**
 * Generates an action-packed, 100% deterministic 4-team Sky Siege replay
 * (`skysiege.v1`) into `public/replays/demo-skysiege.json`.
 *
 * Wraps the 4 distinct Sky Siege baseline archetypes with contextual [TEAM]
 * and [ALL] diplomacy comms while keeping bitwise determinism verified via
 * `verifyReplayDeterminism`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SEAT_COUNT,
  TEAM_NAMES,
  createArchetypePolicies,
  createMatchState,
  createReplayRecorder,
  observeSeat,
  stepBeat,
  verifyReplayDeterminism,
  type BaselineArchetype,
  type MatchState,
  type SeatAction,
  type SeatId,
  type SeatObservation,
  type SeatPolicy,
  type SkySiegeReplayRecord,
  type StepBeatResult,
} from '../../sky-siege/src/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.resolve(__dirname, '../public/replays/demo-skysiege.json');

const LINEUP: readonly [BaselineArchetype, BaselineArchetype, BaselineArchetype, BaselineArchetype] = [
  'mid_king',
  'bed_rusher',
  'void_trapper',
  'bomb_duo',
];

const TEAM_MODELS: readonly [string, string, string, string] = [
  '2× Mid King',
  '2× Bed Rusher',
  '2× Void Trapper',
  '2× Bomb Duo',
];

function runMatch(opts: {
  seed: number;
  policies: readonly SeatPolicy[];
  onAfterBeat?: (state: MatchState, actions: readonly SeatAction[], step: StepBeatResult) => void;
}): MatchState {
  const state = createMatchState(opts.seed);
  while (!state.finished) {
    const actions: SeatAction[] = [];
    for (let s = 0; s < SEAT_COUNT; s++) {
      const sid = s as SeatId;
      const obs = observeSeat(state, sid);
      actions.push(opts.policies[sid]!(obs, sid));
    }
    const step = stepBeat(state, actions);
    opts.onAfterBeat?.(state, actions, step);
  }
  return state;
}

function wrapWithContextualComms(basePolicies: readonly SeatPolicy[]): SeatPolicy[] {
  return basePolicies.map((policy, idx) => {
    const seatId = idx as SeatId;
    return (obs: SeatObservation, sid: SeatId): SeatAction => {
      const act = policy(obs, sid);
      const myTeam = obs.self.team;
      const myName = TEAM_NAMES[myTeam];

      let chat_team = act.chat_team;
      let chat_all = act.chat_all;

      if (!chat_team && obs.beat === 0 && seatId % 2 === 0) {
        const openers = [
          'Racing straight to Center Gold Mine (+4/turn) — pool gold for Gold Sword!',
          'Fast bridge relay straight toward rival Beds — stay aggressive!',
          'Beat-1 Gold Sword combo, then hunt wool bridges for Void Traps!',
          'Shielding our Bed first, then loading Bombs to blast rival Beds!',
        ];
        chat_team = openers[myTeam];
      } else if (!chat_all && obs.beat === 2 && seatId === 0) {
        chat_all = 'Center Gold Mine belongs to Red — step onto mid and meet a Gold Sword!';
      } else if (!chat_all && obs.beat === 6 && seatId === 4) {
        chat_all = 'Green is watching those skinny wool bridges… one snip = Void KO!';
      } else if (!chat_all && obs.beat === 10 && seatId === 2) {
        chat_all = 'Blue already crossed mid — check your Beds!';
      } else if (!chat_all && obs.beat === 14 && seatId === 6) {
        chat_all = 'Yellow Bomb Duo locked & loaded — temporary truce against the leader?';
      } else if (act.op === 'bomb') {
        chat_team = chat_team ?? `Throwing 3×3 Bomb at (${act.x},${act.z}) — push in behind blast!`;
        chat_all = chat_all ?? `💣 BOMBS AWAY from ${myName}!`;
      } else if (act.op === 'break') {
        chat_team = chat_team ?? `Snapping wool bridge at (${act.x},${act.z}) for Void KO!`;
      } else if (act.op === 'buy' && act.item === 'sword') {
        chat_team = chat_team ?? 'Equipped Gold Sword (2❤️ per hit)! Hunting Center & Beds.';
      } else if (act.op === 'buy' && act.item === 'shield') {
        chat_team = chat_team ?? 'Bed Shield online — we have an extra hit of protection!';
      } else if (act.op === 'give') {
        chat_team = chat_team ?? `Sending +${act.amount ?? 1}🪙 Gold your way — buy upgrade!`;
      } else if (obs.suddenDeathActive && obs.beat === obs.suddenDeathBeat && seatId % 2 === 0) {
        chat_all = chat_all ?? `🔥 SUDDEN DEATH! ${myName} going all-in for Last Team Standing!`;
      }

      if (chat_team || chat_all) {
        return {
          ...act,
          ...(chat_team ? { chat_team } : {}),
          ...(chat_all ? { chat_all } : {}),
        };
      }
      return act;
    };
  });
}

function simulateCandidate(seed: number): { replay: SkySiegeReplayRecord; score: number } {
  const initial = createMatchState(seed);
  const recorder = createReplayRecorder(initial, TEAM_MODELS);
  const policies = wrapWithContextualComms(createArchetypePolicies(LINEUP, seed));

  const finalState = runMatch({
    seed,
    policies,
    onAfterBeat: (state, actions, step) => {
      recorder.recordFrame(state, actions, step);
    },
  });

  const replay = recorder.finalize(finalState, 'demo-4archetypes');
  const tel = replay.telemetry;

  // Score excitement: Last-Team-Standing, beds broken, bombs, void kills, gold swords, shields, gold sharing
  const score =
    (replay.finalResult?.lastTeamStanding ? 45 : 0) +
    tel.bedsBrokenByPlayers * 14 +
    tel.totalBombsUsed * 12 +
    tel.totalVoidKills * 10 +
    tel.totalFinalKills * 6 +
    tel.totalKills * 2 +
    Math.min(10, tel.totalSwordsBought * 3) +
    Math.min(8, tel.totalShieldsBought * 2) +
    Math.min(8, tel.totalGoldShared * 2) +
    (tel.totalBeats >= 18 && tel.totalBeats <= 48 ? 16 : 0);

  return { replay, score };
}

function main(): void {
  const candidateSeeds = [3001, 3002, 3003, 3005, 3007, 3011, 3013, 3017, 3021, 3029, 3037, 3042];
  let best = simulateCandidate(candidateSeeds[0]!);

  for (let i = 1; i < candidateSeeds.length; i++) {
    const res = simulateCandidate(candidateSeeds[i]!);
    if (res.score > best.score) {
      best = res;
    }
  }

  verifyReplayDeterminism(best.replay);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(best.replay));

  const sizeKB = (fs.statSync(outPath).size / 1024).toFixed(1);
  console.log(
    JSON.stringify(
      {
        ok: true,
        outPath,
        sizeKB: Number(sizeKB),
        seed: best.replay.seed,
        score: best.score,
        winner: best.replay.finalResult?.winnerName ?? null,
        reason: best.replay.finalResult?.reason ?? null,
        telemetry: best.replay.telemetry,
      },
      null,
      2,
    ),
  );
}

main();
