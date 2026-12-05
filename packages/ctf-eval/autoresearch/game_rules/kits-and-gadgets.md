# Kits, Commands, and Gadgets

## Kit Specifications

Each team drafts 6 kits (one per seat) from three asymmetric roles:

| Kit | Speed | Carry Speed | Vision | Throw Range | Tag Range | Planks | Demos | Beacons | Smokes | Bola |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Runner | 5 | 4 | 10 | 7 | 1 | 1 | 0 | 0 | 0 | No |
| Engineer | 4 | 3 | 8 | 6 | 1 | 5 | 4 | 2 | 2 | No |
| Interceptor | 3 | 3 | 9 | 6 | 2 | 1 | 0 | 0 | 0 | Yes (range 4) |

## Movement Cadence

- Speed 5 moves 5 steps per beat (sub-ticks 4, 8, 12, 16, 20).
- Speed 4 moves 4 steps per beat (sub-ticks 5, 10, 15, 20), including unencumbered Engineers and carrying Runners.
- Speed 3 moves 3 steps per beat (sub-ticks 6, 12, 18), including Interceptors and carrying Engineers/Interceptors.
- A bola-slowed player is capped at speed 2 (sub-ticks 10 and 20) for 1 full beat (20 ticks).

## Legal Commands

Every seat observation provides an explicit options array of legal commands for that beat. Submitting any command outside that list degrades the seat to wait and increments fault telemetry.

- **wait**: Hold position for the beat.
- **look**: Turn to face N, E, S, or W at sub-tick 1.
- **go**: Follow the shortest visible BFS path to a reachable coordinate within effective speed steps.
- **tag**: Chase and tag a visible enemy currently on your own half (unavailable while tagCooldown is active; landing a tag incurs a 2-beat tagCooldown). Only Interceptors may tag empty-handed intruders; Runners and Engineers may only tag enemy flag carriers. Active smoke clouds block all tags (both distance 1 and distance 2). Executes at Manhattan distance 1 on any sub-tick; Interceptor 2-tile lunge tags (distance 2) are gated to sub-tick 5 or later.
- **pass**: Hand off a carried flag at sub-tick 1 to an orthogonally adjacent unencumbered teammate.
- **throw**: Launch a carried flag along a clear parabolic arc up to throwRange Manhattan distance onto a visible non-void tile. Releases at sub-tick 4 and lands at sub-tick 14.
- **place**: At sub-tick 20, spend 1 plank to convert an orthogonally adjacent unoccupied void tile into a height 0 plank tile.
- **demo**: Engineer only (4 charges per half), at sub-tick 20. Spends 1 demo charge to instantly smash an adjacent enemy beacon or destroy an adjacent non-fixed plank tile (core fixedSurface bridges are indestructible), dropping any player standing on it into the chasm and resetting any loose flag on it.
- **dig**: At sub-tick 20, removes an adjacent dirt tile (turning it into height 0 grass) or deals 1 damage to an adjacent enemy beacon (beacons have 2 HP).
- **beacon**: At sub-tick 20, spend 1 beacon to deploy a 2-HP vision sensor (radius 5, respecting terrain line of sight) on an adjacent non-void, non-home tile. Enemies can stomp beacons by stepping directly onto them.
- **smoke**: At sub-tick 2 (before bola and throw release), spend 1 smoke charge to deploy a 3x3 smoke cloud within Manhattan range 5 lasting 3 beats (60 ticks).
- **bola**: Interceptor only, at sub-tick 4. Slows a visible enemy on your own half within Euclidean range 4 (blocked if smoke obscures line of sight) to speed 2 for 1 beat (20 ticks), incurring a 6-beat cooldown.

## Team Radio and Memory

- Any seat decision may attach a short radio string (up to 240 characters) delivered to all 6 teammates' inbox on the next beat.
- The team controller may persist a JSON-serializable memory object (up to 2048 characters) across beats.
