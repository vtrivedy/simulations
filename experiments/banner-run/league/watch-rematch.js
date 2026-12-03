// Publish only committed two-second intervals. A receipt for the next interval stays private.
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join, resolve, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promptReceipt } from './prompt-receipt.js'
import { huddleJournal } from './huddle-journal.js'
import { setTimeout } from 'node:timers/promises'
import { gzipSync, gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { snapshot } from './engine.js'

const args = process.argv.slice(2)
const dirs = args.filter((a) => a !== '--once').map((p) => resolve(p))
if (!dirs.length || dirs.some((p) => !/^rematch-[a-z0-9-]+$/.test(basename(p))))
  throw Error('Supply rematch run directories')
const league = fileURLToPath(new URL('./', import.meta.url))
const base = 'evidence/rematch/live/'
mkdirSync(join(league, base), { recursive: true })
const load = (p) => JSON.parse(gunzipSync(readFileSync(p)))
const binary = (path, data) => {
  writeFileSync(path + '.' + process.pid + '.tmp', data)
  renameSync(path + '.' + process.pid + '.tmp', path)
}
const bundle = (o) => gzipSync(JSON.stringify(o), { level: 3 })
const hash = (b) => createHash('sha256').update(b).digest('hex')
const seen = new Map()
const lastStatus = new Map()
const archived = new Set()
function activeOutputs() {
  const lines = execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8' }).split('\n')
  const live = new Set()
  for (const command of lines) {
    if (!/^\s*(?:[^ ]*\/)?node\s+[^ ]*match-runner\.js\s/.test(command)) continue
    const out = /(?:^|\s)--out=(.+?)(?:\s+--|$)/.exec(command)
    if (out) live.add(resolve(out[1].trim()))
  }
  return live
}
function updateStatus(dir, active, replay, halfTicks) {
  const halftime = halfTicks === replay.tick && !existsSync(join(dir, 'halftime.gz'))
  const receipts = halftime ? 'halftime-receipts' : 'receipts'
  let received = 0
  if (!replay.complete)
    for (let id = 0; id < 12; id++)
      received += Number(
        existsSync(join(dir, receipts, 'tick-' + replay.tick + '-seat-' + id + '.json')),
      )
  const state = replay.complete
    ? 'complete'
    : active.has(dir)
      ? 'playing'
      : !existsSync(join(dir,'checkpoint.gz')) || replay.tick === 0
        ? 'queued'
        : 'paused'
  const status = { ...replay, state, phase: halftime ? 'halftime' : 'play', received, needed: 12 }
  const text = JSON.stringify(status) + '\n'
  if (lastStatus.get(dir) !== text) {
    binary(join(league, base + basename(dir) + '-status.json'), text)
    lastStatus.set(dir, text)
  }
  return replay.complete && !replay.archivePending
}
function publish(dir, active) {
  const name = basename(dir)
  const path = join(dir, 'checkpoint.gz')
  if (archived.has(dir)) return true
  const stamp = join(league, 'evidence/rematch', name + '-verified.json')
  if (existsSync(stamp)) {
    const verified = JSON.parse(readFileSync(stamp))
    const file = 'evidence/matches/' + name + '.json.gz'
    const catalog = JSON.parse(readFileSync(join(league,'library.json')))
    const item = catalog.matches.find(entry => entry.file === file)
    assert.ok(item?.journal && item.huddleJournal)
    assert.equal(hash(readFileSync(join(league,file))),verified.tapeDigest)
    const tick = verified.physical.tick
    binary(join(league,base + name + '-status.json'), JSON.stringify({
      tick, complete:true, file, journal:item.journal, huddleJournal:item.huddleJournal,
      revision:tick / 20 + 2,
    }) + '\n')
    archived.add(dir)
    return true
  }
  if (!existsSync(path)) {
    const halfPath = join(dirname(dir),'rematch-base','halftime.gz')
    const waitingForRestart = name === 'rematch-forget' || name.startsWith('rematch-sub-')
    const tick = waitingForRestart && existsSync(halfPath) ? load(halfPath).tick : 0
    return updateStatus(
      dir,
      active,
      { tick, revision: 0, file: null, journal: null, complete: false },
      null,
    )
  }
  const finalPath = join(dir, 'match.json.gz')
  const signature =
    statSync(path).mtimeMs + ':' + (existsSync(finalPath) ? statSync(finalPath).mtimeMs : '-')
  const known = seen.get(dir)
  if (known?.signature === signature)
    return updateStatus(dir, active, known.replay, known.halfTicks)
  const checkpoint = load(path)
  const last = checkpoint.state.turn
  const startedAtHalf = !existsSync(join(dir,'state-0.gz')) && !!checkpoint.halftime
  const firstTurn = startedAtHalf ? checkpoint.halftime.tick / 40 : 0
  if (last === firstTurn)
    return updateStatus(dir,active,{tick:checkpoint.state.tick,revision:0,file:null,journal:null,complete:false},null)
  const firstStatePath = join(dir, 'state-' + firstTurn + '.gz')
  // Closed decisions are immutable. Carry their verified output forward when appending a turn.
  const prior = known && known.origin === checkpoint.origin && firstTurn + known.turns.length <= last ? known : null
  const initial = prior?.initial ?? snapshot(load(firstStatePath).state)
  const firstNew = firstTurn + (prior?.turns.length ?? 0)
  const appended = Array.from({ length: last - firstNew }, (_, i) =>
    load(join(dir, 'turn-' + (firstNew + i) + '.gz')),
  )
  const turns = prior ? prior.turns.concat(appended) : appended
  const final = existsSync(finalPath) ? load(finalPath) : null
  const complete = Boolean(final?.complete && final.final.tick === checkpoint.state.tick)
  const match = complete
    ? final
    : {
        version: 1,
        source: checkpoint.source,
        transport: checkpoint.transport,
        seed: checkpoint.state.seed,
        settings: checkpoint.settings,
        ruleset: checkpoint.ruleset,
        origin: checkpoint.origin,
        startTick: initial.tick,
        initial,
        turns,
        final: snapshot(checkpoint.state),
        complete: false,
        ...(checkpoint.halftime ? { halftime: checkpoint.halftime } : {}),
      }
  const rows = [...(prior?.rows ?? [])]
  for (const turn of appended)
    for (const observation of turn.observations) {
      const receipt = JSON.parse(
        readFileSync(
          join(dir, 'receipts', 'tick-' + turn.tick + '-seat-' + observation.id + '.json'),
        ),
      )
      assert.deepEqual(receipt.action, turn.actions[observation.id])
      assert.deepEqual(receipt.observation, observation)
      const png = readFileSync(join(dir, receipt.image.path))
      assert.equal(hash(png), receipt.image.sha256)
      rows.push(
        JSON.stringify({
          tick: turn.tick,
          id: observation.id,
          model: receipt.model,
          ok: true,
          prompt: receipt.prompt,
          ...promptReceipt(dir, receipt),
          priorMemory: receipt.priorMemory,
          response: receipt.response,
          action: receipt.action,
          observation,
          image: { ...receipt.image, pngBase64: png.toString('base64') },
        }),
      )
    }
  const file = base + name + '.json.gz',
    journal = base + name + '-journal.jsonl.gz'
  binary(join(league, journal), gzipSync(rows.join('\n'), { level: 3 }))
  binary(join(league, file), bundle(match))
  let huddle = prior?.replay.huddleJournal
  if (match.halftime && !huddle) {
    const source = startedAtHalf ? join(dirname(dir),'rematch-base') : dir
    const bytes = huddleJournal(source, match.halftime)
    if (bytes) {
      huddle = base + name + '-huddle.jsonl.gz'
      binary(join(league, huddle), bytes)
    }
  }
  const status = {
    tick: match.final.tick,
    complete,
    ...(complete ? { archivePending: true } : {}),
    file,
    journal,
    ...(huddle ? { huddleJournal: huddle } : {}),
    revision: last * 2 + Number(complete),
  }
  seen.set(dir, {
    signature,
    replay: status,
    halfTicks: checkpoint.state.config.halfTicks,
    origin: checkpoint.origin,
    initial,
    turns,
    rows,
  })
  console.log(JSON.stringify({ name, ...status }))
  return updateStatus(dir, active, status, checkpoint.state.config.halfTicks)
}
do {
  const active = activeOutputs()
  const finished = dirs.map((dir) => publish(dir, active))
  if (args.includes('--once') || finished.every(Boolean)) break
  await setTimeout(3500)
} while (true)
