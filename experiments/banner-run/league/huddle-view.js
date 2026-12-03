import { fetchHuddleJournal, seatName } from './replay-data.js'
import { modelExchange } from './match-evidence.js'
import { paintSeat } from './seat-camera.js'

const el = (id) => document.getElementById(id)
let source,
  file,
  archive,
  previousSeat,
  entries,
  shown,
  selection = 0

async function inspect() {
  if (!el('huddle').open || !archive) return
  const id = Number(el('huddleWriter').value)
  const key = source + ':' + id
  if (key === shown) return
  shown = key
  const own = ++selection
  el('huddleResult').hidden = true
  const unavailable = seatName(id) + '’s original halftime input is unavailable.'
  if (!file || !archive.writers.find((w) => w.id === id)?.receipt) {
    el('huddleStatus').textContent = unavailable
    return
  }
  el('huddleStatus').textContent = 'Loading ' + seatName(id) + '’s writing input…'
  try {
    if (!entries) {
      const book = fetchHuddleJournal(file, archive)
      entries = book
      book.catch(() => {
        if (entries === book) entries = null
      })
    }
    const row = (await entries).get(archive.tick + ':' + id)
    if (own !== selection) return
    if (!row) throw Error('Unmatched writer')
    const canvas = el('huddleImage'),
      label = el('huddleImageLabel')
    await paintSeat(canvas, label, row.observation, row, false, 'huddle-' + own)
    if (own !== selection) return
    if (canvas.dataset.source !== 'attachment') throw Error('Invalid attachment')
    label.textContent = 'Original image attached to the halftime writing input'
    el('huddleBroadcast').textContent = row.action.broadcast || 'Silent'
    el('huddleFieldNote').textContent = row.action.fieldNote || 'Empty'
    el('huddleNote').textContent = row.priorMemory.note || 'Empty'
    el('huddlePrior').textContent = JSON.stringify(row.priorMemory, null, 2)
    el('huddleExchange').textContent = modelExchange(row)
    const separateInitial =
      typeof row.acceptedPrompt === 'string' && row.acceptedPrompt !== row.prompt
    el('initialWritingPrompt').hidden = !separateInitial
    el('huddleInitial').textContent = separateInitial ? row.prompt : ''
    el('huddleStatus').textContent =
      seatName(id) +
      ' · ' +
      (row.tick / 20).toFixed(2) +
      ' s · writing before the roster announcement'
    const url = new URL(location.href)
    const focus = new URLSearchParams({ seat: id, tick: archive.tick, writing: 1 })
    if (url.searchParams.has('live')) focus.set('edge', '0')
    url.hash = focus
    el('huddleLink').href = url.href
    el('huddleResult').hidden = false
  } catch {
    if (own === selection) el('huddleStatus').textContent = unavailable
  }
}

export function configureHuddle(url, h, seat) {
  if (url === file && h === archive && previousSeat === seat) return
  const key = JSON.stringify([url, h.tick, h.archiveId, h.writers])
  const changed = source !== key
  archive = h
  if (changed) {
    source = key
    file = url
    entries = null
    shown = null
    selection++
    el('huddleResult').hidden = true
  }
  if (changed || previousSeat !== seat) {
    const writers = h.writers || []
    const options = writers
      .filter((w) => w.team === Math.floor(seat / 6))
      .map((w) => new Option(seatName(w.id), w.id))
    const select = el('huddleWriter')
    select.replaceChildren(...options)
    select.value = String(seat)
    previousSeat = seat
    inspect()
  }
}
el('huddle').ontoggle = () => {
  if (el('huddle').open) inspect()
  else {
    shown = null
    selection++
  }
}
el('huddleWriter').onchange = inspect
