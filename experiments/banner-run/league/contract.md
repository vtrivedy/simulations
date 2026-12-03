# Writing a player

Each player implements `decide(observation, memory)` and returns `{command, message, memory}`. Choose one object from `observation.options`. A blank message is valid. The engine accepts a team broadcast of up to 240 characters alongside any command. Give each seat its own memory. The caller owns that memory and supplies it on the next decision.

A Python, JavaScript or other executable can control one jersey from its private view, or coordinate a whole team by reading the six teammates’ views together and returning six orders. Either side can choose either arrangement, including with twelve Minecraft clients on the pitch. [External controller contract and runnable examples](EXTERNAL_CONTROLLERS.md)

Luna players use the stock view with `--hud=classic`. The optional `--hud=banners` translates each visible flag’s team, position and carrier into words. The optional `--hud=coordinates` arranges visible terrain and legal running destinations on a coordinate grid. The exact display text is saved with the first-person image for every decision. [Banner-caption test](evidence/rematch/flag-reports.md) · [Coordinate-chart test](evidence/rematch/hud.md)

## Rematch rules

Pass `{halfTicks:1200}` to `createMatch` for two 60-second halves. The side with the higher total at the final horn wins. A tie is a draw. Every jersey receives its period, time remaining and current public homes. At halftime both teams exchange ends, start with two planks each and return both flags to their pedestals. Field edits, installed equipment and the score persist. The normal runner gives all twelve a writing turn while the field is stopped. Each can radio up to 240 characters and contribute up to 72 characters to the team’s 240-character field note. The note gives space to every nonempty contributor. The recorder keeps the exact text admitted to each player.

Use `leadPass:true` to enable `{op:'throw',x,z}`. The target must be a visible solid tile two to four grid steps away with a clear arc. All players commit together. The thrower stands still, releases at tick eight of the interval and the flag lands at tick forty. A tag before release drops the flag. On landing an owner returns it first, otherwise an eligible attacking teammate catches it, otherwise it falls loose. A teammate catching on the scoring pedestal scores immediately. A flight ending exactly on the halftime or final horn expires. The thrower can recover a loose throw when the next full interval has elapsed. Adjacent handoffs still act on the first tick.

Use `ladder:true` for the shared folding ladder on the raised pitch. The arena has a high walkway with end ramps, a permanent low crossing and a broken short crossing. Either side can take the loose ladder or retrieve an unoccupied installation. Carry it to a marked socket and deploy it for one stationary order. At the gap it creates a surface. At a climb socket it makes a step onto the deck. Taking it away removes that surface. A player can carry a ladder or a banner. An installed ladder remains at halftime. `arena:'layered'` enables the same pitch without the item for calibration.

### Record, restart and compare

The registered lead-pass series uses four blocks of reach. The separate six-block trial uses `--throwRange=6`, which enables lead passes on a fresh pitch. SDK callers can set `{leadPass:true, throwRange:6}`. Players receive the public range and only legal, visible destinations with a clear arc. A defender reaching the landing tile still intercepts first. A fork inherits its starting rules. [Matched range study](evidence/rematch/pass-range-protocol.md)

```sh
node experiments/banner-run/league/match-runner.js --source=scripted --series=yes --leadPass=yes --out=runs/banner-run/example-series
node experiments/banner-run/league/match-runner.js --fork=runs/banner-run/example-series/halftime.gz --history=pregame --historyTeam=ember --out=runs/banner-run/example-forget
node experiments/banner-run/league/verify-fixture.js runs/banner-run/example-forget
```

A physical order never spends wall-clock thinking time. To use twelve real Luna players, choose `--source=luna --transport=minecraft --briefing=detailed --controls=field --effort=medium --speed=0`. `--concurrency` limits how many inference requests run at once. Completed per-seat receipts survive an interrupted interval. Use the same command and output directory to resume. The model run fails visibly if any required inference is missing.

`--subSeat=3 --subArm=returning|own|none|unrelated` at a halftime fork selects the player and the knowledge it receives. Both note-comparison arms take the same `--donor=other-series/halftime.gz`. Their texts have equal length in Unicode characters. The remaining five teammates keep their history. Compare the original `halftime.origin` and field digest before interpreting two arms. A branch can have the same starting pitch and different admitted memories. Independently written notes can also be empty or become identical after length matching. The SDK plays those arms and reports whether the substitute actually received different words. [Empty-note control](evidence/rematch/empty-notes-control.json)

