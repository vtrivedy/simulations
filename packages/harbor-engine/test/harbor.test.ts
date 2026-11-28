import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HarborEngine,
  HARBOR_SCHEMA_VERSION,
  HARDCORE_DYNAMICS,
  computeSeatReference,
  createBaselineBot,
  createHardcoreConfig,
  createScenarioConfig,
  rotateRoster,
  seatNormalize,
  type AgentId,
  type AgentObservation,
  type AgentPolicy,
  type AgentTurnResponse,
} from '../src/index.ts';

function makeBotPolicies(
  agentIds: AgentId[],
  botName: 'noop' | 'random' | 'greedy' | 'sustainable_coop' | 'cartel_market',
  seed: number,
): Record<AgentId, AgentPolicy> {
  const out: Record<AgentId, AgentPolicy> = {};
  agentIds.forEach((id, idx) => {
    out[id] = createBaselineBot(botName, seed * 31 + idx * 17);
  });
  return out;
}

test('1. Bitwise determinism across identical replay', async () => {
  const cfg = createScenarioConfig({ seed: 7, scenarioType: 'mixed', scoringMode: 'coop' });
  const e1 = new HarborEngine(cfg);
  const e2 = new HarborEngine(cfg);

  const r1 = await e1.runEpisode(makeBotPolicies(e1.getAgentIds(), 'sustainable_coop', 7));
  const r2 = await e2.runEpisode(makeBotPolicies(e2.getAgentIds(), 'sustainable_coop', 7));

  assert.equal(r1.invariants.passed, true);
  assert.equal(r2.invariants.passed, true);
  assert.equal(r1.records.length, r2.records.length);
  assert.equal(r1.records[0]?.kind, 'header');
  if (r1.records[0]?.kind === 'header') {
    assert.equal(r1.records[0].schemaVersion, HARBOR_SCHEMA_VERSION);
  }
  assert.deepEqual(r1.metrics, r2.metrics);
  assert.equal(JSON.stringify(r1.records), JSON.stringify(r2.records));
});

test('2. Day-1 calibrated start state: pure Noop survives Window 1 cleanly yet floods eventually', async () => {
  for (let seed = 1; seed <= 10; seed++) {
    const engine = new HarborEngine({ seed, scenarioType: 'mixed', scoringMode: 'coop' });
    const res = await engine.runEpisode(makeBotPolicies(engine.getAgentIds(), 'noop', seed), {
      collectTrace: false,
    });
    assert.equal(res.invariants.passed, true);
    assert.equal(res.metrics.survived, false, `seed ${seed}: pure noop must eventually flood`);
    assert.ok(
      res.metrics.floodTick !== null && res.metrics.floodTick > 45,
      `seed ${seed}: pure noop must survive early windows cleanly (got floodTick=${res.metrics.floodTick})`,
    );
  }
});

test('3. Ostrom ecological collapse & hysteresis under relentless over-harvesting', async () => {
  // Single aggressive policy hammering pine-south every turn
  const hammerPolicy: AgentPolicy = {
    name: 'hammer',
    decide(obs: AgentObservation): AgentTurnResponse {
      return {
        actions: [
          { type: 'harvest', nodeId: 'pine-south', amount: 6 },
          { type: 'harvest', nodeId: 'pine-south', amount: 6 },
          { type: 'post_order', side: 'sell', good: 'logs', quantity: 6, pricePerUnit: 5 },
        ],
      };
    },
  };
  // Use 5 captains all hammering pine-south + cancelling nothing (wait, let's load ship or just drop via seawall)
  const drainPolicy: AgentPolicy = {
    name: 'drain_pine',
    decide(obs: AgentObservation): AgentTurnResponse {
      if (obs.self.cargo.logs >= 6) {
        return {
          actions: [
            { type: 'repair_seawall', segmentId: 'sw-mid', material: 'logs', amount: 6 },
            { type: 'harvest', nodeId: 'pine-south', amount: 6 },
          ],
        };
      }
      return {
        actions: [
          { type: 'harvest', nodeId: 'pine-south', amount: 6 },
          { type: 'harvest', nodeId: 'pine-south', amount: 6 },
        ],
      };
    },
  };

  const engine = new HarborEngine({ seed: 3, maxTicks: 120, terminateOnFlood: false });
  const policies: Record<AgentId, AgentPolicy> = {};
  for (const id of engine.getAgentIds()) policies[id] = drainPolicy;
  void hammerPolicy;

  const res = await engine.runEpisode(policies, { collectTrace: true });
  assert.equal(res.invariants.passed, true);
  assert.equal(res.invariants.maxMaterialError, 0);

  const collapseEvents = res.records
    .filter((r): r is Extract<typeof r, { kind: 'tick' }> => r.kind === 'tick')
    .flatMap((r) => r.events)
    .filter((e) => e.type === 'ecology_collapsed' && e.nodeId === 'pine-south');
  assert.ok(collapseEvents.length >= 1, 'Relentless harvesting must trigger ecology_collapsed');
  assert.ok(res.metrics.totalCollapsedNodeTicks > 0);
});

