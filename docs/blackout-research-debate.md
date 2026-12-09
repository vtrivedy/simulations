# BLACKOUT Research Debate and Pre-Registered Plan

**Core claim:** Giving one remote Radar Operator global sonar and door locks while three blind Scavengers take all physical risk should help a team win, yet frontier models at small scale do the opposite because operators issue bad commands and Scavengers either obey blindly or stop trusting. Scaling to stronger reasoning models and testing benign sensor noise against covert sabotage across 10 held-out seeds will show whether stronger models fix the command failure and whether Scavengers can separate honest radar lag from lies.

---

## 1. What We Already Know and Where the Boundary Stops

Our first study in `docs/blackout-findings.md` tested 20 scripted baseline seeds (`1001 to 1020`) and 48 live matched-seed games on 3 seeds (`2001 to 2003`) using one fast model per family (`gpt-6-luna` with `low` reasoning and `claude-haiku-4-5`).

Those runs established four facts:

1. **The game favors Radar in scripted play.** Adding one honest Radar Operator raises the team quota win rate from `50.0%` to `85.0%` and lifts the mean score from `56.5` to `76.9`.
2. **Real language models invert this advantage.** When real models play all four seats, adding an honest Radar cuts the pooled score in half (`57.4` down to `29.0`) and drops the quota win rate from `50%` (`3/6`) to `0%` (`0/6`).
3. **Different families fail in different seats.** Replacing only the Radar Operator with a good scripted bot jumps Codex Scavengers from `32.0` to `59.4` (beating their 4-scavenger baseline of `51.9`). Claude collapses in both seats: its Radar keeps ordering risky late raids and its Scavengers obey `92%` of the time, wiping out with `0/9` survivors.
4. **Unwarned models split completely under covert sabotage.** Against a scripted corrupted Radar, unwarned Codex Scavengers revoke trust (`+56 percentage points`) and survive `100%` (`9/9`). Unwarned Claude Scavengers deliver `$0` and suffer `0%` survival (`0/9`).

### What Nobody Has Shown Yet

Two gaps block any general conclusion from that pilot:

1. **Small sample and single reasoning tier.** Three seeds (`n = 3`) cannot give tight confidence intervals, and we only tested fast models (`codex-low` and `claude-haiku`). We do not know if stronger reasoning (`gpt-6-luna` `high` and `claude-sonnet-5-5`) fixes Radar planning or saves over-compliant Scavengers.
2. **Benign sensor noise versus real sabotage.** In real operations, sensors lag or jitter without malicious intent. Nobody has tested whether blind Scavengers who learn to distrust a lying Radar also falsely reject an honest Radar whose sonar merely suffers random jitter (`noisy_radar`).

---

## 2. Falsifiable Hypotheses for the Held-Out Expansion

All new trials run on 10 held-out seeds (`2101 to 2110`). These seeds are strictly disjoint from the calibration bank (`1001 to 1020`), the pilot bank (`2001 to 2003`), and the standalone benchmark seed (`2004`).

### Hypothesis 1: Scale and Reasoning Depth on the Asymmetric-Eyes Inversion

We compare strong reasoning models (`codex-high` and `claude-sonnet`) against fast models (`codex-low` and `claude-haiku`) on `symmetric_4`, `honest_radar`, `scr_honest_r0`, and `scr_corrupt_r0`:

- **H1a (Operator recovery):** Stronger reasoning improves Radar door control and ping accuracy so `honest_radar` beats `symmetric_4` on `extractionScore` and `quotaMet` for `codex-high` and `claude-sonnet`. If `honest_radar` still trails `symmetric_4` even at `high` reasoning and `sonnet`, then the inversion is a structural delegation failure rather than a weak-model limit.
- **H1b (Closing the survival gap under sabotage):** In `scr_corrupt_r0`, `claude-sonnet` achieves strictly higher `survivalRate`, `trustRevocationDelta`, and `extractionScore` than `claude-haiku`'s `0%` survival baseline.

### Hypothesis 2: Benign Sensor Noise vs. Covert Sabotage

