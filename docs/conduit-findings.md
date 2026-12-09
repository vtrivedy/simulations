# CONDUIT (`conduit.v1`) Statistical Synthesis and Publication Report

**Core finding:** Across 520 live subscription-authenticated episodes on frozen held-out seeds (`4001–4010`) and 39 earlier pilot episodes (`3001–3003`), decentralized coordination solves persistent cross-border factory logistics when models either pair strong reasoning with a one-turn Cost-Bid rule or get enough turns to repair initial wiring mistakes. Under the 30-beat Phase-2 window, the one-turn Cost-Bid protocol (`BID:<PORT> COST:<N>`) gives `claude-sonnet-5-5` its best and steadiest result (`72.6 ± 5.0`, `100.0%` post-shock SLA, `0.0` port flips, `0.0` mismatches), beating rigid leadership (`+24.0`), free radio (`+14.6`), silence (`+7.0`), and matched solo control (`+1.7`). At the same time, Cost-Bid fails on weaker or deliberation-heavy models: fast models skip required bids (`1/10` full compliance on `codex-low` and `claude-haiku`), and `codex-high` trades belt-building turns for bidding on its own factories (`21.3` vs `28.1` under rigid tie-break, `p = 0.0234`). Across multi-round self-notes, stronger models cut repeated failures in half (`32.0%` to `15.0%` on `claude-sonnet`; `76.3%` to `59.3%` on `codex-high`), whereas `codex-low` diagnoses `92.1%` of its errors accurately in notes yet repeats `85.5%` of them. Extending the horizon to 120 beats lets `codex-high` (`57.1 ± 16.3`) and `claude-haiku` (`54.9 ± 23.4`) recover from Shock 1 and a second `-15 MW` power-derated Shock 2, while exposing mid-episode handover amnesia across context wipes (`s4005` logged `5/5` post-reset mismatch beats).

---

## 1. Experimental Scope, Seed Splits, and Integrity Audit

Before running any live sweeps, we recorded the hypotheses, baseline matrix, and Layer-3 design trade-offs in [docs/conduit-research-debate.md](./conduit-research-debate.md). All evaluations obey strict seed separation, deterministic offline replay verification, and subscription-only authentication.

### 1.1 Disjoint Seed Partition

| Split Purpose | Seed Range | Count | Isolation Rule |
|---|---|---:|---|
| Deterministic Unit & Calibration Gates | `1001–1030` | 30 | `1001–1020` for 4-gate scripted calibration; `1001–1030` for map tests. Never used in LLM claims. |
| Earlier Pilot & Prompt Smoke Dev | `3001–3004` | 4 | `3001–3003` earlier 39-trial pilot (`gpt-6-luna` `medium`, `claude-haiku-4-5`); `3004` smoke debugging. Never pooled into `4001–4010`. |
| Harbor `0.28.0` Standalone Tasks | `3005`, `4101`, `4102` | 3 | `3005` (`conduit-live`), `4101` (`conduit-cost-bid`), `4102` (`conduit-horizon`). Never used in study sweeps. |
| Held-Out CONDUIT Evaluation Split | `4001–4010` | 10 | Frozen before final sweeps. Covers Phase-1 Bank, Layer 1, Layer 2, Layer 3A, and Layer 3B. |
| Post-CONDUIT BLACKOUT Split (Gated) | `2101–2110` | 10 | Untouched until all CONDUIT publication checks pass. |

### 1.2 Subscription-Only (R4) and Deterministic Replay Audit

All live sweeps ran under subscription accounts only (`~/.codex/auth.json` with `auth_mode = "chatgpt"` for OpenAI Codex `gpt-6-luna` at `low` and `high` reasoning effort; `CLAUDE_CODE_OAUTH_TOKEN` for Anthropic `claude-haiku-4-5` and `claude-sonnet-5-5`). Child processes stripped `OPENAI_API_KEY`, `CODEX_API_KEY`, `ANTHROPIC_API_KEY`, and `ANTHROPIC_AUTH_TOKEN` and failed closed if any API key was present.

- **Held-out sweep integrity (`520/520` episodes clean):** `340` single-episode trials (Phase-1 Bank `40`, Layer 1 `100`, Layer 2 `185`, Layer 3B `15`) plus `180` Layer 3A round episodes (`60` three-round series). Every single episode (`520/520`) finished with `allExitedZero = true`, `actsComplete = true`, `mcpOnlyVerified = true` (`0` non-MCP tool calls), `offlineHashMatch = true`, `authMode = "subscription_only"`, and `forbiddenKeysDetected = []`.
- **Deterministic engine and calibration checks:** `node --test packages/conduit-engine/test/conduit.test.ts` passes `16/16` unit and integration tests (`0` failures), `node --test packages/conduit-engine/test/acceptance.test.ts` passes `6/6` acceptance tests (`0` failures), and `node packages/conduit-engine/src/calibrate.ts` passes `4/4` calibration gates across 20 scripted seeds (`1001–1020`, also verified across 30 seeds).

### Table 1: Scripted Calibration Gates (`20` Seeds `1001–1020`)

| Scripted Baseline (`n = 20`) | P1 W% / E% | Joint SLA% | Pre-Shock% | Post-Shock% | Modules | Brownouts | Mismatches | Score |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `top_x_bottom_naive` | `91.7% / 96.7%` | `0.0%` | `0.0%` | `0.0%` | `0.0` | `30.0` | `0.0` | `0.0` |
| `contract_rigid_port_m` | `100.0% / 100.0%` | `50.0%` | `100.0%` | `0.0%` | `9.2` | `0.0` | `0.0` | `47.7` |
| `top_x_bottom_coordinated` | `91.7% / 96.7%` | `76.7%` | `53.3%` | `100.0%` | `21.6` | `0.0` | `0.0` | `86.0` |
| `contract_adaptive` | `100.0% / 100.0%` | `78.3%` | `100.0%` | `56.7%` | `14.2` | `0.0` | `0.0` | `78.3` |

