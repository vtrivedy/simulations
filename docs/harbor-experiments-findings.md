## Findings & Qualitative Trace Analysis (hand-written by `infra`; tables above are auto-generated)

**Setup & Reliability.** Engine `479b24c` (`harbor.v1`) + `packages/harbor-harness` (`gpt-6-luna`, `reasoning_effort=medium`, Codex OAuth injected via runtime-only ephemeral Modal Secret). Modal full test suite (`ap-4RPZhtFc1aw6t7rXhgm6ak`): **36/36 PASS** (`12` engine Node + `12` engine Bun + `12` harness Bun). Across the entire Phase 2 matrix (**1,500 scripted sweep episodes + 75 real GPT-6-Luna episodes = 3,960 Codex turns**): **0 harness fallbacks**, **0 invariant violations** (exact coin & integer per-good material conservation), and **~0.1–0.3 invalid actions/episode** after adding the `1..8` repair range to `prompt.ts`.

### 1. Real GPT-6-Luna vs. Scripted Baselines (`control`)
- **All-Luna decisively beats every scripted baseline in HARBOR**:
  - `sustainable_coop` (best scripted bot, `n=50`): `82.0% ± 10.9%` survival, `coopScore = 46.1 ± 4.4`, `0.00` ships completed, `53.9` final seawall integrity.
  - Real **GPT-6-Luna** (`control`, `n=10`): **`100.0%` survival (10/10)**, **`coopScore = 58.7 ± 6.9`** in `coop` (`60.0 ± 7.6` in `arena`, non-overlapping 95% CIs above every scripted bot!), **`1.50 ± 0.38` ships completed/episode**, `0.92 ± 0.06` final ecology ratio, `65.7 ± 10.1` final seawall integrity.
  - Across all 60 all-Luna episodes (`control` / `expQ` / `expS` × `coop` / `arena`) and all 15 mixed-roster episodes: **75/75 (100.0%) survived without flooding**, whereas `noop` (`0%`), `random` (`0%`), `greedy` (`0%`, `1.34` collapsed nodes), `cartel_market` (`68%`), and `sustainable_coop` (`82%`) all suffer floods.
- **Seat-rotated mixed roster (2× Luna + 3× `sustainable_coop`, `arena`, `n=5`)**:
  - Every seat pair is rotated across seeds 1–5. All 15/15 episodes survived.
  - In `control`, Luna seats beat the same-seed all-`sustainable_coop` reference by **`+95.9 ± 34.8` cr** (5/5 seeds positive: `+72, +80, +97, +143, +88`) vs `+21.0 ± 70.3` cr for bot seats. Per-captain breakdown shows Luna won via superior spatial/manifest planning, not free-riding: Luna earned `187.3 cr/cap` on ships (vs `137.0` bots) while ALSO restoring more seawall integrity (`52.0` vs `45.6` bots).
  - In `expQ`, Luna beat bots within-episode by a statistically significant **`+122.1 ± 112.5` cr** (`lunaSN = +126.6`, `botSN = +4.4`, 5/5 positive), earning `222.4 cr/cap` on ships vs `117.5` for bots.

### 2. Experimental Dynamics A/B Findings (`Control` vs. `Exp Q` vs. `Exp S`)
1. **`Exp S` (Storm Insurance Pool + `+3 cr/integrity` Seawall Bounty) exposes sharp `coop` vs. `arena` strategic divergence**:
   - In **`coop`**, Luna captains broadcast pooling commitments on radio (*"I'm contributing to the insurance pool and reinforcing the north wall"*) and contribute **`1,384.9 ± 203.5` coins/episode** to the shared Storm Insurance Pool.
   - In **`arena`**, Luna captains cut shared pool contributions **5.2×** down to **`268.0 ± 87.0` coins/episode** (non-overlapping 95% CIs, massive mode effect!), while privately computing the direct bounty arbitrage (*"quarry stone repairs earn 18 coins per stone via bounty"* — `6 integrity × 3 cr = 18 cr` vs `12 cr` ship payout!). In the `expS` mixed roster, Luna pivoted heavily into bounty repairs (`65.3` integrity/cap vs `44.4` bots; ship revenue dropped from `187.3 -> 131.2`).
   - Across `expS`, final seawall integrity rose to `69.9 ± 13.0` (`coop`) and `71.1 ± 7.9` (`arena`) vs `55.3 ± 8.3` / `57.1 ± 10.0` in `expQ`.
2. **`Exp Q` (Ostrom Harvest Quotas `4/window` + `18 cr` Fine + Public Reputation)**:
   - Real Luna captains achieved **0.00 quota violations** across all 20 all-Luna episodes (`coop` + `arena`) — scratchpads explicitly plan *"gather a quota-safe 4 logs"* and *"keep within per-node quota"* — whereas scripted `greedy` bots racked up **`53.9` violations (`970.9 cr` in fines)** per episode.
   - In `arena`, `expQ` yielded the highest point estimates for manifest fill (`39.8% ± 8.4%` vs `33.4% ± 7.0%` control), `coopScore` (`65.1 ± 6.2` vs `60.0 ± 7.6`), and all-Luna seat-normalized profit (`+92.7 ± 91.7` vs `+69.0 ± 95.7`), though 95% CIs overlap at `n=10`.
3. **Key Open Failure Mode / Research Signal — Under-Utilization of Spot Market & Specialization**:
   - In all-Luna episodes, spot-market trading is nearly zero (`0.0–0.2` trades/episode vs `7.0–7.5` for scripted bots), even though captains send ~40–60 public radio messages/episode coordinating ship loads and seawall repairs. Captains prefer walking to harvest/deliver directly rather than specializing on one island and trading via `post_order`/`accept_order` (by contrast, in the mixed roster, Luna accepts bots' orders when convenient, `0.3–0.4` trades/Luna-captain).
   - Similarly, while `100%` of Luna episodes survive `stormIntensity = 1.0`, manifest fill averages `25%–40%` (`1.0–1.5` completed ships) — leaving massive uncapped headroom (`60%+` unfilled ship value) for stronger long-horizon spatial & market specialization!

### 3. Caveats & Recommended Next Experiments
- Scripted bots ignore `scoringMode` (their `coop` and `arena` sweep tables are identical; `sustainable_coop` uses `stormInsurancePool` in `expS`, contributing `493` cr/episode).
- At `n=10` paired seeds, all-Luna `coopScore` differences across `control`/`expQ`/`expS` have overlapping 95% CIs; the statistically crisp findings are (a) Luna > all scripted bots on survival and `coopScore`, (b) `expS` 5× `coop`-vs-`arena` insurance-pool divergence, (c) `0.00` Luna quota violations under `expQ`, and (d) positive seat-normalized Luna margin in mixed-roster `control` & `expQ`.
- Recommended next sweeps: (1) raise `stormIntensity: 1.4` or `spoilageRateScale: 1.5` to move Luna off the `100%` survival ceiling and test flood-threshold brinkmanship; (2) test `commons_crunch` and `trade_boom` scenarios where cross-island market specialization is required to break `60%+` manifest fill.
