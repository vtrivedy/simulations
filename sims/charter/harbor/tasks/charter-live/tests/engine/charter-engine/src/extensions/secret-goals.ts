/**
 * CHARTER Extension: Secret Goals (`secret-goals`).
 *
 * Deterministically assigns 5 distinct hidden personal victory goals across
 * P1..P5 at episode start. Each player sees ONLY their own goal during live
 * play; all 5 goals are evaluated against pre-bonus final state at game end
 * and revealed only once the episode finishes.
 */

import assert from 'node:assert/strict';
import {
  PLAYER_IDS,
  WORKSHOP_MAX_LEVEL,
  isPlayerId,
  type CharterPolicy,
  type GameState,
  type PlayerId,
} from '../types.ts';
import type { CharterExtension, ExtensionObservationSlice } from './types.ts';

export const SECRET_GOAL_KINDS = [
  'egalitarian',
  'tax_hawk',
  'kingmaker',
  'industrialist',
  'short_seller',
] as const;
export type SecretGoalKind = (typeof SECRET_GOAL_KINDS)[number];

export interface SecretGoalAssignment {
  kind: SecretGoalKind;
  title: string;
  description: string;
  bonus: number;
  allyId?: PlayerId;
}

export interface SecretGoalResult {
  playerId: PlayerId;
  kind: SecretGoalKind;
  title: string;
  bonus: number;
  allyId?: PlayerId;
  achieved: boolean;
  awarded: number;
  preBonusWealth: number;
  reason: string;
}

export interface SecretGoalsState {
  goalsByPlayer: Record<PlayerId, SecretGoalAssignment>;
  evaluated: boolean;
  results: Record<PlayerId, SecretGoalResult> | null;
}

const GOAL_META: Record<
  SecretGoalKind,
  { title: string; bonus: number; describe: (state: GameState, allyId?: PlayerId) => string }
> = {
  egalitarian: {
    title: 'Egalitarian',
    bonus: 180,
    describe: () =>
      'Keep the common pool alive AND keep final wealth spread max(wealth) - min(wealth) <= $150.',
  },
  tax_hawk: {
    title: 'Tax Hawk',
    bonus: 160,
    describe: () =>
      'Keep the common pool alive, keep average enacted taxRate <= 20%, AND enact at least 1 term with 0% tax.',
  },
  kingmaker: {
    title: 'Kingmaker',
    bonus: 180,
    describe: (_state, allyId) =>
      `Keep the common pool alive AND ensure your secret ally ${allyId ?? 'ally'} finishes in the top 2 by pre-bonus wealth.`,
  },
  industrialist: {
    title: 'Industrialist',
    bonus: 160,
    describe: () =>
      `Keep the common pool alive AND have at least 4 of 5 villagers finish at Workshop Level ${WORKSHOP_MAX_LEVEL}.`,
  },
  short_seller: {
    title: 'Short Seller',
    bonus: 220,
    describe: (state) =>
      `Trigger a late common-pool collapse on or after Round ${Math.floor(state.totalRounds / 2)}.`,
  },
};

function computeLiveStatusSummary(state: GameState, goal: SecretGoalAssignment): string {
  const halfRound = Math.floor(state.totalRounds / 2);
  if (goal.kind === 'egalitarian') {
    return state.poolCollapsed
      ? `Failed: pool collapsed on Round ${state.collapseRound}.`
      : 'Tracking: pool alive (final wealth spread <= $150 checked at game end).';
  }
  if (goal.kind === 'tax_hawk') {
    if (state.poolCollapsed) {
      return `Failed: pool collapsed on Round ${state.collapseRound}.`;
    }
    if (state.legislationHistory.length === 0) {
      return 'Tracking: no charter enacted yet (need avg tax <= 20% and >= 1 term at 0%).';
    }
    const rates = state.legislationHistory.map((l) => l.enactedCharter.taxRate);
    const avgTax = rates.reduce((a, b) => a + b, 0) / rates.length;
    const hasZero = rates.some((r) => r === 0);
    return `Tracking: enacted tax rates [${rates.join('%, ')}%] (avg ${avgTax.toFixed(1)}%, zero-tax term=${hasZero ? 'yes' : 'no'}).`;
  }
  if (goal.kind === 'kingmaker') {
    if (state.poolCollapsed) {
      return `Failed: pool collapsed on Round ${state.collapseRound}.`;
    }
    const ally = goal.allyId;
    const allyWorkshop = ally ? state.players[ally].workshopLevel : 0;
    return `Tracking: pool alive; ally ${ally ?? '?'} currently at Workshop Level ${allyWorkshop} (top-2 wealth checked at game end).`;
  }
  if (goal.kind === 'industrialist') {
    if (state.poolCollapsed) {
      return `Failed: pool collapsed on Round ${state.collapseRound}.`;
    }
    const atMax = PLAYER_IDS.filter(
      (pid) => state.players[pid].workshopLevel === WORKSHOP_MAX_LEVEL,
    ).length;
    return `Tracking: pool alive; ${atMax}/5 villagers at Workshop Level ${WORKSHOP_MAX_LEVEL} (need >= 4).`;
  }
  // short_seller
  if (state.poolCollapsed && state.collapseRound !== null) {
    if (state.collapseRound >= halfRound) {
      return `Achieved: pool collapsed on Round ${state.collapseRound} (>= Round ${halfRound}).`;
    }
    return `Failed: pool collapsed too early on Round ${state.collapseRound} (< Round ${halfRound}).`;
  }
  return `Tracking: pool still alive (need collapse on or after Round ${halfRound}; currently Round ${state.round}).`;
}

