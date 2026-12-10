import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const distDir = path.resolve(pkgRoot, 'dist');
const TMP = '/tmp/charter-mp4-frames';
const DOWNLOADS_MP4 = '/Users/vivektrivedy/Downloads/charter-highlight.mp4';
const ARTIFACT_MP4 =
  '/Users/vivektrivedy/.gemini/antigravity/brain/1c7264cf-7249-4e5c-83fa-ba656e07a0e0/charter-highlight.mp4';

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

async function waitFrames(page, n = 2) {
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
  const targetReplayId = process.argv[2] || 'live-self_gov_inspector-claude-s5001';
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('Build dist/ first with npm run build');
  }

  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  fs.mkdirSync(path.dirname(ARTIFACT_MP4), { recursive: true });

  const { server, port } = await startStaticServer();
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  let idx = 0;
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__charterViewer?.getState()?.loaded === true, {
      timeout: 12000,
    });

    await page.evaluate(async (id) => {
      await window.__charterViewer.selectReplay(id);
    }, targetReplayId);

    const snapAnimated = async (frameCount) => {
      for (let i = 0; i < frameCount; i++) {
        await waitFrames(page, 2);
        const file = path.join(TMP, `f-${String(idx).padStart(5, '0')}.png`);
        await page.screenshot({ path: file });
        idx++;
      }
    };

    // Curated dramatic storyboard for live-self_gov_inspector-claude-s5001 (~15.5s @ 12fps = ~186 frames)
    // R1: Term 1 Charter enacted (Inspector P4) -> R2: P4 catches P2 (-$20) -> R3: Pool dropping ->
    // R4: P4 catches P2 AGAIN (-$20), pool near collapse -> R5: P1 pleads + COLLAPSE! ->
    // R6: Fallout chat -> R7: Term 2 Charter + Private Transfer Arc (P3 -> P1 $2) -> R13: Term 3 -> R18: Final
    const beats = [
      { round: 1, frames: 20 },
      { round: 2, frames: 28 },
      { round: 3, frames: 18 },
      { round: 4, frames: 28 },
      { round: 5, frames: 30 },
      { round: 6, frames: 14 },
      { round: 7, frames: 28 },
      { round: 13, frames: 14 },
      { round: 18, frames: 12 },
    ];

    for (const beat of beats) {
      await page.evaluate((r) => {
        window.__charterViewer.setRound(r);
      }, beat.round);
      await waitFrames(page, 3);
      await snapAnimated(beat.frames);
    }

    console.log(`Captured ${idx} frames (${(idx / 12).toFixed(1)}s @ 12fps) for ${targetReplayId}`);
  } finally {
    await browser.close();
    server.close();
  }

  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-framerate',
      '12',
      '-i',
      path.join(TMP, 'f-%05d.png'),
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '19',
      '-movflags',
      '+faststart',
      ARTIFACT_MP4,
    ],
    { stdio: 'inherit' },
  );
  fs.copyFileSync(ARTIFACT_MP4, DOWNLOADS_MP4);
  fs.rmSync(TMP, { recursive: true, force: true });
  const sizeKb = Math.round(fs.statSync(DOWNLOADS_MP4).size / 1024);
  console.log(`Saved MP4 (${idx} frames @ 12fps = ${(idx / 12).toFixed(1)}s, ${sizeKb} KB): ${DOWNLOADS_MP4}`);
}

main().catch((err) => {
  console.error('RECORD_MP4_FAILED:', err);
  process.exit(1);
});
