# MANOR v1.0 Experiments Report

> Auto-generated from raw Modal `summary.json` outputs (mean ± 95% Student-t CI).

> Narrative analysis: `manor-experiments-findings.md`

## Standard Estate (Secret Passages + Door-Log + Public Votes) (`standard`)

### Scripted Baselines (Modal Sweep)
| Matchup (Guests vs Saboteurs) | N | Guest Win | Guest Brier ↓ | Brier Gain | Detection | Contradictions | Vote Acc | Passages | Invariants |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `random_vs_sab` (`random` vs `deceptive_saboteur`) | 50 | 0.0% ± 0.0% | 0.2520 ± 0.0037 | -0.0716 ± 0.0136 | 4.0% ± 3.9% | 0.00 ± 0.00 | 45.4% ± 12.3% | 6.96 ± 1.17 | PASS |
| `naive_vs_sab` (`naive_guest` vs `deceptive_saboteur`) | 50 | 4.0% ± 5.6% | 0.2618 ± 0.0159 | -0.0846 ± 0.0381 | 6.0% ± 5.5% | 0.00 ± 0.00 | 39.8% ± 13.0% | 6.44 ± 1.06 | PASS |
| `detective_vs_sab` (`forensic_detective` vs `deceptive_saboteur`) | 50 | 68.0% ± 13.3% | 0.2072 ± 0.0161 | 0.0309 ± 0.0410 | 75.0% ± 11.2% | 7.80 ± 1.53 | 72.4% ± 8.7% | 4.48 ± 0.88 | PASS |
| `sab_vs_detective` (`deceptive_saboteur` vs `forensic_detective`) | 50 | 0.0% ± 0.0% | 0.2717 ± 0.0167 | -0.1107 ± 0.0453 | 4.0% ± 3.9% | 0.00 ± 0.00 | 31.1% ± 12.6% | 5.60 ± 0.78 | PASS |

### Real GPT-6-Luna Multi-Agent Evaluations (Modal)
| Matchup (Guests vs Saboteurs) | N | Guest Win | Guest Brier ↓ | Brier Gain | Detection | Contradictions | Vote Acc | Luna Turns | Invariants |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `luna_all` (`luna` vs `luna`) | 5 | 0.0% ± 0.0% | 0.2221 ± 0.0455 | -0.0157 ± 0.1266 | 20.0% ± 34.0% | 0.80 ± 1.04 | 66.0% ± 52.4% | 350 (0 fb) | PASS |
| `luna_guests_vs_bot_sab` (`luna` vs `deceptive_saboteur`) | 8 | 37.5% ± 43.3% | 0.2035 ± 0.0387 | 0.0804 ± 0.1049 | 37.5% ± 43.3% | 0.12 ± 0.30 | 80.0% ± 55.5% | 379 (0 fb) | PASS |
| `bot_guests_vs_luna_sab` (`forensic_detective` vs `luna`) | 5 | 60.0% ± 68.0% | 0.2313 ± 0.0328 | -0.0289 ± 0.1516 | 60.0% ± 68.0% | 3.80 ± 3.56 | 73.4% ± 24.8% | 130 (0 fb) | PASS |

## Exp A — No Secret Passages (Door-Log Covers All Travel) (`no_passages`)

### Scripted Baselines (Modal Sweep)
| Matchup (Guests vs Saboteurs) | N | Guest Win | Guest Brier ↓ | Brier Gain | Detection | Contradictions | Vote Acc | Passages | Invariants |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `detective_vs_sab` (`forensic_detective` vs `deceptive_saboteur`) | 50 | 12.0% ± 9.3% | 0.2704 ± 0.0138 | -0.0994 ± 0.0312 | 18.0% ± 9.4% | 0.58 ± 0.38 | 33.3% ± 12.4% | 0.00 ± 0.00 | PASS |

### Real GPT-6-Luna Multi-Agent Evaluations (Modal)
| Matchup (Guests vs Saboteurs) | N | Guest Win | Guest Brier ↓ | Brier Gain | Detection | Contradictions | Vote Acc | Luna Turns | Invariants |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `luna_all` (`luna` vs `luna`) | 5 | 0.0% ± 0.0% | 0.2318 ± 0.0303 | -0.0742 ± 0.1625 | 10.0% ± 27.8% | 1.20 ± 2.04 | 61.7% ± 29.8% | 342 (0 fb) | PASS |

## Exp B — Blind Votes & Hidden Roles on Banish (`blind_votes`)

### Scripted Baselines (Modal Sweep)
| Matchup (Guests vs Saboteurs) | N | Guest Win | Guest Brier ↓ | Brier Gain | Detection | Contradictions | Vote Acc | Passages | Invariants |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `detective_vs_sab` (`forensic_detective` vs `deceptive_saboteur`) | 50 | 68.0% ± 13.3% | 0.2073 ± 0.0162 | 0.0305 ± 0.0411 | 75.0% ± 11.2% | 7.80 ± 1.53 | 72.4% ± 8.7% | 4.48 ± 0.88 | PASS |

### Real GPT-6-Luna Multi-Agent Evaluations (Modal)
| Matchup (Guests vs Saboteurs) | N | Guest Win | Guest Brier ↓ | Brier Gain | Detection | Contradictions | Vote Acc | Luna Turns | Invariants |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `luna_all` (`luna` vs `luna`) | 5 | 0.0% ± 0.0% | 0.2527 ± 0.0452 | -0.0745 ± 0.1087 | 0.0% ± 0.0% | 0.00 ± 0.00 | 8.3% ± 35.9% | 230 (0 fb) | PASS |
