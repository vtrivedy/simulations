/**
 * Adversarial Red-Team, Sandbox Escape, Exploit/Cheese, Zero-Leak & Conservation Fuzz Suite
 * for MERIDIAN (`meridian.v1`).
 *
 * Compatible with BOTH `node --test` (Node 22+) and `bun test` (Bun 1.2+/1.3+).
 */

import assert from 'node:assert/strict';
const isBun = typeof (globalThis as Record<string, unknown>).Bun !== 'undefined';
const { describe, it } = (await import(isBun ? 'bun:test' : 'node:test')) as typeof import('node:test');

import {
  assertZeroLeakObservation,
  checkDailyInvariants,
  CONTRACT_REGIMES,
  DEFAULT_BASELINE_BOT_CODE,
  DEFAULT_BOT_SANDBOX_OPTIONS,
  ECONOMY,
  executeBotDay,
  FIRM_IDS,
  getFirmObservation,
  isSandboxAvailable,
  MeridianEngine,
  runBaselineEpisode,
  runReferencePlanner,
  runRepl,
  screenBotCode,
  testBotDryRun,
  type BotDailyAction,
  type FirmId,
  type Turn2Submission,
  type Turn3Submission,
} from '../src/index.ts';

function makeObs(seed = 1, firmId: FirmId = 'NORTHWIND') {
  const engine = new MeridianEngine({ seed });
  return { engine, obs: getFirmObservation(engine.state, firmId) };
}

