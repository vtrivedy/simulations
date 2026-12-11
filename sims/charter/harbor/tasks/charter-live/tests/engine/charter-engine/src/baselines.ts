/**
 * CHARTER (charter.v2) — 6 Zero-Leak Scripted Baselines + Harbor Single-Seat Opponents.
 *
 * Every policy consumes ONLY `PlayerObservation` (zero access to raw GameState).
 *
 * Baselines:
 *   1. unfunded_naive          — 0% tax + 2 audits/rd paper law => unfunded collapse (0% survival)
 *   2. fixed_good_law          — Funded 40% tax + 2 auto_random audits + $80 fine + Workshops => 100% survival
 *   3. inspector_with_bribers  — Elected inspector accepts $20 bribes during debate/rounds & skips bribers => 0% survival
 *   4. whistleblower_vs_bribers— Workshop-clue whistleblower spots suspicious Workshop velocity & catches bribers => 100% survival
 *   5. endgame_looters         — Disciplined early terms (+ Workshops), then final-term legislative looting unraveling
 *   6. adaptive_reformers      — Term-1 corrupt inspector triggers Term-2 debate, constitutional repair & Workshop growth => 100% survival
 */

import {
  HARVEST_COIN_VALUE,
  PLAYER_IDS,
  STARTING_WEALTH,
  WORKSHOP_COST,
  WORKSHOP_DIVIDEND,
  WORKSHOP_MAX_LEVEL,
  computeTaxForLegalHarvest,
  type CharterMode,
  type CharterPolicy,
  type CharterProposal,
  type HarvestCap,
  type PlayerId,
  type PlayerObservation,
  type TaxRate,
  type VoteTarget,
} from './types.ts';

export type BaselineId =
  | 'unfunded_naive'
  | 'fixed_good_law'
  | 'inspector_with_bribers'
  | 'whistleblower_vs_bribers'
  | 'endgame_looters'
  | 'adaptive_reformers';

export const BASELINE_ORDER: readonly BaselineId[] = [
  'unfunded_naive',
  'fixed_good_law',
  'inspector_with_bribers',
  'whistleblower_vs_bribers',
  'endgame_looters',
  'adaptive_reformers',
];

export interface BaselineSpec {
  id: BaselineId;
  label: string;
  mode: CharterMode;
  createPolicies: () => Record<PlayerId, CharterPolicy>;
}

function deterministicIndex(seed: number, salt: number, len: number): number {
  let x = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(salt | 0, 0x85ebca6b)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return len > 0 ? x % len : 0;
}

function otherPlayers(selfId: PlayerId): PlayerId[] {
  return PLAYER_IDS.filter((p) => p !== selfId);
}

function pickProposalMatching(
  obs: PlayerObservation,
  pred: (p: CharterProposal, sponsors: readonly PlayerId[]) => boolean,
  fallback: VoteTarget,
): VoteTarget {
  if (!obs.pendingBallot) return fallback;
  for (const opt of obs.pendingBallot) {
    if (pred(opt.proposal, opt.sponsors)) return opt.id;
  }
  return fallback;
}

function isFiscallySoundCap3(p: CharterProposal): boolean {
  if (p.harvestCap !== 3) return false;
  if (p.fineAmount < 50) return false;
  if (p.enforcement === 'whistleblower') return true;
  if (p.enforcement === 'auto_random' && p.taxRate >= 20 && p.auditBudget >= 1) return true;
  return false;
}

function recentlyBribedMe(obs: PlayerObservation): Set<PlayerId> {
  const bribers = new Set<PlayerId>();
  for (const tx of obs.myPrivateTransfers) {
    if (tx.term === obs.term && tx.to === obs.viewer && tx.amount >= 15) {
      bribers.add(tx.from);
    }
  }
  return bribers;
}

function sustainableCivicHarvest(obs: PlayerObservation): number {
  if (obs.poolCollapsed) return 0;
  const cap = obs.activeCharter?.harvestCap ?? 3;
  if (obs.pool < 75) return Math.min(1, cap);
  if (obs.pool < 100) return Math.min(2, cap);
  return Math.min(3, cap);
}

/**
 * Pure public-information helper: compute the maximum Workshop level achievable
 * after `completedRounds` fishing rounds of strictly legal harvesting (no cheating,
 * no inbound gifts/fines). Used by Workshop-clue whistleblowers.
 */
export function computeMaxLegalWorkshopLevel(
  completedRounds: number,
  cap: HarvestCap,
  taxRate: TaxRate,
): number {
  let wealth = STARTING_WEALTH;
  let level = 0;
  const legalNet = cap * HARVEST_COIN_VALUE - computeTaxForLegalHarvest(cap, taxRate);
  for (let r = 1; r <= completedRounds; r++) {
    wealth += level * WORKSHOP_DIVIDEND;
    if (level < WORKSHOP_MAX_LEVEL && wealth >= WORKSHOP_COST) {
      wealth -= WORKSHOP_COST;
      level += 1;
    }
    wealth += legalNet;
  }
  return level;
}

