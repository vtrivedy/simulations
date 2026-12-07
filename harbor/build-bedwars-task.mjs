#!/usr/bin/env node
/**
 * Deterministic bundler (`harbor/build-bedwars-task.mjs`) that syncs the minimal frozen
 * `packages/bedwars-engine/src/` and `packages/bedwars-eval/src/bedwars-mcp-server.ts`
 * into the standalone Harbor 1.4 task under `harbor/tasks/bedwars-live/`:
 *   - `bedwars-live/environment/server/` (for the isolated `episode` MCP server container)
 *   - `bedwars-live/tests/engine/`       (for the offline `no-network` verifier container)
 *
 * Keeps the Harbor task 100% self-contained with zero symlinks or parent-dir Docker
 * build context escapes, matching the Harbor 1.4 (`schema_version = "1.4"`) architecture.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');
const TASK_DIR = join(__dirname, 'tasks', 'bedwars-live');

const ENGINE_SRC = join(REPO_ROOT, 'packages', 'bedwars-engine', 'src');
const EVAL_SRC = join(REPO_ROOT, 'packages', 'bedwars-eval', 'src');

const ESM_PACKAGE_JSON =
  JSON.stringify(
    {
      name: 'bedwars-harbor-bundle',
      version: '1.0.0',
      private: true,
      type: 'module',
    },
    null,
    2,
  ) + '\n';

const SERVER_EVAL_FILES = ['bedwars-mcp-server.ts'];

function copyEngineSrc(destDir) {
  mkdirSync(destDir, { recursive: true });
  for (const name of readdirSync(ENGINE_SRC).sort()) {
    if (!name.endsWith('.ts')) continue;
    cpSync(join(ENGINE_SRC, name), join(destDir, name));
  }
}

function copyEvalFiles(destDir, files) {
  mkdirSync(destDir, { recursive: true });
  for (const name of files) {
    const src = join(EVAL_SRC, name);
    if (!existsSync(src)) {
      throw new Error(`Missing required source file: ${src}`);
    }
    cpSync(src, join(destDir, name));
  }
}

function main() {
  if (!existsSync(TASK_DIR)) {
    mkdirSync(TASK_DIR, { recursive: true });
  }

  // 1. Episode MCP server bundle: environment/server/
  const serverRoot = join(TASK_DIR, 'environment', 'server');
  rmSync(serverRoot, { recursive: true, force: true });
  mkdirSync(serverRoot, { recursive: true });
  writeFileSync(join(serverRoot, 'package.json'), ESM_PACKAGE_JSON, 'utf8');
  copyEngineSrc(join(serverRoot, 'bedwars-engine', 'src'));
  copyEvalFiles(join(serverRoot, 'bedwars-eval', 'src'), SERVER_EVAL_FILES);

  // 2. Offline verifier engine bundle: tests/engine/
  const verifierRoot = join(TASK_DIR, 'tests', 'engine');
  rmSync(verifierRoot, { recursive: true, force: true });
  mkdirSync(verifierRoot, { recursive: true });
  writeFileSync(join(verifierRoot, 'package.json'), ESM_PACKAGE_JSON, 'utf8');
  copyEngineSrc(join(verifierRoot, 'bedwars-engine', 'src'));

  console.log('[build-bedwars-task] Synced bedwars-live -> environment/server/ & tests/engine/');
}

main();
