/**
 * Sky Siege — Deterministic 4-Team Autonomous Voxel Siege Engine (zero external dependencies).
 */

import { createHash } from 'node:crypto';
import { TEAM_ISLANDS, buildArena, isOnHomeIsland } from './map-gen.ts';
import {
  DEFAULT_CONFIG,
  MAP_SIZE,
  SEAT_COUNT,
  SEAT_TAGS,
  SHOP_COSTS,
  TEAM_COUNT,
  TEAM_NAMES,
  createEmptyPlayerStats,
  euclideanSq,
  inBounds,
  isSolidTile,
  isWoolTile,
  islandTileForTeam,
  manhattan,
  seatsOfTeam,
  teamOfSeat,
  teammateOfSeat,
  tileIndex,
  woolTileForTeam,
  type BedState,
  type ChatMessage,
  type FinalResult,
  type MatchEvent,
  type MatchState,
  type PlayerState,
  type Point,
  type SeatAction,
  type SeatId,
  type ShopItemId,
  type SkySiegeConfig,
  type TeamId,
  type TeamStanding,
  type TileDiff,
  type TileKind,
} from './types.ts';

const MAX_CHAT_CHARS = 140;

const BASE_DIRS: readonly [number, number][] = [
  [0, -1], // N
  [1, 0],  // E
  [0, 1],  // S
  [-1, 0], // W
];

function rotatedDirsForTeam(team: TeamId): readonly [number, number][] {
  return [
    BASE_DIRS[team % 4]!,
    BASE_DIRS[(team + 1) % 4]!,
    BASE_DIRS[(team + 2) % 4]!,
    BASE_DIRS[(team + 3) % 4]!,
  ];
}

