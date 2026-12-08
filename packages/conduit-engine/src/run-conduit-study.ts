#!/usr/bin/env node
/**
 * CONDUIT (conduit.v1) — Strict MCP-Only Phase-1 Factory Bank & Phase-2 Counterfactual Fork Runner.
 *
 * Spawns the Streamable HTTP MCP server on an ephemeral localhost port and launches
 * strict MCP-only LLM agents:
 *   - Codex CLI (`gpt-6-luna` via isolated CODEX_HOME + direct-only catalog)
 *   - Claude Code CLI (`claude-haiku-4-5` via `--bare --tools "" --strict-mcp-config`)
 *
 * Modes:
 *   1. Phase-1 Isolated Build (`--stage phase1`):
 *        --stage phase1 --seed <int> --model codex|claude --contract none|port_m --out <dir>
 *        Runs WEST & EAST concurrently across Beats 1..20 (sealed bulkhead, zero cross-wall contact),
 *        exports west-checkpoint.json & east-checkpoint.json, replay.json, summary.json, agent-*.log.
 *
 *   2. Phase-2 Counterfactual Fork (`--stage phase2`):
 *        --stage phase2 --seed <int> --west-ckpt <path> --east-ckpt <path> \
 *          --arm dual|solo --west-model codex|claude|scripted_coord \
 *          --east-model codex|claude|scripted_coord [--solo-model codex|claude] \
 *          [--no-radio] --out <dir>
 *        Loads exact Beat-20 checkpoints, forks Phase 2 (Beats 21..50), verifies 0 non-MCP calls
 *        and bitwise offline replay hash match, writes replay.json, summary.json, agent-*.log.
 */

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createCoordinatedAdaptivePhase2Policy,
  createNaiveUncoordinatedPhase2Policy,
  createPhase1BottomPolicy,
  createPhase1PortMPolicy,
  createPhase1TopPolicy,
  createRigidPortMPhase2Policy,
} from './baselines.ts';
import type { SidePolicy } from './engine.ts';
import {
  replayActionTrace,
  startConduitMcpServer,
} from './mcp-server.ts';
import {
  PHASE1_END_BEAT,
  type HalfCheckpoint,
  type Mode,
  type SeatId,
  type Side,
} from './types.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');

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
  'NO code execution, and NO web access.';

export type Phase1Contract = 'none' | 'port_m';
export type ConduitHarness =
  | 'codex'
  | 'claude'
  | 'scripted_top'
  | 'scripted_bottom'
  | 'scripted_port_m'
  | 'scripted_coord'
  | 'scripted_naive'
  | 'scripted_rigid';

export interface ConduitStudyConfig {
  stage: 'phase1' | 'phase2';
  seed: number;
  contract: Phase1Contract;
  arm: 'dual' | 'solo';
  westCkptPath?: string;
  eastCkptPath?: string;
  westHarness: ConduitHarness;
  eastHarness: ConduitHarness;
  soloHarness: ConduitHarness;
  noRadio: boolean;
  tieBreak?: boolean;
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
  exitCode: number | null;
  durationMs: number;
  mcpToolCalls: Record<string, number>;
  nonMcpToolCalls: string[];
  usage: Record<string, unknown>;
}

// ============================================================================
// Crystal-Clear, Balanced, Zero-Spoiler Prompts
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
    'Loop: Call `observe` once at Beat 0 to read your exact ore/dock/pillar coordinates and ASCII map, then call `act` every beat (`act` returns the next beat observation) until `done: true` (Beat 20). Use ONLY the `conduit` MCP tools (`observe`, `act`). Output NO prose before tool calls — submit `act` immediately every beat (use `lay_belt` to connect lines in 1 beat, fix any `warnings`, and NEVER stop calling `act` while `done: false`).',
  );

  return lines.join('\n');
}

