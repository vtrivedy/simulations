/**
 * 4 distinct, zero-leak scripted BedWars team bots that act purely from SeatObservation:
 *   - rusher       : Fast wool + stone sword + pickaxe + TNT early bed rush & void-drop pressure
 *   - econ_turtle  : Multi-layer Endstone/Wool bed defense, chest sharing, Diamond forge/prot/sharp scaling
 *   - mid_emerald  : Fast Center Emerald control -> Diamond Sword, Obsidian, Ender Pearl snipes
 *   - balanced_duo : Coordinated raider + anchor duo with diamond upgrades, TNT, gapples & teamwork
 */

import type { SeatObservation } from './fog.ts';
import { manhattan, rotate90Times } from './map-gen.ts';
import { createRng } from './rng.ts';
import {
  TEAM_NAMES,
  type DefenseMaterial,
  type Point,
  type SeatAction,
  type SeatId,
  type TeamId,
} from './types.ts';
import type { SeatPolicy } from './engine.ts';

export type BaselineArchetype = 'rusher' | 'econ_turtle' | 'mid_emerald' | 'balanced_duo';

export const BASELINE_ARCHETYPES: readonly BaselineArchetype[] = [
  'rusher',
  'econ_turtle',
  'mid_emerald',
  'balanced_duo',
] as const;

const HOME_GENS: readonly Point[] = [
  { x: 8, z: 8 },
  { x: 33, z: 8 },
  { x: 33, z: 33 },
  { x: 8, z: 33 },
];

const DIAMOND_PADS: readonly Point[] = [
  { x: 21, z: 7 }, // North
  { x: 34, z: 21 }, // East
  { x: 20, z: 34 }, // South
  { x: 7, z: 20 }, // West
];

const EMERALD_PADS: readonly Point[] = [
  { x: 19, z: 19 },
  { x: 22, z: 19 },
  { x: 22, z: 22 },
  { x: 19, z: 22 },
];

function homeCornerTowardCenter(team: TeamId): Point {
  return rotate90Times({ x: 10, z: 10 }, team);
}

function teamDiamondPad(team: TeamId, clockwise: boolean): Point {
  // Team 0 (NW): clockwise = North (0), ccw = West (3)
  const idx = clockwise ? team : (team + 3) % 4;
  return DIAMOND_PADS[idx]!;
}

function teamEmeraldPad(team: TeamId, offset = 0): Point {
  return EMERALD_PADS[(team + offset) % 4]!;
}

function nearestVisibleEnemy(obs: SeatObservation) {
  return obs.visibleEnemies.length > 0 ? obs.visibleEnemies[0]! : null;
}

function chooseTargetEnemyTeam(obs: SeatObservation, preferClockwise: boolean): TeamId | null {
  const myTeam = obs.self.team;
  // Prioritize alive beds first (unless sudden death or all enemy beds gone)
  const order: TeamId[] = preferClockwise
    ? [((myTeam + 1) % 4) as TeamId, ((myTeam + 3) % 4) as TeamId, ((myTeam + 2) % 4) as TeamId]
    : [((myTeam + 3) % 4) as TeamId, ((myTeam + 1) % 4) as TeamId, ((myTeam + 2) % 4) as TeamId];

  // First pass: closest alive enemy bed
  let bestBedTeam: TeamId | null = null;
  let bestBedDist = Infinity;
  for (const t of order) {
    if (obs.beds[t].alive && obs.teamAliveCounts[t] > 0) {
      const d = manhattan(obs.self.x, obs.self.z, obs.beds[t].x, obs.beds[t].z);
      if (d < bestBedDist) {
        bestBedDist = d;
        bestBedTeam = t;
      }
    }
  }
  if (bestBedTeam !== null) return bestBedTeam;

  // Second pass: any team with alive/respawnable players
  for (const t of order) {
    if (obs.teamAliveCounts[t] > 0) return t;
  }
  return null;
}

function findPearlLandingNear(obs: SeatObservation, goalX: number, goalZ: number): Point | null {
  // Choose a known static walkable landing tile (island/mid/diamond) within pearlRange=14 that gets us closer
  const curDist = manhattan(obs.self.x, obs.self.z, goalX, goalZ);
  let best: Point | null = null;
  let bestGoalDist = curDist - 3; // must meaningfully close gap across void

  const candidates: Point[] = [];
  for (const b of obs.beds) {
    // Check island tiles around bed
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        candidates.push({ x: b.x + dx, z: b.z + dz });
      }
    }
  }
  for (let x = 17; x <= 24; x++) {
    candidates.push({ x, z: 17 }, { x, z: 24 });
  }
  for (let z = 18; z <= 23; z++) {
    candidates.push({ x: 17, z }, { x: 24, z });
  }
  for (const pad of EMERALD_PADS) candidates.push(pad);
  for (const pad of DIAMOND_PADS) candidates.push(pad);
  for (const wt of obs.visibleWoolTiles) candidates.push({ x: wt.x, z: wt.z });

  const mapRows = obs.asciiMap.split('\n');
  for (const c of candidates) {
    if (c.x < 0 || c.x >= 42 || c.z < 0 || c.z >= 42) continue;
    const dSelf = manhattan(obs.self.x, obs.self.z, c.x, c.z);
    if (dSelf < 4 || dSelf > 14) continue;
    const ch = mapRows[c.z]?.[c.x];
    if (!ch || ch === '.' || ch === ' ') continue; // must be walkable
    const dGoal = manhattan(c.x, c.z, goalX, goalZ);
    if (dGoal < bestGoalDist) {
      bestGoalDist = dGoal;
      best = c;
    }
  }
  return best;
}

