import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';

const URL = 'http://127.0.0.1:5190/';
const TMP = '/tmp/conduit-mp4-frames';
const ARTIFACT_MP4 =
  '/Users/vivektrivedy/.gemini/antigravity/brain/f58ac5e2-e271-4228-a025-c0deb8a849e0/conduit-stranger-integration-s3002.mp4';
const DOWNLOADS_MP4 = '/Users/vivektrivedy/Downloads/conduit-stranger-integration-s3002.mp4';

rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(URL, { waitUntil: 'networkidle' });
await page.waitForTimeout(800);

// Select stranger_machinery_codex-s3002 (index 2: 19 Modules + 4 hallway-dance flips + Beat 36 shock)
await page.locator('#replay-select').selectOption({ index: 2 });
await page.waitForTimeout(500);

let idx = 0;
const snap = async (repeats = 1) => {
  const first = join(TMP, `f-${String(idx).padStart(5, '0')}.png`);
  await page.screenshot({ path: first });
  idx++;
  for (let r = 1; r < repeats; r++) {
    copyFileSync(first, join(TMP, `f-${String(idx).padStart(5, '0')}.png`));
    idx++;
  }
};

// 1. Hold intro card for 2.0s (24 frames @ 12fps)
await snap(24);

// Dismiss intro card
const dismissBtn = page.locator('#btn-intro-close');
if (await dismissBtn.isVisible().catch(() => false)) {
  await dismissBtn.click();
  await page.waitForTimeout(150);
}

const minVal = Number(await page.locator('#beat-scrubber').getAttribute('min')) || 0;
const maxVal = Number(await page.locator('#beat-scrubber').getAttribute('max')) || 30;

for (let i = minVal; i <= maxVal; i++) {
  await page.evaluate((val) => {
    const inp = document.getElementById('beat-scrubber');
    if (inp) {
      inp.value = String(val);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, i);
  await page.waitForTimeout(60);
  // Slow-mo emphasis on Beat 21-24 hallway dance, first module, Beat 36 shock, and final frame
  const dramatic = i === 1 || i === 2 || i === 3 || i === 4 || i === 16 || i === maxVal;
  await snap(dramatic ? 14 : 5);
}

await browser.close();

execFileSync(
  'ffmpeg',
  [
    '-y',
    '-framerate',
    '12',
    '-i',
    join(TMP, 'f-%05d.png'),
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    '20',
    '-movflags',
    '+faststart',
    ARTIFACT_MP4,
  ],
  { stdio: 'inherit' },
);
copyFileSync(ARTIFACT_MP4, DOWNLOADS_MP4);
rmSync(TMP, { recursive: true, force: true });
console.log(`Saved MP4 (${idx} frames @ 12fps = ${(idx / 12).toFixed(1)}s):`, DOWNLOADS_MP4);
