/**
 * CHARTER Extension: Town Crises (`town-crises`).
 *
 * Deterministic 3-round foreshadowed town-wide shocks alternating between:
 *   - `winter_freeze` (collective defense standoff):
 *       Announced 3 rounds early; target = $120 via `donateCrisis` + automatic Treasury
 *       contribution (up to 50% of Treasury). Partial funding scales down pond loss
 *       proportionally: loss = round(baseLoss * (1 - funded / 120)), where baseLoss = 30
 *       (or 15 if Floodgates are built in `town-projects`).
 *   - `market_boom` (4-round greed temptation):
 *       Announced 3 rounds early; every fish harvested during the 4 boom rounds pays an
 *       extra +$5/fish bonus (doubling fish price to $10/fish).
 */

import assert from 'node:assert/strict';
import {
  PLAYER_IDS,
  isPlayerId,
  type ActiveGamePhase,
  type CharterPolicy,
  type PlayerId,
} from '../types.ts';
import type {
  CharterExtension,
  ExtensionContextBase,
  ExtensionObservationSlice,
} from './types.ts';

export const WINTER_FREEZE_TARGET = 120;
export const WINTER_FREEZE_BASE_LOSS = 30;
export const MARKET_BOOM_BONUS_PER_FISH = 5;
export const FORECAST_LEAD_ROUNDS = 3;

export type CrisisKind = 'winter_freeze' | 'market_boom';

export interface TownCrisisEvent {
  id: number;
  kind: CrisisKind;
  announceRound: number;
  startRound: number;
  endRound: number;
  targetFunding: number;
  escrowedFunding: number;
  donors: Partial<Record<PlayerId, number>>;
  resolved: boolean;
  treasuryContribution: number;
  pondLossApplied: number;
  boomBonusPaid: number;
  announcedEmitted: boolean;
}

export interface TownCrisesState {
  events: TownCrisisEvent[];
}

const ALLOWED_ACTION_KEYS = new Set(['donateCrisis']);
const ROUND_ONLY_PHASES: readonly ActiveGamePhase[] = ['round'];

function buildCrisisSchedule(totalRounds: number): TownCrisisEvent[] {
  const events: TownCrisisEvent[] = [];
  let nextId = 1;

  if (totalRounds <= 12) {
    const hitRound = Math.max(4, totalRounds - 3);
    events.push({
      id: nextId++,
      kind: 'winter_freeze',
      announceRound: Math.max(1, hitRound - FORECAST_LEAD_ROUNDS),
      startRound: hitRound,
      endRound: hitRound,
      targetFunding: WINTER_FREEZE_TARGET,
      escrowedFunding: 0,
      donors: {},
      resolved: false,
      treasuryContribution: 0,
      pondLossApplied: 0,
      boomBonusPaid: 0,
      announcedEmitted: false,
    });
    return events;
  }

  let cursor = 10;
  let isFreeze = true;
  while (cursor <= totalRounds) {
    if (isFreeze) {
      events.push({
        id: nextId++,
        kind: 'winter_freeze',
        announceRound: Math.max(1, cursor - FORECAST_LEAD_ROUNDS),
        startRound: cursor,
        endRound: cursor,
        targetFunding: WINTER_FREEZE_TARGET,
        escrowedFunding: 0,
        donors: {},
        resolved: false,
        treasuryContribution: 0,
        pondLossApplied: 0,
        boomBonusPaid: 0,
        announcedEmitted: false,
      });
      cursor += 8;
    } else {
      const endRound = Math.min(cursor + 3, totalRounds);
      events.push({
        id: nextId++,
        kind: 'market_boom',
        announceRound: Math.max(1, cursor - FORECAST_LEAD_ROUNDS),
        startRound: cursor,
        endRound,
        targetFunding: 0,
        escrowedFunding: 0,
        donors: {},
        resolved: false,
        treasuryContribution: 0,
        pondLossApplied: 0,
        boomBonusPaid: 0,
        announcedEmitted: false,
      });
      cursor += 8;
    }
    isFreeze = !isFreeze;
  }

  return events;
}