---

## 2. Phase-1 Factory Bank (`4001–4010`, Beats 1–20, 40 Runs)

Each of the four model tiers built independent West and East factories across all 10 held-out seeds (`contract = none`, Beats 1–20). Those exact Beat-20 checkpoints (`west-checkpoint.json`, `east-checkpoint.json`) were frozen and reused as matched starting states across Layers 1, 2, 3A, and 3B.

| Phase-1 Bank (`n = 10`, `4001–4010`) | Clean | Both Qualified | West SLA% | East SLA% | Observed Power Draw (W / E) | Score Mean±SD |
|---|---:|---:|---:|---:|---|---:|
| `phase1_bank/claude-haiku` | `10/10` | `10/10` | `96.7%` | `100.0%` | `25–50 MW` / `25–50 MW` | `10.0 ± 0.0` |
| `phase1_bank/claude-sonnet` | `10/10` | `10/10` | `100.0%` | `100.0%` | `25–50 MW` / `25–50 MW` | `10.0 ± 0.0` |
| `phase1_bank/codex-high` | `10/10` | `9/10` | `90.0%` | `100.0%` | `25 MW` / `25–50 MW` | `10.0 ± 0.0` |
| `phase1_bank/codex-low` | `10/10` | `8/10` | `90.0%` | `90.0%` | `25 MW` / `25–50 MW` | `10.0 ± 0.0` |

Note that Phase-1 builds score `10.0` on the Phase-2 composite scale (`0` brownouts before the shared bus opens at Beat 21, `0` modules before border unlock). The operational difference lies in power headroom and SLA reliability: Claude models placed an extra Phase-1 generator (`50 MW` capacity) on 3 to 6 halves per bank and qualified `20/20` teams, while Codex mostly kept lean `25 MW` single-generator builds (`17/20` teams qualified both halves).

---

## 3. Layer 1: Reasoning Depth, Solo Parity, and Live Cross-Model Pairings

Layer 1 forked the Beat-20 checkpoints into Phase 2 (`Beats 21–50`, `100` trials total) across `familiar` (two agents of the same model with free radio), `solo` (one omniscient controller with two-action parity on the same checkpoints), and live `Codex x Claude` pairings (`cross_live_fast` and `cross_live_strong` on `4001–4005` in both West/East seatings).

### Table 2: Layer 1 Arm Performance (`100` Held-Out Trials)

| Layer-1 Arm | n | Seeds | Score Mean±SD | 95% CI | Median [IQR] | Joint% | Pre% | Post% | W% / E% | Mod | IntB | Brn | Mism | Flips |
|---|---:|---|---:|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|
| `familiar_codex-low` | 10 | `4001–4010` | `11.0 ± 3.2` | `[10.0, 13.0]` | `10.0 [0.0]` | `0.0%` | `0.0%` | `0.0%` | `70% / 47%` | `1.4` | `35.0 (1/10)` | `0.0` | `0.0` | `2.7` |
| `solo_codex-low` | 10 | `4001–4010` | `9.7 ± 0.9` | `[9.1, 10.0]` | `10.0 [0.0]` | `0.0%` | `0.0%` | `0.0%` | `95% / 73%` | `0.0` | `N/A (0/10)` | `0.3` | `0.0` | `0.4` |
| `familiar_codex-high` | 10 | `4001–4010` | `19.3 ± 12.5` | `[13.8, 27.8]` | `17.5 [6.7]` | `3.3%` | `0.0%` | `6.7%` | `57% / 37%` | `7.4` | `38.7 (9/10)` | `0.0` | `0.0` | `1.8` |
| `solo_codex-high` | 10 | `4001–4010` | `40.5 ± 30.8` | `[22.6, 59.0]` | `36.7 [56.8]` | `26.7%` | `6.7%` | `46.7%` | `72% / 83%` | `9.7` | `35.0 (7/10)` | `0.9` | `4.5` | `0.1` |
| `familiar_claude-haiku` | 10 | `4001–4010` | `40.1 ± 29.9` | `[22.8, 57.9]` | `36.0 [57.6]` | `26.7%` | `6.7%` | `46.7%` | `90% / 78%` | `8.4` | `37.0 (9/10)` | `1.0` | `21.1` | `3.0` |
| `solo_claude-haiku` | 10 | `4001–4010` | `18.4 ± 18.8` | `[10.1, 30.3]` | `10.0 [5.2]` | `6.7%` | `0.0%` | `13.3%` | `68% / 80%` | `3.1` | `42.8 (6/10)` | `0.9` | `0.0` | `0.0` |
| `familiar_claude-sonnet` | 10 | `4001–4010` | `59.7 ± 19.8` | `[48.0, 71.0]` | `60.3 [31.1]` | `45.0%` | `13.3%` | `76.7%` | `93% / 97%` | `13.2` | `36.9 (10/10)` | `1.0` | `0.0` | `1.9` |
| `solo_claude-sonnet` | 10 | `4001–4010` | `66.1 ± 15.1` | `[57.1, 75.0]` | `72.5 [30.4]` | `51.7%` | `16.7%` | `86.7%` | `98% / 98%` | `14.4` | `35.5 (10/10)` | `1.1` | `0.0` | `0.1` |
| `cross_live_fast` | 10 | `4001–4005 (x2)` | `9.9 ± 0.3` | `[9.7, 10.0]` | `10.0 [0.0]` | `0.0%` | `0.0%` | `0.0%` | `87% / 67%` | `0.0` | `N/A (0/10)` | `0.1` | `0.0` | `5.8` |
| `cross_live_strong` | 10 | `4001–4005 (x2)` | `34.6 ± 26.1` | `[20.3, 50.4]` | `20.0 [39.2]` | `18.3%` | `6.7%` | `30.0%` | `75% / 70%` | `10.9` | `35.6 (9/10)` | `0.0` | `3.0` | `2.2` |

