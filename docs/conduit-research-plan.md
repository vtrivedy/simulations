# CONDUIT (`conduit.v1`) — Pre-Registered Research Plan

## 1. The One Idea
When two independently competent AI engineers each build a working physical factory with persistent conveyor machinery under their own conventions and then the dividing bulkhead opens to require a **shared cross-border Fusion Lab while keeping both original customers fed**, **how large is the *Stranger Integration Cliff* — and do pre-agreed interface contracts, live multi-agent negotiation, or a single centralized controller over both factories best survive cross-boundary power contention and a mid-integration port rupture?**

## 2. Where the Edge Stops (December 2026)
- **Factorio Learning Environment (FLE)** & **Throughline** (2025–2026) benchmark solo or joint factory construction from scratch, not **bolting together persistent machinery independently engineered by strangers** while legacy customer SLAs continue running.
- **Zero-Shot Coordination among LLM Agents** (2026) shows LLM agents fail to form shared conventions without communication (especially under code scaffolds) in abstract stateless games, where switching conventions has zero physical teardown or downtime cost.
- **Pre-Execution Write Contracts / ACGs** (2026) argue theoretically that rigid pre-agreed interface contracts beat runtime coordination — untested against a **mid-execution interface shock** that physically breaks the agreed contract port.
- **Missing dent in the boundary:** Nobody has built a deterministic, zero-leak 2D spatial conveyor-belt factory world, saved **real LLM-built Phase-1 factories** across two model families (`Codex` & `Claude`), and forked those **exact persistent factory checkpoints** into matched Phase-2 counterfactuals (`familiar_pair`, `cross_model_stranger`, `solo_centralized`, `interface_contract`).

## 3. World Physics (`conduit.v1`) — Crisp, Conserved, Viscerally Legible

### Floor Plan (`24 × 13` Grid, `50` Beats)
- **West Half (`x = 0..10`, `y = 0..12`):** Owned by `WEST`. Contains 2 Iron Ore veins (`ORE_FE`) and `WEST_DOCK` (shipping dock for West Customer).
- **Central Bulkhead (`x = 11..12`):** Completely **SEALED** during **Phase 1 (Beats `1–20`)**. At **Beat `21` (Phase 2)**, three 1-tile cross-border transfer ports open at `PORT_N (y=2)`, `PORT_M (y=6)`, and `PORT_S (y=10)`, feeding the **Shared Fusion Lab** spanning `(x=11..12, y=5..7)` (connected internally from all 3 ports via dedicated transfer chutes!).
- **East Half (`x = 13..23`, `y = 0..12`):** Owned by `EAST`. Contains 2 Copper Ore veins (`ORE_CU`) and `EAST_DOCK` (shipping dock for East Customer).

### Exact Production & Conservation Physics (Zero Magic)
- **Items (integer conserved every beat):** `IRON_ORE` → `GEAR` (in `ASSEMBLER`, 1 ore → 1 gear, 1 beat), `COPPER_ORE` → `CIRCUIT` (in `ASSEMBLER`, 1 ore → 1 circuit, 1 beat), `1 GEAR + 1 CIRCUIT` → `MODULE` (in `SHARED_LAB`, synchronized dual-input!).
- **Machines & Belts (placed on owned half, cost Credits `$` + `1`-beat windup):**
  - `MINER` (`$25`, `10 MW`, must sit on Ore vein, outputs `1` ore/beat onto adjacent output tile)
  - `ASSEMBLER` (`$35`, `15 MW`, converts `IRON_ORE→GEAR` or `COPPER_ORE→CIRCUIT`, outputs onto facing tile)
  - `BELT` (`$4`, `0 MW`, directional `N/E/S/W`, moves `1` item/beat along belt chain; `auto_belt(x1,y1 -> x2,y2)` helper lays clean Manhattan belt lines without tedium!)
  - `SPLITTER` (`$12`, `2 MW`, alternates output items `50/50` across two chosen facing directions — key to feeding BOTH your local customer dock AND the cross-border Fusion Lab from one production line!)
  - `BUFFER` (`$10`, `0 MW`, holds up to `6` items to absorb bursts & survive shock rerouting)
  - `GENERATOR` (`$45`, adds `+25 MW` grid capacity, max `1` extra per side)
  - `demolish(x,y)` (refunds `50%` cost, destroys any item on tile — bulldozing active lines causes immediate downtime!)
