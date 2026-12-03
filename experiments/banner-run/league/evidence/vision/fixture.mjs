export function observation({ mirror = false, facing = 'E' } = {}) {
  const self = {
    id: 0,
    team: 0,
    x: 3,
    z: 5,
    y: 0,
    facing,
    wait: 0,
    planks: 2,
    carrying: null,
    last: 'spawn',
  }
  const makePlayer = (id, z) => ({ ...self, id, team: Math.floor(id / 6), x: 8, z })
  return {
    id: 0,
    team: 0,
    tick: 0,
    seed: 42,
    timeLeft: 120,
    score: [0, 0],
    self,
    tiles: Array.from({ length: 14 * 11 }, (_, i) => ({
      x: i % 14,
      z: Math.floor(i / 14),
      height: 0,
      kind: 'grass',
    })),
    players: [self, makePlayer(1, mirror ? 7 : 3), makePlayer(8, mirror ? 3 : 7)],
    flags: [],
    home: [1, 5],
    enemyHome: [25, 5],
    inbox: [],
    options: [{ op: 'go', x: 8, z: 5 }, { op: 'wait' }],
  }
}
