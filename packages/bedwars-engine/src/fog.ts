/**
 * Strict Zero-Leak Per-Seat Fog-of-War observation builder and verifier.
 *
 * Visibility rule:
 * - Personal circular vision radius (Euclidean distance <= config.visionRadius, default 16).
 * - Own team info (self, teammate, own chest, own upgrades, own bed defenses, own home gen, own teamChat) is always visible.
 * - Global BedWars scoreboard info (all 4 teams' bed alive/broken boolean, public announcements, globalChat) is public.
 * - Enemy positions/HP/gear, enemy bed defense layers, dynamic wool bridge tiles, and non-home generator stocks
 *   are ONLY revealed when within the seat's personal visionRadius.
 * - Enemy inventories, enemy chests, enemy upgrades, and enemy teamChat NEVER leak.
 */

import {
  STATIC_BASE_TILES,
  euclideanSq,
  isWoolTile,
  manhattan,
  tileIndex,
} from './map-gen.ts';
import {
  ARMOR_NAMES,
  MAP_SIZE,
  SWORD_NAMES,
  TEAM_CODES,
  TEAM_NAMES,
  cloneInventory,
  teamOfSeat,
  teammateOfSeat,
  type ArmorTier,
  type ChatMessage,
  type DefenseLayer,
  type GeneratorKind,
  type Inventory,
  type MatchEvent,
  type MatchState,
  type PlayerStatus,
  type SeatId,
  type SwordTier,
  type TeamId,
  type TeamUpgradesState,
  type TileKind,
} from './types.ts';

export interface ObservedTeammate {
  readonly seatId: SeatId;
  readonly tag: string;
  readonly x: number;
  readonly z: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly status: PlayerStatus;
  readonly respawnTimer: number;
  readonly swordTier: SwordTier;
  readonly armorTier: ArmorTier;
  readonly hasPickaxe: boolean;
  readonly inv: Inventory;
}

export interface ObservedEnemy {
  readonly seatId: SeatId;
  readonly tag: string;
  readonly team: TeamId;
  readonly x: number;
  readonly z: number;
  readonly dist: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly swordTier: SwordTier;
  readonly armorTier: ArmorTier;
  readonly hasPickaxe: boolean;
}

export interface ObservedBed {
  readonly team: TeamId;
  readonly name: string;
  readonly x: number;
  readonly z: number;
  readonly alive: boolean;
  /** Defense layers are null when enemy bed is outside personal visionRadius. */
  readonly defenseLayers: readonly DefenseLayer[] | null;
}

export interface ObservedGenerator {
  readonly id: string;
  readonly kind: GeneratorKind;
  readonly team: TeamId | null;
  readonly x: number;
  readonly z: number;
  readonly dist: number;
  readonly iron: number;
  readonly gold: number;
  readonly diamond: number;
  readonly emerald: number;
}

export interface ObservedWoolTile {
  readonly x: number;
  readonly z: number;
  readonly tile: TileKind;
}

export interface SeatObservation {
  readonly beat: number;
  readonly maxBeats: number;
  readonly suddenDeathBeat: number;
  readonly suddenDeathTriggered: boolean;
  readonly visionRadius: number;
  readonly self: {
    readonly seatId: SeatId;
    readonly tag: string;
    readonly team: TeamId;
    readonly teamName: string;
    readonly x: number;
    readonly z: number;
    readonly hp: number;
    readonly maxHp: number;
    readonly status: PlayerStatus;
    readonly respawnTimer: number;
    readonly swordTier: SwordTier;
    readonly armorTier: ArmorTier;
    readonly hasPickaxe: boolean;
    readonly onHomeIsland: boolean;
    readonly inv: Inventory;
  };
  readonly teammate: ObservedTeammate;
  readonly ownUpgrades: TeamUpgradesState;
  readonly ownChest: {
    readonly x: number;
    readonly z: number;
    readonly inv: Inventory;
  };
  readonly ownHomeGen: {
    readonly x: number;
    readonly z: number;
    readonly iron: number;
    readonly gold: number;
  };
  readonly beds: readonly [ObservedBed, ObservedBed, ObservedBed, ObservedBed];
  readonly teamAliveCounts: readonly [number, number, number, number];
  readonly visibleEnemies: readonly ObservedEnemy[];
  readonly visibleGenerators: readonly ObservedGenerator[];
  readonly visibleWoolTiles: readonly ObservedWoolTile[];
  readonly teamChat: readonly ChatMessage[];
  readonly globalChat: readonly ChatMessage[];
  readonly recentAnnouncements: readonly string[];
  readonly asciiMap: string;
  readonly renderedText: string;
}

