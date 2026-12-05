#!/usr/bin/env node
/**
 * Banner Run CTF — Zero-Dependency MCP Server (`mcp-server.ts`)
 *
 * Supports BOTH:
 *  1. MCP Streamable HTTP (`stateless_http`, `json_response`) + Collector `/finalize`
 *     matching the `puzzle-bench` architecture:
 *       node packages/ctf-eval/src/mcp-server.ts serve \
 *         [--host 0.0.0.0] [--port 8765] [--output /episode] \
 *         [--mode all|arena|live] [--opponent adaptive_tactician] \
 *         [--seed 404] [--map broken_river] [--beats 30] [--team-size 4]
 *  2. Collector finalize CLI:
 *       node packages/ctf-eval/src/mcp-server.ts finalize [--output /episode] [--port 8765]
 *  3. Local Stdio JSON-RPC 2.0 mode:
 *       node packages/ctf-eval/src/mcp-server.ts --stdio [--output ...] [--mode all|arena|live] ...
 *       node packages/ctf-eval/src/mcp-server.ts stdio [--output ...] [--mode all|arena|live] ...
 *
 * Runs directly on Node 22+ with zero external npm dependencies.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  BEAT,
  DEFAULT_MAX_CODE_CHARS,
  DEFAULT_MAX_OPS_PER_BEAT,
  DEFAULT_TEAM_KITS,
  DEFAULT_TEAM_KITS_3V3,
  DEFAULT_TEAM_KITS_4V4,
  DEPTH,
  KITS,
  KIT_IDS,
  MAP_FAMILIES,
  MAX_MEMORY_CHARS,
  MAX_RADIO_CHARS,
  PURE_DEMO_CAP,
  PURE_DEMO_REGEN_BEATS,
  PURE_KIT_SPEC,
  PURE_PLANK_CAP,
  PURE_PLANK_REGEN_BEATS,
  TEAM_NAMES,
  WIDTH,
  assertZeroLeakObservation,
  assertZeroLeakTeamObservation,
  checkInvariants,
  compileTeamBot,
  computeFlagProgressTiebreak,
  computeSeatVisibility,
  createMatch,
  fnv1a64Hex,
  homePosition,
  isOnOwnHalf,
  manhattan,
  observeSeat,
  observeTeam,
  pedestalsForFamily,
  runMatch,
  sameCommand,
  screenBotCode,
  setTeamMemory,
  stateHash,
  stepBeat,
  tileIndex,
  type CompiledTeamBot,
  type KitId,
  type MapFamily,
  type MatchConfig,
  type MatchState,
  type ObservedFlag,
  type ObservedPlayer,
  type ReplayFrame,
  type ReplayRecord,
  type ResolvedMatchConfig,
  type SeatCommand,
  type SeatDecision,
  type SeatObservation,
  type TeamId,
  type TeamObservation,
  type TeamSize,
  type Tile,
  type TileDiff,
  type VerbTelemetry,
} from '../../ctf-engine/src/index.ts';
import { BASELINES, BASELINE_BY_ID, type BaselineId } from './baselines.ts';

// ============================================================================
// Constants & Types
// ============================================================================

export type ServerMode = 'all' | 'arena' | 'live';

export const CTF_TOOL_NAMES = [
  'ctf_read_rules',
  'ctf_list_baselines',
  'ctf_check_bot',
  'ctf_run_match',
  'ctf_eval_ladder',
  'ctf_watch_replay',
  'ctf_submit_bot',
  'ctf_live_start',
  'ctf_live_observe',
  'ctf_live_step',
] as const;

export type CtfToolName = (typeof CTF_TOOL_NAMES)[number];

export const RULE_TOPICS = ['overview', 'pure_rules', 'v2_kits', 'bot_api', 'maps'] as const;
export type RuleTopic = (typeof RULE_TOPICS)[number];

const RESULT_SIZE_META = { 'anthropic/maxResultSizeChars': 500_000 } as const;
const MAX_HTTP_BODY_BYTES = 2 * 1024 * 1024; // 2 MB
const PUBLIC_DEV_SEED_MAX = 999; // Seeds < 1000 are public dev; >= 5000 are private eval

export interface McpToolDefinition {
  name: CtfToolName;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta: { 'anthropic/maxResultSizeChars': number };
}

export interface ToolCallResult {
  ok: boolean;
  tool: CtfToolName;
  data?: unknown;
  error?: string;
}

export interface CtfRuntimeOptions {
  outputDir?: string;
  workspaceDir?: string;
  mode?: ServerMode;
  opponent?: string;
  seed?: number;
  map?: MapFamily;
  beats?: number;
  teamSize?: TeamSize;
  pureRules?: boolean;
}

interface CuratedOption {
  index: number;
  command: SeatCommand;
  label: string;
}

interface LiveActionTraceEntry {
  beat: number;
  tick: number;
  orders: Record<string, SeatDecision>;
  planNote?: string;
}

interface LiveMatchSession {
  id: string;
  state: MatchState;
  initialConfig: ResolvedMatchConfig;
  initialTiles: Tile[];
  team: TeamId;
  opponentId: string;
  opponentBot: CompiledTeamBot;
  totalBeats: number;
  frames: ReplayFrame[];
  actionTrace: LiveActionTraceEntry[];
  lastMenus: Map<number, CuratedOption[]>;
  startedAt: string;
  completedAt: string | null;
}

interface BuiltinOpponentSpec {
  id: string;
  canonicalId: string;
  name: string;
  tier: number;
  description: string;
  kits: readonly KitId[];
  code: string;
}

const IDLE_BOT_CODE = `
function decideTeam(obs) {
  var out = [];
  for (var i = 0; i < obs.seats.length; i++) {
    out.push({ command: { op: 'wait' } });
  }
  return { seats: out };
}
`;

const BUILTIN_OPPONENTS_LIST: readonly BuiltinOpponentSpec[] = [
  {
    id: 'idle',
    canonicalId: 'idle',
    name: 'Idle',
    tier: 0,
    description: 'All units wait in place (sanity-check floor opponent).',
    kits: DEFAULT_TEAM_KITS,
    code: IDLE_BOT_CODE,
  },
  ...BASELINES.map((b) => ({
    id: b.id,
    canonicalId: b.id,
    name: b.name,
    tier: b.tier,
    description: b.description,
    kits: b.kits,
    code: b.code,
  })),
];

const OPPONENT_ALIASES: Readonly<Record<string, string>> = {
  flag_rusher: 'rush_runners',
  lane_split: 'relay_pass',
};

const ALL_ACCEPTED_OPPONENT_IDS: readonly string[] = [
  ...BUILTIN_OPPONENTS_LIST.map((b) => b.id),
  ...Object.keys(OPPONENT_ALIASES),
];

function resolveOpponentSpec(rawId: unknown): BuiltinOpponentSpec | null {
  if (typeof rawId !== 'string' || !rawId.trim()) return null;
  const key = rawId.trim();
  const mapped = OPPONENT_ALIASES[key] ?? key;
  return BUILTIN_OPPONENTS_LIST.find((b) => b.id === mapped) ?? null;
}

// ============================================================================
// Tool Definitions (Filtered by Mode, With _meta maxResultSizeChars)
// ============================================================================

const ALL_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: 'ctf_read_rules',
    description:
      'Read concise Pure 4v4 CTF rules (48x24 broken_river, 3 equal 1-plank crossings, universal own-half tag, pure verbs go/tag/place/demo/throw/pass/wait, simultaneous turn resolution, and JS bot API contract including the carrying !== null trap).',
    inputSchema: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          enum: [...RULE_TOPICS],
          description: 'Optional topic: overview (default), pure_rules, v2_kits, bot_api, or maps.',
        },
      },
      additionalProperties: false,
    },
    _meta: { ...RESULT_SIZE_META },
  },
  {
    name: 'ctf_list_baselines',
    description:
      'List all built-in calibrated opponents (idle, random_walk, rush_runners/flag_rusher, fortress_turtle, engineer_bridge, relay_pass/lane_split, adaptive_tactician) and map families.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    _meta: { ...RESULT_SIZE_META },
  },
  {
    name: 'ctf_check_bot',
    description:
      'Run 5-layer sandbox screening (`screenBotCode`), compile, and dry-run a JS team bot (`function decideTeam(obs, mem)`) in pure 4v4 CTF to verify syntax, runtime, legality, security, and latency.',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Inline JS bot source code.' },
        file_path: { type: 'string', description: 'Optional workspace-relative path to JS bot file.' },
        map: { type: 'string', enum: [...MAP_FAMILIES], description: 'Optional map family.' },
        teamSize: { type: 'integer', enum: [3, 4, 6], description: 'Optional team size (default 4).' },
        pureRules: { type: 'boolean', description: 'Optional pureRules flag (default true).' },
      },
      additionalProperties: false,
    },
    _meta: { ...RESULT_SIZE_META },
  },
  {
    name: 'ctf_run_match',
    description:
      'Run a deterministic Banner Run CTF match in the sandbox, save a viewer-ready ctf.v2 replay to <output>/replays/match-<id>.json, and return score, winner, flag progress, key stats, key beat events, and replayId.',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Inline JS bot source code.' },
        file_path: { type: 'string', description: 'Optional workspace-relative path to JS bot file.' },
        opponent: {
          type: 'string',
          enum: [...ALL_ACCEPTED_OPPONENT_IDS],
          description: 'Opponent baseline id (default: adaptive_tactician).',
        },
        map: { type: 'string', enum: [...MAP_FAMILIES], description: 'Map family (default: broken_river).' },
        family: { type: 'string', enum: [...MAP_FAMILIES], description: 'Alias for map.' },
        seed: { type: 'integer', description: 'Public dev map seed (< 1000; default: 101).' },
        beats: { type: 'integer', minimum: 1, maximum: 240, description: 'Total match beats (default: 30).' },
        teamSize: { type: 'integer', enum: [3, 4, 6], description: 'Team size (default: 4).' },
        pureRules: { type: 'boolean', description: 'Pure CTF rules (default: true).' },
        side: { type: 'integer', enum: [0, 1], description: 'Candidate team side: 0=Ember (default), 1=Tide.' },
      },
      additionalProperties: false,
    },
    _meta: { ...RESULT_SIZE_META },
  },
  {
    name: 'ctf_eval_ladder',
    description:
      'Run side-swapped (both Ember and Tide) matches against opponents on public dev seeds (< 1000, default [101, 102]). Returns per-opponent W-D-L, captures, avg flag progress, verb stats, and faults.',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Inline JS bot source code.' },
        file_path: { type: 'string', description: 'Optional workspace-relative path to JS bot file.' },
        opponents: {
          type: 'array',
          items: { type: 'string', enum: [...ALL_ACCEPTED_OPPONENT_IDS] },
          description: 'Opponents to evaluate against.',
        },
        seeds: {
          type: 'array',
          items: { type: 'integer' },
          description: 'Public dev seeds (< 1000; default: [101, 102]).',
        },
        map: { type: 'string', enum: [...MAP_FAMILIES], description: 'Map family (default: broken_river).' },
        beats: { type: 'integer', minimum: 1, maximum: 240, description: 'Total beats per match (default: 30).' },
        teamSize: { type: 'integer', enum: [3, 4, 6], description: 'Team size (default: 4).' },
        pureRules: { type: 'boolean', description: 'Pure CTF rules (default: true).' },
      },
      additionalProperties: false,
    },
    _meta: { ...RESULT_SIZE_META },
  },
  {
    name: 'ctf_watch_replay',
    description:
      'Render compact 2D ASCII snapshots and key event logs for selected beats of a saved replay (by replayId or replay_path).',
    inputSchema: {
      type: 'object',
      properties: {
        replayId: { type: 'string', description: 'Replay ID returned by ctf_run_match or live matchId.' },
        replay_path: { type: 'string', description: 'Optional relative path to .json/.json.gz replay.' },
        beats: {
          type: 'array',
          items: { type: 'integer', minimum: 0 },
          description: 'List of beat indices to render ASCII snapshots for.',
        },
        beat: { type: 'integer', minimum: 0, description: 'Single beat index to inspect.' },
        seat_id: { type: 'integer', minimum: 0, maximum: 11, description: 'Optional seat id for fog-of-war view.' },
        include_ascii: { type: 'boolean', description: 'Include 2D ASCII maps (default: true).' },
      },
      additionalProperties: false,
    },
    _meta: { ...RESULT_SIZE_META },
  },
  {
    name: 'ctf_submit_bot',
    description:
      'Validate bot via ctf_check_bot (refusing broken or unsafe code), then atomically write <output>/workspace/submission.json and <output>/workspace/bot.js.',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Inline JS bot source code.' },
        file_path: { type: 'string', description: 'Optional workspace-relative path to JS bot file.' },
        notes: { type: 'string', description: 'Optional notes or strategy summary.' },
        kits: {
          type: 'array',
          items: { type: 'string', enum: [...KIT_IDS] },
          description: 'Optional kit draft matching teamSize.',
        },
      },
      additionalProperties: false,
    },
    _meta: { ...RESULT_SIZE_META },
  },
  {
    name: 'ctf_live_start',
    description:
      'Start an interactive live Pure 4v4 CTF match as Ember commander (in --mode live, match parameters are locked to the task configuration). Returns matchId and Beat 0 2D ASCII merged team fog-of-war map, unit states, bridges, flags, and tactical cues.',
    inputSchema: {
      type: 'object',
      properties: {
        opponent: { type: 'string', enum: [...ALL_ACCEPTED_OPPONENT_IDS], description: 'Opponent id (locked in --mode live).' },
        map: { type: 'string', enum: [...MAP_FAMILIES], description: 'Map family (locked in --mode live).' },
        seed: { type: 'integer', description: 'Match seed (locked in --mode live).' },
        beats: { type: 'integer', minimum: 1, maximum: 240, description: 'Total beats (locked in --mode live).' },
        teamSize: { type: 'integer', enum: [3, 4, 6], description: 'Team size (locked in --mode live).' },
        pureRules: { type: 'boolean', description: 'Pure CTF rules (locked in --mode live).' },
      },
      additionalProperties: false,
    },
    _meta: { ...RESULT_SIZE_META },
  },
  {
    name: 'ctf_live_observe',
    description:
      'Re-read the current beat 2D ASCII merged team fog-of-war map, unit states, bridges, flags, and tactical cues without advancing the match (strictly zero-leak verified).',
    inputSchema: {
      type: 'object',
      properties: {
        matchId: { type: 'string', description: 'Live match ID from ctf_live_start.' },
        seat_id: { type: 'integer', minimum: 0, maximum: 11, description: 'Optional own-team seat id for single-unit fog view.' },
      },
      required: ['matchId'],
      additionalProperties: false,
    },
    _meta: { ...RESULT_SIZE_META },
  },
  {
    name: 'ctf_live_step',
    description:
      'Submit simultaneous orders for Ember units (e.g. { "0": { type: "go", x: 23, z: 4 }, "1": { type: "place", x: 24, z: 4 } }), advance 1 beat against the Tide opponent, update <output>/workspace/submission.json and live-replay.json, and return beat events + next beat 2D ASCII observation.',
    inputSchema: {
      type: 'object',
      properties: {
        matchId: { type: 'string', description: 'Live match ID from ctf_live_start.' },
        orders: {
          description:
            'Orders map keyed by unit id ("0".."3") with { type|op, x?, z?, target?, dir?, message? } or { optionIndex, message? }, or an array of order objects.',
          oneOf: [{ type: 'object' }, { type: 'array' }],
        },
        planNote: { type: 'string', maxLength: 500, description: 'Optional tactical note logged in the verifiable action trace.' },
      },
      required: ['matchId', 'orders'],
      additionalProperties: false,
    },
    _meta: { ...RESULT_SIZE_META },
  },
];

const ARENA_ONLY_TOOLS = new Set<CtfToolName>([
  'ctf_check_bot',
  'ctf_run_match',
  'ctf_eval_ladder',
  'ctf_watch_replay',
  'ctf_submit_bot',
]);

const LIVE_ONLY_TOOLS = new Set<CtfToolName>([
  'ctf_live_start',
  'ctf_live_observe',
  'ctf_live_step',
]);

export function toolsForMode(mode: ServerMode): McpToolDefinition[] {
  return ALL_TOOL_DEFINITIONS.filter((t) => {
    if (mode === 'all') return true;
    if (mode === 'arena') return !LIVE_ONLY_TOOLS.has(t.name);
    if (mode === 'live') return !ARENA_ONLY_TOOLS.has(t.name);
    return true;
  });
}

// ============================================================================
// Pure Helpers: Paths, Rules, ASCII Maps, Cues, Highlights, Replays
// ============================================================================

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const GAME_RULES_DIR = resolve(MODULE_DIR, '../autoresearch/game_rules');

function isMapFamily(v: unknown): v is MapFamily {
  return typeof v === 'string' && (MAP_FAMILIES as readonly string[]).includes(v);
}

function isTeamSize(v: unknown): v is TeamSize {
  return v === 3 || v === 4 || v === 6;
}

function isKitId(v: unknown): v is KitId {
  return typeof v === 'string' && (KIT_IDS as readonly string[]).includes(v);
}

function defaultKitsForTeamSize(teamSize: TeamSize): KitId[] {
  if (teamSize === 3) return [...DEFAULT_TEAM_KITS_3V3];
  if (teamSize === 4) return [...DEFAULT_TEAM_KITS_4V4];
  return [...DEFAULT_TEAM_KITS];
}

function adaptKits(kits: readonly KitId[], teamSize: TeamSize): KitId[] {
  if (kits.length === teamSize) return [...kits];
  if (kits.length > teamSize) return kits.slice(0, teamSize);
  const out = [...kits];
  while (out.length < teamSize) out.push('runner');
  return out;
}

function beatsToMatchTicks(beats: number): { halfTicks: number; limit: number } {
  const safeBeats = Math.max(1, Math.floor(beats));
  const limit = safeBeats * BEAT;
  const halfBeats = safeBeats >= 2 ? Math.floor(safeBeats / 2) : 1;
  const halfTicks = halfBeats * BEAT;
  return { halfTicks, limit };
}

function isInsideRoot(rootDir: string, targetPath: string): boolean {
  const rel = relative(rootDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function canonicalExistingAncestor(p: string): string {
  let cur = resolve(p);
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  try {
    return realpathSync(cur);
  } catch {
    return cur;
  }
}

function resolveContainedPath(
  rootDir: string,
  userPath: string
): { ok: true; absPath: string; relPath: string } | { ok: false; error: string } {
  if (typeof userPath !== 'string' || !userPath.trim()) {
    return { ok: false, error: 'Path must be a non-empty string.' };
  }
  if (userPath.includes('\0')) {
    return { ok: false, error: 'Path contains null byte.' };
  }
  const resolvedRoot = resolve(rootDir);
  const absPath = isAbsolute(userPath) ? resolve(userPath) : resolve(resolvedRoot, userPath);
  if (!isInsideRoot(resolvedRoot, absPath) || absPath === resolvedRoot) {
    return { ok: false, error: `Path traversal rejected: '${userPath}' escapes '${resolvedRoot}'.` };
  }
  const realRoot = canonicalExistingAncestor(resolvedRoot);
  const realTarget = canonicalExistingAncestor(absPath);
  if (!isInsideRoot(realRoot, realTarget)) {
    return { ok: false, error: `Symlink escape rejected for path '${userPath}'.` };
  }
  return { ok: true, absPath, relPath: relative(resolvedRoot, absPath) };
}

function atomicWriteFile(filePath: string, content: string | Buffer): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  writeFileSync(tmpPath, content);
  renameSync(tmpPath, filePath);
}

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function safeReadRuleFile(filename: string): string {
  try {
    return readFileSync(resolve(GAME_RULES_DIR, filename), 'utf8').trim();
  } catch {
    return '';
  }
}

function buildRulesMarkdown(topic: RuleTopic): string {
  const overviewFile = safeReadRuleFile('overview.md');
  const kitsFile = safeReadRuleFile('kits-and-gadgets.md');
  const scoringFile = safeReadRuleFile('scoring-and-halftime.md');

  const pureRulesSection = [
    '# Banner Run — Pure 4v4 CTF Rules (`pureRules: true`, `broken_river`)',
    '',
    '## Arena & Crossings (`broken_river`, 48x24 grid)',
    '- Active play band: `x = 9..38, z = 2..21`. Exact 180-degree rotational symmetry.',
    '- Pedestals: Side 0 at `(10, 11)`, Side 1 at `(37, 12)`. Ember = team 0 (seats `0..3`), Tide = team 1 (seats `4..7`).',
    '- Central river spans `x = 22..25` with **0 complete bridges at Beat 0** and **3 equal crossing lanes (4 symmetric 1-plank gaps)**:',
    '  - North lane (`z = 4`): planks at `x = 22, 23, 25`, 1-plank gap at `(24, 4)`',
    '  - Center lane (`z = 11` & `z = 12`): gaps at `(24, 11)` and `(23, 12)`',
    '  - South lane (`z = 19`): planks at `x = 22, 24, 25`, 1-plank gap at `(23, 19)`',
    '- All bridge planks are destructible via `demo` and repairable via `place` (demoing a plank under an enemy drops them into the void for an instant KO).',
    '',
    '## Uniform Unit Stats & Universal Tag Rule',
    `- Speed: **${PURE_KIT_SPEC.speed}** tiles/beat unencumbered, **${PURE_KIT_SPEC.carrySpeed}** carrying flag.`,
    `- Vision: **${PURE_KIT_SPEC.vision}** tiles forward cone (+2 on height >= 1 hill) + 360-degree awareness within Manhattan 2.`,
    `- Throw range: **${PURE_KIT_SPEC.throwRange}** Manhattan tiles (releases sub-tick 4, lands sub-tick 14; teammate on landing catches, enemy within Manhattan 1 intercepts).`,
    `- **Universal Own-Half Tag**: ANY player can tag ANY enemy on your OWN half (1-tile reach, 1-HP KO -> 1-beat respawn + flag drop, 2-beat tag cooldown).`,
    `- Engineering stock: starts with **${PURE_KIT_SPEC.planks} planks** (+1 every ${PURE_PLANK_REGEN_BEATS} beats, max ${PURE_PLANK_CAP}) and **${PURE_KIT_SPEC.demos} demos** (+1 every ${PURE_DEMO_REGEN_BEATS} beats, max ${PURE_DEMO_CAP}).`,
    '- Pure verbs ONLY: `go`, `tag`, `place`, `demo`, `throw`, `pass`, `wait` (+ team radio).',
    '',
    '## Simultaneous-Turn Resolution (20 sub-ticks / beat)',
    '- Both teams submit orders simultaneously at beat start; all 8 units move, tag, throw, place, and demo in lockstep:',
    '  - Sub-tick 1: `pass` handoffs',
    '  - Sub-tick 4: `throw` release',
    '  - Sub-ticks 4..20: movement, steals, captures, `tag` chases/hits',
    '  - Sub-tick 14: thrown flag lands (catch / intercept / loose)',
    '  - Sub-tick 20: `place`, `demo`, loose own-flag returns, respawns',
    '- Halftime swaps sides at `halfTicks` (terrain modifications persist; always read `obs.side`, `obs.home`, `obs.enemyHome` dynamically).',
  ].join('\n');

  const botApiSection = [
    '# Bot JS API Contract (`decideTeam(obs, mem)`)',
    '',
    '## Critical Pitfall Warning: `carrying !== null`',
    '- `seat.self.carrying` and `player.carrying` are **`0 | 1 | null`** (the team ID of the carried flag)!',
    '- Because **`0` is falsy in JavaScript**, `if (seat.self.carrying)` **FAILS when carrying Team 0 (Ember) flag**!',
    '- **ALWAYS write `if (seat.self.carrying !== null)`** (never `if (seat.self.carrying)`).',
    '',
    '## Entrypoint & Return Shape',
    '```js',
    'function decideTeam(obs, mem) {',
    '  var state = (mem && typeof mem === "object") ? mem : {};',
    '  var seats = [];',
    '  for (var i = 0; i < obs.seats.length; i++) {',
    '    var s = obs.seats[i];',
    '    var cmd = { op: "wait" };',
    '    for (var j = 0; j < s.options.length; j++) {',
    '      if (s.options[j].op === "go") { cmd = s.options[j]; break; }',
    '    }',
    '    seats.push({ command: cmd });',
    '  }',
    '  return { seats: seats, memory: state };',
    '}',
    '```',
    '- `obs` (`TeamObservation`): `tick`, `beat`, `period`, `halfTicks`, `limit`, `team`, `side`, `score`, `home`, `enemyHome`, `seats` (each with `id`, `self`, `tiles`, `players`, `flags`, `inbox`, `options`), `visibleTiles`, `visiblePlayers`, `visibleFlags`, `inbox`, `memory`.',
    '- Every returned `command` MUST match an entry in `seat.options` (`{ op: "go", x, z }`, `{ op: "tag", target }`, `{ op: "place", x, z }`, `{ op: "demo", x, z }`, `{ op: "throw", x, z }`, `{ op: "pass", target }`, `{ op: "wait" }`).',
    `- Sandbox rules: max ${DEFAULT_MAX_CODE_CHARS} chars, ${DEFAULT_MAX_OPS_PER_BEAT.toLocaleString()} ops/beat, 25ms timeout, **all \`for\`/\`while\`/\`do\` loops MUST use \`{ ... }\` braces**, NO \`Math.random\`, \`Date\`, \`eval\`, \`Function\`, \`import\`, \`require\`, \`process\`, \`Proxy\`, \`Reflect\`, \`constructor\`, \`prototype\`, \`__proto__\`.`,
    `- Optional team radio \`message\` (<= ${MAX_RADIO_CHARS} chars) and persistent JSON \`memory\` (<= ${MAX_MEMORY_CHARS} chars).`,
  ].join('\n');

  if (topic === 'pure_rules') return pureRulesSection;
  if (topic === 'bot_api') return botApiSection;
  if (topic === 'v2_kits') {
    return [kitsFile || '# Full v2 Kits & Gadgets', '', scoringFile].filter(Boolean).join('\n');
  }
  if (topic === 'maps') {
    return [
      '# Banner Run — Map Families',
      '- `broken_river`: Pedestals `(10,11)` & `(37,12)`. River `x=22..25` starts with 0 complete bridges and 4 1-plank gaps at `(24,4)`, `(24,11)`, `(23,12)`, `(23,19)`. All bridge planks destructible & repairable.',
      '- `twin_bridges`: Pedestals `(3,11)` & `(44,12)`. Wide twin flank bridges + mid bridge + center 1-plank gap.',
      '- `high_ridge`: Pedestals `(3,11)` & `(44,12)`. Elevated central spine ridges with sniper perches and 1-plank shortcut.',
      '- `split_islands`: Pedestals `(3,11)` & `(44,12)`. Inner canals at `x=15..16` & `x=31..32` dividing mainland from forward islands.',
    ].join('\n');
  }

  // Default 'overview': concise Pure 4v4 CTF + Bot API contract
  return [
    pureRulesSection,
    '',
    botApiSection,
    '',
    overviewFile ? `---\n${overviewFile}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function seatSymbol(seatId: number): string {
  if (seatId >= 0 && seatId <= 9) return String(seatId);
  if (seatId === 10) return 'a';
  if (seatId === 11) return 'b';
  return '?';
}

function callsignOf(seatId: number, teamSize: TeamSize): string {
  return seatId < teamSize ? `E${seatId}` : `T${seatId}`;
}

function relativeDirection(ax: number, az: number, bx: number, bz: number): string {
  const dx = bx - ax;
  const dz = bz - az;
  const d = Math.abs(dx) + Math.abs(dz);
  if (d === 0) return '0t HERE';
  const ns = dz < 0 ? 'N' : dz > 0 ? 'S' : '';
  const ew = dx > 0 ? 'E' : dx < 0 ? 'W' : '';
  return `${d}t ${ns}${ew}`;
}

interface AsciiMapInput {
  family: MapFamily;
  tiles: readonly Tile[];
  visibleMask?: Set<number> | null;
  players: readonly (Pick<ObservedPlayer, 'id' | 'x' | 'z' | 'team' | 'carrying'> & { wait?: number })[];
  flags: readonly Pick<ObservedFlag, 'team' | 'x' | 'z' | 'home' | 'carrier' | 'airborne'>[];
  smokes?: readonly { x: number; z: number; radius: number }[];
  beacons?: readonly { x: number; z: number; team: TeamId }[];
  emberPedestal: readonly [number, number];
  tidePedestal: readonly [number, number];
  focalSeatId?: number | null;
}

function renderAsciiMap(input: AsciiMapInput): { map: string; legend: string } {
  const isBroken = input.family === 'broken_river';
  const MIN_X = isBroken ? 9 : 0;
  const MAX_X = isBroken ? 38 : WIDTH - 1;
  const MIN_Z = isBroken ? 2 : 0;
  const MAX_Z = isBroken ? 21 : DEPTH - 1;
  const W = MAX_X - MIN_X + 1;
  const H = MAX_Z - MIN_Z + 1;

  const grid: string[][] = Array.from({ length: H }, () =>
    Array.from({ length: W }, () => (input.visibleMask ? '?' : '.'))
  );

  const setChar = (x: number, z: number, ch: string): void => {
    if (x >= MIN_X && x <= MAX_X && z >= MIN_Z && z <= MAX_Z) {
      grid[z - MIN_Z]![x - MIN_X] = ch;
    }
  };

  for (const t of input.tiles) {
    if (t.x < MIN_X || t.x > MAX_X || t.z < MIN_Z || t.z > MAX_Z) continue;
    if (input.visibleMask && !input.visibleMask.has(tileIndex(t.x, t.z))) continue;
    const ch =
      t.kind === 'void'
        ? '~'
        : t.kind === 'plank'
          ? '='
          : t.kind === 'dirt' || t.kind === 'rock'
            ? '#'
            : t.height >= 1
              ? '^'
              : '.';
    grid[t.z - MIN_Z]![t.x - MIN_X] = ch;
  }

  if (input.smokes) {
    for (const sm of input.smokes) {
      for (let dz = -sm.radius; dz <= sm.radius; dz++) {
        for (let dx = -sm.radius; dx <= sm.radius; dx++) {
          const sx = sm.x + dx;
          const sz = sm.z + dz;
          if (!input.visibleMask || input.visibleMask.has(tileIndex(sx, sz))) {
            setChar(sx, sz, 's');
          }
        }
      }
    }
  }

  if (input.beacons) {
    for (const b of input.beacons) {
      if (!input.visibleMask || input.visibleMask.has(tileIndex(b.x, b.z))) {
        setChar(b.x, b.z, b.team === 0 ? 'b' : 'B');
      }
    }
  }

  setChar(input.emberPedestal[0], input.emberPedestal[1], 'E');
  setChar(input.tidePedestal[0], input.tidePedestal[1], 'T');

  for (const f of input.flags) {
    if (input.visibleMask && !input.visibleMask.has(tileIndex(f.x, f.z))) continue;
    if (f.carrier === null) {
      const onPed = !f.airborne && f.x === f.home[0] && f.z === f.home[1];
      if (!onPed) setChar(f.x, f.z, '*');
    }
  }

  for (const pl of input.players) {
    if (pl.wait && pl.wait > 0) continue;
    if (input.visibleMask && !input.visibleMask.has(tileIndex(pl.x, pl.z))) continue;
    setChar(pl.x, pl.z, seatSymbol(pl.id));
  }

  if (input.focalSeatId !== undefined && input.focalSeatId !== null) {
    const me = input.players.find((p) => p.id === input.focalSeatId);
    if (me && (!me.wait || me.wait === 0)) {
      setChar(me.x, me.z, '@');
    }
  }

  const headerLine = isBroken
    ? '   x:9    14   19 22 25  29   34  38'
    : '   x:0         10        20 22 25    30        40     47';

  const lines: string[] = [headerLine];
  for (let z = MIN_Z; z <= MAX_Z; z++) {
    lines.push(`${String(z).padStart(2, '0')}:  ${grid[z - MIN_Z]!.join('')}`);
  }

  const legend =
    'Legend: ?=fog, .=grass, ^=hill(h>=1), ~=river/void, ==plank, #=wall/rock, s=smoke, b/B=beacon, E/T=Ember/Tide pedestal, *=loose/airborne flag, 0..9/a/b=seat id, @=focal seat';
  return { map: lines.join('\n'), legend };
}

interface BridgeStatus {
  name: string;
  z: number;
  status: string;
  planksSeen: number;
  gaps: Array<[number, number]>;
}

function inspectBridgesFromTiles(tiles: readonly Tile[], family: MapFamily): BridgeStatus[] {
  const tileMap = new Map<string, Tile>();
  for (const t of tiles) tileMap.set(`${t.x},${t.z}`, t);

  const rows =
    family === 'broken_river'
      ? [
          { name: 'North z=4', z: 4 },
          { name: 'Center-N z=11', z: 11 },
          { name: 'Center-S z=12', z: 12 },
          { name: 'South z=19', z: 19 },
        ]
      : [
          { name: 'North z=4', z: 4 },
          { name: 'Center-N z=11', z: 11 },
          { name: 'Center-S z=12', z: 12 },
          { name: 'South z=19', z: 19 },
        ];

  return rows.map((row) => {
    let seen = 0;
    let planks = 0;
    const gaps: Array<[number, number]> = [];
    for (let x = 22; x <= 25; x++) {
      const t = tileMap.get(`${x},${row.z}`);
      if (!t) continue;
      seen++;
      if (t.kind === 'plank') planks++;
      else if (t.kind === 'void') gaps.push([x, row.z]);
    }
    const status =
      seen === 0
        ? 'fog'
        : planks === 4
          ? 'OPEN'
          : gaps.length > 0
            ? `GAP@${gaps.map(([gx, gz]) => `(${gx},${gz})`).join(',')}`
            : `partial(${planks}/4)`;
    return { name: row.name, z: row.z, status, planksSeen: planks, gaps };
  });
}

function buildSeatCues(obs: SeatObservation, family: MapFamily, teamSize: TeamSize): string[] {
  const me = obs.self;
  const cues: string[] = [];
  cues.push(
    `Home (${obs.home[0]},${obs.home[1]}): ${relativeDirection(me.x, me.z, obs.home[0], obs.home[1])} | EnemyHome (${obs.enemyHome[0]},${obs.enemyHome[1]}): ${relativeDirection(me.x, me.z, obs.enemyHome[0], obs.enemyHome[1])}`
  );
  const bridges = inspectBridgesFromTiles(obs.tiles, family);
  cues.push(`Bridges: ${bridges.map((b) => `${b.name}=${b.status}`).join(' | ')}`);

  const enemies = obs.players.filter((p) => p.team !== obs.team);
  if (enemies.length > 0) {
    cues.push(
      `Enemies: ${enemies
        .map((e) => {
          const own = isOnOwnHalf(obs.side, e.x);
          const carry = e.carrying !== null ? ' [CARRYING]' : '';
          return `${callsignOf(e.id, teamSize)}@(${e.x},${e.z}) ${relativeDirection(me.x, me.z, e.x, e.z)}${carry}${own ? ' TAGGABLE' : ''}`;
        })
        .join(' | ')}`
    );
  }
  return cues;
}

function curateActionMenu(obs: SeatObservation, teamSize: TeamSize): CuratedOption[] {
  const me = obs.self;
  const menu: CuratedOption[] = [];
  const seen = new Set<string>();
  const push = (command: SeatCommand, label: string): void => {
    const k = JSON.stringify(command);
    if (seen.has(k)) return;
    seen.add(k);
    menu.push({ index: menu.length, command, label });
  };

  const playerById = new Map(obs.players.map((p) => [p.id, p]));
  const tileByCoord = new Map(obs.tiles.map((t) => [`${t.x},${t.z}`, t]));
  const teammates = obs.players.filter((p) => p.team === obs.team && p.id !== me.id);
  const enemies = obs.players.filter((p) => p.team !== obs.team);
  const ownFlag = obs.flags.find((f) => f.team === obs.team) ?? null;
  const enemyFlag = obs.flags.find((f) => f.team !== obs.team) ?? null;
  const friendlyCarrier = teammates.find((p) => p.carrying !== null) ?? null;
  const enemyCarrier = enemies.find((p) => p.carrying !== null) ?? null;

  for (const o of obs.options) {
    if (o.op === 'bola') {
      const t = playerById.get(o.target);
      push(o, `BOLA ${t ? `${callsignOf(t.id, teamSize)}@(${t.x},${t.z})` : callsignOf(o.target, teamSize)}`);
    }
  }
  for (const o of obs.options) {
    if (o.op === 'tag') {
      const t = playerById.get(o.target);
      push(
        o,
        `TAG ${t ? `${callsignOf(t.id, teamSize)}@(${t.x},${t.z})${t.carrying !== null ? ' [CARRIER]' : ''}` : callsignOf(o.target, teamSize)}`
      );
    }
  }
  for (const o of obs.options) {
    if (o.op === 'pass') {
      const m = playerById.get(o.target);
      push(o, `PASS to ${m ? `${callsignOf(m.id, teamSize)}@(${m.x},${m.z})` : callsignOf(o.target, teamSize)}`);
    }
  }
  for (const o of obs.options) {
    if (o.op === 'place') {
      let note = '';
      if (o.x >= 22 && o.x <= 25) {
        let count = 0;
        for (let rx = 22; rx <= 25; rx++) {
          if (tileByCoord.get(`${rx},${o.z}`)?.kind === 'plank') count++;
        }
        note = count === 3 ? ' [COMPLETES BRIDGE!]' : ` [river z=${o.z}, ${count + 1}/4]`;
      }
      push(o, `PLACE plank (${o.x},${o.z})${note}`);
    }
  }
  for (const o of obs.options) {
    if (o.op === 'demo') {
      push(o, `DEMO (${o.x},${o.z})${o.x >= 22 && o.x <= 25 ? ` [CUT BRIDGE z=${o.z}]` : ''}`);
    }
  }
  for (const o of obs.options) {
    if (o.op === 'dig') push(o, `DIG (${o.x},${o.z})`);
  }
  let beaconsAdded = 0;
  for (const o of obs.options) {
    if (o.op === 'beacon' && beaconsAdded < 4) {
      push(o, `BEACON (${o.x},${o.z})`);
      beaconsAdded++;
    }
  }

  const throwOpts = obs.options.filter((o): o is Extract<SeatCommand, { op: 'throw' }> => o.op === 'throw');
  if (throwOpts.length > 0) {
    const curHomeD = manhattan(me.x, me.z, obs.home[0], obs.home[1]);
    const scored = throwOpts.map((o) => {
      const adv = curHomeD - manhattan(o.x, o.z, obs.home[0], obs.home[1]);
      const crosses = (me.x >= 24 && o.x <= 21) || (me.x <= 23 && o.x >= 26);
      let nearMate = 99;
      for (const m of teammates) {
        if (m.carrying === null) nearMate = Math.min(nearMate, manhattan(o.x, o.z, m.x, m.z));
      }
      const sc = adv * 5 + (crosses ? 25 : 0) + (nearMate <= 2 ? (3 - nearMate) * 30 : -10);
      return { o, sc, adv, crosses };
    });
    scored.sort((a, b) => b.sc - a.sc);
    for (const s of scored.slice(0, 6)) {
      push(s.o, `THROW (${s.o.x},${s.o.z}) [${s.adv >= 0 ? `+${s.adv}` : s.adv}t home${s.crosses ? ', CROSSES RIVER' : ''}]`);
    }
  }

  const goOpts = obs.options.filter((o): o is Extract<SeatCommand, { op: 'go' }> => o.op === 'go');
  if (goOpts.length > 0) {
    const picked = new Map<string, { cmd: Extract<SeatCommand, { op: 'go' }>; reasons: string[] }>();
    const addGo = (cmd: Extract<SeatCommand, { op: 'go' }>, reason: string): void => {
      const k = `${cmd.x},${cmd.z}`;
      const prev = picked.get(k);
      if (prev) {
        if (!prev.reasons.includes(reason)) prev.reasons.push(reason);
      } else if (picked.size < 14) {
        picked.set(k, { cmd, reasons: [reason] });
      }
    };
    const closest = (tx: number, tz: number): Extract<SeatCommand, { op: 'go' }> | null => {
      let best: Extract<SeatCommand, { op: 'go' }> | null = null;
      let bestD = 1e9;
      let bestStep = -1;
      for (const o of goOpts) {
        const d = manhattan(o.x, o.z, tx, tz);
        const step = manhattan(me.x, me.z, o.x, o.z);
        if (d < bestD || (d === bestD && step > bestStep)) {
          bestD = d;
          bestStep = step;
          best = o;
        }
      }
      return best;
    };

    if (me.carrying !== null) {
      const g = closest(obs.home[0], obs.home[1]);
      if (g) addGo(g, 'SPRINT HOME (SCORE)');
    }
    if (enemyFlag && enemyFlag.carrier === null) {
      const g = closest(enemyFlag.x, enemyFlag.z);
      if (g) addGo(g, `GRAB enemy flag (${enemyFlag.x},${enemyFlag.z})`);
    } else {
      const g = closest(obs.enemyHome[0], obs.enemyHome[1]);
      if (g) addGo(g, 'toward enemy pedestal');
    }
    if (ownFlag && ownFlag.carrier === null && (ownFlag.x !== ownFlag.home[0] || ownFlag.z !== ownFlag.home[1])) {
      const g = closest(ownFlag.x, ownFlag.z);
      if (g) addGo(g, `RETURN loose own flag`);
    }
    if (enemyCarrier) {
      const g = closest(enemyCarrier.x, enemyCarrier.z);
      if (g) addGo(g, `intercept carrier ${callsignOf(enemyCarrier.id, teamSize)}`);
    }
    if (friendlyCarrier) {
      const dirSign = obs.side === 0 ? -1 : 1;
      const g = closest(Math.max(2, Math.min(45, friendlyCarrier.x + dirSign * 5)), friendlyCarrier.z);
      if (g) addGo(g, `stage relay`);
    }
    for (const [cx, cz, label] of [
      [obs.side === 0 ? 23 : 25, 4, 'North z=4 bridge'],
      [obs.side === 0 ? 23 : 25, 11, 'Center-N z=11 bridge'],
      [obs.side === 0 ? 22 : 24, 12, 'Center-S z=12 bridge'],
      [obs.side === 0 ? 22 : 24, 19, 'South z=19 bridge'],
    ] as Array<[number, number, string]>) {
      const g = closest(cx, cz);
      if (g) addGo(g, label);
    }
    for (const [cx, cz, label] of [
      [Math.min(WIDTH - 1, me.x + me.effectiveSpeed), me.z, 'East'],
      [Math.max(0, me.x - me.effectiveSpeed), me.z, 'West'],
      [me.x, Math.max(0, me.z - me.effectiveSpeed), 'North'],
      [me.x, Math.min(DEPTH - 1, me.z + me.effectiveSpeed), 'South'],
    ] as Array<[number, number, string]>) {
      const g = closest(cx, cz);
      if (g) addGo(g, label);
    }

    for (const { cmd, reasons } of picked.values()) {
      push(cmd, `GO (${cmd.x},${cmd.z}) [${relativeDirection(me.x, me.z, cmd.x, cmd.z)}: ${reasons.join('; ')}]`);
    }
  }

  for (const o of obs.options) {
    if (o.op === 'look') push(o, `LOOK ${o.dir}`);
  }
  push({ op: 'wait' }, 'WAIT');
  return menu;
}

const KEY_MOMENT_TYPES = new Set([
  'capture',
  'steal',
  'tag',
  'catch',
  'intercept',
  'handoff',
  'throw',
  'bola',
  'smoke',
  'beacon_place',
  'beacon_smash',
  'place',
  'demo',
  'void_fall',
  'halftime',
  'return',
]);

interface KeyMoment {
  beat: number;
  tick: number;
  type: string;
  team?: TeamId;
  actor?: number;
  target?: number;
  x?: number;
  z?: number;
  result?: string;
}

function extractKeyMoments(replay: ReplayRecord, maxItems = 40): KeyMoment[] {
  const out: KeyMoment[] = [];
  for (const frame of replay.frames) {
    for (const ev of frame.events) {
      if (KEY_MOMENT_TYPES.has(ev.type)) {
        out.push({
          beat: frame.beat,
          tick: ev.tick,
          type: ev.type,
          ...(ev.team !== undefined ? { team: ev.team } : {}),
          ...(ev.actor !== undefined ? { actor: ev.actor } : {}),
          ...(ev.target !== undefined ? { target: ev.target } : {}),
          ...(ev.x !== undefined ? { x: ev.x } : {}),
          ...(ev.z !== undefined ? { z: ev.z } : {}),
          ...(ev.result !== undefined ? { result: ev.result } : {}),
        });
        if (out.length >= maxItems) return out;
      }
    }
  }
  return out;
}

function summarizeTeamVerbs(telemetry: VerbTelemetry, team: TeamId): Record<string, number> {
  return {
    go: telemetry.commands.go[team],
    wait: telemetry.commands.wait[team],
    look: telemetry.commands.look[team],
    tagCmd: telemetry.commands.tag[team],
    tagsLanded: telemetry.tagsLanded[team],
    steals: telemetry.steals[team],
    captures: telemetry.captures[team],
    returns: telemetry.returns[team],
    drops: telemetry.drops[team],
    handoffs: telemetry.handoffs[team],
    throwsLaunched: telemetry.throwsLaunched[team],
    throwsCaught: telemetry.throwsCaught[team],
    throwsIntercepted: telemetry.throwsIntercepted[team],
    planksPlaced: telemetry.planksPlaced[team],
    planksDemoed: telemetry.planksDemoed[team],
    dirtDug: telemetry.dirtDug[team],
    beaconsPlaced: telemetry.beaconsPlaced[team],
    beaconsSmashed: telemetry.beaconsSmashed[team],
    smokesThrown: telemetry.smokesThrown[team],
    bolasLanded: telemetry.bolasLanded[team],
    radioSent: telemetry.radioSent[team],
    faults: telemetry.faults[team],
    illegalCommands: telemetry.illegalCommands[team],
  };
}

function computeTileDiffs(prevTiles: readonly Tile[], nextTiles: readonly Tile[]): TileDiff[] {
  const diffs: TileDiff[] = [];
  for (let i = 0; i < nextTiles.length; i++) {
    const a = prevTiles[i]!;
    const b = nextTiles[i]!;
    if (a.kind !== b.kind || a.height !== b.height) {
      diffs.push({ x: b.x, z: b.z, kind: b.kind, height: b.height });
    }
  }
  return diffs;
}

function makeReplayFrame(
  state: MatchState,
  beat: number,
  prevTiles: readonly Tile[],
  orders: SeatDecision[],
  eventStartIdx: number
): ReplayFrame {
  return {
    beat,
    tick: state.tick,
    period: state.period,
    score: [state.score[0], state.score[1]],
    players: state.players.map((p) => ({ ...p })),
    flags: [
      {
        ...state.flags[0],
        home: [state.flags[0].home[0], state.flags[0].home[1]],
        flight: state.flags[0].flight ? { ...state.flags[0].flight } : null,
      },
      {
        ...state.flags[1],
        home: [state.flags[1].home[0], state.flags[1].home[1]],
        flight: state.flags[1].flight ? { ...state.flags[1].flight } : null,
      },
    ],
    beacons: state.beacons.map((b) => ({ ...b })),
    smokes: state.smokes.map((sm) => ({ ...sm })),
    powerups: state.powerups.map((pw) => ({ ...pw })),
    tileDiffs: computeTileDiffs(prevTiles, state.tiles),
    orders: orders.map((o) =>
      o.message ? { command: { ...o.command }, message: o.message } : { command: { ...o.command } }
    ),
    radio: [
      state.inboxes[0].map((m) => ({ ...m })),
      state.inboxes[1].map((m) => ({ ...m })),
    ],
    events: state.events.slice(eventStartIdx).map((e) => ({ ...e })),
    stateHash: stateHash(state),
  };
}

function reconstructStateFromReplayFrame(replay: ReplayRecord, frameIdx: number): MatchState {
  const frame = replay.frames[frameIdx]!;
  const tiles = replay.initialTiles.map((t) => ({ ...t }));
  const end = Math.min(frameIdx, replay.frames.length - 1);
  for (let i = 0; i <= end; i++) {
    for (const diff of replay.frames[i]!.tileDiffs) {
      const idx = tileIndex(diff.x, diff.z);
      const cur = tiles[idx];
      if (cur) tiles[idx] = { ...cur, kind: diff.kind, height: diff.height };
    }
  }
  return {
    seed: replay.seed,
    config: structuredClone(replay.config),
    tick: frame.tick,
    turn: frame.beat,
    period: frame.period,
    score: [frame.score[0], frame.score[1]],
    tiles,
    players: frame.players.map((p) => ({ ...p })),
    flags: [
      {
        ...frame.flags[0],
        home: [frame.flags[0].home[0], frame.flags[0].home[1]],
        flight: frame.flags[0].flight ? { ...frame.flags[0].flight } : null,
      },
      {
        ...frame.flags[1],
        home: [frame.flags[1].home[0], frame.flags[1].home[1]],
        flight: frame.flags[1].flight ? { ...frame.flags[1].flight } : null,
      },
    ],
    beacons: frame.beacons.map((b) => ({ ...b })),
    smokes: frame.smokes.map((sm) => ({ ...sm })),
    powerups: (frame.powerups ?? []).map((pw) => ({ ...pw })),
    flagProgress: [999, 999],
    passLocks: [null, null],
    reenter: [[], []],
    inboxes: [
      frame.radio[0].map((m) => ({ ...m })),
      frame.radio[1].map((m) => ({ ...m })),
    ],
    memories: ['null', 'null'],
    nextEntitySeq: 1,
    events: frame.events.map((e) => ({ ...e })),
    telemetry: structuredClone(replay.telemetry),
    done: frameIdx === replay.frames.length - 1,
  };
}

function summarizeArgsForEventLog(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (k === 'code' && typeof v === 'string') {
      out.codeChars = v.length;
      out.codeSha256Prefix = sha256Hex(v).slice(0, 12);
    } else if (typeof v === 'string' && v.length > 200) {
      out[k] = `${v.slice(0, 200)}…(${v.length}c)`;
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Normalize a flexible order object (`{ type: "go", x, z }` OR `{ op: "go", x, z }`
 * OR `{ command: { op: "go", x, z } }`) into a canonical `SeatCommand`.
 */
