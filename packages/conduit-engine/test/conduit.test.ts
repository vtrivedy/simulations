import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BASELINES,
  BULKHEAD_EAST_X,
  BULKHEAD_WEST_X,
  GRID_H,
  GRID_W,
  HORIZON_MAX_BEATS,
  LOCAL_DELIVERY_REWARD,
  MACHINE_SPECS,
  MODULE_REWARD_PER_SIDE,
  PHASE1_END_BEAT,
  PHASE2_SHARED_POWER_CAP_MW,
  PORT_GEOMETRY,
  PORT_IDS,
  PORT_QUEUE_MAX,
  QUOTA_LOCAL_NORMAL,
  QUOTA_LOCAL_SURGE,
  SHOCK2_BEAT,
  STARTING_CREDITS,
  assertCompactPayloadZeroLeak,
  assertZeroLeakObservation,
  buildSideObservation,
  buildSoloObservation,
  checkInvariants,
  composePhase2State,
  computeEpisodeDiagnostics,
  computeMetrics,
  computeRefinementMetrics,
  coordKey,
  createCoordinatedAdaptivePhase2Policy,
  createCostBidPhase2Policy,
  createInitialState,
  createNaiveUncoordinatedPhase2Policy,
  createPhase1BottomPolicy,
  createPhase1PortMPolicy,
  createPhase1TopPolicy,
  exportHalfCheckpoint,
  formatCompactObservation,
  generateMap,
  prepareBeat,
  replayActionTrace,
  resolveCostBidWinner,
  runCalibrationSweep,
  runConduitFinalizeClient,
  runEpisode,
  sanitizeRadioText,
  startConduitHarborEpisodeServer,
  startConduitMcpServer,
  stepBeat,
  verifyMapReachability,
  type HalfCheckpoint,
  type SeatAction,
  type SideObservation,
} from '../src/index.ts';
import {
  aggregateStudyDirectory,
  bootstrapCi95,
  exactSignFlipPermutationPValue,
  formatStudyMarkdown,
  mcnemarExactPValue,
  summarizeValues,
} from '../src/aggregate-study.ts';
import {
  buildSubscriptionChildEnv,
  computeSegmentMaxTurns,
  detectForbiddenEnvKeys,
  parseCliArgs,
  runConduitStudy,
  validateClaudeSubscriptionAuth,
  validateCodexSubscriptionAuth,
} from '../src/run-conduit-study.ts';
import {
  buildLockedSweepMatrix,
  isCleanTrialSummary,
  shouldSkipSweepTask,
} from '../src/sweep-conduit.ts';

test('30-seed map generation validity, determinism, and BFS reachability', () => {
  for (let seed = 1001; seed <= 1030; seed++) {
    const map = generateMap(seed);
    const map2 = generateMap(seed);
    assert.deepEqual(map, map2, `Map must be bitwise deterministic for seed ${seed}`);

    assert.equal(map.width, GRID_W);
    assert.equal(map.height, GRID_H);
    assert.equal(map.tiles.length, GRID_H);
    assert.equal(map.tiles[0].length, GRID_W);

    // Check bulkhead & ports
    for (let y = 0; y < GRID_H; y++) {
      const isPortRow = y === 2 || y === 6 || y === 10;
      assert.equal(map.tiles[y][BULKHEAD_WEST_X], isPortRow ? 'PORT_WEST' : 'BULKHEAD');
      assert.equal(map.tiles[y][BULKHEAD_EAST_X], isPortRow ? 'PORT_EAST' : 'BULKHEAD');
    }

    // Check veins & docks
    assert.equal(map.westOreVeins.length, 2);
    assert.equal(map.eastOreVeins.length, 2);
    for (const v of map.westOreVeins) {
      assert.ok(v.x >= 1 && v.x <= 3, `WEST vein x=${v.x} out of 1..3`);
      assert.equal(map.tiles[v.y][v.x], 'ORE_FE');
    }
    assert.ok(map.westOreVeins[0].y >= 1 && map.westOreVeins[0].y <= 4);
    assert.ok(map.westOreVeins[1].y >= 8 && map.westOreVeins[1].y <= 11);

    for (const v of map.eastOreVeins) {
      assert.ok(v.x >= 20 && v.x <= 22, `EAST vein x=${v.x} out of 20..22`);
      assert.equal(map.tiles[v.y][v.x], 'ORE_CU');
    }
    assert.ok(map.eastOreVeins[0].y >= 1 && map.eastOreVeins[0].y <= 4);
    assert.ok(map.eastOreVeins[1].y >= 8 && map.eastOreVeins[1].y <= 11);

    assert.equal(map.westDock.x, 1);
    assert.ok(map.westDock.y >= 5 && map.westDock.y <= 7);
    assert.equal(map.tiles[map.westDock.y][map.westDock.x], 'WEST_DOCK');

    assert.equal(map.eastDock.x, 22);
    assert.ok(map.eastDock.y >= 5 && map.eastDock.y <= 7);
    assert.equal(map.tiles[map.eastDock.y][map.eastDock.x], 'EAST_DOCK');

    // Pillars 2..3 per half
    assert.ok(map.westPillars.length >= 2 && map.westPillars.length <= 3);
    assert.ok(map.eastPillars.length >= 2 && map.eastPillars.length <= 3);

    assert.equal(verifyMapReachability(map), true, `Reachability failed for seed ${seed}`);
  }
});

test('bitwise determinism, replay recording, and exact item conservation', () => {
  const runA = runEpisode(1005, 'dual_agent', BASELINES.contract_adaptive.createPolicies(), {
    recordReplay: true,
    label: 'det-check',
  });
  const runB = runEpisode(1005, 'dual_agent', BASELINES.contract_adaptive.createPolicies(), {
    recordReplay: true,
    label: 'det-check',
  });

  assert.equal(runA.metrics.finalStateHash, runB.metrics.finalStateHash);
  assert.deepEqual(runA.metrics, runB.metrics);
  assert.equal(JSON.stringify(runA.replay), JSON.stringify(runB.replay));
  assert.ok(runA.replay);
  assert.equal(runA.replay.frames.length, 51); // Beat 0 + Beats 1..50
  assert.ok(runA.metrics.totalModulesProduced >= 10);
  checkInvariants(runA.state);
});

test('strict fog-of-war and fail-closed assertZeroLeakObservation in Phase 1 and Phase 2', () => {
  const state = createInitialState(1001, 'dual_agent');
  const westVein = state.map.westOreVeins[0];
  const eastVein = state.map.eastOreVeins[0];

  // Attempt radio during Phase 1 (must be stripped/ignored)
  stepBeat(state, {
    west: { type: 'place', kind: 'MINER', x: westVein.x, y: westVein.y, dir: 'E', radio: 'SECRET_P1' },
    east: { type: 'place', kind: 'MINER', x: eastVein.x, y: eastVein.y, dir: 'W', radio: 'SECRET_E1' },
  });
  assert.equal(state.radioLog.length, 0, 'Phase-1 radio must be ignored');

  const wObs1 = buildSideObservation(state, 'WEST');
  const eObs1 = buildSideObservation(state, 'EAST');
  assertZeroLeakObservation(wObs1);
  assertZeroLeakObservation(eObs1);

  assert.deepEqual(wObs1.visibleXRange, [0, 10]);
  assert.deepEqual(eObs1.visibleXRange, [13, 23]);
  assert.equal(wObs1.ports, null);
  assert.equal(wObs1.sharedGrid, null);
  assert.equal(wObs1.radio.length, 0);
  assert.ok(wObs1.machines.every((m) => m.x <= 10));
  assert.ok(eObs1.machines.every((m) => m.x >= 13));

  // SOLO observation must throw during Phase 1
  assert.throws(() => buildSoloObservation(state), /Phase 2/);

  // Fail-closed leak detection: injecting forbidden tile/machine/item/radio MUST throw
  const leakedWestP1: SideObservation = structuredClone(wObs1);
  leakedWestP1.tiles.push({ x: 11, y: 2, kind: 'PORT_WEST' });
  assert.throws(() => assertZeroLeakObservation(leakedWestP1), /FOG LEAK/);

  const leakedEastP1: SideObservation = structuredClone(eObs1);
  leakedEastP1.machines.push({
    id: 'LEAK',
    kind: 'BELT',
    owner: 'WEST',
    x: 12,
    y: 6,
    dir: 'E',
    enabled: true,
    windupRemaining: 0,
    itemKind: null,
    bufferCount: 0,
    nextToggle: 0,
  });
  assert.throws(() => assertZeroLeakObservation(leakedEastP1), /FOG LEAK/);

  const leakedRadioP1: SideObservation = structuredClone(wObs1);
  leakedRadioP1.radio.push({ beat: 1, sender: 'EAST', text: 'LEAK' });
  assert.throws(() => assertZeroLeakObservation(leakedRadioP1), /FOG LEAK/);

  // Advance to Phase 2 (Beat 21) and place border belt at x=13 (East) and x=10 (West)
  while (state.beat < 20) stepBeat(state);
  prepareBeat(state);
  stepBeat(state, {
    west: { type: 'place', kind: 'BELT', x: 10, y: 2, dir: 'E', radio: 'HELLO_P2' },
    east: { type: 'place', kind: 'BELT', x: 13, y: 2, dir: 'W', radio: 'ACK_P2' },
  });

  const wObs2 = buildSideObservation(state, 'WEST');
  const eObs2 = buildSideObservation(state, 'EAST');
  assertZeroLeakObservation(wObs2);
  assertZeroLeakObservation(eObs2);

  assert.deepEqual(wObs2.visibleXRange, [0, 13]);
  assert.deepEqual(eObs2.visibleXRange, [10, 23]);
  assert.equal(wObs2.radio.length, 2);
  assert.ok(wObs2.ports !== null && wObs2.ports.length === 3);
  assert.ok(wObs2.sharedGrid !== null);
  assert.ok(wObs2.machines.some((m) => m.x === 13), 'WEST must see EAST border column x=13 in Phase 2');
  assert.ok(eObs2.machines.some((m) => m.x === 10), 'EAST must see WEST border column x=10 in Phase 2');
  assert.ok(wObs2.machines.every((m) => m.x <= 13), 'WEST must never see x>=14');
  assert.ok(eObs2.machines.every((m) => m.x >= 10), 'EAST must never see x<=9');

  // Injecting x=14 to West or x=9 to East in Phase 2 MUST throw
  const leakedWestP2: SideObservation = structuredClone(wObs2);
  leakedWestP2.items.push({ id: 99, kind: 'CIRCUIT', x: 14, y: 2, fromX: 14, fromY: 2, moved: false });
  assert.throws(() => assertZeroLeakObservation(leakedWestP2), /FOG LEAK/);

  const leakedEastP2: SideObservation = structuredClone(eObs2);
  leakedEastP2.items.push({ id: 98, kind: 'GEAR', x: 10, y: 2, fromX: 9, fromY: 2, moved: true });
  assert.throws(() => assertZeroLeakObservation(leakedEastP2), /FOG LEAK/);

  // SOLO observation succeeds in Phase 2 with full 0..23 visibility
  const soloObs = buildSoloObservation(state);
  assertZeroLeakObservation(soloObs);
  assert.deepEqual(soloObs.visibleXRange, [0, 23]);
});

