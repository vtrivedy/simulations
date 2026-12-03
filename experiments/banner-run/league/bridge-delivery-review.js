import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { indexReplay, inspectFork } from './replay-data.js'

const [runs, output] = process.argv.slice(2)
if (!output) throw Error('Pass the parent runs directory and a report destination')
const load = (...path) => JSON.parse(gunzipSync(readFileSync(join(runs, ...path))))
const official = indexReplay(load('rematch-base', 'match.json.gz'))
const arms = {}
for (const arm of ['delivered', 'withheld']) {
  const name = 'bridge-delivery-' + arm
  const replay = indexReplay(load(name, 'match.json.gz'))
  assert.equal(replay.start, 440)
  assert.equal(replay.end, 600)
  assert.ok(inspectFork(official, replay, 440).memoryVerified)
  const before = load(name, 'state-11.gz'), source = load('rematch-base', 'state-11.gz')
  assert.deepEqual(before.state, source.state)
  assert.deepEqual(before.memory, source.memory)
  const opening = official.turns.find(t => t.tick === 440)
  for (const original of opening.observations) {
    const expected = structuredClone(original)
    if (arm === 'withheld' && expected.id === 8) {
      const removed = expected.inbox.filter(m => m.from === 7)
      assert.equal(removed.length, 1)
      assert.equal(removed[0].tick, 400)
      expected.inbox = expected.inbox.filter(m => m.from !== 7)
    }
    assert.deepEqual(replay.turns[0].observations[expected.id], expected)
  }
  const repairs = replay.events.filter(e => e.tick > 440 && e.type === 'place' && e.x === 14 && e.z === 5)
  arms[arm] = { score: replay.data.final.score, repairs, builderDecisions: replay.turns.map(t => {
    const o = t.observations[8], a = t.actions[8]
    return {
      tick: t.tick, at: [o.self.x, o.self.z], gapInView: o.tiles.find(tile => tile.x === 14 && tile.z === 5) ?? null,
      fromCarrier: o.inbox.filter(m => m.from === 7), command: a.command, message: a.message, note: a.memory.note,
    }
  }) }
}
writeFileSync(output, JSON.stringify({ seed: official.data.seed, startTick: 440, endTick: 600, arms }, null, 2) + '\n')
