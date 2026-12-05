import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startHttpMcpServer } from '../src/mcp-server.ts';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = resolve(TEST_DIR, '../src/mcp-server.ts');

const VALID_BOT_CODE = `
function decideTeam(obs, mem) {
  var st = (mem && typeof mem === 'object') ? mem : { turns: 0 };
  st.turns = (st.turns || 0) + 1;
  var seats = [];
  for (var i = 0; i < obs.seats.length; i++) {
    var s = obs.seats[i];
    var tx = s.self.carrying !== null ? obs.home[0] : obs.enemyHome[0];
    var tz = s.self.carrying !== null ? obs.home[1] : obs.enemyHome[1];
    var best = null;
    var bestD = 9999;
    for (var j = 0; j < s.options.length; j++) {
      var o = s.options[j];
      if (o.op === 'tag') { best = o; break; }
      if (o.op === 'place' && o.x >= 22 && o.x <= 25) { best = o; break; }
      if (o.op === 'go') {
        var d = Math.abs(o.x - tx) + Math.abs(o.z - tz);
        if (d < bestD) { bestD = d; best = o; }
      }
    }
    seats.push({ command: best || { op: 'wait' } });
  }
  return { seats: seats, memory: st };
}
`;

const MALICIOUS_BOT_CODE = `
function decideTeam(obs) {
  var secret = process.env.SECRET;
  return { seats: obs.seats.map(function() { return { command: { op: 'wait' } }; }) };
}
`;

async function mcpPost(url: string, body: unknown): Promise<{ status: number; json: unknown; raw: string }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const raw = await res.text();
  let json: unknown = null;
  if (raw.trim()) {
    json = JSON.parse(raw);
  }
  return { status: res.status, json, raw };
}

