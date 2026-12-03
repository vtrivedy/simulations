// Frozen-input test at the actual runner's first switch away from lane 7.
// The probe changes terrain only. Game decisions in the main match are never replaced.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { createLunaTeam } from './luna.js'
import { observe, WIDTH, advance } from './engine.js'
const [dir, probeDir, out] = process.argv.slice(2)
if (!out) throw Error('Usage: node crossing-probe.js full-run probe-dir result.json')
const unzip = (p) => JSON.parse(gunzipSync(readFileSync(p)))
const saved = unzip(join(dir, 'state-7.gz')),
  turn = unzip(join(dir, 'turn-7.gz')),
  id = 7
const control = observe(saved.state, id)
assert.deepEqual(control, turn.observations[id])
const changed = structuredClone(saved.state)
const edits = [12, 13, 14].map((x) => {
  const t = changed.tiles[7 * WIDTH + x]
  assert.equal(t.kind, 'void')
  t.kind = 'plank'
  t.height = 0
  return [x, 7]
})
const opened = observe(changed, id)
assert.deepEqual(control.inbox, opened.inbox)
assert.deepEqual(control.players, opened.players)
assert.deepEqual(control.self, opened.self)
const originalReceipt = JSON.parse(readFileSync(join(dir, 'receipts', 'tick-280-seat-7.json')))
const trials = []
for (let pair = 0; pair < 6; pair++) {
  const arms = pair % 2 ? ['opened', 'recorded'] : ['recorded', 'opened']
  trials.push(
    ...(await Promise.all(
      arms.map(async (arm) => {
        const runDir = join(probeDir, 'pair-' + pair + '-' + arm)
        const team = await createLunaTeam({
          runDir,
          spatialReadout: true,
          detailedRules: true,
          fieldControls: true,
          reasoningEffort: 'medium',
        })
        const a = await team.decide(arm === 'recorded' ? control : opened, saved.memory[id])
        const r = JSON.parse(readFileSync(join(runDir, 'receipts', 'tick-280-seat-7.json')))
        if (arm === 'recorded') assert.equal(r.signature, originalReceipt.signature)
        return {
          pair,
          arm,
          command: a.command,
          message: a.message,
          note: a.memory.note,
          image: r.image.sha256,
        }
      }),
    )),
  )
}
// Was the teammate's block physically necessary for the actual 18 s order?
// Roll the recorded 8 s decision with and without that build. At the later
// crossing use each resulting tile in the same pre-order geometry.
const build = unzip(join(dir, 'state-4.gz')),
  buildTurn = unzip(join(dir, 'turn-4.gz'))
assert.deepEqual(buildTurn.actions[9].command, { op: 'place', x: 13, z: 9 })
const noBuild = structuredClone(build.state),
  cmds = structuredClone(buildTurn.actions)
cmds[9].command = { op: 'wait' }
advance(noBuild, cmds)
const crossing = unzip(join(dir, 'state-9.gz')),
  recorded = unzip(join(dir, 'turn-9.gz')).actions[id].command
const cell = 9 * WIDTH + 13
assert.equal(crossing.state.tiles[cell].kind, 'plank')
assert.equal(noBuild.tiles[cell].kind, 'void')
const hasOrder = (s) =>
  observe(s, id).options.some((o) => JSON.stringify(o) === JSON.stringify(recorded))
assert.ok(hasOrder(crossing.state))
const terrainOnly = structuredClone(crossing.state)
terrainOnly.tiles[cell] = noBuild.tiles[cell]
const material = {
  tick: 360,
  command: recorded,
  availableWithPlank: true,
  availableWithoutPlank: hasOrder(terrainOnly),
}
writeFileSync(
  out,
  JSON.stringify(
    { seed: 113, tick: 280, id, edits, original: turn.actions[id], trials, material },
    null,
    2,
  ) + '\n',
)
