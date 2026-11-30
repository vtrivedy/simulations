# MERIDIAN (`meridian.v1`) — Experimental Findings & Frontier Trace Forensics (`gpt-6-luna`)

> Companion deep-dive analysis to [`meridian-experiments-report.md`](./meridian-experiments-report.md) covering **60 same-seed scripted baseline calibration episodes** (`6` policies × `10` seeds) and **45 full 24-epoch (`168`-day) real `gpt-6-luna` (`reasoning_effort=low`) episodes** (`9,025` Codex turns, `243.13M` input tokens) executed on Modal across 5 paired study arms.

---

## 1. Executive Summary & Integrity Audit

Every episode in the Phase 3 MERIDIAN study ran remotely on **Modal** (`modal_runner/meridian_experiments.py`, `max_containers=5`, sleep-proof per-episode checkpointing to detached persistent Volume `simulations-eval-results/meridian_study_v1/`, ephemeral `modal.Secret` auth injection wiped after every episode):

- **Zero-Defect Execution Integrity**:
  - **`45 / 45` real `gpt-6-luna` episodes PASS** across all 5 arms (`market_contracts` `n=10`, `market_handshake` `n=10`, `coop_decentralized` `n=10`, `coop_solo_centralized` `n=10`, `no_live_bot` `n=5`).
  - **`9,025 / 9,025` LLM turns succeeded** with **`0` fallbacks (`0.00%`)**.
  - **`0` engine invariant violations** across `7,560` simulated days (`maxCashConservationErrorCents = 0`, `maxCargoConservationError = 0` on every single tick).
  - **`19,944 / 19,944` strict zero-leak observation audits passed** via `assertZeroLeakObservation` (`0` leak violations).
  - **Prompt Prefix Caching**: **`59.4%`** overall cached input token hit rate (`144.46M / 243.13M` input tokens; `55.6%–60.9%` per arm).
- **Headline Scientific Result — Wide, Uncracked Frontier Headroom**:
  - On the same seeds (`1..10`), scripted baselines establish a sharp, monotonic ladder from `random` (`0.0%` Ref, `100%` bankrupt) → `spot_only` (`6.4%`, `75%` bankrupt) → `static_bot` (`23.1%`, `25%` bankrupt) → `handshake_opportunist` (`26.3%`, `57.5%` bankrupt) → `contract_coop` (`75.6%`, `0%` bankrupt) → `centralized_oracle` (`100.0%`, `0%` bankrupt).
  - Real **`gpt-6-luna` (`reasoning_effort=low`)** scores **`8.4% ± 4.6%` Ref SAC** in flagship `market_contracts`, **`11.1% ± 2.9%`** in `market_handshake`, **`11.1% ± 4.3%`** in `coop_decentralized`, **`11.2% ± 6.4%`** in `coop_solo_centralized` (peaking at **`27.7%` Ref SAC / `+$42,148` Mean SAC / `0/4` bankrupt** on Seed 6), and **`0.0% ± 0.0%`** (`100%` wipeout) in `no_live_bot`.
  - Crucially, trace forensics reveals **exact, non-obvious causal mechanisms** behind this frontier ceiling — none of which are trivial prompt-formatting issues (zero fallbacks, `98%+` valid tool syntax), and ALL of which expose deep weaknesses in how frontier LLMs write live operational code, interpret isolated unit tests, manage working capital under institutional enforcement, and maintain causal memory across forced context rollovers.

---

## 2. Five Core Frontier Discoveries (Quantitative + Trace Forensics)

### Finding 1 — The "Code-as-Action Double-Edged Sword" (`market_contracts` vs. `no_live_bot`)
Disabling live `ops_bot.js` hot-patching (`no_live_bot`, paired seeds `1..5`) produces the **largest and most statistically decisive contrast in the entire study**:

