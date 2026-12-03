import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

// Run against the normal HTTP viewer. Pass a replay URL to check another recording.
const base =
  process.argv[2] ??
  'http://127.0.0.1:4191/banner-run/league/?replay=evidence/film/radio-on.json.gz'
const out = process.argv[3]
const runDir = process.argv[4]
const browser = await chromium.launch({
  channel: process.env.CHROME_BIN ? undefined : 'chrome',
  executablePath: process.env.CHROME_BIN,
  headless: true,
})
const report = { url: base, errors: [] }
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
  page.on('pageerror', (e) => report.errors.push(e.message))
  await page.goto(base)
  await page.locator('#studio').waitFor()
  const info = await page.evaluate(async () => {
    const { fetchReplay } = await import('./replay-data.js')
    const file =
      new URLSearchParams(location.search).get('replay') ||
      document.querySelector('#recording').value
    const r = await fetchReplay(file)
    globalThis.verifiedReplay = r
    return {
      source: r.data.source,
      decisions: r.turns.length,
      score: r.data.final.score,
      first: r.start,
      halfTick: r.data.halftime?.tick ?? r.frames[0].halfTicks ?? null,
      eventTypes: [...new Set(r.events.map((e) => e.type))],
      last: r.end,
      middle: r.turns[Math.floor(r.turns.length / 2)].tick,
      file,
    }
  })
  const checkTick = info.first > 0 && info.first === info.halfTick ? info.first : info.middle
  report.checkedTick = checkTick
  report.recording = info
  await page.locator('#camera').selectOption('seat')
  report.checked = []
  const receipts = new Map()
  if (runDir) {
    for (const line of (await readFile(resolve(runDir, 'decisions.jsonl'), 'utf8'))
      .trimEnd()
      .split('\n')) {
      const row = JSON.parse(line)
      if (row.ok && row.tick === checkTick) receipts.set(row.id, row)
    }
    assert.equal(receipts.size, 12)
    await page.locator('#modelInput summary').click()
  }
  for (const id of Array.from({ length: 12 }, (_, i) => i)) {
    await page.locator('button[data-id="' + id + '"]').click()
    await page.locator('#timeline').fill(String(checkTick))
    await page.waitForFunction(
      ({ id, t }) => {
        const c = document.querySelector('#pov')
        return (
          +c.dataset.seat === id &&
          +c.dataset.tick === t &&
          ['attachment', 'observation'].includes(c.dataset.source)
        )
      },
      { id, t: checkTick },
    )
    const result = await page.evaluate(
      async ({ id, file, tick }) => {
        const { turnAt } = await import('./replay-data.js')
        const { renderPOV } = await import('./pov.js')
        const turn = turnAt(globalThis.verifiedReplay, tick)
        const o = turn.observations[id],
          pov = renderPOV(o),
          c = document.querySelector('#pov')
        const shown = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
        return {
          id,
          jerseyMatches:
            document.querySelector('#name').textContent === (o.team ? 'Tide ' : 'Ember ') + id,
          exactObservation:
            JSON.stringify(o) ===
            JSON.stringify(JSON.parse(document.querySelector('#json').textContent)),
          imageSource: c.dataset.source,
          matchesCurrentRasterizer:
            shown.length === pov.pixels.length && shown.every((v, i) => pov.pixels[i] === v),
          frameWidth: c.width,
          frameHeight: c.height,
          publicMapHidden: document.querySelector('#world').hidden,
          publicNavigationHidden:
            document.querySelector('#eventLabel').hidden &&
            document.querySelector('#radioLabel').hidden,
        }
      },
      { id, file: info.file, tick: checkTick },
    )
    if (runDir) {
      const row = receipts.get(id)
      const original = await readFile(resolve(runDir, row.image.path))
      assert.equal(createHash('sha256').update(original).digest('hex'), row.image.sha256)
      const pixelsMatch = await page.evaluate(async (encoded) => {
        const png = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
        const picture = await createImageBitmap(new Blob([png], { type: 'image/png' }))
        const cv = new OffscreenCanvas(picture.width, picture.height),
          ctx = cv.getContext('2d')
        ctx.drawImage(picture, 0, 0)
        const actual = ctx.getImageData(0, 0, cv.width, cv.height).data
        const shown = document
          .querySelector('#pov')
          .getContext('2d')
          .getImageData(0, 0, cv.width, cv.height).data
        return actual.length === shown.length && actual.every((b, i) => b === shown[i])
      }, original.toString('base64'))
      await page.waitForFunction(
        (sha) => document.querySelector('#receipt').textContent.includes(sha),
        row.image.sha256,
      )
      const shown = await page.locator('#receipt').textContent()
      result.originalImageSHA256 = row.image.sha256
      result.sentPNGPixelsIdentical = pixelsMatch
      result.recordedPromptMatches = shown.includes(row.acceptedPrompt ?? row.prompt)
      result.promptHeading = shown.split('\n\n')[1].split('\n')[0]
      result.verbatimModelReply = shown.includes(JSON.stringify(row.response, null, 2))
      assert.ok(pixelsMatch && result.recordedPromptMatches && result.verbatimModelReply)
      if (checkTick === info.first && info.first === info.halfTick) {
        const view = JSON.parse(await page.locator('#json').textContent())
        assert.deepEqual(view,row.observation)
        const text = await page.locator('#admission').innerText()
        if (view.halftime.status === 'substitute') assert.match(text,/Incoming substitute/)
        else assert.match(text,/Returning player/)
        if (view.halftime.fieldNote) assert.ok(text.includes(view.halftime.fieldNote))
        const inbox = await page.locator('#inbox').innerText()
        assert.ok(view.inbox.every(m=>inbox.includes(m.text)))
        result.restart = {status:view.halftime.status, privateInboxCount:view.inbox.length,
          fieldNote:view.halftime.fieldNote ?? null, admission:text}
      }
    }
    assert.ok(
      result.jerseyMatches &&
        result.exactObservation &&
        (result.matchesCurrentRasterizer || result.imageSource === 'attachment') &&
        result.publicMapHidden &&
        result.publicNavigationHidden,
    )
    report.checked.push(result)
  }
  if (runDir) await page.locator('#modelInput summary').click()
  await page.locator('#camera').selectOption('world')
  if (info.halfTick !== null && info.halfTick >= info.first && info.halfTick <= info.last) {
    await page.locator('#timeline').fill(String(info.halfTick))
    assert.match(await page.locator('#period').innerText(), /Half 2/)
    report.halfLabel = await page.locator('#ends').innerText()
    if (await page.locator('#halfArchive').isVisible()) {
      await page.locator('#halfArchive > summary').click()
      report.halftimeTreatment = await page.locator('#halfTreatment').innerText()
      assert.ok((await page.locator('#writers li').count()) === 6)
      await page.locator('#halfArchive > summary').click()
    }
  }
  const plays = await page.evaluate(async () => {
    const { radioPlays } = await import('./radio-plays.js')
    const all = radioPlays(globalThis.verifiedReplay.data)
    return { total: all.length, first: all[0] }
  })
  report.radioAndMovement = plays
  assert.equal(await page.locator('#linkedRadio').isVisible(), plays.total > 0)
  if (plays.first) {
    const play = plays.first
    await page.locator('#linkedRadio summary').click()
    assert.equal(await page.locator('#linkedRows button').count(), plays.total)
    await page.locator('#linkedRows button').first().click()
    const obs = JSON.parse(await page.locator('#json').textContent())
    assert.equal(obs.tick, play.tick)
    assert.equal(obs.id, play.seat)
    assert.ok(
      obs.inbox.some(
        (m) => m.from === play.sender && m.tick === play.sentTick && m.text === play.message,
      ),
    )
    assert.ok((await page.locator('#inbox .focusedRadio').innerText()).includes(play.message))
    await page.locator('#radioOutcome').click()
    assert.ok(Number(await page.locator('#timeline').inputValue()) >= play.physicalTick)
    await page.locator('#linkedRadio summary').click()
  }
  const hasSequence = await page.locator('#momentList button').count()
  if (hasSequence >= 3) {
    for (let i = 0; i < 3; i++) await page.locator('#momentList button').nth(i).click()
    report.moment = await page.locator('#caption').textContent()
  }
  if (await page.locator('#comparison[data-state=ready]').count()) {
    report.fork = await page.locator('#pairStatus').textContent()
    await page.locator('#jumpFork').click()
    if (!(await page.locator('#jumpChanged').isDisabled()))
      await page.locator('#jumpChanged').click()
  }
  await page.locator('#play').click()
  await page.waitForFunction(() => document.querySelector('#play').textContent === 'Pause')
  await page.locator('#play').click()
  assert.equal(await page.locator('#play').textContent(), 'Play')
  if (hasSequence >= 2) await page.locator('#momentList button').nth(1).click()
  if (out) await page.screenshot({ path: resolve(out, 'desktop.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('#camera').selectOption('seat')
  await page.locator('button[data-id="11"]').click()
  report.mobile = await page.evaluate(() => ({
    width: innerWidth,
    scroll: document.documentElement.scrollWidth,
    selection: document.querySelector('#name').textContent,
  }))
  assert.ok(report.mobile.scroll <= report.mobile.width)
  if (out) await page.screenshot({ path: resolve(out, 'mobile.png'), fullPage: true })
  assert.deepEqual(report.errors, [])
  if (out)
    await writeFile(resolve(out, 'browser-check.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(
    JSON.stringify({
      source: info.source,
      seats: report.checked.length,
      score: info.score,
      mobile: report.mobile,
      errors: report.errors,
    }),
  )
} finally {
  await browser.close()
}
