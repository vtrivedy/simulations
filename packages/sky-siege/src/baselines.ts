/**
 * Sky Siege — 4 Distinct Scripted Baseline Team Policies:
 *   1. `mid_king`     : Pools gold to win Center Gold Mine, equips Gold Sword + Bombs, flanks unguarded Beds
 *   2. `bed_rusher`   : Relay-bridges fast through Center straight into rival Beds (especially unguarded ones!)
 *   3. `void_trapper` : Beat-1 Gold Sword combo (1g give + same-beat buy), hunts bridge void kills & flanks Beds
 *   4. `bomb_duo`     : Pools gold via `give`, shields home bed, loads Bombs & blasts rival Beds + bridges
 *
 * Every policy consumes ONLY `SeatObservation` (strict zero-leak fog-of-war).
 */

import { CENTER_GOLD_PADS, TEAM_ISLANDS } from './map-gen.ts';
import {
  MAP_SIZE,
  SHOP_COSTS,
  TEAM_NAMES,
  inBounds,
  isSolidTile,
  manhattan,
  teamOfSeat,
  type BaselineArchetype,
  type Point,
  type SeatAction,
  type SeatId,
  type SeatObservation,
  type SeatPolicy,
  type TeamId,
} from './types.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function analyzeVisibleSolidProgress(
  obs: SeatObservation,
  tx: number,
  tz: number,
): { reachedExact: boolean; bestReduction: number } {
  const sx = obs.self.x;
  const sz = obs.self.z;
  const startMan = manhattan(sx, sz, tx, tz);
  if (startMan === 0) return { reachedExact: true, bestReduction: 0 };

  const visited = new Uint8Array(MAP_SIZE * MAP_SIZE);
  const qx: number[] = [sx];
  const qz: number[] = [sz];
  visited[sz * MAP_SIZE + sx] = 1;
  const dirs = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ] as const;

  let bestMan = startMan;
  let reachedExact = false;
  let head = 0;

  while (head < qx.length) {
    const cx = qx[head]!;
    const cz = qz[head]!;
    head++;

    const m = manhattan(cx, cz, tx, tz);
    if (m < bestMan) bestMan = m;
    if (cx === tx && cz === tz) {
      reachedExact = true;
      break;
    }

    for (const [dx, dz] of dirs) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (!inBounds(nx, nz)) continue;
      const idx = nz * MAP_SIZE + nx;
      if (visited[idx]) continue;
      const t = obs.grid[nz]?.[nx] ?? null;
      if (!isSolidTile(t)) continue;
      visited[idx] = 1;
      qx.push(nx);
      qz.push(nz);
    }
  }

  return { reachedExact, bestReduction: startMan - bestMan };
}

function canReachOnVisibleSolid(obs: SeatObservation, tx: number, tz: number): boolean {
  return analyzeVisibleSolidProgress(obs, tx, tz).reachedExact;
}

function smartAdvanceTo(obs: SeatObservation, target: Point, chat?: Partial<SeatAction>): SeatAction {
  const s = obs.self;
  if (s.x === target.x && s.z === target.z) {
    return { op: 'wait', ...chat };
  }
  const prog = analyzeVisibleSolidProgress(obs, target.x, target.z);
  if (prog.reachedExact) {
    return { op: 'move', x: target.x, z: target.z, ...chat };
  }
  if (s.gold >= 1) {
    return { op: 'bridge', x: target.x, z: target.z, ...chat };
  }
  // With 0g, walk along an existing bridge if it brings us >= 6 tiles closer
  if (prog.bestReduction >= 6) {
    return { op: 'move', x: target.x, z: target.z, ...chat };
  }
  // Harvest nearest reachable gold pad with gold
  const richPad = obs.visibleGoldPads
    .filter((p) => p.gold > 0 && canReachOnVisibleSolid(obs, p.x, p.z))
    .sort((a, b) => b.gold - a.gold || a.distManhattan - b.distManhattan)[0];
  if (richPad) {
    return { op: 'move', x: richPad.x, z: richPad.z, ...chat };
  }
  const homePad = TEAM_ISLANDS[s.team].homePad;
  return { op: 'move', x: homePad.x, z: homePad.z, ...chat };
}

