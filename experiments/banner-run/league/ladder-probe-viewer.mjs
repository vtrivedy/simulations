// Exercise both illustrative drill clips and their original attachments in the normal 3D studio.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const folder = join(dirname(fileURLToPath(import.meta.url)), 'evidence', 'rematch')
const audit = JSON.parse(await readFile(join(folder, 'ladder-probe-review.json'), 'utf8'))
const base = process.argv[2] ?? 'http://127.0.0.1:4191/banner-run/league/'
const browser = await chromium.launch({
  channel: process.env.CHROME_BIN ? undefined : 'chrome',
  executablePath: process.env.CHROME_BIN,
  headless: true,
})
const checks = []
try {
  for (const row of audit.rows.filter((r) => r.preselectedClip)) {
    const url = new URL(row.viewer, base).href,
      page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(url)
    await page.locator('#studio').waitFor()
    assert.equal(await page.locator('#camera').inputValue(), 'world')
    await page
      .locator('#world')
      .screenshot({ path: join(folder, 'ladder-probe-' + row.arm + '-3d.png') })
    const seats = []
    for (const [seat, tick] of [
      [5, 800],
      [2, 840],
    ]) {
      const privateUrl = url.split('#')[0] + '#camera=seat&seat=' + seat + '&tick=' + tick
      await page.goto('about:blank')
      await page.goto(privateUrl)
      await page.locator('#pov[data-source="attachment"]').waitFor()
      assert.equal(await page.locator('#pov').getAttribute('data-seat'), String(seat))
      const details = page.locator('#modelInput')
      await details.locator('summary').click()
      await page.waitForFunction(() => document.querySelector('#receipt').textContent.includes('Model reply'))
      const receipt = await page.locator('#receipt').innerText()
      assert.ok(receipt.includes('gpt-6-luna') && receipt.includes('Model reply'))
      const pixels = await page.locator('#pov').evaluate((c) => [c.width, c.height])
      seats.push({ seat, tick, originalAttachment: pixels, recordedReplyShown: true })
    }
    assert.deepEqual(errors, [])
    checks.push({ arm: row.arm, url, seats, errors })
    await page.close()
  }
  await writeFile(join(folder, 'ladder-probe-viewer.json'), JSON.stringify(checks, null, 2) + '\n')
  console.log(JSON.stringify(checks))
} finally {
  await browser.close()
}
