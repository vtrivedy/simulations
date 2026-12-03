// Three matched team huddles at a real decision. See evidence/rematch/planning-window-protocol.md.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'
import { createLunaTeam } from './luna.js'
import { draftPrompt, finalPrompt, planningObservation } from './planning-window.js'
import { verifyRecordingRuntime } from './recording-protocol.js'
import { indexReplay, inspectFork } from './replay-data.js'
import { promptReceipt } from './prompt-receipt.js'

const [run, runtime, work, output] = process.argv.slice(2).map(p => resolve(p))
if (!output) throw Error('Supply lead-pass run, pinned runtime, sample directory and destination')
const read = file => JSON.parse(gunzipSync(readFileSync(join(run, file + '.gz'))))
const before = read('state-8'), turn = read('turn-8'), tick = turn.tick
verifyRecordingRuntime(runtime, before)
const { advance, snapshot } = await import(pathToFileURL(join(runtime, 'engine.js')))
const { lunaPrompt } = await import(pathToFileURL(join(runtime, 'luna.js')))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const receiptFile = id => 'receipts/tick-' + tick + '-seat-' + id + '.json'
function pack(directory, id, observation, prior) {
  const r = JSON.parse(readFileSync(join(directory, receiptFile(id))))
  assert.ok(r.ok && r.model === 'gpt-6-luna' && r.reasoningEffort === 'medium' && r.usage.outputTokens > 0)
  assert.deepEqual(r.observation, observation)
  assert.deepEqual(r.priorMemory, prior)
  const png = readFileSync(join(directory, r.image.path))
  assert.equal(hash(png), r.image.sha256)
  return { ...r, ...promptReceipt(directory, r), image: { ...r.image, pngBase64: png.toString('base64') } }
}
assert.equal(before.state.seed, 7141)
assert.equal(tick, 320)
assert.equal(before.state.config.leadPass, true)
assert.equal(before.state.players[7].carrying, 0)
for (const [id, other] of [[7,9],[9,7]])
  assert.ok(turn.observations[id].players.some(p => p.id === other))
const runInterval = actions => {
  const state = structuredClone(before.state), frames = []
  advance(state, actions, f => frames.push(f))
  return { state, frames, events: state.events.slice(before.state.events.length) }
}
const actual = runInterval(turn.actions)
assert.deepEqual(actual.state, read('state-9').state)
const originals = turn.observations.map(o => pack(run, o.id, o, before.memory[o.id]))
for (const r of originals) {
  assert.deepEqual(r.action, turn.actions[r.id])
  assert.equal(lunaPrompt(r.observation, r.priorMemory, r), r.prompt)
}
const tide = turn.observations.filter(o => o.team === 1)
const metadata = { version: 1, source: 'luna', ruleset: before.ruleset, seed: before.state.seed,
  complete: false, startTick: tick, initial: snapshot(before.state) }