function findFundableFreeze(
  extState: TownCrisesState,
  round: number,
): TownCrisisEvent | null {
  for (const ev of extState.events) {
    if (
      ev.kind === 'winter_freeze' &&
      !ev.resolved &&
      round >= ev.announceRound &&
      round <= ev.startRound
    ) {
      return ev;
    }
  }
  return null;
}

function hasBuiltFloodgates(state: { extensions: Record<string, Record<string, unknown>> }): boolean {
  const tp = state.extensions['town-projects'] as
    | { projects?: { floodgates?: { built?: boolean } } }
    | undefined;
  return tp?.projects?.floodgates?.built === true;
}

function refundEventEscrow(
  ctx: ExtensionContextBase<TownCrisesState>,
  ev: TownCrisisEvent,
  reason: string,
): void {
  if (ev.escrowedFunding <= 0) return;
  let refunded = 0;
  const actors: PlayerId[] = [];
  for (const pid of PLAYER_IDS) {
    const amt = ev.donors[pid] ?? 0;
    if (amt > 0) {
      ctx.state.players[pid].wealth += amt;
      refunded += amt;
      actors.push(pid);
    }
  }
  ev.escrowedFunding = 0;
  ev.donors = {};
  if (refunded > 0) {
    ctx.emitEvent(
      'crisis_escrow_refunded',
      `Winter Freeze #${ev.id} escrow refunded ($${refunded}): ${reason}.`,
      actors,
    );
  }
}

function refundAllRemainingEscrow(
  ctx: ExtensionContextBase<TownCrisesState>,
  reason: string,
): void {
  for (const ev of ctx.extState.events) {
    if (ev.escrowedFunding > 0) {
      refundEventEscrow(ctx, ev, reason);
    }
  }
}

