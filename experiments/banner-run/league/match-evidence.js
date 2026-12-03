import { commandText, eventText, same, seatName } from './replay-data.js'

export const seconds = (t) => (t / 20).toFixed(2) + ' s'
const cell = (p) => '(' + p.x + ', ' + p.z + ')'

export function onPlay(event, id) {
  return event.actor === id || event.target === id || event.thrower === id
}

export function endsText(o, frame) {
  const emberWest = frame
    ? frame.flags[0].home[0] < frame.flags[1].home[0]
    : o.home[0] < o.enemyHome[0] === (o.team === 0)
  return emberWest
    ? 'Ember defends west · Tide defends east'
    : 'Ember defends east · Tide defends west'
}

export function ladderText(ladder) {
  if (!ladder) return ''
  if (ladder.mode === 'carried') return seatName(ladder.carrier) + ' is carrying the ladder'
  const label =
    {
      loose: 'Ladder on the ground',
      bridge: 'Ladder bridging the gap',
      climb: 'Ladder set for climbing',
    }[ladder.mode] || 'Ladder'
  return label + ' at ' + cell(ladder)
}

export function flightText(flag) {
  const f = flag.flight
  return (
    seatName(f.thrower) + '’s throw → (' + f.toX + ', ' + f.toZ + '), due ' + seconds(f.landTick)
  )
}

export function sightText(o) {
  const opponents = o.players.filter((p) => p.team !== o.team)
  const bodies = opponents.length
    ? opponents.map((p) => seatName(p.id) + ' ' + cell(p)).join(' · ')
    : 'No opponents in sight'
  return bodies + ' · ' + o.tiles.length + ' visible cells'
}

export function receivedText(o) {
  return (
    o.inbox
      .map(
        (m) =>
          seatName(m.from) +
          ' · ' +
          (m.phase === 'halftime' ? 'halftime' : 'sent ' + seconds(m.tick)) +
          ' · “' +
          m.text +
          '”',
      )
      .join('\n') || 'No messages delivered.'
  )
}

export function moveText(turn, frame, id) {
  const from = turn.observations[id].self,
    to = frame.players.find((p) => p.id === id)
  if (frame.period && turn.observations[id].period && frame.period !== turn.observations[id].period)
    return 'Halftime reset · new spawn ' + cell(to)
  const prefix =
    cell(from) + (to.x === from.x && to.z === from.z ? ' · same tile' : ' → ' + cell(to))
  if (frame.tick === turn.tick) return cell(from) + ' when the order begins'
  if (to.wait) return prefix + ' · waiting to respawn'
  return prefix + ' · ' + (to.last || 'active')
}

export function orderEvidence(r, turn, id, frame) {
  const outcomes = r.events.filter(
    (e) => e.tick > turn.tick && e.frameTick <= frame.tick && onPlay(e, id),
  )
  return {
    movement: moveText(turn, frame, id),
    events: outcomes.map((e) => seconds(e.tick) + ' · ' + eventText(e)),
  }
}

function acceptedText(row) {
  if (typeof row.acceptedPrompt === 'string' && row.acceptedPrompt.length) return row.acceptedPrompt
  return row.attempts === 1 ? row.prompt : undefined
}

export function modelExchange(row) {
  const accepted = acceptedText(row)
  const attempts = Number.isSafeInteger(row.attempts) && row.attempts > 0 ? row.attempts : null
  const attempt = attempts ? ' · attempt ' + attempts : ''
  let heading = 'Recorded prompt · attempt count unavailable'
  if (accepted !== undefined) heading = 'Accepted prompt' + attempt
  else if (attempts > 1) heading = 'Initial prompt · wording of the accepted retry unavailable'
  const reply =
    accepted !== undefined || attempts ? 'Accepted model reply' + attempt : 'Recorded model reply'
  return (
    heading +
    '\n' +
    (accepted ?? row.prompt ?? 'Prompt text unavailable.') +
    '\n\n' +
    reply +
    '\n' +
    JSON.stringify(row.response, null, 2)
  )
}

