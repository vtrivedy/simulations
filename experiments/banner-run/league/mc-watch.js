import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { parseArgs } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { createMatch, snapshot } from './engine.js'
import { run } from './rollout.js'
import { openMinecraftWorld, VERSION } from './mc-world.js'

const { values } = parseArgs({
  options: {
    replay: { type: 'string' },
    follow: { type: 'string' },
    seed: { type: 'string', default: '11' },
    port: { type: 'string', default: '25575' },
    speed: { type: 'string', default: '1' },
    paused: { type: 'boolean' },
    help: { type: 'boolean' },
  },
})
if (values.help) {
  console.log(
    'node mc-watch.js [--replay FILE | --follow RUN_DIRECTORY | --seed N] [--port 25575] [--speed 1] [--paused]',
  )
  process.exit(0)
}
const speed = Number(values.speed),
  port = Number(values.port),
  seed = Number(values.seed)
if (
  !Number.isFinite(speed) ||
  speed <= 0 ||
  !Number.isInteger(port) ||
  port < 0 ||
  port > 65535 ||
  !Number.isInteger(seed) ||
  (values.replay && values.follow)
)
  throw Error('Invalid replay, seed, speed, or port arguments. Use --help.')
function read(path) {
  const raw = readFileSync(path)
  return JSON.parse(raw[0] === 31 && raw[1] === 139 ? gunzipSync(raw) : raw)
}
const follow = values.follow && resolve(values.follow)
let replay,
  nextTurn = 0
if (follow) {
  const starts = existsSync(follow)
    ? readdirSync(follow)
        .map((f) => /^state-(\d+)\.gz$/.exec(f))
        .filter(Boolean)
        .map((m) => Number(m[1]))
    : []
  nextTurn = starts.length ? Math.min(...starts) : 0
  const initial = starts.length
    ? snapshot(read(join(follow, 'state-' + nextTurn + '.gz')).state)
    : snapshot(createMatch(seed))
  replay = { initial, source: 'live journal', turns: [] }
} else
  replay = values.replay
    ? read(resolve(values.replay))
    : run(seed, ['balanced', 'balanced'], {}, true).trace

const entries = [],
  listeners = new Map()
const names = ['Ember', 'Tide']
let cursor = 0,
  current = replay.initial,
  tiles = current.tiles,
  timer = null,
  playing = !values.paused,
  started = false,
  finished = false
function addTurn(turn) {
  const radios = [0, 6].map((id) => turn.observations?.[id]?.inbox ?? [])
  for (const [i, frame] of turn.frames.entries()) {
    tiles = frame.tiles ?? tiles
    entries.push({ frame: { ...frame, tiles }, radios: i === 0 ? radios : null })
  }
}
for (const turn of replay.turns) addTurn(turn)
function refresh() {
  if (!follow) return
  while (existsSync(join(follow, 'turn-' + nextTurn + '.gz'))) {
    addTurn(read(join(follow, 'turn-' + nextTurn + '.gz')))
    nextTurn++
  }
  finished = existsSync(join(follow, 'match.json.gz'))
}
const finishedReplay = () => !follow || finished
function step() {
  if (cursor >= entries.length) return false
  const { frame, radios } = entries[cursor++]
  if (radios)
    for (const [p, team] of listeners)
      for (const msg of radios[team] ?? [])
        p.chat(
          '[' +
            names[team] +
            ' radio · delivered at ' +
            current.tick +
            '] ' +
            names[team] +
            ((msg.from % 6) + 1) +
            ': ' +
            msg.text,
        )
  current = frame
  host.apply(current)
  for (const e of frame.events.filter((e) =>
    ['capture', 'steal', 'handoff', 'tag', 'place', 'dig'].includes(e.type),
  ))
    host.broadcast('Tick ' + e.tick + ' · ' + names[e.team] + ((e.actor % 6) + 1) + ' ' + e.type)
  if (cursor === entries.length && finishedReplay())
    host.broadcast(
      'Final score: Ember ' +
        current.score[0] +
        ' · Tide ' +
        current.score[1] +
        '. /replay restart',
    )
  return true
}
function schedule() {
  clearTimeout(timer)
  if (!playing || !started) return
  refresh()
  const next = entries[cursor]
  if (!next) {
    if (!finishedReplay()) timer = setTimeout(schedule, 500)
    return
  }
  timer = setTimeout(
    () => {
      step()
      schedule()
    },
    Math.max(1, ((next.frame.tick - current.tick) * 50) / speed),
  )
}
const help = 'Commands: /replay play, pause, step, restart, radio ember, radio tide, radio off'
const host = await openMinecraftWorld(current, {
  port,
  onSpectator: (p) => {
    listeners.set(p, undefined)
    p._client.once('end', () => listeners.delete(p))
    p.chat('Capture the Banner · ' + replay.source + '. ' + help)
    if (!started) {
      started = true
      schedule()
    }
  },
  onControl: (str, p) => {
    const cmd = str.toLowerCase().trim()
    if (cmd.startsWith('radio ')) {
      const channel = cmd.slice(6),
        team = ['ember', 'tide'].indexOf(channel)
      if (team < 0 && channel !== 'off') {
        p.chat(help)
        return
      }
      listeners.set(p, team)
      p.chat('Radio: ' + channel)
      return
    }
    if (cmd === 'pause') playing = false
    else if (cmd === 'play') playing = true
    else if (cmd === 'restart') {
      cursor = 0
      current = replay.initial
      host.apply(current)
      playing = true
    } else if (cmd === 'step') {
      playing = false
      refresh()
      step()
    } else {
      p.chat(help)
      return
    }
    schedule()
  },
})
console.log(
  'Minecraft Java ' +
    VERSION +
    ' spectator at 127.0.0.1:' +
    host.port +
    ' (' +
    replay.source +
    '). Join to start. ' +
    help,
)
let stopping = false
async function close() {
  if (stopping) return
  stopping = true
  clearTimeout(timer)
  await host.close()
  process.exit(0)
}
process.once('SIGINT', close)
process.once('SIGTERM', close)
