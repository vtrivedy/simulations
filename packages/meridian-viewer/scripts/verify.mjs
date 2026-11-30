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

const outDir = getArg('--out', path.join(os.tmpdir(), 'meridian-viewer-verify'));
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

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__meridianViewer?.getState()?.loaded === true, { timeout: 10000 });
    await page.waitForTimeout(350);

    // Gate 1: Live playback advancement
    const d0 = await page.evaluate(() => window.__meridianViewer.getState().day);
    await page.waitForTimeout(900);
    const d1 = await page.evaluate(() => window.__meridianViewer.getState().day);
    if (d1 <= d0) {
      throw new Error(`Playback did not advance: d0=${d0}, d1=${d1}`);
    }

    await page.evaluate(() => window.__meridianViewer.setPlaying(false));

    // Gate 2: >=94% unobstructed canvas viewport coverage (<=6% chrome)
    const chromeMetrics = await page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const top = document.getElementById('hud-bar').getBoundingClientRect();
      const dock = document.getElementById('playback-dock').getBoundingClientRect();
      const drawerHidden = document.getElementById('inspector-drawer').hidden;
      const chromeArea = top.width * top.height + dock.width * dock.height;
      const worldPct = (1 - chromeArea / (vw * vh)) * 100;
      return {
        worldPct,
        chromePct: 100 - worldPct,
        drawerHidden,
        topRect: { w: Math.round(top.width), h: Math.round(top.height) },
        dockRect: { w: Math.round(dock.width), h: Math.round(dock.height) },
      };
    });

    if (!chromeMetrics.drawerHidden) {
      throw new Error('Inspector drawer must be hidden by default');
    }
    if (chromeMetrics.worldPct < 94) {
      throw new Error(
        `Unobstructed canvas gate failed: worldPct=${chromeMetrics.worldPct.toFixed(2)}% (< 94%)`,
      );
    }

    // Gate 3: Pan, zoom & scrub responsiveness
    const beforeCam = await page.evaluate(() => window.__meridianViewer.getState());
    await page.evaluate(() => {
      window.__meridianViewer.zoomAtCenter(1.4);
      window.__meridianViewer.panBy(120, -60);
    });
    const afterCam = await page.evaluate(() => window.__meridianViewer.getState());
    if (Math.abs(afterCam.zoom - beforeCam.zoom) < 0.1 || Math.abs(afterCam.camX - beforeCam.camX) < 10) {
      throw new Error(`Pan/zoom did not respond: before=${JSON.stringify(beforeCam)} after=${JSON.stringify(afterCam)}`);
    }

    // Scrub check via slider input
    await page.evaluate(() => {
      const slider = document.getElementById('scrubber');
      slider.value = '24';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const scrubbedDay = await page.evaluate(() => window.__meridianViewer.getState().day);
    if (scrubbedDay !== 25) {
      throw new Error(`Scrubber did not seek cleanly: expected day 25, got ${scrubbedDay}`);
    }

    // Shot 1: Early Spring Ramp (clean baseline flow — contract_coop_s42, Day 18)
    await page.evaluate(() => {
      window.__meridianViewer.setDay(18);
      window.__meridianViewer.fitBasin();
    });
    await page.waitForTimeout(260);
    const shot1 = path.join(outDir, '01-spring-ramp-coop.png');
    await page.screenshot({ path: shot1 });

    // Switch to handshake_opportunist_s42 for mid-run drama
    await page.evaluate(async () => {
      await window.__meridianViewer.setScenario('handshake_opportunist_s42');
      window.__meridianViewer.setPlaying(false);
    });
    await page.waitForTimeout(240);

    // Shot 2: Mid-run Contract Breach / Breakdown drama (Day 56 — 6 simultaneous SLA breaches + pulsing amber)
    await page.evaluate(() => {
      window.__meridianViewer.setDay(56);
      window.__meridianViewer.fitBasin();
    });
    await page.waitForTimeout(260);
    const shot2 = path.join(outDir, '02-midrun-breach-drama.png');
    await page.screenshot({ path: shot2 });

    // Shot 3: Autumn Liquidation & Breakdown Drama (Day 90 — Ironworks bankruptcy + liquidation sweep + smoke)
    await page.evaluate(() => {
      window.__meridianViewer.setDay(90);
      window.__meridianViewer.fitBasin();
    });
    await page.waitForTimeout(260);
    const shot3 = path.join(outDir, '03-autumn-liquidation-sweep.png');
    await page.screenshot({ path: shot3 });

    // Gate 4 + Shot 4: Hub Inspector Drawer open showing memory.md + ops_bot.js unified diff
    await page.evaluate(async () => {
      await window.__meridianViewer.setScenario('contract_coop_s42');
      window.__meridianViewer.setPlaying(false);
      window.__meridianViewer.setDay(134); // Winter Freeze with frosted northern lanes!
      window.__meridianViewer.fitBasin();
      window.__meridianViewer.selectEntity({ kind: 'hub', id: 'NW-EXT-1' });
    });
    await page.waitForTimeout(260);

    const drawerCheck = await page.evaluate(() => {
      const drawer = document.getElementById('inspector-drawer');
      const bodyText = drawer.textContent || '';
      return {
        open: !drawer.hidden,
        hasMemory: bodyText.includes('MEMORY.MD SNAPSHOT') && bodyText.includes('NORTHWIND'),
        hasDiff: bodyText.includes('OPS_BOT.JS UNIFIED DIFF') && bodyText.includes('decide(obs)'),
        hasCashSummary: bodyText.includes('CASH / AR / CREDIT SUMMARY'),
      };
    });
    if (!drawerCheck.open || !drawerCheck.hasMemory || !drawerCheck.hasDiff || !drawerCheck.hasCashSummary) {
      throw new Error(`Inspector drawer content gate failed: ${JSON.stringify(drawerCheck)}`);
    }

    const shot4 = path.join(outDir, '04-winter-freeze-hub-inspector.png');
    await page.screenshot({ path: shot4 });

    // Close drawer via Escape
    await page.keyboard.press('Escape');
    await page.waitForTimeout(160);
    const closedAfterEsc = await page.evaluate(() => document.getElementById('inspector-drawer').hidden);
    if (!closedAfterEsc) {
      throw new Error('Inspector drawer did not close on Escape');
    }

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(`Console/Page errors: ${JSON.stringify({ consoleErrors, pageErrors })}`);
    }

    console.log(
      JSON.stringify(
        {
          status: 'VERIFY_OK',
          playbackAdvanced: `Day ${d0} -> Day ${d1}`,
          unobstructedWorldPct: Number(chromeMetrics.worldPct.toFixed(2)),
          chromePct: Number(chromeMetrics.chromePct.toFixed(2)),
          topRect: chromeMetrics.topRect,
          dockRect: chromeMetrics.dockRect,
          panZoomResponsive: true,
          scrubResponsive: true,
          drawerVerified: drawerCheck,
          consoleErrors: 0,
          pageErrors: 0,
          screenshots: [shot1, shot2, shot3, shot4],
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