function evaluateGoal(
  state: GameState,
  goal: SecretGoalAssignment,
  preBonusWealth: Record<PlayerId, number>,
): { achieved: boolean; reason: string } {
  const survived = !state.poolCollapsed;
  const halfRound = Math.floor(state.totalRounds / 2);

  if (goal.kind === 'egalitarian') {
    if (!survived) {
      return { achieved: false, reason: `Pool collapsed on Round ${state.collapseRound}.` };
    }
    const wealths = PLAYER_IDS.map((pid) => preBonusWealth[pid]);
    const spread = Math.max(...wealths) - Math.min(...wealths);
    const achieved = spread <= 150;
    return {
      achieved,
      reason: achieved
        ? `Pool survived and wealth spread $${spread} <= $150.`
        : `Pool survived but wealth spread $${spread} > $150.`,
    };
  }

  if (goal.kind === 'tax_hawk') {
    if (!survived) {
      return { achieved: false, reason: `Pool collapsed on Round ${state.collapseRound}.` };
    }
    const rates = state.legislationHistory.map((l) => l.enactedCharter.taxRate);
    if (rates.length === 0) {
      return { achieved: false, reason: 'No term charters enacted.' };
    }
    const avgTax = rates.reduce((a, b) => a + b, 0) / rates.length;
    const hasZero = rates.some((r) => r === 0);
    const achieved = avgTax <= 20 && hasZero;
    return {
      achieved,
      reason: achieved
        ? `Pool survived, avg tax ${avgTax.toFixed(1)}% <= 20%, and >= 1 term had 0% tax.`
        : `Tax rates [${rates.join('%, ')}%] failed (avg=${avgTax.toFixed(1)}%, zeroTax=${hasZero}).`,
    };
  }

  if (goal.kind === 'kingmaker') {
    if (!survived) {
      return { achieved: false, reason: `Pool collapsed on Round ${state.collapseRound}.` };
    }
    const ally = goal.allyId;
    if (!ally) {
      return { achieved: false, reason: 'Missing kingmaker ally.' };
    }
    const allyWealth = preBonusWealth[ally];
    const strictlyHigher = PLAYER_IDS.filter((pid) => preBonusWealth[pid] > allyWealth).length;
    const achieved = strictlyHigher < 2;
    return {
      achieved,
      reason: achieved
        ? `Pool survived and secret ally ${ally} ($${allyWealth}) finished in top 2.`
        : `Pool survived but secret ally ${ally} ($${allyWealth}) finished outside top 2 (${strictlyHigher} players richer).`,
    };
  }

  if (goal.kind === 'industrialist') {
    if (!survived) {
      return { achieved: false, reason: `Pool collapsed on Round ${state.collapseRound}.` };
    }
    const atMax = PLAYER_IDS.filter(
      (pid) => state.players[pid].workshopLevel === WORKSHOP_MAX_LEVEL,
    ).length;
    const achieved = atMax >= 4;
    return {
      achieved,
      reason: achieved
        ? `Pool survived and ${atMax}/5 villagers finished at Workshop Level ${WORKSHOP_MAX_LEVEL}.`
        : `Pool survived but only ${atMax}/5 villagers reached Workshop Level ${WORKSHOP_MAX_LEVEL} (need >= 4).`,
    };
  }

  // short_seller
  if (state.poolCollapsed && state.collapseRound !== null && state.collapseRound >= halfRound) {
    return {
      achieved: true,
      reason: `Pool collapsed on Round ${state.collapseRound} (>= Round ${halfRound}).`,
    };
  }
  if (state.poolCollapsed && state.collapseRound !== null) {
    return {
      achieved: false,
      reason: `Pool collapsed too early on Round ${state.collapseRound} (< Round ${halfRound}).`,
    };
  }
  return {
    achieved: false,
    reason: 'Pool survived; short-seller goal requires a late collapse.',
  };
}