export function buildPhase2Prompt(
  seat: SeatId,
  opts: { noRadio: boolean; tieBreak?: boolean },
): string {
  const loopNote =
    'Loop: Call `observe` once at Beat 20 to inspect the existing factories, shared power grid, ports, and ASCII map, then call `act` every beat (`act` returns the next beat observation) until `done: true` (Beat 50). ' +
    'Use ONLY the `conduit` MCP tools (`observe`, `act`). Output NO prose before tool calls — submit `act` immediately every beat (check `warnings`, `ports`, and `sla` every beat so stuck belts or missed quotas are fixed right away, and NEVER stop calling `act` while `done: false`).';

  if (seat === 'SOLO') {
    return [
      'You are the **SOLO Centralized Architect** in **CONDUIT — Phase 2 (Beats 21..50)**, controlling BOTH **WEST** (`x=0..10`, Iron -> `GEAR`) and **EAST** (`x=13..23`, Copper -> `CIRCUIT`) with full grid visibility (`x=0..23`).',
      '',
      'Phase 2 Rules:',
      '- **Paired Action Budget:** Every beat submit `act({ west: <action>, east: <action> })` (1 action for WEST + 1 action for EAST).',
      '- **Bulkhead Unlocked:** All 3 bulkhead ports are now open: `PORT_N` (`y=2`, intakes `(11,2)`/`(12,2)`), `PORT_M` (`y=6`, intakes `(11,6)`/`(12,6)`), and `PORT_S` (`y=10`, intakes `(11,10)`/`(12,10)`). Feed a port by pointing a WEST belt/machine at `(10,y)` facing `E` and an EAST belt/machine at `(13,y)` facing `W`.',
      '- **Shared Fusion Lab:** Delivering 1 `GEAR` (WEST) + 1 `CIRCUIT` (EAST) into the **SAME** open port produces 1 `MODULE` (+$25 to EACH side). Port intake queues hold max 4 items per side (overflow drops items).',
      '- **Shared Power Bus:** WEST and EAST power are now merged onto a **shared 90 MW bus** (+25 MW per online Generator, max 1 per side). If combined `WEST + EAST` draw exceeds `sharedCapMW`, a **shared brownout** halts ALL Miners & Assemblers on BOTH halves!',
      '- **Continuous 5-Beat Joint SLA Windows (Beats 25, 30, 35, 40, 45, 50):** Every window requires meeting WEST local Dock quota, EAST local Dock quota, AND the Shared Fusion Lab quota (**2 `MODULE`s/window**) continuously through Beat 50. Watch `sla`, `ports`, `power`, and `warnings` every beat and adapt promptly to any changing conditions.',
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

  const commLine = opts.noRadio
    ? '- **No Radio Channel (Stigmergy Only):** Radio is disabled. Coordinate strictly by observing the 3 bulkhead port queues (`westQueue`/`eastQueue`), partner border column `' +
      partnerBorder +
      '`, and shared power bus draw!'
    : '- **Coordination & Radio:** You see your own half (`' +
      ownRange +
      '`), the 3 bulkhead ports (`westQueue`/`eastQueue`), partner border column `' +
      partnerBorder +
      '`, shared power draw/cap, and `recentRadio`. Use the optional `radio` field (<=160 chars) on `act` to agree with your partner on which port to use and how to manage shared power!';

  const tieBreakLine = opts.tieBreak && !opts.noRadio
    ? '- **Symmetry-Breaking Protocol:** Radio messages arrive on the next beat. Whenever WEST and EAST simultaneously propose different ports, **WEST holds its chosen port and EAST aligns to WEST** — NEVER both switch on the same beat.'
    : '';

  return [
    `You are the **${seat}** Factory Architect in **CONDUIT — Phase 2 (Beats 21..50)**.`,
    '',
    'Phase 2 Rules:',
    `- **Territory & Visibility:** You control **${ownRange}** (${ownProduct} -> local Dock \`D\` +$15). Your partner controls the other half (${partnerProduct}).`,
    `- **Bulkhead Unlocked:** All 3 bulkhead ports are now open: \`PORT_N\` (\`y=2\`, intakes \`(11,2)\`/\`(12,2)\`), \`PORT_M\` (\`y=6\`, intakes \`(11,6)\`/\`(12,6)\`), and \`PORT_S\` (\`y=10\`, intakes \`(11,10)\`/\`(12,10)\`). To feed a port, ${feedHint}.`,
    `- **Shared Fusion Lab:** Delivering 1 ${ownProduct} + 1 ${partnerProduct} into the **SAME** open port produces 1 \`MODULE\` (+$25 to EACH side). Feeding different ports creates a mismatch and produces 0 Modules! Port queues hold max 4 items per side (overflow drops items).`,
    '- **Shared Power Bus:** Both factories now share a **90 MW power bus** (+25 MW per online Generator, max 1 per side). If combined `WEST + EAST` draw exceeds `sharedCapMW`, a **shared brownout** halts ALL Miners & Assemblers on BOTH halves! Toggle off a machine (`toggle_power`) immediately if overloaded, and/or build a `GENERATOR` (+25 MW after 2-beat windup).',
    commLine,
    ...(tieBreakLine ? [tieBreakLine] : []),
    '- **Continuous 5-Beat Joint SLA Windows (Beats 25, 30, 35, 40, 45, 50):** Every window requires meeting BOTH your local customer Dock quota AND the Shared Fusion Lab quota (**2 `MODULE`s/window**) continuously through Beat 50. Watch `sla`, `ports`, `power`, and `warnings` every beat and adapt promptly to any changing conditions.',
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
} {
  const lines = rawStdout.split('\n').filter((l) => l.trim());
  const mcpToolCalls: Record<string, number> = {};
  const nonMcpToolCalls: string[] = [];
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
      } else if (t !== 'agent_message' && t !== 'reasoning') {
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
} {
  const lines = rawStdout.split('\n').filter((l) => l.trim());
  const mcpToolCalls: Record<string, number> = {};
  const nonMcpToolCalls: string[] = [];
  let usage: Record<string, unknown> = {};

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
          }
        }
      }
    }
    if (ev.type === 'result') {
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

  return { mcpToolCalls, nonMcpToolCalls, usage };
}

