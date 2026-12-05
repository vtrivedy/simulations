/**
 * Optional Minecraft 1.16.5 Projection Adapter (`mc-bridge.ts`).
 *
 * Lazily loads `flying-squid` + `vec3` from `../../../experiments/block-party/package.json`
 * so the core engine remains 100% zero-dependency.
 */

import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { flightPoint } from './fog.ts';
import {
  DEPTH,
  SMOKE_RADIUS,
  TEAM_NAMES,
  WIDTH,
  isInside,
  tileIndex,
  type Dir,
  type KitId,
  type MatchState,
  type PlayerState,
  type TileKind,
} from './types.ts';

export const MC_FLOOR = 62;
export const MC_VERSION = '1.16.5';

const MATERIAL: Readonly<Record<TileKind, string>> = {
  grass: 'grass_block',
  plank: 'oak_planks',
  void: 'air',
  dirt: 'dirt',
  rock: 'stone',
  home: 'smooth_stone',
};

const FLAG_BLOCKS = ['red_banner', 'light_blue_banner'] as const;
const TEAM_HELMETS = ['red_wool', 'light_blue_wool'] as const;
const KIT_ITEMS: Readonly<Record<KitId, string>> = {
  runner: 'feather',
  engineer: 'oak_planks',
  interceptor: 'iron_sword',
};
const YAW: Readonly<Record<Dir, number>> = {
  N: -128,
  E: -64,
  S: 0,
  W: 64,
};

export interface MinecraftProjectionOptions {
  port?: number;
  host?: string;
}

export interface MinecraftProjectionStats {
  version: string;
  port: number;
  framesProjected: number;
  blocksWritten: number;
  activeViewers: number;
}

export interface MinecraftProjectionHandle {
  readonly port: number;
  project(state: MatchState): void;
  close(): Promise<void>;
  stats(): MinecraftProjectionStats;
}

function playerName(p: PlayerState, teamSize: number): string {
  return `${TEAM_NAMES[p.team]}${(p.id % teamSize) + 1}`;
}

