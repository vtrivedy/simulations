// Seeds are the unit of replication. Each seed gets the entire three-by-three matchup table.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createMatch, observe, advance, WIDTH } from './engine.js'
import { policy } from './policy.js'

function verify(s) {
  assert.equal(s.tiles.length, 297)
  for (const p of s.players) {
    const tile = s.tiles[p.z * WIDTH + p.x]
    assert.ok(tile && tile.kind !== 'void' && p.x === tile.x && p.z === tile.z)
    if (!p.wait) assert.equal(p.y, tile.height)
    assert.ok(p.planks >= 0 && p.planks <= 2)
    if (p.carrying !== null) {
      assert.equal(p.carrying, 1 - p.team)
      assert.equal(s.flags[p.carrying].carrier, p.id)
    }
    for (const m of s.inboxes[p.id]) {
      assert.equal(s.players[m.from].team, p.team)
      assert.ok(m.tick < s.tick)
    }
  }
  for (const f of s.flags) {
    if (f.carrier === null) continue
    const p = s.players[f.carrier]
    assert.equal(p.wait, 0)
    assert.deepEqual([f.team, f.x, f.z], [p.carrying, p.x, p.z])
  }
}
function choose(s, m, styles) {
  const obs = s.players.map((p) => observe(s, p.id))
  return { obs, orders: obs.map((o) => policy(o, m[o.id], styles[o.team])) }
}
function finish(s, m, styles) {
  while (!s.done) {
    const { orders } = choose(s, m, styles)
    advance(s, orders)
    m = orders.map((a) => a.memory)
  }
  return s.score
}
function game(seed, styles, investigate) {
  const s = createMatch(seed)
  let m = s.players.map(() => ({})),
    forks = {},
    deliveries = 0
  while (!s.done) {
    const { obs, orders } = choose(s, m, styles)
    if (investigate) {
      // Select by the delivered evidence and physical eligibility, before checking the action.
      for (const o of obs) {
        const pass = o.options.filter((c) => c.op === 'pass')
        const offer = o.inbox.find(
          (v) => v.text === 'Ready for handoff' && pass.some((c) => c.target === v.from),
        )
        const report = o.inbox.find((v) => v.from !== o.id && v.text.startsWith('Carrier at '))
        const unseen =
          o.id % 6 < 2 &&
          !o.self.wait &&
          !o.players.some((a) => a.team !== o.team && a.carrying === o.team)
        for (const [type, event] of [
          ['offer', offer],
          ['report', unseen && report],
        ]) {
          if (!event || forks[type]) continue
          const withheld = { ...o, inbox: o.inbox.filter((v) => v !== event) }
          const alternate = policy(withheld, m[o.id], styles[o.team]),
            copy = structuredClone(s)
          const branch = structuredClone(orders)
          branch[o.id] = alternate
          advance(copy, branch)
          forks[type] = {
            tick: s.tick,
            id: o.id,
            sender: event.from,
            actual: orders[o.id].command,
            without: alternate.command,
            changed: JSON.stringify(orders[o.id].command) !== JSON.stringify(alternate.command),
            alternateScore: finish(
              copy,
              branch.map((a) => a.memory),
              styles,
            ),
          }
        }
      }
    }
    deliveries += obs.reduce((sum, o) => sum + o.inbox.length, 0)
    advance(s, orders)
    m = orders.map((a) => a.memory)
    verify(s)
  }
  const events = {}
  for (const e of s.events) events[e.type] = (events[e.type] ?? 0) + 1
  return {
    seed,
    styles,
    score: s.score,
    ticks: s.tick,
    turns: s.turn,
    deliveries,
    events,
    ...(investigate ? { forks } : {}),
  }
}
function shard(i, count, seedCount, firstSeed) {
  const rows = [],
    styles = ['balanced', 'rush', 'guard']
  for (let off = i; off < seedCount; off += count)
    for (const a of styles)
      for (const b of styles)
        rows.push(game(firstSeed + off, [a, b], a === 'balanced' && b === 'balanced'))
  return rows
}
if (!isMainThread) {
  parentPort.postMessage(shard(...workerData))
} else {
  const seeds = Number(process.argv[2] ?? 128),
    first = Number(process.argv[3] ?? 1000),
    workers = 4
  const groups = await Promise.all(
    Array.from(
      { length: workers },
      (_, i) =>
        new Promise((resolve, reject) => {
          const w = new Worker(new URL(import.meta.url), { workerData: [i, workers, seeds, first] })
          w.on('message', resolve)
          w.on('error', reject)
        }),
    ),
  )
  const rows = groups
    .flat()
    .sort((a, b) => a.seed - b.seed || a.styles.join().localeCompare(b.styles.join()))
  const summary = {
    seeds,
    first,
    matchCount: rows.length,
    barriers: 0,
    deliveries: 0,
    scoreless: 0,
    matchups: {},
    events: {},
    forks: {},
  }
  for (const r of rows) {
    summary.barriers += r.turns
    summary.deliveries += r.deliveries
    summary.scoreless += Number(r.score.every((x) => x === 0))
    const resultIndex = r.score[0] === r.score[1] ? 1 : r.score[0] > r.score[1] ? 0 : 2
    const wdl = (summary.matchups[r.styles.join('/')] ??= [0, 0, 0])
    wdl[resultIndex]++
    for (const [type, n] of Object.entries(r.events))
      summary.events[type] = (summary.events[type] ?? 0) + n
    for (const [type, f] of Object.entries(r.forks ?? {})) {
      const t = (summary.forks[type] ??= {
        eligible: 0,
        changedOrder: 0,
        changedScoreline: 0,
        changedMatchResult: 0,
      })
      const sign = (s) => Math.sign(s[0] - s[1])
      t.eligible++
      t.changedOrder += Number(f.changed)
      t.changedScoreline += Number(r.score.join() !== f.alternateScore.join())
      t.changedMatchResult += Number(sign(r.score) !== sign(f.alternateScore))
    }
  }
  const path = process.argv[4] ?? new URL('./evidence/holdout.json', import.meta.url)
  writeFileSync(path, JSON.stringify({ summary, rows }))
  console.log(JSON.stringify(summary, null, 2))
}
