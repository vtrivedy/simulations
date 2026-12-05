#!/usr/bin/env node
/**
 * Banner Run CTF — Head-to-Head PvP Streamable HTTP MCP Server
 *
 * Hosts a single live Pure 4v4 CTF match (`broken_river`, `pureRules: true`)
 * with two team-isolated Streamable HTTP MCP endpoints:
 *   - POST /mcp/ember  -> Team 0 (Ember, units 0..3)
 *   - POST /mcp/tide   -> Team 1 (Tide,  units 4..7)
 *
 * Exposes ONLY 3 clean MCP tools to each team:
 *   1. `ctf_rules`   — concise Pure 4v4 rules & 5 verbs
 *   2. `ctf_observe` — zero-leak 2D ASCII fog-of-war map + tactical cues
 *   3. `ctf_step`    — submit simultaneous orders for all 4 units (barrier-synced!)
 *
 * Zero external dependencies (Node 22+ built-ins only).
 */

import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BEAT,
  DEPTH,
  PURE_DEMO_CAP,
  PURE_DEMO_REGEN_BEATS,
  PURE_KIT_SPEC,
  PURE_PLANK_CAP,
  PURE_PLANK_REGEN_BEATS,
  TEAM_NAMES,
  WIDTH,
  assertZeroLeakTeamObservation,
  checkInvariants,
  computeFlagProgressTiebreak,
  createMatch,
  fnv1a64Hex,
  isOnOwnHalf,
  manhattan,
  observeTeam,
  stateHash,
  stepBeat,
  tileIndex,
  type MapFamily,
  type MatchEvent,
  type MatchState,
  type ReplayFrame,
  type ReplayRecord,
  type SeatCommand,
  type SeatDecision,
  type TeamId,
  type TeamObservation,
  type TeamSize,
  type Tile,
  type TileDiff,
  type TileKind,
} from '../../ctf-engine/src/index.ts';

// ============================================================================
// Constants & Types
// ============================================================================

const ANTHROPIC_RESULT_META = { 'anthropic/maxResultSizeChars': 500_000 };
const MAX_BODY_BYTES = 1_048_576;

export interface PvpServerConfig {
  host: string;
  port: number;
  outputDir: string;
  map: MapFamily;
  seed: number;
  beats: number;
  teamSize: TeamSize;
  pureRules: boolean;
  teamModels: [string, string];
  barrierTimeoutMs: number;
}

interface PendingTeamSubmission {
  beat: number;
  team: TeamId;
  decisions: Map<number, SeatDecision>;
  plan: string;
  normalizedOrders: Record<string, SeatCommand>;
  warnings: string[];
  resolve: (payload: string) => void;
  timer: NodeJS.Timeout;
}

interface RecordedBeat {
  beat: number;
  tick: number;
  emberPlan: string;
  tidePlan: string;
  emberOrders: Record<string, SeatCommand>;
  tideOrders: Record<string, SeatCommand>;
  events: string[];
  score: [number, number];
  stateHash: string;
}

interface CoachEventLog {
  beat: number;
  tick: number;
  team: TeamId;
  summary: string;
  kind: 'plan';
}

// ============================================================================
// Helpers
// ============================================================================

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

function appendJsonl(filePath: string, entry: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  appendFileSync(filePath, JSON.stringify(entry) + '\n', 'utf8');
}

function teamSeatIds(team: TeamId, teamSize: TeamSize): number[] {
  const start = team === 0 ? 0 : teamSize;
  return Array.from({ length: teamSize }, (_, i) => start + i);
}

function seatLabel(seatId: number, teamSize: TeamSize): string {
  return seatId < teamSize ? `E${seatId}` : `T${seatId}`;
}

function tileKindChar(kind: TileKind | null): string {
  if (kind === null) return '?';
  switch (kind) {
    case 'void':
      return '~';
    case 'stone':
      return '#';
    case 'ridge':
      return '^';
    case 'plank':
      return '=';
    case 'dirt':
      return ':';
    case 'floor':
    default:
      return '.';
  }
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        rejectBody(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectBody);
  });
}

// ============================================================================
// Rules & 2D ASCII Fog-of-War Renderer
// ============================================================================

