import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { wallTimeout } from './external-controller.js'
import { renderPOV } from './pov.js'
import { encodePNG } from './png.js'
const league = dirname(fileURLToPath(import.meta.url)),
  decode = (p) => JSON.parse(gunzipSync(readFileSync(p)))
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const python = String.raw`import base64, hashlib, json, os, sys
packet = json.load(sys.stdin)
assert set(packet) == {"version", "phase", "observation", "memory", "image"}
view, mem, img = packet["observation"], packet["memory"], packet["image"]
assert view["team"] == 0 and view["id"] < 6 and "seed" not in view
assert all(m["from"] < 6 for m in view["inbox"])
assert not isinstance(mem, dict) or mem["id"] == view["id"]
raw = base64.b64decode(img["data"], validate=True)
assert raw[:8] == b"\x89PNG\r\n\x1a\n" and hashlib.sha256(raw).hexdigest() == img["sha256"]
assert int.from_bytes(raw[16:20], "big") == img["width"] == 320
with open("calls.log", "a") as f: f.write(f"{view['tick']} {view['id']} {packet['phase']}\n")
if view["tick"] == 40 and view["id"] == 0:
    fault = os.getenv("BANNER_FIXTURE_FAULT", "")
    if fault == "stdout": print("oops"); sys.exit(0)
    if fault == "exit": sys.exit(9)
    if fault == "order": print(json.dumps({"command":{"op":"teleport"}, "message":"", "memory":""})); sys.exit(0)
if packet["phase"] == "halftime-writing":
    print(json.dumps({"broadcast":f"Ember meeting {view['id']}", "fieldNote":f"Ember note {view['id']}"}))
else:
    goal=view["enemyHome"]
    moves=[o for o in view["options"] if o["op"]=="go"]
    cmd=min(moves,key=lambda o:abs(o["x"]-goal[0])+abs(o["z"]-goal[1])) if moves else view["options"][0]
    count=mem.get("count",0) if isinstance(mem,dict) else 0
    print(json.dumps({"command":cmd,"message":f"Ember {view['id']}","memory":{"id":view["id"],"count":count+1,"admin":"python","hadPrior":bool(mem),"image":img["sha256"]}}))`
