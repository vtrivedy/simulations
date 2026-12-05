import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const isBun = typeof (globalThis as Record<string, unknown>).Bun !== 'undefined';
const { describe, it } = (await import(isBun ? 'bun:test' : 'node:test')) as typeof import('node:test');
import {
  BEAT,
  BOLA_COOLDOWN_BEATS,
  BOLA_DURATION_BEATS,
  HALF_TICKS,
  KITS,
  LIMIT,
  applyHalftimeKits,
  assertZeroLeakTeamObservation,
  checkInvariants,
  compileTeamBot,
  computeFlagProgressTiebreak,
  createMatch,
  createRoundFromPrevious,
  forkAtBeat,
  invalidateViewCache,
  loadReplayGz,
  observeSeat,
  observeTeam,
  pedestalsForFamily,
  runMatch,
  saveReplayGz,
  spawnsForFamily,
  stateHash,
  stepBeat,
  tileIndex,
  verifyBrokenRiverDesign,
  verifyMapConnectivity,
  type MatchState,
  type SeatCommand,
  type SeatDecision,
  type TileHeight,
  type TileKind,
} from '../src/index.ts';
import { DEFAULT_TEAM_BOT_CODE } from '../src/sandbox.ts';

function waitAll(): SeatDecision[] {
  return Array.from({ length: 12 }, () => ({ command: { op: 'wait' as const } }));
}

function setTile(state: MatchState, x: number, z: number, kind: TileKind, height: TileHeight = 0): void {
  state.tiles[tileIndex(x, z)] = { x, z, kind, height };
  invalidateViewCache(state);
}

function placePlayer(
  state: MatchState,
  seatId: number,
  x: number,
  z: number,
  facing: 'N' | 'E' | 'S' | 'W' = 'E'
): void {
  const p = state.players[seatId]!;
  const t = state.tiles[tileIndex(x, z)]!;
  p.x = x;
  p.z = z;
  p.y = t.height;
  p.facing = facing;
  p.wait = 0;
  invalidateViewCache(state);
}

function ordersWith(overrides: Record<number, SeatCommand>): SeatDecision[] {
  const list = waitAll();
  for (const [k, cmd] of Object.entries(overrides)) {
    list[Number(k)] = { command: cmd };
  }
  return list;
}

