import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MAP_FAMILIES, type MapFamily } from '../../ctf-engine/src/index.ts';
import { BASELINES, BASELINE_IDS, type BaselineId } from './baselines.ts';
import { runMatchBatchParallel, type MatchPairSpec } from './match-batch.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const EVAL_ROOT = resolve(__dirname, '..');
const REPO_ROOT = resolve(EVAL_ROOT, '../..');
const AR_HARNESS_PATH = resolve(REPO_ROOT, 'packages/ar-harness');

export interface VerbTotals {
  matches: number;
  wins: number;
  draws: number;
  losses: number;
  points: number;
  goalsFor: number;
  goalsAgainst: number;
  captures: number;
  steals: number;
  returns: number;
  tagsLanded: number;
  handoffs: number;
  throwsLaunched: number;
  throwsCaught: number;
  throwsIntercepted: number;
  beaconsPlaced: number;
  beaconsSmashed: number;
  smokesThrown: number;
  bolasLanded: number;
  planksPlaced: number;
  planksDemoed: number;
  dirtDug: number;
  radioSent: number;
  faults: number;
  illegalCommands: number;
}

export interface LadderSweepRow {
  id: BaselineId;
  name: string;
  tier: number;
  elo: number;
  winRatePct: number;
  ciLowPct: number;
  ciHighPct: number;
  wins: number;
  draws: number;
  losses: number;
  avgGoalsFor: number;
  avgGoalsAgainst: number;
  verbs: VerbTotals;
}

export interface LadderSweepReport {
  seeds: number[];
  families: MapFamily[];
  totalMatches: number;
  drawRate: number;
  top4Matches: number;
  top4DrawRate: number;
  top4GoalsPerMatch: number;
  top4Matrix: Record<string, Record<string, { wins: number; draws: number; losses: number; gf: number; ga: number }>>;
  totalFaults: number;
  elapsedMs: number;
  leaderboard: LadderSweepRow[];
  aggregateVerbs: Record<string, number>;
  sampleReplays: string[];
}

function emptyVerbTotals(): VerbTotals {
  return {
    matches: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    points: 0,
    goalsFor: 0,
    goalsAgainst: 0,
    captures: 0,
    steals: 0,
    returns: 0,
    tagsLanded: 0,
    handoffs: 0,
    throwsLaunched: 0,
    throwsCaught: 0,
    throwsIntercepted: 0,
    beaconsPlaced: 0,
    beaconsSmashed: 0,
    smokesThrown: 0,
    bolasLanded: 0,
    planksPlaced: 0,
    planksDemoed: 0,
    dirtDug: 0,
    radioSent: 0,
    faults: 0,
    illegalCommands: 0,
  };
}

function computeStatsViaArHarness(payload: {
  results: Array<{ a: string; b: string; a_points: number; games: number }>;
  anchors: string[];
  unitScoresByEntrant: Record<string, Record<string, number[]>>;
}): {
  elos: Record<string, number>;
  cis: Record<string, { mean: number; ci_low: number; ci_high: number }>;
} {
  const pyCode = `
import json, sys
from ar_harness.tournament import fit_bradley_terry, cluster_bootstrap_ci

data = json.loads(sys.stdin.read())
elos = fit_bradley_terry(data["results"], anchors=data["anchors"])
cis = {}
for entrant, units in data["unitScoresByEntrant"].items():
    cis[entrant] = cluster_bootstrap_ci(units, n_boot=2000, seed=42)
print(json.dumps({"elos": elos, "cis": cis}))
`;
  const env = {
    ...process.env,
    PYTHONPATH: process.env.PYTHONPATH
      ? `${AR_HARNESS_PATH}:${process.env.PYTHONPATH}`
      : AR_HARNESS_PATH,
  };
  const stdout = execFileSync('python3', ['-c', pyCode], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env,
  });
  return JSON.parse(stdout) as {
    elos: Record<string, number>;
    cis: Record<string, { mean: number; ci_low: number; ci_high: number }>;
  };
}

