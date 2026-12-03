// Replay one simultaneous decision and measure the physical contribution of two players.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { verifyRecordingRuntime } from './recording-protocol.js'

const [run, runtime, tickText, first, second, output] = process.argv.slice(2)
const tick = Number(tickText), seats = [Number(first), Number(second)]
if (!output || !Number.isInteger(tick) || tick < 0 || tick % 40 ||
    seats.some(id => !Number.isInteger(id) || id < 0 || id >= 12) || seats[0] === seats[1])
  throw Error('Pass run directory, pinned league directory, decision tick, two distinct seat IDs, and output file')
const { advance } = await import(pathToFileURL(resolve(runtime, 'engine.js')))
const read = name => JSON.parse(gunzipSync(readFileSync(join(run, name + '.gz'))))
const n = tick / 40, start = read('state-' + n), turn = read('turn-' + n)
verifyRecordingRuntime(runtime, start)
const next = existsSync(join(run, 'state-' + (n + 1) + '.gz')) ? read('state-' + (n + 1)) : read('checkpoint')
assert.equal(start.state.tick, tick)
assert.equal(turn.tick, tick)
const control = structuredClone(start.state)
advance(control, turn.actions)
assert.deepEqual(control, next.state, 'The recorded referee state must reproduce before comparing orders')

function outcome(replacements) {
  const state = structuredClone(start.state), actions = structuredClone(turn.actions)
  for (const [seat, command] of replacements) actions[seat].command = command
  advance(state, actions)
  return {
    score: state.score,
    flags: state.flags.map(({ team, carrier, x, z, flight }) => ({ team, carrier, x, z, ...(flight ? { flight } : {}) })),
    events: state.events.slice(start.state.events.length),
  }
}
const waits = [[], [seats[0]], [seats[1]], seats].map(waiting => ({
  waiting, ...outcome(waiting.map(seat => [seat, { op: 'wait' }])),
}))
const individual = seats.map(seat => {
  const groups = new Map()
  for (const command of turn.observations[seat].options) {
    const result = outcome([[seat, command]]), key = JSON.stringify(result)
    if (!groups.has(key)) groups.set(key, { ...result, commands: [] })
    groups.get(key).commands.push(command)
  }
  return { seat, legalOrders: turn.observations[seat].options.length, outcomes: [...groups.values()] }
})
writeFileSync(output, JSON.stringify({
  seed: start.state.seed, ruleset: start.ruleset, source: start.source, tick, endTick: control.tick,
  scope: 'One recorded two-second interval. Messages and all other commands stay as recorded. Waiting and legal-order alternatives are referee interventions. Nobody receives a fresh observation inside this comparison.',
  original: seats.map(seat => ({
    seat, self: turn.observations[seat].self, command: turn.actions[seat].command, message: turn.actions[seat].message,
  })),
  waits, individual,
}, null, 2) + '\n')
console.log('Reproduced original state at tick', control.tick, 'and checked', individual.map(r => r.legalOrders), 'legal orders')