/**
 * Picks the best rival team to raid using ONLY public scoreboard + visible enemies:
 * favors teams with an alive bed whose players are currently respawning or spotted away from home!
 */
function pickBestRivalTeam(
  obs: SeatObservation,
  rng: () => number,
  preferredOffset: number,
): TeamId | null {
  const s = obs.self;
  const activeRivals: TeamId[] = [];
  for (let t = 0; t < 4; t++) {
    const team = t as TeamId;
    if (team === s.team) continue;
    const hasActive = obs.scoreboard.some((p) => p.team === team && p.status !== 'eliminated');
    if (hasActive) activeRivals.push(team);
  }
  if (activeRivals.length === 0) return null;

  const aliveBedRivals = activeRivals.filter((t) => obs.beds[t]!.alive);
  const pool = aliveBedRivals.length > 0 ? aliveBedRivals : activeRivals;
  const preferred = ((s.team + preferredOffset) % 4) as TeamId;

  const scoreTeam = (team: TeamId): number => {
    const bed = TEAM_ISLANDS[team].bed;
    let score = manhattan(s.x, s.z, bed.x, bed.z);
    if (team === preferred) score -= 3;
    // Bonus for raiding a team whose bed shield is already known to be down!
    if (obs.beds[team]!.shield === false) score -= 5;
    // Huge bonus if rival players are currently respawning (bed unguarded!)
    const respawningCount = obs.scoreboard.filter(
      (p) => p.team === team && p.status === 'respawning',
    ).length;
    score -= respawningCount * 6;
    // Bonus if rival players are spotted away from their home bed (e.g. fighting in Center!)
    const spottedAway = obs.visibleEnemies.filter(
      (e) => e.team === team && manhattan(e.x, e.z, bed.x, bed.z) > 8,
    ).length;
    score -= spottedAway * 4;
    return score;
  };

  pool.sort((a, b) => {
    const sa = scoreTeam(a);
    const sb = scoreTeam(b);
    if (sa !== sb) return sa - sb;
    return rng() < 0.5 ? -1 : 1;
  });
  return pool[0]!;
}

