# `simulations` — Project Overview, Tooling & Next Frontier Roadmap

> **Audience:** Independent reviewer / collaborator getting a complete cold-start walkthrough of what we built, how the stack and infrastructure work (local, Modal, Harbor, subscriptions/auth, viewers), what we empirically discovered with real frontier LLMs, and the next embodied simulation direction we're considering.
>
> **Repository:** `https://github.com/vtrivedy/simulations` (private GitHub repo, roadmap baseline `524e881`, 18 squash-merged worktree PRs `#1`–`#18`)
> **Local Workspace:** `/Users/vivektrivedy/Documents/simulations`

## Play the twelve-agent Minecraft experiment

Two teams of six try to steal a banner and bring it home. Each player sees its own view, sends team radio and commits to a move every two game seconds. On one recorded return a player saw its route was broken, switched to the bridge a teammate had repaired and scored. The opponent scored on the same bridge four seconds later. Select a jersey in the 3D replay to inspect its original model input and the order it actually gave. [Scoring possession](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-south-clip.json.gz#seat=9&tick=160)

The rematch keeps the teams’ construction, swaps their ends at halftime and lets each player write advice for the next half. The runner supports separate team controllers and live opponents. The experiments measure which changes in vision, radio, prior experience and equipment change a physical decision. [Game rules and replay guide](../experiments/banner-run/league/README.md) · [Controller SDK](../experiments/banner-run/league/EXTERNAL_CONTROLLERS.md) · [Match report and evidence](../experiments/banner-run/league/MATCH-REPORT.md)

---

## 1. Executive Summary: What We Built

We built a suite of **seven deterministic, zero-dependency TypeScript multi-agent simulation benchmarks**, each with its own **interactive HTML5 Canvas browser replay viewer** (`:5173`–`:5179`), **reproducible Modal evaluation pipeline**, and **real `gpt-6-luna` empirical A/B studies**.

The project evolved in two distinct waves:
1. **Wave 1 (Worlds #1–#6 — Rapid Exploration):** Six compact, mechanistically distinct worlds (`GridWorks`, `HARBOR`, `OUTPOST`, `MANOR`, `ALCHEMY`, `WATERSHED`) spanning power-grid cascades, Ostrom commons, Martian life-support/promises, spatial social deduction, permuted-law chemistry + JS automata, and Fog-of-War alpine flood rescue.
2. **Wave 2 (Deep Research → Debate → Flagship World #7: `MERIDIAN`):** After stepping back to inspect 12 frontier benchmarks from primary GitHub repos and 2024–2026 arXiv papers (`Factorio Learning Environment`, `RuneBench / rs-sdk`, `KradleBench`, `Vending-Bench`, `Overcooked-Bench`, `Agent OpenTTD Arena`, `AgentWorld`, `CoopEval`, `The Collaboration Gap`, `Harbor`), we built **`MERIDIAN` (`meridian.v1`)** — a 168-day multi-agent supply-chain, contracting, and live-bot operations benchmark packaged for **Harbor** and verified across **45 real 24-epoch `gpt-6-luna` episodes** (`9,025` LLM turns, `0` fallbacks, `0` invariant violations).

### Shared Engineering Invariants Across the Suite
- **Zero-dependency bitwise-deterministic TypeScript engines** (identical state hashes on Node 22, Bun, and browser viewers).
- **Exact conservation invariants checked every tick** (integer cents, integer cargo, MW/KCL power flow, escrow locks, ecological bounds — **`0` invariant violations** across all verified runs).
- **Strict partial observability & fail-closed zero-leak assertions** (`assertZeroLeakObservation` checks every observation; `0` leaks across tens of thousands of checks).
- **Hardened 5-layer `node:vm` JS code-as-action sandbox** (static screening, deterministic loop-step `__guard()` budget, prototype freezing, JSON membrane, timeout backstop — **`0` sandbox escapes** across Node 22 and Bun).
- **Zero-secret cloud execution:** Credentials are never committed, logged, or baked into Docker/Modal images.

---

## 2. All Seven Worlds at a Glance

| # | World (`schema`) | Mechanics & Frontier Capabilities Tested | Viewer Port | Docs |
|---|---|---|---|---|
| **7** | **MERIDIAN** (`meridian.v1`, **Flagship**) | 12-hub coastal river basin, 4 overlapping syndicates + 2 Spot terminals, **168 sim days (`24` weekly epochs × `7` daily bot ticks)**, 8 forced context rollovers into `4,000`-char `memory.md`, 10 MCP tools, Net-7/14 credit & liquidation auctions, wear breakdowns, 3 contract regimes, **isolated daily `ops_bot.js` hot-patching**, Harbor package + `1-vs-3` Anchor-Opponent driver | `:5179` | [Spec](meridian-spec.md) · [Report](meridian-experiments-report.md) · [Findings](meridian-experiments-findings.md) |
| 6 | **WATERSHED** (`watershed.v1`) | 48×48 Fog-of-War alpine valley, 4 rescue crews, hydro flood surges, landslides, Radio Mesh vs. no-radio ablation, 2-agent synchronized repairs, `94.6%`-world minimal pan/zoom canvas | `:5178` | [Spec](watershed-spec.md) · [Report](watershed-experiments-report.md) |
| 5 | **ALCHEMY** (`alchemy.v1`) | Permuted 12-law chemistry DAG per seed, noisy Archivist myths, **hardened `node:vm` JS automaton sandbox**, anti-grind Peak 15-tick Value Rate, **Gen 1 → Gen 2 Field Guide transfer** | `:5177` | [Spec](alchemy-spec.md) · [Report](alchemy-experiments-report.md) |
| 4 | **MANOR** (`manor.v1`) | 7-agent Victorian estate (5 Guests vs. 2 Saboteurs), 8 rooms, 3 unlogged secret passages, Clockwork Door-Log forensics, Bayesian suspicion (Brier), blind-votes ablation | `:5176` | [Spec](manor-spec.md) · [Report](manor-experiments-report.md) |
| 3 | **OUTPOST** (`outpost.v1`) | 9-room cutaway Mars base, coupled power ↔ kPa/O₂ ↔ 12 airlocks, 3-tier supply chain, non-binding handshake promises vs. public trust ledger | `:5175` | [Spec](outpost-spec.md) · [Report](outpost-experiments-report.md) |
| 2 | **HARBOR** (`harbor.v1`, v1.1) | 5-island Ostrom ecological commons, logistic tipping collapse, FIFO spoilage, storm seawalls, asymmetric specialties (`coop` vs. `arena`) | `:5174` | [Spec](harbor-spec.md) · [v1.1 Report](harbor-experiments-report-v1.1.md) |
| 1 | **GridWorks** (`gridworks.v1`, v1.2) | 5-region DC power flow, tie-line thermal cascades, frequency collapse, imbalance pool, **per-tick Standing Order relays** | `:5173` | [Spec](gridworks-spec.md) · [v1.2 Report](experiments-report-v1.2.md) |

---

## 3. Deep Dive: Flagship Benchmark `MERIDIAN` (`meridian.v1`)

### How the Simulation & Clock Work
`MERIDIAN` models **four autonomous AI CEOs / Systems-Engineers** running competing, overlapping syndicates (`NORTHWIND` Extraction, `IRONWORKS` Fabrication, `TIDEWAY` Freight, `HARBORCREST` Coastal Retail Ports) plus 2 emergency neutral Spot Terminals (`SPOT-N`, `SPOT-S`, punitive `±35%` bid-ask spread) over **168 simulated days** (`4` seasons × `42` days: *Spring Ramp*, *Summer Peak*, *Autumn Crunch*, *Winter Freeze*):

- **Two-Speed Clock:**
  1. **Weekly Boardroom Epoch (`24` epochs, `≤3` sequential LLM turns/epoch):** All 4 firms wake up concurrently in parallel. Turn 2 proposals/messages cross a **deterministic Turn 2 → Turn 3 barrier** so counterparties can accept/reject in the same week with zero race conditions.
  2. **Daily Autonomous Execution (`7` ticks/epoch = `168` daily ticks):** Between boardrooms, each firm's **own sandboxed `ops_bot.js`** runs once per day inside `node:vm` (`20,000`-op deterministic loop guard, `500ms` timeout backstop, auto-rollback on crash) to produce, dispatch cargo, set retail prices, schedule maintenance, and sweep credit.
- **Forced Memory Rollover Pressure (`Vending-Bench` cliff):** Agents only see a **strict 3-epoch sliding conversation window** (`W-2, W-1, W`). Everything older is evicted — forcing **8 full context rollovers** into a capped `4,000`-character `memory.md` file.
- **10 Orthogonal MCP Tools** (`packages/meridian-harness/src/mcp-server.ts`):
  - *Sense & Forage:* `read_docs(topic)` (`BOT_SDK`, `CONTRACT_RULES`, procedural zero-leak `BASIN_ALMANAC`), `inspect_state(scope)`, `read_inbox(sinceEpoch?)`
  - *Analyze & Test:* `run_repl(code)` (sandboxed JS REPL preloaded with firm telemetry), `test_bot(code, days=14)` (isolated dry-run simulator)
  - *Act & Program:* `deploy_bot(code, changelog)`, `capital_action(kind, params)` (`upgrade_hub`, `lease_corridor`, `buy_fleet`, `schedule_maintenance`, `draw_repay_credit`, `bid_liquidation`)
  - *Coordinate:* `send_message(to, text)`, `contract_op(op, payload)` (`propose`, `accept`, `reject`, `cancel`, `settle_dispute`)
  - *Memory Hygiene:* `update_memory(markdown)`
- **3 Switchable Institutional Regimes (`CoopEval`):** `handshake_only` (unenforced promises; short-shipping & invoice withholding allowed), `outcome_contracts` (automatic weekly SLA penalties & breakup fees), `clearinghouse_escrow` (pre-funded escrow locks + credit ratings `AAA→D` affecting interest rate).
- **Scoring & Zero-LLM-Judge Diagnostics:**
  - **SAC (Solvency-Adjusted Composite):** 50% Final Net Worth + 50% Peak Rolling 42-Day Operating Margin (kills cash-hoarding), normalized `% Ref` vs. `reference_planner`.
  - **Exact Provenance `CCE` (`AgentWorld`):** Every delivered retail unit carries an exact causal provenance DAG across Extraction → Fabrication → Freight → Retail & ContractID.
  - **4 Automated Meltdown Detectors (`Vending-Bench`):** `negativeMarginSpiralDays`, `forgottenSlaBreaches`, `botRegressionCount`, `receivableInsolvency`.
  - **Linear-Cost Model Ranking (`KradleBench`):** `1-vs-3` rotating-seat Anchor-Opponent runner (`anchor-runner.ts`) seats any new model against 3 blind anchors (`20%` weak / `20%` mid / `60%` strong).

### Verified Modal Results & Empirical Discoveries
1. **Red-Team Audit & 50-Seed Scripted Calibration (`300` episodes, `50,400` ticks on Modal):**
   - Caught and patched **7 real vulnerabilities** before running LLMs (predatory contract self-acceptance, penalty-free active cancel, `NaN`/invalid-entity crashes, Bun `node:vm` `codeGeneration` escape + Unicode `\u` guard bypass + `padStart`/`Array.join` memory DoS, cash-hoarding cheese, Bun GC timeout flake).
   - Node 22 (`21/21` PASS) === Bun (`21/21` PASS), **`18/18` cross-runtime bitwise identical hashes**.
   - Clean monotonic 6-rung ladder (`% Ref`): `random` `0.0%` → `spot_only` `6.1%` → `static_bot` `23.1%` → `handshake_opportunist` `26.8%` → `contract_coop` `75.8%` (`2.83×` handshake) → `centralized_oracle` `100.0%`.
2. **Flagship 45-Episode Real `gpt-6-luna` Study on Modal (`9,025` LLM turns, `0` fallbacks, `0` invariant violations, `19,944` zero-leak checks with `0` violations, `59.4%` prompt cache):**

| Arm (`gpt-6-luna`, `reasoning_effort=low`) | `n` | Ref SAC (Mean ± 95% CI) | Mean CCE | Bankruptcy | Standout Finding |
|---|---:|---:|---:|---:|---|
| `market_contracts` (`clearinghouse_escrow`) | 10 | `8.4% ± 4.6%` (peak `19.0%`) | `0.213 ± 0.096` | `65.0%` | `10.7` live bot deploys, `37.0` REPL calls, `283` retail |
| `market_handshake` (`handshake_only`) | 10 | `11.1% ± 2.9%` | `0.095 ± 0.084` | `57.5%` | Autarkic hibernation (`CCE=0`) bleeds slower than strict SLA squeezes |
| `coop_decentralized` (4 CEOs, joint SAC) | 10 | `11.1% ± 4.3%` (peak `20.4%`) | **`0.348 ± 0.078`** | `57.5%` | **`+0.135 [+0.046, +0.219]*` CCE lift** (`8/10` wins vs market) |
| `coop_solo_centralized` (1 LLM, unified books) | 10 | `11.2% ± 6.4%` (peak **`27.7%`**) | **`0.412 ± 0.092`** | `55.0%` | Only `4/4` survival run (`Seed 6`), **but `49×` more bot crashes & `6.2×` forgotten SLAs** |
| `no_live_bot` (`deploy_bot` disabled) | 5 | `0.0% ± 0.0%` | — | **`100.0%`** | `20/20` firm wipeout → **Live-Bot Lift = `+7.0% [+3.3%, +10.8%]*` (`d = +1.40`, `5/5` wins)** |

- **Trace Forensics Across `436` Live `ops_bot.js` Deploys:** `26.1%` omitted `dispatch` completely; `8.9%` hallucinated `h.storageCapacity` instead of `h.storageCap` (producing silent `NaN` that halted extraction while passing `test_bot` `ok: true`); `31/45` episodes retreated into defensive late-game hibernation (`0` active contracts on Days 120–168).
- **4-Seat Rotating `1-vs-3` Anchor-Opponent Real `gpt-6-luna` Calibration (`harbor/meridian/calibration-summary.json`):** `4/4` Harbor-verified (`0` fallbacks, `904` zero-leak & `264` blindness checks); `HARBORCREST` survived (`Rank 2/4`, `23.91% Ref`, `CCE 0.9668`), while upstream seats went bankrupt via `botRegressionCount` → overall `5.98% Ref` vs `contract_coop` `76.37% Ref`.

---

## 4. Complete Tooling, Subscriptions, Auth & How to Run Everything

### 4.1 Accounts, Subscriptions & Local Prerequisites

| Tool / Service | Required For | Account / Subscription Needed | Setup Command / Location |
|---|---|---|---|
| **Node.js `≥ 22.0`** | Running all TS engines, harnesses, tests, viewers locally (uses native TS type stripping; zero build step for engines) | Free / Local | `node -v` (`v22+`) |
| **Bun `≥ 1.2`** *(optional locally, baked into Modal)* | Cross-runtime bitwise determinism verification | Free / Local | `bun -v` |
| **GitHub CLI (`gh`)** | Cloning/PRs on private repo `vtrivedy/simulations` | GitHub account with repo access | `gh auth status` |
| **Python `≥ 3.11` + `modal` CLI** | Remote Linux containers, parallel sweeps, persistent Volume storage | **Modal account** (free starter credits or paid compute; CPU-only containers are cheap — ~$0.05–$0.20/hr per worker) | `pip install modal && modal setup` |
| **OpenAI Codex CLI (`@openai/codex@0.172.0`)** | Real `gpt-6-luna` LLM agent runs (used inside Modal containers) | **ChatGPT / Codex subscription** (OAuth login stored locally at `~/.codex/auth.json`) — *or* swap to OpenAI API key if adapting `luna-agent.ts` | `npm i -g @openai/codex && codex login` (creates `~/.codex/auth.json`) |
| **Docker** *(optional)* | Building/running `harbor/meridian/Dockerfile` locally | Free / Docker Desktop or OrbStack | `docker --version` |
| **Harbor CLI (`laude-institute/harbor`)** *(optional)* | Running `harbor/meridian` inside standard Harbor eval pipelines | Free / Open-source (`uv tool install harbor`) | `harbor run --path harbor/meridian ...` |
| **Playwright** *(installed in viewer devDeps)* | Headless browser verification (`scripts/verify.mjs`) | Free / Local | `npx playwright install chromium` |

### 4.2 Credential & Security Model (How Modal Uses `~/.codex/auth.json`)
- **NEVER commit `.env` or `~/.codex/auth.json`.**
- When running real LLM evaluations on Modal (`meridian_modal.py`, `meridian_experiments.py`, `meridian_harbor_verify.py`), the local Python driver reads `~/.codex/auth.json`, base64-encodes it into an **ephemeral runtime secret** (`modal.Secret.from_dict({"CODEX_AUTH_JSON_B64": ...})`), and attaches it only to that function call.
- Inside the Modal Linux container:
  1. The secret is read via `os.environ.get` (never popped, so container reuse across seeds works cleanly).
  2. Written with `0600` permissions inside a `0700` temporary `CODEX_HOME` directory.
  3. Stripped from child subprocess environments and deleted when the temporary directory exits.
- **Persistent Results Volume:** Completed summaries and `.jsonl` traces are committed incrementally to Modal Volume **`simulations-eval-results`** (under `meridian_study_v1/` for the 45-episode study), making long sweeps **sleep-proof and spot-preemption-proof**.

---

### 4.3 Quickstart Commands (Copy-Paste Reference)

#### A. Local Engine & Harness Tests (No Cloud / No Subscription Needed)
```bash
cd /Users/vivektrivedy/Documents/simulations

# Run MERIDIAN engine + adversarial red-team sandbox tests (21 suites)
node --test packages/meridian-engine/test/*.test.ts

# Run MERIDIAN MCP harness + 1-vs-3 Anchor-Opponent tests
node --test packages/meridian-harness/test/*.test.ts

# Run quick 5-seed scripted verification ladder locally (~20s)
node packages/meridian-engine/src/cli.ts verify --seeds 5

# Run a single scripted episode and emit a .jsonl replay for the viewer
node packages/meridian-engine/src/cli.ts run \
  --seed 42 --policy contract_coop --regime clearinghouse_escrow \
  --out runs/meridian-coop-s42.jsonl

# Run a local scripted 1-vs-3 rotating-seat Anchor-Opponent tournament
node packages/meridian-harness/src/cli.ts anchor \
  --seed 1 --candidate contract_coop

# Run standalone stdio JSON-RPC 2.0 MCP server (for hooking any MCP client)
node packages/meridian-harness/src/mcp-server.ts \
  --seed 1 --firm NORTHWIND --regime clearinghouse_escrow
```

#### B. Interactive Browser Replay Viewers (Ports `5173`–`5179`)
```bash
# Flagship MERIDIAN viewer — http://localhost:5179/
# Features: 95% sunlit coastal basin, CEO HQ badges, live on-map speech/deploy callouts,
#           animated message arcs, toggleable Live Boardroom drawer (press 'A') & Chat ('C'),
#           3 bundled real gpt-6-luna traces + drag-and-drop .jsonl loader.
cd packages/meridian-viewer && npm install && npm run dev -- --port 5179

# Headless Playwright verification of the viewer
cd packages/meridian-viewer && npm run build && node scripts/verify.mjs

# Earlier worlds (same pattern):
# :5178 WATERSHED -> packages/watershed-viewer
# :5177 ALCHEMY   -> packages/alchemy-viewer
# :5176 MANOR     -> packages/manor-viewer
# :5175 OUTPOST   -> packages/outpost-viewer
# :5174 HARBOR    -> packages/harbor-viewer
# :5173 GridWorks -> packages/viewer
```

#### C. Running Tests, Calibrations & Real `gpt-6-luna` Studies on Modal
```bash
# 1. Full Node 22 + Bun test suites + cross-runtime determinism + 50-seed (300-ep) calibration
#    (No OpenAI/Codex auth required — pure CPU Modal containers!)
modal run modal_runner/meridian_calibrate.py --task all --num-seeds 50

# 2. Harness tests on Modal (Node 22 + Bun)
modal run modal_runner/meridian_modal.py --task test

# 3. Single real gpt-6-luna smoke episode on Modal (requires ~/.codex/auth.json)
modal run modal_runner/meridian_modal.py \
  --task eval --mode market_contracts --seeds 1 --reasoning-effort low

# 4. Run or resume the full 45-episode 5-arm study (crash/preemption-safe via Volume)
modal run modal_runner/meridian_experiments.py \
  --max-containers 5 --reasoning-effort low

# 5. Regenerate statistical report (95% Student-t + 10k bootstrap CIs) from Modal Volume
#    without re-running any LLM calls:
modal run modal_runner/meridian_experiments.py --report-only

# 6. Inspect or download raw artifacts from the persistent Modal Volume
modal volume ls simulations-eval-results meridian_study_v1
modal volume get simulations-eval-results meridian_study_v1 ./runs/meridian_volume_dump

# 7. Harbor verifier + 4-seat rotating Anchor-Opponent calibration on Modal
modal run modal_runner/meridian_harbor_verify.py --task verify     # zero LLM cost
modal run modal_runner/meridian_harbor_verify.py --task calibrate  # 4-seat real gpt-6-luna
```

#### D. Running via Harbor or Standalone Docker
```bash
# Harbor CLI (standard external agent eval harness)
harbor run --path harbor/meridian --agent codex --model gpt-6-luna

# Standalone Docker build + self-check deterministic verifier (writes reward.txt & metrics.json)
docker build -f harbor/meridian/Dockerfile -t meridian-harbor:v1 .
docker run --rm --entrypoint bash meridian-harbor:v1 \
  /app/harbor/meridian/tests/test.sh --self-check --out-dir /logs/verifier
```

---

## 5. Honest Reflection: What Worked & What Felt Missing

### What Worked Exceptionally Well
- **MERIDIAN is genuinely non-saturated and scientifically revealing:** Current frontier `gpt-6-luna` scores `8%–11% Ref` (peak `27.7%`) vs. `75.8%` scripted coop and `100%` oracle — exposing concrete, measurable failure modes (live-bot code-as-action lift `d = +1.40`, centralized operational overload `49×` bot crashes, SDK typo silent `NaN`s, defensive hibernation, and liquidity contagion).
- **Modal + Harbor + Worktree PR pipeline is battle-tested:** Zero lost work across spot preemptions, zero secret leaks, deterministic bitwise verification across Node 22 and Bun, and linear-cost `1-vs-3` Anchor-Opponent ranking.

### The Honest UX & Paradigm Gap That Led to Our Next Idea
Even after upgrading the `:5179` MERIDIAN viewer with CEO HQ badges, live speech/deploy bubbles, and a synced Live Boardroom feed, **MERIDIAN is fundamentally a disembodied executive/macro-economy simulation**:
- Agents are boardroom CEOs managing graphs, ledgers, contracts, and background bots — not **physical characters walking around a world**!
- By contrast, benchmarks like **RuneBench (`MaxBittker/rs-sdk`)** feel immediately visceral in 0.5 seconds: you watch physical avatars walk, chop trees, mine ore, carry heavy backpacks, swing tools, explore dark rooms, get stuck, fight monsters, and trade face-to-face — while **under the hood** running a real coding-agent loop (`execute_code` over dual-layer `bot.*` / `sdk.*` TypeScript APIs + searchable local wiki docs).

---

## 6. The Next Frontier Idea: Embodied RuneBench-Style Multi-Agent Worlds

We audited the current 2025–2026 GitHub and arXiv landscape to avoid rebuilding anything already crowded:
- **Already crowded (skip):** *Minecraft* (`KradleBench`, `PillagerBench`, `TeamCraft`), *Stardew Valley* (`StarDojo`, `Orak`), *Factorio* (`FLE`), *Don't Starve* (`DST-dojo`), *Terraria* (`GameDojo`, `terrar.ai`), *RimWorld* (`rimagent`, `RimBridgeServer`), *Overcooked* (`Overcooked-Bench`), *Solo RuneScape* (`RuneBench`), *NetHack/Crafter* (`BALROG`).

### Six Wide-Open Embodied Candidates (No Rigorous Multi-Agent Benchmark Yet)

| Candidate | Wrap Real Engine vs. Simplify? | Physical Gameplay & Visual Legibility | Frontier Capability Isolated |
|---|---|---|---|
| **1. Lethal Company-Lite** *(2D Top-Down Cooperative Extraction Heist)* | **Simplify (Custom 2D TS Engine + RuneBench SDK)** — real game is closed-source 3D Unity | 4 physical scavengers enter a dark procedural derelict facility with **flashlight cones**, **sound propagation**, **limited/heavy carry slots**, **walkie-talkies**, and a **Ship Radar Terminal** (1 teammate watches the minimap & remotely toggles security doors/turrets while 3 explore, dodge distinct monster behaviors, and haul scrap back before dusk to hit a rising 3-day quota). Visually electric (*Monaco × Darkwood*). | **Asymmetric physical role emergence** (Radar Operator vs. Scout vs. Hauler), Fog-of-War comms under time pressure, risk/greed calibration, live tactical `crew.*` script-writing, zero memorization. |
| **2. Screeps (or Permuted Screeps-Lite)** *(Programmable 2D Colony RTS)* | **Direct Wrap of Open-Source Node.js `screeps` Server *OR* Permuted TS Clone** | Physical creeps (Harvesters, Haulers, Builders, Defenders, Claimers) zoom along roads, mine energy, lay walls/turrets, fire lasers, upgrade controllers, and battle/ally with neighboring colonies — driven **natively by live JS/TS code**. | Purest **RuneBench × Factorio × RTS** coding-agent benchmark; multi-agent PvP/diplomacy or 4 coding agents sharing one colony codebase. *(Permuted rules clone eliminates GitHub tutorial memorization.)* |
| **3. Foxhole-Lite** *(Embodied Supply-Line & Frontline War)* | **Simplify (Custom 2D TS Engine + SDK)** | Every bandage, shell, truck, road, watchtower, and bunker must be physically mined, refined, loaded into a truck, driven across the map, unloaded at a frontline base, and used by physical agents — zero god-mode menus. | Fuses physical vehicle/logistics driving with frontline squad building, scouting, and combat (4-agent co-op vs. dynamic waves, or 4v4). |
| **4. Barotrauma-Lite** *(2D Cutaway Submarine Crew)* | **Simplify (Custom 2D Cutaway Physics Engine)** — real game is closed-source C# | 4–5 crew physically walk, climb ladders, don diving suits, weld hull leaks, wire junction boxes, run the reactor, fire sonar/coilguns, and drag downed teammates inside a flooding submarine. | Frantic physical multi-role crisis choreography under coupled buoyancy/flooding/power physics. *(Note: mild thematic overlap with our earlier `OUTPOST` Mars rooms.)* |
| **5. Space Station 14 / SS13-Lite** *(Top-Down Chaotic Station Crew)* | **Simplify** — real SS14 is open-source C# (~1M LOC, heavy headless infra) | 6 crew in asymmetric jobs (Engineer, Chemist, Botanist, Quartermaster, Security + optional Hidden Traitor) carrying items in left/right hands, dragging crates, wiring power, piping gas, crafting chemicals. | Open-ended multi-role emergent chaos, tool/crafting chains, optional hidden-role sabotage. |
| **6. Multiplayer RuneBench (`LostCity`)** *(Actual 2004 RuneScape MMO)* | **Direct Wrap of `LostCity` + `rs-sdk`** | 3–4 coding agents on one RuneScape server splitting skills, trading gear, writing shared guides, and tackling multi-player progression. | Real-world MMO depth & iconic RuneBench pedigree — **trade-off:** heavy server infra + heavy LLM pretraining memorization of RuneScape. |

### Key Design Questions for Our Next Review
When reviewing this doc, the four highest-leverage choices to weigh in on are:
1. **Which embodied concept feels most compelling to build & watch?** (Our top two contrasting picks: **#1 Lethal Company-Lite** for immediate visual drama, zero memorization, and asymmetric physical teamwork vs. **#2 Screeps / Permuted Screeps-Lite** for pure RuneBench-style live coding over physical bodies.)
2. **Real-engine wrap vs. clean procedural simplified engine?** (Custom TS gives 100% determinism, zero pretraining contamination, fast Modal sweeps, and crisp browser viewers; real-engine wrap gives instant massive legacy content at higher infra/contamination cost.)
3. **Agent Control Loop:** Full **RuneBench coding-agent loop** (agents write live TS pilot scripts calling `bot.*` + `sdk.*` against a searchable local wiki, waking on script finish/ambush/comms) vs. **high-level embodied action verbs** (isolating pure spatial/team intelligence without JS coding bugs)?
4. **MERIDIAN v1.1 quick follow-up first, or jump straight to the embodied world?** (Optionally, adding non-spoiler property-lint warnings in `MERIDIAN`'s `test_bot` to eliminate the `8.9%` `storageCapacity` typo `NaN`s + running a `low` vs. `medium` reasoning Anchor-Opponent comparison is a small, high-signal experiment if desired.)

---

## 7. Key Repo Paths Index
- **Top-level Guide:** `README.md`
- **MERIDIAN Engine & Tests:** `packages/meridian-engine/` (`src/engine.ts`, `src/sandbox.ts`, `test/redteam.test.ts`)
- **MERIDIAN Harness, MCP & Anchor Driver:** `packages/meridian-harness/` (`src/mcp-server.ts`, `src/agent-loop.ts`, `src/anchor-runner.ts`)
- **MERIDIAN Live Viewer (`:5179`):** `packages/meridian-viewer/` (`src/renderer.ts`, `src/main.ts`, `public/replays/manifest.json`)
- **Harbor Task Package:** `harbor/meridian/` (`task.toml`, `Dockerfile`, `tests/verify.ts`, `calibration-summary.json`)
- **Modal Runners:** `modal_runner/meridian_{calibrate,modal,experiments,harbor_verify}.py`
- **MERIDIAN Reports:** `docs/meridian-spec.md`, `docs/meridian-experiments-report.md`, `docs/meridian-experiments-findings.md`
