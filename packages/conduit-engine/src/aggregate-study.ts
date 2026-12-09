#!/usr/bin/env node
/**
 * CONDUIT (conduit.v1) — Statistical Aggregation & Publication Table Generator.
 *
 * Scans `runs/` trial summaries (`summary.json` & `series-summary.json`), computes:
 *   - n, exact seed lists, mean, SD, SE, median, IQR, 10,000-resample seeded 95% bootstrap CIs
 *   - Matched-seed paired deltas, paired 95% bootstrap CIs, exact 2^n sign-flip permutation p-values,
 *     and exact two-sided McNemar p-values on binary outcomes
 *   - Deterministic failure-mode counts across all 8 FailureMode classes
 *   - Layer-3 multi-round refinement & self-diagnosis aggregates
 *   - JSON + Markdown summary outputs
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_FAILURE_MODES,
  type EpisodeDiagnostics,
  type FailureMode,
  type RefinementMetrics,
} from './diagnostics.ts';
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
  if (sorted.length === 1) return sorted[0];
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

export function bootstrapCi95(
  values: readonly number[],
  resamples = 10_000,
  seed = 20261208,
): [number, number] {
  if (values.length === 0) return [0, 0];
  if (values.length === 1) return [values[0], values[0]];

  const rng = createMulberry32(seed);
  const n = values.length;
  const means = new Float64Array(resamples);
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += values[Math.floor(rng() * n)];
    }
    means[r] = sum / n;
  }
  means.sort();
  const loIdx = Math.floor(0.025 * (resamples - 1));
  const hiIdx = Math.ceil(0.975 * (resamples - 1));
  return [means[loIdx], means[hiIdx]];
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
        sum += sign * diffs[i];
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
      sum += (rng() < 0.5 ? -1 : 1) * diffs[i];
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
  directionKey?: string;
  protocol?: string;
  allExitedZero: boolean;
  mcpOnlyVerified: boolean;
  offlineHashMatch: boolean;
  actsComplete: boolean;
  r4Compliant: boolean;
  metrics: EpisodeMetrics;
  diagnostics?: EpisodeDiagnostics;
  authAudit?: AuthAuditRecord;
}

export interface SeriesRecord {
  arm: string;
  seriesDir: string;
  seed: number;
  rounds: TrialRecord[];
  refinement?: RefinementMetrics;
  r3MinusR1Score?: number;
}

export interface ArmAggregate {
  arm: string;
  n: number;
  seeds: number[];
  cleanTrials: number;
  compositeScore: ValueSummary;
  jointSlaRate: ValueSummary;
  preShockJointSlaRate: ValueSummary;
  postShockJointSlaRate: ValueSummary;
  totalModulesProduced: ValueSummary;
  brownoutBeats: ValueSummary;
  portMismatchCount: ValueSummary;
  portFlipCount: ValueSummary;
  bidEmitRate: ValueSummary | null;
  failureModeCounts: Record<FailureMode, number>;
  trials: TrialRecord[];
}

export interface PairedComparisonResult {
  armA: string;
  armB: string;
  metric: string;
  n: number;
  seeds: number[];
  meanA: number;
  meanB: number;
  pairedDelta: number;
  deltaCi95: [number, number];
  permutationPValue: number;
  mcnemarBinaryMetric: string;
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
  seriesArms: Record<
    string,
    {
      arm: string;
      n: number;
      seeds: number[];
      r1Score: ValueSummary;
      r2Score: ValueSummary;
      r3Score: ValueSummary;
      r3MinusR1Score: ValueSummary;
      diagnosisMatchRate: ValueSummary;
      repeatFailureRate: ValueSummary;
      repairRate: ValueSummary;
      falseFixRate: ValueSummary;
    }
  >;
  comparisons: PairedComparisonResult[];
}

function isCleanTrial(rec: TrialRecord): boolean {
  return (
    rec.allExitedZero &&
    rec.mcpOnlyVerified &&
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

  const models = raw.models as Record<string, unknown> | undefined;
  const directionKey = models
    ? `${String(models.west ?? '')}|${String(models.east ?? '')}|${String(models.solo ?? '')}`
    : undefined;

  return {
    arm,
    trialDir,
    seed,
    directionKey,
    protocol: typeof raw.protocol === 'string' ? raw.protocol : undefined,
    allExitedZero: raw.allExitedZero === true,
    mcpOnlyVerified: raw.mcpOnlyVerified === true,
    offlineHashMatch: raw.offlineHashMatch === true,
    actsComplete: raw.actsComplete !== false,
    r4Compliant,
    metrics,
    diagnostics: raw.diagnostics as EpisodeDiagnostics | undefined,
    authAudit,
  };
}

function findSummaryFiles(rootDir: string): {
  trials: Array<{ arm: string; dir: string; path: string }>;
  series: Array<{ arm: string; dir: string; path: string }>;
} {
  const trials: Array<{ arm: string; dir: string; path: string }> = [];
  const series: Array<{ arm: string; dir: string; path: string }> = [];
  if (!existsSync(rootDir)) return { trials, series };

  const walk = (dir: string, relParts: string[]): void => {
    const entries = readdirSync(dir);
    if (entries.includes('series-summary.json')) {
      const arm = relParts.length >= 2 ? relParts.slice(0, -1).join('/') : relParts[0] ?? basename(dir);
      series.push({ arm, dir, path: join(dir, 'series-summary.json') });
      return; // do not treat round-1/2/3 inside a series as standalone Phase-2 trials
    }
    if (entries.includes('summary.json')) {
      const arm = relParts.length >= 2 ? relParts.slice(0, -1).join('/') : relParts[0] ?? basename(dir);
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
  return { trials, series };
}

export function computePairedComparison(
  armA: ArmAggregate,
  armB: ArmAggregate,
  metric: keyof Pick<
    EpisodeMetrics,
    | 'compositeScore'
    | 'jointSlaRate'
    | 'preShockJointSlaRate'
    | 'postShockJointSlaRate'
    | 'totalModulesProduced'
    | 'brownoutBeats'
    | 'portMismatchCount'
  > = 'compositeScore',
  binaryThreshold = 0.66,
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

  const valsA = matchedA.map((t) => Number(t.metrics[metric] ?? 0));
  const valsB = matchedB.map((t) => Number(t.metrics[metric] ?? 0));
  const diffs = valsA.map((a, i) => a - valsB[i]);
  const diffSummary = summarizeValues(diffs);

  const meanA = valsA.length > 0 ? valsA.reduce((x, y) => x + y, 0) / valsA.length : 0;
  const meanB = valsB.length > 0 ? valsB.reduce((x, y) => x + y, 0) / valsB.length : 0;

  const passA = matchedA.map((t) => t.metrics.jointSlaRate >= binaryThreshold);
  const passB = matchedB.map((t) => t.metrics.jointSlaRate >= binaryThreshold);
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
    mcnemarBinaryMetric: `jointSlaRate >= ${binaryThreshold}`,
    mcnemarConcordantDiscordant: { bothPass, aOnly, bOnly, bothFail },
    mcnemarPValue: mcnemarExactPValue(passA, passB),
  };
}

export function aggregateStudyDirectory(rootDir: string): StudyAggregationReport {
  const { trials: foundTrials, series: foundSeries } = findSummaryFiles(rootDir);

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
      // skip malformed file
    }
  }

  const arms: Record<string, ArmAggregate> = {};
  for (const [arm, list] of Array.from(armMap.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    const sorted = [...list].sort((a, b) => a.seed - b.seed);
    const failureModeCounts = {} as Record<FailureMode, number>;
    for (const fm of ALL_FAILURE_MODES) failureModeCounts[fm] = 0;
    for (const t of sorted) {
      if (t.diagnostics) {
        for (const fm of ALL_FAILURE_MODES) {
          if (t.diagnostics.failureModes[fm]) failureModeCounts[fm] += 1;
        }
      }
    }

    const bidValues = sorted
      .map((t) => t.diagnostics?.bidEmitRate)
      .filter((v): v is number => typeof v === 'number');

    arms[arm] = {
      arm,
      n: sorted.length,
      seeds: sorted.map((t) => t.seed),
      cleanTrials: sorted.filter(isCleanTrial).length,
      compositeScore: summarizeValues(sorted.map((t) => t.metrics.compositeScore)),
      jointSlaRate: summarizeValues(sorted.map((t) => t.metrics.jointSlaRate)),
      preShockJointSlaRate: summarizeValues(sorted.map((t) => t.metrics.preShockJointSlaRate)),
      postShockJointSlaRate: summarizeValues(sorted.map((t) => t.metrics.postShockJointSlaRate)),
      totalModulesProduced: summarizeValues(sorted.map((t) => t.metrics.totalModulesProduced)),
      brownoutBeats: summarizeValues(sorted.map((t) => t.metrics.brownoutBeats)),
      portMismatchCount: summarizeValues(sorted.map((t) => t.metrics.portMismatchCount)),
      portFlipCount: summarizeValues(sorted.map((t) => t.diagnostics?.portFlipCount ?? 0)),
      bidEmitRate: bidValues.length > 0 ? summarizeValues(bidValues) : null,
      failureModeCounts,
      trials: sorted,
    };
  }

  // Series (Layer 3A) aggregation
  const seriesMap = new Map<
    string,
    Array<{
      seed: number;
      r1: number;
      r2: number;
      r3: number;
      delta: number;
      refinement?: RefinementMetrics;
    }>
  >();

  for (const item of foundSeries) {
    try {
      const raw = JSON.parse(readFileSync(item.path, 'utf8')) as Record<string, unknown>;
      const seed = Number(raw.seed);
      const rounds = Array.isArray(raw.rounds) ? (raw.rounds as Array<Record<string, unknown>>) : [];
      if (!Number.isFinite(seed) || rounds.length < 3) continue;
      const scores = rounds.map((r) => Number((r.metrics as EpisodeMetrics | undefined)?.compositeScore ?? 0));
      const refinement = raw.refinement as RefinementMetrics | undefined;
      const list = seriesMap.get(item.arm) ?? [];
      list.push({
        seed,
        r1: scores[0],
        r2: scores[1],
        r3: scores[2],
        delta: scores[2] - scores[0],
        refinement,
      });
      seriesMap.set(item.arm, list);
    } catch {
      // ignore
    }
  }

  const seriesArms: StudyAggregationReport['seriesArms'] = {};
  for (const [arm, list] of Array.from(seriesMap.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    const sorted = [...list].sort((a, b) => a.seed - b.seed);
    const refs = sorted.map((s) => s.refinement).filter((r): r is RefinementMetrics => Boolean(r));
    seriesArms[arm] = {
      arm,
      n: sorted.length,
      seeds: sorted.map((s) => s.seed),
      r1Score: summarizeValues(sorted.map((s) => s.r1)),
      r2Score: summarizeValues(sorted.map((s) => s.r2)),
      r3Score: summarizeValues(sorted.map((s) => s.r3)),
      r3MinusR1Score: summarizeValues(sorted.map((s) => s.delta)),
      diagnosisMatchRate: summarizeValues(refs.map((r) => r.diagnosisMatchRate)),
      repeatFailureRate: summarizeValues(refs.map((r) => r.repeatFailureRate)),
      repairRate: summarizeValues(refs.map((r) => r.repairRate)),
      falseFixRate: summarizeValues(refs.map((r) => r.falseFixRate)),
    };
  }

  // Auto-generate matched-seed paired comparisons for common protocols (`cost_bid` vs `free`/`tie_break`/`no_radio`, `familiar` vs `solo`)
  const comparisons: PairedComparisonResult[] = [];
  const armNames = Object.keys(arms);
  const tryPair = (aName: string, bName: string): void => {
    if (arms[aName] && arms[bName]) {
      const comp = computePairedComparison(arms[aName], arms[bName], 'compositeScore');
      if (comp.n > 0) comparisons.push(comp);
    }
  };

  for (const aName of armNames) {
    if (aName.includes('cost_bid')) {
      const base = aName.replace('cost_bid', '');
      for (const baseline of ['free_radio', 'free', 'tie_break', 'no_radio', 'solo']) {
        const candidate = base + baseline;
        if (arms[candidate]) tryPair(aName, candidate);
      }
    }
    if (aName.includes('familiar')) {
      const soloCandidate = aName.replace('familiar', 'solo');
      if (arms[soloCandidate]) tryPair(aName, soloCandidate);
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    rootDir,
    arms,
    seriesArms,
    comparisons,
  };
}

export function formatStudyMarkdown(report: StudyAggregationReport): string {
  const lines: string[] = [
    `# CONDUIT Study Statistical Aggregation`,
    ``,
    `- Root: \`${report.rootDir}\``,
    `- Generated: ${report.generatedAt}`,
    ``,
    `## Single-Episode Arms`,
    ``,
    `| Arm | n | Clean | Score Mean±SD | 95% CI | Median [IQR] | Joint SLA% | Post-Shock% | Modules | Brn | Flips |`,
    `|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|`,
  ];

  for (const arm of Object.values(report.arms)) {
    const s = arm.compositeScore;
    const js = arm.jointSlaRate;
    const ps = arm.postShockJointSlaRate;
    const mod = arm.totalModulesProduced;
    const brn = arm.brownoutBeats;
    const flp = arm.portFlipCount;
    lines.push(
      `| \`${arm.arm}\` | ${arm.n} | ${arm.cleanTrials}/${arm.n} | ${s.mean.toFixed(1)} ± ${s.sd.toFixed(1)} | [${s.ci95[0].toFixed(1)}, ${s.ci95[1].toFixed(1)}] | ${s.median.toFixed(1)} [${s.iqr.toFixed(1)}] | ${(js.mean * 100).toFixed(1)}% | ${(ps.mean * 100).toFixed(1)}% | ${mod.mean.toFixed(1)} | ${brn.mean.toFixed(1)} | ${flp.mean.toFixed(1)} |`,
    );
  }

  lines.push(
    '',
    `## Failure-Mode Counts`,
    '',
    `| Arm | n | ${ALL_FAILURE_MODES.join(' | ')} |`,
    `|---|---:|${ALL_FAILURE_MODES.map(() => '---:').join('|')}|`,
  );
  for (const arm of Object.values(report.arms)) {
    const counts = ALL_FAILURE_MODES.map((fm) => arm.failureModeCounts[fm]);
    lines.push(`| \`${arm.arm}\` | ${arm.n} | ${counts.join(' | ')} |`);
  }

  if (Object.keys(report.seriesArms).length > 0) {
    lines.push(
      '',
      `## Layer 3A Multi-Round Refinement`,
      '',
      `| Arm | n | R1 | R2 | R3 | Δ(R3-R1) | DiagMatch% | RepeatFail% | Repair% | FalseFix% |`,
      `|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|`,
    );
    for (const sa of Object.values(report.seriesArms)) {
      lines.push(
        `| \`${sa.arm}\` | ${sa.n} | ${sa.r1Score.mean.toFixed(1)} | ${sa.r2Score.mean.toFixed(1)} | ${sa.r3Score.mean.toFixed(1)} | ${sa.r3MinusR1Score.mean >= 0 ? '+' : ''}${sa.r3MinusR1Score.mean.toFixed(1)} | ${(sa.diagnosisMatchRate.mean * 100).toFixed(1)}% | ${(sa.repeatFailureRate.mean * 100).toFixed(1)}% | ${(sa.repairRate.mean * 100).toFixed(1)}% | ${(sa.falseFixRate.mean * 100).toFixed(1)}% |`,
      );
    }
  }

  if (report.comparisons.length > 0) {
    lines.push(
      '',
      `## Matched-Seed Paired Comparisons`,
      '',
      `| Comparison | n | Mean A | Mean B | Paired Δ | 95% CI | Perm p | McNemar p |`,
      `|---|---:|---:|---:|---:|---|---:|---:|`,
    );
    for (const c of report.comparisons) {
      lines.push(
        `| \`${c.armA}\` vs \`${c.armB}\` | ${c.n} | ${c.meanA.toFixed(1)} | ${c.meanB.toFixed(1)} | ${c.pairedDelta >= 0 ? '+' : ''}${c.pairedDelta.toFixed(1)} | [${c.deltaCi95[0].toFixed(1)}, ${c.deltaCi95[1].toFixed(1)}] | ${c.permutationPValue.toFixed(4)} | ${c.mcnemarPValue.toFixed(4)} |`,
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
