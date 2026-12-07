/**
 * Strict map 90-degree rotational symmetry verifier and runtime state invariant checker.
 */

import {
  buildArena,
  inBounds,
  isWalkableTile,
  rotate90,
  rotateTileKind90,
  tileIndex,
} from './map-gen.ts';
import {
  INVENTORY_ITEMS,
  MAP_SIZE,
  MAX_DEFENSE_LAYERS,
  SEAT_COUNT,
  TEAM_COUNT,
  type MatchState,
} from './types.ts';

/**
 * Verifies 100% exact 90-degree rotational symmetry under R(x, z) = (41 - z, x)
 * for all 1764 tiles, 4 islands, 4 beds, 12 generators, 4 chests, 4 shops, and 8 spawns.
 */
export function verifyMapSymmetry90(): string[] {
  const arena = buildArena();
  const errors: string[] = [];

  // 1. Every single tile (x, z) rotates onto R(x, z) with rotateTileKind90(tile)
  for (let z = 0; z < MAP_SIZE; z++) {
    for (let x = 0; x < MAP_SIZE; x++) {
      const tile = arena.tiles[tileIndex(x, z)]!;
      const rot = rotate90({ x, z });
      const rotTile = arena.tiles[tileIndex(rot.x, rot.z)]!;
      const expected = rotateTileKind90(tile);
      if (rotTile !== expected) {
        errors.push(
          `Tile symmetry violation at (${x},${z})=${tile}: rotated (${rot.x},${rot.z})=${rotTile}, expected ${expected}`,
        );
      }
    }
  }

  // 2. Islands, beds, home gens, chests, shops, spawns rotate cleanly from team t to (t+1)%4
  for (let t = 0; t < TEAM_COUNT; t++) {
    const cur = arena.islands[t]!;
    const nxt = arena.islands[(t + 1) % TEAM_COUNT]!;

    const checkPoint = (label: string, a: { x: number; z: number }, b: { x: number; z: number }) => {
      const r = rotate90(a);
      if (r.x !== b.x || r.z !== b.z) {
        errors.push(
          `${label} team ${t}->${(t + 1) % 4} asymmetry: R(${a.x},${a.z})=(${r.x},${r.z}) != (${b.x},${b.z})`,
        );
      }
    };

    checkPoint('bed', cur.bed, nxt.bed);
    checkPoint('gen', cur.gen, nxt.gen);
    checkPoint('chest', cur.chest, nxt.chest);
    checkPoint('shop', cur.shop, nxt.shop);
    checkPoint('spawn0', cur.spawns[0], nxt.spawns[0]);
    checkPoint('spawn1', cur.spawns[1], nxt.spawns[1]);
  }

  // 3. Generator set is closed under R(x, z) for each generator kind
  for (const kind of ['home', 'diamond', 'emerald'] as const) {
    const subset = arena.generators.filter((g) => g.kind === kind);
    const coords = new Set(subset.map((g) => `${g.x},${g.z}`));
    for (const g of subset) {
      const r = rotate90({ x: g.x, z: g.z });
      if (!coords.has(`${r.x},${r.z}`)) {
        errors.push(
          `Generator (${kind}) ${g.id} at (${g.x},${g.z}) rotated to (${r.x},${r.z}) not found in ${kind} generators`,
        );
      }
    }
  }

  return errors;
}

/**
 * Checks all runtime invariants on a MatchState. Returns list of violations (empty = valid).
 */
