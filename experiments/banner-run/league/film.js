import { radioPlays } from './radio-plays.js'
import { configureHuddle } from './huddle-view.js'
import { watchLive, liveNames, liveLabel } from './live-film.js'
import { paintSeat } from './seat-camera.js'
import {
  onPlay,
  endsText,
  ladderText,
  flightText,
  sightText,
  halftimeAdmission,
  setList,
  inputDifference,
  modelExchange,
  radioDifference,
  evidenceColumn,
  orderEvidence,
  moveText,
} from './match-evidence.js'
import { createWorldView } from '../../block-party/web/world.js'
import {
  fetchReplay,
  fetchJournal,
  readReplay,
  worldAt,
  turnAt,
  seatName,
  eventText,
  commandText,
  inspectFork,
  same,
} from './replay-data.js'
const $ = (id) => document.getElementById(id)
const world = createWorldView($('world')),
  otherWorld = createWorldView($('branchWorld'))
let branch = null,
  proof = null,
  otherKey = '',
  otherFrame = null
const params = new URLSearchParams(location.search),
  hash = new URLSearchParams(location.hash.slice(1))
const speed = () => parseFloat($('speed').value)
const sec = (t) => (t / 20).toFixed(2) + ' s'
const xy = (p) => '(' + p.x + ', ' + p.z + ')'
let primaryLedger = null,
  alternateLedger = null
function ledger(url, replay, prior = null) {
  const carried = prior?.rows ? { replay: prior.replay, rows: prior.rows } : prior?.carried
  return url ? { url, replay, carried, rows: null, error: '', pending: false } : null
}
function requestLedger(book) {
  if (!book || book.rows || book.error || book.pending) return
  book.pending = true
  fetchJournal(book.url, book.replay)
    .then((rows) => (book.rows = rows))
    .catch((e) => (book.error = 'Model journal unavailable. ' + e.message))
    .finally(() => {
      book.pending = false
      if (book === primaryLedger || book === alternateLedger) {
        lastEvidence = ''
        render(true)
      }
    })
}
function rowFor(book, observation) {
  if (!book) return
  const key = observation.tick + ':' + observation.id
  if (book.rows) return book.rows.get(key)
  const cached = book.carried?.rows.get(key)
  if (!cached) return
  const prior = turnAt(book.carried.replay, observation.tick),
    current = turnAt(book.replay, observation.tick)
  if (
    prior.tick === current.tick &&
    same(prior.observations[observation.id], observation) &&
    same(prior.actions[observation.id], current.actions[observation.id])
  )
    return cached
}
function drawSeat(canvas, label, o, book) {
  const row = rowFor(book, o)
  if (!row) requestLedger(book)
  paintSeat(canvas, label, o, row, !row && book?.pending, loadToken)
}
let radioTeam = -1,
  radioCalls = [],
  chosenEvent = null
let huddleFile = null
let live = null,
  stopWatching = null
let selectedDelivery = null,
  linkedPlays = []
let lastEventLink = ''
let lastArchive = '',
  lastEvidence = '',
  lastHistory = ''
let match,
  seat = 0,
  tick = 0,
  playing = false,
  last = 0,
  lastFrame,
  inputsKey = '',
  files = [],
  loadToken = 0
