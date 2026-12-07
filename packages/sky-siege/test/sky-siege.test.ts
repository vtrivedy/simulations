import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  BASELINE_ARCHETYPES,
  MAP_SIZE,
  SEAT_COUNT,
  TEAM_ISLANDS,
  TEAM_NAMES,
  assertArenaRotationalSymmetry,
  assertStateInvariants,
  assertZeroLeakObservation,
  buildArena,
  computeMatchTelemetry,
  createArchetypePolicies,
  createBaselinePolicy,
  createMatchState,
  createReplayRecorder,
  observeSeat,
  renderSeatHudText,
  rotate90,
  sanitizeChatText,
  stepBeat,
  tileIndex,
  verifyReplayDeterminism,
  type BaselineArchetype,
  type SeatAction,
  type SeatId,
  type SkySiegeReplayRecord,
} from '../src/index.ts';
import {
  runSkySiegeFinalizeClient,
  startSkySiegeHarborEpisodeServer,
  startSkySiegeMcpServer,
} from '../src/mcp-server.ts';

function waitActions(): SeatAction[] {
  return Array.from({ length: SEAT_COUNT }, () => ({ op: 'wait' as const }));
}

async function postJsonRpc(
  url: string,
  body: Record<string, unknown>,
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : null };
}

describe('Sky Siege — Geometry & Exact 90° Rotational Symmetry', () => {
  it('verifies 100% exact 90° symmetry under R(x, z) = (29 - z, x)', () => {
    const arena = buildArena();
    assertArenaRotationalSymmetry(arena);

    // Explicit coordinate checks from spec
    assert.deepEqual(TEAM_ISLANDS[0].bed, { x: 3, z: 3 });
    assert.deepEqual(TEAM_ISLANDS[1].bed, { x: 26, z: 3 });
    assert.deepEqual(TEAM_ISLANDS[2].bed, { x: 26, z: 26 });
    assert.deepEqual(TEAM_ISLANDS[3].bed, { x: 3, z: 26 });

    assert.deepEqual(TEAM_ISLANDS[0].homePad, { x: 5, z: 5 });
    assert.deepEqual(TEAM_ISLANDS[1].homePad, { x: 24, z: 5 });
    assert.deepEqual(TEAM_ISLANDS[2].homePad, { x: 24, z: 24 });
    assert.deepEqual(TEAM_ISLANDS[3].homePad, { x: 5, z: 24 });

    // 4 Center Gold Pads form an exact 4-cycle under R
    assert.deepEqual(rotate90({ x: 14, z: 14 }), { x: 15, z: 14 });
    assert.deepEqual(rotate90({ x: 15, z: 14 }), { x: 15, z: 15 });
    assert.deepEqual(rotate90({ x: 15, z: 15 }), { x: 14, z: 15 });
    assert.deepEqual(rotate90({ x: 14, z: 15 }), { x: 14, z: 14 });

    // Center island border is obsidian_trim and interior is stone / gold_pad
    assert.equal(arena.tiles[tileIndex(12, 12)], 'obsidian_trim');
    assert.equal(arena.tiles[tileIndex(17, 17)], 'obsidian_trim');
    assert.equal(arena.tiles[tileIndex(13, 13)], 'stone');
    assert.equal(arena.tiles[tileIndex(14, 14)], 'gold_pad');
    assert.equal(arena.tiles[tileIndex(0, 0)], 'void');
    assert.equal(arena.tiles.length, MAP_SIZE * MAP_SIZE);
  });
});

