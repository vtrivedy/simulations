// An action-value experiment. Replay every legal order for Ember 1 at the
// contested crossing, then resample that one model without changing its input.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { advance, snapshot } from './engine.js'
import { createLunaTeam } from './luna.js'
const [run, probe, output] = process.argv.slice(2),
  id = 1
if (!output) throw Error('Pass run, sample directory and output directory')
const read = (p) => JSON.parse(gunzipSync(readFileSync(join(run, p + '.gz'))))
const { state, memory } = read('state-9'),
  turn = read('turn-9'),
  obs = turn.observations[id]
const source = JSON.parse(readFileSync(join(run, 'receipts/tick-360-seat-1.json')))
assert.equal(
  createHash('sha256').update(JSON.stringify({ state, memory })).digest('hex'),
  turn.checkpoint,
)
const outcomes = []
for (const command of obs.options) {
  const game = structuredClone(state),
    actions = structuredClone(turn.actions)
  actions[id].command = command
  advance(game, actions)
  if (JSON.stringify(command) === JSON.stringify(turn.actions[id].command))
    assert.deepEqual(game, read('state-10').state)
  outcomes.push({
    command,
    banners: game.flags.map((f) => f.carrier),
    positions: game.players.filter((p) => [1, 7].includes(p.id)).map((p) => [p.id, p.x, p.z]),
    events: game.events.slice(state.events.length),
  })
}
const rows = []
for (let batch = 0; batch < 2; batch++) {
  rows.push(
    ...(await Promise.all(
      Array.from({ length: 4 }, async (_, j) => {
        const sample = batch * 4 + j,
          runDir = join(probe, 'sample-' + sample)
        const t = await createLunaTeam({
          runDir,
          fieldControls: true,
          spatialReadout: true,
          detailedRules: true,
          reasoningEffort: 'medium',
        })
        const action = await t.decide(obs, memory[id])
        const receipt = JSON.parse(readFileSync(join(runDir, 'receipts', 'tick-360-seat-1.json')))
        assert.equal(source.signature, receipt.signature)
        return { sample, action }
      }),
    )),
  )
}
const alternate = rows.find((r) => r.action.command.op === 'tag' && r.action.command.target === 7)
const actions = structuredClone(turn.actions),
  game = structuredClone(state),
  frames = []
if (alternate) actions[id] = alternate.action
else actions[id] = { command: { op: 'tag', target: 7 }, message: '', memory: memory[id] }
advance(game, actions, (f) => frames.push(f))
assert.ok(
  game.events
    .slice(state.events.length)
    .some((e) => e.type === 'drop' && e.actor === 7 && e.tick === 361),
)
const replacement = alternate ? 'Independently resampled Luna order' : 'Analyst-selected legal tag'
if (alternate) {
  mkdirSync(probe, { recursive: true })
  writeFileSync(
    join(probe, 'continue.gz'),
    gzipSync(JSON.stringify({ state: game, memory: actions.map((a) => a.memory) })),
  )
}
const result = {
  seed: 113,
  id,
  tick: 360,
  actual: turn.actions[id].command,
  outcomes,
  samples: rows,
  alternateSource: replacement,
}
mkdirSync(output, { recursive: true })
writeFileSync(join(output, 'bridge-duel.json'), JSON.stringify(result, null, 2) + '\n')
writeFileSync(
  join(output, 'bridge-duel-branch.json.gz'),
  gzipSync(
    JSON.stringify({
      version: 1,
      source: 'Decision fork',
      seed: 113,
      initial: snapshot(state),
      startTick: 360,
      final: snapshot(game),
      complete: false,
      treatment: replacement + ' for Ember 1, other 11 original decisions held fixed',
      turns: [
        {
          tick: 360,
          observations: turn.observations,
          actions,
          frames,
          checkpoint: turn.checkpoint,
        },
      ],
    }),
  ),
)