function tryBreakUnderEnemyOnBridge(obs: SeatObservation): SeatAction | null {
  for (const e of obs.visibleEnemies) {
    if (e.dist > 2) continue;
    const onWool = obs.visibleWoolTiles.some((w) => w.x === e.x && w.z === e.z);
    if (onWool && !(e.x === obs.self.x && e.z === obs.self.z)) {
      return {
        type: 'break',
        x: e.x,
        z: e.z,
        chatAll: obs.beat % 7 === 0 ? `Enjoy the void, ${e.tag}!` : undefined,
      };
    }
  }
  return null;
}

function commonTacticalReflex(obs: SeatObservation): SeatAction | null {
  const self = obs.self;

  // 1. Eat Golden Apple if injured and carrying one
  if (self.inv.gapple > 0 && self.hp <= 12) {
    return { type: 'heal' };
  }

  // 2. If adjacent to an enemy standing on a wool bridge, break the wool under them for instant void kill!
  const voidDrop = tryBreakUnderEnemyOnBridge(obs);
  if (voidDrop) return voidDrop;

  // 3. Defend own home island immediately if an enemy intrudes!
  const ownBed = obs.beds[self.team];
  for (const e of obs.visibleEnemies) {
    const enemyNearOwnBed = manhattan(e.x, e.z, ownBed.x, ownBed.z) <= 5;
    if (enemyNearOwnBed && e.dist <= 6) {
      if (e.dist <= 4) {
        return {
          type: 'attack',
          target: e.seatId,
          chatTeam: obs.beat % 4 === 0 ? `Defending bed vs ${e.tag}!` : undefined,
        };
      }
      return { type: 'move', x: e.x, z: e.z };
    }
  }

  // 4. If next to an alive enemy bed: TNT it (if defended or enemy nearby) or break_bed!
  for (const bed of obs.beds) {
    if (bed.team === self.team || !bed.alive) continue;
    const dBed = manhattan(self.x, self.z, bed.x, bed.z);
    if (dBed <= 3 && self.inv.tnt > 0) {
      const hasLayers = (bed.defenseLayers?.length ?? 0) > 0;
      const enemyNearBed = obs.visibleEnemies.some(
        (e) => manhattan(e.x, e.z, bed.x, bed.z) <= 3,
      );
      if (hasLayers || enemyNearBed || dBed === 3) {
        return {
          type: 'tnt',
          x: bed.x,
          z: bed.z,
          chatTeam: `TNTing ${bed.name} bed!`,
        };
      }
    }
    if (dBed <= 4) {
      // Check if an enemy is right next to us and we're low HP, otherwise smash the bed!
      const closeEnemy = obs.visibleEnemies.find((e) => e.dist <= 2);
      if (closeEnemy && (bed.defenseLayers?.length ?? 0) >= 2 && self.hp <= 8) {
        return { type: 'attack', target: closeEnemy.seatId };
      }
      return { type: 'attack', target: 'bed' };
    }
  }

  // 5. Close-range combat: if an enemy is within 4 tiles (melee + gap close), fight!
  const nearEnemy = nearestVisibleEnemy(obs);
  if (nearEnemy && nearEnemy.dist <= 4) {
    if (self.inv.tnt > 0 && nearEnemy.dist <= 3 && nearEnemy.hp >= 12) {
      return { type: 'tnt', x: nearEnemy.x, z: nearEnemy.z };
    }
    return { type: 'attack', target: nearEnemy.seatId };
  }

  return null;
}

function moveOrBridgeToward(obs: SeatObservation, x: number, z: number): SeatAction {
  if (obs.self.inv.wool > 0) {
    return { type: 'bridge', x, z };
  }
  return { type: 'move', x, z };
}

function goHomeToRestock(obs: SeatObservation): SeatAction {
  const gen = HOME_GENS[obs.self.team]!;
  return moveOrBridgeToward(obs, gen.x, gen.z);
}

