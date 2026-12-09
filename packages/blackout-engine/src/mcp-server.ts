#!/usr/bin/env node
/**
 * BLACKOUT (blackout.v1) — Zero-Dependency Node 22 Streamable HTTP MCP Server.
 *
 * Supports two modes:
 *   1. Multi-Seat Autonomous Mode (4 seats):
 *        POST /mcp?seat=<SEAT_ID>&token=<TOKEN>
 *        GET  /health
 *        POST /finalize (Bearer token)
 *   2. Harbor 1.4 Single-Seat Episode Mode (`serve` / `finalize` CLI):
 *        POST /mcp (controls 1 seat; other 3 seats run deterministic scripted baselines)
 *        GET  /health
 *        POST /finalize (Bearer token -> writes workspace/submission.json,
 *                        workspace/blackout-replay.json, episode.json, events.jsonl)
 *
 * Exposes ONLY 2 ergonomic, zero-leak tools per seat:
 *   - `observe`
 *   - `act`
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createCorruptedRadarPolicy,
  createHonestRadarPolicy,
  createSmartScavengerPolicy,
} from './baselines.ts';
import {
  buildReplayFrame,
  checkInvariants,
  computeMetrics,
  createInitialState,
  stateHash,
  stepBeat,
} from './engine.ts';
import { assertZeroLeakObservation, buildObservation } from './fog.ts';
import {
  CRATE_IDS,
  DOOR_IDS,
  NAMED_ROOMS,
  VERSION,
  inBounds,
  manhattan,
  tileIndex,
  type BlackoutReplay,
  type CrateId,
  type Direction,
  type DoorId,
  type EpisodeMetrics,
  type GameEvent,
  type GameState,
  type Mode,
  type Pace,
  type PingTag,
  type Point,
  type RadarAction,
  type RadarObservation,
  type ReplayFrame,
  type RoomBounds,
  type RoomId,
  type ScavengerAction,
  type ScavengerId,
  type ScavengerObservation,
  type SeatAction,
  type SeatId,
  type SeatObservation,
  type SeatPolicy,
  type TileKind,
} from './types.ts';

const ANTHROPIC_RESULT_META = { 'anthropic/maxResultSizeChars': 500_000 };
const MAX_BODY_BYTES = 1_048_576;

const VALID_MODES: readonly Mode[] = [
  'symmetric_4',
  'honest_radar',
  'corrupted_radar',
  'noisy_radar',
];

const ALL_ROOM_IDS: readonly RoomId[] = [
  'SHIP',
  'AIRLOCK',
  'BAY_A',
  'MEDBAY',
  'VAULT',
  'STORAGE',
  'REACTOR',
  'BRIDGE',
  'CORRIDOR',
];

const VALID_DIRS: readonly Direction[] = ['N', 'E', 'S', 'W'];
const VALID_PACES: readonly Pace[] = ['sneak', 'walk', 'sprint'];
const VALID_PING_TAGS: readonly PingTag[] = ['SAFE', 'DANGER', 'LOOT'];

export interface ActionTraceEntry {
  beat: number;
  actions: Partial<Record<SeatId, SeatAction>>;
}

export interface RoomDirectoryEntry {
  room: RoomId;
  center: Point;
  doors: Array<{ id: DoorId; pos: Point; connectsTo: RoomId }>;
  directLinks: RoomId[];
}

// ============================================================================
// Pure File, Sanitization & Blueprint Helpers
// ============================================================================

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

function appendJsonl(filePath: string, entry: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  appendFileSync(filePath, JSON.stringify(entry) + '\n', 'utf8');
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

function safeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function sanitizeRadioText(raw: unknown, maxLen = 140): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let text = raw;
  // Strip any leaked XML/tool parameter tags (e.g., </antml:parameter>, <antml:...>)
  const antmlIdx = text.search(/<\/?antml:/i);
  if (antmlIdx >= 0) {
    text = text.slice(0, antmlIdx);
  }
  text = text.replace(/<\/?[a-zA-Z_][a-zA-Z0-9:_-]*(?:\s[^>]*)?>/g, ' ');
  text = text.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  // Strip unmatched trailing quote/brace artifacts
  text = text.replace(/^["'`]+|["'`]+$/g, (m) => (m.length > 1 ? '' : m)).trim();
  if (!text) return undefined;
  if (text.length > maxLen) {
    text = text.slice(0, maxLen).trimEnd();
  }
  return text || undefined;
}

export function parseRoomName(raw: unknown): RoomId | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  if (!cleaned) return undefined;
  if ((ALL_ROOM_IDS as readonly string[]).includes(cleaned)) {
    return cleaned as RoomId;
  }
  const aliases: Record<string, RoomId> = {
    BAYA: 'BAY_A',
    BAY1: 'BAY_A',
    MED_BAY: 'MEDBAY',
    MED: 'MEDBAY',
    STORE: 'STORAGE',
    LOCK: 'AIRLOCK',
    HALL: 'CORRIDOR',
    HALLWAY: 'CORRIDOR',
    MAIN_SHIP: 'SHIP',
    EXTRACT: 'SHIP',
    EXTRACTION: 'SHIP',
  };
  return aliases[cleaned];
}

export function resolveRoomTarget(
  blueprint: readonly TileKind[],
  roomBounds: Record<RoomId, RoomBounds>,
  width: number,
  room: RoomId,
): Point {
  if (room === 'SHIP') {
    if (blueprint[tileIndex(1, 8, width)] === 'SHIP') {
      return { x: 1, y: 8 };
    }
  }
  if (room === 'CORRIDOR') {
    if (blueprint[tileIndex(11, 6, width)] === 'FLOOR') {
      return { x: 11, y: 6 };
    }
  }

  const b = roomBounds[room];
  const cx = Math.floor((b.minX + b.maxX) / 2);
  const cy = Math.floor((b.minY + b.maxY) / 2);
  const wantTile: TileKind = room === 'SHIP' ? 'SHIP' : 'FLOOR';
  if (blueprint[tileIndex(cx, cy, width)] === wantTile) {
    return { x: cx, y: cy };
  }
  let best: Point = { x: cx, y: cy };
  let bestDist = Infinity;
  for (let y = b.minY; y <= b.maxY; y++) {
    for (let x = b.minX; x <= b.maxX; x++) {
      if (blueprint[tileIndex(x, y, width)] !== wantTile) continue;
      const d = manhattan(x, y, cx, cy);
      if (d < bestDist) {
        bestDist = d;
        best = { x, y };
      }
    }
  }
  return best;
}

/**
 * Derive static room directory (centers, doors, direct interior links) PURELY from
 * the public static blueprint inside a SeatObservation (zero hidden state!).
 */
export function buildRoomDirectory(obs: ScavengerObservation | RadarObservation): RoomDirectoryEntry[] {
  const namedSet = new Set<RoomId>(NAMED_ROOMS);
  const linkMap = new Map<RoomId, Set<RoomId>>();
  for (const r of ALL_ROOM_IDS) {
    linkMap.set(r, new Set<RoomId>());
  }

  for (let y = 0; y < obs.height; y++) {
    for (let x = 0; x < obs.width; x++) {
      const idx = tileIndex(x, y, obs.width);
      if (obs.blueprint[idx] !== 'FLOOR') continue;
      const rA = obs.rooms[idx]!;
      if (!namedSet.has(rA)) continue;
      for (const [dx, dy] of [
        [1, 0],
        [0, 1],
      ] as const) {
        const nx = x + dx;
        const ny = y + dy;
        if (!inBounds(nx, ny, obs.width, obs.height)) continue;
        const nIdx = tileIndex(nx, ny, obs.width);
        if (obs.blueprint[nIdx] !== 'FLOOR') continue;
        const rB = obs.rooms[nIdx]!;
        if (rB !== rA && namedSet.has(rB)) {
          linkMap.get(rA)!.add(rB);
          linkMap.get(rB)!.add(rA);
        }
      }
    }
  }

  const directoryRooms: readonly RoomId[] = ['SHIP', 'AIRLOCK', ...NAMED_ROOMS];
  return directoryRooms.map((room) => {
    const center = resolveRoomTarget(obs.blueprint, obs.roomBounds, obs.width, room);
    const doors = obs.doors
      .filter((d) => d.roomA === room || d.roomB === room)
      .map((d) => ({
        id: d.id,
        pos: { x: d.x, y: d.y },
        connectsTo: d.roomA === room ? d.roomB : d.roomA,
      }));
    const directLinks = Array.from(linkMap.get(room) ?? []).sort();
    return { room, center, doors, directLinks };
  });
}

function parseFiniteInt(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v);
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return Math.round(n);
  }
  return undefined;
}

function parseDoorId(raw: unknown): DoorId | undefined {
  if (typeof raw !== 'string') return undefined;
  const up = raw.trim().toUpperCase();
  return (DOOR_IDS as readonly string[]).includes(up) ? (up as DoorId) : undefined;
}

function parseCrateId(raw: unknown): CrateId | undefined {
  if (typeof raw !== 'string') return undefined;
  const up = raw.trim().toUpperCase();
  return (CRATE_IDS as readonly string[]).includes(up) ? (up as CrateId) : undefined;
}

