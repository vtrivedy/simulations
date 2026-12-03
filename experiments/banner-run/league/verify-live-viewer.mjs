import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { gzipSync, gunzipSync } from 'node:zlib'
const base = process.argv[2] ?? 'http://127.0.0.1:4191/banner-run/league/'
const directory = 'experiments/banner-run/league'
const out = process.argv[3] ?? directory + '/evidence/rematch-viewer/live'
const runDir = process.argv[4] ?? 'runs/banner-run/luna-alpha'
await mkdir(out, { recursive: true })
const r = JSON.parse(gunzipSync(await readFile(runDir + '/match.json.gz')))
assert.ok(r.turns.length >= 5 && r.initial.tick === 0)
const rows = (await readFile(runDir + '/decisions.jsonl', 'utf8'))
  .trimEnd()
  .split('\n')
  .map(JSON.parse)
  .filter((row) => row.ok && row.tick < 200)
for (const row of rows)
  row.image.pngBase64 = (await readFile(runDir + '/' + row.image.path)).toString('base64')
const journal = gzipSync(rows.map((row) => JSON.stringify(row)).join('\n'))
const file = 'evidence/rematch/live/rematch-base.json.gz',
  j = 'evidence/rematch/live/rematch-base-journal.jsonl.gz'
let revision = 0,
  state = 'queued',
  phase = 'play',
  received = 0,
  terminal = false,
  durable = false,
  queries = 0,
  files = 0,
  journals = 0