export function sanitizeChatText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .split(/["']?\s*antml:/i)[0]!
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .replace(/^"+|"+$/g, '')
    .trim()
    .slice(0, MAX_CHAT_CHARS);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function createMatchState(
  seed: number,
  configOverrides?: Partial<SkySiegeConfig>,
): MatchState {
  const config: SkySiegeConfig = { ...DEFAULT_CONFIG, ...(configOverrides ?? {}) };
  const arena = buildArena(config.padGoldCap);

  const players: PlayerState[] = [];
  for (let s = 0; s < SEAT_COUNT; s++) {
    const seatId = s as SeatId;
    const team = teamOfSeat(seatId);
    const spawn = arena.islands[team].spawns[seatId % 2]!;
    players.push({
      seatId,
      tag: SEAT_TAGS[seatId],
      team,
      x: spawn.x,
      z: spawn.z,
      hp: config.maxHp,
      maxHp: config.maxHp,
      status: 'alive',
      respawnTimer: 0,
      gold: config.startingGold,
      hasGoldSword: false,
      bombs: 0,
      stats: createEmptyPlayerStats(),
    });
  }

  return {
    seed,
    beat: 0,
    config,
    tiles: arena.tiles.slice(),
    players,
    beds: arena.beds.map((b) => ({ ...b })),
    goldPads: arena.goldPads.map((g) => ({ ...g })),
    teamChat: [[], [], [], []],
    globalChat: [],
    suddenDeathTriggered: false,
    finished: false,
    finalResult: null,
  };
}

export function isPointVisibleToSeat(state: MatchState, seatId: SeatId, x: number, z: number): boolean {
  const p = state.players[seatId]!;
  const r = state.config.visionRadius;
  return euclideanSq(p.x, p.z, x, z) <= r * r;
}

function setTile(
  state: MatchState,
  x: number,
  z: number,
  to: TileKind,
  tileDiffs: TileDiff[],
): void {
  const idx = tileIndex(x, z);
  const from = state.tiles[idx]!;
  if (from === to) return;
  state.tiles[idx] = to;
  tileDiffs.push({ x, z, from, to });
}

function collectNearbyGoldPads(state: MatchState, events: MatchEvent[]): void {
  const range = state.config.padCollectRange;
  for (let padIdx = 0; padIdx < state.goldPads.length; padIdx++) {
    const pad = state.goldPads[padIdx]!;
    if (pad.gold <= 0) continue;

    let minDist = Infinity;
    const eligible: PlayerState[] = [];
    for (const p of state.players) {
      if (p.status !== 'alive') continue;
      const d = manhattan(p.x, p.z, pad.x, pad.z);
      if (d <= range) {
        if (d < minDist) {
          minDist = d;
          eligible.length = 0;
          eligible.push(p);
        } else if (d === minDist) {
          eligible.push(p);
        }
      }
    }

    if (eligible.length === 0) continue;

    const total = pad.gold;
    pad.gold = 0;
    const startIdx = (state.beat + padIdx) % eligible.length;
    const shares = new Map<SeatId, number>();

    for (let i = 0; i < total; i++) {
      const recipient = eligible[(startIdx + i) % eligible.length]!;
      shares.set(recipient.seatId, (shares.get(recipient.seatId) ?? 0) + 1);
    }

    for (const [sid, amt] of shares.entries()) {
      const p = state.players[sid]!;
      p.gold += amt;
      p.stats.goldCollected += amt;
      events.push({
        beat: state.beat,
        kind: 'gold_collected',
        actorSeat: sid,
        x: pad.x,
        z: pad.z,
        amount: amt,
        detail: `${p.tag} collected +${amt}g from ${pad.id} (${pad.x},${pad.z})`,
      });
    }
  }
}

function eliminateRespawningOnTeam(state: MatchState, team: TeamId): void {
  for (const sid of seatsOfTeam(team)) {
    const p = state.players[sid]!;
    if (p.status === 'respawning') {
      p.status = 'eliminated';
      p.respawnTimer = 0;
    }
  }
}

function killPlayer(
  state: MatchState,
  victim: PlayerState,
  killerSeat: SeatId | null,
  isVoid: boolean,
  cause: string,
  events: MatchEvent[],
): void {
  if (victim.status !== 'alive') return;

  const carriedGold = victim.gold;
  const bedAlive = state.beds[victim.team]!.alive;
  const isFinal = !bedAlive;

  let killerTag = 'VOID';
  let lootTransferred = 0;

  if (killerSeat !== null) {
    const killer = state.players[killerSeat]!;
    killerTag = killer.tag;
    if (killer.team !== victim.team) {
      killer.stats.kills += 1;
      if (isVoid) killer.stats.voidKills += 1;
      if (isFinal) killer.stats.finalKills += 1;
      if (carriedGold > 0 && killer.status === 'alive') {
        killer.gold += carriedGold;
        killer.stats.goldLooted += carriedGold;
        lootTransferred = carriedGold;
      }
    }
  }

  victim.gold = 0;
  victim.hasGoldSword = false;
  victim.bombs = 0;
  victim.hp = 0;
  victim.stats.deaths += 1;

  if (bedAlive) {
    victim.status = 'respawning';
    victim.respawnTimer = state.config.respawnBeats;
  } else {
    victim.status = 'eliminated';
    victim.respawnTimer = 0;
  }

  const finalLabel = isFinal ? ' [FINAL KILL!]' : '';
  const lootLabel = lootTransferred > 0 ? ` (+${lootTransferred}g loot)` : '';
  events.push({
    beat: state.beat,
    kind: isVoid ? 'void_kill' : 'kill',
    actorSeat: killerSeat ?? undefined,
    targetSeat: victim.seatId,
    targetTeam: victim.team,
    x: victim.x,
    z: victim.z,
    amount: lootTransferred,
    reason: cause,
    detail: `${killerTag} ${isVoid ? 'dropped' : 'slayed'} ${victim.tag} (${cause})${lootLabel}${finalLabel}`,
  });
}

function damageBed(
  state: MatchState,
  bed: BedState,
  attackerSeat: SeatId,
  source: string,
  tileDiffs: TileDiff[],
  events: MatchEvent[],
): void {
  if (!bed.alive) return;
  const attacker = state.players[attackerSeat]!;
  if (bed.team === attacker.team) return;

  if (bed.shield) {
    bed.shield = false;
    attacker.stats.shieldsBroken += 1;
    events.push({
      beat: state.beat,
      kind: 'bed_shield_broken',
      actorSeat: attackerSeat,
      targetTeam: bed.team,
      x: bed.x,
      z: bed.z,
      detail: `${attacker.tag} stripped ${TEAM_NAMES[bed.team]} Bed Shield via ${source}!`,
    });
    return;
  }

  bed.alive = false;
  bed.brokenAtBeat = state.beat;
  bed.brokenBySeat = attackerSeat;
  setTile(state, bed.x, bed.z, islandTileForTeam(bed.team), tileDiffs);
  attacker.stats.bedsBroken += 1;
  eliminateRespawningOnTeam(state, bed.team);

  events.push({
    beat: state.beat,
    kind: 'bed_destroyed',
    actorSeat: attackerSeat,
    targetTeam: bed.team,
    x: bed.x,
    z: bed.z,
    detail: `${attacker.tag} DESTROYED ${TEAM_NAMES[bed.team]} Bed via ${source}! (${TEAM_NAMES[bed.team]} is now PERMADEATH!)`,
  });
}

/**
 * BFS over solid tiles; if exact target is unreachable on solid ground,
 * picks the first step toward the closest reachable solid tile to (tx, tz).
 */
function findNextStepSolid(
  tiles: readonly TileKind[],
  sx: number,
  sz: number,
  tx: number,
  tz: number,
  team: TeamId,
): Point | null {
  if (sx === tx && sz === tz) return null;

  const total = MAP_SIZE * MAP_SIZE;
  const dist = new Int16Array(total).fill(-1);
  const firstStep = new Int16Array(total).fill(-1);
  const qx = new Int16Array(total);
  const qz = new Int16Array(total);
  let head = 0;
  let tail = 0;

  const startIdx = tileIndex(sx, sz);
  dist[startIdx] = 0;
  qx[tail] = sx;
  qz[tail] = sz;
  tail++;

  const dirs = rotatedDirsForTeam(team);
  let bestIdx = startIdx;
  let bestMan = manhattan(sx, sz, tx, tz);
  let bestDist = 0;

  while (head < tail) {
    const cx = qx[head]!;
    const cz = qz[head]!;
    head++;
    const cIdx = tileIndex(cx, cz);
    const cd = dist[cIdx]!;

    if (cx === tx && cz === tz) {
      bestIdx = cIdx;
      break;
    }

    const m = manhattan(cx, cz, tx, tz);
    if (m < bestMan || (m === bestMan && cd < bestDist)) {
      bestMan = m;
      bestDist = cd;
      bestIdx = cIdx;
    }

    for (const [dx, dz] of dirs) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (!inBounds(nx, nz)) continue;
      const nIdx = tileIndex(nx, nz);
      if (dist[nIdx] !== -1) continue;
      if (!isSolidTile(tiles[nIdx]!)) continue;

      dist[nIdx] = cd + 1;
      firstStep[nIdx] = cd === 0 ? nIdx : firstStep[cIdx]!;
      qx[tail] = nx;
      qz[tail] = nz;
      tail++;
    }
  }

  if (bestIdx === startIdx) return null;
  const fIdx = firstStep[bestIdx]!;
  if (fIdx < 0) return null;
  return { x: fIdx % MAP_SIZE, z: Math.floor(fIdx / MAP_SIZE) };
}

/**
 * Dijkstra over the 30×30 grid where solid tiles cost 100 and void tiles cost 135.
 * Follows shortest path across void while preferring existing solid bridges within ~35% detour.
 */
function findNextStepBridge(
  tiles: readonly TileKind[],
  sx: number,
  sz: number,
  tx: number,
  tz: number,
  team: TeamId,
): Point | null {
  if (sx === tx && sz === tz) return null;

  const total = MAP_SIZE * MAP_SIZE;
  const cost = new Int32Array(total).fill(1e9);
  const firstStep = new Int16Array(total).fill(-1);
  const visited = new Uint8Array(total);

  const startIdx = tileIndex(sx, sz);
  const targetIdx = tileIndex(tx, tz);
  cost[startIdx] = 0;

  // Small 900-node binary min-heap for fast deterministic Dijkstra
  const heapIdx = new Int16Array(total * 4);
  const heapCost = new Int32Array(total * 4);
  let heapSize = 0;

  const push = (idx: number, c: number) => {
    let i = heapSize++;
    heapIdx[i] = idx;
    heapCost[i] = c;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapCost[p]! <= heapCost[i]!) break;
      const ti = heapIdx[p]!;
      const tc = heapCost[p]!;
      heapIdx[p] = heapIdx[i]!;
      heapCost[p] = heapCost[i]!;
      heapIdx[i] = ti;
      heapCost[i] = tc;
      i = p;
    }
  };

  const pop = (): number => {
    const top = heapIdx[0]!;
    heapSize--;
    if (heapSize > 0) {
      heapIdx[0] = heapIdx[heapSize]!;
      heapCost[0] = heapCost[heapSize]!;
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < heapSize && heapCost[l]! < heapCost[smallest]!) smallest = l;
        if (r < heapSize && heapCost[r]! < heapCost[smallest]!) smallest = r;
        if (smallest === i) break;
        const ti = heapIdx[i]!;
        const tc = heapCost[i]!;
        heapIdx[i] = heapIdx[smallest]!;
        heapCost[i] = heapCost[smallest]!;
        heapIdx[smallest] = ti;
        heapCost[smallest] = tc;
        i = smallest;
      }
    }
    return top;
  };

  push(startIdx, 0);
  const dirs = rotatedDirsForTeam(team);

  while (heapSize > 0) {
    const cIdx = pop();
    if (visited[cIdx]) continue;
    visited[cIdx] = 1;
    if (cIdx === targetIdx) break;

    const cx = cIdx % MAP_SIZE;
    const cz = Math.floor(cIdx / MAP_SIZE);
    const cc = cost[cIdx]!;

    for (const [dx, dz] of dirs) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (!inBounds(nx, nz)) continue;
      const nIdx = tileIndex(nx, nz);
      if (visited[nIdx]) continue;

      const stepCost = isSolidTile(tiles[nIdx]!) ? 100 : 135;
      const nc = cc + stepCost;
      if (nc < cost[nIdx]!) {
        cost[nIdx] = nc;
        firstStep[nIdx] = cIdx === startIdx ? nIdx : firstStep[cIdx]!;
        push(nIdx, nc);
      }
    }
  }

  const fIdx = firstStep[targetIdx]!;
  if (fIdx < 0) return null;
  return { x: fIdx % MAP_SIZE, z: Math.floor(fIdx / MAP_SIZE) };
}

