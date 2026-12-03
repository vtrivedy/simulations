// Replay the original orders through the pinned referee and compare every saved camera sample.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'

const [dirArg, ...flags] = process.argv.slice(2)
if (!dirArg)
  throw Error('Usage: node verify-fixture.js run-dir [--runtime=league-dir] [--out=file] [--live|--partial]')
const dir = resolve(dirArg),
  runtime = resolve(
    flags.find((v) => v.startsWith('--runtime='))?.slice(10) ??
      fileURLToPath(new URL('.', import.meta.url)),
  )
const read = (p) => JSON.parse(gunzipSync(readFileSync(join(dir, p))))
const { advance, observe, snapshot, WIDTH } = await import(
  pathToFileURL(join(runtime, 'engine.js'))
)
const { admitRestart } = await import(pathToFileURL(join(runtime, 'series.js')))
const digest = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex')
const cp = read('checkpoint.gz')
const recorded = existsSync(join(dir, 'match.json.gz')) ? read('match.json.gz') : null
const completed = recorded?.complete === true
const partial = flags.includes('--partial')
if (partial && (!recorded || recorded.complete !== false))
  throw Error('Expected a saved partial recording')
if (!completed && !partial && !flags.includes('--live')) throw Error('Fixture has not reached full time')
const tape = completed || partial ? recorded : null
if (tape?.protocol)
  for (const [path, hash] of Object.entries(tape.protocol)) {
    assert.equal(
      createHash('sha256')
        .update(readFileSync(resolve(runtime, path)))
        .digest('hex'),
      hash,
      'Pinned source mismatch: ' + path,
    )
  }
const starts = readdirSync(dir)
  .map((n) => /^state-(\d+)\.gz$/.exec(n))
  .filter(Boolean)
  .map((m) => Number(m[1]))
  .filter((n) => n < cp.state.turn)
  .sort((a, b) => a - b)
assert.ok(starts.length)
let previous,
  frames = 0,
  checkedViews = 0,
  halfChanges = 0,
  oldPeriod,
  firstState
function verifyWorld(f) {
  for (const p of f.players) {
    const tile = f.tiles[p.z * WIDTH + p.x]
    assert.ok(tile && tile.x === p.x && tile.z === p.z)
    if (!p.wait) {
      assert.notEqual(tile.kind, 'void')
      assert.equal(tile.height, p.y)
    }
    if (p.carrying !== null) assert.equal(f.flags[p.carrying].carrier, p.id)
  }
  for (const flag of f.flags)
    if (flag.carrier !== null) {
      const p = f.players[flag.carrier]
      assert.deepEqual([p.carrying, p.x, p.z, p.wait], [flag.team, flag.x, flag.z, 0])
      assert.ok(!flag.flight)
    }
  if (f.ladder) {
    const held = f.players.filter((p) => p.hasLadder)
    assert.equal(held.length, f.ladder.carrier === null ? 0 : 1)
    if (held.length)
      assert.deepEqual(
        [held[0].id, held[0].x, held[0].z, held[0].carrying],
        [f.ladder.carrier, f.ladder.x, f.ladder.z, null],
      )
  }
}
for (const [j, n] of starts.entries()) {
  assert.equal(n, starts[0] + j)
  const pre = read('state-' + n + '.gz'),
    s = pre.state,
    turn = read('turn-' + n + '.gz')
  if (previous) assert.deepEqual(s, previous, 'Gap in the referee state at ' + s.tick)
  if (!firstState) firstState = snapshot(s)
  if (tape) assert.deepEqual(tape.turns[j], turn)
  assert.equal(digest({ state: s, memory: pre.memory }), turn.checkpoint)
  assert.equal(s.tick, turn.tick)
  for (const p of s.players) {
    let o = observe(s, p.id)
    if (pre.admissions && s.tick === pre.halftime?.tick) o = admitRestart(o, pre.admissions)
    if (pre.settings?.mute === 'yes' || (pre.settings?.mute === 'first' && j === 0)) {
      const { recipient, sender } = pre.settings
      if (recipient === null || recipient === o.id)
        o.inbox = sender === null ? [] : o.inbox.filter((m) => m.from !== sender)
    }
    assert.deepEqual(
      turn.observations[p.id],
      o,
      'Incorrect delivered view for seat ' + p.id + ' at ' + s.tick,
    )
    checkedViews++
  }
  let ix = 0,
    tiles = s.tiles.slice()
  advance(s, turn.actions, (f) => {
    if (oldPeriod !== undefined && oldPeriod !== f.period) halfChanges++
    oldPeriod = f.period
    verifyWorld(f)
    if (tiles.every((t, i) => t === f.tiles[i])) delete f.tiles
    else tiles = f.tiles
    assert.deepEqual(turn.frames[ix++], f, 'Camera sample differs at ' + f.tick)
    frames++
  })
  assert.equal(ix, turn.frames.length)
  previous = s
}
assert.deepEqual(previous, cp.state)
if (tape) {
  assert.equal(tape.source, cp.source)
  assert.equal(tape.transport, cp.transport)
  assert.equal(tape.ruleset, cp.ruleset)
  assert.equal(tape.startTick, firstState.tick)
  assert.equal(tape.turns.length, starts.length)
  assert.deepEqual(tape.initial, firstState)
  assert.deepEqual(tape.final, snapshot(previous))
  assert.equal(previous.done, tape.complete)
  if (previous.config.halfTicks && tape.startTick < previous.config.halfTicks &&
    previous.tick >= previous.config.halfTicks) {
    assert.equal(halfChanges, 1)
    assert.equal(tape.halftime?.tick, previous.config.halfTicks, 'Missing halftime archive')
  }
}
const native = readdirSync(dir)
  .filter((n) => /^minecraft-session-\d+\.gz$/.test(n))
  .map((n) => read(n))
if (tape?.transport === 'minecraft') {
  assert.ok(native.length > 0)
  let through = tape.startTick
  const replies = Array(12).fill(0)
  for (const s of native.sort((a, b) => a.fromTick - b.fromTick)) {
    assert.equal(s.profiles.length, 12)
    assert.ok(s.fromTick <= through, 'Gap in native session coverage')
    through = Math.max(through, s.throughTick)
    for (const [id, p] of s.profiles.entries()) {
      assert.equal(id, p.id)
      assert.ok(p.observations >= p.replies)
      assert.ok(p.positionChecks >= p.replies && p.clockChecks >= p.replies)
      replies[id] += p.replies
    }
  }
  assert.equal(through, tape.final.tick)
  const heldHuddle = tape.halftime && tape.startTick < tape.halftime.tick && tape.final.tick >= tape.halftime.tick
  const expected = starts.length + Number(Boolean(heldHuddle))
  for (const count of replies) assert.ok(count >= expected)
}
const report = {
  source: tape?.source ?? cp.source,
  runtime: cp.ruleset,
  complete: Boolean(completed),
  start: firstState.tick,
  tick: previous.tick,
  seriesScore: previous.score,
  turns: starts.length,
  checkedViews,
  frames,
  halftimeChanges: halfChanges,
  nativeSessions: native.map((s) => ({
    from: s.fromTick,
    through: s.throughTick,
    seats: s.profiles.length,
  })),
  finalDigest: digest(snapshot(previous)),
}
const output = flags.find((f) => f.startsWith('--out='))
if (output) writeFileSync(output.slice(6), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify(report))
