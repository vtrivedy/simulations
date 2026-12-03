// A controlled two-second possession, once per architecture and draw.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { CodexJsonClient } from '../../../packages/harness/src/codex-client.ts'
import { advance } from './engine.js'
import { controlName } from './field-controls.js'
import { createLunaTeam, lunaPrompt } from './luna.js'
import { encodePNG } from './png.js'
import { renderPOV } from './pov.js'

const [src, n, side, draws, dest] = process.argv.slice(2)
if (
  !dest ||
  !['0', '1'].includes(side) ||
  !Number.isInteger(+n) ||
  !Number.isInteger(+draws) ||
  +draws < 1
)
  throw Error('Usage: node team-decision-study.js run-dir turn team draws output-dir')
const out = resolve(dest),
  read = (p) => JSON.parse(gunzipSync(readFileSync(join(src, p))))
mkdirSync(out, { recursive: true })
const saved = read('state-' + n + '.gz')
const turn = read('turn-' + n + '.gz')
const ids = turn.observations.filter((o) => o.team === +side).map((o) => o.id)
const settings = {
  fieldControls: true,
  detailedRules: true,
  spatialReadout: true,
  reasoningEffort: 'medium',
}
const hash = (x) => createHash('sha256').update(x).digest('hex')
const put = (path, obj) => {
  writeFileSync(path + '.tmp', JSON.stringify(obj, null, 2) + '\n')
  renameSync(path + '.tmp', path)
}
const decisions = ids.map((id) => {
  const obs = turn.observations[id]
  const prior = saved.memory[id] || { id, note: '', recent: [] }
  const image = encodePNG(renderPOV(obs))
  const path = join(out, 'seat-' + id + '.png')
  writeFileSync(path, image)
  return {
    id,
    path,
    imageDigest: hash(image),
    observation: obs,
    prior,
    prompt: lunaPrompt(obs, prior, settings),
  }
})
const keys = ids.map((id) => 'seat' + id)
const schema = {
  type: 'object',
  additionalProperties: false,
  required: keys,
  properties: Object.fromEntries(
    decisions.map((d, i) => [
      keys[i],
      {
        type: 'object',
        additionalProperties: false,
        required: ['pick', 'message', 'note'],
        properties: {
          pick: { type: 'string', enum: d.observation.options.map(controlName) },
          message: { type: 'string' },
          note: { type: 'string' },
        },
      },
    ]),
  ),
}
const prompt = [
  'You control these six jerseys together in a Minecraft team sport. Deliver one simultaneous order per jersey. Each section below is the private brief for that jersey and the images are in the same order. You may pool what these teammates can see. Opponents have separate controllers. Use only the listed literal orders. Each message can have 240 characters and each note 360. Return the required team JSON.',
  ...decisions.map((d) => 'Jersey ' + d.id + '\n' + d.prompt),
].join('\n\n')
const credit = 4096
const signature = hash(
  JSON.stringify([
    turn.checkpoint,
    decisions.map((d) => d.imageDigest),
    prompt,
    schema,
    settings,
    credit,
  ]),
)
const receipt = join(out, 'inputs.json')
if (existsSync(receipt))
  assert.equal(
    JSON.parse(readFileSync(receipt)).signature,
    signature,
    'Output belongs to other inputs',
  )
put(receipt, { signature, tick: turn.tick, team: +side, credit, prompt, schema, decisions })
function resolveActual(choices) {
  const s = structuredClone(saved.state)
  const actions = structuredClone(turn.actions)
  ids.forEach((id, i) => (actions[id] = choices[i]))
  const first = s.events.length
  advance(s, actions)
  return {
    score: s.score,
    events: s.events.slice(first),
    flags: s.flags,
    locations: ids.map((id) => [s.players[id].x, s.players[id].z]),
  }
}
const original = resolveActual(ids.map((id) => turn.actions[id]))
assert.deepEqual(original.score, turn.frames.at(-1).score)
assert.deepEqual(original.flags, turn.frames.at(-1).flags)
async function independent(dir) {
  const team = await createLunaTeam({ runDir: dir, concurrency: 6, ...settings })
  const actions = await Promise.all(decisions.map((d) => team.decide(d.observation, d.prior)))
  const rows = decisions.map((d) =>
    JSON.parse(
      readFileSync(join(dir, 'receipts', 'tick-' + turn.tick + '-seat-' + d.id + '.json')),
    ),
  )
  return {
    actions,
    usage: rows.reduce((n, r) => n + r.usage.outputTokens, 0),
    inputTokens: rows.reduce((n, r) => n + r.usage.inputTokens, 0),
    calls: rows.reduce((n, r) => n + r.attempts, 0),
  }
}
async function centralized(dir) {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'receipt.json')
  let res
  if (existsSync(path)) {
    res = JSON.parse(readFileSync(path))
    assert.equal(res.signature, signature)
  } else {
    const client = new CodexJsonClient({
      model: 'gpt-6-luna',
      reasoningEffort: 'medium',
      timeoutMs: 120000,
      codexBin: fileURLToPath(new URL('./subscription-codex.sh', import.meta.url)),
      extraArgs: [
        '-c',
        'features.shell_tool=false',
        '-c',
        'features.multi_agent=false',
        ...decisions.map((d) => '--image=' + d.path),
      ],
    })
    res = await client.callStructured({
      prompt,
      jsonSchema: schema,
      validate: (v) => {
        const ok = decisions.every((d, i) => {
          const a = v?.[keys[i]]
          return (
            a &&
            d.observation.options.some((opt) => controlName(opt) === a.pick) &&
            typeof a.message === 'string' &&
            a.message.length <= 240 &&
            typeof a.note === 'string' &&
            a.note.length <= 360
          )
        })
        return ok ? { ok, value: v } : { ok: false, error: 'A team order was invalid.' }
      },
    })
    if (!res.ok || !res.usage.outputTokens) throw Error(res.error || 'Missing inference')
    put(path, { signature, ...res })
  }
  return {
    usage: res.usage.outputTokens,
    inputTokens: res.usage.inputTokens,
    calls: res.attempts,
    actions: decisions.map((d, i) => {
      const a = res.value[keys[i]]
      return {
        command: d.observation.options.find((c) => controlName(c) === a.pick),
        message: a.message,
        memory: a.note,
      }
    }),
  }
}
const summary = {
  signature,
  seed: saved.state.seed,
  tick: turn.tick,
  team: +side,
  outputCreditPerTeamTurn: credit,
  original,
  trials: [],
}
for (let i = 0; i < +draws; i++) {
  const conditions = i % 2 ? ['centralized', 'independent'] : ['independent', 'centralized']
  for (const kind of conditions) {
    const dir = join(out, 'draw-' + i + '-' + kind)
    const sample = await (kind === 'centralized' ? centralized(dir) : independent(dir))
    const inBudget = sample.usage <= credit
    summary.trials.push({
      draw: i,
      kind,
      ...sample,
      inBudget,
      outcome: inBudget ? resolveActual(sample.actions) : null,
    })
    put(join(out, 'study.json'), summary)
    console.log(JSON.stringify({ draw: i, kind, usage: sample.usage, inBudget }))
  }
}
