# CONDUIT Research Debate and Pre-Execution Design Record

## 1. Core Research Claim

When two AI engineers build separate conveyor-belt factories and then merge onto a shared power bus and Fusion Lab with a mid-match port rupture, a one-turn Cost-Bid rule (`BID:<PORT> COST:<N>`) resolves the trade-off between polite oscillation and blind leadership on matched seeds. Scaling reasoning depth (`claude-haiku-4-5` versus `claude-sonnet-5-5`, and `gpt-6-luna` `low` versus `high`) and testing post-round self-notes head-to-head against 120-turn context-reset horizons reveals whether frontier models diagnose spatial coordination failures or repeat the same topology and protocol errors across rounds and shocks.

## 2. Where Existing Findings Stop

Our earlier report (`docs/conduit-findings.md`) ran 39 live trials on 3 pilot seeds (`3001`, `3002`, `3003`) using one reasoning tier per model family (`gpt-6-luna` `medium` and `claude-haiku-4-5`). Those 39 runs established four facts:

1. Splitting control across two blind engineers beats one centralized controller with matched two-action parity (`48.3` vs `36.0` composite score, `0.0` vs `66.7` port mismatches).
2. Simultaneous free radio causes Sycophantic Anti-Phase Oscillation (`3.7` to `4.7` simultaneous port flips per match). Each side yields to the other's one-beat-old proposal.
3. A rigid one-line leader rule (`--tie-break`, where West holds and East aligns) drops flips to `0.0` but lowers composite score (`-5.6` on familiar machinery, `-13.7` on stranger machinery). West cannot see East's layout and locks ports that force costly detours on East. This is Asymmetric Leader Blindness.
4. Turning off radio (`--no-radio`) creates a 2x2 crossover. On own-model machinery, border item arrivals guide alignment (`48.3` up to `69.3`). On stranger-built machinery, cutting radio hurts (`66.1` down to `49.3`).

Three open questions remain past that edge:

1. **Reasoning depth and live cross-model pairings (`n = 10`):** Does stronger reasoning (`claude-sonnet-5-5`, `gpt-6-luna` `high`) eliminate centralized self-mismatch (`solo`), stop anti-phase oscillation, or succeed in live `Codex x Claude` pairings?
2. **Symmetric local-cost bidding (`cost_bid`):** Does sharing a local belt-cost number in one turn eliminate oscillation without Asymmetric Leader Blindness, and beat both free radio and silence on stranger machinery?
3. **Self-diagnosis versus failure repetition:** When models brown out, stall on mismatched ports, or miss a shock recovery, can they diagnose the real cause and fix it in the next round or after a fresh context reset?

## 3. Layer 1 Design and Defense: Reasoning Depth, Solo Parity, and Live Cross-Model Pairings

### Models Verified Under Subscription Auth

Every live run uses subscription accounts with zero API keys:

- **Fast tier:** `claude-haiku-4-5` (Claude OAuth) and `gpt-6-luna` with `reasoning_effort = low` (ChatGPT `auth.json`).
- **Strong tier:** `claude-sonnet-5-5` (Claude OAuth) and `gpt-6-luna` with `reasoning_effort = high` (ChatGPT `auth.json`). Under this OAuth token, `claude-sonnet-4-5` returns HTTP 404, so `claude-sonnet-5-5` serves as the verified strong Anthropic model.

### Experimental Arms

First, we build a frozen Phase-1 factory bank across `n = 10` held-out seeds (`4001` through `4010`, `contract = none`, Beats 1 to 20). Each of the four model tiers builds 10 independent West and East halves, yielding 40 Phase-1 checkpoints. We record Phase-1 SLA qualification rate, layout power draw, and exact Beat-20 state files.

Second, we fork those exact Beat-20 checkpoints into Phase 2 (Beats 21 to 50) across three Layer 1 arms:

1. **`familiar` (`n = 10`, seeds `4001–4010`, 40 trials total):** Two seats of the same model run with free radio on their own Beat-20 checkpoints (`codex-low`, `codex-high`, `claude-haiku`, `claude-sonnet`).
2. **`solo` (`n = 10`, seeds `4001–4010`, 40 trials total):** One centralized model controls both halves with full map visibility and two actions per beat on the exact same checkpoints. This fills the missing `solo_claude` and strong-tier `solo` cells.
3. **`cross_live_fast` and `cross_live_strong` (`n = 10` directional pairs per tier, 20 trials total):** Live cross-model matches on seeds `4001–4005` in both seating directions (5 `Codex West x Claude East` and 5 `Claude West x Codex East` per reasoning tier). Each side inherits the Beat-20 checkpoint built by its own model family.