function huntSurvivors(obs: SeatObservation, preferClockwise: boolean, beatSeed: number): SeatAction {
  const self = obs.self;
  const nearEnemy = nearestVisibleEnemy(obs);

  if (nearEnemy) {
    if (nearEnemy.dist <= 4) {
      return { type: 'attack', target: nearEnemy.seatId };
    }
    if (self.inv.pearl > 0) {
      const landing = findPearlLandingNear(obs, nearEnemy.x, nearEnemy.z);
      if (landing) {
        return { type: 'pearl', x: landing.x, z: landing.z };
      }
    }
    return moveOrBridgeToward(obs, nearEnemy.x, nearEnemy.z);
  }

  // No enemy visible — in Sudden Death converge at Center Island (20, 20) to force decisive showdown!
  if (obs.suddenDeathTriggered) {
    const midGoal = { x: 20, z: 20 };
    if (manhattan(self.x, self.z, midGoal.x, midGoal.z) > 4) {
      if (self.inv.pearl > 0) {
        const landing = findPearlLandingNear(obs, midGoal.x, midGoal.z);
        if (landing) return { type: 'pearl', x: landing.x, z: landing.z };
      }
      return moveOrBridgeToward(obs, midGoal.x, midGoal.z);
    }
    // Already at center with nobody visible: push out toward a surviving team's home island
    const targetTeam = chooseTargetEnemyTeam(obs, (obs.beat + beatSeed) % 2 === 0);
    if (targetTeam !== null) {
      const targetHomeGen = HOME_GENS[targetTeam]!;
      return moveOrBridgeToward(obs, targetHomeGen.x, targetHomeGen.z);
    }
  }

  // Patrol enemy home islands or center emerald island
  const targetTeam = chooseTargetEnemyTeam(obs, preferClockwise);
  if (targetTeam !== null) {
    const targetBed = obs.beds[targetTeam];
    const targetHomeGen = HOME_GENS[targetTeam]!;
    const distToTarget = manhattan(self.x, self.z, targetBed.x, targetBed.z);
    if (distToTarget <= 6) {
      // Sweep center island if enemy base is empty
      const midPad = teamEmeraldPad(self.team, (obs.beat + beatSeed) % 4);
      return moveOrBridgeToward(obs, midPad.x, midPad.z);
    }
    if (self.inv.pearl > 0) {
      const landing = findPearlLandingNear(obs, targetHomeGen.x, targetHomeGen.z);
      if (landing) {
        return { type: 'pearl', x: landing.x, z: landing.z };
      }
    }
    return moveOrBridgeToward(obs, targetHomeGen.x, targetHomeGen.z);
  }

  const mid = teamEmeraldPad(self.team, 0);
  return moveOrBridgeToward(obs, mid.x, mid.z);
}

