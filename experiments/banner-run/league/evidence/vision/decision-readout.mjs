import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLunaTeam } from '../../luna.js'
const journal = resolve(process.argv[2]),
  runs = fileURLToPath(new URL('./readout-decisions/', import.meta.url))
const rows = (await readFile(journal, 'utf8')).trim().split('\n').map(JSON.parse)
const team = await createLunaTeam({ runDir: runs, spatialReadout: true, concurrency: 3 })
// Selected before looking at resamples: all three non-stunned seats who chose wait at tick 120.
const sample = rows
  .filter((r) => r.tick === 120 && !r.observation.self.wait && r.action.command.op === 'wait')
  .sort((a, b) => a.id - b.id)
const pairs = await Promise.all(
  sample.map(async (row) => {
    const res = await team.decide(row.observation, row.priorMemory)
    return {
      tick: row.tick,
      id: row.id,
      imageSha256: row.image.sha256,
      before: { command: row.action.command, message: row.action.message },
      after: { command: res.command, message: res.message },
    }
  }),
)
await writeFile(
  new URL('./readout-actions.json', import.meta.url),
  JSON.stringify(pairs, null, 2) + '\n',
)
console.log(pairs)
