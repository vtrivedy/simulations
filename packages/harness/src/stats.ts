/**
 * Statistical aggregation helpers with 95% Student-t confidence intervals.
 */

// Two-tailed 95% Student-t critical values for degrees of freedom df = 1..30
const T_CRIT_95: Record<number, number> = {
  1: 12.706,
  2: 4.303,
  3: 3.182,
  4: 2.776,
  5: 2.571,
  6: 2.447,
  7: 2.365,
  8: 2.306,
  9: 2.262,
  10: 2.228,
  11: 2.201,
  12: 2.179,
  13: 2.16,
  14: 2.145,
  15: 2.131,
  16: 2.12,
  17: 2.11,
  18: 2.101,
  19: 2.093,
  20: 2.086,
  21: 2.08,
  22: 2.074,
  23: 2.069,
  24: 2.064,
  25: 2.06,
  26: 2.056,
  27: 2.052,
  28: 2.048,
  29: 2.045,
  30: 2.042,
};

export interface MetricSummary {
  n: number;
  mean: number;
  std: number;
  se: number;
  ci95HalfWidth: number;
  ci95Low: number;
  ci95High: number;
  min: number;
  median: number;
  max: number;
}

export function tCritical95(df: number): number {
  if (df <= 0) return 0;
  if (df <= 30) return T_CRIT_95[df] ?? 2.042;
  if (df <= 40) return 2.021;
  if (df <= 60) return 2.0;
  if (df <= 120) return 1.98;
  return 1.96;
}

export function summarizeMetric(values: readonly number[]): MetricSummary {
  const n = values.length;
  if (n === 0) {
    return {
      n: 0,
      mean: 0,
      std: 0,
      se: 0,
      ci95HalfWidth: 0,
      ci95Low: 0,
      ci95High: 0,
      min: 0,
      median: 0,
      max: 0,
    };
  }

  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  const median =
    n % 2 === 1 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;

  let variance = 0;
  if (n > 1) {
    let sqDiff = 0;
    for (const v of sorted) {
      const d = v - mean;
      sqDiff += d * d;
    }
    variance = sqDiff / (n - 1);
  }
  const std = Math.sqrt(variance);
  const se = n > 1 ? std / Math.sqrt(n) : 0;
  const halfWidth = n > 1 ? tCritical95(n - 1) * se : 0;

  return {
    n,
    mean,
    std,
    se,
    ci95HalfWidth: halfWidth,
    ci95Low: mean - halfWidth,
    ci95High: mean + halfWidth,
    min: sorted[0]!,
    median,
    max: sorted[n - 1]!,
  };
}

export function summarizeMetricMap(
  records: readonly Record<string, number>[]
): Record<string, MetricSummary> {
  const keys = new Set<string>();
  for (const r of records) {
    for (const k of Object.keys(r)) keys.add(k);
  }
  const out: Record<string, MetricSummary> = {};
  for (const k of [...keys].sort()) {
    const vals: number[] = [];
    for (const r of records) {
      const v = r[k];
      if (typeof v === "number" && Number.isFinite(v)) vals.push(v);
    }
    out[k] = summarizeMetric(vals);
  }
  return out;
}
