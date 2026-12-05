#!/usr/bin/env node
/**
 * Banner Run CTF — True 8-Agent Decentralized Autonomous MCP Server
 *
 * Every single player on the field is its own independent autonomous agent:
 *   - Ember (Team 0): POST /mcp/seat/0 (E0), /mcp/seat/1 (E1), /mcp/seat/2 (E2), /mcp/seat/3 (E3)
 *   - Tide  (Team 1): POST /mcp/seat/4 (T4), /mcp/seat/5 (T5), /mcp/seat/6 (T6), /mcp/seat/7 (T7)
 *
 * Strict decentralization & zero-leak enforcement:
 *   - Each agent sees ONLY its OWN 10-tile personal vision (`observeSeat` + `assertZeroLeakObservation`).
 *   - Each agent controls ONLY its OWN single unit (`ctf_step({ op, x, z, target, radio })`).
 *   - Coordination between teammates happens EXCLUSIVELY through team radio (`radio` -> next beat `inbox`).
 *   - All 8 agents synchronize at a simultaneous beat barrier before `stepBeat` advances the world.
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
  assertZeroLeakObservation,
  checkInvariants,
  computeFlagProgressTiebreak,
  createMatch,
  fnv1a64Hex,
  isOnOwnHalf,
  manhattan,
  observeSeat,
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
  type SeatObservation,
  type TeamId,
  type TeamSize,
  type Tile,
  type TileDiff,
  type TileKind,
} from '../../ctf-engine/src/index.ts';

const ANTHROPIC_RESULT_META = { 'anthropic/maxResultSizeChars': 500_000 };
const MAX_BODY_BYTES = 1_048_576;

export interface SeatPvpConfig {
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

interface PendingSeatSubmission {
  beat: number;
  seatId: number;
  decision: SeatDecision;
  rawInput: Record<string, unknown>;
  warnings: string[];
  resolve: (payload: string) => void;
  timer: NodeJS.Timeout;
}

interface RecordedSeatBeat {
  beat: number;
  tick: number;
  orders: Record<string, SeatCommand>;
  radios: Record<string, string>;
  events: string[];
  score: [number, number];
  stateHash: string;
}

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

function seatTeam(seatId: number, teamSize: TeamSize): TeamId {
  return seatId < teamSize ? 0 : 1;
}

function seatLabel(seatId: number, teamSize: TeamSize): string {
  return seatId < teamSize ? `E${seatId}` : `T${seatId}`;
}

function teammateIds(seatId: number, teamSize: TeamSize): number[] {
  const start = seatId < teamSize ? 0 : teamSize;
  return Array.from({ length: teamSize }, (_, i) => start + i).filter((id) => id !== seatId);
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
// Per-Seat Rules & 2D ASCII Fog-of-War Observation
// ============================================================================

function buildSeatRulesText(cfg: SeatPvpConfig, seatId: number): string {
  const team = seatTeam(seatId, cfg.teamSize);
  const myName = TEAM_NAMES[team];
  const oppName = TEAM_NAMES[team === 0 ? 1 : 0];
  const myTag = seatLabel(seatId, cfg.teamSize);
  const allies = teammateIds(seatId, cfg.teamSize).map((id) => `${seatLabel(id, cfg.teamSize)}(${id})`).join(', ');
  const halfBeats = Math.floor(cfg.beats / 2);

  return [
    `# Banner Run — Pure ${cfg.teamSize}v${cfg.teamSize} Decentralized CTF (${cfg.map})`,
    '',
    `You are **${myTag} (Unit ${seatId})** playing autonomously on team **${myName}** vs **${oppName}**.`,
    `Your 3 independent teammates are: ${allies}. Each player is a separate AI agent with its own local 10-tile vision!`,
    'You ONLY see what is within 10 tiles of YOU. Coordinate lanes, bridges, flag steals, passes, and defense via `radio`!',
    '',
    `## Match Format (${cfg.beats} beats, Halftime side-swap at Beat ${halfBeats})`,
    '- **Win:** Score more flag captures than the opponent (walk onto enemy flag `E` to grab it, bring it onto your own home pedestal `H` while your flag is home). Tiebreak: closest flag progress.',
    '- **Map (48x24, x=0..47, z=0..23):** Vertical river (`~`) at `x=23, 24` starts with **ZERO complete bridges!**',
    '  - 3 equal 1-plank crossings: **North (`z=4`)**, **Center (`z=11` & `z=12`)**, **South (`z=19`)**.',
    '  - Pedestals: West `(10,11)` and East `(37,12)`.',
    `- Half 1 (Beats 0..${halfBeats - 1}): Ember owns West (x <= 23), Tide owns East (x >= 24).`,
    `- Half 2 (Beats ${halfBeats}..${cfg.beats - 1}): **Sides swap!** Existing planks stay on the river!`,
    '',
    '## Your Uniform Pure Stats',
    `- Move speed: **${PURE_KIT_SPEC.speed} tiles/beat** (${PURE_KIT_SPEC.carrySpeed} while carrying flag). Vision: **${PURE_KIT_SPEC.vision} tiles**.`,
    `- Planks: start **${PURE_KIT_SPEC.planks}** (+1 every ${PURE_PLANK_REGEN_BEATS}b, cap ${PURE_PLANK_CAP}). Demos: start **${PURE_KIT_SPEC.demos}** (+1 every ${PURE_DEMO_REGEN_BEATS}b, cap ${PURE_DEMO_CAP}).`,
    '- **1 HP:** 1 tag = instant KO (drops flag, respawns at home in 2 beats).',
    '',
    '## Your 5 Pure Verbs (`ctf_step`)',
    '- `op: "go", x, z` — Move up to 4 tiles/beat (3 carrying) along shortest walkable path toward `(x, z)` anywhere on the map.',
    '- `op: "place", x, z` — Place a bridge plank (`=`) on an **adjacent** (Manhattan dist <= 1) `~` water tile (`adjWaterGap` is shown when adjacent!).',
    '- `op: "demo", x, z` — Destroy an **adjacent** (dist <= 1) `=` plank (`adjPlank` is shown when adjacent!).',
    '- `op: "tag", target` — Tag enemy unit ID `target` when they are on **YOUR half** AND within Manhattan dist <= 1 (1-beat cooldown). Cannot tag enemies on their half!',
    '- `op: "pass", target` (adjacent ally dist <= 1) or `op: "throw", x, z` (range <= 6) — Pass or throw your carried flag!',
    '- `op: "wait"` — Hold current tile.',
    '- `radio` — Short message (<= 140 chars) sent ONLY to your 3 teammates for next beat!',
  ].join('\n');
}

function buildSeatTileMap(obs: SeatObservation): Map<number, Tile> {
  const m = new Map<number, Tile>();
  for (const t of obs.tiles) m.set(tileIndex(t.x, t.z), t);
  return m;
}

function renderSeatAsciiMap(obs: SeatObservation, tileMap: Map<number, Tile>): string {
  const grid: string[][] = [];
  for (let z = 0; z < DEPTH; z++) {
    const row: string[] = [];
    for (let x = 0; x < WIDTH; x++) {
      const t = tileMap.get(tileIndex(x, z));
      row.push(tileKindChar(t ? t.kind : null));
    }
    grid.push(row);
  }

  // Pedestals if visible
  const [hx, hz] = obs.home;
  if (tileMap.has(tileIndex(hx, hz))) grid[hz][hx] = 'H';
  const [ex, ez] = obs.enemyHome;
  if (tileMap.has(tileIndex(ex, ez))) grid[ez][ex] = 'X';

  // Visible flags on ground/pedestal
  for (const f of obs.flags) {
    if (f.carrier === null && f.x >= 0 && f.x < WIDTH && f.z >= 0 && f.z < DEPTH) {
      grid[f.z][f.x] = f.team === obs.team ? 'F' : 'E';
    }
  }

  // Visible players (enemies & visible allies)
  for (const p of obs.players) {
    if (p.id === obs.id) continue;
    if (p.team !== obs.team) {
      grid[p.z][p.x] = p.carrying !== null ? '!' : String(p.id);
    } else {
      grid[p.z][p.x] = p.carrying !== null ? '+' : String(p.id);
    }
  }

  // Self on top (`@` empty, `*` carrying flag!)
  if (obs.self.wait === 0) {
    grid[obs.self.z][obs.self.x] = obs.self.carrying !== null ? '*' : '@';
  }

  // Crop cleanly around self (x: full 48 wide? Actually 48x24 is super clean & unambiguous!)
  const tens = '    ' + Array.from({ length: WIDTH }, (_, x) => (x % 10 === 0 ? String(Math.floor(x / 10)) : ' ')).join('');
  const ones = '    ' + Array.from({ length: WIDTH }, (_, x) => String(x % 10)).join('');
  const lines = [tens, ones];
  for (let z = 0; z < DEPTH; z++) {
    lines.push(`${String(z).padStart(2, ' ')} |${grid[z].join('')}| ${String(z).padStart(2, ' ')}`);
  }
  lines.push(
    `Legend: @ YOU (* if carrying) | digits=visible units (+ ally carrying, ! enemy carrying) | . floor | ~ water | = plank | # wall | ? fog | H home | X enemy home | F your flag | E enemy flag`
  );
  return lines.join('\n');
}

function buildSeatObservationText(
  state: MatchState,
  seatId: number,
  lastEvents: string[],
  done: boolean,
  warnings: string[] = []
): string {
  const obs = observeSeat(state, seatId);
  assertZeroLeakObservation(state, seatId, obs);
  const tileMap = buildSeatTileMap(obs);

  const teamSize = state.config.teamSize;
  const team = obs.team;
  const oppTeam: TeamId = team === 0 ? 1 : 0;
  const myTag = seatLabel(seatId, teamSize);
  const myName = TEAM_NAMES[team];
  const oppName = TEAM_NAMES[oppTeam];
  const maxBeats = Math.round(state.config.limit / BEAT);
  const halfBeats = Math.round(state.config.halfTicks / BEAT);
  const myHalfDesc =
    obs.side === 0
      ? 'WEST (x <= 23) — you can TAG enemies with x <= 23'
      : 'EAST (x >= 24) — you can TAG enemies with x >= 24';

  const u = obs.self;
  const alive = u.wait === 0;
  const lines: string[] = [];

  if (done) {
    const tb = computeFlagProgressTiebreak(state);
    const winnerText =
      tb.winner === 'draw'
        ? `DRAW (best flag dist: Ember ${tb.emberBestDist} vs Tide ${tb.tideBestDist})`
        : `${TEAM_NAMES[tb.winner]} WINS! (${state.score[0]}-${state.score[1]})`;
    lines.push(`=== MATCH OVER (Beat ${obs.beat}/${maxBeats}) — ${winnerText} ===`);
    lines.push('done: true — Match complete! You may stop now.');
  } else {
    lines.push(
      `=== BEAT ${obs.beat}/${maxBeats} (${obs.period === 1 ? 'HALF 1' : 'HALF 2 — SIDES SWAPPED!'}) | YOU ARE ${myTag} (Unit ${seatId}, ${myName}) ===`
    );
  }

  lines.push(
    `Score: Ember ${obs.score[0]} - ${obs.score[1]} Tide | Your Half: ${myHalfDesc}`,
    `Your Pedestal (H): (${obs.home[0]},${obs.home[1]}) | Enemy Pedestal (X): (${obs.enemyHome[0]},${obs.enemyHome[1]})`
  );

  // Self status + adjacent bridge cues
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
  const carryStr = u.carrying !== null ? `CARRYING ${TEAM_NAMES[u.carrying]} FLAG!` : 'empty-handed';
  const statusStr = alive ? `ALIVE at (${u.x},${u.z})` : `KO (respawns in ${Math.ceil(u.wait / BEAT)}b)`;
  lines.push(
    `You (${myTag}): ${statusStr} | ${carryStr} | speed=${obs.self.effectiveSpeed} | planks=${u.planks} demos=${u.demos} tagCD=${u.tagCooldown}` +
      (adjGaps.length > 0 ? ` | adjWaterGap=${adjGaps.join(',')}` : '') +
      (adjPlanks.length > 0 ? ` | adjPlank=${adjPlanks.join(',')}` : '')
  );

  // Visible flags
  const myFlag = obs.flags.find((f) => f.team === team);
  const oppFlag = obs.flags.find((f) => f.team === oppTeam);
  lines.push(
    `Flags in YOUR vision: Your Flag=${myFlag ? `(${myFlag.x},${myFlag.z})${myFlag.carrier !== null ? ` carried by ${seatLabel(myFlag.carrier, teamSize)}` : ''}` : 'out of your vision'} | Enemy Flag=${oppFlag ? `(${oppFlag.x},${oppFlag.z})${oppFlag.carrier !== null ? ` carried by ${seatLabel(oppFlag.carrier, teamSize)}` : ''}` : `out of vision (pedestal ${obs.enemyHome[0]},${obs.enemyHome[1]})`}`
  );

  // Incoming Team Radio Inbox!
  lines.push('', '## Team Radio Inbox (from teammates last beat)');
  if (obs.inbox.length === 0) {
    lines.push('- (no radio messages yet)');
  } else {
    for (const msg of obs.inbox) {
      lines.push(`- [${seatLabel(msg.from, teamSize)}]: "${msg.text}"`);
    }
  }

  if (lastEvents.length > 0) {
    lines.push('', '## Match Events Last Beat');
    for (const ev of lastEvents) lines.push(`- ${ev}`);
  }
  if (warnings.length > 0) {
    lines.push('', '## Warning on Your Last Order');
    for (const w of warnings) lines.push(`- ${w}`);
  }

  // Visible players
  const alliesVis = obs.players.filter((p) => p.team === team && p.id !== seatId);
  const enemiesVis = obs.players.filter((p) => p.team !== team);
  lines.push('', `## Visible Teammates (${alliesVis.length})`);
  if (alliesVis.length === 0) {
    lines.push('- None within your 10-tile vision (coordinate via radio!).');
  } else {
    for (const a of alliesVis) {
      const d = manhattan(u.x, u.z, a.x, a.z);
      lines.push(
        `- ${seatLabel(a.id, teamSize)} (id=${a.id}): (${a.x},${a.z}) dist=${d}${a.carrying !== null ? ` CARRYING ${TEAM_NAMES[a.carrying]} FLAG` : ''}`
      );
    }
  }

  lines.push('', `## Visible Enemies (${enemiesVis.length})`);
  if (enemiesVis.length === 0) {
    lines.push('- None within your 10-tile vision.');
  } else {
    for (const e of enemiesVis) {
      const d = manhattan(u.x, u.z, e.x, e.z);
      const onMyHalf = isOnOwnHalf(obs.side, e.x);
      const cue =
        alive && onMyHalf && d <= 1 && u.tagCooldown === 0
          ? ` **TAGGABLE NOW! call op:"tag", target:${e.id}**`
          : onMyHalf
            ? ` (ON YOUR HALF, dist=${d})`
            : ` (on enemy half, cannot tag yet, dist=${d})`;
      lines.push(
        `- ${seatLabel(e.id, teamSize)} (id=${e.id}): (${e.x},${e.z})${e.carrying !== null ? ` CARRYING ${TEAM_NAMES[e.carrying]} FLAG!` : ''}${cue}`
      );
    }
  }

  lines.push('', '## Your Personal 2D Fog-of-War Map (48x24, 10-tile vision)');
  lines.push('```');
  lines.push(renderSeatAsciiMap(obs, tileMap));
  lines.push('```');

  if (!done) {
    lines.push(
      '',
      `Beat ${obs.beat}/${maxBeats} (halftime @ Beat ${halfBeats}). Call \`ctf_step\` NOW with your single-unit order + short \`radio\` update for your teammates!`
    );
  }
  return lines.join('\n');
}

// ============================================================================
// Zero-Leak BFS Waypoint Stepper (strictly bounded to `obs.options`)
// ============================================================================

function resolveSeatGoalGo(goalX: number, goalZ: number, obs: SeatObservation, tileMap: Map<number, Tile>): SeatCommand {
  const goOptions = obs.options.filter((o): o is { op: 'go'; x: number; z: number } => o.op === 'go');
  if (goOptions.length === 0) return { op: 'wait' };

  const direct = goOptions.find((o) => o.x === goalX && o.z === goalZ);
  if (direct) return direct;

  // Zero-leak BFS backwards from (goalX, goalZ) over THIS seat's known walkable tiles
  const dist = new Int16Array(WIDTH * DEPTH).fill(-1);
  const goalIdx = tileIndex(goalX, goalZ);
  dist[goalIdx] = 0;
  const queue: number[] = [goalIdx];
  const isPassable = (x: number, z: number): boolean => {
    const t = tileMap.get(tileIndex(x, z));
    if (t) return t.kind !== 'void' && t.kind !== 'stone';
    // Unseen fog: river columns x=23,24 assumed water until this seat sees a bridge!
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

  let best = goOptions[0]!;
  let bestBfs = dist[tileIndex(best.x, best.z)]!;
  let bestMan = manhattan(best.x, best.z, goalX, goalZ);
  let bestStep = manhattan(obs.self.x, obs.self.z, best.x, best.z);

  for (const opt of goOptions) {
    const b = dist[tileIndex(opt.x, opt.z)]!;
    const m = manhattan(opt.x, opt.z, goalX, goalZ);
    const s = manhattan(obs.self.x, obs.self.z, opt.x, opt.z);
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

function parseSeatStepArgs(
  args: Record<string, unknown>,
  obs: SeatObservation
): { decision: SeatDecision; warnings: string[] } {
  const warnings: string[] = [];
  // Support both flat { op, x, z, target, radio } and nested { order: { op, ... }, radio }
  const src = (args.order && typeof args.order === 'object' ? args.order : args) as Record<string, unknown>;
  const rawRadio = typeof args.radio === 'string'
    ? args.radio
    : typeof args.message === 'string'
      ? args.message
      : '';
  const radio = rawRadio.split(/["']?\s*antml:/i)[0]!.trim().slice(0, 140);

  const rawOp = String(src.op ?? src.type ?? src.action ?? 'wait').toLowerCase().trim();
  const x = typeof src.x === 'number' ? Math.round(src.x) : Number.isFinite(Number(src.x)) ? Math.round(Number(src.x)) : NaN;
  const z = typeof src.z === 'number' ? Math.round(src.z) : Number.isFinite(Number(src.z)) ? Math.round(Number(src.z)) : NaN;
  const rawTarget = src.target ?? src.targetId ?? src.unit ?? src.enemy ?? src.ally;
  const target =
    typeof rawTarget === 'number'
      ? Math.round(rawTarget)
      : typeof rawTarget === 'string' && /^[ETet]?\d+$/.test(rawTarget.trim())
        ? parseInt(rawTarget.replace(/^[ETet]/, ''), 10)
        : NaN;

  let cmd: SeatCommand = { op: 'wait' };
  switch (rawOp) {
    case 'go':
    case 'move':
      if (Number.isFinite(x) && Number.isFinite(z)) {
        const cx = Math.max(0, Math.min(WIDTH - 1, x));
        const cz = Math.max(0, Math.min(DEPTH - 1, z));
        cmd = obs.self.wait > 0 ? { op: 'wait' } : resolveSeatGoalGo(cx, cz, obs, buildSeatTileMap(obs));
      } else {
        warnings.push('Invalid go coordinates -> wait');
      }
      break;
    case 'place':
    case 'bridge':
      if (Number.isFinite(x) && Number.isFinite(z)) {
        cmd = { op: 'place', x: Math.max(0, Math.min(WIDTH - 1, x)), z: Math.max(0, Math.min(DEPTH - 1, z)) };
      } else {
        warnings.push('Invalid place coordinates -> wait');
      }
      break;
    case 'demo':
    case 'demolish':
      if (Number.isFinite(x) && Number.isFinite(z)) {
        cmd = { op: 'demo', x: Math.max(0, Math.min(WIDTH - 1, x)), z: Math.max(0, Math.min(DEPTH - 1, z)) };
      } else {
        warnings.push('Invalid demo coordinates -> wait');
      }
      break;
    case 'tag':
      if (Number.isFinite(target)) cmd = { op: 'tag', target };
      else warnings.push('Invalid tag target -> wait');
      break;
    case 'pass':
    case 'handoff':
      if (Number.isFinite(target)) cmd = { op: 'pass', target };
      else warnings.push('Invalid pass target -> wait');
      break;
    case 'throw':
      if (Number.isFinite(x) && Number.isFinite(z)) {
        cmd = { op: 'throw', x: Math.max(0, Math.min(WIDTH - 1, x)), z: Math.max(0, Math.min(DEPTH - 1, z)) };
      } else {
        warnings.push('Invalid throw coordinates -> wait');
      }
      break;
    case 'wait':
    case 'hold':
      cmd = { op: 'wait' };
      break;
    default:
      warnings.push(`Unknown op "${rawOp}" -> wait`);
      break;
  }

  if (cmd.op !== 'wait' && cmd.op !== 'go') {
    const legal = obs.options.some((o) => JSON.stringify(o) === JSON.stringify(cmd));
    if (!legal) {
      if (obs.self.wait > 0) {
        cmd = { op: 'wait' };
      } else {
        warnings.push(`Order ${JSON.stringify(cmd)} not legal right now (must be adjacent / in range / on own half) -> wait`);
        cmd = { op: 'wait' };
      }
    }
  }

  return {
    decision: { command: cmd, ...(radio ? { message: radio } : {}) },
    warnings,
  };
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
// 8-Seat Barrier-Synchronized Match Coordinator
// ============================================================================

export class SeatPvpCoordinator {
  readonly cfg: SeatPvpConfig;
  readonly totalSeats: number;
  readonly state: MatchState;
  readonly initialTiles: Tile[];
  readonly frames: ReplayFrame[] = [];
  readonly recordedBeats: RecordedSeatBeat[] = [];
  private prevTiles: Tile[];
  private pending: Array<PendingSeatSubmission | null>;
  private seatExited: boolean[];
  private lastBeatEvents: string[] = [];
  private eventSeq = 0;
  private callCounts: number[];
  private startedAt = new Date().toISOString();
  private done = false;

  constructor(cfg: SeatPvpConfig) {
    this.cfg = cfg;
    this.totalSeats = cfg.teamSize * 2;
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
    this.pending = Array(this.totalSeats).fill(null);
    this.seatExited = Array(this.totalSeats).fill(false);
    this.callCounts = Array(this.totalSeats).fill(0);
    this.captureFrame([], [], []);
    this.persistArtifacts();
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

  getTools(seatId: number) {
    const tag = seatLabel(seatId, this.cfg.teamSize);
    return [
      {
        name: 'ctf_rules',
        description: `Read the concise Pure 4v4 decentralized CTF rules for ${tag} (your 5 verbs, 3 river crossings, personal 10-tile vision, and team radio).`,
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        _meta: ANTHROPIC_RESULT_META,
      },
      {
        name: 'ctf_observe',
        description: `Observe the current beat from ${tag}'s personal 10-tile vision: 2D ASCII fog-of-war map, your position/planks/demos, visible players, and incoming team radio inbox.`,
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        _meta: ANTHROPIC_RESULT_META,
      },
      {
        name: 'ctf_step',
        description: `Submit YOUR single-unit action for ${tag} + optional team radio message for the current beat. Waits for all 8 autonomous players to submit, advances 1 beat simultaneously, and returns beat events + your next personal observation & team radio inbox.`,
        inputSchema: {
          type: 'object',
          required: ['op'],
          properties: {
            op: {
              type: 'string',
              enum: ['go', 'place', 'demo', 'tag', 'pass', 'throw', 'wait'],
              description: 'Your action this beat.',
            },
            x: { type: 'integer', description: 'Target x (0..47) for go, place, demo, or throw.' },
            z: { type: 'integer', description: 'Target z (0..23) for go, place, demo, or throw.' },
            target: { type: 'integer', description: 'Target unit ID for tag (enemy) or pass (adjacent ally).' },
            radio: {
              type: 'string',
              description: 'Short message (<= 140 chars) sent ONLY to your 3 teammates for the next beat.',
            },
          },
        },
        _meta: ANTHROPIC_RESULT_META,
      },
    ];
  }

  private logEvent(seatId: number, tool: string, detail: Record<string, unknown>): void {
    this.eventSeq += 1;
    const team = seatTeam(seatId, this.cfg.teamSize);
    appendJsonl(join(this.cfg.outputDir, 'events.jsonl'), {
      event_id: this.eventSeq,
      ts: new Date().toISOString(),
      seatId,
      callsign: seatLabel(seatId, this.cfg.teamSize),
      team,
      teamName: TEAM_NAMES[team],
      beat: this.state.turn,
      tool,
      ...detail,
    });
  }

  private checkBarrierReady(): void {
    if (this.done) return;
    // Fill any already-exited seats with wait if at least one active seat is waiting
    const anyPending = this.pending.some((p) => p !== null);
    if (!anyPending) return;
    for (let id = 0; id < this.totalSeats; id++) {
      if (this.pending[id] === null && this.seatExited[id]) {
        this.pending[id] = {
          beat: this.state.turn,
          seatId: id,
          decision: { command: { op: 'wait' } },
          rawInput: { exited: true },
          warnings: [],
          resolve: () => {},
          timer: setTimeout(() => {}, 0),
        };
      }
    }
    if (this.pending.every((p) => p !== null)) {
      this.resolveSimultaneousBeat();
    }
  }

  async callTool(seatId: number, name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    this.callCounts[seatId] += 1;
    if (name === 'ctf_rules') {
      this.logEvent(seatId, name, {});
      return { text: buildSeatRulesText(this.cfg, seatId), isError: false };
    }
    if (name === 'ctf_observe') {
      this.logEvent(seatId, name, {});
      return { text: buildSeatObservationText(this.state, seatId, this.lastBeatEvents, this.done), isError: false };
    }
    if (name === 'ctf_step') {
      if (this.done) {
        this.logEvent(seatId, name, { alreadyDone: true });
        return { text: buildSeatObservationText(this.state, seatId, this.lastBeatEvents, true), isError: false };
      }
      if (this.pending[seatId] !== null) {
        this.logEvent(seatId, name, { error: 'duplicate_pending_beat' });
        return { text: `You already submitted Beat ${this.state.turn}. Wait for the response.`, isError: true };
      }
      const obs = observeSeat(this.state, seatId);
      assertZeroLeakObservation(this.state, seatId, obs);
      const { decision, warnings } = parseSeatStepArgs(args, obs);
      this.logEvent(seatId, name, {
        command: decision.command,
        radio: decision.message ?? '',
        warnings,
      });

      const responseText = await new Promise<string>((resolveStep) => {
        const currentBeat = this.state.turn;
        const timer = setTimeout(() => {
          if (this.done || this.state.turn !== currentBeat) return;
          for (let id = 0; id < this.totalSeats; id++) {
            if (this.pending[id] === null) {
              this.pending[id] = {
                beat: currentBeat,
                seatId: id,
                decision: { command: { op: 'wait' } },
                rawInput: { timeout: true },
                warnings: ['Barrier timeout -> wait'],
                resolve: () => {},
                timer: setTimeout(() => {}, 0),
              };
            }
          }
          this.resolveSimultaneousBeat();
        }, this.cfg.barrierTimeoutMs);

        this.pending[seatId] = {
          beat: currentBeat,
          seatId,
          decision,
          rawInput: args,
          warnings,
          resolve: resolveStep,
          timer,
        };

        this.checkBarrierReady();
      });

      return { text: responseText, isError: false };
    }

    return { text: `Unknown tool: ${name}. Available tools: ctf_rules, ctf_observe, ctf_step`, isError: true };
  }

  private resolveSimultaneousBeat(): void {
    const subs = this.pending.slice();
    if (subs.some((s) => s === null)) return;
    const ready = subs as PendingSeatSubmission[];
    for (const s of ready) clearTimeout(s.timer);
    this.pending = Array(this.totalSeats).fill(null);

    const beatNum = this.state.turn;
    const prevEventCount = this.state.events.length;
    const decisionsArray: SeatDecision[] = ready.map((s) => s.decision);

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

    const ordersRec: Record<string, SeatCommand> = {};
    const radiosRec: Record<string, string> = {};
    for (const s of ready) {
      const lbl = seatLabel(s.seatId, this.cfg.teamSize);
      ordersRec[lbl] = s.decision.command;
      if (s.decision.message) radiosRec[lbl] = s.decision.message;
    }

    this.recordedBeats.push({
      beat: beatNum,
      tick: this.state.tick,
      orders: ordersRec,
      radios: radiosRec,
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

    for (const s of ready) {
      s.resolve(buildSeatObservationText(this.state, s.seatId, eventLines, this.done, s.warnings));
    }
  }

  notifySeatExited(seatId: number): void {
    this.seatExited[seatId] = true;
    this.checkBarrierReady();
  }

  getSummary() {
    const tb = computeFlagProgressTiebreak(this.state);
    const winner: TeamId | 'draw' =
      this.state.score[0] > this.state.score[1] ? 0 : this.state.score[1] > this.state.score[0] ? 1 : 'draw';
    return {
      format: 'pure-4v4-8agent-autonomous-mcp',
      map: this.cfg.map,
      seed: this.cfg.seed,
      beatsConfigured: this.cfg.beats,
      beatsPlayed: this.state.turn,
      teamSize: this.cfg.teamSize,
      pureRules: this.cfg.pureRules,
      teamModels: this.cfg.teamModels,
      score: [this.state.score[0], this.state.score[1]],
      winner,
      winnerName: winner === 'draw' ? 'Draw' : TEAM_NAMES[winner],
      tiebreak: tb,
      finalStateHash: stateHash(this.state),
      telemetry: this.state.telemetry,
      mcpCallsBySeat: Object.fromEntries(
        this.callCounts.map((c, id) => [seatLabel(id, this.cfg.teamSize), c])
      ),
      done: this.done,
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
    };
  }

  buildReplayRecord(): ReplayRecord & {
    label: string;
    teamModels: [string, string];
    meta: Record<string, unknown>;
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
      label: `8-Agent Autonomous MCP: 4× ${this.cfg.teamModels[0]} vs 4× ${this.cfg.teamModels[1]}`,
      teamModels: this.cfg.teamModels,
      meta: {
        teamModels: this.cfg.teamModels,
        format: 'pure-4v4-8agent-autonomous-mcp',
        pureRules: this.cfg.pureRules,
      },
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
// Streamable HTTP Server (/mcp/seat/0 .. /mcp/seat/7)
// ============================================================================

async function handleJsonRpc(
  coord: SeatPvpCoordinator,
  seatId: number,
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
        serverInfo: { name: `banner-run-ctf-seat-${seatId}`, version: '1.0.0' },
      },
    };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: coord.getTools(seatId) } };
  if (method === 'tools/call') {
    const toolName = String(params.name ?? '');
    const toolArgs = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
    try {
      const out = await coord.callTool(seatId, toolName, toolArgs);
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

export function startSeatPvpServer(
  cfg: SeatPvpConfig
): Promise<{ server: Server; coordinator: SeatPvpCoordinator; port: number }> {
  const coordinator = new SeatPvpCoordinator(cfg);

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const urlPath = (req.url ?? '/').split('?')[0];

    if (urlPath === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ...coordinator.getSummary() }));
      return;
    }

    const match = /^\/mcp\/seat\/(\d+)$/.exec(urlPath);
    const seatId = match ? parseInt(match[1]!, 10) : -1;
    if (seatId < 0 || seatId >= coordinator.totalSeats) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Use /mcp/seat/0 .. /mcp/seat/${coordinator.totalSeats - 1}` }));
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
        const results = (await Promise.all(parsed.map((m) => handleJsonRpc(coordinator, seatId, m)))).filter(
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
      const reply = await handleJsonRpc(coordinator, seatId, parsed as Record<string, unknown>);
      if (reply === null) {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: (err as Error).message } }));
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

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  startSeatPvpServer({
    host: '127.0.0.1',
    port: 18771,
    outputDir: resolve('./pvp-8agent-out'),
    map: 'broken_river',
    seed: 404,
    beats: 40,
    teamSize: 4,
    pureRules: true,
    teamModels: ['4× codex:gpt-6-luna', '4× claude-code:claude-haiku-4-5'],
    barrierTimeoutMs: 180_000,
  }).then(({ port }) => {
    console.log(`8-Seat Autonomous PvP MCP Server listening on http://127.0.0.1:${port}/mcp/seat/0..7`);
  });
}
