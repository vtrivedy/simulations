// Inspect the two returns by Tide 7 on seed 7141 with the match's original referee.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { verifyRecordingRuntime } from './recording-protocol.js'

const [run, runtime, output] = process.argv.slice(2)
if (!output) throw Error('Pass the base run, its pinned league directory, and an output file')
const { advance, observe } = await import(pathToFileURL(resolve(runtime, 'engine.js')))
const load = (name) => JSON.parse(gunzipSync(readFileSync(join(run, name + '.gz'))))
const state = (n) => load('state-' + n).state
verifyRecordingRuntime(runtime, load('state-4'))
const turn = (n) => load('turn-' + n)
const proof = { seed: state(4).seed, startTick: 160, endTick: 1000, placement: [], radio: [] }
assert.equal(proof.seed, 7141)
const readAction = (n, id) => {
  const a = turn(n).actions[id]
  return { tick: n * 40, id, command: a.command, message: a.message, note: a.memory.note }
}
for (const [n, id, x] of [[4, 2, 12], [6, 2, 13], [14, 8, 14]]) {
  const order = readAction(n, id)
  assert.deepEqual(order.command, { op: 'place', x, z: 5 })
  const f = turn(n).frames.at(-1)
  const event = f.events.find(e => e.type === 'place' && e.actor === id && e.x === x && e.z === 5)
  assert.ok(event)
  proof.placement.push({ ...order, landedAt: event.tick })
}
for (const [n, from, to] of [[10, 7, 8], [11, 7, 8], [12, 7, 8], [14, 8, 7]]) {
  const order = readAction(n, from)
  const o = turn(n + 1).observations[to]
  assert.ok(o.inbox.some(m => m.from === from && m.tick === order.tick && m.text === order.message))
  proof.radio.push({ ...order, to, receivedAt: o.tick })
}
proof.carrierAfterBuildReport = readAction(15, 7)
const actual = state(14)
const gapIndex = actual.tiles.findIndex(t => t.x === 14 && t.z === 5)
const before = structuredClone(actual.tiles[gapIndex])
assert.equal(before.kind, 'void')
const waiting = structuredClone(actual)
const orders = turn(14).actions
const alternate = structuredClone(orders)
alternate[8].command = { op: 'wait' }
advance(actual, orders)
advance(waiting, alternate)
assert.deepEqual(actual, state(15))
assert.equal(actual.tiles[gapIndex].kind, 'plank')
assert.deepEqual(waiting.tiles[gapIndex], before)
proof.buildCheck = { actualTile: actual.tiles[gapIndex], builderWaitsTile: waiting.tiles[gapIndex] }

// Could repairing at the first opportunity have saved the original raid?
proof.firstRaid = []
for (const earlyRepair of [false, true]) {
  const first = state(10)
  const approach = turn(10).actions
  if (earlyRepair) approach[8].command = { op: 'place', x: 14, z: 5 }
  advance(first, approach)
  const original = turn(11).actions
  const options = observe(first, 7).options
  const retained = []
  for (const command of options) {
    const next = structuredClone(first)
    const orders = structuredClone(original)
    orders[7].command = command
    advance(next, orders)
    const carrier = next.flags[0].carrier
    if (carrier !== null) retained.push({ command, carrier, at: next.tick })
  }
  assert.deepEqual(retained, [{ command: { op: 'pass', target: 8 }, carrier: 8, at: 480 }])
  proof.firstRaid.push({
    earlyRepair, at: first.tick, ownFlagReturnedBy: first.events.find(e => e.tick === 408 && e.type === 'return')?.actor,
    legalCarrierOrders: options.length, retained,
  })
}

const crossing = state(22)
const holeRestored = structuredClone(crossing)
holeRestored.tiles[gapIndex] = structuredClone(before)
const destinations = (s) => observe(s, 7).options.filter(c => c.op === 'go' && c.x > 13)
proof.crossing = {
  tick: crossing.tick, from: [crossing.players[7].x, crossing.players[7].z],
  order: readAction(22, 7), withPlank: destinations(crossing), withoutPlank: destinations(holeRestored),
}
assert.deepEqual(proof.crossing.from, [13, 5])
assert.ok(proof.crossing.withPlank.some(c => c.x === 18 && c.z === 5))
assert.deepEqual(proof.crossing.withoutPlank, [])
let restored = state(4)
const events = []
for (let n = 4; n < 25; n++) {
  const t = turn(n)
  assert.deepEqual(restored, state(n))
  const positions = []
  advance(restored, t.actions, f => positions.push([f.tick, f.players[7].x, f.players[7].z]))
  assert.deepEqual(positions, t.frames.map(f => [f.tick, f.players[7].x, f.players[7].z]))
  if (n === 22) proof.crossing.recordedPositions = positions
  events.push(...restored.events.filter(e => e.tick > t.tick && ['steal', 'tag', 'capture'].includes(e.type)))
}
const committedEnd = existsSync(join(run, 'state-25.gz')) ? state(25) : load('checkpoint').state
assert.deepEqual(restored, committedEnd)
proof.carrierEvents = events.filter(e => e.actor === 7 || e.type === 'tag' && e.target === 7)
assert.ok(proof.carrierEvents.some(e => e.type === 'tag' && e.tick === 441 && e.actor === 2))
assert.ok(proof.carrierEvents.some(e => e.type === 'capture' && e.tick === 968))
proof.scoreAtEndOfClip = restored.score
writeFileSync(output, JSON.stringify(proof, null, 2) + '\n')
