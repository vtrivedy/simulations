# Bring your own Banner Run controller

A controller can drive Ember, Tide, or both. By default, each jersey gets a separate process call with its own camera image, observation, team inbox and saved memory. A team can opt into a single coordinator that sees its six admitted views together. The same referee, two-second decision interval, halftime transition and 3D replay serve external, scripted and Luna players.

From the repository root, this runs the included Python controller as Ember against the built-in Tide policy. It requires Node 22+ and Python 3.

```sh
node experiments/banner-run/league/match-runner.js \
  --emberController=experiments/banner-run/league/examples/external-jersey.json \
  --tideController=scripted --series=yes --halfTicks=80 --seed=314 \
  --out=runs/banner-run/my-controller
node experiments/banner-run/league/verify-fixture.js runs/banner-run/my-controller
```

The example contains two four-second halves. For the normal two-minute match, use `--halfTicks=1200`. Add `--transport=minecraft --port=25575 --speed=1` to watch the live match in Minecraft Java 1.16.5. The output includes the standard `match.json.gz` replay. [Python example](examples/external-jersey.py) · [Minecraft connection instructions](MINECRAFT.md)

## Describe each side

Set `--emberController` and `--tideController` independently to `scripted`, `luna` or a descriptor path. An unspecified team uses `--source=scripted|luna`, which defaults to scripted for a fresh game. For example, use `--source=luna --tideController=opponent.json` to play six Luna seats against six external seats. A saved fork inherits its controller identities. A new external controller can replace another external controller in a separate fork directory.

```json
{
  "version": 1,
  "name": "My team",
  "executable": "python3",
  "args": ["agent.py"],
  "files": ["policy.json", "requirements.lock"]
}
```

The runner launches the executable directly in the descriptor's directory. Arguments are literal strings. An executable containing a slash resolves relative to that directory, and a bare name resolves on the runner’s PATH. Install your interpreter and libraries before starting. List imported source, configuration, weights or lockfiles in `files`. Regular files appearing as separate arguments, such as `agent.py`, are included automatically.

The run manifest records the executable’s SHA-256, argument list, controller name, dependency hashes and controller identity. Keep the exact files and runtime for reproduction. A subprocess inherits its environment and runs with your local account’s permissions. Environment values, installed libraries outside the declared files, nondeterministic services and remote model versions are the controller author’s responsibility. Keep a seat’s evolving state in its returned `memory` so history resets and substitutions work.

## Read one request and return one response

Read a single UTF-8 JSON object from stdin, write one JSON object to stdout, then exit successfully. Send diagnostic text to stderr. Each stream has a four-MiB output limit. All twelve responses belong to the same decision boundary.

| Input field | Contents |
| --- | --- |
| `version` | The number `1` |
| `phase` | `play` or `halftime-writing` |
| `observation` | This jersey’s admitted view with its legal options, own position, visible entities, team inbox, public clock and score |
| `memory` | This jersey’s previous JSON value. A fresh or substituted seat starts with `""` |
| `image` | `mimeType`, `width`, `height`, `sha256` and `data` containing its base64-encoded first-person PNG |

For `play`, return one command copied from `observation.options`, a team message up to 240 characters and the next JSON memory.

```json
{"command":{"op":"wait"},"message":"I can see our banner.","memory":{"lastSeen":"home"}}
```

The message reaches teammates at their next decision. For `halftime-writing`, the post-switch observation includes the ordinary final first-half inbox. Return a team broadcast up to 240 characters and a field note up to 72 characters. The referee applies the selected history or substitute treatment before the next physical decision.

```json
{"broadcast":"I saw their runner use the high deck.","fieldNote":"The north stairs reach the upper deck."}
```

## Run one coordinator for six jerseys

Set `"mode": "team"` in a side’s descriptor. The omitted value and `"mode": "seat"` both select the independent jersey protocol. The two sides choose separately. This example pits one central Python dispatcher against six independent Python jerseys through twelve Minecraft Java clients.

```sh
node experiments/banner-run/league/match-runner.js \
  --emberController=experiments/banner-run/league/examples/external-team.json \
  --tideController=experiments/banner-run/league/examples/external-jersey.json \
  --series=yes --halfTicks=80 --seed=315 --transport=minecraft --port=0 --speed=0 \
  --out=runs/banner-run/coordinator-vs-jerseys
```

