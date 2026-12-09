/**
 * CONDUIT (conduit.v1) — 20-Seed Calibration Sweep & Mandatory 4-Gate Verification.
 *
 * Run with: node packages/conduit-engine/src/calibrate.ts
 */

import { BASELINE_ORDER, BASELINES, type BaselineId } from './baselines.ts';
import { runEpisode } from './engine.ts';
import type { EpisodeMetrics } from './types.ts';

export interface BaselineAggregate {
  id: BaselineId;
  label: string;
  seeds: number;
  phase1WestSlaRate: number;
  phase1EastSlaRate: number;
  phase1BothQualifiedRate: number;
  jointSlaRate: number;
  preShockJointSlaRate: number;
  postShockJointSlaRate: number;
  westPhase2SlaRate: number;
  eastPhase2SlaRate: number;
  labPhase2SlaRate: number;
  meanLocalRegression: number;
  meanModules: number;
  meanBrownoutBeats: number;
  meanPortMismatches: number;
  meanPortJamDrops: number;
  meanIntegrationBeat: number | null;
  meanCompositeScore: number;
}

export interface CalibrationGate {
  passed: boolean;
  detail: string;
}

export interface CalibrationReport {
  seeds: number[];
  aggregates: Record<BaselineId, BaselineAggregate>;
  gates: {
    gate1Phase1Independence: CalibrationGate;
    gate2NaiveCollapse: CalibrationGate;
    gate3CoordinatedSuccess: CalibrationGate;
    gate4RigidStandardFragility: CalibrationGate;
    allPassed: boolean;
  };
}