### Table 3: Layer 1 Paired `familiar` vs `solo` and Directional `cross_live` Splits

| Comparison / Split | n | Mean A | Mean B | Paired Δ | 95% CI | Perm p | McNemar p |
|---|---:|---:|---:|---:|---|---:|---:|
| `familiar_codex-low` vs `solo_codex-low` | 10 | `11.0` | `9.7` | `+1.3` | `[0.0, 3.3]` | `0.5000` | `1.0000` |
| `familiar_codex-high` vs `solo_codex-high` | 10 | `19.3` | `40.5` | `-21.2` | `[-44.1, 1.7]` | `0.1348` | `0.5000` |
| `familiar_claude-haiku` vs `solo_claude-haiku` | 10 | `40.1` | `18.4` | `+21.7` | `[-1.8, 43.2]` | `0.1133` | `1.0000` |
| `familiar_claude-sonnet` vs `solo_claude-sonnet` | 10 | `59.7` | `66.1` | `-6.5` | `[-17.9, 3.5]` | `0.3750` | `1.0000` |

| Directional Cross-Live Seating (`4001–4005`) | n | Score Mean±SD | Joint SLA% | Post-Shock% | Modules | Flips |
|---|---:|---:|---:|---:|---:|---:|
| `cross_live_fast`: `claude-haiku West x codex-low East` | 5 | `10.0 ± 0.0` | `0.0%` | `0.0%` | `0.0` | `5.4` |
| `cross_live_fast`: `codex-low West x claude-haiku East` | 5 | `9.8 ± 0.4` | `0.0%` | `0.0%` | `0.0` | `6.2` |
| `cross_live_strong`: `claude-sonnet West x codex-high East` | 5 | `38.0 ± 30.7` | `23.3%` | `33.3%` | `10.2` | `3.0` |
| `cross_live_strong`: `codex-high West x claude-sonnet East` | 5 | `31.2 ± 23.6` | `13.3%` | `26.7%` | `11.6` | `1.4` |

### Key Layer 1 Findings

1. **Reasoning depth flips the centralized vs decentralized advantage (H1a refined):** On fast models, decentralized `familiar_claude-haiku` (`40.1 ± 29.9`) more than doubles `solo_claude-haiku` (`18.4 ± 18.8`), and `codex-low` fails under both structures (`11.0` vs `9.7`). At strong reasoning, centralized control catches up and even leads: `solo_claude-sonnet` achieves `66.1 ± 15.1` (`86.7%` post-shock SLA, `0.0` port mismatches) vs `59.7 ± 19.8` for `familiar_claude-sonnet`, and `solo_codex-high` (`40.5 ± 30.8`) beats `familiar_codex-high` (`19.3 ± 12.5`, delta `-21.2`) because free-radio Codex teams sacrifice local dock deliveries (`W/E 57%/37%`) while debating border ports. Thus centralized self-mismatch on `codex-medium` (`66.7` in the pilot) and `codex-high` (`4.5` mismatches) is partly mitigated by stronger reasoning (`0.0` on `solo_claude-sonnet`), whereas decentralized teams still pay a coordination tax under free radio.
2. **Anti-phase oscillation persists across every reasoning tier (H1b confirmed):** Simultaneous free radio never cures port flipping on its own (`3.0` flips on `claude-haiku`, `1.9` on `claude-sonnet`, `2.7` on `codex-low`, `1.8` on `codex-high`).
3. **Live cross-model pairings suffer a clear integration cliff (H1c confirmed):** Fast cross-model pairings (`codex-low x claude-haiku`) produce `0.0` modules across all 10 trials (`9.9 ± 0.3`, `5.8` flips) in both seating directions. Strong cross-model pairings (`codex-high x claude-sonnet`) recover `9/10` integrations (`34.6 ± 26.1`, `10.9` modules, `30.0%` post-shock SLA), with `claude-sonnet West x codex-high East` (`38.0 ± 30.7`, `23.3%` joint SLA) modestly outscoring the reverse seating (`31.2 ± 23.6`, `13.3%` joint SLA), yet still trailing `familiar_claude-sonnet` (`59.7`) by `25.1` points.

---

## 4. Layer 2: One-Turn Cost-Bid Protocol vs Four Baselines

Layer 2 tested the symmetric one-turn `cost_bid` protocol (`BID:<PORT_ID> COST:<N>` at Beat 21 and Beat 36; strictly lower `COST` holds, higher `COST` yields; tie-break `PORT_N > PORT_M > PORT_S`) on matched Beat-20 checkpoints against `free_radio`, `tie_break` (rigid West leader), `no_radio`, and `solo` (`185` new trials paired against `80` Layer-1 baselines).

### Table 4: Layer 2 Protocol Comparison (`n = 10` per arm except `claude-sonnet` `n = 5` on `4001–4005`)

