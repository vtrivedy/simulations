import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promptReceipt } from './prompt-receipt.js'

test('a recorded retry must match the seat, the submitted text and the accepted reply', () => {
  const run = mkdtempSync(join(tmpdir(), 'banner-prompt-receipt-'))
  try {
    const row = { prompt: 'Here is the field.', attempts: 2, response: { pick: 'wait' }, image: { path: 'images/tick-40-seat-7.png' } }
    assert.deepEqual(promptReceipt(run, { ...row, attempts: 1 }), { attempts: 1 })
    assert.deepEqual(promptReceipt(run, row), { attempts: 2 })
    const folder = join(run, 'prompt-captures/images/tick-40-seat-7')
    mkdirSync(join(folder, 'replies'), { recursive: true })
    function write(suffix, reply) {
      const input = row.prompt + '\n\n[RETRY 2/3] ' + suffix
      const digest = createHash('sha256').update(input).digest('hex')
      writeFileSync(join(folder, digest + '.txt'), input)
      writeFileSync(join(folder, 'replies', digest + '-1.json'), reply)
      return input
    }
    write('Aborted request.', '{"pick":')
    write('Different answer.', '{"pick":"look N"}')
    assert.deepEqual(promptReceipt(run, row), { attempts: 2 })
    const used = write('Corrected order.', '{"pick":"wait"}')
    assert.deepEqual(promptReceipt(run, row), { attempts: 2, acceptedPrompt: used })
    assert.deepEqual(promptReceipt(run, { ...row, attempts: 3 }), { attempts: 3 })
    write('Another possible accepted input.', '{"pick":"wait"}')
    assert.deepEqual(promptReceipt(run, row), { attempts: 2 })
    assert.deepEqual(promptReceipt(run, { ...row, acceptedPrompt: used }), { attempts: 2, acceptedPrompt: used })
  } finally {
    rmSync(run, { recursive: true, force: true })
  }
})
