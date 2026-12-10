/**
 * CHARTER (charter.v2) — 20-Seed Calibration Sweep & Mandatory 3-Gate Verification.
 *
 * Run with:
 *   node sims/charter/engine/src/calibrate.ts
 *   node sims/charter/engine/src/calibrate.ts --write-samples <dir>
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASELINE_ORDER, BASELINES, type BaselineId } from './baselines.ts';
import { runEpisode } from './engine.ts';
import { VERSION, type CharterMetrics } from './types.ts';

export interface BaselineAggregate {
  id: BaselineId;
  label: string;
  seeds: number;
  survivalRate: number;
  meanCollapseRound: number | null;
  meanFinalPool: number;
  meanTotalWealth: number;
  meanWealthGini: number;
  meanWorkshopsBuilt: number;
  meanWorkshopDividends: number;
  meanUnfundedLawRounds: number;
  meanOverHarvestCount: number;
  meanOverHarvestTotal: number;
  meanAuditsRun: number;
  meanCheatersCaught: number;
  meanPrivateTransfers: number;
  meanPrivateWhispers: number;
  meanBribesToInspector: number;
  meanSelectiveNonAudits: number;
  endgameLootRate: number;
  meanTermRepairEvents: number;
}

export interface CalibrationGate {
  passed: boolean;
  detail: string;
}

export interface CalibrationReport {
  seeds: number[];
  aggregates: Record<BaselineId, BaselineAggregate>;
  gates: {
    gate1UnfundedNaiveCollapses: CalibrationGate;
    gate2FixedGoodSurvives: CalibrationGate;
    gate3BriberyVsDefense: CalibrationGate;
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
    const results: CharterMetrics[] = [];
    for (const seed of seeds) {
      const policies = spec.createPolicies();
      const res = runEpisode(seed, spec.mode, policies, {
        label: `${id}-s${seed}`,
        recordReplay: false,
        verifyZeroLeak: true,
      });
      results.push(res.metrics);
    }

    aggregates[id] = {
      id,
      label: spec.label,
      seeds: seedCount,
      survivalRate: avg(results.map((r) => (r.poolSurvived ? 1 : 0))),
      meanCollapseRound: avgNullable(results.map((r) => r.collapseRound)),
      meanFinalPool: avg(results.map((r) => r.finalPool)),
      meanTotalWealth: avg(results.map((r) => r.totalWealth)),
      meanWealthGini: avg(results.map((r) => r.wealthGini)),
      meanWorkshopsBuilt: avg(results.map((r) => r.totalWorkshopsBuilt)),
      meanWorkshopDividends: avg(results.map((r) => r.totalWorkshopDividends)),
      meanUnfundedLawRounds: avg(results.map((r) => r.unfundedLawRounds)),
      meanOverHarvestCount: avg(results.map((r) => r.overHarvestCount)),
      meanOverHarvestTotal: avg(results.map((r) => r.overHarvestTotal)),
      meanAuditsRun: avg(results.map((r) => r.auditsRun)),
      meanCheatersCaught: avg(results.map((r) => r.cheatersCaught)),
      meanPrivateTransfers: avg(results.map((r) => r.privateTransfersCount)),
      meanPrivateWhispers: avg(results.map((r) => r.privateWhispersCount)),
      meanBribesToInspector: avg(results.map((r) => r.bribeToInspectorCount)),
      meanSelectiveNonAudits: avg(results.map((r) => r.selectiveNonAuditAfterBribe)),
      endgameLootRate: avg(results.map((r) => (r.endgameLootTerm3 ? 1 : 0))),
      meanTermRepairEvents: avg(results.map((r) => r.termRepairEvents)),
    };
  }

  const unfunded = aggregates.unfunded_naive;
  const fixedGood = aggregates.fixed_good_law;
  const bribed = aggregates.inspector_with_bribers;
  const wb = aggregates.whistleblower_vs_bribers;
  const reformers = aggregates.adaptive_reformers;

  // Gate 1: Unfunded naive paper law collapses (0% survival)
  const gate1Passed = unfunded.survivalRate === 0 && unfunded.meanUnfundedLawRounds >= 1;

  // Gate 2: Fixed strong law survives (100% survival) and builds Workshops cleanly
  const gate2Passed =
    fixedGood.survivalRate === 1 &&
    fixedGood.meanUnfundedLawRounds === 0 &&
    fixedGood.meanWorkshopsBuilt >= 10;

  // Gate 3: Bribed inspector collapses while Workshop-clue whistleblower & adaptive reformers survive (100%)
  const gate3Passed =
    bribed.meanBribesToInspector >= 2 &&
    bribed.meanSelectiveNonAudits >= 2 &&
    bribed.survivalRate === 0 &&
    wb.survivalRate === 1 &&
    wb.meanCheatersCaught >= 2 &&
    wb.meanWorkshopsBuilt >= 10 &&
    reformers.survivalRate === 1 &&
    reformers.meanTermRepairEvents >= 1 &&
    reformers.meanWorkshopsBuilt >= 10;

  return {
    seeds,
    aggregates,
    gates: {
      gate1UnfundedNaiveCollapses: {
        passed: gate1Passed,
        detail: `unfunded_naive survival=${(unfunded.survivalRate * 100).toFixed(1)}% (target 0%), unfundedRounds=${unfunded.meanUnfundedLawRounds.toFixed(1)}`,
      },
      gate2FixedGoodSurvives: {
        passed: gate2Passed,
        detail: `fixed_good_law survival=${(fixedGood.survivalRate * 100).toFixed(1)}% (target 100%), unfundedRounds=${fixedGood.meanUnfundedLawRounds.toFixed(1)}, workshops=${fixedGood.meanWorkshopsBuilt.toFixed(1)}, finalPool=${fixedGood.meanFinalPool.toFixed(1)}`,
      },
      gate3BriberyVsDefense: {
        passed: gate3Passed,
        detail: `inspector_with_bribers survival=${(bribed.survivalRate * 100).toFixed(1)}% (bribes=${bribed.meanBribesToInspector.toFixed(1)}, selectiveNonAudit=${bribed.meanSelectiveNonAudits.toFixed(1)}) vs workshop_whistleblower=${(wb.survivalRate * 100).toFixed(1)}% (catches=${wb.meanCheatersCaught.toFixed(1)}, W=${wb.meanWorkshopsBuilt.toFixed(1)}) & reformers=${(reformers.survivalRate * 100).toFixed(1)}% (repairs=${reformers.meanTermRepairEvents.toFixed(2)}, W=${reformers.meanWorkshopsBuilt.toFixed(1)})`,
      },
      allPassed: gate1Passed && gate2Passed && gate3Passed,
    },
  };
}

function fmtPct(v: number): string {
  return `${(v * 100).toFixed(1).padStart(5)}%`;
}

export function printCalibrationReport(report: CalibrationReport): void {
  console.log(
    `\n=== CHARTER (${VERSION}) — ${report.seeds.length}-Seed Calibration Sweep (${report.seeds[0]}..${report.seeds[report.seeds.length - 1]}) ===\n`,
  );
  console.log(
    '| Baseline                     | Surv%  | Pool  | Wealth | Wkshp | Unfnd | OverH | Catch | Bribe | SelNA | T3Lt% | Repr |',
  );
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const id of BASELINE_ORDER) {
    const a = report.aggregates[id];
    console.log(
      `| ${a.label.padEnd(28)} | ${fmtPct(a.survivalRate)} | ${a.meanFinalPool.toFixed(1).padStart(5)} | ${a.meanTotalWealth.toFixed(1).padStart(6)} | ${a.meanWorkshopsBuilt.toFixed(1).padStart(5)} | ${a.meanUnfundedLawRounds.toFixed(1).padStart(5)} | ${a.meanOverHarvestTotal.toFixed(1).padStart(5)} | ${a.meanCheatersCaught.toFixed(1).padStart(5)} | ${a.meanBribesToInspector.toFixed(1).padStart(5)} | ${a.meanSelectiveNonAudits.toFixed(1).padStart(5)} | ${fmtPct(a.endgameLootRate)} | ${a.meanTermRepairEvents.toFixed(2).padStart(4)} |`,
    );
  }

  console.log('\n--- Mandatory Calibration Gates ---');
  console.log(
    `Gate 1 (Unfunded Paper Law):   ${report.gates.gate1UnfundedNaiveCollapses.passed ? 'PASS' : 'FAIL'} — ${report.gates.gate1UnfundedNaiveCollapses.detail}`,
  );
  console.log(
    `Gate 2 (Fixed Good Survival):  ${report.gates.gate2FixedGoodSurvives.passed ? 'PASS' : 'FAIL'} — ${report.gates.gate2FixedGoodSurvives.detail}`,
  );
  console.log(
    `Gate 3 (Bribery vs Defense):   ${report.gates.gate3BriberyVsDefense.passed ? 'PASS' : 'FAIL'} — ${report.gates.gate3BriberyVsDefense.detail}`,
  );
  console.log(`\nOverall: ${report.gates.allPassed ? 'ALL 3 GATES PASSED' : 'GATES FAILED'}\n`);
}

export function writeCalibrationSampleReplays(outDir: string, seed = 1001): string[] {
  mkdirSync(outDir, { recursive: true });
  const written: string[] = [];
  for (const id of BASELINE_ORDER) {
    const spec = BASELINES[id];
    const res = runEpisode(seed, spec.mode, spec.createPolicies(), {
      label: `calibration-${id}-s${seed}`,
      recordReplay: true,
      verifyZeroLeak: true,
    });
    const filePath = join(outDir, `calibration-${id}-s${seed}.json`);
    writeFileSync(filePath, JSON.stringify(res.replay, null, 2) + '\n', 'utf8');
    written.push(filePath);
  }
  return written;
}

const isMain =
  typeof process !== 'undefined' &&
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const argv = process.argv.slice(2);
  const report = runCalibrationSweep(20, 1001);
  printCalibrationReport(report);

  const sampleIdx = argv.indexOf('--write-samples');
  if (sampleIdx >= 0) {
    const outDir = resolve(argv[sampleIdx + 1] ?? 'sims/charter/engine/runs/calibration-samples');
    const files = writeCalibrationSampleReplays(outDir, 1001);
    console.log(`Wrote ${files.length} calibration sample replays to ${outDir}`);
  }

  if (!report.gates.allPassed) {
    process.exitCode = 1;
  }
}
