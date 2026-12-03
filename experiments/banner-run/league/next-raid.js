import { seatName, turnAt, worldAt } from './replay-data.js'

const near = (p, q) => Math.abs(p.x - q.x) + Math.abs(p.z - q.z)
const shortEvent = ({ type, tick, actor }) => ({ type, tick, actor })

export function nextRaidMoments(raids) {
  const moments = []
  for (const raid of raids) {
    if (!raid.previousCrossing || !raid.nextPickup) continue
    const sighting = raid.seenByCarrier[0]
    const witness = raid.directWitnesses.find(w => w.seat === sighting?.witness) ?? raid.directWitnesses[0]
    if (witness) moments.push({
      tick: witness.tick, seat: witness.seat,
      label: seatName(witness.seat) + ' sees the scoring carrier at the crossing',
    })
    if (sighting) moments.push({
      tick: sighting.tick, seat: sighting.seat,
      label: 'Next raid · ' + seatName(sighting.seat) + ' sees ' + seatName(sighting.witness) + ' at the previous crossing',
    })
    if (raid.nextCrossing) moments.push({
      tick: raid.nextCrossing.tick, seat: raid.nextCrossing.seat,
      label: 'Next raid · ' + seatName(raid.nextCrossing.seat) + ' takes ' +
        (raid.nextCrossing.z === raid.previousCrossing.z ? 'the same crossing' : 'a different crossing'),
    })
  }
  return moments
}

// The unit is one score and the scoring side's next pickup during that half.
// Every score gets a row, even when there is no later raid or nobody saw the route.
export function nextRaids(tape, crossings) {
  const events = tape.events.filter((e) => e.tick > tape.start && e.tick <= tape.end)
  return events
    .filter((e) => e.type === 'capture')
    .map((score) => {
      const attacking = score.team,
        defending = 1 - attacking
      const horn =
        events.find((e) => e.type === 'halftime' && e.tick >= score.tick)?.tick ?? Infinity
      const startOfHalf =
        events.filter((e) => e.type === 'halftime' && e.tick < score.tick).at(-1)?.tick ??
        tape.start
      const previousPickup = events
        .filter(
          (e) =>
            e.type === 'steal' &&
            e.team === attacking &&
            e.tick >= startOfHalf &&
            e.tick <= score.tick,
        )
        .at(-1)
      const previous =
        previousPickup &&
        crossings.findLast(
          (c) =>
            c.team === attacking && c.entryTick >= previousPickup.tick && c.exitTick <= score.tick,
        )
      const next = events.find(
        (e) => e.type === 'steal' && e.team === attacking && e.tick > score.tick && e.tick < horn,
      )
      const result = {
        scoringTeam: attacking,
        score: shortEvent(score),
        previousPickup: previousPickup?.tick ?? null,
        previousCrossing: previous
          ? { seat: previous.carrier, z: previous.z, tick: previous.entryTick }
          : null,
        nextPickup: next ? shortEvent(next) : null,
        nextOutcome: null,
        nextCrossing: null,
        directWitnesses: [],
        coverage: [],
        seenByCarrier: [],
      }
      if (next) {
        const end = events
          .slice(events.indexOf(next) + 1)
          .find(
            (e) =>
              e.type === 'halftime' ||
              (e.team === attacking && ['steal', 'capture', 'drop'].includes(e.type)) ||
              (e.team === defending && ['return', 'intercept'].includes(e.type)),
          )
        const until = Math.min(end?.tick ?? tape.end, horn, tape.end)
        result.nextOutcome = end
          ? shortEvent(end)
          : { type: tape.data.complete ? 'full_time' : 'end_of_clip', tick: until }
        const crossing = crossings.find(
          (c) => c.team === attacking && c.entryTick >= next.tick && c.exitTick <= until,
        )
        if (crossing)
          result.nextCrossing = { seat: crossing.carrier, z: crossing.z, tick: crossing.entryTick }
      }
      if (!previous) return result
      const homes = turnAt(tape, previous.entryTick).observations[previous.carrier]
      const center = (homes.home[0] + homes.enemyHome[0]) / 2
      const defensiveHome = homes.enemyHome[0]
      const bank = { x: center + Math.sign(defensiveHome - center), z: previous.z }
      const witnesses = new Map()
      for (const o of previous.observers) {
        if (
          o.tick >= previous.entryTick - 40 &&
          o.observedSeat === previous.carrier &&
          o.z === previous.z &&
          Math.abs(o.x - center) <= 1
        )
          witnesses.set(o.seat, {
            seat: o.seat,
            tick: o.tick,
            carrier: o.observedSeat,
            position: [o.x, o.z],
          })
      }
      result.directWitnesses = [...witnesses.values()]
      if (!next || !witnesses.size) return result
      const deadline = result.nextCrossing?.tick ?? result.nextOutcome.tick
      // A defender on the neutral block can tag a runner on its near bank. Carrying a banner also permits a tag.
      const covers = (p) => !p.wait && near(p, bank) <= 1
      const frames = tape.frames.filter((f) => f.tick > score.tick && f.tick <= deadline)
      for (const seat of witnesses.keys()) {
        let since = null,
          previousTick = null,
          longest = 0,
          firstSustained = null
        for (const f of frames) {
          if (!covers(f.players[seat])) since = null
          else {
            if (since === null || f.tick - previousTick > 5) since = f.tick
            longest = Math.max(longest, f.tick - since)
            if (firstSustained === null && f.tick - since >= 40) firstSustained = since
          }
          previousTick = f.tick
        }
        result.coverage.push({
          seat,
          bank: [bank.x, bank.z],
          longestSampledTicks: longest,
          firstTwoSecondStay: firstSustained,
          pickupFrameTick: next.frameTick,
          atPickupFrame: covers(worldAt(tape, next.frameTick).players[seat]),
        })
      }
      for (const turn of tape.turns) {
        if (turn.tick < next.tick || turn.tick >= result.nextOutcome.tick || turn.tick > deadline)
          continue
        for (const o of turn.observations) {
          if (o.team !== attacking || o.self.carrying !== defending || o.self.wait)
            continue
          for (const p of o.players) {
            if (!witnesses.has(p.id) || !covers(p)) continue
            result.seenByCarrier.push({
              tick: turn.tick,
              seat: o.id,
              witness: p.id,
              witnessAt: [p.x, p.z],
              witnessCarrying: p.carrying,
              carrierAt: [o.self.x, o.self.z],
              command: turn.actions[o.id].command,
            })
          }
        }
      }
      return result
    })
}