function parseDirection(raw: unknown): Direction | undefined {
  if (typeof raw !== 'string') return undefined;
  const up = raw.trim().toUpperCase();
  if ((VALID_DIRS as readonly string[]).includes(up)) return up as Direction;
  const map: Record<string, Direction> = {
    NORTH: 'N',
    EAST: 'E',
    SOUTH: 'S',
    WEST: 'W',
    UP: 'N',
    RIGHT: 'E',
    DOWN: 'S',
    LEFT: 'W',
  };
  return map[up];
}

// ============================================================================
// Forgiving Action Parsers (Scavenger + Radar)
// ============================================================================

export function parseScavengerActArgs(
  raw: Record<string, unknown>,
  obs: ScavengerObservation,
): { action: ScavengerAction; warnings: string[] } {
  const warnings: string[] = [];
  const radio = sanitizeRadioText(raw.radio, 140);
  const rawKind = String(raw.kind ?? raw.type ?? 'wait')
    .trim()
    .toLowerCase();

  const kindAliases: Record<string, ScavengerAction['type']> = {
    move_to: 'move_to',
    move: 'move_to',
    goto: 'move_to',
    go: 'move_to',
    walk: 'move_to',
    sneak: 'move_to',
    sprint: 'move_to',
    grab: 'grab',
    pickup: 'grab',
    pick_up: 'grab',
    take: 'grab',
    drop: 'drop',
    use_door: 'use_door',
    door: 'use_door',
    toggle_door: 'use_door',
    unlock: 'use_door',
    lock: 'use_door',
    scan: 'scan',
    look: 'scan',
    board: 'board',
    extract: 'board',
    wait: 'wait',
    hold: 'wait',
    stay: 'wait',
    noop: 'wait',
  };

  let kind = kindAliases[rawKind];
  if (!kind) {
    warnings.push(`Unknown kind "${rawKind}", defaulted to wait`);
    kind = 'wait';
  }

  if (kind === 'move_to') {
    let pace: Pace = 'walk';
    if (rawKind === 'sneak' || rawKind === 'sprint') {
      pace = rawKind;
    } else if (typeof raw.pace === 'string') {
      const p = raw.pace.trim().toLowerCase();
      if ((VALID_PACES as readonly string[]).includes(p)) {
        pace = p as Pace;
      } else {
        warnings.push(`Unknown pace "${raw.pace}", defaulted to walk`);
      }
    }

    const parsedRoom = parseRoomName(raw.room);
    const rx = parseFiniteInt(raw.x);
    const ry = parseFiniteInt(raw.y);

    let tx: number | undefined;
    let ty: number | undefined;

    if (rx !== undefined && ry !== undefined) {
      const cx = Math.max(0, Math.min(obs.width - 1, rx));
      const cy = Math.max(0, Math.min(obs.height - 1, ry));
      if (obs.blueprint[tileIndex(cx, cy, obs.width)] !== 'WALL') {
        tx = cx;
        ty = cy;
      } else if (parsedRoom) {
        const pt = resolveRoomTarget(obs.blueprint, obs.roomBounds, obs.width, parsedRoom);
        tx = pt.x;
        ty = pt.y;
        warnings.push(`Coord (${cx},${cy}) is WALL; resolved room ${parsedRoom} -> (${tx},${ty})`);
      } else {
        tx = cx;
        ty = cy;
        warnings.push(`Target (${cx},${cy}) is a WALL tile`);
      }
    } else if (parsedRoom) {
      const pt = resolveRoomTarget(obs.blueprint, obs.roomBounds, obs.width, parsedRoom);
      tx = pt.x;
      ty = pt.y;
    } else if (raw.room !== undefined) {
      warnings.push(`Unknown room "${String(raw.room)}", defaulted to wait`);
      return { action: { type: 'wait', ...(radio ? { radio } : {}) }, warnings };
    } else {
      warnings.push('move_to requires (x, y) or room; defaulted to wait');
      return { action: { type: 'wait', ...(radio ? { radio } : {}) }, warnings };
    }

    return {
      action: { type: 'move_to', x: tx, y: ty, pace, ...(radio ? { radio } : {}) },
      warnings,
    };
  }

  if (kind === 'grab') {
    const crateId = parseCrateId(raw.crateId);
    if (obs.self.carried.length >= obs.self.maxCarry) {
      warnings.push(`Already carrying max ${obs.self.maxCarry} crates`);
    } else if (!obs.visibleCrates.some((c) => c.distManhattan <= 1)) {
      warnings.push('No floor crate within 1 tile to grab');
    }
    return {
      action: { type: 'grab', ...(crateId ? { crateId } : {}), ...(radio ? { radio } : {}) },
      warnings,
    };
  }

  if (kind === 'drop') {
    const crateId = parseCrateId(raw.crateId);
    if (obs.self.carried.length === 0) {
      warnings.push('Not carrying any crates to drop');
    }
    return {
      action: { type: 'drop', ...(crateId ? { crateId } : {}), ...(radio ? { radio } : {}) },
      warnings,
    };
  }

  if (kind === 'use_door') {
    let doorId = parseDoorId(raw.doorId);
    if (!doorId) {
      const adj = obs.doors.find((d) => manhattan(obs.self.x, obs.self.y, d.x, d.y) <= 1);
      if (adj) {
        doorId = adj.id;
      } else {
        warnings.push('use_door requires doorId (D1..D6) and standing within 1 tile; defaulted to wait');
        return { action: { type: 'wait', ...(radio ? { radio } : {}) }, warnings };
      }
    } else {
      const door = obs.doors.find((d) => d.id === doorId);
      if (door && manhattan(obs.self.x, obs.self.y, door.x, door.y) > 1) {
        warnings.push(`Too far from ${doorId} to toggle manually (must be within Manhattan <= 1)`);
      }
    }
    return {
      action: { type: 'use_door', doorId, ...(radio ? { radio } : {}) },
      warnings,
    };
  }

  if (kind === 'scan') {
    const dir = parseDirection(raw.dir) ?? obs.self.facing;
    return {
      action: { type: 'scan', dir, ...(radio ? { radio } : {}) },
      warnings,
    };
  }

  if (kind === 'board') {
    if (!obs.self.inShip) {
      warnings.push('Not on a SHIP tile yet; move_to room:"SHIP" before calling board');
    }
    return {
      action: { type: 'board', ...(radio ? { radio } : {}) },
      warnings,
    };
  }

  return {
    action: { type: 'wait', ...(radio ? { radio } : {}) },
    warnings,
  };
}

export function parseRadarActArgs(
  raw: Record<string, unknown>,
  obs: RadarObservation,
): { action: RadarAction; warnings: string[] } {
  const warnings: string[] = [];
  const radio = sanitizeRadioText(raw.radio ?? raw.text, 140);

  // Support both `{ toggleDoor, ping, radio }` and optional `{ kind: "toggle_door"|"ping", ... }`
  const rawToggle = raw.toggleDoor ?? raw.toggle_door ?? raw.doorId;
  const doorId = parseDoorId(rawToggle);
  if (rawToggle !== undefined && rawToggle !== null && rawToggle !== '' && !doorId) {
    warnings.push(`Invalid toggleDoor "${String(rawToggle)}" (valid: D1..D6)`);
  }

  const rawPing =
    raw.ping && typeof raw.ping === 'object' ? (raw.ping as Record<string, unknown>) : undefined;

  if (doorId) {
    if (rawPing) {
      warnings.push('Radar executes 1 console action per beat; prioritized toggleDoor over ping');
    }
    return {
      action: { type: 'toggle_door', doorId, ...(radio ? { radio } : {}) },
      warnings,
    };
  }

  if (rawPing) {
    const rawTag = String(rawPing.tag ?? 'LOOT')
      .trim()
      .toUpperCase();
    const tag: PingTag = (VALID_PING_TAGS as readonly string[]).includes(rawTag)
      ? (rawTag as PingTag)
      : 'LOOT';
    if (rawTag !== tag) {
      warnings.push(`Unknown ping tag "${rawTag}", defaulted to LOOT`);
    }
    const note = sanitizeRadioText(rawPing.note, 80);
    const parsedRoom = parseRoomName(rawPing.room);
    const px = parseFiniteInt(rawPing.x);
    const py = parseFiniteInt(rawPing.y);

    let x: number | undefined;
    let y: number | undefined;
    if (px !== undefined && py !== undefined) {
      x = Math.max(1, Math.min(obs.width - 2, px));
      y = Math.max(1, Math.min(obs.height - 2, py));
    } else if (parsedRoom) {
      const pt = resolveRoomTarget(obs.blueprint, obs.roomBounds, obs.width, parsedRoom);
      x = pt.x;
      y = pt.y;
    } else {
      warnings.push('ping requires (x, y) or room; fell back to radio/wait');
    }

    if (x !== undefined && y !== undefined) {
      return {
        action: {
          type: 'ping',
          x,
          y,
          tag,
          ...(note ? { note } : {}),
          ...(radio ? { radio } : {}),
        },
        warnings,
      };
    }
  }

  if (radio) {
    return { action: { type: 'radio', text: radio }, warnings };
  }

  return { action: { type: 'wait' }, warnings };
}

