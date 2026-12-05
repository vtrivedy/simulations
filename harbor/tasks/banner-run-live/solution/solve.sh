#!/bin/bash
set -eu
node --input-type=module - <<'NODE'
const url = process.env.CTF_MCP_URL || 'http://episode:8765/mcp';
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

async function callTool(name, args) {
  const resp = await rpc('tools/call', { name, arguments: args });
  if (resp.error) throw new Error(`${name} RPC error: ${JSON.stringify(resp.error)}`);
  const text = resp.result?.content?.[0]?.text ?? '{}';
  const parsed = JSON.parse(text);
  if (!parsed.ok) throw new Error(`${name} failed: ${parsed.error ?? text}`);
  return parsed.data;
}

function mdist(ax, az, bx, bz) {
  return Math.abs(ax - bx) + Math.abs(az - bz);
}

function ownHalf(side, x) {
  return side === 0 ? x < 24 : x >= 24;
}

function pickGoFromOptions(u, tx, tz, enemies, avoidR) {
  const sx = u.x;
  const sz = u.z;
  const curD = mdist(sx, sz, tx, tz);
  const onEnemy = !ownHalf(u._side, sx);
  let best = null;
  let bestScore = -1e9;
  for (const entry of u.options) {
    const o = entry.command;
    if (o.op !== 'go') continue;
    const d = mdist(o.x, o.z, tx, tz);
    let sc = (curD - d) * 18 - d * 0.55 + mdist(sx, sz, o.x, o.z) * 0.15;
    if (enemies && avoidR > 0 && onEnemy) {
      for (const e of enemies) {
        const ed = mdist(o.x, o.z, e.x, e.z);
        if (ed <= avoidR) sc -= (avoidR + 1 - ed) * 16;
      }
    }
    if (sc > bestScore) {
      bestScore = sc;
      best = o;
    }
  }
  return best || { op: 'wait' };
}

function pickBridgeZ(sz, tz, openBridges, prefZ) {
  const cands = openBridges.length > 0 ? openBridges : [11, 12, 4, 19];
  let bestZ = cands[0];
  let bestCost = 1e9;
  for (const cz of cands) {
    let c = Math.abs(sz - cz) * 1.1 + Math.abs(tz - cz) * 0.6;
    if (prefZ !== null) c += Math.abs(cz - prefZ) * 0.5;
    if (c < bestCost) {
      bestCost = c;
      bestZ = cz;
    }
  }
  return bestZ;
}

function routeTarget(sx, sz, tx, tz, openBridges, prefZ) {
  if (sx >= 22 && sx <= 25) {
    if (tx >= 26) return [27, sz];
    if (tx <= 21) return [20, sz];
  }
  const goingEast = sx <= 21 && tx >= 26;
  const goingWest = sx >= 26 && tx <= 21;
  if (goingEast || goingWest) {
    const bz = pickBridgeZ(sz, tz, openBridges, prefZ);
    const entryX = goingEast ? 21 : 26;
    const exitX = goingEast ? 27 : 20;
    if (Math.abs(sz - bz) <= 1 && ((goingEast && sx >= 19) || (goingWest && sx <= 28))) {
      return [exitX, bz];
    }
    return [entryX, bz];
  }
  return [tx, tz];
}

function toWireOrder(cmd) {
  return { type: cmd.op, ...cmd };
}

// 1. Initialize MCP session
const init = await rpc('initialize', {
  protocolVersion: '2024-11-05',
  capabilities: {},
  clientInfo: { name: 'banner-run-live-oracle', version: '1.0.0' },
});
if (init.error) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);
await rpc('notifications/initialized', {}, true);

// 2. Start locked live match
let obs = await callTool('ctf_live_start', {});
const matchId = obs.matchId;

// Track known open bridges per period from fog-of-war observations
let lastPeriod = obs.period;
let openBridges = [];

