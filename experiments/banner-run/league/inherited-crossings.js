// Which players used bridges from the first half after the teams switched ends?
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { verifyRecordingRuntime } from './recording-protocol.js'

const [dir, runtime, output, throughText] = process.argv.slice(2)
if (!output) throw Error('Pass a series or halftime branch, its referee directory and an output path')
const load = name => JSON.parse(gunzipSync(readFileSync(join(dir, name + '.gz'))))
const { createMatch, observe, WIDTH } = await import(pathToFileURL(resolve(runtime, 'engine.js')))
const { verifyHalf } = await import(pathToFileURL(resolve(runtime, 'series.js')))
const archive = load('halftime')
verifyHalf(archive)
const checkpoint = load('checkpoint')
verifyRecordingRuntime(runtime, checkpoint)
assert.equal(checkpoint.halftime.origin, archive.origin)
const throughTick = throughText === undefined ? checkpoint.state.tick : Number(throughText)
assert.ok(Number.isInteger(throughTick) && throughTick % 40 === 0 &&
  throughTick >= archive.tick && throughTick <= checkpoint.state.tick, 'Expected a committed decision boundary')
const initial = createMatch(archive.state.seed, archive.state.config)
const planks = new Map()
for (const e of archive.state.events.filter(e => e.type === 'place' && e.height === 0)) {
  const k = e.x + e.z * WIDTH
  assert.equal(initial.tiles[k].kind, 'void', 'Expected an originally empty bridge tile')
  assert.equal(archive.state.tiles[k].kind, 'plank')
  planks.set(k, e)
}
const entries = [], orders = []
for (let n = archive.state.turn; n < throughTick / 40; n++) {
  const turn = load('turn-' + n), pre = load('state-' + n).state
  const checked = new Set()
  let previous = pre.players
  for (const frame of turn.frames) {
    for (const p of frame.players) {
      const cell = p.x + p.z * WIDTH, built = planks.get(cell), prior = previous[p.id]
      if (!built || prior.wait || p.wait || Math.abs(p.x - prior.x) + Math.abs(p.z - prior.z) !== 1) continue
      entries.push({
        tick: frame.tick, seat: p.id, team: p.team, carrying: p.carrying,
        at: [p.x, p.z], builder: built.actor, builtAt: built.tick,
      })
      const cmd = turn.actions[p.id].command, key = p.id + ':' + cell
      if (cmd.op !== 'go' || checked.has(key)) continue
      checked.add(key)
      const view = turn.observations[p.id]
      assert.ok(view.options.some(c => c.op === 'go' && c.x === cmd.x && c.z === cmd.z))
      let result = 'occupied-at-start'
      if (!pre.players.some(other => !other.wait && other.x === built.x && other.z === built.z)) {
        const altered = structuredClone(pre)
        altered.tiles[cell] = structuredClone(initial.tiles[cell])
        const legal = observe(altered, p.id).options
        result = legal.some(c => c.op === 'go' && c.x === cmd.x && c.z === cmd.z)
          ? 'waypoint-still-available' : 'waypoint-unavailable'
      }
      orders.push({
        tick: turn.tick, seat: p.id, team: p.team, carryingAtStart: view.self.carrying,
        from: [view.self.x, view.self.z], waypoint: [cmd.x, cmd.z],
        plank: [built.x, built.z], builder: built.actor, result,
      })
    }
    previous = frame.players
  }
}
const dependent = orders.filter(o => o.result === 'waypoint-unavailable')
const orderCount = records => new Set(records.map(o => o.tick + ':' + o.seat)).size
const summary = {
  firstHalfGapPlanks: planks.size, entries: entries.length,
  entriesOnOpponentPlanks: entries.filter(e => e.team !== Math.floor(e.builder / 6)).length,
  distinctJerseys: new Set(entries.map(e => e.seat)).size,
  goOrdersUsingPlanks: orderCount(orders),
  ordersRequiringAtLeastOneTestedPlank: orderCount(dependent),
  ordersRequiringAnOpponentPlank: orderCount(dependent.filter(o => o.team !== Math.floor(o.builder / 6))),
}
writeFileSync(output, JSON.stringify({
  seed: archive.state.seed, source: archive.source, origin: archive.origin,
  halftimeTick: archive.tick, throughTick, complete: checkpoint.state.done && throughTick === checkpoint.state.tick,
  scope: 'Each entry is a sampled physical step onto a first-half plank built over a gap. A step onto an opposing team’s plank alone does not prove it was needed. For a recorded run, restore one unoccupied plank to its original gap at order time and recheck the exact waypoint in that jersey’s legal controls. Tests for different tiles of a single order are separate.',
  summary, builds: [...planks.values()], entries, orders,
}, null, 2) + '\n')
console.log(JSON.stringify(summary))
