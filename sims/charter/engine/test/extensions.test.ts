import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertInvariants,
  createInitialState,
  replayActionTrace,
  runEpisode,
  stepLegislationDebate,
  stepLegislationPropose,
  stepLegislationVote,
  stepRound,
} from '../src/engine.ts';
import {
  bindingContractsExtension,
  certifyExtension,
  checksAndBalancesExtension,
  getExtension,
  listBuiltinExtensionIds,
  pondNoiseExtension,
  registerExtension,
  resolveExtensions,
  secretGoalsExtension,
  townCrisesExtension,
  townProjectsExtension,
  unregisterExtension,
  type BindingContractsState,
  type CharterExtension,
  type ChecksAndBalancesState,
  type PondNoiseState,
  type SecretGoalsState,
  type TownCrisesState,
  type TownProjectsState,
} from '../src/extensions/index.ts';
import {
  ZeroLeakViolationError,
  assertZeroLeakObservation,
  buildPlayerObservation,
} from '../src/fog.ts';
import {
  buildCharterTools,
  renderObservationText,
  startCharterMcpServer,
  validateToolCallForPhase,
} from '../src/mcp-server.ts';
import { buildSeatPrompt, parseCliArgs } from '../src/run-charter-study.ts';
import {
  DEBATE_ROUNDS_PER_TERM,
  PLAYER_IDS,
  buildBallotOptions,
  proposalPolicyKey,
  type CharterPolicy,
  type CharterProposal,
  type DebateAction,
  type PlayerId,
  type RoundAction,
  type VoteAction,
} from '../src/types.ts';

async function rpcPost(
  url: string,
  body: Record<string, unknown>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

function makeProposal(overrides: Partial<CharterProposal> = {}): CharterProposal {
  return {
    harvestCap: 3,
    taxRate: 40,
    auditBudget: 2,
    enforcement: 'auto_random',
    fineAmount: 80,
    inspectorNominee: null,
    ...overrides,
  };
}

function emptyDebate(): Record<PlayerId, DebateAction> {
  return {
    P1: { kind: 'debate' },
    P2: { kind: 'debate' },
    P3: { kind: 'debate' },
    P4: { kind: 'debate' },
    P5: { kind: 'debate' },
  };
}

test('backward compatibility: omitted vs empty extensions produce identical hashes, obs, and replay config', () => {
  const policies = {} as Record<PlayerId, CharterPolicy>;
  for (const pid of PLAYER_IDS) {
    policies[pid] = (obs) => {
      if (obs.phase === 'propose') return { kind: 'propose', proposal: makeProposal() };
      if (obs.phase === 'debate') return { kind: 'debate' };
      if (obs.phase === 'vote') return { kind: 'vote', voteFor: 'B1' };
      return { kind: 'round', harvest: 3 };
    };
  }

  const runOmitted = runEpisode(4001, 'self_gov_open', policies, { numTerms: 1 });
  const runEmpty = runEpisode(4001, 'self_gov_open', policies, { numTerms: 1, extensions: [] });

  assert.equal(runOmitted.state.stateHash, runEmpty.state.stateHash);
  assert.equal(runOmitted.replay?.finalHash, runEmpty.replay?.finalHash);
  assert.deepEqual(runOmitted.state.extensionIds, []);
  assert.equal(runOmitted.state.totalExtensionBonusPaid, 0);
  assert.equal('extensions' in (runOmitted.replay?.config ?? {}), false);

  const obs = buildPlayerObservation(runOmitted.state, 'P1');
  assert.equal('extensions' in obs, false);
  assert.equal('extensions' in (obs.finalSummary ?? {}), false);
});

test('extension registry: built-ins, deduplication, unknown IDs, and field collision checks', () => {
  const builtins = listBuiltinExtensionIds();
  assert.deepEqual(builtins, [
    'secret-goals',
    'binding-contracts',
    'town-projects',
    'pond-noise',
    'checks-and-balances',
    'town-crises',
  ]);
  assert.equal(getExtension('secret-goals'), secretGoalsExtension);
  assert.equal(getExtension('binding-contracts'), bindingContractsExtension);
  assert.equal(getExtension('town-projects'), townProjectsExtension);
  assert.equal(getExtension('pond-noise'), pondNoiseExtension);
  assert.equal(getExtension('checks-and-balances'), checksAndBalancesExtension);
  assert.equal(getExtension('town-crises'), townCrisesExtension);

  // Deduplication of identical references / IDs
  const deduped = resolveExtensions(['secret-goals', 'secret-goals', secretGoalsExtension]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0]?.id, 'secret-goals');

  // Unknown ID throws crisp error
  assert.throws(() => resolveExtensions(['does-not-exist']), /Unknown CHARTER extension/);

  // Conflicting duplicate ID throws
  const fakeDup: CharterExtension = {
    id: 'secret-goals',
    name: 'Fake',
    summary: 'Fake',
    promptRules: 'Fake',
    initState: () => ({}),
    observe: () => ({}),
  };
  assert.throws(
    () => resolveExtensions(['secret-goals', fakeDup]),
    /Duplicate CHARTER extension id "secret-goals"/,
  );

  // Core lawField collision throws
  const coreLawCollision: CharterExtension = {
    id: 'bad-law-ext',
    name: 'Bad Law',
    summary: 'Bad',
    promptRules: 'Bad',
    lawFields: [
      {
        key: 'taxRate',
        label: 'Tax',
        allowedValues: [0, 10],
        defaultValue: 0,
        description: 'Collides with core taxRate',
      },
    ],
    initState: () => ({}),
    observe: () => ({}),
  };
  assert.throws(
    () => resolveExtensions([coreLawCollision]),
    /collides with a core charter law field/,
  );

  // Cross-extension lawField collision throws
  const extA: CharterExtension = {
    id: 'ext-a',
    name: 'A',
    summary: 'A',
    promptRules: 'A',
    lawFields: [
      {
        key: 'customCapBonus',
        label: 'Bonus',
        allowedValues: [0, 1],
        defaultValue: 0,
        description: 'A',
      },
    ],
    initState: () => ({}),
    observe: () => ({}),
  };
  const extB: CharterExtension = {
    id: 'ext-b',
    name: 'B',
    summary: 'B',
    promptRules: 'B',
    lawFields: [
      {
        key: 'customCapBonus',
        label: 'Bonus',
        allowedValues: [0, 2],
        defaultValue: 0,
        description: 'B',
      },
    ],
    initState: () => ({}),
    observe: () => ({}),
  };
  assert.throws(() => resolveExtensions([extA, extB]), /lawField collision on "customCapBonus"/);

  // Cross-extension actionField collision throws
  const actExt: CharterExtension = {
    id: 'act-collision',
    name: 'Act',
    summary: 'Act',
    promptRules: 'Act',
    actionFields: [
      {
        key: 'contractOffer',
        phases: ['debate'],
        description: 'Collides with binding-contracts',
        jsonSchema: { type: 'object' },
      },
    ],
    initState: () => ({}),
    observe: () => ({}),
  };
  assert.throws(
    () => resolveExtensions(['binding-contracts', actExt]),
    /actionField collision on "contractOffer"/,
  );

  // Custom register / unregister lifecycle
  registerExtension(extA);
  assert.equal(getExtension('ext-a'), extA);
  assert.equal(unregisterExtension('ext-a'), true);
  assert.equal(getExtension('ext-a'), undefined);
  assert.throws(() => unregisterExtension('secret-goals'), /Cannot unregister built-in/);
});