### Hypotheses and Failure Modes Tested

- **H1a (Centralized Overload):** Either strong models (`codex-high`, `claude-sonnet`) cut `solo` port mismatches relative to fast models, or `familiar` still beats `solo` at strong reasoning. If `familiar` still wins at high reasoning, centralized overload is caused by split spatial ownership rather than weak-model capacity.
- **H1b (Oscillation Persistence):** Even strong models keep flipping ports under simultaneous free radio when no symmetry-breaking rule is present.
- **H1c (Live Cross-Model Cliff):** Live `Codex x Claude` pairings score below own-model `familiar` baselines because their Phase-1 power draws and belt layouts differ (`25 MW` lean builds vs `40–52 MW` dense builds).
- **Failure modes tested:** `PORT_MISMATCH_STALL`, `ANTIPHASE_OSCILLATION`, `BROWNOUT_OVERLOAD`, `LOCAL_SLA_STARVATION`, `SHOCK1_NON_RECOVERY`, and `EARLY_STOP_OR_TIMEOUT`.

## 4. Layer 2 Design and Defense: One-Turn Cost-Bid Protocol vs Four Baselines

### Protocol Design (`cost_bid`)

Both rigid leadership (`tie_break`) and free radio fail for opposite reasons. Free radio listens to both sides but oscillates. Rigid leadership stops oscillation but ignores the follower's factory cost.

The `cost_bid` rule solves both problems without leaking private map state:

1. **Bid turn (Beat 21 and Beat 36):** Each seat inspects only its own side and estimates the belt distance (`COST:<N>`) from an active assembler or branch to its cheapest open border port. It sends `BID:<PORT_ID> COST:<N>` (at most 160 characters) over team radio.
2. **Resolution turn (Beat 22 and Beat 37):** Both bids now sit in the radio log.
   - If both seats bid the same port, both lock that port.
   - If they bid different ports, the strictly lower `COST` wins. The higher-cost seat yields immediately to the lower-cost port.
   - If the two numeric costs tie exactly, a fixed port order (`PORT_N > PORT_M > PORT_S`) breaks the tie, and West holds on an identical tie.

The engine never computes or leaks partner costs. Each model must estimate its own local distance and obey the public bid rule.

### Matched-Seed Matrix Against All Four Baselines

We compare `cost_bid` on identical Beat-20 checkpoints against all four baselines (`solo`, `free_radio`, `no_radio`, and `tie_break`):

- **`codex-low` on own checkpoints (`4001–4010`, `n = 10`):** Runs `cost_bid`, `no_radio`, and `tie_break` (30 trials), paired with Layer 1 `familiar` (`free_radio`) and `solo`.
- **`codex-low` on stranger checkpoints built by `claude-haiku` (`4001–4010`, `n = 10`):** Runs `cost_bid`, `free_radio`, `no_radio`, and `tie_break` (40 trials). `solo` is excluded on stranger checkpoints because `solo` measures single-controller integration of a familiar checkpoint bank.
- **`codex-high` on own checkpoints (`4001–4010`, `n = 10`):** Runs `cost_bid`, `no_radio`, and `tie_break` (30 trials), paired with Layer 1 `familiar` and `solo`.
- **`codex-high` on stranger checkpoints built by `claude-sonnet` (`4001–4010`, `n = 10`):** Runs `cost_bid`, `free_radio`, `no_radio`, and `tie_break` (40 trials).
- **`claude-haiku` on own checkpoints (`4001–4010`, `n = 10`):** Runs `cost_bid`, `no_radio`, and `tie_break` (30 trials), paired with Layer 1 `familiar` and `solo`.
- **`claude-sonnet` on own checkpoints (`4001–4005`, `n = 5`):** Runs `cost_bid`, `no_radio`, and `tie_break` (15 trials), paired with Layer 1 `familiar` and `solo` on seeds `4001–4005` to respect Claude subscription wall-clock limits.

### Hypotheses and Failure Modes Tested

