import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'
import { createLunaTeam, lunaPrompt } from './luna.js'
import { indexReplay, inspectFork } from './replay-data.js'

import { visibleFlagCaption } from './banner-caption.js'

const position = (p) => [p.x, p.z]
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

// Radio is optional. An empty replacement produces the same empty delivery as in the game.
export function replaceBroadcast(inbox, sender, text) {
  assert.equal(inbox.filter((m) => m.from === sender).length, 1)
  return inbox.flatMap((m) => (m.from !== sender ? [m] : text ? [{ ...m, text }] : []))
}

async function run(originalDir, work, output) {
  const evidence = new URL('./evidence/possessions/luna-field-113-source.json.gz', import.meta.url)
  const archived = JSON.parse(gunzipSync(readFileSync(evidence)))
  const { advance, snapshot } = await import(
    'data:text/javascript;base64,' + Buffer.from(archived['engine.js']).toString('base64')
  )
  const saved = (file) => JSON.parse(gunzipSync(readFileSync(join(originalDir, file + '.gz'))))
  const source = (turnNumber, seat) => {
    const before = saved('state-' + turnNumber)
    const turn = saved('turn-' + turnNumber)
    const r = JSON.parse(
      readFileSync(join(originalDir, 'receipts', 'tick-' + turn.tick + '-seat-' + seat + '.json')),
    )
    assert.equal(r.model, 'gpt-6-luna')
    assert.ok(r.ok && r.usage.outputTokens > 0)
    assert.deepEqual(r.priorMemory, before.memory[seat])
    assert.deepEqual(r.observation, turn.observations[seat])
    assert.deepEqual(r.action, turn.actions[seat])
    assert.equal(lunaPrompt(r.observation, r.priorMemory, r), r.prompt)
    const baseline = structuredClone(before.state)
    advance(baseline, turn.actions)
    assert.deepEqual(baseline, saved('state-' + (turnNumber + 1)).state)
    return { before, turn, r }
  }
  const sender = source(15, 1),
    recipient = source(16, 3)
  const visible = sender.r.observation.flags.find((f) => f.team === 0)
  assert.equal(visible.carrier, null)
  assert.deepEqual(position(visible), [2, 5])
  assert.ok(!recipient.r.observation.flags.some((f) => f.team === 0))
  assert.equal(
    recipient.r.observation.inbox.find((m) => m.from === 1).text,
    sender.r.action.message,
  )
  mkdirSync(work, { recursive: true })

  async function sample(source, draw, arm, observation, caption, originalInput = false) {
    const { before, turn, r } = source
    const runDir = join(work, 'draw-' + draw + '-' + arm)
    const team = await createLunaTeam({
      runDir,
      spatialReadout: r.spatialReadout,
      detailedRules: r.detailedRules,
      fieldControls: r.fieldControls,
      reasoningEffort: r.reasoningEffort,
      timeoutMs: 150000,
      observationPanel: caption ? visibleFlagCaption : undefined,
    })
    const decision = await team.decide(observation, r.priorMemory)
    const path = 'receipts/tick-' + turn.tick + '-seat-' + r.id + '.json'
    const reply = JSON.parse(readFileSync(join(runDir, path)))
    assert.ok(reply.ok && reply.usage.outputTokens > 0)
    assert.equal(reply.reasoningEffort, r.reasoningEffort)
    assert.equal(reply.model, r.model)
    assert.deepEqual(reply.observation, observation)
    assert.deepEqual(reply.priorMemory, r.priorMemory)
    assert.deepEqual(reply.action, decision)
    assert.equal(reply.image.sha256, r.image.sha256)
    assert.equal(
      reply.prompt,
      lunaPrompt(observation, r.priorMemory, r) +
        (caption ? '\n' + visibleFlagCaption(observation) : ''),
    )
    const png = readFileSync(join(runDir, reply.image.path))
    assert.equal(digest(png), r.image.sha256)
    if (originalInput) assert.equal(reply.signature, r.signature)

    const state = structuredClone(before.state)
    const actions = [...turn.actions]
    actions[r.id] = decision
    advance(state, actions)
    const row = {
      draw,
      arm,
      tick: r.tick,
      seat: r.id,
      start: position(observation.self),
      command: decision.command,
      end: position(state.players[r.id]),
      message: decision.message,
      note: decision.memory.note,
      signature: reply.signature,
      imageSHA: reply.image.sha256,
    }
    const receipt = {
      ...reply,
      draw,
      arm,
      image: { ...reply.image, pngBase64: png.toString('base64') },
    }
    console.log(
      JSON.stringify({ draw, arm, tick: r.tick, command: decision.command, end: row.end }),
    )
    return { row, receipt }
  }
  const all = []
  for (let draw = 0; draw < 3; draw++) {
    const conditions =
      draw % 2
        ? ['caption-muted', 'stock-muted', 'caption-radio', 'stock-radio']
        : ['stock-radio', 'caption-radio', 'stock-muted', 'caption-muted']
    const reports = new Map()
    for (let i = 0; i < conditions.length; i += 2) {
      const pair = await Promise.all(
        conditions.slice(i, i + 2).map((arm) => {
          const o = structuredClone(sender.r.observation)
          if (arm.endsWith('muted')) o.inbox = o.inbox.filter((m) => m.from === o.id)
          return sample(sender, draw, arm, o, arm.startsWith('caption'), arm === 'stock-radio')
        }),
      )
      for (const p of pair) {
        all.push(p)
        reports.set(p.row.arm, p.row.message)
      }
    }
    const delivered = structuredClone(recipient.r.observation)
    delivered.inbox = replaceBroadcast(delivered.inbox, sender.r.id, reports.get('caption-radio'))
    const arms = [
      ['receiver-original', recipient.r.observation, true],
      ['receiver-delivered', delivered, false],
    ]
    if (draw % 2) arms.reverse()
    all.push(
      ...(await Promise.all(
        arms.map(([arm, o, same]) => sample(recipient, draw, arm, o, false, same)),
      )),
    )
  }
  assert.equal(all.length, 18)
  mkdirSync(output, { recursive: true })
  const store = (file, bytes) => {
    const final = join(output, file)
    writeFileSync(final + '.tmp', bytes)
    renameSync(final + '.tmp', final)
  }
  store(
    'flag-reports-receipts.jsonl.gz',
    gzipSync(all.map((p) => JSON.stringify(p.receipt)).join('\n')),
  )
  store(
    'flag-reports.json',
    JSON.stringify(
      {
        seed: 113,
        game: 'luna-field-113',
        draws: 3,
        source: 'gpt-6-luna',
        effort: sender.r.reasoningEffort,
        sender: sender.r.id,
        recipient: recipient.r.id,
        archiveSHA: digest(readFileSync(evidence)),
        rows: all.map((p) => p.row),
      },
      null,
      2,
    ) + '\n',
  )
  const archivedJournal = new URL(
    './evidence/matches/luna-field-113-journal.jsonl.gz',
    import.meta.url,
  )
  const journal = gunzipSync(readFileSync(archivedJournal))
    .toString()
    .trim()
    .split('\n')
    .map(JSON.parse)
  const expected = saved('match.json')
  const originalTape = indexReplay(expected)
  for (const p of all.filter(
    (p) =>
      p.row.draw === 0 &&
      ['stock-radio', 'caption-radio', 'receiver-original', 'receiver-delivered'].includes(
        p.row.arm,
      ),
  )) {
    const r = p.receipt
    const { before, turn } = r.id === sender.r.id ? sender : recipient
    const state = structuredClone(before.state)
    const observations = [...turn.observations],
      actions = [...turn.actions],
      frames = []
    actions[r.id] = r.action
    observations[r.id] = r.observation
    advance(state, actions, (f) => frames.push(f))
    assert.deepEqual(position(state.players[r.id]), p.row.end)
    const tape = {
      version: 1,
      seed: expected.seed,
      source: 'luna',
      ruleset: expected.ruleset,
      complete: false,
      startTick: r.tick,
      initial: snapshot(before.state),
      final: snapshot(state),
      intervention: p.row.arm,
      turns: [{ ...turn, observations, actions, frames }],
      treatment:
        r.id === sender.r.id
          ? 'Same visible banner, with a caption at Ember 1'
          : 'Ember 3 receives the captioned sender’s broadcast. The other five transmissions are identical.',
    }
    assert.ok(inspectFork(originalTape, indexReplay(tape), r.tick).memoryVerified)
    const lines = journal
      .filter((row) => row.tick === r.tick)
      .map((row) => (row.id === r.id ? r : row))
    assert.equal(lines.length, 12)
    for (const row of lines) {
      assert.deepEqual(row.action, actions[row.id])
      assert.deepEqual(row.observation, observations[row.id])
      assert.equal(digest(Buffer.from(row.image.pngBase64, 'base64')), row.image.sha256)
    }
    store('flag-reports-' + p.row.arm + '.json.gz', gzipSync(JSON.stringify(tape)))
    store(
      'flag-reports-' + p.row.arm + '-journal.jsonl.gz',
      gzipSync(lines.map((row) => JSON.stringify(row)).join('\n')),
    )
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  if (args.length !== 3)
    throw Error('Supply original match, scratch directory and evidence directory')
  await run(...args.map((p) => resolve(p)))
}
