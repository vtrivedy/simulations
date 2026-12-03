import { createMatch, advance, observe } from './engine.js'
import { policy } from './policy.js'
import { writeFileSync } from 'node:fs'
let best
for (let seed = 0; seed < 256 && !best; seed++) {
  const s = createMatch(seed)
  let m = s.players.map(() => ({}))
  const visits = []
  while (!s.done) {
    const obs = s.players.map((p) => observe(s, p.id)),
      as = obs.map((o) => policy(o, m[o.id]))
    for (const o of obs) {
      const a = as[o.id],
        w = a.memory.watched
      if (
        o.id % 6 === 0 &&
        w &&
        w.tick < s.tick &&
        a.command.op === 'go' &&
        !o.inbox.some((v) => v.text.startsWith('Carrier at'))
      ) {
        const no = policy(o, { ...m[o.id], watched: undefined })
        if (JSON.stringify(no.command) !== JSON.stringify(a.command))
          visits.push({
            guard: o.id,
            heard: w.tick,
            watchedLane: w.z,
            patrol: s.tick,
            homeOrder: no.command,
            order: a.command,
          })
      }
      const d = a.memory.detour
      if (!d || d.tick !== s.tick || a.command.op !== 'go') continue
      const witness = visits.findLast(
        (v) =>
          v.guard === d.seen &&
          v.patrol < s.tick &&
          v.watchedLane === d.from &&
          s.tick - v.patrol <= 160,
      )
      if (!witness) continue
      const no = policy(
        {
          ...o,
          players: o.players.filter((p) => p.id !== d.seen),
          options: o.options.filter((c) => c.target !== d.seen),
        },
        m[o.id],
      )
      if (JSON.stringify(no.command) !== JSON.stringify(a.command)) {
        best = {
          seed,
          ...witness,
          runner: o.id,
          replan: s.tick,
          from: d.from,
          to: d.lane,
          command: a.command,
          withoutGuard: no.command,
        }
        break
      }
    }
    if (best) break
    advance(s, as)
    m = as.map((a) => a.memory)
  }
}
if (!best) throw Error('No counterplay sequence found')
writeFileSync(
  new URL('./evidence/counterplay.json', import.meta.url),
  JSON.stringify(best, null, 2) + '\n',
)
console.log(JSON.stringify(best))
