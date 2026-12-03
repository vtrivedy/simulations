import { readFileSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { controlName } from './field-controls.js'
import { promptReceipt } from './prompt-receipt.js'
import { verifyHalf, teamCard, digest } from './series.js'

// Checks completed games, including checkpoint forks whose first radio inbox
// and private notes can legitimately come from before that fork.
const root = resolve(process.argv[2] || '.')
const match = JSON.parse(gunzipSync(readFileSync(join(root, 'match.json.gz'))))
assert.equal(match.source, 'luna')
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const readZip = (p) => JSON.parse(gunzipSync(readFileSync(p)))
const secondary = Object.fromEntries(
  process.argv.slice(3).map((a) => {
    const i = a.indexOf('=')
    return [a.slice(2, i), a.slice(i + 1)]
  }),
)
const reference = (name) =>
  secondary.runtime ? pathToFileURL(resolve(secondary.runtime, name)) : new URL(name, import.meta.url)
const { renderPOV } = await import(reference('pov.js'))
const { encodePNG } = await import(reference('png.js'))
const pinnedPrompt = secondary.runtime && match.protocol
  ? (await import(reference('luna.js'))).lunaPrompt
  : undefined
const hud = match.settings?.hud ?? 'classic'
let panel
if (pinnedPrompt && hud !== 'classic') {
  if (hud === 'coordinates') panel = (await import(reference('field-chart.js'))).fieldChart
  else if (hud === 'banners') panel = (await import(reference('banner-caption.js'))).visibleFlagCaption
  else throw Error('Unknown recorded HUD ' + hud)
}
let receiptsVerified = 0, gamePromptsReconstructed = 0, acceptedPromptsKnown = 0
let retriesWithRecordedPrompt = 0, retriesWithMissingPrompt = 0
const half = match.halftime
let halfImages = 0,
  halfTokens = 0,
  halfDeliveries = 0,
  declaredResets = 0
let archive
if (half) {
  const local = join(root, 'halftime.gz')
  archive = readZip(local)
  verifyHalf(archive)
  for (const key of ['tick', 'archiveId', 'origin', 'fieldDigest', 'writers', 'teamNotes'])
    assert.deepEqual(archive[key], half[key])
  const noteRoot = secondary.origin ?? root
  const journalPath = join(noteRoot, 'halftime-decisions.jsonl')
  if (existsSync(journalPath)) {
    const writers = readFileSync(journalPath, 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse)
      .filter((r) => r.ok)
    assert.equal(writers.length, 12)
    assert.equal(new Set(writers.map((r) => r.id)).size, 12)
    for (const r of writers) {
      const w = archive.writers[r.id],
        o = r.observation
      assert.equal(r.model, 'gpt-6-luna')
      assert.equal(r.phase, 'halftime-writing')
      assert.equal(o.phase, r.phase)
      assert.equal(o.halftime, undefined)
      assert.equal(r.tick, archive.tick)
      assert.equal(o.id, r.id)
      assert.equal(o.team, w.team)
      assert.equal(r.priorMemory.id, w.id)
      assert.deepEqual(r.priorMemory, archive.memory[w.id])
      assert.deepEqual(o.inbox, archive.state.inboxes[w.id])
      assert.equal(w.broadcast, r.response.broadcast.trim())
      assert.equal(w.fieldNote, r.response.fieldNote.trim().replace(/\s+/gu, ' '))
      assert.equal(w.receipt.signature, r.signature)
      assert.equal(w.receipt.outputTokens, r.usage.outputTokens)
      assert.ok(r.usage.outputTokens > 0)
      checkImage(noteRoot, r)
      halfImages++
      halfTokens += r.usage.outputTokens
    }
  } else if (match.startTick < half.tick)
    throw Error('Originating series is missing its halftime journal')
  if (half.subArm === 'unrelated' || half.subArm === 'own') {
    assert.equal(half.matchedLength, [...half.deliveredNote].length)
    if (half.subArm === 'own')
      assert.equal(
        half.deliveredNote,
        teamCard(archive.writers, Math.floor(half.subSeat / 6), half.matchedLength),
      )
    if (secondary.donor) {
      const donor = readZip(secondary.donor)
      verifyHalf(donor)
      assert.equal(donor.archiveId, half.donorArchiveId)
      assert.notEqual(donor.origin, archive.origin)
      const team = Math.floor(half.subSeat / 6)
      assert.equal(
        half.matchedLength,
        Math.min([...donor.teamNotes[team]].length, [...archive.teamNotes[team]].length),
      )
      if (half.subArm === 'unrelated')
        assert.equal(half.deliveredNote, teamCard(donor.writers, team, half.matchedLength))
    }
  }
}
function checkImage(dir, r) {
  const prefix = r.phase === 'halftime-writing' ? 'halftime-' : ''
  const receipt = join(dir, prefix + 'receipts', 'tick-' + r.tick + '-seat-' + r.id + '.json')
  assert.deepEqual(JSON.parse(readFileSync(receipt, 'utf8')), r, 'journal differs from ' + receipt)
  receiptsVerified++
  const recorded = promptReceipt(dir, r)
  if (recorded.attempts === 1 || recorded.acceptedPrompt) acceptedPromptsKnown++
  if (recorded.attempts > 1) {
    if (recorded.acceptedPrompt) retriesWithRecordedPrompt++
    else retriesWithMissingPrompt++
  }
  if (pinnedPrompt) {
    for (const setting of ['reasoningEffort', 'fieldControls', 'detailedRules', 'spatialReadout'])
      assert.equal(r[setting], match.settings[setting], 'unexpected ' + setting)
    const basePrompt = pinnedPrompt(r.observation, r.priorMemory, match.settings)
    const expected = panel ? basePrompt + '\n' + panel(r.observation) : basePrompt
    assert.equal(r.prompt, expected, 'model prompt differs from pinned runtime')
    gamePromptsReconstructed++
  }
  assert.equal(r.imageArgument, '--image=' + r.image.path)
  const attached = readFileSync(join(dir, r.image.path))
  assert.equal(hash(attached), r.image.sha256)
  assert.deepEqual(encodePNG(renderPOV(r.observation)), attached)
  assert.equal(
    r.signature,
    hash(JSON.stringify([r.model, r.observation, r.prompt, r.image.sha256])),
  )
}
let checkpointsVerified = 0,
  runtimeFilesVerified = 0
if (match.protocol) {
  assert.equal(match.ruleset, digest(match.protocol))
  const last = readZip(join(root, 'checkpoint.gz'))
  assert.equal(last.ruleset, match.ruleset)
  assert.equal(last.state.tick, match.final.tick)
  assert.deepEqual(last.state.score, match.final.score)
  if (secondary.runtime)
    for (const [name, expected] of Object.entries(match.protocol)) {
      assert.equal(
        hash(readFileSync(resolve(secondary.runtime, name))),
        expected,
        'runtime file ' + name,
      )
      runtimeFilesVerified++
    }
}
const all = readFileSync(join(root, 'decisions.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
const seats = new Map()
for (const row of all.filter((r) => r.ok)) {
  const key = row.tick + ':' + row.id
  assert.ok(!seats.has(key), 'duplicate publish ' + key)
  seats.set(key, row)
}
let outputTokens = 0,
  retried = 0,
  radioDeliveries = 0,
  privateNoteLinks = 0
const timings = []
const prior = new Map()
for (const turn of match.turns) {
  if (match.protocol) {
    const pre = readZip(join(root, 'state-' + Math.floor(turn.tick / 40) + '.gz'))
    assert.equal(pre.ruleset, match.ruleset)
    assert.equal(pre.state.tick, turn.tick)
    assert.equal(digest({ state: pre.state, memory: pre.memory }), turn.checkpoint)
    checkpointsVerified++
  }
  assert.equal(turn.actions.length, 12)
  assert.equal(turn.observations.length, 12)
  for (const [id, o] of turn.observations.entries()) {
    const row = seats.get(turn.tick + ':' + id)
    assert.ok(row, 'missing inference for seat ' + id + ' at ' + turn.tick)
    assert.equal(row.model, 'gpt-6-luna')
    assert.ok(row.usage.outputTokens > 0)
    assert.deepEqual(row.imageArgument, '--image=' + row.image.path)
    assert.deepEqual(row.observation, o)
    assert.deepEqual(row.action, turn.actions[id])
    assert.equal(row.action.message, row.response.message)
    assert.equal(row.action.memory.note, row.response.note)
    assert.deepEqual(
      row.action.memory.recent,
      [...row.priorMemory.recent, { tick: o.tick, command: row.action.command, message: row.response.message }].slice(-3),
    )
    assert.deepEqual(
      row.fieldControls
        ? o.options.find((c) => controlName(c) === row.response.pick)
        : o.options[row.response.pick],
      row.action.command,
    )
    assert.equal(row.action.memory.id, id)
    assert.equal(row.priorMemory.id, id)
    const atHorn = half && turn.tick === half.tick
    const fresh =
      atHorn &&
      half.history === 'pregame' &&
      (half.historyTeam === 'both' || half.historyTeam === ['ember', 'tide'][o.team])
    const incoming = atHorn && half.subSeat === id && half.subArm !== 'returning'
    if (atHorn) {
      const postState = readZip(join(root, 'state-' + archive.state.turn + '.gz'))
      const pre = postState.memory[id]
      assert.deepEqual(
        row.priorMemory,
        typeof pre === 'string' ? { id, note: pre, recent: [] } : pre,
      )
      assert.equal(o.halftime.status, incoming ? 'substitute' : 'returning')
      assert.equal(o.halftime.fieldNote, incoming ? (half.deliveredNote ?? undefined) : undefined)
      if (incoming || fresh) {
        assert.deepEqual(o.inbox, [])
        declaredResets++
      }
      if (incoming) assert.deepEqual(row.priorMemory, { id, note: '', recent: [] })
      else if (fresh && !half.books[o.team]) {
        const pregame = archive.pregameMemory[id]
        assert.deepEqual(
          row.priorMemory,
          typeof pregame === 'string' ? { id, note: pregame, recent: [] } : pregame,
        )
      } else if (!half.books[o.team]) assert.deepEqual(row.priorMemory, archive.memory[id])
    }
    if (prior.has(id) && !(atHorn && (fresh || incoming || half.books[o.team]))) {
      assert.deepEqual(row.priorMemory, prior.get(id).action.memory)
      privateNoteLinks++
    }
    for (const m of o.inbox) {
      assert.equal(Math.floor(m.from / 6), o.team)
      if (m.phase === 'halftime') {
        assert.ok(atHorn)
        assert.equal(m.tick, turn.tick)
        assert.equal(half.writers[m.from].broadcast, m.text)
        halfDeliveries++
      } else {
        assert.ok(m.tick < o.tick)
        if (prior.has(m.from)) {
          const sender = prior.get(m.from)
          assert.equal(sender.tick, m.tick)
          assert.equal(sender.action.message.trim(), m.text)
        }
      }
      radioDeliveries++
    }
    checkImage(root, row)
    outputTokens += row.usage.outputTokens
    retried += Number(row.attempts > 1)
    timings.push(row.latencyMs)
  }
  for (const o of turn.observations) prior.set(o.id, seats.get(turn.tick + ':' + o.id))
}
assert.equal(seats.size, match.turns.length * 12)
timings.sort((a, b) => a - b)
console.log(
  JSON.stringify(
    {
      source: match.source,
      startTick: match.startTick,
      endTick: match.final.tick,
      score: match.final.score,
      turns: match.turns.length,
      seats: 12,
      decisions: seats.size,
      verifiedImages: seats.size,
      receiptsVerified,
      gamePromptsReconstructed,
      acceptedPromptsKnown,
      retriesWithRecordedPrompt,
      retriesWithMissingPrompt,
      ...(match.protocol ? { checkpointsVerified, runtimeFilesVerified } : {}),
      ...(half
        ? {
            halftimeWriters: half.writers.length,
            verifiedHalftimeImages: halfImages,
            halftimeOutputTokens: halfTokens,
            halftimeDeliveries: halfDeliveries,
            declaredMemoryResets: declaredResets,
          }
        : {}),
      privateNoteLinks,
      radioDeliveries,
      outputTokens,
      medianCallMs: timings[Math.floor(timings.length / 2)],
      retried,
    },
    null,
    2,
  ),
)
