import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
const directories = process.argv.slice(2)
if (!directories.length) throw Error('Pass one or more recorded match directories')
const read = (p) => JSON.parse(gunzipSync(readFileSync(p)))
const data = directories.map((dir) => {
  const game = read(join(dir, 'match.json.gz')),
    final = read(join(dir, 'checkpoint.gz')).state
  const events = {},
    commands = {}
  let calls = 0,
    messages = 0,
    goDistance = 0
  for (const e of final.events) events[e.type] = (events[e.type] ?? 0) + 1
  for (const turn of game.turns)
    for (const o of turn.observations) {
      const a = turn.actions[o.id],
        c = a.command
      calls++
      messages += Number(!!a.message.trim())
      commands[c.op] = (commands[c.op] ?? 0) + 1
      if (c.op === 'go') goDistance += Math.abs(o.self.x - c.x) + Math.abs(o.self.z - c.z)
    }
  let native
  const path = join(dir, 'minecraft-session-0.gz')
  if (existsSync(path)) {
    const sess = read(path)
    assert.equal(new Set(sess.profiles.map((p) => p.entityId)).size, 12)
    assert.ok(
      sess.profiles.every(
        (p) =>
          p.clockChecks === game.turns.length &&
          p.positionChecks === game.turns.length &&
          p.replies === game.turns.length,
      ),
    )
    native = { ids: sess.profiles.map((p) => p.entityId), checksPerSeat: game.turns.length }
  }
  return {
    seed: game.seed,
    source: game.source,
    transport: game.transport ?? 'direct',
    detailedRules: game.settings?.detailedRules ?? false,
    score: game.final.score,
    tick: game.final.tick,
    calls,
    messages,
    commands,
    meanGoWaypointManhattanDistance: goDistance / commands.go,
    events,
    native,
    possessions: final.events.filter((e) =>
      ['steal', 'handoff', 'drop', 'capture'].includes(e.type),
    ),
  }
})
writeFileSync(
  new URL('./evidence/model-matches.json', import.meta.url),
  JSON.stringify(data, null, 2) + '\n',
)
console.log(data.map(({ possessions, ...entry }) => entry))