export function isPointVisibleToSeat(
  state: MatchState,
  seatId: SeatId,
  x: number,
  z: number,
): boolean {
  const self = state.players[seatId];
  if (self.status === 'eliminated') return false;
  const ox = self.status === 'alive' ? self.x : self.spawnX;
  const oz = self.status === 'alive' ? self.z : self.spawnZ;
  const r = state.config.visionRadius;
  return euclideanSq(ox, oz, x, z) <= r * r;
}

function tileToAscii(tile: TileKind, visible: boolean): string {
  switch (tile) {
    case 'void':
      return visible ? '.' : ' ';
    case 'island_0':
    case 'island_1':
    case 'island_2':
    case 'island_3':
      return '#';
    case 'bed_0':
      return 'R';
    case 'bed_1':
      return 'B';
    case 'bed_2':
      return 'G';
    case 'bed_3':
      return 'Y';
    case 'gen_home':
      return 'I';
    case 'chest':
      return 'C';
    case 'shop':
      return 'S';
    case 'quartz':
      return 'q';
    case 'diamond_pad':
      return 'D';
    case 'stone':
      return '=';
    case 'obsidian_trim':
      return 'O';
    case 'emerald_pad':
      return 'E';
    case 'wool_0':
    case 'wool_1':
    case 'wool_2':
    case 'wool_3':
      return 'w';
  }
}

function formatInvCompact(inv: Inventory): string {
  const parts: string[] = [];
  if (inv.iron > 0) parts.push(`iron:${inv.iron}`);
  if (inv.gold > 0) parts.push(`gold:${inv.gold}`);
  if (inv.diamond > 0) parts.push(`dia:${inv.diamond}`);
  if (inv.emerald > 0) parts.push(`em:${inv.emerald}`);
  if (inv.wool > 0) parts.push(`wool:${inv.wool}`);
  if (inv.endstone > 0) parts.push(`end:${inv.endstone}`);
  if (inv.obsidian > 0) parts.push(`obs:${inv.obsidian}`);
  if (inv.tnt > 0) parts.push(`tnt:${inv.tnt}`);
  if (inv.pearl > 0) parts.push(`pearl:${inv.pearl}`);
  if (inv.gapple > 0) parts.push(`gapple:${inv.gapple}`);
  return parts.length > 0 ? parts.join(' ') : 'empty';
}

function filterPublicAnnouncements(events: readonly MatchEvent[], currentBeat: number): string[] {
  const minBeat = Math.max(1, currentBeat - 4);
  const out: string[] = [];
  for (const ev of events) {
    if (ev.beat >= minBeat && ev.publicAnnouncement) {
      out.push(`[B${ev.beat}] ${ev.detail}`);
    }
  }
  return out.slice(-10);
}

