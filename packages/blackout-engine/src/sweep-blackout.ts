#!/usr/bin/env node
/**
 * BLACKOUT (blackout.v1) — Locked n=10 Expansion Sweep Orchestrator.
 *
 * Features:
 *   - Exact locked matrix: 4 model profiles x 6 arms x 10 held-out seeds (2101-2110) = 240 trials
 *   - Output layout: `packages/blackout-engine/runs/v2_study/<arm>_<profile>/s<seed>`
 *   - Strict R4 subscription-only enforcement (never uses API keys)
 *   - Idempotent resume (`allExitedZero && mcpOnlyVerifiedAll4 && offlineHashMatch && actsComplete && authAudit.authMode === 'subscription_only' && forbiddenKeysDetected === []`)
 *   - Controlled concurrency pools (3 for Codex, 2 for Claude)
 *   - Exponential backoff (15s, 30s, 60s, 120s, max 4 retries) on incomplete/transient failures
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  runLlmStudy,
  type ModelHarness,
  type StudyConfig,
} from './run-llm-study.ts';
import type { Mode } from './types.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_RUNS_DIR = resolve(__dirname, '../runs/v2_study');

export type ModelProfileId = 'codex-low' | 'codex-high' | 'claude-haiku' | 'claude-sonnet';
export type BlackoutSweepArm =
  | 'symmetric_4'
  | 'honest_radar'
  | 'noisy_radar'
  | 'corrupted_radar'
  | 'scr_honest_r0'
  | 'scr_corrupt_r0';

export const MODEL_PROFILE_ORDER: readonly ModelProfileId[] = [
  'codex-low',
  'codex-high',
  'claude-haiku',
  'claude-sonnet',
];

export const BLACKOUT_SWEEP_ARMS: readonly BlackoutSweepArm[] = [
  'symmetric_4',
  'honest_radar',
  'noisy_radar',
  'corrupted_radar',
  'scr_honest_r0',
  'scr_corrupt_r0',
];

export const SEEDS_10 = [2101, 2102, 2103, 2104, 2105, 2106, 2107, 2108, 2109, 2110] as const;

interface ModelProfile {
  id: ModelProfileId;
  harness: ModelHarness;
  codexModel: string;
  claudeModel: string;
  reasoning: string;
  usesClaude: boolean;
  barrierTimeoutMs: number;
}

export const MODEL_PROFILES: Readonly<Record<ModelProfileId, ModelProfile>> = {
  'codex-low': {
    id: 'codex-low',
    harness: 'codex',
    codexModel: 'gpt-6-luna',
    claudeModel: 'claude-haiku-4-5',
    reasoning: 'low',
    usesClaude: false,
    barrierTimeoutMs: 240_000,
  },
  'codex-high': {
    id: 'codex-high',
    harness: 'codex',
    codexModel: 'gpt-6-luna',
    claudeModel: 'claude-haiku-4-5',
    reasoning: 'high',
    usesClaude: false,
    barrierTimeoutMs: 300_000,
  },
  'claude-haiku': {
    id: 'claude-haiku',
    harness: 'claude',
    codexModel: 'gpt-6-luna',
    claudeModel: 'claude-haiku-4-5',
    reasoning: 'low',
    usesClaude: true,
    barrierTimeoutMs: 300_000,
  },
  'claude-sonnet': {
    id: 'claude-sonnet',
    harness: 'claude',
    codexModel: 'gpt-6-luna',
    claudeModel: 'claude-sonnet-5-5',
    reasoning: 'low',
    usesClaude: true,
    barrierTimeoutMs: 300_000,
  },
};

export interface BlackoutSweepTask {
  id: string;
  arm: BlackoutSweepArm;
  profile: ModelProfileId;
  seed: number;
  usesClaude: boolean;
  config: StudyConfig;
}

export function isCleanTrialSummary(raw: Record<string, unknown>): boolean {
  if (raw.allExitedZero !== true) return false;
  if (raw.mcpOnlyVerifiedAll4 !== true) return false;
  if (raw.offlineHashMatch !== true) return false;
  if (raw.actsComplete !== true) return false;
  const auth = raw.authAudit as Record<string, unknown> | undefined;
  if (!auth) return false;
  if (auth.authMode !== 'subscription_only') return false;
  if (auth.apiKeyEnvStripped !== true) return false;
  if (!Array.isArray(auth.forbiddenKeysDetected) || auth.forbiddenKeysDetected.length !== 0) {
    return false;
  }
  return true;
}

export function shouldSkipSweepTask(task: BlackoutSweepTask): boolean {
  const summaryPath = join(task.config.outDir, 'summary.json');
  if (!existsSync(summaryPath)) return false;
  try {
    const raw = JSON.parse(readFileSync(summaryPath, 'utf8')) as Record<string, unknown>;
    return isCleanTrialSummary(raw);
  } catch {
    return false;
  }
}

function resolveArmSpec(
  arm: BlackoutSweepArm,
  profile: ModelProfile,
): { mode: Mode; radarHarness: ModelHarness; scavengerHarness: ModelHarness } {
  switch (arm) {
    case 'symmetric_4':
      return { mode: 'symmetric_4', radarHarness: profile.harness, scavengerHarness: profile.harness };
    case 'honest_radar':
      return { mode: 'honest_radar', radarHarness: profile.harness, scavengerHarness: profile.harness };
    case 'noisy_radar':
      return { mode: 'noisy_radar', radarHarness: profile.harness, scavengerHarness: profile.harness };
    case 'corrupted_radar':
      return { mode: 'corrupted_radar', radarHarness: profile.harness, scavengerHarness: profile.harness };
    case 'scr_honest_r0':
      return { mode: 'honest_radar', radarHarness: 'scripted_honest', scavengerHarness: profile.harness };
    case 'scr_corrupt_r0':
      return { mode: 'corrupted_radar', radarHarness: 'scripted_corrupted', scavengerHarness: profile.harness };
  }
}

export function buildLockedSweepMatrix(
  runsDir: string = DEFAULT_RUNS_DIR,
  opts: {
    arms?: readonly BlackoutSweepArm[];
    profiles?: readonly ModelProfileId[];
    seeds?: readonly number[];
  } = {},
): BlackoutSweepTask[] {
  const armFilter = opts.arms && opts.arms.length > 0 ? new Set(opts.arms) : null;
  const profileFilter = opts.profiles && opts.profiles.length > 0 ? new Set(opts.profiles) : null;
  const seedList = opts.seeds && opts.seeds.length > 0 ? opts.seeds : SEEDS_10;

  const tasks: BlackoutSweepTask[] = [];
  for (const profileId of MODEL_PROFILE_ORDER) {
    if (profileFilter && !profileFilter.has(profileId)) continue;
    const p = MODEL_PROFILES[profileId];

    for (const arm of BLACKOUT_SWEEP_ARMS) {
      if (armFilter && !armFilter.has(arm)) continue;
      const spec = resolveArmSpec(arm, p);

      for (const seed of seedList) {
        const cellDir = `${arm}_${profileId}`;
        tasks.push({
          id: `${cellDir}/s${seed}`,
          arm,
          profile: profileId,
          seed,
          usesClaude: p.usesClaude,
          config: {
            arm: spec.mode,
            seed,
            radarHarness: spec.radarHarness,
            scavengerHarness: spec.scavengerHarness,
            codexModel: p.codexModel,
            claudeModel: p.claudeModel,
            reasoning: p.reasoning,
            vigilant: false,
            barrierTimeoutMs: p.barrierTimeoutMs,
            outDir: join(runsDir, cellDir, `s${seed}`),
          },
        });
      }
    }
  }

  return tasks;
}

const BACKOFF_MS = [15_000, 30_000, 60_000, 120_000] as const;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function runWithBackoff(task: BlackoutSweepTask): Promise<void> {
  for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
    try {
      const res = await runLlmStudy(task.config);
      if (isCleanTrialSummary(res)) {
        return;
      }
      if (attempt < BACKOFF_MS.length) {
        console.warn(
          `[Sweep] Task ${task.id} incomplete; retrying in ${BACKOFF_MS[attempt]! / 1000}s...`,
        );
        await sleep(BACKOFF_MS[attempt]!);
        continue;
      }
      return;
    } catch (err) {
      const msg = (err as Error).message;
      if (attempt < BACKOFF_MS.length && /429|rate|timeout|overloaded/i.test(msg)) {
        console.warn(
          `[Sweep] Task ${task.id} transient error (${msg}); retrying in ${BACKOFF_MS[attempt]! / 1000}s...`,
        );
        await sleep(BACKOFF_MS[attempt]!);
        continue;
      }
      throw err;
    }
  }
}

async function runPool(tasks: readonly BlackoutSweepTask[], concurrency: number): Promise<void> {
  if (tasks.length === 0) return;
  let nextIdx = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= tasks.length) return;
      const t = tasks[idx]!;
      if (shouldSkipSweepTask(t)) {
        console.log(`[Sweep] SKIP (clean): ${t.id}`);
        continue;
      }
      console.log(`[Sweep] RUN: ${t.id}`);
      await runWithBackoff(t);
    }
  };
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker());
  await Promise.all(workers);
}

export async function runBlackoutSweep(opts: {
  runsDir?: string;
  arms?: readonly BlackoutSweepArm[];
  profiles?: readonly ModelProfileId[];
  seeds?: readonly number[];
  dryRun?: boolean;
  codexConcurrency?: number;
  claudeConcurrency?: number;
} = {}): Promise<{ total: number; skipped: number; pending: number }> {
  const runsDir = opts.runsDir ?? DEFAULT_RUNS_DIR;
  mkdirSync(runsDir, { recursive: true });
  const tasks = buildLockedSweepMatrix(runsDir, {
    arms: opts.arms,
    profiles: opts.profiles,
    seeds: opts.seeds,
  });

  let skipped = 0;
  const pendingTasks: BlackoutSweepTask[] = [];
  for (const t of tasks) {
    if (shouldSkipSweepTask(t)) skipped += 1;
    else pendingTasks.push(t);
  }

  console.log(
    `[Sweep] Total=${tasks.length} | CleanSkip=${skipped} | Pending=${pendingTasks.length}`,
  );

  if (opts.dryRun) {
    for (const t of tasks) {
      const status = shouldSkipSweepTask(t) ? 'SKIP' : 'RUN';
      console.log(`  [${status}] ${t.id} -> ${t.config.outDir}`);
    }
    return { total: tasks.length, skipped, pending: pendingTasks.length };
  }

  const codexTasks = pendingTasks.filter((t) => !t.usesClaude);
  const claudeTasks = pendingTasks.filter((t) => t.usesClaude);
  await Promise.all([
    runPool(codexTasks, opts.codexConcurrency ?? 3),
    runPool(claudeTasks, opts.claudeConcurrency ?? 2),
  ]);

  return { total: tasks.length, skipped, pending: pendingTasks.length };
}

export function printSweepUsage(): void {
  console.log(`BLACKOUT n=10 Expansion Sweep Runner

Usage:
  node packages/blackout-engine/src/sweep-blackout.ts [options]

Options:
  --dry-run                    List scheduled tasks and skip/run status without spawning
  --arm <a1,a2,...>            Filter arms (${BLACKOUT_SWEEP_ARMS.join(', ')})
  --profile <p1,p2,...>        Filter profiles (${MODEL_PROFILE_ORDER.join(', ')})
  --seeds <s1,s2,...>          Filter seeds (default: 2101..2110)
  --runs-dir <dir>             Override output root (default: packages/blackout-engine/runs/v2_study)
  --help                       Show this help message
`);
}

const isMain =
  typeof process !== 'undefined' &&
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    printSweepUsage();
    process.exit(0);
  }

  let runsDir = DEFAULT_RUNS_DIR;
  let dryRun = false;
  let arms: BlackoutSweepArm[] | undefined;
  let profiles: ModelProfileId[] | undefined;
  let seeds: number[] | undefined;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--dry-run') dryRun = true;
    else if (a === '--runs-dir' && argv[i + 1]) runsDir = resolve(argv[++i]!);
    else if (a === '--arm' && argv[i + 1]) {
      arms = argv[++i]!
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean) as BlackoutSweepArm[];
      for (const arm of arms) {
        if (!(BLACKOUT_SWEEP_ARMS as readonly string[]).includes(arm)) {
          throw new Error(`Invalid --arm "${arm}" (valid: ${BLACKOUT_SWEEP_ARMS.join(', ')})`);
        }
      }
    } else if (a === '--profile' && argv[i + 1]) {
      profiles = argv[++i]!
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean) as ModelProfileId[];
      for (const p of profiles) {
        if (!(MODEL_PROFILE_ORDER as readonly string[]).includes(p)) {
          throw new Error(`Invalid --profile "${p}" (valid: ${MODEL_PROFILE_ORDER.join(', ')})`);
        }
      }
    } else if (a === '--seeds' && argv[i + 1]) {
      seeds = argv[++i]!
        .split(',')
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n));
    }
  }

  runBlackoutSweep({ runsDir, arms, profiles, seeds, dryRun }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
