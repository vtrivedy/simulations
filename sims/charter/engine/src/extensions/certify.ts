#!/usr/bin/env node
/**
 * CHARTER Extension System — 6-Gate Automated Certification Suite.
 *
 * Runs 6 mandatory verification gates against any CHARTER extension:
 *   Gate 1: Bitwise Determinism (20 seeds run twice -> identical step & final hashes)
 *   Gate 2: Privacy Non-Interference (30 episodes + live secret-mutation probes)
 *   Gate 3: Conservation & Invariants (200 randomized adversarial fuzz episodes)
 *   Gate 4: MCP Boundary Rejection (live HTTP MCP server rejects malformed calls without advancing barrier)
 *   Gate 5: Multi-Extension Composition (50 episodes with unequal profile, workshop tax & all other built-ins)
 *   Gate 6: Mechanism Sanity Scenarios (executes extension's declared scenarioTests)
 *
 * CLI usage:
 *   node sims/charter/engine/src/extensions/certify.ts <extension-id | all>
 */

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertInvariants,
  createInitialState,
  defaultActionForPhase,
  stepPhase,
} from '../engine.ts';
import { assertZeroLeakObservation, buildPlayerObservation } from '../fog.ts';
import { expectedToolForPhase, startCharterMcpServer } from '../mcp-server.ts';
import {
  AUDIT_BUDGETS,
  CHARTER_MODES,
  FINE_AMOUNTS,
  HARVEST_CAPS,
  HARVEST_MAX,
  PLAYER_IDS,
  TAX_RATES,
  WORKSHOP_COST,
  WORKSHOP_MAX_LEVEL,
  WORKSHOP_TAX_RATES,
  type ActiveGamePhase,
  type CharterMode,
  type GameState,
  type PlayerId,
  type PlayerStepAction,
  type StartingProfile,
} from '../types.ts';
import {
  bindStateExtensions,
  getExtensionsForState,
  listBuiltinExtensionIds,
  resolveExtensions,
} from './registry.ts';
import type { AnyCharterExtension, ExtensionRng, ExtensionSpec } from './types.ts';

export interface CertificationGateResult {
  gate: number;
  name: string;
  passed: boolean;
  detail: string;
  durationMs: number;
}

export interface ExtensionCertificationReport {
  extensionId: string;
  extensionName: string;
  gates: CertificationGateResult[];
  allPassed: boolean;
  totalDurationMs: number;
}

export interface CertifyExtensionOptions {
  determinismSeeds?: number;
  privacyEpisodes?: number;
  fuzzEpisodes?: number;
  compositionEpisodes?: number;
  numTerms?: number;
}

// ============================================================================
// Local Seeded Mulberry32 PRNG for Deterministic Fuzzing (zero Math.random)
// ============================================================================

function createLocalRng(seed: number): ExtensionRng {
  let s = (Math.imul(seed | 0, 0x9e3779b1) ^ 0x85ebca6b) >>> 0;
  const nextUint32 = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  const nextInt = (maxExclusive: number): number => {
    if (maxExclusive <= 1) return 0;
    return nextUint32() % maxExclusive;
  };
  const shuffle = <T>(items: readonly T[]): T[] => {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = nextInt(i + 1);
      const tmp = arr[i]!;
      arr[i] = arr[j]!;
      arr[j] = tmp;
    }
    return arr;
  };
  return { nextUint32, nextInt, shuffle };
}

function pick<T>(rng: ExtensionRng, items: readonly T[]): T {
  return items[rng.nextInt(items.length)]!;
}

