import { flightPoint } from './rematch-mechanics.js'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
const require = createRequire(new URL('../../block-party/package.json', import.meta.url))
const { createMCServer } = require('flying-squid')
const { Vec3 } = require('vec3')

export const FLOOR = 62
export const VERSION = '1.16.5'
const material = {
  grass: 'grass_block',
  plank: 'oak_planks',
  void: 'air',
  dirt: 'dirt',
  rock: 'stone',
  home: 'smooth_stone',
  ladderBridge: 'scaffolding',
  ladderStep: 'scaffolding',
}
const teamNames = ['Ember', 'Tide']
const flagBlocks = ['red_banner', 'light_blue_banner']
const caps = ['red_wool', 'light_blue_wool']
const yaw = { N: -128, E: -64, S: 0, W: 64 }
const name = (p) => teamNames[p.team] + ((p.id % 6) + 1)
const profile = Array.from({ length: 12 }, () => randomUUID())

function position(p, entityId) {
  return {
    entityId,
    x: p.x + 0.5,
    y: FLOOR + 1 + p.y,
    z: p.z + 0.5,
    yaw: yaw[p.facing] ?? 0,
    pitch: 0,
    onGround: true,
  }
}

export async function openMinecraftWorld(
  initial,
  { port = 0, onSpectator, onControl, onSeatReady } = {},
) {
  const server = createMCServer({
    host: '127.0.0.1',
    port,
    version: VERSION,
    'online-mode': false,
    'max-players': 24,
    maxPlayers: 24,
    debug() {},
    gameMode: 3,
    difficulty: 0,
    worldFolder: undefined,
    generation: { name: 'superflat', options: { seed: 2 } },
    'view-distance': 3,
    'max-entities': 48,
    plugins: {},
    kickTimeout: 30000,
    'everybody-op': false,
    logging: false,
    noConsoleOutput: true,
    motd: 'Capture the Banner',
    'player-list-text': { header: { text: 'Capture the Banner' }, footer: { text: 'Spectator' } },
  })
  await server.waitForReady(10000)
  server.stopTickInterval()
  server.doDaylightCycle = false
  await server.pregenWorld(server.overworld, 2)
  // Keep the pitch loaded while inference runs without a connected spectator.
  const pitchLease = { world: server.overworld, loadedChunks: {} }
  for (const chunk of new Set(initial.tiles.map((t) => (t.x >> 4) + ',' + (t.z >> 4)))) {
    const [x, z] = chunk.split(',').map(Number)
    server._worldLoadPlayerChunk(x, z, pitchLease)
  }
  server.getSpawnPoint = async () => new Vec3(13.5, FLOOR + 13, 14.5)
  const viewers = new Set()
  const nativeSeats = new Map()
  const nativeId = (p) => initial.players.find((seat) => name(seat) === p._client?.username)?.id
  const entityId = (id) => nativeSeats.get(id)?.id ?? 40000 + id
  const uuid = (id) => nativeSeats.get(id)?._client.uuid ?? profile[id]
  const renderable = (player) => !onSeatReady || nativeSeats.has(player.id)
  const camera = (serverPlayer, seat) => {
    const pose = position(seat, serverPlayer.id)
    serverPlayer.position = new Vec3(pose.x, pose.y, pose.z)
    serverPlayer._client.write('position', {
      x: pose.x,
      y: pose.y,
      z: pose.z,
      yaw: (pose.yaw * 360) / 256,
      pitch: 0,
      flags: 0,
      teleportId: 1,
    })
  }
  let current = initial
  let blocks = new Map()
  const poses = new Map(),
    kits = new Map(),
    active = new Set()
  let scores = []
  let shownItems = new Map()
  const itemProfiles = [randomUUID(), randomUUID(), randomUUID()]
  function floatingItems(s) {
    const next = new Map()
    if (s.ladder?.mode === 'loose') {
      const t = s.tiles[s.ladder.x + 27 * s.ladder.z]
      next.set(2, { name: 'ladder', x: t.x + 0.5, y: FLOOR + 1.15 + t.height, z: t.z + 0.5 })
    }
    for (const f of s.flags)
      if (f.flight) {
        const q = flightPoint(f.flight, s.tick)
        next.set(f.team, {
          name: flagBlocks[f.team],
          x: q.x + 0.5,
          y: FLOOR + 1 + q.y,
          z: q.z + 0.5,
        })
      }
    return next
  }
  function spawnItem(p, id, b) {
    const entityId = 41000 + id
    p._client.write('spawn_entity', {
      entityId,
      objectUUID: itemProfiles[id],
      type: server.registry.entitiesByName.item.id,
      x: b.x,
      y: b.y,
      z: b.z,
      pitch: 0,
      yaw: 0,
      objectData: 0,
      velocity: { x: 0, y: 0, z: 0 },
    })
    p._client.write('entity_metadata', {
      entityId,
      metadata: [
        { key: 5, type: 7, value: true },
        {
          key: 7,
          type: 6,
          value: { present: true, itemId: server.registry.itemsByName[b.name].id, itemCount: 1 },
        },
      ],
    })
  }
  function updateItems(s) {
    const next = floatingItems(s)
    for (const [id, b] of next) {
      const prev = shownItems.get(id)
      if (!prev) {
        for (const p of viewers) spawnItem(p, id, b)
      } else if (prev.x !== b.x || prev.y !== b.y || prev.z !== b.z)
        for (const p of viewers)
          p._client.write('entity_teleport', {
            entityId: 41000 + id,
            x: b.x,
            y: b.y,
            z: b.z,
            pitch: 0,
            yaw: 0,
            onGround: false,
          })
    }
    for (const id of shownItems.keys())
      if (!next.has(id))
        for (const p of viewers) p._client.write('entity_destroy', { entityIds: [41000 + id] })
    shownItems = next
  }
  function writeBlock(x, y, z, name) {
    const v = new Vec3(x, y, z)
    server.overworld.sync.setBlockStateId(v, server.registry.blocksByName[name].defaultState)
    for (const p of viewers)
      p._client.write('block_change', {
        location: v,
        type: server.registry.blocksByName[name].defaultState,
      })
  }
  function sendClock(p, tick) {
    p._client.write('update_time', { age: BigInt(tick), time: -6000n })
  }
  function gear(p, player) {
    const item = (n) => ({ present: true, itemId: server.registry.itemsByName[n].id, itemCount: 1 })
    p._client.write('entity_equipment', {
      entityId: entityId(player.id),
      equipments: [
        { slot: 5, item: item(caps[player.team]) },
        {
          slot: 0,
          item: player.hasLadder
            ? item('ladder')
            : player.carrying == null
              ? { present: false }
              : item(flagBlocks[player.carrying]),
        },
      ],
    })
  }
  function spawnActor(p, player) {
    p._client.write('named_entity_spawn', {
      ...position(player, entityId(player.id)),
      playerUUID: uuid(player.id),
    })
    p._client.write('entity_head_rotation', {
      entityId: entityId(player.id),
      headYaw: yaw[player.facing] ?? 0,
    })
    gear(p, player)
  }
  function score(p, team, value) {
    p._client.write('scoreboard_score', {
      itemName: teamNames[team],
      action: 0,
      scoreName: 'capture',
      value,
    })
  }
  function apply(s) {
    const next = new Map()
    s = { ...s, tiles: s.tiles ?? current.tiles }
    for (const t of s.tiles) {
      if (t.kind === 'void') continue
      for (let dy = 0; dy <= t.height; dy++) {
        const id = t.x + 27 * t.z + 297 * dy
        const b = { x: t.x, y: FLOOR + dy, z: t.z, name: material[t.kind] }
        next.set(id, b)
      }
    }
    for (const f of s.flags) {
      if (f.carrier != null || f.flight) continue
      const floor = s.tiles[f.x + f.z * 27]?.height ?? 0
      let dy = floor + 1
      while (next.has(f.x + f.z * 27 + 297 * dy)) dy++
      next.set(f.x + f.z * 27 + 297 * dy, {
        x: f.x,
        y: FLOOR + dy,
        z: f.z,
        name: flagBlocks[f.team],
      })
    }
    for (const [id, b] of next)
      if (blocks.get(id)?.name !== b.name) writeBlock(b.x, b.y, b.z, b.name)
    for (const [id, b] of blocks) if (!next.has(id)) writeBlock(b.x, b.y, b.z, 'air')
    blocks = next
    for (const player of s.players) {
      if (!renderable(player)) continue
      if (player.wait > 0) {
        const bound = nativeSeats.get(player.id)
        if (
          bound &&
          (bound.position.x !== player.x + 0.5 ||
            bound.position.y !== FLOOR + 1 + player.y ||
            bound.position.z !== player.z + 0.5)
        )
          camera(bound, player)
        if (active.delete(player.id))
          for (const p of viewers)
            p._client.write('entity_destroy', { entityIds: [entityId(player.id)] })
        poses.delete(player.id)
        kits.delete(player.id)
        continue
      }
      if (!active.has(player.id)) {
        for (const p of viewers) spawnActor(p, player)
        active.add(player.id)
      }
      const equipment = player.hasLadder ? 'ladder' : player.carrying
      if (kits.get(player.id) !== equipment) {
        kits.set(player.id, equipment)
        for (const p of viewers) gear(p, player)
      }
      const pose = position(player, entityId(player.id)),
        signature = [pose.x, pose.y, pose.z, pose.yaw].join(',')
      if (poses.get(player.id) === signature) continue
      poses.set(player.id, signature)
      if (nativeSeats.has(player.id)) camera(nativeSeats.get(player.id), player)
      for (const viewer of viewers) {
        viewer._client.write('entity_teleport', pose)
        viewer._client.write('entity_head_rotation', { entityId: pose.entityId, headYaw: pose.yaw })
      }
    }
    for (const [team, value] of s.score.entries())
      if (scores[team] !== value) for (const p of viewers) score(p, team, value)
    scores = [...s.score]
    updateItems(s)
    for (const p of [...viewers, ...nativeSeats.values()]) sendClock(p, s.tick)
    current = s
  }
  if (onControl)
    server.commands.add({
      base: 'replay',
      usage: '/replay play|pause|step|restart|radio',
      info: 'Control the banner replay.',
      onlyPlayer: true,
      parse: (str) => str.trim() || 'help',
      action: (command, { player }) => onControl(command, player),
    })
  function announce(p, players) {
    if (players.length)
      p._client.write('player_info', {
        action: 'add_player',
        data: players.map((player) => ({
          uuid: uuid(player.id),
          name: name(player),
          properties: [],
          gamemode: 2,
          ping: 0,
        })),
      })
  }
  server.on('newPlayer', (p) => {
    const id = onSeatReady ? nativeId(p) : undefined
    if (onSeatReady) {
      // Seat bodies use the actual connected player's entity ID. The match handles all
      // spawns and hides, including those on tags, before releasing each clock packet.
      const vanillaSpawn = p.spawnEntity
      p.spawnEntity = (entity) => {
        if (nativeId(entity) === undefined) vanillaSpawn(entity)
      }
    }
    if (id !== undefined) {
      p.sendSelfPosition = () => camera(p, current.players[id])
      for (const action of ['move', 'look', 'dug', 'attack'])
        p.on(action + '_cancel', (_data, cancel) => cancel(false))
      p.once('spawned', () => {
        nativeSeats.set(id, p)
        const seat = current.players[id]
        camera(p, seat)
        sendClock(p, current.tick)
        for (const v of viewers) {
          announce(v, [seat])
          if (seat.wait <= 0) spawnActor(v, seat)
        }
        if (seat.wait <= 0) active.add(id)
        onSeatReady(id, p._client)
      })
      p._client.once('end', () => {
        if (nativeSeats.get(id) === p) nativeSeats.delete(id)
      })
      return
    }
    p.once('spawned', () => {
      p.yaw = 180
      p.pitch = 45
      p.sendSelfPosition()
      p._client.write('abilities', { flags: 7, flyingSpeed: 0.05, walkingSpeed: 0.1 })
      viewers.add(p)
      sendClock(p, current.tick)
      for (const [id, item] of shownItems) spawnItem(p, id, item)
      const available = current.players.filter(renderable)
      announce(p, available)
      for (const player of available) if (player.wait <= 0) spawnActor(p, player)
      p._client.write('scoreboard_objective', {
        name: 'capture',
        action: 0,
        displayText: JSON.stringify({ text: 'Capture the Banner' }),
        type: 0,
      })
      p._client.write('scoreboard_display_objective', { position: 1, name: 'capture' })
      for (const [team, value] of current.score.entries()) score(p, team, value)
      onSpectator?.(p)
    })
    p._client.once('end', () => viewers.delete(p))
  })
  apply(initial)
  return {
    port: server.listeningPort,
    apply,
    broadcast: (text) => {
      for (const p of viewers) p.chat(text)
    },
    close: async () => {
      server.stopTickInterval()
      await server.quit()
    },
  }
}