function parseOrderCommand(item: Record<string, unknown>): SeatCommand | null {
  if (item.command && typeof item.command === 'object' && !Array.isArray(item.command)) {
    return parseOrderCommand(item.command as Record<string, unknown>);
  }
  const op = typeof item.op === 'string' ? item.op : typeof item.type === 'string' ? item.type : null;
  if (!op) return null;
  if (op === 'wait') return { op: 'wait' };
  if (op === 'look' && typeof item.dir === 'string') {
    return { op: 'look', dir: item.dir as 'N' | 'E' | 'S' | 'W' };
  }
  if (op === 'tag' || op === 'pass' || op === 'bola') {
    const target = Number(item.target);
    if (!Number.isInteger(target)) return null;
    return { op, target };
  }
  if (op === 'go' || op === 'throw' || op === 'place' || op === 'demo' || op === 'dig' || op === 'beacon' || op === 'smoke') {
    const x = Number(item.x);
    const z = Number(item.z);
    if (!Number.isInteger(x) || !Number.isInteger(z)) return null;
    return { op, x, z };
  }
  return null;
}

// ============================================================================
// CTF Episode & Tool Runtime
// ============================================================================

export class CtfEpisodeRuntime {
  readonly outputDir: string;
  readonly workspaceDir: string;
  readonly replaysDir: string;
  readonly eventsLogPath: string;
  readonly mode: ServerMode;
  readonly defaultOpponent: string;
  readonly defaultSeed: number;
  readonly defaultMap: MapFamily;
  readonly defaultBeats: number;
  readonly defaultTeamSize: TeamSize;
  readonly defaultPureRules: boolean;
  readonly tools: McpToolDefinition[];

