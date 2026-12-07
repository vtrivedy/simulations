/**
 * Core deterministic 4-Team Minecraft BedWars simultaneous-beat voxel engine.
 */

import { isPointVisibleToSeat, observeSeat, type SeatObservation } from './fog.ts';
import {
  buildArena,
  inBounds,
  isOnHomeIsland,
  isWalkableTile,
  isWoolTile,
  islandTileForTeam,
  manhattan,
  tileIndex,
  woolTileForTeam,
} from './map-gen.ts';
import { fnv1a64Hex } from './rng.ts';
import {
  ARMOR_REDUCTION,
  DEFAULT_CONFIG,
  DEFENSE_SPECS,
  INVENTORY_ITEMS,
  MAP_SIZE,
  MAX_DEFENSE_LAYERS,
  SEAT_COUNT,
  SEAT_TAGS,
  SHOP_CATALOG,
  SWORD_DAMAGE,
  TEAM_COUNT,
  TEAM_NAMES,
  TEAM_UPGRADES,
  createEmptyInventory,
  createEmptyPlayerStats,
  teamOfSeat,
  teammateOfSeat,
  type BedwarsConfig,
  type ChatMessage,
  type CurrencyItemId,
  type FinalResult,
  type Inventory,
  type MatchEvent,
  type MatchState,
  type PlayerState,
  type Point,
  type SeatAction,
  type SeatId,
  type TeamId,
  type TeamStanding,
  type TileDiff,
  type TileKind,
} from './types.ts';

const CARDINAL_DIRS: readonly Point[] = [
  { x: 0, z: -1 },
  { x: 1, z: 0 },
  { x: 0, z: 1 },
  { x: -1, z: 0 },
];

const CURRENCY_ITEMS: readonly CurrencyItemId[] = ['iron', 'gold', 'diamond', 'emerald'];

function sanitizeChat(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.replace(/[\r\n]+/g, ' ').trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, 240);
}

export function createMatchState(
  seed: number,
  configOverrides?: Partial<BedwarsConfig>,
): MatchState {
  const config: BedwarsConfig = { ...DEFAULT_CONFIG, ...configOverrides };
  const arena = buildArena();

  const playersList: PlayerState[] = [];
  for (let s = 0; s < SEAT_COUNT; s++) {
    const seatId = s as SeatId;
    const team = teamOfSeat(seatId);
    const slot = (s % 2) as 0 | 1;
    const spawn = arena.islands[team].spawns[slot];
    playersList.push({
      seatId,
      tag: SEAT_TAGS[seatId],
      team,
      spawnX: spawn.x,
      spawnZ: spawn.z,
      x: spawn.x,
      z: spawn.z,
      hp: config.maxHp,
      maxHp: config.maxHp,
      status: 'alive',
      respawnTimer: 0,
      swordTier: 0,
      armorTier: 0,
      hasPickaxe: false,
      inv: createEmptyInventory(),
      stats: createEmptyPlayerStats(),
    });
  }

  return {
    seed: (seed | 0) >>> 0,
    config,
    beat: 0,
    suddenDeathTriggered: false,
    finished: false,
    finalResult: null,
    tiles: arena.tiles,
    islands: arena.islands,
    beds: arena.beds,
    generators: arena.generators,
    chests: arena.chests,
    upgrades: [
      { sharpness: false, protection: false, forge: false },
      { sharpness: false, protection: false, forge: false },
      { sharpness: false, protection: false, forge: false },
      { sharpness: false, protection: false, forge: false },
    ],
    players: playersList as [
      PlayerState,
      PlayerState,
      PlayerState,
      PlayerState,
      PlayerState,
      PlayerState,
      PlayerState,
      PlayerState,
    ],
    events: [],
    teamChat: [[], [], [], []],
    globalChat: [],
  };
}

/**
 * Computes a deterministic 64-bit hex hash of the full MatchState.
 */
export function computeStateHash(state: MatchState): string {
  const parts: string[] = [
    `s:${state.seed}`,
    `b:${state.beat}`,
    `sd:${state.suddenDeathTriggered ? 1 : 0}`,
    `f:${state.finished ? 1 : 0}`,
    `t:${state.tiles.join(',')}`,
  ];

  for (const bed of state.beds) {
    parts.push(
      `bed:${bed.team}:${bed.alive ? 1 : 0}:${bed.brokenAtBeat ?? -1}:${bed.brokenBySeat ?? -1}:${bed.defenseLayers.map((l) => `${l.kind}:${l.hp}`).join('|')}`,
    );
  }
  for (const g of state.generators) {
    parts.push(`g:${g.id}:${g.iron},${g.gold},${g.diamond},${g.emerald}`);
  }
  for (const c of state.chests) {
    parts.push(`c:${c.team}:${INVENTORY_ITEMS.map((k) => c.inv[k]).join(',')}`);
  }
  for (let t = 0; t < TEAM_COUNT; t++) {
    const u = state.upgrades[t]!;
    parts.push(`u:${t}:${u.sharpness ? 1 : 0}${u.protection ? 1 : 0}${u.forge ? 1 : 0}`);
  }
  for (const p of state.players) {
    parts.push(
      `p:${p.seatId}:${p.x},${p.z}:${p.hp}:${p.status}:${p.respawnTimer}:${p.swordTier}:${p.armorTier}:${p.hasPickaxe ? 1 : 0}:${INVENTORY_ITEMS.map((k) => p.inv[k]).join(',')}:${p.stats.kills},${p.stats.finalKills},${p.stats.voidKills},${p.stats.deaths},${p.stats.bedsBroken}`,
    );
  }
  return fnv1a64Hex(parts.join(';'));
}

function isWalkableForSeatZeroLeak(
  state: MatchState,
  seatId: SeatId,
  x: number,
  z: number,
): boolean {
  const tile = state.tiles[tileIndex(x, z)]!;
  if (!isWalkableTile(tile)) return false;
  if (isWoolTile(tile) && !isPointVisibleToSeat(state, seatId, x, z)) {
    // Zero-leak: cannot pathfind using unseen wool bridges outside visionRadius
    return false;
  }
  return true;
}

/**
 * Zero-leak BFS shortest walkable path from (startX, startZ) toward (targetX, targetZ).
 * If (targetX, targetZ) is unreachable or unwalkable, targets the reachable tile
 * minimizing Manhattan distance to (targetX, targetZ).
 */
export function findWalkablePath(
  state: MatchState,
  seatId: SeatId,
  startX: number,
  startZ: number,
  targetX: number,
  targetZ: number,
): Point[] {
  const total = MAP_SIZE * MAP_SIZE;
  const startIdx = tileIndex(startX, startZ);
  const targetIdx = tileIndex(targetX, targetZ);
  if (startIdx === targetIdx) return [];

  const visited = new Uint8Array(total);
  const parent = new Int32Array(total).fill(-1);
  const queue = new Int32Array(total);

  let head = 0;
  let tail = 0;
  visited[startIdx] = 1;
  queue[tail++] = startIdx;

  let bestIdx = startIdx;
  let bestDist = manhattan(startX, startZ, targetX, targetZ);

  while (head < tail) {
    const cur = queue[head++]!;
    if (cur === targetIdx) {
      bestIdx = cur;
      break;
    }
    const cx = cur % MAP_SIZE;
    const cz = (cur - cx) / MAP_SIZE;

    for (const d of CARDINAL_DIRS) {
      const nx = cx + d.x;
      const nz = cz + d.z;
      if (!inBounds(nx, nz)) continue;
      const nIdx = tileIndex(nx, nz);
      if (visited[nIdx]) continue;
      if (!isWalkableForSeatZeroLeak(state, seatId, nx, nz)) continue;

      visited[nIdx] = 1;
      parent[nIdx] = cur;
      queue[tail++] = nIdx;

      const dist = manhattan(nx, nz, targetX, targetZ);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = nIdx;
      }
    }
  }

  if (bestIdx === startIdx) return [];

  const path: Point[] = [];
  let cur = bestIdx;
  while (cur !== startIdx && cur !== -1) {
    const x = cur % MAP_SIZE;
    const z = (cur - x) / MAP_SIZE;
    path.push({ x, z });
    cur = parent[cur]!;
  }
  path.reverse();
  return path;
}

