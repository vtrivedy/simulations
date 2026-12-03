import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { promptReceipt } from './prompt-receipt.js'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')

export function huddleJournal(dir, half) {
  if (!half) return null
  const original = join(dir, 'halftime-decisions.jsonl')
  const cut = join(dir, 'huddle.jsonl.gz')
  let text
  if (existsSync(original)) text = readFileSync(original, 'utf8')
  else if (existsSync(cut)) text = gunzipSync(readFileSync(cut)).toString('utf8')
  else return null
  const rows = text.trim().split('\n').map(JSON.parse).filter(r => r.ok)
  assert.equal(rows.length, 12)
  assert.equal(new Set(rows.map(r => r.id)).size, 12)
  for (const row of rows) {
    const w = half.writers[row.id]
    assert.equal(row.phase, 'halftime-writing')
    assert.equal(row.observation.phase, row.phase)
    assert.equal(row.tick, half.tick)
    assert.equal(row.id, w.id)
    assert.equal(row.team, w.team)
    assert.equal(row.priorMemory.id, w.id)
    assert.equal(row.response.broadcast.trim(), w.broadcast)
    assert.equal(row.response.fieldNote.trim().replace(/\s+/gu, ' '), w.fieldNote)
    assert.equal(row.signature, w.receipt.signature)
    assert.equal(row.image.sha256, w.receipt.imageSha256)
    assert.equal(row.signature, hash(JSON.stringify([row.model, row.observation, row.prompt, row.image.sha256])))
    const png = row.image.pngBase64 ? Buffer.from(row.image.pngBase64, 'base64') : readFileSync(join(dir, row.image.path))
    assert.equal(hash(png), row.image.sha256)
    if (row.huddleArchiveId) assert.equal(row.huddleArchiveId, half.archiveId)
    row.huddleArchiveId = half.archiveId
    Object.assign(row, promptReceipt(dir, row))
    row.image.pngBase64 = png.toString('base64')
  }
  return gzipSync(rows.map(r => JSON.stringify(r)).join('\n'))
}
