import squid from 'flying-squid'
import { Vec3 } from 'vec3'
import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { SEATS, TEAMS, COLORS, PIECES, VERSION, FLOOR, startPosition } from './game.js'
import { connectRacer, housePolicy } from './sdk.js'
import { Match } from './match.js'

const here = dirname(fileURLToPath(import.meta.url))
const port = Number(process.env.MC_PORT ?? 25565)
const webPort = Number(process.env.WEB_PORT ?? 4187)
const guest = process.argv.includes('--guest')
const namedSeats = (process.argv.find((a) => a.startsWith('--seats='))?.slice(8) || '')
  .split(',')
  .filter(Boolean)
const reserved = new Set(
  namedSeats.map((name) => {
    const seat = SEATS.find((s) => s.name === name)
    if (!seat) throw Error('Unknown seat ' + name)
    return seat.id
  }),
)
if (guest) reserved.add(0)
const policyFactory = process.env.POLICY_MODULE
  ? (await import(pathToFileURL(resolve(process.env.POLICY_MODULE)))).createPolicy
  : undefined
if (process.env.POLICY_MODULE && typeof policyFactory !== 'function')
  throw Error('Policy module must export createPolicy(seat).')
const study = process.argv.includes('--study')
const deliberate = process.argv.includes('--deliberate')
if (deliberate && (!policyFactory || study))
  throw Error('Deliberate matches require a twelve-seat policy module and tournament mode.')