describe('Sky Siege — Core Mechanics Unit Tests', () => {
  it('supports starting gold (4g), auto-collect pads, same-beat give + buy, and bridging', () => {
    const state = createMatchState(1);
    assert.equal(state.players[0]!.gold, 4);
    assert.equal(state.players[1]!.gold, 4);

    // Beat 1: R1 gives 2g to R0, R0 buys Gold Sword (5g) on Home Island!
    // (Pad also spawns +1g and gets auto-collected at start of beat!)
    const actions1 = waitActions();
    actions1[1] = { op: 'give', amount: 2 };
    actions1[0] = { op: 'buy', item: 'sword' };
    stepBeat(state, actions1);
    assertStateInvariants(state);
    assert.equal(state.players[0]!.hasGoldSword, true);

    // Beat 2: R1 buys shield (2g) on Home Island; R0 bridges toward (10, 6)
    const actions2 = waitActions();
    actions2[1] = { op: 'buy', item: 'shield' };
    actions2[0] = { op: 'bridge', x: 10, z: 6 };
    stepBeat(state, actions2);
    assertStateInvariants(state);
    assert.equal(state.beds[0]!.shield, true);
    assert.ok(state.players[0]!.x > 4 || state.players[0]!.z > 5);
  });

  it('stops bridging cleanly when out of gold and collects gold pads upon walking over them', () => {
    const state = createMatchState(2);
    // Put R0 at edge of Red island (6,6) with 2g and bridge toward Center (12,12)
    state.players[0]!.x = 6;
    state.players[0]!.z = 6;
    state.players[0]!.gold = 2;

    const actions = waitActions();
    actions[0] = { op: 'bridge', x: 12, z: 12 };
    stepBeat(state, actions);
    assertStateInvariants(state);

    // Should have placed exactly 2 wool tiles (plus maybe +1g collected from home pad (5,5) at dist 2 -> 3 wool!)
    // Actually (6,6) has manhattan dist 2 from home pad (5,5)! Let's verify gold spent cleanly and >= 2 wool placed
    assert.equal(state.players[0]!.gold, 0);
    assert.ok(state.players[0]!.stats.blocksPlaced >= 2);

    // Now test walking over a stocked center pad collects it immediately
    state.players[0]!.x = 12;
    state.players[0]!.z = 14;
    state.goldPads.find((p) => p.x === 14 && p.z === 14)!.gold = 5;
    const moveActs = waitActions();
    moveActs[0] = { op: 'move', x: 14, z: 14 };
    stepBeat(state, moveActs);
    assert.ok(state.players[0]!.gold >= 5, `Expected >= 5g collected, got ${state.players[0]!.gold}`);
  });

  it('void traps (`break`) drop enemies into the void and loot all gold; rejects breaking own feet', () => {
    const state = createMatchState(3);
    // Build 2 wool tiles at (7,5) and (8,5)
    state.tiles[tileIndex(7, 5)] = 'wool_0';
    state.tiles[tileIndex(8, 5)] = 'wool_0';
    state.players[0]!.x = 7;
    state.players[0]!.z = 5;
    state.players[0]!.gold = 1;
    state.players[2]!.x = 8;
    state.players[2]!.z = 5;
    state.players[2]!.gold = 7;

    // Attempt breaking own feet -> fails
    const failActs = waitActions();
    failActs[0] = { op: 'break', x: 7, z: 5 };
    stepBeat(state, failActs);
    assert.equal(state.tiles[tileIndex(7, 5)], 'wool_0');
    assert.equal(state.players[0]!.status, 'alive');

    // Break wool under B2 at (8,5) -> instant void kill + loot 7g!
    const trapActs = waitActions();
    trapActs[0] = { op: 'break', x: 8, z: 5 };
    stepBeat(state, trapActs);
    assertStateInvariants(state);
    assert.equal(state.tiles[tileIndex(8, 5)], 'void');
    assert.equal(state.players[2]!.status, 'respawning');
    assert.equal(state.players[2]!.respawnTimer, 3);
    assert.equal(state.players[0]!.stats.voidKills, 1);
    assert.equal(state.players[0]!.stats.goldLooted, 7);
    assert.ok(state.players[0]!.gold >= 8);
  });

  it('melee hitting enemy on wool down to <= 1 heart knocks them into the void (Gold Sword 1-shots!)', () => {
    const state = createMatchState(4);
    state.tiles[tileIndex(10, 10)] = 'wool_0';
    state.tiles[tileIndex(11, 10)] = 'wool_1';

    state.players[0]!.x = 10;
    state.players[0]!.z = 10;
    state.players[0]!.hasGoldSword = true; // 2 dmg -> 3 - 2 = 1 HP on wool => VOID KNOCKBACK!
    state.players[2]!.x = 11;
    state.players[2]!.z = 10;
    state.players[2]!.hp = 3;
    state.players[2]!.gold = 5;

    const acts = waitActions();
    acts[0] = { op: 'attack', target: 'B2' };
    stepBeat(state, acts);
    assertStateInvariants(state);

    assert.equal(state.players[2]!.status, 'respawning');
    assert.equal(state.players[0]!.stats.voidKills, 1);
    assert.equal(state.players[0]!.stats.goldLooted, 5);
  });

  it('bomb blasts 3×3: breaks wool (void kill), strips Bed Shield OR destroys exposed Bed, and deals 2 splash dmg', () => {
    const state = createMatchState(5);
    // Position R0 near Blue island with 2 bombs
    state.players[0]!.x = 24;
    state.players[0]!.z = 5;
    state.players[0]!.bombs = 2;
    state.beds[1]!.shield = true; // Blue bed @ (26,3) is shielded

    // Put B2 on island at (25,3) (in 3×3 of (26,3)), and B3 on wool at (25,2) (wait: (25,2) is island; put wool at (25,1) -> wait dist to (26,3) is dz=2; put wool at (27,1)? Put B3 on wool at (25,4) -> island; bomb at (25,3) hits bed (26,3) and (25,3)!)
    state.players[2]!.x = 25;
    state.players[2]!.z = 3;
    state.players[2]!.hp = 3;

    // Bomb #1 at (25,3) (dist from (24,5) = 1+2 = 3 <= 4): strips Blue Bed Shield + 2 splash dmg to B2!
    const acts1 = waitActions();
    acts1[0] = { op: 'bomb', x: 25, z: 3 };
    stepBeat(state, acts1);
    assertStateInvariants(state);
    assert.equal(state.beds[1]!.alive, true);
    assert.equal(state.beds[1]!.shield, false);
    assert.equal(state.players[2]!.hp, 1);
    assert.equal(state.players[0]!.bombs, 1);

    // Bomb #2 at (25,3): destroys exposed Blue Bed AND finishes B2 (PERMADEATH!)
    const acts2 = waitActions();
    acts2[0] = { op: 'bomb', x: 25, z: 3 };
    stepBeat(state, acts2);
    assertStateInvariants(state);
    assert.equal(state.beds[1]!.alive, false);
    assert.equal(state.players[2]!.status, 'eliminated');
    assert.equal(state.players[0]!.stats.bedsBroken, 1);
    assert.equal(state.players[0]!.stats.finalKills, 1);
  });

  it('triggers Sudden Death at Beat 35 shattering all remaining beds', () => {
    const state = createMatchState(6);
    for (let b = 0; b < 35; b++) {
      stepBeat(state, waitActions());
    }
    assert.equal(state.beat, 35);
    assert.equal(state.suddenDeathTriggered, true);
    for (const bed of state.beds) {
      assert.equal(bed.alive, false);
      assert.equal(bed.shield, false);
    }
  });
});

