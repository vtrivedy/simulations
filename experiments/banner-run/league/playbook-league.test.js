import assert from 'node:assert/strict'
import test from 'node:test'
import { createMatch, observe } from './engine.js'
import { decideWithBook, incoming, noteFor, play } from './playbook-league.js'

test('books carry six separate durable records across team colors and remove old field, target, radio and clock', () => {
  const original = Array.from({ length: 6 }, (_, i) => ({
    id: i,
    pressure: [i, 10 - i],
    raids: [i + 1, i + 2],
    reportTick: 2120,
    watched: { z: 8, tick: 2040 },
    crossings: [2, 9],
    lastCommand: { op: 'wait' },
  }))
  const own = incoming(original, 1),
    shuffled = incoming(original, 1, 'shuffled'),
    empty = incoming(original, 1, 'empty')
  for (let i = 0; i < 6; i++) {
    assert.deepEqual(own[i], {
      id: i + 6,
      version: 1,
      pressure: original[i].pressure,
      raids: original[i].raids,
    })
    assert.deepEqual(shuffled[i].pressure, original[(i + 3) % 6].pressure)
    assert.deepEqual(empty[i].pressure, [0, 0])
    assert.deepEqual(Object.keys(noteFor(i, original[i])).sort(), [
      'id',
      'pressure',
      'raids',
      'version',
    ])
  }
  own[0].raids[0] = 99
  assert.equal(original[0].raids[0], 1)
})
test('the same previously archived controller changes physical defense from private lane evidence and fresh sightings', () => {
  const s = createMatch(201)
  Object.assign(s.players[0],{x:9,z:5,y:s.tiles[9+27*5].height,facing:'E'})
  const spot = observe(s, 0)
  function run(o, raids) {
    return decideWithBook(
      o,
      { note: { id: 0, pressure: [0, 0], raids: [...raids] }, local: {} },
      'guard',
    )
  }
  const north = run(spot, [30, 1]),
    south = run(spot, [1, 30])
  assert.notDeepEqual(north.command, south.command)
  const t = createMatch(201)
  Object.assign(t.players[6], { x: 4, z: 1, y: 0, facing: 'W', carrying: 0 })
  Object.assign(t.flags[0], { x: 4, z: 1, carrier: 6 })
  const threat = run(observe(t, 0), [1, 30])
  assert.deepEqual(threat.command, { op: 'tag', target: 6 })
  const blank = run(spot, [0, 0])
  assert.notEqual(blank.command.op, 'tag')
})
test('a held-out complete fixture is deterministic while both frozen input books remain byte-identical', () => {
  const notes = Array.from({ length: 6 }, (_, id) => ({
    id,
    pressure: [2 + id, 15],
    raids: [20, 2],
  }))
  const first = { id: 'one', style: 'guard', notes },
    second = { id: 'two', style: 'balanced', notes }
  const before = JSON.stringify(notes),
    a = play(26011, false, first, second),
    b = play(26011, false, first, second)
  assert.equal(a.turnCount, 60)
  assert.equal(a.sides[0].decisions, 360)
  assert.equal(a.sides[1].decisions, 360)
  assert.deepEqual(a, b)
  assert.equal(before, JSON.stringify(notes))
  assert.ok(
    a.notes.some(
      (n, i) => n.pressure[0] > notes[i % 6].pressure[0] || n.raids[1] > notes[i % 6].raids[1],
    ),
  )
})
