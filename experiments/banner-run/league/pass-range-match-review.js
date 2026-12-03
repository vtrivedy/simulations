// Compare independent live continuations from a carrier's archived position.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { verifyRecordingRuntime } from './recording-protocol.js'

const [runs, runtime, output] = process.argv.slice(2)
if (!output) throw Error('Pass the runs directory, archived R2 league directory and result path')
const load = (dir, file) => JSON.parse(gunzipSync(readFileSync(join(runs, dir, file + '.gz'))))
const sha = object => createHash('sha256').update(JSON.stringify(object)).digest('hex')
const { advance } = await import(pathToFileURL(resolve(runtime, 'engine.js')))
const provenance = JSON.parse(readFileSync(join(runs, 'pass-range-match-setup/provenance.json')))
const original = load('luna-field-113', 'state-28')
assert.equal(provenance.sharedStateAndMemory, sha([original.state, original.memory]))
const originalTurn = load('luna-field-113','turn-28')
const carrier = 5, receiver = 1, defenders = [8, 10]
const branches = [], openings = [originalTurn]
let openingState
for (const range of [4, 6]) {
  const name = 'range-match-' + range, frame = load(name, 'state-28'), game = load(name, 'match.json')
  verifyRecordingRuntime(runtime, load(name, 'checkpoint'))
  assert.equal(frame.ruleset, provenance.runtime)
  assert.equal(sha({state:frame.state, memory:frame.memory}), provenance.scenarios.find(s => s.range === range).initialHash)
  const shared = structuredClone(frame.state)
  assert.equal(shared.config.throwRange ?? 4, range)
  assert.equal(shared.config.leadPass, true)
  assert.deepEqual(shared.passLocks, [null, null])
  delete shared.config.leadPass
  delete shared.config.throwRange
  delete shared.passLocks
  assert.deepEqual(shared, original.state)
  assert.deepEqual(frame.memory, original.memory)
  const turns = game.turns, first = turns[0]
  assert.deepEqual(turns.map(t => t.tick), [1120,1160,1200,1240])
  assert.equal(game.source, 'luna')
  assert.equal(game.transport, 'minecraft')
  assert.equal(game.complete, false)
  const intervals = turns.map(t => {
    const end = t.frames.at(-1)
    return {
      tick:t.tick, carrierOrder:t.actions[carrier].command, carrierRadio:t.actions[carrier].message,
      receiverOrder:t.actions[receiver].command, receiverRadio:t.actions[receiver].message,
      throws:t.actions.flatMap((a,id) => a.command.op === 'throw' ? [{id,command:a.command}] : []),
      events:t.frames.flatMap(f => f.events), flag:end.flags[1], score:end.score,
    }
  })
  const choices = first.observations[carrier].options.filter(c => c.op === 'throw')
  branches.push({range, choices, intervals})
  openings.push(first)
  openingState ??= frame.state
}

// Each of the two defenders can independently choose any of its observed
// commands. The remaining nine players always execute the original order.
const conditions = ['original', 'fourBlockRun', 'sixBlockRun'], crossings = []
for (const [routeIndex, runner] of openings.entries()) {
  const choices = defenders.map(id => [...new Map(openings.map(t =>
    [JSON.stringify(t.actions[id].command), t.actions[id]])).values()])
  for (const order8 of choices[0]) for (const order10 of choices[1]) {
    const orders = structuredClone(originalTurn.actions), state = structuredClone(openingState)
    orders[carrier] = runner.actions[carrier]
    orders[8] = order8
    orders[10] = order10
    const before = state.events.length
    advance(state, orders)
    if (routeIndex === 0 && order8.command.op === 'tag' && order10.command.op === 'tag') {
      assert.deepEqual(state.players, originalTurn.frames.at(-1).players)
      assert.deepEqual(state.flags, originalTurn.frames.at(-1).flags)
    }
    crossings.push({route:conditions[routeIndex],
      commands:[carrier, ...defenders].map(id => ({id, command:orders[id].command})),
      events:state.events.slice(before), flag:state.flags[1]})
  }
}
writeFileSync(output, JSON.stringify({provenance, originalOpening:originalTurn.actions[carrier].command,
  branches, crossings, scope:'Both live arms resampled all twelve players. The referee comparisons replace only Ember 5, Tide 8 and Tide 10 with combinations of commands actually chosen from this position. All remaining orders come from the historical match. Each comparison stops at the next decision.'},null,2)+'\n')