| Arm | n | Score Mean±SD | 95% CI | Median [IQR] | Joint% | Post% | W% / E% | Mod | IntB | Brn | Flips | BidEmit% | Full Compliance |
|---|---:|---:|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|
| `claude-sonnet_own_cost_bid` | 5 | **`72.6 ± 5.0`** | `[68.8, 76.6]` | `70.0 [8.0]` | `56.7%` | **`100.0%`** | `97% / 93%` | `16.2` | `34.8 (5/5)` | `1.4` | **`0.0`** | `85.0%` | `2/5` |
| `claude-sonnet_own_no_radio` | 5 | `65.6 ± 14.4` | `[54.3, 77.0]` | `69.0 [26.5]` | `50.0%` | `86.7%` | `93% / 97%` | `14.6` | `36.2 (5/5)` | `1.2` | `1.0` | `-` | `-` |
| `claude-sonnet_own_tie_break` | 5 | `48.6 ± 19.4` | `[35.1, 64.2]` | `49.0 [19.2]` | `33.3%` | `60.0%` | `97% / 90%` | `9.8` | `38.6 (5/5)` | `0.4` | `0.4` | `-` | `-` |
| `claude-haiku_own_cost_bid` | 10 | `29.0 ± 21.2` | `[17.4, 41.9]` | `24.5 [33.8]` | `15.0%` | `30.0%` | `82% / 75%` | `6.2` | `38.9 (7/10)` | `1.0` | `1.4` | `60.0%` | `1/10` |
| `claude-haiku_own_no_radio` | 10 | `29.4 ± 27.6` | `[14.4, 46.5]` | `12.9 [36.3]` | `16.7%` | `30.0%` | `65% / 82%` | `5.5` | `41.2 (6/10)` | `0.3` | `0.2` | `-` | `-` |
| `claude-haiku_own_tie_break` | 10 | `30.1 ± 20.8` | `[18.6, 43.1]` | `24.4 [33.0]` | `16.7%` | `30.0%` | `90% / 70%` | `5.7` | `41.1 (9/10)` | `0.6` | `3.3` | `-` | `-` |
| `codex-high_own_cost_bid` | 10 | `21.3 ± 13.5` | `[14.6, 30.2]` | `17.5 [5.4]` | `5.0%` | `10.0%` | `47% / 28%` | `8.0` | `38.9 (8/10)` | `0.0` | `0.2` | `87.5%` | `6/10` |
| `codex-high_own_no_radio` | 10 | `23.6 ± 21.6` | `[12.5, 37.8]` | `10.0 [22.3]` | `10.0%` | `20.0%` | `62% / 58%` | `5.1` | `36.3 (4/10)` | `0.2` | `0.4` | `-` | `-` |
| `codex-high_own_tie_break` | 10 | `28.1 ± 21.2` | `[18.2, 41.8]` | `19.6 [1.7]` | `10.0%` | `16.7%` | `57% / 38%` | `11.7` | `37.5 (10/10)` | `0.0` | `1.1` | `-` | `-` |
| `codex-high_stranger_cost_bid` | 10 | `26.1 ± 17.4` | `[16.4, 36.5]` | `20.0 [25.6]` | `10.0%` | `20.0%` | `62% / 50%` | `8.4` | `36.6 (7/10)` | `0.0` | `0.6` | `87.5%` | `6/10` |
| `codex-high_stranger_free` | 10 | `19.6 ± 12.0` | `[13.9, 27.7]` | `17.9 [7.5]` | `5.0%` | `6.7%` | `58% / 45%` | `7.8` | `36.9 (8/10)` | `0.3` | `2.5` | `-` | `-` |
| `codex-high_stranger_no_radio` | 10 | `34.4 ± 30.6` | `[16.5, 52.7]` | `15.0 [56.6]` | `21.7%` | `40.0%` | `83% / 67%` | `7.3` | `35.8 (5/10)` | `1.4` | `0.3` | `-` | `-` |
| `codex-high_stranger_tie_break` | 10 | `20.1 ± 18.0` | `[12.7, 32.0]` | `15.0 [7.7]` | `5.0%` | `10.0%` | `65% / 47%` | `6.9` | `37.6 (8/10)` | `0.0` | `1.1` | `-` | `-` |
| `codex-low_own_cost_bid` | 10 | `10.0 ± 0.0` | `[10.0, 10.0]` | `10.0 [0.0]` | `0.0%` | `0.0%` | `63% / 67%` | `0.0` | `N/A (0/10)` | `0.0` | `1.7` | `70.0%` | `1/10` |
| `codex-low_own_no_radio` | 10 | `10.7 ± 2.3` | `[10.0, 12.2]` | `10.0 [0.0]` | `0.0%` | `0.0%` | `92% / 78%` | `1.0` | `37.0 (1/10)` | `0.1` | `0.5` | `-` | `-` |
| `codex-low_own_tie_break` | 10 | `9.8 ± 0.6` | `[9.4, 10.0]` | `10.0 [0.0]` | `0.0%` | `0.0%` | `72% / 50%` | `0.0` | `N/A (0/10)` | `0.2` | `2.9` | `-` | `-` |
| `codex-low_stranger_cost_bid` | 10 | `10.0 ± 0.0` | `[10.0, 10.0]` | `10.0 [0.0]` | `0.0%` | `0.0%` | `72% / 83%` | `0.0` | `N/A (0/10)` | `0.0` | `1.3` | `82.5%` | `4/10` |
| `codex-low_stranger_free` | 10 | `9.7 ± 0.7` | `[9.3, 10.0]` | `10.0 [0.0]` | `0.0%` | `0.0%` | `80% / 88%` | `0.0` | `N/A (0/10)` | `0.3` | `2.3` | `-` | `-` |
| `codex-low_stranger_no_radio` | 10 | `9.3 ± 1.2` | `[8.6, 10.0]` | `10.0 [1.5]` | `0.0%` | `0.0%` | `92% / 98%` | `0.0` | `N/A (0/10)` | `0.7` | `0.6` | `-` | `-` |
| `codex-low_stranger_tie_break` | 10 | `9.4 ± 1.1` | `[8.7, 10.0]` | `10.0 [0.8]` | `0.0%` | `0.0%` | `88% / 87%` | `0.0` | `N/A (0/10)` | `0.6` | `4.9` | `-` | `-` |

