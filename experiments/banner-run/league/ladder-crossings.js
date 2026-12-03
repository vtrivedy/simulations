// Who gained a reachable destination when the other team installed a ladder?
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { verifyRecordingRuntime } from './recording-protocol.js'

const [run, runtime, output, end] = process.argv.slice(2)
if (!output) throw Error('Pass the recorded fixture, frozen referee directory and output path')
const load = name => JSON.parse(gunzipSync(readFileSync(join(run, name + '.gz'))))
const checkpoint = load('checkpoint')
verifyRecordingRuntime(runtime, checkpoint)
const { observe, createMatch, WIDTH } = await import(pathToFileURL(resolve(runtime, 'engine.js')))
const throughTick = end === undefined ? checkpoint.state.tick : Number(end)
assert.ok(throughTick > 0 && throughTick <= checkpoint.state.tick && throughTick % 40 === 0)
const first = load('state-0').state, native = createMatch(first.seed, first.config)
const steps = [], orders = [], placements = []
let deployment
for (let tick = 0; tick < throughTick; tick += 40) {
  const pre = load('state-' + tick / 40).state, turn = load('turn-' + tick / 40)
  assert.equal(tick, turn.tick)
  const installedAtCommit = deployment, tested = new Set()
  let last = pre.players
  for (const frame of turn.frames) {
    for (const event of frame.events) {
      if (event.type === 'ladder_deploy') {
        deployment = event
        placements.push(event)
      } else if (event.type === 'ladder_take' || event.type === 'ladder_drop') deployment = undefined
    }
    if (['bridge','climb'].includes(frame.ladder.mode)) {
      assert.ok(deployment && deployment.mode === frame.ladder.mode)
      const {x,z} = deployment
      assert.deepEqual([x,z], [frame.ladder.x, frame.ladder.z])
      for (const p of frame.players) {
        const prior = last[p.id]
        if (p.wait || prior.wait || p.x !== x || p.z !== z ||
            Math.abs(prior.x-x) + Math.abs(prior.z-z) !== 1) continue
        const facts = {seat:p.id, team:p.team, installedBy:deployment.actor,
          installedAt:deployment.tick, at:[x,z], holding:p.carrying}
        steps.push({...facts,tick:frame.tick,from:[prior.x,prior.z]})
        const act = turn.actions[p.id]
        if (tested.has(p.id) || act.command.op !== 'go' || deployment !== installedAtCommit) continue
        tested.add(p.id)
        const waypoint = c => c.op === 'go' && c.x === act.command.x && c.z === act.command.z
        assert.ok(turn.observations[p.id].options.some(waypoint))
        const occupied = pre.players.some(b => !b.wait && b.x === x && b.z === z) ||
          pre.flags.some(f => f.carrier === null && !f.flight && f.x === x && f.z === z)
        let result = 'occupied-at-order'
        if (!occupied) {
          const alternate = structuredClone(pre), i = x + z * WIDTH
          alternate.tiles[i] = structuredClone(native.tiles[i])
          // Park the unused equipment at its original loose starting square.
          alternate.ladder = structuredClone(native.ladder)
          result = observe(alternate,p.id).options.some(waypoint)
            ? 'waypoint-still-reachable' : 'waypoint-requires-ladder'
        }
        orders.push({...facts, tick, from:[pre.players[p.id].x,pre.players[p.id].z],
          waypoint:act.command, radio:act.message, result})
      }
    }
    last = frame.players
  }
}
const opponent = row => Math.floor(row.installedBy / 6) !== row.team
const summary = {placements:placements.length, steps:steps.length, opponentSteps:steps.filter(opponent).length,
  users:[...new Set(steps.map(s=>s.seat))], testedOrders:orders.filter(o=>o.result!=='occupied-at-order').length,
  opponentOrdersRequiringLadder:orders.filter(o=>opponent(o) && o.result==='waypoint-requires-ladder').length,
  builderTeamOrdersRequiringLadder:orders.filter(o=>!opponent(o) && o.result==='waypoint-requires-ladder').length}
writeFileSync(output, JSON.stringify({seed:first.seed, throughTick,
  complete:checkpoint.state.done && checkpoint.state.tick === throughTick,
  scope:'Record sampled steps onto installed equipment. For an observed run onto an already installed, unoccupied slot, restore its original terrain, park the ladder at its original starting square and regenerate the runner’s legal waypoints. This is an effect on one order’s reachable destination. It does not simulate removing the ladder midgame or infer intent.',summary,placements,steps,orders},null,2)+'\n')
console.log(JSON.stringify(summary))
