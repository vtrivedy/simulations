import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const LIVE_8AGENT_REPLAY = resolve(__dirname, '../ctf-eval/llm-runs/pvp-8agents-codex-vs-claude/pvp-replay.json');

export default defineConfig({
  base: './',
  plugins: [
    {
      name: 'live-pvp-replay-stream',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const urlPath = (req.url ?? '').split('?')[0];
          if (urlPath === '/replays/pvp-codex-luna-vs-claude-haiku.json' && existsSync(LIVE_8AGENT_REPLAY)) {
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Cache-Control', 'no-store');
            res.end(readFileSync(LIVE_8AGENT_REPLAY));
            return;
          }
          next();
        });
      },
    },
  ],
  server: {
    port: 5180,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