  readonly startedAt: string;
  finalizedAt: string | null = null;
  calls = 0;
  submitted = false;
  stopReason: string | null = null;
  readonly liveSessions = new Map<string, LiveMatchSession>();
  private matchSeq = 0;

  constructor(opts: CtfRuntimeOptions = {}) {
    this.outputDir = resolve(opts.outputDir ?? process.env.CTF_OUTPUT ?? '/tmp/ctf-episode');
    this.workspaceDir = resolve(opts.workspaceDir ?? resolve(this.outputDir, 'workspace'));
    this.replaysDir = resolve(this.outputDir, 'replays');
    this.eventsLogPath = resolve(this.outputDir, 'events.jsonl');

    mkdirSync(this.outputDir, { recursive: true });
    mkdirSync(this.workspaceDir, { recursive: true });
    mkdirSync(this.replaysDir, { recursive: true });

    this.mode = opts.mode ?? 'all';
    this.defaultOpponent = resolveOpponentSpec(opts.opponent)?.id ?? 'adaptive_tactician';
    this.defaultSeed = Number.isSafeInteger(opts.seed) ? Number(opts.seed) : 404;
    this.defaultMap = opts.map && isMapFamily(opts.map) ? opts.map : 'broken_river';
    this.defaultBeats = Number.isSafeInteger(opts.beats) && Number(opts.beats) > 0 ? Number(opts.beats) : 30;
    this.defaultTeamSize = opts.teamSize && isTeamSize(opts.teamSize) ? opts.teamSize : 4;
    this.defaultPureRules = opts.pureRules ?? true;
    this.tools = toolsForMode(this.mode);
    this.startedAt = new Date().toISOString();
  }

