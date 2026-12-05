import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  KITS,
  MAP_FAMILIES,
  compileTeamBot,
  runMatch,
  screenBotCode,
} from '../../ctf-engine/src/index.ts';
import {
  BASELINES,
  BASELINE_BY_ID,
  BASELINE_IDS,
} from '../src/baselines.ts';
import { runCheckMode, runMatchBatch } from '../src/match-batch.ts';

describe('6-Rung Scripted Opponent Ladder (baselines.ts)', () => {
  it('exports all 6 calibrated baselines with valid 6-kit drafts and clean sandbox screening', () => {
    assert.deepEqual(BASELINE_IDS, [
      'random_walk',
      'rush_runners',
      'fortress_turtle',
      'engineer_bridge',
      'relay_pass',
      'adaptive_tactician',
    ]);
    assert.equal(BASELINES.length, 6);

    for (const b of BASELINES) {
      assert.equal(b.kits.length, 6, `${b.id} must draft exactly 6 kits`);
      for (const k of b.kits) {
        assert.ok(k in KITS, `${b.id} contains unknown kit ${k}`);
      }
      const scr = screenBotCode(b.code);
      assert.equal(scr.allowed, true, `${b.id} failed static screen: ${scr.reason}`);

      const compiled = compileTeamBot(b.code);
      try {
        assert.equal(compiled.ok, true, `${b.id} failed compile: ${compiled.error}`);
        assert.equal(compiled.securityViolation, false);
      } finally {
        compiled.dispose();
      }
    }
  });

  it('runs every baseline across all 3 map families with 0 faults and 0 illegal commands', () => {
    const opp = BASELINE_BY_ID.rush_runners;
    for (let i = 0; i < BASELINES.length; i++) {
      const b = BASELINES[i]!;
      const family = MAP_FAMILIES[i % MAP_FAMILIES.length]!;
      const bBot = compileTeamBot(b.code, { timeoutMs: 100 });
      const oBot = compileTeamBot(opp.code, { timeoutMs: 100 });
      try {
        const rec = runMatch(
          300 + i,
          { family, kits: [b.kits, opp.kits] },
          bBot,
          oBot,
          { recordFrames: false, sandboxOptions: { timeoutMs: 100 } }
        );
        assert.equal(rec.telemetry.faults[0], 0, `${b.id} had faults on ${family}`);
        assert.equal(rec.telemetry.illegalCommands[0], 0, `${b.id} had illegal commands on ${family}`);
        assert.equal(rec.telemetry.faults[1], 0, `opponent had faults vs ${b.id} on ${family}`);
      } finally {
        bBot.dispose();
        oBot.dispose();
      }
    }
  });

  it('achieves distinct, authentic verb utilization across all tactical rungs', () => {
    const batch = runMatchBatch({
      sandboxOptions: { timeoutMs: 100 },
      matches: [
        // rush_runners vs random_walk: pure captures, zero gadgets/passes/throws
        { id: 'rush_vs_rw', ember: 'rush_runners', tide: 'random_walk', seed: 701, family: 'twin_bridges', recordFrames: false },
        // fortress_turtle vs rush_runners: beacons, smoke, bola, demo, tags
        { id: 'fort_vs_rush', ember: 'fortress_turtle', tide: 'rush_runners', seed: 702, family: 'twin_bridges', recordFrames: false },
        // engineer_bridge vs rush_runners: planks placed, beacons, smoke, captures
        { id: 'eng_vs_rush', ember: 'engineer_bridge', tide: 'rush_runners', seed: 703, family: 'twin_bridges', recordFrames: false },
        // relay_pass vs rush_runners: relay throws launched & caught, bolas, radio
        { id: 'relay_vs_rush_1', ember: 'relay_pass', tide: 'rush_runners', seed: 704, family: 'twin_bridges', recordFrames: false },
        { id: 'relay_vs_rush_2', ember: 'relay_pass', tide: 'rush_runners', seed: 705, family: 'high_ridge', recordFrames: false },
        // adaptive_tactician vs rush_runners & engineer_bridge: full-kit synergy
        { id: 'tact_vs_rush', ember: 'adaptive_tactician', tide: 'rush_runners', seed: 706, family: 'twin_bridges', recordFrames: false },
        { id: 'tact_vs_eng', ember: 'adaptive_tactician', tide: 'engineer_bridge', seed: 707, family: 'split_islands', recordFrames: false },
      ],
    });

    assert.equal(batch.ok, true);
    for (const m of batch.matches) {
      assert.deepEqual(m.faults, [0, 0], `${m.id} had faults`);
      assert.deepEqual(m.illegalCommands, [0, 0], `${m.id} had illegal commands`);
    }

    const byId = Object.fromEntries(batch.matches.map((m) => [m.id, m]));

    // 1. rush_runners: captures > 0, zero gadgets/throws/passes
    const rush = byId.rush_vs_rush ?? byId.rush_vs_rw!;
    assert.ok(rush.verbTelemetry.captures[0] >= 1, 'rush_runners should capture against random_walk');
    assert.equal(rush.verbTelemetry.throwsLaunched[0], 0);
    assert.equal(rush.verbTelemetry.handoffs[0], 0);
    assert.equal(rush.verbTelemetry.beaconsPlaced[0], 0);
    assert.equal(rush.verbTelemetry.smokesThrown[0], 0);
    assert.equal(rush.verbTelemetry.bolasLanded[0], 0);

    // 2. fortress_turtle: beacons, smokes, bolas, demos, tags
    const fort = byId.fort_vs_rush!;
    assert.ok(fort.verbTelemetry.beaconsPlaced[0] > 0, 'fortress_turtle must place beacons');
    assert.ok(fort.verbTelemetry.smokesThrown[0] > 0, 'fortress_turtle must deploy smoke');
    assert.ok(fort.verbTelemetry.bolasLanded[0] > 0, 'fortress_turtle must land bolas');
    assert.ok(fort.verbTelemetry.planksDemoed[0] > 0, 'fortress_turtle must demo enemy bridges');
    assert.ok(fort.verbTelemetry.tagsLanded[0] > 0, 'fortress_turtle must land tags');

    // 3. engineer_bridge: planksPlaced, beaconsPlaced, smokesThrown
    const eng = byId.eng_vs_rush!;
    assert.ok(eng.verbTelemetry.planksPlaced[0] > 0, 'engineer_bridge must place shortcut planks');
    assert.ok(eng.verbTelemetry.beaconsPlaced[0] > 0, 'engineer_bridge must place beacons');
    assert.ok(eng.verbTelemetry.smokesThrown[0] > 0, 'engineer_bridge must deploy smoke');

    // 4. relay_pass: throwsLaunched & throwsCaught > 0
    const relayThrows =
      byId.relay_vs_rush_1!.verbTelemetry.throwsLaunched[0] +
      byId.relay_vs_rush_2!.verbTelemetry.throwsLaunched[0];
    const relayCaught =
      byId.relay_vs_rush_1!.verbTelemetry.throwsCaught[0] +
      byId.relay_vs_rush_2!.verbTelemetry.throwsCaught[0];
    assert.ok(relayThrows > 0, 'relay_pass must launch relay throws');
    assert.ok(relayCaught > 0, 'relay_pass must catch relay throws mid-air');

    // 5. adaptive_tactician: full-kit verbs active across matchups
    const tactA = byId.tact_vs_rush!;
    const tactB = byId.tact_vs_eng!;
    assert.ok(tactA.verbTelemetry.captures[0] >= 1, 'adaptive_tactician should score vs rush_runners');
    assert.ok(
      tactA.verbTelemetry.throwsCaught[0] + tactB.verbTelemetry.throwsCaught[0] > 0,
      'adaptive_tactician must execute caught relay throws'
    );
    assert.ok(
      tactA.verbTelemetry.beaconsPlaced[0] + tactB.verbTelemetry.beaconsPlaced[0] > 0,
      'adaptive_tactician must place beacons'
    );
    assert.ok(
      tactA.verbTelemetry.bolasLanded[0] + tactB.verbTelemetry.bolasLanded[0] > 0,
      'adaptive_tactician must land bolas'
    );
    assert.ok(
      tactA.verbTelemetry.planksPlaced[0] + tactB.verbTelemetry.planksPlaced[0] > 0,
      'adaptive_tactician must place shortcut planks'
    );
    assert.ok(
      tactA.verbTelemetry.smokesThrown[0] + tactB.verbTelemetry.smokesThrown[0] > 0,
      'adaptive_tactician must deploy smoke'
    );
  });

  it('match-batch check mode accepts valid controllers and blocks forbidden/faulty code', () => {
    const good = runCheckMode({
      mode: 'check',
      code: BASELINE_BY_ID.adaptive_tactician.code,
      kits: BASELINE_BY_ID.adaptive_tactician.kits,
      seed: 101,
      family: 'twin_bridges',
      sandboxOptions: { timeoutMs: 100 },
    });
    assert.equal(good.ok, true);
    assert.equal(good.screenAllowed, true);
    assert.equal(good.faults, 0);

    const forbidden = runCheckMode({
      mode: 'check',
      code: 'function decideTeam(obs) { process.exit(1); return { seats: [] }; }',
    });
    assert.equal(forbidden.ok, false);
    assert.equal(forbidden.screenAllowed, false);
    assert.equal(forbidden.securityViolation, true);
  });
});
