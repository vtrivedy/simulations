import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')

export function recordingProtocol(directory, hasLuna, transport) {
  const files = new Map()
  function include(path) {
    const name = relative(directory, path)
    if (files.has(name)) return
    const contents = readFileSync(path, 'utf8')
    files.set(name, sha(contents))
    for (const [, dependency] of contents.matchAll(/from\s+['"](\.[^'"]+\.(?:js|ts))['"]/g))
      include(resolve(dirname(path), dependency))
  }
  for (const file of [
    'match-runner.js', 'engine.js',
    ...(hasLuna ? ['luna.js', 'subscription-codex.sh'] : []),
    ...(transport === 'minecraft' ? ['mc-seats.js'] : []),
  ]) include(resolve(directory, file))
  return Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b)))
}

export function verifyRecordingRuntime(directory, recorded) {
  const settings = recorded.settings
  const hasLuna = settings.controllers?.some(c => c.kind === 'luna') ?? (recorded.source === 'luna')
  const protocol = recordingProtocol(directory, hasLuna, settings.transport)
  assert.equal(sha(JSON.stringify(protocol)), recorded.ruleset, 'Runtime differs from the recording')
}
