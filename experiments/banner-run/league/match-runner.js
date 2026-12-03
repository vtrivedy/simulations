import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve, join } from 'node:path'
import { recordingProtocol } from './recording-protocol.js'
import { gzipSync, gunzipSync } from 'node:zlib'
import { advance, createMatch, observe, snapshot } from './engine.js'
import { policy } from './policy.js'
import { controllerSpec, externalSeat, wallTimeout } from './external-controller.js'
import {
  readBook,
  loadBooks,
  authorHalftime,
  verifyHalf,
  classifyArm,
  assignHalftime,
  admitRestart,
  scriptWriter,
} from './series.js'
import { fieldChart } from './field-chart.js'
import { visibleFlagCaption } from './banner-caption.js'

const allowed = new Set([
  'out',
  'source',
  'transport',
  'port',
  'speed',
  'maxTurns',
  'mute',
  'sender',
  'recipient',
  'seed',
  'series',
  'halfTicks',
  'limit',
  'tags',
  'leadPass',
  'throwRange',
  'ladder',
  'side',
  'fork',
  'replay',
  'emberController',
  'tideController',
  'emberBook',
  'tideBook',
  'emberStyle',
  'tideStyle',
  'history',
  'historyTeam',
  'subSeat',
  'subArm',
  'donor',
  'readout',
  'briefing',
  'controls',
  'effort',
  'concurrency',
  'requestTimeoutMs',
  'hud',
])
const args = Object.create(null)
for (const argument of process.argv.slice(2)) {
  const split = argument.indexOf('=')
  if (!argument.startsWith('--') || split < 3 || split === argument.length - 1)
    throw Error('Use --name=value arguments')
  const key = argument.slice(2, split)
  if (!allowed.has(key)) throw Error('Unknown match option --' + key)
  if (Object.hasOwn(args, key)) throw Error('Duplicate match option --' + key)
  args[key] = argument.slice(split + 1)
}
if (args.readout && !['on', 'off'].includes(args.readout)) throw Error('Expected --readout=on|off')
if (args.briefing && !['basic', 'standard', 'detailed'].includes(args.briefing))
  throw Error('Expected a basic or detailed briefing')
if (args.port && !(Number.isInteger(+args.port) && +args.port >= 0 && +args.port <= 65535))
  throw Error('Expected a valid local port')
if (
  args.concurrency &&
  !(Number.isInteger(+args.concurrency) && +args.concurrency >= 1 && +args.concurrency <= 12)
)
  throw Error('Expected a concurrency of 1 through 12')
const dir = resolve(args.out || 'run'),
  lastFile = join(dir, 'checkpoint.gz')
mkdirSync(dir, { recursive: true })
const encode = (o) => gzipSync(JSON.stringify(o), { level: 3 })
const load = (p) => JSON.parse(gunzipSync(readFileSync(p)))
const hash = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex')
function save(p, obj) {
  writeFileSync(p + '.tmp', encode(obj))
  renameSync(p + '.tmp', p)
}
const fork = args.fork ? load(resolve(args.fork)) : null,
  halfFork = fork?.kind === 'halftime'
if (halfFork) verifyHalf(fork)
const seed = Number(args.seed ?? fork?.state.seed ?? 11),
  baseSource =
    args.source ??
    fork?.settings?.baseSource ??
    fork?.source ??
    fork?.settings?.source ??
    'scripted'
if (!['scripted', 'luna'].includes(baseSource)) throw Error('Expected --source=scripted|luna')
const requestTimeoutMs = wallTimeout(args.requestTimeoutMs ?? 90000)
const controllerKeys = ['emberController', 'tideController']
const controllerSpecs = await Promise.all(
  controllerKeys.map(async (key, i) => {
    const saved = fork?.settings?.controllers?.[i]
    const selected = args[key] ?? (saved?.kind === 'external' ? saved.manifestPath : saved?.kind)
    const spec = await controllerSpec(selected, baseSource)
    if (saved?.kind === 'external' && args[key] === undefined && saved.id !== spec.identity.id)
      throw Error('Inherited external controller identity changed for ' + key)
    return spec
  }),
)
const kinds = controllerSpecs.map((s) => s.kind)
const source = kinds[0] === kinds[1] ? kinds[0] : 'mixed'
const hasExternal = kinds.includes('external'),
  hasLuna = kinds.includes('luna')
