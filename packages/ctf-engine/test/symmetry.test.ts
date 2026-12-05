import assert from 'node:assert/strict';
const isBun = typeof (globalThis as Record<string, unknown>).Bun !== 'undefined';
const { describe, it } = (await import(isBun ? 'bun:test' : 'node:test')) as typeof import('node:test');
import {
  MAP_FAMILIES,
  OPPOSITE_DIR,
  createMatch,
  generateMap,
  mirrorCoord,
  observeSeat,
  runMatch,
  stepBeat,
  verifyBrokenRiverDesign,
  verifyMapConnectivity,
  verifyMapSymmetry,
  type SeatCommand,
  type SeatDecision,
} from '../src/index.ts';
import { DEFAULT_TEAM_BOT_CODE } from '../src/sandbox.ts';

function mirrorCommand(cmd: SeatCommand): SeatCommand {
  switch (cmd.op) {
    case 'wait':
      return { op: 'wait' };
    case 'look':
      return { op: 'look', dir: OPPOSITE_DIR[cmd.dir] };
    case 'go':
    case 'throw':
    case 'place':
    case 'demo':
    case 'dig':
    case 'beacon':
    case 'smoke': {
      const [mx, mz] = mirrorCoord(cmd.x, cmd.z);
      return { op: cmd.op, x: mx, z: mz };
    }
    case 'tag':
    case 'pass':
    case 'bola':
      return { op: cmd.op, target: (cmd.target + 6) % 12 };
  }
}

