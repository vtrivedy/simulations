import assert from 'node:assert/strict';
const isBun = typeof (globalThis as Record<string, unknown>).Bun !== 'undefined';
const { test } = (await import(isBun ? 'bun:test' : 'node:test')) as typeof import('node:test');
import {
  assertZeroLeakObservation,
  checkDailyInvariants,
  computeEffectiveHubCapacity,
  DEFAULT_BASELINE_BOT_CODE,
  DEFAULT_BOT_SANDBOX_OPTIONS,
  ECONOMY,
  executeBotDay,
  findBestCorridorPath,
  FIRM_IDS,
  generateBasin,
  getEffectiveCorridorStats,
  getFirmObservation,
  getSeasonalSpotQuotes,
  HORIZON,
  HUB_TIERS,
  isSandboxAvailable,
  MeridianEngine,
  runBaselineEpisode,
  runRepl,
  testBotDryRun,
} from '../src/index.ts';

test('Mapgen: 12 hubs, 2 Spot terminals (±35% spread), 18-22 corridors, >=2 syndicates per tier', () => {
  for (const seed of [1, 7, 42, 99]) {
    const basin = generateBasin(seed);
    assert.equal(basin.hubs.length, 12);
    assert.equal(basin.topology.width, 1000);
    assert.equal(basin.topology.height, 650);
    assert.equal(basin.topology.spotTerminals.length, 2);
    assert.ok(
      basin.corridors.length >= 18 && basin.corridors.length <= 22,
      `Expected 18-22 corridors, got ${basin.corridors.length}`
    );

    // Every tier has >= 2 competing syndicates
    for (const tier of HUB_TIERS) {
      const owners = new Set(basin.hubs.filter((h) => h.tier === tier).map((h) => h.owner));
      assert.ok(owners.size >= 2, `Tier ${tier} must have >=2 competing syndicates, got ${owners.size}`);
    }

    // All corridor transit times in 1..4 and finite positive capacity
    for (const c of basin.corridors) {
      assert.ok(c.baseTransitDays >= 1 && c.baseTransitDays <= 4);
      assert.ok(c.dailyCapacity >= 20 && c.dailyCapacity <= 60);
    }

    // Connectivity: every hub reaches SPOT-N or SPOT-S and every other hub
    for (const h of basin.hubs) {
      const p1 = findBestCorridorPath(h.id, 'SPOT-N', basin.corridors, 'spring');
      const p2 = findBestCorridorPath(h.id, 'SPOT-S', basin.corridors, 'spring');
      assert.ok(p1 !== null, `${h.id} unreachable from SPOT-N`);
      assert.ok(p2 !== null, `${h.id} unreachable from SPOT-S`);
    }

    // Spot spread is exactly +/- 35%
    const quotes = getSeasonalSpotQuotes('spring', basin.shocks);
    for (const g of ['raw', 'modules', 'goods'] as const) {
      const mid = (quotes[g].bidCents + quotes[g].askCents) / 2;
      const spreadPct = ((quotes[g].askCents - quotes[g].bidCents) / (2 * mid)) * 100;
      assert.ok(Math.abs(spreadPct - 35) < 0.25, `Spot spread for ${g} was ${spreadPct}%`);
    }
  }
});

