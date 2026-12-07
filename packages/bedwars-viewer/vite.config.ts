import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const LIVE_BEDWARS_REPLAY = resolve(
  __dirname,
  '../bedwars-eval/llm-runs/live-bedwars/bedwars-replay.json',
);

export default defineConfig({
  base: './',
  plugins: [
    {
      name: 'live-bedwars-replay-stream',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const urlPath = (req.url ?? '').split('?')[0];
          if (urlPath === '/replays/live-bedwars.json' && existsSync(LIVE_BEDWARS_REPLAY)) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(readFileSync(LIVE_BEDWARS_REPLAY));
            return;
          }
          next();
        });
      },
    },
  ],
  server: {
    port: 5185,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