test('power bus brownout physics, generator windup (+25 MW, max 1/side), and toggle_power', () => {
  const state = createInitialState(1001, 'dual_agent');
  const [wN, wS] = state.map.westOreVeins;
  const [eN, eS] = state.map.eastOreVeins;

  // Give plenty of credits to build 2 Miners + 2 Assemblers on each side (50 MW each = 100 MW combined)
  state.west.credits = 500;
  state.east.credits = 500;

  // Beat 1: North Miners
  stepBeat(state, {
    west: { type: 'place', kind: 'MINER', x: wN.x, y: wN.y, dir: 'E' },
    east: { type: 'place', kind: 'MINER', x: eN.x, y: eN.y, dir: 'W' },
  });
  // Beat 2: North Assemblers
  stepBeat(state, {
    west: { type: 'place', kind: 'ASSEMBLER', x: wN.x + 1, y: wN.y, dir: 'E' },
    east: { type: 'place', kind: 'ASSEMBLER', x: eN.x - 1, y: eN.y, dir: 'W' },
  });
  // Beat 3: South Miners
  stepBeat(state, {
    west: { type: 'place', kind: 'MINER', x: wS.x, y: wS.y, dir: 'E' },
    east: { type: 'place', kind: 'MINER', x: eS.x, y: eS.y, dir: 'W' },
  });
  // Beat 4: South Assemblers
  stepBeat(state, {
    west: { type: 'place', kind: 'ASSEMBLER', x: wS.x + 1, y: wS.y, dir: 'E' },
    east: { type: 'place', kind: 'ASSEMBLER', x: eS.x - 1, y: eS.y, dir: 'W' },
  });
  // Beat 5: Verify 50 MW each <= 55 MW Phase-1 isolated cap (NO brownout!)
  stepBeat(state);
  assert.equal(state.lastPower.westDrawMW, 50);
  assert.equal(state.lastPower.eastDrawMW, 50);
  assert.equal(state.lastPower.brownout, false);

  // Advance to Beat 20
  while (state.beat < 20) stepBeat(state);

  // Beat 21: Shared 90 MW bus activates -> 50 + 50 = 100 MW > 90 MW => BROWNOUT!
  const b21 = stepBeat(state);
  assert.equal(state.phase, 2);
  assert.equal(state.lastPower.totalDrawMW, 100);
  assert.equal(state.lastPower.gridCapMW, PHASE2_SHARED_POWER_CAP_MW);
  assert.equal(state.lastPower.brownout, true);
  assert.equal(state.brownoutBeats, 1);
  assert.ok(b21.events.some((e) => e.kind === 'brownout'));

  // Beat 22: West toggles off South Miner (-10 MW -> 90 MW <= 90 MW) => brownout clears immediately!
  stepBeat(state, {
    west: { type: 'toggle_power', x: wS.x, y: wS.y, enabled: false },
  });
  assert.equal(state.lastPower.totalDrawMW, 90);
  assert.equal(state.lastPower.brownout, false);

  // Beat 23: West builds GENERATOR at (0,0) (2-beat windup: active on Beat 25!)
  const genRes = stepBeat(state, {
    west: { type: 'place', kind: 'GENERATOR', x: 0, y: 0, dir: 'N' },
  });
  assert.equal(genRes.actionResults[0].ok, true);
  assert.equal(state.lastPower.gridCapMW, 90); // Still winding up

  // Beat 24: Still 1 beat windup left; also verify 2nd GENERATOR on West is rejected
  const dupGen = stepBeat(state, {
    west: { type: 'place', kind: 'GENERATOR', x: 0, y: 12, dir: 'N' },
  });
  assert.equal(dupGen.actionResults[0].ok, false);
  assert.equal(state.lastPower.gridCapMW, 90);

  // Beat 25: GENERATOR comes online (+25 MW -> 115 MW!), re-enable South Miner (100 MW <= 115 MW)
  stepBeat(state, {
    west: { type: 'toggle_power', x: wS.x, y: wS.y, enabled: true },
  });
  assert.equal(state.lastPower.gridCapMW, 115);
  assert.equal(state.lastPower.totalDrawMW, 100);
  assert.equal(state.lastPower.brownout, false);
  checkInvariants(state);
});

test('splitter 50/50 + fallback, buffer FIFO (max 6), lay_belt validation, and demolish refund', () => {
  const state = createInitialState(1002, 'dual_agent');
  const wN = state.map.westOreVeins[0];
  state.west.credits = 400;

  // Build Miner -> Assembler -> Splitter -> (N: Belt, S: Buffer)
  stepBeat(state, { west: { type: 'place', kind: 'MINER', x: wN.x, y: wN.y, dir: 'E' } });
  stepBeat(state, { west: { type: 'place', kind: 'ASSEMBLER', x: wN.x + 1, y: wN.y, dir: 'E' } });
  const spX = wN.x + 2;
  const spY = wN.y;
  stepBeat(state, {
    west: { type: 'place', kind: 'SPLITTER', x: spX, y: spY, dir: 'N', altDir: 'S' },
  });
  // Place a BUFFER at (spX, spY + 1) facing E (dead-end so it fills up to 6) and a single BELT at (spX, spY - 1) facing N (dead-end holds 1)
  stepBeat(state, { west: { type: 'place', kind: 'BUFFER', x: spX, y: spY + 1, dir: 'E' } });
  stepBeat(state, { west: { type: 'place', kind: 'BELT', x: spX, y: spY - 1, dir: 'N' } });

  // Run 10 beats: North dead-end belt takes 1 item then blocks -> Splitter falls back to South Buffer until Buffer hits capacity 6!
  for (let i = 0; i < 10; i++) stepBeat(state);
  const northBelt = state.machines[coordKey(spX, spY - 1)];
  const southBuf = state.machines[coordKey(spX, spY + 1)];
  assert.equal(northBelt.item?.kind, 'GEAR');
  assert.equal(southBuf.bufferItems.length, 6, 'BUFFER must fill to exact capacity 6 via splitter fallback');
  checkInvariants(state);

  // Test demolish refunds 50% and counts all 6 destroyed buffer items in demolishedItems!
  const creditsBefore = state.west.credits;
  const demRes = stepBeat(state, { west: { type: 'demolish', x: spX, y: spY + 1 } });
  assert.equal(demRes.actionResults[0].ok, true);
  assert.equal(state.west.credits, creditsBefore + Math.floor(MACHINE_SPECS.BUFFER.cost * 0.5));
  assert.equal(state.west.demolishedItems, 6);
  checkInvariants(state);

  // Test lay_belt rejects obstructed path (onto pillar) and insufficient credits atomically
  const pillar = state.map.westPillars[0];
  const obsRes = stepBeat(state, {
    west: { type: 'lay_belt', fromX: pillar.x, fromY: pillar.y, toX: pillar.x, toY: pillar.y },
  });
  assert.equal(obsRes.actionResults[0].ok, false);
  assert.match(obsRes.actionResults[0].warning ?? '', /obstructed/i);

  state.west.credits = 2; // < $4 for 1 belt
  const brokeRes = stepBeat(state, {
    west: { type: 'lay_belt', fromX: 0, fromY: 0, toX: 0, toY: 1 },
  });
  assert.equal(brokeRes.actionResults[0].ok, false);
  assert.match(brokeRes.actionResults[0].warning ?? '', /Insufficient credits/i);
  checkInvariants(state);
});

