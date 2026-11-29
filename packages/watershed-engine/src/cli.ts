import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  createBaselinePolicy,
  WatershedEngine,
} from './index.ts';
import type { BaselinePolicyName, EpisodeResult } from './index.ts';

const ALL_BASELINES: readonly BaselinePolicyName[] = [
  'random_5',
  'solo_1',
  'blob_5',
  'basic_coop_5',
  'strong_coord_5',
  'omniscient_ref',
];

function runWithOrs(
  policyName: BaselinePolicyName,
  seed: number,
  opts: { noRadio?: boolean; noDepots?: boolean; staticWorld?: boolean; orsCache?: Map<number, number> },
): EpisodeResult {
  let ors = opts.orsCache?.get(seed);
  if (ors === undefined) {
    const orsEngine = new WatershedEngine({
      seed,
      condition: 'omniscient_ref',
      noRadio: false,
      noDepots: false,
      staticWorld: opts.staticWorld ?? false,
    });
    const orsRes = orsEngine.runEpisode(createBaselinePolicy('omniscient_ref', seed));
    ors = Math.max(1, orsRes.summary.totalScore);
    opts.orsCache?.set(seed, ors);
    if (policyName === 'omniscient_ref' && !opts.noRadio && !opts.noDepots) {
      return orsEngine.finalizeTrace(ors);
    }
  }
  const engine = new WatershedEngine({
    seed,
    label: `WATERSHED ${policyName} (seed ${seed})`,
    condition: policyName,
    noRadio: opts.noRadio ?? false,
    noDepots: opts.noDepots ?? false,
    staticWorld: opts.staticWorld ?? false,
    orsReferenceScore: ors,
  });
  return engine.runEpisode(createBaselinePolicy(policyName, seed));
}

function writeJsonl(outPath: string, res: EpisodeResult): void {
  mkdirSync(dirname(outPath), { recursive: true });
  const lines = res.records.map((r) => JSON.stringify(r)).join('\n') + '\n';
  writeFileSync(outPath, lines, 'utf8');
}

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

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const cmd = String(args._cmd ?? 'run');

  if (cmd === 'run') {
    const policy = String(args.policy ?? 'strong_coord_5') as BaselinePolicyName;
    const seed = Number(args.seed ?? 1);
    const outPath = typeof args.out === 'string' ? args.out : undefined;
    const res = runWithOrs(policy, seed, {
      noRadio: Boolean(args['no-radio']),
      noDepots: Boolean(args['no-depots']),
      staticWorld: Boolean(args['static-world']),
    });
    if (outPath) writeJsonl(outPath, res);
    console.log(
      JSON.stringify(
        {
          seed,
          policy,
          score: res.summary.totalScore,
          orsReferenceScore: res.summary.orsReferenceScore,
          orsPct: res.summary.orsPct,
          onlineBeaconsFinal: res.summary.onlineBeaconsFinal,
          uniqueBeaconsActivated: res.summary.uniqueBeaconsActivated,
          invalidActionCount: res.summary.invalidActionCount,
          maxSupplyConservationError: res.summary.maxSupplyConservationError,
          diagnostics: res.summary.diagnostics,
          ...(outPath ? { tracePath: outPath } : {}),
        },
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === 'sweep') {
    const numSeeds = Number(args.seeds ?? 30);
    const startSeed = Number(args['start-seed'] ?? 1);
    const orsCache = new Map<number, number>();
    const results: Record<string, { scores: number[]; orsPcts: number[]; beacons: number[]; invalid: number; consErr: number }> = {};

    for (const p of ALL_BASELINES) {
      results[p] = { scores: [], orsPcts: [], beacons: [], invalid: 0, consErr: 0 };
    }

    const t0 = Date.now();
    for (let s = startSeed; s < startSeed + numSeeds; s++) {
      // Compute ORS first for seed s
      const orsRes = runWithOrs('omniscient_ref', s, { orsCache });
      results.omniscient_ref!.scores.push(orsRes.summary.totalScore);
      results.omniscient_ref!.orsPcts.push(orsRes.summary.orsPct);
      results.omniscient_ref!.beacons.push(orsRes.summary.uniqueBeaconsActivated);
      results.omniscient_ref!.invalid += orsRes.summary.invalidActionCount;
      results.omniscient_ref!.consErr = Math.max(
        results.omniscient_ref!.consErr,
        orsRes.summary.maxSupplyConservationError,
      );

      for (const p of ALL_BASELINES) {
        if (p === 'omniscient_ref') continue;
        const r = runWithOrs(p, s, { orsCache });
        const bucket = results[p]!;
        bucket.scores.push(r.summary.totalScore);
        bucket.orsPcts.push(r.summary.orsPct);
        bucket.beacons.push(r.summary.uniqueBeaconsActivated);
        bucket.invalid += r.summary.invalidActionCount;
        bucket.consErr = Math.max(bucket.consErr, r.summary.maxSupplyConservationError);
      }
    }

    const mean = (arr: number[]): number => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
    const summaryTable = ALL_BASELINES.map((p) => {
      const b = results[p]!;
      return {
        policy: p,
        seeds: numSeeds,
        meanScore: Number(mean(b.scores).toFixed(1)),
        meanOrsPct: Number(mean(b.orsPcts).toFixed(2)),
        meanBeacons: Number(mean(b.beacons).toFixed(2)),
        totalInvalid: b.invalid,
        maxSupplyErr: b.consErr,
      };
    });

    console.log(
      JSON.stringify(
        {
          elapsedMs: Date.now() - t0,
          seeds: `${startSeed}..${startSeed + numSeeds - 1}`,
          ladder: summaryTable,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.error(`Unknown command: ${cmd}. Use 'run' or 'sweep'.`);
  process.exit(1);
}

main();
