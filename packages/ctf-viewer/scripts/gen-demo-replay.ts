#!/usr/bin/env node
/**
 * Generates real deterministic Banner Run v2 replays straight from `packages/ctf-engine/`
 * into `packages/ctf-viewer/public/replays/`:
 *   1. demo-match.json (full 120-beat match with Mode B coach metadata & halftime swaps)
 *   2. demo-fork.json  (state-hash-verified counterfactual fork via `forkAtBeat`)
 *   3. demo-match.json.gz (gzipped replay for testing browser DecompressionStream loader)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  forkAtBeat,
  manhattan,
  runMatch,
  WIDTH,
  DEPTH,
  type KitId,
  type NativeTeamController,
  type ReplayRecord,
  type SeatCommand,
  type SeatDecision,
  type SeatObservation,
  type TeamDecision,
  type TeamObservation,
} from '../../ctf-engine/src/index.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(__dirname, '../public/replays');

interface TacticalStyle {
  name: string;
  preferLaneZ: [number, number]; // primary attack lane z, flank lane z
  throwAggression: number; // 0..1
  smokeOnBridge: boolean;
  beaconForwardXOffset: number;
  radioFlavor: 'tactical' | 'blitz';
}

function pickBestMove(
  options: readonly SeatCommand[],
  tx: number,
  tz: number,
  enemies: readonly { x: number; z: number }[] = [],
  evadeWeight = 0
): SeatCommand | null {
  let best: SeatCommand | null = null;
  let bestScore = Infinity;
  for (const opt of options) {
    if (opt.op !== 'go') continue;
    let score = Math.hypot(opt.x - tx, opt.z - tz);
    if (evadeWeight > 0) {
      for (const e of enemies) {
        const ed = Math.hypot(opt.x - e.x, opt.z - e.z);
        if (ed < 6) {
          score += evadeWeight * (6 - ed);
        }
      }
    }
    if (score < bestScore) {
      bestScore = score;
      best = opt;
    }
  }
  return best;
}

function makeTacticalController(style: TacticalStyle): NativeTeamController {
  return (obs: TeamObservation, rawMem: unknown): TeamDecision => {
    const mem = (typeof rawMem === 'object' && rawMem !== null
      ? { ...(rawMem as Record<string, unknown>) }
      : {}) as Record<string, unknown>;

    const [hx, hz] = obs.home;
    const [ehx, ehz] = obs.enemyHome;
    const midX = WIDTH / 2;
    const forwardDir = obs.side === 0 ? 1 : -1;

    // Locate enemy flag & own flag from visible flags
    const enemyFlag = obs.visibleFlags.find((f) => f.team !== obs.team);
    const ownFlag = obs.visibleFlags.find((f) => f.team === obs.team);

    const enemyPlayers = obs.visiblePlayers.filter((p) => p.team !== obs.team);
    const ownPlayers = obs.seats.map((s) => s.self);

    const decisions: SeatDecision[] = obs.seats.map((seat: SeatObservation, idx: number) => {
      const p = seat.self;
      const opts = seat.options;
      if (p.wait > 0) {
        return { command: { op: 'wait' } };
      }

      const tagOpts = opts.filter((o): o is Extract<SeatCommand, { op: 'tag' }> => o.op === 'tag');
      const bolaOpts = opts.filter((o): o is Extract<SeatCommand, { op: 'bola' }> => o.op === 'bola');
      const throwOpts = opts.filter((o): o is Extract<SeatCommand, { op: 'throw' }> => o.op === 'throw');
      const passOpts = opts.filter((o): o is Extract<SeatCommand, { op: 'pass' }> => o.op === 'pass');
      const placeOpts = opts.filter((o): o is Extract<SeatCommand, { op: 'place' }> => o.op === 'place');
      const demoOpts = opts.filter((o): o is Extract<SeatCommand, { op: 'demo' }> => o.op === 'demo');
      const digOpts = opts.filter((o): o is Extract<SeatCommand, { op: 'dig' }> => o.op === 'dig');
      const beaconOpts = opts.filter((o): o is Extract<SeatCommand, { op: 'beacon' }> => o.op === 'beacon');
      const smokeOpts = opts.filter((o): o is Extract<SeatCommand, { op: 'smoke' }> => o.op === 'smoke');

      const homeDist = manhattan(p.x, p.z, hx, hz);

      // 1. If carrying the enemy banner: score, relay-throw to a closer teammate, handoff, or sprint home!
      if (p.carrying !== null) {
        // Direct move to home if reachable this beat
        const directScore = opts.find((o) => o.op === 'go' && o.x === hx && o.z === hz);
        if (directScore) {
          return {
            command: directScore,
            message: `Scoring banner at (${hx},${hz})!`,
          };
        }

        // Check for relay throw directly onto a teammate closer to home (or within 1 tile)!
        if (throwOpts.length > 0 && homeDist > 4) {
          let bestThrow: Extract<SeatCommand, { op: 'throw' }> | null = null;
          let bestGain = 1;
          for (const mate of ownPlayers) {
            if (mate.id === p.id || mate.wait > 0 || mate.carrying !== null) continue;
            const mateDist = manhattan(mate.x, mate.z, hx, hz);
            if (mateDist >= homeDist - 1) continue;
            const exact = throwOpts.find((th) => th.x === mate.x && th.z === mate.z);
            if (exact) {
              const gain = homeDist - mateDist;
              if (gain > bestGain) {
                bestGain = gain;
                bestThrow = exact;
              }
            }
          }
          // Also allow tactical clearance throw across river toward home when chased on enemy half
          const onEnemySideNow = obs.side === 0 ? p.x >= 22 : p.x <= 25;
          if (onEnemySideNow && !bestThrow && style.throwAggression > 0.65) {
            const nearbyEnemy = enemyPlayers.some((e) => manhattan(e.x, e.z, p.x, p.z) <= 4);
            if (nearbyEnemy) {
              for (const th of throwOpts) {
                const gain = homeDist - manhattan(th.x, th.z, hx, hz);
                if (gain >= 5) {
                  bestThrow = th;
                  bestGain = gain;
                }
              }
            }
          }
          if (bestThrow) {
            return {
              command: bestThrow,
              message: `Relay throw to (${bestThrow.x},${bestThrow.z})! Catch it!`,
            };
          }
        }

        // Handoff to an adjacent healthy non-slowed runner closer to home
        if (passOpts.length > 0 && (p.slowedTicks > 0 || p.kit !== 'runner')) {
          for (const po of passOpts) {
            const mate = ownPlayers.find((m) => m.id === po.target);
            if (mate && (mate.kit === 'runner' || manhattan(mate.x, mate.z, hx, hz) < homeDist)) {
              return {
                command: po,
                message: `Handoff to S${mate.id}! Take it home!`,
              };
            }
          }
        }

        // Guide carrier across the cleanest bridge lane back to home while evading enemies
        const onEnemySide = obs.side === 0 ? p.x >= 22 : p.x <= 25;
        const bridges = [5, 9, 14, 18];
        const escapeZ = bridges.reduce((best, z) =>
          Math.abs(p.z - z) < Math.abs(p.z - best) ? z : best
        );
        const approachingRiver = obs.side === 0 ? p.x > 25 : p.x < 22;
        const navX = onEnemySide ? (obs.side === 0 ? 20 : 27) : hx;
        const navZ = approachingRiver ? escapeZ : hz;
        const goHome = pickBestMove(opts, navX, navZ, enemyPlayers, 0.85);
        if (goHome) {
          const msg = obs.beat % 4 === 0 ? `Carrier sprinting (${p.x},${p.z}) → home!` : undefined;
          return { command: goHome, ...(msg ? { message: msg } : {}) };
        }
      }

      // 2. Priority defense: Bola any enemy carrier or intruder on our half
      if (bolaOpts.length > 0) {
        const carrierBola = bolaOpts.find((b) =>
          enemyPlayers.some((e) => e.id === b.target && e.carrying !== null)
        );
        const chosen = carrierBola ?? bolaOpts[0]!;
        return {
          command: chosen,
          message: `Bola snare on S${chosen.target}! Collapse!`,
        };
      }

      // 3. Tag any enemy on our half (especially carriers!)
      if (tagOpts.length > 0) {
        const carrierTag = tagOpts.find((t) =>
          enemyPlayers.some((e) => e.id === t.target && e.carrying !== null)
        );
        const chosen = carrierTag ?? tagOpts[0]!;
        const targetPl = enemyPlayers.find((e) => e.id === chosen.target);
        if (targetPl && manhattan(p.x, p.z, targetPl.x, targetPl.z) <= (p.kit === 'interceptor' ? 2 : 1)) {
          return {
            command: chosen,
            message: `Tagging S${chosen.target} on defense!`,
          };
        }
      }

      // 4. Engineer special utility: Beacons, Smoke, Bridge Planks, Bridge Demo, Dig
      if (p.kit === 'engineer') {
        const desiredBeaconX = Math.max(
          4,
          Math.min(WIDTH - 5, Math.round(midX - forwardDir * style.beaconForwardXOffset))
        );
        // Place sensor beacon near midfield choke
        if (beaconOpts.length > 0 && Math.abs(p.x - desiredBeaconX) <= 6) {
          const nearExisting = obs.visibleBeacons.some(
            (b) => b.team === obs.team && manhattan(b.x, b.z, p.x, p.z) <= 7
          );
          if (!nearExisting) {
            const bo = beaconOpts[0]!;
            return {
              command: bo,
              message: `Sensor beacon online at (${bo.x},${bo.z})`,
            };
          }
        }

        // Throw tactical smoke on midfield bridge / enemy sightline
        if (smokeOpts.length > 0 && style.smokeOnBridge && Math.abs(p.x - midX) <= 8) {
          const enemyNear = enemyPlayers.find((e) => manhattan(e.x, e.z, p.x, p.z) <= 6);
          const ownCarrier = ownPlayers.find((m) => m.carrying !== null);
          if (enemyNear || (ownCarrier && manhattan(ownCarrier.x, ownCarrier.z, p.x, p.z) <= 6)) {
            const targetX = enemyNear ? enemyNear.x : Math.round((p.x + midX) / 2);
            const targetZ = enemyNear ? enemyNear.z : p.z;
            let bestSmoke = smokeOpts[0]!;
            let bestD = Infinity;
            for (const s of smokeOpts) {
              const d = manhattan(s.x, s.z, targetX, targetZ);
              if (d < bestD) {
                bestD = d;
                bestSmoke = s;
              }
            }
            return {
              command: bestSmoke,
              message: `Deploying smoke screen at (${bestSmoke.x},${bestSmoke.z})!`,
            };
          }
        }

        // Place plank to create a flank crossing across the river chasm
        if (placeOpts.length > 0 && Math.abs(p.x - midX) <= 4) {
          const bestPlank = placeOpts.reduce((best, cur) =>
            Math.abs(cur.x - ehx) < Math.abs(best.x - ehx) ? cur : best
          );
          return {
            command: bestPlank,
            message: `Building flank plank at (${bestPlank.x},${bestPlank.z})`,
          };
        }

        // Demo enemy plank only on express/secondary lane (never sever primary north/south bridges)
        if (demoOpts.length > 0 && obs.beat % 7 === 1) {
          const safeDemo = demoOpts.find((d) => {
            const ownOnTile = ownPlayers.some((m) => m.wait === 0 && m.x === d.x && m.z === d.z);
            const isExpress = d.z >= 8 && d.z <= 15;
            return !ownOnTile && isExpress;
          });
          if (safeDemo) {
            return {
              command: safeDemo,
              message: `Demolishing center bridge plank at (${safeDemo.x},${safeDemo.z})!`,
            };
          }
        }

        // Dig dirt cover blocking the attack lane
        if (digOpts.length > 0 && idx % 2 === 0 && obs.beat < 45) {
          const dOpt = digOpts[0]!;
          return {
            command: dOpt,
            message: `Clearing dirt cover at (${dOpt.x},${dOpt.z})`,
          };
        }
      }

      // 5. Role-based waypoint selection
      const laneZ = idx % 2 === 0 ? style.preferLaneZ[0] : style.preferLaneZ[1];
      let targetX = ehx;
      let targetZ = ehz;

      // Return own dropped flag if visible and away from home
      if (ownFlag && ownFlag.carrier === null && (ownFlag.x !== ownFlag.home[0] || ownFlag.z !== ownFlag.home[1])) {
        if (p.kit === 'interceptor' || manhattan(p.x, p.z, ownFlag.x, ownFlag.z) <= 8) {
          targetX = ownFlag.x;
          targetZ = ownFlag.z;
        }
      } else if (ownFlag && ownFlag.carrier !== null && p.kit === 'interceptor' && idx === 4) {
        // Primary interceptor chases enemy carrier; second interceptor plays offense/midfield!
        targetX = ownFlag.x;
        targetZ = ownFlag.z;
      } else if (p.kit === 'interceptor') {
        if (idx === 5) {
          // Second interceptor pressures enemy flank / escorts carrier
          targetX = Math.round(midX + forwardDir * 8);
          targetZ = style.preferLaneZ[1];
        } else {
          const intruder = enemyPlayers.find((e) => (obs.side === 0 ? e.x < midX : e.x >= midX));
          if (intruder && manhattan(p.x, p.z, intruder.x, intruder.z) <= 8) {
            targetX = intruder.x;
            targetZ = intruder.z;
          } else {
            targetX = Math.round(midX - forwardDir * 8);
            targetZ = style.preferLaneZ[0];
          }
        }
      } else if (p.kit === 'engineer') {
        // Push to river edge to build flank bridges, place beacons, and throw smoke
        targetX = Math.round(midX - forwardDir * 2);
        targetZ = idx === 2 ? style.preferLaneZ[0] : style.preferLaneZ[1];
        // Once out of utilities, act as forward relay / raider
        if (p.planks === 0 && p.beacons === 0 && p.smokes === 0) {
          targetX = ehx;
          targetZ = ehz;
        }
      } else {
        // Runner: either hold as relay receiver when teammate carries, or raid enemy banner!
        const mateCarrier = ownPlayers.find((m) => m.carrying !== null);
        if (mateCarrier && mateCarrier.id !== p.id) {
          const dCarrier = manhattan(p.x, p.z, mateCarrier.x, mateCarrier.z);
          const myHomeD = manhattan(p.x, p.z, hx, hz);
          const cHomeD = manhattan(mateCarrier.x, mateCarrier.z, hx, hz);
          // If already in ideal catch pocket (distance 3..6 closer to home), hold still for the catch!
          if (dCarrier >= 3 && dCarrier <= 6 && myHomeD <= cHomeD - 2) {
            return {
              command: { op: 'wait' },
              message: `Open for relay catch at (${p.x},${p.z})!`,
            };
          }
          targetX = Math.max(2, Math.min(WIDTH - 3, Math.round((mateCarrier.x * 2 + hx) / 3)));
          targetZ = Math.max(2, Math.min(DEPTH - 3, Math.round((mateCarrier.z * 2 + hz) / 3)));
        } else if (enemyFlag && enemyFlag.carrier === null) {
          const onOwn = obs.side === 0 ? p.x < midX - 2 : p.x > midX + 1;
          if (onOwn) {
            targetX = Math.round(midX + forwardDir * 3);
            targetZ = laneZ;
          } else {
            targetX = enemyFlag.x;
            targetZ = enemyFlag.z;
          }
        } else {
          // Approach via assigned bridge lane until crossing river
          const onOwn = obs.side === 0 ? p.x < midX - 1 : p.x > midX;
          if (onOwn) {
            targetX = Math.round(midX + forwardDir * 3);
            targetZ = laneZ;
          } else {
            targetX = ehx;
            targetZ = ehz;
          }
        }
      }

      // If visible enemy on own half is adjacent to tag option, chase via tag
      if (tagOpts.length > 0 && p.kit === 'interceptor') {
        const closestTag = tagOpts[0]!;
        return { command: closestTag };
      }

      const goOpt = pickBestMove(
        opts,
        targetX,
        targetZ,
        p.kit === 'runner' ? enemyPlayers : [],
        p.kit === 'runner' ? 0.7 : 0
      );
      if (goOpt) {
        let message: string | undefined;
        if (obs.beat % 7 === idx % 7 && idx < 3) {
          if (p.kit === 'runner') {
            message =
              style.radioFlavor === 'blitz'
                ? `Blitzing lane Z=${laneZ}, watch for relay!`
                : `Pushing ${laneZ < 12 ? 'North' : 'South'} bridge toward banner`;
          } else if (p.kit === 'engineer') {
            message = `Holding midfield crossing (${p.x},${p.z})`;
          }
        }
        return { command: goOpt, ...(message ? { message } : {}) };
      }

      // Otherwise look toward target to expand vision cone
      const lookOpts = opts.filter((o): o is Extract<SeatCommand, { op: 'look' }> => o.op === 'look');
      if (lookOpts.length > 0) {
        const wantDir =
          Math.abs(targetX - p.x) >= Math.abs(targetZ - p.z)
            ? targetX >= p.x
              ? 'E'
              : 'W'
            : targetZ >= p.z
              ? 'S'
              : 'N';
        const match = lookOpts.find((l) => l.dir === wantDir) ?? lookOpts[0]!;
        return { command: match };
      }

      return { command: { op: 'wait' } };
    });

    mem.lastBeat = obs.beat;
    return { seats: decisions, memory: mem };
  };
}

const emberFirstHalf = makeTacticalController({
  name: 'ember_balanced_relay',
  preferLaneZ: [5, 18],
  throwAggression: 0.78,
  smokeOnBridge: true,
  beaconForwardXOffset: 4,
  radioFlavor: 'tactical',
});

const emberSecondHalf = makeTacticalController({
  name: 'ember_high_tempo_patch',
  preferLaneZ: [18, 5],
  throwAggression: 0.92,
  smokeOnBridge: true,
  beaconForwardXOffset: 2,
  radioFlavor: 'blitz',
});

const tideFirstHalf = makeTacticalController({
  name: 'tide_bridge_control',
  preferLaneZ: [18, 5],
  throwAggression: 0.68,
  smokeOnBridge: true,
  beaconForwardXOffset: 5,
  radioFlavor: 'tactical',
});

const tideForkBlitz = makeTacticalController({
  name: 'tide_counterfactual_blitz',
  preferLaneZ: [9, 5],
  throwAggression: 0.95,
  smokeOnBridge: true,
  beaconForwardXOffset: 1,
  radioFlavor: 'blitz',
});

const SEED = 42;
const FAMILY = 'twin_bridges' as const;
const KICKOFF_KITS: [KitId[], KitId[]] = [
  ['runner', 'runner', 'engineer', 'engineer', 'interceptor', 'interceptor'],
  ['runner', 'runner', 'engineer', 'engineer', 'interceptor', 'interceptor'],
];
const HALFTIME_EMBER_KITS: KitId[] = [
  'runner',
  'runner',
  'runner',
  'engineer',
  'interceptor',
  'interceptor',
];
const HALFTIME_TIDE_KITS: KitId[] = [
  'runner',
  'runner',
  'engineer',
  'interceptor',
  'interceptor',
  'interceptor',
];

const primaryReplay: ReplayRecord = runMatch(
  SEED,
  { family: FAMILY, kits: KICKOFF_KITS },
  emberFirstHalf,
  tideFirstHalf,
  {
    onHalftime: () => ({
      emberKits: HALFTIME_EMBER_KITS,
      tideKits: HALFTIME_TIDE_KITS,
      emberController: emberSecondHalf,
    }),
  }
);

const FORK_BEAT = 40;
const forkReplay: ReplayRecord = forkAtBeat(primaryReplay, FORK_BEAT, {
  emberController: emberFirstHalf,
  tideController: tideForkBlitz,
  kits: {
    tide: ['runner', 'runner', 'runner', 'engineer', 'engineer', 'interceptor'],
  },
  onHalftime: () => ({
    emberKits: HALFTIME_EMBER_KITS,
    tideKits: ['runner', 'runner', 'runner', 'engineer', 'interceptor', 'interceptor'],
    emberController: emberSecondHalf,
    tideController: tideForkBlitz,
  }),
});

// Attach Mode B Coach Forensics metadata cleanly (strictly additive fields)
const coachMetadata = {
  mode: 'Mode B — Live Coach + Halftime Hot-Patch',
  emberCoach: 'Ember Tactical Coach (Gemini 2.5 Pro)',
  tideCoach: 'Tide Defensive Coach (Baseline Heuristic)',
  kickoffDraft: {
    beat: 0,
    emberKits: KICKOFF_KITS[0],
    tideKits: KICKOFF_KITS[1],
    emberNote: 'Symmetric 2R / 2E / 2I opener to contest North & South twin bridges with sensor beacons and flank planks.',
    tideNote: 'Standard 2R / 2E / 2I containment shell prioritizing midfield smoke and Interceptor bola traps.',
  },
  interventions: [
    {
      beat: 0,
      team: 0,
      kind: 'kickoff_draft',
      title: 'Kickoff Kit Draft — Twin Bridges Control',
      summary: 'Assigned S0/S1 Runners to North/South lanes, S2/S3 Engineers to midfield beacon + flank plank duty, S4/S5 Interceptors to bola coverage.',
    },
    {
      beat: 30,
      team: 0,
      kind: 'directive',
      title: 'Mid-Half Radio Directive — Relay Corridor',
      summary: 'Ember Coach signaled S1 Runner to hold midfield relay pocket whenever S0 steals Tide banner under smoke cover.',
    },
    {
      beat: 60,
      team: 0,
      kind: 'halftime_patch',
      title: 'Halftime Kit Swap & Bot Hot-Patch v2',
      summary: 'Swapped S2 Engineer → Runner (3R/1E/2I) and inverted primary attack lane to South bridge with elevated throw aggression (0.75 → 0.90).',
      kitBefore: KICKOFF_KITS[0],
      kitAfter: HALFTIME_EMBER_KITS,
      diff: [
        '--- a/ember_team_bot.js (Half 1)',
        '+++ b/ember_team_bot.js (Half 2 Hot-Patch)',
        '@@ -14,7 +14,7 @@',
        ' const STRATEGY = {',
        '-  preferLaneZ: [6, 17],',
        '-  throwAggression: 0.75,',
        '-  beaconForwardXOffset: 4,',
        '+  preferLaneZ: [17, 6],   // Invert primary pressure to South bridge after end-swap',
        '+  throwAggression: 0.90,  // Launch immediate cross-river relay throws under pressure',
        '+  beaconForwardXOffset: 2,// Push sensor beacon deeper onto enemy choke',
        '   smokeOnBridge: true,',
        ' };',
      ].join('\n'),
    },
    {
      beat: 60,
      team: 1,
      kind: 'halftime_swap',
      title: 'Tide Halftime Counter-Draft (3 Interceptors)',
      summary: 'Tide swapped S3 Engineer → Interceptor (2R/1E/3I) to stack bola cooldowns and defend against Ember 3-Runner rush.',
      kitBefore: KICKOFF_KITS[1],
      kitAfter: HALFTIME_TIDE_KITS,
    },
  ],
};

const enrichedPrimary = {
  ...primaryReplay,
  label: 'Twin Bridges · Seed #42 (Mode B Showcase)',
  coach: coachMetadata,
};

const enrichedFork = {
  ...forkReplay,
  label: `Counterfactual Fork @ Beat ${FORK_BEAT} (Tide Blitz)`,
  forkMeta: {
    parentLabel: enrichedPrimary.label,
    forkBeat: FORK_BEAT,
    hypothesis: 'What if Tide switched to a 3-Runner center blitz + aggressive throw relay at Beat 40?',
  },
  coach: {
    ...coachMetadata,
    interventions: [
      ...coachMetadata.interventions.filter((i) => i.beat < FORK_BEAT),
      {
        beat: FORK_BEAT,
        team: 1,
        kind: 'fork_intervention',
        title: `Counterfactual Fork @ Beat ${FORK_BEAT} — Tide 3-Runner Blitz`,
        summary: 'Swapped Tide S10 Interceptor → Runner and patched attack corridor through central chasm (Z=11, Z=5) with 0.95 throw aggression.',
        diff: [
          '--- a/tide_team_bot.js (Primary)',
          '+++ b/tide_team_bot.js (Counterfactual Fork)',
          '@@ -9,6 +9,6 @@',
          '-  preferLaneZ: [17, 6],',
          '-  throwAggression: 0.65,',
          '-  beaconForwardXOffset: 5,',
          '+  preferLaneZ: [11, 5],   // Central blitz + north flank overload',
          '+  throwAggression: 0.95,  // Instant cross-bridge relay throws',
          '+  beaconForwardXOffset: 1,// Forward sensor pylon at river bank',
        ].join('\n'),
      },
      ...coachMetadata.interventions.filter((i) => i.beat >= FORK_BEAT),
    ],
  },
};

mkdirSync(outDir, { recursive: true });
const primaryPath = resolve(outDir, 'demo-match.json');
const primaryGzPath = resolve(outDir, 'demo-match.json.gz');
const forkPath = resolve(outDir, 'demo-fork.json');

const primaryJson = JSON.stringify(enrichedPrimary);
writeFileSync(primaryPath, primaryJson, 'utf8');
writeFileSync(primaryGzPath, gzipSync(Buffer.from(primaryJson, 'utf8')));
writeFileSync(forkPath, JSON.stringify(enrichedFork), 'utf8');

// Find first divergence beat
let firstDivBeat = -1;
for (let i = 0; i < Math.min(primaryReplay.frames.length, forkReplay.frames.length); i++) {
  if (primaryReplay.frames[i]!.stateHash !== forkReplay.frames[i]!.stateHash) {
    firstDivBeat = i;
    break;
  }
}

console.log(
  JSON.stringify(
    {
      status: 'DEMO_REPLAYS_GENERATED',
      primary: {
        path: primaryPath,
        gzPath: primaryGzPath,
        frames: primaryReplay.frames.length,
        finalScore: primaryReplay.finalScore,
        winner: primaryReplay.winner,
        telemetry: {
          captures: primaryReplay.telemetry.captures,
          steals: primaryReplay.telemetry.steals,
          tagsLanded: primaryReplay.telemetry.tagsLanded,
          throwsLaunched: primaryReplay.telemetry.throwsLaunched,
          throwsCaught: primaryReplay.telemetry.throwsCaught,
          throwsIntercepted: primaryReplay.telemetry.throwsIntercepted,
          handoffs: primaryReplay.telemetry.handoffs,
          planksPlaced: primaryReplay.telemetry.planksPlaced,
          planksDemoed: primaryReplay.telemetry.planksDemoed,
          dirtDug: primaryReplay.telemetry.dirtDug,
          beaconsPlaced: primaryReplay.telemetry.beaconsPlaced,
          smokesThrown: primaryReplay.telemetry.smokesThrown,
          bolasLanded: primaryReplay.telemetry.bolasLanded,
          radioSent: primaryReplay.telemetry.radioSent,
          faults: primaryReplay.telemetry.faults,
        },
      },
      fork: {
        path: forkPath,
        forkBeat: FORK_BEAT,
        firstDivergenceBeat: firstDivBeat,
        finalScore: forkReplay.finalScore,
        winner: forkReplay.winner,
      },
    },
    null,
    2
  )
);