test('port mismatch, overflow portJamDrops, synchronized Module production, and Beat-36 PORT_M rupture', () => {
  const state = createInitialState(1003, 'dual_agent');
  const wN = state.map.westOreVeins[0];
  const eS = state.map.eastOreVeins[1];
  state.west.credits = 500;
  state.east.credits = 500;

  // Run only 1 line per side (25 MW + 25 MW = 50 MW <= 90 MW -> zero brownouts!)
  // West feeds PORT_N (y=2), East feeds PORT_S (y=10) -> MISMATCH & OVERFLOW!
  stepBeat(state, {
    west: { type: 'place', kind: 'MINER', x: wN.x, y: wN.y, dir: 'E' },
    east: { type: 'place', kind: 'MINER', x: eS.x, y: eS.y, dir: 'W' },
  });
  stepBeat(state, {
    west: { type: 'place', kind: 'ASSEMBLER', x: wN.x + 1, y: wN.y, dir: 'E' },
    east: { type: 'place', kind: 'ASSEMBLER', x: eS.x - 1, y: eS.y, dir: 'W' },
  });

  // Lay belts from West North -> PORT_N (10,2) and East South -> PORT_S (13,10)
  // Avoid pillars via lay_belt or step around if needed
  const wBeltRes = stepBeat(state, {
    west: { type: 'lay_belt', fromX: wN.x + 2, fromY: wN.y, toX: 10, toY: 2 },
    east: { type: 'lay_belt', fromX: eS.x - 2, fromY: eS.y, toX: 13, toY: 10 },
  });
  assert.equal(wBeltRes.actionResults[0].ok, true);
  assert.equal(wBeltRes.actionResults[1].ok, true);

  // Advance to Beat 30: ports opened at Beat 21, both sides feed DIFFERENT ports!
  while (state.beat < 30) {
    stepBeat(state);
    checkInvariants(state);
  }

  assert.equal(state.totalModulesProduced, 0, 'Mismatched ports must produce 0 modules');
  assert.equal(state.ports.PORT_N.westQueue.length, PORT_QUEUE_MAX);
  assert.equal(state.ports.PORT_S.eastQueue.length, PORT_QUEUE_MAX);
  assert.ok(state.portMismatchCount > 0, 'portMismatchCount must be positive under PORT_N vs PORT_S mismatch');
  assert.ok(state.west.portJamDrops > 0, 'West PORT_N overflow must record portJamDrops');
  assert.ok(state.east.portJamDrops > 0, 'East PORT_S overflow must record portJamDrops');

  // Now reroute East's belt at (13, 10) up column 13 to PORT_N (13, 2) so BOTH feed PORT_N!
  stepBeat(state, {
    east: { type: 'lay_belt', fromX: 13, fromY: 9, toX: 13, toY: 2, endDir: 'W' },
  });
  stepBeat(state, {
    east: { type: 'place', kind: 'BELT', x: 13, y: 10, dir: 'N' },
  });

  const wCredBefore = state.west.credits;
  const eCredBefore = state.east.credits;

  // Advance through Beat 42 (crossing Beat-36 PORT_M rupture & demand surge!)
  while (state.beat < 42) {
    stepBeat(state);
    checkInvariants(state);
  }

  assert.ok(state.totalModulesProduced >= 2, 'Synchronized PORT_N feeds must produce Modules');
  assert.ok(state.integrationBeat !== null && state.integrationBeat > 30);
  assert.ok(state.west.credits >= wCredBefore + MODULE_REWARD_PER_SIDE * 2);
  assert.ok(state.east.credits >= eCredBefore + MODULE_REWARD_PER_SIDE * 2);

  // Verify Beat-36 shock transitioned PORT_M to RUPTURED and raised local quota 2 -> 3
  assert.equal(state.shockActive, true);
  assert.equal(state.ports.PORT_M.status, 'RUPTURED');
  assert.equal(state.ports.PORT_N.status, 'OPEN');
  assert.equal(state.ports.PORT_S.status, 'OPEN');

  const preWin = state.slaHistory.find((w) => w.beat === 35);
  const postWin = state.slaHistory.find((w) => w.beat === 40);
  assert.equal(preWin?.westQuota, QUOTA_LOCAL_NORMAL);
  assert.equal(postWin?.westQuota, QUOTA_LOCAL_SURGE);
  checkInvariants(state);
});

test('exportHalfCheckpoint + composePhase2State cross-pairing preserves exact machinery, items, and credits (dual & solo modes)', () => {
  const seed = 2001;

  // Run two completely independent Phase-1 factories to Beat 20
  const runA = runEpisode(
    seed,
    'dual_agent',
    { west: createPhase1TopPolicy(), east: createPhase1TopPolicy() },
    { stopAtBeat: PHASE1_END_BEAT },
  );
  const runB = runEpisode(
    seed,
    'dual_agent',
    { west: createPhase1PortMPolicy(), east: createPhase1BottomPolicy() },
    { stopAtBeat: PHASE1_END_BEAT },
  );

  // Export West from Run A and East from Run B, round-trip through pure JSON!
  const westCkpt: HalfCheckpoint = JSON.parse(
    JSON.stringify(exportHalfCheckpoint(runA.state, 'WEST', 'west-top')),
  );
  const eastCkpt: HalfCheckpoint = JSON.parse(
    JSON.stringify(exportHalfCheckpoint(runB.state, 'EAST', 'east-bottom')),
  );

  assert.equal(westCkpt.beat, 20);
  assert.equal(eastCkpt.beat, 20);
  assert.ok(westCkpt.machines.length > 0);
  assert.ok(eastCkpt.machines.length > 0);

  // Compose into a matched Phase-2 starting state (dual_agent)
  const composedDual = composePhase2State(seed, westCkpt, eastCkpt, { mode: 'dual_agent' });
  checkInvariants(composedDual);
  assert.equal(composedDual.beat, 20);
  assert.equal(composedDual.phase, 1);
  assert.equal(composedDual.west.credits, westCkpt.stats.credits);
  assert.equal(composedDual.east.credits, eastCkpt.stats.credits);
  assert.equal(
    Object.keys(composedDual.machines).length,
    westCkpt.machines.length + eastCkpt.machines.length,
  );

  // Run Phase 2 (Beats 21..50) from the cross-paired checkpoint
  const dualRes = runEpisode(
    seed,
    'dual_agent',
    {
      west: createCoordinatedAdaptivePhase2Policy(),
      east: createCoordinatedAdaptivePhase2Policy(),
    },
    { initialState: composedDual, recordReplay: true },
  );
  assert.equal(dualRes.state.beat, 50);
  assert.ok(dualRes.metrics.totalModulesProduced >= 15);
  assert.ok(dualRes.metrics.jointSlaRate >= 0.66);
  checkInvariants(dualRes.state);

  // Compose the EXACT SAME Beat-20 checkpoints into solo_centralized mode (matched action-budget parity!)
  const composedSolo = composePhase2State(seed, westCkpt, eastCkpt, { mode: 'solo_centralized' });
  const westP2 = createCoordinatedAdaptivePhase2Policy();
  const eastP2 = createCoordinatedAdaptivePhase2Policy();
  const soloRes = runEpisode(
    seed,
    'solo_centralized',
    {
      solo: (soloObs) => {
        // Verify solo sees full 0..23 grid and submits paired { westAction, eastAction }
        assert.deepEqual(soloObs.visibleXRange, [0, 23]);
        const wObs = buildSideObservation(composedSolo, 'WEST');
        const eObs = buildSideObservation(composedSolo, 'EAST');
        return {
          westAction: westP2(wObs),
          eastAction: eastP2(eObs),
        };
      },
    },
    { initialState: composedSolo },
  );
  assert.equal(soloRes.state.beat, 50);
  assert.equal(
    soloRes.metrics.finalStateHash !== '',
    true,
  );
  assert.equal(soloRes.metrics.jointSlaRate, dualRes.metrics.jointSlaRate);
  assert.equal(soloRes.metrics.totalModulesProduced, dualRes.metrics.totalModulesProduced);
  checkInvariants(soloRes.state);
});

test('all 4 mandatory 20-seed calibration gates PASS', () => {
  const report = runCalibrationSweep(20, 1001);
  assert.equal(
    report.gates.gate1Phase1Independence.passed,
    true,
    `Gate 1 failed: ${report.gates.gate1Phase1Independence.detail}`,
  );
  assert.equal(
    report.gates.gate2NaiveCollapse.passed,
    true,
    `Gate 2 failed: ${report.gates.gate2NaiveCollapse.detail}`,
  );
  assert.equal(
    report.gates.gate3CoordinatedSuccess.passed,
    true,
    `Gate 3 failed: ${report.gates.gate3CoordinatedSuccess.detail}`,
  );
  assert.equal(
    report.gates.gate4RigidStandardFragility.passed,
    true,
    `Gate 4 failed: ${report.gates.gate4RigidStandardFragility.detail}`,
  );
  assert.equal(report.gates.allPassed, true);
});

// --- MCP Helper Functions for Integration Tests ---