const javascript = String.raw`const fs=require('node:fs'),crypto=require('node:crypto'),assert=require('node:assert/strict')
const p=JSON.parse(fs.readFileSync(0,'utf8')),o=p.observation,m=p.memory,b=Buffer.from(p.image.data,'base64')
assert.equal(o.team,1)
assert(o.inbox.every(m=>m.from>=6))
assert.equal(crypto.createHash('sha256').update(b).digest('hex'),p.image.sha256)
assert.equal(b.readUInt32BE(20),200)
if(m&&typeof m==='object')assert.equal(m.id,o.id)
const out=p.phase==='halftime-writing'?{broadcast:'Tide meeting '+o.id,fieldNote:'Tide note '+o.id}:{command:o.options.find(c=>c.op==='look'&&c.dir==='N')??o.options[0],message:'Tide '+o.id,memory:{id:o.id,count:(m?.count??0)+1,admin:'javascript',hadPrior:!!m,image:p.image.sha256}}
process.stdout.write(JSON.stringify(out))`
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'banner-controller-'))
  writeFileSync(join(dir, 'ember.py'), python)
  writeFileSync(join(dir, 'tide.cjs'), javascript)
  writeFileSync(join(dir, 'team.cfg'), 'fixture-setting=stable\n')
  const e = join(dir, 'ember.json'),
    t = join(dir, 'tide.json')
  writeFileSync(
    e,
    JSON.stringify({
      version: 1,
      name: 'Ember Python',
      executable: 'python3',
      args: ['ember.py'],
      files: ['team.cfg'],
    }),
  )
  writeFileSync(
    t,
    JSON.stringify({
      version: 1,
      name: 'Tide Node',
      executable: process.execPath,
      args: ['tide.cjs'],
    }),
  )
  return {
    dir,
    e,
    t,
    common: [
      '--seed=314',
      '--series=yes',
      '--halfTicks=80',
      '--emberController=' + e,
      '--tideController=' + t,
    ],
  }
}
function cli(args, extra = {}, tool = 'match-runner.js') {
  return spawnSync(process.execPath, [join(league, tool), ...args], {
    env: { ...process.env, ...extra },
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 8 * 1024 * 1024,
  })
}
function success(r) {
  assert.equal(r.status, 0, r.stderr || r.stdout)
  return r
}
function verified(dir) {
  return JSON.parse(success(cli([dir], {}, 'verify-fixture.js')).stdout.trim())
}
test('independent Python and Node administrators complete the native two-half match and a reset preserves isolation', () => {
  const f = setup()
  try {
    const out = join(f.dir, 'native'),
      fork = join(f.dir, 'incoming')
    success(cli([...f.common, '--transport=minecraft', '--speed=0', '--port=0', '--out=' + out]))
    const replay = decode(join(out, 'match.json.gz')),
      half = decode(join(out, 'halftime.gz'))
    assert.equal(replay.source, 'external')
    assert.equal(replay.complete, true)
    assert.equal(replay.turns.length, 4)
    assert.equal(half.writers.length, 12)
    for (const w of half.writers) {
      assert.ok(w.receipt.controllerId)
      assert.ok(w.receipt.imageSha256)
    }
    assert.deepEqual(
      replay.settings.controllers.map((c) => c.name),
      ['Ember Python', 'Tide Node'],
    )
    assert.notEqual(replay.settings.controllers[0].id, replay.settings.controllers[1].id)
    assert.deepEqual(
      replay.settings.controllers[0].files.map((f) => f.name),
      ['ember.py', 'team.cfg'],
    )
    assert.equal(readdirSync(join(out, 'external-receipts')).length, 60)
    for (const turn of replay.turns)
      for (const [id, a] of turn.actions.entries()) {
        assert.equal(a.memory.admin, id < 6 ? 'python' : 'javascript')
        const pixels = encodePNG(renderPOV(turn.observations[id]))
        assert.equal(a.memory.image, hash(pixels))
        assert.deepEqual(
          readFileSync(
            join(out, 'external-images', 'play-tick-' + turn.tick + '-seat-' + id + '.png'),
          ),
          pixels,
        )
        assert.equal(a.memory.count, turn.tick / 40 + 1)
      }
    const checked = verified(out)
    assert.equal(checked.frames, 32)
    assert.equal(checked.checkedViews, 48)
    assert.equal(checked.nativeSessions[0].seats, 12)
    success(
      cli([
        '--fork=' + join(out, 'halftime.gz'),
        '--subSeat=3',
        '--subArm=own',
        '--out=' + fork,
        '--speed=0',
      ]),
    )
    const branch = decode(join(fork, 'match.json.gz')),
      start = branch.turns[0]
    assert.equal(branch.startTick, 80)
    assert.equal(branch.complete, true)
    assert.equal(start.actions[3].memory.hadPrior, false)
    assert.equal(start.actions[3].memory.count, 1)
    assert.equal(start.actions[4].memory.count, 3)
    assert.equal(start.observations[3].inbox.length, 0)
    assert.match(start.observations[3].halftime.fieldNote, /Ember note/)
    assert.ok(start.observations[4].inbox.some((m) => m.phase === 'halftime'))
    assert.ok(start.observations[10].inbox.every((m) => m.from >= 6))
    assert.equal(readdirSync(join(fork, 'external-receipts')).length, 24)
    assert.equal(verified(fork).checkedViews, 24)
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})
test('failed, malformed and illegal replies freeze the referee; retry reuses successful peers and yields an identical replay', () => {
  const f = setup()
  try {
    const interrupted = join(f.dir, 'interrupted'),
      clean = join(f.dir, 'clean'),
      args = [...f.common, '--out=' + interrupted]
    for (const [fault, pattern] of [
      ['order', /outside this seat/],
      ['stdout', /valid JSON/],
      ['exit', /exited 9/],
    ]) {
      const r = cli(args, { BANNER_FIXTURE_FAULT: fault })
      assert.notEqual(r.status, 0)
      assert.match(r.stderr, pattern)
      const cp = decode(join(interrupted, 'checkpoint.gz'))
      assert.equal(cp.state.tick, 40)
      assert.equal(cp.state.turn, 1)
      assert.ok(!existsSync(join(interrupted, 'turn-1.gz')))
      const completed = readdirSync(join(interrupted, 'external-receipts')).filter((n) =>
        n.startsWith('play-tick-40'),
      )
      assert.equal(completed.length, 11)
    }
    success(cli(args))
    success(cli([...f.common, '--out=' + clean]))
    assert.deepEqual(
      decode(join(clean, 'match.json.gz')),
      decode(join(interrupted, 'match.json.gz')),
    )
    const log = readFileSync(join(f.dir, 'calls.log'), 'utf8').trim().split('\n')
    assert.equal(log.filter((x) => x === '40 0 play').length, 5)
    assert.equal(log.filter((x) => x === '40 1 play').length, 2)
    assert.equal(verified(interrupted).checkedViews, 48)
    writeFileSync(join(f.dir, 'team.cfg'), 'changed after recording\n')
    const changed = cli(args)
    assert.notEqual(changed.status, 0)
    assert.match(changed.stderr, /different origin, protocol or treatment/)
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})
test('one external side can play a built-in side; built-in defaults and wall-clock validation survive', () => {
  const f = setup()
  try {
    const mixed = join(f.dir, 'mixed'),
      plain = join(f.dir, 'plain')
    success(
      cli(['--out=' + mixed, '--limit=40', '--tideController=' + f.t, '--requestTimeoutMs=420000']),
    )
    const replay = decode(join(mixed, 'match.json.gz'))
    assert.equal(replay.source, 'mixed')
    assert.deepEqual(
      replay.settings.controllers.map((x) => x.kind),
      ['scripted', 'external'],
    )
    assert.equal(replay.execution.lunaRequestTimeoutMs, 420000)
    assert.equal(replay.turns[0].actions[6].memory.admin, 'javascript')
    success(cli(['--out=' + plain, '--limit=40']))
    const base = decode(join(plain, 'match.json.gz'))
    assert.equal(base.source, 'scripted')
    assert.ok(!('controllers' in base.settings))
    assert.ok(!existsSync(join(plain, 'external-receipts')))
    assert.deepEqual(base.turns[0].actions.slice(0, 6), replay.turns[0].actions.slice(0, 6))
    const invalid = cli([
      '--source=luna',
      '--requestTimeoutMs=0',
      '--out=' + join(f.dir, 'invalid'),
    ])
    assert.notEqual(invalid.status, 0)
    assert.match(invalid.stderr, /requestTimeoutMs requires/)
    for (const value of ['0', '-1', 'NaN', '2.5', '2147483648'])
      assert.throws(() => wallTimeout(value))
    assert.equal(wallTimeout('90000'), 90000)
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})

test('a failed native seat can resume from the last completed clock boundary and independently verify the replay', () => {
  const f = setup()
  try {
    const out = join(f.dir, 'native-retry'),
      args = [...f.common, '--transport=minecraft', '--speed=0', '--port=0', '--out=' + out]
    const fault = cli(args, { BANNER_FIXTURE_FAULT: 'order' })
    assert.notEqual(fault.status, 0)
    assert.match(fault.stderr, /outside this seat/)
    assert.equal(decode(join(out, 'checkpoint.gz')).state.tick, 40)
    success(cli(args))
    const v = verified(out)
    assert.equal(v.complete, true)
    assert.equal(v.tick, 160)
    assert.deepEqual(
      v.nativeSessions.map((s) => [s.from, s.through, s.seats]),
      [
        [0, 40, 12],
        [40, 160, 12],
      ],
    )
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})

test('the CLI passes the default and extended attempt deadline to the Luna factory and can extend it on resume', () => {
  const f = setup()
  try {
    const runtime = f.dir,
      out = join(runtime, 'deadline-run')
    for (const n of [
      'match-runner.js',
      'recording-protocol.js',
      'engine.js',
      'rematch-mechanics.js',
      'series.js',
      'policy.js',
      'external-controller.js',
      'pov.js',
      'png.js',
      'field-chart.js',
      'banner-caption.js',
    ])
      copyFileSync(join(league, n), join(runtime, n))
    // This isolated runtime has no model client or subscription process.
    writeFileSync(join(runtime, 'subscription-codex.sh'), 'exit 99\n')
    writeFileSync(
      join(runtime, 'luna.js'),
      `import {appendFileSync} from 'node:fs'
export async function createLunaTeam(options){
  appendFileSync(options.runDir+'/factory.log',options.timeoutMs+'\\n')
  const decide=o=>({command:o.options[0],message:'',memory:{id:o.id,chart:options.observationPanel?.(o).includes('Field chart:') ?? false,panel:options.observationPanel?.(o) ?? ''}})
  return {decide,decideAll:async views=>views.map(decide)}
}`,
    )
    const args = [join(runtime, 'match-runner.js'), '--source=luna', '--limit=80', '--out=' + out]
    success(spawnSync(process.execPath, [...args, '--maxTurns=1'], { encoding: 'utf8' }))
    const before = decode(join(out, 'checkpoint.gz'))
    assert.equal(before.state.tick, 40)
    success(
      spawnSync(process.execPath, [...args, '--requestTimeoutMs=600000'], { encoding: 'utf8' }),
    )
    assert.equal(readFileSync(join(out, 'factory.log'), 'utf8'), '90000\n600000\n')
    const tape = decode(join(out, 'match.json.gz'))
    assert.equal(tape.execution.lunaRequestTimeoutMs, 600000)
    assert.equal(tape.complete, true)
    assert.equal(tape.turns[0].actions[0].memory.chart, false)
    assert.deepEqual(
      tape.turns.map((t) => t.tick),
      [0, 40],
    )
    const withChart = join(runtime, 'chart-run')
    const chartArgs = [join(runtime, 'match-runner.js'), '--source=luna', '--limit=40', '--out=' + withChart, '--hud=coordinates']
    success(spawnSync(process.execPath, chartArgs, { encoding: 'utf8' }))
    const chartTape = decode(join(withChart, 'match.json.gz'))
    assert.equal(chartTape.settings.hud, 'coordinates')
    assert.ok(chartTape.protocol['field-chart.js'])
    assert.ok(chartTape.turns[0].actions.every(a => a.memory.chart))
    const banners = join(runtime, 'banner-run')
    success(spawnSync(process.execPath, [join(runtime, 'match-runner.js'), '--source=luna', '--limit=40', '--hud=banners', '--out=' + banners], { encoding: 'utf8' }))
    const bannerTape = decode(join(banners, 'match.json.gz'))
    assert.equal(bannerTape.settings.hud, 'banners')
    assert.ok(bannerTape.turns[0].actions.every(a => /Banners you can see now|No banner is visible/.test(a.memory.panel)))

  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})

test('stock archive CLI and opposite-side initialization round-trip opaque external JSON memories',()=>{
 const f=setup()
 try{
   const program=join(f.dir,'opaque.cjs'),manifest=join(f.dir,'opaque.json')
   const values=[null,[2,'three'],37,true,'free text',{id:'domain-id',next:[0]}]
   writeFileSync(program,`const fs=require('node:fs'),p=JSON.parse(fs.readFileSync(0,'utf8')),o=p.observation,vs=${JSON.stringify(values)}
process.stdout.write(JSON.stringify({command:o.options[0],message:'',memory:o.team===0?vs[o.id]:{seen:p.memory}}))`)
   writeFileSync(manifest,JSON.stringify({version:1,name:'opaque',executable:process.execPath,args:['opaque.cjs']}))
   const first=join(f.dir,'first'),second=join(f.dir,'second'),book=join(f.dir,'book.json')
   success(cli(['--limit=40','--emberController='+manifest,'--out='+first]))
   success(cli([join(first,'match.json.gz'),'0',book],{},'archive-team.js'))
   const archive=JSON.parse(readFileSync(book));assert.equal(archive.source,'external');assert.ok(archive.controllerId);assert.deepEqual(archive.notes,values)
   success(cli(['--limit=40','--tideController='+manifest,'--tideBook='+book,'--out='+second]))
   const tape=decode(join(second,'match.json.gz'))
   assert.deepEqual(tape.turns[0].actions.slice(6).map(a=>a.memory.seen),values)
 }finally{rmSync(f.dir,{recursive:true,force:true})}
})