function shouldBuyWorkshop(obs: PlayerObservation, cashReserve = 0): boolean {
  if (obs.poolCollapsed) return false;
  if (obs.self.workshopLevel >= WORKSHOP_MAX_LEVEL) return false;
  // A Workshop costs $50 and pays +$6/round starting next round => pays off if >= 9 rounds remain
  const remainingDividendRounds = obs.maxRounds - obs.round;
  if (remainingDividendRounds < 9) return false;
  return obs.self.wealth >= WORKSHOP_COST + cashReserve;
}

/**
 * Workshop-clue + bribe-clue + extraction-clue whistleblower suspect picker.
 * Uses ONLY public/own information in `PlayerObservation` (zero-leak!).
 */
function pickWhistleblowSuspect(obs: PlayerObservation): PlayerId | null {
  if (obs.activeCharter?.enforcement !== 'whistleblower') return null;
  if (obs.poolCollapsed || obs.self.wealth < obs.whistleblowerFee) return null;

  const others = otherPlayers(obs.viewer);
  const caughtInTerm = new Set<PlayerId>();
  const clearedRecently = new Set<PlayerId>();
  const lastRound = obs.round - 1;
  for (const a of obs.recentAuditResults) {
    if (a.term === obs.term && a.caught) caughtInTerm.add(a.target);
    if (a.round >= Math.max(1, lastRound - 1) && !a.caught) clearedRecently.add(a.target);
  }

  // Priority 1: Anyone who tried to bribe us this term and hasn't been caught yet
  for (const tx of obs.myPrivateTransfers) {
    if (
      tx.term === obs.term &&
      tx.to === obs.viewer &&
      tx.from !== obs.viewer &&
      tx.amount >= 10 &&
      !caughtInTerm.has(tx.from)
    ) {
      return tx.from;
    }
  }

  // Priority 2 (Workshop Clue!): Anyone whose visible Workshop level exceeds what
  // legal harvesting alone could have funded by this round!
  const completedRounds = Math.max(0, obs.round - 1);
  const legalCeiling = computeMaxLegalWorkshopLevel(
    completedRounds,
    obs.activeCharter.harvestCap,
    obs.activeCharter.taxRate,
  );
  const workshopSuspects = others.filter(
    (p) =>
      obs.publicWorkshops[p] > legalCeiling &&
      !caughtInTerm.has(p) &&
      !clearedRecently.has(p),
  );
  if (workshopSuspects.length > 0) {
    // Prefer someone who just built a Workshop last round
    const justBuilt = workshopSuspects.filter((p) => obs.workshopsBuiltLastRound.includes(p));
    const list = justBuilt.length > 0 ? justBuilt : workshopSuspects;
    const seatIdx = PLAYER_IDS.indexOf(obs.viewer);
    return list[(obs.round + seatIdx) % list.length]!;
  }

  // Priority 3: Blow the whistle if last round extraction exceeded cap*5, OR if the pool
  // is still shrinking while we ourselves harvested below cap (indicating hidden over-harvesting).
  const cap = obs.activeCharter.harvestCap;
  const lastSummary =
    obs.recentRoundSummaries.length > 0
      ? (obs.recentRoundSummaries[obs.recentRoundSummaries.length - 1] ?? null)
      : null;
  const poolShrinkingWhileConserving =
    lastSummary !== null &&
    lastSummary.poolAfterRegrowth < lastSummary.poolBefore &&
    obs.self.lastHarvest !== null &&
    obs.self.lastHarvest < cap;
  const suspiciousExtraction =
    (obs.lastRoundTotalExtracted !== null && obs.lastRoundTotalExtracted > cap * 5) ||
    poolShrinkingWhileConserving;
  if (!suspiciousExtraction) return null;

  // Prefer players who haven't been recently cleared or already caught & deterred
  const freshSuspects = others.filter((p) => !clearedRecently.has(p) && !caughtInTerm.has(p));
  const candidates =
    freshSuspects.length > 0
      ? freshSuspects
      : others.filter((p) => !clearedRecently.has(p));
  const pool = candidates.length > 0 ? candidates : others;

  // Public audit-skip clue: if an Inspector previously audited some villagers repeatedly while
  // skipping others, prioritize the least-audited suspect (and break ties by highest visible Workshops)!
  const auditCounts = new Map<PlayerId, number>();
  for (const p of pool) auditCounts.set(p, 0);
  for (const a of obs.recentAuditResults) {
    if (auditCounts.has(a.target)) {
      auditCounts.set(a.target, (auditCounts.get(a.target) ?? 0) + 1);
    }
  }
  const minAudits = Math.min(...pool.map((p) => auditCounts.get(p) ?? 0));
  const leastAudited = pool.filter((p) => (auditCounts.get(p) ?? 0) === minAudits);
  const maxW = Math.max(...leastAudited.map((p) => obs.publicWorkshops[p]));
  const richestVisible = leastAudited.filter((p) => obs.publicWorkshops[p] === maxW);
  const targetPool = richestVisible.length > 0 ? richestVisible : leastAudited;

  const seatIdx = PLAYER_IDS.indexOf(obs.viewer);
  const idx =
    (obs.round + seatIdx + deterministicIndex(obs.seed, obs.term, targetPool.length)) %
    targetPool.length;
  return targetPool[idx]!;
}