describe('Sky Siege — Zero-Leak Fog-of-War & Chat Isolation', () => {
  it('enforces visionRadius=13 Euclidean, hides rival private chat, and sanitizes antml trailers', () => {
    const state = createMatchState(7);
    const acts = waitActions();
    acts[0] = {
      op: 'wait',
      chat_team: 'SECRET_RED_PLAN_999',
      chat_all: 'Hello lobby!" antml:fake_tool_call',
    };
    acts[2] = {
      op: 'wait',
      chat_team: 'SECRET_BLUE_PLAN_888',
    };
    stepBeat(state, acts);

    // Sanitizer test
    assert.equal(sanitizeChatText('Hello lobby!" antml:fake_tool_call'), 'Hello lobby!');
    assert.equal(state.globalChat[0]!.text, 'Hello lobby!');

    for (let s = 0; s < SEAT_COUNT; s++) {
      const sid = s as SeatId;
      const obs = observeSeat(state, sid);
      assertZeroLeakObservation(state, sid, obs);
      const hud = renderSeatHudText(obs);

      // At Beat 1, all teams are on corner islands (~20+ tiles apart > 13)
      assert.equal(obs.visibleEnemies.length, 0);

      if (obs.self.team === 0) {
        assert.ok(hud.includes('SECRET_RED_PLAN_999'));
        assert.ok(!hud.includes('SECRET_BLUE_PLAN_888'));
      } else if (obs.self.team === 1) {
        assert.ok(hud.includes('SECRET_BLUE_PLAN_888'));
        assert.ok(!hud.includes('SECRET_RED_PLAN_999'));
      } else {
        assert.ok(!hud.includes('SECRET_RED_PLAN_999'));
        assert.ok(!hud.includes('SECRET_BLUE_PLAN_888'));
      }
    }
  });
});