const originalFilm = indexReplay({ ...metadata, turns: [turn], final: snapshot(actual.state) })
const rows = [], receipts = [], drafts = []
mkdirSync(output, { recursive: true })
const store = (file, bytes) => {
  const path = join(output, file), tmp = path + '.' + process.pid + '.tmp'
  writeFileSync(tmp, bytes)
  renameSync(tmp, path)
}
const json = value => JSON.stringify(value, null, 2) + '\n'
const journal = records => gzipSync(records.map(r => JSON.stringify(r)).join('\n'))
const legalPair = []
const target = { x: 15, z: 7 }
for (const change of [[], [7], [9], [7,9]]) {
  const actions = [...turn.actions]
  for (const id of change) {
    const op = id === 7 ? 'throw' : 'go'
    const command = turn.observations[id].options.find(c => c.op === op && c.x === target.x && c.z === target.z)
    assert.ok(command)
    actions[id] = { command, message: '', memory: before.memory[id] }
  }
  const result = runInterval(actions)
  const catchMade = result.events.some(e => e.type === 'catch' && e.actor === 9 && e.thrower === 7)
  assert.equal(catchMade, change.length === 2)
  legalPair.push({ changedSeats: change, events: result.events, flags: result.state.flags, score: result.state.score })
  if (!change.length) {
    store('planning-window-original.json.gz', gzipSync(JSON.stringify(originalFilm.data)))
    store('planning-window-original-journal.jsonl.gz', journal(originals))
  }
  if (change.length === 2) {
    const proposed = { ...metadata, source: 'Referee intervention',
      turns: [{ ...turn, actions, frames: result.frames }], final: snapshot(result.state),
      treatment: 'Two referee replacements. Tide 7 throws and Tide 9 runs to (15,7). The other ten orders are from the match.' }
    assert.ok(inspectFork(originalFilm, indexReplay(proposed), tick).memoryVerified)
    store('planning-window-legal-pass.json.gz', gzipSync(JSON.stringify(proposed)))
  }
}
async function sample(draw, arm, observations, panel) {
  const directory = join(work, 'draw-' + draw + '-' + arm), r = originals[7]
  const team = await createLunaTeam({
    runDir: directory, concurrency: 2, timeoutMs: 150000,
    spatialReadout: r.spatialReadout, detailedRules: r.detailedRules, fieldControls: r.fieldControls,
    reasoningEffort: r.reasoningEffort, formatPrompt: lunaPrompt, observationPanel: panel,
  })
  const actions = await Promise.all(observations.map(o => team.decide(o, before.memory[o.id])))
  const records = observations.map((o, i) => {
    const record = pack(directory, o.id, o, before.memory[o.id])
    assert.deepEqual(record.action, actions[i])
    assert.equal(record.image.pngBase64, originals[o.id].image.pngBase64)
    assert.equal(record.prompt, originals[o.id].prompt + '\n' + panel(o))
    assert.ok(record.attempts === 1 || record.acceptedPrompt)
    return { ...record, draw, arm }
  })
  receipts.push(...records)
  console.log('Finished draw', draw, arm)
  return records
}

for (let draw = 1; draw <= 3; draw++) {
  const tentative = await sample(draw, 'draft', tide, () => draftPrompt)
  const proposals = new Map(tentative.map(r => [r.id, r.action]))
  drafts.push({ draw, proposals: tentative.map(r => ({ seat: r.id, ...r.action })) })
  const order = draw % 2 ? ['private', 'team'] : ['team', 'private']
  for (const arm of order) {
    const views = tide.map(o => planningObservation(o, proposals, arm === 'team'))
    const final = await sample(draw, arm, views, finalPrompt)
    const records = [...originals.slice(0,6), ...final]
    const actions = records.map(r => r.action)
    const result = runInterval(actions)
    const film = { ...metadata, turns: [{ ...turn, observations: records.map(r => r.observation),
      actions, frames: result.frames }], final: snapshot(result.state),
      treatment: arm === 'team' ? 'Six Tide players receive their teammates’ voluntary pre-move radio.' :
        'The same six Tide players reconsider their own drafts privately. Ember keeps its recorded orders.' }
    assert.ok(inspectFork(originalFilm, indexReplay(film), tick).memoryVerified)
    rows.push({
      draw, arm, events: result.events, score: result.state.score, flags: result.state.flags,
      decisions: final.map(r => ({ seat: r.id, draft: proposals.get(r.id).command, command: r.action.command,
        message: r.action.message, note: r.action.memory.note,
        end: { x: result.state.players[r.id].x, z: result.state.players[r.id].z } })),
    })
    if (draw === 1) {
      store('planning-window-' + arm + '.json.gz', gzipSync(JSON.stringify(film)))
      store('planning-window-' + arm + '-journal.jsonl.gz', journal(records))
    }
  }
}
assert.equal(receipts.length, 54)
store('planning-window.json', json({ seed: before.state.seed, tick, ruleset: before.ruleset,
  actual: { actions: turn.actions, flags: actual.state.flags, events: actual.events }, legalPair, drafts, rows }))
store('planning-window-receipts.jsonl.gz', journal(receipts))