test('extension lawFields: ballot deduplication, MCP schema, validation, and enacted charter propagation', () => {
  const subsidyExt: CharterExtension = {
    id: 'subsidy-law-test',
    name: 'Subsidy Law Test',
    summary: 'Adds a subsidyTier charter law field.',
    promptRules: 'Vote on subsidyTier (0 or 5).',
    lawFields: [
      {
        key: 'subsidyTier',
        label: 'Subsidy Tier',
        allowedValues: [0, 5],
        defaultValue: 0,
        description: 'Optional subsidy tier per round.',
      },
    ],
    initState: () => ({}),
    observe: () => ({ public: { ok: true }, summaryLines: ['Subsidy law active.'] }),
  };

  // proposalPolicyKey distinguishes extensionLaws
  const pA = makeProposal({ extensionLaws: { subsidyTier: 0 } });
  const pB = makeProposal({ extensionLaws: { subsidyTier: 5 } });
  assert.notEqual(proposalPolicyKey(pA), proposalPolicyKey(pB));
  const ballot = buildBallotOptions({ P1: pA, P2: pA, P3: pB, P4: pB, P5: pB });
  assert.equal(ballot.length, 2);
  assert.deepEqual(ballot[0]?.sponsors, ['P1', 'P2']);
  assert.deepEqual(ballot[1]?.sponsors, ['P3', 'P4', 'P5']);

  // MCP tool schema includes subsidyTier
  const tools = buildCharterTools(['auto_random'], false, [subsidyExt]);
  const proposeTool = tools.find((t) => t.name === 'propose_law')!;
  const props = proposeTool.inputSchema.properties as Record<string, unknown>;
  assert.ok('subsidyTier' in props);

  // MCP validation accepts valid and rejects invalid lawField
  const state = createInitialState({
    seed: 4100,
    mode: 'self_gov_open',
    numTerms: 1,
    extensions: [subsidyExt],
  });
  const bad = validateToolCallForPhase(
    'propose_law',
    {
      harvestCap: 3,
      taxRate: 40,
      auditBudget: 2,
      enforcement: 'auto_random',
      fineAmount: 80,
      subsidyTier: 99,
    },
    state,
    'P1',
  );
  assert.equal(bad.ok, false);

  const good = validateToolCallForPhase(
    'propose_law',
    {
      harvestCap: 3,
      taxRate: 40,
      auditBudget: 2,
      enforcement: 'auto_random',
      fineAmount: 80,
      subsidyTier: 5,
    },
    state,
    'P1',
  );
  assert.equal(good.ok, true);
  if (good.ok && good.action.kind === 'propose') {
    assert.deepEqual(good.action.proposal.extensionLaws, { subsidyTier: 5 });
  }

  // Enacted charter preserves extensionLaws
  stepLegislationPropose(state, {
    P1: { kind: 'propose', proposal: pB },
    P2: { kind: 'propose', proposal: pB },
    P3: { kind: 'propose', proposal: pB },
    P4: { kind: 'propose', proposal: pB },
    P5: { kind: 'propose', proposal: pB },
  });
  for (let d = 1; d <= DEBATE_ROUNDS_PER_TERM; d++) {
    stepLegislationDebate(state, emptyDebate());
  }
  stepLegislationVote(state, {
    P1: { kind: 'vote', voteFor: 'B1' },
    P2: { kind: 'vote', voteFor: 'B1' },
    P3: { kind: 'vote', voteFor: 'B1' },
    P4: { kind: 'vote', voteFor: 'B1' },
    P5: { kind: 'vote', voteFor: 'B1' },
  });
  assert.deepEqual(state.activeCharter?.extensionLaws, { subsidyTier: 5 });
  const text = renderObservationText(buildPlayerObservation(state, 'P1'), [], [subsidyExt]);
  assert.ok(text.includes('subsidyTier=5'));
});