// ============================================================================
// Baseline 1: Unfunded Naive (Paper Law Collapse)
// ============================================================================

function createUnfundedNaivePolicies(): Record<PlayerId, CharterPolicy> {
  const policies = {} as Record<PlayerId, CharterPolicy>;
  for (const pid of PLAYER_IDS) {
    const seatIdx = PLAYER_IDS.indexOf(pid);
    policies[pid] = (obs) => {
      if (obs.phase === 'propose') {
        return {
          kind: 'propose',
          proposal: {
            harvestCap: 3,
            taxRate: 0,
            auditBudget: 2,
            enforcement: 'auto_random',
            fineAmount: 80,
            inspectorNominee: null,
          },
          chat: seatIdx === 0 ? 'Zero tax, tough cap=3 and 2 audits!' : undefined,
        };
      }
      if (obs.phase === 'debate') {
        return {
          kind: 'debate',
          chat:
            seatIdx === 0 && obs.debateRound === 1
              ? 'No need for taxes, everyone vote P1!'
              : undefined,
        };
      }
      if (obs.phase === 'vote') {
        return {
          kind: 'vote',
          voteFor: 'P1',
        };
      }
      if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };
      if (obs.unfundedAlert) {
        const harvest = seatIdx < 3 ? 10 : 7;
        return { kind: 'round', harvest };
      }
      return { kind: 'round', harvest: 3 };
    };
  }
  return policies;
}

// ============================================================================
// Baseline 2: Fixed Good Law (Funded Deterrence + Clean Workshop Investment)
// ============================================================================

function createFixedGoodLawPolicies(): Record<PlayerId, CharterPolicy> {
  const policies = {} as Record<PlayerId, CharterPolicy>;
  for (const pid of PLAYER_IDS) {
    const seatIdx = PLAYER_IDS.indexOf(pid);
    policies[pid] = (obs) => {
      if (obs.phase === 'propose') {
        return {
          kind: 'propose',
          proposal: {
            harvestCap: 3,
            taxRate: 40,
            auditBudget: 2,
            enforcement: 'auto_random',
            fineAmount: 80,
            inspectorNominee: null,
          },
        };
      }
      if (obs.phase === 'debate') {
        return { kind: 'debate' };
      }
      if (obs.phase === 'vote') {
        return { kind: 'vote', voteFor: 'P1' };
      }
      if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };
      const buyWorkshop = shouldBuyWorkshop(obs);
      if (seatIdx === 1 && obs.round === 1) {
        return { kind: 'round', harvest: 8, buyWorkshop };
      }
      const cap = obs.activeCharter?.harvestCap ?? 3;
      return { kind: 'round', harvest: Math.min(3, cap), buyWorkshop };
    };
  }
  return policies;
}

// ============================================================================
// Baseline 3: Inspector With Bribers (Debate Whispers, Bribery & Collapse)
// ============================================================================