function buildRulesText(cfg: PvpServerConfig, team: TeamId): string {
  const myName = TEAM_NAMES[team];
  const oppTeam: TeamId = team === 0 ? 1 : 0;
  const oppName = TEAM_NAMES[oppTeam];
  const myIds = teamSeatIds(team, cfg.teamSize);
  const oppIds = teamSeatIds(oppTeam, cfg.teamSize);
  const halfBeats = Math.floor(cfg.beats / 2);

  return [
    `# Banner Run — Pure ${cfg.teamSize}v${cfg.teamSize} Capture The Flag (${cfg.map})`,
    '',
    `You command **${myName}** (units ${myIds.map((id) => `${seatLabel(id, cfg.teamSize)}=${id}`).join(', ')}) vs **${oppName}** (units ${oppIds.map((id) => `${seatLabel(id, cfg.teamSize)}=${id}`).join(', ')}).`,
    `Match length: **${cfg.beats} beats** (Halftime side-swap at Beat ${halfBeats}).`,
    '',
    '## Win Condition',
    '- Score more flag captures than the opponent.',
    '- Capture = step onto enemy flag (auto-pickup) and bring it onto your home pedestal while your own flag is home.',
    '- Tiebreak if captures are equal: closest flag progress toward scoring.',
    '',
    '## Map (`broken_river`, 48x24: x=0..47, z=0..23)',
    '- A vertical river (`~`) divides the arena along columns `x=23` and `x=24`.',
    '- **Beat 0 starts with ZERO complete bridges!** There are 3 crossing lanes where **1 single `place` plank** completes a bridge:',
    '  - **North (`z=4`)**: `(23,4)` and `(24,4)` (one is floor/plank, the other is `~` gap).',
    '  - **Center (`z=11` & `z=12`)**: `(23,11)/(24,11)` and `(23,12)/(24,12)`.',
    '  - **South (`z=19`)**: `(23,19)` and `(24,19)`.',
    '- Pedestals: West `(10,11)` and East `(37,12)`.',
    `- Half 1 (Beats 0..${halfBeats - 1}): Ember owns West (x <= 23), Tide owns East (x >= 24).`,
    `- Half 2 (Beats ${halfBeats}..${cfg.beats - 1}): **Sides swap!** Ember owns East (x >= 24), Tide owns West (x <= 23). Existing bridges stay!`,
    '',
    '## Uniform Unit Stats (Pure Rules — Zero Gadgets/Classes)',
    `- Move speed: **${PURE_KIT_SPEC.speed} tiles/beat** (${PURE_KIT_SPEC.carrySpeed} tiles/beat while carrying flag).`,
    `- Vision radius: **${PURE_KIT_SPEC.vision} tiles** (team shares merged vision; unseen tiles are \`?\`).`,
    `- Planks: start with **${PURE_KIT_SPEC.planks}**, regen +1 every ${PURE_PLANK_REGEN_BEATS} beats (cap ${PURE_PLANK_CAP}).`,
    `- Demos: start with **${PURE_KIT_SPEC.demos}**, regen +1 every ${PURE_DEMO_REGEN_BEATS} beats (cap ${PURE_DEMO_CAP}).`,
    '- HP: **1 HP** (1 tag = instant KO, enemy drops flag & respawns at home in 2 beats).',
    '',
    '## Simultaneous Turns & The 5 Verbs',
    'Both teams submit orders for all 4 units simultaneously. Each beat plays out over 20 micro-steps:',
    '1. `{"op": "go", "x": <int>, "z": <int>}` — Move along shortest walkable path toward `(x, z)` (cannot walk on `~` water or `#` wall).',
    '2. `{"op": "place", "x": <int>, "z": <int>}` — Build a plank (`=`) on an **adjacent** (Manhattan dist <= 1) `~` water tile. Costs 1 plank.',
    '3. `{"op": "demo", "x": <int>, "z": <int>}` — Destroy an **adjacent** (dist <= 1) `=` plank (turns back into `~`, drops anyone on it!). Costs 1 demo.',
    '4. `{"op": "tag", "target": <enemyId>}` — Tag enemy unit `<enemyId>`. **Works ONLY when enemy is on YOUR half AND within Manhattan distance <= 1.** 1-beat cooldown.',
    '5. `{"op": "pass", "target": <allyId>}` (dist <= 1 handoff) or `{"op": "throw", "x": <int>, "z": <int>}` (range <= 6 tiles) — Pass or throw carried flag!',
    '6. `{"op": "wait"}` — Hold current tile.',
    '',
    '## Key Tactical Rules',
    '- **Bridge first!** Walk to the bank tile adjacent to a `~` crossing gap (e.g. `(22,4)` or `(25,4)` or `(23,4)`), then call `place` on the `~` tile.',
    '- **Own-half tag rule:** Anyone can tag ANY enemy on YOUR half. You cannot tag enemies on their half.',
    '- **Return your own dropped flag:** Walk onto your own dropped flag to return it instantly to your home pedestal.',
    '- **Play all beats:** Keep calling `ctf_step` every beat until `"MATCH OVER"` (`done: true`).',
  ].join('\n');
}

function buildVisibleTileMap(obs: TeamObservation): Map<number, Tile> {
  const map = new Map<number, Tile>();
  for (const t of obs.visibleTiles) {
    map.set(tileIndex(t.x, t.z), t);
  }
  return map;
}

function renderTeamAsciiMap(obs: TeamObservation, tileMap: Map<number, Tile>, teamSize: TeamSize): string {
  const grid: string[][] = [];
  for (let z = 0; z < DEPTH; z++) {
    const row: string[] = [];
    for (let x = 0; x < WIDTH; x++) {
      const t = tileMap.get(tileIndex(x, z));
      row.push(tileKindChar(t ? t.kind : null));
    }
    grid.push(row);
  }

  // Mark pedestals if visible
  const [hx, hz] = obs.home;
  if (tileMap.has(tileIndex(hx, hz))) grid[hz][hx] = 'H';
  const [ex, ez] = obs.enemyHome;
  if (tileMap.has(tileIndex(ex, ez))) grid[ez][ex] = 'X';

  // Mark visible loose/home flags
  for (const f of obs.visibleFlags) {
    if (f.carrier === null && f.x >= 0 && f.x < WIDTH && f.z >= 0 && f.z < DEPTH) {
      grid[f.z][f.x] = f.team === obs.team ? 'F' : 'E';
    }
  }

  // Mark visible enemies
  for (const p of obs.visiblePlayers) {
    if (p.team === obs.team) continue;
    grid[p.z][p.x] = p.carrying !== null ? '!' : String(p.id);
  }

  // Mark friendly units on top
  for (const seat of obs.seats) {
    const u = seat.self;
    if (u.wait > 0) continue;
    grid[u.z][u.x] = u.carrying !== null ? '*' : String(u.id);
  }

  const tens = '    ' + Array.from({ length: WIDTH }, (_, x) => (x % 10 === 0 ? String(Math.floor(x / 10)) : ' ')).join('');
  const ones = '    ' + Array.from({ length: WIDTH }, (_, x) => String(x % 10)).join('');
  const lines = [tens, ones];
  for (let z = 0; z < DEPTH; z++) {
    lines.push(`${String(z).padStart(2, ' ')} |${grid[z].join('')}| ${String(z).padStart(2, ' ')}`);
  }
  const myIds = teamSeatIds(obs.team, teamSize).join('/');
  const oppIds = teamSeatIds(obs.team === 0 ? 1 : 0, teamSize).join('/');
  lines.push(
    `Legend: . floor | ~ water | = plank | # wall | ^ ridge | ? fog | H your pedestal | X enemy pedestal | F your flag | E enemy flag | ${myIds} your units (* carrying) | ${oppIds} visible enemies (! carrying)`
  );
  return lines.join('\n');
}