async function callHttpTool(
  url: string,
  id: number,
  name: string,
  args: Record<string, unknown> = {}
): Promise<{ isError: boolean; payload: { ok: boolean; tool: string; data?: Record<string, unknown>; error?: string } }> {
  const { status, json } = await mcpPost(url, {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  assert.equal(status, 200, `tools/call ${name} should return HTTP 200`);
  const rpc = json as {
    jsonrpc: string;
    id: number;
    result?: { content: Array<{ type: string; text: string }>; isError?: boolean };
    error?: unknown;
  };
  assert.equal(rpc.jsonrpc, '2.0');
  assert.equal(rpc.id, id);
  assert.ok(rpc.result, `Expected result from ${name}, got error: ${JSON.stringify(rpc.error)}`);
  const text = rpc.result.content[0]?.text ?? '{}';
  return {
    isError: Boolean(rpc.result.isError),
    payload: JSON.parse(text),
  };
}

describe('Banner Run CTF MCP Server (Streamable HTTP + Collector + Stdio)', () => {
  it('handles Streamable HTTP lifecycle, arena tools, collector /finalize, and events.jsonl', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'ctf-mcp-http-'));
    const handle = await startHttpMcpServer({
      host: '127.0.0.1',
      port: 0,
      outputDir: outDir,
      mode: 'all',
      opponent: 'adaptive_tactician',
      seed: 404,
      map: 'broken_river',
      beats: 30,
      teamSize: 4,
      pureRules: true,
    });

    try {
      const baseUrl = `http://127.0.0.1:${handle.port}`;

      // 1. Token file exists with mode 0600
      assert.ok(existsSync(handle.tokenPath));
      const modeBits = statSync(handle.tokenPath).mode & 0o777;
      assert.equal(modeBits, 0o600, '.collector-token must be chmod 0600');

      // 2. GET /health
      const healthRes = await fetch(`${baseUrl}/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as { ok: boolean; mode: string; calls: number };
      assert.deepEqual(healthJson, { ok: true, mode: 'all', calls: 0 });

      // 3. GET /mcp -> 405, DELETE /mcp -> 200
      const getMcp = await fetch(handle.url, { method: 'GET' });
      assert.equal(getMcp.status, 405);
      const delMcp = await fetch(handle.url, { method: 'DELETE' });
      assert.equal(delMcp.status, 200);

      // 4. initialize
      const init = await mcpPost(handle.url, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '0.1.0' },
        },
      });
      assert.equal(init.status, 200);
      const initRpc = init.json as {
        result: {
          protocolVersion: string;
          capabilities: { tools: { listChanged: boolean } };
          serverInfo: { name: string; version: string };
        };
      };
      assert.equal(initRpc.result.protocolVersion, '2025-03-26');
      assert.equal(initRpc.result.capabilities.tools.listChanged, false);
      assert.equal(initRpc.result.serverInfo.name, 'banner-run-ctf');

      // 5. notifications/initialized -> 202 Accepted with empty body
      const notif = await mcpPost(handle.url, {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      });
      assert.equal(notif.status, 202);
      assert.equal(notif.raw, '');

      // 6. tools/list -> all 10 tools with _meta['anthropic/maxResultSizeChars'] = 500000
      const list = await mcpPost(handle.url, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
      assert.equal(list.status, 200);
      const listRpc = list.json as {
        result: {
          tools: Array<{
            name: string;
            inputSchema: Record<string, unknown>;
            _meta?: Record<string, unknown>;
          }>;
        };
      };
      assert.equal(listRpc.result.tools.length, 10);
      for (const t of listRpc.result.tools) {
        assert.equal(t.inputSchema.type, 'object');
        assert.equal(t._meta?.['anthropic/maxResultSizeChars'], 500_000, `${t.name} must set maxResultSizeChars`);
      }

      // 7. ctf_read_rules
      const rules = await callHttpTool(handle.url, 3, 'ctf_read_rules', {});
      assert.equal(rules.isError, false);
      assert.equal(rules.payload.ok, true);
      const rulesMd = String(rules.payload.data?.markdown ?? '');
      assert.ok(rulesMd.includes('broken_river'));
      assert.ok(rulesMd.includes('carrying !== null'), 'Rules must warn about carrying !== null');

      // 8. ctf_list_baselines
      const baselines = await callHttpTool(handle.url, 4, 'ctf_list_baselines', {});
      assert.equal(baselines.isError, false);
      const baseList = baselines.payload.data?.baselines as Array<{ id: string }>;
      const baseIds = baseList.map((b) => b.id);
      assert.ok(baseIds.includes('idle'));
      assert.ok(baseIds.includes('random_walk'));
      assert.ok(baseIds.includes('engineer_bridge'));
      assert.ok(baseIds.includes('adaptive_tactician'));

      // 9. ctf_check_bot (valid + malicious)
      const chkOk = await callHttpTool(handle.url, 5, 'ctf_check_bot', { code: VALID_BOT_CODE });
      assert.equal(chkOk.isError, false);
      assert.equal(chkOk.payload.ok, true);
      assert.equal(chkOk.payload.data?.faults, 0);
      assert.equal(chkOk.payload.data?.illegalCommands, 0);
      assert.equal(chkOk.payload.data?.securityViolation, false);

      const chkBad = await callHttpTool(handle.url, 6, 'ctf_check_bot', { code: MALICIOUS_BOT_CODE });
      assert.equal(chkBad.isError, true);
      assert.equal(chkBad.payload.ok, false);
      assert.equal(chkBad.payload.data?.securityViolation, true);

      // 10. ctf_run_match (saves replay + rejects private eval seeds >= 5000)
      const privSeed = await callHttpTool(handle.url, 7, 'ctf_run_match', {
        code: VALID_BOT_CODE,
        seed: 5001,
        beats: 6,
      });
      assert.equal(privSeed.isError, true);
      assert.ok(String(privSeed.payload.error).includes('5000'));

      const matchRes = await callHttpTool(handle.url, 8, 'ctf_run_match', {
        code: VALID_BOT_CODE,
        opponent: 'adaptive_tactician',
        seed: 101,
        beats: 8,
      });
      assert.equal(matchRes.isError, false);
      assert.equal(matchRes.payload.ok, true);
      assert.equal(matchRes.payload.data?.opponent, 'adaptive_tactician');
      assert.equal((matchRes.payload.data?.faults as { ember: number; tide: number }).ember, 0);
      assert.equal((matchRes.payload.data?.faults as { ember: number; tide: number }).tide, 0);
      const replayId = String(matchRes.payload.data?.replayId);
      assert.ok(replayId.startsWith('match-'));
      assert.ok(existsSync(join(outDir, 'replays', `${replayId}.json`)));
      assert.ok(matchRes.payload.data?.flagProgress);
      assert.ok(typeof matchRes.payload.data?.finalHash === 'string');

      // 11. ctf_watch_replay (2D ASCII snapshots)
      const watchRes = await callHttpTool(handle.url, 9, 'ctf_watch_replay', {
        replayId,
        beats: [0, 3],
      });
      assert.equal(watchRes.isError, false);
      const snapshots = watchRes.payload.data?.snapshots as Array<{ beat: number; asciiMap: string }>;
      assert.equal(snapshots.length, 2);
      assert.ok(snapshots[0]!.asciiMap.includes('x:9'));
      assert.ok(snapshots[0]!.asciiMap.includes('~'));

      // 12. ctf_eval_ladder (paired-seat + public dev seed enforcement)
      const badLadder = await callHttpTool(handle.url, 10, 'ctf_eval_ladder', {
        code: VALID_BOT_CODE,
        opponents: ['idle'],
        seeds: [5000],
        beats: 4,
      });
      assert.equal(badLadder.isError, true);

      const ladderRes = await callHttpTool(handle.url, 11, 'ctf_eval_ladder', {
        code: VALID_BOT_CODE,
        opponents: ['idle', 'random_walk'],
        seeds: [101],
        beats: 6,
      });
      assert.equal(ladderRes.isError, false);
      assert.equal(ladderRes.payload.data?.totalMatches, 4, '2 opponents x 1 seed x 2 sides = 4 matches');
      assert.equal(ladderRes.payload.data?.faults, 0);

      // 13. ctf_submit_bot (refuses malicious, writes submission.json + bot.js on valid)
      const subBad = await callHttpTool(handle.url, 12, 'ctf_submit_bot', { code: MALICIOUS_BOT_CODE });
      assert.equal(subBad.isError, true);

      const subOk = await callHttpTool(handle.url, 13, 'ctf_submit_bot', {
        code: VALID_BOT_CODE,
        notes: 'v1 pure bridge runner',
      });
      assert.equal(subOk.isError, false);
      const subPath = join(outDir, 'workspace', 'submission.json');
      const botPath = join(outDir, 'workspace', 'bot.js');
      assert.ok(existsSync(subPath));
      assert.ok(existsSync(botPath));
      const botFile = readFileSync(botPath, 'utf8');
      assert.equal(botFile, VALID_BOT_CODE);
      const subJson = JSON.parse(readFileSync(subPath, 'utf8')) as {
        kind: string;
        sha256: string;
        pureRules: boolean;
        teamSize: number;
        notes: string;
      };
      assert.equal(subJson.kind, 'bot');
      assert.equal(subJson.pureRules, true);
      assert.equal(subJson.teamSize, 4);
      assert.equal(subJson.notes, 'v1 pure bridge runner');
      assert.equal(subJson.sha256, createHash('sha256').update(VALID_BOT_CODE).digest('hex'));

      // 14. POST /finalize: 403 without/wrong token, 200 with valid token
      const finNoAuth = await fetch(`${baseUrl}/finalize`, { method: 'POST', body: '{}' });
      assert.equal(finNoAuth.status, 403);
      const finWrong = await fetch(`${baseUrl}/finalize`, {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong-token' },
        body: '{}',
      });
      assert.equal(finWrong.status, 403);

      const finOk = await fetch(`${baseUrl}/finalize`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${handle.token}` },
        body: '{}',
      });
      assert.equal(finOk.status, 200);
      const finBody = (await finOk.json()) as { ok: boolean; stop_reason: string };
      assert.equal(finBody.ok, true);
      assert.equal(finBody.stop_reason, 'submitted');

      // Verify episode.json and events.jsonl
      const epJson = JSON.parse(readFileSync(join(outDir, 'episode.json'), 'utf8')) as {
        mode: string;
        calls: number;
        submitted: boolean;
        stopReason: string;
      };
      assert.equal(epJson.mode, 'all');
      assert.equal(epJson.calls, 11);
      assert.equal(epJson.submitted, true);
      assert.equal(epJson.stopReason, 'submitted');

      const eventLines = readFileSync(join(outDir, 'events.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { event_id: number; tool: string; isError: boolean });
      assert.equal(eventLines.length, 11);
      assert.equal(eventLines[0]!.event_id, 1);
      assert.equal(eventLines[0]!.tool, 'ctf_read_rules');
      assert.equal(eventLines[3]!.isError, true, 'malicious ctf_check_bot must be logged with isError=true');
    } finally {
      await handle.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('enforces --mode live config lock, plays live match to completion, and writes submission.json + live-replay.json', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'ctf-mcp-live-'));
    const handle = await startHttpMcpServer({
      host: '127.0.0.1',
      port: 0,
      outputDir: outDir,
      mode: 'live',
      opponent: 'rush_runners',
      seed: 404,
      map: 'broken_river',
      beats: 4,
      teamSize: 4,
      pureRules: true,
    });

    try {
      // 1. tools/list in --mode live should only expose 5 tools
      const list = await mcpPost(handle.url, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const names = ((list.json as { result: { tools: Array<{ name: string }> } }).result.tools).map((t) => t.name);
      assert.deepEqual(names, [
        'ctf_read_rules',
        'ctf_list_baselines',
        'ctf_live_start',
        'ctf_live_observe',
        'ctf_live_step',
      ]);

      // Calling arena tool in --mode live must be rejected cleanly
      const blocked = await callHttpTool(handle.url, 2, 'ctf_run_match', { code: VALID_BOT_CODE });
      assert.equal(blocked.isError, true);

      // 2. ctf_live_start: attempt to weaken opponent to 'idle' & change seed to 1 -> must stay LOCKED!
      const startRes = await callHttpTool(handle.url, 3, 'ctf_live_start', {
        opponent: 'idle',
        seed: 1,
        beats: 2,
      });
      assert.equal(startRes.isError, false);
      const startData = startRes.payload.data!;
      const matchId = String(startData.matchId);
      const cfg = startData.config as { opponent: string; seed: number; beats: number; locked: boolean };
      assert.equal(cfg.locked, true);
      assert.equal(cfg.opponent, 'rush_runners', 'opponent must remain locked in --mode live');
      assert.equal(cfg.seed, 404, 'seed must remain locked in --mode live');
      assert.equal(cfg.beats, 4, 'beats must remain locked in --mode live');
      assert.ok(String(startData.asciiMap).includes('x:9'));
      assert.equal((startData.units as unknown[]).length, 4);

      // 3. ctf_live_observe without advancing + rejects opponent seat_id
      const obsEnemy = await callHttpTool(handle.url, 4, 'ctf_live_observe', { matchId, seat_id: 5 });
      assert.equal(obsEnemy.isError, true);

      const obsOk = await callHttpTool(handle.url, 5, 'ctf_live_observe', { matchId });
      assert.equal(obsOk.isError, false);
      assert.equal(obsOk.payload.data?.beat, 0);

      // 4. Step through all 4 beats to completion using object-map `{ "0": { type: "go", x, z }, ... }`
      let lastData = obsOk.payload.data!;
      for (let b = 0; b < 4; b++) {
        const units = lastData.units as Array<{
          id: number;
          options: Array<{ index: number; command: { op: string; x?: number; z?: number } }>;
        }>;
        const orders: Record<string, Record<string, unknown>> = {};
        for (const u of units) {
          const goOpt = u.options.find((o) => o.command.op === 'go');
          if (goOpt && goOpt.command.x !== undefined && goOpt.command.z !== undefined) {
            orders[String(u.id)] = {
              type: 'go',
              x: goOpt.command.x,
              z: goOpt.command.z,
              message: `Unit ${u.id} beat ${b}`,
            };
          } else {
            orders[String(u.id)] = { type: 'wait' };
          }
        }
        const stepRes = await callHttpTool(handle.url, 10 + b, 'ctf_live_step', {
          matchId,
          orders,
          planNote: `Advance beat ${b}`,
        });
        assert.equal(stepRes.isError, false, `Beat ${b} failed: ${stepRes.payload.error}`);
        lastData = stepRes.payload.data!;
      }

      assert.equal(lastData.done, true);
      assert.equal(lastData.beat, 4);

      // 5. Verify submission.json & live-replay.json
      const subJson = JSON.parse(readFileSync(join(outDir, 'workspace', 'submission.json'), 'utf8')) as {
        kind: string;
        completed: boolean;
        actionTrace: unknown[];
        finalHash: string;
        score: [number, number];
      };
      assert.equal(subJson.kind, 'live');
      assert.equal(subJson.completed, true);
      assert.equal(subJson.actionTrace.length, 4);
      assert.ok(typeof subJson.finalHash === 'string' && subJson.finalHash.length > 0);

      const replayJson = JSON.parse(readFileSync(join(outDir, 'workspace', 'live-replay.json'), 'utf8')) as {
        version: string;
        frames: unknown[];
        finalHash: string;
      };
      assert.equal(replayJson.version, 'ctf.v2');
      assert.equal(replayJson.frames.length, 4);
      assert.equal(replayJson.finalHash, subJson.finalHash);

      // 6. Test CLI `finalize` subcommand against this live HTTP server
      const finExit = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resExit) => {
        const child = spawn(process.execPath, [
          SERVER_SCRIPT,
          'finalize',
          '--output',
          outDir,
          '--port',
          String(handle.port),
        ]);
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => {
          stdout += d.toString();
        });
        child.stderr.on('data', (d) => {
          stderr += d.toString();
        });
        child.on('close', (code) => resExit({ code, stdout, stderr }));
      });
      assert.equal(finExit.code, 0, `finalize CLI failed: ${finExit.stderr}`);
      assert.ok(finExit.stdout.includes('"ok":true'));
      assert.ok(existsSync(join(outDir, 'episode.json')));
    } finally {
      await handle.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('supports --stdio mode over real stdin/stdout pipes', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'ctf-mcp-stdio-'));
    const child = spawn(
      process.execPath,
      [SERVER_SCRIPT, '--stdio', '--output', outDir, '--mode', 'arena'],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );

    const responses: Array<Record<string, unknown>> = [];
    let buf = '';
    const waiters: Array<() => void> = [];

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buf += chunk;
      while (buf.includes('\n')) {
        const idx = buf.indexOf('\n');
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) {
          responses.push(JSON.parse(line));
          while (waiters.length > 0) waiters.shift()!();
        }
      }
    });

    const sendAndWait = async (msg: Record<string, unknown>, expectedCount: number): Promise<void> => {
      child.stdin.write(`${JSON.stringify(msg)}\n`);
      while (responses.length < expectedCount) {
        await new Promise<void>((r) => waiters.push(r));
      }
    };

    try {
      await sendAndWait({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }, 1);
      assert.equal(
        ((responses[0] as { result: { serverInfo: { name: string } } }).result.serverInfo.name),
        'banner-run-ctf'
      );

      // Notification produces no response
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

      await sendAndWait({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, 2);
      const tools = ((responses[1] as { result: { tools: Array<{ name: string }> } }).result.tools).map((t) => t.name);
      assert.equal(tools.length, 7, '--mode arena should expose 7 tools');
      assert.ok(!tools.includes('ctf_live_start'));

      await sendAndWait(
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ctf_check_bot', arguments: { code: VALID_BOT_CODE } } },
        3
      );
      const callRes = responses[2] as { result: { content: Array<{ text: string }>; isError: boolean } };
      assert.equal(callRes.result.isError, false);
      const parsed = JSON.parse(callRes.result.content[0]!.text) as { ok: boolean; data: { faults: number } };
      assert.equal(parsed.ok, true);
      assert.equal(parsed.data.faults, 0);
    } finally {
      child.stdin.end();
      await new Promise<void>((r) => child.on('close', () => r()));
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('runs the CLI `serve` and `finalize` subcommands end-to-end as standalone Node 22 processes', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'ctf-mcp-cli-serve-'));
    const child = spawn(
      process.execPath,
      [
        SERVER_SCRIPT,
        'serve',
        '--host',
        '127.0.0.1',
        '--port',
        '0',
        '--output',
        outDir,
        '--mode',
        'all',
        '--opponent',
        'adaptive_tactician',
        '--seed',
        '404',
        '--map',
        'broken_river',
        '--beats',
        '30',
        '--team-size',
        '4',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    try {
      const listenUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
        let stderrBuf = '';
        const timer = setTimeout(() => rejectUrl(new Error(`Server startup timeout. stderr: ${stderrBuf}`)), 8000);
        child.stderr.on('data', (d) => {
          stderrBuf += d.toString();
          const m = stderrBuf.match(/http:\/\/127\.0\.0\.1:(\d+)\/mcp/);
          if (m) {
            clearTimeout(timer);
            resolveUrl(m[0]);
          }
        });
        child.once('exit', (code) => {
          clearTimeout(timer);
          rejectUrl(new Error(`Server exited early with code ${code}: ${stderrBuf}`));
        });
      });

      const port = Number(new URL(listenUrl).port);
      const health = await fetch(`http://127.0.0.1:${port}/health`);
      assert.equal(health.status, 200);
      assert.deepEqual(await health.json(), { ok: true, mode: 'all', calls: 0 });

      const init = await mcpPost(listenUrl, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
      assert.equal(init.status, 200);
      assert.equal(
        (init.json as { result: { protocolVersion: string } }).result.protocolVersion,
        '2025-03-26'
      );

      // Run CLI `finalize`
      const finExit = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resExit) => {
        const fin = spawn(process.execPath, [
          SERVER_SCRIPT,
          'finalize',
          '--output',
          outDir,
          '--port',
          String(port),
        ]);
        let stdout = '';
        let stderr = '';
        fin.stdout.on('data', (d) => (stdout += d.toString()));
        fin.stderr.on('data', (d) => (stderr += d.toString()));
        fin.on('close', (code) => resExit({ code, stdout, stderr }));
      });
      assert.equal(finExit.code, 0, finExit.stderr);
      const finJson = JSON.parse(finExit.stdout) as { ok: boolean; stop_reason: string };
      assert.equal(finJson.ok, true);
      assert.equal(finJson.stop_reason, 'agent_ended_without_submission');
      assert.ok(existsSync(join(outDir, 'episode.json')));
    } finally {
      child.kill('SIGTERM');
      await new Promise<void>((r) => child.on('close', () => r()));
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
