import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
function getArg(name, fallback = '') {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const outDir = getArg('--out', path.join(os.tmpdir(), 'manor-viewer-verify'));
const tracePath = getArg('--trace', '');
const distDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      let p = urlObj.pathname;
      if (p === '/trace.jsonl' && tracePath && fs.existsSync(tracePath)) {
        res.writeHead(200, { 'Content-Type': MIME['.jsonl'] });
        fs.createReadStream(tracePath).pipe(res);
        return;
      }
      if (p === '/') p = '/index.html';
      const filePath = path.join(distDir, p);
      if (!filePath.startsWith(distDir) || !fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

async function setScrubber(page, value) {
  await page.evaluate((val) => {
    const el = document.querySelector('#scrubber');
    if (el) {
      el.value = String(val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, value);
  await page.waitForTimeout(320);
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const { server, port } = await startStaticServer();
  const executablePath = findChrome();
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ['--no-sandbox', '--disable-gpu-sandbox'],
  });

  const consoleErrors = [];
  const pageErrors = [];

  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(String(err));
    });

    const baseUrl = `http://127.0.0.1:${port}/`;
    const targetUrl = tracePath ? `${baseUrl}?trace=/trace.jsonl` : baseUrl;

    await page.goto(targetUrl, { waitUntil: 'networkidle' });
    await page.waitForTimeout(650);

    const stats = await page.evaluate(() => {
      const canvas = document.querySelector('#manor-canvas');
      if (!canvas) return { ok: false, reason: 'no canvas' };
      const ctx = canvas.getContext('2d');
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let litPixels = 0;
      for (let i = 0; i < data.length; i += 32) {
        if (data[i] + data[i + 1] + data[i + 2] > 140) litPixels++;
      }
      return {
        ok: litPixels > 800,
        litPixels,
        tickText: document.querySelector('#hud-tick')?.textContent?.trim(),
        phaseText: document.querySelector('#hud-phase-badge')?.textContent?.trim(),
        aliveText: document.querySelector('#hud-alive')?.textContent?.trim(),
        tasksText: document.querySelector('#hud-tasks-val')?.textContent?.trim(),
        maxFrame: Number(document.querySelector('#scrubber')?.getAttribute('max') ?? 0),
      };
    });

    console.log('Initial render stats:', JSON.stringify(stats));
    if (!stats.ok) {
      throw new Error(`Canvas appears blank: ${JSON.stringify(stats)}`);
    }

    if (tracePath) {
      // Jump to an active event (secret passage / roam) in real manor.v1 engine trace
      await page.click('#btn-jump-event');
      await page.waitForTimeout(350);
      await page.click('.tab-btn[data-tab="suspicion"]');
      await page.waitForTimeout(250);
      const shotEngine = path.join(outDir, 'manor-engine-trace.png');
      await page.screenshot({ path: shotEngine });
      console.log('Saved screenshot:', shotEngine);

      // Jump forward until we hit a Meeting frame (if present) and capture it!
      for (let step = 0; step < 8; step++) {
        const phase = await page.textContent('#hud-phase-badge');
        if (phase && phase.includes('MEETING')) break;
        await page.click('#btn-jump-event');
        await page.waitForTimeout(180);
      }
      await page.click('.tab-btn[data-tab="minds"]');
      await page.waitForTimeout(300);
      const shotEngineMeeting = path.join(outDir, 'manor-engine-meeting.png');
      await page.screenshot({ path: shotEngineMeeting });
      console.log('Saved screenshot:', shotEngineMeeting);
    } else {
      // Shot 1: Default Out-of-the-Box Real Modal GPT-6-Luna Replay (T=8 Lights Out + Clockwork Crime Scene + Saboteur Whispers)
      const shotLunaLights = path.join(outDir, 'manor-luna-default-blackout.png');
      await page.screenshot({ path: shotLunaLights });
      console.log('Saved screenshot:', shotLunaLights);

      // Shot 2: Real GPT-6-Luna Meeting #2 Cross-Exam Contradiction Callout + Bayesian Suspicion Matrix (Frame 34)
      await setScrubber(page, 34);
      await page.click('.tab-btn[data-tab="suspicion"]');
      await page.waitForTimeout(350);
      const shotLunaM2 = path.join(outDir, 'manor-luna-m2-contradiction.png');
      await page.screenshot({ path: shotLunaM2 });
      console.log('Saved screenshot:', shotLunaM2);

      // Shot 3: Real GPT-6-Luna Meeting #2 Counter-Framing Gavel Verdict (Frame 35: Ivory frames Cobalt 2-1!)
      await setScrubber(page, 35);
      await page.click('.tab-btn[data-tab="minds"]');
      await page.waitForTimeout(350);
      const shotLunaVerdict = path.join(outDir, 'manor-luna-m2-verdict.png');
      await page.screenshot({ path: shotLunaVerdict });
      console.log('Saved screenshot:', shotLunaVerdict);

      // Verify God-Mode vs Guest-POV toggle cleanly hides secrets and restores them
      await page.click('#btn-pov-toggle');
      await page.waitForTimeout(200);
      const povGuestText = await page.textContent('#pov-label');
      if (povGuestText?.trim() !== 'Guest-POV') {
        throw new Error(`Expected Guest-POV after toggle, got ${povGuestText}`);
      }
      await page.click('#btn-pov-toggle');
      await page.waitForTimeout(200);

      // Verify playback smoothly advances frames on the default bundled Luna replay
      await setScrubber(page, 0);
      const beforeTick = await page.textContent('#hud-tick');
      await page.click('.speed-btn[data-speed="8"]');
      await page.click('#btn-play');
      await page.waitForTimeout(450);
      await page.click('#btn-play');
      const afterTick = await page.textContent('#hud-tick');
      console.log(`Playback check (Luna replay): ${beforeTick} -> ${afterTick}`);
      if (beforeTick === afterTick) {
        throw new Error('Playback did not advance tick counter');
      }

      // Verify switching to Embedded Demo #1 also renders cleanly
      await page.selectOption('#trace-select', '1');
      await page.waitForTimeout(300);
      const demoTick = await page.textContent('#hud-tick');
      console.log('Embedded demo switch check:', demoTick);
    }

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(
        `Browser errors detected! consoleErrors=${JSON.stringify(consoleErrors)} pageErrors=${JSON.stringify(pageErrors)}`
      );
    }
    console.log('VERIFY_OK: zero console errors, zero page errors.');
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error('VERIFY_FAILED:', err);
  process.exit(1);
});
