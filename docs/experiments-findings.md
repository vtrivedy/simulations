## Findings & caveats (hand-written by `infra`; numbers above are auto-generated)

**Setup.** Paired seeds (`1..50` scripted, `1..5` Luna), `--scenario mixed`, 5 regions, 180 ticks / 15-tick windows, `gpt-6-luna` at `reasoning_effort=low`. Engine `6e24979` + prompt `9d30fa9`/imbalance line. All 40 Codex-backed episodes completed with 0 harness fallbacks and 0 invariant violations. (First attempt of `expB`/`expC` arena Luna runs hit a harness bug: Modal reuses containers across `.map()` inputs and the first call had popped the secret env var; fixed in `modal_app.py` and the two arms were re-run in full.)

**Scripted sweeps (n=50, mode-independent).** Scripted bots ignore `mode`, so `coop` and `arena` sweep rows are identical; they differ only in the scoring lens. Bots also do not read `publicReputation`, bounties, or imbalance prices, so treatment deltas for them are purely mechanical:
- `expC` (imbalance pricing) moves credits (`8.2k–12.4k` cr/episode transferred, zero-sum) without changing survival, trades or coopScore, as expected for bots that never forward-contract. It is a pure redistribution for non-adaptive agents.
- `expB` (carbon + congestion + wear) hurts the `coop` bot (survival `50%→42%`, coopScore `49.8→42.6`) via higher fossil cost, but the 95% CIs overlap (±14 pts survival). Treat as suggestive only.
- `expA` shows no consistent effect on bots (`strategic` +3.8 coopScore, `coop` −1.3, both within CI).

**Real Luna (n=5/arm).** Differences between arms are NOT statistically distinguishable at this sample size (survival CI up to ±55 pts). What is solid:
- Luna is clearly worse than the best scripted bots in `coop`: `0/5` survive the control arm vs `50%` for `coop`/`strategic` bots (n=50). Most Luna blackouts happen in the first storm window (agents react to falling frequency but under-commit reserves and don't pre-position crews).
- After the engine expiry fix and prompt clarification, Luna's offers actually clear: control arm `9 / 38` posted offers were accepted (previously `1 / 12` expired unseen). Trade counts are still low (`0.6–1.2` per episode vs `8` for bots).
- Mutual aid stays at `0` crew-ticks in every Luna arm, including `expA` (`+800 cr` bounty). Agents mention reliability in notes but never dispatch a crew across regions; this is the clearest failure to ask the next prompt/dynamics iteration about.
- `expC`: the only run where a note references the surcharge is `expC/eval_arena/seed_2`, `op-south` at tick 0 ("use gas + battery now ... reduce exposure to low-frequency imbalance surcharge"). Imbalance transfers do occur (`~1.0e4` cr/episode) but we see no evidence of agents forward-contracting to avoid them; note `trades` fell in arena (`0.6→0.2`).
- `expB`: agents note carbon tax in dispatch reasoning ("gas 18 + carbon tax", "avoid extra contracted imports/congestion") but dispatch stayed gas-heavy; arena blackout rate `5/5` in this arm.

**Suggested next experiments (not run).** (1) 20+ paired seeds per arm to resolve the Luna effects; (2) `reasoning_effort=medium` vs `low`; (3) mixed rosters (`--roster-json`) with 2 Luna + 3 scripted bots to see whether Luna free-rides on bot reserves; (4) an observation-level hint for who has idle crews so mutual aid is discoverable without remote observation.
