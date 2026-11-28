// Slim a full GridWorks trace for embedding in the viewer: drops per-turn `observation` blobs
// (the viewer never reads them) and rounds floats to 3 decimals.
// Usage: node scripts/make-replay.mjs <in.jsonl> <out.jsonl>
import fs from 'node:fs';
const [, , inPath, outPath] = process.argv;
if (!inPath || !outPath) {
  console.error('usage: make-replay.mjs <in.jsonl> <out.jsonl>');
  process.exit(1);
}
const round = (_k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v);
const out = [];
for (const line of fs.readFileSync(inPath, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const rec = JSON.parse(line);
  if (rec.kind === 'turn') {
    for (const t of rec.turns ?? []) delete t.observation;
  }
  out.push(JSON.stringify(rec, round));
}
fs.writeFileSync(outPath, out.join('\n') + '\n');
console.log(`${outPath}: ${(fs.statSync(outPath).size / 1e6).toFixed(2)} MB, ${out.length} records`);
