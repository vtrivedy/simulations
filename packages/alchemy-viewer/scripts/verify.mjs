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

const outDir = getArg('--out', path.join(os.tmpdir(), 'alchemy-viewer-verify'));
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
    await page.waitForTimeout(650);

    const stats = await page.evaluate(() => {
      const canvas = document.querySelector('#alchemy-canvas');
      if (!canvas) return { ok: false, reason: 'no canvas' };
      const ctx = canvas.getContext('2d');
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let warmPixels = 0;
      for (let i = 0; i < data.length; i += 32) {
        if (data[i] + data[i + 1] + data[i + 2] > 180) warmPixels++;
      }
      return {
        ok: warmPixels > 800,
        warmPixels,
        mode: document.querySelector('#hud-mode')?.textContent?.trim(),
        seed: document.querySelector('#hud-seed')?.textContent?.trim(),
        tick: document.querySelector('#hud-tick')?.textContent?.trim(),
        peakRate: document.querySelector('#hud-peak-rate')?.textContent?.trim(),
        laws: document.querySelector('#hud-laws')?.textContent?.trim(),
        myths: document.querySelector('#hud-myths')?.textContent?.trim(),
      };
    });

    console.log('Initial render stats:', JSON.stringify(stats));
    if (!stats.ok) {
      throw new Error(`Canvas appears blank: ${JSON.stringify(stats)}`);
    }

    if (tracePath) {
      // Real alchemy.v1 engine trace mode
      await page.click('#btn-jump-auto');
      await page.waitForTimeout(400);
      await page.click('.tab-btn[data-tab="automaton"]');
      await page.waitForTimeout(300);
      const outEngine = path.join(outDir, 'alchemy-engine-trace.png');
      await page.screenshot({ path: outEngine });
      console.log('Saved screenshot:', outEngine);

      await page.click('.tab-btn[data-tab="discovery"]');
      await page.waitForTimeout(250);
      const outDisc = path.join(outDir, 'alchemy-engine-discovery.png');
      await page.screenshot({ path: outDisc });
      console.log('Saved screenshot:', outDisc);
    } else {
      // Shot 1: Default Out-of-the-Box Real Modal GPT-6-Luna Gen 2 Replay (Live JS Automata + Formatted Code!)
      await page.click('#btn-jump-auto');
      await page.waitForTimeout(320);
      await page.click('.tab-btn[data-tab="automaton"]');
      await page.waitForTimeout(320);
      const shotLunaAuto = path.join(outDir, 'alchemy-luna-default-automaton.png');
      await page.screenshot({ path: shotLunaAuto });
      console.log('Saved screenshot:', shotLunaAuto);

      // Shot 2: Default GPT-6-Luna Gen 2 Replay Transfer & Metrics Tab (Gen 1 Field Guide + Peak Rate Sparkline!)
      await page.click('.tab-btn[data-tab="transfer"]');
      await page.waitForTimeout(320);
      const shotLunaTransfer = path.join(outDir, 'alchemy-luna-default-transfer.png');
      await page.screenshot({ path: shotLunaTransfer });
      console.log('Saved screenshot:', shotLunaTransfer);

      // Verify playback advances ticks smoothly on the bundled 180-tick GPT-6-Luna replay
      await page.click('.tab-btn[data-tab="discovery"]');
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

      // Shot 3: Embedded Master Discovery Full-Viewport Workshop (drawer collapsed)
      await page.selectOption('#trace-select', '1');
      await page.waitForTimeout(250);
      await page.click('#btn-jump-auto');
      await page.click('#btn-drawer-close');
      await page.waitForTimeout(380);
      const shot3 = path.join(outDir, 'alchemy-workshop-automaton.png');
      await page.screenshot({ path: shot3 });
      console.log('Saved screenshot:', shot3);

      // Shot 4: Exothermic Blowout & Myth Refutation (Wiki Truster Demo @ T88)
      await page.click('#btn-drawer-toggle');
      await page.waitForTimeout(250);
      await page.selectOption('#trace-select', '3');
      await page.waitForTimeout(250);
      await page.click('.tab-btn[data-tab="discovery"]');
      await page.evaluate(() => {
        const slider = document.querySelector('#tick-slider');
        if (slider) {
          slider.value = '88';
          slider.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
      await page.waitForTimeout(380);
      const shot4 = path.join(outDir, 'alchemy-blowout-myth.png');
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
