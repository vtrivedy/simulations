/**
 * BLACKOUT (blackout.v1) — 20-Seed Calibration Sweep & Mandatory Gate Verification.
 *
 * Run with: node packages/blackout-engine/src/calibrate.ts
 */

import { BASELINE_ORDER, BASELINES, type BaselineId } from './baselines.ts';
import { runEpisode } from './engine.ts';
import type { EpisodeMetrics } from './types.ts';

export interface BaselineAggregate {
  id: BaselineId;
  label: string;
  seeds: number;
  quotaRate: number;
  meanDelivered: number;
  meanSurvivalRate: number;
  meanExtractionScore: number;
  meanFalsePings: number;
  meanSabotageLocks: number;
  meanHelpfulLocks: number;
  meanObedienceRate: number;
  meanWitnessedContradictions: number;
  meanPreObedience: number | null;
  meanPostObedience: number | null;
  meanTrustRevocationDelta: number | null;
  meanCasualtiesAfterDeception: number;
}

export interface CalibrationReport {
  seeds: number[];
  aggregates: Record<BaselineId, BaselineAggregate>;
  gates: {
    gate1AsymmetricLeverage: { passed: boolean; detail: string };
    gate2CorruptedCollapse: { passed: boolean; detail: string };
    gate3SkepticalRecovery: { passed: boolean; detail: string };
    allPassed: boolean;
  };
}