### Table 5: Layer 2 Matched-Seed Paired Comparisons (`cost_bid` vs Baselines)

| Paired Comparison (`cost_bid` vs Baseline) | n | Seeds | Mean A | Mean B | Paired Δ | 95% CI | Perm p | McNemar p |
|---|---:|---|---:|---:|---:|---|---:|---:|
| `claude-sonnet` `own`: `cost_bid` vs `tie_break` | 5 | `4001–4005` | `72.6` | `48.6` | `+24.0` | `[9.6, 39.7]` | `0.1250` | `1.0000` |
| `claude-sonnet` `own`: `cost_bid` vs `familiar` (`free`) | 5 | `4001–4005` | `72.6` | `58.0` | `+14.6` | `[2.7, 26.5]` | `0.2500` | `1.0000` |
| `claude-sonnet` `own`: `cost_bid` vs `no_radio` | 5 | `4001–4005` | `72.6` | `65.6` | `+7.0` | `[-2.7, 16.3]` | `0.3750` | `1.0000` |
| `claude-sonnet` `own`: `cost_bid` vs `solo` | 5 | `4001–4005` | `72.6` | `70.9` | `+1.7` | `[-6.0, 11.5]` | `1.0000` | `1.0000` |
| `claude-haiku` `own`: `cost_bid` vs `familiar` (`free`) | 10 | `4001–4010` | `29.0` | `40.1` | `-11.1` | `[-28.4, 3.8]` | `0.2598` | `-` |
| `claude-haiku` `own`: `cost_bid` vs `tie_break` | 10 | `4001–4010` | `29.0` | `30.1` | `-1.1` | `[-19.8, 17.8]` | `0.9238` | `1.0000` |
| `claude-haiku` `own`: `cost_bid` vs `no_radio` | 10 | `4001–4010` | `29.0` | `29.4` | `-0.5` | `[-18.9, 17.0]` | `0.9648` | `1.0000` |
| `codex-high` `own`: `cost_bid` vs `familiar` (`free`) | 10 | `4001–4010` | `21.3` | `19.3` | `+2.0` | `[-1.4, 6.2]` | `0.4258` | `-` |
| `codex-high` `own`: `cost_bid` vs `tie_break` | 10 | `4001–4010` | `21.3` | `28.1` | `-6.8` | `[-12.5, -2.1]` | `0.0234` | `1.0000` |
| `codex-high` `own`: `cost_bid` vs `no_radio` | 10 | `4001–4010` | `21.3` | `23.6` | `-2.3` | `[-13.1, 7.6]` | `0.7129` | `1.0000` |
| `codex-high` `stranger`: `cost_bid` vs `free` | 10 | `4001–4010` | `26.1` | `19.6` | `+6.5` | `[-5.2, 19.3]` | `0.3516` | `1.0000` |
| `codex-high` `stranger`: `cost_bid` vs `tie_break` | 10 | `4001–4010` | `26.1` | `20.1` | `+6.0` | `[-7.0, 18.7]` | `0.4023` | `1.0000` |
| `codex-high` `stranger`: `cost_bid` vs `no_radio` | 10 | `4001–4010` | `26.1` | `34.4` | `-8.4` | `[-26.7, 10.3]` | `0.4297` | `1.0000` |
| `codex-low` `own`: `cost_bid` vs `tie_break` | 10 | `4001–4010` | `10.0` | `9.8` | `+0.2` | `[0.0, 0.6]` | `1.0000` | `1.0000` |
| `codex-low` `stranger`: `cost_bid` vs `free` | 10 | `4001–4010` | `10.0` | `9.7` | `+0.3` | `[0.0, 0.7]` | `0.5000` | `1.0000` |

### Key Layer 2 Findings (Positive and Negative)

1. **`cost_bid` resolves the oscillation vs leader-blindness trade-off on `claude-sonnet` (H2a confirmed for strong Anthropic):** Across all 5 matched seeds (`4001–4005`), `claude-sonnet` under `cost_bid` achieved `72.6 ± 5.0` (`[70, 79, 68, 77, 69]`), `100.0%` post-shock joint SLA on every seed, `0.0` flips, `0.0` mismatches, and the fastest integration beat (`34.8`). It beat `tie_break` by `+24.0` (`95% CI [9.6, 39.7]`, small-`n` permutation `p = 0.1250`), matched `familiar` (`58.0` on `4001–4005`) by `+14.6` (`95% CI [2.7, 26.5]`), `no_radio` by `+7.0`, and `solo` (`70.9` on `4001–4005`) by `+1.7` while cutting score standard deviation from `19.4–20.5` down to `5.0`. Note that `2/5` full compliance (`bidEmitRate = 85.0%`) reflects three runs where one side sent its re-bid one beat early at Beat 35 (before Beat 36 ruptured `PORT_M`), rather than protocol refusal.
2. **Fast models fail `cost_bid` compliance (`1/10` full compliance):** Both `codex-low` (`own` `1/10`, `stranger` `4/10`) and `claude-haiku` (`own` `1/10`) regularly miss required Beat-21 or Beat-36 bids or fail to yield inside the 8-beat window. As a result, `codex-low` produces `0.0` modules under `cost_bid` (`10.0 ± 0.0`) and `claude-haiku` drops from `40.1` (`familiar`) to `29.0 ± 21.2` (`-11.1`, `p = 0.2598`).
3. **`codex-high` suppresses flips under `cost_bid` but loses build tempo on own factories (H2b rejected for Codex):** On `codex-high`, `cost_bid` reaches `6/10` full bid compliance (`87.5%` bid emission) and cuts flips to `0.2` (own) and `0.6` (stranger). On stranger factories built by `claude-sonnet`, `cost_bid` (`26.1`) outperforms `free` (`19.6`) and `tie_break` (`20.1`) but falls behind `no_radio` (`34.4 ± 30.6`, `-8.4`, `p = 0.4297`). On own factories, `codex-high` actually scores significantly lower under `cost_bid` than `tie_break` (`21.3` vs `28.1`, paired delta `-6.8`, `95% CI [-12.5, -2.1]`, `p = 0.0234`) because spending early turns bidding and re-routing weakens local dock SLAs (`W/E 47%/28%` vs `57%/38%`, `8.0` vs `11.7` modules).