The dispatcher pools all six teammates’ current sightings. If anyone sees the opponent carrying the team's banner, it assigns the closest available defender to intercept. Its other jerseys choose their own legal waypoints toward the opposing pedestal or home. [Team descriptor](examples/external-team.json) · [Python dispatcher](examples/external-team.py)

The team program reads one object with `version: 1`, `mode: "team"`, `team`, `tick`, `phase` and `seats`. The six entries in `seats` are the complete single-jersey input packets described above, ordered by ascending seat ID. Their observations, image attachments and JSON memories come from the same game instant. The coordinator may pool them immediately to make a joint decision. On Minecraft transport, each observation first crosses the corresponding jersey’s native socket and passes its own clock and position checks.

Return one object with a `seats` array. Every element contains its integer seat `id` plus the ordinary phase-specific reply. The six IDs must cover your full team exactly once, in any order. A play entry looks like `{"id":2,"command":{"op":"wait"},"message":"","memory":["cover",4]}`. A writing entry looks like `{"id":2,"broadcast":"I saw their return.","fieldNote":"Cover east."}`. Each order must appear in its named jersey’s local options. A failed entry rejects the entire team response before the world advances.

At halftime the clock stops. A team coordinator gets one six-seat writing call with the post-switch views, followed by a separate play call at that same tick with the admitted second-half inboxes and memories. A fork loading an existing halftime archive skips the writing call. In a substitution, the replacement's incoming memory resets and its own packet contains only the assigned note; the coordinator still sees the other five teammates’ admitted packets. Likewise, a radio filter for one jersey can leave the same message visible to teammates in the group. The manifest records `mode: "team"` and `observationScope: "six-admitted-team-views"` so architecture comparisons can account for that information advantage.

The checkpoint continues to store six separate JSON memories per side. The archive command can carry them to either side of a new match. The coordinator must return any evolving state it wants to retain in those memories.

The included example completed four physical turns and a halted-clock halftime. The dispatcher made five process calls and the independently controlled side made thirty. The referee verified all 48 gameplay observations. [Native fixture evidence](evidence/rematch/external-team-controller-verification.json)

We ran the example again on seed 315 directly from the archived source distribution, using its copies of both Python programs. Both controller identities, every player's observation and action across all four turns, the halftime notes, final state and all final memories matched the original fixture. The archive records its own runtime and halftime archive identities. [Runtime and controller sources](evidence/rematch/runtime-r2.tar.gz) · [Archived runner's physical replay check](evidence/rematch/sdk-r2-coordinator.json)

## Interruptions, retries and deadlines

A failed process, malformed JSON, illegal command or invalid halftime response stops the run at its last completed boundary. Repeat the same command and output directory to resume. Valid peers’ outputs are reusable. Individual files in `external-receipts/` identify the seat, tick, phase, controller, input signature, action and corresponding private PNG in `external-images/`. The signature covers the controller identity, private observation, previous memory, phase and image hash. A new logical input or changed controller belongs in a separate run directory.

For pooled sides, `external-team-receipts/` contains one joint result per team, tick and phase. It records the six admitted observations and memories, image paths and hashes, six validated outputs, controller identity and a signature covering all six seat inputs. Individual jersey receipts refer back to that joint result. Resume reuses the entire validated result and reconstructs missing image or seat-receipt files. It invokes the team program again if the prior attempt failed before committing a valid joint result.

`--requestTimeoutMs=600000` gives each dispatched Luna inference attempt up to ten minutes of wall time. The default is 90,000 milliseconds. The value can change on resume and must be an integer between 1 and 2,147,483,647. Local concurrency can add waiting time before a request is dispatched. A provider timeout still reports a failed inference if the configured retries are exhausted. Game time remains frozen until all twelve seats respond. The replay records the invocation’s configured Luna deadline and newly issued Luna receipts record the attempt deadline.

External programs may set their own optional descriptor `timeoutMs` in the same integer range. The default gives them time to finish without an imposed subprocess deadline. The two team processes may use different runtimes and deadline settings.