/**
 * Zero-leak Dijkstra path for bridging: prefers visible walkable tiles (cost 10)
 * over void/unseen-wool tiles (cost 12) so players reuse visible bridges when comparable
 * and build clean straight/staircase bridges across void.
 */
export function findBridgePath(
  state: MatchState,
  seatId: SeatId,
  startX: number,
  startZ: number,
  targetX: number,
  targetZ: number,
): Point[] {
  const total = MAP_SIZE * MAP_SIZE;
  const startIdx = tileIndex(startX, startZ);
  const targetIdx = tileIndex(targetX, targetZ);
  if (startIdx === targetIdx) return [];

  const INF = 1e9;
  const dist = new Int32Array(total).fill(INF);
  const parent = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);

  // Small binary heap (priority queue) over 1764 cells
  const heapIdx = new Int32Array(total * 2);
  const heapCost = new Int32Array(total * 2);
  let heapSize = 0;

  const push = (idx: number, cost: number) => {
    let i = heapSize++;
    heapIdx[i] = idx;
    heapCost[i] = cost;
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

  dist[startIdx] = 0;
  push(startIdx, 0);

  while (heapSize > 0) {
    const cur = pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (cur === targetIdx) break;

    const cx = cur % MAP_SIZE;
    const cz = (cur - cx) / MAP_SIZE;
    const baseCost = dist[cur]!;

    for (const d of CARDINAL_DIRS) {
      const nx = cx + d.x;
      const nz = cz + d.z;
      if (!inBounds(nx, nz)) continue;
      const nIdx = tileIndex(nx, nz);
      if (closed[nIdx]) continue;
      const stepCost = isWalkableForSeatZeroLeak(state, seatId, nx, nz) ? 10 : 12;
      const nc = baseCost + stepCost;
      if (nc < dist[nIdx]!) {
        dist[nIdx] = nc;
        parent[nIdx] = cur;
        push(nIdx, nc);
      }
    }
  }

  if (parent[targetIdx] === -1) return [];
  const path: Point[] = [];
  let cur = targetIdx;
  while (cur !== startIdx && cur !== -1) {
    const x = cur % MAP_SIZE;
    const z = (cur - x) / MAP_SIZE;
    path.push({ x, z });
    cur = parent[cur]!;
  }
  path.reverse();
  return path;
}

function collectGenerators(state: MatchState, beatEvents: MatchEvent[]): void {
  const collectRange = state.config.genCollectRange;
  for (let gi = 0; gi < state.generators.length; gi++) {
    const gen = state.generators[gi]!;
    if (gen.iron === 0 && gen.gold === 0 && gen.diamond === 0 && gen.emerald === 0) {
      continue;
    }

    const eligible: PlayerState[] = [];
    for (const p of state.players) {
      if (p.status !== 'alive') continue;
      if (manhattan(p.x, p.z, gen.x, gen.z) <= collectRange) {
        eligible.push(p);
      }
    }
    if (eligible.length === 0) continue;

    // Fair deterministic split with beat+genIndex rotation for remainders
    const k = eligible.length;
    const startOffset = (state.beat + gi) % k;
    const ordered: PlayerState[] = [];
    for (let i = 0; i < k; i++) {
      ordered.push(eligible[(startOffset + i) % k]!);
    }

    const distribute = (key: CurrencyItemId) => {
      const total = gen[key];
      if (total <= 0) return;
      const base = Math.floor(total / k);
      const rem = total % k;
      for (let i = 0; i < k; i++) {
        const share = base + (i < rem ? 1 : 0);
        if (share > 0) {
          const recipient = ordered[i]!;
          recipient.inv[key] += share;
          beatEvents.push({
            beat: state.beat,
            type: 'gen_collect',
            seatId: recipient.seatId,
            team: recipient.team,
            x: gen.x,
            z: gen.z,
            detail: `${recipient.tag} collected +${share} ${key} from ${gen.id}`,
          });
        }
      }
      gen[key] = 0;
    };

    distribute('iron');
    distribute('gold');
    distribute('diamond');
    distribute('emerald');
  }
}

function eliminateRespawningTeamMembers(
  state: MatchState,
  team: TeamId,
  beatEvents: MatchEvent[],
): void {
  for (const p of state.players) {
    if (p.team === team && p.status === 'respawning') {
      p.status = 'eliminated';
      p.respawnTimer = 0;
      p.hp = 0;
      beatEvents.push({
        beat: state.beat,
        type: 'kill',
        targetSeatId: p.seatId,
        targetTeam: p.team,
        detail: `${p.tag} was eliminated while respawning (bed destroyed)`,
        publicAnnouncement: true,
      });
    }
  }
}

function computeTeamResourceValue(state: MatchState, team: TeamId): number {
  const scoreInv = (inv: Inventory): number =>
    inv.iron * 4 +
    inv.gold * 16 +
    inv.diamond * 40 +
    inv.emerald * 60 +
    inv.wool * 1 +
    inv.endstone * 24 +
    inv.obsidian * 60 +
    inv.tnt * 64 +
    inv.pearl * 240 +
    inv.gapple * 48;

  let val = scoreInv(state.chests[team].inv);
  const up = state.upgrades[team];
  if (up.sharpness) val += 160;
  if (up.protection) val += 160;
  if (up.forge) val += 120;

  for (const p of state.players) {
    if (p.team !== team) continue;
    if (p.status !== 'eliminated') {
      val += scoreInv(p.inv);
      val += p.swordTier * 60 + p.armorTier * 100 + (p.hasPickaxe ? 40 : 0);
    }
  }
  return val;
}

export function computeStandings(state: MatchState): TeamStanding[] {
  const standings: TeamStanding[] = [];
  for (let t = 0; t < TEAM_COUNT; t++) {
    const team = t as TeamId;
    let alivePlayers = 0;
    let respawnablePlayers = 0;
    let bedsBroken = 0;
    let finalKills = 0;
    let kills = 0;
    let voidKills = 0;

    for (const p of state.players) {
      if (p.team !== team) continue;
      if (p.status === 'alive') alivePlayers++;
      if (p.status !== 'eliminated') respawnablePlayers++;
      bedsBroken += p.stats.bedsBroken;
      finalKills += p.stats.finalKills;
      kills += p.stats.kills;
      voidKills += p.stats.voidKills;
    }

    standings.push({
      team,
      name: TEAM_NAMES[team],
      alivePlayers,
      respawnablePlayers,
      bedAlive: state.beds[team].alive,
      bedsBroken,
      finalKills,
      kills,
      voidKills,
      resourceValue: computeTeamResourceValue(state, team),
    });
  }

  standings.sort((a, b) => {
    if (b.respawnablePlayers !== a.respawnablePlayers) {
      return b.respawnablePlayers - a.respawnablePlayers;
    }
    if (b.alivePlayers !== a.alivePlayers) {
      return b.alivePlayers - a.alivePlayers;
    }
    if (b.bedAlive !== a.bedAlive) {
      return (b.bedAlive ? 1 : 0) - (a.bedAlive ? 1 : 0);
    }
    if (b.bedsBroken !== a.bedsBroken) {
      return b.bedsBroken - a.bedsBroken;
    }
    if (b.finalKills !== a.finalKills) {
      return b.finalKills - a.finalKills;
    }
    if (b.kills !== a.kills) {
      return b.kills - a.kills;
    }
    if (b.resourceValue !== a.resourceValue) {
      return b.resourceValue - a.resourceValue;
    }
    return a.team - b.team;
  });

  return standings;
}