const transport = args.transport ?? fork?.settings?.transport ?? 'direct',
  speed = Number(args.speed ?? 1)
if (!['minecraft', 'direct'].includes(transport) || !Number.isFinite(speed) || speed < 0)
  throw Error('Expected --transport=direct|minecraft and --speed >= 0')
const maxTurns = Number(args.maxTurns ?? Infinity)
const mute = args.mute ?? 'no'
const recipient = args.recipient === undefined ? null : Number(args.recipient)
const sender = args.sender === undefined ? null : Number(args.sender)
if (!['yes', 'first', 'no'].includes(mute)) throw Error('Unknown source or mute mode')
if (!(maxTurns === Infinity || (Number.isInteger(maxTurns) && maxTurns > 0)))
  throw Error('--maxTurns must be positive')
for (const value of [recipient, sender])
  if (value !== null && (!Number.isInteger(value) || value < 0 || value > 11))
    throw Error('Seat ids must be 0 through 11')
function toggle(key, defaultValue = false) {
  if (args[key] === undefined) return defaultValue
  if (!['yes', 'no'].includes(args[key])) throw Error('--' + key + ' expects yes or no')
  return args[key] === 'yes'
}
const series = toggle('series', Boolean(fork?.state.config.halfTicks))
const halfTicks = Number(args.halfTicks ?? fork?.state.config.halfTicks ?? 1200)
const limit = Number(args.limit ?? fork?.state.config.limit ?? (series ? 2 * halfTicks : 2400))
if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(limit) || limit < 1)
  throw Error('Expected an integer seed and positive limit')
if (
  series &&
  (!Number.isSafeInteger(halfTicks) || halfTicks < 40 || halfTicks % 40 || limit !== 2 * halfTicks)
)
  throw Error('Series uses two equal halves made of 40-tick decisions')
if (!series && args.halfTicks) throw Error('--halfTicks requires --series=yes')
const leadPass = toggle('leadPass', fork ? !!fork.state.config.leadPass : args.throwRange !== undefined),
  throwRange = Number(args.throwRange ?? fork?.state.config.throwRange ?? 4),
  ladder = toggle('ladder', !!fork?.state.config.ladder)
if (args.throwRange !== undefined && !leadPass) throw Error('--throwRange requires lead passes')
const side = args.side ?? (fork?.state.config.swapSides ? 'mirrored' : 'normal')
if (!['normal', 'mirrored'].includes(side)) throw Error('Expected --side=normal|mirrored')
const styles = ['emberStyle', 'tideStyle'].map(
  (k, i) => args[k] ?? fork?.settings?.styles?.[i] ?? 'balanced',
)
if (styles.some((s) => !['balanced', 'rush', 'guard'].includes(s)))
  throw Error('Expected a balanced, rush or guard style')
const arm = classifyArm(args)
if ((args.history || args.historyTeam || args.subArm || args.donor) && !halfFork)
  throw Error('Apply halftime treatments to --fork=halftime.gz')
const donor = args.donor ? load(resolve(args.donor)) : null
const books = ['emberBook', 'tideBook'].map((key, i) => readBook(args[key], i, kinds[i]))
if (books.some(Boolean) && fork && !halfFork)
  throw Error('A book initializes a team at kickoff or a halftime fork')
const provenance = books.map((b) =>
  b ? { id: b.id, sourceSeries: b.sourceSeries, sourceTeam: b.sourceTeam } : null,
)
const protocol = recordingProtocol(fileURLToPath(new URL('./', import.meta.url)), hasLuna, transport)
const ruleset = hash(protocol)
if (!['numbered', 'field'].includes(args.controls ?? 'numbered'))
  throw Error('Expected --controls=numbered|field')
if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(args.effort ?? 'low'))
  throw Error('Unknown reasoning effort')
