// Run an ordinary jersey or team controller on every carrier duel in the public three-game set.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { gzipSync, gunzipSync } from 'node:zlib'
import { gradeCarrier, intervalOutcome, opposingCarrier } from './carrier-opportunities.js'
import { controllerSpec, externalSeat } from './external-controller.js'
import { createLunaTeam } from './luna.js'
import { encodePNG } from './png.js'
import { renderPOV } from './pov.js'

const {values} = parseArgs({options:{
  controller:{type:'string',default:'recorded'}, scope:{type:'string'}, out:{type:'string'},bank:{type:'string'},
}})
if (!values.out) throw Error('Supply --out=directory and optionally --controller=recorded|luna|descriptor.json --scope=seat|team')
const recorded = values.controller === 'recorded', luna = values.controller === 'luna'
const spec = recorded || luna ? null : await controllerSpec(values.controller)
if (spec && spec.kind !== 'external') throw Error('Supply an external controller descriptor, luna, or recorded')
const scope = values.scope ?? (spec?.identity.mode === 'team' ? 'team' : 'seat')
if (!['seat','team'].includes(scope) || (spec?.identity.mode === 'team' && scope !== 'team'))
  throw Error('A team controller requires --scope=team. Accepted scopes are seat and team.')
const output = resolve(values.out)
mkdirSync(output,{recursive:true})
const evidence = fileURLToPath(new URL('./evidence/rematch/',import.meta.url))
const bytes = readFileSync(values.bank ?? join(evidence,'carrier-decisions-v1.json.gz'))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const digest = obj => sha(JSON.stringify(obj))
const bank = JSON.parse(gunzipSync(bytes))
assert.equal(bank.version,1)
const archive = join(evidence,'runtime-r1.tar.gz')
assert.equal(sha(readFileSync(archive)),bank.runtimeArchive)
const identity = recorded ? 'recorded' : luna ? 'gpt-6-luna' : spec.identity.id
const manifest = {version:1,bank:sha(bytes),runtimeArchive:bank.runtimeArchive,scope,controller:identity}
const manifestPath = join(output,'manifest.json')
try { writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+'\n',{flag:'wx'}) }
catch (error) {
  if (error.code !== 'EEXIST') throw error
  assert.deepEqual(JSON.parse(readFileSync(manifestPath)),manifest,'Choose a fresh directory for a different setup')
}
function atomic(path, data) {
  const pending = path + '.' + randomUUID() + '.tmp'
  writeFileSync(pending,data)
  renameSync(pending,path)
}
const extract = mkdtempSync(join(tmpdir(),'banner-carriers-')), results = []
try {
  execFileSync('tar',['-xzf',archive,'-C',extract])
  const pinned = join(extract,'experiments/banner-run/league')
  const {advance,observe,snapshot} = await import(pathToFileURL(join(pinned,'engine.js')))
  const {lunaPrompt} = await import(pathToFileURL(join(pinned,'luna.js')))
  const briefing = {spatialReadout:true,detailedRules:true,fieldControls:true,reasoningEffort:'medium'}
  for (const position of bank.positions) {
    const {state,memory,tick,name} = position
    assert.equal(digest({state,memory}),position.checkpoint)
    const recordedNext = structuredClone(state)
    advance(recordedNext,position.actions)
    assert.equal(digest(recordedNext),position.nextState)
    const views = state.players.map(p=>observe(state,p.id))
    assert.deepEqual(views.filter(opposingCarrier).map(o=>o.id),position.seats)
    for (const seat of position.seats) {
      const view = views[seat], team = view.team
      const key = name + '-' + tick + '-' + seat, directory = join(output,key)
      mkdirSync(directory,{recursive:true})
      const controlled = scope === 'seat' ? [view] : views.filter(o=>o.team === team)
      const actions = [...position.actions]
      for (const o of controlled) {
        assert.equal(digest(o),position.observations[o.id])
        assert.equal(sha(encodePNG(renderPOV(o))),position.images[o.id])
        assert.equal(sha(lunaPrompt(o,memory[o.id],briefing)),position.prompts[o.id])
      }
      if (!recorded) {
        const decide = luna
          ? (await createLunaTeam({runDir:directory,...briefing,formatPrompt:lunaPrompt,concurrency:2})).decide
          : externalSeat(spec,directory)
        const selected = await Promise.all(controlled.map(o=>decide(o,memory[o.id])))
        controlled.forEach((o,i)=>{ actions[o.id] = selected[i] })
      }
      const index = view.options.findIndex(c=>isDeepStrictEqual(c,actions[seat].command))
      assert.ok(index >= 0,'The selected order must appear among the carrier’s controls')
      const choices = []
      for (const [i,command] of view.options.entries()) {
        const counter = [...actions], next = structuredClone(state), frames = []
        counter[seat] = {...counter[seat],command}
        advance(next,counter,i === index ? frame=>frames.push(frame) : undefined)
        choices.push({command,outcome:intervalOutcome(state,next,team)})
        if (i === index) {
          const source = recorded ? 'Recorded GPT-6-Luna orders' : luna ? 'Fresh GPT-6-Luna orders' : spec.identity.name
          const film = {version:1,source,seed:state.seed,startTick:tick,complete:false,clip:true,
            initial:snapshot(state),final:snapshot(next),treatment:recorded ? 'Original orders from the match.' :
              'Recomputed seats '+controlled.map(o=>o.id).join(', ')+'. All other orders are from the original match.',
            turns:[{tick,checkpoint:position.checkpoint,observations:views,actions,frames}]}
          atomic(join(directory,'replay.json.gz'),gzipSync(JSON.stringify(film)))
        }
      }
      const grade = gradeCarrier(choices,index)
      results.push({name,tick,seat,opponent:opposingCarrier(view).id,controlled:controlled.map(o=>o.id),
        command:actions[seat].command,original:position.actions[seat].command,
        originalOutcome:intervalOutcome(state,recordedNext,team),outcome:choices[index].outcome,grade,choices,
        film:key+'/replay.json.gz'})
    }
  }
} finally { rmSync(extract,{recursive:true,force:true}) }
const summary = {games:bank.sources.length,positions:bank.positions.length,decisions:results.length,
  scored:results.filter(r=>r.outcome.points>0).length,conceded:results.filter(r=>r.outcome.conceded>0).length,
  opportunities:results.filter(r=>r.grade.opportunity).length,taken:results.filter(r=>r.grade.taken).length,
  bestReturn:results.filter(r=>r.grade.bestReturn).length}
atomic(join(output,'results.json'),JSON.stringify({manifest,sources:bank.sources,summary,results},null,2)+'\n')
console.log(JSON.stringify(summary))
