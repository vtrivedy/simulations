import { createHash } from 'node:crypto'
import {
  BAYS,
  SEATS,
  TEAMS,
  PIECES,
  FLOOR,
  FINISH,
  LANES,
  key,
  makeCourse,
  placement,
  builderFor,
  startPosition,
  score,
  laneTaken,
} from './game.js'

const packed = (p) => [p.x, p.y, p.z].map((v) => Math.round(v * 100) / 100)
const zeros = () => TEAMS.map(() => 0)

export class Match {
  constructor(io, options = {}) {
    this.io = io
    this.rounds = options.rounds ?? 3
    this.heatMs = options.heatMs ?? 19000
    this.buildMs = options.buildMs ?? 20000
    this.settleMs = options.settleMs ?? 1200
    this.seed = options.seed ?? 2
    this.study = options.study ?? false
    this.deliberate = options.deliberate ?? false
    this.submissions = new Map()
    this.timeline = []
    this.course = makeCourse(this.seed)
    this.phase = 'lobby'
    this.round = 0
    this.members = Array(12).fill(null)
    this.scores = zeros()
    this.placed = new Set()
    this.result = Array(12).fill(null)
    this.events = []
    this.heats = []
    this.history = []
    this.broken = new Set()
    this.trial = 0
    this.deadline = 0
    this.layoutVersion = 0
  }
  note(message) {
    this.events.push(message)
    this.io.announce(message)
  }
  begin() {
    if (!['lobby', 'complete'].includes(this.phase)) throw Error('A match is already running.')
    if (this.members.some((p) => !p)) throw Error('Waiting for all twelve racers to spawn.')
    const fresh = makeCourse(this.seed)
    for (const [k, t] of this.course)
      if (t.team !== undefined || this.broken.has(k)) {
        if (fresh.has(k)) this.io.paint(fresh.get(k))
        else this.io.erase(t)
      }
    this.broken.clear()
    this.course = fresh
    this.scores = zeros()
    this.heats = []
    this.timeline = []
    this.events = []
    this.history = []
    this.trial = 0
    this.ghosts = null
    this.round = 0
    this.nextBuild()
  }
  resetRacers() {
    this.result = this.members.map((p) => (p ? null : 'disconnect'))
    for (const seat of SEATS)
      if (this.members[seat.id]) this.io.reset(seat.id, startPosition(seat.id))
  }
  restoreCourse() {
    for (const k of this.broken) this.io.paint(this.course.get(k))
    this.broken.clear()
    this.cracks = new Map()
    this.layoutVersion++
  }
  nextBuild() {
    this.restoreCourse()
    this.round++
    if (this.deliberate) return this.startDecisions('huddle')
    this.startBuild()
  }
  record(event) {
    const entry = {
      seq: this.timeline.length + 1,
      round: this.round,
      phase: this.phase,
      at: Date.now(),
      ...event,
    }
    this.timeline.push(entry)
    return entry
  }
  teamMessage(id, text) {
    const recipients = SEATS.filter((s) => s.team === SEATS[id].team).map((s) => s.id)
    const entry = this.record({ type: 'chat', id, text, recipients })
    for (const peer of recipients)
      this.io.tell(peer, { ...entry, phase: 'team', stage: entry.phase, sender: id })
  }
  startDecisions(phase) {
    this.phase = phase
    this.deadline = Date.now() + 600000
    this.submissions.clear()
    this.note('Round ' + this.round + ' · ' + phase)
    for (const seat of SEATS)
      this.io.tell(seat.id, {
        phase,
        round: this.round,
        builder: builderFor(seat.team, this.round),
        tiles: [...this.course.values()],
        scores: [...this.scores],
        placements: [...this.history],
        previous: this.heats.at(-1)?.outcomes[seat.id],
      })
  }
  submitDecision(id, data) {
    if (
      !this.deliberate ||
      !SEATS[id] ||
      data.round !== this.round ||
      data.phase !== this.phase ||
      this.submissions.has(id)
    )
      return
    if (this.phase === 'huddle' || this.phase === 'reply') {
      if (typeof data.text !== 'string' || data.text.length > 360)
        throw Error('Invalid team message')
      this.submissions.set(id, data.text.trim())
    } else if (this.phase === 'routing') {
      if (
        !Array.isArray(data.lanes) ||
        data.lanes.length !== 3 ||
        !data.lanes.every((z) => LANES.includes(z))
      )
        throw Error('Invalid route')
      this.submissions.set(id, data.lanes)
      this.record({ type: 'route', id, lanes: data.lanes })
    } else return
    if (this.submissions.size !== SEATS.length) return
    if (this.phase === 'routing') return this.stageRace()
    for (const [sender, text] of this.submissions) if (text) this.teamMessage(sender, text)
    if (this.phase === 'huddle') this.startDecisions('reply')
    else this.startBuild()
  }
  startBuild() {
    this.phase = 'build'
    this.deadline = Date.now() + this.buildMs
    this.placed.clear()
    this.resetRacers()
    this.note('Round ' + this.round + ' · builders place one piece each.')
    for (const seat of SEATS) {
      const builder = builderFor(seat.team, this.round) === seat.id
      this.io.tell(seat.id, {
        phase: 'build',
        seed: this.seed,
        round: this.round,
        builder,
        tiles: builder ? [...this.course.values()] : undefined,
        ...(this.deliberate && builder
          ? {
              scores: [...this.scores],
              placements: [...this.history],
              previous: this.heats.at(-1)?.outcomes[seat.id],
            }
          : {}),
      })
    }
  }
  build(id, type, x, z) {
    if (this.phase !== 'build' || !SEATS[id] || builderFor(SEATS[id].team, this.round) !== id)
      throw Error('It is another builder’s turn.')
    if (this.placed.has(id)) throw Error('You already placed this round.')
    if (type === 'pass') {
      this.placed.add(id)
      this.record({ type: 'pass', id })
      return
    }
    const cells = placement(this.course, type, x, z)
    if (!cells) throw Error('Choose an empty spot in a gap. Hurdles go on existing paths.')
    for (const t of cells) {
      t.team = SEATS[id].team
      this.io.paint(t)
      this.course.set(key(t.x, t.z), t)
    }
    this.placed.add(id)
    this.layoutVersion++
    this.history.push({ round: this.round, id, piece: type, x, z })
    this.record({ type: 'placement', id, piece: type, x, z })
    this.note(SEATS[id].name + ' placed ' + PIECES[type].label.toLowerCase() + '.')
  }
  stageRace() {
    this.restoreCourse()
    this.phase = 'ready'
    this.deadline = Date.now() + this.settleMs
    this.resetRacers()
    for (const seat of SEATS) {
      const watch = this.trial > 0 && (seat.team + this.seed + this.trial) % 2 === 0
      this.io.tell(seat.id, { phase: 'ready', ghost: watch ? this.ghosts[seat.team] : undefined })
    }
  }
  startRace() {
    this.resetRacers()
    this.phase = 'race'
    this.started = Date.now()
    this.deadline = this.started + this.heatMs
    const tiles = [...this.course.values()].map((t) => ({ ...t }))
    const layout = createHash('sha256').update(JSON.stringify(tiles)).digest('hex').slice(0, 16)
    this.current = {
      round: this.round,
      trial: this.trial,
      layout,
      tiles,
      frames: [],
      results: this.result.flatMap((outcome, id) => (outcome ? [{ id, outcome, ms: 0 }] : [])),
      placements: this.history.filter((p) => p.round === this.round),
      watchers: [],
    }
    this.routePoints = SEATS.map(() => [])
    this.note(
      this.trial ? 'Ghost trial ' + this.trial + ' · go!' : 'Round ' + this.round + ' · go!',
    )
    for (const seat of SEATS) {
      const watch = this.trial > 0 && (seat.team + this.seed + this.trial) % 2 === 0
      if (watch) this.current.watchers.push(seat.id)
      this.io.tell(seat.id, {
        phase: 'race',
        round: this.round,
        seed: this.seed,
        tiles,
        scores: [...this.scores],
        previous: this.trial ? undefined : this.heats.at(-1)?.outcomes[seat.id],
      })
    }
  }
  finish(id, why, elapsed) {
    if (this.result[id]) return
    this.result[id] = why
    this.current.results.push({ id, outcome: why, ms: elapsed })
    this.io.tell(id, { phase: 'out', outcome: why })
  }
  tick(now) {
    if (
      this.deliberate &&
      ['huddle', 'reply', 'routing', 'build'].includes(this.phase) &&
      now >= this.deadline
    )
      throw Error('Model phase timed out: ' + this.phase + ' round ' + this.round)
    if (this.phase === 'build' && (now >= this.deadline || this.placed.size === 4))
      return this.deliberate ? this.startDecisions('routing') : this.stageRace()
    if (this.phase === 'ready' && now >= this.deadline) return this.startRace()
    if (this.phase === 'recap' && now >= this.deadline) return this.advance()
    if (this.phase !== 'race') return
    const elapsed = now - this.started
    for (const [k, time] of this.cracks)
      if (now >= time) {
        this.cracks.delete(k)
        this.broken.add(k)
        this.io.erase(this.course.get(k))
        this.layoutVersion++
      }
    const frame = { ms: elapsed, positions: [], broken: [...this.broken] }
    for (const seat of SEATS) {
      const actor = this.members[seat.id]
      if (!actor || this.result[seat.id]) {
        frame.positions.push(null)
        continue
      }
      const p = actor.position
      const pt = packed(p)
      this.routePoints[seat.id].push(pt)
      frame.positions.push(pt)
      const cell = key(Math.floor(p.x), Math.floor(p.z))
      const t = this.course.get(cell)
      if (p.y < FLOOR - 1 || p.z < -1 || p.z > 12) this.finish(seat.id, 'fall', elapsed)
      else if (
        p.x >= FINISH &&
        p.x < 27 &&
        p.z >= 0 &&
        p.z < 11 &&
        p.y >= FLOOR + 0.9 &&
        p.y <= FLOOR + 2.5
      )
        this.finish(seat.id, 'finish', elapsed)
      else if (now >= this.deadline) this.finish(seat.id, 'timeout', elapsed)
      else if (
        t?.kind === 'crumble' &&
        actor.onGround &&
        !this.cracks.has(cell) &&
        !this.broken.has(cell)
      )
        this.cracks.set(cell, now + 420)
    }
    this.current.frames.push(frame)
    if (this.result.every(Boolean)) this.endRace()
  }
  disconnected(id) {
    this.members[id] = null
    if (this.phase === 'race') this.finish(id, 'disconnect', Date.now() - this.started)
  }
  endRace() {
    this.current.routes = this.routePoints.map((path) => BAYS.map((_, i) => laneTaken(path, i)))
    this.current.outcomes = [...this.result]
    const awards = this.trial ? zeros() : score(this.result)
    this.scores = this.scores.map((n, i) => n + awards[i])
    this.current.awards = awards
    this.heats.push(this.current)
    this.note(
      this.result.filter((v) => v === 'finish').length +
        '/12 finished · ' +
        (this.trial
          ? 'study heat'
          : awards.every((n) => n === 0)
            ? 'no points'
            : awards.map((n, i) => TEAMS[i] + ' +' + n).join(' / ')),
    )
    this.phase = 'recap'
    this.deadline = Date.now() + this.settleMs * 2
  }
  advance() {
    if (this.round < this.rounds) {
      this.nextBuild()
      return
    }
    if (this.study && this.trial < 2) {
      if (!this.trial) {
        this.ghosts = TEAMS.map((_, team) => {
          const best = this.current.results.find(
            (r) => r.outcome === 'finish' && SEATS[r.id].team !== team,
          )
          return best ? { id: best.id, points: this.routePoints[best.id] } : null
        })
      }
      if (this.ghosts.every(Boolean)) {
        this.trial++
        this.stageRace()
        return
      }
    }
    this.phase = 'complete'
    this.deadline = 0
    this.io.done(this.report())
  }
  report() {
    return {
      version: 1,
      seed: this.seed,
      teams: TEAMS,
      players: SEATS,
      placements: this.history,
      heats: this.heats,
      scores: this.scores,
      ghosts: this.ghosts || null,
      timeline: this.timeline,
    }
  }
}
