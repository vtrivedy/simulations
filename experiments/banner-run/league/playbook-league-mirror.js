// Conjugate the referee as well as the policy. Swapping north/south camera rows
// alone would leave spawn six, pathfinding tie breaks and later respawns on the wrong bank.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEPTH, WIDTH, createMatch, observe, advance, snapshot } from './engine.js'
import { decideWithBook, incoming, noteFor } from './playbook-league.js'
import { readBook, digest } from './series.js'

const here = dirname(fileURLToPath(import.meta.url))
const reverseZ = (z) => DEPTH - 1 - z
const flipDir = (d) => (d === 'N' ? 'S' : d === 'S' ? 'N' : d)
const xy = (pair) => [pair[0], reverseZ(pair[1])]
function entity(p) {
  if (!p) return p
  const q = { ...p }
  if (p.z !== undefined) q.z = reverseZ(p.z)
  if (p.fromZ !== undefined) q.fromZ = reverseZ(p.fromZ)
  if (p.toZ !== undefined) q.toZ = reverseZ(p.toZ)
  if (p.facing) q.facing = flipDir(p.facing)
  if (p.dir) q.dir = flipDir(p.dir)
  if (p.home) q.home = xy(p.home)
  if (p.flight) q.flight = entity(p.flight)
  return q
}
export const reflectCommand = entity
export function reflectRadio(text) {
  if (text === '' || text === 'Ready for handoff' || text === 'Take the banner home.') return text
  const m = /^Carrier at (\d+),(\d+)$/.exec(text)
  if (m) return 'Carrier at ' + m[1] + ',' + reverseZ(Number(m[2]))
  const h = /^I last saw a carrier near z=(\d+) at tick (\d+)\.$/.exec(text)
  if (h) return 'I last saw a carrier near z=' + reverseZ(Number(h[1])) + ' at tick ' + h[2] + '.'
  const c = /^Seen crossings at z=([\d, ]+)\.$/.exec(text)
  if (c)
    return (
      'Seen crossings at z=' +
      c[1]
        .split(',')
        .map((z) => reverseZ(Number(z.trim())))
        .join(', ') +
      '.'
    )
  throw Error('This radio grammar requires a caller-supplied reversible translator: ' + text)
}
export function reflectObservation(o, radio = reflectRadio) {
  const q = {
    ...o,
    self: entity(o.self),
    home: xy(o.home),
    enemyHome: xy(o.enemyHome),
    tiles: o.tiles.map(entity),
    players: o.players.map(entity),
    flags: o.flags.map(entity),
    options: o.options.map(entity),
    inbox: o.inbox.map((m) => ({ ...m, text: radio(m.text) })),
  }
  if (o.ladder !== undefined) q.ladder = entity(o.ladder)
  if (o.halftime?.fieldNote) q.halftime = { ...o.halftime, fieldNote: radio(o.halftime.fieldNote) }
  return q
}
export function reflectSnapshot(s, tilesCache = new WeakMap()) {
  const q = {
    ...s,
    players: s.players.map(entity),
    flags: s.flags.map(entity),
    events: s.events.map(entity),
  }
  if (s.tiles) {
    q.tiles = Array(s.tiles.length)
    for (const t of s.tiles) {
      let u = tilesCache.get(t)
      if (!u) {
        u = entity(t)
        tilesCache.set(t, u)
      }
      q.tiles[u.x + u.z * WIDTH] = u
    }
  }
  if (s.ladder !== undefined) q.ladder = entity(s.ladder)
  return q
}
const transform = (a, radio) => ({
  ...a,
  command: reflectCommand(a.command),
  message: radio(a.message ?? ''),
})
export function createOrientedPitch(seed, config, mirrored = false, radio = reflectRadio) {
  const state = createMatch(seed, config),
    tilesCache = new WeakMap()
  const frame = (s) => (mirrored ? reflectSnapshot(s, tilesCache) : s)
  return {
    get done() {
      return state.done
    },
    get score() {
      return [...state.score]
    },
    get tick() {
      return state.tick
    },
    observe(id) {
      const o = observe(state, id)
      return mirrored ? reflectObservation(o, radio) : o
    },
    snapshot() {
      return frame(snapshot(state))
    },
    advance(actions, onFrame) {
      const internal = mirrored ? actions.map((a) => transform(a, radio)) : actions
      advance(state, internal, onFrame ? (f) => onFrame(frame(f)) : undefined)
    },
  }
}
export function reflectDurableNote(n) {
  return { ...n, pressure: [...n.pressure].reverse(), raids: [...n.raids].reverse() }
}
const distance = (a, x, z) => Math.abs(a.x - x) + Math.abs(a.z - z)
function nearest(o, x, z) {
  let best,
    d = distance(o.self, x, z)
  for (const c of o.options)
    if (c.op === 'go' && distance(c, x, z) < d) {
      best = c
      d = distance(c, x, z)
    }
  return best
}
function touchline(o, r, base, style) {
  const p = o.self,
    west = o.home[0] < 13,
    slot = o.id % 6
  if (p.wait || p.carrying !== null || !['go', 'wait', 'look'].includes(base.command.op))
    return base
  const defenders = style === 'rush' ? 0 : style === 'guard' ? 3 : 2
  const raid =
    o.players.some((a) => a.team !== o.team && a.carrying === o.team) ||
    o.inbox.some((m) => m.text.startsWith('Carrier at '))
  let target, reason
  if (slot < defenders && !raid) {
    target = [west ? 8 : 18, slot % 2 ? 3 : 2]
    reason = 'patrol preferred bank'
  } else if (slot >= defenders && Math.abs(p.x - 13) <= 8 && (west ? p.x < 15 : p.x > 11)) {
    const lanes = [...new Set(r.local.crossings ?? [])]
    const pick = lanes.filter((z) => z < 5).sort((a, b) => a - b)[0] ?? 2
    const other = lanes
      .filter((z) => z > 5)
      .sort((a, b) => Math.abs(a - p.z) - Math.abs(b - p.z))[0]
    const guarded = o.players.some((a) => a.team !== p.team && distance(a, 13, pick) <= 2)
    if (guarded && other !== undefined) {
      target = [west ? 15 : 11, other]
      reason = 'leave a visibly guarded bank'
    } else {
      target = [west ? 15 : 11, pick]
      reason = 'approach preferred bank'
    }
  }
  if (!target) return base
  const chosen = nearest(o, ...target)
  return chosen ? { ...base, command: chosen, reason } : base
}
// Keep opaque short-term policy memory in the controller's local compass for its
// entire lifetime. Only observations, radio, legal actions and exported notes cross the boundary.
// Pass an admitted six-note book in its original policy frame. notes() exports a
// resumable archive in that frame; notes({frame:'world'}) reports physical north/south.
export function createArchivedOpponent(
  { style, notes },
  team,
  { mirrored = false, preferBank = false, radio = reflectRadio } = {},
) {
  const privateSeats = incoming(notes, team).map((note) => ({ note, local: {} }))
  return {
    decide(external) {
      if (external.team !== team || Math.floor(external.id / 6) !== team)
        throw Error('Wrong jersey for this team')
      const o = mirrored ? reflectObservation(external, radio) : external,
        r = privateSeats[o.id % 6]
      const base = decideWithBook(o, r, style)
      const action = preferBank ? touchline(o, r, base, style) : base
      return mirrored ? transform(action, radio) : action
    },
    notes({ frame = 'policy' } = {}) {
      if (!['world', 'policy'].includes(frame))
        throw Error('Choose policy or world coordinates for exported notes')
      return privateSeats.map((r) => {
        const n = noteFor(r.note.id, r.note)
        return mirrored && frame === 'world' ? reflectDurableNote(n) : n
      })
    },
  }
}
function run(seed, swap, fieldMirror, focalMirror, rivalMirror, focal, rival) {
  const pitch = createOrientedPitch(seed, { halfTicks: 1200, swapSides: swap }, fieldMirror)
  const teams = [
    createArchivedOpponent(focal, 0, { mirrored: focalMirror }),
    createArchivedOpponent(rival, 1, { mirrored: rivalMirror, preferBank: true }),
  ]
  const cmdHash = createHash('sha256'),
    trace = createHash('sha256'),
    m = {
      northEntries: 0,
      southEntries: 0,
      defenderZ: 0,
      defenderSightings: 0,
      guardResponses: 0,
      tags: 0,
    }
  let prev = pitch.snapshot().players
  while (!pitch.done) {
    const orders = Array.from({ length: 12 }, (_, id) => {
      const o = pitch.observe(id),
        a = teams[o.team].decide(o)
      if (o.team === 1 && !o.self.wait) {
        if (o.id % 6 < 2 && !o.players.some((p) => p.team === 0 && p.carrying === 1)) {
          m.defenderZ += o.self.z
          m.defenderSightings++
        }
        if (a.command.op === 'tag') m.tags++
        if (a.reason === 'leave a visibly guarded bank') m.guardResponses++
      }
      return { command: a.command, message: a.message }
    })
    // Compare independently emitted orders and public messages in a common coordinate system.
    cmdHash.update(
      JSON.stringify(fieldMirror ? orders.map((a) => transform(a, reflectRadio)) : orders),
    )
    pitch.advance(orders, (f) => {
      for (const p of f.players.slice(6)) {
        const old = prev[p.id]
        if (!p.wait && !old.wait && p.x === 13 && Math.abs(old.x - 13) === 1) {
          if (p.z < 5) m.northEntries++
          else if (p.z > 5) m.southEntries++
        }
      }
      prev = f.players
      const standard = (p) => (fieldMirror ? entity(p) : p)
      trace.update(
        JSON.stringify([
          f.tick,
          f.score,
          f.players.map((v) => {
            const p = standard(v)
            return [p.x, p.y, p.z, p.facing, p.carrying, p.wait, p.planks]
          }),
          f.flags.map(standard),
          f.events.map(standard),
        ]),
      )
    })
  }
  return {
    seed,
    swap,
    fieldMirror,
    focalMirror,
    rivalMirror,
    score: pitch.score,
    rivalMargin: pitch.score[1] - pitch.score[0],
    commandHash: cmdHash.digest('hex'),
    trajectoryHash: trace.digest('hex'),
    ...m,
  }
}
function syntheticResponse(rival) {
  const fixtures = []
  for (const cover of ['open', 'north', 'south']) {
    const state = createMatch(28421)
    for (const t of state.tiles) {
      t.height = 0
      t.kind = [12, 13, 14].includes(t.x) ? ([3, 7].includes(t.z) ? 'plank' : 'void') : 'grass'
    }
    for (const p of state.players) {
      p.x = p.team ? 23 : 2
      p.z = (p.id % 6) + 1
      p.y = 0
    }
    Object.assign(state.players[8], { x: 15, z: 5, facing: 'W' })
    if (cover !== 'open') Object.assign(state.players[0], { x: 13, z: cover === 'north' ? 3 : 7 })
    const o = observe(state, 8),
      responses = {}
    for (const mirror of [false, true]) {
      const team = createArchivedOpponent(rival, 1, { mirrored: mirror, preferBank: true })
      const a = team.decide(o)
      responses[mirror ? 'south' : 'north'] = { command: a.command, reason: a.reason }
    }
    fixtures.push({
      cover,
      seat: o.id,
      snapshot: {
        x: o.self.x,
        z: o.self.z,
        visibleCrossings: o.tiles.filter((t) => t.x === 13 && t.kind === 'plank').map((t) => t.z),
        visibleRivals: o.players.filter((a) => a.team !== 1).map((p) => [p.x, p.z]),
      },
      responses,
    })
  }
  return fixtures
}
function mean(xs) {
  return xs.reduce((a, b) => a + b, 0) / xs.length
}
function summarize(rows) {
  const buckets = new Map()
  for (const r of rows) {
    if (!buckets.has(r.seed)) buckets.set(r.seed, [[], []])
    buckets.get(r.seed)[+r.rivalMirror].push(r.rivalMargin)
  }
  const points = [...buckets.values()].map((pair) => mean(pair[0]) - mean(pair[1]))
  let rng = 48571
  const boot = []
  for (let k = 0; k < 2000; k++) {
    const values = points.map(() => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
      return points[Math.floor((rng / 4294967296) * points.length)]
    })
    boot.push(mean(values))
  }
  boot.sort((a, b) => a - b)
  const groups = [false, true].map((mirror) => {
    const rs = rows.filter((r) => r.rivalMirror === mirror),
      sum = (k) => rs.reduce((n, r) => n + r[k], 0)
    return {
      rival: mirror ? 'south' : 'north',
      games: rs.length,
      meanMargin: mean(rs.map((r) => r.rivalMargin)),
      northEntries: sum('northEntries'),
      southEntries: sum('southEntries'),
      northEntryShare: sum('northEntries') / (sum('northEntries') + sum('southEntries')),
      meanDefenderZ: sum('defenderZ') / sum('defenderSightings'),
      guardResponses: sum('guardResponses'),
      tagOrders: sum('tags'),
    }
  })
  return {
    maps: points.length,
    games: rows.length,
    marginDifferenceNorthMinusSouth: mean(points),
    interval: [boot[49], boot[1949]],
    groups,
  }
}
function execute(bookPath, destination) {
  const scratch = mkdtempSync(join(tmpdir(), 'banner-mirrored-book-'))
  try {
    const bundle = JSON.parse(readFileSync(bookPath))
    for (const f of ['policy.js', 'engine.js', 'playbook-league.js', 'rematch-mechanics.js'])
      assert.equal(
        createHash('sha256')
          .update(readFileSync(join(here, f)))
          .digest('hex'),
        bundle.code.hashes[f],
      )
    const team = (id, side) => {
      const l = bundle.lineups.find((l) => l.id === id),
        path = join(scratch, id + '.json')
      writeFileSync(path, JSON.stringify(l.book))
      return { style: l.style, notes: readBook(path, side, 'scripted').notes }
    }
    const r = team('balanced-2', 1),
      focals = [team('balanced-1', 0), team('balanced-2', 0)]
    const seeds = Array.from({ length: 16 }, (_, i) => 28141 + i),
      rows = []
    for (const [i, seed] of seeds.entries())
      for (const swap of [false, true])
        for (const field of [false, true])
          for (const focal of [false, true])
            for (const rival of [false, true]) {
              rows.push(run(seed, swap, field, focal, rival, focals[i % 2], r))
            }
    let conjugates = 0
    for (const a of rows.filter((r) => !r.fieldMirror)) {
      const b = rows.find(
        (r) =>
          r.seed === a.seed &&
          r.swap === a.swap &&
          r.fieldMirror &&
          r.focalMirror !== a.focalMirror &&
          r.rivalMirror !== a.rivalMirror,
      )
      assert.deepEqual(a.score, b.score)
      assert.equal(a.commandHash, b.commandHash)
      assert.equal(a.trajectoryHash, b.trajectoryHash)
      assert.equal(a.northEntries, b.southEntries)
      assert.equal(a.southEntries, b.northEntries)
      conjugates++
    }
    const result = {
      source:
        'reactive scripted, archived balanced-2 with a visible-pressure-sensitive touchline preference and its north/south conjugate',
      seeds,
      ruleHash: bundle.code.rules,
      archivePolicy: bundle.code.policy,
      adapterHash: createHash('sha256')
        .update(readFileSync(fileURLToPath(import.meta.url)))
        .digest('hex'),
      focalPool: ['balanced-1', 'balanced-2'],
      assignment:
        'Each seed uses one archived balanced focal, alternating editions by seed. Cross both starting ends, ordinary/reflected map, both orientations of the same focal and both orientations of the same opponent. Each fixture is a full two-half match. The normalized hashes cover every physical order, team message and emitted subframe positions/flags/events.',
      exactConjugatePairs: conjugates,
      balancedPool: summarize(rows),
      fixedFocalBothFields: summarize(rows.filter((r) => !r.focalMirror)),
      ordinaryFieldAndFocal: summarize(rows.filter((r) => !r.fieldMirror && !r.focalMirror)),
      controlledResponse: syntheticResponse(r),
      rows,
    }
    writeFileSync(destination, JSON.stringify(result) + '\n')
    console.log(
      JSON.stringify({
        pairs: conjugates,
        pooled: result.balancedPool,
        ordinary: result.ordinaryFieldAndFocal,
        controlled: result.controlledResponse,
      }),
    )
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [bookPath, out] = process.argv.slice(2)
  if (!bookPath || !out) throw Error('Usage: node playbook-league-mirror.js BOOKS.json RESULT.json')
  execute(resolve(bookPath), resolve(out))
}
