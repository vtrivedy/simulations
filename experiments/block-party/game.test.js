import test from 'node:test'
import assert from 'node:assert/strict'
import {
  makeCourse,
  placement,
  legalMoves,
  builderFor,
  score,
  key,
  startPosition,
  FLOOR,
} from './game.js'
import { Match } from './match.js'

function fixture(study = false) {
  const messages = []
  const match = new Match(
    {
      paint() {},
      erase() {},
      announce() {},
      reset() {},
      tell(id, event) {
        messages.push({ ...event, id })
      },
      done() {},
    },
    { rounds: 1, study },
  )
  match.members = Array.from({ length: 12 }, (_, id) => ({ position: startPosition(id) }))
  match.begin()
  return { match, messages }
}
test('every seat builds once in three rounds and all-finish draws award zero', () => {
  const order = [1, 2, 3].flatMap((round) => [0, 1, 2, 3].map((team) => builderFor(team, round)))
  assert.equal(new Set(order).size, 12)
  assert.deepEqual(score(Array(12).fill('finish')), [0, 0, 0, 0])
  assert.deepEqual(score(['finish', 'fall', 'finish', ...Array(9).fill('timeout')]), [2, 0, 0, 0])
})
test('course placements cannot overwrite a deck or span beyond the build area', () => {
  const c = makeCourse(2)
  assert.ok(legalMoves(c).some((m) => m.piece === 'crumble'))
  assert.equal(placement(c, 'bridge', 2, 5), null)
  assert.equal(placement(c, 'island', 5, 10), null)
  assert.equal(placement(c, '__proto__', 4, 5), null)
  assert.equal(placement(c, 'hurdle', 4, 5), null)
})
test('a builder can retry an illegal piece, one valid piece persists across the race', () => {
  const { match } = fixture()
  assert.throws(() => match.build(1, 'bridge', 4, 5))
  assert.throws(() => match.build(0, 'bridge', 2, 5))
  match.build(0, 'bridge', 4, 5)
  assert.throws(() => match.build(0, 'bridge', 4, 6))
  match.stageRace()
  match.startRace()
  assert.equal(match.course.get(key(6, 5)).kind, 'bridge')
  match.members[0].position = { x: 24.5, y: FLOOR + 1, z: 5 }
  match.members[1].position.y = FLOOR - 3
  match.tick(Date.now())
  assert.deepEqual(match.result.slice(0, 2), ['finish', 'fall'])
})
test('paired heats restore the course, alternate viewers, and only show opposing ghosts', () => {
  const { match, messages } = fixture(true)
  match.stageRace()
  match.startRace()
  for (let i = 0; i < 12; i++) match.members[i].position = { x: 24.5, y: FLOOR + 1, z: i % 10 }
  match.tick(Date.now())
  match.advance()
  const watch1 = messages.filter((m) => m.phase === 'ready' && m.ghost)
  assert.equal(watch1.length, 6)
  assert.ok(watch1.every((m) => Math.floor(m.id / 3) !== Math.floor(m.ghost.id / 3)))
  match.startRace()
  match.tick(match.deadline + 1)
  match.advance()
  match.startRace()
  match.tick(match.deadline + 1)
  match.advance()
  assert.equal(new Set(match.heats.map((h) => h.layout)).size, 1)
  assert.equal(new Set(match.heats.slice(1).flatMap((h) => h.watchers)).size, 12)
  assert.deepEqual(match.scores, [0, 0, 0, 0])
  assert.equal(match.phase, 'complete')
})
test('private huddles deliver only to teammates before building; duplicate and stale replies do not advance the turn', () => {
  const { match, messages } = fixture()
  match.deliberate = true
  match.startDecisions('huddle')
  for (const s of match.members.keys())
    match.submitDecision(s, { round: 1, phase: 'huddle', text: 'Seat ' + s })
  const privateMessages = messages.filter((m) => m.phase === 'team')
  assert.equal(privateMessages.length, 36)
  assert.ok(privateMessages.every((m) => Math.floor(m.id / 3) === Math.floor(m.sender / 3)))
  assert.ok(match.timeline.filter((e) => e.type === 'chat').every((e) => e.recipients.length === 3))
  match.submitDecision(0, { round: 1, phase: 'huddle', text: 'stale' })
  for (let i = 0; i < 11; i++) match.submitDecision(i, { round: 1, phase: 'reply', text: '' })
  match.submitDecision(0, { round: 1, phase: 'reply', text: 'duplicate' })
  assert.equal(match.phase, 'reply')
  match.submitDecision(11, { round: 1, phase: 'reply', text: 'ok' })
  assert.equal(match.phase, 'build')
  match.build(0, 'bridge', 4, 5)
  assert.ok(match.timeline.at(-2).seq < match.timeline.at(-1).seq)
})
