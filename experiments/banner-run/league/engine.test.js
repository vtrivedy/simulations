import test from 'node:test'
import assert from 'node:assert/strict'
import { createMatch, advance, observe, WIDTH } from './engine.js'
import { policy } from './policy.js'

const wait = () => Array.from({ length: 12 }, () => ({ command: { op: 'wait' }, message: '' }))
const relocate = (s, id, x, z, facing = 'E') =>
  Object.assign(s.players[id], { x, z, facing, y: s.tiles[z * WIDTH + x].height })
function orders(s, commands) {
  const batch = wait()
  for (const [id, cmd] of Object.entries(commands)) {
    assert.ok(
      observe(s, +id).options.some((o) => Object.keys(cmd).every((k) => o[k] === cmd[k])),
      JSON.stringify(cmd),
    )
    batch[id].command = cmd
  }
  return batch
}
function carry(s, id, flag) {
  const p = s.players[id]
  p.carrying = flag
  Object.assign(s.flags[flag], { x: p.x, z: p.z, carrier: id })
}
test('observations and radio are seat-local and delivery takes one decision', () => {
  const s = createMatch()
  const o = observe(s, 0)
  o.tiles[0].kind = 'test'
  assert.notEqual(observe(s, 0).tiles[0].kind, 'test')
  assert.ok(!('seed' in o))
  const batch = wait()
  batch[0].message = 'south span'
  batch[6].message = 'north span'
  assert.equal(o.inbox.length, 0)
  advance(s, batch)
  for (const p of s.players)
    assert.deepEqual(observe(s, p.id).inbox, [
      { from: p.team ? 6 : 0, text: p.team ? 'north span' : 'south span', tick: 0 },
    ])
  advance(s, wait())
  assert.deepEqual(observe(s, 0).inbox, [])
})
test('one turn caps travel at five blocks, admits only visible waypoints and charges no wall time', () => {
  const s = createMatch(1),
    o = observe(s, 0)
  const go = o.options.filter((c) => c.op === 'go')
  assert.ok(
    go.every(
      (c) =>
        Math.abs(c.x - o.self.x) + Math.abs(c.z - o.self.z) <= 5 &&
        o.tiles.some((t) => t.x === c.x && t.z === c.z),
    ),
  )
  const dest = go.find((c) => Math.abs(c.x - o.self.x) + Math.abs(c.z - o.self.z) === 5)
  const frames = []
  advance(s, orders(s, { 0: dest }), (f) => frames.push(f))
  assert.equal(s.tick, 40)
  assert.equal(frames.length, 8)
  assert.equal(frames[0].players[0].x, o.self.x)
  assert.deepEqual([s.players[0].x, s.players[0].z], [dest.x, dest.z])
})
test('a contested bridge consumes one plank and becomes traversable for both teams', () => {
  const s = createMatch(8)
  const z = Array.from({ length: 11 }, (_, i) => i).find(
    (z) => s.tiles[z * WIDTH + 13].kind === 'void' && s.tiles[z * WIDTH + 12].kind === 'plank',
  )
  relocate(s, 0, 12, z)
  relocate(s, 6, 14, z, 'W')
  const place = { op: 'place', x: 13, z }
  advance(s, orders(s, { 0: place, 6: place }))
  assert.equal(s.players[0].planks + s.players[6].planks, 3)
  assert.equal(s.events.filter((e) => e.type === 'place').length, 1)
  for (const id of [0, 6])
    assert.ok(observe(s, id).options.some((c) => c.op === 'go' && c.x === 13 && c.z === z))
})
test('a physical scaffold enables a climb and excavation lowers its occupant', () => {
  const s = createMatch(12)
  relocate(s, 0, 6, 5)
  relocate(s, 1, 7, 6)
  advance(s, orders(s, { 0: { op: 'place', x: 7, z: 5 } }))
  assert.equal(s.players[0].planks, 1)
  advance(s, orders(s, { 0: { op: 'go', x: 8, z: 5 } }))
  assert.equal(s.players[0].y, 2)
  advance(s, orders(s, { 1: { op: 'go', x: 7, z: 5 } }))
  advance(s, orders(s, { 1: { op: 'dig', x: 8, z: 5 } }))
  assert.equal(s.players[0].y, 0)
  assert.equal(s.tiles[5 * WIDTH + 8].height, 0)
})
test('passing at the start of a turn can beat an adjacent tag; respawn takes forty ticks', () => {
  const s = createMatch(12)
  relocate(s, 0, 19, 3)
  relocate(s, 1, 18, 3)
  relocate(s, 6, 20, 3, 'W')
  carry(s, 0, 1)
  advance(s, orders(s, { 0: { op: 'pass', target: 1 }, 6: { op: 'tag', target: 0 } }))
  assert.deepEqual(
    s.events.filter((e) => ['handoff', 'tag'].includes(e.type)).map((e) => [e.tick, e.type]),
    [
      [1, 'handoff'],
      [1, 'tag'],
    ],
  )
  assert.equal(s.players[1].carrying, 1)
  assert.equal(s.players[0].wait, 1)
  advance(s, wait())
  assert.ok(s.events.some((e) => e.actor === 0 && e.type === 'respawn' && e.tick === 41))
})
test('a carrier drops when tagged, the defense can recover, and a score can happen with both flags away', () => {
  const s = createMatch(6)
  relocate(s, 0, 19, 3)
  relocate(s, 6, 19, 3, 'W')
  carry(s, 0, 1)
  advance(s, orders(s, { 6: { op: 'tag', target: 0 } }))
  assert.ok(s.events.some((e) => e.type === 'drop'))
  assert.ok(s.events.some((e) => e.type === 'return'))
  const x = createMatch(6)
  relocate(x, 0, 2, 5)
  relocate(x, 6, 24, 5)
  carry(x, 0, 1)
  carry(x, 6, 0)
  x.score = [2, 2]
  advance(x, wait())
  assert.deepEqual(x.score, [3, 3])
  assert.equal(x.tick, 1)
  assert.equal(x.done, true)
})
test('opening observations and policy orders mirror on both physical sides', () => {
  for (let seed = 0; seed < 128; seed++) {
    const a = createMatch(seed),
      b = createMatch(seed, { swapSides: true })
    for (const p of a.players) {
      const left = observe(a, p.id),
        right = observe(b, p.id)
      assert.deepEqual(
        left.tiles.map((t) => [26 - t.x, t.z, t.height, t.kind]).sort(),
        right.tiles.map((t) => [t.x, t.z, t.height, t.kind]).sort(),
      )
      const cmd = { ...policy(left, {}).command }
      if ('x' in cmd) cmd.x = 26 - cmd.x
      if (cmd.dir === 'E') cmd.dir = 'W'
      else if (cmd.dir === 'W') cmd.dir = 'E'
      assert.deepEqual(cmd, policy(right, {}).command)
    }
  }
})
test('a saved decision boundary restarts the same contest and wrong orders leave time untouched', () => {
  const s = createMatch(22)
  advance(s, wait())
  const clone = structuredClone(s)
  assert.throws(() => advance(s, wait().slice(1)))
  assert.equal(s.tick, 40)
  const invalid = wait()
  invalid[11].command = { op: 'go', x: -100, z: 200 }
  assert.throws(() => advance(s, invalid))
  assert.deepEqual(s, clone)
  const actions = s.players.map((p) => policy(observe(s, p.id), {}))
  advance(s, actions)
  advance(clone, actions)
  assert.deepEqual(s, clone)
})
