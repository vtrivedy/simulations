import { chromium } from 'playwright-core'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { gzipSync, gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
const [
  base = 'http://127.0.0.1:4191/banner-run/league/',
  out = 'experiments/banner-run/league/evidence/rematch-viewer/huddle',
  run = 'runs/banner-run/rematch-base',
] = process.argv.slice(2)
await mkdir(out, { recursive: true })
const clip = 'evidence/matches/rematch-ends-clip.json.gz',
  evidence = 'experiments/banner-run/league/'
const archive = JSON.parse(gunzipSync(await readFile(evidence + clip))).halftime
const actual = new Map(
  (await readFile(run + '/halftime-decisions.jsonl', 'utf8'))
    .trimEnd()
    .split('\n')
    .map(JSON.parse)
    .filter((r) => r.ok)
    .map((r) => [r.id, r]),
)
assert.equal(actual.size, 12)
const b = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const p = await b.newPage({ viewport: { width: 1430, height: 940 } })
  const report = { source: clip, archive: archive.archiveId, writers: [], errors: [] }
  p.on('pageerror', (e) => report.errors.push(e.message))
  let huddleDownloads = 0
  p.on('request', (r) => {
    if (r.url().includes('rematch-ends-clip-huddle.jsonl.gz')) huddleDownloads++
  })
  const open = async (url) => {
    await p.goto('about:blank')
    await p.goto(base + url)
    await p.locator('#halfArchive > summary').click()
    await p.locator('#huddle > summary').click()
  }
  await p.goto(base + '?replay=' + clip + '#seat=2&tick=1200')
  await p.locator('#studio').waitFor()
  assert.equal(await p.locator('#camera').inputValue(), 'world')
  assert.equal(huddleDownloads, 0)
  await p.locator('#halfArchive > summary').click()
  assert.equal(huddleDownloads, 0)
  await p.locator('#huddle > summary').click()
  const ready = async (id) =>
    p.waitForFunction(
      (i) =>
        !document.querySelector('#huddleResult').hidden &&
        document.querySelector('#huddleImage').dataset.seat === String(i),
      id,
    )
  await ready(2)
  for (const id of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) {
    if (id === 6) await p.locator('button[data-id="6"]').click()
    await p.locator('#huddleWriter').selectOption(String(id))
    await ready(id)
    const r = actual.get(id)
    assert.deepEqual(JSON.parse(await p.locator('#huddlePrior').textContent()), r.priorMemory)
    assert.equal(await p.locator('#huddleBroadcast').textContent(), r.action.broadcast || 'Silent')
    assert.equal(await p.locator('#huddleFieldNote').textContent(), r.action.fieldNote || 'Empty')
    const exchange = await p.locator('#huddleExchange').textContent()
    assert(exchange.includes(r.acceptedPrompt ?? r.prompt))
    assert(exchange.includes(JSON.stringify(r.response, null, 2)))
    const png = await readFile(run + '/' + r.image.path)
    const pixels = await p.locator('#huddleImage').evaluate(async (c, encoded) => {
      const buf = Uint8Array.from(atob(encoded), (v) => v.charCodeAt(0)),
        bmp = await createImageBitmap(new Blob([buf], { type: 'image/png' })),
        ref = new OffscreenCanvas(bmp.width, bmp.height)
      ref.getContext('2d').drawImage(bmp, 0, 0)
      const original = ref.getContext('2d').getImageData(0, 0, bmp.width, bmp.height).data
      const pixels = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      return original.length === pixels.length && original.every((v, k) => pixels[k] === v)
    }, png.toString('base64'))
    assert(pixels)
    assert.equal(await p.locator('#timeline').inputValue(), '1200')
    assert.equal(await p.locator('#camera').inputValue(), 'world')
    report.writers.push({
      id,
      imageSHA256: r.image.sha256,
      pixels,
      priorAndPromptAndReturnedWritingMatch: true,
    })
  }
  assert.equal(huddleDownloads, 1)
  const deep = await p.locator('#huddleLink').getAttribute('href')
  report.deepLink = deep
  await p.goto('about:blank')
  await p.goto(deep)
  await ready(11)
  assert.equal(await p.locator('#camera').inputValue(), 'world')
  await p.locator('button[data-id="2"]').click()
  await ready(2)
  await p.locator('#huddle').screenshot({ path: out + '/desktop.png' })
  await p.locator('#camera').selectOption('seat')
  assert(!(await p.locator('#halfArchive').isVisible()))
  await p.locator('#modelInput > summary').click()
  await p.waitForFunction(() =>
    document.querySelector('#receipt').textContent.includes('image SHA-256'),
  )
  const movement = JSON.parse(await p.locator('#json').textContent()),
    motorText = await p.locator('#receipt').textContent()
  assert.equal(movement.tick, actual.get(2).tick)
  assert(
    movement.phase !== 'halftime-writing' && movement.inbox.some((m) => m.phase === 'halftime'),
  )
  assert(!motorText.includes(actual.get(2).prompt))
  report.atTheSameTick = {
    writingPhase: actual.get(2).observation.phase,
    movementAdmission: movement.halftime,
    movementPhaseMessages: movement.inbox.filter((m) => m.phase === 'halftime').length,
    distinctPrompts: true,
  }
  await p.setViewportSize({ width: 390, height: 844 })
  await p.locator('#camera').selectOption('world')
  await p.locator('#huddleWriter').selectOption('4')
  await ready(4)
  const fits = await p.evaluate(() => ({
    viewport: innerWidth,
    page: document.documentElement.scrollWidth,
    panel: document.querySelector('#huddle').getBoundingClientRect().width,
  }))
  assert(fits.page <= fits.viewport)
  report.mobile = fits
  await p.locator('#huddle').screenshot({ path: out + '/mobile.png' })
  await open('?live=rematch-base#seat=7&tick=1200&edge=0')
  await ready(7)
  report.live = await p.locator('#huddleStatus').innerText()
  const sourceRows = gunzipSync(
    await readFile(evidence + 'evidence/matches/rematch-ends-clip-huddle.jsonl.gz'),
  )
    .toString()
    .trimEnd()
    .split('\n')
    .map(JSON.parse)
  const bad = sourceRows.find((row) => row.id === 2)
  const cases = [
    ['memory', { ...bad, priorMemory: { ...bad.priorMemory, note: 'Wrong note' } }],
    ['phase', { ...bad, phase: 'play' }],
    ['signature', { ...bad, observation: { ...bad.observation, score: [99, 99] } }],
    ['archive', { ...bad, huddleArchiveId: 'another archive' }],
    ['output', { ...bad, action: { ...bad.action, fieldNote: 'Wrong' } }],
    [
      'image',
      {
        ...bad,
        image: { ...bad.image, pngBase64: sourceRows.find((r) => r.id !== 2).image.pngBase64 },
      },
    ],
    ['absent', null],
  ]
  report.rejected = []
  for (const [name, row] of cases) {
    const file = 'viewer-bad-huddle-' + name + '.jsonl.gz'
    await p.route('**/' + file, (r) =>
      r.fulfill({
        contentType: 'application/octet-stream',
        body: gzipSync(row ? JSON.stringify(row) + '\n' : ''),
      }),
    )
    await open('?replay=' + clip + '&huddleJournal=' + file + '#seat=2&tick=1200')
    await p.waitForFunction(() =>
      document.querySelector('#huddleStatus').textContent.includes('unavailable'),
    )
    assert(!(await p.locator('#huddleResult').isVisible()))
    report.rejected.push(name)
  }
  assert.deepEqual(report.errors, [])
  await writeFile(out + '/browser-check.json', JSON.stringify(report, null, 2) + '\n')
  console.log({
    writers: report.writers.length,
    sameTick: report.atTheSameTick,
    mobile: fits,
    rejected: report.rejected,
    live: report.live,
  })
} finally {
  await b.close()
}