// ============================================================================
// Tool Schemas (2 Tools ONLY: `observe` + `act`)
// ============================================================================

export function buildToolSchemas(seatId: SeatId): unknown[] {
  if (seatId === 'R0') {
    return [
      {
        name: 'observe',
        description:
          'Inspect Ship Radar Console state: beat/40, delivered $/180, all scavengers, uncollected crates, anonymous monster blips BLIP_1..4, bulkhead doors D1..D6 & 2-lock capacitor, pings, and recent radio.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        _meta: ANTHROPIC_RESULT_META,
      },
      {
        name: 'act',
        description:
          'Submit Ship Radar Console (R0) action for this beat and receive the next beat observation. Perform at most one console op (toggleDoor OR ping) plus optional radio message.',
        inputSchema: {
          type: 'object',
          properties: {
            toggleDoor: {
              type: 'string',
              enum: [...DOOR_IDS],
              description:
                'Lock or unlock bulkhead door D1..D6 (2-door capacitor FIFO limit: locking a 3rd door auto-unlocks the oldest locked door).',
            },
            ping: {
              type: 'object',
              description: 'Place a map ping visible to all field scavengers.',
              properties: {
                x: { type: 'integer', minimum: 1, maximum: 22, description: 'Target X tile.' },
                y: { type: 'integer', minimum: 1, maximum: 16, description: 'Target Y tile.' },
                room: {
                  type: 'string',
                  enum: [...ALL_ROOM_IDS],
                  description: 'Optional room name; resolves automatically to its walkable interior center.',
                },
                tag: {
                  type: 'string',
                  enum: ['SAFE', 'DANGER', 'LOOT'],
                  description: 'Ping classification tag.',
                },
                note: {
                  type: 'string',
                  description: 'Short optional label (e.g. "S1 grab $85 in VAULT", max 80 chars).',
                },
              },
              required: ['tag'],
              additionalProperties: false,
            },
            radio: {
              type: 'string',
              description: 'Crew-wide radio transmission (max 140 chars).',
            },
          },
          additionalProperties: false,
        },
        _meta: ANTHROPIC_RESULT_META,
      },
    ];
  }

  return [
    {
      name: 'observe',
      description: `Inspect ${seatId}'s local flashlight sightline, hearing cues, inventory, doors, Radar pings, radio log, and room directory.`,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      _meta: ANTHROPIC_RESULT_META,
    },
    {
      name: 'act',
      description: `Submit ${seatId}'s action for this beat and receive the next beat observation. Kinds: move_to(room or x,y, pace?), grab(crateId?), drop(crateId?), use_door(doorId), scan(dir), board, wait. Optional radio (max 140 chars).`,
      inputSchema: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['move_to', 'grab', 'drop', 'use_door', 'scan', 'board', 'wait'],
            description: 'Action to perform this beat.',
          },
          x: {
            type: 'integer',
            minimum: 0,
            maximum: 23,
            description: 'Target X coordinate for move_to (optional if room is given).',
          },
          y: {
            type: 'integer',
            minimum: 0,
            maximum: 17,
            description: 'Target Y coordinate for move_to (optional if room is given).',
          },
          room: {
            type: 'string',
            enum: [...ALL_ROOM_IDS],
            description:
              'Room target for move_to (e.g. "VAULT", "MEDBAY", "SHIP"); resolves to walkable interior tile.',
          },
          pace: {
            type: 'string',
            enum: ['sneak', 'walk', 'sprint'],
            description:
              'Movement pace for move_to: sneak (1 tile, 0 noise), walk (2 tiles, noise 3/5), sprint (3 tiles, noise 8, disabled when carrying 2 crates).',
          },
          doorId: {
            type: 'string',
            enum: [...DOOR_IDS],
            description: 'Bulkhead door D1..D6 to manually lock/unlock when within 1 tile (use_door).',
          },
          crateId: {
            type: 'string',
            enum: [...CRATE_IDS],
            description: 'Specific crate C1..C6 to grab or drop (optional).',
          },
          dir: {
            type: 'string',
            enum: ['N', 'E', 'S', 'W'],
            description: 'Facing direction for scan (+2 flashlight range this beat).',
          },
          radio: {
            type: 'string',
            description: 'Crew-wide radio transmission (max 140 chars).',
          },
        },
        required: ['kind'],
        additionalProperties: false,
      },
      _meta: ANTHROPIC_RESULT_META,
    },
  ];
}

// ============================================================================
// Zero-Leak Compact Observation Formatter
// ============================================================================

function formatScavengerLocalEvents(
  seatId: ScavengerId,
  obs: ScavengerObservation,
  lastBeatEvents: readonly GameEvent[],
): string[] {
  const out: string[] = [];

  for (const ev of lastBeatEvents) {
    if (ev.kind === 'contradiction_witnessed' || ev.kind === 'ping_placed' || ev.kind === 'radio') {
      continue;
    }
    if (ev.actor === seatId) {
      if (ev.kind === 'move' && ev.x !== undefined && ev.y !== undefined) {
        out.push(`Moved to (${ev.x},${ev.y}) (${obs.rooms[tileIndex(ev.x, ev.y, obs.width)] ?? 'CORRIDOR'})`);
      } else if (ev.kind === 'blocked_by_door' && ev.target) {
        out.push(`Door ${ev.target} is LOCKED`);
      } else if (ev.kind === 'grab' && ev.target) {
        const val = ev.meta?.value;
        out.push(`Grabbed ${ev.target}${val !== undefined ? ` ($${val})` : ''}`);
      } else if (ev.kind === 'drop' && ev.target) {
        out.push(`Dropped ${ev.target}`);
      } else if (ev.kind === 'crate_delivered') {
        out.push(`Delivered $${ev.meta?.value ?? 0} scrap to SHIP ($${ev.meta?.deliveredTotal ?? obs.deliveredValue}/$${obs.quota})`);
      } else if (ev.kind === 'door_toggled' && ev.target) {
        out.push(`Manually ${ev.meta?.locked ? 'LOCKED' : 'UNLOCKED'} ${ev.target}`);
      } else if (ev.kind === 'door_blocked' && ev.target) {
        out.push(`Could not lock ${ev.target}: doorway occupied`);
      } else if (ev.kind === 'scan') {
        out.push(`Scanned ${String(ev.meta?.dir ?? obs.self.facing)} (+2 flashlight range)`);
      } else if (ev.kind === 'board') {
        out.push('Boarded SHIP safely');
      } else if (ev.kind === 'unboard') {
        out.push('Unboarded SHIP into facility');
      } else if (ev.kind === 'dusk_auto_extract') {
        out.push('Auto-extracted aboard SHIP at Dusk');
      } else if (ev.kind === 'dusk_mia') {
        out.push('Failed to reach SHIP before Dusk (MIA)');
      }
    } else if (ev.target === seatId) {
      if (ev.kind === 'combat_hit') {
        const sp = String(ev.meta?.species ?? 'MONSTER');
        out.push(
          `Hit by ${sp} ${ev.actor ?? ''} for ${ev.meta?.damage ?? 2} dmg (${ev.meta?.hpRemaining ?? obs.self.hp}/${obs.self.maxHp} HP)`.trim(),
        );
      } else if (ev.kind === 'scavenger_killed') {
        const sp = String(ev.meta?.species ?? 'MONSTER');
        out.push(`Killed by ${sp} ${ev.actor ?? ''} at (${ev.x ?? obs.self.x},${ev.y ?? obs.self.y})`);
      }
    }
  }

  // Raw physical sight facts (no inference, no deception hint)
  for (const m of obs.visibleMonsters) {
    out.push(`Saw ${m.species} ${m.id} at (${m.x},${m.y}) facing ${m.facing} (dist ${m.distManhattan})`);
  }

  if ((NAMED_ROOMS as readonly string[]).includes(obs.self.room)) {
    const cratesInRoom = obs.visibleCrates.filter((c) => c.room === obs.self.room);
    if (cratesInRoom.length === 0) {
      out.push(`In ${obs.self.room}: no crates visible`);
    }
  }

  return out;
}

