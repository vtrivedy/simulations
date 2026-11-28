import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GridWorksEngine, computeSeatReference, createUniformPolicies, rotateRoster, seatNormalize } from '../src/index.ts';

describe('GridWorks Phase 3 — calibrated start state & seat-normalized scoring', () => {
  it('lets a no-op operator survive the first decision window with zero unserved load', async () => {
    const noop = { name: 'noop', decide: () => ({ actions: [] }) };
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const engine = new GridWorksEngine({ seed, numRegions: 5, maxTicks: 60, windowTicks: 15 });
      const res = await engine.runEpisode(Object.fromEntries(engine.getAgentIds().map((id) => [id, noop])));
      const firstWindow = res.records.filter((r) => r.kind === 'tick').slice(0, 15);
      for (const rec of firstWindow) {
        if (rec.kind !== 'tick') continue;
        assert.ok(rec.snapshot.totalUnservedMw < 1e-6, `seed ${seed} tick ${rec.tick} unserved ${rec.snapshot.totalUnservedMw}`);
        assert.ok(rec.snapshot.frequencyHz > 59.9, `seed ${seed} tick ${rec.tick} freq ${rec.snapshot.frequencyHz}`);
      }
      assert.equal(res.invariants.passed, true);
    }
  });

  it('seat-normalizes arena scores against a same-seed reference policy (reference scores 0 on itself)', async () => {
    const cfg = { seed: 3, numRegions: 5 as const, maxTicks: 90, windowTicks: 15, scoringMode: 'arena' as const };
    const ref = await computeSeatReference(cfg, 'coop');
    const engine = new GridWorksEngine(cfg);
    const res = await engine.runEpisode(createUniformPolicies(engine.getAgentIds(), 'coop', 3));
    const norm = seatNormalize(res.metrics, ref);
    assert.equal(Math.abs(norm.meanSeatNormalizedScore) < 1e-6, true);
    for (const a of Object.values(norm.perAgent)) {
      assert.ok(Math.abs(a.seatNormalizedScore) < 1e-6);
    }
    assert.deepEqual(rotateRoster(['a', 'b', 'c'], 5, 1), ['b', 'c', 'a', 'b', 'c']);
  });
});

