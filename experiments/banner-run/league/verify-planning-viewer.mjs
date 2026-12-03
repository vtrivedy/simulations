import { chromium } from 'playwright-core'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
const [
  base = 'http://127.0.0.1:4191/banner-run/league/',
  out = 'experiments/banner-run/league/evidence/rematch-viewer/planning',
] = process.argv.slice(2)
await mkdir(out, { recursive: true })
const root = 'experiments/banner-run/league/'
const path = (arm, journal = false) =>
  'evidence/rematch/planning-window-' + arm + (journal ? '-journal.jsonl.gz' : '.json.gz')
const tapes = {},
  journals = {}
for (const arm of ['team', 'private']) {
  tapes[arm] = JSON.parse(gunzipSync(await readFile(root + path(arm))))
  journals[arm] = gunzipSync(await readFile(root + path(arm, true)))
    .toString()
    .trimEnd()
    .split('\n')
    .map(JSON.parse)
}
const read = (arm, id) => tapes[arm].turns[0].observations[id]
const seat = (id) => (id < 6 ? 'Ember ' : 'Tide ') + id
const report = { arms: {}, errors: [] }
const b = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const p = await b.newPage({ viewport: { width: 1490, height: 1020 } })
  p.on('pageerror', (e) => report.errors.push(e.message))
  for (const arm of ['team', 'private']) {
    const other = arm === 'team' ? 'private' : 'team'
    const qp = new URLSearchParams({
      replay: path(arm),
      journal: path(arm, true),
      fork: path(other),
      forkJournal: path(other, true),
      forkTick: 320,
    })
    const url = base + '?' + qp + '#seat=7&tick=320'
    await p.goto('about:blank')
    await p.goto(url)
    await p.locator('#comparison[data-state=ready]').waitFor()
    const result = { url, verified: [] }
    report.arms[arm] = result
    assert.equal(await p.locator('#camera').inputValue(), 'world')
    assert((await p.locator('#world').isVisible()) && (await p.locator('#branchWorld').isVisible()))
    result.matched = await p.locator('#pairStatus').innerText()
    await p.locator('#modelInput > summary').click()
    for (const id of [6, 7, 8, 9, 10, 11]) {
      await p.locator('button[data-id="' + id + '"]').click()
      const o = read(arm, id),
        r = journals[arm].find((r) => r.id === id)
      const privateNotes = tapes.team.turns[0].observations
        .filter((k) => k.id !== id && k.planning?.own?.note)
        .map((k) => k.planning.own.note)
      assert.equal(o.tick, 320)
      await p.waitForFunction(
        (s) => document.querySelector('#receipt').textContent.includes(s),
        r.image.sha256,
      )
      const visible = await p.locator('#planningRadio li').allTextContents()
      const expected = o.planning.broadcasts.map((m) => seat(m.from) + ' · ' + m.text)
      assert.deepEqual(
        visible,
        expected.length ? expected : ['No teammate messages delivered during the pause.'],
      )
      const originalInbox = await p.locator('#inbox li').allTextContents()
      assert.deepEqual(
        originalInbox,
        o.inbox.map((m) => seat(m.from) + ' · ' + (m.tick / 20).toFixed(2) + ' s ' + m.text),
      )
      assert.deepEqual(o.inbox, read(other, id).inbox)
      assert.deepEqual(JSON.parse(await p.locator('#json').textContent()), o)
      const receipt = await p.locator('#receipt').textContent(),
        admitted = await p.locator('#json').textContent()
      assert(receipt.includes(r.acceptedPrompt ?? r.prompt))
      const peerNotesFound = privateNotes.filter(
        (n) => admitted.includes(n) || receipt.includes(n) || visible.some((m) => m.includes(n)),
      )
      assert.deepEqual(peerNotesFound, [])
      assert(
        o.planning.broadcasts.every(
          (m) => m.from !== id && m.from >= 6 && Object.keys(m).sort().join(',') === 'from,text',
        ),
      )
      assert.equal(
        await p.locator('#tentativeRadio').textContent(),
        o.planning.own.message || 'Kept radio silent.',
      )
      assert.equal(await p.locator('#clock').textContent(), '16.00 s')
      const diff = await p.locator('#inputDelta').innerText()
      assert(diff.includes('teammate broadcasts during the planning pause'))
      const delta = await p.locator('#radioDelta li').allTextContents()
      const expectedPause = read('team', id).planning.broadcasts
      assert.equal(delta.length, expectedPause.length)
      assert(
        expectedPause.every((m) =>
          delta.includes(
            (arm === 'team' ? 'Original' : 'Alternate') +
              ' only · ' +
              seat(m.from) +
              ' during the planning pause at 16.00 s · “' +
              m.text +
              '”',
          ),
        ),
      )
      result.verified.push({
        seat: id,
        planningMessages: expected.length,
        ordinaryInboxMessages: o.inbox.length,
        privateNotesFound: peerNotesFound.length,
        radioDifferenceRows: delta.length,
      })
      if (id === 7)
        result.seat7 = {
          ownDraft: o.planning.own.command,
          inbox: o.inbox,
          planning: o.planning.broadcasts,
          final: tapes[arm].turns[0].actions[id].command,
          delta,
        }
    }
    await p.locator('#modelInput > summary').click()
    await p.locator('button[data-id="7"]').click()
    await p.locator('.stage .scoreboard').evaluate((e) => e.scrollIntoView({ block: 'start' }))
    await p.screenshot({ path: out + '/' + arm + '-pitch.png' })
    if (arm === 'team') {
      await p.locator('#comparison').screenshot({ path: out + '/fork-evidence.png' })
      await p.locator('#camera').selectOption('seat')
      await p.waitForFunction(
        () =>
          document.querySelector('#pov').dataset.source === 'attachment' &&
          document.querySelector('#branchEye').dataset.source === 'attachment',
      )
      assert.equal(await p.locator('#planningRadio li').count(), 5)
      await p.locator('#camera').selectOption('world')
    }
    await p.setViewportSize({ width: 390, height: 844 })
    const mobile = await p.evaluate(() => ({
      width: innerWidth,
      pageWidth: document.documentElement.scrollWidth,
      originalPitch: document.querySelector('#world').getBoundingClientRect().width,
      alternatePitch: document.querySelector('#branchWorld').getBoundingClientRect().width,
    }))
    assert(
      mobile.pageWidth <= mobile.width && mobile.originalPitch > 300 && mobile.alternatePitch > 250,
    )
    result.mobile = mobile
    await p.locator('#planningWindow').screenshot({ path: out + '/' + arm + '-mobile.png' })
    await p.setViewportSize({ width: 1490, height: 1020 })
  }
  assert.deepEqual(report.errors, [])
  await writeFile(out + '/browser-check.json', JSON.stringify(report, null, 2) + '\n')
  console.log(
    Object.fromEntries(
      Object.entries(report.arms).map(([k, a]) => [
        k,
        { seat7: a.verified[1], mobile: a.mobile, matched: a.matched },
      ]),
    ),
  )
} finally {
  await b.close()
}