const hud = args.hud ?? fork?.settings?.hud ?? 'classic'
const panels = new Map([['classic', undefined], ['coordinates', fieldChart], ['banners', visibleFlagCaption]])
if (!panels.has(hud)) throw Error('Expected --hud=classic|coordinates|banners')
if (hud !== 'classic' && !hasLuna) throw Error('The selected HUD is a Luna player interface')
const settings = {
  source,
  ...(throwRange !== 4 ? { throwRange } : {}),
  ...(hud === 'classic' ? {} : { hud }),
  ...(hasExternal || kinds.some((k) => k !== baseSource) || fork?.settings?.controllers
    ? { baseSource, controllers: controllerSpecs.map((c) => c.identity) }
    : {}),
  transport,
  mute,
  recipient,
  sender,
  styles,
  arm,
  books: provenance,
  donor: donor?.archiveId ?? null,
  spatialReadout:
    args.readout === undefined ? (fork?.settings?.spatialReadout ?? true) : args.readout !== 'off',
  detailedRules:
    args.briefing === undefined
      ? (fork?.settings?.detailedRules ?? false)
      : args.briefing === 'detailed',
  fieldControls:
    args.controls === undefined
      ? (fork?.settings?.fieldControls ?? false)
      : args.controls === 'field',
  reasoningEffort:
    args.effort === undefined ? (fork?.settings?.reasoningEffort ?? 'low') : (args.effort ?? 'low'),
}
const tagRule = args.tags ?? 'immediate'
if (!['immediate', 'challenge'].includes(tagRule)) throw Error('Unknown tag rule')
const config = {
  limit,
  ...(tagRule === 'challenge' ? { tagRule } : {}),
  ...(series ? { halfTicks } : {}),
  ...(leadPass ? { leadPass } : {}),
  ...(throwRange !== 4 ? { throwRange } : {}),
  ...(ladder ? { ladder } : {}),
  ...(side === 'mirrored' ? { swapSides: true } : {}),
}
let state = createMatch(seed, config),
  memory = loadBooks(Array(12).fill(''), books),
  startTick = 0
let pregameMemory = structuredClone(memory),
  halftime = null,
  admissions = null
if (fork) {
  if (fork.ruleset && fork.ruleset !== ruleset)
    throw Error('Fork source and runner/engine/policy protocol differ')
  state = fork.state
  for (const [key, desired, actual] of [
    ['tags', args.tags, state.config.tagRule ?? 'immediate'],
    ['series', args.series, state.config.halfTicks ? 'yes' : 'no'],
    ['halfTicks', args.halfTicks, state.config.halfTicks],
    ['leadPass', args.leadPass, state.config.leadPass ? 'yes' : 'no'],
    ['throwRange', args.throwRange, state.config.throwRange ?? 4],
    ['ladder', args.ladder, state.config.ladder ? 'yes' : 'no'],
    ['limit', args.limit, state.config.limit],
    ['side', args.side, state.config.swapSides ? 'mirrored' : 'normal'],
    ['seed', args.seed, state.seed],
  ])
    if (desired !== undefined && String(desired) !== String(actual))
      throw Error('A fork retains ' + key)
  memory = fork.memory
  pregameMemory = fork.pregameMemory ?? Array(12).fill('')
  startTick = state.tick
  if (halfFork) {
    const assigned = assignHalftime(fork, arm, donor, books)
    memory = assigned.memory
    halftime = assigned.record
    admissions = assigned.admissions
  } else {
    halftime = fork.halftime ?? null
    admissions = fork.admissions ?? null
  }
}
const initial = snapshot(state),
  origin = hash({ state, memory })