export interface StepBeatResult {
  readonly beat: number;
  readonly tileDiffs: readonly TileDiff[];
  readonly events: readonly MatchEvent[];
  readonly teamChat: readonly [
    readonly ChatMessage[],
    readonly ChatMessage[],
    readonly ChatMessage[],
    readonly ChatMessage[],
  ];
  readonly globalChat: readonly ChatMessage[];
  readonly stateHash: string;
  readonly finished: boolean;
  readonly finalResult: FinalResult | null;
}

export function stepBeat(state: MatchState, rawActions: readonly SeatAction[]): StepBeatResult {
  if (state.finished) {
    throw new Error(`Match already finished at beat ${state.beat}`);
  }
  if (rawActions.length !== SEAT_COUNT) {
    throw new Error(`Expected ${SEAT_COUNT} seat actions, got ${rawActions.length}`);
  }

  const prevTiles: TileKind[] = state.tiles.slice();
  const beatEvents: MatchEvent[] = [];
  const beatTeamChat: [ChatMessage[], ChatMessage[], ChatMessage[], ChatMessage[]] = [
    [],
    [],
    [],
    [],
  ];
  const beatGlobalChat: ChatMessage[] = [];

  // Phase 1: Advance beat & process respawns
  state.beat += 1;

  for (const p of state.players) {
    if (p.status === 'respawning') {
      if (!state.beds[p.team].alive) {
        p.status = 'eliminated';
        p.respawnTimer = 0;
        p.hp = 0;
      } else {
        p.respawnTimer -= 1;
        if (p.respawnTimer <= 0) {
          p.status = 'alive';
          p.respawnTimer = 0;
          p.x = p.spawnX;
          p.z = p.spawnZ;
          p.hp = p.maxHp;
          beatEvents.push({
            beat: state.beat,
            type: 'respawn',
            seatId: p.seatId,
            team: p.team,
            x: p.x,
            z: p.z,
            detail: `${p.tag} respawned at home`,
          });
        }
      }
    }
  }

  // Phase 2: Sudden Death Bed Destruction
  if (!state.suddenDeathTriggered && state.beat === state.config.suddenDeathBeat) {
    state.suddenDeathTriggered = true;
    const shatteredTeams: string[] = [];
    for (let t = 0; t < TEAM_COUNT; t++) {
      const team = t as TeamId;
      const bed = state.beds[team];
      if (bed.alive) {
        bed.alive = false;
        bed.defenseLayers = [];
        bed.brokenAtBeat = state.beat;
        bed.brokenBySeat = null;
        state.tiles[tileIndex(bed.x, bed.z)] = islandTileForTeam(team);
        shatteredTeams.push(TEAM_NAMES[team]);
        eliminateRespawningTeamMembers(state, team, beatEvents);
      }
    }
    beatEvents.push({
      beat: state.beat,
      type: 'sudden_death',
      detail:
        shatteredTeams.length > 0
          ? `SUDDEN DEATH! Remaining beds shattered: ${shatteredTeams.join(', ')}`
          : `SUDDEN DEATH! All beds are already destroyed`,
      publicAnnouncement: true,
    });
  }

  // Phase 3: Generator spawns + start-of-beat auto-collection
  for (const gen of state.generators) {
    if (gen.kind === 'home' && gen.team !== null) {
      const hasForge = state.upgrades[gen.team].forge;
      const ironGain = hasForge
        ? state.config.homeIronForgePerBeat
        : state.config.homeIronPerBeat;
      gen.iron = Math.min(state.config.homeIronCap, gen.iron + ironGain);
      if (hasForge || state.beat % state.config.homeGoldInterval === 0) {
        gen.gold = Math.min(state.config.homeGoldCap, gen.gold + 1);
      }
    } else if (gen.kind === 'diamond') {
      if (state.beat % state.config.diamondInterval === 0) {
        gen.diamond = Math.min(state.config.diamondCap, gen.diamond + 1);
      }
    } else if (gen.kind === 'emerald') {
      if (state.beat % state.config.emeraldInterval === 0) {
        gen.emerald = Math.min(state.config.emeraldCap, gen.emerald + 1);
      }
    }
  }
  collectGenerators(state, beatEvents);

  // Snapshot visibility BEFORE movement so zero-leak target checks use pre-action vision
  const preActionVisibleEnemy = new Map<SeatId, Set<SeatId>>();
  for (let s = 0; s < SEAT_COUNT; s++) {
    const sid = s as SeatId;
    const myTeam = teamOfSeat(sid);
    const vis = new Set<SeatId>();
    for (const p of state.players) {
      if (p.team !== myTeam && p.status === 'alive' && isPointVisibleToSeat(state, sid, p.x, p.z)) {
        vis.add(p.seatId);
      }
    }
    preActionVisibleEnemy.set(sid, vis);
  }

  // Phase 4: Record Team & Global Chat (strictly isolated)
  for (let s = 0; s < SEAT_COUNT; s++) {
    const sid = s as SeatId;
    const p = state.players[sid];
    if (p.status === 'eliminated') continue;
    const act = rawActions[sid]!;

    const tc = sanitizeChat(act.chatTeam);
    if (tc) {
      const msg: ChatMessage = {
        beat: state.beat,
        seatId: sid,
        tag: p.tag,
        team: p.team,
        scope: 'team',
        text: tc,
      };
      state.teamChat[p.team].push(msg);
      beatTeamChat[p.team].push(msg);
    }

    const gc = sanitizeChat(act.chatAll);
    if (gc) {
      const msg: ChatMessage = {
        beat: state.beat,
        seatId: sid,
        tag: p.tag,
        team: p.team,
        scope: 'all',
        text: gc,
      };
      state.globalChat.push(msg);
      beatGlobalChat.push(msg);
    }
  }

  // Phase 5a: `give` (teammate or team chest)
  for (let s = 0; s < SEAT_COUNT; s++) {
    const sid = s as SeatId;
    const p = state.players[sid];
    if (p.status !== 'alive') continue;
    const act = rawActions[sid]!;
    if (act.type !== 'give') continue;

    const amount = Math.floor(act.amount);
    if (amount <= 0 || !INVENTORY_ITEMS.includes(act.item)) {
      beatEvents.push({
        beat: state.beat,
        type: 'action_failed',
        seatId: sid,
        team: p.team,
        detail: `${p.tag} invalid give ${act.item} x${act.amount}`,
      });
      continue;
    }

    const transferable = Math.min(amount, p.inv[act.item]);
    if (transferable <= 0) {
      beatEvents.push({
        beat: state.beat,
        type: 'action_failed',
        seatId: sid,
        team: p.team,
        detail: `${p.tag} lacks ${act.item} to give`,
      });
      continue;
    }

    const myIsland = state.islands[p.team];
    const onHome = isOnHomeIsland(p.x, p.z, myIsland);

    if (act.target === 'chest') {
      if (!onHome) {
        beatEvents.push({
          beat: state.beat,
          type: 'action_failed',
          seatId: sid,
          team: p.team,
          detail: `${p.tag} must be on home island to deposit into chest`,
        });
        continue;
      }
      p.inv[act.item] -= transferable;
      state.chests[p.team].inv[act.item] += transferable;
      p.stats.itemsShared += transferable;
      beatEvents.push({
        beat: state.beat,
        type: 'give',
        seatId: sid,
        team: p.team,
        detail: `${p.tag} deposited ${transferable} ${act.item} into team chest`,
      });
    } else {
      const mateId = teammateOfSeat(sid);
      const mate = state.players[mateId];
      if (act.target !== mateId || mate.status !== 'alive') {
        beatEvents.push({
          beat: state.beat,
          type: 'action_failed',
          seatId: sid,
          team: p.team,
          detail: `${p.tag} can only give to alive teammate ${mate.tag}`,
        });
        continue;
      }
      const mateOnHome = isOnHomeIsland(mate.x, mate.z, myIsland);
      const closeEnough =
        (onHome && mateOnHome) || manhattan(p.x, p.z, mate.x, mate.z) <= 4;
      if (!closeEnough) {
        beatEvents.push({
          beat: state.beat,
          type: 'action_failed',
          seatId: sid,
          team: p.team,
          detail: `${p.tag} too far from ${mate.tag} to give`,
        });
        continue;
      }
      p.inv[act.item] -= transferable;
      mate.inv[act.item] += transferable;
      p.stats.itemsShared += transferable;
      beatEvents.push({
        beat: state.beat,
        type: 'give',
        seatId: sid,
        targetSeatId: mateId,
        team: p.team,
        detail: `${p.tag} gave ${transferable} ${act.item} to ${mate.tag}`,
      });
    }
  }

  // Phase 5b: `withdraw` from Team Chest
  for (let s = 0; s < SEAT_COUNT; s++) {
    const sid = s as SeatId;
    const p = state.players[sid];
    if (p.status !== 'alive') continue;
    const act = rawActions[sid]!;
    if (act.type !== 'withdraw') continue;

    const myIsland = state.islands[p.team];
    if (!isOnHomeIsland(p.x, p.z, myIsland)) {
      beatEvents.push({
        beat: state.beat,
        type: 'action_failed',
        seatId: sid,
        team: p.team,
        detail: `${p.tag} must be on home island to withdraw from chest`,
      });
      continue;
    }
    const amount = Math.floor(act.amount);
    const chest = state.chests[p.team];
    if (amount <= 0 || !INVENTORY_ITEMS.includes(act.item)) continue;
    const take = Math.min(amount, chest.inv[act.item]);
    if (take <= 0) {
      beatEvents.push({
        beat: state.beat,
        type: 'action_failed',
        seatId: sid,
        team: p.team,
        detail: `${p.tag} chest has no ${act.item} to withdraw`,
      });
      continue;
    }
    chest.inv[act.item] -= take;
    p.inv[act.item] += take;
    p.stats.itemsShared += take;
    beatEvents.push({
      beat: state.beat,
      type: 'withdraw',
      seatId: sid,
      team: p.team,
      detail: `${p.tag} withdrew ${take} ${act.item} from team chest`,
    });
  }

  // Phase 5c: `buy`, `upgrade`, `fortify`, `heal`
  for (let s = 0; s < SEAT_COUNT; s++) {
    const sid = s as SeatId;
    const p = state.players[sid];
    if (p.status !== 'alive') continue;
    const act = rawActions[sid]!;
    const myIsland = state.islands[p.team];
    const onHome = isOnHomeIsland(p.x, p.z, myIsland);

    if (act.type === 'buy') {
      const spec = SHOP_CATALOG[act.item];
      if (!spec || !onHome) {
        beatEvents.push({
          beat: state.beat,
          type: 'action_failed',
          seatId: sid,
          team: p.team,
          detail: `${p.tag} cannot buy ${act.item} (${onHome ? 'unknown item' : 'not on home island'})`,
        });
        continue;
      }
      if (spec.kind === 'sword' && spec.tier !== undefined) {
        if (p.swordTier >= spec.tier) {
          beatEvents.push({
            beat: state.beat,
            type: 'action_failed',
            seatId: sid,
            team: p.team,
            detail: `${p.tag} already owns sword tier >= ${spec.tier}`,
          });
          continue;
        }
        if (p.inv[spec.currency] < spec.cost) {
          beatEvents.push({
            beat: state.beat,
            type: 'action_failed',
            seatId: sid,
            team: p.team,
            detail: `${p.tag} cannot afford ${act.item}`,
          });
          continue;
        }
        p.inv[spec.currency] -= spec.cost;
        p.swordTier = spec.tier;
        p.stats.itemsBought += 1;
        beatEvents.push({
          beat: state.beat,
          type: 'buy',
          seatId: sid,
          team: p.team,
          detail: `${p.tag} bought ${act.item}`,
        });
      } else if (spec.kind === 'armor' && spec.tier !== undefined) {
        if (p.armorTier >= spec.tier) {
          beatEvents.push({
            beat: state.beat,
            type: 'action_failed',
            seatId: sid,
            team: p.team,
            detail: `${p.tag} already owns armor tier >= ${spec.tier}`,
          });
          continue;
        }
        if (p.inv[spec.currency] < spec.cost) {
          beatEvents.push({
            beat: state.beat,
            type: 'action_failed',
            seatId: sid,
            team: p.team,
            detail: `${p.tag} cannot afford ${act.item}`,
          });
          continue;
        }
        p.inv[spec.currency] -= spec.cost;
        p.armorTier = spec.tier;
        p.stats.itemsBought += 1;
        beatEvents.push({
          beat: state.beat,
          type: 'buy',
          seatId: sid,
          team: p.team,
          detail: `${p.tag} bought ${act.item}`,
        });
      } else if (spec.kind === 'pickaxe') {
        if (p.hasPickaxe || p.inv[spec.currency] < spec.cost) {
          beatEvents.push({
            beat: state.beat,
            type: 'action_failed',
            seatId: sid,
            team: p.team,
            detail: `${p.tag} cannot buy pickaxe`,
          });
          continue;
        }
        p.inv[spec.currency] -= spec.cost;
        p.hasPickaxe = true;
        p.stats.itemsBought += 1;
        beatEvents.push({
          beat: state.beat,
          type: 'buy',
          seatId: sid,
          team: p.team,
          detail: `${p.tag} bought pickaxe`,
        });
      } else if (spec.kind === 'stack' && spec.grantItem && spec.grantAmount) {
        const reqCount = Math.max(1, Math.min(4, Math.floor(act.count ?? 1)));
        const maxAffordable = Math.floor(p.inv[spec.currency] / spec.cost);
        const bought = Math.min(reqCount, maxAffordable);
        if (bought <= 0) {
          beatEvents.push({
            beat: state.beat,
            type: 'action_failed',
            seatId: sid,
            team: p.team,
            detail: `${p.tag} cannot afford ${act.item}`,
          });
          continue;
        }
        p.inv[spec.currency] -= spec.cost * bought;
        p.inv[spec.grantItem] += spec.grantAmount * bought;
        p.stats.itemsBought += bought;
        beatEvents.push({
          beat: state.beat,
          type: 'buy',
          seatId: sid,
          team: p.team,
          detail: `${p.tag} bought ${bought}x ${act.item} (+${spec.grantAmount * bought} ${spec.grantItem})`,
        });
      }
    } else if (act.type === 'upgrade') {
      const spec = TEAM_UPGRADES[act.upgrade];
      const teamUp = state.upgrades[p.team];
      if (!spec || !onHome || teamUp[act.upgrade] || p.inv.diamond < spec.costDiamonds) {
        beatEvents.push({
          beat: state.beat,
          type: 'action_failed',
          seatId: sid,
          team: p.team,
          detail: `${p.tag} cannot purchase upgrade ${act.upgrade}`,
        });
        continue;
      }
      p.inv.diamond -= spec.costDiamonds;
      teamUp[act.upgrade] = true;
      p.stats.upgradesBought += 1;
      beatEvents.push({
        beat: state.beat,
        type: 'upgrade',
        seatId: sid,
        team: p.team,
        detail: `${p.tag} unlocked team upgrade: ${act.upgrade}`,
      });
    } else if (act.type === 'fortify') {
      const spec = DEFENSE_SPECS[act.material];
      const bed = state.beds[p.team];
      if (
        !spec ||
        !onHome ||
        !bed.alive ||
        bed.defenseLayers.length >= MAX_DEFENSE_LAYERS ||
        p.inv[act.material] < spec.itemCost
      ) {
        beatEvents.push({
          beat: state.beat,
          type: 'action_failed',
          seatId: sid,
          team: p.team,
          detail: `${p.tag} cannot fortify bed with ${act.material}`,
        });
        continue;
      }
      p.inv[act.material] -= spec.itemCost;
      bed.defenseLayers.push({
        kind: act.material,
        hp: spec.maxHp,
        maxHp: spec.maxHp,
      });
      beatEvents.push({
        beat: state.beat,
        type: 'fortify',
        seatId: sid,
        team: p.team,
        x: bed.x,
        z: bed.z,
        detail: `${p.tag} fortified ${TEAM_NAMES[p.team]} bed with ${act.material} (layer ${bed.defenseLayers.length}/${MAX_DEFENSE_LAYERS})`,
      });
    } else if (act.type === 'heal') {
      if (p.inv.gapple < 1 || p.hp >= p.maxHp) {
        beatEvents.push({
          beat: state.beat,
          type: 'action_failed',
          seatId: sid,
          team: p.team,
          detail: `${p.tag} cannot eat golden apple`,
        });
        continue;
      }
      p.inv.gapple -= 1;
      const before = p.hp;
      p.hp = Math.min(p.maxHp, p.hp + state.config.healAmount);
      p.stats.gapplesUsed += 1;
      beatEvents.push({
        beat: state.beat,
        type: 'heal',
        seatId: sid,
        team: p.team,
        detail: `${p.tag} ate Golden Apple (+${p.hp - before} HP -> ${p.hp}/${p.maxHp})`,
      });
    }
  }

  // Phase 6: Movement, Bridging, Pearling, and Attack Gap-Closing
  // First snapshot target positions for simultaneous movement/gap-closing
  const preMovePos: Point[] = state.players.map((p) => ({ x: p.x, z: p.z }));

  // 6a. `pearl` teleport (up to Manhattan dist <= 14 onto walkable tile)
  for (let s = 0; s < SEAT_COUNT; s++) {
    const sid = s as SeatId;
    const p = state.players[sid];
    if (p.status !== 'alive') continue;
    const act = rawActions[sid]!;
    if (act.type !== 'pearl') continue;

    const tx = Math.floor(act.x);
    const tz = Math.floor(act.z);
    if (
      p.inv.pearl < 1 ||
      !inBounds(tx, tz) ||
      manhattan(p.x, p.z, tx, tz) > state.config.pearlRange ||
      !isWalkableForSeatZeroLeak(state, sid, tx, tz)
    ) {
      beatEvents.push({
        beat: state.beat,
        type: 'action_failed',
        seatId: sid,
        team: p.team,
        detail: `${p.tag} invalid pearl to (${tx},${tz})`,
      });
      continue;
    }

    p.inv.pearl -= 1;
    p.x = tx;
    p.z = tz;
    p.stats.pearlsUsed += 1;
    beatEvents.push({
      beat: state.beat,
      type: 'pearl',
      seatId: sid,
      team: p.team,
      x: tx,
      z: tz,
      detail: `${p.tag} Ender Pearled to (${tx},${tz})`,
    });
  }

  // 6b. `move` (zero-leak BFS walkable path up to 4 tiles)
  for (let s = 0; s < SEAT_COUNT; s++) {
    const sid = s as SeatId;
    const p = state.players[sid];
    if (p.status !== 'alive') continue;
    const act = rawActions[sid]!;
    if (act.type !== 'move') continue;

    const tx = Math.max(0, Math.min(MAP_SIZE - 1, Math.floor(act.x)));
    const tz = Math.max(0, Math.min(MAP_SIZE - 1, Math.floor(act.z)));
    const path = findWalkablePath(state, sid, p.x, p.z, tx, tz);
    const steps = Math.min(state.config.moveRange, path.length);
    if (steps > 0) {
      const dest = path[steps - 1]!;
      p.x = dest.x;
      p.z = dest.z;
      beatEvents.push({
        beat: state.beat,
        type: 'move',
        seatId: sid,
        team: p.team,
        x: p.x,
        z: p.z,
        detail: `${p.tag} moved ${steps} tiles to (${p.x},${p.z})`,
      });
    }
  }

  // 6c. `bridge` (up to 4 tiles, placing team wool onto void tiles along path)
  for (let s = 0; s < SEAT_COUNT; s++) {
    const sid = s as SeatId;
    const p = state.players[sid];
    if (p.status !== 'alive') continue;
    const act = rawActions[sid]!;
    if (act.type !== 'bridge') continue;

    const tx = Math.max(0, Math.min(MAP_SIZE - 1, Math.floor(act.x)));
    const tz = Math.max(0, Math.min(MAP_SIZE - 1, Math.floor(act.z)));
    const path = findBridgePath(state, sid, p.x, p.z, tx, tz);
    const limit = Math.min(state.config.moveRange, path.length);
    let moved = 0;
    let placed = 0;

    for (let i = 0; i < limit; i++) {
      const step = path[i]!;
      const idx = tileIndex(step.x, step.z);
      if (state.tiles[idx] === 'void') {
        if (p.inv.wool < 1) break;
        p.inv.wool -= 1;
        state.tiles[idx] = woolTileForTeam(p.team);
        p.stats.blocksPlaced += 1;
        placed += 1;
      }
      p.x = step.x;
      p.z = step.z;
      moved += 1;
    }

    if (moved > 0) {
      beatEvents.push({
        beat: state.beat,
        type: 'bridge',
        seatId: sid,
        team: p.team,
        x: p.x,
        z: p.z,
        detail: `${p.tag} bridged ${moved} tiles (${placed} wool) to (${p.x},${p.z})`,
      });
    }
  }

  // 6d. Attack gap-closing (up to 2 walkable steps toward visible target enemy or nearby enemy bed)
  for (let s = 0; s < SEAT_COUNT; s++) {
    const sid = s as SeatId;
    const p = state.players[sid];
    if (p.status !== 'alive') continue;
    const act = rawActions[sid]!;

    if (act.type === 'attack' && act.target !== 'bed') {
      const targetId = act.target;
      if (targetId < 0 || targetId >= SEAT_COUNT) continue;
      const target = state.players[targetId];
      if (target.team === p.team || target.status !== 'alive') continue;
      // Zero-leak: must have been visible at start of beat or currently within vision
      const wasVisible = preActionVisibleEnemy.get(sid)?.has(targetId) ?? false;
      const nowVisible = isPointVisibleToSeat(state, sid, target.x, target.z);
      if (!wasVisible && !nowVisible) continue;

      const goal = nowVisible ? { x: target.x, z: target.z } : preMovePos[targetId]!;
      const distNow = manhattan(p.x, p.z, goal.x, goal.z);
      if (distNow > state.config.meleeRange) {
        const path = findWalkablePath(state, sid, p.x, p.z, goal.x, goal.z);
        const steps = Math.min(state.config.attackCloseRange, path.length);
        if (steps > 0) {
          const dest = path[steps - 1]!;
          p.x = dest.x;
          p.z = dest.z;
        }
      }
    } else if (act.type === 'break_bed' || (act.type === 'attack' && act.target === 'bed')) {
      // Find nearest alive enemy bed within bedBreakRange + attackCloseRange
      let bestBed: { x: number; z: number; dist: number } | null = null;
      for (const bed of state.beds) {
        if (bed.team === p.team || !bed.alive) continue;
        const d = manhattan(p.x, p.z, bed.x, bed.z);
        if (bestBed === null || d < bestBed.dist) {
          bestBed = { x: bed.x, z: bed.z, dist: d };
        }
      }
      if (
        bestBed &&
        bestBed.dist > state.config.bedBreakRange &&
        bestBed.dist <= state.config.bedBreakRange + state.config.attackCloseRange
      ) {
        const path = findWalkablePath(state, sid, p.x, p.z, bestBed.x, bestBed.z);
        const steps = Math.min(state.config.attackCloseRange, path.length);
        if (steps > 0) {
          const dest = path[steps - 1]!;
          p.x = dest.x;
          p.z = dest.z;
        }
      }
    }
  }

  // Post-movement generator auto-collection
  collectGenerators(state, beatEvents);

  // Track deaths & killers across Phase 7 (block break) and Phase 8 (combat/TNT)
  interface PendingDeath {
    victim: SeatId;
    killer: SeatId | null;
    isVoid: boolean;
    reason: string;
  }
  const pendingDeaths = new Map<SeatId, PendingDeath>();

  // Phase 7: `break` adjacent wool bridge tile (void-drops anyone standing on it!)
  for (let s = 0; s < SEAT_COUNT; s++) {
    const sid = s as SeatId;
    const p = state.players[sid];
    if (p.status !== 'alive') continue;
    const act = rawActions[sid]!;
    if (act.type !== 'break') continue;

    const tx = Math.floor(act.x);
    const tz = Math.floor(act.z);
    if (!inBounds(tx, tz)) continue;
    if (tx === p.x && tz === p.z) {
      beatEvents.push({
        beat: state.beat,
        type: 'action_failed',
        seatId: sid,
        team: p.team,
        detail: `${p.tag} cannot break tile under own feet`,
      });
      continue;
    }
    if (manhattan(p.x, p.z, tx, tz) > 2) {
      beatEvents.push({
        beat: state.beat,
        type: 'action_failed',
        seatId: sid,
        team: p.team,
        detail: `${p.tag} target (${tx},${tz}) out of break range`,
      });
      continue;
    }
    const idx = tileIndex(tx, tz);
    if (!isWoolTile(state.tiles[idx]!)) {
      beatEvents.push({
        beat: state.beat,
        type: 'action_failed',
        seatId: sid,
        team: p.team,
        detail: `${p.tag} tile (${tx},${tz}) is not breakable wool`,
      });
      continue;
    }

    state.tiles[idx] = 'void';
    p.stats.blocksBroken += 1;
    beatEvents.push({
      beat: state.beat,
      type: 'break_block',
      seatId: sid,
      team: p.team,
      x: tx,
      z: tz,
      detail: `${p.tag} broke bridge wool at (${tx},${tz})`,
    });

    // Any player standing on (tx, tz) falls into the void immediately!
    for (const victim of state.players) {
      if (victim.status !== 'alive') continue;
      if (victim.x === tx && victim.z === tz) {
        pendingDeaths.set(victim.seatId, {
          victim: victim.seatId,
          killer: victim.team !== p.team ? sid : null,
          isVoid: true,
          reason: `dropped into the void by ${p.tag} breaking bridge`,
        });
      }
    }
  }

  // Phase 8: Simultaneous Combat (Melee, Bed Strike, TNT)
  const damageTaken = new Int32Array(SEAT_COUNT);
  const lastAttacker: (SeatId | null)[] = new Array<SeatId | null>(SEAT_COUNT).fill(null);
  const knockbackAttacker: (SeatId | null)[] = new Array<SeatId | null>(SEAT_COUNT).fill(null);

  // 8a. Melee attacks against enemy players
  for (let s = 0; s < SEAT_COUNT; s++) {
    const sid = s as SeatId;
    const att = state.players[sid];
    if (att.status !== 'alive' || pendingDeaths.has(sid)) continue;
    const act = rawActions[sid]!;
    if (act.type !== 'attack' || act.target === 'bed') continue;

    const tid = act.target;
    if (tid < 0 || tid >= SEAT_COUNT) continue;
    const vic = state.players[tid];
    if (vic.team === att.team || vic.status !== 'alive' || pendingDeaths.has(tid)) continue;
    if (manhattan(att.x, att.z, vic.x, vic.z) > state.config.meleeRange) continue;

    const baseDmg = SWORD_DAMAGE[att.swordTier] + (state.upgrades[att.team].sharpness ? 2 : 0);
    const reduction =
      ARMOR_REDUCTION[vic.armorTier] + (state.upgrades[vic.team].protection ? 2 : 0);
    const dmg = Math.max(1, baseDmg - reduction);

    damageTaken[tid] = damageTaken[tid]! + dmg;
    att.stats.damageDealt += dmg;
    lastAttacker[tid] = sid;
    if (isWoolTile(state.tiles[tileIndex(vic.x, vic.z)]!)) {
      knockbackAttacker[tid] = sid;
    }

    beatEvents.push({
      beat: state.beat,
      type: 'attack',
      seatId: sid,
      targetSeatId: tid,
      team: att.team,
      targetTeam: vic.team,
      detail: `${att.tag} hit ${vic.tag} for ${dmg} dmg`,
    });
  }

  // 8b. Bed strikes (`attack` target:'bed' or `break_bed`)
  for (let s = 0; s < SEAT_COUNT; s++) {
    const sid = s as SeatId;
    const att = state.players[sid];
    if (att.status !== 'alive' || pendingDeaths.has(sid)) continue;
    const act = rawActions[sid]!;
    if (act.type !== 'break_bed' && !(act.type === 'attack' && act.target === 'bed')) continue;

    // Nearest alive enemy bed within bedBreakRange (2)
    let targetBed = null;
    let bestDist = Infinity;
    for (const bed of state.beds) {
      if (bed.team === att.team || !bed.alive) continue;
      const d = manhattan(att.x, att.z, bed.x, bed.z);
      if (d <= state.config.bedBreakRange && d < bestDist) {
        bestDist = d;
        targetBed = bed;
      }
    }
    if (!targetBed) continue;

    if (targetBed.defenseLayers.length > 0) {
      const outer = targetBed.defenseLayers[targetBed.defenseLayers.length - 1]!;
      const dmg = att.hasPickaxe ? 2 : 1;
      outer.hp -= dmg;
      if (outer.hp <= 0) {
        targetBed.defenseLayers.pop();
        beatEvents.push({
          beat: state.beat,
          type: 'bed_damage',
          seatId: sid,
          team: att.team,
          targetTeam: targetBed.team,
          x: targetBed.x,
          z: targetBed.z,
          detail: `${att.tag} broke ${TEAM_NAMES[targetBed.team]} bed ${outer.kind} defense layer (${targetBed.defenseLayers.length} left)`,
        });
      } else {
        beatEvents.push({
          beat: state.beat,
          type: 'bed_damage',
          seatId: sid,
          team: att.team,
          targetTeam: targetBed.team,
          x: targetBed.x,
          z: targetBed.z,
          detail: `${att.tag} damaged ${TEAM_NAMES[targetBed.team]} bed ${outer.kind} layer (${outer.hp}/${outer.maxHp} hp)`,
        });
      }
    } else {
      targetBed.alive = false;
      targetBed.brokenAtBeat = state.beat;
      targetBed.brokenBySeat = sid;
      state.tiles[tileIndex(targetBed.x, targetBed.z)] = islandTileForTeam(targetBed.team);
      att.stats.bedsBroken += 1;
      beatEvents.push({
        beat: state.beat,
        type: 'bed_broken',
        seatId: sid,
        team: att.team,
        targetTeam: targetBed.team,
        x: targetBed.x,
        z: targetBed.z,
        detail: `${att.tag} DESTROYED ${TEAM_NAMES[targetBed.team]}'s Bed!`,
        publicAnnouncement: true,
      });
      eliminateRespawningTeamMembers(state, targetBed.team, beatEvents);
    }
  }

  // 8c. TNT detonation
  for (let s = 0; s < SEAT_COUNT; s++) {
    const sid = s as SeatId;
    const att = state.players[sid];
    if (att.status !== 'alive' || pendingDeaths.has(sid)) continue;
    const act = rawActions[sid]!;
    if (act.type !== 'tnt') continue;

    if (att.inv.tnt < 1) {
      beatEvents.push({
        beat: state.beat,
        type: 'action_failed',
        seatId: sid,
        team: att.team,
        detail: `${att.tag} has no TNT`,
      });
      continue;
    }

    let tx: number;
    let tz: number;
    if (act.x !== undefined && act.z !== undefined) {
      tx = Math.floor(act.x);
      tz = Math.floor(act.z);
      if (!inBounds(tx, tz) || manhattan(att.x, att.z, tx, tz) > state.config.tntRange) {
        beatEvents.push({
          beat: state.beat,
          type: 'action_failed',
          seatId: sid,
          team: att.team,
          detail: `${att.tag} TNT target (${tx},${tz}) out of range`,
        });
        continue;
      }
    } else {
      // Auto-aim at nearest alive enemy bed within range, else nearest enemy, else self
      let aimX = att.x;
      let aimZ = att.z;
      let bestDist = Infinity;
      for (const bed of state.beds) {
        if (bed.team === att.team || !bed.alive) continue;
        const d = manhattan(att.x, att.z, bed.x, bed.z);
        if (d <= state.config.tntRange && d < bestDist) {
          bestDist = d;
          aimX = bed.x;
          aimZ = bed.z;
        }
      }
      if (bestDist === Infinity) {
        for (const e of state.players) {
          if (e.team === att.team || e.status !== 'alive') continue;
          const d = manhattan(att.x, att.z, e.x, e.z);
          if (d <= state.config.tntRange && d < bestDist) {
            bestDist = d;
            aimX = e.x;
            aimZ = e.z;
          }
        }
      }
      tx = aimX;
      tz = aimZ;
    }

    att.inv.tnt -= 1;
    att.stats.tntUsed += 1;
    beatEvents.push({
      beat: state.beat,
      type: 'tnt',
      seatId: sid,
      team: att.team,
      x: tx,
      z: tz,
      detail: `${att.tag} detonated TNT at (${tx},${tz})`,
    });

    // Damage enemy beds within blast radius <= 3
    for (const bed of state.beds) {
      if (bed.team === att.team || !bed.alive) continue;
      if (manhattan(tx, tz, bed.x, bed.z) > state.config.tntRange) continue;

      if (bed.defenseLayers.length === 0) {
        bed.alive = false;
        bed.brokenAtBeat = state.beat;
        bed.brokenBySeat = sid;
        state.tiles[tileIndex(bed.x, bed.z)] = islandTileForTeam(bed.team);
        att.stats.bedsBroken += 1;
        beatEvents.push({
          beat: state.beat,
          type: 'bed_broken',
          seatId: sid,
          team: att.team,
          targetTeam: bed.team,
          x: bed.x,
          z: bed.z,
          detail: `${att.tag}'s TNT DESTROYED ${TEAM_NAMES[bed.team]}'s exposed Bed!`,
          publicAnnouncement: true,
        });
        eliminateRespawningTeamMembers(state, bed.team, beatEvents);
      } else {
        // Instantly strip all wool layers; deal 4 dmg to endstone or 3 dmg to obsidian
        let blastedWool = 0;
        while (
          bed.defenseLayers.length > 0 &&
          bed.defenseLayers[bed.defenseLayers.length - 1]!.kind === 'wool'
        ) {
          bed.defenseLayers.pop();
          blastedWool += 1;
        }
        if (blastedWool > 0) {
          beatEvents.push({
            beat: state.beat,
            type: 'bed_damage',
            seatId: sid,
            team: att.team,
            targetTeam: bed.team,
            x: bed.x,
            z: bed.z,
            detail: `${att.tag}'s TNT blew off ${blastedWool} wool layer(s) on ${TEAM_NAMES[bed.team]}'s Bed`,
          });
        } else if (bed.defenseLayers.length > 0) {
          const outer = bed.defenseLayers[bed.defenseLayers.length - 1]!;
          const blastDmg = outer.kind === 'endstone' ? 4 : 3;
          outer.hp -= blastDmg;
          if (outer.hp <= 0) {
            bed.defenseLayers.pop();
            beatEvents.push({
              beat: state.beat,
              type: 'bed_damage',
              seatId: sid,
              team: att.team,
              targetTeam: bed.team,
              x: bed.x,
              z: bed.z,
              detail: `${att.tag}'s TNT shattered ${outer.kind} defense on ${TEAM_NAMES[bed.team]}'s Bed`,
            });
          } else {
            beatEvents.push({
              beat: state.beat,
              type: 'bed_damage',
              seatId: sid,
              team: att.team,
              targetTeam: bed.team,
              x: bed.x,
              z: bed.z,
              detail: `${att.tag}'s TNT damaged ${outer.kind} on ${TEAM_NAMES[bed.team]}'s Bed (${outer.hp}/${outer.maxHp})`,
            });
          }
        }
      }
    }

    // 6 splash damage to enemies within dist <= 3
    for (const vic of state.players) {
      if (vic.team === att.team || vic.status !== 'alive' || pendingDeaths.has(vic.seatId)) {
        continue;
      }
      if (manhattan(tx, tz, vic.x, vic.z) <= state.config.tntRange) {
        damageTaken[vic.seatId] = damageTaken[vic.seatId]! + 6;
        att.stats.damageDealt += 6;
        lastAttacker[vic.seatId] = sid;
        if (isWoolTile(state.tiles[tileIndex(vic.x, vic.z)]!)) {
          knockbackAttacker[vic.seatId] = sid;
        }
      }
    }
  }

  // Apply accumulated combat + TNT damage & check bridge knockback void kills
  for (let s = 0; s < SEAT_COUNT; s++) {
    const sid = s as SeatId;
    const vic = state.players[sid];
    if (vic.status !== 'alive' || pendingDeaths.has(sid)) continue;
    const dmg = damageTaken[sid]!;
    if (dmg <= 0) continue;

    vic.hp -= dmg;
    const kbBy = knockbackAttacker[sid]!;
    if (kbBy !== null && vic.hp <= state.config.bridgeKnockbackHpThreshold) {
      pendingDeaths.set(sid, {
        victim: sid,
        killer: kbBy,
        isVoid: true,
        reason: `knocked into the void by ${state.players[kbBy].tag}`,
      });
    } else if (vic.hp <= 0) {
      const killer = lastAttacker[sid]!;
      pendingDeaths.set(sid, {
        victim: sid,
        killer,
        isVoid: false,
        reason: killer !== null ? `slain by ${state.players[killer].tag}` : 'eliminated',
      });
    }
  }

  // Phase 9: Process Deaths, Resource Looting, Respawns / Permadeath
  for (const death of pendingDeaths.values()) {
    const vic = state.players[death.victim];
    const killer = death.killer !== null ? state.players[death.killer] : null;
    const killerAlive = killer !== null && killer.status === 'alive' && !pendingDeaths.has(killer.seatId);

    // Loot currencies to surviving killer
    if (killerAlive && killer !== null) {
      for (const cur of CURRENCY_ITEMS) {
        if (vic.inv[cur] > 0) {
          killer.inv[cur] += vic.inv[cur];
        }
      }
    }

    // Clear victim inventory & reset sword to wood (keep permanent armor & pickaxe!)
    vic.inv = createEmptyInventory();
    vic.swordTier = 0;
    vic.hp = 0;
    vic.stats.deaths += 1;

    const bedAlive = state.beds[vic.team].alive;
    const isFinal = !bedAlive;

    if (killer !== null) {
      killer.stats.kills += 1;
      if (isFinal) killer.stats.finalKills += 1;
      if (death.isVoid) killer.stats.voidKills += 1;
    }

    if (bedAlive) {
      vic.status = 'respawning';
      vic.respawnTimer = state.config.respawnBeats;
    } else {
      vic.status = 'eliminated';
      vic.respawnTimer = 0;
    }

    beatEvents.push({
      beat: state.beat,
      type: death.isVoid ? 'void_kill' : 'kill',
      seatId: death.killer ?? undefined,
      targetSeatId: vic.seatId,
      team: killer?.team,
      targetTeam: vic.team,
      detail: `${vic.tag} was ${death.reason}${isFinal ? ' (FINAL KILL!)' : ''}`,
      publicAnnouncement: true,
    });
  }

  // Phase 10: Check Win Condition
  const activeTeams: TeamId[] = [];
  for (let t = 0; t < TEAM_COUNT; t++) {
    const team = t as TeamId;
    const hasActive = state.players.some((p) => p.team === team && p.status !== 'eliminated');
    if (hasActive) activeTeams.push(team);
  }

  if (activeTeams.length <= 1 || state.beat >= state.config.maxBeats) {
    state.finished = true;
    const standings = computeStandings(state);
    let reason: FinalResult['reason'];
    let decisive: boolean;
    let winnerTeam: TeamId | null;

    if (activeTeams.length === 1) {
      reason = 'last_team_standing';
      decisive = true;
      winnerTeam = activeTeams[0]!;
    } else if (activeTeams.length === 0) {
      reason = 'mutual_elimination';
      decisive = true;
      winnerTeam = standings[0]!.team;
    } else {
      reason = 'beat_limit';
      const top = standings[0]!;
      const second = standings[1]!;
      decisive =
        top.respawnablePlayers !== second.respawnablePlayers ||
        top.bedAlive !== second.bedAlive ||
        top.bedsBroken !== second.bedsBroken ||
        top.finalKills !== second.finalKills ||
        top.kills !== second.kills ||
        top.resourceValue !== second.resourceValue;
      winnerTeam = top.team;
    }

    state.finalResult = {
      winnerTeam,
      decisive,
      reason,
      endBeat: state.beat,
      standings,
    };

    beatEvents.push({
      beat: state.beat,
      type: 'match_end',
      team: winnerTeam ?? undefined,
      detail: `Match ended at beat ${state.beat}: ${winnerTeam !== null ? TEAM_NAMES[winnerTeam] : 'Draw'} wins (${reason})`,
      publicAnnouncement: true,
    });
  }

  // Compute tile diffs for replay
  const tileDiffs: TileDiff[] = [];
  for (let idx = 0; idx < state.tiles.length; idx++) {
    const before = prevTiles[idx]!;
    const after = state.tiles[idx]!;
    if (before !== after) {
      const x = idx % MAP_SIZE;
      const z = (idx - x) / MAP_SIZE;
      tileDiffs.push({ idx, x, z, before, after });
    }
  }

  state.events.push(...beatEvents);
  const stateHash = computeStateHash(state);

  return {
    beat: state.beat,
    tileDiffs,
    events: beatEvents,
    teamChat: beatTeamChat,
    globalChat: beatGlobalChat,
    stateHash,
    finished: state.finished,
    finalResult: state.finalResult,
  };
}