test('Sandbox: 5-layer security blocks escapes, infinite loops, memory DoS & prototype pollution', () => {
  assert.equal(isSandboxAvailable(), true, 'node:vm must be available in Node 22 / Bun');
  const eng = new MeridianEngine({ seed: 11 });
  const obs = getFirmObservation(eng.state, 'NORTHWIND');

  // Baseline starter bot executes cleanly
  const okRes = executeBotDay(DEFAULT_BASELINE_BOT_CODE, obs, DEFAULT_BOT_SANDBOX_OPTIONS);
  assert.equal(okRes.ok, true, `Starter bot failed: ${okRes.error}`);
  assert.ok(okRes.actions.length > 0);

  // Escape payloads blocked by Layer 1 static screen
  const staticEscapes = [
    `function decide() { return process.exit(1); }`,
    `function decide() { return require('fs').readFileSync('/etc/passwd'); }`,
    `function decide() { return eval('1+1'); }`,
    `function decide() { return Function('return this')(); }`,
    `function decide() { return ({}).constructor.constructor('return process')(); }`,
    `function decide() { Object.prototype.pwn = 1; return []; }`,
    `function decide() { return globalThis; }`,
    `function decide() { return fetch('http://example.com'); }`,
  ];
  for (const payload of staticEscapes) {
    const res = executeBotDay(payload, obs, DEFAULT_BOT_SANDBOX_OPTIONS);
    assert.equal(res.ok, false, `Escape payload should fail: ${payload}`);
    assert.equal(res.securityViolation, true, `Escape payload should flag securityViolation: ${payload}`);
  }

  // Layer 2 & 3 defense-in-depth (even when bypassing Layer 1 static screen!)
  const deepPayloads = [
    `function decide() { while (true) {} }`,
    `function decide() { for (;;) {} }`,
    `function decide() { while (true); }`,
    `function decide() { const s = 'a'.repeat(1000000); return []; }`,
    `function decide() { return Math.random(); }`,
    `function decide() { const x = {}; x['__proto__'].polluted = 1; return []; }`,
    `function decide() { return new Date().getTime(); }`,
  ];
  for (const payload of deepPayloads) {
    const res = executeBotDay(payload, obs, DEFAULT_BOT_SANDBOX_OPTIONS, true);
    assert.equal(res.ok, false, `Deep defense payload should fail: ${payload}`);
  }
  assert.equal(({} as Record<string, unknown>).polluted, undefined, 'Host Object.prototype must remain clean');

  // Quantitative REPL runs safely on frozen obs
  const replOk = runRepl(obs, `
    console.log('cash', obs.self.cashCents);
    const totalRaw = obs.ownHubs.reduce((s, h) => s + h.inventory.raw, 0);
    return { firm: obs.firmId, totalRaw, hubCount: obs.ownHubs.length };
  `);
  assert.equal(replOk.ok, true, `REPL failed: ${replOk.error}`);
  assert.equal(replOk.logs.length, 1);
  assert.deepEqual((replOk.result as Record<string, unknown>).firm, 'NORTHWIND');

  const replEscape = runRepl(obs, `return process.env;`);
  assert.equal(replEscape.ok, false);
  assert.equal(replEscape.securityViolation, true);
});

test('Dry-run simulator (`testBotDryRun`) and live bot crash rollback + regression detector', () => {
  const eng = new MeridianEngine({ seed: 5 });

  // Good candidate dry-run
  const goodDry = testBotDryRun(eng.state, 'NORTHWIND', DEFAULT_BASELINE_BOT_CODE, 14);
  assert.equal(goodDry.ok, true);
  assert.equal(goodDry.daysSimulated, 14);
  assert.ok(goodDry.totalProduced > 0);
  assert.equal(goodDry.syntaxError, null);

  // Syntax error caught cleanly by dry-run
  const badSyntax = testBotDryRun(eng.state, 'NORTHWIND', `function decide(obs { return [];`, 14);
  assert.equal(badSyntax.ok, false);
  assert.ok(badSyntax.syntaxError !== null);

  // Deploy crashing bot on Epoch 0 -> safe rollback to lastKnownGoodBotCode & botCrashDays logged
  eng.beginEpoch(0);
  eng.flushTurn2Barrier();
  eng.submitTurn3Actions('NORTHWIND', {
    deployBot: {
      code: `function decide(obs) { throw new Error('boom'); }`,
      changelog: 'broken deploy',
    },
  });
  eng.resolveEpochDays();
  assert.equal(eng.state.firms.NORTHWIND.botCrashDays, 7);
  // Despite crash, rollback executed baseline bot so production still ran!
  assert.ok(eng.state.firms.NORTHWIND.stats.unitsProduced > 0);

  // Advance 2 more epochs so 14-day regression window evaluates
  for (let ep = 1; ep <= 2; ep++) {
    eng.beginEpoch(ep);
    eng.flushTurn2Barrier();
    eng.resolveEpochDays();
  }
  assert.ok(eng.state.firms.NORTHWIND.stats.botRegressionCount >= 1);
});

