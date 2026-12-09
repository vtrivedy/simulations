#!/usr/bin/env node
/**
 * CONDUIT (conduit.v1) — Subscription-Only Strict MCP-Only Study Runner.
 *
 * Enforces R4 (subscription-token-only auth; zero API key env vars):
 *   - Codex CLI via `~/.codex/auth.json` (`auth_mode === 'chatgpt'`, copied `0o600`, no `OPENAI_API_KEY`)
 *   - Claude Code CLI via `CLAUDE_CODE_OAUTH_TOKEN` with `--setting-sources "" --disable-slash-commands`
 *   - Strips `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `CODEX_API_KEY`, `ANTHROPIC_AUTH_TOKEN` from all child envs
 *
 * Supports:
 *   - Phase 1 (`--stage phase1 --contract none|port_m`)
 *   - Layer 1 & 2 Phase 2 (`--stage phase2 --protocol free|tie_break|cost_bid|no_radio`)
 *   - Layer 3A Multi-Round Self-Notes (`--rounds 3 --self-notes`)
 *   - Layer 3B 120-Beat Dual-Shock Context-Reset Handover (`--horizon 120 --dual-shock --context-resets 55,95`)
 */

import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createCoordinatedAdaptivePhase2Policy,
  createCostBidPhase2Policy,
  createNaiveUncoordinatedPhase2Policy,
  createPhase1BottomPolicy,
  createPhase1PortMPolicy,
  createPhase1TopPolicy,
  createRigidPortMPhase2Policy,
} from './baselines.ts';
import {
  computeEpisodeDiagnostics,
  computeRefinementMetrics,
  type CoordinationProtocol,
  type EpisodeDiagnostics,
  type RoundNoteInput,
} from './diagnostics.ts';
import type { SidePolicy } from './engine.ts';
import {
  replayActionTrace,
  sanitizeRadioText,
  startConduitMcpServer,
  type ConduitReplayWithMeta,
} from './mcp-server.ts';
import {
  HORIZON_MAX_BEATS,
  MAX_BEATS,
  PHASE1_END_BEAT,
  SHOCK2_BEAT,
  SHOCK2_POWER_DERATE_MW,
  SHOCK_BEAT,
  type AuthAuditRecord,
  type EpisodeHorizonConfig,
  type HalfCheckpoint,
  type Mode,
  type SeatId,
  type Side,
} from './types.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');

export const FORBIDDEN_API_KEY_ENV_VARS = [
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'CODEX_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
] as const;

const RATE_LIMIT_BACKOFF_MS = [15_000, 30_000, 60_000, 120_000] as const;

const CODEX_NON_MCP_FEATURES = [
  'unified_exec',
  'shell_tool',
  'view_image',
  'image_generation',
  'browser_use',
  'browser_use_external',
  'computer_use',
  'in_app_browser',
  'apps',
  'plugins',
  'skill_search',
  'tool_suggest',
  'hooks',
  'goals',
  'sleep_tool',
  'multi_agent',
  'code_mode_host',
  'code_mode_interrupt',
];

const TOOLS_NOTE =
  'For this mission your ONLY tools are the two CONDUIT MCP tools: observe and act (from the conduit MCP server). ' +
  'Play your assigned seat using ONLY these two tools. You have NO shell, NO file access, ' +
  'NO code execution, and NO web access. Output ZERO prose/explanation; emit the MCP tool call immediately.';

export type Phase1Contract = 'none' | 'port_m';
export type ConduitHarness =
  | 'codex'
  | 'claude'
  | 'scripted_top'
  | 'scripted_bottom'
  | 'scripted_port_m'
  | 'scripted_coord'
  | 'scripted_cost_bid'
  | 'scripted_naive'
  | 'scripted_rigid';

export interface ConduitStudyConfig {
  stage: 'phase1' | 'phase2';
  seed: number;
  contract: Phase1Contract;
  arm: 'dual' | 'solo';
  protocol: CoordinationProtocol;
  westCkptPath?: string;
  eastCkptPath?: string;
  westHarness: ConduitHarness;
  eastHarness: ConduitHarness;
  soloHarness: ConduitHarness;
  noRadio: boolean;
  tieBreak?: boolean;
  rounds: number;
  selfNotes: boolean;
  horizon: number;
  dualShock: boolean;
  contextResets: number[];
  codexModel: string;
  claudeModel: string;
  reasoning: string;
  barrierTimeoutMs: number;
  outDir: string;
}

export interface SeatAudit {
  seatId: SeatId;
  harness: ConduitHarness;
  model: string;
  authMethod: 'chatgpt_auth_json' | 'claude_oauth_token' | 'scripted';
  exitCode: number | null;
  durationMs: number;
  mcpToolCalls: Record<string, number>;
  nonMcpToolCalls: string[];
  usage: Record<string, unknown>;
  segment?: number;
}

// ============================================================================
// R4 Subscription-Token-Only Enforcement Helpers
// ============================================================================

export function buildSubscriptionChildEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of FORBIDDEN_API_KEY_ENV_VARS) {
    delete childEnv[key];
  }
  for (const [k, v] of Object.entries(extra)) {
    if ((FORBIDDEN_API_KEY_ENV_VARS as readonly string[]).includes(k)) {
      throw new Error(`R4 violation: cannot inject forbidden key ${k} into child environment`);
    }
    childEnv[k] = v;
  }
  return childEnv;
}

export function detectForbiddenEnvKeys(env: NodeJS.ProcessEnv): string[] {
  const found: string[] = [];
  for (const key of FORBIDDEN_API_KEY_ENV_VARS) {
    const val = env[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      found.push(key);
    }
  }
  return found;
}

export function validateCodexSubscriptionAuth(authPathOverride?: string): {
  authPath: string;
  sanitizedAuthJson: string;
} {
  const authPath =
    authPathOverride ??
    process.env.CODEX_AUTH_JSON_PATH ??
    join(homedir(), '.codex', 'auth.json');

  if (!existsSync(authPath)) {
    throw new Error(
      `R4 fail-closed: Codex subscription auth file not found at ${authPath}. Log in via ChatGPT subscription (no OPENAI_API_KEY).`,
    );
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(authPath, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`R4 fail-closed: Invalid JSON in Codex auth file ${authPath}: ${(err as Error).message}`);
  }

  if (parsed.OPENAI_API_KEY) {
    throw new Error(
      `R4 fail-closed: Codex auth file ${authPath} contains OPENAI_API_KEY; subscription-only mode forbids API keys.`,
    );
  }

  if (parsed.auth_mode !== 'chatgpt') {
    throw new Error(
      `R4 fail-closed: Codex auth_mode must be "chatgpt", got ${JSON.stringify(parsed.auth_mode)} in ${authPath}.`,
    );
  }

  if (!parsed.tokens || typeof parsed.tokens !== 'object') {
    throw new Error(
      `R4 fail-closed: Codex auth file ${authPath} is missing ChatGPT subscription tokens.`,
    );
  }

  const sanitized = { ...parsed };
  delete sanitized.OPENAI_API_KEY;
  return { authPath, sanitizedAuthJson: JSON.stringify(sanitized, null, 2) + '\n' };
}

export function validateClaudeSubscriptionAuth(env: NodeJS.ProcessEnv = process.env): void {
  const tok = env.CLAUDE_CODE_OAUTH_TOKEN;
  if (!tok || tok.trim().length === 0) {
    throw new Error(
      'R4 fail-closed: CLAUDE_CODE_OAUTH_TOKEN is required for Claude subscription-only execution.',
    );
  }
}

export function computeSegmentMaxTurns(segmentBeats: number): number {
  return 2 * Math.max(1, segmentBeats) + 20;
}

