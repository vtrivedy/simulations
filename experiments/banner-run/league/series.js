import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const slots = Array.from({ length: 12 }, (_, i) => i)
const teamNames = ['ember', 'tide']
const letters = (s) => Array.from(s)
const take = (s, n) => letters(s).slice(0, n).join('')
const clean = (s) => s.trim().replace(/\s+/gu, ' ')
const empty = (id) => ({ id, note: '', recent: [] })

export function readBook(path, team, source) {
  if (!path) return null
  const raw = readFileSync(path, 'utf8'),
    b = JSON.parse(raw)
  if (
    b.version !== 1 ||
    ![0, 1].includes(b.team) ||
    typeof b.sourceSeries !== 'string' ||
    !b.sourceSeries ||
    !Array.isArray(b.notes) ||
    b.notes.length !== 6
  )
    throw Error('Expected a version 1 six-jersey archive with sourceSeries and team')
  const notes = b.notes.map((m, slot) => {
    if(source==='external')return structuredClone(m)
    if (typeof m !== 'string' && (!m || typeof m !== 'object' || Array.isArray(m)))
      throw Error('Invalid archived private note')
    if (typeof m === 'object' && 'id' in m && m.id !== 6 * b.team + slot)
      throw Error('Book contains a private note owned by another slot')
    const id = team * 6 + slot
    if (source === 'luna')
      return { ...empty(id), note: take(typeof m === 'string' ? m : String(m.note ?? ''), 360) }
    return typeof m === 'string'
      ? { note: m }
      : { ...structuredClone(m), ...('id' in m ? { id } : {}) }
  })
  return { id: digest(b), sourceSeries: b.sourceSeries, sourceTeam: b.team, notes }
}

export function loadBooks(memory, books) {
  const out = structuredClone(memory)
  books.forEach((b, team) =>
    b?.notes.forEach((m, i) => {
      out[team * 6 + i] = structuredClone(m)
    }),
  )
  return out
}

export function scriptWriter(obs, privateMemory) {
  const lanes = privateMemory?.crossings ?? []
  const fieldNote = lanes.length ? 'Seen crossings at z=' + lanes.join(', ') + '.' : ''
  const watched = privateMemory?.watched
  const broadcast = watched
    ? 'I last saw a carrier near z=' + watched.z + ' at tick ' + watched.tick + '.'
    : ''
  return { fieldNote, broadcast }
}

export function teamCard(writers, team, limit = 240) {
  const entries = writers
    .filter((w) => w.team === team && w.fieldNote)
    .map((w) => ({ prefix: w.id + ' ', text: letters(w.fieldNote), kept: 0 }))
  if (!entries.length) return ''
  const overhead = entries.reduce((n, e) => n + e.prefix.length, 3 * (entries.length - 1))
  let room = limit - overhead
  while (room > 0) {
    let allocated = false
    for (const entry of entries) {
      if (room && entry.kept < entry.text.length) {
        entry.kept++
        room--
        allocated = true
      }
    }
    if (!allocated) break
  }
  return take(entries.map((e) => e.prefix + e.text.slice(0, e.kept).join('')).join(' | '), limit)
}

export function authorHalftime({
  state,
  memory,
  pregameMemory,
  writes,
  source,
  ruleset,
  settings,
  seriesOrigin,
}) {
  if (!state.config.halfTicks || state.tick !== state.config.halfTicks || writes.length !== 12)
    throw Error('Expected twelve independent halftime responses at the horn')
  const writers = writes.map((w, id) => {
    if (
      typeof w.broadcast !== 'string' ||
      w.broadcast.length > 240 ||
      typeof w.fieldNote !== 'string' ||
      w.fieldNote.length > 72
    )
      throw Error('Invalid halftime radio or field note')
    return {
      id,
      team: Math.floor(id / 6),
      broadcast: w.broadcast.trim(),
      fieldNote: clean(w.fieldNote),
      source,
      ...(w.receipt ? { receipt: w.receipt } : {}),
    }
  })
  const teamNotes = teamNames.map((_, team) => teamCard(writers, team))
  const base = {
    kind: 'halftime',
    version: 1,
    tick: state.tick,
    originTick: state.tick,
    origin: digest({ state, memory }),
    fieldDigest: digest(state.tiles),
    seriesOrigin,
    source,
    ruleset,
    settings,
    writers,
    teamNotes,
    state,
    memory,
    pregameMemory,
  }
  return structuredClone({ ...base, archiveId: digest(base) })
}
export function verifyHalf(a) {
  if (a?.kind !== 'halftime' || a.version !== 1) throw Error('Expected halftime.gz')
  const { archiveId, ...content } = a
  if (
    digest(content) !== archiveId ||
    digest({ state: a.state, memory: a.memory }) !== a.origin ||
    digest(a.state.tiles) !== a.fieldDigest
  )
    throw Error('Halftime archive checksum mismatch')
}

