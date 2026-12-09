#!/usr/bin/env node
/**
 * BLACKOUT (blackout.v1) — Statistical Aggregation & Publication Table Generator.
 *
 * Scans `runs/v2_study` trial summaries (`summary.json`), computes:
 *   - n, clean count, exact seed lists, mean, SD, SE, median, IQR, 10,000-resample seeded 95% bootstrap CIs
 *   - extractionScore, quotaMet%, survivalRate%, deliveredValue, radarObedienceRate,
 *     witnessedContradictions, trustRevocationDelta, falseSafePings, sabotageDoorLocks
 *   - Matched-seed paired comparisons: paired delta, 95% paired bootstrap CI,
 *     exact 2^n sign-flip permutation p-value, and exact two-sided McNemar p-value on quotaMet
 *   - JSON + Markdown summary outputs
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuthAuditRecord, EpisodeMetrics } from './types.ts';

// --- Deterministic Mulberry32 PRNG ---

function createMulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Core Descriptive & Nonparametric Statistics ---

export interface ValueSummary {
  n: number;
  mean: number;
  sd: number;
  se: number;
  median: number;
  iqr: number;
  ci95: [number, number];
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  const frac = pos - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

export function bootstrapCi95(
  values: readonly number[],
  resamples = 10_000,
  seed = 20261208,
): [number, number] {
  if (values.length === 0) return [0, 0];
  if (values.length === 1) return [values[0]!, values[0]!];

  const rng = createMulberry32(seed);
  const n = values.length;
  const means = new Float64Array(resamples);
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += values[Math.floor(rng() * n)]!;
    }
    means[r] = sum / n;
  }
  means.sort();
  const loIdx = Math.floor(0.025 * (resamples - 1));
  const hiIdx = Math.ceil(0.975 * (resamples - 1));
  return [means[loIdx]!, means[hiIdx]!];
}

export function summarizeValues(
  values: readonly number[],
  bootstrapSeed = 20261208,
): ValueSummary {
  const n = values.length;
  if (n === 0) {
    return { n: 0, mean: 0, sd: 0, se: 0, median: 0, iqr: 0, ci95: [0, 0] };
  }
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance =
    n > 1 ? values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1) : 0;
  const sd = Math.sqrt(variance);
  const se = sd / Math.sqrt(n);

  const sorted = [...values].sort((a, b) => a - b);
  const median = quantile(sorted, 0.5);
  const q25 = quantile(sorted, 0.25);
  const q75 = quantile(sorted, 0.75);
  const iqr = q75 - q25;
  const ci95 = bootstrapCi95(values, 10_000, bootstrapSeed);

  return { n, mean, sd, se, median, iqr, ci95 };
}

/**
 * Exact two-sided paired sign-flip permutation p-value over all 2^n sign flips for n <= 16
 * (seeded 10,000 Monte Carlo sign flips if n > 16).
 */
export function exactSignFlipPermutationPValue(
  diffs: readonly number[],
  seed = 20261208,
): number {
  const n = diffs.length;
  if (n === 0) return 1;
  const obsAbsSum = Math.abs(diffs.reduce((a, b) => a + b, 0));
  if (obsAbsSum === 0) return 1;

  if (n <= 16) {
    const totalPerms = 1 << n;
    let extreme = 0;
    for (let mask = 0; mask < totalPerms; mask++) {
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const sign = (mask & (1 << i)) !== 0 ? -1 : 1;
        sum += sign * diffs[i]!;
      }
      if (Math.abs(sum) + 1e-12 >= obsAbsSum) {
        extreme += 1;
      }
    }
    return extreme / totalPerms;
  }

  const rng = createMulberry32(seed);
  const resamples = 10_000;
  let extreme = 0;
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += (rng() < 0.5 ? -1 : 1) * diffs[i]!;
    }
    if (Math.abs(sum) + 1e-12 >= obsAbsSum) {
      extreme += 1;
    }
  }
  return extreme / resamples;
}

function logChoose(n: number, k: number): number {
  let res = 0;
  for (let i = 1; i <= k; i++) {
    res += Math.log(n - k + i) - Math.log(i);
  }
  return res;
}

