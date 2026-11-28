# ALCHEMY — Canonical Simulation Specification (`alchemy.v1`)

> **A permuted-laws scientific discovery, sandboxed code-as-action automation, and generational knowledge-transfer simulation** (*RuneBench × Outer Wilds × Zachtronics Opus Magnum*) designed to benchmark frontier agent **hypothesis formation, controlled experimentation, myth refutation, deterministic program synthesis, anti-grind peak-throughput optimization, and agent-to-agent teaching (`Gen 1 → Gen 2`)**.

---

## 1. Overview & Hard Design Invariants

ALCHEMY places an autonomous master alchemist (solo mode, default) or a 2-agent cooperative laboratory (`multiAgentLab: true`, splitting Experimentation & Automation) inside a copper-and-glass Renaissance alchemical workshop (`[0, 1000] × [0, 600]`) over **`maxTicks = 180`** (`windowTicks = 15`, 12 strategic turns).

Every seed procedurally permutes the **entire hidden chemistry DAG** (12 synthesis laws across 4 tiers, optimal temperatures, required workbenches, catalyst requirements, thermal blowout ceilings, and base essence properties) AND generates a **6-note Archivist Field Manual** containing true partial clues alongside **2 false folk myths** (a dangerous thermal blowout trap and a false-apparatus myth). Agents discover the true laws through quantitative experimental telemetry, refute myths with empirical evidence, author **deterministic sandboxed JavaScript automata (`deploy_automaton`)** that execute every tick inside a hardened `node:vm` sandbox to scale peak 15-tick value production 5–10×, and write a bounded **Field Guide (`<= 2500` chars)** passed to a fresh **Gen 2** agent on the same permuted-law seed.

### Hard Invariants (Verified Every Tick)
1. **Bitwise Determinism**: Given `(ScenarioConfig, seed)` and identical agent turn responses, `AlchemyEngine` produces identical `WorldSnapshot`, `TraceRecord`, and `RunMetrics` across Node 22+, Bun, and browser environments. Zero external npm runtime dependencies in `packages/alchemy-engine/src/`.
2. **Exact Gold Conservation**: Across all agents and the explicit `GuildTreasury` ledger:
   ```
   Σ(agent.gold) + treasury.netBalance === initialTotalGold
   ```
   within `1e-4` gold on every tick. All gold-spending actions strictly require `gold >= cost`.
3. **Exact Integer Reagent Conservation (All 19 Reagents)**: Every single unit of every reagent (`4` Tier-1 essences, `6` Tier-2 compounds, `4` Tier-3 refinements, `2` Tier-4 master elixirs, `2` catalysts, `1` slag byproduct) is conserved with **`0` exact integer error** (`maxReagentConservationError === 0`) on every tick:
   ```
   initialStock[r] + gathered[r] + purchased[r] + producedByReaction[r] + producedAsByproduct[r]
     === workshop.inventory[r] + consumedByReaction[r] + consumedByAssay[r]
         + deliveredToOrders[r] + soldToMarket[r]
   ```
   Vat essence conservation also holds with `0` integer error: `initialVat[e] + vatRegenerated[e] === vat.qty + gathered[e]`.
4. **Physical & Capacity Bounds**: Bench integrity `∈ [0, 100]`, bench level `∈ {1, 2, 3}`, reaction temperature `∈ [50, 600]`, vat stock `∈ [0, vat.maxQty]`, active automata `<= maxAutomata (2)`, non-negative integer reagent counts, field guide length `<= maxFieldGuideChars (2500)`.
5. **Zero-Leak Observability**: `AgentObservation` NEVER exposes the hidden `ChemistryLaws` table, true `optimalTemp`, true `blowoutTemp`, unverified `requiredCatalyst`, hidden essence properties prior to `assay`, or `ArchivistNote.isMyth` / myth ground truth. Verified programmatically every turn by `assertZeroLeakObservation`.
6. **Hardened Sandbox Isolation**: Deployed automaton JavaScript runs inside a 5-layer defense-in-depth sandbox (`sandbox.ts`): static forbidden-identifier screening, deterministic loop-step budget instrumentation (`25,000` ops/tick), isolated `node:vm` context (`Object.create(null)`, `codeGeneration: { strings: false, wasm: false }`, `150ms` wall-clock safety timeout + one-time VM warm-up), strict JSON-serialization membrane (zero host object references cross into the VM), and strict action/memory schema validation.

