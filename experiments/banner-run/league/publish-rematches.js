// Publish completed, verified fixtures and their matched forks as they become available.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { setTimeout } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import { radioPlays } from './radio-plays.js'
import { indexReplay } from './replay-data.js'
import { nextRaidMoments } from './next-raid.js'

const [runsArg, runtimeArg, mode] = process.argv.slice(2)
if (!runtimeArg)
  throw Error('Usage: node publish-rematches.js runs-dir frozen-league-dir [--watch]')
const runs = resolve(runsArg),
  runtime = resolve(runtimeArg),
  here = fileURLToPath(new URL('.', import.meta.url)),
  evidence = join(here, 'evidence/rematch')
const titles = {
  base: 'Retained field · two halves',
  lead: 'Lead passes · two halves',
  ladder: 'Folding ladder · two halves',
  forget: 'Ember restarts without first-half history',
  'sub-returning': 'Halftime · returning Ember 3',
  'sub-own': 'Halftime · Ember 3 with its team note',
  'sub-none': 'Halftime · Ember 3 with no note',
  'sub-unrelated': 'Halftime · Ember 3 with another team’s note',
}
const load = (p) => JSON.parse(gunzipSync(readFileSync(p)))
const write = (path, data) => {
  const tmp = path + '.' + process.pid + '.tmp'
  writeFileSync(tmp, data)
  renameSync(tmp, path)
}
const hash = (b) => createHash('sha256').update(b).digest('hex')
function command(file, args) {
  const result = spawnSync(process.execPath, [join(here, file), ...args], {
    encoding: 'utf8',
    maxBuffer: 8 << 20,
  })
  if (result.status !== 0) throw Error(result.stderr || result.error?.message || file + ' failed')
  return result.stdout
}
function curate(replay, possessions) {
  const times = new Map()
  function add(tick, seat, label) {
    const key = tick + ':' + seat
    if (!times.has(key)) times.set(key, { tick, seat, label })
  }
  const tape = indexReplay(replay),
    events = tape.events
  if (replay.halftime)
    add(replay.halftime.tick, replay.halftime.subSeat ?? 0, 'Half two begins at the opposite ends')
  for (const e of events) {
    const player = (e.team === 1 ? 'Tide ' : 'Ember ') + e.actor
    if (e.type === 'capture')
      add(e.frameTick, e.actor, player + ' scores at ' + (e.tick / 20).toFixed(2) + ' s')
    if (e.type === 'catch')
      add(e.frameTick, e.actor, player + ' catches at (' + e.x + ',' + e.z + ')')
    if (e.type === 'intercept') add(e.frameTick, e.actor, player + ' intercepts the throw')
    if (e.type === 'ladder_deploy')
      add(
        e.frameTick,
        e.actor,
        player + ' sets up the ' + (e.mode === 'bridge' ? 'crossing' : 'climb'),
      )
  }
  for (const p of radioPlays(replay)
    .filter((p) => p.kind !== 'go')
    .slice(0, 4))
    add(p.tick, p.seat, p.label)
  for (const p of nextRaidMoments(possessions.nextRaids)) add(p.tick, p.seat, p.label)
  for (const play of possessions.afterScores) {
    const wholeTeam = play.decisions.findLast(turn => turn.speakers.length === 6)
    if (wholeTeam)
      add(wholeTeam.tick, play.scorer, 'All six still say “carrier ' + play.scorer + '” after the score')
  }
  return [...times.values()].sort((a, b) => a.tick - b.tick)
}
function fixture(key) {
  const slug = 'rematch-' + key,
    dir = join(runs, slug),
    path = join(dir, 'match.json.gz'),
    stamp = join(evidence, slug + '-verified.json')
  if (!existsSync(path)) return false
  const bytes = readFileSync(path),
    tapeDigest = hash(bytes)
  if (existsSync(stamp) && JSON.parse(readFileSync(stamp)).tapeDigest === tapeDigest) return true
  const replay = JSON.parse(gunzipSync(bytes))
  if (!replay.complete) return false
  if (replay.source !== 'luna' || replay.final.tick !== 2400 || replay.transport !== 'minecraft')
    throw Error('Expected a full native Luna fixture')
  const physical = JSON.parse(command('verify-fixture.js', [dir, '--runtime=' + runtime]))
  const auditArgs = [dir, '--runtime=' + runtime]
  if (replay.startTick > 0) auditArgs.push('--origin=' + join(runs, 'rematch-base'))
  if (['sub-own', 'sub-unrelated'].includes(key))
    auditArgs.push('--donor=' + join(runs, 'rematch-ladder/halftime.gz'))
  const inference = JSON.parse(command('audit-luna.js', auditArgs))
  command('bundle-replay.js', [dir, slug, ...(replay.startTick > 0 ? [join(runs, 'rematch-base')] : [])])
  const review = join(evidence, slug + '-possessions.json')
  command('possession-lines.js', [path, review])
  command('inherited-crossings.js', [dir, runtime, join(evidence, slug + '-inherited-crossings.json')])
  if (key === 'lead')
    command('throw-review.js', [dir, join(evidence, slug + '-throws.json'), runtime])
  if (key === 'base' || key === 'lead' || key === 'ladder') {
    for (const team of [0, 1])
      command('archive-team.js', [
        path,
        String(team),
        join(evidence, slug + '-team-' + team + '.json'),
      ])
  }
  if (!['lead', 'ladder'].includes(key)) command('restart-results.js', [runs, join(evidence, 'luna-restarts.json')])
  const catalogPath = join(here, 'library.json'),
    catalog = JSON.parse(readFileSync(catalogPath))
  const file = 'evidence/matches/' + slug + '.json.gz',
    item = catalog.matches.find((i) => i.file === file)
  item.label = 'GPT-6-Luna · ' + titles[key]
  if (!item.huddleJournal) throw Error('Missing verified halftime writer inputs for ' + slug)
  item.moments = curate(replay, JSON.parse(readFileSync(review)))
  if (key === 'forget' || key === 'sub-unrelated') {
    const other = key === 'forget' ? 'rematch-base' : 'rematch-sub-own'
    const source = catalog.matches.find((i) => i.file === 'evidence/matches/' + other + '.json.gz')
    if (!source) throw Error('Missing matched original')
    const base = load(join(runs, other, 'match.json.gz'))
    if (
      base.halftime.origin !== replay.halftime.origin ||
      base.halftime.fieldDigest !== replay.halftime.fieldDigest
    )
      throw Error('Unmatched halftime state')
    source.fork = file
    source.forkTick = replay.halftime.tick
    source.treatment =
      key === 'forget'
        ? 'Same field · Ember starts the half without its earlier experience'
        : 'Same field and newcomer · matched-length unrelated field note'
  }
  if (key === 'base') catalog.matches.sort((a, b) => Number(b === item) - Number(a === item))
  write(catalogPath, JSON.stringify(catalog, null, 2) + '\n')
  if (['base', 'lead', 'ladder'].includes(key)) {
    const status = {
      tick: replay.final.tick,
      complete: true,
      file,
      journal: item.journal,
      huddleJournal: item.huddleJournal,
      revision: replay.turns.length * 2 + 2,
    }
    mkdirSync(join(evidence, 'live'), { recursive: true })
    write(join(evidence, 'live', slug + '-status.json'), JSON.stringify(status) + '\n')
  }
  write(stamp, JSON.stringify({ tapeDigest, physical, inference }, null, 2) + '\n')
  console.log(slug, replay.final.score, 'verified and published')
  return true
}
const errors = new Map()
do {
  const results = Object.keys(titles).map(key => {
    try {
      const complete = fixture(key)
      if (complete) errors.delete(key)
      return complete
    } catch (error) {
      if (mode !== '--watch') throw error
      if (errors.get(key) !== error.message) console.error('Could not publish', key, error.message)
      errors.set(key, error.message)
      return false
    }
  })
  if (mode !== '--watch' || results.every(Boolean)) break
  await setTimeout(15000)
} while (true)