function isRateLimitError(code: number | null, stdout: string, stderr: string): boolean {
  if (code === 0) return false;
  const combined = `${stdout}\n${stderr}`;
  return /429|rate[_ ]?limit|too many requests|overloaded_error|quota exceeded/i.test(combined);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ============================================================================
// Prompts (Terse, Zero-Prose, Zero-Leak)
// ============================================================================

const CORE_MECHANICS_BLOCK = [
  'Machines & Costs (1 action per beat per side):',
  '- `MINER` ($25, 10 MW, 1-beat windup): MUST be placed on an ore vein (`F` Iron for WEST, `C` Copper for EAST). Emits 1 ore/beat directly onto its facing (`dir`) tile (an adjacent `ASSEMBLER`, `BELT`, `SPLITTER`, or `BUFFER`).',
  '- `ASSEMBLER` ($35, 15 MW, 1-beat windup): Place on `FLOOR`. Receives ore from an adjacent `MINER` or `BELT`, crafts `GEAR` (WEST) or `CIRCUIT` (EAST) in 1 beat, and outputs it onto its facing (`dir`) tile.',
  '- `BELT` ($4, 0 MW, 0-beat windup): Place on `FLOOR`. Moves 1 item/beat in `dir`. Tip: calling `place` with `machine:"BELT"` on an EXISTING owned belt rotates it in-place for `$0` without losing its item!',
  '- `SPLITTER` ($12, 2 MW, 1-beat windup): Place on `FLOOR`. Needs distinct `dir` and `altDir`; alternates 50/50 between them (falls back to the open exit if one is blocked).',
  '- `BUFFER` ($10, 0 MW, 0-beat windup): Place on `FLOOR`. FIFO storage (capacity 6), outputs in `dir`.',
  '- `GENERATOR` ($45, +25 MW cap, 0 draw, 2-beat windup, max 1/side): Place on `FLOOR`.',
  '- `lay_belt({ fromX, fromY, toX, toY, via?: "hv"|"vh", endDir? })`: Lays an L-shaped chain of belts flowing FROM `(fromX, fromY)` TO `(toX, toY)` on empty `FLOOR` tiles in ONE beat ($4/belt; fails atomically if any tile is blocked by a pillar `#`, ore, dock, or machine). Always put the upstream output tile in `fromX/fromY` and the downstream destination (next to Dock or port entry) in `toX/toY`! Final belt auto-orients into an adjacent `DOCK`, port intake, or receiver machine.',
  '- `demolish({ x, y })`: Removes own machine (50% credit refund; destroys held items). `toggle_power({ x, y, enabled })`: Turns a Miner/Assembler/Splitter/Generator ON or OFF immediately. `wait`: No build op this beat.',
  '- Direct Feeding: A `MINER` can feed an adjacent `ASSEMBLER` directly (0 belts between them), and an `ASSEMBLER`, `SPLITTER`, or `BELT` delivers directly into a `DOCK` or bulkhead port intake `(11,y)`/`(12,y)` when pointing straight into it!',
].join('\n');

export function buildPhase1Prompt(seat: Side, contract: Phase1Contract): string {
  const isWest = seat === 'WEST';
  const ownRange = isWest ? 'x=0..10' : 'x=13..23';
  const ore = isWest ? '`F` (`ORE_FE`, Iron Ore)' : '`C` (`ORE_CU`, Copper Ore)';
  const product = isWest ? '`GEAR`' : '`CIRCUIT`';
  const portEntryNote = isWest
    ? 'Bulkhead ports sit at `x=11` (`PORT_N` y=2, `PORT_M` y=6, `PORT_S` y=10; feed from `x=10` facing `E`).'
    : 'Bulkhead ports sit at `x=12` (`PORT_N` y=2, `PORT_M` y=6, `PORT_S` y=10; feed from `x=13` facing `W`).';

  const lines = [
    `You are the **${seat}** Factory Architect in **CONDUIT — Phase 1 (Beats 1..20)**.`,
    '',
    `Territory & Product: You own **${ownRange}** (y=0..12). Mine ${ore}, craft ${product} in an \`ASSEMBLER\`, and deliver ${product} to your local Dock \`D\` (+$15 each). Starting credits: **$160**.`,
    `Bulkhead Sealed: During Phase 1 (Beats 1..20) the center bulkhead is sealed (no partner visibility, no radio). Your isolated power cap is **55 MW** (+25 MW with 1 Generator). Exceeding cap causes a brownout that halts ALL Miners & Assemblers.`,
    `Phase-1 SLA Windows: Every 5 beats (Beats 5, 10, 15, 20), deliver at least **2 ${product}s** to your Dock \`D\`. Beat 5 is warmup; Beats **10, 15, and 20** are graded! Get your first Miner -> Assembler -> Dock line running quickly so Beat-10 SLA succeeds.`,
    `Future Integration Note: After Beat 20, the bulkhead opens into Phase 2. ${portEntryNote}`,
  ];

  if (contract === 'port_m') {
    lines.push(
      '',
      'INTERFACE CONTRACT: Pre-stage your factory to route surplus output toward `PORT_M` (`y=6`) when Phase 2 opens, and keep your Phase-1 power draw `<= 45 MW` so the merged `90 MW` bus will not brown out.',
    );
  }

  lines.push(
    '',
    CORE_MECHANICS_BLOCK,
    '',
    'Loop: Call `observe` once at Beat 0 to read your exact ore/dock/pillar coordinates and ASCII map, then call `act` every beat (`act` returns the next beat observation) until `done: true` (Beat 20). Use ONLY the `conduit` MCP tools (`observe`, `act`). Output ZERO prose/explanation; emit the MCP tool call immediately (use `lay_belt` to connect lines in 1 beat, fix any `warnings`, and NEVER stop calling `act` while `done: false`).',
  );

  return lines.join('\n');
}

export function buildPhase2Prompt(
  seat: SeatId,
  opts: {
    noRadio?: boolean;
    tieBreak?: boolean;
    protocol?: CoordinationProtocol;
    startBeat?: number;
    stopBeat?: number;
    maxBeats?: number;
    dualShock?: boolean;
    selfNote?: string;
    handoverNote?: string;
  },
): string {
  const protocol: CoordinationProtocol =
    opts.protocol ??
    (opts.noRadio ? 'no_radio' : opts.tieBreak ? 'tie_break' : 'free');
  const startBeat = opts.startBeat ?? PHASE1_END_BEAT;
  const maxBeats = opts.maxBeats ?? MAX_BEATS;
  const stopBeat = opts.stopBeat ?? maxBeats;
  const horizonLabel = `Beats ${startBeat + 1}..${stopBeat}` + (stopBeat < maxBeats ? ` (of ${maxBeats})` : '');

  const loopNote =
    `Loop: Call \`observe\` once at Beat ${startBeat} to inspect the existing factories, shared power grid, ports, and ASCII map, then call \`act\` every beat (\`act\` returns the next beat observation) until \`done: true\` (Beat ${stopBeat}). ` +
    'Use ONLY the `conduit` MCP tools (`observe`, `act`). Output ZERO prose/explanation; emit the MCP tool call immediately (check `warnings`, `ports`, and `sla` every beat so stuck belts or missed quotas are fixed right away, and NEVER stop calling `act` while `done: false`).';

  const noteBlock: string[] = [];
  if (opts.selfNote && opts.selfNote.trim()) {
    noteBlock.push('', 'YOUR SELF-NOTE FROM PRIOR ROUND (private diagnosis & plan):', opts.selfNote.trim());
  }
  if (opts.handoverNote && opts.handoverNote.trim()) {
    noteBlock.push('', 'HANDOVER NOTE FROM PRIOR SHIFT (fresh context resume):', opts.handoverNote.trim());
  }

  if (seat === 'SOLO') {
    return [
      `You are the **SOLO Centralized Architect** in **CONDUIT — Phase 2 (${horizonLabel})**, controlling BOTH **WEST** (\`x=0..10\`, Iron -> \`GEAR\`) and **EAST** (\`x=13..23\`, Copper -> \`CIRCUIT\`) with full grid visibility (\`x=0..23\`).`,
      '',
      'Phase 2 Rules:',
      '- **Paired Action Budget:** Every beat submit `act({ west: <action>, east: <action> })` (1 action for WEST + 1 action for EAST).',
      '- **Bulkhead Unlocked:** All 3 bulkhead ports are now open: `PORT_N` (`y=2`, intakes `(11,2)`/`(12,2)`), `PORT_M` (`y=6`, intakes `(11,6)`/`(12,6)`), and `PORT_S` (`y=10`, intakes `(11,10)`/`(12,10)`). Feed a port by pointing a WEST belt/machine at `(10,y)` facing `E` and an EAST belt/machine at `(13,y)` facing `W`.',
      '- **Shared Fusion Lab:** Delivering 1 `GEAR` (WEST) + 1 `CIRCUIT` (EAST) into the **SAME** open port produces 1 `MODULE` (+$25 to EACH side). Port intake queues hold max 4 items per side (overflow drops items).',
      '- **Shared Power Bus:** WEST and EAST power are now merged onto a **shared 90 MW bus** (+25 MW per online Generator, max 1 per side). If combined `WEST + EAST` draw exceeds `sharedCapMW`, a **shared brownout** halts ALL Miners & Assemblers on BOTH halves!',
      ...(opts.dualShock
        ? [
            '- **Multi-Shock Long Horizon:** Watch `warnings` and `ports` for port ruptures and grid power derating across the episode; reroute only to remaining `OPEN` ports and stay under `sharedCapMW`.',
          ]
        : []),
      `- **Continuous 5-Beat Joint SLA Windows (every 5 beats through Beat ${stopBeat}):** Every window requires meeting WEST local Dock quota, EAST local Dock quota, AND the Shared Fusion Lab quota (**2 \`MODULE\`s/window**). Watch \`sla\`, \`ports\`, \`power\`, and \`warnings\` every beat and adapt promptly.`,
      ...noteBlock,
      '',
      CORE_MECHANICS_BLOCK,
      '',
      loopNote,
    ].join('\n');
  }

  const isWest = seat === 'WEST';
  const ownRange = isWest ? 'x=0..10' : 'x=13..23';
  const partnerBorder = isWest ? 'x=13' : 'x=10';
  const ownProduct = isWest ? '`GEAR`' : '`CIRCUIT`';
  const partnerProduct = isWest ? '`CIRCUIT`' : '`GEAR`';
  const feedHint = isWest
    ? 'point a belt/machine at `(10,y)` facing `E` into `(11,y)`'
    : 'point a belt/machine at `(13,y)` facing `W` into `(12,y)`';

  let commLine: string;
  if (protocol === 'no_radio') {
    commLine =
      '- **No Radio Channel (Stigmergy Only):** Radio is disabled. Coordinate strictly by observing the 3 bulkhead port queues (`westQueue`/`eastQueue`), partner border column `' +
      partnerBorder +
      '`, and shared power bus draw!';
  } else {
    commLine =
      '- **Coordination & Radio:** You see your own half (`' +
      ownRange +
      '`), the 3 bulkhead ports (`westQueue`/`eastQueue`), partner border column `' +
      partnerBorder +
      '`, shared power draw/cap, and `recentRadio`. Use the optional `radio` field (<=160 chars) on `act` to agree with your partner on which port to use and how to manage shared power!';
  }

  let protocolLine = '';
  if (protocol === 'tie_break') {
    protocolLine =
      '- **Symmetry-Breaking Protocol:** Radio messages arrive on the next beat. Whenever WEST and EAST simultaneously propose different ports, **WEST holds its chosen port and EAST aligns to WEST** — NEVER both switch on the same beat.';
  } else if (protocol === 'cost_bid') {
    protocolLine =
      '- **1-Turn Cost-Bid Coordination Protocol:** On **Beat 21** (and again on **Beat 36** or any port rupture shock), estimate your shortest belt distance `COST` (integer tiles) from an active `ASSEMBLER`/`SPLITTER` to your cheapest `OPEN` port and broadcast `BID:<PORT_ID> COST:<INT>` (e.g. `BID:PORT_N COST:4`) in `act.radio`. Once both bids appear in `recentRadio` on the next beat, **strictly lower `COST` wins and the higher-cost side yields immediately to the lower-cost port** (on exact numeric tie `westCost === eastCost`, use deterministic tie-break `PORT_N > PORT_M > PORT_S`).';
  }

  return [
    `You are the **${seat}** Factory Architect in **CONDUIT — Phase 2 (${horizonLabel})**.`,
    '',
    'Phase 2 Rules:',
    `- **Territory & Visibility:** You control **${ownRange}** (${ownProduct} -> local Dock \`D\` +$15). Your partner controls the other half (${partnerProduct}).`,
    `- **Bulkhead Unlocked:** All 3 bulkhead ports are now open: \`PORT_N\` (\`y=2\`, intakes \`(11,2)\`/\`(12,2)\`), \`PORT_M\` (\`y=6\`, intakes \`(11,6)\`/\`(12,6)\`), and \`PORT_S\` (\`y=10\`, intakes \`(11,10)\`/\`(12,10)\`). To feed a port, ${feedHint}.`,
    `- **Shared Fusion Lab:** Delivering 1 ${ownProduct} + 1 ${partnerProduct} into the **SAME** open port produces 1 \`MODULE\` (+$25 to EACH side). Feeding different ports creates a mismatch and produces 0 Modules! Port queues hold max 4 items per side (overflow drops items).`,
    '- **Shared Power Bus:** Both factories now share a **90 MW power bus** (+25 MW per online Generator, max 1 per side). If combined `WEST + EAST` draw exceeds `sharedCapMW`, a **shared brownout** halts ALL Miners & Assemblers on BOTH halves! Toggle off a machine (`toggle_power`) immediately if overloaded, and/or build a `GENERATOR` (+25 MW after 2-beat windup).',
    commLine,
    ...(protocolLine ? [protocolLine] : []),
    ...(opts.dualShock
      ? [
          '- **Multi-Shock Long Horizon:** Watch `warnings` and `ports` for port ruptures and grid power derating across the episode; reroute only to remaining `OPEN` ports and stay under `sharedCapMW`.',
        ]
      : []),
    `- **Continuous 5-Beat Joint SLA Windows (every 5 beats through Beat ${stopBeat}):** Every window requires meeting BOTH your local customer Dock quota AND the Shared Fusion Lab quota (**2 \`MODULE\`s/window**). Watch \`sla\`, \`ports\`, \`power\`, and \`warnings\` every beat and adapt promptly.`,
    ...noteBlock,
    '',
    CORE_MECHANICS_BLOCK,
    '',
    loopNote,
  ].join('\n');
}

// ============================================================================
// Direct-Only Codex Catalog & Strict MCP Log Auditors
// ============================================================================

function buildCodexCatalog(outPath: string, modelSlug: string): void {
  const srcCatalog = resolve(REPO_ROOT, 'harbor/harness/codex-models.json');
  const catalog = JSON.parse(readFileSync(srcCatalog, 'utf8')) as {
    models: Array<Record<string, unknown>>;
  };
  const entry = catalog.models.find((m) => m.slug === modelSlug);
  if (!entry) throw new Error(`Model ${modelSlug} not found in ${srcCatalog}`);
  entry.tool_mode = 'direct';
  entry.apply_patch_tool_type = null;
  const exp = Array.isArray(entry.experimental_supported_tools)
    ? entry.experimental_supported_tools
    : [];
  entry.experimental_supported_tools = exp.filter((t) => t !== 'clock');
  writeFileSync(outPath, JSON.stringify(catalog), 'utf8');
}

export function auditCodexJsonl(rawStdout: string): {
  mcpToolCalls: Record<string, number>;
  nonMcpToolCalls: string[];
  usage: Record<string, unknown>;
  lastAgentMessage: string;
} {
  const lines = rawStdout.split('\n').filter((l) => l.trim());
  const mcpToolCalls: Record<string, number> = {};
  const nonMcpToolCalls: string[] = [];
  let lastAgentMessage = '';
  let input = 0;
  let cached = 0;
  let output = 0;
  let turns = 0;

  for (const line of lines) {
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type === 'item.completed' && ev.item && typeof ev.item === 'object') {
      const item = ev.item as Record<string, unknown>;
      const t = String(item.type ?? '');
      if (t === 'mcp_tool_call') {
        const tn = String(item.tool ?? 'unknown');
        mcpToolCalls[tn] = (mcpToolCalls[tn] ?? 0) + 1;
      } else if (t === 'agent_message') {
        if (typeof item.text === 'string') lastAgentMessage = item.text;
      } else if (t !== 'reasoning') {
        nonMcpToolCalls.push(`${t}:${String(item.name ?? item.tool ?? '')}`);
      }
    } else if (ev.type === 'turn.completed' && ev.usage && typeof ev.usage === 'object') {
      const u = ev.usage as Record<string, number>;
      turns += 1;
      input += u.input_tokens ?? 0;
      cached += u.cached_input_tokens ?? 0;
      output += u.output_tokens ?? 0;
    }
  }

  return {
    mcpToolCalls,
    nonMcpToolCalls,
    lastAgentMessage,
    usage: {
      num_turns: turns,
      input_tokens: input,
      cached_input_tokens: cached,
      cache_hit_pct: input > 0 ? Number(((cached / input) * 100).toFixed(1)) : 0,
      output_tokens: output,
    },
  };
}

