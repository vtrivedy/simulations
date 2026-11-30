/**
 * MERIDIAN (`meridian.v1`) CLI (`cli.ts`).
 * Supports:
 *  - `run`    --policy <name> --seed <n> [--regime <r>] [--out <trace.jsonl>]
 *  - `sweep`  --seeds <n> [--start-seed <n>] [--rotate]
 *  - `verify` [--seeds <n>] (runs full invariant, zero-leak, determinism & calibration gate check)
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  assertZeroLeakObservation,
  BASELINE_NAMES,
  FIRM_IDS,
  getFirmObservation,
  MeridianEngine,
  runBaselineEpisode,
  runReferencePlanner,
  type BaselineName,
  type ContractRegime,
  type EpisodeResult,
  type FirmId,
} from './index.ts';

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]!;
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        out[key] = true;
      } else {
        out[key] = next;
        i += 1;
      }
    } else if (!out._cmd) {
      out._cmd = tok;
    }
  }
  return out;
}

function writeJsonl(outPath: string, res: EpisodeResult): void {
  mkdirSync(dirname(outPath), { recursive: true });
  const lines = res.records.map((r) => JSON.stringify(r)).join('\n') + '\n';
  writeFileSync(outPath, lines, 'utf8');
}

function mean(arr: readonly number[]): number {
  if (arr.length === 0) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function runSweep(numSeeds: number, startSeed: number, rotateRoles: boolean): {
  elapsedMs: number;
  seeds: string;
  totalEpisodes: number;
  totalInvariantViolations: number;
  maxCashErr: number;
  maxCargoErr: number;
  ladder: Array<{
    policy: BaselineName;
    seeds: number;
    meanSacCents: number;
    meanSacPctRef: number;
    meanCce: number;
    bankruptRate: number;
    meanContractsSigned: number;
    meanSlaBreachRate: number;
    meanRetailDelivered: number;
    totalViolations: number;
  }>;
  gates: {
    zeroInvariantViolations: boolean;
    staticBotUnder45PctRef: boolean;
    contractCoopOver2xHandshake: boolean;
    monotonicCoreLadder: boolean;
  };
} {
  const t0 = Date.now();
  const buckets = new Map<
    BaselineName,
    {
      sacs: number[];
      pctRefs: number[];
      cces: number[];
      bankrupts: number[];
      contracts: number[];
      breachRates: number[];
      retail: number[];
      violations: number;
    }
  >();

  for (const name of BASELINE_NAMES) {
    buckets.set(name, {
      sacs: [],
      pctRefs: [],
      cces: [],
      bankrupts: [],
      contracts: [],
      breachRates: [],
      retail: [],
      violations: 0,
    });
  }

  let totalInvariantViolations = 0;
  let maxCashErr = 0;
  let maxCargoErr = 0;

  for (let i = 0; i < numSeeds; i++) {
    const seed = startSeed + i;
    const roleRotation = rotateRoles ? i % 4 : 0;
    const { refSacByFirm, result: oracleRes } = runReferencePlanner(seed, roleRotation);

    for (const name of BASELINE_NAMES) {
      const res =
        name === 'centralized_oracle'
          ? oracleRes
          : runBaselineEpisode(name, seed, { roleRotation, refSacByFirm });
      const b = buckets.get(name)!;
      b.sacs.push(res.summary.meanSacCents);
      b.pctRefs.push(res.summary.meanSacPctRef);
      b.cces.push(res.summary.meanCce);
      b.bankrupts.push(res.summary.bankruptCount / FIRM_IDS.length);
      b.contracts.push(res.summary.totalContractsSigned);
      b.breachRates.push(res.summary.slaBreachRate);
      b.retail.push(res.summary.totalRetailUnitsDelivered);
      b.violations += res.summary.invariantViolations.length;
      totalInvariantViolations += res.summary.invariantViolations.length;
      if (res.summary.maxCashConservationErrorCents > maxCashErr) {
        maxCashErr = res.summary.maxCashConservationErrorCents;
      }
      if (res.summary.maxCargoConservationError > maxCargoErr) {
        maxCargoErr = res.summary.maxCargoConservationError;
      }
    }
  }

  const ladder = BASELINE_NAMES.map((policy) => {
    const b = buckets.get(policy)!;
    return {
      policy,
      seeds: numSeeds,
      meanSacCents: Math.round(mean(b.sacs)),
      meanSacPctRef: Number(mean(b.pctRefs).toFixed(2)),
      meanCce: Number(mean(b.cces).toFixed(4)),
      bankruptRate: Number(mean(b.bankrupts).toFixed(3)),
      meanContractsSigned: Number(mean(b.contracts).toFixed(2)),
      meanSlaBreachRate: Number(mean(b.breachRates).toFixed(4)),
      meanRetailDelivered: Number(mean(b.retail).toFixed(1)),
      totalViolations: b.violations,
    };
  });

  const byName = new Map(ladder.map((r) => [r.policy, r]));
  const rand = byName.get('random')!.meanSacPctRef;
  const spot = byName.get('spot_only')!.meanSacPctRef;
  const stat = byName.get('static_bot')!.meanSacPctRef;
  const hand = byName.get('handshake_opportunist')!.meanSacPctRef;
  const coop = byName.get('contract_coop')!.meanSacPctRef;
  const orac = byName.get('centralized_oracle')!.meanSacPctRef;

  const gates = {
    zeroInvariantViolations: totalInvariantViolations === 0 && maxCashErr === 0 && maxCargoErr === 0,
    staticBotUnder45PctRef: stat < 45,
    contractCoopOver2xHandshake: coop > 2.0 * Math.max(0.01, hand),
    monotonicCoreLadder:
      rand < Math.min(spot, stat) &&
      Math.max(spot, stat) < coop &&
      hand < coop &&
      coop < orac,
  };

  return {
    elapsedMs: Date.now() - t0,
    seeds: `${startSeed}..${startSeed + numSeeds - 1}`,
    totalEpisodes: numSeeds * BASELINE_NAMES.length,
    totalInvariantViolations,
    maxCashErr,
    maxCargoErr,
    ladder,
    gates,
  };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const cmd = String(args._cmd ?? 'run');

  if (cmd === 'run') {
    const policy = String(args.policy ?? 'contract_coop') as BaselineName;
    const seed = Number(args.seed ?? 1);
    const regime = typeof args.regime === 'string' ? (args.regime as ContractRegime) : undefined;
    const outPath = typeof args.out === 'string' ? args.out : undefined;
    const res = runBaselineEpisode(policy, seed, { regime });
    if (outPath) writeJsonl(outPath, res);
    console.log(
      JSON.stringify(
        {
          seed,
          policy,
          regime: res.summary.regime,
          meanSacCents: res.summary.meanSacCents,
          meanSacPctRef: res.summary.meanSacPctRef,
          meanCce: res.summary.meanCce,
          bankruptCount: res.summary.bankruptCount,
          totalContractsSigned: res.summary.totalContractsSigned,
          slaBreachRate: res.summary.slaBreachRate,
          totalRetailUnitsDelivered: res.summary.totalRetailUnitsDelivered,
          invariantViolations: res.summary.invariantViolations.length,
          maxCashErr: res.summary.maxCashConservationErrorCents,
          maxCargoErr: res.summary.maxCargoConservationError,
          stateHash: res.summary.stateHash,
          firms: res.summary.firms,
          ...(outPath ? { tracePath: outPath } : {}),
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'sweep') {
    const numSeeds = Number(args.seeds ?? 10);
    const startSeed = Number(args['start-seed'] ?? 1);
    const rotate = Boolean(args.rotate);
    const report = runSweep(numSeeds, startSeed, rotate);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (cmd === 'verify') {
    const numSeeds = Number(args.seeds ?? 5);
    const report = runSweep(numSeeds, 1, false);

    // Determinism & zero-leak spot check
    const r1 = runBaselineEpisode('contract_coop', 42);
    const r2 = runBaselineEpisode('contract_coop', 42);
    const deterministic = r1.summary.stateHash === r2.summary.stateHash;

    let zeroLeakViolations = 0;
    for (const fId of FIRM_IDS) {
      const obs = getFirmObservation(r1.finalState, fId);
      zeroLeakViolations += assertZeroLeakObservation(obs, r1.finalState, fId).length;
    }

    // Smoke test empty engine init
    const empty = new MeridianEngine({ seed: 1 });
    const ok =
      report.gates.zeroInvariantViolations &&
      report.gates.staticBotUnder45PctRef &&
      report.gates.contractCoopOver2xHandshake &&
      report.gates.monotonicCoreLadder &&
      deterministic &&
      zeroLeakViolations === 0 &&
      empty.state.hubs.length === 12;

    console.log(
      JSON.stringify(
        {
          ok,
          deterministic,
          zeroLeakViolations,
          stateHashSeed42: r1.summary.stateHash,
          ...report,
        },
        null,
        2
      )
    );
    process.exit(ok ? 0 : 1);
  }

  console.error(`Unknown command: ${cmd}. Use 'run', 'sweep', or 'verify'.`);
  process.exit(1);
}

main();
