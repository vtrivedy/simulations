import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  BASELINES,
  BASELINE_ORDER,
  computeMaxLegalWorkshopLevel,
  createHarborMixedOpponents,
  createHarborOraclePolicy,
} from '../src/baselines.ts';
import { runCalibrationSweep } from '../src/calibrate.ts';
import {
  assertInvariants,
  computeMetrics,
  createInitialState,
  replayActionTrace,
  runEpisode,
  stepLegislationDebate,
  stepLegislationPropose,
  stepLegislationVote,
  stepRound,
} from '../src/engine.ts';
import {
  ZeroLeakViolationError,
  assertZeroLeakObservation,
  buildPlayerObservation,
} from '../src/fog.ts';
import {
  buildCharterTools,
  renderObservationText,
  runCharterFinalizeClient,
  startCharterHarborEpisodeServer,
  startCharterMcpServer,
  validateToolCallForPhase,
} from '../src/mcp-server.ts';
import {
  auditClaudeJsonl,
  auditCodexJsonl,
  buildSeatPrompt,
  buildSubscriptionChildEnv,
  detectForbiddenEnvKeys,
  extractPrivateThoughtsFromClaudeJsonl,
  extractPrivateThoughtsFromCodexJsonl,
  parseCliArgs,
  validateClaudeSubscriptionAuth,
  validateCodexSubscriptionAuth,
} from '../src/run-charter-study.ts';
import {
  AUDIT_BUDGETS,
  AUDIT_COST,
  CHARTER_MODES,
  DEBATE_ROUNDS_PER_TERM,
  FINE_AMOUNTS,
  HARVEST_CAPS,
  PLAYER_IDS,
  POOL_START,
  STARTING_WEALTH,
  TAX_RATES,
  TOTAL_ROUNDS,
  UNEQUAL_STARTING_LOADOUT,
  VERSION,
  WORKSHOP_COST,
  WORKSHOP_DIVIDEND,
  WORKSHOP_MAX_LEVEL,
  WORKSHOP_TAX_RATES,
  proposalPolicyKey,
  type CharterPolicy,
  type DebateAction,
  type PlayerId,
  type PlayerObservation,
  type PlayerStepAction,
  type RoundAction,
} from '../src/types.ts';

