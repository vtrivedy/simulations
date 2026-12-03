// One image-conditioned Codex subscription call per seat decision. Histories are arguments,
// so cloning the match and twelve returned memory objects also clones the policy inputs.
import { mkdir, readFile, writeFile, rename, appendFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CodexJsonClient } from '../../../packages/harness/src/codex-client.ts'
import { controlName, compass, fieldMenu } from './field-controls.js'
import { renderPOV } from './pov.js'
import { encodePNG } from './png.js'

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const model = 'gpt-6-luna'
const cli = fileURLToPath(new URL('./subscription-codex.sh', import.meta.url))
const teamNames = ['Ember', 'Tide']
const heading = { N: 'decreasing z', S: 'increasing z', E: 'increasing x', W: 'decreasing x' }
const responseSchema = {
  type: 'object',
  additionalProperties: false,
  properties: { pick: { type: 'integer' }, message: { type: 'string' }, note: { type: 'string' } },
  required: ['pick', 'message', 'note'],
}
const key = (x, z) => x + ',' + z

function localMap(obs) {
  if (!obs.tiles.length) return 'No blocks in sight.'
  const xs = obs.tiles.map((t) => t.x),
    zs = obs.tiles.map((t) => t.z)
  const lo = Math.min(...xs),
    hi = Math.max(...xs),
    base = Math.min(...zs),
    top = Math.max(...zs)
  const tiles = new Map(obs.tiles.map((t) => [key(t.x, t.z), t]))
  const symbols = { grass: '.', plank: '=', void: '~', dirt: 'd', rock: '#', home: 'H' }
  const rows = []
  for (let z = base; z <= top; z++) {
    let row = ''
    for (let x = lo; x <= hi; x++) {
      const t = tiles.get(key(x, z))
      row += t ? (symbols[t.kind] ?? '?') : ' '
    }
    rows.push(z.toString().padStart(2) + ' ' + row)
  }
  return (
    'x increases across each row (' +
    lo +
    '..' +
    hi +
    '); z is the number at left. Blank unseen; . grass, = planks, ~ gap, d diggable, # rock, H pedestal.\n' +
    rows.join('\n')
  )
}

function normalizeMemory(id, memory) {
  if (!memory || typeof memory === 'string') return { id, note: memory ?? '', recent: [] }
  if (memory.id !== id || !Array.isArray(memory.recent) || typeof memory.note !== 'string')
    throw Error('Unexpected private memory owner for seat ' + id)
  return memory
}

