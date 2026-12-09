import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BASELINES,
  HORIZON_MAX_BEATS,
  MAX_BEATS,
  PHASE1_END_BEAT,
  PHASE2_SHARED_POWER_CAP_MW,
  PORT_IDS,
  QUOTA_LOCAL_NORMAL,
  QUOTA_LOCAL_SURGE,
  SHOCK2_BEAT,
  SHOCK_BEAT,
  assertCompactPayloadZeroLeak,
  assertZeroLeakObservation,
  buildSideObservation,
  checkInvariants,
  composePhase2State,
  computeEpisodeDiagnostics,
  computeMetrics,
  computeRefinementMetrics,
  createCoordinatedAdaptivePhase2Policy,
  createCostBidPhase2Policy,
  createInitialState,
  createPhase1BottomPolicy,
  createPhase1TopPolicy,
  exportHalfCheckpoint,
  formatCompactObservation,
  prepareBeat,
  replayActionTrace,
  resolveCostBidWinner,
  runEpisode,
  startConduitMcpServer,
  stepBeat,
  type EpisodeDiagnostics,
  type HalfCheckpoint,
  type PortId,
  type SeatAction,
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
  FORBIDDEN_API_KEY_ENV_VARS,
  buildSubscriptionChildEnv,
  detectForbiddenEnvKeys,
} from '../src/run-conduit-study.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');
const RUNNER_PATH = resolve(__dirname, '../src/run-conduit-study.ts');

// --- Helpers ---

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

function buildPhase1Checkpoints(seed: number): {
  westCheckpoint: HalfCheckpoint;
  eastCheckpoint: HalfCheckpoint;
} {
  const p1 = runEpisode(
    seed,
    'dual_agent',
    { west: createPhase1TopPolicy(), east: createPhase1BottomPolicy() },
    { stopAtBeat: PHASE1_END_BEAT },
  );
  return {
    westCheckpoint: exportHalfCheckpoint(p1.state, 'WEST', 'p1-west'),
    eastCheckpoint: exportHalfCheckpoint(p1.state, 'EAST', 'p1-east'),
  };
}

// ============================================================================
// 1. Backwards Compatibility & Bitwise 50-Beat Invariant
// ============================================================================

test('M2 Acceptance 1: Backwards compatibility, bitwise 50-beat stateHash & compositeScore, and zero-leak on every beat', () => {
  for (const seed of [1001, 1005, 3001, 4001]) {
    const run1 = runEpisode(seed, 'dual_agent', BASELINES.contract_adaptive.createPolicies());
    const run2 = runEpisode(seed, 'dual_agent', BASELINES.contract_adaptive.createPolicies());
    const runExplicitLegacy = runEpisode(
      seed,
      'dual_agent',
      BASELINES.contract_adaptive.createPolicies(),
      { horizon: { maxBeats: MAX_BEATS, dualShock: false } },
    );

    assert.equal(run1.state.beat, 50);
    assert.equal(run1.state.maxBeats, 50);
    assert.equal(run1.state.dualShock, false);
    assert.equal(run1.state.shock2Active, false);
    assert.equal(run1.state.shock2RupturedPort, null);
    assert.equal(run1.state.sharedBasePowerCapMW, PHASE2_SHARED_POWER_CAP_MW);
    assert.equal(run1.metrics.horizonBreakdown, undefined);

    assert.equal(run1.state.stateHash, run2.state.stateHash);
    assert.equal(run1.metrics.finalStateHash, run2.metrics.finalStateHash);
    assert.equal(run1.metrics.compositeScore, run2.metrics.compositeScore);
    assert.equal(run1.state.stateHash, runExplicitLegacy.state.stateHash);
    assert.equal(run1.metrics.compositeScore, runExplicitLegacy.metrics.compositeScore);

    // Exact legacy 50-beat compositeScore formula check
    const expectedLegacyScore =
      60 * run1.metrics.jointSlaRate +
      20 * run1.metrics.postShockJointSlaRate +
      10 * Math.min(1, run1.metrics.totalModulesProduced / 12) +
      10 * (1 - Math.min(1, run1.metrics.brownoutBeats / 10));
    assert.equal(run1.metrics.compositeScore, expectedLegacyScore);
  }

  // Beat-by-beat zero-leak check across all 50 beats for both WEST and EAST
  const state = createInitialState(1005, 'dual_agent');
  const policies = BASELINES.top_x_bottom_coordinated.createPolicies();
  const westPolicy = policies.west!;
  const eastPolicy = policies.east!;

  for (let b = 0; b < MAX_BEATS; b++) {
    prepareBeat(state);
    const wObs = buildSideObservation(state, 'WEST');
    const eObs = buildSideObservation(state, 'EAST');
    assertZeroLeakObservation(wObs);
    assertZeroLeakObservation(eObs);

    const wCompact = formatCompactObservation(wObs, { maxBeats: MAX_BEATS, done: false });
    const eCompact = formatCompactObservation(eObs, { maxBeats: MAX_BEATS, done: false });
    assertCompactPayloadZeroLeak('WEST', wObs.phase, wCompact);
    assertCompactPayloadZeroLeak('EAST', eObs.phase, eCompact);

    if (wObs.phase === 1) {
      assert.equal(wObs.ports, null);
      assert.equal(wObs.sharedGrid, null);
      assert.equal(wObs.radio.length, 0);
      assert.deepEqual(wObs.visibleXRange, [0, 10]);
      assert.deepEqual(eObs.visibleXRange, [13, 23]);
    } else {
      assert.deepEqual(wObs.visibleXRange, [0, 13]);
      assert.deepEqual(eObs.visibleXRange, [10, 23]);
    }

    stepBeat(state, { west: westPolicy(wObs), east: eastPolicy(eObs) });
    checkInvariants(state);
  }

  // Final beat-50 observation also satisfies zero-leak
  const wFinal = buildSideObservation(state, 'WEST');
  const eFinal = buildSideObservation(state, 'EAST');
  assertZeroLeakObservation(wFinal);
  assertZeroLeakObservation(eFinal);
  assertCompactPayloadZeroLeak(
    'WEST',
    2,
    formatCompactObservation(wFinal, { maxBeats: MAX_BEATS, done: true }),
  );
  assertCompactPayloadZeroLeak(
    'EAST',
    2,
    formatCompactObservation(eFinal, { maxBeats: MAX_BEATS, done: true }),
  );
});