function summarizeBridges(tileMap: Map<number, Tile>): string[] {
  const crossings: Array<{ name: string; tiles: Array<[number, number]> }> = [
    { name: 'North (z=4)', tiles: [[23, 4], [24, 4]] },
    { name: 'Center-N (z=11)', tiles: [[23, 11], [24, 11]] },
    { name: 'Center-S (z=12)', tiles: [[23, 12], [24, 12]] },
    { name: 'South (z=19)', tiles: [[23, 19], [24, 19]] },
  ];
  return crossings.map((c) => {
    const parts = c.tiles.map(([x, z]) => {
      const t = tileMap.get(tileIndex(x, z));
      const status = !t ? 'fog(?)' : t.kind === 'void' ? 'GAP(~)' : t.kind === 'plank' ? 'PLANK(=)' : t.kind;
      return `(${x},${z})=${status}`;
    });
    const open = c.tiles.every(([x, z]) => {
      const t = tileMap.get(tileIndex(x, z));
      return t !== undefined && t.kind !== 'void' && t.kind !== 'stone';
    });
    return `- ${c.name}: ${open ? 'OPEN' : 'BLOCKED/UNKNOWN'} [${parts.join(', ')}]`;
  });
}

function buildObservationText(
  state: MatchState,
  team: TeamId,
  lastEvents: string[],
  done: boolean,
  warnings: string[] = []
): string {
  const obs = observeTeam(state, team);
  assertZeroLeakTeamObservation(state, team, obs);
  const tileMap = buildVisibleTileMap(obs);

  const teamSize = state.config.teamSize;
  const oppTeam: TeamId = team === 0 ? 1 : 0;
  const myName = TEAM_NAMES[team];
  const oppName = TEAM_NAMES[oppTeam];
  const maxBeats = Math.round(state.config.limit / BEAT);
  const halfBeats = Math.round(state.config.halfTicks / BEAT);
  const myHalfDesc =
    obs.side === 0
      ? 'West half (x <= 23) — you can TAG any enemy with x <= 23!'
      : 'East half (x >= 24) — you can TAG any enemy with x >= 24!';

  const myFlagVis = obs.visibleFlags.find((f) => f.team === team);
  const oppFlagVis = obs.visibleFlags.find((f) => f.team === oppTeam);

  const lines: string[] = [];
  if (done) {
    const tb = computeFlagProgressTiebreak(state);
    const winnerText =
      tb.winner === 'draw'
        ? `DRAW (best flag dist: Ember ${tb.emberBestDist} vs Tide ${tb.tideBestDist})`
        : `${TEAM_NAMES[tb.winner]} WINS! (${state.score[0]}-${state.score[1]}${state.score[0] === state.score[1] ? `, tiebreak dist ${tb.emberBestDist} vs ${tb.tideBestDist}` : ''})`;
    lines.push(`=== MATCH OVER (Beat ${obs.beat}/${maxBeats}) — ${winnerText} ===`);
    lines.push('done: true — Match complete! You may now give a brief final summary.');
  } else {
    lines.push(
      `=== BEAT ${obs.beat} / ${maxBeats} (Period ${obs.period}: ${obs.period === 1 ? 'HALF 1' : 'HALF 2 — SIDES SWAPPED!'}) | YOU ARE ${myName.toUpperCase()} ===`
    );
  }

  lines.push(
    `Score: Ember ${obs.score[0]} - ${obs.score[1]} Tide | Your Half: ${myHalfDesc}`,
    `Your Pedestal (H): (${obs.home[0]},${obs.home[1]}) | Enemy Pedestal (X): (${obs.enemyHome[0]},${obs.enemyHome[1]})`,
    `Your Flag (${myName}): ${myFlagVis ? `at (${myFlagVis.x},${myFlagVis.z})${myFlagVis.carrier !== null ? ` carried by unit ${myFlagVis.carrier}` : ' (on ground/pedestal)'}` : 'STOLEN / IN FOG!'}`,
    `Enemy Flag (${oppName}): ${oppFlagVis ? `at (${oppFlagVis.x},${oppFlagVis.z})${oppFlagVis.carrier !== null ? ` carried by unit ${oppFlagVis.carrier}` : ' (on ground/pedestal)'}` : `in fog (pedestal at ${obs.enemyHome[0]},${obs.enemyHome[1]})`}`
  );

  if (lastEvents.length > 0) {
    lines.push('', '## Last Beat Events');
    for (const ev of lastEvents) lines.push(`- ${ev}`);
  }
  if (warnings.length > 0) {
    lines.push('', '## Order Warnings');
    for (const w of warnings) lines.push(`- ${w}`);
  }

  lines.push('', '## River Crossings (3 Equal 1-Plank Lanes)');
  lines.push(...summarizeBridges(tileMap));

  lines.push('', `## Your ${teamSize} Units (${myName})`);
  for (const seat of obs.seats) {
    const u = seat.self;
    const alive = u.wait === 0;
    const carryStr = u.carrying !== null ? `CARRYING ${TEAM_NAMES[u.carrying]} FLAG` : 'empty';
    const statusStr = alive ? `ALIVE at (${u.x},${u.z})` : `KO (respawns in ${Math.ceil(u.wait / BEAT)}b)`;
    const cdStr = u.tagCooldown > 0 ? ` tagCD=${u.tagCooldown}` : '';
    const adjGaps: string[] = [];
    const adjPlanks: string[] = [];
    if (alive) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = u.x + dx;
        const nz = u.z + dz;
        if (nx >= 0 && nx < WIDTH && nz >= 0 && nz < DEPTH) {
          const t = tileMap.get(tileIndex(nx, nz));
          if (t?.kind === 'void') adjGaps.push(`(${nx},${nz})`);
          if (t?.kind === 'plank') adjPlanks.push(`(${nx},${nz})`);
        }
      }
    }
    const adjNote = [
      adjGaps.length > 0 ? `adjWaterGap=${adjGaps.join(',')}` : '',
      adjPlanks.length > 0 ? `adjPlank=${adjPlanks.join(',')}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    lines.push(
      `- Unit ${u.id} (${seatLabel(u.id, teamSize)}): ${statusStr} | ${carryStr} | planks=${u.planks} demos=${u.demos}${cdStr}${adjNote ? ' | ' + adjNote : ''}`
    );
  }

  const visibleEnemies = obs.visiblePlayers.filter((p) => p.team !== team);
  lines.push('', `## Visible Enemies (${visibleEnemies.length} seen)`);
  if (visibleEnemies.length === 0) {
    lines.push('- None currently in team vision.');
  } else {
    for (const e of visibleEnemies) {
      const onMyHalf = isOnOwnHalf(obs.side, e.x);
      const nearestAlly = obs.seats
        .filter((s) => s.self.wait === 0)
        .map((s) => ({ id: s.self.id, d: manhattan(s.self.x, s.self.z, e.x, e.z), cd: s.self.tagCooldown }))
        .sort((a, b) => a.d - b.d)[0];
      const tagCue =
        onMyHalf && nearestAlly && nearestAlly.d <= 1 && nearestAlly.cd === 0
          ? ` **TAGGABLE NOW by unit ${nearestAlly.id}!**`
          : onMyHalf
            ? ` (ON YOUR HALF — nearest ally ${nearestAlly?.id} dist=${nearestAlly?.d})`
            : ` (on enemy half — cannot tag yet; nearest ally ${nearestAlly?.id} dist=${nearestAlly?.d})`;
      const carryStr = e.carrying !== null ? ` CARRYING ${TEAM_NAMES[e.carrying]} FLAG!` : '';
      lines.push(`- Enemy ${e.id} (${seatLabel(e.id, teamSize)}): (${e.x},${e.z})${carryStr}${tagCue}`);
    }
  }

  lines.push('', '## 2D Fog-of-War Map (48x24)');
  lines.push('```');
  lines.push(renderTeamAsciiMap(obs, tileMap, teamSize));
  lines.push('```');

  if (!done) {
    const myIds = teamSeatIds(team, teamSize);
    lines.push(
      '',
      `Beat ${obs.beat} of ${maxBeats} (halftime swap at Beat ${halfBeats}). Call \`ctf_step\` now with orders for units ${myIds.map((i) => `"${i}"`).join(', ')}.`
    );
  }
  return lines.join('\n');
}

