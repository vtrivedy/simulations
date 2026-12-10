import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { defineConfig } from 'vite';

const PUBLIC_REPLAYS_DIR = resolve(__dirname, 'public/replays');
const LIVE_RUNS_DIR = resolve(__dirname, '../engine/runs');

function safeResolveUnder(baseDir: string, relPath: string): string | null {
  const cleaned = decodeURIComponent(relPath).replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0')) return null;
  const full = resolve(baseDir, cleaned);
  if (full !== baseDir && !full.startsWith(baseDir + sep)) return null;
  return full;
}

interface LiveRunEntry {
  path: string;
  label: string;
  mtimeMs: number;
}

function collectLiveReplays(dir: string, relPrefix: string, depth: number, out: LiveRunEntry[]): void {
  if (depth > 4 || !existsSync(dir)) return;
  try {
    for (const name of readdirSync(dir)) {
      const full = resolve(dir, name);
      const st = statSync(full);
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      if (st.isDirectory()) {
        collectLiveReplays(full, rel, depth + 1, out);
      } else if (st.isFile() && (name === 'replay.json' || name.endsWith('-replay.json') || name.endsWith('.replay.json'))) {
        out.push({
          path: `/live-runs/${rel}`,
          label: relPrefix ? (name === 'replay.json' ? relPrefix : `${relPrefix}/${name}`) : name,
          mtimeMs: st.mtimeMs,
        });
      }
    }
  } catch {
    // Live runs directory may be mid-write; ignore transient errors
  }
}

function listLiveRunReplays(): LiveRunEntry[] {
  const out: LiveRunEntry[] = [];
  collectLiveReplays(LIVE_RUNS_DIR, '', 0, out);
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out;
}

export default defineConfig({
  base: './',
  plugins: [
    {
      name: 'charter-replay-middleware',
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
    port: 5191,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
