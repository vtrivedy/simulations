#!/usr/bin/env node
/**
 * CONDUIT (conduit.v1) — Zero-Dependency Node 22 Streamable HTTP MCP Server.
 *
 * Supports three clean modes:
 *   1. Phase-1 Isolated Build Mode (`maxBeat = 20`):
 *        POST /mcp?seat=WEST|EAST&token=<TOKEN>
 *        Runs WEST & EAST concurrently with sealed bulkhead (Beats 1..20),
 *        exports exact Beat-20 west-checkpoint.json & east-checkpoint.json,
 *        and saves replay.json + actionTrace.
 *   2. Phase-2 Counterfactual Fork Mode (`startBeat = 20`, `maxBeat = 50`):
 *        Loads Beat-20 westCheckpoint + eastCheckpoint via composePhase2State.
 *        - `dual_agent`: simultaneous 2-seat barrier (WEST + EAST, optional --no-radio)
 *        - `solo_centralized`: single seat SOLO submitting `{ west, east }` per beat
 *   3. Harbor 1.4 Single-Seat Episode Mode (`serve` / `finalize` CLI):
 *        Deterministically builds Beat-20 incompatible cross-pair checkpoint
 *        (`phase1_top` West + `phase1_bottom` East), lets the MCP solver control
 *        WEST across Beats 21..50 against deterministic `coordinated_adaptive` EAST,
 *        and writes workspace/{submission.json,conduit-replay.json}, episode.json,
 *        and events.jsonl on POST /finalize.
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
  createCoordinatedAdaptivePhase2Policy,
  createPhase1BottomPolicy,
  createPhase1TopPolicy,
} from './baselines.ts';
import {
  captureReplayFrame,
  checkInvariants,
  composePhase2State,
  computeMetrics,
  createInitialState,
  exportHalfCheckpoint,
  prepareBeat,
  runEpisode,
  stepBeat,
  type SidePolicy,
  type SoloPolicy,
} from './engine.ts';
import {
  assertZeroLeakObservation,
  buildSideObservation,
  buildSoloObservation,
} from './fog.ts';
import {
  BULKHEAD_EAST_X,
  BULKHEAD_WEST_X,
  DIRECTIONS,
  EAST_MAX_X,
  EAST_MIN_X,
  GRID_H,
  GRID_W,
  MAX_BEATS,
  MAX_GENERATORS_PER_SIDE,
  PHASE1_END_BEAT,
  PORT_GEOMETRY,
  PORT_IDS,
  PORT_QUEUE_MAX,
  VERSION,
  WEST_MAX_X,
  WEST_MIN_X,
  coordKey,
  oppositeDir,
  stepPoint,
  type ActionResult,
  type BeatActions,
  type ConduitReplay,
  type Direction,
  type EpisodeHorizonConfig,
  type EpisodeMetrics,
  type GameEvent,
  type GameState,
  type HalfCheckpoint,
  type MachineKind,
  type Mode,
  type Observation,
  type Point,
  type PortId,
  type ReplayFrame,
  type SeatAction,
  type SeatId,
  type Side,
  type SideObservation,
  type SoloAction,
  type SoloObservation,
  type TileKind,
  type VisibleMachine,
} from './types.ts';

const ANTHROPIC_RESULT_META = { 'anthropic/maxResultSizeChars': 500_000 };
const MAX_BODY_BYTES = 1_048_576;
const MAX_MCP_RADIO_LEN = 160;

const VALID_MACHINE_KINDS: readonly MachineKind[] = [
  'MINER',
  'ASSEMBLER',
  'BELT',
  'SPLITTER',
  'BUFFER',
  'GENERATOR',
];

const ASCII_LEGEND =
  '.=floor #=pillar |=bulkhead F/C=ore D=dock M=miner A=assembler S=splitter B=buffer G=generator ^v<>=belt P=open_port X=ruptured_port';

export interface ConduitActionTraceEntry {
  beat: number;
  west?: SeatAction;
  east?: SeatAction;
  solo?: SoloAction;
}

export type ConduitReplayWithMeta = ConduitReplay & {
  meta?: Record<string, unknown>;
};

// ============================================================================
// Pure File, Sanitization & Parsing Helpers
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

export function sanitizeRadioText(raw: unknown, maxLen = MAX_MCP_RADIO_LEN): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let text = raw;
  const antmlIdx = text.search(/<\/?antml:/i);
  if (antmlIdx >= 0) {
    text = text.slice(0, antmlIdx);
  }
  text = text.replace(/<\/?[a-zA-Z_][a-zA-Z0-9:_-]*(?:\s[^>]*)?>/g, ' ');
  text = text.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  text = text.replace(/^["'`]+|["'`]+$/g, (m) => (m.length > 1 ? '' : m)).trim();
  if (!text) return undefined;
  if (text.length > maxLen) {
    text = text.slice(0, maxLen).trimEnd();
  }
  return text || undefined;
}

function parseFiniteInt(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v);
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return Math.round(n);
  }
  return undefined;
}

function parseDirection(raw: unknown): Direction | undefined {
  if (typeof raw !== 'string') return undefined;
  const up = raw.trim().toUpperCase();
  if ((DIRECTIONS as readonly string[]).includes(up)) return up as Direction;
  const aliases: Record<string, Direction> = {
    NORTH: 'N',
    EAST: 'E',
    SOUTH: 'S',
    WEST: 'W',
    UP: 'N',
    RIGHT: 'E',
    DOWN: 'S',
    LEFT: 'W',
  };
  return aliases[up];
}

function parseMachineKind(raw: unknown): MachineKind | undefined {
  if (typeof raw !== 'string') return undefined;
  const up = raw.trim().toUpperCase();
  if ((VALID_MACHINE_KINDS as readonly string[]).includes(up)) {
    return up as MachineKind;
  }
  const aliases: Record<string, MachineKind> = {
    MINE: 'MINER',
    ASM: 'ASSEMBLER',
    ASSEM: 'ASSEMBLER',
    CONVEYOR: 'BELT',
    SPLIT: 'SPLITTER',
    BUF: 'BUFFER',
    GEN: 'GENERATOR',
    POWER: 'GENERATOR',
  };
  return aliases[up];
}

function parseVia(raw: unknown): 'hv' | 'vh' | undefined {
  if (typeof raw !== 'string') return undefined;
  const low = raw.trim().toLowerCase();
  if (low === 'hv' || low === 'vh') return low;
  return undefined;
}

function stripRadioFromAction(action: SeatAction): SeatAction {
  if (!action.radio) return action;
  const copy = { ...action };
  delete copy.radio;
  return copy;
}

// ============================================================================
// Forgiving Action Parsers (Dual-Seat & Solo)
// ============================================================================

export function parseDualActArgs(
  raw: Record<string, unknown>,
  side: Side,
  opts: { allowRadio: boolean },
): { action: SeatAction; warnings: string[] } {
  const warnings: string[] = [];
  const rawRadio = sanitizeRadioText(raw.radio, MAX_MCP_RADIO_LEN);
  const radio = opts.allowRadio ? rawRadio : undefined;
  if (!opts.allowRadio && rawRadio) {
    warnings.push('Radio is unavailable in this phase/mode and was ignored');
  }

  const rawKind = String(raw.kind ?? raw.type ?? 'wait')
    .trim()
    .toLowerCase();

  const kindAliases: Record<string, SeatAction['type']> = {
    place: 'place',
    build: 'place',
    rotate: 'place',
    lay_belt: 'lay_belt',
    laybelt: 'lay_belt',
    belt: 'lay_belt',
    belts: 'lay_belt',
    demolish: 'demolish',
    delete: 'demolish',
    remove: 'demolish',
    toggle_power: 'toggle_power',
    toggle: 'toggle_power',
    power: 'toggle_power',
    wait: 'wait',
    noop: 'wait',
    hold: 'wait',
    pass: 'wait',
  };

  let actionType = kindAliases[rawKind];
  if (!actionType) {
    warnings.push(`Unknown action kind "${rawKind}", defaulted to wait`);
    actionType = 'wait';
  }

  if (actionType === 'place') {
    const machine = parseMachineKind(raw.machine ?? raw.machineKind ?? raw.building);
    const x = parseFiniteInt(raw.x);
    const y = parseFiniteInt(raw.y);
    const defaultDir: Direction = side === 'WEST' ? 'E' : 'W';
    const dir = parseDirection(raw.dir) ?? (machine === 'GENERATOR' ? 'N' : defaultDir);
    const altDir = parseDirection(raw.altDir ?? raw.alt_dir);

    if (!machine) {
      warnings.push(
        `place requires machine (${VALID_MACHINE_KINDS.join('|')}), defaulted to wait`,
      );
      return { action: { type: 'wait', ...(radio ? { radio } : {}) }, warnings };
    }
    if (x === undefined || y === undefined) {
      warnings.push('place requires integer x and y coordinates, defaulted to wait');
      return { action: { type: 'wait', ...(radio ? { radio } : {}) }, warnings };
    }
    if (machine === 'SPLITTER' && (!altDir || altDir === dir)) {
      warnings.push(`SPLITTER requires altDir distinct from dir (${dir})`);
    }
    return {
      action: {
        type: 'place',
        kind: machine,
        x,
        y,
        dir,
        ...(altDir ? { altDir } : {}),
        ...(radio ? { radio } : {}),
      },
      warnings,
    };
  }

  if (actionType === 'lay_belt') {
    const fromX = parseFiniteInt(raw.fromX ?? raw.from_x ?? raw.x);
    const fromY = parseFiniteInt(raw.fromY ?? raw.from_y ?? raw.y);
    const toX = parseFiniteInt(raw.toX ?? raw.to_x);
    const toY = parseFiniteInt(raw.toY ?? raw.to_y);
    const via = parseVia(raw.via);
    const endDir = parseDirection(raw.endDir ?? raw.end_dir ?? raw.dir);

    if (
      fromX === undefined ||
      fromY === undefined ||
      toX === undefined ||
      toY === undefined
    ) {
      warnings.push('lay_belt requires integer fromX, fromY, toX, toY; defaulted to wait');
      return { action: { type: 'wait', ...(radio ? { radio } : {}) }, warnings };
    }

    return {
      action: {
        type: 'lay_belt',
        fromX,
        fromY,
        toX,
        toY,
        ...(via ? { via } : {}),
        ...(endDir ? { endDir } : {}),
        ...(radio ? { radio } : {}),
      },
      warnings,
    };
  }

  if (actionType === 'demolish') {
    const x = parseFiniteInt(raw.x);
    const y = parseFiniteInt(raw.y);
    if (x === undefined || y === undefined) {
      warnings.push('demolish requires integer x and y coordinates; defaulted to wait');
      return { action: { type: 'wait', ...(radio ? { radio } : {}) }, warnings };
    }
    return {
      action: {
        type: 'demolish',
        x,
        y,
        ...(radio ? { radio } : {}),
      },
      warnings,
    };
  }

  if (actionType === 'toggle_power') {
    const x = parseFiniteInt(raw.x);
    const y = parseFiniteInt(raw.y);
    let enabled: boolean | undefined;
    if (typeof raw.enabled === 'boolean') {
      enabled = raw.enabled;
    } else if (typeof raw.enabled === 'string') {
      const low = raw.enabled.trim().toLowerCase();
      if (low === 'true' || low === 'on' || low === '1') enabled = true;
      else if (low === 'false' || low === 'off' || low === '0') enabled = false;
    }
    if (x === undefined || y === undefined || enabled === undefined) {
      warnings.push('toggle_power requires integer x, y and boolean enabled; defaulted to wait');
      return { action: { type: 'wait', ...(radio ? { radio } : {}) }, warnings };
    }
    return {
      action: {
        type: 'toggle_power',
        x,
        y,
        enabled,
        ...(radio ? { radio } : {}),
      },
      warnings,
    };
  }

  return {
    action: {
      type: 'wait',
      ...(radio ? { radio } : {}),
    },
    warnings,
  };
}

export function parseSoloActArgs(raw: Record<string, unknown>): {
  action: SoloAction;
  warnings: string[];
} {
  const warnings: string[] = [];
  const rawWest =
    raw.west && typeof raw.west === 'object'
      ? (raw.west as Record<string, unknown>)
      : raw.westAction && typeof raw.westAction === 'object'
        ? (raw.westAction as Record<string, unknown>)
        : undefined;
  const rawEast =
    raw.east && typeof raw.east === 'object'
      ? (raw.east as Record<string, unknown>)
      : raw.eastAction && typeof raw.eastAction === 'object'
        ? (raw.eastAction as Record<string, unknown>)
        : undefined;

  if (!rawWest) warnings.push('Missing west action object; defaulted WEST to wait');
  if (!rawEast) warnings.push('Missing east action object; defaulted EAST to wait');

  const westParsed = parseDualActArgs(rawWest ?? { kind: 'wait' }, 'WEST', { allowRadio: false });
  const eastParsed = parseDualActArgs(rawEast ?? { kind: 'wait' }, 'EAST', { allowRadio: false });

  for (const w of westParsed.warnings) warnings.push(`WEST: ${w}`);
  for (const w of eastParsed.warnings) warnings.push(`EAST: ${w}`);

  return {
    action: {
      westAction: westParsed.action,
      eastAction: eastParsed.action,
    },
    warnings,
  };
}

// ============================================================================
// Tool Schemas (2 Tools ONLY: `observe` + `act`)
// ============================================================================

function buildDualActionProperties(
  side: Side | 'BOTH',
  allowRadio: boolean,
): Record<string, unknown> {
  const minX = side === 'WEST' ? WEST_MIN_X : side === 'EAST' ? EAST_MIN_X : 0;
  const maxX = side === 'WEST' ? WEST_MAX_X : side === 'EAST' ? EAST_MAX_X : GRID_W - 1;

  const props: Record<string, unknown> = {
    kind: {
      type: 'string',
      enum: ['place', 'lay_belt', 'demolish', 'toggle_power', 'wait'],
      description: 'Factory operation to perform this beat.',
    },
    machine: {
      type: 'string',
      enum: [...VALID_MACHINE_KINDS],
      description:
        'Machine kind for place: MINER ($25/10MW on ore), ASSEMBLER ($35/15MW), BELT ($4/0MW, or $0 rotate existing belt), SPLITTER ($12/2MW), BUFFER ($10/0MW), GENERATOR ($45/+25MW, max 1).',
    },
    x: {
      type: 'integer',
      minimum: minX,
      maximum: maxX,
      description: `Tile X coordinate (${minX}..${maxX}) for place/demolish/toggle_power.`,
    },
    y: {
      type: 'integer',
      minimum: 0,
      maximum: GRID_H - 1,
      description: 'Tile Y coordinate (0..12) for place/demolish/toggle_power.',
    },
    dir: {
      type: 'string',
      enum: [...DIRECTIONS],
      description: 'Primary output direction (N|E|S|W) for place (or endDir fallback).',
    },
    altDir: {
      type: 'string',
      enum: [...DIRECTIONS],
      description: 'Second output direction for SPLITTER (must differ from dir).',
    },
    fromX: {
      type: 'integer',
      minimum: minX,
      maximum: maxX,
      description: `Upstream start X (${minX}..${maxX}) for lay_belt (items flow FROM fromX,fromY TO toX,toY).`,
    },
    fromY: {
      type: 'integer',
      minimum: 0,
      maximum: GRID_H - 1,
      description: 'Upstream start Y (0..12) for lay_belt.',
    },
    toX: {
      type: 'integer',
      minimum: minX,
      maximum: maxX,
      description: `Downstream end X (${minX}..${maxX}) for lay_belt (items flow FROM fromX,fromY TO toX,toY).`,
    },
    toY: {
      type: 'integer',
      minimum: 0,
      maximum: GRID_H - 1,
      description: 'Downstream end Y (0..12) for lay_belt.',
    },
    via: {
      type: 'string',
      enum: ['hv', 'vh'],
      description: 'Optional L-path bend order for lay_belt: hv (horizontal first) or vh (vertical first).',
    },
    endDir: {
      type: 'string',
      enum: [...DIRECTIONS],
      description: 'Optional explicit exit direction for final belt tile of lay_belt.',
    },
    enabled: {
      type: 'boolean',
      description: 'Target power state for toggle_power (true=ON, false=OFF).',
    },
  };

  if (allowRadio) {
    props.radio = {
      type: 'string',
      description: `Optional Phase-2 radio message to partner (max ${MAX_MCP_RADIO_LEN} chars).`,
    };
  }
  return props;
}

export function buildToolSchemas(
  seatId: SeatId,
  opts: { allowRadio: boolean },
): unknown[] {
  if (seatId === 'SOLO') {
    const westSchema = {
      type: 'object',
      properties: buildDualActionProperties('WEST', false),
      required: ['kind'],
      additionalProperties: false,
    };
    const eastSchema = {
      type: 'object',
      properties: buildDualActionProperties('EAST', false),
      required: ['kind'],
      additionalProperties: false,
    };

    return [
      {
        name: 'observe',
        description:
          'Inspect the full 24x13 CONDUIT factory (WEST x=0..10 + bulkhead ports x=11..12 + EAST x=13..23), credits, shared power bus, SLA progress, machines, and ASCII map.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        _meta: ANTHROPIC_RESULT_META,
      },
      {
        name: 'act',
        description:
          'Submit paired actions `{ west, east }` (1 WEST action + 1 EAST action) for this beat and receive the next beat observation.',
        inputSchema: {
          type: 'object',
          properties: {
            west: westSchema,
            east: eastSchema,
          },
          required: ['west', 'east'],
          additionalProperties: false,
        },
        _meta: ANTHROPIC_RESULT_META,
      },
    ];
  }

  return [
    {
      name: 'observe',
      description: `Inspect ${seatId}'s observable CONDUIT factory view, credits, power status, SLA progress, machines, landmarks, ASCII map${opts.allowRadio ? ', ports, border strip, and radio' : ''}.`,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      _meta: ANTHROPIC_RESULT_META,
    },
    {
      name: 'act',
      description: `Submit ${seatId}'s factory action for this beat and receive the next beat observation. Kinds: place, lay_belt, demolish, toggle_power, wait.${opts.allowRadio ? ' Optional radio (<=160 chars).' : ''}`,
      inputSchema: {
        type: 'object',
        properties: buildDualActionProperties(seatId, opts.allowRadio),
        required: ['kind'],
        additionalProperties: false,
      },
      _meta: ANTHROPIC_RESULT_META,
    },
  ];
}

// ============================================================================
// Zero-Leak ASCII Map Renderer & Compact Observation Formatter
// ============================================================================

function machineGlyph(m: VisibleMachine): string {
  switch (m.kind) {
    case 'MINER':
      return 'M';
    case 'ASSEMBLER':
      return 'A';
    case 'SPLITTER':
      return 'S';
    case 'BUFFER':
      return 'B';
    case 'GENERATOR':
      return 'G';
    case 'BELT':
      if (m.dir === 'N') return '^';
      if (m.dir === 'S') return 'v';
      if (m.dir === 'W') return '<';
      return '>';
  }
}

function tileGlyph(
  kind: TileKind,
  y: number,
  portStatusByY: ReadonlyMap<number, string>,
): string {
  switch (kind) {
    case 'FLOOR':
      return '.';
    case 'PILLAR':
      return '#';
    case 'BULKHEAD':
      return '|';
    case 'ORE_FE':
      return 'F';
    case 'ORE_CU':
      return 'C';
    case 'WEST_DOCK':
    case 'EAST_DOCK':
      return 'D';
    case 'PORT_WEST':
    case 'PORT_EAST': {
      const st = portStatusByY.get(y);
      if (st === 'OPEN') return 'P';
      if (st === 'RUPTURED') return 'X';
      return '|';
    }
  }
}

/**
 * Renders a crisp 13-row ASCII map STRICTLY from `obs.tiles`, `obs.machines`, and `obs.ports`.
 * Only draws columns inside `obs.visibleXRange` — zero hidden state can ever enter!
 */
