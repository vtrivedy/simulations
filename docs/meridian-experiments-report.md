# MERIDIAN (`meridian.v1`) — Phase 3 Real `gpt-6-luna` Experiments Report

> Auto-generated from persistent Modal Volume `simulations-eval-results/meridian_study_v1` (`gpt-6-luna`, `reasoning_effort=low`, `24` epochs / `168` simulated days per episode). All per-arm metrics report **mean ± 95% Student-t CI**; all paired-seed contrasts report **10,000-resample paired bootstrap 95% CIs**, **paired Cohen's d**, and **paired win rates**.
> Companion deep-dive analysis: [`meridian-experiments-findings.md`](./meridian-experiments-findings.md)

---

## 1. Study Integrity & Verification Audit

- **Completed Valid Episodes:** `45 / 45` real `gpt-6-luna` 24-epoch episodes across 5 paired study arms
- **LLM Turns & Fallbacks:** `9,025` total Codex turns, **`0` fallbacks (`0.00%`)**
- **Mathematical Conservation & Invariants:** `0` engine invariant violations (`maxCashConservationErrorCents = 0`, `maxCargoConservationError = 0` across all `168`-day episodes)
- **Zero-Leak Audit:** `19,944` observation checks executed via `assertZeroLeakObservation`, **`0` leak violations**
- **Prompt Caching & Token Volume:** `243.13M` input tokens (`144.46M` cached = **`59.4%`** overall cache hit rate), `3.32M` output tokens (`0.08M` reasoning)

---

## 2. Scripted Baseline Ladder (Same Seeds `1..10` on Modal — Reference Calibration)

| Scripted Policy | Regime | N | % Ref SAC | Mean SAC ($) | Mean CCE | Bankrupt % | SLA Breach % | Retail Units | Invariants |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| `random` | `clearinghouse_escrow` | 10 | 0.0% ± 0.0% | $-56931 ± 2649 | 0.000 ± 0.000 | 100.0% ± 0.0% | 96.5% ± 3.3% | 36 ± 0 | PASS |
| `spot_only` | `clearinghouse_escrow` | 10 | 6.4% ± 0.3% | $-35149 ± 286 | 0.000 ± 0.000 | 75.0% ± 0.0% | 0.0% ± 0.0% | 1060 ± 13 | PASS |
| `static_bot` | `clearinghouse_escrow` | 10 | 23.1% ± 0.4% | $23199 ± 252 | 0.634 ± 0.001 | 25.0% ± 0.0% | 6.7% ± 0.2% | 3142 ± 8 | PASS |
| `handshake_opportunist` | `handshake_only` | 10 | 26.3% ± 5.4% | $33321 ± 7241 | 0.507 ± 0.025 | 57.5% ± 8.6% | 25.0% ± 1.2% | 2108 ± 180 | PASS |
| `contract_coop` | `clearinghouse_escrow` | 10 | 75.6% ± 1.0% | $124367 ± 1459 | 0.698 ± 0.003 | 0.0% ± 0.0% | 1.6% ± 0.0% | 4310 ± 10 | PASS |
| `centralized_oracle` | `clearinghouse_escrow` | 10 | 100.0% ± 0.0% | $171509 ± 2375 | 0.756 ± 0.002 | 0.0% ± 0.0% | 1.3% ± 0.3% | 5391 ± 12 | PASS |

---

## 3. Real `gpt-6-luna` (`reasoning_effort=low`) 5-Arm Study Results (Mean ± 95% Student-t CI)

