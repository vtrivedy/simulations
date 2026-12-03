// Intervene on the carrier only, on its final decision before a loss.
// Reproduce the recorded next state with the archived engine before testing alternatives.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'
const here = new URL('./evidence/possessions/', import.meta.url)
const originals = JSON.parse(readFileSync(new URL('original-nine.json', here)))
const unzip = (p) => JSON.parse(gunzipSync(readFileSync(p)))
const rows = []
for (const [i, g] of originals.entries()) {
  const archive = new URL('../iterations/' + (i === 0 ? '20' : '24') + '.source.gz', here)
  const { advance } = await import(
    'data:text/javascript;base64,' + Buffer.from(unzip(archive)['engine.js']).toString('base64')
  )
  for (const s of g.spells) {
    const beat = s.decisions.at(-1).seconds / 2,
      id = s.player
    const base = unzip(join(g.dir, 'state-' + beat + '.gz')).state
    const log = unzip(join(g.dir, 'turn-' + beat + '.gz'))
    const expected = unzip(join(g.dir, 'state-' + (beat + 1) + '.gz')).state
    const control = structuredClone(base)
    advance(control, log.actions)
    assert.deepEqual(control, expected)
    const choices = log.observations[id].options,
      survivors = []
    for (const command of choices) {
      const state = structuredClone(base),
        actions = structuredClone(log.actions)
      actions[id].command = command
      advance(state, actions)
      const newEvents = state.events.slice(base.events.length)
      const flag = state.flags[1 - s.team]
      const dropped = newEvents.some((e) => e.team === s.team && e.type === 'drop')
      if (!dropped && (flag.carrier !== null || state.score[s.team] > base.score[s.team]))
        survivors.push(command)
    }
    rows.push({
      match: g.dir,
      player: id,
      pickup: s.pickup,
      finalDecision: beat * 2,
      loss: s.end,
      actual: log.actions[id].command,
      legalChoices: choices.length,
      survivors,
    })
  }
}
writeFileSync(new URL('last-chance.json', here), JSON.stringify(rows, null, 2) + '\n')
console.log(
  rows.map((r) => [r.player, r.loss, r.legalChoices, r.survivors.length, r.survivors.at(0)]),
)
