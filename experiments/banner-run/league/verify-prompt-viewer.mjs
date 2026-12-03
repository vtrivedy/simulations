import { chromium } from 'playwright-core'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const [
  base = 'http://127.0.0.1:4191/banner-run/league/',
  output = 'experiments/banner-run/league/evidence/rematch-viewer/prompts',
  original = 'runs/banner-run/rematch-base',
  captureDirectory = 'runs/banner-run/retry-input-check',
] = process.argv.slice(2)
const physical = 'evidence/rematch/live/rematch-base.json.gz'
const raw = (await readFile(original + '/decisions.jsonl', 'utf8'))
  .trimEnd()
  .split('\n')
  .map(JSON.parse)
  .filter((r) => r.ok && r.tick === 0)
const retry = raw.find((r) => r.attempts > 1 && !r.acceptedPrompt)
const once = raw.find((r) => r.attempts === 1)
assert(retry && once)
const detail = 'QA fixture only. Repeat the chosen order with a required target.'
const unknown = { ...once }
delete unknown.attempts
const recovered = { ...retry, acceptedPrompt: retry.prompt + '\n' + detail }
const mockPrompt = retry.prompt + '\n' + 'QA alternate visual cue.'
const complete = { ...retry, prompt: mockPrompt, acceptedPrompt: mockPrompt + '\n' + detail }
const f = '/viewer-prompt-',
  names = ['original', 'unknown', 'recovered', 'variant']