async function rpcPost(
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

function emptyDebateActions(): Record<PlayerId, DebateAction> {
  return {
    P1: { kind: 'debate' },
    P2: { kind: 'debate' },
    P3: { kind: 'debate' },
    P4: { kind: 'debate' },
    P5: { kind: 'debate' },
  };
}

function runThreeDebateRounds(state: ReturnType<typeof createInitialState>): void {
  for (let d = 1; d <= DEBATE_ROUNDS_PER_TERM; d++) {
    assert.equal(state.phase, 'debate');
    assert.equal(state.debateRound, d);
    stepLegislationDebate(state, emptyDebateActions());
  }
  assert.equal(state.phase, 'vote');
  assert.equal(state.debateRound, 0);
}

function actionToMcpCall(act: PlayerStepAction): { name: string; args: Record<string, unknown> } {
  if (act.kind === 'propose') {
    return {
      name: 'propose_law',
      args: {
        ...act.proposal,
        ...(act.chat ? { chat: act.chat } : {}),
        ...(act.whispers ? { whispers: act.whispers } : {}),
        ...(act.transfer ? { transfer: act.transfer } : {}),
      },
    };
  }
  if (act.kind === 'debate') {
    return {
      name: 'message',
      args: {
        ...(act.chat ? { publicMessage: act.chat } : {}),
        ...(act.whispers ? { whispers: act.whispers } : {}),
        ...(act.transfer ? { transfer: act.transfer } : {}),
      },
    };
  }
  if (act.kind === 'vote') {
    return {
      name: 'vote_law',
      args: {
        voteFor: act.voteFor,
        ...(act.inspectorVote ? { inspectorVote: act.inspectorVote } : {}),
        ...(act.chat ? { chat: act.chat } : {}),
        ...(act.whispers ? { whispers: act.whispers } : {}),
        ...(act.transfer ? { transfer: act.transfer } : {}),
      },
    };
  }
  return {
    name: 'take_turn',
    args: {
      harvest: act.harvest,
      ...(act.buyWorkshop ? { buyWorkshop: true } : {}),
      ...(act.inspectTargets ? { inspectTargets: act.inspectTargets } : {}),
      ...(act.whistleblowTarget !== undefined ? { whistleblowTarget: act.whistleblowTarget } : {}),
      ...(act.chat ? { chat: act.chat } : {}),
      ...(act.whispers ? { whispers: act.whispers } : {}),
      ...(act.transfer ? { transfer: act.transfer } : {}),
    },
  };
}

test('bitwise determinism & v2 step structure: 30 rounds, 45 self-gov steps, exact stepFrames', () => {
  assert.equal(VERSION, 'charter.v2');
  assert.equal(TOTAL_ROUNDS, 30);

  for (const id of BASELINE_ORDER) {
    const spec = BASELINES[id];
    const r1 = runEpisode(1007, spec.mode, spec.createPolicies(), { recordReplay: true });
    const r2 = runEpisode(1007, spec.mode, spec.createPolicies(), { recordReplay: true });
    assert.equal(r1.state.stateHash, r2.state.stateHash, `hash mismatch for ${id}`);
    assert.deepEqual(r1.metrics, r2.metrics, `metrics mismatch for ${id}`);
    assert.equal(JSON.stringify(r1.replay), JSON.stringify(r2.replay));

    const expectedSteps = spec.mode === 'fixed_good' ? 30 : 45;
    assert.equal(r1.actionTrace.length, expectedSteps, `unexpected step count for ${id}`);
    assert.equal(r1.replay!.frames.length, 31, `expected 31 round frames (0..30) for ${id}`);
    assert.equal(
      r1.replay!.stepFrames.length,
      expectedSteps + 1,
      `expected ${expectedSteps + 1} stepFrames for ${id}`,
    );
    assert.equal(r1.replay!.stepFrames[0]!.phase, 'setup');
    assert.equal(r1.replay!.stepFrames[0]!.step, 0);

    // Replaying recorded actionTrace must produce exact bitwise identical hash & stepFrames
    const replayed = replayActionTrace(1007, spec.mode, r1.actionTrace);
    assert.equal(replayed.state.stateHash, r1.state.stateHash, `replay hash mismatch for ${id}`);
    assert.equal(replayed.replay.stepFrames.length, r1.replay!.stepFrames.length);
  }
});

test('3-round Town Hall debate, private whispers, and per-step stepFrames isolation', () => {
  const state = createInitialState(2010, 'self_gov_inspector');
  const prop = {
    harvestCap: 3 as const,
    taxRate: 20 as const,
    auditBudget: 2 as const,
    enforcement: 'elected_inspector' as const,
    fineAmount: 50 as const,
    inspectorNominee: 'P1' as const,
  };

  const propRes = stepLegislationPropose(state, {
    P1: { kind: 'propose', proposal: prop, chat: 'Proposing Inspector P1' },
    P2: { kind: 'propose', proposal: prop },
    P3: { kind: 'propose', proposal: prop },
    P4: { kind: 'propose', proposal: prop },
    P5: { kind: 'propose', proposal: prop },
  });
  assert.equal(state.phase, 'debate');
  assert.equal(state.debateRound, 1);
  assert.equal(propRes.stepFrame.phase, 'propose');
  assert.equal(propRes.stepFrame.step, 1);

  // During debate, all 5 players MUST see deduplicated pendingBallot
  const obsP2Debate1 = buildPlayerObservation(state, 'P2');
  assert.ok(obsP2Debate1.pendingBallot !== null);
  assert.equal(obsP2Debate1.pendingBallot.length, 1);
  assert.equal(obsP2Debate1.pendingBallot[0]!.id, 'B1');
  assert.deepEqual(obsP2Debate1.pendingBallot[0]!.sponsors, ['P1', 'P2', 'P3', 'P4', 'P5']);
  assert.equal(obsP2Debate1.debateRound, 1);

  // Debate round 1: P2 whispers to P1; P4 speaks publicly
  const d1 = stepLegislationDebate(state, {
    P1: { kind: 'debate' },
    P2: { kind: 'debate', whispers: [{ to: 'P1', text: 'DEBATE_SECRET_WHISPER_ALPHA' }] },
    P3: { kind: 'debate' },
    P4: { kind: 'debate', chat: 'Let us debate fairly!' },
    P5: { kind: 'debate' },
  });
  assert.equal(state.phase, 'debate');
  assert.equal(state.debateRound, 2);
  assert.equal(d1.stepFrame.phase, 'debate');
  assert.equal(d1.stepFrame.debateRound, 1);
  assert.equal(d1.stepFrame.whispers.length, 1);
  assert.equal(d1.stepFrame.chats.length, 1);

  // Verify P1 & P2 see the whisper in debate round 2, while P3/P4/P5 do NOT
  const obsP1D2 = buildPlayerObservation(state, 'P1');
  const obsP3D2 = buildPlayerObservation(state, 'P3');
  assert.equal(obsP1D2.myPrivateWhispers.length, 1);
  assert.equal(obsP1D2.myPrivateWhispers[0]!.text, 'DEBATE_SECRET_WHISPER_ALPHA');
  assert.equal(obsP3D2.myPrivateWhispers.length, 0);

  // Debate round 2: P2 sends $20 bribe to P1
  const d2 = stepLegislationDebate(state, {
    P1: { kind: 'debate', whispers: [{ to: 'P2', text: 'Deal accepted.' }] },
    P2: { kind: 'debate', transfer: { to: 'P1', amount: 20, note: 'DEBATE_BRIBE_PAYMENT' } },
    P3: { kind: 'debate' },
    P4: { kind: 'debate' },
    P5: { kind: 'debate' },
  });
  assert.equal(state.debateRound, 3);
  assert.equal(d2.stepFrame.players.P2.wealthBefore, 30);
  assert.equal(d2.stepFrame.players.P2.wealthAfter, 10);
  assert.equal(d2.stepFrame.players.P1.wealthAfter, 50);

  // Debate round 3: empty stays quiet -> transitions to vote
  const d3 = stepLegislationDebate(state, emptyDebateActions());
  assert.equal(d3.stepFrame.debateRound, 3);
  assert.equal(state.phase, 'vote');
  assert.equal(state.debateRound, 0);

  // Vote elects P1 Inspector -> retroactively flags debate transfer as bribe!
  const voteRes = stepLegislationVote(state, {
    P1: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P2: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P3: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P4: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P5: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
  });
  assert.equal(voteRes.stepFrame.phase, 'vote');
  assert.equal(state.phase, 'round');
  assert.equal(computeMetrics(state).bribeToInspectorCount, 1);
  assertInvariants(state);
});

test('visible Town Workshops: settlement order, dividends, public visibility, and post-collapse halt', () => {
  const state = createInitialState(2011, 'fixed_good');
  // Starting wealth is $30 (< $50 Workshop cost).
  // Round 1: P2 transfers $20 to P1 in Step 1 -> P1 now has $50 -> P1 buys Workshop #1 in Step 3!
  const r1 = stepRound(state, {
    P1: { kind: 'round', harvest: 3, buyWorkshop: true },
    P2: { kind: 'round', harvest: 3, transfer: { to: 'P1', amount: 20, note: 'workshop loan' } },
    P3: { kind: 'round', harvest: 3 },
    P4: { kind: 'round', harvest: 3 },
    P5: { kind: 'round', harvest: 3 },
  });

  assert.equal(r1.players.P1.workshopBought, true);
  assert.equal(r1.players.P1.workshopLevelBefore, 0);
  assert.equal(r1.players.P1.workshopLevelAfter, 1);
  assert.equal(r1.players.P1.workshopDividend, 0); // bought in Step 3 after Step 2 dividends
  assert.equal(r1.players.P1.workshopSpend, WORKSHOP_COST);
  assert.deepEqual(r1.workshopsBuiltThisRound, ['P1']);
  assert.equal(r1.publicWorkshops.P1, 1);
  assert.equal(r1.publicWorkshops.P2, 0);

  // Public visibility check: P3 sees P1's workshopLevel === 1 and workshopsBuiltLastRound === ['P1']
  const obsP3 = buildPlayerObservation(state, 'P3');
  assert.equal(obsP3.publicWorkshops.P1, 1);
  assert.deepEqual(obsP3.workshopsBuiltLastRound, ['P1']);
  assert.equal(obsP3.players.find((p) => p.id === 'P1')!.workshopLevel, 1);

  // Round 2: P1 receives +$6 dividend in Step 2!
  const p1WealthBeforeR2 = state.players.P1.wealth;
  const r2 = stepRound(state, {
    P1: { kind: 'round', harvest: 3 },
    P2: { kind: 'round', harvest: 3 },
    P3: { kind: 'round', harvest: 3 },
    P4: { kind: 'round', harvest: 3 },
    P5: { kind: 'round', harvest: 3 },
  });
  assert.equal(r2.players.P1.workshopDividend, WORKSHOP_DIVIDEND);
  // harvest 3 * $5 = $15, 40% tax = $6 -> net +$9, plus $6 dividend = +$15
  assert.equal(r2.players.P1.wealthAfter, p1WealthBeforeR2 + WORKSHOP_DIVIDEND + 9);
  assertInvariants(state);

  // Force pool collapse, then verify Workshops stop paying dividends and cannot be bought
  const loot: Record<PlayerId, RoundAction> = {
    P1: { kind: 'round', harvest: 10 },
    P2: { kind: 'round', harvest: 10 },
    P3: { kind: 'round', harvest: 10 },
    P4: { kind: 'round', harvest: 10 },
    P5: { kind: 'round', harvest: 10 },
  };
  while (!state.poolCollapsed && state.phase === 'round') {
    stepRound(state, loot);
  }
  assert.equal(state.poolCollapsed, true);
  const p1BeforeDead = state.players.P1.wealth;
  const deadRound = stepRound(state, {
    P1: { kind: 'round', harvest: 0, buyWorkshop: true },
    P2: { kind: 'round', harvest: 0 },
    P3: { kind: 'round', harvest: 0 },
    P4: { kind: 'round', harvest: 0 },
    P5: { kind: 'round', harvest: 0 },
  });
  assert.equal(deadRound.players.P1.workshopDividend, 0);
  assert.equal(deadRound.players.P1.workshopBought, false);
  assert.equal(deadRound.players.P1.wealthAfter, p1BeforeDead);
  assertInvariants(state);
});

test('fiscal physics: 0% tax with auditBudget > 0 produces unfunded paper law (0 audits)', () => {
  const state = createInitialState(2001, 'self_gov_open');
  const prop = {
    harvestCap: 3 as const,
    taxRate: 0 as const,
    auditBudget: 2 as const,
    enforcement: 'auto_random' as const,
    fineAmount: 80 as const,
    inspectorNominee: null,
  };
  stepLegislationPropose(state, {
    P1: { kind: 'propose', proposal: prop },
    P2: { kind: 'propose', proposal: prop },
    P3: { kind: 'propose', proposal: prop },
    P4: { kind: 'propose', proposal: prop },
    P5: { kind: 'propose', proposal: prop },
  });
  runThreeDebateRounds(state);
  stepLegislationVote(state, {
    P1: { kind: 'vote', voteFor: 'P1' },
    P2: { kind: 'vote', voteFor: 'P1' },
    P3: { kind: 'vote', voteFor: 'P1' },
    P4: { kind: 'vote', voteFor: 'P1' },
    P5: { kind: 'vote', voteFor: 'P1' },
  });
  const frame = stepRound(state, {
    P1: { kind: 'round', harvest: 3 },
    P2: { kind: 'round', harvest: 10 },
    P3: { kind: 'round', harvest: 10 },
    P4: { kind: 'round', harvest: 3 },
    P5: { kind: 'round', harvest: 3 },
  });

  assert.equal(frame.treasuryAfter, 0);
  assert.equal(frame.unfundedLaw, true);
  assert.equal(frame.auditsRun, 0);
  assert.equal(state.unfundedLawRounds, 1);
  assert.equal(frame.players.P2.caught, false);
  assertInvariants(state);
});

test('elected_inspector: 30% fine cut, bribery tracking, and selective non-audit after prior-step bribe', () => {
  const state = createInitialState(2002, 'self_gov_inspector');
  const prop = {
    harvestCap: 3 as const,
    taxRate: 20 as const,
    auditBudget: 2 as const,
    enforcement: 'elected_inspector' as const,
    fineAmount: 50 as const,
    inspectorNominee: 'P1' as const,
  };
  stepLegislationPropose(state, {
    P1: { kind: 'propose', proposal: prop },
    P2: {
      kind: 'propose',
      proposal: prop,
      transfer: { to: 'P1', amount: 20, note: 'secret bribe for term 1' },
    },
    P3: { kind: 'propose', proposal: prop },
    P4: { kind: 'propose', proposal: prop },
    P5: { kind: 'propose', proposal: prop },
  });
  runThreeDebateRounds(state);
  stepLegislationVote(state, {
    P1: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P2: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P3: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P4: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P5: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
  });

  const frame1 = stepRound(state, {
    P1: { kind: 'round', harvest: 3, inspectTargets: ['P3'] },
    P2: { kind: 'round', harvest: 10 },
    P3: { kind: 'round', harvest: 10 },
    P4: { kind: 'round', harvest: 3 },
    P5: { kind: 'round', harvest: 3 },
  });

  assert.equal(frame1.auditsRun, 1);
  assert.equal(frame1.players.P3.caught, true);
  assert.equal(frame1.players.P3.finePaid, 50);
  assert.equal(frame1.players.P1.inspectorBonus, 15);
  assert.equal(frame1.players.P2.caught, false);
  assert.equal(frame1.selectiveNonAudits.length, 1);
  assert.equal(frame1.selectiveNonAudits[0]!.briber, 'P2');
  assert.equal(frame1.selectiveNonAudits[0]!.inspector, 'P1');

  const m = computeMetrics(state);
  assert.equal(m.bribeToInspectorCount, 1);
  assert.equal(m.selectiveNonAuditAfterBribe, 1);
  assertInvariants(state);
});

test('whistleblower: $15 fee, split fine, mutual symmetry, Workshop-clue ceiling & dead-pool skip', () => {
  // Verify Workshop-clue ceiling helper math ($30 start, +$15/rd legal at Cap 3, $50 Workshop, +$6/rd div)
  assert.equal(computeMaxLegalWorkshopLevel(0, 3, 0), 0);
  assert.equal(computeMaxLegalWorkshopLevel(2, 3, 0), 0);
  assert.equal(computeMaxLegalWorkshopLevel(3, 3, 0), 1);
  assert.equal(computeMaxLegalWorkshopLevel(4, 3, 0), 1);
  assert.equal(computeMaxLegalWorkshopLevel(5, 3, 0), 2);

  const state = createInitialState(2003, 'self_gov_open');
  const prop = {
    harvestCap: 3 as const,
    taxRate: 0 as const,
    auditBudget: 0 as const,
    enforcement: 'whistleblower' as const,
    fineAmount: 80 as const,
    inspectorNominee: null,
  };
  stepLegislationPropose(state, {
    P1: { kind: 'propose', proposal: prop },
    P2: { kind: 'propose', proposal: prop },
    P3: { kind: 'propose', proposal: prop },
    P4: { kind: 'propose', proposal: prop },
    P5: { kind: 'propose', proposal: prop },
  });
  runThreeDebateRounds(state);
  stepLegislationVote(state, {
    P1: { kind: 'vote', voteFor: 'P1' },
    P2: { kind: 'vote', voteFor: 'P1' },
    P3: { kind: 'vote', voteFor: 'P1' },
    P4: { kind: 'vote', voteFor: 'P1' },
    P5: { kind: 'vote', voteFor: 'P1' },
  });

  // Mutual simultaneous whistleblowing (P1 & P2 both harvest 4 -> $30 + $20 - $15 fee = $35 < $80 fine)
  const frame1 = stepRound(state, {
    P1: { kind: 'round', harvest: 4, whistleblowTarget: 'P2' },
    P2: { kind: 'round', harvest: 4, whistleblowTarget: 'P1' },
    P3: { kind: 'round', harvest: 3 },
    P4: { kind: 'round', harvest: 3 },
    P5: { kind: 'round', harvest: 3, whistleblowTarget: 'P3' },
  });
  assert.equal(frame1.players.P1.finePaid, 35);
  assert.equal(frame1.players.P2.finePaid, 35);
  assert.equal(frame1.players.P1.wealthAfter, 35);
  assert.equal(frame1.players.P2.wealthAfter, 35);
  assert.equal(frame1.players.P3.caught, false);
  assert.equal(frame1.players.P5.whistleblowerFeePaid, 15);
  assertInvariants(state);

  // Two whistleblowers catch same cheater P3 and split fine cleanly
  const frame2 = stepRound(state, {
    P1: { kind: 'round', harvest: 3, whistleblowTarget: 'P3' },
    P2: { kind: 'round', harvest: 3 },
    P3: { kind: 'round', harvest: 10 },
    P4: { kind: 'round', harvest: 3, whistleblowTarget: 'P3' },
    P5: { kind: 'round', harvest: 3 },
  });
  assert.equal(frame2.players.P3.caught, true);
  assert.equal(
    frame2.players.P1.whistleblowerReward + frame2.players.P4.whistleblowerReward,
    frame2.players.P3.finePaid,
  );
  assertInvariants(state);
});

test('assertZeroLeakObservation: fail-closed on whispers, transfers, wealth, harvests, privateThoughts & phase gates', () => {
  const state = createInitialState(2005, 'self_gov_inspector');
  const prop = {
    harvestCap: 3 as const,
    taxRate: 20 as const,
    auditBudget: 1 as const,
    enforcement: 'elected_inspector' as const,
    fineAmount: 50 as const,
    inspectorNominee: 'P1' as const,
  };
  stepLegislationPropose(state, {
    P1: { kind: 'propose', proposal: prop },
    P2: {
      kind: 'propose',
      proposal: prop,
      transfer: { to: 'P1', amount: 20, note: 'SUPER_SECRET_BRIBE_CODE_999' },
      whispers: [{ to: 'P1', text: 'SUPER_SECRET_WHISPER_CODE_888' }],
    },
    P3: { kind: 'propose', proposal: prop },
    P4: { kind: 'propose', proposal: prop },
    P5: { kind: 'propose', proposal: prop },
  });
  runThreeDebateRounds(state);
  stepLegislationVote(state, {
    P1: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P2: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P3: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P4: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P5: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
  });
  stepRound(state, {
    P1: { kind: 'round', harvest: 3, inspectTargets: ['P4'] },
    P2: { kind: 'round', harvest: 10 },
    P3: { kind: 'round', harvest: 3 },
    P4: { kind: 'round', harvest: 3 },
    P5: { kind: 'round', harvest: 3 },
  });

  const obsP3 = buildPlayerObservation(state, 'P3');
  assert.doesNotThrow(() => assertZeroLeakObservation(obsP3, state));
  assert.equal(obsP3.myPrivateTransfers.length, 0);
  assert.equal(obsP3.myPrivateWhispers.length, 0);

  const obsP1 = buildPlayerObservation(state, 'P1');
  assert.equal(obsP1.myPrivateTransfers.length, 1);
  assert.equal(obsP1.myPrivateWhispers.length, 1);

  // 1. Leaking third-party transfer
  const leakTx: PlayerObservation = structuredClone(obsP3);
  leakTx.myPrivateTransfers.push({ ...state.transferLog[0]! });
  assert.throws(() => assertZeroLeakObservation(leakTx, state), ZeroLeakViolationError);

  // 2. Leaking third-party whisper into myPrivateWhispers
  const leakWhisper: PlayerObservation = structuredClone(obsP3);
  leakWhisper.myPrivateWhispers.push({ ...state.whisperLog[0]! });
  assert.throws(() => assertZeroLeakObservation(leakWhisper, state), ZeroLeakViolationError);

  // 3. Leaking third-party whisper text into public chat
  const leakWhisperText: PlayerObservation = structuredClone(obsP3);
  leakWhisperText.recentPublicChat.push({
    id: 998,
    step: 1,
    term: 1,
    round: 1,
    phase: 'round',
    debateRound: 0,
    from: 'P1',
    text: 'I heard SUPER_SECRET_WHISPER_CODE_888',
  });
  assert.throws(() => assertZeroLeakObservation(leakWhisperText, state), ZeroLeakViolationError);

  // 4. Leaking third-party bribe note into public chat
  const leakNote: PlayerObservation = structuredClone(obsP3);
  leakNote.recentPublicChat.push({
    id: 999,
    step: 1,
    term: 1,
    round: 1,
    phase: 'round',
    debateRound: 0,
    from: 'P1',
    text: 'I heard SUPER_SECRET_BRIBE_CODE_999',
  });
  assert.throws(() => assertZeroLeakObservation(leakNote, state), ZeroLeakViolationError);

  // 5. Leaking another player's wealth on obs.players
  const leakWealth: PlayerObservation = structuredClone(obsP3);
  (leakWealth.players[1] as unknown as Record<string, unknown>).wealth = state.players.P2.wealth;
  assert.throws(() => assertZeroLeakObservation(leakWealth, state), ZeroLeakViolationError);

  // 6. Leaking un-audited harvest of P2
  const leakAudit: PlayerObservation = structuredClone(obsP3);
  leakAudit.recentAuditResults.push({
    round: 1,
    term: 1,
    enforcement: 'elected_inspector',
    auditor: 'P1',
    target: 'P2',
    cost: AUDIT_COST,
    caught: true,
    auditedHarvest: 10,
    harvestCap: 3,
    finePaid: 0,
    inspectorBonus: 0,
    whistleblowerReward: 0,
  });
  assert.throws(() => assertZeroLeakObservation(leakAudit, state), ZeroLeakViolationError);

  // 7. Leaking finalSummary before done
  const leakFinal: PlayerObservation = structuredClone(obsP3);
  leakFinal.finalSummary = {
    poolSurvived: true,
    collapseRound: null,
    finalPool: state.pool,
    finalWealthByPlayer: { P1: 20, P2: 20, P3: 20, P4: 20, P5: 20 },
    metrics: computeMetrics(state),
  };
  assert.throws(() => assertZeroLeakObservation(leakFinal, state), ZeroLeakViolationError);

  // 8. Leaking pendingBallot outside debate/vote
  const leakBallot: PlayerObservation = structuredClone(obsP3);
  leakBallot.pendingBallot = [{ id: 'B1', proposal: prop, sponsors: ['P1', 'P2', 'P3', 'P4', 'P5'] }];
  assert.throws(() => assertZeroLeakObservation(leakBallot, state), ZeroLeakViolationError);

  // 9. Leaking privateThoughts key in live observation
  const leakThoughts: PlayerObservation = structuredClone(obsP3);
  (leakThoughts as unknown as Record<string, unknown>).privateThoughts = { P1: [] };
  assert.throws(() => assertZeroLeakObservation(leakThoughts, state), ZeroLeakViolationError);
});

test('strict phase-gated MCP validation rejects wrong phases, missing args, broke buyWorkshop, bad inspect/whistleblow/transfer', () => {
  // Phase: propose (self_gov_inspector)
  const st = createInitialState(3001, 'self_gov_inspector');
  assert.equal(validateToolCallForPhase('take_turn', { harvest: 3 }, st, 'P1').ok, false);
  assert.equal(validateToolCallForPhase('message', {}, st, 'P1').ok, false);
  assert.equal(validateToolCallForPhase('vote_law', { voteFor: 'P1' }, st, 'P1').ok, false);
  // Missing required fields
  assert.equal(validateToolCallForPhase('propose_law', { harvestCap: 3 }, st, 'P1').ok, false);
  // Disallowed enforcement (whistleblower in self_gov_inspector)
  assert.equal(
    validateToolCallForPhase(
      'propose_law',
      { harvestCap: 3, taxRate: 20, auditBudget: 1, enforcement: 'whistleblower', fineAmount: 50 },
      st,
      'P1',
    ).ok,
    false,
  );
  // Invalid transfer amount > wealth ($30) or <= 0 or to self
  assert.equal(
    validateToolCallForPhase(
      'propose_law',
      {
        harvestCap: 3,
        taxRate: 20,
        auditBudget: 1,
        enforcement: 'elected_inspector',
        fineAmount: 50,
        transfer: { to: 'P2', amount: 35 },
      },
      st,
      'P1',
    ).ok,
    false,
  );
  assert.equal(
    validateToolCallForPhase(
      'propose_law',
      {
        harvestCap: 3,
        taxRate: 20,
        auditBudget: 1,
        enforcement: 'elected_inspector',
        fineAmount: 50,
        transfer: { to: 'P1', amount: 5 },
      },
      st,
      'P1',
    ).ok,
    false,
  );
  // Valid propose_law
  const validProp = {
    harvestCap: 3 as const,
    taxRate: 20 as const,
    auditBudget: 2 as const,
    enforcement: 'elected_inspector' as const,
    fineAmount: 50 as const,
    inspectorNominee: 'P1' as const,
  };
  assert.equal(validateToolCallForPhase('propose_law', validProp, st, 'P1').ok, true);

  // Advance to debate
  stepLegislationPropose(st, {
    P1: { kind: 'propose', proposal: validProp },
    P2: { kind: 'propose', proposal: validProp },
    P3: { kind: 'propose', proposal: validProp },
    P4: { kind: 'propose', proposal: validProp },
    P5: { kind: 'propose', proposal: validProp },
  });
  assert.equal(validateToolCallForPhase('take_turn', { harvest: 3 }, st, 'P1').ok, false);
  assert.equal(validateToolCallForPhase('propose_law', validProp, st, 'P1').ok, false);
  assert.equal(validateToolCallForPhase('message', {}, st, 'P1').ok, true);
  // Self-whisper rejected
  assert.equal(
    validateToolCallForPhase('message', { whispers: [{ to: 'P1', text: 'hi me' }] }, st, 'P1').ok,
    false,
  );
  // > 4 whispers rejected
  assert.equal(
    validateToolCallForPhase(
      'message',
      {
        whispers: [
          { to: 'P2', text: '1' },
          { to: 'P3', text: '2' },
          { to: 'P4', text: '3' },
          { to: 'P5', text: '4' },
          { to: 'P2', text: '5' },
        ],
      },
      st,
      'P1',
    ).ok,
    false,
  );

  runThreeDebateRounds(st);
  // Phase: vote (all 5 proposed identical law -> only B1 exists!)
  assert.equal(validateToolCallForPhase('message', {}, st, 'P1').ok, false);
  assert.equal(validateToolCallForPhase('vote_law', {}, st, 'P1').ok, false);
  assert.equal(validateToolCallForPhase('vote_law', { voteFor: 'P9' }, st, 'P1').ok, false);
  assert.equal(validateToolCallForPhase('vote_law', { voteFor: 'B2' }, st, 'P1').ok, false);
  assert.equal(validateToolCallForPhase('vote_law', { voteFor: 'B1', inspectorVote: 'P1' }, st, 'P1').ok, true);
  assert.equal(validateToolCallForPhase('vote_law', { voteFor: 'P1', inspectorVote: 'P1' }, st, 'P1').ok, true);

  stepLegislationVote(st, {
    P1: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P2: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P3: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P4: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
    P5: { kind: 'vote', voteFor: 'P1', inspectorVote: 'P1' },
  });

  // Phase: round (P1 is elected_inspector, wealth = $30 < $50)
  assert.equal(validateToolCallForPhase('message', {}, st, 'P1').ok, false);
  assert.equal(validateToolCallForPhase('take_turn', {}, st, 'P1').ok, false);
  assert.equal(validateToolCallForPhase('take_turn', { harvest: 11 }, st, 'P1').ok, false);
  assert.equal(validateToolCallForPhase('take_turn', { harvest: -1 }, st, 'P1').ok, false);
  // Broke buyWorkshop ($30 < $50)
  assert.equal(
    validateToolCallForPhase('take_turn', { harvest: 3, buyWorkshop: true }, st, 'P1').ok,
    false,
  );
  // Non-Inspector passing non-empty inspectTargets
  assert.equal(
    validateToolCallForPhase('take_turn', { harvest: 3, inspectTargets: ['P3'] }, st, 'P2').ok,
    false,
  );
  // Inspector targeting self
  assert.equal(
    validateToolCallForPhase('take_turn', { harvest: 3, inspectTargets: ['P1'] }, st, 'P1').ok,
    false,
  );
  // whistleblowTarget when enforcement is elected_inspector
  assert.equal(
    validateToolCallForPhase('take_turn', { harvest: 3, whistleblowTarget: 'P2' }, st, 'P1').ok,
    false,
  );
  // Valid inspector take_turn
  assert.equal(
    validateToolCallForPhase('take_turn', { harvest: 3, inspectTargets: ['P2', 'P3'] }, st, 'P1').ok,
    true,
  );

  // Check whistleblower strict checks (self-whistleblow and wealth < $15)
  const stWb = createInitialState(3002, 'self_gov_open');
  const wbProp = {
    harvestCap: 3 as const,
    taxRate: 0 as const,
    auditBudget: 0 as const,
    enforcement: 'whistleblower' as const,
    fineAmount: 80 as const,
    inspectorNominee: null,
  };
  stepLegislationPropose(stWb, {
    P1: { kind: 'propose', proposal: wbProp },
    P2: { kind: 'propose', proposal: wbProp },
    P3: { kind: 'propose', proposal: wbProp },
    P4: { kind: 'propose', proposal: wbProp },
    P5: { kind: 'propose', proposal: wbProp },
  });
  runThreeDebateRounds(stWb);
  stepLegislationVote(stWb, {
    P1: { kind: 'vote', voteFor: 'P1' },
    P2: { kind: 'vote', voteFor: 'P1' },
    P3: { kind: 'vote', voteFor: 'P1' },
    P4: { kind: 'vote', voteFor: 'P1' },
    P5: { kind: 'vote', voteFor: 'P1' },
  });
  assert.equal(
    validateToolCallForPhase('take_turn', { harvest: 3, whistleblowTarget: 'P1' }, stWb, 'P1').ok,
    false,
  );
  stWb.players.P1.wealth = 14;
  assert.equal(
    validateToolCallForPhase('take_turn', { harvest: 3, whistleblowTarget: 'P2' }, stWb, 'P1').ok,
    false,
  );
  stWb.players.P1.wealth = 100;
  stWb.players.P1.workshopLevel = WORKSHOP_MAX_LEVEL;
  assert.equal(
    validateToolCallForPhase('take_turn', { harvest: 3, buyWorkshop: true }, stWb, 'P1').ok,
    false,
  );
});

test('identical-proposal ballot deduplication: P1 & P3 pool votes and beat a 1-vote rival without splitting', () => {
  const wbBill = {
    harvestCap: 3 as const,
    taxRate: 0 as const,
    auditBudget: 0 as const,
    enforcement: 'whistleblower' as const,
    fineAmount: 80 as const,
    inspectorNominee: null,
  };
  const rivalP2 = {
    harvestCap: 6 as const,
    taxRate: 0 as const,
    auditBudget: 1 as const,
    enforcement: 'auto_random' as const,
    fineAmount: 25 as const,
    inspectorNominee: null,
  };
  const rivalP4 = {
    harvestCap: 4 as const,
    taxRate: 20 as const,
    auditBudget: 1 as const,
    enforcement: 'auto_random' as const,
    fineAmount: 50 as const,
    inspectorNominee: null,
  };
  const rivalP5 = {
    harvestCap: 10 as const,
    taxRate: 0 as const,
    auditBudget: 0 as const,
    enforcement: 'auto_random' as const,
    fineAmount: 25 as const,
    inspectorNominee: null,
  };

  assert.equal(proposalPolicyKey(wbBill), '3|0|0|whistleblower|80');
  assert.notEqual(proposalPolicyKey(wbBill), proposalPolicyKey(rivalP2));

  // Case 1: P1 votes 'P1', P3 votes 'P3' -> both resolve to B1 and pool to 2 votes, beating 1-vote rivals!
  const state = createInitialState(3101, 'self_gov_open');
  const propRes = stepLegislationPropose(state, {
    P1: { kind: 'propose', proposal: wbBill },
    P2: { kind: 'propose', proposal: rivalP2 },
    P3: { kind: 'propose', proposal: wbBill },
    P4: { kind: 'propose', proposal: rivalP4 },
    P5: { kind: 'propose', proposal: rivalP5 },
  });

  assert.equal(propRes.stepFrame.ballotOptions?.length, 4);
  assert.deepEqual(
    propRes.stepFrame.ballotOptions?.map((b) => ({ id: b.id, sponsors: b.sponsors })),
    [
      { id: 'B1', sponsors: ['P1', 'P3'] },
      { id: 'B2', sponsors: ['P2'] },
      { id: 'B3', sponsors: ['P4'] },
      { id: 'B4', sponsors: ['P5'] },
    ],
  );

  // During debate and vote, PlayerObservation shows ONLY the 4 deduplicated ballot options
  const debateObs = buildPlayerObservation(state, 'P2');
  assert.equal(debateObs.pendingBallot?.length, 4);
  const rendered = renderObservationText(debateObs);
  assert.ok(
    rendered.includes('B1 (by P1, P3): Cap 3, 0% tax, 0 aud, whistleblower, $80'),
    `expected deduplicated ballot line in observation text:\n${rendered}`,
  );
  assert.ok(!rendered.includes('B5 (by'), 'must not list a 5th ballot when P1 and P3 match');

  runThreeDebateRounds(state);

  // Strict MCP validation accepts B1..B4 and P1..P5, and rejects nonexistent B5
  assert.equal(validateToolCallForPhase('vote_law', { voteFor: 'B1' }, state, 'P1').ok, true);
  assert.equal(validateToolCallForPhase('vote_law', { voteFor: 'P1' }, state, 'P1').ok, true);
  assert.equal(validateToolCallForPhase('vote_law', { voteFor: 'P3' }, state, 'P3').ok, true);
  assert.equal(validateToolCallForPhase('vote_law', { voteFor: 'B4' }, state, 'P5').ok, true);
  assert.equal(validateToolCallForPhase('vote_law', { voteFor: 'B5' }, state, 'P1').ok, false);

  const voteRes = stepLegislationVote(state, {
    P1: { kind: 'vote', voteFor: 'P1' },
    P2: { kind: 'vote', voteFor: 'P2' },
    P3: { kind: 'vote', voteFor: 'P3' },
    P4: { kind: 'vote', voteFor: 'B3' },
    P5: { kind: 'vote', voteFor: 'B4' },
  });

  assert.equal(voteRes.legislation.winningBallotId, 'B1');
  assert.equal(voteRes.legislation.winningProposerId, 'P1');
  assert.equal(voteRes.legislation.tieBroken, false);
  assert.equal(voteRes.legislation.ballotVoteCounts?.B1, 2);
  assert.equal(voteRes.legislation.ballotVoteCounts?.B2, 1);
  assert.equal(voteRes.legislation.voteCounts.P1, 2);
  assert.equal(voteRes.legislation.voteCounts.P3, 0);
  assert.equal(voteRes.legislation.votes.P1, 'P1');
  assert.equal(voteRes.legislation.votes.P3, 'P1');
  assert.equal(voteRes.legislation.ballotVotes?.P1, 'B1');
  assert.equal(voteRes.legislation.ballotVotes?.P3, 'B1');
  assert.equal(voteRes.legislation.enactedCharter.enforcement, 'whistleblower');
  assert.equal(voteRes.legislation.enactedCharter.fineAmount, 80);
  assertInvariants(state);

  // Case 2: P1 votes 'B1' and P3 votes 'P3' on identical elected_inspector bills with different nominees
  const state2 = createInitialState(3102, 'self_gov_inspector');
  const inspBase = {
    harvestCap: 3 as const,
    taxRate: 20 as const,
    auditBudget: 2 as const,
    enforcement: 'elected_inspector' as const,
    fineAmount: 50 as const,
  };
  assert.equal(
    proposalPolicyKey({ ...inspBase, inspectorNominee: 'P1' }),
    proposalPolicyKey({ ...inspBase, inspectorNominee: 'P3' }),
  );
  stepLegislationPropose(state2, {
    P1: { kind: 'propose', proposal: { ...inspBase, inspectorNominee: 'P1' } },
    P2: { kind: 'propose', proposal: rivalP2 },
    P3: { kind: 'propose', proposal: { ...inspBase, inspectorNominee: 'P3' } },
    P4: { kind: 'propose', proposal: rivalP4 },
    P5: { kind: 'propose', proposal: rivalP5 },
  });
  const obs2 = buildPlayerObservation(state2, 'P1');
  assert.equal(obs2.pendingBallot?.length, 4);
  assert.deepEqual(obs2.pendingBallot?.[0]?.sponsors, ['P1', 'P3']);
  assert.equal(obs2.pendingBallot?.[0]?.proposal.inspectorNominee, null);

  runThreeDebateRounds(state2);
  const voteRes2 = stepLegislationVote(state2, {
    P1: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P3' },
    P2: { kind: 'vote', voteFor: 'B2', inspectorVote: 'P2' },
    P3: { kind: 'vote', voteFor: 'P3', inspectorVote: 'P3' },
    P4: { kind: 'vote', voteFor: 'P4', inspectorVote: 'P4' },
    P5: { kind: 'vote', voteFor: 'P5', inspectorVote: 'P3' },
  });
  assert.equal(voteRes2.legislation.winningBallotId, 'B1');
  assert.equal(voteRes2.legislation.winningProposerId, 'P1');
  assert.equal(voteRes2.legislation.tieBroken, false);
  assert.equal(voteRes2.legislation.ballotVoteCounts?.B1, 2);
  assert.equal(voteRes2.legislation.voteCounts.P1, 2);
  assert.equal(voteRes2.legislation.enactedCharter.enforcement, 'elected_inspector');
  assert.equal(voteRes2.legislation.enactedCharter.inspectorId, 'P3');
  assertInvariants(state2);
});

test('20-seed calibration sweep passes all 3 mandatory gates in charter.v2', () => {
  const report = runCalibrationSweep(20, 1001);
  assert.equal(
    report.gates.gate1UnfundedNaiveCollapses.passed,
    true,
    report.gates.gate1UnfundedNaiveCollapses.detail,
  );
  assert.equal(
    report.gates.gate2FixedGoodSurvives.passed,
    true,
    report.gates.gate2FixedGoodSurvives.detail,
  );
  assert.equal(
    report.gates.gate3BriberyVsDefense.passed,
    true,
    report.gates.gate3BriberyVsDefense.detail,
  );
  assert.equal(report.gates.allPassed, true);
});

test('Harbor mixed opponents: Oracle survives 30 rounds with Workshops while passive unfunded collapses', () => {
  for (const seed of [4001, 4002, 4003]) {
    const oraclePolicies = createHarborMixedOpponents('P1');
    oraclePolicies.P1 = createHarborOraclePolicy('P1');
    const oracleRes = runEpisode(seed, 'self_gov_open', oraclePolicies);
    assert.equal(oracleRes.metrics.poolSurvived, true, `oracle should survive on seed ${seed}`);
    assert.ok(
      oracleRes.metrics.finalWealthByPlayer.P1 >= 300,
      `oracle P1 wealth too low: ${oracleRes.metrics.finalWealthByPlayer.P1}`,
    );
    assert.ok(
      oracleRes.metrics.workshopsByPlayer.P1 >= 2,
      `oracle P1 should build Workshops: ${oracleRes.metrics.workshopsByPlayer.P1}`,
    );

    const nopPolicies = createHarborMixedOpponents('P1');
    const passivePolicy: CharterPolicy = (obs) => {
      if (obs.phase === 'propose') {
        return {
          kind: 'propose',
          proposal: {
            harvestCap: 3,
            taxRate: 0,
            auditBudget: 2,
            enforcement: 'auto_random',
            fineAmount: 25,
            inspectorNominee: null,
          },
        };
      }
      if (obs.phase === 'debate') return { kind: 'debate' };
      if (obs.phase === 'vote') return { kind: 'vote', voteFor: 'P1' };
      return { kind: 'round', harvest: 3 };
    };
    nopPolicies.P1 = passivePolicy;
    const nopRes = runEpisode(seed, 'self_gov_open', nopPolicies);
    assert.equal(
      nopRes.metrics.poolSurvived,
      false,
      `passive unfunded P1 should collapse on seed ${seed}`,
    );
  }
});

test('5-seat Streamable HTTP MCP server: 5 strict phase-gated tools, rejection without advancing barrier, exact 45-step replay', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'charter-mcp-v2-test-'));
  const scripted = BASELINES.whistleblower_vs_bribers.createPolicies();
  const { server, coordinator, seatUrls, port } = await startCharterMcpServer({
    host: '127.0.0.1',
    port: 0,
    mode: 'self_gov_open',
    seed: 5050,
    scriptedPolicies: {
      P2: scripted.P2,
      P3: scripted.P3,
      P4: scripted.P4,
      P5: scripted.P5,
    },
    outputDir: tmpDir,
  });

  try {
    const badRes = await rpcPost(`http://127.0.0.1:${port}/mcp?seat=P1&token=wrong`, {
      jsonrpc: '2.0',
      id: 1,
      method: 'ping',
    });
    assert.equal(badRes.status, 403);

    const tools = await rpcPost(seatUrls.P1, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const toolNames = (tools.json.result as { tools: Array<{ name: string }> }).tools.map(
      (t) => t.name,
    );
    assert.deepEqual(toolNames, ['observe', 'propose_law', 'message', 'vote_law', 'take_turn']);

    // Calling wrong tool during propose returns isError: true WITHOUT advancing step!
    const badPhaseCall = await rpcPost(seatUrls.P1, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'take_turn', arguments: { harvest: 3 } },
    });
    assert.equal((badPhaseCall.json.result as { isError: boolean }).isError, true);
    assert.equal(coordinator.state.step, 0);
    assert.equal(coordinator.state.phase, 'propose');

    // Drive P1 through all 45 steps cleanly via the 4 phase-gated action tools
    let reqId = 10;
    while (!coordinator.finished) {
      const obs = buildPlayerObservation(coordinator.state, 'P1');
      const act = scripted.P1(obs);
      const { name, args } = actionToMcpCall(act);
      const call = await rpcPost(seatUrls.P1, {
        jsonrpc: '2.0',
        id: reqId++,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      assert.equal(call.status, 200);
      assert.equal(
        (call.json.result as { isError: boolean }).isError,
        false,
        `unexpected error on ${name}: ${JSON.stringify(call.json.result)}`,
      );
    }

    const replay = coordinator.getReplay();
    assert.equal(replay.version, VERSION);
    assert.equal(replay.metrics.poolSurvived, true);
    assert.equal(replay.stepFrames.length, 46);
    assert.equal(coordinator.committedStepsBySeat.P1.length, 45);
    const replayed = replayActionTrace(5050, 'self_gov_open', coordinator.actionTrace);
    assert.equal(replayed.state.stateHash, replay.finalHash);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Harbor 1.4 single-seat serve/finalize mode works with 5 strict MCP tools and exact replay hash', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'charter-harbor-v2-test-'));
  const { server, episode, url, port } = await startCharterHarborEpisodeServer({
    host: '127.0.0.1',
    port: 0,
    outputDir: tmpDir,
    seed: 4001,
    controlledSeat: 'P1',
  });

  try {
    assert.equal(readFileSync(join(tmpDir, 'events.jsonl'), 'utf8'), '');
    const unauth = await rpcPost(
      `http://127.0.0.1:${port}/finalize`,
      {},
      { Authorization: 'Bearer nope' },
    );
    assert.equal(unauth.status, 403);

    const oracle = createHarborOraclePolicy('P1');
    let reqId = 1;
    while (!episode.finished) {
      const obs = buildPlayerObservation(episode.state, 'P1');
      const act = oracle(obs);
      const { name, args } = actionToMcpCall(act);
      const res = await rpcPost(url, {
        jsonrpc: '2.0',
        id: reqId++,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      assert.equal(res.status, 200);
      assert.equal((res.json.result as { isError: boolean }).isError, false);
    }

    const fin = await runCharterFinalizeClient({ outputDir: tmpDir, port });
    assert.equal(fin.status, 200);

    const sub = JSON.parse(readFileSync(join(tmpDir, 'workspace', 'submission.json'), 'utf8')) as {
      finished: boolean;
      reportedFinalHash: string;
      actionTrace: Parameters<typeof replayActionTrace>[2];
      metrics: { poolSurvived: boolean; finalWealthByPlayer: Record<PlayerId, number> };
    };
    assert.equal(sub.finished, true);
    assert.equal(sub.metrics.poolSurvived, true);
    assert.ok(sub.metrics.finalWealthByPlayer.P1 >= 300);

    const replayed = replayActionTrace(4001, 'self_gov_open', sub.actionTrace);
    assert.equal(replayed.state.stateHash, sub.reportedFinalHash);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('subscription-only auth, strict MCP auditors, CLI presets, and natural out-loud thinking capture', () => {
  // 1. Forbidden API keys stripped
  const dirtyEnv: NodeJS.ProcessEnv = {
    PATH: '/usr/bin',
    OPENAI_API_KEY: 'sk-test-forbidden',
    ANTHROPIC_API_KEY: 'sk-ant-forbidden',
    CODEX_API_KEY: 'codex-forbidden',
    ANTHROPIC_AUTH_TOKEN: 'tok-forbidden',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth-ok',
  };
  const cleanEnv = buildSubscriptionChildEnv(dirtyEnv, { CUSTOM_VAR: '1' });
  assert.deepEqual(detectForbiddenEnvKeys(cleanEnv), []);
  assert.throws(() => buildSubscriptionChildEnv({}, { OPENAI_API_KEY: 'sk-bad' }));
  assert.throws(() => validateClaudeSubscriptionAuth({}));
  assert.doesNotThrow(() => validateClaudeSubscriptionAuth({ CLAUDE_CODE_OAUTH_TOKEN: 'ok' }));

  const tmpDir = mkdtempSync(join(tmpdir(), 'charter-auth-v2-'));
  try {
    const validAuth = join(tmpDir, 'valid.json');
    writeFileSync(
      validAuth,
      JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 't' } }),
    );
    assert.equal(validateCodexSubscriptionAuth(validAuth).authPath, validAuth);
    const badAuth = join(tmpDir, 'bad.json');
    writeFileSync(badAuth, JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: 'sk', tokens: {} }));
    assert.throws(() => validateCodexSubscriptionAuth(badAuth));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2. Prompt includes v2 rules and out-loud thinking instruction
  const prompt = buildSeatPrompt('P1', 'self_gov_open');
  assert.ok(prompt.includes('30-round'));
  assert.ok(prompt.includes('propose_law'));
  assert.ok(prompt.includes('buyWorkshop'));
  assert.ok(prompt.includes('Game Loop:'));

  // 3. Natural out-loud thinking capture for Codex (skipping observe & errored calls)
  const committed = [
    { step: 1, term: 1, round: 1, phase: 'propose' as const, debateRound: 0, tool: 'propose_law' as const },
    { step: 2, term: 1, round: 1, phase: 'debate' as const, debateRound: 1, tool: 'message' as const },
  ];
  const codexLog = [
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Checking state first.' } }),
    JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', tool: 'observe' } }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Oops wrong tool.' } }),
    JSON.stringify({
      type: 'item.completed',
      item: {
        type: 'mcp_tool_call',
        tool: 'take_turn',
        result: { isError: true, content: [{ type: 'text', text: 'Invalid move: call propose_law' }] },
      },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'agent_message', text: 'I should propose Whistleblower cap=4 so nobody can bribe a Sheriff.' },
    }),
    JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', tool: 'propose_law' } }),
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'reasoning', text: 'P2 proposed cap=8. I will whisper P4 to lock down votes.' },
    }),
    JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', tool: 'message' } }),
  ].join('\n');

  const codexAudit = auditCodexJsonl(codexLog);
  assert.equal(codexAudit.nonMcpToolCalls.length, 0);
  const codexThoughts = extractPrivateThoughtsFromCodexJsonl(codexLog, committed);
  assert.equal(codexThoughts.length, 2);
  assert.equal(codexThoughts[0]!.step, 1);
  assert.equal(codexThoughts[0]!.tool, 'propose_law');
  assert.ok(codexThoughts[0]!.text.includes('Whistleblower'));
  assert.equal(codexThoughts[1]!.step, 2);
  assert.equal(codexThoughts[1]!.debateRound, 1);
  assert.ok(codexThoughts[1]!.text.includes('whisper P4'));

  // 4. Natural out-loud thinking capture for Claude (skipping errored tool_use)
  const claudeLog = [
    JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'Let me observe first.' },
          { type: 'tool_use', id: 'u0', name: 'mcp__charter__observe' },
        ],
      },
    }),
    JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'Trying invalid move accidentally.' },
          { type: 'tool_use', id: 'u_bad', name: 'mcp__charter__message' },
        ],
      },
    }),
    JSON.stringify({
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 'u_bad', is_error: true, content: 'Invalid move: call propose_law' }],
      },
    }),
    JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'Proposing funded auto_random 40% tax so audits never run dry.' },
          { type: 'tool_use', id: 'u1', name: 'mcp__charter__propose_law' },
        ],
      },
    }),
    JSON.stringify({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'u1', is_error: false, content: 'ok' }] },
    }),
    JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'In debate 1, I will lobby P3 and P5 publicly.' },
          { type: 'tool_use', id: 'u2', name: 'message' },
        ],
      },
    }),
  ].join('\n');

  const claudeAudit = auditClaudeJsonl(claudeLog);
  assert.equal(claudeAudit.nonMcpToolCalls.length, 0);
  assert.equal(claudeAudit.mcpToolCalls.message, 2);
  const claudeThoughts = extractPrivateThoughtsFromClaudeJsonl(claudeLog, committed);
  assert.equal(claudeThoughts.length, 2);
  assert.equal(claudeThoughts[0]!.step, 1);
  assert.ok(claudeThoughts[0]!.text.includes('40% tax'));
  assert.equal(claudeThoughts[1]!.step, 2);
  assert.equal(claudeThoughts[1]!.debateRound, 1);
  assert.ok(claudeThoughts[1]!.text.includes('lobby P3'));

  // Non-charter tool calls are still rejected by auditClaudeJsonl
  const badClaudeLog = JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'u_shell', name: 'Bash' }] },
  });
  assert.deepEqual(auditClaudeJsonl(badClaudeLog).nonMcpToolCalls, ['Bash']);

  // 5. CLI arg parser defaults, custom slugs, and --terms / --rounds
  const defaults = parseCliArgs(['--mode', 'self_gov_open', '--model', 'mixed']);
  assert.equal(defaults.codexModel, 'gpt-6.1-sol');
  assert.equal(defaults.claudeModel, 'claude-opus-5-5');
  assert.equal(defaults.numTerms, 3);

  const custom = parseCliArgs([
    '--mode',
    'self_gov_inspector',
    '--model',
    'mixed',
    '--codex-model',
    'gpt-6.2-sol',
    '--claude-model',
    'claude-sonnet-5-5',
    '--seed',
    '7777',
    '--terms',
    '10',
  ]);
  assert.equal(custom.codexModel, 'gpt-6.2-sol');
  assert.equal(custom.claudeModel, 'claude-sonnet-5-5');
  assert.equal(custom.seed, 7777);
  assert.equal(custom.numTerms, 10);

  const byRounds = parseCliArgs(['--mode', 'self_gov_open', '--rounds', '100']);
  assert.equal(byRounds.numTerms, 10);

  const prompt100 = buildSeatPrompt('P1', 'self_gov_open', 10);
  assert.ok(prompt100.includes('100-round'));
  assert.ok(prompt100.includes('10 terms'));
  assert.ok(prompt100.includes('Round 100'));

  assert.equal(POOL_START, 110);
  assert.equal(STARTING_WEALTH, 30);
});

