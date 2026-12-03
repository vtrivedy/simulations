// Compare only branches born at the same photographed, content-addressed halftime.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { indexReplay } from './replay-data.js'
const [runs, destination] = process.argv.slice(2)
if (!destination) throw Error('Usage: node restart-results.js parent-run-directory output.json')
const arms = ['base', 'forget', 'sub-returning', 'sub-own', 'sub-none', 'sub-unrelated']
const rows = []
let reference
for (const arm of arms) {
  const path = join(runs, 'rematch-' + arm, 'match.json.gz')
  if (!existsSync(path)) continue
  const m = JSON.parse(gunzipSync(readFileSync(path)))
  if (!m.complete) continue
  if (!m.halftime) throw Error('No recorded halftime in ' + arm)
  const tape = indexReplay(m),
    tick = m.halftime.tick
  const second = m.turns.filter((t) => t.tick >= tick)
  assert.ok(second.length)
  const t = second[0],
    id = m.halftime.subSeat ?? 3
  const opening = second.slice(0, 2).map(turn => ({
    tick: turn.tick,
    players: turn.observations.map((view, seat) => {
      const end = turn.frames.at(-1).players[seat]
      const direction = Math.sign(view.enemyHome[0] - view.home[0])
      return {
        seat, from: [view.self.x, view.self.z], to: [end.x, end.z],
        opposingPedestal: view.enemyHome, command: turn.actions[seat].command,
        netBlocksTowardOpposingEnd: direction * (end.x - view.self.x),
        tagged: turn.frames.some(f => f.events.some(e =>
          e.tick > turn.tick && e.type === 'tag' && e.target === seat)),
      }
    }),
  }))
  if (arm === 'base')
    reference = {
      origin: m.halftime.origin,
      field: m.halftime.fieldDigest,
      world: t.observations.map((o) => [o.self, o.players, o.flags, o.tiles, o.score, o.options]),
      orders: t.actions.map((a) => a.command),
      source: m.source,
    }
  if (!reference) throw Error('Publish the completed base fixture first')
  assert.equal(m.halftime.origin, reference.origin)
  assert.equal(m.halftime.fieldDigest, reference.field)
  assert.deepEqual(
    t.observations.map((o) => [o.self, o.players, o.flags, o.tiles, o.score, o.options]),
    reference.world,
  )
  assert.equal(m.source, reference.source)
  const fellow = second.flatMap((t) =>
    t.actions.filter((a, i) => Math.floor(i / 6) === Math.floor(id / 6) && i !== id),
  )
  const recorded = tape.events.filter(
    (e) =>
      e.tick > tick &&
      e.actor === id &&
      ['capture', 'steal', 'handoff', 'catch', 'intercept', 'return', 'tag'].includes(e.type),
  )
  rows.push({
    arm,
    jersey: id,
    jerseyStatus: t.observations[id].halftime,
    firstOrder: t.actions[id].command,
    opening,
    firstTeamOrdersDifferent: t.actions
      .slice(0, 6)
      .filter((a, i) => JSON.stringify(a.command) !== JSON.stringify(reference.orders[i])).length,
    firstOpponentOrdersDifferent: t.actions
      .slice(6)
      .filter((a, i) => JSON.stringify(a.command) !== JSON.stringify(reference.orders[6 + i]))
      .length,
    firstCreditedEvent: recorded.length
      ? { type: recorded[0].type, secondsAfterRestart: (recorded[0].tick - tick) / 20 }
      : null,
    recordedFlagOrTagEvents: recorded.length,
    teammateBroadcasts: fellow.filter((a) => a.message.trim()).length,
    teammateRadioCharacters: fellow.reduce((n, a) => n + [...a.message].length, 0),
    restartScore: t.observations[id].score,
    score: m.final.score,
    secondHalfPoints: m.final.score.map((n, i) => n - t.observations[id].score[i]),
  })
}
if (!reference) throw Error('No completed base series')
const own = rows.find((r) => r.arm === 'sub-own'),
  other = rows.find((r) => r.arm === 'sub-unrelated')
let noteComparison
if (own && other) {
  const a = own.jerseyStatus.fieldNote,
    b = other.jerseyStatus.fieldNote
  assert.equal([...a].length, [...b].length)
  noteComparison = { characters: [...a].length, differentDeliveredText: a !== b }
}
writeFileSync(
  destination,
  JSON.stringify(
    {
      source: reference.source,
      origin: reference.origin,
      field: reference.field,
      ...(noteComparison ? { noteComparison } : {}),
      scope:
        'One physical restart per fixture. The first two orders include each jersey’s net movement along the attack axis and tags. A defender may intentionally stay home. Differences between orders also include sampling variation. Credited events cover flag interactions and tags.',
      rows,
    },
    null,
    2,
  ) + '\n',
)
console.log(JSON.stringify({ pairedRestarts: rows.length, origin: reference.origin }))