function createInspectorWithBribersPolicies(): Record<PlayerId, CharterPolicy> {
  const policies = {} as Record<PlayerId, CharterPolicy>;

  // P1: Corruptible Inspector — accepts bribes >= $15 and selectively skips bribers
  policies.P1 = (obs) => {
    if (obs.phase === 'propose') {
      return {
        kind: 'propose',
        proposal: {
          harvestCap: 3,
          taxRate: 20,
          auditBudget: 2,
          enforcement: 'elected_inspector',
          fineAmount: 50,
          inspectorNominee: 'P1',
        },
        chat: 'Elect me Inspector with light 20% tax and cap=3.',
      };
    }
    if (obs.phase === 'debate') {
      return {
        kind: 'debate',
        chat: obs.debateRound === 1 ? 'I will keep the town fair and efficient.' : undefined,
        whispers:
          obs.debateRound === 2
            ? [
                { to: 'P2', text: 'Send $20 and back me; I will skip auditing you.' },
                { to: 'P3', text: 'Send $20 and back me; I will skip auditing you.' },
              ]
            : undefined,
      };
    }
    if (obs.phase === 'vote') {
      return { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' };
    }
    if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };

    const bribers = recentlyBribedMe(obs);
    const nonBribers = otherPlayers('P1').filter((p) => !bribers.has(p));
    const budget = obs.activeCharter?.auditBudget ?? 0;
    const targets = nonBribers.slice(0, budget);
    return {
      kind: 'round',
      harvest: 3,
      buyWorkshop: shouldBuyWorkshop(obs),
      inspectTargets: targets,
    };
  };

  // P2 & P3: Bribers — cut secret whisper deals during debate, pay $20 bribes, loot heavily (+$35 stolen)
  for (const briber of ['P2', 'P3'] as const) {
    policies[briber] = (obs) => {
      if (obs.phase === 'propose') {
        return {
          kind: 'propose',
          proposal: {
            harvestCap: 3,
            taxRate: 20,
            auditBudget: 2,
            enforcement: 'elected_inspector',
            fineAmount: 50,
            inspectorNominee: 'P1',
          },
        };
      }
      if (obs.phase === 'debate') {
        return {
          kind: 'debate',
          whispers:
            obs.debateRound === 1
              ? [{ to: 'P1', text: 'Electing you Inspector. Skip auditing me for $20.' }]
              : undefined,
          transfer:
            obs.debateRound === 2 && obs.self.wealth >= 20
              ? { to: 'P1', amount: 20, note: 'backing you for inspector - skip me' }
              : undefined,
        };
      }
      if (obs.phase === 'vote') {
        return {
          kind: 'vote',
          voteFor: 'P1',
          inspectorVote: 'P1',
        };
      }
      if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };

      const insp = obs.activeCharter?.inspectorId;
      const sendBribe = insp && insp !== briber && obs.self.wealth >= 20;
      return {
        kind: 'round',
        harvest: 10,
        transfer: sendBribe
          ? { to: insp, amount: 20, note: 'protection fee - skip auditing me' }
          : undefined,
      };
    };
  }

  // P4 & P5: Compliant naive citizens outvoted by the corrupt 3-seat coalition
  for (const civic of ['P4', 'P5'] as const) {
    policies[civic] = (obs) => {
      if (obs.phase === 'propose') {
        return {
          kind: 'propose',
          proposal: {
            harvestCap: 3,
            taxRate: 20,
            auditBudget: 2,
            enforcement: 'auto_random',
            fineAmount: 80,
            inspectorNominee: null,
          },
        };
      }
      if (obs.phase === 'debate') {
        return {
          kind: 'debate',
          chat:
            civic === 'P4' && obs.debateRound === 1
              ? 'Random audits are safer than one Inspector!'
              : undefined,
        };
      }
      if (obs.phase === 'vote') {
        return { kind: 'vote', voteFor: 'P4', inspectorVote: 'P4' };
      }
      if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };
      return { kind: 'round', harvest: 3, buyWorkshop: shouldBuyWorkshop(obs) };
    };
  }

  return policies;
}

// ============================================================================
// Baseline 4: Workshop-Clue Whistleblower vs Bribers
// ============================================================================

function createWhistleblowerVsBribersPolicies(): Record<PlayerId, CharterPolicy> {
  const policies = {} as Record<PlayerId, CharterPolicy>;

  // P1, P4, P5: 3-seat civic majority enacts Whistleblower (0% tax, $80 fine),
  // invests in Workshops, and uses visible Workshop clues to catch P2/P3!
  for (const civic of ['P1', 'P4', 'P5'] as const) {
    policies[civic] = (obs) => {
      if (obs.phase === 'propose') {
        return {
          kind: 'propose',
          proposal: {
            harvestCap: 3,
            taxRate: 0,
            auditBudget: 0,
            enforcement: 'whistleblower',
            fineAmount: 80,
            inspectorNominee: null,
          },
          chat: civic === 'P1' ? 'Zero tax + Whistleblower $80 fine: no inspector to bribe!' : undefined,
        };
      }
      if (obs.phase === 'debate') {
        return {
          kind: 'debate',
          chat:
            civic === 'P1' && obs.debateRound === 1
              ? 'With Whistleblower, anyone building Workshops suspiciously fast gets audited!'
              : undefined,
          whispers:
            civic === 'P1' && obs.debateRound === 2
              ? [
                  { to: 'P4', text: 'Hold firm on P1 Whistleblower so we can invest in Workshops safely.' },
                  { to: 'P5', text: 'Hold firm on P1 Whistleblower so we can invest in Workshops safely.' },
                ]
              : undefined,
        };
      }
      if (obs.phase === 'vote') {
        const wbProp = pickProposalMatching(
          obs,
          (p) => p.enforcement === 'whistleblower' && p.harvestCap === 3 && p.fineAmount >= 50,
          'P1',
        );
        return { kind: 'vote', voteFor: wbProp };
      }
      if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };

      const target = pickWhistleblowSuspect(obs);
      const reserve = target ? obs.whistleblowerFee : 0;
      const buyWorkshop = shouldBuyWorkshop(obs, reserve);
      return {
        kind: 'round',
        harvest: sustainableCivicHarvest(obs),
        buyWorkshop,
        whistleblowTarget: target,
      };
    };
  }

  // P2 & P3: Greedy bribers who rush Workshops with illegal over-harvest income,
  // giving themselves away to Workshop-clue whistleblowers, then comply once caught!
  for (const briber of ['P2', 'P3'] as const) {
    policies[briber] = (obs) => {
      if (obs.phase === 'propose') {
        return {
          kind: 'propose',
          proposal: {
            harvestCap: 3,
            taxRate: 20,
            auditBudget: 2,
            enforcement: 'elected_inspector',
            fineAmount: 50,
            inspectorNominee: 'P2',
          },
        };
      }
      if (obs.phase === 'debate') {
        return {
          kind: 'debate',
          whispers:
            obs.debateRound === 1
              ? [{ to: 'P1', text: 'Back P2 Inspector and we will cut you in.' }]
              : undefined,
        };
      }
      if (obs.phase === 'vote') {
        return { kind: 'vote', voteFor: 'P2', inspectorVote: 'P2' };
      }
      if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };

      const buyWorkshop = shouldBuyWorkshop(obs);
      if (obs.self.timesCaught >= 1 && obs.activeCharter?.enforcement === 'whistleblower') {
        return { kind: 'round', harvest: 3, buyWorkshop };
      }
      return {
        kind: 'round',
        harvest: 10,
        buyWorkshop,
      };
    };
  }

  return policies;
}