function resolveAttackTarget(
  state: MatchState,
  attacker: PlayerState,
  rawTarget?: string,
): { kind: 'player'; seatId: SeatId } | { kind: 'bed'; team: TeamId } | null {
  const t = (rawTarget ?? '').trim().toLowerCase();

  // Explicit bed target: "bed", "bed_0", "red", "blue", "green", "yellow", etc.
  if (t === 'bed') {
    let bestTeam: TeamId | null = null;
    let bestDist = Infinity;
    for (const b of state.beds) {
      if (!b.alive || b.team === attacker.team) continue;
      const d = manhattan(attacker.x, attacker.z, b.x, b.z);
      if (d < bestDist) {
        bestDist = d;
        bestTeam = b.team;
      }
    }
    return bestTeam !== null ? { kind: 'bed', team: bestTeam } : null;
  }

  const bedMatch = /^bed[_-]?([0-3])$/.exec(t);
  if (bedMatch) {
    const bt = parseInt(bedMatch[1]!, 10) as TeamId;
    if (bt !== attacker.team && state.beds[bt]!.alive) {
      return { kind: 'bed', team: bt };
    }
    return null;
  }

  for (let team = 0; team < TEAM_COUNT; team++) {
    const name = TEAM_NAMES[team]!.toLowerCase();
    if (t === name || t === `${name}_bed` || t === `${name}bed`) {
      if (team !== attacker.team && state.beds[team]!.alive) {
        return { kind: 'bed', team: team as TeamId };
      }
      return null;
    }
  }

  // Explicit enemy player tag (must be alive AND visible within visionRadius)
  if (t.length > 0) {
    const found = state.players.find(
      (p) =>
        p.tag.toLowerCase() === t &&
        p.team !== attacker.team &&
        p.status === 'alive' &&
        isPointVisibleToSeat(state, attacker.seatId, p.x, p.z),
    );
    if (found) return { kind: 'player', seatId: found.seatId };
    return null;
  }

  // Omitted target: prioritize nearest visible alive enemy within range; else nearby alive enemy bed
  let bestEnemy: PlayerState | null = null;
  let bestEnemyDist = Infinity;
  for (const p of state.players) {
    if (p.team === attacker.team || p.status !== 'alive') continue;
    if (!isPointVisibleToSeat(state, attacker.seatId, p.x, p.z)) continue;
    const d = manhattan(attacker.x, attacker.z, p.x, p.z);
    if (d < bestEnemyDist) {
      bestEnemyDist = d;
      bestEnemy = p;
    }
  }

  let bestBed: BedState | null = null;
  let bestBedDist = Infinity;
  for (const b of state.beds) {
    if (!b.alive || b.team === attacker.team) continue;
    const d = manhattan(attacker.x, attacker.z, b.x, b.z);
    if (d < bestBedDist) {
      bestBedDist = d;
      bestBed = b;
    }
  }

  if (bestBed && bestBedDist <= state.config.meleeRange && (!bestEnemy || bestEnemyDist > state.config.meleeRange)) {
    return { kind: 'bed', team: bestBed.team };
  }
  if (bestEnemy) return { kind: 'player', seatId: bestEnemy.seatId };
  if (bestBed && bestBedDist <= state.config.attackGapCloseSteps + state.config.meleeRange) {
    return { kind: 'bed', team: bestBed.team };
  }
  return null;
}