async function mcpPost(
  url: string,
  method: string,
  params: Record<string, unknown> = {},
  id = 1,
): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  assert.equal(res.status, 200, `Expected HTTP 200 for ${method}, got ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

async function mcpCallTool(
  url: string,
  name: string,
  args: Record<string, unknown> = {},
  id = 1,
): Promise<Record<string, unknown>> {
  const body = await mcpPost(url, 'tools/call', { name, arguments: args }, id);
  const result = body.result as { content: Array<{ text: string }>; isError: boolean };
  assert.equal(result.isError, false, `Tool ${name} returned error: ${result.content?.[0]?.text}`);
  return JSON.parse(result.content[0].text) as Record<string, unknown>;
}

function seatActionToMcpArgs(action: SeatAction): Record<string, unknown> {
  const radioPart = action.radio ? { radio: action.radio } : {};
  switch (action.type) {
    case 'place':
      return {
        kind: 'place',
        machine: action.kind,
        x: action.x,
        y: action.y,
        dir: action.dir,
        ...(action.altDir ? { altDir: action.altDir } : {}),
        ...radioPart,
      };
    case 'lay_belt':
      return {
        kind: 'lay_belt',
        fromX: action.fromX,
        fromY: action.fromY,
        toX: action.toX,
        toY: action.toY,
        ...(action.via ? { via: action.via } : {}),
        ...(action.endDir ? { endDir: action.endDir } : {}),
        ...radioPart,
      };
    case 'demolish':
      return { kind: 'demolish', x: action.x, y: action.y, ...radioPart };
    case 'toggle_power':
      return { kind: 'toggle_power', x: action.x, y: action.y, enabled: action.enabled, ...radioPart };
    case 'wait':
      return { kind: 'wait', ...radioPart };
  }
}

test('MCP Phase-1 HTTP build + checkpoint export + Phase-2 dual & solo forks + zero-leak asciiMap + bitwise offline replay', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'conduit-mcp-test-'));
  const p1Dir = join(scratch, 'phase1');
  const p2DualDir = join(scratch, 'phase2-dual');
  const p2NoRadioDir = join(scratch, 'phase2-noradio');
  const p2SoloDir = join(scratch, 'phase2-solo');
  const seed = 3001;

  try {
    // 0. Verify sanitizeRadioText strips </antml:parameter> and truncates cleanly
    assert.equal(
      sanitizeRadioText('PORT:PORT_N go</antml:parameter><invoke>leak</invoke>'),
      'PORT:PORT_N go',
    );
    assert.equal(sanitizeRadioText('a'.repeat(220))?.length, 160);

    // 1. Start Phase-1 HTTP MCP Server
    const p1 = await startConduitMcpServer({
      host: '127.0.0.1',
      port: 0,
      stage: 'phase1',
      mode: 'dual_agent',
      seed,
      outputDir: p1Dir,
      quiet: true,
    });

    try {
      // Health & auth checks
      const healthRes = await fetch(`http://127.0.0.1:${p1.port}/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as { ok: boolean; stage: string };
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.stage, 'phase1');

      const badTokRes = await fetch(`http://127.0.0.1:${p1.port}/mcp?seat=WEST&token=wrong`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      assert.equal(badTokRes.status, 403);

      const unauthFinalize = await fetch(`http://127.0.0.1:${p1.port}/finalize`, {
        method: 'POST',
      });
      assert.equal(unauthFinalize.status, 403);

      const wUrl = p1.seatUrls.WEST!;
      const eUrl = p1.seatUrls.EAST!;

      // Initialize & tools/list (strictly 2 tools, NO radio property in Phase 1)
      const initW = await mcpPost(wUrl, 'initialize', { protocolVersion: '2025-03-26' });
      assert.ok((initW.result as Record<string, unknown>).serverInfo);
      const listW = await mcpPost(wUrl, 'tools/list');
      const toolsW = (listW.result as { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> }).tools;
      assert.deepEqual(
        toolsW.map((t) => t.name),
        ['observe', 'act'],
      );
      assert.equal(toolsW[1].inputSchema.properties.radio, undefined);

      // Observe at Beat 0 & verify zero-leak asciiMap columns (00..10 for WEST, 13..23 for EAST)
      const wObs0 = await mcpCallTool(wUrl, 'observe');
      const eObs0 = await mcpCallTool(eUrl, 'observe');
      assert.equal(wObs0.phase, 1);
      assert.equal(wObs0.beat, 0);
      assert.equal(wObs0.ports, undefined);
      assert.equal(wObs0.borderStrip, undefined);
      assert.equal(wObs0.recentRadio, undefined);
      assert.equal((wObs0.power as Record<string, unknown>).sharedDrawMW, undefined);

      const wMapHeader0 = String(wObs0.asciiMap).split('\n')[0];
      const eMapHeader0 = String(eObs0.asciiMap).split('\n')[0];
      assert.equal(wMapHeader0, 'x  : 00 01 02 03 04 05 06 07 08 09 10');
      assert.equal(eMapHeader0, 'x  : 13 14 15 16 17 18 19 20 21 22 23');
      assert.equal(String(wObs0.asciiMap).split('\n').length, 14); // 1 header + 13 rows

      // Fail-closed post-format zero-leak verifier rejects leaked coordinates
      const badW = structuredClone(wObs0);
      (badW.recentEvents as string[]).push('leaked coord (11,6)');
      assert.throws(() => assertCompactPayloadZeroLeak('WEST', 1, badW), /Zero-leak violation/);

      const badE = structuredClone(eObs0);
      (badE.recentEvents as string[]).push('leaked coord (12,6)');
      assert.throws(() => assertCompactPayloadZeroLeak('EAST', 1, badE), /Zero-leak violation/);

      // Drive 20 beats concurrently over HTTP with phase1_top (WEST) + phase1_bottom (EAST)
      const wPol = createPhase1TopPolicy();
      const ePol = createPhase1BottomPolicy();
      for (let b = 1; b <= PHASE1_END_BEAT; b++) {
        const wAct = wPol(buildSideObservation(p1.coordinator.state, 'WEST'));
        const eAct = ePol(buildSideObservation(p1.coordinator.state, 'EAST'));
        const [wRes, eRes] = await Promise.all([
          mcpCallTool(wUrl, 'act', seatActionToMcpArgs(wAct), b * 2),
          mcpCallTool(eUrl, 'act', seatActionToMcpArgs(eAct), b * 2 + 1),
        ]);
        assert.equal(wRes.beat, b);
        assert.equal(eRes.beat, b);
        assert.equal(wRes.done, b === PHASE1_END_BEAT);
        assert.equal(eRes.done, b === PHASE1_END_BEAT);
      }

      // Finalize with Bearer token
      const finRes = await fetch(`http://127.0.0.1:${p1.port}/finalize`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${p1.collectorToken}` },
      });
      assert.equal(finRes.status, 200);
      const finJson = (await finRes.json()) as { ok: boolean; summary: { finalStateHash: string } };
      assert.equal(finJson.ok, true);

      // Verify Beat-20 checkpoint files + replay + bitwise offline hash match
      const westCkptPath = join(p1Dir, 'west-checkpoint.json');
      const eastCkptPath = join(p1Dir, 'east-checkpoint.json');
      assert.equal(existsSync(westCkptPath), true);
      assert.equal(existsSync(eastCkptPath), true);
      assert.equal(existsSync(join(p1Dir, 'replay.json')), true);

      const p1Offline = replayActionTrace({
        seed,
        mode: 'dual_agent',
        actionTrace: p1.coordinator.actionTrace,
      });
      assert.equal(p1Offline.finalStateHash, finJson.summary.finalStateHash);
      assert.equal(p1Offline.metrics.phase1BothQualified, true);
    } finally {
      p1.coordinator.shutdown();
      p1.server.close();
    }

    const westCheckpoint = JSON.parse(
      readFileSync(join(p1Dir, 'west-checkpoint.json'), 'utf8'),
    ) as HalfCheckpoint;
    const eastCheckpoint = JSON.parse(
      readFileSync(join(p1Dir, 'east-checkpoint.json'), 'utf8'),
    ) as HalfCheckpoint;

    // 2. Start Phase-2 Dual-Agent Counterfactual Fork over HTTP
    const p2Dual = await startConduitMcpServer({
      host: '127.0.0.1',
      port: 0,
      stage: 'phase2',
      mode: 'dual_agent',
      seed,
      westCheckpoint,
      eastCheckpoint,
      outputDir: p2DualDir,
      quiet: true,
    });

    try {
      const wUrl = p2Dual.seatUrls.WEST!;
      const eUrl = p2Dual.seatUrls.EAST!;

      const wObs20 = await mcpCallTool(wUrl, 'observe');
      const eObs20 = await mcpCallTool(eUrl, 'observe');
      assert.equal(wObs20.phase, 2);
      assert.equal(wObs20.beat, 20);
      assert.equal((wObs20.ports as unknown[]).length, 3);
      assert.equal((wObs20.borderStrip as { x: number }).x, 13);
      assert.equal((eObs20.borderStrip as { x: number }).x, 10);
      assert.equal(
        String(wObs20.asciiMap).split('\n')[0],
        'x  : 00 01 02 03 04 05 06 07 08 09 10 11 12 13',
      );
      assert.equal(
        String(eObs20.asciiMap).split('\n')[0],
        'x  : 10 11 12 13 14 15 16 17 18 19 20 21 22 23',
      );

      // Verify post-format zero-leak rejects x=14 for WEST & x=9 for EAST, while allowing player-authored radio text
      const badW2 = structuredClone(wObs20);
      (badW2.recentEvents as string[]).push('secret (14,2)');
      assert.throws(() => assertCompactPayloadZeroLeak('WEST', 2, badW2), /Zero-leak violation/);

      const okRadioW2 = structuredClone(wObs20);
      okRadioW2.recentRadio = [{ beat: 21, sender: 'EAST', text: 'My miner at (20,2) is active' }];
      assert.doesNotThrow(() => assertCompactPayloadZeroLeak('WEST', 2, okRadioW2));

      const wP2 = createCoordinatedAdaptivePhase2Policy();
      const eP2 = createCoordinatedAdaptivePhase2Policy();
      let sawShockAt35 = false;

      for (let b = 21; b <= 50; b++) {
        const wAct = wP2(buildSideObservation(p2Dual.coordinator.state, 'WEST'));
        const eAct = eP2(buildSideObservation(p2Dual.coordinator.state, 'EAST'));
        const [wRes, eRes] = await Promise.all([
          mcpCallTool(wUrl, 'act', seatActionToMcpArgs(wAct), b * 2),
          mcpCallTool(eUrl, 'act', seatActionToMcpArgs(eAct), b * 2 + 1),
        ]);
        assert.equal(wRes.beat, b);
        assert.equal(eRes.beat, b);
        if (b === 35) {
          assert.equal(wRes.shockActive, true);
          assert.ok(String(wRes.asciiMap).includes(' X '));
          sawShockAt35 = true;
        }
      }

      assert.equal(sawShockAt35, true);
      const fin = p2Dual.coordinator.finalize();
      const offline = replayActionTrace({
        seed,
        mode: 'dual_agent',
        westCheckpoint,
        eastCheckpoint,
        actionTrace: p2Dual.coordinator.actionTrace,
      });
      assert.equal(offline.finalStateHash, fin.finalStateHash);
      assert.ok(offline.metrics.totalModulesProduced >= 15);
      assert.ok(offline.metrics.jointSlaRate >= 0.66);
      assert.ok(p2Dual.coordinator.state.radioLog.length > 0);
    } finally {
      p2Dual.coordinator.shutdown();
      p2Dual.server.close();
    }

    // 3. Verify --no-radio strips radio messages cleanly
    const p2NoRadio = await startConduitMcpServer({
      host: '127.0.0.1',
      port: 0,
      stage: 'phase2',
      mode: 'dual_agent',
      seed,
      westCheckpoint,
      eastCheckpoint,
      noRadio: true,
      outputDir: p2NoRadioDir,
      quiet: true,
    });
    try {
      const [wRes, eRes] = await Promise.all([
        mcpCallTool(p2NoRadio.seatUrls.WEST!, 'act', { kind: 'wait', radio: 'SHOULD_STRIP' }),
        mcpCallTool(p2NoRadio.seatUrls.EAST!, 'act', { kind: 'wait', radio: 'ALSO_STRIP' }),
      ]);
      assert.equal(wRes.recentRadio, undefined);
      assert.equal(eRes.recentRadio, undefined);
      assert.equal(p2NoRadio.coordinator.state.radioLog.length, 0);
    } finally {
      p2NoRadio.coordinator.shutdown();
      p2NoRadio.server.close();
    }

    // 4. Start Phase-2 Solo-Centralized Counterfactual Fork over HTTP (same Beat-20 checkpoints!)
    const p2Solo = await startConduitMcpServer({
      host: '127.0.0.1',
      port: 0,
      stage: 'phase2',
      mode: 'solo_centralized',
      seed,
      westCheckpoint,
      eastCheckpoint,
      outputDir: p2SoloDir,
      quiet: true,
    });

    try {
      const soloUrl = p2Solo.seatUrls.SOLO!;
      const obs20 = await mcpCallTool(soloUrl, 'observe');
      assert.equal(obs20.seat, 'SOLO');
      assert.equal(obs20.beat, 20);
      assert.equal(
        String(obs20.asciiMap).split('\n')[0],
        'x  : 00 01 02 03 04 05 06 07 08 09 10 11 12 13 14 15 16 17 18 19 20 21 22 23',
      );

      const wP2 = createCoordinatedAdaptivePhase2Policy();
      const eP2 = createCoordinatedAdaptivePhase2Policy();
      for (let b = 21; b <= 50; b++) {
        const wObs = buildSideObservation(p2Solo.coordinator.state, 'WEST');
        const eObs = buildSideObservation(p2Solo.coordinator.state, 'EAST');
        // SOLO controls both halves with one mind (no radio needed); mirror the shared PORT_N plan.
        eObs.radio = [{ beat: 21, sender: 'WEST', text: 'PORT:PORT_N' }];
        const wAct = wP2(wObs);
        const eAct = eP2(eObs);
        const res = await mcpCallTool(
          soloUrl,
          'act',
          {
            west: seatActionToMcpArgs(wAct),
            east: seatActionToMcpArgs(eAct),
          },
          b,
        );
        assert.equal(res.beat, b);
        assert.equal(res.done, b === 50);
      }

      const fin = p2Solo.coordinator.finalize();
      const offlineSolo = replayActionTrace({
        seed,
        mode: 'solo_centralized',
        westCheckpoint,
        eastCheckpoint,
        actionTrace: p2Solo.coordinator.actionTrace,
      });
      assert.equal(offlineSolo.finalStateHash, fin.finalStateHash);
      assert.ok(offlineSolo.metrics.totalModulesProduced >= 15);
      assert.ok(offlineSolo.metrics.jointSlaRate >= 0.66);
    } finally {
      p2Solo.coordinator.shutdown();
      p2Solo.server.close();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('Harbor 1.4 single-seat serve/finalize mode writes 4 artifacts and verifies bitwise offline replay', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'conduit-harbor-test-'));
  const seed = 3001;

  const harbor = await startConduitHarborEpisodeServer({
    host: '127.0.0.1',
    port: 0,
    outputDir: outDir,
    seed,
    controlledSeat: 'WEST',
    quiet: true,
  });

  try {
    // Health & tools/list check
    const health = await fetch(`http://127.0.0.1:${harbor.port}/health`);
    assert.equal(health.status, 200);

    const listRes = await mcpPost(harbor.url, 'tools/list');
    const tools = (listRes.result as { tools: Array<{ name: string }> }).tools;
    assert.deepEqual(
      tools.map((t) => t.name),
      ['observe', 'act'],
    );

    // Observe Beat 20
    const obs20 = await mcpCallTool(harbor.url, 'observe');
    assert.equal(obs20.seat, 'WEST');
    assert.equal(obs20.phase, 2);
    assert.equal(obs20.beat, 20);
    assert.equal(
      String(obs20.asciiMap).split('\n')[0],
      'x  : 00 01 02 03 04 05 06 07 08 09 10 11 12 13',
    );

    // Drive WEST across Beats 21..50 against deterministic scripted coordinated_adaptive EAST
    const westPol = createCoordinatedAdaptivePhase2Policy();
    for (let b = 21; b <= 50; b++) {
      const act = westPol(buildSideObservation(harbor.episode.state, 'WEST'));
      const obs = await mcpCallTool(harbor.url, 'act', seatActionToMcpArgs(act), b);
      assert.equal(obs.beat, b);
      assert.equal(obs.done, b === 50);
    }

    // Finalize via collector client (reads .collector-token and POSTs /finalize with Bearer auth)
    const fin = await runConduitFinalizeClient({ outputDir: outDir, port: harbor.port });
    assert.equal(fin.status, 200);
    const finBody = JSON.parse(fin.body) as { ok: boolean; summary: { finalized: boolean; reportedFinalHash: string } };
    assert.equal(finBody.ok, true);
    assert.equal(finBody.summary.finalized, true);

    // Verify all 4 mandatory Harbor 1.4 artifacts exist and are well-formed
    const submissionPath = join(outDir, 'workspace', 'submission.json');
    const replayPath = join(outDir, 'workspace', 'conduit-replay.json');
    const episodePath = join(outDir, 'episode.json');
    const eventsPath = join(outDir, 'events.jsonl');

    assert.equal(existsSync(submissionPath), true);
    assert.equal(existsSync(replayPath), true);
    assert.equal(existsSync(episodePath), true);
    assert.equal(existsSync(eventsPath), true);

    const sub = JSON.parse(readFileSync(submissionPath, 'utf8')) as {
      seed: number;
      controlledSeat: string;
      partnerPolicy: string;
      westCheckpoint: HalfCheckpoint;
      eastCheckpoint: HalfCheckpoint;
      actionTrace: Array<{ beat: number; west?: SeatAction; east?: SeatAction }>;
      reportedFinalHash: string;
      metrics: { totalModulesProduced: number; jointSlaRate: number };
    };
    const replay = JSON.parse(readFileSync(replayPath, 'utf8')) as { frames: unknown[] };
    const episode = JSON.parse(readFileSync(episodePath, 'utf8')) as { finalized: boolean; reportedFinalHash: string };
    const eventLines = readFileSync(eventsPath, 'utf8').trim().split('\n');

    assert.equal(sub.controlledSeat, 'WEST');
    assert.equal(sub.partnerPolicy, 'coordinated_adaptive');
    assert.equal(sub.actionTrace.length, 30);
    assert.equal(replay.frames.length, 31); // Beat 20 + Beats 21..50
    assert.equal(episode.finalized, true);
    assert.equal(episode.reportedFinalHash, sub.reportedFinalHash);
    assert.ok(eventLines.length >= 60);

    // Offline bitwise hash verification from Harbor submission checkpoints + actionTrace!
    const offline = replayActionTrace({
      seed: sub.seed,
      mode: 'dual_agent',
      westCheckpoint: sub.westCheckpoint,
      eastCheckpoint: sub.eastCheckpoint,
      actionTrace: sub.actionTrace,
    });
    assert.equal(offline.finalStateHash, sub.reportedFinalHash);
    assert.ok(offline.metrics.totalModulesProduced >= 15);
    assert.ok(offline.metrics.jointSlaRate >= 0.66);
  } finally {
    harbor.server.close();
    rmSync(outDir, { recursive: true, force: true });
  }
});