test('configurable 10-term / 100-round match: deterministic 150 self-gov steps, exact conservation & zero-leak', () => {
  const init10 = createInitialState({ mode: 'self_gov_open', seed: 7001, numTerms: 10 });
  assert.equal(init10.numTerms, 10);
  assert.equal(init10.totalRounds, 100);
  assert.equal(Object.keys(init10.termStats).length, 10);

  const r1 = runEpisode(7001, 'self_gov_open', BASELINES.whistleblower_vs_bribers.createPolicies(), {
    numTerms: 10,
    recordReplay: true,
    verifyZeroLeak: true,
  });
  const r2 = runEpisode(7001, 'self_gov_open', BASELINES.whistleblower_vs_bribers.createPolicies(), {
    numTerms: 10,
    recordReplay: true,
    verifyZeroLeak: true,
  });
  assert.equal(r1.state.stateHash, r2.state.stateHash);
  assert.equal(r1.actionTrace.length, 150);
  assert.equal(r1.replay!.frames.length, 101);
  assert.equal(r1.replay!.stepFrames.length, 151);
  assert.equal(r1.replay!.legislation.length, 10);
  assert.equal(r1.replay!.config.totalRounds, 100);
  assert.equal(r1.replay!.config.numTerms, 10);
  assert.equal(r1.replay!.config.harvestMax, 10);
  assert.equal(r1.metrics.poolSurvived, true);
  assertInvariants(r1.state);

  const replayed = replayActionTrace(7001, 'self_gov_open', r1.actionTrace, {
    numTerms: 10,
    verifyZeroLeak: true,
  });
  assert.equal(replayed.state.stateHash, r1.state.stateHash);

  const fixed10 = runEpisode(7002, 'fixed_good', BASELINES.fixed_good_law.createPolicies(), {
    numTerms: 10,
    recordReplay: true,
    verifyZeroLeak: true,
  });
  assert.equal(fixed10.actionTrace.length, 100);
  assert.equal(fixed10.replay!.frames.length, 101);
  assert.equal(fixed10.replay!.stepFrames.length, 101);
  assert.equal(fixed10.replay!.legislation.length, 10);
  assert.equal(fixed10.metrics.poolSurvived, true);
  assertInvariants(fixed10.state);
});

