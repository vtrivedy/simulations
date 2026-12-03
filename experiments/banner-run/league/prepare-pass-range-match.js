// Set up two rule interventions at an archived position, retaining private histories verbatim.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'

const [run, runtime, destination] = process.argv.slice(2)
if (!destination) throw Error('Pass the seed 113 run, archived R2 league directory and destination')
const bytes = readFileSync(join(run, 'state-28.gz'))
const original = JSON.parse(gunzipSync(bytes))
const { recordingProtocol } = await import(pathToFileURL(resolve(runtime, 'recording-protocol.js')))
const { observe, advance } = await import(pathToFileURL(resolve(runtime,'engine.js')))
const sha = value => createHash('sha256').update(value).digest('hex')
const ruleset = sha(JSON.stringify(recordingProtocol(resolve(runtime), true, 'minecraft')))
assert.equal(original.state.seed, 113)
assert.equal(original.state.tick, 1120)
assert.equal(original.state.players[5].carrying, 1)
const turn = JSON.parse(gunzipSync(readFileSync(join(run, 'turn-28.gz'))))
const provenance = { sourceGame: 'luna-field-113', sourceFrame: sha(bytes), sourceRuleset: original.ruleset,
  runtime: ruleset, sharedStateAndMemory: sha(JSON.stringify([original.state, original.memory])), tick: original.state.tick, scenarios: [] }
mkdirSync(destination, { recursive: true })
for (const range of [4,6]) {
  const state = structuredClone(original.state)
  state.config.leadPass = true
  if (range === 6) state.config.throwRange = range
  state.passLocks = [null,null]
  for (const o of turn.observations) {
    const view = observe(state, o.id)
    const { leadPass, throwRange, ...oldView } = view
    assert.ok(leadPass)
    assert.equal(throwRange ?? 4,range)
    oldView.options = oldView.options.filter(c => c.op !== 'throw')
    assert.deepEqual(oldView, o)
  }
  const baseline = structuredClone(state)
  advance(baseline, turn.actions)
  assert.deepEqual(baseline.players, turn.frames.at(-1).players)
  assert.deepEqual(baseline.flags, turn.frames.at(-1).flags)
  assert.deepEqual(baseline.score, turn.frames.at(-1).score)
  const fork = { state, memory: original.memory, source: 'luna', transport: 'minecraft', ruleset }
  const file = 'range-' + range + '.gz', encoding = gzipSync(JSON.stringify(fork))
  writeFileSync(join(destination,file),encoding)
  provenance.scenarios.push({range,file,sha256:sha(encoding),initialHash:sha(JSON.stringify({state,memory:original.memory}))})
}
writeFileSync(join(destination,'provenance.json'), JSON.stringify(provenance,null,2)+'\n')