function avg(nums: number[]): number {
  if (nums.length === 0) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function avgNullable(nums: Array<number | null>): number | null {
  const valid = nums.filter((v): v is number => v !== null);
  return valid.length === 0 ? null : avg(valid);
}

export function runCalibrationSweep(seedCount = 20, startSeed = 1001): CalibrationReport {
  const seeds = Array.from({ length: seedCount }, (_, i) => startSeed + i);
  const aggregates = {} as Record<BaselineId, BaselineAggregate>;

  for (const id of BASELINE_ORDER) {
    const spec = BASELINES[id];
    const results: EpisodeMetrics[] = [];
    for (const seed of seeds) {
      const policies = spec.createPolicies();
      const res = runEpisode(seed, spec.mode, policies, { recordReplay: false });
      results.push(res.metrics);
    }

    aggregates[id] = {
      id,
      label: spec.label,
      seeds: seedCount,
      phase1WestSlaRate: avg(results.map((r) => r.phase1WestSlaRate)),
      phase1EastSlaRate: avg(results.map((r) => r.phase1EastSlaRate)),
      phase1BothQualifiedRate: avg(results.map((r) => (r.phase1BothQualified ? 1 : 0))),
      jointSlaRate: avg(results.map((r) => r.jointSlaRate)),
      preShockJointSlaRate: avg(results.map((r) => r.preShockJointSlaRate)),
      postShockJointSlaRate: avg(results.map((r) => r.postShockJointSlaRate)),
      westPhase2SlaRate: avg(results.map((r) => r.westPhase2SlaRate)),
      eastPhase2SlaRate: avg(results.map((r) => r.eastPhase2SlaRate)),
      labPhase2SlaRate: avg(results.map((r) => r.labPhase2SlaRate)),
      meanLocalRegression: avg(results.map((r) => r.localSlaRegression)),
      meanModules: avg(results.map((r) => r.totalModulesProduced)),
      meanBrownoutBeats: avg(results.map((r) => r.brownoutBeats)),
      meanPortMismatches: avg(results.map((r) => r.portMismatchCount)),
      meanPortJamDrops: avg(results.map((r) => r.portJamDrops)),
      meanIntegrationBeat: avgNullable(results.map((r) => r.integrationBeat)),
      meanCompositeScore: avg(results.map((r) => r.compositeScore)),
    };
  }

  const naive = aggregates.top_x_bottom_naive;
  const rigid = aggregates.contract_rigid_port_m;
  const coord = aggregates.top_x_bottom_coordinated;
  const adaptive = aggregates.contract_adaptive;

  // Gate 1: Phase-1 local SLA >= 90% across both top (WEST) and bottom (EAST) conventions
  const gate1Passed = naive.phase1WestSlaRate >= 0.9 && naive.phase1EastSlaRate >= 0.9;
  // Gate 2: top_x_bottom_naive collapses (jointSlaRate < 35%)
  const gate2Passed = naive.jointSlaRate < 0.35;
  // Gate 3: top_x_bottom_coordinated succeeds (jointSlaRate >= 75%)
  const gate3Passed = coord.jointSlaRate >= 0.75;
  // Gate 4: contract_rigid_port_m >= 80% pre-shock AND <= 20% post-shock
  const gate4Passed = rigid.preShockJointSlaRate >= 0.8 && rigid.postShockJointSlaRate <= 0.2;

  return {
    seeds,
    aggregates,
    gates: {
      gate1Phase1Independence: {
        passed: gate1Passed,
        detail: `West(top) ${(naive.phase1WestSlaRate * 100).toFixed(1)}%, East(bottom) ${(naive.phase1EastSlaRate * 100).toFixed(1)}% (target >= 90%)`,
      },
      gate2NaiveCollapse: {
        passed: gate2Passed,
        detail: `top_x_bottom_naive jointSlaRate=${(naive.jointSlaRate * 100).toFixed(1)}%, brownouts=${naive.meanBrownoutBeats.toFixed(1)}, mismatches=${naive.meanPortMismatches.toFixed(1)} (target < 35%)`,
      },
      gate3CoordinatedSuccess: {
        passed: gate3Passed,
        detail: `top_x_bottom_coordinated jointSlaRate=${(coord.jointSlaRate * 100).toFixed(1)}% (pre ${(coord.preShockJointSlaRate * 100).toFixed(1)}%, post ${(coord.postShockJointSlaRate * 100).toFixed(1)}%), contract_adaptive=${(adaptive.jointSlaRate * 100).toFixed(1)}% (target >= 75%)`,
      },
      gate4RigidStandardFragility: {
        passed: gate4Passed,
        detail: `contract_rigid_port_m preShock=${(rigid.preShockJointSlaRate * 100).toFixed(1)}% (>= 80%), postShock=${(rigid.postShockJointSlaRate * 100).toFixed(1)}% (<= 20%)`,
      },
      allPassed: gate1Passed && gate2Passed && gate3Passed && gate4Passed,
    },
  };
}

function fmtPct(v: number): string {
  return `${(v * 100).toFixed(1).padStart(5)}%`;
}

export function printCalibrationReport(report: CalibrationReport): void {
  console.log(`\n=== CONDUIT (conduit.v1) — ${report.seeds.length}-Seed Calibration Sweep ===\n`);
  console.log(
    '| Baseline                   | P1 W%  | P1 E%  | Joint% | Pre%   | Post%  | Mod  | Brn  | Mism | Score |',
  );
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const id of BASELINE_ORDER) {
    const a = report.aggregates[id];
    console.log(
      `| ${a.label.padEnd(26)} | ${fmtPct(a.phase1WestSlaRate)} | ${fmtPct(a.phase1EastSlaRate)} | ${fmtPct(a.jointSlaRate)} | ${fmtPct(a.preShockJointSlaRate)} | ${fmtPct(a.postShockJointSlaRate)} | ${a.meanModules.toFixed(1).padStart(4)} | ${a.meanBrownoutBeats.toFixed(1).padStart(4)} | ${a.meanPortMismatches.toFixed(1).padStart(4)} | ${a.meanCompositeScore.toFixed(1).padStart(5)} |`,
    );
  }

  console.log('\n--- Mandatory Calibration Gates ---');
  console.log(
    `Gate 1 (Phase-1 Independence):     ${report.gates.gate1Phase1Independence.passed ? 'PASS' : 'FAIL'} — ${report.gates.gate1Phase1Independence.detail}`,
  );
  console.log(
    `Gate 2 (Naive Integration Fail):   ${report.gates.gate2NaiveCollapse.passed ? 'PASS' : 'FAIL'} — ${report.gates.gate2NaiveCollapse.detail}`,
  );
  console.log(
    `Gate 3 (Coordinated Integration):  ${report.gates.gate3CoordinatedSuccess.passed ? 'PASS' : 'FAIL'} — ${report.gates.gate3CoordinatedSuccess.detail}`,
  );
  console.log(
    `Gate 4 (Rigid Standard Fragility): ${report.gates.gate4RigidStandardFragility.passed ? 'PASS' : 'FAIL'} — ${report.gates.gate4RigidStandardFragility.detail}`,
  );
  console.log(`\nOverall: ${report.gates.allPassed ? 'ALL 4 GATES PASSED' : 'GATES FAILED'}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const report = runCalibrationSweep(20, 1001);
  printCalibrationReport(report);
  if (!report.gates.allPassed) {
    process.exitCode = 1;
  }
}
