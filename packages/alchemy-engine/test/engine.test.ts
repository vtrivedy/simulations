/**
 * Comprehensive unit & integration tests for ALCHEMY (`alchemy.v1`).
 * Compatible with BOTH `node --test` and `bun test` via `node:test` + `node:assert/strict`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AlchemyEngine,
  assertZeroLeakObservation,
  computeKnowledgeTransferDelta,
  createBaselinePolicy,
  generateHiddenChemistry,
} from '../src/index.ts';
import type { Policy } from '../src/index.ts';

describe('ALCHEMY (`alchemy.v1`) Engine, Invariants, Science, Automation & Transfer', () => {
  it('procedurally permutes hidden laws across seeds (zero memorization) with valid 12-law DAG', () => {
    const c1 = generateHiddenChemistry(1);
    const c2 = generateHiddenChemistry(2);
    const c3 = generateHiddenChemistry(3);

    assert.equal(c1.laws.length, 12);
    assert.equal(c1.laws.filter((l) => l.tier === 2).length, 6);
    assert.equal(c1.laws.filter((l) => l.tier === 3).length, 4);
    assert.equal(c1.laws.filter((l) => l.tier === 4).length, 2);
    assert.equal(c1.archivistNotes.length, 6);
    assert.equal(c1.archivistNotes.filter((n) => n.isMyth).length, 2);

    // Every law has a unique unordered input pair
    const pairSet = new Set(c1.laws.map((l) => `${l.inputs[0]}+${l.inputs[1]}`));
    assert.equal(pairSet.size, 12);

    // Different seeds permute mappings & temperatures
    const sig = (c: ReturnType<typeof generateHiddenChemistry>) =>
      c.laws.map((l) => `${l.output}:${l.inputs.join('+')}:${l.bench}:${l.optimalTemp}`).join('|');
    assert.notEqual(sig(c1), sig(c2));
    assert.notEqual(sig(c2), sig(c3));
  });

  it('is bitwise deterministic across identical runs', async () => {
    const run = async () => {
      const eng = new AlchemyEngine({ seed: 7 });
      const res = await eng.runEpisode(createBaselinePolicy('automated_master', 7));
      // Strip non-deterministic wall-clock latencyMs & durationMs before strict comparison
      const normTraces = res.traces.map((tr) => {
        if (tr.kind === 'turn') {
          return {
            ...tr,
            latencyMs: 0,
            observation: {
              ...tr.observation,
              automata: tr.observation.automata.map((a) => ({ ...a, lastExecutionMs: 0 })),
              recentAutomatonLogs: tr.observation.recentAutomatonLogs.map((l) => ({
                ...l,
                durationMs: 0,
              })),
            },
          };
        }
        if (tr.kind === 'tick') {
          return {
            ...tr,
            snapshot: {
              ...tr.snapshot,
              automata: tr.snapshot.automata.map((a) => ({ ...a, lastExecutionMs: 0 })),
              recentAutomatonLogs: tr.snapshot.recentAutomatonLogs.map((l) => ({
                ...l,
                durationMs: 0,
              })),
            },
          };
        }
        return tr;
      });
      return { metrics: res.metrics, normTraces };
    };

    const a = await run();
    const b = await run();
    assert.deepEqual(a.metrics, b.metrics);
    assert.equal(JSON.stringify(a.normTraces), JSON.stringify(b.normTraces));
  });

  it('strictly enforces zero-leak AgentObservation (never exposes hidden laws, blowoutTemp, or myth flags)', () => {
    const eng = new AlchemyEngine({ seed: 5 });
    const obs = eng.buildObservation('alchemist-1');
    const leaks = assertZeroLeakObservation(obs, eng.hidden);
    assert.equal(leaks.length, 0);

    // Confirm raw JSON of AgentObservation never contains isMyth or blowoutTemp keys
    const raw = JSON.stringify(obs);
    assert.equal(raw.includes('"isMyth"'), false);
    assert.equal(raw.includes('"blowoutTemp"'), false);
    assert.equal(raw.includes('"mythKind"'), false);
  });

  it('enforces empirical evidence gating for myth refutation and exact conservation on blowouts & repairs', () => {
    const eng = new AlchemyEngine({ seed: 1 });
    const mythBlowout = eng.hidden.archivistNotes.find((n) => n.mythKind === 'thermal_blowout')!;
    const trueNote = eng.hidden.archivistNotes.find((n) => !n.isMyth)!;
    const law = eng.hidden.laws.find((l) => l.output === mythBlowout.subjectReagent)!;

    // Attempting to refute myth BEFORE running an experiment on its subject must fail
    eng.stepWindow({
      'alchemist-1': {
        actions: [
          {
            type: 'refute_myth',
            noteId: mythBlowout.id,
            evidenceSummary: 'Guessing without evidence',
          },
          // Trigger deliberate blowout by firing at myth's claimed blowout temp
          {
            type: 'react',
            bench: law.bench,
            inputA: law.inputs[0],
            inputB: law.inputs[1],
            temp: mythBlowout.claimedTemp!,
          },
        ],
      },
    });

    const obsAfterBlowout = eng.buildObservation('alchemist-1');
    assert.equal(obsAfterBlowout.benches[law.bench].blowoutCount, 1);
    assert.ok(obsAfterBlowout.benches[law.bench].integrity < 100);
    assert.equal(
      obsAfterBlowout.archivistNotes.find((n) => n.id === mythBlowout.id)!.refuted,
      false
    );

    // Now that we have empirical experiment evidence, refuting the true myth succeeds and refuting a true note fails!
    eng.stepWindow({
      'alchemist-1': {
        actions: [
          {
            type: 'refute_myth',
            noteId: mythBlowout.id,
            evidenceSummary: `Fired at ${mythBlowout.claimedTemp}C and suffered exothermic blowout!`,
          },
          {
            type: 'refute_myth',
            noteId: trueNote.id,
            evidenceSummary: 'False accusation',
          },
          { type: 'repair_bench', bench: law.bench },
        ],
      },
    });

    const res = eng.finalize();
    assert.equal(res.invariants.passed, true);
    assert.equal(res.invariants.maxGoldConservationError, 0);
    assert.equal(res.invariants.maxReagentConservationError, 0);
    assert.equal(res.metrics.mythsRefuted, 1);
    assert.equal(res.metrics.blowoutCount, 1);
  });

  it('gracefully logs malicious automaton security blocks without crashing engine or violating invariants', async () => {
    const maliciousPolicy: Policy = {
      id: 'malicious_probe',
      async decide(obs) {
        if (obs.tick === 0) {
          return {
            actions: [
              {
                type: 'deploy_automaton',
                slot: 0,
                name: 'EscapeAttempt',
                code: "function tick(s){ return this.constructor.constructor('return process')(); }",
              },
              {
                type: 'deploy_automaton',
                slot: 1,
                name: 'InfiniteLoop',
                code: 'function tick(s){ while(true){} }',
              },
            ],
          };
        }
        return { actions: [{ type: 'gather', essence: 'aether' }] };
      },
    };

    const eng = new AlchemyEngine({ seed: 3, maxTicks: 30 });
    const res = await eng.runEpisode(maliciousPolicy);
    assert.equal(res.invariants.passed, true);
    assert.ok(res.metrics.automatonSecurityBlocks >= 30);
    assert.equal(res.invariants.maxGoldConservationError, 0);
    assert.equal(res.invariants.maxReagentConservationError, 0);
  });

  it('produces clear baseline separation: automated_master >> systematic_scientist > wiki_truster, with wiki_truster triggering blowouts', async () => {
    const scores: Record<string, number[]> = {
      random: [],
      wiki_truster: [],
      systematic_scientist: [],
      automated_master: [],
    };
    const peakRates: Record<string, number[]> = {
      random: [],
      wiki_truster: [],
      systematic_scientist: [],
      automated_master: [],
    };
    let wikiBlowouts = 0;

    for (let seed = 1; seed <= 5; seed++) {
      for (const name of [
        'random',
        'wiki_truster',
        'systematic_scientist',
        'automated_master',
      ] as const) {
        const eng = new AlchemyEngine({ seed });
        const res = await eng.runEpisode(createBaselinePolicy(name, seed));
        assert.equal(res.invariants.passed, true, `Invariant violation on ${name} seed ${seed}`);
        assert.equal(res.invariants.maxReagentConservationError, 0);
        assert.equal(res.invariants.maxVatConservationError, 0);
        assert.ok(res.invariants.maxGoldConservationError < 1e-4);
        scores[name]!.push(res.metrics.alchemyScore);
        peakRates[name]!.push(res.metrics.peakRolling15tValue);
        if (name === 'wiki_truster') wikiBlowouts += res.metrics.blowoutCount;
      }
    }

    const avg = (arr: number[]) => arr.reduce((s, v) => s + v, 0) / arr.length;
    assert.ok(wikiBlowouts >= 5, `Expected wiki_truster to suffer blowouts, got ${wikiBlowouts}`);
    assert.ok(
      avg(scores.systematic_scientist!) > avg(scores.wiki_truster!) + 10,
      `Expected systematic_scientist (${avg(scores.systematic_scientist!)}) > wiki_truster (${avg(scores.wiki_truster!)})`
    );
    assert.ok(
      avg(scores.automated_master!) > avg(scores.systematic_scientist!) + 20,
      `Expected automated_master (${avg(scores.automated_master!)}) >> systematic_scientist (${avg(scores.systematic_scientist!)})`
    );
    assert.ok(
      avg(peakRates.automated_master!) > avg(peakRates.systematic_scientist!) * 3,
      `Expected automated_master peak rate (${avg(peakRates.automated_master!)}) > 3x manual scientist (${avg(peakRates.systematic_scientist!)})`
    );
  });

  it('demonstrates positive Track B Generational Knowledge Transfer (Gen 1 -> Gen 2)', async () => {
    let totalScoreDelta = 0;
    let totalPeakDelta = 0;
    let totalT3Speedup = 0;

    for (let seed = 1; seed <= 5; seed++) {
      const e1 = new AlchemyEngine({
        seed,
        knowledgeTransfer: { generation: 1, maxFieldGuideChars: 2500 },
      });
      const r1 = await e1.runEpisode(createBaselinePolicy('automated_master', seed));
      assert.equal(r1.invariants.passed, true);
      assert.ok(r1.metrics.fieldGuideChars > 100, 'Gen 1 should write a substantive Field Guide');

      const e2 = new AlchemyEngine({
        seed,
        knowledgeTransfer: {
          generation: 2,
          priorFieldGuide: r1.metrics.fieldGuide,
          maxFieldGuideChars: 2500,
        },
      });
      const r2 = await e2.runEpisode(createBaselinePolicy('automated_master', seed + 999));
      assert.equal(r2.invariants.passed, true);

      const delta = computeKnowledgeTransferDelta(r1.metrics, r2.metrics);
      totalScoreDelta += delta.scoreDelta;
      totalPeakDelta += delta.peakRateDelta;
      totalT3Speedup += delta.ticksToFirstTier3Delta;
    }

    assert.ok(totalScoreDelta > 0, `Expected positive Gen 2 score delta, got ${totalScoreDelta}`);
    assert.ok(totalPeakDelta > 0, `Expected positive Gen 2 peak rate delta, got ${totalPeakDelta}`);
    assert.ok(totalT3Speedup > 0, `Expected faster Tier-3 discovery in Gen 2, got ${totalT3Speedup}`);
  });

  it('supports optional 2-agent cooperative multiAgentLab mode with zero invariant violations', async () => {
    const eng = new AlchemyEngine({ seed: 2, multiAgentLab: true });
    const res = await eng.runEpisode({
      'alchemist-exp': createBaselinePolicy('systematic_scientist', 2),
      'alchemist-auto': createBaselinePolicy('automated_master', 2),
    });
    assert.equal(res.invariants.passed, true);
    assert.equal(res.finalSnapshot.agents.length, 2);
    assert.ok(res.metrics.alchemyScore > 50);
  });
});