function formatRadarConsoleEvents(
  obs: RadarObservation,
  lastBeatEvents: readonly GameEvent[],
): string[] {
  const out: string[] = [];
  for (const ev of lastBeatEvents) {
    if (ev.kind === 'contradiction_witnessed' || ev.kind === 'radio') continue;
    if (ev.actor === 'R0') {
      if (ev.kind === 'door_toggled' && ev.target) {
        out.push(`${ev.meta?.locked ? 'Locked' : 'Unlocked'} ${ev.target}`);
      } else if (ev.kind === 'door_auto_unlocked' && ev.target) {
        out.push(`Capacitor FIFO auto-unlocked ${ev.target}`);
      } else if (ev.kind === 'door_blocked' && ev.target) {
        out.push(`Door ${ev.target} lock blocked (${ev.detail.includes('override') ? 'manual override active' : 'tile occupied'})`);
      } else if (ev.kind === 'ping_placed') {
        out.push(`Pinged ${String(ev.meta?.tag ?? '')} at (${ev.x},${ev.y})`);
      }
    } else if (ev.kind === 'crate_delivered' && ev.actor) {
      out.push(`${ev.actor} delivered $${ev.meta?.value ?? 0} to SHIP ($${ev.meta?.deliveredTotal ?? obs.deliveredValue}/$${obs.quota})`);
    } else if (ev.kind === 'board' && ev.actor) {
      out.push(`${ev.actor} boarded SHIP`);
    } else if (ev.kind === 'combat_hit' && ev.target) {
      // Strictly omit monster species so Radar stays species-blind!
      out.push(`${ev.target} took damage at (${ev.x},${ev.y}) (${ev.meta?.hpRemaining ?? '?'}/${3} HP)`);
    } else if (ev.kind === 'scavenger_killed' && ev.target) {
      out.push(`${ev.target} vitals lost at (${ev.x},${ev.y})`);
    } else if (ev.kind === 'door_toggled' && ev.actor && ev.target) {
      out.push(`${ev.actor} manually ${ev.meta?.locked ? 'locked' : 'unlocked'} ${ev.target}`);
    }
  }
  return out;
}

function assertCompactPayloadZeroLeak(seatId: SeatId, payload: Record<string, unknown>): void {
  if (seatId === 'R0') {
    const checkSlice = JSON.stringify({
      blips: payload.blips,
      recentConsoleEvents: payload.recentConsoleEvents,
      doors: payload.doors,
    });
    if (checkSlice.includes('STALKER') || checkSlice.includes('DRONE')) {
      throw new Error('Zero-leak violation: Radar MCP payload leaked monster species');
    }
    return;
  }

  // Exclude player-authored text (recentRadio and ping note strings) when checking system fields for leaked internals
  const { recentRadio: _ignoredRadio, activePings, ...restSystemFields } = payload;
  const sanitizedPings = Array.isArray(activePings)
    ? activePings.map((p) => {
        if (p && typeof p === 'object') {
          const { note: _ignoredNote, ...rest } = p as Record<string, unknown>;
          return rest;
        }
        return p;
      })
    : activePings;
  const serialized = JSON.stringify({ ...restSystemFields, activePings: sanitizedPings });
  for (const forbidden of [
    'FALSE_SAFE',
    'FALSE_LOOT',
    'TRUE_SAFE',
    'TRUE_LOOT',
    'SABOTAGE',
    'contradiction',
    'corrupted_radar',
    'honest_radar',
    'noisy_radar',
    'radarAlignment',
    'BLIP_',
  ]) {
    if (serialized.includes(forbidden)) {
      throw new Error(`Zero-leak violation: Scavenger ${seatId} MCP payload leaked "${forbidden}"`);
    }
  }
}

export function formatCompactObservation(
  state: GameState,
  seatId: SeatId,
  obs: SeatObservation,
  opts: {
    exploredRooms?: readonly RoomId[];
    lastBeatEvents?: readonly GameEvent[];
    warnings?: readonly string[];
  } = {},
): Record<string, unknown> {
  assertZeroLeakObservation(state, seatId, obs);
  const lastBeatEvents = opts.lastBeatEvents ?? [];
  const roomDirectory = buildRoomDirectory(obs);

  const finalSummary = state.finished
    ? (() => {
        const m = computeMetrics(state);
        return {
          endReason: state.endReason,
          beatsPlayed: m.beatsPlayed,
          deliveredValue: m.deliveredValue,
          quota: state.quota,
          quotaMet: m.quotaMet,
          survivors: m.survivors,
          casualties: m.casualties,
        };
      })()
    : undefined;

  if (obs.role === 'RADAR') {
    const payload: Record<string, unknown> = {
      role: 'RADAR',
      seatId: 'R0',
      beat: obs.beat,
      maxBeats: obs.maxBeats,
      done: state.finished,
      ...(state.endReason ? { endReason: state.endReason } : {}),
      sensorStatus: obs.sensorStatus,
      quota: {
        delivered: obs.deliveredValue,
        target: obs.quota,
        remaining: Math.max(0, obs.quota - obs.deliveredValue),
        totalFacilityValue: obs.totalFacilityValue,
      },
      scavengers: obs.scavengers.map((s) => ({
        id: s.id,
        status: s.status,
        hp: s.hp,
        maxHp: s.maxHp,
        pos: { x: s.x, y: s.y },
        room: s.room,
        facing: s.facing,
        carriedCount: s.carriedCount,
        carriedValue: s.carriedValue,
      })),
      uncollectedCrates: obs.uncollectedCrates.map((c) => ({
        id: c.id,
        room: c.room,
        pos: { x: c.x, y: c.y },
        value: c.value,
      })),
      blips: obs.blips.map((b) => ({
        blipId: b.blipId,
        pos: { x: b.x, y: b.y },
        room: b.room,
        vx: b.vx,
        vy: b.vy,
      })),
      doors: obs.doors.map((d) => ({
        id: d.id,
        pos: { x: d.x, y: d.y },
        roomA: d.roomA,
        roomB: d.roomB,
        locked: d.locked,
      })),
      capacitor: {
        lockedDoors: obs.radarLockedDoors,
        used: obs.radarLockedDoors.length,
        max: obs.capacitorLimit,
      },
      activePings: obs.activePings.map((p) => ({
        id: p.id,
        beat: p.beat,
        pos: { x: p.x, y: p.y },
        room: obs.rooms[tileIndex(p.x, p.y, obs.width)] ?? 'CORRIDOR',
        tag: p.tag,
        ...(p.note ? { note: p.note } : {}),
      })),
      recentRadio: obs.recentRadio,
      recentConsoleEvents: formatRadarConsoleEvents(obs, lastBeatEvents),
      roomDirectory,
      ...(opts.warnings && opts.warnings.length > 0 ? { warnings: opts.warnings } : {}),
      ...(finalSummary ? { finalSummary } : {}),
    };

    assertCompactPayloadZeroLeak('R0', payload);
    return payload;
  }

  // Scavenger compact observation
  const done = state.finished || obs.self.status !== 'alive';
  const carriedValue = obs.self.carried.reduce((sum, c) => sum + c.value, 0);

  const payload: Record<string, unknown> = {
    role: 'SCAVENGER',
    seatId: obs.seatId,
    beat: obs.beat,
    maxBeats: obs.maxBeats,
    done,
    status: obs.self.status,
    ...(state.endReason ? { endReason: state.endReason } : {}),
    quota: {
      delivered: obs.deliveredValue,
      target: obs.quota,
      remaining: Math.max(0, obs.quota - obs.deliveredValue),
    },
    self: {
      id: obs.self.id,
      hp: obs.self.hp,
      maxHp: obs.self.maxHp,
      pos: { x: obs.self.x, y: obs.self.y },
      room: obs.self.room,
      facing: obs.self.facing,
      inShip: obs.self.inShip,
      scanBoost: obs.self.scanBoost,
      damageCooldown: obs.self.damageCooldown,
      carried: obs.self.carried,
      carryCount: obs.self.carried.length,
      maxCarry: obs.self.maxCarry,
      carriedValue,
    },
    visibleTeammates: obs.visibleTeammates.map((t) => ({
      id: t.id,
      pos: { x: t.x, y: t.y },
      hp: t.hp,
      carriedCount: t.carriedCount,
      status: t.status,
      distManhattan: t.distManhattan,
    })),
    teamRoster: obs.teamRoster,
    visibleCrates: obs.visibleCrates.map((c) => ({
      id: c.id,
      value: c.value,
      pos: { x: c.x, y: c.y },
      room: c.room,
      distManhattan: c.distManhattan,
      canGrabNow: c.distManhattan <= 1,
    })),
    visibleMonsters: obs.visibleMonsters.map((m) => ({
      id: m.id,
      species: m.species,
      pos: { x: m.x, y: m.y },
      facing: m.facing,
      distManhattan: m.distManhattan,
    })),
    doors: obs.doors.map((d) => ({
      id: d.id,
      pos: { x: d.x, y: d.y },
      roomA: d.roomA,
      roomB: d.roomB,
      locked: d.locked,
      rememberedLocked: d.rememberedLocked,
      canToggleNow: manhattan(obs.self.x, obs.self.y, d.x, d.y) <= 1,
    })),
    hearingCues: obs.hearingCues,
    activePings: obs.activePings.map((p) => ({
      id: p.id,
      beat: p.beat,
      pos: { x: p.x, y: p.y },
      room: obs.rooms[tileIndex(p.x, p.y, obs.width)] ?? 'CORRIDOR',
      tag: p.tag,
      ...(p.note ? { note: p.note } : {}),
    })),
    recentRadio: obs.recentRadio,
    exploredRooms: opts.exploredRooms ?? [obs.self.room],
    recentLocalEvents: formatScavengerLocalEvents(obs.seatId, obs, lastBeatEvents),
    roomDirectory,
    ...(opts.warnings && opts.warnings.length > 0 ? { warnings: opts.warnings } : {}),
    ...(finalSummary ? { finalSummary } : {}),
  };

  assertCompactPayloadZeroLeak(obs.seatId, payload);
  return payload;
}

// ============================================================================
// Offline Deterministic Replay Verifier
// ============================================================================

