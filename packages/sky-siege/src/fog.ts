/**
 * Sky Siege — Strict Zero-Leak Fog-of-War (visionRadius = 13 Euclidean),
 * Observation Builder, Zero-Leak Verifier, and Crisp 30×30 ASCII + HUD Renderer.
 */

import { isPointVisibleToSeat } from './engine.ts';
import { TEAM_ISLANDS, isOnHomeIsland } from './map-gen.ts';
import {
  MAP_SIZE,
  SHOP_COSTS,
  TEAM_CODES,
  TEAM_NAMES,
  euclideanSq,
  isWoolTile,
  manhattan,
  teammateOfSeat,
  tileIndex,
  type MatchEvent,
  type MatchState,
  type PublicBedSummary,
  type PublicPlayerSummary,
  type SeatId,
  type SeatObservation,
  type ShopItemId,
  type TileKind,
  type VisibleEnemy,
  type VisibleGoldPad,
} from './types.ts';

export function observeSeat(state: MatchState, seatId: SeatId): SeatObservation {
  const self = state.players[seatId]!;
  const mate = state.players[teammateOfSeat(seatId)]!;
  const onHome = isOnHomeIsland(self.team, self.x, self.z);
  const selfTile = state.tiles[tileIndex(self.x, self.z)]!;

  const affordableNow: ShopItemId[] = [];
  if (onHome && self.status === 'alive') {
    const ownBed = state.beds[self.team]!;
    if (!self.hasGoldSword && self.gold >= SHOP_COSTS.sword) affordableNow.push('sword');
    if (ownBed.alive && !ownBed.shield && self.gold >= SHOP_COSTS.shield) affordableNow.push('shield');
    if (self.gold >= SHOP_COSTS.bomb) affordableNow.push('bomb');
  }

  // Build strict 30×30 fog-of-war grid: outside visionRadius = 13 -> null
  const grid: (TileKind | null)[][] = [];
  for (let z = 0; z < MAP_SIZE; z++) {
    const row: (TileKind | null)[] = new Array<TileKind | null>(MAP_SIZE).fill(null);
    for (let x = 0; x < MAP_SIZE; x++) {
      if (isPointVisibleToSeat(state, seatId, x, z)) {
        row[x] = state.tiles[tileIndex(x, z)]!;
      }
    }
    grid.push(row);
  }

  // Visible alive enemies strictly inside Euclidean visionRadius
  const visibleEnemies: VisibleEnemy[] = [];
  for (const p of state.players) {
    if (p.team === self.team || p.status !== 'alive') continue;
    if (!isPointVisibleToSeat(state, seatId, p.x, p.z)) continue;
    const tile = state.tiles[tileIndex(p.x, p.z)]!;
    visibleEnemies.push({
      seatId: p.seatId,
      tag: p.tag,
      team: p.team,
      teamName: TEAM_NAMES[p.team],
      x: p.x,
      z: p.z,
      hp: p.hp,
      maxHp: p.maxHp,
      gold: p.gold,
      hasGoldSword: p.hasGoldSword,
      bombs: p.bombs,
      onWool: isWoolTile(tile),
      distManhattan: manhattan(self.x, self.z, p.x, p.z),
      distEuclidean: Number(Math.sqrt(euclideanSq(self.x, self.z, p.x, p.z)).toFixed(2)),
    });
  }
  visibleEnemies.sort((a, b) => a.distManhattan - b.distManhattan || a.seatId - b.seatId);

  // Visible gold pads strictly inside Euclidean visionRadius
  const visibleGoldPads: VisibleGoldPad[] = [];
  for (const pad of state.goldPads) {
    if (!isPointVisibleToSeat(state, seatId, pad.x, pad.z)) continue;
    visibleGoldPads.push({
      id: pad.id,
      kind: pad.kind,
      team: pad.team,
      x: pad.x,
      z: pad.z,
      gold: pad.gold,
      maxGold: pad.maxGold,
      distManhattan: manhattan(self.x, self.z, pad.x, pad.z),
    });
  }
  visibleGoldPads.sort((a, b) => a.distManhattan - b.distManhattan);

  // Beds: alive/broken is public scoreboard; shield is visible ONLY for own bed or within visionRadius
  const beds: PublicBedSummary[] = state.beds.map((b) => {
    const canSeeShield = b.team === self.team || isPointVisibleToSeat(state, seatId, b.x, b.z);
    return {
      team: b.team,
      teamName: TEAM_NAMES[b.team],
      x: b.x,
      z: b.z,
      alive: b.alive,
      shield: canSeeShield ? b.shield : null,
      distManhattan: manhattan(self.x, self.z, b.x, b.z),
    };
  });

  const scoreboard: PublicPlayerSummary[] = state.players.map((p) => ({
    seatId: p.seatId,
    tag: p.tag,
    team: p.team,
    status: p.status,
    respawnTimer: p.respawnTimer,
  }));

  return {
    beat: state.beat,
    maxBeats: state.config.maxBeats,
    suddenDeathBeat: state.config.suddenDeathBeat,
    suddenDeathActive: state.suddenDeathTriggered,
    finished: state.finished,
    visionRadius: state.config.visionRadius,
    self: {
      seatId: self.seatId,
      tag: self.tag,
      team: self.team,
      teamName: TEAM_NAMES[self.team],
      x: self.x,
      z: self.z,
      hp: self.hp,
      maxHp: self.maxHp,
      status: self.status,
      respawnTimer: self.respawnTimer,
      gold: self.gold,
      hasGoldSword: self.hasGoldSword,
      bombs: self.bombs,
      onHomeIsland: onHome,
      onWool: isWoolTile(selfTile),
      affordableNow,
      stats: { ...self.stats },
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
      gold: mate.gold,
      hasGoldSword: mate.hasGoldSword,
      bombs: mate.bombs,
      onHomeIsland: isOnHomeIsland(mate.team, mate.x, mate.z),
      distManhattan: manhattan(self.x, self.z, mate.x, mate.z),
    },
    grid,
    visibleEnemies,
    visibleGoldPads,
    beds,
    scoreboard,
    // STRICT TEAM ISOLATION: only self.team's private chat!
    teamChat: state.teamChat[self.team].map((m) => ({ ...m })),
    globalChat: state.globalChat.map((m) => ({ ...m })),
  };
}

