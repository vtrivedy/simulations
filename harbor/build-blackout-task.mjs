#!/usr/bin/env node
/**
 * Deterministic bundler (`harbor/build-blackout-task.mjs`) that syncs the minimal frozen
 * `packages/blackout-engine/src/` engine and MCP server into the standalone Harbor 1.4 task
 * under `harbor/tasks/blackout-live/`:
 *   - `blackout-live/environment/server/` (for the isolated `episode` MCP server container)
 *   - `blackout-live/tests/engine/`       (for the offline `no-network` verifier container)
 *
 * Keeps the Harbor task 100% self-contained with zero symlinks or parent-dir Docker
 * build context escapes, matching the Harbor 1.4 (`schema_version = "1.4"`) architecture.
 */

import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');
const TASK_DIR = join(__dirname, 'tasks', 'blackout-live');

const BLACKOUT_SRC = join(REPO_ROOT, 'packages', 'blackout-engine', 'src');

const ESM_PACKAGE_JSON =
  JSON.stringify(
    {
      name: 'blackout-harbor-bundle',
      version: '1.0.0',
      private: true,
      type: 'module',
    },
    null,
    2,
  ) + '\n';

const ENGINE_FILES = [
  'types.ts',
  'map-gen.ts',
  'fog.ts',
  'engine.ts',
  'baselines.ts',
  'calibrate.ts',
  'index.ts',
];

const SERVER_FILES = [...ENGINE_FILES, 'mcp-server.ts'];

function copyFiles(destDir, files) {
  mkdirSync(destDir, { recursive: true });
  for (const name of files) {
    const src = join(BLACKOUT_SRC, name);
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
  copyFiles(join(serverRoot, 'blackout-engine', 'src'), SERVER_FILES);

  // 2. Offline verifier engine bundle: tests/engine/
  const verifierRoot = join(TASK_DIR, 'tests', 'engine');
  rmSync(verifierRoot, { recursive: true, force: true });
  mkdirSync(verifierRoot, { recursive: true });
  writeFileSync(join(verifierRoot, 'package.json'), ESM_PACKAGE_JSON, 'utf8');
  copyFiles(join(verifierRoot, 'blackout-engine', 'src'), ENGINE_FILES);

  console.log('[build-blackout-task] Synced blackout-live -> environment/server/ & tests/engine/');
}

main();
