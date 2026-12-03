import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { createMatch, advance, snapshot } from './engine.js'
import { FLOOR, VERSION, openMinecraftWorld } from './mc-world.js'
const require = createRequire(new URL('../../block-party/package.json', import.meta.url))
const { Vec3 } = require('vec3'),
  { createBot } = require('mineflayer')
const s = createMatch(12, { halfTicks: 120, leadPass: true, ladder: true })
for (const [id, x, z, facing] of [
  [0, 10, 5, 'N'],
  [1, 5, 4, 'S'],
  [2, 3, 5, 'E'],
]) {
  Object.assign(s.players[id], { x, z, y: s.tiles[z * 27 + x].height, facing })
}
Object.assign(s.ladder, { x: 10, z: 4 })
s.players[2].carrying = 1
Object.assign(s.flags[1], { carrier: 2, x: 3, z: 5 })
const host = await openMinecraftWorld(snapshot(s))
const bot = createBot({
  host: '127.0.0.1',
  port: host.port,
  username: 'RematchWitness',
  version: VERSION,
  auth: 'offline',
  viewDistance: 'tiny',
  physicsEnabled: false,
})
const evidence = {
  source: 'controlled simultaneous commands from a legal rematch state',
  seed: s.seed,
  protocol: VERSION,
  checks: [],
}
try {
  await once(bot, 'spawn', { signal: AbortSignal.timeout(12000) })
  const limit = Date.now() + 5000
  while (
    !bot.players.Ember1?.entity ||
    !bot.entities[41002] ||
    !bot.blockAt(new Vec3(10, FLOOR, 4))
  ) {
    if (Date.now() > limit) throw Error('Native start timeout')
    await delay(10)
  }
  const dropped = (e) =>
    e.getDroppedItem?.()?.name ?? bot.registry.items[e.metadata[7]?.itemId]?.name
  assert.equal(dropped(bot.entities[41002]), 'ladder')
  evidence.checks.push({ tick: 0, looseItem: dropped(bot.entities[41002]) })
  const play = async (choices) => {
    const orders = s.players.map((p) => ({ command: choices[p.id] ?? { op: 'wait' } })),
      frames = []
    advance(s, orders, (f) => frames.push(f))
    for (const f of frames) {
      const arrived = once(bot._client, 'update_time', { signal: AbortSignal.timeout(5000) })
      host.apply(f)
      await arrived
      assert.equal(bot.time.age, f.tick)
      if (f.tick === 20) {
        assert.equal(dropped(bot.entities[41001]), 'light_blue_banner')
        assert.ok(bot.entities[41001].position.y > FLOOR + 2)
        assert.ok(!bot.players.Ember3.entity.heldItem)
        evidence.checks.push({
          tick: f.tick,
          airborneItem: dropped(bot.entities[41001]),
          nativeY: bot.entities[41001].position.y,
        })
      }
      if (f.tick === 40) {
        assert.equal(bot.players.Ember1.entity.heldItem?.name, 'ladder')
        assert.equal(bot.players.Ember2.entity.heldItem?.name, 'light_blue_banner')
        assert.ok(!bot.entities[41001] && !bot.entities[41002])
        evidence.checks.push({ tick: f.tick, ladderHolder: 'Ember1', flagCatcher: 'Ember2' })
      }
      if (f.tick === 80) {
        assert.equal(bot.blockAt(new Vec3(10, FLOOR + 1, 4)).name, 'scaffolding')
        assert.ok(!bot.players.Ember1.entity.heldItem)
        evidence.checks.push({ tick: f.tick, standingSupport: 'scaffolding' })
      }
      if (f.tick === 115) {
        assert.equal(bot.players.Ember1.entity.position.y, FLOOR + 3)
        evidence.checks.push({ tick: f.tick, onDeckFeetY: bot.players.Ember1.entity.position.y })
      }
      if (f.tick === 120) {
        assert.equal(f.period, 2)
        assert.equal(bot.players.Ember1.entity.position.x, 23.5)
        assert.equal(bot.blockAt(new Vec3(10, FLOOR + 1, 4)).name, 'scaffolding')
        assert.equal(bot.blockAt(new Vec3(24, FLOOR + 1, 5)).name, 'red_banner')
        evidence.checks.push({
          tick: f.tick,
          period: f.period,
          emberSpawnX: 23.5,
          emberBannerX: 24,
          retainedLadder: true,
        })
      }
    }
  }
  await play({
    0: { op: 'takeLadder', x: 10, z: 4 },
    1: { op: 'go', x: 5, z: 5 },
    2: { op: 'throw', x: 5, z: 5 },
  })
  await play({ 0: { op: 'deployLadder', x: 10, z: 4 } })
  await play({ 0: { op: 'go', x: 10, z: 3 } })
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(evidence, null, 2) + '\n')
  console.log(JSON.stringify(evidence))
} finally {
  bot.quit()
  await delay(60)
  await host.close()
}
process.exit(0)
