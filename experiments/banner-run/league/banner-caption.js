const names = ['Ember', 'Tide']

export function visibleFlagCaption(view) {
  const labels = view.flags.map((f) => {
    const team = names[f.team]
    const tile = '(' + f.x + ',' + f.z + ')'
    if (f.airborne) return team + ' banner in flight at ' + tile
    if (f.carrier !== null)
      return (
        team +
        ' banner carried by ' +
        names[Math.floor(f.carrier / 6)] +
        ' ' +
        f.carrier +
        ' at ' +
        tile
      )
    if (f.home[0] === f.x && f.home[1] === f.z)
      return team + ' banner at ' + tile + ', unheld on its pedestal'
    return team + ' banner unheld at ' + tile
  })
  return labels.length
    ? 'Banners you can see now: ' + labels.join('. ') + '.'
    : 'No banner is visible from your seat.'
}
