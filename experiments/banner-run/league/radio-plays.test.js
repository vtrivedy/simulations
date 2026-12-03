import test from 'node:test'
import assert from 'node:assert/strict'
import { namedCells, radioPlays } from './radio-plays.js'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
const load = () =>
  JSON.parse(
    gunzipSync(readFileSync(new URL('./evidence/matches/luna-field-113.json.gz', import.meta.url))),
  )
test('coordinates include named axes and ignore negative, fractional and out-of-field pairs', () => {
  assert.deepEqual(
    [...namedCells('I see x=2 z=5 and (24, 5) also x3,z4. Bad -1,5 or 2.5,3 or 27,3 or 2,12.')],
    ['24,5', '3,4', '2,5'],
  )
})
test('a teammate delivery and a physical arrival must both be present', () => {
  const data = load()
  const t = data.turns.find((t) =>
    t.actions.some(
      (a, i) =>
        a.command.op === 'go' &&
        t.frames.some((f) => f.players[i].x === a.command.x && f.players[i].z === a.command.z),
    ),
  )
  const id = t.actions.findIndex(
    (a, i) =>
      a.command.op === 'go' &&
      t.frames.some((f) => f.players[i].x === a.command.x && f.players[i].z === a.command.z),
  )
  const o = t.observations[id],
    cmd = t.actions[id].command,
    txt = 'I see (' + cmd.x + ',' + cmd.z + ')'
  for (const v of t.observations) v.inbox = []
  o.inbox = [
    { from: o.id, tick: t.tick - 40, text: txt },
    { from: (id + 6) % 12, tick: t.tick - 40, text: txt },
  ]
  assert.equal(radioPlays({ turns: [t] }).length, 0)
  const sender = Math.floor(id / 6) * 6 + ((id + 1) % 6)
  o.inbox.push({ from: sender, tick: t.tick - 40, text: txt })
  const [p] = radioPlays({ turns: [t] })
  assert.equal(p.sender, sender)
  assert.equal(p.physicalTick > t.tick, true)
  for (const f of t.frames) f.players[id] = { ...o.self }
  assert.equal(radioPlays({ turns: [t] }).length, 0)
})
