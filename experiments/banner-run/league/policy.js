const distance = (a, x, z) => Math.abs(a.x - x) + Math.abs(a.z - z)
export function policy(o, memory = {}, style = 'balanced') {
  const { self: p, options } = o,
    go = options.filter((c) => c.op === 'go'),
    wait = options[0]
  const carrier = o.players.find((a) => a.team !== p.team && a.carrying === p.team)
  const sighting = carrier ? 'Carrier at ' + carrier.x + ',' + carrier.z : ''
  const friendly = o.players.find((a) => a.id !== p.id && a.team === p.team && a.carrying !== null)
  const localLane = carrier && Math.abs(carrier.x - 13) <= 2 ? carrier.z : null
  if (localLane !== null && (!memory.watched || memory.watched.z !== localLane))
    memory = { ...memory, watched: { z: localLane, tick: o.tick } }
  const ready =
    friendly &&
    distance(friendly, p.x, p.z) <= 4 &&
    distance(p, ...o.home) < distance(friendly, ...o.home)
  const report =
    sighting && (sighting !== memory.report || o.tick - (memory.reportTick ?? 0) >= 120)
      ? sighting
      : ''
  if (report) memory = { ...memory, report, reportTick: o.tick }
  const command = (c, message = ready ? 'Ready for handoff' : report) => ({
    command: c ?? wait,
    message,
    memory,
  })
  if (p.wait) return command(wait)
  const slot = o.id % 6,
    defense = slot < (style === 'guard' ? 3 : style === 'rush' ? 0 : 2)
  if (defense) {
    const tags = options.filter((c) => c.op === 'tag')
    if (tags.length) {
      const chosen = tags.find((c) => c.target === carrier?.id) ?? tags[0]
      return command(chosen)
    }
  }
  if (
    p.carrying !== null &&
    o.players.some((a) => a.team !== p.team && distance(a, p.x, p.z) <= 4)
  ) {
    const pass = options.find(
      (c) =>
        c.op === 'pass' &&
        o.inbox.some((m) => m.from === c.target && m.text === 'Ready for handoff') &&
        o.players.some((a) => a.id === c.target && distance(a, ...o.home) < distance(p, ...o.home)),
    )
    if (pass) return command(pass, 'Take the banner home.')
  }
  const patch = options.find(
    (c) =>
      c.op === 'place' &&
      c.x === 13 &&
      o.tiles.some((t) => t.kind === 'plank' && t.z === c.z && Math.abs(t.x - c.x) === 1),
  )
  if (patch) return command(patch)
  if (ready && !defense && distance(friendly, p.x, p.z) <= 1) return command(wait)
  const goal = p.carrying !== null || defense ? o.home : o.enemyHome
  let [x, z] = goal
  if (!defense && p.carrying === null && (friendly || p.reenter)) {
    x = friendly
      ? friendly.x + (o.home[0] < 13 ? -2 : 2)
      : o.enemyHome[0] + (o.home[0] < 13 ? -2 : 2)
    z = friendly ? friendly.z : o.enemyHome[1] + (slot % 2 ? 1 : -1)
    memory = { ...memory, supportTick: o.tick }
  }
  const crossings = new Set(memory.crossings ?? [])
  for (const t of o.tiles) if (t.kind === 'plank' && t.x === 13) crossings.add(t.z)
  memory = { ...memory, crossings: [...crossings] }
  if (!defense && ((p.x < 12 && x > 14) || (p.x > 14 && x < 12) || (p.x >= 12 && p.x <= 14))) {
    const unfinished = o.tiles.find(
      (t) =>
        t.kind === 'plank' &&
        t.x === (p.x <= 13 ? 12 : 14) &&
        o.tiles.some((g) => g.x === 13 && g.z === t.z && g.kind === 'void'),
    )
    const lane =
      unfinished && p.planks && slot % 2 === 1
        ? unfinished.z
        : ([...crossings].sort((a, b) => Math.abs(a - p.z) - Math.abs(b - p.z))[0] ??
          (slot % 2 === 0 ? 2 : 8))
    const rival = o.players.find(
      (a) => a.team !== p.team && Math.abs(a.x - 13) <= 3 && a.z === lane,
    )
    const alternative = [...crossings].find((v) => Math.abs(v - lane) >= 3)
    if (
      rival &&
      alternative !== undefined &&
      !defense &&
      (!memory.detour || memory.detour.lane !== alternative || o.tick - memory.detour.tick >= 120)
    ) {
      memory = {
        ...memory,
        detour: { lane: alternative, tick: o.tick, from: lane, seen: rival.id },
      }
    }
    z = memory.detour && o.tick - memory.detour.tick < 120 && !defense ? memory.detour.lane : lane
    if (p.x < 12) x = 15
    else if (p.x > 14) x = 11
    else x = goal[0] > 13 ? 15 : 11
  }
  if (defense) {
    x += o.home[0] > 13 ? -2 : 2
    z = slot % 2 ? 7 : 3
    const alert = o.inbox.map((m) => /^Carrier at (\d+),(\d+)$/.exec(m.text)).find(Boolean)
    if (alert) {
      x = Number(alert[1])
      z = Number(alert[2])
      memory = { ...memory, radioTarget: [x, z] }
    } else if (slot === 0 && memory.watched) {
      x = o.home[0] < 13 ? 10 : 16
      z = memory.watched.z
    }
  }
  const best = go.sort((a, b) => distance(a, x, z) - distance(b, x, z))[0]
  if (best && distance(best, x, z) < distance(p, x, z)) return command(best)
  const step = options.find(
    (c) =>
      c.op === 'place' &&
      o.tiles.some((t) => t.x === c.x && t.z === c.z && t.kind === 'grass') &&
      distance(c, x, z) < distance(p, x, z),
  )
  if (step) return command(step)
  const dig = options.find((c) => c.op === 'dig' && distance(c, x, z) < distance(p, x, z))
  if (dig) return command(dig)
  const dir = x === p.x ? (z < p.z ? 'N' : 'S') : x < p.x ? 'W' : 'E'
  return command(options.find((c) => c.op === 'look' && c.dir === dir))
}