export async function openMinecraftProjection(
  initialState: MatchState,
  options: MinecraftProjectionOptions = {}
): Promise<MinecraftProjectionHandle> {
  const require = createRequire(
    new URL('../../../experiments/block-party/package.json', import.meta.url)
  );
  const { createMCServer } = require('flying-squid') as {
    createMCServer: (opts: Record<string, unknown>) => any;
  };
  const { Vec3 } = require('vec3') as {
    Vec3: new (x: number, y: number, z: number) => any;
  };

  const server = createMCServer({
    host: options.host ?? '127.0.0.1',
    port: options.port ?? 0,
    version: MC_VERSION,
    'online-mode': false,
    'max-players': 24,
    maxPlayers: 24,
    debug() {},
    gameMode: 3,
    difficulty: 0,
    worldFolder: undefined,
    generation: { name: 'superflat', options: { seed: 2 } },
    'view-distance': 4,
    'max-entities': 64,
    plugins: {},
    kickTimeout: 30000,
    'everybody-op': false,
    logging: false,
    noConsoleOutput: true,
    motd: 'Banner Run v2',
    'player-list-text': {
      header: { text: 'Banner Run v2 (48x24)' },
      footer: { text: 'Spectator Projection' },
    },
  });

  await server.waitForReady(10000);
  server.stopTickInterval();
  server.doDaylightCycle = false;
  await server.pregenWorld(server.overworld, 3);

  // Keep all chunks covering 48x24 loaded even without spectators connected
  const pitchLease = { world: server.overworld, loadedChunks: {} };
  const chunkKeys = new Set<string>();
  for (let z = 0; z < DEPTH; z++) {
    for (let x = 0; x < WIDTH; x++) {
      chunkKeys.add(`${x >> 4},${z >> 4}`);
    }
  }
  for (const key of chunkKeys) {
    const [cx, cz] = key.split(',').map(Number);
    server._worldLoadPlayerChunk(cx, cz, pitchLease);
  }

  server.getSpawnPoint = async () => new Vec3(WIDTH / 2, MC_FLOOR + 18, DEPTH / 2);

  const viewers = new Set<any>();
  const profiles = Array.from({ length: initialState.players.length }, () => randomUUID());
  const itemProfiles = [randomUUID(), randomUUID()];
  const entityId = (id: number) => 40000 + id;

  let current = initialState;
  let blocks = new Map<string, { x: number; y: number; z: number; name: string }>();
  const poses = new Map<number, string>();
  const gearSig = new Map<number, string>();
  const activeActors = new Set<number>();
  let shownItems = new Map<number, { name: string; x: number; y: number; z: number }>();
  let scores: [number, number] = [-1, -1];
  let blocksWritten = 0;
  let framesProjected = 0;

  function blockKey(x: number, y: number, z: number): string {
    return `${x},${y},${z}`;
  }

  function writeBlock(x: number, y: number, z: number, name: string): void {
    const def = server.registry.blocksByName[name];
    if (!def) return;
    const v = new Vec3(x, y, z);
    server.overworld.sync.setBlockStateId(v, def.defaultState);
    blocksWritten++;
    for (const viewer of viewers) {
      viewer._client.write('block_change', { location: v, type: def.defaultState });
    }
  }

  function poseFor(p: PlayerState) {
    return {
      entityId: entityId(p.id),
      x: p.x + 0.5,
      y: MC_FLOOR + 1 + p.y,
      z: p.z + 0.5,
      yaw: YAW[p.facing] ?? 0,
      pitch: 0,
      onGround: true,
    };
  }

  function sendEquipment(viewer: any, p: PlayerState): void {
    const makeItem = (name: string) => ({
      present: true,
      itemId: server.registry.itemsByName[name]?.id ?? 1,
      itemCount: 1,
    });
    const heldName = p.carrying !== null ? FLAG_BLOCKS[p.carrying] : KIT_ITEMS[p.kit];
    viewer._client.write('entity_equipment', {
      entityId: entityId(p.id),
      equipments: [
        { slot: 5, item: makeItem(TEAM_HELMETS[p.team]) },
        { slot: 0, item: makeItem(heldName) },
      ],
    });
  }

  function spawnActor(viewer: any, p: PlayerState): void {
    const pose = poseFor(p);
    viewer._client.write('named_entity_spawn', {
      ...pose,
      playerUUID: profiles[p.id],
    });
    viewer._client.write('entity_head_rotation', {
      entityId: pose.entityId,
      headYaw: pose.yaw,
    });
    sendEquipment(viewer, p);
  }

  function spawnFlyingItem(
    viewer: any,
    flagTeam: number,
    item: { name: string; x: number; y: number; z: number }
  ): void {
    const eid = 41000 + flagTeam;
    viewer._client.write('spawn_entity', {
      entityId: eid,
      objectUUID: itemProfiles[flagTeam],
      type: server.registry.entitiesByName.item.id,
      x: item.x,
      y: item.y,
      z: item.z,
      pitch: 0,
      yaw: 0,
      objectData: 0,
      velocity: { x: 0, y: 0, z: 0 },
    });
    viewer._client.write('entity_metadata', {
      entityId: eid,
      metadata: [
        { key: 5, type: 7, value: true },
        {
          key: 7,
          type: 6,
          value: {
            present: true,
            itemId: server.registry.itemsByName[item.name]?.id ?? 1,
            itemCount: 1,
          },
        },
      ],
    });
  }

  function updateFlyingThrows(s: MatchState): void {
    const next = new Map<number, { name: string; x: number; y: number; z: number }>();
    for (const f of s.flags) {
      if (f.flight) {
        const pt = flightPoint(f.flight, s.tick);
        next.set(f.team, {
          name: FLAG_BLOCKS[f.team],
          x: pt.x + 0.5,
          y: MC_FLOOR + 1 + pt.y,
          z: pt.z + 0.5,
        });
      }
    }
    for (const [id, b] of next) {
      const prev = shownItems.get(id);
      if (!prev) {
        for (const v of viewers) spawnFlyingItem(v, id, b);
      } else if (prev.x !== b.x || prev.y !== b.y || prev.z !== b.z) {
        for (const v of viewers) {
          v._client.write('entity_teleport', {
            entityId: 41000 + id,
            x: b.x,
            y: b.y,
            z: b.z,
            pitch: 0,
            yaw: 0,
            onGround: false,
          });
        }
      }
    }
    for (const id of shownItems.keys()) {
      if (!next.has(id)) {
        for (const v of viewers) {
          v._client.write('entity_destroy', { entityIds: [41000 + id] });
        }
      }
    }
    shownItems = next;
  }

  function project(state: MatchState): void {
    const next = new Map<string, { x: number; y: number; z: number; name: string }>();

    // 1. 48x24 terrain blocks
    for (const t of state.tiles) {
      if (t.kind === 'void') continue;
      for (let dy = 0; dy <= t.height; dy++) {
        const y = MC_FLOOR + dy;
        next.set(blockKey(t.x, y, t.z), { x: t.x, y, z: t.z, name: MATERIAL[t.kind] });
      }
    }

    // 2. Active beacons
    for (const b of state.beacons) {
      if (b.hp <= 0) continue;
      const y = MC_FLOOR + b.y + 1;
      next.set(blockKey(b.x, y, b.z), { x: b.x, y, z: b.z, name: 'beacon' });
    }

    // 3. Active smokes (campfire at center + cobweb cloud canopy)
    for (const sm of state.smokes) {
      if (sm.expiresTick <= state.tick) continue;
      const centerTile = state.tiles[tileIndex(sm.x, sm.z)]!;
      const campY = MC_FLOOR + centerTile.height + 1;
      if (!next.has(blockKey(sm.x, campY, sm.z))) {
        next.set(blockKey(sm.x, campY, sm.z), { x: sm.x, y: campY, z: sm.z, name: 'campfire' });
      }
      for (let dz = -SMOKE_RADIUS; dz <= SMOKE_RADIUS; dz++) {
        for (let dx = -SMOKE_RADIUS; dx <= SMOKE_RADIUS; dx++) {
          const sx = sm.x + dx;
          const sz = sm.z + dz;
          if (!isInside(sx, sz)) continue;
          const st = state.tiles[tileIndex(sx, sz)]!;
          const wy = MC_FLOOR + st.height + 2;
          next.set(blockKey(sx, wy, sz), { x: sx, y: wy, z: sz, name: 'cobweb' });
        }
      }
    }

    // 4. Grounded banners
    for (const f of state.flags) {
      if (f.carrier !== null || f.flight !== null) continue;
      const floorH = state.tiles[tileIndex(f.x, f.z)]?.height ?? 0;
      let y = MC_FLOOR + floorH + 1;
      while (next.has(blockKey(f.x, y, f.z))) y++;
      next.set(blockKey(f.x, y, f.z), { x: f.x, y, z: f.z, name: FLAG_BLOCKS[f.team] });
    }

    // Diff block updates
    for (const [k, b] of next) {
      if (blocks.get(k)?.name !== b.name) {
        writeBlock(b.x, b.y, b.z, b.name);
      }
    }
    for (const [k, b] of blocks) {
      if (!next.has(k)) {
        writeBlock(b.x, b.y, b.z, 'air');
      }
    }
    blocks = next;

    // 5. Players
    for (const p of state.players) {
      if (p.wait > 0) {
        if (activeActors.delete(p.id)) {
          for (const v of viewers) {
            v._client.write('entity_destroy', { entityIds: [entityId(p.id)] });
          }
        }
        poses.delete(p.id);
        gearSig.delete(p.id);
        continue;
      }
      if (!activeActors.has(p.id)) {
        for (const v of viewers) spawnActor(v, p);
        activeActors.add(p.id);
      }
      const gSig = `${p.kit}:${p.carrying ?? 'n'}`;
      if (gearSig.get(p.id) !== gSig) {
        gearSig.set(p.id, gSig);
        for (const v of viewers) sendEquipment(v, p);
      }
      const pose = poseFor(p);
      const pSig = `${pose.x},${pose.y},${pose.z},${pose.yaw}`;
      if (poses.get(p.id) !== pSig) {
        poses.set(p.id, pSig);
        for (const v of viewers) {
          v._client.write('entity_teleport', pose);
          v._client.write('entity_head_rotation', {
            entityId: pose.entityId,
            headYaw: pose.yaw,
          });
        }
      }
    }

    // 6. Scores, flying throws & clock
    for (const team of [0, 1] as const) {
      if (scores[team] !== state.score[team]) {
        scores[team] = state.score[team];
        for (const v of viewers) {
          v._client.write('scoreboard_score', {
            itemName: TEAM_NAMES[team],
            action: 0,
            scoreName: 'capture',
            value: state.score[team],
          });
        }
      }
    }

    updateFlyingThrows(state);

    for (const v of viewers) {
      v._client.write('update_time', { age: BigInt(state.tick), time: -6000n });
    }

    current = state;
    framesProjected++;
  }

  server.on('newPlayer', (viewer: any) => {
    viewer.once('spawned', () => {
      viewer.yaw = 180;
      viewer.pitch = 45;
      viewer.sendSelfPosition();
      viewer._client.write('abilities', { flags: 7, flyingSpeed: 0.05, walkingSpeed: 0.1 });
      viewers.add(viewer);

      viewer._client.write('player_info', {
        action: 'add_player',
        data: current.players.map((p) => ({
          uuid: profiles[p.id],
          name: playerName(p, current.config.teamSize),
          properties: [],
          gamemode: 2,
          ping: 0,
        })),
      });

      for (const p of current.players) {
        if (p.wait === 0) spawnActor(viewer, p);
      }
      for (const [id, item] of shownItems) spawnFlyingItem(viewer, id, item);

      viewer._client.write('scoreboard_objective', {
        name: 'capture',
        action: 0,
        displayText: JSON.stringify({ text: 'Banner Run v2' }),
        type: 0,
      });
      viewer._client.write('scoreboard_display_objective', { position: 1, name: 'capture' });
      for (const team of [0, 1] as const) {
        viewer._client.write('scoreboard_score', {
          itemName: TEAM_NAMES[team],
          action: 0,
          scoreName: 'capture',
          value: current.score[team],
        });
      }
      viewer._client.write('update_time', { age: BigInt(current.tick), time: -6000n });
    });
    viewer._client.once('end', () => viewers.delete(viewer));
  });

  project(initialState);

  return {
    port: server.listeningPort as number,
    project,
    close: async () => {
      server.stopTickInterval();
      await server.quit();
      try {
        server._server?.close?.();
        server._server?.socketServer?.close?.();
        server._server?.socketServer?.unref?.();
        process.stdin.pause();
        (process.stdin as unknown as { unref?: () => void }).unref?.();
      } catch {
        // Ignore cleanup errors
      }
    },
    stats: () => ({
      version: MC_VERSION,
      port: server.listeningPort as number,
      framesProjected,
      blocksWritten,
      activeViewers: viewers.size,
    }),
  };
}
