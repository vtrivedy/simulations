// Package every eligible carrier decision in the three registered full games.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'
import { opposingCarrier } from './carrier-opportunities.js'
import { verifyRecordingRuntime } from './recording-protocol.js'

const [runs, runtime, destination, selection = 'three-games'] = process.argv.slice(2)
if (!destination) throw Error('Pass the runs directory, archived R1 league directory, output .json.gz and optional substitute-halves')
const groups = {
  'three-games':['rematch-base','rematch-lead','rematch-ladder'],
  'substitute-halves':['rematch-sub-own','rematch-sub-none','rematch-sub-unrelated'],
}
if (!Object.hasOwn(groups,selection)) throw Error('Unknown fixture group')
const evidence = fileURLToPath(new URL('./evidence/rematch/',import.meta.url))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const digest = object => sha(JSON.stringify(object))
const { observe, advance } = await import(pathToFileURL(resolve(runtime,'engine.js')))
const sources = [], positions = []
for (const name of groups[selection]) {
  const dir = join(runs,name), tapeBytes = readFileSync(join(dir,'match.json.gz'))
  const tape = JSON.parse(gunzipSync(tapeBytes)), verified = JSON.parse(readFileSync(join(evidence,name+'-verified.json')))
  verifyRecordingRuntime(runtime,tape)
  assert.equal(sha(tapeBytes),verified.tapeDigest)
  assert.ok(tape.complete && tape.source === 'luna' && tape.transport === 'minecraft')
  assert.equal(tape.startTick,selection === 'three-games' ? 0 : 1200)
  assert.equal(tape.turns.length,selection === 'three-games' ? 60 : 30)
  sources.push({name,seed:tape.seed,tapeDigest:verified.tapeDigest,ruleset:tape.ruleset,turns:tape.turns.length})
  for (const turn of tape.turns) {
    const seats = turn.observations.filter(opposingCarrier).map(o=>o.id)
    if (!seats.length) continue
    const n = turn.tick / 40
    const {state,memory} = JSON.parse(gunzipSync(readFileSync(join(dir,'state-'+n+'.gz'))))
    assert.equal(digest({state,memory}),turn.checkpoint)
    const images = [], observations = [], prompts = []
    for (const o of turn.observations) {
      assert.deepEqual(observe(state,o.id),o)
      const r = JSON.parse(readFileSync(join(dir,'receipts','tick-'+turn.tick+'-seat-'+o.id+'.json')))
      assert.ok(r.ok && r.model === 'gpt-6-luna')
      assert.deepEqual([r.observation,r.priorMemory,r.action],[o,memory[o.id],turn.actions[o.id]])
      assert.equal(sha(readFileSync(join(dir,r.image.path))),r.image.sha256)
      images.push(r.image.sha256)
      observations.push(digest(o))
      assert.ok(r.spatialReadout && r.fieldControls && r.detailedRules && r.reasoningEffort === 'medium')
      prompts.push(sha(r.prompt))
    }
    let tiles = state.tiles, frame = 0
    const actual = structuredClone(state)
    advance(actual,turn.actions,f=>{
      const recorded = turn.frames[frame++]
      tiles = recorded.tiles ?? tiles
      assert.deepEqual(f,{...recorded,tiles})
    })
    assert.equal(frame,turn.frames.length)
    positions.push({name,tick:turn.tick,seats,checkpoint:turn.checkpoint,state,memory,
      actions:turn.actions,observations,images,prompts,nextState:digest(actual)})
  }
}
const runtimeArchive = sha(readFileSync(join(evidence,'runtime-r1.tar.gz')))
writeFileSync(destination,gzipSync(JSON.stringify({version:1,runtimeArchive,sources,positions})))
console.log(JSON.stringify({positions:positions.length,decisions:positions.reduce((n,p)=>n+p.seats.length,0),runtimeArchive}))