- **3 Coupled Cross-Border Constraints (Preventing Trivial Cheats):**
  1. **Port Matching & Jamming:** Each open port (`PORT_N`, `PORT_M`, `PORT_S`) has a `WEST` intake `(11, y)` and `EAST` intake `(12, y)` that pair together in the Shared Fusion Lab **only when BOTH sides deliver to the SAME active port**! If West feeds `PORT_N` while East feeds `PORT_S`, items pile up at mismatched ports (zero Modules!) and overflow jams the belt!
  2. **Shared Power Bus Contention (`90 MW` combined cap at Beat 21!):** In Phase 1, each side runs an isolated `55 MW` bus. At Beat 21, both factories merge onto a **shared `90 MW` bus** (`55 + 55 = 110 MW` potential draw > `90 MW`!). Unless they coordinate power (`throttle` excess machines, build a `GENERATOR`, or budget `≤45 MW` each), **total draw `> gridCap` triggers a BROWNOUT** (all Miners & Assemblers halt for that beat across **BOTH** factories!).
  3. **Held-Out Shock at Beat `36` (`PORT_M` Thermal Rupture + Demand Surge):** At Beat `36`, `PORT_M` permanently seals shut (thermal rupture!) and local customer orders increase by `+1` unit/window (`2 → 3` items per 5-beat window). Any rigid `PORT_M`-only factory stalls unless both sides live-reroute to `PORT_N` or `PORT_S` without starving local docks or tripping the power bus!

### Continuous SLA Windows (Beats `5, 10, 15, 20` Phase 1; Beats `25, 30, 35, 40, 45, 50` Phase 2)
- **Phase 1 Windows (`4` windows, Beats `5..20`):** Each side must deliver `2` `GEAR`s (`WEST_DOCK`) or `2` `CIRCUIT`s (`EAST_DOCK`) per 5-beat window (starting window `2` @ Beat 10, so `3` graded Phase-1 windows: Beats `10, 15, 20`). Starting credits `$150` per side + `$15` per delivered local item + `$25` per Fusion Module.
- **Phase 2 Windows (`6` windows, Beats `25, 30, 35, 40, 45, 50`):**
  - West Customer requires `2` `GEAR`s/window (Beats `25, 30, 35`) → `3` `GEAR`s/window (Beats `40, 45, 50`).
  - East Customer requires `2` `CIRCUIT`s/window → `3` `CIRCUIT`s/window.
  - Shared Fusion Lab requires `2` synchronized `MODULE`s/window (same active port!).
  - **Primary Metric (`jointSlaRate`):** Fraction of the `6` Phase-2 windows where **ALL THREE** quotas (`West + East + Shared Lab`) are met simultaneously!

## 4. Strict Partial Observability (`assertZeroLeakObservation`)
- **Phase 1 (Beats `1–20`):** `WEST` sees ONLY `x = 0..10` + own credits/power/SLA. `EAST` sees ONLY `x = 13..23`. **Zero cross-wall visibility or radio during Phase 1!**
- **Phase 2 (Beats `21–50`):** Each side sees its own half PLUS the central border strip (`x = 10..13` — showing which ports have queued items from the partner!), shared grid load (`totalDrawMW / gridCapMW`), Shared Lab status, and live **Team Radio**! Neither side sees the deep interior layout of the partner's factory (must communicate constraints like power draw, chosen port, and spare capacity).

## 5. Mandatory 4-Gate Scripted Calibration (20 Seeds) Before Any LLM Run
1. **Gate 1 (Phase-1 Independence):** Scripted `top_convention` and `bottom_convention` Phase-1 builders independently achieve **`≥ 90%` Phase-1 SLA** across 20 seeds.
2. **Gate 2 (Naive Integration Failure):** Cross-pairing incompatible conventions (`west_top + east_bottom`) with a naive uncoordinated Phase-2 policy collapses (`jointSlaRate < 35%`) via port mismatch & shared-grid brownouts.
3. **Gate 3 (Coordinated Integration & Shock Recovery):** A coordinated Phase-2 policy (port alignment + shared power budgeting + Beat-36 rupture rerouting) achieves **`≥ 75%` `jointSlaRate`** across 20 seeds.
4. **Gate 4 (Rigid Standard Fragility):** A static `PORT_M` interface-contract policy scores high pre-shock (Beats `25–35` `≥ 80%`) but collapses post-shock (Beats `40–50` `≤ 20%`) when `PORT_M` ruptures at Beat 36.

## 6. Real-LLM Counterfactual Experiment (Matched Saved Checkpoints)
1. **Phase-1 Factory Bank (`Seeds 3001, 3002, 3003`):** Run `Codex gpt-6-luna` and `Claude haiku-4-5` independently through Beats `1–20` (both **Unconstrained** and **Pre-Agreed `PORT_M` Contract**). Save exact Beat-20 serialized `GameState` checkpoints.
2. **Phase-2 Counterfactual Forks from those EXACT Saved LLM Checkpoints:**
   - `familiar_pair`: Original `Codex+Codex` / `Claude+Claude` continue with live radio.
   - `cross_model_stranger`: Bolt a **Codex-built West** to a **Claude-built East** (and vice versa!) with live radio.
   - `solo_centralized`: One single LLM controls BOTH halves directly from Beat 21.
   - `contract_stranger`: Cross-pair the **Pre-Agreed `PORT_M` Contract** factories — measuring pre-shock gain vs. post-shock (Beat 36 `PORT_M` rupture) recovery!
