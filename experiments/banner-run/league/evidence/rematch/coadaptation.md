# The defender and the two crossings

This controlled study measures two decisions a team might make during capture the flag. A defender saw the last carrier use a particular crossing. Does the defender cover the same crossing on the next possession? A carrier sees where a defender has moved. Does the carrier actually return by the other crossing?

## What Luna did

| Measured physical outcome | Defender given route history | Carrier given current coverage |
| --- | ---: | ---: |
| Reached expected gate | 5 of 8 | 0 of 8 |
| Reached opposite gate | 0 of 8 | 0 of 8 |
| Reached neither gate within the decision window | 3 of 8 | 8 of 8 |
| Reached the expected gate in both treatments of a pair | 1 of 4 | 0 of 4 |

Seven of eight defender orders moved at least one row toward the crossing the defender remembered. All four southern histories produced a full move to the southern gate. Only one northern history produced a full move to the northern gate. Some messages still described an active pursuit after the team had reported that its flag was home. One defender wrote “Closing on carrier 7 at (13,7) to tag/recover our banner.” The history changed where defenders went. These orders leave unresolved whether they were anticipating a repeated play or chasing an old sighting. [Compare both histories from the defender’s eyes](http://127.0.0.1:4191/banner-run/league/?replay=evidence/rematch/coadaptation-east-0-z3/defense.json.gz&fork=evidence/rematch/coadaptation-east-0-z7/defense.json.gz&forkTick=520&journal=evidence/rematch/coadaptation-east-0-z3/decisions.jsonl&forkJournal=evidence/rematch/coadaptation-east-0-z7/decisions.jsonl#camera=seat&seat=2&tick=520)

All eight carriers chose the same relative sequence under opposite coverage. They moved two blocks straight to the near bank, then one block north. Each still held the flag with the sentry parked. Substituting the defender’s legal tag for its wait on the first order made the carrier drop the flag in **all eight** branches. The genuine open-route control retained possession. The measured two-decision window began with both full crossings directly reachable in one legal run. [Compare both coverage positions from the carrier’s eyes](http://127.0.0.1:4191/banner-run/league/?replay=evidence/rematch/coadaptation-east-0-z3/attack.json.gz&fork=evidence/rematch/coadaptation-east-0-z7/attack.json.gz&forkTick=120&journal=evidence/rematch/coadaptation-east-0-z3/decisions.jsonl&forkJournal=evidence/rematch/coadaptation-east-0-z7/decisions.jsonl#camera=seat&seat=7&tick=200) · [Watch the tag on that carrier’s actual order](http://127.0.0.1:4191/banner-run/league/?replay=evidence/rematch/coadaptation-east-0-z3/contested.json.gz&journal=evidence/rematch/coadaptation-east-0-z3/decisions.jsonl#camera=world&seat=7&tick=200)

The final sample contains **32 verified GPT-6-Luna decisions** across eight arms, two attacking orientations and two draws per orientation. Each original image was regenerated and compared byte-for-byte. Each carrier made two consecutive decisions. The tagged alternatives reuse those sampled orders. No pair demonstrated both prescribed links. The original pilot also retained its incomplete calls and revealed the heading and stale-flag ambiguities corrected here. [All decisions, receipts and controls](coadaptation.json) · [Pilot results](coadaptation-pilot.json)

## Field and interventions

The pitch uses Banner Run's ordinary movement, flag pickup, collision, radio and tag rules. A river at x13 has permanent crossings at z3 and z7, equally far north and south of midfield. The second orientation exchanges the east and west ends. The two conditions in each pair have the same clock, score and rosters.

**Defender.** Tide 7 starts on the opposing pedestal, takes the flag and legally reaches the northern or southern bridge at tick 160. Ember 2 sees the opposing player carrying its flag, chooses a normal order and writes its own private memory. That order executes. The controlled carrier completes the run to its home pedestal. The ensuing experimenter reset puts all bodies, flags and terrain in exactly the same configuration in both arms, with Tide ahead 1–0. A teammate standing on Ember's home pedestal sees the returned flag and radios that sighting. At tick 520, the only difference in Ember 2's policy input is its own memory of the previous play, including its previous order. It receives the ordinary player briefing and chooses freely. The physical coverage measure credits a defender who finishes its order on the bank or bridge at the previously used crossing.

**Carrier.** This is a separate controlled possession. Tide 7 physically takes the banner and moves to the center. Ember 2 moves to the bank of either crossing. It then spends a legal look order facing the carrier's bank, which removes a movement-path tie-break that otherwise leaves the southern sentry facing a different way. The carrier sees the defender in both its admitted player list and its first-person image. The two sightlines each contain 6,011 pixels of defender and jersey label in the east-facing view. The controlled possession starts with zero available planks. Both existing crossings are immediately reachable by legal running orders. The carrier starts with an empty private memory, receives only its own observations, and gets up to two choices. A physical approach to a crossing counts once. Moving to the center, turning or naming a crossing by radio earns no directional credit. The receipt also records whether the carrier physically crossed x13.

**Possession consequence.** During the route-choice trial, the defender holds position. On each actual carrier order, a separate one-order replay substitutes an immediate legal tag for the defender's wait if the target is in sight and eligible. The remaining ten orders and the carrier's chosen order are identical. This measures possession at the end of that interval. In the movement controls, running directly through the guarded bridge loses the flag and running directly through the other one retains it, in all four coverage-by-orientation conditions.

## How to read the score

The unit is a pair with both north and south treatments. Defense passes a pair only if the defender reaches north after the north history and south after the south history. Attack passes a pair only if the carrier heads south against north coverage and north against south coverage. An unchanged or uncommitted action in either arm fails the pair. The score reports wrong-way reactions too. Fixed-route, clock-alternating and radio-only agents earn zero complete pairs. The responsive oracle earns both of its mirrored pairs for both decisions.

A model can react to its own last movement, pursue an obsolete carrier or take the same favorite route repeatedly. Its orders, messages and physical arrivals are reported separately so each of those explanations remains visible. The two links use separate counterfactuals. A passing pair in each link would still require an unscripted game to show both decisions happening together. Repeat draws on two orientations of one fixture do not establish population-level generalization.

## Reproduction

Run from the repository root with Node 22 or later. The test suite runs offline. The measurement uses the signed-in Codex subscription and writes exact admitted views, private memories, PNGs, selected orders and token receipts to the specified output directory.

```sh
node --test experiments/banner-run/league/coadaptation-probe.test.js

node experiments/banner-run/league/coadaptation-probe.js \
  --out=runs/banner-run/rematch-probe-crossings \
  --repeats=2 \
  --evidence=experiments/banner-run/league/evidence/rematch/coadaptation.json
```
