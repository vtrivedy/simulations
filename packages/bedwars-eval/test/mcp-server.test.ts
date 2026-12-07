import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  SEAT_COUNT,
  createBaselinePolicy,
  observeSeat,
  verifyReplayDeterminism,
  type BaselineArchetype,
  type BedwarsReplayRecord,
  type SeatAction,
  type SeatId,
} from '../../bedwars-engine/src/index.ts';
import {
  runFinalizeClient,
  startBedwarsMcpServer,
  startHarborEpisodeServer,
} from '../src/bedwars-mcp-server.ts';

let rpcSeq = 1;

async function postRpc(
  url: string,
  method: string,
  params: Record<string, unknown> = {},
  notification = false,
) {
  const payload = notification
    ? { jsonrpc: '2.0', method, params }
    : { jsonrpc: '2.0', id: rpcSeq++, method, params };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await res.text();
  return {
    status: res.status,
    json: body.length > 0 ? (JSON.parse(body) as Record<string, unknown>) : null,
  };
}

async function callTool(
  url: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ text: string; isError: boolean }> {
  const resp = await postRpc(url, 'tools/call', { name, arguments: args });
  assert.equal(resp.status, 200);
  const result = resp.json?.result as {
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  assert.ok(result && Array.isArray(result.content) && result.content.length > 0);
  return {
    text: result.content[0]!.text,
    isError: Boolean(result.isError),
  };
}

function seatActionToToolArgs(action: SeatAction): Record<string, unknown> {
  const base: Record<string, unknown> = { op: action.type };
  if (action.chatTeam) base.chat_team = action.chatTeam;
  if (action.chatAll) base.chat_all = action.chatAll;

  switch (action.type) {
    case 'move':
    case 'bridge':
    case 'break':
    case 'pearl':
      base.x = action.x;
      base.z = action.z;
      break;
    case 'tnt':
      if (action.x !== undefined) base.x = action.x;
      if (action.z !== undefined) base.z = action.z;
      break;
    case 'attack':
      base.target = action.target === 'bed' ? 'bed' : String(action.target);
      break;
    case 'buy':
      base.item = action.item;
      if (action.count !== undefined) base.amount = action.count;
      break;
    case 'upgrade':
      base.item = action.upgrade;
      break;
    case 'fortify':
      base.item = action.material;
      break;
    case 'give':
      base.target = action.target === 'chest' ? 'chest' : String(action.target);
      base.item = action.item;
      base.amount = action.amount;
      break;
    case 'withdraw':
      base.item = action.item;
      base.amount = action.amount;
      break;
    case 'break_bed':
    case 'heal':
    case 'wait':
      break;
  }
  return base;
}

test('8-seat BedWars MCP server: HTTP contract, zero-leak chat isolation, elimination exit, and deterministic replay', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'bedwars-mcp-test-'));
  const seed = 404;
  const archetypes: readonly [
    BaselineArchetype,
    BaselineArchetype,
    BaselineArchetype,
    BaselineArchetype,
  ] = ['rusher', 'econ_turtle', 'mid_emerald', 'balanced_duo'];

  const { server, coordinator, port } = await startBedwarsMcpServer({
    host: '127.0.0.1',
    port: 0,
    outputDir: outDir,
    seed,
    configOverrides: { maxBeats: 60, suddenDeathBeat: 45 },
    teamModels: archetypes,
    barrierTimeoutMs: 15_000,
    quiet: true,
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const seatUrl = (sid: number) => `${baseUrl}/mcp/seat/${sid}`;

  try {
    // 1. Health, 405 on GET, 200 on DELETE, 404 on invalid seat
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.format, 'bedwars-4x2-8agent-mcp');

    const getRes = await fetch(seatUrl(0), { method: 'GET' });
    assert.equal(getRes.status, 405);

    const delRes = await fetch(seatUrl(0), { method: 'DELETE' });
    assert.equal(delRes.status, 200);

    const notFoundRes = await fetch(`${baseUrl}/mcp/seat/8`, { method: 'POST', body: '{}' });
    assert.equal(notFoundRes.status, 404);

    // 2. initialize + notifications/initialized -> 202 + tools/list (3 tools with _meta)
    const initResp = await postRpc(seatUrl(0), 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    });
    assert.equal(initResp.status, 200);
    assert.ok(initResp.json?.result);

    const notifResp = await postRpc(seatUrl(0), 'notifications/initialized', {}, true);
    assert.equal(notifResp.status, 202);
    assert.equal(notifResp.json, null);

    const listResp = await postRpc(seatUrl(0), 'tools/list');
    assert.equal(listResp.status, 200);
    const tools = (listResp.json?.result as { tools: Array<Record<string, unknown>> }).tools;
    assert.equal(tools.length, 3);
    assert.deepEqual(
      tools.map((t) => t.name),
      ['bw_rules', 'bw_observe', 'bw_step'],
    );
    for (const tool of tools) {
      assert.deepEqual(tool._meta, { 'anthropic/maxResultSizeChars': 500_000 });
    }

    // 3. bw_rules & bw_observe
    const rules = await callTool(seatUrl(0), 'bw_rules');
    assert.equal(rules.isError, false);
    assert.match(rules.text, /chat_team/);
    assert.match(rules.text, /chat_all/);
    assert.match(rules.text, /SUDDEN DEATH/);

    const obs0 = await callTool(seatUrl(0), 'bw_observe');
    assert.equal(obs0.isError, false);
    assert.match(obs0.text, /BEDWARS BEAT 0\/60/);
    assert.match(obs0.text, /42×42 Voxel Map/);
    // Enemy beds outside vision radius must show fog, not defense layers
    assert.match(obs0.text, /B Blue@\(35,6\): ALIVE .* layers=\[fog\]/);

    // 4. Beat 1: Verify strict chat_team isolation + chat_all broadcast + antml: stripping
    const beat1Results = await Promise.all(
      Array.from({ length: SEAT_COUNT }, (_, s) => {
        if (s === 0) {
          return callTool(seatUrl(0), 'bw_step', {
            op: 'wait',
            chat_team: 'SECRET_RED_PLAN_999',
            chat_all: 'PUBLIC_DIPLO_TRUCE_777 antml:stray_trailer',
          });
        }
        return callTool(seatUrl(s), 'bw_step', { op: 'wait' });
      }),
    );

    // R0 & R1 see SECRET_RED_PLAN_999
    assert.match(beat1Results[0]!.text, /SECRET_RED_PLAN_999/);
    assert.match(beat1Results[1]!.text, /SECRET_RED_PLAN_999/);
    // Rivals B2..Y7 MUST NOT see SECRET_RED_PLAN_999
    for (let s = 2; s < SEAT_COUNT; s++) {
      assert.doesNotMatch(beat1Results[s]!.text, /SECRET_RED_PLAN_999/);
    }
    // ALL 8 seats see PUBLIC_DIPLO_TRUCE_777 and NONE see stray antml: trailer
    for (let s = 0; s < SEAT_COUNT; s++) {
      assert.match(beat1Results[s]!.text, /PUBLIC_DIPLO_TRUCE_777/);
      assert.doesNotMatch(beat1Results[s]!.text, /antml:/i);
      assert.doesNotMatch(beat1Results[s]!.text, /stray_trailer/);
    }

    // 5. Run the rest of the full 4-team 8-seat match concurrently over HTTP using the 4 baselines!
    const policies = Array.from({ length: SEAT_COUNT }, (_, s) => {
      const sid = s as SeatId;
      const team = Math.floor(s / 2);
      return createBaselinePolicy(archetypes[team]!, seed, sid);
    });

    const earlyEliminatedSeats = new Set<number>();

    const runSeatLoop = async (sid: SeatId) => {
      const url = seatUrl(sid);
      let turns = 0;
      while (turns < 100) {
        turns += 1;
        // Compute action purely from this seat's zero-leak SeatObservation
        const obs = observeSeat(coordinator.state, sid);
        const action: SeatAction =
          obs.self.status === 'alive' ? policies[sid]!(obs, sid) : { type: 'wait' };
        const res = await callTool(url, 'bw_step', seatActionToToolArgs(action));
        assert.equal(res.isError, false);
        if (res.text.includes('YOU HAVE BEEN ELIMINATED')) {
          earlyEliminatedSeats.add(sid);
          break;
        }
        if (res.text.includes('done: true')) {
          break;
        }
      }
      coordinator.notifySeatExited(sid);
    };

    await Promise.all(
      Array.from({ length: SEAT_COUNT }, (_, s) => runSeatLoop(s as SeatId)),
    );

    assert.equal(coordinator.state.finished, true, 'Match must reach finished state');
    assert.ok(coordinator.state.finalResult !== null, 'finalResult must be populated');
    assert.ok(
      earlyEliminatedSeats.size > 0,
      'At least one seat should be eliminated early and exit cleanly via done: true',
    );

    // Verify artifacts on disk
    const replayPath = join(outDir, 'bedwars-replay.json');
    const summaryPath = join(outDir, 'bedwars-summary.json');
    const eventsPath = join(outDir, 'events.jsonl');
    assert.ok(existsSync(replayPath));
    assert.ok(existsSync(summaryPath));
    assert.ok(existsSync(eventsPath));

    const replay = JSON.parse(readFileSync(replayPath, 'utf8')) as BedwarsReplayRecord & {
      meta: { teamModels: string[]; format: string };
    };
    assert.equal(replay.version, 'bedwars.v1');
    assert.equal(replay.meta.format, 'bedwars-4x2-8agent-mcp');
    assert.equal(replay.frames.length, coordinator.state.beat);

    // Bitwise determinism replay verification!
    verifyReplayDeterminism(replay);
  } finally {
    server.close();
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('Harbor single-seat BedWars MCP server: /mcp + /finalize + deterministic replay', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'bedwars-harbor-test-'));
  const seed = 404;
  const { server, episode, port, url } = await startHarborEpisodeServer({
    host: '127.0.0.1',
    port: 0,
    outputDir: outDir,
    seed,
    maxBeats: 60,
    suddenDeathBeat: 45,
    mateArchetype: 'balanced_duo',
    rivalArchetypes: ['rusher', 'econ_turtle', 'mid_emerald'],
    quiet: true,
  });

  try {
    const policy0 = createBaselinePolicy('balanced_duo', seed, 0);
    const init = await postRpc(url, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'harbor-test', version: '1.0.0' },
    });
    assert.equal(init.status, 200);

    const obs = await callTool(url, 'bw_observe');
    assert.equal(obs.isError, false);
    assert.match(obs.text, /YOU ARE R0/);

    let guard = 0;
    while (!episode.state.finished && guard < 80) {
      guard += 1;
      const seatObs = observeSeat(episode.state, 0);
      const action: SeatAction =
        seatObs.self.status === 'alive' ? policy0(seatObs, 0) : { type: 'wait' };
      const stepRes = await callTool(url, 'bw_step', seatActionToToolArgs(action));
      assert.equal(stepRes.isError, false);
      if (stepRes.text.includes('done: true')) break;
    }

    assert.equal(episode.state.finished, true);

    const fin = await runFinalizeClient({ outputDir: outDir, port, host: '127.0.0.1' });
    assert.equal(fin.status, 200);
    const finJson = JSON.parse(fin.body) as { ok: boolean };
    assert.equal(finJson.ok, true);

    const submissionPath = join(outDir, 'workspace', 'submission.json');
    const replayPath = join(outDir, 'workspace', 'bedwars-replay.json');
    const episodePath = join(outDir, 'episode.json');
    assert.ok(existsSync(submissionPath));
    assert.ok(existsSync(replayPath));
    assert.ok(existsSync(episodePath));

    const replay = JSON.parse(readFileSync(replayPath, 'utf8')) as BedwarsReplayRecord;
    verifyReplayDeterminism(replay);
  } finally {
    server.close();
    rmSync(outDir, { recursive: true, force: true });
  }
});
