import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  DEFAULT_TEAM_KITS,
  compileTeamBot,
  runMatch,
  saveReplayGz,
  screenBotCode,
  type KitId,
  type MapFamily,
  type MatchConfig,
  type ReplayRecord,
  type SandboxOptions,
  type TeamId,
  type VerbTelemetry,
} from '../../ctf-engine/src/index.ts';
import { BASELINE_BY_ID, type BaselineId } from './baselines.ts';

export interface EntrantInput {
  id?: string;
  baselineId?: BaselineId;
  code?: string;
  codePath?: string;
  kits?: readonly KitId[];
}

export interface MatchPairSpec {
  id?: string;
  ember: string;
  tide: string;
  seed: number;
  family?: MapFamily;
  halfTicks?: number;
  limit?: number;
  swapSides?: boolean;
  saveReplayPath?: string;
  recordFrames?: boolean;
}

export interface BatchSpec {
  mode?: 'batch' | 'check';
  entrants?: Record<string, EntrantInput>;
  matches?: MatchPairSpec[];
  sandboxOptions?: SandboxOptions;
  // Check mode fields
  code?: string;
  codePath?: string;
  kits?: readonly KitId[];
  seed?: number;
  family?: MapFamily;
  opponent?: string;
}

export interface MatchHighlight {
  beat: number;
  tick: number;
  type: string;
  team?: TeamId;
  actor?: number;
  target?: number;
  x?: number;
  z?: number;
  result?: string;
}

export interface MatchBatchResultItem {
  id: string;
  ember: string;
  tide: string;
  seed: number;
  family: MapFamily;
  score: [number, number];
  winner: TeamId | 'draw';
  emberPoints: number;
  tidePoints: number;
  faults: [number, number];
  illegalCommands: [number, number];
  verbTelemetry: VerbTelemetry;
  elapsedMs: number;
  replayPath: string | null;
  finalHash: string;
  highlights: MatchHighlight[];
}

export interface BatchRunOutput {
  ok: boolean;
  elapsedMs: number;
  matches: MatchBatchResultItem[];
}

export interface CheckModeOutput {
  ok: boolean;
  screenAllowed: boolean;
  screenReason: string | null;
  compileOk: boolean;
  compileError: string | null;
  securityViolation: boolean;
  codeHash: string;
  dryRunScore: [number, number] | null;
  faults: number;
  illegalCommands: number;
  elapsedMs: number;
  verbSummary: Record<string, number> | null;
}

export interface ResolvedEntrant {
  id: string;
  kits: KitId[];
  code: string;
}

export function resolveEntrant(
  id: string,
  entrantsMap?: Record<string, EntrantInput>
): ResolvedEntrant {
  const custom = entrantsMap?.[id];
  if (custom) {
    if (custom.baselineId) {
      const base = BASELINE_BY_ID[custom.baselineId];
      if (!base) throw new Error(`Unknown baselineId: ${custom.baselineId}`);
      return {
        id,
        kits: [...(custom.kits ?? base.kits)],
        code: custom.code ?? base.code,
      };
    }
    const code =
      typeof custom.code === 'string'
        ? custom.code
        : custom.codePath
          ? readFileSync(resolve(custom.codePath), 'utf8')
          : '';
    if (!code) {
      throw new Error(`Entrant '${id}' must provide 'code', 'codePath', or 'baselineId'`);
    }
    return {
      id,
      kits: custom.kits && custom.kits.length === 6 ? [...custom.kits] : [...DEFAULT_TEAM_KITS],
      code,
    };
  }

  const builtin = (BASELINE_BY_ID as Record<string, (typeof BASELINE_BY_ID)[BaselineId] | undefined>)[id];
  if (builtin) {
    return {
      id: builtin.id,
      kits: [...builtin.kits],
      code: builtin.code,
    };
  }

  throw new Error(`Unknown entrant '${id}' (not in entrants map or built-in baselines)`);
}

const HIGHLIGHT_TYPES = new Set([
  'capture',
  'steal',
  'catch',
  'intercept',
  'handoff',
  'throw',
  'bola',
  'smoke',
  'beacon_place',
  'beacon_smash',
  'place',
  'demo',
  'void_fall',
  'halftime',
  'return',
]);

export function extractHighlights(replay: ReplayRecord, maxItems = 40): MatchHighlight[] {
  const out: MatchHighlight[] = [];
  for (const frame of replay.frames) {
    for (const ev of frame.events) {
      if (HIGHLIGHT_TYPES.has(ev.type)) {
        out.push({
          beat: frame.beat,
          tick: ev.tick,
          type: ev.type,
          ...(ev.team !== undefined ? { team: ev.team } : {}),
          ...(ev.actor !== undefined ? { actor: ev.actor } : {}),
          ...(ev.target !== undefined ? { target: ev.target } : {}),
          ...(ev.x !== undefined ? { x: ev.x } : {}),
          ...(ev.z !== undefined ? { z: ev.z } : {}),
          ...(ev.result !== undefined ? { result: ev.result } : {}),
        });
        if (out.length >= maxItems) return out;
      }
    }
  }
  return out;
}

