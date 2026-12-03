import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { openMinecraftSeats } from './mc-seats.js'
import { VERSION, FLOOR } from './mc-world.js'
import { createMatch, snapshot, observe, advance } from './engine.js'
import { policy } from './policy.js'

const require = createRequire(new URL('../../block-party/package.json', import.meta.url))
const auditSeed = 651,
  state = createMatch(auditSeed),
  memories = Array.from({ length: 12 }, () => ({})),
  names = ['Ember', 'Tide']
const checks = {
  barriers: 0,
  frames: 0,
  actorIdentities: 0,
  activePoses: 0,
  hidden: 0,
  carrierItems: 0,
  scoreboards: 0,
  issuedMessages: 0,
}
let duringWait,
  watcher,
  lateReply = false
const host = await openMinecraftSeats(snapshot(state), {
  port: 0,
  decide: async (obs, mem) => {
    if (obs.tick === 0 && obs.id === 11) {
      const start = Date.now(),
        before = watcher.time.age
      await delay(1250)
      duringWait = {
        before,
        after: watcher.time.age,
        wallMs: Date.now() - start,
        otherReplies: host.stats.reduce((n, s) => n + s.replies, 0),
      }
      assert.equal(duringWait.after, before)
      assert.equal(duringWait.otherReplies, 11)
      lateReply = true
    }
    return policy(obs, mem || {}, 'balanced')
  },
})
try {
  watcher = require('mineflayer').createBot({
    host: '127.0.0.1',
    port: host.port,
    version: VERSION,
    auth: 'offline',
    username: 'MatchObserver',
    physicsEnabled: false,
    viewDistance: 'tiny',
  })
  await once(watcher, 'spawn', { signal: AbortSignal.timeout(12000) })
  for (let n = 0; !(watcher.players.Ember1?.entity && watcher.scoreboard.sidebar) && n < 400; n++)
    await delay(10)
  assert.ok(watcher.scoreboard.sidebar)
  function check(f) {
    assert.equal(watcher.time.age, f.tick)
    assert.deepEqual(
      Object.fromEntries(watcher.scoreboard.sidebar.items.map((i) => [i.name, i.value])),
      Object.fromEntries(names.map((n, i) => [n, f.score[i]])),
    )
    checks.scoreboards++
    for (const p of f.players) {
      const e = watcher.players[host.stats[p.id].profile]?.entity
      if (p.wait) {
        assert.ok(!e)
        checks.hidden++
      } else {
        assert.equal(e?.id, host.stats[p.id].entityId)
        checks.actorIdentities++
        assert.deepEqual(
          [e.position.x, e.position.y, e.position.z],
          [p.x + 0.5, FLOOR + 1 + p.y, p.z + 0.5],
        )
        checks.activePoses++
        assert.equal(
          e.heldItem?.name ?? null,
          p.carrying == null ? null : ['red_banner', 'light_blue_banner'][p.carrying],
        )
        if (p.carrying !== null) checks.carrierItems++
      }
    }
    checks.frames++
  }
  check(snapshot(state))
  while (!state.done) {
    const obs = state.players.map((p) => observe(state, p.id))
    const actions = await host.decideAll(obs, memories)
    assert.ok(lateReply)
    assert.equal(state.tick, obs[0].tick)
    checks.barriers++
    const frames = []
    actions.forEach((a, id) => {
      memories[id] = a.memory
      if (a.message) checks.issuedMessages++
    })
    advance(state, actions, (f) => frames.push(f))
    for (const f of frames) {
      const seen = once(watcher._client, 'update_time', { signal: AbortSignal.timeout(5000) })
      host.apply(f)
      await seen
      check(f)
    }
  }
  const events = {}
  for (const e of state.events) events[e.type] = (events[e.type] ?? 0) + 1
  assert.equal(new Set(host.stats.map((s) => s.entityId)).size, 12)
  for (const s of host.stats) {
    assert.equal(s.observations, state.turn)
    assert.equal(s.replies, state.turn)
    assert.equal(s.positionChecks, state.turn)
    assert.equal(s.clockChecks, state.turn)
  }
  const result = {
    source: 'scripted (balanced vs balanced)',
    seed: auditSeed,
    protocol: VERSION,
    sockets: 13,
    finalTick: state.tick,
    score: state.score,
    events,
    checks,
    duringWait,
    seats: host.stats,
  }
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(result, null, 2) + '\n')
  console.log(JSON.stringify({ seed: auditSeed, score: state.score, checks, duringWait }))
} finally {
  watcher?.quit()
  await host.close()
}
process.exit(0)