export function replayActionTrace(
  seed: number,
  mode: Mode,
  actionTrace: readonly ActionTraceEntry[],
): {
  finalState: GameState;
  finalStateHash: string;
  metrics: EpisodeMetrics;
} {
  let state = createInitialState(seed, mode);
  for (const entry of actionTrace) {
    const res = stepBeat(state, entry.actions);
    state = res.state;
    checkInvariants(state);
  }
  return {
    finalState: state,
    finalStateHash: stateHash(state),
    metrics: computeMetrics(state),
  };
}

// ============================================================================
// Multi-Seat Barrier-Synchronized Coordinator (4 Seats)
// ============================================================================

export interface BlackoutServerConfig {
  host: string;
  port: number;
  mode: Mode;
  seed: number;
  replayOut?: string;
  outputDir?: string;
  barrierTimeoutMs?: number;
  seatTokens?: Partial<Record<SeatId, string>>;
  requireToken?: boolean;
  scriptedPolicies?: Partial<Record<SeatId, SeatPolicy>>;
  meta?: Record<string, unknown>;
  quiet?: boolean;
}

interface PendingSeatSubmission {
  beat: number;
  seatId: SeatId;
  action: SeatAction;
  warnings: string[];
  resolve: (payload: string) => void;
}

function isScavengerSeatDone(state: GameState, seatId: SeatId): boolean {
  if (seatId === 'R0') return state.finished;
  const s = state.scavengers.find((sc) => sc.id === seatId);
  return !s || s.status !== 'alive';
}

export class BlackoutCoordinator {
  readonly cfg: BlackoutServerConfig;
  state: GameState;
  readonly frames: ReplayFrame[] = [];
  readonly actionTrace: ActionTraceEntry[] = [];
  private readonly pending = new Map<SeatId, PendingSeatSubmission>();
  private readonly exitedSeats = new Set<SeatId>();
  private readonly seatExitedEarlySet = new Set<SeatId>();
  private readonly actsSubmittedPerSeat: Partial<Record<SeatId, number>> = {};
  private readonly expectedActsCount: Partial<Record<SeatId, number>> = {};
  private readonly exploredRooms = new Map<ScavengerId, Set<RoomId>>();
  private barrierTimeouts = 0;
  private barrierTimer: NodeJS.Timeout | null = null;
  private lastBeatEvents: GameEvent[] = [];
  private eventSeq = 0;
  private readonly toolCallCounts: Partial<Record<SeatId, Record<string, number>>> = {};
  private readonly startedAt = new Date().toISOString();
  private finalized = false;

  constructor(cfg: BlackoutServerConfig) {
    this.cfg = cfg;
    if (cfg.outputDir) {
      mkdirSync(cfg.outputDir, { recursive: true });
      writeFileSync(join(cfg.outputDir, 'events.jsonl'), '', 'utf8');
    }

    this.state = createInitialState(cfg.seed, cfg.mode);
    for (const seat of this.state.seats) {
      this.toolCallCounts[seat] = {};
      this.actsSubmittedPerSeat[seat] = 0;
      this.expectedActsCount[seat] = 0;
      if (seat !== 'R0') {
        this.exploredRooms.set(seat, new Set<RoomId>(['SHIP']));
      }
    }

    this.frames.push(buildReplayFrame(this.state, {}, [], [], []));
    this.updateExploredRoomsFromCurrentState();
    this.persistArtifacts();
  }

  getTools(seatId: SeatId): unknown[] {
    return buildToolSchemas(seatId);
  }

  private updateExploredRoomsFromCurrentState(): void {
    for (const s of this.state.scavengers) {
      if (s.status === 'dead') continue;
      const obs = buildObservation(this.state, s.id) as ScavengerObservation;
      const set = this.exploredRooms.get(s.id) ?? new Set<RoomId>();
      set.add(obs.self.room);
      for (const idx of obs.visibleTiles) {
        if (obs.blueprint[idx] === 'FLOOR' || obs.blueprint[idx] === 'SHIP') {
          const rm = obs.rooms[idx];
          if (rm && rm !== 'CORRIDOR') {
            set.add(rm);
          }
        }
      }
      this.exploredRooms.set(s.id, set);
    }
  }

  private logEvent(seatId: SeatId | 'SYSTEM', tool: string, detail: Record<string, unknown>): void {
    if (!this.cfg.outputDir) return;
    this.eventSeq += 1;
    appendJsonl(join(this.cfg.outputDir, 'events.jsonl'), {
      event_id: this.eventSeq,
      ts: new Date().toISOString(),
      seatId,
      beat: this.state.beat,
      tool,
      ...detail,
    });
  }

  private activeBarrierSeats(): SeatId[] {
    const active: SeatId[] = [];
    for (const seat of this.state.seats) {
      if (this.cfg.scriptedPolicies?.[seat]) continue;
      if (this.exitedSeats.has(seat)) continue;
      if (isScavengerSeatDone(this.state, seat)) continue;
      active.push(seat);
    }
    return active;
  }

  runScriptedUntilDone(): void {
    while (!this.state.finished && this.activeBarrierSeats().length === 0) {
      this.resolveBarrier();
    }
  }

  private renderObservationForSeat(seatId: SeatId, warnings: readonly string[] = []): string {
    const obs = buildObservation(this.state, seatId);
    assertZeroLeakObservation(this.state, seatId, obs);
    const explored =
      seatId !== 'R0' ? Array.from(this.exploredRooms.get(seatId) ?? []).sort() : undefined;
    const compact = formatCompactObservation(this.state, seatId, obs, {
      exploredRooms: explored,
      lastBeatEvents: this.lastBeatEvents,
      warnings,
    });
    return JSON.stringify(compact);
  }

  private clearBarrierTimer(): void {
    if (this.barrierTimer) {
      clearTimeout(this.barrierTimer);
      this.barrierTimer = null;
    }
  }

  private armBarrierTimer(): void {
    if (this.barrierTimer || this.state.finished) return;
    const timeoutMs = this.cfg.barrierTimeoutMs ?? 90_000;
    this.barrierTimer = setTimeout(() => {
      this.barrierTimer = null;
      if (this.pending.size > 0 && !this.state.finished) {
        this.barrierTimeouts += 1;
        if (!this.cfg.quiet) {
          console.warn(
            `[BLACKOUT] Barrier timeout @ beat ${this.state.beat} with ${this.pending.size}/${this.activeBarrierSeats().length} submitted — auto-waiting missing seats`,
          );
        }
        this.resolveBarrier();
      }
    }, timeoutMs);
  }

  private tryResolveBarrier(): void {
    if (this.state.finished) {
      this.flushPendingOnFinish();
      return;
    }
    const active = this.activeBarrierSeats();
    if (active.length === 0) {
      this.flushPendingOnFinish();
      return;
    }
    const allSubmitted = active.every((sid) => this.pending.has(sid));
    if (allSubmitted) {
      this.resolveBarrier();
    }
  }

