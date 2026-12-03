import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFile } from 'node:fs/promises'
import { FLOOR, VERSION, openMinecraftWorld } from './mc-world.js'
const require = createRequire(new URL('../../block-party/package.json', import.meta.url))
const mineflayer = require('mineflayer'),
  { Vec3 } = require('vec3')
const seed = 63
function fixture() {
  const tiles = Array.from({ length: 297 }, (_, i) => ({
    x: i % 27,
    z: Math.floor(i / 27),
    kind: 'grass',
    height: 0,
  }))
  tiles[5 * 27 + 13].kind = 'void'
  const players = Array.from({ length: 12 }, (_, id) => ({
    id,
    team: Math.floor(id / 6),
    x: id < 6 ? 4 : 22,
    z: 2 + (id % 6),
    y: 0,
    facing: id < 6 ? 'E' : 'W',
    wait: 0,
    planks: 2,
    carrying: null,
    last: null,
  }))
  return {
    tick: 0,
    score: [0, 0],
    players,
    tiles,
    flags: [
      { team: 0, home: [2, 5], x: 2, z: 5, carrier: null },
      { team: 1, home: [24, 5], x: 24, z: 5, carrier: null },
    ],
    events: [],
  }
}
async function eventually(fn, ms = 5000) {
  for (let i = 0; i < ms / 20; i++) {
    if (fn()) return
    await delay(20)
  }
  throw Error('Client timed out waiting for world state.')
}
async function client(port, username) {
  const b = mineflayer.createBot({
    host: '127.0.0.1',
    port,
    username,
    version: VERSION,
    auth: 'offline',
    viewDistance: 'tiny',
    physicsEnabled: false,
  })
  b.on('error', console.error)
  b.stats = {}
  b._client.on('packet', (_, m) => (b.stats[m.name] = (b.stats[m.name] || 0) + 1))
  await once(b, 'spawn', { signal: AbortSignal.timeout(10000) })
  await eventually(
    () =>
      Object.values(b.entities).filter((e) => e.username && /^(Ember|Tide)/.test(e.username))
        .length === 12,
  )
  return b
}
const tile = (b, x, dy, z) => b.blockAt(new Vec3(x, FLOOR + dy, z))?.name
async function probe() {
  const initial = fixture(),
    host = await openMinecraftWorld(initial)
  const bot = await client(host.port, 'ProbeA')
  const result = {
    seed,
    protocolVersion: VERSION,
    initialActors: Object.values(bot.entities).filter((e) => /^(Ember|Tide)/.test(e.username))
      .length,
  }
  let late
  try {
    await eventually(() => tile(bot, 13, 0, 5) === 'air')
    bot.stats = {}
    let s = structuredClone(initial)
    for (let i = 1; i <= 8; i++) {
      s = { ...s, tick: i * 5 }
      host.apply(s)
    }
    await delay(600)
    result.stationary = {
      frames: 8,
      blocks: bot.stats.block_change ?? 0,
      teleports: bot.stats.entity_teleport ?? 0,
    }
    s = structuredClone(s)
    s.tick += 40
    s.tiles[5 * 27 + 13].kind = 'plank'
    s.players[0].x += 1
    s.players[0].carrying = 1
    s.flags[1].carrier = 0
    s.flags[1].x = s.players[0].x
    s.flags[1].z = s.players[0].z
    s.score = [1, 0]
    host.apply(s)
    await eventually(
      () => tile(bot, 13, 0, 5) === 'oak_planks' && bot.players.Ember1?.entity?.position.x === 5.5,
    )
    result.live = {
      block: tile(bot, 13, 0, 5),
      actorX: bot.players.Ember1.entity.position.x,
      flagAtHome: tile(bot, 2, 1, 5),
      heldItem: bot.players.Ember1.entity.heldItem?.name ?? null,
      score: bot.scoreboard.sidebar?.items?.map((i) => [i.name, i.value]) ?? null,
    }
    const cycleBefore = bot.time.timeOfDay
    await delay(1200)
    result.wait = {
      wallMs: 1200,
      before: cycleBefore,
      after: bot.time.timeOfDay,
      age: bot.time.age,
      entityXAfter: bot.players.Ember1.entity.position.x,
    }
    late = await client(host.port, 'ProbeB')
    await eventually(() => tile(late, 13, 0, 5) === 'oak_planks')
    result.late = {
      actorX: late.players.Ember1.entity.position.x,
      flagAtHome: tile(late, 2, 1, 5),
      heldItem: late.players.Ember1.entity.heldItem?.name ?? null,
      score: late.scoreboard.sidebar?.items?.map((i) => [i.name, i.value]) ?? null,
    }
    s = structuredClone(s)
    s.tick += 5
    s.players[0].wait = 40
    s.players[0].carrying = null
    s.flags[1].carrier = null
    host.apply(s)
    await delay(120)
    result.tag = { avatarVisible: !!bot.players.Ember1.entity, dropBlock: tile(bot, 5, 1, 2) }
    s = structuredClone(s)
    s.tick += 40
    s.players[0].wait = 0
    s.players[0].x = 2
    host.apply(s)
    await delay(120)
    result.respawn = {
      avatarX: bot.players.Ember1.entity?.position.x ?? null,
      carried: bot.players.Ember1.entity?.heldItem?.name ?? null,
    }
    bot.quit()
    late.quit()
    await delay(230)
    late = null
    s = structuredClone(s)
    s.tick += 5
    s.tiles[5 * 27 + 13].kind = 'rock'
    host.apply(s)
    late = await client(host.port, 'ProbeC')
    await delay(250)
    result.emptyServer = {
      terrainAfterReconnect: tile(late, 13, 0, 5),
      flagAfterReconnect: tile(late, 5, 1, 2),
    }
  } finally {
    if (!bot._client.ended) bot.quit()
    late?.quit()
    await delay(150)
    await host.close()
  }
  return result
}
const result = await probe()
assert.equal(result.initialActors, 12)
assert.deepEqual(result.stationary, { frames: 8, blocks: 0, teleports: 0 })
assert.deepEqual(result.live, {
  block: 'oak_planks',
  actorX: 5.5,
  flagAtHome: 'red_banner',
  heldItem: 'light_blue_banner',
  score: [
    ['Ember', 1],
    ['Tide', 0],
  ],
})
assert.deepEqual(result.wait, {
  wallMs: 1200,
  before: 6000,
  after: 6000,
  age: 80,
  entityXAfter: 5.5,
})
assert.deepEqual(result.late, {
  actorX: 5.5,
  flagAtHome: 'red_banner',
  heldItem: 'light_blue_banner',
  score: [
    ['Ember', 1],
    ['Tide', 0],
  ],
})
assert.deepEqual(result.tag, { avatarVisible: false, dropBlock: 'light_blue_banner' })
assert.deepEqual(result.respawn, { avatarX: 2.5, carried: null })
assert.deepEqual(result.emptyServer, {
  terrainAfterReconnect: 'stone',
  flagAfterReconnect: 'light_blue_banner',
})
if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify(result))
process.exit(0)
