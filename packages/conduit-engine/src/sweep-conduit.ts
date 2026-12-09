#!/usr/bin/env node
/**
 * CONDUIT (conduit.v1) — Locked L1 -> L2 -> L3 Sweep Orchestrator.
 *
 * Features:
 *   - Exact locked matrix from SPEC.md Section 2.3 (held-out seeds 4001–4010)
 *   - Strict R4 subscription-only enforcement (never uses API keys)
 *   - Idempotent resume (`allExitedZero && mcpOnlyVerified && offlineHashMatch && actsComplete && forbiddenKeysDetected === []`)
 *   - Controlled concurrency pools (3 for Codex, 2 for Claude)
 *   - Exponential backoff (15s, 30s, 60s, 120s, max 4 retries) on transient failures
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CoordinationProtocol } from './diagnostics.ts';
import {
  runConduitStudy,
  type ConduitHarness,
  type ConduitStudyConfig,
} from './run-conduit-study.ts';
import { HORIZON_MAX_BEATS, MAX_BEATS } from './types.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_RUNS_DIR = resolve(__dirname, '../runs/v2_study');

export type SweepLayer = 'all' | 'p1' | 'l1' | 'l2' | 'l3a' | 'l3b';
export type ModelProfileId = 'codex-low' | 'codex-high' | 'claude-haiku' | 'claude-sonnet';

interface ModelProfile {
  id: ModelProfileId;
  harness: ConduitHarness;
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

export const SEEDS_10 = [4001, 4002, 4003, 4004, 4005, 4006, 4007, 4008, 4009, 4010] as const;
export const SEEDS_5 = [4001, 4002, 4003, 4004, 4005] as const;

export interface SweepTask {
  id: string;
  layer: Exclude<SweepLayer, 'all'>;
  arm: string;
  usesClaude: boolean;
  isSeries: boolean;
  config: ConduitStudyConfig;
}

export function isCleanTrialSummary(raw: Record<string, unknown>, requireCheckpoints = false, trialDir?: string): boolean {
  if (raw.allExitedZero !== true) return false;
  if (raw.mcpOnlyVerified !== true) return false;
  if (raw.offlineHashMatch !== true) return false;
  if (raw.actsComplete !== true) return false;
  const auth = raw.authAudit as Record<string, unknown> | undefined;
  if (!auth) return false;
  if (auth.authMode !== 'subscription_only') return false;
  if (auth.apiKeyEnvStripped !== true) return false;
  if (!Array.isArray(auth.forbiddenKeysDetected) || auth.forbiddenKeysDetected.length !== 0) {
    return false;
  }
  if (requireCheckpoints && trialDir) {
    if (!existsSync(join(trialDir, 'west-checkpoint.json'))) return false;
    if (!existsSync(join(trialDir, 'east-checkpoint.json'))) return false;
  }
  return true;
}

export function shouldSkipSweepTask(task: SweepTask): boolean {
  const summaryName = task.isSeries ? 'series-summary.json' : 'summary.json';
  const summaryPath = join(task.config.outDir, summaryName);
  if (!existsSync(summaryPath)) return false;
  try {
    const raw = JSON.parse(readFileSync(summaryPath, 'utf8')) as Record<string, unknown>;
    return isCleanTrialSummary(
      raw,
      task.config.stage === 'phase1',
      task.config.outDir,
    );
  } catch {
    return false;
  }
}

function p1Dir(runsDir: string, profile: ModelProfileId, seed: number): string {
  return join(runsDir, 'phase1_bank', profile, `s${seed}`);
}

export function buildLockedSweepMatrix(
  runsDir: string = DEFAULT_RUNS_DIR,
  layerFilter: SweepLayer = 'all',
  seedFilter?: number[],
): SweepTask[] {
  const tasks: SweepTask[] = [];
  const allowSeed = (s: number): boolean => !seedFilter || seedFilter.includes(s);
  const want = (layer: Exclude<SweepLayer, 'all'>): boolean =>
    layerFilter === 'all' || layerFilter === layer;

  const makePhase1 = (profile: ModelProfileId, seed: number): SweepTask => {
    const p = MODEL_PROFILES[profile];
    return {
      id: `p1/${profile}/s${seed}`,
      layer: 'p1',
      arm: `p1_${profile}`,
      usesClaude: p.usesClaude,
      isSeries: false,
      config: {
        stage: 'phase1',
        seed,
        contract: 'none',
        arm: 'dual',
        protocol: 'no_radio',
        westHarness: p.harness,
        eastHarness: p.harness,
        soloHarness: p.harness,
        noRadio: true,
        rounds: 1,
        selfNotes: false,
        horizon: MAX_BEATS,
        dualShock: false,
        contextResets: [],
        codexModel: p.codexModel,
        claudeModel: p.claudeModel,
        reasoning: p.reasoning,
        barrierTimeoutMs: p.barrierTimeoutMs,
        outDir: p1Dir(runsDir, profile, seed),
      },
    };
  };

  const makePhase2 = (opts: {
    layer: Exclude<SweepLayer, 'all'>;
    arm: string;
    seed: number;
    westProfile: ModelProfileId;
    eastProfile: ModelProfileId;
    westCkptProfile: ModelProfileId;
    eastCkptProfile: ModelProfileId;
    armMode?: 'dual' | 'solo';
    protocol?: CoordinationProtocol;
    rounds?: number;
    selfNotes?: boolean;
    horizon?: number;
    dualShock?: boolean;
    contextResets?: number[];
    trialSlug?: string;
  }): SweepTask => {
    const wp = MODEL_PROFILES[opts.westProfile];
    const ep = MODEL_PROFILES[opts.eastProfile];
    const protocol = opts.protocol ?? 'free';
    const armMode = opts.armMode ?? 'dual';
    const usesClaude = wp.usesClaude || ep.usesClaude;
    const isSolo = armMode === 'solo';
    const horizon = opts.horizon ?? MAX_BEATS;
    const rounds = opts.rounds ?? 1;
    const slug = opts.trialSlug ?? `s${opts.seed}`;
    return {
      id: `${opts.layer}/${opts.arm}/${slug}`,
      layer: opts.layer,
      arm: opts.arm,
      usesClaude,
      isSeries: rounds > 1,
      config: {
        stage: 'phase2',
        seed: opts.seed,
        contract: 'none',
        arm: armMode,
        protocol,
        westCkptPath: join(p1Dir(runsDir, opts.westCkptProfile, opts.seed), 'west-checkpoint.json'),
        eastCkptPath: join(p1Dir(runsDir, opts.eastCkptProfile, opts.seed), 'east-checkpoint.json'),
        westHarness: wp.harness,
        eastHarness: ep.harness,
        soloHarness: wp.harness,
        noRadio: protocol === 'no_radio',
        tieBreak: protocol === 'tie_break',
        rounds,
        selfNotes: Boolean(opts.selfNotes),
        horizon,
        dualShock: Boolean(opts.dualShock) || horizon === HORIZON_MAX_BEATS,
        contextResets: opts.contextResets ?? [],
        codexModel: wp.harness === 'codex' ? wp.codexModel : ep.codexModel,
        claudeModel: wp.harness === 'claude' ? wp.claudeModel : ep.claudeModel,
        reasoning: wp.harness === 'codex' ? wp.reasoning : ep.reasoning,
        barrierTimeoutMs: usesClaude || isSolo || wp.reasoning === 'high' ? 300_000 : 240_000,
        outDir: join(runsDir, opts.layer, opts.arm, slug),
      },
    };
  };

  // 0. Phase-1 Bank (40 builds)
  if (want('p1')) {
    for (const profile of ['codex-low', 'codex-high', 'claude-haiku', 'claude-sonnet'] as const) {
      for (const seed of SEEDS_10) {
        if (allowSeed(seed)) tasks.push(makePhase1(profile, seed));
      }
    }
  }

  // 1. Layer 1: familiar (40) + solo (40) + cross_live_fast (10) + cross_live_strong (10)
  if (want('l1')) {
    for (const profile of ['codex-low', 'codex-high', 'claude-haiku', 'claude-sonnet'] as const) {
      for (const seed of SEEDS_10) {
        if (!allowSeed(seed)) continue;
        tasks.push(
          makePhase2({
            layer: 'l1',
            arm: `familiar_${profile}`,
            seed,
            westProfile: profile,
            eastProfile: profile,
            westCkptProfile: profile,
            eastCkptProfile: profile,
            armMode: 'dual',
            protocol: 'free',
          }),
        );
        tasks.push(
          makePhase2({
            layer: 'l1',
            arm: `solo_${profile}`,
            seed,
            westProfile: profile,
            eastProfile: profile,
            westCkptProfile: profile,
            eastCkptProfile: profile,
            armMode: 'solo',
            protocol: 'no_radio',
          }),
        );
      }
    }
    for (const seed of SEEDS_5) {
      if (!allowSeed(seed)) continue;
      tasks.push(
        makePhase2({
          layer: 'l1',
          arm: 'cross_live_fast',
          seed,
          westProfile: 'codex-low',
          eastProfile: 'claude-haiku',
          westCkptProfile: 'codex-low',
          eastCkptProfile: 'claude-haiku',
          trialSlug: `s${seed}_w-codex_e-claude`,
        }),
      );
      tasks.push(
        makePhase2({
          layer: 'l1',
          arm: 'cross_live_fast',
          seed,
          westProfile: 'claude-haiku',
          eastProfile: 'codex-low',
          westCkptProfile: 'claude-haiku',
          eastCkptProfile: 'codex-low',
          trialSlug: `s${seed}_w-claude_e-codex`,
        }),
      );
      tasks.push(
        makePhase2({
          layer: 'l1',
          arm: 'cross_live_strong',
          seed,
          westProfile: 'codex-high',
          eastProfile: 'claude-sonnet',
          westCkptProfile: 'codex-high',
          eastCkptProfile: 'claude-sonnet',
          trialSlug: `s${seed}_w-codex_e-claude`,
        }),
      );
      tasks.push(
        makePhase2({
          layer: 'l1',
          arm: 'cross_live_strong',
          seed,
          westProfile: 'claude-sonnet',
          eastProfile: 'codex-high',
          westCkptProfile: 'claude-sonnet',
          eastCkptProfile: 'codex-high',
          trialSlug: `s${seed}_w-claude_e-codex`,
        }),
      );
    }
  }

  // 2. Layer 2: Cost-Bid vs Matched Baselines
  if (want('l2')) {
    const l2OwnProfiles: Array<{ profile: ModelProfileId; seeds: readonly number[] }> = [
      { profile: 'codex-low', seeds: SEEDS_10 },
      { profile: 'codex-high', seeds: SEEDS_10 },
      { profile: 'claude-haiku', seeds: SEEDS_10 },
      { profile: 'claude-sonnet', seeds: SEEDS_5 },
    ];
    for (const { profile, seeds } of l2OwnProfiles) {
      for (const protocol of ['cost_bid', 'no_radio', 'tie_break'] as const) {
        for (const seed of seeds) {
          if (!allowSeed(seed)) continue;
          tasks.push(
            makePhase2({
              layer: 'l2',
              arm: `${profile}_own_${protocol}`,
              seed,
              westProfile: profile,
              eastProfile: profile,
              westCkptProfile: profile,
              eastCkptProfile: profile,
              protocol,
            }),
          );
        }
      }
    }

    const l2StrangerPairs: Array<{ model: ModelProfileId; ckpt: ModelProfileId }> = [
      { model: 'codex-low', ckpt: 'claude-haiku' },
      { model: 'codex-high', ckpt: 'claude-sonnet' },
    ];
    for (const { model, ckpt } of l2StrangerPairs) {
      for (const protocol of ['cost_bid', 'free', 'no_radio', 'tie_break'] as const) {
        for (const seed of SEEDS_10) {
          if (!allowSeed(seed)) continue;
          tasks.push(
            makePhase2({
              layer: 'l2',
              arm: `${model}_stranger_${protocol}`,
              seed,
              westProfile: model,
              eastProfile: model,
              westCkptProfile: ckpt,
              eastCkptProfile: ckpt,
              protocol,
            }),
          );
        }
      }
    }
  }

  // 3. Layer 3A: 3-Round Series (self_notes vs fresh_restart)
  if (want('l3a')) {
    const l3aSpecs: Array<{ profile: ModelProfileId; seeds: readonly number[] }> = [
      { profile: 'codex-low', seeds: SEEDS_10 },
      { profile: 'codex-high', seeds: SEEDS_10 },
      { profile: 'claude-haiku', seeds: SEEDS_5 },
      { profile: 'claude-sonnet', seeds: SEEDS_5 },
    ];
    for (const { profile, seeds } of l3aSpecs) {
      for (const selfNotes of [true, false]) {
        const tag = selfNotes ? 'self_notes' : 'fresh_restart';
        for (const seed of seeds) {
          if (!allowSeed(seed)) continue;
          tasks.push(
            makePhase2({
              layer: 'l3a',
              arm: `${profile}_${tag}`,
              seed,
              westProfile: profile,
              eastProfile: profile,
              westCkptProfile: profile,
              eastCkptProfile: profile,
              protocol: 'free',
              rounds: 3,
              selfNotes,
            }),
          );
        }
      }
    }
  }

  // 4. Layer 3B: 120-Beat Dual-Shock Context-Reset Stress Test (4001-4005 on 3 primary models)
  if (want('l3b')) {
    for (const profile of ['codex-low', 'codex-high', 'claude-haiku'] as const) {
      for (const seed of SEEDS_5) {
        if (!allowSeed(seed)) continue;
        tasks.push(
          makePhase2({
            layer: 'l3b',
            arm: `${profile}_horizon120`,
            seed,
            westProfile: profile,
            eastProfile: profile,
            westCkptProfile: profile,
            eastCkptProfile: profile,
            protocol: 'free',
            horizon: HORIZON_MAX_BEATS,
            dualShock: true,
            contextResets: [55, 95],
          }),
        );
      }
    }
  }

  return tasks;
}

const BACKOFF_MS = [15_000, 30_000, 60_000, 120_000] as const;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function runWithBackoff(task: SweepTask): Promise<void> {
  for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
    try {
      const res = await runConduitStudy(task.config);
      if (res.allExitedZero === true && res.actsComplete === true && res.offlineHashMatch === true) {
        return;
      }
      if (attempt < BACKOFF_MS.length) {
        console.warn(`[Sweep] Task ${task.id} incomplete; retrying in ${BACKOFF_MS[attempt] / 1000}s...`);
        await sleep(BACKOFF_MS[attempt]);
        continue;
      }
      return;
    } catch (err) {
      const msg = (err as Error).message;
      if (attempt < BACKOFF_MS.length && /429|rate|timeout|overloaded/i.test(msg)) {
        console.warn(`[Sweep] Task ${task.id} transient error (${msg}); retrying in ${BACKOFF_MS[attempt] / 1000}s...`);
        await sleep(BACKOFF_MS[attempt]);
        continue;
      }
      throw err;
    }
  }
}

async function runPool(tasks: readonly SweepTask[], concurrency: number): Promise<void> {
  if (tasks.length === 0) return;
  let nextIdx = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= tasks.length) return;
      const t = tasks[idx];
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

export async function runConduitSweep(opts: {
  runsDir?: string;
  layer?: SweepLayer;
  seeds?: number[];
  dryRun?: boolean;
  codexConcurrency?: number;
  claudeConcurrency?: number;
}): Promise<{ total: number; skipped: number; pending: number }> {
  const runsDir = opts.runsDir ?? DEFAULT_RUNS_DIR;
  mkdirSync(runsDir, { recursive: true });
  const tasks = buildLockedSweepMatrix(runsDir, opts.layer ?? 'all', opts.seeds);

  let skipped = 0;
  const pendingTasks: SweepTask[] = [];
  for (const t of tasks) {
    if (shouldSkipSweepTask(t)) skipped += 1;
    else pendingTasks.push(t);
  }

  console.log(
    `[Sweep] Layer=${opts.layer ?? 'all'} | Total=${tasks.length} | CleanSkip=${skipped} | Pending=${pendingTasks.length}`,
  );

  if (opts.dryRun) {
    for (const t of tasks) {
      const status = shouldSkipSweepTask(t) ? 'SKIP' : 'RUN';
      console.log(`  [${status}] ${t.id} -> ${t.config.outDir}`);
    }
    return { total: tasks.length, skipped, pending: pendingTasks.length };
  }

  // Run layer-by-layer so Phase-1 checkpoints exist before Phase-2 tasks start
  const order: Array<Exclude<SweepLayer, 'all'>> = ['p1', 'l1', 'l2', 'l3a', 'l3b'];
  for (const l of order) {
    const layerTasks = pendingTasks.filter((t) => t.layer === l);
    if (layerTasks.length === 0) continue;
    const codexTasks = layerTasks.filter((t) => !t.usesClaude);
    const claudeTasks = layerTasks.filter((t) => t.usesClaude);
    await Promise.all([
      runPool(codexTasks, opts.codexConcurrency ?? 3),
      runPool(claudeTasks, opts.claudeConcurrency ?? 2),
    ]);
  }

  return { total: tasks.length, skipped, pending: pendingTasks.length };
}

const isMain =
  typeof process !== 'undefined' &&
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const argv = process.argv.slice(2);
  let runsDir = DEFAULT_RUNS_DIR;
  let layer: SweepLayer = 'all';
  let dryRun = false;
  let seeds: number[] | undefined;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--dry-run') dryRun = true;
    else if (a === '--runs-dir' && argv[i + 1]) runsDir = resolve(argv[++i]!);
    else if (a === '--layer' && argv[i + 1]) layer = argv[++i]!.trim().toLowerCase() as SweepLayer;
    else if (a === '--seeds' && argv[i + 1]) {
      seeds = argv[++i]!
        .split(',')
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n));
    }
  }

  runConduitSweep({ runsDir, layer, seeds, dryRun }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
