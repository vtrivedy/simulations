// Text-only coordinate chart. Its sole input is the same admitted view delivered to a jersey.
const terrain = {
  grass: '.',
  plank: '=',
  void: '~',
  dirt: 'd',
  rock: '#',
  home: 'H',
  ladderBridge: 'b',
  ladderStep: 's',
}
const teams = ['E', 'T']
const key = (x, z) => x + ',' + z

export function fieldChart(o) {
  const cells = new Map()
  function at(x, z) {
    const k = key(x, z)
    if (!cells.has(k))
      cells.set(k, { x, z, ground: '?', people: [], flags: [], items: [], go: false })
    return cells.get(k)
  }
  for (const t of o.tiles) {
    if (t.ladderSlot) at(t.x, t.z).items.push(t.ladderSlot === 'bridge' ? '[B]' : '[C]')
    at(t.x, t.z).ground = (terrain[t.kind] ?? '?') + (t.height ? '^' + t.height : '')
  }
  for (const p of o.players.filter((p) => p.id !== o.id).sort((a, b) => a.id - b.id))
    at(p.x, p.z).people.push(teams[p.team] + p.id)
  at(o.self.x, o.self.z).people.push('@' + teams[o.team] + o.id)
  for (const f of o.flags) at(f.x, f.z).flags.push(teams[f.team] + '*')
  if (o.ladder) {
    const l = o.ladder
    at(l.x, l.z).items.push(
      l.carrier !== null
        ? 'L#' + l.carrier
        : ({ loose: 'L', bridge: 'LB', climb: 'LC' }[l.mode] ?? 'L'),
    )
  }
  for (const c of o.options) if (c.op === 'go') at(c.x, c.z).go = true
  const all = [...cells.values()]
  const xs = all.map((c) => c.x),
    zs = all.map((c) => c.z),
    xmin = Math.min(...xs),
    xmax = Math.max(...xs),
    zmin = Math.min(...zs),
    zmax = Math.max(...zs)
  const columns = Array.from({ length: xmax - xmin + 1 }, (_, i) => i + xmin)
  const rows = Array.from({ length: zmax - zmin + 1 }, (_, i) => {
    const z = zmin + i
    return columns.map((x) => {
      const c = cells.get(key(x, z))
      return c ? [c.ground + (c.go ? '+' : ''), ...c.people, ...c.flags, ...c.items].join('/') : '?'
    })
  })
  const widths = columns.map((x, i) => Math.max(String(x).length, ...rows.map((r) => r[i].length)))
  const format = (row) => row.map((v, i) => String(v).padStart(widths[i])).join(' ')
  return [
    'Field chart: north is up. Column numbers are x, row numbers are z.',
    '. grass, = plank, ~ gap, d dirt, # rock, H pedestal; ^n height; ? unseen. + marks every legal go destination.',
    '@ you; E or T and a number: jersey; E* or T*: flag. Items separated by / occupy one cell.',
    ...(o.ladderEnabled || o.tiles.some((t) => t.ladderSlot)
      ? [
          'b ladder bridge, s ladder step; [B] bridge slot, [C] climb slot; L loose ladder, L#n carried by jersey n, LB/LC deployed on bridge/climb slot.',
        ]
      : []),
    ...(o.self.wait ? ['Tagged: ' + o.self.wait + ' game ticks remain.'] : []),
    'z/x | ' + format(columns),
    ...rows.map((r, i) => String(zmin + i).padStart(3) + ' | ' + format(r)),
  ].join('\n')
}

// The public go list is the referee's discovery order. The first earlier,
// adjacent, climbable square is the parent actually expanded for this endpoint.
export function waypointPaths(o) {
  const height = new Map(o.tiles.map((t) => [key(t.x, t.z), t.height]))
  const previous = [{ x: o.self.x, z: o.self.z, path: [] }]
  const options = o.options.filter((c) => c.op === 'go')
  return options.map((c) => {
    const endHeight = height.get(key(c.x, c.z))
    const parent = previous.find(
      (p) =>
        Math.abs(p.x - c.x) + Math.abs(p.z - c.z) === 1 &&
        endHeight - height.get(key(p.x, p.z)) <= 1,
    )
    if (!parent) throw Error('Go menu is inconsistent with the admitted terrain')
    const path = [...parent.path, [c.x, c.z]]
    previous.push({ x: c.x, z: c.z, path })
    return { command: c, path }
  })
}
export function fieldChartWithRoutes(o) {
  const paths = waypointPaths(o)
  const rows = paths.map(
    ({ command, path }) =>
      'go ' +
      key(command.x, command.z) +
      ' | ' +
      path.map(([x, z]) => '(' + key(x, z) + ')').join(' ') +
      ' | arrival ' +
      (path.length * 0.4).toFixed(1) +
      ' s',
  )
  return [
    fieldChart(o),
    'Move previews from your current square, assuming no interruption. Each listed sequence ends at its selected waypoint within this two-second order.',
    ...rows,
  ].join('\n')
}