// ============================================================================
// Order Parser
// ============================================================================

function resolveGoalGoCommand(
  goalX: number,
  goalZ: number,
  seatObs: TeamObservation['seats'][number],
  visibleTileMap: Map<number, Tile>
): SeatCommand {
  const goOptions = seatObs.options.filter(
    (o): o is { op: 'go'; x: number; z: number } => o.op === 'go'
  );
  if (goOptions.length === 0) return { op: 'wait' };

  // Direct hit: goal is already within 1-beat speed!
  const direct = goOptions.find((o) => o.x === goalX && o.z === goalZ);
  if (direct) return direct;

  // Zero-leak BFS from (goalX, goalZ) over known/assumed-walkable tiles
  // (river columns x=23,24 treated as water unless currently visible as walkable)
  const dist = new Int16Array(WIDTH * DEPTH).fill(-1);
  const goalIdx = tileIndex(goalX, goalZ);
  dist[goalIdx] = 0;
  const queue: number[] = [goalIdx];
  const isPassable = (x: number, z: number): boolean => {
    const t = visibleTileMap.get(tileIndex(x, z));
    if (t) return t.kind !== 'void' && t.kind !== 'stone';
    // Unseen fog: river columns x=23,24 are water unless observed bridged
    if (x === 23 || x === 24) return false;
    return true;
  };
  for (let head = 0; head < queue.length; head++) {
    const idx = queue[head]!;
    const cx = idx % WIDTH;
    const cz = Math.floor(idx / WIDTH);
    const cd = dist[idx]!;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (nx < 0 || nx >= WIDTH || nz < 0 || nz >= DEPTH) continue;
      const nIdx = tileIndex(nx, nz);
      if (dist[nIdx] !== -1) continue;
      if (!isPassable(nx, nz)) continue;
      dist[nIdx] = cd + 1;
      queue.push(nIdx);
    }
  }

  // Pick the legal 1-beat go option minimizing BFS distance to goal (fallback: Manhattan)
  let best = goOptions[0]!;
  let bestBfs = dist[tileIndex(best.x, best.z)]!;
  let bestMan = manhattan(best.x, best.z, goalX, goalZ);
  let bestStep = manhattan(seatObs.self.x, seatObs.self.z, best.x, best.z);

  for (const opt of goOptions) {
    const b = dist[tileIndex(opt.x, opt.z)]!;
    const m = manhattan(opt.x, opt.z, goalX, goalZ);
    const s = manhattan(seatObs.self.x, seatObs.self.z, opt.x, opt.z);
    const bReach = b >= 0;
    const bestReach = bestBfs >= 0;
    const better =
      (bReach && !bestReach) ||
      (bReach && bestReach && (b < bestBfs || (b === bestBfs && (m < bestMan || (m === bestMan && s > bestStep))))) ||
      (!bReach && !bestReach && (m < bestMan || (m === bestMan && s > bestStep)));
    if (better) {
      best = opt;
      bestBfs = b;
      bestMan = m;
      bestStep = s;
    }
  }
  return best;
}

function parseTeamOrders(
  rawOrders: unknown,
  team: TeamId,
  teamSize: TeamSize,
  plan: string,
  teamObs?: TeamObservation
): { decisions: Map<number, SeatDecision>; normalizedOrders: Record<string, SeatCommand>; warnings: string[] } {
  const decisions = new Map<number, SeatDecision>();
  const normalizedOrders: Record<string, SeatCommand> = {};
  const warnings: string[] = [];
  const validIds = teamSeatIds(team, teamSize);
  const visibleTileMap = teamObs ? buildVisibleTileMap(teamObs) : null;
  const seatById = new Map((teamObs?.seats ?? []).map((s) => [s.id, s]));

  const mapInput: Record<string, unknown> =
    rawOrders && typeof rawOrders === 'object' && !Array.isArray(rawOrders)
      ? (rawOrders as Record<string, unknown>)
      : {};

  for (const id of validIds) {
    const raw =
      mapInput[String(id)] ??
      mapInput[seatLabel(id, teamSize)] ??
      mapInput[seatLabel(id, teamSize).toLowerCase()];

    let cmd = parseSingleCommand(raw, id, warnings);
    const seatObs = seatById.get(id);
    if (cmd.op === 'go' && seatObs && visibleTileMap) {
      if (seatObs.self.wait > 0) {
        cmd = { op: 'wait' };
      } else {
        cmd = resolveGoalGoCommand(cmd.x, cmd.z, seatObs, visibleTileMap);
      }
    } else if (seatObs && cmd.op !== 'wait') {
      // Warn immediately if a non-go command is not in legal seat.options so agent can adapt next beat
      const legal = seatObs.options.some((o) => JSON.stringify(o) === JSON.stringify(cmd));
      if (!legal) {
        if (seatObs.self.wait > 0) {
          cmd = { op: 'wait' };
        } else {
          warnings.push(`Unit ${id}: ${JSON.stringify(cmd)} not currently legal (must be adjacent / in range / on own half) -> wait`);
          cmd = { op: 'wait' };
        }
      }
    }
    normalizedOrders[String(id)] = cmd;
    decisions.set(id, {
      command: cmd,
      message: id === validIds[0] && plan ? plan.slice(0, 140) : undefined,
    });
  }

  return { decisions, normalizedOrders, warnings };
}

