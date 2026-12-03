import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { openMinecraftWorld, FLOOR, VERSION } from './mc-world.js'

const require = createRequire(new URL('../../block-party/package.json', import.meta.url))
const { createClient } = require('minecraft-protocol')
const OBS = 'banner:observation',
  ACT = 'banner:action'
const profile = (id) => (id < 6 ? 'Ember' : 'Tide') + ((id % 6) + 1)
const deferred = () => Promise.withResolvers()
const send = (socket, channel, data) =>
  socket.write('custom_payload', { channel, data: Buffer.from(JSON.stringify(data)) })
const coords = (p) => [p.x + 0.5, FLOOR + 1 + p.y, p.z + 0.5]
const samePoint = (a, b) => a?.length === 3 && a.every((v, i) => v === b[i])

export async function openMinecraftSeats(initial, { port = 0, decide, onSpectator } = {}) {
  if (typeof decide !== 'function')
    throw Error('A seat policy decide(observation, memory) is required')
  const endpoints = Array.from({ length: 12 }, () => ({ ready: deferred() })),
    clients = []
  const stats = Array.from({ length: 12 }, (_, id) => ({
    id,
    profile: profile(id),
    entityId: null,
    observations: 0,
    replies: 0,
    clockChecks: 0,
    positionChecks: 0,
    inboxMessages: 0,
    observedBytes: 0,
    replyBytes: 0,
  }))
  let closed = false,
    failure
  function fail(error) {
    if (closed) return
    failure ??= error
    for (const endpoint of endpoints) {
      endpoint.ready.reject(error)
      endpoint.pending?.reject(error)
    }
  }
  const listeners = new Map()
  const host = await openMinecraftWorld(initial, {
    port,
    onSpectator: (p) => {
      listeners.set(p, -1)
      p._client.once('end', () => listeners.delete(p))
      p.chat(
        'Live 6v6. /replay radio ember or /replay radio tide to follow delivered teammate messages.',
      )
      onSpectator?.(p)
    },
    onControl: (text, p) => {
      const team = ['radio ember', 'radio tide'].indexOf(text.toLowerCase())
      listeners.set(p, team)
      p.chat(team < 0 ? 'Team radio off.' : 'Following ' + (team ? 'Tide' : 'Ember') + ' radio.')
    },
    onSeatReady: (id, serverSocket) => {
      const endpoint = endpoints[id]
      endpoint.socket = serverSocket
      serverSocket.on('custom_payload', (packet) => {
        if (packet.channel !== ACT) return
        try {
          const reply = JSON.parse(packet.data)
          if (
            !endpoint.pending ||
            reply.id !== id ||
            reply.token !== endpoint.pending.token ||
            reply.tick !== endpoint.pending.tick
          )
            throw Error('Unexpected seat reply from ' + profile(id))
          if (reply.error) throw Error(profile(id) + ': ' + reply.error)
          stats[id].replies++
          stats[id].replyBytes += packet.data.length
          endpoint.pending.resolve(reply.action)
          endpoint.pending = null
        } catch (err) {
          fail(err)
        }
      })
      serverSocket.once('end', () => fail(Error('Server lost ' + profile(id))))
      endpoint.ready.resolve()
    },
  })
  async function close() {
    if (closed) return
    closed = true
    for (const c of clients) c.end('Match closed')
    await host.close()
  }
  // Arm the startup barrier before opening any sockets. A closed seat invalidates the beat.
  const connected = Promise.all(endpoints.map((e) => e.ready.promise))
  try {
    for (let id = 0; id < 12; id++) {
      const socket = createClient({
        host: '127.0.0.1',
        port: host.port,
        username: profile(id),
        version: VERSION,
        auth: 'offline',
      })
      clients.push(socket)
      let camera, age
      socket.on('login', (p) => {
        stats[id].entityId = p.entityId
      })
      socket.on('position', (p) => {
        camera = [p.x, p.y, p.z]
        socket.write('teleport_confirm', { teleportId: p.teleportId })
        socket.write('flying', { onGround: true })
      })
      socket.on('update_time', (p) => {
        age = Number((BigInt(p.age[0]) << 32n) | BigInt(p.age[1] >>> 0))
      })
      socket.on('custom_payload', async (packet) => {
        if (packet.channel !== OBS) return
        let token, tick
        try {
          const payload = JSON.parse(packet.data),
            obs = payload.observation
          token = payload.token
          tick = obs.tick
          if (
            obs.id !== id ||
            obs.team !== Math.floor(id / 6) ||
            obs.inbox.some((m) => Math.floor(m.from / 6) !== obs.team)
          )
            throw Error('Seat or radio scope mismatch')
          if (age !== obs.tick)
            throw Error('Native clock ' + age + ' and observation ' + obs.tick + ' differ')
          if (!samePoint(camera, coords(obs.self)))
            throw Error(
              'Native position ' +
                camera +
                ' differs from ' +
                coords(obs.self) +
                ' at tick ' +
                obs.tick +
                ' wait ' +
                obs.self.wait,
            )
          stats[id].clockChecks++
          stats[id].positionChecks++
          stats[id].observations++
          stats[id].inboxMessages += obs.inbox.length
          stats[id].observedBytes += packet.data.length
          const action = await decide(obs, payload.memory)
          if (!closed) send(socket, ACT, { token, tick, id, action })
        } catch (err) {
          if (!closed) send(socket, ACT, { token, tick, id, error: String(err?.message ?? err) })
        }
      })
      socket.on('error', fail)
      socket.on('end', (reason) => fail(Error(profile(id) + ' disconnected: ' + reason)))
    }
    let timer
    try {
      await Promise.race([
        connected,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Twelve Minecraft seats did not connect')), 30000)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  } catch (e) {
    await close()
    throw e
  }
  return {
    ...host,
    stats,
    close,
    async decideAll(observations, memories = []) {
      if (failure) throw failure
      if (
        observations.length !== 12 ||
        observations.some((o, id) => o.id !== id || o.tick !== observations[0].tick) ||
        endpoints.some((e) => e.pending)
      )
        throw Error('Expected one simultaneous fresh observation for every Minecraft seat')
      for (const [p, team] of listeners)
        if (team >= 0)
          for (const m of observations[team * 6].inbox)
            p.chat(
              '[' +
                (team ? 'Tide' : 'Ember') +
                ' radio · delivered at ' +
                observations[0].tick +
                '] ' +
                profile(m.from) +
                ': ' +
                m.text,
            )
      const token = randomUUID(),
        tick = observations[0].tick,
        receipts = endpoints.map((endpoint) => {
          const pending = { ...deferred(), tick, token }
          endpoint.pending = pending
          return pending.promise
        })
      const barrier = Promise.all(receipts)
      observations.forEach((observation, id) =>
        send(endpoints[id].socket, OBS, {
          token,
          observation,
          memory: id in memories ? memories[id] : '',
        }),
      )
      return barrier
    },
  }
}
