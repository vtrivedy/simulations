import { CodexJsonClient } from '../../../../../packages/harness/src/codex-client.ts'
import { renderPOV } from '../../pov.js'
import { encodePNG } from '../../png.js'
import { observation } from './fixture.mjs'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
const name = process.argv[2],
  image = name !== 'blind',
  obs = observation({ mirror: name === 'left' })
const path = fileURLToPath(new URL('./' + name + '.png', import.meta.url))
const pixels = renderPOV(obs)
const buf = encodePNG(pixels)
if (image) await writeFile(path, buf)
const client = new CodexJsonClient({
  model: 'gpt-6-luna',
  maxRetries: 0,
  extraArgs: [
    '-c',
    'features.shell_tool=false',
    '-c',
    'features.multi_agent=false',
    ...(image ? ['--image=' + path] : []),
  ],
})
const prompt =
  'Look at the provided 3D image. Is the blue-shirted player on screen-left or screen-right relative to the red-shirted player? When no image is attached say unavailable. Do not use tools.'
const out = await client.callStructured({
  prompt,
  jsonSchema: {
    type: 'object',
    properties: { answer: { type: 'string', enum: ['left', 'right', 'unavailable'] } },
    required: ['answer'],
    additionalProperties: false,
  },
})
const row = {
  name,
  prompt,
  argcImage: image ? 1 : 0,
  imageSha256: image ? createHash('sha256').update(buf).digest('hex') : null,
  expected: image ? name : 'unavailable',
  answer: out.value?.answer,
  ok: out.ok,
  attempts: out.attempts,
  usage: out.usage,
  latencyMs: out.latencyMs,
  error: out.error,
}
await writeFile(
  fileURLToPath(new URL('./canary-' + name + '.json', import.meta.url)),
  JSON.stringify(row, null, 2) + '\n',
)
console.log(row)