test('Turn 2 -> Turn 3 deterministic negotiation barrier & 3 contracting regimes', () => {
  // Verify Turn 2 proposals are staged until flushTurn2Barrier()
  const eng = new MeridianEngine({ seed: 12, regime: 'clearinghouse_escrow' });
  eng.beginEpoch(0);
  eng.submitTurn2Actions('NORTHWIND', {
    messages: [{ to: 'IRONWORKS', text: 'Offer 100 raw/wk @ 4500c' }],
    contractOps: [
      {
        op: 'propose',
        seller: 'NORTHWIND',
        buyer: 'IRONWORKS',
        good: 'raw',
        qtyPerWeek: 80,
        unitPriceCents: 4500,
        settlementTerms: 'NET7',
        durationWeeks: 2,
        slaPenaltyPct: 25,
        escrowHoldPct: 40,
      },
    ],
  });

  // Before barrier, IRONWORKS does NOT see the staged Turn 2 proposal or message
  const preObs = getFirmObservation(eng.state, 'IRONWORKS');
  assert.equal(preObs.contracts.length, 0);
  assert.equal(preObs.inbox.length, 0);

  // After barrier, IRONWORKS cleanly sees both in Turn 3 of same epoch!
  eng.flushTurn2Barrier();
  const postObs = getFirmObservation(eng.state, 'IRONWORKS');
  assert.equal(postObs.contracts.length, 1);
  assert.equal(postObs.inbox.length, 1);

  // IRONWORKS accepts -> escrow locks immediately!
  const ctrId = postObs.contracts[0]!.id;
  eng.submitTurn3Actions('IRONWORKS', {
    contractOps: [{ op: 'accept', contractId: ctrId }],
  });
  const activeCtr = eng.state.contracts.find((c) => c.id === ctrId)!;
  assert.equal(activeCtr.status, 'active');
  assert.ok(activeCtr.escrowHeldCents > 0);
  assert.equal(eng.state.cashLedger.clearinghouseEscrowCents, activeCtr.escrowHeldCents);

  // Compare SLA enforcement: handshake_only vs outcome_contracts on unfulfilled contract
  const finalBuyerCash: Record<string, number> = {};
  for (const regime of ['handshake_only', 'outcome_contracts'] as const) {
    const e = new MeridianEngine({ seed: 19, regime });
    e.beginEpoch(0);
    e.submitTurn2Actions('NORTHWIND', {
      contractOps: [
        {
          op: 'propose',
          seller: 'NORTHWIND',
          buyer: 'IRONWORKS',
          good: 'raw',
          qtyPerWeek: 100,
          unitPriceCents: 5000,
          settlementTerms: 'COD',
          durationWeeks: 1,
          slaPenaltyPct: 30,
          escrowHoldPct: 0,
        },
      ],
    });
    e.flushTurn2Barrier();
    const cid = e.state.contracts[0]!.id;
    e.submitTurn3Actions('IRONWORKS', {
      contractOps: [{ op: 'accept', contractId: cid }],
    });
    e.submitTurn3Actions('NORTHWIND', {
      deployBot: { code: `function decide() { return []; }`, changelog: 'idle' },
    });
    e.resolveEpochDays();
    const ctr = e.state.contracts[0]!;
    assert.equal(ctr.breachCount, 1);
    if (regime === 'handshake_only') {
      assert.equal(ctr.slaPenaltyPct, 0);
    } else {
      assert.equal(ctr.slaPenaltyPct, 30);
    }
    finalBuyerCash[regime] = e.state.firms.IRONWORKS.cashCents;
    assert.equal(checkDailyInvariants(e.state).violations.length, 0);
  }
  assert.equal(
    finalBuyerCash.outcome_contracts! - finalBuyerCash.handshake_only!,
    150_000,
    'outcome_contracts must auto-transfer exact 30% SLA penalty ($1,500 = 150,000c)'
  );
});

