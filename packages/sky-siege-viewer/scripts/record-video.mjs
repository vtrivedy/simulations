import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const distDir = path.resolve(pkgRoot, 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.gz': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function parseArgs(argv) {
  const opts = {
    replay: 'demo-skysiege', // builtin id OR path to .json/.json.gz
    out: path.resolve(pkgRoot, 'videos/skysiege-demo.mp4'),
    cam: 'broadcast3d', // broadcast3d | tactical2d
    fog: 'all', // all | red | blue | green | yellow | seat
    drawer: null, // null | feed | stats | player
    autoCam: true,
    comms: true,
    slowMo: true,
    fps: 24,
    beatsPerSec: 2.5,
    width: 1280,
    height: 720,
    startBeat: 0,
    endBeat: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--replay') opts.replay = next();
    else if (a === '--out') opts.out = path.resolve(process.cwd(), next());
    else if (a === '--cam') opts.cam = next() === '2d' ? 'tactical2d' : 'broadcast3d';
    else if (a === '--fog') opts.fog = next();
    else if (a === '--drawer') opts.drawer = next();
    else if (a === '--no-autocam') opts.autoCam = false;
    else if (a === '--no-comms') opts.comms = false;
    else if (a === '--no-slowmo') opts.slowMo = false;
    else if (a === '--fps') opts.fps = Math.max(10, Math.min(60, Number(next())));
    else if (a === '--speed' || a === '--beats-per-sec') opts.beatsPerSec = Math.max(0.5, Number(next()));
    else if (a === '--width') opts.width = Number(next());
    else if (a === '--height') opts.height = Number(next());
    else if (a === '--start') opts.startBeat = Number(next());
    else if (a === '--end') opts.endBeat = Number(next());
  }
  return opts;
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

function startStaticServer(customReplayPath) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      let p = urlObj.pathname;
      if (p === '/__custom_replay' && customReplayPath && fs.existsSync(customReplayPath)) {
        res.writeHead(200, {
          'Content-Type': customReplayPath.endsWith('.gz')
            ? 'application/octet-stream'
            : 'application/json',
        });
        fs.createReadStream(customReplayPath).pipe(res);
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
      resolve({ server, port: server.address().port });
    });
  });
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

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(`Missing ${distDir}/index.html — run "npm run build" in packages/sky-siege-viewer first.`);
  }

  const isFilePath = fs.existsSync(opts.replay);
  const customReplayPath = isFilePath ? path.resolve(opts.replay) : null;

  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  const { server, port } = await startStaticServer(customReplayPath);
  const browser = await launchBrowser();

  const ff = spawn(
    'ffmpeg',
    [
      '-y',
      '-f', 'image2pipe',
      '-vcodec', 'mjpeg',
      '-framerate', String(opts.fps),
      '-i', '-',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-preset', 'medium',
      '-crf', '18',
      '-movflags', '+faststart',
      opts.out,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  );

  let ffErr = '';
  let ffError = null;
  ff.stderr.on('data', (d) => {
    ffErr += d.toString();
  });
  ff.on('error', (err) => {
    ffError = err;
  });

  const writeFrame = (buf) =>
    new Promise((resolve, reject) => {
      if (ffError) return reject(ffError);
      if (!ff.stdin.write(buf)) {
        ff.stdin.once('drain', resolve);
      } else {
        resolve();
      }
    });

  try {
    const context = await browser.newContext({
      viewport: { width: opts.width, height: opts.height },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();

    const params = new URLSearchParams();
    if (customReplayPath) params.set('replay', '/__custom_replay');
    const url = `http://127.0.0.1:${port}/` + (params.toString() ? `?${params.toString()}` : '');

    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__skySiegeViewer?.getState()?.loaded === true, {
      timeout: 15000,
    });

    if (!customReplayPath) {
      await page.evaluate(async (id) => {
        await window.__skySiegeViewer.loadBuiltin(id);
      }, opts.replay);
    }

    await page.evaluate(
      ({ cam, fog, drawer, autoCam, comms }) => {
        window.__skySiegeViewer.setPlaying(false);
        window.__skySiegeViewer.setCameraMode(cam);
        window.__skySiegeViewer.setAutoCam(autoCam && cam === 'broadcast3d');
        window.__skySiegeViewer.setPerspective(fog, null);
        window.__skySiegeViewer.setOverlay('comms', comms);
        if (drawer) {
          window.__skySiegeViewer.setDrawer(true, drawer);
        } else {
          window.__skySiegeViewer.setDrawer(false);
        }
      },
      {
        cam: opts.cam,
        fog: opts.fog,
        drawer: opts.drawer,
        autoCam: opts.autoCam,
        comms: opts.comms,
      },
    );

    const st = await page.evaluate(() => window.__skySiegeViewer.getState());
    const startB = Math.max(0, opts.startBeat);
    const endB = Math.min(st.frameCount - 1, opts.endBeat ?? st.frameCount - 1);
    const slowMoFocus = opts.slowMo ? st.slowMoFocusBeats || [] : [];

    // Smooth beat schedule with brief 0.45x slow-mo emphasis around Bed Breaks, Void Traps, Bombs, Final Kills & Sudden Death
    const dt = 1 / opts.fps;
    const beatTimeline = [startB];
    let curB = startB;
    while (curB < endB - 1e-4) {
      const inSlowMo = slowMoFocus.some((evB) => curB >= evB - 0.25 && curB <= evB + 0.95);
      const rate = inSlowMo ? opts.beatsPerSec * 0.45 : opts.beatsPerSec;
      curB = Math.min(endB, curB + rate * dt);
      beatTimeline.push(curB);
    }

    // Hold Beat-0 Intro Card for 2.0s and final victory frame for 2.0s
    const holdStartFrames = Math.round(opts.fps * 2.0);
    const holdEndFrames = Math.round(opts.fps * 2.0);

    const captureAt = async (beatVal) => {
      await page.evaluate(async (b) => {
        window.__skySiegeViewer.setBeat(b);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      }, beatVal);
      return page.screenshot({ type: 'jpeg', quality: 90 });
    };

    const t0 = Date.now();
    const firstBuf = await captureAt(startB);
    for (let i = 0; i < holdStartFrames; i++) await writeFrame(firstBuf);

    for (const b of beatTimeline) {
      const buf = await captureAt(b);
      await writeFrame(buf);
    }

    const lastBuf = await captureAt(endB);
    for (let i = 0; i < holdEndFrames; i++) await writeFrame(lastBuf);

    ff.stdin.end();
    const exitCode = await new Promise((resolve) => ff.on('close', resolve));
    if (exitCode !== 0) {
      throw new Error(`ffmpeg exited with code ${exitCode}:\n${ffErr.slice(-600)}`);
    }

    const stat = fs.statSync(opts.out);
    const totalFrames = holdStartFrames + beatTimeline.length + holdEndFrames;
    const durationSec = Number((totalFrames / opts.fps).toFixed(1));
    console.log(
      JSON.stringify(
        {
          ok: true,
          out: opts.out,
          replay: opts.replay,
          frames: `${startB}..${endB}`,
          fps: opts.fps,
          speed: opts.beatsPerSec,
          autoCam: opts.autoCam,
          comms: opts.comms,
          slowMoBeats: slowMoFocus,
          durationSec,
          sizeMB: Number((stat.size / (1024 * 1024)).toFixed(2)),
          renderSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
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
  console.error(err);
  process.exit(1);
});
