import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const distDir = path.resolve(pkgRoot, 'dist');
const outDir = path.resolve(pkgRoot, 'screenshots');
const proofPath =
  '/Users/vivektrivedy/.gemini/antigravity/brain/f58ac5e2-e271-4228-a025-c0deb8a849e0/conduit-viewer-check.png';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      let p = urlObj.pathname;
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
      resolve({ server, port: server.address().port });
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

async function launchBrowser() {
  try {
    return await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
  } catch {
    return await chromium.launch({
      headless: true,
      executablePath: findChrome(),
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
  }
}

async function inspectCanvas(page, canvasId) {
  return page.evaluate((id) => {
    const canvas = document.getElementById(id);
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const data = ctx.getImageData(0, 0, w, h).data;
    const stride = 16;
    const buckets = new Set();
    let nonBlack = 0;
    let sampled = 0;
    for (let i = 0; i < data.length; i += 4 * stride) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      sampled++;
      if (r + g + b > 24) nonBlack++;
      buckets.add(`${r >> 4},${g >> 4},${b >> 4}`);
    }
    return {
      id,
      width: w,
      height: h,
      nonBlackPct: Number(((nonBlack / Math.max(1, sampled)) * 100).toFixed(2)),
      distinctColorBuckets: buckets.size,
    };
  }, canvasId);
}

async function waitFrames(page, n = 4) {
  await page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let i = 0;
        const step = () => {
          if (++i >= count) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    n,
  );
}

async function main() {
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(`Build output not found in ${distDir}. Run "npm run build" first.`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(path.dirname(proofPath), { recursive: true });

  const { server, port } = await startStaticServer();
  const browser = await launchBrowser();

  const consoleErrors = [];
  const pageErrors = [];

  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const txt = msg.text();
        if (txt.includes('404') && txt.includes('live-runs/index.json')) return;
        consoleErrors.push(txt);
        console.error('[browser console.error]', txt);
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
      console.error('[browser pageerror]', err.stack || err.message);
    });

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__conduitViewer?.getState()?.loaded === true, {
      timeout: 12000,
    });
    await waitFrames(page, 4);

    // 1. Verify initial intro overlay is visible
    const s0 = await page.evaluate(() => window.__conduitViewer.getState());
    if (!s0.introVisible) {
      throw new Error(`Expected brief intro overlay to be visible initially: ${JSON.stringify(s0)}`);
    }
    const shot0 = path.join(outDir, '00-intro-initial.png');
    await page.screenshot({ path: shot0 });

    // 2. Verify Play advances beats & auto-fades intro
    await page.evaluate(() => {
      window.__conduitViewer.setSpeed(2);
      window.__conduitViewer.setPlaying(true);
    });
    await page.waitForTimeout(950);
    const sPlay = await page.evaluate(() => window.__conduitViewer.getState());
    if (sPlay.frameIndex < 1 || sPlay.introVisible) {
      throw new Error(`Playback did not advance or intro did not fade: ${JSON.stringify(sPlay)}`);
    }
    await page.evaluate(() => window.__conduitViewer.setPlaying(false));

    // 3. Beat 21 screenshot: Bulkhead Opens + Radio negotiations
    await page.evaluate(() => window.__conduitViewer.setBeat(21));
    await waitFrames(page, 5);
    const shot21 = path.join(outDir, '01-bulkhead-open-b21.png');
    await page.screenshot({ path: shot21 });

    // 4. Main Proof Screenshot at Beat 36: THERMAL SHOCK (PORT_M RUPTURED + +1 MODULE + Demand Surge)
    await page.evaluate(() => window.__conduitViewer.setBeat(36));
    await waitFrames(page, 5);
    await page.waitForTimeout(100);

    const canvasPx = await inspectCanvas(page, 'factory-canvas');
    if (canvasPx.distinctColorBuckets < 24 || canvasPx.nonBlackPct < 50) {
      throw new Error(`Factory canvas under-rendered: ${JSON.stringify(canvasPx)}`);
    }

    const hudCheck36 = await page.evaluate(() => ({
      modeBadge: document.getElementById('mode-badge')?.textContent?.trim(),
      phaseBadge: document.getElementById('phase-badge')?.textContent?.trim(),
      shockVisible: !document.getElementById('shock-badge')?.classList.contains('hidden'),
      beatText: document.getElementById('hud-beat')?.textContent?.trim(),
      alertBanner: document.getElementById('alert-banner')?.textContent?.trim(),
      powerTotal: document.getElementById('power-total-mw')?.textContent?.trim(),
      powerCap: document.getElementById('power-cap-mw')?.textContent?.trim(),
      modules: document.getElementById('stat-modules')?.textContent?.trim(),
      score: document.getElementById('stat-score')?.textContent?.trim(),
      slaCells: document.querySelectorAll('#sla-matrix .sla-cell').length,
      feedItems: document.querySelectorAll('#events-feed .feed-item').length,
      replayOptions: document.querySelectorAll('#replay-select option').length,
    }));

    const shot36 = path.join(outDir, '02-shock-b36.png');
    await page.screenshot({ path: shot36 });
    await page.screenshot({ path: proofPath });

    // 5. Beat 38 screenshot: Full post-shock production flow + +1 MODULE at PORT_S
    await page.evaluate(() => window.__conduitViewer.setBeat(38));
    await waitFrames(page, 5);
    const shot38 = path.join(outDir, '03-post-shock-flow-b38.png');
    await page.screenshot({ path: shot38 });

    // 6. Beat 50 screenshot: Final completed SLA matrix (20 Modules, 80 Score)
    await page.evaluate(() => window.__conduitViewer.setBeat(50));
    await waitFrames(page, 5);
    const shot50 = path.join(outDir, '04-final-b50.png');
    await page.screenshot({ path: shot50 });

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(`Console/Page errors: ${JSON.stringify({ consoleErrors, pageErrors })}`);
    }

    console.log(
      JSON.stringify(
        {
          status: 'VERIFY_OK',
          viewport: { width: 1440, height: 900 },
          playbackAdvanced: `B${s0.beat} -> B${sPlay.beat}`,
          hudCheck36,
          factoryCanvas: canvasPx,
          consoleErrors: 0,
          pageErrors: 0,
          proofScreenshot: proofPath,
          screenshots: [shot0, shot21, shot36, shot38, shot50],
        },
        null,
        2,
      ),
    );
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error('VERIFY_FAILED:', err);
  process.exit(1);
});
