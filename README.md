# simulations

High-fidelity simulation environments and evaluation harnesses for testing frontier AI agents on long-horizon planning, multi-agent coordination, programmatic control, and emergent systems reasoning.

## Inspiration

This project draws from the sharpest design lessons of three modern simulation benchmarks:

- **[RuneBench](https://maxbittker.github.io/runebench/)** — Programmatic control (`rs-sdk` TypeScript snippets), wiki/knowledge foraging, automated harness co-evolution, and anti-grind scoring (peak XP rate over a rolling window rather than raw totals).
- **[KradleBench](https://www.kradle.ai/bench/methodology)** — Live, dynamic multi-agent 3D worlds evaluated across 5 dimensions (Collaboration, Economy, Conflict, Logic, Creativity) with code-as-action primitives, real-time pressure, and human baselines on the same leaderboard.
- **[Overcooked-Bench](https://www.turinggames.ai/evals/overcooked-bench)** — Decentralized 4-agent swarms with private notes, tick-windowed communication/planning cycles, engine-handled low-level pathfinding, and statistically rigorous scoring (% of theoretical optimal with 95% confidence intervals).

## Current Status

We are in the **world design & architecture brainstorming phase**.

- See [`docs/brainstorm.md`](docs/brainstorm.md) for the comparative teardown, candidate world concepts, and proposed shared architecture.