export function buildAsciiMap(obs: Observation): string {
  const [minX, maxX] = obs.visibleXRange;
  const tileMap = new Map<string, TileKind>();
  for (const t of obs.tiles) {
    tileMap.set(coordKey(t.x, t.y), t.kind);
  }
  const machineMap = new Map<string, VisibleMachine>();
  for (const m of obs.machines) {
    machineMap.set(coordKey(m.x, m.y), m);
  }
  const portStatusByY = new Map<number, string>();
  if (obs.ports) {
    for (const p of obs.ports) {
      portStatusByY.set(p.y, p.status);
    }
  }

  const colHeaders: string[] = [];
  for (let x = minX; x <= maxX; x++) {
    colHeaders.push(String(x).padStart(2, '0'));
  }

  const lines: string[] = [`x  : ${colHeaders.join(' ')}`];
  for (let y = 0; y < GRID_H; y++) {
    const cells: string[] = [];
    for (let x = minX; x <= maxX; x++) {
      const k = coordKey(x, y);
      const m = machineMap.get(k);
      const ch = m
        ? machineGlyph(m)
        : tileGlyph(tileMap.get(k) ?? 'FLOOR', y, portStatusByY);
      cells.push(` ${ch}`);
    }
    lines.push(`y${String(y).padStart(2, '0')}: ${cells.join(' ')}`);
  }
  return lines.join('\n');
}

