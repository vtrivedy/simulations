import { createWorldView } from './world.js'
const $ = (id) => document.getElementById(id)
const canvas = $('arena')
const world = createWorldView(canvas)
let state = null,
  replay = null,
  heatIndex = 0,
  cursor = 0,
  playing = false,
  stamp = performance.now()
let driver = sessionStorage.getItem('block-party-driver') || '',
  selected = 'bridge',
  hover = null,
  message = '',
  messageUntil = 0,
  toolsKey = ''
const held = new Set()
let radioTeam = 0,
  radioKey = ''
$('liveTeam').onchange = () => {
  radioTeam = Number($('liveTeam').value)
  radioKey = ''
  $('liveLog').replaceChildren()
  refresh()
}
function updateRadio() {
  const radio = state.radio
  $('radio').hidden = !!replay || !radio || radio.team !== radioTeam
  if ($('radio').hidden) return
  if (!$('liveTeam').options.length)
    state.teams.forEach((name, id) => $('liveTeam').add(new Option(name, id)))
  $('liveTeam').value = radioTeam
  const key = [state.round, radioTeam, radio.events.at(-1)?.seq].join('-')
  if (key === radioKey) return
  radioKey = key
  const lines = radio.events
    .slice()
    .reverse()
    .map((event) => {
      const li = document.createElement('li'),
        byline = document.createElement('strong')
      byline.textContent =
        state.players[event.id].name +
        ' · ' +
        {
          chat: 'team radio',
          route: 'route locked',
          placement: 'public build',
          pass: 'public build',
        }[event.type]
      const body =
        event.text ??
        (event.type === 'route'
          ? event.lanes.join(' → ')
          : event.type === 'pass'
            ? 'Passed.'
            : state.pieces[event.piece].label + ' at (' + event.x + ', ' + event.z + ').')
      li.append(byline, document.createTextNode(body))
      return li
    })
  $('liveLog').replaceChildren(...lines)
  if (!lines.length) $('liveLog').textContent = 'Waiting for the team’s opening messages.'
}
function say(text) {
  message = text
  messageUntil = performance.now() + 2800
}
async function post(path, data) {
  const res = await fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Driver': driver },
    body: JSON.stringify(data),
  })
  const body = await res.json()
  if (!res.ok) throw Error(body.error)
  return body
}
async function start(mode) {
  try {
    const data = await post('start', { mode })
    driver = data.driver || ''
    sessionStorage.setItem('block-party-driver', driver)
    replay = null
    toolsKey = ''
    held.clear()
    canvas.focus()
    await refresh()
  } catch (e) {
    say(e.message)
  }
}
$('play').onclick = () => start('play')
$('watch').onclick = () => start('watch')
function replayFrame() {
  const heat = replay.heats[heatIndex]
  let index = heat.frames.findIndex((f) => f.ms >= cursor)
  if (index < 0) index = heat.frames.length - 1
  return { heat, frame: heat.frames[index] }
}
function view(t) {
  if (!state) return
  let tiles = state.tiles,
    broken = state.broken,
    positions
  if (replay) {
    const { heat, frame } = replayFrame()
    tiles = heat.tiles
    broken = frame.broken
    positions = frame.positions
  } else
    positions = state.players.map((s, i) =>
      s.position && !(state.phase === 'race' && state.results[i])
        ? [s.position.x, s.position.y, s.position.z]
        : null,
    )
  const hoverCells = new Set()
  if (hover && canBuild())
    for (const [dx, dz] of state.pieces[selected].offsets)
      hoverCells.add(hover.x + dx + ',' + (hover.z + dz))
  const paths = []
  if (replay && replay.heats[heatIndex].trial && replay.ghosts) {
    const first = replay.heats[heatIndex].watchers[0]
    paths.push({
      points: replay.ghosts[Math.floor(first / 3)].points,
      color: '#684787',
      dashed: true,
    })
  }
  world.render({
    tiles,
    broken,
    positions,
    hoverCells,
    paths,
    labels: [replay?.model ? 'QWEN' : !replay && driver ? 'YOU' : ''],
  })
  const n = $('notice')
  const winners = state.teams.filter((_, i) => state.scores[i] === Math.max(...state.scores))
  const finalMessage =
    winners.length === 1 ? winners[0] + ' wins!' : winners.join(' & ') + ' tie for first.'
  n.textContent =
    t < messageUntil
      ? message
      : replay
        ? replay.heats[heatIndex].trial
          ? 'Dashed line · opponent’s recorded route'
          : replay.model
            ? 'Qwen2.5 · Ember 1'
            : 'Recorded Minecraft positions'
        : state.phase === 'complete'
          ? finalMessage
          : canBuild()
            ? 'Your build · select a piece, then click the course.'
            : state.events.at(-1) || 'Start on the left. Finish at the checkerboard.'
}
function canBuild() {
  return (
    !!state &&
    !replay &&
    !!driver &&
    state.phase === 'build' &&
    (state.round - 1) % 3 === 0 &&
    !state.placed.includes(0)
  )
}
canvas.onpointermove = (e) => {
  hover = world.pointAt(e)
}
canvas.onpointerleave = () => {
  hover = null
}
canvas.onpointerdown = async (e) => {
  if (!canBuild()) return
  const p = world.pointAt(e)
  try {
    await post('build', { piece: selected, ...p })
    await refresh()
  } catch (err) {
    say(err.message)
  }
}
function controls() {
  if (driver && !replay && state?.phase === 'race' && !state.results[0]) {
    const keys = Object.fromEntries([...held].map((k) => [k, true]))
    post('keys', keys).catch(() => {})
  }
}
const bindings = {
  KeyW: 'w',
  ArrowUp: 'w',
  KeyS: 's',
  ArrowDown: 's',
  KeyA: 'a',
  ArrowLeft: 'a',
  KeyD: 'd',
  ArrowRight: 'd',
  Space: 'jump',
}
for (const event of ['keydown', 'keyup'])
  window.addEventListener(event, (e) => {
    const k = bindings[e.code]
    if (!k || !driver || replay || state?.phase !== 'race') return
    e.preventDefault()
    if (event === 'keydown') held.add(k)
    else held.delete(k)
    controls()
  })