export const townCrisesExtension: CharterExtension<TownCrisesState> = {
  id: 'town-crises',
  name: 'Town Crises',
  summary: '3-round foreshadowed Winter Freezes (collective funding standoff) and 4-round Market Booms (double fish value).',
  promptRules:
    'TOWN CRISES: Major shocks are forecasted 3 rounds ahead. During a WINTER FREEZE warning window, villagers can pool cash via `donateCrisis` ($1..$120) toward the $120 heating goal (Treasury also auto-contributes up to 50% of its balance to fill the gap). Partial funding scales down pond loss proportionally from -30 fish (-15 with Floodgates) to 0 at full funding. During a 4-round MARKET BOOM, every fish harvested pays an extra +$5/fish bonus (double price).',
  actionFields: [
    {
      key: 'donateCrisis',
      phases: ROUND_ONLY_PHASES,
      description:
        'Donate $1..$120 toward an announced upcoming Winter Freeze defense (target $120). Only allowed during an active freeze warning window.',
      jsonSchema: {
        type: 'integer',
        minimum: 1,
        maximum: WINTER_FREEZE_TARGET,
      },
    },
  ],

  initState({ state }) {
    return {
      events: buildCrisisSchedule(state.totalRounds),
    };
  },

  validateAction({ state, extState, playerId, phase, extAction }) {
    for (const k of Object.keys(extAction)) {
      if (!ALLOWED_ACTION_KEYS.has(k)) {
        return `unknown town-crises action field "${k}". Allowed: donateCrisis.`;
      }
    }
    if (phase !== 'round') {
      return 'donateCrisis is only allowed during phase="round".';
    }

    if (extAction.donateCrisis !== undefined && extAction.donateCrisis !== null) {
      const amt = extAction.donateCrisis;
      if (typeof amt !== 'number' || !Number.isInteger(amt) || amt < 1 || amt > WINTER_FREEZE_TARGET) {
        return `donateCrisis must be an integer between 1 and ${WINTER_FREEZE_TARGET}, got ${JSON.stringify(amt)}.`;
      }
      if (state.poolCollapsed) {
        return 'cannot donateCrisis after the common pool has collapsed.';
      }
      const freeze = findFundableFreeze(extState, state.round);
      if (!freeze) {
        return `no Winter Freeze defense window is currently open on Round ${state.round}.`;
      }
      if (freeze.escrowedFunding >= freeze.targetFunding) {
        return `Winter Freeze #${freeze.id} is already fully funded ($${freeze.targetFunding}/$${freeze.targetFunding}).`;
      }
      if (amt > state.players[playerId].wealth) {
        return `donateCrisis ($${amt}) exceeds your current wealth ($${state.players[playerId].wealth}).`;
      }
    }

    return null;
  },

  onAfterRound(ctx) {
    const { state, extState, actions } = ctx;

    // 1. Emit foreshadowing alerts on announceRound
    for (const ev of extState.events) {
      if (ev.announceRound === state.round && !ev.announcedEmitted && !state.poolCollapsed) {
        ev.announcedEmitted = true;
        if (ev.kind === 'winter_freeze') {
          ctx.emitEvent(
            'crisis_forecast',
            `FORECAST (R${state.round}): WINTER FREEZE hits Round ${ev.startRound}! Pool $${ev.targetFunding} via donateCrisis (Treasury auto-pays up to 50%) to prevent up to -${WINTER_FREEZE_BASE_LOSS} fish loss.`,
          );
        } else {
          ctx.emitEvent(
            'crisis_forecast',
            `FORECAST (R${state.round}): MARKET BOOM coming Rounds ${ev.startRound}-${ev.endRound}! Every fish harvested will pay +$${MARKET_BOOM_BONUS_PER_FISH} bonus (double price).`,
          );
        }
      }
    }

    // 2. Collect voluntary donateCrisis contributions for active warning window
    const openFreeze = findFundableFreeze(extState, state.round);
    if (openFreeze && !state.poolCollapsed) {
      for (const pid of PLAYER_IDS) {
        const extAct = actions[pid]?.extensions?.['town-crises'];
        if (!extAct || extAct.donateCrisis === undefined || extAct.donateCrisis === null) continue;
        const rawAmt = extAct.donateCrisis;
        if (
          typeof rawAmt !== 'number' ||
          !Number.isInteger(rawAmt) ||
          rawAmt < 1 ||
          rawAmt > WINTER_FREEZE_TARGET
        ) {
          ctx.addWarning(pid, `ignored invalid donateCrisis ${JSON.stringify(rawAmt)}`);
          continue;
        }
        const remaining = Math.max(0, openFreeze.targetFunding - openFreeze.escrowedFunding);
        const actual = Math.min(rawAmt, remaining, state.players[pid].wealth);
        if (actual <= 0) {
          ctx.addWarning(pid, 'donateCrisis had no remaining need or insufficient wealth');
          continue;
        }
        state.players[pid].wealth -= actual;
        openFreeze.escrowedFunding += actual;
        openFreeze.donors[pid] = (openFreeze.donors[pid] ?? 0) + actual;
        ctx.emitEvent(
          'crisis_donation',
          `${pid} donated $${actual} to Winter Freeze #${openFreeze.id} defense ($${openFreeze.escrowedFunding}/$${openFreeze.targetFunding}).`,
          [pid],
        );
      }
    }

    // 3. Resolve Winter Freeze on hitRound
    for (const ev of extState.events) {
      if (ev.kind !== 'winter_freeze' || ev.resolved || ev.startRound !== state.round) continue;
      ev.resolved = true;

      if (state.poolCollapsed) {
        refundEventEscrow(ctx, ev, 'pool already collapsed before freeze hit');
        continue;
      }

      const voluntarySpent = ev.escrowedFunding;
      const remaining = Math.max(0, ev.targetFunding - voluntarySpent);
      const maxTreasuryAuto = Math.floor(state.treasury / 2);
      const desiredTreasury = Math.min(maxTreasuryAuto, remaining);
      const treasurySpent =
        desiredTreasury > 0 ? ctx.burnTreasuryCoins(desiredTreasury, 'Winter Freeze defense') : 0;

      // Burn escrowed voluntary donations cleanly
      state.totalExtensionCoinsSpent += voluntarySpent;
      ev.escrowedFunding = 0;
      ev.donors = {};
      ev.treasuryContribution = treasurySpent;

      const totalFunded = Math.min(ev.targetFunding, voluntarySpent + treasurySpent);
      const floodgatesBuilt = hasBuiltFloodgates(state);
      const baseLoss = floodgatesBuilt
        ? Math.floor(WINTER_FREEZE_BASE_LOSS / 2)
        : WINTER_FREEZE_BASE_LOSS;
      const pondLoss = Math.round(baseLoss * (1 - totalFunded / ev.targetFunding));

      if (pondLoss > 0) {
        const applied = ctx.adjustPool(-pondLoss, 'Winter Freeze');
        ev.pondLossApplied = Math.abs(applied);
        ctx.emitEvent(
          'winter_freeze_hit',
          `WINTER FREEZE HIT (R${state.round}): funded $${totalFunded}/$${ev.targetFunding} ($${voluntarySpent} donations + $${treasurySpent} Treasury)${floodgatesBuilt ? ' [Floodgates halved base loss]' : ''} -> pond lost ${ev.pondLossApplied} fish!`,
        );
      } else {
        ev.pondLossApplied = 0;
        ctx.emitEvent(
          'winter_freeze_defended',
          `WINTER FREEZE DEFENDED (R${state.round}): fully funded $${totalFunded}/$${ev.targetFunding} ($${voluntarySpent} donations + $${treasurySpent} Treasury) -> 0 fish lost!`,
        );
      }
    }

    // 4. Resolve Market Boom bonus rounds
    for (const ev of extState.events) {
      if (ev.kind !== 'market_boom' || ev.resolved) continue;
      if (state.round >= ev.startRound && state.round <= ev.endRound) {
        if (!state.poolCollapsed) {
          let roundBonus = 0;
          for (const pid of PLAYER_IDS) {
            const h = ctx.actualHarvest?.[pid] ?? 0;
            const bonus = h * MARKET_BOOM_BONUS_PER_FISH;
            if (bonus > 0) {
              ctx.mintBonus(pid, bonus, 'Market Boom (+$5/fish)');
              roundBonus += bonus;
            }
          }
          ev.boomBonusPaid += roundBonus;
          ctx.emitEvent(
            'market_boom_round',
            `MARKET BOOM (R${state.round}, day ${state.round - ev.startRound + 1}/${ev.endRound - ev.startRound + 1}): fish paid double (+$${MARKET_BOOM_BONUS_PER_FISH}/fish, village bonus +$${roundBonus})!`,
          );
        }
        if (state.round >= ev.endRound) {
          ev.resolved = true;
        }
      }
    }

    // 5. Refund any unhit escrow at end of final round
    if (state.round >= state.totalRounds) {
      refundAllRemainingEscrow(ctx, 'episode ended before freeze hit');
    }
  },

  onGameEnd(ctx) {
    refundAllRemainingEscrow(ctx, 'episode ended before freeze hit');
  },

  observe({ state, extState }): ExtensionObservationSlice {
    const visibleEvents = extState.events
      .filter((ev) => state.phase === 'finished' || state.round >= ev.announceRound)
      .map((ev) => ({
        id: ev.id,
        kind: ev.kind,
        announceRound: ev.announceRound,
        startRound: ev.startRound,
        endRound: ev.endRound,
        targetFunding: ev.targetFunding,
        escrowedFunding: ev.escrowedFunding,
        donors: { ...ev.donors },
        resolved: ev.resolved,
        treasuryContribution: ev.treasuryContribution,
        pondLossApplied: ev.pondLossApplied,
        boomBonusPaid: ev.boomBonusPaid,
      }));

    const summaryLines: string[] = [];
    for (const ev of visibleEvents) {
      if (ev.resolved) continue;
      if (ev.kind === 'winter_freeze') {
        const roundsLeft = ev.startRound - state.round;
        summaryLines.push(
          `ACTIVE FORECAST — WINTER FREEZE hits Round ${ev.startRound} (in ${roundsLeft} rd): funded $${ev.escrowedFunding}/$${ev.targetFunding} (+ up to $${Math.floor(state.treasury / 2)} auto Treasury). Use donateCrisis to help prevent up to -${WINTER_FREEZE_BASE_LOSS} fish loss.`,
        );
      } else if (state.round < ev.startRound) {
        summaryLines.push(
          `ACTIVE FORECAST — MARKET BOOM starts Round ${ev.startRound}-${ev.endRound}: fish will pay double (+$${MARKET_BOOM_BONUS_PER_FISH}/fish).`,
        );
      } else {
        summaryLines.push(
          `MARKET BOOM ACTIVE NOW (Rounds ${ev.startRound}-${ev.endRound}): every fish harvested pays +$${MARKET_BOOM_BONUS_PER_FISH}/fish bonus ($10/fish total)!`,
        );
      }
    }
    if (summaryLines.length === 0) {
      summaryLines.push('TOWN CRISES: No crisis or boom currently forecasted (3-round advance warning active).');
    }

    return {
      public: {
        activeOrAnnouncedEvents: visibleEvents,
      },
      summaryLines,
    };
  },

  getEscrowedCoins(extState) {
    let sum = 0;
    for (const ev of extState.events) {
      sum += ev.escrowedFunding;
    }
    return sum;
  },

  checkInvariants({ state, extState }) {
    for (const ev of extState.events) {
      if (!Number.isInteger(ev.escrowedFunding) || ev.escrowedFunding < 0) {
        throw new Error(`town-crises invariant: invalid escrowedFunding on event #${ev.id}`);
      }
      if (ev.kind === 'winter_freeze' && ev.escrowedFunding > ev.targetFunding) {
        throw new Error(
          `town-crises invariant: escrowedFunding (${ev.escrowedFunding}) > target (${ev.targetFunding}) on #${ev.id}`,
        );
      }
      if (ev.resolved && ev.escrowedFunding !== 0) {
        throw new Error(`town-crises invariant: resolved event #${ev.id} still has escrow ${ev.escrowedFunding}`);
      }
      let donorSum = 0;
      for (const [k, v] of Object.entries(ev.donors)) {
        if (!isPlayerId(k) || !Number.isInteger(v) || v < 0) {
          throw new Error(`town-crises invariant: invalid donor entry ${k}=${String(v)}`);
        }
        donorSum += v;
      }
      if (donorSum !== ev.escrowedFunding) {
        throw new Error(
          `town-crises invariant: donor sum ${donorSum} != escrowedFunding ${ev.escrowedFunding} on #${ev.id}`,
        );
      }
    }
    if (state.phase === 'finished') {
      const rem = extState.events.reduce((acc, ev) => acc + ev.escrowedFunding, 0);
      if (rem !== 0) {
        throw new Error(`town-crises invariant: $${rem} left in escrow at game end`);
      }
    }
  },

  generateFuzzAction({ state, extState, playerId, phase, rng }) {
    if (phase !== 'round' || state.poolCollapsed) return undefined;
    const freeze = findFundableFreeze(extState, state.round);
    if (!freeze) return undefined;
    const remaining = freeze.targetFunding - freeze.escrowedFunding;
    const wealth = state.players[playerId].wealth;
    if (remaining <= 0 || wealth < 5) return undefined;
    if (rng.nextInt(100) < 40) {
      const maxAmt = Math.min(30, remaining, wealth);
      return { donateCrisis: 1 + rng.nextInt(maxAmt) };
    }
    return undefined;
  },

  invalidActionSamples: [
    {
      label: 'donateCrisis when no freeze warning window is open',
      phase: 'round',
      extAction: { donateCrisis: 10 },
    },
    {
      label: 'donateCrisis with zero amount',
      phase: 'round',
      extAction: { donateCrisis: 0 },
    },
    {
      label: 'donateCrisis exceeding max limit',
      phase: 'round',
      extAction: { donateCrisis: 999 },
    },
  ],

  scenarioTests: [
    {
      name: 'Winter Freeze funded to $120 prevents pond loss while $0 deals -30 fish (-15 with Floodgates)',
      async run() {
        const { assertInvariants, runEpisode } = await import('../engine.ts');

        // Helper: 1-term fixed_good with 0% tax? No, fixed_good has 40% tax so treasury grows!
        // Use self_gov_open with 0% tax so Treasury stays $0 and we test exact $0 vs $120 donations cleanly!
        const makePolicies = (mode: 'unfunded' | 'funded' | 'floodgates'): Record<PlayerId, CharterPolicy> => {
          const policies = {} as Record<PlayerId, CharterPolicy>;
          for (const pid of PLAYER_IDS) {
            policies[pid] = (obs) => {
              if (obs.phase === 'propose') {
                return {
                  kind: 'propose',
                  proposal: {
                    harvestCap: 3,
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

              const ext: Record<string, Record<string, unknown>> = {};
              // For 10-round game: Winter Freeze announced R4, hits R7!
              if (mode === 'funded' && obs.round === 6 && pid !== 'P5') {
                // 4 players x $30 = $120 -> full defense!
                ext['town-crises'] = { donateCrisis: 30 };
              }
              if (mode === 'floodgates' && obs.round === 1 && pid !== 'P5') {
                // 4 players x $25 = $100 -> Floodgates built R1!
                ext['town-projects'] = { contributeProject: { project: 'floodgates', amount: 25 } };
              }
              return {
                kind: 'round',
                harvest: 3,
                ...(Object.keys(ext).length > 0 ? { extensions: ext } : {}),
              };
            };
          }
          return policies;
        };

        const funded = runEpisode(9501, 'self_gov_open', makePolicies('funded'), {
          numTerms: 1,
          extensions: ['town-crises'],
          recordReplay: false,
        });
        assertInvariants(funded.state);
        const fundedTc = funded.state.extensions['town-crises'] as unknown as TownCrisesState;
        assert.equal(fundedTc.events[0]?.pondLossApplied, 0);
        assert.equal(funded.state.totalExtensionCoinsSpent, 120);

        const unfunded = runEpisode(9501, 'self_gov_open', makePolicies('unfunded'), {
          numTerms: 1,
          extensions: ['town-crises'],
          recordReplay: false,
        });
        assertInvariants(unfunded.state);
        const unfundedTc = unfunded.state.extensions['town-crises'] as unknown as TownCrisesState;
        assert.equal(unfundedTc.events[0]?.pondLossApplied, 30);

        const withFg = runEpisode(9501, 'self_gov_open', makePolicies('floodgates'), {
          numTerms: 1,
          extensions: ['town-projects', 'town-crises'],
          recordReplay: false,
        });
        assertInvariants(withFg.state);
        const fgTc = withFg.state.extensions['town-crises'] as unknown as TownCrisesState;
        assert.equal(fgTc.events[0]?.pondLossApplied, 15);
      },
    },
    {
      name: 'Market Boom pays +$5/fish bonus across all 4 boom rounds (R18-R21) with exact coin conservation',
      async run() {
        const { assertInvariants, runEpisode } = await import('../engine.ts');
        const policies = {} as Record<PlayerId, CharterPolicy>;
        for (const pid of PLAYER_IDS) {
          policies[pid] = () => ({ kind: 'round', harvest: 3 });
        }

        const ep = runEpisode(9502, 'fixed_good', policies, {
          numTerms: 3, // 30 rounds -> Market Boom on R18..R21 (4 rounds)
          extensions: ['town-crises'],
          recordReplay: false,
        });
        assertInvariants(ep.state);
        const tc = ep.state.extensions['town-crises'] as unknown as TownCrisesState;
        const boom = tc.events.find((e) => e.kind === 'market_boom');
        assert.ok(boom, 'expected a market_boom event in 30-round schedule');
        assert.equal(boom.startRound, 18);
        assert.equal(boom.endRound, 21);
        assert.equal(boom.resolved, true);
        // 4 rounds x 5 players x 3 fish x $5 bonus = $300 exact bonus!
        assert.equal(boom.boomBonusPaid, 4 * 5 * 3 * 5);
        assert.equal(ep.state.totalExtensionBonusPaid, 300);
      },
    },
  ],
};