while (!obs.done) {
  if (obs.period !== lastPeriod) {
    lastPeriod = obs.period;
    openBridges = [];
  }
  for (const b of obs.bridges || []) {
    if (b.status === 'OPEN') {
      if (!openBridges.includes(b.z)) openBridges.push(b.z);
    } else if (typeof b.status === 'string' && b.status.startsWith('GAP')) {
      openBridges = openBridges.filter((z) => z !== b.z);
    }
  }

  const side = obs.side;
  const dirSign = side === 0 ? 1 : -1;
  const [homeX, homeZ] = obs.home;
  const [eHomeX, eHomeZ] = obs.enemyHome;
  const enemies = obs.visibleEnemies || [];
  const flags = obs.flags || [];
  const ownFlag = flags.find((f) => f.team === obs.team) || null;
  const enemyFlag = flags.find((f) => f.team !== obs.team) || null;
  const ownFlagLoose = ownFlag && ownFlag.carrier === null && (ownFlag.x !== ownFlag.home[0] || ownFlag.z !== ownFlag.home[1]);
  const enemyFlagLoose = enemyFlag && enemyFlag.carrier === null && (enemyFlag.x !== enemyFlag.home[0] || enemyFlag.z !== enemyFlag.home[1]);
  const enemyCarrier = enemies.find((e) => e.carrying !== null) || null;
  const intruders = enemies.filter((e) => e.onOurHalf);

  const units = obs.units.map((u) => ({ ...u, _side: side }));
  const friendlyCarrier = units.find((u) => u.carrying !== null) || null;

  const wingLaneZ = side === 0 ? 4 : 19;
  const centerLaneZ = side === 0 ? 11 : 12;
  const altLaneZ = side === 0 ? 19 : 4;

  const orders = {};
  let catchAssign = null;

  // Pass 1: Carrier acts first
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.wait > 0 || u.carrying === null) continue;
    let cmd = null;
    const curD = mdist(u.x, u.z, homeX, homeZ);

    // Check high-value relay throw toward home to a nearby teammate
    if (curD > u.effectiveSpeed) {
      let bestThrow = null;
      let bestScore = -1e9;
      let bestMate = -1;
      for (const opt of u.options) {
        const o = opt.command;
        if (o.op !== 'throw') continue;
        const adv = curD - mdist(o.x, o.z, homeX, homeZ);
        if (adv < 3) continue;
        let minEn = 99;
        for (const e of enemies) minEn = Math.min(minEn, mdist(o.x, o.z, e.x, e.z));
        if (minEn <= 2) continue;
        for (const mt of units) {
          if (mt.id === u.id || mt.carrying !== null || mt.wait > 0) continue;
          const md = mdist(o.x, o.z, mt.x, mt.z);
          if (md <= 3) {
            const sc = adv * 12 + (70 - md * 18);
            if (sc > bestScore) {
              bestScore = sc;
              bestThrow = o;
              bestMate = mt.id;
            }
          }
        }
      }
      if (bestThrow) {
        cmd = bestThrow;
        catchAssign = [bestThrow.x, bestThrow.z, bestMate];
      }
    }

    if (!cmd) {
      const [tx, tz] = routeTarget(u.x, u.z, homeX, homeZ, openBridges, centerLaneZ);
      cmd = pickGoFromOptions(u, tx, tz, enemies, 2);
    }
    orders[String(u.id)] = toWireOrder(cmd);
  }

  // Pass 2: Remaining units
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (orders[String(u.id)]) continue;
    if (u.wait > 0) {
      orders[String(u.id)] = { type: 'wait' };
      continue;
    }

    let cmd = null;
    if (catchAssign && catchAssign[2] === u.id) {
      cmd = (u.x === catchAssign[0] && u.z === catchAssign[1])
        ? { op: 'wait' }
        : pickGoFromOptions(u, catchAssign[0], catchAssign[1], null, 0);
      orders[String(u.id)] = toWireOrder(cmd);
      continue;
    }

    // Immediate universal own-half tag
    const tagOpt = u.options.find((o) => o.command.op === 'tag');
    if (tagOpt) {
      const tgt = enemies.find((e) => e.id === tagOpt.command.target);
      if (tgt && (tgt.carrying !== null || i === 3 || mdist(u.x, u.z, tgt.x, tgt.z) <= 3)) {
        cmd = tagOpt.command;
      }
    }

    // Seat 3: Bridgehead defender & flag recoverer
    if (!cmd && i === 3) {
      if (ownFlagLoose) {
        const [tx, tz] = routeTarget(u.x, u.z, ownFlag.x, ownFlag.z, openBridges, ownFlag.z);
        cmd = pickGoFromOptions(u, tx, tz, null, 0);
      } else if (enemyCarrier && enemyCarrier.onOurHalf) {
        cmd = pickGoFromOptions(u, enemyCarrier.x, enemyCarrier.z, null, 0);
      } else if (intruders.length > 0) {
        intruders.sort((a, b) => mdist(homeX, homeZ, a.x, a.z) - mdist(homeX, homeZ, b.x, b.z));
        cmd = pickGoFromOptions(u, intruders[0].x, intruders[0].z, null, 0);
      } else {
        const gx = side === 0 ? 19 : 28;
        const gz = obs.beat % 12 < 6 ? 11 : 12;
        cmd = pickGoFromOptions(u, gx, gz, null, 0);
      }
      orders[String(u.id)] = toWireOrder(cmd);
      continue;
    }

    // Fast dual-bridge opening: Seat 0 opens wing (z=4 or 19), Seat 1 opens center (z=11 or 12)
    const assignedLaneZ = i === 0 ? wingLaneZ : (i === 1 ? centerLaneZ : altLaneZ);
    if (!cmd && u.planks > 0 && (openBridges.length === 0 || (i <= 1 && !openBridges.includes(assignedLaneZ)))) {
      const placeOpt = u.options.find(
        (o) => o.command.op === 'place' && o.command.x >= 22 && o.command.x <= 25 &&
          (o.command.z === 4 || o.command.z === 11 || o.command.z === 12 || o.command.z === 19)
      );
      if (placeOpt) {
        cmd = placeOpt.command;
      } else {
        const appX = side === 0 ? 23 : 24;
        const targetZ = i <= 1 ? assignedLaneZ : centerLaneZ;
        cmd = pickGoFromOptions(u, appX, targetZ, null, 0);
      }
    }

    if (!cmd && enemyFlagLoose) {
      const [tx, tz] = routeTarget(u.x, u.z, enemyFlag.x, enemyFlag.z, openBridges, enemyFlag.z);
      cmd = pickGoFromOptions(u, tx, tz, null, 0);
    }

    if (!cmd && friendlyCarrier && friendlyCarrier.id !== u.id) {
      let rx = Math.max(10, Math.min(37, friendlyCarrier.x - dirSign * 6));
      if (rx >= 22 && rx <= 25) rx = side === 0 ? 21 : 26;
      const rz = Math.max(3, Math.min(20, friendlyCarrier.z));
      const [tx, tz] = routeTarget(u.x, u.z, rx, rz, openBridges, rz);
      cmd = pickGoFromOptions(u, tx, tz, enemies, 2);
    }

    if (!cmd) {
      const fx = enemyFlag && enemyFlag.carrier === null ? enemyFlag.x : eHomeX;
      const fz = enemyFlag && enemyFlag.carrier === null ? enemyFlag.z : eHomeZ;
      const [tx, tz] = routeTarget(u.x, u.z, fx, fz, openBridges, assignedLaneZ);
      cmd = pickGoFromOptions(u, tx, tz, enemies, 2);
    }

    orders[String(u.id)] = toWireOrder(cmd);
  }

  obs = await callTool('ctf_live_step', {
    matchId,
    orders,
    planNote: `beat ${obs.beat} side=${side} bridges=${openBridges.join(',') || 'none'}`,
  });
}

console.log(JSON.stringify({
  matchId,
  done: obs.done,
  beat: obs.beat,
  score: obs.score,
  winner: obs.winner,
  finalHash: obs.finalHash,
}, null, 2));
NODE
