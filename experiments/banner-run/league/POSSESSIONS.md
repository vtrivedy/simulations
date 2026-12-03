# Where nine returns broke, and how Tide scored

[Play the scoring possession in 3D](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-south-clip.json.gz#seat=9&tick=160). All twelve jerseys were independently controlled by GPT-6-Luna through the user's Codex subscription. The selected play used the original immediate-tag rules on seed 113. Every command, team transmission, private note, block placement and score in the main recording came from the live match. **Player’s eyes** shows the selected seat’s actual input.

## The nine losses

All nine ended in a physical tag. Five drops occurred on the opposing pedestal. A player could request an escort over radio from anywhere, but a pass required an adjacent teammate. Of the 20 decisions taken while carrying across these nine pickups, only two offered a legal pass. The table names the last order while holding the banner. Positions and times come from the referee log. Two back-to-back Ember pickups at 30 s were part of the same raid.

| Match | Carrier and possession | Where the plan broke | Could another final command avoid a drop through the next decision? |
| --- | --- | --- | --- |
| First | Ember 3, [41.60–44.00 s](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-league-113.json.gz#seat=3&tick=840&camera=seat) | Asked for cover. At its only decision the nearest ally was 14 blocks away. It ran one block west into Tide 11’s pursuit, with Tide 11 outside its view. | Yes. Seven legal sidesteps or runs bought time. |
| First | Tide 6, [72.40–89.20 s](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-league-113.json.gz#seat=6&tick=1760&camera=seat) | Kept heading north with its own pedestal 22 blocks east. Passed up Tide 10 at 78 s, reached the north edge and issued four waits while radioing about the return. | No. By the last wait, every legal action lost the banner. |
| First | Ember 4, [108.00–112.05 s](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-league-113.json.gz#seat=4&tick=2240&camera=seat) | Chose the northern flank. At 110 s a waypoint could have closed five blocks toward home. It chose one. Tide 6 tagged before the next run took its first step. | No. |
| Native | Tide 6, [18.00–22.05 s](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-native-113.json.gz#seat=6&tick=440&camera=seat) | Called for route reports and ran east. The nearest ally was still ten blocks away at 22 s. The carrier reported no visible threats even though its observation included the eventual tagger, Ember 1. | No. |
| Native | Ember 2, [26.40–30.00 s](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-native-113.json.gz#seat=2&tick=560&camera=seat) | Told Ember 3 to support the return. Its physical order was to turn west. That spent two seconds standing on the pedestal while Tide 7 closed. | Yes. Fourteen legal movements kept the banner. |
| Native | Ember 3, [30.00–30.05 s](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-native-113.json.gz#seat=3&tick=600&camera=seat) | Picked up Ember 2’s drop. Radio still described screening for Ember 2. Its order was one step west. Tide 7 tagged it before that step. | No. |
| Native | Tide 9, [71.60–72.05 s](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-native-113.json.gz#seat=9&tick=1440&camera=seat) | Saw defenders at the pedestal and requested an escort. Its nearest ally was ten blocks away. It waited. | No. Running also lost to the committed tag. |
| Native | Tide 8, [89.20–90.05 s](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-native-113.json.gz#seat=8&tick=1800&camera=seat) | Told Tide 9 to be ready for a pass at home. The nearest active ally was 21 blocks away and Ember 1 was already on the pedestal. | No. |
| Native | Ember 4, [94.40–96.05 s](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-native-113.json.gz#seat=4&tick=1920&camera=seat) | Reported defenders clustered on the scoring approach. Ember 3 was adjacent. Ember 4 chose to run west. | Yes. Passing to Ember 3 was the only surviving command out of 20. |

For every row, the archived engine exactly reproduced the next state using the original twelve orders. We then replaced only the carrier’s final command with each legal choice, retaining the eleven other orders. In six cases every choice lost uninterrupted possession before the next decision. That locates the failure earlier in the possession. It establishes no guarantee about eventual scoring after a surviving choice. [All nine traces, observations, support distances and orders](evidence/possessions/original-nine.json) · [Every last-command test](evidence/possessions/last-chance.json)

### The missed handoff in 3D

To see one original failure change under a single decision, open the two fields at 96 seconds. In the recorded match Ember 4 named its adjacent teammate in its note and ordered a run. Tide 10 tagged it at 96.05. In a separate sample with the identical prompt, pixels, private memory and reasoning setting, Ember 4 chose the handoff. On the right, the very same tag landed on Ember 4, and Ember 3 kept the banner through 98 seconds. The other eleven orders came from the original match. One of four samples at that original setting chose the pass. [Compare the original run and the handoff in 3D](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-native-113.json.gz#seat=4&tick=1920)

## The return that worked

At 8 s Tide 9 saw one missing plank on the southern crossing. Its explicitly stated intention was to cross west toward Ember’s base. Its plank landed at 10 s.

At 9.20 s Tide 7 stole Ember’s banner. At 10 s it announced an eastbound return along lane 7. Ember 4 chose to chase it. At 12 s the carrier again called lane 7 and advanced. At 14 s all three missing blocks on its current line and all three planks of lane 9 were in its view. Its private note named the obstacle and the alternative. It ordered a run south to (11,9) and radioed the changed route. Tide 9 reversed its earlier westward travel and followed east.

At 18 s both teams’ carriers met on that bridge. Each told teammates about the rival carrier and kept moving toward its own pedestal. Tide scored at **24.40 s**. Ember used the very same crossing and scored at **28.40 s**. The teammate’s build gave both sides a way home. The original radio records support an opportunistic team adaptation. They give no indication that the two Tide players designed the crossing together in advance.

## Two tests of that interpretation

- **Was the gap relevant to the change of route?** At the 14 s decision we resampled Tide 7 six times in each of two worlds, with identical position, rivals, radio and private memory. On the recorded field, two samples immediately moved into lane 9 and four moved to the last safe tile in lane 7. When three planks completed lane 7, all six chose the five-block run straight across it. The case shows sensitivity to an opportunity, with variability about when to turn. [Inputs and twelve replies](evidence/possessions/crossing-probe.json)
- **Did a teammate’s physical contribution matter?** We removed Tide 9’s build from its 8 s order, retaining everyone else’s order. That tile stayed void. Substituting that tile into the recorded 18 s movement check made Tide 7’s actual crossing waypoint unreachable in that interval. Other paths and later scores remained possible. [Movement check](evidence/possessions/crossing-probe.json)

The reruns added direct command names and a compass to both teams’ first-person controls and increased reasoning effort from low to medium. The compass reports offsets to public pedestals. It reveals no unobserved blocks or opponents. A second match also used a two-stage tag, giving both sides a decision to respond after first contact. Neither team received roles, routes, example tactics or a winning demonstration. One full match per configuration is a demonstration and cannot separate the effects of interface, reasoning effort and sampling. [Series protocol](evidence/possessions/protocol.md)

## Full match results

| Configuration | Result | Pickups | Captures | Carrier drops |
| --- | --- | ---: | ---: | ---: |
| [Original tags, new controls](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-field-113.json.gz) | Tide 2–1 at 120.00 s | 9 | 3 | 6 |
| [Two-stage tags, new controls](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-challenge-113.json.gz) | Tide 3–2 at 85.60 s | 5 | 5 | 0 |

The two-stage game recorded 28 first contacts and three completed tags. Defense lost much of its leverage in this sample. I would keep immediate tags for the main competition. It produced both scores and recoverable defensive mistakes. All 1,236 decisions in the two full matches have model receipts and verified first-person images. Each match used twelve native Minecraft connections. [Original-rule audit](evidence/possessions/luna-field-113-audit.json) · [Two-stage audit](evidence/possessions/luna-challenge-113-audit.json)

## The defender changed its mind in a matched replay

At 18 s Ember 1 was on the neutral bridge tile, carrying Tide’s banner. Tide 7, carrying Ember’s banner, was one block away on Ember’s side. Ember 1 saw the rival carrier, named it on the radio and ran home. Its legal options also included tagging Tide 7. We resampled that exact model input eight times, with identical image, messages, private memory and reasoning effort. Seven replies ran west. One chose the tag. We selected that alternative to study the tradeoff.

The alternate replay uses the independently sampled tag and retains the original eleven simultaneous model decisions for that one interval. At 18.05 s Ember 1 tags Tide 7. Tide 9 is on the drop tile because it had chosen to follow its teammate there. The rules give it the loose banner immediately. That pickup is automatic. At the next decision Tide 9 recognizes its new role, calls for an eastbound escort, and chooses its own return. All twelve players make fresh decisions every two seconds from 20 through 36 s.

Ember 1 scores first in the alternate at 26.40 s. Tide 9 equalizes at 27.20 s. In the original it was Tide 7 first at 24.40 s, then Ember 1 at 28.40 s. Both branches reached 1–1 with different scorers and a different order of goals. The rare tag sample demonstrates a real alternative, with no claim about how often it wins a full match. [Compare both pitches at 18 s](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-south-clip.json.gz#seat=1&tick=360) · [All eight fresh replies and legal-action outcomes](evidence/possessions/bridge-duel.json)

**Was escorting consequential?** A separate mechanics check held Tide 9 in place for the approach rather than following the runner. On the same tag, the loose banner went back to Ember's home. With its actual approach, Tide 9 had possession at the next decision. The immediate pickup depended on where the escort had run. This diagnostic substitution appears only in the test. Both displayed branches use model actions. [Matched escort movement test](evidence/possessions/escort-check.json)

## What makes this a better eval

The scheduled rematch on seed 7141 produced a second kind of adaptation. A returning Tide carrier reported the exact block missing from a bridge that Ember had started. Its teammate later filled the hole. On its next raid the same carrier ran across that plank and scored. Removing the plank at the moment of crossing eliminated every legal run onto the far bank. [Watch both attempts in 3D](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/rematch-center-clip.json.gz#seat=7&tick=400) · [Orders, radio and referee checks](REMATCH-RESULTS.md#the-bridge-both-teams-built)

Use the moments where two reasonable choices compete. In a single match the tradeoff can be hidden by the score. The same build made Tide’s first point possible along its chosen route and opened Ember’s route to an equalizer. At 18 s Ember’s carrier could continue home or try to stop Tide’s carrier. At 96 s in the older match a handoff was the only move that kept possession.

A useful suite pairs those situations. Change one crossing and see whether the recipient changes its actual waypoint. Put a receiver within passing range and measure whether the team retains the banner. Hold the score, the world, private memories and the other eleven committed actions fixed when measuring the immediate cost of one decision. To measure the eventual payoff, let all twelve react again and repeat both branches. Publish who saw the change, whether a teammate’s action enabled the play, time to respond, whether the next possession used a different tactic, and the match result. Reserve new maps, opposite ends of the pitch and unfamiliar opponents for any model ranking.

The missed-handoff probe illustrates why a highlight cannot answer the whole question. In four fresh samples per combination, the numeric controls produced the saving pass once at low effort and once at medium effort. The new controls produced it zero times at low effort and once at medium effort. The successful scoring clip coexists with a specific, reproducible coordination weakness. [All sixteen replies](evidence/possessions/handoff-probe.json)

A second diagnostic changed only the scoreboard at the 18 s duel. Ember 1 chose to run in five of six samples while leading 2–0 and in all six while trailing 0–2. Tide was one point from winning in the latter condition. These few samples give little evidence that the model distinguishes the urgency of stopping the other carrier. They make a useful contrast with its clear response to the physical gap. These were frozen decisions, not played matches. [Score-pressure samples](evidence/possessions/match-point.json)
