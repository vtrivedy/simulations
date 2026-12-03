// Pure perspective rasterizer. Both browser replay and the model adapter call this function
// with the same admitted observation. Unknown terrain is fog, including the hidden tile map.
const HEADINGS = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] }
const TEAM = [
  [216, 75, 44],
  [44, 126, 192],
]
const FLOOR = {
  grass: [111, 163, 88],
  plank: [185, 137, 78],
  dirt: [147, 111, 70],
  rock: [120, 132, 135],
  home: [222, 206, 152],
  ladderBridge: [151, 106, 53],
  ladderStep: [151, 106, 53],
}
const DIGITS = [
  ['111', '101', '101', '101', '111'],
  ['010', '110', '010', '010', '111'],
  ['111', '001', '111', '100', '111'],
  ['111', '001', '111', '001', '111'],
  ['101', '101', '111', '001', '001'],
  ['111', '100', '111', '001', '111'],
  ['111', '100', '111', '101', '111'],
  ['111', '001', '010', '010', '010'],
  ['111', '101', '111', '101', '111'],
  ['111', '101', '111', '001', '111'],
]
const NEAR = 0.1
const PITCH = 0.19
const COS = Math.cos(PITCH),
  SIN = Math.sin(PITCH)
const FACES = [
  [4, 5, 6, 7],
  [0, 1, 5, 4],
  [3, 7, 6, 2],
  [0, 4, 7, 3],
  [1, 2, 6, 5],
]
const LIGHT = [1, 0.78, 0.9, 0.68, 0.84]
const shade = (c, k) => c.map((x) => Math.min(255, Math.round(x * k)))
const edge = (a, b, x, y) => (x - a[0]) * (b[1] - a[1]) - (y - a[1]) * (b[0] - a[0])

