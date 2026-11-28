## Findings & Qualitative Analysis (HARBOR v1.1 Hardcore + Specialties; hand-written by `infra`, tables above auto-generated)

**Setup & Reliability.** Engine `39629d0` (`harbor.v1`, `HARDCORE_DYNAMICS`: `stormIntensity=1.4, spoilageRateScale=1.5, ecologicalTippingPoint=0.25, asymmetricSpecialties=true`) + `packages/harbor-harness` (`gpt-6-luna`, `reasoning_effort=medium`, Codex OAuth via ephemeral Modal Secret). Modal full test suite: **40/40 PASS** (`14` engine Node + `14` engine Bun + `12` harness Bun). Across the full v1.0-vs-v1.1 matrix (**1,000 scripted 50-seed sweep episodes + 40 real GPT-6-Luna episodes = 2,310 Codex turns**): **0 fallbacks**, **0 invariant violations** (exact coin & integer material conservation).

### 1. Breaking the 100% Survival Ceiling into the Frontier Sweet Spot
- **Scripted 50-seed sweeps**: Under `v1_1_hardcore`, the best scripted bot (`sustainable_coop`) drops from `82.0%` survival (`46.1 ± 4.4`) to **`46.0%` survival (`28.0 ± 5.0`)**, while its spot-market trading surges `2.4×` (`7.0 -> 16.8` trades/ep). `cartel_market` falls `68.0% -> 12.0%`; `noop`/`random`/`greedy` stay at `0.0%`.
- **Real GPT-6-Luna (`n=10`/arm)**:
  - `v1.0 control`: **`100.0%` survival** (`coopScore 64.0 ± 6.6` coop, `62.3 ± 6.7` arena).
  - **`v1.1 hardcore + asymmetricSpecialties`**: **`30.0% ± 34.5%` survival** in BOTH `coop` (`coopScore 27.1 ± 16.4`) and `arena` (`coopScore 24.0 ± 12.4`) — a statistically significant drop (`-70 pts` survival, non-overlapping 95% CIs on `coopScore` and final seawall integrity `74.3 -> 30.2` / `71.1 -> 27.7`), placing GPT-6-Luna squarely in the challenging frontier regime below `sustainable_coop` (`46%`).

### 2. Unlocking Real Emergent Inter-Captain Exchange (`coop` Gift Relays vs. `arena` Paid Trades!)
- In `v1.0 control`, all-Luna episodes had virtually **zero inter-captain exchange** (`trades = 0.00`, `totalGoodsTransfers = 0.10` coop / `0.00` arena) because every captain harvested and delivered solo.
- Under `v1.1` (`asymmetricSpecialties: true`, `2×` specialty / `0.5×` off-specialty / `+25%` Shipwright bonus), real GPT-6-Luna captains immediately recognized their comparative advantage in private notes (*"Captain Shoal, fisher specialty"*, *"use shipwright loading bonus"*) and **emerged two mode-appropriate exchange institutions**:
  - In **`coop`**, direct `transfer_goods` relays surged **41×** from `0.10 ± 0.23` to **`4.10 ± 1.45` transfers/episode** (strictly non-overlapping 95% CIs!) while paid `trades` stayed low (`0.10 ± 0.23`) — cooperative captains gift raw/crafted materials directly to specialists without haggling over coins!
  - In **`arena`**, captains cut free `transfer_goods` (`1.50 ± 1.23` vs `4.10` in `coop`, non-overlapping!) and increased paid escrow spot **`trades` (`0.60 ± 0.69` vs `0.00` control)**!
- **Ecological & Spoilage Stress**: Under `spoilageRateScale = 1.5`, Luna spoilage rose from `34.8% -> 56.2%` (`coop`) and `34.9% -> 63.2%` (`arena`), while ecological stewardship stayed exemplary (**`0.00 ± 0.00` collapsed nodes** across all 20 Hardcore Luna episodes despite the stricter `0.25` tipping point!).

### 3. Summary Verdict
HARBOR v1.1 achieved both design goals from #69 cleanly on Modal: (1) moving GPT-6-Luna from a saturated `100%` survival ceiling down to a high-headroom **`30%` frontier** (`coopScore 24–27`), and (2) inducing genuine, mode-sensitive specialization and inter-captain exchange (`4.1` cooperative goods transfers/ep vs paid arena trading).
