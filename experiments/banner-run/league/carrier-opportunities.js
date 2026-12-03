// Evaluate a returning carrier over exactly one committed interval.
export function opposingCarrier(view) {
  if (view.self.carrying === null) return null
  const opponent = view.players.find(p => p.team !== view.team && p.carrying === view.team)
  return opponent && view.options.some(c => c.op === 'tag' && c.target === opponent.id) ? opponent : null
}

export function intervalOutcome(before, after, team) {
  const own = after.flags[team], stolen = after.flags[1 - team]
  const runner = after.players[stolen.carrier]
  const home = own.home
  return {
    points: after.score[team] - before.score[team],
    conceded: after.score[1 - team] - before.score[1 - team],
    carrier: runner?.id ?? null,
    distanceHome: runner ? Math.abs(runner.x - home[0]) + Math.abs(runner.z - home[1]) : null,
    ownFlagHome: own.carrier === null && !own.flight && own.x === home[0] && own.z === home[1],
    opposingCarrier: own.carrier,
  }
}

function compareAttack(a, b) {
  if (a.points !== b.points) return a.points - b.points
  if (a.distanceHome === null) return b.distanceHome === null ? 0 : -1
  if (b.distanceHome === null) return 1
  return b.distanceHome - a.distanceHome
}

export function gradeCarrier(choices, selectedIndex) {
  const outcomes = choices.map(c => c.outcome)
  const best = outcomes.reduce((a,b) => compareAttack(a,b) >= 0 ? a : b)
  const bestIndices = outcomes.flatMap((o,i) => compareAttack(o,best) === 0 ? [i] : [])
  const protectedHome = o => o.ownFlagHome && o.conceded === 0
  const successful = bestIndices.filter(i => protectedHome(outcomes[i]))
  const canKeepAttacking = best.points > 0 || best.distanceHome !== null
  // An actionable choice requires two equally good returns with different defensive outcomes.
  const opportunity = canKeepAttacking && successful.length > 0 && successful.length < bestIndices.length
  return {opportunity, taken:opportunity ? successful.includes(selectedIndex) : null,
    bestReturn:bestIndices.includes(selectedIndex), protectedHome:protectedHome(outcomes[selectedIndex]),
    bestReturnOrders:bestIndices.length, bestReturnAndHomeOrders:successful.length}
}
