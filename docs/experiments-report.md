# GridWorks Experiments (index)

| Report | Engine / prompt | Real-agent setup | Status |
|---|---|---|---|
| [`experiments-report-v1.2.md`](experiments-report-v1.2.md) | **Standing Orders + Imbalance Pricing** (`a48bf57`+`a39caaa`) | `gpt-6-luna`, effort `medium`, **15 paired seeds/arm** (120 real eps, 4,975 turns), Control / Exp C / Exp D / Exp CD | **current** |
| [`experiments-report-v1.1.md`](experiments-report-v1.1.md) | calibrated start state, seat-normalized arena, neutral prompt (`f3cff57`+`bdbfe39`+seat-norm) | `gpt-6-luna`, effort `medium`, 10 paired seeds/arm + 5 seat-rotated mixed-roster seeds, Control/Exp A/Exp C | previous milestone |
| [`experiments-report-v1.0.md`](experiments-report-v1.0.md) | pre-calibration (`6e24979`): tick-0 shortfall, peaker-discouraging prompt | `gpt-6-luna`, effort `low`, 5 paired seeds/arm, Control/Exp A/B/C | superseded; kept for the record |

Headline (v1.2): Across **120 real `gpt-6-luna` episodes** (`4,975` Codex turns, `0` fallbacks, `0` invariant violations) and `1,600` scripted sweep episodes on Modal, real Luna agents adopted sub-window Standing Orders in **`60/60` (100%)** of enabled runs (`5.5–8.5` relay triggers/ep). On paired seeds (`n=15`), Imbalance Pricing (`expC`) significantly hurt `coop` survival (`60.0% -> 13.3%`, paired `Δ = -24.89 ± 15.68`), and Standing Orders (`expCD`) **statistically rescued** `expC` (`13.3% -> 46.7%`, paired `Δ = +19.65 ± 15.74`). In `arena`, `expD` reached the highest real-agent survival (`66.7%`, `coopScore 54.54`), though `control -> expD` CIs still overlap at `n=15` and real LLMs fire fewer relays (`6.4–8.5`) than `StandingOrderBot` (`14.1`, `86.0%` survival). See [`experiments-findings-v1.2.md`](experiments-findings-v1.2.md).

Reproduce: `python3 modal_runner/run_experiments.py --root runs/exp_v1_2 --out docs/experiments-report-v1.2.md --title "GridWorks v1.2 (Standing Orders) Experiments Report" --findings docs/experiments-findings-v1.2.md run --only control,expC,expD,expCD --luna-seeds 1,2,3,4,5,6,7,8,9,10,11,12,13,14,15 --effort medium --max-parallel 2 --max-containers 5`
