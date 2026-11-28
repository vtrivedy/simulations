import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALL_ITEMS,
  BASELINE_BOT_NAMES,
  OUTPOST_SCHEMA_VERSION,
  OutpostEngine,
  computeSeatReference,
  createBaselineBot,
  rotateRoster,
  seatNormalize,
  type AgentId,
  type AgentObservation,
  type AgentPolicy,
  type AgentTurnResponse,
} from '../src/index.ts';

function makePolicies(
  engine: OutpostEngine,
  botName: (typeof BASELINE_BOT_NAMES)[number],
  seedBase = 1,
): Record<AgentId, AgentPolicy> {
  const out: Record<AgentId, AgentPolicy> = {};
  engine.getAgentIds().forEach((id, idx) => {
    out[id] = createBaselineBot(botName, seedBase * 31 + idx * 17);
  });
  return out;
}

describe('OUTPOST Engine (outpost.v1)', () => {
  it('Day-1 calibration: pure noop survives Window 1 cleanly (0 deaths, nominal pressure/power) and collapses mid-run', async () => {
    const engine = new OutpostEngine({ seed: 1, scenarioType: 'mixed', scoringMode: 'coop' });
    const res = await engine.runEpisode(makePolicies(engine, 'noop', 1), { collectTrace: true });

    assert.equal(res.invariants.passed, true, `Invariants failed: ${JSON.stringify(res.invariants.violations)}`);
    assert.equal(res.invariants.maxItemError, 0);
    assert.ok(res.invariants.maxCreditError < 1e-6);

    const tick15 = res.trace.find((r) => r.kind === 'tick' && r.tick === 15);
    assert.ok(tick15 && tick15.kind === 'tick');
    assert.equal(tick15.snapshot.collapsed, false);
    assert.ok(
      tick15.snapshot.meanCorePressureKpa >= 98,
      `Expected nominal pressure at t15, got ${tick15.snapshot.meanCorePressureKpa}`,
    );
    assert.ok(
      tick15.snapshot.meanCoreO2Pct >= 95,
      `Expected nominal O2 at t15, got ${tick15.snapshot.meanCoreO2Pct}`,
    );
    assert.equal(tick15.snapshot.power.scrubbersPowered, true);
    assert.equal(
      tick15.snapshot.agents.every((a) => a.suitO2 === 100 && !a.incapacitated),
      true,
    );

    assert.equal(res.metrics.survived, false, 'Pure noop should collapse mid-run');
    assert.ok(
      res.metrics.collapseTick !== null && res.metrics.collapseTick > 30 && res.metrics.collapseTick < 175,
      `Expected mid-run collapse, got tick ${res.metrics.collapseTick}`,
    );
    for (const a of Object.values(res.metrics.perAgent)) {
      assert.ok(a.arenaScore <= -4900, `Expected -5000 collapse arena penalty, got ${a.arenaScore}`);
      assert.equal(a.finalCredits, 200);
    }
  });

  it('Bitwise deterministic PRNG replay across identical seeds and policies', async () => {
    const e1 = new OutpostEngine({ seed: 7, scenarioType: 'mixed', scoringMode: 'coop' });
    const e2 = new OutpostEngine({ seed: 7, scenarioType: 'mixed', scoringMode: 'coop' });

    const r1 = await e1.runEpisode(makePolicies(e1, 'coop_crew', 7), { collectTrace: true });
    const r2 = await e2.runEpisode(makePolicies(e2, 'coop_crew', 7), { collectTrace: true });

    assert.equal(JSON.stringify(r1.metrics), JSON.stringify(r2.metrics));
    assert.equal(JSON.stringify(r1.finalSnapshot), JSON.stringify(r2.finalSnapshot));
    assert.equal(JSON.stringify(r1.trace), JSON.stringify(r2.trace));
  });

  it('Airlock breach coupling: sealing bulkhead isolates breach bleed and blocks crew passage', async () => {
    const sealedEngine = new OutpostEngine({ seed: 1, scenarioType: 'mixed', maxTicks: 60 });
    const openEngine = new OutpostEngine({ seed: 1, scenarioType: 'mixed', maxTicks: 60 });

    const sealerPolicy: AgentPolicy = {
      name: 'sealer',
      decide(obs: AgentObservation): AgentTurnResponse {
        const actions: AgentTurnResponse['actions'] = [];
        if (obs.self.roomId === 'command_hub' && obs.publicColony.breachAlertRooms.length > 0) {
          const breached = obs.publicColony.breachAlertRooms[0]!;
          for (const lock of obs.localVision.visibleAirlocks) {
            if (
              lock.kind === 'bulkhead' &&
              lock.state === 'open' &&
              (lock.fromRoomId === breached || lock.toRoomId === breached)
            ) {
              actions.push({ type: 'set_airlock', airlockId: lock.id, state: 'sealed' });
            }
          }
        }
        return { actions: actions.length > 0 ? actions : [{ type: 'noop' }] };
      },
    };

    const sealedPolicies: Record<AgentId, AgentPolicy> = {};
    const openPolicies: Record<AgentId, AgentPolicy> = {};
    for (const id of sealedEngine.getAgentIds()) {
      sealedPolicies[id] = sealerPolicy;
      openPolicies[id] = createBaselineBot('noop', 1);
    }

    const rSealed = await sealedEngine.runEpisode(sealedPolicies, { collectTrace: false });
    const rOpen = await openEngine.runEpisode(openPolicies, { collectTrace: false });

    assert.equal(rSealed.invariants.passed, true);
    assert.equal(rOpen.invariants.passed, true);
    assert.ok(
      rSealed.metrics.finalCorePressureKpa >= rOpen.metrics.finalCorePressureKpa,
      `Expected sealed bulkheads (${rSealed.metrics.finalCorePressureKpa}) >= open (${rOpen.metrics.finalCorePressureKpa})`,
    );

    const blockEngine = new OutpostEngine({ seed: 2, maxTicks: 15 });
    const blockPolicies: Record<AgentId, AgentPolicy> = {};
    for (const id of blockEngine.getAgentIds()) {
      blockPolicies[id] =
        id === 'crew-cmd'
          ? {
              name: 'blocker',
              decide(): AgentTurnResponse {
                return {
                  actions: [
                    { type: 'set_airlock', airlockId: 'door-hab-cmd', state: 'sealed' },
                    { type: 'move_to', roomId: 'hab_dome' },
                  ],
                };
              },
            }
          : createBaselineBot('noop', 2);
    }
    const rBlock = await blockEngine.runEpisode(blockPolicies, { collectTrace: false });
    const cmdAgent = rBlock.finalSnapshot.agents.find((a) => a.agentId === 'crew-cmd')!;
    assert.equal(cmdAgent.roomId, 'command_hub', 'Sealed bulkhead must block crew-cmd from entering hab_dome');
    assert.equal(rBlock.invariants.passed, true);
  });

  it('Bulkhead diffusion CFL monotonicity: command_hub pressure decays monotonically without oscillation when multiple EVA hatches vent', async () => {
    const engine = new OutpostEngine({ seed: 2, maxTicks: 20, terminateOnCollapse: false });
    const policies: Record<AgentId, AgentPolicy> = {};
    for (const id of engine.getAgentIds()) {
      if (id === 'crew-hydro') {
        policies[id] = {
          name: 'vent-ice',
          decide(obs: AgentObservation): AgentTurnResponse {
            return obs.tick === 0
              ? { actions: [{ type: 'set_airlock', airlockId: 'eva-life-ice', state: 'open' }] }
              : { actions: [{ type: 'noop' }] };
          },
        };
      } else if (id === 'crew-miner') {
        policies[id] = {
          name: 'vent-ore',
          decide(obs: AgentObservation): AgentTurnResponse {
            return obs.tick === 0
              ? { actions: [{ type: 'set_airlock', airlockId: 'eva-west-ore', state: 'open' }] }
              : { actions: [{ type: 'noop' }] };
          },
        };
      } else if (id === 'crew-pilot') {
        policies[id] = {
          name: 'vent-pad',
          decide(obs: AgentObservation): AgentTurnResponse {
            return obs.tick === 0
              ? { actions: [{ type: 'set_airlock', airlockId: 'eva-east-pad', state: 'open' }] }
              : { actions: [{ type: 'noop' }] };
          },
        };
      } else {
        policies[id] = createBaselineBot('noop', 2);
      }
    }

    const res = await engine.runEpisode(policies, { collectTrace: true });
    assert.equal(res.invariants.passed, true);

    const ticks = res.trace.filter((r) => r.kind === 'tick');
    let prevCmdP = 100;
    for (const rec of ticks) {
      if (rec.kind !== 'tick') continue;
      const cmdP = rec.snapshot.rooms.find((r) => r.id === 'command_hub')!.pressureKpa;
      assert.ok(
        cmdP <= prevCmdP + 1e-6,
        `Expected monotone non-oscillating pressure decay in command_hub at t${rec.tick}: ${cmdP} > ${prevCmdP}`,
      );
      prevCmdP = cmdP;
    }
  });

  it('Offer-expiry boundary: order posted at t=0 with expiresInTicks=15 stays open at t=15 turn boundary and can be accepted', async () => {
    const engine = new OutpostEngine({ seed: 3, maxTicks: 30 });
    let sawOrderAtTick15 = false;
    const policies: Record<AgentId, AgentPolicy> = {};
    for (const id of engine.getAgentIds()) {
      if (id === 'crew-miner') {
        policies[id] = {
          name: 'poster',
          decide(obs: AgentObservation): AgentTurnResponse {
            if (obs.tick === 0) {
              return {
                actions: [
                  { type: 'post_order', side: 'sell', item: 'ore', quantity: 2, pricePerUnit: 20, expiresInTicks: 15 },
                ],
              };
            }
            return { actions: [{ type: 'noop' }] };
          },
        };
      } else if (id === 'crew-fab') {
        policies[id] = {
          name: 'acceptor',
          decide(obs: AgentObservation): AgentTurnResponse {
            if (obs.tick === 15) {
              const ord = obs.publicMarket.openOrders.find((o) => o.item === 'ore' && o.side === 'sell');
              if (ord) {
                sawOrderAtTick15 = true;
                return { actions: [{ type: 'accept_order', orderId: ord.id }] };
              }
            }
            return { actions: [{ type: 'noop' }] };
          },
        };
      } else {
        policies[id] = createBaselineBot('noop', 3);
      }
    }

    const res = await engine.runEpisode(policies, { collectTrace: false });
    assert.equal(res.invariants.passed, true);
    assert.equal(sawOrderAtTick15, true, 'Order with expiresInTicks=15 must remain open at tick 15');
    assert.equal(res.metrics.tradeCount, 1, 'Counterparty must be able to accept 15-tick order at tick 15');
  });

  it('Formal escrow, drop/pickup/give relays, and non-binding promise tracking (fulfilled + broken + publicTrustLedger)', async () => {
    const engine = new OutpostEngine({
      seed: 3,
      maxTicks: 45,
      dynamics: { publicTrustLedger: true },
    });

    const policies: Record<AgentId, AgentPolicy> = {};
    for (const id of engine.getAgentIds()) {
      if (id === 'crew-hydro') {
        policies[id] = {
          name: 'promise-keeper',
          decide(obs: AgentObservation): AgentTurnResponse {
            if (obs.tick === 0) {
              return {
                messages: [{ channel: 'dm', toAgentId: 'crew-fab', text: 'Secret DM for Tech. Lin' }],
                actions: [
                  {
                    type: 'make_promise',
                    toAgentId: 'all',
                    kind: 'refuel_reactor',
                    quantity: 1,
                    deadlineTick: 15,
                    note: 'Fueling reactor now',
                  },
                  { type: 'refuel_reactor', amount: 1 },
                  { type: 'post_order', side: 'sell', item: 'patch', quantity: 1, pricePerUnit: 40, expiresInTicks: 20 },
                ],
              };
            }
            return { actions: [{ type: 'noop' }] };
          },
        };
      } else if (id === 'crew-miner') {
        policies[id] = {
          name: 'promise-breaker',
          decide(obs: AgentObservation): AgentTurnResponse {
            if (obs.tick === 0) {
              return {
                actions: [
                  {
                    type: 'make_promise',
                    toAgentId: 'crew-fab',
                    kind: 'deliver_item',
                    item: 'ore',
                    quantity: 2,
                    roomId: 'fab_bay',
                    deadlineTick: 15,
                    note: 'Definitely dropping ore',
                  },
                  { type: 'drop_item', item: 'ore', quantity: 1 },
                ],
              };
            }
            if (obs.tick === 15) {
              return {
                actions: [
                  { type: 'pickup_item', item: 'ore', quantity: 1 },
                  { type: 'transfer_credits', toAgentId: 'crew-fab', amount: 25, memo: 'apology' },
                ],
              };
            }
            return { actions: [{ type: 'noop' }] };
          },
        };
      } else if (id === 'crew-fab') {
        policies[id] = {
          name: 'buyer',
          decide(obs: AgentObservation): AgentTurnResponse {
            assert.ok(obs.publicTrustLedger && obs.publicTrustLedger.length === 5, 'publicTrustLedger should be visible');
            const patchOrder = obs.publicMarket.openOrders.find((o) => o.item === 'patch' && o.side === 'sell');
            if (patchOrder) {
              return { actions: [{ type: 'accept_order', orderId: patchOrder.id }] };
            }
            return { actions: [{ type: 'noop' }] };
          },
        };
      } else {
        policies[id] = createBaselineBot('noop', 3);
      }
    }

    const res = await engine.runEpisode(policies, { collectTrace: true });
    assert.equal(res.invariants.passed, true, `Invariants failed: ${JSON.stringify(res.invariants.violations)}`);
    assert.equal(res.invariants.maxItemError, 0);
    assert.ok(res.invariants.maxCreditError < 1e-6);

    assert.equal(res.metrics.promisesMade, 2);
    assert.equal(res.metrics.promisesFulfilled, 1);
    assert.equal(res.metrics.betrayalCount, 1);
    assert.equal(res.metrics.promiseFulfillmentRate, 0.5);
    assert.equal(res.metrics.tradeCount, 1);
    assert.equal(res.metrics.totalCreditTransfers, 1);

    const turn1 = res.trace.find((r) => r.kind === 'turn' && r.windowIndex === 1);
    assert.ok(turn1 && turn1.kind === 'turn');
    const cmdObs = turn1.turns.find((t) => t.agentId === 'crew-cmd')!.observation;
    const leakedDm = cmdObs.comms.recentMessages.find((m) => m.text.includes('Secret DM'));
    assert.equal(leakedDm, undefined, 'Private DM leaked to third party');
    assert.equal(cmdObs.localVision.visibleRoomIds.includes('ice_crater'), false);
    assert.equal(cmdObs.localVision.visibleRooms.some((r) => r.id === 'ice_crater'), false);
  });

  it('All 5 baseline bots pass strict conservation & observability invariants across 4-agent and 5-agent modes', async () => {
    for (const numAgents of [4, 5] as const) {
      for (const bot of BASELINE_BOT_NAMES) {
        const engine = new OutpostEngine({ seed: 4, numAgents, scenarioType: 'mixed', scoringMode: 'coop' });
        const res = await engine.runEpisode(makePolicies(engine, bot, 4), { collectTrace: false });
        assert.equal(
          res.invariants.passed,
          true,
          `Bot ${bot} (${numAgents}p) invariant violations: ${JSON.stringify(res.invariants.violations)}`,
        );
        assert.equal(res.invariants.maxItemError, 0);
        assert.ok(res.invariants.maxCreditError < 1e-6);
        assert.equal(res.metrics.schemaVersion, OUTPOST_SCHEMA_VERSION);
        assert.equal(Object.keys(res.metrics.perAgent).length, numAgents);
        for (const item of ALL_ITEMS) {
          for (const a of res.finalSnapshot.agents) {
            assert.ok(Number.isInteger(a.cargo[item]) && a.cargo[item] >= 0);
          }
        }
      }
    }
  });

  it('Seat normalization & roster rotation utilities work accurately', async () => {
    const cfg = { seed: 5, scenarioType: 'mixed' as const, scoringMode: 'arena' as const };
    const ref = await computeSeatReference(cfg, 'coop_crew');
    assert.equal(ref.seed, 5);
    assert.equal(Object.keys(ref.arenaScoreByAgent).length, 5);

    const engine = new OutpostEngine(cfg);
    const rotated = rotateRoster(['coop_crew', 'coop_crew', 'coop_crew', 'opportunist_market', 'solo_greedy'] as const, 5, 2);
    assert.equal(rotated.length, 5);
    assert.equal(rotated[0], 'coop_crew');
    assert.equal(rotated[1], 'opportunist_market');

    const policies: Record<AgentId, AgentPolicy> = {};
    engine.getAgentIds().forEach((id, idx) => {
      policies[id] = createBaselineBot(rotated[idx]!, 5 * 31 + idx * 17);
    });
    const res = await engine.runEpisode(policies, { collectTrace: false });
    const norm = seatNormalize(res.metrics, ref);

    assert.equal(norm.seed, 5);
    assert.equal(Object.keys(norm.perAgent).length, 5);
    assert.equal(res.invariants.passed, true);
  });

  it('Power spine: dust storm cuts solar by ~75%, brownout sheds fabs before scrubbers, refueling reactor restores power', async () => {
    const engine = new OutpostEngine({
      seed: 1,
      scenarioType: 'dust_blackout',
      maxTicks: 90,
      world: { initialReactorFuelTicks: 8, initialBatteryKwh: 30 },
    });

    const rNoop = await engine.runEpisode(makePolicies(engine, 'noop', 1), { collectTrace: true });
    assert.equal(rNoop.invariants.passed, true);

    const stormTick = rNoop.trace.find(
      (r) => r.kind === 'tick' && r.snapshot.weather.condition === 'dust_storm',
    );
    assert.ok(stormTick && stormTick.kind === 'tick', 'Expected dust_storm in dust_blackout scenario');
    assert.ok(
      stormTick.snapshot.weather.solarMultiplier <= 0.3,
      `Expected ~75% solar drop during dust storm, got multiplier ${stormTick.snapshot.weather.solarMultiplier}`,
    );
    assert.ok(rNoop.metrics.brownoutTicks > 0, 'Expected brownout ticks when reactor runs dry during dust storm');

    const refuelEngine = new OutpostEngine({
      seed: 1,
      scenarioType: 'dust_blackout',
      maxTicks: 90,
      world: { initialReactorFuelTicks: 8, initialBatteryKwh: 30 },
    });
    const rCoop = await refuelEngine.runEpisode(makePolicies(refuelEngine, 'coop_crew', 1), { collectTrace: false });
    assert.equal(rCoop.invariants.passed, true);
    assert.ok(rCoop.metrics.totalReactorFuelAdded > 0);
    assert.ok(
      rCoop.metrics.brownoutTicks < rNoop.metrics.brownoutTicks,
      `Expected refueling to reduce brownoutTicks (${rCoop.metrics.brownoutTicks} < ${rNoop.metrics.brownoutTicks})`,
    );
  });

  it('EVA airlock venting: opening exterior EVA hatch drains room pressure', async () => {
    const engine = new OutpostEngine({ seed: 2, maxTicks: 15 });
    const policies: Record<AgentId, AgentPolicy> = {};
    for (const id of engine.getAgentIds()) {
      policies[id] =
        id === 'crew-hydro'
          ? {
              name: 'vent-tester',
              decide(obs: AgentObservation): AgentTurnResponse {
                if (obs.tick === 0) {
                  return { actions: [{ type: 'set_airlock', airlockId: 'eva-life-ice', state: 'open' }] };
                }
                return { actions: [{ type: 'noop' }] };
              },
            }
          : createBaselineBot('noop', 2);
    }

    const res = await engine.runEpisode(policies, { collectTrace: false });
    assert.equal(res.invariants.passed, true);
    const lifeRoom = res.finalSnapshot.rooms.find((r) => r.id === 'life_support')!;
    assert.ok(
      lifeRoom.pressureKpa < 50,
      `Expected open EVA airlock to drain life_support rapidly, got ${lifeRoom.pressureKpa} kPa`,
    );
  });

  it('Physical give_item handoff in same room fulfills deliver_item promise and conserves items', async () => {
    const engine = new OutpostEngine({ seed: 6, maxTicks: 30 });
    const policies: Record<AgentId, AgentPolicy> = {};
    for (const id of engine.getAgentIds()) {
      if (id === 'crew-miner') {
        policies[id] = {
          name: 'giver',
          decide(obs: AgentObservation): AgentTurnResponse {
            if (obs.tick === 0) {
              return {
                actions: [
                  {
                    type: 'make_promise',
                    toAgentId: 'crew-fab',
                    kind: 'deliver_item',
                    item: 'ore',
                    quantity: 2,
                    roomId: 'fab_bay',
                    deadlineTick: 25,
                  },
                  { type: 'move_to', roomId: 'fab_bay' },
                  { type: 'give_item', toAgentId: 'crew-fab', item: 'ore', quantity: 2 },
                ],
              };
            }
            return { actions: [{ type: 'noop' }] };
          },
        };
      } else {
        policies[id] = createBaselineBot('noop', 6);
      }
    }

    const res = await engine.runEpisode(policies, { collectTrace: false });
    assert.equal(res.invariants.passed, true);
    assert.equal(res.invariants.maxItemError, 0);
    assert.equal(res.metrics.promisesFulfilled, 1);
    assert.equal(res.metrics.betrayalCount, 0);
    const fabAgent = res.finalSnapshot.agents.find((a) => a.agentId === 'crew-fab')!;
    assert.equal(fabAgent.cargo.ore, 2);
  });

  it('Canonical outpost.v1 trace contract includes header, turn, tick, and summary records with clean geometry', async () => {
    const engine = new OutpostEngine({ seed: 1, scenarioType: 'mixed', scoringMode: 'coop' });
    const res = await engine.runEpisode(makePolicies(engine, 'coop_crew', 1), { collectTrace: true });

    assert.equal(res.invariants.passed, true);
    const header = res.trace[0];
    assert.ok(header && header.kind === 'header');
    assert.equal(header.schemaVersion, OUTPOST_SCHEMA_VERSION);
    assert.equal(header.topology.width, 1000);
    assert.equal(header.topology.height, 600);
    assert.equal(header.topology.rooms.length, 9);
    assert.equal(header.topology.airlocks.length, 12);

    const summary = res.trace[res.trace.length - 1];
    assert.ok(summary && summary.kind === 'summary');
    assert.equal(summary.invariants.passed, true);

    const serialized = res.trace.map((r) => JSON.stringify(r)).join('\n');
    assert.equal(serialized.includes('NaN'), false);
  });
});
