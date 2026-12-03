import {
  layeredArena,
  ladderActions,
  handleLadder,
  dropLadder,
  flightPoint,
  clearThrow,
} from './rematch-mechanics.js'
export const WIDTH = 27,
  DEPTH = 11,
  BEAT = 40,
  LIMIT = 2400
export const DIR = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] }
const headings = Object.keys(DIR),
  mirroredHeadings = ['N', 'W', 'S', 'E'],
  cache = new WeakMap()
const idx = (x, z) => z * WIDTH + x
const inside = (x, z) => x >= 0 && x < WIDTH && z >= 0 && z < DEPTH
const at = (s, x, z) => (inside(x, z) ? s.tiles[idx(x, z)] : null)
const near = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.z - b.z)
export const home = (t) => [t ? 24 : 2, 5]
const pos = ([x, z]) => ({ x, z })
const spawn = (id, swap = false) => ({ x: id < 6 !== swap ? 3 : 23, z: [1, 3, 5, 7, 9, 4][id % 6] })
function hash(a, b) {
  let n = Math.imul(a + 1, 0x45d9f3b) ^ Math.imul(b + 17, 0x119de1f3)
  return (n ^ (n >>> 16)) >>> 0
}
function tileMap(seed) {
  const tiles = []
  for (let z = 0; z < DEPTH; z++)
    for (let x = 0; x < WIDTH; x++) {
      const mirror = Math.min(x, 26 - x),
        north = 1 + (hash(seed, 1) % 3),
        south = 7 + (hash(seed, 2) % 3)
      let kind = 'grass',
        height = 0
      if (x >= 12 && x <= 14) kind = z === north || (z === south && x !== 13) ? 'plank' : 'void'
      if (mirror === 8 && Math.abs(z - 5) <= 1) {
        kind = 'dirt'
        height = 2
      }
      const hill = 3 + (hash(seed, 3) % 5)
      if (mirror === 6 && z === hill) {
        kind = 'rock'
        height = 1
      }
      if (mirror === 9 && z === 10 - hill) {
        kind = 'rock'
        height = 2
      }
      const bank = 10 + (hash(seed, 7) % 2),
        screen = 2 + (hash(seed, 9) % 7)
      if (mirror === bank && z === screen && z !== north && z !== south) {
        kind = 'dirt'
        height = 2
      }
      if (mirror === 5 + (hash(seed, 13) % 3) && z === hash(seed, 11) % DEPTH && kind === 'grass') {
        kind = 'rock'
        height = 1
      }
      if (x >= 12 && x <= 14 && z === south && kind === 'plank' && hash(seed, 15) % 2) {
        height = 1
      }
      if ((x === 2 || x === 24) && z === 5) kind = 'home'
      tiles.push({ x, z, kind, height })
    }
  return tiles
}
export function createMatch(seed = 1, config = {}) {
  if (config.throwRange !== undefined && (!config.leadPass || ![4, 6].includes(config.throwRange)))
    throw Error('throwRange requires leadPass and must be 4 or 6 blocks')
  if (config.halfTicks !== undefined) {
    if (
      !Number.isSafeInteger(config.halfTicks) ||
      config.halfTicks <= 0 ||
      config.halfTicks % BEAT !== 0 ||
      (config.limit !== undefined && config.limit !== 2 * config.halfTicks)
    )
      throw Error('halfTicks must be a positive multiple of BEAT and limit must equal two halves')
    config = { ...config, limit: 2 * config.halfTicks }
  }
  const tiles = tileMap(seed)
  const ladderStart = config.ladder || config.arena === 'layered' ? layeredArena(tiles, seed) : null
  const players = Array.from({ length: 12 }, (_, id) => ({
    id,
    team: Math.floor(id / 6),
    ...spawn(id, !!config.swapSides),
    side: Math.floor(id / 6) ^ Number(!!config.swapSides),
    y: 0,
    facing: id < 6 !== !!config.swapSides ? 'E' : 'W',
    wait: 0,
    planks: 2,
    carrying: null,
    last: 'Spawned',
    ...(config.ladder ? { hasLadder: false } : {}),
  }))
  const flags = [0, 1].map((team) => ({
    team,
    ...pos(home(team ^ Number(!!config.swapSides))),
    home: home(team ^ Number(!!config.swapSides)),
    carrier: null,
  }))
  return {
    seed,
    config: { limit: LIMIT, ...config },
    tick: 0,
    turn: 0,
    ...(config.tagRule === 'challenge' ? { marks: Array(12).fill(null) } : {}),
    score: [0, 0],
    tiles,
    ...(config.halfTicks ? { period: 1 } : {}),
    ...(config.leadPass ? { passLocks: [null, null] } : {}),
    ...(config.ladder ? { ladder: { ...ladderStart, mode: 'loose', carrier: null } } : {}),
    players,
    flags,
    reenter: [[], []],
    events: [],
    inboxes: players.map(() => []),
    done: false,
  }
}
function record(s, type, actor, extra = {}) {
  s.events.push({ tick: s.tick, type, actor, team: s.players[actor].team, ...extra })
}
export function snapshot(s) {
  return {
    tick: s.tick,
    score: [...s.score],
    tiles: s.tiles.slice(),
    players: s.players.map((p) => ({ ...p })),
    flags: s.flags.map((f) => ({
      ...f,
      ...(f.flight ? { flight: { ...f.flight } } : {}),
      home: [...f.home],
    })),
    ...(s.period ? { period: s.period, halfTicks: s.config.halfTicks } : {}),
    ...(s.ladder ? { ladder: { ...s.ladder } } : {}),
    events: s.events.filter((e) => e.tick > s.tick - 5),
  }
}
function walk(s, a, b) {
  return b && b.kind !== 'void' && b.height - a.height <= 1
}
function sight(s, p, x, z, aim = at(s, x, z).height + 0.45) {
  const dx = x - p.x,
    dz = z - p.z,
    dist = Math.hypot(dx, dz)
  if (dist > 8.5) return false
  if (dist <= 1.01) return true
  const [fx, fz] = DIR[p.facing]
  if ((dx * fx + dz * fz) / dist < 0.32) return false
  const n = Math.ceil(dist * 2)
  for (let j = 1; j < n; j++) {
    const u = p.x + Math.sign(dx) * Math.round((Math.abs(dx) * j) / n)
    const v = p.z + Math.sign(dz) * Math.round((Math.abs(dz) * j) / n)
    const floor = at(s, u, v)
    const ray = p.y + 1.62 + ((aim - p.y - 1.62) * j) / n
    if ((u !== p.x || v !== p.z) && (u !== x || v !== z) && floor && floor.height >= ray)
      return false
  }
  return true
}
function seatView(s, p) {
  const directions = p.side === 0 ? headings : mirroredHeadings
  const tiles = [],
    visible = new Set(),
    paths = new Map(),
    options = [
      { op: 'wait' },
      ...directions.filter((dir) => dir !== p.facing).map((dir) => ({ op: 'look', dir })),
    ]
  if (!p.wait) {
    for (let z = Math.max(0, p.z - 8); z <= Math.min(DEPTH - 1, p.z + 8); z++)
      for (let x = Math.max(0, p.x - 8); x <= Math.min(WIDTH - 1, p.x + 8); x++)
        if (sight(s, p, x, z)) {
          visible.add(idx(x, z))
          tiles.push(at(s, x, z))
        }
    const frontier = [idx(p.x, p.z)]
    paths.set(frontier[0], [])
    for (let i = 0; i < frontier.length; i++) {
      const k = frontier[i],
        t = s.tiles[k],
        path = paths.get(k)
      if (path.length === 5) continue
      for (const d of directions) {
        const [dx, dz] = DIR[d],
          x = t.x + dx,
          z = t.z + dz,
          n = idx(x, z)
        if (!inside(x, z) || paths.has(n) || !visible.has(n) || !walk(s, t, s.tiles[n])) continue
        paths.set(n, [...path, d])
        frontier.push(n)
        options.push({ op: 'go', x, z })
      }
    }
    for (const dir of directions) {
      const [dx, dz] = DIR[dir],
        x = p.x + dx,
        z = p.z + dz,
        t = at(s, x, z)
      if (!t || !visible.has(idx(x, z))) continue
      const scaffold =
        t.kind === 'grass' &&
        Math.min(x, 26 - x) >= 5 &&
        !s.players.some((a) => !a.wait && a.x === x && a.z === z) &&
        headings.some((d) => {
          const [sx, sz] = DIR[d],
            wall = at(s, x + sx, z + sz)
          return wall && visible.has(idx(wall.x, wall.z)) && wall.height === 2
        })
      if (!t.fixedSurface && (t.kind === 'void' || scaffold) && p.planks > 0)
        options.push({ op: 'place', x, z })
      if (t.kind === 'dirt') options.push({ op: 'dig', x, z })
    }
  }
  if (s.config.leadPass && p.carrying !== null && !p.wait) {
    for (const tile of tiles) {
      const d = near(p, tile)
      if (d >= 2 && d <= (s.config.throwRange ?? 4) && tile.kind !== 'void' && clearThrow(s.tiles, visible, p, tile))
        options.push({ op: 'throw', x: tile.x, z: tile.z })
    }
  }
  ladderActions(s, p, visible, options)
  const players = s.players
    .filter((a) => !p.wait && !a.wait && sight(s, p, a.x, a.z, a.y + 1.4))
    .map((a) => ({
      id: a.id,
      team: a.team,
      x: a.x,
      z: a.z,
      y: a.y,
      facing: a.facing,
      carrying: a.carrying,
      ...(s.ladder ? { hasLadder: a.hasLadder } : {}),
    }))
  for (const a of players) {
    if (a.id === p.id) continue
    if (
      a.team === p.team &&
      p.carrying !== null &&
      near(p, a) <= 1 &&
      a.carrying === null &&
      !a.hasLadder
    )
      options.push({ op: 'pass', target: a.id })
    if (a.team !== p.team && (p.side === 0 ? a.x < 13 : a.x > 13))
      options.push({ op: 'tag', target: a.id })
  }
  const flags = s.flags
    .filter((f) => visible.has(idx(f.x, f.z)))
    .map(({ flight, ...f }) => ({ ...f, ...(flight ? { airborne: true } : {}), home: [...f.home] }))
  const observation = {
    tick: s.tick,
    id: p.id,
    team: p.team,
    score: [...s.score],
    ...(s.period
      ? {
          period: s.period,
          halfTicks: s.config.halfTicks,
          halfTimeLeft: (s.period * s.config.halfTicks - s.tick) / 20,
        }
      : {}),
    ...(s.config.leadPass ? { leadPass: true } : {}),
    ...(s.config.throwRange === 6 ? { throwRange: 6 } : {}),
    ...(s.ladder
      ? {
          ladderEnabled: true,
          ladder:
            !p.wait &&
            ((s.ladder.carrier === null && visible.has(idx(s.ladder.x, s.ladder.z))) ||
              players.some((a) => a.id === s.ladder.carrier))
              ? { ...s.ladder }
              : null,
        }
      : {}),
    timeLeft: (s.config.limit - s.tick) / 20,
    self: { ...p, reenter: s.reenter[1 - p.team].includes(p.id) },
    home: home(p.side),
    enemyHome: home(1 - p.side),
    tiles,
    players,
    flags,
    inbox: s.inboxes[p.id].map((m) => ({ ...m })),
    options: p.wait ? [{ op: 'wait' }] : options,
  }
  if (s.marks) {
    observation.contest = {
      rules:
        'Two-stage tag for both teams: the first tag order can mark an intruder by getting within one block. Both learn of contact at the next decision. To take that player out, the same defender must order tag on them again and finish the response interval within one block, in defending territory. The marked player can act during that interval. Otherwise the mark expires.',
      contact: {
        markedBy: s.players.filter((a) => s.marks[a.id] === p.id).map((a) => a.id),
        yourMark: s.marks[p.id],
      },
    }
  }
  return { observation, paths }
}
function view(s, id) {
  let v = cache.get(s)
  if (!v || v.tick !== s.tick) {
    v = { tick: s.tick, seats: [] }
    cache.set(s, v)
  }
  return (v.seats[id] ??= seatView(s, s.players[id]))
}
export function observe(s, id) {
  return structuredClone({ ...view(s, id).observation, inbox: s.inboxes[id] })
}
function same(a, b) {
  return (
    a &&
    b &&
    a.op === b.op &&
    a.x === b.x &&
    a.z === b.z &&
    a.target === b.target &&
    a.dir === b.dir
  )
}
function resetFlag(s, f) {
  Object.assign(f, pos(f.home), { carrier: null })
  delete f.flight
  delete f.flightY
  s.reenter[f.team] = s.players
    .filter((p) => p.team !== f.team && near(p, f) === 0 && !p.wait)
    .map((p) => p.id)
}
function give(s, f, p) {
  f.carrier = p.id
  f.x = p.x
  f.z = p.z
  p.carrying = f.team
}
function deposit(s,p,f){
  s.score[p.team]++
  record(s,'capture',p.id,{x:p.x,z:p.z})
  resetFlag(s,f)
  p.carrying=null
}
function drop(s, p) {
  if (p.carrying === null) return
  const f = s.flags[p.carrying]
  f.x = p.x
  f.z = p.z
  f.carrier = null
  p.carrying = null
  record(s, 'drop', p.id, { x: f.x, z: f.z })
}
export function advance(s, actions, onFrame) {
  if (s.done) throw Error('Match is complete')
  if (actions.length !== 12) throw Error('Twelve simultaneous decisions required')
  const orders = actions.map((a, id) => {
    const { observation: o, paths } = view(s, id),
      cmd = o.options.find((c) => same(c, a?.command))
    if (!cmd || typeof (a.message ?? '') !== 'string' || (a.message ?? '').length > 240)
      throw Error(
        'Illegal action for seat ' + id + ' at ' + s.tick + ': ' + JSON.stringify(a?.command),
      )
    const target = cmd.op === 'tag' ? o.players.find((p) => p.id === cmd.target) : cmd
    let path = ['go', 'tag'].includes(cmd.op) ? (paths.get(idx(target.x, target.z)) ?? []) : []
    if (cmd.op === 'tag' && !path.length) {
      let closest = near(o.self, target)
      for (const [k, steps] of paths) {
        const d = near(s.tiles[k], target)
        if (d < closest) {
          closest = d
          path = steps
        }
      }
    }
    return { cmd, path: [...path], message: (a.message ?? '').trim() }
  })
  const priorities = s.players
    .map((p) => p.id)
    .sort(
      (a, b) =>
        hash(s.seed + s.turn, (a + (s.config.swapSides ? 6 : 0)) % 12) -
        hash(s.seed + s.turn, (b + (s.config.swapSides ? 6 : 0)) % 12),
    )
  s.players.forEach((p, id) => {
    if (!p.wait) p.last = orders[id].cmd.op
  })
  const inboxes = s.players.map(() => [])
  for (const [from, o] of orders.entries())
    if (o.message) {
      for (const p of s.players)
        if (p.team === s.players[from].team)
          inboxes[p.id].push({ from, tick: s.tick, text: o.message })
    }
  const newMarks = s.marks ? Array(12).fill(null) : null
  for (let sub = 1; sub <= BEAT && !s.done; sub++) {
    s.tick++
    for (const p of s.players)
      if (p.wait > 0) {
        if (--p.wait === 0) {
          Object.assign(p, spawn(p.id, p.team !== p.side))
          p.y = 0
          p.facing = p.side ? 'W' : 'E'
          record(s, 'respawn', p.id)
        }
      }
    if (sub === 1)
      for (const id of priorities) {
        const p = s.players[id],
          cmd = orders[id].cmd
        if (p.wait) continue
        if (cmd.op === 'look') p.facing = cmd.dir
        if (cmd.op === 'pass' && p.carrying !== null) {
          const a = s.players[cmd.target]
          if (!a.wait && near(a, p) <= 1 && a.carrying === null && !a.hasLadder) {
            give(s, s.flags[p.carrying], a)
            p.carrying = null
            record(s, 'handoff', id, { target: a.id })
          }
        }
      }
    if (sub % 8 === 0) {
      for (const p of s.players) {
        if (p.wait) continue
        const d = orders[p.id].path.shift()
        if (!d) continue
        const [dx, dz] = DIR[d],
          dest = at(s, p.x + dx, p.z + dz)
        p.facing = d
        if (!walk(s, at(s, p.x, p.z), dest)) {
          p.last = 'Blocked'
          orders[p.id].path = []
          continue
        }
        Object.assign(p, { x: dest.x, z: dest.z, y: dest.height })
      }
    }
    if (sub === BEAT)
      for (const id of priorities) {
        const p = s.players[id],
          c = orders[id].cmd
        if (p.wait || !['place', 'dig'].includes(c.op) || near(p, c) > 1) continue
        const t = at(s, c.x, c.z)
        if (
          c.op === 'place' &&
          ['void', 'grass'].includes(t.kind) &&
          !t.fixedSurface &&
          p.planks &&
          !s.players.some((a) => !a.wait && a.x === c.x && a.z === c.z)
        ) {
          const height = t.kind === 'grass' ? 1 : 0
          s.tiles[idx(c.x, c.z)] = { ...t, kind: 'plank', height }
          p.planks--
          record(s, 'place', id, { x: c.x, z: c.z, height })
        }
        if (c.op === 'dig' && t.kind === 'dirt') {
          s.tiles[idx(c.x, c.z)] = { ...t, kind: 'grass', height: 0 }
          for (const other of s.players) if (other.x === c.x && other.z === c.z) other.y = 0
          record(s, 'dig', id, { x: c.x, z: c.z })
        }
      }
    const tags = new Map()
    for (const id of priorities) {
      const p = s.players[id],
        c = orders[id].cmd
      if (p.wait || c.op !== 'tag') continue
      const a = s.players[c.target]
      if (a.wait || !(p.side === 0 ? a.x < 13 : a.x > 13) || near(p, a) > 1) continue
      if (newMarks) {
        if (s.marks[id] !== a.id) {
          if (newMarks[id] === null) {
            newMarks[id] = a.id
            record(s, 'mark', id, { target: a.id, x: a.x, z: a.z })
          }
          continue
        }
        if (sub !== BEAT) continue
      }
      if (!tags.has(a.id)) tags.set(a.id, id)
    }
    for (const [target, id] of tags) {
      const p = s.players[target]
      drop(s, p)
      dropLadder(s, p, record)
      if (newMarks) {
        newMarks[target] = null
        for (const mate of s.players) if (newMarks[mate.id] === target) newMarks[mate.id] = null
      }
      p.wait = BEAT
      p.last = 'Tagged'
      orders[target].path = []
      orders[target].cmd = { op: 'wait' }
      record(s, 'tag', id, { target, x: p.x, z: p.z })
    }
    if (s.ladder) {
      if (s.ladder.carrier !== null) {
        const a = s.players[s.ladder.carrier]
        s.ladder.x = a.x
        s.ladder.z = a.z
      }
      if (sub === BEAT)
        for (const id of priorities) {
          const c = orders[id].cmd
          if (c.op === 'takeLadder' || c.op === 'deployLadder')
            handleLadder(s, s.players[id], c, record)
        }
    }
    if (s.config.leadPass && sub === 8)
      for (const id of priorities) {
        const p = s.players[id],
          c = orders[id].cmd
        if (c.op !== 'throw' || p.wait || p.carrying === null) continue
        const f = s.flags[p.carrying],
          dest = at(s, c.x, c.z)
        f.flight = {
          thrower: id,
          fromX: p.x,
          fromY: p.y,
          fromZ: p.z,
          toX: c.x,
          toY: dest.height,
          toZ: c.z,
          releaseTick: s.tick,
          landTick: s.tick + BEAT - sub,
        }
        s.passLocks[f.team] = { id, until: f.flight.landTick + BEAT }
        f.carrier = null
        p.carrying = null
        record(s, 'throw', id, { flag: f.team, fromX: p.x, fromZ: p.z, x: c.x, z: c.z })
      }
    for (const f of s.flags) {
      s.reenter[f.team] = s.reenter[f.team].filter(
        (id) => near(s.players[id], pos(f.home)) === 0 && !s.players[id].wait,
      )
      if (f.flight) {
        const flight = f.flight,
          point = flightPoint(flight, s.tick)
        f.x =
          flight.fromX +
          Math.sign(point.x - flight.fromX) * Math.round(Math.abs(point.x - flight.fromX))
        f.z =
          flight.fromZ +
          Math.sign(point.z - flight.fromZ) * Math.round(Math.abs(point.z - flight.fromZ))
        f.flightY = point.y
        if (s.tick < flight.landTick) continue
        delete f.flight
        delete f.flightY
        const details = { flag: f.team, thrower: flight.thrower, x: f.x, z: f.z }
        const touch = priorities
          .map((id) => s.players[id])
          .filter((p) => !p.wait && p.x === f.x && p.z === f.z)
        const owner = touch.find((p) => p.team === f.team)
        const catcher = touch.find(
          (p) =>
            p.team !== f.team && p.id !== flight.thrower && p.carrying === null && !p.hasLadder,
        )
        if(s.tick===s.config.limit||s.period===1&&s.tick===s.config.halfTicks){
          record(s,'land',flight.thrower,{...details,result:'horn'})
        }else if (at(s, f.x, f.z).kind === 'void') {
          record(s, 'land', flight.thrower, { ...details, result: 'void' })
          resetFlag(s, f)
        } else if (owner) {
          record(s, 'intercept', owner.id, details)
          resetFlag(s, f)
        } else if (catcher) {
          give(s, f, catcher)
          record(s, 'catch', catcher.id, details)
          if(near(catcher,pos(home(catcher.side)))===0)deposit(s,catcher,f)
        } else record(s, 'land', flight.thrower, details)
        continue
      }
      if (f.carrier !== null) {
        const p = s.players[f.carrier]
        f.x = p.x
        f.z = p.z
        if(near(p,pos(home(p.side)))===0)deposit(s,p,f)
      } else {
        const touch = priorities
          .map((id) => s.players[id])
          .filter((p) => !p.wait && p.x === f.x && p.z === f.z)
        const returned = near(f, pos(f.home)) !== 0 && touch.find((p) => p.team === f.team)
        if (returned) {
          record(s, 'return', returned.id)
          resetFlag(s, f)
          continue
        }
        const taker = touch.find(
          (p) =>
            p.team !== f.team &&
            p.carrying === null &&
            !p.hasLadder &&
            !s.reenter[f.team].includes(p.id) &&
            !(s.passLocks?.[f.team]?.id === p.id && s.tick < s.passLocks[f.team].until),
        )
        if (taker) {
          give(s, f, taker)
          record(s, 'steal', taker.id, { x: f.x, z: f.z })
        }
      }
    }
    if (s.period === 1 && s.tick === s.config.halfTicks) {
      for (const p of s.players) {
        dropLadder(s, p, record)
        p.side = 1 - p.side
        Object.assign(p, spawn(p.id, p.side !== p.team), {
          y: 0,
          carrying: null,
          planks: 2,
          wait: 0,
          facing: p.side ? 'W' : 'E',
          last: 'Halftime',
        })
      }
      for (const f of s.flags) {
        f.home = home(s.players[f.team * 6].side)
        resetFlag(s, f)
      }
      if (s.passLocks) s.passLocks = [null, null]
      if (newMarks) newMarks.fill(null)
      s.period = 2
      s.events.push({ tick: s.tick, type: 'halftime', period: 2 })
    }
    s.done = s.tick >= s.config.limit || (!s.period && Math.max(...s.score) >= 3)
    if (onFrame && (sub % 5 === 0 || s.done)) onFrame(snapshot(s))
  }
  if (newMarks) s.marks = newMarks
  s.inboxes = inboxes
  s.turn++
  return s
}
