import assert from 'node:assert/strict'
import test from 'node:test'
import { BEAT, opening, playPossession, visible } from './drill.js'

test('a defender covers a witnessed capture and a plank stays available to both sides', () => {
  const first = playPossession(opening())
  assert.equal(first.result, 'capture')
  assert.deepEqual(first.next, {
    guardLane: 'north',
    lastRoute: 'north',
    patched: false,
    planks: 1,
  })
  const second = playPossession(first.next)
  assert.equal(second.result, 'capture')
  assert.deepEqual(second.next, {
    guardLane: 'south',
    lastRoute: 'south',
    patched: true,
    planks: 0,
  })
  assert.equal(second.frames[BEAT - 1].patched, false)
  assert.equal(second.frames[BEAT].patched, true)
  assert.equal(
    playPossession(second.next).events.some((e) => e.seat === 'Builder'),
    false,
  )
})

test('the same possession has distinct sight, radio and open-loop responses', () => {
  const fork = playPossession(opening()).next
  const radio = playPossession(fork, 'radio'),
    muted = playPossession(fork, 'muted'),
    repeat = playPossession(fork, 'repeat')
  assert.deepEqual(radio.frames[BEAT].positions, muted.frames[BEAT].positions)
  assert.deepEqual(radio.frames[0].turn.view.inbox, [])
  assert.equal(radio.frames[BEAT].turn.view.guard, null)
  assert.equal(radio.frames[BEAT].turn.view.positions[3], null)
  assert.equal(radio.frames[BEAT].turn.view.inbox[0].lane, 'north')
  assert.deepEqual(muted.frames[BEAT].turn.view.inbox, [])
  assert.equal(muted.frames[2 * BEAT].turn.view.guard.z, 2.5)
  assert.equal(muted.frames[2 * BEAT].turn.route, 'south')
  assert.equal(radio.frames[BEAT].turn.route, 'south')
  assert.deepEqual([radio.result, muted.result, repeat.result], ['capture', 'capture', 'tag'])
  assert.ok(radio.tick < muted.tick)
  assert.deepEqual(fork, playPossession(opening()).next)
})

test('an order changes only the specified decision and its consequences', () => {
  const fork = playPossession(opening()).next
  const original = playPossession(fork, 'repeat')
  const manual = playPossession(fork, 'repeat', { [BEAT]: 'south' })
  assert.deepEqual(manual.frames.slice(0, BEAT), original.frames.slice(0, BEAT))
  assert.equal(manual.frames[BEAT].turn.route, 'south')
  assert.equal(manual.result, 'capture')
})

test('the wall is visible from the carrier side and occludes a player behind it', () => {
  const eye = { x: 21.5, z: 5.5 }
  assert.ok(visible(eye, { x: 19.5, z: 5.5 }))
  assert.ok(!visible(eye, { x: 18.5, z: 5.5 }))
  assert.ok(!visible(eye, { x: 11.5, z: 2.5 }))
})
