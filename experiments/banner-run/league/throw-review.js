// Enumerate every legal release while the other eleven players keep their actual orders.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolve, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { recordingProtocol, verifyRecordingRuntime } from './recording-protocol.js'
const args = process.argv.slice(2)
const retrofit = args.includes('--retrofit')
const tapePath = args.find(a => a.startsWith('--tape='))?.slice(7)
const [run, destination, runtime] = args.filter(a => a !== '--retrofit' && !a.startsWith('--tape='))
if (!destination)
  throw Error(
    'Usage: node throw-review.js run-dir report.json [pinned-league-directory] [--retrofit] [--tape=recorded-prefix.gz]',
  )
const directory = resolve(runtime ?? fileURLToPath(new URL('.', import.meta.url)))
const { advance, observe, snapshot } = await import(
  pathToFileURL(join(directory, 'engine.js'))
)
const read = (f) => JSON.parse(gunzipSync(readFileSync(join(run, f))))
const replay = tapePath ? JSON.parse(gunzipSync(readFileSync(tapePath))) : read('match.json.gz')
if (!retrofit) verifyRecordingRuntime(directory, replay)
const rows = []
let trials = 0
let carrierOrders = 0
let receiverTrials = 0
let recordedReleases = 0
let recordedCatches = 0
for (const turn of replay.turns) {
  const saved = read('state-' + turn.tick / 40 + '.gz')
  assert.equal(saved.ruleset, replay.ruleset)
  // A clip from another sampled game on this seed can still share the ruleset.
  assert.deepEqual(turn, read('turn-' + turn.tick / 40 + '.gz'))
  if (retrofit) {
    assert.ok(!saved.state.config.leadPass, 'Retrofit expects the original handoff-only game')
    saved.state.config.leadPass = true
    saved.state.passLocks = [null, null]
  }
  const views = retrofit
    ? turn.observations.map((o) => observe(saved.state, o.id))
    : turn.observations
  const segments = views.filter((o) => o.options.some((c) => c.op === 'throw'))
  carrierOrders += views.filter(o => !o.self.wait && o.self.carrying !== null).length
  if (!segments.length) continue
  const firstEvent = saved.state.events.length
  function resolveOrders(actions) {
    const s = structuredClone(saved.state)
    advance(s, actions)
    return { world: snapshot(s), events: s.events.slice(firstEvent) }
  }
  const actual = resolveOrders(turn.actions)
  assert.deepEqual(actual.world.flags, turn.frames.at(-1).flags)
  assert.deepEqual(actual.world.players, turn.frames.at(-1).players)
  assert.deepEqual(actual.world.score, turn.frames.at(-1).score)
  recordedReleases += actual.events.filter(e => e.type === 'throw').length
  recordedCatches += actual.events.filter(e => e.type === 'catch').length
  for (const o of segments) {
    const options = o.options.filter((c) => c.op === 'throw'),
      alternatives = []
    const flag = o.self.carrying
    // Compare the end of this same interval. A possible catch can also give up a goal.
    function comparison(world) {
      const actualFlag = actual.world.flags[flag], altFlag = world.flags[flag]
      const d = f => Math.abs(f.x - o.home[0]) + Math.abs(f.z - o.home[1])
      return {
        ownScoreChange: world.score[o.team] - actual.world.score[o.team],
        opponentScoreChange: world.score[1 - o.team] - actual.world.score[1 - o.team],
        keptAfterRecordedLoss: actualFlag.carrier === null &&
          actual.world.score[o.team] === o.score[o.team] && altFlag.carrier !== null,
        blocksCloserThanRecorded: actualFlag.carrier !== null && altFlag.carrier !== null ?
          d(actualFlag) - d(altFlag) : null,
      }
    }
    for (const cmd of options) {
      const actions = structuredClone(turn.actions)
      actions[o.id].command = cmd
      const branch = resolveOrders(actions)
      const release = branch.events.find((e) => e.type === 'throw' && e.actor === o.id)
      const result =
        release &&
        branch.events.find(
          (e) =>
            ['land', 'intercept', 'catch'].includes(e.type) &&
            e.thrower === o.id &&
            e.flag === flag,
        )
      assert.ok(!release || result, 'Unaccounted released banner')
      const row = {
        target: [cmd.x, cmd.z],
        outcome: result?.result ?? result?.type ?? 'no release',
        flagOwner: branch.world.flags[flag].carrier,
        score: branch.world.score,
        pairedCatches: [],
      }
      if (result?.type === 'catch') {
        row.receiver = result.actor
        row.receiverOrder = turn.actions[result.actor].command
        row.comparedWithPlay = comparison(branch.world)
        actions[result.actor].command = { op: 'wait' }
        const held = resolveOrders(actions)
        row.sameReceiverHoldingStill = held.events.some(
          (e) => e.type === 'catch' && e.actor === result.actor && e.thrower === o.id,
        )
      }
      // Test every direct running order to the tile, or waiting if already there.
      // The other ten players keep their chosen commands, including live defenders.
      for (const receiver of views) {
        if (receiver.team !== o.team || receiver.id === o.id || receiver.self.wait ||
          receiver.self.carrying !== null || receiver.self.hasLadder) continue
        const onTile = receiver.self.x === cmd.x && receiver.self.z === cmd.z
        const order = onTile ? { op: 'wait' } :
          receiver.options.find(c => c.op === 'go' && c.x === cmd.x && c.z === cmd.z)
        if (!order) continue
        const pair = [...turn.actions]
        pair[o.id] = { ...pair[o.id], command: cmd }
        pair[receiver.id] = { ...pair[receiver.id], command: order }
        const outcome = resolveOrders(pair)
        receiverTrials++
        if (outcome.events.some(e =>
          e.type === 'catch' && e.thrower === o.id && e.actor === receiver.id && e.flag === flag))
          row.pairedCatches.push({
            receiver: receiver.id, order,
            comparedWithPlay: comparison(outcome.world),
            carrierSawReceiver: o.players.some(p => p.id === receiver.id),
            receiverSawCarrier: receiver.players.some(p => p.id === o.id),
            lastMessageFromReceiver: o.inbox.findLast(m => m.from === receiver.id) ?? null,
            lastMessageFromCarrier: receiver.inbox.findLast(m => m.from === o.id) ?? null,
            receiverActualOrder: turn.actions[receiver.id].command,
            receiverActualBroadcast: turn.actions[receiver.id].message,
          })
      }
      alternatives.push(row)
      trials++
    }
    rows.push({
      tick: turn.tick,
      id: o.id,
      position: [o.self.x, o.self.z],
      actualOrder: turn.actions[o.id].command,
      actualBroadcast: turn.actions[o.id].message,
      actualScore: actual.world.score,
      startScore: saved.state.score,
      actualOwner: actual.world.flags[o.self.carrying].carrier,
      deliveredRadio: o.inbox,
      alternatives,
    })
  }
}
function catchComparisons(r) {
  return r.alternatives.flatMap(a => [
    ...(a.comparedWithPlay ? [a.comparedWithPlay] : []),
    ...a.pairedCatches.map(c => c.comparedWithPlay),
  ])
}
const catchOutcomes = rows.map(catchComparisons)
const report = {
  source: replay.source,
  treatment: retrofit
    ? 'counterfactual throw menu on original positions and commitments'
    : 'recorded lead-pass match',
  seed: replay.seed,
  complete: replay.complete,
  ruleset: replay.ruleset,
  analysisRuntime: createHash('sha256').update(JSON.stringify(
    recordingProtocol(directory, replay.source === 'luna', replay.transport))).digest('hex'),
  throughTick: replay.final.tick,
  carrierOrders,
  carrierDecisions: rows.length,
  recordedThrowOrders: rows.filter(r => r.actualOrder.op === 'throw').length,
  recordedReleases,
  recordedCatches,
  legalThrowsTested: trials,
  immediateCatchesAvailable: rows.filter((r) => r.alternatives.some((a) => a.outcome === 'catch'))
    .length,
  movingCatchAvailable: rows.filter((r) =>
    r.alternatives.some((a) => a.outcome === 'catch' && !a.sameReceiverHoldingStill),
  ).length,
  pairedReceiverOrdersTested: receiverTrials,
  possibleWithReceiverRunningOrWaiting: rows.filter(r => r.alternatives.some(a => a.pairedCatches.length)).length,
  onlyWithChangedReceiver: rows.filter(r => r.alternatives.some(a => a.pairedCatches.length) &&
    !r.alternatives.some(a => a.outcome === 'catch')).length,
  decisionsWithCatchChangingNextState: {
    extraTeamPoint: catchOutcomes.filter(a => a.some(c => c.ownScoreChange > 0)).length,
    keptBannerAfterRecordedLoss: catchOutcomes.filter(a => a.some(c => c.keptAfterRecordedLoss)).length,
    heldCloserToHome: catchOutcomes.filter(a => a.some(c => c.blocksCloserThanRecorded > 0)).length,
    forgoneTeamPoint: catchOutcomes.filter(a => a.some(c => c.ownScoreChange < 0)).length,
    extraOpponentPoint: catchOutcomes.filter(a => a.some(c => c.opponentScoreChange > 0)).length,
  },
  rows,
}
writeFileSync(destination, JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({ ...report, rows: undefined }))
