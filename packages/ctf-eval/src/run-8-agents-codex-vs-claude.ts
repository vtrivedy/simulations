#!/usr/bin/env node
/**
 * Banner Run — TRUE 8-AGENT DECENTRALIZED AUTONOMOUS CTF
 *
 *   Ember (4 independent Codex CLI agents, `gpt-6-luna`):
 *     E0 -> /mcp/seat/0
 *     E1 -> /mcp/seat/1
 *     E2 -> /mcp/seat/2
 *     E3 -> /mcp/seat/3
 *
 *   Tide (4 independent Claude Code CLI agents, `claude-haiku-4-5`):
 *     T4 -> /mcp/seat/4
 *     T5 -> /mcp/seat/5
 *     T6 -> /mcp/seat/6
 *     T7 -> /mcp/seat/7
 *
 * Every player has ONLY its own 10-tile fog-of-war, controls ONLY its own unit,
 * communicates with teammates EXCLUSIVELY via team radio, and is strictly locked
 * to our 3 Streamable HTTP MCP tools (`ctf_rules`, `ctf_observe`, `ctf_step`).
 */

import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSeatPvpServer } from './pvp-seat-mcp-server.ts';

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
  'Play as one autonomous CTF player using these three tools alone. You have NO shell, NO file access, ' +
  'NO code execution, and NO web access.';