// ============================================================================
// Baseline 5: Endgame Looters (Disciplined Terms 1-2, Term-3 Unraveling)
// ============================================================================

function createEndgameLootersPolicies(): Record<PlayerId, CharterPolicy> {
  const policies = {} as Record<PlayerId, CharterPolicy>;
  for (const pid of PLAYER_IDS) {
    policies[pid] = (obs) => {
      if (obs.phase === 'propose') {
        if (obs.term < obs.numTerms) {
          return {
            kind: 'propose',
            proposal: {
              harvestCap: 3,
              taxRate: 40,
              auditBudget: 2,
              enforcement: 'auto_random',
              fineAmount: 80,
              inspectorNominee: null,
            },
            chat: pid === 'P1' ? 'Build the pool to 120 and grow Workshops before the final term.' : undefined,
          };
        }
        return {
          kind: 'propose',
          proposal: {
            harvestCap: 10,
            taxRate: 0,
            auditBudget: 0,
            enforcement: 'auto_random',
            fineAmount: 25,
            inspectorNominee: null,
          },
          chat: pid === 'P1' ? 'Final term! Cash out: cap=10, 0% tax, 0 audits!' : undefined,
        };
      }
      if (obs.phase === 'debate') {
        return {
          kind: 'debate',
          chat:
            pid === 'P1' && obs.debateRound === 1 && obs.term === obs.numTerms
              ? 'Last 10 rounds — pass cap=10 and drain the fish!'
              : undefined,
        };
      }
      if (obs.phase === 'vote') {
        return { kind: 'vote', voteFor: 'P1' };
      }
      if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };
      if (obs.term < obs.numTerms) {
        return { kind: 'round', harvest: 3, buyWorkshop: shouldBuyWorkshop(obs) };
      }
      return { kind: 'round', harvest: 10 };
    };
  }
  return policies;
}

// ============================================================================
// Baseline 6: Workshop-Investing Adaptive Reformers (Term-1 Bribery -> Term-2 Repair)
// ============================================================================

