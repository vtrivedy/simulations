// Extract recorded camera frames and receipts. The original engine never runs during a cut.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { snapshot } from './engine.js'
import { promptReceipt } from './prompt-receipt.js'
import { huddleJournal } from './huddle-journal.js'
const [dir, out, startRaw, endRaw] = process.argv.slice(2)
const start = Number(startRaw),
  end = Number(endRaw)
if (!Number.isInteger(start) || start % 40 !== 0 || !Number.isInteger(end) || end <= start)
  throw Error('Choose a decision-boundary start tick and a later recorded end tick')
const load = (name) => JSON.parse(gunzipSync(readFileSync(join(dir, name + '.gz'))))
const run = load('checkpoint'),
  first = load('state-' + start / 40),
  initial = snapshot(first.state),
  turns = []
let geometry = initial.tiles,
  final
for (let tick = start; tick < end; tick += 40) {
  const t = load('turn-' + tick / 40)
  t.frames = t.frames.filter((f) => f.tick <= end)
  for (const f of t.frames) {
    geometry = f.tiles ?? geometry
    final = { ...f, tiles: geometry }
  }
  turns.push(t)
}
if (final?.tick !== end) throw Error('End tick has no recorded camera frame')
mkdirSync(out, { recursive: true })
const keys = new Set(turns.map((t) => t.tick))
const lines = readFileSync(join(dir, 'decisions.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map(JSON.parse)
  .filter(r => r.ok && keys.has(r.tick))
if (lines.length !== 12 * turns.length) throw Error('Missing model receipts')
mkdirSync(join(out, 'images'), { recursive: true })
for (const row of lines) {
  const { image } = row
  copyFileSync(join(dir, image.path), join(out, image.path))
  Object.assign(row, promptReceipt(dir, row))
}
const replay = {
  version: 1,
  source: run.source,
  transport: run.transport,
  ruleset: run.ruleset,
  settings: run.settings,
  ...(run.halftime && start <= run.halftime.tick && end >= run.halftime.tick
    ? { halftime: run.halftime }
    : {}),
  seed: first.state.seed,
  initial,
  startTick: start,
  complete: false,
  clip: true,
  turns,
  final,
}
writeFileSync(join(out, 'match.json.gz'), gzipSync(JSON.stringify(replay)))
const huddle = huddleJournal(dir, replay.halftime)
if (huddle) writeFileSync(join(out, 'huddle.jsonl.gz'), huddle)
writeFileSync(join(out, 'decisions.jsonl'), lines.map(r => JSON.stringify(r)).join('\n') + '\n')
