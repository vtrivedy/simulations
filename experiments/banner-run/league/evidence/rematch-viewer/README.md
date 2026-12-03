# Rematch spectator checks

The pitch shows the current half, the teams’ defensive ends, the shared ladder and a thrown banner’s sampled position. The event menu includes releases and outcomes. The buttons beneath an event return to the participants’ private views when they committed their orders. This matters at a decision boundary. A landing at exactly 2.00 seconds resolves orders issued at 0.00 seconds.

The halftime archive shows the selected team’s broadcasts and written contributions, the combined field note, and the text actually delivered to a substitute. The private camera shows only that seat’s admitted game view and inbox. When the journal includes the original image, the viewer validates its SHA-256 and displays the attached PNG. Older recordings can be rendered from their stored observations and carry that label on screen.

The side-by-side comparison checks the score, field, banners, ladder, period and twelve positions. When different private-memory treatments produce different decision checkpoints, it also checks the shared pre-treatment world-and-memory digest at the same halftime. The evidence columns show the admitted sightings, messages, saved private note if the journal supplies it, order, movement and referee events.

## Browser evidence

| Files | Recording and check |
| --- | --- |
| `control.json`, `throw.png`, `halftime.png` | A full controlled 16-second series runs the production engine and halftime assignment. The test places players deliberately to exercise a throw, catch, loose landing, interception, ladder pickup and deployment. It compares own-note, no-note and returning-player restarts. The fixed decisions and note text are part of the test. |
| `scripted/` | A two-minute seed-412 local scripted game, paired with a substitute taking the same halftime restart. The verifier checks all 12 seat views, the second-half scoreboard and the archived team record. |
| `archive/` | A completed earlier Luna pilot repacked with its original PNG attachments. The verifier checks twelve attached images against the logged files. |
| `first-real/` | The first 2.00 seconds of the new native base run. This early smoke test checks the original PNGs actually sent to all twelve Luna seats. |

Serve the experiments and verify against the normal viewer from the repository root. Set `CHROME_BIN` to use a local Chromium binary in place of Google Chrome for the general verifier.

```sh
python3 -m http.server 4191 --bind 127.0.0.1 --directory experiments
```

```sh
node experiments/banner-run/league/verify-rematch-viewer.mjs \
  http://127.0.0.1:4191/banner-run/league/ \
  experiments/banner-run/league/evidence/rematch-viewer
```

For an archived Luna series, pass its viewer URL, output directory and original run directory to `verify-viewer.mjs`. The report records each original PNG’s SHA, checks every displayed pixel, and checks the saved prompt text and reply. It also records the prompt’s attempt label.

## Live spectator

`?live=rematch-base`, `?live=rematch-lead` and `?live=rematch-ladder` follow published, completed turns. **Following live** keeps a paused camera at the latest field update. Scrubbing back holds the selected time and seat as new turns arrive. Press **Follow live** to return to the edge. Each live link reads its status under `evidence/rematch/live/`. A terminal status may point directly at the durable finished recording and journal.

`live/control.json` exercises an incremental five-decision source over HTTP, including unchanged polls, preserving a past review with play running or paused, original seat images and the full-time transition. `live/real.json` and `live/pitch.png` are an independent browser check of the actual native base match during play. From the repository root, the live regression check runs with `node experiments/banner-run/league/verify-live-viewer.mjs`.

The status bar also reports the model runner’s queue and the number of orders recorded since the last committed decision. During halftime it counts written notes. Individual pending orders stay private. The browser check exercises a queued pregame feed with no recording or journal, then changes model status several times without advancing the replay or downloading the pitch again.

## Radio and movement

An expandable list pairs the exact tile in an admitted teammate message with a later order targeting that tile and a matching recorded movement or referee event. Clicking a row selects the recipient at the decision that followed the transmission and highlights the original message. **See outcome** goes to the recorded result. A shared link preserves the seat, order time and selected transmission.

The native base example in `radio-and-movement.json` shows Tide 9 naming an opponent’s location at (14,3) six seconds into the game, Tide 6 ordering a run there at eight seconds, and Tide 6 appearing on that tile at 8.50 seconds. This identifies a sequence an observer can investigate. Causal claims require a comparison that changes the information the recipient received. The screenshots show the pitched game and the original first-person image for that choice. The same browser check ran against an uncurated file and the older 78-entry field archive.

