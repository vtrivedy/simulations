// Record compact per-match outcomes and the exact source for reproducible iterations.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const here = path.dirname(fileURLToPath(import.meta.url))
const [name, reason] = process.argv.slice(2)
if (!name || !reason) throw Error('cycle name and hypothesis required')
const dir = path.join(here, 'evidence', 'iterations')
mkdirSync(dir, { recursive: true })
const out = path.join(dir, name + '.json')
if (existsSync(out)) throw Error('Iteration evidence already exists: ' + name)
const seeds = Number(process.env.COUNT || 24),
  base = Number(process.env.BASE || 0)
const { runLeague } = await import('./rollout.js')
const rows = runLeague(base, seeds)
const sources = Object.fromEntries(
  ['engine.js', 'policy.js', 'rollout.js'].map((f) => [
    f,
    readFileSync(path.join(here, f), 'utf8'),
  ]),
)
const blob = Buffer.from(JSON.stringify(sources))
const hash = createHash('sha256').update(blob).digest('hex')
writeFileSync(path.join(dir, name + '.source.gz'), gzipSync(blob))
const totals = {}
for (const row of rows)
  for (const [k, v] of Object.entries(row.stats)) totals[k] = (totals[k] || 0) + v
const wins = [0, 0, 0]
for (const r of rows) wins[r.score[0] === r.score[1] ? 2 : r.score[0] > r.score[1] ? 0 : 1]++
const summary = {
  n: rows.length,
  wins,
  zero: rows.filter((r) => r.score.join() === '0,0').length,
  totals,
}
writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), reason, hash, summary, rows }))
console.log(JSON.stringify({ name, ...summary }))