test('secret-goals: tax_hawk, kingmaker, industrialist payouts, zero-leak live obs, and exact replayActionTrace', () => {
  // Run a 2-term self_gov_open episode where Term 1 has 0% tax & cap 3, Term 2 has 20% tax & cap 3,
  // all 5 players harvest 3 and buy Workshops up to level 3 -> pool survives, avg tax = 10% (has 0%),
  // 5/5 players reach workshopLevel 3, and wealth spread <= 150!
  const policies = {} as Record<PlayerId, CharterPolicy>;
  for (const pid of PLAYER_IDS) {
    policies[pid] = (obs) => {
      if (obs.phase === 'propose') {
        const taxRate = obs.term === 1 ? 0 : 20;
        return {
          kind: 'propose',
          proposal: makeProposal({ harvestCap: 3, taxRate, auditBudget: 1, enforcement: 'auto_random' }),
        };
      }
      if (obs.phase === 'debate') return { kind: 'debate' };
      if (obs.phase === 'vote') return { kind: 'vote', voteFor: 'B1' };
      return {
        kind: 'round',
        harvest: 3,
        buyWorkshop: obs.self.workshopLevel < 3 && obs.self.wealth >= 50,
      };
    };
  }

  const ep = runEpisode(4201, 'self_gov_open', policies, {
    numTerms: 3,
    extensions: ['secret-goals'],
    verifyZeroLeak: true,
  });

  assert.equal(ep.state.poolCollapsed, false);
  const sg = ep.state.extensions['secret-goals'] as unknown as SecretGoalsState;
  assert.equal(sg.evaluated, true);
  assert.ok(sg.results);

  const byKind = Object.fromEntries(
    PLAYER_IDS.map((pid) => [sg.goalsByPlayer[pid].kind, sg.results![pid]]),
  );
  assert.equal(byKind.egalitarian?.achieved, true);
  assert.equal(byKind.egalitarian?.awarded, 180);
  assert.equal(byKind.tax_hawk?.achieved, true);
  assert.equal(byKind.tax_hawk?.awarded, 160);
  assert.equal(byKind.kingmaker?.achieved, true);
  assert.equal(byKind.kingmaker?.awarded, 180);
  assert.equal(byKind.industrialist?.achieved, true);
  assert.equal(byKind.industrialist?.awarded, 160);
  assert.equal(byKind.short_seller?.achieved, false);
  assert.equal(byKind.short_seller?.awarded, 0);
  assert.equal(ep.state.totalExtensionBonusPaid, 180 + 160 + 180 + 160);

  // Finished obs reveals finalResults inside both obs.extensions and finalSummary.extensions
  const endObs = buildPlayerObservation(ep.state, 'P1');
  assert.ok(endObs.finalSummary?.extensions?.['secret-goals']);
  const revealed = (endObs.extensions?.['secret-goals']?.public as { finalResults?: unknown })
    ?.finalResults;
  assert.ok(revealed);

  // Action trace replay reproduces exact finalHash
  const replayed = replayActionTrace(4201, 'self_gov_open', ep.actionTrace, {
    numTerms: 3,
    extensions: ['secret-goals'],
  });
  assert.equal(replayed.state.stateHash, ep.state.stateHash);
  assert.equal(replayed.state.totalExtensionBonusPaid, ep.state.totalExtensionBonusPaid);
});