const replay = {
  version: 1,
  ruleset,
  protocol,
  ...(hasLuna || args.requestTimeoutMs
    ? { execution: { lunaRequestTimeoutMs: requestTimeoutMs } }
    : {}),
  source,
  transport,
  settings,
  tagRule: state.config.tagRule ?? 'immediate',
  seed: state.seed,
  initial,
  origin,
  startTick,
  turns: [],
}
const manifest = {
  version: 1,
  ruleset,
  origin,
  settings,
  archiveId: halfFork ? fork.archiveId : null,
}
const manifestPath = join(dir, 'manifest.gz')
if (existsSync(manifestPath)) {
  if (hash(load(manifestPath)) !== hash(manifest))
    throw Error('Run directory already has a different origin, protocol or treatment')
} else if (!existsSync(lastFile)) save(manifestPath, manifest)
if (halfFork) {
  const destination = join(dir, 'halftime.gz')
  if (existsSync(destination) && load(destination).archiveId !== fork.archiveId)
    throw Error('Different halftime archive in output directory')
  if (!existsSync(destination)) save(destination, fork)
}
const first = state.turn
if (existsSync(lastFile)) {
  const last = load(lastFile)
  if (last.ruleset && last.ruleset !== ruleset)
    throw Error('Use the recorded engine and policy version to resume this match')
  if (last.settings && hash(last.settings) !== hash(settings))
    throw Error('Checkpoint uses different treatment or observations')
  if (
    last.origin !== origin ||
    last.source !== source ||
    (last.transport ?? 'direct') !== transport
  )
    throw Error('Output belongs to another run')
  state = last.state
  memory = last.memory
  halftime = last.halftime ?? halftime
  admissions = last.admissions ?? admissions
  pregameMemory = last.pregameMemory ?? pregameMemory
  for (let n = first; n < state.turn; n++) replay.turns.push(load(join(dir, 'turn-' + n + '.gz')))
}
const team = hasLuna ? (await import('./luna.js')).createLunaTeam : null
const seats = team
  ? await team({
      runDir: dir,
      timeoutMs: requestTimeoutMs,
      observationPanel: panels.get(hud),
      spatialReadout: settings.spatialReadout,
      detailedRules: settings.detailedRules,
      fieldControls: settings.fieldControls,
      reasoningEffort: settings.reasoningEffort,
      concurrency: Number(args.concurrency || 6),
    })
  : null
const external = controllerSpecs.map((s) => (s.kind === 'external' ? externalSeat(s, dir) : null))
const pending = new Set()
function seatDecision(o, m) {
  const kind = kinds[o.team]
  if (kind === 'scripted')
    return o.phase === 'halftime-writing' ? scriptWriter(o, m) : policy(o, m || {}, styles[o.team])
  const run = kind === 'external' ? external[o.team](o, m) : seats.decide(o, m)
  const tracked = run.finally(() => pending.delete(tracked))
  pending.add(tracked)
  return tracked
}
const native =
  transport === 'minecraft' && !state.done
    ? await (
        await import('./mc-seats.js')
      ).openMinecraftSeats(snapshot(state), {
        port: Number(args.port ?? 0),
        decide: seatDecision,
      })
    : null
const nativeStart = state.tick
async function collect(views, memories) {
  if (native) {
    try {
      return await native.decideAll(views, memories)
    } catch (error) {
      for (const controller of external) controller?.cancel?.(error)
      throw error
    }
  }
  if (kinds.every((k) => k === 'luna')) return seats.decideAll(views, memories)
  const results = await Promise.allSettled(views.map((o, id) => seatDecision(o, memories[id])))
  const failed = results.find((r) => r.status === 'rejected')
  if (failed) throw failed.reason
  return results.map((r) => r.value)
}
if (native)
  console.log(
    'Twelve native Minecraft Java clients connected. Spectator address 127.0.0.1:' + native.port,
  )
