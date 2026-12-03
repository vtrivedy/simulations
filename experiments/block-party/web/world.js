// The live arena and the self-contained replay use the same block geometry and camera.
export function createWorldView(canvas) {
  const g = canvas.getContext('2d')
  let ox = 0,
    oy = 0,
    unit = 10
  let playerBounds = []
  const palette = {
    grass: '#a1b89b',
    ladderBridge: '#c4a36b',
    ladderStep: '#cfb686',
    plank: '#cb9a65',
    dirt: '#b08d6b',
    rock: '#8b9a99',
    home: '#e8ddaf',
    deck: '#c4cec5',
    walk: '#60aa97',
    start: '#f1f2d9',
    finish: '#273d45',
    bridge: '#c68c59',
    island: '#82a765',
    crossbar: '#eac488',
    ice: '#80d9e5',
    hurdle: '#ed8850',
    crumble: '#e4af62',
  }
  const colors = ['#ef7858', '#59c2de', '#b6d865', '#b899eb']
  function tint(hex, factor) {
    const n = parseInt(hex.slice(1), 16)
    const vals = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) =>
      Math.min(255, Math.floor(c * factor)),
    )
    return 'rgb(' + vals.join(',') + ')'
  }
  function project(x, z, h) {
    return [ox + unit * (x - 0.55 * z), oy + unit * (x * 0.15 + z * 0.55 - h * 0.93)]
  }
  function polygon(points, fill, stroke) {
    g.beginPath()
    points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)))
    g.closePath()
    g.fillStyle = fill
    g.fill()
    if (stroke) {
      g.strokeStyle = stroke
      g.lineWidth = 0.7
      g.stroke()
    }
  }
  function cube(x, z, y, w, d, h, color, edge = true) {
    const a = project(x, z, y + h),
      b = project(x + w, z, y + h),
      c = project(x + w, z + d, y + h),
      e = project(x, z + d, y + h)
    polygon([b, c, project(x + w, z + d, y), project(x + w, z, y)], tint(color, 0.66))
    polygon([e, c, project(x + w, z + d, y), project(x, z + d, y)], tint(color, 0.8))
    polygon([a, b, c, e], color, edge ? '#314e4933' : null)
  }
  function background(w, h) {
    const sky = g.createLinearGradient(0, 0, 0, h)
    sky.addColorStop(0, '#94cdd6')
    sky.addColorStop(0.66, '#d5e8d7')
    sky.addColorStop(1, '#c9e5ce')
    g.fillStyle = sky
    g.fillRect(0, 0, w, h)
    g.fillStyle = '#ffdf9a'
    g.beginPath()
    g.arc(w * 0.82, h * 0.22, h * 0.105, 0, 2 * Math.PI)
    g.fill()
    for (const [x, y, sz] of [
      [0.08, 0.27, 1],
      [0.31, 0.12, 0.7],
      [0.72, 0.09, 0.6],
      [0.91, 0.37, 1.2],
      [0.51, 0.33, 0.55],
    ]) {
      g.fillStyle = '#eff4deaa'
      const k = sz * w * 0.009
      g.fillRect(x * w, y * h, 6 * k, k)
      g.fillRect(x * w + k, y * h - k, 3 * k, k)
    }
    for (let layer = 0; layer < 2; layer++) {
      g.fillStyle = ['#9dc9bd', '#87b7a6'][layer]
      g.beginPath()
      g.moveTo(0, h)
      for (let i = 0; i <= 40; i++) {
        const y =
          h * (0.63 + 0.17 * layer) +
          h * 0.14 * Math.sin(i * 0.25 + layer * 2) +
          h * 0.05 * Math.cos(i * 1.16 + layer)
        g.lineTo((w * i) / 40, y)
        g.lineTo((w * (i + 1)) / 40, y)
      }
      g.lineTo(w, h)
      g.closePath()
      g.fill()
    }
  }
  function pawn(p, color, label) {
    const [x, y, z] = p,
      foot = y - 51
    if (foot < -3) return
    cube(x - 0.2, z - 0.16, foot, 0.16, 0.3, 0.38, '#344b52', false)
    cube(x + 0.04, z - 0.16, foot, 0.16, 0.3, 0.38, '#344b52', false)
    cube(x - 0.25, z - 0.2, foot + 0.36, 0.5, 0.4, 0.58, color)
    cube(x - 0.31, z - 0.15, foot + 0.44, 0.09, 0.28, 0.38, color, false)
    cube(x + 0.22, z - 0.15, foot + 0.44, 0.1, 0.28, 0.38, color, false)
    cube(x - 0.19, z - 0.17, foot + 0.96, 0.38, 0.35, 0.35, '#f2c198')
    cube(x + 0.19, z - 0.08, foot + 1.14, 0.018, 0.052, 0.052, '#384953', false)
    cube(x + 0.19, z + 0.085, foot + 1.14, 0.018, 0.052, 0.052, '#384953', false)
    cube(x - 0.23, z - 0.22, foot + 1.28, 0.45, 0.44, 0.14, color, false)
    if (label) {
      const [px, py] = project(x, z, foot + 1.78)
      g.fillStyle = '#22373a'
      g.font = 'bold 11px Inter,Arial'
      g.textAlign = 'center'
      g.fillText(label, px, py)
    }
  }
  function flag(x, z, label) {
    cube(x, z, 0, 0.1, 0.12, 2.65, '#40585b', false)
    cube(x + 0.08, z, 2.04, 1.3, 0.09, 0.6, label === 'GOAL' ? '#ffe9a4' : '#f9f6df')
  }

  function render({
    tiles,
    broken = [],
    positions,
    labels = [],
    hoverCells = new Set(),
    paths = [],
    marker = null,
    showFlags = true,
    playerTeams = [],
    banners = [],
    ladder = null,
    tick = 0,
    focusId = null,
  }) {
    const w = canvas.clientWidth,
      h = canvas.clientHeight,
      ratio = Math.min(2, devicePixelRatio || 1)
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
      canvas.width = Math.round(w * ratio)
      canvas.height = Math.round(h * ratio)
    }
    g.setTransform(ratio, 0, 0, ratio, 0, 0)
    background(w, h)
    unit = Math.min(w / 36, h / 14.7)
    ox = (w - unit * (27 - 0.55 * 11)) * 0.5
    oy = (h - unit * (27 * 0.15 + 11 * 0.55)) * 0.5 + unit * 0.84
    const gone = new Set(broken)
    const draw = []
    const add = (depth, f) => draw.push([depth, f])
    for (const tile of tiles) {
      const { x, z, kind, height } = tile,
        k = x + ',' + z
      if (gone.has(k)) continue
      const col = kind === 'finish' && z % 2 === 0 ? '#f7edce' : palette[kind]
      add(x * 0.55 + z, () => {
        const thick = kind === 'deck' || kind === 'start' || kind === 'finish' ? 1.18 : 0.56
        cube(x, z, -thick, 1, 1, thick + height, hoverCells.has(k) ? '#ffd066' : col)
        if (kind === 'bridge' || kind === 'crossbar') {
          const a = project(x + 0.49, z, height + 0.005),
            b = project(x + 0.49, z + 1, height + 0.005)
          g.strokeStyle = '#875e46'
          g.beginPath()
          g.moveTo(...a)
          g.lineTo(...b)
          g.stroke()
        }
        if (kind === 'crumble') {
          polygon(
            [
              project(x + 0.2, z + 0.15, 0),
              project(x + 0.6, z + 0.51, 0),
              project(x + 0.37, z + 0.38, 0),
              project(x + 0.65, z + 0.9, 0),
            ],
            '#926f43',
          )
        }
      })
    }
    for (const k of hoverCells) {
      const [x, z] = k.split(',').map(Number)
      if (!tiles.some((t) => t.x === x && t.z === z))
        add(x * 0.55 + z, () => {
          g.globalAlpha = 0.73
          cube(x, z, -0.18, 1, 1, 0.18, '#ffde6c')
          g.globalAlpha = 1
        })
    }

    for (const path of paths) {
      add(100, () => {
        g.save()
        g.strokeStyle = path.color
        g.lineWidth = 2
        g.setLineDash(path.dashed ? [5, 4] : [])
        g.beginPath()
        path.points.forEach(([x, y, z], i) => {
          const point = project(x, z, y - 50.9)
          if (i) g.lineTo(...point)
          else g.moveTo(...point)
        })
        g.stroke()
        g.restore()
      })
    }
    playerBounds = []
    positions.forEach((p, id) => {
      if (!p) return
      add(p[0] * 0.55 + p[2] + 0.85, () => {
        pawn(p, colors[playerTeams[id] ?? Math.floor(id / 3)], labels[id])
        const [cx, cy] = project(p[0], p[2], p[1] - 51)
        playerBounds.push({ id, cx, cy })
      })
    })
    for (const banner of banners) {
      const carrier = banner.carrier == null ? null : positions[banner.carrier]
      if (banner.flight) {
        const f = banner.flight
        const progress = Math.max(
          0,
          Math.min(1, (tick - f.releaseTick) / (f.landTick - f.releaseTick)),
        )
        const x = f.fromX + 0.5 + (f.toX - f.fromX) * progress
        const z = f.fromZ + 0.5 + (f.toZ - f.fromZ) * progress
        const h = banner.flightY ?? 1
        const col = banner.team === 0 ? '#f75739' : '#36b0e0'
        add(99, () => {
          const target = project(f.toX + 0.5, f.toZ + 0.5, (f.toY ?? 0) + 0.12)
          const here = project(x, z, h + 0.2)
          g.save()
          g.strokeStyle = '#283c39'
          g.lineWidth = 1.5
          g.setLineDash([4, 4])
          g.beginPath()
          g.moveTo(...here)
          g.lineTo(...target)
          g.stroke()
          g.setLineDash([])
          g.strokeRect(target[0] - 3, target[1] - 3, 6, 6)
          cube(x - 0.23, z - 0.14, h, 0.56, 0.35, 0.38, col)
          g.restore()
        })
        continue
      }
      const x = carrier ? carrier[0] + 0.28 : banner.x + 0.5
      const z = carrier ? carrier[2] : banner.z + 0.5
      const h = carrier
        ? carrier[1] - 51 + 0.65
        : (tiles.find((t) => t.x === banner.x && t.z === banner.z)?.height ?? 0)
      add(x * 0.55 + z + 1.02, () => {
        cube(x, z, h, 0.1, 0.12, 1.85, '#4e473c')
        cube(x + 0.1, z, h + 1.15, 0.88, 0.12, 0.66, banner.team === 0 ? '#f75739' : '#36b0e0')
      })
    }
    if (ladder) {
      const held = ladder.mode === 'carried' ? positions[ladder.carrier] : null
      const x = held ? held[0] - 0.25 : ladder.x + 0.18
      const z = held ? held[2] + 0.2 : ladder.z + 0.12
      const floor = held
        ? held[1] - 51 + 0.18
        : (tiles.find((t) => t.x === ladder.x && t.z === ladder.z)?.height ?? 0) + 0.03
      const upright = ladder.mode === 'carried' || ladder.mode === 'climb'
      const height = ladder.mode === 'climb' ? 0.95 : 0.72
      add(x * 0.55 + z + 1.02, () => {
        const col = '#6e492b',
          rung = '#ffda84'
        if (upright) {
          for (const edge of [0, 0.52]) cube(x + edge, z, floor, 0.08, 0.12, height, col, false)
          for (const i of [0.13, 0.33, 0.53, 0.72].filter((i) => i < height))
            cube(x + 0.06, z, floor + i, 0.48, 0.13, 0.065, rung, false)
        } else {
          for (const edge of [0, 0.52]) cube(x + edge, z, floor, 0.08, 0.8, 0.09, col, false)
          for (const n of [0.08, 0.28, 0.48, 0.68])
            cube(x + 0.05, z + n, floor + 0.035, 0.5, 0.07, 0.055, rung, false)
        }
      })
    }
    if (showFlags) {
      add(2, () => flag(1, 0, 'START'))
      add(24 * 0.55, () => flag(24, 0, 'GOAL'))
    }
    draw.sort((a, b) => a[0] - b[0]).forEach(([, f]) => f())

    if (marker) {
      const { x, z, label, dashed, cells = [[0, 0]] } = marker
      g.save()
      g.strokeStyle = '#193b36'
      g.lineWidth = 2
      g.setLineDash(dashed ? [4, 3] : [])
      for (const [dx, dz] of cells) {
        const floor = tiles.find((t) => t.x === x + dx && t.z === z + dz)?.height ?? 0
        g.beginPath()
        for (const [i, [cx, cz]] of [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ].entries()) {
          const pt = project(x + dx + cx, z + dz + cz, floor + 0.04)
          if (i) g.lineTo(...pt)
          else g.moveTo(...pt)
        }
        g.closePath()
        g.stroke()
      }
      g.setLineDash([])
      const [px, py] = project(
        x + 0.5,
        z + 0.5,
        (tiles.find((t) => t.x === x && t.z === z)?.height ?? 0) + 0.08,
      )
      const top = marker.labelBelow ? Math.min(h - 8, py + 32) : Math.max(15, py - 34)
      g.beginPath()
      g.moveTo(px, py)
      g.lineTo(px, top)
      g.stroke()
      g.fillStyle = '#193b36'
      g.font = '600 11px system-ui,sans-serif'
      const width = g.measureText(label).width + 14
      const left = Math.max(2, Math.min(w - width - 2, px - width / 2))
      g.fillRect(left, top - 13, width, 19)
      g.fillStyle = 'white'
      g.textAlign = 'center'
      g.fillText(label, left + width / 2, top)
      g.restore()
    }
    const focus = focusId == null ? null : positions[focusId]
    if (focus) {
      const [x, y, z] = focus
      const [cx, cy] = project(x, z, y - 51 + 1.85)
      const label = labels[focusId]
      g.save()
      g.font = 'bold 11px Inter,Arial'
      const bw = g.measureText(label).width + 12
      g.fillStyle = '#24483e'
      g.fillRect(cx - bw / 2, cy - 15, bw, 17)
      g.beginPath()
      g.moveTo(cx - 3, cy + 2)
      g.lineTo(cx, cy + 6)
      g.lineTo(cx + 3, cy + 2)
      g.fill()
      g.textAlign = 'center'
      g.fillStyle = '#fff'
      g.fillText(label, cx, cy - 3)
      g.restore()
    }
  }
  function pointAt(e) {
    const box = canvas.getBoundingClientRect(),
      px = (e.clientX - box.left - ox) / unit,
      py = (e.clientY - box.top - oy) / unit
    const z = (py - 0.15 * px) / (0.55 + 0.15 * 0.55)
    return { x: Math.floor(px + 0.55 * z), z: Math.floor(z) }
  }

  function playerAt(event) {
    const rect = canvas.getBoundingClientRect()
    const x = event.clientX - rect.left,
      y = event.clientY - rect.top
    return playerBounds.findLast(
      (p) =>
        Math.abs(x - p.cx) <= Math.max(6, unit * 0.42) &&
        y >= p.cy - unit * 1.9 &&
        y <= p.cy + unit * 0.18,
    )?.id
  }
  return { render, pointAt, playerAt }
}