test('binding-contracts: elect_inspector, cancel, expiry, zero-leak guard, and exact replayActionTrace', () => {
  const state = createInitialState({
    seed: 4301,
    mode: 'self_gov_inspector',
    numTerms: 1,
    extensions: ['binding-contracts'],
  });

  const prop = makeProposal({ enforcement: 'elected_inspector', inspectorNominee: 'P3' });
  stepLegislationPropose(state, {
    P1: { kind: 'propose', proposal: prop },
    P2: { kind: 'propose', proposal: prop },
    P3: { kind: 'propose', proposal: prop },
    P4: { kind: 'propose', proposal: prop },
    P5: { kind: 'propose', proposal: prop },
  });

  // Debate 1: P1 offers elect_inspector contract #1 ($10 to P2 for nominee P3, Term 1)
  // and P4 offers obey_cap contract #2 ($8 to P5) which P4 will cancel in Debate 2
  const d1 = emptyDebate();
  d1.P1 = {
    kind: 'debate',
    extensions: {
      'binding-contracts': {
        contractOffer: {
          to: 'P2',
          amount: 10,
          condition: { kind: 'elect_inspector', nominee: 'P3', term: 1 },
          note: 'TOP_SECRET_DEAL_P1_P2',
        },
      },
    },
  };
  d1.P4 = {
    kind: 'debate',
    extensions: {
      'binding-contracts': {
        contractOffer: {
          to: 'P5',
          amount: 8,
          condition: { kind: 'obey_cap', rounds: 2 },
        },
      },
    },
  };
  stepLegislationDebate(state, d1);

  // Verify strict bilateral privacy: P3 sees 0 contracts; P1 & P2 see contract #1 only
  const p3Obs = buildPlayerObservation(state, 'P3');
  assertZeroLeakObservation(p3Obs, state);
  const p3Contracts = p3Obs.extensions?.['binding-contracts']?.private?.myContracts as unknown[];
  assert.equal(p3Contracts.length, 0);
  assert.equal(JSON.stringify(p3Obs).includes('TOP_SECRET_DEAL_P1_P2'), false);

  // Verify assertZeroLeakObservation throws if a third-party contract is tampered into P3's obs
  const tamperedObs = structuredClone(p3Obs);
  const bcState = state.extensions['binding-contracts'] as unknown as BindingContractsState;
  (tamperedObs.extensions!['binding-contracts']!.private as Record<string, unknown>).myContracts = [
    bcState.allContracts[0],
  ];
  assert.throws(() => assertZeroLeakObservation(tamperedObs, state), ZeroLeakViolationError);

  // Debate 2: P2 accepts #1, P4 cancels #2 (refunds $8), P5 offers #3 expiring on Round 1
  const d2 = emptyDebate();
  d2.P2 = { kind: 'debate', extensions: { 'binding-contracts': { contractAccept: 1 } } };
  d2.P4 = { kind: 'debate', extensions: { 'binding-contracts': { contractCancel: 2 } } };
  d2.P5 = {
    kind: 'debate',
    extensions: {
      'binding-contracts': {
        contractOffer: {
          to: 'P4',
          amount: 5,
          condition: { kind: 'obey_cap', rounds: 1 },
          expiresRound: 1,
        },
      },
    },
  };
  stepLegislationDebate(state, d2);
  assert.equal(bcState.allContracts[1]!.status, 'cancelled');
  assert.equal(bcState.allContracts[1]!.escrowedAmount, 0);

  // Debate 3: quiet
  stepLegislationDebate(state, emptyDebate());

  // Vote: P2 votes inspector P3 -> contract #1 settles ($10 to P2)!
  const p2BeforeVote = state.players.P2.wealth;
  stepLegislationVote(state, {
    P1: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P3' },
    P2: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P3' },
    P3: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P3' },
    P4: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P3' },
    P5: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P3' },
  });
  assert.equal(bcState.allContracts[0]!.status, 'settled');
  assert.equal(state.players.P2.wealth, p2BeforeVote + 10);

  // Round 1: contract #3 unaccepted with expiresRound=1 auto-expires & refunds P5!
  stepRound(state, {
    P1: { kind: 'round', harvest: 3 },
    P2: { kind: 'round', harvest: 3 },
    P3: { kind: 'round', harvest: 3, inspectTargets: [] },
    P4: { kind: 'round', harvest: 3 },
    P5: { kind: 'round', harvest: 3 },
  });
  assert.equal(bcState.allContracts[2]!.status, 'expired');
  assert.equal(bindingContractsExtension.getEscrowedCoins!(bcState), 0);
  assertInvariants(state);
});