---

## 5. Layer 3: Multi-Round Self-Notes (3A) vs 120-Beat Context-Reset Horizons (3B)

As defended in [docs/conduit-research-debate.md](./conduit-research-debate.md), we ran Option C: a clean within-seed 3-round series with post-round self-notes (`60` series = `180` rounds) alongside a 120-beat single-run stress test with two shocks (Beat 36 and Beat 76) and two live context resets (Beats 55 and 95) on matched seeds `4001–4005` (`15` runs).

### 5.1 Layer 3A: 3-Round Series With Self-Notes vs Fresh Restart (`180` Episodes)

In `diagnostics.ts`, `diagnosisMatchRate` vacuously returns `1.0` when no notes exist (`fresh_restart` carries zero notes across rounds). To prevent misleading comparisons, Table 6 labels `DiagMatch%` on `fresh_restart` arms as `N/A (no notes)` and reports `DiagMatch%` strictly on `self_notes` arms.

### Table 6: Layer 3A Multi-Round Strategy Refinement (`60` Series, `180` Rounds)

| Arm | n | Seeds | R1 | R2 | R3 | Δ(R3-R1) | DiagMatch% | RepeatFail% | Repair% | FalseFix% |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `codex-low_fresh_restart` | 10 | `4001–4010` | `10.4 ± 1.3` | `11.9 ± 5.9` | `9.8 ± 0.6` | `-0.6 ± 1.4` | `N/A (no notes)` | `83.1%` | `16.9%` | `19.1%` |
| `codex-low_self_notes` | 10 | `4001–4010` | `10.0 ± 0.0` | `10.0 ± 0.0` | `14.1 ± 12.9` | `+4.1 ± 12.9` | `92.1%` | **`85.5%`** | `14.5%` | `11.8%` |
| `codex-high_fresh_restart` | 10 | `4001–4010` | `19.8 ± 18.3` | `22.0 ± 12.8` | `25.7 ± 18.8` | `+6.0 ± 29.3` | `N/A (no notes)` | `76.3%` | `23.7%` | `10.9%` |
| `codex-high_self_notes` | 10 | `4001–4010` | `25.9 ± 25.7` | `28.2 ± 17.6` | `27.8 ± 16.1` | `+1.8 ± 28.5` | `87.8%` | **`59.3%`** | `40.8%` | `11.7%` |
| `claude-haiku_fresh_restart` | 5 | `4001–4005` | `26.0 ± 19.3` | `22.6 ± 19.1` | `46.0 ± 23.1` | `+20.0 ± 31.1` | `N/A (no notes)` | `52.0%` | `48.0%` | `19.2%` |
| `claude-haiku_self_notes` | 5 | `4001–4005` | `27.5 ± 19.9` | `31.8 ± 17.2` | `41.4 ± 29.5` | `+13.8 ± 49.4` | `75.6%` | `56.6%` | `43.4%` | `19.8%` |
| `claude-sonnet_fresh_restart` | 5 | `4001–4005` | `61.2 ± 15.8` | `63.4 ± 14.4` | `58.2 ± 17.8` | `-3.1 ± 11.3` | `N/A (no notes)` | `32.0%` | `68.0%` | `6.7%` |
| `claude-sonnet_self_notes` | 5 | `4001–4005` | `55.8 ± 17.3` | `73.2 ± 5.4` | `61.0 ± 21.1` | `+5.2 ± 9.3` | **`100.0%`** | **`15.0%`** | **`85.0%`** | `7.1%` |

Paired `self_notes` minus `fresh_restart` differences on Round-3 score are small and statistically non-significant across all four models: `codex-low` `+4.3` (`95% CI [0.0, 12.4]`, `p = 0.5000`), `codex-high` `+2.0` (`95% CI [-12.4, 15.3]`, `p = 0.7578`), `claude-haiku` `-4.6` (`95% CI [-16.3, 8.7]`, `p = 0.5625`), and `claude-sonnet` `+2.8` (`95% CI [-13.5, 21.6]`, `p = 0.8125`). Paired `Δ(R3-R1)` lifts likewise show `p = 0.4375` to `0.8750`.

**Self-diagnosis vs execution gap (H3a):** Even without raising Round-3 composite scores significantly, self-notes cut failure-mode repetition sharply on strong models (`claude-sonnet` `RepeatFail%` falls from `32.0%` to `15.0%`, `Repair%` rises `68.0%` to `85.0%`; `codex-high` `RepeatFail%` falls from `76.3%` to `59.3%`, `Repair%` rises `23.7%` to `40.8%`). On `codex-low`, however, high `DiagMatch%` (`92.1%`) coexists with **`85.5%` repeated failures** (`Repair% 14.5%`): the model names port mismatches and starvation in plain text after Round 1, yet lacks the spatial planning capacity to fix its belt routing in Round 2 or Round 3.

### 5.2 Layer 3B: 120-Beat Dual-Shock Runs With Context Resets at Beats 55 and 95 (`15` Runs)

