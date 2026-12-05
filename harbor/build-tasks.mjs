#!/usr/bin/env node
/**
 * Deterministic bundler (`harbor/build-tasks.mjs`) that syncs the minimal frozen
 * `packages/ctf-engine/src/` and `packages/ctf-eval/src/` files into every standalone
 * Harbor 1.4 task under `harbor/tasks/<task>/`:
 *   - `<task>/environment/server/` (for the isolated `episode` MCP server container)
 *   - `<task>/tests/engine/`       (for the offline `no-network` verifier container)
 *
 * Keeps every Harbor task 100% self-contained with zero symlinks or parent-dir Docker
 * build context escapes, matching the `puzzle-bench` Harbor 1.4 architecture.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');
const TASKS_DIR = join(__dirname, 'tasks');

const ENGINE_SRC = join(REPO_ROOT, 'packages', 'ctf-engine', 'src');
const EVAL_SRC = join(REPO_ROOT, 'packages', 'ctf-eval', 'src');

const ESM_PACKAGE_JSON = JSON.stringify(
  {
    name: 'banner-run-harbor-bundle',
    version: '0.2.0',
    private: true,
    type: 'module',
  },
  null,
  2
) + '\n';

const SERVER_EVAL_FILES = ['baselines.ts', 'mcp-server.ts'];
const VERIFIER_EVAL_FILES = ['baselines.ts'];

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

function syncTask(taskName) {
  const taskDir = join(TASKS_DIR, taskName);
  if (!existsSync(taskDir)) {
    throw new Error(`Task directory not found: ${taskDir}`);
  }

  // 1. Episode MCP server bundle: environment/server/
  const serverRoot = join(taskDir, 'environment', 'server');
  rmSync(serverRoot, { recursive: true, force: true });
  mkdirSync(serverRoot, { recursive: true });
  writeFileSync(join(serverRoot, 'package.json'), ESM_PACKAGE_JSON, 'utf8');
  copyEngineSrc(join(serverRoot, 'ctf-engine', 'src'));
  copyEvalFiles(join(serverRoot, 'ctf-eval', 'src'), SERVER_EVAL_FILES);

  // 2. Offline verifier engine bundle: tests/engine/
  const verifierRoot = join(taskDir, 'tests', 'engine');
  rmSync(verifierRoot, { recursive: true, force: true });
  mkdirSync(verifierRoot, { recursive: true });
  writeFileSync(join(verifierRoot, 'package.json'), ESM_PACKAGE_JSON, 'utf8');
  copyEngineSrc(join(verifierRoot, 'ctf-engine', 'src'));
  copyEvalFiles(join(verifierRoot, 'ctf-eval', 'src'), VERIFIER_EVAL_FILES);

  console.log(`[build-tasks] Synced ${taskName} -> environment/server/ & tests/engine/`);
}

function main() {
  const taskNames = readdirSync(TASKS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  if (taskNames.length === 0) {
    throw new Error(`No tasks found under ${TASKS_DIR}`);
  }

  for (const name of taskNames) {
    syncTask(name);
  }
}

main();
