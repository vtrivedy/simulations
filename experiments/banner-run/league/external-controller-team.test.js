import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { gunzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { encodePNG } from './png.js'
import { renderPOV } from './pov.js'

const league = dirname(fileURLToPath(import.meta.url))
const read = (where) => JSON.parse(readFileSync(where))
const unpack = (where) => JSON.parse(gunzipSync(readFileSync(where)))
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const values = [null, 12, ['lane', 4], true, 'personal archive', { id: 'external', private: [7] }]
const program = String.raw`const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto')
const teamName=process.argv[2],p=JSON.parse(fs.readFileSync(0,'utf8'))
const jerseyIds=p.team===0?[0,1,2,3,4,5]:[6,7,8,9,10,11]
assert.deepEqual(Object.keys(p).sort(),['version','mode','team','tick','phase','seats'].sort())
assert.equal(p.mode,'team')
assert.deepEqual(p.seats.map(s=>s.observation.id),jerseyIds)
const trace=JSON.stringify([teamName,p.team,p.tick,p.phase])
fs.appendFileSync(process.env.PROBE_LOG,trace+'\n')
const values=[null,12,['lane',4],true,'personal archive',{id:'external',private:[7]}]
const pooled=p.seats.map(s=>s.observation.self.z).join('|')
let actions=p.seats.map((s,i)=>{
 const {observation:o,memory,image}=s
 assert.deepEqual(Object.keys(s).sort(),['version','phase','observation','memory','image'].sort())
 assert.equal(o.team,p.team);assert.equal(o.tick,p.tick);assert.equal(s.phase,p.phase)
 assert(o.inbox.every(m=>jerseyIds.includes(m.from)))
 assert.equal(crypto.createHash('sha256').update(Buffer.from(image.data,'base64')).digest('hex'),image.sha256)
 const text=teamName+' '+pooled+' '+o.id
 return p.phase==='halftime-writing'?{id:o.id,broadcast:text,fieldNote:teamName+' note '+o.id}:
 {id:o.id,command:o.options.find(c=>c.op==='go')??o.options[0],message:text,memory:values[i]}
}).reverse()
const fault=process.env.PROBE_FAULT
if(p.team===0&&p.tick===40&&p.phase==='play'&&fault){
 if(fault==='order')actions[5].command={op:'fly'}
 if(fault==='duplicate')actions[5].id=actions[0].id
 if(fault==='opponent')actions[5].id=8
 if(fault==='missing')actions.pop()
}
if(p.team===0&&p.phase==='halftime-writing'&&fault==='half')actions[5].fieldNote='x'.repeat(73)
process.stdout.write(JSON.stringify({seats:actions}))`
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'pooled-banner-'))
  writeFileSync(join(dir, 'pooled.cjs'), program)
  const sides = ['North book', 'South book'].map((name, i) => {
    const path = join(dir, 'controller-' + i + '.json')
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        name,
        mode: 'team',
        executable: process.execPath,
        args: ['pooled.cjs', name],
      }),
    )
    return path
  })
  const args = [
    '--series=yes',
    '--halfTicks=80',
    '--seed=315',
    '--emberController=' + sides[0],
    '--tideController=' + sides[1],
    '--mute=yes',
    '--recipient=1',
    '--sender=4',
  ]
  function run(cmd, env = {}, tool = 'match-runner.js') {
    return spawnSync(process.execPath, [join(league, tool), ...cmd], {
      encoding: 'utf8',
      timeout: 60000,
      maxBuffer: 5 * 1024 * 1024,
      env: { ...process.env, PROBE_LOG: join(dir, 'calls.log'), ...env },
    })
  }
  return { dir, sides, args, run }
}
function ok(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result.stdout
}
test('native team coordinators pool precisely admitted inputs once per boundary, validate as a unit, and resume from the last checkpoint', () => {
  const f = fixture(),
    out = join(f.dir, 'native'),
    clean = join(f.dir, 'full'),
    direct = join(f.dir, 'direct')
  const play = [...f.args, '--transport=minecraft', '--speed=0', '--port=0']
  try {
    const failed = f.run([...play, '--out=' + out], { PROBE_FAULT: 'order' })
    assert.notEqual(failed.status, 0)
    assert.match(failed.stderr, /outside this seat/)
    assert.equal(unpack(join(out, 'checkpoint.gz')).state.tick, 40)
    assert.ok(!existsSync(join(out, 'turn-1.gz')))
    assert.ok(!existsSync(join(out, 'external-team-receipts/play-tick-40-team-0.json')))
    assert.ok(!existsSync(join(out, 'external-receipts/play-tick-40-seat-4.json')))
    // Simulate interruption between the atomic joint result and its per-seat projections.
    const peer = join(out, 'external-team-receipts/play-tick-40-team-1.json')
    assert.ok(existsSync(peer))
    rmSync(join(out, 'external-receipts/play-tick-40-seat-8.json'))
    rmSync(join(out, 'external-images/play-tick-40-seat-8.png'))
    for (const fault of ['duplicate', 'opponent', 'missing']) {
      const r = f.run([...play, '--out=' + out], { PROBE_FAULT: fault })
      assert.notEqual(r.status, 0)
      assert.match(r.stderr, /six unique seat ids/)
      assert.equal(unpack(join(out, 'checkpoint.gz')).state.tick, 40)
    }
    const halfFault = f.run([...play, '--out=' + out], { PROBE_FAULT: 'half' })
    assert.notEqual(halfFault.status, 0)
    assert.match(halfFault.stderr, /fieldNote up to 72/)
    assert.equal(unpack(join(out, 'checkpoint.gz')).state.tick, 80)
    assert.ok(!existsSync(join(out, 'halftime.gz')))
    ok(f.run([...play, '--out=' + out]))
    const records = readFileSync(join(f.dir, 'calls.log'), 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse)
    const count = (t, tick, phase) =>
      records.filter((a) => a[1] === t && a[2] === tick && a[3] === phase).length
    assert.equal(count(0, 40, 'play'), 5)
    assert.equal(count(1, 40, 'play'), 1)
    assert.equal(count(0, 80, 'halftime-writing'), 2)
    assert.equal(count(1, 80, 'halftime-writing'), 1)
    assert.equal(count(0, 80, 'play'), 1)
    assert.equal(count(1, 80, 'play'), 1)
    ok(f.run([...play, '--out=' + clean]))
    const tape = unpack(join(out, 'match.json.gz')),
      half = unpack(join(out, 'halftime.gz'))
    assert.deepEqual(tape, unpack(join(clean, 'match.json.gz')))
    assert.equal(tape.complete, true)
    assert.equal(tape.final.tick, 160)
    const manifest = unpack(join(out, 'manifest.gz'))
    assert.deepEqual(
      manifest.settings.controllers.map((c) => [c.mode, c.observationScope]),
      Array(2).fill(['team', 'six-admitted-team-views']),
    )
    assert.notEqual(manifest.settings.controllers[0].id, manifest.settings.controllers[1].id)
    assert.equal(readdirSync(join(out, 'external-team-receipts')).length, 10)
    assert.equal(readdirSync(join(out, 'external-receipts')).length, 60)
    for (const t of tape.turns)
      for (let team = 0; team < 2; team++) {
        const receipt = read(
          join(out, 'external-team-receipts/play-tick-' + t.tick + '-team-' + team + '.json'),
        )
        assert.deepEqual(
          receipt.inputs.map((s) => s.observation),
          t.observations.slice(team * 6, team * 6 + 6),
        )
        assert.deepEqual(
          receipt.inputs.map((s) => s.memory),
          t.tick === 0 ? Array(6).fill('') : values,
        )
        for (const s of receipt.inputs) {
          const png = readFileSync(join(out, s.image.path))
          assert.equal(s.image.sha256, digest(png))
          assert.deepEqual(png, encodePNG(renderPOV(s.observation)))
          const row = read(
            join(out, 'external-receipts/play-tick-' + t.tick + '-seat-' + s.id + '.json'),
          )
          assert.equal(row.signature, receipt.signature)
          assert.equal(row.seatInputSignature, s.seatInputSignature)
          assert.deepEqual(row.action, t.actions[s.id])
        }
      }
    assert.ok(tape.turns[1].observations[1].inbox.every((m) => m.from !== 4))
    assert.ok(tape.turns[1].observations[2].inbox.some((m) => m.from === 4))
    assert.ok(
      half.writers.every((w) => w.receipt.mode === 'team' && w.receipt.admittedSeats.length === 6),
    )
    const v = JSON.parse(ok(f.run([out], {}, 'verify-fixture.js')))
    assert.equal(v.checkedViews, 48)
    assert.equal(v.frames, 32)
    assert.ok(v.nativeSessions.every((s) => s.seats === 12))
    ok(f.run([...f.args, '--out=' + direct]))
    assert.deepEqual(unpack(join(direct, 'match.json.gz')).turns, tape.turns)
    const book = join(f.dir, 'book.json')
    ok(f.run([join(out, 'match.json.gz'), '0', book], {}, 'archive-team.js'))
    assert.deepEqual(read(book).notes, values)
    const branch = join(f.dir, 'branch')
    ok(
      f.run([
        '--fork=' + join(out, 'halftime.gz'),
        '--subSeat=2',
        '--subArm=own',
        '--speed=0',
        '--out=' + branch,
      ]),
    )
    const first = read(join(branch, 'external-team-receipts/play-tick-80-team-0.json'))
    assert.deepEqual(
      first.inputs.map((s) => s.memory),
      [null, 12, '', true, 'personal archive', { id: 'external', private: [7] }],
    )
    assert.deepEqual(first.inputs[2].observation.inbox, [])
    assert.equal(first.inputs[2].observation.halftime.fieldNote, half.teamNotes[0])
    assert.equal(readdirSync(join(branch, 'external-team-receipts')).length, 4)
    const cross = join(f.dir, 'cross')
    ok(
      f.run([
        '--limit=40',
        '--tideController=' + f.sides[0],
        '--tideBook=' + book,
        '--out=' + cross,
      ]),
    )
    assert.deepEqual(
      read(join(cross, 'external-team-receipts/play-tick-0-team-1.json')).inputs.map(
        (s) => s.memory,
      ),
      values,
    )
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})
