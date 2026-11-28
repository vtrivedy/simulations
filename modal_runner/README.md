# GridWorks Modal Runner

Reproducible Modal cloud execution for all GridWorks tests, parallel Monte Carlo baseline sweeps, and real multi-agent **GPT-6-Luna (`gpt-6-luna`)** evaluations.

## Image & Security Model

- Base image (`gridworks-eval`): Debian Slim (Python 3.12) + Node 22 LTS + Bun + pinned `@openai/codex@0.172.0`.
- **Zero leaked credentials**: `~/.codex/auth.json` is NEVER baked into image layers, NEVER committed to git, and NEVER printed. For Codex-backed tasks (`smoke`, `eval`), `modal_app.py` reads local `~/.codex/auth.json` at invocation time and injects it via an ephemeral `modal.Secret.from_dict(...)` into a `0600` temp `CODEX_HOME` inside the container, stripping the secret env var from child processes and deleting the temp directory on exit.

## Commands

### 1. Codex + GPT-6-Luna Smoke Test (Single + Parallel)
```bash
modal run modal_runner/modal_app.py --task smoke
```

### 2. Full Engine + Harness Test Suite on Modal
```bash
modal run modal_runner/modal_app.py --task test --suite all
```

### 3. Parallel N-Seed Scripted Baseline Sweep (via `.map()`)
```bash
modal run modal_runner/modal_app.py \
  --task sweep \
  --policy coop \
  --mode coop \
  --scenario mixed \
  --num-seeds 50 \
  --seed-start 1
```
Supports comma-separated policies (`--policy random,greedy,coop,strategic`) to sweep all baselines in one parallel Modal fan-out, and `--dynamics-json '{"publicReputation":true,"congestionPricing":true}'` for controlled A/B experiments.

### 4. Real Multi-Agent GPT-6-Luna Eval on Modal (via `.map()`)
```bash
modal run modal_runner/modal_app.py \
  --task eval \
  --model gpt-6-luna \
  --reasoning-effort low \
  --mode coop \
  --scenario mixed \
  --seeds 1,2,3 \
  --max-ticks 180 \
  --window-ticks 15
```
For Arena mixed rosters (e.g., Luna 6 vs scripted bots):
```bash
modal run modal_runner/modal_app.py \
  --task eval \
  --mode arena \
  --seeds 1,2,3 \
  --roster-json '{"west":"luna","central":"luna","north":"strategic","east":"coop","south":"greedy"}'
```
All JSONL traces (`gridworks.v1`) and 95% Student-t CI summary reports are written locally under gitignored `runs/`.