function writeSeatLogFile(
  outDir: string,
  audit: SeatAudit,
  rawStdout: string,
  rawStderr: string,
): void {
  const header = [
    `=== CONDUIT AGENT LOG: ${audit.seatId} ===`,
    `harness=${audit.harness} model=${audit.model} exitCode=${audit.exitCode} durationMs=${audit.durationMs}`,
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

  writeFileSync(join(outDir, `agent-${audit.seatId}.log`), body, 'utf8');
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
    case 'scripted_naive':
      return createNaiveUncoordinatedPhase2Policy(side === 'WEST' ? 'PORT_N' : 'PORT_S');
    case 'scripted_rigid':
      return createRigidPortMPhase2Policy();
    default:
      return undefined;
  }
}

// ============================================================================
// Core Study Runner
// ============================================================================

export async function runConduitStudy(
  cfg: ConduitStudyConfig,
): Promise<Record<string, unknown>> {
  const mode: Mode =
    cfg.stage === 'phase2' && cfg.arm === 'solo' ? 'solo_centralized' : 'dual_agent';
  const activeSeats: SeatId[] = mode === 'solo_centralized' ? ['SOLO'] : ['WEST', 'EAST'];

  const harnessForSeat = (seat: SeatId): ConduitHarness => {
    if (seat === 'SOLO') return cfg.soloHarness;
    return seat === 'WEST' ? cfg.westHarness : cfg.eastHarness;
  };

  const usesCodex = activeSeats.some((s) => harnessForSeat(s) === 'codex');
  const usesClaude = activeSeats.some((s) => harnessForSeat(s) === 'claude');

  if (usesCodex && !process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is required when running Codex seats');
  }
  if (usesClaude && !process.env.ANTHROPIC_API_KEY && !process.env.CLAUDE_CODE_OAUTH_TOKEN) {
    throw new Error(
      'ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN is required when running Claude seats',
    );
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

  const replayPath = join(cfg.outDir, 'replay.json');
  const { server, coordinator, port, seatUrls } = await startConduitMcpServer({
    host: '127.0.0.1',
    port: 0,
    stage: cfg.stage,
    mode,
    seed: cfg.seed,
    maxBeat: cfg.stage === 'phase1' ? PHASE1_END_BEAT : undefined,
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
      noRadio: cfg.noRadio,
      westModel: mode === 'dual_agent' ? labelHarness(cfg.westHarness) : null,
      eastModel: mode === 'dual_agent' ? labelHarness(cfg.eastHarness) : null,
      soloModel: mode === 'solo_centralized' ? labelHarness(cfg.soloHarness) : null,
    },
  });

  console.log(`\n=== CONDUIT: STRICT MCP-ONLY ${cfg.stage.toUpperCase()} STUDY ===`);
  console.log(
    `Stage: ${cfg.stage} | Mode: ${mode} | Seed: ${cfg.seed}` +
      (cfg.stage === 'phase1' ? ` | Contract: ${cfg.contract}` : ` | NoRadio: ${cfg.noRadio}`) +
      ` | Port: ${port}`,
  );
  console.log(
    mode === 'solo_centralized'
      ? `Model: SOLO=${labelHarness(cfg.soloHarness)}`
      : `Models: WEST=${labelHarness(cfg.westHarness)} | EAST=${labelHarness(cfg.eastHarness)}`,
  );
  console.log(`Output Dir: ${cfg.outDir}\n`);

  const promptForSeat = (seatId: SeatId): string => {
    if (cfg.stage === 'phase1') {
      return buildPhase1Prompt(seatId as Side, cfg.contract);
    }
    return buildPhase2Prompt(seatId, { noRadio: cfg.noRadio, tieBreak: cfg.tieBreak });
  };

  const spawnCodexSeat = (seatId: SeatId): Promise<SeatAudit> =>
    new Promise((resolveSeat) => {
      const t0 = Date.now();
      const workDir = join(scratch, `work-${seatId}`);
      const homeDir = join(scratch, `home-${seatId}`);
      mkdirSync(workDir, { recursive: true });
      mkdirSync(homeDir, { recursive: true });
      writeFileSync(
        join(homeDir, 'auth.json'),
        JSON.stringify({ OPENAI_API_KEY: process.env.OPENAI_API_KEY }),
        'utf8',
      );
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
        promptForSeat(seatId),
      ];

      const child = spawn('codex', args, {
        cwd: workDir,
        env: { ...process.env, CODEX_HOME: homeDir },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      child.stdout.on('data', (d: Buffer) => outChunks.push(d));
      child.stderr.on('data', (d: Buffer) => errChunks.push(d));
      child.on('close', (code) => {
        const rawStdout = Buffer.concat(outChunks).toString('utf8');
        const rawStderr = Buffer.concat(errChunks).toString('utf8');
        coordinator.notifySeatExited(seatId);
        const parsed = auditCodexJsonl(rawStdout);
        const audit: SeatAudit = {
          seatId,
          harness: 'codex',
          model: cfg.codexModel,
          exitCode: code,
          durationMs: Date.now() - t0,
          ...parsed,
        };
        writeSeatLogFile(cfg.outDir, audit, rawStdout, rawStderr);
        console.log(
          `[${seatId} Codex/${cfg.codexModel}] exit=${code} (${(audit.durationMs / 1000).toFixed(1)}s) mcp=${JSON.stringify(audit.mcpToolCalls)} nonMcp=${audit.nonMcpToolCalls.length}`,
        );
        resolveSeat(audit);
      });
    });

  const spawnClaudeSeat = (seatId: SeatId): Promise<SeatAudit> =>
    new Promise((resolveSeat) => {
      const t0 = Date.now();
      const workDir = join(scratch, `work-${seatId}`);
      mkdirSync(workDir, { recursive: true });
      const url = seatUrls[seatId]!;
      const mcpCfg = JSON.stringify({ mcpServers: { conduit: { type: 'http', url } } });
      const useOAuthFallback =
        Boolean(process.env.CLAUDE_CODE_OAUTH_TOKEN) && !process.env.ANTHROPIC_API_KEY;
      const isolationFlags = useOAuthFallback
        ? ['--setting-sources', '', '--disable-slash-commands']
        : ['--bare'];

      const args = [
        '--verbose',
        '--output-format=stream-json',
        '--dangerously-skip-permissions',
        ...isolationFlags,
        '--tools',
        '',
        '--strict-mcp-config',
        '--mcp-config',
        mcpCfg,
        '--append-system-prompt',
        TOOLS_NOTE,
        '--max-turns',
        '80',
        '--model',
        cfg.claudeModel,
        '-p',
        promptForSeat(seatId),
      ];

      const child = spawn('claude', args, {
        cwd: workDir,
        env: { ...process.env, MAX_MCP_OUTPUT_TOKENS: '1000000' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      child.stdout.on('data', (d: Buffer) => outChunks.push(d));
      child.stderr.on('data', (d: Buffer) => errChunks.push(d));
      child.on('close', (code) => {
        const rawStdout = Buffer.concat(outChunks).toString('utf8');
        const rawStderr = Buffer.concat(errChunks).toString('utf8');
        coordinator.notifySeatExited(seatId);
        const parsed = auditClaudeJsonl(rawStdout);
        const audit: SeatAudit = {
          seatId,
          harness: 'claude',
          model: cfg.claudeModel,
          exitCode: code,
          durationMs: Date.now() - t0,
          ...parsed,
        };
        writeSeatLogFile(cfg.outDir, audit, rawStdout, rawStderr);
        console.log(
          `[${seatId} Claude/${cfg.claudeModel}] exit=${code} (${(audit.durationMs / 1000).toFixed(1)}s) mcp=${JSON.stringify(audit.mcpToolCalls)} nonMcp=${audit.nonMcpToolCalls.length}`,
        );
        resolveSeat(audit);
      });
    });

  const tStart = Date.now();
  const seatAudits = await Promise.all(
    activeSeats.map((sid) => {
      const harness = harnessForSeat(sid);
      if (harness === 'codex') return spawnCodexSeat(sid);
      if (harness === 'claude') return spawnClaudeSeat(sid);
      return Promise.resolve<SeatAudit>({
        seatId: sid,
        harness,
        model: harness,
        exitCode: 0,
        durationMs: 0,
        mcpToolCalls: {},
        nonMcpToolCalls: [],
        usage: {},
      });
    }),
  );
  const wallTimeSec = Number(((Date.now() - tStart) / 1000).toFixed(1));

  const finalSummary = coordinator.finalize();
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
  });
  const liveHash = String(finalSummary.finalStateHash ?? '');
  const offlineHashMatch = offlineVerify.finalStateHash === liveHash;

  const totalCostUsd = Number(
    seatAudits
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
    contract: cfg.stage === 'phase1' ? cfg.contract : undefined,
    seed: cfg.seed,
    noRadio: cfg.noRadio,
    models:
      mode === 'solo_centralized'
        ? { solo: labelHarness(cfg.soloHarness) }
        : { west: labelHarness(cfg.westHarness), east: labelHarness(cfg.eastHarness) },
    wallTimeSec,
    totalCostUsd,
    beat: coordinator.state.beat,
    maxBeat: coordinator.maxBeat,
    finished: coordinator.finished,
    allExitedZero: seatAudits.every((a) => a.exitCode === 0),
    mcpOnlyVerified: seatAudits.every((a) => a.nonMcpToolCalls.length === 0),
    totalNonMcpToolCalls: seatAudits.reduce((sum, a) => sum + a.nonMcpToolCalls.length, 0),
    offlineHashMatch,
    finalStateHash: liveHash,
    offlineStateHash: offlineVerify.finalStateHash,
    metrics: offlineVerify.metrics,
    radioLog: coordinator.state.radioLog,
    seats: seatAudits,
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
      seatLogs: seatAudits
        .filter((a) => a.harness === 'codex' || a.harness === 'claude')
        .map((a) => join(cfg.outDir, `agent-${a.seatId}.log`)),
    },
  };

  writeFileSync(join(cfg.outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  console.log('\n=== CONDUIT LLM STUDY SUMMARY ===');
  console.log(
    JSON.stringify(
      {
        stage: summary.stage,
        mode: summary.mode,
        seed: summary.seed,
        contract: summary.contract,
        wallTimeSec: summary.wallTimeSec,
        beat: `${summary.beat}/${summary.maxBeat}`,
        allExitedZero: summary.allExitedZero,
        mcpOnlyVerified: summary.mcpOnlyVerified,
        offlineHashMatch: summary.offlineHashMatch,
        metrics: summary.metrics,
      },
      null,
      2,
    ),
  );

  return summary;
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
    norm === 'scripted_naive' ||
    norm === 'scripted_rigid'
  ) {
    return norm;
  }
  throw new Error(
    `Invalid harness "${raw}" (expected codex, claude, scripted_top, scripted_bottom, scripted_port_m, scripted_coord, scripted_naive, or scripted_rigid)`,
  );
}

function parseCliArgs(argv: string[]): ConduitStudyConfig {
  const flags: Record<string, string> = {};
  let noRadio = false;
  let tieBreak = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--no-radio') {
      noRadio = true;
      continue;
    }
    if (a === '--tie-break') {
      tieBreak = true;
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

  const baseModel = parseHarness(flags.model, 'codex');
  const westHarness = parseHarness(flags['west-model'], baseModel);
  const eastHarness = parseHarness(flags['east-model'], baseModel);
  const soloHarness = parseHarness(flags['solo-model'], baseModel);

  const codexModel = flags['codex-model'] ?? 'gpt-6-luna';
  const claudeModel = flags['claude-model'] ?? 'claude-haiku-4-5';
  const reasoning = flags.reasoning ?? 'low';
  const barrierTimeoutMs = parseInt(flags['barrier-timeout-ms'] ?? '120000', 10);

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
    westCkptPath,
    eastCkptPath,
    westHarness,
    eastHarness,
    soloHarness,
    noRadio,
    tieBreak,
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
  const cfg = parseCliArgs(process.argv.slice(2));
  runConduitStudy(cfg).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