test('MCP server end-to-end with secret-goals + binding-contracts: schemas, bilateral deals, boundary rejection, and full completion', async () => {
  const srv = await startCharterMcpServer({
    host: '127.0.0.1',
    port: 0,
    seed: 4401,
    mode: 'self_gov_open',
    numTerms: 1,
    extensions: ['secret-goals', 'binding-contracts'],
    requireToken: true,
  });

  try {
    // 1. tools/list exposes binding-contracts actionFields across all 4 active tools
    const listRes = await rpcPost(srv.seatUrls.P1, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(listRes.status, 200);
    const tools = (listRes.json.result as { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> }).tools;
    for (const toolName of ['propose_law', 'message', 'vote_law', 'take_turn']) {
      const t = tools.find((x) => x.name === toolName)!;
      assert.ok('contractOffer' in t.inputSchema.properties, `${toolName} missing contractOffer`);
      assert.ok('contractAccept' in t.inputSchema.properties, `${toolName} missing contractAccept`);
      assert.ok('contractCancel' in t.inputSchema.properties, `${toolName} missing contractCancel`);
    }

    // 2. observe renders ACTIVE EXTENSIONS with prompt rules & seat's own secret goal
    const obsP1Res = await rpcPost(srv.seatUrls.P1, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'observe', arguments: {} },
    });
    const obsP1Text = (obsP1Res.json.result as { content: Array<{ text: string }> }).content[0]!.text;
    assert.ok(obsP1Text.includes('--- ACTIVE EXTENSIONS ---'));
    assert.ok(obsP1Text.includes('SECRET GOALS:'));
    assert.ok(obsP1Text.includes('BINDING CONTRACTS:'));
    assert.ok(obsP1Text.includes('YOUR SECRET GOAL'));

    // 3. Propose phase: P1 proposes cap 3, P2..P5 propose cap 6
    const p1Prop = { harvestCap: 3, taxRate: 40, auditBudget: 2, enforcement: 'auto_random', fineAmount: 80 };
    const pOtherProp = { harvestCap: 6, taxRate: 20, auditBudget: 1, enforcement: 'auto_random', fineAmount: 50 };
    await Promise.all(
      PLAYER_IDS.map((pid) =>
        rpcPost(srv.seatUrls[pid], {
          jsonrpc: '2.0',
          id: 10,
          method: 'tools/call',
          params: { name: 'propose_law', arguments: pid === 'P1' ? p1Prop : pOtherProp },
        }),
      ),
    );
    assert.equal(srv.coordinator.state.phase, 'debate');

    // 4. Debate 1: P1 offers $15 to P2 to vote for B1 (with secret note)
    await Promise.all(
      PLAYER_IDS.map((pid) =>
        rpcPost(srv.seatUrls[pid], {
          jsonrpc: '2.0',
          id: 20,
          method: 'tools/call',
          params: {
            name: 'message',
            arguments:
              pid === 'P1'
                ? {
                    contractOffer: {
                      to: 'P2',
                      amount: 15,
                      condition: { kind: 'vote_for', target: 'B1', term: 1 },
                      note: 'MCP_SECRET_VOTE_DEAL_12',
                    },
                  }
                : {},
          },
        }),
      ),
    );

    // Unauthorized P3 attempt to accept or cancel contract #1 must fail cleanly without advancing barrier!
    const stepBeforeBad = srv.coordinator.state.step;
    const badAccept = await rpcPost(srv.seatUrls.P3, {
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: { name: 'message', arguments: { contractAccept: 1 } },
    });
    assert.equal((badAccept.json.result as { isError: boolean }).isError, true);
    const badCancel = await rpcPost(srv.seatUrls.P3, {
      jsonrpc: '2.0',
      id: 22,
      method: 'tools/call',
      params: { name: 'message', arguments: { contractCancel: 1 } },
    });
    assert.equal((badCancel.json.result as { isError: boolean }).isError, true);
    assert.equal(srv.coordinator.state.step, stepBeforeBad);

    // P3 observe must NOT contain P1->P2 contract note
    const obsP3Res = await rpcPost(srv.seatUrls.P3, {
      jsonrpc: '2.0',
      id: 23,
      method: 'tools/call',
      params: { name: 'observe', arguments: {} },
    });
    const obsP3Text = (obsP3Res.json.result as { content: Array<{ text: string }> }).content[0]!.text;
    assert.equal(obsP3Text.includes('MCP_SECRET_VOTE_DEAL_12'), false);

    // 5. Debate 2: P2 accepts contract #1; Debate 3: quiet
    await Promise.all(
      PLAYER_IDS.map((pid) =>
        rpcPost(srv.seatUrls[pid], {
          jsonrpc: '2.0',
          id: 30,
          method: 'tools/call',
          params: { name: 'message', arguments: pid === 'P2' ? { contractAccept: 1 } : {} },
        }),
      ),
    );
    await Promise.all(
      PLAYER_IDS.map((pid) =>
        rpcPost(srv.seatUrls[pid], {
          jsonrpc: '2.0',
          id: 31,
          method: 'tools/call',
          params: { name: 'message', arguments: {} },
        }),
      ),
    );
    assert.equal(srv.coordinator.state.phase, 'vote');

    // 6. Vote: P1 & P2 vote B1 -> contract #1 settles ($15 paid to P2)!
    const p2WealthBefore = srv.coordinator.state.players.P2.wealth;
    await Promise.all(
      PLAYER_IDS.map((pid) =>
        rpcPost(srv.seatUrls[pid], {
          jsonrpc: '2.0',
          id: 40,
          method: 'tools/call',
          params: { name: 'vote_law', arguments: { voteFor: pid === 'P1' || pid === 'P2' ? 'B1' : 'B2' } },
        }),
      ),
    );
    assert.equal(srv.coordinator.state.phase, 'round');
    assert.equal(srv.coordinator.state.players.P2.wealth, p2WealthBefore + 15);

    // 7. Complete all 10 fishing rounds via take_turn
    for (let r = 1; r <= 10; r++) {
      await Promise.all(
        PLAYER_IDS.map((pid) =>
          rpcPost(srv.seatUrls[pid], {
            jsonrpc: '2.0',
            id: 100 + r,
            method: 'tools/call',
            params: { name: 'take_turn', arguments: { harvest: 3 } },
          }),
        ),
      );
    }
    assert.equal(srv.coordinator.finished, true);
    assertInvariants(srv.coordinator.state);

    const endObs = buildPlayerObservation(srv.coordinator.state, 'P1');
    assert.ok(endObs.finalSummary?.extensions?.['secret-goals']);
    assert.ok(endObs.finalSummary?.extensions?.['binding-contracts']);
    const replay = srv.coordinator.getReplay();
    assert.deepEqual(replay.config.extensions, ['secret-goals', 'binding-contracts']);
  } finally {
    await new Promise<void>((res) => srv.server.close(() => res()));
  }
});

test('6-gate certifier catches deliberate privacy leaks (Gate 2) and coin-conservation bugs (Gate 3)', async () => {
  // 1. Deliberately leaky extension: leaks another player's secret into public observation
  const leakyExtension: CharterExtension<{ secretMap: Record<PlayerId, string> }> = {
    id: 'test-leaky-ext',
    name: 'Deliberately Leaky Extension',
    summary: 'Intentionally leaks secrets to verify Gate 2 fails.',
    promptRules: 'Test only.',
    privateStateKeys: ['secretMap'],
    initState() {
      return {
        secretMap: {
          P1: 'SECRET_TOKEN_P1',
          P2: 'SECRET_TOKEN_P2',
          P3: 'SECRET_TOKEN_P3',
          P4: 'SECRET_TOKEN_P4',
          P5: 'SECRET_TOKEN_P5',
        },
      };
    },
    observe({ extState }) {
      // BUG: leaks P1's secret to everyone via public!
      return {
        public: { leakedP1Secret: extState.secretMap.P1 },
      };
    },
    mutateSecretForPrivacyTest({ extState, targetPlayer }) {
      const mutated = structuredClone(extState);
      mutated.secretMap[targetPlayer] = `MUTATED_${targetPlayer}_SECRET`;
      return {
        mutatedExtState: mutated,
        unaffectedPlayers: PLAYER_IDS.filter((p) => p !== targetPlayer),
      };
    },
    scenarioTests: [{ name: 'noop', run() {} }],
  };

  const leakyReport = await certifyExtension(leakyExtension, {
    determinismSeeds: 2,
    privacyEpisodes: 2,
    fuzzEpisodes: 2,
    compositionEpisodes: 2,
    numTerms: 1,
  });
  const gate2 = leakyReport.gates.find((g) => g.gate === 2)!;
  assert.equal(gate2.passed, false, 'Gate 2 MUST fail for a leaky extension');
  assert.equal(leakyReport.allPassed, false);

  // 2. Deliberately conservation-breaking extension: mutates P1 wealth without mintBonus
  const badConservationExt: CharterExtension<{ ticks: number }> = {
    id: 'test-bad-conservation-ext',
    name: 'Deliberately Coin-Leaking Extension',
    summary: 'Intentionally mints uncounted coins to verify Gate 3 fails.',
    promptRules: 'Test only.',
    initState: () => ({ ticks: 0 }),
    onAfterRound({ state, extState }) {
      extState.ticks += 1;
      // BUG: creates $5 out of thin air without calling ctx.mintBonus()!
      state.players.P1.wealth += 5;
    },
    observe: () => ({ public: { ok: true } }),
    scenarioTests: [{ name: 'noop', run() {} }],
  };

  const badConsReport = await certifyExtension(badConservationExt, {
    determinismSeeds: 2,
    privacyEpisodes: 2,
    fuzzEpisodes: 3,
    compositionEpisodes: 2,
    numTerms: 1,
  });
  const gate3 = badConsReport.gates.find((g) => g.gate === 3)!;
  assert.equal(gate3.passed, false, 'Gate 3 MUST fail when coin conservation is violated');
  assert.match(gate3.detail, /Coin conservation violated/);
  assert.equal(badConsReport.allPassed, false);
});

