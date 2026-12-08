import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { defineConfig } from 'vite';

const PUBLIC_REPLAYS_DIR = resolve(__dirname, 'public/replays');
const LIVE_RUNS_DIR = resolve(__dirname, '../blackout-engine/runs');

function safeResolveUnder(baseDir: string, relPath: string): string | null {
  const cleaned = decodeURIComponent(relPath).replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0')) return null;
  const full = resolve(baseDir, cleaned);
  if (full !== baseDir && !full.startsWith(baseDir + sep)) return null;
  return full;
}

function listLiveRunReplays(): Array<{ path: string; wave: string; runId: string; mtimeMs: number }> {
  const out: Array<{ path: string; wave: string; runId: string; mtimeMs: number }> = [];
  if (!existsSync(LIVE_RUNS_DIR)) return out;
  try {
    for (const wave of readdirSync(LIVE_RUNS_DIR)) {
      const waveDir = resolve(LIVE_RUNS_DIR, wave);
      if (!statSync(waveDir).isDirectory()) continue;
      for (const runId of readdirSync(waveDir)) {
        const replayFile = resolve(waveDir, runId, 'replay.json');
        if (existsSync(replayFile)) {
          const st = statSync(replayFile);
          out.push({
            path: `/live-runs/${wave}/${runId}/replay.json`,
            wave,
            runId,
            mtimeMs: st.mtimeMs,
          });
        }
      }
    }
  } catch {
    // Live runs directory may be mid-write; ignore transient errors
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out;
}

export default defineConfig({
  base: './',
  plugins: [
    {
      name: 'blackout-replay-middleware',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const urlPath = (req.url ?? '').split('?')[0];

          if (urlPath === '/live-runs/index.json') {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(JSON.stringify({ runs: listLiveRunReplays() }, null, 2));
            return;
          }

          if (urlPath.startsWith('/replays/')) {
            const rel = urlPath.slice('/replays/'.length);
            const full = safeResolveUnder(PUBLIC_REPLAYS_DIR, rel);
            if (full && existsSync(full) && statSync(full).isFile()) {
              const ext = extname(full);
              res.setHeader(
                'Content-Type',
                ext === '.json' ? 'application/json; charset=utf-8' : 'application/octet-stream',
              );
              res.setHeader('Cache-Control', 'no-store');
              res.end(readFileSync(full));
              return;
            }
          }

          if (urlPath.startsWith('/live-runs/')) {
            const rel = urlPath.slice('/live-runs/'.length);
            const full = safeResolveUnder(LIVE_RUNS_DIR, rel);
            if (full && existsSync(full) && statSync(full).isFile()) {
              const ext = extname(full);
              res.setHeader(
                'Content-Type',
                ext === '.json' ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
              );
              res.setHeader('Cache-Control', 'no-store');
              res.end(readFileSync(full));
              return;
            }
          }

          next();
        });
      },
    },
  ],
  server: {
    port: 5189,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
