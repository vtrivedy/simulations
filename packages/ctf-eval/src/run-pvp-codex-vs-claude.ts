#!/usr/bin/env node
/**
 * Banner Run — Pure 4v4 CTF Head-to-Head Native Harness PvP Runner
 *
 *   Ember (Team 0, units 0,1,2,3): Codex CLI (`gpt-6-luna`) — STRICT MCP-ONLY
 *   Tide  (Team 1, units 4,5,6,7): Claude Code CLI (`claude-haiku-4-5`) — STRICT MCP-ONLY
 *
 * Both agents run in empty temporary directories with ZERO shell, ZERO files,
 * ZERO code execution, ZERO web access — strictly restricted to our 3 Streamable
 * HTTP MCP tools (`ctf_rules`, `ctf_observe`, `ctf_step`) over `/mcp/ember` and `/mcp/tide`.
 */

import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPvpMcpServer } from './pvp-mcp-server.ts';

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
  'For this match your ONLY tools are the three CTF MCP tools: ctf_rules, ctf_observe, and ctf_step. ' +
  'Play the entire match using these three tools alone. You have NO shell, NO file access, NO code execution, ' +
  'and NO web access.';

function buildTeamInstruction(team: 0 | 1, beats: number): string {
  const isEmber = team === 0;
  const teamName = isEmber ? 'Ember' : 'Tide';
  const oppName = isEmber ? 'Tide' : 'Ember';
  const myIds = isEmber ? ['0', '1', '2', '3'] : ['4', '5', '6', '7'];
  const halfBeats = Math.floor(beats / 2);
  const h1Half = isEmber ? 'WEST (x <= 23)' : 'EAST (x >= 24)';
  const h2Half = isEmber ? 'EAST (x >= 24)' : 'WEST (x <= 23)';
  const h1Home = isEmber ? '(10,11)' : '(37,12)';
  const h1Enemy = isEmber ? '(37,12)' : '(10,11)';
  const exampleOrder = isEmber
    ? '{"0":{"op":"go","x":22,"z":4},"1":{"op":"go","x":22,"z":11},"2":{"op":"go","x":22,"z":12},"3":{"op":"go","x":22,"z":19}}'
    : '{"4":{"op":"go","x":25,"z":4},"5":{"op":"go","x":25,"z":11},"6":{"op":"go","x":25,"z":12},"7":{"op":"go","x":25,"z":19}}';

  return [
    `You are the live team commander for **${teamName}** in a live head-to-head **Pure 4v4 Capture The Flag** match against **${oppName}**!`,
    '',
    '## Strict Tool Constraint',
    '- Your ONLY available tools are `ctf_rules`, `ctf_observe`, and `ctf_step` from the `ctf` MCP server.',
    '- Do NOT try to run shell commands, read files, or write code — none exist.',
    '',
    '## Your Team & Match Setup',
    `- **Your Team:** ${teamName} (Unit IDs: ${myIds.join(', ')})`,
    `- **Match Length:** ${beats} beats total (Halftime side-swap at Beat ${halfBeats}).`,
    `- **Half 1 (Beats 0..${halfBeats - 1}):** Your half is **${h1Half}**. Your home pedestal (H) is ${h1Home}. Enemy pedestal (X) is ${h1Enemy}.`,
    `- **Half 2 (Beats ${halfBeats}..${beats - 1}):** Sides swap! Your half becomes **${h2Half}** and pedestals swap. Existing river bridges stay!`,
    '',
    '## Pure 4v4 Rules (Read Carefully — Everything You Need)',
    '1. **River starts with ZERO bridges!** Columns `x=23` and `x=24` are water (`~`). There are 3 equal crossing lanes (`North z=4`, `Center z=11/12`, `South z=19`) where **1 single `place` plank** completes a bridge! Move a unit adjacent to the `~` gap tile (`adjWaterGap` is printed for you!) and call `{"op":"place","x":gapX,"z":gapZ}`.',
    '2. **Movement:** Units move up to **4 tiles/beat** (3 tiles/beat while carrying a flag) along shortest walkable path. Both teams act simultaneously every beat.',
    '3. **Universal Own-Half Tagging:** ANY of your 4 units can `{"op":"tag","target":<enemyId>}` ANY enemy who is on **YOUR half** AND within Manhattan distance <= 1 (1 HP = instant KO, enemy drops flag & respawns in 2 beats; 1-beat tag cooldown). You CANNOT tag enemies on their own half!',
    '4. **Scoring:** Walk onto the enemy flag (`E`) to auto-pick it up, then bring it onto your own home pedestal (`H`) while your own flag is home. You can also `{"op":"pass","target":<allyId>}` (dist <= 1) or `{"op":"throw","x":tx,"z":tz}` (range <= 6) to relay the flag across the river or past defenders!',
    '5. **Demolition:** `{"op":"demo","x":px,"z":pz}` destroys an adjacent plank (`=`) — great for cutting off enemy pursuers or stranding an enemy crossing!',
    '6. **Return Dropped Flag:** Walk onto your own dropped flag (`F`) to return it instantly to your pedestal.',
    '',
    '## How to Play (IMPORTANT!)',
    '1. First call `ctf_observe` once to inspect Beat 0.',
    `2. Then call \`ctf_step\` on EVERY SINGLE BEAT from Beat 0 through Beat ${beats - 1} until the tool output says \`done: true\` ("MATCH OVER").`,
    `   Example Beat 0 call: \`orders = ${exampleOrder}\`, \`plan = "Rush banks to bridge North, Center, and South"\``,
    '3. Every `ctf_step` call automatically returns the beat events AND the fresh 2D ASCII fog-of-war map for the next beat — you do NOT need to call `ctf_observe` between beats.',
    '4. **Be fast & decisive:** Do NOT write long prose before calling `ctf_step` — go straight to the `ctf_step` tool call each beat!',
    '5. **NEVER STOP EARLY!** Keep calling `ctf_step` beat by beat until the server returns `MATCH OVER` (`done: true`). Think sharply, adapt to the opponent, coordinate offense + defense + bridging, and play to WIN!',
  ].join('\n');
}

