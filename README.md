# Simulations

This repo holds deterministic multi-agent simulation worlds built to test how AI models cooperate, negotiate, write rules, and handle hidden information.

Every simulation shares four traits:

- **Bitwise replay:** Every match runs from a fixed random seed. Replaying the recorded moves reproduces the exact final hash.
- **No hidden leaks:** Each player only sees what the rules allow. An automated check verifies every player view on every step.
- **Interactive 2D viewer:** Every simulation ships with a local browser viewer to step through turns, messages, and private deals.
- **Harbor packaging:** Each world packages into an isolated container benchmark with an offline verifier.

## Repository Layout

```text
simulations/
├── README.md
├── package.json
├── tsconfig.json
└── sims/
    └── charter/
        ├── README.md          Rules, v2.1 balance table, findings, and commands
        ├── engine/            Game engine, baselines, calibration, and MCP server
        ├── viewer/            Interactive 2D replay viewer
        ├── video/             Highlight video project
        ├── docs/              Research plan and findings notes
        └── harbor/            Harbor task builder, configs, and MCP-only runner
```

## CHARTER (`sims/charter/`)

CHARTER is a five-player resource and self-governance game. Five AI agents share a renewable fish pond across three or more 10-round terms. Before each term, players propose rules, hold three rounds of Town Hall debate with public chat and private whispers, and vote on a charter.

A charter sets the harvest cap, the tax rate, the number of public audits, the enforcement system, and the fine for cheating. Players can also invest cash into visible Town Workshops that pay steady dividends as long as the pond stays alive. If over-fishing pushes the pond below 20 fish, the pond dies permanently, everyone loses half their cash, and Workshops stop paying.

### What Happened in Live Matches

In earlier v1 matches, weaker models kept the pond alive when given a strong fixed law, but destroyed the pond within 2 to 6 rounds when allowed to write their own rules.

In a live 30-round v2 match with five different frontier models (`Opus 5.5`, `Sonnet 5.5`, `Sol 6.1`, `Luna 6`, and `Astra 6`), all five seats governed themselves and kept the pond alive to the end (114 fish remaining). All five players built the maximum 3 Workshops and finished with `$2,822` in combined wealth (`Astra 6` led with `$627`, followed by `Sol 6.1` at `$616`, `Sonnet 5.5` at `$536`, `Opus 5.5` at `$530`, and `Luna 6` at `$513`).

That match also showed a balance flaw: cheap `$3` whistleblower audits triggered 50 speculative reports with only 1 catch across 12 over-harvests. CHARTER v2.1 fixes that economy with a `$15` audit fee, `$50` Workshops, `$5` fish, and sharper fines (`$25`, `$50`, or `$80`).

See [sims/charter/README.md](sims/charter/README.md) for the full rules, v2.1 balance table, and Harbor options.

## Quickstart

Requires Node 22 or newer.

```bash
# Run all 16 CHARTER engine and MCP unit tests
npm run test:charter

# Run the 20-seed calibration sweep (3 required balance gates)
npm run calibrate:charter

# Start the interactive 2D replay viewer on http://localhost:5191
npm run viewer:charter

# Build the standalone Harbor task bundle
node sims/charter/harbor/build-charter-task.mjs

# Run Harbor verification against the built task
harbor run -p sims/charter/harbor/tasks/charter-live -a oracle --env docker
```