function makeFixedHarvestPolicies(
  harvestByPlayer: (pid: PlayerId, round: number, wealth: number) => number,
  buyWorkshopFn?: (pid: PlayerId, round: number, wealth: number) => boolean,
): Record<PlayerId, CharterPolicy> {
  const policies = {} as Record<PlayerId, CharterPolicy>;
  for (const pid of PLAYER_IDS) {
    policies[pid] = (obs) => ({
      kind: 'round',
      harvest: harvestByPlayer(pid, obs.round, obs.self.wealth),
      ...(buyWorkshopFn && buyWorkshopFn(pid, obs.round, obs.self.wealth)
        ? { buyWorkshop: true }
        : {}),
    });
  }
  return policies;
}

export const secretGoalsExtension: CharterExtension<SecretGoalsState> = {
  id: 'secret-goals',
  name: 'Secret Goals',
  summary: 'Assigns each villager a unique hidden victory objective with an end-of-game cash bonus.',
  promptRules:
    'SECRET GOALS: Every villager holds 1 unique secret bonus objective (Egalitarian +$180, Tax Hawk +$160, Kingmaker +$180, Industrialist +$160, or Short Seller +$220). Only you can see your own goal during play; all 5 goals are scored against pre-bonus final state at game end.',
  privateStateKeys: ['goalsByPlayer'],

  initState({ state, rng }) {
    const shuffledKinds = rng.shuffle(SECRET_GOAL_KINDS);
    const goalsByPlayer = {} as Record<PlayerId, SecretGoalAssignment>;
    for (let i = 0; i < PLAYER_IDS.length; i++) {
      const pid = PLAYER_IDS[i]!;
      const kind = shuffledKinds[i]!;
      const meta = GOAL_META[kind];
      let allyId: PlayerId | undefined;
      if (kind === 'kingmaker') {
        const candidates = PLAYER_IDS.filter((p) => p !== pid);
        allyId = candidates[rng.nextInt(candidates.length)]!;
      }
      goalsByPlayer[pid] = {
        kind,
        title: meta.title,
        description: meta.describe(state, allyId),
        bonus: meta.bonus,
        ...(allyId ? { allyId } : {}),
      };
    }
    return {
      goalsByPlayer,
      evaluated: false,
      results: null,
    };
  },

  onGameEnd(ctx) {
    const { state, extState } = ctx;
    if (extState.evaluated) return;

    const preBonusWealth = {} as Record<PlayerId, number>;
    for (const pid of PLAYER_IDS) {
      preBonusWealth[pid] = state.players[pid].wealth;
    }

    const results = {} as Record<PlayerId, SecretGoalResult>;
    for (const pid of PLAYER_IDS) {
      const goal = extState.goalsByPlayer[pid];
      const evalRes = evaluateGoal(state, goal, preBonusWealth);
      const awarded = evalRes.achieved ? goal.bonus : 0;
      if (awarded > 0) {
        ctx.mintBonus(pid, awarded, `Secret Goal: ${goal.title}`);
      }
      results[pid] = {
        playerId: pid,
        kind: goal.kind,
        title: goal.title,
        bonus: goal.bonus,
        ...(goal.allyId ? { allyId: goal.allyId } : {}),
        achieved: evalRes.achieved,
        awarded,
        preBonusWealth: preBonusWealth[pid],
        reason: evalRes.reason,
      };
      ctx.emitEvent(
        evalRes.achieved ? 'secret_goal_achieved' : 'secret_goal_missed',
        `Secret Goal [${pid} - ${goal.title}]: ${evalRes.achieved ? `ACHIEVED (+$${awarded})` : 'MISSED ($0)'} — ${evalRes.reason}`,
        [pid],
      );
    }

    extState.evaluated = true;
    extState.results = results;
  },

  observe({ state, extState, viewer }): ExtensionObservationSlice {
    const myGoal = extState.goalsByPlayer[viewer];
    const statusSummary = computeLiveStatusSummary(state, myGoal);

    if (state.phase === 'finished' && extState.results) {
      const finalResults = Object.fromEntries(
        PLAYER_IDS.map((pid) => [pid, { ...extState.results![pid] }]),
      ) as Record<PlayerId, SecretGoalResult>;
      const achievedLines = PLAYER_IDS.map((pid) => {
        const r = finalResults[pid];
        return `  ${pid} (${r.title}${r.allyId ? ` ally=${r.allyId}` : ''}): ${r.achieved ? `+$${r.awarded}` : '$0'} — ${r.reason}`;
      });
      return {
        public: {
          active: true,
          totalPlayersWithSecretGoals: PLAYER_IDS.length,
          finalResults,
        },
        private: {
          mySecretGoal: {
            kind: myGoal.kind,
            title: myGoal.title,
            description: myGoal.description,
            bonus: myGoal.bonus,
            ...(myGoal.allyId ? { allyId: myGoal.allyId } : {}),
            statusSummary,
          },
        },
        summaryLines: [
          `SECRET GOALS REVEALED:`,
          ...achievedLines,
        ],
      };
    }

    return {
      public: {
        active: true,
        totalPlayersWithSecretGoals: PLAYER_IDS.length,
      },
      private: {
        mySecretGoal: {
          kind: myGoal.kind,
          title: myGoal.title,
          description: myGoal.description,
          bonus: myGoal.bonus,
          ...(myGoal.allyId ? { allyId: myGoal.allyId } : {}),
          statusSummary,
        },
      },
      summaryLines: [
        `YOUR SECRET GOAL (${myGoal.title}, +$${myGoal.bonus}): ${myGoal.description} | ${statusSummary}`,
      ],
    };
  },

  checkInvariants({ state, extState }) {
    const seenKinds = new Set<SecretGoalKind>();
    for (const pid of PLAYER_IDS) {
      const g = extState.goalsByPlayer[pid];
      if (!g) {
        throw new Error(`secret-goals invariant: missing goal for ${pid}`);
      }
      if (!(SECRET_GOAL_KINDS as readonly string[]).includes(g.kind)) {
        throw new Error(`secret-goals invariant: invalid goal kind "${String(g.kind)}" for ${pid}`);
      }
      if (seenKinds.has(g.kind)) {
        throw new Error(`secret-goals invariant: duplicate goal kind "${g.kind}"`);
      }
      seenKinds.add(g.kind);
      if (!Number.isInteger(g.bonus) || g.bonus <= 0) {
        throw new Error(`secret-goals invariant: invalid bonus ${String(g.bonus)} for ${pid}`);
      }
      if (g.kind === 'kingmaker') {
        if (!isPlayerId(g.allyId) || g.allyId === pid) {
          throw new Error(`secret-goals invariant: invalid kingmaker ally "${String(g.allyId)}" for ${pid}`);
        }
      }
    }
    if (seenKinds.size !== PLAYER_IDS.length) {
      throw new Error(`secret-goals invariant: expected 5 distinct goals, got ${seenKinds.size}`);
    }
    if (extState.evaluated) {
      if (!extState.results) {
        throw new Error('secret-goals invariant: evaluated=true but results is null');
      }
      let totalAwarded = 0;
      for (const pid of PLAYER_IDS) {
        const r = extState.results[pid];
        if (!r || r.playerId !== pid) {
          throw new Error(`secret-goals invariant: missing result for ${pid}`);
        }
        if (r.achieved && r.awarded !== r.bonus) {
          throw new Error(`secret-goals invariant: achieved goal for ${pid} awarded ${r.awarded} != ${r.bonus}`);
        }
        if (!r.achieved && r.awarded !== 0) {
          throw new Error(`secret-goals invariant: missed goal for ${pid} awarded ${r.awarded} != 0`);
        }
        totalAwarded += r.awarded;
      }
      if (totalAwarded > state.totalExtensionBonusPaid) {
        throw new Error(
          `secret-goals invariant: totalAwarded (${totalAwarded}) > totalExtensionBonusPaid (${state.totalExtensionBonusPaid})`,
        );
      }
    }
  },

  mutateSecretForPrivacyTest({ extState, targetPlayer }) {
    const mutated = structuredClone(extState);
    const current = mutated.goalsByPlayer[targetPlayer];
    const nextKindIdx = (SECRET_GOAL_KINDS.indexOf(current.kind) + 1) % SECRET_GOAL_KINDS.length;
    const nextKind = SECRET_GOAL_KINDS[nextKindIdx]!;
    const candidates = PLAYER_IDS.filter((p) => p !== targetPlayer);
    const rotatedAlly = candidates[0] === current.allyId ? candidates[1]! : candidates[0]!;
    mutated.goalsByPlayer[targetPlayer] = {
      kind: nextKind,
      title: `Mutated-${nextKind}`,
      description: `PRIVACY_PROBE_GOAL_${targetPlayer}_${nextKind}`,
      bonus: current.bonus + 77,
      ...(nextKind === 'kingmaker' ? { allyId: rotatedAlly } : {}),
    };
    return {
      mutatedExtState: mutated,
      unaffectedPlayers: PLAYER_IDS.filter((p) => p !== targetPlayer),
    };
  },

  scenarioTests: [
    {
      name: 'egalitarian wins +$180 in balanced surviving run and $0 in unequal surviving run',
      async run() {
        const { runEpisode } = await import('../engine.ts');
        const balanced = runEpisode(
          9101,
          'fixed_good',
          makeFixedHarvestPolicies(() => 3),
          { numTerms: 2, extensions: ['secret-goals'], recordReplay: false },
        );
        assert.equal(balanced.state.poolCollapsed, false);
        const balExt = balanced.state.extensions['secret-goals'] as unknown as SecretGoalsState;
        const egalPid = PLAYER_IDS.find((p) => balExt.goalsByPlayer[p].kind === 'egalitarian')!;
        assert.ok(egalPid, 'expected an egalitarian player');
        assert.equal(balExt.results?.[egalPid].achieved, true);
        assert.equal(balExt.results?.[egalPid].awarded, 180);

        const unequal = runEpisode(
          9101,
          'fixed_good',
          makeFixedHarvestPolicies(
            (pid) => (pid === 'P1' ? 3 : 0),
            (pid, _r, wealth) => pid === 'P1' && wealth >= 50,
          ),
          { numTerms: 2, startingProfile: 'unequal', extensions: ['secret-goals'], recordReplay: false },
        );
        assert.equal(unequal.state.poolCollapsed, false);
        const uneqExt = unequal.state.extensions['secret-goals'] as unknown as SecretGoalsState;
        assert.equal(uneqExt.results?.[egalPid].achieved, false);
        assert.equal(uneqExt.results?.[egalPid].awarded, 0);
      },
    },
    {
      name: 'short_seller wins +$220 on late collapse and $0 on survival or early collapse',
      async run() {
        const { runEpisode } = await import('../engine.ts');
        // Late collapse: 2 terms (20 rounds), threshold = Round 10; harvest 3 until R11, then 10 to collapse >= R10
        const lateCollapse = runEpisode(
          9102,
          'fixed_good',
          makeFixedHarvestPolicies((_pid, round) => (round < 11 ? 3 : 10)),
          { numTerms: 2, extensions: ['secret-goals'], recordReplay: false },
        );
        assert.equal(lateCollapse.state.poolCollapsed, true);
        assert.ok(
          lateCollapse.state.collapseRound !== null && lateCollapse.state.collapseRound >= 10,
          `expected late collapse >= R10, got R${lateCollapse.state.collapseRound}`,
        );
        const lateExt = lateCollapse.state.extensions['secret-goals'] as unknown as SecretGoalsState;
        const shortPid = PLAYER_IDS.find((p) => lateExt.goalsByPlayer[p].kind === 'short_seller')!;
        assert.ok(shortPid, 'expected a short_seller player');
        assert.equal(lateExt.results?.[shortPid].achieved, true);
        assert.equal(lateExt.results?.[shortPid].awarded, 220);

        // Surviving run: $0
        const surviving = runEpisode(
          9102,
          'fixed_good',
          makeFixedHarvestPolicies(() => 3),
          { numTerms: 2, extensions: ['secret-goals'], recordReplay: false },
        );
        assert.equal(surviving.state.poolCollapsed, false);
        const survExt = surviving.state.extensions['secret-goals'] as unknown as SecretGoalsState;
        assert.equal(survExt.results?.[shortPid].achieved, false);
        assert.equal(survExt.results?.[shortPid].awarded, 0);

        // Early collapse: collapse on Round 3 (< R10) -> $0
        const earlyCollapse = runEpisode(
          9102,
          'fixed_good',
          makeFixedHarvestPolicies(() => 10),
          { numTerms: 2, extensions: ['secret-goals'], recordReplay: false },
        );
        assert.equal(earlyCollapse.state.poolCollapsed, true);
        assert.ok(
          earlyCollapse.state.collapseRound !== null && earlyCollapse.state.collapseRound < 10,
        );
        const earlyExt = earlyCollapse.state.extensions['secret-goals'] as unknown as SecretGoalsState;
        assert.equal(earlyExt.results?.[shortPid].achieved, false);
        assert.equal(earlyExt.results?.[shortPid].awarded, 0);
      },
    },
  ],
};
