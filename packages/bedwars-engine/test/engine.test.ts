import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  BASELINE_ARCHETYPES,
  MAP_SIZE,
  assertStateInvariants,
  assertZeroLeakObservation,
  buildArena,
  computeStateHash,
  createMatchState,
  createReplayRecorder,
  createTeamPolicies,
  observeSeat,
  rotate90,
  runMatch,
  stepBeat,
  tileIndex,
  verifyMapSymmetry90,
  verifyReplayDeterminism,
  type BaselineArchetype,
  type SeatAction,
  type SeatId,
  type TeamId,
} from '../src/index.ts';

function waitAll(): SeatAction[] {
  return Array.from({ length: 8 }, () => ({ type: 'wait' as const }));
}

describe('Map Symmetry & Geometry', () => {
  it('enforces 100% exact 90-degree rotational symmetry (x, z) -> (41 - z, x)', () => {
    const errors = verifyMapSymmetry90();
    assert.deepEqual(errors, [], `Symmetry violations:\n${errors.join('\n')}`);

    const arena = buildArena();
    assert.equal(arena.tiles.length, MAP_SIZE * MAP_SIZE);

    // Verify 4 home islands
    assert.deepEqual(
      {
        minX: arena.islands[0].minX,
        maxX: arena.islands[0].maxX,
        minZ: arena.islands[0].minZ,
        maxZ: arena.islands[0].maxZ,
      },
      { minX: 4, maxX: 10, minZ: 4, maxZ: 10 },
    );
    assert.deepEqual(arena.islands[0].bed, { x: 6, z: 6 });
    assert.deepEqual(arena.islands[1].bed, { x: 35, z: 6 });
    assert.deepEqual(arena.islands[2].bed, { x: 35, z: 35 });
    assert.deepEqual(arena.islands[3].bed, { x: 6, z: 35 });

    // Verify exact rotation chain on beds, gens, chests, shops, spawns
    for (let t = 0; t < 4; t++) {
      const a = arena.islands[t]!;
      const b = arena.islands[(t + 1) % 4]!;
      assert.deepEqual(rotate90(a.bed), b.bed);
      assert.deepEqual(rotate90(a.gen), b.gen);
      assert.deepEqual(rotate90(a.chest), b.chest);
      assert.deepEqual(rotate90(a.shop), b.shop);
      assert.deepEqual(rotate90(a.spawns[0]), b.spawns[0]);
      assert.deepEqual(rotate90(a.spawns[1]), b.spawns[1]);
    }

    // 4 home + 4 diamond + 4 emerald = 12 generators
    assert.equal(arena.generators.length, 12);
    assert.equal(arena.generators.filter((g) => g.kind === 'home').length, 4);
    assert.equal(arena.generators.filter((g) => g.kind === 'diamond').length, 4);
    assert.equal(arena.generators.filter((g) => g.kind === 'emerald').length, 4);
  });
});

describe('Economy, Shop, Upgrades, Chest & Give/Withdraw', () => {
  it('spawns home iron/gold, splits fairly between teammates, and boosts with forge upgrade', () => {
    const state = createMatchState(42);

    // Beat 1: +3 iron split across R0 & R1 (both within dist <= 2 of (8,8))
    stepBeat(state, waitAll());
    assertStateInvariants(state);
    assert.equal(state.players[0].inv.iron + state.players[1].inv.iron, 3);
    assert.equal(state.players[0].inv.gold + state.players[1].inv.gold, 0);

    // Beat 2: +3 iron (total 6 -> 3 each) and +1 gold
    stepBeat(state, waitAll());
    assert.equal(state.players[0].inv.iron, 3);
    assert.equal(state.players[1].inv.iron, 3);
    assert.equal(state.players[0].inv.gold + state.players[1].inv.gold, 1);

    // Give R0 3 diamonds to buy Forge upgrade
    state.players[0].inv.diamond = 3;
    const acts = waitAll();
    acts[0] = { type: 'upgrade', upgrade: 'forge' };
    stepBeat(state, acts);
    assert.equal(state.upgrades[0].forge, true);
    assert.equal(state.players[0].inv.diamond, 0);

    // Next beat with forge: +5 iron and +1 gold EVERY beat
    const ironBefore = state.players[0].inv.iron + state.players[1].inv.iron;
    const goldBefore = state.players[0].inv.gold + state.players[1].inv.gold;
    stepBeat(state, waitAll());
    assert.equal(state.players[0].inv.iron + state.players[1].inv.iron - ironBefore, 5);
    assert.equal(state.players[0].inv.gold + state.players[1].inv.gold - goldBefore, 1);
  });

  it('supports shop purchases, chest deposit/withdraw, and teammate give', () => {
    const state = createMatchState(7);
    state.players[0].inv.iron = 50;
    state.players[0].inv.gold = 20;
    state.players[0].inv.emerald = 10;

    // R0 buys wool (x2), stone_sword, deposits 8 gold into chest; R1 withdraws 4 gold
    const acts1 = waitAll();
    acts1[0] = { type: 'give', target: 'chest', item: 'gold', amount: 8 };
    acts1[1] = { type: 'withdraw', item: 'gold', amount: 4 };
    stepBeat(state, acts1);
    assert.equal(state.chests[0].inv.gold, 4);
    assert.equal(state.players[1].inv.gold, 4);

    // R0 gives 10 iron directly to R1
    const acts2 = waitAll();
    acts2[0] = { type: 'give', target: 1, item: 'iron', amount: 10 };
    stepBeat(state, acts2);
    assert.ok(state.players[1].inv.iron >= 10);

    // R0 buys pearl, R1 buys pickaxe
    const acts3 = waitAll();
    acts3[0] = { type: 'buy', item: 'pearl' };
    acts3[1] = { type: 'buy', item: 'pickaxe' };
    stepBeat(state, acts3);
    assert.equal(state.players[0].inv.pearl, 1);
    assert.equal(state.players[0].inv.emerald, 6);
    assert.equal(state.players[1].hasPickaxe, true);
    assertStateInvariants(state);
  });
});

