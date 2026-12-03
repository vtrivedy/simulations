// Re-adjudicate the last missed handoff with a saved answer to the same Luna prompt.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { indexReplay, inspectFork } from './replay-data.js'

const [gameDir, sampleDir] = process.argv.slice(2)
if (!gameDir || !sampleDir)
  throw Error('Supply the original native match and the sampled decision directory')
const evidence = new URL('./evidence/', import.meta.url)
const zipped = (file) => JSON.parse(gunzipSync(readFileSync(file)))
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const zippedOut = (name, data) =>
  writeFileSync(new URL('possessions/' + name, evidence), gzipSync(data))
const archive = zipped(new URL('iterations/24.source.gz', evidence))
const { advance, snapshot } = await import(
  'data:text/javascript;base64,' + Buffer.from(archive['engine.js']).toString('base64')
)
const original = zipped(join(gameDir, 'match.json.gz'))
const { state, memory } = zipped(join(gameDir, 'state-48.gz'))
const turn = zipped(join(gameDir, 'turn-48.gz'))
const id = 4,
  tick = 1920
assert.equal(state.tick, tick)
assert.equal(turn.checkpoint, sha(JSON.stringify({ state, memory })))
const expected = structuredClone(state)
advance(expected, turn.actions)
assert.deepEqual(expected, zipped(join(gameDir, 'state-49.gz')).state)

const receiptPath = 'receipts/tick-1920-seat-4.json'
const recorded = JSON.parse(readFileSync(join(gameDir, receiptPath)))
const sample = JSON.parse(readFileSync(join(sampleDir, receiptPath)))
assert.equal(sample.model, 'gpt-6-luna')
assert.ok(sample.ok && sample.usage.outputTokens > 0)
for (const key of ['signature', 'reasoningEffort', 'prompt', 'observation', 'priorMemory'])
  assert.deepEqual(sample[key], recorded[key])
assert.equal(sample.image.sha256, recorded.image.sha256)
assert.deepEqual(recorded.action, turn.actions[id])
assert.deepEqual(sample.action.command, { op: 'pass', target: 3 })

const actions = structuredClone(turn.actions)
actions[id] = sample.action
const branch = structuredClone(state),
  frames = []
advance(branch, actions, (frame) => frames.push(frame))
const events = branch.events.slice(state.events.length)
assert.equal(branch.flags[1].carrier, 3)
assert.ok(events.some((e) => e.type === 'tag' && e.target === id && e.tick === 1921))
assert.ok(!events.some((e) => e.type === 'drop' && e.team === 0))
const tape = {
  version: 1,
  source: 'luna',
  seed: original.seed,
  ruleset: original.ruleset,
  startTick: tick,
  initial: snapshot(state),
  complete: false,
  treatment:
    'Ember 4 passes to Ember 3. One independently sampled order and eleven original orders, 96–98 seconds.',
  turns: [{ ...turn, actions, frames }],
  final: snapshot(branch),
}
const comparison = inspectFork(indexReplay(original), indexReplay(tape), tick)
assert.ok(comparison.memoryVerified)
assert.deepEqual(
  comparison.changes.map((c) => c.id),
  [id],
)
const journal = gunzipSync(
  readFileSync(new URL('matches/luna-native-113-journal.jsonl.gz', evidence)),
)
  .toString()
  .trim()
  .split('\n')
  .map(JSON.parse)
  .filter((row) => row.tick === tick)
assert.equal(journal.length, 12)
for (const row of journal) {
  if (row.id === id) {
    row.response = sample.response
    row.action = sample.action
    row.priorMemory = sample.priorMemory
  }
  assert.equal(sha(Buffer.from(row.image.pngBase64, 'base64')), row.image.sha256)
  assert.deepEqual(row.action, actions[row.id])
}
zippedOut('handoff-choice.json.gz', JSON.stringify(tape))
zippedOut('handoff-choice-journal.jsonl.gz', journal.map((row) => JSON.stringify(row)).join('\n'))
console.log(
  JSON.stringify({
    tick,
    endTick: branch.tick,
    unchangedOrders: 11,
    recorded: recorded.response,
    sampled: sample.response,
    events,
  }),
)
