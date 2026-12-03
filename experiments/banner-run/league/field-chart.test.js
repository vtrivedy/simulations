import assert from 'node:assert/strict'
import test from 'node:test'
import { fieldChart, waypointPaths } from './field-chart.js'
import { coverage } from './coadaptation-probe.js'
import { observe, advance, createMatch } from './engine.js'
function cells(chart) {
  const rows = chart.split('z/x | ')[1].trimEnd().split('\n'),
    xs = rows.shift().trim().split(/\s+/).map(Number),
    table = new Map()
  for (const r of rows) {
    const [z, values] = r.split('|')
    const tokens = values.trim().split(/\s+/)
    assert.equal(tokens.length, xs.length)
    xs.forEach((x, i) => table.set(x + ',' + Number(z), tokens[i]))
  }
  return table
}
test('each selectable go square and each admitted jersey, flag and terrain share exact coordinate cells', () => {
  for (const m of [false, true])
    for (const z of [3, 7]) {
      const o = coverage(m, z).sight,
        c = cells(fieldChart(o))
      const kinds = { void: '~', plank: '=', grass: '.', home: 'H', rock: '#', dirt: 'd' }
      for (const t of o.tiles) assert.equal(c.get(t.x + ',' + t.z)[0], kinds[t.kind])
      const legal = o.options
        .filter((cmd) => cmd.op === 'go')
        .map((q) => q.x + ',' + q.z)
        .sort()
      assert.deepEqual(
        [...c]
          .filter(([, v]) => v.split('/')[0].includes('+'))
          .map(([k]) => k)
          .sort(),
        legal,
      )
      assert.equal(c.get('13,3'), '=+')
      assert.equal(c.get('13,7'), '=+')
      assert.ok(c.get((m ? 14 : 12) + ',' + z).includes('E2'))
      assert.ok(c.get(o.self.x + ',5').includes('/@T7/E*'))
      assert.ok([...c.values()].includes('?'))
    }
})
test('the real next view retains the two plank tiles while losing the defender and both direct waypoint handles', () => {
  const { state, sight } = coverage(false, 3)
  advance(
    state,
    state.players.map((p) => ({
      command:
        p.id === 7
          ? sight.options.find((q) => q.op === 'go' && q.x === 12 && q.z === 5)
          : { op: 'wait' },
      message: '',
    })),
  )
  const o = observe(state, 7),
    c = cells(fieldChart(o))
  assert.equal(c.get('13,3'), '=')
  assert.equal(c.get('13,7'), '=')
  assert.equal(c.get('12,3'), '?')
  assert.ok(![...c.values()].some((v) => v.includes('E2')))
})
test('an actor visible above unknown terrain stays on unknown terrain; empty admitted views expose no world tiles', () => {
  const { sight } = coverage(false, 3)
  sight.tiles = []
  sight.options = [{ op: 'wait' }]
  sight.flags = []
  const c = cells(fieldChart(sight))
  assert.equal(c.get('12,3'), '?/E2')
  assert.equal(c.get('10,5'), '?/@T7')
  assert.ok([...c.values()].every((v) => v.startsWith('?')))
  assert.equal(c.get('13,7'), undefined)
})

test('ladder slots, installed terrain, loose and carried tools remain distinct under fog and tag', () => {
  const { sight: o } = coverage(false, 3)
  o.ladderEnabled = true
  const t = o.tiles.find((t) => t.x === 13 && t.z === 3)
  t.kind = 'ladderBridge'
  t.ladderSlot = 'bridge'
  o.ladder = { x: 13, z: 3, carrier: null, mode: 'bridge' }
  let c = cells(fieldChart(o))
  assert.equal(c.get('13,3'), 'b+/[B]/LB')
  t.kind = 'ladderStep'
  t.ladderSlot = 'climb'
  t.height = 1
  o.ladder = { x: 13, z: 3, carrier: null, mode: 'climb' }
  c = cells(fieldChart(o))
  assert.equal(c.get('13,3'), 's^1+/[C]/LC')
  o.ladder = { x: 12, z: 3, carrier: 2, mode: 'carried' }
  assert.ok(cells(fieldChart(o)).get('12,3').includes('/E2/L#2'))
  o.ladder = { x: 14, z: 5, carrier: null, mode: 'loose' }
  assert.ok(cells(fieldChart(o)).get('14,5').endsWith('/L'))
  Object.assign(o, { tiles: [], players: [], flags: [], ladder: null, options: [{ op: 'wait' }] })
  o.self.wait = 30
  c = cells(fieldChart(o))
  assert.deepEqual([...c.values()], ['?/@T7'])
  assert.match(fieldChart(o), /Tagged: 30 game ticks/)
})

test('every path preview reconstructs the actual referee steps across both sides and layered terrain', () => {
  const starts = [
    coverage(false, 3).state,
    coverage(true, 7).state,
    createMatch(2, { ladder: true }),
    createMatch(7, { ladder: true, swapSides: true }),
  ]
  let n = 0
  for (const s of starts)
    for (const id of [2, 7]) {
      const o = observe(s, id)
      for (const { command, path } of waypointPaths(o)) {
        const clone = structuredClone(s),
          actual = []
        let last = [o.self.x, o.self.z]
        advance(
          clone,
          clone.players.map((p) => ({
            command: p.id === id ? command : { op: 'wait' },
            message: '',
          })),
          (f) => {
            const at = [f.players[id].x, f.players[id].z]
            if (at[0] !== last[0] || at[1] !== last[1]) actual.push(at)
            last = at
          },
        )
        assert.deepEqual(path, actual)
        n++
      }
    }
  assert.ok(n > 100)
})
