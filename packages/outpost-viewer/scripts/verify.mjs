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

const outDir = getArg('--out', path.join(os.tmpdir(), 'outpost-viewer-verify'));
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

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const { server, port } = await startStaticServer();
  const executablePath = findChrome();

  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });

  const consoleErrors = [];
  const pageErrors = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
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
    await page.waitForTimeout(750);

    const stats = await page.evaluate(() => {
      const canvas = document.querySelector('#outpost-canvas');
      if (!canvas) return { ok: false, reason: 'no canvas' };
      const ctx = canvas.getContext('2d');
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let warmColorfulPixels = 0;
      for (let i = 0; i < data.length; i += 32) {
        if (data[i] + data[i + 1] + data[i + 2] > 140) warmColorfulPixels++;
      }
      const sel = document.querySelector('#trace-select');
      const selectedTitle = sel && sel.selectedOptions?.[0]?.textContent?.trim();
      return {
        ok: warmColorfulPixels > 500,
        warmColorfulPixels,
        selectedTitle,
        tickText: document.querySelector('#hud-tick')?.textContent?.trim(),
        weatherText: document.querySelector('#hud-weather')?.textContent?.trim(),
        powerText: document.querySelector('#hud-power-val')?.textContent?.trim(),
        o2Text: document.querySelector('#hud-o2-val')?.textContent?.trim(),
        shuttleText: document.querySelector('#hud-shuttle')?.textContent?.trim(),
        commsCards: document.querySelectorAll('.comm-item').length,
        mindCards: document.querySelectorAll('.mind-card').length,
      };
    });

    console.log('Initial render stats:', JSON.stringify(stats));
    if (!stats.ok) {
      throw new Error(`Canvas appears blank: ${JSON.stringify(stats)}`);
    }

    if (tracePath) {
      await page.click('#btn-jump-event');
      await page.waitForTimeout(350);
      const outPath = path.join(outDir, 'outpost-engine-trace.png');
      await page.screenshot({ path: outPath });
      console.log('Saved screenshot:', outPath);

      await page.click('.tab-btn[data-tab="market"]');
      await page.waitForTimeout(250);
      const mktPath = path.join(outDir, 'outpost-engine-promises.png');
      await page.screenshot({ path: mktPath });
      console.log('Saved screenshot:', mktPath);
    } else {
      // Shot 1: Default Out-of-the-Box Real 180-tick Modal GPT-6-Luna Replay (Peak Crisis)
      await page.click('#btn-jump-event');
      await page.waitForTimeout(350);
      const shotLuna1 = path.join(outDir, 'outpost-luna-default.png');
      await page.screenshot({ path: shotLuna1 });
      console.log('Saved screenshot:', shotLuna1);

      // Shot 2: Default GPT-6-Luna Replay Market & Promises Tab
      await page.click('.tab-btn[data-tab="market"]');
      await page.waitForTimeout(300);
      const shotLuna2 = path.join(outDir, 'outpost-luna-promises.png');
      await page.screenshot({ path: shotLuna2 });
      console.log('Saved screenshot:', shotLuna2);

      // Verify playback advances ticks smoothly on the bundled 180-tick GPT-6-Luna replay
      await page.click('.tab-btn[data-tab="comms"]');
      const beforeTick = await page.textContent('#hud-tick');
      await page.click('.speed-btn[data-speed="16"]');
      await page.click('#btn-play');
      await page.waitForTimeout(420);
      await page.click('#btn-play');
      const afterTick = await page.textContent('#hud-tick');
      console.log(`Playback check (Luna replay): ${beforeTick} -> ${afterTick}`);
      if (beforeTick === afterTick) {
        throw new Error('Playback did not advance tick counter');
      }

      // Shot 3: Embedded Sunlit Cutaway Demo (Co-op, T=46)
      await page.selectOption('#trace-select', '1');
      await page.waitForTimeout(300);
      const shot3 = path.join(outDir, 'outpost-sunlit-cutaway.png');
      await page.screenshot({ path: shot3 });
      console.log('Saved screenshot:', shot3);

      // Shot 4: Embedded Arena Betrayal Demo + Fullscreen Collapsed Drawer
      await page.selectOption('#trace-select', '2');
      await page.waitForTimeout(250);
      await page.click('.tab-btn[data-tab="market"]');
      await page.waitForTimeout(300);
      const shot4 = path.join(outDir, 'outpost-betrayal-promises.png');
      await page.screenshot({ path: shot4 });
      console.log('Saved screenshot:', shot4);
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