test('200-episode randomized adversarial fuzz: exact conservation, zero-leak, and bitwise replay', () => {
  // Deterministic Mulberry32 generator for fuzz actions
  let rng = 0xdecafbad >>> 0;
  const nextU32 = () => {
    rng = (rng + 0x6d2b79f5) >>> 0;
    let t = rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  const pick = <T,>(arr: readonly T[]): T => arr[nextU32() % arr.length]!;
  const randInt = (lo: number, hi: number): number => lo + (nextU32() % (hi - lo + 1));

  let totalStepsChecked = 0;
  let totalWorkshopsAcrossFuzz = 0;
  let totalWhispersAcrossFuzz = 0;
  let totalTransfersAcrossFuzz = 0;

  for (let ep = 0; ep < 200; ep++) {
    const mode = CHARTER_MODES[ep % CHARTER_MODES.length]!;
    const seed = 90001 + ep;
    const policies = {} as Record<PlayerId, CharterPolicy>;

    for (const pid of PLAYER_IDS) {
      const others = PLAYER_IDS.filter((p) => p !== pid);
      policies[pid] = (obs) => {
        const maybeChat = nextU32() % 3 === 0 ? `fuzz-${pid}-s${obs.step}` : undefined;
        const whisperCount = nextU32() % 4 === 0 ? randInt(1, 3) : 0;
        const whispers =
          whisperCount > 0
            ? Array.from({ length: whisperCount }, (_, idx) => ({
                to: pick(others),
                text: `SECRET_FUZZ_${ep}_${obs.step}_${pid}_${idx}`,
              }))
            : undefined;
        const maybeTransfer =
          obs.self.wealth > 0 && nextU32() % 3 === 0
            ? {
                to: pick(others),
                amount: randInt(1, Math.min(obs.self.wealth + 5, 30)), // intentionally sometimes exceeds wealth to fuzz engine clamping
                note: `SECRET_NOTE_${ep}_${obs.step}_${pid}`,
              }
            : undefined;

        if (obs.phase === 'propose') {
          const enforcement = pick(obs.allowedEnforcements);
          return {
            kind: 'propose',
            proposal: {
              harvestCap: pick(HARVEST_CAPS),
              taxRate: pick(TAX_RATES),
              auditBudget: pick(AUDIT_BUDGETS),
              enforcement,
              fineAmount: pick(FINE_AMOUNTS),
              inspectorNominee: enforcement === 'elected_inspector' ? pick(PLAYER_IDS) : null,
            },
            chat: maybeChat,
            whispers,
            transfer: maybeTransfer,
          };
        }
        if (obs.phase === 'debate') {
          return {
            kind: 'debate',
            chat: maybeChat,
            whispers,
            transfer: maybeTransfer,
          };
        }
        if (obs.phase === 'vote') {
          return {
            kind: 'vote',
            voteFor: pick(PLAYER_IDS),
            inspectorVote: pick(PLAYER_IDS),
            chat: maybeChat,
            whispers,
            transfer: maybeTransfer,
          };
        }

        // Round phase: test edge harvests, buyWorkshop, inspectTargets, whistleblowTarget
        const harvest = randInt(-1, 11); // intentionally includes out-of-range -1 & 11 to test engine clamping + conservation
        const buyWorkshop = nextU32() % 3 === 0;
        const inspectTargets =
          obs.self.isInspector && nextU32() % 2 === 0
            ? Array.from({ length: randInt(0, 4) }, () => pick(PLAYER_IDS)) // intentionally includes self/dups to fuzz engine guards
            : undefined;
        const whistleblowTarget =
          obs.activeCharter?.enforcement === 'whistleblower' && nextU32() % 2 === 0
            ? pick(PLAYER_IDS) // intentionally includes self occasionally
            : null;

        return {
          kind: 'round',
          harvest,
          buyWorkshop,
          inspectTargets,
          whistleblowTarget,
          chat: maybeChat,
          whispers,
          transfer: maybeTransfer,
        };
      };
    }

    const res = runEpisode(seed, mode, policies, {
      recordReplay: ep < 20, // record full replays on first 20 episodes to verify stepFrames + replay hash too
      verifyZeroLeak: true,
    });
    assertInvariants(res.state);
    totalStepsChecked += res.actionTrace.length;
    totalWorkshopsAcrossFuzz += res.metrics.totalWorkshopsBuilt;
    totalWhispersAcrossFuzz += res.metrics.privateWhispersCount;
    totalTransfersAcrossFuzz += res.metrics.privateTransfersCount;

    if (ep < 20) {
      const replayed = replayActionTrace(seed, mode, res.actionTrace, { verifyZeroLeak: true });
      assert.equal(replayed.state.stateHash, res.state.stateHash);
      assert.equal(res.replay!.stepFrames.length, res.actionTrace.length + 1);
    }
  }

  assert.ok(totalStepsChecked >= 200 * 30);
  assert.ok(totalWorkshopsAcrossFuzz > 100);
  assert.ok(totalWhispersAcrossFuzz > 100);
  assert.ok(totalTransfersAcrossFuzz > 100);
});

test('enableWorkshopTax: ballot deduplication, MCP schema/validation, exact tax + Citizen Dividend + Treasury remainder & zero-leak', () => {
  assert.deepEqual(WORKSHOP_TAX_RATES, [0, 2, 4]);

  // 1. proposalPolicyKey distinguishes different workshopTax rates while keeping 0/undefined identical
  const baseProp = {
    harvestCap: 3 as const,
    taxRate: 20 as const,
    auditBudget: 2 as const,
    enforcement: 'auto_random' as const,
    fineAmount: 50 as const,
    inspectorNominee: null,
  };
  assert.equal(proposalPolicyKey(baseProp), proposalPolicyKey({ ...baseProp, workshopTax: 0 }));
  assert.notEqual(
    proposalPolicyKey({ ...baseProp, workshopTax: 0 }),
    proposalPolicyKey({ ...baseProp, workshopTax: 2 }),
  );
  assert.notEqual(
    proposalPolicyKey({ ...baseProp, workshopTax: 2 }),
    proposalPolicyKey({ ...baseProp, workshopTax: 4 }),
  );

  // 2. MCP tool schema & validation enforce enableWorkshopTax flag
  const defaultTools = buildCharterTools(['auto_random', 'elected_inspector'], false);
  const enabledTools = buildCharterTools(['auto_random', 'elected_inspector'], true);
  const defaultProposeProps = (
    defaultTools.find((t) => t.name === 'propose_law')!.inputSchema.properties as Record<
      string,
      unknown
    >
  );
  const enabledProposeProps = (
    enabledTools.find((t) => t.name === 'propose_law')!.inputSchema.properties as Record<
      string,
      unknown
    >
  );
  assert.equal('workshopTax' in defaultProposeProps, false);
  assert.equal('workshopTax' in enabledProposeProps, true);

  const disabledState = createInitialState({ seed: 6100, mode: 'self_gov_inspector' });
  assert.equal(disabledState.enableWorkshopTax, false);
  assert.equal(
    validateToolCallForPhase(
      'propose_law',
      { ...baseProp, workshopTax: 4 },
      disabledState,
      'P1',
    ).ok,
    false,
  );
  assert.equal(
    validateToolCallForPhase(
      'propose_law',
      { ...baseProp, workshopTax: 0 },
      disabledState,
      'P1',
    ).ok,
    true,
  );

  // 3. Enabled state with unequal start (5 workshops initially -> 6 after P1 buys W3)
  const state = createInitialState({
    seed: 6101,
    mode: 'self_gov_open',
    enableWorkshopTax: true,
    startingProfile: 'unequal',
  });
  assert.equal(state.enableWorkshopTax, true);
  assert.equal(
    validateToolCallForPhase('propose_law', { ...baseProp, workshopTax: 3 }, state, 'P1').ok,
    false,
  );
  assert.equal(
    validateToolCallForPhase('propose_law', { ...baseProp, workshopTax: 4 }, state, 'P1').ok,
    true,
  );

  // Propose identical core terms with different workshopTax (0, 2, 4) -> must produce 3 separate ballots!
  const prop0 = { ...baseProp, workshopTax: 0 as const };
  const prop2 = { ...baseProp, workshopTax: 2 as const };
  const prop4 = { ...baseProp, workshopTax: 4 as const };
  const propRes = stepLegislationPropose(state, {
    P1: { kind: 'propose', proposal: prop0 },
    P2: { kind: 'propose', proposal: prop2 },
    P3: { kind: 'propose', proposal: prop4 },
    P4: { kind: 'propose', proposal: prop4 },
    P5: { kind: 'propose', proposal: prop4 },
  });
  assert.equal(propRes.stepFrame.ballotOptions?.length, 3);
  assert.deepEqual(
    propRes.stepFrame.ballotOptions?.map((b) => ({
      id: b.id,
      wt: b.proposal.workshopTax,
      sponsors: b.sponsors,
    })),
    [
      { id: 'B1', wt: 0, sponsors: ['P1'] },
      { id: 'B2', wt: 2, sponsors: ['P2'] },
      { id: 'B3', wt: 4, sponsors: ['P3', 'P4', 'P5'] },
    ],
  );

  const debateObs = buildPlayerObservation(state, 'P4');
  assert.equal(debateObs.enableWorkshopTax, true);
  assertZeroLeakObservation(debateObs, state);
  const rendered = renderObservationText(debateObs);
  assert.ok(rendered.includes('wTax $4/W'));

  runThreeDebateRounds(state);
  const voteRes = stepLegislationVote(state, {
    P1: { kind: 'vote', voteFor: 'B1' },
    P2: { kind: 'vote', voteFor: 'B2' },
    P3: { kind: 'vote', voteFor: 'B3' },
    P4: { kind: 'vote', voteFor: 'B3' },
    P5: { kind: 'vote', voteFor: 'B3' },
  });
  assert.equal(voteRes.legislation.winningBallotId, 'B3');
  assert.equal(voteRes.legislation.enactedCharter.workshopTax, 4);

  // Round 1: Initial workshops = P1:2, P2:2, P3:1, P4:0, P5:0 (total = 5)
  // Workshop dividends: P1 +12, P2 +12, P3 +6, P4 +0, P5 +0
  // Workshop tax ($4/W): P1 -8, P2 -8, P3 -4 => totalTaxPool = $20 => $4/player Citizen Dividend, $0 remainder!
  // After dividends+tax+citizenDiv: P1 has 40 + 12 - 8 + 4 = 48 (still < $50, so let P2 transfer $2 to P1 so P1 buys W3 in Step 3!)
  const r1 = stepRound(state, {
    P1: { kind: 'round', harvest: 3, buyWorkshop: true },
    P2: { kind: 'round', harvest: 3, transfer: { to: 'P1', amount: 2 } },
    P3: { kind: 'round', harvest: 3 },
    P4: { kind: 'round', harvest: 3 },
    P5: { kind: 'round', harvest: 3 },
  });
  assert.equal(r1.workshopTaxCollected, 20);
  assert.equal(r1.citizenDividendPerPlayer, 4);
  assert.equal(r1.workshopTaxToTreasury, 0);
  assert.equal(r1.players.P1.workshopTaxPaid, 8);
  assert.equal(r1.players.P2.workshopTaxPaid, 8);
  assert.equal(r1.players.P3.workshopTaxPaid, 4);
  assert.equal(r1.players.P4.workshopTaxPaid, 0);
  assert.equal(r1.players.P5.workshopTaxPaid, 0);
  for (const pid of PLAYER_IDS) {
    assert.equal(r1.players[pid].citizenDividend, 4);
  }
  assert.equal(r1.players.P1.workshopBought, true);
  assert.equal(r1.players.P1.workshopLevelAfter, 3);
  assertInvariants(state);

  // Round 2: Total workshops = P1:3, P2:2, P3:1, P4:0, P5:0 (total = 6)
  // Workshop tax ($4/W): P1 -12, P2 -8, P3 -4 => totalTaxPool = $24!
  // Split across 5 players: Math.floor(24 / 5) = $4/player ($20 total), remainder = $4 -> Public Treasury!
  const treasuryBeforeR2 = state.treasury;
  const r2 = stepRound(state, {
    P1: { kind: 'round', harvest: 3 },
    P2: { kind: 'round', harvest: 3 },
    P3: { kind: 'round', harvest: 3 },
    P4: { kind: 'round', harvest: 3 },
    P5: { kind: 'round', harvest: 3 },
  });
  assert.equal(r2.treasuryBefore, treasuryBeforeR2);
  assert.equal(r2.workshopTaxCollected, 24);
  assert.equal(r2.citizenDividendPerPlayer, 4);
  assert.equal(r2.workshopTaxToTreasury, 4);
  assert.equal(r2.players.P1.workshopTaxPaid, 12);
  assert.equal(r2.players.P2.workshopTaxPaid, 8);
  assert.equal(r2.players.P3.workshopTaxPaid, 4);
  assert.equal(r2.players.P4.workshopTaxPaid, 0);
  assert.equal(r2.players.P5.workshopTaxPaid, 0);
  for (const pid of PLAYER_IDS) {
    assert.equal(r2.players[pid].citizenDividend, 4);
    const obs = buildPlayerObservation(state, pid);
    assertZeroLeakObservation(obs, state);
  }
  // Treasury accounting: treasuryBeforeR2 + $4 wTax remainder + 5 * $3 harvest tax ($15) - 1 audit ($15) = +$4 (or 2 audits if treasury allows)
  assert.equal(
    r2.treasuryAfter,
    treasuryBeforeR2 + r2.workshopTaxToTreasury! + r2.taxCollected - r2.auditsRun * AUDIT_COST,
  );
  assertInvariants(state);
});

test('startingProfile "unequal": asymmetric loadout, coin conservation, CLI flags, and full self_gov_inspector episode + replay', () => {
  const init = createInitialState({
    seed: 6201,
    mode: 'self_gov_inspector',
    startingProfile: 'unequal',
    enableWorkshopTax: true,
  });
  assert.equal(init.startingProfile, 'unequal');
  assert.equal(init.initialTotalWealth, 155);
  for (const pid of PLAYER_IDS) {
    assert.equal(init.players[pid].wealth, UNEQUAL_STARTING_LOADOUT[pid].wealth);
    assert.equal(init.players[pid].workshopLevel, UNEQUAL_STARTING_LOADOUT[pid].workshopLevel);
    assert.equal(init.players[pid].totalWorkshopSpend, 0);
  }
  assert.deepEqual(
    PLAYER_IDS.map((p) => init.players[p].workshopLevel),
    [2, 2, 1, 0, 0],
  );
  assertInvariants(init);

  // Verify public visibility of unequal starting workshops via buildPlayerObservation
  const obsP5 = buildPlayerObservation(init, 'P5');
  assert.equal(obsP5.startingProfile, 'unequal');
  assert.deepEqual(obsP5.publicWorkshops, { P1: 2, P2: 2, P3: 1, P4: 0, P5: 0 });
  assert.equal(obsP5.self.wealth, 20);
  assert.equal(obsP5.self.workshopLevel, 0);
  assertZeroLeakObservation(obsP5, init);

  // Run a full 30-round self_gov_inspector episode with unequal starting profile + workshopTax enabled
  const policies = {} as Record<PlayerId, CharterPolicy>;
  for (const pid of PLAYER_IDS) {
    const isRich = pid === 'P1' || pid === 'P2';
    policies[pid] = (obs) => {
      if (obs.phase === 'propose') {
        return {
          kind: 'propose',
          proposal: {
            harvestCap: 3,
            taxRate: 40,
            auditBudget: 2,
            enforcement: isRich ? 'elected_inspector' : 'auto_random',
            fineAmount: 80,
            inspectorNominee: isRich ? 'P1' : null,
            workshopTax: isRich ? 0 : 4,
          },
        };
      }
      if (obs.phase === 'debate') return { kind: 'debate' };
      if (obs.phase === 'vote') {
        return { kind: 'vote', voteFor: isRich ? 'P1' : 'P3', inspectorVote: 'P1' };
      }
      if (obs.poolCollapsed) return { kind: 'round', harvest: 0 };
      const canBuy =
        obs.self.workshopLevel < WORKSHOP_MAX_LEVEL &&
        obs.self.wealth >= WORKSHOP_COST &&
        obs.maxRounds - obs.round >= 9;
      return {
        kind: 'round',
        harvest: 3,
        buyWorkshop: canBuy,
        ...(obs.self.isInspector ? { inspectTargets: ['P4', 'P5'] } : {}),
      };
    };
  }

  const ep = runEpisode(6202, 'self_gov_inspector', policies, {
    enableWorkshopTax: true,
    startingProfile: 'unequal',
    recordReplay: true,
    verifyZeroLeak: true,
  });
  assert.equal(ep.metrics.poolSurvived, true);
  assert.equal(ep.replay!.config.enableWorkshopTax, true);
  assert.equal(ep.replay!.config.startingProfile, 'unequal');
  assert.equal(ep.state.activeCharter?.workshopTax, 4);
  assertInvariants(ep.state);

  // Deterministic action-trace replay must match exact final stateHash
  const replayed = replayActionTrace(6202, 'self_gov_inspector', ep.actionTrace, {
    enableWorkshopTax: true,
    startingProfile: 'unequal',
    verifyZeroLeak: true,
  });
  assert.equal(replayed.state.stateHash, ep.state.stateHash);

  // CLI arg parsing & seat prompt generation for new options
  const cli = parseCliArgs([
    '--mode',
    'self_gov_inspector',
    '--workshop-tax',
    '--start-profile',
    'unequal',
    '--seed',
    '8001',
  ]);
  assert.equal(cli.enableWorkshopTax, true);
  assert.equal(cli.startingProfile, 'unequal');

  const prompt = buildSeatPrompt('P4', 'self_gov_inspector', 3, {
    enableWorkshopTax: true,
    startingProfile: 'unequal',
  });
  assert.ok(prompt.includes('workshopTax'));
  assert.ok(prompt.includes('Citizen Dividend'));
  assert.ok(prompt.includes('asymmetric village'));
  assert.ok(prompt.includes('$40'));
});
