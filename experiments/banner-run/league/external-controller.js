// Each call to the trusted controller receives the admitted inputs for one decision unit.
// Returned seat memories are the checkpointed continuation in either architecture.
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createReadStream, constants } from 'node:fs'
import { access, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { delimiter, dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { renderPOV } from './pov.js'
import { encodePNG } from './png.js'

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const plain = (o) => o !== null && typeof o === 'object' && !Array.isArray(o)
const strings = (a) =>
  Array.isArray(a) && a.every((v) => typeof v === 'string' && !v.includes('\0'))
export function wallTimeout(value, label = '--requestTimeoutMs') {
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < 1 || n > 2147483647)
    throw Error(label + ' requires an integer from 1 to 2147483647 milliseconds')
  return n
}
async function binary(name, cwd) {
  const options = name.includes('/')
    ? [resolve(cwd, name)]
    : (process.env.PATH ?? '').split(delimiter).map((p) => resolve(p || cwd, name))
  for (const path of options) {
    try {
      await access(path, constants.X_OK)
      if ((await stat(path)).isFile()) return await realpath(path)
    } catch (e) {
      if (!['ENOENT', 'EACCES', 'ENOTDIR'].includes(e.code)) throw e
    }
  }
  throw Error('Cannot find executable ' + name)
}
const stamp = (s) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].map(String).join('/')
async function fileHash(path) {
  const h = createHash('sha256')
  for await (const bytes of createReadStream(path)) h.update(bytes)
  return h.digest('hex')
}
export async function controllerSpec(value, fallback) {
  const selection = value ?? fallback
  if (['scripted', 'luna'].includes(selection))
    return { kind: selection, identity: { kind: selection } }
  const manifestPath = resolve(selection),
    cwd = dirname(manifestPath),
    contents = await readFile(manifestPath)
  const d = JSON.parse(contents)
  if (
    !plain(d) ||
    Object.keys(d).some(
      (k) => !['version', 'name', 'executable', 'args', 'files', 'timeoutMs', 'mode'].includes(k),
    ) ||
    d.version !== 1 ||
    ![undefined, 'seat', 'team'].includes(d.mode) ||
    typeof d.name !== 'string' ||
    !d.name.trim() ||
    typeof d.executable !== 'string' ||
    !d.executable.trim() ||
    !strings(d.args ?? []) ||
    !strings(d.files ?? [])
  )
    throw Error('Invalid external controller descriptor ' + manifestPath)
  const executable = await binary(d.executable, cwd),
    args = d.args ?? [],
    files = new Set(d.files ?? [])
  for (const a of args) {
    if (!a || a.startsWith('-')) continue
    try {
      if ((await stat(resolve(cwd, a))).isFile()) files.add(a)
    } catch (e) {
      if (!['ENOENT', 'ENOTDIR'].includes(e.code)) throw e
    }
  }
  const tracked = new Map(),
    checkFile = async (path) => {
      if (!tracked.has(path)) {
        const before = stamp(await stat(path, { bigint: true })),
          sha256 = await fileHash(path)
        if (stamp(await stat(path, { bigint: true })) !== before)
          throw Error('Controller dependency changed while hashing ' + path)
        tracked.set(path, { stamp: before, sha256 })
      }
      return tracked.get(path).sha256
    }
  const deps = []
  for (const name of [...files].sort())
    deps.push({ name, sha256: await checkFile(resolve(cwd, name)) })
  const declaration = {
    version: 1,
    name: d.name,
    ...(d.mode === 'team' ? { mode: 'team', observationScope: 'six-admitted-team-views' } : {}),
    executable: d.executable,
    args,
    executableSha256: await checkFile(executable),
    files: deps,
    ...(d.timeoutMs === undefined
      ? {}
      : { timeoutMs: wallTimeout(d.timeoutMs, 'descriptor.timeoutMs') }),
  }
  const id = hash(JSON.stringify(declaration))
  return {
    kind: 'external',
    executable,
    args,
    cwd,
    tracked,
    identity: { kind: 'external', id, manifestPath, ...declaration },
    timeout: declaration.timeoutMs,
  }
}
async function verifyFiles(spec) {
  for (const [file, pinned] of spec.tracked)
    if (stamp(await stat(file, { bigint: true })) !== pinned.stamp) {
      if ((await fileHash(file)) !== pinned.sha256)
        throw Error('Pinned controller dependency changed: ' + file)
      pinned.stamp = stamp(await stat(file, { bigint: true }))
    }
}
function call(spec, input) {
  return new Promise((resolveCall, reject) => {
    const child = execFile(
      spec.executable,
      spec.args,
      {
        cwd: spec.cwd,
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
        ...(spec.timeout ? { timeout: spec.timeout, killSignal: 'SIGKILL' } : {}),
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(
            Error(
              'Controller exited ' +
                (err.signal ?? err.code ?? 'unsuccessfully') +
                (stderr.trim() ? ' · ' + stderr.trim().slice(-600) : ''),
            ),
          )
          return
        }
        try {
          resolveCall(JSON.parse(stdout))
        } catch {
          reject(Error('Controller stdout must be one valid JSON value'))
        }
      },
    )
    child.stdin.on('error', (err) => {
      if (err.code !== 'EPIPE') reject(err)
    })
    child.stdin.end(input + '\n')
  })
}
function response(body, o, writing) {
  if (!plain(body)) throw Error('Expected a JSON object')
  if (writing) {
    if (
      typeof body.broadcast !== 'string' ||
      body.broadcast.length > 240 ||
      typeof body.fieldNote !== 'string' ||
      body.fieldNote.length > 72
    )
      throw Error('Expected a broadcast up to 240 characters and fieldNote up to 72')
    return { broadcast: body.broadcast, fieldNote: body.fieldNote }
  }
  if (
    typeof body.message !== 'string' ||
    body.message.length > 240 ||
    !Object.hasOwn(body, 'memory')
  )
    throw Error('Expected message up to 240 characters and a JSON memory value')
  const command = o.options.find((c) => isDeepStrictEqual(c, body.command))
  if (!command) throw Error('Command is outside this seat’s legal options')
  return { command, message: body.message, memory: body.memory }
}
async function atomic(path, bytes) {
  const temp = path + '.' + randomUUID() + '.tmp'
  await writeFile(temp, bytes)
  await rename(temp, path)
}
async function stored(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}
function seatInput(spec, o, memory) {
  const raster = renderPOV(o),
    png = encodePNG(raster),
    phase = o.phase === 'halftime-writing' ? 'halftime-writing' : 'play'
  const stamp = phase + '-tick-' + o.tick + '-seat-' + o.id
  const image = {
    mimeType: 'image/png',
    width: raster.width,
    height: raster.height,
    sha256: hash(png),
  }
  const packet = {
    version: 1,
    phase,
    observation: o,
    memory,
    image: { ...image, data: png.toString('base64') },
  }
  const signature = hash(JSON.stringify([1, spec.identity.id, phase, o, memory, image.sha256]))
  return {
    png,
    packet,
    stamp,
    signature,
    image: { ...image, path: 'external-images/' + stamp + '.png' },
  }
}
function seatReceipt(spec, entry, action) {
  const { observation: o, phase } = entry.packet
  return {
    ok: true,
    source: 'external',
    id: o.id,
    team: o.team,
    tick: o.tick,
    phase,
    controllerId: spec.identity.id,
    signature: entry.signature,
    image: entry.image,
    action,
    actionSha256: hash(JSON.stringify(action)),
  }
}
export function externalSeat(spec, dir) {
  const receiptDir = join(dir, 'external-receipts')
  const teamDir = join(dir, 'external-team-receipts')
  const pooled = spec.identity.mode === 'team'
  const ready = Promise.all(
    [join(dir, 'external-images'), receiptDir, ...(pooled ? [teamDir] : [])].map((p) =>
      mkdir(p, { recursive: true }),
    ),
  )
  async function single(o, memory) {
    await ready
    const e = seatInput(spec, o, memory)
    try {
      await verifyFiles(spec)
      const path = join(receiptDir, e.stamp + '.json'),
        imagePath = join(dir, e.image.path)
      const cached = await stored(path)
      if (cached) {
        if (
          cached.signature !== e.signature ||
          cached.actionSha256 !== hash(JSON.stringify(cached.action)) ||
          hash(await readFile(imagePath)) !== e.image.sha256
        )
          throw Error('Cached receipt or image differs from the pinned request')
        return response(cached.action, o, e.packet.phase === 'halftime-writing')
      }
      const action = response(
        await call(spec, JSON.stringify(e.packet)),
        o,
        e.packet.phase === 'halftime-writing',
      )
      await verifyFiles(spec)
      await atomic(imagePath, e.png)
      await atomic(path, JSON.stringify({ ...seatReceipt(spec, e, action), mode: 'seat' }))
      return action
    } catch (e2) {
      throw Error(spec.identity.name + ' ' + e.stamp + ': ' + e2.message, { cause: e2 })
    }
  }
  if (!pooled) return single

  async function decideTeam(seats) {
    await ready
    await verifyFiles(spec)
    const entries = seats.map(({ o, memory }) => seatInput(spec, o, memory))
    const {
      phase,
      observation: { team, tick },
    } = entries[0].packet
    const stamp = phase + '-tick-' + tick + '-team-' + team
    const admittedSeats = entries.map((e) => e.packet.observation.id)
    const signature = hash(JSON.stringify([1, spec.identity.id, entries.map((e) => e.signature)]))
    const groupPath = 'external-team-receipts/' + stamp + '.json'
    const inputs = entries.map((e) => ({
      id: e.packet.observation.id,
      observation: e.packet.observation,
      memory: e.packet.memory,
      image: e.image,
      seatInputSignature: e.signature,
    }))
    const header = {
      version: 1,
      ok: true,
      source: 'external',
      mode: 'team',
      observationScope: 'six-admitted-team-views',
      controllerId: spec.identity.id,
      phase,
      team,
      tick,
      admittedSeats,
      signature,
      inputs,
    }
    try {
      const cached = await stored(join(dir, groupPath))
      let outputs
      if (cached) {
        const { actions, actionsSha256, ...saved } = cached
        if (!isDeepStrictEqual(saved, header) || actionsSha256 !== hash(JSON.stringify(actions)))
          throw Error('Cached team receipt differs from the pinned request')
        outputs = actions
      } else {
        const packet = {
          version: 1,
          mode: 'team',
          phase,
          team,
          tick,
          seats: entries.map((e) => e.packet),
        }
        const reply = await call(spec, JSON.stringify(packet))
        outputs = reply?.seats
      }
      if (
        !Array.isArray(outputs) ||
        outputs.length !== 6 ||
        outputs.some((a) => !admittedSeats.includes(a?.id)) ||
        new Set(outputs.map((a) => a.id)).size !== 6
      )
        throw Error('Expected six unique seat ids belonging to this team')
      const actions = entries.map((e) => {
        const o = e.packet.observation,
          a = outputs.find((r) => r.id === o.id)
        try {
          return { id: o.id, ...response(a, o, phase === 'halftime-writing') }
        } catch (err) {
          throw Error('seat ' + o.id + ': ' + err.message)
        }
      })
      await verifyFiles(spec)
      // The joint result is the transaction. If a crash interrupts the six file projections,
      // resume rebuilds them from this one result and the original admitted requests.
      if (!cached)
        await atomic(
          join(dir, groupPath),
          JSON.stringify({ ...header, actions, actionsSha256: hash(JSON.stringify(actions)) }),
        )
      for (const [i, e] of entries.entries()) {
        const { id, ...action } = actions[i]
        const row = {
          ...seatReceipt(spec, e, action),
          mode: 'team',
          observationScope: header.observationScope,
          admittedSeats,
          jointReceipt: groupPath,
          seatInputSignature: e.signature,
          signature,
        }
        const path = join(receiptDir, e.stamp + '.json'),
          prior = await stored(path)
        if (prior && !isDeepStrictEqual(prior, row))
          throw Error('Cached seat projection differs at ' + id)
        const imagePath = join(dir, e.image.path)
        try {
          if (hash(await readFile(imagePath)) !== e.image.sha256)
            throw Error('Cached team image differs at ' + id)
        } catch (err) {
          if (err.code !== 'ENOENT') throw err
          await atomic(imagePath, e.png)
        }
        if (!prior) await atomic(path, JSON.stringify(row))
      }
      return actions.map(({ id, ...action }) => action)
    } catch (err) {
      throw Error(spec.identity.name + ' ' + stamp + ': ' + err.message, { cause: err })
    }
  }
  // Native seats arrive through six separate sockets in arbitrary order. Only admitted
  // callbacks enter this batch. Each socket receives its own share of the common result.
  let batch = null,
    closed = null
  function submit(o, memory) {
    if (closed) return Promise.reject(closed)
    const key = [o.team, o.tick, o.phase ?? 'play'].join(':')
    batch ??= { key, seats: new Map(), result: Promise.withResolvers() }
    if (key !== batch.key || Math.floor(o.id / 6) !== o.team || batch.seats.has(o.id)) {
      const error = Error('Mismatched or duplicate pooled seat at ' + key)
      submit.cancel(error)
      return Promise.reject(error)
    }
    const group = batch
    group.seats.set(o.id, { o, memory })
    if (group.seats.size === 6) {
      batch = null
      const ordered = [...group.seats.values()].sort((a, b) => a.o.id - b.o.id)
      decideTeam(ordered).then(group.result.resolve, group.result.reject)
    }
    return group.result.promise.then((actions) => actions[o.id % 6])
  }
  submit.cancel = (error) => {
    closed = error
    batch?.result.reject(error)
    batch = null
  }
  return submit
}