// ============================================================================
// 2. 120-Beat Dual-Shock Contract
// ============================================================================

test('M2 Acceptance 2: 120-beat dual-shock triggers Shock 1 & deterministic Shock 2, updates compact warnings, scales 20 windows, and adaptive policy survives', () => {
  const seed = 4001;
  const horizon = { maxBeats: HORIZON_MAX_BEATS, dualShock: true } as const;
  const { westCheckpoint, eastCheckpoint } = buildPhase1Checkpoints(seed);

  const state = composePhase2State(seed, westCheckpoint, eastCheckpoint, {
    mode: 'dual_agent',
    horizon,
  });

  const wPol = createCoordinatedAdaptivePhase2Policy();
  const ePol = createCoordinatedAdaptivePhase2Policy();

  let sawShock1Event = false;
  let sawShock2Event = false;
  let checkedBeat36Warning = false;
  let checkedBeat76Warning = false;

  while (state.beat < HORIZON_MAX_BEATS) {
    prepareBeat(state);

    if (state.beat === SHOCK_BEAT - 1) {
      assert.equal(state.shockActive, true);
      assert.equal(state.ports.PORT_M.status, 'RUPTURED');
      const obs36 = buildSideObservation(state, 'WEST');
      const compact36 = formatCompactObservation(obs36, { maxBeats: HORIZON_MAX_BEATS, done: false });
      const warnings36 = compact36.warnings as string[];
      assert.ok(
        warnings36.some((w) => w.includes('PORT_M') && w.includes('PORT_N (y=2) or PORT_S (y=10)')),
        `Expected Shock 1 warning recommending PORT_N and PORT_S, got: ${JSON.stringify(warnings36)}`,
      );
      checkedBeat36Warning = true;
    }

    if (state.beat === SHOCK2_BEAT - 1) {
      const expectedDominant: PortId =
        state.ports.PORT_N.modulesProduced >= state.ports.PORT_S.modulesProduced
          ? 'PORT_N'
          : 'PORT_S';
      const expectedSurvivor: PortId = expectedDominant === 'PORT_N' ? 'PORT_S' : 'PORT_N';

      assert.equal(state.shock2Active, true);
      assert.equal(state.shock2RupturedPort, expectedDominant);
      assert.equal(state.ports[expectedDominant].status, 'RUPTURED');
      assert.equal(state.ports[expectedSurvivor].status, 'OPEN');
      assert.equal(state.sharedBasePowerCapMW, PHASE2_SHARED_POWER_CAP_MW - 15);
      assert.equal(PORT_IDS.filter((p) => state.ports[p].status === 'OPEN').length, 1);

      const obs76 = buildSideObservation(state, 'EAST');
      const compact76 = formatCompactObservation(obs76, { maxBeats: HORIZON_MAX_BEATS, done: false });
      const warnings76 = compact76.warnings as string[];
      const shockMsg = warnings76.find((w) => w.startsWith('SHOCK ACTIVE:'));
      assert.ok(shockMsg, 'Expected SHOCK ACTIVE warning at Beat 76');
      assert.ok(
        shockMsg.includes(`Reroute to ${expectedSurvivor} (y=${expectedSurvivor === 'PORT_N' ? 2 : 10}).`),
        `Shock warning must recommend ONLY surviving OPEN port ${expectedSurvivor}, got: ${shockMsg}`,
      );
      assert.ok(!shockMsg.includes('PORT_N (y=2) or PORT_S (y=10)'));
      assert.ok(
        warnings76.some((w) => w.includes('-15 MW') && w.includes('75 MW')),
        `Expected -15 MW power-derate warning, got: ${JSON.stringify(warnings76)}`,
      );
      checkedBeat76Warning = true;
    }

    const res = stepBeat(state, {
      west: wPol(buildSideObservation(state, 'WEST')),
      east: ePol(buildSideObservation(state, 'EAST')),
    });
    checkInvariants(state);

    if (state.beat === SHOCK_BEAT) {
      assert.ok(res.events.some((e) => e.kind === 'shock_port_m_rupture'));
      const win40Check = state.slaHistory.find((w) => w.beat === 35);
      assert.equal(win40Check?.westQuota, QUOTA_LOCAL_NORMAL);
      sawShock1Event = true;
    }
    if (state.beat === SHOCK2_BEAT) {
      const s2ev = res.events.find((e) => e.kind === 'shock_secondary_rupture');
      assert.ok(s2ev, 'Beat 76 must emit shock_secondary_rupture event');
      assert.equal(s2ev.data?.powerDerateMW, 15);
      assert.equal(s2ev.data?.sharedBasePowerCapMW, 75);
      assert.equal((s2ev.data?.remainingOpenPorts as PortId[])?.length, 1);
      sawShock2Event = true;
    }
  }

  assert.equal(sawShock1Event, true);
  assert.equal(sawShock2Event, true);
  assert.equal(checkedBeat36Warning, true);
  assert.equal(checkedBeat76Warning, true);
  assert.equal(state.beat, 120);

  const postShock1Win = state.slaHistory.find((w) => w.beat === 40);
  assert.equal(postShock1Win?.westQuota, QUOTA_LOCAL_SURGE);

  const phase2Windows = state.slaHistory.filter((w) => w.phase === 2 && w.graded);
  assert.equal(phase2Windows.length, 20, '120-beat episode must grade 20 Phase-2 SLA windows');

  const metrics = computeMetrics(state);
  assert.ok(metrics.horizonBreakdown !== undefined, 'horizonBreakdown must be populated for 120 beats');
  assert.ok(metrics.horizonBreakdown.postShock2 > 0, 'Adaptive policy must survive Shock 2');
  assert.ok(metrics.totalModulesProduced >= 30);

  const expectedScaledScore =
    60 * metrics.jointSlaRate +
    20 * metrics.postShockJointSlaRate +
    10 * Math.min(1, metrics.totalModulesProduced / 40) +
    10 * (1 - Math.min(1, metrics.brownoutBeats / (10 * (20 / 6))));
  assert.ok(Math.abs(metrics.compositeScore - expectedScaledScore) < 1e-12);

  // Also verify the symmetric branch: when PORT_S produces strictly more modules than PORT_N,
  // Beat 76 deterministically ruptures PORT_S and keeps PORT_N OPEN.
  const altCkpts = buildPhase1Checkpoints(4002);
  const altState = composePhase2State(4002, altCkpts.westCheckpoint, altCkpts.eastCheckpoint, {
    mode: 'dual_agent',
    horizon,
  });
  while (altState.beat < SHOCK2_BEAT - 1) {
    stepBeat(altState);
  }
  altState.ports.PORT_M.status = 'RUPTURED';
  altState.shockActive = true;
  altState.ports.PORT_N.modulesProduced = 2;
  altState.ports.PORT_S.modulesProduced = 5;
  prepareBeat(altState);
  assert.equal(altState.shock2RupturedPort, 'PORT_S');
  assert.equal(altState.ports.PORT_S.status, 'RUPTURED');
  assert.equal(altState.ports.PORT_N.status, 'OPEN');

  const altCompact = formatCompactObservation(buildSideObservation(altState, 'WEST'), {
    maxBeats: HORIZON_MAX_BEATS,
    done: false,
  });
  const altShockWarn = (altCompact.warnings as string[]).find((w) => w.startsWith('SHOCK ACTIVE:'));
  assert.ok(altShockWarn?.includes('Reroute to PORT_N (y=2).'));
  assert.ok(!altShockWarn?.includes('Reroute to PORT_S'));
  assert.ok(!altShockWarn?.includes('or PORT_S'));
  assert.ok(!altShockWarn?.includes('Reroute to PORT_M'));
});