for (const button of document.querySelectorAll('[data-key]')) {
  button.onpointerdown = (e) => {
    e.preventDefault()
    button.setPointerCapture(e.pointerId)
    held.add(button.dataset.key)
    controls()
  }
  button.onpointerup = button.onpointercancel = () => {
    held.delete(button.dataset.key)
    controls()
  }
}
window.addEventListener('blur', () => {
  held.clear()
  controls()
})
setInterval(controls, 170)
function button(text, fn) {
  const b = document.createElement('button')
  b.textContent = text
  b.onclick = fn
  return b
}
function renderTools() {
  const bar = $('tools')
  const mode = replay ? 'replay' : canBuild() ? 'build' : 'none'
  if (mode === toolsKey) return
  toolsKey = mode
  bar.replaceChildren()
  if (mode === 'build')
    for (const [key, p] of Object.entries(state.pieces)) {
      const b = button(p.label, () => {
        selected = key
        toolsKey = ''
        renderTools()
      })
      b.className = key === selected ? 'selected' : ''
      bar.append(b)
    }
  if (mode === 'replay') {
    const select = document.createElement('select')
    select.setAttribute('aria-label', 'Replay heat')
    replay.heats.forEach((h, i) =>
      select.add(new Option(h.trial ? 'Ghost trial ' + h.trial : 'Round ' + h.round, i)),
    )
    select.onchange = () => {
      heatIndex = Number(select.value)
      cursor = 0
      playing = true
    }
    const pause = button('Pause', () => {
      playing = !playing
    })
    pause.id = 'pause'
    const slider = document.createElement('input')
    slider.type = 'range'
    slider.min = 0
    slider.step = 1
    slider.id = 'scrub'
    slider.setAttribute('aria-label', 'Replay time')
    slider.oninput = () => {
      cursor = Number(slider.value)
      playing = false
    }
    bar.append(
      select,
      pause,
      slider,
      button('Back to live', () => {
        replay = null
        toolsKey = ''
        update()
      }),
    )
  }
}
function update() {
  if (!state) return
  const idle = ['complete', 'lobby'].includes(state.phase)
  const count = state.players.filter((p) => p.connected).length
  const phaseLabels = {
    lobby: 'Starting grid',
    huddle: 'Team huddles',
    reply: 'Teammates replying',
    routing: 'Choosing routes',
    build: 'Build phase',
    ready: 'Get ready',
    race: 'Race live',
    recap: 'Round results',
    complete: 'Final scores',
  }
  $('phase').textContent = replay ? 'Replay' : phaseLabels[state.phase]
  $('clock').textContent = replay
    ? ''
    : idle
      ? state.phase === 'lobby'
        ? count + '/12 ready'
        : 'Match complete'
      : 'Round ' +
        state.round +
        '/' +
        state.rounds +
        ' · ' +
        Math.ceil(state.remaining / 1000) +
        's'
  $('play').disabled = !idle || count !== 12 || state.guest
  $('watch').disabled = !idle || count !== 12
  $('replayBox').hidden = !state.hasReplay || !!replay
  $('touch').hidden = !(
    driver &&
    !replay &&
    state.phase === 'race' &&
    matchMedia('(pointer:coarse)').matches
  )
  const showScores = replay
    ? replay.heats
        .slice(0, heatIndex + Number(cursor >= replay.heats[heatIndex].frames.at(-1).ms))
        .reduce((sum, h) => sum.map((n, i) => n + h.awards[i]), [0, 0, 0, 0])
    : state.scores
  $('scores').innerHTML = state.teams
    .map(
      (name, i) =>
        '<div class="team"><i class="swatch" style="background:' +
        state.colors[i] +
        '"></i><b>' +
        name +
        '</b><strong>' +
        showScores[i] +
        '</strong><small>PTS</small></div>',
    )
    .join('')
  $('helpTitle').textContent = driver && !idle ? 'Your seat · Ember 1' : 'How to play'
  $('help').textContent =
    driver && !idle
      ? 'W or ↑ runs toward the checkerboard. A and D steer across the course. Space jumps. Each team rotates its builder.'
      : 'Each team adds a piece, then everybody races. Reach the checkerboard for a point. If all twelve finish, the round is a draw.'
  renderTools()
  updateRadio()
}
async function openReplay(model = false) {
  try {
    const r = await fetch(model ? '/api/model-replay' : '/api/replay')
    if (!r.ok) throw Error('Replay unavailable.')
    replay = await r.json()
    replay.model = model
    heatIndex = 0
    cursor = 0
    playing = true
    toolsKey = ''
    update()
  } catch (e) {
    say(e.message)
  }
}
$('replay').onclick = () => openReplay()
$('modelReplay').onclick = () => openReplay(true)
let pending = false
async function refresh() {
  if (pending) return
  pending = true
  try {
    const observedDriver = driver
    const response = await fetch('/api/state?radio=' + radioTeam, {
      headers: { 'X-Driver': driver },
    })
    state = await response.json()
    if (driver === observedDriver && !state.you) driver = ''
    update()
  } catch {
    $('phase').textContent = 'Reconnecting'
  } finally {
    pending = false
  }
}
function animate(t) {
  if (replay) {
    const frames = replay.heats[heatIndex].frames,
      last = frames.at(-1).ms
    if (playing) cursor = Math.min(last, cursor + Math.min(100, t - stamp))
    if (cursor >= last) playing = false
    const bar = $('scrub')
    if (bar) {
      bar.max = last
      bar.value = cursor
      $('pause').textContent = playing ? 'Pause' : 'Play'
    }
  }
  stamp = t
  view(t)
  requestAnimationFrame(animate)
}
refresh().then(() => {
  if (location.hash === '#model') openReplay(true)
})
setInterval(refresh, 220)
requestAnimationFrame(animate)
