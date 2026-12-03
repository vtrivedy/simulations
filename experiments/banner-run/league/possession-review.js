import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

const [out, ...directories] = process.argv.slice(2)
if (!out || !directories.length)
  throw Error('Pass an output file and one or more match directories')
const read = (path) => JSON.parse(gunzipSync(readFileSync(path)))
const sameTeam = (a, b) => Math.floor(a / 6) === Math.floor(b / 6)
const spot = (p) => [p.x, p.z]
const distance = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1])
const games = []
for (const dir of directories) {
  const match = read(join(dir, 'match.json.gz')),
    state = read(join(dir, 'checkpoint.gz')).state
  const spells = []
  for (const [index, g] of state.events.entries()) {
    if (!['steal', 'handoff'].includes(g.type)) continue
    const id = g.type === 'steal' ? g.actor : g.target
    const end = state.events
      .slice(index + 1)
      .find((e) => e.actor === id && ['drop', 'capture', 'handoff'].includes(e.type))
    const tag =
      end?.type === 'drop' &&
      state.events.find((e) => e.type === 'tag' && e.tick === end.tick && e.target === id)
    const endTick = end?.tick ?? state.tick
    const decisions = match.turns
      .filter(
        (t) => t.tick >= g.tick && t.tick < endTick && t.observations[id].self.carrying !== null,
      )
      .map((t) => {
        const o = t.observations[id],
          a = t.actions[id],
          ps = o.players.filter((v) => v.id !== id)
        const allies = t.observations
          .filter((v) => v.team === o.team && v.id !== id && !v.self.wait)
          .map((v) => ({
            id: v.id,
            distance: distance(spot(o.self), spot(v.self)),
            position: spot(v.self),
            action: t.actions[v.id].command,
            message: t.actions[v.id].message,
          }))
          .sort((a, b) => a.distance - b.distance)
        return {
          seconds: t.tick / 20,
          position: spot(o.self),
          facing: o.self.facing,
          distanceHome: distance(spot(o.self), o.home),
          fastestHomeGain: Math.max(
            0,
            ...o.options
              .filter((c) => c.op === 'go')
              .map((c) => distance(spot(o.self), o.home) - distance(spot(c), o.home)),
          ),
          visibleFoes: ps.filter((v) => v.team !== o.team).map((v) => v.id),
          passTargets: o.options.filter((c) => c.op === 'pass').map((c) => c.target),
          selected: a.command,
          message: a.message,
          privateNote: a.memory?.note,
          inbox: o.inbox,
          nearestActualAlly: allies[0],
        }
      })
    const lastOrder = match.turns.findLast((t) => t.tick < endTick)
    spells.push({
      player: id,
      team: Math.floor(id / 6),
      startType: g.type,
      pickup: g.tick / 20,
      end: endTick / 20,
      outcome: end?.type ?? 'time',
      pickupPosition: g.x === undefined ? null : spot(g),
      endPosition: end?.x === undefined ? null : spot(end),
      tagger: tag?.actor,
      tagOrder: tag ? lastOrder.actions[tag.actor].command : null,
      tagOrderAt: tag ? lastOrder.tick / 20 : null,
      carrierSawTagger: tag
        ? lastOrder.observations[id].players.some((v) => v.id === tag.actor)
        : null,
      decisions,
    })
  }
  games.push({ dir, seed: match.seed, score: match.final.score, spells })
}
writeFileSync(out, JSON.stringify(games, null, 2) + '\n')