export function inputDifference(a, b, original, alternate) {
  const fields = [
    ['terrain', 'tiles'],
    ['players in sight', 'players'],
    ['visible banners', 'flags'],
    ['ladder', 'ladder'],
    ['radio inbox', 'inbox'],
    ['halftime delivery', 'halftime'],
    ['own state', 'self'],
    ['score', 'score'],
    ['home end', 'home'],
    ['opposing end', 'enemyHome'],
    ['period', 'period'],
    ['legal orders', 'options'],
    ['lead-pass rule', 'leadPass'],
    ['maximum throw distance', 'throwRange'],
    ['contact', 'contest'],
  ]
  const changed = fields.filter(([, key]) => !same(a[key], b[key])).map(([label]) => label)
  if (!!a.planning !== !!b.planning) changed.push('the planning pause')
  else if (a.planning && b.planning) {
    if (!same(a.planning.own, b.planning.own)) changed.push('the player’s own draft')
    if (!same(a.planning.broadcasts, b.planning.broadcasts))
      changed.push('teammate broadcasts during the planning pause')
  }
  const observation = changed.length
    ? 'Recorded inputs differ in ' + changed.join(', ') + '.'
    : 'The recorded game observations match.'
  if (!original || !alternate) return observation
  const notes = [observation]
  if (!same(original.priorMemory, alternate.priorMemory))
    notes.push('The saved private memories differ.')
  if (
    original.image?.sha256 &&
    alternate.image?.sha256 &&
    original.image.sha256 !== alternate.image.sha256
  )
    notes.push('The attached images differ.')
  const left = acceptedText(original),
    right = acceptedText(alternate)
  if (
    !changed.length &&
    typeof original.prompt === 'string' &&
    typeof alternate.prompt === 'string' &&
    original.prompt !== alternate.prompt
  ) {
    const noun =
      original.attempts === 1 && alternate.attempts === 1 ? 'prompt' : 'recorded starting prompt'
    const extra = alternate.prompt.startsWith(original.prompt + '\n')
      ? alternate.prompt.slice(original.prompt.length + 1)
      : ''
    notes.push(
      extra && extra.length <= 200 && !extra.includes('\n')
        ? 'The alternate ' + noun + ' adds “' + extra + '”'
        : 'The ' + noun + ' texts differ.',
    )
  }
  if (
    !changed.length &&
    left !== undefined &&
    right !== undefined &&
    left !== right &&
    (original.acceptedPrompt || alternate.acceptedPrompt)
  ) {
    notes.push('The accepted prompts differ. Both are available in the recorded exchanges.')
  }
  for (const [label, row] of [
    ['original', original],
    ['alternate', alternate],
  ]) {
    if (acceptedText(row) !== undefined) continue
    if (row.attempts > 1)
      notes.push(
        'The ' +
          label +
          ' reply took ' +
          row.attempts +
          ' attempts. Only its initial prompt was recorded.',
      )
    else notes.push('The ' + label + ' recording has no attempt count.')
  }
  return notes.join(' ')
}

export function radioDifference(a, b) {
  const key = (m) => JSON.stringify([m.from, m.tick, m.phase || '', m.text])
  const extra = (left, right) => {
    const known = new Set(right.map(key))
    return left.filter((m) => !known.has(key(m)))
  }
  const admitted = (o) =>
    o.inbox.concat(
      (o.planning?.broadcasts || []).map((m) => ({ ...m, tick: o.tick, phase: 'planning' })),
    )
  const original = admitted(a),
    alternate = admitted(b)
  const lines = []
  for (const [arm, messages] of [
    ['Original', extra(original, alternate)],
    ['Alternate', extra(alternate, original)],
  ]) {
    for (const m of messages)
      lines.push(
        arm +
          ' only · ' +
          seatName(m.from) +
          (m.phase === 'planning' ? ' during the planning pause at ' : ' at ') +
          seconds(m.tick) +
          ' · “' +
          m.text +
          '”',
      )
  }
  return lines
}
function flagsText(o) {
  return (
    o.flags
      .map((f) => {
        const team = f.team === 0 ? 'Ember' : 'Tide'
        if (f.airborne) return team + ' banner airborne at ' + cell(f)
        if (Number.isInteger(f.carrier))
          return seatName(f.carrier) + ' carrying the ' + team + ' banner at ' + cell(f)
        return team + ' banner at ' + cell(f)
      })
      .join('\n') || 'No banner visible.'
  )
}
export function halftimeAdmission(o) {
  if (!o?.halftime) return ''
  const h = o.halftime
  const status =
    h.status === 'substitute'
      ? 'Incoming substitute'
      : Number.isInteger(h.announcedSeat)
        ? 'Returning player · announced jersey ' + seatName(h.announcedSeat)
        : 'Returning player'
  if (!('fieldNote' in h)) return status + ' · no field note delivered.'
  return status + ' · field note ' + (h.fieldNote ? '“' + h.fieldNote + '”' : 'was empty') + '.'
}

export function setList(el, lines) {
  el.replaceChildren()
  for (const line of lines) {
    const li = document.createElement('li')
    li.textContent = line
    el.append(li)
  }
}

export function evidenceColumn(el, r, turn, frame, id, privateView, receipt) {
  const o = turn.observations[id],
    action = turn.actions[id],
    record = orderEvidence(r, turn, id, frame)
  const rows = [
    ['Seen at ' + seconds(turn.tick), sightText(o)],
    ['Banner sightings', flagsText(o)],
    ['Received', receivedText(o)],
  ]
  if (receipt?.priorMemory && typeof receipt.priorMemory.note === 'string')
    rows.push(['Saved private note', receipt.priorMemory.note || 'Empty'])
  const h = halftimeAdmission(o)
  if (h) rows.push(['Halftime', h])
  rows.push(['Sent', action.message || 'Silent'], ['Order', commandText(action.command)])
  if (!privateView) {
    rows.push(['Movement to ' + seconds(frame.tick), record.movement])
    if (record.events.length) rows.push(['Referee record', record.events.join('\n')])
  }
  el.replaceChildren()
  for (const [label, value] of rows) {
    const dt = document.createElement('dt'),
      dd = document.createElement('dd')
    dt.textContent = label
    dd.textContent = value
    el.append(dt, dd)
  }
}
