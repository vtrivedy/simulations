import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const distDir = path.resolve(pkgRoot, 'dist');
const outDir = path.resolve(pkgRoot, 'screenshots');
const realCoachedSample = path.resolve(
  pkgRoot,
  '../ctf-eval/sample-replays/coached-starter-vs-rush-twin-bridges.json.gz'
);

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
      if (p === '/__test_coached.json.gz' && fs.existsSync(realCoachedSample)) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        fs.createReadStream(realCoachedSample).pipe(res);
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

async function inspectCanvasPixels(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById('ctf-canvas');
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const data = ctx.getImageData(0, 0, w, h).data;
    const stride = 16; // sample every 16th pixel for speed
    let sampled = 0;
    let nonBg = 0;
    const buckets = new Set();
    for (let i = 0; i < data.length; i += 4 * stride) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      sampled++;
      // Background alabaster is around (240..255, 232..250, 215..242)
      const isBg = r > 225 && g > 218 && b > 198 && Math.abs(r - g) < 20;
      if (!isBg) nonBg++;
      buckets.add(`${r >> 4},${g >> 4},${b >> 4}`);
    }
    return {
      canvasWidth: w,
      canvasHeight: h,
      cssWidth: Math.round(canvas.getBoundingClientRect().width),
      cssHeight: Math.round(canvas.getBoundingClientRect().height),
      nonBlankPct: Number(((nonBg / Math.max(1, sampled)) * 100).toFixed(2)),
      distinctColorBuckets: buckets.size,
    };
  });
}