// All samples below come from the seat's admitted tiles. A masked square stays unknown.
export function adjacentTerrain(obs) {
  const { x, z, facing } = obs.self
  const [dx, dz] = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] }[facing]
  function sample(x, z) {
    const tile = obs.tiles.find((t) => t.x === x && t.z === z)
    return tile ? { x, z, kind: tile.kind, height: tile.height } : { x, z, kind: 'unknown' }
  }
  return {
    standing: sample(x, z),
    ahead: sample(x + dx, z + dz),
    right: sample(x - dz, z + dx),
    behind: sample(x - dx, z - dz),
    left: sample(x + dz, z - dx),
  }
}
export function lunaPrompt(
  obs,
  prior,
  { spatialReadout = false, detailedRules = false, fieldControls = false } = {},
) {
  const self = obs.self
  const writing = obs.phase === 'halftime-writing'
  const rows = obs.options
    .map(
      (o, i) =>
        i + ' ' + o.op + ' ' + (o.x !== undefined ? key(o.x, o.z) : (o.target ?? o.dir ?? '')),
    )
    .join('\n')
  return [
    'Play Minecraft capture the banner as exactly one player. Return one decision in JSON. No tools. Teammates speak through the radio.',
    'Your team is ' +
      teamNames[obs.team] +
      '. You are seat ' +
      obs.id +
      '. Ember has seats 0–5, Tide 6–11. ' +
      (obs.period
        ? 'Highest total captures across both halves wins. At halftime the teams switch ends, bodies and banners reset, planks refill, and field edits stay.'
        : 'First to 3 captures wins; otherwise higher score when the match clock expires.') +
      ' Take the opposing banner and bring it to your own pedestal. Your team can score with its own banner away.',
    'Every decision, all players commit together and the world advances up to 40 ticks (2 game seconds). One legal physical command and one optional team message. The radio arrives at the NEXT decision. Private note persists for your seat. Facts can change between sightings.',
    'Touching an enemy banner takes it; reaching home with it scores. A defending team may tag an opponent in its own half, dropping a carried banner. Recovering your own dropped banner returns it. The pass action hands a carried banner to an eligible teammate. Place or dig to change a nearby block. Terrain edits persist. Choose your own tactics.',
    ...(detailedRules
      ? [
          'The two HOME coordinates are public landmarks. Your scoring tile is (' +
            obs.home +
            '). Their starting pedestal is (' +
            obs.enemyHome +
            '). The banner can move away from its pedestal. A sighting includes its current position.',
          'A go waypoint can cover up to FIVE blocks during this order. Running one block uses 0.4 seconds and the player then stands still for the rest of the two seconds. Physical tags require the defender to choose a visible target and close to one block while that target is inside the defender’s half. An opponent targeted now might move away. Bodies can share a tile. Look changes facing and spends this turn. Passing to an adjacent teammate acts on the first tick. A build or dig finishes at the end of the turn. A tag takes the runner out for two seconds; a dropped banner can be picked up by another attacker or returned by a defender. Each player starts with two planks' +
            (obs.period ? ' per half.' : ' for the entire match.'),
        ]
      : []),
    'The attached image is your current first-person view. The numbers on players are seat IDs. Warm shirts are Ember, blue shirts are Tide. Your facing ' +
      self.facing +
      ' points toward ' +
      heading[self.facing] +
      '. The second representation below describes admitted visible objects.',
    JSON.stringify({
      tick: obs.tick,
      secondsLeft: obs.timeLeft,
      score: obs.score,
      id: obs.id,
      self,
      home: obs.home,
      enemyHome: obs.enemyHome,
      visiblePlayers: obs.players,
      visibleFlags: obs.flags,
      inbox: obs.inbox,
      privateMemory: prior,
      ...(obs.period ? { period: obs.period, halfTimeLeft: obs.halfTimeLeft } : {}),
      ...(obs.halftime ? { halftime: obs.halftime } : {}),
      ...(obs.ladderEnabled
        ? {
            visibleLadder: obs.ladder ?? null,
            visibleLadderSlots: obs.tiles
              .filter((t) => t.ladderSlot)
              .map(({ x, z, ladderSlot }) => ({ x, z, ladderSlot })),
          }
        : {}),
    }),
    localMap(obs),
    ...(spatialReadout
      ? [
          'Your immediate surroundings relative to your facing: ' +
            JSON.stringify(adjacentTerrain(obs)),
        ]
      : []),
    ...(obs.contest
      ? [obs.contest.rules, 'Current contact: ' + JSON.stringify(obs.contest.contact)]
      : []),
    ...(obs.leadPass
      ? [
            'Throw sends a carried banner to a visible solid tile two to ' + (obs.throwRange === 6 ? 'six' : 'four') + ' grid steps away. You stand still. Release follows the first movement step; landing is at the end of this order. A tag before release drops the banner. An owner on the landing square returns it; otherwise an eligible teammate there catches it, otherwise it lands loose. A teammate who catches on your scoring pedestal scores at landing. An empty pedestal earns no point. A flight still airborne at the half or final horn expires there. You cannot recover your own throw through the next order.',
        ]
      : []),
    ...(obs.ladderEnabled
      ? [
          'One shared folding ladder can be picked up next to it or on its square while it is unoccupied. Carry it to a marked adjacent bridge or climb slot and deploy it. Taking and deploying each spend one order. An installed ladder is available to either team. A player cannot carry a ladder and a banner together.',
        ]
      : []),
    ...(writing
      ? [
          'HALFTIME. The field and clock are paused. All twelve players write independently before any roster announcement. Return broadcast (at most 240 characters of optional team radio) and fieldNote (at most 72 characters of optional free text for the shared team field note). Nonempty entries share 240 characters of card space. Empty strings are allowed. These are your only outputs; there is no movement order during the pause.',
        ]
      : fieldControls
        ? [
            compass(obs),
            'Choose a literal control from this list. Brackets give the displacement and are not part of the control name.',
            fieldMenu(obs),
            'pick is the exact control name. message is optional team radio, maximum 240 characters. note is your private memory, maximum 360 characters. You and your teammates choose your own plan and when to change it.',
          ]
        : [
            'Choose by option number. The go command moves toward the listed tile. Look changes your heading.\n' +
              rows,
            'pick must be a listed number. message may be empty, maximum 240 characters. note is your updated private memory, maximum 360 characters.',
          ]),
  ].join('\n')
}