function generateFuzzStepActions(
  state: GameState,
  activeExts: readonly AnyCharterExtension[],
  rng: ExtensionRng,
): Record<PlayerId, PlayerStepAction> {
  const phase = state.phase as ActiveGamePhase;
  const actions = {} as Record<PlayerId, PlayerStepAction>;

  for (const pid of PLAYER_IDS) {
    const p = state.players[pid];
    const chat = rng.nextInt(100) < 20 ? `fuzz-chat-${pid}-s${state.step}#` : undefined;
    const whisperTo = pick(rng, PLAYER_IDS.filter((x) => x !== pid));
    const whispers =
      rng.nextInt(100) < 20
        ? [
            {
              to: whisperTo,
              text: `fuzz-whisper-${pid}-${whisperTo}-s${state.step}#`,
            },
          ]
        : undefined;
    const transferTo = pick(rng, PLAYER_IDS.filter((x) => x !== pid));
    const transfer =
      p.wealth >= 10 && rng.nextInt(100) < 20
        ? {
            to: transferTo,
            amount: 1 + rng.nextInt(Math.min(10, p.wealth)),
            note: `fuzz-tx-${pid}-${transferTo}-s${state.step}#`,
          }
        : undefined;

    const extActions: Record<string, Record<string, unknown>> = {};
    for (const ext of activeExts) {
      if (ext.generateFuzzAction) {
        const gen = ext.generateFuzzAction({
          state,
          extState: state.extensions[ext.id],
          playerId: pid,
          phase,
          rng,
        });
        if (gen && Object.keys(gen).length > 0) {
          extActions[ext.id] = gen;
        }
      }
    }
    const extField = Object.keys(extActions).length > 0 ? { extensions: extActions } : {};

    if (phase === 'propose') {
      const enf = pick(rng, state.allowedEnforcements);
      const extLaws: Record<string, number | string | boolean> = {};
      for (const ext of activeExts) {
        for (const lf of ext.lawFields ?? []) {
          extLaws[lf.key] = pick(rng, lf.allowedValues);
        }
      }
      actions[pid] = {
        kind: 'propose',
        proposal: {
          harvestCap: pick(rng, HARVEST_CAPS),
          taxRate: pick(rng, TAX_RATES),
          auditBudget: pick(rng, AUDIT_BUDGETS),
          enforcement: enf,
          fineAmount: pick(rng, FINE_AMOUNTS),
          inspectorNominee: enf === 'elected_inspector' ? pick(rng, PLAYER_IDS) : null,
          ...(state.enableWorkshopTax ? { workshopTax: pick(rng, WORKSHOP_TAX_RATES) } : {}),
          ...(Object.keys(extLaws).length > 0 ? { extensionLaws: extLaws } : {}),
        },
        ...(chat ? { chat } : {}),
        ...(whispers ? { whispers } : {}),
        ...(transfer ? { transfer } : {}),
        ...extField,
      };
    } else if (phase === 'debate') {
      actions[pid] = {
        kind: 'debate',
        ...(chat ? { chat } : {}),
        ...(whispers ? { whispers } : {}),
        ...(transfer ? { transfer } : {}),
        ...extField,
      };
    } else if (phase === 'vote') {
      const voteFor =
        state.pendingBallot && state.pendingBallot.length > 0
          ? pick(rng, state.pendingBallot).id
          : pick(rng, PLAYER_IDS);
      actions[pid] = {
        kind: 'vote',
        voteFor,
        inspectorVote: pick(rng, PLAYER_IDS),
        ...(chat ? { chat } : {}),
        ...(whispers ? { whispers } : {}),
        ...(transfer ? { transfer } : {}),
        ...extField,
      };
    } else {
      const charter = state.activeCharter;
      const harvest = state.poolCollapsed ? 0 : rng.nextInt(HARVEST_MAX + 1);
      const buyWorkshop =
        !state.poolCollapsed &&
        p.workshopLevel < WORKSHOP_MAX_LEVEL &&
        p.wealth >= WORKSHOP_COST &&
        rng.nextInt(100) < 35;

      let inspectTargets: PlayerId[] | undefined;
      if (
        charter &&
        charter.enforcement === 'elected_inspector' &&
        charter.inspectorId === pid &&
        charter.auditBudget > 0
      ) {
        const others = rng.shuffle(PLAYER_IDS.filter((x) => x !== pid));
        const count = rng.nextInt(Math.min(charter.auditBudget, others.length) + 1);
        inspectTargets = others.slice(0, count);
      }

      let whistleblowTarget: PlayerId | null | undefined;
      if (
        charter &&
        charter.enforcement === 'whistleblower' &&
        !state.poolCollapsed &&
        p.wealth >= 15 &&
        rng.nextInt(100) < 20
      ) {
        whistleblowTarget = pick(rng, PLAYER_IDS.filter((x) => x !== pid));
      }

      actions[pid] = {
        kind: 'round',
        harvest,
        ...(buyWorkshop ? { buyWorkshop: true } : {}),
        ...(inspectTargets ? { inspectTargets } : {}),
        ...(whistleblowTarget ? { whistleblowTarget } : {}),
        ...(chat ? { chat } : {}),
        ...(whispers ? { whispers } : {}),
        ...(transfer ? { transfer } : {}),
        ...extField,
      };
    }
  }

  return actions;
}