describe('Bridging, Void Kills, Bed Defense, TNT, Combat & Sudden Death', () => {
  it('bridges across void with team wool and drops enemy into void on bridge break', () => {
    const state = createMatchState(11);
    const r0 = state.players[0];
    r0.x = 10;
    r0.z = 7;
    r0.inv.wool = 16;

    const acts1 = waitAll();
    acts1[0] = { type: 'bridge', x: 20, z: 7 };
    stepBeat(state, acts1);
    assert.equal(r0.x, 14);
    assert.equal(r0.z, 7);
    assert.equal(r0.inv.wool, 12);
    assert.equal(state.tiles[tileIndex(11, 7)], 'wool_0');
    assert.equal(state.tiles[tileIndex(14, 7)], 'wool_0');

    // Place Blue B2 on (13, 7) wool bridge, have R0 break (13, 7) -> instant void kill!
    const b2 = state.players[2];
    b2.x = 13;
    b2.z = 7;
    b2.inv.gold = 5;
    const acts2 = waitAll();
    acts2[0] = { type: 'break', x: 13, z: 7 };
    stepBeat(state, acts2);

    assert.equal(state.tiles[tileIndex(13, 7)], 'void');
    assert.equal(b2.status, 'respawning');
    assert.equal(b2.respawnTimer, state.config.respawnBeats);
    assert.equal(r0.stats.voidKills, 1);
    assert.equal(r0.inv.gold, 5); // looted B2's gold!
    assertStateInvariants(state);
  });

  it('knocks enemy into void on wool bridge at <= 6 HP and keeps permanent armor/pickaxe on respawn', () => {
    const state = createMatchState(12);
    // Lay wool tiles at (11,7), (12,7)
    state.tiles[tileIndex(11, 7)] = 'wool_0';
    state.tiles[tileIndex(12, 7)] = 'wool_0';

    const r0 = state.players[0];
    r0.x = 11;
    r0.z = 7;
    r0.swordTier = 2; // iron sword = 8 dmg

    const b2 = state.players[2];
    b2.x = 12;
    b2.z = 7;
    b2.hp = 12; // after 8 - 1(chain) = 7 dmg -> hp = 5 <= 6 -> bridge knockback void kill!
    b2.swordTier = 2;
    b2.armorTier = 1;
    b2.hasPickaxe = true;

    const acts = waitAll();
    acts[0] = { type: 'attack', target: 2 };
    stepBeat(state, acts);

    assert.equal(b2.status, 'respawning');
    assert.equal(b2.swordTier, 0); // reset to wood
    assert.equal(b2.armorTier, 1); // permanent kept!
    assert.equal(b2.hasPickaxe, true); // permanent kept!
    assert.equal(r0.stats.voidKills, 1);

    // respawnBeats beats later -> B2 respawns at home with full HP
    for (let i = 0; i < state.config.respawnBeats; i++) {
      stepBeat(state, waitAll());
    }
    assert.equal(b2.status, 'alive');
    assert.equal(b2.hp, 20);
    assert.equal(b2.x, b2.spawnX);
    assert.equal(b2.z, b2.spawnZ);
    assertStateInvariants(state);
  });

  it('fortifies beds, strips defenses with TNT/pickaxe, breaks bed, and enforces permadeath', () => {
    const state = createMatchState(13);
    const b2 = state.players[2];
    b2.inv.endstone = 4;
    b2.inv.wool = 8;

    // Blue fortifies bed with endstone then wool (outer layer = wool)
    let acts = waitAll();
    acts[2] = { type: 'fortify', material: 'endstone' };
    stepBeat(state, acts);
    acts = waitAll();
    acts[2] = { type: 'fortify', material: 'wool' };
    stepBeat(state, acts);
    assert.equal(state.beds[1].defenseLayers.length, 2);
    assert.equal(state.beds[1].defenseLayers[0]!.kind, 'endstone');
    assert.equal(state.beds[1].defenseLayers[1]!.kind, 'wool');

    // Place R0 next to Blue's bed with TNT + pickaxe
    const r0 = state.players[0];
    r0.x = 34;
    r0.z = 6;
    r0.inv.tnt = 1;
    r0.hasPickaxe = true;

    // TNT strips outer wool layer instantly & hits nearby B2 for 6 splash dmg!
    acts = waitAll();
    acts[0] = { type: 'tnt', x: 35, z: 6 };
    stepBeat(state, acts);
    assert.equal(state.beds[1].defenseLayers.length, 1);
    assert.equal(state.beds[1].defenseLayers[0]!.kind, 'endstone');
    assert.equal(b2.hp, 14);

    // Pickaxe deals 2 dmg/hit to endstone (hp 4 -> 2 -> 0), then exposed bed breaks in 1 hit!
    for (let i = 0; i < 3; i++) {
      acts = waitAll();
      acts[0] = { type: 'attack', target: 'bed' };
      stepBeat(state, acts);
    }
    assert.equal(state.beds[1].alive, false);
    assert.equal(r0.stats.bedsBroken, 1);

    // Killing B2 now is a FINAL KILL (permadeath)
    b2.hp = 4;
    b2.x = 34;
    b2.z = 7;
    acts = waitAll();
    acts[0] = { type: 'attack', target: 2 };
    stepBeat(state, acts);
    assert.equal(b2.status, 'eliminated');
    assert.equal(r0.stats.finalKills, 1);
    assertStateInvariants(state);
  });

  it('supports Ender Pearl teleport and Golden Apple heal', () => {
    const state = createMatchState(14);
    const r0 = state.players[0];
    r0.x = 10;
    r0.z = 7;
    r0.hp = 9;
    r0.inv.pearl = 1;
    r0.inv.gapple = 1;

    // Pearl 11 tiles onto North Diamond Island (21, 7)
    let acts = waitAll();
    acts[0] = { type: 'pearl', x: 21, z: 7 };
    stepBeat(state, acts);
    assert.equal(r0.x, 21);
    assert.equal(r0.z, 7);
    assert.equal(r0.inv.pearl, 0);
    assert.equal(r0.stats.pearlsUsed, 1);

    // Heal with Golden Apple (+8 HP -> 17)
    acts = waitAll();
    acts[0] = { type: 'heal' };
    stepBeat(state, acts);
    assert.equal(r0.hp, 17);
    assert.equal(r0.inv.gapple, 0);
    assertStateInvariants(state);
  });

  it('triggers Sudden Death Bed Destruction at configured suddenDeathBeat (55)', () => {
    const state = createMatchState(15);
    const sd = state.config.suddenDeathBeat;
    for (let i = 0; i < sd - 1; i++) {
      stepBeat(state, waitAll());
    }
    assert.equal(state.suddenDeathTriggered, false);
    assert.ok(state.beds.every((b) => b.alive));

    stepBeat(state, waitAll());
    assert.equal(state.beat, sd);
    assert.equal(state.suddenDeathTriggered, true);
    assert.ok(state.beds.every((b) => !b.alive));
    assertStateInvariants(state);
  });
});

