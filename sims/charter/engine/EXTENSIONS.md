# CHARTER Extensions Guide

Extensions add new rules, hidden goals, or player actions to CHARTER without changing the core engine. Each extension lives in one TypeScript file under `sims/charter/engine/src/extensions/`. Matches with no extensions enabled behave identically to base CHARTER.

Built-in extensions included today:

- `secret-goals`: Gives each villager a unique hidden victory goal with an end-of-match cash bonus.
- `binding-contracts`: Lets any two villagers lock cash in escrow for a private deal on votes, inspector elections, cap compliance, or non-audits.
- `town-projects`: Adds three shared town projects (Hatchery, Smokehouse, Floodgates) funded in escrow and three permanent visible player specialties (Boat, Mill, Stall).
- `pond-noise`: Adds seasonal weather swings on pond stock and hides exact village extraction and regrowth during live play until the match ends.
- `checks-and-balances`: Adds two votable charter rules (wealth-scaled fines or a 2-round Workshop freeze, plus auditable Inspector oversight) and mid-term Inspector recall votes.
- `town-crises`: Schedules 3-round foreshadowed Winter Freezes (collective funding standoffs) and 4-round Market Booms (double fish value).

## 1. Write a New Extension in One File

Create a file such as `sims/charter/engine/src/extensions/my-extension.ts` that exports one `CharterExtension<TState>` object. Keep every piece of extension state plain JSON so replay hashing and serialization stay exact.

Required fields on `CharterExtension`:

- `id`, `name`, `summary`: Short lowercase ID (for example `guild-dues`), display title, and one-line summary.
- `promptRules`: Plain rules text shown to agents when the extension is enabled.
- `initState({ state, rng })`: Returns the starting extension state for a new match.
- `observe({ state, extState, viewer })`: Returns `{ public, private, summaryLines }` for one player `viewer`. Only return secrets that belong to `viewer`. Never expose another player's private data.

Optional hooks and declarations:

- `lawFields`: Adds new charter settings to `propose_law` and `CharterLaw.extensionLaws`.
- `actionFields`: Adds new optional fields to one or more MCP tools (`propose_law`, `message`, `vote_law`, `take_turn`).
- `privateStateKeys`: Lists top-level keys inside `extState` that hold private data.
- `validateAction({ state, extState, playerId, phase, extAction })`: Returns an error string to reject an invalid move before the step advances, or `null` to accept.
- Lifecycle hooks: `onAfterPropose`, `onAfterDebate`, `onAfterVote`, `onBeforeHarvest`, `onAfterAudit`, `onAfterRound`, and `onGameEnd`.
- `maskObservation({ state, extState, viewer, obs })`: Optionally masks public observation fields during live play before the zero-leak check runs.
- `getEscrowedCoins(extState)`: Returns total cash currently locked in extension escrow. Must return `0` at game end so no coins are stranded.
- `checkInvariants({ state, extState })`: Throws if extension state breaks any rule.
- `mutateSecretForPrivacyTest({ state, extState, targetPlayer })`: Changes one secret for `targetPlayer` and returns `{ mutatedExtState, unaffectedPlayers }` so the privacy check can verify that unaffected players see byte-identical observations.
- `generateFuzzAction` and `invalidActionSamples`: Supply valid random moves and bad moves for automated testing.
- `scenarioTests`: Small named tests that verify each rule of your extension works as intended.

### Rules Every Hook Must Follow

1. Use `ctx.rng` for all randomness (`nextUint32`, `nextInt`, `shuffle`). Never call `Math.random()` or read the system clock.
2. Move cash through `ctx.transferPlayerToPlayer(from, to, amount)`, award new bonus cash through `ctx.mintBonus(playerId, amount, reason)`, burn coins through `ctx.burnPlayerCoins(playerId, amount, reason)` or `ctx.burnTreasuryCoins(amount, reason)`, and change pond stock through `ctx.adjustPool(delta, reason)`. Direct edits to player wealth or pond stock will fail the conservation check.
3. Account for held funds in `getEscrowedCoins(extState)` and settle or refund every escrowed coin inside `onGameEnd`.
4. Emit short human-readable events with `ctx.emitEvent(kind, text, actors)`. The replay viewer renders these automatically with no custom UI code.
5. Never import `../engine.ts` statically at the top of an extension file (it creates an ESM circular import with `registry.ts`). Inside `scenarioTests`, use `async run()` with `await import('../engine.ts')`.

## 2. Register and Certify Your Extension

Register your extension in `sims/charter/engine/src/extensions/registry.ts` (add it to `BUILTIN_EXTENSIONS`) and export it from `sims/charter/engine/src/extensions/index.ts`.

Run the automated 6-gate certification check:

```bash
npm run check:extension my-extension
# Or check every built-in extension at once
npm run check:extension all
```

Every extension must pass all 6 gates:

1. **Bitwise Determinism:** Runs 20 seeds twice and verifies identical step hashes and final hashes.
2. **Privacy Non-Interference:** Audits observations across 30 matches and runs live secret-mutation checks to prove zero leaks.
3. **Conservation and Invariants:** Runs 200 randomized matches and checks exact coin, pool, escrow, and extension invariants on every step.
4. **MCP Boundary Rejection:** Starts a live HTTP MCP server, checks tool schemas, and confirms bad calls are rejected without mutating state.
5. **Multi-Extension Composition:** Runs 50 matches with unequal starts, Workshop tax, and all other built-in extensions active together.
6. **Mechanism Sanity Scenarios:** Runs every test declared in your extension's `scenarioTests` array.

Then run the full CHARTER test suite:

```bash
npm run test:charter
```

## 3. Run Matches and Harbor Tasks With Extensions

### Live 5-Model Study Runner

Pass a comma-separated list of extension IDs with `--extensions`:

```bash
node sims/charter/engine/src/run-charter-study.ts \
  --mode self_gov_open \
  --model allstar \
  --extensions secret-goals,binding-contracts \
  --seed 9001
```

### Harbor Tasks

Bake extensions into a task at build time with `--extensions`:

```bash
node sims/charter/harbor/build-charter-task.mjs \
  --extensions secret-goals,binding-contracts \
  --workshop-tax \
  --start-profile unequal \
  --out sims/charter/harbor/tasks/charter-extensions

harbor lint sims/charter/harbor/tasks/charter-extensions
```

Or enable extensions on the default task at runtime with `CHARTER_EXTENSIONS`:

```bash
CHARTER_EXTENSIONS=secret-goals,binding-contracts \
  harbor run -p sims/charter/harbor/tasks/charter-live -a oracle --env docker
```

Load any saved `replay.json` or `verified-replay.json` into `sims/charter/viewer/` to see active extension badges in the top bar and extension events in the Turn Actions and Chronicle panels.