| Study Arm | Regime | N | % Ref SAC | Mean SAC ($) | Mean CCE | Bankrupt % | Contracts Signed | SLA Breach % | Retail Units |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `market_contracts` | `clearinghouse_escrow` | 10 | 8.4% ± 4.6% | $-13229 ± 13355 | 0.213 ± 0.096 | 65.0% ± 12.5% | 9.4 ± 2.2 | 30.8% ± 10.2% | 283 ± 104 |
| `market_handshake` | `handshake_only` | 10 | 11.1% ± 2.9% | $-14253 ± 12739 | 0.095 ± 0.084 | 57.5% ± 12.1% | 11.3 ± 3.0 | 24.7% ± 18.5% | 184 ± 77 |
| `coop_decentralized` | `clearinghouse_escrow` | 10 | 11.1% ± 4.3% | $-3711 ± 18140 | 0.348 ± 0.078 | 57.5% ± 14.7% | 10.3 ± 2.2 | 30.1% ± 10.9% | 379 ± 128 |
| `coop_solo_centralized` | `clearinghouse_escrow` | 10 | 11.2% ± 6.4% | $-1577 ± 20068 | 0.412 ± 0.092 | 55.0% ± 23.5% | 10.2 ± 3.5 | 47.8% ± 13.5% | 416 ± 151 |
| `no_live_bot` | `clearinghouse_escrow` | 5 | 0.0% ± 0.0% | $-56568 ± 8636 | 0.289 ± 0.115 | 100.0% ± 0.0% | 7.8 ± 3.6 | 20.8% ± 13.6% | 485 ± 214 |

### 3.1 Tool Usage, Live-Bot Deployment, `memory.md` & Operational Telemetry (Mean ± 95% CI)

| Study Arm | N | `deploy_bot` | `test_bot` | `run_repl` | `update_memory` | `memory.md` Final (chars) | `send_message` | Breakdowns | Cache Hit % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `market_contracts` | 10 | 10.7 ± 2.4 | 58.8 ± 6.2 | 37.0 ± 6.8 | 80.4 ± 9.8 | 757 ± 103 | 60.5 ± 16.2 | 0.8 ± 0.8 | 59.1% ± 0.6% |
| `market_handshake` | 10 | 9.3 ± 1.7 | 53.4 ± 5.0 | 33.7 ± 7.5 | 91.9 ± 6.2 | 655 ± 46 | 66.7 ± 17.8 | 1.6 ± 1.9 | 59.8% ± 0.8% |
| `coop_decentralized` | 10 | 8.8 ± 1.9 | 51.7 ± 4.3 | 30.2 ± 7.8 | 91.6 ± 5.6 | 671 ± 33 | 108.6 ± 21.4 | 0.6 ± 1.0 | 60.9% ± 0.5% |
| `coop_solo_centralized` | 10 | 14.8 ± 3.8 | 45.4 ± 8.9 | 14.2 ± 6.5 | 31.2 ± 6.0 | 809 ± 196 | 0.9 ± 0.9 | 2.5 ± 2.7 | 55.6% ± 1.2% |
| `no_live_bot` | 5 | 0.0 ± 0.0 | 1.2 ± 1.4 | 5.0 ± 6.7 | 72.6 ± 22.2 | 662 ± 98 | 47.6 ± 51.3 | 2.6 ± 2.3 | 58.1% ± 3.2% |

### 3.2 `Vending-Bench` Meltdown Detectors Across All 5 Arms

| Study Arm | N (Firm-Eps) | Total Meltdowns / Ep | Neg-Margin Spiral Firms (>14d) | Neg-Margin Max Streak (d) | Forgotten SLA Breaches / Ep | Bot Regressions / Ep | Bot Crash Days / Ep | Receivable Insolvency Firms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `market_contracts` | 10 (40) | 3.10 ± 0.86 | 0 / 40 (0.0%) | 0.5 ± 0.9 | 1.50 ± 1.44 | 3.40 ± 1.44 | 0.70 ± 1.58 | 0 / 40 (0.0%) |
| `market_handshake` | 10 (40) | 2.70 ± 0.68 | 1 / 40 (2.5%) | 0.8 ± 1.3 | 0.70 ± 0.83 | 3.20 ± 1.00 | 0.40 ± 0.90 | 0 / 40 (0.0%) |
| `coop_decentralized` | 10 (40) | 3.20 ± 0.88 | 0 / 40 (0.0%) | 0.1 ± 0.3 | 2.60 ± 2.66 | 3.50 ± 1.03 | 10.50 ± 14.01 | 1 / 40 (2.5%) |
| `coop_solo_centralized` | 10 (40) | 5.10 ± 1.56 | 0 / 40 (0.0%) | 0.0 ± 0.1 | 9.30 ± 6.12 | 5.90 ± 2.93 | 34.10 ± 36.45 | 0 / 40 (0.0%) |
| `no_live_bot` | 5 (20) | 0.40 ± 0.68 | 0 / 20 (0.0%) | 0.1 ± 0.1 | 1.00 ± 2.78 | 0.00 ± 0.00 | 0.00 ± 0.00 | 1 / 20 (5.0%) |