const automated = process.argv.includes('--auto')
const replayFile = resolve(
  process.env.REPLAY_PATH || resolve(here, '../../runs/block-party/latest.json'),
)
const host = '127.0.0.1'
const mc = squid.createMCServer({
  host,
  port,
  version: VERSION,
  'online-mode': false,
  'max-players': 12,
  maxPlayers: 12,
  debug: (...args) => {
    if (process.env.DEBUG_PARTY) console.debug(...args)
  },
  gameMode: 2,
  difficulty: 0,
  worldFolder: undefined,
  generation: { name: 'superflat', options: { seed: 2 } },
  'view-distance': 2,
  'max-entities': 48,
  plugins: {},
  kickTimeout: 30000,
  'everybody-op': false,
  logging: false,
  noConsoleOutput: true,
  motd: 'Block Party · Build & Race',
  'player-list-text': {
    header: { text: 'Block Party' },
    footer: { text: 'Four teams · one course' },
  },
})
await mc.waitForReady(10000)
await mc.pregenWorld(mc.overworld, 2)
const floorBlocks = {
  deck: 'smooth_stone',
  walk: 'prismarine_bricks',
  start: 'white_concrete',
  finish: 'black_concrete',
}
const bots = []
const offeredLayout = new Map()
let driver = null
let saving = false
let lastInput = 0
const modelReplay = JSON.parse(
  gunzipSync(await readFile(resolve(here, 'examples/model-match.json.gz'))),
)
let archive
try {
  archive = JSON.parse(gunzipSync(await readFile(resolve(here, 'examples/match.json.gz'))))
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
function writeBlock(x, y, z, name) {
  const pos = new Vec3(x, y, z)
  const block = mc.registry.blocksByName[name]
  mc.overworld.sync.setBlockStateId(pos, block.defaultState)
  for (const p of mc.players) p.sendBlock(pos, block.defaultState)
}
function paint(t) {
  const material = PIECES[t.kind]?.block || floorBlocks[t.kind]
  const check = t.kind === 'finish' && t.z % 2 === 0 ? 'white_concrete' : material
  writeBlock(t.x, FLOOR, t.z, check)
  writeBlock(t.x, FLOOR + 1, t.z, t.height ? material : 'air')
}
const match = new Match(
  {
    paint,
    erase(t) {
      writeBlock(t.x, FLOOR, t.z, 'air')
      writeBlock(t.x, FLOOR + 1, t.z, 'air')
    },
    announce(message) {
      for (const p of match.members) if (p) p.chat(message)
    },
    reset(id, p) {
      match.members[id]?.teleport(new Vec3(p.x, p.y, p.z))
    },
    tell(id, msg) {
      if (msg.phase === 'build' && msg.builder) offeredLayout.set(id, match.layoutVersion)
      const player = match.members[id]
      if (!player) return
      player._client.write('custom_payload', {
        channel: 'blockparty:match',
        data: Buffer.from(JSON.stringify(msg)),
      })
      if (reserved.has(id))
        player.chat(
          msg.builder
            ? 'Your build! /piece bridge 4 5 (or crossbar, island, ice, hurdle, crumble).'
            : msg.phase === 'race'
              ? 'GO! Run east to the checkerboard.'
              : msg.outcome || msg.phase,
        )
    },
    async done(report) {
      saving = true
      archive = report
      try {
        await mkdir(dirname(replayFile), { recursive: true })
        await writeFile(replayFile + '.tmp', JSON.stringify(report))
        await rename(replayFile + '.tmp', replayFile)
        console.log('Replay saved to ' + replayFile)
      } catch (e) {
        console.error(e)
        process.exitCode = 1
      }
      saving = false
      if (automated) setTimeout(() => process.exit(process.exitCode || 0), 100)
    },
  },
  {
    seed: Number(process.env.SEED || 2),
    rounds: 3,
    study,
    deliberate,
    buildMs: Number(process.env.BUILD_MS || (deliberate ? 600000 : automated ? 3000 : 20000)),
    settleMs: automated ? 450 : 1300,
  },
)
for (const t of match.course.values()) paint(t)
mc.getSpawnPoint = async () => new Vec3(1.5, FLOOR + 1, 5.5)
mc.on('error', (err) => console.error(err))
mc.on('newPlayer', (p) => {
  const username = p._client.username
  let id = SEATS.find((s) => s.name === username)?.id
  if (guest && (id === undefined || id === 0) && !match.members[0]) id = 0
  p._client.on('custom_payload', ({ channel, data }) => {
    if (channel !== 'blockparty:decision' || data.length > 2000 || match.members[id] !== p) return
    match.submitDecision(id, JSON.parse(data.toString()))
  })
  p.on('dug_cancel', (_, cancel) => cancel())
  p.on('attack_cancel', (_, cancel) => cancel())
  p.once('spawned', () => {
    if (id === undefined || match.members[id]) {
      p.kick('This seat is occupied.')
      return
    }
    match.members[id] = p
    const at = startPosition(id)
    p.teleport(new Vec3(at.x, at.y, at.z))
    p.chat(
      'Block Party · ' +
        SEATS[id].name +
        ' · race east to the checkerboard. Builders use /piece bridge 4 5.',
    )
    if (reserved.has(id)) console.log('Guest entered as ' + SEATS[id].name)
  })
  p._client.once('end', () => {
    if (match.members[id] === p) match.disconnected(id)
  })
})
mc.commands.add({
  base: 'piece',
  onlyPlayer: true,
  usage: '/piece bridge|crossbar|island|ice|hurdle|crumble X Z',
  action(raw, { player }) {
    const id = match.members.indexOf(player)
    const [kind, x, z] = raw.trim().split(/\s+/)
    try {
      match.build(id, kind, Number(x), Number(z))
    } catch (e) {
      player.chat(e.message)
      if (
        match.phase === 'build' &&
        id >= 0 &&
        id % 3 === (match.round - 1) % 3 &&
        !match.placed.has(id) &&
        offeredLayout.get(id) !== match.layoutVersion &&
        !(id === 0 && driver)
      ) {
        match.io.tell(id, {
          phase: 'build',
          builder: true,
          round: match.round,
          seed: match.seed,
          tiles: [...match.course.values()],
        })
      }
    }
  },
})
mc.commands.add({
  base: 'teammsg',
  onlyPlayer: true,
  action(text, { player }) {
    const id = match.members.indexOf(player)
    if (id < 0 || !text.trim()) return
    match.teamMessage(id, text.slice(0, 180))
    for (const seat of SEATS.filter((s) => s.team === SEATS[id].team)) {
      if (reserved.has(seat.id))
        match.members[seat.id]?.chat(SEATS[id].name + ': ' + text.slice(0, 180))
    }
  },
})
const timer = setInterval(() => {
  if (driver && bots[0] && Date.now() - lastInput > 400) bots[0].clearControlStates()
  match.tick(Date.now())
  for (const p of match.members) {
    if (p && p.position.y < FLOOR - 8) p.teleport(new Vec3(1.5, FLOOR + 1, 5.5))
  }
}, 100)
function state(radioTeam) {
  return {
    phase: match.phase,
    round: match.round,
    rounds: match.rounds,
    trial: match.trial,
    seed: match.seed,
    remaining: Math.max(0, match.deadline - Date.now()),
    scores: match.scores,
    events: match.events.slice(-4),
    placed: [...match.placed],
    results: match.result,
    teams: TEAMS,
    colors: COLORS,
    tiles: [...match.course.values()],
    broken: [...match.broken],
    pieces: PIECES,
    guest: reserved.has(0),
    driven: !!driver,
    players: SEATS.map((s, i) => ({
      ...s,
      connected: !!match.members[i],
      position: match.members[i]?.position,
    })),
    hasReplay: !!archive,
    ...(deliberate && !driver && reserved.size === 0 && TEAMS[radioTeam]
      ? {
          radio: {
            team: radioTeam,
            events: match.timeline.filter(
              (e) =>
                e.round === match.round &&
                (e.type === 'placement' || e.type === 'pass' || SEATS[e.id].team === radioTeam),
            ),
          },
        }
      : {}),
  }
}
function controls(keys) {
  const bot = bots[0]
  if (!bot) return
  bot.clearControlStates()
  if (match.phase !== 'race' || match.result[0]) return
  // Face east. W/Up move towards the goal, A/D across the track.
  bot.look(-Math.PI / 2, 0, true)
  for (const [k, cmd] of Object.entries({
    w: 'forward',
    s: 'back',
    a: 'left',
    d: 'right',
    jump: 'jump',
  }))
    if (keys[k] === true) bot.setControlState(cmd, true)
  bot.setControlState('sprint', keys.w === true)
  lastInput = Date.now()
}
const staticFiles = {
  '/': 'index.html',
  '/view.js': 'view.js',
  '/world.js': 'world.js',
  '/style.css': 'style.css',
  '/luna': '../examples/luna-replay.html',
}
const web = http.createServer(async (req, res) => {
  const reply = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(obj))
  }
  try {
    const url = new URL(req.url, 'http://localhost')
    const path = url.pathname
    if (req.method === 'GET' && Object.hasOwn(staticFiles, path)) {
      const type = staticFiles[path].endsWith('.html')
        ? 'text/html'
        : path.endsWith('.js')
          ? 'text/javascript'
          : 'text/css'
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
      res.end(await readFile(resolve(here, 'web', staticFiles[path])))
      return
    }
    if (req.method === 'GET' && path === '/api/state') {
      const team = url.searchParams.get('radio')
      return reply(200, {
        ...state(team === null ? undefined : Number(team)),
        you: !!driver && req.headers['x-driver'] === driver,
      })
    }
    if (req.method === 'GET' && path === '/api/model-replay') return reply(200, modelReplay)
    if (req.method === 'GET' && path === '/api/replay')
      return reply(archive ? 200 : 404, archive || { error: 'Finish a match to record a replay.' })
    if (req.method !== 'POST' || !['/api/start', '/api/build', '/api/keys'].includes(path))
      return reply(404, { error: 'Unknown action' })
    const origin = req.headers.origin
    if (origin && new URL(origin).host !== req.headers.host)
      return reply(403, { error: 'Local play only.' })
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (body.length > 1024) throw Error('Input too long')
    }
    const data = JSON.parse(body || '{}')
    if (path === '/api/start') {
      if (saving) throw Error('Saving replay.')
      if (!['play', 'watch'].includes(data.mode)) throw Error('Choose play or watch.')
      if (data.mode === 'play' && reserved.has(0))
        throw Error('Seat one is reserved for a Minecraft client.')
      if (!['complete', 'lobby'].includes(match.phase) || match.members.some((p) => !p))
        throw Error('Waiting for the next match or an open seat.')
      driver = data.mode === 'play' ? randomUUID() : null
      match.begin()
      return reply(200, { driver })
    }
    if (!driver || req.headers['x-driver'] !== driver)
      return reply(403, { error: 'Join the race to control a seat.' })
    if (path === '/api/keys') controls(data)
    if (path === '/api/build') match.build(0, data.piece, data.x, data.z)
    reply(200, { ok: true })
  } catch (e) {
    reply(400, { error: e.message })
  }
})
web.listen(webPort, host)
await once(web, 'listening')
console.log(
  'Block Party · http://' +
    host +
    ':' +
    web.address().port +
    ' · Minecraft Java ' +
    VERSION +
    ' on ' +
    mc.listeningPort,
)
for (const s of SEATS) {
  if (reserved.has(s.id)) continue
  const policy = policyFactory?.(s)
  if (deliberate && !policy) throw Error('Missing model for ' + s.name)
  const bot = connectRacer({
    host,
    port: mc.listeningPort,
    username: s.name,
    policy: policy ?? housePolicy(s.id),
    manual: () => s.id === 0 && !!driver,
  })
  bots[s.id] = bot
  bot.on('error', (e) => {
    console.error(s.name, e.message)
    if (deliberate) process.exit(1)
  })
  bot.on('kicked', (msg) => console.error(s.name, 'kicked', msg))
  await once(bot, 'spawn', { signal: AbortSignal.timeout(12000) })
}
if (automated) {
  while (match.members.some((p) => !p)) await delay(100)
  await delay(700)
  match.begin()
}
process.on('SIGTERM', () => {
  clearInterval(timer)
  web.close()
  process.exit(0)
})