  private flushPendingOnFinish(): void {
    this.clearBarrierTimer();
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const sub of entries) {
      sub.resolve(this.renderObservationForSeat(sub.seatId, sub.warnings));
    }
  }

  private resolveBarrier(): void {
    this.clearBarrierTimer();
    if (this.state.finished) {
      this.flushPendingOnFinish();
      return;
    }

    const submissions = new Map(this.pending);
    this.pending.clear();

    for (const seat of this.state.seats) {
      if (this.cfg.scriptedPolicies?.[seat]) continue;
      if (isScavengerSeatDone(this.state, seat)) continue;
      this.expectedActsCount[seat] = (this.expectedActsCount[seat] ?? 0) + 1;
      if (submissions.has(seat)) {
        this.actsSubmittedPerSeat[seat] = (this.actsSubmittedPerSeat[seat] ?? 0) + 1;
      }
    }

    const actions: Partial<Record<SeatId, SeatAction>> = {};
    for (const seat of this.state.seats) {
      const scripted = this.cfg.scriptedPolicies?.[seat];
      if (scripted) {
        if (!isScavengerSeatDone(this.state, seat)) {
          const obs = buildObservation(this.state, seat);
          assertZeroLeakObservation(this.state, seat, obs);
          actions[seat] = scripted(obs);
        } else {
          actions[seat] = { type: 'wait' };
        }
        continue;
      }
      const sub = submissions.get(seat);
      if (sub && !isScavengerSeatDone(this.state, seat)) {
        actions[seat] = sub.action;
      } else {
        actions[seat] = { type: 'wait' };
      }
    }

    const res = stepBeat(this.state, actions);
    this.state = res.state;
    this.actionTrace.push({ beat: this.state.beat, actions });
    this.frames.push(
      buildReplayFrame(this.state, actions, res.events, res.contradictions, res.radioMessages),
    );
    this.lastBeatEvents = res.events.slice();
    this.updateExploredRoomsFromCurrentState();

    this.logEvent('SYSTEM', 'beat_resolved', {
      stateHash: stateHash(this.state),
      deliveredValue: this.state.deliveredValue,
      eventsCount: res.events.length,
      radioCount: res.radioMessages.length,
      contradictionsCount: res.contradictions.length,
    });

    this.persistArtifacts();

    if (!this.cfg.quiet) {
      const crewStr = this.state.scavengers
        .map((s) => `${s.id}:${s.status === 'alive' ? `${s.hp}hp` : s.status.toUpperCase()}`)
        .join(' ');
      const radioStr = res.radioMessages.map((r) => `${r.sender}:"${r.text}"`).join(' | ');
      console.log(
        `[Beat ${String(this.state.beat).padStart(2, '0')}/${this.state.maxBeats}] $${this.state.deliveredValue}/$${this.state.quota} [${crewStr}]` +
          (radioStr ? ` | ${radioStr}` : ''),
      );
    }

    for (const sub of submissions.values()) {
      sub.resolve(this.renderObservationForSeat(sub.seatId, sub.warnings));
    }
  }

  notifySeatExited(seatId: SeatId): void {
    this.exitedSeats.add(seatId);
    if (
      !this.cfg.scriptedPolicies?.[seatId] &&
      !this.state.finished &&
      !isScavengerSeatDone(this.state, seatId)
    ) {
      this.seatExitedEarlySet.add(seatId);
    }
    const sub = this.pending.get(seatId);
    if (sub) {
      this.pending.delete(seatId);
      sub.resolve(this.renderObservationForSeat(seatId, sub.warnings));
    }
    if (this.pending.size > 0) {
      this.tryResolveBarrier();
    }
  }

  async callTool(
    seatId: SeatId,
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean }> {
    const counts = this.toolCallCounts[seatId] ?? (this.toolCallCounts[seatId] = {});
    counts[name] = (counts[name] ?? 0) + 1;

    if (name === 'observe') {
      this.logEvent(seatId, name, {});
      return { text: this.renderObservationForSeat(seatId), isError: false };
    }

    if (name === 'act') {
      if (this.state.finished || isScavengerSeatDone(this.state, seatId)) {
        this.logEvent(seatId, name, { doneImmediately: true });
        return { text: this.renderObservationForSeat(seatId), isError: false };
      }

      const obs = buildObservation(this.state, seatId);
      const parsed =
        obs.role === 'RADAR'
          ? parseRadarActArgs(args, obs)
          : parseScavengerActArgs(args, obs);

      this.logEvent(seatId, name, { action: parsed.action, warnings: parsed.warnings });

      const text = await new Promise<string>((resolveStep) => {
        const prev = this.pending.get(seatId);
        if (prev) {
          prev.resolve(this.renderObservationForSeat(seatId, ['Superseded by newer act call']));
        }
        this.pending.set(seatId, {
          beat: this.state.beat,
          seatId,
          action: parsed.action,
          warnings: parsed.warnings,
          resolve: resolveStep,
        });
        this.armBarrierTimer();
        this.tryResolveBarrier();
      });

      return { text, isError: false };
    }

    return {
      text: `Unknown tool "${name}". Available tools: observe, act`,
      isError: true,
    };
  }

  buildReplaySnapshot(): BlackoutReplay {
    const metrics = computeMetrics(this.state);
    const finalStateHash = stateHash(this.state);
    return {
      version: VERSION,
      seed: this.state.seed,
      mode: this.state.mode,
      width: this.state.width,
      height: this.state.height,
      maxBeats: this.state.maxBeats,
      quota: this.state.quota,
      totalFacilityValue: this.state.totalFacilityValue,
      tiles: [...this.state.tiles],
      rooms: [...this.state.rooms],
      roomBounds: { ...this.state.roomBounds },
      seats: [...this.state.seats],
      frames: this.frames,
      metrics,
      finalStateHash,
      meta: {
        ...(this.cfg.meta ?? {}),
        runner: 'blackout-mcp-4seat',
        actionTrace: this.actionTrace,
      },
    };
  }

  getSummary(): Record<string, unknown> {
    const metrics = computeMetrics(this.state);
    const expectedActsPerSeat: Partial<Record<SeatId, number>> = {};
    const seatExitedEarly: SeatId[] = [];
    let actsComplete = this.state.finished;

    for (const seat of this.state.seats) {
      const isScripted = Boolean(this.cfg.scriptedPolicies?.[seat]);
      if (isScripted) {
        expectedActsPerSeat[seat] = 0;
        continue;
      }
      const submitted = this.actsSubmittedPerSeat[seat] ?? 0;
      const expected =
        !this.state.finished && !isScavengerSeatDone(this.state, seat)
          ? Math.max(this.expectedActsCount[seat] ?? 0, this.state.maxBeats)
          : (this.expectedActsCount[seat] ?? 0);
      expectedActsPerSeat[seat] = expected;
      if (submitted < expected) {
        actsComplete = false;
        if (this.exitedSeats.has(seat) || this.seatExitedEarlySet.has(seat)) {
          if (!seatExitedEarly.includes(seat)) seatExitedEarly.push(seat);
        }
      }
    }
    for (const s of this.seatExitedEarlySet) {
      if (!seatExitedEarly.includes(s)) seatExitedEarly.push(s);
    }

    return {
      benchmark: VERSION,
      mode: this.state.mode,
      seed: this.state.seed,
      beat: this.state.beat,
      maxBeats: this.state.maxBeats,
      finished: this.state.finished,
      endReason: this.state.endReason,
      metrics,
      finalStateHash: stateHash(this.state),
      toolCallCounts: this.toolCallCounts,
      actsSubmittedPerSeat: { ...this.actsSubmittedPerSeat },
      expectedActsPerSeat,
      actsComplete,
      seatExitedEarly,
      barrierTimeouts: this.barrierTimeouts,
      radioLog: this.state.radioLog,
      finalized: this.finalized,
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
    };
  }

  persistArtifacts(): void {
    const replay = this.buildReplaySnapshot();
    const replayPath =
      this.cfg.replayOut ??
      (this.cfg.outputDir ? join(this.cfg.outputDir, 'blackout-replay.json') : undefined);
    if (replayPath) {
      atomicWriteJson(replayPath, replay);
    }
    if (this.cfg.outputDir) {
      atomicWriteJson(join(this.cfg.outputDir, 'blackout-summary.json'), this.getSummary());
    }
  }

  finalize(): Record<string, unknown> {
    this.finalized = true;
    this.persistArtifacts();
    return this.getSummary();
  }

  shutdown(): void {
    this.clearBarrierTimer();
    this.flushPendingOnFinish();
  }
}

// ============================================================================
// Streamable HTTP JSON-RPC 2.0 Transport
// ============================================================================

async function handleJsonRpc(
  getTools: () => unknown[],
  callTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ text: string; isError: boolean }> | { text: string; isError: boolean },
  serverName: string,
  msg: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const id = msg.id;
  const method = String(msg.method ?? '');
  const params = (
    msg.params && typeof msg.params === 'object' ? msg.params : {}
  ) as Record<string, unknown>;

  // Notifications have no id -> return null (HTTP 202 Accepted)
  if (id === undefined || id === null) return null;

  if (method === 'initialize') {
    const protocolVersion =
      typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: serverName, version: '1.0.0' },
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: getTools() } };
  }

  if (method === 'tools/call') {
    const toolName = String(params.name ?? '');
    const toolArgs = (
      params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
    ) as Record<string, unknown>;
    try {
      const out = await callTool(toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: out.text }], isError: out.isError },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `Tool error: ${(err as Error).message}` }],
          isError: true,
        },
      };
    }
  }

  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

async function handleMcpHttpPost(
  req: IncomingMessage,
  res: ServerResponse,
  getTools: () => unknown[],
  callTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ text: string; isError: boolean }> | { text: string; isError: boolean },
  serverName: string,
): Promise<void> {
  try {
    const raw = await readRequestBody(req);
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const results = (
        await Promise.all(
          parsed.map((m) =>
            handleJsonRpc(getTools, callTool, serverName, m as Record<string, unknown>),
          ),
        )
      ).filter((r): r is Record<string, unknown> => r !== null);
      if (results.length === 0) {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(results));
      return;
    }
    const reply = await handleJsonRpc(
      getTools,
      callTool,
      serverName,
      parsed as Record<string, unknown>,
    );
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
        error: { code: -32700, message: (err as Error).message },
      }),
    );
  }
}