describe('Banner Run v2 180-Degree Rotational Symmetry', () => {
  it('verifies exact 180-degree map symmetry, BFS connectivity, scorched-earth immunity (standard 3 families), and broken_river design across 128 seeds x 4 map families (512 maps)', () => {
    for (let seed = 1; seed <= 128; seed++) {
      for (const family of MAP_FAMILIES) {
        const tiles = generateMap(seed, family);
        const sym = verifyMapSymmetry(tiles);
        assert.equal(sym.ok, true, `Seed ${seed} (${family}): ${sym.error}`);
        const conn = verifyMapConnectivity(tiles, family);
        assert.equal(conn.ok, true, `Seed ${seed} (${family}): ${conn.error}`);

        if (family === 'broken_river') {
          const br = verifyBrokenRiverDesign(tiles);
          assert.equal(br.ok, true, `Seed ${seed} (broken_river): ${br.error}`);
        } else {
          // Scorched-earth immunity: even if ALL non-fixed planks are demolished, fixedSurface core bridges preserve connectivity!
          const scorched = tiles.map((t) =>
            t.kind === 'plank' && !t.fixedSurface
              ? { x: t.x, z: t.z, kind: 'void' as const, height: 0 as const }
              : t
          );
          const scorchedConn = verifyMapConnectivity(scorched, family);
          assert.equal(
            scorchedConn.ok,
            true,
            `Seed ${seed} (${family}) disconnected under scorched-earth demo: ${scorchedConn.error}`
          );
        }
      }
    }
  });

  it('produces exact 180-degree mirrored initial SeatObservations across all 3 map families', () => {
    for (const family of MAP_FAMILIES) {
      for (const seed of [1, 7, 42, 99]) {
        const state = createMatch(seed, { family });
        for (let slot = 0; slot < 6; slot++) {
          const obsA = observeSeat(state, slot);
          const obsB = observeSeat(state, slot + 6);

          // Positions & facing are exact 180-degree mirrors
          const [mx, mz] = mirrorCoord(obsA.self.x, obsA.self.z);
          assert.equal(obsB.self.x, mx);
          assert.equal(obsB.self.z, mz);
          assert.equal(obsB.self.facing, OPPOSITE_DIR[obsA.self.facing]);

          // Home & enemyHome are exact 180-degree mirrors
          assert.deepEqual(obsB.home, mirrorCoord(obsA.home[0], obsA.home[1]));
          assert.deepEqual(obsB.enemyHome, mirrorCoord(obsA.enemyHome[0], obsA.enemyHome[1]));

          // Visible tiles are exact 180-degree mirrors in exact mirrored order
          assert.equal(obsA.tiles.length, obsB.tiles.length);
          for (let i = 0; i < obsA.tiles.length; i++) {
            const ta = obsA.tiles[i]!;
            const tb = obsB.tiles[i]!;
            const [tx, tz] = mirrorCoord(ta.x, ta.z);
            assert.equal(tb.x, tx);
            assert.equal(tb.z, tz);
            assert.equal(tb.kind, ta.kind);
            assert.equal(tb.height, ta.height);
          }

          // Legal options are exact 180-degree mirrors
          assert.equal(obsA.options.length, obsB.options.length);
          for (let i = 0; i < obsA.options.length; i++) {
            assert.deepEqual(obsB.options[i], mirrorCommand(obsA.options[i]!));
          }
        }
      }
    }
  });

  it('produces exact 180-degree mirrored trajectories under mirrored scripted commands', () => {
    const state = createMatch(23, { family: 'twin_bridges', strictOrders: true });

    // Run 8 beats where Tide (seats 6..11) always mirrors Ember's (seats 0..5) exact command
    for (let beat = 0; beat < 8; beat++) {
      const decisions: SeatDecision[] = new Array(12);
      for (let slot = 0; slot < 6; slot++) {
        const obsA = observeSeat(state, slot);
        // Pick deterministic forward move (East-most go option) or wait
        const goOpts = obsA.options.filter((o): o is Extract<SeatCommand, { op: 'go' }> => o.op === 'go');
        let chosen: SeatCommand = { op: 'wait' };
        if (goOpts.length > 0) {
          goOpts.sort((a, b) => b.x - a.x || a.z - b.z);
          chosen = goOpts[0]!;
        }
        decisions[slot] = { command: chosen };
        decisions[slot + 6] = { command: mirrorCommand(chosen) };
      }

      stepBeat(state, decisions);

      // Verify all 6 player pairs remain exact 180-degree rotational mirrors!
      for (let slot = 0; slot < 6; slot++) {
        const pa = state.players[slot]!;
        const pb = state.players[slot + 6]!;
        const [mx, mz] = mirrorCoord(pa.x, pa.z);
        assert.equal(pb.x, mx, `Beat ${beat} slot ${slot} x symmetry`);
        assert.equal(pb.z, mz, `Beat ${beat} slot ${slot} z symmetry`);
        assert.equal(pb.y, pa.y, `Beat ${beat} slot ${slot} y symmetry`);
        assert.equal(pb.facing, OPPOSITE_DIR[pa.facing], `Beat ${beat} slot ${slot} facing symmetry`);
      }
    }
  });

  it('produces mirrored match scores and telemetry when swapping sides with identical controllers', () => {
    const repNormal = runMatch(
      31,
      { family: 'split_islands', halfTicks: 400, limit: 800, swapSides: false },
      DEFAULT_TEAM_BOT_CODE,
      DEFAULT_TEAM_BOT_CODE,
      { recordFrames: false }
    );
    const repSwapped = runMatch(
      31,
      { family: 'split_islands', halfTicks: 400, limit: 800, swapSides: true },
      DEFAULT_TEAM_BOT_CODE,
      DEFAULT_TEAM_BOT_CODE,
      { recordFrames: false }
    );

    assert.equal(repNormal.finalScore[0], repSwapped.finalScore[1]);
    assert.equal(repNormal.finalScore[1], repSwapped.finalScore[0]);
    assert.equal(repNormal.telemetry.tagsLanded[0], repSwapped.telemetry.tagsLanded[1]);
    assert.equal(repNormal.telemetry.tagsLanded[1], repSwapped.telemetry.tagsLanded[0]);
    assert.equal(repNormal.telemetry.planksPlaced[0], repSwapped.telemetry.planksPlaced[1]);
    assert.equal(repNormal.telemetry.planksPlaced[1], repSwapped.telemetry.planksPlaced[0]);
  });

  it('produces exact 180-degree mirrored 3v3 observations and swapped-side outcomes on broken_river', () => {
    const state = createMatch(47, { family: 'broken_river', teamSize: 3 });
    assert.equal(state.players.length, 6);
    for (let slot = 0; slot < 3; slot++) {
      const obsA = observeSeat(state, slot);
      const obsB = observeSeat(state, slot + 3);
      const [mx, mz] = mirrorCoord(obsA.self.x, obsA.self.z);
      assert.equal(obsB.self.x, mx);
      assert.equal(obsB.self.z, mz);
      assert.equal(obsB.self.facing, OPPOSITE_DIR[obsA.self.facing]);
      assert.equal(obsA.tiles.length, obsB.tiles.length);
      assert.equal(obsA.options.length, obsB.options.length);
    }

    const rNormal = runMatch(
      47,
      { family: 'broken_river', teamSize: 3, halfTicks: 200, limit: 400, swapSides: false },
      DEFAULT_TEAM_BOT_CODE,
      DEFAULT_TEAM_BOT_CODE,
      { recordFrames: false }
    );
    const rSwapped = runMatch(
      47,
      { family: 'broken_river', teamSize: 3, halfTicks: 200, limit: 400, swapSides: true },
      DEFAULT_TEAM_BOT_CODE,
      DEFAULT_TEAM_BOT_CODE,
      { recordFrames: false }
    );
    assert.equal(rNormal.finalScore[0], rSwapped.finalScore[1]);
    assert.equal(rNormal.finalScore[1], rSwapped.finalScore[0]);
    assert.equal(rNormal.telemetry.planksPlaced[0], rSwapped.telemetry.planksPlaced[1]);
    assert.equal(rNormal.telemetry.planksPlaced[1], rSwapped.telemetry.planksPlaced[0]);
  });

  it('produces exact 180-degree mirrored 4v4 observations on broken_river', () => {
    const state = createMatch(53, { family: 'broken_river', teamSize: 4, maxHp: 2, enablePowerups: true });
    assert.equal(state.players.length, 8);
    for (let slot = 0; slot < 4; slot++) {
      const obsA = observeSeat(state, slot);
      const obsB = observeSeat(state, slot + 4);
      const [mx, mz] = mirrorCoord(obsA.self.x, obsA.self.z);
      assert.equal(obsB.self.x, mx);
      assert.equal(obsB.self.z, mz);
      assert.equal(obsB.self.facing, OPPOSITE_DIR[obsA.self.facing]);
      assert.equal(obsA.tiles.length, obsB.tiles.length);
      assert.equal(obsA.options.length, obsB.options.length);
    }
  });
});
