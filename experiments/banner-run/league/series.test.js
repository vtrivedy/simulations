import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { createMatch, observe, snapshot } from './engine.js'
import { lunaPrompt } from './luna.js'
import {
  admitRestart,
  assignHalftime,
  authorHalftime,
  classifyArm,
  readBook,
  teamCard,
  verifyHalf,
} from './series.js'
const slots = Array.from({ length: 12 }, (_, i) => i)
const full = { history: 'full', historyTeam: 'both', subSeat: null, subArm: null }
const run = fileURLToPath(new URL('./match-runner.js', import.meta.url))
const json = (p) => JSON.parse(gunzipSync(readFileSync(p)))
function sample(seed = 3, note = id => 'plan-' + seed + '-' + id + ' ' + '🏁'.repeat(id + 1)) {
  const state = createMatch(seed, { halfTicks: 120 })
  state.tick = 120
  state.turn = 3
  state.period = 2
  state.inboxes = slots.map((id) => [{ from: id, tick: 80, text: 'before-' + id }])
  return authorHalftime({
    state,
    pregameMemory: slots.map((id) => ({ id, note: 'initial-' + id, recent: [] })),
    memory: slots.map((id) => ({ id, note: 'private-' + id, recent: [] })),
    writes: slots.map((id) => ({
      broadcast: 'radio-' + id,
      fieldNote: note(id),
    })),
    source: 'scripted',
    ruleset: 'fake-fixture',
    settings: {},
    seriesOrigin: 'series-' + seed,
  })
}

test('independent authors may deliver the same or empty matched note to a substitute', () => {
  for (const [own, donor, expected] of [
    [sample(3, () => ''), sample(4), ''],
    [sample(3, id => id === 0 ? 'north' : ''), sample(4, id => id === 0 ? 'north gate' : ''), '0 north'],
    [sample(3, () => 'same'), sample(4, () => 'same'), '0 same | 1 same | 2 same | 3 same | 4 same | 5 same'],
  ]) {
    for (const subArm of ['own', 'unrelated']) {
      const result = assignHalftime(own, { ...full, subSeat: 3, subArm }, donor)
      assert.equal(result.admissions[3].halftime.fieldNote, expected)
      assert.equal(result.record.donorArchiveId, donor.archiveId)
      assert.equal(result.record.matchedLength, [...expected].length)
    }
  }
})

test('history arms change just the assigned team’s admitted past at one shared physical restart', () => {
  const a = sample(),
    recalled = assignHalftime(a, full),
    reset = assignHalftime(a, { ...full, history: 'pregame', historyTeam: 'ember' })
  assert.equal(reset.record.origin, recalled.record.origin)
  assert.equal(reset.record.archiveId, recalled.record.archiveId)
  for (const id of slots) {
    const o = observe(a.state, id),
      v = admitRestart(o, reset.admissions)
    assert.deepEqual(v.self, o.self)
    assert.equal(reset.memory[id].note, (id < 6 ? 'initial-' : 'private-') + id)
    assert.equal(v.inbox.filter((m) => m.phase === 'halftime').length, id < 6 ? 0 : 6)
    assert.ok(v.inbox.every((m) => Math.floor(m.from / 6) === o.team))
    assert.deepEqual(v.halftime, { status: 'returning' })
  }
  recalled.memory[0].note = 'tainted'
  recalled.admissions[0].inbox[0].text = 'tainted'
  verifyHalf(a)
  assert.equal(a.memory[0].note, 'private-0')
  assert.throws(() => verifyHalf({ ...a, tick: a.tick + 1 }), /checksum/)
})

test('substitute receives only the chosen field note, authored before players knew the replacement', () => {
  const a = sample(),
    d = sample(8),
    subSeat = 7
  const fork = (arm, donor = null) => assignHalftime(a, { ...full, subArm: arm, subSeat }, donor)
  const empty = fork('none'),
    own = fork('own', d),
    other = fork('unrelated', d),
    ret = fork('returning')
  assert.equal(own.record.matchedLength, other.record.matchedLength)
  assert.notEqual(own.record.deliveredNote, other.record.deliveredNote)
  assert.deepEqual(own.admissions[0], empty.admissions[0])
  for (const r of [empty, own, other]) {
    assert.equal(r.memory[subSeat], '')
    assert.deepEqual(r.admissions[subSeat].inbox, [])
    assert.equal(r.admissions[subSeat].halftime.status, 'substitute')
    assert.equal(r.admissions[subSeat].halftime.fieldNote, r.record.deliveredNote ?? undefined)
    assert.deepEqual(r.admissions[6], ret.admissions[6])
  }
  assert.equal(ret.memory[subSeat].note, 'private-7')
  assert.ok(ret.admissions[subSeat].inbox.length > 0)
  assert.throws(() => fork('unrelated', a), /independent/)
  assert.throws(() => classifyArm({ subArm: 'own' }))
  assert.throws(() => classifyArm({ history: 'pregame', subArm: 'own', subSeat: '6' }))
})

