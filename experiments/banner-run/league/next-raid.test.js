import test from 'node:test'
import assert from 'node:assert/strict'
import { pitch } from './coadaptation-probe.js'
import { advance, observe, snapshot } from './engine.js'
import { analyzePossessions } from './possession-lines.js'
import { replaceBroadcast } from './flag-reports.js'
import { visibleFlagCaption } from './banner-caption.js'

function playTwoRaids(mirror) {
  const state = pitch(mirror)
  const xAt = (x) => (mirror ? 26 - x : x)
  Object.assign(state.players[6], { x: xAt(2), z: 6 })
  const tape = {
    seed: state.seed,
    source: 'scripted positive control',
    startTick: 0,
    initial: snapshot(state),
    complete: false,
    turns: [],
  }
  const step = (orders = {}) => {
    const observations = state.players.map((p) => observe(state, p.id))
    const actions = observations.map((o) => {
      const target = orders[o.id]
      if (!target) return { command: { op: 'wait' }, message: '' }
      const command = o.options.find(
        (c) => c.op === 'go' && c.x === xAt(target[0]) && c.z === target[1],
      )
      assert.ok(command, 'Seat ' + o.id + ' cannot reach ' + target + ' at ' + state.tick)
      return { command, message: '' }
    })
    const tick = state.tick,
      frames = []
    advance(state, actions, (f) => frames.push(f))
    tape.turns.push({ tick, observations, actions, frames })
  }
  step()
  step({ 7: [6, 5] })
  step({ 7: [10, 5] })
  step({ 7: [13, 3] })
  step({ 7: [17, 3], 2: [12, 3] })
  step({ 7: [21, 3] })
  step({ 7: [24, 5] })
  assert.equal(state.score[1], 1)
  step({ 6: [2, 5] })
  step({ 6: [3, 5] })
  step({ 6: [6, 5] })
  step({ 6: [10, 5] })
  step({ 6: [13, 7] })
  step({ 6: [17, 7] })
  step({ 6: [21, 7] })
  step({ 6: [24, 5] })
  assert.equal(state.score[1], 2)
  tape.final = snapshot(state)
  return tape
}

test('an admitted sighting, later defensive stay and attacker observation link two real ground crossings on either end', () => {
  for (const mirror of [false, true]) {
    const tape = playTwoRaids(mirror)
    const [first, last] = analyzePossessions(tape).nextRaids
    assert.equal(first.previousCrossing.z, 3)
    assert.equal(first.nextCrossing.z, 7)
    assert.ok(first.directWitnesses.some((w) => w.seat === 2))
    assert.ok(
      first.coverage.some((w) => w.seat === 2 && w.longestSampledTicks >= 40 && w.atPickupFrame),
    )
    assert.ok(first.seenByCarrier.some((w) => w.witness === 2 && w.seat === 6 && w.command.z === 7))
    assert.ok(first.seenByCarrier.some(w => Math.abs(w.carrierAt[0] - 13) > 6))
    assert.equal(first.nextOutcome.type, 'capture')
    assert.equal(last.nextPickup, null)
    // A recording beginning with the carrier on the center line cannot establish where it entered.
    const clip = { ...tape, initial: tape.turns[3].frames.at(-1), turns: tape.turns.slice(4) }
    assert.equal(analyzePossessions(clip).measuredGroundCrossings.length, 1)
    const afterScore = { ...tape, initial: tape.turns[6].frames.at(-1), turns: tape.turns.slice(7) }
    const suffix = analyzePossessions(afterScore)
    assert.equal(suffix.events.capture, 1)
    assert.equal(suffix.nextRaids.length, 1)
    const noWitness = structuredClone(tape)
    for (const turn of noWitness.turns.filter((t) => t.tick <= first.previousCrossing.tick + 40))
      turn.observations[2].players = turn.observations[2].players.filter((p) => p.id !== 7)
    const unobserved = analyzePossessions(noWitness).nextRaids[0]
    assert.ok(!unobserved.directWitnesses.some((w) => w.seat === 2))
    assert.ok(!unobserved.seenByCarrier.some((w) => w.witness === 2))
  }
})

test('radio after a score ends at the next pickup and uses the speaker’s own view', () => {
  const tape = playTwoRaids(false)
  // Put the phrase on every turn, including those outside the scored interval.
  for (const turn of tape.turns) {
    turn.actions[8].message = 'Carrier 7, have you already scored?'
    turn.actions[9].message = 'No carrier 70 in sight.'
    turn.observations[8].players = turn.observations[8].players.filter(p => p.id !== 7)
  }
  const [first, second] = analyzePossessions(tape).afterScores
  assert.equal(first.endedBy, 'steal')
  assert.ok(first.decisions.length > 0)
  for (const turn of first.decisions) {
    assert.ok(turn.tick >= first.scoreTick && turn.tick < first.endTick)
    assert.deepEqual(turn.speakers.map(s => s.seat), [8])
    assert.equal(turn.speakers[0].scorerInView, null)
    assert.equal(turn.speakers[0].message, 'Carrier 7, have you already scored?')
  }
  assert.equal(second.endedBy, 'end_of_clip')
})

test('a banner caption and a replacement radio report preserve the player’s information boundary', () => {
  const flags = [
    { team: 0, x: 2, z: 5, home: [2, 5], carrier: null },
    { team: 1, x: 10, z: 4, home: [24, 5], carrier: 1 },
  ]
  assert.match(visibleFlagCaption({ flags }), /Ember banner at \(2,5\), unheld on its pedestal/)
  assert.match(visibleFlagCaption({ flags }), /Tide banner carried by Ember 1/)
  assert.match(visibleFlagCaption({ flags: [] }), /No banner is visible/)
  assert.match(visibleFlagCaption({ flags: [{ ...flags[0], x: 10, airborne: true }] }), /in flight/)
  const inbox = [
    { tick: 600, from: 1, text: 'original' },
    { tick: 600, from: 3, text: 'echo' },
  ]
  assert.deepEqual(replaceBroadcast(inbox, 1, 'fresh'), [
    { tick: 600, from: 1, text: 'fresh' },
    inbox[1],
  ])
  assert.deepEqual(replaceBroadcast(inbox, 1, ''), [inbox[1]])
  assert.equal(inbox[0].text, 'original')
})
