import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { basename, dirname, join } from 'node:path'

// Legacy receipts know the first prompt. Some runs separately captured the CLI's stdin.
export function promptReceipt(run, row) {
  const { attempts, prompt } = row
  if (!Number.isSafeInteger(attempts) || attempts < 1) return {}
  if (attempts === 1) return { attempts }
  const retry = prompt + '\n\n[RETRY ' + attempts + '/'
  if (typeof row.acceptedPrompt === 'string') {
    assert.ok(row.acceptedPrompt.startsWith(retry), 'Recorded retry differs from the game input')
    return { attempts, acceptedPrompt: row.acceptedPrompt }
  }
  const folder = join(run, 'prompt-captures', basename(dirname(row.image.path)), basename(row.image.path, '.png'))
  const replies = join(folder, 'replies')
  if (!existsSync(replies)) return { attempts }
  const outputs = readdirSync(replies)
  const matching = []
  for (const file of readdirSync(folder).filter(name => /^[a-f0-9]{64}\.txt$/.test(name))) {
    const raw = readFileSync(join(folder, file))
    assert.equal(createHash('sha256').update(raw).digest('hex') + '.txt', file)
    const sent = raw.toString('utf8')
    if (!sent.startsWith(retry)) continue
    const prefix = file.slice(0, -4) + '-'
    const hasAcceptedReply = outputs.some(name => {
      if (!name.startsWith(prefix)) return false
      const bytes = readFileSync(join(replies, name), 'utf8')
      try {
        return isDeepStrictEqual(JSON.parse(bytes), row.response)
      } catch {
        // A timed-out or rejected attempt may leave a partial or malformed reply.
        return false
      }
    })
    if (hasAcceptedReply) matching.push(sent)
  }
  return matching.length === 1 ? { attempts, acceptedPrompt: matching[0] } : { attempts }
}
