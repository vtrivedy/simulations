# Simulation Evals Brainstorm

> Goal: Build an ultra-high-fidelity, deeply interesting simulation world (and reusable eval harness) to test frontier agents on capabilities static benchmarks cannot capture.

---

## 1. Teardown of Reference Benchmarks

| Dimension | **RuneBench** | **KradleBench** | **Overcooked-Bench** |
|---|---|---|---|
| **World** | Emulated 2004 RuneScape (LostCity server, ~8× speed) | Live 3D Minecraft arenas | Custom 2D 4-chef kitchen |
| **Control Interface** | Code-as-action (TypeScript via `rs-sdk`) + local wiki markdown docs | Event-driven JSON obs → JS code calling 43 action skills + 27 read fns + private notes | High-level verb tools (`pickup`, `chop`, `deliver`, `place_counter`); engine handles pathfinding; private notes |
| **Time Semantics** | Continuous accelerated server; inference latency & planning time trade off against wall-clock | **True real-time** (2–15 min runs); world never pauses while model thinks | **Stepped sync windows**: pause every 60 ticks → 1 team message each → plan next 60 ticks → execute |
| **Agency** | Solo coding agent (future: multi-bot supply chains, agent-to-agent guide transfer) | Multi-agent (collab, economy, PvP) + skilled human baselines (e.g., SethBling) | 4 homogeneous agents, decentralized (no central leader) |
| **Scoring** | **Peak XP/15s window** (rewards tech progression & discovery over dumb grinding) | 5 weighted dimensions: Collab (30%), Economy (30%), Conflict (30%), Logic (5%), Creativity (5%) | **% of optimal play** with 95% confidence intervals |
| **Key Tradeoff / Lesson** | Rich emergent depth, but long runs & low N add variance; API grew via automated failure analysis | Exposes real speed-vs-intelligence tradeoff, but heavy infra & non-deterministic wall-clock jitter | Clean statistical signal & tight multi-agent coordination stress test, narrower domain scope |

### Core Design Principles to Steal

1. **High Fidelity = Mechanistic Depth, Not Photorealism**
   Worlds feel deep when subsystems are *physically or economically coupled* (space + inventory + power/heat/spoilage + shared scarce tools + partial observability + other agents) so early mistakes cascade minutes later.
2. **The Abstraction Sweet Spot**
   Eliminate raw motor tedium (no pixel-clicking or `WASD` spam), keep strategic freedom total. Engine handles pathfinding/low-level actuation; agents operate via **typed code-as-action** or **composable action primitives + private memory**.
3. **Deterministic Simulation + Optional "Compute-as-Time"**
   True real-time (Kradle) is awesome for exposing over-thinking, *but* API latency varies by provider load and breaks reproducibility. A deterministic tick engine lets us support:
   - *Stepped-window mode* (like Overcooked-Bench) for pure reasoning/coordination benchmarks with tight 95% CIs.
   - *Compute-budgeted real-time mode* where `ticks_elapsed = f(output_tokens, tool_calls)` (or true wall-clock mode) to measure speed-vs-intelligence **reproducibly**.
4. **Anti-Grind Scoring & Uncapped Headroom**
   Score *rate of progression, resilience under shocks, or % of optimal* rather than easily cheesed totals. Target a design where today's best models score ~20–50% so the benchmark stays informative for multiple model generations.
5. **First-Class Spectatorship & Replay**
   Every eval run emits a deterministic event trace (world ticks + agent observations + private scratchpads + messages + code/actions). A browser replay viewer makes failure modes immediately legible to researchers and fun for humans to watch and playtest.

---

## 2. Candidate World Concepts

### Concept 1: **Station Zero** — Coupled Systems Crisis & Mission Control
*Vibe: FTL × Barotrauma × Apollo 13*

A deeply simulated orbital outpost or deep-sea research station with coupled physical subsystems:
- **Subsystems**: Power grid (generators, breakers, batteries, load shedding), atmosphere (O₂/CO₂/pressure, doors, vents, leaks), thermal loop (coolant, fires, overheating reactors), comms/sensors (degradable telemetry, false readings), and physical crew movement + tools/parts inventory.
- **Agents**: 3–4 decentralized specialists (e.g., Engineer, Systems/Comms, Med/Ops, Commander) with local line-of-sight and room-level observability.
- **Why it tests frontier capabilities**:
  - **Root-cause diagnosis under partial observability**: A power drop in Bay 3 might be a short, a coolant leak overheating the bus, or a teammate tripping a breaker.
  - **Coupled second-order effects**: Venting a compartment extinguishes a fire, but drops pressure and blocks a repair route.
  - **Escalating disaster seeds (Tiers T0–T4)**: Deterministic fault-injection scenarios from routine maintenance to cascading multi-system crises.
- **Scoring**: Mission survival + objective completion + system integrity + resource efficiency across seeded disaster batteries (with 95% CIs).

---

### Concept 2: **Foundry** — Spatial Logistics, Grid & Tech-Tree Factory
*Vibe: Factorio × Mini Motorways × RuneBench*

