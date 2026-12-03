export const VERSION = '1.16.5'
export const FLOOR = 50
export const FINISH = 24
export const TEAMS = ['Ember', 'Tide', 'Lime', 'Violet']
export const COLORS = ['#fb7151', '#55bfe5', '#b6db59', '#b79af3']
export const SEATS = Array.from({ length: 12 }, (_, i) => ({
  id: i,
  team: Math.floor(i / 3),
  slot: i % 3,
  name: TEAMS[Math.floor(i / 3)] + ((i % 3) + 1),
}))
export const BAYS = [
  [4, 7],
  [11, 15],
  [19, 22],
]
export const LANES = [1, 5, 9]
export const PIECES = {
  bridge: {
    label: 'Plank bridge',
    block: 'oak_planks',
    offsets: [
      [0, 0],
      [1, 0],
      [2, 0],
    ],
  },
  crossbar: {
    label: 'Crosswalk',
    block: 'birch_planks',
    offsets: [
      [0, -1],
      [0, 0],
      [0, 1],
    ],
  },
  island: {
    label: 'Island',
    block: 'mossy_stone_bricks',
    offsets: [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ],
  },
  ice: {
    label: 'Ice strip',
    block: 'packed_ice',
    offsets: [
      [0, 0],
      [1, 0],
      [2, 0],
    ],
  },
  hurdle: { label: 'Hurdle', block: 'orange_concrete', offsets: [[0, 0]] },
  crumble: {
    label: 'Crumbling bridge',
    block: 'yellow_terracotta',
    offsets: [
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
    ],
  },
}
export const key = (x, z) => x + ',' + z
export function safeLane(seed, bay) {
  return (seed + bay) % 2 ? 9 : 1
}
export function makeCourse(seed) {
  const tiles = new Map()
  for (let x = 0; x <= 26; x++) {
    const bay = BAYS.findIndex(([a, b]) => x >= a && x <= b)
    for (let z = 0; z <= 10; z++) {
      if (bay >= 0 && Math.abs(z - safeLane(seed, bay)) > 1) continue
      let kind = bay >= 0 ? 'walk' : 'deck'
      if (x === FINISH) kind = 'finish'
      if (x === 2) kind = 'start'
      tiles.set(key(x, z), { x, z, kind, height: 0 })
    }
  }
  return tiles
}
export function placement(course, piece, x, z) {
  if (!Object.hasOwn(PIECES, piece) || !Number.isInteger(x) || !Number.isInteger(z)) return null
  const cells = PIECES[piece].offsets.map(([dx, dz]) => ({
    x: x + dx,
    z: z + dz,
    kind: piece,
    height: 0,
  }))
  for (const tile of cells) {
    const inside = BAYS.some(([lo, hi]) => tile.x >= lo && tile.x <= hi)
    const existing = course.get(key(tile.x, tile.z))
    if (!inside || tile.z < 0 || tile.z > 10) return null
    if (piece === 'hurdle') {
      if (!existing || existing.height || existing.kind === 'crumble') return null
      tile.height = 1
    } else if (existing) return null
  }
  return cells
}
export function builderFor(team, round) {
  return team * 3 + ((round - 1) % 3)
}
export function score(results) {
  const award = TEAMS.map(() => 0)
  if (results.every((result) => result === 'finish')) return award
  results.forEach((result, id) => {
    if (result === 'finish') award[SEATS[id].team]++
  })
  return award
}
export function startPosition(id) {
  return { x: 1.3 + (id % 3) * 0.52, y: FLOOR + 1, z: 1.25 + Math.floor(id / 3) * 2.5 }
}
export function laneTaken(points, bay) {
  const [lo, hi] = BAYS[bay]
  const crossing = points.find((p) => p[0] >= (lo + hi + 1) / 2)
  if (!crossing) return null
  return LANES.reduce((a, b) =>
    Math.abs(crossing[2] - (a + 0.5)) < Math.abs(crossing[2] - (b + 0.5)) ? a : b,
  )
}
export function legalMoves(course) {
  const moves = []
  for (const [lo, hi] of BAYS)
    for (let x = lo; x <= hi; x++)
      for (let z = 0; z <= 10; z++) {
        for (const piece of Object.keys(PIECES))
          if (placement(course, piece, x, z)) moves.push({ piece, x, z })
      }
  return moves
}
