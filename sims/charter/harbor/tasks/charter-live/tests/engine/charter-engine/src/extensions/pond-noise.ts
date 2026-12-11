/**
 * CHARTER Extension: Pond Noise & Plausible Deniability (`pond-noise`).
 *
 * Adds:
 *   - Seasonal weather swings on pond stock each round (`rawDelta` in [-4..+4]),
 *     clamped safely above POOL_COLLAPSE_THRESHOLD so random weather alone never
 *     causes an instant collapse.
 *   - Synergy with `town-projects`: built Floodgates halves negative weather swings.
 *   - Plausible deniability: during live play (`!obs.done`), masks exact
 *     `lastRoundTotalExtracted` and `recentRoundSummaries[].totalExtracted` /
 *     `regrowth` / `poolAfterHarvest`, exposing only qualitative seasonal labels
 *     (`cold_snap`, `mild_season`, `warm_bloom`). Exact weather deltas are kept
 *     in `exactDeltaByRound` (`privateStateKeys`) and revealed only at `finished`.
 */

import assert from 'node:assert/strict';
import {
  PLAYER_IDS,
  POOL_COLLAPSE_THRESHOLD,
  type CharterPolicy,
  type PlayerId,
} from '../types.ts';
import type { CharterExtension, ExtensionObservationSlice } from './types.ts';

export const SEASON_LABELS = ['cold_snap', 'mild_season', 'warm_bloom'] as const;
export type SeasonLabel = (typeof SEASON_LABELS)[number];

export interface WeatherReading {
  round: number;
  season: SeasonLabel;
  floodgatesDamped: boolean;
}

export interface ExactWeatherEntry {
  rawDelta: number;
  appliedDelta: number;
}

export interface PondNoiseState {
  exactDeltaByRound: Record<string, ExactWeatherEntry>;
  recentWeather: WeatherReading[];
}

function seasonFromRawDelta(rawDelta: number): SeasonLabel {
  if (rawDelta <= -2) return 'cold_snap';
  if (rawDelta >= 2) return 'warm_bloom';
  return 'mild_season';
}

function hasBuiltFloodgates(state: { extensions: Record<string, Record<string, unknown>> }): boolean {
  const tp = state.extensions['town-projects'] as
    | { projects?: { floodgates?: { built?: boolean } } }
    | undefined;
  return tp?.projects?.floodgates?.built === true;
}