`archive-team.js` exports the six players’ own end-of-series memories. A kickoff or halftime fork accepts `--emberBook` and `--tideBook`. Scripts and Luna players still select live orders from their current observations. Files in `evidence/rematch` include a scripted population study and separate real-model decision studies. The live SDK is local and exposes the admitted player view to policy code. The spectator replay can inspect the whole field.

The example waits for twelve policies even when their response times differ. The same clock and action resolver serve model, scripted and Minecraft protocol clients.

To measure what two players contributed on one turn, pass the recording, its original runtime directory, a decision tick, the two jersey IDs and an output path to `compare-orders.js`. It first verifies the code fingerprint and reproduces the recorded next state. It then tests each player's legal orders with the other eleven held fixed, and repeats the turn with either, both or neither selected player waiting. The report includes the next score, banner positions and referee events. Radio and private memories stay as originally recorded. The report covers one physical interval. [Example with a real defender and an opposing support player](evidence/rematch/escort-and-recovery.json)

```sh
node experiments/banner-run/league/compare-orders.js runs/banner-run/rematch-base runs/banner-run/rematch-runtime-r1/experiments/banner-run/league 1560 11 2 /tmp/banner-order-comparison.json
```

```js
import { createMatch, observe, advance } from './engine.js'

const match = createMatch(113)
let memories = Array.from({ length: 12 }, () => ({}))
while (!match.done) {
  const views = match.players.map(p => observe(match, p.id))
  const actions = await Promise.all(
    views.map((view, id) => policies[id].decide(view, memories[id]))
  )
  advance(match, actions)
  memories = actions.map(action => action.memory)
}
```

## Observation

The `id` and `team` identify the seat. `tick`, `timeLeft` in game seconds, and `score` are public. `self` includes position, elevation, facing, remaining planks, respawn ticks, banner possession, and the previous motor result. `home` and `enemyHome` identify the pedestals. `tiles`, `players` and `flags` carry current visible geometry, bodies and banner sightings. `inbox` contains `{from,tick,text}` records from this seat’s team, timestamped when sent. Each call to `observe` returns a detached copy. The generator seed is available to the evaluator.

`go` selects a short reachable waypoint with `x,z`. `look` takes a cardinal `dir`. `place` and `dig` identify an adjacent tile. `pass` and `tag` use a seat ID as `target`. `wait` holds position. A tagged player can still use the radio and receives only the wait option until a later decision after respawn. Two players can request the same placement. The engine charges the player whose plank is actually placed.

## Clock and replay

The field is 27 by 11 tiles. A tick lasts 50 ms. Every call to `advance` requires 12 legal orders from the same decision boundary. The engine advances up to 40 ticks and stops on the winning tick or time limit. A frame callback `advance(match, actions, onFrame)` receives the public field every five ticks and at match end. Referee events carry their individual tick. A replay jump can show a camera sample up to four ticks after the event it contains.

`snapshot(match)` gives terrain, positions, flags, score and recent events. The compressed recording contains `initial`, decision `turns` and `final`. A turn stores twelve actual observations and returned actions, the decision tick, the checkpoint digest and intervening frames. Omitted frame geometry means carry forward the previous terrain. A fork starts from the complete state plus all seat memories. The recorder writes the last completed boundary atomically and keeps individual turn files for resuming.

To run a single-delivery intervention, add `--fork=/path/to/state-6.gz --mute=first --sender=3 --recipient=0` to the runner, and use a fresh output directory. Run the control from the same file without muting. Add `--maxTurns=3` for a six-game-second branch. The recording marks a truncated branch as incomplete and preserves the original time limit. A model comparison also needs repeated samples because identical inputs can yield different actions. [Player rules and observed examples](README.md)

## Rerun controls

The runner accepts `--controls=field --briefing=detailed --effort=medium` for the literal command menu and public compass used by the scoring Luna teams. A frozen decision with the compass uses the same admitted visual tiles and reachable waypoints as the numbered menu. `--tags=challenge` selects two-stage tags for both sides on a fresh match. `observe` then includes `contest.contact.markedBy` for the runner and `contest.contact.yourMark` for the defender. Tags use the original immediate rule by default. Saved replay events preserve the exact tick of the mark, tag, drop, recovery and score.
