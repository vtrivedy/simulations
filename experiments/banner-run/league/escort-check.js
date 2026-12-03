// Test whether the escort's preceding movement made the automatic recovery possible.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { advance } from './engine.js'
const [dir, branchPath, out] = process.argv.slice(2)
const read = (p) => JSON.parse(gunzipSync(readFileSync(p)))
const start = read(join(dir, 'state-8.gz')).state
const approach = read(join(dir, 'turn-8.gz'))
const branch = read(branchPath)
const results = []
for (const follow of [true, false]) {
  const state = structuredClone(start),
    a = structuredClone(approach.actions),
    b = structuredClone(branch.turns[0].actions)
  if (!follow) a[9].command = { op: 'wait' }
  advance(state, a)
  const b9 = state.players[9]
  const escortAtContact = [b9.x, b9.z]
  // Hold the displaced player's next command if the old absolute waypoint is
  // out of range. Contact occurs at tick 361, before anyone can take a step.
  if (!follow) b[9].command = { op: 'wait' }
  advance(state, b)
  const events = state.events.filter(
    (e) => e.tick > 360 && e.tick <= 400 && ['drop', 'steal', 'return', 'tag'].includes(e.type),
  )
  results.push({ follow, escortAtContact, events, flag: state.flags[0] })
}
assert.equal(results[0].flag.carrier, 9)
writeFileSync(out, JSON.stringify(results, null, 2) + '\n')
console.log(
  results.map((r) => [
    r.follow,
    r.events.map((e) => [e.tick, e.type, e.actor]),
    r.flag.carrier,
    r.flag.x,
    r.flag.z,
  ]),
)