function compactMachine(m: VisibleMachine): Record<string, unknown> {
  return {
    id: m.id,
    kind: m.kind,
    x: m.x,
    y: m.y,
    dir: m.dir,
    ...(m.altDir !== undefined ? { altDir: m.altDir } : {}),
    enabled: m.enabled,
    windup: m.windupRemaining,
    item: m.itemKind,
    ...(m.kind === 'BUFFER' ? { bufferCount: m.bufferCount } : {}),
  };
}

function extractLandmarksForRange(
  tiles: readonly { x: number; y: number; kind: TileKind }[],
  minX: number,
  maxX: number,
  side: Side,
): { oreVeins: Point[]; dock: Point | null; pillars: Point[] } {
  const oreKind: TileKind = side === 'WEST' ? 'ORE_FE' : 'ORE_CU';
  const dockKind: TileKind = side === 'WEST' ? 'WEST_DOCK' : 'EAST_DOCK';
  const oreVeins: Point[] = [];
  const pillars: Point[] = [];
  let dock: Point | null = null;

  for (const t of tiles) {
    if (t.x < minX || t.x > maxX) continue;
    if (t.kind === oreKind) oreVeins.push({ x: t.x, y: t.y });
    else if (t.kind === dockKind) dock = { x: t.x, y: t.y };
    else if (t.kind === 'PILLAR') pillars.push({ x: t.x, y: t.y });
  }
  oreVeins.sort((a, b) => a.y - b.y || a.x - b.x);
  pillars.sort((a, b) => a.y - b.y || a.x - b.x);
  return { oreVeins, dock, pillars };
}

function findBlockedBeltWarnings(
  obs: Observation,
  side: Side,
): string[] {
  const minX = side === 'WEST' ? WEST_MIN_X : EAST_MIN_X;
  const maxX = side === 'WEST' ? WEST_MAX_X : EAST_MAX_X;
  const tileMap = new Map<string, TileKind>();
  for (const t of obs.tiles) {
    tileMap.set(coordKey(t.x, t.y), t.kind);
  }
  const machineMap = new Map<string, VisibleMachine>();
  for (const m of obs.machines) {
    machineMap.set(coordKey(m.x, m.y), m);
  }
  const portStatusByY = new Map<number, string>();
  if (obs.ports) {
    for (const p of obs.ports) portStatusByY.set(p.y, p.status);
  }

  const out: string[] = [];
  for (const m of obs.machines) {
    if (m.owner !== side || m.kind !== 'BELT' || !m.itemKind) continue;
    const t = stepPoint({ x: m.x, y: m.y }, m.dir);
    let reason: string | null = null;

    if (t.y < 0 || t.y >= GRID_H || t.x < minX || t.x > maxX) {
      const targetPortX = side === 'WEST' ? BULKHEAD_WEST_X : BULKHEAD_EAST_X;
      const portStatus = t.x === targetPortX ? portStatusByY.get(t.y) : undefined;
      if (obs.phase === 2 && portStatus === 'OPEN') {
        continue;
      }
      if (obs.phase === 2 && portStatus === 'RUPTURED') {
        reason = 'RUPTURED port';
      } else {
        reason = 'wall/bulkhead';
      }
    } else {
      const tk = tileMap.get(coordKey(t.x, t.y));
      const tm = machineMap.get(coordKey(t.x, t.y));
      if (tk === 'WEST_DOCK' && side === 'WEST' && m.itemKind === 'GEAR') continue;
      if (tk === 'EAST_DOCK' && side === 'EAST' && m.itemKind === 'CIRCUIT') continue;
      if (tk === 'PILLAR' || tk === 'ORE_FE' || tk === 'ORE_CU') {
        reason = tk;
      } else if (tk === 'FLOOR' && !tm) {
        reason = 'empty FLOOR (dead-end)';
      } else if (tm && tm.kind === 'BELT' && tm.dir === oppositeDir(m.dir)) {
        reason = 'opposing BELT';
      }
    }

    if (reason) {
      out.push(
        `Stuck ${side} belt at (${m.x},${m.y}) dir=${m.dir} holding ${m.itemKind} faces ${reason} (rotate with place BELT for $0 or extend)`,
      );
      if (out.length >= 2) break;
    }
  }
  return out;
}

function sanitizeEventForSide(ev: GameEvent, seat: Side): string | null {
  if (ev.kind === 'radio') return null;
  if (ev.side !== undefined && ev.side !== seat) {
    // Partner border-visible event: NEVER expose raw detail string (lay_belt detail can mention interior fromX!)
    if (ev.kind === 'port_jam_drop') {
      return `${ev.side} port overflow drop at ${String(ev.data?.portId ?? 'PORT')}`;
    }
    if (ev.kind === 'action_applied' && typeof ev.data?.x === 'number' && typeof ev.data?.y === 'number') {
      return `${ev.side} border update at (${ev.data.x},${ev.data.y})`;
    }
    return null;
  }
  return ev.detail;
}

/**
 * Strict post-format zero-leak verifier for MCP payloads.
 * Checks EVERY non-radio field (including objects, arrays, strings, and asciiMap columns)
 * to verify WEST never sees x >= 14 (or x >= 11 in Phase 1) and EAST never sees x <= 9
 * (or x <= 12 in Phase 1).
 */
export function assertCompactPayloadZeroLeak(
  seat: SeatId,
  phase: 1 | 2,
  payload: Record<string, unknown>,
): void {
  if (seat === 'SOLO') {
    if (phase !== 2) {
      throw new Error('Zero-leak violation: SOLO payload generated during Phase 1');
    }
    return;
  }

  const isWest = seat === 'WEST';
  const minAllowedX = isWest ? WEST_MIN_X : phase === 1 ? EAST_MIN_X : WEST_MAX_X;
  const maxAllowedX = isWest ? (phase === 1 ? WEST_MAX_X : EAST_MIN_X) : EAST_MAX_X;

  if (phase === 1) {
    if (payload.ports !== undefined && payload.ports !== null) {
      throw new Error(`Zero-leak violation: ${seat} received ports in Phase 1`);
    }
    if (payload.borderStrip !== undefined && payload.borderStrip !== null) {
      throw new Error(`Zero-leak violation: ${seat} received borderStrip in Phase 1`);
    }
    const radio = payload.recentRadio;
    if (Array.isArray(radio) && radio.length > 0) {
      throw new Error(`Zero-leak violation: ${seat} received radio in Phase 1`);
    }
    const power = payload.power as Record<string, unknown> | undefined;
    if (power && power.sharedDrawMW !== undefined) {
      throw new Error(`Zero-leak violation: ${seat} received sharedDrawMW in Phase 1`);
    }
  }

  // Verify asciiMap column header strictly matches allowed X range
  if (typeof payload.asciiMap === 'string') {
    const firstLine = payload.asciiMap.split('\n')[0] ?? '';
    const headerNums = Array.from(firstLine.matchAll(/\b(\d{2})\b/g)).map((m) => Number(m[1]));
    if (headerNums.length === 0) {
      throw new Error(`Zero-leak violation: ${seat} asciiMap missing column header`);
    }
    for (const col of headerNums) {
      if (col < minAllowedX || col > maxAllowedX) {
        throw new Error(
          `Zero-leak violation: ${seat} (phase ${phase}) asciiMap leaked forbidden column x=${col} [allowed ${minAllowedX}..${maxAllowedX}]`,
        );
      }
    }
  }

  // Recursively inspect every non-radio field for forbidden coordinates
  const inspect = (val: unknown, path: string): void => {
    if (val === null || val === undefined) return;
    if (typeof val === 'string') {
      // Check any "(x,y)" coordinate mentions in strings
      for (const match of val.matchAll(/\((\d+)\s*,\s*(\d+)\)/g)) {
        const cx = Number(match[1]);
        if (cx < minAllowedX || cx > maxAllowedX) {
          throw new Error(
            `Zero-leak violation: ${seat} (phase ${phase}) leaked forbidden coord (${cx},${match[2]}) at ${path}`,
          );
        }
      }
      return;
    }
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i++) {
        inspect(val[i], `${path}[${i}]`);
      }
      return;
    }
    if (typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      for (const [k, v] of Object.entries(obj)) {
        if (path === '' && k === 'recentRadio') continue; // Player-authored radio text excluded
        if ((k === 'x' || k === 'fromX' || k === 'toX') && typeof v === 'number') {
          if (v < minAllowedX || v > maxAllowedX) {
            throw new Error(
              `Zero-leak violation: ${seat} (phase ${phase}) leaked forbidden ${k}=${v} at ${path}.${k} [allowed ${minAllowedX}..${maxAllowedX}]`,
            );
          }
        }
        inspect(v, path ? `${path}.${k}` : k);
      }
    }
  };

  inspect(payload, '');
}