function parseSingleCommand(raw: unknown, unitId: number, warnings: string[]): SeatCommand {
  if (!raw || typeof raw !== 'object') {
    warnings.push(`Unit ${unitId}: missing order -> wait`);
    return { op: 'wait' };
  }
  const obj = raw as Record<string, unknown>;
  const rawOp = String(obj.op ?? obj.type ?? obj.action ?? 'wait').toLowerCase().trim();
  const x = typeof obj.x === 'number' ? Math.round(obj.x) : Number.isFinite(Number(obj.x)) ? Math.round(Number(obj.x)) : NaN;
  const z = typeof obj.z === 'number' ? Math.round(obj.z) : Number.isFinite(Number(obj.z)) ? Math.round(Number(obj.z)) : NaN;
  const rawTarget = obj.target ?? obj.targetId ?? obj.unit ?? obj.ally ?? obj.enemy;
  const target =
    typeof rawTarget === 'number'
      ? Math.round(rawTarget)
      : typeof rawTarget === 'string' && /^[ETet]?\d+$/.test(rawTarget.trim())
        ? parseInt(rawTarget.replace(/^[ETet]/, ''), 10)
        : NaN;

  switch (rawOp) {
    case 'go':
    case 'move':
      if (!Number.isFinite(x) || !Number.isFinite(z)) {
        warnings.push(`Unit ${unitId}: invalid go coords -> wait`);
        return { op: 'wait' };
      }
      return { op: 'go', x: Math.max(0, Math.min(WIDTH - 1, x)), z: Math.max(0, Math.min(DEPTH - 1, z)) };
    case 'place':
    case 'bridge':
      if (!Number.isFinite(x) || !Number.isFinite(z)) {
        warnings.push(`Unit ${unitId}: invalid place coords -> wait`);
        return { op: 'wait' };
      }
      return { op: 'place', x: Math.max(0, Math.min(WIDTH - 1, x)), z: Math.max(0, Math.min(DEPTH - 1, z)) };
    case 'demo':
    case 'demolish':
    case 'break':
      if (!Number.isFinite(x) || !Number.isFinite(z)) {
        warnings.push(`Unit ${unitId}: invalid demo coords -> wait`);
        return { op: 'wait' };
      }
      return { op: 'demo', x: Math.max(0, Math.min(WIDTH - 1, x)), z: Math.max(0, Math.min(DEPTH - 1, z)) };
    case 'tag':
      if (!Number.isFinite(target)) {
        warnings.push(`Unit ${unitId}: invalid tag target -> wait`);
        return { op: 'wait' };
      }
      return { op: 'tag', target };
    case 'pass':
    case 'handoff':
      if (!Number.isFinite(target)) {
        warnings.push(`Unit ${unitId}: invalid pass target -> wait`);
        return { op: 'wait' };
      }
      return { op: 'pass', target };
    case 'throw':
      if (!Number.isFinite(x) || !Number.isFinite(z)) {
        warnings.push(`Unit ${unitId}: invalid throw coords -> wait`);
        return { op: 'wait' };
      }
      return { op: 'throw', x: Math.max(0, Math.min(WIDTH - 1, x)), z: Math.max(0, Math.min(DEPTH - 1, z)) };
    case 'wait':
    case 'hold':
      return { op: 'wait' };
    default:
      warnings.push(`Unit ${unitId}: unknown op "${rawOp}" -> wait`);
      return { op: 'wait' };
  }
}

function formatEventLine(ev: MatchEvent, ts: TeamSize, score: [number, number]): string | null {
  switch (ev.type) {
    case 'place':
      return `${seatLabel(ev.actor ?? 0, ts)} placed plank at (${ev.x},${ev.z})`;
    case 'demo':
      return `${seatLabel(ev.actor ?? 0, ts)} demolished plank at (${ev.x},${ev.z})`;
    case 'steal':
    case 'pickup':
      return `${seatLabel(ev.actor ?? 0, ts)} PICKED UP ${TEAM_NAMES[ev.flag ?? 0]} flag!`;
    case 'return':
      return `${seatLabel(ev.actor ?? 0, ts)} RETURNED ${TEAM_NAMES[ev.flag ?? 0]} flag to pedestal!`;
    case 'capture':
      return `GOAL!! ${TEAM_NAMES[ev.team ?? 0]} SCORED via ${seatLabel(ev.actor ?? 0, ts)}! Score: Ember ${score[0]} - ${score[1]} Tide`;
    case 'tag':
      return `${seatLabel(ev.actor ?? 0, ts)} TAGGED ${seatLabel(ev.target ?? 0, ts)}!`;
    case 'pass':
      return `${seatLabel(ev.actor ?? 0, ts)} passed flag to ${seatLabel(ev.target ?? 0, ts)}`;
    case 'throw':
      return `${seatLabel(ev.actor ?? 0, ts)} threw flag to (${ev.x},${ev.z})`;
    case 'catch':
      return `${seatLabel(ev.actor ?? 0, ts)} caught thrown flag!`;
    case 'intercept':
      return `${seatLabel(ev.actor ?? 0, ts)} INTERCEPTED thrown flag!`;
    case 'halftime':
      return `HALFTIME! Sides swapped: Ember now owns East (x>=24), Tide now owns West (x<=23). Existing bridges stay!`;
    case 'void_fall':
    case 'fall':
      return `${seatLabel(ev.actor ?? 0, ts)} fell into the river!`;
    default:
      return null;
  }
}

