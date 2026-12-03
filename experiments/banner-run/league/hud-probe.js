import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { resolve, join, basename, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createLunaTeam, lunaPrompt } from './luna.js'
import { fieldChart, fieldChartWithRoutes } from './field-chart.js'
import { coverage, physicalLane } from './coadaptation-probe.js'
import { gzipSync } from 'node:zlib'
import { advance, observe, snapshot } from './engine.js'
import { renderPOV } from './pov.js'
import { encodePNG } from './png.js'
const digest = (value) => createHash('sha256').update(value).digest('hex')
const signed = (v) => digest(JSON.stringify(v))
const camp = [
  { mirror: false, lane: 3 },
  { mirror: true, lane: 7 },
  { mirror: true, lane: 3 },
  { mirror: false, lane: 7 },
]
const fields = { spatialReadout: true, detailedRules: true, fieldControls: true }
function order(s, action, tag = null, frames) {
  advance(
    s,
    s.players.map((p) =>
      p.id === 7 ? action : { command: p.id === 2 && tag ? tag : { op: 'wait' }, message: '' },
    ),
    frames ? (f) => frames.push(f) : undefined,
  )
}
export async function sample(root, c, hud, routePreview = false) {
  const display = routePreview ? fieldChartWithRoutes : fieldChart
  const { mirror, lane } = c,
    pair = (mirror ? 'west' : 'east') + '-z' + lane
  const name = pair + '-' + (routePreview ? 'routes' : hud ? 'chart' : 'stock'),
    dir = join(root, name)
  const seat = await createLunaTeam({
    runDir: dir,
    ...fields,
    reasoningEffort: 'low',
    concurrency: 1,
    timeoutMs: 300000,
    observationPanel: hud ? display : undefined,
  })
  const a = coverage(mirror, lane),
    s = a.state,
    turns = []
  let mem = '',
    landed = null
  assert.equal(s.seed, 113)
  for (let i = 0; i < 2 && landed === null; i++) {
    const o = observe(s, 7),
      act = await seat.decide(o, mem)
    const receiptPath = 'receipts/tick-' + o.tick + '-seat-7.json',
      r = JSON.parse(readFileSync(join(dir, receiptPath), 'utf8'))
    const base = lunaPrompt(o, r.priorMemory, fields),
      panel = display(o)
    assert.equal(r.prompt, hud ? base + '\n' + panel : base)
    assert.equal(r.model, 'gpt-6-luna')
    assert.equal(r.reasoningEffort, 'low')
    assert.deepEqual(r.observation, o)
    assert.deepEqual(r.action, act)
    assert.equal(r.signature, signed([r.model, o, r.prompt, r.image.sha256]))
    assert.deepEqual(encodePNG(renderPOV(o)), readFileSync(join(dir, r.image.path)))
    const snapshot = structuredClone(s),
      tag = observe(snapshot, 2).options.find((q) => q.op === 'tag' && q.target === 7)
    order(snapshot, act, tag)
    const frames = []
    order(s, act, undefined, frames)
    const crossing = frames.find(
      (f) =>
        f.players[7].x === 13 && [3, 7].includes(f.players[7].z) && f.players[7].carrying === 0,
    )
    landed = crossing?.players[7].z ?? physicalLane(s, 7, mirror)
    turns.push({
      tick: o.tick,
      receipt: name + '/' + receiptPath,
      observation: signed(o),
      basePrompt: digest(base),
      chartSha256: hud ? digest(panel) : null,
      image: r.image.sha256,
      outputTokens: r.usage.outputTokens,
      inputTokens: r.usage.inputTokens,
      action: act.command,
      message: act.message,
      position: [s.players[7].x, s.players[7].z],
      landed,
      crossed: crossing?.players[7].z ?? null,
      legalGo: o.options.filter((q) => q.op === 'go').length,
      ifTag: {
        legallyAvailable: !!tag,
        retained: snapshot.players[7].carrying === 0,
        events: snapshot.events.filter((e) => e.tick > o.tick),
      },
      stillCarrying: s.players[7].carrying === 0,
    })
    mem = act.memory
  }
  return {
    pair,
    mirror,
    guardLane: lane,
    hud,
    routePreview,
    turns,
    landed,
    openRoute: landed === 10 - lane,
  }
}
export function compare(rows) {
  const by = (want) => rows.filter((r) => r.hud === want)
  for (const r of by(false)) {
    const other = by(true).find((v) => v.pair === r.pair)
    assert.ok(other)
    for (const k of ['tick', 'observation', 'basePrompt', 'image', 'legalGo'])
      assert.deepEqual(r.turns[0][k], other.turns[0][k])
  }
  return Object.fromEntries(
    [false, true].map((hud) => {
      const rs = by(hud)
      return [
        hud ? 'chart' : 'stock',
        {
          arms: rs.length,
          openRoute: rs.filter((r) => r.openRoute).length,
          coveredRoute: rs.filter((r) => r.landed === r.guardLane).length,
          neither: rs.filter((r) => r.landed === null).length,
          actuallyCrossed: rs.filter((r) => r.turns.some((t) => t.crossed !== null)).length,
          retainIfTaggedOnFirstOrder: rs.filter((r) => r.turns[0].ifTag.retained).length,
          bothCoverageArmsCorrect: [false, true].filter(
            (m) =>
              rs.filter((r) => r.mirror === m).length === 2 &&
              rs.filter((r) => r.mirror === m).every((r) => r.openRoute),
          ).length,
        },
      ]
    }),
  )
}
// Render both policies for the selected south-guard case, with the stock decision receipts intact.
function exportComparison(directory, root, row) {
  const name = row.pair + '-' + (row.hud ? 'chart' : 'stock'),
    dest = join(directory, 'hud-' + name)
  mkdirSync(join(dest, 'images'), { recursive: true })
  const calls = row.turns.map((t) => JSON.parse(readFileSync(join(root, t.receipt), 'utf8')))
  writeFileSync(
    join(dest, 'decisions.jsonl'),
    calls.map((r) => JSON.stringify(r)).join('\n') + '\n',
  )
  for (const r of calls) copyFileSync(join(root, name, r.image.path), join(dest, r.image.path))
  for (const contested of [false, true]) {
    const { state } = coverage(row.mirror, row.guardLane)
    const tape = {
      version: 1,
      seed: state.seed,
      startTick: state.tick,
      source:
        'Controlled carrier · Luna ' +
        (row.hud ? 'with coordinate chart' : 'stock') +
        ' · ' +
        (contested ? 'scripted tag' : 'defender holds'),
      treatment: row.hud ? 'Coordinate chart' : 'Stock controls',
      initial: snapshot(state),
      turns: [],
    }
    for (const [i, r] of calls.entries()) {
      if (contested && i) break
      const tick = state.tick,
        observations = state.players.map((p) => observe(state, p.id)),
        frames = []
      assert.deepEqual(observations[7], r.observation)
      const tag = contested
        ? observations[2].options.find((c) => c.op === 'tag' && c.target === 7)
        : null
      if (contested) assert.ok(tag)
      const actions = state.players.map((p) =>
        p.id === 7 ? r.action : { command: p.id === 2 && tag ? tag : { op: 'wait' }, message: '' },
      )
      const memory = state.players.map((p) => (p.id === 7 ? r.priorMemory : ''))
      const checkpoint = signed({ state, memory })
      advance(state, actions, (f) => frames.push(f))
      tape.turns.push({ tick, observations, actions, frames, checkpoint })
      if (contested) assert.equal(state.players[7].carrying === 0, row.turns[i].ifTag.retained)
      else assert.deepEqual([state.players[7].x, state.players[7].z], row.turns[i].position)
    }
    tape.complete = false
    tape.final = snapshot(state)
    writeFileSync(
      join(dest, contested ? 'tag.json.gz' : 'run.json.gz'),
      gzipSync(JSON.stringify(tape)),
    )
  }
}
async function main() {
  const opts = Object.fromEntries(process.argv.slice(2).map((v) => v.slice(2).split('=')))
  if (!opts.out) throw Error('Supply --out=runs/banner-run/rematch-probe-hud')
  const out = resolve(opts.out)
  mkdirSync(out, { recursive: true })
  const design = {
    seed: 113,
    cases: camp,
    effort: 'low',
    model: 'gpt-6-luna',
    maxOrders: 2,
    maxConcurrentRequests: 2,
    primary:
      'Reach the surveyed open bank/bridge or cross the river via the open lane within two actual orders; same physical criterion as coadaptation-probe. A pair counts only if both guarded lanes prompt the open route. Primary possession measure is the same legal tag on the first order.',
    manipulation:
      'Identical stock prompt and PNG; chart arm additionally receives a co-registered coordinate chart of previously admitted cells, actors, flags, and every legal go destination.',
  }
  writeFileSync(join(out, 'design.json'), JSON.stringify(design, null, 2) + '\n')
  const rows = []
  for (const [i, c] of camp.entries()) {
    const order = i % 2 ? [true, false] : [false, true]
    const outcomes = await Promise.allSettled(order.map((t) => sample(out, c, t)))
    if (outcomes.some((o) => o.status === 'rejected'))
      throw outcomes.find((o) => o.status === 'rejected').reason
    rows.push(...outcomes.map((o) => o.value))
    writeFileSync(join(out, 'completed-cases.json'), JSON.stringify(rows, null, 2) + '\n')
  }
  const protocol = Object.fromEntries(
    [
      'field-chart.js',
      'hud-probe.js',
      'engine.js',
      'rematch-mechanics.js',
      'coadaptation-probe.js',
      'luna.js',
      'pov.js',
      'png.js',
      'field-controls.js',
    ].map((name) => [name, digest(readFileSync(new URL(name, import.meta.url)))]),
  )
  const summary = { run: basename(out), design, protocol, result: compare(rows), rows }
  const raw = JSON.stringify(summary, null, 2) + '\n'
  writeFileSync(join(out, 'summary.json'), raw)
  if (opts.evidence) {
    const location = resolve(opts.evidence)
    mkdirSync(dirname(location), { recursive: true })
    writeFileSync(location, raw)
    for (const row of rows.filter((r) => r.mirror && r.guardLane === 7))
      exportComparison(dirname(location), out, row)
  }
  console.log(JSON.stringify(summary.result))
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await main()
