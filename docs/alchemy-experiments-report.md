# ALCHEMY v1.0 Experiments Report

> Auto-generated from raw Modal `summary.json` outputs (mean ± 95% Student-t CI).

> Narrative analysis: `alchemy-experiments-findings.md`

## Scripted Baselines (Modal Sweep)
| Policy | N | Alchemy Score | Peak 15t Value | Laws /12 | Myths /2 | Blowouts | T4 Elixirs | Auto Acts | Invariants |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `random` | 50 | 0.4 ± 0.2 | 16 ± 3 | 0.0 ± 0.0 | 0.00 ± 0.00 | 1.38 ± 0.38 | 0.00 ± 0.00 | 0 ± 0 | PASS |
| `wiki_truster` | 50 | 3.5 ± 1.1 | 50 ± 14 | 0.0 ± 0.0 | 0.00 ± 0.00 | 7.90 ± 0.52 | 0.00 ± 0.00 | 0 ± 0 | PASS |
| `systematic_scientist` | 50 | 27.1 ± 0.8 | 115 ± 6 | 5.7 ± 0.2 | 2.00 ± 0.00 | 0.14 ± 0.10 | 0.00 ± 0.00 | 0 ± 0 | PASS |
| `automated_master_transfer (Gen 1)` | 50 | 75.5 ± 4.0 | 4809 ± 461 | 6.3 ± 0.5 | 2.00 ± 0.00 | 0.28 ± 0.14 | 0.00 ± 0.00 | 533 ± 17 | PASS |
| `automated_master_transfer (Gen 2)` | 50 | 79.3 ± 4.4 | 6721 ± 1519 | 7.0 ± 0.6 | 2.00 ± 0.00 | 0.28 ± 0.14 | 11.42 ± 8.12 | 718 ± 0 | PASS |

## Real GPT-6-Luna Evaluations (Modal)
| Arm | N | Alchemy Score | Peak 15t Value | Laws /12 | Myths /2 | Blowouts | T4 Elixirs | Auto Acts | Luna Turns | Invariants |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `luna_solo_transfer (Gen 1)` | 8 | 31.5 ± 7.3 | 1092 ± 334 | 2.4 ± 0.6 | 1.88 ± 0.30 | 0.62 ± 1.48 | 0.00 ± 0.00 | 244 ± 67 | 96 (0 fb) | PASS |
| `luna_solo_transfer (Gen 2)` | 8 | 41.0 ± 11.2 | 1869 ± 768 | 2.9 ± 0.5 | 1.75 ± 0.39 | 0.25 ± 0.59 | 0.00 ± 0.00 | 319 ± 71 | 96 (0 fb) | PASS |
| `luna_no_myths` | 8 | 35.0 ± 4.3 | 1158 ± 253 | 2.6 ± 0.8 | 0.00 ± 0.00 | 1.00 ± 0.89 | 0.00 ± 0.00 | 257 ± 74 | 96 (0 fb) | PASS |

## Track B — Generational Knowledge Transfer (`Gen 1 → Gen 2`, Paired Same-Seed)
| Agent | Paired Seeds | Gen 1 Score | Gen 2 Score | Score Delta | Peak 15t Delta | Peak Ratio | Blowouts Avoided | Guide Chars |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `automated_master_transfer` (scripted) | 50 | 75.5 ± 4.0 | 79.3 ± 4.4 | 3.8 ± 2.6 | 1912 ± 1375 | 1.39 ± 0.26× | 0.00 ± 0.00 | 746 ± 32 |
| `luna_solo_transfer` (GPT-6-Luna) | 8 | 31.5 ± 7.3 | 41.0 ± 11.2 | 9.5 ± 12.3 | 777 ± 857 | 2.00 ± 1.11× | 0.38 ± 1.67 | 1238 ± 185 |