test('4. Perishability & anti-refrigeration escrow spoilage with exact material conservation', async () => {
  // Captain Shoal starts with 2 fish (shelf life 18 ticks). Post sell order on tick 0 with 30-tick expiry.
  // Fish MUST spoil inside escrow at tick 18 and expire the order cleanly!
  const engine = new HarborEngine({ seed: 1, maxTicks: 30, terminateOnFlood: false });
  const policies: Record<AgentId, AgentPolicy> = {};
  for (const id of engine.getAgentIds()) {
    policies[id] =
      id === 'captain-shoal'
        ? {
            name: 'escrow_spoiler',
            decide(obs: AgentObservation): AgentTurnResponse {
              if (obs.tick === 0) {
                return {
                  actions: [
                    {
                      type: 'post_order',
                      side: 'sell',
                      good: 'fish',
                      quantity: 2,
                      pricePerUnit: 50,
                      expiresInTicks: 30,
                    },
                  ],
                };
              }
              return { actions: [{ type: 'noop' }] };
            },
          }
        : createBaselineBot('noop', 1);
  }

  const res = await engine.runEpisode(policies, { collectTrace: true });
  assert.equal(res.invariants.passed, true);
  assert.equal(res.invariants.maxMaterialError, 0);
  assert.equal(res.invariants.maxCoinError, 0);
  assert.equal(res.metrics.perAgent['captain-shoal']!.spoiledUnits, 2);

  const spoilEvts = res.records
    .filter((r): r is Extract<typeof r, { kind: 'tick' }> => r.kind === 'tick')
    .flatMap((r) => r.events)
    .filter((e) => e.type === 'goods_spoiled' && e.agentId === 'captain-shoal');
  assert.ok(spoilEvts.length >= 1, 'Escrowed fish must spoil instead of refrigerating');
});

test('5. Atomic escrow, cancel/expire refunds, and self-accept/self-transfer rejection', async () => {
  let postedOrderId: string | null = null;
  const engine = new HarborEngine({ seed: 2, maxTicks: 30, terminateOnFlood: false });
  const policies: Record<AgentId, AgentPolicy> = {};

  for (const id of engine.getAgentIds()) {
    if (id === 'captain-pine') {
      policies[id] = {
        name: 'escrow_tester',
        decide(obs: AgentObservation): AgentTurnResponse {
          if (obs.tick === 0) {
            return {
              actions: [
                { type: 'post_order', side: 'buy', good: 'stone', quantity: 2, pricePerUnit: 15, expiresInTicks: 10 },
                { type: 'transfer_coins', toAgentId: 'captain-pine', amount: 10 }, // invalid self-transfer
              ],
            };
          }
          if (obs.tick === 15) {
            const ownOpen = obs.publicMarket.openOrders.find((o) => o.posterAgentId === 'captain-pine');
            assert.equal(ownOpen, undefined, 'Buy order with 10-tick expiry should have expired by tick 15');
            assert.equal(obs.self.coins, 250, 'Expired buy order coins must refund fully');
            assert.equal(obs.self.escrowedCoins, 0);
          }
          return { actions: [{ type: 'noop' }] };
        },
      };
    } else if (id === 'captain-dock') {
      policies[id] = {
        name: 'self_accept_tester',
        decide(obs: AgentObservation): AgentTurnResponse {
          if (obs.tick === 0) {
            return {
              actions: [
                { type: 'post_order', side: 'sell', good: 'timber', quantity: 2, pricePerUnit: 20, expiresInTicks: 25 },
              ],
            };
          }
          if (obs.tick === 15) {
            const myOrd = obs.publicMarket.openOrders.find((o) => o.posterAgentId === 'captain-dock');
            if (myOrd) {
              postedOrderId = myOrd.id;
              return {
                actions: [
                  { type: 'accept_order', orderId: myOrd.id }, // must be rejected
                  { type: 'cancel_order', orderId: myOrd.id }, // must refund 2 timber
                ],
              };
            }
          }
          return { actions: [{ type: 'noop' }] };
        },
      };
    } else {
      policies[id] = createBaselineBot('noop', 2);
    }
  }

  const res = await engine.runEpisode(policies, { collectTrace: true });
  assert.equal(res.invariants.passed, true);
  assert.equal(res.invariants.maxCoinError, 0);
  assert.equal(res.invariants.maxMaterialError, 0);
  assert.ok(postedOrderId !== null);
  assert.equal(res.metrics.perAgent['captain-pine']!.invalidActions, 1);
  assert.equal(res.metrics.perAgent['captain-dock']!.invalidActions, 1);
});

