#!/usr/bin/env node
/**
 * Deterministic bundler (`harbor/build-conduit-task.mjs`) that syncs the minimal frozen
 * `packages/conduit-engine/src/` engine and MCP server into the standalone Harbor 1.4 tasks
 * under `harbor/tasks/`:
 *   - `conduit-live`
 *   - `conduit-cost-bid`
 *   - `conduit-horizon`
 *
 * For each task:
 *   - `<task>/environment/server/` (for the isolated `episode` MCP server container)
 *   - `<task>/tests/engine/`       (for the offline `no-network` verifier container)
 *
 * Keeps every Harbor task 100% self-contained with zero symlinks or parent-dir Docker
 * build context escapes, matching the Harbor 1.4 (`schema_version = "1.4"`) architecture.
 */

import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');
const TASKS_ROOT = join(__dirname, 'tasks');
const CONDUIT_TASKS = ['conduit-live', 'conduit-cost-bid', 'conduit-horizon'];

const CONDUIT_SRC = join(REPO_ROOT, 'packages', 'conduit-engine', 'src');

const ESM_PACKAGE_JSON =
  JSON.stringify(
    {
      name: 'conduit-harbor-bundle',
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
  'diagnostics.ts',
  'calibrate.ts',
  'mcp-server.ts',
  'index.ts',
];

function copyFiles(destDir, files) {
  mkdirSync(destDir, { recursive: true });
  for (const name of files) {
    const src = join(CONDUIT_SRC, name);
    if (!existsSync(src)) {
      throw new Error(`Missing required source file: ${src}`);
    }
    cpSync(src, join(destDir, name));
  }
}

function syncTask(taskName) {
  const taskDir = join(TASKS_ROOT, taskName);
  if (!existsSync(taskDir)) {
    mkdirSync(taskDir, { recursive: true });
  }

  // 1. Episode MCP server bundle: environment/server/
  const serverRoot = join(taskDir, 'environment', 'server');
  rmSync(serverRoot, { recursive: true, force: true });
  mkdirSync(serverRoot, { recursive: true });
  writeFileSync(join(serverRoot, 'package.json'), ESM_PACKAGE_JSON, 'utf8');
  copyFiles(join(serverRoot, 'conduit-engine', 'src'), ENGINE_FILES);

  // 2. Offline verifier engine bundle: tests/engine/
  const verifierRoot = join(taskDir, 'tests', 'engine');
  rmSync(verifierRoot, { recursive: true, force: true });
  mkdirSync(verifierRoot, { recursive: true });
  writeFileSync(join(verifierRoot, 'package.json'), ESM_PACKAGE_JSON, 'utf8');
  copyFiles(join(verifierRoot, 'conduit-engine', 'src'), ENGINE_FILES);

  console.log(`[build-conduit-task] Synced ${taskName} -> environment/server/ & tests/engine/`);
}

function main() {
  for (const taskName of CONDUIT_TASKS) {
    syncTask(taskName);
  }
}

main();
