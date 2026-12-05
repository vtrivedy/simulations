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
    replay: 'coached-starter-vs-rush', // builtin id OR path to .json/.json.gz
    fork: null,                        // optional path to fork replay
    out: path.resolve(pkgRoot, 'videos/coached-vs-rush.mp4'),
    cam: 'broadcast3d',                // broadcast3d | tactical2d
    fog: 'all',                        // all | ember | tide
    drawer: null,                      // null | feed | stats | coach
    autoCam: true,                     // smart broadcast Auto-Cam ON by default
    radio: true,                       // team radio comms arcs & bubbles ON by default
    arcs: true,                        // parabolic throw & bola arcs ON by default
    slowMo: true,                      // brief 0.45x slow-mo emphasis around goals & hot-patches
    fps: 24,
    beatsPerSec: 3.5,                  // crisp 3.5 b/s with brief dramatic slow-mo beats
    width: 1280,
    height: 720,
    startBeat: 0,
    endBeat: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--replay') opts.replay = next();
    else if (a === '--fork') opts.fork = next();
    else if (a === '--out') opts.out = path.resolve(process.cwd(), next());
    else if (a === '--cam') opts.cam = next() === '2d' ? 'tactical2d' : 'broadcast3d';
    else if (a === '--fog') opts.fog = next();
    else if (a === '--drawer') opts.drawer = next();
    else if (a === '--no-autocam') opts.autoCam = false;
    else if (a === '--no-radio') opts.radio = false;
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

function startStaticServer(customReplayPath, customForkPath) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      let p = urlObj.pathname;
      if (p === '/__custom_replay' && customReplayPath && fs.existsSync(customReplayPath)) {
        res.writeHead(200, { 'Content-Type': customReplayPath.endsWith('.gz') ? 'application/octet-stream' : 'application/json' });
        fs.createReadStream(customReplayPath).pipe(res);
        return;
      }
      if (p === '/__custom_fork' && customForkPath && fs.existsSync(customForkPath)) {
        res.writeHead(200, { 'Content-Type': customForkPath.endsWith('.gz') ? 'application/octet-stream' : 'application/json' });
        fs.createReadStream(customForkPath).pipe(res);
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

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(`Missing ${distDir}/index.html — run "npm run build" in packages/ctf-viewer first.`);
  }

  const isFilePath = fs.existsSync(opts.replay);
  const customReplayPath = isFilePath ? path.resolve(opts.replay) : null;
  const customForkPath = opts.fork && fs.existsSync(opts.fork) ? path.resolve(opts.fork) : null;

  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  const { server, port } = await startStaticServer(customReplayPath, customForkPath);
  const browser = await chromium.launch({
    headless: true,
    executablePath: findChrome(),
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const ff = spawn('ffmpeg', [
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
  ], { stdio: ['pipe', 'ignore', 'pipe'] });

  let ffErr = '';
  let ffError = null;
  ff.stderr.on('data', (d) => { ffErr += d.toString(); });
  ff.on('error', (err) => { ffError = err; });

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
    if (customForkPath) params.set('fork', '/__custom_fork');
    const url = `http://127.0.0.1:${port}/` + (params.toString() ? `?${params.toString()}` : '');

    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__ctfViewer?.getState()?.loaded === true, { timeout: 15000 });

    if (!customReplayPath) {
      await page.evaluate(async (id) => {
        await window.__ctfViewer.loadBuiltin(id);
      }, opts.replay);
    }

    await page.evaluate(({ cam, fog, drawer, forkActive, autoCam, radio, arcs }) => {
      window.__ctfViewer.setPlaying(false);
      window.__ctfViewer.setCameraMode(cam);
      window.__ctfViewer.setAutoCam(autoCam && cam === 'broadcast3d' && !forkActive);
      window.__ctfViewer.setPerspective(fog, null);
      window.__ctfViewer.setOverlay('passBolaArcs', arcs);
      window.__ctfViewer.setOverlay('radioArcs', radio);
      if (cam === 'tactical2d') {
        window.__ctfViewer.setOverlay('visionCones', true);
      }
      if (drawer) {
        window.__ctfViewer.setDrawer(true, drawer);
      } else {
        window.__ctfViewer.setDrawer(false);
      }
      if (forkActive) {
        window.__ctfViewer.setForkCompare(true);
      }
    }, {
      cam: opts.cam,
      fog: opts.fog,
      drawer: opts.drawer,
      forkActive: Boolean(customForkPath),
      autoCam: opts.autoCam,
      radio: opts.radio,
      arcs: opts.arcs,
    });

    const st = await page.evaluate(() => window.__ctfViewer.getState());
    const startB = Math.max(0, opts.startBeat);
    const endB = Math.min(st.frameCount - 1, opts.endBeat ?? (st.frameCount - 1));
    const slowMoFocus = opts.slowMo ? (st.slowMoFocusBeats || []) : [];

    // Build smooth frame beat schedule with brief 0.45x slow-mo emphasis (~1.5 beats around goals & coach hot-patches)
    const dt = 1 / opts.fps;
    const beatTimeline = [startB];
    let curB = startB;
    while (curB < endB - 1e-4) {
      const inSlowMo = slowMoFocus.some((evB) => curB >= evB - 0.25 && curB <= evB + 1.25);
      const rate = inSlowMo ? opts.beatsPerSec * 0.45 : opts.beatsPerSec;
      curB = Math.min(endB, curB + rate * dt);
      beatTimeline.push(curB);
    }

    const holdStartFrames = Math.round(opts.fps * 0.9);
    const holdEndFrames = Math.round(opts.fps * 1.8);

    const captureAt = async (beatVal) => {
      await page.evaluate(async (b) => {
        window.__ctfViewer.setBeat(b);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      }, beatVal);
      return page.screenshot({ type: 'jpeg', quality: 92 });
    };

    const t0 = Date.now();
    // Hold opening frame
    const firstBuf = await captureAt(startB);
    for (let i = 0; i < holdStartFrames; i++) await writeFrame(firstBuf);

    // Smooth interpolated playback frames with dramatic slow-mo beats
    for (const b of beatTimeline) {
      const buf = await captureAt(b);
      await writeFrame(buf);
    }

    // Hold final frame
    const lastBuf = await captureAt(endB);
    for (let i = 0; i < holdEndFrames; i++) await writeFrame(lastBuf);

    ff.stdin.end();
    const exitCode = await new Promise((resolve) => ff.on('close', resolve));
    if (exitCode !== 0) {
      throw new Error(`ffmpeg exited with code ${exitCode}:\n${ffErr.slice(-600)}`);
    }

    const stat = fs.statSync(opts.out);
    const totalFrames = holdStartFrames + beatTimeline.length + holdEndFrames;
    const durationSec = (totalFrames / opts.fps).toFixed(1);
    console.log(JSON.stringify({
      ok: true,
      out: opts.out,
      replay: opts.replay,
      beats: `${startB}..${endB}`,
      fps: opts.fps,
      speed: opts.beatsPerSec,
      autoCam: opts.autoCam,
      radio: opts.radio,
      slowMoBeats: slowMoFocus,
      durationSec: Number(durationSec),
      sizeMB: Number((stat.size / (1024 * 1024)).toFixed(2)),
      renderSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
    }, null, 2));
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
