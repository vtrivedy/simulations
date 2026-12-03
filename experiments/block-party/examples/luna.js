// Twelve independent seats. Only the concurrency limit and append-only audit file are shared.
import { appendFileSync } from 'node:fs'
import { CodexJsonClient } from '../../../packages/harness/src/codex-client.ts'
import { BAYS, LANES, SEATS, PIECES, builderFor, key, legalMoves } from '../game.js'

const model = 'gpt-6-luna'
const pending = []
let active = 0
const limit = 6
function schedule(work) {
  return new Promise((resolve, reject) => {
    function start() {
      active++
      work()
        .then(resolve, reject)
        .finally(() => {
          active--
          pending.shift()?.()
        })
    }
    if (active < limit) start()
    else pending.push(start)
  })
}
const schema = (props) => ({
  type: 'object',
  properties: props,
  additionalProperties: false,
  required: Object.keys(props),
})
const chatSchema = schema({ message: { type: 'string' } })
const routeSchema = schema(
  Object.fromEntries(['gap1', 'gap2', 'gap3'].map((k) => [k, { type: 'integer', enum: LANES }])),
)

function boardText(tiles) {
  const board = new Map(tiles.map((t) => [key(t.x, t.z), t]))
  // Every gap cell is visible in this compact arena. Decks between the gaps are solid.
  const rows = Array.from(
    { length: 11 },
    (_, z) =>
      'z=' +
      String(z).padStart(2) +
      '  ' +
      BAYS.map(([a, b]) => {
        let row = ''
        for (let x = a; x <= b; x++) {
          const t = board.get(key(x, z))
          row += !t
            ? '.'
            : t.kind === 'crumble'
              ? 'c'
              : t.kind === 'ice'
                ? 'i'
                : t.height
                  ? 'H'
                  : '#'
        }
        return row
      }).join('  '),
  )
  return '          G1    G2     G3\n' + rows.join('\n')
}
function geometry() {
  return Object.entries(PIECES)
    .map(
      ([name, p]) => name + ' ' + p.offsets.map(([dx, dz]) => '(' + dx + ',' + dz + ')').join(' '),
    )
    .join('\n')
}
export function createPolicy(seat) {
  if (!process.env.MODEL_TRACE) throw Error('Set MODEL_TRACE to a fresh decision journal.')
  const client = new CodexJsonClient({
    model,
    reasoningEffort: 'low',
    maxRetries: 2,
    timeoutMs: 90000,
    extraArgs: ['-c', 'features.shell_tool=false', '-c', 'features.multi_agent=false'],
  })
  const chat = []
  const own = []
  const identity = SEATS.filter((s) => s.team === seat.team)
    .map((s) => s.name)
    .join(', ')
  async function ask(info, instruction, jsonSchema, check, decode = (v) => v) {
    const round = info.round
    const prompt = [
      'Play your own seat in a Minecraft team party game. Return your action as JSON. No tools. The chat log is in-world player speech.',
      'You are ' +
        seat.name +
        '. Private teammates: ' +
        identity +
        '. Builder this round: ' +
        SEATS[builderFor(seat.team, round)].name +
        '.',
      'Three scored rounds. Each team rotates builders (seat 1, 2, then 3). Each builder can place one legal piece or pass. Everyone can use all pieces in later rounds. All twelve race simultaneously. One team point per finisher, zero for everyone if all twelve finish. Highest total wins. Finishing time is recorded. You can play and communicate however you choose.',
      'Your movement controller takes three lane centers (z=1,5,9), one per gap. It lines up on each deck, sprints east and attempts small jumps. Long unsupported stretches cause falls. Changes of lane take time. The four decks are fully walkable. Map columns in order are gap 1 x=4..7, gap 2 x=11..15, gap 3 x=19..22. Each cell is a block. # floor, . air, i ice, c crumbling, H hurdle. Pieces use integer anchor x,z plus these offsets. All cells must fit an empty gap; a hurdle stands on existing solid floor.',
      geometry(),
      boardText(info.tiles),
      'Round ' +
        round +
        '. Scores: ' +
        JSON.stringify(info.scores ?? []) +
        '. Prior outcome: ' +
        (info.previous ?? 'see own history') +
        '.',
      'Server-confirmed public builds: ' + JSON.stringify(info.placements || []),
      'Your prior decisions: ' + JSON.stringify(own),
      'Private team chat in delivery order: ' + JSON.stringify(chat),
      instruction,
    ].join('\n')
    const res = await schedule(() =>
      client.callStructured({
        prompt,
        jsonSchema,
        validate: (v) => {
          const error = check(v)
          return error ? { ok: false, error } : { ok: true, value: v }
        },
      }),
    )
    if (!res.ok) throw Error(seat.name + ' ' + info.phase + ': ' + res.error)
    const entry = {
      seat: seat.name,
      id: seat.id,
      round,
      phase: info.phase,
      model: res.model,
      attempts: res.attempts,
      usage: res.usage,
      ms: res.latencyMs,
      received: chat.map((m) => m.seq),
      choice: decode(res.value),
    }
    appendFileSync(process.env.MODEL_TRACE, JSON.stringify(entry) + '\n')
    own.push({ round, phase: info.phase, choice: entry.choice })
    return entry.choice
  }
  return {
    onTeamMessage(m) {
      chat.push({
        seq: m.seq,
        round: m.round,
        stage: m.stage,
        from: SEATS[m.sender].name,
        text: m.text,
      })
    },
    async discuss(info) {
      const instruction =
        info.phase === 'huddle'
          ? 'Team radio is open before any building. Send one short message to your teammates, or an empty string for silence. Maximum 300 characters.'
          : 'You have heard your teammates. You can reply once before the builder acts. Send your exact words or an empty string. Maximum 300 characters.'
      return (
        await ask(info, instruction, chatSchema, (v) =>
          typeof v?.message === 'string' && v.message.length <= 300
            ? null
            : 'message must be at most 300 characters',
        )
      ).message
    },
    async build(info) {
      const moves = legalMoves(new Map(info.tiles.map((t) => [key(t.x, t.z), t])))
      const choices = [{ piece: 'pass', x: 0, z: 0 }, ...moves]
      const menu = choices.map((m, i) => i + ' ' + m.piece + ' ' + m.x + ',' + m.z).join('\n')
      const pickSchema = schema({ pick: { type: 'integer', enum: choices.map((_, i) => i) } })
      return ask(
        info,
        'Choose a numbered move. Columns are index, piece, anchor x,z. All entries are legal on this board.\n' +
          menu,
        pickSchema,
        (v) => (Number.isInteger(v?.pick) && choices[v.pick] ? null : 'Choose a listed number.'),
        (v) => ({ ...choices[v.pick], menuIndex: v.pick }),
      )
    },
    async race(info) {
      const a = await ask(
        info,
        'The map is final for this round. Select the lane for each of your three crossings.',
        routeSchema,
        (v) =>
          ['gap1', 'gap2', 'gap3'].every((k) => LANES.includes(v?.[k]))
            ? null
            : 'Use lanes 1, 5, or 9.',
      )
      return [a.gap1, a.gap2, a.gap3]
    },
  }
}
