# GridWorks Experiments (index)

| Report | Engine / prompt | Real-agent setup | Status |
|---|---|---|---|
| [`experiments-report-v1.1.md`](experiments-report-v1.1.md) | calibrated start state, seat-normalized arena, neutral prompt (`f3cff57`+`bdbfe39`+seat-norm) | `gpt-6-luna`, effort `medium`, 10 paired seeds/arm + 5 seat-rotated mixed-roster seeds, Control/Exp A/Exp C | **current** |
| [`experiments-report-v1.0.md`](experiments-report-v1.0.md) | pre-calibration (`6e24979`): tick-0 shortfall, peaker-discouraging prompt | `gpt-6-luna`, effort `low`, 5 paired seeds/arm, Control/Exp A/B/C | superseded; kept for the record |

Headline (v1.1, honest version): the calibration and prompt fixes removed the artifacts found in v1.0 (peakers now used 74% of the time when needed, trades and some mutual aid occur), and every Codex-backed episode ran with 0 harness fallbacks and 0 invariant violations. But at these sample sizes **none of the three dynamics treatments is statistically distinguishable from control for real agents**, and no Luna-vs-bot ranking is supported. See the findings section of the v1.1 report for the numbers, caveats, and what to run next.

Reproduce: `python3 modal_runner/run_experiments.py --root runs/exp_v1_1 --out docs/experiments-report-v1.1.md --title "GridWorks v1.1 (calibrated) Experiments Report" --findings docs/experiments-findings-v1.1.md run --only control,expA,expC --luna-seeds 1,2,3,4,5,6,7,8,9,10 --effort medium --mixed-seeds 1,2,3,4,5`