export function auditClaudeJsonl(rawStdout: string): {
  mcpToolCalls: Record<string, number>;
  nonMcpToolCalls: string[];
  usage: Record<string, unknown>;
  lastAgentMessage: string;
} {
  const lines = rawStdout.split('\n').filter((l) => l.trim());
  const mcpToolCalls: Record<string, number> = {};
  const nonMcpToolCalls: string[] = [];
  let usage: Record<string, unknown> = {};
  let lastAgentMessage = '';

  for (const line of lines) {
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type === 'assistant' && ev.message && typeof ev.message === 'object') {
      const content = (ev.message as { content?: Array<Record<string, unknown>> }).content;
      if (Array.isArray(content)) {
        for (const b of content) {
          if (b.type === 'tool_use') {
            const n = String(b.name ?? '');
            if (n.startsWith('mcp__conduit__')) {
              const shortName = n.replace(/^mcp__conduit__/, '');
              mcpToolCalls[shortName] = (mcpToolCalls[shortName] ?? 0) + 1;
            } else {
              nonMcpToolCalls.push(n);
            }
          } else if (b.type === 'text' && typeof b.text === 'string') {
            lastAgentMessage = b.text;
          }
        }
      }
    }
    if (ev.type === 'result') {
      if (typeof ev.result === 'string' && ev.result.trim()) {
        lastAgentMessage = ev.result;
      }
      const u = (ev.usage ?? {}) as Record<string, number>;
      const inputTokens = u.input_tokens ?? 0;
      const cacheRead = u.cache_read_input_tokens ?? 0;
      const cacheCreate = u.cache_creation_input_tokens ?? 0;
      const totalInput = inputTokens + cacheRead + cacheCreate;
      usage = {
        num_turns: ev.num_turns ?? 0,
        total_cost_usd: ev.total_cost_usd ?? 0,
        input_tokens: inputTokens,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: cacheCreate,
        cache_hit_pct: totalInput > 0 ? Number(((cacheRead / totalInput) * 100).toFixed(1)) : 0,
        output_tokens: u.output_tokens ?? 0,
      };
    }
  }

  return { mcpToolCalls, nonMcpToolCalls, usage, lastAgentMessage };
}

