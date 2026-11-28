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

const outDir = getArg('--out', path.join(os.tmpdir(), 'harbor-viewer-verify'));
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
    await page.waitForTimeout(550);

    // Check canvas rendering and HUD stats
    const stats = await page.evaluate(() => {
      const canvas = document.querySelector('#harbor-canvas');
      if (!canvas) return { ok: false, reason: 'no canvas' };
      const ctx = canvas.getContext('2d');
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let colorfulPixels = 0;
      for (let i = 0; i < data.length; i += 32) {
        if (data[i] + data[i + 1] + data[i + 2] > 120) colorfulPixels++;
      }
      return {
        ok: colorfulPixels > 500,
        colorfulPixels,
        tickText: document.querySelector('#hud-tick')?.textContent?.trim(),
        weatherText: document.querySelector('#hud-weather')?.textContent?.trim(),
        seawallText: document.querySelector('#hud-seawall-pct')?.textContent?.trim(),
        ecoText: document.querySelector('#hud-eco-pct')?.textContent?.trim(),
        commsCards: document.querySelectorAll('.comm-item').length,
        mindCards: document.querySelectorAll('.mind-card').length
      };
    });

    console.log('Initial render stats:', JSON.stringify(stats));
    if (!stats.ok) {
      throw new Error(`Canvas appears blank: ${JSON.stringify(stats)}`);
    }

    if (tracePath) {
      await page.click('#btn-jump-event');
      await page.waitForTimeout(350);
      const outPath = path.join(outDir, 'harbor-engine-trace.png');
      await page.screenshot({ path: outPath });
      console.log('Saved screenshot:', outPath);

      await page.click('.tab-btn[data-tab="market"]');
      await page.waitForTimeout(250);
      const mktPath = path.join(outDir, 'harbor-engine-market.png');
      await page.screenshot({ path: mktPath });
      console.log('Saved screenshot:', mktPath);
    } else {
      // Wait briefly for bundled real 180-tick GPT-6-Luna replay to finish loading on boot
      await page.waitForTimeout(450);

      // Shot 1: Default out-of-the-box real 180-tick Modal GPT-6-Luna replay (Exp S Co-op)
      const shot1 = path.join(outDir, 'harbor-v1.1-luna-default.png');
      await page.screenshot({ path: shot1 });
      console.log('Saved screenshot:', shot1);

      // Shot 2: Market & Coin tab on real GPT-6-Luna replay
      await page.click('.tab-btn[data-tab="market"]');
      await page.waitForTimeout(250);
      const shot2 = path.join(outDir, 'harbor-v1.1-luna-market.png');
      await page.screenshot({ path: shot2 });
      console.log('Saved screenshot:', shot2);

      // Shot 3: Sunlit Coastal Daylight Demo (Co-op Demo)
      await page.selectOption('#trace-select', '0');
      await page.click('.tab-btn[data-tab="comms"]');
      await page.waitForTimeout(300);
      const shot3 = path.join(outDir, 'harbor-sunlit-daylight.png');
      await page.screenshot({ path: shot3 });
      console.log('Saved screenshot:', shot3);

      // Shot 4: Commons Collapse & Stumps/Empty Shoal (Arena Demo)
      await page.selectOption('#trace-select', '1');
      await page.waitForTimeout(250);
      await page.click('.tab-btn[data-tab="ecology"]');
      await page.waitForTimeout(300);
      const shot4 = path.join(outDir, 'harbor-commons-collapse.png');
      await page.screenshot({ path: shot4 });
      console.log('Saved screenshot:', shot4);

      // Verify playback advances ticks smoothly on the bundled Luna replay
      await page.selectOption('#trace-select', 'luna');
      await page.waitForTimeout(200);
      const beforeTick = await page.textContent('#hud-tick');
      await page.click('.speed-btn[data-speed="16"]');
      await page.click('#btn-play');
      await page.waitForTimeout(400);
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
