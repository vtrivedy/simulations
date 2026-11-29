# WATERSHED v1.0 Experiments Report

> Auto-generated from raw Modal `summary.json` outputs (mean ± 95% Student-t CI; paired A/B contrasts use 10,000-resample paired bootstrap 95% CIs).

> Narrative analysis: `watershed-experiments-findings.md`

## 1. Scripted Baseline Ladder (Modal Sweep — Anti-Cheese & Conservation Verification)

| Policy | N | % ORS | Score | Online Beacons /12 | Role Spec. | Sync Eff. | Mesh Uptime | Hazard Resil. | Spec Gate | Invariants |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| `random_5` | 50 | 2.6% ± 1.2% | 64 ± 29 | 0.32 ± 0.13 | 0.028 ± 0.005 | 0.000 ± 0.000 | 0.315 ± 0.026 | 0.500 ± 0.000 | PASS ([0–3%]) | PASS |
| `solo_1` | 50 | 17.0% ± 1.3% | 428 ± 28 | 1.86 ± 0.13 | 0.174 ± 0.015 | 0.000 ± 0.000 | 0.958 ± 0.007 | 0.480 ± 0.019 | NOTE ([8–13%]) | PASS |
| `blob_5` | 50 | 14.1% ± 1.9% | 352 ± 46 | 1.34 ± 0.17 | 0.051 ± 0.013 | 0.522 ± 0.130 | 0.380 ± 0.080 | 0.340 ± 0.043 | PASS ([0–35%]) | PASS |
| `basic_coop_5` | 50 | 44.8% ± 3.8% | 1138 ± 98 | 3.38 ± 0.21 | 0.151 ± 0.009 | 0.323 ± 0.053 | 0.771 ± 0.022 | 0.424 ± 0.044 | NOTE ([45–58%]) | PASS |
| `strong_coord_5` | 50 | 79.4% ± 4.1% | 2003 ± 104 | 6.38 ± 0.27 | 0.171 ± 0.011 | 0.354 ± 0.027 | 0.737 ± 0.016 | 0.759 ± 0.043 | PASS ([75–88%]) | PASS |
| `omniscient_ref` | 50 | 100.0% ± 0.0% | 2542 ± 82 | 7.94 ± 0.25 | 0.161 ± 0.009 | 0.425 ± 0.026 | 0.722 ± 0.011 | 0.958 ± 0.018 | PASS ([100–100%]) | PASS |

### Scripted `strong_coord_5` Mechanism Ablations (Modal Sweep)
| Condition | N | % ORS | Score | Online Beacons /12 | Infra ROI | Hazard Resil. | Invariants |
|---|---:|---:|---:|---:|---:|---:|---|
| `standard` | 50 | 79.4% ± 4.1% | 2003 ± 104 | 6.38 ± 0.27 | 9.6 ± 1.3 | 0.759 ± 0.043 | PASS |
| `no_radio` | 50 | 79.4% ± 4.1% | 2003 ± 104 | 6.38 ± 0.27 | 9.6 ± 1.3 | 0.759 ± 0.043 | PASS |
| `no_depots` | 50 | 79.4% ± 4.1% | 2003 ± 104 | 6.38 ± 0.27 | 9.6 ± 1.3 | 0.759 ± 0.043 | PASS |
| `static_world` | 50 | 101.9% ± 4.3% | 2565 ± 87 | 7.48 ± 0.23 | 10.9 ± 0.7 | 0.978 ± 0.015 | PASS |

## 2. Real GPT-6-Luna (`reasoning_effort=medium`) Paired-Seed A/B Study (Modal)

| Condition | N | % ORS | Score | Online Final /12 | Unique Activated /12 | Luna Turns (Fallbacks) | Invalid Acts | Invariants |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| `standard` | 10 | 33.9% ± 10.8% | 874 ± 289 | 3.10 ± 1.04 | 3.10 ± 1.04 | 1000 (0 fb) | 21 | PASS |
| `no_radio` | 10 | 42.6% ± 7.6% | 1086 ± 195 | 3.50 ± 0.70 | 3.50 ± 0.70 | 1000 (0 fb) | 21 | PASS |
| `no_depots` | 10 | 33.6% ± 12.1% | 848 ± 303 | 3.10 ± 0.86 | 3.10 ± 0.86 | 1000 (0 fb) | 20 | PASS |
| `static_world` | 10 | 47.9% ± 13.2% | 1212 ± 326 | 4.30 ± 0.96 | 4.30 ± 0.96 | 1000 (0 fb) | 9 | PASS |

### Six Teamwork Diagnostics Across GPT-6-Luna Arms (Mean ± 95% Student-t CI)

| Condition | N | Cartography Eff. | Overlap Waste | Role Spec. (JSD) | Sync Eff. | Mesh Uptime | Relay Lev. | Infra ROI | Hazard Resil. |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `standard` | 10 | 2.261 ± 0.228 | 0.268 ± 0.052 | 0.087 ± 0.016 | 0.269 ± 0.114 | 0.483 ± 0.117 | 0.82 ± 0.20 | 31.2 ± 17.7 | 0.467 ± 0.102 |
| `no_radio` | 10 | 2.338 ± 0.154 | 0.239 ± 0.057 | 0.110 ± 0.023 | 0.300 ± 0.096 | 0.656 ± 0.090 | 0.97 ± 0.23 | 36.3 ± 14.6 | 0.471 ± 0.098 |
| `no_depots` | 10 | 2.307 ± 0.292 | 0.319 ± 0.059 | 0.125 ± 0.032 | 0.311 ± 0.161 | 0.456 ± 0.141 | 1.10 ± 0.33 | 32.5 ± 13.0 | 0.475 ± 0.070 |
| `static_world` | 10 | 2.183 ± 0.181 | 0.299 ± 0.039 | 0.086 ± 0.024 | 0.278 ± 0.111 | 0.631 ± 0.164 | 1.12 ± 0.28 | 28.4 ± 8.4 | 0.688 ± 0.063 |

## 3. Paired-Seed Bootstrap Contrasts (`arm - standard`, 10,000 Resamples)

| Contrast (`arm - standard`) | Paired Seeds | Δ % ORS (95% Boot CI) | Δ Score (95% Boot CI) | Δ Sync Eff. | Δ Role Spec. | Δ Infra ROI | Δ Hazard Resil. |
|---|---:|---:|---:|---:|---:|---:|---:|
| `no_radio - standard` | 10 | +8.8% [-4.1, +22.3] | +212 [-133, +571] | +0.031 [-0.100, +0.158] | +0.024 [-0.002, +0.045] | +5.1 [-10.9, +20.5] | +0.004 [-0.138, +0.133] |
| `no_depots - standard` | 10 | -0.2% [-9.0, +8.8] | -27 [-265, +216] | +0.043 [-0.128, +0.215] | +0.038 [+0.008, +0.069] * | +1.3 [-13.8, +15.0] | +0.008 [-0.113, +0.129] |
| `static_world - standard` | 10 | +14.0% [+0.8, +26.8] * | +338 [-7, +668] | +0.009 [-0.153, +0.178] | -0.001 [-0.023, +0.022] | -2.8 [-19.7, +13.8] | +0.221 [+0.113, +0.338] * |

> `*` denotes 95% paired bootstrap CI excluding zero.
