import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createMatch, advance, observe, DIR } from './engine.js'
import { policy } from './policy.js'

const key = (x, z) => x + 27 * z
const neighbors = (p) =>
  Object.entries(DIR).map(([dir, [dx, dz]]) => ({ dir, x: p.x + dx, z: p.z + dz }))
function route(known, start, end) {
  const k = key(start.x, start.z),
    goal = key(end.x, end.z),
    queue = [k],
    parent = new Map([[k, null]])
  for (let i = 0; i < queue.length; i++) {
    const p = known[queue[i]]
    if (!p) continue
    if (queue[i] === goal) {
      const path = []
      let node = goal
      while (node !== null) {
        path.unshift(known[node])
        node = parent.get(node)
      }
      return path
    }
    for (const n of neighbors(p)) {
      const j = key(n.x, n.z),
        t = known[j]
      if (
        !t ||
        t.x !== n.x ||
        t.z !== n.z ||
        t.kind === 'void' ||
        t.height > p.height + 1 ||
        parent.has(j)
      )
        continue
      parent.set(j, queue[i])
      queue.push(j)
    }
  }
  return []
}
function install(s, mode, side = 0) {
  const slot = s.tiles.find(
    (t) => t.ladderSlot === mode && (mode === 'bridge' || (t.x < 13 ? 0 : 1) === side),
  )
  const p = s.players[0]
  const bank = mode === 'bridge' ? { x: slot.x - 1, z: slot.z } : { x: slot.x, z: 5 }
  Object.assign(p, bank, { y: s.tiles[key(bank.x, bank.z)].height })
  Object.assign(s.ladder, bank)
  for (const cmd of [
    { op: 'takeLadder', ...bank },
    { op: 'deployLadder', x: slot.x, z: slot.z },
  ]) {
    assert.ok(observe(s, 0).options.some((a) => a.op === cmd.op && a.x === cmd.x && a.z === cmd.z))
    advance(
      s,
      s.players.map((a) => ({ command: a.id === 0 ? cmd : { op: 'wait' } })),
    )
  }
}
function measure(s) {
  const gap = s.tiles.find((t) => t.ladderSlot === 'bridge'),
    slots = s.tiles.filter((t) => t.ladderSlot === 'climb')
  const deckZ = slots[0].z < 5 ? slots[0].z - 1 : slots[0].z + 1
  const path = (a, b) => {
    const n = route(s.tiles, a, b).length
    return n ? n - 1 : null
  }
  return {
    pedestalToPedestal: [
      path({ x: 2, z: 5 }, { x: 24, z: 5 }),
      path({ x: 24, z: 5 }, { x: 2, z: 5 }),
    ],
    spawnToLadder: [3, 23].map((x) => path({ x, z: 5 }, { x: 13, z: deckZ })),
    spawnToNearBank: [3, 23].map((x, i) => path({ x, z: 5 }, { x: i ? 14 : 12, z: gap.z })),
    upper: slots.map((t) => path({ x: t.x, z: 5 }, { x: t.x, z: deckZ })),
    gap: [
      path({ x: 12, z: gap.z }, { x: 14, z: gap.z }),
      path({ x: 14, z: gap.z }, { x: 12, z: gap.z }),
    ],
  }
}
const hist = (xs) =>
  Object.fromEntries([...new Set(xs)].map((v) => [v, xs.filter((x) => x === v).length]))