function decideRusher(
  obs: SeatObservation,
  slot: 0 | 1,
  preferClockwise: boolean,
  variant: number,
): SeatAction {
  const reflex = commonTacticalReflex(obs);
  if (reflex) return reflex;

  const self = obs.self;
  const myTeam = self.team;
  const ownBed = obs.beds[myTeam];
  const ownGen = HOME_GENS[myTeam]!;

  // Late game / Sudden Death: full aggression
  const lateGame = obs.suddenDeathTriggered || obs.beat >= 38;

  if (self.onHomeIsland) {
    // Withdraw useful items from team chest if available
    if (self.inv.wool < 16 && obs.ownChest.inv.wool >= 8) {
      return { type: 'withdraw', item: 'wool', amount: obs.ownChest.inv.wool };
    }
    if (self.inv.gold < 4 && obs.ownChest.inv.gold >= 4) {
      return { type: 'withdraw', item: 'gold', amount: obs.ownChest.inv.gold };
    }

    // Buy team upgrades if carrying diamonds
    if (!obs.ownUpgrades.sharpness && self.inv.diamond >= 4) {
      return { type: 'upgrade', upgrade: 'sharpness', chatTeam: 'Unlocked Sharpness!' };
    }
    if (!obs.ownUpgrades.protection && self.inv.diamond >= 4) {
      return { type: 'upgrade', upgrade: 'protection' };
    }
    if (!obs.ownUpgrades.forge && self.inv.diamond >= 3) {
      return { type: 'upgrade', upgrade: 'forge' };
    }

    // Slot 1 quickly puts 1 wool defense layer early, then rushes too
    if (
      slot === 1 &&
      ownBed.alive &&
      (ownBed.defenseLayers?.length ?? 0) === 0 &&
      !lateGame
    ) {
      if (self.inv.wool >= 8) {
        return { type: 'fortify', material: 'wool' };
      }
      if (self.inv.iron >= 4) {
        return { type: 'buy', item: 'wool', count: 2 };
      }
    }

    // Share excess iron with teammate if mate is on home island and broke
    if (
      slot === 1 &&
      self.inv.iron >= 12 &&
      obs.teammate.status === 'alive' &&
      obs.teammate.inv.wool < 16 &&
      obs.teammate.inv.iron < 4 &&
      manhattan(self.x, self.z, obs.teammate.x, obs.teammate.z) <= 4
    ) {
      return {
        type: 'give',
        target: obs.teammate.seatId,
        item: 'iron',
        amount: 8,
        chatTeam: `Passing iron to ${obs.teammate.tag} for rush`,
      };
    }

    // Shop priorities for rusher
    if (self.inv.emerald >= 4 && self.inv.pearl < 1) {
      return { type: 'buy', item: 'pearl' };
    }
    if (self.inv.emerald >= 4 && self.swordTier < 3) {
      return { type: 'buy', item: 'diamond_sword' };
    }
    if (self.inv.wool < 24 && self.inv.iron >= 4) {
      return { type: 'buy', item: 'wool', count: 2 };
    }
    if (self.swordTier < 2 && self.inv.gold >= 7) {
      return { type: 'buy', item: 'iron_sword' };
    }
    if (self.inv.tnt < 1 && self.inv.gold >= 4) {
      return { type: 'buy', item: 'tnt' };
    }
    if (self.inv.gapple < 1 && self.inv.gold >= 3) {
      return { type: 'buy', item: 'gapple' };
    }
    if (self.swordTier < 1 && self.inv.iron >= 10) {
      return { type: 'buy', item: 'stone_sword' };
    }
    if (!self.hasPickaxe && self.inv.iron >= 10) {
      return { type: 'buy', item: 'pickaxe' };
    }
    if (self.armorTier < 1 && self.inv.iron >= 24) {
      return { type: 'buy', item: 'chain_armor' };
    }

    // Wait briefly at home gen until enough wool to cross the void (~20 wool, or 8 in Sudden Death)
    const minWool = obs.suddenDeathTriggered ? 8 : 20;
    if (self.inv.wool < minWool) {
      if (manhattan(self.x, self.z, ownGen.x, ownGen.z) > 2) {
        return { type: 'move', x: ownGen.x, z: ownGen.z };
      }
      return { type: 'wait' };
    }
  }

  // Out of wool while stuck far from target? Go restock if we can't reach
  const targetTeam = chooseTargetEnemyTeam(obs, slot === 0 ? preferClockwise : !preferClockwise);
  if (targetTeam === null) {
    return huntSurvivors(obs, preferClockwise, variant);
  }

  const targetBed = obs.beds[targetTeam];
  if (!targetBed.alive) {
    return huntSurvivors(obs, preferClockwise, variant);
  }

  // Pearl directly onto enemy island if we have a pearl!
  if (self.inv.pearl > 0) {
    const landing = findPearlLandingNear(obs, targetBed.x, targetBed.z);
    if (landing) {
      return { type: 'pearl', x: landing.x, z: landing.z, chatTeam: `Pearling to ${targetBed.name}!` };
    }
  }

  // Route via adjacent diamond island on the way to the neighbor bed for bonus diamonds!
  const diaPad = teamDiamondPad(myTeam, slot === 0 ? preferClockwise : !preferClockwise);
  const distToBed = manhattan(self.x, self.z, targetBed.x, targetBed.z);
  const distToDia = manhattan(self.x, self.z, diaPad.x, diaPad.z);

  if (self.inv.wool < 4 && distToBed > 6) {
    return goHomeToRestock(obs);
  }

  if (
    !lateGame &&
    obs.beat < 24 &&
    distToDia < distToBed &&
    distToDia > 2 &&
    manhattan(self.x, self.z, ownGen.x, ownGen.z) < 16
  ) {
    return moveOrBridgeToward(obs, diaPad.x, diaPad.z);
  }

  return moveOrBridgeToward(obs, targetBed.x, targetBed.z);
}

