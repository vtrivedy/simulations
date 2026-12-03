import { pathToFileURL } from 'node:url'
import { writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { renderPOV } from '../../pov.js'
import { encodePNG } from '../../png.js'
import { observation } from './fixture.mjs'
const hash = (buf) => createHash('sha256').update(buf).digest('hex')
function difference(a, b) {
  let n = 0
  for (let i = 0; i < a.pixels.length; i += 4)
    if (
      a.pixels[i] !== b.pixels[i] ||
      a.pixels[i + 1] !== b.pixels[i + 1] ||
      a.pixels[i + 2] !== b.pixels[i + 2]
    )
      n++
  return n
}
function swap() {
  const o = observation()
  o.players[2] = { ...o.players[2], team: 0, id: 2 }
  const first = renderPOV(o)
  ;[o.players[1].id, o.players[2].id] = [o.players[2].id, o.players[1].id]
  const second = renderPOV(o)
  return {
    pixelsChanged: difference(first, second),
    firstSha256: hash(encodePNG(first)),
    secondSha256: hash(encodePNG(second)),
  }
}
function cover() {
  let o = observation()
  o.players = [o.self, { ...o.players[2], x: 6, z: 5 }]
  o.tiles.find((t) => t.x === 5 && t.z === 5).height = 3
  const first = renderPOV(o)
  o.players = [o.self]
  const second = renderPOV(o)
  return { pixelsChanged: difference(first, second) }
}
function nearWall() {
  const o = observation()
  o.players = [o.self]
  const noWall = renderPOV(o)
  const wall = o.tiles.find((t) => t.x === 3 && t.z === 6)
  wall.height = 3
  wall.kind = 'rock'
  const withWall = renderPOV(o)
  // Row near bottom at screen-right intersects the adjacent wall. Compare full image and probe.
  let expectedWallPixels = 0,
    missingWallPixels = 0,
    wrongWallFacePixels = 0
  const scale = 160 / Math.tan((Math.PI * 48) / 180),
    sin = Math.sin(0.19),
    cos = Math.cos(0.19)
  for (let y = 0; y < 200; y++)
    for (let x = 0; x < 320; x++) {
      const vertical = (100 - y - 0.5) / scale
      const dir = [vertical * sin + cos, vertical * cos - sin, (x + 0.5 - 160) / scale]
      const intervals = [
        [3, 4, 3.5],
        [-0.48, 3, 1.55],
        [6, 7, 5.5],
      ].map(([lo, hi, at], i) => [(lo - at) / dir[i], (hi - at) / dir[i]].sort((a, b) => a - b))
      const entry = Math.max(0.1, ...intervals.map(([a]) => a)),
        exit = Math.min(...intervals.map(([, b]) => b))
      if (entry >= exit) continue
      expectedWallPixels++
      const i = (y * 320 + x) * 4
      // This camera can reach the block only through its z=6 face.
      const expectedR = Math.round(
        Math.round(120 * (0.97 - ((3 * 79 + 6 * 17) % 7) * 0.012)) * 0.78,
      )
      if (withWall.pixels[i] !== expectedR) wrongWallFacePixels++
      if (
        noWall.pixels[i] === withWall.pixels[i] &&
        noWall.pixels[i + 1] === withWall.pixels[i + 1] &&
        noWall.pixels[i + 2] === withWall.pixels[i + 2]
      )
        missingWallPixels++
    }
  return {
    expectedWallPixels,
    missingWallPixels,
    wrongWallFacePixels,
    pixelsChanged: difference(noWall, withWall),
    cornerPixelRGB: [...withWall.pixels.slice(4 * (160 * 320 + 315), 4 * (160 * 320 + 315) + 3)],
  }
}
export function cameraChecks() {
  return { swap: swap(), cover: cover(), nearWall: nearWall() }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const stage = process.argv[2]
  if (!stage || !/^[a-z0-9-]+$/.test(stage)) throw Error('Specify an evidence label')
  const out = { stage, ...cameraChecks() }
  console.log(out)
  await writeFile(
    new URL('./camera-' + stage + '.json', import.meta.url),
    JSON.stringify(out, null, 2) + '\n',
  )
}
