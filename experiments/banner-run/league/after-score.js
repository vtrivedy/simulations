// Follow the scoring side until its next pickup, the side switch, or the end of the tape.
// A literal mention indexes an utterance for inspection. It does not infer a player's belief.
export function afterScores(tape) {
  const events = tape.events.filter(e => e.tick > tape.start && e.tick <= tape.end)
  const reports = []
  for (const [index, score] of events.entries()) {
    if (score.type !== 'capture') continue
    const end = events.slice(index + 1).find(e =>
      e.type === 'halftime' || (e.type === 'steal' && e.team === score.team))
    const endTick = end?.tick ?? tape.end
    const label = new RegExp('\\bcarrier\\s+' + score.actor + '\\b', 'i')
    const decisions = []
    for (const turn of tape.turns) {
      if (turn.tick < score.tick || turn.tick >= endTick) continue
      const seats = turn.observations.filter(o => o.team === score.team)
      const opposingEnd = seats[0].enemyHome[0]
      const center = (seats[0].home[0] + opposingEnd) / 2
      const speakers = []
      for (const o of seats) {
        const action = turn.actions[o.id]
        if (!label.test(action.message)) continue
        const scorer = o.players.find(player => player.id === score.actor)
        speakers.push({
          seat: o.id, message: action.message, order: action.command,
          selfCarrying: o.self.carrying,
          scorerInView: scorer ? {x: scorer.x, z: scorer.z, carrying: scorer.carrying} : null,
        })
      }
      decisions.push({
        tick: turn.tick, score: seats[0].score, speakers,
        activeOverCenter: seats.filter(o => !o.self.wait &&
          (o.self.x - center) * (opposingEnd - center) > 0).map(o => o.id),
      })
    }
    reports.push({
      scoreTick: score.tick, team: score.team, scorer: score.actor, endTick,
      endedBy: end?.type ?? (tape.data.complete ? 'full_time' : 'end_of_clip'),
      decisions,
    })
  }
  return reports
}