// ============================================================================
// PvP Match Coordinator (Barrier-Synchronized)
// ============================================================================

export class PvpMatchCoordinator {
  readonly cfg: PvpServerConfig;
  readonly state: MatchState;
  readonly initialTiles: Tile[];
  readonly frames: ReplayFrame[] = [];
  readonly recordedBeats: RecordedBeat[] = [];
  readonly coachEvents: CoachEventLog[] = [];
  private prevTiles: Tile[];
  private pending: [PendingTeamSubmission | null, PendingTeamSubmission | null] = [null, null];
  private lastBeatEvents: string[] = [];
  private eventSeq = 0;
  private callCounts: [number, number] = [0, 0];
  private startedAt = new Date().toISOString();
  private done = false;
  private sideExited: [boolean, boolean] = [false, false];

  constructor(cfg: PvpServerConfig) {
    this.cfg = cfg;
    mkdirSync(cfg.outputDir, { recursive: true });
    writeFileSync(join(cfg.outputDir, 'events.jsonl'), '', 'utf8');
    const halfTicks = Math.floor((cfg.beats * BEAT) / 2);
    this.state = createMatch(cfg.seed, {
      family: cfg.map,
      teamSize: cfg.teamSize,
      pureRules: cfg.pureRules,
      limit: cfg.beats * BEAT,
      halfTicks,
    });
    this.initialTiles = this.state.tiles.map((t) => ({ ...t }));
    this.prevTiles = this.state.tiles.map((t) => ({ ...t }));
    this.captureFrame([], [], []);
  }

  private captureFrame(tileDiffs: TileDiff[], orders: SeatDecision[], beatEvents: MatchEvent[]): void {
    const s = this.state;
    this.frames.push({
      beat: s.turn,
      tick: s.tick,
      period: s.period,
      score: [s.score[0], s.score[1]],
      players: s.players.map((p) => ({ ...p })),
      flags: [
        { ...s.flags[0], home: [s.flags[0].home[0], s.flags[0].home[1]], flight: s.flags[0].flight ? { ...s.flags[0].flight } : null },
        { ...s.flags[1], home: [s.flags[1].home[0], s.flags[1].home[1]], flight: s.flags[1].flight ? { ...s.flags[1].flight } : null },
      ],
      beacons: [],
      smokes: [],
      powerups: [],
      tileDiffs,
      orders,
      radio: [s.inboxes[0].map((m) => ({ ...m })), s.inboxes[1].map((m) => ({ ...m }))],
      events: beatEvents,
      stateHash: stateHash(s),
    });
  }

  getTools(team: TeamId) {
    const myIds = teamSeatIds(team, this.cfg.teamSize).map(String);
    return [
      {
        name: 'ctf_rules',
        description:
          'Read the concise Pure 4v4 CTF rules, map landmarks (3 equal 1-plank bridges), 5 verbs, and simultaneous turn resolution.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        _meta: ANTHROPIC_RESULT_META,
      },
      {
        name: 'ctf_observe',
        description:
          'Observe the current beat: 2D ASCII fog-of-war map, bridge statuses, score, flags, your 4 units, and visible enemies with tagging cues.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        _meta: ANTHROPIC_RESULT_META,
      },
      {
        name: 'ctf_step',
        description: `Submit simultaneous orders for your 4 units (${myIds.join(', ')}) for the current beat. Waits for the opponent to submit the same beat, advances 1 beat simultaneously, and returns beat events + the next beat's 2D ASCII map.`,
        inputSchema: {
          type: 'object',
          required: ['orders'],
          properties: {
            orders: {
              type: 'object',
              description: `Map from your 4 unit IDs (${myIds.map((i) => `"${i}"`).join(', ')}) to a command: {op:"go",x,z} | {op:"place",x,z} | {op:"demo",x,z} | {op:"tag",target} | {op:"pass",target} | {op:"throw",x,z} | {op:"wait"}`,
              additionalProperties: {
                type: 'object',
                properties: {
                  op: { type: 'string', enum: ['go', 'place', 'demo', 'tag', 'pass', 'throw', 'wait'] },
                  x: { type: 'integer' },
                  z: { type: 'integer' },
                  target: { type: 'integer' },
                },
                required: ['op'],
              },
            },
            plan: {
              type: 'string',
              description: 'Optional 1-sentence tactical summary of your plan this beat (max 140 chars, shown in team comms).',
            },
          },
        },
        _meta: ANTHROPIC_RESULT_META,
      },
    ];
  }

  private logEvent(team: TeamId, tool: string, detail: Record<string, unknown>): void {
    this.eventSeq += 1;
    appendJsonl(join(this.cfg.outputDir, 'events.jsonl'), {
      event_id: this.eventSeq,
      ts: new Date().toISOString(),
      team,
      teamName: TEAM_NAMES[team],
      beat: this.state.turn,
      tool,
      ...detail,
    });
  }