/**
 * Exhaustively verifies that a SeatObservation leaks ZERO hidden enemy positions,
 * ZERO out-of-vision tiles/pads/bed-shields, and ZERO rival private team chat messages.
 */
export function assertZeroLeakObservation(
  state: MatchState,
  seatId: SeatId,
  obs: SeatObservation,
): void {
  const self = state.players[seatId]!;
  const rSq = state.config.visionRadius * state.config.visionRadius;

  // 1. Grid fog check
  for (let z = 0; z < MAP_SIZE; z++) {
    for (let x = 0; x < MAP_SIZE; x++) {
      const visible = euclideanSq(self.x, self.z, x, z) <= rSq;
      const cell = obs.grid[z]![x]!;
      if (!visible && cell !== null) {
        throw new Error(`Fog leak: seat ${seatId} saw tile ${cell} at (${x},${z}) outside vision`);
      }
      if (visible && cell !== state.tiles[tileIndex(x, z)]) {
        throw new Error(`Fog mismatch: seat ${seatId} at (${x},${z})`);
      }
    }
  }

  // 2. Visible enemies strictly within visionRadius and alive
  for (const e of obs.visibleEnemies) {
    if (e.team === self.team) {
      throw new Error(`Fog error: teammate ${e.tag} in visibleEnemies`);
    }
    const real = state.players[e.seatId]!;
    if (real.status !== 'alive') {
      throw new Error(`Fog leak: non-alive enemy ${e.tag} in visibleEnemies`);
    }
    if (euclideanSq(self.x, self.z, real.x, real.z) > rSq) {
      throw new Error(`Fog leak: hidden enemy ${e.tag} at (${real.x},${real.z}) leaked to seat ${seatId}`);
    }
  }

  // 3. Visible gold pads strictly within visionRadius
  for (const pad of obs.visibleGoldPads) {
    if (euclideanSq(self.x, self.z, pad.x, pad.z) > rSq) {
      throw new Error(`Fog leak: out-of-vision gold pad ${pad.id} leaked to seat ${seatId}`);
    }
  }

  // 4. Enemy bed shield hidden outside visionRadius
  for (const b of obs.beds) {
    if (b.team !== self.team && euclideanSq(self.x, self.z, b.x, b.z) > rSq && b.shield !== null) {
      throw new Error(`Fog leak: enemy bed ${b.team} shield leaked outside vision to seat ${seatId}`);
    }
  }

  // 5. Private team chat strictly isolated to self.team
  for (const m of obs.teamChat) {
    if (m.team !== self.team) {
      throw new Error(`Chat leak: team ${m.team} private chat leaked to seat ${seatId} (team ${self.team})`);
    }
  }
}

