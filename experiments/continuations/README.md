# Continuation experiments

These three pilots ask what survives a change of operator, tool, or brief. Each uses an existing application. The [research brief](../../docs/agent-simulation-research.md) describes the proposed studio benchmark, solo and swarm comparisons, and cases beyond games.

## Blender studio

Two separate GPT-6-Luna sessions authored real Blender Python. The layout artist supplied the motion and sent one written handoff to the camera artist. One fresh camera reviewer received the original camera prompt and source. Another received the same inputs plus five measured frames from the original shot. Each revision ran against a fresh copy of the same layout. The two editorial changes were withheld from the reviewers' measurements.

![First model cut and reviewed cut, rendered at the same frame](evidence/studio-review.png)

| Delivery | Approved move | Reversed move | Delayed move |
|---|---:|---:|---:|
| Baked keyframes, scripted control | 49/49 | 3/49 | 6/49 |
| Linked camera, scripted control | 49/49 | 49/49 | 49/49 |
| Model crew, first delivery | 8/49 | 7/49 | 5/49 |
| Model crew, self-review | 49/49 | 49/49 | 49/49 |
| Model crew, review with measurements | Build failed | Build failed | Build failed |

Each number counts frames with the projected product bounds centered within 4% of the horizontal midpoint, entirely within the 5% margin, in front of the camera and filling 58–76% of image height. The measured reviewer referenced an unimported `Matrix`. The samples, native scripts, prompts, handoffs, token usage and error are in [studio.json](evidence/studio.json). The score covers framing of the known asset. The program has no independent aesthetic grade or general protection against artists altering the judge's reference geometry.

From the repository root, using Blender 4.5 and a C++-free setup for this case:

```bash
E=experiments/continuations
B=/Applications/Blender.app/Contents/MacOS/Blender
D=runs/relief/studio
bash "$E/setup.sh" studio
"$B" -b --factory-startup --disable-autoexec --python-exit-code 1 \
  -P "$E/studio/shot.py" -- demo "$D/WaterBottle.glb" "$D" --renders
```

Open `brief.blend` from that output directory to work as the next artist. Save an edited scene as `submission.blend`. The grader reloads that file before every layout change. It changes only the subject's local X animation.

```bash
"$B" -b --factory-startup --disable-autoexec --python-exit-code 1 \
  -P "$E/studio/shot.py" -- grade "$D/submission.blend" "$D/submission-review" --renders
```

To commission fresh scripts, run `node "$E/studio/commission.ts" "$D/new-crew"` with the repo's configured Codex client. To assemble a local trusted submission, open the brief headlessly and pass the layout script, camera script, then `studio/save.py` using Blender's `-P` flag in that order. Pass the output scene after `--`. Grade the first submission under `new-crew/dailies`, then run `node "$E/studio/commission.ts" "$D/new-crew" gpt-6-luna --review`. Each newly generated Python file is a native program. The recorded pilot inspected scripts before running them locally. The model client never receives the holdout scores.

The product is Microsoft's CC0 WaterBottle, fetched at a fixed revision and verified by SHA-256. [Source asset and credits](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea/Models/WaterBottle)

## Lux S2 colony takeover