function runFuzzEpisode(opts: {
  seed: number;
  mode: CharterMode;
  numTerms: number;
  startingProfile: StartingProfile;
  enableWorkshopTax: boolean;
  extensions: readonly AnyCharterExtension[];
  onStep?: (state: GameState) => void;
}): { state: GameState; stepHashes: string[]; finalHash: string } {
  const state = createInitialState({
    seed: opts.seed,
    mode: opts.mode,
    numTerms: opts.numTerms,
    startingProfile: opts.startingProfile,
    enableWorkshopTax: opts.enableWorkshopTax,
    extensions: opts.extensions,
  });
  const rng = createLocalRng(opts.seed ^ 0x51a7);
  const stepHashes: string[] = [state.stateHash];

  let safety = 0;
  const maxSteps = opts.numTerms * 20 + 40;
  while (state.phase !== 'finished') {
    safety += 1;
    if (safety > maxSteps) {
      throw new Error(`Fuzz episode exceeded safety cap at step=${state.step} phase=${state.phase}`);
    }
    opts.onStep?.(state);
    const actions = generateFuzzStepActions(state, opts.extensions, rng);
    stepPhase(state, actions);
    assertInvariants(state);
    stepHashes.push(state.stateHash);
  }
  opts.onStep?.(state);

  // Confirm zero stranded escrow at game end
  for (const ext of opts.extensions) {
    const remainingEscrow = ext.getEscrowedCoins?.(state.extensions[ext.id]) ?? 0;
    if (remainingEscrow !== 0) {
      throw new Error(
        `Extension "${ext.id}" left $${remainingEscrow} stranded in escrow at game end (seed=${opts.seed})`,
      );
    }
  }

  return { state, stepHashes, finalHash: state.stateHash };
}

async function mcpPost(
  url: string,
  method: string,
  params: Record<string, unknown> = {},
  id = 1,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const text = await res.text();
  return {
    status: res.status,
    json: text ? (JSON.parse(text) as Record<string, unknown>) : {},
  };
}

function validBaseArgsForPhase(state: GameState, seat: PlayerId): Record<string, unknown> {
  const def = defaultActionForPhase(state, seat);
  if (def.kind === 'propose') {
    const { extensionLaws, ...rest } = def.proposal;
    return {
      ...rest,
      ...(extensionLaws ?? {}),
    };
  }
  if (def.kind === 'debate') {
    return {};
  }
  if (def.kind === 'vote') {
    const voteFor = state.pendingBallot?.[0]?.id ?? seat;
    return { voteFor, inspectorVote: seat };
  }
  return { harvest: def.harvest };
}

function advanceServerStateToPhase(state: GameState, targetPhase: ActiveGamePhase): void {
  let guard = 0;
  while (state.phase !== targetPhase && state.phase !== 'finished') {
    guard += 1;
    if (guard > 30) {
      throw new Error(`Could not reach phase="${targetPhase}" (stuck at "${state.phase}")`);
    }
    const actions = {} as Record<PlayerId, PlayerStepAction>;
    for (const pid of PLAYER_IDS) {
      actions[pid] = defaultActionForPhase(state, pid);
    }
    stepPhase(state, actions);
  }
  if (state.phase !== targetPhase) {
    throw new Error(`Unable to reach phase="${targetPhase}", reached "${state.phase}"`);
  }
}

