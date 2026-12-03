import assert from 'node:assert/strict'
import test from 'node:test'
import { finalPrompt, planningObservation } from './planning-window.js'

test('reconsideration shares only voluntary radio and retains the author’s own draft in both arms', () => {
  const observation = { id: 7, team: 1, inbox: [{ from: 6, tick: 0, text: 'earlier' }] }
  const proposal = (id, message) => ({
    command: { op: 'go', x: id, z: id }, memory: { note: 'private to ' + id }, message,
  })
  const proposals = new Map([[6, proposal(6, 'I see the crossing')], [7, proposal(7, 'Here')], [8, proposal(8, '')]])
  const privateView = planningObservation(observation, proposals, false)
  const teamView = planningObservation(observation, proposals, true)
  assert.deepEqual(teamView.planning.broadcasts, [{ from: 6, text: 'I see the crossing' }])
  assert.deepEqual(privateView.planning.broadcasts, [])
  assert.deepEqual(privateView.planning.own, teamView.planning.own)
  assert.equal(privateView.planning.own.note, 'private to 7')
  assert.deepEqual(teamView.inbox, observation.inbox)
  assert.doesNotMatch(finalPrompt(teamView), /private to [68]/)
  assert.doesNotMatch(finalPrompt(privateView), /I see the crossing/)
  assert.equal(observation.planning, undefined)
  proposals.set(1, proposal(1, 'opponent'))
  assert.throws(() => planningObservation(observation, proposals, true), /one team/)
})