  dispose(): void {
    for (const s of this.liveSessions.values()) {
      try {
        s.opponentBot.dispose();
      } catch {
        // ignore
      }
    }
    this.liveSessions.clear();
  }

  private getAllowedToolNames(): Set<string> {
    return new Set(this.tools.map((t) => t.name));
  }

  callToolAndJournal(
    name: string,
    rawArgs: unknown
  ): { result: ToolCallResult; eventId: number; durationMs: number } {
    const t0 = performance.now();
    this.calls += 1;
    const eventId = this.calls;

    let result: ToolCallResult;
    const allowed = this.getAllowedToolNames();
    if (!allowed.has(name)) {
      result = {
        ok: false,
        tool: (CTF_TOOL_NAMES as readonly string[]).includes(name) ? (name as CtfToolName) : 'ctf_read_rules',
        error: `Tool '${name}' is not available in mode '${this.mode}'. Available tools: ${this.tools.map((t) => t.name).join(', ')}`,
      };
    } else {
      result = this.executeTool(name as CtfToolName, rawArgs);
    }

    const durationMs = Number((performance.now() - t0).toFixed(2));
    const entry = {
      ts: new Date().toISOString(),
      event_id: eventId,
      tool: name,
      args_summary: summarizeArgsForEventLog(rawArgs),
      isError: !result.ok,
      duration_ms: durationMs,
    };
    try {
      mkdirSync(dirname(this.eventsLogPath), { recursive: true });
      appendFileSync(this.eventsLogPath, `${JSON.stringify(entry)}\n`, 'utf8');
    } catch {
      // Do not crash tool call if logging fails
    }

    return { result, eventId, durationMs };
  }

  finalizeEpisode(): { stop_reason: string; episode: Record<string, unknown> } {
    const liveMatches = Array.from(this.liveSessions.values()).map((s) => {
      const tb = computeFlagProgressTiebreak(s.state);
      const winner: TeamId | 'draw' =
        s.state.score[0] > s.state.score[1] ? 0 : s.state.score[1] > s.state.score[0] ? 1 : 'draw';
      return {
        matchId: s.id,
        opponent: s.opponentId,
        map: s.initialConfig.family,
        seed: s.state.seed,
        beatsPlayed: s.state.turn,
        totalBeats: s.totalBeats,
        completed: s.state.done,
        score: [s.state.score[0], s.state.score[1]],
        winner,
        flagProgress: tb,
        finalHash: stateHash(s.state),
        startedAt: s.startedAt,
        completedAt: s.completedAt,
      };
    });

    const anyLiveCompleted = liveMatches.some((m) => m.completed);
    const stopReason = this.submitted
      ? 'submitted'
      : anyLiveCompleted
        ? 'live_completed'
        : 'agent_ended_without_submission';

    this.finalizedAt = new Date().toISOString();
    this.stopReason = stopReason;

    const episode = {
      mode: this.mode,
      calls: this.calls,
      startedAt: this.startedAt,
      finalizedAt: this.finalizedAt,
      submitted: this.submitted,
      liveMatches,
      stopReason,
    };

    atomicWriteFile(resolve(this.outputDir, 'episode.json'), `${JSON.stringify(episode, null, 2)}\n`);
    return { stop_reason: stopReason, episode };
  }

  private executeTool(tool: CtfToolName, rawArgs: unknown): ToolCallResult {
    const args =
      rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {};

    switch (tool) {
      case 'ctf_read_rules':
        return this.handleReadRules(args);
      case 'ctf_list_baselines':
        return this.handleListBaselines();
      case 'ctf_check_bot':
        return this.handleCheckBot(args);
      case 'ctf_run_match':
        return this.handleRunMatch(args);
      case 'ctf_eval_ladder':
        return this.handleEvalLadder(args);
      case 'ctf_watch_replay':
        return this.handleWatchReplay(args);
      case 'ctf_submit_bot':
        return this.handleSubmitBot(args);
      case 'ctf_live_start':
        return this.handleLiveStart(args);
      case 'ctf_live_observe':
        return this.handleLiveObserve(args);
      case 'ctf_live_step':
        return this.handleLiveStep(args);
    }
  }

  // --------------------------------------------------------------------------
  // Shared Helpers
  // --------------------------------------------------------------------------

  private loadBotSource(args: Record<string, unknown>): { ok: true; code: string; source: string } | { ok: false; error: string } {
    if (typeof args.code === 'string' && args.code.length > 0) {
      return { ok: true, code: args.code, source: 'inline' };
    }
    const rawPath =
      typeof args.file_path === 'string' && args.file_path.trim() ? args.file_path.trim() : 'bot.js';
    const resolved = resolveContainedPath(this.workspaceDir, rawPath);
    if (!resolved.ok) return resolved;
    if (!existsSync(resolved.absPath)) {
      return { ok: false, error: `Missing bot code: pass inline 'code' or create '${resolved.relPath}' in workspace.` };
    }
    return { ok: true, code: readFileSync(resolved.absPath, 'utf8'), source: resolved.relPath };
  }

  private resolveArenaConfig(args: Record<string, unknown>, defaults?: { beats?: number; seed?: number }): {
    ok: true;
    map: MapFamily;
    teamSize: TeamSize;
    pureRules: boolean;
    beats: number;
    seed: number;
    kits?: KitId[];
  } | { ok: false; error: string } {
    const mapRaw = args.map ?? args.family ?? this.defaultMap;
    if (!isMapFamily(mapRaw)) {
      return { ok: false, error: `Invalid map '${String(mapRaw)}'. Expected one of: ${MAP_FAMILIES.join(', ')}.` };
    }
    const tsRaw = args.teamSize ?? args.team_size ?? this.defaultTeamSize;
    const teamSizeNum = Number(tsRaw);
    if (!isTeamSize(teamSizeNum)) {
      return { ok: false, error: `Invalid teamSize '${String(tsRaw)}'. Expected 3, 4, or 6.` };
    }
    const pureRaw = args.pureRules ?? args.pure_rules;
    const pureRules = typeof pureRaw === 'boolean' ? pureRaw : this.defaultPureRules;

    const beatsRaw = args.beats !== undefined ? Number(args.beats) : (defaults?.beats ?? this.defaultBeats);
    if (!Number.isSafeInteger(beatsRaw) || beatsRaw < 1 || beatsRaw > 240) {
      return { ok: false, error: `beats must be an integer in 1..240 (got ${String(args.beats)}).` };
    }

    const seedRaw = args.seed !== undefined ? Number(args.seed) : (defaults?.seed ?? 101);
    if (!Number.isSafeInteger(seedRaw)) {
      return { ok: false, error: `seed must be an integer (got ${String(args.seed)}).` };
    }

    let kits: KitId[] | undefined;
    if (args.kits !== undefined) {
      if (!Array.isArray(args.kits) || args.kits.length !== teamSizeNum || !args.kits.every(isKitId)) {
        return {
          ok: false,
          error: `kits must be an array of ${teamSizeNum} kit IDs from [${KIT_IDS.join(', ')}].`,
        };
      }
      kits = [...args.kits];
    }

    return { ok: true, map: mapRaw, teamSize: teamSizeNum, pureRules, beats: beatsRaw, seed: seedRaw, kits };
  }