export function checkStateInvariants(state: MatchState): string[] {
  const errors: string[] = [];

  if (state.tiles.length !== MAP_SIZE * MAP_SIZE) {
    errors.push(`Invalid tile array length: ${state.tiles.length}`);
  }
  if (state.beat < 0 || state.beat > state.config.maxBeats) {
    errors.push(`Beat out of range: ${state.beat}`);
  }

  // Players
  if (state.players.length !== SEAT_COUNT) {
    errors.push(`Expected ${SEAT_COUNT} players, got ${state.players.length}`);
  }
  for (const p of state.players) {
    if (!inBounds(p.x, p.z)) {
      errors.push(`Player ${p.tag} out of bounds: (${p.x},${p.z})`);
    }
    if (p.status === 'alive') {
      if (p.hp <= 0 || p.hp > p.maxHp) {
        errors.push(`Alive player ${p.tag} invalid HP: ${p.hp}`);
      }
      if (p.respawnTimer !== 0) {
        errors.push(`Alive player ${p.tag} has non-zero respawnTimer: ${p.respawnTimer}`);
      }
      const tile = state.tiles[tileIndex(p.x, p.z)]!;
      if (!isWalkableTile(tile)) {
        errors.push(`Alive player ${p.tag} standing on non-walkable tile '${tile}' at (${p.x},${p.z})`);
      }
    } else if (p.status === 'respawning') {
      if (p.hp !== 0) {
        errors.push(`Respawning player ${p.tag} has non-zero HP: ${p.hp}`);
      }
      if (p.respawnTimer <= 0 || p.respawnTimer > state.config.respawnBeats) {
        errors.push(`Respawning player ${p.tag} invalid respawnTimer: ${p.respawnTimer}`);
      }
      if (!state.beds[p.team].alive) {
        errors.push(`Respawning player ${p.tag} belongs to team with broken bed`);
      }
    } else if (p.status === 'eliminated') {
      if (p.hp !== 0 || p.respawnTimer !== 0) {
        errors.push(`Eliminated player ${p.tag} invalid hp=${p.hp} respawnTimer=${p.respawnTimer}`);
      }
    }

    if (p.swordTier < 0 || p.swordTier > 3) {
      errors.push(`Player ${p.tag} invalid swordTier: ${p.swordTier}`);
    }
    if (p.armorTier < 0 || p.armorTier > 3) {
      errors.push(`Player ${p.tag} invalid armorTier: ${p.armorTier}`);
    }
    for (const item of INVENTORY_ITEMS) {
      const qty = p.inv[item];
      if (!Number.isInteger(qty) || qty < 0) {
        errors.push(`Player ${p.tag} invalid inventory ${item}=${qty}`);
      }
    }
  }

  // Beds
  for (let t = 0; t < TEAM_COUNT; t++) {
    const bed = state.beds[t]!;
    const tile = state.tiles[tileIndex(bed.x, bed.z)]!;
    if (bed.alive) {
      if (tile !== `bed_${t}`) {
        errors.push(`Alive bed ${t} tile mismatch: got ${tile}`);
      }
      if (bed.defenseLayers.length > MAX_DEFENSE_LAYERS) {
        errors.push(`Bed ${t} exceeds max defense layers: ${bed.defenseLayers.length}`);
      }
      for (const layer of bed.defenseLayers) {
        if (layer.hp <= 0 || layer.hp > layer.maxHp) {
          errors.push(`Bed ${t} invalid defense layer hp=${layer.hp}/${layer.maxHp}`);
        }
      }
    } else {
      if (tile === `bed_${t}`) {
        errors.push(`Broken bed ${t} still has bed tile on grid`);
      }
      if (bed.defenseLayers.length !== 0) {
        errors.push(`Broken bed ${t} still has defense layers`);
      }
    }
  }

  // Generators
  for (const gen of state.generators) {
    if (gen.iron < 0 || gen.gold < 0 || gen.diamond < 0 || gen.emerald < 0) {
      errors.push(`Generator ${gen.id} has negative resources`);
    }
    if (gen.kind === 'home') {
      if (gen.iron > state.config.homeIronCap || gen.gold > state.config.homeGoldCap) {
        errors.push(`Home gen ${gen.id} exceeds cap: iron=${gen.iron}, gold=${gen.gold}`);
      }
    } else if (gen.kind === 'diamond') {
      if (gen.diamond > state.config.diamondCap) {
        errors.push(`Diamond gen ${gen.id} exceeds cap: ${gen.diamond}`);
      }
    } else if (gen.kind === 'emerald') {
      if (gen.emerald > state.config.emeraldCap) {
        errors.push(`Emerald gen ${gen.id} exceeds cap: ${gen.emerald}`);
      }
    }
  }

  // Chests
  for (const chest of state.chests) {
    for (const item of INVENTORY_ITEMS) {
      const qty = chest.inv[item];
      if (!Number.isInteger(qty) || qty < 0) {
        errors.push(`Chest ${chest.team} invalid ${item}=${qty}`);
      }
    }
  }

  return errors;
}

export function assertStateInvariants(state: MatchState): void {
  const errors = checkStateInvariants(state);
  if (errors.length > 0) {
    throw new Error(`State invariant violation at beat ${state.beat}:\n${errors.join('\n')}`);
  }
}
