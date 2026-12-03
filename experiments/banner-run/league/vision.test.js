import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { renderPOV } from './pov.js'
import { encodePNG } from './png.js'
import { adjacentTerrain } from './luna.js'
import { cameraChecks } from './evidence/vision/check-camera.mjs'
import { observation } from './evidence/vision/fixture.mjs'

test('visible jersey IDs differ, wall hides the pawn, near camera wall fills the right pixels', () => {
  const { swap, cover, nearWall } = cameraChecks()
  assert.ok(swap.pixelsChanged >= 1)
  assert.equal(cover.pixelsChanged, 0)
  assert.equal(nearWall.expectedWallPixels, 3705)
  assert.equal(nearWall.wrongWallFacePixels, 0)
  assert.equal(nearWall.missingWallPixels, 0)
})

test('opponents behind the viewer and flags behind a wall leave no visible pixels', () => {
  const o = observation({ facing: 'W' })
  const withPlayers = renderPOV(o).pixels
  o.players = [o.self]
  assert.deepEqual(renderPOV(o).pixels, withPlayers)
  o.self.facing = 'E'
  o.tiles.find((t) => t.x === 5 && t.z === 5).height = 3
  const withoutFlag = renderPOV(o).pixels
  o.flags = [{ team: 1, x: 6, z: 5, carrier: null }]
  assert.deepEqual(renderPOV(o).pixels, withoutFlag)
})

test('portable replay encoder reproduces the exact PNG on the archived model call', () => {
  const root = new URL('./evidence/vision/smoke/', import.meta.url)
  const row = JSON.parse(readFileSync(new URL('decisions.jsonl', root), 'utf8').trim())
  assert.deepEqual(
    encodePNG(renderPOV(row.observation)),
    readFileSync(new URL(row.image.path, root)),
  )
})

test('egocentric terrain rotates with the seat and only exposes admitted squares', () => {
  const o = observation()
  o.tiles = o.tiles.filter(
    (t) => (t.x === o.self.x && t.z === o.self.z) || (t.x === 4 && t.z === 5),
  )
  for (const [dir, key] of [
    ['E', 'ahead'],
    ['S', 'left'],
    ['W', 'behind'],
    ['N', 'right'],
  ]) {
    o.self.facing = dir
    const samples = adjacentTerrain(o)
    assert.deepEqual(samples[key], { x: 4, z: 5, kind: 'grass', height: 0 })
    assert.equal(Object.values(samples).filter((t) => t.kind === 'unknown').length, 3)
  }
})