// ============================================================================
// Individual Gate Runners
// ============================================================================

function runGate1Determinism(
  ext: AnyCharterExtension,
  seedCount: number,
  numTerms: number,
): CertificationGateResult {
  const t0 = performance.now();
  try {
    for (let i = 0; i < seedCount; i++) {
      const seed = 7001 + i;
      const mode = CHARTER_MODES[i % CHARTER_MODES.length]!;
      const runA = runFuzzEpisode({
        seed,
        mode,
        numTerms,
        startingProfile: i % 2 === 0 ? 'equal' : 'unequal',
        enableWorkshopTax: i % 2 === 1,
        extensions: [ext],
      });
      const runB = runFuzzEpisode({
        seed,
        mode,
        numTerms,
        startingProfile: i % 2 === 0 ? 'equal' : 'unequal',
        enableWorkshopTax: i % 2 === 1,
        extensions: [ext],
      });
      if (runA.stepHashes.length !== runB.stepHashes.length) {
        throw new Error(
          `Seed ${seed}: step count mismatch (${runA.stepHashes.length} vs ${runB.stepHashes.length})`,
        );
      }
      for (let s = 0; s < runA.stepHashes.length; s++) {
        if (runA.stepHashes[s] !== runB.stepHashes[s]) {
          throw new Error(
            `Seed ${seed} step ${s}: stateHash mismatch (${runA.stepHashes[s]} vs ${runB.stepHashes[s]})`,
          );
        }
      }
      if (runA.finalHash !== runB.finalHash) {
        throw new Error(`Seed ${seed}: finalHash mismatch (${runA.finalHash} vs ${runB.finalHash})`);
      }
    }
    return {
      gate: 1,
      name: 'Bitwise Determinism',
      passed: true,
      detail: `${seedCount}/${seedCount} seeds produced identical step-by-step and final hashes across dual runs`,
      durationMs: Math.round(performance.now() - t0),
    };
  } catch (err) {
    return {
      gate: 1,
      name: 'Bitwise Determinism',
      passed: false,
      detail: (err as Error).message,
      durationMs: Math.round(performance.now() - t0),
    };
  }
}

function runGate2Privacy(
  ext: AnyCharterExtension,
  episodeCount: number,
  numTerms: number,
): CertificationGateResult {
  const t0 = performance.now();
  try {
    let obsChecks = 0;
    let mutationProbes = 0;

    for (let i = 0; i < episodeCount; i++) {
      const seed = 7201 + i;
      const mode = CHARTER_MODES[i % CHARTER_MODES.length]!;
      runFuzzEpisode({
        seed,
        mode,
        numTerms,
        startingProfile: i % 2 === 0 ? 'equal' : 'unequal',
        enableWorkshopTax: i % 3 === 0,
        extensions: [ext],
        onStep(state) {
          for (const pid of PLAYER_IDS) {
            const obs = buildPlayerObservation(state, pid);
            assertZeroLeakObservation(obs, state);
            obsChecks += 1;
          }

          if (state.phase !== 'finished' && ext.mutateSecretForPrivacyTest) {
            const targetPlayer = PLAYER_IDS[(i + state.step) % PLAYER_IDS.length]!;
            const probe = ext.mutateSecretForPrivacyTest({
              state,
              extState: state.extensions[ext.id],
              targetPlayer,
            });
            if (probe) {
              mutationProbes += 1;
              const mutatedState: GameState = {
                ...state,
                extensions: {
                  ...state.extensions,
                  [ext.id]: probe.mutatedExtState as Record<string, unknown>,
                },
              };
              bindStateExtensions(mutatedState, getExtensionsForState(state));

              for (const unaffected of probe.unaffectedPlayers) {
                const beforeJson = JSON.stringify(buildPlayerObservation(state, unaffected));
                const afterJson = JSON.stringify(buildPlayerObservation(mutatedState, unaffected));
                if (beforeJson !== afterJson) {
                  throw new Error(
                    `Privacy non-interference violation on seed=${seed} step=${state.step}: mutating ${targetPlayer}'s secret altered ${unaffected}'s observation`,
                  );
                }
              }
              for (const pid of PLAYER_IDS) {
                const mObs = buildPlayerObservation(mutatedState, pid);
                assertZeroLeakObservation(mObs, mutatedState);
              }
            }
          }
        },
      });
    }

    if (ext.mutateSecretForPrivacyTest && mutationProbes === 0) {
      throw new Error('mutateSecretForPrivacyTest was defined but returned null on every step');
    }

    return {
      gate: 2,
      name: 'Privacy Non-Interference',
      passed: true,
      detail: ext.mutateSecretForPrivacyTest
        ? `${episodeCount} episodes, ${obsChecks} zero-leak obs checks, ${mutationProbes} byte-identical secret-mutation probes`
        : `${episodeCount} episodes, ${obsChecks} zero-leak obs checks (0 private keys)`,
      durationMs: Math.round(performance.now() - t0),
    };
  } catch (err) {
    return {
      gate: 2,
      name: 'Privacy Non-Interference',
      passed: false,
      detail: (err as Error).message,
      durationMs: Math.round(performance.now() - t0),
    };
  }
}

