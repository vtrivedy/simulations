import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { builderFor, score, SEATS } from './game.js'

const here = dirname(fileURLToPath(import.meta.url))
const file = resolve(
  process.env.REPLAY_PATH || resolve(here, '../../runs/block-party/playtest.json'),
)
const child = spawn(process.execPath, ['server.js', '--auto', '--study'], {
  cwd: here,
  stdio: 'inherit',
  env: {
    ...process.env,
    MC_PORT: process.env.MC_PORT || '0',
    WEB_PORT: process.env.WEB_PORT || '0',
    REPLAY_PATH: file,
  },
})
let timedOut = false
const deadline = setTimeout(() => {
  timedOut = true
  child.kill('SIGTERM')
}, 150000)
let code
try {
  ;[code] = await once(child, 'exit')
} finally {
  clearTimeout(deadline)
}
assert.equal(timedOut, false, 'Minecraft playtest exceeded its time budget')
assert.equal(code, 0, 'Minecraft playtest must complete')
const report = JSON.parse(await readFile(file, 'utf8'))
assert.equal(report.players.length, 12)
assert.equal(report.heats.length, 5)
assert.equal(new Set(report.placements.map((p) => p.id)).size, 12)
for (const move of report.placements)
  assert.equal(move.id, builderFor(SEATS[move.id].team, move.round))
const game = report.heats.filter((h) => !h.trial)
for (const heat of report.heats) {
  assert.equal(heat.results.length, 12)
  assert.ok(!heat.outcomes.includes('disconnect'))
  assert.ok(heat.frames.some((f) => f.positions.filter(Boolean).length === 12))
  assert.ok(heat.frames.some((f) => f.positions.some((p) => p && p[0] > 8)))
}
for (const heat of game) assert.deepEqual(heat.awards, score(heat.outcomes))
const [demo, a, b] = report.heats.slice(-3)
assert.equal(demo.layout, a.layout)
assert.equal(a.layout, b.layout)
assert.equal(new Set([...a.watchers, ...b.watchers]).size, 12)
const totals = { watched: 0, blind: 0 }
for (const h of [a, b]) {
  assert.equal(h.watchers.length, 6)
  for (const r of h.results) {
    if (h.watchers.includes(r.id))
      assert.notEqual(SEATS[r.id].team, SEATS[report.ghosts[SEATS[r.id].team].id].team)
    if (r.outcome === 'finish') totals[h.watchers.includes(r.id) ? 'watched' : 'blind']++
  }
}
console.log(
  JSON.stringify(
    {
      scores: report.scores,
      finishers: game.map((h) => h.outcomes.filter((o) => o === 'finish').length),
      pairedFinishes: totals,
      pairedDenominator: 12,
      layout: a.layout,
      replay: file,
    },
    null,
    2,
  ),
)