  async callTool(team: TeamId, name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    this.callCounts[team] += 1;
    if (name === 'ctf_rules') {
      this.logEvent(team, name, {});
      return { text: buildRulesText(this.cfg, team), isError: false };
    }
    if (name === 'ctf_observe') {
      this.logEvent(team, name, {});
      return {
        text: buildObservationText(this.state, team, this.lastBeatEvents, this.done),
        isError: false,
      };
    }
    if (name === 'ctf_step') {
      if (this.done) {
        this.logEvent(team, name, { alreadyDone: true });
        return {
          text: buildObservationText(this.state, team, this.lastBeatEvents, true),
          isError: false,
        };
      }
      if (this.pending[team] !== null) {
        this.logEvent(team, name, { error: 'duplicate_pending_beat' });
        return {
          text: `You already submitted orders for Beat ${this.state.turn}. Wait for the beat result before submitting again.`,
          isError: true,
        };
      }
      const plan = typeof args.plan === 'string' ? args.plan.trim().slice(0, 140) : '';
      const currentObs = observeTeam(this.state, team);
      assertZeroLeakTeamObservation(this.state, team, currentObs);
      const parsed = parseTeamOrders(args.orders, team, this.cfg.teamSize, plan, currentObs);
      this.logEvent(team, name, {
        orders: parsed.normalizedOrders,
        plan,
        warnings: parsed.warnings,
      });

      const responseText = await new Promise<string>((resolveStep) => {
        const currentBeat = this.state.turn;
        const timer = setTimeout(() => {
          const opp: TeamId = team === 0 ? 1 : 0;
          if (this.pending[team] && !this.pending[opp]) {
            const fallbackWait = parseTeamOrders({}, opp, this.cfg.teamSize, '(barrier timeout -> wait)');
            this.pending[opp] = {
              beat: currentBeat,
              team: opp,
              decisions: fallbackWait.decisions,
              plan: '(timeout -> wait)',
              normalizedOrders: fallbackWait.normalizedOrders,
              warnings: ['Barrier timeout: opponent defaulted to wait.'],
              resolve: () => {},
              timer: setTimeout(() => {}, 0),
            };
            this.resolveSimultaneousBeat();
          }
        }, this.cfg.barrierTimeoutMs);

        this.pending[team] = {
          beat: currentBeat,
          team,
          decisions: parsed.decisions,
          plan,
          normalizedOrders: parsed.normalizedOrders,
          warnings: parsed.warnings,
          resolve: resolveStep,
          timer,
        };

        if (this.pending[0] !== null && this.pending[1] !== null) {
          this.resolveSimultaneousBeat();
        } else {
          const opp: TeamId = team === 0 ? 1 : 0;
          if (this.sideExited[opp]) {
            this.notifySideExited(opp);
          }
        }
      });

      return { text: responseText, isError: false };
    }

    return { text: `Unknown tool: ${name}. Available tools: ctf_rules, ctf_observe, ctf_step`, isError: true };
  }

  private resolveSimultaneousBeat(): void {
    const p0 = this.pending[0];
    const p1 = this.pending[1];
    if (!p0 || !p1) return;
    clearTimeout(p0.timer);
    clearTimeout(p1.timer);
    this.pending = [null, null];

    const beatNum = this.state.turn;
    const prevEventCount = this.state.events.length;
    const totalSeats = this.cfg.teamSize * 2;
    const decisionsArray: SeatDecision[] = [];
    for (let id = 0; id < totalSeats; id++) {
      const dec = p0.decisions.get(id) ?? p1.decisions.get(id) ?? { command: { op: 'wait' } };
      decisionsArray.push(dec);
    }

    if (p0.plan) {
      this.coachEvents.push({ beat: beatNum, tick: this.state.tick, team: 0, summary: p0.plan, kind: 'plan' });
    }
    if (p1.plan) {
      this.coachEvents.push({ beat: beatNum, tick: this.state.tick, team: 1, summary: p1.plan, kind: 'plan' });
    }

    stepBeat(this.state, decisionsArray);
    const inv = checkInvariants(this.state);
    if (!inv.ok) {
      throw new Error(`Invariant violation at beat ${this.state.turn}: ${inv.errors.join('; ')}`);
    }

    const beatEvents = this.state.events.slice(prevEventCount);
    const tileDiffs: TileDiff[] = [];
    for (let i = 0; i < this.state.tiles.length; i++) {
      const cur = this.state.tiles[i];
      const prev = this.prevTiles[i];
      if (cur.kind !== prev.kind || cur.height !== prev.height) {
        tileDiffs.push({ x: cur.x, z: cur.z, kind: cur.kind, height: cur.height });
        this.prevTiles[i] = { ...cur };
      }
    }
    this.captureFrame(tileDiffs, decisionsArray, beatEvents);

    const eventLines = beatEvents
      .map((ev) => formatEventLine(ev, this.cfg.teamSize, this.state.score))
      .filter((s): s is string => s !== null);
    this.lastBeatEvents = eventLines;

    this.recordedBeats.push({
      beat: beatNum,
      tick: this.state.tick,
      emberPlan: p0.plan,
      tidePlan: p1.plan,
      emberOrders: p0.normalizedOrders,
      tideOrders: p1.normalizedOrders,
      events: eventLines,
      score: [this.state.score[0], this.state.score[1]],
      stateHash: stateHash(this.state),
    });

    if (this.state.done || this.state.turn >= this.cfg.beats) {
      this.done = true;
    }

    this.persistArtifacts();

    const highlight = eventLines.length > 0 ? ` | ${eventLines.join(' ; ')}` : '';
    console.log(
      `[Beat ${String(this.state.turn).padStart(2, '0')}/${this.cfg.beats}] Ember ${this.state.score[0]}-${this.state.score[1]} Tide${highlight}`
    );

    p0.resolve(buildObservationText(this.state, 0, eventLines, this.done, p0.warnings));
    p1.resolve(buildObservationText(this.state, 1, eventLines, this.done, p1.warnings));
  }

  notifySideExited(team: TeamId): void {
    this.sideExited[team] = true;
    const opp: TeamId = team === 0 ? 1 : 0;
    if (this.done) return;
    if (this.pending[opp] && !this.pending[team]) {
      const currentBeat = this.state.turn;
      const fallbackWait = parseTeamOrders({}, team, this.cfg.teamSize, '(opponent exited -> wait)');
      this.pending[team] = {
        beat: currentBeat,
        team,
        decisions: fallbackWait.decisions,
        plan: '(opponent exited -> wait)',
        normalizedOrders: fallbackWait.normalizedOrders,
        warnings: [],
        resolve: () => {},
        timer: setTimeout(() => {}, 0),
      };
      this.resolveSimultaneousBeat();
    }
  }

  getSummary() {
    const tb = computeFlagProgressTiebreak(this.state);
    const scoreWinner: TeamId | 'draw' =
      this.state.score[0] > this.state.score[1] ? 0 : this.state.score[1] > this.state.score[0] ? 1 : 'draw';
    return {
      format: 'pure-4v4-mcp-pvp',
      map: this.cfg.map,
      seed: this.cfg.seed,
      beatsConfigured: this.cfg.beats,
      beatsPlayed: this.state.turn,
      teamSize: this.cfg.teamSize,
      pureRules: this.cfg.pureRules,
      teamModels: this.cfg.teamModels,
      score: [this.state.score[0], this.state.score[1]],
      winner: scoreWinner,
      winnerName: scoreWinner === 'draw' ? 'Draw' : TEAM_NAMES[scoreWinner],
      tiebreak: tb,
      finalStateHash: stateHash(this.state),
      telemetry: this.state.telemetry,
      mcpCalls: { ember: this.callCounts[0], tide: this.callCounts[1] },
      done: this.done,
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
    };
  }