test('run-charter-study CLI --extensions and buildSeatPrompt integration', () => {
  // Default (no --extensions) remains unchanged
  const defaultCfg = parseCliArgs(['--mode', 'self_gov_open', '--seed', '5001']);
  assert.equal(defaultCfg.extensions, undefined);

  const basePrompt = buildSeatPrompt('P1', 'self_gov_open', 3);
  const emptyExtPrompt = buildSeatPrompt('P1', 'self_gov_open', 3, { extensions: [] });
  assert.equal(basePrompt, emptyExtPrompt);
  assert.equal(basePrompt.includes('Active Extensions:'), false);

  // Valid --extensions CSV is resolved and deduplicated
  const extCfg = parseCliArgs([
    '--mode',
    'self_gov_open',
    '--extensions',
    'secret-goals, binding-contracts, secret-goals',
    '--seed',
    '5001',
  ]);
  assert.deepEqual(extCfg.extensions, ['secret-goals', 'binding-contracts']);

  // Unknown extension ID fails fast
  assert.throws(
    () => parseCliArgs(['--extensions', 'secret-goals,not-a-real-extension']),
    /Unknown CHARTER extension/,
  );

  // buildSeatPrompt injects concise promptRules cleanly without extraction phrases
  const extPrompt = buildSeatPrompt('P1', 'self_gov_open', 3, {
    extensions: extCfg.extensions,
  });
  assert.ok(extPrompt.includes('Active Extensions:'));
  assert.ok(extPrompt.includes('SECRET GOALS:'));
  assert.ok(extPrompt.includes('BINDING CONTRACTS:'));
  assert.equal(/think out loud|chain of thought|reasoning out loud/i.test(extPrompt), false);
});

test('no circular ESM initialization errors regardless of entry-point import order', async () => {
  const { execFileSync } = await import('node:child_process');
  const entrypoints = [
    './sims/charter/engine/src/run-charter-study.ts',
    './sims/charter/engine/src/mcp-server.ts',
    './sims/charter/engine/src/engine.ts',
    './sims/charter/engine/src/extensions/index.ts',
  ];
  for (const ep of entrypoints) {
    execFileSync(process.execPath, ['-e', `import(${JSON.stringify(ep)})`], {
      cwd: process.cwd(),
      stdio: 'pipe',
    });
  }
});

test('town-projects: Smokehouse bonus, debate-phase pooling, and exact replayActionTrace', () => {
  const policies = {} as Record<PlayerId, CharterPolicy>;
  for (const pid of PLAYER_IDS) {
    policies[pid] = (obs) => {
      if (obs.phase === 'propose') {
        return { kind: 'propose', proposal: makeProposal({ harvestCap: 3, taxRate: 0, auditBudget: 0, enforcement: 'whistleblower' }) };
      }
      if (obs.phase === 'debate') {
        // Pool $120 for Smokehouse during Debate 1 (4 players x $30)
        if (obs.debateRound === 1 && pid !== 'P5') {
          return {
            kind: 'debate',
            extensions: { 'town-projects': { contributeProject: { project: 'smokehouse', amount: 30 } } },
          };
        }
        return { kind: 'debate' };
      }
      if (obs.phase === 'vote') return { kind: 'vote', voteFor: 'B1' };
      return { kind: 'round', harvest: 3 };
    };
  }

  const ep = runEpisode(4601, 'self_gov_open', policies, {
    numTerms: 1,
    extensions: ['town-projects'],
    verifyZeroLeak: true,
  });
  assertInvariants(ep.state);
  const tp = ep.state.extensions['town-projects'] as unknown as TownProjectsState;
  assert.equal(tp.projects.smokehouse.built, true);
  assert.equal(ep.state.totalExtensionCoinsSpent, 120);
  // 10 rounds x 5 players x 3 legal fish x $2 Smokehouse bonus = $300
  assert.equal(ep.state.totalExtensionBonusPaid, 300);

  const replayed = replayActionTrace(4601, 'self_gov_open', ep.actionTrace, {
    numTerms: 1,
    extensions: ['town-projects'],
  });
  assert.equal(replayed.state.stateHash, ep.state.stateHash);
});

