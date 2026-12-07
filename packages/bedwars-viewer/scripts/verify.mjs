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
  '/Users/vivektrivedy/.gemini/antigravity/brain/f58ac5e2-e271-4228-a025-c0deb8a849e0/bedwars-viewer-check.png';
const match2Beat07Path =
  '/Users/vivektrivedy/.gemini/antigravity/brain/f58ac5e2-e271-4228-a025-c0deb8a849e0/bedwars-clarity-beat07.png';
const match2Beat58Path =
  '/Users/vivektrivedy/.gemini/antigravity/brain/f58ac5e2-e271-4228-a025-c0deb8a849e0/bedwars-clarity-beat58.png';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
  '.json': 'application/json; charset=utf-8',
  '.gz': 'application/octet-stream',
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

async function inspectCanvasPixels(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById('bedwars-canvas');
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const data = ctx.getImageData(0, 0, w, h).data;
    const stride = 20;
    let sampled = 0;
    let nonSky = 0;
    const buckets = new Set();
    for (let i = 0; i < data.length; i += 4 * stride) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      sampled++;
      // Pure sky gradient has b > r + 25 and b > g
      const isSky = b > r + 30 && b > g + 10;
      if (!isSky) nonSky++;
      buckets.add(`${r >> 4},${g >> 4},${b >> 4}`);
    }
    return {
      canvasWidth: w,
      canvasHeight: h,
      nonSkyPct: Number(((nonSky / Math.max(1, sampled)) * 100).toFixed(2)),
      distinctColorBuckets: buckets.size,
    };
  });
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
        // Ignore expected 404 when probing optional live-bedwars.json in static dist verify
        const txt = msg.text();
        if (txt.includes('404') && txt.includes('live-bedwars.json')) return;
        consoleErrors.push(txt);
        console.error('[browser console.error]', txt);
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
      console.error('[browser pageerror]', err.stack || err.message);
    });

    await page.goto(`http://127.0.0.1:${port}/?replay=./replays/demo-bedwars.json`, {
      waitUntil: 'networkidle',
    });
    await page.waitForFunction(() => window.__bedwarsViewer?.getState()?.loaded === true, {
      timeout: 12000,
    });
    await page.waitForTimeout(250);

    // 1. Verify automatic playback advances
    const s0 = await page.evaluate(() => window.__bedwarsViewer.getState());
    await page.waitForTimeout(800);
    const s1 = await page.evaluate(() => window.__bedwarsViewer.getState());
    if (s1.beat <= s0.beat && s1.frameIdx <= s0.frameIdx) {
      throw new Error(`Playback did not advance: ${JSON.stringify({ s0, s1 })}`);
    }

    // 1b. Capture Beat-0 Intro Title Card screenshot
    await page.evaluate(async () => {
      window.__bedwarsViewer.setPlaying(false);
      window.__bedwarsViewer.setCameraMode('broadcast3d');
      window.__bedwarsViewer.setAutoCam(false);
      window.__bedwarsViewer.resetCamera();
      window.__bedwarsViewer.setPerspective('all');
      window.__bedwarsViewer.setDrawer(false);
      window.__bedwarsViewer.setBeat(0);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    await page.waitForTimeout(160);
    const shot0 = path.join(outDir, '00-intro-beat0.png');
    await page.screenshot({ path: shot0 });

    // 2. Capture Main Proof Screenshot (Mid-game action beat with Action Pills, Carried Loot, and Big Broadcast Banner!)
    const actionBeat = await page.evaluate(async () => {
      const st = window.__bedwarsViewer.getState();
      // Prefer a mid-game bed break or void kill beat over match_end so action pills + loot badges shine
      const midSlowMo = (st.slowMoFocusBeats || []).find((b) => b >= 10 && b < st.frameCount - 2);
      const target = midSlowMo ?? st.bestActionBeat ?? Math.min(17, st.frameCount - 1);
      window.__bedwarsViewer.setPlaying(false);
      window.__bedwarsViewer.setCameraMode('broadcast3d');
      window.__bedwarsViewer.setAutoCam(false);
      window.__bedwarsViewer.resetCamera();
      window.__bedwarsViewer.setPerspective('all');
      window.__bedwarsViewer.setOverlay('comms', true);
      window.__bedwarsViewer.setDrawer(false);
      window.__bedwarsViewer.setBeat(target);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return target;
    });
    await page.waitForTimeout(220);

    const shot1Pixels = await inspectCanvasPixels(page);
    if (shot1Pixels.distinctColorBuckets < 25) {
      throw new Error(`3D canvas appears blank/under-rendered: ${JSON.stringify(shot1Pixels)}`);
    }

    const hudCheck = await page.evaluate(() => {
      const cards = document.querySelectorAll('#scoreboard .team-card').length;
      const publicVisible = document.getElementById('comms-public')?.hidden === false;
      const privateVisible = document.getElementById('comms-private')?.hidden === false;
      const publicRows = document.querySelectorAll('#comms-public .comms-row').length;
      const privateRows = document.querySelectorAll('#comms-private .comms-row').length;
      const drawerHidden = document.getElementById('inspector-drawer')?.hidden === true;
      return { cards, publicVisible, privateVisible, publicRows, privateRows, drawerHidden };
    });
    if (hudCheck.cards !== 4 || !hudCheck.drawerHidden || !hudCheck.publicVisible || !hudCheck.privateVisible) {
      throw new Error(`HUD check failed: ${JSON.stringify(hudCheck)}`);
    }

    const shot1 = path.join(outDir, '01-broadcast-3d.png');
    await page.screenshot({ path: shot1 });
    await page.screenshot({ path: proofPath });

    // 3. Tactical 2D + Red Fog-of-War + Inspector Stats Drawer
    await page.evaluate(async (b) => {
      window.__bedwarsViewer.setCameraMode('tactical2d');
      window.__bedwarsViewer.setPerspective('red');
      window.__bedwarsViewer.setOverlay('gridCoords', true);
      window.__bedwarsViewer.setDrawer(true, 'stats');
      window.__bedwarsViewer.setBeat(b);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }, actionBeat);
    await page.waitForTimeout(200);
    const shot2 = path.join(outDir, '02-tactical-2d-fog-stats.png');
    await page.screenshot({ path: shot2 });

    // 4. 3D Broadcast + Player Gear Inspector Drawer
    await page.evaluate(async (b) => {
      window.__bedwarsViewer.setCameraMode('broadcast3d');
      window.__bedwarsViewer.setPerspective('all');
      window.__bedwarsViewer.setOverlay('gridCoords', false);
      window.__bedwarsViewer.setSelectedSeat(0);
      window.__bedwarsViewer.setDrawer(true, 'player');
      window.__bedwarsViewer.setBeat(b);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }, actionBeat);
    await page.waitForTimeout(200);
    const playerCheck = await page.evaluate(() => {
      const txt = document.getElementById('inspector-drawer')?.textContent || '';
      return {
        hasInventory: txt.includes('Inventory'),
        hasSword: txt.includes('Sword:'),
        hasArmor: txt.includes('Armor:'),
      };
    });
    if (!playerCheck.hasInventory || !playerCheck.hasSword || !playerCheck.hasArmor) {
      throw new Error(`Player inspector check failed: ${JSON.stringify(playerCheck)}`);
    }
    const shot3 = path.join(outDir, '03-3d-player-inspector.png');
    await page.screenshot({ path: shot3 });

    // 5. Match 2 (bedwars-8agents-codex-vs-claude) clarity proof screenshots at Beat 7 & Beat 58
    await page.evaluate(async () => {
      await window.__bedwarsViewer.loadBuiltin('bedwars-8agents-codex-vs-claude');
      window.__bedwarsViewer.setPlaying(false);
      window.__bedwarsViewer.setCameraMode('broadcast3d');
      window.__bedwarsViewer.setAutoCam(false);
      window.__bedwarsViewer.resetCamera();
      window.__bedwarsViewer.setPerspective('all');
      window.__bedwarsViewer.setOverlay('comms', true);
      window.__bedwarsViewer.setDrawer(false);
      window.__bedwarsViewer.setBeat(7);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    await page.waitForTimeout(220);
    await page.screenshot({ path: match2Beat07Path });

    await page.evaluate(async () => {
      window.__bedwarsViewer.setBeat(58);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    await page.waitForTimeout(220);
    await page.screenshot({ path: match2Beat58Path });

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(`Console/Page errors: ${JSON.stringify({ consoleErrors, pageErrors })}`);
    }

    console.log(
      JSON.stringify(
        {
          status: 'VERIFY_OK',
          viewport: { width: 1440, height: 900 },
          playbackAdvanced: `B${s0.beat} -> B${s1.beat}`,
          actionFrameIdx: actionBeat,
          hudCheck,
          playerCheck,
          canvasCheck3D: shot1Pixels,
          consoleErrors: 0,
          pageErrors: 0,
          proofScreenshot: proofPath,
          match2Proofs: [match2Beat07Path, match2Beat58Path],
          slowMoBeatsCount: s1.slowMoFocusBeats.length,
          screenshots: [shot0, shot1, shot2, shot3],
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