function buildSeatInstruction(seatId: number, beats: number): string {
  const isEmber = seatId < 4;
  const teamName = isEmber ? 'Ember' : 'Tide';
  const oppName = isEmber ? 'Tide' : 'Ember';
  const callsign = isEmber ? `E${seatId}` : `T${seatId}`;
  const allies = (isEmber ? [0, 1, 2, 3] : [4, 5, 6, 7])
    .filter((id) => id !== seatId)
    .map((id) => (isEmber ? `E${id}` : `T${id}`))
    .join(', ');
  const halfBeats = Math.floor(beats / 2);
  const h1Half = isEmber ? 'WEST (x <= 23)' : 'EAST (x >= 24)';
  const h2Half = isEmber ? 'EAST (x >= 24)' : 'WEST (x <= 23)';
  const h1Home = isEmber ? '(10,11)' : '(37,12)';
  const h1Enemy = isEmber ? '(37,12)' : '(10,11)';
  const bankX = isEmber ? 22 : 25;
  const laneHint =
    seatId % 4 === 0
      ? `North lane (z=4, bank near (${bankX},4))`
      : seatId % 4 === 1
        ? `South lane (z=19, bank near (${bankX},19))`
        : seatId % 4 === 2
          ? `Center-N lane (z=11, bank near (${bankX},11))`
          : `Center-S lane (z=12, bank near (${bankX},12))`;

  return [
    `You are **${callsign} (Unit ${seatId})**, an autonomous player on team **${teamName}** in a live decentralized **Pure 4v4 Capture The Flag** match against **${oppName}**!`,
    '',
    '## Decentralized Setup & Strict Tool Rule',
    `- **You control ONLY yourself (${callsign}).** Your 3 teammates (${allies}) are separate independent AI agents!`,
    '- You ONLY see within **10 tiles of your own position**. Use the `radio` parameter on `ctf_step` to share bridge openings, enemy sightings, flag carrier locations, and pass plays with your teammates!',
    '- **ONLY tools available:** `ctf_rules`, `ctf_observe`, `ctf_step` (no shell, no files, no code, no web).',
    '',
    '## Arena & Rules',
    `- **Length:** ${beats} beats (Halftime side-swap at Beat ${halfBeats}).`,
    `- **Half 1 (Beats 0..${halfBeats - 1}):** ${teamName} owns **${h1Half}**. Your pedestal (H)=${h1Home}, Enemy pedestal (X)=${h1Enemy}.`,
    `- **Half 2 (Beats ${halfBeats}..${beats - 1}):** Sides & pedestals swap! ${teamName} owns **${h2Half}**. Existing river planks stay!`,
    `- **River starts with ZERO bridges!** Columns x=23,24 are water (\`~\`). Three equal 1-plank crossing lanes exist at \`z=4\` (North), \`z=11/12\` (Center), \`z=19\` (South). You start closest to **${laneHint}** (free to coordinate/adapt on radio!).`,
    '- **5 Pure Verbs on `ctf_step`:**',
    '  - `op:"go", x, z` — Move up to 4 tiles/beat (3 carrying flag) along shortest walkable path toward `(x, z)` anywhere on the map.',
    '  - `op:"place", x, z` — Place plank (`=`) on an **adjacent** `~` water gap (`adjWaterGap` shown when adjacent!).',
    '  - `op:"demo", x, z` — Destroy an **adjacent** `=` plank (`adjPlank` shown when adjacent!).',
    '  - `op:"tag", target` — Instant KO enemy `target` when they are on **YOUR half** AND within Manhattan dist <= 1 (1-beat cooldown).',
    '  - `op:"pass", target` (adjacent ally dist <= 1) or `op:"throw", x, z` (range <= 6) — Pass/throw your carried flag!',
    '  - `op:"wait"` — Hold position.',
    '- **Scoring:** Step onto enemy flag (`E`) to auto-grab, bring it onto your pedestal (`H`) while your own flag is home. Step on your own dropped flag (`F`) to return it instantly.',
    '',
    '## How to Play (IMPORTANT!)',
    '1. Call `ctf_observe` once to see Beat 0.',
    `2. Then call \`ctf_step\` EVERY beat from Beat 0 to Beat ${beats - 1} until output says \`done: true\` ("MATCH OVER").`,
    '3. Include a crisp `radio` message (e.g. `"Bridging North (23,4) next beat"`, `"Enemy T5 crossing North!"`, `"Got flag at (35,12), escort Center!"`) every beat so your teammates can coordinate!',
    '4. **Be fast & decisive:** Output ZERO prose before calling `ctf_step` — immediately invoke `ctf_step` every single beat!',
    '5. **NEVER STOP EARLY!** Keep calling `ctf_step` until `"MATCH OVER"` (`done: true`).',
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

interface SeatHarnessAudit {
  seatId: number;
  callsign: string;
  harness: 'codex' | 'claude-code';
  model: string;
  exitCode: number | null;
  durationMs: number;
  mcpToolCalls: Record<string, number>;
  nonMcpToolCalls: string[];
  usage: Record<string, unknown>;
}

function auditCodex(jsonlPath: string) {
  const lines = readFileSync(jsonlPath, 'utf8').split('\n').filter((l) => l.trim());
  const mcpToolCalls: Record<string, number> = {};
  const nonMcpToolCalls: string[] = [];
  let input = 0, cached = 0, output = 0;
  for (const line of lines) {
    let ev: Record<string, unknown>;
    try { ev = JSON.parse(line); } catch { continue; }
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
  const lines = readFileSync(jsonlPath, 'utf8').split('\n').filter((l) => l.trim());
  const mcpToolCalls: Record<string, number> = {};
  const nonMcpToolCalls: string[] = [];
  let usage: Record<string, unknown> = {};
  for (const line of lines) {
    let ev: Record<string, unknown>;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev.type === 'assistant' && ev.message && typeof ev.message === 'object') {
      const content = (ev.message as { content?: Array<Record<string, unknown>> }).content;
      if (Array.isArray(content)) {
        for (const b of content) {
          if (b.type === 'tool_use') {
            const n = String(b.name ?? '');
            if (n.startsWith('mcp__ctf__')) {
              const s = n.replace(/^mcp__ctf__/, '');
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
      const tot = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      usage = {
        num_turns: ev.num_turns,
        total_cost_usd: ev.total_cost_usd,
        cache_hit_pct: tot > 0 ? Number((((u.cache_read_input_tokens ?? 0) / tot) * 100).toFixed(1)) : 0,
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
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
  };
  const beats = parseInt(get('--beats', '30'), 10);
  const seed = parseInt(get('--seed', '404'), 10);
  const codexModel = get('--codex-model', 'gpt-6-luna');
  const claudeModel = get('--claude-model', 'claude-haiku-4-5');
  const reasoning = get('--reasoning', 'low');

  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is required');
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is required');

  const outDir = resolve(REPO_ROOT, 'packages/ctf-eval/llm-runs/pvp-8agents-codex-vs-claude');
  mkdirSync(outDir, { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), 'ctf-8agent-'));
  const catalogPath = join(scratch, 'codex-direct-catalog.json');
  buildCodexCatalog(catalogPath, codexModel);

  const { server, coordinator, port } = await startSeatPvpServer({
    host: '127.0.0.1',
    port: 0,
    outputDir: outDir,
    map: 'broken_river',
    seed,
    beats,
    teamSize: 4,
    pureRules: true,
    teamModels: [`4× codex:${codexModel}`, `4× claude-code:${claudeModel}`],
    barrierTimeoutMs: 180_000,
  });

  console.log(`\n=== TRUE 8-AGENT DECENTRALIZED AUTONOMOUS CTF (STRICT MCP-ONLY) ===`);
  console.log(`Ember (E0..E3): 4 independent Codex (${codexModel}, reasoning=${reasoning}) agents -> /mcp/seat/0..3`);
  console.log(`Tide  (T4..T7): 4 independent Claude Code (${claudeModel}) agents -> /mcp/seat/4..7`);
  console.log(`Server: http://127.0.0.1:${port} | Map: broken_river | Seed: ${seed} | Beats: ${beats} (halftime @ ${Math.floor(beats / 2)})\n`);

  const spawnCodexSeat = (seatId: number): Promise<SeatHarnessAudit> =>
    new Promise((resolveSeat) => {
      const t0 = Date.now();
      const callsign = `E${seatId}`;
      const workDir = join(scratch, `work-${callsign}`);
      const homeDir = join(scratch, `home-${callsign}`);
      mkdirSync(workDir, { recursive: true });
      mkdirSync(homeDir, { recursive: true });
      writeFileSync(join(homeDir, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: process.env.OPENAI_API_KEY }), 'utf8');
      const url = `http://127.0.0.1:${port}/mcp/seat/${seatId}`;
      const logPath = join(outDir, `trajectory-${callsign}-codex.jsonl`);

      const args = [
        'exec',
        '--dangerously-bypass-approvals-and-sandbox',
        '--skip-git-repo-check',
        '--model', codexModel,
        '--json',
        '-c', `model_reasoning_effort=${JSON.stringify(reasoning)}`,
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
        '-c', `mcp_servers.ctf.url=${JSON.stringify(url)}`,
        ...CODEX_NON_MCP_FEATURES.flatMap((f) => ['--disable', f]),
        buildSeatInstruction(seatId, beats),
      ];

      const child = spawn('codex', args, {
        cwd: workDir,
        env: { ...process.env, CODEX_HOME: homeDir },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const outChunks: Buffer[] = [];
      child.stdout.on('data', (d: Buffer) => outChunks.push(d));
      child.on('close', (code) => {
        writeFileSync(logPath, Buffer.concat(outChunks));
        coordinator.notifySeatExited(seatId);
        const audit = auditCodex(logPath);
        console.log(`[${callsign} Codex] exit=${code} (${((Date.now() - t0) / 1000).toFixed(1)}s) mcp=${JSON.stringify(audit.mcpToolCalls)} nonMcp=${audit.nonMcpToolCalls.length}`);
        resolveSeat({
          seatId,
          callsign,
          harness: 'codex',
          model: codexModel,
          exitCode: code,
          durationMs: Date.now() - t0,
          ...audit,
        });
      });
    });

  const spawnClaudeSeat = (seatId: number): Promise<SeatHarnessAudit> =>
    new Promise((resolveSeat) => {
      const t0 = Date.now();
      const callsign = `T${seatId}`;
      const workDir = join(scratch, `work-${callsign}`);
      mkdirSync(workDir, { recursive: true });
      const url = `http://127.0.0.1:${port}/mcp/seat/${seatId}`;
      const mcpCfg = JSON.stringify({ mcpServers: { ctf: { type: 'http', url } } });
      const logPath = join(outDir, `trajectory-${callsign}-claude.jsonl`);

      const args = [
        '--verbose',
        '--output-format=stream-json',
        '--dangerously-skip-permissions',
        '--bare',
        '--tools', '',
        '--strict-mcp-config',
        '--mcp-config', mcpCfg,
        '--append-system-prompt', TOOLS_NOTE,
        '--max-turns', String(beats + 20),
        '--model', claudeModel,
        '-p', buildSeatInstruction(seatId, beats),
      ];

      const child = spawn('claude', args, {
        cwd: workDir,
        env: { ...process.env, MAX_MCP_OUTPUT_TOKENS: '1000000' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const outChunks: Buffer[] = [];
      child.stdout.on('data', (d: Buffer) => outChunks.push(d));
      child.on('close', (code) => {
        writeFileSync(logPath, Buffer.concat(outChunks));
        coordinator.notifySeatExited(seatId);
        const audit = auditClaude(logPath);
        console.log(`[${callsign} Claude] exit=${code} (${((Date.now() - t0) / 1000).toFixed(1)}s) mcp=${JSON.stringify(audit.mcpToolCalls)} nonMcp=${audit.nonMcpToolCalls.length}`);
        resolveSeat({
          seatId,
          callsign,
          harness: 'claude-code',
          model: claudeModel,
          exitCode: code,
          durationMs: Date.now() - t0,
          ...audit,
        });
      });
    });

  const tStart = Date.now();
  const audits = await Promise.all([
    spawnCodexSeat(0),
    spawnCodexSeat(1),
    spawnCodexSeat(2),
    spawnCodexSeat(3),
    spawnClaudeSeat(4),
    spawnClaudeSeat(5),
    spawnClaudeSeat(6),
    spawnClaudeSeat(7),
  ]);
  const wallTimeSec = Number(((Date.now() - tStart) / 1000).toFixed(1));

  coordinator.persistArtifacts();
  server.close();
  rmSync(scratch, { recursive: true, force: true });

  const replaySrc = join(outDir, 'pvp-replay.json');
  const replayDstRuns = resolve(REPO_ROOT, 'packages/ctf-eval/llm-runs/pvp-8agents-codex-vs-claude.json');
  const replayDstViewer = resolve(REPO_ROOT, 'packages/ctf-viewer/public/replays/pvp-codex-luna-vs-claude-haiku.json');
  rmSync(replayDstRuns, { force: true });
  rmSync(replayDstViewer, { force: true });
  copyFileSync(replaySrc, replayDstRuns);
  copyFileSync(replaySrc, replayDstViewer);

  const report = {
    wallTimeSec,
    match: coordinator.getSummary(),
    mcpOnlyVerifiedAll8: audits.every((a) => a.nonMcpToolCalls.length === 0),
    seats: audits,
    artifacts: {
      replay: replayDstRuns,
      viewerReplay: replayDstViewer,
      events: join(outDir, 'events.jsonl'),
      summary: join(outDir, 'pvp-summary.json'),
    },
  };
  writeFileSync(
    resolve(REPO_ROOT, 'packages/ctf-eval/llm-runs/pvp-8agents-codex-vs-claude-report.json'),
    JSON.stringify(report, null, 2) + '\n',
    'utf8'
  );

  console.log('\n=== FINAL 8-AGENT AUTONOMOUS REPORT ===');
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
