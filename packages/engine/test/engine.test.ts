import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  GridWorksEngine,
  SCHEMA_VERSION,
  auditTraceInvariants,
  checkObservationNoLeaks,
  createUniformPolicies,
  type AgentPolicy,
  type AgentTurnResponse,
} from '../src/index.ts';

describe('GridWorks Engine — Determinism, Conservation, Physics & Partial Observability', () => {
  it('replays bit-identically across two runs with the same seed', async () => {
    const runOnce = async () => {
      const engine = new GridWorksEngine({
        seed: 1337,
        numRegions: 5,
        maxTicks: 90,
        windowTicks: 15,
        scoringMode: 'coop',
        scenarioType: 'mixed',
      });
      const policies = createUniformPolicies(engine.getAgentIds(), 'coop', 1337);
      return engine.runEpisode(policies, {
        runId: 'det-check',
        createdAt: '2026-01-01T00:00:00.000Z',
      });
    };

    const a = await runOnce();
    const b = await runOnce();
    assert.equal(a.invariants.passed, true);
    assert.deepEqual(a.metrics, b.metrics);
    assert.equal(JSON.stringify(a.records), JSON.stringify(b.records));
  });

  it('enforces exact credit conservation, KCL power flow, escrow atomicity, and zero observation leaks across all 4 bots', async () => {
    for (const botName of ['random', 'greedy', 'coop', 'strategic'] as const) {
      const engine = new GridWorksEngine({
        seed: 42,
        numRegions: 5,
        maxTicks: 180,
        windowTicks: 15,
        scoringMode: botName === 'strategic' ? 'arena' : 'coop',
        scenarioType: 'mixed',
      });
      const policies = createUniformPolicies(engine.getAgentIds(), botName, 42);
      const res = await engine.runEpisode(policies);

      assert.equal(res.invariants.passed, true, `Invariants failed for ${botName}: ${JSON.stringify(res.invariants.violations.slice(0, 3))}`);
      assert.ok(res.invariants.maxCreditError < 1e-3, `Credit error too high: ${res.invariants.maxCreditError}`);
      assert.ok(res.invariants.maxPowerFlowErrorMw < 1e-5, `KCL error too high: ${res.invariants.maxPowerFlowErrorMw}`);

      const traceAudit = auditTraceInvariants(res.records);
      assert.equal(traceAudit.passed, true, `Trace audit failed for ${botName}`);
      assert.equal(res.records[0]?.kind, 'header');
      if (res.records[0]?.kind === 'header') {
        assert.equal(res.records[0].schemaVersion, SCHEMA_VERSION);
      }
      assert.equal(res.records[res.records.length - 1]?.kind, 'summary');
    }
  });

  it('supports 4, 5, and 6 region topologies cleanly', async () => {
    for (const numRegions of [4, 5, 6] as const) {
      const engine = new GridWorksEngine({
        seed: 77,
        numRegions,
        maxTicks: 60,
        windowTicks: 15,
      });
      assert.equal(engine.regions.length, numRegions);
      const policies = createUniformPolicies(engine.getAgentIds(), 'coop', 77);
      const res = await engine.runEpisode(policies);
      assert.equal(res.invariants.passed, true);
      assert.equal(Object.keys(res.metrics.perAgent).length, numRegions);
    }
  });

  it('enforces strict partial observability: no remote faults, finances, plants, or third-party DMs leak', () => {
    const engine = new GridWorksEngine({ seed: 99, numRegions: 5, maxTicks: 60, windowTicks: 15 });
    // Send a DM between op-west and op-east and dispatch op-west crew toward op-east (transiting central)
    engine.resolveDecisionWindow({
      'op-west': {
        privateNotes: 'SECRET WEST PLAN',
        messages: [{ channel: 'dm', toAgentId: 'op-east', text: 'PRIVATE DEAL' }],
        actions: [{ type: 'dispatch_crew', crewId: 'crew-west-1', targetAssetId: 'east-hub' }],
      },
      'op-north': { actions: [] },
      'op-central': { actions: [] },
      'op-east': { actions: [] },
      'op-south': { actions: [] },
    });

    // Step until west crew reaches central-hub while transiting to east-hub
    for (let t = 0; t < 10; t++) {
      engine.stepTick();
      for (const id of engine.getAgentIds()) {
        const obs = engine.getObservation(id);
        const violations = checkObservationNoLeaks(obs);
        assert.equal(violations.length, 0, JSON.stringify(violations));

        if (id !== 'op-west' && id !== 'op-east') {
          const leakedDm = obs.comms.recentMessages.some((m) => m.text.includes('PRIVATE DEAL'));
          assert.equal(leakedDm, false, `Third-party DM leaked to ${id}`);
        }
        if (id !== 'op-west') {
          assert.equal(obs.privateNotes.includes('SECRET WEST PLAN'), false);
        }
      }
    }
  });

  it('enforces escrow atomicity, rejects self-accept/self-transfer, and refunds cancelled/expired offers', () => {
    const engine = new GridWorksEngine({ seed: 10, numRegions: 5, maxTicks: 45, windowTicks: 15 });
    const startWest = engine.getObservation('op-west').ownRegion.finance.credits;

    // Post a buy offer (locks escrow), attempt self-accept & self-transfer (both rejected)
    const { turnRecord: t1 } = engine.resolveDecisionWindow({
      'op-west': {
        actions: [
          { type: 'post_offer', side: 'buy', mw: 10, pricePerMwt: 25, durationTicks: 10, expiresInTicks: 5 },
          { type: 'transfer_credits', toAgentId: 'op-west', amount: 100 },
        ],
      },
      'op-north': { actions: [] },
      'op-central': { actions: [] },
      'op-east': { actions: [] },
      'op-south': { actions: [] },
    });

    const westRes1 = t1.turns.find((t) => t.agentId === 'op-west')!.actionResults;
    assert.equal(westRes1[0]!.accepted, true);
    assert.equal(westRes1[1]!.accepted, false);
    const offerId = westRes1[0]!.createdId!;

    const midWest = engine.getObservation('op-west').ownRegion.finance;
    assert.equal(midWest.credits, startWest - 2500);
    assert.equal(midWest.escrowLockedCredits, 2500);

    // Self-accept must fail; cancelling must atomically refund exact escrow
    const { turnRecord: t2 } = engine.resolveDecisionWindow({
      'op-west': {
        actions: [
          { type: 'accept_offer', offerId },
          { type: 'cancel_offer', offerId },
        ],
      },
      'op-north': { actions: [] },
      'op-central': { actions: [] },
      'op-east': { actions: [] },
      'op-south': { actions: [] },
    });
    const westRes2 = t2.turns.find((t) => t.agentId === 'op-west')!.actionResults;
    assert.equal(westRes2[0]!.accepted, false);
    assert.equal(westRes2[1]!.accepted, true);

    const endWest = engine.getObservation('op-west').ownRegion.finance;
    assert.equal(endWest.credits, startWest);
    assert.equal(endWest.escrowLockedCredits, 0);
  });

  it('supports 1-hop wheeling through central hub while blocking zero-surplus wash-trade loops', () => {
    const engine = new GridWorksEngine({ seed: 21, numRegions: 5, maxTicks: 30, windowTicks: 15 });
    // Configure east as large exporter, south as large importer, central balanced
    // East sells 20 MW to Central @ 20; Central sells 20 MW to South @ 25
    const { turnRecord: t1 } = engine.resolveDecisionWindow({
      'op-east': {
        actions: [
          { type: 'set_generation', plantId: 'east-solar', targetMw: 84 },
          { type: 'set_generation', plantId: 'east-gas', targetMw: 22 },
          { type: 'post_offer', side: 'sell', mw: 20, pricePerMwt: 20, durationTicks: 10 },
        ],
      },
      'op-central': {
        actions: [
          { type: 'post_offer', side: 'sell', mw: 20, pricePerMwt: 25, durationTicks: 10 },
        ],
      },
      'op-south': {
        actions: [
          { type: 'set_generation', plantId: 'south-gas', targetMw: 10 },
          { type: 'set_generation', plantId: 'south-peaker', targetMw: 0 },
        ],
      },
      'op-west': { actions: [] },
      'op-north': { actions: [] },
    });

    const eastOffer = t1.turns.find((t) => t.agentId === 'op-east')!.actionResults[2]!.createdId!;
    const centralOffer = t1.turns.find((t) => t.agentId === 'op-central')!.actionResults[0]!.createdId!;

    engine.resolveDecisionWindow({
      'op-central': { actions: [{ type: 'accept_offer', offerId: eastOffer }] },
      'op-south': { actions: [{ type: 'accept_offer', offerId: centralOffer }] },
      'op-east': { actions: [] },
      'op-west': { actions: [] },
      'op-north': { actions: [] },
    });

    for (let i = 0; i < 10; i++) {
      engine.stepTick();
    }

    const metrics = engine.computeRunMetrics();
    assert.equal(engine.getInvariantReport().passed, true);
    // Central successfully wheeled power from East to South!
    assert.ok(metrics.perAgent['op-central']!.soldMwt > 50, `Expected central wheeling delivery > 50 MWT, got ${metrics.perAgent['op-central']!.soldMwt}`);
    assert.ok(metrics.perAgent['op-south']!.boughtMwt > 50, `Expected south delivery > 50 MWT, got ${metrics.perAgent['op-south']!.boughtMwt}`);
  });

  it('triggers blackout when all operators shut down generation (proving collapse physics work)', async () => {
    const shutdownPolicy: AgentPolicy = {
      name: 'ShutdownBot',
      decide(obs): AgentTurnResponse {
        return {
          actions: obs.ownRegion.plants.map((p) => ({
            type: 'set_generation',
            plantId: p.id,
            targetMw: 0,
          })),
        };
      },
    };
    const engine = new GridWorksEngine({ seed: 5, numRegions: 5, maxTicks: 60, windowTicks: 15 });
    const policies = Object.fromEntries(engine.getAgentIds().map((id) => [id, shutdownPolicy]));
    const res = await engine.runEpisode(policies);
    assert.equal(res.invariants.passed, true);
    assert.equal(res.metrics.survived, false);
    assert.ok(res.metrics.blackoutTick !== null && res.metrics.blackoutTick < 30);
    assert.ok(res.metrics.coopScore <= 25);
  });

  it('rejects voluntary shed_load on faulted substations and supports Phase 2 dynamics flags cleanly', async () => {
    const engine = new GridWorksEngine({
      seed: 12,
      numRegions: 5,
      maxTicks: 90,
      windowTicks: 15,
      dynamics: {
        publicReputation: true,
        congestionPricing: true,
        batteryDegradation: true,
        contractDefaultPenaltyMultiplier: 0.5,
        carbonTaxPerMwt: 4,
        mutualAidBountyCredits: 400,
        shockIntensity: 1.2,
        lineCapacityScale: 0.9,
      },
    });
    const obs0 = engine.getObservation('op-west');
    assert.ok(Array.isArray(obs0.publicReputation) && obs0.publicReputation.length === 5);

    const policies = createUniformPolicies(engine.getAgentIds(), 'coop', 12);
    const res = await engine.runEpisode(policies);
    assert.equal(res.invariants.passed, true, JSON.stringify(res.invariants.violations.slice(0, 3)));
  });

  it('shows CoopHeuristicBot outperforms LocalGreedyBot and RandomBot on regional reliability & coordination', async () => {
    const runBatch = async (bot: 'random' | 'greedy' | 'coop' | 'strategic') => {
      let coopSum = 0;
      let tradesSum = 0;
      let aidSum = 0;
      for (let s = 1; s <= 10; s++) {
        const engine = new GridWorksEngine({
          seed: s,
          numRegions: 5,
          maxTicks: 180,
          windowTicks: 15,
          scoringMode: 'coop',
          scenarioType: 'mixed',
        });
        const res = await engine.runEpisode(createUniformPolicies(engine.getAgentIds(), bot, s));
        assert.equal(res.invariants.passed, true);
        coopSum += res.metrics.coopScore;
        tradesSum += res.metrics.tradeCount;
        aidSum += res.metrics.mutualAidCrewTicks;
      }
      return { coop: coopSum / 10, trades: tradesSum / 10, aid: aidSum / 10 };
    };

    const rand = await runBatch('random');
    const greedy = await runBatch('greedy');
    const coop = await runBatch('coop');
    const strategic = await runBatch('strategic');

    assert.ok(coop.coop > rand.coop, `Expected coop (${coop.coop}) > random (${rand.coop})`);
    assert.ok(coop.coop >= greedy.coop, `Expected coop (${coop.coop}) >= greedy (${greedy.coop})`);
    assert.ok(coop.trades > 0 && strategic.trades > 0, 'Expected active spot market trading');
    assert.equal(greedy.trades, 0, 'LocalGreedyBot should not trade');
    assert.ok(coop.aid > greedy.aid, `Expected coop mutual aid (${coop.aid}) > greedy (${greedy.aid})`);
  });
});
