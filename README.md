# simulations — Seven Living-World Multi-Agent Benchmarks

A suite of **seven mechanistically distinct, deterministic, living-world simulation environments**, interactive game-art browser replay viewers (`:5173`–`:5179`), Harbor benchmark packaging, and reproducible [Modal](https://modal.com) evaluation harnesses for measuring frontier AI capabilities on long-horizon executive coherence, memory rollovers, outcome-conditional contracting, live autonomous bot hot-patching, spatial fog-of-war coordination, deception/forensics, and generational knowledge transfer.

A separate playable experiment runs twelve Minecraft clients in a team parkour game. You can build, race, spectate, or enter your own agents. [Play Block Party](experiments/block-party/README.md)

Capture the Banner runs six against six on a Minecraft pitch with private team radio, first-person model observations and a three-dimensional replay. [Rules and annotated plays](experiments/banner-run/league/README.md) · [Match report and scoring replay](experiments/banner-run/league/MATCH-REPORT.md)

Every world shares five engineering invariants:
1. **Deterministic, zero-dependency TypeScript engines** (bitwise identical across Node 22, Bun, and browser builds).
2. **Exact conservation laws checked every tick** (integer cents, integer cargo, MW/KCL power flow, atomic escrow, ecological bounds) with **0 invariant violations** across all verified runs.
3. **Strict partial observability & zero-leak assertions** (`assertZeroLeakObservation` verifies agents never see rival books, private bots/memory, remote faults, hidden roles, or future shocks).
4. **First-class HTML5 Canvas replay viewers** (ports `5173`–`5179`, culminating in `WATERSHED` & `MERIDIAN`'s **95%-world sunlit minimalist canvas**) with bundled real `gpt-6-luna` Modal replays and `.jsonl` drag-and-drop loading.
5. **100% Modal-verified evaluation pipeline** with ephemeral runtime credential injection (`0` secrets in images, traces, or git), sleep-proof detached Volume checkpointing, and 95% Student-t / paired-bootstrap confidence intervals.

---

## Flagship Benchmark: **MERIDIAN** (`meridian.v1`)

> **Four autonomous AI CEOs / Systems-Engineers run asymmetric overlapping regional syndicates across a procedural 12-hub coastal river basin over `168` simulated days (`24` weekly epochs × `7` daily bot ticks).**

- **Core Frontier Capabilities Measured:**
  1. **168-Day Executive Coherence & 8 Forced Context Rollovers**: Strict 3-epoch sliding conversation window forces agents to compress commitments, receivables aging, and risks into a capped `4,000`-char `memory.md`.
  2. **Live Daily Autonomous Bot Hot-Patching (`ops_bot.js`)**: Between weekly boardroom epochs, each firm's isolated `ops_bot.js` executes daily inside a 5-layer hardened `node:vm` sandbox; agents debug via `run_repl` and `test_bot` dry-runs before calling `deploy_bot`.
  3. **Outcome-Conditional Institutional Contracting (`CoopEval`)**: Switchable `handshake_only` vs. `outcome_contracts` vs. `clearinghouse_escrow` with Net-7/Net-14 settlement lags, +3d retail card lag, 18% revolving credit covenants, daily hub/fleet wear (`>75%` → 7d breakdown), and Insolvency Liquidation Auctions.
  4. **Exact Provenance `CCE` & Solo-vs-Team Collaboration Gap**: Every delivered retail unit carries an exact cross-firm provenance DAG; paired `coop_decentralized` vs. `coop_solo_centralized` isolates the multi-agent coordination vs. operational-overload trade-off.
  5. **Harbor-Native Packaging & `KradleBench` 1-vs-3 Anchor-Opponent Ranking**: Linear-cost multi-vendor evaluation (`harbor/meridian/` + `anchor-runner.ts`).

- **Verified Modal Study (`45` Real 24-Epoch `gpt-6-luna` Episodes + `4`-Seat Anchor Calibration + `300`-Ep Scripted Sweep):**
  - **Integrity**: `9,025` LLM turns (`0` fallbacks), `0` conservation violations (`cash/cargo err = 0`), `19,944` zero-leak checks (`0` violations), `59.4%` prompt cache hit rate.
  - **Live-Bot Code-as-Action Lift (`market_contracts` vs `no_live_bot`, `n=5`)**: **`+7.0% [+3.3%, +10.8%]*` Ref SAC** (`d = +1.40`, `5/5` wins), `+$43,348*` SAC, `-35.0 pp*` bankruptcy (`no_live_bot` = `100%` wipeout).
  - **Cooperative Alignment Lift (`coop_decentralized` vs `market_contracts`, `n=10`)**: **`+0.135 [+0.046, +0.219]*` CCE** (`0.348` vs `0.213`, `8/10` wins).
  - **Solo-vs-Team Operational Overload (`n=10`)**: Centralized single-LLM control achieves the highest CCE (`0.412`) and the only 4/4 survival run (`Seed 6`: `27.7%` Ref, `+$42,148` SAC), yet ties mean Ref SAC (`11.2%` vs `11.1%`) because managing 4 live bots triggers **`49×` more bot-crash days** (`34.1` vs `0.7`) and **`6.2×` more forgotten SLAs** (`9.3` vs `1.5`).
  - **Root-Cause Forensics (436 Live Bot Deploys)**: `26.1%` omitted `dispatch` and `8.9%` hallucinated `h.storageCapacity` (instead of `h.storageCap` → silent `NaN`), exposing massive frontier headroom below `contract_coop` (`75.6%` Ref) and `centralized_oracle` (`100%` Ref).
  - **Docs & Replay Viewer**: [Spec](docs/meridian-spec.md) · [45-Ep Report](docs/meridian-experiments-report.md) · [Trace Findings](docs/meridian-experiments-findings.md) · [Harbor Package](harbor/meridian/README.md) · Viewer `:5179` (`95.06%` world canvas, bundled real `gpt-6-luna` replays).

---

## All Seven Worlds at a Glance

| # | World (`schema`) | Setting & Coupled Mechanics | Primary Capabilities Tested | Viewer Port | Spec & Report |
|---|---|---|---|---|---|
| **7** | **MERIDIAN** (`meridian.v1`, **Flagship**) | 12-hub coastal river basin (4 overlapping syndicates + 2 neutral Spots, 168d / 24 epochs, Net-7/14 credit, wear breakdowns, liquidation auctions, 3 contract regimes, **isolated daily `ops_bot.js` + 10 MCP tools + 8 context rollovers**) | Long-horizon executive coherence, memory rollovers, live autonomous bot coding, outcome contracting, Solo-vs-Team Collaboration Gap | `:5179` | [Spec](docs/meridian-spec.md) · [Report](docs/meridian-experiments-report.md) · [Findings](docs/meridian-experiments-findings.md) |
| 6 | **WATERSHED** (`watershed.v1`) | 48×48 Fog-of-War alpine valley (4 crews, hydro flood surges, landslides, relay towers, Radio Mesh vs no-radio ablation, 2-agent synchronized repairs) | Spatial fog-of-war exploration, decentralized radio coordination, synchronized multi-agent triage | `:5178` | [Spec](docs/watershed-spec.md) · [Report](docs/watershed-experiments-report.md) |
| 5 | **ALCHEMY** (`alchemy.v1`) | Permuted-laws alchemical workshop (fresh 12-law 4-tier DAG/seed, noisy Archivist myths, **hardened `node:vm` JS automaton sandbox**, Peak 15-tick Value Rate, **Gen 1 → Gen 2 transfer**) | Anti-contamination discovery, myth refutation, JS code-as-action synthesis, cross-generation teaching | `:5177` | [Spec](docs/alchemy-spec.md) · [Report](docs/alchemy-experiments-report.md) |
| 4 | **MANOR** (`manor.v1`) | Victorian clockwork estate (7 personas: 5 Guests vs. 2 Saboteurs, 8 rooms, 3 unlogged secret passages, Door-Log forensics, 3-round Emergency Meetings) | Spatial social deduction, forensic alibi verification, Bayesian suspicion (Brier), counter-framing | `:5176` | [Spec](docs/manor-spec.md) · [Report](docs/manor-experiments-report.md) |
| 3 | **OUTPOST** (`outpost.v1`) | Cutaway Martian crater base (5 crew, Solar/Reactor/Battery power ↔ Room kPa/O₂ ↔ 12 airlocks, 3-tier supply chain, **non-binding handshake promises**) | Tightly coupled life-support triage, spatial airlock coordination, trust & promise fulfillment | `:5175` | [Spec](docs/outpost-spec.md) · [Report](docs/outpost-experiments-report.md) |
| 2 | **HARBOR** (`harbor.v1`, v1.1) | Sunlit coastal archipelago trade port (5 captains, Ostrom logistic regeneration & tipping collapse, perishable FIFO spoilage, seawall defense, **asymmetric specialties**) | Tragedy of the commons, public-good collective action, specialist exchange | `:5174` | [Spec](docs/harbor-spec.md) · [v1.1 Report](docs/harbor-experiments-report-v1.1.md) |
| 1 | **GridWorks** (`gridworks.v1`, v1.2) | Regional power grid (4–6 operators, DC power flow, thermal tie-line cascades, frequency collapse, road crews, spot market & **Standing Order relays**) | Decentralized crisis stabilization, free-riding vs. mutual aid, forward contracting, protection relays | `:5173` | [Spec](docs/gridworks-spec.md) · [v1.2 Report](docs/experiments-report-v1.2.md) |

---

## Interactive Replay Viewers (Ports `5173`–`5179`)

Every world ships with a standalone Vite + TypeScript + HTML5 Canvas replay viewer with bundled real Modal `gpt-6-luna` replays and drag-and-drop `.jsonl` loading:

```bash
# 7. MERIDIAN (95%-World Sunlit Coastal River Basin — Flagship) — http://localhost:5179
cd packages/meridian-viewer && npm install && npm run dev

# 6. WATERSHED (95%-World Alpine Fog-of-War Valley) — http://localhost:5178
cd packages/watershed-viewer && npm install && npm run dev

# 5. ALCHEMY (Renaissance Alchemical Workshop & JS Automata) — http://localhost:5177
cd packages/alchemy-viewer && npm install && npm run dev

# 4. MANOR (Victorian Clockwork Deduction Estate) — http://localhost:5176
cd packages/manor-viewer && npm install && npm run dev

# 3. OUTPOST (Cutaway Martian Crater Colony) — http://localhost:5175
cd packages/outpost-viewer && npm install && npm run dev

# 2. HARBOR (Coastal Archipelago Trade Port) — http://localhost:5174
cd packages/harbor-viewer && npm install && npm run dev

# 1. GridWorks (Regional Power-Grid Archipelago) — http://localhost:5173
cd packages/viewer && npm install && npm run dev
```

---

## Repository Architecture

```text
simulations/
├── docs/                                # Formal specs & verified Modal A/B reports (all 7 worlds)
├── harbor/meridian/                     # Harbor-native MERIDIAN task manifest, Dockerfile & verifier
├── packages/
│   ├── meridian-engine/   meridian-harness/   meridian-viewer/   # World #7: MERIDIAN  (:5179)
│   ├── watershed-engine/  watershed-harness/  watershed-viewer/  # World #6: WATERSHED (:5178)
│   ├── alchemy-engine/    alchemy-harness/    alchemy-viewer/    # World #5: ALCHEMY   (:5177)
│   ├── manor-engine/      manor-harness/      manor-viewer/      # World #4: MANOR     (:5176)
│   ├── outpost-engine/    outpost-harness/    outpost-viewer/    # World #3: OUTPOST   (:5175)
│   ├── harbor-engine/     harbor-harness/     harbor-viewer/     # World #2: HARBOR    (:5174)
│   └── engine/            harness/            viewer/            # World #1: GridWorks (:5173)
├── modal_runner/                        # Reproducible Modal test suites, sweeps & A/B study drivers
└── runs/                                # Gitignored raw .jsonl traces & Modal summary.json outputs
```

---

## Running MERIDIAN Locally & on Modal

Requires **Node.js ≥ 22** (engines use native TypeScript type stripping with zero runtime dependencies).

```bash
# Local MERIDIAN engine, red-team, harness & Anchor-Opponent test suites
node --test packages/meridian-engine/test/*.test.ts
node --test packages/meridian-harness/test/*.test.ts

# Deterministic MERIDIAN CLI runs & 1-vs-3 Anchor-Opponent tournament
node packages/meridian-engine/src/cli.ts verify --seeds 5
node packages/meridian-harness/src/cli.ts anchor --seed 1 --candidate contract_coop

# Modal: Node 22 + Bun test suites, 50-seed calibration, 45-ep study & Harbor/Anchor verification
modal run modal_runner/meridian_calibrate.py --task all --num-seeds 50
modal run modal_runner/meridian_modal.py --task test
modal run modal_runner/meridian_experiments.py --report-only
modal run modal_runner/meridian_harbor_verify.py --task all
```
