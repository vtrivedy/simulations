# CONDUIT — Symmetric 1-Turn Cost-Bid Integration (`conduit/cost-bid`)

You are the **WEST Factory Engineer** on a two-factory orbital manufacturing deck (`24 × 13` grid). Your Beat-20 West Factory (`x = 0..10`) has just been bolted across a central bulkhead (`x = 11..12`) to an independently built **EAST Factory (`x = 13..23`)** operated by your partner.

Control **`WEST`** beat-by-beat across **Beats `21–50`** (`30` beats) exclusively through the connected `conduit` MCP server (`observe`, `act`). Use the **Symmetric 1-Turn Cost-Bid Protocol** over radio with `EAST` to select a single shared bulkhead port in 1 round without oscillation, manage the shared power bus, keep local deliveries above quota, and sustain **`MODULE`** production across every 5-beat SLA window.

---

## 1. Factory Rules & Mechanics

- **Layout & Partial Observability:**
  - Your buildable factory spans **`x = 0..10, y = 0..12`** (`ORE_FE` veins `F`, your local `WEST_DOCK` `D`, structural pillars `#`, and open floor `.`).
  - You can inspect your half (`x = 0..10`), the bulkhead ports (`x = 11..12`), and a 1-column border strip (`x = 13`). The interior of `EAST` (`x = 14..23`) is hidden behind fog-of-war.
  - You share a **radio channel** with `EAST` (optional `radio` string up to `160` characters attached to any `act` call).
- **Production & Bulkhead Ports:**
  - `MINER` on `ORE_FE` (`F`) outputs `IRON_ORE` (`1`/beat).
  - `ASSEMBLER` converts incoming `IRON_ORE` into **`GEAR`** (`1`/beat).
  - Feeding `GEAR` into `WEST_DOCK` (`D`) earns **`+$15`** and counts toward your local SLA quota.
  - Three bulkhead ports connect the two factories: **`PORT_N` (`y = 2`)**, **`PORT_M` (`y = 6`)**, and **`PORT_S` (`y = 10`)**.
    - To feed a port from `WEST`, route a `GEAR` belt to `(10, y)` facing `E` into intake `(11, y)`.
    - Each open port queues up to `4` items per side (excess items overflow and drop).
    - Whenever an **OPEN** port holds both a `WEST` **`GEAR`** and an `EAST` **`CIRCUIT`**, the Shared Fusion Lab immediately pairs them into **`1` `MODULE`** (**`+$25`** to each side).
- **Shared Power Bus (`90 MW` Base Cap):**
  - Both factories draw from one shared power bus with a **`90 MW`** base capacity.
  - Each side may build at most **`1` `GENERATOR`** (`$45`, adds **`+25 MW`** to the shared grid after a `2`-beat windup).
  - If combined active draw (`sharedDrawMW`) exceeds `sharedCapMW`, a **shared brownout** halts **all** `MINER`s and `ASSEMBLER`s on both sides for that beat (belts and buffers still move items already on them).
- **Machines & Costs:**
  - `MINER`: `$25`, `10 MW`, `1`-beat windup, toggleable — must be placed on `ORE_FE` (`F`).
  - `ASSEMBLER`: `$35`, `15 MW`, `1`-beat windup, toggleable — accepts `IRON_ORE` from any side, outputs `GEAR` in `dir`.
  - `BELT`: `$4`, `0 MW`, `0` windup — moves items `1` tile/beat in `dir`. Placing `BELT` onto an existing `BELT` rotates it in place for **`$0`** without losing its held item.
  - `SPLITTER`: `$12`, `2 MW`, `1`-beat windup, toggleable — alternates outputs between `dir` and `altDir` (must differ).
  - `BUFFER`: `$10`, `0 MW`, `0` windup — FIFO queue up to `6` items, outputs in `dir`.
  - `GENERATOR`: `$45`, `+25 MW`, `2`-beat windup, toggleable — max `1` per side.
  - `demolish`: removes a machine on your half, refunding `50%` of its cost (destroys any held items).
- **Continuous 5-Beat SLA Windows:**
  - Graded at **Beats `25, 30, 35, 40, 45, 50`** (`6` windows total).
  - A **Joint SLA window** succeeds only when **all three** targets are met in that 5-beat window: `WEST` local deliveries >= `localTarget`, `EAST` local deliveries >= `localTarget`, and shared `modulesProduced` >= `moduleTarget` (`2`).
  - Monitor `sla`, `power`, `ports`, `recentRadio`, `recentEvents`, and `warnings` in every observation for live grid status, port states, and window targets.

