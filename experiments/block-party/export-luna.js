import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { createWorldView } from './web/world.js'
import { SEATS, PIECES, FLOOR, makeCourse, builderFor, score, laneTaken } from './game.js'

// Validate the completion, provenance, order of events and the private inputs of every seat.
const [gameFile, journalFile, outFile, notesFile] = process.argv.slice(2)
if (!outFile)
  throw Error('Usage: node export-luna.js replay.json decisions.jsonl review.html [notes.json]')
const bytes = await readFile(gameFile)
const match = JSON.parse((gameFile.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString())
const journal = (await readFile(journalFile, 'utf8'))
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l))
const events = match.timeline
assert.equal(match.heats.length, 3)
assert.ok(events.every((e, i) => e.seq === i + 1 && (!i || e.at >= events[i - 1].at)))
const dialogs = events.filter((e) => e.type === 'chat')
for (const e of dialogs)
  assert.deepEqual(
    e.recipients,
    SEATS.filter((s) => s.team === SEATS[e.id].team).map((s) => s.id),
  )
for (const d of journal) {
  assert.equal(d.model, 'gpt-6-luna')
  assert.ok(d.usage.outputTokens > 0)
  for (const seq of d.received)
    assert.ok(dialogs.some((e) => e.seq === seq && e.recipients.includes(d.id)))
}
for (const h of match.heats) {
  assert.equal(h.results.length, 12)
  assert.ok(!h.outcomes.includes('disconnect'))
  assert.equal(new Set(h.results.map((r) => r.id)).size, 12)
  assert.deepEqual(h.awards, score(h.outcomes))
  assert.ok(h.frames.some((f) => f.positions.filter(Boolean).length === 12))
  for (const s of SEATS) {
    const path = h.frames.map((f) => f.positions[s.id]).filter(Boolean)
    assert.deepEqual(
      h.routes[s.id],
      [0, 1, 2].map((i) => laneTaken(path, i)),
    )
    const decisions = journal.filter((d) => d.round === h.round && d.id === s.id)
    const local = events.filter((e) => e.round === h.round && e.id === s.id)
    for (const phase of ['huddle', 'reply', 'routing']) {
      const calls = decisions.filter((d) => d.phase === phase)
      assert.equal(calls.length, 1, s.name + ' round ' + h.round + ' ' + phase)
      const call = calls[0]
      const visible = dialogs.filter(
        (e) =>
          e.recipients.includes(s.id) &&
          (e.round < h.round ||
            (e.round === h.round &&
              (phase === 'routing' || (phase === 'reply' && e.phase === 'huddle')))),
      )
      assert.deepEqual(
        call.received,
        visible.map((e) => e.seq),
      )
      if (phase === 'routing') {
        const route = local.find((e) => e.type === 'route')
        assert.deepEqual(route.lanes, [call.choice.gap1, call.choice.gap2, call.choice.gap3])
      } else {
        const messages = local.filter((e) => e.type === 'chat' && e.phase === phase)
        assert.deepEqual(
          messages.map((e) => e.text),
          call.choice.message.trim() ? [call.choice.message.trim()] : [],
        )
      }
    }
    const builds = decisions.filter((d) => d.phase === 'build')
    if (s.id === builderFor(s.team, h.round)) {
      const action = local.find((e) => ['placement', 'pass'].includes(e.type))
      const choice = builds.at(-1)?.choice
      for (const d of builds)
        assert.deepEqual(
          d.received,
          dialogs
            .filter((e) => e.recipients.includes(s.id) && e.seq < action.seq)
            .map((e) => e.seq),
        )
      assert.ok(action && choice)
      assert.deepEqual(
        action.type === 'pass' ? ['pass'] : [action.piece, action.x, action.z],
        choice.piece === 'pass' ? ['pass'] : [choice.piece, choice.x, choice.z],
      )
      assert.ok(
        action.seq > Math.max(0, ...dialogs.filter((e) => e.round === h.round).map((e) => e.seq)),
      )
    } else assert.equal(builds.length, 0)
  }
}
const payload = {
  match,
  model: 'gpt-6-luna',
  calls: journal.length,
  seats: SEATS,
  initial: [...makeCourse(match.seed).values()],
  pieces: PIECES,
  notes: notesFile ? JSON.parse(await readFile(notesFile, 'utf8')) : [],
}
for (const note of payload.notes) {
  for (const seq of [note.focus, ...note.sequence]) {
    const e = events.find((e) => e.seq === seq)
    assert.ok(
      e &&
        e.round === note.round &&
        (['placement', 'pass'].includes(e.type) || SEATS[e.id].team === note.team),
    )
  }
  if (!note.bridge) continue
  const build = events.find((e) => e.seq === note.bridge)
  assert.ok(build.type === 'placement' && build.piece === 'bridge' && build.round <= note.round)
  for (const id of note.runners) {
    const frames = match.heats[note.round - 1].frames
    assert.ok(
      frames.some((f) => {
        const p = f.positions[id]
        return (
          p &&
          p[1] === FLOOR + 1 &&
          Math.floor(p[2]) === build.z &&
          p[0] >= build.x &&
          p[0] < build.x + 3
        )
      }),
      'No standing sample on the annotated bridge for ' + SEATS[id].name,
    )
  }
}
const template = await readFile(
  fileURLToPath(new URL('./web/film-room.html', import.meta.url)),
  'utf8',
)
await writeFile(
  outFile,
  template
    .replace('/* WORLD VIEW */', () => createWorldView.toString())
    .replace(
      '<!--MATCH-->',
      () =>
        '<script id="match-data" type="application/json">' +
        JSON.stringify(payload).replaceAll('<', '\\u003c') +
        '</script>',
    ),
)
console.log(
  'Verified ' +
    journal.length +
    ' model decisions, ' +
    dialogs.length +
    ' delivered messages, 36 real race results. Wrote ' +
    outFile,
)