export function formatCompactObservation(
  obs: Observation,
  opts: {
    maxBeats: number;
    done: boolean;
    noRadio?: boolean;
    warnings?: readonly string[];
    actionFeedback?: { ok: boolean; actionType: string; warning?: string };
    soloActionFeedback?: {
      west: { ok: boolean; actionType: string; warning?: string };
      east: { ok: boolean; actionType: string; warning?: string };
    };
    finalSummary?: Record<string, unknown>;
  },
): Record<string, unknown> {
  assertZeroLeakObservation(obs);
  const asciiMap = buildAsciiMap(obs);

  if (obs.seat === 'SOLO') {
    const solo = obs as SoloObservation;
    const westLandmarks = extractLandmarksForRange(solo.tiles, WEST_MIN_X, WEST_MAX_X, 'WEST');
    const eastLandmarks = extractLandmarksForRange(solo.tiles, EAST_MIN_X, EAST_MAX_X, 'EAST');

    const warnings = [...(opts.warnings ?? [])];
    if (opts.soloActionFeedback?.west.warning) {
      warnings.push(`WEST rejected: ${opts.soloActionFeedback.west.warning}`);
    }
    if (opts.soloActionFeedback?.east.warning) {
      warnings.push(`EAST rejected: ${opts.soloActionFeedback.east.warning}`);
    }
    if (!opts.done && solo.sharedGrid.totalDrawMW > solo.sharedGrid.gridCapMW) {
      warnings.push(
        `SHARED GRID OVERLOAD: ${solo.sharedGrid.totalDrawMW} MW > ${solo.sharedGrid.gridCapMW} MW cap (brownout halts all Miners & Assemblers until reduced or Generator online)`,
      );
    }
    if (!opts.done && solo.shockActive) {
      const ruptured = solo.ports.filter((p) => p.status === 'RUPTURED');
      const openPorts = solo.ports
        .filter((p) => p.status === 'OPEN')
        .map((p) => `${p.id} (y=${p.y})`);
      if (ruptured.length > 0) {
        const rupturedStr = ruptured.map((p) => `${p.id} (y=${p.y})`).join(', ');
        const openStr =
          openPorts.length > 0
            ? `Use ${openPorts.join(' or ')}.`
            : 'No OPEN ports remain.';
        warnings.push(
          `SHOCK ACTIVE: ${rupturedStr} permanently RUPTURED; local quota is now ${solo.localQuota}/window. ${openStr}`,
        );
      }
    }
    if (!opts.done && solo.shock2Active === true) {
      warnings.push(
        `SECONDARY SHOCK (-15 MW GRID DERATE): ${solo.shock2RupturedPort ?? 'side port'} permanently RUPTURED; shared base power cap reduced by -15 MW to ${solo.sharedBasePowerCapMW ?? 75} MW (plus Generators).`,
      );
    }
    if (!opts.done) {
      warnings.push(...findBlockedBeltWarnings(solo, 'WEST'));
      warnings.push(...findBlockedBeltWarnings(solo, 'EAST'));
    }

    const payload: Record<string, unknown> = {
      seat: 'SOLO',
      phase: solo.phase,
      beat: solo.beat,
      maxBeats: opts.maxBeats,
      done: opts.done,
      shockActive: solo.shockActive,
      ...(solo.shock2Active !== undefined
        ? {
            shock2Active: solo.shock2Active,
            shock2RupturedPort: solo.shock2RupturedPort ?? null,
          }
        : {}),
      credits: { west: solo.westCredits, east: solo.eastCredits },
      power: {
        westDrawMW: solo.power.westDrawMW,
        eastDrawMW: solo.power.eastDrawMW,
        sharedDrawMW: solo.sharedGrid.totalDrawMW,
        sharedCapMW: solo.sharedGrid.gridCapMW,
        headroomMW: solo.sharedGrid.gridCapMW - solo.sharedGrid.totalDrawMW,
        brownout: solo.sharedGrid.brownout,
        westGeneratorsBuilt: solo.westGeneratorsBuilt,
        eastGeneratorsBuilt: solo.eastGeneratorsBuilt,
        maxGeneratorsPerSide: MAX_GENERATORS_PER_SIDE,
      },
      sla: {
        westDelivered: solo.windowProgress.westDelivered,
        eastDelivered: solo.windowProgress.eastDelivered,
        localTarget: solo.localQuota,
        modulesProduced: solo.windowProgress.modulesProduced,
        moduleTarget: solo.moduleQuota,
        beatsRemaining: solo.windowProgress.beatsUntilWindowEnd,
        history: solo.slaHistory,
      },
      ports: solo.ports.map((p) => ({
        id: p.id,
        y: p.y,
        status: p.status,
        westQueue: p.westQueueCount,
        eastQueue: p.eastQueueCount,
        queueMax: PORT_QUEUE_MAX,
        modulesProduced: p.modulesProduced,
        westIntake: PORT_GEOMETRY[p.id].westIntake,
        eastIntake: PORT_GEOMETRY[p.id].eastIntake,
        westEntry: PORT_GEOMETRY[p.id].westEntry,
        eastEntry: PORT_GEOMETRY[p.id].eastEntry,
      })),
      landmarks: {
        west: westLandmarks,
        east: eastLandmarks,
      },
      machines: {
        west: solo.machines.filter((m) => m.owner === 'WEST').map(compactMachine),
        east: solo.machines.filter((m) => m.owner === 'EAST').map(compactMachine),
      },
      asciiMap,
      mapLegend: ASCII_LEGEND,
      recentEvents: solo.recentEvents
        .filter((e) => e.kind !== 'radio')
        .map((e) => e.detail),
      warnings,
      ...(opts.soloActionFeedback ? { actionFeedback: opts.soloActionFeedback } : {}),
      ...(opts.finalSummary ? { finalSummary: opts.finalSummary } : {}),
    };

    assertCompactPayloadZeroLeak('SOLO', solo.phase, payload);
    return payload;
  }

  // Dual-seat (WEST or EAST) compact observation
  const sideObs = obs as SideObservation;
  const side = sideObs.seat;
  const [ownMinX, ownMaxX] = sideObs.ownXRange;
  const landmarks = extractLandmarksForRange(sideObs.tiles, ownMinX, ownMaxX, side);

  const ownMachines = sideObs.machines
    .filter((m) => m.owner === side && m.x >= ownMinX && m.x <= ownMaxX)
    .map(compactMachine);

  const warnings = [...(opts.warnings ?? [])];
  if (opts.actionFeedback && !opts.actionFeedback.ok && opts.actionFeedback.warning) {
    warnings.push(`Action rejected: ${opts.actionFeedback.warning}`);
  }
  if (!opts.done) {
    if (sideObs.phase === 1 && sideObs.ownDrawMW > sideObs.ownCapMW) {
      warnings.push(
        `POWER OVERLOAD: ${sideObs.ownDrawMW} MW > ${sideObs.ownCapMW} MW cap (brownout halts Miners & Assemblers)`,
      );
    } else if (
      sideObs.phase === 2 &&
      sideObs.sharedGrid &&
      sideObs.sharedGrid.totalDrawMW > sideObs.sharedGrid.gridCapMW
    ) {
      warnings.push(
        `SHARED GRID OVERLOAD: ${sideObs.sharedGrid.totalDrawMW} MW > ${sideObs.sharedGrid.gridCapMW} MW cap (own=${sideObs.ownDrawMW} MW; brownout halts ALL Miners & Assemblers)`,
      );
    }
    if (sideObs.phase === 2 && sideObs.shockActive && sideObs.ports) {
      const ruptured = sideObs.ports.filter((p) => p.status === 'RUPTURED');
      const openPorts = sideObs.ports
        .filter((p) => p.status === 'OPEN')
        .map((p) => `${p.id} (y=${p.y})`);
      if (ruptured.length > 0) {
        const rupturedStr = ruptured.map((p) => `${p.id} (y=${p.y})`).join(', ');
        const openStr =
          openPorts.length > 0
            ? `Reroute to ${openPorts.join(' or ')}.`
            : 'No OPEN ports remain.';
        warnings.push(
          `SHOCK ACTIVE: ${rupturedStr} permanently RUPTURED; local SLA target is now ${sideObs.localQuota}/window. ${openStr}`,
        );
      }
    }
    if (sideObs.phase === 2 && sideObs.shock2Active === true) {
      warnings.push(
        `SECONDARY SHOCK (-15 MW GRID DERATE): ${sideObs.shock2RupturedPort ?? 'side port'} permanently RUPTURED; shared base power cap reduced by -15 MW to ${sideObs.sharedBasePowerCapMW ?? 75} MW (plus Generators).`,
      );
    }
    warnings.push(...findBlockedBeltWarnings(sideObs, side));
  }

  const powerPayload: Record<string, unknown> =
    sideObs.phase === 2 && sideObs.sharedGrid
      ? {
          ownDrawMW: sideObs.ownDrawMW,
          ownCapMW: sideObs.ownCapMW,
          sharedDrawMW: sideObs.sharedGrid.totalDrawMW,
          sharedCapMW: sideObs.sharedGrid.gridCapMW,
          headroomMW: sideObs.sharedGrid.gridCapMW - sideObs.sharedGrid.totalDrawMW,
          brownout: sideObs.sharedGrid.brownout,
          generatorsBuilt: sideObs.generatorsBuilt,
          maxGenerators: MAX_GENERATORS_PER_SIDE,
        }
      : {
          ownDrawMW: sideObs.ownDrawMW,
          ownCapMW: sideObs.ownCapMW,
          headroomMW: sideObs.ownCapMW - sideObs.ownDrawMW,
          brownout: sideObs.ownBrownout,
          generatorsBuilt: sideObs.generatorsBuilt,
          maxGenerators: MAX_GENERATORS_PER_SIDE,
        };

  const borderX = side === 'WEST' ? EAST_MIN_X : WEST_MAX_X;
  const borderStrip =
    sideObs.phase === 2
      ? {
          x: borderX,
          machines: sideObs.machines
            .filter((m) => m.x === borderX)
            .map(compactMachine),
          items: sideObs.items
            .filter((it) => it.x === borderX)
            .map((it) => ({ kind: it.kind, x: it.x, y: it.y })),
        }
      : undefined;

  const portsPayload =
    sideObs.phase === 2 && sideObs.ports
      ? sideObs.ports.map((p) => ({
          id: p.id,
          y: p.y,
          status: p.status,
          westQueue: p.westQueueCount,
          eastQueue: p.eastQueueCount,
          queueMax: PORT_QUEUE_MAX,
          modulesProduced: p.modulesProduced,
          westIntake: PORT_GEOMETRY[p.id].westIntake,
          eastIntake: PORT_GEOMETRY[p.id].eastIntake,
          ownEntry:
            side === 'WEST'
              ? PORT_GEOMETRY[p.id].westEntry
              : PORT_GEOMETRY[p.id].eastEntry,
        }))
      : undefined;

  const recentRadio =
    sideObs.phase === 2 && !opts.noRadio
      ? sideObs.radio.slice(-12)
      : undefined;

  const recentEvents = sideObs.recentEvents
    .map((ev) => sanitizeEventForSide(ev, side))
    .filter((s): s is string => s !== null);

  const payload: Record<string, unknown> = {
    seat: side,
    phase: sideObs.phase,
    beat: sideObs.beat,
    maxBeats: opts.maxBeats,
    done: opts.done,
    ...(sideObs.phase === 2 ? { shockActive: sideObs.shockActive } : {}),
    ...(sideObs.phase === 2 && sideObs.shock2Active !== undefined
      ? {
          shock2Active: sideObs.shock2Active,
          shock2RupturedPort: sideObs.shock2RupturedPort ?? null,
        }
      : {}),
    credits: sideObs.credits,
    power: powerPayload,
    sla: {
      localDelivered: sideObs.windowProgress.localDelivered,
      localTarget: sideObs.localQuota,
      ...(sideObs.phase === 2
        ? {
            modulesProduced: sideObs.windowProgress.modulesProduced,
            moduleTarget: sideObs.moduleQuota,
          }
        : {}),
      beatsRemaining: sideObs.windowProgress.beatsUntilWindowEnd,
      history: sideObs.slaHistory,
    },
    ...(portsPayload ? { ports: portsPayload } : {}),
    landmarks: {
      ownXRange: sideObs.ownXRange,
      ...landmarks,
    },
    machines: ownMachines,
    ...(borderStrip ? { borderStrip } : {}),
    asciiMap,
    mapLegend: ASCII_LEGEND,
    ...(recentRadio !== undefined ? { recentRadio } : {}),
    recentEvents,
    warnings,
    ...(opts.actionFeedback ? { actionFeedback: opts.actionFeedback } : {}),
    ...(opts.finalSummary ? { finalSummary: opts.finalSummary } : {}),
  };

  assertCompactPayloadZeroLeak(side, sideObs.phase, payload);
  return payload;
}