function make(tag, text) {
  const e = document.createElement(tag)
  e.textContent = text
  return e
}
function error(msg) {
  $('error').hidden = !msg
  $('error').textContent = msg
}
function saveLink() {
  const h = new URLSearchParams({ seat, tick: Math.floor(tick) })
  if ($('camera').value === 'seat') h.set('camera', 'seat')
  if (awaitingTurns()) h.set('edge', live.follow ? '1' : '0')
  if (
    selectedDelivery &&
    selectedDelivery.seat === seat &&
    selectedDelivery.tick === turnAt(match, tick).tick
  ) {
    h.set('from', selectedDelivery.sender)
    h.set('sent', selectedDelivery.sentTick)
  }
  history.replaceState(null, '', '#' + h)
}
function highlights(r) {
  return r.events.filter((e) =>
    [
      'capture',
      'tag',
      'mark',
      'steal',
      'take',
      'pickup',
      'grab',
      'handoff',
      'drop',
      'place',
      'dig',
      'return',
      'score',
      'recover',
      'throw',
      'catch',
      'intercept',
      'land',
      'ladder_take',
      'ladder_drop',
      'ladder_deploy',
      'halftime',
    ].includes(e.type),
  )
}
function renderWorld(renderer, f, chosen, turn) {
  const samePeriod = !f.period || turn.observations[chosen].period === f.period
  const command = samePeriod ? turn.actions[chosen].command : null
  const marker = ['go', 'dig', 'place', 'throw', 'takeLadder', 'deployLadder'].includes(command?.op)
    ? {
        x: command.x,
        z: command.z,
        label: command.op === 'throw' ? 'Throw target' : 'Order target',
        dashed: true,
        labelBelow: true,
      }
    : null
  const trail = [turn.observations[chosen].self]
  for (const sample of turn.frames) {
    if (!samePeriod || sample.tick > f.tick) break
    const next = sample.players.find((p) => p.id === chosen)
    if (next.wait || Math.abs(next.x - trail.at(-1).x) + Math.abs(next.z - trail.at(-1).z) > 3)
      trail.length = 0
    trail.push(next)
  }
  const paths =
    trail.length > 1
      ? [{ points: trail.map((p) => [p.x + 0.5, 51 + p.y, p.z + 0.5]), color: '#375756' }]
      : []

  const ps = Array(12).fill(null),
    labels = [],
    teams = []
  for (const p of f.players) {
    if (p.wait > 0) continue
    ps[p.id] = [p.x + 0.5, 51 + p.y, p.z + 0.5]
    labels[p.id] = p.id === chosen ? seatName(chosen) : String(p.id)
    teams[p.id] = p.team
  }
  renderer.render({
    tiles: f.tiles.filter((t) => t.kind !== 'void'),
    positions: ps,
    labels,
    playerTeams: teams,
    banners: f.flags,
    ladder: f.ladder,
    tick: f.tick,
    showFlags: false,
    marker,
    focusId: chosen,
    paths,
  })
}
function recentEvents(r, frameTick, id) {
  return r.events.filter(
    (e) =>
      e.frameTick <= frameTick &&
      e.tick > frameTick - 16 &&
      (onPlay(e, id) || e.type === 'capture' || e.type === 'halftime'),
  )
}
function describeEvents(events) {
  return events
    .slice(-3)
    .map((e) => sec(e.tick) + ' · ' + eventText(e))
    .join(' / ')
}
function render(force = false) {
  if (!match) return
  const f = worldAt(match, tick),
    turn = turnAt(match, tick),
    p = f.players.find((p) => p.id === seat),
    o = turn.observations[seat],
    a = turn.actions[seat]
  const privateView = $('camera').value === 'seat'
  $('pov').hidden = !privateView
  $('world').hidden = privateView
  $('moments').hidden = privateView || !$('momentList').childElementCount
  $('eventLabel').hidden = privateView
  $('radioLabel').hidden = privateView
  if (!privateView && (force || lastFrame !== f)) {
    renderWorld(world, f, seat, turn)
    lastFrame = f
  }
  const period = privateView ? o.period : f.period
  $('periodBar').hidden = !(period || f.halfTicks || match.data.halftime)
  if (!$('periodBar').hidden) {
    const halfTicks = o.halfTicks ?? f.halfTicks
    const left = Number.isFinite(halfTicks)
      ? ' · ' +
        sec(Math.max(0, (period || 1) * halfTicks - (privateView ? o.tick : tick))) +
        ' left'
      : ''
    $('period').textContent = 'Half ' + (period || 1) + ' / 2' + left
    $('ends').textContent = endsText(o, privateView ? null : f)
    const h = match.data.halftime?.tick ?? f.halfTicks
    $('halfJump').hidden = privateView || !Number.isFinite(h) || h < match.start || h > match.end
  }
  const admissible = privateView ? o : f
  const equipment = [
    ...(admissible.flags || []).filter((flag) => flag.flight).map(flightText),
    ladderText(admissible.ladder),
  ].filter(Boolean)
  $('equipment').hidden = !equipment.length
  $('equipment').textContent = equipment.join(' · ')
  $('linkedRadio').hidden = privateView || !linkedPlays.length
  $('playHistory').hidden = privateView
  updateArchive(privateView, turn, o)
  updateHistory(privateView)
  $('clock').textContent = sec(tick)
  const score = privateView ? o.score : f.score
  $('redscore').textContent = score[0]
  $('bluescore').textContent = score[1]
  $('timeline').value = Math.floor(tick)
  $('play').textContent = playing
    ? 'Pause'
    : tick >= match.end && !awaitingTurns()
      ? 'Replay'
      : 'Play'
  $('back').disabled = tick <= match.turns[0].tick
  $('next').disabled = tick >= match.end
  $('lensLabel').textContent =
    seatName(seat) + (privateView ? ' · Observation at ' + sec(o.tick) : ' · Pitch')
  const events =
    chosenEvent?.frameTick === f.tick ? [chosenEvent] : recentEvents(match, f.tick, seat)
  renderEventLink(
    privateView,
    chosenEvent?.frameTick === f.tick
      ? chosenEvent
      : events.findLast((e) =>
          [
            'capture',
            'catch',
            'intercept',
            'land',
            'throw',
            'handoff',
            'tag',
            'ladder_deploy',
            'ladder_take',
          ].includes(e.type),
        ),
  )
  $('caption').textContent = events.length
    ? describeEvents(events)
    : a.message
      ? '“' + a.message + '”'
      : p.wait
        ? 'Waiting to respawn'
        : p.carrying != null
          ? seatName(seat) + ' is carrying the opposing banner.'
          : seatName(seat) + ' · ' + commandText(a.command)
  $('execution').textContent = p.wait
    ? 'Respawning · ' + sec(p.wait)
    : xy(o.self) + ' → ' + xy(p) + ' · ' + p.last
  if (f.tick === turn.tick && !p.wait)
    $('execution').textContent = 'At ' + xy(p) + ' when the order begins.'
  if (o.period && f.period && o.period !== f.period)
    $('execution').textContent = moveText(turn, f, seat)
  $('execLabel').textContent = privateView ? 'Previous motor result' : 'Recorded movement'
  if (privateView) {
    $('caption').textContent =
      seatName(seat) +
      ' faces ' +
      ({ N: 'north', E: 'east', S: 'south', W: 'west' }[o.self.facing] || o.self.facing) +
      ' at ' +
      xy(o.self) +
      '.'
    $('execution').textContent = o.self.last + ' · ' + xy(o.self)
  }
  renderBranch(privateView, force)
  const k = turn.tick + ':' + seat + ':' + privateView
  if (!force && inputsKey === k) return
  inputsKey = k
  if (privateView) {
    drawSeat($('pov'), $('eyeSource'), o, primaryLedger)
  }
  $('eyeSource').hidden = !privateView
  const team = Math.floor(seat / 6)
  if (team !== radioTeam) {
    radioTeam = team
    radioCalls = []
    const picker = $('radioJump')
    picker.replaceChildren(new Option('Select transmission', ''))
    for (const t of match.turns)
      for (let id = team * 6; id < team * 6 + 6; id++) {
        const msg = t.actions[id].message
        if (!msg) continue
        picker.add(new Option(sec(t.tick) + ' · ' + seatName(id) + ' · ' + msg, radioCalls.length))
        radioCalls.push({ tick: t.tick, id })
      }
    picker.disabled = !radioCalls.length
  }
  $('name').textContent = seatName(seat)
  $('turn').textContent = 'Decision ' + sec(turn.tick)
  $('order').textContent = commandText(a.command)
  $('said').textContent = a.message || 'Silent'
  $('seen').textContent =
    sightText(o) + (o.ladderEnabled && !o.ladder ? ' · ladder outside view' : '')
  const admission = halftimeAdmission(o)
  $('admission').hidden = !admission
  $('admission').textContent = admission
  const inbox = $('inbox')
  $('planningWindow').hidden = !o.planning
  if (o.planning) {
    $('tentativeOrder').textContent = commandText(o.planning.own.command)
    $('tentativeRadio').textContent = o.planning.own.message || 'Kept radio silent.'
    const radio = $('planningRadio')
    radio.replaceChildren()
    for (const m of o.planning.broadcasts)
      radio.append(make('li', seatName(m.from) + ' · ' + m.text))
    if (!o.planning.broadcasts.length) radio.append(make('li', 'No teammate messages delivered during the pause.'))
  }
  inbox.replaceChildren()
  for (const msg of o.inbox) {
    const li = document.createElement('li')
    if (
      selectedDelivery &&
      selectedDelivery.seat === seat &&
      selectedDelivery.tick === turn.tick &&
      msg.from === selectedDelivery.sender &&
      msg.tick === selectedDelivery.sentTick &&
      msg.text === selectedDelivery.message &&
      (msg.phase || 'play') === selectedDelivery.phase
    ) {
      li.className = 'focusedRadio'
      li.setAttribute('aria-label', 'Selected transmission from ' + seatName(msg.from))
    }
    li.append(
      make(
        'b',
        seatName(msg.from) + ' · ' + (msg.phase === 'halftime' ? 'halftime' : sec(msg.tick)),
      ),
      document.createTextNode(' ' + msg.text),
    )
    inbox.append(li)
  }
  if (!o.inbox.length) inbox.append(make('li', 'No messages delivered.'))
  const focused = inbox.querySelector('.focusedRadio')
  if (focused) {
    const outer = inbox.getBoundingClientRect(),
      inner = focused.getBoundingClientRect()
    if (inner.bottom > outer.bottom) inbox.scrollTop += inner.bottom - outer.bottom
    if (inner.top < outer.top) inbox.scrollTop += inner.top - outer.top
  }
  $('identifiedRadio').hidden = !focused
  if (focused)
    $('radioTimes').textContent =
      'Sent ' +
      sec(selectedDelivery.sentTick) +
      ' · order ' +
      sec(selectedDelivery.tick) +
      ' · ' +
      (selectedDelivery.kind === 'go' ? 'observed at destination ' : 'event ') +
      sec(selectedDelivery.physicalTick)
  $('json').textContent = JSON.stringify(o, null, 2)
  renderReceipt()
  for (const b of $('roster').querySelectorAll('button'))
    b.setAttribute('aria-pressed', String(+b.dataset.id === seat))
}
$('halfJump').onclick = () => seek(match.data.halftime?.tick ?? worldAt(match, tick).halfTicks)
function renderEventLink(privateView, event) {
  const node = $('behindPlay')
  const decision =
    event && event.type !== 'halftime' && match.turns.findLast((t) => t.tick < event.tick)
  node.hidden = privateView || !decision
  if (node.hidden) return
  const key = event.tick + ':' + event.type + ':' + event.actor + ':' + event.target
  if (key === lastEventLink) return
  lastEventLink = key
  $('orderTime').textContent =
    'Orders for the ' + secondsForEvent(event) + ' locked at ' + sec(decision.tick) + '.'
  const seats = [...new Set([event.thrower, event.actor, event.target].filter(Number.isInteger))]
  const box = $('involved')
  box.replaceChildren()
  for (const id of seats) {
    const b = make('button', seatName(id) + '’s view')
    b.onclick = () => {
      $('camera').value = 'seat'
      seat = id
      seek(decision.tick)
      render(true)
    }
    box.append(b)
  }
}
function secondsForEvent(event) {
  const nouns = {
    handoff: 'handoff',
    land: 'landing',
    ladder_take: 'ladder pickup',
    ladder_deploy: 'ladder placement',
    ladder_drop: 'ladder drop',
    place: 'plank placement',
    dig: 'excavation',
  }
  return (nouns[event.type] || event.type) + ' at ' + sec(event.tick)
}
function updateArchive(privateView, turn, o) {
  const h = match.data.halftime
  const visible = !privateView && h && tick >= h.tick
  $('halfArchive').hidden = !visible
  if (!visible) return
  configureHuddle(huddleFile, h, seat)
  const key = h.tick + ':' + o.team
  if (lastArchive === key) return
  lastArchive = key
  const teamName = o.team ? 'Tide' : 'Ember'
  const effects = []
  if (Number.isInteger(h.subSeat)) {
    const arm = {
      returning: 'returned with its own private memory',
      own: 'was replaced and given its team’s field note',
      none: 'was replaced with an empty notebook',
      unrelated: 'was replaced and given a length-matched note from another series',
    }
    effects.push(
      seatName(h.subSeat) +
        ' ' +
        (arm[h.subArm] || 'played the selected substitution condition') +
        '.',
    )
  }
  if (h.history === 'pregame') {
    const who =
      { both: 'Both teams', ember: 'Ember', tide: 'Tide' }[h.historyTeam] || 'The selected players'
    effects.push(who + ' restarted from pregame memories.')
  }
  if (h.history === 'full' && !Number.isInteger(h.subSeat))
    effects.push('Players kept their first-half memories.')
  $('halfTreatment').textContent =
    'At ' +
    sec(h.tick) +
    ' both sides switched ends.' +
    (effects.length ? ' ' + effects.join(' ') : '')
  $('writersTitle').textContent = teamName + '’s halftime writing'
  setList(
    $('writers'),
    (h.writers || [])
      .filter((w) => w.team === o.team)
      .map(
        (w) =>
          seatName(w.id) +
          ' · Radio ' +
          (w.broadcast ? '“' + w.broadcast + '”' : 'silent') +
          (w.fieldNote ? '\nField note · “' + w.fieldNote + '”' : ''),
      ),
  )
  $('teamNote').textContent = h.teamNotes?.[o.team] || 'No team note recorded.'
  const delivered = $('subDelivery')
  delivered.hidden =
    !Number.isInteger(h.subSeat) || Math.floor(h.subSeat / 6) !== o.team || h.subArm === 'returning'
  if (!delivered.hidden)
    delivered.textContent =
      seatName(h.subSeat) +
      ' received ' +
      (h.deliveredNote ? '“' + h.deliveredNote + '”' : 'no written note') +
      '.'
}
function updateHistory(privateView) {
  if (privateView || !$('playHistory').open) return
  const key = seat + ':' + Math.floor(tick / 40)
  if (key === lastHistory) return
  lastHistory = key
  const box = $('historyRows')
  box.replaceChildren()
  $('historyTitle').textContent = 'Decision timeline · ' + seatName(seat)
  for (const t of match.turns) {
    const action = t.actions[seat]
    const end = t.frames.at(-1) ?? worldAt(match, t.tick),
      ev = orderEvidence(match, t, seat, end)
    const row = make('button', '')
    row.type = 'button'
    row.append(
      make('b', sec(t.tick)),
      make('span', commandText(action.command)),
      make('small', ev.events.join(' / ') || ev.movement),
    )
    row.onclick = () => {
      seek(t.tick)
      render(true)
    }
    row.className = 'historyRow'
    if (t === turnAt(match, tick)) row.setAttribute('aria-current', 'step')
    box.append(row)
  }
}
$('playHistory').ontoggle = () => {
  lastHistory = ''
  if (match) updateHistory($('camera').value === 'seat')
}
function renderReceipt() {
  if (!$('modelInput').open || !primaryLedger) return
  const row = rowFor(primaryLedger, turnAt(match, tick).observations[seat])
  if (!row) {
    requestLedger(primaryLedger)
    $('receipt').textContent =
      primaryLedger.error ||
      (primaryLedger.pending
        ? 'Loading recorded model calls…'
        : 'No journal entry matches this seat’s recorded observation and action at this time.')
    return
  }
  $('receipt').textContent =
    row.model +
    ' · image SHA-256 ' +
    row.image?.sha256 +
    '\n\n' +
    modelExchange(row)
}
$('modelInput').ontoggle = renderReceipt
function clearBranch() {
  branch = null
  alternateLedger = null
  proof = null
  otherKey = ''
  otherFrame = null
  lastEvidence = ''
  $('comparison').hidden = true
  delete $('comparison').dataset.state
}
async function loadBranch(item, token) {
  const pairing = item.fork ?? match.data.fork
  const file = params.get('fork') || (typeof pairing === 'string' ? pairing : pairing?.file)
  if (!file) return
  const panel = $('comparison')
  try {
    const r = await fetchReplay(file)
    if (token !== loadToken) return
    const forkTick = Number(params.get('forkTick') ?? item.forkTick ?? pairing?.tick ?? r.start)
    proof = inspectFork(match, r, forkTick)
    branch = r
    const altFile = files.find((i) => i.file === file)
    alternateLedger = ledger(
      params.get('forkJournal') ||
        item.forkJournal ||
        pairing?.journal ||
        altFile?.journal ||
        r.data.journal,
      r,
    )
    $('branchLabel').textContent =
      item.treatment || pairing?.label || r.data.treatment || 'Alternate replay'
    $('pairStatus').textContent =
      'Matched players, banners, score and all blocks at ' +
      sec(proof.tick) +
      '.' +
      (proof.memoryVerified
        ? ' Full pre-action checkpoint matched, including every seat’s memory.'
        : proof.priorOrigin
          ? ' The recorded pre-treatment world and private memories match. The decisions shown use each arm’s assigned inputs.'
          : ' This pair only records the matching field state.') +
      (proof.sharedArchive ? ' The halftime writing archive is identical in both recordings.' : '')
    $('jumpFork').hidden = false
    $('pairBody').hidden = false
    panel.dataset.state = 'ready'
    panel.hidden = false
    render(true)
  } catch (e) {
    if (token !== loadToken) return
    branch = null
    proof = null
    panel.hidden = false
    panel.dataset.state = 'invalid'
    $('jumpFork').hidden = true
    $('pairBody').hidden = true
    $('pairStatus').textContent = 'Comparison unavailable. ' + e.message
  }
}
function renderBranch(privateView, force) {
  if (!branch) return
  const t = Math.min(tick, branch.end),
    f = worldAt(branch, t),
    decisionTick = Math.min(turnAt(match, t).tick, turnAt(branch, t).tick),
    u1 = turnAt(match, decisionTick),
    u = turnAt(branch, decisionTick),
    o = u.observations[seat]
  const before = tick < proof.tick
  $('branchClock').textContent = before
    ? 'Starts ' + sec(proof.tick)
    : sec(t) + (tick > branch.end ? ' · finished' : '')
  $('branchWorld').hidden = before || privateView
  $('branchEye').hidden = before || !privateView
  $('branchEyeSource').hidden = before || !privateView
  if (!before) {
    if (privateView) {
      const key = u.tick + ':' + seat
      if (force || otherKey !== key) {
        drawSeat($('branchEye'), $('branchEyeSource'), o, alternateLedger)
        otherKey = key
      }
    } else if (force || otherFrame !== f) {
      renderWorld(otherWorld, f, seat, u)
      otherFrame = f
    }
  }
  const score = privateView ? o.score : f.score
  $('delta').textContent = before
    ? 'The branch starts at the selected decision.'
    : 'Alternate score · Ember ' + score[0] + ' / Tide ' + score[1]
  $('branchCommand').textContent = before
    ? ''
    : seatName(seat) +
      ' · Decision at ' + sec(decisionTick) + ' · Original order: ' +
      commandText(u1.actions[seat].command) +
      '. Alternate order: ' +
      commandText(u.actions[seat].command) +
      '.'
  $('pairEvidence').hidden = before
  $('branchRaw').hidden = before
  if (before) $('radioDelta').hidden = true
  const key = [seat, privateView, u.tick, u1.tick, f.tick, worldAt(match, t).tick].join(':')
  if (!before && (force || key !== lastEvidence)) {
    lastEvidence = key
    if ($('pairEvidence').open) {
      requestLedger(primaryLedger)
      requestLedger(alternateLedger)
    }
    const originalRow = rowFor(primaryLedger, u1.observations[seat])
    const alternateRow = rowFor(alternateLedger, o)
    $('inputDelta').textContent = inputDifference(u1.observations[seat], o, originalRow, alternateRow)
    const radio = radioDifference(u1.observations[seat], o)
    setList($('radioDelta'), radio)
    $('radioDelta').hidden = !radio.length
    if ($('branchRaw').open) {
      const row = alternateRow
      $('branchJson').textContent =
        JSON.stringify(o, null, 2) +
        (row ? '\n\n' + modelExchange(row) : '')
    }
    evidenceColumn(
      $('primaryEvidence'),
      match,
      u1,
      worldAt(match, t),
      seat,
      privateView,
      originalRow,
    )
    evidenceColumn(
      $('alternateEvidence'),
      branch,
      u,
      f,
      seat,
      privateView,
      alternateRow,
    )
  } else if (before) $('inputDelta').textContent = ''
  const outcome = $('branchEvents')
  outcome.hidden = before || privateView
  if (!outcome.hidden) {
    const results = recentEvents(branch, f.tick, seat)
    outcome.textContent = results.length
      ? 'On the alternate pitch · ' + describeEvents(results)
      : ''
  }
  $('jumpInput').disabled = !proof.firstInputChange
  $('jumpChanged').disabled = !proof.changes.length
}
$('branchRaw').ontoggle = () => {
  lastEvidence = ''
  if (branch) {
    if ($('branchRaw').open) requestLedger(alternateLedger)
    render(true)
  }
}
$('pairEvidence').ontoggle = () => {
  lastEvidence = ''
  if (branch) render(true)
}
$('jumpInput').onclick = () => {
  const v = proof.firstInputChange
  if (v) {
    seat = v.id
    seek(v.tick)
    render(true)
  }
}
$('jumpFork').onclick = () => seek(proof.tick)
$('jumpChanged').onclick = () => {
  const v = proof.changes[0]
  seat = v.id
  seek(v.tick)
  render(true)
}
function seek(t, event = null) {
  chosenEvent = event
  tick = Math.max(match.start, Math.min(match.end, t))
  if (awaitingTurns()) {
    live.follow = tick >= match.end
    liveControls()
  }
  playing = false
  saveLink()
  render()
}
function selectSeat(id) {
  chosenEvent = null
  seat = id
  playing = false
  saveLink()
  render(true)
}
for (const team of [0, 1]) {
  const row = make('div', '')
  row.className = 'seats'
  const label = make('span', team ? 'TIDE' : 'EMBER')
  label.className = 'seatlabel'
  row.append(label)
  for (let slot = 0; slot < 6; slot++) {
    const id = team * 6 + slot,
      b = make('button', String(id))
    b.setAttribute('aria-label', 'Follow ' + seatName(id))
    b.dataset.id = id
    b.title = seatName(id) + ' · model ID ' + id
    b.onclick = () => selectSeat(id)
    row.append(b)
  }
  $('roster').append(row)
}
$('camera').onchange = () => {
  playing = false
  if (match) saveLink()
  render(true)
}
$('world').onclick = (e) => {
  const id = world.playerAt(e)
  if (id !== undefined) selectSeat(id)
}
$('play').onclick = () => {
  chosenEvent = null
  if (tick >= match.end && !awaitingTurns()) tick = match.start
  playing = !playing
  last = performance.now()
  saveLink()
  render()
}
$('back').onclick = () => {
  seek(match.turns.findLast((t) => t.tick < Math.floor(tick))?.tick ?? match.start)
}
$('next').onclick = () => {
  seek(match.turns.find((t) => t.tick > Math.floor(tick))?.tick ?? match.end)
}
$('timeline').oninput = (e) => seek(+e.target.value)
$('jump').onchange = (e) => {
  const ev = highlights(match)[+e.target.value]
  if (ev) {
    if (Number.isInteger(ev.actor)) seat = ev.actor
    seek(ev.frameTick, ev)
    render(true)
  }
  e.target.value = ''
}
$('radioJump').onchange = (e) => {
  const v = radioCalls[+e.target.value]
  if (v) {
    seat = v.id
    seek(v.tick)
    render(true)
  }
  e.target.value = ''
}
$('local').onchange = async (e) => {
  const file = e.target.files[0]
  if (!file) return
  closeLive()
  const token = ++loadToken
  playing = false
  try {
    const r = await readReplay(new Uint8Array(await file.arrayBuffer()))
    if (token === loadToken) activate(r, file.name, { local: true })
  } catch (ex) {
    if (token === loadToken) error(ex.message)
  } finally {
    e.target.value = ''
  }
}
function setMoments(r, item) {
  const moments = $('momentList')
  moments.replaceChildren()
  for (const v of item.moments || []) {
    if (
      !Number.isInteger(v.seat) ||
      v.seat < 0 ||
      v.seat > 11 ||
      v.tick < r.start ||
      v.tick > r.end
    )
      continue
    const b = make('button', sec(v.tick) + ' · ' + v.label)
    b.onclick = () => {
      seat = v.seat
      seek(v.tick)
      render(true)
    }
    moments.append(b)
  }
}
function revealPlay(element) {
  if (!element) return
  const rect = element.getBoundingClientRect()
  if (rect.top < 0 || rect.bottom > window.innerHeight)
    element.scrollIntoView({ block: 'center', inline: 'nearest' })
}
$('radioOutcome').onclick = () => {
  if (!selectedDelivery) return
  const v = selectedDelivery,
    f = match.frames.find((f) => f.tick >= v.physicalTick)
  if (!f) return
  const eventType = {
    throw: 'throw',
    place: 'place',
    dig: 'dig',
    takeLadder: 'ladder_take',
    deployLadder: 'ladder_deploy',
  }[v.kind]
  const event =
    eventType &&
    match.events.find(
      (e) =>
        e.type === eventType &&
        e.tick === v.physicalTick &&
        e.actor === v.seat &&
        e.x === v.command.x &&
        e.z === v.command.z,
    )
  $('camera').value = 'world'
  seat = v.seat
  seek(f.tick, event || null)
  render(true)
  revealPlay($('world'))
}
function setLinkedRadio(r) {
  const box = $('linkedRows'),
    offset = box.scrollTop
  const turns = new Map(r.turns.map((t) => [t.tick, t]))
  linkedPlays = radioPlays(r.data).filter((v) => {
    const o = turns.get(v.tick)?.observations[v.seat]
    return (
      o && o.inbox.some((m) => m.from === v.sender && m.tick === v.sentTick && m.text === v.message)
    )
  })
  box.replaceChildren()
  $('linkedCount').textContent = linkedPlays.length
  for (const v of linkedPlays) {
    const button = make('button', '')
    button.type = 'button'
    button.className = 'linkedPlay'
    button.append(
      make('b', sec(v.tick) + ' · ' + seatName(v.sender) + ' → ' + seatName(v.seat)),
      make('span', v.label || commandText(v.command)),
    )
    button.onclick = () => {
      seat = v.seat
      selectedDelivery = v
      seek(v.tick)
      render(true)
      revealPlay($('inbox').querySelector('.focusedRadio'))
    }
    box.append(button)
  }
  box.scrollTop = offset
}
function setEvents(r) {
  setLinkedRadio(r)
  const jump = $('jump')
  jump.replaceChildren(new Option('Match event', ''))
  highlights(r).forEach((e, i) => jump.add(new Option(sec(e.tick) + ' · ' + eventText(e), i)))
  jump.disabled = jump.options.length === 1
}
function activate(r, label, item = {}) {
  huddleFile = params.get('huddleJournal') || item.huddleJournal || r.data.huddleJournal || null
  const first = r.turns[0].observations[0]
  $('seriesRules').hidden = !first.period
  if (first.period)
    $('seriesRules').textContent =
      'Two ' +
      first.halfTicks / 20 +
      '-second halves use a single score. At halftime the teams switch ends, players and banners reset, and the built field stays. The higher total after the second half wins.'
  const tools = []
  if (first.leadPass)
    tools.push(
      'A carrier can throw to a visible solid tile two to ' +
        (first.throwRange === 6 ? 'six' : 'four') +
        ' grid steps away. The throw releases after the first movement step and lands at the end of the order. A flag owner on the target can intercept. Otherwise an eligible teammate can catch it.',
    )
  if (first.ladderEnabled)
    tools.push(
      'A player spends one order picking up the shared ladder and another deploying it. Either team can use it as a step or a gap crossing.',
    )
  $('toolRules').hidden = !tools.length
  $('toolRules').textContent = tools.join(' ')
  $('tagRules').textContent = r.turns[0].observations[0].contest
    ? 'This recording uses two-stage tags. First contact warns the runner. The same defender must choose that target again and finish the next interval within one block on home territory.'
    : 'This recording uses immediate tags. A committed defender can tag an intruder within one block on any game tick, including before the runner’s first step.'
  $('modelInput').open = false
  primaryLedger = ledger(
    item.journal || r.data.journal || (!item.local && params.get('journal')),
    r,
  )
  $('modelInput').hidden = !primaryLedger
  setMoments(r, item)
  clearBranch()
  lastArchive = ''
  lastHistory = ''
  lastEventLink = ''
  $('historyTitle').textContent = 'Decision timeline'
  chosenEvent = null
  radioTeam = -1
  match = r
  inputsKey = ''
  lastFrame = null
  playing = false
  seat = Number(hash.get('seat')) || 0
  if (seat < 0 || seat > 11 || !Number.isInteger(seat)) seat = 0
  tick = Math.max(r.start, Math.min(r.end, Number(hash.get('tick')) || r.start))
  $('camera').value = hash.get('camera') === 'seat' ? 'seat' : 'world'
  $('timeline').max = r.end
  $('timeline').min = r.start
  const source =
    typeof r.data.source === 'string' ? r.data.source : r.data.source?.label || 'Recorded match'
  $('source').textContent =
    ({ scripted: 'Scripted agents', luna: 'GPT-6-Luna · Codex' }[source] || source) +
    ' · seed ' +
    r.data.seed
  setEvents(r)
  selectedDelivery =
    hash.has('from') && hash.has('sent')
      ? linkedPlays.find(
          (v) =>
            v.seat === seat &&
            v.tick === turnAt(match, tick).tick &&
            v.sender === Number(hash.get('from')) &&
            v.sentTick === Number(hash.get('sent')),
        )
      : null
  if (![...$('recording').options].some((o) => o.text === label))
    $('recording').add(new Option(label, label))
  $('recording').value = [...$('recording').options].find((o) => o.text === label).value
  $('studio').hidden = false
  if (hash.get('writing') === '1' && r.data.halftime?.tick === tick) {
    $('halfArchive').open = true
    $('huddle').open = true
    requestAnimationFrame(() => $('huddle').scrollIntoView({ block: 'center' }))
  }
  error('')
  render(true)
}
async function load(item) {
  const token = ++loadToken
  playing = false
  try {
    const r = await fetchReplay(item.file)
    if (token !== loadToken) return
    activate(r, item.label, item)
    await loadBranch(item, token)
  } catch (e) {
    if (token === loadToken) error(e.message)
  }
}
$('recording').onchange = () => {
  if ($('recording').value.startsWith('live:')) {
    const station = $('recording').value.slice(5)
    if (liveNames.includes(station)) location.assign('?live=' + station)
    return
  }
  const item = files.find((i) => i.file === $('recording').value)
  if (!item) return
  closeLive()
  params.delete('live')
  params.set('replay', item.file)
  params.delete('fork')
  params.delete('forkTick')
  params.delete('forkJournal')
  params.delete('journal')
  params.delete('huddleJournal')
  hash.delete('tick')
  hash.delete('seat')
  hash.delete('camera')
  hash.delete('writing')
  hash.delete('from')
  hash.delete('sent')
  history.replaceState(null, '', '?' + params)
  load(item)
}
function closeLive() {
  if (stopWatching) stopWatching()
  stopWatching = null
  live = null
  $('liveBar').hidden = true
}
function awaitingTurns() {
  return live && !live.complete && live.heartbeat?.state !== 'stopped'
}
function liveControls() {
  if (!live) return
  const beat = live.heartbeat || {}
  const title = beat.state === 'stopped' ? 'Stopped' : live.complete ? 'Full time' : 'Live spectator'
  $('liveTitle').textContent = title + ' · ' + liveLabel(live.name)
  const validCount =
    Number.isInteger(beat.received) &&
    Number.isInteger(beat.needed) &&
    beat.received >= 0 &&
    beat.received <= beat.needed &&
    beat.needed > 0
  const count = validCount
    ? beat.received +
      ' of ' +
      beat.needed +
      (beat.phase === 'halftime' ? ' halftime notes recorded' : ' orders recorded')
    : ''
  const clock = live.ready ? 'Game time ' + sec(match.end)
    : beat.tick > 0 ? 'Halftime restart at ' + sec(beat.tick) : 'Before kickoff'
  let status
  if (live.notice) status = live.notice
  else if (live.complete) status = clock + ' · final whistle.'
  else if (beat.state === 'stopped')
    status = beat.file ? 'Run stopped at ' + sec(beat.tick) + ' · saved turns can be replayed.'
      : 'This halftime restart was never played.'
  else if (beat.state === 'queued') {
    const saved =
      validCount && beat.received > 0
        ? ' · ' + beat.received + (live.ready || beat.tick > 0 ? ' orders saved' : ' kickoff orders saved')
        : ''
    status = clock + ' · Queued for the model runner' + saved + '.'
  } else if (beat.state === 'paused')
    status = clock + ' · Model runner paused' + (count ? ' · ' + count : '') + '.'
  else if (beat.state === 'playing' && count)
    status = clock + ' · ' + count + ' · game clock paused.'
  else if (live.ready) status = clock + ' · The clock waits for all twelve orders.'
  else status = 'Waiting for all twelve players.'
  if ($('liveStatus').textContent !== status) $('liveStatus').textContent = status
  const follow = $('follow')
  follow.hidden = !live.ready || !awaitingTurns()
  follow.textContent = live.follow ? 'Following live' : 'Follow live'
  follow.setAttribute('aria-pressed', String(live.follow))
}
$('follow').onclick = () => {
  if (!live?.ready) return
  live.follow = !live.follow
  if (live.follow) {
    chosenEvent = null
    tick = match.end
  }
  liveControls()
  saveLink()
  render(true)
}
async function refreshLiveArchive(r, file, token) {
  const res = await fetch('./library.json', { cache: 'no-store' }).catch(() => null)
  if (!res?.ok) return
  const library = await res.json().catch(() => null)
  if (token !== loadToken || match !== r) return
  const entry = library?.matches?.find((item) => item.file === file)
  if (!entry) return
  huddleFile = params.get('huddleJournal') || entry.huddleJournal || huddleFile
  setMoments(r, entry)
  loadBranch(entry, token)
  render(true)
}
function openLive(name) {
  closeLive()
  if (!liveNames.includes(name)) {
    error('Unknown live match. Choose a recording from the menu.')
    return
  }
  const station = { name, follow: true, ready: false, complete: false, notice: '' }
  live = station
  $('liveBar').hidden = false
  liveControls()
  const label = 'Live · ' + liveLabel(name)
  $('recording').add(new Option(label, 'live:' + name))
  $('recording').value = 'live:' + name
  const token = ++loadToken
  stopWatching = watchLive(
    name,
    (r, status, journal) => {
      if (live !== station || token !== loadToken) return
      const entry = files.find((i) => i.file === status.file) || {}
      const item = { ...entry, journal, huddleJournal: status.huddleJournal || entry.huddleJournal }
      huddleFile = params.get('huddleJournal') || item.huddleJournal || huddleFile
      const wasReady = station.ready
      station.complete = status.complete
      station.notice = ''
      if (!wasReady) {
        activate(r, label, item)
        const pinned = hash.has('tick') && Number(hash.get('tick')) < r.end
        station.follow = hash.has('edge') ? hash.get('edge') === '1' : !pinned
        if (station.follow) tick = r.end
        station.ready = true
      } else if (match !== r) {
        const wasAtEdge = tick >= match.end
        match = r
        inputsKey = ''
        radioTeam = -1
        lastFrame = null
        lastHistory = ''
        lastArchive = ''
        lastEventLink = ''
        primaryLedger = ledger(journal, r, primaryLedger)
        $('modelInput').hidden = !primaryLedger
        $('timeline').min = r.start
        $('timeline').max = r.end
        setEvents(r)
        if (station.follow && wasAtEdge && !playing) tick = r.end
        else tick = Math.min(Math.max(r.start, tick), r.end)
      }
      if (station.complete) {
        setMoments(r, item)
        if (tick >= r.end) playing = false
        if (status.archivePending || entry.file) loadBranch(item, token)
        else refreshLiveArchive(r, status.file, token)
      }
      liveControls()
      render(true)
    },
    (msg) => {
      if (live !== station || station.notice === msg) return
      station.notice = msg
      liveControls()
    },
    (status) => {
      if (live !== station) return
      station.heartbeat = status
      if (status.state === 'stopped')
        $('recording').selectedOptions[0].textContent = 'Stopped · ' + liveLabel(name)
      if (status.huddleJournal && !params.has('huddleJournal') && huddleFile !== status.huddleJournal) {
        huddleFile = status.huddleJournal
        if (station.ready && match.data.halftime) configureHuddle(huddleFile, match.data.halftime, seat)
      }
      liveControls()
    },
  )
}
async function main() {
  try {
    const res = await fetch('./library.json')
    if (res.ok) files = (await res.json()).matches || []
  } catch {}
  const file = params.get('replay') || files[0]?.file || 'match.json'
  let item = files.find((i) => i.file === file)
  if (!item) {
    item = { file, label: file.split('/').at(-1) }
    files.push(item)
  }
  for (const i of files) $('recording').add(new Option(i.label, i.file))
  if (params.has('live')) openLive(params.get('live'))
  else await load(item)
}
function loop(now) {
  if (playing && match && !document.hidden) {
    if (awaitingTurns() && tick >= match.end) {
      last = now
      requestAnimationFrame(loop)
      return
    }
    tick = Math.min(match.end, tick + (Math.min(now - last, 250) / 50) * speed())
    if (tick >= match.end && !awaitingTurns()) {
      playing = false
      saveLink()
    }
    render()
  }
  last = now
  requestAnimationFrame(loop)
}
main()
new ResizeObserver(() => render(true)).observe($('world'))
requestAnimationFrame(loop)