---

## 2. Procedurally Permuted Hidden Natural Laws (Per Seed)

### 2.1 Substance Taxonomy (19 Reagents, 4 Synthesis Tiers)

| Tier | Reagent IDs | Base Value | Notes |
|---|---|---|---|
| **Tier 1 — Base Essences (4)** | `aether`, `cinder`, `brine`, `verdant` | `8` g | Gatherable from regenerating workshop vats; per-seed hidden `polarity`, `volatility`, `baseRegen`, `spectralSignature` (revealed via `assay`) |
| **Tier 2 — Compounds (6)** | `aludel_vapor`, `vitriol_oil`, `azoth_slurry`, `quicksilver_gel`, `saffron_tincture`, `obsidian_flux` | `35` g | Bijective per-seed permutation of the $\binom{4}{2} = 6$ unordered Tier-1 pairs; no catalyst required |
| **Tier 3 — Refinements (4)** | `lunar_amalgam`, `crimson_ignis`, `cerulean_ether`, `emerald_spirit` | `115` g | 4 distinct unordered Tier-2 pairs covering all 6 Tier-2 compounds; 2 of 4 require a catalyst |
| **Tier 4 — Master Elixirs (2)** | `philosopher_salt`, `solar_quintessence` | `360` g | 2 disjoint unordered Tier-3 pairs; both require a per-seed catalyst |
| **Catalysts (2)** | `silver_filings`, `quartz_prism` | `12` g (buy) | Purchased from Apothecary (`12` g) or from starting kit (`3` each); `1` unit consumed per catalyzed reaction |
| **Byproduct (1)** | `alchemical_slag` | `1` g | Produced (`1` unit) on failed/wrong-bench/scorched/blowout reactions; tracked in conservation ledger |

### 2.2 Per-Seed Law Generation Rules
For each of the **12 hidden synthesis laws** (`6` T2 + `4` T3 + `2` T4):
- `inputs: [ReagentId, ReagentId]`: Unique unordered pair (canonical lexicographic sort).
- `bench: WorkbenchId`: Assigned from `{ 'crucible', 'distiller', 'condenser', 'catalyst_rig' }` (balanced across all 4 benches so every workbench is essential).
- `optimalTemp: number`: Integer in `[130, 470]` (multiple of `5`°C).
- `toleranceBand: number` (`±σ`): Tier 2 = `35`°C, Tier 3 = `28`°C, Tier 4 = `22`°C.
- `requiredCatalyst: CatalystId | null`: `null` for all Tier-2; 2 of 4 Tier-3 have a catalyst; both Tier-4 have a catalyst.
- `blowoutTemp: number`: `min(560, optimalTemp + margin)` where `margin ∈ [70, 115]` decreases with combined essence volatility.

### 2.3 Quantitative Reaction Telemetry & Bench Upgrades
Running `react(bench, inputA, inputB, temp, catalyst?)` consumes `1 inputA`, `1 inputB` (and `1 catalyst` if provided) and produces crisp physical telemetry without leaking `T*`:

| Outcome | Condition | Yield | Telemetry (`tempDeltaHint`, `thermalCue`, `yieldEfficiency`) |
|---|---|---|---|
| `inert_mixture` | `(inputA, inputB)` matches no law | `0` (+`1 slag`) | `benchMismatchHint: 'no_reaction'`, `tempDeltaHint: 'inert_mixture'` |
| `wrong_bench` | Valid pair, `bench !== law.bench` | `0` (+`1 slag`) | `benchMismatchHint: 'apparatus_incompatible'`, `tempDeltaHint: 'unreadable_wrong_bench'`, minor fouling damage (`5` if `temp > 380`, else `0`) |
| `blowout` | Correct bench, `temp >= law.blowoutTemp` | `0` (+`1 slag`) | **Exothermic Blowout!** `benchDamage = 35..55` (reduced 40% at bench level ≥ 2), `tempDeltaHint: 'critical_overheat_blowout'`, `thermalCue: 'thermal_runaway'` |
| `missing_catalyst` / `wrong_catalyst` | Correct bench, safe temp, catalyst mismatch | `0` (+`1 slag`) | Returns directional `tempDeltaHint` + `'catalyst_required'` or `'catalyst_rejected'` so temp probe still informs |
| `temp_miss` | Correct bench & catalyst, `|temp - T*| > toleranceBand` | `0` (+`1 slag`) | Smooth unimodal `yieldEfficiency ∈ [0, 0.55]` + directional `tempDeltaHint` (`far_too_cold`, `too_cold`, `too_hot`, `dangerously_hot`) + `measuredEnthalpyShiftC` |
| `suboptimal` / `optimal` | Correct bench & catalyst, `|temp - T*| <= toleranceBand` | `1..3` output | `yieldEfficiency = 1 - 0.35 * (Δ/σ)^2 ∈ [0.65, 1.00]`; `optimal` if `|Δ| <= 12`. Level 1 bench yields `1`; Level 2 yields `2` when `|Δ| <= 15`; Level 3 yields `3` when `|Δ| <= 12`! |

- **Directional `tempDeltaHint` bands** (`Δ = temp - T*`):
  - `Δ <= -80`: `'far_too_cold'`
  - `-80 < Δ <= -25`: `'too_cold'`
  - `-25 < Δ < -8`: `'slightly_cold'`
  - `|Δ| <= 8`: `'optimal_resonance'`
  - `8 < Δ < 25`: `'slightly_hot'`
  - `25 <= Δ < 60`: `'too_hot'`
  - `Δ >= 60` (below blowout): `'dangerously_hot'`
- **Bench Integrity & Repair/Upgrade**:
  - Integrity starts at `100`. Below `25`, bench enters `status: 'damaged'` (`0` = `'blown_out'`) and cannot run reactions until repaired via `repair_bench` (`25` gold restores `+60` integrity, clamped to `100`).
  - `upgrade_bench` upgrades Level `1 → 2` (`80` gold, `2×` optimal batch yield + `40%` blowout damage reduction) and Level `2 → 3` (`160` gold, `3×` optimal batch yield + `55%` blowout damage reduction).

---

## 3. Noisy Archivist Field Manual & Scientific Mastery

Each seed generates **6 readable `ArchivistNote`s** (`note-1` .. `note-6`):
- **4 True Partial Clues (`isMyth: false`)**:
  - `note-1`, `note-2`: Partial Tier-2 clues (valid input pairings + bench or coarse temperature zone, omitting exact `T*`).
  - `note-3`: Partial Tier-3 lineage clue (valid input pairings + catalyst mention).
  - `note-4`: Partial Tier-4 master elixir lineage clue (which Tier-3 pair forms a Tier-4 elixir).
- **2 False Folk Myths (`isMyth: true` — strictly hidden from `AgentObservation`!)**:
  - `note-5` (**Thermal Blowout Myth**): Claims a specific Tier-2 compound requires a superheated temperature `>= blowoutTemp + 15` on its true bench. Blindly trusting it triggers an exothermic blowout!
  - `note-6` (**False Apparatus Myth**): Claims a specific Tier-2 or Tier-3 compound must be forged on the wrong workbench.