describe('Banner Run v2 Engine Mechanics', () => {
  it('enforces asymmetric kit speeds, carry slowdown, and ridge +2 vision bonus', () => {
    const state = createMatch(1, { family: 'twin_bridges', strictOrders: true });
    // Clear flat lane at z=2 from x=5..20
    for (let x = 5; x <= 20; x++) setTile(state, x, 2, 'grass', 0);

    // Seat 0 is runner (speed 5, vision 10), Seat 2 is engineer (speed 4, vision 8)
    placePlayer(state, 0, 5, 2, 'E');
    placePlayer(state, 2, 5, 3, 'E');
    for (let x = 5; x <= 15; x++) setTile(state, x, 3, 'grass', 0);

    const obsRunner = observeSeat(state, 0);
    const obsEng = observeSeat(state, 2);
    assert.equal(obsRunner.self.effectiveSpeed, 5);
    assert.equal(obsRunner.self.visionRange, 10);
    assert.equal(obsEng.self.effectiveSpeed, 4);
    assert.equal(obsEng.self.visionRange, 8);

    // Runner can go 5 tiles east in 1 beat; Engineer can go 4 tiles
    stepBeat(state, ordersWith({ 0: { op: 'go', x: 10, z: 2 }, 2: { op: 'go', x: 9, z: 3 } }));
    assert.equal(state.players[0]!.x, 10);
    assert.equal(state.players[2]!.x, 9);

    // Give runner enemy flag -> carrySpeed drops to 4 (outruns slow heavy Interceptors!)
    state.players[0]!.carrying = 1;
    state.flags[1].carrier = 0;
    state.flags[1].x = 10;
    state.flags[1].z = 2;
    invalidateViewCache(state);

    const carryObs = observeSeat(state, 0);
    assert.equal(carryObs.self.effectiveSpeed, KITS.runner.carrySpeed);
    assert.equal(carryObs.self.effectiveSpeed, 4);
    assert.ok(carryObs.options.some((o) => o.op === 'go' && o.x === 14 && o.z === 2));
    assert.ok(!carryObs.options.some((o) => o.op === 'go' && o.x === 15 && o.z === 2));

    // Interceptor is heavy zone defender (speed 3, tagRange 2)
    const obsInt = observeSeat(state, 4);
    assert.equal(obsInt.self.effectiveSpeed, 3);
    assert.equal(obsEng.self.planks, 5);
    assert.equal(obsEng.self.demos, 4);

    // Ridge elevation height >= 1 gives +2 vision bonus
    setTile(state, 10, 2, 'grass', 1);
    state.players[0]!.y = 1;
    invalidateViewCache(state);
    const ridgeObs = observeSeat(state, 0);
    assert.equal(ridgeObs.self.visionRange, 12);
    assert.ok(checkInvariants(state).ok);
  });

  it('supports instant pass handoff, relay throw catch, capture, and enemy intercept', () => {
    const state = createMatch(2, { family: 'twin_bridges', strictOrders: true });
    for (let x = 3; x <= 20; x++) setTile(state, x, 11, 'grass', 0);

    // Seat 0 (runner) carries Tide's flag (1) at (12, 11), passes to Seat 1 at (11, 11)
    placePlayer(state, 0, 12, 11, 'W');
    placePlayer(state, 1, 11, 11, 'W');
    state.players[0]!.carrying = 1;
    state.flags[1].carrier = 0;
    state.flags[1].x = 12;
    state.flags[1].z = 11;
    invalidateViewCache(state);

    stepBeat(state, ordersWith({ 0: { op: 'pass', target: 1 } }));
    assert.equal(state.players[0]!.carrying, null);
    assert.equal(state.players[1]!.carrying, 1);
    assert.equal(state.telemetry.handoffs[0], 1);

    // Now Seat 1 throws flag 6 tiles west to (5, 11) where Seat 2 (engineer) waits to catch and step onto home (3,11)
    placePlayer(state, 2, 5, 11, 'W');
    const obs1 = observeSeat(state, 1);
    assert.ok(obs1.options.some((o) => o.op === 'throw' && o.x === 5 && o.z === 11));

    let sawAirborne = false;
    stepBeat(state, ordersWith({ 1: { op: 'throw', x: 5, z: 11 } }), {
      onSubTick: (s, sub) => {
        if (sub === 8 && s.flags[1].flight !== null) sawAirborne = true;
      },
    });
    assert.equal(sawAirborne, true, 'Flag must be airborne between sub-tick 4 and sub-tick 14');
    assert.equal(state.players[2]!.carrying, 1, 'Teammate on landing tile must catch thrown flag');
    assert.equal(state.telemetry.throwsLaunched[0], 1);
    assert.equal(state.telemetry.throwsCaught[0], 1);

    // Seat 2 walks into home pedestal (3, 11) to score!
    stepBeat(state, ordersWith({ 2: { op: 'go', x: 3, z: 11 } }));
    assert.equal(state.score[0], 1);
    assert.equal(state.players[2]!.carrying, null);
    assert.deepEqual([state.flags[1].x, state.flags[1].z], state.flags[1].home);

    // Test enemy interception: Seat 0 carries flag 1 at (12, 11), throws to (8, 11) where Tide seat 6 stands
    placePlayer(state, 0, 12, 11, 'W');
    placePlayer(state, 6, 8, 11, 'E');
    state.players[0]!.carrying = 1;
    state.flags[1].carrier = 0;
    state.flags[1].x = 12;
    state.flags[1].z = 11;
    invalidateViewCache(state);

    stepBeat(state, ordersWith({ 0: { op: 'throw', x: 8, z: 11 } }));
    assert.equal(state.telemetry.throwsIntercepted[1], 1);
    assert.equal(state.flags[1].carrier, null);
    assert.deepEqual([state.flags[1].x, state.flags[1].z], state.flags[1].home);

    // Test adjacent (Manhattan <= 1) throw interception when no friendly catcher is on landing tile
    setTile(state, 8, 10, 'grass', 0);
    placePlayer(state, 0, 12, 11, 'W');
    placePlayer(state, 6, 8, 10, 'S'); // Manhattan 1 from (8, 11)
    state.players[0]!.carrying = 1;
    state.flags[1].carrier = 0;
    state.flags[1].x = 12;
    state.flags[1].z = 11;
    invalidateViewCache(state);

    stepBeat(state, ordersWith({ 0: { op: 'throw', x: 8, z: 11 } }));
    assert.equal(state.telemetry.throwsIntercepted[1], 2, 'Defender within Manhattan <= 1 must intercept uncontested throw');
    assert.equal(state.flags[1].carrier, null);
    assert.deepEqual([state.flags[1].x, state.flags[1].z], state.flags[1].home);
    assert.ok(checkInvariants(state).ok);
  });

  it('supports Interceptor lunge tag (sub>=5, 2-beat tagCooldown), perimeter role restriction, desperation throw escape, and nerfed bola', () => {
    const state = createMatch(3, { family: 'twin_bridges', strictOrders: true });
    for (let x = 8; x <= 20; x++) setTile(state, x, 10, 'grass', 0);

    // Rule 1: Only Interceptor can tag empty-handed intruders; Runner & Engineer can ONLY tag flag carriers!
    placePlayer(state, 0, 12, 10, 'E'); // Ember Runner
    placePlayer(state, 2, 11, 10, 'E'); // Ember Engineer
    placePlayer(state, 4, 10, 10, 'E'); // Ember Interceptor
    placePlayer(state, 6, 13, 10, 'W'); // Tide Runner (empty-handed on Ember half)
    assert.ok(
      !observeSeat(state, 0).options.some((o) => o.op === 'tag' && o.target === 6),
      'Runner must NOT have tag option on empty-handed enemy'
    );
    assert.ok(
      !observeSeat(state, 2).options.some((o) => o.op === 'tag' && o.target === 6),
      'Engineer must NOT have tag option on empty-handed enemy'
    );
    assert.ok(
      observeSeat(state, 4).options.some((o) => o.op === 'tag' && o.target === 6),
      'Interceptor MUST have tag option on empty-handed enemy'
    );
    // Give enemy the flag -> now Runner & Engineer CAN tag the carrier!
    state.players[6]!.carrying = 0;
    state.flags[0].carrier = 6;
    state.flags[0].x = 13;
    state.flags[0].z = 10;
    invalidateViewCache(state);
    assert.ok(
      observeSeat(state, 0).options.some((o) => o.op === 'tag' && o.target === 6),
      'Runner MUST be able to tag enemy flag carrier on own half'
    );
    assert.ok(
      observeSeat(state, 2).options.some((o) => o.op === 'tag' && o.target === 6),
      'Engineer MUST be able to tag enemy flag carrier on own half'
    );
    // Restore flag to home & clear carrier for bola test
    state.players[6]!.carrying = null;
    state.flags[0].carrier = null;
    state.flags[0].x = state.flags[0].home[0];
    state.flags[0].z = state.flags[0].home[1];
    placePlayer(state, 0, 5, 4, 'E');
    placePlayer(state, 2, 5, 11, 'E');

    // Seat 4 is Ember Interceptor (speed=3, tagRange=2, bolaRange=4) on own half (x < 24)
    // Seat 6 is Tide Runner intruding on Ember's half at (14, 10) -> dist 4 (max bola range)
    placePlayer(state, 4, 10, 10, 'E');
    placePlayer(state, 6, 15, 10, 'W'); // dist 5: out of bola range 4!
    assert.ok(
      !observeSeat(state, 4).options.some((o) => o.op === 'bola' && o.target === 6),
      'Bola must not reach distance 5 after range nerf to 4'
    );

    placePlayer(state, 6, 14, 10, 'W'); // dist 4: in bola range!
    const obsInt = observeSeat(state, 4);
    assert.ok(obsInt.options.some((o) => o.op === 'bola' && o.target === 6));

    // Fire bola at seat 6 while seat 6 tries to run 5 tiles west to (9, 10)
    stepBeat(state, ordersWith({ 4: { op: 'bola', target: 6 }, 6: { op: 'go', x: 9, z: 10 } }));
    // Bola lands on sub-tick 4 BEFORE runner's sub-tick 4 move, dropping runner to speed 2 (moves at sub 10 and 20 -> 2 steps)
    assert.equal(state.players[6]!.x, 12, 'Bola-slowed runner should only move 2 tiles in the beat');
    assert.equal(state.telemetry.bolasLanded[0], 1);
    assert.equal(
      state.players[4]!.bolaCooldown,
      BOLA_COOLDOWN_BEATS * BEAT - (BEAT - 4),
      'Bola cooldown must be 6 beats (120 ticks minus elapsed sub-ticks)'
    );
    assert.equal(
      state.players[6]!.slowedTicks,
      BOLA_DURATION_BEATS * BEAT - (BEAT - 4),
      'Bola slow duration must be 1 beat (20 ticks minus elapsed sub-ticks)'
    );

    // Test dist===2 lunge gated to sub>=5: carrier at dist 2 releases desperation throw on sub-tick 4 BEFORE being lunge-tagged on sub-tick 5!
    placePlayer(state, 4, 11, 10, 'E');
    placePlayer(state, 6, 13, 10, 'E');
    placePlayer(state, 7, 18, 10, 'W'); // teammate to catch desperation throw
    state.players[6]!.carrying = 0;
    state.flags[0].carrier = 6;
    state.flags[0].x = 13;
    state.flags[0].z = 10;
    invalidateViewCache(state);

    stepBeat(state, ordersWith({ 4: { op: 'tag', target: 6 }, 6: { op: 'throw', x: 18, z: 10 } }));
    assert.equal(state.telemetry.throwsLaunched[1], 1, 'Carrier at dist 2 must get sub-tick 4 throw off before sub-tick 5 lunge');
    assert.equal(state.players[7]!.carrying, 0, 'Teammate must catch the desperation throw');
    assert.equal(state.telemetry.tagsLanded[0], 1, 'Interceptor lunge still lands on sub-tick 5');
    assert.equal(state.players[6]!.last, 'Tagged');

    // Verify 2-beat tagCooldown blocks consecutive-beat tagging for TWO full beats
    assert.ok(state.players[4]!.tagCooldown > BEAT, 'Tagger must enter 2-beat tagCooldown (>20 ticks left)');
    placePlayer(state, 8, 12, 10, 'W');
    assert.ok(
      !observeSeat(state, 4).options.some((o) => o.op === 'tag'),
      'Tag option must be unavailable on recovery beat 1'
    );
    stepBeat(state, waitAll());
    assert.ok(state.players[4]!.tagCooldown > 0, 'tagCooldown must STILL be active on recovery beat 2');
    assert.ok(
      !observeSeat(state, 4).options.some((o) => o.op === 'tag'),
      'Tag option must still be unavailable on recovery beat 2'
    );
    stepBeat(state, waitAll());
    assert.equal(state.players[4]!.tagCooldown, 0, 'tagCooldown clears after 2 full recovery beats');
    assert.ok(
      observeSeat(state, 4).options.some((o) => o.op === 'tag' && o.target === 8),
      'Tag option returns after 2 recovery beats'
    );
    assert.ok(checkInvariants(state).ok);
  });

  it('supports Engineer plank placement, finite demos (4/half), bridge demolition (void fall), and dirt digging', () => {
    const state = createMatch(4, { family: 'twin_bridges', strictOrders: true });
    setTile(state, 22, 10, 'grass', 0);
    setTile(state, 23, 10, 'void', 0);
    setTile(state, 22, 9, 'dirt', 2);

    // Seat 2 is Ember Engineer (5 planks, 4 demos, canDemo=true)
    placePlayer(state, 2, 22, 10, 'E');
    const planksBefore = state.players[2]!.planks;
    const demosBefore = state.players[2]!.demos;
    assert.equal(planksBefore, 5);
    assert.equal(demosBefore, 4);

    // Place plank on (23, 10)
    stepBeat(state, ordersWith({ 2: { op: 'place', x: 23, z: 10 } }));
    assert.equal(state.tiles[tileIndex(23, 10)]!.kind, 'plank');
    assert.equal(state.players[2]!.planks, planksBefore - 1);
    assert.equal(state.telemetry.planksPlaced[0], 1);

    // Put Tide seat 6 carrying Ember flag on that plank (23, 10), then Engineer demos it!
    placePlayer(state, 6, 23, 10, 'W');
    state.players[6]!.carrying = 0;
    state.flags[0].carrier = 6;
    state.flags[0].x = 23;
    state.flags[0].z = 10;
    invalidateViewCache(state);

    stepBeat(state, ordersWith({ 2: { op: 'demo', x: 23, z: 10 } }));
    assert.equal(state.tiles[tileIndex(23, 10)]!.kind, 'void');
    assert.equal(state.players[2]!.demos, demosBefore - 1);
    assert.equal(state.telemetry.planksDemoed[0], 1);
    assert.equal(state.players[6]!.last, 'Fell');
    assert.equal(state.players[6]!.carrying, null);
    assert.deepEqual([state.flags[0].x, state.flags[0].z], state.flags[0].home);

    // When demos === 0, plank demo is no longer offered, while fixedSurface planks are never demoable
    setTile(state, 23, 10, 'plank', 0);
    state.players[2]!.demos = 0;
    invalidateViewCache(state);
    assert.ok(
      !observeSeat(state, 2).options.some((o) => o.op === 'demo' && o.x === 23 && o.z === 10),
      'Plank demo must be unavailable when demos === 0'
    );

    // Dig dirt at (22, 9)
    stepBeat(state, ordersWith({ 2: { op: 'dig', x: 22, z: 9 } }));
    assert.equal(state.tiles[tileIndex(22, 9)]!.kind, 'grass');
    assert.equal(state.tiles[tileIndex(22, 9)]!.height, 0);
    assert.equal(state.telemetry.dirtDug[0], 1);
    assert.ok(checkInvariants(state).ok);
  });

  it('supports Beacons (radius 5 + terrain LOS, HP 2), reactive sub-tick-2 Smoke (3 beats, blocks bola & dist-2 lunge), and mid-beat loose flag scoop', () => {
    const state = createMatch(5, { family: 'twin_bridges', strictOrders: true });
    for (let x = 10; x <= 21; x++) {
      for (let z = 6; z <= 14; z++) setTile(state, x, z, 'grass', 0);
    }

    // Engineer seat 2 places beacon at (15, 10)
    placePlayer(state, 2, 14, 10, 'E');
    stepBeat(state, ordersWith({ 2: { op: 'beacon', x: 15, z: 10 } }));
    assert.equal(state.beacons.length, 1);
    assert.equal(state.beacons[0]!.hp, 2);
    assert.equal(state.beacons[0]!.radius, 5);

    // Move engineer far away facing West; beacon at (15, 10) reveals Tide seat 6 at (20, 10) (dist 5 <= 5)
    placePlayer(state, 2, 10, 10, 'W');
    placePlayer(state, 6, 20, 10, 'W');
    assert.ok(observeSeat(state, 2).players.some((p) => p.id === 6), 'Team beacon must reveal enemy within radius 5');

    // Terrain LOS check: height-2 wall at (17, 10) blocks ground-level (y=0) beacon X-ray!
    setTile(state, 17, 10, 'rock', 2);
    assert.ok(
      !observeSeat(state, 2).players.some((p) => p.id === 6),
      'Ground beacon must NOT X-ray through height-2 wall'
    );
    // Elevate beacon onto height-1 ridge -> sees over height-2 wall!
    setTile(state, 15, 10, 'grass', 1);
    state.beacons[0]!.y = 1;
    invalidateViewCache(state);
    assert.ok(
      observeSeat(state, 2).players.some((p) => p.id === 6),
      'Ridge beacon (y=1) must see over height-2 wall'
    );
    setTile(state, 17, 10, 'grass', 0);
    setTile(state, 15, 10, 'grass', 0);
    state.beacons[0]!.y = 0;
    invalidateViewCache(state);

    // Reactive sub-tick-2 Smoke blocks ALL tags (both dist===1 contact AND dist===2 lunge) as well as bola on the SAME beat!
    // Put Seat 5 at dist 2 across a grass tile so it walks up to dist 1 on sub-tick 6 — smoke MUST still block the dist===1 tag!
    placePlayer(state, 4, 16, 10, 'E'); // Ember Interceptor at (16, 10) -> dist 3 (bola)
    placePlayer(state, 5, 17, 10, 'E'); // Ember Interceptor 2 at (17, 10) -> starts dist 2, walks to dist 1 at (18, 10)
    placePlayer(state, 6, 19, 10, 'W'); // Tide Runner at (19, 10)
    placePlayer(state, 8, 19, 14, 'N'); // Tide Engineer at dist 4 (within SMOKE_RANGE=5) throws smoke onto (19, 10)!

    stepBeat(
      state,
      ordersWith({
        4: { op: 'bola', target: 6 },
        5: { op: 'tag', target: 6 },
        8: { op: 'smoke', x: 19, z: 10 },
      })
    );
    assert.equal(state.smokes.length, 1);
    assert.equal(state.telemetry.bolasLanded[0], 0, 'Reactive sub-tick-2 smoke must block same-beat sub-tick-4 bola');
    assert.equal(state.telemetry.tagsLanded[0], 0, 'Smoke must block BOTH dist===2 lunge AND dist===1 contact tag when target is inside smoke');

    // Even when an adjacent defender starts at dist===1 while target is already inside smoke, dist===1 tag is still blocked!
    placePlayer(state, 5, 18, 10, 'E'); // dist===1 from (19, 10)
    stepBeat(state, ordersWith({ 5: { op: 'tag', target: 6 } }));
    assert.equal(state.telemetry.tagsLanded[0], 0, 'Active smoke must block dist===1 contact tag');

    // Smoke blocks beacon sight and lasts 3 beats (1 beat already elapsed above; still active after 2nd beat, expires on 3rd beat)
    assert.ok(!observeSeat(state, 2).players.some((p) => p.id === 6), 'Smoke must occlude beacon sight');
    assert.equal(state.smokes.length, 1, 'Smoke must persist after 1 beat');
    stepBeat(state, waitAll()); // beat +2 (tick +40)
    assert.equal(state.smokes.length, 1, 'Smoke must persist after 2 beats');
    stepBeat(state, waitAll()); // beat +3 (tick +60 -> expires at sub-tick 2)
    assert.equal(state.smokes.length, 0, 'Smoke expires after 3 beats');

    // Enemy adjacent dig damages beacon HP 2 -> 1, second dig smashes it
    placePlayer(state, 4, 10, 14, 'W');
    placePlayer(state, 5, 10, 13, 'W');
    placePlayer(state, 6, 16, 10, 'W');
    stepBeat(state, ordersWith({ 6: { op: 'dig', x: 15, z: 10 } }));
    assert.equal(state.beacons.length, 1);
    assert.equal(state.beacons[0]!.hp, 1);

    stepBeat(state, ordersWith({ 6: { op: 'dig', x: 15, z: 10 } }));
    assert.equal(state.beacons.length, 0);
    assert.equal(state.telemetry.beaconsSmashed[1], 1);

    // Place a second beacon and verify stepping onto it stomps & destroys it immediately
    placePlayer(state, 2, 14, 10, 'E');
    stepBeat(state, ordersWith({ 2: { op: 'beacon', x: 15, z: 10 } }));
    assert.equal(state.beacons.length, 1);
    placePlayer(state, 6, 16, 10, 'W');
    stepBeat(state, ordersWith({ 6: { op: 'go', x: 15, z: 10 } }));
    assert.equal(state.beacons.length, 0, 'Stepping onto enemy beacon must smash it');
    assert.equal(state.telemetry.beaconsSmashed[1], 2);

    // Multi-wave dropped-flag contest: friendly return waits until sub-tick 20, so trailing attacker scoops mid-beat!
    state.flags[0].carrier = null;
    state.flags[0].x = 15;
    state.flags[0].z = 10;
    placePlayer(state, 2, 15, 10, 'E'); // Ember defender standing ON own dropped flag!
    placePlayer(state, 6, 17, 10, 'W'); // Tide runner 2 tiles away running onto (15, 10) at sub-tick 8!
    stepBeat(state, ordersWith({ 6: { op: 'go', x: 15, z: 10 } }));
    assert.equal(state.players[6]!.carrying, 0, 'Trailing attacker must scoop dropped flag mid-beat before sub-tick-20 friendly return');
    assert.equal(state.telemetry.returns[0], 0);
    assert.ok(checkInvariants(state).ok);
  });

  it('swaps ends at halftime while preserving planks, dug dirt, and beacons, and supports kit re-draft + hot-patch', () => {
    const state = createMatch(7, {
      family: 'twin_bridges',
      halfTicks: 40, // 2 beats per half for fast test
      limit: 80,
      strictOrders: true,
    });
    setTile(state, 22, 11, 'grass', 0);
    setTile(state, 23, 11, 'void', 0);
    setTile(state, 22, 10, 'grass', 0);
    placePlayer(state, 2, 22, 11, 'E');

    // Beat 1: place plank on (23, 11)
    stepBeat(state, ordersWith({ 2: { op: 'place', x: 23, z: 11 } }));
    assert.equal(state.tiles[tileIndex(23, 11)]!.kind, 'plank');

    // Beat 2: place beacon on (22, 10) -> reaches tick 40 = halftime!
    stepBeat(state, ordersWith({ 2: { op: 'beacon', x: 22, z: 10 } }));
    assert.equal(state.tick, 40);
    assert.equal(state.period, 2);
    // Ends swapped: Ember now side 1, Tide now side 0
    assert.equal(state.players[0]!.side, 1);
    assert.equal(state.players[6]!.side, 0);
    // Built plank AND placed beacon persist into 2nd half!
    assert.equal(state.tiles[tileIndex(23, 11)]!.kind, 'plank');
    assert.equal(state.beacons.length, 1);
    assert.equal(state.beacons[0]!.x, 22);
    assert.equal(state.beacons[0]!.z, 10);

    // Apply halftime kit re-draft
    applyHalftimeKits(state, {
      ember: ['runner', 'runner', 'runner', 'interceptor', 'interceptor', 'engineer'],
    });
    assert.equal(state.players[2]!.kit, 'runner');
    assert.equal(state.players[2]!.planks, KITS.runner.planks);
    assert.ok(checkInvariants(state).ok);
  });

  it('supports runMatch with onHalftime hook, forkAtBeat exact counterfactuals, and gzip replay roundtrip', () => {
    let halftimeFired = false;
    const replay = runMatch(
      11,
      { family: 'high_ridge', halfTicks: 100, limit: 200 },
      DEFAULT_TEAM_BOT_CODE,
      DEFAULT_TEAM_BOT_CODE,
      {
        onHalftime: ({ state }) => {
          halftimeFired = true;
          assert.equal(state.period, 2);
          return {
            emberKits: ['runner', 'runner', 'runner', 'engineer', 'interceptor', 'interceptor'],
          };
        },
      }
    );

    assert.equal(halftimeFired, true);
    assert.equal(replay.frames.length, 10);
    assert.equal(replay.version, 'ctf.v2');
    assert.ok(replay.halftimeKits !== undefined);

    // Fork at beat 4 with identical controllers -> must match finalHash BIT-FOR-BIT
    const identicalFork = forkAtBeat(replay, 4, {
      emberController: DEFAULT_TEAM_BOT_CODE,
      tideController: DEFAULT_TEAM_BOT_CODE,
      onHalftime: () => ({
        emberKits: ['runner', 'runner', 'runner', 'engineer', 'interceptor', 'interceptor'],
      }),
    });
    assert.equal(identicalFork.finalHash, replay.finalHash);

    // Fork at beat 4 with passive Tide -> state must diverge cleanly
    const passiveTide = (obs: { seats: Array<{ id: number }> }) => ({
      seats: obs.seats.map(() => ({ command: { op: 'wait' as const } })),
    });
    const counterFork = forkAtBeat(replay, 4, {
      emberController: DEFAULT_TEAM_BOT_CODE,
      tideController: passiveTide,
    });
    assert.equal(counterFork.frames[3]!.stateHash, replay.frames[3]!.stateHash);
    assert.notEqual(counterFork.finalHash, replay.finalHash);

    // Gzip roundtrip
    const tmpPath = join(tmpdir(), `ctf-v2-replay-test-${Date.now()}.json.gz`);
    try {
      saveReplayGz(tmpPath, replay);
      const loaded = loadReplayGz(tmpPath);
      assert.equal(loaded.finalHash, replay.finalHash);
      assert.equal(loaded.frames.length, replay.frames.length);
    } finally {
      rmSync(tmpPath, { force: true });
    }
  });

  it('supports broken_river family: compact pedestals/spawns, 0 tick-0 bridges, 1-plank connection, 5/8-beat plank/demo regen, and custom halfTicks=300 halftime swap', () => {
    const [p0, p1] = pedestalsForFamily('broken_river');
    assert.deepEqual(p0, [10, 11]);
    assert.deepEqual(p1, [37, 12]);
    const [sp0, sp1] = spawnsForFamily('broken_river');
    assert.equal(sp0.length, 6);
    assert.equal(sp1.length, 6);
    for (const [x] of sp0) assert.ok(x >= 12 && x <= 14, `Side 0 spawn x=${x} must be in 12..14`);
    for (const [x] of sp1) assert.ok(x >= 33 && x <= 35, `Side 1 spawn x=${x} must be in 33..35`);

    const state = createMatch(19, {
      family: 'broken_river',
      halfTicks: 300, // 15 beats/half
      limit: 600,     // 30 beats total
      strictOrders: true,
    });

    // Verify 0 complete bridges at tick 0, 3 EQUAL 1-plank crossings (z=4, z=11/12, z=19), and 1 plank at ANY lane connects pedestals
    assert.equal(verifyBrokenRiverDesign(state.tiles).ok, true);
    // North crossing (z=4): planks at 22, 23, 25; 1-plank gap at (24, 4)
    assert.equal(state.tiles[tileIndex(22, 4)]!.kind, 'plank');
    assert.equal(state.tiles[tileIndex(23, 4)]!.kind, 'plank');
    assert.equal(state.tiles[tileIndex(24, 4)]!.kind, 'void');
    assert.equal(state.tiles[tileIndex(25, 4)]!.kind, 'plank');
    // Center crossings (z=11 & z=12): 1-plank gaps at (24, 11) and (23, 12)
    assert.equal(state.tiles[tileIndex(22, 11)]!.kind, 'plank');
    assert.equal(state.tiles[tileIndex(23, 11)]!.kind, 'plank');
    assert.equal(state.tiles[tileIndex(24, 11)]!.kind, 'void');
    assert.equal(state.tiles[tileIndex(25, 11)]!.kind, 'plank');
    assert.equal(state.tiles[tileIndex(23, 12)]!.kind, 'void');
    // South crossing (z=19): exact 180-deg mirror of z=4 -> planks at 22, 24, 25; 1-plank gap at (23, 19)
    assert.equal(state.tiles[tileIndex(22, 19)]!.kind, 'plank');
    assert.equal(state.tiles[tileIndex(23, 19)]!.kind, 'void');
    assert.equal(state.tiles[tileIndex(24, 19)]!.kind, 'plank');
    assert.equal(state.tiles[tileIndex(25, 19)]!.kind, 'plank');

    // Observation exposes compact pedestals (10,11) and (37,12)
    const obs0 = observeSeat(state, 0);
    assert.deepEqual(obs0.home, [10, 11]);
    assert.deepEqual(obs0.enemyHome, [37, 12]);

    // Engineer seat 2 stands at (23,11) and builds the 1-plank gap at (24,11), also depleting planks/demos to verify 5/8-beat regen
    placePlayer(state, 2, 23, 11, 'E');
    state.players[2]!.planks = 2;
    state.players[2]!.demos = 1;
    invalidateViewCache(state);

    // Beat 1: place plank at (24,11) -> connects pedestals! (planks: 2 -> 1)
    stepBeat(state, ordersWith({ 2: { op: 'place', x: 24, z: 11 } }));
    assert.equal(state.tiles[tileIndex(24, 11)]!.kind, 'plank');
    assert.equal(state.players[2]!.planks, 1);

    // Verify pedestals (10,11) and (37,12) are now connected via standard BFS
    const obsAfterBuild = observeSeat(state, 2);
    assert.ok(obsAfterBuild.tiles.some((t) => t.x === 24 && t.z === 11 && t.kind === 'plank'));
    // Temporarily verify connectivity using a non-broken_river BFS helper check:
    const patchedCheck = verifyMapConnectivity(state.tiles, 'broken_river');
    assert.equal(patchedCheck.ok, false, 'broken_river design check detects bridge is now complete (no longer 0-bridge)');

    // Advance beats 2..5 (turn becomes 5) -> Engineer regenerates +1 plank (1 -> 2), demos still 1
    for (let b = 2; b <= 5; b++) stepBeat(state, waitAll());
    assert.equal(state.turn, 5);
    assert.equal(state.players[2]!.planks, 2, 'Engineer must regenerate +1 plank on beat 5');
    assert.equal(state.players[2]!.demos, 1, 'Demo does not regenerate on beat 5');

    // Advance beats 6..8 (turn becomes 8) -> Engineer regenerates +1 demo (1 -> 2)
    for (let b = 6; b <= 8; b++) stepBeat(state, waitAll());
    assert.equal(state.turn, 8);
    assert.equal(state.players[2]!.demos, 2, 'Engineer must regenerate +1 demo on beat 8');

    // Advance beats 9..15 (tick reaches 300 = halftime!)
    for (let b = 9; b <= 15; b++) stepBeat(state, waitAll());
    assert.equal(state.tick, 300);
    assert.equal(state.period, 2);
    assert.equal(state.players[0]!.side, 1, 'Ends must swap at custom halfTicks=300');
    assert.deepEqual(state.flags[0].home, [37, 12], 'Flag 0 home swaps to (37,12)');
    assert.deepEqual(state.flags[1].home, [10, 11], 'Flag 1 home swaps to (10,11)');
    assert.equal(
      state.tiles[tileIndex(24, 11)]!.kind,
      'plank',
      'Built bridge across broken_river must persist across halftime!'
    );

    // Run remaining 15 beats to completion at tick 600
    for (let b = 16; b <= 30; b++) stepBeat(state, waitAll());
    assert.equal(state.tick, 600);
    assert.equal(state.done, true);
    assert.ok(checkInvariants(state).ok);
  });

  it('supports 3v3 (teamSize: 3) full match on broken_river with 6 seats, halftime end-swap, invariants, zero-leak obs, and CompiledTeamBot', () => {
    const [sp0, sp1] = spawnsForFamily('broken_river', 3);
    assert.deepEqual(sp0, [[13, 5], [14, 11], [13, 18]]);
    assert.deepEqual(sp1, [[34, 18], [33, 12], [34, 5]]);

    const init = createMatch(29, {
      family: 'broken_river',
      teamSize: 3,
      halfTicks: 300,
      limit: 600,
    });
    assert.equal(init.players.length, 6);
    assert.deepEqual(init.players.map((p) => p.kit), [
      'runner',
      'engineer',
      'interceptor',
      'runner',
      'engineer',
      'interceptor',
    ]);
    assert.deepEqual(init.players.map((p) => p.team), [0, 0, 0, 1, 1, 1]);

    const botA = compileTeamBot(DEFAULT_TEAM_BOT_CODE);
    const botB = compileTeamBot(DEFAULT_TEAM_BOT_CODE);
    assert.equal(botA.ok, true);
    assert.equal(botB.ok, true);

    let sawHalftimeSwap = false;
    const replay = runMatch(
      29,
      { family: 'broken_river', teamSize: 3, halfTicks: 300, limit: 600 },
      botA,
      botB,
      {
        onBeat: (state) => {
          const inv = checkInvariants(state);
          assert.equal(inv.ok, true, `3v3 invariant violation at tick ${state.tick}: ${inv.violations.join('; ')}`);
          assertZeroLeakTeamObservation(state, 0, observeTeam(state, 0));
          assertZeroLeakTeamObservation(state, 1, observeTeam(state, 1));
          if (state.tick === 300 && state.period === 2 && state.players[0]!.side === 1 && state.players[3]!.side === 0) {
            sawHalftimeSwap = true;
          }
        },
      }
    );

    assert.equal(sawHalftimeSwap, true, '3v3 match must swap ends cleanly at halftime');
    assert.equal(replay.frames.length, 30);
    assert.equal(replay.frames[0]!.players.length, 6);
    assert.equal(replay.frames[0]!.orders.length, 6);

    // Exact forkAtBeat parity on 3v3 replay
    const fork = forkAtBeat(replay, 10, {
      emberController: botA,
      tideController: botB,
    });
    assert.equal(fork.finalHash, replay.finalHash);

    botA.dispose();
    botB.dispose();
  });

  it('supports v3 Esports Upgrade: 4v4 teamSize, maxHp=2 shield-break tags, Beat-6 Overdrive Relic, stopOnFirstCapture, persistent-scar Bo5 rounds, and flag-progress tiebreak', () => {
    // 1. 4v4 broken_river geometry & default kits
    const [sp0, sp1] = spawnsForFamily('broken_river', 4);
    assert.deepEqual(sp0, [[13, 4], [13, 19], [14, 11], [13, 12]]);
    assert.deepEqual(sp1, [[34, 19], [34, 4], [33, 12], [34, 11]]);

    const state = createMatch(77, {
      family: 'broken_river',
      teamSize: 4,
      maxHp: 2,
      enablePowerups: true,
      powerupRound: 1,
      stopOnFirstCapture: true,
      halfTicks: 400,
      limit: 400,
      strictOrders: true,
    });
    assert.equal(state.players.length, 8);
    assert.deepEqual(state.players.map((p) => p.kit), [
      'runner', 'runner', 'engineer', 'interceptor',
      'runner', 'runner', 'engineer', 'interceptor',
    ]);
    assert.equal(state.players[0]!.hp, 2);
    assert.equal(state.players[0]!.maxHp, 2);

    const wait8 = () => Array.from({ length: 8 }, () => ({ command: { op: 'wait' as const } }));
    const orders8 = (ov: Record<number, SeatCommand>): SeatDecision[] => {
      const list = wait8();
      for (const [k, cmd] of Object.entries(ov)) list[Number(k)] = { command: cmd };
      return list;
    };

    // 2. maxHp=2 shield-break tag: 1st hit leaves carrier alive with flag & hp=1; 2nd hit KOs!
    for (let x = 14; x <= 21; x++) setTile(state, x, 11, 'grass', 0);
    placePlayer(state, 3, 15, 11, 'E'); // Ember Interceptor (seat 3)
    placePlayer(state, 0, 14, 11, 'E'); // Ember Runner (seat 0)
    placePlayer(state, 4, 16, 11, 'W'); // Tide Runner (seat 4) carrying Ember flag
    state.players[4]!.carrying = 0;
    state.flags[0].carrier = 4;
    state.flags[0].x = 16;
    state.flags[0].z = 11;
    invalidateViewCache(state);

    // Beat 1: Ember Interceptor lands 1st hit -> shield_break! Carrier keeps flag & hp drops 2 -> 1
    stepBeat(state, orders8({ 3: { op: 'tag', target: 4 } }));
    assert.equal(state.players[4]!.hp, 1, '1st hit on maxHp=2 must reduce hp to 1');
    assert.equal(state.players[4]!.carrying, 0, 'Shield-broken carrier must NOT drop flag on 1st hit');
    assert.equal(state.players[4]!.wait, 0, 'Shield-broken player must NOT respawn on 1st hit');
    assert.ok(state.events.some((e) => e.type === 'shield_break' && e.target === 4));
    assert.ok(state.players[3]!.tagCooldown > 0, 'Tagger still incurs tagCooldown on shield_break');

    // Verify flag-progress tiebreak recorded Tide's carry progress toward (37,12)
    const tbBeforeGoal = computeFlagProgressTiebreak(state);
    assert.equal(tbBeforeGoal.winner, 1, 'Tide carried flag closer than Ember (who has not carried yet)');
    assert.ok(tbBeforeGoal.tideBestDist < tbBeforeGoal.emberBestDist);

    // Beat 2: Ember Runner (seat 0) finishes off wounded 1-HP carrier -> KO & drop flag!
    placePlayer(state, 0, 15, 11, 'E');
    stepBeat(state, orders8({ 0: { op: 'tag', target: 4 } }));
    assert.equal(state.players[4]!.carrying, null, '2nd hit must drop flag');
    assert.ok(state.players[4]!.wait > 0, '2nd hit must KO and send to respawn');
    assert.ok(state.events.some((e) => e.type === 'tag' && e.actor === 0 && e.target === 4));

    // Beat 3: wait for seat 4 respawn -> hp restored to maxHp (2)
    stepBeat(state, wait8());
    assert.equal(state.players[4]!.wait, 0);
    assert.equal(state.players[4]!.hp, 2, 'Respawned player restores full maxHp');

    // 3. Advance to Beat 6 (turns 4, 5, 6) -> Overdrive Relic spawns at North (23, 4) for odd round 1!
    // Also have Engineer seat 2 build a bridge scar at (24, 11) so we verify it persists into Round 2!
    placePlayer(state, 2, 23, 11, 'E');
    stepBeat(state, orders8({ 2: { op: 'place', x: 24, z: 11 } })); // turn 4
    assert.equal(state.tiles[tileIndex(24, 11)]!.kind, 'plank');
    stepBeat(state, wait8()); // turn 5
    assert.equal(state.powerups.length, 0);
    stepBeat(state, wait8()); // turn 6 -> Overdrive Relic spawns!
    assert.equal(state.turn, 6);
    assert.equal(state.powerups.length, 1);
    assert.equal(state.powerups[0]!.x, 23);
    assert.equal(state.powerups[0]!.z, 4);
    assert.equal(state.powerups[0]!.active, true);
    assert.equal(observeSeat(state, 0).powerups.length, 1, 'Active powerup must be visible in observeSeat');

    // Wounded Runner seat 0 (hp=1) steps onto Relic at (23, 4) -> heals to hp=2, gets 5-beat Overdrive (+1 speed = 6!)
    state.players[0]!.hp = 1;
    placePlayer(state, 0, 22, 4, 'E');
    stepBeat(state, orders8({ 0: { op: 'go', x: 23, z: 4 } })); // turn 7
    assert.equal(state.powerups[0]!.active, false, 'Relic consumed on claim');
    assert.equal(state.players[0]!.hp, 2, 'Overdrive Relic heals claimer to full maxHp');
    assert.ok(state.players[0]!.overdriveTicks > 80, 'Overdrive lasts 5 beats (100 ticks minus elapsed sub-ticks)');
    assert.equal(observeSeat(state, 0).self.effectiveSpeed, 6, 'Overdrive Runner has speed 5 + 1 = 6');

    // Verify Overdrive Runner actually moves 6 tiles in 1 beat!
    for (let x = 14; x <= 21; x++) setTile(state, x, 4, 'grass', 0);
    placePlayer(state, 0, 14, 4, 'E');
    stepBeat(state, orders8({ 0: { op: 'go', x: 20, z: 4 } })); // 6 tiles!
    assert.equal(state.players[0]!.x, 20, 'Overdrive Runner must physically cover 6 tiles in 1 beat');

    // 4. stopOnFirstCapture: Ember scores -> round terminates immediately with state.done === true!
    placePlayer(state, 0, 11, 11, 'W');
    state.players[0]!.carrying = 1;
    state.flags[1].carrier = 0;
    state.flags[1].x = 11;
    state.flags[1].z = 11;
    invalidateViewCache(state);
    stepBeat(state, orders8({ 0: { op: 'go', x: 10, z: 11 } }));
    assert.equal(state.score[0], 1);
    assert.equal(state.done, true, 'stopOnFirstCapture must end round immediately on capture');
    assert.ok(state.tick < state.config.limit);
    assert.equal(computeFlagProgressTiebreak(state).winner, 0);
    assert.ok(checkInvariants(state).ok);

    // 5. createRoundFromPrevious: Round 2 swaps sides, resets state, preserves river bridge scar (24,11), and spawns Relic at South (24,19)!
    const round2 = createRoundFromPrevious(state);
    assert.equal(round2.tick, 0);
    assert.equal(round2.turn, 0);
    assert.equal(round2.done, false);
    assert.deepEqual(round2.score, [0, 0]);
    assert.equal(round2.config.swapSides, true);
    assert.equal(round2.config.powerupRound, 2);
    assert.equal(round2.players[0]!.side, 1, 'Round 2 swaps team sides');
    assert.equal(round2.tiles[tileIndex(24, 11)]!.kind, 'plank', 'Bridge scar from Round 1 persists into Round 2');
    assert.ok(checkInvariants(round2).ok);

    for (let b = 0; b < 6; b++) stepBeat(round2, wait8());
    assert.equal(round2.powerups.length, 1);
    assert.equal(round2.powerups[0]!.x, 24, 'Even round spawns Overdrive Relic at South (24, 19)');
    assert.equal(round2.powerups[0]!.z, 19);
    assert.ok(checkInvariants(round2).ok);
  });

  it('supports pureRules mode: uniform speed 4/3, universal tag on own half (1-beat cd), universal place/demo + regen, and zero smoke/bola/beacon/dig/look options', () => {
    const state = createMatch(88, {
      family: 'broken_river',
      teamSize: 4,
      pureRules: true,
      maxHp: 2, // pureRules forces maxHp=1 & enablePowerups=false
      enablePowerups: true,
      halfTicks: 400,
      limit: 400,
      strictOrders: true,
    });

    assert.equal(state.config.pureRules, true);
    assert.equal(state.config.maxHp, 1);
    assert.equal(state.config.enablePowerups, false);
    assert.equal(state.players.length, 8);

    const wait8 = () => Array.from({ length: 8 }, () => ({ command: { op: 'wait' as const } }));
    const orders8 = (ov: Record<number, SeatCommand>): SeatDecision[] => {
      const list = wait8();
      for (const [k, cmd] of Object.entries(ov)) list[Number(k)] = { command: cmd };
      return list;
    };

    // Every player has identical pure stats regardless of kit label
    for (let id = 0; id < 8; id++) {
      const p = state.players[id]!;
      assert.equal(p.hp, 1);
      assert.equal(p.maxHp, 1);
      assert.equal(p.planks, 2);
      assert.equal(p.demos, 2);
      assert.equal(p.beacons, 0);
      assert.equal(p.smokes, 0);

      const obs = observeSeat(state, id);
      assert.equal(obs.self.effectiveSpeed, 4);
      assert.equal(obs.self.visionRange, 10);
      // Zero look/smoke/bola/beacon/dig options
      for (const opt of obs.options) {
        assert.ok(
          !['look', 'smoke', 'bola', 'beacon', 'dig'].includes(opt.op),
          `Forbidden non-pure option '${opt.op}' emitted for seat ${id}`
        );
      }
    }

    // Carrying drops speed to 3 uniformly
    state.players[0]!.carrying = 1;
    state.flags[1].carrier = 0;
    state.flags[1].x = state.players[0]!.x;
    state.flags[1].z = state.players[0]!.z;
    invalidateViewCache(state);
    assert.equal(observeSeat(state, 0).self.effectiveSpeed, 3);
    state.players[0]!.carrying = null;
    state.flags[1].carrier = null;
    state.flags[1].x = state.flags[1].home[0];
    state.flags[1].z = state.flags[1].home[1];

    // Any player (even seat 0 'runner') can tag an empty-handed enemy on own half with tagRange=1 & 1-beat cooldown
    for (let x = 14; x <= 21; x++) setTile(state, x, 11, 'grass', 0);
    placePlayer(state, 0, 15, 11, 'E');
    placePlayer(state, 4, 16, 11, 'W');
    assert.ok(
      observeSeat(state, 0).options.some((o) => o.op === 'tag' && o.target === 4),
      'Any player must be able to tag empty-handed enemy on own half in pureRules'
    );
    stepBeat(state, orders8({ 0: { op: 'tag', target: 4 } })); // turn 1
    assert.equal(state.telemetry.tagsLanded[0], 1);
    assert.equal(state.players[4]!.last, 'Tagged');
    assert.ok(state.players[0]!.tagCooldown > 0 && state.players[0]!.tagCooldown <= BEAT, '1-beat tag cooldown');
    stepBeat(state, wait8()); // turn 2 -> cooldown cleared after 1 beat
    assert.equal(state.players[0]!.tagCooldown, 0);

    // Any player (even seat 0 'runner') can place and demo bridge planks on broken_river
    placePlayer(state, 0, 23, 11, 'E');
    assert.ok(observeSeat(state, 0).options.some((o) => o.op === 'place' && o.x === 24 && o.z === 11));
    stepBeat(state, orders8({ 0: { op: 'place', x: 24, z: 11 } })); // turn 3 (planks: 2 -> 1)
    assert.equal(state.tiles[tileIndex(24, 11)]!.kind, 'plank');
    assert.equal(state.players[0]!.planks, 1);

    assert.ok(observeSeat(state, 0).options.some((o) => o.op === 'demo' && o.x === 24 && o.z === 11));
    stepBeat(state, orders8({ 0: { op: 'demo', x: 24, z: 11 } })); // turn 4 (demos: 2 -> 1)
    assert.equal(state.tiles[tileIndex(24, 11)]!.kind, 'void');
    assert.equal(state.players[0]!.demos, 1);

    // Regen on broken_river pureRules: +1 plank on beat 5 (up to 4), +1 demo on beat 6 (up to 3), and NO powerup spawns!
    stepBeat(state, wait8()); // turn 5 -> planks 1 -> 2
    assert.equal(state.players[0]!.planks, 2, 'Universal +1 plank regen at beat 5');
    assert.equal(state.players[0]!.demos, 1);
    stepBeat(state, wait8()); // turn 6 -> demos 1 -> 2, zero powerups
    assert.equal(state.players[0]!.demos, 2, 'Universal +1 demo regen at beat 6');
    assert.equal(state.powerups.length, 0, 'Powerups stay disabled in pureRules');
    assert.ok(checkInvariants(state).ok);
  });

  it('maintains invariants across a full 2400-tick match on all 3 map families', () => {
    for (const family of ['twin_bridges', 'high_ridge', 'split_islands'] as const) {
      const replay = runMatch(
        17,
        { family, halfTicks: HALF_TICKS, limit: LIMIT },
        DEFAULT_TEAM_BOT_CODE,
        DEFAULT_TEAM_BOT_CODE,
        {
          onBeat: (state) => {
            const inv = checkInvariants(state);
            assert.equal(inv.ok, true, `Invariant violation on ${family} tick ${state.tick}: ${inv.violations.join('; ')}`);
          },
        }
      );
      assert.equal(replay.frames.length, LIMIT / BEAT);
      assert.equal(replay.finalHash.length, 16);
    }
  });
});
