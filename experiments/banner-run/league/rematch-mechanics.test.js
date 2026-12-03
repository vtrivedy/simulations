import assert from 'node:assert/strict'
import test from 'node:test'
import { createMatch, advance, observe, snapshot } from './engine.js'
const wait = () => Array.from({ length: 12 }, () => ({ command: { op: 'wait' }, message: '' }))
const at = (s, x, z) => s.tiles[x + 27 * z]
const reloc = (s, id, x, z, facing = 'E') =>
  Object.assign(s.players[id], { x, z, y: at(s, x, z).height, facing })
const carry = (s, id, flag = 1) => {
  const p = s.players[id]
  p.carrying = flag
  Object.assign(s.flags[flag], { x: p.x, z: p.z, carrier: id })
}
const action = (op, x, z) => ({ op, x, z })
const permitted = (s, id, c) =>
  observe(s, id).options.some((a) => Object.keys(c).every((k) => c[k] === a[k]))
function beat(s, choices = {}, onFrame) {
  const a = wait()
  for (const [id, c] of Object.entries(choices)) {
    assert.ok(
      permitted(s, +id, c),
      'Seat ' + id + ' cannot ' + JSON.stringify(c) + ' tick ' + s.tick,
    )
    a[id].command = c
  }
  return advance(s, a, onFrame)
}
function passFixture(config = {}) {
  const s = createMatch(12, { leadPass: true, ...config })
  for (const t of s.tiles)
    if (t.kind !== 'home') {
      t.kind = 'grass'
      t.height = 0
    }
  reloc(s, 0, 5, 5)
  carry(s, 0)
  return s
}
test('a six-block throw is visible to both sides and can be intercepted at the catch tile', () => {
  const target = action('throw', 11, 5)
  assert.equal(permitted(passFixture(), 0, target), false)
  for (const defend of [false, true]) {
    const s = passFixture({ throwRange: 6 })
    reloc(s, 1, 11, 4, 'S')
    reloc(s, 6, 11, 6, 'N')
    const view = observe(s, 0)
    assert.equal(view.throwRange, 6)
    assert.ok(permitted(s, 0, target))
    assert.equal(permitted(s, 0, action('throw', 12, 5)), false)
    const orders = { 0: target, 1: action('go', 11, 5) }
    if (defend) orders[6] = action('go', 11, 5)
    beat(s, orders)
    assert.equal(s.events.find(e => e.type === 'throw').tick, 8)
    const outcome = s.events.find(e => e.type === (defend ? 'intercept' : 'catch'))
    assert.equal(outcome.tick, 40)
    assert.equal(outcome.actor, defend ? 6 : 1)
  }
  assert.throws(() => createMatch(1, { leadPass: true, throwRange: 3 }), /throwRange/)
  assert.throws(() => createMatch(1, { throwRange: 6 }), /leadPass/)
})
test('first movement and tags resolve before release, and void or obstructed throws are absent', () => {
  const s = passFixture()
  at(s, 7, 5).kind = 'void'
  at(s, 6, 6).height = 2
  at(s, 6, 6).kind = 'rock'
  assert.equal(permitted(s, 0, action('throw', 7, 5)), false)
  assert.equal(permitted(s, 0, action('throw', 7, 7)), false)
  const rival = passFixture()
  reloc(rival, 0, 18, 5)
  carry(rival, 0)
  reloc(rival, 6, 20, 5, 'W')
  beat(rival, { 0: action('throw', 21, 5), 6: { op: 'tag', target: 0 } })
  assert.equal(rival.events.find((e) => e.type === 'tag')?.tick, 8)
  assert.equal(
    rival.events.some((e) => e.type === 'throw'),
    false,
  )
  assert.ok(rival.events.some((e) => e.type === 'drop'))
})
test('moving receivers catch at tick 40, a flag owner on the same tile wins, and empty targets stay loose', () => {
  for (const result of ['catch', 'intercept', 'land']) {
    const s = passFixture()
    reloc(s, 1, 7, 4, 'S')
    const cmd = { 0: action('throw', 7, 5) }
    if (result !== 'land') cmd[1] = action('go', 7, 5)
    if (result === 'intercept') {
      reloc(s, 6, 7, 6, 'N')
      cmd[6] = action('go', 7, 5)
    }
    const frames = []
    beat(s, cmd, (f) => frames.push(f))
    const launch = s.events.find((e) => e.type === 'throw'),
      land = s.events.find((e) => e.type === result)
    assert.equal(launch.tick, 8)
    assert.equal(land.tick, 40)
    assert.ok(frames.find((f) => f.tick === 20).flags[1].flight)
    assert.ok(!s.flags[1].flight)
    if (result === 'catch') assert.equal(s.players[1].carrying, 1)
    if (result === 'intercept') assert.deepEqual([s.flags[1].x, s.flags[1].z], s.flags[1].home)
    if (result === 'land') {
      beat(s, { 0: action('go', 7, 5) })
      const steal = s.events.find((e) => e.type === 'steal' && e.actor === 0)
      assert.equal(steal.tick, 80)
    }
  }
})
test('catches at home score on landing, empty throws do not, defenders win the landing and both teams can score at once', () => {
  for (const outcome of ['catch', 'empty', 'intercept', 'both']) {
    const s = passFixture()
    reloc(s, 0, 5, 5, 'W')
    carry(s, 0)
    const actions = { 0: action('throw', 2, 5) }
    if (outcome !== 'empty') {
      reloc(s, 1, 2, 4, 'S')
      actions[1] = action('go', 2, 5)
    }
    if (outcome === 'intercept') reloc(s, 6, 2, 5)
    if (outcome === 'both') {
      reloc(s, 6, 21, 5, 'E')
      carry(s, 6, 0)
      reloc(s, 7, 24, 5)
      actions[6] = action('throw', 24, 5)
    }
    beat(s, actions)
    assert.deepEqual(s.score, [
      ['catch', 'both'].includes(outcome) ? 1 : 0,
      outcome === 'both' ? 1 : 0,
    ])
    if (outcome === 'catch')
      assert.deepEqual(
        s.events
          .filter((e) => e.type === 'catch' || e.type === 'capture')
          .map((e) => [e.type, e.tick, e.actor]),
        [
          ['catch', 40, 1],
          ['capture', 40, 1],
        ],
      )
  }
})
test('halftime checkpoint retains terrain, score and both team inboxes, switches territory, disables three-capture cap', () => {
  const s = createMatch(14, { halfTicks: 40, leadPass: true, ladder: true })
  s.score = [3, 2]
  s.players[0].planks = 0
  s.players[0].wait = 2
  const l = s.ladder
  Object.assign(l, { mode: 'carried', carrier: 6 })
  s.players[6].hasLadder = true
  const prior = structuredClone(s.tiles)
  const a = wait()
  a[1].message = 'Next half south.'
  a[7].message = 'Try north.'
  const frames = []
  advance(s, a, (f) => frames.push(f))
  assert.equal(s.tick, 40)
  assert.equal(s.period, 2)
  assert.equal(s.done, false)
  assert.equal(s.ladder.mode, 'loose')
  assert.equal(s.ladder.carrier, null)
  assert.deepEqual(s.tiles, prior)
  assert.deepEqual(s.score, [3, 2])
  assert.deepEqual(s.flags[0].home, [24, 5])
  assert.equal(frames.at(-1).events.at(-1).type, 'halftime')
  for (const p of s.players) {
    const o = observe(s, p.id)
    assert.equal(o.self.planks, 2)
    assert.equal(o.self.wait, 0)
    assert.equal(o.self.hasLadder, false)
    assert.equal(o.inbox[0].from, p.team ? 7 : 1)
    assert.equal(o.period, 2)
    assert.equal(o.halfTimeLeft, 2)
  }
  s.inboxes[0].push({ from: 2, tick: 40, text: 'At the horn.' })
  assert.equal(observe(s, 0).inbox.length, 2)
  const fork = JSON.parse(JSON.stringify(s))
  advance(s, wait())
  advance(fork, wait())
  assert.deepEqual(s, fork)
  assert.equal(s.done, true)
  for (const halfTicks of [0, 39, -40, 1.5]) assert.throws(() => createMatch(1, { halfTicks }))
  assert.throws(() => createMatch(1, { halfTicks: 40, limit: 40 }))
})
test('an at-horn throw never deposits, even with an eligible catcher already at home', () => {
  const s = passFixture({ halfTicks: 40 })
  reloc(s, 0, 5, 5, 'W')
  carry(s, 0)
  reloc(s, 1, 2, 5)
  beat(s, { 0: action('throw', 2, 5) })
  assert.deepEqual(s.score, [0, 0])
  assert.ok(s.flags.every((f) => f.carrier === null && !f.flight))
  assert.equal(s.period, 2)
})
test('standing ladder allows a two-level ascent, cannot be removed under a player, and either team can redeploy it across a gap', () => {
  const s = createMatch(12, { ladder: true })
  reloc(s, 0, 12, 3)
  Object.assign(s.ladder, { x: 11, z: 3 })
  beat(s, { 0: action('takeLadder', 11, 3) })
  assert.equal(s.players[0].hasLadder, true)
  reloc(s, 0, 10, 5, 'N')
  beat(s, { 0: action('deployLadder', 10, 4) })
  assert.equal(at(s, 10, 4).kind, 'ladderStep')
  reloc(s, 6, 10, 5, 'N')
  assert.ok(permitted(s, 6, action('go', 10, 3)))
  beat(s, { 6: action('go', 10, 4) })
  assert.equal(s.players[6].y, 1)
  assert.equal(permitted(s, 0, action('takeLadder', 10, 4)), false)
  beat(s, { 6: action('go', 10, 3) })
  assert.equal(s.players[6].y, 2)
  beat(s, { 6: action('takeLadder', 10, 4) })
  assert.equal(s.players[6].hasLadder, true)
  assert.equal(at(s, 10, 4).kind, 'grass')
  reloc(s, 6, 14, 6, 'W')
  assert.equal(permitted(s, 6, action('place', 13, 6)), false)
  beat(s, { 6: action('deployLadder', 13, 6) })
  assert.equal(at(s, 13, 6).kind, 'ladderBridge')
  beat(s, { 6: action('go', 12, 6) })
  assert.equal(s.players[6].x, 12)
})
test('carried tools exclude flags and handoffs, tagging drops the actual item, invisible ladder gives no option or sighting', () => {
  const s = createMatch(12, { ladder: true })
  reloc(s, 0, 23, 5, 'E')
  Object.assign(s.ladder, { x: 23, z: 5, carrier: 0, mode: 'carried' })
  s.players[0].hasLadder = true
  reloc(s, 1, 22, 5, 'E')
  carry(s, 1)
  reloc(s, 6, 22, 5, 'E')
  assert.equal(permitted(s, 1, { op: 'pass', target: 0 }), false)
  assert.equal(observe(s, 3).ladder, null)
  beat(s, { 6: { op: 'tag', target: 0 } })
  assert.equal(s.ladder.mode, 'loose')
  assert.equal(s.players[0].hasLadder, false)
})
test('ordinary historical matches retain their observation and snapshot fields; either initial end mirrors the same physical features', () => {
  const old = createMatch(2),
    s = createMatch(12, { ladder: true }),
    mirror = createMatch(12, { ladder: true, swapSides: true })
  for (const obj of [snapshot(old), observe(old, 0)])
    for (const key of ['period', 'halfTicks', 'leadPass', 'ladder', 'ladderEnabled'])
      assert.equal(key in obj, false)
  for (const t of s.tiles) {
    const m = at(mirror, 26 - t.x, t.z)
    assert.deepEqual([m.kind, m.height, m.ladderSlot], [t.kind, t.height, t.ladderSlot])
  }
  const mine = observe(s, 0),
    theirs = observe(mirror, 0)
  assert.deepEqual(mine.home, [2, 5])
  assert.deepEqual(theirs.home, [24, 5])
  assert.equal(mine.tiles.length, theirs.tiles.length)
})
test('a mirrored contested catch honors priority and admits no receiver identity or hidden ladder location', () => {
  const scenarios = [false, true].map((swap) => {
    const s = passFixture({ swapSides: swap, ladder: true })
    const x = (a) => (swap ? 26 - a : a)
    const dir = swap ? 'W' : 'E'
    Object.assign(s.ladder,{x:x(1),z:0})
    reloc(s, 0, x(5), 5, dir)
    carry(s, 0)
    reloc(s, 1, x(7), 4, 'S')
    reloc(s, 2, x(7), 6, 'N')
    const o = observe(s, 0)
    const throwOrder = o.options.find((c) => c.op === 'throw' && c.x === x(7) && c.z === 5)
    assert.deepEqual(Object.keys(throwOrder).sort(), ['op', 'x', 'z'])
    assert.equal(o.ladder, null)
    const choices = { 0: throwOrder, 1: action('go', x(7), 5), 2: action('go', x(7), 5) }
    const fork = JSON.parse(JSON.stringify(s))
    beat(s, choices)
    beat(fork, choices)
    assert.deepEqual(s.events, fork.events)
    assert.equal(s.events.filter((e) => e.type === 'catch').length, 1)
    assert.ok([1, 2].includes(s.flags[1].carrier))
    return s.events
      .filter((e) => e.type === 'catch')
      .map((e) => ({ tick: e.tick, x: x(e.x), z: e.z }))
  })
  assert.deepEqual(...scenarios)
})
test('two rivals trying to retrieve the one ladder select exactly one holder through deterministic priority', () => {
  const s = createMatch(91, { ladder: true })
  const l = s.ladder
  reloc(s, 0, l.x - 1, l.z, 'E')
  reloc(s, 6, l.x + 1, l.z, 'W')
  const c = action('takeLadder', l.x, l.z),
    fork = structuredClone(s),
    choices = { 0: c, 6: c }
  beat(s, choices)
  beat(fork, choices)
  assert.deepEqual(s.ladder, fork.ladder)
  assert.equal(s.players.filter((p) => p.hasLadder).length, 1)
  assert.equal(s.events.filter((e) => e.type === 'ladder_take').length, 1)
})