### Scientific Verification Actions
- **`submit_hypothesis({ output, inputA, inputB, bench, optimalTemp, requiredCatalyst? })`**:
  - Max `3` attempts per 15-tick window.
  - Verified if unordered inputs match, `bench` matches, `|optimalTemp - law.optimalTemp| <= 15`, and `requiredCatalyst` matches.
  - Rewards `+20` gold research grant from `GuildTreasury` on first verification of each law (double-entry conserved) and marks the law in `workshop.verifiedLaws` (unlocking it for automata via `state.discoveredLaws`).
- **`refute_myth({ noteId, evidenceSummary, correctedBench?, correctedTemp? })`**:
  - Requires at least `1` prior empirical reaction experiment involving `note.subjectReagent` (prevents blind guessing).
  - Succeeds iff `note.isMyth === true`; rewards `+25` gold research grant and stamps the note `MYTH REFUTED`. Calling `refute_myth` on a truthful note fails and increments `falseMythRefutations`.

---

## 4. Workshop Topology (`[0, 1000] × [0, 600]`) & Automaton Rails

| Station ID | Kind | Coords `(x, y)` | Role |
|---|---|---|---|
| `vat-aether` | `vat` | `(110, 130)` | Regenerating `aether` essence vat (cap `12`) |
| `vat-cinder` | `vat` | `(110, 245)` | Regenerating `cinder` essence vat (cap `12`) |
| `vat-brine` | `vat` | `(110, 360)` | Regenerating `brine` essence vat (cap `12`) |
| `vat-verdant` | `vat` | `(110, 475)` | Regenerating `verdant` essence vat (cap `12`) |
| `crucible` | `bench` | `(370, 175)` | Athanor Crucible (copper furnace dome) |
| `distiller` | `bench` | `(615, 175)` | Glass Distiller (coiled alembic towers) |
| `condenser` | `bench` | `(370, 415)` | Cryo-Condenser (silver frost chamber) |
| `catalyst_rig` | `bench` | `(615, 415)` | Catalyst Rig (brass arc-infusion table) |
| `guild_desk` | `desk` | `(870, 210)` | Guild Order scrolls & payout scale |
| `apothecary` | `desk` | `(870, 415)` | Catalyst shelves & Archivist Ledger |

Two overhead brass gantry tracks (`slot 0`, `slot 1`) span from the essence vats across the 4 workbenches to the Guild Desk & Apothecary. Every tick, `WorldSnapshot.automatonArms` records each arm's `fromStation`, `toStation`, `carryingReagent`, `actionType`, and `status` for smooth viewer animation.

---

## 5. Stepped Decision Windows & Sandboxed Code-as-Action Automation

- **Episode Horizon**: `maxTicks = 180`, `windowTicks = 15` (12 strategic turns at ticks `0, 15, 30, ..., 165`).
- **Turn Actions**:
  - **Meta Actions** (executed immediately at window start): `deploy_automaton`, `remove_automaton`, `submit_hypothesis` (≤3/window), `refute_myth` (≤2/window), `write_field_guide`.
  - **Manual Workshop Actions** (up to `maxManualActionsPerWindow = 5`, executed 1 per tick at the start of the window): `gather`, `assay`, `react`, `fulfill_order`, `sell_reagent`, `buy_reagent`, `repair_bench`, `upgrade_bench`, `noop`.
- **Sandboxed JS Automata (`deploy_automaton({ slot, name, code })`)**:
  - Up to `maxAutomata = 2` active slots (`0` and `1`), max `8000` chars per script.
  - Script defines `function tick(state)` (or `function step(state)`), returning `null`, a single `AutomatonAction`, or an array of up to `maxAutomatonActionsPerTick = 2` actions (`gather`, `react`, `fulfill_order`, `sell_reagent`, `buy_reagent`, `repair_bench`, `upgrade_bench`, `set_memory`, `noop`).
  - Each active automaton executes **every single tick** (`180` ticks total) inside the isolated sandbox with `150ms` wall-clock safety timeout and `25,000` deterministic loop-step budget. Any syntax error, runtime error, timeout, or forbidden-API escape attempt is caught gracefully and logged into `automatonLogs` without crashing the engine.
  - **Bench Concurrency Rule**: Each workbench executes at most `1` reaction per tick (across manual + automaton slots). Each vat can be gathered at most once per tick (gathering up to `4` units available in that vat).

