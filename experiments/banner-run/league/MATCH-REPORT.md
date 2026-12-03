# Capture the Banner · December 3 match report

Tide’s first attempt ended with its runner tagged at a hole in the bridge. A teammate repaired the hole. On its second attempt the same runner recognized the crossing, took it and scored at **48.40 seconds**. Twelve independent GPT-6-Luna players chose the moves, construction and private radio in this match. [Watch the two raids in 3D, starting with the gap report](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/rematch-center-clip.json.gz#seat=7&tick=400)

## Reading a match

Six Ember players face six Tide players. A point goes to a team that carries the rival banner home. On home territory, a defender can tag an opponent and force a drop. Bridges built by either side are available to everyone. At 60 seconds the teams switch ends and the buildings stay. The game ends at 120 seconds. A team can score while its own banner is away. [Rules](contract.md)

Twelve Minecraft Java clients connect to a custom deterministic referee. Every two game seconds, each model receives a first-person image, a local field readout, legal moves, its private memory and the previous team broadcasts. All twelve independently choose one physical order and an optional team message. The clock waits for everyone, resolves the orders together and delivers messages at the next decision. In the 3D viewer, select a jersey, open **Player’s eyes**, and step with **Next decision** to compare what that player heard with what it actually did. [World and client implementation](MINECRAFT.md) · [Player and coordinator SDK](EXTERNAL_CONTROLLERS.md)

## Where the original nine possessions broke down

All nine ended in a tag. Five runners dropped the banner on the pedestal where they had just stolen it. Across 20 carrier decisions only two runners had a teammate close enough to receive a pass. In six of the nine losses, replaying **every** legal final carrier move against the other eleven actual orders still lost possession before the next decision. By that point the team needed a different earlier move or a teammate in a different place. In one of the remaining cases, Ember 4 had called for support, had Ember 3 within reach and ran anyway. A handoff was the one command out of 20 that kept the banner. [Nine-possession breakdown and alternate handoff replay](POSSESSIONS.md)

## What changed in the scoring play

| Game clock | What the players could establish |
| --- | --- |
| 20–22.05 s | Tide 7 called out the missing square. Tide 8 received the message. Ember 2 tagged the runner before it could leave. |
| 28–30 s | Tide 8 saw the gap and said it was building there for Tide 7. Its plank finished a crossing Ember had started. Tide 7 replied that it was empty-handed and wrote down the repair. |
| 37.20–48.40 s | Tide 7 stole the banner again, saw the repaired bridge, crossed and scored. Removing that one plank at its 44-second decision reduced its legal running destinations on the far bank from 17 to zero. |

The build was intentional and the second raid depended on it. Whether the **first** call prompted the build remains open. When we resampled both teams from 22 seconds, the builder chased with the original call delivered. With that delivery withheld, another report arrived and the builder repaired the hole. Each branch was sampled once. [Original orders and plank-removal check](evidence/rematch/center-bridge.json) · [Compare the two radio branches in 3D](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/bridge-delivery-delivered.json.gz#seat=8&tick=480)

## Which matches finished

Scores below are **Ember–Tide**. The halftime restarts inherit the base game's first-half score and terrain. Only newly selected physical orders count in the third column.

| Fixture | Last game clock and score | New physical orders | Observation |
| --- | --- | ---: | --- |
| Base, seed 7141 | Full time, 1–2 | 720 | Both sides eventually scored over the center bridge. [Replay](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/rematch-base.json.gz#seat=7&tick=400) |
| Lead pass, seed 7141 | Full time, 1–2 | 720 | No throw in 37 carrier decisions. Even with a cooperating receiver, only one decision offered a catch that ended closer to home than the actual play. [Replay](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/rematch-lead.json.gz#seat=7&tick=320) |
| Folding ladder, seed 7147 | Full time, 1–2 | 720 | Tide 9 chose a climb after a teammate requested a bridge, then got tagged. Ember 2 took the dropped ladder and installed the bridge. Later the two carriers ran past each other and scored 2.40 seconds apart. [Ladder play](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/rematch-ladder-first-clip.json.gz#seat=9&tick=120) · [Carrier duel](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/rematch-ladder-carriers-clip.json.gz#seat=8&tick=1520) |
| Ember starts the second half with pregame memory | Full time, 2–2 | 360 | From the same restart, four of six Ember opening orders changed. Tide repeated all six. Ember 3 scored on the north route at 82.40 and 106.40. Each condition was played once. [Replay](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/rematch-forget.json.gz#seat=3&tick=1600) |
| Returning Ember 3 | Stopped at 108.00 s, 1–1 | 288 | The referee verified 24 second-half turns, 288 player observations and 192 sampled frames. Six orders for the next turn arrived before shutdown. That turn was never executed. [Saved 3D replay](http://127.0.0.1:4191/banner-run/league/?live=rematch-sub-returning#seat=3&tick=1200) · [Checkpoint verification](evidence/rematch/rematch-sub-returning-prefix.json) · [Model and image audit](evidence/rematch/rematch-sub-returning-prefix-inference.json) |
| Fresh Ember 3 with own note, no note or unrelated note | Unplayed | 0 | The three restarts and the prospective carrier test ended before kickoff. [Registered protocol and stop record](evidence/rematch/carrier-validation-protocol.md) |

For the three full games, the model audit checked 2,160 playing decisions and 36 halftime writing receipts. The first prompts, images and accepted replies were verified. The exact extra formatting instruction for 24 early retries is unavailable (16 base, four lead pass, four ladder). The three full games and the completed memory restart have native-session verification. The stopped restart has no terminal native-session record. [Base audit](evidence/rematch/rematch-base-verified.json) · [Lead pass audit](evidence/rematch/rematch-lead-verified.json) · [Ladder audit](evidence/rematch/rematch-ladder-verified.json) · [Memory restart audit](evidence/rematch/rematch-forget-verified.json)

## A reusable test for agent teams

At 76 seconds, Tide 8 saw the opposing carrier and heard a teammate tell it to keep moving. Both carriers ran home. Replaying the decision showed Tide 8 could have tagged Ember 1 and reached exactly the same square two seconds later while still carrying. That lets another agent face a concrete choice with the original pixels, messages, clock and opponents. [Open Tide 8’s decision](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/rematch-ladder-carriers-clip.json.gz#seat=8&tick=1520) · [Original and alternate commands](evidence/rematch/carrier-duel.json)

We packaged every decision in the three full games where a carrier could see and legally tag the opposing carrier. That yields **11 decisions at nine positions on two maps**. For one-player submissions the other eleven orders stay fixed. Each legal order gets two seconds. The grader ranks capture, retention and distance to home, then checks whether an equally effective return could also leave the team's own banner home without conceding. Three decisions offered such a stop. [Portable inputs](evidence/rematch/carrier-decisions-v1.json.gz) · [Grading code](carrier-opportunities.js)

| One player at the decision | Stops taken | Decisions graded |
| --- | ---: | ---: |
| Original Luna orders | 0 of 3 | 11 |
| Fresh Luna replies to the archived positions | 0 of 3 | 11 |
| Script that tags the current opposing carrier whenever possible | 2 of 3 | 11 |

In the third case, another teammate was already tagging the current carrier. Stopping the next pickup required tagging a different opponent. These eleven decisions were used to develop the measure. The prospective substitute runs would have tested it on new decisions. They remain unplayed. The SDK also accepts six separate controllers or one coordinator with six briefs. Changing teammates' orders can change which stops are available, so those runs have their own denominators. [All six controller runs and legal alternatives](evidence/rematch/carrier-eval-results.json.gz) · [Eleven fresh model replies and attached images](evidence/rematch/carrier-eval-fresh-receipts.jsonl.gz)

## Reproduce from a checkout

From the repository root, start the replay viewer with Python 3. The playable recordings and their journals are included in Git.

```sh
python3 experiments/banner-run/league/serve-replays.py
```

Open the scoring-play link above or the [3D replay library](http://127.0.0.1:4191/banner-run/league/). To reproduce the archived single-player reference with Node 22.18 or newer, run this command. It reads the bundled positions and pinned referee. It uses no model subscription.

```sh
node experiments/banner-run/league/evaluate-carriers.js \
  --controller=recorded --out=runs/banner-run/carrier-reference
```

The research notes cover the earlier world and SDK choices, including the Lux continuation pilots and the Block Party prototype that supplied the 3D pitch. [World comparison](../../../docs/multiplayer-world-opportunities.md) · [Continuation pilots](../../continuations/README.md) · [Block Party](../../block-party/README.md) · [Detailed investigations and controls](REMATCH-RESULTS.md)
