// A diagnostic decision, not a played match. Only the public score changes.
// The world, clocks, vision, radio, private memory and legal actions are identical.
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { createLunaTeam } from './luna.js'
const [run, probe, out] = process.argv.slice(2)
if (!out) throw Error('Pass the run directory, receipts directory and output file')
const read = (f) => JSON.parse(gunzipSync(readFileSync(join(run, f))))
const o = read('turn-9.gz').observations[1],
  mem = read('state-9.gz').memory[1]
const rows = []
for (let pair = 0; pair < 6; pair++) {
  const arms =
    pair % 2
      ? [
          [2, 0],
          [0, 2],
        ]
      : [
          [0, 2],
          [2, 0],
        ]
  rows.push(
    ...(await Promise.all(
      arms.map(async (score) => {
        const runDir = join(probe, pair + '-' + score.join('-'))
        const t = await createLunaTeam({
          runDir,
          fieldControls: true,
          spatialReadout: true,
          detailedRules: true,
          reasoningEffort: 'medium',
        })
        const action = await t.decide({ ...o, score }, mem)
        const receipt = JSON.parse(readFileSync(join(runDir, 'receipts', 'tick-360-seat-1.json')))
        return {
          pair,
          score,
          command: action.command,
          message: action.message,
          image: receipt.image.sha256,
        }
      }),
    )),
  )
}
assert.equal(new Set(rows.map((r) => r.image)).size, 1)
writeFileSync(out, JSON.stringify({ seed: 113, tick: 360, id: 1, rows }, null, 2) + '\n')
