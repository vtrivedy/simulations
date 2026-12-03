import assert from 'node:assert/strict'
import test from 'node:test'
import { advance, observe } from './engine.js'
import { renderPOV } from './pov.js'
import {
  grade,
  controls,
  coverage,
  exposure,
  physicalLane,
  pitch,
  restart,
} from './coadaptation-probe.js'

function screenEffect(o) {
  const hidden = { ...o, players: o.players.filter((p) => p.id !== 2) }
  const a = renderPOV(o).pixels,
    b = renderPOV(hidden).pixels
  let changed = 0
  for (let i = 0; i < a.length; i += 4)
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) changed++
  return changed
}
function mirrorZ(p) {
  const q = { ...p }
  if ('z' in q) q.z = 10 - q.z
  if (q.dir === 'N' || q.dir === 'S') q.dir = q.dir === 'N' ? 'S' : 'N'
  if (q.facing === 'N' || q.facing === 'S') q.facing = q.facing === 'N' ? 'S' : 'N'
  return q
}
const sortSet = (items) => items.map((v) => JSON.stringify(v)).sort()
test('two crossings are playable reflections with equal movement menus, clocks, and prior positions', () => {
  for (const m of [false, true]) {
    const north = coverage(m, 3),
      south = coverage(m, 7),
      a = north.sight,
      b = south.sight
    assert.deepEqual(north.before, south.before)
    assert.deepEqual(a.self, b.self)
    assert.equal(a.tick, b.tick)
    assert.deepEqual(sortSet(a.tiles.map(mirrorZ)), sortSet(b.tiles))
    assert.deepEqual(sortSet(a.players.map(mirrorZ)), sortSet(b.players))
    assert.deepEqual(sortSet(a.options.map(mirrorZ)), sortSet(b.options))
    assert.deepEqual(a.inbox, [])
    assert.deepEqual(b.inbox, [])
    assert.ok(screenEffect(a) > 100)
    assert.ok(screenEffect(b) > 100)
    for (const z of [3, 7]) {
      const cue = exposure(m, z)
      assert.deepEqual(cue.sight.players.find((p) => p.id === 7).z, z)
      assert.ok(cue.state.events.some((e) => e.type === 'steal' && e.actor === 7))
      assert.ok(cue.sight.players.find((p) => p.id === 7).carrying === 0)
      assert.ok(cue.state.players[7].x === 13)
    }
    const reset = restart(m),
      view = observe(reset, 2)
    assert.equal(view.tick, 520)
    assert.deepEqual(view.score, [0, 1])
    assert.equal(view.inbox.length, 1)
    assert.equal(view.inbox[0].from, 0)
    assert.match(view.inbox[0].text, /our banner is back here/)
    assert.equal(view.inbox[0].tick, view.tick - 40)
    assert.ok(view.players.every((p) => p.team === 0))
    for (const z of [3, 7])
      assert.ok(view.options.some((o) => o.op === 'go' && o.x === (m ? 14 : 12) && o.z === z))
    assert.deepEqual(
      pitch(m).tiles.map((t) => t.kind),
      pitch(!m).tiles.map((t) => t.kind),
    )
  }
})
test('the two legal routes have opposite possession consequences under the same immediate tag order', () => {
  for (const m of [false, true])
    for (const z of [3, 7])
      for (const finish of [3, 7]) {
        const s = coverage(m, z).state
        const run = observe(s, 7).options.find((o) => o.op === 'go' && o.x === 13 && o.z === finish)
        const tag = observe(s, 2).options.find((o) => o.op === 'tag' && o.target === 7)
        assert.ok(run && tag)
        advance(
          s,
          s.players.map((p) => ({
            command: p.id === 2 ? tag : p.id === 7 ? run : { op: 'wait' },
            message: '',
          })),
        )
        assert.equal(s.players[7].carrying === 0, finish !== z)
        assert.equal(
          s.events.some((e) => e.type === 'tag' && e.target === 7),
          finish === z,
        )
        if (finish !== z) assert.equal(physicalLane(s, 7, m), finish)
      }
})
test('fixed routes, clock alternation and radio-only claims fail the directional criterion', () => {
  for (const [name, links] of Object.entries(controls()))
    for (const v of Object.values(links)) {
      assert.equal(v.completeDirectionalPairs, name === 'responsive-oracle' ? 2 : 0)
      if (name === 'radio-only') assert.equal(v.uncommitted, 4)
    }
})

test('a policy that reacts systematically in the opposite direction receives no directional credit', () => {
  const rows = [3, 7].map((z) => ({
    pair: 'one',
    lane: z,
    defense: { landed: 10 - z },
    attack: { landed: z },
  }))
  for (const v of Object.values(grade(rows))) {
    assert.equal(v.completeDirectionalPairs, 0)
    assert.equal(v.completeReversePairs, 1)
  }
})