  private runCheckBotInternal(
    code: string,
    cfg: { map: MapFamily; teamSize: TeamSize; pureRules: boolean; kits?: KitId[] }
  ): {
    ok: boolean;
    codeHash: string;
    error: string | null;
    securityViolation: boolean;
    faults: number;
    illegalCommands: number;
    avgDurationMs: number;
    sampleScore: [number, number] | null;
    verbs: Record<string, number> | null;
    beatsRun: number;
  } {
    const scr = screenBotCode(code);
    if (!scr.allowed) {
      return {
        ok: false,
        codeHash: fnv1a64Hex(code),
        error: scr.reason ?? 'Blocked by static security screen.',
        securityViolation: true,
        faults: 0,
        illegalCommands: 0,
        avgDurationMs: 0,
        sampleScore: null,
        verbs: null,
        beatsRun: 0,
      };
    }

    const compiled = compileTeamBot(code);
    if (!compiled.ok) {
      const err = compiled.error ?? 'Failed to compile bot.';
      const sec = compiled.securityViolation;
      const ch = compiled.codeHash;
      compiled.dispose();
      return {
        ok: false,
        codeHash: ch,
        error: err,
        securityViolation: sec,
        faults: 1,
        illegalCommands: 0,
        avgDurationMs: 0,
        sampleScore: null,
        verbs: null,
        beatsRun: 0,
      };
    }

    const opp = BASELINE_BY_ID.rush_runners;
    const oppBot = compileTeamBot(opp.code);
    let totalMs = 0;
    let beatsRun = 0;
    let firstErr: string | null = null;
    let secViolation = false;

    const wrapped: CompiledTeamBot = {
      ok: compiled.ok,
      codeHash: compiled.codeHash,
      error: compiled.error,
      securityViolation: compiled.securityViolation,
      decide(obs: TeamObservation, mem?: unknown) {
        const res = compiled.decide(obs, mem);
        beatsRun += 1;
        totalMs += res.durationMs;
        if (!res.ok && !firstErr) firstErr = res.error ?? 'Runtime error in decideTeam.';
        if (res.securityViolation) secViolation = true;
        return res;
      },
      dispose() {
        compiled.dispose();
      },
    };

    try {
      const matchCfg: MatchConfig = {
        family: cfg.map,
        teamSize: cfg.teamSize,
        pureRules: cfg.pureRules,
        halfTicks: BEAT,
        limit: BEAT * 2, // Fast 2-beat pure 4v4 dry-run (checks beat 0 + halftime swap beat 1)
        kits: [cfg.kits ?? defaultKitsForTeamSize(cfg.teamSize), adaptKits(opp.kits, cfg.teamSize)],
      };
      const replay = runMatch(101, matchCfg, wrapped, oppBot, { recordFrames: false });
      const faults = replay.telemetry.faults[0];
      const illegalCommands = replay.telemetry.illegalCommands[0];
      const avgDurationMs = beatsRun > 0 ? Number((totalMs / beatsRun).toFixed(3)) : 0;
      const ok = !secViolation && !firstErr && faults === 0 && illegalCommands === 0;
      return {
        ok,
        codeHash: compiled.codeHash,
        error:
          firstErr ??
          (illegalCommands > 0
            ? `Bot returned ${illegalCommands} illegal command(s).`
            : faults > 0
              ? `Bot incurred ${faults} fault(s).`
              : null),
        securityViolation: secViolation,
        faults,
        illegalCommands,
        avgDurationMs,
        sampleScore: replay.finalScore,
        verbs: summarizeTeamVerbs(replay.telemetry, 0),
        beatsRun,
      };
    } finally {
      compiled.dispose();
      oppBot.dispose();
    }
  }

  // --------------------------------------------------------------------------
  // Tools 1 & 2: Always Available
  // --------------------------------------------------------------------------

  private handleReadRules(args: Record<string, unknown>): ToolCallResult {
    const topicRaw = args.topic ?? 'overview';
    if (typeof topicRaw !== 'string' || !(RULE_TOPICS as readonly string[]).includes(topicRaw)) {
      return {
        ok: false,
        tool: 'ctf_read_rules',
        error: `Invalid topic '${String(topicRaw)}'. Expected one of: ${RULE_TOPICS.join(', ')}.`,
      };
    }
    return {
      ok: true,
      tool: 'ctf_read_rules',
      data: {
        topic: topicRaw,
        availableTopics: [...RULE_TOPICS],
        markdown: buildRulesMarkdown(topicRaw as RuleTopic),
      },
    };
  }

  private handleListBaselines(): ToolCallResult {
    return {
      ok: true,
      tool: 'ctf_list_baselines',
      data: {
        mode: this.mode,
        defaults: {
          opponent: this.defaultOpponent,
          map: this.defaultMap,
          seed: this.defaultSeed,
          beats: this.defaultBeats,
          teamSize: this.defaultTeamSize,
          pureRules: this.defaultPureRules,
        },
        baselines: BUILTIN_OPPONENTS_LIST.map((b) => ({
          id: b.id,
          name: b.name,
          tier: b.tier,
          description: b.description,
        })),
        aliases: { ...OPPONENT_ALIASES },
        mapFamilies: MAP_FAMILIES.map((f) => {
          const [h0, h1] = pedestalsForFamily(f);
          return { id: f, pedestals: { side0: [...h0], side1: [...h1] } };
        }),
      },
    };
  }

  // --------------------------------------------------------------------------
  // Tools 3..7: Arena Mode (and All Mode)
  // --------------------------------------------------------------------------

  private handleCheckBot(args: Record<string, unknown>): ToolCallResult {
    const loaded = this.loadBotSource(args);
    if (!loaded.ok) return { ok: false, tool: 'ctf_check_bot', error: loaded.error };
    const cfg = this.resolveArenaConfig(args);
    if (!cfg.ok) return { ok: false, tool: 'ctf_check_bot', error: cfg.error };

    const check = this.runCheckBotInternal(loaded.code, cfg);
    return {
      ok: check.ok,
      tool: 'ctf_check_bot',
      data: { ...check, source: loaded.source },
      ...(check.ok ? {} : { error: check.error ?? 'Bot check failed.' }),
    };
  }

  private handleRunMatch(args: Record<string, unknown>): ToolCallResult {
    const loaded = this.loadBotSource(args);
    if (!loaded.ok) return { ok: false, tool: 'ctf_run_match', error: loaded.error };
    const cfg = this.resolveArenaConfig(args, { beats: 30, seed: 101 });
    if (!cfg.ok) return { ok: false, tool: 'ctf_run_match', error: cfg.error };

    if (cfg.seed >= 5000) {
      return {
        ok: false,
        tool: 'ctf_run_match',
        error: `Seed ${cfg.seed} is blocked: seeds >= 5000 are reserved for hidden private evaluation.`,
      };
    }

    const oppSpec = resolveOpponentSpec(args.opponent ?? 'adaptive_tactician');
    if (!oppSpec) {
      return {
        ok: false,
        tool: 'ctf_run_match',
        error: `Unknown opponent '${String(args.opponent)}'. Available: ${ALL_ACCEPTED_OPPONENT_IDS.join(', ')}.`,
      };
    }

    const sideRaw = args.side !== undefined ? Number(args.side) : 0;
    if (sideRaw !== 0 && sideRaw !== 1) {
      return { ok: false, tool: 'ctf_run_match', error: `side must be 0 or 1.` };
    }
    const candTeam: TeamId = sideRaw;
    const oppTeam: TeamId = (1 - candTeam) as TeamId;

    const scr = screenBotCode(loaded.code);
    if (!scr.allowed) {
      return { ok: false, tool: 'ctf_run_match', error: scr.reason ?? 'Blocked by security screen.' };
    }
    const candBot = compileTeamBot(loaded.code);
    if (!candBot.ok) {
      const err = candBot.error ?? 'Bot compile failed.';
      candBot.dispose();
      return { ok: false, tool: 'ctf_run_match', error: err };
    }
    const oppBot = compileTeamBot(oppSpec.code);

    const { halfTicks, limit } = beatsToMatchTicks(cfg.beats);
    const candKits = cfg.kits ?? defaultKitsForTeamSize(cfg.teamSize);
    const oppKits = adaptKits(oppSpec.kits, cfg.teamSize);
    const invariantViolations: string[] = [];
    let finalFlagProgress: [number, number] = [999, 999];

    try {
      const matchCfg: MatchConfig = {
        family: cfg.map,
        teamSize: cfg.teamSize,
        pureRules: cfg.pureRules,
        halfTicks,
        limit,
        kits: candTeam === 0 ? [candKits, oppKits] : [oppKits, candKits],
      };
      const emberCtrl = candTeam === 0 ? candBot : oppBot;
      const tideCtrl = candTeam === 0 ? oppBot : candBot;

      const replay = runMatch(cfg.seed, matchCfg, emberCtrl, tideCtrl, {
        recordFrames: true,
        onBeat(st) {
          finalFlagProgress = [st.flagProgress[0], st.flagProgress[1]];
          const inv = checkInvariants(st);
          if (!inv.ok) invariantViolations.push(...inv.violations.map((v) => `beat ${st.turn}: ${v}`));
        },
      });

      this.matchSeq += 1;
      const replayId = `match-${this.matchSeq}-${randomBytes(3).toString('hex')}`;
      const replayAbs = resolve(this.replaysDir, `${replayId}.json`);
      atomicWriteFile(replayAbs, JSON.stringify(replay));

      const candScore = replay.finalScore[candTeam];
      const oppScore = replay.finalScore[oppTeam];
      const candidateResult = candScore > oppScore ? 'win' : candScore < oppScore ? 'loss' : 'draw';

      return {
        ok: invariantViolations.length === 0,
        tool: 'ctf_run_match',
        data: {
          replayId,
          replayPath: relative(this.outputDir, replayAbs),
          seed: cfg.seed,
          map: cfg.map,
          beats: cfg.beats,
          teamSize: cfg.teamSize,
          pureRules: cfg.pureRules,
          opponent: oppSpec.id,
          side: candTeam,
          score: replay.finalScore,
          candidateScore: candScore,
          opponentScore: oppScore,
          winner: replay.winner,
          candidateResult,
          flagProgress: {
            emberBestDist: finalFlagProgress[0],
            tideBestDist: finalFlagProgress[1],
            candidateBestDist: finalFlagProgress[candTeam],
            opponentBestDist: finalFlagProgress[oppTeam],
          },
          keyStats: {
            ember: summarizeTeamVerbs(replay.telemetry, 0),
            tide: summarizeTeamVerbs(replay.telemetry, 1),
            candidate: summarizeTeamVerbs(replay.telemetry, candTeam),
          },
          keyMoments: extractKeyMoments(replay, 40),
          faults: {
            ember: replay.telemetry.faults[0],
            tide: replay.telemetry.faults[1],
            candidate: replay.telemetry.faults[candTeam],
          },
          illegalCommands: {
            ember: replay.telemetry.illegalCommands[0],
            tide: replay.telemetry.illegalCommands[1],
            candidate: replay.telemetry.illegalCommands[candTeam],
          },
          invariantViolations,
          finalHash: replay.finalHash,
        },
        ...(invariantViolations.length > 0 ? { error: invariantViolations[0] } : {}),
      };
    } finally {
      candBot.dispose();
      oppBot.dispose();
    }
  }