Four 64×64 matches were generated with the published NeurIPS winning C++ policy playing both sides. Each fixture records the real actions from setup to tick 200, with a handoff at tick 100. The auditor reconstructs the colony, including in-flight robot queues, using the upstream engine. For the live study an independent champion process saw the original observation history before taking over the opposing seat. It reacted to the new branch. All four unmodified incumbent runs reproduced the recorded terminal public-state hash. [Lux S2](https://github.com/Lux-AI-Challenge/Lux-Design-S2/tree/v3.0.1) · [Champion source](https://github.com/ryandy/Lux-S2-neurips-public/tree/ecd6d6a9b565328d5665860b186540f892366bdb)

```bash
E=experiments/continuations
P=runs/relief/venv/bin/python
bash "$E/setup.sh" s2
"$P" "$E/audit.py"
"$P" -m unittest discover -s "$E" -p 'test_*.py'
```

The setup uses uv, Python 3.11, and a C compiler for vec-noise. It installs dependencies under the ignored runs directory. The auditor replays four original matches and all 25 recorded continuations, independently checks every recorded branch outcome against game state, and compares the terminal SHA-256 of the canonical full Lux observation. See the [action archive](evidence/s2-branches.json.gz) and [model decision journal](evidence/s2-model.jsonl). A state digest verifies replay consistency. It cannot authenticate authorship or prove a policy had no out-of-band access.

**Write a player.** Import `serve`, `Turn`, and `Reply` from [sdk.py](sdk.py). Supply a stateful callable. The transport is newline-delimited JSON over stdin and stdout, so another language can use the same interface. The input contains the native player-visible board, units, queues, a derived factory panel, the current tick, role and previous peer message. A reply contains a dictionary of native Lux orders and an optional 256-byte message. An omitted unit continues its pending actions. Each process gets its own memory. Both seats see the same board, and the host merges their disjoint writes after both reply. These are trusted local policy processes. A sealed ranking of untrusted agents would require policy isolation and private fixtures.

```bash
"$P" "$E/arena.py" play "$E/fixtures/seed1.json.gz" \
  --works "python3 $E/example_crew.py" --fleet "python3 $E/example_crew.py" \
  --opponent coast --trace runs/relief/example-team.json
"$P" "$E/arena.py" verify "$E/fixtures/seed1.json.gz" --trace runs/relief/example-team.json
```

The [example crew](example_crew.py) requests ice for its lowest-stock factory and unloads adjacent carriers. Use `--solo "python3 $E/example_crew.py"` to give both write rights to one process. `--tail N` disables new candidate orders for the final N ticks while the opponent continues acting. Invalid seat ownership raises an error. Engine-level feasibility, queue costs, resource transfers and movement resolve in Lux.

To rerun the six scripted arms against a live opponent:

```bash
bash "$E/setup.sh" champion
C=runs/relief/champion/build/agent.out
"$P" "$E/study.py" --champion "$C" --out runs/relief/study-repeat
```

The factorial retains or withholds the incumbent's factory commands and fleet commands. Two additional arms give a simple irrigation rule factory control with fleet supervision on or off. The split-incumbent arms isolate **control rights**. The native incumbent still computes its joint plan. They do not establish an advantage for independent reasoning agents. Final lichen, surviving factories, water, and new ice can disagree. Extending the horizon and charging for deferred costs are necessary before interpreting a 100-tick improvement as stronger play.

## Lux S3 field report

A scouting pilot records relic **locations actually seen** in its first match. After ships respawn, the same fresh pilot plays match two with a correct report, a blank one, or a copy displaced by half the map on both axes. It can discover sites in every arm. Both the immutable native state and PRNG key are restored at the handoff. The opponent keeps the same first-match knowledge and reacts to each branch. No hidden scoring tiles or evaluator state enter the policy.

```bash
bash "$E/setup.sh" s3
runs/relief/s3-venv/bin/python "$E/season3.py" --seeds 8 --out runs/relief/season3.json
```

[Eight paired cases](evidence/season3.json) record the initial public sightings, fork digest, tick-25 points, points immediately before the match reset, and the official second-match win. Seed 5 yielded an empty scout report, so all three branches should agree. Seed 8 is the more interesting failure. Correct notes led 1–0 at tick 25, then the blank-report pilot had 81 points before reset to the informed pilot's 24 and won the match. The pilots spread ships around known relics using a fixed rule. They never infer the hidden scoring pattern. This pilot describes the value of coordinates to that particular strategy. [Official S3 rules](https://github.com/Lux-AI-Challenge/Lux-Design-S3/blob/c6d1e665d12a467b299fb586b3f876e47847746b/docs/specs.md)
