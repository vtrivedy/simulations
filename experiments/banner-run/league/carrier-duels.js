// Find every turn on which a runner could personally tag the opposing carrier.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { verifyRecordingRuntime } from './recording-protocol.js'
import { opposingCarrier } from './carrier-opportunities.js'

const [run, runtime, output] = process.argv.slice(2)
if (!output) throw Error('Pass the fixture, archived referee directory and output path')
const load = n => JSON.parse(gunzipSync(readFileSync(join(run,n + '.gz'))))
const checkpoint = load('checkpoint')
verifyRecordingRuntime(runtime, checkpoint)
const { advance } = await import(pathToFileURL(resolve(runtime,'engine.js')))
const duels = []
const numbers = readdirSync(run).flatMap(name => {
  const m = /^turn-(\d+)\.gz$/.exec(name)
  return m && Number(m[1]) < checkpoint.state.turn ? [Number(m[1])] : []
}).sort((a,b)=>a-b)
assert.ok(numbers.length && numbers.at(-1) === checkpoint.state.turn - 1)
assert.ok(numbers.every((n,i)=>n === numbers[0] + i), 'Missing recorded decision')
for (const n of numbers) {
  const t = load('turn-' + n)
  for (const view of t.observations) {
    const opponent = opposingCarrier(view)
    if (!opponent) continue
    const tag = view.options.find(c => c.op === 'tag' && c.target === opponent.id)
    if (!tag) continue
    const {state, memory} = load('state-' + n), id = view.id
    const resolveOrder = order => {
      const copy = structuredClone(state), actions = [...t.actions], frames = []
      actions[id] = {...actions[id],command:order}
      advance(copy,actions,frame=>frames.push(frame))
      if (isDeepStrictEqual(order,t.actions[id].command)) {
        let tiles = state.tiles
        assert.equal(frames.length,t.frames.length)
        t.frames.forEach((recorded,i) => {
          tiles = recorded.tiles ?? tiles
          assert.deepEqual(frames[i],{...recorded, tiles})
        })
      }
      const runner = copy.players[id]
      return {order, position:[runner.x,runner.z], holding:runner.carrying, flags:copy.flags,
        score:copy.score, events:copy.events.slice(state.events.length)}
    }
    duels.push({tick:t.tick, id, opponent:opponent.id, from:[view.self.x,view.self.z],
      sighting:[opponent.x,opponent.z], received:view.inbox, radio:t.actions[id].message,
      note:t.actions[id].memory?.note, priorNote:memory[id]?.note,
      actual:resolveOrder(t.actions[id].command), tag:resolveOrder(tag)})
  }
}
writeFileSync(output,JSON.stringify({seed:checkpoint.state.seed, ruleset:checkpoint.ruleset,
  throughTick:checkpoint.state.tick, complete:checkpoint.state.done,
  scope:'Only decisions where one carrier can see and legally tag the opposing carrier. Compare the actual order with that tag while fixing the other eleven recorded orders until the next decision.',duels},null,2)+'\n')
console.log(JSON.stringify({throughTick:checkpoint.state.tick,duels:duels.length}))