  private handleEvalLadder(args: Record<string, unknown>): ToolCallResult {
    const t0 = performance.now();
    const loaded = this.loadBotSource(args);
    if (!loaded.ok) return { ok: false, tool: 'ctf_eval_ladder', error: loaded.error };
    const cfg = this.resolveArenaConfig(args, { beats: 30, seed: 101 });
    if (!cfg.ok) return { ok: false, tool: 'ctf_eval_ladder', error: cfg.error };

    const defaultOpponents = ['random_walk', 'rush_runners', 'fortress_turtle', 'engineer_bridge', 'adaptive_tactician'];
    const rawOpps = args.opponents ?? defaultOpponents;
    if (!Array.isArray(rawOpps) || rawOpps.length === 0) {
      return { ok: false, tool: 'ctf_eval_ladder', error: 'opponents must be a non-empty array.' };
    }
    const opponents: BuiltinOpponentSpec[] = [];
    for (const o of rawOpps) {
      const spec = resolveOpponentSpec(o);
      if (!spec) {
        return {
          ok: false,
          tool: 'ctf_eval_ladder',
          error: `Unknown opponent '${String(o)}'. Available: ${ALL_ACCEPTED_OPPONENT_IDS.join(', ')}.`,
        };
      }
      opponents.push(spec);
    }

    const rawSeeds = args.seeds ?? [101, 102];
    if (!Array.isArray(rawSeeds) || rawSeeds.length === 0) {
      return { ok: false, tool: 'ctf_eval_ladder', error: 'seeds must be a non-empty array of integers.' };
    }
    const seeds: number[] = [];
    for (const s of rawSeeds) {
      const n = Number(s);
      if (!Number.isSafeInteger(n) || n < 0 || n > PUBLIC_DEV_SEED_MAX) {
        return {
          ok: false,
          tool: 'ctf_eval_ladder',
          error: `Seed ${String(s)} rejected: ctf_eval_ladder is restricted to public dev seeds in 0..${PUBLIC_DEV_SEED_MAX} (private eval seeds >= 5000 are hidden).`,
        };
      }
      seeds.push(n);
    }

    const scr = screenBotCode(loaded.code);
    if (!scr.allowed) {
      return { ok: false, tool: 'ctf_eval_ladder', error: scr.reason ?? 'Blocked by security screen.' };
    }
    const probe = compileTeamBot(loaded.code);
    if (!probe.ok) {
      const err = probe.error ?? 'Bot compile failed.';
      probe.dispose();
      return { ok: false, tool: 'ctf_eval_ladder', error: err };
    }
    const codeHash = probe.codeHash;
    probe.dispose();

    const { halfTicks, limit } = beatsToMatchTicks(cfg.beats);
    const candKits = cfg.kits ?? defaultKitsForTeamSize(cfg.teamSize);

    let totalMatches = 0;
    let totalWins = 0;
    let totalDraws = 0;
    let totalLosses = 0;
    let totalCaptures = 0;
    let totalAgainst = 0;
    let totalFaults = 0;
    let totalIllegal = 0;
    let totalFlagProgSum = 0;
    const aggVerbs: Record<string, number> = {};

    const perOpponent: Array<{
      opponent: string;
      matches: number;
      wins: number;
      draws: number;
      losses: number;
      winRatePct: number;
      captures: number;
      goalsAgainst: number;
      goalDiff: number;
      avgFlagProgress: number;
      faults: number;
      illegalCommands: number;
    }> = [];

    for (const opp of opponents) {
      const oppKits = adaptKits(opp.kits, cfg.teamSize);
      let mCount = 0;
      let wins = 0;
      let draws = 0;
      let losses = 0;
      let caps = 0;
      let against = 0;
      let faults = 0;
      let illegal = 0;
      let flagProgSum = 0;

      for (const seed of seeds) {
        for (const candSide of [0, 1] as const) {
          const oppSide: TeamId = (1 - candSide) as TeamId;
          let matchFP: [number, number] = [999, 999];
          const matchCfg: MatchConfig = {
            family: cfg.map,
            teamSize: cfg.teamSize,
            pureRules: cfg.pureRules,
            halfTicks,
            limit,
            kits: candSide === 0 ? [candKits, oppKits] : [oppKits, candKits],
          };
          const emberCode = candSide === 0 ? loaded.code : opp.code;
          const tideCode = candSide === 0 ? opp.code : loaded.code;

          const replay = runMatch(seed, matchCfg, emberCode, tideCode, {
            recordFrames: false,
            onBeat(st) {
              matchFP = [st.flagProgress[0], st.flagProgress[1]];
            },
          });

          const gf = replay.finalScore[candSide];
          const ga = replay.finalScore[oppSide];
          mCount += 1;
          caps += gf;
          against += ga;
          if (gf > ga) wins += 1;
          else if (gf < ga) losses += 1;
          else draws += 1;

          faults += replay.telemetry.faults[candSide];
          illegal += replay.telemetry.illegalCommands[candSide];
          const fpVal = matchFP[candSide] === 999 ? 40 : matchFP[candSide];
          flagProgSum += fpVal;

          const v = summarizeTeamVerbs(replay.telemetry, candSide);
          for (const [k, val] of Object.entries(v)) {
            aggVerbs[k] = (aggVerbs[k] ?? 0) + val;
          }
        }
      }

      const pts = wins + 0.5 * draws;
      perOpponent.push({
        opponent: opp.id,
        matches: mCount,
        wins,
        draws,
        losses,
        winRatePct: mCount > 0 ? Number(((pts / mCount) * 100).toFixed(2)) : 0,
        captures: caps,
        goalsAgainst: against,
        goalDiff: caps - against,
        avgFlagProgress: mCount > 0 ? Number((flagProgSum / mCount).toFixed(2)) : 40,
        faults,
        illegalCommands: illegal,
      });

      totalMatches += mCount;
      totalWins += wins;
      totalDraws += draws;
      totalLosses += losses;
      totalCaptures += caps;
      totalAgainst += against;
      totalFaults += faults;
      totalIllegal += illegal;
      totalFlagProgSum += flagProgSum;
    }

    const totalPts = totalWins + 0.5 * totalDraws;
    return {
      ok: true,
      tool: 'ctf_eval_ladder',
      data: {
        codeHash,
        pairedSeats: true,
        config: {
          map: cfg.map,
          beats: cfg.beats,
          teamSize: cfg.teamSize,
          pureRules: cfg.pureRules,
          opponents: opponents.map((o) => o.id),
          seeds,
        },
        totalMatches,
        wins: totalWins,
        draws: totalDraws,
        losses: totalLosses,
        winRatePct: totalMatches > 0 ? Number(((totalPts / totalMatches) * 100).toFixed(2)) : 0,
        captures: totalCaptures,
        goalsAgainst: totalAgainst,
        goalDiff: totalCaptures - totalAgainst,
        avgFlagProgress: totalMatches > 0 ? Number((totalFlagProgSum / totalMatches).toFixed(2)) : 40,
        perOpponent,
        aggregateVerbs: aggVerbs,
        faults: totalFaults,
        illegalCommands: totalIllegal,
        elapsedMs: Math.round(performance.now() - t0),
      },
    };
  }