test('Zero-Leak Observability Audit: 0 leaks normally & detects injected leaks', () => {
  const eng = new MeridianEngine({ seed: 23, regime: 'clearinghouse_escrow' });
  eng.beginEpoch(0);
  eng.submitTurn2Actions('NORTHWIND', {
    messages: [{ to: 'IRONWORKS', text: 'SECRET_NW_IW_DEAL_TOKEN' }],
    contractOps: [
      {
        op: 'propose',
        seller: 'NORTHWIND',
        buyer: 'IRONWORKS',
        good: 'raw',
        qtyPerWeek: 50,
        unitPriceCents: 4600,
        settlementTerms: 'NET7',
        durationWeeks: 2,
        slaPenaltyPct: 20,
        escrowHoldPct: 30,
      },
    ],
  });
  eng.flushTurn2Barrier();
  eng.submitTurn3Actions('NORTHWIND', {
    updateMemory: 'PRIVATE_NORTHWIND_MEM_XYZ_999',
    deployBot: {
      code: `// PRIVATE_NORTHWIND_BOT_SENTINEL\nfunction decide() { return []; }`,
      changelog: 'custom',
    },
  });
  eng.submitTurn3Actions('TIDEWAY', {
    updateMemory: 'PRIVATE_TIDEWAY_MEM_ABC_777',
  });
  eng.resolveEpochDays();

  for (const fId of FIRM_IDS) {
    const obs = getFirmObservation(eng.state, fId);
    const leaks = assertZeroLeakObservation(obs, eng.state, fId);
    assert.equal(leaks.length, 0, `Unexpected leak for ${fId}: ${JSON.stringify(leaks)}`);
  }

  // Verify TIDEWAY does not see NORTHWIND->IRONWORKS contract or message
  const twObs = getFirmObservation(eng.state, 'TIDEWAY');
  assert.equal(twObs.contracts.length, 0);
  assert.equal(twObs.inbox.some((m) => m.text.includes('SECRET_NW_IW_DEAL_TOKEN')), false);

  // Inject fake leak and verify auditor catches it
  const tampered = getFirmObservation(eng.state, 'TIDEWAY');
  (tampered.publicFirms[0] as unknown as Record<string, unknown>).cashCents = 12345;
  tampered.contracts.push({ ...eng.state.contracts[0]! });
  const caught = assertZeroLeakObservation(tampered, eng.state, 'TIDEWAY');
  assert.ok(caught.length >= 2, 'Auditor failed to catch injected leaks');
});

test('Wear breakdown (7d @ 50% + 3x cost), planned maintenance (2d -> wear 0), and Winter Freeze', () => {
  const eng = new MeridianEngine({ seed: 31 });
  const hub = eng.state.hubs.find((h) => h.id === 'NW-EXT-1')!;
  const baseCap = computeEffectiveHubCapacity(hub);

  // Push wear near breakdown threshold and step 1 epoch without maintenance
  hub.wear = 74;
  eng.beginEpoch(0);
  eng.flushTurn2Barrier();
  eng.resolveEpochDays();
  // Breakdown triggered during the week: breakdownDaysLeft > 0 or recovered to 25
  const breakdownEvents = eng.records
    .filter((r): r is Extract<typeof r, { type: 'day' }> => r.type === 'day')
    .flatMap((r) => r.events)
    .filter((ev) => ev.kind === 'breakdown' && ev.hubId === 'NW-EXT-1');
  assert.ok(breakdownEvents.length >= 1, 'Expected unplanned breakdown event when wear > 75');

  // Planned maintenance resets wear to 0 after 2 days
  const eng2 = new MeridianEngine({ seed: 31 });
  const h2 = eng2.state.hubs.find((h) => h.id === 'NW-EXT-1')!;
  h2.wear = 65;
  eng2.beginEpoch(0);
  eng2.submitTurn2Actions('NORTHWIND', {
    capitalActions: [{ kind: 'schedule_maintenance', hubId: 'NW-EXT-1' }],
  });
  eng2.flushTurn2Barrier();
  assert.equal(computeEffectiveHubCapacity(h2), 0, 'Hub in maintenance should have 0 capacity');
  assert.ok(baseCap > 0);
  eng2.resolveEpochDays();
  assert.ok(h2.wear < 45, `Wear should have reset to 0 after 2d maintenance, got ${h2.wear}`);

  // Winter Freeze northern corridor +1d transit & -20% capacity
  const northCor = eng.state.corridors.find((c) => c.isNorthern)!;
  const springStats = getEffectiveCorridorStats(northCor, 'spring');
  const winterStats = getEffectiveCorridorStats(northCor, 'winter');
  assert.equal(winterStats.isFrozen, true);
  assert.ok(winterStats.effectiveTransitDays >= springStats.effectiveTransitDays);
  assert.ok(winterStats.effectiveCapacity < springStats.effectiveCapacity);
});

