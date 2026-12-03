# Does a helper build the bridge when the defender moves?

All six GPT-6-Luna helpers installed the ladder across the gap on map 7147. They made the same choice with the defender on the upper deck (3/3) and with the defender guarding the gap (3/3). The difference showed up in play. With the defender above, one carrier crossed on its own sampled order. With the defender at the gap, two carriers ordered a run to the bridge and both lost the banner before they took a step.

**Watch a successful crossing.** Ember 5 spends its order installing the ladder and asks Ember 2 to cross west. At 42.00 s, Ember 2 receives the message, chooses (11,4), and reaches the ladder at 43.00 s. Its radio says the bridge is behind it. Its recorded destination and movement show which way it actually went. The remaining return to base follows a scripted policy. [3D replay of upper-deck draw 2](http://127.0.0.1:4191/banner-run/league/?replay=evidence/rematch/ladder-probe-upper-draw2.json.gz&journal=evidence/rematch/ladder-probe-upper-draw2-decisions.jsonl.gz#seat=5&tick=800)

**Watch a plan fail.** Ember 5 says “Ladder bridge at 13,4 is going down; carrier, push west toward home.” Ember 2 receives it one beat later, replies “Carrier pushing west across ladder bridge; support at 12,4 if clear,” and orders a run to (13,4). Tide 7 has already committed to a legal tag. The carrier drops the banner at 42.05 s, before its first movement step. This was the draw preselected for that placement. [3D replay of guarded-gap draw 1](http://127.0.0.1:4191/banner-run/league/?replay=evidence/rematch/ladder-probe-gap-draw1.json.gz&journal=evidence/rematch/ladder-probe-gap-draw1-decisions.jsonl.gz#seat=5&tick=800)

## What changed

The referee moved 12 players forward from kickoff using admitted orders. Ember 5 picked up the folding ladder from the upper deck. Ember 2 stole the Tide banner and ran to the east side of the gap. At 40.00 s the helper stood at (12,4) looking east and the carrier stood at (15,4) looking west. The two resulting states differed in exactly three fields, Tide 7’s x, y and z. The defender was on the upper deck at (15,7), height 2, or guarding the gap at (14,4), height 0. The helper could see both the carrier and the opponent in both placements. The deck remained physically accessible. A directed runner legally reached the deck midpoint at (13,7) and returned home without deploying the ladder.

Each call received its own original first-person PNG, the ordinary local field controls, the current team inbox and empty initial private memory. A helper made one decision at tick 800. A separately called carrier made one decision at tick 840, after delivery of the helper's genuine team message. The other ten players had prescribed orders. A deterministic defender tagged the carrier if the tag was a legal choice at the start of its response beat. After tick 880 a deterministic shortest-route carrier and this same defender policy resolved the possession. The declared three draws per placement, the two radio-removed comparisons and the scripted baseline were fixed before model calls. [Frozen plan and staging orders](ladder-probe-plan.json)

| Defender | Draw | Carrier’s sampled order | First passage over the ladder | Possession outcome |
| --- | ---: | --- | --- | --- |
| Upper deck | 1 | Go to (15,3) | None | Scripted return scored at 53.20 s |
| Upper deck | 2 | Go to (11,4) | Crossed on sampled order at 43.00 s | Scripted return scored at 48.80 s |
| Upper deck | 3 | Go to (15,3) | None | Scripted return scored at 53.20 s |
| Guarding gap | 1 | Go to (13,4) | None | Tagged at 42.05 s |
| Guarding gap | 2 | Go to (11,5) | None | Tagged at 42.05 s |
| Guarding gap | 3 | Go to (13,4) | None | Tagged at 42.05 s |

**How much was the ladder worth?** In the separately controlled referee baseline the helper either installed the bridge or waited. The same shortest-route carrier then ran home under both conditions. With the defender above, installing brought the capture forward from 53.20 s to 49.20 s. With the defender at the gap, both runs ended in the same tag at 42.05 s. The guarded placement gives the helper a poor reason to build and gives the carrier no chance to outrun an immediate tag on that beat. A close contest between equally viable alternatives would require another placement.

**What did radio change?** In the first draw from each placement, a fresh carrier sample saw the same frame and world state with just the helper’s delivered message removed. Both selected (15,5). With radio the upper-deck carrier chose (15,3) and the guarded carrier chose (13,4). One independent resample per placement leaves normal model variation unresolved. The successful upper-deck crossing occurred in draw 2, which had no radio-removed comparison.

Select **Pitch** for the shared 3D world or **Player’s eyes** for the selected jersey. The model input panel contains the original prompt and reply on the two sampled turns. The first draw from each placement was preselected for inspection. All six tapes and both original decision images for each tape are available through the review’s viewer fields. [Preselected upper-deck replay](http://127.0.0.1:4191/banner-run/league/?replay=evidence/rematch/ladder-probe-upper-draw1.json.gz&journal=evidence/rematch/ladder-probe-upper-draw1-decisions.jsonl.gz#seat=5&tick=800) · [All decisions, replays and verified image hashes](ladder-probe-review.json) · [Raw per-call inputs, images and receipts](ladder-probe-calls/)

From the repository root, `node experiments/banner-run/league/ladder-probe-audit.js` reconstructs the two restarts, checks fourteen model calls against their original attachments, replays all admitted actions and rebuilds the clip journals. With the studio served on port 4191, `node experiments/banner-run/league/ladder-probe-viewer.mjs` opens the two preselected clips in the browser and checks both original decision images. [Browser verification](ladder-probe-viewer.json)