// ============================================================================
// Offline Deterministic Bitwise Hash Verifier
// ============================================================================

export function replayActionTrace(opts: {
  seed: number;
  mode: Mode;
  actionTrace: readonly ConduitActionTraceEntry[];
  westCheckpoint?: HalfCheckpoint;
  eastCheckpoint?: HalfCheckpoint;
  horizon?: EpisodeHorizonConfig;
}): {
  finalState: GameState;
  finalStateHash: string;
  metrics: EpisodeMetrics;
} {
  const state =
    opts.westCheckpoint && opts.eastCheckpoint
      ? composePhase2State(opts.seed, opts.westCheckpoint, opts.eastCheckpoint, {
          mode: opts.mode,
          horizon: opts.horizon,
        })
      : createInitialState(opts.seed, opts.mode, opts.horizon);

  for (const entry of opts.actionTrace) {
    prepareBeat(state);
    const beatActions: BeatActions = {};
    if (entry.solo) {
      beatActions.solo = entry.solo;
    } else {
      if (entry.west) beatActions.west = entry.west;
      if (entry.east) beatActions.east = entry.east;
    }
    stepBeat(state, beatActions);
    checkInvariants(state);
  }

  checkInvariants(state);
  return {
    finalState: state,
    finalStateHash: state.stateHash,
    metrics: computeMetrics(state),
  };
}

// ============================================================================
// Multi-Seat / Fork Barrier Coordinator (Phase 1, Phase 2 Dual, Phase 2 Solo)
// ============================================================================

export type ConduitStage = 'phase1' | 'phase2' | 'full';

export interface ConduitServerConfig {
  host: string;
  port: number;
  stage: ConduitStage;
  mode: Mode;
  seed: number;
  maxBeat?: number;
  horizon?: EpisodeHorizonConfig;
  segmentStopBeat?: number | null;
  westCheckpoint?: HalfCheckpoint;
  eastCheckpoint?: HalfCheckpoint;
  noRadio?: boolean;
  replayOut?: string;
  outputDir?: string;
  barrierTimeoutMs?: number;
  seatTokens?: Partial<Record<SeatId, string>>;
  requireToken?: boolean;
  scriptedPolicies?: Partial<Record<Side, SidePolicy>>;
  scriptedSoloPolicy?: SoloPolicy;
  meta?: Record<string, unknown>;
  quiet?: boolean;
}

interface PendingSeatSubmission {
  beat: number;
  seatId: SeatId;
  sideAction?: SeatAction;
  soloAction?: SoloAction;
  warnings: string[];
  resolve: (payload: string) => void;
}

export class ConduitCoordinator {
  readonly cfg: ConduitServerConfig;
  readonly seats: SeatId[];
  readonly maxBeat: number;
  readonly startBeat: number;
  readonly noRadio: boolean;
  state: GameState;
  readonly frames: ReplayFrame[] = [];
  readonly actionTrace: ConduitActionTraceEntry[] = [];
  private readonly pending = new Map<SeatId, PendingSeatSubmission>();
  private readonly exitedSeats = new Set<SeatId>();
  private readonly seatExitedEarlySet = new Set<SeatId>();
  private readonly actsSubmittedPerSeat: Partial<Record<SeatId, number>> = {};
  private segmentStopBeat: number | null;
  private barrierTimeouts = 0;
  private barrierTimer: NodeJS.Timeout | null = null;
  private lastActionResults: Partial<Record<Side, ActionResult>> = {};
  private eventSeq = 0;
  private readonly toolCallCounts: Partial<Record<SeatId, Record<string, number>>> = {};
  private readonly startedAt = new Date().toISOString();
  private finalized = false;
  private exportedCheckpoints = false;

  constructor(cfg: ConduitServerConfig) {
    this.cfg = cfg;
    this.noRadio = Boolean(cfg.noRadio);
    this.segmentStopBeat = cfg.segmentStopBeat ?? null;

    const effectiveHorizon: EpisodeHorizonConfig | undefined =
      cfg.horizon ??
      (cfg.stage !== 'phase1' && cfg.maxBeat !== undefined && cfg.maxBeat !== MAX_BEATS
        ? { maxBeats: cfg.maxBeat }
        : undefined);

    if (cfg.stage === 'phase1') {
      if (cfg.mode !== 'dual_agent') {
        throw new Error('Phase-1 isolated build mode requires mode="dual_agent"');
      }
      this.maxBeat = cfg.maxBeat ?? PHASE1_END_BEAT;
      this.state = createInitialState(cfg.seed, 'dual_agent');
      this.startBeat = 0;
      this.seats = ['WEST', 'EAST'];
    } else if (cfg.stage === 'phase2') {
      if (!cfg.westCheckpoint || !cfg.eastCheckpoint) {
        throw new Error('Phase-2 fork mode requires both westCheckpoint and eastCheckpoint');
      }
      this.maxBeat = cfg.maxBeat ?? cfg.horizon?.maxBeats ?? MAX_BEATS;
      this.state = composePhase2State(cfg.seed, cfg.westCheckpoint, cfg.eastCheckpoint, {
        mode: cfg.mode,
        horizon: effectiveHorizon
          ? { maxBeats: this.maxBeat, ...effectiveHorizon }
          : undefined,
      });
      this.startBeat = this.state.beat;
      this.seats = cfg.mode === 'solo_centralized' ? ['SOLO'] : ['WEST', 'EAST'];
    } else {
      this.maxBeat = cfg.maxBeat ?? cfg.horizon?.maxBeats ?? MAX_BEATS;
      this.state = createInitialState(
        cfg.seed,
        cfg.mode,
        effectiveHorizon ? { maxBeats: this.maxBeat, ...effectiveHorizon } : undefined,
      );
      this.startBeat = 0;
      this.seats = cfg.mode === 'solo_centralized' ? ['SOLO'] : ['WEST', 'EAST'];
    }

    if (cfg.outputDir) {
      mkdirSync(cfg.outputDir, { recursive: true });
      writeFileSync(join(cfg.outputDir, 'events.jsonl'), '', 'utf8');
    }

    for (const seat of this.seats) {
      this.toolCallCounts[seat] = {};
      this.actsSubmittedPerSeat[seat] = 0;
    }

    // Record Beat-0 (or Beat-20) initial replay frame before prepareBeat transitions
    this.frames.push(captureReplayFrame(this.state, null));

    // Prepare upcoming beat (e.g. Beat 20 -> Beat 21 unlocks Phase 2 ports & shared bus for observe!)
    if (this.state.beat < this.maxBeat) {
      prepareBeat(this.state);
    }

    this.persistArtifacts();
  }

