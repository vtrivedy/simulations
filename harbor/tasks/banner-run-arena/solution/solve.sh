#!/bin/bash
set -eu
node --input-type=module - <<'NODE'
import { readFileSync } from 'node:fs';

const url = process.env.CTF_MCP_URL || 'http://episode:8765/mcp';
const code = readFileSync('/solution/oracle_bot.js', 'utf8');

async function rpc(method, params, id) {
  const body = id === undefined
    ? { jsonrpc: '2.0', method, params }
    : { jsonrpc: '2.0', id, method, params };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body),
  });
  if (res.status === 202) return null;
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`);
  return JSON.parse(text);
}

const init = await rpc('initialize', {
  protocolVersion: '2024-11-05',
  capabilities: {},
  clientInfo: { name: 'banner-run-arena-oracle', version: '1.0.0' },
}, 1);
if (init.error) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);

await rpc('notifications/initialized', {});

const sub = await rpc('tools/call', {
  name: 'ctf_submit_bot',
  arguments: {
    code,
    notes: 'Pure 4v4 Broken River reference oracle controller (dual-bridge opening, bridgehead sweeper, relay throws).',
  },
}, 2);
if (sub.error) throw new Error(`tools/call error: ${JSON.stringify(sub.error)}`);
if (sub.result?.isError) throw new Error(`ctf_submit_bot failed: ${JSON.stringify(sub.result)}`);
console.log(sub.result?.content?.[0]?.text ?? JSON.stringify(sub.result));
NODE