const b = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const p = await b.newPage({ viewport: { width: 1280, height: 840 } })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.addInitScript(() => {
    const decode = window.createImageBitmap.bind(window)
    window.createImageBitmap = async (...args) => {
      const bitmap = await decode(...args)
      if (window.holdNextDecode) {
        window.holdNextDecode = false
        await new Promise((resolve) => (window.releaseDecode = resolve))
      }
      return bitmap
    }
    const timer = window.setTimeout
    window.setTimeout = (f, ms, ...a) => timer(f, ms === 4000 ? 150 : ms, ...a)
  })
  await p.route('**/rematch-base-status.json', (route) => {
    queries++
    return route.fulfill({
      json: {
        tick: 40 * revision,
        complete: terminal,
        revision,
        archivePending: terminal && !durable,
        file: revision ? (durable ? 'evidence/matches/rematch-base.json.gz' : file) : null,
        journal: revision ? j : null,
        state,
        phase,
        received,
        needed: 12,
      },
    })
  })
  await p.route('**/rematch-base.json.gz*', (route) => {
    files++
    const n = +new URL(route.request().url()).searchParams.get('revision')
    const turns = r.turns.slice(0, n)
    return route.fulfill({
      contentType: 'application/octet-stream',
      body: gzipSync(JSON.stringify({ ...r, turns, final: turns.at(-1).frames.at(-1) })),
    })
  })
  await p.route('**/rematch-base-journal.jsonl.gz*', (route) => {
    journals++
    return route.fulfill({ contentType: 'application/octet-stream', body: journal })
  })
  await p.route('**/library.json', async (route) => {
    if (!durable) return route.continue()
    return route.fulfill({json:{matches:[{file:'evidence/matches/rematch-base.json.gz', label:'Published archive', moments:[{tick:40,seat:2,label:'Committed example'}]}]}})
  })
  await p.goto(base + '?live=rematch-base#seat=7&camera=seat')
  const waitTime = async (t) =>
    p.waitForFunction((n) => +document.querySelector('#timeline').value === n, t)
  const waitMax = async (t) =>
    p.waitForFunction((n) => +document.querySelector('#timeline').max === n, t)
  const img = async () =>
    p.waitForFunction(() => document.querySelector('#pov').dataset.source === 'attachment')
  const current = () =>
    p.evaluate(() => ({
      time: +document.querySelector('#timeline').value,
      latest: +document.querySelector('#timeline').max,
      seat: document.querySelector('#name').textContent,
      camera: document.querySelector('#camera').value,
      playing: document.querySelector('#play').textContent,
      follow: document.querySelector('#follow').getAttribute('aria-pressed'),
      title: document.querySelector('#liveTitle').textContent,
    }))
  const includes = (needle) =>
    p.waitForFunction((s) => document.querySelector('#liveStatus').textContent.includes(s), needle)
  await includes('Queued for the model runner')
  const queued = {
    label: await p.locator('#liveStatus').innerText(),
    pitchVisible: await p.locator('#studio').isVisible(),
    files,
    journals,
  }
  assert.deepEqual([queued.pitchVisible, files, journals], [false, 0, 0])
  state = 'playing'
  received = 8
  await includes('8 of 12 orders recorded')
  assert.match(await p.locator('#liveStatus').innerText(), /game clock paused/)
  assert.deepEqual([files, journals], [0, 0])
  revision = 1
  received = 0
  await waitMax(40)
  await waitTime(40)
  await img()
  let first = await current()
  assert.equal(first.camera, 'seat')
  assert.equal(first.seat, 'Tide 7')
  await p.evaluate(() => (window.holdNextDecode = true))
  await p.locator('button[data-id="6"]').click()
  await p.waitForFunction(() => typeof window.releaseDecode === 'function')
  await p.locator('button[data-id="9"]').click()
  await img()
  const expected = await p.locator('#pov').evaluate((c) => c.toDataURL())
  await p.evaluate(() => window.releaseDecode())
  await p.evaluate(() => new Promise(requestAnimationFrame))
  const rapidSwitch = await p
    .locator('#pov')
    .evaluate((c, value) => c.dataset.seat === '9' && c.toDataURL() === value, expected)
  assert.ok(rapidSwitch)
  await p.locator('button[data-id="7"]').click()
  await img()
  phase = 'halftime'
  received = 8
  await includes('8 of 12 halftime notes recorded')
  const writing = await p.locator('#liveStatus').innerText()
  state = 'paused'
  await includes('Model runner paused')
  const stopped = await p.locator('#liveStatus').innerText()
  state = 'queued'
  await includes('Queued for the model runner')
  assert.equal(await p.locator('#timeline').inputValue(), '40')
  state = 'playing'
  phase = 'play'
  received = 4
  await includes('4 of 12 orders recorded')
  const progress = {
    writing,
    stopped,
    playing: await p.locator('#liveStatus').innerText(),
    files,
    journals,
  }
  assert.deepEqual([files, journals], [1, 1])
  const starting = queries
  for (let i = 0; queries < starting + 3 && i < 30; i++) await new Promise((q) => setTimeout(q, 50))
  assert.ok(queries >= starting + 3)
  const unchanged = {
    revision,
    queries: queries - starting,
    replayDownloads: files,
    journalDownloads: journals,
  }
  assert.equal(files, 1)
  assert.equal(journals, 1)
  revision = 2
  await waitMax(80)
  await waitTime(80)
  const edge = await current()
  assert.equal(edge.playing, 'Play')
  assert.equal(edge.follow, 'true')
  await p.locator('#timeline').fill('21')
  await img()
  const previousDownloads = journals
  revision = 3
  await waitMax(120)
  assert.equal((await current()).time, 21)
  assert.equal(journals, previousDownloads)
  const pausedReview = await current()
  assert.equal(pausedReview.seat, 'Tide 7')
  assert.equal(pausedReview.camera, 'seat')
  assert.equal(pausedReview.playing, 'Play')
  assert.equal(pausedReview.follow, 'false')
  await p.locator('#play').click()
  revision = 4
  await waitMax(160)
  const playingReview = await current()
  assert.equal(playingReview.playing, 'Pause')
  assert.ok(playingReview.time < 120 && playingReview.time >= 21)
  await p.locator('#play').click()
  await p.locator('#follow').click()
  await waitTime(160)
  revision = 5
  terminal = true
  await waitMax(200)
  await waitTime(200)
  await img()
  const end = await current()
  assert.match(end.title, /Full time/)
  assert.ok(!(await p.locator('#follow').isVisible()))
  assert.equal(end.camera, 'seat')
  assert.equal(end.seat, 'Tide 7')
  const rawDownloads = files
  const pendingQueries = queries
  await p.waitForTimeout(450)
  assert(queries > pendingQueries)
  assert.equal(files, rawDownloads)
  durable = true
  await p.locator('#camera').selectOption('world')
  await p.getByRole('button', { name: /Committed example/ }).waitFor()
  assert.equal(files, rawDownloads + 1)
  await p.getByRole('button', { name: /Committed example/ }).click()
  const verifiedArchive = await current()
  assert.equal(verifiedArchive.seat,'Ember 2')
  assert.equal(verifiedArchive.time,40)
  await p.screenshot({ path: out + '/terminal.png', fullPage: true })
  const report = {
    source:
      'Incremental HTTP feed assembled from five complete legacy Luna decisions. The original seat PNGs were bundled from the archived adapter journal. The polling clock was accelerated in the test.',
    queued,
    progress,
    first,
    unchanged,
    rapidSwitch,
    edge,
    pausedReview,
    playingReview,
    end,
    verifiedArchive,
    errors,
  }
  assert.deepEqual(errors, [])
  await writeFile(out + '/control.json', JSON.stringify(report, null, 2) + '\n')
  console.log(report)
} finally {
  await b.close()
}
