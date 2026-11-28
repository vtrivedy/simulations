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

const outDir = getArg('--out', path.join(os.tmpdir(), 'gridworks-viewer-verify'));
const tracePath = getArg('--trace', '');
const distDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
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
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const { server, port } = await startStaticServer();
  const executablePath = findChrome();

  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {})
  });

  const consoleErrors = [];
  const pageErrors = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2
    });
    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(String(err));
    });

    const baseUrl = `http://127.0.0.1:${port}/`;
    const targetUrl = tracePath ? `${baseUrl}?trace=/trace.jsonl` : baseUrl;

    await page.goto(targetUrl, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(900);

    // Verify canvas is non-empty and has rendered pixels
    const stats = await page.evaluate(() => {
      const canvas = document.querySelector('#grid-canvas');
      if (!canvas) return { ok: false, reason: 'no canvas' };
      const ctx = canvas.getContext('2d');
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let brightPixels = 0;
      for (let i = 0; i < data.length; i += 16) {
        if (data[i] > 35 || data[i + 1] > 35 || data[i + 2] > 35) brightPixels++;
      }
      return {
        ok: brightPixels > 250,
        brightPixels,
        tickText: document.querySelector('#hud-tick')?.textContent?.trim(),
        freqText: document.querySelector('#hud-freq')?.textContent?.trim(),
        conserved: document.querySelector('#hud-conserved')?.textContent?.trim(),
        commsCards: document.querySelectorAll('.comm-item').length,
        mindCards: document.querySelectorAll('.mind-card').length
      };
    });

    console.log('Initial render stats:', JSON.stringify(stats));
    if (!stats.ok) {
      throw new Error(`Canvas appears blank: ${JSON.stringify(stats)}`);
    }

    const tickList = getArg('--ticks', '');
    if (tickList) {
      for (const tk of tickList.split(',').map(Number)) {
        const info = await page.evaluate(() => {
          const rail = document.querySelector('#scrubber-rail').getBoundingClientRect();
          const txt = document.querySelector('#hud-tick').textContent.trim();
          const max = Number(txt.split('/')[1]);
          return { x: rail.left, w: rail.width, y: rail.top + rail.height / 2, max };
        });
        const first = 1;
        const frac = (tk - first) / Math.max(1, info.max - first);
        await page.mouse.click(info.x + info.w * frac, info.y);
        await page.waitForTimeout(700);
        const out = path.join(outDir, `viewer-tick-${tk}.png`);
        await page.screenshot({ path: out });
        console.log('Saved screenshot:', out);
      }
    }

    const stepFrom = Number(getArg('--stepfrom', '0'));
    if (stepFrom > 0) {
      const info = await page.evaluate(() => {
        const rail = document.querySelector('#scrubber-rail').getBoundingClientRect();
        const max = Number(document.querySelector('#hud-tick').textContent.trim().split('/')[1]);
        return { x: rail.left, w: rail.width, y: rail.top + rail.height / 2, max };
      });
      await page.mouse.click(info.x + info.w * ((stepFrom - 1) / Math.max(1, info.max - 1)), info.y);
      await page.waitForTimeout(300);
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(450);
      const out = path.join(outDir, `viewer-step-${stepFrom + 1}.png`);
      await page.screenshot({ path: out });
      console.log('Saved screenshot:', out);
    }

    if (getArg('--drawer-closed', '')) {
      await page.keyboard.press('KeyI');
      await page.waitForTimeout(900);
      const out = path.join(outDir, 'viewer-drawer-closed.png');
      await page.screenshot({ path: out });
      console.log('Saved screenshot:', out);
      await page.keyboard.press('KeyI');
      await page.waitForTimeout(500);
    }

    if (getArg('--fps', '')) {
      await page.click('.speed-btn[data-speed="1"]');
      await page.click('#btn-play');
      const fps = await page.evaluate(
        () =>
          new Promise((resolve) => {
            let n = 0;
            const start = performance.now();
            const loop = () => {
              n++;
              if (performance.now() - start < 2500) requestAnimationFrame(loop);
              else resolve((n / (performance.now() - start)) * 1000);
            };
            requestAnimationFrame(loop);
          })
      );
      console.log('FPS during playback:', fps.toFixed(1));
      await page.click('#btn-play');
    }

    if (tracePath) {
      // Jump to crisis tick for maximum visual signal on real engine trace
      const markerKind = getArg('--marker', '');
      if (markerKind && (await page.$(`.marker-pip.${markerKind}`))) {
        await page.click(`.marker-pip.${markerKind}`, { force: true });
      } else {
        await page.click('#btn-jump-crisis');
      }
      await page.waitForTimeout(350);
      const outPath = path.join(outDir, 'viewer-engine-trace.png');
      await page.screenshot({ path: outPath });
      console.log('Saved screenshot:', outPath);

      // Switch to Spot Market tab (or custom --tab) on real trace
      const extraTab = getArg('--tab', 'market');
      await page.click(`.tab-btn[data-tab="${extraTab}"]`);
      await page.waitForTimeout(250);
      const mktPath = path.join(outDir, `viewer-engine-${extraTab}.png`);
      await page.screenshot({ path: mktPath });
      console.log('Saved screenshot:', mktPath);
    } else {
      // Capture 1: Main Crisis & Comms/Mind Inspector (default Squall Rescue at T=32)
      const shot1 = path.join(outDir, 'viewer-v1-comms-mind.png');
      await page.screenshot({ path: shot1 });
      console.log('Saved screenshot:', shot1);

      // Capture 2: Spot Market & Economy tab
      await page.click('.tab-btn[data-tab="market"]');
      await page.waitForTimeout(300);
      const shot2 = path.join(outDir, 'viewer-v1-spot-market.png');
      await page.screenshot({ path: shot2 });
      console.log('Saved screenshot:', shot2);

      // Capture 3: Switch to Heatwave Blackout scenario & jump to blackout tick
      const heat = await page.$$eval('#sample-select option', (opts) => opts.find((o) => /Heatwave/i.test(o.textContent || ''))?.value);
      await page.selectOption('#sample-select', heat ?? '1');
      await page.waitForTimeout(200);
      await page.click('#btn-jump-crisis');
      await page.click('.tab-btn[data-tab="comms"]');
      await page.waitForTimeout(350);
      const shot3 = path.join(outDir, 'viewer-v1-blackout.png');
      await page.screenshot({ path: shot3 });
      console.log('Saved screenshot:', shot3);

      // Verify playback advances ticks smoothly
      await page.selectOption('#sample-select', '0');
      await page.waitForTimeout(150);
      const beforeTick = await page.textContent('#hud-tick');
      await page.click('.speed-btn[data-speed="16"]');
      await page.click('#btn-play');
      await page.waitForTimeout(350);
      await page.click('#btn-play');
      const afterTick = await page.textContent('#hud-tick');
      console.log(`Playback check: ${beforeTick} -> ${afterTick}`);
      if (beforeTick === afterTick) {
        throw new Error('Playback did not advance tick counter');
      }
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
