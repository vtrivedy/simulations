// Literal controls and a compass use only the seat's existing observation.
export function controlName(command) {
  if ('x' in command) return command.op + ' ' + command.x + ',' + command.z
  if ('target' in command) return command.op + ' ' + command.target
  if (command.dir) return command.op + ' ' + command.dir
  return command.op
}

function offset(dx, dz) {
  const axes = []
  if (dx) axes.push(Math.abs(dx) + (dx > 0 ? ' east' : ' west'))
  if (dz) axes.push(Math.abs(dz) + (dz > 0 ? ' south' : ' north'))
  return axes.join(', ') || 'here'
}

export function compass(obs) {
  const { self } = obs
  return [
    'Jersey ' +
      self.id +
      ', position (' +
      self.x +
      ',' +
      self.z +
      '), facing ' +
      self.facing +
      ', carrying ' +
      (self.carrying === null ? 'nothing' : ['Ember', 'Tide'][self.carrying] + ' banner') +
      '.',
    'Public field bounds x=0..26 west to east, z=0..10 north to south.',
    pedestalBearings(obs),
    'A radio message and a physical action are separate. Only your selected action moves your body.',
  ].join('\n')
}

export function pedestalBearings({ self, home, enemyHome }) {
  return 'Own scoring pedestal: ' + offset(home[0] - self.x, home[1] - self.z) +
    '. Opposing pedestal: ' + offset(enemyHome[0] - self.x, enemyHome[1] - self.z) + '.'
}

export function fieldMenu(obs) {
  return obs.options
    .map((cmd) => {
      const label = controlName(cmd)
      return cmd.op === 'go'
        ? label + '   [' + offset(cmd.x - obs.self.x, cmd.z - obs.self.z) + ']'
        : label
    })
    .join('\n')
}