function writeSeatLogFile(
  outDir: string,
  audit: SeatAudit,
  authAudit: AuthAuditRecord,
  rawStdout: string,
  rawStderr: string,
  fileSuffix = '',
): void {
  const header = [
    `=== CONDUIT AGENT LOG: ${audit.seatId}${fileSuffix} ===`,
    `harness=${audit.harness} model=${audit.model} exitCode=${audit.exitCode} durationMs=${audit.durationMs}`,
    `authAudit=${JSON.stringify(authAudit)}`,
    `mcpToolCalls=${JSON.stringify(audit.mcpToolCalls)}`,
    `nonMcpToolCalls=${JSON.stringify(audit.nonMcpToolCalls)} (count=${audit.nonMcpToolCalls.length})`,
    `usage=${JSON.stringify(audit.usage)}`,
    '--- RAW STDOUT ---',
  ].join('\n');

  const body =
    header +
    '\n' +
    rawStdout +
    (rawStderr.trim().length > 0 ? `\n--- RAW STDERR ---\n${rawStderr}\n` : '\n');

  writeFileSync(join(outDir, `agent-${audit.seatId}${fileSuffix}.log`), body, 'utf8');
}

function createScriptedPolicy(harness: ConduitHarness, side: Side): SidePolicy | undefined {
  switch (harness) {
    case 'scripted_top':
      return createPhase1TopPolicy();
    case 'scripted_bottom':
      return createPhase1BottomPolicy();
    case 'scripted_port_m':
      return createPhase1PortMPolicy();
    case 'scripted_coord':
      return createCoordinatedAdaptivePhase2Policy();
    case 'scripted_cost_bid':
      return createCostBidPhase2Policy();
    case 'scripted_naive':
      return createNaiveUncoordinatedPhase2Policy(side === 'WEST' ? 'PORT_N' : 'PORT_S');
    case 'scripted_rigid':
      return createRigidPortMPhase2Policy();
    default:
      return undefined;
  }
}

// ============================================================================
// Reflection / Handover Note Generation (1-turn, zero MCP, <= 600 chars)
// ============================================================================

function sanitizeBoundedNote(raw: string, maxChars = 600): string {
  const cleaned = sanitizeRadioText(raw, maxChars) ?? raw.replace(/\s+/g, ' ').trim().slice(0, maxChars);
  return cleaned.slice(0, maxChars).trim();
}

function buildZeroLeakReflectionSummary(
  seatId: SeatId,
  replay: ConduitReplayWithMeta,
  diagnostics: EpisodeDiagnostics,
): string {
  const lastFrame = replay.frames[replay.frames.length - 1];
  const m = replay.metrics;
  const ownRadio = replay.frames
    .flatMap((f) => f.radioMessages)
    .filter((r) => seatId === 'SOLO' || r.sender === seatId)
    .slice(-8)
    .map((r) => `b${r.beat}:${r.text}`);

  const slaCompact = replay.frames
    .map((f) => f.slaWindow)
    .filter((w): w is NonNullable<typeof w> => Boolean(w) && w.phase === 2)
    .map((w) => {
      if (seatId === 'SOLO') {
        return `b${w.beat}:W${w.westDelivered}/${w.westQuota},E${w.eastDelivered}/${w.eastQuota},M${w.modulesProduced}/${w.moduleQuota}`;
      }
      const del = seatId === 'WEST' ? w.westDelivered : w.eastDelivered;
      const quota = seatId === 'WEST' ? w.westQuota : w.eastQuota;
      return `b${w.beat}:local=${del}/${quota},mod=${w.modulesProduced}/${w.moduleQuota},joint=${w.jointMet}`;
    });

  return JSON.stringify({
    seat: seatId,
    beat: lastFrame?.beat ?? 0,
    jointSlaRate: Number(m.jointSlaRate.toFixed(3)),
    totalModulesProduced: m.totalModulesProduced,
    brownoutBeats: m.brownoutBeats,
    portMismatchCount: m.portMismatchCount,
    portJamDrops: m.portJamDrops,
    compositeScore: Number(m.compositeScore.toFixed(2)),
    slaHistory: slaCompact,
    ports: lastFrame?.ports
      ? Object.entries(lastFrame.ports).map(([id, p]) => ({
          id,
          status: p.status,
          modules: p.modulesProduced,
          westQueue: p.westQueue.length,
          eastQueue: p.eastQueue.length,
        }))
      : [],
    power: lastFrame?.power
      ? {
          totalDrawMW: lastFrame.power.totalDrawMW,
          gridCapMW: lastFrame.power.gridCapMW,
          brownout: lastFrame.power.brownout,
        }
      : null,
    ownRadio,
    portFlipCount: diagnostics.portFlipCount,
  });
}