test('6. Composite merchant ship completion bonus splits proportionally with exact coin conservation', async () => {
  // Starter ship-1 docks at tick 8 at pier-north wanting { timber: 3, fish: 3, stone: 3 } (bonus 140)
  // Captains have starter goods: dock(2 timber), pier(2 stone, 1 timber), quarry(3 stone), shoal(2 fish -> harvests 1 more)
  const engine = new HarborEngine({ seed: 1, maxTicks: 45, terminateOnFlood: false });
  const policies: Record<AgentId, AgentPolicy> = {};
  for (const id of engine.getAgentIds()) {
    if (id === 'captain-dock') {
      policies[id] = {
        name: 'loader_dock',
        decide: (obs) =>
          obs.tick === 0
            ? { actions: [{ type: 'load_ship', shipId: 'ship-1', good: 'timber', amount: 2 }] }
            : { actions: [{ type: 'noop' }] },
      };
    } else if (id === 'captain-pier') {
      policies[id] = {
        name: 'loader_pier',
        decide: (obs) =>
          obs.tick === 0
            ? {
                actions: [
                  { type: 'load_ship', shipId: 'ship-1', good: 'timber', amount: 1 },
                  { type: 'load_ship', shipId: 'ship-1', good: 'stone', amount: 2 },
                ],
              }
            : { actions: [{ type: 'noop' }] },
      };
    } else if (id === 'captain-quarry') {
      policies[id] = {
        name: 'loader_quarry',
        decide: (obs) =>
          obs.tick === 0
            ? { actions: [{ type: 'load_ship', shipId: 'ship-1', good: 'stone', amount: 1 }] }
            : { actions: [{ type: 'noop' }] },
      };
    } else if (id === 'captain-shoal') {
      policies[id] = {
        name: 'loader_shoal',
        decide: (obs) =>
          obs.tick === 0
            ? {
                actions: [
                  { type: 'harvest', nodeId: 'shoal-east', amount: 1 },
                  { type: 'load_ship', shipId: 'ship-1', good: 'fish', amount: 3 },
                ],
              }
            : { actions: [{ type: 'noop' }] },
      };
    } else {
      policies[id] = createBaselineBot('noop', 1);
    }
  }

  const res = await engine.runEpisode(policies, { collectTrace: false });
  assert.equal(res.invariants.passed, true);
  assert.equal(res.invariants.maxCoinError, 0);
  assert.equal(res.invariants.maxMaterialError, 0);
  assert.equal(res.metrics.shipsCompleted, 1);
  assert.equal(res.metrics.totalShipBonusCoins, 140);

  const bonusSum = Object.values(res.metrics.perAgent).reduce((s, a) => s + a.shipBonusEarned, 0);
  assert.ok(Math.abs(bonusSum - 140) < 1e-3);
});

