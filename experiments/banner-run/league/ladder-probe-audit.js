// Re-adjudicate all controlled drill orders without model calls, reconstruct the legal
// restart, and publish the two exact model-input journals alongside the 3D recordings.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'
import { createMatch, advance, observe, snapshot } from './engine.js'
import { indexReplay } from './replay-data.js'
import { navigate, step, film } from './ladder-probe.js'
import { renderPOV } from './pov.js'
import { encodePNG } from './png.js'

const root = join(dirname(fileURLToPath(import.meta.url)), 'evidence', 'rematch')
const read = (n) => JSON.parse(readFileSync(join(root, n)))
const hash = (x) => createHash('sha256').update(x).digest('hex')
const plan = read('ladder-probe-plan.json'),
  results = read('ladder-probe-results.json')
const { seed, helper, carrier, defender, decisionTick } = plan
const hEnd = decisionTick + 40,
  cEnd = hEnd + 40
const starts = {},
  validCalls = [],
  rows = []
for (const arm of Object.keys(plan.arms)) {
  const state = createMatch(seed, { halfTicks: 1200, ladder: true })
  for (const orders of [...plan.setup, ...plan.placementOrders[arm]])
    advance(
      state,
      orders.map((command) => ({ command, message: '' })),
    )
  assert.equal(state.tick, decisionTick)
  starts[arm] = state
}
const normalized = structuredClone(starts.gap)
const changed = []
for (const field of Object.keys(normalized.players[defender])) {
  if (starts.upper.players[defender][field] !== normalized.players[defender][field]) {
    changed.push(field)
    normalized.players[defender][field] = starts.upper.players[defender][field]
  }
}
assert.deepEqual(changed.sort(), ['x', 'y', 'z'])
assert.deepEqual(normalized, starts.upper)
function admit(s, person, entry, muted = false) {
  const input = read(entry.input),
    rc = read(entry.receipt),
    obs = observe(s, person)
  if (muted) obs.inbox = obs.inbox.filter((m) => m.from !== helper)
  assert.deepEqual(obs, input.observation)
  assert.deepEqual(rc.observation, obs)
  assert.deepEqual(rc.priorMemory, input.memory)
  assert.equal(rc.prompt, input.prompt)
  const bytes = readFileSync(join(dirname(dirname(join(root, entry.receipt))), rc.image.path))
  assert.deepEqual(encodePNG(renderPOV(obs)), bytes)
  assert.equal(hash(bytes), rc.image.sha256)
  assert.equal(rc.signature, hash(JSON.stringify([rc.model, obs, rc.prompt, rc.image.sha256])))
  assert.deepEqual(rc.action, entry.action)
  assert.ok(rc.ok && rc.usage.outputTokens > 0)
  validCalls.push({
    seat: person,
    phase: entry.phase,
    receipt: entry.receipt,
    model: rc.model,
    signature: rc.signature,
    imageSha256: rc.image.sha256,
    outputTokens: rc.usage.outputTokens,
  })
  return { ...rc, image: { ...rc.image, pngBase64: bytes.toString('base64') } }
}
function runTail(s) {
  const turns = []
  for (let i = 0; i < 8 && s.players[carrier].carrying === 1 && !s.done; i++) {
    const [x, z] = s.flags[0].home
    const cmd = navigate(s, carrier, { x, z })
    const tag = observe(s, defender).options.find((c) => c.op === 'tag' && c.target === carrier)
    turns.push(step(s, { [carrier]: cmd, ...(tag && { [defender]: tag }) }, true))
  }
  return turns
}
function verifyOutcome(s, frames, expected) {
  const route = frames.filter(
    (f) => f.players[carrier].x === 13 && f.players[carrier].z === 4 && !f.players[carrier].wait,
  )
  assert.deepEqual(s.score, expected.score)
  assert.equal(s.tick, expected.endTick)
  assert.equal(route[0]?.tick ?? null, expected.firstGapFrame)
  const facts = s.events.filter((e) => e.tick > decisionTick)
  const capture = facts.find((e) => e.type === 'capture' && e.actor === carrier)?.tick ?? null
  const tag = facts.find((e) => e.type === 'tag' && e.target === carrier)?.tick ?? null
  const crossing = route[0]?.tick ?? null
  return {
    crossing,
    firstCrossingControl:
      crossing === null
        ? null
        : crossing <= cEnd
          ? 'sampled carrier decision'
          : 'scripted continuation',
    capture,
    captureControl:
      capture === null
        ? null
        : capture <= cEnd
          ? 'sampled carrier decision'
          : 'scripted continuation',
    tag,
    score: [...s.score],
  }
}
for (const trial of results.rows) {
  const { arm, draw } = trial,
    s = structuredClone(starts[arm])
  const helperCall = admit(s, helper, trial.h)
  const helperBeat = step(s, { [helper]: trial.h.action }, true)
  const relay = observe(s, carrier).inbox.filter((m) => m.from === helper)
  assert.deepEqual(relay, trial.received)
  const checkpoint = structuredClone(s)
  const carrierCall = admit(s, carrier, trial.c),
    defend = observe(s, defender).options.find((a) => a.op === 'tag' && a.target === carrier) ?? {
      op: 'wait',
    }
  assert.deepEqual(trial.defenderOrder, defend)
  const carrierBeat = step(s, { [carrier]: trial.c.action, [defender]: defend }, true)
  const after = snapshot(s)
  const turns = [helperBeat, carrierBeat, ...runTail(s)]
  const frames = turns.flatMap((t) => t.frames)
  const physical = verifyOutcome(s, frames, trial.physical)
  const row = {
    arm,
    draw,
    helper: helperCall.action.command,
    radio: helperCall.action.message,
    carrier: carrierCall.action.command,
    carrierReply: carrierCall.action.message,
    atEndOfSampledBeat: {
      tick: after.tick,
      x: after.players[carrier].x,
      z: after.players[carrier].z,
      banner: after.players[carrier].carrying,
    },
    ...physical,
  }
  if (trial.muted) {
    const m = admit(checkpoint, carrier, trial.muted, true)
    assert.equal(m.image.sha256, carrierCall.image.sha256)
    const response = step(checkpoint, { [carrier]: m.action, [defender]: defend }, true)
    row.withoutRadio = {
      carrier: m.action.command,
      changed: trial.muted.orderChanged,
      ...verifyOutcome(
        checkpoint,
        [...helperBeat.frames, ...response.frames, ...runTail(checkpoint).flatMap((t) => t.frames)],
        trial.muted.physical,
      ),
    }
  }
  {
    const prefix = arm + '-draw' + draw
    const replay = trial.replay ?? film(arm, snapshot(starts[arm]), turns, s, prefix)
    row.preselectedClip = draw === 1
    const tape = JSON.parse(gunzipSync(readFileSync(join(root, replay))))
    const index = indexReplay(tape)
    assert.deepEqual(tape.initial, snapshot(starts[arm]))
    assert.deepEqual(tape.final, snapshot(s))
    assert.equal(index.frames.length, frames.length + 1)
    for (const call of [helperCall, carrierCall]) {
      const turn = tape.turns.find((t) => t.tick === call.tick)
      assert.deepEqual(turn.actions[call.id], call.action)
      assert.deepEqual(turn.observations[call.id], call.observation)
    }
    const journal = 'ladder-probe-' + prefix + '-decisions.jsonl.gz'
    writeFileSync(
      join(root, journal),
      gzipSync([helperCall, carrierCall].map((r) => JSON.stringify(r)).join('\n') + '\n'),
    )
    row.viewer =
      '?replay=evidence/rematch/' +
      replay +
      '&journal=evidence/rematch/' +
      journal +
      '#seat=' +
      helper +
      '&tick=' +
      decisionTick
  }
  rows.push(row)
}
assert.equal(rows.length, plan.draws * 2)
const deckState = structuredClone(starts.upper),
  deckRoute = [],
  waypoint = { x: 13, z: 7 }
