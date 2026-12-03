// The controller sees its own Minecraft client and private match messages.
import mineflayer from 'mineflayer'
import { Vec3 } from 'vec3'
import { BAYS, FLOOR, LANES, VERSION, safeLane, key, legalMoves, laneTaken } from './game.js'

export function connectRacer({
  host = '127.0.0.1',
  port = 25565,
  username,
  policy,
  manual = () => false,
}) {
  const bot = mineflayer.createBot({
    host,
    port,
    username,
    version: VERSION,
    auth: 'offline',
    viewDistance: 'tiny',
    hideErrors: false,
  })
  let route = null
  let leg = 0
  let alignment = true
  function stop() {
    route = null
    bot.clearControlStates()
  }
  let generation = 0
  let ghost
  let chosenRoute
  function submit(info, decision) {
    bot._client.write('custom_payload', {
      channel: 'blockparty:decision',
      data: Buffer.from(JSON.stringify({ phase: info.phase, round: info.round, ...decision })),
    })
  }
  bot._client.on('custom_payload', async ({ channel, data }) => {
    if (channel !== 'blockparty:match') return
    const info = JSON.parse(data.toString())
    if (info.phase === 'team') {
      policy.onTeamMessage?.(info, bot)
      return
    }
    const turn = ++generation
    stop()
    try {
      if (info.phase === 'huddle' || info.phase === 'reply') {
        const text = await policy.discuss(info, bot)
        if (generation === turn) submit(info, { text })
        return
      }
      if (info.phase === 'routing') {
        const lanes = await policy.race(info, bot)
        if (generation === turn) {
          chosenRoute = lanes
          submit(info, { lanes })
        }
        return
      }
      if (info.phase === 'ready') ghost = info.ghost
      if (info.phase === 'build' && info.builder && !manual()) {
        const move = await policy.build?.(info, bot)
        if (move && generation === turn)
          bot.chat('/piece ' + [move.piece, move.x, move.z].join(' '))
      }
      if (info.phase === 'race' && !manual()) {
        const observation = { ...info, ghost }
        if (policy.drive) {
          await policy.drive(observation, bot)
          return
        }
        const plan = chosenRoute ?? (await policy.race(observation, bot))
        chosenRoute = undefined
        if (generation !== turn) return
        if (!Array.isArray(plan) || plan.length !== 3 || plan.some((z) => !LANES.includes(z)))
          throw new Error('race() must return three lane coordinates')
        route = plan
        leg = 0
        alignment = true
      }
    } catch (error) {
      bot.emit('error', error)
    }
  })
  bot.on('physicsTick', () => {
    if (!route || manual()) return
    const p = bot.entity.position
    const lane = route[leg] + 0.5
    const startX = [2.45, 9.55, 17.55][leg]
    if (p.y < FLOOR - 1 || p.x >= 25) {
      stop()
      return
    }
    const across = alignment && Math.abs(p.z - lane) > 0.14
    if (!across) alignment = false
    const targetX = across ? startX : leg === 2 ? 25.3 : [9.55, 17.55][leg]
    const dx = targetX - p.x,
      dz = lane - p.z
    if (!alignment && leg < 2 && p.x >= targetX - 0.17) {
      leg++
      alignment = true
      return
    }
    bot.look(Math.atan2(-dx, -dz), 0, true)
    bot.setControlState('forward', true)
    bot.setControlState('sprint', !across)
    const ahead = Math.floor(p.x + 0.65)
    const z = Math.floor(p.z)
    const gap = bot.blockAt(new Vec3(ahead, FLOOR, z))?.name === 'air'
    const above = bot.blockAt(new Vec3(ahead, FLOOR + 1, z))?.boundingBox === 'block'
    bot.setControlState('jump', !across && (gap || above))
  })
  return bot
}

// A deliberately simple baseline, shared by the tournament and the paired study.
export function housePolicy(id) {
  return {
    build(info) {
      const team = Math.floor(id / 3)
      const bay = (info.round + team - 1) % 3
      const moves = legalMoves(new Map(info.tiles.map((t) => [key(t.x, t.z), t])))
      const piece = ['bridge', 'island', 'crumble', 'ice'][(team + info.round - 1) % 4]
      const [lo, hi] = BAYS[bay]
      const wanted = moves.filter((m) => m.piece === piece && m.x >= lo && m.x <= hi)
      const z = team === 1 ? 3 : 5
      return (
        wanted.sort((a, b) => Math.abs(a.z - z) - Math.abs(b.z - z) || a.x - b.x)[0] ||
        moves.find((m) => m.piece === 'hurdle')
      )
    },
    race(info) {
      if (info.ghost)
        return BAYS.map((_, i) => laneTaken(info.ghost.points, i) ?? safeLane(info.seed, i))
      return BAYS.map((_, i) => {
        const safe = safeLane(info.seed, i)
        if (id % 3 === 0) return safe
        if (id % 3 === 1) return i === (info.round + Math.floor(id / 3)) % 3 ? 5 : safe
        return i === Math.floor(id / 3) % 3 ? 10 - safe : safe
      })
    },
  }
}