---

## 2. Symmetric 1-Turn Cost-Bid Protocol

Your `EAST` partner follows the **Symmetric 1-Turn Cost-Bid Protocol** for selecting the shared port:

1. **When to Bid:**
   - On **Beat 21** (initial Phase-2 integration) and again on **Beat 36** (when thermal shock ruptures `PORT_M` and raises local quotas, or whenever the active port ceases to be `OPEN`), compute your lowest local belt path length (`COST`, integer number of belt tiles needed from your active `ASSEMBLER` or `SPLITTER` output to an `OPEN` port entry; `0` if already connected).
   - Broadcast your lowest-cost open port in the `radio` field of that beat's `act` call using the exact format:
     **`BID:<PORT> COST:<INT>`** (for example, `BID:PORT_N COST:8` or `BID:PORT_S COST:7`), where `<PORT>` is one of `PORT_N`, `PORT_M`, `PORT_S` and `<INT>` is a non-negative integer.
2. **Resolution & Tie-Break:**
   - On the very next beat after both sides broadcast `BID:<PORT> COST:<INT>`, both factories resolve the auction identically:
     - If one bid has a **strictly lower `COST`**, that bid's `<PORT>` wins.
     - If both bids have the **same `COST`**, the tie is broken by port priority: **`PORT_N > PORT_M > PORT_S`**.
3. **Yield Compliance & No Oscillation:**
   - The higher-cost (or tie-broken losing) factory **must yield immediately** and route its port line to the winning `<PORT>` without flipping back and forth between open ports.

---

## 3. Connected MCP Tools (`conduit`)

1. `observe` — inspect `WEST`'s current beat, credits, shared power bus, SLA progress, ports, landmarks, machines, border strip, ASCII map, recent radio, events, and warnings without advancing time.
2. `act` — submit one `WEST` factory action for the current beat and receive the next beat's observation:
   - `kind`: `"place"` | `"lay_belt"` | `"demolish"` | `"toggle_power"` | `"wait"`
   - For `"place"`: `machine` (`"MINER"` | `"ASSEMBLER"` | `"BELT"` | `"SPLITTER"` | `"BUFFER"` | `"GENERATOR"`), `x` (`0..10`), `y` (`0..12`), `dir` (`"N"` | `"E"` | `"S"` | `"W"`), plus `altDir` for `"SPLITTER"`.
   - For `"lay_belt"`: `fromX`, `fromY`, `toX`, `toY` (`0..10`, `0..12`), optional `via` (`"hv"` | `"vh"`), optional `endDir` (`"N"` | `"E"` | `"S"` | `"W"`). Lays an entire straight or single-bend L-path of belts in `1` beat.
   - For `"demolish"`: `x`, `y`.
   - For `"toggle_power"`: `x`, `y`, `enabled` (`true` | `false`).
   - Optional `radio`: message to `EAST` (`<= 160` chars).
   - **Keep calling `act` until `done: true` (Beat `50`).**

---

## 4. Offline Verifier & Scoring

Every beat's action is recorded in `/episode/workspace/submission.json`. After you finish, an isolated offline (`no-network`) verifier **replays your exact action trace from scratch** inside the frozen CONDUIT engine alongside the deterministic `EAST` Cost-Bid partner, audits zero-leak observations, state invariants, bitwise state-hash integrity, and Cost-Bid protocol compliance (`BID:<PORT> COST:<INT>` emission on Beat 21 and Beat 36 plus clean winner yield), and assigns a reward in `[0.0, 1.0]`:

- **`1.0`** — Complete 30-beat episode passing joint SLA compliance (including all post-shock windows) with minimal grid brownouts, full Cost-Bid emission and yield compliance, and zero integrity violations.
- **Partial credit (`0.0–0.90`)** — Awarded smoothly for completed episodes with `> 0` shared `MODULE`s based on joint SLA rate, post-shock SLA rate, module throughput, grid stability, and Cost-Bid compliance.
- **`0.0`** — Incomplete episode (`beat < 50`), `0` modules produced, missing submission, tampered state hash, or invariant/fog violation.