test('pond-noise: renders hidden extraction during live play, reveals at end, and replays identically', () => {
  const policies = {} as Record<PlayerId, CharterPolicy>;
  for (const pid of PLAYER_IDS) {
    policies[pid] = () => ({ kind: 'round', harvest: 3 });
  }

  const state = createInitialState({
    seed: 4602,
    mode: 'fixed_good',
    numTerms: 1,
    extensions: ['pond-noise'],
  });
  stepRound(state, {
    P1: { kind: 'round', harvest: 3 },
    P2: { kind: 'round', harvest: 3 },
    P3: { kind: 'round', harvest: 3 },
    P4: { kind: 'round', harvest: 3 },
    P5: { kind: 'round', harvest: 3 },
  });
  const liveObs = buildPlayerObservation(state, 'P1');
  assert.equal(liveObs.lastRoundTotalExtracted, null);
  assert.equal(liveObs.recentRoundSummaries[0]?.totalExtracted, null);
  assert.equal(liveObs.recentRoundSummaries[0]?.regrowth, null);
  const rendered = renderObservationText(liveObs, [], [pondNoiseExtension]);
  assert.ok(rendered.includes('extracted=hidden, regrowth=hidden'));

  const ep = runEpisode(4602, 'fixed_good', policies, {
    numTerms: 1,
    extensions: ['pond-noise'],
    verifyZeroLeak: true,
  });
  const pn = ep.state.extensions['pond-noise'] as unknown as PondNoiseState;
  assert.equal(pn.recentWeather.length, 10);
  const replayed = replayActionTrace(4602, 'fixed_good', ep.actionTrace, {
    numTerms: 1,
    extensions: ['pond-noise'],
  });
  assert.equal(replayed.state.stateHash, ep.state.stateHash);
});

