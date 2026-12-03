// Every fixture calls twelve controllers on fresh private views. Saved matches supply notes only.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { createMatch, observe, advance } from './engine.js'
import { policy } from './policy.js'
import { digest, readBook } from './series.js'

const folder = dirname(fileURLToPath(import.meta.url))
const clubs = ['rush', 'balanced', 'guard']
const defenders = { rush: 0, balanced: 2, guard: 3 }
const schedule = {
  training: [25101, 25102, 25103, 25201, 25202, 25203],
  calibration: Array.from({ length: 8 }, (_, i) => 25301 + i),
  validation: Array.from({ length: 24 }, (_, i) => 25501 + i),
  challenge: Array.from({ length: 8 }, (_, i) => 25701 + i),
  intervention: 25901,
}
const config = { halfTicks: 1200 }
const zero = () => ({ pressure: [0, 0], raids: [0, 0] })
const clone = (x) => structuredClone(x)
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length
const sha = (data) => createHash('sha256').update(data).digest('hex')
const writes = (p, x) => writeFileSync(p, JSON.stringify(x) + '\n')
const lane = (z) => (z < 5 ? 0 : z > 5 ? 1 : null)
const pressureSide = (p, homeX) => (homeX < 13 ? p.x >= 13 : p.x <= 13)
const distance = (p, x, z) => Math.abs(p.x - x) + Math.abs(p.z - z)
function add(counts, z) {
  const side = lane(z)
  if (side !== null) counts[side]++
}
export function noteFor(id, m) {
  // Keep observations of rival behavior across fields. A previous clock, map, position,
  // target, private messages and last move would all refer to the wrong match.
  return { id, version: 1, pressure: [...m.pressure], raids: [...m.raids] }
}
export function incoming(raw, team, arm = 'own') {
  if (!['own', 'empty', 'shuffled'].includes(arm)) throw Error('Unknown memory assignment')
  return Array.from({ length: 6 }, (_, i) => {
    const source = raw?.[arm === 'shuffled' ? (i + 3) % 6 : i]
    return noteFor(team * 6 + i, arm === 'empty' || !source ? zero() : source)
  })
}
function dominant(c) {
  return Math.abs(c[0] - c[1]) >= 3 && Math.max(...c) > Math.min(...c) * 1.25
    ? c[0] > c[1]
      ? 0
      : 1
    : null
}
function toward(o, x, z) {
  let best,
    d = distance(o.self, x, z)
  for (const c of o.options)
    if (c.op === 'go' && distance(c, x, z) < d) {
      best = c
      d = distance(c, x, z)
    }
  return best
}
export function decideWithBook(o, runtime, style) {
  const base = policy(o, runtime.local, style)
  runtime.local = base.memory
  const current = runtime.note
  for (const p of o.players) {
    if (p.team === o.team) continue
    if (Math.abs(p.x - 13) <= 4 && pressureSide(p, o.home[0])) add(current.pressure, p.z)
    if (p.carrying === o.team) add(current.raids, p.z)
  }
  // One fresh delivered report counts once per beat, even if several teammates repeat it.
  const reports = new Set(
    o.inbox.map((m) => /^Carrier at (\d+),(\d+)$/.exec(m.text)?.[2]).filter(Boolean),
  )
  for (const z of reports) add(current.raids, Number(z))
  let chosen = base.command,
    reason = 'base'
  if (!o.self.wait && o.self.carrying === null && ['go', 'wait', 'look'].includes(chosen.op)) {
    const slot = o.id % 6,
      west = o.home[0] < 13,
      heavy = dominant(current.raids),
      covered = dominant(current.pressure)
    const liveRaid =
      o.players.some((p) => p.team !== o.team && p.carrying === o.team) || reports.size > 0
    if (slot < defenders[style] && slot === 0 && !liveRaid && heavy !== null) {
      const cmd = toward(o, west ? 9 : 17, heavy === 0 ? 3 : 7)
      if (cmd) {
        chosen = cmd
        reason = 'cover learned lane'
      }
    } else if (
      slot >= defenders[style] &&
      covered !== null &&
      Math.abs(o.self.x - 13) <= 7 &&
      ((west && o.self.x < 14) || (!west && o.self.x > 12))
    ) {
      const open = o.tiles.filter(
        (t) => t.x === 13 && t.kind === 'plank' && lane(t.z) === 1 - covered,
      )
      const crossing = open.sort(
        (a, b) => distance(o.self, a.x, a.z) - distance(o.self, b.x, b.z),
      )[0]
      // Visible present pressure outranks an old reputation.
      if (
        crossing &&
        !o.players.some((p) => p.team !== o.team && distance(p, 13, crossing.z) <= 2)
      ) {
        const cmd = toward(o, west ? 15 : 11, crossing.z)
        if (cmd) {
          chosen = cmd
          reason = 'use less covered crossing'
        }
      }
    }
  }
  return {
    command: chosen,
    message: base.message,
    reason: xsame(chosen, base.command) ? 'base' : reason,
  }
}
function xsame(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}
const starters = (style) => ({ id: style + '-0', style, notes: null })
function stats() {
  return { decisions: 0, active: 0, tag: 0, forward: 0, priorOrder: 0, radio: 0 }
}
function compactObservation(o) {
  return { id: o.id, team: o.team, hash: digest(o) }
}