function nearestCenterPad(obs: SeatObservation): Point {
  const s = obs.self;
  const visCenter = obs.visibleGoldPads
    .filter((p) => p.kind === 'center' && p.gold > 0)
    .sort((a, b) => b.gold - a.gold || a.distManhattan - b.distManhattan)[0];
  if (visCenter) return { x: visCenter.x, z: visCenter.z };

  let best = CENTER_GOLD_PADS[0]!;
  let bestD = Infinity;
  for (const p of CENTER_GOLD_PADS) {
    const d = manhattan(s.x, s.z, p.x, p.z);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

export function createBaselinePolicy(
  archetype: BaselineArchetype,
  seed: number,
  seatId: SeatId,
): SeatPolicy {
  const team = teamOfSeat(seatId);
  const rng = mulberry32(seed * 9973 + seatId * 131 + archetype.length * 37);
  const teamRng = mulberry32(seed * 7919 + team * 257 + archetype.length * 19);
  const role = seatId % 2;
  const preferredNeighborOffset = teamRng() < 0.5 ? 1 : 3;

  return (obs: SeatObservation): SeatAction => {
    const s = obs.self;
    const m = obs.teammate;
    if (s.status !== 'alive') {
      return { op: 'wait' };
    }

    const ownIsl = TEAM_ISLANDS[s.team];
    const ownBed = obs.beds[s.team]!;
    const mateTag = m.tag;

    let chatTeam: string | undefined;
    let chatAll: string | undefined;
    if (obs.beat === 0 && role === 0) {
      if (archetype === 'mid_king') {
        chatTeam = `${mateTag} relay bridge to Center Gold Mine NOW!`;
        chatAll = `Center gold is ours, step off!`;
      } else if (archetype === 'bed_rusher') {
        chatTeam = `${mateTag} pool gold — rushing enemy bed!`;
      } else if (archetype === 'void_trapper') {
        chatTeam = `${mateTag} pass 1g for Beat-1 Gold Sword & void trap!`;
      } else {
        chatTeam = `${mateTag} shield bed & pool gold for Bombs!`;
        chatAll = `Hope everyone likes 3x3 craters!`;
      }
    } else if (obs.beat === obs.suddenDeathBeat && role === 0) {
      chatAll = `SUDDEN DEATH! Hunting everyone left!`;
    }
    const chatFields: Partial<SeatAction> = {};
    if (chatTeam) chatFields.chat_team = chatTeam;
    if (chatAll) chatFields.chat_all = chatAll;

    // ------------------------------------------------------------------
    // 1. UNIVERSAL HIGH-VALUE TACTICAL REFLEXES
    // ------------------------------------------------------------------

    // 1a. FREE INSTANT VOID KILL: break wool under any enemy within dist <= 2!
    const trapTarget = obs.visibleEnemies.find(
      (e) =>
        e.onWool &&
        e.distManhattan <= 2 &&
        !(e.x === s.x && e.z === s.z) &&
        !(m.status === 'alive' && e.x === m.x && e.z === m.z),
    );
    if (trapTarget) {
      return {
        op: 'break',
        x: trapTarget.x,
        z: trapTarget.z,
        ...(archetype === 'void_trapper' ? { chat_all: `Enjoy the void, ${trapTarget.tag}!` } : {}),
      };
    }

    // 1b. BOMB ON ENEMY BED (range <= 4) — HIGHEST PRIORITY!
    const nearbyBed = obs.beds
      .filter((b) => b.team !== s.team && b.alive)
      .sort((a, b) => a.distManhattan - b.distManhattan)[0];

    if (s.bombs > 0 && nearbyBed && nearbyBed.distManhattan <= 4) {
      return {
        op: 'bomb',
        x: nearbyBed.x,
        z: nearbyBed.z,
        chat_team: `Bombing ${nearbyBed.teamName} bed!`,
      };
    }

    // 1c. DIRECT MELEE BED STRIKE if within melee/gap-close range (<= 5 on solid ground)!
    if (nearbyBed && nearbyBed.distManhattan <= 2) {
      return {
        op: 'attack',
        target: `bed_${nearbyBed.team}`,
        chat_team: `Breaking ${nearbyBed.teamName} bed!`,
      };
    }
    if (
      nearbyBed &&
      nearbyBed.distManhattan <= 5 &&
      canReachOnVisibleSolid(obs, nearbyBed.x, nearbyBed.z)
    ) {
      return {
        op: 'attack',
        target: `bed_${nearbyBed.team}`,
        chat_team: `Rushing ${nearbyBed.teamName} bed!`,
      };
    }

    // 1d. SMART BOMB ON ENEMY (save last bomb for a bed unless enemy is on wool, Sudden Death, or home defense!)
    if (s.bombs > 0) {
      const bombableEnemy = obs.visibleEnemies.find(
        (e) =>
          e.distManhattan <= 4 &&
          !(Math.abs(e.x - s.x) <= 1 && Math.abs(e.z - s.z) <= 1 && s.onWool) &&
          (e.onWool ||
            obs.suddenDeathActive ||
            s.bombs >= 2 ||
            manhattan(e.x, e.z, ownBed.x, ownBed.z) <= 6),
      );
      if (bombableEnemy) {
        return { op: 'bomb', x: bombableEnemy.x, z: bombableEnemy.z };
      }
    }

    // 1e. DEFEND HOME BED if an enemy is threatening our Home Island!
    const homeThreat = obs.visibleEnemies.find(
      (e) => manhattan(e.x, e.z, ownBed.x, ownBed.z) <= 6,
    );
    if (homeThreat && ownBed.alive && manhattan(s.x, s.z, homeThreat.x, homeThreat.z) <= 9) {
      if (
        s.onHomeIsland &&
        s.gold >= SHOP_COSTS.sword &&
        !s.hasGoldSword &&
        homeThreat.distManhattan > 3
      ) {
        return { op: 'buy', item: 'sword' };
      }
      if (
        s.onHomeIsland &&
        !ownBed.shield &&
        s.gold >= SHOP_COSTS.shield &&
        homeThreat.distManhattan > 3
      ) {
        return { op: 'buy', item: 'shield' };
      }
      if (canReachOnVisibleSolid(obs, homeThreat.x, homeThreat.z) || homeThreat.distManhattan <= 5) {
        return { op: 'attack', target: homeThreat.tag };
      }
    }

    // 1f. MELEE ENGAGE close visible enemies (don't stall on wool bridges right outside an enemy bed!)
    const closeEnemy = obs.visibleEnemies[0];
    if (closeEnemy) {
      const rushingNearbyBed =
        nearbyBed !== undefined && nearbyBed.distManhattan <= 10 && !obs.suddenDeathActive;
      const engageDist =
        rushingNearbyBed && s.onWool && !closeEnemy.onWool
          ? 1
          : rushingNearbyBed
            ? 2
            : s.hasGoldSword || closeEnemy.onWool || closeEnemy.hp <= 1 || obs.suddenDeathActive
              ? 5
              : 3;
      if (
        closeEnemy.distManhattan <= engageDist &&
        (closeEnemy.distManhattan <= 2 || canReachOnVisibleSolid(obs, closeEnemy.x, closeEnemy.z))
      ) {
        return { op: 'attack', target: closeEnemy.tag };
      }
    }

    // ------------------------------------------------------------------
    // 2. SUDDEN DEATH / ENDGAME SEARCH & DESTROY
    // ------------------------------------------------------------------
    if (obs.suddenDeathActive || obs.beat >= obs.suddenDeathBeat - 3) {
      if (s.onHomeIsland) {
        if (!s.hasGoldSword && s.gold >= SHOP_COSTS.sword) return { op: 'buy', item: 'sword' };
        if (s.bombs === 0 && s.gold >= SHOP_COSTS.bomb) return { op: 'buy', item: 'bomb' };
      }
      if (closeEnemy) {
        if (canReachOnVisibleSolid(obs, closeEnemy.x, closeEnemy.z)) {
          return { op: 'attack', target: closeEnemy.tag, ...chatFields };
        }
        return smartAdvanceTo(obs, { x: closeEnemy.x, z: closeEnemy.z }, chatFields);
      }
      const rival = pickBestRivalTeam(obs, rng, preferredNeighborOffset);
      if (rival !== null) {
        const huntTarget =
          obs.beat % 6 < 2 && manhattan(s.x, s.z, 14, 14) > 6
            ? nearestCenterPad(obs)
            : TEAM_ISLANDS[rival].homePad;
        return smartAdvanceTo(obs, huntTarget, chatFields);
      }
    }

    // ------------------------------------------------------------------
    // 3. ARCHETYPE-SPECIFIC MACRO STRATEGY
    // ------------------------------------------------------------------
    const centerTarget = nearestCenterPad(obs);
    const rivalTeam = pickBestRivalTeam(obs, rng, preferredNeighborOffset);
    const rivalBed = rivalTeam !== null ? TEAM_ISLANDS[rivalTeam].bed : centerTarget;

    if (archetype === 'mid_king') {
      if (
        obs.beat === 0 &&
        role === 1 &&
        m.status === 'alive' &&
        s.gold >= 4 &&
        s.onHomeIsland &&
        m.onHomeIsland
      ) {
        return { op: 'give', amount: 4, chat_team: `Fed 4g ${mateTag} — take Center!` };
      }
      if (s.onHomeIsland) {
        if (ownBed.alive && !ownBed.shield && s.gold >= SHOP_COSTS.shield && obs.beat >= 2) {
          return { op: 'buy', item: 'shield', ...chatFields };
        }
        if (!s.hasGoldSword && s.gold >= SHOP_COSTS.sword) {
          return { op: 'buy', item: 'sword', ...chatFields };
        }
        if (s.bombs < 2 && s.gold >= SHOP_COSTS.bomb + 4) {
          return { op: 'buy', item: 'bomb', ...chatFields };
        }
      }

      // If sitting on a giant gold pile at Center without gear, make ONE fast home shop run for Sword + Bomb!
      const atCenter = manhattan(s.x, s.z, 14, 14) <= 4;
      if (atCenter && s.gold >= 14 && !s.hasGoldSword && s.bombs === 0 && obs.beat <= 18) {
        const homeProg = analyzeVisibleSolidProgress(obs, ownIsl.homePad.x, ownIsl.homePad.z);
        if (homeProg.bestReduction >= 6) {
          return { op: 'move', x: ownIsl.homePad.x, z: ownIsl.homePad.z };
        }
      }
      if (rivalTeam !== null && (s.hasGoldSword || s.bombs > 0 || s.gold >= 10 || obs.beat >= 8)) {
        const richCenter = obs.visibleGoldPads.find(
          (p) => p.kind === 'center' && p.gold >= 3 && p.distManhattan <= 3,
        );
        if (richCenter && s.gold < 12) {
          return smartAdvanceTo(obs, { x: richCenter.x, z: richCenter.z }, chatFields);
        }
        return smartAdvanceTo(obs, rivalBed, chatFields);
      }

      return smartAdvanceTo(obs, centerTarget, chatFields);
    }

    if (archetype === 'bed_rusher') {
      if (
        obs.beat === 0 &&
        role === 1 &&
        m.status === 'alive' &&
        s.gold >= 4 &&
        s.onHomeIsland &&
        m.onHomeIsland
      ) {
        return {
          op: 'give',
          amount: 4,
          chat_team: `Fed 4g ${mateTag} — rush ${rivalTeam !== null ? TEAM_NAMES[rivalTeam] : 'enemy'} bed!`,
        };
      }
      if (s.onHomeIsland) {
        if (role === 1 && ownBed.alive && !ownBed.shield && s.gold >= SHOP_COSTS.shield && obs.beat >= 2) {
          return { op: 'buy', item: 'shield', ...chatFields };
        }
        if (s.bombs < 1 && s.gold >= SHOP_COSTS.bomb + 5) {
          return { op: 'buy', item: 'bomb', ...chatFields };
        }
        if (!s.hasGoldSword && s.gold >= SHOP_COSTS.sword + 5) {
          return { op: 'buy', item: 'sword', ...chatFields };
        }
      }

      const distToCenter = manhattan(s.x, s.z, 14, 14);
      if (obs.beat < 5 && distToCenter > 3 && s.gold < 12) {
        return smartAdvanceTo(obs, centerTarget, chatFields);
      }
      if (distToCenter <= 4 && s.gold < 8) {
        const pad = obs.visibleGoldPads.find((p) => p.kind === 'center' && p.gold > 0);
        if (pad) return smartAdvanceTo(obs, { x: pad.x, z: pad.z }, chatFields);
      }
      return smartAdvanceTo(obs, rivalBed, chatFields);
    }

    if (archetype === 'void_trapper') {
      // Beat 0 combo: role 1 gives 1g to role 0 AND role 0 buys Gold Sword on the SAME beat (give -> buy)!
      if (
        obs.beat === 0 &&
        role === 1 &&
        m.status === 'alive' &&
        s.gold >= 1 &&
        s.onHomeIsland &&
        m.onHomeIsland
      ) {
        return { op: 'give', amount: 1, chat_team: `1g for Beat-1 Gold Sword, ${mateTag}!` };
      }
      if (
        obs.beat === 0 &&
        role === 0 &&
        s.onHomeIsland &&
        !s.hasGoldSword &&
        m.status === 'alive' &&
        m.onHomeIsland
      ) {
        return { op: 'buy', item: 'sword', ...chatFields };
      }
      if (s.onHomeIsland) {
        if (!s.hasGoldSword && s.gold >= SHOP_COSTS.sword) {
          return { op: 'buy', item: 'sword', ...chatFields };
        }
        if (role === 1 && ownBed.alive && !ownBed.shield && s.gold >= SHOP_COSTS.shield) {
          return { op: 'buy', item: 'shield', ...chatFields };
        }
        if (s.hasGoldSword && s.bombs < 1 && s.gold >= SHOP_COSTS.bomb + 4) {
          return { op: 'buy', item: 'bomb', ...chatFields };
        }
      }

      // Actively hunt any visible enemy standing on a wool bridge (unless right outside an enemy bed!)
      const woolEnemy = obs.visibleEnemies.find((e) => e.onWool);
      if (woolEnemy && (!nearbyBed || nearbyBed.distManhattan > 8)) {
        if (woolEnemy.distManhattan <= 4 && canReachOnVisibleSolid(obs, woolEnemy.x, woolEnemy.z)) {
          return { op: 'attack', target: woolEnemy.tag };
        }
        return smartAdvanceTo(obs, { x: woolEnemy.x, z: woolEnemy.z }, chatFields);
      }

      if (rivalTeam !== null && ((s.hasGoldSword && obs.beat >= 6) || obs.beat >= 9)) {
        return smartAdvanceTo(obs, rivalBed, chatFields);
      }
      return smartAdvanceTo(obs, centerTarget, chatFields);
    }

    // archetype === 'bomb_duo'
    if (s.onHomeIsland) {
      if (ownBed.alive && !ownBed.shield && s.gold >= SHOP_COSTS.shield && role === 1) {
        return { op: 'buy', item: 'shield', ...chatFields };
      }
      if (
        role === 1 &&
        m.status === 'alive' &&
        m.onHomeIsland &&
        s.gold >= 2 &&
        m.bombs < 2 &&
        obs.beat <= 3
      ) {
        return {
          op: 'give',
          amount: Math.min(s.gold, 4),
          chat_team: `Sent gold for Bombs, ${mateTag}!`,
        };
      }
      if (s.bombs < 2 && s.gold >= SHOP_COSTS.bomb && (role === 0 || s.gold >= SHOP_COSTS.bomb + 3)) {
        return { op: 'buy', item: 'bomb', ...chatFields };
      }
      if (!s.hasGoldSword && s.gold >= SHOP_COSTS.sword) {
        return { op: 'buy', item: 'sword', ...chatFields };
      }
    }

    if (s.bombs > 0 && rivalTeam !== null) {
      if (s.gold < 6 && manhattan(s.x, s.z, 14, 14) > 3 && obs.beat < 7) {
        return smartAdvanceTo(obs, centerTarget, chatFields);
      }
      return smartAdvanceTo(obs, rivalBed, chatFields);
    }

    if (
      manhattan(s.x, s.z, 14, 14) <= 4 &&
      s.gold >= 9 &&
      s.bombs === 0 &&
      obs.beat <= 18 &&
      analyzeVisibleSolidProgress(obs, ownIsl.homePad.x, ownIsl.homePad.z).bestReduction >= 6
    ) {
      return { op: 'move', x: ownIsl.homePad.x, z: ownIsl.homePad.z };
    }

    if (obs.beat >= 8 && rivalTeam !== null) {
      return smartAdvanceTo(obs, rivalBed, chatFields);
    }
    return smartAdvanceTo(obs, centerTarget, chatFields);
  };
}

export function createArchetypePolicies(
  archetypes: readonly [BaselineArchetype, BaselineArchetype, BaselineArchetype, BaselineArchetype],
  seed: number,
): SeatPolicy[] {
  const policies: SeatPolicy[] = [];
  for (let s = 0; s < 8; s++) {
    const sid = s as SeatId;
    const team = teamOfSeat(sid);
    policies.push(createBaselinePolicy(archetypes[team], seed, sid));
  }
  return policies;
}