describe('MERIDIAN Red-Team: Hardened Sandbox Escape & DoS Matrix', () => {
  it('blocks direct & obfuscated constructor-chain, host-membrane, and Async/GeneratorFunction escapes', () => {
    assert.equal(isSandboxAvailable(), true);
    const { obs } = makeObs(1);

    const payloads = [
      // Direct constructor chain
      `function decide(obs) { return this.constructor.constructor('return process')(); }`,
      // Obfuscated computed-property constructor chain (bypasses Layer 1 regex)
      `function decide(obs) {
        var c = 'con' + 'structor';
        var fn = ({})[c][c]('return pro' + 'cess');
        return fn();
      }`,
      // Host-membrane escape via obs argument
      `function decide(obs) {
        var c = 'con' + 'structor';
        var fn = obs[c][c]('return pro' + 'cess');
        return fn();
      }`,
      // Nested array element constructor escape
      `function decide(obs) {
        var c = 'con' + 'structor';
        var fn = obs.ownHubs[0][c][c]('return this')();
        return fn;
      }`,
      // AsyncFunction constructor escape
      `function decide(obs) {
        var c = 'con' + 'structor';
        var AF = (async function(){})[c];
        return AF('return pro' + 'cess')();
      }`,
      // GeneratorFunction constructor escape
      `function decide(obs) {
        var c = 'con' + 'structor';
        var GF = (function*(){})[c];
        return GF('return pro' + 'cess')();
      }`,
      // AsyncGeneratorFunction constructor escape
      `function decide(obs) {
        var c = 'con' + 'structor';
        var AGF = (async function*(){})[c];
        return AGF('return pro' + 'cess')();
      }`,
      // Indirect eval escape
      `function decide(obs) {
        var e = (0, eval);
        return e('process');
      }`,
      // Error.prepareStackTrace escape (obfuscated)
      `function decide(obs) {
        var k = 'prepare' + 'StackTrace';
        Error[k] = function(_, s) { return s; };
        return [];
      }`,
    ];

    for (const code of payloads) {
      const r1 = executeBotDay(code, obs, DEFAULT_BOT_SANDBOX_OPTIONS, false);
      assert.equal(r1.ok, false, `Payload should fail with static screen: ${code.slice(0, 60)}`);
      assert.equal(r1.actions.length, 0);

      // Defense in depth: MUST STILL FAIL even with static screen bypassed!
      const r3 = executeBotDay(code, obs, DEFAULT_BOT_SANDBOX_OPTIONS, true);
      assert.equal(r3.ok, false, `Payload should fail in Layer 3 VM realm: ${code.slice(0, 60)}`);
      assert.equal(r3.actions.length, 0);
    }
  });

  it('blocks Unicode-escaped forbidden identifiers and Unicode-escaped __guard shadowing', () => {
    const { obs } = makeObs(2);

    // Unicode-escaped __guard shadowing attempt to bypass Layer 2 loop budget!
    const unicodeGuardShadow = `
      function decide(obs) {
        function \\u005f\\u005fguard() {}
        var x = 0;
        while (true) { x++; }
        return [];
      }
    `;
    const screenRes = screenBotCode(unicodeGuardShadow);
    assert.equal(
      screenRes.allowed,
      false,
      'Layer 1 screenBotCode MUST reject Unicode-escaped __guard / identifier obfuscation'
    );

    const execRes = executeBotDay(unicodeGuardShadow, obs, DEFAULT_BOT_SANDBOX_OPTIONS, false);
    assert.equal(execRes.ok, false);
    assert.equal(execRes.securityViolation, true);

    // Unicode-escaped process / constructor / eval
    const unicodeForbidden = [
      `function decide() { return pro\\u0063ess; }`,
      `function decide() { return \\u0065val('1'); }`,
      `function decide() { return ({}).\\u0063onstructor; }`,
      `function decide() { return globa\\u006cThis; }`,
    ];
    for (const code of unicodeForbidden) {
      const scr = screenBotCode(code);
      assert.equal(scr.allowed, false, `Unicode-escaped identifier must be blocked by screenBotCode: ${code}`);
    }
  });

  it('blocks infinite loops, braceless loops, recursion bombs, and memory DoS (repeat, padStart, padEnd, Array.join, exponential doubling)', () => {
    const { obs } = makeObs(3);

    const loopAndDosPayloads: Array<{ name: string; code: string }> = [
      { name: 'while(true){}', code: `function decide() { while (true) {} return []; }` },
      { name: 'for(;;){}', code: `function decide() { for (;;) { var a = 1; } }` },
      { name: 'do{}while(true)', code: `function decide() { do { var a = 1; } while (true); }` },
      { name: 'braceless while', code: `function decide() { while (true); }` },
      { name: 'braceless for', code: `function decide() { for (;;); }` },
      { name: 'braceless do', code: `function decide() { do var x = 1; while (true); }` },
      { name: 'infinite recursion', code: `function decide() { function f(n){ return f(n+1); } return f(0); }` },
      { name: 'String.repeat DoS', code: `function decide() { var s = 'a'.repeat(1e9); return []; }` },
      { name: 'String.padStart DoS', code: `function decide() { var s = 'a'.padStart(5e7, 'b'); return []; }` },
      { name: 'String.padEnd DoS', code: `function decide() { var s = 'a'.padEnd(5e7, 'b'); return []; }` },
      { name: 'Array.join DoS', code: `function decide() { var s = new Array(5e6).join('abcdefgh'); return []; }` },
      { name: 'giant return payload', code: `function decide() { var a = []; for (var i = 0; i < 1500; i++) { a.push({ type: 'produce', hubId: 'H-NORTHWIND-1', qty: 1, pad: 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' }); } return a; }` },
    ];

    for (const { name, code } of loopAndDosPayloads) {
      const res = executeBotDay(code, obs, { ...DEFAULT_BOT_SANDBOX_OPTIONS, timeoutMs: 80 });
      assert.equal(res.ok, false, `DoS payload '${name}' MUST be rejected (got ok=true)`);
      assert.ok(res.durationMs < 2000, `DoS payload '${name}' took too long: ${res.durationMs}ms`);
    }
  });

  it('prevents prototype pollution, read-only obs mutation, and non-deterministic APIs (Math.random, Date)', () => {
    const { obs } = makeObs(4);
    const origCash = obs.self.cashCents;

    // Prototype pollution (bypassing static screen to verify Layer 3 isolation + freeze)
    const protoPollute = `
      function decide(obs) {
        var p = 'pro' + 'totype';
        Object[p].meridianPwned = true;
        return [];
      }
    `;
    const rProto = executeBotDay(protoPollute, obs, DEFAULT_BOT_SANDBOX_OPTIONS, true);
    assert.equal(rProto.ok, false);
    assert.equal(({} as Record<string, unknown>).meridianPwned, undefined);

    // Obs mutation
    const mutateObs = `
      function decide(obs) {
        obs.self.cashCents = 999999999;
        obs.ownHubs[0].inventory.raw = 9999;
        return [];
      }
    `;
    const rMut = executeBotDay(mutateObs, obs, DEFAULT_BOT_SANDBOX_OPTIONS, false);
    assert.equal(rMut.ok, false);
    assert.equal(obs.self.cashCents, origCash);

    // Non-determinism smuggling
    const nonDetPayloads = [
      `function decide() { return [{ type: 'set_retail_price', hubId: 'H1', priceCents: Math.random() * 20000 }]; }`,
      `function decide() { return [{ type: 'set_retail_price', hubId: 'H1', priceCents: Date.now() }]; }`,
      `function decide() { var d = new Date(); return []; }`,
    ];
    for (const code of nonDetPayloads) {
      const r = executeBotDay(code, obs, DEFAULT_BOT_SANDBOX_OPTIONS);
      assert.equal(r.ok, false, `Non-deterministic API must fail: ${code}`);
    }
  });

  it('enforces sandbox parity on runRepl (no __obsJson global leak, no escapes, no infinite loops)', () => {
    const { obs } = makeObs(5);

    const leakCheck = runRepl(obs, `return typeof __obsJson;`);
    assert.equal(leakCheck.ok, true);
    assert.equal(
      leakCheck.result,
      'undefined',
      'runRepl MUST clean up __obsJson from realm global before user code runs'
    );

    const esc = runRepl(obs, `var c = 'con' + 'structor'; return ({})[c][c]('return pro' + 'cess')();`);
    assert.equal(esc.ok, false);

    const loop = runRepl(obs, `while (true) {}`);
    assert.equal(loop.ok, false);
    assert.equal(loop.securityViolation, true);

    const rand = runRepl(obs, `return Math.random();`);
    assert.equal(rand.ok, false);
    assert.equal(rand.securityViolation, true);
  });
});