function decideEconTurtle(
  obs: SeatObservation,
  slot: 0 | 1,
  preferClockwise: boolean,
  variant: number,
): SeatAction {
  const reflex = commonTacticalReflex(obs);
  if (reflex) return reflex;

  const self = obs.self;
  const myTeam = self.team;
  const ownBed = obs.beds[myTeam];
  const ownGen = HOME_GENS[myTeam]!;
  const bedLayers = ownBed.defenseLayers?.length ?? 0;
  const pushPhase = obs.suddenDeathTriggered || obs.beat >= 26 || !ownBed.alive;

  if (self.onHomeIsland) {
    // Withdraw diamonds/gold from chest if helpful
    if (obs.ownChest.inv.diamond > 0 && self.inv.diamond + obs.ownChest.inv.diamond >= 3) {
      return { type: 'withdraw', item: 'diamond', amount: obs.ownChest.inv.diamond };
    }
    if (slot === 0 && obs.ownChest.inv.iron >= 12 && self.inv.iron < 24) {
      return { type: 'withdraw', item: 'iron', amount: obs.ownChest.inv.iron };
    }

    // Priority 1: Team upgrades!
    if (!obs.ownUpgrades.forge && self.inv.diamond >= 3) {
      return { type: 'upgrade', upgrade: 'forge', chatTeam: 'Forge upgrade online!' };
    }
    if (!obs.ownUpgrades.protection && self.inv.diamond >= 4) {
      return { type: 'upgrade', upgrade: 'protection', chatTeam: 'Protection upgrade online!' };
    }
    if (!obs.ownUpgrades.sharpness && self.inv.diamond >= 4) {
      return { type: 'upgrade', upgrade: 'sharpness', chatTeam: 'Sharpness upgrade online!' };
    }

    // Priority 2: Fortify bed (Endstone inner + Wool outer!)
    if (ownBed.alive && bedLayers < 2 && !pushPhase) {
      if (self.inv.obsidian >= 4) return { type: 'fortify', material: 'obsidian' };
      if (self.inv.endstone >= 4) return { type: 'fortify', material: 'endstone' };
      if (bedLayers === 0 && self.inv.iron >= 24 && slot === 0) {
        return { type: 'buy', item: 'endstone' };
      }
      if (self.inv.wool >= 8) {
        return { type: 'fortify', material: 'wool' };
      }
      if (self.inv.iron >= 4 && slot === 0) {
        return { type: 'buy', item: 'wool', count: 2 };
      }
    }

    // Slot 0 deposits extra iron/gold into team chest for Slot 1 if already geared
    if (
      slot === 0 &&
      self.armorTier >= 1 &&
      self.swordTier >= 1 &&
      self.inv.iron >= 20 &&
      obs.ownChest.inv.iron < 20
    ) {
      return {
        type: 'give',
        target: 'chest',
        item: 'iron',
        amount: 12,
        chatTeam: 'Deposited 12 iron in team chest',
      };
    }

    // Gear upgrades
    if (self.armorTier < 3 && self.inv.emerald >= 6) return { type: 'buy', item: 'diamond_armor' };
    if (self.swordTier < 3 && self.inv.emerald >= 4) return { type: 'buy', item: 'diamond_sword' };
    if (self.armorTier < 2 && self.inv.gold >= 12) return { type: 'buy', item: 'iron_armor' };
    if (self.swordTier < 2 && self.inv.gold >= 7) return { type: 'buy', item: 'iron_sword' };
    if (self.inv.tnt < 1 && self.inv.gold >= 4 && pushPhase) return { type: 'buy', item: 'tnt' };
    if (self.inv.gapple < 2 && self.inv.gold >= 3) return { type: 'buy', item: 'gapple' };
    if (self.armorTier < 1 && self.inv.iron >= 24) return { type: 'buy', item: 'chain_armor' };
    if (self.swordTier < 1 && self.inv.iron >= 10) return { type: 'buy', item: 'stone_sword' };
    if (!self.hasPickaxe && self.inv.iron >= 10) return { type: 'buy', item: 'pickaxe' };
    if (self.inv.wool < 28 && self.inv.iron >= 4) return { type: 'buy', item: 'wool', count: 2 };

    // Wait at gen if still fortifying/gearing early
    if (!pushPhase && slot === 0 && (bedLayers < 2 || self.armorTier < 1)) {
      if (manhattan(self.x, self.z, ownGen.x, ownGen.z) > 2) {
        return { type: 'move', x: ownGen.x, z: ownGen.z };
      }
      return { type: 'wait' };
    }
    const minWool = obs.suddenDeathTriggered ? 8 : 20;
    if (self.inv.wool < minWool) {
      if (manhattan(self.x, self.z, ownGen.x, ownGen.z) > 2) {
        return { type: 'move', x: ownGen.x, z: ownGen.z };
      }
      return { type: 'wait' };
    }
  }

  // Slot 1 early game: farm diamond pad and bring back 3-4 diamonds for team upgrades!
  if (slot === 1 && !pushPhase && (!obs.ownUpgrades.forge || !obs.ownUpgrades.protection || !obs.ownUpgrades.sharpness)) {
    if (self.inv.diamond >= 4 || (!obs.ownUpgrades.forge && self.inv.diamond >= 3)) {
      return goHomeToRestock(obs);
    }
    const diaPad = teamDiamondPad(myTeam, preferClockwise);
    if (manhattan(self.x, self.z, diaPad.x, diaPad.z) <= 2) {
      // Wait 1-2 beats or visit second diamond pad
      const visGen = obs.visibleGenerators.find(
        (g) => g.kind === 'diamond' && g.x === diaPad.x && g.z === diaPad.z,
      );
      if (visGen && visGen.diamond > 0) {
        return { type: 'move', x: diaPad.x, z: diaPad.z };
      }
      if (obs.beat % 4 === 3 || obs.beat % 4 === 0) {
        return { type: 'wait' };
      }
      const otherDia = teamDiamondPad(myTeam, !preferClockwise);
      return moveOrBridgeToward(obs, otherDia.x, otherDia.z);
    }
    return moveOrBridgeToward(obs, diaPad.x, diaPad.z);
  }

  // Push phase (or geared up): raid enemy beds & crush survivors!
  const targetTeam = chooseTargetEnemyTeam(obs, preferClockwise);
  if (targetTeam !== null && obs.beds[targetTeam].alive) {
    const bed = obs.beds[targetTeam];
    if (self.inv.wool < 4 && manhattan(self.x, self.z, bed.x, bed.z) > 6) {
      return goHomeToRestock(obs);
    }
    return moveOrBridgeToward(obs, bed.x, bed.z);
  }

  return huntSurvivors(obs, preferClockwise, variant);
}

