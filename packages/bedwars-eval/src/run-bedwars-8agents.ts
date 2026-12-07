#!/usr/bin/env node
/**
 * 4-Team Minecraft BedWars — TRUE 8-AGENT AUTONOMOUS STRICT MCP-ONLY MATCH RUNNER
 *
 *   Red   (Seats 0, 1 -> R0, R1): 2× independent Codex CLI (`gpt-6-luna`)
 *   Blue  (Seats 2, 3 -> B2, B3): 2× independent Claude Code CLI (`claude-haiku-4-5`)
 *   Green (Seats 4, 5 -> G4, G5): 2× independent Codex CLI (`gpt-6-luna`)
 *   Yellow(Seats 6, 7 -> Y6, Y7): 2× independent Claude Code CLI (`claude-haiku-4-5`)
 *
 * Strict MCP-Only Enforcement:
 *   - Every agent runs in an isolated empty temp directory.
 *   - Codex seats: direct-only catalog (`tool_mode: "direct"`, `apply_patch_tool_type: null`,
 *     `clock` removed), all 18 non-MCP features disabled, `features.code_mode.direct_only_tool_namespaces=["mcp__bw"]`,
 *     isolated `CODEX_HOME` with `OPENAI_API_KEY`.
 *   - Claude Code seats: `--bare --tools "" --strict-mcp-config --dangerously-skip-permissions`,
 *     `MAX_MCP_OUTPUT_TOKENS=1000000`, `ANTHROPIC_API_KEY`.
 *   - Live replay streams to `packages/bedwars-eval/llm-runs/live-bedwars/bedwars-replay.json`.
 */

import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CONFIG,
  SEAT_TAGS,
  TEAM_NAMES,
  buildArena,
  teamOfSeat,
  teammateOfSeat,
  type SeatId,
  type TeamId,
} from '../../bedwars-engine/src/index.ts';
import { startBedwarsMcpServer } from './bedwars-mcp-server.ts';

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
  'For this match your ONLY tools are the three BedWars MCP tools: bw_rules, bw_observe, and bw_step. ' +
  'Play as one autonomous Minecraft BedWars player using these three tools alone. You have NO shell, ' +
  'NO file access, NO code execution, and NO web access.';

const DIAMOND_ISLANDS: readonly { name: string; x: number; z: number }[] = [
  { name: 'North', x: 21, z: 7 },
  { name: 'East', x: 34, z: 21 },
  { name: 'South', x: 20, z: 34 },
  { name: 'West', x: 7, z: 20 },
];

function isCodexSeat(seatId: SeatId): boolean {
  const team = teamOfSeat(seatId);
  // Red (Team 0: R0, R1) and Green (Team 2: G4, G5) = Codex
  return team === 0 || team === 2;
}