test('all six nonempty entries share the card character budget with room redistributed from shorter entries', () => {
  const six = slots.slice(0, 6).map((id) => ({ id, team: 0, fieldNote: String(id).repeat(70) }))
  const card = teamCard(six, 0)
  assert.equal(Array.from(card).length, 240)
  const lengths = card.split(' | ').map((part, id) => {
    assert.ok(part.startsWith(id + ' ' + id))
    return [...part.slice(2)].length
  })
  assert.ok(Math.max(...lengths) - Math.min(...lengths) <= 1)
  six[0].fieldNote = '🏁'
  const flexible = teamCard(six, 0)
  assert.equal([...flexible].length, 240)
  assert.ok(flexible.startsWith('0 🏁 | '))
  assert.ok(flexible.split(' | ')[5].length > card.split(' | ')[5].length)
  assert.equal(teamCard(six.slice(1, 3), 0), '1 ' + '1'.repeat(70) + ' | 2 ' + '2'.repeat(70))
})

test('an archived book transfers only each matching slot, clears stale Luna orders, and records origin', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jersey-book-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'book.json')
  const b = {
    version: 1,
    sourceSeries: 'first',
    team: 1,
    notes: slots.slice(6).map((id) => ({ id, note: 'note-' + id, recent: ['private-' + id] })),
  }
  writeFileSync(path, JSON.stringify(b))
  const book = readBook(path, 0, 'luna')
  assert.deepEqual(book.notes[0], { id: 0, note: 'note-6', recent: [] })
  assert.notEqual(book.notes[0], book.notes[1])
  b.notes[1].id = 11
  writeFileSync(path, JSON.stringify(b))
  assert.throws(() => readBook(path, 0, 'luna'), /another slot/)
})

test('halftime writer sees its own memory and live team radio without advance knowledge of a substitution', () => {
  const a = sample(),
    o = { ...observe(a.state, 7), phase: 'halftime-writing' }
  const s = lunaPrompt(o, a.memory[7], { fieldControls: true })
  assert.ok(s.includes('private-7') && !s.includes('private-6'))
  assert.ok(s.includes('before-7') && !s.includes('before-1"'))
  assert.ok(s.includes('fieldNote') && !s.includes('Choose a literal control'))
})

test('native-independent runner pauses at the horn, resumes identically to uninterrupted play, and rejects a changed treatment', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'series-run-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const launch = (out, options, ok = true) => {
    const res = spawnSync(process.execPath, [run, '--out=' + join(dir, out), ...options], {
      encoding: 'utf8',
    })
    if (ok) assert.equal(res.status, 0, res.stderr)
    else assert.notEqual(res.status, 0)
    return res
  }
  const args = [
    '--series=yes',
    '--halfTicks=120',
    '--leadPass=yes',
    '--ladder=yes',
    '--side=mirrored',
    '--emberStyle=guard',
    '--tideStyle=rush',
  ]
  launch('full', args)
  launch('paused', [...args, '--maxTurns=3'])
  const arc = json(join(dir, 'paused', 'halftime.gz'))
  verifyHalf(arc)
  assert.equal(arc.state.period, 2)
  assert.equal(arc.writers.length, 12)
  launch('paused', args)
  const result = json(join(dir, 'full', 'match.json.gz')),
    again = json(join(dir, 'paused', 'match.json.gz'))
  assert.deepEqual(again, result)
  assert.equal(again.turns.length, 6)
  assert.ok(Object.keys(again.protocol).includes('rematch-mechanics.js'))
  assert.ok(!Object.keys(again.protocol).includes('film.js'))
  const forkArgs = ['--fork=' + join(dir, 'paused', 'halftime.gz'), '--subSeat=7', '--subArm=none']
  launch('branch', [...forkArgs, '--maxTurns=1'])
  launch('branch', forkArgs)
  const branch = json(join(dir, 'branch', 'match.json.gz'))
  assert.equal(branch.halftime.origin, result.halftime.origin)
  assert.equal(branch.halftime.fieldDigest, result.halftime.fieldDigest)
  assert.deepEqual(branch.initial, snapshot(arc.state))
  assert.deepEqual(branch.turns[0].observations[7].inbox, [])
  assert.deepEqual(branch.turns[1].observations[7].halftime, undefined)
  launch('branch', [...forkArgs, '--tideStyle=guard'], false)
  for (const [flags, error] of [
    [['--leapPass=yes'], /Unknown match option/],
    [['--leadPass=yes', '--leadPass=no'], /Duplicate match option/],
    [['--hud=unknown'], /Expected --hud/],
    [['--hud=coordinates'], /Luna player interface/],
    [['--readout=of'], /Expected --readout/],
    [['--concurrency=13'], /Expected a concurrency/],
  ]) assert.match(launch('bad-arguments', flags, false).stderr, error)
})
