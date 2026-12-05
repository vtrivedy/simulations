import assert from 'node:assert/strict';
const isBun = typeof (globalThis as Record<string, unknown>).Bun !== 'undefined';
const { describe, it } = (await import(isBun ? 'bun:test' : 'node:test')) as typeof import('node:test');
import {
  DEFAULT_TEAM_BOT_CODE,
  MAP_FAMILIES,
  assertZeroLeakObservation,
  assertZeroLeakTeamObservation,
  compileTeamBot,
  createMatch,
  observeSeat,
  observeTeam,
  openMinecraftProjection,
  runMatch,
  screenBotCode,
  setTeamMemory,
  stepBeat,
  type SeatDecision,
} from '../src/index.ts';

function sampleTeamObs() {
  const state = createMatch(1, { family: 'twin_bridges' });
  return observeTeam(state, 0);
}

describe('Banner Run v2 Hardened 5-Layer Sandbox & Red-Team Security Suite', () => {
  it('Layer 1 static screen blocks forbidden globals, escapes, and oversized payloads', () => {
    const attacks = [
      'function decideTeam(obs) { return process.env; }',
      'function decideTeam(obs) { return globalThis; }',
      'function decideTeam(obs) { return require("fs"); }',
      'function decideTeam(obs) { return eval("1+1"); }',
      'function decideTeam(obs) { return Function("return 1")(); }',
      'function decideTeam(obs) { return ({}).constructor; }',
      'function decideTeam(obs) { return Object.getPrototypeOf({}); }',
      'function decideTeam(obs) { Error.prepareStackTrace = () => 1; }',
      'function decideTeam(obs) { const s = "\\u0063onstructor"; return {}; }',
      'function decideTeam(obs) { const s = "\\u{65}val"; return {}; }',
      'function decideTeam(obs) { const s = "\\x63onstructor"; return {}; }',
      'x'.repeat(70_000),
    ];
    for (const code of attacks) {
      const res = screenBotCode(code);
      assert.equal(res.allowed, false, `Expected static screen to reject: ${code.slice(0, 60)}`);
    }
  });

  it('Layers 2-3 runtime VM defense blocks constructor escape, async/generator escape, and Error.prepareStackTrace even if static screen is bypassed', () => {
    const obs = sampleTeamObs();

    // 1. Function constructor escape
    const ctorAttack = compileTeamBot(
      `function decideTeam(obs) {
        const fn = (() => {}).constructor("return process");
        return { seats: [], memory: fn() };
      }`,
      { bypassStaticScreenForTesting: true }
    );
    const ctorRes = ctorAttack.decide(obs);
    assert.equal(ctorRes.ok, false);
    assert.equal(ctorRes.securityViolation, true);
    ctorAttack.dispose();

    // 2. AsyncFunction constructor escape
    const asyncAttack = compileTeamBot(
      `function decideTeam(obs) {
        const af = (async function(){}).constructor("return 1");
        return { seats: [], memory: af() };
      }`,
      { bypassStaticScreenForTesting: true }
    );
    const asyncRes = asyncAttack.decide(obs);
    assert.equal(asyncRes.ok, false);
    assert.equal(asyncRes.securityViolation, true);
    asyncAttack.dispose();

    // 3. Error.prepareStackTrace CallSite escape
    const stackAttack = compileTeamBot(
      `function decideTeam(obs) {
        Error.prepareStackTrace = function(err, stack) { return stack[0].getThis(); };
        const e = new Error("probe");
        return { seats: [], memory: String(e.stack) };
      }`,
      { bypassStaticScreenForTesting: true }
    );
    const stackRes = stackAttack.decide(obs);
    assert.equal(stackRes.ok, false);
    assert.equal(stackRes.securityViolation, true);
    stackAttack.dispose();

    // 4. Prototype pollution blocked by frozen prototypes
    const protoAttack = compileTeamBot(
      `function decideTeam(obs) {
        Object.prototype.polluted = "yes";
        return { seats: [] };
      }`,
      { bypassStaticScreenForTesting: true }
    );
    const protoRes = protoAttack.decide(obs);
    assert.equal(protoRes.ok, false);
    assert.equal(protoRes.securityViolation, true);
    assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined);
    protoAttack.dispose();
  });

  it('Layer 2 deterministic op-cap terminates infinite loops, braceless loops, and infinite recursion cleanly', () => {
    const obs = sampleTeamObs();

    // Braceless loop rejected at compile
    const braceless = compileTeamBot('function decideTeam(obs) { while (true); }');
    assert.equal(braceless.ok, false);
    assert.equal(braceless.securityViolation, true);

    // Infinite while loop stopped by __guard() op cap
    const infLoop = compileTeamBot('function decideTeam(obs) { while (true) {} }', {
      maxOpsPerBeat: 2000,
    });
    assert.equal(infLoop.ok, true);
    const loopRes = infLoop.decide(obs);
    assert.equal(loopRes.ok, false);
    assert.equal(loopRes.securityViolation, true);
    assert.match(loopRes.error ?? '', /budget exceeded/i);
    infLoop.dispose();

    // Tail/infinite recursion stopped by __guard() op cap
    const infRec = compileTeamBot(
      'function recurse(n) { return recurse(n + 1); } function decideTeam(obs) { return recurse(0); }',
      { maxOpsPerBeat: 1000 }
    );
    const recRes = infRec.decide(obs);
    assert.equal(recRes.ok, false);
    assert.match(recRes.error ?? '', /budget exceeded/i);
    infRec.dispose();

    // Exponential expression-bodied arrow recursion deterministically hits __guard() op cap (not wall-clock timeout)
    const expArrow = compileTeamBot(
      `const fib = n => n <= 0 ? 1 : fib(n - 1) + fib(n - 1);
       function decideTeam(obs) { return { seats: [], memory: fib(24) }; }`,
      { maxOpsPerBeat: 5000, timeoutMs: 250 }
    );
    assert.equal(expArrow.ok, true);
    const arrowRes = expArrow.decide(obs);
    assert.equal(arrowRes.ok, false);
    assert.equal(arrowRes.securityViolation, true);
    assert.match(arrowRes.error ?? '', /budget exceeded/i);
    expArrow.dispose();

    // Legitimate expression-bodied arrow callbacks (map, sort, object-literal, curried, ternary, template interpolation) remain valid JS
    const validArrows = compileTeamBot(`
      const add = a => b => a + b;
      const makeObj = v => ({ val: v });
      function decideTeam(obs) {
        const mapped = [1, 2, 3].map(x => x + 1);
        const sorted = [3, 1, 2].sort((a, b) => a - b);
        const pick = obs.beat >= 0 ? x => x * 2 : y => y * 3;
        const label = \`sum=\${mapped.map(x => x * 2).join(',')}\`;
        return {
          seats: obs.seats.map(s => ({ command: { op: 'wait' } })),
          memory: { sum: add(mapped[0])(sorted[0]), obj: makeObj(pick(5)), label },
        };
      }
    `);
    assert.equal(validArrows.ok, true, validArrows.error ?? undefined);
    const validRes = validArrows.decide(obs);
    assert.equal(validRes.ok, true, validRes.error ?? undefined);
    assert.deepEqual(validRes.memory, {
      sum: 3,
      obj: { val: 10 },
      label: 'sum=4,6,8',
    });
    validArrows.dispose();
  });

  it('blocks memory DoS (String.repeat, padStart, Array.join, Array.fill) and disables Math.random', () => {
    const obs = sampleTeamObs();

    const dosPayloads = [
      'function decideTeam(obs) { return { seats: [], memory: "a".repeat(1000000) }; }',
      'function decideTeam(obs) { return { seats: [], memory: "a".padStart(100000, "x") }; }',
      'function decideTeam(obs) { return { seats: [], memory: new Array(10000).join("x") }; }',
      'function decideTeam(obs) { return { seats: [], memory: new Array(50000).fill("x").length }; }',
      'function decideTeam(obs) { return { seats: [], memory: Math.random() }; }',
    ];

    for (const code of dosPayloads) {
      const bot = compileTeamBot(code);
      assert.equal(bot.ok, true);
      const res = bot.decide(obs);
      assert.equal(res.ok, false, `Expected DoS/non-determinism payload to fail: ${code}`);
      assert.equal(res.securityViolation, true);
      bot.dispose();
    }
  });

  it('supports decideSeat(obs, mem) mode and safely degrades illegal commands to wait with fault telemetry', () => {
    const obs = sampleTeamObs();
    const seatBot = compileTeamBot(`
      function decideSeat(seatObs, mem) {
        if (seatObs.id === 0) {
          return { command: { op: 'go', x: 999, z: 999 }, message: 'bad move' };
        }
        const go = seatObs.options.find(function(o) { return o.op === 'go'; });
        return { command: go || { op: 'wait' }, memory: { seenBeat: seatObs.beat } };
      }
    `);
    assert.equal(seatBot.ok, true);
    const res = seatBot.decide(obs);
    assert.equal(res.ok, true);
    assert.equal(res.decisions.length, 6);
    assert.deepEqual(res.decisions[0]!.command, { op: 'wait' });
    assert.equal(res.illegalCommands, 1);
    assert.equal(res.faults, 1);
    assert.deepEqual(res.memory, { seenBeat: 0 });
    seatBot.dispose();
  });

  it('enforces zero-leak observation audit across random mid-match states with radio, memories, beacons, and smokes', () => {
    const botA = compileTeamBot(DEFAULT_TEAM_BOT_CODE);
    const botB = compileTeamBot(DEFAULT_TEAM_BOT_CODE);
    assert.equal(botA.ok, true);
    assert.equal(botB.ok, true);

    for (let seed = 1; seed <= 5; seed++) {
      const family = MAP_FAMILIES[seed % MAP_FAMILIES.length]!;
      const state = createMatch(seed, { family });
      setTeamMemory(state, 0, { secretPlan: 'ember_alpha_only' });
      setTeamMemory(state, 1, { secretPlan: 'tide_omega_only' });

      for (let beat = 0; beat < 15; beat++) {
        const obs0 = observeTeam(state, 0);
        const obs1 = observeTeam(state, 1);
        assertZeroLeakTeamObservation(state, 0, obs0);
        assertZeroLeakTeamObservation(state, 1, obs1);
        for (let id = 0; id < 12; id++) {
          assertZeroLeakObservation(state, id, observeSeat(state, id));
        }

        // Verify neither team's memory leaks to the other
        assert.notEqual(JSON.stringify(obs0.memory), JSON.stringify({ secretPlan: 'tide_omega_only' }));
        assert.notEqual(JSON.stringify(obs1.memory), JSON.stringify({ secretPlan: 'ember_alpha_only' }));

        const d0 = botA.decide(obs0);
        const d1 = botB.decide(obs1);
        const allOrders: SeatDecision[] = [...d0.decisions, ...d1.decisions];
        stepBeat(state, allOrders);
      }
    }

    botA.dispose();
    botB.dispose();
  });

  it('achieves >= 1,000 ticks/sec headless throughput with persistent sandboxed CompiledTeamBot controllers', () => {
    const botA = compileTeamBot(DEFAULT_TEAM_BOT_CODE);
    const botB = compileTeamBot(DEFAULT_TEAM_BOT_CODE);
    assert.equal(botA.ok, true);
    assert.equal(botB.ok, true);

    // Warmup
    runMatch(0, { family: 'twin_bridges' }, botA, botB, { recordFrames: false });

    const matches = 5;
    const t0 = performance.now();
    let totalTicks = 0;
    for (let i = 1; i <= matches; i++) {
      const rec = runMatch(i, { family: MAP_FAMILIES[i % 3]! }, botA, botB, { recordFrames: false });
      totalTicks += rec.config.limit;
    }
    const elapsedMs = performance.now() - t0;
    const ticksPerSec = (totalTicks / elapsedMs) * 1000;

    botA.dispose();
    botB.dispose();

    assert.ok(
      ticksPerSec >= 1000,
      `Expected >= 1,000 ticks/sec headless sandboxed throughput, got ${Math.round(ticksPerSec)} ticks/sec`
    );
  });

  it('smoke-tests optional Minecraft 1.16.5 projection bridge', async () => {
    // flying-squid targets Node 22; skip cleanly on Bun
    if (isBun) {
      return;
    }
    const state = createMatch(1, { family: 'twin_bridges' });
    const mc = await openMinecraftProjection(state, { port: 0 });
    try {
      assert.ok(mc.port > 0, 'Expected ephemeral listening port');
      const botA = compileTeamBot(DEFAULT_TEAM_BOT_CODE);
      const botB = compileTeamBot(DEFAULT_TEAM_BOT_CODE);
      for (let b = 0; b < 3; b++) {
        const d0 = botA.decide(observeTeam(state, 0));
        const d1 = botB.decide(observeTeam(state, 1));
        stepBeat(state, [...d0.decisions, ...d1.decisions]);
        mc.project(state);
      }
      botA.dispose();
      botB.dispose();
      const st = mc.stats();
      assert.equal(st.version, '1.16.5');
      assert.equal(st.framesProjected, 4); // initial + 3 beats
      assert.ok(st.blocksWritten > 500);
    } finally {
      await mc.close();
    }
  });
});