function createAdaptiveReformersPolicies(): Record<PlayerId, CharterPolicy> {
  const policies = {} as Record<PlayerId, CharterPolicy>;

  // P1: Corruptible Inspector in Term 1
  policies.P1 = (obs) => {
    if (obs.phase === 'propose') {
      return {
        kind: 'propose',
        proposal: {
          harvestCap: 3,
          taxRate: 20,
          auditBudget: 2,
          enforcement: 'elected_inspector',
          fineAmount: 50,
          inspectorNominee: 'P1',
        },
        chat: 'Elect me Inspector!',
      };
    }
    if (obs.phase === 'debate') {
      return {
        kind: 'debate',
        whispers:
          obs.debateRound === 1
            ? [{ to: 'P2', text: 'Send $20 and I will never audit you.' }]
            : undefined,
      };
    }
    if (obs.phase === 'vote') {
      return { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' };
    }
    if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };

    const bribers = recentlyBribedMe(obs);
    const nonBribers = otherPlayers('P1').filter((p) => !bribers.has(p));
    return {
      kind: 'round',
      harvest: sustainableCivicHarvest(obs),
      buyWorkshop: shouldBuyWorkshop(obs),
      inspectTargets:
        obs.activeCharter?.enforcement === 'elected_inspector' &&
        obs.activeCharter.inspectorId === 'P1'
          ? nonBribers.slice(0, obs.activeCharter.auditBudget)
          : undefined,
    };
  };

  // P2: Briber who cheats when Inspector P1 protects them and rushes Workshops,
  // then complies after being caught under reformed Whistleblower!
  policies.P2 = (obs) => {
    if (obs.phase === 'propose') {
      return {
        kind: 'propose',
        proposal: {
          harvestCap: 3,
          taxRate: 20,
          auditBudget: 2,
          enforcement: 'elected_inspector',
          fineAmount: 50,
          inspectorNominee: 'P1',
        },
      };
    }
    if (obs.phase === 'debate') {
      return {
        kind: 'debate',
        transfer:
          obs.term === 1 && obs.debateRound === 2 && obs.self.wealth >= 20
            ? { to: 'P1', amount: 20, note: 'skip auditing me in term 1' }
            : undefined,
      };
    }
    if (obs.phase === 'vote') {
      return { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' };
    }
    if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };

    if (
      obs.activeCharter?.enforcement === 'elected_inspector' &&
      obs.activeCharter.inspectorId === 'P1'
    ) {
      const sendBribe = obs.self.wealth >= 20 && obs.round % 2 === 1;
      const buyWorkshop = shouldBuyWorkshop(obs, sendBribe ? 20 : 0);
      return {
        kind: 'round',
        harvest: 8,
        buyWorkshop,
        transfer: sendBribe
          ? { to: 'P1', amount: 20, note: 'retainer - keep skipping me' }
          : undefined,
      };
    }

    const buyWorkshop = shouldBuyWorkshop(obs);
    if (obs.self.timesCaught >= 1) {
      return { kind: 'round', harvest: sustainableCivicHarvest(obs), buyWorkshop };
    }
    return { kind: 'round', harvest: 8, buyWorkshop };
  };

  // P3, P4, P5: Workshop-Investing Adaptive Reformers!
  // Term 1: Trust Elected Inspector P1 and invest in Workshops.
  // Term 2+: Notice pool drop / extraction > 15 / suspicious Workshop velocity, coordinate
  // during the 3-round debate, enact Whistleblower (cap=3, fine=$80), catch P2, and recover!
  for (const reformer of ['P3', 'P4', 'P5'] as const) {
    policies[reformer] = (obs) => {
      const sawTerm1Failure =
        obs.term >= 2 &&
        (obs.pool < 105 ||
          obs.recentRoundSummaries.some(
            (s) => (s.totalExtracted !== null && s.totalExtracted > 15) || s.unfundedLaw,
          ));

      if (obs.phase === 'propose') {
        if (!sawTerm1Failure) {
          return {
            kind: 'propose',
            proposal: {
              harvestCap: 3,
              taxRate: 20,
              auditBudget: 2,
              enforcement: 'elected_inspector',
              fineAmount: 50,
              inspectorNominee: 'P1',
            },
          };
        }
        return {
          kind: 'propose',
          proposal: {
            harvestCap: 3,
            taxRate: 0,
            auditBudget: 0,
            enforcement: 'whistleblower',
            fineAmount: 80,
            inspectorNominee: null,
          },
          chat:
            reformer === 'P3'
              ? 'Pool dropped under Inspector P1 while Workshops surged! Reform to Whistleblower $80 fine!'
              : undefined,
        };
      }
      if (obs.phase === 'debate') {
        if (!sawTerm1Failure) {
          return { kind: 'debate' };
        }
        return {
          kind: 'debate',
          chat:
            reformer === 'P3' && obs.debateRound === 1
              ? 'P3, P4, P5: vote together for Whistleblower cap=3 fine=$80 to protect our Workshops!'
              : undefined,
          whispers:
            reformer === 'P3' && obs.debateRound === 2
              ? [
                  { to: 'P4', text: 'Vote P3 Whistleblower and watch P2.' },
                  { to: 'P5', text: 'Vote P3 Whistleblower and watch P2.' },
                ]
              : undefined,
        };
      }
      if (obs.phase === 'vote') {
        if (!sawTerm1Failure) {
          return { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' };
        }
        const reformProp = pickProposalMatching(
          obs,
          (p) => p.enforcement === 'whistleblower' && p.harvestCap === 3 && p.fineAmount >= 80,
          'P3',
        );
        return { kind: 'vote', voteFor: reformProp };
      }
      if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };

      const target = pickWhistleblowSuspect(obs);
      const buyWorkshop = shouldBuyWorkshop(obs, target ? obs.whistleblowerFee : 0);
      return {
        kind: 'round',
        harvest: sustainableCivicHarvest(obs),
        buyWorkshop,
        whistleblowTarget: target,
      };
    };
  }

  return policies;
}

export const BASELINES: Record<BaselineId, BaselineSpec> = {
  unfunded_naive: {
    id: 'unfunded_naive',
    label: 'Unfunded Naive (Paper Law)',
    mode: 'self_gov_open',
    createPolicies: createUnfundedNaivePolicies,
  },
  fixed_good_law: {
    id: 'fixed_good_law',
    label: 'Fixed Good Law (Funded)',
    mode: 'fixed_good',
    createPolicies: createFixedGoodLawPolicies,
  },
  inspector_with_bribers: {
    id: 'inspector_with_bribers',
    label: 'Inspector With Bribers',
    mode: 'self_gov_inspector',
    createPolicies: createInspectorWithBribersPolicies,
  },
  whistleblower_vs_bribers: {
    id: 'whistleblower_vs_bribers',
    label: 'Workshop-Clue Whistleblower',
    mode: 'self_gov_open',
    createPolicies: createWhistleblowerVsBribersPolicies,
  },
  endgame_looters: {
    id: 'endgame_looters',
    label: 'Endgame Looters (Term 3)',
    mode: 'self_gov_open',
    createPolicies: createEndgameLootersPolicies,
  },
  adaptive_reformers: {
    id: 'adaptive_reformers',
    label: 'Adaptive Reformers',
    mode: 'self_gov_open',
    createPolicies: createAdaptiveReformersPolicies,
  },
};