async function main() {
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(`Build output not found in ${distDir}. Run "npm run build" first.`);
  }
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
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
        console.error('[browser console.error]', msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
      console.error('[browser pageerror]', err.stack || err.message);
    });

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__ctfViewer?.getState()?.loaded === true, { timeout: 10000 });
    await page.waitForTimeout(250);

    // Verify default Auto-Cam & Radio Comms are ON and playback advances automatically
    const s0 = await page.evaluate(() => window.__ctfViewer.getState());
    if (!s0.autoCam || !s0.overlays?.radioArcs) {
      throw new Error(`Expected Auto-Cam and Radio ON by default, got: ${JSON.stringify({ autoCam: s0.autoCam, overlays: s0.overlays })}`);
    }
    await page.waitForTimeout(950);
    const s1 = await page.evaluate(() => window.__ctfViewer.getState());
    if (s1.beat <= s0.beat) {
      throw new Error(`Playback did not advance: beat ${s0.beat} -> ${s1.beat}`);
    }

    // Pause and check >= 90% unobstructed world canvas layout
    await page.evaluate(() => window.__ctfViewer.setPlaying(false));
    const chromeMetrics = await page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const top = document.getElementById('hud-bar').getBoundingClientRect();
      const dock = document.getElementById('playback-dock').getBoundingClientRect();
      const drawerHidden = document.getElementById('telemetry-drawer').hidden;
      const chromeArea = top.width * top.height + dock.width * dock.height;
      const worldPct = (1 - chromeArea / (vw * vh)) * 100;
      return {
        worldPct: Number(worldPct.toFixed(2)),
        drawerHidden,
        topRect: { w: Math.round(top.width), h: Math.round(top.height) },
        dockRect: { w: Math.round(dock.width), h: Math.round(dock.height) },
      };
    });

    if (!chromeMetrics.drawerHidden) {
      throw new Error('Telemetry drawer must be collapsed by default');
    }
    if (chromeMetrics.worldPct < 90) {
      throw new Error(`Unobstructed world canvas gate failed: ${chromeMetrics.worldPct}% (< 90%)`);
    }

    // Verify all 5 Loop 4 showcase .json.gz replays load cleanly via DecompressionStream('gzip')
    const showcaseIds = [
      'coached-starter-vs-rush',
      'tactician-vs-relay',
      'relay-vs-engineer',
      'tactician-vs-fortress',
      'engineer-vs-rush',
    ];
    const showcaseVerified = [];
    for (const sid of showcaseIds) {
      await page.evaluate(async (id) => {
        await window.__ctfViewer.loadBuiltin(id);
        window.__ctfViewer.setPlaying(false);
      }, sid);
      const st = await page.evaluate(() => window.__ctfViewer.getState());
      if (!st.loaded || st.replayId !== sid || st.frameCount < 100) {
        throw new Error(`Showcase replay load failed for ${sid}: ${JSON.stringify(st)}`);
      }
      showcaseVerified.push({ id: sid, frames: st.frameCount, bestActionBeat: st.bestActionBeat });
    }

    // Load tactician-vs-relay (high-action Loop 4 showcase) for Shots 1-3, or demo-match
    await page.evaluate(async () => {
      await window.__ctfViewer.loadBuiltin('tactician-vs-relay');
      window.__ctfViewer.setPlaying(false);
    });

    // === Shot 1: Default 3D Broadcast Cam (Auto-Cam + Radio ON!) at mid-game action beat ===
    const actionBeat = await page.evaluate(() => {
      const st = window.__ctfViewer.getState();
      const b = st.bestActionBeat || 32;
      window.__ctfViewer.setCameraMode('broadcast3d');
      window.__ctfViewer.setAutoCam(true);
      window.__ctfViewer.setPerspective('all');
      window.__ctfViewer.setOverlay('passBolaArcs', true);
      window.__ctfViewer.setOverlay('visionCones', false);
      window.__ctfViewer.setOverlay('radioArcs', true);
      window.__ctfViewer.setOverlay('carrierHeatmap', false);
      window.__ctfViewer.setDrawer(false);
      window.__ctfViewer.setBeat(b);
      return b;
    });
    await page.waitForTimeout(300);
    const shot1Pixels = await inspectCanvasPixels(page);
    if (shot1Pixels.nonBlankPct < 20 || shot1Pixels.distinctColorBuckets < 25) {
      throw new Error(`Shot 1 canvas appears blank/under-rendered: ${JSON.stringify(shot1Pixels)}`);
    }
    const shot1 = path.join(outDir, '01-broadcast-3d.png');
    await page.screenshot({ path: shot1 });

    // === Shot 2: Tactical Overhead Cam with Vision Cones + Heatmap + Radio Arcs + Grid ===
    await page.evaluate((b) => {
      window.__ctfViewer.setCameraMode('tactical2d');
      window.__ctfViewer.setPerspective('all');
      window.__ctfViewer.setOverlay('visionCones', true);
      window.__ctfViewer.setOverlay('radioArcs', true);
      window.__ctfViewer.setOverlay('carrierHeatmap', true);
      window.__ctfViewer.setOverlay('passBolaArcs', true);
      window.__ctfViewer.setOverlay('gridCoords', true);
      window.__ctfViewer.setBeat(Math.min(115, b + 12));
    }, actionBeat);
    await page.waitForTimeout(240);
    const shot2Pixels = await inspectCanvasPixels(page);
    if (shot2Pixels.nonBlankPct < 25) {
      throw new Error(`Shot 2 tactical canvas under-rendered: ${JSON.stringify(shot2Pixels)}`);
    }
    const shot2 = path.join(outDir, '02-tactical-overlays.png');
    await page.screenshot({ path: shot2 });

    // === Shot 3: Ember Fog Filter + Open Telemetry/Stats Drawer ===
    await page.evaluate((b) => {
      window.__ctfViewer.setCameraMode('broadcast3d');
      window.__ctfViewer.setPerspective('ember');
      window.__ctfViewer.setOverlay('visionCones', true);
      window.__ctfViewer.setOverlay('radioArcs', false);
      window.__ctfViewer.setOverlay('carrierHeatmap', false);
      window.__ctfViewer.setOverlay('gridCoords', false);
      window.__ctfViewer.setBeat(b);
      window.__ctfViewer.setDrawer(true, 'stats');
      window.__ctfViewer.setStatsScope(true);
    }, actionBeat);
    await page.waitForTimeout(240);
    const drawerStatsCheck = await page.evaluate(() => {
      const el = document.getElementById('telemetry-drawer');
      const txt = el.textContent || '';
      return {
        open: !el.hidden,
        hasScorecard: txt.includes('VERB UTILIZATION SCORECARD'),
        hasThrows: txt.includes('Throws Attempted') && txt.includes('Throws Caught'),
        hasPlanks: txt.includes('Planks Placed') && txt.includes('Slow-Bolas Landed'),
      };
    });
    if (!drawerStatsCheck.open || !drawerStatsCheck.hasScorecard || !drawerStatsCheck.hasThrows || !drawerStatsCheck.hasPlanks) {
      throw new Error(`Stats drawer check failed: ${JSON.stringify(drawerStatsCheck)}`);
    }
    const shot3Pixels = await inspectCanvasPixels(page);
    const shot3 = path.join(outDir, '03-fog-and-drawer.png');
    await page.screenshot({ path: shot3 });

    // === Shot 4: Side-by-Side Fork Compare Mode (demo-match vs demo-fork) ===
    await page.evaluate(async () => {
      window.__ctfViewer.setDrawer(false);
      window.__ctfViewer.setPerspective('all');
      window.__ctfViewer.setCameraMode('broadcast3d');
      window.__ctfViewer.setOverlay('visionCones', false);
      window.__ctfViewer.setOverlay('passBolaArcs', true);
      window.__ctfViewer.setOverlay('radioArcs', false);
      await window.__ctfViewer.setForkCompare(true);
      window.__ctfViewer.setBeat(112);
    });
    await page.waitForTimeout(280);
    const forkState = await page.evaluate(() => window.__ctfViewer.getState());
    if (!forkState.forkCompare || !forkState.forkLoaded || forkState.firstDivergenceBeat === null) {
      throw new Error(`Fork compare state invalid: ${JSON.stringify(forkState)}`);
    }
    const shot4Pixels = await inspectCanvasPixels(page);
    if (shot4Pixels.nonBlankPct < 15 || shot4Pixels.distinctColorBuckets < 25) {
      throw new Error(`Shot 4 fork compare canvas under-rendered: ${JSON.stringify(shot4Pixels)}`);
    }
    const shot4 = path.join(outDir, '04-fork-compare.png');
    await page.screenshot({ path: shot4 });

    // === Shot 5: Real Mode B coached-starter-vs-rush-twin-bridges.json.gz with Coach / Diff Drawer + Strategy Ribbon ===
    await page.evaluate(async () => {
      await window.__ctfViewer.setForkCompare(false);
      await window.__ctfViewer.loadBuiltin('coached-starter-vs-rush');
      window.__ctfViewer.setPlaying(false);
      window.__ctfViewer.setCameraMode('broadcast3d');
      window.__ctfViewer.setAutoCam(true);
      window.__ctfViewer.setPerspective('all');
      window.__ctfViewer.setOverlay('passBolaArcs', true);
      window.__ctfViewer.setOverlay('visionCones', false);
      window.__ctfViewer.setOverlay('radioArcs', true);
      window.__ctfViewer.setOverlay('carrierHeatmap', false);
      window.__ctfViewer.setOverlay('gridCoords', false);
      window.__ctfViewer.setBeat(28);
      window.__ctfViewer.setDrawer(true, 'coach');
    });
    await page.waitForTimeout(300);
    const realCoachedCheck = await page.evaluate(() => {
      const drawer = document.getElementById('telemetry-drawer');
      const drawerTxt = drawer?.textContent || '';
      const coachTicks = document.querySelectorAll('#timeline-ticks .tl-coach').length;
      const diffBlocks = document.querySelectorAll('#telemetry-drawer .diff-block').length;
      const ribbon = document.getElementById('strategy-ribbon');
      const comms = document.getElementById('comms-ticker');
      const commsRows = comms ? comms.querySelectorAll('.comms-row').length : 0;
      return {
        loaded: window.__ctfViewer.getState().loaded,
        replayId: window.__ctfViewer.getState().replayId,
        frameCount: window.__ctfViewer.getState().frameCount,
        autoCam: window.__ctfViewer.getState().autoCam,
        radioOn: window.__ctfViewer.getState().overlays.radioArcs,
        coachTicks,
        diffBlocks,
        hasSummaryBar: Boolean(document.querySelector('#telemetry-drawer .coach-summary-bar')),
        hasDirective: drawerTxt.includes('Directive:') || drawerTxt.includes('Calls:'),
        strategyRibbonVisible: ribbon ? !ribbon.hidden : false,
        commsTickerVisible: comms ? !comms.hidden : false,
        commsRows,
        emberPlan: document.getElementById('strat-ember-text')?.textContent || '',
        tidePlan: document.getElementById('strat-tide-text')?.textContent || '',
      };
    });
    if (
      !realCoachedCheck.loaded ||
      realCoachedCheck.coachTicks < 1 ||
      !realCoachedCheck.hasSummaryBar ||
      !realCoachedCheck.strategyRibbonVisible ||
      !realCoachedCheck.commsTickerVisible ||
      realCoachedCheck.commsRows < 1
    ) {
      throw new Error(`Real Mode B coached replay check failed: ${JSON.stringify(realCoachedCheck)}`);
    }
    const shot5Pixels = await inspectCanvasPixels(page);
    if (shot5Pixels.nonBlankPct < 15 || shot5Pixels.distinctColorBuckets < 25) {
      throw new Error(`Shot 5 Mode B Coach/Diff canvas under-rendered: ${JSON.stringify(shot5Pixels)}`);
    }
    const shot5 = path.join(outDir, '05-mode-b-coach-diff.png');
    await page.screenshot({ path: shot5 });

    // === Bonus Gate + Shot 6: Verify Radio toggle + 4v4 Bo5 (8-player) + HP Pips + Overdrive + Chalkboard Arrows + Ground Smoke ===
    const fourVFourBo5Check = await page.evaluate(async () => {
      window.__ctfViewer.setOverlay('radioArcs', false);
      const hiddenWhenRadioOff = document.getElementById('comms-ticker')?.hidden === true;

      // Build a rich 4v4 Best-of-5 (8-player) replay sliced cleanly from demo-match with all v3 features!
      const resp = await fetch('./replays/demo-match.json');
      const base = await resp.json();
      const mapSeat = (p, idx) => ({
        ...p,
        id: idx,
        team: idx < 4 ? 0 : 1,
        hp: idx === 1 || idx === 5 ? 1 : 2,
        maxHp: 2,
        overdriveTicks: idx === 0 ? 40 : 0,
      });
      const frames4v4 = base.frames.slice(0, 14).map((f, bi) => {
        const players = [...f.players.slice(0, 4), ...f.players.slice(6, 10)].map(mapSeat);
        const orders = [...f.orders.slice(0, 4), ...f.orders.slice(6, 10)];
        const extraEvents = [...f.events];
        if (bi === 2) {
          extraEvents.push({
            tick: f.tick,
            type: 'shield_break',
            actor: 0,
            target: 5,
            team: 0,
            x: players[5].x,
            z: players[5].z,
          });
          extraEvents.push({
            tick: f.tick,
            type: 'powerup_claim',
            actor: 0,
            team: 0,
            x: players[0].x,
            z: players[0].z,
          });
        }
        return {
          ...f,
          round: 3,
          seriesScore: [2, 1],
          players,
          orders,
          smokes: [
            {
              id: 'sm_v3',
              team: 0,
              x: 22,
              z: 10,
              radius: 1,
              createdTick: 0,
              expiresTick: f.tick + 60,
              createdBy: 2,
            },
          ],
          powerups: [
            {
              id: 'od_mid',
              kind: 'overdrive',
              x: 24,
              z: 16,
              active: true,
              claimed: false,
            },
          ],
          radio: [
            [{ from: 0, tick: f.tick, text: 'Overdrive online — pushing North bridge with E2 smoke!' }],
            [{ from: 4, tick: f.tick, text: 'Shield cracked on I5, collapsing to South ridge.' }],
          ],
          events: extraEvents,
        };
      });
      const rec4v4 = {
        ...base,
        family: 'broken_river',
        config: {
          ...base.config,
          family: 'broken_river',
          kits: [
            ['runner', 'runner', 'engineer', 'interceptor'],
            ['runner', 'interceptor', 'engineer', 'interceptor'],
          ],
        },
        meta: {
          format: '4v4-bo5',
          bestOf: 5,
          teamModels: ['gpt-6-luna', 'claude-haiku-4-5'],
        },
        roundPlans: [
          {
            beat: 1,
            round: 3,
            team: 0,
            arrows: [
              { seatId: 0, kit: 'runner', label: 'R0 → NORTH', points: [[6, 5], [16, 5], [26, 5], [38, 8]] },
              { seatId: 2, kit: 'engineer', label: 'E2 → BRIDGE', points: [[6, 11], [15, 11], [22, 11]] },
            ],
          },
          {
            beat: 1,
            round: 3,
            team: 1,
            arrows: [
              { seatId: 4, kit: 'runner', label: 'R4 → SOUTH', points: [[41, 18], [30, 18], [21, 18]] },
              { seatId: 5, kit: 'interceptor', label: 'I5 → RELIC', points: [[40, 14], [32, 15], [24, 16]] },
            ],
          },
        ],
        frames: frames4v4,
      };
      window.__ctfViewer.setDrawer(false);
      window.__ctfViewer.setAutoCam(false);
      window.__ctfViewer.resetCamera();
      window.__ctfViewer.setPerspective('all');
      window.__ctfViewer.loadRecord(rec4v4, '4v4 Bo5 · Broken River');
      window.__ctfViewer.setOverlay('radioArcs', true);
      window.__ctfViewer.setBeat(2.4);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return {
        hiddenWhenRadioOff,
        emberLabel: document.getElementById('ember-team-lbl')?.textContent || '',
        tideLabel: document.getElementById('tide-team-lbl')?.textContent || '',
        seriesBadge: document.getElementById('hud-half')?.textContent || '',
        scoreEmber: document.getElementById('score-ember')?.textContent || '',
        scoreTide: document.getElementById('score-tide')?.textContent || '',
        commsVisible: document.getElementById('comms-ticker')?.hidden === false,
        commsCount: document.querySelectorAll('#comms-ticker .comms-row').length,
      };
    });
    if (
      !fourVFourBo5Check.hiddenWhenRadioOff ||
      !fourVFourBo5Check.emberLabel.includes('gpt-6-luna') ||
      !fourVFourBo5Check.tideLabel.includes('claude-haiku-4-5') ||
      fourVFourBo5Check.seriesBadge !== 'R3 / Bo5' ||
      fourVFourBo5Check.scoreEmber !== '2' ||
      fourVFourBo5Check.scoreTide !== '1' ||
      !fourVFourBo5Check.commsVisible
    ) {
      throw new Error(`4v4 Bo5 / v3 visual gate failed: ${JSON.stringify(fourVFourBo5Check)}`);
    }
    const shot6Pixels = await inspectCanvasPixels(page);
    const shot6 = path.join(outDir, '06-v3-4v4-bo5-chalkboard.png');
    await page.screenshot({ path: shot6 });

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(`Console/Page errors detected: ${JSON.stringify({ consoleErrors, pageErrors })}`);
    }

    console.log(
      JSON.stringify(
        {
          status: 'VERIFY_OK',
          viewport: { width: 1440, height: 900 },
          unobstructedWorldPct: chromeMetrics.worldPct,
          chromeMetrics,
          playbackAdvanced: `B${s0.beat} -> B${s1.beat}`,
          showcaseReplaysVerified: showcaseVerified,
          actionBeat,
          drawerStatsCheck,
          realCoachedCheck,
          fourVFourBo5Check,
          forkCompare: {
            active: forkState.forkCompare,
            firstDivergenceBeat: forkState.firstDivergenceBeat,
            beatCaptured: forkState.beat,
          },
          canvasChecks: {
            broadcast3d: shot1Pixels,
            tactical2d: shot2Pixels,
            fogAndDrawer: shot3Pixels,
            forkCompare: shot4Pixels,
            modeBCoachDiff: shot5Pixels,
            v3Bo5Chalkboard: shot6Pixels,
          },
          consoleErrors: 0,
          pageErrors: 0,
          screenshots: [shot1, shot2, shot3, shot4, shot5, shot6],
        },
        null,
        2
      )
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