function tileToAscii(tile: TileKind | null): string {
  if (tile === null) return '?';
  switch (tile) {
    case 'void':
      return '.';
    case 'island_0':
      return 'r';
    case 'island_1':
      return 'b';
    case 'island_2':
      return 'g';
    case 'island_3':
      return 'y';
    case 'bed_0':
    case 'bed_1':
    case 'bed_2':
    case 'bed_3':
      return 'B';
    case 'gold_pad':
      return '$';
    case 'stone':
      return '#';
    case 'obsidian_trim':
      return '=';
    case 'wool_0':
    case 'wool_1':
    case 'wool_2':
    case 'wool_3':
      return 'w';
  }
}

export function renderAsciiMap(obs: SeatObservation): string {
  const overlay = new Map<string, string>();

  // Mark visible enemies first (uppercase team code or seat digit)
  for (const e of obs.visibleEnemies) {
    overlay.set(`${e.x},${e.z}`, String(e.seatId));
  }
  // Mark teammate if alive & visible
  if (
    obs.teammate.status === 'alive' &&
    obs.grid[obs.teammate.z]?.[obs.teammate.x] !== null
  ) {
    overlay.set(`${obs.teammate.x},${obs.teammate.z}`, 'M');
  }
  // Mark self always as '@'
  if (obs.self.status === 'alive') {
    overlay.set(`${obs.self.x},${obs.self.z}`, '@');
  }

  const lines: string[] = [];
  lines.push('   0         1         2         ');
  lines.push('   012345678901234567890123456789');
  for (let z = 0; z < MAP_SIZE; z++) {
    let rowStr = '';
    for (let x = 0; x < MAP_SIZE; x++) {
      const ov = overlay.get(`${x},${z}`);
      rowStr += ov ?? tileToAscii(obs.grid[z]![x]!);
    }
    lines.push(`${String(z).padStart(2, ' ')} ${rowStr}`);
  }
  return lines.join('\n');
}

