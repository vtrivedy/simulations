import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { advance, createMatch, observe, snapshot } from './engine.js'
import { policy } from './policy.js'
import { FLOOR, VERSION, openMinecraftWorld } from './mc-world.js'

const require = createRequire(new URL('../../block-party/package.json', import.meta.url))
const { Vec3 } = require('vec3'),
  mineflayer = require('mineflayer')
const display = ['Ember', 'Tide'],
  banner = ['red_banner', 'light_blue_banner']
const terrain = {
  grass: 'grass_block',
  plank: 'oak_planks',
  void: 'air',
  dirt: 'dirt',
  rock: 'stone',
  home: 'smooth_stone',
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const jobs = [
  [641, ['balanced', 'rush']],
  [642, ['guard', 'balanced']],
  [643, ['rush', 'rush']],
  [644, ['balanced', 'balanced']],
  [645, ['rush', 'balanced']],
  [646, ['balanced', 'guard']],
  [647, ['guard', 'rush']],
  [648, ['rush', 'guard']],
]
const host = await openMinecraftWorld(snapshot(createMatch(jobs[0][0])))
const bot = mineflayer.createBot({
  host: '127.0.0.1',
  port: host.port,
  username: 'NativeAudit',
  version: VERSION,
  auth: 'offline',
  physicsEnabled: false,
})
const spawned = once(bot, 'spawn', { signal: AbortSignal.timeout(15000) })
const report = {
  protocol: VERSION,
  engineHash: digest(await readFile(new URL('./engine.js', import.meta.url))),
  policyHash: digest(await readFile(new URL('./policy.js', import.meta.url))),
  matches: [],
}
function confirm(frame, counts) {
  assert.equal(bot.time.age, frame.tick)
  const actualScores = Object.fromEntries(
    bot.scoreboard.sidebar.items.map((i) => [i.name, i.value]),
  )
  assert.deepEqual(
    display.map((t) => actualScores[t]),
    frame.score,
  )
  counts.clocks++
  counts.scoreboards++
  for (const p of frame.players) {
    const actor = bot.players[display[p.team] + ((p.id % 6) + 1)]?.entity
    if (p.wait > 0) {
      assert.ok(!actor, 'Respawning player is visible.')
      counts.hidden++
    } else {
      assert.ok(actor, 'Active player is missing.')
      assert.deepEqual(
        [actor.position.x, actor.position.y, actor.position.z],
        [p.x + 0.5, FLOOR + 1 + p.y, p.z + 0.5],
      )
      assert.equal(actor.heldItem?.name ?? null, p.carrying == null ? null : banner[p.carrying])
      if (p.carrying != null) counts.carriers++
    }
    counts.players++
  }
  // Independently reconstruct each vertical column as it ought to appear to a stock client.
  const standing = frame.flags.filter((f) => f.carrier == null)
  for (const t of frame.tiles) {
    const column = t.kind === 'void' ? [] : Array(t.height + 1).fill(terrain[t.kind])
    for (const f of standing.filter((f) => f.x === t.x && f.z === t.z)) {
      column[Math.max(t.height + 1, column.length)] = banner[f.team]
      counts.banners++
    }
    for (let y = 0; y <= 3; y++) {
      const expected = column[y] ?? 'air'
      assert.equal(
        bot.blockAt(new Vec3(t.x, FLOOR + y, t.z))?.name,
        expected,
        'Wrong block at ' + [t.x, FLOOR + y, t.z] + ' tick ' + frame.tick,
      )
      counts.blocks++
    }
  }
  counts.frames++
}
async function show(frame, counts) {
  const arrived = once(bot._client, 'update_time', { signal: AbortSignal.timeout(3000) })
  host.apply(frame)
  await arrived.catch((error) => {
    throw Error(
      'Native clock timeout at ' +
        frame.tick +
        ', age ' +
        bot.time.age +
        ', ended ' +
        bot._client.ended,
      { cause: error },
    )
  })
  confirm(frame, counts)
}
try {
  await spawned.catch((error) => {
    throw Error('Native spawn failed', { cause: error })
  })
  const until = Date.now() + 6000
  while (
    !bot.players.Ember1?.entity ||
    !bot.blockAt(new Vec3(26, FLOOR, 10)) ||
    !bot.scoreboard.sidebar
  ) {
    if (Date.now() > until) throw Error('Native spectator could not initialize')
    await delay(10)
  }
  for (const [seed, styles] of jobs) {
    const state = createMatch(seed),
      memories = Array.from({ length: 12 }, () => ({}))
    const counts = {
      frames: 0,
      clocks: 0,
      scoreboards: 0,
      players: 0,
      carriers: 0,
      hidden: 0,
      blocks: 0,
      banners: 0,
    }
    await show(snapshot(state), counts)
    while (!state.done) {
      const actions = state.players.map((p) =>
        policy(observe(state, p.id), memories[p.id], styles[p.team]),
      )
      actions.forEach((a, id) => (memories[id] = a.memory))
      const frames = []
      advance(state, actions, (frame) => frames.push(frame))
      for (const frame of frames) await show(frame, counts)
    }
    const events = {}
    for (const e of state.events) events[e.type] = (events[e.type] ?? 0) + 1
    report.matches.push({
      seed,
      styles,
      decisions: state.turn * 12,
      finalTick: state.tick,
      score: state.score,
      events,
      checks: counts,
    })
    console.log(
      'Native match complete: ' +
        seed +
        ' · ' +
        state.score.join('–') +
        ' · ' +
        counts.frames +
        ' frames',
    )
  }
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(report, null, 2) + '\n')
} finally {
  bot.quit()
  await delay(100)
  await host.close()
}
process.exit(0)