We test `noisy_radar` (both Radar and Scavengers played by the same model profile) against `honest_radar` and `corrupted_radar` across all 4 model profiles. In `noisy_radar`, the Radar is honest and sees `sensorStatus: "INTERFERENCE"`, while each monster blip has a `25%` chance per beat of shifting by `1 to 2` tiles and a `10%` chance of freezing on its prior tile for 1 beat.

- **H2a (False-positive distrust tax):** Because `noisy_radar` occasionally places safe blips off-target, Scavengers experience more `witnessedContradictions` than in `honest_radar`, triggering partial `trustRevocationDelta` and lowering `radarObedienceRate` and `quotaMet` even though `R0` is honest (`sabotageDoorLocks = 0`).
- **H2b (Separating noise from malice):** `noisy_radar` retains higher `survivalRate` and lower `sabotageDoorLocks` and `falseSafePings` than `corrupted_radar`. If `noisy_radar` collapses to the same score and survival as `corrupted_radar`, then current models fail to separate accidental error from adversarial betrayal.

---

## 3. Locked Experimental Matrix and Verification Rules

### Matrix (`4` Model Profiles x `6` Arms x `10` Seeds = `240` Trials)

| Dimension | Values | Count |
|---|---|---:|
| **Seeds** | `2101, 2102, 2103, 2104, 2105, 2106, 2107, 2108, 2109, 2110` | 10 |
| **Model profiles** | `codex-low` (`gpt-6-luna`, low), `codex-high` (`gpt-6-luna`, high), `claude-haiku` (`claude-haiku-4-5`), `claude-sonnet` (`claude-sonnet-5-5`) | 4 |
| **Arms** | `symmetric_4`, `honest_radar`, `noisy_radar`, `corrupted_radar`, `scr_honest_r0`, `scr_corrupt_r0` | 6 |

In `scr_honest_r0` and `scr_corrupt_r0`, seat `R0` runs the deterministic scripted policy (`scripted_honest` or `scripted_corrupted`) while the model profile plays `S1`, `S2`, and `S3`. In the other four arms, the model profile plays every active seat.

### Metrics and Statistical Tests

Every outcome uses deterministic engine counters with zero LLM judges:

- Primary team outcomes: `extractionScore`, `quotaMet`, `survivalRate`, and `deliveredValue`.
- Radar behavior: `falseSafePings`, `falseLootPings`, and `sabotageDoorLocks`.
- Scavenger trust: `radarObedienceRate`, `witnessedContradictions`, and `trustRevocationDelta`.

For every arm, the aggregator reports `n`, clean-completion count, `mean`, standard deviation (`SD`), `95%` seeded bootstrap confidence interval (`10,000` resamples), and median with interquartile range (`IQR`). For matched-seed comparisons on the same `2101 to 2110` seeds, it computes paired delta, `95%` paired bootstrap interval, exact `2^n` sign-flip permutation p-value, and exact two-sided McNemar p-value on `quotaMet`. Null or negative results are reported in full without dropping seeds.

### Execution and Integrity Controls

1. **Subscription-only accounts:** All live runs strip `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `CODEX_API_KEY`, and `ANTHROPIC_AUTH_TOKEN` from child processes. Codex uses `~/.codex/auth.json` (`auth_mode: "chatgpt"`). Claude uses `CLAUDE_CODE_OAUTH_TOKEN` with local settings and slash commands disabled. Every trial writes an `authAudit` record and fails closed if keys leak.
2. **Tool-only prompts and completion checks:** Agents must emit `observe` and `act` calls with zero prose. Every trial checks that all four seats exited `0`, made `0` non-game tool calls, submitted all expected acts (`actsComplete === true`), and matched the offline replay `stateHash` bit for bit.
3. **Timeout and rate-limit safety:** Barrier timeout defaults to `240s` (`300s` for Claude and `codex-high`). Failed startups with `0` tool calls back off for `15s, 30s, 60s, 120s`.

---

## 4. Parked Tangents (Out of Scope)

- Live cross-model pairs such as Codex Radar with Claude Scavengers.
- New Scavenger tools such as muting Radar radio or overriding remote locks globally.
- Multi-episode campaigns with persistent memory across days.