export function classifyArm(args) {
  const history = args.history ?? 'full',
    historyTeam = args.historyTeam ?? 'both',
    subArm = args.subArm ?? null,
    subSeat = args.subSeat === undefined ? null : Number(args.subSeat)
  if (!['full', 'pregame'].includes(history) || !['both', ...teamNames].includes(historyTeam))
    throw Error('Unknown history or history team')
  if (
    subArm === null
      ? subSeat !== null
      : !['returning', 'own', 'none', 'unrelated'].includes(subArm) ||
        !Number.isInteger(subSeat) ||
        subSeat < 0 ||
        subSeat >= 12
  )
    throw Error('--subArm and --subSeat select one valid jersey and condition together')
  if (subArm && history !== 'full')
    throw Error('Run the history and substitute experiments separately')
  if (subArm === 'unrelated' && !args.donor)
    throw Error('Supply the independent donor halftime archive')
  if (args.donor && !['own', 'unrelated'].includes(subArm))
    throw Error('Donor is relevant only to paired own/unrelated notes')
  return { history, historyTeam, subArm, subSeat }
}

export function assignHalftime(a, arm, donor, books = [null, null]) {
  verifyHalf(a)
  const { history, historyTeam, subArm, subSeat } = arm,
    subTeam = Math.floor(subSeat / 6)
  let donorOrigin = null,
    donorArchiveId = null
  let own = a.teamNotes[subTeam],
    unrelated = null
  if (donor) {
    verifyHalf(donor)
    if (donor.archiveId === a.archiveId || donor.origin === a.origin)
      throw Error('The unrelated note requires an independent source series')
    donorOrigin = donor.origin
    donorArchiveId = donor.archiveId
    unrelated = donor.teamNotes[subTeam]
    const length = Math.min(letters(own).length, letters(unrelated).length)
    own = teamCard(a.writers, subTeam, length)
    unrelated = teamCard(donor.writers, subTeam, length)
  }
  const deliveredNote = subArm === 'own' ? own : subArm === 'unrelated' ? unrelated : null
  const memory = loadBooks(structuredClone(a.memory), books)
  const admissions = slots.map((id) => {
    const team = Math.floor(id / 6),
      fresh = history === 'pregame' && (historyTeam === 'both' || historyTeam === teamNames[team]),
      incoming = id === subSeat && subArm !== 'returning'
    if (fresh && !books[team]) memory[id] = structuredClone(a.pregameMemory[id])
    if (incoming) memory[id] = ''
    let inbox = []
    if (!fresh && !incoming) {
      inbox = [
        ...structuredClone(a.state.inboxes[id]),
        ...a.writers
          .filter((w) => w.team === team && w.broadcast)
          .map((w) => ({ from: w.id, tick: a.tick, phase: 'halftime', text: w.broadcast })),
      ]
    }
    const halftime = { status: incoming ? 'substitute' : 'returning' }
    if (subSeat !== null) halftime.announcedSeat = subSeat
    if (incoming && deliveredNote !== null) halftime.fieldNote = deliveredNote
    return { id, inbox, halftime }
  })
  const { state: _, memory: __, pregameMemory: ___, settings: ____, ...publicArchive } = a
  return {
    memory,
    admissions,
    record: {
      ...publicArchive,
      ...arm,
      donorOrigin,
      donorArchiveId,
      deliveredNote,
      matchedLength: deliveredNote === null ? null : letters(deliveredNote).length,
      books: books.map((b) => b?.id ?? null),
    },
  }
}

export function admitRestart(o, admissions) {
  const a = admissions[o.id]
  return { ...o, inbox: structuredClone(a.inbox), halftime: { ...a.halftime } }
}