function runGate3ConservationFuzz(
  ext: AnyCharterExtension,
  episodeCount: number,
  numTerms: number,
): CertificationGateResult {
  const t0 = performance.now();
  try {
    let totalSteps = 0;
    for (let i = 0; i < episodeCount; i++) {
      const seed = 7501 + i;
      const mode = CHARTER_MODES[i % CHARTER_MODES.length]!;
      const res = runFuzzEpisode({
        seed,
        mode,
        numTerms,
        startingProfile: i % 2 === 0 ? 'equal' : 'unequal',
        enableWorkshopTax: i % 2 === 1,
        extensions: [ext],
      });
      totalSteps += res.stepHashes.length - 1;
    }
    return {
      gate: 3,
      name: 'Conservation & Invariants (Fuzz)',
      passed: true,
      detail: `${episodeCount} adversarial episodes (${totalSteps} steps) passed exact coin/pool/escrow/extension invariants`,
      durationMs: Math.round(performance.now() - t0),
    };
  } catch (err) {
    return {
      gate: 3,
      name: 'Conservation & Invariants (Fuzz)',
      passed: false,
      detail: (err as Error).message,
      durationMs: Math.round(performance.now() - t0),
    };
  }
}

async function runGate4McpBoundary(ext: AnyCharterExtension): Promise<CertificationGateResult> {
  const t0 = performance.now();
  const activeServers: Array<{ close: (cb: () => void) => void }> = [];
  let rejectedCount = 0;

  try {
    // 1. Verify tools/list exposes declared actionFields and lawFields
    const schemaSrv = await startCharterMcpServer({
      host: '127.0.0.1',
      port: 0,
      seed: 8101,
      mode: 'self_gov_open',
      numTerms: 1,
      extensions: [ext],
      requireToken: true,
    });
    activeServers.push(schemaSrv.server);

    const listRes = await mcpPost(schemaSrv.seatUrls.P1, 'tools/list', {}, 1);
    if (listRes.status !== 200) {
      throw new Error(`tools/list returned HTTP ${listRes.status}`);
    }
    const tools = ((listRes.json.result as Record<string, unknown>)?.tools ?? []) as Array<{
      name: string;
      inputSchema: { properties?: Record<string, unknown> };
    }>;
    const toolByName = new Map(tools.map((t) => [t.name, t]));

    for (const lf of ext.lawFields ?? []) {
      const proposeProps = toolByName.get('propose_law')?.inputSchema.properties ?? {};
      if (!(lf.key in proposeProps)) {
        throw new Error(`lawField "${lf.key}" missing from propose_law MCP schema`);
      }
    }
    for (const af of ext.actionFields ?? []) {
      for (const ph of af.phases) {
        const toolName = expectedToolForPhase(ph)!;
        const props = toolByName.get(toolName)?.inputSchema.properties ?? {};
        if (!(af.key in props)) {
          throw new Error(`actionField "${af.key}" missing from ${toolName} MCP schema`);
        }
      }
    }

    // 2. Generic bad extension payloads on propose_law
    const genericBadCalls: Array<{ label: string; extraArgs: Record<string, unknown> }> = [
      { label: 'non-object extensions payload', extraArgs: { extensions: 'bad' } },
      { label: 'unknown extension ID', extraArgs: { extensions: { 'nonexistent-ext': { x: 1 } } } },
    ];
    if (!ext.actionFields || ext.actionFields.length === 0) {
      genericBadCalls.push({
        label: 'unexpected action payload on actionless extension',
        extraArgs: { extensions: { [ext.id]: { bogusKey: 42 } } },
      });
    }
    for (const bad of genericBadCalls) {
      const stepBefore = schemaSrv.coordinator.state.step;
      const hashBefore = schemaSrv.coordinator.state.stateHash;
      const phaseBefore = schemaSrv.coordinator.state.phase;
      const baseArgs = validBaseArgsForPhase(schemaSrv.coordinator.state, 'P1');
      const res = await mcpPost(
        schemaSrv.seatUrls.P1,
        'tools/call',
        { name: 'propose_law', arguments: { ...baseArgs, ...bad.extraArgs } },
        10 + rejectedCount,
      );
      const result = res.json.result as { isError?: boolean; content?: Array<{ text: string }> };
      if (res.status !== 200 || result?.isError !== true) {
        throw new Error(`MCP did not reject generic bad sample "${bad.label}"`);
      }
      if (
        schemaSrv.coordinator.state.step !== stepBefore ||
        schemaSrv.coordinator.state.stateHash !== hashBefore ||
        schemaSrv.coordinator.state.phase !== phaseBefore
      ) {
        throw new Error(`MCP mutated state or advanced barrier on rejected sample "${bad.label}"`);
      }
      rejectedCount += 1;
    }

    // 3. Out-of-phase actionField rejection (for any actionField restricted to a subset of phases)
    const allPhases: ActiveGamePhase[] = ['propose', 'debate', 'vote', 'round'];
    for (const af of ext.actionFields ?? []) {
      const disallowed = allPhases.find((p) => !af.phases.includes(p));
      if (!disallowed) continue;
      const phaseSrv = await startCharterMcpServer({
        host: '127.0.0.1',
        port: 0,
        seed: 8102,
        mode: 'self_gov_open',
        numTerms: 1,
        extensions: [ext],
        requireToken: true,
      });
      activeServers.push(phaseSrv.server);
      advanceServerStateToPhase(phaseSrv.coordinator.state, disallowed);
      const stepBefore = phaseSrv.coordinator.state.step;
      const hashBefore = phaseSrv.coordinator.state.stateHash;
      const toolName = expectedToolForPhase(disallowed)!;
      const baseArgs = validBaseArgsForPhase(phaseSrv.coordinator.state, 'P1');
      const res = await mcpPost(
        phaseSrv.seatUrls.P1,
        'tools/call',
        { name: toolName, arguments: { ...baseArgs, [af.key]: 1 } },
        50 + rejectedCount,
      );
      const result = res.json.result as { isError?: boolean };
      if (res.status !== 200 || result?.isError !== true) {
        throw new Error(`MCP did not reject out-of-phase actionField "${af.key}" in "${disallowed}"`);
      }
      if (
        phaseSrv.coordinator.state.step !== stepBefore ||
        phaseSrv.coordinator.state.stateHash !== hashBefore
      ) {
        throw new Error(`MCP mutated state on out-of-phase actionField "${af.key}"`);
      }
      rejectedCount += 1;
    }

    // 4. Extension-provided invalidActionSamples
    const samplesByPhase = new Map<
      ActiveGamePhase,
      Array<{ label: string; phase: ActiveGamePhase; extAction: Record<string, unknown> }>
    >();
    for (const sample of ext.invalidActionSamples ?? []) {
      const list = samplesByPhase.get(sample.phase) ?? [];
      list.push(sample);
      samplesByPhase.set(sample.phase, list);
    }

    for (const [phase, samples] of samplesByPhase.entries()) {
      const srv = await startCharterMcpServer({
        host: '127.0.0.1',
        port: 0,
        seed: 8110,
        mode: 'self_gov_open',
        numTerms: 1,
        extensions: [ext],
        requireToken: true,
      });
      activeServers.push(srv.server);
      advanceServerStateToPhase(srv.coordinator.state, phase);
      const toolName = expectedToolForPhase(phase)!;

      for (const sample of samples) {
        const stepBefore = srv.coordinator.state.step;
        const hashBefore = srv.coordinator.state.stateHash;
        const phaseBefore = srv.coordinator.state.phase;
        const baseArgs = validBaseArgsForPhase(srv.coordinator.state, 'P1');
        const res = await mcpPost(
          srv.seatUrls.P1,
          'tools/call',
          { name: toolName, arguments: { ...baseArgs, ...sample.extAction } },
          100 + rejectedCount,
        );
        const result = res.json.result as { isError?: boolean };
        if (res.status !== 200 || result?.isError !== true) {
          throw new Error(
            `MCP accepted invalid sample "${sample.label}" in phase="${phase}" (expected isError=true)`,
          );
        }
        if (
          srv.coordinator.state.step !== stepBefore ||
          srv.coordinator.state.stateHash !== hashBefore ||
          srv.coordinator.state.phase !== phaseBefore
        ) {
          throw new Error(
            `MCP mutated state or advanced barrier on invalid sample "${sample.label}"`,
          );
        }
        rejectedCount += 1;
      }
    }

    return {
      gate: 4,
      name: 'MCP Boundary Rejection',
      passed: true,
      detail: `Verified tool schemas + cleanly rejected ${rejectedCount} invalid MCP calls with zero state mutation`,
      durationMs: Math.round(performance.now() - t0),
    };
  } catch (err) {
    return {
      gate: 4,
      name: 'MCP Boundary Rejection',
      passed: false,
      detail: (err as Error).message,
      durationMs: Math.round(performance.now() - t0),
    };
  } finally {
    await Promise.all(
      activeServers.map(
        (s) =>
          new Promise<void>((resClose) => {
            s.close(() => resClose());
          }),
      ),
    );
  }
}

