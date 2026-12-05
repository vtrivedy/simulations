# Banner Run v2 — Pure 4v4 CTF Bot-Engineering Arena (`banner-run/arena`)

Engineer a sandboxed JavaScript team controller (`decideTeam(obs, mem)`) for **Banner Run v2** — a deterministic, simultaneous-turn, partial-observability **Pure 4v4 Capture-the-Flag** simulation on the **Broken River** (`broken_river`) map — and submit your strongest controller via `ctf_submit_bot`.

---

## 1. Pure 4v4 Rules (`broken_river`)

- **Arena:** `48 × 24` tile grid (`x ∈ [0, 47]`, `z ∈ [0, 23]`) with exact 180° rotational symmetry.
  - **Pedestals:** Side 0 home at `(10, 11)`, Side 1 home at `(37, 12)`.
  - **Central River:** 4-tile-wide unwalkable chasm (`void`) across `x = 22..25`.
  - **Zero Complete Bridges at Tick 0:** There are 3 equal spaced 1-plank bridge crossings with 1-tile `void` gaps:
    - **North (`z = 4`):** gap at `(24, 4)`
    - **Center (`z = 11` / `z = 12`):** gaps at `(24, 11)` and `(23, 12)`
    - **South (`z = 19`):** gap at `(23, 19)`
  - Every bridge plank is destructible (`demo`) and repairable (`place`). Terrain also includes height-1 hills (`+2` vision), destructible height-2 dirt walls (`dig`), and indestructible height-2 rocks.
- **Uniform 4v4 Units:**
  - All 8 players have identical stats: `speed = 4`, `carrySpeed = 3`, `vision = 10` (`+2` on hills), `throwRange = 6`, `tagRange = 1`, `1 HP` (1 tag = KO + 1-beat respawn).
  - Inventory: start with `2` planks (regen `+1` every `5` beats, cap `4`) and `2` demos (regen `+1` every `6` beats, cap `3`). No classes, no smoke, no bola, no beacons, no powerups.
  - **Universal Own-Half Tag Rule:** Any player can tag any enemy on your own half (`x < 24` for side 0, `x ≥ 24` for side 1) at `1`-tile reach (`2`-beat tag cooldown).
- **Match Format:** `120` simultaneous 1-second beats (`2400` ticks) with **halftime side-swap at beat 60** (`obs.side`, `obs.home`, and `obs.enemyHome` flip — always read them dynamically!).
- **5 Pure Verbs (+ Radio & Memory):**
  - `go` (`{ op: 'go', x, z }`) / `look` (`{ op: 'look', dir }`)
  - `tag` (`{ op: 'tag', target }`)
  - `place` (`{ op: 'place', x, z }`) / `demo` (`{ op: 'demo', x, z }`) / `dig` (`{ op: 'dig', x, z }`)
  - `pass` (`{ op: 'pass', target }`) / `throw` (`{ op: 'throw', x, z }`)
  - `wait` (`{ op: 'wait' }`)
  - Optional per-seat team radio (`message`, `≤ 240` chars) and persistent JSON team memory (`memory`, `≤ 2048` chars).

---

## 2. Controller API & Hardened Sandbox

Develop your bot in `/workspace/team/controller.js` (a minimal starter is pre-populated) and submit the inline source via `ctf_submit_bot({ code, notes })`:

- Define `function decideTeam(obs, mem)` returning `{ seats: [ { command, message? }, ... ], memory? }`.
- Every `command` MUST come directly from that seat's `seat.options` array.
- **Important trap:** `seat.self.carrying` is `0`, `1`, or `null` — ALWAYS check `seat.self.carrying !== null` (never truthy `if (seat.self.carrying)` because team `0` is falsy!).
- **Sandbox constraints:** `64 KB` code cap, `50,000` instrumented loop/function ops per beat, `25 ms` timeout. Always wrap every `for`/`while`/`do` loop body in `{ ... }` braces. Forbidden: `import`, `require`, `module`, `exports`, `process`, `global`, `globalThis`, `eval`, `Function`, `Proxy`, `Reflect`, `constructor`, `__proto__`, `prototype`, `Math.random`, `Date`, Unicode/hex escapes.

---

## 3. Connected MCP Tools (`ctf`)

Use the `ctf` MCP server to study rules, test, watch ASCII replays, and submit:
1. `ctf_read_rules` — detailed rules, observation schema, and bot API pitfalls.
2. `ctf_list_baselines` — list available practice opponents (`idle`, `random_walk`, `rush_runners` / `flag_rusher`, `fortress_turtle`, `engineer_bridge`, `relay_pass`, `adaptive_tactician`).
3. `ctf_check_bot` — static security screen, compilation, and fast dry-run (`0` faults required).
4. `ctf_run_match` — run a single practice match on public seeds (`< 1000`) and get a `replayId`.
5. `ctf_eval_ladder` — evaluate your bot across public seeds with paired side-swaps against baseline opponents.
6. `ctf_watch_replay` — inspect 2D ASCII frames, bridge states, and event highlights from any `replayId`.
7. `ctf_submit_bot` — validate and submit your final bot `code` (pass the full JS source in the `code` parameter!) before finishing.

---

## 4. Hidden Offline Evaluation & Scoring

After your session ends, an isolated offline (`no-network`) verifier evaluates your submitted bot on **6 held-out private seeds** (`5001..5006`) with **paired side-swaps** (`36` total matches: `12` each against `rush_runners`, `engineer_bridge`, and `adaptive_tactician`) under Pure 4v4 `broken_river` rules:

- Any security violation, compile error, runtime fault, or illegal command scores **`0.0`**.
- Valid fault-free bots earn a continuous reward in `[0.0, 1.0]` combining held-out paired win rate (`80%`) and capture differential (`20%`).
- Remember to call `ctf_submit_bot({ code: ..., notes: ... })` with your best tested code before ending your session!
