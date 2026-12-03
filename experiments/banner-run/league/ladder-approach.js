// Compare every way to approach the slot a real player selected on team radio.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { verifyRecordingRuntime } from './recording-protocol.js'

const [run, runtime, destination] = process.argv.slice(2)
if (!destination) throw Error('Pass the ladder run, frozen runtime and result path')
const load = name => JSON.parse(gunzipSync(readFileSync(join(run,name + '.gz'))))
const start = load('state-3'), next = load('turn-4'), actual = load('turn-3'), seat = 9
const deploy = { op:'deployLadder', x:10, z:6 }
verifyRecordingRuntime(runtime, start)
const { observe, advance } = await import(pathToFileURL(resolve(runtime,'engine.js')))
assert.equal(actual.tick,120)
assert.ok(start.state.players[seat].hasLadder)
assert.match(actual.actions[seat].message,/climb slot \(10,6\)/)
const baseline = structuredClone(start.state)
advance(baseline,actual.actions)
assert.deepEqual(baseline,load('state-4').state)
advance(baseline,next.actions)
assert.deepEqual(baseline,load('state-5').state)
const rows = []
for (const command of actual.observations[seat].options) {
  const state = structuredClone(start.state), first = [...actual.actions]
  first[seat] = {...first[seat],command}
  advance(state,first)
  const views = state.players.map(p => observe(state,p.id)), view = views[seat]
  const row = { command, at:[view.self.x,view.self.z],
    slots: view.options.filter(c => c.op === 'deployLadder'),
    opposingTaggers: views.filter(o => o.team !== view.team &&
      o.options.some(c => c.op === 'tag' && c.target === seat)).map(o => o.id),
  }
  if (row.slots.some(c => isDeepStrictEqual(c,deploy))) {
    const second = [...next.actions]
    second[seat] = {...second[seat],command:deploy}
    row.changedOtherMenus = views.filter(o => o.id !== seat &&
      !o.options.some(c => isDeepStrictEqual(c,second[o.id].command))).map(o => o.id)
    if (!row.changedOtherMenus.length) {
      const before = state.events.length
      advance(state,second)
      row.committedOutcome = {ladder:state.ladder, events:state.events.slice(before)}
    }
  }
  rows.push(row)
}
writeFileSync(destination,JSON.stringify({
  seed:start.state.seed, runtime:start.ruleset, seat, startTick:120, nextTick:160,
  scope:'At 6 seconds, vary only the ladder carrier’s approach. At 8 seconds try the announced climb only where it is legal and all eleven other original orders remain legal.',
  original:actual.actions[seat], received:actual.observations[seat].inbox,
  originalNext:next.actions[seat], rows,
},null,2)+'\n')