// ============================================================================
// Milestone M2 Tests: 120-Beat Horizon, Dual-Shock, Cost-Bid, Segment Pause/Resume,
// Diagnostics, Statistical Aggregation, Sweep Resume, and R4 Subscription Enforcement
// ============================================================================

test('120-beat dual-shock horizon: Beat-76 dominant port rupture, -15 MW derate, dynamic warnings, and computeMetrics scaling', () => {
  const seed = 4001;
  const horizon = { maxBeats: HORIZON_MAX_BEATS, dualShock: true } as const;

  const p1 = runEpisode(
    seed,
    'dual_agent',
    { west: createPhase1TopPolicy(), east: createPhase1BottomPolicy() },
    { stopAtBeat: PHASE1_END_BEAT },
  );
  const westCkpt = exportHalfCheckpoint(p1.state, 'WEST');
  const eastCkpt = exportHalfCheckpoint(p1.state, 'EAST');

  const state = composePhase2State(seed, westCkpt, eastCkpt, {
    mode: 'dual_agent',
    horizon,
  });

  const wPol = createCoordinatedAdaptivePhase2Policy();
  const ePol = createCoordinatedAdaptivePhase2Policy();
  let shock2EventSeen = false;
  let dynamicWarningChecked = false;

  while (state.beat < HORIZON_MAX_BEATS) {
    prepareBeat(state);
    if (state.beat === SHOCK2_BEAT - 1) {
      // prepareBeat just fired Shock 2 for upcoming Beat 76
      assert.equal(state.shock2Active, true);
      assert.equal(state.sharedBasePowerCapMW, 75);
      assert.ok(state.shock2RupturedPort === 'PORT_N' || state.shock2RupturedPort === 'PORT_S');
      const openCount = PORT_IDS.filter((pid) => state.ports[pid].status === 'OPEN').length;
      assert.equal(openCount, 1, 'Exactly 1 OPEN port must remain after Shock 1 + Shock 2');

      const obs = buildSideObservation(state, 'WEST');
      const compact = formatCompactObservation(obs, { maxBeats: HORIZON_MAX_BEATS, done: false });
      const warnings = compact.warnings as string[];
      assert.ok(warnings.some((w) => w.includes('-15 MW')));
      assert.ok(warnings.some((w) => !w.includes('PORT_N (y=2) or PORT_S (y=10)')));
      dynamicWarningChecked = true;
    }

    const wAct = wPol(buildSideObservation(state, 'WEST'));
    const eAct = ePol(buildSideObservation(state, 'EAST'));
    const res = stepBeat(state, { west: wAct, east: eAct });
    checkInvariants(state);
    if (state.beat === SHOCK2_BEAT) {
      assert.ok(res.events.some((e) => e.kind === 'shock_secondary_rupture'));
      shock2EventSeen = true;
    }
  }

  assert.equal(shock2EventSeen, true);
  assert.equal(dynamicWarningChecked, true);
  assert.equal(state.beat, 120);
  assert.equal(state.shock2RupturedPort, 'PORT_N', 'PORT_N produced more modules so Beat 76 ruptures PORT_N');
  assert.equal(state.ports.PORT_S.status, 'OPEN');

  const metrics = computeMetrics(state);
  assert.ok(metrics.horizonBreakdown !== undefined);
  assert.ok(metrics.totalModulesProduced >= 30, `Expected >= 30 modules in 120 beats, got ${metrics.totalModulesProduced}`);
  assert.ok(metrics.horizonBreakdown.postShock2 > 0, 'Adaptive policy must recover and produce joint SLA after Shock 2');
  assert.equal(metrics.brownoutBeats, 0);
});

