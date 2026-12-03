// Read paths and orders from a recording. Only a player's own observation proves a sighting.
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { pathToFileURL } from 'node:url'
import { indexReplay } from './replay-data.js'
import { nextRaids } from './next-raid.js'
import { afterScores } from './after-score.js'

const mid = 13
const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.z - b.z)
const lane = (z) => (z < 4 ? 'north' : z > 6 ? 'south' : 'center')

export function analyzePossessions(replay) {
  const tape = indexReplay(replay)
  const firstTurn = new Map(tape.turns.map((t) => [t.tick, t]))
  const crossings = []
  const approach = [null, null]
  const pending = [null, null]
  const passed = [false, false]
  const counts = {}
  const attempts = []
  let period = tape.frames[0].period ?? 1
  let eventsRead = 0
  for (const frame of tape.frames) {
    if ((frame.period ?? 1) !== period) {
      approach.fill(null)
      pending.fill(null)
      passed.fill(false)
      period = frame.period
    }
    while (eventsRead < tape.events.length && tape.events[eventsRead].tick <= frame.tick) {
      const event = tape.events[eventsRead++]
      if (event.tick <= tape.start) continue
      counts[event.type] = (counts[event.type] ?? 0) + 1
      if (['capture', 'drop', 'steal', 'return', 'intercept'].includes(event.type)) {
        const flag = ['return', 'intercept'].includes(event.type) ? event.team : 1 - event.team
        approach[flag] = null
        pending[flag] = null
        passed[flag] = false
      }
    }
    for (const flag of frame.flags) {
      if (flag.carrier === null) {
        approach[flag.team] = null
        pending[flag.team] = null
        if (!flag.flight && flag.x === flag.home[0] && flag.z === flag.home[1]) {
          pending[flag.team] = null
          passed[flag.team] = false
        }
        continue
      }
      const carrier = frame.players[flag.carrier]
      const homeward = carrier.side === 1 ? 1 : -1
      if (passed[flag.team]) continue
      if ((carrier.x - mid) * homeward < 0) {
        approach[flag.team] = carrier.id
        pending[flag.team] = null
        continue
      }
      if (approach[flag.team] !== carrier.id) {
        approach[flag.team] = null
        pending[flag.team] = null
        continue
      }
      if (carrier.x === mid) {
        if (!pending[flag.team]) pending[flag.team] = { tick: frame.tick, z: carrier.z }
        continue
      }
      const entry = pending[flag.team]
      approach[flag.team] = null
      if (!entry || (carrier.x - mid) * homeward <= 0) continue
      const observers = []
      const lower = Math.max(tape.start, entry.tick - 80)
      for (const t of tape.turns) {
        if (t.tick < lower || t.tick > frame.tick || (t.observations[0].period ?? 1) !== period)
          continue
        for (const o of t.observations.filter((o) => o.team === flag.team && !o.self.wait)) {
          const sighting = o.players.find(
            (p) => p.team === carrier.team && p.carrying === flag.team && Math.abs(p.x - mid) <= 4,
          )
          if (sighting)
            observers.push({
              tick: t.tick,
              seat: o.id,
              observedSeat: sighting.id,
              x: sighting.x,
              z: sighting.z,
              order: t.actions[o.id].command,
              message: t.actions[o.id].message,
            })
        }
      }
      crossings.push({
        period,
        team: carrier.team,
        carrier: carrier.id,
        entryTick: entry.tick,
        exitTick: frame.tick,
        lane: lane(entry.z),
        z: entry.z,
        observers,
      })
      passed[flag.team] = true
      pending[flag.team] = null
    }
  }
  const counters = [0, 1].map(() => ({
    carrierOrders: 0,
    eligibleHandoffs: 0,
    throwsAvailable: 0,
    leadAvailable: 0,
    leadWithVisibleReceiver: 0,
    contestedLead: 0,
    throwsOrdered: 0,
    ladderAvailable: 0,
    ladderOrdered: 0,
  }))
  for (const t of firstTurn.values()) {
    const active = t.observations.filter((o) => !o.self.wait)
    const occupied = new Set(active.map((o) => o.self.x + ',' + o.self.z))
    const reach = new Map(
      active.map((o) => [
        o.id,
        new Set(o.options.filter((c) => c.op === 'go').map((c) => c.x + ',' + c.z)),
      ]),
    )
    for (const o of active) {
      const c = counters[o.team]
      const cmd = t.actions[o.id].command
      if (o.options.some((a) => ['takeLadder', 'deployLadder'].includes(a.op))) c.ladderAvailable++
      if (['takeLadder', 'deployLadder'].includes(cmd.op)) c.ladderOrdered++
      if (o.self.carrying === null) continue
      c.carrierOrders++
      if (o.options.some((a) => a.op === 'pass')) c.eligibleHandoffs++
      const targets = o.options.filter((a) => a.op === 'throw')
      if (targets.length) c.throwsAvailable++
      const home = { x: o.home[0], z: o.home[1] }
      let lead = false,
        contested = false,
        visibleReceiver = false
      const relevant = []
      for (const tile of targets) {
        const key = tile.x + ',' + tile.z
        if (occupied.has(key) || distance(tile, home) >= distance(o.self, home)) continue
        const allies = active.filter(
          (a) =>
            a.team === o.team &&
            a.self.carrying === null &&
            !a.self.hasLadder &&
            reach.get(a.id).has(key),
        )
        if (!allies.length) continue
        const rivals = active.filter((a) => a.team !== o.team && reach.get(a.id).has(key))
        lead = true
        if (allies.some((a) => o.players.some((p) => p.id === a.id))) visibleReceiver = true
        if (rivals.length) contested = true
        if (cmd.op === 'throw' && tile.x === cmd.x && tile.z === cmd.z)
          relevant.push({ receivers: allies.map((a) => a.id), rivals: rivals.map((a) => a.id) })
      }
      if (lead) c.leadAvailable++
      if (visibleReceiver) c.leadWithVisibleReceiver++
      if (contested) c.contestedLead++
      if (cmd.op === 'throw') {
        c.throwsOrdered++
        attempts.push({
          period: o.period ?? 1,
          tick: t.tick,
          seat: o.id,
          command: cmd,
          inbox: o.inbox,
          message: t.actions[o.id].message,
          relevant,
        })
      }
    }
  }
  return {
    seed: replay.seed,
    source: replay.source,
    complete: replay.complete,
    start: tape.start,
    end: tape.end,
    score: replay.final.score,
    events: counts,
    measuredGroundCrossings: crossings,
    nextRaids: nextRaids(tape, crossings),
    afterScores: afterScores(tape),
    opportunities: counters,
    throws: attempts,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output] = process.argv.slice(2)
  if (!input || !output) throw Error('Usage: node possession-lines.js match.json.gz report.json')
  const data = analyzePossessions(JSON.parse(gunzipSync(readFileSync(input))))
  writeFileSync(output, JSON.stringify(data, null, 2) + '\n')
  console.log(
    JSON.stringify({
      seed: data.seed,
      score: data.score,
      events: data.events,
      crossings: data.measuredGroundCrossings.length,
    }),
  )
}