function mapSeries(factory, verify) {
  const bySeed = [],
    badSeeds = []
  const one = (seed) => {
    const base = factory(seed, { ladder: true }),
      west = structuredClone(base),
      east = structuredClone(base),
      bridge = structuredClone(base)
    install(west, 'climb', 0)
    install(east, 'climb', 1)
    install(bridge, 'bridge')
    return {
      seed,
      tilesHash: createHash('sha256').update(JSON.stringify(base.tiles)).digest('hex'),
      loose: measure(base),
      westClimb: measure(west),
      eastClimb: measure(east),
      bridge: measure(bridge),
    }
  }
  for (let seed = 31000; seed < 32024; seed++) {
    const r = one(seed)
    bySeed.push(r)
    const disconnected = Object.values(r.loose).some((arr) => arr.includes(null))
    if (disconnected) badSeeds.push(seed)
    if (verify) {
      assert.ok(!disconnected, 'Cannot approach on seed ' + seed)
      for (let i = 0; i < 2; i++) {
        const climb = i ? r.eastClimb : r.westClimb
        assert.ok(climb.upper[i] < r.bridge.upper[i])
        assert.ok(r.bridge.gap[i] < climb.gap[i])
      }
    }
  }
  const aggregate = (fn) => hist(bySeed.flatMap(fn))
  return {
    firstSeed: 31000,
    lastSeed: 32023,
    maps: bySeed.length,
    disconnectedSeeds: badSeeds,
    seed7147: one(7147),
    permanentBaseToBase: aggregate((r) => r.loose.pedestalToPedestal),
    spawnToTool: aggregate((r) => r.loose.spawnToLadder),
    originalUpperSteps: aggregate((r) => r.loose.upper),
    installedUpperSteps: aggregate((r) => [r.westClimb.upper[0], r.eastClimb.upper[1]]),
    upperStepsSaved: aggregate((r) =>
      r.loose.upper.map((a, i) =>
        a === null ? null : a - (i ? r.eastClimb : r.westClimb).upper[i],
      ),
    ),
    originalGapSteps: aggregate((r) => r.loose.gap),
    installedGapSteps: aggregate((r) => r.bridge.gap),
    gapStepsSaved: aggregate((r) =>
      r.loose.gap.map((a, i) => (a === null ? null : a - r.bridge.gap[i])),
    ),
  }
}
function campDecision(o, knowledge) {
  for (const t of o.tiles) knowledge.tiles[key(t.x, t.z)] = t
  if (!knowledge.camp && o.ladder?.mode === 'loose')
    knowledge.camp = { x: o.ladder.x, z: o.ladder.z }
  const target = knowledge.camp
  if (!target || o.self.wait || o.self.carrying !== null) return
  if (target.x === o.self.x && target.z === o.self.z) {
    knowledge.waits++
    return { op: 'wait' }
  }
  const path = route(knowledge.tiles, o.self, target)
  for (let i = path.length - 1; i > 0; i--) {
    const t = path[i],
      cmd = o.options.find((c) => c.op === 'go' && c.x === t.x && c.z === t.z)
    if (cmd) return cmd
  }
  if (path.length > 1) {
    const dir = neighbors(o.self).find((n) => n.x === path[1].x && n.z === path[1].z)?.dir
    return o.options.find((c) => c.op === 'look' && c.dir === dir)
  }
}
function game(seed, camper, swapSides) {
  const s = createMatch(seed, { ladder: true, halfTicks: 1200, swapSides })
  const memory = Array.from({ length: 12 }, () => ({})),
    knowledge = { tiles: {}, waits: 0 }
  while (!s.done) {
    const actions = s.players.map((p) => {
      const o = observe(s, p.id),
        result = policy(o, memory[p.id], 'balanced')
      if (camper === p.id) {
        const c = campDecision(o, knowledge)
        if (c) result.command = c
      }
      memory[p.id] = result.memory
      return result
    })
    advance(s, actions)
  }
  return { score: s.score, waitsOnSpawn: knowledge.waits, found: !!knowledge.camp }
}
const geometry = mapSeries(createMatch, true)
let pinnedGeometry = null
if (process.argv[3]) {
  const { createMatch: old } = await import(pathToFileURL(resolve(process.argv[3])))
  pinnedGeometry = mapSeries(old, false)
  assert.deepEqual(pinnedGeometry.seed7147, geometry.seed7147)
}
const games = []
for (let seed = 7401; seed <= 7412; seed++) {
  const swap = seed % 2 === 0,
    base = game(seed, null, swap)
  for (const team of [0, 1]) {
    const variant = game(seed, team * 6 + 5, swap),
      margin = (s) => s[team] - s[1 - team]
    games.push({
      seed,
      team,
      swap,
      baseline: base.score,
      camping: variant.score,
      changedMargin: margin(variant.score) - margin(base.score),
      waitsOnSpawn: variant.waitsOnSpawn,
      found: variant.found,
    })
  }
}
const margins = games.map((g) => g.changedMargin)
const result = {
  method:
    'Referee shortest traversable paths with cardinal unit costs, solid footing and max one height of ascent. Each socket was deployed through legal commands in a staged possession. Separate same-seed paired camping intervention uses twelve scripted players. One designated camper learns the loose tool location from admitted vision, remembers seen terrain, walks there, and waits. Other eleven use the unmodified balanced policy; neither policy deploys the ladder.',
  geometry,
  pinnedGeometry,
  camping: {
    pairs: games.length,
    sawTool: games.filter((r) => r.found).length,
    occupiedSpawn: games.filter((r) => r.waitsOnSpawn > 0).length,
    better: margins.filter((n) => n > 0).length,
    equal: margins.filter((n) => n === 0).length,
    worse: margins.filter((n) => n < 0).length,
    meanMarginDelta: margins.reduce((a, b) => a + b, 0) / margins.length,
  },
  games,
}
if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(result, null, 2) + '\n')
console.log(
  JSON.stringify({
    maps: geometry.maps,
    pinnedDisconnected: pinnedGeometry?.disconnectedSeeds.length,
    upper: geometry.upperStepsSaved,
    gap: geometry.gapStepsSaved,
    camping: result.camping,
  }),
)