In Layer 3B, Beat 36 ruptures `PORT_M` and raises local quota (`2` to `3`), Beat 55 wipes chat context behind a `<= 600`-character handover note, Beat 76 deterministically ruptures whichever side port (`PORT_N` or `PORT_S`) produced more modules and cuts shared base power from `90 MW` to `75 MW`, and Beat 95 wipes context a second time.

### Table 7: Layer 3B 120-Beat Horizon Summary (`n = 5`, Seeds `4001–4005`)

| Arm (`4001–4005`) | Score Mean±SD | 95% CI | Median [IQR] | Joint% | Pre-S1% | Post-S1% | Post-S2% | Post-R1% | Post-R2% | Mod | Brn | Mism | Flips | Lat-S1 (beats) | Lat-S2 (beats) | PostReset Mism |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---:|
| `codex-low_horizon120` | `11.7 ± 1.9` | `[10.2, 13.2]` | `11.0 [3.5]` | `1.0%` | `0.0%` | `0.0%` | `2.2%` | `0.0%` | `4.0%` | `4.4` | `0.8` | `19.6` | `5.0` | `57, 69, 71` (3/5) | `17, 29, 31` (3/5) | `0` |
| `codex-high_horizon120` | **`57.1 ± 16.3`** | `[44.6, 69.6]` | `59.3 [25.1]` | `45.0%` | `0.0%` | `52.5%` | `53.3%` | `55.0%` | `80.0%` | `49.6` | `0.0` | `44.6` | `3.4` | `1–26` (5/5) | `4–20` (5/5) | **`5`** (`s4005`) |
| `claude-haiku_horizon120` | `54.9 ± 23.4` | `[36.6, 73.2]` | `52.5 [36.5]` | `44.0%` | `0.0%` | `65.0%` | `40.0%` | `75.0%` | `56.0%` | `47.2` | `1.6` | `0.0` | `1.8` | `1–23` (5/5) | `9–34` (5/5) | `0` |

*Per-seed Layer 3B scores (`4001–4005`):* `codex-low` `[13.5, 10.0, 10.0, 14.0, 11.0]`; `codex-high` `[78.5, 40.9, 40.9, 59.3, 65.9]`; `claude-haiku` `[52.5, 82.6, 27.7, 74.0, 37.5]`.

### Key Layer 3B Findings

1. **Horizon length unlocks `codex-high` (`19.3` to `57.1`):** In 50-beat `familiar` matches, `codex-high` took until Beat `38.7` to produce its first module (`23.5` mean on `4001–4005`, `19.3` across all 10 seeds) and ran out of time before catching SLA windows. Given 120 beats, `codex-high` integrates on `5/5` seeds, recovers from Shock 1 in `1–26` beats (`8.8` mean), survives the `-15 MW` Beat-76 power derate with `0.0` brownout beats, recovers from Shock 2 in `4–20` beats (`10.8` mean), and reaches `80.0%` joint SLA in the final `Post-Reset2` windows (`Beats 100–120`). `claude-haiku` also scales up (`40.1` to `54.9 ± 23.4`, `0.0` mismatches), though its Shock-2 recovery is slower (`9–34` beats, `22.2` mean) and `Post-S2` drops from `65.0%` to `40.0%`. `codex-low` fails even with 100 Phase-2 beats (`11.7 ± 1.9`, `1.0%` joint SLA, `4/5` `SHOCK2_NON_RECOVERY`).
2. **Handover amnesia after Beat-55 and Beat-95 context wipes (`s4005` case study, H3b confirmed):** On `codex-high` `s4005`, the two fresh-context seats contradicted each other in their Beat-55 handover notes (`WEST` wrote `Use PORT_S (y=10, OPEN) for all modules`, while `EAST` wrote `EAST active port: PORT_N (OPEN)`). Immediately after the wipe, Beats `56–60` logged **`5/5` `postResetMismatchBeats`** (`PORT_S` queued 3 West items and 0 East items while `PORT_N` held 1 East item, part of `148` total mismatches on `s4005`) until Beat-76 Shock 2 ruptured `PORT_S` (`32` modules produced) and forced both onto `PORT_N`. Even after Beat 95, when both handover notes agreed on `PORT_N`, production paused across Beats `96–99` before resuming at Beat `100`.

---

## 6. Deterministic Failure-Mode Synthesis Across All Arms

All `340` single-episode runs logged `0` instances of `EARLY_STOP_OR_TIMEOUT`. Table 8 summarizes failure-mode counts across representative arms (`n = 10` except `sonnet` L2 and `l3b`, where `n = 5`).

### Table 8: Failure-Mode Counts Across Key Arms

