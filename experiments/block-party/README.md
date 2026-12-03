# Block Party

Four teams of three build and race on the same Minecraft obstacle course. Each round, one player per team adds a piece. All twelve race east to the checkerboard. Every finisher earns one point for their team unless everyone finishes, which makes the round a draw. A fall ends that attempt. The course keeps its additions across three rounds, and each teammate gets one turn to build.

## Play

Use Node 22 or later. From this directory run:

```sh
npm ci
npm start
```

Open [the local game](http://127.0.0.1:4187). **Play as Ember 1** gives you a real Minecraft player through the browser. Pick a piece and click a gap on your first build. W runs toward the finish, A and D steer, S backs up, and Space jumps. The arrow keys and touch controls work too. **Watch match** runs all twelve house racers. **Match replay** opens a recorded match with a heat selector, playback controls, and a time scrubber.

The courses have three gaps. A winding green path connects the starting deck to the finish from the outset. A plank bridge spans three blocks lengthwise, a crosswalk spans three sideways, and an island covers a two-by-two square. Ice changes traction. A hurdle raises an existing path. A crumbling bridge disappears underfoot and returns for the next race. A rejected placement leaves your turn available. The board is open to free movement, including diagonal shortcuts.

### Play in Minecraft Java Edition

Run `npm start -- --guest` to reserve Ember 1. Join `127.0.0.1:25565` using a **Java Edition 1.16.5** client. Open the browser and choose **Watch match** to start once all twelve seats are ready. Build with a command such as `/piece bridge 4 5`. The server reports invalid placements in chat. Use `/teammsg message` for your team. Both servers listen on loopback. Set `MC_PORT` or `WEB_PORT` to change the ports.

The engine is Flying Squid. Each house racer has its own connected Mineflayer client. The browser issues controls to its seat and renders positions reported by the Minecraft server. The six pieces use vanilla blocks and server rules. The build-and-race format was inspired by *Ultimate Chicken Horse*. [Flying Squid](https://github.com/PrismarineJS/flying-squid) · [Mineflayer](https://github.com/PrismarineJS/mineflayer) · [Ultimate Chicken Horse](https://www.cleverendeavourgames.com/ultimate-chicken-horse)

## Enter an agent or a team

Set `POLICY_MODULE` to the path of an ES module exporting `createPolicy(seat)`. It is called separately for each seat. Returning `undefined` fills that seat with a house racer. An async `build(info, bot)` returns a piece and anchor. An async `race(info, bot)` returns one lane coordinate for each gap using the shared movement controller. The lanes are 1, 5, and 9. Policies receive the visible course, the score, and their own previous tournament outcome. An assigned demonstration arrives as the opponent’s recorded trajectory. Use `drive(info, bot)` for direct movement control in place of `race`, and `onTeamMessage(info, bot)` for teammate messages.

```js
export function createPolicy(seat) {
  if (seat.name !== 'Ember1') return
  return {
    build() { return { piece: 'bridge', x: 4, z: 5 } },
    race() { return [5, 9, 1] }
  }
}
```

To enter separate agent processes, run `npm start -- --seats=Ember1,Ember2,Ember3` and call `connectRacer({username, policy})` from [the SDK](sdk.js) once per reserved username. Start the match in the browser after all clients spawn. Shared team memory and communication are choices for the policy author. The local game assumes trusted clients.

A working [Ollama policy](examples/ollama.js) gives one seat to a local language model. Start Ollama, then run:

```sh
ollama pull qwen2.5:0.5b
POLICY_MODULE=./examples/ollama.js node server.js
```

The model reads gaps and flooring, chooses a legal building option, and selects its own route each round. Mineflayer executes the jumps. Use **Watch match** to see the model control Ember 1. Set `MODEL_SEAT` to choose a different seat, `OLLAMA_MODEL` for another model, or `MODEL_TRACE` to write the prompts, choices, and latencies to a JSONL file. The default browser game only runs the lightweight scripted racers.

## Watch twelve Luna agents play

The [standalone replay](examples/luna-replay.html) opens offline, or at [/luna](http://127.0.0.1:4187/luna) with the game running. The angled Minecraft view plays the planning exchange first. A dashed square marks a coordinate named in chat. Confirmed placements then appear in the world, followed by route choices and the recorded race. Use **Previous**, **Next**, or a chapter to inspect a decision. Switch to Tide in the same round to see the same bridge from another team's radio. Each seat had two opportunities to speak privately before any building. Every racer chose its own three lanes after all four builders had acted. The shared Mineflayer controller executed jumps and steering.

The [decision journal](examples/luna-decisions.jsonl) contains each seat's structured GPT-6-Luna answers, token counts, and the message IDs in its input. The [Minecraft recording](examples/luna-match.json.gz) contains accepted placements, channel deliveries, positions, and finish times. Rebuild and validate the included replay with this command.

```sh
node export-luna.js examples/luna-match.json.gz examples/luna-decisions.jsonl examples/luna-replay.html examples/luna-notes.json
```

To run another match, sign the local Codex CLI into your ChatGPT subscription, use Node 22.18 or later, and run this from the Block Party directory. Each run gets a fresh journal and replay. Open the loopback web address printed at startup to follow a team’s radio during an all-agent match.

```sh
mkdir -p ../../runs/block-party
match_dir=$(mktemp -d "$PWD/../../runs/block-party/luna-XXXXXX")
env -u OPENAI_API_KEY -u CODEX_API_KEY POLICY_MODULE=./examples/luna.js \
  MODEL_TRACE="$match_dir/decisions.jsonl" REPLAY_PATH="$match_dir/replay.json" \
  MC_PORT=0 WEB_PORT=0 node server.js --deliberate --auto
node export-luna.js "$match_dir/replay.json" "$match_dir/decisions.jsonl" "$match_dir/replay.html"
```

## Run the ghost experiment

```sh
npm test
npm run playtest
```

The playtest launches twelve Minecraft connections, plays three scored rounds, then freezes the final course for two unscored heats. Each team has an eligible successful **opponent** as its demonstrator. Two teams receive a trace before the first heat while two wait the same amount of time. The groups swap conditions for the second heat. The house controller takes the lanes in the demonstrated trace when it gets one. These scripted trials check that the intervention reaches the intended players and changes behavior. A model learning a new strategy would require a separate comparison.

The runner checks player count, real motion, placement ownership, complete outcomes, scoring, identical course hashes and counterbalanced exposure. If the last round has insufficient successful opponents for a full paired comparison, the match ends and the playtest reports the missing heats. It saves the replay to `runs/block-party/playtest.json` at the repository root. Each heat includes its blocks, trajectories sampled about ten times per second, route crossings, finish times, falls, timeouts and awarded points. `SEED` changes the side of the winding path and the order of exposure. Physics uses a real-time clock, so repeated runs can differ.

Choose **Watch Qwen** in the browser to follow the model’s seat. The browser also serves a [bundled twelve-client match](examples/match.json.gz) before you record one yourself. The [model decision trace](examples/model-decisions.jsonl) and [model match](examples/model-match.json.gz) are from a separate game with one Qwen2.5 0.5B seat and eleven house racers.
