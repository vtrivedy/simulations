# Banner Run v2 — Live 4v4 Team Commander (`banner-run/live`)

You are the live tactical commander for **Team Ember** in a **40-beat Pure 4v4 Capture-the-Flag** match on the symmetric **Broken River** (`broken_river`) map (seed `404`, halftime side-swap at beat `20`) against **Team Tide** (`flag_rusher`).

Command all 4 Ember units (`0`, `1`, `2`, `3`) simultaneously beat-by-beat purely through the connected `ctf` MCP tools, defeat Team Tide by capturing more flags, and finish all 40 beats.

---

## 1. Pure 4v4 Rules (`broken_river`)

- **Arena:** `48 × 24` tile grid (`x ∈ [0, 47]`, `z ∈ [0, 23]`), 180° symmetric.
  - **Pedestals:** Side 0 home at `(10, 11)`, Side 1 home at `(37, 12)`.
  - **Central River (`x = 22..25`):** Starts with **0 complete bridges**! Four 1-plank gaps wait to be repaired:
    - **North (`z = 4`):** gap at `(24, 4)`
    - **Center-N (`z = 11`):** gap at `(24, 11)`
    - **Center-S (`z = 12`):** gap at `(23, 12)`
    - **South (`z = 19`):** gap at `(23, 19)`
  - Every bridge plank can be built (`place`) or demolished (`demo`).
- **Uniform 4v4 Units:** `speed = 4`, `carrySpeed = 3`, `vision = 10` (`+2` on hills), `throwRange = 6`, `tagRange = 1`, `1 HP` (1 tag = KO + 1-beat respawn), starting `2` planks (regen `+1` / `5` beats, cap `4`), `2` demos (regen `+1` / `6` beats, cap `3`).
- **Universal Own-Half Tag Rule:** Any player can tag any enemy standing on **your own half** (`x < 24` when `side = 0`, `x ≥ 24` when `side = 1`).
- **Halftime Side-Swap at Beat `20`:** Your `side`, `home`, and `enemyHome` flip! Always check the returned observation's `side`, `home`, and `enemyHome`.
- **Simultaneous Turns:** All 8 players execute their orders simultaneously over each 1-second beat. Strict fog-of-war applies (`?` = unseen fog).

---

## 2. Connected MCP Tools (`ctf`)

1. `ctf_read_rules` — read full Pure 4v4 rules and verb details.
2. `ctf_list_baselines` — inspect opponent profiles.
3. `ctf_live_start` — start the locked 40-beat Pure 4v4 match (`{}`). Returns `matchId`, Beat 0 2D ASCII fog-of-war map, `units` (positions, planks, demos, curated legal `options`), `bridges`, `flags`, and `visibleEnemies`.
4. `ctf_live_observe` — re-read the current beat's 2D ASCII fog-of-war map and options (`{ matchId }`) without advancing time.
5. `ctf_live_step` — submit simultaneous orders for Ember units `"0"`..`"3"` (either by `{ type, x?, z?, target?, dir? }` or `{ optionIndex }` from each unit's `options` list, plus optional `planNote`) and advance 1 beat until `done: true`!

---

## 3. Offline Verifier & Scoring

Every beat's orders are logged into an action trace. When you finish, an isolated offline (`no-network`) verifier **replays your exact action trace from scratch** in the trusted engine, verifies state-hash integrity, invariants, and zero-leak compliance, and scores `[0.0, 1.0]`:

- **`1.0`** — Defeat Team Tide (`Ember score > Tide score`) across the completed 40-beat match with zero illegal commands.
- **Partial credit (`0.0–0.75`)** — Awarded on draws or losses based on flag captures, steals, bridge construction, and defensive tags.
- **`0.0`** — Missing submission, tampered trace hash, or invariant failure.