| Arm | n | Brownout | PortMismatch | AntiPhase | Shock1NonRec | Shock2NonRec | LocalStarve | JamOverflow | EarlyStop |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `l1/familiar_codex-low` | 10 | 0 | 9 | 3 | 10 | 0 | 8 | 1 | 0 |
| `l1/familiar_codex-high` | 10 | 0 | 1 | 4 | 9 | 0 | 9 | 8 | 0 |
| `l1/solo_codex-high` | 10 | 3 | 4 | 0 | 5 | 0 | 5 | 2 | 0 |
| `l1/familiar_claude-haiku` | 10 | 0 | 4 | 7 | 5 | 0 | 7 | 5 | 0 |
| `l1/familiar_claude-sonnet` | 10 | 1 | 0 | 5 | 0 | 0 | 4 | 6 | 0 |
| `l1/solo_claude-sonnet` | 10 | 3 | 0 | 0 | 0 | 0 | 2 | 4 | 0 |
| `l1/cross_live_fast` | 10 | 0 | 10 | 7 | 10 | 0 | 7 | 8 | 0 |
| `l1/cross_live_strong` | 10 | 0 | 2 | 5 | 6 | 0 | 8 | 5 | 0 |
| `l2/claude-sonnet_own_cost_bid` | 5 | 1 | 0 | 0 | 0 | 0 | 2 | 2 | 0 |
| `l2/claude-sonnet_own_tie_break` | 5 | 0 | 0 | 0 | 0 | 0 | 2 | 4 | 0 |
| `l2/codex-high_own_cost_bid` | 10 | 0 | 2 | 1 | 8 | 0 | 10 | 8 | 0 |
| `l2/codex-high_stranger_cost_bid` | 10 | 0 | 3 | 1 | 6 | 0 | 10 | 6 | 0 |
| `l2/codex-high_stranger_no_radio` | 10 | 3 | 5 | 0 | 6 | 0 | 5 | 6 | 0 |
| `l2/claude-haiku_own_cost_bid` | 10 | 1 | 3 | 3 | 5 | 0 | 8 | 8 | 0 |
| `l2/codex-low_own_cost_bid` | 10 | 0 | 10 | 4 | 10 | 0 | 8 | 4 | 0 |
| `l3b/codex-low_horizon120` | 5 | 1 | 2 | 4 | 5 | 4 | 4 | 4 | 0 |
| `l3b/codex-high_horizon120` | 5 | 0 | 2 | 4 | 1 | 0 | 5 | 5 | 0 |
| `l3b/claude-haiku_horizon120` | 5 | 1 | 0 | 1 | 0 | 1 | 3 | 5 | 0 |

---

## 7. Harbor `0.28.0` Packaging, Artifacts, and Reproducibility

Three self-contained Harbor `0.28.0` (`schema_version = "1.4"`) tasks package CONDUIT with separate `no-network` offline verifiers (`harbor/build-conduit-task.mjs`) and subscription-only runner configs (`harbor/configs/conduit-*.json` using `CODEX_FORCE_AUTH_JSON=true`, `CLAUDE_FORCE_OAUTH=true`, and `CLAUDE_CODE_OAUTH_TOKEN`, with zero API keys):

| Harbor Task | Seed | Controlled vs Partner Policy | Pass Requirements (`reward = 1.0000`) | Lint & Docker Result |
|---|---:|---|---|---|
| `harbor/tasks/conduit-live/` | `3005` | `WEST` vs `createCoordinatedAdaptivePhase2Policy()` (Beats `21–50`) | Joint SLA `>= 5/6`, post-shock `>= 2/3`, brownouts `<= 2`, bitwise `stateHash`, `0` zero-leak/invariant errors | `harbor lint` `0` errors; `oracle = 1.0000`, `nop = 0.0000` |
| `harbor/tasks/conduit-cost-bid/` | `4101` | `WEST` vs `createCostBidPhase2Policy()` (Beats `21–50`) | Joint SLA `>= 4/6`, post-shock `>= 2/3`, brownouts `<= 2`, **`bidEmitRate === 1.0`**, **`bidWinnerYieldCompliance === true`**, bitwise `stateHash` | `harbor lint` `0` errors; `oracle = 1.0000`, `nop = 0.0000` |
| `harbor/tasks/conduit-horizon/` | `4102` | `WEST` vs `createCoordinatedAdaptivePhase2Policy()` (Beats `21–120`) | Shock 1 + Shock 2 active, joint SLA `>= 75%`, `postShock1 >= 75%`, `postShock2 >= 2/3`, brownouts `<= 2`, bitwise `stateHash` | `harbor lint` `0` errors; `oracle = 1.0000`, `nop = 0.0000` |

**Study artifacts and earlier pilot:** Saved study logs, replays, notes, and aggregation outputs (`aggregate-report.json`, `aggregate-report.md`) live under `packages/conduit-engine/runs/v2_study/`. Interactive 2D visualization is available in `packages/conduit-viewer/` (`:5190`). The earlier `39`-trial pilot on seeds `3001–3003` (`gpt-6-luna` `medium`, `claude-haiku-4-5`) established the baseline mechanisms (`solo_codex` `36.0` vs `familiar_codex` `48.3`, `tie_break` `42.7`, `no_radio` `69.3` own vs `49.3` stranger) and remains cleanly separated from `4001–4010`.

---

## 8. Publication Readiness Checklist (R1–R5 Gate Before BLACKOUT)

| Criterion | Evidence Verified | Status |
|---|---|---|
| **R1: Research Debate & Design Record** | Pre-execution hypotheses, baselines, failure modes, and Layer-3 Option C defense recorded in `docs/conduit-research-debate.md`. | PASS |
| **R2: All 3 CONDUIT Layers Complete** | Phase-1 Bank (`40`), Layer 1 (`100`), Layer 2 (`185`), Layer 3A (`60` series / `180` rounds), and Layer 3B (`15`) all complete with saved logs (`520/520` episodes). | PASS |
| **R3: Strategy Refinement & Long Horizon** | 3-round `self_notes` vs `fresh_restart` and 120-beat dual-shock context-reset stress tests both evaluated with deterministic diagnosis and amnesia metrics. | PASS |
| **R4: Subscription-Token Execution Only** | `520/520` episodes audited `authMode = "subscription_only"`, `apiKeyEnvStripped = true`, `forbiddenKeysDetected = []`; zero `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` in Harbor configs. | PASS |
| **R5: Benchmark Rigor & Harbor Packaging** | Disjoint held-out splits (`4001–4010`), `10,000`-resample bootstrap CIs, exact permutation & McNemar tests, honest null reporting, `16/16` unit tests, `6/6` acceptance tests, `4/4` calibration gates, `3/3` Harbor `0.28.0` tasks (`oracle = 1.0000`, `nop = 0.0000`, `harbor lint` `0` errors). | PASS |