export function observeSeat(state: MatchState, seatId: SeatId): SeatObservation {
  const self = state.players[seatId];
  const myTeam = teamOfSeat(seatId);
  const mateId = teammateOfSeat(seatId);
  const mate = state.players[mateId];
  const myIsland = state.islands[myTeam];

  const onHomeIsland =
    self.status === 'alive' &&
    self.x >= myIsland.minX &&
    self.x <= myIsland.maxX &&
    self.z >= myIsland.minZ &&
    self.z <= myIsland.maxZ;

  // Beds (alive boolean is public BedWars HUD; enemy defense layers only if bed tile visible)
  const beds = state.beds.map((bed) => {
    const canSeeDef = bed.team === myTeam || isPointVisibleToSeat(state, seatId, bed.x, bed.z);
    return {
      team: bed.team,
      name: TEAM_NAMES[bed.team],
      x: bed.x,
      z: bed.z,
      alive: bed.alive,
      defenseLayers: canSeeDef ? bed.defenseLayers.map((l) => ({ ...l })) : null,
    };
  }) as unknown as [ObservedBed, ObservedBed, ObservedBed, ObservedBed];

  const teamAliveCounts = [0, 0, 0, 0] as [number, number, number, number];
  for (const p of state.players) {
    if (p.status !== 'eliminated') {
      teamAliveCounts[p.team] += 1;
    }
  }

  // Visible enemies strictly within personal visionRadius
  const visibleEnemies: ObservedEnemy[] = [];
  for (const p of state.players) {
    if (p.team === myTeam || p.status !== 'alive') continue;
    if (!isPointVisibleToSeat(state, seatId, p.x, p.z)) continue;
    visibleEnemies.push({
      seatId: p.seatId,
      tag: p.tag,
      team: p.team,
      x: p.x,
      z: p.z,
      dist: manhattan(self.x, self.z, p.x, p.z),
      hp: p.hp,
      maxHp: p.maxHp,
      swordTier: p.swordTier,
      armorTier: p.armorTier,
      hasPickaxe: p.hasPickaxe,
    });
  }
  visibleEnemies.sort((a, b) => a.dist - b.dist || a.seatId - b.seatId);

  // Visible generators strictly within personal visionRadius (plus own home gen)
  const visibleGenerators: ObservedGenerator[] = [];
  for (const gen of state.generators) {
    const isOwnHome = gen.kind === 'home' && gen.team === myTeam;
    if (!isOwnHome && !isPointVisibleToSeat(state, seatId, gen.x, gen.z)) continue;
    visibleGenerators.push({
      id: gen.id,
      kind: gen.kind,
      team: gen.team,
      x: gen.x,
      z: gen.z,
      dist: manhattan(self.x, self.z, gen.x, gen.z),
      iron: gen.iron,
      gold: gen.gold,
      diamond: gen.diamond,
      emerald: gen.emerald,
    });
  }

  // Visible dynamic wool tiles strictly within visionRadius + 42x42 ASCII map
  const visibleWoolTiles: ObservedWoolTile[] = [];
  const enemyAt = new Map<number, SeatId>();
  for (const e of visibleEnemies) {
    enemyAt.set(tileIndex(e.x, e.z), e.seatId);
  }

  const rows: string[] = [];
  for (let z = 0; z < MAP_SIZE; z++) {
    let row = '';
    for (let x = 0; x < MAP_SIZE; x++) {
      const idx = tileIndex(x, z);
      const visible = isPointVisibleToSeat(state, seatId, x, z);

      if (visible) {
        const actualTile = state.tiles[idx]!;
        if (isWoolTile(actualTile)) {
          visibleWoolTiles.push({ x, z, tile: actualTile });
        }
      }

      let ch: string;
      if (self.status === 'alive' && self.x === x && self.z === z) {
        ch = '@';
      } else if (mate.status === 'alive' && mate.x === x && mate.z === z) {
        ch = '+';
      } else if (enemyAt.has(idx)) {
        ch = String(enemyAt.get(idx)!);
      } else if (visible) {
        ch = tileToAscii(state.tiles[idx]!, true);
      } else {
        // Strictly static base terrain + public bed broken state only; NEVER dynamic wool!
        let staticTile = STATIC_BASE_TILES[idx]!;
        if (
          (staticTile === 'bed_0' && !state.beds[0].alive) ||
          (staticTile === 'bed_1' && !state.beds[1].alive) ||
          (staticTile === 'bed_2' && !state.beds[2].alive) ||
          (staticTile === 'bed_3' && !state.beds[3].alive)
        ) {
          const bt = Number(staticTile.slice(4)) as TeamId;
          staticTile = `island_${bt}` as TileKind;
        }
        ch = tileToAscii(staticTile, false);
      }
      row += ch;
    }
    rows.push(row);
  }
  const asciiMap = rows.join('\n');

  const ownHomeGenState = state.generators.find(
    (g) => g.kind === 'home' && g.team === myTeam,
  )!;
  const ownChestState = state.chests[myTeam];
  const ownUpgrades = { ...state.upgrades[myTeam] };

  // Strict chat isolation: ONLY own team's teamChat + globalChat
  const teamChat = state.teamChat[myTeam].slice(-8).map((m) => ({ ...m }));
  const globalChat = state.globalChat.slice(-8).map((m) => ({ ...m }));
  const recentAnnouncements = filterPublicAnnouncements(state.events, state.beat);

  const bedSummary = beds
    .map((b) => {
      const code = TEAM_CODES[b.team];
      const statusStr = b.alive ? 'ALIVE' : 'BROKEN';
      const defStr =
        b.alive && b.defenseLayers !== null
          ? ` def=[${b.defenseLayers.map((l) => `${l.kind}:${l.hp}`).join(',')}]`
          : '';
      return `${code}(${b.x},${b.z}):${statusStr}(${teamAliveCounts[b.team]})${defStr}`;
    })
    .join(' | ');

  const enemySummary =
    visibleEnemies.length === 0
      ? 'none'
      : visibleEnemies
          .map(
            (e) =>
              `${e.tag}@(${e.x},${e.z}) d=${e.dist} hp=${e.hp}/${e.maxHp} sw=${SWORD_NAMES[e.swordTier]} ar=${ARMOR_NAMES[e.armorTier]}${e.hasPickaxe ? ' pick' : ''}`,
          )
          .join('; ');

  const upgradeList = [
    ownUpgrades.sharpness ? 'sharpness' : null,
    ownUpgrades.protection ? 'protection' : null,
    ownUpgrades.forge ? 'forge' : null,
  ]
    .filter(Boolean)
    .join(',') || 'none';

  const lines: string[] = [
    `=== BEDWARS BEAT ${state.beat}/${state.config.maxBeats} (SD@${state.config.suddenDeathBeat}${state.suddenDeathTriggered ? ' ACTIVE' : ''}) | ${self.tag} (${TEAM_NAMES[myTeam]}) ===`,
    `YOU: (${self.x},${self.z}) ${self.status}${self.respawnTimer > 0 ? `(${self.respawnTimer}b)` : ''} hp=${self.hp}/${self.maxHp} sw=${SWORD_NAMES[self.swordTier]} ar=${ARMOR_NAMES[self.armorTier]}${self.hasPickaxe ? ' pick' : ''}${onHomeIsland ? ' [HOME]' : ''}`,
    `INV: ${formatInvCompact(self.inv)}`,
    `MATE ${mate.tag}: (${mate.x},${mate.z}) ${mate.status} hp=${mate.hp}/${mate.maxHp} sw=${SWORD_NAMES[mate.swordTier]} ar=${ARMOR_NAMES[mate.armorTier]} inv=[${formatInvCompact(mate.inv)}]`,
    `HOME: gen@(${ownHomeGenState.x},${ownHomeGenState.z}) [iron:${ownHomeGenState.iron} gold:${ownHomeGenState.gold}] | chest@(${ownChestState.x},${ownChestState.z}) [${formatInvCompact(ownChestState.inv)}] | upgrades=[${upgradeList}]`,
    `BEDS: ${bedSummary}`,
    `VISIBLE ENEMIES (r<=${state.config.visionRadius}): ${enemySummary}`,
  ];

  if (recentAnnouncements.length > 0) {
    lines.push(`EVENTS: ${recentAnnouncements.join(' ; ')}`);
  }
  if (teamChat.length > 0) {
    lines.push(
      `TEAM CHAT: ${teamChat.map((m) => `[B${m.beat} ${m.tag}] ${m.text}`).join(' | ')}`,
    );
  }
  if (globalChat.length > 0) {
    lines.push(
      `GLOBAL CHAT: ${globalChat.map((m) => `[B${m.beat} ${m.tag}] ${m.text}`).join(' | ')}`,
    );
  }
  lines.push('MAP (42x42):');
  lines.push(asciiMap);

  return {
    beat: state.beat,
    maxBeats: state.config.maxBeats,
    suddenDeathBeat: state.config.suddenDeathBeat,
    suddenDeathTriggered: state.suddenDeathTriggered,
    visionRadius: state.config.visionRadius,
    self: {
      seatId: self.seatId,
      tag: self.tag,
      team: myTeam,
      teamName: TEAM_NAMES[myTeam],
      x: self.x,
      z: self.z,
      hp: self.hp,
      maxHp: self.maxHp,
      status: self.status,
      respawnTimer: self.respawnTimer,
      swordTier: self.swordTier,
      armorTier: self.armorTier,
      hasPickaxe: self.hasPickaxe,
      onHomeIsland,
      inv: cloneInventory(self.inv),
    },
    teammate: {
      seatId: mate.seatId,
      tag: mate.tag,
      x: mate.x,
      z: mate.z,
      hp: mate.hp,
      maxHp: mate.maxHp,
      status: mate.status,
      respawnTimer: mate.respawnTimer,
      swordTier: mate.swordTier,
      armorTier: mate.armorTier,
      hasPickaxe: mate.hasPickaxe,
      inv: cloneInventory(mate.inv),
    },
    ownUpgrades,
    ownChest: {
      x: ownChestState.x,
      z: ownChestState.z,
      inv: cloneInventory(ownChestState.inv),
    },
    ownHomeGen: {
      x: ownHomeGenState.x,
      z: ownHomeGenState.z,
      iron: ownHomeGenState.iron,
      gold: ownHomeGenState.gold,
    },
    beds,
    teamAliveCounts,
    visibleEnemies,
    visibleGenerators,
    visibleWoolTiles,
    teamChat,
    globalChat,
    recentAnnouncements,
    asciiMap,
    renderedText: lines.join('\n'),
  };
}