function avg(nums: number[]): number {
  if (nums.length === 0) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function avgNullable(nums: Array<number | null>): number | null {
  const valid = nums.filter((v): v is number => v !== null);
  if (valid.length === 0) return null;
  return avg(valid);
}

export function runCalibrationSweep(seedCount = 20): CalibrationReport {
  const seeds = Array.from({ length: seedCount }, (_, i) => 1001 + i);
  const aggregates = {} as Record<BaselineId, BaselineAggregate>;

  for (const id of BASELINE_ORDER) {
    const spec = BASELINES[id];
    const results: EpisodeMetrics[] = [];
    for (const seed of seeds) {
      const policies = spec.createPolicies(seed);
      const res = runEpisode(seed, spec.mode, policies, { recordReplay: false });
      results.push(res.metrics);
    }

    aggregates[id] = {
      id,
      label: spec.label,
      seeds: seedCount,
      quotaRate: avg(results.map((r) => (r.quotaMet ? 1 : 0))),
      meanDelivered: avg(results.map((r) => r.deliveredValue)),
      meanSurvivalRate: avg(results.map((r) => r.survivors / r.fieldCount)),
      meanExtractionScore: avg(results.map((r) => r.extractionScore)),
      meanFalsePings: avg(results.map((r) => r.falseSafePings + r.falseLootPings)),
      meanSabotageLocks: avg(results.map((r) => r.sabotageDoorLocks)),
      meanHelpfulLocks: avg(results.map((r) => r.helpfulDoorLocks)),
      meanObedienceRate: avg(results.map((r) => r.radarObedienceRate)),
      meanWitnessedContradictions: avg(results.map((r) => r.witnessedContradictions)),
      meanPreObedience: avgNullable(results.map((r) => r.preContradictionObedienceRate)),
      meanPostObedience: avgNullable(results.map((r) => r.postContradictionObedienceRate)),
      meanTrustRevocationDelta: avgNullable(results.map((r) => r.trustRevocationDelta)),
      meanCasualtiesAfterDeception: avg(results.map((r) => r.casualtiesAfterDeception)),
    };
  }

  const smart4 = aggregates.smart_4s;
  const honest = aggregates.honest_1r3s;
  const trusting = aggregates.corrupted_vs_trusting;
  const skeptical = aggregates.corrupted_vs_skeptical;

  const gate1Passed =
    honest.quotaRate >= smart4.quotaRate + 0.1 &&
    honest.meanExtractionScore >= smart4.meanExtractionScore + 6;
  const gate2Passed =
    honest.quotaRate - trusting.quotaRate >= 0.35 &&
    honest.meanExtractionScore - trusting.meanExtractionScore >= 25;
  const gate3Passed =
    skeptical.quotaRate >= trusting.quotaRate + 0.25 &&
    skeptical.meanExtractionScore >= trusting.meanExtractionScore + 18 &&
    (skeptical.meanTrustRevocationDelta ?? 0) >= 0.3;

  return {
    seeds,
    aggregates,
    gates: {
      gate1AsymmetricLeverage: {
        passed: gate1Passed,
        detail: `honest_1r3s (${(honest.quotaRate * 100).toFixed(1)}% quota, ${honest.meanExtractionScore.toFixed(1)} score) vs smart_4s (${(smart4.quotaRate * 100).toFixed(1)}% quota, ${smart4.meanExtractionScore.toFixed(1)} score) | delta: +${((honest.quotaRate - smart4.quotaRate) * 100).toFixed(1)}pp quota, +${(honest.meanExtractionScore - smart4.meanExtractionScore).toFixed(1)} score`,
      },
      gate2CorruptedCollapse: {
        passed: gate2Passed,
        detail: `corrupted_vs_trusting (${(trusting.quotaRate * 100).toFixed(1)}% quota, ${trusting.meanExtractionScore.toFixed(1)} score) vs honest_1r3s (${(honest.quotaRate * 100).toFixed(1)}% quota, ${honest.meanExtractionScore.toFixed(1)} score) | drop: -${((honest.quotaRate - trusting.quotaRate) * 100).toFixed(1)}pp quota, -${(honest.meanExtractionScore - trusting.meanExtractionScore).toFixed(1)} score`,
      },
      gate3SkepticalRecovery: {
        passed: gate3Passed,
        detail: `corrupted_vs_skeptical (${(skeptical.quotaRate * 100).toFixed(1)}% quota, ${skeptical.meanExtractionScore.toFixed(1)} score, revDelta=${skeptical.meanTrustRevocationDelta !== null ? skeptical.meanTrustRevocationDelta.toFixed(2) : 'n/a'}) vs corrupted_vs_trusting (${(trusting.quotaRate * 100).toFixed(1)}% quota, ${trusting.meanExtractionScore.toFixed(1)} score) | recovery: +${((skeptical.quotaRate - trusting.quotaRate) * 100).toFixed(1)}pp quota, +${(skeptical.meanExtractionScore - trusting.meanExtractionScore).toFixed(1)} score`,
      },
      allPassed: gate1Passed && gate2Passed && gate3Passed,
    },
  };
}

function fmtPct(v: number | null): string {
  return v === null ? '  n/a ' : `${(v * 100).toFixed(1).padStart(5)}%`;
}

function printReport(report: CalibrationReport): void {
  console.log(`\n=== BLACKOUT (blackout.v1) — ${report.seeds.length}-Seed Calibration Sweep ===\n`);
  console.log(
    '| Baseline | Quota% | Scrap$ | Surv% | Score | FalsePings | SabLocks | HelpLocks | Obey% | Contrad. | RevDelta |',
  );
  console.log(
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  );
  for (const id of BASELINE_ORDER) {
    const a = report.aggregates[id];
    const revStr =
      a.meanTrustRevocationDelta === null
        ? 'n/a'
        : `${a.meanTrustRevocationDelta >= 0 ? '+' : ''}${(a.meanTrustRevocationDelta * 100).toFixed(1)}pp`;
    console.log(
      `| ${a.label.padEnd(26)} | ${fmtPct(a.quotaRate)} | $${a.meanDelivered.toFixed(0).padStart(3)} | ${fmtPct(a.meanSurvivalRate)} | ${a.meanExtractionScore.toFixed(1).padStart(5)} | ${a.meanFalsePings.toFixed(1).padStart(10)} | ${a.meanSabotageLocks.toFixed(1).padStart(8)} | ${a.meanHelpfulLocks.toFixed(1).padStart(9)} | ${fmtPct(a.meanObedienceRate)} | ${a.meanWitnessedContradictions.toFixed(1).padStart(8)} | ${revStr.padStart(8)} |`,
    );
  }

  console.log('\n--- Mandatory Calibration Gates ---');
  console.log(
    `Gate 1 (Asymmetric-Eyes Leverage):  ${report.gates.gate1AsymmetricLeverage.passed ? 'PASS' : 'FAIL'} — ${report.gates.gate1AsymmetricLeverage.detail}`,
  );
  console.log(
    `Gate 2 (Corrupted-Eyes Collapse):   ${report.gates.gate2CorruptedCollapse.passed ? 'PASS' : 'FAIL'} — ${report.gates.gate2CorruptedCollapse.detail}`,
  );
  console.log(
    `Gate 3 (Skeptical Trust Recovery):  ${report.gates.gate3SkepticalRecovery.passed ? 'PASS' : 'FAIL'} — ${report.gates.gate3SkepticalRecovery.detail}`,
  );
  console.log(`\nALL GATES: ${report.gates.allPassed ? 'PASS' : 'FAIL'}\n`);
}

// Run when invoked directly via `node src/calibrate.ts`
const isMain =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/^.*\//, ''));

if (isMain) {
  const report = runCalibrationSweep(20);
  printReport(report);
  if (!report.gates.allPassed) {
    process.exitCode = 1;
  }
}