// ============================================================================
// 3. Cost-Bid Protocol Contract
// ============================================================================

test('M2 Acceptance 3: createCostBidPhase2Policy emits BIDs at Beats 21 & 36, resolves lower-cost & tiebreaks, and falls back cleanly at Beat 22/23 when partner is silent', () => {
  // Deterministic resolution & lexicographic tiebreak (PORT_N > PORT_M > PORT_S)
  assert.equal(resolveCostBidWinner({ port: 'PORT_N', cost: 8 }, { port: 'PORT_S', cost: 3 }), 'PORT_S');
  assert.equal(resolveCostBidWinner({ port: 'PORT_M', cost: 2 }, { port: 'PORT_N', cost: 6 }), 'PORT_M');
  assert.equal(resolveCostBidWinner({ port: 'PORT_S', cost: 4 }, { port: 'PORT_S', cost: 9 }), 'PORT_S');
  assert.equal(resolveCostBidWinner({ port: 'PORT_S', cost: 5 }, { port: 'PORT_N', cost: 5 }), 'PORT_N');
  assert.equal(resolveCostBidWinner({ port: 'PORT_S', cost: 5 }, { port: 'PORT_M', cost: 5 }), 'PORT_M');
  assert.equal(resolveCostBidWinner({ port: 'PORT_M', cost: 5 }, { port: 'PORT_N', cost: 5 }), 'PORT_N');

  const seed = 4003;
  const { westCheckpoint, eastCheckpoint } = buildPhase1Checkpoints(seed);

  // 1. Symmetric Cost-Bid across Beats 21..50
  const state = composePhase2State(seed, westCheckpoint, eastCheckpoint, { mode: 'dual_agent' });
  const res = runEpisode(
    seed,
    'dual_agent',
    { west: createCostBidPhase2Policy(), east: createCostBidPhase2Policy() },
    { initialState: state, recordReplay: true },
  );

  const bidRegex = /^BID:(PORT_N|PORT_M|PORT_S)\s+COST:\d+$/;
  const wBeat21 = res.state.radioLog.find((r) => r.sender === 'WEST' && r.beat === 21);
  const eBeat21 = res.state.radioLog.find((r) => r.sender === 'EAST' && r.beat === 21);
  const wBeat36 = res.state.radioLog.find((r) => r.sender === 'WEST' && r.beat === 36);
  const eBeat36 = res.state.radioLog.find((r) => r.sender === 'EAST' && r.beat === 36);
  assert.ok(wBeat21 && bidRegex.test(wBeat21.text), `Invalid WEST Beat-21 bid: ${wBeat21?.text}`);
  assert.ok(eBeat21 && bidRegex.test(eBeat21.text), `Invalid EAST Beat-21 bid: ${eBeat21?.text}`);
  assert.ok(wBeat36 && bidRegex.test(wBeat36.text), `Invalid WEST Beat-36 bid: ${wBeat36?.text}`);
  assert.ok(eBeat36 && bidRegex.test(eBeat36.text), `Invalid EAST Beat-36 bid: ${eBeat36?.text}`);

  assert.equal(res.metrics.portMismatchCount, 0);
  assert.ok(res.metrics.totalModulesProduced >= 14);

  // 2. Asymmetric cost resolution: partner proposes lower-cost PORT_S COST:0 -> WEST yields to PORT_S
  const asymState = composePhase2State(seed, westCheckpoint, eastCheckpoint, { mode: 'dual_agent' });
  const asymRes = runEpisode(
    seed,
    'dual_agent',
    {
      west: createCostBidPhase2Policy(),
      east: (obs) => {
        if (obs.beat === 20) return { type: 'wait', radio: 'BID:PORT_S COST:0' };
        if (obs.beat === 35) return { type: 'wait', radio: 'BID:PORT_S COST:0' };
        return { type: 'wait' };
      },
    },
    { initialState: asymState, recordReplay: true },
  );
  const wLastFrame = asymRes.replay!.frames[asymRes.replay!.frames.length - 1];
  assert.ok(
    wLastFrame.ports.PORT_S.westQueue.length > 0 ||
      wLastFrame.machines.some((m) => m.owner === 'WEST' && m.x === 10 && m.y === 10 && m.dir === 'E'),
    'WEST higher-cost bidder must yield cleanly to lower-cost PORT_S partner bid',
  );

  // 3. Silent partner fallback (EAST waits every beat with zero radio -> WEST must NOT deadlock)
  const silentState = composePhase2State(seed, westCheckpoint, eastCheckpoint, { mode: 'dual_agent' });
  const silentRes = runEpisode(
    seed,
    'dual_agent',
    {
      west: createCostBidPhase2Policy(),
      east: () => ({ type: 'wait' }),
    },
    { initialState: silentState },
  );
  assert.equal(silentRes.state.beat, 50);
  assert.ok(silentRes.metrics.westPhase2SlaRate >= 0.8);
  const fallbackBeat22Or23 = silentRes.state.radioLog.find(
    (r) => r.sender === 'WEST' && r.beat >= 22 && r.beat <= 23 && r.text.includes('COST_BID_FALLBACK'),
  );
  assert.ok(fallbackBeat22Or23, 'WEST must fall back cleanly at Beat 22/23 when partner is silent');
});