export async function runLadderSweep(options: {
  seedCount?: number;
  seedStart?: number;
  saveSampleReplays?: boolean;
  sampleDir?: string;
} = {}): Promise<LadderSweepReport> {
  const seedCount = options.seedCount ?? 16;
  const seedStart = options.seedStart ?? 1001;
  const saveSampleReplays = options.saveSampleReplays !== false;
  const sampleDir = options.sampleDir ?? resolve(EVAL_ROOT, 'sample-replays');

  const seeds: number[] = [];
  for (let i = 0; i < seedCount; i++) {
    seeds.push(seedStart + i * 17);
  }

  const matches: MatchPairSpec[] = [];
  let matchIdx = 0;
  for (let si = 0; si < seeds.length; si++) {
    const seed = seeds[si]!;
    const family = MAP_FAMILIES[si % MAP_FAMILIES.length]!;
    for (let i = 0; i < BASELINE_IDS.length; i++) {
      for (let j = i + 1; j < BASELINE_IDS.length; j++) {
        const a = BASELINE_IDS[i]!;
        const b = BASELINE_IDS[j]!;
        // Paired seat assignment: A as Ember vs B as Tide, and B as Ember vs A as Tide
        matches.push({
          id: `rr_${++matchIdx}`,
          ember: a,
          tide: b,
          seed,
          family,
          recordFrames: false,
        });
        matches.push({
          id: `rr_${++matchIdx}`,
          ember: b,
          tide: a,
          seed,
          family,
          recordFrames: false,
        });
      }
    }
  }

  const batchOut = await runMatchBatchParallel({ matches });

  const perEntrant: Record<BaselineId, VerbTotals> = Object.fromEntries(
    BASELINE_IDS.map((id) => [id, emptyVerbTotals()])
  ) as Record<BaselineId, VerbTotals>;

  const unitScoresByEntrant: Record<string, Record<string, number[]>> = {};
  for (const id of BASELINE_IDS) {
    unitScoresByEntrant[id] = {};
  }

  const pairAgg = new Map<string, { a: string; b: string; a_points: number; games: number }>();
  let totalDraws = 0;
  let totalFaults = 0;
  const TOP4 = new Set<BaselineId>([
    'fortress_turtle',
    'engineer_bridge',
    'relay_pass',
    'adaptive_tactician',
  ]);
  let top4Matches = 0;
  let top4Draws = 0;
  let top4TotalGoals = 0;
  const top4Matrix: Record<
    string,
    Record<string, { wins: number; draws: number; losses: number; gf: number; ga: number }>
  > = {};
  for (const a of TOP4) {
    top4Matrix[a] = {};
    for (const b of TOP4) {
      if (a !== b) top4Matrix[a]![b] = { wins: 0, draws: 0, losses: 0, gf: 0, ga: 0 };
    }
  }

  for (const m of batchOut.matches) {
    const eId = m.ember as BaselineId;
    const tId = m.tide as BaselineId;
    const eStats = perEntrant[eId];
    const tStats = perEntrant[tId];

    eStats.matches++;
    tStats.matches++;
    eStats.points += m.emberPoints;
    tStats.points += m.tidePoints;
    eStats.goalsFor += m.score[0];
    eStats.goalsAgainst += m.score[1];
    tStats.goalsFor += m.score[1];
    tStats.goalsAgainst += m.score[0];

    if (m.winner === 0) {
      eStats.wins++;
      tStats.losses++;
    } else if (m.winner === 1) {
      tStats.wins++;
      eStats.losses++;
    } else {
      eStats.draws++;
      tStats.draws++;
      totalDraws++;
    }

    if (TOP4.has(eId) && TOP4.has(tId)) {
      top4Matches++;
      top4TotalGoals += m.score[0] + m.score[1];
      if (m.winner === 'draw') top4Draws++;
      const em = top4Matrix[eId]![tId]!;
      const tm = top4Matrix[tId]![eId]!;
      em.gf += m.score[0];
      em.ga += m.score[1];
      tm.gf += m.score[1];
      tm.ga += m.score[0];
      if (m.winner === 0) {
        em.wins++;
        tm.losses++;
      } else if (m.winner === 1) {
        em.losses++;
        tm.wins++;
      } else {
        em.draws++;
        tm.draws++;
      }
    }

    const vt = m.verbTelemetry;
    const addTelemetry = (dst: VerbTotals, idx: 0 | 1) => {
      dst.captures += vt.captures[idx];
      dst.steals += vt.steals[idx];
      dst.returns += vt.returns[idx];
      dst.tagsLanded += vt.tagsLanded[idx];
      dst.handoffs += vt.handoffs[idx];
      dst.throwsLaunched += vt.throwsLaunched[idx];
      dst.throwsCaught += vt.throwsCaught[idx];
      dst.throwsIntercepted += vt.throwsIntercepted[idx];
      dst.beaconsPlaced += vt.beaconsPlaced[idx];
      dst.beaconsSmashed += vt.beaconsSmashed[idx];
      dst.smokesThrown += vt.smokesThrown[idx];
      dst.bolasLanded += vt.bolasLanded[idx];
      dst.planksPlaced += vt.planksPlaced[idx];
      dst.planksDemoed += vt.planksDemoed[idx];
      dst.dirtDug += vt.dirtDug[idx];
      dst.radioSent += vt.radioSent[idx];
      dst.faults += vt.faults[idx];
      dst.illegalCommands += vt.illegalCommands[idx];
    };
    addTelemetry(eStats, 0);
    addTelemetry(tStats, 1);
    totalFaults += vt.faults[0] + vt.faults[1];

    const seedKey = `${m.family}:${m.seed}`;
    (unitScoresByEntrant[eId]![seedKey] ??= []).push(m.emberPoints * 100);
    (unitScoresByEntrant[tId]![seedKey] ??= []).push(m.tidePoints * 100);

    const [a, b] = eId < tId ? [eId, tId] : [tId, eId];
    const key = `${a}__${b}`;
    const entry = pairAgg.get(key) ?? { a, b, a_points: 0, games: 0 };
    entry.a_points += eId === a ? m.emberPoints : m.tidePoints;
    entry.games += 1;
    pairAgg.set(key, entry);
  }

  const bt = computeStatsViaArHarness({
    results: Array.from(pairAgg.values()),
    anchors: ['fortress_turtle'],
    unitScoresByEntrant,
  });

  const leaderboard: LadderSweepRow[] = BASELINES.map((b) => {
    const v = perEntrant[b.id];
    const ci = bt.cis[b.id]!;
    return {
      id: b.id,
      name: b.name,
      tier: b.tier,
      elo: Math.round((bt.elos[b.id] ?? 0) * 10) / 10,
      winRatePct: Math.round(ci.mean * 10) / 10,
      ciLowPct: Math.round(ci.ci_low * 10) / 10,
      ciHighPct: Math.round(ci.ci_high * 10) / 10,
      wins: v.wins,
      draws: v.draws,
      losses: v.losses,
      avgGoalsFor: Math.round((v.goalsFor / Math.max(1, v.matches)) * 100) / 100,
      avgGoalsAgainst: Math.round((v.goalsAgainst / Math.max(1, v.matches)) * 100) / 100,
      verbs: v,
    };
  }).sort((a, b) => b.elo - a.elo);

  const aggregateVerbs: Record<string, number> = {
    captures: 0,
    steals: 0,
    returns: 0,
    tagsLanded: 0,
    handoffs: 0,
    throwsLaunched: 0,
    throwsCaught: 0,
    throwsIntercepted: 0,
    beaconsPlaced: 0,
    beaconsSmashed: 0,
    smokesThrown: 0,
    bolasLanded: 0,
    planksPlaced: 0,
    planksDemoed: 0,
    dirtDug: 0,
    radioSent: 0,
  };
  for (const id of BASELINE_IDS) {
    const v = perEntrant[id];
    for (const key of Object.keys(aggregateVerbs)) {
      aggregateVerbs[key]! += (v as unknown as Record<string, number>)[key] ?? 0;
    }
  }

  // Save 4 rich sample .json.gz replays covering all 3 map families and top showcase matchups
  const sampleReplays: string[] = [];
  if (saveSampleReplays) {
    mkdirSync(sampleDir, { recursive: true });
    const showcaseSpecs: MatchPairSpec[] = [
      {
        id: 'sample_tactician_vs_relay_twin_bridges',
        ember: 'adaptive_tactician',
        tide: 'relay_pass',
        seed: 202601,
        family: 'twin_bridges',
        saveReplayPath: resolve(sampleDir, 'tactician-vs-relay-twin-bridges.json.gz'),
        recordFrames: true,
      },
      {
        id: 'sample_relay_vs_engineer_high_ridge',
        ember: 'relay_pass',
        tide: 'engineer_bridge',
        seed: 202602,
        family: 'high_ridge',
        saveReplayPath: resolve(sampleDir, 'relay-vs-engineer-high-ridge.json.gz'),
        recordFrames: true,
      },
      {
        id: 'sample_tactician_vs_fortress_split_islands',
        ember: 'adaptive_tactician',
        tide: 'fortress_turtle',
        seed: 202603,
        family: 'split_islands',
        saveReplayPath: resolve(sampleDir, 'tactician-vs-fortress-split-islands.json.gz'),
        recordFrames: true,
      },
      {
        id: 'sample_engineer_vs_rush_twin_bridges',
        ember: 'engineer_bridge',
        tide: 'rush_runners',
        seed: 202604,
        family: 'twin_bridges',
        saveReplayPath: resolve(sampleDir, 'engineer-vs-rush-twin-bridges.json.gz'),
        recordFrames: true,
      },
    ];
    const showcaseOut = await runMatchBatchParallel({ matches: showcaseSpecs });
    for (const item of showcaseOut.matches) {
      if (item.replayPath) sampleReplays.push(item.replayPath);
    }
  }

  return {
    seeds,
    families: [...MAP_FAMILIES],
    totalMatches: batchOut.matches.length,
    drawRate: Math.round((totalDraws / Math.max(1, batchOut.matches.length)) * 1000) / 1000,
    top4Matches,
    top4DrawRate: Math.round((top4Draws / Math.max(1, top4Matches)) * 1000) / 1000,
    top4GoalsPerMatch: Math.round((top4TotalGoals / Math.max(1, top4Matches)) * 100) / 100,
    top4Matrix,
    totalFaults,
    elapsedMs: batchOut.elapsedMs,
    leaderboard,
    aggregateVerbs,
    sampleReplays,
  };
}