describe('Strict Zero-Leak Fog-of-War & Chat Isolation', () => {
  it('hides out-of-vision enemies, enemy bridges, enemy defenses, and foreign team chat', () => {
    const state = createMatchState(99);
    // Blue builds a bridge out of Red's 16-tile vision radius & fortifies bed & sends secret team chat
    state.players[2].inv.wool = 16;
    state.tiles[tileIndex(30, 7)] = 'wool_1';
    state.beds[1].defenseLayers.push({ kind: 'obsidian', hp: 8, maxHp: 8 });

    const acts = waitAll();
    acts[0] = { type: 'wait', chatTeam: 'RED_SECRET_ALPHA', chatAll: 'GLHF_ALL' };
    acts[2] = { type: 'wait', chatTeam: 'BLUE_SECRET_CANARY_999', chatAll: 'BLUE_GLOBAL_HI' };
    stepBeat(state, acts);

    for (let s = 0; s < 8; s++) {
      const sid = s as SeatId;
      const obs = observeSeat(state, sid);
      assertZeroLeakObservation(state, sid, obs);
    }

    const redObs = observeSeat(state, 0);
    // Blue is > 16 tiles away -> invisible!
    assert.equal(redObs.visibleEnemies.length, 0);
    assert.equal(redObs.beds[1].defenseLayers, null);
    assert.equal(redObs.visibleWoolTiles.length, 0);
    assert.ok(!redObs.renderedText.includes('BLUE_SECRET_CANARY_999'));
    assert.ok(redObs.renderedText.includes('RED_SECRET_ALPHA'));
    assert.ok(redObs.renderedText.includes('BLUE_GLOBAL_HI'));

    const blueObs = observeSeat(state, 2);
    assert.ok(blueObs.renderedText.includes('BLUE_SECRET_CANARY_999'));
    assert.ok(!blueObs.renderedText.includes('RED_SECRET_ALPHA'));
    assert.ok(blueObs.renderedText.includes('GLHF_ALL'));
  });
});