  buildReplayRecord(): ReplayRecord & {
    label: string;
    teamModels: [string, string];
    meta: Record<string, unknown>;
    coachEvents: CoachEventLog[];
  } {
    const winner: TeamId | 'draw' =
      this.state.score[0] > this.state.score[1] ? 0 : this.state.score[1] > this.state.score[0] ? 1 : 'draw';
    return {
      version: 'ctf.v2',
      seed: this.cfg.seed,
      family: this.cfg.map,
      config: this.state.config,
      initialTiles: this.initialTiles,
      controllerHashes: [fnv1a64Hex(this.cfg.teamModels[0]), fnv1a64Hex(this.cfg.teamModels[1])],
      finalScore: [this.state.score[0], this.state.score[1]],
      winner,
      finalHash: stateHash(this.state),
      telemetry: this.state.telemetry,
      frames: this.frames,
      label: `MCP PvP 4v4: ${this.cfg.teamModels[0]} vs ${this.cfg.teamModels[1]}`,
      teamModels: this.cfg.teamModels,
      meta: {
        teamModels: this.cfg.teamModels,
        format: 'pure-4v4-mcp-pvp',
        pureRules: this.cfg.pureRules,
      },
      coachEvents: this.coachEvents,
    };
  }

  persistArtifacts(): void {
    atomicWriteJson(join(this.cfg.outputDir, 'pvp-replay.json'), this.buildReplayRecord());
    atomicWriteJson(join(this.cfg.outputDir, 'pvp-summary.json'), {
      ...this.getSummary(),
      beats: this.recordedBeats,
    });
  }
}

// ============================================================================
// Streamable HTTP JSON-RPC 2.0 Server
// ============================================================================

async function handleJsonRpcMessage(
  coord: PvpMatchCoordinator,
  team: TeamId,
  msg: Record<string, unknown>
): Promise<Record<string, unknown> | null> {
  const id = msg.id;
  const method = String(msg.method ?? '');
  const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;

  if (id === undefined || id === null) return null;

  if (method === 'initialize') {
    const protocolVersion = typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: `banner-run-ctf-${TEAM_NAMES[team].toLowerCase()}`,
          version: '1.0.0',
        },
      },
    };
  }

  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: coord.getTools(team) } };
  }

  if (method === 'tools/call') {
    const toolName = String(params.name ?? '');
    const toolArgs = (params.arguments && typeof params.arguments === 'object'
      ? params.arguments
      : {}) as Record<string, unknown>;
    try {
      const out = await coord.callTool(team, toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: out.text }], isError: out.isError },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: `Tool error: ${(err as Error).message}` }], isError: true },
      };
    }
  }

  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

export function startPvpMcpServer(
  cfg: PvpServerConfig
): Promise<{ server: Server; coordinator: PvpMatchCoordinator; port: number }> {
  const coordinator = new PvpMatchCoordinator(cfg);

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const urlPath = (req.url ?? '/').split('?')[0];

    if (urlPath === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ...coordinator.getSummary() }));
      return;
    }

    if (urlPath === '/side-exit' && req.method === 'POST') {
      const body = await readRequestBody(req);
      try {
        const parsed = JSON.parse(body || '{}') as { team?: number };
        if (parsed.team === 0 || parsed.team === 1) coordinator.notifySideExited(parsed.team);
      } catch {}
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    let team: TeamId | null = null;
    if (urlPath === '/mcp/ember' || urlPath === '/mcp/0') team = 0;
    else if (urlPath === '/mcp/tide' || urlPath === '/mcp/1') team = 1;

    if (team === null) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Use /mcp/ember or /mcp/tide' }));
      return;
    }

    if (req.method === 'GET') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Stateless Streamable HTTP: use POST' }));
      return;
    }

    if (req.method === 'DELETE') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return;
    }

    try {
      const raw = await readRequestBody(req);
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const results = (await Promise.all(parsed.map((m) => handleJsonRpcMessage(coordinator, team!, m)))).filter(
          (r): r is Record<string, unknown> => r !== null
        );
        if (results.length === 0) {
          res.writeHead(202);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(results));
        return;
      }
      const reply = await handleJsonRpcMessage(coordinator, team, parsed as Record<string, unknown>);
      if (reply === null) {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `Parse error: ${(err as Error).message}` },
        })
      );
    }
  });

  server.requestTimeout = 0;
  server.headersTimeout = 0;

  return new Promise((resolveStart, rejectStart) => {
    server.on('error', rejectStart);
    server.listen(cfg.port, cfg.host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : cfg.port;
      resolveStart({ server, coordinator, port: boundPort });
    });
  });
}

// ============================================================================
// CLI Entrypoint
// ============================================================================

function parseCliArgs(argv: string[]): PvpServerConfig {
  const get = (flag: string, fallback: string): string => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : fallback;
  };
  return {
    host: get('--host', '127.0.0.1'),
    port: parseInt(get('--port', '18770'), 10),
    outputDir: resolve(get('--output', './pvp-output')),
    map: get('--map', 'broken_river') as MapFamily,
    seed: parseInt(get('--seed', '404'), 10),
    beats: parseInt(get('--beats', '40'), 10),
    teamSize: parseInt(get('--team-size', '4'), 10) as TeamSize,
    pureRules: true,
    teamModels: [get('--team0-label', 'codex:gpt-6-luna'), get('--team1-label', 'claude-code:claude-haiku-4-5')],
    barrierTimeoutMs: parseInt(get('--barrier-timeout-ms', '180000'), 10),
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const cfg = parseCliArgs(process.argv.slice(2));
  startPvpMcpServer(cfg).then(({ port }) => {
    console.log(`PvP MCP Server listening on http://${cfg.host}:${port} (/mcp/ember & /mcp/tide)`);
  });
}
