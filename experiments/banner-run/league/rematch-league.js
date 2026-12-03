// Each seed is a statistical unit. Several arms reuse the very same first half.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { createHash } from 'node:crypto'
import { createMatch, observe, advance, DEPTH, WIDTH } from './engine.js'
import { policy } from './policy.js'
import { scriptWriter, authorHalftime, assignHalftime, admitRestart, digest } from './series.js'

const styles = ['balanced', 'guard', 'rush']
const margin = (s) => s[0] - s[1]
const average = (a) => a.reduce((s, n) => s + n, 0) / a.length
const halfTicks = 1200
function play(state, memory, controllers, until, admissions) {
  let first,
    seen = 0
  while (!state.done && state.tick < until) {
    const obs = state.players.map((p) => observe(state, p.id))
    const actions = obs.map((o) => {
      const input = admissions ? admitRestart(o, admissions) : o
      if (input.players.some((p) => p.team !== input.team && p.carrying === input.team)) seen++
      return policy(input, memory[o.id] || {}, controllers[o.team])
    })
    first ??= actions.slice(0, 6).map((a) => a.command)
    advance(state, actions)
    memory = actions.map((a) => a.memory)
    admissions = null
  }
  return { first, memory, seen }
}
function game(seed, swapSides, family, sourceId) {
  const config = { halfTicks, swapSides, ...(family === 'layered' ? { arena: 'layered' } : {}) }
  const state = createMatch(seed, config),
    original = structuredClone(state.tiles)
  const mapId = digest(original.map((t) => [t.kind, t.height, t.ladderSlot]))
  const preg = state.players.map(() => ({}))
  // Matching the changed/familiar opponent's move set keeps opportunity constant.
  const incumbent = styles[seed % 3],
    replacement = styles[(seed + 1) % 3]
  const result = play(state, preg, ['balanced', incumbent], halfTicks)
  assert.equal(state.period, 2)
  const huddle = authorHalftime({
    state,
    memory: result.memory,
    pregameMemory: preg,
    writes: state.players.map((p) => scriptWriter(observe(state, p.id), result.memory[p.id])),
    source: 'scripted',
    ruleset: sourceId,
    settings: config,
    seriesOrigin: digest([seed, config]),
  })
  const arms = []
  for (const pitch of ['built', 'fresh', 'reflected']) {
    for (const opponent of ['familiar', 'unfamiliar']) {
      for (const history of ['full', 'pregame']) {
        const s = structuredClone(state)
        const { memory, admissions } = assignHalftime(
          huddle,
          { history, historyTeam: 'ember', subArm: null, subSeat: null },
          null,
        )
        if (pitch === 'fresh') s.tiles = structuredClone(original)
        if (pitch === 'reflected') {
          s.tiles = s.tiles.map((tile, i, tiles) => {
            const t = tiles[(DEPTH - 1 - tile.z) * WIDTH + tile.x]
            return { ...t, z: tile.z }
          })
        }
        if (opponent === 'unfamiliar') {
          // Incoming rival line-up has never seen this pitch or this team.
          for (let id = 6; id < 12; id++) {
            memory[id] = {}
            admissions[id].inbox = []
          }
        }
        const beforeField = digest(s.tiles)
        const out = play(
          s,
          memory,
          ['balanced', opponent === 'familiar' ? incumbent : replacement],
          halfTicks * 2,
          admissions,
        )
        assert.equal(s.tick, 2 * halfTicks)
        arms.push({
          pitch,
          opponent,
          history,
          field: beforeField,
          first: out.first,
          score: s.score,
          halfMargin: margin(s.score) - margin(state.score),
          directSightings: out.seen,
        })
      }
    }
  }
  return {
    seed,
    family,
    mapId,
    swapSides,
    incumbent,
    replacement,
    kickoffScore: state.score,
    origin: huddle.origin,
    arms,
  }
}
function clusterInterval(values) {
  if (!values.length) return null
  let rand = 192171
  const sample = () => {
    rand = (Math.imul(rand, 1664525) + 1013904223) >>> 0
    return rand / 4294967296
  }
  const estimates = []
  for (let i = 0; i < 3000; i++)
    estimates.push(average(values.map(() => values[Math.floor(sample() * values.length)])))
  estimates.sort((a, b) => a - b)
  return {
    mean: average(values),
    low: estimates[74],
    high: estimates[2924],
    seedClusters: values.length,
  }
}
function summarize(rows) {
  const summary = []
  for (const family of ['classic', 'layered'])
    for (const pitch of ['built', 'fresh', 'reflected']) {
      const grouped = new Map()
      for (const r of rows.filter((r) => r.family === family)) {
        const d = {}
        for (const opponent of ['familiar', 'unfamiliar']) {
          const pair = r.arms.filter((a) => a.pitch === pitch && a.opponent === opponent)
          const full = pair.find((a) => a.history === 'full'),
            fresh = pair.find((a) => a.history === 'pregame')
          assert.equal(full.field, fresh.field)
          d[opponent] = full.halfMargin - fresh.halfMargin
          d[opponent + 'Orders'] = full.first.filter(
            (a, i) => JSON.stringify(a) !== JSON.stringify(fresh.first[i]),
          ).length
        }
        if (!grouped.has(r.seed)) grouped.set(r.seed, [])
        grouped.get(r.seed).push(d)
      }
      const values = [...grouped.values()].map((orientations) => ({
        familiar: average(orientations.map((d) => d.familiar)),
        unfamiliar: average(orientations.map((d) => d.unfamiliar)),
        orderChanges: average(orientations.map((d) => d.familiarOrders)),
      }))
      summary.push({
        family,
        pitch,
        historyBenefitFamiliar: clusterInterval(values.map((v) => v.familiar)),
        historyBenefitUnfamiliar: clusterInterval(values.map((v) => v.unfamiliar)),
        difference: clusterInterval(values.map((v) => v.familiar - v.unfamiliar)),
        firstOrdersChanged: average(values.map((v) => v.orderChanges)),
      })
    }
  return summary
}
if (!isMainThread) {
  const rows = []
  for (const seed of workerData.seeds)
    for (const family of ['classic', 'layered'])
      for (const mirror of [false, true]) rows.push(game(seed, mirror, family, workerData.sourceId))
  parentPort.postMessage(rows)
} else {
  const [base, n, path, excludePath] = process.argv.slice(2)
  if (!path || !Number.isInteger(+base) || !Number.isInteger(+n) || +n < 1)
    throw Error('Usage: node rematch-league.js seed count output.json [calibration.json]')
  const sources = [
    'engine.js',
    'rematch-mechanics.js',
    'policy.js',
    'series.js',
    'rematch-league.js',
  ]
  const sourceId = createHash('sha256')
    .update(sources.map((f) => readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n'))
    .digest('hex')
  const excluded = new Set(
    excludePath ? JSON.parse(readFileSync(excludePath)).rows.map((r) => r.mapId) : [],
  )
  const seeds = []
  for (let seed = +base; seeds.length < +n; seed++) {
    if (seed > +base + 10000) throw Error('Insufficient previously unseen generated maps')
    const maps = ['classic', 'layered'].map((f) =>
      digest(createMatch(seed, { arena: f }).tiles.map((t) => [t.kind, t.height, t.ladderSlot])),
    )
    if (maps.some((key) => excluded.has(key))) continue
    seeds.push(seed)
    for (const key of maps) excluded.add(key)
  }
  const concurrency = Math.min(4, seeds.length)
  const groups = await Promise.all(
    Array.from(
      { length: concurrency },
      (_, i) =>
        new Promise((resolve, reject) => {
          const worker = new Worker(new URL(import.meta.url), {
            workerData: { sourceId, seeds: seeds.filter((_, j) => j % concurrency === i) },
          })
          worker.once('message', resolve)
          worker.once('error', reject)
          worker.once('exit', (code) => {
            if (code) reject(Error('Worker exited ' + code))
          })
        }),
    ),
  )
  const rows = groups.flat().sort((a, b) => a.seed - b.seed)
  const report = {
    source: 'scripted',
    sourceId,
    seeds,
    halfTicks,
    form: 'paired, first half shared; uncertainty across paired seed clusters',
    arms: rows.reduce((s, r) => s + r.arms.length, 0),
    summary: summarize(rows),
    rows,
  }
  writeFileSync(path, JSON.stringify(report) + '\n')
  console.log(JSON.stringify({ seeds, arms: report.arms, summary: report.summary }))
}
