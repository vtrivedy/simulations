# Scoring, Halftime, and Match Flow

## Stealing, Carrying, and Capturing

- Stepping onto the enemy team's flag while unencumbered steals it, attaching it to the carrier and setting their movement speed to their kit's carry speed (4 for Runner, 3 for Engineer and Interceptor).
- Bringing the enemy flag onto your own home pedestal immediately scores 1 point for your team and resets the enemy flag to the enemy home pedestal.
- Your own flag does not need to be at home in order to score a capture.
- When a flag resets onto its home pedestal while an opposing player is standing directly on that tile, that player enters a re-enter guard and must step off and re-enter before stealing it again.

## Relay Throws, Catches, and Interceptions

- A thrown flag leaves the thrower at sub-tick 4 and lands at the destination tile at sub-tick 14.
- Upon landing at sub-tick 14: if the landing tile is void, the flag resets home; if a defender of that flag's team occupies the landing tile or is orthogonally adjacent to it, the throw is intercepted and the flag resets home; if an unencumbered teammate (other than the thrower) occupies the tile, they catch it mid-air; otherwise it lands loose on the ground.
- After throwing, the thrower receives a pass lock on that flag lasting until 1 beat after landing (landTick plus 20 ticks), preventing immediate self-pickup.

## Tagging, Returns, and Respawns

- Defenders may only tag or bola opponents located on the defender's own half of the arena. Only Interceptors may tag empty-handed intruders (Runners and Engineers can only tag enemy flag carriers). Landing a tag puts the tagger on a 2-beat tag cooldown; active smoke blocks all tags and bolas, and 2-tile Interceptor lunges require sub-tick 5 or later.
- A tagged player immediately drops any carried flag onto their tile, clears slow status, and enters a 1-beat (20-tick) respawn wait. Upon respawn, the player reappears at their side-symmetric spawn slot.
- Players dropped into the chasm by a plank demolition drop any carried flag directly into the void (resetting it home) and enter a 1-beat respawn wait.
- Standing on your own team's loose flag away from its home pedestal returns it to your home pedestal at the end of the beat (sub-tick 20), giving attackers a window within the beat to contest or scoop a dropped flag.

## Halftime Side Swap

- Immediately after tick 1200 (beat 60), halftime occurs automatically.
- Both teams swap sides (Side 0 becomes Side 1 and vice versa), players reposition to their new side's spawn slots, flags reset to the new home pedestals, active smoke clouds clear, and kit gadget inventories (planks, demos, beacons, smokes, bola cooldowns, tag cooldowns) refill to starting values.
- Existing terrain modifications (placed planks, demolished planks, dug dirt) and intact beacons persist across halftime, while controllers must read obs.side, obs.home, and obs.enemyHome dynamically.

## Match Outcome and Paired Evaluation

- After tick 2400 (beat 120), the team with more captures wins (1.0 match point vs 0.0); tied scores award 0.5 points each.
- Standard evaluation pairs every map seed across both seat assignments (Ember vs Tide and Tide vs Ember) to eliminate any residual seating variance.