export function runCheckMode(spec: BatchSpec): CheckModeOutput {
  const t0 = performance.now();
  const code =
    typeof spec.code === 'string'
      ? spec.code
      : spec.codePath
        ? readFileSync(resolve(spec.codePath), 'utf8')
        : '';

  const screen = screenBotCode(code);
  if (!screen.allowed) {
    return {
      ok: false,
      screenAllowed: false,
      screenReason: screen.reason,
      compileOk: false,
      compileError: screen.reason,
      securityViolation: true,
      codeHash: '',
      dryRunScore: null,
      faults: 1,
      illegalCommands: 0,
      elapsedMs: Math.round(performance.now() - t0),
      verbSummary: null,
    };
  }

  const compiled = compileTeamBot(code, spec.sandboxOptions);
  if (!compiled.ok) {
    compiled.dispose();
    return {
      ok: false,
      screenAllowed: true,
      screenReason: null,
      compileOk: false,
      compileError: compiled.error,
      securityViolation: compiled.securityViolation,
      codeHash: compiled.codeHash,
      dryRunScore: null,
      faults: 1,
      illegalCommands: 0,
      elapsedMs: Math.round(performance.now() - t0),
      verbSummary: null,
    };
  }

  const opp = resolveEntrant(spec.opponent ?? 'rush_runners', spec.entrants);
  const oppBot = compileTeamBot(opp.code, spec.sandboxOptions);
  const kits: KitId[] =
    spec.kits && spec.kits.length === 6 ? [...spec.kits] : [...DEFAULT_TEAM_KITS];

  try {
    const replay = runMatch(
      spec.seed ?? 101,
      {
        family: spec.family ?? 'twin_bridges',
        kits: [kits, opp.kits],
      },
      compiled,
      oppBot,
      { recordFrames: false, sandboxOptions: spec.sandboxOptions }
    );

    const faults = replay.telemetry.faults[0];
    const illegalCommands = replay.telemetry.illegalCommands[0];
    const verbSummary: Record<string, number> = {
      captures: replay.telemetry.captures[0],
      steals: replay.telemetry.steals[0],
      tagsLanded: replay.telemetry.tagsLanded[0],
      throwsLaunched: replay.telemetry.throwsLaunched[0],
      throwsCaught: replay.telemetry.throwsCaught[0],
      handoffs: replay.telemetry.handoffs[0],
      beaconsPlaced: replay.telemetry.beaconsPlaced[0],
      smokesThrown: replay.telemetry.smokesThrown[0],
      bolasLanded: replay.telemetry.bolasLanded[0],
      planksPlaced: replay.telemetry.planksPlaced[0],
      planksDemoed: replay.telemetry.planksDemoed[0],
    };

    return {
      ok: faults === 0 && illegalCommands === 0,
      screenAllowed: true,
      screenReason: null,
      compileOk: true,
      compileError: null,
      securityViolation: false,
      codeHash: compiled.codeHash,
      dryRunScore: replay.finalScore,
      faults,
      illegalCommands,
      elapsedMs: Math.round(performance.now() - t0),
      verbSummary,
    };
  } finally {
    compiled.dispose();
    oppBot.dispose();
  }
}

