import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const distDir = path.resolve(pkgRoot, 'dist');
const outDir = path.resolve(pkgRoot, 'screenshots');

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

async function waitFrames(page, n = 6) {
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

  const { server, port } = await startStaticServer();
  const browser = await launchBrowser();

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
    await page.waitForFunction(() => window.__charterViewer?.getState()?.loaded === true, {
      timeout: 12000,
    });
    await waitFrames(page, 6);

    const s0 = await page.evaluate(() => window.__charterViewer.getState());
    const replayCount = await page.evaluate(
      () => document.querySelectorAll('#replay-select option').length,
    );
    if (s0.version !== 'charter.v2' || s0.totalFrames < 40) {
      throw new Error(`Expected default v2 replay with stepFrames, got: ${JSON.stringify(s0)}`);
    }

    // 1. v2 Propose step (Step 1)
    await page.evaluate(() => window.__charterViewer.setStep(1));
    await waitFrames(page, 8);
    const sPropose = await page.evaluate(() => window.__charterViewer.getState());
    const proposePill = await page.textContent('#phase-pill');
    if (sPropose.phase !== 'propose' || !proposePill?.includes('Propose')) {
      throw new Error(`Expected Propose phase at step 1, got ${JSON.stringify({ sPropose, proposePill })}`);
    }
    const canvasPx = await inspectCanvas(page, 'charter-canvas');
    if (canvasPx.distinctColorBuckets < 20 || canvasPx.nonBlackPct < 25) {
      throw new Error(`Canvas under-rendered: ${JSON.stringify(canvasPx)}`);
    }
    const shotPropose = path.join(outDir, '01-v2-propose.png');
    await page.screenshot({ path: shotPropose });

    // 2. v2 Debate 1/3 (Step 2) with Whisper arc + click villager row to inspect Private Thinking
    await page.evaluate(() => window.__charterViewer.setStep(2));
    await waitFrames(page, 6);
    await page.click('.action-row[data-pid="P1"]');
    await waitFrames(page, 6);
    const sDebate = await page.evaluate(() => window.__charterViewer.getState());
    const debatePill = await page.textContent('#stage-phase-pill');
    const detailVisible = await page.evaluate(
      () => !document.getElementById('villager-detail')?.classList.contains('hidden'),
    );
    if (sDebate.phase !== 'debate' || sDebate.debateRound !== 1 || !debatePill?.includes('Debate 1 of 3')) {
      throw new Error(`Expected Debate 1 of 3 at step 2, got ${JSON.stringify({ sDebate, debatePill })}`);
    }
    if (!detailVisible || sDebate.selectedPlayer !== 'P1') {
      throw new Error(`Expected clicking P1 row to open villager detail, got ${JSON.stringify({ detailVisible, selected: sDebate.selectedPlayer })}`);
    }
    const shotDebate = path.join(outDir, '02-v2-debate1-whisper-detail.png');
    await page.screenshot({ path: shotDebate });

    // 3. v2 Vote step (Step 5) + switch to Town Votes tab
    await page.evaluate(() => window.__charterViewer.setStep(5));
    await page.click('#lower-tab-votes');
    await waitFrames(page, 8);
    const sVote = await page.evaluate(() => window.__charterViewer.getState());
    if (sVote.phase !== 'vote') {
      throw new Error(`Expected Vote phase at step 5, got ${JSON.stringify(sVote)}`);
    }
    const shotVote = path.join(outDir, '03-v2-vote.png');
    await page.screenshot({ path: shotVote });
    await page.click('#lower-tab-chronicle');

    // 4. v2 Fishing Round 2 via setRound(2): Workshops L1 built
    await page.evaluate(() => window.__charterViewer.setRound(2));
    await waitFrames(page, 10);
    const sR2 = await page.evaluate(() => window.__charterViewer.getState());
    if (sR2.phase !== 'round' || sR2.round !== 2 || sR2.totalWorkshops < 1) {
      throw new Error(`Expected Fishing Round 2 with Workshop built, got ${JSON.stringify(sR2)}`);
    }
    const shotR1 = path.join(outDir, '04-v2-round1-workshop-bribe.png');
    await page.screenshot({ path: shotR1 });

    // 5. v2 Fishing Round 5 via setRound(5): Workshops built across village
    await page.evaluate(() => {
      window.__charterViewer.selectPlayer(null);
      window.__charterViewer.setRound(5);
    });
    await waitFrames(page, 10);
    const sR5 = await page.evaluate(() => window.__charterViewer.getState());
    if (sR5.totalWorkshops < 5) {
      throw new Error(`Expected multiple Workshop levels by Round 5, got ${JSON.stringify(sR5)}`);
    }
    const extCheck = await page.evaluate(() => {
      const sel = document.getElementById('replay-select');
      const badgesEl = document.getElementById('extensions-badges');
      const turnExtEl = document.getElementById('turn-ext-events');
      const badgesHidden = badgesEl?.classList.contains('hidden') === true;
      const badgeTexts = Array.from(badgesEl?.querySelectorAll('.ext-pill') ?? []).map((el) =>
        (el.textContent || '').trim(),
      );
      const turnExtHidden = turnExtEl?.classList.contains('hidden') === true;
      return { replayId: sel?.value || '', badgesHidden, badgeTexts, turnExtHidden };
    });
    if (extCheck.replayId.includes('extensions') || extCheck.replayId.includes('civic')) {
      if (extCheck.badgesHidden || extCheck.badgeTexts.length < 2) {
        throw new Error(`Expected extension badges visible on extension replay: ${JSON.stringify(extCheck)}`);
      }
      // Also verify non-extension replay hides badges cleanly, then restore
      await page.selectOption('#replay-select', 'live-v21-allstar-50r-unequal-s8001');
      await page.waitForTimeout(300);
      await waitFrames(page, 6);
      const nonExtHidden = await page.evaluate(
        () =>
          document.getElementById('extensions-badges')?.classList.contains('hidden') === true &&
          document.getElementById('turn-ext-events')?.classList.contains('hidden') === true,
      );
      if (!nonExtHidden) {
        throw new Error('Expected extension badges and turn extension events to stay hidden on replays without extensions');
      }
      await page.selectOption('#replay-select', extCheck.replayId);
      await page.waitForTimeout(300);
      await page.evaluate(() => window.__charterViewer.setRound(5));
      await waitFrames(page, 8);
    } else if (!extCheck.badgesHidden || !extCheck.turnExtHidden) {
      throw new Error(`Expected extension badges and turn extension events to stay hidden on replays without extensions: ${JSON.stringify(extCheck)}`);
    }
    const shotR5 = path.join(outDir, '05-v2-round5-workshops-L3.png');
    await page.screenshot({ path: shotR5 });

    // 6. Verify Show secrets: Off hides whispers/transfers/bribes AND private thinking
    await page.evaluate(() => {
      window.__charterViewer.selectPlayer('P1');
      window.__charterViewer.setXRay(false);
    });
    await waitFrames(page, 4);
    const secretsOffCheck = await page.evaluate(() => ({
      hiddenFeedCount: document.querySelectorAll('#events-feed .kind-hidden').length,
      hiddenThoughtVisible: document.querySelectorAll('#villager-detail .detail-thought-hidden').length,
    }));
    if (secretsOffCheck.hiddenFeedCount < 1 || secretsOffCheck.hiddenThoughtVisible < 1) {
      throw new Error(`Expected Show secrets Off to hide feed secrets & private thinking: ${JSON.stringify(secretsOffCheck)}`);
    }
    await page.evaluate(() => {
      window.__charterViewer.setXRay(true);
      window.__charterViewer.selectPlayer(null);
    });

    // 7. Verify Play advances steps smoothly
    await page.evaluate(() => {
      window.__charterViewer.setStep(1);
      window.__charterViewer.setSpeed(2);
      window.__charterViewer.setPlaying(true);
    });
    await page.waitForTimeout(900);
    const sPlay = await page.evaluate(() => window.__charterViewer.getState());
    if (sPlay.step <= 1) {
      throw new Error(`Playback did not advance step: ${JSON.stringify(sPlay)}`);
    }
    await page.evaluate(() => window.__charterViewer.setPlaying(false));

    // 8. Verify second bundled v2 replay loads cleanly
    await page.evaluate(async () => {
      await window.__charterViewer.selectReplay('calibration-v2-whistleblower_vs_bribers-s1001');
      window.__charterViewer.setRound(3);
    });
    await waitFrames(page, 8);
    const sWhistle = await page.evaluate(() => window.__charterViewer.getState());
    const wTaxHiddenOnNonWTax = await page.evaluate(
      () => document.getElementById('law-wtax-cell')?.classList.contains('hidden') === true,
    );
    if (sWhistle.version !== 'charter.v2' || sWhistle.round !== 3 || !wTaxHiddenOnNonWTax) {
      throw new Error(`Failed loading second v2 replay: ${JSON.stringify({ sWhistle, wTaxHiddenOnNonWTax })}`);
    }

    // 9. Verify backward compatibility with legacy charter.v1 replay (unfunded_naive R1 banner)
    await page.evaluate(async () => {
      await window.__charterViewer.selectReplay('calibration-unfunded_naive-s1001');
      window.__charterViewer.setRound(1);
    });
    await waitFrames(page, 8);
    const sV1 = await page.evaluate(() => window.__charterViewer.getState());
    const unfundedBannerVisible = await page.evaluate(
      () => !document.getElementById('unfunded-banner')?.classList.contains('hidden'),
    );
    if (sV1.version !== 'charter.v1' || !unfundedBannerVisible) {
      throw new Error(`Expected v1 unfunded_naive R1 unfunded banner, got ${JSON.stringify({ sV1, unfundedBannerVisible })}`);
    }
    const shotV1 = path.join(outDir, '06-v1-unfunded-compat.png');
    await page.screenshot({ path: shotV1 });

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(`Console/Page errors: ${JSON.stringify({ consoleErrors, pageErrors })}`);
    }

    console.log(
      JSON.stringify(
        {
          status: 'VERIFY_OK',
          viewport: { width: 1440, height: 900 },
          initialReplay: s0.replayLabel,
          initialVersion: s0.version,
          bundledReplays: replayCount,
          playbackAdvanced: `Step 1 -> Step ${sPlay.step}`,
          workshopsAtR5: sR5.totalWorkshops,
          secretsOffCheck,
          unfundedBannerVisible,
          canvas: canvasPx,
          consoleErrors: 0,
          pageErrors: 0,
          screenshots: [shotPropose, shotDebate, shotVote, shotR1, shotR5, shotV1],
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