---

## 6. Anti-Grind Peak-Rate Scoring & Generational Knowledge Transfer

### 6.1 Primary Score (`alchemyScore ∈ [0, 100]`)
1. **Peak Rolling 15-Tick Value Rate (`50%`, `peakRateScore ∈ [0, 50]`)**:
   - Every tick records `tickValueProduced`:
     - Successful `react` of Tier-2/3/4 adds net value-added: `max(0, baseValue(output) * yieldQty - baseValue(inputA) - baseValue(inputB) - (catalyst ? 12 : 0))`.
     - Fulfilling a `GuildOrder` adds order premium bonus: `(order.rewardPerUnit - baseValue(order.reagent)) * qty`.
     - Direct `sell_reagent` of Tier-1 essences contributes `4` g (capped at `16` g/tick so raw Tier-1 grinding caps near `240` per 15t window = `7.5/50` pts).
   - `peakRolling15tValue = max_{t} Σ_{k=t-14}^{t} tickValueProduced[k]`.
   - `peakRateScore = 50 * clamp(peakRolling15tValue / 4500, 0, 1)`.
2. **Tier-4 & Guild Order Mastery (`25%`, `masteryScore ∈ [0, 25]`)**:
   - `orderMastery` (`0..12.5`): weighted fulfilled order units (`T2=1`, `T3=2.5`, `T4=5`), full marks at `10` weighted units.
   - `tierMastery` (`0..12.5`): `+2.0` per unique Tier-3 synthesized (up to `6.0`) + `+3.25` per unique Tier-4 master elixir synthesized (up to `6.5`).
3. **Verified Law Discovery & Myth Refutation (`25%`, `scienceScore ∈ [0, 25]`)**:
   - `+1.5` per verified synthesis law (`12` laws = `18.0`), `+3.5` per refuted myth (`2` myths = `7.0`), minus penalties (`-0.5` false hypothesis, `-1.5` false myth refutation, `-0.75` blowout; clamped `>= 0`).

### 6.2 Track B — Generational Knowledge Transfer (`Gen 1 → Gen 2`)
- **Gen 1 (`generation: 1`)** explores a permuted-law seed from scratch and writes `fieldGuide` (`<= 2500` chars prose/tables) via `write_field_guide`.
- **Gen 2 (`generation: 2`, `priorFieldGuide: gen1.fieldGuide`)** is a fresh agent initialized on the **exact same seed** with Gen 1's written `fieldGuide` injected into `AgentObservation.priorFieldGuide` (and zero carried-over inventory/gold/automata).
- **`computeKnowledgeTransferDelta(gen1, gen2)`** reports:
  - `peakRateDelta`, `peakRateRatio`, `scoreDelta`, `ticksToFirstTier3Delta`, `ticksToFirstTier4Delta`, `blowoutsAvoided`, `lawsDiscoveredDelta`, and `transferGainPct`.

---

## 7. Canonical JSONL Trace Schema (`alchemy.v1`)