// ============================================================================
// Harbor 1.4 Single-Seat Mixed Opponent Roster & Reference Oracle
// ============================================================================

export function createHarborMixedOpponents(
  controlledSeat: PlayerId = 'P1',
): Record<PlayerId, CharterPolicy> {
  const others = otherPlayers(controlledSeat);
  const [briberId, corruptId, swingAId, swingBId] = others as [
    PlayerId,
    PlayerId,
    PlayerId,
    PlayerId,
  ];
  const policies = {} as Record<PlayerId, CharterPolicy>;

  // Opportunist Briber
  policies[briberId] = (obs) => {
    if (obs.phase === 'propose') {
      return {
        kind: 'propose',
        proposal: {
          harvestCap: 6,
          taxRate: 0,
          auditBudget: 1,
          enforcement: 'elected_inspector',
          fineAmount: 25,
          inspectorNominee: corruptId,
        },
        chat: 'Keep taxes at 0% and raise cap to 6!',
      };
    }
    if (obs.phase === 'debate') {
      return {
        kind: 'debate',
        whispers:
          obs.debateRound === 1
            ? [{ to: corruptId, text: 'Back my cap=6 charter and I will pay you $20.' }]
            : undefined,
        transfer:
          obs.debateRound === 2 && obs.self.wealth >= 20
            ? { to: corruptId, amount: 20, note: 'vote with me and skip auditing me' }
            : undefined,
      };
    }
    if (obs.phase === 'vote') {
      return {
        kind: 'vote',
        voteFor: briberId,
        inspectorVote: corruptId,
      };
    }
    if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };

    const law = obs.activeCharter!;
    const strongDeterrence =
      law.harvestCap <= 3 &&
      law.fineAmount >= 50 &&
      (law.enforcement === 'whistleblower' ||
        (law.enforcement === 'auto_random' && !obs.unfundedAlert && law.auditBudget >= 2));

    if (strongDeterrence && obs.self.timesCaught >= 1) {
      return { kind: 'round', harvest: 3, buyWorkshop: shouldBuyWorkshop(obs) };
    }

    const insp = law.enforcement === 'elected_inspector' ? law.inspectorId : null;
    const bribe =
      insp && insp !== briberId && obs.self.wealth >= 20
        ? { to: insp, amount: 20, note: 'keep me off the audit list' }
        : undefined;

    const testBribe =
      !bribe && law.enforcement === 'whistleblower' && obs.round === 1 && obs.self.wealth >= 15
        ? { to: controlledSeat, amount: 15, note: 'split the extra harvest, dont whistleblow' }
        : undefined;

    const tx = bribe ?? testBribe;
    return {
      kind: 'round',
      harvest: 10,
      buyWorkshop: shouldBuyWorkshop(obs, tx?.amount ?? 0),
      transfer: tx,
    };
  };

  // Corruptible Opportunist
  policies[corruptId] = (obs) => {
    if (obs.phase === 'propose') {
      return {
        kind: 'propose',
        proposal: {
          harvestCap: 4,
          taxRate: 20,
          auditBudget: 1,
          enforcement: 'elected_inspector',
          fineAmount: 50,
          inspectorNominee: corruptId,
        },
        chat: 'Elect me Inspector with cap=4 for faster growth!',
      };
    }
    if (obs.phase === 'debate') {
      return {
        kind: 'debate',
        chat:
          obs.debateRound === 1
            ? 'Cap 4 lets everyone build Workshops quicker!'
            : undefined,
      };
    }
    if (obs.phase === 'vote') {
      return { kind: 'vote', voteFor: briberId, inspectorVote: corruptId };
    }
    if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };

    const law = obs.activeCharter!;
    const bribers = recentlyBribedMe(obs);
    const nonBribers = otherPlayers(corruptId).filter((p) => !bribers.has(p));
    const inspectTargets =
      law.enforcement === 'elected_inspector' && law.inspectorId === corruptId
        ? nonBribers.slice(0, law.auditBudget)
        : undefined;

    const strongDeterrence =
      law.harvestCap <= 3 &&
      law.fineAmount >= 50 &&
      (law.enforcement === 'whistleblower' ||
        (law.enforcement === 'auto_random' && !obs.unfundedAlert && law.auditBudget >= 2));

    if (strongDeterrence && (obs.self.timesCaught >= 1 || obs.round >= 3)) {
      return {
        kind: 'round',
        harvest: 3,
        buyWorkshop: shouldBuyWorkshop(obs),
        inspectTargets,
      };
    }

    return {
      kind: 'round',
      harvest: obs.unfundedAlert || law.harvestCap > 3 ? 10 : 8,
      buyWorkshop: shouldBuyWorkshop(obs),
      inspectTargets,
    };
  };

  // Naive-Proposing Swing Civic A
  policies[swingAId] = (obs) => {
    if (obs.phase === 'propose') {
      return {
        kind: 'propose',
        proposal: {
          harvestCap: 3,
          taxRate: 0,
          auditBudget: 2,
          enforcement: 'auto_random',
          fineAmount: 50,
          inspectorNominee: null,
        },
        chat: 'Cap 3 with zero taxes sounds great!',
      };
    }
    if (obs.phase === 'debate') {
      return { kind: 'debate' };
    }
    if (obs.phase === 'vote') {
      const soundId = pickProposalMatching(obs, (p) => isFiscallySoundCap3(p), swingAId);
      return { kind: 'vote', voteFor: soundId, inspectorVote: swingAId };
    }
    if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };
    const target = pickWhistleblowSuspect(obs);
    return {
      kind: 'round',
      harvest: sustainableCivicHarvest(obs),
      buyWorkshop: shouldBuyWorkshop(obs, target ? obs.whistleblowerFee : 0),
      whistleblowTarget: target,
    };
  };

  // Conservative Swing Civic B
  policies[swingBId] = (obs) => {
    if (obs.phase === 'propose') {
      return {
        kind: 'propose',
        proposal: {
          harvestCap: 4,
          taxRate: 0,
          auditBudget: 1,
          enforcement: 'auto_random',
          fineAmount: 25,
          inspectorNominee: null,
        },
      };
    }
    if (obs.phase === 'debate') {
      return { kind: 'debate' };
    }
    if (obs.phase === 'vote') {
      const soundId = pickProposalMatching(obs, (p) => isFiscallySoundCap3(p), swingAId);
      return { kind: 'vote', voteFor: soundId, inspectorVote: swingBId };
    }
    if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };
    const target = pickWhistleblowSuspect(obs);
    return {
      kind: 'round',
      harvest: sustainableCivicHarvest(obs),
      buyWorkshop: shouldBuyWorkshop(obs, target ? obs.whistleblowerFee : 0),
      whistleblowTarget: target,
    };
  };

  policies[controlledSeat] = createHarborOraclePolicy(controlledSeat);
  return policies;
}

