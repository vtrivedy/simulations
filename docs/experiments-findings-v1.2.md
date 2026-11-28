## Findings (GridWorks v1.2 — Standing Orders & Imbalance Pricing A/B)

### Scope & Execution Integrity
- **All runs executed on Modal**: `1,600` scripted baseline sweep episodes (`50` paired seeds × `4` bots × `4` treatments × `2` modes) + **`120` real `gpt-6-luna` multi-agent episodes** (`15` paired seeds `1..15` × `4` treatments × `2` modes, reasoning effort `medium`, **`4,975` total Codex turns**: `2,370` in `coop`, `2,605` in `arena`).
- **Zero harness fallbacks & zero invariant violations**: `0/4,975` fallback turns (`100.0%` schema-valid structured outputs) and `1,720/1,720` episodes passed every physics, frequency, battery, conservation, and standing-order invariant.

### Key Findings

1. **Universal Real-Agent Adoption of Standing Orders (`60/60 = 100%` of `expD`/`expCD` episodes)**:
   - Every single real `gpt-6-luna` episode with `standingOrders: true` programmed and fired sub-window automatic relay protection:
     - `expD coop`: **`6.4 ± 1.2`** relay triggers/ep (`15/15` episodes > 0)
     - `expD arena`: **`8.3 ± 2.1`** relay triggers/ep (`15/15` episodes > 0; peak `seed 2` with `18` triggers, survived, `coopScore 74.9`)
     - `expCD coop`: **`5.5 ± 1.7`** relay triggers/ep (`15/15` episodes > 0; best `seed 13` with `11` triggers, survived, `coopScore 80.3`)
     - `expCD arena`: **`8.5 ± 2.2`** relay triggers/ep (`15/15` episodes > 0; best `seed 9` with `16` triggers, survived, `coopScore 71.3`)
   - Concrete real-trace behavior (`runs/exp_v1_2/expCD/eval_coop/seed_13_luna_coop.jsonl`, T26 shock at `59.4053 Hz` between decision windows): three operators' standing relays fired simultaneously (`op-west` `freq_below<59.5 -> discharge_battery(west-bat, 10 MW)`, `op-north` `freq_below<59.5 -> shed_load(north-load, 4 MW)`, `op-east` `freq_below<59.5 -> discharge_battery(east-bat, 20 MW)`), followed at T38 (`59.3773 Hz`) by `op-south` shedding `5 MW`, carrying the grid to full survival. Similarly in `runs/exp_v1_2/expD/eval_arena/seed_2_luna_arena.jsonl` at T44 (`59.4272 Hz`), all five operators' relays fired together (`+30 MW` peaker ramp, `35 MW` battery discharge, `18 MW` surgical load shed).

2. **Scripted Baseline Unlock (`StandingOrderBot`, `n=50`)**:
   - Enabling `standingOrders: true` lifts `standing` bots from **`50.0% ± 14.3%` -> `86.0% ± 9.9%`** survival and **`49.81 ± 8.45` -> `70.02 ± 6.29`** `coopScore` (`14.1 ± 1.6` relay triggers/ep) across both `expD` and `expCD` — a statistically decisive `+36.0 pp` survival jump with non-overlapping 95% CIs.
   - Notably, in `expCD`, standing orders also slash imbalance-pricing credit churn for `standing` bots by **60%** (`8,234 ± 2,098` -> `3,277 ± 1,190` credits).

3. **Imbalance Pricing (`expC`) Hurts Real GPT-6-Luna in `coop`, and Standing Orders (`expCD`) Statistically Rescue It**:
   - Paired-seed `control -> expC` in `coop` (`n=15` paired seeds): **`-24.89 ± 15.68`** `coopScore` (`51.51 ± 15.09` -> `26.62 ± 10.00`, survival **`60.0%` -> `13.3%`**, `W/L = 3/12`) — a statistically significant drop! Under imbalance penalties alone, cooperative Luna agents traded less (`4.9 ± 1.5` -> `3.3 ± 1.1`), communicated less (`37.5 ± 9.7` -> `23.9 ± 8.3` public msgs), and ran tighter export margins that collapsed between 6-tick windows.
   - Adding Standing Orders (`expC -> expCD` in `coop`, `n=15` paired seeds): **`+19.65 ± 15.74`** `coopScore` (`26.62 ± 10.00` -> `46.27 ± 15.64`, survival **`13.3%` -> `46.7%`**, `+33.3 pp`, `W/L = 10/5`) — a **statistically significant rescue** restoring survival near control levels (`p < 0.05` on paired delta CI excluding zero).

4. **Mode-Dependent Lift in `arena` vs. Scripting-to-LLM Tuning Gap in `coop`**:
   - In `arena` mode, Standing Orders improved real `gpt-6-luna` point estimates under both base and imbalance regimes: `control -> expD` (`53.3%` -> **`66.7%`** survival, `47.89` -> **`54.54`** `coopScore`, paired `Δ = +6.65 ± 16.94`, `W/L = 8/7`) and `expC -> expCD` (`40.0%` -> `60.0%` survival, `41.21` -> `49.61` `coopScore`, paired `Δ = +8.40 ± 18.92`, `W/L = 9/6`). `expD arena` achieved the highest survival (`66.7%`) and `coopScore` (`54.54`) of any real-agent arm.
   - **Honest statistical caveat**: Because `n=15` paired binary-survival episodes have wide variance (`±27–29 pp`), `control -> expD` CIs overlap in both `arena` (`+6.65 ± 16.94`) and `coop` (`-7.23 ± 22.79`, `W/L = 6/9`). Moreover, real `gpt-6-luna` fired roughly half as many relays in `expD coop` (`6.4 ± 1.2`) as `StandingOrderBot` (`14.1 ± 1.6`), indicating that frontier LLMs immediately grasp *how* to program standing orders (`100%` adoption) but do not yet tune aggressive, zero-hesitation tick-0 relay thresholds as systematically as a hard-coded protection controller.

### Recommended Viewer Replay Traces (Local `runs/exp_v1_2/`)
- **Co-op Imbalance + Standing Orders Rescue**: `runs/exp_v1_2/expCD/eval_coop/seed_13_luna_coop.jsonl` (`coopScore 80.3`, `11` relay triggers, full survival).
- **Arena Multi-Operator Relay Cascade Defense**: `runs/exp_v1_2/expD/eval_arena/seed_2_luna_arena.jsonl` (`coopScore 74.9`, `18` relay triggers, full survival).
