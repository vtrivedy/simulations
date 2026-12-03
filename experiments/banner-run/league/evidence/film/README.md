# Replay verification

Each numbered pair contains a browser screenshot and the measurements taken from the same browser session. Runs 01–03 use a hand-authored twelve-seat fixture for repeatable occlusion and message timing. Run 04 uses a complete engine rollout with twelve deterministic policies. Run 05 uses the first ten recorded decisions per seat from the actual seed-113 Luna match.

| Run | Change | Browser observation |
| --- | --- | --- |
| 01 | Render team identity and both movable banners | The old renderer painted four uniform colors and zero banner-colored pixels. The same 12 players now render in two colors, with both banner colors visible. |
| 02 | Give a seat its recorded first-person view | An unseen opponent moved between two decisions. The original pitch changed between those times. The seat frame now stays pixel-identical while the clock advances, and exposes the recorded private inbox and observation. |
| 03 | Check a causal fork at the decision boundary | The viewer paired two matching files and showed the command and inbox difference. Displacing one defender at the same tick and seed made the viewer reject the pair. Current recorder files also have a hash of the complete pre-action world and private seat memories. |
| 04 | Seek to the first saved frame containing a selected event | On seed 11, 93 of 96 jumps initially showed a field snapshot earlier than the selected event. All 96 now show the corresponding field update. Exact event time remains in the caption even when a later camera sample displays it. |
| 05 | Use the exact jersey IDs from agent radio and model pictures | The initial viewer renamed all twelve jerseys. Its narrator showed “Tide 4” above an actual transmission from seat 9. All twelve names now match the model input. |

## Seed 113 Luna crossing

The full run ended 0–0 at tick 2400. The event log records three steals, three dropped banners, three returns and 35 tags. At 6 seconds Ember 3 orders a plank at (12, 7) and at 10 seconds it orders a second at (13, 7). Tide 9 sees the builder and orders a plank at (14, 7) at 12 seconds. The game completes that route at 14 seconds. At tick 321, exactly 16.05 seconds, Tide 9 tags Ember 3 on (14, 7).

[Three pitch frames](crossing.png) show the timeline and both players’ actual radio. [The camera comparison](sight.png) pairs the field with the original PNG attached to Tide 9’s model call at 12 seconds. [The browser check](luna113/browser-check.json) compared all twelve rendered POVs at 60 game seconds to both the admitted observations and the original attached PNGs. Every pixel, prompt, reply and displayed jersey matched. The verifier’s optional fourth argument is the original run directory containing the receipts and PNGs. A second browser check covers the shorter matched Luna radio fork in `luna-fork-check/`.

## Seed 22 handoff

The archived pair contains deterministic scripted policies from the engine iteration in use when the recordings were made. It is a selected teaching example. Ember 5 sends “Ready for handoff” at tick 320. At tick 360, Ember 3 orders a pass to Ember 5. The referee records the pass and a tag on the passer at tick 361. Starting the alternate match at tick 360 from the identical complete state and withholding all inboxes changes the carrier's command to run. The tag then drops the banner. The scores finish 3–2 and 2–3. The treatment affects all team messages after the fork, so the final score change cannot be attributed to that single pass.

The viewer manifest supplies three named moments. `radio-on.json.gz` holds the full match, and `inbox-muted.json.gz` holds the alternate continuation. `browser-check.json`, `desktop.png` and `mobile.png` come from the public viewer with that pair. The check opens all twelve seats and compares every RGBA byte and the displayed observation against the source data.

From the repository root, with Google Chrome installed, start an HTTP server:

```sh
python3 -m http.server 4191 --bind 127.0.0.1 --directory experiments
```

In another terminal, run:

```sh
node experiments/banner-run/league/verify-viewer.mjs \
  'http://127.0.0.1:4191/banner-run/league/?replay=evidence/film/radio-on.json.gz' \
  experiments/banner-run/league/evidence/film
```

Set `CHROME_BIN` to a Chromium executable to test with a different browser install. The viewer accepts JSON or gzip. A manifest entry can include `{file,label,fork,forkTick,treatment,journal,moments}`. The journal accepts the adapter's JSONL or gzipped JSONL. The model inspector requires both the observation and output action in a successful journal row to match the corresponding seat and decision in the replay.
