// Pair the genuine race with the physically available tag, labeled by source.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'
import { indexReplay, inspectFork } from './replay-data.js'
import { verifyRecordingRuntime } from './recording-protocol.js'

const [dir, runtime, originalClip, reportPath, destination] = process.argv.slice(2)
if (!destination) throw Error('Pass ladder fixture, frozen referee, original clip, resampling report and output film path')
const load = path => JSON.parse(gunzipSync(readFileSync(path)))
const before = load(join(dir,'state-38.gz')), turn = load(join(dir,'turn-38.gz'))
const original = load(originalClip), results = JSON.parse(readFileSync(reportPath))
verifyRecordingRuntime(runtime,before)
assert.equal(before.state.seed,7147)
assert.equal(turn.tick,1520)
assert.equal(createHash('sha256').update(JSON.stringify({state:before.state,memory:before.memory})).digest('hex'),turn.checkpoint)
assert.deepEqual(original.turns[0],turn)
assert.equal(results.ruleset,before.ruleset)
assert.equal(results.rows.length,8)
assert.ok(results.rows.every(r => r.command.op === 'go' && r.command.x === 8 && r.command.z === 5))
const {advance,snapshot} = await import(pathToFileURL(resolve(runtime,'engine.js')))
const altered = structuredClone(before.state), frames = [], actions = [...turn.actions]
const command = turn.observations[8].options.find(c=>c.op === 'tag' && c.target === 1)
assert.ok(command)
actions[8] = {command,message:'',memory:before.memory[8]}
advance(altered,actions,frame=>frames.push(frame))
const actual = load(join(dir,'state-39.gz')).state.players[8], after = altered.players[8]
assert.deepEqual([after.x,after.z,after.carrying],[actual.x,actual.z,actual.carrying])
assert.ok(altered.events.some(e=>e.type === 'return' && e.tick === 1544 && e.actor === 8))
const branch = {...original, source:'Referee intervention', transport:'referee', turns:[{...turn,actions,frames}],
  final:snapshot(altered), treatment:'At 76.00 seconds the referee replaces Tide 8’s run with a legal tag on Ember 1. The other eleven original orders stay in force until 78.00 seconds.'}
const comparison = inspectFork(indexReplay(original),indexReplay(branch),1520)
assert.ok(comparison.memoryVerified)
assert.deepEqual(comparison.changes.map(c=>c.id),[8])
writeFileSync(destination,gzipSync(JSON.stringify(branch)))
