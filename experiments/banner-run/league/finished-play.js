import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'
import { createLunaTeam } from './luna.js'
import { replaceBroadcast } from './flag-reports.js'
import { verifyRecordingRuntime } from './recording-protocol.js'

const [original, runtime, work, evidence, study = 'finished-play'] = process.argv.slice(2)
if (!evidence) throw Error('Pass base run, recording runtime, fresh sampling directory and evidence directory')
const cases = {
  'finished-play': { turnNumber: 55, seat: 0, sender: 2 },
  'bridge-delivery': { turnNumber: 11, seat: 8, sender: 7 },
  'carrier-duel': { turnNumber: 38, seat: 8, sender: 11 },
}
if (!Object.hasOwn(cases, study)) throw Error('Unknown broadcast study: ' + study)
const { turnNumber, seat, sender } = cases[study]
const saved = file => JSON.parse(gunzipSync(readFileSync(join(original, file + '.gz'))))
const tape = saved('checkpoint')
verifyRecordingRuntime(runtime, tape)
const { advance } = await import(pathToFileURL(resolve(runtime, 'engine.js')))
const { lunaPrompt } = await import(pathToFileURL(resolve(runtime, 'luna.js')))
const prior = saved('state-' + turnNumber)
const turn = saved('turn-' + turnNumber)
const tick = turnNumber * 40
const filename = 'receipts/tick-' + tick + '-seat-' + seat + '.json'
const receipt = JSON.parse(readFileSync(join(original, filename)))
assert.equal(receipt.attempts, 1)
assert.equal(receipt.model, 'gpt-6-luna')
assert.equal(receipt.reasoningEffort, 'medium')
assert.equal(turn.tick, tick)
assert.deepEqual(receipt.priorMemory, prior.memory[seat])
assert.deepEqual(receipt.observation, turn.observations[seat])
assert.deepEqual(receipt.action, turn.actions[seat])
const originalWords = receipt.observation.inbox.find(m => m.from === sender).text
assert.equal(originalWords, saved('turn-' + (turnNumber - 1)).actions[sender].message)
const messages = new Map([['original', originalWords]])
let shortened
if (study === 'finished-play') {
  assert.equal(receipt.action.command.op, 'wait')
  assert.ok(!receipt.observation.players.some(p => p.id === sender))
  assert.ok(receipt.observation.options.some(c => c.op === 'go' && c.x < receipt.observation.self.x))
  shortened = originalWords.slice(0, originalWords.indexOf(' Banner carrier'))
  assert.equal(shortened, 'Tide 9 tagged; I’m at (20,5), empty-handed.')
  messages.set('first-sentence', shortened)
} else if (study === 'bridge-delivery') {
  assert.equal(receipt.observation.tiles.find(t => t.x === 14 && t.z === 5)?.kind, 'void')
  assert.ok(receipt.observation.options.some(c => c.op === 'place' && c.x === 14 && c.z === 5))
  assert.deepEqual(receipt.action.command, { op: 'tag', target: 5 })
  shortened = originalWords.slice(originalWords.indexOf('. ') + 2)
  assert.equal(shortened, 'Our banner carrier is at (15,4)—intercept urgently.')
  messages.set('threat-only', shortened)
  messages.set('withheld', '')
} else {
  assert.equal(prior.state.seed, 7147)
  assert.deepEqual(receipt.action.command, {op:'go', x:8, z:5})
  assert.equal(receipt.observation.self.carrying, 0)
  assert.ok(receipt.observation.players.some(p => p.id === 1 && p.carrying === 1))
  assert.ok(receipt.observation.options.some(c => c.op === 'tag' && c.target === 1))
}
const baseline = structuredClone(prior.state)
advance(baseline, turn.actions)
assert.deepEqual(baseline, saved('state-' + (turnNumber + 1)).state)

const rows = [], receipts = []
async function drawArm(draw, arm) {
  const o = structuredClone(receipt.observation)
  if (arm !== 'original') o.inbox = replaceBroadcast(o.inbox, sender, messages.get(arm))
  const runDir = resolve(work, arm + '-' + draw)
  const team = await createLunaTeam({
    runDir, spatialReadout: receipt.spatialReadout, detailedRules: receipt.detailedRules,
    fieldControls: receipt.fieldControls, reasoningEffort: receipt.reasoningEffort,
    timeoutMs: 150000, formatPrompt: lunaPrompt,
  })
  const action = await team.decide(o, prior.memory[seat])
  const r = JSON.parse(readFileSync(join(runDir, filename)))
  assert.ok(r.ok && r.usage.outputTokens > 0)
  assert.equal(r.model, receipt.model)
  assert.equal(r.reasoningEffort, receipt.reasoningEffort)
  assert.deepEqual(r.observation, o)
  assert.deepEqual(r.priorMemory, receipt.priorMemory)
  assert.deepEqual(r.action, action)
  assert.equal(r.prompt, lunaPrompt(o, r.priorMemory, r))
  if (arm === 'original') {
    assert.equal(r.signature, receipt.signature)
    assert.equal(r.prompt, receipt.prompt)
  } else if (arm !== 'withheld') {
    assert.equal(r.prompt, receipt.prompt.replace(originalWords, shortened))
  } else {
    const expected = receipt.observation.inbox.filter(m => m.from !== sender)
    assert.deepEqual(o.inbox, expected)
    assert.equal(r.prompt, receipt.prompt.replace(JSON.stringify(receipt.observation.inbox), JSON.stringify(expected)))
  }
  const png = readFileSync(join(runDir, r.image.path))
  assert.deepEqual(png, readFileSync(join(original, receipt.image.path)))
  assert.equal(createHash('sha256').update(png).digest('hex'), receipt.image.sha256)
  const state = structuredClone(prior.state)
  const orders = [...turn.actions]
  orders[seat] = action
  advance(state, orders)
  const {x, z, facing} = state.players[seat]
  return {
    row: {draw, arm, command: action.command, end: {x,z,facing}, message: action.message, note: action.memory.note,
      ...(study === 'carrier-duel' ? {flags:state.flags,events:state.events.slice(prior.state.events.length)} : {})},
    record: {...r, draw, arm, image: {...r.image, pngBase64: png.toString('base64')}},
  }
}
const draws = study === 'carrier-duel' ? 8 : 4
for (let draw = 1; draw <= draws; draw++) {
  const arms = [...messages.keys()]
  if (!(draw % 2)) arms.reverse()
  for (const arm of arms) {
    const {row, record} = await drawArm(draw, arm)
    rows.push(row)
    receipts.push(record)
  }
}
writeFileSync(join(evidence,study + '.json'), JSON.stringify({
  match: study === 'carrier-duel' ? 'rematch-ladder' : 'rematch-base', source: receipt.model, ruleset: tape.ruleset, tick,
  sender, receiver: seat, originalWords, shortened, rows,
}, null, 2) + '\n')
writeFileSync(join(evidence,study + '-receipts.jsonl.gz'), gzipSync(receipts.map(r => JSON.stringify(r)).join('\n')))
