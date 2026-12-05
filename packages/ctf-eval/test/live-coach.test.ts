import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TEAM_KITS,
  compileTeamBot,
  loadReplayGz,
  runMatch,
  type KitId,
} from '../../ctf-engine/src/index.ts';
import { BASELINE_BY_ID } from '../src/baselines.ts';
import {
  HeuristicLiveCoach,
  LlmLiveCoach,
  runCoachedMatch,
  type CoachBrief,
  type CoachDecision,
  type CoachedReplayRecord,
  type LiveCoach,
} from '../src/live-coach.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const STARTER_CODE = readFileSync(
  resolve(__dirname, '../autoresearch/starter/team/controller.js'),
  'utf8'
);

describe('Mode B — Live 2-Speed Coach + Squad Hot-Patch Harness (live-coach.ts)', () => {
  it('maintains strict zero-leak CoachBrief, swaps kits at halftime, hot-patches code, and saves replay with coachEvents', async () => {
    const observedBriefs: CoachBrief[] = [];
    const coach = new HeuristicLiveCoach();
    const tmpDir = mkdtempSync(join(tmpdir(), 'ctf-coach-test-'));
    const replayPath = join(tmpDir, 'coached-match.json.gz');

    try {
      const replay = await runCoachedMatch({
        seed: 801,
        family: 'twin_bridges',
        coachedTeam: 0,
        initialKits: [DEFAULT_TEAM_KITS, BASELINE_BY_ID.rush_runners.kits],
        initialCode: [STARTER_CODE, BASELINE_BY_ID.rush_runners.code],
        coach,
        saveReplayPath: replayPath,
        onCoachBrief: (brief) => {
          observedBriefs.push(brief);
          // Verify zero secret fields on sightedEnemies
          for (const en of brief.sightedEnemies) {
            const raw = en as unknown as Record<string, unknown>;
            for (const secret of ['planks', 'beacons', 'smokes', 'bolaCooldown', 'wait']) {
              assert.equal(secret in raw, false, `Leaked secret field '${secret}' in CoachBrief`);
            }
          }
        },
      });

      // Sparse 2-speed interventions (kickoff + halftime + goals/timeouts, far below 120 beats!)
      assert.ok(replay.coachEvents.length >= 2, 'Expected at least kickoff + halftime interventions');
      assert.ok(replay.coachEvents.length <= 20, `Expected sparse interventions, got ${replay.coachEvents.length}`);
      assert.equal(replay.coachSummary.interventions, replay.coachEvents.length);
      assert.ok(replay.coachSummary.patchesApplied >= 1, 'Expected at least 1 hot-patch applied');
      assert.equal(replay.coachSummary.rollbacks, 0, 'Expected 0 rollbacks for HeuristicLiveCoach');
      assert.equal(replay.telemetry.faults[0], 0, 'Coached team should have 0 runtime faults');

      // Halftime checkpoint must have run and swapped kits to counter rush_runners (3 interceptors)
      const halftimeEv = replay.coachEvents.find((e) => e.trigger === 'halftime');
      assert.ok(halftimeEv, 'Expected a halftime CoachEvent');
      assert.equal(halftimeEv.kitsChanged, true, 'Expected HeuristicLiveCoach to swap kits at halftime vs rush_runners');
      assert.ok(replay.halftimeKits, 'Expected halftimeKits recorded on ReplayRecord');

      // At least one CoachEvent should contain a readable codeDiff
      const patchedEv = replay.coachEvents.find((e) => e.patchApplied);
      assert.ok(patchedEv && patchedEv.codeDiff && patchedEv.codeDiff.includes('--- before'), 'Expected codeDiff on patched event');

      // Kickoff brief must contain 0 sighted enemies (enemies start outside fog of war!)
      const kickoffBrief = observedBriefs[0]!;
      assert.equal(kickoffBrief.trigger, 'kickoff');
      assert.equal(kickoffBrief.sightedEnemies.length, 0, 'Kickoff must not leak unseen enemy positions/kits');

      // Verify gzip replay round-trip preserves coachEvents
      const loaded = loadReplayGz(replayPath) as CoachedReplayRecord;
      assert.equal(loaded.version, 'ctf.v2');
      assert.equal(loaded.coachEvents.length, replay.coachEvents.length);
      assert.equal(loaded.finalHash, replay.finalHash);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('automatically rolls back broken / malicious hot-patches while keeping the match fault-free', async () => {
    let calls = 0;
    const sabotageCoach: LiveCoach = {
      id: 'sabotage_test_coach',
      decide(brief: CoachBrief): CoachDecision {
        calls++;
        if (brief.trigger === 'kickoff') {
          return { directive: 'Normal kickoff' };
        }
        if (calls === 2) {
          // Malicious forbidden global (blocked by Layer 1 static screen)
          return {
            directive: 'Attempt forbidden escape',
            hotPatchCode: 'function decideTeam(obs) { return process.env; }',
          };
        }
        if (calls === 3) {
          // Runtime crash during dry-run (blocked by dry-run validation)
          return {
            directive: 'Attempt runtime throw',
            hotPatchCode: 'function decideTeam(obs) { throw new Error("boom"); }',
            kits: ['interceptor', 'interceptor', 'interceptor', 'engineer', 'runner', 'runner'] as KitId[],
          };
        }
        // Illegal command returned during dry-run
        return {
          directive: 'Attempt illegal command',
          hotPatchCode: 'function decideTeam(obs) { return { seats: [{ command: { op: "throw", x: 99, z: 99 } }] }; }',
        };
      },
    };

    const replay = await runCoachedMatch({
      seed: 802,
      family: 'high_ridge',
      coachedTeam: 0,
      initialKits: [BASELINE_BY_ID.rush_runners.kits, BASELINE_BY_ID.fortress_turtle.kits],
      initialCode: [BASELINE_BY_ID.rush_runners.code, BASELINE_BY_ID.fortress_turtle.code],
      coach: sabotageCoach,
    });

    assert.ok(replay.coachSummary.rollbacks >= 2, `Expected >= 2 rollbacks, got ${replay.coachSummary.rollbacks}`);
    assert.equal(replay.coachSummary.patchesApplied, 0, 'No broken patch should ever be applied');
    assert.equal(replay.telemetry.faults[0], 0, 'Match must remain fault-free via automatic rollback');

    const rolled = replay.coachEvents.filter((e) => e.rolledBack);
    for (const ev of rolled) {
      assert.ok(ev.rollbackReason && ev.rollbackReason.length > 0, 'Rollback event must record reason');
      assert.equal(ev.codeHashBefore, ev.codeHashAfter, 'Rolled back patch must preserve prior bot hash');
    }
  });

  it('delivers measurable score & goal-differential lift over frozen starter across paired matchups', async () => {
    const fixtures: Array<{ seed: number; family: 'twin_bridges' | 'high_ridge' | 'split_islands'; opp: 'rush_runners' | 'random_walk' }> = [
      { seed: 911, family: 'twin_bridges', opp: 'rush_runners' },
      { seed: 912, family: 'high_ridge', opp: 'rush_runners' },
      { seed: 913, family: 'split_islands', opp: 'rush_runners' },
      { seed: 914, family: 'twin_bridges', opp: 'random_walk' },
    ];

    let frozenPoints = 0;
    let frozenGoalDiff = 0;
    let coachedPoints = 0;
    let coachedGoalDiff = 0;

    for (const fx of fixtures) {
      const oppSpec = BASELINE_BY_ID[fx.opp];

      // 1. Frozen starter (no coach)
      const sBot = compileTeamBot(STARTER_CODE, { timeoutMs: 100 });
      const oBot = compileTeamBot(oppSpec.code, { timeoutMs: 100 });
      try {
        const frozen = runMatch(
          fx.seed,
          { family: fx.family, kits: [DEFAULT_TEAM_KITS, oppSpec.kits] },
          sBot,
          oBot,
          { recordFrames: false, sandboxOptions: { timeoutMs: 100 } }
        );
        frozenPoints += frozen.winner === 0 ? 1 : frozen.winner === 'draw' ? 0.5 : 0;
        frozenGoalDiff += frozen.finalScore[0] - frozen.finalScore[1];
      } finally {
        sBot.dispose();
        oBot.dispose();
      }

      // 2. Coached starter (HeuristicLiveCoach hot-patches & re-drafts live!)
      const coached = await runCoachedMatch({
        seed: fx.seed,
        family: fx.family,
        coachedTeam: 0,
        initialKits: [DEFAULT_TEAM_KITS, oppSpec.kits],
        initialCode: [STARTER_CODE, oppSpec.code],
        coach: new HeuristicLiveCoach(),
      });
      coachedPoints += coached.winner === 0 ? 1 : coached.winner === 'draw' ? 0.5 : 0;
      coachedGoalDiff += coached.finalScore[0] - coached.finalScore[1];
      assert.equal(coached.telemetry.faults[0], 0);
    }

    assert.ok(
      coachedPoints > frozenPoints,
      `Expected Mode B coached points (${coachedPoints}) > frozen starter points (${frozenPoints})`
    );
    assert.ok(
      coachedGoalDiff > frozenGoalDiff,
      `Expected Mode B coached goal diff (${coachedGoalDiff}) > frozen starter goal diff (${frozenGoalDiff})`
    );
  });

  it('LlmLiveCoach falls back cleanly to HeuristicLiveCoach when no API key is configured', async () => {
    const llmCoach = new LlmLiveCoach({ apiUrl: undefined, apiKey: undefined, useCodexCli: false });
    const replay = await runCoachedMatch({
      seed: 805,
      family: 'twin_bridges',
      coachedTeam: 0,
      initialKits: [DEFAULT_TEAM_KITS, BASELINE_BY_ID.rush_runners.kits],
      initialCode: [STARTER_CODE, BASELINE_BY_ID.rush_runners.code],
      coach: llmCoach,
    });
    assert.ok(replay.coachSummary.interventions >= 2);
    assert.ok(replay.coachSummary.patchesApplied >= 1);
    assert.equal(replay.telemetry.faults[0], 0);
  });
});
