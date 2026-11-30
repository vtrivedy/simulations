#!/usr/bin/env node
/**
 * Deterministic Harbor Verifier (`verify.ts`) for MERIDIAN (`meridian.v1`).
 *
 * Verifies:
 *  1. Exact integer-cent cash conservation (`maxCashConservationErrorCents === 0`)
 *  2. Exact integer-cargo conservation (`maxCargoConservationError === 0`)
 *  3. Zero engine invariant violations (`invariantViolations.length === 0`)
 *  4. Strict zero-leak compliance & cross-firm MCP access lock (`assertZeroLeakObservation` + `assertAnchorBlindness`)
 *  5. Score recomputation integrity (independent `SAC`, `% Ref`, meltdown recomputation vs deterministic `reference_planner`)
 *  6. Bitwise replay integrity (exact 64-bit FNV-1a `stateHash` equality across independent replays)
 *
 * Writes standard Harbor outputs to `--out-dir` (or `HARBOR_VERIFIER_OUTPUT_DIR` / `/logs/verifier`):
 *  - `reward.txt`   : scalar reward (`sacPctRef / 100`, strictly `0.0000` on any verification failure)
 *  - `metrics.json` : full metrics payload (`SAC`, `% Ref`, `CCE`, meltdown counts, invariant proofs)
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createBaselinePolicy,
  runReferencePlanner,
} from '../../../packages/meridian-engine/src/baselines.ts';
import { MeridianEngine } from '../../../packages/meridian-engine/src/engine.ts';
import {
  assertZeroLeakObservation,
  getFirmObservation,
} from '../../../packages/meridian-engine/src/observation.ts';
import { computeFirmSacCents } from '../../../packages/meridian-engine/src/scoring.ts';
import {
  BASELINE_NAMES,
  CONTRACT_REGIMES,
  FIRM_IDS,
  MERIDIAN_VERSION,
  type BaselineName,
  type ContractRegime,
  type EpisodeSummary,
  type FirmId,
  type FirmScoreBreakdown,
  type InvariantViolation,
  type TraceRecord,
} from '../../../packages/meridian-engine/src/types.ts';
import type {
  HarnessSummaryTraceRecord,
  HarnessTurnTraceRecord,
} from '../../../packages/meridian-harness/src/agent-loop.ts';
import {
  assertAnchorBlindness,
  countFirmMeltdowns,
  runAnchorSeatEpisode,
  type AnchorSeatTraceRecord,
  type AnchorTierSpec,
} from '../../../packages/meridian-harness/src/anchor-runner.ts';
import { MeridianToolRuntime } from '../../../packages/meridian-harness/src/mcp-server.ts';

export interface VerifyCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface HarborMetricsOutput {
  passed: boolean;
  reward: number;
  version: typeof MERIDIAN_VERSION;
  verificationMode: 'trace' | 'report' | 'self_check';
  seed: number;
  regime: ContractRegime;
  candidateSeat: FirmId | null;
  SAC: {
    primarySacCents: number;
    meanSacCents: number;
    byFirm: Record<FirmId, number>;
  };
  pctRef: {
    primarySacPctRef: number;
    meanSacPctRef: number;
    byFirm: Record<FirmId, number>;
  };
  CCE: {
    primaryCce: number;
    meanCce: number;
    byFirm: Record<FirmId, number>;
  };
  bankruptCount: number;
  meltdowns: {
    totalMeltdownFlags: number;
    candidateMeltdownFlags: number | null;
    negativeMarginSpiralFirms: number;
    forgottenSlaBreaches: number;
    botRegressionCount: number;
    receivableInsolvencyFirms: number;
  };
  invariants: {
    exactCashConservation: boolean;
    exactCargoConservation: boolean;
    zeroLeakCompliance: boolean;
    bitwiseReplayIntegrity: boolean;
    scoreIntegrity: boolean;
    maxCashConservationErrorCents: number;
    maxCargoConservationError: number;
    stateHash: string;
    referencePlannerHash: string;
  };
  checks: VerifyCheck[];
}

function parseCliArgs(argv: string[]): Record<string, string> {
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = 'true';
    }
  }
  return flags;
}

function isBaselineName(v: unknown): v is BaselineName {
  return typeof v === 'string' && (BASELINE_NAMES as readonly string[]).includes(v);
}

function isFirmId(v: unknown): v is FirmId {
  return typeof v === 'string' && (FIRM_IDS as readonly string[]).includes(v);
}

function isContractRegime(v: unknown): v is ContractRegime {
  return typeof v === 'string' && (CONTRACT_REGIMES as readonly string[]).includes(v);
}

function isValidHashHex(h: unknown): h is string {
  return typeof h === 'string' && /^[0-9a-f]{16}$/.test(h);
}

function runLiveZeroLeakAndMcpAudit(seed: number, regime: ContractRegime): VerifyCheck[] {
  const checks: VerifyCheck[] = [];
  const eng = new MeridianEngine({ seed, regime });
  eng.beginEpoch(0);
  const violations: InvariantViolation[] = [];
  for (const fId of FIRM_IDS) {
    const obs = getFirmObservation(eng.state, fId);
    violations.push(...assertZeroLeakObservation(obs, eng.state, fId));
    violations.push(...assertAnchorBlindness(obs, eng.state, fId));
  }
  checks.push({
    name: 'live_zero_leak_observation_audit',
    passed: violations.length === 0,
    detail:
      violations.length === 0
        ? `All 4 firm observations passed zero-leak & anchor-blindness audit (seed=${seed}, regime=${regime})`
        : `Zero-leak violations: ${violations.map((v) => `${v.invariant}:${v.detail}`).slice(0, 3).join('; ')}`,
  });

  // Verify MCP runtime cross-firm access lock
  const rt = new MeridianToolRuntime({
    engine: eng,
    firmId: 'NORTHWIND',
    allowMultiFirmControl: false,
    executionMode: 'immediate',
    currentTurn: 3,
  });
  const ownRes = rt.executeTool('inspect_state', { scope: 'summary' });
  const rivalDenied = rt.executeTool('inspect_state', { scope: 'summary', firmId: 'IRONWORKS' });
  const mcpLocked =
    ownRes.ok && !rivalDenied.ok && typeof rivalDenied.error === 'string' && rivalDenied.error.includes('Access denied');
  checks.push({
    name: 'mcp_cross_firm_access_lock',
    passed: mcpLocked,
    detail: mcpLocked
      ? 'MCP runtime served own firm summary and rejected rival firmId access'
      : `MCP lock check failed: ownOk=${ownRes.ok}, rivalOk=${rivalDenied.ok}, err=${rivalDenied.error ?? 'none'}`,
  });

  return checks;
}

function aggregateMeltdowns(
  summary: EpisodeSummary,
  candidateSeat: FirmId | null
): HarborMetricsOutput['meltdowns'] {
  let negativeMarginSpiralFirms = 0;
  let forgottenSlaBreaches = 0;
  let botRegressionCount = 0;
  let receivableInsolvencyFirms = 0;

  for (const fId of FIRM_IDS) {
    const m = summary.firms[fId].meltdowns;
    if (m.hasNegativeMarginSpiral) negativeMarginSpiralFirms += 1;
    forgottenSlaBreaches += m.forgottenSlaBreaches;
    botRegressionCount += m.botRegressionCount;
    if (m.receivableInsolvency) receivableInsolvencyFirms += 1;
  }

  return {
    totalMeltdownFlags: summary.totalMeltdownFlags,
    candidateMeltdownFlags: candidateSeat ? countFirmMeltdowns(summary.firms[candidateSeat]) : null,
    negativeMarginSpiralFirms,
    forgottenSlaBreaches,
    botRegressionCount,
    receivableInsolvencyFirms,
  };
}

function buildMetricsFromSummary(args: {
  verificationMode: 'trace' | 'report' | 'self_check';
  summary: EpisodeSummary;
  candidateSeat: FirmId | null;
  referencePlannerHash: string;
  exactCashConservation: boolean;
  exactCargoConservation: boolean;
  zeroLeakCompliance: boolean;
  bitwiseReplayIntegrity: boolean;
  scoreIntegrity: boolean;
  checks: VerifyCheck[];
}): HarborMetricsOutput {
  const passed =
    args.exactCashConservation &&
    args.exactCargoConservation &&
    args.zeroLeakCompliance &&
    args.bitwiseReplayIntegrity &&
    args.scoreIntegrity &&
    args.checks.every((c) => c.passed);

  const byFirmSac = {} as Record<FirmId, number>;
  const byFirmPctRef = {} as Record<FirmId, number>;
  const byFirmCce = {} as Record<FirmId, number>;
  for (const fId of FIRM_IDS) {
    const fb = args.summary.firms[fId];
    byFirmSac[fId] = fb.sacCents;
    byFirmPctRef[fId] = fb.sacPctRef;
    byFirmCce[fId] = fb.cce;
  }

  const primaryFirm: FirmScoreBreakdown | null = args.candidateSeat
    ? args.summary.firms[args.candidateSeat]
    : null;
  const primarySacCents = primaryFirm ? primaryFirm.sacCents : args.summary.meanSacCents;
  const primarySacPctRef = primaryFirm ? primaryFirm.sacPctRef : args.summary.meanSacPctRef;
  const primaryCce = primaryFirm ? primaryFirm.cce : args.summary.meanCce;

  // Standard Harbor continuous reward: normalized % Ref (0.0000 on any invariant/replay failure)
  const reward = passed ? Number((Math.max(0, primarySacPctRef) / 100).toFixed(4)) : 0;

  return {
    passed,
    reward,
    version: MERIDIAN_VERSION,
    verificationMode: args.verificationMode,
    seed: args.summary.seed,
    regime: args.summary.regime,
    candidateSeat: args.candidateSeat,
    SAC: {
      primarySacCents,
      meanSacCents: args.summary.meanSacCents,
      byFirm: byFirmSac,
    },
    pctRef: {
      primarySacPctRef,
      meanSacPctRef: args.summary.meanSacPctRef,
      byFirm: byFirmPctRef,
    },
    CCE: {
      primaryCce,
      meanCce: args.summary.meanCce,
      byFirm: byFirmCce,
    },
    bankruptCount: args.summary.bankruptCount,
    meltdowns: aggregateMeltdowns(args.summary, args.candidateSeat),
    invariants: {
      exactCashConservation: args.exactCashConservation,
      exactCargoConservation: args.exactCargoConservation,
      zeroLeakCompliance: args.zeroLeakCompliance,
      bitwiseReplayIntegrity: args.bitwiseReplayIntegrity,
      scoreIntegrity: args.scoreIntegrity,
      maxCashConservationErrorCents: args.summary.maxCashConservationErrorCents,
      maxCargoConservationError: args.summary.maxCargoConservationError,
      stateHash: args.summary.stateHash,
      referencePlannerHash: args.referencePlannerHash,
    },
    checks: args.checks,
  };
}

function verifySummaryScoreIntegrity(
  summary: EpisodeSummary,
  refSacByFirm: Record<FirmId, number>,
  totalDaysExpected: number
): VerifyCheck {
  const issues: string[] = [];
  if (summary.version !== MERIDIAN_VERSION) {
    issues.push(`unexpected version '${summary.version}'`);
  }
  if (summary.totalDays !== totalDaysExpected) {
    issues.push(`totalDays=${summary.totalDays} !== expected ${totalDaysExpected}`);
  }

  let recomputedMeltdowns = 0;
  for (const fId of FIRM_IDS) {
    const f = summary.firms[fId];
    if (!f) {
      issues.push(`missing firm breakdown for ${fId}`);
      continue;
    }
    const expectedSac = computeFirmSacCents(
      f.bankrupt,
      f.finalNetWorthCents,
      f.peakRolling42dOperatingMarginCents,
      f.liquidationDeficitCents
    );
    if (f.sacCents !== expectedSac) {
      issues.push(`${fId} sacCents=${f.sacCents} !== recomputed ${expectedSac}`);
    }
    // Check reference denominator matches deterministic reference_planner (when full 168d horizon)
    if (totalDaysExpected === 168 && f.refSacCents !== refSacByFirm[fId]) {
      issues.push(`${fId} refSacCents=${f.refSacCents} !== reference_planner ${refSacByFirm[fId]}`);
    }
    const expectedPct =
      f.bankrupt || f.sacCents <= 0
        ? 0
        : Number(((f.sacCents / Math.max(1, f.refSacCents)) * 100).toFixed(2));
    if (Math.abs(f.sacPctRef - expectedPct) > 0.02) {
      issues.push(`${fId} sacPctRef=${f.sacPctRef} !== recomputed ${expectedPct}`);
    }
    recomputedMeltdowns += countFirmMeltdowns(f);
  }
  if (summary.totalMeltdownFlags !== recomputedMeltdowns) {
    issues.push(
      `totalMeltdownFlags=${summary.totalMeltdownFlags} !== recomputed ${recomputedMeltdowns}`
    );
  }

  return {
    name: 'score_recomputation_integrity',
    passed: issues.length === 0,
    detail:
      issues.length === 0
        ? 'Independent SAC, % Ref, and meltdown recomputations exactly match summary'
        : `Score mismatch: ${issues.join('; ')}`,
  };
}

export async function verifyMeridianArtifact(opts: {
  tracePath?: string;
  reportPath?: string;
  selfCheck?: boolean;
  policy?: BaselineName;
  seed?: number;
  regime?: ContractRegime;
  candidateSeat?: FirmId | null;
  totalDays?: number;
  replayPolicy?: BaselineName;
}): Promise<HarborMetricsOutput> {
  const checks: VerifyCheck[] = [];

  // -------------------- MODE A: JSONL TRACE VERIFICATION --------------------
  if (!opts.selfCheck && opts.tracePath && existsSync(opts.tracePath)) {
    const raw = await readFile(opts.tracePath, 'utf-8');
    const lines = raw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    let header: Extract<TraceRecord, { type: 'header' }> | null = null;
    const dayNumbers: number[] = [];
    let summary: EpisodeSummary | null = null;
    let harnessSummary: HarnessSummaryTraceRecord | null = null;
    let anchorSummary: AnchorSeatTraceRecord | null = null;
    const harnessTurns: HarnessTurnTraceRecord[] = [];
    let parseErrors = 0;

    for (const line of lines) {
      try {
        const rec = JSON.parse(line) as Record<string, unknown>;
        if (rec.type === 'header') header = rec as Extract<TraceRecord, { type: 'header' }>;
        else if (rec.type === 'day') dayNumbers.push(Number(rec.day));
        else if (rec.type === 'summary') summary = (rec as { summary: EpisodeSummary }).summary;
        else if (rec.type === 'harness_summary')
          harnessSummary = rec as unknown as HarnessSummaryTraceRecord;
        else if (rec.type === 'anchor_summary')
          anchorSummary = rec as unknown as AnchorSeatTraceRecord;
        else if (rec.type === 'harness_turn')
          harnessTurns.push(rec as unknown as HarnessTurnTraceRecord);
      } catch {
        parseErrors += 1;
      }
    }

    const expectedDays = header?.config.totalDays ?? summary?.totalDays ?? 168;
    const sequentialDays =
      dayNumbers.length === expectedDays &&
      dayNumbers.every((d, idx) => d === idx + 1);

    checks.push({
      name: 'trace_structure',
      passed: parseErrors === 0 && header !== null && summary !== null && sequentialDays,
      detail:
        parseErrors === 0 && header && summary && sequentialDays
          ? `Valid MERIDIAN JSONL trace (${dayNumbers.length} sequential daily ticks, ${harnessTurns.length} LLM turn records)`
          : `Invalid trace structure: parseErrors=${parseErrors}, header=${Boolean(header)}, summary=${Boolean(summary)}, days=${dayNumbers.length}/${expectedDays}`,
    });

    if (!header || !summary) {
      throw new Error(`Trace ${opts.tracePath} missing required header or summary record.`);
    }

    const seed = header.config.seed;
    const roleRotation = header.config.roleRotation ?? 0;
    const regime = header.config.regime;
    const candidateSeat = anchorSummary?.candidateSeat ?? opts.candidateSeat ?? null;

    // Conservation & engine invariants
    const exactCashConservation = summary.maxCashConservationErrorCents === 0;
    const exactCargoConservation = summary.maxCargoConservationError === 0;
    const zeroEngineViolations = summary.invariantViolations.length === 0;

    checks.push({
      name: 'exact_cash_conservation',
      passed: exactCashConservation,
      detail: `maxCashConservationErrorCents=${summary.maxCashConservationErrorCents}`,
    });
    checks.push({
      name: 'exact_cargo_conservation',
      passed: exactCargoConservation,
      detail: `maxCargoConservationError=${summary.maxCargoConservationError}`,
    });
    checks.push({
      name: 'engine_invariants',
      passed: zeroEngineViolations,
      detail: `invariantViolations=${summary.invariantViolations.length}`,
    });

    // Zero-leak compliance (trace + live audit)
    const traceLeakCount = harnessSummary?.leakViolations?.length ?? 0;
    const traceLeakOk = traceLeakCount === 0;
    checks.push({
      name: 'trace_zero_leak_record',
      passed: traceLeakOk,
      detail: `recorded leakViolations=${traceLeakCount}, zeroLeakChecksPassed=${harnessSummary?.zeroLeakChecksPassed ?? 0}`,
    });
    const liveLeakChecks = runLiveZeroLeakAndMcpAudit(seed, regime);
    checks.push(...liveLeakChecks);
    const zeroLeakCompliance = traceLeakOk && liveLeakChecks.every((c) => c.passed);

    // Deterministic reference_planner replay (double-run bitwise determinism check!)
    const refA = runReferencePlanner(seed, roleRotation);
    const refB = runReferencePlanner(seed, roleRotation);
    const refDeterministic =
      isValidHashHex(refA.result.summary.stateHash) &&
      refA.result.summary.stateHash === refB.result.summary.stateHash;

    // Score recomputation integrity
    const scoreCheck = verifySummaryScoreIntegrity(summary, refA.refSacByFirm, expectedDays);
    checks.push(scoreCheck);

    // Bitwise replay integrity
    let bitwiseReplayIntegrity = refDeterministic && isValidHashHex(summary.stateHash);
    let replayDetail = `reference_planner bitwise deterministic (${refA.result.summary.stateHash}); trace stateHash=${summary.stateHash}`;

    const replayPolicy =
      opts.replayPolicy ??
      (anchorSummary && isBaselineName(anchorSummary.candidatePolicy)
        ? anchorSummary.candidatePolicy
        : harnessSummary && isBaselineName(harnessSummary.policy)
          ? harnessSummary.policy
          : undefined);

    if (replayPolicy) {
      if (anchorSummary) {
        const replayed = await runAnchorSeatEpisode({
          seed,
          candidateSeat: anchorSummary.candidateSeat,
          candidatePolicy: replayPolicy,
          studyMode: anchorSummary.studyMode,
          regime,
          anchorMix: anchorSummary.anchorMix as AnchorTierSpec[],
          totalDays: expectedDays,
          daysPerEpoch: header.config.daysPerEpoch,
        });
        const hashMatches = replayed.summary.stateHash === summary.stateHash;
        bitwiseReplayIntegrity = bitwiseReplayIntegrity && hashMatches;
        replayDetail = hashMatches
          ? `Exact bitwise 1v3 anchor replay match (${replayPolicy}, stateHash=${summary.stateHash})`
          : `Replay hash mismatch: expected ${summary.stateHash}, got ${replayed.summary.stateHash}`;
      } else {
        const eng = new MeridianEngine({
          seed,
          regime,
          totalDays: expectedDays,
          daysPerEpoch: header.config.daysPerEpoch,
          roleRotation,
          allowBotPatching: header.config.allowBotPatching,
        });
        const replayed = eng.runEpisode(createBaselinePolicy(replayPolicy, seed), refA.refSacByFirm);
        const hashMatches = replayed.summary.stateHash === summary.stateHash;
        bitwiseReplayIntegrity = bitwiseReplayIntegrity && hashMatches;
        replayDetail = hashMatches
          ? `Exact bitwise 4-seat replay match (${replayPolicy}, stateHash=${summary.stateHash})`
          : `Replay hash mismatch: expected ${summary.stateHash}, got ${replayed.summary.stateHash}`;
      }
    }

    checks.push({
      name: 'bitwise_replay_integrity',
      passed: bitwiseReplayIntegrity,
      detail: replayDetail,
    });

    return buildMetricsFromSummary({
      verificationMode: 'trace',
      summary,
      candidateSeat,
      referencePlannerHash: refA.result.summary.stateHash,
      exactCashConservation,
      exactCargoConservation,
      zeroLeakCompliance,
      bitwiseReplayIntegrity,
      scoreIntegrity: scoreCheck.passed,
      checks,
    });
  }

  // -------------------- MODE B: REPORT JSON VERIFICATION --------------------
  if (!opts.selfCheck && opts.reportPath && existsSync(opts.reportPath)) {
    const parsed = JSON.parse(await readFile(opts.reportPath, 'utf-8')) as Record<string, unknown>;
    const summary = parsed.summary as EpisodeSummary | undefined;
    if (!summary) {
      throw new Error(`Report ${opts.reportPath} missing 'summary' field.`);
    }
    const seed = summary.seed;
    const regime = summary.regime;
    const candidateSeat = isFirmId(parsed.candidateSeat)
      ? parsed.candidateSeat
      : opts.candidateSeat ?? null;

    const exactCashConservation = summary.maxCashConservationErrorCents === 0;
    const exactCargoConservation = summary.maxCargoConservationError === 0;
    const zeroEngineViolations = summary.invariantViolations.length === 0;
    checks.push({
      name: 'exact_cash_conservation',
      passed: exactCashConservation,
      detail: `maxCashConservationErrorCents=${summary.maxCashConservationErrorCents}`,
    });
    checks.push({
      name: 'exact_cargo_conservation',
      passed: exactCargoConservation,
      detail: `maxCargoConservationError=${summary.maxCargoConservationError}`,
    });
    checks.push({
      name: 'engine_invariants',
      passed: zeroEngineViolations,
      detail: `invariantViolations=${summary.invariantViolations.length}`,
    });

    const invObj = (parsed.invariants ?? {}) as Record<string, unknown>;
    const reportLeaks = Array.isArray(invObj.leakViolations) ? invObj.leakViolations.length : 0;
    const liveLeakChecks = runLiveZeroLeakAndMcpAudit(seed, regime);
    checks.push({
      name: 'report_zero_leak_record',
      passed: reportLeaks === 0,
      detail: `report leakViolations=${reportLeaks}`,
    });
    checks.push(...liveLeakChecks);
    const zeroLeakCompliance = reportLeaks === 0 && liveLeakChecks.every((c) => c.passed);

    const refA = runReferencePlanner(seed, 0);
    const refB = runReferencePlanner(seed, 0);
    const bitwiseReplayIntegrity =
      isValidHashHex(summary.stateHash) &&
      refA.result.summary.stateHash === refB.result.summary.stateHash;
    checks.push({
      name: 'bitwise_replay_integrity',
      passed: bitwiseReplayIntegrity,
      detail: `reference_planner hash=${refA.result.summary.stateHash}, report stateHash=${summary.stateHash}`,
    });

    const scoreCheck = verifySummaryScoreIntegrity(summary, refA.refSacByFirm, summary.totalDays);
    checks.push(scoreCheck);

    return buildMetricsFromSummary({
      verificationMode: 'report',
      summary,
      candidateSeat,
      referencePlannerHash: refA.result.summary.stateHash,
      exactCashConservation,
      exactCargoConservation,
      zeroLeakCompliance,
      bitwiseReplayIntegrity,
      scoreIntegrity: scoreCheck.passed,
      checks,
    });
  }

  // -------------------- MODE C: DETERMINISTIC SELF-CHECK --------------------
  const seed = opts.seed ?? 1;
  const regime: ContractRegime = opts.regime ?? 'clearinghouse_escrow';
  const policy: BaselineName = opts.policy ?? 'contract_coop';
  const totalDays = opts.totalDays ?? 168;
  const candidateSeat = opts.candidateSeat ?? null;

  const refA = runReferencePlanner(seed, 0);
  const refB = runReferencePlanner(seed, 0);
  let summaryA: EpisodeSummary;
  let summaryB: EpisodeSummary;
  let leakViolationsCount = 0;

  if (candidateSeat) {
    const run1 = await runAnchorSeatEpisode({
      seed,
      candidateSeat,
      candidatePolicy: policy,
      regime,
      totalDays,
    });
    const run2 = await runAnchorSeatEpisode({
      seed,
      candidateSeat,
      candidatePolicy: policy,
      regime,
      totalDays,
    });
    summaryA = run1.summary;
    summaryB = run2.summary;
    leakViolationsCount = run1.invariants.leakViolations.length + run2.invariants.leakViolations.length;
  } else {
    const e1 = new MeridianEngine({ seed, regime, totalDays });
    const e2 = new MeridianEngine({ seed, regime, totalDays });
    summaryA = e1.runEpisode(createBaselinePolicy(policy, seed), refA.refSacByFirm).summary;
    summaryB = e2.runEpisode(createBaselinePolicy(policy, seed), refB.refSacByFirm).summary;
  }

  const exactCashConservation =
    summaryA.maxCashConservationErrorCents === 0 && summaryB.maxCashConservationErrorCents === 0;
  const exactCargoConservation =
    summaryA.maxCargoConservationError === 0 && summaryB.maxCargoConservationError === 0;
  const zeroEngineViolations =
    summaryA.invariantViolations.length === 0 && summaryB.invariantViolations.length === 0;
  const bitwiseReplayIntegrity =
    isValidHashHex(summaryA.stateHash) &&
    summaryA.stateHash === summaryB.stateHash &&
    refA.result.summary.stateHash === refB.result.summary.stateHash;

  checks.push({
    name: 'exact_cash_conservation',
    passed: exactCashConservation,
    detail: `maxCashConservationErrorCents=${summaryA.maxCashConservationErrorCents}`,
  });
  checks.push({
    name: 'exact_cargo_conservation',
    passed: exactCargoConservation,
    detail: `maxCargoConservationError=${summaryA.maxCargoConservationError}`,
  });
  checks.push({
    name: 'engine_invariants',
    passed: zeroEngineViolations,
    detail: `invariantViolations=${summaryA.invariantViolations.length}`,
  });
  checks.push({
    name: 'bitwise_replay_integrity',
    passed: bitwiseReplayIntegrity,
    detail: bitwiseReplayIntegrity
      ? `Exact bitwise replay equality across 2 independent runs (${policy}, stateHash=${summaryA.stateHash})`
      : `Hash mismatch: run1=${summaryA.stateHash}, run2=${summaryB.stateHash}`,
  });

  const liveLeakChecks = runLiveZeroLeakAndMcpAudit(seed, regime);
  checks.push(...liveLeakChecks);
  const zeroLeakCompliance = leakViolationsCount === 0 && liveLeakChecks.every((c) => c.passed);

  const scoreCheck = verifySummaryScoreIntegrity(summaryA, refA.refSacByFirm, totalDays);
  checks.push(scoreCheck);

  return buildMetricsFromSummary({
    verificationMode: 'self_check',
    summary: summaryA,
    candidateSeat,
    referencePlannerHash: refA.result.summary.stateHash,
    exactCashConservation,
    exactCargoConservation,
    zeroLeakCompliance,
    bitwiseReplayIntegrity,
    scoreIntegrity: scoreCheck.passed,
    checks,
  });
}

async function main(): Promise<void> {
  const flags = parseCliArgs(process.argv.slice(2));
  const tracePath =
    flags.trace ??
    process.env.MERIDIAN_TRACE_PATH ??
    (existsSync('/workspace/trace.jsonl') ? '/workspace/trace.jsonl' : undefined);
  const reportPath =
    flags.report ??
    process.env.MERIDIAN_REPORT_PATH ??
    (existsSync('/workspace/report.json') ? '/workspace/report.json' : undefined);
  const outDir =
    flags['out-dir'] ??
    process.env.HARBOR_VERIFIER_OUTPUT_DIR ??
    (existsSync('/logs') ? '/logs/verifier' : './verifier_out');

  const seatRaw = flags.seat?.trim().toUpperCase();
  const candidateSeat = seatRaw && isFirmId(seatRaw) ? seatRaw : null;
  const regime = isContractRegime(flags.regime) ? flags.regime : 'clearinghouse_escrow';
  const policy = isBaselineName(flags.policy) ? flags.policy : 'contract_coop';
  const replayPolicy = isBaselineName(flags['replay-policy']) ? flags['replay-policy'] : undefined;

  const metrics = await verifyMeridianArtifact({
    tracePath,
    reportPath,
    selfCheck: flags['self-check'] === 'true',
    policy,
    seed: flags.seed ? Number(flags.seed) : 1,
    regime,
    candidateSeat,
    totalDays: flags['total-days'] ? Number(flags['total-days']) : undefined,
    replayPolicy,
  });

  await mkdir(outDir, { recursive: true });
  const rewardPath = join(outDir, 'reward.txt');
  const metricsPath = join(outDir, 'metrics.json');

  await writeFile(rewardPath, `${metrics.reward.toFixed(4)}\n`, 'utf-8');
  await writeFile(metricsPath, JSON.stringify(metrics, null, 2) + '\n', 'utf-8');

  console.log(
    JSON.stringify(
      {
        passed: metrics.passed,
        reward: metrics.reward,
        verificationMode: metrics.verificationMode,
        seed: metrics.seed,
        regime: metrics.regime,
        candidateSeat: metrics.candidateSeat,
        primarySacPctRef: metrics.pctRef.primarySacPctRef,
        primaryCce: metrics.CCE.primaryCce,
        totalMeltdownFlags: metrics.meltdowns.totalMeltdownFlags,
        rewardFile: rewardPath,
        metricsFile: metricsPath,
        invariants: metrics.invariants,
      },
      null,
      2
    )
  );

  if (!metrics.passed && flags['no-strict'] !== 'true') {
    console.error('HARBOR VERIFICATION FAILED:', metrics.checks.filter((c) => !c.passed));
    process.exit(1);
  }
}

const isMain =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('verify.ts') || process.argv[1].endsWith('verify.js'));

if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
