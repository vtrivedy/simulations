// Frames omit unchanged geometry. Resolve it once, outside the playback loop.
export function indexReplay(data) {
  const { initial, turns, final } = data
  if (!initial || !final || !Array.isArray(turns) || !turns.length)
    throw Error('This file has no recorded decisions.')
  if (initial.players?.length !== 12 || initial.flags?.length !== 2)
    throw Error('Expected twelve players and two banners.')
  let tiles = initial.tiles
  if (!Array.isArray(tiles)) throw Error('Initial pitch geometry is missing.')
  const frames = [],
    events = new Map()
  function add(snapshot) {
    if (!snapshot || !Number.isFinite(snapshot.tick)) throw Error('Invalid world snapshot.')
    const previous = frames.at(-1)
    if (previous && previous.tick > snapshot.tick) throw Error('Frame times run backwards.')
    if (Array.isArray(snapshot.tiles)) tiles = snapshot.tiles
    const f = { ...snapshot, tiles }
    if (previous?.tick === snapshot.tick) frames[frames.length - 1] = f
    else frames.push(f)
    for (const e of snapshot.events || [])
      events.has(JSON.stringify(e)) || events.set(JSON.stringify(e), { ...e, frameTick: f.tick })
  }
  add(initial)
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i]
    if (i && turns[i - 1].tick >= t.tick) throw Error('Decision times must increase.')
    if (t.observations?.length !== 12 || t.actions?.length !== 12)
      throw Error('A decision is missing a seat.')
    for (const f of t.frames) add(f)
  }
  add(final)
  return {
    data,
    frames,
    turns,
    events: [...events.values()].sort((a, b) => a.tick - b.tick),
    start: initial.tick,
    end: final.tick,
  }
}
export function atOrBefore(rows, tick) {
  let lo = 0,
    hi = rows.length - 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (rows[mid].tick <= tick) lo = mid
    else hi = mid - 1
  }
  return rows[lo]
}
export function worldAt(r, t) {
  return atOrBefore(r.frames, t)
}
export function turnAt(r, t) {
  return atOrBefore(r.turns, t)
}
export function seatName(id) {
  return (id < 6 ? 'Ember' : 'Tide') + ' ' + id
}
export function commandText(c) {
  if (!c) return 'No order recorded'
  if (c.op === 'go') return 'Run to (' + c.x + ', ' + c.z + ')'
  if (c.op === 'look')
    return 'Look ' + ({ N: 'north', E: 'east', S: 'south', W: 'west' }[c.dir] || c.dir)
  if (c.op === 'place') return 'Place a plank at (' + c.x + ', ' + c.z + ')'
  if (c.op === 'dig') return 'Dig at (' + c.x + ', ' + c.z + ')'
  if (c.op === 'throw') return 'Throw the banner to (' + c.x + ', ' + c.z + ')'
  if (c.op === 'takeLadder') return 'Pick up the ladder at (' + c.x + ', ' + c.z + ')'
  if (c.op === 'deployLadder') return 'Deploy the ladder at (' + c.x + ', ' + c.z + ')'
  if (c.op === 'pass') return 'Pass the banner to ' + seatName(c.target)
  if (c.op === 'tag') return 'Tag ' + seatName(c.target)
  return c.op === 'wait' ? 'Hold position' : JSON.stringify(c)
}
export function eventText(e) {
  const actor = Number.isInteger(e.actor) ? seatName(e.actor) : 'Referee'
  const location = Number.isInteger(e.x) ? ' at (' + e.x + ', ' + e.z + ')' : ''
  if (e.type === 'halftime') return 'Halftime · teams switched ends'
  if (e.type === 'throw') return actor + ' threw the banner toward (' + e.x + ', ' + e.z + ')'
  if (e.type === 'catch') return actor + ' caught ' + seatName(e.thrower) + '’s throw' + location
  if (e.type === 'intercept')
    return actor + ' intercepted ' + seatName(e.thrower) + '’s throw' + location
  if (e.type === 'land')
    return (
      seatName(e.thrower) +
      (e.result === 'horn'
        ? '’s throw expired at the horn'
        : e.result === 'void'
          ? '’s throw fell in the gap'
          : '’s throw fell loose') +
      location
    )
  if (e.type === 'ladder_take') return actor + ' took the ladder' + location
  if (e.type === 'ladder_deploy')
    return (
      actor +
      ' deployed the ladder' +
      (e.mode === 'climb' ? ' for climbing' : e.mode === 'bridge' ? ' across the gap' : '') +
      location
    )
  if (e.type === 'ladder_drop') return actor + ' dropped the ladder' + location
  if (e.type === 'capture') return actor + ' captured the banner'
  if (e.type === 'mark') return actor + ' made first contact with ' + seatName(e.target)
  if (e.type === 'tag') return actor + ' tagged ' + seatName(e.target)
  if (e.type === 'handoff') return actor + ' handed the banner to ' + seatName(e.target)
  if (e.text) return actor + ' · ' + e.text
  const verbs = {
    steal: 'stole a banner',
    pickup: 'picked up a banner',
    drop: 'dropped a banner',
    return: 'returned the banner',
    place: 'placed a plank',
    dig: 'dug a block',
    respawn: 'respawned',
    grab: 'grabbed a banner',
  }
  return (
    actor +
    ' ' +
    (verbs[e.type] || e.type) +
    (Number.isInteger(e.x) ? ' at (' + e.x + ', ' + e.z + ')' : '')
  )
}
async function decodeBytes(bytes) {
  if (bytes[0] === 31 && bytes[1] === 139) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
    return new Response(stream).text()
  }
  return new TextDecoder().decode(bytes)
}
export async function readReplay(bytes) {
  return indexReplay(JSON.parse(await decodeBytes(bytes)))
}
async function fetchBytes(file, options) {
  const url = new URL(file, location.href)
  if (url.origin !== location.origin)
    throw Error('Select a local recording or a file hosted with this studio.')
  const r = await fetch(url, options)
  if (!r.ok) throw Error('Could not read ' + url.pathname + ' (' + r.status + ').')
  return new Uint8Array(await r.arrayBuffer())
}
export async function fetchReplay(file, options) {
  return readReplay(await fetchBytes(file, options))
}
export async function fetchHuddleJournal(file, archive) {
  const text = await decodeBytes(await fetchBytes(file))
  const indexed = new Map()
  const duplicates = new Set()
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let row
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    if (!row || typeof row !== 'object') continue
    const writer = archive.writers.find((w) => w.id === row.id)
    if (!writer || row.tick !== archive.tick) continue
    const key = row.tick + ':' + row.id
    if (indexed.has(key)) duplicates.add(key)
    const valid = await matchesWriter(row, writer, archive)
    indexed.set(key, valid ? row : null)
  }
  for (const key of duplicates) indexed.delete(key)
  return indexed
}