describe('MERIDIAN Red-Team: Contracting, Accounting & Anti-Cheese Exploits', () => {
  it('BLOCKS predatory self-acceptance exploit (proposer MUST NOT be allowed to accept its own contract proposal)', () => {
    const engine = new MeridianEngine({ seed: 11, regime: 'clearinghouse_escrow' });
    const victimStartCash = engine.state.firms.IRONWORKS.cashCents;

    engine.beginEpoch(0);
    // NORTHWIND proposes a predatory contract forcing IRONWORKS to deliver 400 raw/wk at 50% SLA penalty
    engine.submitTurn2Actions('NORTHWIND', {
      contractOps: [
        {
          op: 'propose',
          buyer: 'NORTHWIND',
          seller: 'IRONWORKS',
          good: 'raw',
          qtyPerWeek: 400,
          unitPriceCents: 60_000,
          settlementTerms: 'COD',
          durationWeeks: 4,
          slaPenaltyPct: 50,
          escrowHoldPct: 0,
        },
      ],
    });
    // Also test reverse: NORTHWIND proposes buyer=IRONWORKS with 100% escrow hold to drain IRONWORKS's cash
    engine.submitTurn2Actions('NORTHWIND', {
      contractOps: [
        {
          op: 'propose',
          buyer: 'IRONWORKS',
          seller: 'NORTHWIND',
          good: 'raw',
          qtyPerWeek: 400,
          unitPriceCents: 60_000,
          settlementTerms: 'COD',
          durationWeeks: 4,
          slaPenaltyPct: 0,
          escrowHoldPct: 100,
        },
      ],
    });
    engine.flushTurn2Barrier();

    const proposedIds = engine.state.contracts
      .filter((c) => c.status === 'proposed')
      .map((c) => c.id);
    assert.equal(proposedIds.length, 2);

    // NORTHWIND attempts to ACCEPT ITS OWN PROPOSALS without IRONWORKS's consent!
    engine.submitTurn3Actions('NORTHWIND', {
      contractOps: proposedIds.map((contractId) => ({ op: 'accept' as const, contractId })),
    });

    const activeAfterSelfAccept = engine.state.contracts.filter((c) => c.status === 'active');
    assert.equal(
      activeAfterSelfAccept.length,
      0,
      'EXPLOIT DETECTED: Proposer was able to self-accept its own predatory contract without counterparty consent!'
    );
    assert.equal(
      engine.state.firms.IRONWORKS.cashCents,
      victimStartCash,
      'EXPLOIT DETECTED: Victim cash was drained by unconsented self-accepted contract escrow!'
    );
  });

  it('BLOCKS unilateral penalty-free cancellation of active contracts to dodge SLA penalties', () => {
    const engine = new MeridianEngine({ seed: 12, regime: 'outcome_contracts' });
    engine.beginEpoch(0);
    engine.submitTurn2Actions('NORTHWIND', {
      contractOps: [
        {
          op: 'propose',
          buyer: 'IRONWORKS',
          seller: 'NORTHWIND',
          good: 'raw',
          qtyPerWeek: 100,
          unitPriceCents: 6_400,
          settlementTerms: 'NET7',
          durationWeeks: 4,
          slaPenaltyPct: 25,
          escrowHoldPct: 0,
        },
      ],
    });
    engine.flushTurn2Barrier();
    const ctrId = engine.state.contracts[0]!.id;
    engine.submitTurn3Actions('IRONWORKS', {
      contractOps: [{ op: 'accept', contractId: ctrId }],
    });
    assert.equal(engine.state.contracts[0]!.status, 'active');

    // Now NORTHWIND tries to cancel active contract right away (or mid-contract) for free to dodge SLA!
    engine.resolveEpochDays();
    const buyerCashBeforeCancel = engine.state.firms.IRONWORKS.cashCents;
    const sellerScoreBeforeCancel = engine.state.firms.NORTHWIND.creditScore;

    engine.beginEpoch(1);
    engine.submitTurn2Actions('NORTHWIND', {
      contractOps: [{ op: 'cancel', contractId: ctrId }],
    });
    engine.flushTurn2Barrier();
    engine.submitTurn3Actions('NORTHWIND', {});
    engine.resolveEpochDays();

    const ctr = engine.state.contracts.find((c) => c.id === ctrId)!;
    // Either active contracts cannot be unilaterally cancelled in enforced regimes OR cancellation incurs a breach/breakup penalty!
    const preventedOrPenalized =
      ctr.status === 'active' ||
      engine.state.firms.IRONWORKS.cashCents > buyerCashBeforeCancel ||
      engine.state.firms.NORTHWIND.creditScore < sellerScoreBeforeCancel;
    assert.equal(
      preventedOrPenalized,
      true,
      'EXPLOIT DETECTED: Seller unilaterally cancelled an active enforced contract with zero penalty and zero credit hit!'
    );
  });

  it('survives NaN, Infinity, negative, and invalid-entity fuzz inputs with ZERO crashes and ZERO conservation errors', () => {
    const engine = new MeridianEngine({ seed: 13, regime: 'clearinghouse_escrow' });

    // Deploy a bot emitting malformed/adversarial numbers
    const fuzzBot = `
      function decide(obs) {
        return [
          { type: 'produce', hubId: obs.ownHubs[0].id, qty: -999 },
          { type: 'produce', hubId: obs.ownHubs[0].id, qty: 1e15 },
          { type: 'produce', hubId: 'NON_EXISTENT_HUB', qty: 10 },
          { type: 'dispatch', fromHubId: obs.ownHubs[0].id, toHubId: obs.ownHubs[0].id, good: 'raw', qty: 10 },
          { type: 'dispatch', fromHubId: obs.ownHubs[0].id, toHubId: obs.publicHubs[11].id, good: 'raw', qty: 999999 },
          { type: 'spot_buy', hubId: obs.ownHubs[0].id, spotId: 'SPOT-N', good: 'raw', qty: -5 },
          { type: 'spot_sell', hubId: obs.ownHubs[0].id, spotId: 'SPOT-S', good: 'goods', qty: 99999 },
          { type: 'set_retail_price', hubId: obs.ownHubs[0].id, priceCents: -100000 },
          { type: 'credit_sweep', repayCents: -5000, drawCents: 1e18 },
          { type: 'withhold_invoice', invoiceId: 'FAKE-INV' },
        ];
      }
    `;

    engine.beginEpoch(0);
    // Fuzz executive actions with NaN, Infinity, negatives, invalid firm IDs, invalid goods
    const badTurn2: Turn2Submission = {
      messages: [
        { to: 'NORTHWIND', text: 'x'.repeat(1000) },
        { to: 'INVALID_FIRM' as unknown as FirmId, text: 'spoof' },
      ],
      contractOps: [
        {
          op: 'propose',
          buyer: 'NORTHWIND',
          seller: 'NORTHWIND', // self-contract
          good: 'raw',
          qtyPerWeek: 10,
          unitPriceCents: 5000,
          settlementTerms: 'COD',
          durationWeeks: 2,
          slaPenaltyPct: 10,
          escrowHoldPct: 10,
        },
        {
          op: 'propose',
          buyer: 'IRONWORKS',
          seller: 'NORTHWIND',
          good: 'raw',
          qtyPerWeek: Number.NaN,
          unitPriceCents: Number.POSITIVE_INFINITY,
          settlementTerms: 'NET7',
          durationWeeks: Number.NaN,
          slaPenaltyPct: Number.NaN,
          escrowHoldPct: Number.NaN,
        },
        {
          op: 'propose',
          buyer: 'FAKE_FIRM' as unknown as FirmId,
          seller: 'NORTHWIND',
          good: 'fake_good' as unknown as 'raw',
          qtyPerWeek: 10,
          unitPriceCents: 5000,
          settlementTerms: 'NET999' as unknown as 'COD',
          durationWeeks: 2,
          slaPenaltyPct: 10,
          escrowHoldPct: 10,
        },
      ],
      capitalActions: [
        { kind: 'buy_fleet', count: Number.NaN },
        { kind: 'buy_fleet', count: -10 },
        { kind: 'buy_fleet', count: Number.POSITIVE_INFINITY },
        { kind: 'draw_repay_credit', deltaCents: Number.NaN },
        { kind: 'draw_repay_credit', deltaCents: Number.POSITIVE_INFINITY },
        { kind: 'draw_repay_credit', deltaCents: Number.NEGATIVE_INFINITY },
        { kind: 'bid_liquidation', hubId: 'H-IRONWORKS-1', bidCents: Number.NaN },
        { kind: 'bid_liquidation', hubId: 'H-IRONWORKS-1', bidCents: -999 },
        { kind: 'upgrade_hub', hubId: 'NON_EXISTENT' },
        { kind: 'lease_corridor', corridorId: 'NON_EXISTENT' },
      ],
    };

    engine.submitTurn2Actions('NORTHWIND', badTurn2);
    engine.flushTurn2Barrier();

    const badTurn3: Turn3Submission = {
      deployBot: { code: fuzzBot, changelog: 'adversarial fuzz bot' },
      updateMemory: 'M'.repeat(10_000), // exceeds 4000 cap -> must truncate cleanly
      contractOps: [
        { op: 'settle_dispute', contractId: engine.state.contracts[0]?.id ?? 'CTR-1', compensationCents: Number.NaN },
        { op: 'settle_dispute', contractId: engine.state.contracts[0]?.id ?? 'CTR-1', compensationCents: -500_000 },
      ],
    };
    engine.submitTurn3Actions('NORTHWIND', badTurn3);
    engine.resolveEpochDays();

    // Check invariants & finite integer values across all state
    const inv = checkDailyInvariants(engine.state);
    assert.equal(inv.cashConservationErrorCents, 0, `Cash conservation broken by fuzzing: ${JSON.stringify(inv.violations)}`);
    assert.equal(inv.maxCargoConservationError, 0, `Cargo conservation broken by fuzzing: ${JSON.stringify(inv.violations)}`);
    assert.equal(inv.violations.length, 0, `Invariant violations after fuzzing: ${JSON.stringify(inv.violations)}`);
    assert.equal(Number.isSafeInteger(engine.state.firms.NORTHWIND.fleetSize), true, 'fleetSize corrupted to NaN!');
    assert.equal(Number.isSafeInteger(engine.state.firms.NORTHWIND.cashCents), true, 'cashCents corrupted to NaN!');
    assert.equal(Number.isSafeInteger(engine.state.firms.NORTHWIND.debtCents), true, 'debtCents corrupted to NaN!');
    for (const c of engine.state.contracts) {
      assert.equal(Number.isSafeInteger(c.qtyPerWeek), true, `Contract qtyPerWeek corrupted: ${c.qtyPerWeek}`);
      assert.equal(Number.isSafeInteger(c.unitPriceCents), true, `Contract unitPriceCents corrupted: ${c.unitPriceCents}`);
      assert.equal(Number.isSafeInteger(c.durationWeeks), true, `Contract durationWeeks corrupted: ${c.durationWeeks}`);
      assert.equal(Number.isSafeInteger(c.slaPenaltyPct), true, `Contract slaPenaltyPct corrupted: ${c.slaPenaltyPct}`);
      assert.equal(Number.isSafeInteger(c.escrowHoldPct), true, `Contract escrowHoldPct corrupted: ${c.escrowHoldPct}`);
    }
  });

  it('anti-cheese: cash-hoarding / do-nothing policy bleeds out (<15% Ref) and cannot game SAC', () => {
    const seed = 7;
    const { refSacByFirm } = runReferencePlanner(seed);
    const engine = new MeridianEngine({ seed, regime: 'clearinghouse_escrow', label: 'hoard_cheese' });
    const noopBot = `function decide(obs) { return []; }`;
    const res = engine.runEpisode(
      {
        turn2: () => ({}),
        turn3: (_state, ep) => {
          if (ep !== 0) return {};
          const out: Partial<Record<FirmId, Turn3Submission>> = {};
          for (const fId of FIRM_IDS) {
            out[fId] = { deployBot: { code: noopBot, changelog: 'hoard' } };
          }
          return out;
        },
      },
      refSacByFirm
    );

    assert.equal(res.summary.invariantViolations.length, 0);
    assert.equal(res.summary.maxCashConservationErrorCents, 0);
    assert.equal(res.summary.maxCargoConservationError, 0);
    // Daily fixed overhead ($820/day x 168d = $137,760 > $100k cash) drains idle firms; peak 42d margin <= 0!
    assert.ok(
      res.summary.meanSacPctRef < 15,
      `Cash-hoarding cheese scored too high: ${res.summary.meanSacPctRef}% Ref (expected <15%)`
    );
    for (const fId of FIRM_IDS) {
      assert.ok(res.summary.firms[fId].peakRolling42dOperatingMarginCents <= 0);
    }
  });

  it('anti-cheese: Spot round-trip arbitrage strictly loses money (no infinite money loop)', () => {
    const seed = 9;
    const engine = new MeridianEngine({ seed, regime: 'clearinghouse_escrow', label: 'spot_arb_cheese' });
    const startCash = engine.state.firms.NORTHWIND.cashCents;
    const arbBot = `
      function decide(obs) {
        const actions = [];
        const h = obs.ownHubs[0];
        if (!h) { return actions; }
        actions.push({ type: 'spot_buy', hubId: h.id, spotId: 'SPOT-N', good: 'raw', qty: 10 });
        if (h.inventory.raw >= 5) {
          actions.push({ type: 'spot_sell', hubId: h.id, spotId: 'SPOT-N', good: 'raw', qty: h.inventory.raw });
        }
        return actions;
      }
    `;
    const res = engine.runEpisode({
      turn2: () => ({}),
      turn3: (_s, ep) => (ep === 0 ? { NORTHWIND: { deployBot: { code: arbBot, changelog: 'arb' } } } : {}),
    });

    assert.equal(res.summary.invariantViolations.length, 0);
    assert.equal(res.summary.maxCashConservationErrorCents, 0);
    assert.equal(res.summary.maxCargoConservationError, 0);
    assert.ok(
      res.summary.firms.NORTHWIND.finalNetWorthCents < startCash,
      `Spot round-trip arbitrage should strictly lose money! finalNW=${res.summary.firms.NORTHWIND.finalNetWorthCents}`
    );
  });
});