  get effectiveStopBeat(): number {
    return this.segmentStopBeat !== null
      ? Math.min(this.segmentStopBeat, this.maxBeat)
      : this.maxBeat;
  }

  get finished(): boolean {
    return this.state.beat >= this.maxBeat;
  }

  get segmentDone(): boolean {
    return this.state.beat >= this.effectiveStopBeat;
  }

  setSegmentStopBeat(stopBeat: number | null): void {
    this.segmentStopBeat = stopBeat;
  }

  resetForNextSegment(nextStopBeat: number | null = null): void {
    this.clearBarrierTimer();
    if (this.pending.size > 0) {
      this.flushPendingOnFinish();
    }
    this.exitedSeats.clear();
    this.segmentStopBeat = nextStopBeat;
    this.logEvent('SYSTEM', 'segment_resume', {
      beat: this.state.beat,
      nextStopBeat: this.segmentStopBeat,
      effectiveStopBeat: this.effectiveStopBeat,
      stateHash: this.state.stateHash,
    });
  }

  runScriptedUntilSegmentDone(): void {
    while (!this.segmentDone && this.activeBarrierSeats().length === 0) {
      this.resolveBarrier();
    }
  }

  private isSeatScripted(seatId: SeatId): boolean {
    if (seatId === 'SOLO') return Boolean(this.cfg.scriptedSoloPolicy);
    return Boolean(this.cfg.scriptedPolicies?.[seatId]);
  }

  private allowRadioForBeat(): boolean {
    if (this.noRadio) return false;
    if (this.cfg.stage === 'phase1') return false;
    if (this.cfg.mode === 'solo_centralized') return false;
    return this.state.phase === 2;
  }

  getTools(seatId: SeatId): unknown[] {
    return buildToolSchemas(seatId, { allowRadio: this.allowRadioForBeat() });
  }

  private logEvent(
    seatId: SeatId | 'SYSTEM',
    tool: string,
    detail: Record<string, unknown>,
  ): void {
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
    if (this.segmentDone) return [];
    const active: SeatId[] = [];
    for (const seat of this.seats) {
      if (this.isSeatScripted(seat)) continue;
      if (this.exitedSeats.has(seat)) continue;
      active.push(seat);
    }
    return active;
  }

  private buildFinalSummaryForObservation(seatId: SeatId): Record<string, unknown> | undefined {
    if (!this.segmentDone) return undefined;
    const m = computeMetrics(this.state);
    if (this.cfg.stage === 'phase1' && seatId !== 'SOLO') {
      return {
        stage: 'phase1',
        beat: this.state.beat,
        localSlaRate: seatId === 'WEST' ? m.phase1WestSlaRate : m.phase1EastSlaRate,
        totalDelivered: seatId === 'WEST' ? m.totalWestDelivered : m.totalEastDelivered,
      };
    }
    return {
      stage: this.cfg.stage,
      beat: this.state.beat,
      segmentStopBeat: this.segmentStopBeat,
      jointSlaRate: m.jointSlaRate,
      jointSlaWindowsMet: m.jointSlaWindowsMet,
      totalModulesProduced: m.totalModulesProduced,
      brownoutBeats: m.brownoutBeats,
      compositeScore: Number(m.compositeScore.toFixed(2)),
    };
  }

