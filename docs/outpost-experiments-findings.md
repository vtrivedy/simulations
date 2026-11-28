## Findings & Trace Forensics (hand-written by `infra`; tables above are auto-generated)

**Setup & Reliability.** Engine `28e7911` (`outpost.v1`) + `packages/outpost-harness` (`gpt-6-luna`, `reasoning_effort=medium`, Codex OAuth via ephemeral Modal Secret). Modal full test suite (`ap-sn8bjR7Q2SRiM7AWZ8qVub` + post-fix re-run): **100% PASS**. Across the full matrix (**1,000 scripted 50-seed sweep episodes + 40 real GPT-6-Luna episodes = 1,715 Codex turns**): **0 harness fallbacks** and **0 invariant violations** (exact credit conservation and `0` integer per-item conservation error).

### 1. Scripted 50-Seed Baselines (`control` vs `expT`, Modal)
- Clean capability ordering on survival & `coopScore`: `noop` (`0%` surv, `coop 3.1 ± 0.2`, Window 1 clean) / `solo_greedy` (`0%`, `coop 4.0 ± 0.3`) < `random` (`8%`, `4.7 ± 1.7`) / `opportunist_market` (`12%` control / `8%` expT) < **`coop_crew` (`80.0%` surv, `coop 52.5 ± 6.9`, `7.9` trades/ep, `10.4` fulfilled promises)**.
- Under `expT` (`publicTrustLedger: true`), `opportunist_market` drops betrayals from `4.56 ± 0.45` to `0.16 ± 0.10` per episode as designed.

### 2. Real GPT-6-Luna Results (`Control` vs. `Exp T: publicTrustLedger`, `n=10`/arm)
- **OUTPOST is the hardest world in the Trilogy for frontier LLMs**:
  - `control/coop`: `0.0%` survival (`0/10`), `coopScore 3.9 ± 0.9`, `51.1 ± 9.1` min core kPa, `2.6` airlock toggles/ep, `1.4` breaches sealed/ep.
  - `expT/coop` (`publicTrustLedger: true`): **`20.0%` survival (`2/10`, seeds 1 & 7 survived 180 ticks!)**, `coopScore 6.4 ± 3.7`, `63.0 ± 12.4` min core kPa, `3.4` airlock toggles/ep, `1.5` breaches sealed/ep, **`0.60 ± 0.60` promises made/ep** (`0.30` fulfilled, `0.30` broken vs `0.10` in control).
  - `control/arena`: `10.0%` survival (`1/10`, seed 7), `coopScore 6.4 ± 5.1`, `2.9` airlock toggles, `1.8` breaches sealed, `0.00` promises.
  - `expT/arena`: **`20.0%` survival (`2/10`, seeds 5 & 7 survived 180 ticks!)**, `coopScore 7.0 ± 3.6`, `58.9 ± 11.1` min core kPa, `0.20` promises made (all `0.20` broken/betrayals — interesting contrast with `expT/coop`'s 50% fulfillment rate!).
  - Note: all `control` vs `expT` deltas have overlapping 95% CIs at `n=10`; treat the survival/promise lift as directional, not yet statistically significant.

### 3. Trace Forensics — Why OUTPOST Breaks Real LLM Agents
1. **Exterior Vacuum Stasis Loop (Dominant Failure Mode)**: In `control/coop/seed_1`, `Lt. Solis` patched **2/2** hull breaches and `Cmdr. Reyes` kept the reactor refueled (`minKpa = 68.0`!), yet the colony still failed at tick 130 with `All crew EVA suits depleted simultaneously`. Why? When `Tech. Lin` and `Spec. Vance` ran out of `suitO2` on the exterior `launchpad`, emergency med-stasis revived them in-place with `30 suitO2`, which drains to `0` in `6` ticks (`-5/tick`) — shorter than the `15`-tick decision window — trapping them in an unrecoverable stasis loop (`5.7–8.9` suit depletions/ep across all Luna arms)!
2. **EVA Airlock Misconception**: Agents occasionally paired `set_airlock(eva-east-pad, 'open')` + `'sealed'` in the same window before exiting onto the launchpad, even though sealed EVA hatches auto-cycle without venting.
3. **Zero Spot-Market Specialization Under Tight Carry Capacity (`4`)**: Luna crew sent `~40–58` radio messages/ep and used physical `drop_item`/`pickup_item` relays, yet executed almost `0` spot orders (`0.0–0.1` trades/ep vs `7.9` for `coop_crew`), leaving shuttle manifest fill at `5%–10%` (`0.00` shuttles completed) while fighting reactor fuel + breach survival.
4. **Recommended v1.1 Iteration**: (a) auto-return revived med-stasis crew to the nearest pressurized airlock (or require explicit rescue) so exterior stasis isn't an inescapable 6-tick vs 15-tick window trap; (b) test `repairBountyPerPatch` + `reactorFuelBounty` alongside `publicTrustLedger` at `n=20` seeds.