const sets = [raw, [unknown], [recovered], [complete]]
await mkdir(output, { recursive: true })
const b = await chromium.launch({ channel: 'chrome', headless: true })
const reports = {}
try {
  const page = await b.newPage({ viewport: { width: 1320, height: 850 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  for (const [i, name] of names.entries())
    await page.route('**' + f + name + '.jsonl.gz', (route) =>
      route.fulfill({
        contentType: 'application/octet-stream',
        body: gzipSync(sets[i].map((r) => JSON.stringify(r)).join('\n')),
      }),
    )
  const journal = (n) => 'viewer-prompt-' + n + '.jsonl.gz'
  async function check(name, seat, fork) {
    const query = new URLSearchParams({ replay: physical, journal: journal(name) })
    if (fork) {
      query.set('fork', physical)
      query.set('forkTick', '0')
      query.set('forkJournal', journal(fork))
    }
    await page.goto('about:blank')
    await page.goto(base + '?' + query + '#seat=' + seat + '&tick=0')
    await page.locator('#studio').waitFor()
    await page.locator('#modelInput summary').click()
    const receipt = page.locator('#receipt')
    await page.waitForFunction(() =>
      document.querySelector('#receipt').textContent.includes('image SHA-256'),
    )
    const value = await receipt.textContent()
    let delta, branch
    if (fork) {
      await page.locator('#comparison[data-state=ready]').waitFor()
      await page.locator('#branchRaw summary').click()
      await page.waitForFunction(() =>
        /Recorded model reply|Accepted model reply/.test(
          document.querySelector('#branchJson').textContent,
        ),
      )
      delta = await page.locator('#inputDelta').innerText()
      branch = await page.locator('#branchJson').textContent()
    }
    return { value, delta, branch }
  }
  let c = await check('original', retry.id, 'recovered')
  assert(
    c.value.includes('Initial prompt · wording of the accepted retry unavailable\n' + retry.prompt),
  )
  assert(
    c.value.includes(
      'Accepted model reply · attempt ' +
        retry.attempts +
        '\n' +
        JSON.stringify(retry.response, null, 2),
    ),
  )
  assert(c.delta.includes('Only its initial prompt was recorded.'))
  assert(!c.delta.match(/accepted prompts (?:match|are identical|are equal)/i))
  assert(
    c.branch.includes(
      'Accepted prompt · attempt ' + retry.attempts + '\n' + recovered.acceptedPrompt,
    ),
  )
  reports.originalRetry = {
    source: original + '/receipts/tick-0-seat-' + retry.id + '.json',
    tick: 0,
    seat: retry.id,
    attempts: retry.attempts,
    actualInitialTextAndReplyMatch: true,
    delta: c.delta,
  }
  const initialHead = page.locator('#receipt')
  await initialHead.evaluate((el) => {
    el.scrollTop = 0
    el.scrollIntoView({ block: 'start' })
  })
  await page.screenshot({ path: output + '/initial-only.png' })
  c = await check('original', once.id)
  assert(c.value.includes('Accepted prompt · attempt 1\n' + once.prompt))
  reports.originalSingle = {
    source: original + '/receipts/tick-0-seat-' + once.id + '.json',
    tick: 0,
    seat: once.id,
    acceptedPromptAndReplyMatch: c.value.includes(JSON.stringify(once.response, null, 2)),
  }
  assert(reports.originalSingle.acceptedPromptAndReplyMatch)
  c = await check('unknown', once.id)
  assert(c.value.includes('Recorded prompt · attempt count unavailable\n' + once.prompt))
  assert(c.value.includes('Recorded model reply'))
  assert(!c.value.includes('Accepted prompt'))
  reports.legacyProjection = {
    source: 'same authentic first-attempt row, attempt-count field omitted for this UI check',
    neutralLabel: true,
  }
  c = await check('recovered', retry.id, 'variant')
  assert(c.value.includes(recovered.acceptedPrompt))
  assert(c.delta.includes('QA alternate visual cue.'))
  assert(c.delta.includes('The accepted prompts differ.'))
  assert(c.branch.includes(complete.acceptedPrompt))
  reports.acceptedRetryFixture = {
    source:
      'Test-only retry/HUD suffixes on the real base observation and action. The original private retry wording is unavailable in this row.',
    fullRetryTextRenderedOnBothSides: true,
    delta: c.delta,
  }
  const liveStatus = await (
    await page.request.get(new URL('evidence/rematch/live/rematch-base-status.json', base).href)
  ).json()
  const actualQuery = new URLSearchParams({ replay: liveStatus.file, journal: liveStatus.journal })
  for (const row of [retry, once]) {
    await page.goto('about:blank')
    await page.goto(base + '?' + actualQuery + '#seat=' + row.id + '&tick=0')
    await page.locator('#modelInput summary').click()
    await page.waitForFunction(
      (sha) => document.querySelector('#receipt').textContent.includes(sha),
      row.image.sha256,
    )
    const text = await page.locator('#receipt').textContent()
    assert(
      text.includes(
        row.attempts === 1
          ? 'Accepted prompt · attempt 1'
          : 'Initial prompt · wording of the accepted retry unavailable',
      ),
    )
    assert(text.includes(row.prompt) && text.includes(JSON.stringify(row.response, null, 2)))
  }
  const captured = JSON.parse(await readFile(join(captureDirectory, 'accepted.json'), 'utf8'))
  const hash = createHash('sha256').update(captured.acceptedPrompt).digest('hex')
  const independent = await readFile(
    join(
      captureDirectory,
      'prompt-captures',
      captured.image.path.replace(/\.png$/, ''),
      hash + '.txt',
    ),
    'utf8',
  )
  const path = 'evidence/rematch-viewer/prompts/recorder-check'
  const actualURL =
    base +
    '?' +
    new URLSearchParams({ replay: path + '.json.gz', journal: path + '-journal.jsonl.gz' }) +
    '#seat=' +
    captured.id +
    '&tick=' +
    captured.tick
  await page.goto(actualURL)
  await page.locator('#modelInput summary').click()
  await page.waitForFunction(
    (sha) => document.querySelector('#receipt').textContent.includes(sha),
    captured.image.sha256,
  )
  const text = await page.locator('#receipt').textContent()
  const heading = 'Accepted prompt · attempt ' + captured.attempts + '\n'
  const end = '\n\nAccepted model reply · attempt ' + captured.attempts + '\n'
  const received = text.slice(text.indexOf(heading) + heading.length, text.indexOf(end))
  assert.equal(received, independent)
  assert.equal(text.split(end).at(-1), JSON.stringify(captured.response, null, 2))
  reports.realCapture = {
    source: 'Deliberate recorder check, independent CLI input vs real public viewer',
    acceptedSHA256: hash,
    bytes: Buffer.byteLength(received),
    attempts: captured.attempts,
  }
  assert.deepEqual(errors, [])
  reports.errors = errors
  await writeFile(output + '/browser-check.json', JSON.stringify(reports, null, 2) + '\n')
  console.log(reports)
} finally {
  await b.close()
}
