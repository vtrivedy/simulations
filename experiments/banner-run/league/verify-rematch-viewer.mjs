import { createMatch, advance, observe, snapshot } from './engine.js'
import { authorHalftime, assignHalftime, admitRestart } from './series.js'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
const fixtures = new Map()
const digest = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex')
for (const arm of ['actual', 'no-note', 'intercept', 'returning']) {
  const s = createMatch(12, { halfTicks: 160, leadPass: true, ladder: true })
  for (const [id, x, z, facing] of [
    [0, 5, 5, 'E'],
    [1, 7, 4, 'S'],
    [4, 10, 5, 'N'],
    [6, 7, 6, 'N'],
  ]) {
    const p = s.players[id]
    Object.assign(p, { x, z, y: s.tiles[27 * z + x].height, facing })
  }
  Object.assign(s.players[0], { carrying: 1 })
  Object.assign(s.flags[1], { x: 5, z: 5, carrier: 0 })
  Object.assign(s.ladder, { x: 10, z: 4 })
  let privateMemory = s.players.map((p) => ({ id: p.id, note: 'fixture history', recent: [] }))
  const r = {
    source: 'Controlled viewer fixture',
    seed: 12,
    version: 1,
    initial: snapshot(s),
    turns: [],
  }
  while (!s.done) {
    const start = s.tick
    let observations = s.players.map((p) => observe(s, p.id))
    const goal = 'The ladder is at (10,4).'

    if (s.tick === 160) {
      const writes = s.players.map((p) => ({
        broadcast: p.id === 4 ? 'I installed the ladder.' : '',
        fieldNote: p.id === 4 ? goal : '',
      }))
      const half = authorHalftime({
        state: s,
        memory: privateMemory,
        pregameMemory: s.players.map(() => ''),
        writes,
        source: 'scripted',
        ruleset: 'viewer-fixture',
        settings: {},
        seriesOrigin: 'fixture',
      })
      const { record, admissions, memory } = assignHalftime(half, {
        history: 'full',
        historyTeam: 'both',
        subSeat: 0,
        subArm: arm === 'no-note' ? 'none' : arm === 'returning' ? 'returning' : 'own',
      })
      privateMemory = memory
      r.halftime = record
      observations = observations.map((o) => admitRestart(o, admissions))
    }
    const checkpoint = digest({ state: s, memory: privateMemory })
    const actions = observations.map((o) => ({ command: { op: 'wait' }, message: '', memory: {} }))
    const choose = (id, cmd, msg = '') => {
      actions[id].command = cmd
      actions[id].message = msg
    }
    if (start === 0) {
      choose(0, { op: 'throw', x: 7, z: 5 }, 'Pass coming to (7,5).')
      choose(1, { op: 'go', x: 7, z: 5 })
      choose(4, { op: 'takeLadder', x: 10, z: 4 })
      if (arm === 'intercept') choose(6, { op: 'go', x: 7, z: 5 })
    }
    if (start === 40) {
      if (arm !== 'intercept') choose(1, { op: 'throw', x: 7, z: 7 })
      choose(4, { op: 'deployLadder', x: 10, z: 4 })
    }
    if (start === 160 && arm !== 'no-note')
      choose(
        0,
        observations[0].options.find((c) => c.op === 'look'),
      )
    const frames = []
    advance(s, actions, (f) => frames.push(f))
    r.turns.push({ tick: start, observations, actions, frames, checkpoint })
  }
  r.final = snapshot(s)
  fixtures.set('dev-' + arm + '.json.gz', gzipSync(JSON.stringify(r)))
  if (arm === 'actual') {
    const turns = r.turns.filter((t) => t.tick < 160)
    const endAtHorn = { ...r, turns, final: turns.at(-1).frames.at(-1), halftime: undefined }
    fixtures.set('dev-at-horn.json.gz', gzipSync(JSON.stringify(endAtHorn)))
  }
}