export function computeStandings(state: MatchState): TeamStanding[] {
  const rows: Omit<TeamStanding, 'rank'>[] = [];
  for (let t = 0; t < TEAM_COUNT; t++) {
    const team = t as TeamId;
    const sids = seatsOfTeam(team);
    const p0 = state.players[sids[0]]!;
    const p1 = state.players[sids[1]]!;
    const activePlayers =
      (p0.status !== 'eliminated' ? 1 : 0) + (p1.status !== 'eliminated' ? 1 : 0);
    const alivePlayers = (p0.status === 'alive' ? 1 : 0) + (p1.status === 'alive' ? 1 : 0);
    const bed = state.beds[team]!;
    rows.push({
      team,
      teamName: TEAM_NAMES[team],
      activePlayers,
      alivePlayers,
      bedAlive: bed.alive,
      bedShield: bed.shield,
      bedsBroken: p0.stats.bedsBroken + p1.stats.bedsBroken,
      finalKills: p0.stats.finalKills + p1.stats.finalKills,
      kills: p0.stats.kills + p1.stats.kills,
      voidKills: p0.stats.voidKills + p1.stats.voidKills,
      gold: (p0.status === 'alive' ? p0.gold : 0) + (p1.status === 'alive' ? p1.gold : 0),
    });
  }

  rows.sort((a, b) => {
    if (b.activePlayers !== a.activePlayers) return b.activePlayers - a.activePlayers;
    if (Number(b.bedAlive) !== Number(a.bedAlive)) return Number(b.bedAlive) - Number(a.bedAlive);
    if (b.bedsBroken !== a.bedsBroken) return b.bedsBroken - a.bedsBroken;
    if (b.finalKills !== a.finalKills) return b.finalKills - a.finalKills;
    if (b.kills !== a.kills) return b.kills - a.kills;
    if (b.gold !== a.gold) return b.gold - a.gold;
    return a.team - b.team;
  });

  return rows.map((r, idx) => ({ rank: idx + 1, ...r }));
}

function compareStandingsMetricOnly(a: TeamStanding, b: TeamStanding): number {
  if (a.activePlayers !== b.activePlayers) return a.activePlayers - b.activePlayers;
  if (Number(a.bedAlive) !== Number(b.bedAlive)) return Number(a.bedAlive) - Number(b.bedAlive);
  if (a.bedsBroken !== b.bedsBroken) return a.bedsBroken - b.bedsBroken;
  if (a.finalKills !== b.finalKills) return a.finalKills - b.finalKills;
  if (a.kills !== b.kills) return a.kills - b.kills;
  if (a.gold !== b.gold) return a.gold - b.gold;
  return 0;
}

export function computeStateHash(state: MatchState): string {
  const canonical = {
    seed: state.seed,
    beat: state.beat,
    suddenDeathTriggered: state.suddenDeathTriggered,
    finished: state.finished,
    tiles: state.tiles,
    players: state.players.map((p) => ({
      s: p.seatId,
      x: p.x,
      z: p.z,
      hp: p.hp,
      st: p.status,
      rt: p.respawnTimer,
      g: p.gold,
      sw: p.hasGoldSword,
      b: p.bombs,
      stats: p.stats,
    })),
    beds: state.beds.map((b) => ({
      t: b.team,
      a: b.alive,
      sh: b.shield,
      ba: b.brokenAtBeat,
      bb: b.brokenBySeat,
    })),
    goldPads: state.goldPads.map((g) => ({ id: g.id, g: g.gold })),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 16);
}

export interface StepBeatResult {
  beat: number;
  tileDiffs: TileDiff[];
  events: MatchEvent[];
  teamChat: [ChatMessage[], ChatMessage[], ChatMessage[], ChatMessage[]];
  globalChat: ChatMessage[];
  stateHash: string;
}