export function runMatchBatch(spec: BatchSpec): BatchRunOutput {
  const batchStart = performance.now();
  const matches = spec.matches ?? [];
  const results: MatchBatchResultItem[] = [];

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    const t0 = performance.now();
    const emberEntrant = resolveEntrant(m.ember, spec.entrants);
    const tideEntrant = resolveEntrant(m.tide, spec.entrants);

    const emberBot = compileTeamBot(emberEntrant.code, spec.sandboxOptions);
    const tideBot = compileTeamBot(tideEntrant.code, spec.sandboxOptions);

    const needFrames = Boolean(m.saveReplayPath) || m.recordFrames !== false;
    const cfg: MatchConfig = {
      family: m.family ?? 'twin_bridges',
      kits: [emberEntrant.kits, tideEntrant.kits],
      ...(m.halfTicks !== undefined ? { halfTicks: m.halfTicks } : {}),
      ...(m.limit !== undefined ? { limit: m.limit } : {}),
      ...(m.swapSides !== undefined ? { swapSides: m.swapSides } : {}),
    };

    let replay: ReplayRecord;
    try {
      replay = runMatch(m.seed, cfg, emberBot, tideBot, {
        sandboxOptions: spec.sandboxOptions,
        recordFrames: needFrames,
      });
    } finally {
      emberBot.dispose();
      tideBot.dispose();
    }

    let savedPath: string | null = null;
    if (m.saveReplayPath) {
      const absPath = resolve(m.saveReplayPath);
      saveReplayGz(absPath, replay);
      savedPath = absPath;
    }

    const emberPoints = replay.winner === 0 ? 1 : replay.winner === 'draw' ? 0.5 : 0;
    const tidePoints = 1 - emberPoints;

    results.push({
      id: m.id ?? `match_${i + 1}`,
      ember: m.ember,
      tide: m.tide,
      seed: m.seed,
      family: replay.family,
      score: replay.finalScore,
      winner: replay.winner,
      emberPoints,
      tidePoints,
      faults: [replay.telemetry.faults[0], replay.telemetry.faults[1]],
      illegalCommands: [replay.telemetry.illegalCommands[0], replay.telemetry.illegalCommands[1]],
      verbTelemetry: replay.telemetry,
      elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
      replayPath: savedPath,
      finalHash: replay.finalHash,
      highlights: needFrames ? extractHighlights(replay, 40) : [],
    });
  }

  return {
    ok: true,
    elapsedMs: Math.round((performance.now() - batchStart) * 100) / 100,
    matches: results,
  };
}

/**
 * Runs a batch of matches in parallel across Node 22 worker_threads while preserving
 * exact deterministic input ordering.
 */
export async function runMatchBatchParallel(
  spec: BatchSpec,
  maxWorkers = Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2)))
): Promise<BatchRunOutput> {
  const matches = spec.matches ?? [];
  if (matches.length < 4 || maxWorkers <= 1) {
    return runMatchBatch(spec);
  }

  const batchStart = performance.now();
  const workerCount = Math.min(maxWorkers, matches.length);
  const buckets: Array<{ indices: number[]; matches: MatchPairSpec[] }> = Array.from(
    { length: workerCount },
    () => ({ indices: [], matches: [] })
  );

  for (let i = 0; i < matches.length; i++) {
    const b = buckets[i % workerCount]!;
    b.indices.push(i);
    b.matches.push(matches[i]!);
  }

  const workerUrl = new URL('./match-worker.ts', import.meta.url);
  const ordered = new Array<MatchBatchResultItem>(matches.length);

  await Promise.all(
    buckets.map(
      (bucket) =>
        new Promise<void>((res, rej) => {
          const workerSpec: BatchSpec = {
            mode: 'batch',
            entrants: spec.entrants,
            matches: bucket.matches,
            sandboxOptions: {
              timeoutMs: 120,
              ...(spec.sandboxOptions ?? {}),
            },
          };
          const w = new Worker(workerUrl, { workerData: workerSpec });
          let settled = false;
          w.on('message', (msg: BatchRunOutput) => {
            settled = true;
            for (let k = 0; k < bucket.indices.length; k++) {
              ordered[bucket.indices[k]!] = msg.matches[k]!;
            }
            res();
          });
          w.on('error', (err) => {
            if (!settled) {
              settled = true;
              rej(err);
            }
          });
          w.on('exit', (code) => {
            if (!settled && code !== 0) {
              settled = true;
              rej(new Error(`Match worker exited with code ${code}`));
            }
          });
        })
    )
  );

  return {
    ok: true,
    elapsedMs: Math.round((performance.now() - batchStart) * 100) / 100,
    matches: ordered,
  };
}

function parseCliArgs(argv: string[]): { specPath?: string; jsonStr?: string; outPath?: string; workers?: number } {
  const args: { specPath?: string; jsonStr?: string; outPath?: string; workers?: number } = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--spec' && argv[i + 1]) {
      args.specPath = argv[++i];
    } else if (a === '--json' && argv[i + 1]) {
      args.jsonStr = argv[++i];
    } else if (a === '--out' && argv[i + 1]) {
      args.outPath = argv[++i];
    } else if (a === '--workers' && argv[i + 1]) {
      args.workers = Number(argv[++i]);
    }
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  let rawText = '';
  if (args.specPath) {
    rawText = readFileSync(resolve(args.specPath), 'utf8');
  } else if (args.jsonStr) {
    rawText = args.jsonStr;
  } else {
    rawText = readFileSync(0, 'utf8');
  }

  const spec = JSON.parse(rawText) as BatchSpec;
  const output =
    spec.mode === 'check'
      ? runCheckMode(spec)
      : await runMatchBatchParallel(spec, args.workers);
  const formatted = JSON.stringify(output, null, 2);

  if (args.outPath) {
    const target = resolve(args.outPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, formatted + '\n', 'utf8');
  } else {
    process.stdout.write(formatted + '\n');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    process.stderr.write(
      JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }) + '\n'
    );
    process.exit(1);
  });
}
