#!/usr/bin/env node
import { createMatch } from './engine.ts';
import { assertZeroLeakTeamObservation, observeTeam } from './fog.ts';
import { checkInvariants } from './invariants.ts';
import { generateMap, verifyMapConnectivity, verifyMapSymmetry } from './map-gen.ts';
import { openMinecraftProjection } from './mc-bridge.ts';
import { runMatch, saveReplayGz } from './replay.ts';
import { DEFAULT_TEAM_BOT_CODE, compileTeamBot } from './sandbox.ts';
import { MAP_FAMILIES, type MapFamily } from './types.ts';

function parseArgs(argv: string[]): { cmd: string; flags: Record<string, string | boolean> } {
  const cmd = argv[0] ?? 'help';
  const flags: Record<string, string | boolean> = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    }
  }
  return { cmd, flags };
}

function runVerify(seeds: number): void {
  const t0 = performance.now();
  let mapsChecked = 0;
  let obsAudited = 0;

  for (let seed = 1; seed <= seeds; seed++) {
    for (const family of MAP_FAMILIES) {
      const tiles = generateMap(seed, family);
      const sym = verifyMapSymmetry(tiles);
      if (!sym.ok) {
        throw new Error(`Symmetry failed seed=${seed} family=${family}: ${sym.error}`);
      }
      const conn = verifyMapConnectivity(tiles, family);
      if (!conn.ok) {
        throw new Error(`Connectivity failed seed=${seed} family=${family}: ${conn.error}`);
      }
      mapsChecked++;

      if (seed <= 8) {
        const state = createMatch(seed, { family });
        const inv = checkInvariants(state);
        if (!inv.ok) {
          throw new Error(`Invariants failed seed=${seed} family=${family}: ${inv.violations.join('; ')}`);
        }
        assertZeroLeakTeamObservation(state, 0, observeTeam(state, 0));
        assertZeroLeakTeamObservation(state, 1, observeTeam(state, 1));
        obsAudited += 2;
      }
    }
  }

  // Determinism check: run two identical sandboxed matches and compare finalHash
  const r1 = runMatch(42, { family: 'twin_bridges' }, DEFAULT_TEAM_BOT_CODE, DEFAULT_TEAM_BOT_CODE);
  const r2 = runMatch(42, { family: 'twin_bridges' }, DEFAULT_TEAM_BOT_CODE, DEFAULT_TEAM_BOT_CODE);
  if (r1.finalHash !== r2.finalHash) {
    throw new Error(`Determinism check failed: ${r1.finalHash} !== ${r2.finalHash}`);
  }

  const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
  console.log(
    JSON.stringify(
      {
        status: 'ok',
        seeds,
        mapsChecked,
        obsAudited,
        determinismHash: r1.finalHash,
        elapsedMs,
      },
      null,
      2
    )
  );
}

function runBench(matches: number): void {
  const botA = compileTeamBot(DEFAULT_TEAM_BOT_CODE);
  const botB = compileTeamBot(DEFAULT_TEAM_BOT_CODE);
  if (!botA.ok || !botB.ok) {
    throw new Error(`Failed to compile baseline bots: ${botA.error ?? botB.error}`);
  }

  // Warmup 1 match
  runMatch(0, { family: 'twin_bridges' }, botA, botB, { recordFrames: false });

  const t0 = performance.now();
  let totalTicks = 0;
  const hashes: string[] = [];
  for (let i = 0; i < matches; i++) {
    const family = MAP_FAMILIES[i % MAP_FAMILIES.length]!;
    const rec = runMatch(i + 1, { family }, botA, botB, { recordFrames: false });
    totalTicks += rec.config.limit;
    hashes.push(rec.finalHash);
  }
  const elapsedMs = performance.now() - t0;
  const ticksPerSec = Math.round((totalTicks / elapsedMs) * 1000);

  botA.dispose();
  botB.dispose();

  console.log(
    JSON.stringify(
      {
        status: 'ok',
        runtime: typeof (globalThis as any).Bun !== 'undefined' ? 'bun' : 'node',
        matches,
        totalTicks,
        elapsedMs: Math.round(elapsedMs * 100) / 100,
        ticksPerSec,
        sampleHash: hashes[0],
      },
      null,
      2
    )
  );
}

async function runSingle(
  seed: number,
  family: MapFamily,
  outPath: string | null,
  useMinecraft: boolean
): Promise<void> {
  const initState = createMatch(seed, { family });
  const mc = useMinecraft ? await openMinecraftProjection(initState, { port: 0 }) : null;

  try {
    const replay = runMatch(
      seed,
      { family },
      DEFAULT_TEAM_BOT_CODE,
      DEFAULT_TEAM_BOT_CODE,
      {
        onBeat: mc ? (state) => mc.project(state) : undefined,
      }
    );

    if (outPath) {
      saveReplayGz(outPath, replay);
    }

    console.log(
      JSON.stringify(
        {
          status: 'ok',
          seed,
          family,
          finalScore: replay.finalScore,
          winner: replay.winner,
          finalHash: replay.finalHash,
          frames: replay.frames.length,
          outPath,
          minecraft: mc ? mc.stats() : null,
        },
        null,
        2
      )
    );
  } finally {
    if (mc) {
      await mc.close();
    }
  }
}

async function main(): Promise<void> {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  if (cmd === 'verify') {
    const seeds = Math.max(1, Number(flags.seeds ?? 128));
    runVerify(seeds);
  } else if (cmd === 'bench') {
    const matches = Math.max(1, Number(flags.matches ?? 20));
    runBench(matches);
  } else if (cmd === 'run') {
    const seed = Number(flags.seed ?? 1);
    const family = (typeof flags.family === 'string' ? flags.family : 'twin_bridges') as MapFamily;
    const outPath = typeof flags.out === 'string' ? flags.out : null;
    const useMinecraft = Boolean(flags.minecraft);
    await runSingle(seed, family, outPath, useMinecraft);
  } else {
    console.log('Usage: cli.ts <verify --seeds 128 | bench --matches 20 | run --seed 1 --family twin_bridges [--out file.json.gz] [--minecraft]>');
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
