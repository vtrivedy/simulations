// Run from the game directory with POLICY_MODULE=./examples/ollama.js.
import { appendFileSync } from 'node:fs'
import { BAYS, LANES, legalMoves, key, laneTaken } from '../game.js'

export function createPolicy(seat) {
  if (seat.name !== (process.env.MODEL_SEAT || 'Ember1')) return undefined
  const model = process.env.OLLAMA_MODEL || 'qwen2.5:0.5b'
  const address = process.env.OLLAMA_URL || 'http://127.0.0.1:11434'
  async function decide(phase, round, prompt, schema) {
    const start = Date.now()
    const response = await fetch(new URL('/api/chat', address), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        model,
        stream: false,
        format: schema,
        options: { temperature: 0, num_predict: 64 },
        messages: [
          {
            role: 'system',
            content:
              'You play for ' +
              seat.name +
              ' in a Minecraft obstacle race. A finish gives your team one point unless all twelve finish. Pick a legal move. Respond only with the requested JSON.',
          },
          { role: 'user', content: prompt },
        ],
      }),
    })
    if (!response.ok) throw Error('Ollama returned ' + response.status)
    const body = await response.json()
    const choice = JSON.parse(body.message.content)
    if (process.env.MODEL_TRACE)
      appendFileSync(
        process.env.MODEL_TRACE,
        JSON.stringify({
          model,
          seat: seat.name,
          phase,
          round,
          ms: Date.now() - start,
          prompt,
          choice,
        }) + '\n',
      )
    return choice
  }
  const integer = (choices) => ({ type: 'integer', enum: choices })
  function describe(tiles) {
    const board = new Map(tiles.map((t) => [key(t.x, t.z), t]))
    return BAYS.map(([a, b], i) => {
      const options = LANES.map((z) => {
        let line = ''
        for (let x = a; x <= b; x++) {
          const tile = board.get(key(x, z))
          line += !tile ? '_' : tile.height ? 'H' : tile.kind === 'crumble' ? 'C' : '#'
        }
        return 'lane ' + z + ' ' + line
      })
      return 'Gap ' + (i + 1) + ': ' + options.join(', ')
    }).join('\n')
  }
  return {
    async build(info) {
      const all = legalMoves(new Map(info.tiles.map((t) => [key(t.x, t.z), t])))
      const preferred = all.filter((m) => LANES.includes(m.z))
      // Give each piece and gap a representative legal option within the prompt budget.
      const choices = [
        ...new Map(
          preferred.map((m) => [
            m.piece + ':' + BAYS.findIndex(([a, b]) => m.x >= a && m.x <= b),
            m,
          ]),
        ).values(),
      ]
      if (!choices.length) return
      const choicesText = choices
        .map((m, i) => i + ' ' + m.piece + ' at x' + m.x + ' lane ' + m.z)
        .join('\n')
      const prompt =
        describe(info.tiles) +
        '\n# floor, _ gap, H hurdle, C crumbling. Choose an addition for your team.\n' +
        choicesText
      const answer = await decide('build', info.round, prompt, {
        type: 'object',
        properties: { index: integer(choices.map((_, i) => i)) },
        required: ['index'],
      })
      return choices[answer.index]
    },
    async race(info) {
      const ghost = info.ghost
        ? 'An opponent finished using ' +
          BAYS.map((_, i) => laneTaken(info.ghost.points, i)).join(', ') +
          '.'
        : ''
      const prompt =
        describe(info.tiles) +
        '\n# floor, _ gap, H hurdle, C crumbling. Long gaps cause falls. Pick one lane per gap, in order. Previous result: ' +
        (info.previous || 'first race') +
        '. ' +
        ghost
      const props = Object.fromEntries(['first', 'second', 'third'].map((n) => [n, integer(LANES)]))
      const a = await decide('race', info.round, prompt, {
        type: 'object',
        properties: props,
        required: Object.keys(props),
      })
      return [a.first, a.second, a.third]
    },
  }
}
