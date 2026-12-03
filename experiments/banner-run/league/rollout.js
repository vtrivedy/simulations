import { createMatch, observe, advance, snapshot } from './engine.js'
import { policy } from './policy.js'
export function run(seed, styles = ['balanced', 'balanced'], config = {}, record = false) {
  const state = createMatch(seed, config),
    memories = Array.from({ length: 12 }, () => ({}))
  const trace = record
    ? { version: 1, source: 'scripted', seed, initial: snapshot(state), turns: [] }
    : null
  const stats = { turns: 0, move: 0, wait: 0, look: 0, stalls: 0, radio: 0 }
  while (!state.done) {
    const observations = state.players.map((p) => observe(state, p.id))
    const actions = observations.map((o) => policy(o, memories[o.id], styles[o.team]))
    const start = state.players.map((p) => [p.x, p.z])
    const turn = record
      ? { tick: state.tick, observations, actions: structuredClone(actions), frames: [] }
      : null
    for (const [id, a] of actions.entries()) {
      if (a.memory?.watched?.tick === state.tick && memories[id]?.watched?.tick !== state.tick)
        stats.witness = (stats.witness ?? 0) + 1
      if (a.memory?.detour?.tick === state.tick) stats.detour = (stats.detour ?? 0) + 1
      if (a.memory?.supportTick === state.tick) stats.support = (stats.support ?? 0) + 1
      memories[id] = a.memory
      if (a.command.op === 'go') stats.move++
      if (a.command.op === 'wait') stats.wait++
      if (a.command.op === 'look') stats.look++
      if (a.message) stats.radio++
    }
    advance(state, actions, turn ? (f) => turn.frames.push(f) : undefined)
    stats.raised = (stats.raised ?? 0) + state.players.filter((p) => p.y > 0 && !p.wait).length
    stats.stalls += state.players.filter(
      (p, i) => p.x === start[i][0] && p.z === start[i][1] && !p.wait,
    ).length
    if (turn) trace.turns.push(turn)
    stats.turns++
  }
  for (const e of state.events) stats[e.type] = (stats[e.type] ?? 0) + 1
  if (trace) trace.final = snapshot(state)
  return { seed, styles, score: state.score, stats, trace }
}
export function runLeague(base, count) {
  const rows = []
  for (let i = 0; i < count; i++) {
    const seed = base + Math.floor(i / 2),
      opponent = ['balanced', 'rush', 'guard'][seed % 3]
    const styles = i % 2 ? [opponent, 'balanced'] : ['balanced', opponent]
    const { score, stats } = run(seed, styles)
    rows.push({ seed, styles, score, stats })
  }
  return rows
}