export function renderPOV(obs, { width = 320, height = 200 } = {}) {
  const pixels = new Uint8ClampedArray(width * height * 4)
  const depth = new Float32Array(width * height)
  const [dx, dz] = HEADINGS[obs.self.facing] ?? HEADINGS.E
  const ex = obs.self.x + 0.5,
    ez = obs.self.z + 0.5,
    ey = obs.self.y + 1.55
  const scale = (width * 0.5) / Math.tan((Math.PI * 48) / 180)
  for (let y = 0; y < height; y++) {
    const t = y / height,
      fog = y > height / 2 - scale * Math.tan(PITCH)
    const c = fog
      ? [135, 151, 145]
      : [Math.round(124 + 53 * t), Math.round(177 + 34 * t), Math.round(199 + 11 * t)]
    for (let x = 0; x < width; x++) pixels.set([...c, 255], 4 * (y * width + x))
  }
  function camera(x, y, z) {
    const a = x - ex,
      b = z - ez,
      v = y - ey,
      f = a * dx + b * dz
    return [-a * dz + b * dx, v * COS + f * SIN, f * COS - v * SIN]
  }
  const project = (p) => [
    width / 2 + (p[0] * scale) / p[2],
    height / 2 - (p[1] * scale) / p[2],
    1 / p[2],
  ]
  function triangle(a, b, c, color) {
    const area = edge(a, b, c[0], c[1])
    if (Math.abs(area) < 0.001) return
    const minX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))),
      maxX = Math.min(width - 1, Math.ceil(Math.max(a[0], b[0], c[0])))
    const minY = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))),
      maxY = Math.min(height - 1, Math.ceil(Math.max(a[1], b[1], c[1])))
    for (let y = minY; y <= maxY; y++)
      for (let x = minX; x <= maxX; x++) {
        const u = edge(b, c, x + 0.5, y + 0.5) / area,
          v = edge(c, a, x + 0.5, y + 0.5) / area,
          w = 1 - u - v
        if (Math.min(u, v, w) < -0.000001) continue
        const iz = u * a[2] + v * b[2] + w * c[2],
          i = y * width + x
        if (iz <= depth[i]) continue
        depth[i] = iz
        const j = 4 * i
        pixels[j] = color[0]
        pixels[j + 1] = color[1]
        pixels[j + 2] = color[2]
      }
  }
  function face(vertices, color) {
    const clipped = []
    let a = vertices.at(-1)
    for (const b of vertices) {
      if (a[2] < NEAR !== b[2] < NEAR) {
        const u = (NEAR - a[2]) / (b[2] - a[2])
        clipped.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, NEAR])
      }
      if (b[2] >= NEAR) clipped.push(b)
      a = b
    }
    const q = clipped.map(project)
    for (let i = 1; i < q.length - 1; i++) triangle(q[0], q[i], q[i + 1], color)
  }
  function box(x, y, z, w, h, d, color) {
    const points = [
      [x, y, z],
      [x + w, y, z],
      [x + w, y, z + d],
      [x, y, z + d],
      [x, y + h, z],
      [x + w, y + h, z],
      [x + w, y + h, z + d],
      [x, y + h, z + d],
    ].map((p) => camera(...p))
    if (points.every((p) => p[2] < NEAR)) return
    FACES.forEach((indices, i) =>
      face(
        indices.map((k) => points[k]),
        shade(color, LIGHT[i]),
      ),
    )
  }
  function ladder(x, y, z, length = 0.76) {
    const rail = [211, 163, 82],
      rung = [237, 192, 108]
    for (const a of [-0.17, 0.13]) box(x + a, y, z - length / 2, 0.04, 0.055, length, rail)
    for (let i = 0; i < 4; i++)
      box(
        x - 0.16,
        y + 0.01,
        z - length / 2 + 0.05 + (i * (length - 0.14)) / 3,
        0.31,
        0.06,
        0.04,
        rung,
      )
  }
  const tops = new Map()
  for (const t of obs.tiles) {
    if (t.kind === 'void') continue
    const top = t.height
    tops.set(t.x + ',' + t.z, top)
    const v = ((t.x * 79 + t.z * 17) % 7) * 0.012
    box(t.x, -0.48, t.z, 1, top + 0.48, 1, shade(FLOOR[t.kind] ?? FLOOR.grass, 0.97 - v))
    if (t.kind === 'ladderStep' || t.kind === 'ladderBridge')
      ladder(t.x + 0.5, top + 0.012, t.z + 0.5, 0.98)
  }
  for (const p of obs.players) {
    if (p.id === obs.id || p.wait > 0) continue
    const x = p.x + 0.5,
      z = p.z + 0.5,
      y = p.y,
      shirt = TEAM[p.team]
    box(x - 0.23, y, z - 0.15, 0.2, 0.52, 0.3, [58, 65, 64])
    box(x + 0.03, y, z - 0.15, 0.2, 0.52, 0.3, [58, 65, 64])
    box(x - 0.34, y + 0.52, z - 0.19, 0.68, 0.7, 0.38, shirt)
    box(x - 0.2, y + 1.22, z - 0.2, 0.4, 0.43, 0.4, [202, 159, 115])
    box(x - 0.22, y + 1.58, z - 0.22, 0.44, 0.12, 0.44, shirt)
  }
  if (obs.ladder?.mode === 'loose') {
    const l = obs.ladder
    ladder(l.x + 0.5, (tops.get(l.x + ',' + l.z) ?? 0) + 0.03, l.z + 0.5)
  }
  const holder = obs.players.find((a) => a.hasLadder)
  if (holder && holder.id !== obs.id) {
    const [hx,hz]=HEADINGS[holder.facing]
    const piece=(r,y,w,h,c)=>{
      const x=holder.x+.5-hz*r+hx*.13,z=holder.z+.5+hx*r+hz*.13
      const wx=hx?.04:w,wz=hx?w:.04
      box(x-wx/2,holder.y+y,z-wz/2,wx,h,wz,c)
    }
    for(const r of [.34,.54])piece(r,.62,.03,.62,[211,163,82])
    for(const y of [.69,.90,1.11])piece(.44,y,.22,.04,[237,192,108])
  }
  for (const flag of obs.flags) {
    if (flag.carrier === obs.id) continue
    const carrier = obs.players.find((p) => p.id === flag.carrier)
    const x = (carrier?.x ?? flag.x) + 0.5,
      z = (carrier?.z ?? flag.z) + 0.5
    const y = flag.flightY ?? (carrier ? carrier.y + 1.4 : (tops.get(flag.x + ',' + flag.z) ?? 0))
    box(x - 0.035, y, z - 0.035, 0.07, 1, 0.07, [73, 65, 45])
    box(x - dz * 0.23 - 0.24, y + 0.55, z + dx * 0.23 - 0.24, 0.48, 0.41, 0.48, TEAM[flag.team])
  }
  for (const p of obs.players) {
    if (p.id === obs.id || p.wait > 0) continue
    const c = camera(p.x + 0.5, p.y + 1.98, p.z + 0.5)
    if (c[2] < NEAR) continue
    const [sx, sy, iz] = project(c),
      unit = Math.max(1, Math.min(3, Math.round(scale * iz * 0.075)))
    const digits = String(p.id)
      .split('')
      .map((n) => DIGITS[Number(n)])
    const w = (digits.length * 4 + 1) * unit,
      h = 7 * unit,
      left = Math.round(sx - w / 2),
      top = Math.round(sy - h / 2)
    for (let y = Math.max(0, top); y < Math.min(height, top + h); y++)
      for (let x = Math.max(0, left); x < Math.min(width, left + w); x++) {
        const i = y * width + x
        if (iz <= depth[i]) continue
        const gx = Math.floor((x - left) / unit) - 1,
          gy = Math.floor((y - top) / unit) - 1
        const on = gx >= 0 && gy >= 0 && gy < 5 && digits[Math.floor(gx / 4)]?.[gy][gx % 4] === '1'
        const rgb = on ? [255, 255, 245] : [43, 53, 51]
        pixels.set(rgb, i * 4)
        depth[i] = iz
      }
  }
  if(obs.self.hasLadder){
    // View-relative rails occupy the hand position as the camera turns.
    const handBox=(right,forward,y,w,h,d,color)=>{
      const x=ex-dz*right+dx*forward,z=ez+dx*right+dz*forward
      const wx=dx?d:w,wz=dx?w:d
      box(x-wx/2,ey+y,z-wz/2,wx,h,wz,color)
    }
    for(const r of [.29,.44])handBox(r,.65,-.5,.025,.51,.035,[197,149,73])
    for(const y of [-.42,-.28,-.14])handBox(.365,.64,y,.15,.024,.035,[236,190,103])
  }
  return { width, height, pixels }
}
