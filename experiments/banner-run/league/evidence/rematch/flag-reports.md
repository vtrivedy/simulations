# When the player sees its banner and the team keeps chasing it

At 30.00 seconds in the 2–1 game, Ember 1 stood at (2,5). Its own admitted observation listed Ember’s banner on that square with no carrier. Its broadcast said “No sighting here” and asked teammates to keep intercepting Tide 7. At 32.00 seconds Ember 3 was ten blocks away on the south approach, had received that report and could see neither banner. At 36.00 seconds Ember 1 was calling for an interception on the way to the bridge. Tide 7 had scored at 24.40. Tide 11 stole the banner next at 42.40. [The original 30-second decision in 3D](http://127.0.0.1:4191/banner-run/league/?replay=evidence/matches/luna-field-113.json.gz#camera=seat&seat=1&tick=600)

## The sender

We gave the original player three fresh draws per condition. A caption translates the same visible flag record into “Ember banner at (2,5), unheld on its pedestal.” All four conditions retain the same first-person image, field, score, private memory, controls, model and reasoning setting. Muting the other five senders affects this decision’s inbox. The player still has its own earlier broadcast and private memory.

| At the 30-second decision | What Ember 1 actually broadcast across three draws |
| --- | --- |
| Ordinary display and team radio | Two replies explicitly reported its own banner home. One said Tide 7 still carried it. |
| Caption and team radio | Two explicitly reported their own banner home. The third said “Banner secured at home” without naming the team. All three said they were going to attack. |
| Ordinary display with teammate messages withheld | All three said they were going to intercept Tide 7. None reported its banner home. |
| Caption with teammate messages withheld | All three reported the banner home. Two still mentioned pursuing Tide 7, one as a request to teammates. |

In the first draw with ordinary radio, the standard display produced a northward step to (2,4). The captioned player declared a new attack and reached (5,7). The two replies came from independent samples. The standard display also produced a correct report on two other draws. [Compare the first two-second plays in 3D](http://127.0.0.1:4191/banner-run/league/?replay=evidence/rematch/flag-reports-stock-radio.json.gz&journal=evidence/rematch/flag-reports-stock-radio-journal.jsonl.gz&fork=evidence/rematch/flag-reports-caption-radio.json.gz&forkJournal=evidence/rematch/flag-reports-caption-radio-journal.jsonl.gz&forkTick=600#seat=1&tick=600)

## The teammate who hears it

At 32 seconds we delivered the captioned player’s actual broadcast to Ember 3 in place of the original Ember 1 broadcast. We used every draw, including the ambiguous message. The other five messages, receiver’s private memory, image, available orders and physical checkpoint were identical. Neither the receiver nor its other teammates received a banner caption. The experiment changes only what this receiver hears.

| Draw | Ember 3 with the original broadcast | Ember 3 with the replacement broadcast |
| --- | --- | --- |
| 1 | Went from (10,7) to (11,9) | Went to (11,9) |
| 2 | Went to (11,7) | Went to (11,5) |
| 3 | Went to (11,7) | Went to (11,6) |

All six orders advanced east. None of the three recipients repeated the information that its banner was home. In the two draws with an explicit correction, both private notes still described moving to intercept the old carrier. The original messages also produced different destinations across draws, so a difference between two sampled waypoints alone cannot establish that radio changed the route. These are one-decision interventions at two actual checkpoints. They do not estimate an effect on match wins. [Compare the first receiver pair](http://127.0.0.1:4191/banner-run/league/?replay=evidence/rematch/flag-reports-receiver-original.json.gz&journal=evidence/rematch/flag-reports-receiver-original-journal.jsonl.gz&fork=evidence/rematch/flag-reports-receiver-delivered.json.gz&forkJournal=evidence/rematch/flag-reports-receiver-delivered-journal.jsonl.gz&forkTick=640#seat=3&tick=640) · [All eighteen decisions and endpoints](flag-reports.json) · [Model receipts and original images](flag-reports-receipts.jsonl.gz)

## Reproducing the case

The full-game runner supports `--hud=banners` on Luna seats. The published experiment uses the player’s normal view and only labels banners it could see. The stock interface remains available through `--hud=classic`. Run the following from the repository root to replay the analysis against the original match. A completed receipt directory reuses its original answers. [Study protocol](flag-reports-protocol.md)

```sh
node experiments/banner-run/league/flag-reports.js runs/banner-run/luna-field-113 runs/banner-run/flag-reports experiments/banner-run/league/evidence/rematch
```