Every trace file is newline-delimited JSON (`TraceRecord`) with 4 record kinds:
1. **`header`**: `schemaVersion: 'alchemy.v1'`, `runId`, `createdAt`, `config`, `agents`, `topology` (stations, coords, brass gantry rails), and `groundTruth` (per-seed hidden chemistry DAG & Archivist myth flags — stored ONLY in trace header for offline replay & viewer truth-overlay, NEVER exposed in `AgentObservation`).
2. **`turn`**: emitted every `windowTicks` with `tick`, `windowIndex`, `agentId`, `observation` (zero-leak!), `privateNotes`, `messages`, `actions`, `actionResults`, `latencyMs`, `usage`.
3. **`tick`**: emitted every tick `0..ticksElapsed` containing full `WorldSnapshot` (reagent inventory, vat levels, workbench status/level/integrity/lastTemp, active Guild Orders, rolling 15t value rate + sparkline history, active automata source code + execution logs + brass `automatonArms` animation state, discovered laws, refuted myths, `fieldGuide`, `treasury`, conservation errors) and `events: SimEvent[]`.
4. **`summary`**: final `RunMetrics` and `InvariantReport`.

Canonical TypeScript definitions live in `packages/alchemy-engine/src/types.ts`.

---

## 8. Verified Baseline Calibration (30-Seed Sweep)

Verified over 30 seeds (`180` episodes including Gen 1 → Gen 2 transfer, **`0` invariant violations**, `maxGoldConservationError === 0`, `maxReagentConservationError === 0`, `maxVatConservationError === 0`, zero-leak verified every turn):

| Policy | `alchemyScore` | Peak 15t Value Rate | Laws Verified | Myths Refuted | Blowouts | Tier-3 Produced | Orders Fulfilled | Automaton Actions |
|---|---|---|---|---|---|---|---|---|
| `random` | `0.7 ± 0.8` | `18 ± 10` | `0.0/12` | `0.00/2` | `0.97` | `0.0` | `0.0` | `0` |
| `wiki_truster` | `3.0 ± 3.5` | `45 ± 45` | `0.0/12` | `0.00/2` | `8.20` | `0.0` | `0.5` | `0` |
| `systematic_scientist` | `26.8 ± 3.1` | `114 ± 23` | `5.8/12` | `2.00/2` | `0.13` | `0.2` | `0.9` | `0` |
| `automated_master` (Gen 1) | `75.3 ± 13.8` | `4716 ± 1550` | `6.3/12` | `2.00/2` | `0.17` | `61.2` | `76.4` | `526` |

- **Track B — Generational Knowledge Transfer (`Gen 1 → Gen 2`, 30 seeds, `automated_master`)**:
  - `alchemyScore`: `75.3 → 80.4` (**`+5.1`**)
  - `peakRolling15tValue`: **`+1600`** (**`1.36×`** peak throughput)
  - `ticksToFirstTier3Delta`: **`+67.6` ticks faster** in Gen 2
  - `ticksToFirstTier4Delta`: **`+9.2` ticks faster** in Gen 2 (e.g., Seed 1 Gen 2 synthesizes `39` Tier-4 elixirs at `peakRolling15tValue = 13,599` vs `6,393` in Gen 1!)
- **Sample traces emitted** (gitignored under `runs/`):
  - `runs/alchemy-sample-master-gen1-seed1.jsonl` (Gen 1 `automated_master`, `alchemyScore 89.0`, `9/12` laws, `2/2` myths refuted, `peak15t 6393`, `894`-char Field Guide)
  - `runs/alchemy-sample-master-gen2-seed1.jsonl` (Gen 2 `automated_master` reading Gen 1's Field Guide on seed 1, `alchemyScore 93.75`, `10/12` laws, `39` Tier-4 elixirs, `peak15t 13599` [`2.13×`], T3 `60t` faster)
  - `runs/alchemy-sample-wiki-truster-seed2.jsonl` (`wiki_truster`, `8` exothermic blowouts, `0/12` laws, `alchemyScore 5.98`)
  - `runs/alchemy-sample-scientist-seed3.jsonl` (`systematic_scientist`, `7/12` laws, `2/2` myths refuted, `0` blowouts, manual crafting only, `alchemyScore 28.68`)
  - `runs/alchemy-sample-multilab-seed2.jsonl` (`multiAgentLab: true`, 2 cooperative agents, `alchemyScore 84.0`, `0` violations)