async function matchesWriter(row, w, archive) {
  const o = row.observation,
    a = row.action,
    image = row.image
  if (
    !row.ok ||
    row.phase !== 'halftime-writing' ||
    o?.phase !== row.phase ||
    o.tick !== row.tick ||
    o.id !== row.id ||
    o.team !== w.team ||
    row.team !== w.team ||
    row.huddleArchiveId !== archive.archiveId ||
    !archive.archiveId ||
    !w.receipt?.signature ||
    row.signature !== w.receipt.signature ||
    !image?.pngBase64 ||
    image.sha256 !== w.receipt.imageSha256 ||
    !globalThis.crypto?.subtle ||
    typeof a?.broadcast !== 'string' ||
    a.broadcast.trim() !== w.broadcast ||
    typeof a.fieldNote !== 'string' ||
    a.fieldNote.trim().replace(/\s+/gu, ' ') !== w.fieldNote ||
    !row.priorMemory ||
    typeof row.prompt !== 'string' ||
    !row.prompt.includes('"privateMemory":' + JSON.stringify(row.priorMemory)) ||
    !same(row.response, a) ||
    typeof row.model !== 'string'
  )
    return false
  const input = new TextEncoder().encode(JSON.stringify([row.model, o, row.prompt, image.sha256]))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input))
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') === w.receipt.signature
}

export async function fetchJournal(file, replay) {
  const text = await decodeBytes(await fetchBytes(file))
  const rows = new Map()
  const turns = new Map(replay.turns.map((t) => [t.tick, t]))
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const {
      tick,
      id,
      model,
      ok,
      prompt,
      attempts,
      acceptedPrompt,
      image,
      response,
      priorMemory,
      observation,
      action,
    } = JSON.parse(line)
    const turn = turns.get(tick)
    if (!turn || !ok) continue
    if (same(turn.observations[id], observation) && same(turn.actions[id], action))
      rows.set(tick + ':' + id, {
        model,
        prompt,
        attempts,
        acceptedPrompt,
        image,
        response,
        priorMemory,
      })
  }
  return rows
}

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical)
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, canonical(v[k])]),
    )
  return v
}
export const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
function ordered(f) {
  return {
    score: f.score,
    period: f.period,
    ladder: f.ladder,
    players: [...f.players].sort((a, b) => a.id - b.id),
    tiles: [...f.tiles].sort((a, b) => a.z - b.z || a.x - b.x),
    flags: [...f.flags].sort((a, b) => a.team - b.team),
  }
}
// Compare visible field state and, when available, the complete pre-action checkpoint.
export function inspectFork(original, branch, tick) {
  if (original.data.seed !== branch.data.seed) throw Error('The two pitch seeds differ.')
  const x = worldAt(original, tick),
    y = worldAt(branch, tick)
  if (
    x.tick !== tick ||
    y.tick !== tick ||
    !original.turns.some((t) => t.tick === tick) ||
    !branch.turns.some((t) => t.tick === tick)
  )
    throw Error('The selected fork tick must be a recorded decision boundary in both files.')
  const left = turnAt(original, tick).checkpoint,
    right = turnAt(branch, tick).checkpoint
  const memoryVerified = !!left && left === right
  const ha = original.data.halftime,
    hb = branch.data.halftime
  const priorOrigin =
    !!ha &&
    !!hb &&
    ha.originTick === tick &&
    hb.originTick === tick &&
    /^[0-9a-f]{64}$/.test(ha.origin) &&
    ha.origin === hb.origin
  if (left && right && !memoryVerified && !priorOrigin)
    throw Error('The pre-action world and seat-memory checkpoint hashes differ.')
  const a = ordered(x),
    b = ordered(y)
  for (const key of Object.keys(a))
    if (!same(a[key], b[key])) throw Error('The ' + key + ' differ at the fork tick.')
  const changes = []
  let firstInputChange = null
  const other = new Map(branch.turns.map((t) => [t.tick, t]))
  for (const turn of original.turns) {
    if (turn.tick < tick || !other.has(turn.tick)) continue
    const paired = other.get(turn.tick)
    for (let id = 0; id < 12; id++) {
      if (!firstInputChange && !same(turn.observations[id], paired.observations[id]))
        firstInputChange = { tick: turn.tick, id }
      const before = turn.actions[id].command,
        after = paired.actions[id].command
      if (!same(before, after)) changes.push({ tick: turn.tick, id, before, after })
    }
  }
  const sharedArchive =
    priorOrigin && /^[0-9a-f]{64}$/.test(ha.archiveId) && ha.archiveId === hb.archiveId
  return { tick, changes, memoryVerified, priorOrigin, sharedArchive, firstInputChange }
}