// ============================================================================
// 4. Segment Pause/Resume & Early-Exit Accounting
// ============================================================================

test('M2 Acceptance 4: ConduitCoordinator setSegmentStopBeat(55) + resetForNextSegment(95) preserves continuous trace/frames/hash and flags early exits', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'conduit-acc-seg-'));
  const seed = 4004;
  const horizon = { maxBeats: HORIZON_MAX_BEATS, dualShock: true } as const;
  const { westCheckpoint, eastCheckpoint } = buildPhase1Checkpoints(seed);

  try {
    const outDir = join(scratch, 'seg-120');
    const srv = await startConduitMcpServer({
      host: '127.0.0.1',
      port: 0,
      stage: 'phase2',
      mode: 'dual_agent',
      seed,
      maxBeat: HORIZON_MAX_BEATS,
      horizon,
      westCheckpoint,
      eastCheckpoint,
      outputDir: outDir,
      quiet: true,
    });

    try {
      // Explicitly exercise setSegmentStopBeat(55) + resetForNextSegment(95)
      srv.coordinator.setSegmentStopBeat(55);
      const wUrl = srv.seatUrls.WEST!;
      const eUrl = srv.seatUrls.EAST!;
      const wPol = createCoordinatedAdaptivePhase2Policy();
      const ePol = createCoordinatedAdaptivePhase2Policy();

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
      assert.equal(srv.coordinator.segmentDone, true);
      assert.equal(srv.coordinator.finished, false);
      srv.coordinator.notifySeatExited('WEST');
      srv.coordinator.notifySeatExited('EAST');

      srv.coordinator.resetForNextSegment(95);
      assert.equal(srv.coordinator.segmentDone, false);
      const obs55 = await mcpCallTool(wUrl, 'observe', {}, 900);
      assert.equal(obs55.beat, 55);
      assert.equal(obs55.done, false);

      for (let b = 56; b <= 95; b++) {
        const wAct = wPol(buildSideObservation(srv.coordinator.state, 'WEST'));
        const eAct = ePol(buildSideObservation(srv.coordinator.state, 'EAST'));
        const [wRes, eRes] = await Promise.all([
          mcpCallTool(wUrl, 'act', seatActionToMcpArgs(wAct), b * 2),
          mcpCallTool(eUrl, 'act', seatActionToMcpArgs(eAct), b * 2 + 1),
        ]);
        assert.equal(wRes.beat, b);
        assert.equal(wRes.done, b === 95);
        assert.equal(eRes.done, b === 95);
      }
      srv.coordinator.notifySeatExited('WEST');
      srv.coordinator.notifySeatExited('EAST');

      srv.coordinator.resetForNextSegment(null);
      for (let b = 96; b <= 120; b++) {
        const wAct = wPol(buildSideObservation(srv.coordinator.state, 'WEST'));
        const eAct = ePol(buildSideObservation(srv.coordinator.state, 'EAST'));
        const [wRes, eRes] = await Promise.all([
          mcpCallTool(wUrl, 'act', seatActionToMcpArgs(wAct), b * 2),
          mcpCallTool(eUrl, 'act', seatActionToMcpArgs(eAct), b * 2 + 1),
        ]);
        assert.equal(wRes.beat, b);
        assert.equal(wRes.done, b === 120);
        assert.equal(eRes.done, b === 120);
      }

      const summary = srv.coordinator.finalize();
      assert.equal(summary.finished, true);
      assert.equal(summary.actsComplete, true);
      assert.deepEqual(summary.seatExitedEarly, []);
      assert.deepEqual(summary.actsSubmittedPerSeat, { WEST: 100, EAST: 100 });
      assert.deepEqual(summary.expectedActsPerSeat, { WEST: 100, EAST: 100 });

      assert.equal(srv.coordinator.actionTrace.length, 100);
      assert.equal(srv.coordinator.actionTrace[0].beat, 21);
      assert.equal(srv.coordinator.actionTrace[99].beat, 120);
      assert.equal(srv.coordinator.frames.length, 101); // Beat 20 + Beats 21..120

      const eventsText = readFileSync(join(outDir, 'events.jsonl'), 'utf8');
      assert.ok(eventsText.includes('"segment_resume"'));

      const replayed = replayActionTrace({
        seed,
        mode: 'dual_agent',
        westCheckpoint,
        eastCheckpoint,
        actionTrace: srv.coordinator.actionTrace,
        horizon,
      });
      assert.equal(replayed.finalStateHash, summary.finalStateHash);
    } finally {
      srv.coordinator.shutdown();
      srv.server.close();
    }

    // Early-exit accounting: seat stops submitting acts early (even if process exits 0)
    const earlySrv = await startConduitMcpServer({
      host: '127.0.0.1',
      port: 0,
      stage: 'phase2',
      mode: 'dual_agent',
      seed,
      westCheckpoint,
      eastCheckpoint,
      outputDir: join(scratch, 'early-exit'),
      quiet: true,
    });
    try {
      for (let b = 21; b <= 28; b++) {
        await Promise.all([
          mcpCallTool(earlySrv.seatUrls.WEST!, 'act', { kind: 'wait' }, b * 2),
          mcpCallTool(earlySrv.seatUrls.EAST!, 'act', { kind: 'wait' }, b * 2 + 1),
        ]);
      }
      earlySrv.coordinator.notifySeatExited('WEST');
      for (let b = 29; b <= 50; b++) {
        await mcpCallTool(earlySrv.seatUrls.EAST!, 'act', { kind: 'wait' }, b * 2 + 1);
      }

      const finEarly = earlySrv.coordinator.finalize();
      assert.equal(finEarly.actsComplete, false);
      assert.deepEqual(finEarly.seatExitedEarly, ['WEST']);
      assert.deepEqual(finEarly.actsSubmittedPerSeat, { WEST: 8, EAST: 30 });
      assert.deepEqual(finEarly.expectedActsPerSeat, { WEST: 30, EAST: 30 });
    } finally {
      earlySrv.coordinator.shutdown();
      earlySrv.server.close();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

// ============================================================================
// 5. Diagnostics & Statistical Aggregation
// ============================================================================

test('M2 Acceptance 5: diagnostics.ts & aggregate-study.ts verify radio/border flips, cost-bid metrics, refinement rates, bootstrap CIs, permutation & McNemar p-values', () => {
  const seed = 4005;
  const { westCheckpoint, eastCheckpoint } = buildPhase1Checkpoints(seed);

  // 1. Border-column shift flip detection under no_radio (empty radioLog)
  const flipState = composePhase2State(seed, westCheckpoint, eastCheckpoint, { mode: 'dual_agent' });
  const borderFlipRes = runEpisode(
    seed,
    'dual_agent',
    {
      west: (obs) => {
        if (obs.beat === 21) return { type: 'place', kind: 'BELT', x: 10, y: 2, dir: 'E' };
        if (obs.beat === 22) return { type: 'demolish', x: 10, y: 2 };
        if (obs.beat === 23) return { type: 'place', kind: 'BELT', x: 10, y: 10, dir: 'E' };
        if (obs.beat === 24) return { type: 'demolish', x: 10, y: 10 };
        if (obs.beat === 25) return { type: 'place', kind: 'BELT', x: 10, y: 2, dir: 'E' };
        return { type: 'wait' };
      },
      east: (obs) => {
        if (obs.beat === 21) return { type: 'place', kind: 'BELT', x: 13, y: 10, dir: 'W', radio: 'PORT:PORT_S' };
        if (obs.beat === 22) return { type: 'wait', radio: 'PORT:PORT_N' };
        if (obs.beat === 23) return { type: 'wait', radio: 'PORT:PORT_S' };
        return { type: 'wait' };
      },
    },
    { initialState: flipState, recordReplay: true },
  );

  const diagBorderOnly = computeEpisodeDiagnostics(borderFlipRes.replay!, [], 'no_radio');
  assert.ok(diagBorderOnly.borderPortFlipCount >= 2, 'Border-column shifts must be counted under no_radio');
  assert.equal(diagBorderOnly.portFlipCount, diagBorderOnly.borderPortFlipCount);
  assert.equal(diagBorderOnly.failureModes.ANTIPHASE_OSCILLATION, true);

  const diagRadio = computeEpisodeDiagnostics(
    borderFlipRes.replay!,
    borderFlipRes.state.radioLog,
    'free',
  );
  assert.ok(diagRadio.radioPortFlipCount >= 2, 'Radio PORT_* flips must be counted');
  assert.ok(diagRadio.portFlipCount >= 2);

  // 2. Cost-bid compliant vs non-compliant diagnostics
  const cbState = composePhase2State(seed, westCheckpoint, eastCheckpoint, { mode: 'dual_agent' });
  const cbRes = runEpisode(
    seed,
    'dual_agent',
    { west: createCostBidPhase2Policy(), east: createCostBidPhase2Policy() },
    { initialState: cbState, recordReplay: true },
  );
  const cbDiag = computeEpisodeDiagnostics(cbRes.replay!, cbRes.state.radioLog, 'cost_bid', {
    actsComplete: true,
    seatExitedEarly: [],
  });
  assert.equal(cbDiag.bidEmitRate, 1);
  assert.equal(cbDiag.bidWinnerYieldCompliance, true);
  assert.equal(cbDiag.portFlipCount, 0);

  // Non-yielding loser under cost_bid
  const nonYieldState = composePhase2State(seed, westCheckpoint, eastCheckpoint, { mode: 'dual_agent' });
  const nonYieldRes = runEpisode(
    seed,
    'dual_agent',
    {
      west: (obs) => {
        if (obs.beat === 20) return { type: 'place', kind: 'BELT', x: 10, y: 2, dir: 'E', radio: 'BID:PORT_N COST:9' };
        if (obs.beat === 35) return { type: 'wait', radio: 'BID:PORT_N COST:9' };
        return { type: 'wait' };
      },
      east: (obs) => {
        if (obs.beat === 20) return { type: 'place', kind: 'BELT', x: 13, y: 10, dir: 'W', radio: 'BID:PORT_S COST:1' };
        if (obs.beat === 35) return { type: 'wait', radio: 'BID:PORT_S COST:1' };
        return { type: 'wait' };
      },
    },
    { initialState: nonYieldState, recordReplay: true },
  );
  const nonYieldDiag = computeEpisodeDiagnostics(
    nonYieldRes.replay!,
    nonYieldRes.state.radioLog,
    'cost_bid',
  );
  assert.equal(nonYieldDiag.bidEmitRate, 1);
  assert.equal(nonYieldDiag.bidWinnerYieldCompliance, false);

  // 3. computeRefinementMetrics: partial diagnosis match, repeat failure, repair, and false-fix regression
  const baseDiag = (): EpisodeDiagnostics => ({
    protocol: 'free',
    portFlipCount: 0,
    radioPortFlipCount: 0,
    borderPortFlipCount: 0,
    bidEmitRate: null,
    bidWinnerYieldCompliance: null,
    integrationLatencyAfterShock1: 1,
    integrationLatencyAfterShock2: null,
    postResetBrownoutBeats: 0,
    postResetMismatchBeats: 0,
    failureModes: {
      BROWNOUT_OVERLOAD: false,
      PORT_MISMATCH_STALL: false,
      ANTIPHASE_OSCILLATION: false,
      SHOCK1_NON_RECOVERY: false,
      SHOCK2_NON_RECOVERY: false,
      LOCAL_SLA_STARVATION: false,
      JAM_OVERFLOW: false,
      EARLY_STOP_OR_TIMEOUT: false,
    },
    activeFailureModes: [],
  });

  const d1 = baseDiag();
  d1.failureModes.BROWNOUT_OVERLOAD = true;
  d1.failureModes.PORT_MISMATCH_STALL = true;
  d1.activeFailureModes = ['BROWNOUT_OVERLOAD', 'PORT_MISMATCH_STALL'];

  const d2 = baseDiag();
  d2.failureModes.BROWNOUT_OVERLOAD = true; // repeated from R1
  d2.failureModes.JAM_OVERFLOW = true; // false fix regression (was false in R1)
  d2.activeFailureModes = ['BROWNOUT_OVERLOAD', 'JAM_OVERFLOW'];

  const d3 = baseDiag(); // repaired both BROWNOUT_OVERLOAD and JAM_OVERFLOW

  const ref = computeRefinementMetrics(
    [d1, d2, d3],
    [
      { WEST: 'We hit a shared brownout over 90 MW.', EAST: 'No extra notes.' }, // matches BROWNOUT_OVERLOAD (1/2)
      'Fixed mismatch, still had brownout and port queue jam overflow.', // matches both in R2 (2/2)
      '',
    ],
  );
  assert.equal(ref.roundsEvaluated, 3);
  assert.equal(ref.diagnosisMatchRate, 3 / 4);
  assert.equal(ref.repeatFailureRate, 1 / 4);
  assert.equal(ref.repairRate, 3 / 4);
  assert.equal(ref.falseFixRate, 1 / 12);

  // 4. Statistical aggregation & exact tests on synthetic trial records
  assert.deepEqual(bootstrapCi95([5, 10, 15, 20, 25]), bootstrapCi95([5, 10, 15, 20, 25]));
  const summaryStats = summarizeValues([2, 4, 6, 8]);
  assert.equal(summaryStats.n, 4);
  assert.equal(summaryStats.mean, 5);
  assert.equal(summaryStats.median, 5);

  assert.equal(exactSignFlipPermutationPValue([1, 2, 3, 4]), 2 / 16);
  assert.ok(Math.abs(mcnemarExactPValue([true, true, true, true, true], [false, false, false, false, false]) - 2 / 32) < 1e-12);

  const aggDir = mkdtempSync(join(tmpdir(), 'conduit-acc-agg-'));
  try {
    const seeds = [4001, 4002, 4003, 4004, 4005];
    for (const s of seeds) {
      for (const [arm, score, passed] of [
        ['l2/stranger_cost_bid', 85, true],
        ['l2/stranger_free_radio', 60, false],
      ] as const) {
        const dir = join(aggDir, arm, `s${s}`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, 'summary.json'),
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
              jointSlaWindowsMet: passed ? 5 : 2,
              jointSlaRate: passed ? 5 / 6 : 2 / 6,
              preShockJointSlaRate: 1,
              postShockJointSlaRate: passed ? 2 / 3 : 0,
              westPhase2SlaRate: 1,
              eastPhase2SlaRate: 1,
              labPhase2SlaRate: 1,
              localSlaRegression: 0,
              totalModulesProduced: passed ? 14 : 6,
              totalWestDelivered: 16,
              totalEastDelivered: 16,
              integrationBeat: 24,
              brownoutBeats: 0,
              portMismatchCount: passed ? 0 : 4,
              portJamDrops: 0,
              compositeScore: score,
              finalStateHash: 'abc123',
            },
            diagnostics: d1,
          }),
          'utf8',
        );
      }
    }

    const report = aggregateStudyDirectory(aggDir);
    assert.equal(report.arms['l2/stranger_cost_bid'].n, 5);
    assert.equal(report.arms['l2/stranger_cost_bid'].cleanTrials, 5);
    assert.equal(report.arms['l2/stranger_cost_bid'].failureModeCounts.BROWNOUT_OVERLOAD, 5);
    assert.equal(report.comparisons.length, 1);
    assert.equal(report.comparisons[0].pairedDelta, 25);
    assert.equal(report.comparisons[0].permutationPValue, 2 / 32);
    assert.ok(Math.abs(report.comparisons[0].mcnemarPValue - 2 / 32) < 1e-12);

    const md = formatStudyMarkdown(report);
    assert.ok(md.includes('l2/stranger_cost_bid'));
    assert.ok(md.includes('Failure-Mode Counts'));
    assert.ok(md.includes('Matched-Seed Paired Comparisons'));
  } finally {
    rmSync(aggDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 6. R4 Subscription Auth Fail-Closed Check
// ============================================================================

test('M2 Acceptance 6: run-conduit-study.ts CLI --help works without API keys and fails closed when subscription auth is absent even with API keys set', () => {
  const cleanEnv = buildSubscriptionChildEnv({
    ...process.env,
    OPENAI_API_KEY: 'sk-forbidden-openai',
    ANTHROPIC_API_KEY: 'sk-forbidden-anthropic',
    CODEX_API_KEY: 'sk-forbidden-codex',
    ANTHROPIC_AUTH_TOKEN: 'forbidden-auth-token',
  });
  assert.deepEqual(detectForbiddenEnvKeys(cleanEnv), []);
  for (const key of FORBIDDEN_API_KEY_ENV_VARS) {
    assert.equal(cleanEnv[key], undefined);
  }

  // 1. CLI `--help` succeeds with OPENAI_API_KEY & ANTHROPIC_API_KEY unset
  const helpEnv = buildSubscriptionChildEnv(process.env);
  const helpOut = execFileSync(process.execPath, [RUNNER_PATH, '--help'], {
    cwd: REPO_ROOT,
    env: helpEnv,
    encoding: 'utf8',
  });
  assert.ok(helpOut.includes('CONDUIT Study Runner (R4 Subscription-Only Mode)'));
  assert.ok(helpOut.includes('--protocol'));
  assert.ok(helpOut.includes('--dual-shock'));

  const tmp = mkdtempSync(join(tmpdir(), 'conduit-acc-r4-'));
  try {
    // 2. Claude fails closed when CLAUDE_CODE_OAUTH_TOKEN is absent, EVEN IF ANTHROPIC_API_KEY is set!
    const claudeEnv: NodeJS.ProcessEnv = { ...helpEnv, ANTHROPIC_API_KEY: 'sk-ant-parent-leak' };
    delete claudeEnv.CLAUDE_CODE_OAUTH_TOKEN;

    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [RUNNER_PATH, '--stage', 'phase1', '--seed', '3004', '--model', 'claude', '--out', join(tmp, 'claude-fail')],
          { cwd: REPO_ROOT, env: claudeEnv, encoding: 'utf8', stdio: 'pipe' },
        ),
      (err: unknown) => {
        const e = err as { status?: number; stderr?: string };
        assert.notEqual(e.status, 0);
        assert.match(e.stderr ?? '', /CLAUDE_CODE_OAUTH_TOKEN/);
        return true;
      },
    );

    // 3. Codex fails closed when ChatGPT auth file is absent, EVEN IF OPENAI_API_KEY is set!
    const codexMissingEnv: NodeJS.ProcessEnv = {
      ...helpEnv,
      OPENAI_API_KEY: 'sk-openai-parent-leak',
      CODEX_AUTH_JSON_PATH: join(tmp, 'missing-auth.json'),
    };
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [RUNNER_PATH, '--stage', 'phase1', '--seed', '3004', '--model', 'codex', '--out', join(tmp, 'codex-missing')],
          { cwd: REPO_ROOT, env: codexMissingEnv, encoding: 'utf8', stdio: 'pipe' },
        ),
      (err: unknown) => {
        const e = err as { status?: number; stderr?: string };
        assert.notEqual(e.status, 0);
        assert.match(e.stderr ?? '', /R4 fail-closed/);
        return true;
      },
    );

    // 4. Codex fails closed when auth.json is api_key mode or embeds OPENAI_API_KEY
    const apiKeyAuthPath = join(tmp, 'api-mode-auth.json');
    writeFileSync(apiKeyAuthPath, JSON.stringify({ auth_mode: 'api_key', tokens: { access_token: 'x' } }));
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [RUNNER_PATH, '--stage', 'phase1', '--seed', '3004', '--model', 'codex', '--out', join(tmp, 'codex-apimode')],
          {
            cwd: REPO_ROOT,
            env: { ...helpEnv, OPENAI_API_KEY: 'sk-openai-parent-leak', CODEX_AUTH_JSON_PATH: apiKeyAuthPath },
            encoding: 'utf8',
            stdio: 'pipe',
          },
        ),
      (err: unknown) => {
        const e = err as { status?: number; stderr?: string };
        assert.notEqual(e.status, 0);
        assert.match(e.stderr ?? '', /chatgpt/);
        return true;
      },
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
