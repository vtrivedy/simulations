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

const outDir = getArg('--out', path.join(os.tmpdir(), 'watershed-viewer-verify'));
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
    executablePath,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const consoleErrors = [];
  const pageErrors = [];

  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const url = tracePath ? `http://127.0.0.1:${port}/?trace=/trace.jsonl` : `http://127.0.0.1:${port}/`;
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForTimeout(550);

    // Gate 1: Live playback advancement check
    const t0 = await page.evaluate(() => window.__watershedViewer.getState().tick);
    await page.waitForTimeout(950);
    const t1 = await page.evaluate(() => window.__watershedViewer.getState().tick);
    if (t1 <= t0) {
      throw new Error(`Playback did not advance: t0=${t0}, t1=${t1}`);
    }

    // Pause for deterministic visual gate snapshots
    await page.evaluate(() => window.__watershedViewer.setPlaying(false));

    // Gate 2: 90/10 Chrome Audit on Default View (1440x900)
    const chromeMetrics = await page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const pill = document.getElementById('hud-pill').getBoundingClientRect();
      const dock = document.getElementById('story-dock').getBoundingClientRect();
      const inspHidden = document.getElementById('inspector-drawer').hidden;
      const detHidden = document.getElementById('details-sheet').hidden;
      const chromeArea = pill.width * pill.height + dock.width * dock.height;
      const worldPct = (1 - chromeArea / (vw * vh)) * 100;
      return { worldPct, inspHidden, detHidden, pillH: pill.height, dockW: dock.width };
    });

    if (!chromeMetrics.inspHidden || !chromeMetrics.detHidden) {
      throw new Error(`Drawers must be hidden by default: ${JSON.stringify(chromeMetrics)}`);
    }
    if (chromeMetrics.worldPct < 90) {
      throw new Error(`90/10 Chrome Gate failed: worldPct=${chromeMetrics.worldPct.toFixed(1)}%`);
    }

    // Shot 1: Opening Fog & Expedition Fan-Out (Overview, T=16)
    await page.evaluate(() => {
      window.__watershedViewer.setTick(16);
      window.__watershedViewer.fitValley();
    });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, '01-opening-mist-overview.png') });

    // Shot 2: Mid-Game Trails + Bridges + Storm #1 Telegraph + Twin-Wing Sync (Overview, T=60)
    await page.evaluate(() => {
      window.__watershedViewer.setTick(60);
      window.__watershedViewer.fitValley();
    });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, '02-storm-jam-and-surge-telegraph.png') });

    // Shot 3: Intimate Close-Up (2.35x) watching 2-Agent Main Crossing Sync / Active Site (T=116)
    await page.evaluate(() => {
      window.__watershedViewer.setTick(116);
      const st = window.__watershedViewer.getState();
      const target = st.focusHint || { x: 15, y: 14 };
      window.__watershedViewer.focusTile(target.x, target.y, 2.35);
    });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, '03-closeup-2agent-bridge-sync.png') });

    // Shot 4: Off-Grid Scout Lantern Bubble vs Full Valley Peek (T=94, V toggle)
    await page.evaluate(() => {
      window.__watershedViewer.setTick(94);
      window.__watershedViewer.fitValley();
      window.__watershedViewer.toggleFogPeek(false);
    });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, '04-offgrid-lantern-fog.png') });

    // Shot 5: Firewatch Golden-Hour Dusk Finale + Full Valley Peek + Click-to-Inspect Drawer (T=185)
    await page.evaluate(() => {
      window.__watershedViewer.setTick(185);
      window.__watershedViewer.fitValley();
      window.__watershedViewer.toggleFogPeek(true);
    });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, '05-dusk-finale-full-valley.png') });

    // Gate 7: Click-to-Inspect open + Esc dismissal check
    await page.evaluate(() => {
      window.__watershedViewer.selectEntity({ kind: 'agent', id: 'birch' });
    });
    await page.waitForTimeout(250);
    const inspOpen = await page.evaluate(() => !document.getElementById('inspector-drawer').hidden);
    if (!inspOpen) throw new Error('Inspector drawer did not open on entity selection');
    await page.screenshot({ path: path.join(outDir, '06-click-to-inspect-ranger.png') });

    await page.keyboard.press('Escape');
    await page.waitForTimeout(180);
    const inspClosed = await page.evaluate(() => document.getElementById('inspector-drawer').hidden);
    if (!inspClosed) throw new Error('Inspector drawer did not close on Escape');

    // Gate 8: Details Sheet open & Esc dismiss check
    await page.click('#btn-details');
    await page.waitForTimeout(200);
    const detOpen = await page.evaluate(() => !document.getElementById('details-sheet').hidden);
    if (!detOpen) throw new Error('Details sheet did not open on click');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(180);
    const detClosed = await page.evaluate(() => document.getElementById('details-sheet').hidden);
    if (!detClosed) throw new Error('Details sheet did not close on Escape');

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(`Console/Page errors: ${JSON.stringify({ consoleErrors, pageErrors })}`);
    }

    console.log(
      JSON.stringify({
        status: 'VERIFY_OK',
        playbackAdvanced: `${t0} -> ${t1}`,
        unobstructedWorldPct: Number(chromeMetrics.worldPct.toFixed(2)),
        consoleErrors: 0,
        pageErrors: 0,
        screenshotsDir: outDir,
      }),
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