  private handleWatchReplay(args: Record<string, unknown>): ToolCallResult {
    const replayId = typeof args.replayId === 'string' ? args.replayId.trim() : '';
    const rawPath = typeof args.replay_path === 'string' ? args.replay_path.trim() : '';

    let targetAbs: string | null = null;
    if (replayId) {
      if (replayId.includes('..') || replayId.includes('/') || replayId.includes('\\') || replayId.includes('\0')) {
        return { ok: false, tool: 'ctf_watch_replay', error: `Invalid replayId '${replayId}'.` };
      }
      const candidates = [
        resolve(this.replaysDir, `${replayId}.json`),
        resolve(this.replaysDir, `${replayId}.json.gz`),
        resolve(this.replaysDir, `match-${replayId}.json`),
        resolve(this.workspaceDir, `${replayId}.json`),
        ...(replayId === 'live' || replayId === 'live-replay'
          ? [resolve(this.workspaceDir, 'live-replay.json')]
          : []),
      ];
      for (const c of candidates) {
        if (existsSync(c)) {
          targetAbs = c;
          break;
        }
      }
      if (!targetAbs) {
        return { ok: false, tool: 'ctf_watch_replay', error: `Replay '${replayId}' not found.` };
      }
    } else if (rawPath) {
      const res = resolveContainedPath(this.outputDir, rawPath);
      if (!res.ok) return { ok: false, tool: 'ctf_watch_replay', error: res.error };
      if (!existsSync(res.absPath)) {
        return { ok: false, tool: 'ctf_watch_replay', error: `Replay file not found: '${rawPath}'.` };
      }
      targetAbs = res.absPath;
    } else {
      return { ok: false, tool: 'ctf_watch_replay', error: 'Provide replayId or replay_path.' };
    }

    let replay: ReplayRecord;
    try {
      const buf = readFileSync(targetAbs);
      const text = targetAbs.endsWith('.gz') ? gunzipSync(buf).toString('utf8') : buf.toString('utf8');
      replay = JSON.parse(text) as ReplayRecord;
    } catch (err) {
      return {
        ok: false,
        tool: 'ctf_watch_replay',
        error: `Failed to read replay: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (!replay || replay.version !== 'ctf.v2' || !Array.isArray(replay.frames)) {
      return { ok: false, tool: 'ctf_watch_replay', error: 'Not a valid ctf.v2 replay file.' };
    }

    const includeAscii = args.include_ascii !== false;
    const totalSeats = replay.config.teamSize * 2;
    let seatId: number | null = null;
    if (args.seat_id !== undefined && args.seat_id !== null) {
      const s = Number(args.seat_id);
      if (!Number.isInteger(s) || s < 0 || s >= totalSeats) {
        return { ok: false, tool: 'ctf_watch_replay', error: `seat_id must be in 0..${totalSeats - 1}.` };
      }
      seatId = s;
    }

    // Resolve requested beats list
    let requestedBeats: number[] = [];
    if (Array.isArray(args.beats) && args.beats.length > 0) {
      requestedBeats = args.beats
        .map((b) => Number(b))
        .filter((b) => Number.isInteger(b) && b >= 0 && b < replay.frames.length)
        .slice(0, 12);
    } else if (args.beat !== undefined && args.beat !== null) {
      const b = Number(args.beat);
      if (!Number.isInteger(b) || b < 0 || b >= replay.frames.length) {
        return {
          ok: false,
          tool: 'ctf_watch_replay',
          error: `beat ${String(args.beat)} out of range (0..${Math.max(0, replay.frames.length - 1)}).`,
        };
      }
      requestedBeats = [b];
    } else if (replay.frames.length > 0) {
      // Sample start, mid, and end beats cleanly
      const last = replay.frames.length - 1;
      const mid = Math.floor(last / 2);
      requestedBeats = Array.from(new Set([0, mid, last]));
    }

    const snapshots = requestedBeats.map((bIdx) => {
      const frame = replay.frames[bIdx]!;
      const snap = reconstructStateFromReplayFrame(replay, bIdx);
      const emberPed = homePosition(snap.players[0]!.side, replay.family);
      const tidePed = homePosition(snap.players[replay.config.teamSize]!.side, replay.family);
      const visMask = seatId !== null ? computeSeatVisibility(snap, seatId) : null;
      const rendered = includeAscii
        ? renderAsciiMap({
            family: replay.family,
            tiles: snap.tiles,
            visibleMask: visMask,
            players: snap.players,
            flags: snap.flags.map((f) => ({
              team: f.team,
              x: f.x,
              z: f.z,
              home: f.home,
              carrier: f.carrier,
              airborne: f.flight !== null,
            })),
            smokes: snap.smokes,
            beacons: snap.beacons,
            emberPedestal: emberPed,
            tidePedestal: tidePed,
            focalSeatId: seatId,
          })
        : null;

      return {
        beat: frame.beat,
        tick: frame.tick,
        period: frame.period,
        score: frame.score,
        events: frame.events,
        radio: seatId !== null ? frame.radio[snap.players[seatId]!.team] : { ember: frame.radio[0], tide: frame.radio[1] },
        ...(rendered ? { asciiMap: rendered.map, asciiLegend: rendered.legend } : {}),
      };
    });

    return {
      ok: true,
      tool: 'ctf_watch_replay',
      data: {
        replayPath: relative(this.outputDir, targetAbs),
        seed: replay.seed,
        map: replay.family,
        totalBeats: replay.frames.length,
        finalScore: replay.finalScore,
        winner: replay.winner,
        finalHash: replay.finalHash,
        keyMoments: extractKeyMoments(replay, 50),
        verbSummary: {
          ember: summarizeTeamVerbs(replay.telemetry, 0),
          tide: summarizeTeamVerbs(replay.telemetry, 1),
        },
        snapshots,
      },
    };
  }

  private handleSubmitBot(args: Record<string, unknown>): ToolCallResult {
    const loaded = this.loadBotSource(args);
    if (!loaded.ok) return { ok: false, tool: 'ctf_submit_bot', error: loaded.error };
    const cfg = this.resolveArenaConfig(args);
    if (!cfg.ok) return { ok: false, tool: 'ctf_submit_bot', error: cfg.error };

    const check = this.runCheckBotInternal(loaded.code, cfg);
    if (!check.ok) {
      return {
        ok: false,
        tool: 'ctf_submit_bot',
        data: { checkSummary: check },
        error: `Submission rejected: ${check.error ?? 'Bot failed validation check.'}`,
      };
    }

    const botPath = resolve(this.workspaceDir, 'bot.js');
    const submissionPath = resolve(this.workspaceDir, 'submission.json');
    const sha256 = sha256Hex(loaded.code);
    const submittedAt = new Date().toISOString();
    const notes = typeof args.notes === 'string' ? args.notes.trim().slice(0, 1000) : '';
    const kits = cfg.kits ?? defaultKitsForTeamSize(cfg.teamSize);

    const submission = {
      kind: 'bot',
      code: loaded.code,
      sha256,
      codeHash: check.codeHash,
      notes,
      submittedAt,
      pureRules: cfg.pureRules,
      teamSize: cfg.teamSize,
      map: cfg.map,
      kits,
      checkSummary: {
        ok: check.ok,
        faults: check.faults,
        illegalCommands: check.illegalCommands,
        avgDurationMs: check.avgDurationMs,
        sampleScore: check.sampleScore,
        beatsRun: check.beatsRun,
      },
    };

    atomicWriteFile(botPath, loaded.code);
    atomicWriteFile(submissionPath, `${JSON.stringify(submission, null, 2)}\n`);
    this.submitted = true;

    return {
      ok: true,
      tool: 'ctf_submit_bot',
      data: {
        botPath: relative(this.outputDir, botPath),
        submissionPath: relative(this.outputDir, submissionPath),
        sha256,
        codeHash: check.codeHash,
        submittedAt,
        pureRules: cfg.pureRules,
        teamSize: cfg.teamSize,
        notes,
        checkSummary: submission.checkSummary,
      },
    };
  }

  // --------------------------------------------------------------------------
  // Tools 8..10: Live Mode (and All Mode)
  // --------------------------------------------------------------------------

  private persistLiveArtifacts(session: LiveMatchSession): { submissionPath: string; replayPath: string } {
    const { state, team } = session;
    const winner: TeamId | 'draw' =
      state.score[0] > state.score[1] ? 0 : state.score[1] > state.score[0] ? 1 : 'draw';
    const tb = computeFlagProgressTiebreak(state);
    const finalHash = stateHash(state);

    const replay: ReplayRecord = {
      version: 'ctf.v2',
      seed: state.seed,
      family: session.initialConfig.family,
      config: structuredClone(session.initialConfig),
      initialTiles: session.initialTiles,
      controllerHashes: [
        `live-commander-${session.id}`,
        session.opponentBot.codeHash,
      ],
      finalScore: [state.score[0], state.score[1]],
      winner,
      finalHash,
      telemetry: structuredClone(state.telemetry),
      frames: session.frames,
    };

    const replayAbs = resolve(this.workspaceDir, 'live-replay.json');
    atomicWriteFile(replayAbs, JSON.stringify(replay));

    const submission = {
      kind: 'live',
      matchId: session.id,
      config: {
        opponent: session.opponentId,
        map: session.initialConfig.family,
        seed: state.seed,
        beats: session.totalBeats,
        teamSize: session.initialConfig.teamSize,
        pureRules: session.initialConfig.pureRules,
      },
      actionTrace: session.actionTrace,
      score: [state.score[0], state.score[1]],
      winner,
      completed: state.done,
      beatsPlayed: state.turn,
      totalBeats: session.totalBeats,
      flagProgress: tb,
      finalHash,
      stats: {
        ember: summarizeTeamVerbs(state.telemetry, 0),
        tide: summarizeTeamVerbs(state.telemetry, 1),
        commander: summarizeTeamVerbs(state.telemetry, team),
      },
      updatedAt: new Date().toISOString(),
    };

    const subAbs = resolve(this.workspaceDir, 'submission.json');
    atomicWriteFile(subAbs, `${JSON.stringify(submission, null, 2)}\n`);

    return {
      submissionPath: relative(this.outputDir, subAbs),
      replayPath: relative(this.outputDir, replayAbs),
    };
  }

  private buildLiveObservationPayload(
    session: LiveMatchSession,
    seatIdFilter?: number
  ): Record<string, unknown> {
    const { state, team } = session;
    const teamSize = state.config.teamSize;
    const family = state.config.family;

    if (seatIdFilter !== undefined) {
      const seatObs = observeSeat(state, seatIdFilter);
      assertZeroLeakObservation(state, seatIdFilter, seatObs);
      const menu = curateActionMenu(seatObs, teamSize);
      session.lastMenus.set(seatObs.id, menu);
      const visMask = new Set(seatObs.tiles.map((t) => tileIndex(t.x, t.z)));
      const emberPed = seatObs.team === 0 ? seatObs.home : seatObs.enemyHome;
      const tidePed = seatObs.team === 1 ? seatObs.home : seatObs.enemyHome;
      const rendered = renderAsciiMap({
        family,
        tiles: seatObs.tiles,
        visibleMask: visMask,
        players: seatObs.players,
        flags: seatObs.flags,
        smokes: seatObs.smokes,
        beacons: seatObs.beacons,
        emberPedestal: emberPed,
        tidePedestal: tidePed,
        focalSeatId: seatObs.id,
      });

      return {
        matchId: session.id,
        beat: state.turn,
        totalBeats: session.totalBeats,
        tick: state.tick,
        period: state.period,
        score: [state.score[0], state.score[1]],
        done: state.done,
        team,
        side: seatObs.side,
        home: seatObs.home,
        enemyHome: seatObs.enemyHome,
        seatId: seatObs.id,
        asciiMap: rendered.map,
        asciiLegend: rendered.legend,
        bridges: inspectBridgesFromTiles(seatObs.tiles, family),
        flags: seatObs.flags,
        tacticalCues: buildSeatCues(seatObs, family, teamSize),
        radioInbox: seatObs.inbox,
        options: menu,
      };
    }

    const teamObs = observeTeam(state, team);
    // Strict zero-leak check on EVERY seat and team union
    assertZeroLeakTeamObservation(state, team, teamObs);
    for (const s of teamObs.seats) {
      assertZeroLeakObservation(state, s.id, s);
    }

    const visMask = new Set(teamObs.visibleTiles.map((t) => tileIndex(t.x, t.z)));
    const emberPed = teamObs.team === 0 ? teamObs.home : teamObs.enemyHome;
    const tidePed = teamObs.team === 1 ? teamObs.home : teamObs.enemyHome;
    const rendered = renderAsciiMap({
      family,
      tiles: teamObs.visibleTiles,
      visibleMask: visMask,
      players: teamObs.visiblePlayers,
      flags: teamObs.visibleFlags,
      smokes: teamObs.visibleSmokes,
      beacons: teamObs.visibleBeacons,
      emberPedestal: emberPed,
      tidePedestal: tidePed,
    });

    const units = teamObs.seats.map((seatObs) => {
      const menu = curateActionMenu(seatObs, teamSize);
      session.lastMenus.set(seatObs.id, menu);
      return {
        id: seatObs.id,
        callsign: callsignOf(seatObs.id, teamSize),
        kit: seatObs.self.kit,
        x: seatObs.self.x,
        z: seatObs.self.z,
        y: seatObs.self.y,
        facing: seatObs.self.facing,
        wait: seatObs.self.wait,
        hp: seatObs.self.hp,
        carrying: seatObs.self.carrying,
        planks: seatObs.self.planks,
        demos: seatObs.self.demos,
        effectiveSpeed: seatObs.self.effectiveSpeed,
        cues: buildSeatCues(seatObs, family, teamSize),
        options: menu,
        totalLegalOptions: seatObs.options.length,
      };
    });

    const bridges = inspectBridgesFromTiles(teamObs.visibleTiles, family);
    const visibleEnemies = teamObs.visiblePlayers
      .filter((p) => p.team !== team)
      .map((e) => ({
        id: e.id,
        callsign: callsignOf(e.id, teamSize),
        x: e.x,
        z: e.z,
        carrying: e.carrying,
        onOurHalf: isOnOwnHalf(teamObs.side, e.x),
      }));

    return {
      matchId: session.id,
      beat: state.turn,
      totalBeats: session.totalBeats,
      tick: state.tick,
      period: state.period,
      score: [state.score[0], state.score[1]],
      done: state.done,
      team,
      teamName: TEAM_NAMES[team],
      side: teamObs.side,
      home: teamObs.home,
      enemyHome: teamObs.enemyHome,
      opponent: session.opponentId,
      config: {
        opponent: session.opponentId,
        map: state.config.family,
        seed: state.seed,
        beats: session.totalBeats,
        teamSize: state.config.teamSize,
        pureRules: state.config.pureRules,
        locked: this.mode === 'live',
      },
      asciiMap: rendered.map,
      asciiLegend: rendered.legend,
      units,
      bridges,
      flags: teamObs.visibleFlags,
      visibleEnemies,
      tacticalCues: {
        bridges: bridges.map((b) => `${b.name}: ${b.status}`),
        visibleEnemiesCount: visibleEnemies.length,
        enemiesOnOurHalf: visibleEnemies.filter((e) => e.onOurHalf).map((e) => `${e.callsign}@(${e.x},${e.z})`),
        ourCarriers: units.filter((u) => u.carrying !== null).map((u) => `${u.callsign}@(${u.x},${u.z})`),
      },
      radioInbox: teamObs.inbox,
    };
  }

  private handleLiveStart(args: Record<string, unknown>): ToolCallResult {
    // In --mode live, lock match config to CLI-configured task values so agent cannot weaken opponent!
    const locked = this.mode === 'live';

    const oppIdRaw = locked ? this.defaultOpponent : (args.opponent ?? this.defaultOpponent);
    const oppSpec = resolveOpponentSpec(oppIdRaw);
    if (!oppSpec) {
      return {
        ok: false,
        tool: 'ctf_live_start',
        error: `Unknown opponent '${String(oppIdRaw)}'. Available: ${ALL_ACCEPTED_OPPONENT_IDS.join(', ')}.`,
      };
    }

    const mapRaw = locked ? this.defaultMap : (args.map ?? args.family ?? this.defaultMap);
    if (!isMapFamily(mapRaw)) {
      return { ok: false, tool: 'ctf_live_start', error: `Invalid map '${String(mapRaw)}'.` };
    }

    const seed = locked ? this.defaultSeed : (args.seed !== undefined ? Number(args.seed) : this.defaultSeed);
    if (!Number.isSafeInteger(seed)) {
      return { ok: false, tool: 'ctf_live_start', error: `Invalid seed '${String(args.seed)}'.` };
    }

    const beats = locked ? this.defaultBeats : (args.beats !== undefined ? Number(args.beats) : this.defaultBeats);
    if (!Number.isSafeInteger(beats) || beats < 1 || beats > 240) {
      return { ok: false, tool: 'ctf_live_start', error: `beats must be an integer in 1..240.` };
    }

    const tsRaw = locked ? this.defaultTeamSize : Number(args.teamSize ?? args.team_size ?? this.defaultTeamSize);
    if (!isTeamSize(tsRaw)) {
      return { ok: false, tool: 'ctf_live_start', error: `Invalid teamSize '${String(tsRaw)}'.` };
    }

    const pureRules = locked
      ? this.defaultPureRules
      : typeof args.pureRules === 'boolean'
        ? args.pureRules
        : this.defaultPureRules;

    const oppBot = compileTeamBot(oppSpec.code);
    if (!oppBot.ok) {
      const err = oppBot.error ?? 'Failed to compile opponent bot.';
      oppBot.dispose();
      return { ok: false, tool: 'ctf_live_start', error: err };
    }

    const { halfTicks, limit } = beatsToMatchTicks(beats);
    const matchCfg: MatchConfig = {
      family: mapRaw,
      teamSize: tsRaw,
      pureRules,
      halfTicks,
      limit,
      kits: [defaultKitsForTeamSize(tsRaw), adaptKits(oppSpec.kits, tsRaw)],
    };

    const state = createMatch(seed, matchCfg);
    const inv = checkInvariants(state);
    if (!inv.ok) {
      oppBot.dispose();
      return { ok: false, tool: 'ctf_live_start', error: `Initial invariant error: ${inv.violations.join('; ')}` };
    }

    const matchId = `live-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
    const session: LiveMatchSession = {
      id: matchId,
      state,
      initialConfig: structuredClone(state.config),
      initialTiles: state.tiles.map((t) => ({ ...t })),
      team: 0, // Ember commander
      opponentId: oppSpec.id,
      opponentBot: oppBot,
      totalBeats: beats,
      frames: [],
      actionTrace: [],
      lastMenus: new Map(),
      startedAt: new Date().toISOString(),
      completedAt: null,
    };
    this.liveSessions.set(matchId, session);
    const paths = this.persistLiveArtifacts(session);

    return {
      ok: true,
      tool: 'ctf_live_start',
      data: {
        ...this.buildLiveObservationPayload(session),
        submissionPath: paths.submissionPath,
        replayPath: paths.replayPath,
      },
    };
  }

  private handleLiveObserve(args: Record<string, unknown>): ToolCallResult {
    const matchId = typeof args.matchId === 'string' ? args.matchId.trim() : '';
    const session = this.liveSessions.get(matchId);
    if (!session) {
      return {
        ok: false,
        tool: 'ctf_live_observe',
        error: `Unknown matchId '${matchId}'. Call ctf_live_start first.`,
      };
    }

    let seatIdFilter: number | undefined;
    if (args.seat_id !== undefined && args.seat_id !== null) {
      const s = Number(args.seat_id);
      const teamSize = session.state.config.teamSize;
      const minSeat = session.team * teamSize;
      const maxSeat = minSeat + teamSize - 1;
      if (!Number.isInteger(s) || s < minSeat || s > maxSeat) {
        return {
          ok: false,
          tool: 'ctf_live_observe',
          error: `Access denied: seat ${String(args.seat_id)} is outside your team (${minSeat}..${maxSeat}).`,
        };
      }
      seatIdFilter = s;
    }

    return {
      ok: true,
      tool: 'ctf_live_observe',
      data: this.buildLiveObservationPayload(session, seatIdFilter),
    };
  }

  private handleLiveStep(args: Record<string, unknown>): ToolCallResult {
    const matchId = typeof args.matchId === 'string' ? args.matchId.trim() : '';
    const session = this.liveSessions.get(matchId);
    if (!session) {
      return {
        ok: false,
        tool: 'ctf_live_step',
        error: `Unknown matchId '${matchId}'. Call ctf_live_start first.`,
      };
    }
    if (session.state.done) {
      return {
        ok: false,
        tool: 'ctf_live_step',
        data: {
          matchId: session.id,
          done: true,
          score: [session.state.score[0], session.state.score[1]],
        },
        error: `Match '${matchId}' is already complete.`,
      };
    }

    const rawOrders = args.orders;
    if (!rawOrders || typeof rawOrders !== 'object') {
      return { ok: false, tool: 'ctf_live_step', error: 'orders must be an object map keyed by seat id or an array.' };
    }

    const { state, team } = session;
    const teamSize = state.config.teamSize;
    const oppTeam: TeamId = (1 - team) as TeamId;

    const humanObs = observeTeam(state, team);
    assertZeroLeakTeamObservation(state, team, humanObs);
    const oppObs = observeTeam(state, oppTeam);

    for (const s of humanObs.seats) {
      if (!session.lastMenus.has(s.id)) {
        session.lastMenus.set(s.id, curateActionMenu(s, teamSize));
      }
    }

    // Normalize orders from either object map `{ "0": { type: "go", x, z }, ... }` or array
    const orderEntries: Array<{ seatId: number | null; raw: Record<string, unknown>; index: number }> = [];
    if (Array.isArray(rawOrders)) {
      for (let i = 0; i < rawOrders.length; i++) {
        const entry = rawOrders[i];
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          const obj = entry as Record<string, unknown>;
          const sid =
            obj.seatId !== undefined ? Number(obj.seatId) : obj.id !== undefined ? Number(obj.id) : null;
          orderEntries.push({ seatId: sid, raw: obj, index: i });
        }
      }
    } else {
      let i = 0;
      for (const [k, v] of Object.entries(rawOrders as Record<string, unknown>)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          const sid = Number(k);
          orderEntries.push({
            seatId: Number.isInteger(sid) ? sid : null,
            raw: v as Record<string, unknown>,
            index: i++,
          });
        }
      }
    }

    const warnings: string[] = [];
    const decisionBySeat = new Map<number, SeatDecision>();

    for (const { seatId, raw, index } of orderEntries) {
      const targetSeat =
        seatId !== null
          ? humanObs.seats.find((s) => s.id === seatId)
          : humanObs.seats[index];

      if (!targetSeat) {
        warnings.push(`Order for seat ${String(seatId ?? index)} ignored: not on Ember team.`);
        continue;
      }

      let resolvedCmd: SeatCommand | null = null;
      if (raw.optionIndex !== undefined && raw.optionIndex !== null) {
        const idx = Number(raw.optionIndex);
        const menu = session.lastMenus.get(targetSeat.id) ?? [];
        const picked = Number.isInteger(idx) ? menu[idx] : undefined;
        if (picked) {
          const legal = targetSeat.options.find((o) => sameCommand(o, picked.command));
          if (legal) resolvedCmd = legal;
          else warnings.push(`Seat ${targetSeat.id}: optionIndex ${idx} not legal; degraded to wait.`);
        } else {
          warnings.push(`Seat ${targetSeat.id}: optionIndex ${String(raw.optionIndex)} out of range; degraded to wait.`);
        }
        if (!resolvedCmd) state.telemetry.illegalCommands[team] += 1;
      } else {
        const parsed = parseOrderCommand(raw);
        if (parsed) {
          const legal = targetSeat.options.find((o) => sameCommand(o, parsed));
          if (legal) {
            resolvedCmd = legal;
          } else {
            warnings.push(`Seat ${targetSeat.id}: illegal command ${JSON.stringify(parsed)}; degraded to wait.`);
            state.telemetry.illegalCommands[team] += 1;
          }
        } else {
          warnings.push(`Seat ${targetSeat.id}: unrecognized order format; degraded to wait.`);
          state.telemetry.illegalCommands[team] += 1;
        }
      }

      const rawMsg = typeof raw.message === 'string' ? raw.message.trim() : '';
      const message = rawMsg ? rawMsg.slice(0, MAX_RADIO_CHARS) : undefined;
      decisionBySeat.set(targetSeat.id, {
        command: resolvedCmd ?? { op: 'wait' },
        ...(message ? { message } : {}),
      });
    }

    const humanDecisions: SeatDecision[] = humanObs.seats.map(
      (s) => decisionBySeat.get(s.id) ?? { command: { op: 'wait' } }
    );

    const oppRes = session.opponentBot.decide(oppObs, oppObs.memory);
    if (oppRes.hasMemoryUpdate) setTeamMemory(state, oppTeam, oppRes.memory);
    if (!oppRes.ok) state.telemetry.faults[oppTeam] += oppRes.faults;
    else if (oppRes.illegalCommands > 0) {
      state.telemetry.illegalCommands[oppTeam] += oppRes.illegalCommands;
      state.telemetry.faults[oppTeam] += 1;
    }

    const allOrders: SeatDecision[] =
      team === 0 ? [...humanDecisions, ...oppRes.decisions] : [...oppRes.decisions, ...humanDecisions];

    const beatIndex = state.turn;
    const tickBefore = state.tick;
    const prevTiles = state.tiles.map((t) => ({ ...t }));
    const eventStart = state.events.length;

    const traceOrders: Record<string, SeatDecision> = {};
    for (let i = 0; i < humanObs.seats.length; i++) {
      traceOrders[String(humanObs.seats[i]!.id)] = humanDecisions[i]!;
    }
    const planNote =
      typeof args.planNote === 'string' && args.planNote.trim()
        ? args.planNote.trim().slice(0, 500)
        : undefined;
    session.actionTrace.push({
      beat: beatIndex,
      tick: tickBefore,
      orders: traceOrders,
      ...(planNote ? { planNote } : {}),
    });

    stepBeat(state, allOrders);
    const inv = checkInvariants(state);
    const frame = makeReplayFrame(state, beatIndex, prevTiles, allOrders, eventStart);
    session.frames.push(frame);

    if (state.done) {
      session.completedAt = new Date().toISOString();
      this.submitted = true;
    }

    const paths = this.persistLiveArtifacts(session);

    if (state.done) {
      session.opponentBot.dispose();
      const winner: TeamId | 'draw' =
        state.score[0] > state.score[1] ? 0 : state.score[1] > state.score[0] ? 1 : 'draw';
      const tb = computeFlagProgressTiebreak(state);
      return {
        ok: inv.ok,
        tool: 'ctf_live_step',
        data: {
          matchId: session.id,
          done: true,
          steppedBeat: beatIndex,
          beat: state.turn,
          totalBeats: session.totalBeats,
          tick: state.tick,
          score: [state.score[0], state.score[1]],
          winner,
          flagProgress: tb,
          finalHash: stateHash(state),
          beatEvents: frame.events,
          warnings,
          invariantCheck: inv,
          stats: {
            ember: summarizeTeamVerbs(state.telemetry, 0),
            tide: summarizeTeamVerbs(state.telemetry, 1),
          },
          submissionPath: paths.submissionPath,
          replayPath: paths.replayPath,
        },
        ...(inv.ok ? {} : { error: `Invariant failure: ${inv.violations.join('; ')}` }),
      };
    }

    return {
      ok: inv.ok,
      tool: 'ctf_live_step',
      data: {
        ...this.buildLiveObservationPayload(session),
        steppedBeat: beatIndex,
        beatEvents: frame.events,
        warnings,
        invariantCheck: inv,
        submissionPath: paths.submissionPath,
        replayPath: paths.replayPath,
      },
      ...(inv.ok ? {} : { error: `Invariant failure: ${inv.violations.join('; ')}` }),
    };
  }
}