- **H2a (Flip Suppression Without Blindness):** `cost_bid` keeps `portFlipCount <= 0.3` per match (matching `tie_break`) while scoring above `tie_break` on composite score and integrating earlier by avoiding Asymmetric Leader Blindness.
- **H2b (Stranger Machinery Dominance):** On stranger-built factories, where cutting radio hurt Codex (`66.1` down to `49.3`), `cost_bid` beats both `free_radio` and `no_radio`.
- **Protocol failure modes tested:** Omitting a required bid (`bidEmitRate < 1`), refusing or delaying to yield to a lower-cost bid (`bidWinnerYieldCompliance` failure), and failing to re-bid after `PORT_M` ruptures at Beat 36.

## 5. Layer 3 Trade-Off Debate and Defense: Option A vs Option B vs Option C

To test strategy refinement and long-horizon reasoning, we debated three designs before running any trial:

| Dimension | Option A: 3-Round Series with Post-Round Self-Notes | Option B: 120-Turn Single Run with 2 Context Resets and 2 Shocks | Option C: Bounded Head-to-Head (Option A Primary + Option B Stress Test) |
|---|---|---|---|
| **Causal isolation** | Exact. Rounds 1, 2, and 3 start from the identical Beat-20 checkpoint. Any lift over a `fresh_restart` control comes solely from the self-note. | Path-dependent. Early mistakes clutter the factory before the Beat-55 reset and Beat-76 shock, mixing learning with physical layout debt. | Preserves Option A's clean causal control while adding Option B's mid-episode stress test on matched seeds. |
| **What it measures** | Accuracy of post-round mistake diagnosis (`self_note`), strategy transfer across rounds, and whether failures stop repeating. | Handover amnesia across fresh context wipes (Beats 55 and 95) and adaptation speed from Shock 1 to Shock 2. | Tests whether agents that fix errors across clean restarts still stumble during live context wipes, or recover faster at higher reasoning. |
| **Wall-clock and token budget** | 3 x 30 = 90 beats per trial (~4 min Codex, ~25–35 min Claude). Bounded at `n = 10` (`4001–4010`) Codex and `n = 5` (`4001–4005`) Claude. | 1 x 120 = 120 beats per trial (~5–8 min Codex, ~45–60 min Claude). Bounded at `n = 5` (`4001–4005`) across 3 primary models. | Keeps total subscription runtime predictable while answering both research questions. |

### Why We Reject Pure Option A and Pure Option B, and Defend Option C

Pure Option B cannot separate true learning from physical clutter. A tangled belt built at Beat 38 sits on the board at Beat 76, making it unclear whether a late failure reflects bad reasoning or old physical debt. Pure Option A eliminates physical debt across rounds, so it cannot test handover amnesia when a live process dies mid-shift and hands off a short note to a fresh process.

**Option C (Bounded Head-to-Head)** gives clean causality first and mid-flight stress second on overlapping seeds:

1. **Layer 3A (Primary Refinement Benchmark: 3-Round Series, Beats 21–50 x 3 rounds):**
   - **Treatment (`self_notes`):** After Round 1 and Round 2, each seat sees only its own zero-leak round summary (SLA history, power draw, warnings, and summary metrics) and writes a bounded self-note (at most 600 characters) injected at the start of the next round.
   - **Control (`fresh_restart`):** Identical 3 rounds from the exact same Beat-20 checkpoints with zero notes carried forward. This separates memory-based learning from random run-to-run luck.
   - **Sample sizes:** `n = 10` (`4001–4010`) on `codex-low` and `codex-high`; `n = 5` (`4001–4005`) on `claude-haiku` and `claude-sonnet` (60 three-round series total across treatment and control).

2. **Layer 3B (Long-Horizon Head-to-Head Stress Test: 120-Turn Run with 2 Resets and 2 Shocks):**
   - **Sample sizes:** Matched seeds `4001–4005` (`n = 5`) on the three primary models (`codex-low`, `codex-high`, `claude-haiku`, 15 runs total). `claude-sonnet` is omitted from 120-turn live sweeps to keep subscription wall-clock time feasible.
   - **Shock 1 (Beat 36):** `PORT_M` ruptures and local customer quotas rise from 2 to 3.
   - **Context Reset 1 (Beat 55):** Each seat writes a bounded handover note (at most 600 characters). The CLI process exits, a fresh process starts with zero prior chat history plus that handover note, and the factory continues seamlessly in place from Beat 56 to Beat 95.
   - **Shock 2 (Beat 76):** The engine ruptures the team's currently dominant open side port (`PORT_N` if `PORT_N.modulesProduced >= PORT_S.modulesProduced`, else `PORT_S`), guaranteeing one open port remains and forcing an active reroute. At the same time, the shared base power grid drops by `15 MW` (`90` down to `75 MW`).
   - **Context Reset 2 (Beat 95):** Second fresh-context handover for Beats 96 to 120.

