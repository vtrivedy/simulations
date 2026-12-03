import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CodexJsonClient } from '../../../../../packages/harness/src/codex-client.ts'
import { lunaPrompt } from '../../luna.js'
const field = process.argv[2],
  journal = resolve(process.argv[3]),
  root = resolve(journal, '..')
if (!['before', 'after'].includes(field)) throw Error('Choose before or after')
const calls = (await readFile(journal, 'utf8')).trim().split('\n').map(JSON.parse)
const cases = [
  [120, 10],
  [120, 2],
  [120, 3],
  [80, 0],
  [80, 6],
  [40, 8],
]
const prompts = []
for (const [tick, id] of cases) {
  const row = calls.find((a) => a.tick === tick && a.id === id)
  if (!row) throw Error('missing pilot sample')
  const o = row.observation,
    [dx, dz] = { E: [1, 0], N: [0, -1], S: [0, 1], W: [-1, 0] }[o.self.facing]
  const at = (x, z) => o.tiles.find((t) => t.x === x && t.z === z)?.kind ?? 'unknown'
  const expected = { standingOn: at(o.self.x, o.self.z), ahead: at(o.self.x + dx, o.self.z + dz) }
  const prior =
    field === 'before' ? row.prompt : lunaPrompt(o, row.priorMemory, { spatialReadout: true })
  const prompt =
    prior.split('Choose by option number.')[0] +
    '\nMap reading calibration. Report the terrain material you are standing on, and the material exactly one step ahead in your facing direction. Use unknown for unseen/out-of-map. Do not select an action. Return JSON.'
  const choices = ['grass', 'plank', 'void', 'dirt', 'rock', 'home', 'unknown'],
    shape = { type: 'string', enum: choices }
  const client = new CodexJsonClient({
    model: 'gpt-6-luna',
    codexBin: fileURLToPath(new URL('../../subscription-codex.sh', import.meta.url)),
    maxRetries: 1,
    extraArgs: [
      '-c',
      'features.shell_tool=false',
      '-c',
      'features.multi_agent=false',
      '--image=' + resolve(root, row.image.path),
    ],
  })
  prompts.push(async () => {
    const res = await client.callStructured({
      prompt,
      jsonSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['standingOn', 'ahead'],
        properties: { standingOn: shape, ahead: shape },
      },
    })
    return {
      tick,
      id,
      signature: row.signature,
      imageSha256: row.image.sha256,
      expected,
      received: res.value,
      ok: res.ok,
      attempts: res.attempts,
      usage: res.usage,
    }
  })
}
let data = []
for (let i = 0; i < prompts.length; i += 3)
  data.push(...(await Promise.all(prompts.slice(i, i + 3).map((f) => f()))))
await writeFile(
  new URL('./field-' + field + '.json', import.meta.url),
  JSON.stringify(data, null, 2) + '\n',
)
console.log(data.map((r) => ({ id: r.id, t: r.tick, expected: r.expected, received: r.received })))