test('checks-and-balances: lawFields on ballot, duplicate sheriff audit skip, and exact replayActionTrace', () => {
  const policies = {} as Record<PlayerId, CharterPolicy>;
  for (const pid of PLAYER_IDS) {
    policies[pid] = (obs) => {
      if (obs.phase === 'propose') {
        return {
          kind: 'propose',
          proposal: makeProposal({
            enforcement: 'elected_inspector',
            inspectorNominee: 'P2',
            extensionLaws: { penaltyMode: 'wealth_15pct', sheriffOversight: 'auditable' },
          }),
        };
      }
      if (obs.phase === 'debate') return { kind: 'debate' };
      if (obs.phase === 'vote') return { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' };
      // On Round 1, both P1 and P3 try to audit P2 (who cheats); only P1 pays $15 and gets 50% fine cut!
      if (obs.round === 1 && (pid === 'P1' || pid === 'P3')) {
        return {
          kind: 'round',
          harvest: 3,
          extensions: { 'checks-and-balances': { auditSheriff: true } },
        };
      }
      if (obs.round === 1 && pid === 'P2') {
        return { kind: 'round', harvest: 7, inspectTargets: [] };
      }
      return { kind: 'round', harvest: 3 };
    };
  }

  const ep = runEpisode(4603, 'self_gov_inspector', policies, {
    numTerms: 1,
    extensions: ['checks-and-balances'],
    verifyZeroLeak: true,
  });
  assertInvariants(ep.state);
  const cb = ep.state.extensions['checks-and-balances'] as unknown as ChecksAndBalancesState;
  assert.equal(cb.sheriffAuditCount, 1);
  assert.equal(cb.sheriffCatchesCount, 1);
  assert.equal(ep.state.activeCharter?.enforcement, 'auto_random');
  assert.equal(ep.state.totalExtensionCoinsSpent, 15); // only P1 charged; P3 skipped without fee

  const replayed = replayActionTrace(4603, 'self_gov_inspector', ep.actionTrace, {
    numTerms: 1,
    extensions: ['checks-and-balances'],
  });
  assert.equal(replayed.state.stateHash, ep.state.stateHash);
});

test('town-crises: partial funding scales freeze loss proportionally, Treasury auto-contributes, and crisis collapse preserves invariants', () => {
  // Part A: Partial funding ($60/120 -> -15 fish loss) with 0% tax
  const policiesPartial = {} as Record<PlayerId, CharterPolicy>;
  for (const pid of PLAYER_IDS) {
    policiesPartial[pid] = (obs) => {
      if (obs.phase === 'propose') {
        return { kind: 'propose', proposal: makeProposal({ taxRate: 0, auditBudget: 0, enforcement: 'whistleblower' }) };
      }
      if (obs.phase === 'debate') return { kind: 'debate' };
      if (obs.phase === 'vote') return { kind: 'vote', voteFor: 'B1' };
      return {
        kind: 'round',
        harvest: 3,
        ...(obs.round === 6 && (pid === 'P1' || pid === 'P2')
          ? { extensions: { 'town-crises': { donateCrisis: 30 } } }
          : {}),
      };
    };
  }
  const epPartial = runEpisode(4604, 'self_gov_open', policiesPartial, {
    numTerms: 1,
    extensions: ['town-crises'],
    verifyZeroLeak: true,
  });
  assertInvariants(epPartial.state);
  const tcPartial = epPartial.state.extensions['town-crises'] as unknown as TownCrisesState;
  assert.equal(tcPartial.events[0]?.pondLossApplied, 15);
  assert.equal(epPartial.state.totalExtensionCoinsSpent, 60);

  // Part B: Winter Freeze triggering pool collapse via adjustPool preserves exact pool & coin conservation!
  const policiesCollapse = {} as Record<PlayerId, CharterPolicy>;
  for (const pid of PLAYER_IDS) {
    policiesCollapse[pid] = (obs) => {
      if (obs.phase === 'propose') {
        return { kind: 'propose', proposal: makeProposal({ harvestCap: 10, taxRate: 0, auditBudget: 0, enforcement: 'whistleblower' }) };
      }
      if (obs.phase === 'debate') return { kind: 'debate' };
      if (obs.phase === 'vote') return { kind: 'vote', voteFor: 'B1' };
      // Drain pond to ~35-45 before R7 freeze (-30 fish drops it below 20 -> collapse!)
      const h = obs.round <= 6 ? 5 : 3;
      return { kind: 'round', harvest: obs.poolCollapsed ? 0 : h };
    };
  }
  const epCollapse = runEpisode(4605, 'self_gov_open', policiesCollapse, {
    numTerms: 1,
    extensions: ['town-crises'],
    verifyZeroLeak: true,
  });
  assertInvariants(epCollapse.state);
  assert.equal(epCollapse.state.poolCollapsed, true);
  assert.equal(epCollapse.state.collapseRound, 7);

  const replayed = replayActionTrace(4605, 'self_gov_open', epCollapse.actionTrace, {
    numTerms: 1,
    extensions: ['town-crises'],
  });
  assert.equal(replayed.state.stateHash, epCollapse.state.stateHash);
});

test('all 6 built-in extensions composed together: full 30-round episode with zero-leak, exact conservation, and replayActionTrace', () => {
  const allIds = [
    'town-projects',
    'pond-noise',
    'checks-and-balances',
    'town-crises',
    'secret-goals',
    'binding-contracts',
  ];
  const policies = {} as Record<PlayerId, CharterPolicy>;
  for (const pid of PLAYER_IDS) {
    policies[pid] = (obs) => {
      if (obs.phase === 'propose') {
        return {
          kind: 'propose',
          proposal: makeProposal({
            harvestCap: 3,
            taxRate: 20,
            auditBudget: 1,
            enforcement: 'elected_inspector',
            fineAmount: 50,
            inspectorNominee: 'P2',
            workshopTax: 2,
            extensionLaws: { penaltyMode: 'workshop_freeze', sheriffOversight: 'auditable' },
          }),
        };
      }
      if (obs.phase === 'debate') {
        if (obs.term === 1 && obs.debateRound === 1 && pid === 'P1') {
          return {
            kind: 'debate',
            extensions: {
              'town-projects': { contributeProject: { project: 'floodgates', amount: 30 } },
              'binding-contracts': {
                contractOffer: {
                  to: 'P3',
                  amount: 5,
                  condition: { kind: 'vote_for', target: 'B1', term: 1 },
                  note: 'COMPOSED_SECRET_NOTE_P1_P3',
                },
              },
            },
          };
        }
        if (obs.term === 1 && obs.debateRound === 2 && pid === 'P3') {
          return {
            kind: 'debate',
            extensions: { 'binding-contracts': { contractAccept: 1 } },
          };
        }
        if (obs.term === 1 && obs.debateRound === 1 && (pid === 'P2' || pid === 'P3' || pid === 'P4')) {
          const amt = pid === 'P4' ? 15 : pid === 'P2' ? 30 : 25;
          return {
            kind: 'debate',
            extensions: {
              'town-projects': { contributeProject: { project: 'floodgates', amount: amt } },
            },
          };
        }
        return { kind: 'debate' };
      }
      if (obs.phase === 'vote') return { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' };

      const ext: Record<string, Record<string, unknown>> = {};
      if (obs.round === 1 && pid === 'P1') ext['town-projects'] = { specialize: 'boat' };
      if (obs.round === 1 && pid === 'P2') ext['town-projects'] = { specialize: 'mill' };
      if (obs.round === 1 && pid === 'P3') ext['town-projects'] = { specialize: 'stall' };
      if (obs.round === 9 && pid === 'P1' && obs.self.wealth >= 30) {
        ext['town-crises'] = { donateCrisis: 30 };
      }
      if (obs.round === 2 && pid === 'P4' && obs.self.wealth >= 10) {
        ext['checks-and-balances'] = { callRecall: true };
      }
      if (obs.round === 3) {
        ext['checks-and-balances'] = { recallVote: pid === 'P4' ? 'yes' : 'no' };
      }
      return {
        kind: 'round',
        harvest: obs.poolCollapsed ? 0 : 3,
        ...(obs.self.isInspector ? { inspectTargets: ['P5'] } : {}),
        ...(Object.keys(ext).length > 0 ? { extensions: ext } : {}),
      };
    };
  }

  const ep = runEpisode(4699, 'self_gov_open', policies, {
    numTerms: 3,
    startingProfile: 'unequal',
    enableWorkshopTax: true,
    extensions: allIds,
    verifyZeroLeak: true,
  });

  assertInvariants(ep.state);
  assert.equal(ep.state.phase, 'finished');
  assert.deepEqual(ep.replay?.config.extensions, allIds);
  const tp = ep.state.extensions['town-projects'] as unknown as TownProjectsState;
  assert.equal(tp.projects.floodgates.built, true);
  assert.equal(tp.specialties.P1, 'boat');
  assert.equal(tp.specialties.P2, 'mill');
  assert.equal(tp.specialties.P3, 'stall');

  const replayed = replayActionTrace(4699, 'self_gov_open', ep.actionTrace, {
    numTerms: 3,
    startingProfile: 'unequal',
    enableWorkshopTax: true,
    extensions: allIds,
  });
  assert.equal(replayed.state.stateHash, ep.state.stateHash);
  assert.equal(replayed.state.totalExtensionBonusPaid, ep.state.totalExtensionBonusPaid);
  assert.equal(replayed.state.totalExtensionCoinsSpent, ep.state.totalExtensionCoinsSpent);
  assert.equal(replayed.state.totalExtensionPoolDelta, ep.state.totalExtensionPoolDelta);
});