/**
 * Strictly asserts that a SeatObservation leaks ZERO hidden information outside seatId's fog-of-war.
 */
export function assertZeroLeakObservation(
  state: MatchState,
  seatId: SeatId,
  obs: SeatObservation,
): void {
  const myTeam = teamOfSeat(seatId);
  const errors: string[] = [];

  // 1. Visible enemies must be alive enemies strictly inside visionRadius
  const seenEnemySeats = new Set<SeatId>();
  for (const enemy of obs.visibleEnemies) {
    if (enemy.team === myTeam) {
      errors.push(`Observed ally ${enemy.tag} inside visibleEnemies`);
    }
    const actual = state.players[enemy.seatId];
    if (actual.status !== 'alive') {
      errors.push(`Non-alive enemy ${enemy.tag} leaked in visibleEnemies`);
    }
    if (!isPointVisibleToSeat(state, seatId, actual.x, actual.z)) {
      errors.push(`Out-of-vision enemy ${enemy.tag} at (${actual.x},${actual.z}) leaked`);
    }
    if (enemy.x !== actual.x || enemy.z !== actual.z) {
      errors.push(`Stale enemy position for ${enemy.tag}`);
    }
    seenEnemySeats.add(enemy.seatId);
  }

  // Also ensure no in-vision alive enemy was missed
  for (const p of state.players) {
    if (p.team !== myTeam && p.status === 'alive' && isPointVisibleToSeat(state, seatId, p.x, p.z)) {
      if (!seenEnemySeats.has(p.seatId)) {
        errors.push(`In-vision enemy ${p.tag} missing from visibleEnemies`);
      }
    }
  }

  // 2. Enemy bed defense layers must be null when bed is outside visionRadius
  for (const bed of obs.beds) {
    if (bed.team !== myTeam) {
      const canSee = isPointVisibleToSeat(state, seatId, bed.x, bed.z);
      if (!canSee && bed.defenseLayers !== null) {
        errors.push(`Enemy bed ${bed.team} defense layers leaked outside visionRadius`);
      }
      if (canSee && bed.defenseLayers === null) {
        errors.push(`In-vision enemy bed ${bed.team} defense layers missing`);
      }
    }
  }

  // 3. Visible generators must be own home gen or strictly inside visionRadius
  for (const gen of obs.visibleGenerators) {
    const isOwnHome = gen.kind === 'home' && gen.team === myTeam;
    if (!isOwnHome && !isPointVisibleToSeat(state, seatId, gen.x, gen.z)) {
      errors.push(`Out-of-vision generator ${gen.id} leaked in visibleGenerators`);
    }
  }

  // 4. Visible wool tiles must be strictly inside visionRadius
  for (const wt of obs.visibleWoolTiles) {
    if (!isPointVisibleToSeat(state, seatId, wt.x, wt.z)) {
      errors.push(`Out-of-vision wool tile at (${wt.x},${wt.z}) leaked`);
    }
  }

  // 5. Team chat isolation: ZERO messages from any other team
  for (const msg of obs.teamChat) {
    if (msg.team !== myTeam || msg.scope !== 'team') {
      errors.push(`Foreign teamChat message from team ${msg.team} leaked to team ${myTeam}`);
    }
  }

  // 6. ASCII map verification: dimensions 42x42, and NO out-of-vision enemy markers or wool tiles
  const rows = obs.asciiMap.split('\n');
  if (rows.length !== MAP_SIZE) {
    errors.push(`ASCII map row count ${rows.length} !== ${MAP_SIZE}`);
  } else {
    for (let z = 0; z < MAP_SIZE; z++) {
      const row = rows[z]!;
      if (row.length !== MAP_SIZE) {
        errors.push(`ASCII map row ${z} length ${row.length} !== ${MAP_SIZE}`);
        break;
      }
      for (let x = 0; x < MAP_SIZE; x++) {
        const ch = row[x]!;
        const visible = isPointVisibleToSeat(state, seatId, x, z);
        if (!visible) {
          if (ch === 'w') {
            errors.push(`Out-of-vision wool tile rendered at (${x},${z}) in ASCII map`);
          }
          if (ch >= '0' && ch <= '7') {
            errors.push(`Out-of-vision enemy '${ch}' rendered at (${x},${z}) in ASCII map`);
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Zero-leak fog violation for seat ${seatId} at beat ${state.beat}:\n${errors.join('\n')}`,
    );
  }
}