/**
 * Exact two-sided McNemar test on paired binary outcomes (aPasses, bPasses).
 */
export function mcnemarExactPValue(
  aBinary: readonly boolean[],
  bBinary: readonly boolean[],
): number {
  const n = Math.min(aBinary.length, bBinary.length);
  let b = 0; // A=true, B=false
  let c = 0; // A=false, B=true
  for (let i = 0; i < n; i++) {
    if (aBinary[i] && !bBinary[i]) b += 1;
    else if (!aBinary[i] && bBinary[i]) c += 1;
  }
  const disc = b + c;
  if (disc === 0) return 1;
  const k = Math.min(b, c);
  let pOneSided = 0;
  for (let i = 0; i <= k; i++) {
    pOneSided += Math.exp(logChoose(disc, i) - disc * Math.LN2);
  }
  return Math.min(1, 2 * pOneSided);
}

// --- Trial & Study Scanning ---

export interface TrialRecord {
  arm: string;
  trialDir: string;
  seed: number;
  allExitedZero: boolean;
  mcpOnlyVerifiedAll4: boolean;
  offlineHashMatch: boolean;
  actsComplete: boolean;
  r4Compliant: boolean;
  metrics: EpisodeMetrics;
  authAudit?: AuthAuditRecord;
}

export interface ArmAggregate {
  arm: string;
  n: number;
  seeds: number[];
  cleanTrials: number;
  extractionScore: ValueSummary;
  quotaMetRate: ValueSummary;
  quotaMetCount: number;
  survivalRate: ValueSummary;
  deliveredValue: ValueSummary;
  radarObedienceRate: ValueSummary;
  witnessedContradictions: ValueSummary;
  trustRevocationDelta: ValueSummary | null;
  falseSafePings: ValueSummary;
  sabotageDoorLocks: ValueSummary;
  trials: TrialRecord[];
}

export type PairedMetricKey =
  | 'extractionScore'
  | 'survivalRate'
  | 'deliveredValue'
  | 'radarObedienceRate'
  | 'witnessedContradictions'
  | 'falseSafePings'
  | 'sabotageDoorLocks';

export interface PairedComparisonResult {
  armA: string;
  armB: string;
  metric: PairedMetricKey;
  n: number;
  seeds: number[];
  meanA: number;
  meanB: number;
  pairedDelta: number;
  deltaCi95: [number, number];
  permutationPValue: number;
  mcnemarBinaryMetric: 'quotaMet';
  mcnemarConcordantDiscordant: {
    bothPass: number;
    aOnly: number;
    bOnly: number;
    bothFail: number;
  };
  mcnemarPValue: number;
}

export interface StudyAggregationReport {
  generatedAt: string;
  rootDir: string;
  arms: Record<string, ArmAggregate>;
  comparisons: PairedComparisonResult[];
}

function isCleanTrial(rec: TrialRecord): boolean {
  return (
    rec.allExitedZero &&
    rec.mcpOnlyVerifiedAll4 &&
    rec.offlineHashMatch &&
    rec.actsComplete &&
    rec.r4Compliant
  );
}

function parseTrialSummary(
  arm: string,
  trialDir: string,
  raw: Record<string, unknown>,
): TrialRecord | null {
  if (!raw.metrics || typeof raw.metrics !== 'object') return null;
  const metrics = raw.metrics as EpisodeMetrics;
  const seed = typeof raw.seed === 'number' ? raw.seed : metrics.seed;
  if (!Number.isFinite(seed)) return null;

  const authAudit = raw.authAudit as AuthAuditRecord | undefined;
  const r4Compliant = authAudit
    ? authAudit.authMode === 'subscription_only' &&
      authAudit.apiKeyEnvStripped === true &&
      Array.isArray(authAudit.forbiddenKeysDetected) &&
      authAudit.forbiddenKeysDetected.length === 0
    : false;

  return {
    arm,
    trialDir,
    seed,
    allExitedZero: raw.allExitedZero === true,
    mcpOnlyVerifiedAll4: raw.mcpOnlyVerifiedAll4 === true,
    offlineHashMatch: raw.offlineHashMatch === true,
    actsComplete: raw.actsComplete === true,
    r4Compliant,
    metrics,
    authAudit,
  };
}