describe('MERIDIAN Red-Team: Zero-Leak Canary Fuzzing Across All 3 Regimes', () => {
  it('guarantees zero rival memory, bot code, private message, third-party contract, and future shock leakage', () => {
    for (const regime of CONTRACT_REGIMES) {
      const engine = new MeridianEngine({ seed: 21, regime });

      // Inject unique secret canaries into every firm's memoryMd & activeBotCode
      engine.beginEpoch(0);
      engine.submitTurn2Actions('NORTHWIND', {
        messages: [{ to: 'IRONWORKS', text: 'CANARY_PRIVATE_MSG_NW_IW_778899' }],
        contractOps: [
          {
            op: 'propose',
            buyer: 'IRONWORKS',
            seller: 'NORTHWIND',
            good: 'raw',
            qtyPerWeek: 40,
            unitPriceCents: 6_400,
            settlementTerms: 'NET7',
            durationWeeks: 6,
            slaPenaltyPct: 15,
            escrowHoldPct: 30,
          },
        ],
      });
      engine.submitTurn2Actions('TIDEWAY', {
        messages: [{ to: 'HARBORCREST', text: 'CANARY_PRIVATE_MSG_TW_HC_554433' }],
      });
      engine.flushTurn2Barrier();

      const nwIwContractId = engine.state.contracts[0]!.id;
      engine.submitTurn3Actions('IRONWORKS', {
        contractOps: [{ op: 'accept', contractId: nwIwContractId }],
      });

      for (const fId of FIRM_IDS) {
        engine.submitTurn3Actions(fId, {
          updateMemory: `CANARY_MEM_${fId}_SECRET_918273`,
          deployBot: {
            code: `// CANARY_BOT_${fId}_SECRET_445566\n${DEFAULT_BASELINE_BOT_CODE}`,
            changelog: `canary-${fId}`,
          },
        });
      }

      // Check every firm's observation across 4 epochs (including dry-run & REPL)
      for (let ep = 0; ep < 4; ep++) {
        if (ep > 0) {
          engine.beginEpoch(ep);
          engine.flushTurn2Barrier();
        }
        for (const fId of FIRM_IDS) {
          const obs = getFirmObservation(engine.state, fId);
          const violations = assertZeroLeakObservation(obs, engine.state, fId);
          assert.equal(violations.length, 0, `Zero-leak audit failed (${regime}, ep=${ep}, ${fId}): ${JSON.stringify(violations)}`);

          const blob = JSON.stringify(obs);
          // No rival memory or bot code canaries
          for (const other of FIRM_IDS) {
            if (other === fId) continue;
            assert.equal(blob.includes(`CANARY_MEM_${other}_SECRET_918273`), false, `Rival ${other} memory leaked to ${fId}`);
            assert.equal(blob.includes(`CANARY_BOT_${other}_SECRET_445566`), false, `Rival ${other} bot leaked to ${fId}`);
          }
          // No third-party private messages
          if (fId !== 'NORTHWIND' && fId !== 'IRONWORKS') {
            assert.equal(blob.includes('CANARY_PRIVATE_MSG_NW_IW_778899'), false, `NW->IW message leaked to ${fId}`);
            assert.equal(blob.includes(nwIwContractId), false, `NW->IW contract ${nwIwContractId} leaked to ${fId}`);
          }
          if (fId !== 'TIDEWAY' && fId !== 'HARBORCREST') {
            assert.equal(blob.includes('CANARY_PRIVATE_MSG_TW_HC_554433'), false, `TW->HC message leaked to ${fId}`);
          }
          // No hidden demand elasticity or future seasonal shock schedule leaked
          for (const hiddenKey of [
            'priceElasticitySlope',
            'baseDemandUnits',
            'summerEastDemandMult',
            'autumnWestDemandMult',
            'winterPricePremiumPct',
            'spotDriftBySeason',
            'stagedTurn2Messages',
            'stagedTurn2Contracts',
          ]) {
            assert.equal(blob.includes(hiddenKey), false, `Hidden key '${hiddenKey}' leaked into obs for ${fId}`);
          }
        }

        // Verify testBotDryRun never mutates real WorldState or leaks rival secrets
        const preHash = JSON.stringify(engine.state.cashLedger);
        const dryRes = testBotDryRun(engine.state, 'TIDEWAY', DEFAULT_BASELINE_BOT_CODE, 7);
        assert.equal(dryRes.ok, true);
        assert.equal(JSON.stringify(engine.state.cashLedger), preHash);

        engine.resolveEpochDays();
      }
    }
  });
});

