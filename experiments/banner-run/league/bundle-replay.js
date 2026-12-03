// Run from the workspace root, e.g. node experiments/banner-run/league/bundle-replay.js runs/banner-run/example example
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { gzipSync, gunzipSync } from 'node:zlib'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promptReceipt } from './prompt-receipt.js'
import { huddleJournal } from './huddle-journal.js'
const [run, name, origin] = process.argv.slice(2)
if (!run || !name || !/^[a-z0-9-]+$/.test(name))
  throw Error('Pass the run directory and a lowercase replay name')
const dir = resolve(run),
  out = fileURLToPath(new URL('./evidence/matches/', import.meta.url))
const bytes = readFileSync(join(dir, 'match.json.gz'))
const data = JSON.parse(gunzipSync(bytes))
mkdirSync(out, { recursive: true })
function write(path, content) {
  const pending = path + '.' + process.pid + '.tmp'
  writeFileSync(pending, content)
  renameSync(pending, path)
}
const item = {
  file: 'evidence/matches/' + name + '.json.gz',
  label: (data.source === 'luna' ? 'GPT-6-Luna' : 'Scripted') + ' · ' + name,
}
if (data.source === 'luna') {
  const lines = readFileSync(join(dir, 'decisions.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((row) => row.ok)
  const bySeat = new Map(lines.map((row) => [row.tick + ':' + row.id, row]))
  const tape = []
  for (const turn of data.turns) {
    for (const observed of turn.observations) {
      const row = bySeat.get(turn.tick + ':' + observed.id)
      assert.ok(row, 'Missing recorded model input at tick ' + turn.tick + ', seat ' + observed.id)
      const { tick, id, model, ok, prompt, image, response, observation, action } = row
      assert.deepEqual(action, turn.actions[id])
      assert.deepEqual(observed, observation)
      const png = readFileSync(join(dir, image.path))
      assert.equal(createHash('sha256').update(png).digest('hex'), image.sha256)
      tape.push(
        JSON.stringify({
          tick,
          id,
          model,
          ok,
          prompt,
          ...promptReceipt(dir, row),
          priorMemory: row.priorMemory,
          image: { ...image, pngBase64: png.toString('base64') },
          response,
          observation,
          action,
        }),
      )
    }
  }
  write(join(out, name + '-journal.jsonl.gz'), gzipSync(tape.join('\n')))
  item.journal = 'evidence/matches/' + name + '-journal.jsonl.gz'
  const huddle = huddleJournal(origin ?? dir, data.halftime)
  if (huddle) {
    write(join(out, name + '-huddle.jsonl.gz'), huddle)
    item.huddleJournal = 'evidence/matches/' + name + '-huddle.jsonl.gz'
  }
}
const catalog = fileURLToPath(new URL('./library.json', import.meta.url))
write(join(out, name + '.json.gz'), bytes)
const library = existsSync(catalog) ? JSON.parse(readFileSync(catalog)) : { matches: [] }
const current = library.matches.find((x) => x.file === item.file)
if (current) {
  if (item.journal) current.journal = item.journal
  if (item.huddleJournal) current.huddleJournal = item.huddleJournal
  else delete current.huddleJournal
} else library.matches.push(item)
write(catalog, JSON.stringify(library, null, 2) + '\n')
console.log(item.file)