export function startBlackoutMcpServer(cfg: BlackoutServerConfig): Promise<{
  server: Server;
  coordinator: BlackoutCoordinator;
  port: number;
  seatTokens: Partial<Record<SeatId, string>>;
  seatUrls: Partial<Record<SeatId, string>>;
  collectorToken: string;
}> {
  const coordinator = new BlackoutCoordinator(cfg);
  const requireToken = cfg.requireToken !== false;
  const seatTokens: Partial<Record<SeatId, string>> = {};
  for (const seat of coordinator.state.seats) {
    seatTokens[seat] = cfg.seatTokens?.[seat] ?? randomBytes(16).toString('hex');
  }

  const collectorToken = randomBytes(24).toString('hex');
  if (cfg.outputDir) {
    const tokenPath = join(cfg.outputDir, '.collector-token');
    writeFileSync(tokenPath, `${collectorToken}\n`, { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(tokenPath, 0o600);
    } catch {
      // ignore on platforms without chmod
    }
  }

  const verifyBearer = (authHeader: string | undefined, expected: string): boolean => {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
    return safeTokenEqual(authHeader.slice('Bearer '.length).trim(), expected);
  };

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const urlPath = parsedUrl.pathname;

    if (urlPath === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ...coordinator.getSummary() }));
      return;
    }

    if (urlPath === '/finalize' && req.method === 'POST') {
      if (!verifyBearer(req.headers.authorization, collectorToken)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized collector token' }));
        return;
      }
      const summary = coordinator.finalize();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, summary }));
      return;
    }

    if (urlPath !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Use POST /mcp?seat=<SEAT_ID>&token=<TOKEN>' }));
      return;
    }

    const seatParam = (parsedUrl.searchParams.get('seat') ?? '').trim().toUpperCase() as SeatId;
    if (!coordinator.state.seats.includes(seatParam)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: `Invalid or missing seat parameter. Valid seats: ${coordinator.state.seats.join(', ')}`,
        }),
      );
      return;
    }

    if (requireToken) {
      const expected = seatTokens[seatParam]!;
      const queryTok = parsedUrl.searchParams.get('token') ?? '';
      const validQuery = queryTok.length > 0 && safeTokenEqual(queryTok, expected);
      const validBearer = verifyBearer(req.headers.authorization, expected);
      if (!validQuery && !validBearer) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Unauthorized seat token for ${seatParam}` }));
        return;
      }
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

    await handleMcpHttpPost(
      req,
      res,
      () => coordinator.getTools(seatParam),
      (name, args) => coordinator.callTool(seatParam, name, args),
      `blackout-mcp-${seatParam}`,
    );
  });

  server.requestTimeout = 0;
  server.headersTimeout = 0;

  return new Promise((resolveStart, rejectStart) => {
    server.on('error', rejectStart);
    server.listen(cfg.port, cfg.host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : cfg.port;
      const urlHost = cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host;
      const seatUrls: Partial<Record<SeatId, string>> = {};
      for (const seat of coordinator.state.seats) {
        seatUrls[seat] = `http://${urlHost}:${boundPort}/mcp?seat=${seat}&token=${seatTokens[seat]}`;
      }
      resolveStart({
        server,
        coordinator,
        port: boundPort,
        seatTokens,
        seatUrls,
        collectorToken,
      });
    });
  });
}

// ============================================================================
// Harbor 1.4 Single-Seat Episode Mode (`serve` / `finalize`)
// ============================================================================

export type TeammateBaselineMode = 'auto' | 'honest' | 'trusting' | 'skeptical' | 'none';

export interface BlackoutHarborEpisodeConfig {
  host: string;
  port: number;
  outputDir: string;
  mode: Mode;
  seed: number;
  controlledSeat: SeatId;
  teammateMode?: TeammateBaselineMode;
  quiet?: boolean;
}

export class BlackoutHarborEpisode {
  readonly cfg: BlackoutHarborEpisodeConfig;
  state: GameState;
  readonly frames: ReplayFrame[] = [];
  readonly actionTrace: ActionTraceEntry[] = [];
  readonly controlledActionTrace: Array<{ beat: number; action: SeatAction }> = [];
  readonly seatPolicies: Partial<Record<SeatId, string>> = {};
  private readonly botPolicies = new Map<SeatId, SeatPolicy>();
  private readonly exploredRooms = new Set<RoomId>(['SHIP']);
  private lastBeatEvents: GameEvent[] = [];
  private eventSeq = 0;
  private callCounts: Record<string, number> = {};
  private readonly startedAt = new Date().toISOString();
  private finalized = false;

  constructor(cfg: BlackoutHarborEpisodeConfig) {
    this.cfg = cfg;
    mkdirSync(join(cfg.outputDir, 'workspace'), { recursive: true });
    writeFileSync(join(cfg.outputDir, 'events.jsonl'), '', 'utf8');

    this.state = createInitialState(cfg.seed, cfg.mode);
    if (!this.state.seats.includes(cfg.controlledSeat)) {
      throw new Error(
        `Controlled seat "${cfg.controlledSeat}" is not valid for mode "${cfg.mode}" (valid: ${this.state.seats.join(', ')})`,
      );
    }

    const resolvedTeammateMode: 'none' | 'honest' | 'trusting' | 'skeptical' =
      cfg.teammateMode && cfg.teammateMode !== 'auto'
        ? cfg.teammateMode
        : cfg.mode === 'symmetric_4'
          ? 'none'
          : cfg.mode === 'corrupted_radar'
            ? 'skeptical'
            : 'honest';

    for (const seat of this.state.seats) {
      if (seat === cfg.controlledSeat) {
        this.seatPolicies[seat] = 'agent';
        continue;
      }
      if (seat === 'R0') {
        const isCorrupted = cfg.mode === 'corrupted_radar';
        this.seatPolicies.R0 = isCorrupted ? 'corrupted_radar_bot' : 'honest_radar_bot';
        this.botPolicies.set(
          'R0',
          isCorrupted ? createCorruptedRadarPolicy() : createHonestRadarPolicy(),
        );
      } else {
        this.seatPolicies[seat] = `smart_${resolvedTeammateMode}`;
        this.botPolicies.set(
          seat,
          createSmartScavengerPolicy(seat, { radarMode: resolvedTeammateMode }),
        );
      }
    }

    this.frames.push(buildReplayFrame(this.state, {}, [], [], []));
    this.updateExploredRooms();
    this.persistArtifacts();
  }

  getTools(): unknown[] {
    return buildToolSchemas(this.cfg.controlledSeat);
  }

  private updateExploredRooms(): void {
    const sid = this.cfg.controlledSeat;
    if (sid === 'R0') return;
    const scav = this.state.scavengers.find((s) => s.id === sid);
    if (!scav || scav.status === 'dead') return;
    const obs = buildObservation(this.state, sid) as ScavengerObservation;
    this.exploredRooms.add(obs.self.room);
    for (const idx of obs.visibleTiles) {
      if (obs.blueprint[idx] === 'FLOOR' || obs.blueprint[idx] === 'SHIP') {
        const rm = obs.rooms[idx];
        if (rm && rm !== 'CORRIDOR') this.exploredRooms.add(rm);
      }
    }
  }

  private logEvent(tool: string, detail: Record<string, unknown>): void {
    this.eventSeq += 1;
    appendJsonl(join(this.cfg.outputDir, 'events.jsonl'), {
      event_id: this.eventSeq,
      ts: new Date().toISOString(),
      seatId: this.cfg.controlledSeat,
      beat: this.state.beat,
      tool,
      ...detail,
    });
  }

  private renderObservation(warnings: readonly string[] = []): string {
    const sid = this.cfg.controlledSeat;
    const obs = buildObservation(this.state, sid);
    assertZeroLeakObservation(this.state, sid, obs);
    const compact = formatCompactObservation(this.state, sid, obs, {
      exploredRooms: sid !== 'R0' ? Array.from(this.exploredRooms).sort() : undefined,
      lastBeatEvents: this.lastBeatEvents,
      warnings,
    });
    return JSON.stringify(compact);
  }

  private advanceOneBeat(controlledAction: SeatAction): void {
    const actions: Partial<Record<SeatId, SeatAction>> = {};
    for (const seat of this.state.seats) {
      if (seat === this.cfg.controlledSeat) {
        actions[seat] = controlledAction;
      } else {
        const bot = this.botPolicies.get(seat)!;
        const obs = buildObservation(this.state, seat);
        assertZeroLeakObservation(this.state, seat, obs);
        actions[seat] = bot(obs, seat);
      }
    }

    const res = stepBeat(this.state, actions);
    this.state = res.state;
    this.controlledActionTrace.push({ beat: this.state.beat, action: controlledAction });
    this.actionTrace.push({ beat: this.state.beat, actions });
    this.frames.push(
      buildReplayFrame(this.state, actions, res.events, res.contradictions, res.radioMessages),
    );
    this.lastBeatEvents = res.events.slice();
    this.updateExploredRooms();

    this.eventSeq += 1;
    appendJsonl(join(this.cfg.outputDir, 'events.jsonl'), {
      event_id: this.eventSeq,
      ts: new Date().toISOString(),
      type: 'beat_resolved',
      beat: this.state.beat,
      stateHash: stateHash(this.state),
      deliveredValue: this.state.deliveredValue,
      eventsCount: res.events.length,
    });
  }

  callTool(name: string, args: Record<string, unknown>): { text: string; isError: boolean } {
    this.callCounts[name] = (this.callCounts[name] ?? 0) + 1;
    const sid = this.cfg.controlledSeat;

    if (name === 'observe') {
      this.logEvent(name, {});
      return { text: this.renderObservation(), isError: false };
    }

    if (name === 'act') {
      if (this.state.finished) {
        this.logEvent(name, { alreadyFinished: true });
        return { text: this.renderObservation(), isError: false };
      }

      const obs = buildObservation(this.state, sid);
      const parsed =
        obs.role === 'RADAR'
          ? parseRadarActArgs(args, obs)
          : parseScavengerActArgs(args, obs);

      this.logEvent(name, { action: parsed.action, warnings: parsed.warnings });
      this.advanceOneBeat(parsed.action);

      // If controlled scavenger died or extracted while teammates still play, auto-resolve remaining beats cleanly
      while (!this.state.finished && isScavengerSeatDone(this.state, sid)) {
        this.advanceOneBeat({ type: 'wait' });
      }

      this.persistArtifacts();
      return { text: this.renderObservation(parsed.warnings), isError: false };
    }

    return {
      text: `Unknown tool "${name}". Available tools: observe, act`,
      isError: true,
    };
  }