export type SeatPolicy = (obs: SeatObservation, seatId: SeatId) => SeatAction;

export interface RunMatchOptions {
  readonly seed: number;
  readonly policies: readonly SeatPolicy[];
  readonly config?: Partial<BedwarsConfig>;
  readonly onBeforeBeat?: (state: MatchState, observations: readonly SeatObservation[]) => void;
  readonly onAfterBeat?: (
    state: MatchState,
    actions: readonly SeatAction[],
    step: StepBeatResult,
  ) => void;
}

export function runMatch(options: RunMatchOptions): MatchState {
  if (options.policies.length !== SEAT_COUNT) {
    throw new Error(`Expected ${SEAT_COUNT} seat policies, got ${options.policies.length}`);
  }
  const state = createMatchState(options.seed, options.config);

  while (!state.finished) {
    const observations: SeatObservation[] = [];
    for (let s = 0; s < SEAT_COUNT; s++) {
      observations.push(observeSeat(state, s as SeatId));
    }
    options.onBeforeBeat?.(state, observations);

    const actions: SeatAction[] = [];
    for (let s = 0; s < SEAT_COUNT; s++) {
      const sid = s as SeatId;
      if (state.players[sid].status === 'alive') {
        actions.push(options.policies[sid]!(observations[sid]!, sid));
      } else {
        actions.push({ type: 'wait' });
      }
    }

    const step = stepBeat(state, actions);
    options.onAfterBeat?.(state, actions, step);
  }

  return state;
}
