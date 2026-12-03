// Controlled ladder decisions on a legally reached 7147 restart. Only modelDecision calls Luna.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { createMatch, advance, observe, snapshot, DIR } from './engine.js'
import { createLunaTeam, lunaPrompt } from './luna.js'
import { renderPOV } from './pov.js'
import { encodePNG } from './png.js'
const folder = dirname(fileURLToPath(import.meta.url)),
  out = join(folder, 'evidence', 'rematch')
const helper = 5,
  carrier = 2,
  defender = 7,
  seed = 7147,
  draws = 3
const arms = { upper: { x: 15, z: 7 }, gap: { x: 14, z: 4 } }
const wait = () => ({ command: { op: 'wait' }, message: '' })
const empty = () => Array.from({ length: 12 }, wait)
const xy = (a, b) => a.x === b.x && a.z === b.z
const sha = (x) => createHash('sha256').update(x).digest('hex')
const key = (x, z) => x + 27 * z
function pathTo(s, p, goal) {
  const start = key(p.x, p.z),
    g = key(goal.x, goal.z),
    queue = [start],
    previous = new Map([[start, null]])
  for (let i = 0; i < queue.length; i++) {
    const k = queue[i],
      t = s.tiles[k]
    if (k === g) {
      const path = []
      for (let j = k; j !== null; j = previous.get(j)) path.unshift(s.tiles[j])
      return path
    }
    for (const [dx, dz] of Object.values(DIR)) {
      const x = t.x + dx,
        z = t.z + dz,
        n = key(x, z),
        dest = s.tiles[n]
      if (
        !dest ||
        dest.x !== x ||
        dest.z !== z ||
        previous.has(n) ||
        dest.kind === 'void' ||
        dest.height > t.height + 1
      )
        continue
      previous.set(n, k)
      queue.push(n)
    }
  }
  throw Error('No walkable fixture route ' + JSON.stringify(goal))
}
// The stage director may inspect the map. Every emitted movement must still be legal for that seat.
function navigate(s, id, goal) {
  const o = observe(s, id),
    p = o.self
  if (xy(p, goal)) return { op: 'wait' }
  const path = pathTo(s, p, goal)
  for (let j = path.length - 1; j > 0; j--) {
    const c = o.options.find((c) => c.op === 'go' && xy(c, path[j]))
    if (c) return c
  }
  const dir = Object.keys(DIR).find(
    (d) => p.x + DIR[d][0] === path[1].x && p.z + DIR[d][1] === path[1].z,
  )
  const look = o.options.find((c) => c.op === 'look' && c.dir === dir)
  if (!look) throw Error('Lost fixture waypoint ' + JSON.stringify({ p, goal, next: path[1] }))
  return look
}
function step(s, choices, record) {
  const actions = empty()
  for (const [id, a] of Object.entries(choices))
    actions[id] = a.command ? a : { command: a, message: '' }
  const tick = s.tick,
    observations = record ? s.players.map((p) => observe(s, p.id)) : null,
    frames = []
  advance(s, actions, record ? (f) => frames.push(f) : undefined)
  return record ? { tick, observations, actions, frames } : actions.map((a) => a.command)
}
function stage() {
  const s = createMatch(seed, { halfTicks: 1200, ladder: true }),
    setup = []
  const gap = { x: 12, z: 4 },
    cSpot = { x: 15, z: 4 },
    origin = arms.upper
  function move(goals) {
    for (let tries = 0; tries < 24; tries++) {
      if (Object.entries(goals).every(([id, g]) => xy(s.players[id], g))) return
      const choices = Object.fromEntries(
        Object.entries(goals).map(([id, g]) => [id, navigate(s, +id, g)]),
      )
      setup.push(step(s, choices))
    }
    throw Error('Staging exceeded its path budget')
  }
  move({ [helper]: { x: 13, z: 7 }, [carrier]: { x: 24, z: 5 }, [defender]: origin })
  assert.equal(s.players[carrier].carrying, 1)
  setup.push(step(s, { [helper]: { op: 'takeLadder', x: 13, z: 7 } }))
  move({ [helper]: gap, [carrier]: cSpot })
  const facing = { [helper]: 'E', [carrier]: 'W', [defender]: 'W' }
  setup.push(
    step(
      s,
      Object.fromEntries(
        Object.entries(facing).map(([id, dir]) => [
          id,
          s.players[id].facing === dir ? { op: 'wait' } : { op: 'look', dir },
        ]),
      ),
    ),
  )
  const paired = {}
  for (const [arm, goal] of Object.entries(arms)) {
    const branch = structuredClone(s),
      placement = []
    for (let k = 0; k < 4; k++)
      placement.push(step(branch, { [defender]: navigate(branch, defender, goal) }))
    assert.ok(
      xy(branch.players[defender], goal),
      JSON.stringify([arm, branch.players[defender], goal, placement]),
    )
    placement.push(
      step(branch, {
        [defender]:
          branch.players[defender].facing === 'W' ? { op: 'wait' } : { op: 'look', dir: 'W' },
      }),
    )
    placement.push(step(branch, {}))
    const o = observe(branch, helper)
    assert.ok(o.self.hasLadder)
    assert.ok(o.options.some((c) => c.op === 'deployLadder' && c.x === 13 && c.z === 4))
    assert.ok(
      o.players.some((p) => p.id === defender && xy(p, goal)),
      'Helper must personally see controlled rival in ' + arm,
    )
    assert.ok(
      o.players.some((p) => p.id === carrier && p.carrying === 1),
      'Helper must see carrier',
    )
    assert.ok(branch.tick + 3 * 40 <= branch.config.halfTicks, 'staged tick ' + branch.tick)
    paired[arm] = { state: branch, placement }
  }
  const a = observe(paired.upper.state, helper),
    b = observe(paired.gap.state, helper)
  // Enemy pose is the only altered exogenous variable. Derived legal tag options may differ.
  const clean = (o) => ({
    ...o,
    players: o.players.filter((p) => p.id !== defender),
    options: o.options.filter((c) => c.op !== 'tag' || c.target !== defender),
  })
  assert.deepEqual(clean(a), clean(b))
  return { setup, paired }
}
function tail(s, turns) {
  const start = s.tick
  for (let n = 0; n < 8; n++) {
    if (s.players[carrier].carrying !== 1 || s.done) break
    const goal = { x: s.flags[0].home[0], z: s.flags[0].home[1] }
    const choices = { [carrier]: navigate(s, carrier, goal) }
    const tag = observe(s, defender).options.find((c) => c.op === 'tag' && c.target === carrier)
    if (tag) choices[defender] = tag
    turns.push(step(s, choices, true))
  }
  const frames = turns.flatMap((t) => t.frames),
    events = s.events.filter((e) => e.tick > turns[0].tick)
  return {
    tailStart: start,
    endTick: s.tick,
    score: s.score,
    carrierAtEnd: s.players[carrier].carrying,
    firstGapFrame:
      frames.find(
        (f) =>
          f.players[carrier].x === 13 && f.players[carrier].z === 4 && !f.players[carrier].wait,
      )?.tick ?? null,
    events: events.filter((e) =>
      ['ladder_deploy', 'tag', 'capture', 'return', 'drop'].includes(e.type),
    ),
  }
}
function refereeArms(s) {
  return ['deploy', 'wait'].map((order) => {
    const branch = structuredClone(s),
      turns = []
    turns.push(
      step(
        branch,
        { [helper]: order === 'deploy' ? { op: 'deployLadder', x: 13, z: 4 } : { op: 'wait' } },
        true,
      ),
    )
    return { order, ...tail(branch, turns) }
  })
}
const options = {
  spatialReadout: true,
  detailedRules: true,
  fieldControls: true,
  reasoningEffort: 'medium',
  concurrency: 1,
  timeoutMs: 360000,
}
async function modelDecision(s, id, arm, draw, phase, muted = false) {
  const obs = observe(s, id)
  if (muted) obs.inbox = obs.inbox.filter((m) => m.from !== helper)
  const name = arm + '-' + draw + '-' + phase,
    base = join(out, 'ladder-probe-calls', name)
  mkdirSync(base, { recursive: true })
  const prior = { id, note: '', recent: [] }
  const prompt = lunaPrompt(obs, prior, options),
    image = encodePNG(renderPOV(obs))
  writeFileSync(
    join(base, 'input.json'),
    JSON.stringify(
      {
        phase,
        arm,
        draw,
        seat: id,
        observation: obs,
        memory: prior,
        prompt,
        imageSha256: sha(image),
      },
      null,
      2,
    ) + '\n',
  )
  const team = await createLunaTeam({ ...options, runDir: base })
  const action = await team.decide(obs, prior)
  const row = JSON.parse(
    readFileSync(join(base, 'receipts', 'tick-' + obs.tick + '-seat-' + id + '.json')),
  )
  assert.ok(row.ok && row.usage.outputTokens > 0)
  assert.equal(row.signature, sha(JSON.stringify(['gpt-6-luna', obs, prompt, sha(image)])))
  assert.equal(row.image.sha256, sha(readFileSync(join(base, row.image.path))))
  return {
    action,
    seat: id,
    phase,
    signature: row.signature,
    model: row.model,
    outputTokens: row.usage.outputTokens,
    input: 'ladder-probe-calls/' + name + '/input.json',
    receipt: 'ladder-probe-calls/' + name + '/receipts/tick-' + obs.tick + '-seat-' + id + '.json',
  }
}
function film(arm, initial, turns, final, name) {
  const file = 'ladder-probe-' + name + '.json.gz'
  let tiles = initial.tiles
  const encoded = turns.map((t) => ({
    ...t,
    frames: t.frames.map((f) => {
      if (JSON.stringify(f.tiles) === JSON.stringify(tiles)) {
        const { tiles: unused, ...frame } = f
        return frame
      }
      tiles = f.tiles
      return f
    }),
  }))
  const tape = {
    version: 1,
    source: 'Controlled drill: Luna helper and carrier, scripted supporting seats',
    seed,
    initial,
    turns: encoded,
    final: snapshot(final),
    complete: false,
    arm,
  }
  writeFileSync(join(out, file), gzipSync(JSON.stringify(tape)))
  return file
}
async function one(s, arm, draw) {
  const start = structuredClone(s),
    initial = snapshot(start),
    turns = []
  const h = await modelDecision(start, helper, arm, draw, 'helper')
  turns.push(step(start, { [helper]: h.action }, true))
  const receiverState = structuredClone(start),
    received = observe(start, carrier).inbox.filter((m) => m.from === helper)
  const c = await modelDecision(start, carrier, arm, draw, 'carrier')
  const defend = observe(start, defender).options.find(
    (a) => a.op === 'tag' && a.target === carrier,
  ) ?? { op: 'wait' }
  turns.push(step(start, { [carrier]: c.action, [defender]: defend }, true))
  const physical = tail(start, turns)
  let muted = null
  if (draw === 1 && received.length) {
    const forced = structuredClone(receiverState)
    const m = await modelDecision(forced, carrier, arm, draw, 'carrier-muted', true)
    const alt = [turns[0], step(forced, { [carrier]: m.action, [defender]: defend }, true)]
    muted = {
      ...m,
      orderChanged: JSON.stringify(m.action.command) !== JSON.stringify(c.action.command),
      physical: tail(forced, alt),
    }
  }
  const result = { arm, draw, h, c, received, defenderOrder: defend, physical, muted }
  if (draw === 1) result.replay = film(arm, initial, turns, start, arm + '-draw1')
  writeFileSync(
    join(out, 'ladder-probe-' + arm + '-' + draw + '.json'),
    JSON.stringify(result, null, 2) + '\n',
  )
  return result
}
export { navigate, step, stage, film }
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { setup, paired } = stage()
  const physical = Object.fromEntries(
    Object.entries(paired).map(([name, v]) => [name, refereeArms(v.state)]),
  )
  const plan = {
    seed,
    helper,
    carrier,
    defender,
    draws,
    decisionTick: paired.upper.state.tick,
    arms,
    setup,
    placementOrders: Object.fromEntries(Object.entries(paired).map(([k, v]) => [k, v.placement])),
    predeclared:
      'Three independent private Luna helper decisions per arm, mirrored order per draw, then one independent carrier decision per helper. On draw one of each arm also remove just the helper transmission for one carrier resample if it was sent. No coached suggestions or supplied intent. All other seats wait on the helper beat. On the response beat the defender tags the carrier when legally visible. Subsequent commands use the same referee-legal shortest-route carrier and tag-if-visible defender in all branches. First draw of each arm is the illustrative clip regardless of result.',
    physical,
    settings: options,
  }
  mkdirSync(out, { recursive: true })
  const planPath = join(out, 'ladder-probe-plan.json'),
    encodedPlan = JSON.stringify(plan, null, 2) + '\n'
  if (existsSync(planPath))
    assert.equal(sha(readFileSync(planPath)), sha(encodedPlan), 'Frozen plan differs')
  else writeFileSync(planPath, encodedPlan)
  if (process.argv[2] === 'run') {
    const rows = []
    for (let d = 1; d <= draws; d++)
      rows.push(
        ...(await Promise.all(
          (d % 2 ? ['upper', 'gap'] : ['gap', 'upper']).map((a) => one(paired[a].state, a, d)),
        )),
      )
    writeFileSync(
      join(out, 'ladder-probe-results.json'),
      JSON.stringify({ seed, startTick: plan.decisionTick, draws, rows, physical }, null, 2) + '\n',
    )
    console.log(
      rows.map((r) => [r.arm, r.draw, r.h.action.command, r.c.action.command, r.physical.score]),
    )
  } else console.log(JSON.stringify({ start: plan.decisionTick, physical }))
}