The live publisher retains each closed decision after validating it. In `live/publisher-incremental.json`, the next turn arrives after an older turn, receipt and image were taken offline in a private test copy. Each of the 36 published player observations and PNG hashes still matches its original. After recovering seven OS-evicted source files in the native runs, `live/restored.json` checks the actual public clock and every pixel in the recovered Ember 4 camera image.


## Prompt provenance

The inspector labels the accepted text when the journal contains the successful prompt or confirms that the first call succeeded. Some historical retries saved only the starting prompt and the model’s accepted reply. In those cases the inspector shows the attempt count and labels the missing retry wording. Rows without an attempt count use a neutral label. The side-by-side comparison applies the same rules to both calls.

`prompts/browser-check.json` and `prompts/initial-only.png` cover two original kickoff receipts from the native base recording. Ember 4 succeeded on its second attempt, Ember 2 on its first. A separately labeled controlled branch exercises a full archived retry string and the HUD comparison. Reproduce this with `node experiments/banner-run/league/verify-prompt-viewer.mjs`.

The real two-attempt Tide 7 recorder check opens in the ordinary viewer at `?replay=evidence/rematch-viewer/prompts/recorder-check.json.gz&journal=evidence/rematch-viewer/prompts/recorder-check-journal.jsonl.gz#seat=7&tick=1200&camera=seat`. The validation harness deliberately requested a second response. All 7,102 bytes shown under **Accepted prompt** matched the separately captured CLI input. The other eleven orders came from the original restart. This one-decision recorder trial is excluded from league matches. See `prompts/received-retry.json` for hashes and `prompts/received-retry.png` for the displayed retry suffix. The live native league examples in `prompts/native.json` were checked without overriding any network routes.

## Halftime writing

**Halftime team record → Inspect a writer’s halftime input** opens the original huddle image, the writer’s saved private note and recent orders, the recorded prompt and reply, the broadcast, and the contribution to the shared field note. Selecting a writer within that panel leaves the pitch, clock, and movement seat in place. **Open this writing decision** links directly to it. For example, the ends clip opens Ember 2’s writing at `?replay=evidence/matches/rematch-ends-clip.json.gz#seat=2&tick=1200&writing=1`.

The check in `huddle/browser-check.json` verifies the original PNG pixels, prior memory, model exchange and returned writing for all twelve jerseys in the native match. The writing inset appears in `huddle/desktop.png` and `huddle/mobile.png`. The same-tick movement receipt has a separate prompt, inbox and order. A missing file, different archive, different input or invalid image leaves the original huddle view unavailable. Reproduce the checks with `node experiments/banner-run/league/verify-huddle-viewer.mjs`.

## Before an order

The matched planning-window recordings start at 16.00 seconds. In the team arm, Tide 7 receives five current-pause broadcasts. In the private arm, Tide 7 receives none. The six messages already in its regular inbox are identical across arms. The two primary orientations, all six Tide jerseys, exact planning messages, private-note isolation and 390px layout are checked in `planning/browser-check.json`. The 3D pitch and the admitted planning messages appear in `planning/team-pitch.png`. Run `node experiments/banner-run/league/verify-planning-viewer.mjs` to reproduce the checks.

## Completed matches and comparisons

Each full match contains 60 decisions for each of 12 players over 120 seconds. The browser checks compare every jersey’s halftime movement input, displayed PNG, game prompt and reply against the original recorder. Each report includes a desktop and a narrow-screen check. [Base match](full-base/browser-check.json) · [Lead-pass match](full-lead/browser-check.json) · [Ladder match](full-ladder/browser-check.json).

| Recording | What to inspect |
| --- | --- |
| [First gap report](../rematch/bridge-delivery.gif) | At 22 seconds only one Tide 8 receives the first warning. At 24 both receive fresh reports. One runs west and the other places a plank and crosses east. [Both inboxes and orders](bridge-delivery/browser-check.json). |
| [The shared ladder](../rematch/natural-ladder.gif) | Ember 2 tags the ladder carrier at 8.05 seconds, takes the dropped tool and places a bridge at 20. Four players later stand on the bridge, including two opponents. [Full-match evidence](natural-ladder/full-check.json). |
| [Four- and six-step throws](range-match/browser-check.json) | Each film starts at 56 seconds. The carrier’s legal targets change from nine to thirteen. The recorded choices and printed rules are available for all 24 opening inputs. |
| [Two carriers at 78 seconds](carrier-duel/both-pitches-at-78.png) | A referee changes one runner’s order to a tag. Both Tide 8s reach (8,5) carrying the same banner. Only the natural match runs past 78 seconds. [Inputs, event times and final alternate frame](carrier-duel/browser-check.json). |