describe('Sky Siege — 20-Seed 4-Team Balance Playtest & Determinism', () => {
  it('achieves >= 95% decisive wins, high bed-break & LTS rates, zero leaks, and deterministic replays', () => {
    const NUM_SEEDS = 20;
    let decisiveWins = 0;
    let ltsWins = 0;
    let totalBeats = 0;
    let totalBedsBrokenByPlayers = 0;
    let totalKills = 0;
    let totalVoidKills = 0;
    let totalFinalKills = 0;
    let totalBombsUsed = 0;
    let totalSwordsBought = 0;
    let totalShieldsBought = 0;
    let totalGoldShared = 0;

    const winsByArchetype: Record<BaselineArchetype, number> = {
      mid_king: 0,
      bed_rusher: 0,
      void_trapper: 0,
      bomb_duo: 0,
    };

    for (let i = 0; i < NUM_SEEDS; i++) {
      const seed = 100 + i;
      // Rotate team seat assignments every seed so there is zero corner bias
      const rot = i % 4;
      const lineup: [BaselineArchetype, BaselineArchetype, BaselineArchetype, BaselineArchetype] = [
        BASELINE_ARCHETYPES[rot % 4]!,
        BASELINE_ARCHETYPES[(rot + 1) % 4]!,
        BASELINE_ARCHETYPES[(rot + 2) % 4]!,
        BASELINE_ARCHETYPES[(rot + 3) % 4]!,
      ];

      const state = createMatchState(seed);
      const recorder = createReplayRecorder(state, lineup);
      const policies = createArchetypePolicies(lineup, seed);

      while (!state.finished) {
        const actions: SeatAction[] = [];
        for (let s = 0; s < SEAT_COUNT; s++) {
          const sid = s as SeatId;
          const obs = observeSeat(state, sid);
          assertZeroLeakObservation(state, sid, obs);
          actions.push(policies[sid]!(obs, sid));
        }
        const step = stepBeat(state, actions);
        assertStateInvariants(state);
        recorder.recordFrame(state, actions, step);
      }

      const replay = recorder.finalize(state, 'baseline-playtest');
      if (i < 5) {
        verifyReplayDeterminism(replay);
      }

      const tel = computeMatchTelemetry(state);
      const winnerTeam = state.finalResult!.winnerTeam;
      const winnerArch = lineup[winnerTeam];
      winsByArchetype[winnerArch] += 1;

      if (tel.decisiveWin) decisiveWins += 1;
      if (tel.lastTeamStanding) ltsWins += 1;
      totalBeats += tel.totalBeats;
      totalBedsBrokenByPlayers += tel.bedsBrokenByPlayers;
      totalKills += tel.totalKills;
      totalVoidKills += tel.totalVoidKills;
      totalFinalKills += tel.totalFinalKills;
      totalBombsUsed += tel.totalBombsUsed;
      totalSwordsBought += tel.totalSwordsBought;
      totalShieldsBought += tel.totalShieldsBought;
      totalGoldShared += tel.totalGoldShared;
    }

    const decisiveRate = decisiveWins / NUM_SEEDS;
    const ltsRate = ltsWins / NUM_SEEDS;
    const avgBeats = totalBeats / NUM_SEEDS;
    const avgPlayerBeds = totalBedsBrokenByPlayers / NUM_SEEDS;

    console.log('\n=== SKY SIEGE 20-SEED 4-TEAM PLAYTEST TELEMETRY ===');
    console.log(
      JSON.stringify(
        {
          seeds: NUM_SEEDS,
          decisiveWins,
          decisiveRatePct: Number((decisiveRate * 100).toFixed(1)),
          lastTeamStandingWins: ltsWins,
          ltsRatePct: Number((ltsRate * 100).toFixed(1)),
          avgBeats: Number(avgBeats.toFixed(1)),
          avgBedsBrokenByPlayers: Number(avgPlayerBeds.toFixed(2)),
          avgKills: Number((totalKills / NUM_SEEDS).toFixed(2)),
          avgVoidKills: Number((totalVoidKills / NUM_SEEDS).toFixed(2)),
          avgFinalKills: Number((totalFinalKills / NUM_SEEDS).toFixed(2)),
          avgBombsUsed: Number((totalBombsUsed / NUM_SEEDS).toFixed(2)),
          avgSwordsBought: Number((totalSwordsBought / NUM_SEEDS).toFixed(2)),
          avgShieldsBought: Number((totalShieldsBought / NUM_SEEDS).toFixed(2)),
          avgGoldShared: Number((totalGoldShared / NUM_SEEDS).toFixed(2)),
          winsByArchetype,
        },
        null,
        2,
      ),
    );

    assert.ok(decisiveRate >= 0.95, `Expected >= 95% decisive wins, got ${(decisiveRate * 100).toFixed(1)}%`);
    assert.ok(ltsRate >= 0.75, `Expected >= 75% Last-Team-Standing wins, got ${(ltsRate * 100).toFixed(1)}%`);
    assert.ok(avgPlayerBeds >= 1.5, `Expected active bed breaking (>= 1.5/match), got ${avgPlayerBeds.toFixed(2)}`);
    assert.ok(totalKills > 0 && totalVoidKills > 0 && totalBombsUsed > 0 && totalSwordsBought > 0);
  });
});

