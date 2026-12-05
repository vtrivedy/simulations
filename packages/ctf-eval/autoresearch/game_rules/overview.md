# Overview and Arena Geometry

## Teams and Symmetry

- Two teams compete: Ember (team 0, seats 0 through 5) and Tide (team 1, seats 6 through 11).
- The arena is 48 tiles wide (x from 0 to 47) and 24 tiles deep (z from 0 to 23).
- Every generated map has exact 180-degree rotational symmetry around the arena center. Side 0 owns x from 0 to 23 with its home pedestal at (3, 11). Side 1 owns x from 24 to 47 with its home pedestal at (44, 12).
- A central chasm spans columns x = 22 through x = 25 across every map family, spanned by two indestructible core bridges plus destructible secondary plank crossings and 1-plank shortcut gaps.

## Map Families

1. **twin_bridges**: Wide twin flank bridges plus a mid-lane bridge and a center express crossing with a 1-plank gap at z = 11 (mirrored at z = 12). Includes elevated rock/grass lookouts and destructible dirt walls.
2. **high_ridge**: Elevated central spine ridges (height 1) with height 2 sniper perches, dirt breastworks, a high central plank bridge, low flank crossings, and a 1-plank ridge shortcut at z = 7 (mirrored at z = 16).
3. **split_islands**: Inner water channels at x = 15 through 16 and x = 31 through 32 dividing each half into mainland and forward islands, linked by bridges, horizontal canals, and 1-plank shortcuts.

## Terrain and Elevation

- Tile kinds are grass, plank, void, dirt, rock, and home.
- Tile heights are 0, 1, or 2. A player may step from one tile to an orthogonally adjacent non-void tile only when destination height minus current height is at most 1.
- Height 2 dirt walls can be cleared to height 0 grass using the dig command. Rock and home tiles are fixed surfaces.

## Time Structure

- Each match runs for 2400 ticks divided into 120 decision beats of 20 sub-ticks each.
- Period 1 runs from tick 0 to tick 1200 (60 beats). Halftime triggers at tick 1200, and Period 2 runs from tick 1200 to tick 2400 (60 beats).
- At the start of each beat, both team controllers receive a strict zero-leak observation and submit simultaneous commands for all 6 seats.

## Fog of War and Line of Sight

- Every active player sees tiles within their forward vision cone (dot product at least 0.25 with facing direction) up to their vision range, plus all tiles within Manhattan distance 2 regardless of facing.
- Standing on elevated terrain (height 1 or 2) grants +2 bonus vision range.
- Intermediate tiles with height strictly greater than viewer eye height plus 1 block direct line of sight.
- Active team beacons grant 360-degree vision within radius 5 around the beacon, subject to terrain line of sight and smoke occlusion.
- Active 3x3 smoke clouds last 3 beats (60 ticks), block sight through the cloud, conceal targets standing inside the cloud beyond Manhattan distance 1, and block all tags and bola throws across or into smoke.
- Enemy inventories, gadget counts (planks, demos, beacons, smokes), bola cooldowns, tag cooldowns, and respawn timers are never exposed in observations.