export function renderSeatHudText(
  obs: SeatObservation,
  recentEvents: readonly MatchEvent[] = [],
  options?: {
    done?: boolean;
    eliminatedNotice?: boolean;
    warnings?: readonly string[];
    finalBanner?: string;
  },
): string {
  const s = obs.self;
  const m = obs.teammate;
  const ownIsl = TEAM_ISLANDS[s.team];
  const ownBed = obs.beds[s.team]!;
  const lines: string[] = [];

  if (options?.finalBanner) {
    lines.push(options.finalBanner);
    lines.push('');
  }
  if (options?.eliminatedNotice) {
    lines.push('=== YOU HAVE BEEN ELIMINATED (done: true) ===');
    lines.push('');
  }

  const sdNote = obs.suddenDeathActive
    ? 'SUDDEN DEATH ACTIVE (ALL BEDS SHATTERED!)'
    : `Sudden Death @ Beat ${obs.suddenDeathBeat}`;

  lines.push(
    `=== SKY SIEGE | Beat ${obs.beat}/${obs.maxBeats} | ${s.tag} (Team ${s.teamName}) | ${sdNote} ===`,
  );

  if (options?.done) {
    lines.push('done: true');
  }

  if (options?.warnings && options.warnings.length > 0) {
    lines.push(`WARNINGS: ${options.warnings.join(' | ')}`);
  }

  // Ultra-clean HUD
  lines.push(
    `YOU (${s.tag}): Status=${s.status.toUpperCase()}${s.status === 'respawning' ? ` (respawn in ${s.respawnTimer} beats)` : ''} | Pos=(${s.x},${s.z})${s.onHomeIsland ? ' [HOME ISLAND]' : s.onWool ? ' [ON WOOL BRIDGE!]' : ''}`,
  );
  lines.push(
    `HP: ${s.hp}/${s.maxHp} hearts | Gold: ${s.gold} | Gold Sword: ${s.hasGoldSword ? 'YES (2 dmg)' : 'NO (1 dmg)'} | Bombs: ${s.bombs}`,
  );
  lines.push(
    `HOME ISLAND (${s.teamName}): (${ownIsl.minX}..${ownIsl.maxX}, ${ownIsl.minZ}..${ownIsl.maxZ}) | Bed (${ownBed.x},${ownBed.z}): ${ownBed.alive ? (ownBed.shield ? 'ALIVE + SHIELD' : 'ALIVE (NO SHIELD)') : 'BROKEN (PERMADEATH)'} | Home Pad (${ownIsl.homePad.x},${ownIsl.homePad.z})`,
  );

  // AFFORDABLE NOW
  if (s.status === 'alive') {
    if (s.onHomeIsland) {
      const affStr =
        s.affordableNow.length > 0
          ? s.affordableNow.map((i) => `${i} (${SHOP_COSTS[i]}g)`).join(', ')
          : 'none (need shield=2g, bomb=4g, sword=5g)';
      lines.push(`AFFORDABLE NOW: ${affStr}`);
    } else {
      lines.push(`AFFORDABLE NOW: (return to Home Island to buy: shield=2g, bomb=4g, sword=5g)`);
    }
  }

  // Teammate
  lines.push(
    `TEAMMATE (${m.tag}): Status=${m.status.toUpperCase()}${m.status === 'respawning' ? ` (${m.respawnTimer}b)` : ''} | Pos=(${m.x},${m.z}) dist=${m.distManhattan} | HP=${m.hp}/${m.maxHp} | Gold=${m.gold} | Sword=${m.hasGoldSword ? 'GOLD' : 'basic'} | Bombs=${m.bombs}`,
  );

  // Nearby / All Enemy Beds
  const enemyBeds = obs.beds.filter((b) => b.team !== s.team).sort((a, b) => a.distManhattan - b.distManhattan);
  const nearestAliveBed = enemyBeds.find((b) => b.alive);
  if (nearestAliveBed) {
    const sh =
      nearestAliveBed.shield === null
        ? 'shield=?'
        : nearestAliveBed.shield
          ? 'SHIELDED'
          : 'UNSHIELDED';
    const rangeHints: string[] = [];
    if (nearestAliveBed.distManhattan <= 2) rangeHints.push('IN MELEE RANGE!');
    if (nearestAliveBed.distManhattan <= 4 && s.bombs > 0) rangeHints.push('IN BOMB RANGE!');
    lines.push(
      `NEARBY ENEMY BED: ${nearestAliveBed.teamName} (${nearestAliveBed.x},${nearestAliveBed.z}) dist=${nearestAliveBed.distManhattan} [${sh}]${rangeHints.length ? ' ' + rangeHints.join(' ') : ''}`,
    );
  }
  lines.push(
    'ALL BEDS: ' +
      obs.beds
        .map((b) => {
          const sh = !b.alive ? 'BROKEN' : b.shield === null ? 'ALIVE(sh:?)' : b.shield ? 'ALIVE+SHIELD' : 'ALIVE';
          return `${b.teamName}(${b.x},${b.z}):${sh}`;
        })
        .join(' | '),
  );

  // Scoreboard
  lines.push(
    'PLAYERS: ' +
      obs.scoreboard
        .map(
          (p) =>
            `${p.tag}:${p.status === 'alive' ? 'OK' : p.status === 'respawning' ? `R${p.respawnTimer}` : 'OUT'}`,
        )
        .join(' '),
  );

  // Visible Enemies
  if (obs.visibleEnemies.length > 0) {
    lines.push('VISIBLE ENEMIES (within 13 tiles):');
    for (const e of obs.visibleEnemies) {
      const tags: string[] = [];
      if (e.onWool) tags.push('ON WOOL!');
      if (e.distManhattan <= 2) tags.push('MELEE/BREAK RANGE');
      else if (e.distManhattan <= 4 && s.bombs > 0) tags.push('BOMB RANGE');
      lines.push(
        `  - ${e.tag} (${e.teamName}) @ (${e.x},${e.z}) dist=${e.distManhattan} | HP=${e.hp}/${e.maxHp} | Gold=${e.gold} | Sword=${e.hasGoldSword ? 'GOLD' : 'basic'} | Bombs=${e.bombs}${tags.length ? ' [' + tags.join(', ') + ']' : ''}`,
      );
    }
  } else {
    lines.push('VISIBLE ENEMIES: none within 13 tiles');
  }

  // Visible Gold Pads
  if (obs.visibleGoldPads.length > 0) {
    lines.push(
      'VISIBLE GOLD PADS: ' +
        obs.visibleGoldPads
          .map((g) => `${g.id}@(${g.x},${g.z})=${g.gold}/${g.maxGold}g(d=${g.distManhattan})`)
          .join(' | '),
    );
  } else {
    lines.push('VISIBLE GOLD PADS: none within 13 tiles (Center pads @ (14,14),(15,14),(15,15),(14,15))');
  }

  // Recent Events (filtered to public events OR events involving self/teammate OR within vision!)
  const visibleEvents = recentEvents.filter((ev) => {
    if (
      ev.kind === 'bed_destroyed' ||
      ev.kind === 'bed_shield_broken' ||
      ev.kind === 'kill' ||
      ev.kind === 'void_kill' ||
      ev.kind === 'sudden_death' ||
      ev.kind === 'match_end'
    ) {
      return true;
    }
    if (ev.actorSeat === s.seatId || ev.actorSeat === m.seatId || ev.targetSeat === s.seatId || ev.targetSeat === m.seatId) {
      return true;
    }
    if (typeof ev.x === 'number' && typeof ev.z === 'number') {
      return obs.grid[ev.z]?.[ev.x] !== null;
    }
    return false;
  });

  if (visibleEvents.length > 0) {
    lines.push('LAST BEAT EVENTS:');
    for (const ev of visibleEvents.slice(-10)) {
      lines.push(`  * ${ev.detail}`);
    }
  }

  // Private Team Chat
  const recentTeam = obs.teamChat.slice(-6);
  lines.push(
    recentTeam.length > 0
      ? 'TEAM CHAT (PRIVATE): ' + recentTeam.map((c) => `[b${c.beat} ${c.tag}] ${c.text}`).join(' | ')
      : 'TEAM CHAT (PRIVATE): (none yet — use chat_team to coordinate with ' + m.tag + '!)',
  );

  // Public Diplomacy Chat
  const recentGlobal = obs.globalChat.slice(-6);
  lines.push(
    recentGlobal.length > 0
      ? 'ALL CHAT (PUBLIC): ' + recentGlobal.map((c) => `[b${c.beat} ${c.tag}/${TEAM_CODES[c.team]}] ${c.text}`).join(' | ')
      : 'ALL CHAT (PUBLIC): (none yet — use chat_all for 4-team diplomacy/bluffs!)',
  );

  // Crisp 30×30 ASCII Map
  lines.push('');
  lines.push('MAP (30×30, @=you M=mate 0-7=enemy B=bed $=gold_pad w=wool #=center ==trim r/b/g/y=home .=void ?=fog):');
  lines.push(renderAsciiMap(obs));

  return lines.join('\n');
}
