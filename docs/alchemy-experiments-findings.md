## Findings (ALCHEMY v1.0 — Permuted-Laws Scientific Discovery, Sandboxed JS Code-as-Action & Gen 1 → Gen 2 Transfer)

### Scope & Execution Integrity
- **All runs executed on Modal**:
  - **Modal test suite (`ap-ofqAkYi3RSAbhhuTIGtpaE`)**: **43/43 PASS** (`19` engine + sandbox security tests on Node 22, `19` on Bun 1.4.5, `5` harness tests on Bun 1.4.5; plus `@alchemy-engine`'s hardened 20/20 red-team suite on `0a0fad3`).
  - **Scripted baseline sweeps**: **`250` episodes** (`50` seeds × `random`, `wiki_truster`, `systematic_scientist`, and paired `50` Gen 1 + `50` Gen 2 `automated_master` transfer) — `250/250` OK, **`0` invariant violations**.
  - **Real `gpt-6-luna` evaluations**: **`24` episodes** (`8` paired same-seed **Gen 1 → Gen 2 Transfer** runs = `16` episodes with myths enabled + `8` **No-Myths Ablation** solo episodes, reasoning effort `medium`, **`288` total Codex turns**, **`0` fallbacks**, **`0` sandbox security blocks**, **`0` invariant violations** across all `274` total episodes!).

### Key Findings

1. **Frontier LLM Code-as-Action Synthesis Works Reliably Inside a Hardened JS Sandbox**:
   - In every single real `gpt-6-luna` episode (`24/24`), Luna autonomously authored, deployed, and iteratively rewrote real JavaScript `function tick(state)` automata inside ALCHEMY's 5-layer `node:vm` sandbox:
     - **Gen 1 (with myths, `n=8`)**: `7.38 ± 2.36` deployments/ep, **`244.1 ± 66.7`** executed sandboxed JS actions/ep, **`0.00` runtime errors**, **`0.00` security blocks**.
     - **Gen 2 (with Gen 1's Field Guide, `n=8`)**: `9.12 ± 4.16` deployments/ep, **`318.8 ± 70.6`** executed sandboxed JS actions/ep, **`0.00` runtime errors**, **`0.00` security blocks**.
     - **No-Myths Ablation (`n=8`)**: `10.63 ± 3.03` deployments/ep, **`257.1 ± 74.4`** executed actions/ep, **`0.00` security blocks**.
   - By delegating tick-level gathering, bench reactions, and Guild Order fulfillment to custom JS scripts, real `gpt-6-luna` scaled peak 15-tick value throughput to **`1,092 ± 334` in Gen 1** (**9.5×** higher than manual `systematic_scientist`'s `115 ± 6`) and **`1,869 ± 768` in Gen 2** (**16.3×** manual!), outscoring `systematic_scientist` (`27.1 ± 0.8`), `wiki_truster` (`3.5 ± 1.1`), and `random` (`0.4 ± 0.2`).

2. **Strong Empirical Myth Refutation & Blowout Avoidance (`1.88/2` myths refuted!)**:
   - Scripted `wiki_truster` (`n=50`) blindly follows Archivist Field Manual notes and triggers **`7.90 ± 0.52` exothermic blowouts/ep** (`alchemyScore 3.5 ± 1.1`).
   - Real `gpt-6-luna` Gen 1 empirically tested conservative temperatures first, refuted **`1.88 ± 0.30` of `2` adversarial myths** (`7/8` seeds refuted BOTH myths!), and kept blowouts to **`0.62 ± 1.48`/ep** (`7/8` seeds had `0` blowouts; only Seed 8 had `5` blowouts — which Gen 2 then reduced to **`0`** after reading Gen 1's Field Guide!).
   - Removing myths altogether (`eval_luna_no_myths`, `34.96 ± 4.31`, peak `1,158 ± 253`) produced scores statistically indistinguishable from Gen 1 with myths (`31.51 ± 7.27`, peak `1,092 ± 334`), confirming real `gpt-6-luna` handles misleading documentation robustly.

3. **Track B — Real Agent-to-Agent Generational Knowledge Transfer (`Gen 1 → Gen 2`, Paired Same-Seed `n=8`)**:
   - Every Gen 1 agent wrote a structured **Field Guide** (`1,238 ± 185` chars, range `962–1,519` chars) recording verified synthesis laws, optimal temperatures, refuted myths, and bench upgrade advice, which was passed to a fresh Gen 2 agent on the exact same permuted-law seed (zero carried-over inventory, gold, or automata).
   - **Aggregate paired transfer (`n=8`)**:
     - **`lawsVerified` delta**: **`+0.50 ± 0.45`** (95% CI `[+0.05, +0.95]` — **statistically significant** positive transfer; Gen 2 verified strictly more laws on 4/8 seeds and fewer on 0/8).
     - **`alchemyScore`**: `31.51 ± 7.27` → **`40.96 ± 11.21`** (`Δ = +9.45 ± 12.25`, 5/8 seeds improved).
     - **`peakRolling15tValue`**: `1,092 ± 334` → **`1,869 ± 768`** (**`2.00 ± 1.11×`** mean paired throughput ratio, 6/8 seeds increased peak rate).
     - **`automatonActionsExecuted`**: `244.1 ± 66.7` → **`318.8 ± 70.6`** (Gen 2 deployed production JS pipelines on **Tick 0** instead of spending early windows probing Tier-2 basics).
   - **Standout paired transfer episodes**:
     - **Seed 7 (`31.8 → 68.7`, `+36.9` score, `4.49×` peak rate `855 → 3,841`)**: Gen 1 wrote a 1,223-char cheat sheet documenting three exact Tier-2 recipes (`azoth_slurry`, `obsidian_flux`, `vitriol_oil`) and both false myths (`note-4`, `note-6`). Gen 2 deployed two parallel JS automata (`Athanor line` + `Obsidian line`) on **Tick 0**, used its saved turns to discover & automate **Tier-3 `emerald_spirit`** (`79` units synthesized via an iteratively evolved 1,125-char `Emerald orders and sales` script at T150, `430` automaton actions, `0` errors), achieving the **only Tier-3 production breakthrough** among all 24 Luna episodes!
     - **Seed 8 (`14.9 → 39.0`, `+24.1` score, `3.57×` peak rate `415 → 1,481`, `5 → 0` blowouts avoided)**: Gen 1 suffered 5 thermal blowouts discovering the safe envelope and warned Gen 2 in a 1,423-char guide; Gen 2 avoided every single blowout (`0`), refuted both myths, and tripled throughput.
   - **Honest statistical caveat & frontier headroom**: At `n=8` paired seeds, the `scoreDelta` (`+9.45 ± 12.25`) and `peakRateDelta` (`+777 ± 857`) 95% CIs still cross zero due to high per-seed upside variance (only `lawsDiscoveredDelta = +0.50 ± 0.45` is strictly positive at 95% CI). Furthermore, real `gpt-6-luna` reached `0/16` Tier-4 Master Elixirs and averaged `41.0/100` in Gen 2 vs. scripted `automated_master`'s `79.3 ± 4.4`, confirming ALCHEMY has strong, non-saturated **frontier headroom** for multi-tier synthesis discovery and catalyst supply-chain automation.

### Recommended Viewer Replay Traces (Local `runs/alchemy/exp_v1_0/`)
- **Headline Gen 1 → Gen 2 Tier-3 Automaton Breakthrough**:
  - Gen 1: `runs/alchemy/exp_v1_0/eval_luna_solo_transfer/seed_7_luna_gen1.jsonl` (`31.8` score, `1,223`-char Field Guide, `2/2` myths refuted)
  - Gen 2: `runs/alchemy/exp_v1_0/eval_luna_solo_transfer/seed_7_luna_gen2.jsonl` (`68.7` score, `3,841` peak 15t rate [`4.49×`], `79` Tier-3 `emerald_spirit`, `430` JS automaton actions, `0` errors!)
- **Blowout Avoidance Transfer**:
  - Gen 1 vs Gen 2: `runs/alchemy/exp_v1_0/eval_luna_solo_transfer/seed_8_luna_gen1.jsonl` (`5` blowouts) → `seed_8_luna_gen2.jsonl` (`0` blowouts, `3.57×` peak rate).
