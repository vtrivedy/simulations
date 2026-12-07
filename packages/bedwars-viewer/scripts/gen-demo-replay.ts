/**
 * Generates a real, exciting 4-team deterministic BedWars replay from
 * @simulations/bedwars-engine into public/replays/demo-bedwars.json.
 *
 * Wraps the 4 distinct baseline archetypes with contextual [TEAM] & [ALL] comms
 * while keeping 100% engine determinism (verified via verifyReplayDeterminism).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TEAM_NAMES,
  createMatchState,
  createReplayRecorder,
  createTeamPolicies,
  runMatch,
  verifyReplayDeterminism,
  type BaselineArchetype,
  type BedwarsReplayRecord,
  type SeatAction,
  type SeatId,
  type SeatObservation,
  type SeatPolicy,
} from '../../bedwars-engine/src/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.resolve(__dirname, '../public/replays/demo-bedwars.json');

const LINEUP: readonly [BaselineArchetype, BaselineArchetype, BaselineArchetype, BaselineArchetype] = [
  'rusher',
  'econ_turtle',
  'mid_emerald',
  'balanced_duo',
];

const TEAM_MODELS: readonly [string, string, string, string] = [
  'Rusher Bot',
  'Econ Turtle',
  'Mid Emerald',
  'Balanced Duo',
];

function wrapWithContextualComms(basePolicies: readonly SeatPolicy[]): SeatPolicy[] {
  return basePolicies.map((policy, idx) => {
    const seatId = idx as SeatId;
    return (obs: SeatObservation, sid: SeatId): SeatAction => {
      const act = policy(obs, sid);
      const myTeam = obs.self.team;
      const myName = TEAM_NAMES[myTeam];

      let chatTeam: string | undefined;
      let chatAll: string | undefined;

      // Contextual private team radio & public diplomacy callouts
      if (obs.beat === 1 && seatId % 2 === 0) {
        const openers = [
          'Bridging fast with wool — cover our bed!',
          'Fortifying bed first, then diamond upgrades.',
          'Sprint to Center Emerald pad, watch flanks.',
          'Splitting diamond + neighbor rush, stay synced.',
        ];
        chatTeam = openers[myTeam];
      } else if (obs.beat === 3 && seatId === 0) {
        chatAll = 'Hope nobody left their bed naked — Red is already crossing mid!';
      } else if (obs.beat === 8 && seatId === 4) {
        chatAll = 'Green owns Center Emeralds. Anyone want a temporary truce vs Red?';
      } else if (obs.beat === 14 && seatId === 2) {
        chatAll = 'Blue fortress online — bring TNT if you dare.';
      } else if (obs.beat === 20 && seatId === 6) {
        chatAll = 'Yellow flanking wide — watch your bridges!';
      } else if (act.type === 'tnt') {
        chatTeam = `Dropping TNT on target! Push in behind blast!`;
        chatAll = `FIRE IN THE HOLE! ${myName} TNT incoming!`;
      } else if (act.type === 'pearl') {
        chatTeam = `Ender Pearling to (${act.x},${act.z}) for the flank!`;
        chatAll = `Pearl airmail from ${myName}!`;
      } else if (act.type === 'break_bed') {
        chatTeam = `On enemy bed right now — breaking defenses!`;
      } else if (act.type === 'upgrade') {
        chatTeam = `Bought team ${act.upgrade.toUpperCase()} upgrade!`;
      } else if (act.type === 'fortify') {
        chatTeam = `Added ${act.material} layer to our bed defense.`;
      } else if (obs.suddenDeathTriggered && obs.beat === 45 && seatId % 2 === 0) {
        chatAll = `${myName} locked in for Sudden Death — last duo standing!`;
      }

      if (chatTeam || chatAll) {
        return {
          ...act,
          ...(chatTeam ? { chatTeam } : {}),
          ...(chatAll ? { chatAll } : {}),
        };
      }
      return act;
    };
  });
}

function simulateCandidate(seed: number): { replay: BedwarsReplayRecord; score: number } {
  const initial = createMatchState(seed);
  const recorder = createReplayRecorder(initial, TEAM_MODELS);
  const policies = wrapWithContextualComms(createTeamPolicies(LINEUP, seed));

  const finalState = runMatch({
    seed,
    policies,
    onAfterBeat: (state, actions, step) => {
      recorder.recordFrame(state, actions, step);
    },
  });

  const replay = recorder.finalize(finalState);
  const tel = replay.telemetry;

  // Score excitement: Last-Team-Standing finish, beds broken by players, TNT, Pearls, Kills & Void KOs
  const score =
    (replay.finalResult.reason === 'last_team_standing' ? 40 : 0) +
    tel.bedsBrokenByPlayers * 12 +
    tel.totalTntUsed * 8 +
    tel.totalPearlsUsed * 10 +
    tel.totalFinalKills * 5 +
    tel.totalVoidKills * 6 +
    tel.totalKills * 2 +
    (tel.totalBeats >= 22 && tel.totalBeats <= 56 ? 15 : 0);

  return { replay, score };
}

function main(): void {
  const candidateSeeds = [1001, 1002, 1003, 1004, 1005, 1007, 1011, 1013, 1017, 1021, 1029, 1042];
  let best = simulateCandidate(candidateSeeds[0]!);

  for (let i = 1; i < candidateSeeds.length; i++) {
    const res = simulateCandidate(candidateSeeds[i]!);
    if (res.score > best.score) {
      best = res;
    }
  }

  // Strictly verify deterministic replay integrity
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
        winner:
          best.replay.finalResult.winnerTeam !== null
            ? TEAM_NAMES[best.replay.finalResult.winnerTeam]
            : null,
        reason: best.replay.finalResult.reason,
        telemetry: best.replay.telemetry,
      },
      null,
      2,
    ),
  );
}

main();
