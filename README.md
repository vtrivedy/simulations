# simulations — Five Living-World Multi-Agent Benchmarks

A suite of **five mechanistically distinct, deterministic, living-world simulation environments**, interactive game-art browser replay viewers, and reproducible [Modal](https://modal.com) evaluation harnesses for testing frontier AI agents on long-horizon planning, decentralized coordination, emergent markets, deception/forensics, programmatic code-as-action, and generational knowledge transfer.

Every world shares five engineering invariants:
1. **Deterministic, zero-dependency TypeScript engines** (bitwise identical across Node 22, Bun, and browser builds).
2. **Exact conservation laws checked every tick** (MW/KCL power flow, credits/coins/gold, atomic escrow, integer material/item conservation, ecological bounds) with **0 invariant violations** across all verified runs.
3. **Strict partial observability & zero-leak assertions** (per-turn leak checkers verify agents never see remote faults, hidden roles, hidden reaction laws, or private scratchpads).
4. **First-class game-art HTML5 Canvas replay viewers** (ports `5173`–`5177`) with embedded replays, live map speech bubbles, private mind/scratchpad inspectors, market/ledger panels, and `.jsonl` drag-and-drop + `?trace=` loading.
5. **100% Modal-verified evaluation pipeline** with ephemeral runtime credential injection (`0` secrets in images, traces, or git) and 95% Student-t confidence intervals.

---

## The Five Worlds at a Glance

| # | World (`schema`) | Setting & Coupled Mechanics | Primary Capabilities Tested | Viewer Port | Spec & Report |
|---|---|---|---|---|---|
| 1 | **GridWorks** (`gridworks.v1`, v1.2) | Regional power grid (4–6 operators, DC power flow, thermal tie-line cascades, frequency collapse, road repair crews, weather fronts, spot market & **per-tick Standing Order relays**) | Decentralized crisis stabilization, free-riding vs. mutual aid, forward contracting, programmatic protection relays | `:5173` | [Spec](docs/gridworks-spec.md) · [v1.2 Report](docs/experiments-report-v1.2.md) |
| 2 | **HARBOR** (`harbor.v1`, v1.1) | Sunlit coastal archipelago trade port (5 captains, logistic Ostrom forest/fishery regeneration & tipping collapse, perishable FIFO spoilage, storm seawall defense, merchant ships, **asymmetric specialties**) | Tragedy of the commons, public-good collective action, spoilage-driven specialization & specialist exchange | `:5174` | [Spec](docs/harbor-spec.md) · [v1.1 Report](docs/harbor-experiments-report-v1.1.md) |
| 3 | **OUTPOST** (`outpost.v1`, v1.0) | Cutaway Martian crater base (5 crew, coupled Solar/Reactor/Battery power ↔ Room kPa/O₂ ↔ 12 controllable airlocks, 3-tier supply chain, orbital shuttles, **non-binding handshake promises**) | Tightly coupled life-support triage, spatial airlock coordination, trust, promise fulfillment vs. betrayal | `:5175` | [Spec](docs/outpost-spec.md) · [v1.0 Report](docs/outpost-experiments-report.md) |
| 4 | **MANOR** (`manor.v1`, v1.0) | Victorian clockwork estate (7 personas: 5 Guests vs. 2 Saboteurs, 8 rooms, 3 unlogged secret passages, Clockwork Door-Log, Lights Out/Boiler sabotage, 3-round Emergency Meetings) | Spatial social deduction, forensic alibi verification, Bayesian suspicion calibration (Brier), counter-framing & deception | `:5176` | [Spec](docs/manor-spec.md) · [v1.0 Report](docs/manor-experiments-report.md) |
| 5 | **ALCHEMY** (`alchemy.v1`, v1.0) | Permuted-laws alchemical workshop (fresh 12-law 4-tier synthesis DAG per seed, noisy Archivist notes with 2 false folk myths, **hardened `node:vm` JS automaton sandbox**, anti-grind Peak 15-tick Value Rate, **Gen 1 → Gen 2 Field Guide transfer**) | Anti-contamination scientific discovery, myth refutation, real-time JS code-as-action synthesis, cross-generation teaching | `:5177` | [Spec](docs/alchemy-spec.md) · [v1.0 Report](docs/alchemy-experiments-report.md) |

---

## Verified Benchmark Summary (`gpt-6-luna` on Modal)

Across all five worlds, every test suite, 50-seed scripted sweep, and real multi-agent **GPT-6-Luna (`gpt-6-luna`, Codex OAuth)** A/B evaluation ran reproducibly on Modal:

- **Modal Test Suites**: **206 / 206 PASS** (`59` GridWorks + `40` HARBOR + `32` OUTPOST + `32` MANOR + `43` ALCHEMY)
- **Scripted 50-Seed Sweeps**: **5,650 episodes** (`0` invariant violations)
- **Real `gpt-6-luna` Evaluations**: **327 episodes / 14,679 Codex turns** (`0` fallbacks, `0` invariant violations, `0` sandbox escapes, `0` privacy/credential leaks)

### Headline Real-Agent Findings (Mean ± 95% Student-t CI)

| World | Experimental Comparison (Modal, `gpt-6-luna`) | Real `gpt-6-luna` Result | Best Scripted Baseline (`n=50`) | Key Emergent Signal |
|---|---|---|---|---|
| **GridWorks v1.2** | `control` vs `expC` (Imbalance Pool) vs `expD` (Standing Orders) vs `expCD` (`n=15` paired, `coop` & `arena`) | `coop`: `60.0%` (`control`) → `13.3%` (`expC`) → **`46.7%`** (`expCD`, paired `Δ = +19.65 ± 15.74`); `arena`: **`66.7%`** (`expD`, `54.54 ± 14.41`) | `standing` bot: `86.0% ± 9.9%` surv (`70.02 ± 6.29`), `coop` bot: `50.0% ± 14.3%` | **100% (`60/60`) Standing Order adoption** (`5.5–8.5` per-tick relay fires/ep); relays statistically rescued `coop` under crisis imbalance pricing (`W/L = 10/5`). |
| **HARBOR v1.1** | `v1.0 control` vs `v1.1 hardcore + asymmetricSpecialties` (`n=10`/arm, `coop` & `arena`) | `control`: `100.0%` surv (`64.0 ± 6.6` coop / `62.3 ± 6.6` arena) → **`v1.1 hardcore`**: **`30.0% ± 34.5%`** surv (`27.1 ± 16.4` coop / `24.0 ± 12.4` arena) | `sustainable_coop`: `82.0%` (`v1.0`) → `46.0% ± 14.2%` (`v1.1`, `16.8` trades/ep) | Broke v1.0's 100% ceiling into frontier headroom (`0.00` collapsed nodes) and unlocked a **41×** surge in `coop` specialist relays (`0.10 → 4.10`/ep) vs. paid spot trades in `arena` (`0.60`/ep). |
| **OUTPOST v1.0** | `control` vs `expT` (`publicTrustLedger: true`, `n=10`/arm, `coop` & `arena`) | `coop`: `0.0%` (`3.9 ± 0.9`) → **`20.0%`** (`6.4 ± 3.7`, min kPa `51.1 → 63.0`); `arena`: `10.0%` → **`20.0%`** | `coop_crew`: `80.0% ± 11.4%` surv (`52.5 ± 6.9`); `opportunist_market`: `12.0%` (`4.56 → 0.16` betrayals under `expT`) | Hardest survival world for LLMs; `publicTrustLedger` raised survival (`0%/10% → 20%/20%`), lifted `make_promise` (`0.10 → 0.60`), and revealed severe 3-tier supply-chain bottlenecking. |
| **MANOR v1.0** | Role-rotated `standard` (`luna_all`, `luna_guests_vs_bot`, `bot_guests_vs_luna`) + `no_passages` + `blind_votes` (`n=5–8`/arm) | Luna Guests vs Bot Sab: **`80.0%`** vote acc, **`0.2035`** Brier (`37.5%` Guest win); Luna Saboteurs won **`15/15`** all-Luna games & **`40%`** vs `forensic_detective` | `forensic_detective` vs `deceptive_saboteur`: `68.0%` Guest win, `0.2072` Brier, `72.4%` vote acc (`7.80` contradictions) | Luna Guests beat `forensic_detective` on vote accuracy & Brier; Luna Saboteurs halved detective contradictions (`7.80 → 3.80`); `blind_votes` collapsed LLM vote acc (`66.0% → 8.3%`) while scripted bots were 100% invariant. |
| **ALCHEMY v1.0** | Track A Solo Discovery + JS Automata + Track B Paired `Gen 1 → Gen 2` Transfer (`n=8` paired) + `no_myths` (`n=8`) | Gen 1: **`31.5 ± 7.3`** (`peak15t 1,092 ± 334`, `1.88/2` myths) → Gen 2: **`41.0 ± 11.2`** (`peak15t 1,869 ± 768`, **`2.00×`** mean peak ratio; Seed 7 `4.49×` to `68.7`) | `systematic_scientist` (manual): `27.1 ± 0.8` (`peak 115`); `automated_master`: Gen 1 `75.5` → Gen 2 `79.3` (`1.39×`) | **100% (`24/24`) sandboxed JS automaton deployment** (`9.5×–16.3×` manual peak rate, `0` security blocks), empirical myth refutation, and positive Gen 1 → Gen 2 teaching transfer (`+0.50 ± 0.45` laws verified). |

See each world's full report & qualitative trace forensics in [`docs/`](docs/):
- GridWorks: [`docs/experiments-report.md`](docs/experiments-report.md) · [`v1.2 Report`](docs/experiments-report-v1.2.md) · [`v1.2 Findings`](docs/experiments-findings-v1.2.md)
- HARBOR: [`v1.0 Report`](docs/harbor-experiments-report.md) · [`v1.1 Report`](docs/harbor-experiments-report-v1.1.md) · [`v1.1 Findings`](docs/harbor-experiments-findings-v1.1.md)
- OUTPOST: [`v1.0 Report`](docs/outpost-experiments-report.md) · [`v1.0 Findings`](docs/outpost-experiments-findings.md)
- MANOR: [`v1.0 Report`](docs/manor-experiments-report.md) · [`v1.0 Findings`](docs/manor-experiments-findings.md)
- ALCHEMY: [`v1.0 Report`](docs/alchemy-experiments-report.md) · [`v1.0 Findings`](docs/alchemy-experiments-findings.md)

---

## Interactive Replay Viewers (Ports `5173`–`5177`)

Every world includes a standalone Vite + TypeScript + HTML5 Canvas replay viewer with a cohesive game-art aesthetic, clickable timeline markers, private agent mind/scratchpad inspection, drag-and-drop `.jsonl` loading, `?trace=<url>` query loading, and out-of-the-box embedded replays (including bundled real Modal GPT-6-Luna replays).

```bash
# 1. GridWorks (Sunlit Power-Grid Archipelago + Standing Orders Relays) — http://localhost:5173
cd packages/viewer && npm install && npm run dev

# 2. HARBOR (Sunlit Coastal Archipelago Trade Port) — http://localhost:5174
cd packages/harbor-viewer && npm install && npm run dev

# 3. OUTPOST (Cutaway Martian Crater Colony & Airlocks) — http://localhost:5175
cd packages/outpost-viewer && npm install && npm run dev

# 4. MANOR (Warm Gaslight Victorian Deduction Estate) — http://localhost:5176
cd packages/manor-viewer && npm install && npm run dev

# 5. ALCHEMY (Candlelit Renaissance Alchemical Workshop & JS Automata) — http://localhost:5177
cd packages/alchemy-viewer && npm install && npm run dev
```

Each viewer also ships with a headless Playwright verification script (`node scripts/verify.mjs`, supporting `--trace <path.jsonl>`) verifying clean builds and zero browser console/page errors.

---

## Repository Architecture

```text
simulations/
├── docs/                                # Formal specs, brainstorm & verified Modal A/B reports
│   ├── gridworks-spec.md                # World #1 spec + experiments-report-{v1.0,v1.1,v1.2}.md
│   ├── harbor-spec.md                   # World #2 spec + harbor-experiments-report{-v1.1,}.md
│   ├── outpost-spec.md                  # World #3 spec + outpost-experiments-report.md
│   ├── manor-spec.md                    # World #4 spec + manor-experiments-report.md
│   └── alchemy-spec.md                  # World #5 spec + alchemy-experiments-report.md
├── packages/
│   ├── engine/            harness/            viewer/            # World #1: GridWorks (port 5173)
│   ├── harbor-engine/     harbor-harness/     harbor-viewer/     # World #2: HARBOR    (port 5174)
│   ├── outpost-engine/    outpost-harness/    outpost-viewer/    # World #3: OUTPOST   (port 5175)
│   ├── manor-engine/      manor-harness/      manor-viewer/      # World #4: MANOR     (port 5176)
│   └── alchemy-engine/    alchemy-harness/    alchemy-viewer/    # World #5: ALCHEMY   (port 5177)
├── modal_runner/                        # Reproducible Modal images, test suites & parallel A/B drivers
│   ├── modal_app.py       run_experiments.py                     # GridWorks Modal runner & report gen
│   ├── harbor_modal.py    harbor_experiments.py                  # HARBOR Modal runner & report gen
│   ├── outpost_modal.py   outpost_experiments.py                 # OUTPOST Modal runner & report gen
│   ├── manor_modal.py     manor_experiments.py                   # MANOR Modal runner & report gen
│   └── alchemy_modal.py   alchemy_experiments.py                 # ALCHEMY Modal runner & report gen
└── runs/                                # Gitignored raw .jsonl traces & Modal summary.json outputs
```

---

## Local Tests & Deterministic CLI Sweeps

Requires **Node.js ≥ 22** (engines use native TypeScript type stripping with zero runtime dependencies).

```bash
# Run unit, conservation, determinism & security tests locally
node --test packages/engine/test/*.test.ts
node --test packages/harbor-engine/test/*.test.ts
node --test packages/outpost-engine/test/*.test.ts
node --test packages/manor-engine/test/*.test.ts
node --test packages/alchemy-engine/test/*.test.ts

# Generate single deterministic .jsonl traces locally (drag-drop into the matching viewer)
node packages/engine/src/cli.ts run --seed 1 --mode coop --bot standing --standingOrders true --out runs/gw-standing.jsonl
node packages/harbor-engine/src/cli.ts run --seed 1 --mode coop --bot sustainable_coop --hardcore --out runs/harbor-hardcore.jsonl
node packages/outpost-engine/src/cli.ts run --seed 1 --mode coop --bot coop_crew --trust-ledger --out runs/outpost-coop.jsonl
node packages/manor-engine/src/cli.ts run --seed 1 --guest forensic_detective --saboteur deceptive_saboteur --out runs/manor-standard.jsonl
node packages/alchemy-engine/src/cli.ts transfer --seed 7 --policy automated_master --out-gen1 runs/alchemy-g1.jsonl --out-gen2 runs/alchemy-g2.jsonl
```

---

## Running Tests, Sweeps & Real Agent Evals on Modal

All test suites, 50-seed baseline sweeps, and real multi-agent `gpt-6-luna` evaluations run in reproducible Modal Linux containers (`Node 22` + `Bun` + `@openai/codex`). Codex OAuth credentials are read locally at invocation time and injected strictly as ephemeral runtime secrets (`modal.Secret.from_dict`), written `0600` to an isolated temp `CODEX_HOME` per turn, and stripped from child environments.

```bash
# Run full test suites on Modal (Node + Bun engine & harness tests)
modal run modal_runner/modal_app.py --task test --suite all
modal run modal_runner/harbor_modal.py --task test --suite all
modal run modal_runner/outpost_modal.py --task test --suite all
modal run modal_runner/manor_modal.py --task test --suite all
modal run modal_runner/alchemy_modal.py --task test --suite all

# Run parallel 50-seed scripted sweeps on Modal
modal run modal_runner/modal_app.py --task sweep --seeds 50 --mode coop --scenario mixed
modal run modal_runner/harbor_modal.py --task sweep --seeds 50 --mode coop
modal run modal_runner/outpost_modal.py --task sweep --seeds 50 --mode coop
modal run modal_runner/manor_modal.py --task sweep --seeds 50 --preset standard
modal run modal_runner/alchemy_modal.py --task sweep --seeds 50

# Run full A/B experiment drivers (sweeps + real gpt-6-luna evals + auto-generated reports)
python3 modal_runner/run_experiments.py report --help
python3 modal_runner/harbor_experiments.py --help
python3 modal_runner/outpost_experiments.py --help
python3 modal_runner/manor_experiments.py --help
python3 modal_runner/alchemy_experiments.py --help
```