// ============================================================================
// Shared JSON-RPC 2.0 MCP Protocol Handler (Used by Both HTTP and Stdio)
// ============================================================================

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export function handleMcpJsonRpc(
  runtime: CtfEpisodeRuntime,
  req: JsonRpcRequest
): JsonRpcResponse | null {
  const isNotification = req.id === undefined;
  const id = req.id !== undefined ? req.id : null;

  if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
    return null;
  }

  if (req.method === 'initialize') {
    const clientProto =
      req.params && typeof req.params.protocolVersion === 'string' && req.params.protocolVersion.trim()
        ? req.params.protocolVersion.trim()
        : '2025-03-26';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: clientProto,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'banner-run-ctf', version: '1.0.0' },
      },
    };
  }

  if (req.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (req.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: runtime.tools },
    };
  }

  if (req.method === 'tools/call') {
    const params = req.params ?? {};
    const toolName = typeof params.name === 'string' ? params.name : '';
    const toolArgs = params.arguments ?? {};
    try {
      const { result } = runtime.callToolAndJournal(toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          isError: !result.ok,
        },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  if (isNotification) return null;
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: -32601,
      message: `Method not found: ${req.method}`,
    },
  };
}

// ============================================================================
// Transport 1: MCP Streamable HTTP (`stateless_http`, `json_response`) + /finalize
// ============================================================================

export interface HttpMcpServerHandle {
  server: Server;
  runtime: CtfEpisodeRuntime;
  token: string;
  tokenPath: string;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

function readHttpBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        rejectBody(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectBody);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders?: Record<string, string>): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body, 'utf8')),
    ...(extraHeaders ?? {}),
  });
  res.end(body);
}

function constantTimeBearerCheck(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader) return false;
  const expected = Buffer.from(`Bearer ${expectedToken}`, 'utf8');
  const actual = Buffer.from(authHeader, 'utf8');
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

export async function startHttpMcpServer(opts: CtfRuntimeOptions & { host?: string; port?: number } = {}): Promise<HttpMcpServerHandle> {
  const runtime = new CtfEpisodeRuntime(opts);
  const host = opts.host ?? '0.0.0.0';
  const requestedPort = opts.port ?? 8765;

  const token = randomBytes(32).toString('base64url');
  const tokenPath = resolve(runtime.outputDir, '.collector-token');
  writeFileSync(tokenPath, token, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(tokenPath, 0o600);
  } catch {
    // Best-effort chmod on non-POSIX
  }

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const urlPath = (req.url ?? '/').split('?')[0]!;
    const method = (req.method ?? 'GET').toUpperCase();

    if (urlPath === '/health' && method === 'GET') {
      sendJson(res, 200, { ok: true, mode: runtime.mode, calls: runtime.calls });
      return;
    }

    if (urlPath === '/finalize' && method === 'POST') {
      const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
      if (!constantTimeBearerCheck(auth, token)) {
        sendJson(res, 403, { error: 'Collector authorization required' });
        return;
      }
      try {
        await readHttpBody(req, 65_536);
      } catch {
        // Ignore empty/malformed body on finalize
      }
      const fin = runtime.finalizeEpisode();
      sendJson(res, 200, { ok: true, stop_reason: fin.stop_reason });
      return;
    }

    if (urlPath === '/mcp') {
      if (method === 'GET') {
        res.writeHead(405, { Allow: 'POST, DELETE', 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Method Not Allowed' }));
        return;
      }
      if (method === 'DELETE') {
        sendJson(res, 200, { ok: true });
        return;
      }
      if (method !== 'POST') {
        res.writeHead(405, { Allow: 'POST, DELETE' });
        res.end();
        return;
      }

      let rawBody = '';
      try {
        rawBody = await readHttpBody(req, MAX_HTTP_BODY_BYTES);
      } catch (err) {
        sendJson(res, 413, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32000, message: err instanceof Error ? err.message : 'Body read error' },
        });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch (err) {
        sendJson(res, 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `Parse error: ${err instanceof Error ? err.message : String(err)}` },
        });
        return;
      }

      if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
          sendJson(res, 400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Invalid Request: empty batch' },
          });
          return;
        }
        const responses: JsonRpcResponse[] = [];
        for (const item of parsed) {
          if (!item || typeof item !== 'object' || typeof (item as JsonRpcRequest).method !== 'string') {
            responses.push({
              jsonrpc: '2.0',
              id: null,
              error: { code: -32600, message: 'Invalid Request' },
            });
            continue;
          }
          const resp = handleMcpJsonRpc(runtime, item as JsonRpcRequest);
          if (resp) responses.push(resp);
        }
        if (responses.length === 0) {
          res.writeHead(202);
          res.end();
          return;
        }
        sendJson(res, 200, responses);
        return;
      }

      if (!parsed || typeof parsed !== 'object' || typeof (parsed as JsonRpcRequest).method !== 'string') {
        sendJson(res, 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid Request' },
        });
        return;
      }

      const resp = handleMcpJsonRpc(runtime, parsed as JsonRpcRequest);
      if (!resp) {
        res.writeHead(202);
        res.end();
        return;
      }
      sendJson(res, 200, resp);
      return;
    }

    sendJson(res, 404, { error: 'Not Found' });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(requestedPort, host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  const connectHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;

  return {
    server,
    runtime,
    token,
    tokenPath,
    host,
    port: actualPort,
    url: `http://${connectHost}:${actualPort}/mcp`,
    close: async () => {
      runtime.dispose();
      await new Promise<void>((resClose) => server.close(() => resClose()));
    },
  };
}

// ============================================================================
// Transport 2: Stdio JSON-RPC 2.0 Server
// ============================================================================

export class CtfStdioMcpServer {
  readonly runtime: CtfEpisodeRuntime;
  private readonly input: Readable;
  private readonly output: Writable;
  private buffer = '';
  private useContentLengthFraming = false;
  private closed = false;

  constructor(
    runtime: CtfEpisodeRuntime,
    input: Readable = process.stdin,
    output: Writable = process.stdout
  ) {
    this.runtime = runtime;
    this.input = input;
    this.output = output;
  }

  start(): void {
    this.input.setEncoding('utf-8');
    this.input.on('data', (chunk: string) => {
      if (this.closed) return;
      this.buffer += chunk;
      this.drainBuffer();
    });
    this.input.on('end', () => this.close());
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.runtime.dispose();
  }

  private writeMessage(msg: JsonRpcResponse): void {
    if (this.closed) return;
    const payload = JSON.stringify(msg);
    if (this.useContentLengthFraming) {
      const len = Buffer.byteLength(payload, 'utf-8');
      this.output.write(`Content-Length: ${len}\r\n\r\n${payload}`);
    } else {
      this.output.write(`${payload}\n`);
    }
  }

  private drainBuffer(): void {
    while (this.buffer.length > 0) {
      const trimmedStart = this.buffer.trimStart();
      if (!trimmedStart) {
        this.buffer = '';
        return;
      }
      if (trimmedStart.startsWith('Content-Length:')) {
        this.useContentLengthFraming = true;
        const headerEnd = this.buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        const header = this.buffer.slice(0, headerEnd);
        const match = header.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          this.buffer = this.buffer.slice(headerEnd + 4);
          continue;
        }
        const contentLength = Number(match[1]);
        const bodyBuf = Buffer.from(this.buffer.slice(headerEnd + 4), 'utf-8');
        if (bodyBuf.length < contentLength) return;
        const msgStr = bodyBuf.subarray(0, contentLength).toString('utf-8');
        this.buffer = bodyBuf.subarray(contentLength).toString('utf-8');
        this.handleRawLine(msgStr);
        continue;
      }
      const nlIdx = this.buffer.indexOf('\n');
      if (nlIdx === -1) return;
      const line = this.buffer.slice(0, nlIdx).trim();
      this.buffer = this.buffer.slice(nlIdx + 1);
      if (line) this.handleRawLine(line);
    }
  }

  private handleRawLine(line: string): void {
    let req: JsonRpcRequest;
    try {
      req = JSON.parse(line) as JsonRpcRequest;
    } catch (err) {
      this.writeMessage({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Parse error: ${err instanceof Error ? err.message : String(err)}` },
      });
      return;
    }
    const resp = handleMcpJsonRpc(this.runtime, req);
    if (resp) this.writeMessage(resp);
  }
}

// ============================================================================
// Collector `finalize` Client Helper
// ============================================================================

export async function runFinalizeClient(opts: { outputDir: string; port: number; host?: string }): Promise<{ status: number; body: string }> {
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
      }
    );
    req.on('error', rejectReq);
    req.write(payload);
    req.end();
  });
}

// ============================================================================
// CLI Entrypoint (`serve` | `finalize` | `stdio` / `--stdio`)
// ============================================================================

interface ParsedCli {
  command: 'serve' | 'finalize' | 'stdio';
  host: string;
  port: number;
  outputDir: string;
  mode: ServerMode;
  opponent: string;
  seed: number;
  map: MapFamily;
  beats: number;
  teamSize: TeamSize;
  pureRules: boolean;
}

export function parseCli(argv: readonly string[]): ParsedCli {
  let command: 'serve' | 'finalize' | 'stdio' = 'stdio';
  let startIdx = 0;

  if (argv[0] === 'serve' || argv[0] === 'finalize' || argv[0] === 'stdio') {
    command = argv[0];
    startIdx = 1;
  }

  const flags: Record<string, string> = {};
  for (let i = startIdx; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--stdio') {
      command = 'stdio';
      continue;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[a.slice(2)] = next;
          i++;
        } else {
          flags[a.slice(2)] = 'true';
        }
      }
    }
  }

  const modeRaw = flags.mode ?? 'all';
  const mode: ServerMode = modeRaw === 'arena' || modeRaw === 'live' ? modeRaw : 'all';
  const mapRaw = flags.map ?? flags.family ?? 'broken_river';
  const map: MapFamily = isMapFamily(mapRaw) ? mapRaw : 'broken_river';
  const tsNum = Number(flags['team-size'] ?? flags.teamSize ?? 4);
  const teamSize: TeamSize = isTeamSize(tsNum) ? tsNum : 4;
  const beatsNum = Number(flags.beats ?? 30);
  const beats = Number.isSafeInteger(beatsNum) && beatsNum > 0 ? beatsNum : 30;
  const seedNum = Number(flags.seed ?? 404);
  const seed = Number.isSafeInteger(seedNum) ? seedNum : 404;
  const portNum = Number(flags.port ?? 8765);
  const port = Number.isSafeInteger(portNum) && portNum >= 0 ? portNum : 8765;
  const pureRules = flags['pure-rules'] === 'false' ? false : true;

  return {
    command,
    host: flags.host ?? '0.0.0.0',
    port,
    outputDir: resolve(flags.output ?? process.env.CTF_OUTPUT ?? '/episode'),
    mode,
    opponent: flags.opponent ?? 'adaptive_tactician',
    seed,
    map,
    beats,
    teamSize,
    pureRules,
  };
}

const isDirectMain =
  typeof process !== 'undefined' &&
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectMain) {
  const cli = parseCli(process.argv.slice(2));
  if (cli.command === 'finalize') {
    runFinalizeClient({
      outputDir: cli.outputDir,
      port: cli.port,
      host: cli.host === '0.0.0.0' ? '127.0.0.1' : cli.host,
    })
      .then((res) => {
        process.stdout.write(`${res.body}\n`);
        process.exit(res.status >= 200 && res.status < 300 ? 0 : 1);
      })
      .catch((err) => {
        process.stderr.write(`finalize failed: ${err instanceof Error ? err.message : String(err)}\n`);
        process.exit(1);
      });
  } else if (cli.command === 'serve') {
    startHttpMcpServer({
      host: cli.host,
      port: cli.port,
      outputDir: cli.outputDir,
      mode: cli.mode,
      opponent: cli.opponent,
      seed: cli.seed,
      map: cli.map,
      beats: cli.beats,
      teamSize: cli.teamSize,
      pureRules: cli.pureRules,
    })
      .then((handle) => {
        const shutdown = () => {
          handle.close().finally(() => process.exit(0));
        };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
        process.stderr.write(
          `banner-run-ctf MCP server listening on ${handle.url} (mode=${cli.mode}, output=${cli.outputDir})\n`
        );
      })
      .catch((err) => {
        process.stderr.write(`serve failed: ${err instanceof Error ? err.message : String(err)}\n`);
        process.exit(1);
      });
  } else {
    const runtime = new CtfEpisodeRuntime({
      outputDir: cli.outputDir,
      mode: cli.mode,
      opponent: cli.opponent,
      seed: cli.seed,
      map: cli.map,
      beats: cli.beats,
      teamSize: cli.teamSize,
      pureRules: cli.pureRules,
    });
    const stdioServer = new CtfStdioMcpServer(runtime);
    stdioServer.start();
  }
}