function buildCodexCatalog(outPath: string, modelSlug: string): void {
  const srcCatalog = resolve(REPO_ROOT, 'harbor/harness/codex-models.json');
  const catalog = JSON.parse(readFileSync(srcCatalog, 'utf8')) as { models: Array<Record<string, unknown>> };
  const entry = catalog.models.find((m) => m.slug === modelSlug);
  if (!entry) throw new Error(`Model ${modelSlug} not found in ${srcCatalog}`);
  entry.tool_mode = 'direct';
  entry.apply_patch_tool_type = null;
  const exp = Array.isArray(entry.experimental_supported_tools) ? entry.experimental_supported_tools : [];
  entry.experimental_supported_tools = exp.filter((t) => t !== 'clock');
  writeFileSync(outPath, JSON.stringify(catalog), 'utf8');
}

interface HarnessRunResult {
  name: string;
  model: string;
  exitCode: number | null;
  durationMs: number;
  rawStdoutLines: number;
  stderrTail: string;
  mcpToolCalls: Record<string, number>;
  nonMcpToolCalls: string[];
  declaredTools: string[];
  usage: Record<string, unknown>;
}

function auditCodexTrajectory(jsonlPath: string): Pick<HarnessRunResult, 'mcpToolCalls' | 'nonMcpToolCalls' | 'declaredTools' | 'usage' | 'rawStdoutLines'> {
  const raw = readFileSync(jsonlPath, 'utf8');
  const lines = raw.split('\n').filter((l) => l.trim().length > 0);
  const mcpToolCalls: Record<string, number> = {};
  const nonMcpToolCalls: string[] = [];
  let totalInput = 0;
  let totalCached = 0;
  let totalOutput = 0;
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
      const itype = String(item.type ?? '');
      if (itype === 'mcp_tool_call') {
        const t = String(item.tool ?? 'unknown');
        mcpToolCalls[t] = (mcpToolCalls[t] ?? 0) + 1;
      } else if (itype !== 'agent_message' && itype !== 'reasoning') {
        nonMcpToolCalls.push(`${itype}:${String(item.name ?? item.tool ?? '')}`);
      }
    } else if (ev.type === 'turn.completed' && ev.usage && typeof ev.usage === 'object') {
      const u = ev.usage as Record<string, number>;
      turns += 1;
      totalInput += u.input_tokens ?? 0;
      totalCached += u.cached_input_tokens ?? 0;
      totalOutput += u.output_tokens ?? 0;
    }
  }

  return {
    mcpToolCalls,
    nonMcpToolCalls,
    declaredTools: Object.keys(mcpToolCalls).map((t) => `mcp__ctf__${t}`),
    usage: {
      turns,
      input_tokens: totalInput,
      cached_input_tokens: totalCached,
      cache_hit_pct: totalInput > 0 ? Number(((totalCached / totalInput) * 100).toFixed(1)) : 0,
      output_tokens: totalOutput,
    },
    rawStdoutLines: lines.length,
  };
}

