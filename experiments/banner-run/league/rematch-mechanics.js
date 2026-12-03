// The blank between raised banks has two permanent crossings. Only the marked
// sockets accept the shared folding ladder; a plank cannot replace it there.
export function layeredArena(tiles, seed) {
  const row = (z) => (seed % 2 === 0 ? z : 10 - z)
  const set = (x, z, kind, height, extra = {}) =>
    Object.assign(tiles[row(z) * 27 + x], { kind, height, ...extra })
  for (let x = 7; x <= 19; x++)
    set(x, 3, 'rock', x === 7 || x === 19 ? 1 : 2, { fixedSurface: true })
  for (let x = 8; x <= 18; x++)
    for (const z of [2, 4])
      set(x, z, x >= 12 && x <= 14 ? 'void' : 'grass', 0, { fixedSurface: true })
  for (const x of [10, 16]) set(x, 4, 'grass', 0, { fixedSurface: true, ladderSlot: 'climb' })
  for (const x of [10, 11, 15, 16]) set(x, 6, 'grass', 0)
  for (let x = 12; x <= 14; x++) {
    set(x, 9, 'plank', 0, { fixedSurface: true })
    set(x, 6, x === 13 ? 'void' : 'rock', 0, {
      fixedSurface: true,
      ...(x === 13 ? { ladderSlot: 'bridge' } : {}),
    })
  }
  for (const x of [9, 17]) for (const z of [6, 7]) set(x, z, 'rock', 2, { fixedSurface: true })
  return { x: 13, z: row(3) }
}
export function ladderActions(s, p, visible, options) {
  if (!s.ladder || p.wait || p.carrying !== null) return
  const near = (t) => Math.abs(t.x - p.x) + Math.abs(t.z - p.z)
  const l = s.ladder,
    tile = (x, z) => s.tiles[z * 27 + x]
  if (p.hasLadder) {
    for (const [dx, dz] of [
      [0, -1],
      [p.side ? -1 : 1, 0],
      [0, 1],
      [p.side ? 1 : -1, 0],
    ]) {
      const x = p.x + dx,
        z = p.z + dz
      if (!visible.has(z * 27 + x)) continue
      const t = tile(x, z)
      if (t?.x === x && t.ladderSlot && !occupied(s, t)) options.push({ op: 'deployLadder', x, z })
    }
  } else if (
    l.carrier == null &&
    near(l) <= 1 &&
    visible.has(l.x + 27 * l.z) &&
    (l.mode === 'loose' || !occupied(s, l))
  ) {
    options.push({ op: 'takeLadder', x: l.x, z: l.z })
  }
}
function occupied(s, t) {
  return (
    s.players.some((a) => !a.wait && a.x === t.x && a.z === t.z) ||
    s.flags.some((f) => f.carrier === null && !f.flight && f.x === t.x && f.z === t.z)
  )
}
export function handleLadder(s, p, c, record) {
  if (!s.ladder || p.wait || p.carrying !== null) return
  const l = s.ladder,
    index = c.x + 27 * c.z,
    t = s.tiles[index]
  if (
    c.op === 'takeLadder' &&
    l.carrier == null &&
    l.x === c.x &&
    l.z === c.z &&
    (l.mode === 'loose' || !occupied(s, l))
  ) {
    if (l.mode === 'bridge' || l.mode === 'climb')
      s.tiles[index] = { ...t, kind: l.mode === 'bridge' ? 'void' : 'grass', height: 0 }
    Object.assign(l, { mode: 'carried', carrier: p.id, x: p.x, z: p.z })
    p.hasLadder = true
    record(s, 'ladder_take', p.id, { x: c.x, z: c.z })
  }
  if (c.op === 'deployLadder' && l.carrier === p.id && t?.ladderSlot && !occupied(s, t)) {
    const mode = t.ladderSlot
    s.tiles[index] = {
      ...t,
      kind: mode === 'bridge' ? 'ladderBridge' : 'ladderStep',
      height: mode === 'bridge' ? 0 : 1,
    }
    Object.assign(l, { mode, carrier: null, x: c.x, z: c.z })
    p.hasLadder = false
    record(s, 'ladder_deploy', p.id, { x: c.x, z: c.z, mode })
  }
}
export function dropLadder(s, p, record) {
  if (!p.hasLadder) return
  const here = s.tiles[p.z * 27 + p.x]
  const t =
    here.kind !== 'void'
      ? here
      : s.tiles
          .filter((t) => t.kind !== 'void')
          .sort(
            (a, b) =>
              Math.abs(a.x - p.x) + Math.abs(a.z - p.z) - Math.abs(b.x - p.x) - Math.abs(b.z - p.z),
          )[0]
  Object.assign(s.ladder, { mode: 'loose', carrier: null, x: t.x, z: t.z })
  p.hasLadder = false
  record(s, 'ladder_drop', p.id, { x: t.x, z: t.z })
}
export function flightPoint(f, tick) {
  const u = Math.max(0, Math.min(1, (tick - f.releaseTick) / (f.landTick - f.releaseTick)))
  return {
    x: f.fromX + (f.toX - f.fromX) * u,
    z: f.fromZ + (f.toZ - f.fromZ) * u,
    y: f.fromY + 1.2 + (f.toY - f.fromY - 1.2) * u + 4 * u * (1 - u),
  }
}

// A destination sighting alone is insufficient for a low throw skimming a crest.
// Check every crossed cell using only terrain admitted to the thrower's view.
export function clearThrow(tiles, visible, p, dest) {
  const f = {
    fromX: p.x,
    fromY: p.y,
    fromZ: p.z,
    toX: dest.x,
    toY: dest.height,
    toZ: dest.z,
    releaseTick: 0,
    landTick: 32,
  }
  for (let tick = 1; tick < 32; tick++) {
    const q = flightPoint(f, tick)
    const x = p.x + Math.sign(dest.x - p.x) * Math.round(Math.abs(q.x - p.x))
    const z = p.z + Math.sign(dest.z - p.z) * Math.round(Math.abs(q.z - p.z))
    if ((x === p.x && z === p.z) || (x === dest.x && z === dest.z)) continue
    const k = x + 27 * z
    if (!visible.has(k) || (tiles[k].kind !== 'void' && tiles[k].height >= q.y)) return false
  }
  return true
}
