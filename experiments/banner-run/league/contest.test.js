import test from 'node:test'
import assert from 'node:assert/strict'
import { createMatch, advance, observe } from './engine.js'
import { compass, controlName } from './field-controls.js'

const wait = () => Array.from({ length: 12 }, () => ({ command: { op: 'wait' } }))
function arrange() {
  const s = createMatch(113, { tagRule: 'challenge' })
  Object.assign(s.players[0], { x: 4, z: 1, facing: 'E' })
  Object.assign(s.players[6], { x: 5, z: 1, facing: 'E' })
  const tags = wait()
  tags[0].command = { op: 'tag', target: 6 }
  advance(s, tags)
  assert.equal(s.players[6].wait, 0)
  assert.deepEqual(observe(s, 6).contest.contact.markedBy, [0])
  return s
}
test('contact is personal and public to the two players, and requires a second physical play', () => {
  const s = arrange(),
    cmds = wait()
  assert.deepEqual(observe(s, 1).contest.contact, { markedBy: [], yourMark: null })
  cmds[0].command = { op: 'tag', target: 6 }
  advance(s, cmds)
  assert.ok(s.events.some((e) => e.type === 'tag' && e.tick === 80 && e.target === 6))
})
test('a marked runner can move before the second tag resolves', () => {
  const s = arrange(),
    cmds = wait()
  cmds[0].command = { op: 'tag', target: 6 }
  cmds[6].command = observe(s, 6)
    .options.filter((c) => c.op === 'go')
    .sort((a, b) => b.x - a.x)[0]
  advance(s, cmds)
  assert.equal(s.players[6].wait, 0)
  assert.deepEqual(observe(s, 6).contest.contact.markedBy, [])
})
test('literal menu codes are unique and compass uses the admitted home coordinates', () => {
  const s = createMatch(113),
    o = observe(s, 6)
  assert.equal(new Set(o.options.map(controlName)).size, o.options.length)
  assert.ok(compass(o).includes('1 east, 4 south'))
})
