// A deterministic tactical drill. Coordinates are Minecraft-sized blocks. One tick is 50 ms of game time.
export const BEAT = 40
const LIMIT = 360
const laneZ = { north: 2.5, south: 8.5 }
const other = (lane) => (lane === 'north' ? 'south' : 'north')
const cell = (x, z) => Math.floor(x) + ',' + Math.floor(z)
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const actor = (name, x, z) => ({ name, x, z })
const plankKey = '13,8'
const isWall = (x, z) => x === 19 && z >= 4 && z <= 6

export function makeTiles(patched) {
  const tiles = []
  for (let x = 0; x < 27; x++)
    for (let z = 0; z < 11; z++) {
      const water = x >= 11 && x <= 14
      if (water && z !== 2 && z !== 8) continue
      if (cell(x, z) === plankKey && !patched) continue
      tiles.push({
        x,
        z,
        height: isWall(x, z) ? 2 : 0,
        kind: isWall(x, z) ? 'island' : water ? 'bridge' : x === 2 ? 'finish' : 'deck',
      })
    }
  return tiles
}

export function visible(from, to) {
  const d = distance(from, to)
  if (d > 7) return false
  const steps = Math.ceil(d * 12)
  for (let i = 1; i < steps; i++) {
    const u = i / steps
    const x = Math.floor(from.x + (to.x - from.x) * u),
      z = Math.floor(from.z + (to.z - from.z) * u)
    if (isWall(x, z) && (x !== Math.floor(to.x) || z !== Math.floor(to.z))) return false
  }
  return true
}

function observe(person, world, inbox) {
  return {
    at: [person.x, person.z],
    tiles: world.tiles.filter((t) => visible(person, { x: t.x + 0.5, z: t.z + 0.5 })),
    positions: world.actors.map((a) => (visible(person, a) ? [a.x, 51, a.z] : null)),
    guard: visible(person, world.guard) ? { x: world.guard.x, z: world.guard.z } : null,
    southGap: visible(person, { x: 13.5, z: 8.5 })
      ? world.patched
        ? 'bridged'
        : 'open'
      : 'unseen',
    inbox: [...inbox],
  }
}

function move(person, target, world) {
  const d = distance(person, target)
  if (!d) return
  const step = Math.min(0.15, d)
  const x = person.x + ((target.x - person.x) * step) / d,
    z = person.z + ((target.z - person.z) * step) / d
  const k = cell(x, z)
  if (world.floor.has(k) && !isWall(Math.floor(x), Math.floor(z))) {
    person.x = x
    person.z = z
  }
}

// These are known landmarks on the static pitch. The motor follows waypoints and stops at missing floor.
function waypoints(runner, lane) {
  const { x, z } = runner,
    target = laneZ[lane]
  if (x <= 8.5)
    return [
      { x, z: 5.5 },
      { x: 2.5, z: 5.5 },
    ]
  if (x < 11)
    return [
      { x: 8.5, z },
      { x: 8.5, z: 5.5 },
      { x: 2.5, z: 5.5 },
    ]
  const path = []
  if (Math.abs(z - target) > 0.01) {
    const bank = x > 19.99 ? 21.5 : 16.5
    path.push({ x: bank, z }, { x: bank, z: target })
  }
  path.push({ x: 8.5, z: target }, { x: 8.5, z: 5.5 }, { x: 2.5, z: 5.5 })
  return path
}

export const opening = () => ({ guardLane: 'south', lastRoute: 'north', patched: false, planks: 1 })
export function playPossession(start, mode = 'radio', orders = {}) {
  const runner = actor('Carrier', 24.5, 5.5),
    scout = actor('Scout', 15.5, 5.5)
  const builder = actor('Builder', 14.5, 8.5),
    guard = actor('Defender', 11.5, laneZ[start.guardLane])
  const tiles = makeTiles(start.patched)
  const world = {
    guard,
    actors: [runner, scout, builder, guard],
    tiles,
    patched: start.patched,
    floor: new Set(tiles.map((t) => cell(t.x, t.z))),
  }
  let route = start.lastRoute,
    queue = [],
    planks = start.planks,
    pending = null,
    buildAt = Infinity
  let previousGuard = null,
    sightedCrossing = null,
    result = null,
    turn = null
  const frames = [],
    events = []
  for (let tick = 0; tick <= LIMIT; tick++) {
    if (tick === buildAt) {
      world.patched = true
      world.floor.add(plankKey)
      world.tiles = makeTiles(true)
      events.push({ tick, seat: 'Builder', text: 'Placed the last plank on the south crossing.' })
    }
    if (tick % BEAT === 0 && tick < LIMIT && !result) {
      const inbox = mode === 'muted' ? [] : pending ? [pending] : []
      const view = observe(runner, world, inbox),
        eye = observe(scout, world, []),
        hands = observe(builder, world, [])
      const seenLane = view.guard ? (view.guard.z === laneZ.north ? 'north' : 'south') : null
      const evidence = seenLane ?? inbox[0]?.lane
      if (mode !== 'repeat' && evidence && runner.x >= 11) route = other(evidence)
      if (runner.x >= 11 && Object.hasOwn(laneZ, orders[tick])) route = orders[tick]
      queue = waypoints(runner, route)
      const choice = 'Return by the ' + route + ' crossing.'
      turn = { tick, view, route, choice }
      events.push({ tick, seat: 'Carrier', text: choice, view })
      pending = null
      if (eye.guard && eye.guard.z !== previousGuard) {
        const lane = eye.guard.z === laneZ.north ? 'north' : 'south'
        pending = { lane, text: 'Defender on the ' + lane + ' bridge.' }
        previousGuard = eye.guard.z
        events.push({
          tick,
          seat: 'Scout',
          text: pending.text + (mode === 'muted' ? ' (delivery muted)' : ' (arrives next turn)'),
        })
      }
      if (planks && hands.southGap === 'open' && hands.guard?.z === laneZ.north) {
        planks--
        buildAt = tick + BEAT
        events.push({
          tick,
          seat: 'Builder',
          text: 'I can see the north guard. Spending our plank on the south gap.',
        })
      }
    }
    if (runner.x >= 11 && runner.x < 15 && visible(guard, runner)) {
      if (runner.z === laneZ.north) sightedCrossing = 'north'
      if (runner.z === laneZ.south) sightedCrossing = 'south'
    }
    frames.push({
      tick,
      positions: [runner, scout, builder, guard].map((p) => [p.x, 51, p.z]),
      patched: world.patched,
      turn,
    })
    if (result || tick === LIMIT) break
    while (queue.length && distance(runner, queue[0]) < 0.0001) queue.shift()
    if (queue.length) move(runner, queue[0], world)
    if (distance(runner, guard) <= 0.95) result = 'tag'
    else if (runner.x <= 2.51) result = 'capture'
  }
  result ??= 'timeout'
  const tick = frames.at(-1).tick
  events.push({
    tick,
    seat: 'Referee',
    text: {
      capture: 'The banner reached home.',
      tag: 'The defender tagged the carrier.',
      timeout: 'Time expired.',
    }[result],
  })
  const next = {
    guardLane: result === 'capture' && sightedCrossing ? sightedCrossing : start.guardLane,
    lastRoute: result === 'capture' ? route : start.lastRoute,
    patched: world.patched,
    planks,
  }
  return { start: { ...start }, frames, events, tick, result, route, next }
}