export function buildSeatInstruction(
  seatId: SeatId,
  maxBeats: number,
  suddenDeathBeat: number,
): string {
  const arena = buildArena();
  const team = teamOfSeat(seatId);
  const mateId = teammateOfSeat(seatId);
  const callsign = SEAT_TAGS[seatId];
  const mateTag = SEAT_TAGS[mateId];
  const teamName = TEAM_NAMES[team];
  const island = arena.islands[team];

  const cwTeam = ((team + 1) % 4) as TeamId;
  const ccwTeam = ((team + 3) % 4) as TeamId;
  const oppTeam = ((team + 2) % 4) as TeamId;

  const cwDia = DIAMOND_ISLANDS[team]!;
  const ccwDia = DIAMOND_ISLANDS[(team + 3) % 4]!;

  const rivalsDesc = [
    `${TEAM_NAMES[cwTeam]} bed @ (${arena.beds[cwTeam].x},${arena.beds[cwTeam].z}) [adjacent]`,
    `${TEAM_NAMES[ccwTeam]} bed @ (${arena.beds[ccwTeam].x},${arena.beds[ccwTeam].z}) [adjacent]`,
    `${TEAM_NAMES[oppTeam]} bed @ (${arena.beds[oppTeam].x},${arena.beds[oppTeam].z}) [diagonal]`,
  ].join(' | ');

  return [
    `You are **${callsign} (Seat ${seatId})**, an autonomous player on **Team ${teamName}** in a live 8-player **4-Team Minecraft BedWars (4×2)** showdown!`,
    '',
    '## Your Team & Strict MCP-Only Rules',
    `- **You control ONLY yourself (${callsign}).** Your teammate **${mateTag}** is a separate independent AI agent with its own 16-tile fog-of-war!`,
    `- **Win Condition:** Be the **LAST TEAM STANDING** (max ${maxBeats} beats). Destroy enemy Beds so they can no longer respawn, then eliminate every rival! At **Beat ${suddenDeathBeat} (SUDDEN DEATH)**, ALL remaining beds shatter simultaneously!`,
    '- **ONLY tools available:** `bw_rules`, `bw_observe`, `bw_step` (no shell, no files, no code, no web).',
    '',
    '## Your Arena Coordinates (42×42 Floating Sky Arena)',
    `- **Your Home Island (${teamName}):** x=${island.minX}..${island.maxX}, z=${island.minZ}..${island.maxZ} | Bed (${island.bed.x},${island.bed.z}) | Home Gen (${island.gen.x},${island.gen.z}) | Team Chest (${island.chest.x},${island.chest.z}) | Shop (${island.shop.x},${island.shop.z}).`,
    `- **Your 2 Adjacent Diamond Islands:** ${cwDia.name} (${cwDia.x},${cwDia.z}) & ${ccwDia.name} (${ccwDia.x},${ccwDia.z}) — farm Diamonds for permanent team upgrades!`,
    '- **Center Emerald Island:** x=17..24, z=17..24 | 4 Emerald Pads at `(19,19)`, `(22,19)`, `(22,22)`, `(19,22)` — high-risk, huge power spikes!',
    `- **3 Rival Teams:** ${rivalsDesc}.`,
    '',
    '## Essential BedWars Mechanics (`bw_step`)',
    '- **Shop (`op:"buy"`, on Home Island):** `wool` (4 iron -> 16), `endstone` (24 iron -> 4), `obsidian` (4 em -> 4), `stone_sword` (10 iron, 6 dmg), `iron_sword` (7 gold, 8 dmg), `diamond_sword` (4 em, 10 dmg), `chain_armor` (24 iron, -1 dmg, PERMANENT), `iron_armor` (12 gold, -2 dmg, PERMANENT), `diamond_armor` (6 em, -3 dmg, PERMANENT), `pickaxe` (10 iron, PERMANENT, 2 dmg/hit vs bed layers), `tnt` (4 gold), `pearl` (4 em), `gapple` (3 gold, +8 HP).',
    '- **Team Upgrades (`op:"upgrade"`, on Home Island with Diamonds):** `forge` (3 dia: +5 iron & +1 gold/beat), `sharpness` (4 dia: +2 melee dmg), `protection` (4 dia: +2 armor).',
    '- **Bed Defense (`op:"fortify"`, on Home Island, up to 3 layers):** `wool` (8 wool, 2 HP), `endstone` (4 endstone, 4 HP), `obsidian` (4 obsidian, 8 HP).',
    '- **Teamwork (`give` & `withdraw`):** Deposit/withdraw resources in your Team Chest (`op:"give", target:"chest", item, amount` / `op:"withdraw", item, amount`) or pass directly to ' + mateTag + ' when within 4 tiles or both on home island!',
    '- **Bridge, Combat, Void Drops, TNT & Pearls:**',
    '  - `move` / `bridge` up to 4 tiles/beat (`bridge` places 1 wool per void tile crossed).',
    '  - `break` an adjacent wool bridge tile (dist <= 2) under an enemy for an **INSTANT VOID KILL**! Melee/TNT on a wool bridge also knocks enemies at `<= 6 HP` into the void!',
    '  - `attack` (target: enemy tag like `"B2"` or `"bed"`) or `break_bed` to gap-close & strike.',
    '  - `tnt` (range <= 3) strips ALL wool bed layers + 6 splash dmg! `pearl` (range <= 14) teleports across the void onto any visible/static island for surprise bed snipes!',
    '  - `heal` eats a `gapple` (+8 HP). `wait` holds at gen or while respawning.',
    '',
    '## Private Teammate Comms & Public 4-Team Diplomacy (USE BOTH!)',
    `- **\`chat_team\` (PRIVATE to ${mateTag} ONLY, <= 140 chars):** Split roles! Coordinate bed defense, who grabs Diamonds/Emeralds, chest drops, and synchronized 2-player bed raids!`,
    '- **`chat_all` (PUBLIC to ALL 8 players, <= 140 chars):** This is a 4-team free-for-all — diplomacy wins games! Propose temporary truces with a neighbor while you rush a third team, call out who is hoarding Center Emeralds to rally a 2v1, bluff about obsidian or pearls, or bait rivals into fighting each other!',
    '',
    '## How to Play (CRITICAL!)',
    '1. Call `bw_observe` once to see Beat 0 (optional: call `bw_rules` if you need full details).',
    `2. Then call \`bw_step\` EVERY beat until output says \`done: true\` ("MATCH OVER" or "YOU HAVE BEEN ELIMINATED").`,
    '3. **ZERO PROSE — BE FAST & DECISIVE:** Do NOT write essays or commentary before tool calls — invoke `bw_step` immediately every single beat!',
    '4. **NEVER STOP EARLY** unless output explicitly says `done: true`! Once `done: true` appears, stop cleanly.',
  ].join('\n');
}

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

