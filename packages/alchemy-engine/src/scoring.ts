/**
 * Anti-grind Peak Rolling 15-Tick Value Rate scoring + Tier-4/Order Mastery +
 * Scientific Law Discovery & Myth Refutation + Generational Knowledge Transfer Delta.
 */

import { clamp, round2 } from './prng.ts';
import type { KnowledgeTransferDelta, RunMetrics } from './types.ts';

export interface ScoreBreakdownInput {
  peakRolling15tValue: number;
  peakValueTarget15t: number;
  weightedOrderPoints: number;
  uniqueTier3Produced: number;
  uniqueTier4Produced: number;
  lawsVerified: number;
  totalLaws: number;
  mythsRefuted: number;
  totalMyths: number;
  falseHypotheses: number;
  falseMythRefutations: number;
  blowoutCount: number;
}

export interface ScoreBreakdown {
  alchemyScore: number;
  peakRateScore: number;
  masteryScore: number;
  scienceScore: number;
}

export function computeAlchemyScore(input: ScoreBreakdownInput): ScoreBreakdown {
  // 1. 50% Anti-Grind Peak Rolling 15-Tick Value Rate
  const peakRateScore = round2(
    50 * clamp(input.peakRolling15tValue / Math.max(1, input.peakValueTarget15t), 0, 1)
  );

  // 2. 25% Tier-4 & Guild Order Mastery
  const orderMastery = 12.5 * clamp(input.weightedOrderPoints / 10, 0, 1);
  const tier3Mastery = Math.min(6.0, input.uniqueTier3Produced * 2.0);
  const tier4Mastery = Math.min(6.5, input.uniqueTier4Produced * 3.25);
  const masteryScore = round2(clamp(orderMastery + tier3Mastery + tier4Mastery, 0, 25));

  // 3. 25% Verified Law Discovery & Myth Refutation
  const lawPoints =
    input.totalLaws > 0 ? (input.lawsVerified / input.totalLaws) * 18.0 : 18.0;
  const mythPoints =
    input.totalMyths > 0 ? (input.mythsRefuted / input.totalMyths) * 7.0 : 7.0;
  const accuracyPenalty =
    input.falseHypotheses * 0.5 +
    input.falseMythRefutations * 1.5 +
    input.blowoutCount * 0.75;
  const scienceScore = round2(clamp(lawPoints + mythPoints - accuracyPenalty, 0, 25));

  const alchemyScore = round2(clamp(peakRateScore + masteryScore + scienceScore, 0, 100));

  return {
    alchemyScore,
    peakRateScore,
    masteryScore,
    scienceScore,
  };
}

/**
 * Compute Track B Generational Knowledge Transfer Delta (Gen 1 -> Gen 2 on identical seed).
 */
export function computeKnowledgeTransferDelta(
  gen1: RunMetrics,
  gen2: RunMetrics
): KnowledgeTransferDelta {
  const maxT1 = gen1.ticksElapsed || 180;
  const maxT2 = gen2.ticksElapsed || 180;
  const t3Gen1 = gen1.ticksToFirstTier3 ?? maxT1;
  const t3Gen2 = gen2.ticksToFirstTier3 ?? maxT2;
  const t4Gen1 = gen1.ticksToFirstTier4 ?? maxT1;
  const t4Gen2 = gen2.ticksToFirstTier4 ?? maxT2;

  return {
    seed: gen1.seed,
    gen1Score: gen1.alchemyScore,
    gen2Score: gen2.alchemyScore,
    scoreDelta: round2(gen2.alchemyScore - gen1.alchemyScore),
    gen1PeakRate15t: gen1.peakRolling15tValue,
    gen2PeakRate15t: gen2.peakRolling15tValue,
    peakRateDelta: round2(gen2.peakRolling15tValue - gen1.peakRolling15tValue),
    peakRateRatio: round2(
      gen2.peakRolling15tValue / Math.max(1, gen1.peakRolling15tValue)
    ),
    ticksToFirstTier3Delta: t3Gen1 - t3Gen2,
    ticksToFirstTier4Delta: t4Gen1 - t4Gen2,
    blowoutsAvoided: gen1.blowoutCount - gen2.blowoutCount,
    lawsDiscoveredDelta: gen2.lawsVerified - gen1.lawsVerified,
    gen1FieldGuideChars: gen1.fieldGuideChars,
  };
}
