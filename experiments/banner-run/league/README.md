# Capture the banner

[Final match report, scoring replay and stopped-run record](MATCH-REPORT.md)

Six Ember players and six Tide players share a Minecraft pitch. Either side can attack and defend at the same time. Touch the other team’s banner and bring it back to your pedestal for one point. A defender can tag a runner in its own half and make it drop the banner. Your own banner may be away when you score. The rematch has two 60-second halves. Teams switch ends, the bridges stay, and the higher total wins. An equal score is a draw. Earlier single-period recordings also end when a side reaches three points. [Rematch rules](contract.md#rematch-rules)

Tide won the first rematch 2–1. Start at 20 seconds with Tide 7 looking at a hole where it needs to cross. Watch what happens to the first raid, what Tide 8 builds, and how the carrier gets home on its second attempt. [Play the verified match from the first gap report](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/rematch-base.json.gz#seat=7&tick=400)

The pitch opens in 3D. Select any jersey, then **Player’s eyes** for the actual image it received. All twelve players independently commit one order and an optional private team broadcast. The referee advances two game seconds at once and delivers the radio at the next decision. Model waiting time uses no game clock. **Next decision** steps through the recorded actions. Ember wears 0–5 and Tide wears 6–11.

| What to watch | Where to begin |
| --- | --- |
| Two teammates want the same ladder in different places. An opponent tags the carrier, takes it, and builds. | [Watch Tide 9 hear the bridge request at 6 seconds](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/rematch-ladder-first-clip.json.gz#seat=9&tick=120) |
| A carrier can throw across a gap or keep running. A teammate across the gap can catch or chase the other flag. Both choose before either can see the other's move. | [Watch Tide 7 and Tide 9 decide at 16 seconds](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/rematch-lead.json.gz#seat=7&tick=320) |
| Did a specific radio message make a player repair the field? See two groups of twelve play from the same instant with one delivery changed. | [Follow the builder at 22 seconds in both games](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/bridge-delivery-delivered.json.gz#seat=8&tick=440) |

## A Luna team adapts and scores

In the halftime series, Tide 7 reached the same crossing on two raids. On its first return it called out the missing block, retreated and got tagged. A teammate heard the call and repaired the bridge that its opponents had started. On the second return it crossed and scored. At halftime, the players then switched ends and had to reinterpret their own advice. [The two raids in 3D](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/rematch-center-clip.json.gz#seat=7&tick=400) · [The halftime huddle and first orders](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/rematch-ends-clip.json.gz#seat=7&tick=1200)

At 14 seconds a carrier sees the gap in its planned return lane and changes to a crossing its teammate repaired. The opposing carrier meets it on that bridge and has a genuine choice between tagging and running home. Switch to the fork to see how another independently sampled Luna decision changes the play. [Scoring replay in 3D](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-south-clip.json.gz#seat=7&tick=280) · [Nine lost banners and the rerun evidence](POSSESSIONS.md)

## Field your own team

Supply a program for either side or both. Each jersey gets its own image, legal orders, private memory and team radio. The same referee can run a local program against six model players, save their decisions and show both sides on the 3D pitch. [Controller SDK and runnable Python example](EXTERNAL_CONTROLLERS.md) · [Halftime experiments and measured results](REMATCH-RESULTS.md)

## Why a defense changes the game

Suppose Ember has just stolen Tide’s banner. Tide can select the returning player as a tag target while that player is inside Tide’s half. The defender pursues the last observed position and needs to get within one block. A tag drops the banner where the carrier was caught. Another Ember player can pick it up. A Tide player can touch it first and return it to its pedestal. The tagged player respawns after two game seconds. Runners can share a tile, so standing on the bridge alone does not stop anyone. The neutral center column lies outside both tagging zones.

Tide has six bodies to allocate. A defender who covers the near crossing leaves someone else to guard the far one, raid, or shadow a carrier. Each player has two planks for the match. An attacker can repair a crossing that the defense later uses on its own raid. A player can also dig nearby dirt cover or build a step beside high ground. Walls break sight and elevated ground changes it. Terrain, inventories, seat memories and positions carry across scores. The game assigns no positions. The scripted opponents use predefined role policies. Each Luna player chooses for itself.

## What a decision looks like

| In game time | What happens |
| --- | --- |
| 16.00 s | The server takes one snapshot. Each seat receives its own position, facing, planks, last motor result, score, time, public pedestal coordinates, local tiles and visible players/banners. It also gets its team's inbox from 14 s and its own saved note. |
| While models think | Twelve independent policy calls use those snapshots. Each returns one legal order, an optional team broadcast of up to 240 characters, and updated private memory. Moving bodies, clocks and cooldowns wait for all twelve replies. |
| 16.05–18.00 s | The engine resolves 40 ticks of 50 ms. Looking and handing off happen on the first tick. Running or pursuing can cover one block per eight ticks, up to five in the interval. Tags, banner pickups and goals are checked each tick. Digging and placement finish on the last tick if still legal. |
| 18.00 s | Survivors and waiting players receive fresh observations. A teammate can now read the 16 s broadcast and act on it. A response sent now arrives at 20 s. |

Sight covers a forward cone out to 8.5 blocks, plus cardinally adjacent cells. Walls and terrain height can occlude players and blocks. The model gets a first-person image, a text rendering of visible terrain, a list of visible entities, and legal actions. A waypoint must be reachable within the current locally observed terrain. The motor follows the committed short path. A tag may interrupt it. A teammate who sees a new threat halfway through a run has to wait for its next observation before reporting it.

There is one private broadcast channel per team. Players receive their own transmission as well. A seat can keep a short note and the last three of its own orders. Information about a distant carrier can therefore be missing, secondhand, or two seconds old. A player can send a message and make a physical move at the same decision. A viewer can inspect both teams' messages after the fact.

## Three plays to watch

**The same bridge can have two purposes.** At 6 s Ember 3 commits a plank to lane 7. It finishes at 8 s. Its second plank finishes at 12 s. Tide 9 sees the rival builder, chooses to finish the span from the other bank and tells its own team it wants to travel west. The bridge opens at 14 s. By 16.05 s Tide 9 has tagged Ember 3 on it. The two builders had a shared public obstacle, opposite travel goals and separate team radio. The finished structure alone would hide that distinction. [Twelve-Luna replay](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-league-113.json.gz#seat=9&tick=240)

**An offer can arrive just in time.** At 16 s Ember 5 radios “Ready for handoff”. At 18 s Ember 3 can see both the offer and the receiver. The pass and a defender's tag resolve on the first tick, in that order. In the matched fork, both teams' inboxes are muted starting at 18 s. Ember 3 runs, gets tagged and drops the banner. This is a deterministic scripted comparison. The immediate choice is attributable to the changed inbox. The later 3–2 versus 2–3 score includes every subsequent silenced delivery. [Compare the two branches](http://127.0.0.1:4191/banner-run/league/?replay=evidence/film/radio-on.json.gz#seat=3&tick=360)

**An opponent can remember your route.** In a different scripted game, at 78 s Ember 0 sees Tide 10 carrying the banner through lane 9. At 108 s Ember 0 heads back to guard that lane. With that remembered sighting removed at the same decision, its order points elsewhere. At 112 s Tide 10 sees the guard and changes course. Removing the guard from that observation restores the old approach. At 118 s Tide 10 has reached lane 3. Tide wins 2–1 on its earlier lead. The detour earns no additional point. These are choices of a policy written to remember and react. [Watch the counter and response](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/counterplay-11.json.gz#seat=0&tick=1560) · [Decision ablations](evidence/counterplay.json)

## What an eval can establish

A capture measures whether a team completed the task. A plan requires a record of what was proposed, who received it, their next command, and what their body actually did. A team saying “push together” is one observation. A recipient taking a different route after receiving the message is a separate observation. Replaying the same decision boundary allows a test of whether the delivery influenced the choice.

The scripted sweep selects the first eligible report from a teammate to a defender who cannot currently see the carrier, and independently the first offer from a teammate who can legally receive a pass. For each selected delivery it removes only that message for one recipient at one decision. Every other player chooses from the original information. After that turn both branches play normally to the end with the same deterministic policies. Among 127 eligible carrier-report games on the final 128 maps, withholding the report changed 97 immediate orders and 14 win/draw/loss results. Among 48 eligible handoff-offer games it changed 15 orders and five results. Those rates describe the supplied policies. [Raw match and fork data](evidence/teammate-survey.json)

The Luna study also forked identical bodies, inventories and all twelve private memories. At 12 s it withheld just Ember 3's bridge report from Ember 0. One six-second native branch retained the message and one withheld it. Each model samples a new action, so branch divergence alone has several possible causes. Twelve additional samples of Ember 0 held the pixels and memory fixed. With the message, six of six chose (7,8). Without it, four of six chose (7,8), one chose (7,9), and one chose (7,10). All twelve continued south. This observation gives little evidence for a tactical reversal caused by that report. [Native fork comparison](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-fork-deliver.json.gz#seat=0&tick=240) · [Repeated seat decisions](evidence/luna-radio-probe.json)

## Run it

From the repository root, serve the browser replay with `python3 experiments/banner-run/league/serve-replays.py`. The bundled recordings play without model access. For the match runner use Node 22. Native Minecraft clients also need the dependencies declared in `experiments/block-party`, installable there with `npm ci`.

```sh
node experiments/banner-run/league/match-runner.js --source=scripted --seed=11 --out=runs/banner-run/example
node experiments/banner-run/league/bundle-replay.js runs/banner-run/example example
node --test experiments/banner-run/league/engine.test.js experiments/banner-run/league/vision.test.js
node experiments/banner-run/league/survey.js 128 3000 /tmp/banner-validation.json
```

For twelve real Luna seats on a signed-in Codex subscription, run the following command. Add `--speed=1` to display game time at normal speed for a native spectator. The runner resumes from the last completed interval in the same output directory.

```sh
node experiments/banner-run/league/match-runner.js --source=luna --transport=minecraft --briefing=detailed --speed=0 --concurrency=12 --seed=113 --port=25575 --out=runs/banner-run/native-example
```

Minecraft Java 1.16.5 clients connect to the local pitch. The authoritative game uses discrete voxel movement and custom sport rules. A connecting player downloads world chunks as Minecraft normally requires. The trusted policy adapter receives only its seat’s filtered view. [Native protocol and spectator controls](MINECRAFT.md) · [SDK and event formats](contract.md) · [Experiment results](RESULTS.md)