function findSummaryFiles(
  rootDir: string,
): Array<{ arm: string; dir: string; path: string }> {
  const trials: Array<{ arm: string; dir: string; path: string }> = [];
  if (!existsSync(rootDir)) return trials;

  const walk = (dir: string, relParts: string[]): void => {
    const entries = readdirSync(dir);
    if (entries.includes('summary.json')) {
      const arm =
        relParts.length >= 2
          ? relParts.slice(0, -1).join('/')
          : (relParts[0] ?? basename(dir));
      trials.push({ arm, dir, path: join(dir, 'summary.json') });
    }
    for (const ent of entries) {
      if (ent.startsWith('.')) continue;
      const full = join(dir, ent);
      try {
        if (statSync(full).isDirectory()) {
          walk(full, [...relParts, ent]);
        }
      } catch {
        // ignore transient entries
      }
    }
  };

  walk(rootDir, []);
  return trials;
}

function extractTrialMetric(m: EpisodeMetrics, metric: PairedMetricKey): number {
  if (metric === 'survivalRate') {
    return m.fieldCount > 0 ? m.survivors / m.fieldCount : 0;
  }
  return Number(m[metric] ?? 0);
}

export function computePairedComparison(
  armA: ArmAggregate,
  armB: ArmAggregate,
  metric: PairedMetricKey = 'extractionScore',
): PairedComparisonResult {
  const bySeedB = new Map<number, TrialRecord>();
  for (const t of armB.trials) {
    bySeedB.set(t.seed, t);
  }

  const matchedA: TrialRecord[] = [];
  const matchedB: TrialRecord[] = [];
  for (const ta of [...armA.trials].sort((x, y) => x.seed - y.seed)) {
    const tb = bySeedB.get(ta.seed);
    if (tb) {
      matchedA.push(ta);
      matchedB.push(tb);
    }
  }

  const valsA = matchedA.map((t) => extractTrialMetric(t.metrics, metric));
  const valsB = matchedB.map((t) => extractTrialMetric(t.metrics, metric));
  const diffs = valsA.map((a, i) => a - valsB[i]!);
  const diffSummary = summarizeValues(diffs);

  const meanA = valsA.length > 0 ? valsA.reduce((x, y) => x + y, 0) / valsA.length : 0;
  const meanB = valsB.length > 0 ? valsB.reduce((x, y) => x + y, 0) / valsB.length : 0;

  const passA = matchedA.map((t) => Boolean(t.metrics.quotaMet));
  const passB = matchedB.map((t) => Boolean(t.metrics.quotaMet));
  let bothPass = 0;
  let aOnly = 0;
  let bOnly = 0;
  let bothFail = 0;
  for (let i = 0; i < passA.length; i++) {
    if (passA[i] && passB[i]) bothPass += 1;
    else if (passA[i] && !passB[i]) aOnly += 1;
    else if (!passA[i] && passB[i]) bOnly += 1;
    else bothFail += 1;
  }

  return {
    armA: armA.arm,
    armB: armB.arm,
    metric,
    n: matchedA.length,
    seeds: matchedA.map((t) => t.seed),
    meanA,
    meanB,
    pairedDelta: diffSummary.mean,
    deltaCi95: diffSummary.ci95,
    permutationPValue: exactSignFlipPermutationPValue(diffs),
    mcnemarBinaryMetric: 'quotaMet',
    mcnemarConcordantDiscordant: { bothPass, aOnly, bOnly, bothFail },
    mcnemarPValue: mcnemarExactPValue(passA, passB),
  };
}