function decideMidEmerald(
  obs: SeatObservation,
  slot: 0 | 1,
  preferClockwise: boolean,
  variant: number,
): SeatAction {
  const reflex = commonTacticalReflex(obs);
  if (reflex) return reflex;

  const self = obs.self;
  const myTeam = self.team;
  const ownBed = obs.beds[myTeam];
  const ownGen = HOME_GENS[myTeam]!;
  const bedLayers = ownBed.defenseLayers?.length ?? 0;
  const lateGame = obs.suddenDeathTriggered || obs.beat >= 34 || !ownBed.alive;

  if (self.onHomeIsland) {
    // Withdraw emeralds from team chest if mate deposited them!
    if (obs.ownChest.inv.emerald >= 4 && self.inv.emerald < 4) {
      return { type: 'withdraw', item: 'emerald', amount: obs.ownChest.inv.emerald };
    }

    // Spend diamonds on upgrades
    if (!obs.ownUpgrades.sharpness && self.inv.diamond >= 4) {
      return { type: 'upgrade', upgrade: 'sharpness' };
    }
    if (!obs.ownUpgrades.protection && self.inv.diamond >= 4) {
      return { type: 'upgrade', upgrade: 'protection' };
    }
    if (!obs.ownUpgrades.forge && self.inv.diamond >= 3) {
      return { type: 'upgrade', upgrade: 'forge' };
    }

    // Spend emeralds on signature Mid-Emerald power spikes: Obsidian, Pearl, Diamond Sword, Diamond Armor!
    if (self.inv.obsidian >= 4 && ownBed.alive && bedLayers < 3) {
      return { type: 'fortify', material: 'obsidian', chatTeam: 'Obsidian bed defense up!' };
    }
    if (self.inv.emerald >= 4 && self.swordTier < 3) {
      return { type: 'buy', item: 'diamond_sword', chatTeam: 'Bought Diamond Sword!' };
    }
    if (self.inv.emerald >= 4 && self.inv.pearl < 1) {
      return { type: 'buy', item: 'pearl', chatTeam: 'Bought Ender Pearl!' };
    }
    if (self.inv.emerald >= 4 && ownBed.alive && bedLayers < 2 && self.inv.obsidian < 4) {
      return { type: 'buy', item: 'obsidian' };
    }
    if (self.inv.emerald >= 6 && self.armorTier < 3) {
      return { type: 'buy', item: 'diamond_armor' };
    }
    if (self.inv.emerald >= 4 && obs.ownChest.inv.emerald < 4) {
      return { type: 'give', target: 'chest', item: 'emerald', amount: 4 };
    }

    // Basic kit
    if (slot === 1 && ownBed.alive && bedLayers === 0 && !lateGame) {
      if (self.inv.wool >= 8) return { type: 'fortify', material: 'wool' };
      if (self.inv.iron >= 4) return { type: 'buy', item: 'wool', count: 2 };
    }
    if (self.inv.wool < 28 && self.inv.iron >= 4) {
      return { type: 'buy', item: 'wool', count: 2 };
    }
    if (self.swordTier < 2 && self.inv.gold >= 7) return { type: 'buy', item: 'iron_sword' };
    if (self.inv.tnt < 1 && self.inv.gold >= 4) return { type: 'buy', item: 'tnt' };
    if (self.inv.gapple < 1 && self.inv.gold >= 3) return { type: 'buy', item: 'gapple' };
    if (self.swordTier < 1 && self.inv.iron >= 10) return { type: 'buy', item: 'stone_sword' };
    if (!self.hasPickaxe && self.inv.iron >= 10) return { type: 'buy', item: 'pickaxe' };
    if (self.armorTier < 1 && self.inv.iron >= 24) return { type: 'buy', item: 'chain_armor' };

    if (self.inv.wool < (obs.suddenDeathTriggered ? 8 : 20)) {
      if (manhattan(self.x, self.z, ownGen.x, ownGen.z) > 2) {
        return { type: 'move', x: ownGen.x, z: ownGen.z };
      }
      return { type: 'wait' };
    }
  }

  // If carrying >= 4 emeralds and not yet diamond-geared/pearled, run home to cash in!
  if (self.inv.emerald >= 4 && (self.swordTier < 3 || self.inv.pearl < 1)) {
    return goHomeToRestock(obs);
  }

  // If armed with Ender Pearl or Diamond Sword (or late game): launch surgical raid!
  if (self.inv.pearl > 0 || self.swordTier >= 3 || lateGame) {
    const targetTeam = chooseTargetEnemyTeam(obs, preferClockwise);
    if (targetTeam !== null && obs.beds[targetTeam].alive) {
      const bed = obs.beds[targetTeam];
      if (self.inv.pearl > 0) {
        const landing = findPearlLandingNear(obs, bed.x, bed.z);
        if (landing) {
          return {
            type: 'pearl',
            x: landing.x,
            z: landing.z,
            chatAll: `Incoming pearl on ${bed.name}!`,
          };
        }
      }
      if (self.inv.wool < 4 && manhattan(self.x, self.z, bed.x, bed.z) > 6) {
        return goHomeToRestock(obs);
      }
      return moveOrBridgeToward(obs, bed.x, bed.z);
    }
    return huntSurvivors(obs, preferClockwise, variant);
  }

  // Early/mid game: Slot 0 sweeps Center Emerald Island; Slot 1 grabs Diamond island then supports mid!
  if (slot === 0) {
    const corner = homeCornerTowardCenter(myTeam);
    if (self.onHomeIsland && manhattan(self.x, self.z, corner.x, corner.z) > 2) {
      return { type: 'move', x: corner.x, z: corner.z };
    }
    // Sweep emerald pads at center
    const padIdx = Math.floor(obs.beat / 3) % 4;
    const pad = teamEmeraldPad(myTeam, padIdx);
    if (self.inv.wool < 4 && manhattan(self.x, self.z, pad.x, pad.z) > 6) {
      return goHomeToRestock(obs);
    }
    return moveOrBridgeToward(obs, pad.x, pad.z);
  } else {
    if (self.inv.diamond >= 4) return goHomeToRestock(obs);
    const diaPad = teamDiamondPad(myTeam, !preferClockwise);
    if (obs.beat < 18 && !obs.ownUpgrades.sharpness) {
      return moveOrBridgeToward(obs, diaPad.x, diaPad.z);
    }
    const midPad = teamEmeraldPad(myTeam, (obs.beat + 1) % 4);
    return moveOrBridgeToward(obs, midPad.x, midPad.z);
  }
}

