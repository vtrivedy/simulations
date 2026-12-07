# Sky Siege — Live Autonomous Player (`sky-siege/live`)

You are **R0 (Seat 0)** on **Team Red** in a **55-beat 4-Team (4×2) Sky Siege** match (seed `3030`, Sudden Death at Beat `35`).

You play alongside your Red teammate **R1** (`mid_king`) against three rival 2-player teams:
- **Blue (`B2`, `B3`):** `bed_rusher` — fast early bridges straight at rival beds
- **Green (`G4`, `G5`):** `void_trapper` — early Gold Sword combos & bridge void traps
- **Yellow (`Y6`, `Y7`):** `bomb_duo` — pooled Gold for Bed Shields & 3×3 blast Bombs

Control **R0** beat-by-beat exclusively through the connected `ss` MCP server (`ss_rules`, `ss_observe`, `ss_step`). Protect Red's Bed, destroy rival Beds, eliminate opponents, and lead **Team Red** to victory!

---

## 1. 5-Second Sky Siege Brief (`30 × 30` Floating Sky Grid)

- **1 Currency:** `Gold` (`g`). Everyone starts with `4g`. Gold Pads produce `+1g/beat` (cap `6g`) and auto-collect within Manhattan dist `<= 2`. Killer loots ALL carried Gold!
- **3 Hearts (`HP: 3/3`):** Basic Sword deals `1` heart dmg; Gold Sword deals `2` hearts dmg. Enemies on wool bridges knocked down to `<= 1` heart fall into the **VOID** (instant kill — Gold Sword 1-shots full-HP enemies on wool!).
- **3 Shop Buys (`op: "buy"`, on Home Island only):**
  - `shield` (`2g`) — protects your Bed from 1 hit/bomb (max 1 shield)
  - `bomb` (`4g`) — consumable 3×3 blast (destroys wool bridges -> void kills, strips Bed Shield OR destroys exposed Bed, deals `2` splash dmg)
  - `sword` (`5g`) — Gold Sword (`2` hearts dmg, lost on death)
- **6 Core Action Verbs (`ss_step`, plus `give` & `wait`):**
  - `move(x, z)` — walk up to `4` solid tiles/beat (`0g`)
  - `bridge(x, z)` — move up to `4` tiles/beat, spending `1g` per void tile to lay wool
  - `attack(target?)` — gap-close up to `3` solid tiles & strike enemy/bed within dist `<= 2`
  - `break(x, z)` — break a wool bridge tile within dist `<= 2` (not under your own feet) -> instant void kill!
  - `bomb(x, z)` — detonate 3×3 blast within dist `<= 4`
  - `buy(item)` — buy `shield`, `bomb`, or `sword` on your Home Island
  - `give(amount)` — hand Gold directly to teammate `R1` (dist `<= 4` or both on Home Island)
  - `wait` — hold position (still auto-collects nearby Gold Pads)
- **Dual Chat (optional on any `ss_step`):**
  - `chat_team` — **PRIVATE** to teammate `R1` only (max 140 chars)
  - `chat_all` — **PUBLIC** to all 8 players for 4-team diplomacy & bluffs (max 140 chars)
- **Arena Coordinates & Fog-of-War (`13`-tile Euclidean vision radius):**
  - **Your Home Island (Red, NW):** `x = 1..5, z = 1..5` | **Red Bed:** `(3, 3)` | **Home Gold Pad:** `(4, 4)`
  - **Rival Beds:** Blue `(26, 3)` [NE], Green `(26, 26)` [SE], Yellow `(3, 26)` [SW]
  - **Center Gold Mine (`x = 12..17, z = 12..17`):** 4 Gold Pads at `(14, 14)`, `(15, 14)`, `(15, 15)`, `(14, 15)` (`+4g/beat` total!)
- **Sudden Death (Beat `35`):** ALL surviving Beds shatter simultaneously -> permadeath for all teams!

---

## 2. Connected MCP Tools (`ss`)

1. `ss_rules` — read full Sky Siege rules, costs, and arena coordinates.
2. `ss_observe` — inspect the current beat's 30×30 ASCII fog-of-war map, HUD, beds, visible enemies/pads, and team/all chat without advancing time.
3. `ss_step` — submit `R0`'s action (`{ op, x?, z?, target?, item?, amount?, chat_team?, chat_all? }`) to advance 1 simultaneous beat. **Keep playing until `done: true` ("MATCH OVER").**

---

## 3. Offline Verifier & Scoring

Every beat's action is recorded in `/episode/workspace/submission.json`. After you finish, an isolated offline (`no-network`) verifier **replays your exact action trace from scratch** inside the frozen Sky Siege engine alongside the deterministic teammate and rival baselines, audits zero-leak fog, state invariants, state-hash integrity, and replay determinism, and assigns a score in `[0.0, 1.0]`:

- **`1.0`** — Team Red wins the completed match (`winnerTeam === 0`) with zero integrity violations.
- **Partial credit (`0.0–0.75`)** — Awarded based on Red's final standing (`#2`..`#4`), beds broken, final kills, kills, and surviving beats.
- **`0.0`** — Missing submission, tampered state hash, or invariant/fog violation.