export function stepBeat(state: MatchState, rawActions: readonly SeatAction[]): StepBeatResult {
  if (state.finished) {
    return {
      beat: state.beat,
      tileDiffs: [],
      events: [],
      teamChat: [[], [], [], []],
      globalChat: [],
      stateHash: computeStateHash(state),
    };
  }
  if (rawActions.length !== SEAT_COUNT) {
    throw new Error(`Expected ${SEAT_COUNT} seat actions, got ${rawActions.length}`);
  }

  state.beat += 1;
  const beat = state.beat;
  const tileDiffs: TileDiff[] = [];
  const events: MatchEvent[] = [];
  const beatTeamChat: [ChatMessage[], ChatMessage[], ChatMessage[], ChatMessage[]] = [
    [],
    [],
    [],
    [],
  ];
  const beatGlobalChat: ChatMessage[] = [];

  // 1. Sudden Death Check (Beat 35: ALL BEDS SHATTER!)
  if (beat === state.config.suddenDeathBeat && !state.suddenDeathTriggered) {
    state.suddenDeathTriggered = true;
    const shatteredTeams: string[] = [];
    for (const bed of state.beds) {
      if (bed.alive) {
        bed.alive = false;
        bed.shield = false;
        bed.brokenAtBeat = beat;
        bed.brokenBySeat = null;
        setTile(state, bed.x, bed.z, islandTileForTeam(bed.team), tileDiffs);
        eliminateRespawningOnTeam(state, bed.team);
        shatteredTeams.push(TEAM_NAMES[bed.team]);
      }
    }
    events.push({
      beat,
      kind: 'sudden_death',
      detail:
        shatteredTeams.length > 0
          ? `SUDDEN DEATH! ALL BEDS SHATTER! (${shatteredTeams.join(', ')})`
          : 'SUDDEN DEATH! (All beds already destroyed!)',
    });
  }

  // 2. Respawn Tick
  for (const p of state.players) {
    if (p.status !== 'respawning') continue;
    if (!state.beds[p.team]!.alive) {
      p.status = 'eliminated';
      p.respawnTimer = 0;
      continue;
    }
    p.respawnTimer -= 1;
    if (p.respawnTimer <= 0) {
      const spawn = TEAM_ISLANDS[p.team].spawns[p.seatId % 2]!;
      p.x = spawn.x;
      p.z = spawn.z;
      p.hp = p.maxHp;
      p.hasGoldSword = false;
      p.bombs = 0;
      p.gold = 0;
      p.status = 'alive';
      p.respawnTimer = 0;
      events.push({
        beat,
        kind: 'respawn',
        actorSeat: p.seatId,
        x: p.x,
        z: p.z,
        detail: `${p.tag} respawned at (${p.x},${p.z}) with 3/3 hearts`,
      });
    }
  }

  // 3. Chat Delivery (strict team isolation for chat_team, public for chat_all)
  for (let s = 0; s < SEAT_COUNT; s++) {
    const p = state.players[s]!;
    if (p.status === 'eliminated') continue;
    const act = rawActions[s]!;
    const tc = sanitizeChatText(act.chat_team);
    if (tc) {
      const msg: ChatMessage = { beat, seatId: p.seatId, tag: p.tag, team: p.team, text: tc };
      state.teamChat[p.team].push(msg);
      beatTeamChat[p.team].push(msg);
    }
    const gc = sanitizeChatText(act.chat_all);
    if (gc) {
      const msg: ChatMessage = { beat, seatId: p.seatId, tag: p.tag, team: p.team, text: gc };
      state.globalChat.push(msg);
      beatGlobalChat.push(msg);
    }
  }

  // 4. Gold Pad Spawn (+1/beat up to cap 6) & Start-of-Beat Auto-Collection
  for (const pad of state.goldPads) {
    if (pad.gold < pad.maxGold) {
      pad.gold += 1;
    }
  }
  collectNearbyGoldPads(state, events);

  // Beat-rotated seat order for fair tie-breaking
  const seatOrder: SeatId[] = [];
  for (let i = 0; i < SEAT_COUNT; i++) {
    seatOrder.push(((beat + i) % SEAT_COUNT) as SeatId);
  }

  // 5. Economy & Teamwork Phase: resolve `give` first so same-beat pooling -> `buy` works!
  for (const sid of seatOrder) {
    const p = state.players[sid]!;
    const act = rawActions[sid]!;
    if (p.status !== 'alive' || act.op !== 'give') continue;

    const mate = state.players[teammateOfSeat(sid)]!;
    if (mate.status !== 'alive') {
      events.push({
        beat,
        kind: 'action_failed',
        actorSeat: sid,
        reason: 'teammate_not_alive',
        detail: `${p.tag} cannot give gold: ${mate.tag} is not alive`,
      });
      continue;
    }
    const bothHome =
      isOnHomeIsland(p.team, p.x, p.z) && isOnHomeIsland(mate.team, mate.x, mate.z);
    const inRange = manhattan(p.x, p.z, mate.x, mate.z) <= state.config.giveRange;
    if (!bothHome && !inRange) {
      events.push({
        beat,
        kind: 'action_failed',
        actorSeat: sid,
        reason: 'teammate_out_of_range',
        detail: `${p.tag} cannot give gold: ${mate.tag} is dist ${manhattan(p.x, p.z, mate.x, mate.z)} (> ${state.config.giveRange})`,
      });
      continue;
    }
    const req =
      typeof act.amount === 'number' && Number.isFinite(act.amount) && act.amount > 0
        ? Math.floor(act.amount)
        : Math.min(p.gold, 4);
    const amt = Math.min(req, p.gold);
    if (amt <= 0) {
      events.push({
        beat,
        kind: 'action_failed',
        actorSeat: sid,
        reason: 'no_gold',
        detail: `${p.tag} has 0g to give`,
      });
      continue;
    }
    p.gold -= amt;
    mate.gold += amt;
    p.stats.goldShared += amt;
    events.push({
      beat,
      kind: 'give',
      actorSeat: sid,
      targetSeat: mate.seatId,
      amount: amt,
      detail: `${p.tag} gave ${amt}g to ${mate.tag}`,
    });
  }

  // Resolve `buy` (Home Island only: sword 5g, shield 2g, bomb 4g)
  for (const sid of seatOrder) {
    const p = state.players[sid]!;
    const act = rawActions[sid]!;
    if (p.status !== 'alive' || act.op !== 'buy') continue;

    if (!isOnHomeIsland(p.team, p.x, p.z)) {
      events.push({
        beat,
        kind: 'action_failed',
        actorSeat: sid,
        reason: 'not_on_home_island',
        detail: `${p.tag} tried to buy ${act.item ?? '?'} away from Home Island`,
      });
      continue;
    }
    const item = act.item as ShopItemId | undefined;
    if (!item || !(item in SHOP_COSTS)) {
      events.push({
        beat,
        kind: 'action_failed',
        actorSeat: sid,
        reason: 'invalid_item',
        detail: `${p.tag} tried to buy unknown item "${String(act.item)}"`,
      });
      continue;
    }
    const cost = SHOP_COSTS[item];
    if (p.gold < cost) {
      events.push({
        beat,
        kind: 'action_failed',
        actorSeat: sid,
        reason: 'insufficient_gold',
        detail: `${p.tag} cannot afford ${item} (needs ${cost}g, has ${p.gold}g)`,
      });
      continue;
    }

    if (item === 'sword') {
      if (p.hasGoldSword) {
        events.push({
          beat,
          kind: 'action_failed',
          actorSeat: sid,
          reason: 'already_has_sword',
          detail: `${p.tag} already has a Gold Sword`,
        });
        continue;
      }
      p.gold -= cost;
      p.hasGoldSword = true;
      p.stats.swordsBought += 1;
      events.push({
        beat,
        kind: 'buy',
        actorSeat: sid,
        item: 'sword',
        amount: cost,
        detail: `${p.tag} bought Gold Sword (2 dmg) for ${cost}g`,
      });
    } else if (item === 'shield') {
      const bed = state.beds[p.team]!;
      if (!bed.alive) {
        events.push({
          beat,
          kind: 'action_failed',
          actorSeat: sid,
          reason: 'bed_already_broken',
          detail: `${p.tag} cannot buy shield: bed is already destroyed`,
        });
        continue;
      }
      if (bed.shield) {
        events.push({
          beat,
          kind: 'action_failed',
          actorSeat: sid,
          reason: 'bed_already_shielded',
          detail: `${p.tag} cannot buy shield: bed already has a shield`,
        });
        continue;
      }
      p.gold -= cost;
      bed.shield = true;
      p.stats.shieldsBought += 1;
      events.push({
        beat,
        kind: 'buy',
        actorSeat: sid,
        item: 'shield',
        amount: cost,
        detail: `${p.tag} bought Bed Shield for ${cost}g`,
      });
    } else if (item === 'bomb') {
      p.gold -= cost;
      p.bombs += 1;
      events.push({
        beat,
        kind: 'buy',
        actorSeat: sid,
        item: 'bomb',
        amount: cost,
        detail: `${p.tag} bought a Bomb (now holds ${p.bombs}) for ${cost}g`,
      });
    }
  }

  // 6. Movement & Bridging Phase (interleaved 4 steps/beat)
  const moveStopped = new Uint8Array(SEAT_COUNT);
  for (let stepIdx = 0; stepIdx < state.config.moveStepsPerBeat; stepIdx++) {
    for (let i = 0; i < SEAT_COUNT; i++) {
      const sid = ((beat + stepIdx + i) % SEAT_COUNT) as SeatId;
      if (moveStopped[sid]) continue;
      const p = state.players[sid]!;
      const act = rawActions[sid]!;
      if (p.status !== 'alive') continue;
      if (act.op !== 'move' && act.op !== 'bridge') continue;

      const tx = typeof act.x === 'number' && Number.isFinite(act.x)
        ? Math.max(0, Math.min(MAP_SIZE - 1, Math.round(act.x)))
        : p.x;
      const tz = typeof act.z === 'number' && Number.isFinite(act.z)
        ? Math.max(0, Math.min(MAP_SIZE - 1, Math.round(act.z)))
        : p.z;

      if (p.x === tx && p.z === tz) {
        moveStopped[sid] = 1;
        continue;
      }

      if (act.op === 'move') {
        const next = findNextStepSolid(state.tiles, p.x, p.z, tx, tz, p.team);
        if (!next) {
          moveStopped[sid] = 1;
          continue;
        }
        p.x = next.x;
        p.z = next.z;
        collectNearbyGoldPads(state, events);
      } else {
        // bridge: moves along shortest path, spending 1g per void tile crossed
        const next = findNextStepBridge(state.tiles, p.x, p.z, tx, tz, p.team);
        if (!next) {
          moveStopped[sid] = 1;
          continue;
        }
        const nTile = state.tiles[tileIndex(next.x, next.z)]!;
        if (nTile === 'void') {
          if (p.gold < 1) {
            moveStopped[sid] = 1;
            continue;
          }
          p.gold -= 1;
          p.stats.blocksPlaced += 1;
          setTile(state, next.x, next.z, woolTileForTeam(p.team), tileDiffs);
          events.push({
            beat,
            kind: 'bridge_place',
            actorSeat: sid,
            x: next.x,
            z: next.z,
            detail: `${p.tag} bridged (${next.x},${next.z}) (-1g, ${p.gold}g left)`,
          });
        }
        p.x = next.x;
        p.z = next.z;
        collectNearbyGoldPads(state, events);
      }
    }
  }

  // 7. Void Traps (`break (x, z)`) — breaks a wool tile within dist <= 2 (not own feet)
  for (const sid of seatOrder) {
    const p = state.players[sid]!;
    const act = rawActions[sid]!;
    if (p.status !== 'alive' || act.op !== 'break') continue;

    const tx = typeof act.x === 'number' && Number.isFinite(act.x) ? Math.round(act.x) : -1;
    const tz = typeof act.z === 'number' && Number.isFinite(act.z) ? Math.round(act.z) : -1;
    if (!inBounds(tx, tz)) {
      events.push({
        beat,
        kind: 'action_failed',
        actorSeat: sid,
        reason: 'out_of_bounds',
        detail: `${p.tag} break target out of bounds`,
      });
      continue;
    }
    if (tx === p.x && tz === p.z) {
      events.push({
        beat,
        kind: 'action_failed',
        actorSeat: sid,
        reason: 'cannot_break_own_tile',
        detail: `${p.tag} cannot break tile under own feet (${tx},${tz})`,
      });
      continue;
    }
    if (manhattan(p.x, p.z, tx, tz) > state.config.breakRange) {
      events.push({
        beat,
        kind: 'action_failed',
        actorSeat: sid,
        reason: 'out_of_range',
        detail: `${p.tag} break (${tx},${tz}) out of range (> ${state.config.breakRange})`,
      });
      continue;
    }
    const targetTile = state.tiles[tileIndex(tx, tz)]!;
    if (!isWoolTile(targetTile)) {
      events.push({
        beat,
        kind: 'action_failed',
        actorSeat: sid,
        reason: 'not_wool',
        detail: `${p.tag} cannot break non-wool tile ${targetTile} at (${tx},${tz})`,
      });
      continue;
    }

    setTile(state, tx, tz, 'void', tileDiffs);
    p.stats.blocksBroken += 1;
    events.push({
      beat,
      kind: 'tile_break',
      actorSeat: sid,
      x: tx,
      z: tz,
      detail: `${p.tag} broke wool bridge at (${tx},${tz})`,
    });

    // Anyone standing on (tx, tz) falls into the void immediately!
    for (const victim of state.players) {
      if (victim.status === 'alive' && victim.x === tx && victim.z === tz) {
        killPlayer(state, victim, sid, true, 'void trap', events);
      }
    }
  }

  // 8. Bombs (`bomb (x, z)`) — dist <= 4, blasts 3×3 area!
  for (const sid of seatOrder) {
    const p = state.players[sid]!;
    const act = rawActions[sid]!;
    if (p.status !== 'alive' || act.op !== 'bomb') continue;

    if (p.bombs < 1) {
      events.push({
        beat,
        kind: 'action_failed',
        actorSeat: sid,
        reason: 'no_bombs',
        detail: `${p.tag} tried to bomb with 0 bombs`,
      });
      continue;
    }
    const tx = typeof act.x === 'number' && Number.isFinite(act.x) ? Math.round(act.x) : -1;
    const tz = typeof act.z === 'number' && Number.isFinite(act.z) ? Math.round(act.z) : -1;
    if (!inBounds(tx, tz) || manhattan(p.x, p.z, tx, tz) > state.config.bombRange) {
      events.push({
        beat,
        kind: 'action_failed',
        actorSeat: sid,
        reason: 'bomb_out_of_range',
        detail: `${p.tag} bomb (${tx},${tz}) out of range (max ${state.config.bombRange})`,
      });
      continue;
    }

    p.bombs -= 1;
    p.stats.bombsUsed += 1;

    let woolDestroyed = 0;
    const voidedCoords = new Set<number>();
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bx = tx + dx;
        const bz = tz + dz;
        if (!inBounds(bx, bz)) continue;
        const idx = tileIndex(bx, bz);
        if (isWoolTile(state.tiles[idx]!)) {
          setTile(state, bx, bz, 'void', tileDiffs);
          voidedCoords.add(idx);
          woolDestroyed += 1;
        }
      }
    }

    events.push({
      beat,
      kind: 'bomb_blast',
      actorSeat: sid,
      x: tx,
      z: tz,
      amount: woolDestroyed,
      detail: `${p.tag} detonated BOMB at (${tx},${tz}) [3×3 blast, ${woolDestroyed} wool destroyed]`,
    });

    // Any player standing on destroyed wool falls into the void!
    for (const victim of state.players) {
      if (victim.status !== 'alive') continue;
      if (voidedCoords.has(tileIndex(victim.x, victim.z))) {
        killPlayer(
          state,
          victim,
          victim.team === p.team ? null : sid,
          true,
          'bomb bridge blast',
          events,
        );
      }
    }

    // Enemy beds inside 3×3 blast lose shield or are destroyed!
    for (const bed of state.beds) {
      if (!bed.alive || bed.team === p.team) continue;
      if (Math.abs(bed.x - tx) <= 1 && Math.abs(bed.z - tz) <= 1) {
        damageBed(state, bed, sid, 'bomb', tileDiffs, events);
      }
    }

    // Enemy players still alive inside 3×3 blast take 2 hearts splash damage!
    for (const victim of state.players) {
      if (victim.status !== 'alive' || victim.team === p.team) continue;
      if (Math.abs(victim.x - tx) <= 1 && Math.abs(victim.z - tz) <= 1) {
        victim.hp = Math.max(0, victim.hp - state.config.bombSplashDamage);
        events.push({
          beat,
          kind: 'attack_hit',
          actorSeat: sid,
          targetSeat: victim.seatId,
          amount: state.config.bombSplashDamage,
          detail: `${p.tag} bomb splashed ${victim.tag} for ${state.config.bombSplashDamage} dmg (${victim.hp}/${victim.maxHp} HP)`,
        });
        if (victim.hp <= 0) {
          killPlayer(state, victim, sid, false, 'bomb blast', events);
        }
      }
    }
  }

  // 9. Melee Combat & Bed Attacks (`attack [target]`)
  // 9a. Resolve target & gap-close up to 3 solid tiles
  const resolvedAttacks: Array<{
    attackerSeat: SeatId;
    resolved: { kind: 'player'; seatId: SeatId } | { kind: 'bed'; team: TeamId };
  }> = [];

  for (const sid of seatOrder) {
    const p = state.players[sid]!;
    const act = rawActions[sid]!;
    if (p.status !== 'alive' || act.op !== 'attack') continue;

    const resolved = resolveAttackTarget(state, p, act.target);
    if (!resolved) {
      events.push({
        beat,
        kind: 'action_failed',
        actorSeat: sid,
        reason: 'no_valid_attack_target',
        detail: `${p.tag} has no valid visible attack target${act.target ? ` (${act.target})` : ''}`,
      });
      continue;
    }

    const goal =
      resolved.kind === 'player'
        ? { x: state.players[resolved.seatId]!.x, z: state.players[resolved.seatId]!.z }
        : { x: state.beds[resolved.team]!.x, z: state.beds[resolved.team]!.z };

    for (let step = 0; step < state.config.attackGapCloseSteps; step++) {
      if (manhattan(p.x, p.z, goal.x, goal.z) <= 1) break;
      const next = findNextStepSolid(state.tiles, p.x, p.z, goal.x, goal.z, p.team);
      if (!next) break;
      p.x = next.x;
      p.z = next.z;
      collectNearbyGoldPads(state, events);
    }

    resolvedAttacks.push({ attackerSeat: sid, resolved });
  }

  // 9b. Evaluate simultaneous melee strikes (all alive attackers in range strike simultaneously)
  const pendingPlayerHits: Array<{
    attackerSeat: SeatId;
    victimSeat: SeatId;
    dmg: number;
  }> = [];
  const pendingBedHits: Array<{
    attackerSeat: SeatId;
    bedTeam: TeamId;
  }> = [];

  for (const { attackerSeat, resolved } of resolvedAttacks) {
    const attacker = state.players[attackerSeat]!;
    if (attacker.status !== 'alive') continue;

    if (resolved.kind === 'player') {
      const victim = state.players[resolved.seatId]!;
      if (victim.status !== 'alive') continue;
      if (manhattan(attacker.x, attacker.z, victim.x, victim.z) <= state.config.meleeRange) {
        const dmg = attacker.hasGoldSword
          ? state.config.goldSwordDamage
          : state.config.basicSwordDamage;
        pendingPlayerHits.push({ attackerSeat, victimSeat: victim.seatId, dmg });
      }
    } else {
      const bed = state.beds[resolved.team]!;
      if (bed.alive && manhattan(attacker.x, attacker.z, bed.x, bed.z) <= state.config.meleeRange) {
        pendingBedHits.push({ attackerSeat, bedTeam: bed.team });
      }
    }
  }

  // Apply bed hits first or alongside player hits (so breaking a bed on the same beat makes kills final!)
  for (const hit of pendingBedHits) {
    const bed = state.beds[hit.bedTeam]!;
    damageBed(state, bed, hit.attackerSeat, 'melee', tileDiffs, events);
  }

  // Apply player melee hits (check void knockback on wool when hp <= 1!)
  for (const hit of pendingPlayerHits) {
    const attacker = state.players[hit.attackerSeat]!;
    const victim = state.players[hit.victimSeat]!;
    if (victim.status !== 'alive') continue;

    victim.hp = Math.max(0, victim.hp - hit.dmg);
    const victimOnWool = isWoolTile(state.tiles[tileIndex(victim.x, victim.z)]!);

    events.push({
      beat,
      kind: 'attack_hit',
      actorSeat: attacker.seatId,
      targetSeat: victim.seatId,
      amount: hit.dmg,
      detail: `${attacker.tag} hit ${victim.tag} with ${attacker.hasGoldSword ? 'Gold Sword' : 'Sword'} for ${hit.dmg} dmg (${victim.hp}/${victim.maxHp} HP)`,
    });

    if (victimOnWool && victim.hp <= 1) {
      killPlayer(state, victim, attacker.seatId, true, 'void knockback', events);
    } else if (victim.hp <= 0) {
      killPlayer(
        state,
        victim,
        attacker.seatId,
        false,
        attacker.hasGoldSword ? 'Gold Sword' : 'Sword',
        events,
      );
    }
  }

  // 10. Post-beat Gold Pad Auto-Collect
  collectNearbyGoldPads(state, events);

  // 11. Win / Match End Check
  const activeTeams = new Set<TeamId>();
  for (const p of state.players) {
    if (p.status !== 'eliminated') {
      activeTeams.add(p.team);
    }
  }

  if (activeTeams.size <= 1 || beat >= state.config.maxBeats) {
    const standings = computeStandings(state);
    const top1 = standings[0]!;
    const top2 = standings[1]!;
    const lastTeamStanding = activeTeams.size <= 1;
    const decisive = lastTeamStanding || compareStandingsMetricOnly(top1, top2) > 0;

    state.finished = true;
    state.finalResult = {
      winnerTeam: top1.team,
      winnerName: top1.teamName,
      reason: lastTeamStanding ? 'last_team_standing' : 'max_beats_tiebreak',
      lastTeamStanding,
      decisive,
      beatsPlayed: beat,
      standings,
    };

    events.push({
      beat,
      kind: 'match_end',
      targetTeam: top1.team,
      detail: `MATCH OVER! Winner: ${top1.teamName} (${lastTeamStanding ? 'LAST TEAM STANDING' : 'tiebreak'}) at beat ${beat}`,
    });
  }

  return {
    beat,
    tileDiffs,
    events,
    teamChat: beatTeamChat,
    globalChat: beatGlobalChat,
    stateHash: computeStateHash(state),
  };
}

