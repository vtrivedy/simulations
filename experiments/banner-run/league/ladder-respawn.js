// Why a defender was back at home when the same runner tried again.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { verifyRecordingRuntime } from './recording-protocol.js'

const [run,runtime,output] = process.argv.slice(2)
if (!output) throw Error('Pass the ladder run, frozen referee and output path')
const load = n => JSON.parse(gunzipSync(readFileSync(join(run,n+'.gz'))))
const head = load('state-46')
verifyRecordingRuntime(runtime,head)
const {advance,observe} = await import(pathToFileURL(resolve(runtime,'engine.js')))
const turns = [46,47,48].map(n=>load('turn-'+n))
assert.deepEqual(turns.map(t=>t.tick),[1840,1880,1920])
assert.deepEqual(turns[0].actions[11].command,{op:'tag',target:2})
assert.deepEqual(turns[2].actions[2].command,{op:'tag',target:8})
const orders = turns.map(t=>t.actions)
function step(before,actions) {
  actions.forEach(({command},i) => assert.ok(observe(before,i).options.some(c=>isDeepStrictEqual(c,command)),
    'Order became unavailable for seat '+i+' at '+before.tick))
  const next = structuredClone(before)
  advance(next,actions)
  return next
}
function replace(actions,id,command) {
  const clone = [...actions]
  clone[id] = {...clone[id],command}
  return clone
}
function facts(s) {
  const {x,z,carrying,wait} = s.players[2]
  return {tick:s.tick, ember2:{x,z,carrying,wait},flagState:s.flags,
    canTagCarrier:observe(s,2).options.some(c=>c.op==='tag' && c.target===8),
    events:s.events.filter(e=>e.tick>head.state.tick)}
}
const paths = []
for (const actual of [true,false]) {
  const after92 = step(head.state,actual ? orders[0] : replace(orders[0],11,{op:'wait'}))
  const after94 = step(after92,orders[1])
  if (actual) {
    assert.deepEqual(after92,load('state-47').state)
    assert.deepEqual(after94,load('state-48').state)
  }
  paths.push({tide11:actual ? 'recorded tag' : 'wait', at94:facts(after92),at96:facts(after94)})
}
const start = load('state-48').state
const alternatives = turns[2].observations[2].options.map(command => {
  const next = step(start,replace(orders[2],2,command))
  if (isDeepStrictEqual(command,orders[2][2].command)) assert.deepEqual(next,load('state-49').state)
  return {command,emberFlag:next.flags[0],events:next.events.slice(start.events.length)}
})
writeFileSync(output,JSON.stringify({seed:head.state.seed, ruleset:head.ruleset,
  scope:'Change only Tide 11’s tag on Ember 2 to a wait at 92, then replay every original 94-second order after checking legality. Separately vary Ember 2’s order from its actual position after respawn at 96 and retain the other eleven. The alternative stops before any new model can react.',
  paths, alternatives, radio:[{id:11,tick:1840,message:orders[0][11].message},
    {id:2,tick:1840,message:orders[0][2].message},{id:2,tick:1920,message:orders[2][2].message}]},null,2)+'\n')
