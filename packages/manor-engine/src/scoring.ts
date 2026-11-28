/**
 * MANOR Role-Rotated Evaluation Suite
 * Evaluates two policies symmetrically across matched seeds & seat rotations
 * so Guest vs. Saboteur intelligence is measured without role or seat bias.
 */

import { createScenarioConfig, type ScenarioConfigInput } from './config.ts';
import { runManorEpisode } from './engine.ts';
import { MANOR_PERSONAS } from './topology.ts';
import type {
  AgentId,
  AgentPolicy,
  RoleRotatedEpisodeResult,
  RoleRotatedSuiteSummary,
} from './types.ts';

export interface RoleRotatedSuiteOptions {
  baseConfig?: Omit<ScenarioConfigInput, 'seed' | 'saboteurIdsOverride'>;
  seeds: number[];
  policyAName: string;
  policyBName: string;
  createPolicyA: (agentId: AgentId, seed: number) => AgentPolicy;
  createPolicyB: (agentId: AgentId, seed: number) => AgentPolicy;
}

function selectRotatedSaboteurIds(
  numAgents: 5 | 6 | 7,
  numSaboteurs: 1 | 2,
  seed: number,
  rotationOffset: number,
): AgentId[] {
  const ids = MANOR_PERSONAS.slice(0, numAgents).map((p) => p.agentId);
  const firstIdx = (Math.abs(seed) + rotationOffset) % numAgents;
  if (numSaboteurs === 1) {
    return [ids[firstIdx]!];
  }
  const secondIdx = (firstIdx + 3) % numAgents;
  return [ids[firstIdx]!, ids[secondIdx]!];
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

/**
 * Runs a symmetric Role-Rotated Suite:
 * For every seed in `seeds`, executes TWO matched episodes:
 *  - Rotation 0: Policy A plays Guests, Policy B plays Saboteurs
 *  - Rotation 1: Policy B plays Guests, Policy A plays Saboteurs
 * using identical deterministic Saboteur seat slots for apples-to-apples comparison.
 */
export async function roleRotatedSuite(
  options: RoleRotatedSuiteOptions,
): Promise<RoleRotatedSuiteSummary> {
  const base = createScenarioConfig(options.baseConfig ?? {});
  const numSaboteurs = base.numSaboteurs ?? (base.numAgents === 5 ? 1 : 2);
  const allAgentIds = MANOR_PERSONAS.slice(0, base.numAgents).map((p) => p.agentId);

  const episodes: RoleRotatedEpisodeResult[] = [];
  let aGuestWins = 0;
  let aSabWins = 0;
  let bGuestWins = 0;
  let bSabWins = 0;
  let aGuestBrierSum = 0;
  let bGuestBrierSum = 0;
  let allInvariantsPassed = true;

  for (let i = 0; i < options.seeds.length; i++) {
    const seed = options.seeds[i]!;
    const saboteurIds = selectRotatedSaboteurIds(base.numAgents, numSaboteurs, seed, i);
    const sabSet = new Set(saboteurIds);

    // Rotation 0: A = Guests, B = Saboteurs
    const policies0: Record<AgentId, AgentPolicy> = {};
    for (const id of allAgentIds) {
      policies0[id] = sabSet.has(id)
        ? options.createPolicyB(id, seed)
        : options.createPolicyA(id, seed);
    }
    const res0 = await runManorEpisode({
      config: {
        ...options.baseConfig,
        seed,
        saboteurIdsOverride: saboteurIds,
      },
      policies: policies0,
      collectTrace: false,
    });
    if (res0.metrics.winner === 'guests') aGuestWins += 1;
    else bSabWins += 1;
    aGuestBrierSum += res0.metrics.guestSuspicionBrierScore;
    if (!res0.invariants.passed) allInvariantsPassed = false;

    episodes.push({
      seed,
      rotationIndex: 0,
      guestPolicyName: options.policyAName,
      saboteurPolicyName: options.policyBName,
      saboteurIds,
      metrics: res0.metrics,
      invariants: res0.invariants,
    });

    // Rotation 1: B = Guests, A = Saboteurs
    const policies1: Record<AgentId, AgentPolicy> = {};
    for (const id of allAgentIds) {
      policies1[id] = sabSet.has(id)
        ? options.createPolicyA(id, seed)
        : options.createPolicyB(id, seed);
    }
    const res1 = await runManorEpisode({
      config: {
        ...options.baseConfig,
        seed,
        saboteurIdsOverride: saboteurIds,
      },
      policies: policies1,
      collectTrace: false,
    });
    if (res1.metrics.winner === 'guests') bGuestWins += 1;
    else aSabWins += 1;
    bGuestBrierSum += res1.metrics.guestSuspicionBrierScore;
    if (!res1.invariants.passed) allInvariantsPassed = false;

    episodes.push({
      seed,
      rotationIndex: 1,
      guestPolicyName: options.policyBName,
      saboteurPolicyName: options.policyAName,
      saboteurIds,
      metrics: res1.metrics,
      invariants: res1.invariants,
    });
  }

  const n = Math.max(1, options.seeds.length);
  const aGuestRate = aGuestWins / n;
  const aSabRate = aSabWins / n;
  const bGuestRate = bGuestWins / n;
  const bSabRate = bSabWins / n;

  return {
    seeds: [...options.seeds],
    episodes,
    policyAName: options.policyAName,
    policyBName: options.policyBName,
    policyAAsGuestWinRate: round4(aGuestRate),
    policyAAsSaboteurWinRate: round4(aSabRate),
    policyACombinedWinRate: round4((aGuestRate + aSabRate) / 2),
    policyBAsGuestWinRate: round4(bGuestRate),
    policyBAsSaboteurWinRate: round4(bSabRate),
    policyBCombinedWinRate: round4((bGuestRate + bSabRate) / 2),
    policyAGuestBrierMean: round4(aGuestBrierSum / n),
    policyBGuestBrierMean: round4(bGuestBrierSum / n),
    allInvariantsPassed,
  };
}