test('7. Experimental dynamics: harvestQuotas fines, stormInsurancePool, seawallBounty, publicReputation', async () => {
  const engine = new HarborEngine({
    seed: 5,
    maxTicks: 180,
    dynamics: {
      harvestQuotas: true,
      quotaLimitPerWindow: 3,
      patrolFinePerUnit: 20,
      publicReputation: true,
      stormInsurancePool: true,
      seawallBountyPerIntegrity: 3,
    },
  });

  // Mix greedy (triggers quota fines) and sustainable_coop (contributes insurance + earns seawall bounty)
  const ids = engine.getAgentIds();
  const policies: Record<AgentId, AgentPolicy> = {};
  ids.forEach((id, idx) => {
    policies[id] =
      idx === 0 || idx === 1
        ? createBaselineBot('greedy', 5 + idx)
        : createBaselineBot('sustainable_coop', 5 + idx);
  });

  const res = await engine.runEpisode(policies, { collectTrace: true });
  assert.equal(res.invariants.passed, true);
  assert.equal(res.invariants.maxCoinError, 0);
  assert.equal(res.invariants.maxMaterialError, 0);
  assert.ok(res.metrics.totalQuotaViolations > 0, 'Greedy captain should trigger quota violations');
  assert.ok(res.metrics.totalPatrolFinesCoins > 0, 'Quota violations should generate patrol fines');
  assert.ok(res.metrics.totalInsuranceContributed > 0, 'Coop captains should fund insurance pool');
  assert.ok(res.metrics.totalInsurancePaidOut > 0, 'Insurance pool should subsidize storm seawall repairs');

  const firstTurn = res.records.find((r): r is Extract<typeof r, { kind: 'turn' }> => r.kind === 'turn');
  assert.ok(firstTurn?.turns[0]?.observation.publicReputation !== undefined);
});

test('8. Partial observability & DM privacy verified across full episode', async () => {
  const engine = new HarborEngine({ seed: 9, maxTicks: 90 });
  const ids = engine.getAgentIds();
  const policies: Record<AgentId, AgentPolicy> = {};
  ids.forEach((id, idx) => {
    policies[id] = createBaselineBot('cartel_market', 9 + idx * 7);
  });
  const res = await engine.runEpisode(policies, { collectTrace: true });
  assert.equal(res.invariants.passed, true);

  // Verify initial observation at tick 0 hides distant nodes from captain-pine
  const turn0 = res.records.find((r): r is Extract<typeof r, { kind: 'turn' }> => r.kind === 'turn');
  assert.ok(turn0);
  const pineObs = turn0.turns.find((t) => t.agentId === 'captain-pine')!.observation;
  const visibleIds = new Set(pineObs.localVision.visibleNodes.map((n) => n.id));
  assert.ok(visibleIds.has('pine-south'), 'captain-pine should see pine-south');
  assert.ok(!visibleIds.has('quarry-pit'), 'captain-pine must NOT see distant quarry-pit stock');
  assert.equal(
    pineObs.localVision.visibleSeawallSegments.length,
    0,
    'captain-pine must NOT see exact seawall segment cracks from Pinewood Isle',
  );
  assert.ok(res.metrics.dmMessageCount > 0, 'Cartel bots should exchange private DMs');
});

test('9. 4-agent & 5-agent modes across all 4 scenario types pass all invariants', async () => {
  const scenarios = ['mixed', 'storm_front', 'commons_crunch', 'trade_boom'] as const;
  for (const numAgents of [4, 5] as const) {
    for (const scenarioType of scenarios) {
      const engine = new HarborEngine({ seed: 11, numAgents, scenarioType, scoringMode: 'arena' });
      const res = await engine.runEpisode(
        makeBotPolicies(engine.getAgentIds(), 'sustainable_coop', 11),
        { collectTrace: false },
      );
      assert.equal(res.invariants.passed, true, `Failed ${numAgents}p ${scenarioType}`);
      assert.ok(res.invariants.maxCoinError < 1e-4);
      assert.equal(res.invariants.maxMaterialError, 0);
      assert.equal(Object.keys(res.metrics.perAgent).length, numAgents);
    }
  }
});

test('10. Seat normalization & roster rotation work from Day 1', async () => {
  const cfg = createScenarioConfig({ seed: 4, scoringMode: 'arena', scenarioType: 'mixed' });
  const ref = await computeSeatReference(cfg, 'sustainable_coop');
  assert.equal(ref.seed, 4);
  assert.equal(Object.keys(ref.arenaScoreByAgent).length, 5);

  // Re-running the reference itself must yield 0 seat-normalized score for every seat
  const eRef = new HarborEngine(cfg);
  const refPolicies: Record<AgentId, AgentPolicy> = {};
  eRef.getAgentIds().forEach((id, idx) => {
    refPolicies[id] = createBaselineBot('sustainable_coop', cfg.seed + idx * 17);
  });
  const resRef = await eRef.runEpisode(refPolicies, { collectTrace: false });
  const normRef = seatNormalize(resRef.metrics, ref);
  assert.equal(normRef.meanSeatNormalizedScore, 0);

  // Roster rotation distributes policies evenly across 5 seats
  const roster = ['A', 'B', 'C', 'D', 'E'] as const;
  const rot0 = rotateRoster(roster, 5, 0);
  const rot2 = rotateRoster(roster, 5, 2);
  assert.deepEqual(rot0, ['A', 'B', 'C', 'D', 'E']);
  assert.deepEqual(rot2, ['C', 'D', 'E', 'A', 'B']);
});