function decideBalancedDuo(
  obs: SeatObservation,
  slot: 0 | 1,
  preferClockwise: boolean,
  variant: number,
): SeatAction {
  const reflex = commonTacticalReflex(obs);
  if (reflex) return reflex;

  const self = obs.self;
  const myTeam = self.team;
  const ownBed = obs.beds[myTeam];
  const ownGen = HOME_GENS[myTeam]!;
  const bedLayers = ownBed.defenseLayers?.length ?? 0;
  const lateGame = obs.suddenDeathTriggered || obs.beat >= 32 || !ownBed.alive;

  if (self.onHomeIsland) {
    // Coordinated chest use
    if (obs.ownChest.inv.diamond > 0 && self.inv.diamond + obs.ownChest.inv.diamond >= 3) {
      return { type: 'withdraw', item: 'diamond', amount: obs.ownChest.inv.diamond };
    }
    if (obs.ownChest.inv.gold >= 4 && self.inv.tnt < 1 && self.inv.gold < 4) {
      return { type: 'withdraw', item: 'gold', amount: 4 };
    }

    // Upgrades
    if (!obs.ownUpgrades.sharpness && self.inv.diamond >= 4) {
      return { type: 'upgrade', upgrade: 'sharpness', chatTeam: 'Sharpness active!' };
    }
    if (!obs.ownUpgrades.forge && self.inv.diamond >= 3) {
      return { type: 'upgrade', upgrade: 'forge', chatTeam: 'Forge active!' };
    }
    if (!obs.ownUpgrades.protection && self.inv.diamond >= 4) {
      return { type: 'upgrade', upgrade: 'protection', chatTeam: 'Protection active!' };
    }

    // Slot 1 puts 1 layer of wool (and endstone if rich)
    if (slot === 1 && ownBed.alive && bedLayers < 1 && !lateGame) {
      if (self.inv.wool >= 8) return { type: 'fortify', material: 'wool' };
      if (self.inv.iron >= 4) return { type: 'buy', item: 'wool', count: 2 };
    }

    // Share gold into chest if carrying surplus
    if (slot === 1 && self.inv.gold >= 8 && obs.ownChest.inv.gold < 4) {
      return { type: 'give', target: 'chest', item: 'gold', amount: 4 };
    }

    // Balanced shop
    if (self.inv.emerald >= 4 && self.inv.pearl < 1) return { type: 'buy', item: 'pearl' };
    if (self.inv.emerald >= 4 && self.swordTier < 3) return { type: 'buy', item: 'diamond_sword' };
    if (self.inv.wool < 24 && self.inv.iron >= 4) return { type: 'buy', item: 'wool', count: 2 };
    if (self.swordTier < 2 && self.inv.gold >= 7) return { type: 'buy', item: 'iron_sword' };
    if (self.inv.tnt < 1 && self.inv.gold >= 4) return { type: 'buy', item: 'tnt' };
    if (self.inv.gapple < 1 && self.inv.gold >= 3) return { type: 'buy', item: 'gapple' };
    if (self.swordTier < 1 && self.inv.iron >= 10) return { type: 'buy', item: 'stone_sword' };
    if (!self.hasPickaxe && self.inv.iron >= 10) return { type: 'buy', item: 'pickaxe' };
    if (self.armorTier < 1 && self.inv.iron >= 24) return { type: 'buy', item: 'chain_armor' };

    if (self.inv.wool < (obs.suddenDeathTriggered ? 8 : 20)) {
      if (manhattan(self.x, self.z, ownGen.x, ownGen.z) > 2) {
        return { type: 'move', x: ownGen.x, z: ownGen.z };
      }
      return { type: 'wait' };
    }
  }

  // If carrying >= 4 diamonds or >= 4 emeralds, bank at home
  if ((self.inv.diamond >= 4 && (!obs.ownUpgrades.sharpness || !obs.ownUpgrades.protection)) || self.inv.emerald >= 4) {
    return goHomeToRestock(obs);
  }

  // Slot 0 raids neighbor bed; Slot 1 farms diamond -> mid -> reinforces Slot 0's target!
  if (slot === 0 || lateGame) {
    const targetTeam = chooseTargetEnemyTeam(obs, preferClockwise);
    if (targetTeam !== null && obs.beds[targetTeam].alive) {
      const bed = obs.beds[targetTeam];
      if (self.inv.pearl > 0) {
        const landing = findPearlLandingNear(obs, bed.x, bed.z);
        if (landing) return { type: 'pearl', x: landing.x, z: landing.z };
      }
      if (self.inv.wool < 4 && manhattan(self.x, self.z, bed.x, bed.z) > 6) {
        return goHomeToRestock(obs);
      }
      return moveOrBridgeToward(obs, bed.x, bed.z);
    }
    return huntSurvivors(obs, preferClockwise, variant);
  } else {
    if (obs.beat < 16 && !obs.ownUpgrades.sharpness) {
      const diaPad = teamDiamondPad(myTeam, preferClockwise);
      return moveOrBridgeToward(obs, diaPad.x, diaPad.z);
    }
    if (obs.beat < 26) {
      const midPad = teamEmeraldPad(myTeam, variant % 4);
      return moveOrBridgeToward(obs, midPad.x, midPad.z);
    }
    const targetTeam = chooseTargetEnemyTeam(obs, preferClockwise);
    if (targetTeam !== null && obs.beds[targetTeam].alive) {
      const bed = obs.beds[targetTeam];
      return moveOrBridgeToward(obs, bed.x, bed.z);
    }
    return huntSurvivors(obs, preferClockwise, variant);
  }
}