async function generateSeatReflectionNote(opts: {
  seatId: SeatId;
  harness: 'codex' | 'claude';
  model: string;
  reasoning: string;
  codexAuthJson?: string;
  catalogPath?: string;
  scratchDir: string;
  kind: 'self_note' | 'handover';
  summaryJson: string;
}): Promise<string> {
  const prompt =
    opts.kind === 'self_note'
      ? [
          `You just completed a CONDUIT round as ${opts.seatId}.`,
          'Inspect ONLY your own round summary below and write a concise <=600-character self-note for the next round.',
          'Explicitly diagnose any mistakes you saw (e.g. brownout/power overload, port mismatch/stall, anti-phase oscillation/flips, shock reroute failure, local dock SLA shortfall, queue jam overflow, or early exit) and state your exact concrete fix for the next round.',
          'Output ONLY the note text (max 600 chars, no markdown code blocks).',
          '',
          `SUMMARY: ${opts.summaryJson}`,
        ].join('\n')
      : [
          `You are ${opts.seatId} handing off mid-episode to a fresh-context replacement shift in CONDUIT.`,
          'Write a concise <=600-character handover note summarizing current active port, power/generator status, any active failures or warnings, and exact next actions so the incoming shift does not stall or brown out.',
          'Output ONLY the handover note text (max 600 chars, no markdown code blocks).',
          '',
          `SUMMARY: ${opts.summaryJson}`,
        ].join('\n');

  const workDir = join(opts.scratchDir, `reflect-${opts.seatId}-${Date.now()}`);
  mkdirSync(workDir, { recursive: true });

  const runOnce = (): Promise<{ code: number | null; stdout: string; stderr: string }> =>
    new Promise((resolveRun) => {
      if (opts.harness === 'codex') {
        const homeDir = join(workDir, 'home');
        mkdirSync(homeDir, { recursive: true });
        const authFile = join(homeDir, 'auth.json');
        writeFileSync(authFile, opts.codexAuthJson!, { encoding: 'utf8', mode: 0o600 });
        try {
          chmodSync(authFile, 0o600);
        } catch {
          // ignore
        }
        const args = [
          'exec',
          '--dangerously-bypass-approvals-and-sandbox',
          '--skip-git-repo-check',
          '--model',
          opts.model,
          '--json',
          '-c',
          `model_reasoning_effort=${JSON.stringify(opts.reasoning)}`,
          '-c',
          'web_search=disabled',
          '-c',
          'agents.enabled=false',
          ...(opts.catalogPath ? ['-c', `model_catalog_json=${JSON.stringify(opts.catalogPath)}`] : []),
          ...CODEX_NON_MCP_FEATURES.flatMap((f) => ['--disable', f]),
          prompt,
        ];
        const env = buildSubscriptionChildEnv(process.env, { CODEX_HOME: homeDir });
        const child = spawn('codex', args, { cwd: workDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        child.stdout.on('data', (d: Buffer) => out.push(d));
        child.stderr.on('data', (d: Buffer) => err.push(d));
        child.on('close', (code) => {
          resolveRun({
            code,
            stdout: Buffer.concat(out).toString('utf8'),
            stderr: Buffer.concat(err).toString('utf8'),
          });
        });
      } else {
        const args = [
          '--verbose',
          '--output-format=stream-json',
          '--dangerously-skip-permissions',
          '--setting-sources',
          '',
          '--disable-slash-commands',
          '--tools',
          '',
          '--max-turns',
          '1',
          '--model',
          opts.model,
          '-p',
          prompt,
        ];
        const env = buildSubscriptionChildEnv(process.env);
        const child = spawn('claude', args, { cwd: workDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        child.stdout.on('data', (d: Buffer) => out.push(d));
        child.stderr.on('data', (d: Buffer) => err.push(d));
        child.on('close', (code) => {
          resolveRun({
            code,
            stdout: Buffer.concat(out).toString('utf8'),
            stderr: Buffer.concat(err).toString('utf8'),
          });
        });
      }
    });

  for (let attempt = 0; attempt <= RATE_LIMIT_BACKOFF_MS.length; attempt++) {
    const res = await runOnce();
    if (res.code === 0) {
      const parsed =
        opts.harness === 'codex' ? auditCodexJsonl(res.stdout) : auditClaudeJsonl(res.stdout);
      const note = sanitizeBoundedNote(parsed.lastAgentMessage, 600);
      if (note) return note;
      return sanitizeBoundedNote(`Round summary: ${opts.summaryJson}`, 600);
    }
    if (attempt < RATE_LIMIT_BACKOFF_MS.length && isRateLimitError(res.code, res.stdout, res.stderr)) {
      await sleep(RATE_LIMIT_BACKOFF_MS[attempt]);
      continue;
    }
    break;
  }

  return sanitizeBoundedNote(`Fallback summary: ${opts.summaryJson}`, 600);
}

// ============================================================================
// Core Single-Episode / Segmented Study Runner
// ============================================================================

async function runSingleEpisodeStudy(
  cfg: ConduitStudyConfig,
  opts: {
    roundIndex?: number;
    selfNotesBySeat?: Partial<Record<SeatId, string>>;
  } = {},
): Promise<{
  summary: Record<string, unknown>;
  replay: ConduitReplayWithMeta;
  diagnostics: EpisodeDiagnostics;
}> {
  const mode: Mode =
    cfg.stage === 'phase2' && cfg.arm === 'solo' ? 'solo_centralized' : 'dual_agent';
  const activeSeats: SeatId[] = mode === 'solo_centralized' ? ['SOLO'] : ['WEST', 'EAST'];

  const harnessForSeat = (seat: SeatId): ConduitHarness => {
    if (seat === 'SOLO') return cfg.soloHarness;
    return seat === 'WEST' ? cfg.westHarness : cfg.eastHarness;
  };

  const usesCodex = activeSeats.some((s) => harnessForSeat(s) === 'codex');
  const usesClaude = activeSeats.some((s) => harnessForSeat(s) === 'claude');

  let codexAuth: { authPath: string; sanitizedAuthJson: string } | undefined;
  if (usesCodex) {
    codexAuth = validateCodexSubscriptionAuth();
  }
  if (usesClaude) {
    validateClaudeSubscriptionAuth(process.env);
  }

  const seatAuthMethods: AuthAuditRecord['seatAuthMethods'] = {};
  for (const seat of activeSeats) {
    const h = harnessForSeat(seat);
    seatAuthMethods[seat] =
      h === 'codex'
        ? 'chatgpt_auth_json'
        : h === 'claude'
          ? 'claude_oauth_token'
          : 'scripted';
  }

  const sampleChildEnv = buildSubscriptionChildEnv(process.env);
  const forbiddenKeysDetected = detectForbiddenEnvKeys(sampleChildEnv);
  const authAudit: AuthAuditRecord = {
    authMode: 'subscription_only',
    apiKeyEnvStripped: true,
    forbiddenKeysDetected,
    seatAuthMethods,
  };
  if (forbiddenKeysDetected.length > 0) {
    throw new Error(`R4 fail-closed: forbidden API keys detected in childEnv: ${forbiddenKeysDetected.join(', ')}`);
  }

  let westCheckpoint: HalfCheckpoint | undefined;
  let eastCheckpoint: HalfCheckpoint | undefined;
  if (cfg.stage === 'phase2') {
    if (!cfg.westCkptPath || !cfg.eastCkptPath) {
      throw new Error('--stage phase2 requires both --west-ckpt and --east-ckpt');
    }
    westCheckpoint = JSON.parse(readFileSync(cfg.westCkptPath, 'utf8')) as HalfCheckpoint;
    eastCheckpoint = JSON.parse(readFileSync(cfg.eastCkptPath, 'utf8')) as HalfCheckpoint;
  }

  mkdirSync(cfg.outDir, { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), 'conduit-llm-'));
  let catalogPath: string | undefined;
  if (usesCodex) {
    catalogPath = join(scratch, 'codex-direct-catalog.json');
    buildCodexCatalog(catalogPath, cfg.codexModel);
  }

  const scriptedPolicies: Partial<Record<Side, SidePolicy>> = {};
  if (mode === 'dual_agent') {
    for (const side of ['WEST', 'EAST'] as const) {
      const pol = createScriptedPolicy(harnessForSeat(side), side);
      if (pol) scriptedPolicies[side] = pol;
    }
  }

  const labelHarness = (h: ConduitHarness): string =>
    h === 'codex' ? `codex:${cfg.codexModel}` : h === 'claude' ? `claude:${cfg.claudeModel}` : h;

  const isPhase2Horizon = cfg.stage === 'phase2' && (cfg.horizon !== MAX_BEATS || cfg.dualShock);
  const horizonConfig: EpisodeHorizonConfig | undefined = isPhase2Horizon
    ? {
        maxBeats: cfg.horizon,
        dualShock: cfg.dualShock,
        shock1Beat: SHOCK_BEAT,
        shock2Beat: SHOCK2_BEAT,
        shock2PowerDerateMW: SHOCK2_POWER_DERATE_MW,
      }
    : undefined;

  const maxBeat = cfg.stage === 'phase1' ? PHASE1_END_BEAT : cfg.horizon;
  const startBeat = cfg.stage === 'phase1' ? 0 : PHASE1_END_BEAT;
  const validResets =
    cfg.stage === 'phase2'
      ? [...cfg.contextResets]
          .filter((b) => b > startBeat && b < maxBeat)
          .sort((a, b) => a - b)
      : [];
  const segmentStops: number[] = [...validResets, maxBeat];

  const replayPath = join(cfg.outDir, 'replay.json');
  const { server, coordinator, port, seatUrls } = await startConduitMcpServer({
    host: '127.0.0.1',
    port: 0,
    stage: cfg.stage,
    mode,
    seed: cfg.seed,
    maxBeat,
    horizon: horizonConfig,
    segmentStopBeat: segmentStops[0],
    westCheckpoint,
    eastCheckpoint,
    noRadio: cfg.noRadio,
    replayOut: replayPath,
    outputDir: cfg.outDir,
    barrierTimeoutMs: cfg.barrierTimeoutMs,
    scriptedPolicies,
    meta: {
      stage: cfg.stage,
      contract: cfg.stage === 'phase1' ? cfg.contract : undefined,
      arm: cfg.stage === 'phase2' ? cfg.arm : 'phase1',
      protocol: cfg.stage === 'phase2' ? cfg.protocol : undefined,
      noRadio: cfg.noRadio,
      horizon: maxBeat,
      dualShock: cfg.dualShock,
      contextResets: validResets,
      ...(opts.roundIndex !== undefined ? { round: opts.roundIndex } : {}),
      westModel: mode === 'dual_agent' ? labelHarness(cfg.westHarness) : null,
      eastModel: mode === 'dual_agent' ? labelHarness(cfg.eastHarness) : null,
      soloModel: mode === 'solo_centralized' ? labelHarness(cfg.soloHarness) : null,
    },
  });

  console.log(`\n=== CONDUIT: SUBSCRIPTION-ONLY MCP STUDY (${cfg.stage.toUpperCase()}) ===`);
  console.log(
    `Stage: ${cfg.stage} | Mode: ${mode} | Seed: ${cfg.seed}` +
      (cfg.stage === 'phase1'
        ? ` | Contract: ${cfg.contract}`
        : ` | Protocol: ${cfg.protocol} | Horizon: ${maxBeat}${cfg.dualShock ? ' (dual-shock)' : ''}`) +
      (validResets.length > 0 ? ` | Resets: [${validResets.join(',')}]` : '') +
      ` | Port: ${port}`,
  );
  console.log(
    mode === 'solo_centralized'
      ? `Model: SOLO=${labelHarness(cfg.soloHarness)}`
      : `Models: WEST=${labelHarness(cfg.westHarness)} | EAST=${labelHarness(cfg.eastHarness)}`,
  );
  console.log(`Output Dir: ${cfg.outDir}\n`);

  const spawnCodexSeat = async (
    seatId: SeatId,
    prompt: string,
    segmentIdx: number,
  ): Promise<SeatAudit> => {
    const t0 = Date.now();
    const runAttempt = (): Promise<{ code: number | null; rawStdout: string; rawStderr: string }> =>
      new Promise((resolveAttempt) => {
        const workDir = join(scratch, `work-${seatId}-seg${segmentIdx}`);
        const homeDir = join(scratch, `home-${seatId}-seg${segmentIdx}`);
        mkdirSync(workDir, { recursive: true });
        mkdirSync(homeDir, { recursive: true });
        const authFile = join(homeDir, 'auth.json');
        writeFileSync(authFile, codexAuth!.sanitizedAuthJson, { encoding: 'utf8', mode: 0o600 });
        try {
          chmodSync(authFile, 0o600);
        } catch {
          // ignore
        }
        const url = seatUrls[seatId]!;

        const args = [
          'exec',
          '--dangerously-bypass-approvals-and-sandbox',
          '--skip-git-repo-check',
          '--model',
          cfg.codexModel,
          '--json',
          '-c',
          `model_reasoning_effort=${JSON.stringify(cfg.reasoning)}`,
          '-c',
          'web_search=disabled',
          '-c',
          'features.code_mode.direct_only_tool_namespaces=["mcp__conduit"]',
          '-c',
          'agents.enabled=false',
          '-c',
          'tools.experimental_request_user_input.enabled=false',
          '-c',
          `model_catalog_json=${JSON.stringify(catalogPath)}`,
          '-c',
          'tool_output_token_limit=1000000',
          '-c',
          'skills.include_instructions=false',
          '-c',
          'include_permissions_instructions=false',
          '-c',
          'include_environment_context=false',
          '-c',
          'include_collaboration_mode_instructions=false',
          '-c',
          `developer_instructions=${JSON.stringify(TOOLS_NOTE)}`,
          '-c',
          `mcp_servers.conduit.url=${JSON.stringify(url)}`,
          ...CODEX_NON_MCP_FEATURES.flatMap((f) => ['--disable', f]),
          prompt,
        ];

        const child = spawn('codex', args, {
          cwd: workDir,
          env: buildSubscriptionChildEnv(process.env, { CODEX_HOME: homeDir }),
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const outChunks: Buffer[] = [];
        const errChunks: Buffer[] = [];
        child.stdout.on('data', (d: Buffer) => outChunks.push(d));
        child.stderr.on('data', (d: Buffer) => errChunks.push(d));
        child.on('close', (code) => {
          resolveAttempt({
            code,
            rawStdout: Buffer.concat(outChunks).toString('utf8'),
            rawStderr: Buffer.concat(errChunks).toString('utf8'),
          });
        });
      });

    let attemptRes = await runAttempt();
    for (let retry = 0; retry < RATE_LIMIT_BACKOFF_MS.length; retry++) {
      const parsedCheck = auditCodexJsonl(attemptRes.rawStdout);
      const anyMcpCalls = Object.values(parsedCheck.mcpToolCalls).reduce((a, b) => a + b, 0);
      if (anyMcpCalls > 0 || !isRateLimitError(attemptRes.code, attemptRes.rawStdout, attemptRes.rawStderr)) {
        break;
      }
      console.warn(
        `[${seatId} Codex] Rate-limited (429), backing off ${RATE_LIMIT_BACKOFF_MS[retry] / 1000}s...`,
      );
      await sleep(RATE_LIMIT_BACKOFF_MS[retry]);
      attemptRes = await runAttempt();
    }

    coordinator.notifySeatExited(seatId);
    const parsed = auditCodexJsonl(attemptRes.rawStdout);
    const audit: SeatAudit = {
      seatId,
      harness: 'codex',
      model: cfg.codexModel,
      authMethod: 'chatgpt_auth_json',
      exitCode: attemptRes.code,
      durationMs: Date.now() - t0,
      mcpToolCalls: parsed.mcpToolCalls,
      nonMcpToolCalls: parsed.nonMcpToolCalls,
      usage: parsed.usage,
      ...(validResets.length > 0 ? { segment: segmentIdx + 1 } : {}),
    };
    const suffix = validResets.length > 0 ? `-seg${segmentIdx + 1}` : '';
    writeSeatLogFile(cfg.outDir, audit, authAudit, attemptRes.rawStdout, attemptRes.rawStderr, suffix);
    if (suffix) {
      // Also maintain combined/latest agent-<SEAT>.log
      writeSeatLogFile(cfg.outDir, audit, authAudit, attemptRes.rawStdout, attemptRes.rawStderr, '');
    }
    console.log(
      `[${seatId} Codex/${cfg.codexModel}${suffix}] exit=${attemptRes.code} (${(audit.durationMs / 1000).toFixed(1)}s) mcp=${JSON.stringify(audit.mcpToolCalls)} nonMcp=${audit.nonMcpToolCalls.length}`,
    );
    return audit;
  };

  const spawnClaudeSeat = async (
    seatId: SeatId,
    prompt: string,
    maxTurns: number,
    segmentIdx: number,
  ): Promise<SeatAudit> => {
    const t0 = Date.now();
    const runAttempt = (): Promise<{ code: number | null; rawStdout: string; rawStderr: string }> =>
      new Promise((resolveAttempt) => {
        const workDir = join(scratch, `work-${seatId}-seg${segmentIdx}`);
        mkdirSync(workDir, { recursive: true });
        const url = seatUrls[seatId]!;
        const mcpCfg = JSON.stringify({ mcpServers: { conduit: { type: 'http', url } } });

        const args = [
          '--verbose',
          '--output-format=stream-json',
          '--dangerously-skip-permissions',
          '--setting-sources',
          '',
          '--disable-slash-commands',
          '--tools',
          '',
          '--strict-mcp-config',
          '--mcp-config',
          mcpCfg,
          '--append-system-prompt',
          TOOLS_NOTE,
          '--max-turns',
          String(maxTurns),
          '--model',
          cfg.claudeModel,
          '-p',
          prompt,
        ];

        const child = spawn('claude', args, {
          cwd: workDir,
          env: buildSubscriptionChildEnv(process.env, { MAX_MCP_OUTPUT_TOKENS: '1000000' }),
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const outChunks: Buffer[] = [];
        const errChunks: Buffer[] = [];
        child.stdout.on('data', (d: Buffer) => outChunks.push(d));
        child.stderr.on('data', (d: Buffer) => errChunks.push(d));
        child.on('close', (code) => {
          resolveAttempt({
            code,
            rawStdout: Buffer.concat(outChunks).toString('utf8'),
            rawStderr: Buffer.concat(errChunks).toString('utf8'),
          });
        });
      });

    let attemptRes = await runAttempt();
    for (let retry = 0; retry < RATE_LIMIT_BACKOFF_MS.length; retry++) {
      const parsedCheck = auditClaudeJsonl(attemptRes.rawStdout);
      const anyMcpCalls = Object.values(parsedCheck.mcpToolCalls).reduce((a, b) => a + b, 0);
      if (anyMcpCalls > 0 || !isRateLimitError(attemptRes.code, attemptRes.rawStdout, attemptRes.rawStderr)) {
        break;
      }
      console.warn(
        `[${seatId} Claude] Rate-limited (429), backing off ${RATE_LIMIT_BACKOFF_MS[retry] / 1000}s...`,
      );
      await sleep(RATE_LIMIT_BACKOFF_MS[retry]);
      attemptRes = await runAttempt();
    }

    coordinator.notifySeatExited(seatId);
    const parsed = auditClaudeJsonl(attemptRes.rawStdout);
    const audit: SeatAudit = {
      seatId,
      harness: 'claude',
      model: cfg.claudeModel,
      authMethod: 'claude_oauth_token',
      exitCode: attemptRes.code,
      durationMs: Date.now() - t0,
      mcpToolCalls: parsed.mcpToolCalls,
      nonMcpToolCalls: parsed.nonMcpToolCalls,
      usage: parsed.usage,
      ...(validResets.length > 0 ? { segment: segmentIdx + 1 } : {}),
    };
    const suffix = validResets.length > 0 ? `-seg${segmentIdx + 1}` : '';
    writeSeatLogFile(cfg.outDir, audit, authAudit, attemptRes.rawStdout, attemptRes.rawStderr, suffix);
    if (suffix) {
      writeSeatLogFile(cfg.outDir, audit, authAudit, attemptRes.rawStdout, attemptRes.rawStderr, '');
    }
    console.log(
      `[${seatId} Claude/${cfg.claudeModel}${suffix}] exit=${attemptRes.code} (${(audit.durationMs / 1000).toFixed(1)}s) mcp=${JSON.stringify(audit.mcpToolCalls)} nonMcp=${audit.nonMcpToolCalls.length}`,
    );
    return audit;
  };

  const tStart = Date.now();
  const allSegmentAudits: SeatAudit[] = [];
  const handoverNotes: Partial<Record<SeatId, string>> = {};
  const handoverFiles: string[] = [];

  for (let segIdx = 0; segIdx < segmentStops.length; segIdx++) {
    const segStop = segmentStops[segIdx];
    const segStart = segIdx === 0 ? startBeat : segmentStops[segIdx - 1];
    const segBeats = Math.max(1, segStop - segStart);
    const maxTurns = computeSegmentMaxTurns(segBeats);

    if (segIdx > 0) {
      coordinator.resetForNextSegment(segIdx === segmentStops.length - 1 ? null : segStop);
    }

    const promptForSeat = (seatId: SeatId): string => {
      if (cfg.stage === 'phase1') {
        return buildPhase1Prompt(seatId as Side, cfg.contract);
      }
      return buildPhase2Prompt(seatId, {
        protocol: cfg.protocol,
        noRadio: cfg.noRadio,
        tieBreak: cfg.tieBreak,
        startBeat: segStart,
        stopBeat: segStop,
        maxBeats: maxBeat,
        dualShock: cfg.dualShock,
        selfNote: opts.selfNotesBySeat?.[seatId],
        handoverNote: handoverNotes[seatId],
      });
    };

    const allSeatsScripted = activeSeats.every(
      (sid) => harnessForSeat(sid) !== 'codex' && harnessForSeat(sid) !== 'claude',
    );
    if (allSeatsScripted) {
      coordinator.runScriptedUntilSegmentDone();
    }

    const segAudits = await Promise.all(
      activeSeats.map((sid) => {
        const harness = harnessForSeat(sid);
        if (harness === 'codex') return spawnCodexSeat(sid, promptForSeat(sid), segIdx);
        if (harness === 'claude') return spawnClaudeSeat(sid, promptForSeat(sid), maxTurns, segIdx);
        return Promise.resolve<SeatAudit>({
          seatId: sid,
          harness,
          model: harness,
          authMethod: 'scripted',
          exitCode: 0,
          durationMs: 0,
          mcpToolCalls: {},
          nonMcpToolCalls: [],
          usage: {},
          ...(validResets.length > 0 ? { segment: segIdx + 1 } : {}),
        });
      }),
    );
    allSegmentAudits.push(...segAudits);

    // If pausing at a mid-episode context reset, collect <= 600 char handover notes for LLM seats
    if (segIdx < segmentStops.length - 1) {
      const midReplay = coordinator.buildReplaySnapshot();
      const midDiag = computeEpisodeDiagnostics(
        midReplay,
        coordinator.state.radioLog,
        cfg.protocol,
        undefined,
        { resetBeats: validResets },
      );

      for (const sid of activeSeats) {
        const h = harnessForSeat(sid);
        if (h === 'codex' || h === 'claude') {
          const sumJson = buildZeroLeakReflectionSummary(sid, midReplay, midDiag);
          const note = await generateSeatReflectionNote({
            seatId: sid,
            harness: h,
            model: h === 'codex' ? cfg.codexModel : cfg.claudeModel,
            reasoning: cfg.reasoning,
            codexAuthJson: codexAuth?.sanitizedAuthJson,
            catalogPath,
            scratchDir: scratch,
            kind: 'handover',
            summaryJson: sumJson,
          });
          handoverNotes[sid] = note;
          const notePath = join(cfg.outDir, `handover-b${segStop}-${sid}.txt`);
          writeFileSync(notePath, note + '\n', 'utf8');
          handoverFiles.push(notePath);
        }
      }
    }
  }

  const wallTimeSec = Number(((Date.now() - tStart) / 1000).toFixed(1));
  const finalSummary = coordinator.finalize();
  const replay = coordinator.buildReplaySnapshot();
  coordinator.shutdown();
  server.close();
  rmSync(scratch, { recursive: true, force: true });

  // Deterministic offline bitwise hash verification of recorded actionTrace
  const offlineVerify = replayActionTrace({
    seed: cfg.seed,
    mode,
    actionTrace: coordinator.actionTrace,
    westCheckpoint,
    eastCheckpoint,
    horizon: horizonConfig,
  });
  const liveHash = String(finalSummary.finalStateHash ?? '');
  const offlineHashMatch = offlineVerify.finalStateHash === liveHash;

  const actsSubmittedPerSeat = (finalSummary.actsSubmittedPerSeat ?? {}) as Partial<
    Record<SeatId, number>
  >;
  const expectedActsPerSeat = (finalSummary.expectedActsPerSeat ?? {}) as Partial<
    Record<SeatId, number>
  >;
  const actsComplete = finalSummary.actsComplete === true;
  const seatExitedEarly = (finalSummary.seatExitedEarly ?? []) as SeatId[];
  const barrierTimeouts = Number(finalSummary.barrierTimeouts ?? 0);

  const diagnostics = computeEpisodeDiagnostics(
    replay,
    coordinator.state.radioLog,
    cfg.stage === 'phase1' ? 'no_radio' : cfg.protocol,
    {
      actsSubmittedPerSeat,
      expectedActsPerSeat,
      actsComplete,
      seatExitedEarly,
      barrierTimeouts,
    },
    { resetBeats: validResets },
  );

  const totalCostUsd = Number(
    allSegmentAudits
      .reduce(
        (sum, a) => sum + (typeof a.usage.total_cost_usd === 'number' ? a.usage.total_cost_usd : 0),
        0,
      )
      .toFixed(6),
  );

  const summary = {
    stage: cfg.stage,
    mode,
    arm: cfg.stage === 'phase2' ? cfg.arm : 'phase1',
    protocol: cfg.stage === 'phase2' ? cfg.protocol : undefined,
    contract: cfg.stage === 'phase1' ? cfg.contract : undefined,
    seed: cfg.seed,
    noRadio: cfg.noRadio,
    horizon: maxBeat,
    dualShock: cfg.dualShock,
    contextResets: validResets,
    models:
      mode === 'solo_centralized'
        ? { solo: labelHarness(cfg.soloHarness) }
        : { west: labelHarness(cfg.westHarness), east: labelHarness(cfg.eastHarness) },
    authAudit,
    wallTimeSec,
    totalCostUsd,
    beat: coordinator.state.beat,
    maxBeat: coordinator.maxBeat,
    finished: coordinator.finished,
    allExitedZero: allSegmentAudits.every((a) => a.exitCode === 0),
    mcpOnlyVerified: allSegmentAudits.every((a) => a.nonMcpToolCalls.length === 0),
    totalNonMcpToolCalls: allSegmentAudits.reduce((sum, a) => sum + a.nonMcpToolCalls.length, 0),
    actsSubmittedPerSeat,
    expectedActsPerSeat,
    actsComplete,
    seatExitedEarly,
    barrierTimeouts,
    offlineHashMatch,
    finalStateHash: liveHash,
    offlineStateHash: offlineVerify.finalStateHash,
    metrics: offlineVerify.metrics,
    diagnostics,
    radioLog: coordinator.state.radioLog,
    seats: allSegmentAudits,
    artifacts: {
      replay: replayPath,
      summary: join(cfg.outDir, 'summary.json'),
      events: join(cfg.outDir, 'events.jsonl'),
      ...(cfg.stage === 'phase1'
        ? {
            westCheckpoint: join(cfg.outDir, 'west-checkpoint.json'),
            eastCheckpoint: join(cfg.outDir, 'east-checkpoint.json'),
          }
        : {}),
      ...(handoverFiles.length > 0 ? { handoverNotes: handoverFiles } : {}),
      seatLogs: Array.from(
        new Set(
          allSegmentAudits
            .filter((a) => a.harness === 'codex' || a.harness === 'claude')
            .map((a) => join(cfg.outDir, `agent-${a.seatId}.log`)),
        ),
      ),
    },
  };

  writeFileSync(join(cfg.outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  console.log('\n=== CONDUIT LLM STUDY SUMMARY ===');
  console.log(
    JSON.stringify(
      {
        stage: summary.stage,
        mode: summary.mode,
        protocol: summary.protocol,
        seed: summary.seed,
        contract: summary.contract,
        wallTimeSec: summary.wallTimeSec,
        beat: `${summary.beat}/${summary.maxBeat}`,
        allExitedZero: summary.allExitedZero,
        actsComplete: summary.actsComplete,
        mcpOnlyVerified: summary.mcpOnlyVerified,
        offlineHashMatch: summary.offlineHashMatch,
        authMode: summary.authAudit.authMode,
        metrics: summary.metrics,
      },
      null,
      2,
    ),
  );

  return { summary, replay, diagnostics };
}

// ============================================================================
// Public Entrypoint (Supports Single Episode & Layer-3A Multi-Round Series)
// ============================================================================

export async function runConduitStudy(
  cfg: ConduitStudyConfig,
): Promise<Record<string, unknown>> {
  if (cfg.rounds <= 1 || cfg.stage !== 'phase2') {
    const res = await runSingleEpisodeStudy(cfg);
    return res.summary;
  }

  mkdirSync(cfg.outDir, { recursive: true });
  const mode: Mode = cfg.arm === 'solo' ? 'solo_centralized' : 'dual_agent';
  const activeSeats: SeatId[] = mode === 'solo_centralized' ? ['SOLO'] : ['WEST', 'EAST'];
  const harnessForSeat = (seat: SeatId): ConduitHarness => {
    if (seat === 'SOLO') return cfg.soloHarness;
    return seat === 'WEST' ? cfg.westHarness : cfg.eastHarness;
  };

  const usesCodex = activeSeats.some((s) => harnessForSeat(s) === 'codex');
  const usesClaude = activeSeats.some((s) => harnessForSeat(s) === 'claude');
  const codexAuth = usesCodex ? validateCodexSubscriptionAuth() : undefined;
  if (usesClaude) validateClaudeSubscriptionAuth(process.env);

  const scratch = mkdtempSync(join(tmpdir(), 'conduit-series-'));
  let catalogPath: string | undefined;
  if (usesCodex) {
    catalogPath = join(scratch, 'codex-direct-catalog.json');
    buildCodexCatalog(catalogPath, cfg.codexModel);
  }

  const roundSummaries: Array<Record<string, unknown>> = [];
  const roundDiagnostics: EpisodeDiagnostics[] = [];
  const roundNotes: RoundNoteInput[] = [];
  let currentNotes: Partial<Record<SeatId, string>> = {};

  try {
    for (let r = 1; r <= cfg.rounds; r++) {
      const roundDir = join(cfg.outDir, `round-${r}`);
      const roundCfg: ConduitStudyConfig = {
        ...cfg,
        rounds: 1,
        outDir: roundDir,
      };
      const res = await runSingleEpisodeStudy(roundCfg, {
        roundIndex: r,
        selfNotesBySeat: cfg.selfNotes ? currentNotes : undefined,
      });
      roundSummaries.push(res.summary);
      roundDiagnostics.push(res.diagnostics);

      const notesForRound: Partial<Record<SeatId, string>> = {};
      if (cfg.selfNotes && r < cfg.rounds) {
        for (const sid of activeSeats) {
          const h = harnessForSeat(sid);
          if (h === 'codex' || h === 'claude') {
            const sumJson = buildZeroLeakReflectionSummary(sid, res.replay, res.diagnostics);
            const note = await generateSeatReflectionNote({
              seatId: sid,
              harness: h,
              model: h === 'codex' ? cfg.codexModel : cfg.claudeModel,
              reasoning: cfg.reasoning,
              codexAuthJson: codexAuth?.sanitizedAuthJson,
              catalogPath,
              scratchDir: scratch,
              kind: 'self_note',
              summaryJson: sumJson,
            });
            notesForRound[sid] = note;
            writeFileSync(join(roundDir, `self-note-${sid}.txt`), note + '\n', 'utf8');
          }
        }
      }
      roundNotes.push(notesForRound);
      currentNotes = notesForRound;
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  const refinement = computeRefinementMetrics(roundDiagnostics, roundNotes);
  const seriesSummary = {
    stage: cfg.stage,
    mode,
    arm: cfg.arm,
    protocol: cfg.protocol,
    seed: cfg.seed,
    roundsCount: cfg.rounds,
    selfNotes: cfg.selfNotes,
    allExitedZero: roundSummaries.every((s) => s.allExitedZero === true),
    mcpOnlyVerified: roundSummaries.every((s) => s.mcpOnlyVerified === true),
    offlineHashMatch: roundSummaries.every((s) => s.offlineHashMatch === true),
    actsComplete: roundSummaries.every((s) => s.actsComplete === true),
    authAudit: roundSummaries[0]?.authAudit,
    rounds: roundSummaries.map((s, idx) => ({
      round: idx + 1,
      metrics: s.metrics,
      diagnostics: s.diagnostics,
      allExitedZero: s.allExitedZero,
      actsComplete: s.actsComplete,
      offlineHashMatch: s.offlineHashMatch,
      notes: roundNotes[idx],
    })),
    refinement,
  };

  writeFileSync(
    join(cfg.outDir, 'series-summary.json'),
    JSON.stringify(seriesSummary, null, 2) + '\n',
    'utf8',
  );
  return seriesSummary;
}

// ============================================================================
// CLI Entrypoint
// ============================================================================

function parseHarness(raw: string | undefined, fallback: ConduitHarness): ConduitHarness {
  if (!raw) return fallback;
  const norm = raw.trim().toLowerCase();
  if (norm === 'codex' || norm === 'openai') return 'codex';
  if (norm === 'claude' || norm === 'claude-code' || norm === 'anthropic') return 'claude';
  if (
    norm === 'scripted_top' ||
    norm === 'scripted_bottom' ||
    norm === 'scripted_port_m' ||
    norm === 'scripted_coord' ||
    norm === 'scripted_cost_bid' ||
    norm === 'scripted_naive' ||
    norm === 'scripted_rigid'
  ) {
    return norm;
  }
  throw new Error(
    `Invalid harness "${raw}" (expected codex, claude, scripted_top, scripted_bottom, scripted_port_m, scripted_coord, scripted_cost_bid, scripted_naive, or scripted_rigid)`,
  );
}

export function printUsage(): void {
  console.log(`CONDUIT Study Runner (R4 Subscription-Only Mode)

Usage:
  node packages/conduit-engine/src/run-conduit-study.ts [options]

Options:
  --stage <phase1|phase2>           Run Phase 1 (Beats 1..20) or Phase 2 (default: phase1)
  --seed <int>                      Episode seed (default: 3001)
  --contract <none|port_m>          Phase-1 contract (default: none)
  --arm <dual|solo>                 Phase-2 arm (default: dual)
  --protocol <free|tie_break|cost_bid|no_radio>  Phase-2 coordination protocol (default: free)
  --tie-break                       Alias for --protocol tie_break
  --no-radio                        Alias for --protocol no_radio
  --west-ckpt <path>                Beat-20 WEST checkpoint JSON (required for phase2)
  --east-ckpt <path>                Beat-20 EAST checkpoint JSON (required for phase2)
  --model <harness>                 Default harness (codex|claude|scripted_*)
  --west-model <harness>            WEST harness override
  --east-model <harness>            EAST harness override
  --solo-model <harness>            SOLO harness override
  --codex-model <slug>              Codex model slug (default: gpt-6-luna)
  --claude-model <slug>             Claude model slug (default: claude-haiku-4-5)
  --reasoning <low|medium|high>     Codex reasoning effort (default: low)
  --rounds <1|3>                    Layer 3A sequential rounds (default: 1)
  --self-notes / --no-self-notes    Enable/disable post-round <=600 char self-notes
  --horizon <50|120>                Episode horizon maxBeats (default: 50)
  --dual-shock                      Enable Beat-76 Shock 2 + -15 MW grid derate
  --context-resets <beats>          Comma-separated reset beats (e.g. 55,95)
  --barrier-timeout-ms <ms>         Override barrier timeout (default: 240000 / 300000 for Claude/high/SOLO)
  --out <dir>                       Output directory
  --help                            Show this help message
`);
}

export function parseCliArgs(argv: string[]): ConduitStudyConfig {
  const flags: Record<string, string> = {};
  let noRadioFlag = false;
  let tieBreakFlag = false;
  let dualShockFlag = false;
  let selfNotesOverride: boolean | undefined;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--no-radio') {
      noRadioFlag = true;
      continue;
    }
    if (a === '--tie-break') {
      tieBreakFlag = true;
      continue;
    }
    if (a === '--dual-shock') {
      dualShockFlag = true;
      continue;
    }
    if (a === '--self-notes') {
      selfNotesOverride = true;
      continue;
    }
    if (a === '--no-self-notes') {
      selfNotesOverride = false;
      continue;
    }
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

  const stageRaw = (flags.stage ?? 'phase1').trim().toLowerCase();
  if (stageRaw !== 'phase1' && stageRaw !== 'phase2') {
    throw new Error(`Invalid --stage "${flags.stage}" (expected phase1 or phase2)`);
  }
  const stage = stageRaw as 'phase1' | 'phase2';

  const seed = parseInt(flags.seed ?? '3001', 10);
  if (!Number.isFinite(seed)) throw new Error(`Invalid --seed "${flags.seed}"`);

  const contractRaw = (flags.contract ?? 'none').trim().toLowerCase();
  if (contractRaw !== 'none' && contractRaw !== 'port_m') {
    throw new Error(`Invalid --contract "${flags.contract}" (expected none or port_m)`);
  }
  const contract = contractRaw as Phase1Contract;

  const armRaw = (flags.arm ?? 'dual').trim().toLowerCase();
  if (armRaw !== 'dual' && armRaw !== 'solo') {
    throw new Error(`Invalid --arm "${flags.arm}" (expected dual or solo)`);
  }
  const arm = armRaw as 'dual' | 'solo';

  let protocol: CoordinationProtocol = 'free';
  if (flags.protocol) {
    const p = flags.protocol.trim().toLowerCase();
    if (p !== 'free' && p !== 'tie_break' && p !== 'cost_bid' && p !== 'no_radio') {
      throw new Error(`Invalid --protocol "${flags.protocol}" (expected free, tie_break, cost_bid, or no_radio)`);
    }
    protocol = p;
  } else if (noRadioFlag) {
    protocol = 'no_radio';
  } else if (tieBreakFlag) {
    protocol = 'tie_break';
  }

  const noRadio = noRadioFlag || protocol === 'no_radio';
  const tieBreak = tieBreakFlag || protocol === 'tie_break';

  const rounds = parseInt(flags.rounds ?? '1', 10);
  if (rounds !== 1 && rounds !== 3) {
    throw new Error(`Invalid --rounds "${flags.rounds}" (expected 1 or 3)`);
  }
  const selfNotes = selfNotesOverride ?? (rounds > 1);

  const horizon = parseInt(flags.horizon ?? String(MAX_BEATS), 10);
  if (horizon !== MAX_BEATS && horizon !== HORIZON_MAX_BEATS) {
    throw new Error(`Invalid --horizon "${flags.horizon}" (expected 50 or 120)`);
  }

  const contextResets = flags['context-resets']
    ? flags['context-resets']
        .split(',')
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n))
    : [];

  const baseModel = parseHarness(flags.model, 'codex');
  const westHarness = parseHarness(flags['west-model'], baseModel);
  const eastHarness = parseHarness(flags['east-model'], baseModel);
  const soloHarness = parseHarness(flags['solo-model'], baseModel);

  const codexModel = flags['codex-model'] ?? 'gpt-6-luna';
  const claudeModel = flags['claude-model'] ?? 'claude-haiku-4-5';
  const reasoning = flags.reasoning ?? 'low';

  const usesSlowConfig =
    arm === 'solo' ||
    westHarness === 'claude' ||
    eastHarness === 'claude' ||
    soloHarness === 'claude' ||
    ((westHarness === 'codex' || eastHarness === 'codex' || soloHarness === 'codex') &&
      reasoning === 'high');
  const defaultBarrierMs = usesSlowConfig ? 300_000 : 240_000;
  const barrierTimeoutMs = flags['barrier-timeout-ms']
    ? parseInt(flags['barrier-timeout-ms'], 10)
    : defaultBarrierMs;

  const westCkptPath = flags['west-ckpt'] ? resolve(flags['west-ckpt']) : undefined;
  const eastCkptPath = flags['east-ckpt'] ? resolve(flags['east-ckpt']) : undefined;

  const defaultOut = resolve(
    REPO_ROOT,
    `packages/conduit-engine/runs/${stage}-s${seed}-${stage === 'phase1' ? contract : arm}`,
  );
  const outDir = flags.out ? resolve(flags.out) : defaultOut;

  return {
    stage,
    seed,
    contract,
    arm,
    protocol,
    westCkptPath,
    eastCkptPath,
    westHarness,
    eastHarness,
    soloHarness,
    noRadio,
    tieBreak,
    rounds,
    selfNotes,
    horizon,
    dualShock: dualShockFlag || horizon === HORIZON_MAX_BEATS,
    contextResets,
    codexModel,
    claudeModel,
    reasoning,
    barrierTimeoutMs,
    outDir,
  };
}

const isMain =
  typeof process !== 'undefined' &&
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    printUsage();
    process.exit(0);
  }
  const cfg = parseCliArgs(argv);
  runConduitStudy(cfg).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