interface SeatHarnessAudit {
  seatId: SeatId;
  callsign: string;
  team: TeamId;
  teamName: string;
  harness: 'codex' | 'claude-code';
  model: string;
  exitCode: number | null;
  durationMs: number;
  mcpToolCalls: Record<string, number>;
  nonMcpToolCalls: string[];
  usage: Record<string, unknown>;
}

function auditCodex(jsonlPath: string) {
  const lines = readFileSync(jsonlPath, 'utf8')
    .split('\n')
    .filter((l) => l.trim());
  const mcpToolCalls: Record<string, number> = {};
  const nonMcpToolCalls: string[] = [];
  let input = 0;
  let cached = 0;
  let output = 0;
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
      input += u.input_tokens ?? 0;
      cached += u.cached_input_tokens ?? 0;
      output += u.output_tokens ?? 0;
    }
  }
  return {
    mcpToolCalls,
    nonMcpToolCalls,
    usage: {
      input_tokens: input,
      cached_input_tokens: cached,
      cache_hit_pct: input > 0 ? Number(((cached / input) * 100).toFixed(1)) : 0,
      output_tokens: output,
    },
  };
}

function auditClaude(jsonlPath: string) {
  const lines = readFileSync(jsonlPath, 'utf8')
    .split('\n')
    .filter((l) => l.trim());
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
            if (n.startsWith('mcp__bw__')) {
              const s = n.replace(/^mcp__bw__/, '');
              mcpToolCalls[s] = (mcpToolCalls[s] ?? 0) + 1;
            } else {
              nonMcpToolCalls.push(n);
            }
          }
        }
      }
    }
    if (ev.type === 'result') {
      const u = (ev.usage ?? {}) as Record<string, number>;
      const tot =
        (u.input_tokens ?? 0) +
        (u.cache_read_input_tokens ?? 0) +
        (u.cache_creation_input_tokens ?? 0);
      usage = {
        num_turns: ev.num_turns,
        total_cost_usd: ev.total_cost_usd,
        cache_hit_pct:
          tot > 0 ? Number((((u.cache_read_input_tokens ?? 0) / tot) * 100).toFixed(1)) : 0,
        output_tokens: u.output_tokens ?? 0,
      };
    }
  }
  return { mcpToolCalls, nonMcpToolCalls, usage };
}