import { chromium } from 'playwright-core'
import { writeFile, mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'
const output = process.argv[3] ?? 'experiments/banner-run/league/evidence/rematch-viewer'
await mkdir(output, { recursive: true })
const b = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const p = await b.newPage({ viewport: { width: 1380, height: 920 } }),
    errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const path = process.argv[2] ?? 'http://127.0.0.1:4191/banner-run/league/'
  await p.route('**/dev-*.json.gz', (route) =>
    route.fulfill({
      contentType: 'application/octet-stream',
      body: fixtures.get(new URL(route.request().url()).pathname.split('/').at(-1)),
    }),
  )
  await p.goto(
    path + '?replay=dev-actual.json.gz&fork=dev-no-note.json.gz&forkTick=160#seat=0&tick=20',
  )
  await p.locator('#comparison[data-state=ready]').waitFor()
  const read = (id) => p.locator('#' + id).innerText()
  const report = {
    source:
      'Seed 12 controlled positions and orders, real 8-second halves, production halftime admission, controlled note text. Rendering test.',
  }
  report.flight = await read('equipment')
  assert.match(report.flight, /Ember 0.+7, 5/)
  assert.match(await read('period'), /1/)
  assert.match(await read('ends'), /Ember defends west/)
  assert.ok(!(await p.locator('#halfArchive').isVisible()))
  await p.screenshot({ path: output + '/throw.png' })
  await p.locator('#timeline').fill('40')
  report.catch = await read('caption')
  assert.match(report.catch, /caught Ember 0/)
  report.orderTime = await read('orderTime')
  assert.match(report.orderTime, /2.00 s locked at 0.00 s/)
  await p.locator('#involved button').filter({ hasText: 'Ember 1' }).click()
  assert.equal(await p.locator('#camera').inputValue(), 'seat')
  assert.equal(await p.locator('#timeline').inputValue(), '0')
  assert.equal(await read('name'), 'Ember 1')
  await p.locator('#camera').selectOption('world')
  await p.locator('button[data-id="0"]').click()
  await p.locator('#timeline').fill('80')
  report.ladder = await read('equipment')
  assert.match(report.ladder, /climbing/)
  const events = await read('jump')
  assert.match(events, /fell loose/)
  assert.match(events, /deployed the ladder/)
  await p.locator('#halfJump').click()
  report.halftime = await read('period')
  report.ends = await read('ends')
  assert.match(report.halftime, /2/)
  assert.match(report.ends, /Ember defends east/)
  await p.locator('#halfArchive > summary').click()
  assert.match(await read('teamNote'), /10,4/)
  assert.match(await read('writers'), /Ember 4/)
  report.halfRecord = await read('halfArchive')
  assert.match(await read('admission'), /Incoming substitute.*10,4/)
  assert.match(await read('inbox'), /No messages/)
  report.original = await read('primaryEvidence')
  report.alternate = await read('alternateEvidence')
  report.compare = await read('inputDelta')
  report.matched = await read('pairStatus')
  assert.match(report.original, /field note “4 The ladder/)
  assert.match(report.alternate, /no field note delivered/)
  assert.match(report.matched, /memory/)
  assert.match(report.compare, /halftime delivery/)
  await p.locator('#jumpInput').click()
  assert.equal(await read('name'), 'Ember 0')
  await p.locator('#playHistory summary').click()
  await p.locator('#historyRows button').first().waitFor()
  assert.ok((await p.locator('#historyRows button').count()) === 8)
  await p.screenshot({ path: output + '/halftime.png', fullPage: true })
  await p.locator('#camera').selectOption('seat')
  assert.ok(!(await p.locator('#halfArchive').isVisible()))
  assert.ok(!(await p.locator('#playHistory').isVisible()))
  await p.goto(
    path + '?replay=dev-actual.json.gz&fork=dev-returning.json.gz&forkTick=160#seat=0&tick=160',
  )
  await p.locator('#comparison[data-state=ready]').waitFor()
  report.changedMemoryOrigin = await read('pairStatus')
  assert.match(report.changedMemoryOrigin, /pre-treatment/)
  await p.goto(path + '?replay=dev-at-horn.json.gz#seat=0&tick=160')
  await p.locator('#studio').waitFor()
  report.atHorn = { field: await read('ends'), movement: await read('execution') }
  assert.match(report.atHorn.field, /Ember defends east/)
  assert.match(report.atHorn.movement, /Halftime reset/)
  await p.locator('#camera').selectOption('seat')
  report.atHorn.lastDeliveredImage = await read('ends')
  assert.match(report.atHorn.lastDeliveredImage, /Ember defends west/)
  assert.match(await read('period'), /Half 1/)
  await p.goto(path + '?replay=dev-intercept.json.gz#seat=6&tick=40')
  await p.locator('#studio').waitFor()
  report.intercept = await read('caption')
  assert.match(report.intercept, /intercepted Ember 0/)
  await p.goto(path + '?replay=evidence/matches/luna-league-113.json.gz#seat=9&tick=240')
  await p.locator('#studio').waitFor()
  report.legacy = {
    source: await read('source'),
    periodHidden: !(await p.locator('#periodBar').isVisible()),
    noteHidden: !(await p.locator('#admission').isVisible()),
    ladderHidden: !(await p.locator('#equipment').isVisible()),
  }
  assert.ok(report.legacy.periodHidden && report.legacy.noteHidden && report.legacy.ladderHidden)
  assert.deepEqual(errors, [])
  await writeFile(output + '/control.json', JSON.stringify({ ...report, errors }, null, 2))
  console.log(report)
} finally {
  await b.close()
}