function auditClaudeTrajectory(jsonlPath: string): Pick<HarnessRunResult, 'mcpToolCalls' | 'nonMcpToolCalls' | 'declaredTools' | 'usage' | 'rawStdoutLines'> {
  const raw = readFileSync(jsonlPath, 'utf8');
  const lines = raw.split('\n').filter((l) => l.trim().length > 0);
  const mcpToolCalls: Record<string, number> = {};
  const nonMcpToolCalls: string[] = [];
  let declaredTools: string[] = [];
  let usage: Record<string, unknown> = {};

  for (const line of lines) {
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type === 'system' && ev.subtype === 'init' && Array.isArray(ev.tools)) {
      declaredTools = ev.tools.map(String);
    }
    if (ev.type === 'assistant' && ev.message && typeof ev.message === 'object') {
      const content = (ev.message as { content?: Array<Record<string, unknown>> }).content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === 'tool_use') {
            const name = String(block.name ?? '');
            if (name.startsWith('mcp__ctf__')) {
              const short = name.replace(/^mcp__ctf__/, '');
              mcpToolCalls[short] = (mcpToolCalls[short] ?? 0) + 1;
            } else {
              nonMcpToolCalls.push(name);
            }
          }
        }
      }
    }
    if (ev.type === 'result') {
      const u = (ev.usage ?? {}) as Record<string, number>;
      const inputTot = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      usage = {
        num_turns: ev.num_turns,
        total_cost_usd: ev.total_cost_usd,
        input_tokens: u.input_tokens ?? 0,
        cache_read_input_tokens: u.cache_read_input_tokens ?? 0,
        cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0,
        cache_hit_pct: inputTot > 0 ? Number((((u.cache_read_input_tokens ?? 0) / inputTot) * 100).toFixed(1)) : 0,
        output_tokens: u.output_tokens ?? 0,
      };
    }
  }

  return { mcpToolCalls, nonMcpToolCalls, declaredTools, usage, rawStdoutLines: lines.length };
}