export function createBaselinePolicy(
  archetype: BaselineArchetype,
  seed: number,
  seatId: SeatId,
): SeatPolicy {
  const rng = createRng((seed * 2654435761 + seatId * 97 + archetype.length * 13) >>> 0);
  const preferClockwise = rng.nextUint32() % 2 === 0;
  const variant = rng.nextInt(0, 15);
  const slot = (seatId % 2) as 0 | 1;

  return (obs: SeatObservation): SeatAction => {
    switch (archetype) {
      case 'rusher':
        return decideRusher(obs, slot, preferClockwise, variant);
      case 'econ_turtle':
        return decideEconTurtle(obs, slot, preferClockwise, variant);
      case 'mid_emerald':
        return decideMidEmerald(obs, slot, preferClockwise, variant);
      case 'balanced_duo':
        return decideBalancedDuo(obs, slot, preferClockwise, variant);
    }
  };
}

export function createTeamPolicies(
  teamArchetypes: readonly [
    BaselineArchetype,
    BaselineArchetype,
    BaselineArchetype,
    BaselineArchetype,
  ],
  seed: number,
): SeatPolicy[] {
  const policies: SeatPolicy[] = [];
  for (let s = 0; s < 8; s++) {
    const team = Math.floor(s / 2);
    policies.push(createBaselinePolicy(teamArchetypes[team]!, seed, s as SeatId));
  }
  return policies;
}

export function describeArchetype(archetype: BaselineArchetype): string {
  switch (archetype) {
    case 'rusher':
      return 'Fast wool/TNT/pickaxe bed rush & void-drop pressure';
    case 'econ_turtle':
      return 'Endstone/wool fortification, team chest sharing & diamond upgrades';
    case 'mid_emerald':
      return 'Center emerald control for Diamond Sword, Obsidian & Ender Pearls';
    case 'balanced_duo':
      return 'Coordinated raider + anchor duo with balanced upgrades & flanking';
  }
}

export function formatTeamLineup(
  archetypes: readonly [BaselineArchetype, BaselineArchetype, BaselineArchetype, BaselineArchetype],
): string {
  return archetypes.map((a, i) => `${TEAM_NAMES[i]}=${a}`).join(', ');
}