describe('Sky Siege — 8-Seat Streamable HTTP MCP Server Integration Test', () => {
  it('runs a complete 8-seat barrier-synchronized MCP match with strict 3-tool schema & replay artifacts', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'skysiege-mcp-test-'));
    const { server, coordinator, port } = await startSkySiegeMcpServer({
      host: '127.0.0.1',
      port: 0,
      outputDir: outDir,
      seed: 4242,
      configOverrides: { maxBeats: 55, suddenDeathBeat: 35 },
      teamModels: ['mid_king', 'bed_rusher', 'void_trapper', 'bomb_duo'],
      barrierTimeoutMs: 10_000,
      quiet: true,
    });

    try {
      // 1. Health check
      const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
      assert.equal(healthRes.status, 200);
      const health = (await healthRes.json()) as Record<string, unknown>;
      assert.equal(health.ok, true);
      assert.equal(health.benchmark, 'skysiege.v1');

      // 2. Initialize + tools/list on seat 0 (must expose ONLY 3 tools: ss_rules, ss_observe, ss_step)
      const seat0Url = `http://127.0.0.1:${port}/mcp/seat/0`;
      const initReply = await postJsonRpc(seat0Url, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1.0' } },
      });
      assert.equal(initReply.status, 200);

      const listReply = await postJsonRpc(seat0Url, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      });
      const tools = ((listReply.json?.result as { tools: Array<{ name: string }> })?.tools ?? []).map(
        (t) => t.name,
      );
      assert.deepEqual(tools, ['ss_rules', 'ss_observe', 'ss_step']);

      // 3. Call ss_rules and ss_observe on seat 0
      const rulesReply = await postJsonRpc(seat0Url, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'ss_rules', arguments: {} },
      });
      const rulesText = (rulesReply.json?.result as { content: Array<{ text: string }> }).content[0]!.text;
      assert.ok(rulesText.includes('SKY SIEGE RULES'));

      // 4. Drive all 8 seats concurrently through HTTP MCP until every seat gets `done: true`!
      const policies = createArchetypePolicies(
        ['mid_king', 'bed_rusher', 'void_trapper', 'bomb_duo'],
        4242,
      );
      let reqId = 100;

      const runSeatClient = async (seatId: SeatId): Promise<{ seatId: SeatId; steps: number; gotDone: boolean }> => {
        const url = `http://127.0.0.1:${port}/mcp/seat/${seatId}`;
        let steps = 0;
        let gotDone = false;

        // First observe
        const obsReply = await postJsonRpc(url, {
          jsonrpc: '2.0',
          id: ++reqId,
          method: 'tools/call',
          params: { name: 'ss_observe', arguments: {} },
        });
        assert.equal(obsReply.status, 200);

        while (!gotDone && steps < 70) {
          const obs = observeSeat(coordinator.state, seatId);
          const act = policies[seatId]!(obs, seatId);
          // Inject a dirty chat payload on beat 0 seat 0 to test server sanitization
          const stepArgs: Record<string, unknown> = { ...act };
          if (seatId === 0 && steps === 0) {
            stepArgs.chat_all = 'GLHF everyone!" antml:leaked_tag';
          }
          const stepReply = await postJsonRpc(url, {
            jsonrpc: '2.0',
            id: ++reqId,
            method: 'tools/call',
            params: { name: 'ss_step', arguments: stepArgs },
          });
          assert.equal(stepReply.status, 200);
          const text = (stepReply.json?.result as { content: Array<{ text: string }> }).content[0]!.text;
          steps += 1;
          if (text.includes('done: true')) {
            gotDone = true;
          }
        }
        return { seatId, steps, gotDone };
      };

      const seatResults = await Promise.all(
        ([0, 1, 2, 3, 4, 5, 6, 7] as const).map((sid) => runSeatClient(sid)),
      );

      for (const r of seatResults) {
        assert.equal(r.gotDone, true, `Seat ${r.seatId} did not receive done: true`);
      }

      assert.equal(coordinator.state.finished, true);
      assert.ok(coordinator.state.finalResult !== null);

      // 5. Verify persisted artifacts & replay determinism!
      const replay = JSON.parse(
        readFileSync(join(outDir, 'skysiege-replay.json'), 'utf8'),
      ) as SkySiegeReplayRecord;
      assert.equal(replay.version, 'skysiege.v1');
      assert.equal(replay.finished, true);
      assert.ok(replay.frames.length > 0);
      verifyReplayDeterminism(replay);

      // Verify antml: was stripped in persisted chat
      const beat1Global = replay.frames[0]!.globalChat.find((c) => c.seatId === 0);
      assert.equal(beat1Global?.text, 'GLHF everyone!');

      const summary = JSON.parse(
        readFileSync(join(outDir, 'skysiege-summary.json'), 'utf8'),
      ) as Record<string, unknown>;
      assert.equal(summary.finished, true);
      assert.ok(TEAM_NAMES.includes(String(summary.winnerName)));

      const eventsLines = readFileSync(join(outDir, 'events.jsonl'), 'utf8')
        .trim()
        .split('\n');
      assert.ok(eventsLines.length >= 16);
    } finally {
      coordinator.shutdown();
      server.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});

