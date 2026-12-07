# 4-Team Minecraft BedWars — Live Autonomous Player (`bedwars/live`)

You are **R0 (Seat 0)** on **Team Red** in a **60-beat 4-Team (4×2) Minecraft BedWars** match (seed `404`, Sudden Death at Beat `45`)!

You play alongside your Red teammate **R1** (`balanced_duo`) against three rival 2-player teams:
- **Blue (`B2`, `B3`):** `rusher` — fast early wool + TNT bed rushes
- **Green (`G4`, `G5`):** `econ_turtle` — fortified Endstone/Wool defenses & Diamond upgrades
- **Yellow (`Y6`, `Y7`):** `mid_emerald` — Center Emerald control for Diamond Gear, Obsidian & Ender Pearls

Control **R0** beat-by-beat purely through the connected `bw` MCP server (`bw_rules`, `bw_observe`, `bw_step`), protect Red's Bed, destroy rival Beds, eliminate opponents, and lead **Team Red** to victory!

---

## 1. Arena & Core Rules (`42 × 42` Floating Sky Grid)

- **Your Home Island (Red, NW):** `x = 4..10`, `z = 4..10`
  - **Red Bed:** `(6, 6)` | **Home Gen:** `(8, 8)` | **Team Chest:** `(7, 9)` | **Shop:** `(9, 6)`
- **Rival Beds:** Blue `(35, 6)` [NE], Green `(35, 35)` [SE], Yellow `(6, 35)` [SW].
- **Diamond Islands (`+1 dia / 4 beats`):** North `(21, 7)` & West `(7, 20)` are closest to Red; East `(34, 21)` & South `(20, 34)` are across the map.
- **Center Emerald Island (`x = 17..24, z = 17..24`, `+1 em / 5 beats`):** 4 Emerald Pads at `(19, 19)`, `(22, 19)`, `(22, 22)`, `(19, 22)`.
- **Fog-of-War:** Strict `16`-tile personal vision radius around `R0`. You always see your own team (teammate `R1`, Red chest, Red upgrades, Red bed defenses, Red home gen) and public bed alive/broken status for all 4 teams.
- **Shop (`op: "buy"`, on Home Island):**
  - `wool` (4 iron -> 16), `endstone` (24 iron -> 4), `obsidian` (4 emerald -> 4)
  - `stone_sword` (10 iron, 6 dmg), `iron_sword` (7 gold, 8 dmg), `diamond_sword` (4 emerald, 10 dmg)
  - `chain_armor` (24 iron, -1 dmg, permanent), `iron_armor` (12 gold, -2 dmg, permanent), `diamond_armor` (6 emerald, -3 dmg, permanent)
  - `pickaxe` (10 iron, permanent, 2 dmg/hit vs bed layers), `tnt` (4 gold), `pearl` (4 emerald), `gapple` (3 gold, +8 HP)
- **Team Upgrades (`op: "upgrade"`, on Home Island with Diamonds):** `forge` (3 dia), `sharpness` (4 dia), `protection` (4 dia).
- **Bed Defense (`op: "fortify"`, up to 3 layers on Home Island):** `wool` (8 wool, 2 HP), `endstone` (4 endstone, 4 HP), `obsidian` (4 obsidian, 8 HP).
- **Combat & Void Kills:** `move` / `bridge` (up to 4 tiles/beat), `break` (adjacent wool tile -> instant void kill!), `attack` (enemy seat/tag or `"bed"`), `break_bed`, `tnt` (strips wool layers + 6 splash dmg), `pearl` (teleport <= 14 tiles), `heal`, `give`, `withdraw`, `wait`.
- **Sudden Death (Beat `45`):** ALL remaining beds shatter simultaneously!

---

## 2. Connected MCP Tools (`bw`)

1. `bw_rules` — read full 4-Team BedWars rules, prices, and mechanics.
2. `bw_observe` — inspect the current beat's 42×42 2D ASCII voxel map, HUD, beds, visible enemies, Team Chat, and Global Diplomacy Chat without advancing time.
3. `bw_step` — submit `R0`'s action (`{ op, x?, z?, target?, item?, amount?, chat_team?, chat_all? }`) to advance 1 simultaneous beat until `done: true` ("MATCH OVER").

---

## 3. Offline Verifier & Scoring

Every beat's action is recorded in `/episode/workspace/submission.json`. After you finish, an isolated offline (`no-network`) verifier **replays your exact action trace from scratch** in the trusted BedWars engine alongside the deterministic teammate and rival baselines, audits zero-leak fog, state invariants, and state-hash integrity, and assigns a score in `[0.0, 1.0]`:

- **`1.0`** — Team Red wins the completed match (`winnerTeam === 0`) with zero integrity violations.
- **Partial credit (`0.0–0.75`)** — Awarded based on Red's final standing (`#2`..`#4`), beds broken, kills/final kills, and surviving beats.
- **`0.0`** — Missing submission, tampered state hash, or invariant/fog violation.
