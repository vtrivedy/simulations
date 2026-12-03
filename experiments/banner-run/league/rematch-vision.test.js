import assert from 'node:assert/strict'
import test from 'node:test'
import { createMatch, observe } from './engine.js'
import { renderPOV } from './pov.js'

function diff(a, b) {
  const left = renderPOV(a).pixels,
    right = renderPOV(b).pixels
  let n = 0
  for (let i = 0; i < left.length; i += 4)
    if (left[i] !== right[i] || left[i + 1] !== right[i + 1] || left[i + 2] !== right[i + 2]) n++
  return n
}
function inView() {
  const s = createMatch(12, { ladder: true })
  Object.assign(s.players[0], { x: 10, z: 3, y: 2, facing: 'E' })
  Object.assign(s.players[1], { x: 12, z: 3, y: 2, facing: 'W' })
  return s
}
test('first-person seats see the loose ladder, a teammate holding it and the ladder in their own hand', () => {
  const s = inView(),
    o = observe(s, 0)
  assert.equal(o.ladder.mode, 'loose')
  assert.ok(diff(o, { ...o, ladder: null }) > 10)
  const carrying = structuredClone(o)
  carrying.ladder = { mode: 'carried', carrier: 1, x: 12, z: 3 }
  carrying.players.find((p) => p.id === 1).hasLadder = true
  assert.ok(
    diff(carrying, {
      ...carrying,
      players: carrying.players.map((p) => ({ ...p, hasLadder: false })),
    }) > 5,
  )
  for (const facing of ['N', 'E', 'S', 'W']) {
    const self = { ...o.self, facing },
      plain = { ...o, self, players: [], flags: [], ladder: null }
    assert.ok(diff(plain, { ...plain, self: { ...self, hasLadder: true } }) > 75)
  }
})
test('unseen ladder substitutions leave the exact same pixels and legal commands', () => {
  const a = inView(),
    b = structuredClone(a)
  Object.assign(a.ladder, { x: 2, z: 0 })
  Object.assign(b.ladder, { x: 1, z: 9 })
  const first = observe(a, 0),
    second = observe(b, 0)
  assert.equal(first.ladder, null)
  assert.deepEqual(first, second)
  assert.equal(diff(first, second), 0)
})
