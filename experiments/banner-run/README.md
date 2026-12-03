# Capture the banner

The full game runs six against six on a shared Minecraft pitch. Steal the opposing banner and carry it back to your pedestal. An opponent in its own half can intercept the runner. A teammate can take a handoff or pick up a dropped banner. Both sides keep their planks, routes and private memories across possessions.

[Open the twelve-player 3D replay](http://127.0.0.1:4191/banner-run/) · [Rules, timing and three annotated plays](league/README.md) · [Study results](league/RESULTS.md) · [Join in Minecraft](league/MINECRAFT.md)

## Play the return drill

From the repository root run `python3 experiments/banner-run/league/serve-replays.py` and open [the angled playtest](http://127.0.0.1:4191/banner-run/drill.html). Select **Next possession** after a return. On the second possession, switch the carrier policy to repeat the previous route, use its own sight alone, or use sight and the scout's radio. Changing policy restarts the same possession with the same terrain, inventory and guard. You can also override the route at a decision. The carrier can revise it again when new information arrives. The carrier's observation view shows only its last decision snapshot.

This four-player drill starts immediately after a steal and uses deterministic waypoint movement with block collisions. Its local sensor has a seven-block radius and checks wall occlusion in the horizontal plane. Sight is all-around. The scout and builder stay at their posts. The defender guards a crossing and switches on the next possession only after seeing a successful return across the other one. One plank is available for the sequence. The drill runs without a Minecraft server or model calls. Radio lines and responses are authored policies.
