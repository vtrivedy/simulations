// Export only what each player wrote. A user of this book gets six independent memories.
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'

const [path, teamId, destination] = process.argv.slice(2)
if (!destination || !['0', '1'].includes(teamId))
  throw Error('Usage: node archive-team.js match.json.gz 0|1 book.json')
const bytes = readFileSync(path)
const match = JSON.parse(gunzipSync(bytes))
if (!match.complete || !match.turns.length)
  throw Error('Only completed fixtures can enter the league archive')
const team = Number(teamId)
const controller = match.settings?.controllers?.[team]
const source = controller?.kind ?? match.source
const last = match.turns.at(-1)
const notes = last.observations
  .filter((o) => o.team === team)
  .map((o) => {
    const note = last.actions[o.id].memory
    if (source === 'external')return note
    if (source === 'luna') {
      if (note?.id !== o.id || typeof note.note !== 'string')
        throw Error('Wrong author for jersey ' + o.id)
      return note.note
    }
    return note ?? {}
  })
if (notes.length !== 6) throw Error('Six player memories required')
const book = {
  version: 1,
  sourceSeries: createHash('sha256').update(bytes).digest('hex'),
  team,
  notes,
  source,
  ...(source==='external'?{controllerId:controller.id}:{}),
  ruleset: match.ruleset,
  seed: match.seed,
  score: match.final.score,
  throughTick: match.final.tick,
}
writeFileSync(destination, JSON.stringify(book, null, 2) + '\n')