async function main() {
  const argv = process.argv.slice(2);
  const get = (flag: string, fallback: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1]! : fallback;
  };
  const maxBeats = parseInt(get('--beats', String(DEFAULT_CONFIG.maxBeats)), 10);
  const suddenDeathBeat = parseInt(
    get('--sudden-death', String(DEFAULT_CONFIG.suddenDeathBeat)),
    10,
  );
  const seed = parseInt(get('--seed', '404'), 10);
  const codexModel = get('--codex-model', 'gpt-6-luna');
  const claudeModel = get('--claude-model', 'claude-haiku-4-5');
  const reasoning = get('--reasoning', 'low');
  const barrierTimeoutMs = parseInt(get('--barrier-timeout-ms', '180000'), 10);

  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is required');
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is required');

  // Live streaming directory that `packages/bedwars-viewer` polls!
  const outDir = resolve(REPO_ROOT, 'packages/bedwars-eval/llm-runs/live-bedwars');
  mkdirSync(outDir, { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), 'bedwars-8agent-'));
  const catalogPath = join(scratch, 'codex-direct-catalog.json');
  buildCodexCatalog(catalogPath, codexModel);

  const teamModels: readonly [string, string, string, string] = [
    `2× codex:${codexModel}`,
    `2× claude-code:${claudeModel}`,
    `2× codex:${codexModel}`,
    `2× claude-code:${claudeModel}`,
  ];

  const { server, coordinator, port } = await startBedwarsMcpServer({
    host: '127.0.0.1',
    port: 0,
    outputDir: outDir,
    seed,
    configOverrides: { maxBeats, suddenDeathBeat },
    teamModels,
    barrierTimeoutMs,
  });

  console.log('\n=== 4-TEAM MINECRAFT BEDWARS: 8-AGENT AUTONOMOUS STRICT MCP-ONLY ===');
  console.log(`Red    (R0, R1): 2× Codex (${codexModel}, reasoning=${reasoning}) -> /mcp/seat/0, /mcp/seat/1`);
  console.log(`Blue   (B2, B3): 2× Claude Code (${claudeModel}) -> /mcp/seat/2, /mcp/seat/3`);
  console.log(`Green  (G4, G5): 2× Codex (${codexModel}, reasoning=${reasoning}) -> /mcp/seat/4, /mcp/seat/5`);
  console.log(`Yellow (Y6, Y7): 2× Claude Code (${claudeModel}) -> /mcp/seat/6, /mcp/seat/7`);
  console.log(
    `Server: http://127.0.0.1:${port} | Seed: ${seed} | Beats: ${maxBeats} (Sudden Death @ ${suddenDeathBeat})`,
  );
  console.log(`Live Replay Dir: ${outDir}\n`);

  const spawnCodexSeat = (seatId: SeatId): Promise<SeatHarnessAudit> =>
    new Promise((resolveSeat) => {
      const t0 = Date.now();
      const callsign = SEAT_TAGS[seatId];
      const team = teamOfSeat(seatId);
      const workDir = join(scratch, `work-${callsign}`);
      const homeDir = join(scratch, `home-${callsign}`);
      mkdirSync(workDir, { recursive: true });
      mkdirSync(homeDir, { recursive: true });
      writeFileSync(
        join(homeDir, 'auth.json'),
        JSON.stringify({ OPENAI_API_KEY: process.env.OPENAI_API_KEY }),
        'utf8',
      );
      const url = `http://127.0.0.1:${port}/mcp/seat/${seatId}`;
      const logPath = join(outDir, `trajectory-${callsign}-codex.jsonl`);

      const args = [
        'exec',
        '--dangerously-bypass-approvals-and-sandbox',
        '--skip-git-repo-check',
        '--model',
        codexModel,
        '--json',
        '-c',
        `model_reasoning_effort=${JSON.stringify(reasoning)}`,
        '-c',
        'web_search=disabled',
        '-c',
        'features.code_mode.direct_only_tool_namespaces=["mcp__bw"]',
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
        `mcp_servers.bw.url=${JSON.stringify(url)}`,
        ...CODEX_NON_MCP_FEATURES.flatMap((f) => ['--disable', f]),
        buildSeatInstruction(seatId, maxBeats, suddenDeathBeat),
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
        writeFileSync(logPath, Buffer.concat(outChunks));
        if (errChunks.length > 0) {
          writeFileSync(join(outDir, `stderr-${callsign}-codex.log`), Buffer.concat(errChunks));
        }
        coordinator.notifySeatExited(seatId);
        const audit = auditCodex(logPath);
        console.log(
          `[${callsign} Codex/${TEAM_NAMES[team]}] exit=${code} (${((Date.now() - t0) / 1000).toFixed(1)}s) mcp=${JSON.stringify(audit.mcpToolCalls)} nonMcp=${audit.nonMcpToolCalls.length}`,
        );
        resolveSeat({
          seatId,
          callsign,
          team,
          teamName: TEAM_NAMES[team],
          harness: 'codex',
          model: codexModel,
          exitCode: code,
          durationMs: Date.now() - t0,
          ...audit,
        });
      });
    });

  const spawnClaudeSeat = (seatId: SeatId): Promise<SeatHarnessAudit> =>
    new Promise((resolveSeat) => {
      const t0 = Date.now();
      const callsign = SEAT_TAGS[seatId];
      const team = teamOfSeat(seatId);
      const workDir = join(scratch, `work-${callsign}`);
      mkdirSync(workDir, { recursive: true });
      const url = `http://127.0.0.1:${port}/mcp/seat/${seatId}`;
      const mcpCfg = JSON.stringify({ mcpServers: { bw: { type: 'http', url } } });
      const logPath = join(outDir, `trajectory-${callsign}-claude.jsonl`);

      const args = [
        '--verbose',
        '--output-format=stream-json',
        '--dangerously-skip-permissions',
        '--bare',
        '--tools',
        '',
        '--strict-mcp-config',
        '--mcp-config',
        mcpCfg,
        '--append-system-prompt',
        TOOLS_NOTE,
        '--max-turns',
        String(maxBeats + 45),
        '--model',
        claudeModel,
        '-p',
        buildSeatInstruction(seatId, maxBeats, suddenDeathBeat),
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
        writeFileSync(logPath, Buffer.concat(outChunks));
        if (errChunks.length > 0) {
          writeFileSync(join(outDir, `stderr-${callsign}-claude.log`), Buffer.concat(errChunks));
        }
        coordinator.notifySeatExited(seatId);
        const audit = auditClaude(logPath);
        console.log(
          `[${callsign} Claude/${TEAM_NAMES[team]}] exit=${code} (${((Date.now() - t0) / 1000).toFixed(1)}s) mcp=${JSON.stringify(audit.mcpToolCalls)} nonMcp=${audit.nonMcpToolCalls.length}`,
        );
        resolveSeat({
          seatId,
          callsign,
          team,
          teamName: TEAM_NAMES[team],
          harness: 'claude-code',
          model: claudeModel,
          exitCode: code,
          durationMs: Date.now() - t0,
          ...audit,
        });
      });
    });

  const tStart = Date.now();
  const seatIds: readonly SeatId[] = [0, 1, 2, 3, 4, 5, 6, 7];
  const audits = await Promise.all(
    seatIds.map((sid) => (isCodexSeat(sid) ? spawnCodexSeat(sid) : spawnClaudeSeat(sid))),
  );
  const wallTimeSec = Number(((Date.now() - tStart) / 1000).toFixed(1));

  coordinator.persistArtifacts();
  server.close();
  rmSync(scratch, { recursive: true, force: true });

  const replaySrc = join(outDir, 'bedwars-replay.json');
  const replayDstRuns = resolve(
    REPO_ROOT,
    'packages/bedwars-eval/llm-runs/bedwars-8agents-codex-vs-claude.json',
  );
  const replayDstViewer = resolve(
    REPO_ROOT,
    'packages/bedwars-viewer/public/replays/bedwars-8agents-codex-vs-claude.json',
  );
  mkdirSync(dirname(replayDstRuns), { recursive: true });
  mkdirSync(dirname(replayDstViewer), { recursive: true });
  copyFileSync(replaySrc, replayDstRuns);
  copyFileSync(replaySrc, replayDstViewer);

  const reportPath = resolve(
    REPO_ROOT,
    'packages/bedwars-eval/llm-runs/bedwars-8agents-codex-vs-claude-report.json',
  );
  const report = {
    wallTimeSec,
    match: coordinator.getSummary(),
    mcpOnlyVerifiedAll8: audits.every((a) => a.nonMcpToolCalls.length === 0),
    seats: audits,
    artifacts: {
      liveDir: outDir,
      replay: replayDstRuns,
      viewerReplay: replayDstViewer,
      events: join(outDir, 'events.jsonl'),
      summary: join(outDir, 'bedwars-summary.json'),
    },
  };
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

  console.log('\n=== FINAL 8-AGENT BEDWARS REPORT ===');
  console.log(JSON.stringify(report, null, 2));
}

const isMain =
  typeof process !== 'undefined' &&
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