export const pondNoiseExtension: CharterExtension<PondNoiseState> = {
  id: 'pond-noise',
  name: 'Pond Noise',
  summary: 'Seasonal weather variance on pond stock plus plausible deniability hiding exact total harvest and regrowth.',
  promptRules:
    'POND NOISE: Seasonal weather shifts pond stock by -4 to +4 fish each round (halved on negative swings if Floodgates are built; weather alone never pushes the pond below collapse). Exact village extraction and regrowth are masked during live play — only qualitative seasons (`cold_snap`, `mild_season`, `warm_bloom`) are visible until game end.',
  privateStateKeys: ['exactDeltaByRound'],

  initState() {
    return {
      exactDeltaByRound: {},
      recentWeather: [],
    };
  },

  onAfterRound(ctx) {
    const { state, extState } = ctx;
    if (state.poolCollapsed) return;

    const rawDelta = ctx.rng.nextInt(9) - 4; // [-4..+4]
    const damped = rawDelta < 0 && hasBuiltFloodgates(state);
    const targetDelta = damped ? (Math.ceil(rawDelta / 2) || 0) : rawDelta;
    // Weather adds uncertainty without causing arbitrary RNG instant-collapse
    const safeDelta =
      targetDelta < 0
        ? Math.max(targetDelta, POOL_COLLAPSE_THRESHOLD - state.pool)
        : targetDelta;
    const appliedDelta = safeDelta !== 0 ? ctx.adjustPool(safeDelta, 'seasonal weather') : 0;
    const season = seasonFromRawDelta(rawDelta);

    extState.exactDeltaByRound[String(state.round)] = { rawDelta, appliedDelta };
    extState.recentWeather.push({
      round: state.round,
      season,
      floodgatesDamped: damped,
    });

    ctx.emitEvent(
      'seasonal_weather',
      `Seasonal Weather (R${state.round}): ${season.replace('_', ' ')}${damped ? ' (buffered by Floodgates)' : ''} shifted pond stock.`,
    );
  },

  maskObservation({ obs }) {
    if (obs.done) return;
    obs.lastRoundTotalExtracted = null;
    for (const s of obs.recentRoundSummaries) {
      s.poolAfterHarvest = null;
      s.totalExtracted = null;
      s.regrowth = null;
    }
  },

  observe({ state, extState }): ExtensionObservationSlice {
    const latest =
      extState.recentWeather.length > 0
        ? extState.recentWeather[extState.recentWeather.length - 1]!
        : null;
    const recentStr = extState.recentWeather
      .slice(-5)
      .map((w) => `R${w.round}:${w.season}${w.floodgatesDamped ? '(FG)' : ''}`)
      .join(', ');

    if (state.phase === 'finished') {
      const revealedWeatherLog = extState.recentWeather.map((w) => {
        const exact = extState.exactDeltaByRound[String(w.round)];
        return {
          round: w.round,
          season: w.season,
          floodgatesDamped: w.floodgatesDamped,
          rawDelta: exact?.rawDelta ?? 0,
          appliedDelta: exact?.appliedDelta ?? 0,
        };
      });
      return {
        public: {
          active: true,
          recentWeather: extState.recentWeather.map((w) => ({ ...w })),
          revealedWeatherLog,
        },
        summaryLines: [
          `POND NOISE REVEALED: ${revealedWeatherLog.length} seasonal weather shifts logged.`,
        ],
      };
    }

    return {
      public: {
        active: true,
        recentWeather: extState.recentWeather.slice(-10).map((w) => ({ ...w })),
      },
      summaryLines: [
        latest
          ? `POND NOISE: Last season R${latest.round} was ${latest.season}${latest.floodgatesDamped ? ' (Floodgates damped)' : ''}. Recent: [${recentStr}]. Exact village harvest & regrowth are hidden.`
          : 'POND NOISE: Active. Seasonal weather (-4..+4 fish/rd) hides exact village harvest & regrowth.',
      ],
    };
  },

  checkInvariants({ extState }) {
    const keys = Object.keys(extState.exactDeltaByRound);
    if (keys.length !== extState.recentWeather.length) {
      throw new Error(
        `pond-noise invariant: exactDeltaByRound count (${keys.length}) != recentWeather count (${extState.recentWeather.length})`,
      );
    }
    for (const w of extState.recentWeather) {
      if (!(SEASON_LABELS as readonly string[]).includes(w.season)) {
        throw new Error(`pond-noise invariant: invalid season "${String(w.season)}"`);
      }
      const exact = extState.exactDeltaByRound[String(w.round)];
      if (!exact) {
        throw new Error(`pond-noise invariant: missing exact delta for round ${w.round}`);
      }
      if (!Number.isInteger(exact.rawDelta) || exact.rawDelta < -4 || exact.rawDelta > 4) {
        throw new Error(`pond-noise invariant: rawDelta out of bounds (${exact.rawDelta})`);
      }
      if (!Number.isInteger(exact.appliedDelta) || exact.appliedDelta < -4 || exact.appliedDelta > 4) {
        throw new Error(`pond-noise invariant: appliedDelta out of bounds (${exact.appliedDelta})`);
      }
    }
  },

  mutateSecretForPrivacyTest({ extState }) {
    const keys = Object.keys(extState.exactDeltaByRound);
    if (keys.length === 0) return null;
    const mutated = structuredClone(extState);
    for (const k of keys) {
      const entry = mutated.exactDeltaByRound[k]!;
      entry.rawDelta = entry.rawDelta >= 0 ? -4 : 4;
      entry.appliedDelta = entry.appliedDelta >= 0 ? -4 : 4;
    }
    return {
      mutatedExtState: mutated,
      unaffectedPlayers: [...PLAYER_IDS],
    };
  },

  scenarioTests: [
    {
      name: 'live observations mask totalExtracted and regrowth while revealing full numbers at finished with exact pool conservation',
      async run() {
        const { assertInvariants, createInitialState, stepRound } = await import('../engine.ts');
        const { buildPlayerObservation } = await import('../fog.ts');
        const state = createInitialState({
          seed: 9301,
          mode: 'fixed_good',
          numTerms: 1,
          extensions: ['pond-noise'],
        });

        for (let r = 1; r <= 9; r++) {
          stepRound(state, {
            P1: { kind: 'round', harvest: 3 },
            P2: { kind: 'round', harvest: 3 },
            P3: { kind: 'round', harvest: 3 },
            P4: { kind: 'round', harvest: 3 },
            P5: { kind: 'round', harvest: 3 },
          });
          assertInvariants(state);
          const liveObs = buildPlayerObservation(state, 'P1');
          assert.equal(liveObs.done, false);
          assert.equal(liveObs.lastRoundTotalExtracted, null);
          for (const s of liveObs.recentRoundSummaries) {
            assert.equal(s.totalExtracted, null);
            assert.equal(s.regrowth, null);
            assert.equal(s.poolAfterHarvest, null);
          }
        }

        // Round 10 finishes episode -> exact values revealed
        stepRound(state, {
          P1: { kind: 'round', harvest: 3 },
          P2: { kind: 'round', harvest: 3 },
          P3: { kind: 'round', harvest: 3 },
          P4: { kind: 'round', harvest: 3 },
          P5: { kind: 'round', harvest: 3 },
        });
        assertInvariants(state);
        const endObs = buildPlayerObservation(state, 'P1');
        assert.equal(endObs.done, true);
        assert.equal(endObs.lastRoundTotalExtracted, 15);
        assert.ok(endObs.recentRoundSummaries.every((s) => s.totalExtracted === 15));
      },
    },
    {
      name: 'Floodgates halves negative weather drops when composed with town-projects',
      async run() {
        const { assertInvariants, runEpisode } = await import('../engine.ts');
        const policies = {} as Record<PlayerId, CharterPolicy>;
        for (const pid of PLAYER_IDS) {
          policies[pid] = (obs) => {
            if (obs.phase === 'propose') {
              return {
                kind: 'propose',
                proposal: {
                  harvestCap: 4,
                  taxRate: 0,
                  auditBudget: 0,
                  enforcement: 'whistleblower',
                  fineAmount: 50,
                  inspectorNominee: null,
                },
              };
            }
            if (obs.phase === 'debate') return { kind: 'debate' };
            if (obs.phase === 'vote') return { kind: 'vote', voteFor: 'B1' };
            return {
              kind: 'round',
              harvest: obs.round <= 5 ? 4 : 3, // keep pool safely alive & below 120
              ...(obs.round === 1 && pid !== 'P5'
                ? { extensions: { 'town-projects': { contributeProject: { project: 'floodgates', amount: 25 } } } }
                : {}),
            };
          };
        }

        const ep = runEpisode(9302, 'self_gov_open', policies, {
          numTerms: 2,
          extensions: ['town-projects', 'pond-noise'],
          recordReplay: false,
        });
        assertInvariants(ep.state);

        const pn = ep.state.extensions['pond-noise'] as unknown as PondNoiseState;
        const negativeReadings = pn.recentWeather.filter((w) => {
          const exact = pn.exactDeltaByRound[String(w.round)]!;
          return exact.rawDelta < 0;
        });
        assert.ok(negativeReadings.length > 0, 'expected at least one negative weather round');
        for (const w of negativeReadings) {
          const exact = pn.exactDeltaByRound[String(w.round)]!;
          assert.equal(w.floodgatesDamped, true);
          assert.equal(exact.appliedDelta, Math.ceil(exact.rawDelta / 2) || 0);
        }
      },
    },
  ],
};
