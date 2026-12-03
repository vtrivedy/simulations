import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { createLunaTeam, lunaPrompt } from './luna.js'
import { pedestalBearings } from './field-controls.js'

const [original, directory, evidence] = process.argv.slice(2)
if (!evidence) throw Error('Pass the base run, a fresh probe directory and an evidence directory')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const rows = []
const receipts = []
for (let seat = 6; seat < 12; seat++) {
  const request = 'halftime-receipts/tick-1200-seat-' + seat + '.json'
  const archived = JSON.parse(readFileSync(join(original, request)))
  const view = archived.observation
  assert.equal(archived.attempts, 1)
  assert.equal(archived.model, 'gpt-6-luna')
  assert.equal(archived.reasoningEffort, 'medium')
  assert.equal(view.phase, 'halftime-writing')
  assert.deepEqual(view.enemyHome, [24, 5])
  assert.equal(lunaPrompt(view, archived.priorMemory, archived), archived.prompt)
  assert.ok(!archived.prompt.includes(pedestalBearings(view)))
  const row = { seat, bearingLine: pedestalBearings(view), archived: archived.response }
  const arms = seat % 2 ? ['bearings', 'stock'] : ['stock', 'bearings']
  const pair = await Promise.all(arms.map(async arm => {
    const runDir = resolve(directory, arm)
    // Each arm and seat has a separate receipt. Sampled players never share a memory.
    const team = await createLunaTeam({
      runDir, concurrency: 1, timeoutMs: 180000, maxRetries: 2,
      spatialReadout: archived.spatialReadout, detailedRules: archived.detailedRules,
      fieldControls: archived.fieldControls, reasoningEffort: archived.reasoningEffort,
      observationPanel: arm === 'bearings' ? pedestalBearings : undefined,
    })
    const decision = await team.decide(view, archived.priorMemory)
    const reply = JSON.parse(readFileSync(join(runDir, request)))
    const originalPrompt = archived.prompt + (arm === 'bearings' ? '\n' + row.bearingLine : '')
    assert.equal(reply.prompt, originalPrompt)
    if (arm === 'stock') assert.equal(reply.signature, archived.signature)
    assert.deepEqual(reply.priorMemory, archived.priorMemory)
    assert.deepEqual(reply.observation, view)
    assert.deepEqual(reply.response, decision)
    const png = readFileSync(join(runDir, reply.image.path))
    assert.equal(hash(png), archived.image.sha256)
    assert.deepEqual(png, readFileSync(join(original, archived.image.path)))
    return { arm, decision, receipt: { ...reply, arm, image: { ...reply.image, pngBase64: png.toString('base64') } } }
  }))
  for (const { arm, decision, receipt } of pair) {
    row[arm] = decision
    receipts.push(receipt)
  }
  rows.push(row)
  console.log('Completed both halftime messages for Tide', seat)
}
mkdirSync(evidence, { recursive: true })
writeFileSync(join(evidence, 'halftime-bearings.json'), JSON.stringify({ seed: 7141, tick: 1200, rows }, null, 2) + '\n')
writeFileSync(join(evidence, 'halftime-bearings-receipts.jsonl.gz'), gzipSync(receipts.map(r => JSON.stringify(r)).join('\n')))
