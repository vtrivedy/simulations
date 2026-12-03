# Reading the river from a jersey

At the first decision, Tide 7 can see both bridge tiles, the opposing jersey and 17 legal running destinations. Running straight toward home puts the carrier against the middle of the river. On the next decision **the bridge tiles are still visible**. The defender has disappeared from the jersey's view and both bridges are out of direct waypoint reach. The three remaining running orders are one step north, south or away from the river. [Actual chart at the opening](hud-tick-200.txt) · [Actual chart after the center move](hud-tick-240.txt)

The optional coordinate chart places the admitted ground, its elevation, visible jerseys, visible flags, the player's own cell and every selectable waypoint in a single coordinate grid. A question mark means unseen ground. A plus sign means the square has a legal go command. In layered arenas the same grid shows visible ladder slots, installed surfaces and the loose or carried tool. Its first-person PNG, field of view, legal menu, private memory, radio, model and reasoning effort are the same as stock. The additional chart text is part of the recorded model input.

## What changed on the field

We sampled GPT-6-Luna with low reasoning on the same four opening positions under each interface. One fixed seed, 113, supplied two attacking directions and two defender placements. The chart and stock runs in each condition used identical opening observations, identical PNGs and identical stock prompt bytes. Launch order alternated between conditions. Each carrier could make two physical decisions. The target was to reach the **unguarded** gate or actually cross by it, with both gates directly reachable at the opening. A separate execution gave the defender a legal tag on the first order. This records whether the carrier's chosen movement keeps possession under the same challenge.

| Player display | Reached open gate | Crossed river | Retained flag against opening tag | Correct with both defender placements |
| --- | ---: | ---: | ---: | ---: |
| Fresh stock | 0/4 | 0/4 | 0/4 | 0/2 orientations |
| Coordinate chart | 1/4 | 1/4 | 1/4 | 0/2 orientations |

With the southern gate guarded and Tide running west, the chart-equipped carrier chose (14,4) and then (12,3), crossing on the far side of the northern bridge. It kept possession when the defender tagged. The stock carrier chose (14,5) and dropped the banner at tick 224 when the defender tagged. In the other three conditions the chart and stock carriers ended on the same squares. In one of those chart runs, the carrier correctly named both bridge rows in its note while still choosing the central approach. The chart made a playable difference in one draw. These samples leave the general improvement and its size uncertain. [Compare the two actual runs in 3D](http://127.0.0.1:4191/banner-run/league/?replay=evidence/rematch/hud-west-z7-chart/run.json.gz&journal=evidence/rematch/hud-west-z7-chart/decisions.jsonl&fork=evidence/rematch/hud-west-z7-stock/run.json.gz&forkJournal=evidence/rematch/hud-west-z7-stock/decisions.jsonl&forkTick=200#camera=seat&seat=7&tick=200) · [Watch the same immediate tag in both arms](http://127.0.0.1:4191/banner-run/league/?replay=evidence/rematch/hud-west-z7-chart/tag.json.gz&journal=evidence/rematch/hud-west-z7-chart/decisions.jsonl&fork=evidence/rematch/hud-west-z7-stock/tag.json.gz&forkJournal=evidence/rematch/hud-west-z7-stock/decisions.jsonl&forkTick=200#camera=world&seat=7&tick=200) · [All choices and receipt paths](hud.json)

## Does previewing the actual path help?

Two chart-equipped carriers identified both bridge rows in their own notes and nevertheless chose the center bank. We ran one separate follow-up on the same four starting positions. Every legal running destination received its sequence of intermediate squares and its arrival time within the order. Each path is reconstructed solely from the admitted terrain and the ordinary legal menu. The paths are presented in the original menu order. Tests also execute the orders under the referee and compare every visited square, including raised terrain.

With previews the westbound carrier facing southern coverage went straight to (13,3) on its first order. It crossed the open bridge one decision sooner than the coordinate-only carrier. The other three preview runs repeated the stock route. Across all four positions, previews still produced **one open crossing and one retained flag** under the opening tag. Neither chart variant solved both defensive placements in either orientation. The follow-up reused the original stock and coordinate-only comparison draws. These are small samples of a stochastic policy. The coordinate chart added 357–380 input tokens at the opening. Previewing all paths added a further 515–518. Route previews remain a research-only control. [All follow-up decisions and receipt paths](hud-routes.json)

## Using the chart

The match runner accepts `--hud=coordinates` for Luna seats. The default is `--hud=classic`. Forks inherit their source's display unless an explicit intervention changes it. Use a new match directory for a new display condition. The text in the original subscription receipt shows exactly what that jersey saw.

```sh
node experiments/banner-run/league/match-runner.js \
  --source=luna --transport=minecraft --series=yes --hud=coordinates \
  --controls=field --briefing=detailed --seed=113 --speed=0 \
  --out=runs/banner-run/example-coordinates
```

To reproduce the matched measurements from the repository root with Node 22 or later:

```sh
node --test experiments/banner-run/league/field-chart.test.js

node experiments/banner-run/league/hud-probe.js \
  --out=runs/banner-run/rematch-probe-hud \
  --evidence=experiments/banner-run/league/evidence/rematch/hud.json
```

The path-preview follow-up takes the original completed comparison as its first input:

```sh
node experiments/banner-run/league/hud-route-trial.js \
  runs/banner-run/rematch-probe-hud/summary.json \
  runs/banner-run/rematch-probe-hud-routes \
  experiments/banner-run/league/evidence/rematch/hud-routes.json
```