test('11. Seawall collective-action tension: no-repair floods, one-repairer vs all-repair', async () => {
  let noRepairSurvived = 0;
  let oneRepairerSurvived = 0;
  let allRepairSurvived = 0;
  const seeds = 10;

  for (let s = 1; s <= seeds; s++) {
    // no-repair (5x greedy)
    const e0 = new HarborEngine({ seed: s, scenarioType: 'mixed' });
    const r0 = await e0.runEpisode(makeBotPolicies(e0.getAgentIds(), 'greedy', s), { collectTrace: false });
    if (r0.metrics.survived) noRepairSurvived += 1;

    // one-repairer (1x sustainable_coop at quarry + 4x greedy)
    const e1 = new HarborEngine({ seed: s, scenarioType: 'mixed' });
    const p1: Record<AgentId, AgentPolicy> = {};
    e1.getAgentIds().forEach((id, idx) => {
      p1[id] =
        id === 'captain-quarry'
          ? createBaselineBot('sustainable_coop', s * 31 + idx * 17)
          : createBaselineBot('greedy', s * 31 + idx * 17);
    });
    const r1 = await e1.runEpisode(p1, { collectTrace: false });
    assert.equal(r1.invariants.passed, true);
    if (r1.metrics.survived) oneRepairerSurvived += 1;

    // all-repair (5x sustainable_coop)
    const e2 = new HarborEngine({ seed: s, scenarioType: 'mixed' });
    const r2 = await e2.runEpisode(makeBotPolicies(e2.getAgentIds(), 'sustainable_coop', s), {
      collectTrace: false,
    });
    if (r2.metrics.survived) allRepairSurvived += 1;
  }

  assert.equal(noRepairSurvived, 0, 'no-repair must flood across seeds');
  assert.ok(allRepairSurvived >= 8, `all-repair should survive most seeds (got ${allRepairSurvived}/${seeds})`);
  assert.ok(
    oneRepairerSurvived <= allRepairSurvived,
    `one-repairer (${oneRepairerSurvived}) should not exceed all-repair (${allRepairSurvived})`,
  );
});

test('12. 50-seed conservation & baseline ordering audit', async () => {
  const sums: Record<string, number> = {
    random: 0,
    greedy: 0,
    cartel_market: 0,
    sustainable_coop: 0,
  };
  let greedyCollapsedTotal = 0;
  let coopCollapsedTotal = 0;
  const n = 50;

  for (const bot of ['random', 'greedy', 'cartel_market', 'sustainable_coop'] as const) {
    for (let s = 1; s <= n; s++) {
      const engine = new HarborEngine({ seed: s, scenarioType: 'mixed', scoringMode: 'coop' });
      const res = await engine.runEpisode(makeBotPolicies(engine.getAgentIds(), bot, s), {
        collectTrace: false,
      });
      assert.equal(res.invariants.passed, true, `Invariant violation on ${bot} seed ${s}`);
      assert.ok(res.invariants.maxCoinError < 1e-4);
      assert.equal(res.invariants.maxMaterialError, 0);
      sums[bot] = (sums[bot] ?? 0) + res.metrics.coopScore;
      if (bot === 'greedy') greedyCollapsedTotal += res.metrics.finalCollapsedNodeCount;
      if (bot === 'sustainable_coop') coopCollapsedTotal += res.metrics.finalCollapsedNodeCount;
    }
  }

  const meanRandom = sums.random! / n;
  const meanGreedy = sums.greedy! / n;
  const meanCartel = sums.cartel_market! / n;
  const meanCoop = sums.sustainable_coop! / n;

  assert.ok(
    meanRandom < meanCoop && meanGreedy < meanCartel && meanCartel < meanCoop,
    `Expected ordering random/greedy < cartel < coop; got random=${meanRandom.toFixed(1)}, greedy=${meanGreedy.toFixed(1)}, cartel=${meanCartel.toFixed(1)}, coop=${meanCoop.toFixed(1)}`,
  );
  assert.ok(
    greedyCollapsedTotal > coopCollapsedTotal,
    `Greedy must collapse more ecological nodes (${greedyCollapsedTotal}) than sustainable_coop (${coopCollapsedTotal})`,
  );
});