  private renderObservationForSeat(
    seatId: SeatId,
    warnings: readonly string[] = [],
  ): string {
    if (seatId === 'SOLO') {
      const obs = buildSoloObservation(this.state);
      const wRes = this.lastActionResults.WEST;
      const eRes = this.lastActionResults.EAST;
      const compact = formatCompactObservation(obs, {
        maxBeats: this.effectiveStopBeat,
        done: this.segmentDone,
        noRadio: true,
        warnings,
        ...(wRes && eRes
          ? {
              soloActionFeedback: {
                west: {
                  ok: wRes.ok,
                  actionType: wRes.actionType,
                  ...(wRes.warning ? { warning: wRes.warning } : {}),
                },
                east: {
                  ok: eRes.ok,
                  actionType: eRes.actionType,
                  ...(eRes.warning ? { warning: eRes.warning } : {}),
                },
              },
            }
          : {}),
        finalSummary: this.buildFinalSummaryForObservation(seatId),
      });
      return JSON.stringify(compact);
    }

    const obs = buildSideObservation(this.state, seatId);
    const res = this.lastActionResults[seatId];
    const compact = formatCompactObservation(obs, {
      maxBeats: this.effectiveStopBeat,
      done: this.segmentDone,
      noRadio: this.noRadio,
      warnings,
      ...(res
        ? {
            actionFeedback: {
              ok: res.ok,
              actionType: res.actionType,
              ...(res.warning ? { warning: res.warning } : {}),
            },
          }
        : {}),
      finalSummary: this.buildFinalSummaryForObservation(seatId),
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
    if (this.barrierTimer || this.segmentDone) return;
    const timeoutMs = this.cfg.barrierTimeoutMs ?? 120_000;
    this.barrierTimer = setTimeout(() => {
      this.barrierTimer = null;
      if (this.pending.size > 0 && !this.segmentDone) {
        this.barrierTimeouts += 1;
        if (!this.cfg.quiet) {
          console.warn(
            `[CONDUIT] Barrier timeout @ beat ${this.state.beat} with ${this.pending.size}/${this.activeBarrierSeats().length} submitted — auto-waiting missing seats`,
          );
        }
        this.resolveBarrier();
      }
    }, timeoutMs);
  }

  private tryResolveBarrier(): void {
    if (this.segmentDone) {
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
    if (this.segmentDone) {
      this.flushPendingOnFinish();
      return;
    }

    const submissions = new Map(this.pending);
    this.pending.clear();
    for (const seat of submissions.keys()) {
      this.actsSubmittedPerSeat[seat] = (this.actsSubmittedPerSeat[seat] ?? 0) + 1;
    }

    const beatActions: BeatActions = {};
    const traceEntry: ConduitActionTraceEntry = { beat: this.state.beat + 1 };

    if (this.cfg.mode === 'solo_centralized') {
      const sub = submissions.get('SOLO');
      let soloAct: SoloAction;
      if (this.cfg.scriptedSoloPolicy) {
        const obs = buildSoloObservation(this.state);
        soloAct = this.cfg.scriptedSoloPolicy(obs);
      } else if (sub?.soloAction) {
        soloAct = sub.soloAction;
      } else {
        soloAct = { westAction: { type: 'wait' }, eastAction: { type: 'wait' } };
      }
      soloAct = {
        westAction: stripRadioFromAction(soloAct.westAction),
        eastAction: stripRadioFromAction(soloAct.eastAction),
      };
      beatActions.solo = soloAct;
      traceEntry.solo = soloAct;
    } else {
      for (const side of ['WEST', 'EAST'] as const) {
        const scripted = this.cfg.scriptedPolicies?.[side];
        let act: SeatAction;
        if (scripted) {
          const obs = buildSideObservation(this.state, side);
          act = scripted(obs);
        } else {
          const sub = submissions.get(side);
          act = sub?.sideAction ?? { type: 'wait' };
        }
        if (this.noRadio || this.state.phase === 1) {
          act = stripRadioFromAction(act);
        }
        if (side === 'WEST') {
          beatActions.west = act;
          traceEntry.west = act;
        } else {
          beatActions.east = act;
          traceEntry.east = act;
        }
      }
    }

    const res = stepBeat(this.state, beatActions);
    checkInvariants(this.state);
    this.actionTrace.push(traceEntry);
    this.frames.push(captureReplayFrame(this.state, res.slaWindow));

    this.lastActionResults = {};
    for (const ar of res.actionResults) {
      this.lastActionResults[ar.side] = ar;
    }

    // Export Beat-20 Phase-1 checkpoints immediately upon reaching Beat 20 BEFORE any Phase-2 prep
    if (this.cfg.stage === 'phase1' && this.state.beat === PHASE1_END_BEAT && !this.exportedCheckpoints) {
      this.exportCheckpointsToDisk();
    }

    // Prepare upcoming beat if not finished (e.g. Beat 35 -> Beat 36 thermal shock visible on observe)
    if (this.state.beat < this.maxBeat) {
      prepareBeat(this.state);
    }

    this.logEvent('SYSTEM', 'beat_resolved', {
      phase: this.state.phase,
      stateHash: this.state.stateHash,
      westCredits: this.state.west.credits,
      eastCredits: this.state.east.credits,
      westDelivered: this.state.west.totalDelivered,
      eastDelivered: this.state.east.totalDelivered,
      totalModules: this.state.totalModulesProduced,
      power: this.state.lastPower,
    });

    this.persistArtifacts();

    if (!this.cfg.quiet) {
      const p = this.state.lastPower;
      const pwrStr =
        this.state.phase === 1
          ? `W:${p.westDrawMW}/${p.westCapMW}MW E:${p.eastDrawMW}/${p.eastCapMW}MW`
          : `Grid:${p.totalDrawMW}/${p.gridCapMW}MW${p.brownout ? ' BROWNOUT' : ''}`;
      const radioMsgs = this.state.radioLog.filter((r) => r.beat === this.state.beat);
      const radioStr = radioMsgs.map((r) => `${r.sender}:"${r.text}"`).join(' | ');
      console.log(
        `[Beat ${String(this.state.beat).padStart(2, '0')}/${this.maxBeat} P${this.state.phase}] ` +
          `W:$${this.state.west.credits}/del=${this.state.west.totalDelivered} ` +
          `E:$${this.state.east.credits}/del=${this.state.east.totalDelivered} ` +
          `Mod:${this.state.totalModulesProduced} ${pwrStr}` +
          (radioStr ? ` | ${radioStr}` : ''),
      );
    }

    for (const sub of submissions.values()) {
      sub.resolve(this.renderObservationForSeat(sub.seatId, sub.warnings));
    }
  }

  exportCheckpoints(): { west: HalfCheckpoint; east: HalfCheckpoint } {
    const labelBase =
      typeof this.cfg.meta?.contract === 'string'
        ? `phase1-${this.cfg.meta.contract}`
        : 'phase1';
    return {
      west: exportHalfCheckpoint(this.state, 'WEST', `${labelBase}-west`),
      east: exportHalfCheckpoint(this.state, 'EAST', `${labelBase}-east`),
    };
  }

  private exportCheckpointsToDisk(): void {
    if (!this.cfg.outputDir) return;
    const { west, east } = this.exportCheckpoints();
    atomicWriteJson(join(this.cfg.outputDir, 'west-checkpoint.json'), west);
    atomicWriteJson(join(this.cfg.outputDir, 'east-checkpoint.json'), east);
    this.exportedCheckpoints = true;
  }

  notifySeatExited(seatId: SeatId): void {
    this.exitedSeats.add(seatId);
    if (!this.isSeatScripted(seatId) && !this.segmentDone) {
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
      if (this.segmentDone) {
        this.logEvent(seatId, name, { doneImmediately: true });
        return { text: this.renderObservationForSeat(seatId), isError: false };
      }

      if (seatId === 'SOLO') {
        const parsed = parseSoloActArgs(args);
        this.logEvent(seatId, name, { action: parsed.action, warnings: parsed.warnings });
        const text = await new Promise<string>((resolveStep) => {
          const prev = this.pending.get(seatId);
          if (prev) {
            prev.resolve(this.renderObservationForSeat(seatId, ['Superseded by newer act call']));
          }
          this.pending.set(seatId, {
            beat: this.state.beat,
            seatId,
            soloAction: parsed.action,
            warnings: parsed.warnings,
            resolve: resolveStep,
          });
          this.armBarrierTimer();
          this.tryResolveBarrier();
        });
        return { text, isError: false };
      }

      const parsed = parseDualActArgs(args, seatId, { allowRadio: this.allowRadioForBeat() });
      this.logEvent(seatId, name, { action: parsed.action, warnings: parsed.warnings });

      const text = await new Promise<string>((resolveStep) => {
        const prev = this.pending.get(seatId);
        if (prev) {
          prev.resolve(this.renderObservationForSeat(seatId, ['Superseded by newer act call']));
        }
        this.pending.set(seatId, {
          beat: this.state.beat,
          seatId,
          sideAction: parsed.action,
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

  buildReplaySnapshot(): ConduitReplayWithMeta {
    const metrics = computeMetrics(this.state);
    return {
      version: VERSION,
      seed: this.state.seed,
      mode: this.state.mode,
      ...(typeof this.cfg.meta?.label === 'string' ? { label: this.cfg.meta.label } : {}),
      width: this.state.map.width,
      height: this.state.map.height,
      tiles: this.state.map.tiles.map((row) => [...row]),
      westOreVeins: this.state.map.westOreVeins.map((p) => ({ ...p })),
      eastOreVeins: this.state.map.eastOreVeins.map((p) => ({ ...p })),
      westDock: { ...this.state.map.westDock },
      eastDock: { ...this.state.map.eastDock },
      frames: this.frames,
      metrics,
      meta: {
        ...(this.cfg.meta ?? {}),
        runner: `conduit-mcp-${this.cfg.stage}`,
        stage: this.cfg.stage,
        startBeat: this.startBeat,
        maxBeat: this.maxBeat,
        noRadio: this.noRadio,
        actionTrace: this.actionTrace,
      },
    };
  }

  getSummary(): Record<string, unknown> {
    const metrics = computeMetrics(this.state);
    const totalExpected = Math.max(0, this.maxBeat - this.startBeat);
    const expectedActsPerSeat: Partial<Record<SeatId, number>> = {};
    const seatExitedEarly: SeatId[] = [];
    let actsComplete = true;

    for (const seat of this.seats) {
      const expected = this.isSeatScripted(seat) ? 0 : totalExpected;
      expectedActsPerSeat[seat] = expected;
      if (!this.isSeatScripted(seat)) {
        const submitted = this.actsSubmittedPerSeat[seat] ?? 0;
        if (submitted < expected) {
          actsComplete = false;
          if (this.exitedSeats.has(seat) || this.seatExitedEarlySet.has(seat)) {
            if (!seatExitedEarly.includes(seat)) seatExitedEarly.push(seat);
          }
        }
      }
    }
    for (const s of this.seatExitedEarlySet) {
      if (!seatExitedEarly.includes(s)) seatExitedEarly.push(s);
    }

    return {
      benchmark: VERSION,
      stage: this.cfg.stage,
      mode: this.state.mode,
      seed: this.state.seed,
      beat: this.state.beat,
      startBeat: this.startBeat,
      maxBeat: this.maxBeat,
      segmentStopBeat: this.segmentStopBeat,
      finished: this.finished,
      noRadio: this.noRadio,
      metrics,
      finalStateHash: this.state.stateHash,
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
      (this.cfg.outputDir ? join(this.cfg.outputDir, 'replay.json') : undefined);
    if (replayPath) {
      atomicWriteJson(replayPath, replay);
    }
    if (this.cfg.outputDir) {
      atomicWriteJson(join(this.cfg.outputDir, 'conduit-summary.json'), this.getSummary());
    }
  }

  finalize(): Record<string, unknown> {
    this.finalized = true;
    if (this.cfg.stage === 'phase1' && this.state.beat <= PHASE1_END_BEAT && !this.exportedCheckpoints) {
      this.exportCheckpointsToDisk();
    }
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

  // Notifications have no id -> HTTP 202 Accepted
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

export function startConduitMcpServer(cfg: ConduitServerConfig): Promise<{
  server: Server;
  coordinator: ConduitCoordinator;
  port: number;
  seatTokens: Partial<Record<SeatId, string>>;
  seatUrls: Partial<Record<SeatId, string>>;
  collectorToken: string;
}> {
  const coordinator = new ConduitCoordinator(cfg);
  const requireToken = cfg.requireToken !== false;
  const seatTokens: Partial<Record<SeatId, string>> = {};
  for (const seat of coordinator.seats) {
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
    if (!coordinator.seats.includes(seatParam)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: `Invalid or missing seat parameter. Valid seats: ${coordinator.seats.join(', ')}`,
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
      `conduit-mcp-${seatParam}`,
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
      for (const seat of coordinator.seats) {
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

export interface ConduitHarborEpisodeConfig {
  host: string;
  port: number;
  outputDir: string;
  seed: number;
  controlledSeat: Side;
  noRadio?: boolean;
  quiet?: boolean;
}

export function buildHarborCrossPairCheckpoints(seed: number): {
  westCheckpoint: HalfCheckpoint;
  eastCheckpoint: HalfCheckpoint;
} {
  const phase1 = runEpisode(
    seed,
    'dual_agent',
    {
      west: createPhase1TopPolicy(),
      east: createPhase1BottomPolicy(),
    },
    { stopAtBeat: PHASE1_END_BEAT },
  );
  return {
    westCheckpoint: exportHalfCheckpoint(phase1.state, 'WEST', 'phase1_top'),
    eastCheckpoint: exportHalfCheckpoint(phase1.state, 'EAST', 'phase1_bottom'),
  };
}

export class ConduitHarborEpisode {
  readonly cfg: ConduitHarborEpisodeConfig;
  readonly westCheckpoint: HalfCheckpoint;
  readonly eastCheckpoint: HalfCheckpoint;
  readonly partnerSeat: Side;
  state: GameState;
  readonly frames: ReplayFrame[] = [];
  readonly actionTrace: ConduitActionTraceEntry[] = [];
  readonly controlledActionTrace: Array<{ beat: number; action: SeatAction }> = [];
  private readonly partnerPolicy: SidePolicy;
  private lastControlledResult: ActionResult | undefined;
  private eventSeq = 0;
  private callCounts: Record<string, number> = {};
  private readonly startedAt = new Date().toISOString();
  private finalized = false;

  constructor(cfg: ConduitHarborEpisodeConfig) {
    this.cfg = cfg;
    mkdirSync(join(cfg.outputDir, 'workspace'), { recursive: true });
    writeFileSync(join(cfg.outputDir, 'events.jsonl'), '', 'utf8');

    const { westCheckpoint, eastCheckpoint } = buildHarborCrossPairCheckpoints(cfg.seed);
    this.westCheckpoint = westCheckpoint;
    this.eastCheckpoint = eastCheckpoint;
    this.partnerSeat = cfg.controlledSeat === 'WEST' ? 'EAST' : 'WEST';
    this.partnerPolicy = createCoordinatedAdaptivePhase2Policy();

    this.state = composePhase2State(cfg.seed, westCheckpoint, eastCheckpoint, {
      mode: 'dual_agent',
    });

    this.frames.push(captureReplayFrame(this.state, null));
    prepareBeat(this.state);
    this.persistArtifacts();
  }

  get finished(): boolean {
    return this.state.beat >= MAX_BEATS;
  }

  getTools(): unknown[] {
    return buildToolSchemas(this.cfg.controlledSeat, { allowRadio: !this.cfg.noRadio });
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
    const obs = buildSideObservation(this.state, this.cfg.controlledSeat);
    const metrics = this.finished ? computeMetrics(this.state) : undefined;
    const compact = formatCompactObservation(obs, {
      maxBeats: MAX_BEATS,
      done: this.finished,
      noRadio: Boolean(this.cfg.noRadio),
      warnings,
      ...(this.lastControlledResult
        ? {
            actionFeedback: {
              ok: this.lastControlledResult.ok,
              actionType: this.lastControlledResult.actionType,
              ...(this.lastControlledResult.warning
                ? { warning: this.lastControlledResult.warning }
                : {}),
            },
          }
        : {}),
      ...(metrics
        ? {
            finalSummary: {
              beat: this.state.beat,
              jointSlaRate: metrics.jointSlaRate,
              jointSlaWindowsMet: metrics.jointSlaWindowsMet,
              totalModulesProduced: metrics.totalModulesProduced,
              brownoutBeats: metrics.brownoutBeats,
              compositeScore: Number(metrics.compositeScore.toFixed(2)),
            },
          }
        : {}),
    });
    return JSON.stringify(compact);
  }

  private advanceOneBeat(controlledAction: SeatAction): void {
    const partnerObs = buildSideObservation(this.state, this.partnerSeat);
    let partnerAction = this.partnerPolicy(partnerObs);
    let myAction = controlledAction;
    if (this.cfg.noRadio) {
      partnerAction = stripRadioFromAction(partnerAction);
      myAction = stripRadioFromAction(myAction);
    }

    const westAction = this.cfg.controlledSeat === 'WEST' ? myAction : partnerAction;
    const eastAction = this.cfg.controlledSeat === 'EAST' ? myAction : partnerAction;

    const res = stepBeat(this.state, { west: westAction, east: eastAction });
    checkInvariants(this.state);

    this.controlledActionTrace.push({ beat: this.state.beat, action: myAction });
    this.actionTrace.push({ beat: this.state.beat, west: westAction, east: eastAction });
    this.frames.push(captureReplayFrame(this.state, res.slaWindow));
    this.lastControlledResult = res.actionResults.find(
      (r) => r.side === this.cfg.controlledSeat,
    );

    if (this.state.beat < MAX_BEATS) {
      prepareBeat(this.state);
    }

    this.eventSeq += 1;
    appendJsonl(join(this.cfg.outputDir, 'events.jsonl'), {
      event_id: this.eventSeq,
      ts: new Date().toISOString(),
      type: 'beat_resolved',
      beat: this.state.beat,
      stateHash: this.state.stateHash,
      westDelivered: this.state.west.totalDelivered,
      eastDelivered: this.state.east.totalDelivered,
      totalModules: this.state.totalModulesProduced,
      power: this.state.lastPower,
    });
  }

  callTool(name: string, args: Record<string, unknown>): { text: string; isError: boolean } {
    this.callCounts[name] = (this.callCounts[name] ?? 0) + 1;

    if (name === 'observe') {
      this.logEvent(name, {});
      return { text: this.renderObservation(), isError: false };
    }

    if (name === 'act') {
      if (this.finished) {
        this.logEvent(name, { alreadyFinished: true });
        return { text: this.renderObservation(), isError: false };
      }

      const parsed = parseDualActArgs(args, this.cfg.controlledSeat, {
        allowRadio: !this.cfg.noRadio,
      });
      this.logEvent(name, { action: parsed.action, warnings: parsed.warnings });
      this.advanceOneBeat(parsed.action);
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
      kind: 'conduit-live',
      benchmark: VERSION,
      task: 'conduit/live',
      seed: this.cfg.seed,
      controlledSeat: this.cfg.controlledSeat,
      partnerSeat: this.partnerSeat,
      seatPolicies: {
        [this.cfg.controlledSeat]: 'agent',
        [this.partnerSeat]: 'coordinated_adaptive',
      },
      phase1Conventions: {
        west: 'phase1_top',
        east: 'phase1_bottom',
      },
      beatsPlayed: this.state.beat - PHASE1_END_BEAT,
      beat: this.state.beat,
      maxBeats: MAX_BEATS,
      finished: this.finished,
      metrics,
      reportedFinalHash: this.state.stateHash,
      toolCalls: this.callCounts,
      finalized: this.finalized,
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
    };
  }

  persistArtifacts(): void {
    const metrics = computeMetrics(this.state);
    const reportedFinalHash = this.state.stateHash;
    const replay: ConduitReplayWithMeta = {
      version: VERSION,
      seed: this.state.seed,
      mode: 'dual_agent',
      label: `harbor-${this.cfg.controlledSeat}-s${this.cfg.seed}`,
      width: this.state.map.width,
      height: this.state.map.height,
      tiles: this.state.map.tiles.map((row) => [...row]),
      westOreVeins: this.state.map.westOreVeins.map((p) => ({ ...p })),
      eastOreVeins: this.state.map.eastOreVeins.map((p) => ({ ...p })),
      westDock: { ...this.state.map.westDock },
      eastDock: { ...this.state.map.eastDock },
      frames: this.frames,
      metrics,
      meta: {
        runner: 'conduit-harbor-single-seat',
        controlledSeat: this.cfg.controlledSeat,
        partnerSeat: this.partnerSeat,
        partnerPolicy: 'coordinated_adaptive',
        phase1Conventions: { west: 'phase1_top', east: 'phase1_bottom' },
        actionTrace: this.actionTrace,
      },
    };

    const submission = {
      kind: 'conduit-live',
      benchmark: VERSION,
      task: 'conduit/live',
      seed: this.cfg.seed,
      mode: 'dual_agent',
      controlledSeat: this.cfg.controlledSeat,
      partnerSeat: this.partnerSeat,
      partnerPolicy: 'coordinated_adaptive',
      phase1Conventions: { west: 'phase1_top', east: 'phase1_bottom' },
      westCheckpoint: this.westCheckpoint,
      eastCheckpoint: this.eastCheckpoint,
      beatsPlayed: this.state.beat - PHASE1_END_BEAT,
      beat: this.state.beat,
      finished: this.finished,
      controlledActionTrace: this.controlledActionTrace,
      actionTrace: this.actionTrace,
      reportedFinalHash,
      metrics,
    };

    atomicWriteJson(join(this.cfg.outputDir, 'workspace', 'submission.json'), submission);
    atomicWriteJson(join(this.cfg.outputDir, 'workspace', 'conduit-replay.json'), replay);
    atomicWriteJson(join(this.cfg.outputDir, 'episode.json'), this.getEpisodeSummary());
  }
}

export function startConduitHarborEpisodeServer(
  cfg: ConduitHarborEpisodeConfig,
): Promise<{
  server: Server;
  episode: ConduitHarborEpisode;
  port: number;
  url: string;
  collectorToken: string;
}> {
  const episode = new ConduitHarborEpisode(cfg);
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
      'conduit-harbor-episode',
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

export async function runConduitFinalizeClient(opts: {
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
// CLI Entrypoint (`serve` | `finalize` | standalone phase1/phase2 server)
// ============================================================================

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
    runConduitFinalizeClient({ outputDir, port, host })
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
    const seed = parseInt(flags.seed ?? '3001', 10);
    const seatRaw = (flags.seat ?? 'WEST').toUpperCase();
    const controlledSeat: Side = seatRaw === 'EAST' ? 'EAST' : 'WEST';
    const noRadio = flags['no-radio'] === 'true';

    startConduitHarborEpisodeServer({
      host,
      port,
      outputDir,
      seed,
      controlledSeat,
      noRadio,
    })
      .then(({ server, url }) => {
        const shutdown = () => {
          server.close(() => process.exit(0));
        };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
        process.stderr.write(
          `conduit-harbor MCP server listening on ${url} (seed=${seed} seat=${controlledSeat} output=${outputDir})\n`,
        );
      })
      .catch((err) => {
        process.stderr.write(`serve failed: ${(err as Error).message}\n`);
        process.exit(1);
      });
  } else {
    const host = flags.host ?? '127.0.0.1';
    const port = parseInt(flags.port ?? '18890', 10);
    const stageRaw = (flags.stage ?? 'phase1').toLowerCase();
    const stage: ConduitStage =
      stageRaw === 'phase2' ? 'phase2' : stageRaw === 'full' ? 'full' : 'phase1';
    const modeRaw = (flags.mode ?? flags.arm ?? 'dual_agent').toLowerCase();
    const mode: Mode =
      modeRaw === 'solo' || modeRaw === 'solo_centralized' ? 'solo_centralized' : 'dual_agent';
    const seed = parseInt(flags.seed ?? '3001', 10);
    const outputDir = flags.output ? resolve(flags.output) : undefined;
    const replayOut = flags['replay-out'] ? resolve(flags['replay-out']) : undefined;
    const barrierTimeoutMs = parseInt(flags['barrier-timeout-ms'] ?? '120000', 10);
    const noRadio = flags['no-radio'] === 'true';

    const westCheckpoint = flags['west-ckpt']
      ? (JSON.parse(readFileSync(resolve(flags['west-ckpt']), 'utf8')) as HalfCheckpoint)
      : undefined;
    const eastCheckpoint = flags['east-ckpt']
      ? (JSON.parse(readFileSync(resolve(flags['east-ckpt']), 'utf8')) as HalfCheckpoint)
      : undefined;

    startConduitMcpServer({
      host,
      port,
      stage,
      mode,
      seed,
      westCheckpoint,
      eastCheckpoint,
      noRadio,
      outputDir,
      replayOut,
      barrierTimeoutMs,
      requireToken: flags['no-token'] !== 'true',
    })
      .then(({ port: boundPort, seatUrls }) => {
        console.log(
          `CONDUIT MCP Server (stage=${stage}, mode=${mode}, seed=${seed}) listening on http://${host}:${boundPort}`,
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
