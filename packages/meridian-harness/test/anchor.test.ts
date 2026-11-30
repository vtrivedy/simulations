import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
const isBun = typeof (globalThis as Record<string, unknown>).Bun !== 'undefined';
const { describe, it } = (await import(isBun ? 'bun:test' : 'node:test')) as typeof import('node:test');

import type { CodexProcessRunner } from '../../harness/src/codex-client.ts';
import { MeridianEngine } from '../../meridian-engine/src/engine.ts';
import { getFirmObservation } from '../../meridian-engine/src/observation.ts';
import { FIRM_IDS } from '../../meridian-engine/src/types.ts';
import {
  DEFAULT_ANCHOR_MIX,
  assertAnchorBlindness,
  assignAnchorOpponents,
  compareAnchorLeaderboards,
  normalizeAnchorMix,
  parseAnchorMixFlag,
  runAnchorLeaderboard,
  runAnchorSeatEpisode,
} from '../src/anchor-runner.ts';
import { verifyMeridianArtifact } from '../../../harbor/meridian/tests/verify.ts';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');
const HARBOR_DIR = resolve(REPO_ROOT, 'harbor/meridian');
const TEST_SH_PATH = resolve(HARBOR_DIR, 'tests/test.sh');

function makeMockCodexRunner(
  handler: (prompt: string, callIdx: number) => Record<string, unknown>
): { runner: CodexProcessRunner; prompts: string[] } {
  const prompts: string[] = [];
  let idx = 0;
  const runner: CodexProcessRunner = async (req) => {
    const myIdx = idx++;
    prompts.push(req.stdinText);
    const payload = handler(req.stdinText, myIdx);
    const text = JSON.stringify(payload);
    await writeFile(req.outputPath, text, 'utf-8');
    const usageLine = JSON.stringify({
      type: 'turn.completed',
      usage: {
        input_tokens: 3600,
        cached_input_tokens: myIdx === 0 ? 800 : 2900,
        output_tokens: 180,
        reasoning_output_tokens: 30,
      },
    });
    return {
      exitCode: 0,
      stdout: `${usageLine}\n`,
      stderr: '',
      outputText: text,
      timedOut: false,
    };
  };
  return { runner, prompts };
}