function formatTable(report: LadderSweepReport): string {
  const lines: string[] = [];
  lines.push(
    `\n=== Banner Run v2 — 6-Rung Ladder Sweep (${report.totalMatches} matches, ${report.seeds.length} seeds, drawRate=${(report.drawRate * 100).toFixed(1)}%, top4DrawRate=${(report.top4DrawRate * 100).toFixed(1)}%, top4Goals/Match=${report.top4GoalsPerMatch.toFixed(2)}, faults=${report.totalFaults}, ${report.elapsedMs}ms) ===\n`
  );
  lines.push(
    'Rank | Entrant             | Tier |    Elo | Win% [95% CI]          | W-D-L     | GF/GA      | Caps | Tags | Throw(C) | Pass | Plk | Demo | Bcn | Smk | Bola'
  );
  lines.push('-'.repeat(156));
  report.leaderboard.forEach((row, idx) => {
    const v = row.verbs;
    const ciStr = `${row.winRatePct.toFixed(1)}% [${row.ciLowPct.toFixed(1)}, ${row.ciHighPct.toFixed(1)}]`;
    const wdl = `${v.wins}-${v.draws}-${v.losses}`;
    const gfga = `${row.avgGoalsFor.toFixed(2)}/${row.avgGoalsAgainst.toFixed(2)}`;
    const thr = `${v.throwsLaunched}(${v.throwsCaught})`;
    lines.push(
      `${String(idx + 1).padStart(4)} | ${row.id.padEnd(19)} | ${String(row.tier).padStart(4)} | ${row.elo
        .toFixed(1)
        .padStart(6)} | ${ciStr.padEnd(22)} | ${wdl.padEnd(9)} | ${gfga.padEnd(10)} | ${String(
        v.captures
      ).padStart(4)} | ${String(v.tagsLanded).padStart(4)} | ${thr.padStart(8)} | ${String(
        v.handoffs
      ).padStart(4)} | ${String(v.planksPlaced).padStart(3)} | ${String(v.planksDemoed).padStart(
        4
      )} | ${String(v.beaconsPlaced).padStart(3)} | ${String(v.smokesThrown).padStart(3)} | ${String(
        v.bolasLanded
      ).padStart(4)}`
    );
  });
  lines.push('\nAggregate Verb Utilization across all matches:');
  lines.push(JSON.stringify(report.aggregateVerbs, null, 2));
  if (report.sampleReplays.length > 0) {
    lines.push('\nSaved Sample Replays:');
    for (const p of report.sampleReplays) lines.push(`  - ${p}`);
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let seedCount = 16;
  let outPath: string | null = resolve(EVAL_ROOT, 'sample-replays/ladder-report.json');
  let saveReplays = true;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--seeds' && argv[i + 1]) {
      seedCount = Math.max(1, Number(argv[++i]));
    } else if (a === '--out' && argv[i + 1]) {
      outPath = resolve(argv[++i]!);
    } else if (a === '--no-replays') {
      saveReplays = false;
    }
  }

  const report = await runLadderSweep({ seedCount, saveSampleReplays: saveReplays });
  process.stdout.write(formatTable(report) + '\n');
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