export function play(
  seed,
  swapSides,
  left,
  right,
  {
    arms = ['own', 'own'],
    record = false,
    perturb = false,
    retainOld = false,
    anchor = false,
  } = {},
) {
  const teams = [left, right],
    state = createMatch(seed, { ...config, swapSides }),
    sides = [stats(), stats()]
  const runtimes = teams.flatMap((team, side) =>
    incoming(team.notes, side, arms[side]).map((note) => ({ note, local: {} })),
  )
  const turns = [],
    responses = []
  while (!state.done) {
    const views = state.players.map((p) => observe(state, p.id))
    const actions = views.map((o) => {
      const side = o.team,
        r = runtimes[o.id],
        style = teams[side].style,
        t = sides[side]
      let decision
      if (anchor && side === 1) {
        const base = policy(o, r.local, 'balanced')
        r.local = base.memory
        decision = { ...base, reason: 'base' }
      } else decision = decideWithBook(o, r, style)
      if (perturb && side === 0 && o.tick < 320)
        decision = { command: { op: 'wait' }, message: '', reason: 'forced wait' }
      const { command, message, reason } = decision
      t.decisions++
      t.tag += Number(command.op === 'tag')
      t.radio += Number(!!message)
      if (!o.self.wait) {
        t.active++
        t.forward += (o.home[0] < 13 ? o.self.x : 26 - o.self.x) / 26
      }
      if (reason !== 'base') t.priorOrder++
      return { command, message }
    })
    if (record)
      turns.push({
        tick: state.tick,
        observations: views.map(compactObservation),
        actions: clone(actions),
      })
    if (retainOld)
      responses.push({
        tick: state.tick,
        seats: views
          .slice(6)
          .map((o) => ({
            id: o.id,
            visible: o.players.filter((p) => p.team === 0).map((p) => [p.id, p.x, p.z, p.carrying]),
            inbox: o.inbox.map((m) => m.text),
            command: actions[o.id].command,
          })),
      })
    advance(state, actions)
  }
  const notes = runtimes.map((r, id) => noteFor(id, r.note))
  // The standard archive exporter reads each jersey's final private memory.
  if (record) turns.at(-1).actions.forEach((a, id) => (a.memory = notes[id]))
  return {
    seed,
    swapSides,
    score: state.score,
    margin: state.score[0] - state.score[1],
    turnCount: state.turn,
    sides,
    notes,
    turns,
    responses,
  }
}
function fingerprint() {
  const files = [
    'policy.js',
    'playbook-league.js',
    'engine.js',
    'rematch-mechanics.js',
    'series.js',
    'archive-team.js',
  ]
  const sources = Object.fromEntries(files.map((f) => [f, readFileSync(join(folder, f), 'utf8')]))
  const hashes = Object.fromEntries(Object.entries(sources).map(([f, s]) => [f, sha(s)]))
  return {
    policy: digest([hashes['policy.js'], hashes['playbook-league.js']]),
    rules: digest([hashes['engine.js'], hashes['rematch-mechanics.js']]),
    hashes,
    sources,
  }
}
function archive(path, source, team, destination) {
  const replayPath = join(path, 'completed.json.gz'),
    bookPath = join(path, 'lineup.json')
  writeFileSync(replayPath, gzipSync(JSON.stringify(source)))
  execFileSync(process.execPath, [
    join(folder, 'archive-team.js'),
    replayPath,
    String(team),
    bookPath,
  ])
  const raw = JSON.parse(readFileSync(bookPath)),
    admitted = readBook(bookPath, destination, 'scripted')
  assert.equal(raw.sourceSeries, sha(readFileSync(replayPath)))
  return { raw, admitted }
}
function hydrate(bundle, rawLineup, side, scratch) {
  const { style, id, book, policyVersion } = rawLineup
  if (policyVersion !== bundle.code.policy)
    throw Error('Archive has an unexpected controller fingerprint')
  const path = join(scratch, id + '.json')
  writes(path, book)
  const admitted = readBook(path, side, 'scripted')
  return { id, style, notes: admitted.notes }
}
function generations(code, scratch) {
  const training = [],
    lineups = [],
    sparring = []
  let prior = clubs.map(starters)
  for (const generation of [1, 2]) {
    const nextEdition = []
    for (const [i, style] of clubs.entries()) {
      const seed = schedule.training[(generation - 1) * 3 + i],
        op = prior[(i + generation) % 3]
      const r = play(seed, i % 2 === 1, prior[i], op, { record: true })
      const source = {
        version: 1,
        complete: true,
        kind: 'per-seat observation hashes and committed actions',
        source: 'scripted',
        ruleset: code.rules,
        seed,
        final: { tick: 2400, score: r.score },
        turns: r.turns,
      }
      const focal = archive(scratch, source, 0, 0),
        rival = archive(scratch, source, 1, 1)
      const id = style + '-' + generation
      lineups.push({
        id,
        style,
        policyVersion: code.policy,
        parent: prior[i].id,
        opponent: op.id,
        book: focal.raw,
      })
      sparring.push({
        id: op.id + '-after-' + seed,
        style: op.style,
        policyVersion: code.policy,
        parent: op.id,
        opponent: prior[i].id,
        book: rival.raw,
      })
      nextEdition.push({ id, style, notes: focal.admitted.notes })
      training.push(source)
    }
    prior = nextEdition
  }
  return { bundle: { format: 1, code, lineups, sparring }, training }
}
function subset(r) {
  return { seed: r.seed, swap: r.swapSides, score: r.score, margin: r.margin, sides: r.sides }
}
function pairedCI(values) {
  let rng = 23451
  const draws = []
  for (let i = 0; i < 1500; i++) {
    let sum = 0
    for (let j = 0; j < values.length; j++) {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
      sum += values[Math.floor((rng / 4294967296) * values.length)]
    }
    draws.push(sum / values.length)
  }
  draws.sort((a, b) => a - b)
  return { mean: mean(values), interval: [draws[37], draws[1462]], seeds: values.length }
}
function effects(rows, f) {
  const units = new Map()
  for (const row of rows) {
    if (!units.has(row.seed)) units.set(row.seed, [])
    units.get(row.seed).push(f(row))
  }
  return pairedCI([...units.values()].map(mean))
}
function anchorRows(teams, seeds) {
  const out = []
  for (const focal of teams)
    for (const seed of seeds)
      for (const swap of [false, true]) {
        const r = play(seed, swap, focal, starters('balanced'), { anchor: true })
        out.push({ team: focal.id, ...subset(r) })
      }
  return out
}
function compareCal(rows, a, b) {
  const sub = rows.filter((r) => r.team === a),
    other = rows.filter((r) => r.team === b),
    delta = (field, rate) =>
      sub.map((x, i) => ({
        seed: x.seed,
        value: rate(x[field], other[i][field]),
      }))
  const score = effects(
    delta('margin', (x, y) => x - y),
    (r) => r.value,
  )
  const tag = effects(
    delta('sides', (x, y) => x[0].tag / x[0].decisions - y[0].tag / y[0].decisions),
    (r) => r.value,
  )
  const forward = effects(
    delta('sides', (x, y) => x[0].forward / x[0].active - y[0].forward / y[0].active),
    (r) => r.value,
  )
  return {
    teams: [a, b],
    strengthGap: score,
    tagRateGap: tag,
    forwardGap: forward,
    distinct: Math.abs(tag.mean) >= 0.03 || Math.abs(forward.mean) >= 0.1,
  }
}
function calibration(young) {
  const rows = anchorRows(young, schedule.calibration),
    pairs = []
  for (let a = 0; a < young.length; a++)
    for (let b = a + 1; b < young.length; b++)
      pairs.push(compareCal(rows, young[a].id, young[b].id))
  const chosen = pairs
    .filter((p) => p.distinct)
    .sort((a, b) => Math.abs(a.strengthGap.mean) - Math.abs(b.strengthGap.mean))[0]
  if (!chosen) return { pairs, selected: null, rows }
  const valid = anchorRows(
    young.filter((t) => chosen.teams.includes(t.id)),
    schedule.validation,
  )
  const held = compareCal(valid, ...chosen.teams)
  const [lo, hi] = held.strengthGap.interval
  return {
    pairs,
    selected: chosen.teams,
    held,
    matched: held.distinct && lo >= -0.5 && hi <= 0.5,
    rows,
    validationRows: valid,
  }
}
function pairKey(a, b) {
  return [a, b].sort().join('/')
}
function tournament(teams) {
  const table = [],
    rows = [],
    own = new Map(),
    arms = []
  for (let i = 0; i < teams.length; i++)
    for (let j = i + 1; j < teams.length; j++) {
      const a = teams[i],
        b = teams[j],
        pair = []
      for (const seed of schedule.challenge)
        for (const swap of [false, true]) {
          const result = subset(play(seed, swap, a, b)),
            r = { a: a.id, b: b.id, ...result }
          pair.push(r)
          rows.push(r)
          own.set([a.id, b.id, seed, swap].join('/'), r)
        }
      table.push({
        a: a.id,
        b: b.id,
        edge: effects(pair, (r) => r.margin),
        wins: pair.filter((r) => r.margin > 0).length,
        draws: pair.filter((r) => !r.margin).length,
        losses: pair.filter((r) => r.margin < 0).length,
      })
    }
  const outcomes = new Map(table.map((t) => [pairKey(t.a, t.b), t]))
  function advantage(a, b) {
    const t = outcomes.get(pairKey(a, b)),
      sign = a === t.a ? 1 : -1
    return {
      mean: t.edge.mean * sign,
      lower: sign === 1 ? t.edge.interval[0] : -t.edge.interval[1],
    }
  }
  const cycles = []
  for (let i = 0; i < teams.length; i++)
    for (let j = i + 1; j < teams.length; j++)
      for (let k = j + 1; k < teams.length; k++) {
        const a = teams[i].id
        for (const [b, c] of [
          [teams[j].id, teams[k].id],
          [teams[k].id, teams[j].id],
        ]) {
          const edges = [advantage(a, b), advantage(b, c), advantage(c, a)]
          if (edges.every((e) => e.mean > 0))
            cycles.push({
              path: [a, b, c, a],
              margins: edges.map((e) => e.mean),
              allLowerBoundsPositive: edges.every((e) => e.lower > 0),
            })
        }
      }
  // Keep team identities, private RNG priorities, and starting ends identical across arms.
  for (const old of teams.slice(0, 3))
    for (const young of teams.slice(3)) {
      for (const seed of schedule.challenge)
        for (const swap of [false, true]) {
          const baseline = own.get([old.id, young.id, seed, swap].join('/'))
          const r = { old: old.id, young: young.id, seed, swap, own: -baseline.margin }
          for (const arm of ['empty', 'shuffled'])
            r[arm] = -play(seed, swap, old, young, { arms: ['own', arm] }).margin
          arms.push(r)
        }
    }
  const memoryByMatchup = []
  for (const old of teams.slice(0, 3))
    for (const young of teams.slice(3)) {
      const paired = arms.filter((r) => r.old === old.id && r.young === young.id)
      memoryByMatchup.push({
        old: old.id,
        young: young.id,
        ownMinusEmpty: effects(paired, (r) => r.own - r.empty),
        ownMinusShuffled: effects(paired, (r) => r.own - r.shuffled),
      })
    }
  return {
    table,
    cycles,
    rows,
    arms,
    memoryByMatchup,
    ownMinusEmpty: effects(arms, (r) => r.own - r.empty),
    ownMinusShuffled: effects(arms, (r) => r.own - r.shuffled),
    changedOutcomes: {
      empty: arms.filter((r) => r.own !== r.empty).length,
      shuffled: arms.filter((r) => r.own !== r.shuffled).length,
    },
  }
}
function reactivity(old, young) {
  const a = play(schedule.intervention, false, young, old, { retainOld: true })
  const b = play(schedule.intervention, false, young, old, { retainOld: true, perturb: true })
  let first = null,
    changed = 0
  a.responses.forEach((turn, i) =>
    turn.seats.forEach((seat, j) => {
      const other = b.responses[i].seats[j]
      if (!xsame(seat.command, other.command)) {
        changed++
        first ??= { tick: turn.tick, seat: seat.id, unperturbed: seat, perturbed: other }
      }
    }),
  )
  return {
    seed: schedule.intervention,
    old: old.id,
    young: young.id,
    intervention:
      'Younger team waits silently for its first eight decisions. Older team always decides privately from live views.',
    score: a.score,
    alteredScore: b.score,
    changedOlderCommands: changed,
    first,
  }
}
function execute(outDir) {
  const scratch = mkdtempSync(join(tmpdir(), 'banner-books-'))
  try {
    const code = fingerprint(),
      { bundle, training } = generations(code, scratch)
    mkdirSync(outDir, { recursive: true })
    writes(join(outDir, 'playbook-league-books.json'), bundle)
    writes(join(outDir, 'playbook-league-training.json'), training)
    const teams = bundle.lineups.map((l) => hydrate(bundle, l, 0, scratch))
    const cal = calibration(teams.slice(3)),
      t = tournament(teams),
      react = reactivity(teams[1], teams[3])
    const result = {
      source: 'scripted',
      format: 1,
      unit: 'one independent map seed; both starting ends averaged within seed',
      halfTicks: 1200,
      schedule,
      policy: code.policy,
      rules: code.rules,
      trainingGames: training.length,
      calibrationGames: cal.rows.length,
      validationGames: cal.validationRows?.length ?? 0,
      tableGames: t.rows.length,
      extraMemoryGames: 2 * t.arms.length,
      reactivityGames: 2,
      selectionRule:
        'On calibration maps choose minimum absolute capture-margin difference among styles with >=0.03 tag-order rate gap or >=0.10 normalized territorial advance gap. Confirm on disjoint validation maps only when behavior still differs and paired 95% seed bootstrap interval lies wholly inside ±0.5 capture per series.',
      calibration: cal,
      ...t,
      reactivity: react,
    }
    writes(join(outDir, 'playbook-league-results.json'), result)
    console.log(
      JSON.stringify({
        selected: cal.selected,
        matched: cal.matched,
        held: cal.held?.strengthGap,
        table: t.table.map((x) => [x.a, x.b, x.edge.mean]),
        cycles: t.cycles.length,
        ownMinusEmpty: t.ownMinusEmpty,
        ownMinusShuffled: t.ownMinusShuffled,
        changedOlderCommands: react.changedOlderCommands,
      }),
    )
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
function challenge(path, idA, idB, seed, swap) {
  const bundle = JSON.parse(readFileSync(path))
  const current = fingerprint()
  if (bundle.code.policy !== current.policy || bundle.code.rules !== current.rules)
    throw Error(
      'This executable does not match the archived controller and referee sources. Use the pinned sources stored under code.sources.',
    )
  const scratch = mkdtempSync(join(tmpdir(), 'banner-challenge-'))
  try {
    const teams = [idA, idB].map((id, side) => {
      const lineup = bundle.lineups.find((l) => l.id === id)
      if (!lineup) throw Error('Unknown lineup ' + id)
      return hydrate(bundle, lineup, side, scratch)
    })
    if (!Number.isSafeInteger(seed)) throw Error('Choose an integer challenge seed')
    console.log(JSON.stringify(subset(play(seed, swap, ...teams))))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...args] = process.argv.slice(2)
  if (cmd === 'run') execute(resolve(args[0] ?? join(folder, 'evidence/rematch')))
  else if (cmd === 'match')
    challenge(args[0], args[1], args[2], Number(args[3]), args[4] === '--swap')
  else
    throw Error(
      'Usage: node playbook-league.js run [output-dir] | match BOOKS.json rush-2 guard-1 SEED [--swap]',
    )
}