async function main() {
  const argv = process.argv.slice(2);
  const get = (flag: string, fallback: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
  };
  const beats = parseInt(get('--beats', '30'), 10);
  const seed = parseInt(get('--seed', '404'), 10);
  const codexModel = get('--codex-model', 'gpt-6-luna');
  const claudeModel = get('--claude-model', 'claude-haiku-4-5');
  const reasoningEffort = get('--reasoning', 'low');

  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is required');
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is required');

  const outDir = resolve(REPO_ROOT, 'packages/ctf-eval/llm-runs/pvp-codex-vs-claude');
  mkdirSync(outDir, { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), 'ctf-pvp-run-'));
  const codexWork = join(scratch, 'codex-work');
  const codexHome = join(scratch, 'codex-home');
  const claudeWork = join(scratch, 'claude-work');
  mkdirSync(codexWork, { recursive: true });
  mkdirSync(codexHome, { recursive: true });
  mkdirSync(claudeWork, { recursive: true });

  // Isolated CODEX_HOME with OPENAI_API_KEY + direct-only catalog (strict MCP-only!)
  writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: process.env.OPENAI_API_KEY }), 'utf8');
  const catalogPath = join(scratch, 'codex-direct-catalog.json');
  buildCodexCatalog(catalogPath, codexModel);

  const { server, coordinator, port } = await startPvpMcpServer({
    host: '127.0.0.1',
    port: 0,
    outputDir: outDir,
    map: 'broken_river',
    seed,
    beats,
    teamSize: 4,
    pureRules: true,
    teamModels: [`codex:${codexModel}`, `claude-code:${claudeModel}`],
    barrierTimeoutMs: 180_000,
  });

  const emberUrl = `http://127.0.0.1:${port}/mcp/ember`;
  const tideUrl = `http://127.0.0.1:${port}/mcp/tide`;
  console.log(`\n=== PURE 4v4 CTF HEAD-TO-HEAD (STRICT MCP-ONLY) ===`);
  console.log(`Ember (Team 0, units 0-3): Codex (${codexModel}, reasoning=${reasoningEffort}) -> ${emberUrl}`);
  console.log(`Tide  (Team 1, units 4-7): Claude Code (${claudeModel}) -> ${tideUrl}`);
  console.log(`Map: broken_river | Seed: ${seed} | Beats: ${beats} (halftime @ Beat ${Math.floor(beats / 2)})\n`);

  const codexLogPath = join(outDir, 'codex-ember-trajectory.jsonl');
  const claudeLogPath = join(outDir, 'claude-tide-trajectory.jsonl');

  const runCodex = (): Promise<HarnessRunResult> =>
    new Promise((resolveRun) => {
      const t0 = Date.now();
      const args = [
        'exec',
        '--dangerously-bypass-approvals-and-sandbox',
        '--skip-git-repo-check',
        '--model',
        codexModel,
        '--json',
        '-c', `model_reasoning_effort=${JSON.stringify(reasoningEffort)}`,
        '-c', 'web_search=disabled',
        '-c', 'features.code_mode.direct_only_tool_namespaces=["mcp__ctf"]',
        '-c', 'agents.enabled=false',
        '-c', 'tools.experimental_request_user_input.enabled=false',
        '-c', `model_catalog_json=${JSON.stringify(catalogPath)}`,
        '-c', 'tool_output_token_limit=1000000',
        '-c', 'skills.include_instructions=false',
        '-c', 'include_permissions_instructions=false',
        '-c', 'include_environment_context=false',
        '-c', 'include_collaboration_mode_instructions=false',
        '-c', `developer_instructions=${JSON.stringify(TOOLS_NOTE)}`,
        '-c', `mcp_servers.ctf.url=${JSON.stringify(emberUrl)}`,
        ...CODEX_NON_MCP_FEATURES.flatMap((f) => ['--disable', f]),
        buildTeamInstruction(0, beats),
      ];
      const child = spawn('codex', args, {
        cwd: codexWork,
        env: { ...process.env, CODEX_HOME: codexHome },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      child.stdout.on('data', (d: Buffer) => outChunks.push(d));
      child.stderr.on('data', (d: Buffer) => errChunks.push(d));
      child.on('close', (code) => {
        writeFileSync(codexLogPath, Buffer.concat(outChunks));
        const stderrStr = Buffer.concat(errChunks).toString('utf8');
        coordinator.notifySideExited(0);
        const audit = auditCodexTrajectory(codexLogPath);
        console.log(`[Codex / Ember] Exited code=${code} in ${((Date.now() - t0) / 1000).toFixed(1)}s | MCP calls=${JSON.stringify(audit.mcpToolCalls)} | nonMCP=${audit.nonMcpToolCalls.length}`);
        resolveRun({
          name: 'codex',
          model: codexModel,
          exitCode: code,
          durationMs: Date.now() - t0,
          stderrTail: stderrStr.slice(-600),
          ...audit,
        });
      });
    });

  const runClaude = (): Promise<HarnessRunResult> =>
    new Promise((resolveRun) => {
      const t0 = Date.now();
      const mcpCfg = JSON.stringify({ mcpServers: { ctf: { type: 'http', url: tideUrl } } });
      const args = [
        '--verbose',
        '--output-format=stream-json',
        '--dangerously-skip-permissions',
        '--bare',
        '--tools', '',
        '--strict-mcp-config',
        '--mcp-config', mcpCfg,
        '--append-system-prompt', TOOLS_NOTE,
        '--max-turns', String(beats + 25),
        '--model', claudeModel,
        '-p', buildTeamInstruction(1, beats),
      ];
      const child = spawn('claude', args, {
        cwd: claudeWork,
        env: { ...process.env, MAX_MCP_OUTPUT_TOKENS: '1000000' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      child.stdout.on('data', (d: Buffer) => outChunks.push(d));
      child.stderr.on('data', (d: Buffer) => errChunks.push(d));
      child.on('close', (code) => {
        writeFileSync(claudeLogPath, Buffer.concat(outChunks));
        const stderrStr = Buffer.concat(errChunks).toString('utf8');
        coordinator.notifySideExited(1);
        const audit = auditClaudeTrajectory(claudeLogPath);
        console.log(`[Claude Code / Tide] Exited code=${code} in ${((Date.now() - t0) / 1000).toFixed(1)}s | MCP calls=${JSON.stringify(audit.mcpToolCalls)} | nonMCP=${audit.nonMcpToolCalls.length}`);
        resolveRun({
          name: 'claude-code',
          model: claudeModel,
          exitCode: code,
          durationMs: Date.now() - t0,
          stderrTail: stderrStr.slice(-600),
          ...audit,
        });
      });
    });

  const tStart = Date.now();
  const [codexRes, claudeRes] = await Promise.all([runCodex(), runClaude()]);
  const wallSec = ((Date.now() - tStart) / 1000).toFixed(1);

  coordinator.persistArtifacts();
  server.close();
  rmSync(scratch, { recursive: true, force: true });

  // Copy replay to llm-runs root AND viewer public/replays (unlink symlink first if live-linked!)
  const replaySrc = join(outDir, 'pvp-replay.json');
  const replayDstRuns = resolve(REPO_ROOT, 'packages/ctf-eval/llm-runs/pvp-codex-luna-vs-claude-haiku.json');
  const replayDstViewer = resolve(REPO_ROOT, 'packages/ctf-viewer/public/replays/pvp-codex-luna-vs-claude-haiku.json');
  rmSync(replayDstRuns, { force: true });
  rmSync(replayDstViewer, { force: true });
  copyFileSync(replaySrc, replayDstRuns);
  copyFileSync(replaySrc, replayDstViewer);

  const report = {
    wallTimeSec: Number(wallSec),
    match: coordinator.getSummary(),
    harnesses: {
      ember_codex: codexRes,
      tide_claude_code: claudeRes,
    },
    mcpOnlyVerified: codexRes.nonMcpToolCalls.length === 0 && claudeRes.nonMcpToolCalls.length === 0,
    artifacts: {
      replay: replayDstRuns,
      viewerReplay: replayDstViewer,
      codexTrajectory: codexLogPath,
      claudeTrajectory: claudeLogPath,
      mcpEvents: join(outDir, 'events.jsonl'),
      summary: join(outDir, 'pvp-summary.json'),
    },
  };
  const reportPath = resolve(REPO_ROOT, 'packages/ctf-eval/llm-runs/pvp-codex-luna-vs-claude-haiku-report.json');
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

  console.log('\n=== FINAL PVP REPORT ===');
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