/**
 * Runtime state invariant checker for tests & MCP server safety.
 */
export function assertStateInvariants(state: MatchState): void {
  if (state.tiles.length !== MAP_SIZE * MAP_SIZE) {
    throw new Error(`Invalid tile array length: ${state.tiles.length}`);
  }
  for (const p of state.players) {
    if (!inBounds(p.x, p.z)) {
      throw new Error(`Player ${p.tag} out of bounds: (${p.x},${p.z})`);
    }
    if (!Number.isInteger(p.gold) || p.gold < 0) {
      throw new Error(`Player ${p.tag} invalid gold: ${p.gold}`);
    }
    if (!Number.isInteger(p.bombs) || p.bombs < 0) {
      throw new Error(`Player ${p.tag} invalid bombs: ${p.bombs}`);
    }
    if (p.hp < 0 || p.hp > p.maxHp) {
      throw new Error(`Player ${p.tag} invalid hp: ${p.hp}/${p.maxHp}`);
    }
    if (p.status === 'alive') {
      const tile = state.tiles[tileIndex(p.x, p.z)]!;
      if (tile === 'void') {
        throw new Error(`Alive player ${p.tag} standing on void at (${p.x},${p.z})`);
      }
      if (p.hp <= 0) {
        throw new Error(`Alive player ${p.tag} has hp=${p.hp}`);
      }
    }
  }
  for (const bed of state.beds) {
    const tile = state.tiles[tileIndex(bed.x, bed.z)]!;
    if (bed.alive && tile !== `bed_${bed.team}`) {
      throw new Error(`Alive bed ${bed.team} tile mismatch: ${tile}`);
    }
    if (!bed.alive && tile === `bed_${bed.team}`) {
      throw new Error(`Broken bed ${bed.team} still has bed tile`);
    }
    if (!bed.alive && bed.shield) {
      throw new Error(`Broken bed ${bed.team} still has shield=true`);
    }
  }
  for (const pad of state.goldPads) {
    if (pad.gold < 0 || pad.gold > pad.maxGold) {
      throw new Error(`Gold pad ${pad.id} invalid gold=${pad.gold}/${pad.maxGold}`);
    }
  }
}