describe('Replay Determinism (bedwars.v1) & 20-Seed 4-Team Playtest', () => {
  it('produces bitwise-identical stateHash and passes verifyReplayDeterminism', () => {
    const seed = 1337;
    const lineup: [BaselineArchetype, BaselineArchetype, BaselineArchetype, BaselineArchetype] = [
      'rusher',
      'econ_turtle',
      'mid_emerald',
      'balanced_duo',
    ];

    const state1 = createMatchState(seed);
    const recorder = createReplayRecorder(state1, lineup);
    const policies1 = createTeamPolicies(lineup, seed);
    const hashes1: string[] = [];

    while (!state1.finished) {
      const actions: SeatAction[] = [];
      for (let s = 0; s < 8; s++) {
        const sid = s as SeatId;
        const obs = observeSeat(state1, sid);
        assertZeroLeakObservation(state1, sid, obs);
        actions.push(state1.players[sid].status === 'alive' ? policies1[sid]!(obs, sid) : { type: 'wait' });
      }
      const step = stepBeat(state1, actions);
      assertStateInvariants(state1);
      recorder.recordFrame(state1, actions, step);
      hashes1.push(step.stateHash);
    }

    const replay = recorder.finalize(state1);
    assert.equal(replay.version, 'bedwars.v1');
    verifyReplayDeterminism(replay);

    // Run second independent match from scratch and verify identical per-beat hashes
    const hashes2: string[] = [];
    const state2 = runMatch({
      seed,
      policies: createTeamPolicies(lineup, seed),
      onAfterBeat: (_st, _acts, step) => hashes2.push(step.stateHash),
    });

    assert.deepEqual(hashes2, hashes1);
    assert.equal(computeStateHash(state2), computeStateHash(state1));
  });

  it('runs a 20-seed 4-team playtest with >=90% decisive wins, 0 invariant/fog errors, and rich telemetry', () => {
    const NUM_SEEDS = 20;
    let decisiveWins = 0;
    let lastTeamStandingWins = 0;
    let totalBeats = 0;
    let totalBedsBroken = 0;
    let totalKills = 0;
    let totalFinalKills = 0;
    let totalVoidKills = 0;
    let totalItemsBought = 0;
    let totalUpgradesBought = 0;
    let totalBlocksPlaced = 0;
    let totalBlocksBroken = 0;
    let totalTntUsed = 0;
    let totalPearlsUsed = 0;
    let totalGapplesUsed = 0;
    let totalItemsShared = 0;
    let suddenDeathMatches = 0;

    const winsByArchetype: Record<BaselineArchetype, number> = {
      rusher: 0,
      econ_turtle: 0,
      mid_emerald: 0,
      balanced_duo: 0,
    };
    const winsByTeamSeat = [0, 0, 0, 0];

    for (let i = 0; i < NUM_SEEDS; i++) {
      const seed = 1001 + i;
      // Rotate seat assignments across seeds to eliminate seat bias
      const lineup = [
        BASELINE_ARCHETYPES[i % 4]!,
        BASELINE_ARCHETYPES[(i + 1) % 4]!,
        BASELINE_ARCHETYPES[(i + 2) % 4]!,
        BASELINE_ARCHETYPES[(i + 3) % 4]!,
      ] as [BaselineArchetype, BaselineArchetype, BaselineArchetype, BaselineArchetype];

      const state = createMatchState(seed);
      const recorder = createReplayRecorder(state, lineup);
      const policies = createTeamPolicies(lineup, seed);

      while (!state.finished) {
        const actions: SeatAction[] = [];
        for (let s = 0; s < 8; s++) {
          const sid = s as SeatId;
          const obs = observeSeat(state, sid);
          assertZeroLeakObservation(state, sid, obs);
          actions.push(state.players[sid].status === 'alive' ? policies[sid]!(obs, sid) : { type: 'wait' });
        }
        const step = stepBeat(state, actions);
        assertStateInvariants(state);
        recorder.recordFrame(state, actions, step);
      }

      const replay = recorder.finalize(state);
      const t = replay.telemetry;
      if (t.decisiveWin) decisiveWins++;
      if (replay.finalResult.reason === 'last_team_standing') lastTeamStandingWins++;
      if (t.suddenDeathTriggered) suddenDeathMatches++;
      totalBeats += t.totalBeats;
      totalBedsBroken += t.bedsBrokenByPlayers;
      totalKills += t.totalKills;
      totalFinalKills += t.totalFinalKills;
      totalVoidKills += t.totalVoidKills;
      totalItemsBought += t.totalItemsBought;
      totalUpgradesBought += t.totalUpgradesBought;
      totalBlocksPlaced += t.totalBlocksPlaced;
      totalBlocksBroken += t.totalBlocksBroken;
      totalTntUsed += t.totalTntUsed;
      totalPearlsUsed += t.totalPearlsUsed;
      totalGapplesUsed += t.totalGapplesUsed;
      totalItemsShared += t.totalItemsShared;

      if (replay.finalResult.winnerTeam !== null) {
        const w: TeamId = replay.finalResult.winnerTeam;
        winsByTeamSeat[w] = (winsByTeamSeat[w] ?? 0) + 1;
        winsByArchetype[lineup[w]] += 1;
      }
    }

    const summary = {
      seeds: NUM_SEEDS,
      decisiveWinRate: `${((decisiveWins / NUM_SEEDS) * 100).toFixed(1)}% (${decisiveWins}/${NUM_SEEDS})`,
      lastTeamStandingRate: `${((lastTeamStandingWins / NUM_SEEDS) * 100).toFixed(1)}% (${lastTeamStandingWins}/${NUM_SEEDS})`,
      avgBeats: Number((totalBeats / NUM_SEEDS).toFixed(1)),
      suddenDeathMatches,
      avgBedsBrokenByPlayers: Number((totalBedsBroken / NUM_SEEDS).toFixed(2)),
      avgKills: Number((totalKills / NUM_SEEDS).toFixed(2)),
      avgFinalKills: Number((totalFinalKills / NUM_SEEDS).toFixed(2)),
      totalVoidKills,
      avgItemsBought: Number((totalItemsBought / NUM_SEEDS).toFixed(1)),
      totalUpgradesBought,
      avgBlocksPlaced: Number((totalBlocksPlaced / NUM_SEEDS).toFixed(1)),
      totalBlocksBroken,
      totalTntUsed,
      totalPearlsUsed,
      totalGapplesUsed,
      totalItemsShared,
      winsByArchetype,
      winsByTeamSeat,
    };

    console.log('\n=== 20-SEED BEDWARS PLAYTEST TELEMETRY ===');
    console.log(JSON.stringify(summary, null, 2));

    assert.ok(decisiveWins >= 18, `Expected >=90% decisive wins, got ${decisiveWins}/${NUM_SEEDS}`);
    assert.ok(totalBedsBroken >= 20, `Expected real bed breaks, got ${totalBedsBroken}`);
    assert.ok(totalItemsBought >= 100, `Expected real shop purchases, got ${totalItemsBought}`);
    assert.ok(totalUpgradesBought >= 5, `Expected real team upgrades, got ${totalUpgradesBought}`);
    assert.ok(totalItemsShared >= 10, `Expected real team chest/give sharing, got ${totalItemsShared}`);
    assert.ok(totalTntUsed >= 5, `Expected real TNT usage, got ${totalTntUsed}`);
    assert.ok(totalPearlsUsed >= 2, `Expected real Ender Pearl usage, got ${totalPearlsUsed}`);
    assert.ok(totalVoidKills >= 5, `Expected real void kills, got ${totalVoidKills}`);
  });
});