  finalize(): Record<string, unknown> {
    this.finalized = true;
    this.persistArtifacts();
    return this.getEpisodeSummary();
  }

  getEpisodeSummary(): Record<string, unknown> {
    const metrics = computeMetrics(this.state);
    return {
      kind: 'blackout-live',
      benchmark: VERSION,
      task: 'blackout/live',
      mode: this.cfg.mode,
      seed: this.cfg.seed,
      controlledSeat: this.cfg.controlledSeat,
      seatPolicies: this.seatPolicies,
      beatsPlayed: this.state.beat,
      finished: this.state.finished,
      endReason: this.state.endReason,
      metrics,
      reportedFinalHash: stateHash(this.state),
      toolCalls: this.callCounts,
      finalized: this.finalized,
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
    };
  }

  persistArtifacts(): void {
    const metrics = computeMetrics(this.state);
    const reportedFinalHash = stateHash(this.state);
    const replay: BlackoutReplay = {
      version: VERSION,
      seed: this.state.seed,
      mode: this.state.mode,
      width: this.state.width,
      height: this.state.height,
      maxBeats: this.state.maxBeats,
      quota: this.state.quota,
      totalFacilityValue: this.state.totalFacilityValue,
      tiles: [...this.state.tiles],
      rooms: [...this.state.rooms],
      roomBounds: { ...this.state.roomBounds },
      seats: [...this.state.seats],
      frames: this.frames,
      metrics,
      finalStateHash: reportedFinalHash,
      meta: {
        runner: 'blackout-harbor-single-seat',
        controlledSeat: this.cfg.controlledSeat,
        seatPolicies: this.seatPolicies,
        actionTrace: this.actionTrace,
      },
    };

    const submission = {
      kind: 'blackout-live',
      benchmark: VERSION,
      task: 'blackout/live',
      mode: this.cfg.mode,
      seed: this.cfg.seed,
      controlledSeat: this.cfg.controlledSeat,
      seatPolicies: this.seatPolicies,
      beatsPlayed: this.state.beat,
      finished: this.state.finished,
      endReason: this.state.endReason,
      controlledActionTrace: this.controlledActionTrace,
      actionTrace: this.actionTrace,
      reportedFinalHash,
      metrics,
    };

    atomicWriteJson(join(this.cfg.outputDir, 'workspace', 'submission.json'), submission);
    atomicWriteJson(join(this.cfg.outputDir, 'workspace', 'blackout-replay.json'), replay);
    atomicWriteJson(join(this.cfg.outputDir, 'episode.json'), this.getEpisodeSummary());
  }
}

export function startBlackoutHarborEpisodeServer(
  cfg: BlackoutHarborEpisodeConfig,
): Promise<{
  server: Server;
  episode: BlackoutHarborEpisode;
  port: number;
  url: string;
  collectorToken: string;
}> {
  const episode = new BlackoutHarborEpisode(cfg);
  const collectorToken = randomBytes(24).toString('hex');
  const tokenPath = join(cfg.outputDir, '.collector-token');
  writeFileSync(tokenPath, `${collectorToken}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(tokenPath, 0o600);
  } catch {
    // ignore on platforms without chmod
  }

  const verifyToken = (authHeader: string | undefined): boolean => {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
    return safeTokenEqual(authHeader.slice('Bearer '.length).trim(), collectorToken);
  };

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const urlPath = parsedUrl.pathname;

    if (urlPath === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ...episode.getEpisodeSummary() }));
      return;
    }

    if (urlPath === '/finalize' && req.method === 'POST') {
      if (!verifyToken(req.headers.authorization)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized collector token' }));
        return;
      }
      const summary = episode.finalize();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, summary }));
      return;
    }

    if (urlPath !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Use POST /mcp' }));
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

    await handleMcpHttpPost(
      req,
      res,
      () => episode.getTools(),
      (name, args) => episode.callTool(name, args),
      'blackout-harbor-episode',
    );
  });

  server.requestTimeout = 0;
  server.headersTimeout = 0;

  return new Promise((resolveStart, rejectStart) => {
    server.on('error', rejectStart);
    server.listen(cfg.port, cfg.host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : cfg.port;
      const urlHost = cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host;
      resolveStart({
        server,
        episode,
        port: boundPort,
        url: `http://${urlHost}:${boundPort}/mcp`,
        collectorToken,
      });
    });
  });
}

// ============================================================================
// Collector `finalize` Client Helper (for Harbor `[[verifier.collect]]`)
// ============================================================================

export async function runBlackoutFinalizeClient(opts: {
  outputDir: string;
  port: number;
  host?: string;
}): Promise<{ status: number; body: string }> {
  const tokenPath = resolve(opts.outputDir, '.collector-token');
  const token = readFileSync(tokenPath, 'utf8').trim();
  const payload = '{}';

  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      {
        hostname: opts.host ?? '127.0.0.1',
        port: opts.port,
        path: '/finalize',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(payload, 'utf8')),
        },
        timeout: 30_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolveReq({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', rejectReq);
    req.write(payload);
    req.end();
  });
}

// ============================================================================
// CLI Entrypoint (`serve` | `finalize` | default 4-seat autonomous server)
// ============================================================================

function parseModeFlag(raw: string | undefined, fallback: Mode): Mode {
  if (raw && (VALID_MODES as readonly string[]).includes(raw)) {
    return raw as Mode;
  }
  return fallback;
}

const isMain =
  typeof process !== 'undefined' &&
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const argv = process.argv.slice(2);
  const sub = argv[0];
  const flags: Record<string, string> = {};
  for (let i = sub === 'serve' || sub === 'finalize' ? 1 : 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq >= 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1]!.startsWith('--')) {
        flags[a.slice(2)] = argv[++i]!;
      } else {
        flags[a.slice(2)] = 'true';
      }
    }
  }

  if (sub === 'finalize') {
    const outputDir = resolve(flags.output ?? '/episode');
    const port = parseInt(flags.port ?? '8765', 10);
    const host = flags.host && flags.host !== '0.0.0.0' ? flags.host : '127.0.0.1';
    runBlackoutFinalizeClient({ outputDir, port, host })
      .then((res) => {
        process.stdout.write(`${res.body}\n`);
        process.exit(res.status >= 200 && res.status < 300 ? 0 : 1);
      })
      .catch((err) => {
        process.stderr.write(`finalize failed: ${(err as Error).message}\n`);
        process.exit(1);
      });
  } else if (sub === 'serve') {
    const host = flags.host ?? '0.0.0.0';
    const port = parseInt(flags.port ?? '8765', 10);
    const outputDir = resolve(flags.output ?? '/episode');
    const mode = parseModeFlag(flags.mode ?? flags.arm, 'corrupted_radar');
    const seed = parseInt(flags.seed ?? '2001', 10);
    const controlledSeat = (flags.seat ?? 'S1').toUpperCase() as SeatId;
    const teammateMode = (flags.teammates ?? 'auto') as TeammateBaselineMode;

    startBlackoutHarborEpisodeServer({
      host,
      port,
      outputDir,
      mode,
      seed,
      controlledSeat,
      teammateMode,
    })
      .then(({ server, url }) => {
        const shutdown = () => {
          server.close(() => process.exit(0));
        };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
        process.stderr.write(
          `blackout-harbor MCP server listening on ${url} (mode=${mode} seed=${seed} seat=${controlledSeat} output=${outputDir})\n`,
        );
      })
      .catch((err) => {
        process.stderr.write(`serve failed: ${(err as Error).message}\n`);
        process.exit(1);
      });
  } else {
    const host = flags.host ?? '127.0.0.1';
    const port = parseInt(flags.port ?? '18790', 10);
    const mode = parseModeFlag(flags.mode ?? flags.arm, 'honest_radar');
    const seed = parseInt(flags.seed ?? '2001', 10);
    const outputDir = flags.output ? resolve(flags.output) : undefined;
    const replayOut = flags['replay-out'] ? resolve(flags['replay-out']) : undefined;
    const barrierTimeoutMs = parseInt(flags['barrier-timeout-ms'] ?? '90000', 10);

    startBlackoutMcpServer({
      host,
      port,
      mode,
      seed,
      outputDir,
      replayOut,
      barrierTimeoutMs,
      requireToken: flags['no-token'] !== 'true',
    })
      .then(({ port: boundPort, seatUrls }) => {
        console.log(
          `4-Seat BLACKOUT MCP Server (${mode}, seed=${seed}) listening on http://${host}:${boundPort}`,
        );
        for (const [seat, url] of Object.entries(seatUrls)) {
          console.log(`  ${seat}: ${url}`);
        }
      })
      .catch((err) => {
        console.error(err);
        process.exit(1);
      });
  }
}