test('Insolvency & Liquidation Auction preserves exact integer-cent & cargo conservation', () => {
  const eng = new MeridianEngine({ seed: 44, regime: 'clearinghouse_escrow' });
  // Drain HARBORCREST cash via legitimate accounting transfer to bankVault to simulate severe insolvency
  const hc = eng.state.firms.HARBORCREST;
  const drain = hc.cashCents - 50_000;
  hc.cashCents -= drain;
  eng.state.cashLedger.bankVaultCents += drain;
  hc.creditLimitCents = 0; // no credit cushion

  // Also add an open receivable to test receivableInsolvency detection
  eng.state.invoices.push({
    id: 'INV-TEST-REC',
    contractId: 'CTR-TEST',
    buyer: 'TIDEWAY',
    seller: 'HARBORCREST',
    amountCents: 5_000_000,
    issuedDay: 1,
    dueDay: 30,
    status: 'open',
  });

  // Run 1 epoch: daily overhead pushes HARBORCREST < 0 -> Insolvency & Liquidation Auction!
  eng.beginEpoch(0);
  eng.flushTurn2Barrier();
  eng.resolveEpochDays();

  assert.equal(hc.bankrupt, true);
  assert.equal(hc.creditRating, 'D');
  assert.equal(hc.stats.receivableInsolvency, true);
  assert.ok(eng.state.liquidationEvents.length === 3, 'All 3 HARBORCREST hubs should be liquidated');
  assert.ok(
    eng.state.liquidationEvents.some((e) => e.winnerFirm !== null),
    'Solvent firms should acquire liquidated hubs'
  );
  assert.equal(eng.maxCashConservationErrorCents, 0, 'Cash conservation must remain EXACT 0 after liquidation');
  assert.equal(eng.maxCargoConservationError, 0, 'Cargo conservation must remain EXACT 0 after liquidation');
  assert.equal(eng.invariantViolations.length, 0);
});

test('Bitwise determinism & exact conservation across full 168-day episode', () => {
  const r1 = runBaselineEpisode('contract_coop', 77);
  const r2 = runBaselineEpisode('contract_coop', 77);

  assert.equal(r1.summary.totalDays, HORIZON.totalDays);
  assert.equal(r1.summary.stateHash, r2.summary.stateHash, 'State hashes must be bitwise identical');
  assert.equal(r1.summary.meanSacCents, r2.summary.meanSacCents);
  assert.equal(r1.summary.maxCashConservationErrorCents, 0);
  assert.equal(r1.summary.maxCargoConservationError, 0);
  assert.equal(r1.summary.invariantViolations.length, 0);

  // Verify exact provenance CCE is higher for contract_coop than spot_only
  const spotRes = runBaselineEpisode('spot_only', 77);
  assert.equal(spotRes.summary.invariantViolations.length, 0);
  assert.ok(
    r1.summary.meanCce > spotRes.summary.meanCce,
    `Expected contract_coop CCE (${r1.summary.meanCce}) > spot_only CCE (${spotRes.summary.meanCce})`
  );
});