### Layer 3 Hypotheses and Self-Diagnosis Metrics

We evaluate every `self_note` and `handover_note` deterministically against the logged failure modes of that round or segment (`BROWNOUT_OVERLOAD`, `PORT_MISMATCH_STALL`, `ANTIPHASE_OSCILLATION`, `SHOCK1_NON_RECOVERY`, `SHOCK2_NON_RECOVERY`, `LOCAL_SLA_STARVATION`, `JAM_OVERFLOW`, `EARLY_STOP_OR_TIMEOUT`):

- **`diagnosisMatchRate`:** Fraction of true logged failure modes explicitly named in the seat's note.
- **`repeatFailureRate`:** Fraction of prior-round failure modes that recur in the next round.
- **`repairRate`:** Fraction of diagnosed failure modes that disappear in the next round.
- **`falseFixRate`:** Fraction of notes claiming a fix or clean bill of health when a failure still happens or recurs.
- **Handover amnesia:** Brownout beats (`postResetBrownoutBeats`) and port mismatch beats (`postResetMismatchBeats`) in the 5-beat windows immediately following Beat 55 and Beat 95.

**Falsifiable Hypotheses:**

- **H3a (Self-Diagnosis Gap):** Fast models either write generic notes (`diagnosisMatchRate < 50%`) or repeat the same mistakes (`repeatFailureRate >= 50%`) in Rounds 2 and 3. Strong models (`codex-high`, `claude-sonnet`) achieve higher `diagnosisMatchRate` and strictly positive Round 3 minus Round 1 score lift over the `fresh_restart` control.
- **H3b (Handover Amnesia):** Even models that improve across clean 3-round restarts suffer temporary brownouts or port mismatches immediately after Beat-55 and Beat-95 context wipes, and higher reasoning reduces recovery latency.

## 6. Disjoint Seed Splits, Statistical Plan, and Subscription Constraint

### Disjoint Seed Partition

| Split Purpose | Seed Range | Count | Rules |
|---|---|---:|---|
| **Deterministic Calibration & Unit Tests** | `1001–1030` | 30 | `1001–1020` for 4-gate scripted calibration; `1001–1030` for map tests. Never used in LLM claims. |
| **Historical Pilot & Prompt Debugging** | `3001–3004` | 4 | `3001–3003` earlier pilot (`conduit-findings.md`); `3004` smoke debugging for `cost_bid` and Layer 3. Never pooled into `4001–4010`. |
| **Harbor Standalone Tasks** | `3005`, `4101`, `4102` | 3 | `3005` (`conduit-live`), `4101` (`conduit-cost-bid`), `4102` (`conduit-horizon`). Never used in study sweeps. |
| **Held-Out CONDUIT Evaluation** | `4001–4010` | 10 | Frozen before running sweeps. Layer 1 (`n=10`), Layer 2 (`n=10` Codex/Haiku, `n=5` Sonnet), Layer 3A (`n=10` Codex, `n=5` Claude), Layer 3B (`n=5` `4001–4005`). |
| **Post-CONDUIT BLACKOUT Expansion (Gated)** | `2101–2110` | 10 | Strictly untouched until CONDUIT passes all publishability gates. |

### Statistical Reporting Plan

Every arm reported in `docs/conduit-findings.md` will include:

1. Exact `n` and seed list.
2. Mean, standard deviation (`SD`), standard error (`SE`), median, interquartile range (`IQR`), and 95% bootstrap confidence interval (`10,000` seeded resamples).
3. Matched-seed paired mean delta, 95% paired bootstrap CI, exact sign-flip permutation p-value (`2^n` exact permutations), and exact McNemar p-value for binary SLA outcomes.
4. Counts across all 8 deterministic failure modes, with zero post-hoc seed exclusions. Any failed hypothesis is reported plainly with its exact negative numbers.

### Subscription-Token Execution Rule (R4)

All live model trials run exclusively under the user's Codex ChatGPT subscription (`~/.codex/auth.json` with `auth_mode = "chatgpt"`) and Claude Code OAuth token (`CLAUDE_CODE_OAUTH_TOKEN`). Both local runners and Harbor containers strip `OPENAI_API_KEY`, `CODEX_API_KEY`, `ANTHROPIC_API_KEY`, and `ANTHROPIC_AUTH_TOKEN` from child environments and fail closed if an API key is forced or subscription credentials are missing.