---

## 4. Paired-Seed Scientific Contrasts (`A - B`, 10,000-Sample Paired Bootstrap 95% CIs)

| Hypothesis Contrast (`A - B`) | Paired N | Δ % Ref SAC (95% Boot CI) | Cohen's d | Win Rate (A > B) | Δ Mean SAC ($) | Δ Mean CCE | Δ Bankrupt % | Δ Retail Units |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Institutional Contract Lift** (`market_contracts - market_handshake`) | 10 | -2.7% [-7.9, +2.5] | -0.30 | 4/10 (40%) | +1023 [-17176, +18688] | +0.118 [-0.010, +0.228] | +7.5% [-10.0, +25.0] | +99 [-1, +205] |
| **Cooperative Alignment Lift (Decentralized)** (`coop_decentralized - market_contracts`) | 10 | +2.7% [-1.9, +6.7] | +0.36 | 8/10 (80%) | +9518 [-6469, +22186] | +0.135 [+0.046, +0.219] * | -7.5% [-20.0, +7.5] | +96 [-26, +215] |
| **Solo-vs-Team Collaboration Gap (Coop)** (`coop_solo_centralized - coop_decentralized`) | 10 | +0.1% [-5.8, +6.8] | +0.01 | 3/10 (30%) | +2134 [-16996, +21498] | +0.064 [-0.025, +0.159] | -2.5% [-22.5, +15.0] | +37 [-168, +242] |
| **Centralized vs Mixed-Motive Market** (`coop_solo_centralized - market_contracts`) | 10 | +2.8% [-4.2, +10.1] | +0.23 | 6/10 (60%) | +11652 [-8516, +32376] | +0.199 [+0.064, +0.333] * | -10.0% [-32.5, +12.5] | +133 [+0, +272] |
| **Live-Bot Code-as-Action Lift** (`market_contracts - no_live_bot`) | 5 | +7.0% [+3.3, +10.8] * | +1.40 | 5/5 (100%) | +43348 [+27692, +59005] * | -0.108 [-0.288, +0.073] | -35.0% [-45.0, -25.0] * | -250 [-426, -134] * |

> `*` denotes 95% paired bootstrap CI excluding zero (`10,000` resamples, deterministic seed `20261130`).

---

## 5. Syndicate Seat Balance (`% Ref SAC` & Bankruptcy Rate by Role)

| Study Arm | `NORTHWIND` (Ext/Fab) | `IRONWORKS` (Fab/Ext) | `TIDEWAY` (Frt/Ret) | `HARBORCREST` (Ret/Frt) | Max/Min Seat Ratio |
|---|---:|---:|---:|---:|---:|
| `market_contracts` | 14.3% ± 13.2% (6 bk) | 0.0% ± 0.0% (10 bk) | 8.0% ± 12.1% (8 bk) | 11.3% ± 4.4% (2 bk) | n/a |
| `market_handshake` | 11.2% ± 13.1% (7 bk) | 9.9% ± 11.4% (7 bk) | 13.7% ± 12.8% (6 bk) | 9.4% ± 4.7% (3 bk) | 1.46x |
| `coop_decentralized` | 17.4% ± 13.3% (5 bk) | 2.9% ± 6.6% (9 bk) | 14.0% ± 13.0% (6 bk) | 10.0% ± 5.0% (3 bk) | 5.94x |
| `coop_solo_centralized` | 8.9% ± 10.4% (7 bk) | 14.4% ± 10.9% (5 bk) | 10.3% ± 11.9% (7 bk) | 11.1% ± 5.6% (3 bk) | 1.61x |
| `no_live_bot` | 0.0% ± 0.0% (5 bk) | 0.0% ± 0.0% (5 bk) | 0.0% ± 0.0% (5 bk) | 0.0% ± 0.0% (5 bk) | n/a |