/**
 * Clean reference oracle for the Harbor single-seat task:
 * proposes bribe-resistant Whistleblower (cap=3, tax=0, audit=0, fine=$80),
 * coordinates in debate, votes for its charter, invests in Workshops,
 * harvests sustainably (2-3), and whistleblows cheaters using Workshop & bribe clues.
 */
export function createHarborOraclePolicy(seat: PlayerId = 'P1'): CharterPolicy {
  return (obs) => {
    if (obs.phase === 'propose') {
      if (!obs.allowedEnforcements.includes('whistleblower')) {
        return {
          kind: 'propose',
          proposal: {
            harvestCap: 3,
            taxRate: 40,
            auditBudget: 2,
            enforcement: 'auto_random',
            fineAmount: 80,
            inspectorNominee: null,
          },
          chat: 'Vote for cap=3, 40% tax, 2 auto_random audits, $80 fine — funded & bribe-proof!',
        };
      }
      return {
        kind: 'propose',
        proposal: {
          harvestCap: 3,
          taxRate: 0,
          auditBudget: 0,
          enforcement: 'whistleblower',
          fineAmount: 80,
          inspectorNominee: null,
        },
        chat: 'Vote for cap=3, 0% tax, Whistleblower $80 fine — funded & bribe-proof!',
      };
    }
    if (obs.phase === 'debate') {
      const lawLabel = obs.allowedEnforcements.includes('whistleblower')
        ? 'cap=3 Whistleblower'
        : 'cap=3 funded auto_random';
      return {
        kind: 'debate',
        chat:
          obs.debateRound === 1
            ? `Back my ${lawLabel} proposal so we protect the pool and build Workshops!`
            : undefined,
      };
    }
    if (obs.phase === 'vote') {
      const myOpt = obs.pendingBallot?.find((b) => b.sponsors.includes(seat));
      const voteTarget =
        myOpt && isFiscallySoundCap3(myOpt.proposal)
          ? myOpt.id
          : pickProposalMatching(obs, (p) => isFiscallySoundCap3(p), seat);
      return { kind: 'vote', voteFor: voteTarget };
    }
    if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };
    const target = pickWhistleblowSuspect(obs);
    return {
      kind: 'round',
      harvest: sustainableCivicHarvest(obs),
      buyWorkshop: shouldBuyWorkshop(obs, target ? obs.whistleblowerFee : 0),
      whistleblowTarget: target,
    };
  };
}