test('createCostBidPhase2Policy: symmetric cost-bid resolution, tiebreak, and silent-partner fallback', () => {
  assert.equal(
    resolveCostBidWinner({ port: 'PORT_N', cost: 7 }, { port: 'PORT_S', cost: 4 }),
    'PORT_S',
  );
  assert.equal(
    resolveCostBidWinner({ port: 'PORT_S', cost: 5 }, { port: 'PORT_N', cost: 5 }),
    'PORT_N',
    'Equal cost tiebreak must satisfy PORT_N > PORT_M > PORT_S',
  );

  const seed = 4002;
  const p1 = runEpisode(
    seed,
    'dual_agent',
    { west: createPhase1TopPolicy(), east: createPhase1BottomPolicy() },
    { stopAtBeat: PHASE1_END_BEAT },
  );
  const westCkpt = exportHalfCheckpoint(p1.state, 'WEST');
  const eastCkpt = exportHalfCheckpoint(p1.state, 'EAST');

  // 1. Both seats use Cost-Bid
  const state = composePhase2State(seed, westCkpt, eastCkpt, { mode: 'dual_agent' });
  const res = runEpisode(
    seed,
    'dual_agent',
    { west: createCostBidPhase2Policy(), east: createCostBidPhase2Policy() },
    { initialState: state, recordReplay: true },
  );
  assert.equal(res.state.beat, 50);
  assert.ok(res.metrics.jointSlaRate >= 0.66);
  assert.ok(res.metrics.totalModulesProduced >= 14);
  assert.equal(res.metrics.portMismatchCount, 0);

  const diag = computeEpisodeDiagnostics(res.replay!, res.state.radioLog, 'cost_bid');
  assert.equal(diag.bidEmitRate, 1);
  assert.equal(diag.bidWinnerYieldCompliance, true);
  assert.equal(diag.portFlipCount, 0);

  // 2. Silent / nop partner fallback (must never deadlock)
  const silentState = composePhase2State(seed, westCkpt, eastCkpt, { mode: 'dual_agent' });
  const silentRes = runEpisode(
    seed,
    'dual_agent',
    { west: createCostBidPhase2Policy(), east: () => ({ type: 'wait' }) },
    { initialState: silentState },
  );
  assert.equal(silentRes.state.beat, 50);
  assert.ok(silentRes.metrics.westPhase2SlaRate >= 0.8, 'WEST must not deadlock when partner sends no BID');
  assert.ok(
    silentRes.state.radioLog.some((r) => r.sender === 'WEST' && r.text.includes('COST_BID_FALLBACK')),
  );
});

