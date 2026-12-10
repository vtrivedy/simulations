# Simulations

This repo holds deterministic multi-agent simulation worlds built to test how AI models cooperate, negotiate, write rules, and handle hidden information.

Simulations come with:
- **Replay:** Every match runs from a fixed random seed. Replaying the recorded moves reproduces the exact final hash.
- **Interactive viewer:** Every simulation ships with a local browser viewer to step through turns, messages, and private deals.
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