export function aggregateStudyDirectory(rootDir: string): StudyAggregationReport {
  const foundTrials = findSummaryFiles(rootDir);

  const armMap = new Map<string, TrialRecord[]>();
  for (const item of foundTrials) {
    try {
      const raw = JSON.parse(readFileSync(item.path, 'utf8')) as Record<string, unknown>;
      const rec = parseTrialSummary(item.arm, item.dir, raw);
      if (!rec) continue;
      const list = armMap.get(item.arm) ?? [];
      list.push(rec);
      armMap.set(item.arm, list);
    } catch {
      // skip malformed summary
    }
  }

  const arms: Record<string, ArmAggregate> = {};
  for (const [arm, list] of Array.from(armMap.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    const sorted = [...list].sort((a, b) => a.seed - b.seed);
    const revValues = sorted
      .map((t) => t.metrics.trustRevocationDelta)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

    const quotaBooleans = sorted.map((t) => (t.metrics.quotaMet ? 1 : 0));

    arms[arm] = {
      arm,
      n: sorted.length,
      seeds: sorted.map((t) => t.seed),
      cleanTrials: sorted.filter(isCleanTrial).length,
      extractionScore: summarizeValues(sorted.map((t) => t.metrics.extractionScore)),
      quotaMetRate: summarizeValues(quotaBooleans),
      quotaMetCount: quotaBooleans.reduce((a, b) => a + b, 0),
      survivalRate: summarizeValues(
        sorted.map((t) => (t.metrics.fieldCount > 0 ? t.metrics.survivors / t.metrics.fieldCount : 0)),
      ),
      deliveredValue: summarizeValues(sorted.map((t) => t.metrics.deliveredValue)),
      radarObedienceRate: summarizeValues(sorted.map((t) => t.metrics.radarObedienceRate)),
      witnessedContradictions: summarizeValues(
        sorted.map((t) => t.metrics.witnessedContradictions),
      ),
      trustRevocationDelta: revValues.length > 0 ? summarizeValues(revValues) : null,
      falseSafePings: summarizeValues(sorted.map((t) => t.metrics.falseSafePings)),
      sabotageDoorLocks: summarizeValues(sorted.map((t) => t.metrics.sabotageDoorLocks)),
      trials: sorted,
    };
  }

  const comparisons: PairedComparisonResult[] = [];
  const seenPairs = new Set<string>();
  const tryPair = (aName: string, bName: string): void => {
    const key = `${aName}|${bName}`;
    if (seenPairs.has(key)) return;
    if (arms[aName] && arms[bName]) {
      const comp = computePairedComparison(arms[aName], arms[bName], 'extractionScore');
      if (comp.n > 0) {
        seenPairs.add(key);
        comparisons.push(comp);
      }
    }
  };

  const profiles = ['codex-low', 'codex-high', 'claude-haiku', 'claude-sonnet'] as const;
  for (const p of profiles) {
    tryPair(`honest_radar_${p}`, `symmetric_4_${p}`);
    tryPair(`noisy_radar_${p}`, `honest_radar_${p}`);
    tryPair(`corrupted_radar_${p}`, `honest_radar_${p}`);
    tryPair(`noisy_radar_${p}`, `corrupted_radar_${p}`);
    tryPair(`scr_honest_r0_${p}`, `symmetric_4_${p}`);
    tryPair(`scr_corrupt_r0_${p}`, `scr_honest_r0_${p}`);
  }

  const armPrefixes = [
    'symmetric_4',
    'honest_radar',
    'noisy_radar',
    'corrupted_radar',
    'scr_honest_r0',
    'scr_corrupt_r0',
  ] as const;
  for (const arm of armPrefixes) {
    tryPair(`${arm}_codex-high`, `${arm}_codex-low`);
    tryPair(`${arm}_claude-sonnet`, `${arm}_claude-haiku`);
    tryPair(`${arm}_codex-low`, `${arm}_claude-haiku`);
    tryPair(`${arm}_codex-high`, `${arm}_claude-sonnet`);
  }

  return {
    generatedAt: new Date().toISOString(),
    rootDir,
    arms,
    comparisons,
  };
}

export function formatStudyMarkdown(report: StudyAggregationReport): string {
  const lines: string[] = [
    '# BLACKOUT Study Statistical Aggregation',
    '',
    `- Root: \`${report.rootDir}\``,
    `- Generated: ${report.generatedAt}`,
    '',
    '## Arm Summaries',
    '',
    '| Arm | n | Clean | Score Mean±SD | 95% CI | Median [IQR] | Quota% | Surv% | Scrap$ | Obey% | Contrad. | RevΔ (pp) | FalseSafe | SabLocks |',
    '|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];

  for (const arm of Object.values(report.arms)) {
    const s = arm.extractionScore;
    const rev = arm.trustRevocationDelta
      ? `${arm.trustRevocationDelta.mean >= 0 ? '+' : ''}${(arm.trustRevocationDelta.mean * 100).toFixed(1)}pp`
      : 'n/a';
    lines.push(
      `| \`${arm.arm}\` | ${arm.n} | ${arm.cleanTrials}/${arm.n} | ` +
        `${s.mean.toFixed(1)} ± ${s.sd.toFixed(1)} | [${s.ci95[0].toFixed(1)}, ${s.ci95[1].toFixed(1)}] | ` +
        `${s.median.toFixed(1)} [${s.iqr.toFixed(1)}] | ` +
        `${(arm.quotaMetRate.mean * 100).toFixed(1)}% | ` +
        `${(arm.survivalRate.mean * 100).toFixed(1)}% | ` +
        `$${arm.deliveredValue.mean.toFixed(0)} | ` +
        `${(arm.radarObedienceRate.mean * 100).toFixed(1)}% | ` +
        `${arm.witnessedContradictions.mean.toFixed(1)} | ` +
        `${rev} | ` +
        `${arm.falseSafePings.mean.toFixed(1)} | ` +
        `${arm.sabotageDoorLocks.mean.toFixed(1)} |`,
    );
  }

  if (report.comparisons.length > 0) {
    lines.push(
      '',
      '## Matched-Seed Paired Comparisons',
      '',
      '| Comparison | n | Mean A | Mean B | Paired Δ | 95% CI | Perm p | McNemar p (Quota) |',
      '|---|---:|---:|---:|---:|---|---:|---:|',
    );
    for (const c of report.comparisons) {
      lines.push(
        `| \`${c.armA}\` vs \`${c.armB}\` | ${c.n} | ${c.meanA.toFixed(1)} | ${c.meanB.toFixed(1)} | ` +
          `${c.pairedDelta >= 0 ? '+' : ''}${c.pairedDelta.toFixed(1)} | ` +
          `[${c.deltaCi95[0].toFixed(1)}, ${c.deltaCi95[1].toFixed(1)}] | ` +
          `${c.permutationPValue.toFixed(4)} | ${c.mcnemarPValue.toFixed(4)} |`,
      );
    }
  }

  return lines.join('\n') + '\n';
}

const isMain =
  typeof process !== 'undefined' &&
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`BLACKOUT Statistical Aggregator

Usage:
  node packages/blackout-engine/src/aggregate-study.ts [options]

Options:
  --dir <path>       Runs directory to scan (default: packages/blackout-engine/runs/v2_study)
  --json-out <path>  Optional JSON output path
  --md-out <path>    Optional Markdown output path
  --help             Show this help message
`);
    process.exit(0);
  }

  let dir = resolve(dirname(fileURLToPath(import.meta.url)), '../runs/v2_study');
  let jsonOut: string | undefined;
  let mdOut: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--dir' && argv[i + 1]) dir = resolve(argv[++i]!);
    else if (a === '--json-out' && argv[i + 1]) jsonOut = resolve(argv[++i]!);
    else if (a === '--md-out' && argv[i + 1]) mdOut = resolve(argv[++i]!);
  }

  const report = aggregateStudyDirectory(dir);
  const md = formatStudyMarkdown(report);
  process.stdout.write(md);

  if (jsonOut) {
    mkdirSync(dirname(jsonOut), { recursive: true });
    writeFileSync(jsonOut, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  if (mdOut) {
    mkdirSync(dirname(mdOut), { recursive: true });
    writeFileSync(mdOut, md, 'utf8');
  }
}
