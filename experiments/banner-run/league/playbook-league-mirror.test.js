import assert from 'node:assert/strict'
import test from 'node:test'
import { createMatch, observe, snapshot } from './engine.js'
import {
  createArchivedOpponent,
  createOrientedPitch,
  reflectCommand,
  reflectDurableNote,
  reflectObservation,
  reflectRadio,
  reflectSnapshot,
} from './playbook-league-mirror.js'
test('north/south reflection is an involution on private views, supported radio, notes, flags, geometry and absolute commands', () => {
  const s = createMatch(19, { ladder: true, leadPass: true, halfTicks: 80 })
  const b = snapshot(s)
  b.flags[0].flight = {
    thrower: 7,
    fromX: 4,
    fromY: 1,
    fromZ: 3,
    toX: 7,
    toY: 0,
    toZ: 6,
    releaseTick: 8,
    landTick: 40,
  }
  b.events = [{ type: 'throw', actor: 7, x: 7, z: 6, fromX: 4, fromZ: 3 }]
  assert.deepEqual(reflectSnapshot(reflectSnapshot(b)), b)
  const o = observe(s, 5)
  o.inbox = [{ from: 3, tick: 0, text: 'Carrier at 17,8' }]
  const r = reflectObservation(o)
  assert.equal(r.id, 5)
  assert.equal(r.self.z, 6)
  assert.equal(r.inbox[0].text, 'Carrier at 17,2')
  assert.deepEqual(reflectObservation(r), o)
  assert.deepEqual(reflectCommand({ op: 'look', dir: 'N' }), { op: 'look', dir: 'S' })
  assert.deepEqual(reflectCommand({ op: 'tag', target: 9 }), { op: 'tag', target: 9 })
  for (const text of [
    'Ready for handoff',
    'Take the banner home.',
    'I last saw a carrier near z=3 at tick 20.',
    'Seen crossings at z=2, 9.',
  ])
    assert.equal(reflectRadio(reflectRadio(text)), text)
  assert.throws(() => reflectRadio('meet me by the fountain'))
  const n = { id: 5, pressure: [0, 12], raids: [9, 3] }
  assert.deepEqual(reflectDurableNote(reflectDurableNote(n)), n)
})
test('a mirrored focal and field mirror physical spawns, respawns, halftime, radio and all legal arrivals throughout a live fixture', () => {
  const a = createOrientedPitch(28151, { halfTicks: 1200 }),
    b = createOrientedPitch(28151, { halfTicks: 1200 }, true)
  const teams = [0, 1].map((team) => createArchivedOpponent({ style: 'balanced' }, team))
  const reflected = [0, 1].map((team) =>
    createArchivedOpponent({ style: 'balanced' }, team, { mirrored: true }),
  )
  let respawns = 0,
    half = 0,
    decisions = 0
  while (!a.done) {
    const orders = [],
      mirrored = []
    for (let id = 0; id < 12; id++) {
      const left = a.observe(id),
        right = b.observe(id)
      assert.deepEqual(reflectObservation(left), right)
      const x = teams[left.team].decide(left),
        y = reflected[right.team].decide(right)
      assert.deepEqual(reflectCommand(x.command), y.command)
      assert.equal(reflectRadio(x.message), y.message)
      orders.push(x)
      mirrored.push(y)
      decisions++
    }
    const frames = []
    a.advance(orders, (f) => frames.push(f))
    let i = 0
    b.advance(mirrored, (f) => {
      assert.deepEqual(reflectSnapshot(frames[i++]), f)
      respawns += f.events.filter((e) => e.type === 'respawn').length
      half += f.events.filter((e) => e.type === 'halftime').length
    })
  }
  assert.ok(b.done)
  assert.equal(decisions, 720)
  assert.equal(half, 1)
  assert.ok(respawns > 0)
  assert.deepEqual(a.score, b.score)
})
test('an opponent using mirrored inputs can save and reload its six durable notes without reversing learned lane counts twice', () => {
  const n = Array.from({ length: 6 }, (_, i) => ({ id: i, pressure: [i, 15], raids: [1, 9] }))
  const t = createArchivedOpponent({ style: 'guard', notes: n }, 0, { mirrored: true })
  assert.deepEqual(
    t.notes({ frame: 'world' }).map((n) => n.pressure),
    n.map((n) => [...n.pressure].reverse()),
  )
  const next = createArchivedOpponent({ style: 'guard', notes: t.notes() }, 0, { mirrored: true })
  assert.deepEqual(next.notes(), t.notes())
  assert.deepEqual(next.notes({ frame: 'world' }), t.notes({ frame: 'world' }))
})