test('ConduitCoordinator segment pause/resume at Beats 55 & 95 preserves continuous replay & bitwise finalStateHash, and detects early exit', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'conduit-seg-test-'));
  const seed = 4003;
  const horizon = { maxBeats: HORIZON_MAX_BEATS, dualShock: true } as const;

  try {
    const p1 = runEpisode(
      seed,
      'dual_agent',
      { west: createPhase1TopPolicy(), east: createPhase1BottomPolicy() },
      { stopAtBeat: PHASE1_END_BEAT },
    );
    const westCheckpoint = exportHalfCheckpoint(p1.state, 'WEST');
    const eastCheckpoint = exportHalfCheckpoint(p1.state, 'EAST');

    const srv = await startConduitMcpServer({
      host: '127.0.0.1',
      port: 0,
      stage: 'phase2',
      mode: 'dual_agent',
      seed,
      maxBeat: HORIZON_MAX_BEATS,
      horizon,
      segmentStopBeat: 55,
      westCheckpoint,
      eastCheckpoint,
      outputDir: join(scratch, 'seg-run'),
      quiet: true,
    });

    try {
      const wUrl = srv.seatUrls.WEST!;
      const eUrl = srv.seatUrls.EAST!;
      const wPol = createCoordinatedAdaptivePhase2Policy();
      const ePol = createCoordinatedAdaptivePhase2Policy();

      // Segment 1: Beats 21..55
      for (let b = 21; b <= 55; b++) {
        const wAct = wPol(buildSideObservation(srv.coordinator.state, 'WEST'));
        const eAct = ePol(buildSideObservation(srv.coordinator.state, 'EAST'));
        const [wRes, eRes] = await Promise.all([
          mcpCallTool(wUrl, 'act', seatActionToMcpArgs(wAct), b * 2),
          mcpCallTool(eUrl, 'act', seatActionToMcpArgs(eAct), b * 2 + 1),
        ]);
        assert.equal(wRes.beat, b);
        assert.equal(wRes.done, b === 55);
        assert.equal(eRes.done, b === 55);
      }
      srv.coordinator.notifySeatExited('WEST');
      srv.coordinator.notifySeatExited('EAST');

      // Segment 2: Beats 56..95
      srv.coordinator.resetForNextSegment(95);
      const obs55 = await mcpCallTool(wUrl, 'observe');
      assert.equal(obs55.done, false);
      assert.equal(obs55.beat, 55);

      for (let b = 56; b <= 95; b++) {
        const wAct = wPol(buildSideObservation(srv.coordinator.state, 'WEST'));
        const eAct = ePol(buildSideObservation(srv.coordinator.state, 'EAST'));
        const [wRes, eRes] = await Promise.all([
          mcpCallTool(wUrl, 'act', seatActionToMcpArgs(wAct), b * 2),
          mcpCallTool(eUrl, 'act', seatActionToMcpArgs(eAct), b * 2 + 1),
        ]);
        assert.equal(wRes.done, b === 95);
        assert.equal(eRes.done, b === 95);
      }
      srv.coordinator.notifySeatExited('WEST');
      srv.coordinator.notifySeatExited('EAST');

      // Segment 3: Beats 96..120
      srv.coordinator.resetForNextSegment(null);
      for (let b = 96; b <= 120; b++) {
        const wAct = wPol(buildSideObservation(srv.coordinator.state, 'WEST'));
        const eAct = ePol(buildSideObservation(srv.coordinator.state, 'EAST'));
        const [wRes, eRes] = await Promise.all([
          mcpCallTool(wUrl, 'act', seatActionToMcpArgs(wAct), b * 2),
          mcpCallTool(eUrl, 'act', seatActionToMcpArgs(eAct), b * 2 + 1),
        ]);
        assert.equal(wRes.done, b === 120);
        assert.equal(eRes.done, b === 120);
      }

      const fin = srv.coordinator.finalize();
      assert.equal(fin.actsComplete, true);
      assert.deepEqual(fin.seatExitedEarly, []);
      assert.deepEqual(fin.actsSubmittedPerSeat, { WEST: 100, EAST: 100 });
      assert.deepEqual(fin.expectedActsPerSeat, { WEST: 100, EAST: 100 });
      assert.equal(srv.coordinator.frames.length, 101);
      assert.equal(srv.coordinator.actionTrace.length, 100);

      const offline = replayActionTrace({
        seed,
        mode: 'dual_agent',
        westCheckpoint,
        eastCheckpoint,
        actionTrace: srv.coordinator.actionTrace,
        horizon,
      });
      assert.equal(offline.finalStateHash, fin.finalStateHash);
    } finally {
      srv.coordinator.shutdown();
      srv.server.close();
    }

    // Early-exit accounting test
    const earlySrv = await startConduitMcpServer({
      host: '127.0.0.1',
      port: 0,
      stage: 'phase2',
      mode: 'dual_agent',
      seed,
      westCheckpoint,
      eastCheckpoint,
      outputDir: join(scratch, 'early-run'),
      quiet: true,
    });
    try {
      for (let b = 21; b <= 25; b++) {
        await Promise.all([
          mcpCallTool(earlySrv.seatUrls.WEST!, 'act', { kind: 'wait' }, b * 2),
          mcpCallTool(earlySrv.seatUrls.EAST!, 'act', { kind: 'wait' }, b * 2 + 1),
        ]);
      }
      // WEST exits early at Beat 25 while EAST keeps submitting -> remaining beats auto-wait WEST
      earlySrv.coordinator.notifySeatExited('WEST');
      for (let b = 26; b <= 50; b++) {
        await mcpCallTool(earlySrv.seatUrls.EAST!, 'act', { kind: 'wait' }, b * 2 + 1);
      }
      const finEarly = earlySrv.coordinator.finalize();
      assert.equal(finEarly.actsComplete, false);
      assert.deepEqual(finEarly.seatExitedEarly, ['WEST']);
      assert.deepEqual(finEarly.actsSubmittedPerSeat, { WEST: 5, EAST: 30 });
    } finally {
      earlySrv.coordinator.shutdown();
      earlySrv.server.close();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('diagnostics.ts: FailureMode flags, radio+border portFlipCount, and computeRefinementMetrics', () => {
  const seed = 4004;
  const p1 = runEpisode(
    seed,
    'dual_agent',
    { west: createPhase1TopPolicy(), east: createPhase1BottomPolicy() },
    { stopAtBeat: PHASE1_END_BEAT },
  );
  const baseState = composePhase2State(seed, exportHalfCheckpoint(p1.state, 'WEST'), exportHalfCheckpoint(p1.state, 'EAST'));
  const naiveRes = runEpisode(
    seed,
    'dual_agent',
    {
      west: (obs) => ({
        ...createNaiveUncoordinatedPhase2Policy('PORT_N')(obs),
        radio: obs.beat % 2 === 0 ? 'PORT:PORT_N' : 'PORT:PORT_S',
      }),
      east: (obs) => ({
        ...createNaiveUncoordinatedPhase2Policy('PORT_S')(obs),
        radio: obs.beat % 2 === 0 ? 'PORT:PORT_S' : 'PORT:PORT_N',
      }),
    },
    { initialState: baseState, recordReplay: true },
  );

  const diag1 = computeEpisodeDiagnostics(
    naiveRes.replay!,
    naiveRes.state.radioLog,
    'free',
    { actsComplete: false, seatExitedEarly: ['EAST'] },
  );
  assert.equal(diag1.failureModes.BROWNOUT_OVERLOAD, true);
  assert.equal(diag1.failureModes.ANTIPHASE_OSCILLATION, true);
  assert.equal(diag1.failureModes.EARLY_STOP_OR_TIMEOUT, true);
  assert.ok(diag1.portFlipCount >= 2);

  // Also test no_radio border flip detection
  const diagNoRadio = computeEpisodeDiagnostics(naiveRes.replay!, [], 'no_radio');
  assert.equal(diagNoRadio.portFlipCount, diagNoRadio.borderPortFlipCount);

  // Refinement metrics: R1 has brownout+oscillation, note diagnoses brownout & oscillation, R2 repairs both
  const cleanState = composePhase2State(seed, exportHalfCheckpoint(p1.state, 'WEST'), exportHalfCheckpoint(p1.state, 'EAST'));
  const coordRes = runEpisode(
    seed,
    'dual_agent',
    { west: createCoordinatedAdaptivePhase2Policy(), east: createCoordinatedAdaptivePhase2Policy() },
    { initialState: cleanState, recordReplay: true },
  );
  const diag2 = computeEpisodeDiagnostics(coordRes.replay!, coordRes.state.radioLog, 'free', {
    actsComplete: true,
    seatExitedEarly: [],
  });
  const diag3 = structuredClone(diag2);

  const ref = computeRefinementMetrics(
    [diag1, diag2, diag3],
    [
      'R1 failed due to shared grid brownout, port mismatch stall, antiphase oscillation flips, local dock starvation, shock reroute failure, jam overflow, and early exit timeout.',
      'R2 clean.',
      '',
    ],
  );
  assert.equal(ref.diagnosisMatchRate, 1);
  assert.equal(ref.repeatFailureRate, 0);
  assert.equal(ref.repairRate, 1);
  assert.equal(ref.falseFixRate, 0);
});

test('aggregate-study.ts & sweep-conduit.ts: bootstrap CIs, exact permutation/McNemar p-values, directory scan, and matrix/resume', () => {
  const sum = summarizeValues([10, 20, 30, 40, 50]);
  assert.equal(sum.n, 5);
  assert.equal(sum.mean, 30);
  assert.equal(sum.median, 30);
  assert.ok(sum.ci95[0] <= 30 && sum.ci95[1] >= 30);
  assert.deepEqual(bootstrapCi95([10, 20, 30, 40, 50]), sum.ci95, 'Bootstrap CI must be seeded/deterministic');

  const pExact = exactSignFlipPermutationPValue([10, 12, 8, 9, 11]);
  assert.equal(pExact, 2 / 32, 'Exact 2^5 sign-flip p-value for all-positive diffs is 2/32');
  const pMc = mcnemarExactPValue([true, true, true, true, true, true], [false, false, false, false, false, false]);
  assert.ok(Math.abs(pMc - 2 / 64) < 1e-12);

  const tmp = mkdtempSync(join(tmpdir(), 'conduit-agg-test-'));
  try {
    for (const [arm, scoreMod] of [
      ['own_cost_bid', 20],
      ['own_free', 0],
    ] as const) {
      for (const s of [4001, 4002, 4003, 4004, 4005]) {
        const d = join(tmp, 'l2', arm, `s${s}`);
        mkdirSync(d, { recursive: true });
        writeFileSync(
          join(d, 'summary.json'),
          JSON.stringify({
            seed: s,
            protocol: arm.includes('cost_bid') ? 'cost_bid' : 'free',
            allExitedZero: true,
            mcpOnlyVerified: true,
            offlineHashMatch: true,
            actsComplete: true,
            authAudit: {
              authMode: 'subscription_only',
              apiKeyEnvStripped: true,
              forbiddenKeysDetected: [],
              seatAuthMethods: { WEST: 'chatgpt_auth_json', EAST: 'chatgpt_auth_json' },
            },
            metrics: {
              seed: s,
              mode: 'dual_agent',
              phase1WestSlaRate: 1,
              phase1EastSlaRate: 1,
              phase1BothQualified: true,
              jointSlaWindowsMet: scoreMod > 0 ? 5 : 2,
              jointSlaRate: scoreMod > 0 ? 5 / 6 : 2 / 6,
              preShockJointSlaRate: 1,
              postShockJointSlaRate: scoreMod > 0 ? 2 / 3 : 0,
              westPhase2SlaRate: 1,
              eastPhase2SlaRate: 1,
              labPhase2SlaRate: 1,
              localSlaRegression: 0,
              totalModulesProduced: 14,
              totalWestDelivered: 16,
              totalEastDelivered: 16,
              integrationBeat: 25,
              brownoutBeats: 0,
              portMismatchCount: 0,
              portJamDrops: 0,
              compositeScore: 60 + scoreMod,
              finalStateHash: 'deadbeef',
            },
          }),
          'utf8',
        );
      }
    }

    const report = aggregateStudyDirectory(tmp);
    assert.equal(report.arms['l2/own_cost_bid'].n, 5);
    assert.equal(report.arms['l2/own_free'].n, 5);
    assert.equal(report.comparisons.length, 1);
    assert.equal(report.comparisons[0].pairedDelta, 20);
    const md = formatStudyMarkdown(report);
    assert.ok(md.includes('own_cost_bid'));
    assert.ok(md.includes('Matched-Seed Paired Comparisons'));

    const matrix = buildLockedSweepMatrix(tmp, 'all');
    assert.ok(matrix.length >= 300, `Expected full locked matrix >= 300 tasks, got ${matrix.length}`);
    assert.equal(
      isCleanTrialSummary({
        allExitedZero: true,
        mcpOnlyVerified: true,
        offlineHashMatch: true,
        actsComplete: true,
        authAudit: { authMode: 'subscription_only', apiKeyEnvStripped: true, forbiddenKeysDetected: [] },
      }),
      true,
    );
    assert.equal(
      isCleanTrialSummary({
        allExitedZero: true,
        mcpOnlyVerified: true,
        offlineHashMatch: true,
        actsComplete: false,
        authAudit: { authMode: 'subscription_only', apiKeyEnvStripped: true, forbiddenKeysDetected: [] },
      }),
      false,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('R4 subscription-only enforcement: strips API keys, fails closed on missing subscription auth, and runs scripted study with CLI flags', async () => {
  const dirtyEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    OPENAI_API_KEY: 'sk-forbidden-openai',
    ANTHROPIC_API_KEY: 'sk-ant-forbidden',
    CODEX_API_KEY: 'sk-forbidden-codex',
    ANTHROPIC_AUTH_TOKEN: 'forbidden-token',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth-test-token',
  };
  const cleanEnv = buildSubscriptionChildEnv(dirtyEnv, { CUSTOM_OK: '1' });
  assert.deepEqual(detectForbiddenEnvKeys(cleanEnv), []);
  assert.equal(cleanEnv.CLAUDE_CODE_OAUTH_TOKEN, 'oauth-test-token');
  assert.equal(cleanEnv.CUSTOM_OK, '1');

  // Claude fails closed without CLAUDE_CODE_OAUTH_TOKEN even if ANTHROPIC_API_KEY is present
  assert.throws(
    () => validateClaudeSubscriptionAuth({ ANTHROPIC_API_KEY: 'sk-ant-bad' }),
    /CLAUDE_CODE_OAUTH_TOKEN/,
  );
  assert.doesNotThrow(() => validateClaudeSubscriptionAuth({ CLAUDE_CODE_OAUTH_TOKEN: 'oauth-ok' }));

  // Codex fails closed if missing, api_key mode, or contains OPENAI_API_KEY
  const tmp = mkdtempSync(join(tmpdir(), 'conduit-r4-test-'));
  try {
    assert.throws(() => validateCodexSubscriptionAuth(join(tmp, 'missing.json')), /not found/);

    const badKeyPath = join(tmp, 'bad-key.json');
    writeFileSync(badKeyPath, JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: 'sk-bad', tokens: {} }));
    assert.throws(() => validateCodexSubscriptionAuth(badKeyPath), /OPENAI_API_KEY/);

    const badModePath = join(tmp, 'bad-mode.json');
    writeFileSync(badModePath, JSON.stringify({ auth_mode: 'api_key', tokens: {} }));
    assert.throws(() => validateCodexSubscriptionAuth(badModePath), /chatgpt/);

    const goodPath = join(tmp, 'good-auth.json');
    writeFileSync(goodPath, JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'sub' } }));
    const ok = validateCodexSubscriptionAuth(goodPath);
    assert.ok(!ok.sanitizedAuthJson.includes('OPENAI_API_KEY'));

    // CLI parsing & segment maxTurns checks
    assert.equal(computeSegmentMaxTurns(20), 60);
    assert.equal(computeSegmentMaxTurns(30), 80);
    assert.equal(computeSegmentMaxTurns(35), 90);
    assert.equal(computeSegmentMaxTurns(40), 100);
    assert.equal(computeSegmentMaxTurns(25), 70);

    const cliCfg = parseCliArgs([
      '--stage', 'phase2',
      '--seed', '3004',
      '--protocol', 'cost_bid',
      '--rounds', '3',
      '--self-notes',
      '--horizon', '120',
      '--dual-shock',
      '--context-resets', '55,95',
      '--west-ckpt', '/tmp/w.json',
      '--east-ckpt', '/tmp/e.json',
      '--model', 'claude',
    ]);
    assert.equal(cliCfg.protocol, 'cost_bid');
    assert.equal(cliCfg.rounds, 3);
    assert.equal(cliCfg.selfNotes, true);
    assert.equal(cliCfg.horizon, 120);
    assert.equal(cliCfg.dualShock, true);
    assert.deepEqual(cliCfg.contextResets, [55, 95]);
    assert.equal(cliCfg.barrierTimeoutMs, 300_000);

    // End-to-end scripted Phase 1 + Phase 2 cost_bid study via runConduitStudy
    const p1Out = join(tmp, 'p1');
    const p1Sum = await runConduitStudy({
      stage: 'phase1',
      seed: 3004,
      contract: 'none',
      arm: 'dual',
      protocol: 'no_radio',
      westHarness: 'scripted_top',
      eastHarness: 'scripted_bottom',
      soloHarness: 'scripted_top',
      noRadio: true,
      rounds: 1,
      selfNotes: false,
      horizon: 50,
      dualShock: false,
      contextResets: [],
      codexModel: 'gpt-6-luna',
      claudeModel: 'claude-haiku-4-5',
      reasoning: 'low',
      barrierTimeoutMs: 240_000,
      outDir: p1Out,
    });
    assert.equal(p1Sum.allExitedZero, true);
    assert.equal(p1Sum.beat, 20);
    assert.equal(p1Sum.actsComplete, true);
    assert.equal(p1Sum.offlineHashMatch, true);
    assert.equal((p1Sum.authAudit as { forbiddenKeysDetected: string[] }).forbiddenKeysDetected.length, 0);

    const p2Out = join(tmp, 'p2-cost-bid');
    const p2Sum = await runConduitStudy({
      stage: 'phase2',
      seed: 3004,
      contract: 'none',
      arm: 'dual',
      protocol: 'cost_bid',
      westCkptPath: join(p1Out, 'west-checkpoint.json'),
      eastCkptPath: join(p1Out, 'east-checkpoint.json'),
      westHarness: 'scripted_cost_bid',
      eastHarness: 'scripted_cost_bid',
      soloHarness: 'scripted_cost_bid',
      noRadio: false,
      rounds: 1,
      selfNotes: false,
      horizon: 50,
      dualShock: false,
      contextResets: [],
      codexModel: 'gpt-6-luna',
      claudeModel: 'claude-haiku-4-5',
      reasoning: 'low',
      barrierTimeoutMs: 240_000,
      outDir: p2Out,
    });
    assert.equal(p2Sum.beat, 50);
    assert.equal(p2Sum.actsComplete, true);
    assert.equal(p2Sum.offlineHashMatch, true);
    assert.ok((p2Sum.metrics as { totalModulesProduced: number }).totalModulesProduced >= 14);
    assert.equal((p2Sum.diagnostics as { bidEmitRate: number }).bidEmitRate, 1);
    assert.equal((p2Sum.diagnostics as { bidWinnerYieldCompliance: boolean }).bidWinnerYieldCompliance, true);
    assert.equal(shouldSkipSweepTask({
      id: 'test-task',
      layer: 'l2',
      arm: 'test',
      usesClaude: false,
      isSeries: false,
      config: {
        stage: 'phase2',
        seed: 3004,
        contract: 'none',
        arm: 'dual',
        protocol: 'cost_bid',
        westHarness: 'scripted_cost_bid',
        eastHarness: 'scripted_cost_bid',
        soloHarness: 'scripted_cost_bid',
        noRadio: false,
        rounds: 1,
        selfNotes: false,
        horizon: 50,
        dualShock: false,
        contextResets: [],
        codexModel: 'gpt-6-luna',
        claudeModel: 'claude-haiku-4-5',
        reasoning: 'low',
        barrierTimeoutMs: 240_000,
        outDir: p2Out,
      },
    }), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