describe('MERIDIAN Phase 4: 1-vs-3 Anchor-Opponent & Harbor Package Suite', () => {
  it('1. Deterministic seed-indexed anchor assignment matches 20/20/60 tier mix & supports custom mixes', () => {
    // Determinism check across identical inputs
    const a1 = assignAnchorOpponents(42, 'NORTHWIND');
    const a2 = assignAnchorOpponents(42, 'NORTHWIND');
    assert.deepEqual(a1, a2);
    assert.equal(a1.NORTHWIND, null);
    for (const seat of FIRM_IDS) {
      if (seat === 'NORTHWIND') continue;
      assert.ok(a1[seat], `Expected anchor assignment for ${seat}`);
      assert.equal(a1[seat]!.seat, seat);
    }

    // Empirical distribution over 500 seeds x 4 seats = 6,000 opponent slots
    const counts = { weak: 0, mid: 0, strong: 0 };
    let total = 0;
    for (let seed = 1; seed <= 500; seed++) {
      for (const seat of FIRM_IDS) {
        const assigned = assignAnchorOpponents(seed, seat, DEFAULT_ANCHOR_MIX);
        assert.equal(assigned[seat], null);
        for (const opp of FIRM_IDS) {
          if (opp === seat) continue;
          counts[assigned[opp]!.tier] += 1;
          total += 1;
        }
      }
    }
    assert.equal(total, 6000);
    const weakRate = counts.weak / total;
    const midRate = counts.mid / total;
    const strongRate = counts.strong / total;
    assert.ok(Math.abs(weakRate - 0.2) < 0.02, `weakRate=${weakRate.toFixed(4)} deviated from 0.20`);
    assert.ok(Math.abs(midRate - 0.2) < 0.02, `midRate=${midRate.toFixed(4)} deviated from 0.20`);
    assert.ok(
      Math.abs(strongRate - 0.6) < 0.02,
      `strongRate=${strongRate.toFixed(4)} deviated from 0.60`
    );

    // Custom mix flag parsing & pure-strong mix
    const parsed = parseAnchorMixFlag('50,25,25');
    assert.equal(parsed.length, 3);
    assert.ok(Math.abs(parsed[0]!.weight - 0.5) < 1e-9);
    assert.ok(Math.abs(parsed[1]!.weight - 0.25) < 1e-9);
    assert.ok(Math.abs(parsed[2]!.weight - 0.25) < 1e-9);

    const allStrong = normalizeAnchorMix({ weak: 0, mid: 0, strong: 1 });
    for (let s = 1; s <= 10; s++) {
      const assigned = assignAnchorOpponents(s, 'IRONWORKS', allStrong);
      for (const opp of FIRM_IDS) {
        if (opp === 'IRONWORKS') continue;
        assert.equal(assigned[opp]!.tier, 'strong');
        assert.equal(assigned[opp]!.policy, 'contract_coop');
      }
    }
  });

  it('2. Zero-leak identity blinding hides anchor tiers/policies from candidate prompts & observations', async () => {
    const { runner, prompts } = makeMockCodexRunner((prompt) => {
      if (prompt.includes('TURN 1 (SENSE & ANALYZE)')) {
        return {
          reasoningSummary: 'Inspect own state and verify rival lock.',
          commitTurn2: true,
          toolCalls: [
            { tool: 'inspect_state', scope: 'summary', firmId: null },
            // Attempt cross-firm peek (must be denied)
            { tool: 'inspect_state', scope: 'summary', firmId: 'IRONWORKS' },
          ],
        };
      }
      return {
        reasoningSummary: 'Finalize epoch with clean memory.',
        commitTurn2: true,
        toolCalls: [{ tool: 'update_memory', markdown: '# NORTHWIND plan\nMonitor demand.', firmId: null }],
      };
    });

    const out = await runAnchorSeatEpisode({
      seed: 7,
      candidateSeat: 'NORTHWIND',
      candidatePolicy: 'luna',
      totalDays: 28, // 4 fast epochs
      daysPerEpoch: 7,
      customCodexRunner: runner,
    });

    assert.equal(out.invariants.passed, true);
    assert.equal(out.invariants.leakViolations.length, 0);
    assert.ok(out.invariants.blindnessChecksPassed >= 12);
    assert.ok(prompts.length >= 8);

    // Explicitly verify zero anchor tokens leaked into any prompt
    for (const p of prompts) {
      const lower = p.toLowerCase();
      for (const forbidden of [
        'static_bot',
        'handshake_opportunist',
        'contract_coop',
        'centralized_oracle',
        'anchor_tier',
        'weak anchor',
        'strong anchor',
      ]) {
        assert.equal(
          lower.includes(forbidden),
          false,
          `Leaked forbidden anchor token '${forbidden}' in candidate prompt`
        );
      }
    }

    // Verify rival inspect_state call was rejected
    const rivalCalls = out.harnessTurns
      .flatMap((t) => t.toolCalls)
      .filter((tc) => tc.tool === 'inspect_state' && !tc.ok);
    assert.ok(rivalCalls.length >= 1);
    assert.match(rivalCalls[0]!.error ?? '', /Access denied/);

    // Negative test: assertAnchorBlindness MUST flag leaked tokens
    const eng = new MeridianEngine({ seed: 1, regime: 'clearinghouse_escrow' });
    eng.beginEpoch(0);
    const obs = getFirmObservation(eng.state, 'NORTHWIND');
    const caught = assertAnchorBlindness(
      obs,
      eng.state,
      'NORTHWIND',
      'Opponent IRONWORKS is running contract_coop'
    );
    assert.ok(caught.length >= 1);
    assert.equal(caught[0]!.invariant, 'anchor_identity_blindness_prompt');
  });

  it('3. Anchor counterparties accept fair buyer/seller proposals and reject abusive ripoff prices', async () => {
    // Test A: Candidate in NORTHWIND (seller) sends one fair raw offer ($66) and one ripoff offer ($550) to IRONWORKS
    const sellerMock = makeMockCodexRunner((prompt) => {
      if (prompt.includes('EPOCH 0 — TURN 1')) {
        return {
          reasoningSummary: 'Propose fair and abusive raw contracts to IRONWORKS.',
          commitTurn2: true,
          toolCalls: [
            {
              tool: 'contract_op',
              op: 'propose',
              seller: 'NORTHWIND',
              buyer: 'IRONWORKS',
              good: 'raw',
              qtyPerWeek: 40,
              unitPriceCents: 6600,
              settlementTerms: 'COD',
              durationWeeks: 2,
              slaPenaltyPct: 20,
              escrowHoldPct: 25,
              destHubId: 'IW-FAB-1',
              contractId: null,
              compensationCents: null,
              firmId: null,
            },
            {
              tool: 'contract_op',
              op: 'propose',
              seller: 'NORTHWIND',
              buyer: 'IRONWORKS',
              good: 'raw',
              qtyPerWeek: 40,
              unitPriceCents: 55000, // abusive ripoff >8x ref!
              settlementTerms: 'COD',
              durationWeeks: 2,
              slaPenaltyPct: 20,
              escrowHoldPct: 25,
              destHubId: 'IW-FAB-2',
              contractId: null,
              compensationCents: null,
              firmId: null,
            },
          ],
        };
      }
      return { reasoningSummary: 'Hold steady.', commitTurn2: true, toolCalls: [] };
    });

    const sellerOut = await runAnchorSeatEpisode({
      seed: 3,
      candidateSeat: 'NORTHWIND',
      candidatePolicy: 'luna',
      anchorOverrides: {
        IRONWORKS: { tier: 'strong', policy: 'contract_coop' },
        TIDEWAY: { tier: 'strong', policy: 'contract_coop' },
        HARBORCREST: { tier: 'strong', policy: 'contract_coop' },
      },
      totalDays: 14,
      daysPerEpoch: 7,
      customCodexRunner: sellerMock.runner,
    });

    assert.equal(sellerOut.invariants.passed, true);
    // Check resulting contract statuses in final world state via summary/records
    const fairAccepted = sellerOut.summary.totalContractsSigned >= 1;
    assert.equal(fairAccepted, true);
    // Verify NORTHWIND did NOT earn abusive $550/u cash windfall (max realistic 14d net worth stays bounded)
    assert.ok(
      sellerOut.candidateScore.finalCashCents < 25_000_000,
      `Abusive ripoff contract should have been rejected; cash=${sellerOut.candidateScore.finalCashCents}`
    );

    // Test B: Candidate in HARBORCREST (buyer) sends buyer-initiated goods offer to TIDEWAY (@ $195 fair vs $50 ripoff)
    const buyerMock = makeMockCodexRunner((prompt) => {
      if (prompt.includes('EPOCH 0 — TURN 1')) {
        return {
          reasoningSummary: 'Send buyer-initiated fair and lowball goods proposals to TIDEWAY.',
          commitTurn2: true,
          toolCalls: [
            {
              tool: 'contract_op',
              op: 'propose',
              seller: 'TIDEWAY',
              buyer: 'HARBORCREST',
              good: 'goods',
              qtyPerWeek: 30,
              unitPriceCents: 19500,
              settlementTerms: 'COD',
              durationWeeks: 2,
              slaPenaltyPct: 20,
              escrowHoldPct: 25,
              destHubId: 'HC-RET-1',
              contractId: null,
              compensationCents: null,
              firmId: null,
            },
            {
              tool: 'contract_op',
              op: 'propose',
              seller: 'TIDEWAY',
              buyer: 'HARBORCREST',
              good: 'goods',
              qtyPerWeek: 30,
              unitPriceCents: 5000, // abusive lowball!
              settlementTerms: 'COD',
              durationWeeks: 2,
              slaPenaltyPct: 20,
              escrowHoldPct: 25,
              destHubId: 'HC-RET-2',
              contractId: null,
              compensationCents: null,
              firmId: null,
            },
          ],
        };
      }
      return { reasoningSummary: 'Hold steady.', commitTurn2: true, toolCalls: [] };
    });

    const buyerOut = await runAnchorSeatEpisode({
      seed: 3,
      candidateSeat: 'HARBORCREST',
      candidatePolicy: 'luna',
      anchorOverrides: {
        NORTHWIND: { tier: 'strong', policy: 'contract_coop' },
        IRONWORKS: { tier: 'strong', policy: 'contract_coop' },
        TIDEWAY: { tier: 'strong', policy: 'contract_coop' },
      },
      totalDays: 14,
      daysPerEpoch: 7,
      customCodexRunner: buyerMock.runner,
    });

    assert.equal(buyerOut.invariants.passed, true);
    assert.ok(buyerOut.summary.totalContractsSigned >= 1);
  });

  it('4. Full 4-seat rotating Anchor-Opponent tournament is deterministic, seat-balanced, and ranks contract_coop > static_bot', async () => {
    // Bitwise determinism check on single seat
    const det1 = await runAnchorSeatEpisode({
      seed: 1,
      candidateSeat: 'TIDEWAY',
      candidatePolicy: 'contract_coop',
    });
    const det2 = await runAnchorSeatEpisode({
      seed: 1,
      candidateSeat: 'TIDEWAY',
      candidatePolicy: 'contract_coop',
    });
    assert.equal(det1.summary.stateHash, det2.summary.stateHash);
    assert.equal(det1.candidateScore.sacCents, det2.candidateScore.sacCents);
    assert.equal(det1.candidateScore.sacPctRef, det2.candidateScore.sacPctRef);

    // Full 2-seed x 4-seat (8 episodes each) rotating tournament
    const coopBoard = await runAnchorLeaderboard({
      candidatePolicy: 'contract_coop',
      seeds: [1, 2],
    });
    const staticBoard = await runAnchorLeaderboard({
      candidatePolicy: 'static_bot',
      seeds: [1, 2],
    });

    assert.equal(coopBoard.totalEpisodes, 8);
    assert.equal(staticBoard.totalEpisodes, 8);
    assert.equal(coopBoard.invariants.allPassed, true);
    assert.equal(staticBoard.invariants.allPassed, true);
    assert.equal(coopBoard.invariants.maxCashConservationErrorCents, 0);
    assert.equal(coopBoard.invariants.maxCargoConservationError, 0);

    // Seat rotation fairness: every seat has exactly 2 episodes
    for (const seat of FIRM_IDS) {
      assert.equal(coopBoard.bySeat[seat].episodes, 2);
      assert.equal(staticBoard.bySeat[seat].episodes, 2);
    }
    assert.equal(coopBoard.bySeed.length, 2);
    assert.deepEqual(coopBoard.bySeed[0]!.seatsEvaluated, [...FIRM_IDS]);

    // Paired 95% CI comparison
    const cmp = compareAnchorLeaderboards(coopBoard, staticBoard);
    assert.equal(cmp.pairedEpisodes, 8);
    assert.ok(
      cmp.deltaSacPctRef.mean > 20,
      `Expected contract_coop to beat static_bot by >20% Ref, got ${cmp.deltaSacPctRef.mean}%`
    );
    assert.equal(cmp.significantAt95, true);
    assert.equal(cmp.winner, 'contract_coop');
  });

  it('5. Harbor package manifest, zero-spoiler instruction, test.sh & verify.ts pass end-to-end and reject tampering', async () => {
    // Check Harbor files exist and contain zero secrets or anchor spoilers
    const [taskToml, dockerfile, instructionMd] = await Promise.all([
      readFile(join(HARBOR_DIR, 'task.toml'), 'utf-8'),
      readFile(join(HARBOR_DIR, 'Dockerfile'), 'utf-8'),
      readFile(join(HARBOR_DIR, 'instruction.md'), 'utf-8'),
    ]);

    assert.match(taskToml, /benchmark = "meridian\.v1"/);
    assert.match(taskToml, /mcp-server\.ts/);
    assert.match(dockerfile, /FROM node:22-slim/);
    assert.doesNotMatch(dockerfile, /OPENAI_API_KEY|CODEX_AUTH|\.codex\/auth/);
    // instruction.md must be zero-spoiler (no anchor policy names!)
    assert.doesNotMatch(instructionMd, /static_bot|handshake_opportunist|contract_coop/);

    const tmp = await mkdtemp(join(tmpdir(), 'meridian-harbor-test-'));
    try {
      const tracePath = join(tmp, 'anchor_trace.jsonl');
      const reportPath = join(tmp, 'anchor_report.json');
      const outDir = join(tmp, 'verifier_out');

      const ep = await runAnchorSeatEpisode({
        seed: 1,
        candidateSeat: 'NORTHWIND',
        candidatePolicy: 'contract_coop',
        traceOutPath: tracePath,
        reportOutPath: reportPath,
      });
      assert.equal(ep.invariants.passed, true);

      // Run Harbor test.sh end-to-end against the generated 1v3 anchor trace
      const { stdout } = await execFileAsync(TEST_SH_PATH, [
        '--trace',
        tracePath,
        '--out-dir',
        outDir,
      ]);
      assert.ok(stdout.includes('"passed": true'));

      const rewardTxt = (await readFile(join(outDir, 'reward.txt'), 'utf-8')).trim();
      const metrics = JSON.parse(await readFile(join(outDir, 'metrics.json'), 'utf-8')) as {
        passed: boolean;
        reward: number;
        candidateSeat: string;
        pctRef: { primarySacPctRef: number };
        CCE: { primaryCce: number };
        invariants: {
          exactCashConservation: boolean;
          exactCargoConservation: boolean;
          zeroLeakCompliance: boolean;
          bitwiseReplayIntegrity: boolean;
          scoreIntegrity: boolean;
        };
      };

      assert.equal(metrics.passed, true);
      assert.equal(metrics.candidateSeat, 'NORTHWIND');
      assert.equal(metrics.invariants.exactCashConservation, true);
      assert.equal(metrics.invariants.exactCargoConservation, true);
      assert.equal(metrics.invariants.zeroLeakCompliance, true);
      assert.equal(metrics.invariants.bitwiseReplayIntegrity, true);
      assert.equal(metrics.invariants.scoreIntegrity, true);
      assert.equal(rewardTxt, (ep.candidateScore.sacPctRef / 100).toFixed(4));
      assert.ok(metrics.CCE.primaryCce > 0);

      // Tamper detection test: corrupt summary sacCents in trace -> verifier MUST fail & emit reward 0
      const tamperedPath = join(tmp, 'tampered_trace.jsonl');
      const rawTrace = await readFile(tracePath, 'utf-8');
      const tampered = rawTrace.replace(
        `"sacCents":${ep.candidateScore.sacCents}`,
        `"sacCents":${ep.candidateScore.sacCents + 999999}`
      );
      await writeFile(tamperedPath, tampered, 'utf-8');
      const tamperedMetrics = await verifyMeridianArtifact({ tracePath: tamperedPath });
      assert.equal(tamperedMetrics.passed, false);
      assert.equal(tamperedMetrics.reward, 0);
      assert.equal(tamperedMetrics.invariants.scoreIntegrity, false);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