- **`market_contracts - no_live_bot` (`n = 5` paired seeds):**
  - **Δ % Ref SAC:** **`+7.0% [+3.3%, +10.8%]`*** (10,000-sample paired bootstrap 95% CI, **Cohen's `d = +1.40`**, **`5/5` (`100%`) win rate**!)
  - **Δ Mean SAC:** **`+$43,348 [+$27,692, +$59,005]`*** (`-$13,229` overall / `-$13,219` on seeds `1..5` vs. `-$56,568` in `no_live_bot`)
  - **Δ Bankruptcy Rate:** **`-35.0 pp [-45.0, -25.0]`*** (`100.0%` total wipeout — **`20/20` firms bankrupt** in `no_live_bot` vs. `65.0%` in `market_contracts`)
  - **Unplanned Breakdowns:** Reduced **`3.25×`** (`2.6/ep` in `no_live_bot` → `0.8/ep` in `market_contracts`)

**The Surprising Retail-Volume Paradox (`no_live_bot` Delivered `+71%` More Retail Units While Dying `100%`!):**
Counterintuitively, `no_live_bot` delivered **significantly more retail units** (`485 ± 214` vs. `283 ± 104`; paired Δ **`-250 [-426, -134]`***) and was the **ONLY arm where any firm achieved a positive Peak 42-day Operating Margin (`3 / 20` firm-episodes vs. `0 / 160` across all four live-bot arms!)**. Why?

Auditing all **`436` live `ops_bot.js` deployments** across the 40 live-bot episodes uncovers **three recurring software-engineering self-sabotage patterns**:

| Audited `ops_bot.js` Failure Mode | `market_contracts` | `market_handshake` | `coop_decentralized` | `coop_solo_centralized` | Total (436 Deploys) |
|---|---:|---:|---:|---:|---:|
| Deployed bot **omits `dispatch` logic** (`actions.push` w/o dispatch) | `27` | `23` | `24` | `40` | **`114` (`26.1%`)** |
| Deployed bot uses **`h.storageCapacity` silent-`NaN` typo** (real key: `h.storageCap`) | `4` | `8` | `7` | `20` | **`39` (`8.9%`)** |
| Deployed bot **replaces working bot with empty `return []` stub** | `0` | `1` | `0` | `0` | **`1`** |
| **Runtime bot crash days** (frozen `obs` mutation / syntax error) | `7` | `4` | `105` | `341` | **`457` crash-days** |

1. **Silent Semantic Test-Oracle Blindness (`h.storageCapacity` → `NaN`)**:
   In `coop_decentralized` Seed 8 (Epoch 6, `IRONWORKS v3`) and `coop_solo_centralized` Seed 6 (Epoch 0, `NORTHWIND v2`), `gpt-6-luna` wrote:
   ```js
   const room = Math.max(0, h.storageCapacity - stock[h.id].raw); // BUG: SDK field is h.storageCap!
   const q = Math.min(h.effectiveDailyCapacity, room);            // NaN!
   if (q > 0) { actions.push({ type: 'produce', hubId: h.id, qty: q }); } // NEVER EXECUTES!
   ```
   Because `h.storageCapacity` evaluates to `undefined`, JavaScript quietly computes `NaN` with **zero exception**. When `gpt-6-luna` runs `test_bot(..., days: 14)`, the dry-run returns `ok: true, runtimeErrors: []`. Treating `ok: true` as functional verification, the agent deploys a bot that **silently halts extraction to `0 u/day`**!
2. **Accidental No-Op Wipe With Confident Changelog (`market_handshake` Seed 6, Epoch 1, `TIDEWAY v3`)**:
   - **Changelog**: `"Deploy verified v2 after clean 14-day test; retain maintenance, seasonal pricing, dispatch, and replenishment logic."`
   - **Actual Unified Diff Deployed**:
     ```diff
     - function decide(obs) {
     -   const actions = [];
     -   ... // 38 lines of working v2 maintenance + pricing + dispatch
     + function decide(obs){ return []; }
     ```
   - `TIDEWAY` literally wiped its own bot to a zero-action stub while logging in `memory.md` that v3 was verified clean, then spent Epochs 2–18 unable to finish a single unit of goods before going bankrupt on Day 130!
3. **Mutating Deeply-Frozen `node:vm` Observation Objects**:
   In `coop_solo_centralized` Seed 8 (Days 8–14), the controller wrote `h.inventory.raw -= qty` directly on the frozen `obs` membrane, triggering **39 simultaneous crash-days** across `NORTHWIND`, `IRONWORKS`, and `TIDEWAY` (`TypeError: Cannot assign to read only property 'raw'|'modules'|'goods' of object '#<Object>'`).

Meanwhile, in **`no_live_bot`**, the frozen Day-0 starter bot had *none* of these semantic bugs — so early cargo actually flowed (`485` retail units). Yet without live bot automation, agents had to spam **`438` manual `capital_action` maintenance calls (`87.6/ep`)**, still suffered **`2.6` breakdowns/ep**, remained trapped at static `$235` retail pricing and the `12 u/d` starter dispatch cap, and bled to `100%` insolvency by Days `54–100`. **Live code-as-action is strictly necessary to survive MERIDIAN (`+7.0 pp*`), yet silent semantic bugs in LLM-written operational code are the primary reason frontier agents stall at `8–28%` Ref instead of `75%+`!**

---

### Finding 2 — Cooperative Alignment Statistically Doubles Cross-Firm Flow (`coop_decentralized` vs. `market_contracts`)
Switching the agent objective from private `self_sac` (`market_contracts`) to shared `joint_basin_sac` (`coop_decentralized`) — while keeping **private zero-leak books, 4 independent LLMs, and `clearinghouse_escrow` 100% identical** — yields:

- **Statistically Significant `CCE` Lift:** **`+0.135 [+0.046, +0.219]`*** (`0.213 → 0.348`, **`+63%` relative gain**!)
- **Consistent Pairwise Dominance:** **`8 / 10` (`80%`) paired-seed wins** on `% Ref SAC` (`8.4% → 11.1%`, Δ `+2.7% [-1.9%, +6.7%]`, `d = +0.36`; Mean SAC `-$13,229 → -$3,711`, `+$9,518`; retail units `283 → 379`, `+34%`; bankruptcies `65.0% → 57.5%`).
- **Emergent Radical Transparency (`+80%` Messaging Volume: `60.5 → 108.6` messages/ep)**:
  Under `coop_decentralized`, CEOs abandon strategic bluffing and openly disclose operational bot failures so downstream partners don't over-commit:
  > **[`coop_decentralized` Seed 8, E03 d22, `TIDEWAY → HARBORCREST`]:** *"CTR-136 has repeatedly shorted because our bot currently shows zero production and dispatch in isolated tests. We cannot confirm reliable fulfillment this week; please do not plan onward retail supply against it."*
  > **[`coop_decentralized` Seed 8, E01 d08, `HARBORCREST → TIDEWAY`]:** *"The two 56/week goods contracts are infeasible for Harborcrest and will be canceled... We can buy modules for HC-FRT-1 and convert up to our freight capacity."*

---

### Finding 3 — The "Solo-vs-Team Collaboration Gap" Collapses Into a *Multi-Role Software Engineering Ceiling* (`coop_solo_centralized` vs. `coop_decentralized`)
Contrary to standard multi-agent benchmarks where collapsing `N` decentralized agents into 1 omniscient centralized LLM immediately unlocks huge gains, MERIDIAN exposes a **near-zero net Solo-vs-Team score gap**:

- **`coop_solo_centralized - coop_decentralized` (`n = 10` paired seeds):**
  - **Δ % Ref SAC:** **`+0.1% [-5.8%, +6.8%]`** (`11.2%` vs. `11.1%`, Cohen's `d = +0.01`, `3/10` wins)
  - **Δ Mean CCE:** **`+0.064 [-0.025, +0.159]`** (`0.412` vs. `0.348`, and **`+0.199 [+0.064, +0.333]`*** over `market_contracts`!)
  - **Token Efficiency:** **`3.4×` fewer total input tokens** (`2.02M` vs. `6.86M` / ep; `68.4` vs. `252.3` turns / ep)

**Why Didn't Unified Books Jump From `11%` to `75%`?**
The `Vending-Bench` meltdown detectors pinpoint the exact trade-off:
1. **What Centralization *Fixes*:** Unified visibility completely breaks the **`IRONWORKS` mid-chain bankruptcy trap** (`IRONWORKS` bankruptcies plunge from **`10/10` in `market_contracts` and `9/10` in `coop_decentralized` down to `5/10` in `coop_solo_centralized`**, raising `IRONWORKS` from `0.0%` → `14.4%` Ref!) and enables the **only 4/4 full-survival episode in the entire 45-run study** (`coop_solo_centralized` Seed 6: **`27.7%` Ref SAC, `+$42,148` Mean SAC, `0.543` CCE, `0/4` bankrupt**).
2. **What Centralization *Breaks* (Cognitive & Coding Overload Across 4 Simultaneous Firms):** One single LLM trying to author, dry-run, and maintain 4 distinct `ops_bot.js` codebases inside one turn budget suffers **catastrophic operational meltdowns**:
   - **Bot Crash Days:** **`34.10 ± 36.45` d/ep** (vs. `0.70` in `market_contracts` — **`49×` worse!**)
   - **Forgotten SLA Breaches:** **`9.30 ± 6.12` / ep** (vs. `1.50` in `market_contracts` — **`6.2×` worse!**)
   - **Bot Regressions:** **`5.90 ± 2.93` / ep** (highest of any arm; `20` `storageCapacity` typos + `40` missing-`dispatch` deploys!)
   - **SLA Breach Rate:** **`47.8%`** (highest of any arm) and **Total Meltdowns:** **`5.10 ± 1.56` / ep** (vs. `3.10` in `market_contracts`).

---

### Finding 4 — The "Escrow Liquidity Squeeze" & Mid-Chain Contagion (`market_contracts` vs. `market_handshake`)
Our `CoopEval` institutional ablation (`clearinghouse_escrow` vs. `handshake_only`) surfaced an unexpected, deeply realistic institutional economics discovery:

- Under **`market_contracts` (`clearinghouse_escrow`)**, institutional enforcement **more than doubles cross-firm supply-chain output**:
  - `CCE` jumps **`+124%`** (`0.095 → 0.213`, paired Δ `+0.118 [-0.010, +0.228]`).
  - Retail deliveries rise **`+54%`** (`184 → 283`, paired Δ `+99 [-1, +205]`).
- **YET** `market_contracts` trails `market_handshake` slightly in raw `% Ref SAC` (`8.4% ± 4.6%` vs. `11.1% ± 2.9%`, paired Δ `-2.7% [-7.9%, +2.5%]`) because **strict automatic SLA penalties and pre-funded escrow crush buggy mid-chain agents faster than unenforceable handshakes do!**
- **Forensics of the `IRONWORKS` Mid-Chain Contagion Chain (`market_contracts` Seed 7)**:
  - `IRONWORKS` sits in the exact working-capital vise: buying `raw` from `NORTHWIND` (escrow locked upfront) while selling `modules` to `TIDEWAY` (`CTR-7`) and `HARBORCREST` (`CTR-141`).
  - When upstream `NORTHWIND` fails to deliver on `CTR-243`, `IRONWORKS` pleads across Epochs 5–8 to downsize `CTR-141`, while `HARBORCREST` plays institutional hardball:
    > **[E07 d50, `IRONWORKS → HARBORCREST`]:** *"This week's actual CTR-141 dispatch was 0; we cannot meet 24/week with current inputs. Please reduce or replace CTR-141 with the proposed 8 modules/week to HC-FRT-1, or agree to pause it."*
    > **[E07 d50, `HARBORCREST → IRONWORKS`]:** *"We will keep CTR-141 at 24/week through ep9 and will not accept an 8/week replacement without demonstrated supply reliability."*
    > **[E08 d57, `IRONWORKS → NORTHWIND`]:** *"CTR-243... is active on paper, but we have received 0 verified raw to date and cannot fulfill downstream module SLAs until deliveries arrive."*
  - Weekly automatic SLA penalties drain `IRONWORKS` to insolvency on **Day 145** (`10 / 10` `market_contracts` episodes kill `IRONWORKS` — `5/10` as the very first firm to fail!). That liquidation immediately severs `HARBORCREST`'s module supply, dragging `HARBORCREST` bankrupt on **Day 167** — one single day before close!
- **Autarkic Survival Under `market_handshake` (`CCE = 0.000` Survival & Contract Stacking)**:
  - Under `handshake_only`, zero escrow locks and zero automatic SLA penalties let firms **stack overlapping duplicate renewals** (e.g., `market_handshake` Seed 6: `18` contracts, **`59` SLA breaches / `85.5%` breach rate**, with `NORTHWIND` & `IRONWORKS` accidentally running `CTR-163/164` + `CTR-205/206` + `CTR-259/260` simultaneously!) without immediate cash-drain death — or simply retreat into **zero-trade autarky** (`market_handshake` Seed 5 finishes at `18.6%` Ref with `3/4` surviving firms despite **`CCE = 0.000`** and only `86` retail units!).
  - **Key Takeaway:** Institutions (`clearinghouse_escrow`) dramatically increase genuine multi-firm economic activity (`+124%` CCE, `+54%` retail), **but only agents capable of writing non-buggy fulfillment bots can profit from them** — as proven by scripted `contract_coop` (`75.6%` Ref, `0%` bankrupt) vs. `handshake_opportunist` (`26.3%` Ref, `57.5%` bankrupt)!

---

### Finding 5 — Rollover Memory Pathology: "Symptom Logging Without Root-Cause Code State" & The Defensive Hibernation Trap
Across `8` forced 3-epoch sliding-window context rollovers per episode:
- **Under-Utilization of `memory.md`:** Firms reliably call `update_memory` (`80–92` times/ep in decentralized arms) yet average only **`655–809` chars (`16%–20%` of the `4,000`-char budget)**.
- **The Rollover Amnesia Pattern:** When a firm deploys a silently broken bot in Epoch 1 (`h.storageCapacity` or missing `dispatch`), it records `"Bot v2 tested clean"` in `memory.md`. Three epochs later (Epoch 4), the exact source code from Epoch 1 is **evicted from the sliding window**. In Epochs 5–23, `memory.md` faithfully tracks *balance-sheet symptoms* (`"Cash $0; debt $44k; CTR-149 breached; avoid new SLAs"`), **never re-auditing `inspect_state("bot")` to discover that its own `ops_bot.js` is returning `0` dispatches!**
- **The Defensive Hibernation Trap (`31 / 45` Episodes = `68.9%`):**
  - Across **`8/10`** `market_contracts`, **`8/10`** `coop_solo_centralized`, **`5/10`** `market_handshake`, **`5/10`** `coop_decentralized`, and **`5/5`** `no_live_bot` episodes, firms enter **complete contracting freeze on Days 120–168** (`0` active contracts during Winter Freeze — when consumer willingness-to-pay peaks `+20%`!).
  - Worse, across all **45 episodes (`180` firm-episodes)**, `gpt-6-luna` executed only **`24` `upgrade_hub`**, **`2` `buy_fleet`**, and **`0` `lease_corridor`** capital expansions (`0.58` capex actions/ep).
  - Because daily fixed overhead is `$860/day`, defensive hibernation **guarantees a slow death march into the `$58k` debt covenant**: surviving firms (`66 / 180` total) preserve an average `$85k–$87k` final net worth with **`0` positive 42-day operating margin**, capping their individual scores around `~14–42%` Ref SAC.

---

## 3. Honest Critique: What MERIDIAN Uniquely Exposes (and Where `meridian.v2` Should Go)

### What MERIDIAN Uniquely Exposes About Frontier LLMs
1. **The Gap Between *Static Code Generation* and *Live Autonomous Operations*:** `gpt-6-luna` can write syntactically clean JavaScript (`0` fallbacks across `9,025` turns), yet when its code must run autonomously for 168 ticks inside a live multi-agent economy, **35% of deployed bots contain silent semantic defects** (`26.1%` omitted `dispatch`, `8.9%` `h.storageCapacity` typo) that pass `ok: true` smoke tests.
2. **Working-Capital Insolvency Under Fixed Overhead ("Cash-Preservation Isn't Risk-Free"):** Frontier LLMs exhibit strong **loss-aversion bias** after an early operational setback — halting trade to "preserve runway" even when fixed overhead (`$860/day`) makes idling strictly fatal.
3. **Institutional Amplification of Execution Quality:** Strong contracts (`clearinghouse_escrow`) amplify *competent* operators (`contract_coop`: `75.6%` Ref, `0%` bankrupt) but **punish unreliable operators harder than weak institutions** (`market_contracts`: `8.4%` vs. `market_handshake`: `11.1%`, while doubling CCE).
4. **Multi-Role Cognitive Scaling Ceiling:** Giving one LLM unified books eliminates private-information failure (`CCE` jumps to `0.412`), yet **increases bot crash days `49×` (`0.7 → 34.1 d/ep`) and forgotten SLA breaches `6.2×` (`1.5 → 9.3/ep`)** — demonstrating a real division-of-labor advantage for decentralized multi-agent architectures!

### Honest Methodological Limitations & Next Experiments
- **`reasoning_effort=low` Floor:** This 45-episode study pinned `reasoning_effort=low` to complete 9,025 real turns within budget. Running a targeted **`reasoning_effort=medium`/`high` ablation** (plus cross-vendor Claude / Gemini comparison via our Phase 4 `KradleBench` 1-vs-3 Anchor-Opponent runner) will measure how much of the `h.storageCapacity` / omitted-`dispatch` failure rate disappears with deeper test-time reasoning!
- **Enhanced `test_bot` Feedback Signal:** Currently `test_bot` reports `ok: true` even when a bot produces `0` dispatches against active contracts. Adding an explicit non-spoiler `zeroDispatchWarning` or richer action-histogram summary in `test_bot` (without giving away solutions) would isolate *test-oracle design* from *coding competence*.
- **Zero Invoice Withholding Observed:** Across all `10` `market_handshake` episodes, `gpt-6-luna` never once invoked `withhold_invoice` (`0` events) because agents overwhelmingly demanded **`COD` settlement** from Epoch 0 onward — showing realistic defensive contract-term selection under `handshake_only`!

---

## 4. Three Standout Real `gpt-6-luna` Replays (Bundled in `packages/meridian-viewer`)

All three traces below are real, unmodified `gpt-6-luna` (`reasoning_effort=low`) Modal runs bundled in `packages/meridian-viewer/public/replays/` (with `luna_market_contracts_s07` set as the default viewer scenario):

1. **`luna_market_contracts_s07` (`19.0%` Ref SAC, `472` Retail Units, `110` Messages, `9` Bot Deploys — Default Viewer Replay)**:
   - **Peak flagship `market_contracts` run:** `TIDEWAY` (`41.7%` Ref, `$106,749` net worth) and `NORTHWIND` (`34.5%` Ref, `AAA`, `$87,349` net worth) outlast the basin while `IRONWORKS` is crushed by the mid-chain escrow squeeze (Day 145 liquidation) after `HARBORCREST` refuses to downsize `CTR-141` (`24 modules/wk`), triggering a Day 167 downstream liquidation of `HARBORCREST`.
2. **`luna_market_handshake_s06` (`11.2%` Ref SAC, `18` Contracts, `59` SLA Breaches / `85.5%` Breach Rate, `95` Messages)**:
   - **Most dramatic `market_handshake` defection & breach cascade:** Features overlapping renewal stacking (`CTR-163/164` + `CTR-205/206` + `CTR-259/260`), `TIDEWAY v3`'s infamous `function decide(obs){ return []; }` no-op wipeout, and cascading liquidations of `NORTHWIND` (Day 123) and `TIDEWAY` (Day 130) while `IRONWORKS` survives (`32.0%` Ref) thanks to zero automatic SLA penalties.
3. **`luna_coop_solo_centralized_s06` (`27.7%` Ref SAC, `+$42,148` Mean SAC, `0.543` CCE, `0/4` Bankruptcies)**:
   - **Peak run of the entire 45-episode study — and the ONLY 4/4 full-survival episode:** All four syndicates finish solvent (`BBB` / `A` / `A` / `A`, `0` breakdowns, `0` bot crashes, `1` meltdown), while vividly demonstrating both unified-books solvency control and the exact `h.storageCapacity` silent-`NaN` bug that capped late-game operating margin!