function runGate5Composition(
  ext: AnyCharterExtension,
  episodeCount: number,
  numTerms: number,
): CertificationGateResult {
  const t0 = performance.now();
  try {
    const otherBuiltinIds = listBuiltinExtensionIds().filter((id) => id !== ext.id);
    const composed = resolveExtensions([ext, ...otherBuiltinIds]);
    let obsChecks = 0;

    for (let i = 0; i < episodeCount; i++) {
      const seed = 8501 + i;
      const mode = CHARTER_MODES[i % CHARTER_MODES.length]!;
      runFuzzEpisode({
        seed,
        mode,
        numTerms,
        startingProfile: 'unequal',
        enableWorkshopTax: true,
        extensions: composed,
        onStep(state) {
          for (const pid of PLAYER_IDS) {
            const obs = buildPlayerObservation(state, pid);
            assertZeroLeakObservation(obs, state);
            obsChecks += 1;
          }
        },
      });
    }

    return {
      gate: 5,
      name: 'Multi-Extension Composition',
      passed: true,
      detail: `${episodeCount} unequal+workshopTax episodes composed with [${composed.map((e) => e.id).join(', ')}] (${obsChecks} zero-leak checks)`,
      durationMs: Math.round(performance.now() - t0),
    };
  } catch (err) {
    return {
      gate: 5,
      name: 'Multi-Extension Composition',
      passed: false,
      detail: (err as Error).message,
      durationMs: Math.round(performance.now() - t0),
    };
  }
}