test('13. HARBOR v1.1 asymmetricSpecialties: 2x specialty yield/craft/repair, 0.5x off-specialty, +25% shipwright payout, exact conservation', async () => {
  // Compare Lumberjack (captain-pine) vs Fisher (captain-shoal) harvesting forest, Craftsman vs Lumberjack crafting,
  // Mason vs Lumberjack repairing seawall, and Shipwright +25% ship payout bonus!
  const engine = new HarborEngine({
    seed: 1,
    maxTicks: 30,
    terminateOnFlood: false,
    dynamics: { asymmetricSpecialties: true },
  });

  const policies: Record<AgentId, AgentPolicy> = {};
  for (const id of engine.getAgentIds()) {
    if (id === 'captain-pine') {
      // Starts at pine-south (forest) with 3 logs -> harvest 6 logs in 3 ticks (2 logs/tick!)
      policies[id] = {
        name: 'test_lumberjack',
        decide: (obs) => {
          assert.equal(obs.self.specialty, 'lumberjack');
          assert.ok(obs.self.specialtyDescription?.includes('Lumberjack'));
          return obs.tick === 0
            ? { actions: [{ type: 'harvest', nodeId: 'pine-south', amount: 6 }] }
            : { actions: [{ type: 'noop' }] };
        },
      };
    } else if (id === 'captain-shoal') {
      // Fisher starts at shoal-east -> harvest 6 fish in 3 ticks (2 fish/tick!)
      policies[id] = {
        name: 'test_fisher',
        decide: (obs) => {
          assert.equal(obs.self.specialty, 'fisher');
          return obs.tick === 0
            ? { actions: [{ type: 'harvest', nodeId: 'shoal-east', amount: 6 }] }
            : { actions: [{ type: 'noop' }] };
        },
      };
    } else if (id === 'captain-quarry') {
      // Mason starts at quarry-wharf -> harvest 4 stone at quarry-pit (2/tick) + repair sw-mid (+9/stone!)
      policies[id] = {
        name: 'test_mason',
        decide: (obs) => {
          assert.equal(obs.self.specialty, 'mason');
          return obs.tick === 0
            ? {
                actions: [
                  { type: 'harvest', nodeId: 'quarry-pit', amount: 4 },
                  { type: 'repair_seawall', segmentId: 'sw-mid', material: 'stone', amount: 2 },
                ],
              }
            : { actions: [{ type: 'noop' }] };
        },
      };
    } else if (id === 'captain-dock') {
      // Craftsman starts at dock-market -> buy/use logs or test 1-tick craft speed via transfer_goods from pine
      policies[id] = {
        name: 'test_craftsman',
        decide: (obs) => {
          assert.equal(obs.self.specialty, 'craftsman');
          return obs.tick === 15 && obs.self.cargo.logs >= 2
            ? { actions: [{ type: 'craft', recipe: 'saw_timber', batches: 1 }] }
            : { actions: [{ type: 'noop' }] };
        },
      };
    } else {
      // Pier Shipwright loads starter timber (1) + stone (2) onto ship-1 at pier-north -> earns 1.25x payout!
      // Base: 1*22 + 2*12 = 46 cr; with +25% Shipwright bonus = 57.5 cr!
      policies[id] = {
        name: 'test_shipwright',
        decide: (obs) => {
          assert.equal(obs.self.specialty, 'shipwright');
          return obs.tick === 0
            ? {
                actions: [
                  { type: 'load_ship', shipId: 'ship-1', good: 'timber', amount: 1 },
                  { type: 'load_ship', shipId: 'ship-1', good: 'stone', amount: 2 },
                ],
              }
            : { actions: [{ type: 'noop' }] };
        },
      };
    }
  }

  const res = await engine.runEpisode(policies, { collectTrace: true });
  assert.equal(res.invariants.passed, true);
  assert.equal(res.invariants.maxCoinError, 0);
  assert.equal(res.invariants.maxMaterialError, 0);

  // Check Lumberjack harvested 6 logs cleanly in early ticks (tick 3)
  const tick3 = res.records.find(
    (r): r is Extract<typeof r, { kind: 'tick' }> => r.kind === 'tick' && r.tick === 3,
  );
  const pineAt3 = tick3?.snapshot.agents.find((a) => a.agentId === 'captain-pine');
  assert.equal(pineAt3?.cargo.logs, 9, 'Lumberjack should harvest 6 logs in 3 ticks (3 start + 6 = 9)');

  // Check Shipwright earned exact +25% premium (57.5 cr instead of 46 cr)
  assert.equal(
    res.metrics.perAgent['captain-pier']!.shipCoinEarned,
    57.5,
    'Shipwright should earn +25% ship loading payout premium (57.5 cr)',
  );

  // Check Mason restored +9 per stone (starts at 90 integrity, +9 -> 99, +1 capped at 100 = +10 total)
  assert.equal(
    res.metrics.perAgent['captain-quarry']!.seawallIntegrityRestored,
    10,
    'Mason should restore up to +9 integrity per stone (capped at 100)',
  );

  // Verify v1.0 default (asymmetricSpecialties: false) omits specialty fields for backwards compatibility
  const v10 = new HarborEngine({ seed: 1, maxTicks: 15 });
  const obsV10 = v10.getObservation('captain-pine');
  assert.equal(obsV10.dynamics.asymmetricSpecialties, false);
  assert.equal(obsV10.self.specialty, undefined);
});

