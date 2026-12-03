// At 96 seconds one legal handoff preserved team possession with the other
// eleven orders fixed. Evaluate the same seat with alternative control interfaces.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { createLunaTeam } from './luna.js'
const [dir, resultsDir, out] = process.argv.slice(2)
if (!out) throw Error('Pass match directory, receipts directory and results file')
const load = (file) => JSON.parse(gunzipSync(readFileSync(join(dir, file))))
const id = 4,
  tick = 1920,
  turn = load('turn-48.gz'),
  o = turn.observations[id],
  mem = load('state-48.gz').memory[id]
const original = JSON.parse(readFileSync(join(dir, 'receipts', 'tick-1920-seat-4.json')))
const scan = JSON.parse(
  readFileSync(new URL('./evidence/possessions/last-chance.json', import.meta.url)),
)
const safe = scan.find((s) => s.player === 4 && s.finalDecision === 96).survivors
assert.deepEqual(safe, [{ op: 'pass', target: 3 }])
const rows = []
for (let round = 0; round < 4; round++) {
  const combos = [
    ['low', false],
    ['medium', true],
    ['medium', false],
    ['low', true],
  ]
  if (round % 2) combos.reverse()
  rows.push(
    ...(await Promise.all(
      combos.map(async ([reasoningEffort, fieldControls]) => {
        const runDir = join(resultsDir, round + '-' + reasoningEffort + '-' + fieldControls)
        const team = await createLunaTeam({
          runDir,
          detailedRules: true,
          spatialReadout: true,
          fieldControls,
          reasoningEffort,
        })
        const a = await team.decide(o, mem)
        const r = JSON.parse(readFileSync(join(runDir, 'receipts', 'tick-1920-seat-4.json')))
        if (!fieldControls) assert.equal(r.prompt, original.prompt)
        assert.equal(r.image.sha256, original.image.sha256)
        return {
          round,
          reasoningEffort,
          fieldControls,
          command: a.command,
          message: a.message,
          keepsPossession: safe.some((c) => c.op === a.command.op && c.target === a.command.target),
        }
      }),
    )),
  )
}
writeFileSync(out, JSON.stringify({ id, tick, rows }, null, 2) + '\n')