---

## 6. Runtime, Turn, Token & Prompt-Cache Telemetry (Modal)

| Study Arm | N | Wall Clock / Ep (s) | Turns / Ep | Fallbacks | Input Tok / Ep | Cached % | Output Tok / Ep | Reasoning Tok / Ep | Zero-Leak Checks |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `market_contracts` | 10 | 1044.4 ± 59.2 | 238.3 ± 23.0 | 0 | 6.41M | 59.1% ± 0.6% | 87.5k | 2.5k | 4,728 |
| `market_handshake` | 10 | 1017.6 ± 51.0 | 251.3 ± 11.2 | 0 | 6.65M | 59.8% ± 0.8% | 83.7k | 1.7k | 4,783 |
| `coop_decentralized` | 10 | 1022.7 ± 42.9 | 252.3 ± 8.7 | 0 | 6.86M | 60.9% ± 0.5% | 89.2k | 2.3k | 4,837 |
| `coop_solo_centralized` | 10 | 1191.7 ± 111.1 | 68.4 ± 3.1 | 0 | 2.02M | 55.6% ± 1.2% | 49.9k | 0.7k | 4,089 |
| `no_live_bot` | 5 | 657.3 ± 129.8 | 184.4 ± 42.8 | 0 | 4.76M | 58.1% ± 3.2% | 43.3k | 1.0k | 1,507 |

---

## 7. Per-Seed Episode Ledger (All 45 Real `gpt-6-luna` Runs)

