// Repeat a single archived decision, removing only one specified radio delivery.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { createLunaTeam } from './luna.js'

const [matchDir, outDir, turnArg = '6', recipientArg = '0', senderArg = '3', resultFile] =
  process.argv.slice(2)
const turn = Number(turnArg),
  recipient = Number(recipientArg),
  sender = Number(senderArg)
if (!outDir) throw Error('Usage: node radio-probe.js source-match-directory output-directory')
const load = (n) => JSON.parse(gunzipSync(readFileSync(join(matchDir, n))))
const o = load('turn-' + turn + '.gz').observations[recipient],
  memory = load('state-' + turn + '.gz').memory[recipient]
const report = o.inbox.find((m) => m.from === sender)
assert.ok(report && o.id === recipient)
const rows = []
for (let pair = 0; pair < 6; pair++) {
  const runs = pair % 2 ? ['withhold', 'deliver'] : ['deliver', 'withhold']
  const results = await Promise.all(
    runs.map(async (treatment) => {
      const obs = {
        ...o,
        inbox: treatment === 'withhold' ? o.inbox.filter((m) => m !== report) : o.inbox,
      }
      const runDir = resolve(outDir, 'pair-' + pair + '-' + treatment)
      const seats = await createLunaTeam({ runDir, spatialReadout: true, concurrency: 1 })
      const a = await seats.decide(obs, memory)
      const receipt = JSON.parse(
        readFileSync(join(runDir, 'receipts', 'tick-' + o.tick + '-seat-' + o.id + '.json')),
      )
      return {
        pair,
        treatment,
        image: receipt.image.sha256,
        signature: receipt.signature,
        command: a.command,
        message: a.message,
      }
    }),
  )
  rows.push(...results)
}
assert.equal(new Set(rows.map((r) => r.image)).size, 1)
for (const treatment of ['deliver', 'withhold'])
  assert.equal(
    new Set(rows.filter((r) => r.treatment === treatment).map((r) => r.signature)).size,
    1,
  )
writeFileSync(
  resultFile ?? new URL('./evidence/luna-radio-probe.json', import.meta.url),
  JSON.stringify({ source: 'gpt-6-luna', tick: o.tick, recipient: o.id, report, rows }, null, 2) +
    '\n',
)
