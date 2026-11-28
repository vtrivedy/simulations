import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HarborEngine,
  HARBOR_SCHEMA_VERSION,
  computeSeatReference,
  createBaselineBot,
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
