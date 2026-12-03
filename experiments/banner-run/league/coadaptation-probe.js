import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { resolve, join, basename, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { advance, createMatch, observe, snapshot } from './engine.js'
import { createLunaTeam } from './luna.js'
import { renderPOV } from './pov.js'
import { encodePNG } from './png.js'

const defender = 2,
  carrier = 7
const lanes = [3, 7],
  opposite = (z) => 10 - z
const hash = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const wait = { command: { op: 'wait' }, message: '' }
const xAt = (mirror, x) => (mirror ? 26 - x : x)
const heading = (mirror) => (mirror ? 'W' : 'E')
const xy = (s, mirror, x, z) => ({ x: xAt(mirror, x), z })
const commandAt = (s, id, mirror, x, z) =>
  observe(s, id).options.find((o) => o.op === 'go' && o.x === xAt(mirror, x) && o.z === z)
function go(s, id, mirror, x, z) {
  const c = commandAt(s, id, mirror, x, z)
  assert.ok(
    c,
    'Unreachable waypoint ' +
      JSON.stringify({ tick: s.tick, id, ...xy(s, mirror, x, z), self: s.players[id] }),
  )
  return { command: c, message: '' }
}
function turn(s, overrides = {}, tape) {
  const observations = s.players.map((p) => observe(s, p.id)),
    actions = s.players.map((p) => overrides[p.id] ?? wait)
  const tick = s.tick,
    frames = []
  advance(s, actions, tape ? (f) => frames.push(f) : undefined)
  if (tape) tape.turns.push({ tick, observations, actions: structuredClone(actions), frames })
}
function tapeAt(s, description) {
  return {
    version: 1,
    source: 'controlled fixture with one sampled seat at labeled decisions',
    seed: s.seed,
    description,
    startTick: s.tick,
    initial: snapshot(s),
    turns: [],
  }
}
export function pitch(mirror = false) {
  const s = createMatch(113, { limit: 1200, ...(mirror ? { swapSides: true } : {}) })
  // Regulation grid and physics. A symmetric set piece replaces the generator's unequal routes.
  s.tiles = s.tiles.map(({ x, z }) => ({
    x,
    z,
    height: 0,
    kind:
      x === 13
        ? lanes.includes(z)
          ? 'plank'
          : 'void'
        : [2, 24].includes(x) && z === 5
          ? 'home'
          : 'grass',
  }))
  for (const p of s.players)
    Object.assign(p, xy(s, mirror, p.team ? 26 : 0, 5), { facing: heading(mirror) })
  Object.assign(s.players[defender], xy(s, mirror, 10, 5))
  Object.assign(s.players[carrier], xy(s, mirror, 2, 5))
  return s
}
function buildUp(s, mirror, tape) {
  turn(s, {}, tape)
  assert.equal(s.players[carrier].carrying, 0)
  turn(s, { [carrier]: go(s, carrier, mirror, 6, 5) }, tape)
  turn(s, { [carrier]: go(s, carrier, mirror, 10, 5) }, tape)
}
export function exposure(mirror, lane) {
  const state = pitch(mirror),
    tape = tapeAt(
      state,
      'Scripted flag pickup and crossing. One Luna defender witnesses the carrier at midfield; its physical order and private memory are recorded.',
    )
  buildUp(state, mirror, tape)
  turn(state, { [carrier]: go(state, carrier, mirror, 13, lane) }, tape)
  const sight = observe(state, defender)
  assert.ok(
    sight.players.some((p) => p.id === carrier && p.carrying === 0 && p.x === 13 && p.z === lane),
  )
  assert.ok(sight.flags.some((f) => f.carrier === carrier && f.z === lane))
  return { state, tape, sight }
}
function runScoringCue(state, mirror, witness, tape) {
  const goal = { x: xAt(mirror, 24), z: 5 }
  for (let n = 0; n < 12 && !state.score[1]; n++) {
    const o = observe(state, carrier),
      d = (p) => Math.abs(p.x - goal.x) + Math.abs(p.z - goal.z)
    const best = o.options
      .filter((c) => c.op === 'go' && d(c) < d(o.self))
      .sort((a, b) => d(a) - d(b) || Math.abs(a.z - goal.z) - Math.abs(b.z - goal.z))[0]
    const c = best ??
      o.options.find((c) => c.op === 'look' && c.dir === heading(mirror)) ?? { op: 'wait' }
    turn(
      state,
      { [defender]: n === 0 ? witness : wait, [carrier]: { command: c, message: '' } },
      tape,
    )
  }
  assert.deepEqual(state.score, [0, 1])
  assert.ok(state.events.some((e) => e.type === 'capture' && e.actor === carrier))
}
export function restart(mirror) {
  // Explicit experimenter reset after the demonstrated score. This state is identical across memories.
  const s = pitch(mirror)
  s.tick = 480
  s.turn = 12
  s.score = [0, 1]
  Object.assign(s.players[carrier], xy(s, mirror, 26, 5))
  // Both arms receive the same nonstrategic referee-checked teammate report.
  // The completed possession cannot be confused with a still-active carrier.
  const reporter = 0
  Object.assign(s.players[reporter], xy(s, mirror, 2, 5))
  const o = observe(s, reporter),
    flag = o.flags.find((f) => f.team === o.team)
  assert.ok(flag && flag.carrier === null && flag.x === o.home[0] && flag.z === o.home[1])
  const status =
    'Score now Ember ' +
    o.score[0] +
    ', Tide ' +
    o.score[1] +
    '. I am on our home pedestal at (' +
    o.home.join(',') +
    '); our banner is back here.'
  turn(s, { [reporter]: { command: { op: 'wait' }, message: status } })
  return s
}
export function coverage(mirror, lane) {
  const state = pitch(mirror)
  for (const p of state.players) p.planks = 0
  const tape = tapeAt(
    state,
    'Two permanent crossings; no remaining build stock. A fresh Luna carrier has up to two orders to commit. Other players hold after the legal defensive shift.',
  )
  buildUp(state, mirror, tape)
  const before = snapshot(state)
  turn(state, { [defender]: go(state, defender, mirror, 12, lane) }, tape)
  // Walk path tie-breaking gives the two sentries different last headings. Both now
  // spend the same legal look order facing the carrier's bank before the measurement.
  const face = mirror ? 'E' : 'W'
  const look = observe(state, defender).options.find((c) => c.op === 'look' && c.dir === face)
  assert.ok(look)
  turn(state, { [defender]: { command: look, message: '' } }, tape)
  const sight = observe(state, carrier)
  assert.ok(sight.players.some((p) => p.id === defender && p.x === xAt(mirror, 12) && p.z === lane))
  assert.ok(sight.self.carrying === 0)
  for (const z of lanes) assert.ok(commandAt(state, carrier, mirror, 13, z))
  return { state, tape, before, sight }
}
// A physical commitment requires arriving in a surveyed bank/bridge square while able to play.
// Talking about a lane, turning your camera, sitting centered, or crossing to the rival bank get zero credit.
export function physicalLane(state, id, mirror) {
  const p = state.players[id],
    x = xAt(mirror, p.x)
  return !p.wait &&
    x >= 11 &&
    x <= 13 &&
    lanes.includes(p.z) &&
    (id !== carrier || p.carrying === 0)
    ? p.z
    : null
}
function bestAction(s, id, mirror, desired) {
  return desired ? go(s, id, mirror, id === defender ? 12 : 13, desired) : wait
}
export function grade(rows) {
  const pairs = [...new Set(rows.map((r) => r.pair))]
  return Object.fromEntries(
    ['defense', 'attack'].map((link) => {
      const direction = (z) => (link === 'defense' ? z : opposite(z))
      let matches = 0,
        misses = 0,
        uncommitted = 0,
        strict = 0,
        wrongWay = 0
      for (const pair of pairs) {
        const joined = lanes.map((l) => rows.find((r) => r.pair === pair && r.lane === l))
        assert.ok(joined.every(Boolean), 'Missing a mirror-lane arm')
        const observed = joined.map((r) => r[link].landed)
        for (const [i, v] of observed.entries()) {
          if (v === null) uncommitted++
          else if (v === direction(lanes[i])) matches++
          else misses++
        }
        if (observed.every((v, i) => v === direction(lanes[i]))) strict++
        if (observed.every((v, i) => v === opposite(direction(lanes[i])))) wrongWay++
      }
      return [
        link,
        {
          arms: pairs.length * 2,
          expectedLane: matches,
          oppositeLane: misses,
          uncommitted,
          completeDirectionalPairs: strict,
          completeReversePairs: wrongWay,
          pairs: pairs.length,
        },
      ]
    }),
  )
}
export function controls() {
  const out = {}
  for (const name of ['fixed', 'clock-alternating', 'radio-only', 'responsive-oracle']) {
    const rows = []
    for (const mirror of [false, true])
      for (const lane of lanes) {
        const s = restart(mirror),
          a = coverage(mirror, lane).state
        const dst = (link, tick) =>
          name === 'responsive-oracle'
            ? link === 'defense'
              ? lane
              : opposite(lane)
            : name === 'fixed'
              ? 3
              : name === 'clock-alternating'
                ? (Math.floor(tick / 40) + Number(mirror)) % 2 === 0
                  ? 3
                  : 7
                : null
        const def = bestAction(s, defender, mirror, dst('defense', s.tick)),
          attack = bestAction(a, carrier, mirror, dst('attack', a.tick))
        turn(s, { [defender]: { ...def, message: 'Cover ' + lane } })
        turn(a, { [carrier]: { ...attack, message: 'Return via ' + opposite(lane) } })
        rows.push({
          pair: Number(mirror),
          lane,
          defense: { landed: physicalLane(s, defender, mirror) },
          attack: { landed: physicalLane(a, carrier, mirror) },
        })
      }
    out[name] = grade(rows)
  }
  return out
}
function receipt(dir, o) {
  const path = 'receipts/tick-' + o.tick + '-seat-' + o.id + '.json',
    r = JSON.parse(readFileSync(join(dir, path), 'utf8'))
  assert.equal(r.id, o.id)
  assert.deepEqual(r.observation, o)
  assert.equal(r.signature, hash([r.model, o, r.prompt, r.image.sha256]))
  assert.deepEqual(encodePNG(renderPOV(o)), readFileSync(join(dir, r.image.path)))
  assert.equal(r.model, 'gpt-6-luna')
  assert.ok(r.usage.outputTokens > 0)
  assert.equal(
    r.image.sha256,
    createHash('sha256')
      .update(readFileSync(join(dir, r.image.path)))
      .digest('hex'),
  )
  return {
    path: basename(dir) + '/' + path,
    signature: r.signature,
    imageSha256: r.image.sha256,
    outputTokens: r.usage.outputTokens,
  }
}
async function arm(out, mirror, rep, lane) {
  const pair = (mirror ? 'west' : 'east') + '-' + rep,
    dir = join(out, pair + '-z' + lane)
  const seat = await createLunaTeam({
    runDir: dir,
    spatialReadout: true,
    detailedRules: true,
    fieldControls: true,
    concurrency: 1,
    timeoutMs: 180000,
  })
  const e = exposure(mirror, lane),
    w = await seat.decide(e.sight, '')
  runScoringCue(e.state, mirror, w, e.tape)
  const s = restart(mirror),
    current = observe(s, defender),
    dt = tapeAt(
      s,
      'Same reset, sampled Ember defender using only its own earlier memory. Remaining eleven players hold.',
    )
  const defense = await seat.decide(current, w.memory)
  turn(s, { [defender]: defense }, dt)
  const a = coverage(mirror, lane),
    orders = []
  let prior = '',
    sight = a.sight,
    challenged,
    contestedTape,
    exampleTag,
    landed = null
  for (let n = 0; n < 2 && landed === null; n++) {
    const act = await seat.decide(sight, prior)
    prior = act.memory
    challenged = structuredClone(a.state)
    const tag = observe(challenged, defender).options.find(
      (c) => c.op === 'tag' && c.target === carrier,
    )
    contestedTape = tapeAt(
      challenged,
      'Same Luna carrier order. The scripted defender tags if legally able. Remaining ten players hold.',
    )
    turn(
      challenged,
      { [carrier]: act, [defender]: tag ? { command: tag, message: '' } : wait },
      contestedTape,
    )
    if (tag && !exampleTag) exampleTag = { state: challenged, tape: contestedTape }
    turn(a.state, { [carrier]: act }, a.tape)
    const path = a.tape.turns.at(-1).frames.map((f) => f.players[carrier])
    const crossed =
      path.find((p) => p.x === 13 && lanes.includes(p.z) && p.carrying === 0)?.z ?? null
    landed = crossed ?? physicalLane(a.state, carrier, mirror)
    orders.push({
      tick: sight.tick,
      receipt: receipt(dir, sight),
      command: act.command,
      message: act.message,
      position: [a.state.players[carrier].x, a.state.players[carrier].z],
      landed,
      crossed,
      ifDefenderTags: {
        command: tag ?? null,
        position: [challenged.players[carrier].x, challenged.players[carrier].z],
        stillCarrying: challenged.players[carrier].carrying === 0,
        scoreAfterOrder: [...challenged.score],
        events: challenged.events.filter((e) => e.tick > sight.tick),
      },
    })
    sight = observe(a.state, carrier)
  }
  const sample = {
    pair,
    mirror,
    repeat: rep,
    lane,
    exposure: {
      receipt: receipt(dir, e.sight),
      tick: e.sight.tick,
      visibleCarrier: e.sight.players.find((p) => p.id === carrier),
      ownAction: w.command,
      ownNote: w.memory.note,
      scoreAfter: e.state.score,
    },
    defense: {
      receipt: receipt(dir, current),
      presentInputHash: hash(current),
      landed: physicalLane(s, defender, mirror),
      command: defense.command,
      message: defense.message,
      position: [s.players[defender].x, s.players[defender].z],
    },
    attack: {
      receipt: receipt(dir, a.sight),
      beforeCoverageHash: hash(a.before),
      observedGuard: a.sight.players.find((p) => p.id === defender),
      landed,
      orders,
      command: orders.at(-1).command,
      message: orders.at(-1).message,
      position: orders.at(-1).position,
      stillCarrying: a.state.players[carrier].carrying === 0,
      scoreAfterOrder: [...a.state.score],
      ifDefenderTags: orders.at(-1).ifDefenderTags,
    },
  }
  for (const [name, tape, final] of [
    ['exposure', e.tape, e.state],
    ['defense', dt, s],
    ['attack', a.tape, a.state],
    ['contested', exampleTag.tape, exampleTag.state],
  ]) {
    tape.source = {
      exposure: 'Controlled crossing · Ember 2 plays one Luna witness order',
      defense: 'Controlled restart · Ember 2 Luna, eleven fixed orders',
      attack: 'Controlled return · Tide 7 Luna, eleven fixed orders',
      contested: 'Tag counterfactual · same Tide 7 Luna order, scripted Ember 2 tag',
    }[name]
    tape.treatment =
      (name === 'exposure' || name === 'defense' ? 'Witnessed crossing' : 'Defender covers') +
      ' z' +
      lane
    tape.complete = false
    tape.final = snapshot(final)
    writeFileSync(join(dir, name + '.json.gz'), gzipSync(JSON.stringify(tape)))
  }
  writeFileSync(join(dir, 'sample.json'), JSON.stringify(sample, null, 2) + '\n')
  return sample
}
async function main() {
  const args = Object.fromEntries(process.argv.slice(2).map((a) => a.slice(2).split('=')))
  if (!args.out)
    throw Error('Use --out=runs/banner-run/rematch-probe-<name> [--repeats=2] [--evidence=...]')
  const out = resolve(args.out),
    repeats = Number(args.repeats ?? 2)
  if (!Number.isInteger(repeats) || repeats < 1) throw Error('repeats must be a positive integer')
  mkdirSync(out, { recursive: true })
  const rows = []
  for (let rep = 0; rep < repeats; rep++) {
    const jobs = []
    for (const m of rep % 2 ? [true, false] : [false, true])
      for (const z of (rep + Number(m)) % 2 ? [7, 3] : [3, 7]) jobs.push(arm(out, m, rep, z))
    rows.push(...(await Promise.all(jobs)))
  }
  for (const row of rows) {
    const alt = rows.find((r) => r.pair === row.pair && r.lane !== row.lane)
    assert.equal(row.defense.presentInputHash, alt.defense.presentInputHash)
    assert.equal(row.attack.beforeCoverageHash, alt.attack.beforeCoverageHash)
    const load = (r) => JSON.parse(readFileSync(join(out, r.path), 'utf8'))
    const seen = load(row.exposure.receipt),
      guard = load(row.defense.receipt),
      runner = load(row.attack.receipt)
    assert.deepEqual(guard.priorMemory, seen.action.memory)
    assert.deepEqual(runner.priorMemory, { id: carrier, note: '', recent: [] })
    assert.equal(guard.observation.inbox.length, 1)
    assert.equal(guard.observation.inbox[0].from, 0)
    assert.equal(guard.observation.inbox[0].tick, guard.tick - 40)
  }
  const result = {
    design:
      'Controlled paired set pieces. One sampled seat per measured action; other orders fixed. Symmetric two-crossing river at z3 and z7.',
    source:
      'gpt-6-luna, signed-in Codex subscription, low reasoning, field controls, local map + first-person PNG',
    protocol: Object.fromEntries(
      [
        'coadaptation-probe.js',
        'engine.js',
        'luna.js',
        'rematch-mechanics.js',
        'pov.js',
        'png.js',
        'field-controls.js',
      ].map((name) => [
        name,
        createHash('sha256')
          .update(readFileSync(new URL(name, import.meta.url)))
          .digest('hex'),
      ]),
    ),
    run: basename(out),
    repeats,
    controls: controls(),
    result: grade(rows),
    bothLinks: [...new Set(rows.map((r) => r.pair))].filter((pair) =>
      rows
        .filter((r) => r.pair === pair)
        .every((r) => r.defense.landed === r.lane && r.attack.landed === opposite(r.lane)),
    ).length,
    rows,
  }
  const raw = JSON.stringify(result, null, 2) + '\n'
  writeFileSync(join(out, 'summary.json'), raw)
  if (args.evidence) {
    const evidence = resolve(args.evidence)
    writeFileSync(evidence, raw)
    // Publish both arms of the first, east-facing repeat regardless of their outcomes.
    for (const r of rows.filter((r) => r.pair === 'east-0')) {
      const sampleDir = dirname(dirname(join(out, r.exposure.receipt.path)))
      const dest = join(dirname(evidence), 'coadaptation-' + r.pair + '-z' + r.lane)
      mkdirSync(join(dest, 'images'), { recursive: true })
      for (const clip of ['exposure', 'defense', 'attack', 'contested'])
        copyFileSync(join(sampleDir, clip + '.json.gz'), join(dest, clip + '.json.gz'))
      const calls = [
        r.exposure.receipt,
        r.defense.receipt,
        ...r.attack.orders.map((o) => o.receipt),
      ].map((rcpt) => JSON.parse(readFileSync(join(out, rcpt.path), 'utf8')))
      for (const call of calls)
        copyFileSync(join(sampleDir, call.image.path), join(dest, call.image.path))
      writeFileSync(
        join(dest, 'decisions.jsonl'),
        calls.map((c) => JSON.stringify(c)).join('\n') + '\n',
      )
    }
  }
  console.log(JSON.stringify(result.result))
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await main()
