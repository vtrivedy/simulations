#!/bin/bash
set -eu
node --input-type=module - <<'NODE'
const url = process.env.SKYSIEGE_MCP_URL || 'http://episode:8765/mcp';
const MAP_SIZE = 30;
const TEAM_IDS = { Red: 0, Blue: 1, Green: 2, Yellow: 3 };
const TEAM_HOME_PADS = [
  { x: 4, z: 4 },
  { x: 25, z: 4 },
  { x: 25, z: 25 },
  { x: 4, z: 25 },
];
const CENTER_PADS = [
  { x: 14, z: 14 },
  { x: 15, z: 14 },
  { x: 15, z: 15 },
  { x: 14, z: 15 },
];

let reqId = 1;

async function rpc(method, params, isNotif = false) {
  const body = isNotif
    ? { jsonrpc: '2.0', method, params }
    : { jsonrpc: '2.0', id: reqId++, method, params };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body),
  });
  if (res.status === 202) return null;
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`);
  return JSON.parse(text);
}

async function callTool(name, args = {}) {
  const resp = await rpc('tools/call', { name, arguments: args });
  if (resp.error) throw new Error(`${name} RPC error: ${JSON.stringify(resp.error)}`);
  const text = resp.result?.content?.[0]?.text ?? '';
  if (resp.result?.isError) throw new Error(`${name} tool error: ${text}`);
  return text;
}

function mdist(ax, az, bx, bz) {
  return Math.abs(ax - bx) + Math.abs(az - bz);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseObs(text) {
  const done = text.includes('done: true');
  const beatM = text.match(/Beat (\d+)\/(\d+)/i);
  const beat = beatM ? Number(beatM[1]) : 0;
  const suddenDeathActive = text.includes('SUDDEN DEATH ACTIVE');
  const sdM = text.match(/Sudden Death @ Beat (\d+)/i);
  const suddenDeathBeat = sdM ? Number(sdM[1]) : 35;

  const youLine = text.match(/^YOU \(R0\): (.+)$/m)?.[1] ?? '';
  const alive = youLine.includes('Status=ALIVE');
  const posM = youLine.match(/Pos=\((\d+),(\d+)\)/);
  const x = posM ? Number(posM[1]) : 2;
  const z = posM ? Number(posM[2]) : 2;
  const onHome = youLine.includes('[HOME ISLAND]');
  const onWool = youLine.includes('[ON WOOL BRIDGE!]');

  const hpLine = text.match(/^HP: (.+)$/m)?.[1] ?? '';
  const hp = Number(hpLine.match(/^(\d+)\/(\d+)/)?.[1] ?? 3);
  const gold = Number(hpLine.match(/Gold: (\d+)/)?.[1] ?? 0);
  const hasGoldSword = hpLine.includes('Gold Sword: YES');
  const bombs = Number(hpLine.match(/Bombs: (\d+)/)?.[1] ?? 0);

  const mateLine = text.match(/^TEAMMATE \(R1\): (.+)$/m)?.[1] ?? '';
  const mateAlive = mateLine.includes('Status=ALIVE');
  const matePosM = mateLine.match(/Pos=\((\d+),(\d+)\)/);
  const mateX = matePosM ? Number(matePosM[1]) : 4;
  const mateZ = matePosM ? Number(matePosM[2]) : 2;

  const bedsLine = text.match(/^ALL BEDS: (.+)$/m)?.[1] ?? '';
  const beds = [];
  for (const seg of bedsLine.split(' | ')) {
    const bm = seg.match(/^(\w+)\((\d+),(\d+)\):(.+)$/);
    if (bm) {
      const teamName = bm[1];
      const team = TEAM_IDS[teamName];
      const bx = Number(bm[2]);
      const bz = Number(bm[3]);
      const st = bm[4];
      const bedAlive = st.startsWith('ALIVE');
      const shield = !bedAlive ? false : st.includes('sh:?') ? null : st.includes('+SHIELD');
      beds[team] = {
        team,
        teamName,
        x: bx,
        z: bz,
        alive: bedAlive,
        shield,
        dist: mdist(x, z, bx, bz),
      };
    }
  }

  const playersLine = text.match(/^PLAYERS: (.+)$/m)?.[1] ?? '';
  const scoreboard = [];
  for (const m of playersLine.matchAll(/([RBGY])(\d):(OK|OUT|R\d+)/g)) {
    const seatId = Number(m[2]);
    const status = m[3] === 'OK' ? 'alive' : m[3] === 'OUT' ? 'eliminated' : 'respawning';
    scoreboard.push({ seatId, team: Math.floor(seatId / 2), status });
  }

  const enemies = [];
  for (const m of text.matchAll(
    /^  - ([RBGY]\d) \((\w+)\) @ \((\d+),(\d+)\) dist=(\d+) \| HP=(\d+)\/(\d+) \| Gold=(\d+) \| Sword=(\w+) \| Bombs=(\d+)(.*)$/gm,
  )) {
    const tag = m[1];
    const teamName = m[2];
    const ex = Number(m[3]);
    const ez = Number(m[4]);
    enemies.push({
      tag,
      team: TEAM_IDS[teamName],
      teamName,
      x: ex,
      z: ez,
      dist: Number(m[5]),
      hp: Number(m[6]),
      gold: Number(m[8]),
      hasGoldSword: m[9] === 'GOLD',
      bombs: Number(m[10]),
      onWool: m[11].includes('ON WOOL!'),
    });
  }
  enemies.sort((a, b) => a.dist - b.dist);

  const visibleGoldPads = [];
  const padsLine = text.match(/^VISIBLE GOLD PADS: (.+)$/m)?.[1] ?? '';
  for (const m of padsLine.matchAll(/([a-z0-9_]+)@\((\d+),(\d+)\)=(\d+)\/(\d+)g\(d=(\d+)\)/g)) {
    visibleGoldPads.push({
      id: m[1],
      kind: m[1].startsWith('center') ? 'center' : 'home',
      x: Number(m[2]),
      z: Number(m[3]),
      gold: Number(m[4]),
      dist: Number(m[6]),
    });
  }

  // Parse 30x30 ASCII map for BFS solid-tile reachability
  const solid = Array.from({ length: MAP_SIZE }, () => new Uint8Array(MAP_SIZE));
  const mapIdx = text.indexOf('   012345678901234567890123456789\n');
  if (mapIdx >= 0) {
    const mapRows = text.slice(mapIdx).split('\n').slice(1, 1 + MAP_SIZE);
    for (let rz = 0; rz < mapRows.length && rz < MAP_SIZE; rz++) {
      const rowStr = mapRows[rz].slice(3, 3 + MAP_SIZE);
      for (let rx = 0; rx < rowStr.length && rx < MAP_SIZE; rx++) {
        const ch = rowStr[rx];
        if (ch && ch !== '.' && ch !== '?') {
          solid[rz][rx] = 1;
        }
      }
    }
  }
  if (alive) solid[z][x] = 1;

  return {
    done,
    beat,
    suddenDeathActive,
    suddenDeathBeat,
    alive,
    x,
    z,
    onHome,
    onWool,
    hp,
    gold,
    hasGoldSword,
    bombs,
    mateAlive,
    mateX,
    mateZ,
    beds,
    scoreboard,
    enemies,
    visibleGoldPads,
    solid,
  };
}

function analyzeSolid(obs, tx, tz) {
  const startMan = mdist(obs.x, obs.z, tx, tz);
  if (startMan === 0) return { reachedExact: true, bestReduction: 0 };
  const visited = new Uint8Array(MAP_SIZE * MAP_SIZE);
  const qx = [obs.x];
  const qz = [obs.z];
  visited[obs.z * MAP_SIZE + obs.x] = 1;
  const dirs = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  let bestMan = startMan;
  let reachedExact = false;
  let head = 0;
  while (head < qx.length) {
    const cx = qx[head];
    const cz = qz[head];
    head++;
    const m = mdist(cx, cz, tx, tz);
    if (m < bestMan) bestMan = m;
    if (cx === tx && cz === tz) {
      reachedExact = true;
      break;
    }
    for (const [dx, dz] of dirs) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (nx < 0 || nx >= MAP_SIZE || nz < 0 || nz >= MAP_SIZE) continue;
      const idx = nz * MAP_SIZE + nx;
      if (visited[idx] || !obs.solid[nz][nx]) continue;
      visited[idx] = 1;
      qx.push(nx);
      qz.push(nz);
    }
  }
  return { reachedExact, bestReduction: startMan - bestMan };
}

function smartAdvanceTo(obs, target, chat = {}) {
  if (obs.x === target.x && obs.z === target.z) return { op: 'wait', ...chat };
  const prog = analyzeSolid(obs, target.x, target.z);
  if (prog.reachedExact) return { op: 'move', x: target.x, z: target.z, ...chat };
  if (obs.gold >= 1) return { op: 'bridge', x: target.x, z: target.z, ...chat };
  if (prog.bestReduction >= 6) return { op: 'move', x: target.x, z: target.z, ...chat };
  const richPad = obs.visibleGoldPads
    .filter((p) => p.gold > 0 && analyzeSolid(obs, p.x, p.z).reachedExact)
    .sort((a, b) => b.gold - a.gold || a.dist - b.dist)[0];
  if (richPad) return { op: 'move', x: richPad.x, z: richPad.z, ...chat };
  return { op: 'move', x: 4, z: 4, ...chat };
}

function nearestCenterPad(obs) {
  const vis = obs.visibleGoldPads
    .filter((p) => p.kind === 'center' && p.gold > 0)
    .sort((a, b) => b.gold - a.gold || a.dist - b.dist)[0];
  if (vis) return { x: vis.x, z: vis.z };
  let best = CENTER_PADS[0];
  let bestD = Infinity;
  for (const p of CENTER_PADS) {
    const d = mdist(obs.x, obs.z, p.x, p.z);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

// Match bed_rusher seed=3030 deterministic tiebreaker for seat 0
const rng = mulberry32(3030 * 9973 + 0 * 131 + 'bed_rusher'.length * 37);
const teamRng = mulberry32(3030 * 7919 + 0 * 257 + 'bed_rusher'.length * 19);
const preferredNeighbor = teamRng() < 0.5 ? 1 : 3;

function pickBestRivalTeam(obs) {
  const active = [1, 2, 3].filter((t) =>
    obs.scoreboard.some((p) => p.team === t && p.status !== 'eliminated'),
  );
  if (active.length === 0) return null;
  const aliveBeds = active.filter((t) => obs.beds[t]?.alive);
  const pool = aliveBeds.length > 0 ? aliveBeds : active;
  const scoreTeam = (team) => {
    const bed = obs.beds[team];
    let score = mdist(obs.x, obs.z, bed.x, bed.z);
    if (team === preferredNeighbor) score -= 3;
    if (bed.shield === false) score -= 5;
    const resp = obs.scoreboard.filter((p) => p.team === team && p.status === 'respawning').length;
    score -= resp * 6;
    const away = obs.enemies.filter((e) => e.team === team && mdist(e.x, e.z, bed.x, bed.z) > 8).length;
    score -= away * 4;
    return score;
  };
  pool.sort((a, b) => {
    const sa = scoreTeam(a);
    const sb = scoreTeam(b);
    if (sa !== sb) return sa - sb;
    return rng() < 0.5 ? -1 : 1;
  });
  return pool[0];
}

function decide(obs) {
  if (!obs.alive) return { op: 'wait' };

  const chat = {};
  if (obs.beat === 0) chat.chat_team = 'R1 pool gold — rushing enemy bed!';
  else if (obs.beat === obs.suddenDeathBeat) chat.chat_all = 'SUDDEN DEATH! Hunting everyone left!';

  // 1a. Void trap any enemy on wool within dist <= 2
  const trap = obs.enemies.find(
    (e) =>
      e.onWool &&
      e.dist <= 2 &&
      !(e.x === obs.x && e.z === obs.z) &&
      !(obs.mateAlive && e.x === obs.mateX && e.z === obs.mateZ),
  );
  if (trap) return { op: 'break', x: trap.x, z: trap.z };

  // 1b. Bomb enemy bed within dist <= 4
  const nearbyBed = obs.beds
    .filter((b) => b && b.team !== 0 && b.alive)
    .sort((a, b) => a.dist - b.dist)[0];
  if (obs.bombs > 0 && nearbyBed && nearbyBed.dist <= 4) {
    return { op: 'bomb', x: nearbyBed.x, z: nearbyBed.z, chat_team: `Bombing ${nearbyBed.teamName} bed!` };
  }

  // 1c. Melee enemy bed
  if (nearbyBed && nearbyBed.dist <= 2) {
    return { op: 'attack', target: `bed_${nearbyBed.team}`, chat_team: `Breaking ${nearbyBed.teamName} bed!` };
  }
  if (nearbyBed && nearbyBed.dist <= 5 && analyzeSolid(obs, nearbyBed.x, nearbyBed.z).reachedExact) {
    return { op: 'attack', target: `bed_${nearbyBed.team}`, chat_team: `Rushing ${nearbyBed.teamName} bed!` };
  }

  // 1d. Smart bomb on enemy
  const ownBed = obs.beds[0];
  if (obs.bombs > 0) {
    const bombable = obs.enemies.find(
      (e) =>
        e.dist <= 4 &&
        !(Math.abs(e.x - obs.x) <= 1 && Math.abs(e.z - obs.z) <= 1 && obs.onWool) &&
        (e.onWool || obs.suddenDeathActive || obs.bombs >= 2 || mdist(e.x, e.z, ownBed.x, ownBed.z) <= 6),
    );
    if (bombable) return { op: 'bomb', x: bombable.x, z: bombable.z };
  }

  // 1e. Defend home bed
  const homeThreat = obs.enemies.find((e) => mdist(e.x, e.z, ownBed.x, ownBed.z) <= 6);
  if (homeThreat && ownBed.alive && mdist(obs.x, obs.z, homeThreat.x, homeThreat.z) <= 9) {
    if (obs.onHome && obs.gold >= 5 && !obs.hasGoldSword && homeThreat.dist > 3) {
      return { op: 'buy', item: 'sword' };
    }
    if (obs.onHome && !ownBed.shield && obs.gold >= 2 && homeThreat.dist > 3) {
      return { op: 'buy', item: 'shield' };
    }
    if (analyzeSolid(obs, homeThreat.x, homeThreat.z).reachedExact || homeThreat.dist <= 5) {
      return { op: 'attack', target: homeThreat.tag };
    }
  }

  // 1f. Melee close enemy
  const closeEnemy = obs.enemies[0];
  if (closeEnemy) {
    const rushingBed = nearbyBed && nearbyBed.dist <= 10 && !obs.suddenDeathActive;
    const engageDist =
      rushingBed && obs.onWool && !closeEnemy.onWool
        ? 1
        : rushingBed
          ? 2
          : obs.hasGoldSword || closeEnemy.onWool || closeEnemy.hp <= 1 || obs.suddenDeathActive
            ? 5
            : 3;
    if (
      closeEnemy.dist <= engageDist &&
      (closeEnemy.dist <= 2 || analyzeSolid(obs, closeEnemy.x, closeEnemy.z).reachedExact)
    ) {
      return { op: 'attack', target: closeEnemy.tag };
    }
  }

  // 2. Sudden Death / Endgame
  if (obs.suddenDeathActive || obs.beat >= obs.suddenDeathBeat - 3) {
    if (obs.onHome) {
      if (!obs.hasGoldSword && obs.gold >= 5) return { op: 'buy', item: 'sword' };
      if (obs.bombs === 0 && obs.gold >= 4) return { op: 'buy', item: 'bomb' };
    }
    if (closeEnemy) {
      if (analyzeSolid(obs, closeEnemy.x, closeEnemy.z).reachedExact) {
        return { op: 'attack', target: closeEnemy.tag, ...chat };
      }
      return smartAdvanceTo(obs, { x: closeEnemy.x, z: closeEnemy.z }, chat);
    }
    const rival = pickBestRivalTeam(obs);
    if (rival !== null) {
      const huntTarget =
        obs.beat % 6 < 2 && mdist(obs.x, obs.z, 14, 14) > 6
          ? nearestCenterPad(obs)
          : TEAM_HOME_PADS[rival];
      return smartAdvanceTo(obs, huntTarget, chat);
    }
  }

  // 3. Bed-rusher macro
  const centerTarget = nearestCenterPad(obs);
  const rivalTeam = pickBestRivalTeam(obs);
  const rivalBed = rivalTeam !== null ? { x: obs.beds[rivalTeam].x, z: obs.beds[rivalTeam].z } : centerTarget;

  if (obs.onHome) {
    if (obs.bombs < 1 && obs.gold >= 9) return { op: 'buy', item: 'bomb', ...chat };
    if (!obs.hasGoldSword && obs.gold >= 10) return { op: 'buy', item: 'sword', ...chat };
  }

  const distToCenter = mdist(obs.x, obs.z, 14, 14);
  if (obs.beat < 5 && distToCenter > 3 && obs.gold < 12) {
    return smartAdvanceTo(obs, centerTarget, chat);
  }
  if (distToCenter <= 4 && obs.gold < 8) {
    const pad = obs.visibleGoldPads.find((p) => p.kind === 'center' && p.gold > 0);
    if (pad) return smartAdvanceTo(obs, { x: pad.x, z: pad.z }, chat);
  }
  return smartAdvanceTo(obs, rivalBed, chat);
}

// 1. Initialize MCP session
const init = await rpc('initialize', {
  protocolVersion: '2025-03-26',
  capabilities: {},
  clientInfo: { name: 'sky-siege-live-oracle', version: '1.0.0' },
});
if (init.error) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);
await rpc('notifications/initialized', {}, true);

// 2. Observe Beat 0 and play until done: true
let text = await callTool('ss_observe', {});
let obs = parseObs(text);

let guard = 0;
while (!obs.done && guard < 70) {
  guard += 1;
  const action = decide(obs);
  text = await callTool('ss_step', action);
  obs = parseObs(text);
}

console.log(JSON.stringify({ done: obs.done, beat: obs.beat, alive: obs.alive }, null, 2));
NODE