let atDeck = false
while (deckState.tick < plan.decisionTick + 400 && deckState.players[carrier].carrying === 1) {
  const [x, z] = deckState.flags[0].home
  const cmd = navigate(deckState, carrier, atDeck ? { x, z } : waypoint)
  const tag = observe(deckState, defender).options.find(
    (c) => c.op === 'tag' && c.target === carrier,
  )
  step(deckState, { [carrier]: cmd, ...(tag && { [defender]: tag }) })
  const p = deckState.players[carrier]
  deckRoute.push({ tick: deckState.tick, command: cmd, carrier: { x: p.x, y: p.y, z: p.z } })
  atDeck ||= p.x === waypoint.x && p.z === waypoint.z && p.y === 2
}
assert.ok(atDeck)
assert.deepEqual(deckState.score, [1, 0])
const evidence = {
  planSha256: hash(readFileSync(join(root, 'ladder-probe-plan.json'))),
  seed,
  decisionTick,
  changedWorldFields: changed.map((k) => 'players[7].' + k),
  validCalls,
  rows,
  forcedControls: plan.physical,
  additionalGeometryCheck: {
    description:
      'A second legal example from the upper-defender restart. Directed runner visits upper-deck midpoint before heading home. Defender tags only when legal. No ladder deploys.',
    orders: deckRoute,
    score: deckState.score,
  },
}
writeFileSync(join(root, 'ladder-probe-review.json'), JSON.stringify(evidence, null, 2) + '\n')
console.log(
  JSON.stringify({
    receipts: validCalls.length,
    trials: rows.length,
    clips: rows.filter((r) => r.viewer).length,
    changedWorldFields: evidence.changedWorldFields,
    upperDeckReturn: deckState.score,
  }),
)
