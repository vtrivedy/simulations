import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const LIVE_SKYSIEGE_REPLAY = resolve(
  __dirname,
  '../sky-siege/llm-runs/live/skysiege-replay.json',
);

export default defineConfig({
  base: './',
  plugins: [
    {
      name: 'live-skysiege-replay-stream',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const urlPath = (req.url ?? '').split('?')[0];
          if (urlPath === '/replays/live-skysiege.json' && existsSync(LIVE_SKYSIEGE_REPLAY)) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(readFileSync(LIVE_SKYSIEGE_REPLAY));
            return;
          }
          next();
        });
      },
    },
  ],
  server: {
    port: 5188,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