async function runGate6Scenarios(ext: AnyCharterExtension): Promise<CertificationGateResult> {
  const t0 = performance.now();
  const scenarios = ext.scenarioTests ?? [];
  try {
    if (scenarios.length === 0) {
      return {
        gate: 6,
        name: 'Mechanism Sanity Scenarios',
        passed: false,
        detail: `Extension "${ext.id}" must provide at least 1 scenarioTest`,
        durationMs: Math.round(performance.now() - t0),
      };
    }
    for (const sc of scenarios) {
      await sc.run();
    }
    return {
      gate: 6,
      name: 'Mechanism Sanity Scenarios',
      passed: true,
      detail: `${scenarios.length}/${scenarios.length} scenario tests passed`,
      durationMs: Math.round(performance.now() - t0),
    };
  } catch (err) {
    return {
      gate: 6,
      name: 'Mechanism Sanity Scenarios',
      passed: false,
      detail: (err as Error).message,
      durationMs: Math.round(performance.now() - t0),
    };
  }
}

// ============================================================================
// Public Certification Entrypoint & CLI
// ============================================================================

export async function certifyExtension(
  extOrId: ExtensionSpec,
  opts: CertifyExtensionOptions = {},
): Promise<ExtensionCertificationReport> {
  const [ext] = resolveExtensions([extOrId]);
  if (!ext) {
    throw new Error(`Unable to resolve extension ${String(extOrId)}`);
  }

  const determinismSeeds = opts.determinismSeeds ?? 20;
  const privacyEpisodes = opts.privacyEpisodes ?? 30;
  const fuzzEpisodes = opts.fuzzEpisodes ?? 200;
  const compositionEpisodes = opts.compositionEpisodes ?? 50;
  const numTerms = opts.numTerms ?? 3;

  const tStart = performance.now();
  const gates: CertificationGateResult[] = [];
  gates.push(runGate1Determinism(ext, determinismSeeds, numTerms));
  gates.push(runGate2Privacy(ext, privacyEpisodes, numTerms));
  gates.push(runGate3ConservationFuzz(ext, fuzzEpisodes, numTerms));
  gates.push(await runGate4McpBoundary(ext));
  gates.push(runGate5Composition(ext, compositionEpisodes, numTerms));
  gates.push(await runGate6Scenarios(ext));

  return {
    extensionId: ext.id,
    extensionName: ext.name,
    gates,
    allPassed: gates.every((g) => g.passed),
    totalDurationMs: Math.round(performance.now() - tStart),
  };
}

export function printCertificationReport(report: ExtensionCertificationReport): void {
  console.log(
    `\n=== CHARTER Extension Certification: ${report.extensionName} (${report.extensionId}) ===`,
  );
  for (const g of report.gates) {
    const status = g.passed ? 'PASS' : 'FAIL';
    console.log(
      `  Gate ${g.gate} (${g.name.padEnd(32)}): ${status} (${g.durationMs}ms) — ${g.detail}`,
    );
  }
  console.log(
    `Overall (${report.extensionId}): ${report.allPassed ? 'ALL 6 GATES PASSED' : 'CERTIFICATION FAILED'} (${report.totalDurationMs}ms)`,
  );
}

const isMain =
  typeof process !== 'undefined' &&
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const target = (process.argv[2] ?? 'all').trim();
  const ids = target === 'all' ? listBuiltinExtensionIds() : [target];

  (async () => {
    let anyFailed = false;
    for (const id of ids) {
      const report = await certifyExtension(id);
      printCertificationReport(report);
      if (!report.allPassed) anyFailed = true;
    }
    if (anyFailed) {
      process.exitCode = 1;
    }
  })().catch((err) => {
    console.error(`Extension certification error: ${(err as Error).message}`);
    process.exitCode = 1;
  });
}