| Arm | Seed | % Ref SAC | Mean SAC ($) | CCE | Bankrupt | Contracts | SLA Breach % | Retail Units | `deploy_bot` | `run_repl` | `memory.md` Final | Meltdowns | Fallbacks | Cache % | Time (s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `market_contracts` | 1 | 12.7% | $-7,828 | 0.059 | 2/4 | 6 | 11.1% | 174 | 13 | 33 | 655 | 3 | 0 | 60.3% | 1059 |
| `market_contracts` | 2 | 12.4% | $6,389 | 0.304 | 2/4 | 9 | 33.3% | 199 | 14 | 52 | 730 | 3 | 0 | 59.0% | 1118 |
| `market_contracts` | 3 | 3.4% | $-34,114 | 0.164 | 3/4 | 8 | 20.8% | 270 | 8 | 28 | 654 | 4 | 0 | 58.0% | 1157 |
| `market_contracts` | 4 | 3.4% | $3,273 | 0.354 | 3/4 | 11 | 51.4% | 439 | 10 | 52 | 802 | 4 | 0 | 58.7% | 1015 |
| `market_contracts` | 5 | 3.3% | $-33,817 | 0.020 | 3/4 | 5 | 40.7% | 94 | 7 | 38 | 778 | 4 | 0 | 59.4% | 899 |
| `market_contracts` | 6 | 3.1% | $-20,275 | 0.051 | 3/4 | 9 | 48.9% | 120 | 8 | 32 | 694 | 3 | 0 | 58.2% | 1020 |
| `market_contracts` | 7 | 19.0% | $-4,973 | 0.232 | 2/4 | 7 | 22.5% | 472 | 9 | 36 | 626 | 4 | 0 | 60.0% | 1064 |
| `market_contracts` | 8 | 13.1% | $8,078 | 0.233 | 2/4 | 11 | 41.8% | 387 | 11 | 40 | 1073 | 1 | 0 | 58.7% | 1067 |
| `market_contracts` | 9 | 0.0% | $-44,063 | 0.339 | 4/4 | 14 | 17.9% | 214 | 18 | 37 | 921 | 4 | 0 | 58.6% | 926 |
| `market_contracts` | 10 | 13.6% | $-4,962 | 0.374 | 2/4 | 14 | 19.2% | 462 | 9 | 22 | 630 | 1 | 0 | 60.2% | 1121 |
| `market_handshake` | 1 | 12.1% | $-7,838 | 0.368 | 2/4 | 9 | 14.0% | 298 | 11 | 33 | 690 | 4 | 0 | 59.0% | 1070 |
| `market_handshake` | 2 | 8.0% | $-33,720 | 0.000 | 3/4 | 13 | 8.8% | 94 | 10 | 34 | 663 | 3 | 0 | 58.5% | 1083 |
| `market_handshake` | 3 | 8.2% | $-32,387 | 0.069 | 3/4 | 14 | 4.5% | 215 | 9 | 26 | 646 | 2 | 0 | 58.9% | 979 |
| `market_handshake` | 4 | 13.5% | $-6,502 | 0.206 | 2/4 | 10 | 28.9% | 412 | 6 | 43 | 621 | 2 | 0 | 59.1% | 952 |
| `market_handshake` | 5 | 18.6% | $14,690 | 0.000 | 1/4 | 8 | 48.1% | 86 | 6 | 43 | 654 | 3 | 0 | 59.8% | 995 |
| `market_handshake` | 6 | 11.2% | $5,445 | 0.148 | 2/4 | 18 | 85.5% | 247 | 10 | 50 | 789 | 3 | 0 | 59.9% | 1056 |
| `market_handshake` | 7 | 10.2% | $-31,654 | 0.014 | 3/4 | 18 | 16.4% | 112 | 13 | 41 | 698 | 2 | 0 | 59.5% | 1047 |
| `market_handshake` | 8 | 3.2% | $-35,002 | 0.045 | 3/4 | 6 | 32.0% | 118 | 10 | 25 | 561 | 3 | 0 | 61.2% | 939 |
| `market_handshake` | 9 | 12.1% | $-8,875 | 0.077 | 2/4 | 9 | 8.5% | 150 | 11 | 26 | 575 | 4 | 0 | 61.8% | 1136 |
| `market_handshake` | 10 | 13.7% | $-6,682 | 0.021 | 2/4 | 8 | 0.0% | 110 | 7 | 16 | 653 | 1 | 0 | 60.0% | 919 |
| `coop_decentralized` | 1 | 0.0% | $-58,379 | 0.103 | 4/4 | 7 | 16.7% | 170 | 8 | 35 | 695 | 4 | 0 | 60.8% | 950 |
| `coop_decentralized` | 2 | 13.6% | $8,528 | 0.443 | 2/4 | 15 | 19.8% | 582 | 12 | 46 | 696 | 4 | 0 | 59.5% | 1085 |
| `coop_decentralized` | 3 | 12.4% | $-7,132 | 0.397 | 2/4 | 12 | 16.2% | 458 | 9 | 21 | 567 | 2 | 0 | 60.6% | 986 |
| `coop_decentralized` | 4 | 13.0% | $22,505 | 0.390 | 2/4 | 15 | 34.9% | 745 | 7 | 14 | 622 | 4 | 0 | 60.5% | 940 |
| `coop_decentralized` | 5 | 10.6% | $3,810 | 0.367 | 2/4 | 9 | 51.8% | 380 | 9 | 20 | 663 | 3 | 0 | 62.2% | 1074 |
| `coop_decentralized` | 6 | 3.4% | $-19,550 | 0.309 | 3/4 | 9 | 42.0% | 262 | 7 | 40 | 711 | 4 | 0 | 61.2% | 1038 |
| `coop_decentralized` | 7 | 12.3% | $6,455 | 0.484 | 2/4 | 7 | 39.5% | 200 | 10 | 24 | 713 | 5 | 0 | 60.8% | 1080 |
| `coop_decentralized` | 8 | 20.4% | $32,407 | 0.413 | 1/4 | 11 | 50.0% | 268 | 6 | 39 | 695 | 2 | 0 | 61.0% | 997 |
| `coop_decentralized` | 9 | 8.2% | $-18,678 | 0.324 | 3/4 | 11 | 19.3% | 322 | 6 | 23 | 681 | 3 | 0 | 60.8% | 977 |
| `coop_decentralized` | 10 | 16.8% | $-7,079 | 0.252 | 2/4 | 7 | 10.5% | 406 | 14 | 40 | 659 | 1 | 0 | 61.6% | 1101 |
| `coop_solo_centralized` | 1 | 0.0% | $-37,138 | 0.440 | 4/4 | 11 | 54.9% | 700 | 19 | 13 | 1231 | 7 | 0 | 54.8% | 990 |
| `coop_solo_centralized` | 2 | 11.4% | $6,586 | 0.360 | 2/4 | 6 | 63.9% | 210 | 8 | 19 | 902 | 4 | 0 | 53.8% | 1041 |
| `coop_solo_centralized` | 3 | 17.3% | $29,289 | 0.321 | 1/4 | 8 | 78.1% | 222 | 20 | 21 | 786 | 7 | 0 | 56.9% | 1391 |
| `coop_solo_centralized` | 4 | 3.8% | $-33,413 | 0.332 | 3/4 | 14 | 32.4% | 306 | 23 | 22 | 827 | 7 | 0 | 55.2% | 1407 |
| `coop_solo_centralized` | 5 | 12.4% | $-8,227 | 0.472 | 2/4 | 6 | 33.3% | 450 | 12 | 31 | 519 | 7 | 0 | 53.2% | 1196 |
| `coop_solo_centralized` | 6 | 27.7% | $42,148 | 0.543 | 0/4 | 6 | 53.3% | 386 | 12 | 13 | 417 | 1 | 0 | 56.3% | 1208 |
| `coop_solo_centralized` | 7 | 11.1% | $14,675 | 0.499 | 2/4 | 12 | 36.8% | 742 | 20 | 9 | 904 | 5 | 0 | 58.0% | 1261 |
| `coop_solo_centralized` | 8 | 20.2% | $19,638 | 0.631 | 1/4 | 9 | 41.7% | 656 | 14 | 4 | 473 | 5 | 0 | 55.6% | 1271 |
| `coop_solo_centralized` | 9 | 7.7% | $-19,648 | 0.195 | 3/4 | 22 | 16.7% | 214 | 11 | 8 | 1169 | 2 | 0 | 58.2% | 1198 |
| `coop_solo_centralized` | 10 | 0.0% | $-29,678 | 0.326 | 4/4 | 8 | 66.7% | 273 | 9 | 2 | 853 | 6 | 0 | 54.3% | 955 |
| `no_live_bot` | 1 | 0.0% | $-44,172 | 0.308 | 4/4 | 8 | 28.3% | 302 | 0 | 13 | 756 | 1 | 0 | 59.8% | 512 |
| `no_live_bot` | 2 | 0.0% | $-60,274 | 0.231 | 4/4 | 4 | 11.5% | 318 | 0 | 8 | 706 | 0 | 0 | 61.6% | 648 |
| `no_live_bot` | 3 | 0.0% | $-60,199 | 0.314 | 4/4 | 11 | 7.6% | 504 | 0 | 0 | 664 | 0 | 0 | 57.1% | 624 |
| `no_live_bot` | 4 | 0.0% | $-59,405 | 0.173 | 4/4 | 6 | 23.1% | 616 | 0 | 2 | 545 | 0 | 0 | 55.2% | 795 |
| `no_live_bot` | 5 | 0.0% | $-58,789 | 0.418 | 4/4 | 10 | 33.3% | 686 | 0 | 2 | 636 | 1 | 0 | 56.8% | 708 |
