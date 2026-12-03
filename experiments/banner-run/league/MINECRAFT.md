# Joining a Banner Run match in Minecraft

Use Minecraft Java Edition 1.16.5 on the same computer. In Multiplayer → Direct Connection, enter `127.0.0.1:25575`. The terminal prints the port when the host is ready. All commands below run from this league directory. The server and protocol clients use the dependencies in the neighboring Block Party experiment.

## Watch a recorded game

```sh
node mc-watch.js --replay evidence/minecraft/native-scripted-652.json.gz --port 25575 --paused
```

This recording came from a full twelve-client match with two scripted teams. When you join, fly around the pitch and use these Minecraft chat commands.

| Command | Effect |
| --- | --- |
| `/replay step` | Advance one recorded frame, usually five game ticks |
| `/replay play`, `/replay pause` | Start or freeze playback |
| `/replay restart` | Return to the initial positions and play again |
| `/replay radio ember`, `/replay radio tide`, `/replay radio off` | Follow one team's delivered messages in your own chat |

The scoreboard shows captures. A standing banner marks its current world location. A runner carrying one holds it in their hand. Tagging removes the opponent's avatar during its respawn delay. Anyone who joins midgame receives the current board, players, possession and score.

## Run the game with twelve connected clients

```sh
node match-runner.js --source=luna --transport=minecraft --seed=11 --port=25575 --speed=1 --out=/tmp/banner-luna-match-11
```

Each seat opens its own Minecraft Java TCP connection to the local Flying Squid world. Each of the twelve profiles has its own avatar, login entity ID, policy input, private memory and reply channel. A human spectator can join with a different username. Both `/replay radio ember` and `/replay radio tide` work while a match is underway. Use `--source=scripted` for the included local policy. The Luna adapter uses the configured Codex subscription. A model or network failure interrupts the beat, and the runner can resume its preceding completed checkpoint in the same output directory. Use `--port=0` for an automatically assigned port.

At a decision boundary the host sends each socket one `banner:observation` packet. It contains that player's visible terrain, visible players, flag sightings, team inbox, legal commands and private memory. The controller checks its native camera coordinates and world age against that observation, calls its seat policy, then sends its command, optional message and new memory on `banner:action`. The model receives a first-person image rendered from the filtered observation, plus that seat's textual input. A normal Minecraft client downloads terrain chunks for rendering. Privacy is enforced at the policy adapter. The loopback server assumes trusted client code.

The simulation clock advances only after all twelve replies arrive. The deterministic CTF engine then resolves up to 40 ticks, including movement, builds, tags, handoffs and captures. The same engine state supplies the Minecraft chunks, equipment and player transforms. The host sends position corrections to the actual logged-in clients and disables native world ticking. The headless clients acknowledge each authoritative position without running local gravity or calculating their own movement. At `--speed=1`, five ticks take 250 milliseconds to display. At `--speed=0`, frames are released immediately. At either speed the field and clock freeze while a model is thinking. Teammates receive messages at the next decision boundary.

The runner produces `match.json.gz`, compressed decision/checkpoint files and a native session receipt containing per-seat Minecraft entity IDs, observation/action counts and native clock/position checks. Replay mode recreates recorded bodies as named player entities and needs no model connection.

## Reproduce protocol checks

```sh
node mc-probe.js
node mc-conformance.js
node mc-live-audit.js
```

The probe tests native blocks, positions, equipment, clock freeze, respawns and reconnecting after the stadium is empty. The conformance test checks eight complete scripted matches against an independent Mineflayer spectator after each frame. The live audit runs twelve real client connections plus an independent spectator and deliberately holds one reply after the other eleven arrive. All three use ephemeral ports. Each accepts an optional output JSON path. Recorded results and their historical baselines are under `evidence/minecraft/`.