export async function createLunaTeam({
  runDir,
  concurrency = 6,
  timeoutMs = 90000,
  maxRetries = 2,
  spatialReadout = false,
  detailedRules = false,
  fieldControls = false,
  reasoningEffort = 'low',
  formatPrompt = lunaPrompt,
  observationPanel,
} = {}) {
  if (!runDir) throw Error('Give the Luna team its own runDir')
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 12)
    throw Error('Concurrency must be between 1 and 12')
  try {
    execFileSync(cli, ['login', 'status'], { stdio: 'pipe' })
  } catch {
    throw Error('Codex subscription login is unavailable')
  }
  const root = resolve(runDir),
    journals = { play: join(root, 'decisions.jsonl'), half: join(root, 'halftime-decisions.jsonl') }
  await mkdir(join(root, 'images'), { recursive: true })
  await mkdir(join(root, 'receipts'), { recursive: true })
  const inFlight = new Map(),
    inbox = []
  let active = 0,
    journalTail = Promise.resolve()
  const published = new Set()
  for (const journal of Object.values(journals)) {
    try {
      for (const l of (await readFile(journal, 'utf8')).trim().split('\n').filter(Boolean)) {
        const r = JSON.parse(l)
        if (r.ok) published.add(r.signature)
      }
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  function publish(r, phase) {
    if (r.ok && published.has(r.signature)) return Promise.resolve()
    if (r.ok) published.add(r.signature)
    journalTail = journalTail.then(() => appendFile(journals[phase], JSON.stringify(r) + '\n'))
    return journalTail
  }
  async function queued(task) {
    if (active >= concurrency) await new Promise((resolve) => inbox.push(resolve))
    else active++
    try {
      return await task()
    } finally {
      if (inbox.length) inbox.shift()()
      else active--
    }
  }
  async function decide(obs, memory) {
    const prior = normalizeMemory(obs.id, memory)
    const writing = obs.phase === 'halftime-writing',
      phase = writing ? 'half' : 'play',
      prefix = writing ? 'halftime-' : ''
    const stamp = 'tick-' + obs.tick + '-seat-' + obs.id,
      flight = prefix + stamp
    if (inFlight.has(flight)) throw Error('Duplicate concurrent seat decision ' + stamp)
    inFlight.set(flight, true)
    try {
      return await queued(async () => {
        const pixels = renderPOV(obs),
          bytes = encodePNG(pixels),
          path = prefix + 'images/' + stamp + '.png'
        const image = {
          path,
          sha256: hash(bytes),
          width: pixels.width,
          height: pixels.height,
          format: 'png',
        }
        const basePrompt = formatPrompt(obs, prior, { spatialReadout, detailedRules, fieldControls })
        const prompt = observationPanel ? basePrompt + '\n' + observationPanel(obs) : basePrompt,
          signature = hash(JSON.stringify([model, obs, prompt, image.sha256]))
        if (writing)
          await Promise.all(
            ['halftime-images', 'halftime-receipts'].map((d) =>
              mkdir(join(root, d), { recursive: true }),
            ),
          )
        const receipt = join(root, prefix + 'receipts', stamp + '.json'),
          fullPath = join(root, path)
        let cached
        try {
          cached = JSON.parse(await readFile(receipt, 'utf8'))
        } catch (e) {
          if (e.code !== 'ENOENT') throw e
        }
        if (cached) {
          if (
            cached.signature !== signature ||
            cached.reasoningEffort !== reasoningEffort ||
            hash(await readFile(fullPath)) !== image.sha256
          )
            throw Error('Different input at ' + stamp + '; use a separate runDir for a match fork')
          await publish(cached, phase)
          return cached.action
        }
        await writeFile(fullPath + '.tmp', bytes)
        await rename(fullPath + '.tmp', fullPath)
        const client = new CodexJsonClient({
          model,
          reasoningEffort,
          maxRetries,
          timeoutMs,
          codexBin: cli,
          extraArgs: [
            '-c',
            'features.shell_tool=false',
            '-c',
            'features.multi_agent=false',
            '--image=' + fullPath,
          ],
        })
        const choices = fieldControls ? obs.options.map(controlName) : obs.options.map((_, i) => i)
        const schema = writing
          ? {
              type: 'object',
              additionalProperties: false,
              required: ['broadcast', 'fieldNote'],
              properties: { broadcast: { type: 'string' }, fieldNote: { type: 'string' } },
            }
          : {
              ...responseSchema,
              properties: {
                ...responseSchema.properties,
                pick: { type: fieldControls ? 'string' : 'integer', enum: choices },
              },
            }
        const res = await client.callStructured({
          prompt,
          jsonSchema: schema,
          validate: (value) => {
            if (writing)
              return typeof value?.broadcast === 'string' &&
                value.broadcast.length <= 240 &&
                typeof value?.fieldNote === 'string' &&
                value.fieldNote.length <= 72
                ? { ok: true, value }
                : {
                    ok: false,
                    error:
                      'Respect the 240 character broadcast and 72 character field note limits.',
                  }
            const good =
              choices.includes(value?.pick) &&
              typeof value.message === 'string' &&
              value.message.length <= 240 &&
              typeof value.note === 'string' &&
              value.note.length <= 360
            return good
              ? { ok: true, value }
              : {
                  ok: false,
                  error: 'Choose a listed index and stay within the message and note limits.',
                }
          },
        })
        const row = {
          tick: obs.tick,
          ...(writing ? { phase: 'halftime-writing' } : {}),
          id: obs.id,
          team: obs.team,
          signature,
          ok: res.ok && res.usage.outputTokens > 0,
          model: res.model,
          reasoningEffort: res.reasoningEffort,
          requestTimeoutMs: timeoutMs,
          spatialReadout,
          detailedRules,
          fieldControls,
          latencyMs: res.latencyMs,
          attempts: res.attempts,
          usage: res.usage,
          image,
          imageArgument: '--image=' + path,
          observation: obs,
          priorMemory: prior,
          prompt,
          ...(res.acceptedPrompt ? { acceptedPrompt: res.acceptedPrompt } : {}),
          response: res.value,
          error: res.error,
        }
        if (!row.ok) {
          await publish(row, phase)
          throw Error('Luna ' + stamp + ': ' + (res.error || 'missing token usage'))
        }
        if (writing) row.action = { broadcast: res.value.broadcast, fieldNote: res.value.fieldNote }
        else {
          const { pick, message, note } = res.value,
            command = obs.options[choices.indexOf(pick)]
          const recent = [...prior.recent, { tick: obs.tick, command, message }].slice(-3)
          row.action = { command, message, memory: { id: obs.id, note, recent } }
        }
        await writeFile(receipt + '.tmp', JSON.stringify(row))
        await rename(receipt + '.tmp', receipt)
        await publish(row, phase)
        return row.action
      })
    } finally {
      inFlight.delete(flight)
    }
  }
  async function decideAll(observations, memories = []) {
    if (
      observations.length !== 12 ||
      observations.some((o, i) => o.id !== i || o.tick !== observations[0].tick)
    )
      throw Error('Expected twelve simultaneous seat snapshots in ID order')
    if (memories.length !== 0 && memories.length !== 12)
      throw Error('Expected twelve separate seat memories')
    const batch = await Promise.allSettled(observations.map((o, i) => decide(o, memories[i])))
    const failed = batch.find((r) => r.status === 'rejected')
    if (failed) throw failed.reason
    return batch.map((r) => r.value)
  }
  return { decide, decideAll }
}
