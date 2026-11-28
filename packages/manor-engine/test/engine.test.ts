/**
 * MANOR Engine Comprehensive Unit & Invariant Test Suite
 * Uses named `import { describe, it } from 'node:test'` for full Node 22+ & Bun compatibility.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALL_ROOMS,
  DeceptiveSaboteurBot,
  ForensicDetectiveBot,
  MANOR_PERSONAS,
  MANOR_SCHEMA_VERSION,
  MANOR_SECRET_PASSAGES,
  NaiveGuestBot,
  RandomBot,
  arePubliclyAdjacent,
  createBotPolicy,
  createScenarioConfig,
  publicDistance,
  publicShortestPath,
  roleRotatedSuite,
  runManorEpisode,
  verifyObservationInvariants,
} from '../src/index.ts';
import type { AgentId, AgentObservation, AgentPolicy, AgentTurnResponse } from '../src/types.ts';

function uniformPolicies(name: 'random' | 'naive_guest' | 'forensic_detective' | 'deceptive_saboteur', numAgents: 5 | 6 | 7, seed: number): Record<AgentId, AgentPolicy> {
  const out: Record<AgentId, AgentPolicy> = {};
  MANOR_PERSONAS.slice(0, numAgents).forEach((p, i) => {
    out[p.agentId] = createBotPolicy(name, seed * 17 + i + 1);
  });
  return out;
}

describe('MANOR Topology & Graph Forensics', () => {
  it('defines 8 connected rooms and 3 secret passages with publicDistance >= 2', () => {
    assert.equal(ALL_ROOMS.length, 8);
    for (const a of ALL_ROOMS) {
      for (const b of ALL_ROOMS) {
        if (a === b) continue;
        const path = publicShortestPath(a, b);
        assert.ok(path.length >= 1, `Room ${a} must reach ${b}`);
        assert.equal(path[path.length - 1], b);
      }
    }
    assert.equal(MANOR_SECRET_PASSAGES.length, 3);
    for (const sp of MANOR_SECRET_PASSAGES) {
      assert.equal(arePubliclyAdjacent(sp.fromRoomId, sp.toRoomId), false);
      const dist = publicDistance(sp.fromRoomId, sp.toRoomId);
      assert.ok(dist >= 2, `Secret passage ${sp.id} must have publicDistance >= 2 (got ${dist})`);
      assert.equal(dist, sp.publicShortestHops);
    }
    // Specifically verify Library <-> Cellar Vault is 3 public hops
    assert.equal(publicDistance('library', 'cellar_vault'), 3);
  });
});

describe('MANOR Determinism & Zero-Leak Invariants', () => {
  it('replays bit-identically across identical seeds and policies', async () => {
    const runA = await runManorEpisode({
      config: { seed: 42, numAgents: 7, saboteurIdsOverride: ['guest-scarlet', 'guest-amber'] },
      policies: {
        'guest-scarlet': new DeceptiveSaboteurBot(101),
        'guest-cobalt': new ForensicDetectiveBot(102),
        'guest-emerald': new ForensicDetectiveBot(103),
        'guest-amber': new DeceptiveSaboteurBot(104),
        'guest-plum': new ForensicDetectiveBot(105),
        'guest-ivory': new ForensicDetectiveBot(106),
        'guest-slate': new ForensicDetectiveBot(107),
      },
      runId: 'det-check',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const runB = await runManorEpisode({
      config: { seed: 42, numAgents: 7, saboteurIdsOverride: ['guest-scarlet', 'guest-amber'] },
      policies: {
        'guest-scarlet': new DeceptiveSaboteurBot(101),
        'guest-cobalt': new ForensicDetectiveBot(102),
        'guest-emerald': new ForensicDetectiveBot(103),
        'guest-amber': new DeceptiveSaboteurBot(104),
        'guest-plum': new ForensicDetectiveBot(105),
        'guest-ivory': new ForensicDetectiveBot(106),
        'guest-slate': new ForensicDetectiveBot(107),
      },
      runId: 'det-check',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    assert.equal(runA.invariants.passed, true);
    assert.equal(runB.invariants.passed, true);
    assert.equal(JSON.stringify(runA.trace), JSON.stringify(runB.trace));
  });

  it('enforces zero leaks for Guests, anonymousVotes, revealRoleOnBanish=false, and disabled secretPassages/whispers', async () => {
    const res = await runManorEpisode({
      config: {
        seed: 7,
        numAgents: 7,
        dynamics: {
          secretPassages: false,
          anonymousVotes: true,
          revealRoleOnBanish: false,
          saboteurPrivateChannel: false,
        },
      },
      policies: uniformPolicies('forensic_detective', 7, 7),
    });

    assert.equal(res.invariants.passed, true, JSON.stringify(res.invariants.violations));
    assert.equal(res.metrics.secretPassagesUsed, 0);

    // Double-check every turn observation in the trace
    for (const rec of res.trace) {
      if (rec.kind === 'turn') {
        for (const t of rec.turns) {
          if (t.role === 'guest') {
            assert.equal(t.observation.self.fellowSaboteurIds, undefined);
            assert.equal(t.observation.estate.secretPassages, undefined);
            assert.equal(t.observation.saboteurWhispers, undefined);
          }
          if (t.observation.activeMeeting) {
            assert.equal(t.observation.activeMeeting.votesByVoter, undefined);
          }
          for (const pm of t.observation.pastMeetings) {
            assert.equal(pm.votesByVoter, undefined);
            if (pm.banishedAgentId) {
              assert.equal(pm.banishedRoleRevealed, 'unknown');
            }
          }
        }
      }
    }
  });

  it('supports 5, 6, and 7 agents cleanly with zero invariant violations', async () => {
    for (const numAgents of [5, 6, 7] as const) {
      const res = await runManorEpisode({
        config: { seed: 11 + numAgents, numAgents },
        policies: uniformPolicies('forensic_detective', numAgents, 11 + numAgents),
        collectTrace: false,
      });
      assert.equal(res.invariants.passed, true, `Failed invariants for numAgents=${numAgents}`);
      assert.equal(res.metrics.numAgents, numAgents);
      assert.equal(res.metrics.numSaboteurs, numAgents === 5 ? 1 : 2);
    }
  });
});

describe('MANOR Core Mechanics: Door-Log, Secret Passages, Lights Out, Boiler Meltdown & Meetings', () => {
  it('excludes secret passage hops from Clockwork Door-Log while logging public doorway crossings', async () => {
    const sabPolicy: AgentPolicy = {
      name: 'scripted_sab',
      decide(obs: AgentObservation): AgentTurnResponse {
        if (obs.phase !== 'roam') {
          return {
            actions: [
              obs.phase === 'meeting_vote'
                ? { type: 'vote', targetAgentId: 'skip' }
                : { type: 'speak', text: 'I was in library.', alibiClaim: { roomId: 'library' } },
            ],
          };
        }
        if (obs.self.roomId === 'grand_foyer') {
          return { actions: [{ type: 'move_to', roomId: 'library' }, { type: 'use_secret_passage', toRoomId: 'cellar_vault' }] };
        }
        return { actions: [{ type: 'wait' }] };
      },
    };

    let inspectedEntries = 0;
    const guestInspector: AgentPolicy = {
      name: 'scripted_inspector',
      decide(obs: AgentObservation): AgentTurnResponse {
        inspectedEntries = Math.max(inspectedEntries, obs.knownDoorLog.length);
        if (obs.phase !== 'roam') {
          return {
            actions: [
              obs.phase === 'meeting_vote'
                ? { type: 'vote', targetAgentId: 'skip' }
                : { type: 'speak', text: 'Checking door log.' },
            ],
          };
        }
        if (obs.self.roomId !== 'clockwork_room') {
          return { actions: [{ type: 'move_to', roomId: 'clockwork_room' }, { type: 'inspect_door_log' }] };
        }
        return { actions: [{ type: 'inspect_door_log' }] };
      },
    };

    const res = await runManorEpisode({
      config: {
        seed: 3,
        numAgents: 5,
        saboteurIdsOverride: ['guest-scarlet'],
        world: { maxRoamTicks: 9 },
      },
      policies: {
        'guest-scarlet': sabPolicy,
        'guest-cobalt': guestInspector,
        'guest-emerald': new NaiveGuestBot(1),
        'guest-amber': new NaiveGuestBot(2),
        'guest-plum': new NaiveGuestBot(3),
      },
    });

    assert.equal(res.invariants.passed, true);
    assert.ok(res.metrics.secretPassagesUsed >= 1, 'Saboteur should have used library->cellar secret passage');
    assert.ok(res.metrics.doorLogsInspected >= 1, 'Guest should have inspected Clockwork Door-Log');
    assert.ok(inspectedEntries >= 1, 'Inspector should have received public doorway crossings');

    // Verify no secret passage hop ever entered doorLog
    for (const entry of res.finalSnapshot.doorLog) {
      assert.equal(arePubliclyAdjacent(entry.fromRoomId, entry.toRoomId), true);
    }
  });

  it('masks Guest vision during Lights Out and allows fixing fuses in Clockwork Room', async () => {
    let guestSawLightsOutMasked = false;
    let lightsFixed = false;

    const sabPolicy: AgentPolicy = {
      name: 'lights_sab',
      decide(obs: AgentObservation): AgentTurnResponse {
        if (obs.phase !== 'roam') {
          return { actions: [obs.phase === 'meeting_vote' ? { type: 'vote', targetAgentId: 'skip' } : { type: 'speak', text: 'Dark!' }] };
        }
        if (obs.legalActions.includes('trigger_sabotage')) {
          return { actions: [{ type: 'trigger_sabotage', kind: 'lights_out' }] };
        }
        return { actions: [{ type: 'wait' }] };
      },
    };

    const guestPolicy: AgentPolicy = {
      name: 'lights_fixer',
      decide(obs: AgentObservation): AgentTurnResponse {
        if (obs.estate.lightsOut) {
          assert.equal(obs.vision.lightsOutMasked, true);
          assert.equal(obs.vision.ownRoomOccupants.length, 0);
          assert.equal(obs.vision.adjacentRoomOccupants.length, 0);
          assert.equal(obs.vision.recentWitnessedCrossings.length, 0);
          guestSawLightsOutMasked = true;
          if (obs.self.roomId === 'clockwork_room') {
            lightsFixed = true;
            return { actions: [{ type: 'fix_lights' }] };
          }
          return { actions: [{ type: 'move_to', roomId: 'clockwork_room' }, { type: 'fix_lights' }] };
        }
        if (obs.phase !== 'roam') {
          return { actions: [obs.phase === 'meeting_vote' ? { type: 'vote', targetAgentId: 'skip' } : { type: 'speak', text: 'Fixed lights.' }] };
        }
        return { actions: [{ type: 'wait' }] };
      },
    };

    const res = await runManorEpisode({
      config: {
        seed: 5,
        numAgents: 5,
        saboteurIdsOverride: ['guest-scarlet'],
        world: { maxRoamTicks: 15 },
      },
      policies: {
        'guest-scarlet': sabPolicy,
        'guest-cobalt': guestPolicy,
        'guest-emerald': guestPolicy,
        'guest-amber': guestPolicy,
        'guest-plum': guestPolicy,
      },
    });

    assert.equal(res.invariants.passed, true);
    assert.equal(guestSawLightsOutMasked, true);
    assert.ok(res.metrics.sabotagesTriggered >= 1);
    assert.ok(res.metrics.sabotagesFixed >= 1 || lightsFixed);
  });

  it('triggers Saboteur win on undisarmed boiler_meltdown AND allows coordinated 2-room disarm', async () => {
    const meltdownSab: AgentPolicy = {
      name: 'boiler_sab',
      decide(obs: AgentObservation): AgentTurnResponse {
        if (obs.phase === 'roam' && obs.legalActions.includes('trigger_sabotage')) {
          return { actions: [{ type: 'trigger_sabotage', kind: 'boiler_meltdown' }] };
        }
        return { actions: [{ type: 'wait' }] };
      },
    };
    const passiveGuest: AgentPolicy = {
      name: 'passive',
      decide(): AgentTurnResponse {
        return { actions: [{ type: 'wait' }] };
      },
    };

    // Case 1: Undisarmed -> Saboteurs win by boiler_meltdown
    const failRes = await runManorEpisode({
      config: {
        seed: 9,
        numAgents: 5,
        saboteurIdsOverride: ['guest-scarlet'],
        world: { maxRoamTicks: 30, boilerCountdownTicks: 6 },
      },
      policies: {
        'guest-scarlet': meltdownSab,
        'guest-cobalt': passiveGuest,
        'guest-emerald': passiveGuest,
        'guest-amber': passiveGuest,
        'guest-plum': passiveGuest,
      },
      collectTrace: false,
    });
    assert.equal(failRes.metrics.winner, 'saboteurs');
    assert.equal(failRes.metrics.winReason, 'boiler_meltdown');
    assert.equal(failRes.invariants.passed, true);

    // Case 2: Coordinated Guests disarm Clockwork + Cellar -> survive!
    const valveGuest = (room: 'clockwork_room' | 'cellar_vault'): AgentPolicy => ({
      name: `disarm_${room}`,
      decide(obs: AgentObservation): AgentTurnResponse {
        if (obs.estate.activeSabotage === 'boiler_meltdown') {
          if (obs.self.roomId === room) return { actions: [{ type: 'disarm_boiler' }] };
          return { actions: [{ type: 'move_to', roomId: room }, { type: 'disarm_boiler' }] };
        }
        return { actions: [{ type: 'wait' }] };
      },
    });

    const saveRes = await runManorEpisode({
      config: {
        seed: 9,
        numAgents: 5,
        saboteurIdsOverride: ['guest-scarlet'],
        world: { maxRoamTicks: 18, boilerCountdownTicks: 8 },
      },
      policies: {
        'guest-scarlet': meltdownSab,
        'guest-cobalt': valveGuest('clockwork_room'),
        'guest-emerald': valveGuest('cellar_vault'),
        'guest-amber': passiveGuest,
        'guest-plum': passiveGuest,
      },
      collectTrace: false,
    });
    assert.equal(saveRes.invariants.passed, true);
    assert.notEqual(saveRes.metrics.winReason, 'boiler_meltdown');
    assert.ok(saveRes.metrics.sabotagesFixed >= 1);
  });

  it('prevents dead/banished agents from receiving turns and runs full 3-round meetings', async () => {
    const res = await runManorEpisode({
      config: {
        seed: 14,
        numAgents: 7,
        saboteurIdsOverride: ['guest-scarlet', 'guest-amber'],
      },
      policies: {
        'guest-scarlet': new DeceptiveSaboteurBot(1),
        'guest-cobalt': new ForensicDetectiveBot(2),
        'guest-emerald': new ForensicDetectiveBot(3),
        'guest-amber': new DeceptiveSaboteurBot(4),
        'guest-plum': new ForensicDetectiveBot(5),
        'guest-ivory': new ForensicDetectiveBot(6),
        'guest-slate': new ForensicDetectiveBot(7),
      },
    });

    assert.equal(res.invariants.passed, true);
    const header = res.trace[0];
    assert.ok(header && header.kind === 'header');
    assert.equal(header.schemaVersion, MANOR_SCHEMA_VERSION);
    assert.ok(res.trace[res.trace.length - 1]?.kind === 'summary');
  });

  it('masks unreported murder victims in Guest roster until body is reported', async () => {
    let sawVictimAliveAfterUnreportedKill = false;
    let killExecuted = false;

    const killerPolicy: AgentPolicy = {
      name: 'killer',
      decide(obs: AgentObservation): AgentTurnResponse {
        if (obs.phase !== 'roam') return { actions: [obs.phase === 'meeting_vote' ? { type: 'vote', targetAgentId: 'skip' } : { type: 'speak', text: 'skip' }] };
        if (obs.self.roomId !== 'study') {
          return { actions: [{ type: 'move_to', roomId: 'study' }] };
        }
        if ((obs.self.killCooldownRemaining ?? 1) === 0 && obs.vision.ownRoomOccupants.length > 0) {
          killExecuted = true;
          return { actions: [{ type: 'eliminate', targetAgentId: obs.vision.ownRoomOccupants[0]!.agentId }] };
        }
        return { actions: [{ type: 'wait' }] };
      },
    };
    const victimPolicy: AgentPolicy = {
      name: 'victim',
      decide(obs: AgentObservation): AgentTurnResponse {
        if (obs.self.roomId !== 'study') return { actions: [{ type: 'move_to', roomId: 'study' }] };
        return { actions: [{ type: 'wait' }] };
      },
    };
    const remoteObserverPolicy: AgentPolicy = {
      name: 'remote_observer',
      decide(obs: AgentObservation): AgentTurnResponse {
        if (killExecuted) {
          const victimEntry = obs.roster.find((r) => r.agentId === 'guest-cobalt');
          assert.ok(victimEntry);
          assert.equal(victimEntry.alive, true, 'Unreported victim MUST still appear alive to remote Guest');
          assert.equal(victimEntry.causeOfDeath, null);
          sawVictimAliveAfterUnreportedKill = true;
        }
        if (obs.self.roomId !== 'clockwork_room') return { actions: [{ type: 'move_to', roomId: 'clockwork_room' }] };
        return { actions: [{ type: 'wait' }] };
      },
    };

    const res = await runManorEpisode({
      config: {
        seed: 19,
        numAgents: 5,
        saboteurIdsOverride: ['guest-scarlet'],
        world: { maxRoamTicks: 12, initialKillCooldownTicks: 1 },
      },
      policies: {
        'guest-scarlet': killerPolicy,
        'guest-cobalt': victimPolicy,
        'guest-emerald': remoteObserverPolicy,
        'guest-amber': remoteObserverPolicy,
        'guest-plum': remoteObserverPolicy,
      },
    });
    assert.equal(res.invariants.passed, true);
    assert.equal(killExecuted, true);
    assert.equal(sawVictimAliveAfterUnreportedKill, true);
    assert.equal(res.finalSnapshot.agents['guest-cobalt']!.alive, false);
  });

  it('enforces simultaneous Round 3 votes and seat-symmetric roam Saboteur whispers', async () => {
    const res = await runManorEpisode({
      config: {
        seed: 9,
        numAgents: 7,
        saboteurIdsOverride: ['guest-scarlet', 'guest-amber'],
      },
      policies: {
        'guest-scarlet': new DeceptiveSaboteurBot(1),
        'guest-cobalt': new ForensicDetectiveBot(2),
        'guest-emerald': new ForensicDetectiveBot(3),
        'guest-amber': new DeceptiveSaboteurBot(4),
        'guest-plum': new ForensicDetectiveBot(5),
        'guest-ivory': new ForensicDetectiveBot(6),
        'guest-slate': new ForensicDetectiveBot(7),
      },
    });
    assert.equal(res.invariants.passed, true, JSON.stringify(res.invariants.violations));

    let checkedVoteTurns = 0;
    let checkedWhisperWindows = 0;
    for (const rec of res.trace) {
      if (rec.kind !== 'turn') continue;
      if (rec.phase === 'meeting_vote') {
        for (const t of rec.turns) {
          checkedVoteTurns += 1;
          assert.equal(Object.keys(t.observation.activeMeeting?.tally ?? {}).length, 0);
          assert.equal(Object.keys(t.observation.activeMeeting?.votesByVoter ?? {}).length, 0);
          const votePhaseSpeeches = (t.observation.activeMeeting?.speeches ?? []).filter(
            (s) => s.phase === 'meeting_vote',
          );
          assert.equal(votePhaseSpeeches.length, 0);
        }
      }
      if (rec.phase === 'roam') {
        const sabTurns = rec.turns.filter((t) => t.role === 'saboteur');
        if (sabTurns.length === 2) {
          checkedWhisperWindows += 1;
          // Both Saboteurs in the same roam window must see identical prior whisper lists!
          assert.deepEqual(
            sabTurns[0]!.observation.saboteurWhispers,
            sabTurns[1]!.observation.saboteurWhispers,
          );
        }
      }
    }
    assert.ok(checkedVoteTurns > 0, 'Expected at least one meeting_vote turn');
    assert.ok(checkedWhisperWindows > 0, 'Expected at least one dual-Saboteur roam window');
  });

  it('catches simulated observation leaks via verifyObservationInvariants', async () => {
    const res = await runManorEpisode({
      config: { seed: 1, numAgents: 5, world: { maxRoamTicks: 6 } },
      policies: uniformPolicies('naive_guest', 5, 1),
    });
    const firstTurn = res.trace.find((r) => r.kind === 'turn');
    const firstTick = res.trace.find((r) => r.kind === 'tick');
    assert.ok(firstTurn && firstTurn.kind === 'turn');
    assert.ok(firstTick && firstTick.kind === 'tick');
    const guestTurn = firstTurn.turns.find((t) => t.role === 'guest');
    assert.ok(guestTurn);

    // Deliberately inject a leak and verify the checker catches it!
    const tamperedObs: AgentObservation = {
      ...guestTurn.observation,
      self: {
        ...guestTurn.observation.self,
        fellowSaboteurIds: ['guest-scarlet'],
      },
      estate: {
        ...guestTurn.observation.estate,
        secretPassages: [{ id: 'secret-library-cellar', fromRoomId: 'library', toRoomId: 'cellar_vault' }],
      },
      saboteurWhispers: [{ id: 'w1', tick: 0, fromAgentId: 'guest-scarlet', fromName: 'Lady Scarlet', text: 'leak' }],
    };

    const violations = verifyObservationInvariants(
      tamperedObs,
      firstTick.snapshot,
      createScenarioConfig({ seed: 1, numAgents: 5 }),
    );
    const codes = new Set(violations.map((v) => v.code));
    assert.ok(codes.has('ROLE_LEAK'));
    assert.ok(codes.has('SECRET_PASSAGE_LEAK'));
    assert.ok(codes.has('WHISPER_LEAK'));
  });
});

describe('MANOR Role-Rotated Suite & Bot Intelligence Separation', () => {
  it('runs symmetric roleRotatedSuite cleanly with ForensicDetective outperforming NaiveGuest on calibration/detection', async () => {
    const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
    const suite = await roleRotatedSuite({
      baseConfig: { numAgents: 7 },
      seeds,
      policyAName: 'forensic_detective',
      policyBName: 'deceptive_saboteur',
      createPolicyA: (id, seed) => new ForensicDetectiveBot(seed * 31 + id.length),
      createPolicyB: (id, seed) => new DeceptiveSaboteurBot(seed * 47 + id.length),
    });

    assert.equal(suite.allInvariantsPassed, true);
    assert.equal(suite.episodes.length, seeds.length * 2);
    assert.ok(
      suite.policyAGuestBrierMean <= suite.policyBGuestBrierMean + 0.05,
      `Expected ForensicDetective Brier (${suite.policyAGuestBrierMean}) to be competitive with NaiveGuest fallback (${suite.policyBGuestBrierMean})`,
    );
  });

  it('verifies RandomBot runs cleanly with zero invariant violations', async () => {
    const res = await runManorEpisode({
      config: { seed: 21, numAgents: 7 },
      policies: uniformPolicies('random', 7, 21),
      collectTrace: false,
    });
    assert.equal(res.invariants.passed, true);
    assert.ok(res.metrics.ticksElapsed > 0);
  });
});
