// Evidence of a shared coordinate. Intent and causation require the original radio and a fork.
export function namedCells(message) {
  const cells = new Set()
  const add = (x, z) => {
    if (x >= 0 && x < 27 && z >= 0 && z < 11) cells.add(x + ',' + z)
  }
  for (const m of message.matchAll(
    /(?<![\w.\-])(?:x\s*[:=]?\s*)?(\d{1,2})\s*,\s*(?:z\s*[:=]?\s*)?(\d{1,2})(?!\d|\.\d)/gi,
  ))
    add(Number(m[1]), Number(m[2]))
  for (const m of message.matchAll(/\bx\s*[:=]?\s*(\d{1,2})\s+z\s*[:=]?\s*(\d{1,2})\b/gi))
    add(Number(m[1]), Number(m[2]))
  return cells
}
const actions = {
  go: ['ran to', null],
  place: ['placed a plank at', 'place'],
  dig: ['dug at', 'dig'],
  throw: ['threw to', 'throw'],
  takeLadder: ['picked up the ladder at', 'ladder_take'],
  deployLadder: ['deployed the ladder at', 'ladder_deploy'],
}
const name = (id) => (id < 6 ? 'Ember ' : 'Tide ') + id

export function radioPlays(data) {
  const result = []
  for (const turn of data.turns) {
    for (const o of turn.observations) {
      const command = turn.actions[o.id].command
      if (!Object.hasOwn(actions, command.op) || o.self.wait) continue
      const cell = command.x + ',' + command.z
      const [verb, event] = actions[command.op]
      const named = o.inbox.filter(
        (m) => m.from !== o.id && Math.floor(m.from / 6) === o.team && namedCells(m.text).has(cell),
      )
      if (!named.length) continue
      let actual
      if (event) {
        actual = turn.frames
          .flatMap((f) => f.events)
          .find(
            (e) =>
              e.tick > turn.tick &&
              e.type === event &&
              e.actor === o.id &&
              e.x === command.x &&
              e.z === command.z,
          )
      } else {
        // Stop at the first tag so a later respawn cannot masquerade as the requested run.
        for (const f of turn.frames) {
          if (f.period !== undefined && f.period !== o.period) break
          if (f.events.some((e) => e.tick > turn.tick && e.type === 'tag' && e.target === o.id))
            break
          const p = f.players[o.id]
          if (
            !p.wait &&
            p.x === command.x &&
            p.z === command.z &&
            (p.x !== o.self.x || p.z !== o.self.z)
          ) {
            actual = f
            break
          }
        }
      }
      if (!actual) continue
      for (const m of named)
        result.push({
          tick: turn.tick,
          seat: o.id,
          sender: m.from,
          sentTick: m.tick,
          phase: m.phase ?? 'play',
          message: m.text,
          command,
          physicalTick: actual.tick,
          kind: command.op,
          label: name(m.from) + ' named (' + cell + '). ' + name(o.id) + ' ' + verb + ' that tile.',
        })
    }
  }
  return result
}