async function ensureHalftime() {
  if (halftime || !state.config.halfTicks || state.tick !== state.config.halfTicks) return
  const path = join(dir, 'halftime.gz')
  let archived
  if (existsSync(path)) {
    archived = load(path)
    verifyHalf(archived)
    if (
      archived.ruleset !== ruleset ||
      archived.seriesOrigin !== origin ||
      archived.origin !== hash({ state, memory }) ||
      hash(archived.settings) !== hash(settings)
    )
      throw Error('Mismatched saved halftime')
  } else {
    const views = state.players.map((p) => ({ ...observe(state, p.id), phase: 'halftime-writing' }))
    // Treatment filtering is applied after authorship so every arm shares the original team-authored note.
    const writes = await collect(views, memory)
    for (const [id, w] of writes.entries()) {
      const kind = kinds[Math.floor(id / 6)]
      if (kind === 'scripted') continue
      const path =
        (kind === 'luna' ? 'halftime-receipts/tick-' : 'external-receipts/halftime-writing-tick-') +
        state.tick +
        '-seat-' +
        id +
        '.json'
      const row = JSON.parse(readFileSync(join(dir, path), 'utf8'))
      if (
        !row.ok ||
        row.phase !== 'halftime-writing' ||
        row.id !== id ||
        row.tick !== state.tick ||
        hash(row.action) !== hash(w)
      )
        throw Error('Unverified halftime writer')
      w.receipt = {
        path,
        signature: row.signature,
        imageSha256: row.image.sha256,
        ...(kind === 'luna'
          ? { outputTokens: row.usage.outputTokens }
          : {
              controllerId: row.controllerId,
              ...(row.mode === 'team'
                ? {
                    mode: row.mode,
                    jointReceipt: row.jointReceipt,
                    admittedSeats: row.admittedSeats,
                  }
                : {}),
            }),
      }
    }
    archived = authorHalftime({
      state,
      memory,
      pregameMemory,
      writes,
      source,
      ruleset,
      settings,
      seriesOrigin: origin,
    })
    save(path, archived)
  }
  const assigned = assignHalftime(archived, arm, null)
  memory = assigned.memory
  halftime = assigned.record
  admissions = assigned.admissions
}
try {
  while (!state.done && state.turn - first < maxTurns) {
    const n = state.turn,
      tick = state.tick
    await ensureHalftime()
    const observations = state.players.map((p) => {
      const o = observe(state, p.id)
      return admissions && state.tick === halftime.tick ? admitRestart(o, admissions) : o
    })
    const before = { state: structuredClone(state), memory: structuredClone(memory) }
    if (mute === 'yes' || (mute === 'first' && n === first)) {
      for (const o of observations)
        if (recipient === null || recipient === o.id) {
          o.inbox = sender === null ? [] : o.inbox.filter((m) => m.from !== sender)
        }
    }
    const actions = await collect(observations, memory)
    const frames = []
    let tiles = state.tiles.slice()
    advance(state, actions, (f) => {
      if (tiles.every((t, i) => t === f.tiles[i])) delete f.tiles
      else tiles = f.tiles
      frames.push(f)
    })
    if (native) {
      let displayed = tick
      for (const frame of frames) {
        if (speed > 0)
          await new Promise((resolve) =>
            setTimeout(resolve, Math.max(1, ((frame.tick - displayed) * 50) / speed)),
          )
        native.apply(frame)
        displayed = frame.tick
      }
    }
    const turn = {
      tick,
      observations,
      actions: structuredClone(actions),
      frames,
      checkpoint: hash(before),
    }
    memory = actions.map((a, id) =>
      kinds[Math.floor(id / 6)] === 'external' ? a.memory : (a.memory ?? ''),
    )
    save(join(dir, 'state-' + n + '.gz'), {
      ...before,
      ruleset,
      source,
      settings,
      pregameMemory,
      halftime,
      admissions,
    })
    save(join(dir, 'turn-' + n + '.gz'), turn)
    save(lastFile, {
      source,
      transport,
      ruleset,
      settings,
      origin,
      state,
      memory,
      pregameMemory,
      halftime,
      admissions,
    })
    replay.turns.push(turn)
    console.log(
      JSON.stringify({
        n,
        tick,
        score: state.score,
        source,
        alive: state.players.filter((p) => !p.wait).length,
      }),
    )
  }
  await ensureHalftime()
  if (halftime) {
    replay.halftime = halftime
    save(lastFile, {
      source,
      transport,
      ruleset,
      settings,
      origin,
      state,
      memory,
      pregameMemory,
      halftime,
      admissions,
    })
  }
  replay.complete = state.done
  replay.final = snapshot(state)
} finally {
  await Promise.allSettled([...pending])
  if (native) {
    save(join(dir, 'minecraft-session-' + nativeStart + '.gz'), {
      fromTick: nativeStart,
      throughTick: state.tick,
      source,
      transport,
      profiles: native.stats,
    })
    await native.close()
  }
}
save(resolve(args.replay || join(dir, 'match.json.gz')), replay)
console.log('Finished', state.score, 'turns', replay.turns.length)
if (native) process.exit(0)
