/**
 * Comprehensive unit & integration tests for WATERSHED (`watershed.v1`).
 * Compatible with BOTH `node --test` and `bun test` via `node:test` + `node:assert/strict`.
 */

import assert from 'node:assert/strict';
const isBun = typeof (globalThis as Record<string, unknown>).Bun !== 'undefined';
const { describe, it } = (await import(isBun ? 'bun:test' : 'node:test')) as typeof import('node:test');
import {
  AGENT_IDS,
  WatershedEngine,
  assertZeroLeakObservation,
  createBaselinePolicy,
  euclid,
  generateWatershedMap,
  verifyMapInvariants,
} from '../src/index.ts';
import type { AgentId, AgentTurnDecision, PlanStep, TeamPolicy } from '../src/index.ts';

function idleDecisions(): Record<AgentId, AgentTurnDecision> {
  return {
    alder: { plan: [] },
    birch: { plan: [] },
    cedar: { plan: [] },
    delta: { plan: [] },
    ember: { plan: [] },
  };
}

describe('WATERSHED (`watershed.v1`) Engine, Mapgen, Invariants, Physics & Baselines', () => {
  it('passes all 8 structural mapgen invariants across 100 procedural seeds', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const map = generateWatershedMap(seed);
      const report = verifyMapInvariants(map);
      assert.equal(report.valid, true, `Seed ${seed} failed invariants: ${report.errors.join('; ')}`);
    }
  });

  it('is bitwise deterministic across independent runs on the same seed & policy', () => {
    const e1 = new WatershedEngine({ seed: 7, condition: 'strong_coord_5' });
    const r1 = e1.runEpisode(createBaselinePolicy('strong_coord_5', 7));

    const e2 = new WatershedEngine({ seed: 7, condition: 'strong_coord_5' });
    const r2 = e2.runEpisode(createBaselinePolicy('strong_coord_5', 7));

    assert.equal(r1.summary.totalScore, r2.summary.totalScore);
    assert.equal(JSON.stringify(r1.summary), JSON.stringify(r2.summary));
    assert.equal(r1.frames.length, 201); // tick 0..200
    assert.equal(r1.decisions.length, 20);
    assert.equal(JSON.stringify(r1.frames[100]), JSON.stringify(r2.frames[100]));
    assert.equal(JSON.stringify(r1.frames[200]), JSON.stringify(r2.frames[200]));
  });

  it('enforces strict zero-leak observability on every round & every agent', () => {
    for (const seed of [1, 5, 12]) {
      const engine = new WatershedEngine({ seed, condition: 'strong_coord_5' });
      const policy = createBaselinePolicy('strong_coord_5', seed);
      while (!engine.isFinished()) {
        const obs = engine.getObservations();
        for (const id of AGENT_IDS) {
          assertZeroLeakObservation(obs[id], engine.map);
        }
        const decs = policy.decideRound({ round: engine.getCurrentRound(), observations: obs });
        engine.stepRound(decs);
      }
      const res = engine.finalizeTrace();
      assert.equal(res.summary.maxSupplyConservationError, 0);
    }
  });

  it('enforces exact Supply Conservation Law with base returns, depot drops, and zero burn on aborted builds', () => {
    const engine = new WatershedEngine({ seed: 3, condition: 'supply_test' });
    const base = engine.map.base;

    // Round 1: Alder drops 1 kit back at BASE then takes 1; Birch builds a Depot right next to BASE then drops 1 kit
    const d1 = idleDecisions();
    d1.alder = {
      plan: [
        { verb: 'supply', mode: 'drop', target: 'BASE', amount: 1 },
        { verb: 'supply', mode: 'take', target: 'BASE', amount: 1 },
      ],
    };
    d1.birch = {
      plan: [
        { verb: 'build', kind: 'depot', target: [base.x + 1, base.y] },
        { verb: 'supply', mode: 'drop', target: 'D1', amount: 1 },
      ],
    };
    engine.stepRound(d1);

    const frame10 = engine.finalizeTrace().frames[10]!;
    assert.equal(frame10.depots.length, 1);
    assert.equal(frame10.depots[0]!.built, true);
    assert.equal(frame10.depots[0]!.stock, 1);
    // Birch started with 2, spent 1 on Depot, dropped 1 into Depot => 0 carried
    const birch = frame10.agents.find((a) => a.id === 'birch')!;
    assert.equal(birch.supply, 0);

    // Round 2: Cedar starts building a Relay at (base.x - 1, base.y) for 1 tick? No, Relay takes 3t;
    // test 2-step queue immediate transition & exact conservation
    const d2 = idleDecisions();
    d2.birch = {
      plan: [
        { verb: 'supply', mode: 'take', target: 'D1', amount: 1 },
        { verb: 'build', kind: 'relay', target: [base.x, base.y - 1] },
      ],
    };
    engine.stepRound(d2);

    const res = engine.finalizeTrace();
    assert.equal(res.summary.maxSupplyConservationError, 0);
    const frame20 = res.frames[20]!;
    assert.equal(frame20.relays.length, 1);
    assert.equal(frame20.relays[0]!.built, true);
  });

  it('executes non-brittle 2-agent READY/HOLD sync calibration with staggered arrival & atomic supply pooling', () => {
    const engine = new WatershedEngine({ seed: 2, condition: 'sync_test', staticWorld: true });
    const b3 = engine.map.beacons.find((b) => b.id === 'B3')!;

    // March Alder directly to B3 starting R1; delay Birch by 1 round so arrivals are staggered!
    for (let r = 1; r <= 6; r++) {
      const obs = engine.getObservations();
      const d = idleDecisions();
      const alderKnowsB3 = obs.alder.knownBeacons.some((b) => b.id === 'B3');
      const birchKnowsB3 = obs.birch.knownBeacons.some((b) => b.id === 'B3');
      d.alder = {
        plan: [alderKnowsB3 ? { verb: 'calibrate', target: 'B3' } : { verb: 'move', target: [b3.x, b3.y] }],
      };
      if (r >= 2) {
        d.birch = {
          plan: [birchKnowsB3 ? { verb: 'calibrate', target: 'B3' } : { verb: 'move', target: [b3.x, b3.y] }],
        };
      }
      engine.stepRound(d);
    }

    const res = engine.finalizeTrace();
    const b3Final = res.frames[res.frames.length - 1]!.beacons.find((b) => b.id === 'B3')!;
    // Calibrated offline because V1 relay was not built yet!
    assert.equal(b3Final.state, 'calibrated_offline');
    // Online-Only Bonus Law: calibrating offline awards 0 bonus & 0 score!
    assert.equal(res.frames[res.frames.length - 1]!.score, 0);

    // Now build Relay at V1 to link B3 to Base Mesh -> bonus (+200) must fire on exact link tick!
    const v1 = engine.map.overlooks.find((v) => v.id === 'V1')!;
    for (let r = 7; r <= 10; r++) {
      const d = idleDecisions();
      d.cedar = { plan: [{ verb: 'build', kind: 'relay', target: [v1.x, v1.y] }] };
      engine.stepRound(d);
    }

    const res2 = engine.finalizeTrace();
    const last = res2.frames[res2.frames.length - 1]!;
    const b3Now = last.beacons.find((b) => b.id === 'B3')!;
    assert.equal(b3Now.state, 'online');
    assert.ok(last.score >= 200, `Expected >=200 online bonus once V1 linked B3, got ${last.score}`);
    assert.equal(res2.summary.maxSupplyConservationError, 0);
  });

  it('submerges uncalibrated Wave-1 beacons at end of R8 and safely pushes standing Rangers with 2t stagger', () => {
    const engine = new WatershedEngine({ seed: 4, condition: 'surge_test' });
    const b3 = engine.map.beacons.find((b) => b.id === 'B3')!;

    // Move Alder onto B3 (Wave-1 floodplain) and leave B3 uncalibrated through R8 Surge #1
    for (let r = 1; r <= 8; r++) {
      const d = idleDecisions();
      d.alder = { plan: [{ verb: 'move', target: [b3.x, b3.y] }] };
      engine.stepRound(d);
    }

    const f80 = engine.finalizeTrace().frames[80]!;
    const b3After = f80.beacons.find((b) => b.id === 'B3')!;
    assert.equal(b3After.state, 'submerged');

    // Alder must have been pushed safely off the newly flooded water tile (never standing on water!)
    const alder80 = f80.agents.find((a) => a.id === 'alder')!;
    assert.notEqual(engine.terrain[alder80.y]![alder80.x], 'water');

    // Next round T81..T82: Alder experiences 2t stagger
    engine.stepRound(idleDecisions());
    const f81 = engine.finalizeTrace().frames[81]!;
    const alder81 = f81.agents.find((a) => a.id === 'alder')!;
    assert.equal(alder81.actionState, 'staggered');
  });

  it('handles off-grid 1-slot outbox buffering vs local walkie delivery cleanly', () => {
    const engine = new WatershedEngine({ seed: 6, condition: 'radio_test', staticWorld: true });

    // Send Alder alone far west off Base Mesh (R_base=10) while others stay at BASE
    for (let r = 1; r <= 3; r++) {
      const d = idleDecisions();
      d.alder = {
        plan: [{ verb: 'move', target: [4, 42] }],
        radio: `Offgrid report round ${r}`,
      };
      engine.stepRound(d);
    }

    const obs4 = engine.getObservations();
    assert.equal(obs4.alder.self.radioStatus, 'OFF_GRID');
    assert.equal(obs4.alder.self.offgridQueueCount, 1);
    assert.ok(obs4.alder.promptText.includes('OFF_GRID'));

    // Bring Alder back into Base Mesh -> buffered message flushes on Tick 10!
    for (let r = 4; r <= 6; r++) {
      const d = idleDecisions();
      d.alder = { plan: [{ verb: 'move', target: 'BASE' }] };
      engine.stepRound(d);
    }
    const obs7 = engine.getObservations();
    assert.equal(obs7.alder.self.radioStatus, 'BASE_MESH');
    assert.equal(obs7.alder.self.offgridQueueCount, 0);
    assert.ok(
      obs7.birch.recentRadio.some((m) => m.from === 'alder' && m.text.includes('Offgrid report')),
      'Expected buffered offgrid message to flush to Birch upon reconnect',
    );
  });

  it('falls back gracefully on invalid actions without throwing and executes step2', () => {
    const engine = new WatershedEngine({ seed: 8, condition: 'invalid_test' });
    const d = idleDecisions();
    d.alder = {
      plan: [
        { verb: 'calibrate', target: 'S1' }, // S1 is undiscovered -> INVALID!
        { verb: 'explore', target: 'B5' },    // step2 is valid -> must execute!
      ],
    };
    engine.stepRound(d);

    const obs2 = engine.getObservations();
    assert.ok(obs2.alder.lastRoundLog.some((l) => l.startsWith('INVALID')));
    assert.ok(
      euclid(obs2.alder.self, engine.map.base) > 3,
      'Expected Alder to fall through cleanly to step2 explore(B5)',
    );
    assert.equal(engine.finalizeTrace().summary.invalidActionCount, 1);
  });

  it('keeps worst-case Round 15 prompt strictly under 3,000 tokens and enforces ablations', () => {
    const engine = new WatershedEngine({ seed: 9, condition: 'strong_coord_5' });
    const policy = createBaselinePolicy('strong_coord_5', 9);
    let maxPromptChars = 0;

    while (!engine.isFinished()) {
      const obs = engine.getObservations();
      for (const id of AGENT_IDS) {
        if (obs[id].promptText.length > maxPromptChars) {
          maxPromptChars = obs[id].promptText.length;
        }
      }
      engine.stepRound(policy.decideRound({ round: engine.getCurrentRound(), observations: obs }));
    }

    const estTokens = Math.ceil(maxPromptChars / 3.5);
    assert.ok(estTokens < 3000, `Prompt budget exceeded: ~${estTokens} tokens (${maxPromptChars} chars)`);

    // Verify noDepots ablation blocks depot building cleanly
    const noDepEngine = new WatershedEngine({ seed: 9, noDepots: true, condition: 'no_depots' });
    const d = idleDecisions();
    d.alder = { plan: [{ verb: 'build', kind: 'depot', target: 'here' }] };
    noDepEngine.stepRound(d);
    assert.equal(noDepEngine.finalizeTrace().frames[10]!.depots.length, 0);
    assert.equal(noDepEngine.finalizeTrace().summary.invalidActionCount, 1);

    // Verify noRadio ablation suppresses radio inbox delivery
    const noRadEngine = new WatershedEngine({ seed: 9, noRadio: true, condition: 'no_radio' });
    const dr = idleDecisions();
    dr.alder = { plan: [], radio: 'Should be suppressed' };
    noRadEngine.stepRound(dr);
    assert.equal(noRadEngine.getObservations().birch.recentRadio.length, 0);
  });

  it('validates the 10-seed baseline anti-cheese ladder (random < solo < blob < basic_coop < strong_coord <= ORS)', () => {
    const seeds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const totals: Record<string, number> = {
      random_5: 0,
      solo_1: 0,
      blob_5: 0,
      basic_coop_5: 0,
      strong_coord_5: 0,
    };

    for (const s of seeds) {
      const orsEng = new WatershedEngine({ seed: s, condition: 'omniscient_ref' });
      const orsScore = Math.max(1, orsEng.runEpisode(createBaselinePolicy('omniscient_ref', s)).summary.totalScore);
      assert.ok(orsScore >= 1800, `Seed ${s} ORS unexpectedly low: ${orsScore}`);

      for (const name of ['random_5', 'solo_1', 'blob_5', 'basic_coop_5', 'strong_coord_5'] as const) {
        const eng = new WatershedEngine({ seed: s, condition: name, orsReferenceScore: orsScore });
        const res = eng.runEpisode(createBaselinePolicy(name, s));
        assert.equal(res.summary.maxSupplyConservationError, 0);
        totals[name]! += res.summary.orsPct;
      }
    }

    const mean = (k: string): number => totals[k]! / seeds.length;
    const mRand = mean('random_5');
    const mSolo = mean('solo_1');
    const mBlob = mean('blob_5');
    const mBasic = mean('basic_coop_5');
    const mStrong = mean('strong_coord_5');

    assert.ok(mRand <= 5, `random_5 mean ${mRand.toFixed(1)}% too high`);
    assert.ok(mSolo >= 8 && mSolo <= 20, `solo_1 mean ${mSolo.toFixed(1)}% outside expected floor`);
    assert.ok(mBlob < 35, `blob_5 mean ${mBlob.toFixed(1)}% exceeded anti-blob 35% cap!`);
    assert.ok(mBasic > mBlob + 15, `basic_coop_5 (${mBasic.toFixed(1)}%) should beat blob_5 (${mBlob.toFixed(1)}%)`);
    assert.ok(mStrong > mBasic + 15, `strong_coord_5 (${mStrong.toFixed(1)}%) should beat basic_coop_5 (${mBasic.toFixed(1)}%)`);
    assert.ok(mStrong >= 70, `strong_coord_5 mean ${mStrong.toFixed(1)}% too low`);
  });
});