A 2D/isometric industrial world where agents build, wire, and automate production chains under changing constraints:
- **Subsystems**: Spatial terrain with finite ore patches, belts/pipes/rails, power generation & grid capacity, multi-tier recipes & research unlocks, machine wear/bottlenecks, and dynamic external contracts (time-windowed orders with shifting prices/penalties).
- **Agents**: Solo programmatic agent (writing TS/Python blueprints & monitoring scripts, RuneBench-style) **or** 2–4 specialist agents sharing one physical map and power grid (shared bus coordination + spatial conflict).
- **Why it tests frontier capabilities**:
  - **Spatial reasoning + long-horizon layout**: Early spaghetti layouts physically choke late-game throughput.
  - **Exploration vs. exploitation**: Anti-grind scoring (peak composite contract throughput or rolling-window value rate) forces agents to upgrade tiers rather than looping tier-1 recipes.
  - **Shock adaptation**: Mid-run ore depletion, power surges, or urgent high-margin rush contracts.
- **Scoring**: Rolling peak throughput / fulfillment value + grid stability + capital efficiency.

---

### Concept 3: **Portside** — Emergent Micro-Economy, Commons & Institutions
*Vibe: Catan × Eve Online × KradleBench (fast, deterministic, headless)*

A persistent 2D frontier port/island with 4–12 agents sharing finite ecology, craft chains, transport, and a public threat:
- **Subsystems**: Renewable-but-depletable resources (timber, fisheries, soil fertility — tragedy of the commons!), spatial hauling & storage, spoilage, specialized crafting benches, a live orderbook + peer-to-peer contract/escrow system, and seasonal storms requiring shared infrastructure (e.g., repairing the seawall).
- **Agents**: Homogeneous swarms (cooperative GDP) **or** heterogeneous model tournaments (mixed frontier models competing and cooperating in the same economy!).
- **Why it tests frontier capabilities**:
  - Directly covers **Economy + Collaboration + Conflict** like KradleBench, but runs 100× faster with full determinism so you can run statistically valid multi-model Elo/TrueSkill ladders.
  - Emergent social dynamics: specialization, price discovery, contract enforcement vs. defection, coalition formation, and collective action problems.
- **Scoring**: Multi-axis — individual net worth (tournament Elo), collective survival/GDP (coop), inequality/collapse rate.

---

### Concept 4: **Vaultline** — Asymmetric Stealth, Reconnaissance & Tactical Ops
*Vibe: Invisible Inc. × Monaco × Red-Team vs Blue-Team*

A procedural multi-room facility with real-time/ticked security simulation:
- **Subsystems**: Line-of-sight vision cones, sound propagation through walls/doors, guard patrol state machines (unaware → suspicious → alerted), hackable electrical/camera/door networks (wired circuit graphs!), inventory/weight, and strict per-agent fog of war.
- **Agents**: 3–4 asymmetric roles (Hacker, Infiltrator, Lookout, Extractor) — or **adversarial Red vs. Blue** (Blue designs patrol/sensor placements and reacts live; Red scouts, maps the circuit graph, and executes).
- **Why it tests frontier capabilities**:
  - **Recon-then-plan**: Agents start with incomplete blueprints and must scout, share spatial mental models over comms, and synthesize a synchronized multi-agent execution plan.
  - **Graceful recovery**: When a guard spots a teammate, plans break and agents must improvise in seconds.
- **Scoring**: Loot/objective extracted, stealth bonus, time-to-extract, and Red-vs-Blue Elo.

---

### Concept 5: **Fieldcraft** — Scientific Discovery & Programmatic World Mastery
*Vibe: RuneBench × Outer Wilds × Alchemy Lab*

An open-ended sandbox whose underlying physical/chemical/ecological rules are *procedurally permuted per seed* (anti-memorization!) and documented only via a noisy/incomplete local wiki:
- **Subsystems**: Procedural ecosystem + crafting/reaction laws + spatial world + runnable agent scripts (bots/probes).
- **Why it tests frontier capabilities**:
  - **Anti-contamination by construction**: Models cannot rely on memorized RuneScape/Minecraft wikis — they must hypothesize, run experiments in-world, verify mechanics, and then optimize.
  - **Knowledge transfer track**: Agent A explores for N ticks and writes a markdown field guide; Agent B (fresh context) is evaluated using only Agent A's guide.

---

## 3. Proposed Architecture (Shared Across Any World)

```text
simulations/
├── engine/          # Deterministic headless tick simulation (TS/Rust -> WASM)
├── worlds/          # Concrete worlds (e.g., station-zero/, foundry/, portside/)
├── sdk/             # Typed agent control interfaces (code-as-action + tool-call modes)
├── harness/         # Model runners, sandboxing, time-models, parallel rollouts
├── evals/           # Seed suites, optimal baselines, 95% CI & Elo scoring
└── viewer/          # Live + replay browser canvas/WebGL inspector (shows private notes & chat!)
```

### Key Technical Choices to Decide Together

1. **Engine stack**:
   - **TypeScript (Bun/Node) or Rust → WASM**: Same deterministic engine runs headlessly at 1,000× speed for batch evals *and* directly in the browser for interactive replays & human playtesting.
   - **Python**: Fastest for ML/RL/Harbor integration, but needs a separate bridge/serializer for rich browser playback.
2. **Primary control paradigm**:
   - **Code-as-Action** (agents write & execute scripts against a typed SDK, like RuneBench/Kradle) — tests program synthesis & automation.
   - **Stepped Tool + Comms** (like Overcooked-Bench) — tests clean decentralized multi-agent coordination.
   - **Hybrid** (high-level primitives + optional macro/script authoring).
3. **Time model**:
   - Stepped sync windows (zero latency noise), compute-costed ticks (reproducible speed-vs-intelligence), or true wall-clock real-time.
4. **Target scope for v1**:
   - Pick **one** killer flagship world, nail its mechanistic depth + replay viewer + 10-seed eval suite, and extract the reusable harness from it rather than over-engineering a generic framework first.