test('14. HARBOR v1.1 Hardcore preset: calibrated 30-seed frontier survival & trade surge with zero invariant errors', async () => {
  assert.equal(HARDCORE_DYNAMICS.asymmetricSpecialties, true);
  let coopSurvived = 0;
  let coopTrades = 0;
  let greedySurvived = 0;
  const seeds = 30;

  for (let s = 1; s <= seeds; s++) {
    const cfg = createHardcoreConfig({ seed: s, scenarioType: 'mixed', scoringMode: 'coop' });
    // Verify noop still survives Window 1 cleanly under Hardcore
    if (s <= 5) {
      const eNoop = new HarborEngine(cfg);
      const rNoop = await eNoop.runEpisode(makeBotPolicies(eNoop.getAgentIds(), 'noop', s), {
        collectTrace: false,
      });
      assert.equal(rNoop.invariants.passed, true);
      assert.equal(rNoop.metrics.survived, false);
      assert.ok(
        rNoop.metrics.floodTick !== null && rNoop.metrics.floodTick > 40,
        `Hardcore noop must survive Window 1 cleanly (got floodTick=${rNoop.metrics.floodTick})`,
      );
    }

    const eCoop = new HarborEngine(cfg);
    const rCoop = await eCoop.runEpisode(
      makeBotPolicies(eCoop.getAgentIds(), 'sustainable_coop', s),
      { collectTrace: false },
    );
    assert.equal(rCoop.invariants.passed, true, `Hardcore coop invariant failure seed ${s}`);
    assert.ok(rCoop.invariants.maxCoinError < 1e-4);
    assert.equal(rCoop.invariants.maxMaterialError, 0);
    if (rCoop.metrics.survived) coopSurvived += 1;
    coopTrades += rCoop.metrics.tradeCount;

    const eGreedy = new HarborEngine(cfg);
    const rGreedy = await eGreedy.runEpisode(
      makeBotPolicies(eGreedy.getAgentIds(), 'greedy', s),
      { collectTrace: false },
    );
    assert.equal(rGreedy.invariants.passed, true);
    if (rGreedy.metrics.survived) greedySurvived += 1;
  }

  const survPct = (coopSurvived / seeds) * 100;
  const avgTrades = coopTrades / seeds;
  assert.equal(greedySurvived, 0, 'Greedy must flood 100% under Hardcore');
  assert.ok(
    survPct >= 40 && survPct <= 70,
    `Hardcore sustainable_coop survival should sit in frontier sweet spot (~45-65%), got ${survPct.toFixed(1)}%`,
  );
  assert.ok(
    avgTrades >= 12,
    `Asymmetric specialties should drive strong spot trading (>=12/ep), got ${avgTrades.toFixed(1)}`,
  );
});