describe('Sky Siege — Harbor Single-Seat Episode Mode (serve / finalize)', () => {
  it('runs a full seed=3030 single-seat MCP match, authenticates /finalize, and wins with deterministic replay', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'skysiege-harbor-test-'));
    const { server, episode, port, url } = await startSkySiegeHarborEpisodeServer({
      host: '127.0.0.1',
      port: 0,
      outputDir: outDir,
      seed: 3030,
      maxBeats: 55,
      suddenDeathBeat: 35,
      controlledSeat: 0,
      mateArchetype: 'mid_king',
      rivalArchetypes: ['bed_rusher', 'void_trapper', 'bomb_duo'],
      quiet: true,
    });

    try {
      // 1. Health & strict 3-tool MCP schema with anthropic/maxResultSizeChars meta
      const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
      assert.equal(healthRes.status, 200);
      const listReply = await postJsonRpc(url, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      });
      const tools = (
        listReply.json?.result as { tools: Array<{ name: string; _meta?: Record<string, unknown> }> }
      ).tools;
      assert.deepEqual(
        tools.map((t) => t.name),
        ['ss_rules', 'ss_observe', 'ss_step'],
      );
      for (const t of tools) {
        assert.equal(t._meta?.['anthropic/maxResultSizeChars'], 500_000);
      }

      // 2. Unauthorized /finalize must be rejected with 403
      const badFin = await fetch(`http://127.0.0.1:${port}/finalize`, {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong-token' },
      });
      assert.equal(badFin.status, 403);

      // 3. Drive Seat 0 via bed_rusher policy over POST /mcp until done: true
      const policy = createBaselinePolicy('bed_rusher', 3030, 0);
      let reqId = 10;
      let done = false;
      let steps = 0;
      while (!done && steps < 60) {
        const obs = observeSeat(episode.state, 0);
        const act = episode.state.players[0]!.status === 'alive' ? policy(obs, 0) : { op: 'wait' as const };
        const reply = await postJsonRpc(url, {
          jsonrpc: '2.0',
          id: ++reqId,
          method: 'tools/call',
          params: { name: 'ss_step', arguments: act as unknown as Record<string, unknown> },
        });
        assert.equal(reply.status, 200);
        const text = (reply.json?.result as { content: Array<{ text: string }> }).content[0]!.text;
        steps += 1;
        if (text.includes('done: true')) done = true;
      }

      assert.equal(done, true);
      assert.equal(episode.state.finished, true);
      assert.equal(episode.state.finalResult?.winnerTeam, 0);

      // 4. Authenticated /finalize via collector client succeeds
      const fin = await runSkySiegeFinalizeClient({ outputDir: outDir, port, host: '127.0.0.1' });
      assert.equal(fin.status, 200);

      // 5. Verify all 4 required artifacts
      const sub = JSON.parse(
        readFileSync(join(outDir, 'workspace', 'submission.json'), 'utf8'),
      ) as Record<string, unknown>;
      assert.equal(sub.kind, 'sky-siege-live');
      assert.equal(sub.seed, 3030);
      assert.equal(sub.controlledSeat, 0);
      assert.ok(Array.isArray(sub.actionTrace) && (sub.actionTrace as unknown[]).length === episode.state.beat);
      assert.equal(typeof sub.reportedFinalHash, 'string');
      assert.ok(sub.finalResult && typeof sub.finalResult === 'object');
      assert.ok(sub.seatPolicies && typeof sub.seatPolicies === 'object');

      const replay = JSON.parse(
        readFileSync(join(outDir, 'workspace', 'skysiege-replay.json'), 'utf8'),
      ) as SkySiegeReplayRecord;
      verifyReplayDeterminism(replay);

      const ep = JSON.parse(readFileSync(join(outDir, 'episode.json'), 'utf8')) as Record<string, unknown>;
      assert.equal(ep.finalized, true);
      assert.equal(ep.winnerTeam, 0);

      const evLines = readFileSync(join(outDir, 'events.jsonl'), 'utf8').trim().split('\n');
      assert.ok(evLines.length >= 20);
    } finally {
      server.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