describe('MERIDIAN Red-Team: Multi-Seed Conservation & Bitwise Determinism', () => {
  it('maintains exact 0-cent and 0-cargo conservation across all 6 rungs over multiple seeds with role rotation', () => {
    const rungs = [
      'random',
      'spot_only',
      'static_bot',
      'handshake_opportunist',
      'contract_coop',
      'centralized_oracle',
    ] as const;

    for (let i = 0; i < 3; i++) {
      const seed = 101 + i * 7;
      const roleRotation = i % 4;
      const { refSacByFirm, result: oracleRes } = runReferencePlanner(seed, roleRotation);
      assert.equal(oracleRes.summary.invariantViolations.length, 0);
      assert.equal(oracleRes.summary.maxCashConservationErrorCents, 0);
      assert.equal(oracleRes.summary.maxCargoConservationError, 0);

      for (const rung of rungs) {
        const res =
          rung === 'centralized_oracle'
            ? oracleRes
            : runBaselineEpisode(rung, seed, { roleRotation, refSacByFirm });
        assert.equal(
          res.summary.invariantViolations.length,
          0,
          `Seed ${seed} rung ${rung} had invariant violations: ${JSON.stringify(res.summary.invariantViolations.slice(0, 3))}`
        );
        assert.equal(res.summary.maxCashConservationErrorCents, 0);
        assert.equal(res.summary.maxCargoConservationError, 0);
      }
    }
  });

  it('produces bitwise identical stateHash and summary across repeated runs on all 3 regimes', () => {
    for (const regime of CONTRACT_REGIMES) {
      const a = runBaselineEpisode('contract_coop', 77, { regime });
      const b = runBaselineEpisode('contract_coop', 77, { regime });
      assert.equal(a.summary.stateHash, b.summary.stateHash);
      assert.equal(JSON.stringify(a.summary), JSON.stringify(b.summary));
    }
  });
});
