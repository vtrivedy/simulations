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

    // Gate 1: Default scenario is luna_market_contracts_s07 & playback advances
    const s0 = await page.evaluate(() => window.__meridianViewer.getState());
    if (s0.scenarioId !== 'luna_market_contracts_s07') {
      throw new Error(`Expected default scenario luna_market_contracts_s07, got ${s0.scenarioId}`);
    }
    await page.waitForTimeout(900);
    const d1 = await page.evaluate(() => window.__meridianViewer.getState().day);
    if (d1 <= s0.day) {
      throw new Error(`Playback did not advance: d0=${s0.day}, d1=${d1}`);
    }

    await page.evaluate(() => window.__meridianViewer.setPlaying(false));

    // Gate 2: >=93% unobstructed canvas viewport coverage with drawer closed
    const chromeMetrics = await page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const top = document.getElementById('hud-bar').getBoundingClientRect();
      const dock = document.getElementById('playback-dock').getBoundingClientRect();
      const drawerHidden = document.getElementById('inspector-drawer').hidden;
      const chromeArea = top.width * top.height + dock.width * dock.height;
      const worldPct = (1 - chromeArea / (vw * vh)) * 100;
      const ribbonText = document.getElementById('agent-ribbon-text')?.textContent || '';
      return {
        worldPct,
        chromePct: 100 - worldPct,
        drawerHidden,
        ribbonText,
        topRect: { w: Math.round(top.width), h: Math.round(top.height) },
        dockRect: { w: Math.round(dock.width), h: Math.round(dock.height) },
      };
    });

    if (!chromeMetrics.drawerHidden) {
      throw new Error('Boardroom/Inspector drawer must be hidden by default');
    }
    if (chromeMetrics.worldPct < 93) {
      throw new Error(
        `Unobstructed canvas gate failed: worldPct=${chromeMetrics.worldPct.toFixed(2)}% (< 93%)`,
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

    // Shot 1: Default luna_market_contracts_s07 live map with CEO HQ badges + on-map speech/deploy callouts + message arcs (Epoch 6 / Day 43)
    await page.evaluate(() => {
      window.__meridianViewer.setDay(43);
      window.__meridianViewer.fitBasin();
      window.__meridianViewer.setCallouts(true);
    });
    await page.waitForTimeout(300);

    const mapCalloutState = await page.evaluate(() => window.__meridianViewer.getState());
    if (!mapCalloutState.showCallouts || mapCalloutState.activeCalloutCount < 1) {
      throw new Error(`Expected active map callout bubbles on Day 43, got ${JSON.stringify(mapCalloutState)}`);
    }
    const shot1 = path.join(outDir, '01-luna-market-live-map.png');
    await page.screenshot({ path: shot1 });

    // Gate 4 + Shot 2: Open Live Boardroom Feed drawer via top-bar Agents button on Epoch 6 (Day 43 — deploys + bilateral chat + context rollover + gpt-6-luna turns!)
    await page.click('#btn-agents');
    await page.waitForTimeout(260);

    const boardroomCheck = await page.evaluate(() => {
      const drawer = document.getElementById('inspector-drawer');
      const bodyText = drawer.textContent || '';
      return {
        open: !drawer.hidden,
        hasRollover: bodyText.includes('Sliding Window:') && bodyText.includes('Evicted:'),
        hasChat: bodyText.includes('BILATERAL NEGOTIATION CHAT') && bodyText.includes('CTR-'),
        hasDeploys: bodyText.includes('LIVE BOT DEPLOYMENTS') && bodyText.includes('ops_bot v'),
        hasTurns: bodyText.includes('AI CEO TURNS & TOOL CALLS') && bodyText.includes('gpt-6-luna'),
        hasToolPills: Boolean(drawer.querySelector('.tool-pill')),
      };
    });
    if (
      !boardroomCheck.open ||
      !boardroomCheck.hasRollover ||
      !boardroomCheck.hasChat ||
      !boardroomCheck.hasDeploys ||
      !boardroomCheck.hasTurns ||
      !boardroomCheck.hasToolPills
    ) {
      throw new Error(`Boardroom drawer content gate failed: ${JSON.stringify(boardroomCheck)}`);
    }

    const shot2 = path.join(outDir, '02-luna-boardroom-feed.png');
    await page.screenshot({ path: shot2 });

    // Verify jumping from Boardroom -> Code Diff / Inspector tab works cleanly
    await page.click('.deploy-diff-btn');
    await page.waitForTimeout(220);
    const inspectorCheck = await page.evaluate(() => {
      const drawer = document.getElementById('inspector-drawer');
      const bodyText = drawer.textContent || '';
      return {
        open: !drawer.hidden,
        hasCashSummary: bodyText.includes('CASH / AR / CREDIT SUMMARY'),
        hasMemory: bodyText.includes('MEMORY.MD SNAPSHOT'),
        hasDiff: bodyText.includes('OPS_BOT.JS UNIFIED DIFF'),
      };
    });
    if (!inspectorCheck.open || !inspectorCheck.hasCashSummary || !inspectorCheck.hasMemory || !inspectorCheck.hasDiff) {
      throw new Error(`Inspector tab jump gate failed: ${JSON.stringify(inspectorCheck)}`);
    }

    // Close drawer via Escape
    await page.keyboard.press('Escape');
    await page.waitForTimeout(160);
    const closedAfterEsc = await page.evaluate(() => document.getElementById('inspector-drawer').hidden);
    if (!closedAfterEsc) {
      throw new Error('Drawer did not close on Escape');
    }

    // Gate 5 + Shot 3: Switch to luna_coop_solo_centralized_s06 (CENTRAL solo mode!)
    await page.evaluate(async () => {
      await window.__meridianViewer.setScenario('luna_coop_solo_centralized_s06');
      window.__meridianViewer.setPlaying(false);
      window.__meridianViewer.setDay(8); // Epoch 1: CENTRAL deploying v2 bots across IW/TW/HC!
      window.__meridianViewer.fitBasin();
      window.__meridianViewer.openBoardroom('ALL');
    });
    await page.waitForTimeout(300);

    const centralCheck = await page.evaluate(() => {
      const st = window.__meridianViewer.getState();
      const drawer = document.getElementById('inspector-drawer');
      const bodyText = drawer.textContent || '';
      return {
        isCentralized: st.isCentralized,
        activeCalloutCount: st.activeCalloutCount,
        hasCentralActor: bodyText.includes('CENTRAL AI'),
        hasCentralMode: bodyText.includes('Centralized Solo AI'),
        hasDeploys: bodyText.includes('LIVE BOT DEPLOYMENTS'),
      };
    });
    if (
      !centralCheck.isCentralized ||
      centralCheck.activeCalloutCount < 1 ||
      !centralCheck.hasCentralActor ||
      !centralCheck.hasCentralMode
    ) {
      throw new Error(`Centralized solo mode gate failed: ${JSON.stringify(centralCheck)}`);
    }

    const shot3 = path.join(outDir, '03-luna-centralized-solo.png');
    await page.screenshot({ path: shot3 });

    // Gate 6: Scripted baseline fallback renders cleanly with 0 errors
    await page.evaluate(async () => {
      await window.__meridianViewer.setScenario('contract_coop_s42');
      window.__meridianViewer.setPlaying(false);
      window.__meridianViewer.setDay(18);
      window.__meridianViewer.openBoardroom('ALL');
    });
    await page.waitForTimeout(220);
    const scriptedCheck = await page.evaluate(() => {
      const bodyText = document.getElementById('inspector-drawer')?.textContent || '';
      return {
        hasScriptedTag: bodyText.includes('Scripted Baseline'),
        calloutCount: window.__meridianViewer.getState().activeCalloutCount,
      };
    });
    if (!scriptedCheck.hasScriptedTag || scriptedCheck.calloutCount < 1) {
      throw new Error(`Scripted baseline compatibility failed: ${JSON.stringify(scriptedCheck)}`);
    }

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(`Console/Page errors: ${JSON.stringify({ consoleErrors, pageErrors })}`);
    }

    console.log(
      JSON.stringify(
        {
          status: 'VERIFY_OK',
          defaultScenario: s0.scenarioId,
          playbackAdvanced: `Day ${s0.day} -> Day ${d1}`,
          unobstructedWorldPct: Number(chromeMetrics.worldPct.toFixed(2)),
          chromePct: Number(chromeMetrics.chromePct.toFixed(2)),
          topRect: chromeMetrics.topRect,
          dockRect: chromeMetrics.dockRect,
          liveRibbonSample: chromeMetrics.ribbonText,
          day43CalloutCount: mapCalloutState.activeCalloutCount,
          boardroomVerified: boardroomCheck,
          inspectorJumpVerified: inspectorCheck,
          centralizedVerified: centralCheck,
          scriptedVerified: scriptedCheck,
          consoleErrors: 0,
          pageErrors: 0,
          screenshots: [shot1, shot2, shot3],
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