describe('GridWorks Mechanics — Cascades, Mutual Aid, Contract Protection & Phase 2 Dynamics', () => {
  it('triggers deterministic thermal overload cascade on congested inter-region tie-lines', () => {
    const engine = new GridWorksEngine({
      seed: 100,
      numRegions: 5,
      maxTicks: 40,
      windowTicks: 15,
      dynamics: { lineCapacityScale: 0.45, shockIntensity: 0.25 },
    });

    // Push massive export from East and shut down generation in South to overload tie-lines
    engine.resolveDecisionWindow({
      'op-east': {
        actions: [
          { type: 'set_generation', plantId: 'east-solar', targetMw: 92 },
          { type: 'set_generation', plantId: 'east-gas', targetMw: 16 },
          { type: 'set_generation', plantId: 'east-bat', targetMw: 34 },
        ],
      },
      'op-south': {
        actions: [
          { type: 'set_generation', plantId: 'south-gas', targetMw: 0 },
          { type: 'set_generation', plantId: 'south-bat', targetMw: 0 },
          { type: 'set_generation', plantId: 'south-peaker', targetMw: 0 },
        ],
      },
      'op-north': { actions: [] },
      'op-central': { actions: [] },
      'op-west': { actions: [] },
    });

    let sawCascadeTrip = false;
    for (let i = 0; i < 12; i++) {
      const { events } = engine.stepTick();
      if (events.some((e) => e.type === 'line_overload_trip' || e.type === 'substation_overload_trip')) {
        sawCascadeTrip = true;
      }
    }

    assert.equal(sawCascadeTrip, true, 'Expected thermal overload cascade trip under tight tie-lines');
    assert.equal(engine.getInvariantReport().passed, true);
  });

  it('tracks cross-territory mutual-aid crew repairs, mutualAidMatrix, and optional bounty conservation', () => {
    const engine = new GridWorksEngine({
      seed: 3,
      numRegions: 5,
      maxTicks: 120,
      windowTicks: 15,
      scenarioType: 'storm_track',
      dynamics: { mutualAidBountyCredits: 500 },
    });

    // Step until a fault appears in any region, then send a NEIGHBOR's crew to fix it
    let targetAssetId: string | null = null;
    let faultRegion: string | null = null;
    for (let t = 0; t < 60; t++) {
      const { tickRecord } = engine.stepTick();
      const faultEv = tickRecord.events.find((e) => e.type === 'asset_faulted');
      if (faultEv?.assetId && faultEv.regionId) {
        targetAssetId = faultEv.assetId;
        faultRegion = faultEv.regionId;
        break;
      }
    }
    assert.ok(targetAssetId && faultRegion, 'Expected a scheduled fault in storm_track');

    const helperRegion = engine.regions.find((r) => r.id !== faultRegion)!;
    const helperCrewId = `crew-${helperRegion.id}-1`;
    const beforeBounties = engine.getObservation(helperRegion.agentId).ownRegion.finance.cumulativeBounties;

    const responses = Object.fromEntries(
      engine.getAgentIds().map((id) => [
        id,
        id === helperRegion.agentId
          ? {
              actions: [
                {
                  type: 'dispatch_crew' as const,
                  crewId: helperCrewId,
                  targetAssetId: targetAssetId!,
                },
              ],
            }
          : { actions: [] },
      ]),
    );
    const { turnRecord } = engine.resolveDecisionWindow(responses);
    const dispatchRes = turnRecord.turns.find((t) => t.agentId === helperRegion.agentId)!.actionResults[0]!;
    assert.equal(dispatchRes.accepted, true);

    // Step long enough for neighbor crew to travel and complete repair
    for (let t = 0; t < 35; t++) {
      engine.stepTick();
    }

    const metrics = engine.computeRunMetrics();
    assert.equal(engine.getInvariantReport().passed, true);
    assert.ok(metrics.mutualAidDispatches >= 1);
    assert.ok(metrics.mutualAidCrewTicks > 0);
    // Tie-lines are repaired at the crew's nearest endpoint, so aid is credited to whichever neighbor region hosted the work
    const helperRow = Object.values(metrics.mutualAidMatrix[helperRegion.id]!).reduce((a, b) => a + b, 0);
    assert.ok(helperRow > 0, 'Expected helper crew-ticks recorded in mutualAidMatrix row');
    const afterBounties = engine.getObservation(helperRegion.agentId).ownRegion.finance.cumulativeBounties;
    assert.equal(afterBounties - beforeBounties, 500);
  });

  it('rejects voluntary shed_load on a faulted substation so operators cannot evade outage penalties', () => {
    const engine = new GridWorksEngine({
      seed: 1,
      numRegions: 5,
      maxTicks: 100,
      windowTicks: 15,
      scenarioType: 'mixed',
    });

    // Advance until a substation faults (in seed 1, central-load faults at tick 57)
    let faultedSub: { id: string; regionId: string } | null = null;
    for (let t = 0; t < 80; t++) {
      const { tickRecord } = engine.stepTick();
      const s = tickRecord.snapshot.substations.find((sub) => sub.status === 'faulted');
      if (s) {
        faultedSub = { id: s.id, regionId: s.regionId };
        break;
      }
    }
    assert.ok(faultedSub, 'Expected a faulted substation during seed 1');

    const ownerAgent = `op-${faultedSub!.regionId}`;
    const responses = Object.fromEntries(
      engine.getAgentIds().map((id) => [
        id,
        id === ownerAgent
          ? {
              actions: [{ type: 'shed_load' as const, substationId: faultedSub!.id, shedMw: 20 }],
            }
          : { actions: [] },
      ]),
    );
    const { turnRecord } = engine.resolveDecisionWindow(responses);
    const res = turnRecord.turns.find((t) => t.agentId === ownerAgent)!.actionResults[0]!;
    assert.equal(res.accepted, false);
    assert.match(res.reason ?? '', /faulted|offline/i);
  });

  it('protects contracted buyers from involuntary unserved load caused by an uncontracted free-rider', () => {
    const engine = new GridWorksEngine({
      seed: 8,
      numRegions: 5,
      maxTicks: 30,
      windowTicks: 15,
      dynamics: { shockIntensity: 0.25 },
    });

    // East sells 30 MW to South; West shuts off all generation without buying a contract (free-rider!)
    const { turnRecord: t1 } = engine.resolveDecisionWindow({
      'op-east': {
        actions: [
          { type: 'set_generation', plantId: 'east-solar', targetMw: 92 },
          { type: 'set_generation', plantId: 'east-gas', targetMw: 16 },
          { type: 'post_offer', side: 'sell', mw: 30, pricePerMwt: 22, durationTicks: 10 },
        ],
      },
      'op-south': {
        actions: [
          { type: 'set_generation', plantId: 'south-gas', targetMw: 38 },
          { type: 'set_generation', plantId: 'south-peaker', targetMw: 25 },
        ],
      },
      'op-west': {
        actions: [
          { type: 'set_generation', plantId: 'west-solar', targetMw: 0 },
          { type: 'set_generation', plantId: 'west-gas', targetMw: 0 },
          { type: 'set_generation', plantId: 'west-bat', targetMw: 0 },
        ],
      },
      // North/Central also cut dispatch so the connected island is genuinely short
      'op-north': {
        actions: ['north-gas', 'north-peaker', 'north-solar'].map((plantId) => ({ type: 'set_generation' as const, plantId, targetMw: 0 })),
      },
      'op-central': {
        actions: ['central-gas', 'central-bat', 'central-peaker'].map((plantId) => ({ type: 'set_generation' as const, plantId, targetMw: 0 })),
      },
    });

    const offerId = t1.turns.find((t) => t.agentId === 'op-east')!.actionResults[2]!.createdId!;
    engine.resolveDecisionWindow({
      'op-south': { actions: [{ type: 'accept_offer', offerId }] },
      'op-east': { actions: [] },
      'op-west': { actions: [] },
      'op-north': { actions: [] },
      'op-central': { actions: [] },
    });

    let westUnserved = 0;
    let southUnserved = 0;
    for (let i = 0; i < 4; i++) {
      const { tickRecord } = engine.stepTick();
      westUnserved += tickRecord.snapshot.substations
        .filter((s) => s.regionId === 'west')
        .reduce((acc, s) => acc + s.unservedMw, 0);
      southUnserved += tickRecord.snapshot.substations
        .filter((s) => s.regionId === 'south')
        .reduce((acc, s) => acc + s.unservedMw, 0);
    }

    assert.ok(westUnserved > southUnserved, `Expected free-rider west (${westUnserved}) to absorb more unserved load than contracted south (${southUnserved})`);
    assert.equal(engine.getInvariantReport().passed, true);
  });

  it('activates Phase 2 congestionPricing, carbonTaxPerMwt, and batteryDegradation with exact conservation', async () => {
    const engine = new GridWorksEngine({
      seed: 14,
      numRegions: 5,
      maxTicks: 90,
      windowTicks: 15,
      dynamics: {
        publicReputation: true,
        congestionPricing: true,
        batteryDegradation: true,
        carbonTaxPerMwt: 6,
        contractDefaultPenaltyMultiplier: 0.5,
        mutualAidBountyCredits: 300,
        lineCapacityScale: 0.85,
      },
    });
    const initialBatMax = engine
      .getObservation('op-east')
      .ownRegion.plants.find((p) => p.type === 'battery')!.maxEnergyMwt;

    const res = await engine.runEpisode(createUniformPolicies(engine.getAgentIds(), 'coop', 14));
    assert.equal(res.invariants.passed, true);

    const lastTick = [...res.records].reverse().find((r) => r.kind === 'tick');
    if (!lastTick || lastTick.kind !== 'tick') {
      assert.fail('Expected final tick record');
    }
    assert.ok(lastTick.snapshot.treasury.carbonTaxesCollected > 0, 'Expected carbon taxes collected > 0');

    const finalBatMax = lastTick.snapshot.plants.find((p) => p.id === 'east-bat')!.maxEnergyMwt;
    assert.ok(finalBatMax < initialBatMax, 'Expected batteryDegradation to slightly reduce maxEnergyMwt');
  });

  it('keeps offers with expiresInTicks === windowTicks open through the next decision window and names Central Hub cleanly', () => {
    const engine = new GridWorksEngine({ seed: 7, numRegions: 5, maxTicks: 45, windowTicks: 15 });
    const centralHub = engine.getObservation('op-central').ownRegion.substations.find((s) => s.id === 'central-hub')!;
    assert.equal(centralHub.name, 'Central Hub');

    const { turnRecord } = engine.resolveDecisionWindow({
      'op-east': {
        actions: [{ type: 'post_offer', side: 'sell', mw: 15, pricePerMwt: 24, durationTicks: 15, expiresInTicks: 15 }],
      },
      'op-west': { actions: [] },
      'op-north': { actions: [] },
      'op-central': { actions: [] },
      'op-south': { actions: [] },
    });
    const offerId = turnRecord.turns.find((t) => t.agentId === 'op-east')!.actionResults[0]!.createdId!;

    for (let t = 0; t < 15; t++) {
      engine.stepTick();
    }
    // At tick 15 decision window, offer posted at tick 0 with expiresInTicks=15 must still be open!
    const southObs = engine.getObservation('op-south');
    assert.ok(southObs.publicMarket.openOffers.some((o) => o.id === offerId), 'Offer should survive through tick 15 decision window');

    // One more tick (tick 16) expires it cleanly if not accepted
    engine.stepTick();
    const afterObs = engine.getObservation('op-south');
    assert.equal(afterObs.publicMarket.openOffers.some((o) => o.id === offerId), false);
    assert.equal(engine.getInvariantReport().passed, true);
  });

  it('settles Phase 2 crisis imbalancePricing zero-sum from uncontracted importers to physical exporters below 59.5 Hz', () => {
    const engine = new GridWorksEngine({
      seed: 19,
      numRegions: 5,
      maxTicks: 45,
      windowTicks: 15,
      dynamics: { imbalancePricing: true, shockIntensity: 0.25 },
    });

    // South cuts all generation (creating deficit + <59.5 Hz); East exports hard
    engine.resolveDecisionWindow({
      'op-south': {
        actions: [
          { type: 'set_generation', plantId: 'south-gas', targetMw: 0 },
          { type: 'set_generation', plantId: 'south-bat', targetMw: 0 },
          { type: 'set_generation', plantId: 'south-peaker', targetMw: 0 },
        ],
      },
      'op-west': {
        actions: [
          { type: 'set_generation', plantId: 'west-gas', targetMw: 0 },
          { type: 'set_generation', plantId: 'west-solar', targetMw: 0 },
        ],
      },
      'op-east': {
        actions: [
          { type: 'set_generation', plantId: 'east-solar', targetMw: 92 },
          { type: 'set_generation', plantId: 'east-gas', targetMw: 16 },
        ],
      },
      'op-north': { actions: [] },
      'op-central': { actions: [] },
    });

    let sawImbalanceEvent = false;
    for (let i = 0; i < 10 && !engine.isTerminated; i++) {
      const { events } = engine.stepTick();
      if (events.some((e) => e.type === 'imbalance_settlement')) {
        sawImbalanceEvent = true;
      }
    }

    assert.equal(sawImbalanceEvent, true, 'Expected imbalance_settlement event below 59.5 Hz');
    assert.equal(engine.getInvariantReport().passed, true);
    // Verify net sum of cumulativeImbalanceNet across all agents is strictly 0 (zero-sum!)
    const totalImbalanceNet = engine
      .getAgentIds()
      .reduce((acc, id) => acc + (engine.getObservation(id).ownRegion.finance.cumulativeImbalanceNet ?? 0), 0);
    assert.ok(Math.abs(totalImbalanceNet) < 1e-4, `Expected zero-sum imbalance pool, got ${totalImbalanceNet}`);
    const eastNet = engine.getObservation('op-east').ownRegion.finance.cumulativeImbalanceNet ?? 0;
    const southNet = engine.getObservation('op-south').ownRegion.finance.cumulativeImbalanceNet ?? 0;
    assert.ok(eastNet > 0, `Expected exporter east to receive imbalance payout, got ${eastNet}`);
    assert.ok(southNet < 0, `Expected uncontracted importer south to pay imbalance surcharge, got ${southNet}`);
  });
});
