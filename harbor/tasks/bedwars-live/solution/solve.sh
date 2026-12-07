#!/bin/bash
set -eu
node --input-type=module - <<'NODE'
const url = process.env.BEDWARS_MCP_URL || 'http://episode:8765/mcp';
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

function parseInv(str) {
  const inv = {
    iron: 0, gold: 0, diamond: 0, emerald: 0,
    wool: 0, endstone: 0, obsidian: 0, tnt: 0, pearl: 0, gapple: 0,
  };
  const keyMap = {
    iron: 'iron', gold: 'gold', dia: 'diamond', em: 'emerald',
    wool: 'wool', end: 'endstone', obs: 'obsidian',
    tnt: 'tnt', pearl: 'pearl', gapple: 'gapple',
  };
  for (const m of str.matchAll(/([a-z]+):(\d+)/g)) {
    const k = keyMap[m[1]];
    if (k) inv[k] = Number(m[2]);
  }
  return inv;
}

function parseObs(text) {
  const done = text.includes('done: true');
  const beatM = text.match(/BEAT (\d+)\/(\d+)/i);
  const beat = beatM ? Number(beatM[1]) : 0;
  const suddenDeath = text.includes('SUDDEN DEATH ACTIVE');

  const youLine = text.match(/^YOU \(R0\): (.+)$/m)?.[1] ?? '';
  const posM = youLine.match(/@ \((\d+),(\d+)\)/);
  const x = posM ? Number(posM[1]) : 7;
  const z = posM ? Number(posM[2]) : 7;
  const alive = youLine.startsWith('ALIVE');
  const onHome = youLine.includes('[ON HOME ISLAND');
  const hpM = youLine.match(/HP=(\d+)\/(\d+)/);
  const hp = hpM ? Number(hpM[1]) : 20;
  const swM = youLine.match(/sw=(\w+)/);
  const sword = swM ? swM[1] : 'wood';
  const arM = youLine.match(/ar=(\w+)/);
  const armor = arM ? arM[1] : 'leather';
  const hasPick = youLine.includes('pickaxe');

  const invLine = text.match(/^INV: (.+)$/m)?.[1] ?? '';
  const inv = parseInv(invLine);

  const homeLine = text.match(/^HOME: (.+)$/m)?.[1] ?? '';
  const chestM = homeLine.match(/Chest@\(\d+,\d+\) \[([^\]]*)\]/);
  const chestInv = parseInv(chestM ? chestM[1] : '');
  const upM = homeLine.match(/Upgrades=\[([^\]]*)\]/);
  const upStr = upM ? upM[1] : '';
  const upgrades = {
    sharpness: upStr.includes('sharpness'),
    protection: upStr.includes('protection'),
    forge: upStr.includes('forge'),
  };

  const bedsLine = text.match(/^BEDS: (.+)$/m)?.[1] ?? '';
  const beds = [];
  for (const seg of bedsLine.split(' | ')) {
    const bm = seg.match(/^([RBGY]) ([^@]+)@\((\d+),(\d+)\): (ALIVE|BROKEN) \((\d+)\/2 active\)(.*)$/);
    if (bm) {
      beds.push({
        code: bm[1],
        name: bm[2].replace('(YOU)', ''),
        x: Number(bm[3]),
        z: Number(bm[4]),
        alive: bm[5] === 'ALIVE',
        active: Number(bm[6]),
        exposed: bm[7].includes('EXPOSED'),
        hasLayers: bm[7].includes('layers=[') && !bm[7].includes('EXPOSED') && !bm[7].includes('fog'),
      });
    }
  }

  const enemies = [];
  for (const m of text.matchAll(
    /^- ([RBGY]\d) \(seat=(\d+), (\w+)\): \((\d+),(\d+)\) dist=(\d+) hp=(\d+)\/(\d+) sw=(\w+) ar=(\w+)(.*)$/gm,
  )) {
    enemies.push({
      tag: m[1],
      seatId: Number(m[2]),
      teamName: m[3],
      x: Number(m[4]),
      z: Number(m[5]),
      dist: Number(m[6]),
      hp: Number(m[7]),
      sword: m[9],
      armor: m[10],
      onWool: m[11].includes('WOOL BRIDGE') || m[11].includes('wool bridge'),
    });
  }
  enemies.sort((a, b) => a.dist - b.dist);

  return { done, beat, suddenDeath, x, z, alive, onHome, hp, sword, armor, hasPick, inv, chestInv, upgrades, beds, enemies };
}

const SWORD_RANK = { wood: 0, stone: 1, iron: 2, diamond: 3 };
const ARMOR_RANK = { leather: 0, chain: 1, iron: 2, diamond: 3 };
const HOME_GENS = { R: [8, 8], B: [33, 8], G: [33, 33], Y: [8, 33] };

function moveOrBridge(obs, tx, tz) {
  if (obs.inv.wool > 0) return { op: 'bridge', x: tx, z: tz };
  return { op: 'move', x: tx, z: tz };
}

function decide(obs) {
  if (!obs.alive) return { op: 'wait' };

  // 1. Heal if hurt and holding gapple
  if (obs.inv.gapple > 0 && obs.hp <= 12) {
    return { op: 'heal' };
  }

  // 2. Void-drop any enemy standing on wool within break range
  for (const e of obs.enemies) {
    if (e.dist <= 2 && e.onWool && !(e.x === obs.x && e.z === obs.z)) {
      return { op: 'break', x: e.x, z: e.z };
    }
  }

  // 3. Defend Red bed immediately if an enemy is near (6,6)
  for (const e of obs.enemies) {
    if (mdist(e.x, e.z, 6, 6) <= 6 && e.dist <= 6) {
      if (e.dist <= 4) return { op: 'attack', target: e.tag };
      return moveOrBridge(obs, e.x, e.z);
    }
  }

  // 4. Smash or TNT any nearby alive enemy bed
  for (const b of obs.beds) {
    if (b.code === 'R' || !b.alive) continue;
    const d = mdist(obs.x, obs.z, b.x, b.z);
    if (d <= 3 && obs.inv.tnt > 0 && (b.hasLayers || d === 3)) {
      return { op: 'tnt', x: b.x, z: b.z };
    }
    if (d <= 4) {
      return { op: 'attack', target: 'bed' };
    }
  }

  // 5. Fight close enemies
  const near = obs.enemies[0];
  if (near && near.dist <= 4) {
    if (obs.inv.tnt > 0 && near.dist <= 3 && near.hp >= 12) {
      return { op: 'tnt', x: near.x, z: near.z };
    }
    return { op: 'attack', target: near.tag };
  }

  const swRank = SWORD_RANK[obs.sword] ?? 0;
  const arRank = ARMOR_RANK[obs.armor] ?? 0;

  // 6. Home island shopping & team upgrades
  if (obs.onHome) {
    if (obs.chestInv.diamond > 0 && obs.inv.diamond + obs.chestInv.diamond >= 3) {
      return { op: 'withdraw', item: 'diamond', amount: obs.chestInv.diamond };
    }
    if (obs.chestInv.gold >= 4 && obs.inv.gold < 7) {
      return { op: 'withdraw', item: 'gold', amount: obs.chestInv.gold };
    }
    if (!obs.upgrades.sharpness && obs.inv.diamond >= 4) {
      return { op: 'upgrade', item: 'sharpness', chat_team: 'Unlocked Sharpness!' };
    }
    if (!obs.upgrades.protection && obs.inv.diamond >= 4) {
      return { op: 'upgrade', item: 'protection', chat_team: 'Unlocked Protection!' };
    }
    if (!obs.upgrades.forge && obs.inv.diamond >= 3) {
      return { op: 'upgrade', item: 'forge', chat_team: 'Unlocked Forge!' };
    }

    if (obs.inv.emerald >= 4 && swRank < 3) return { op: 'buy', item: 'diamond_sword' };
    if (obs.inv.emerald >= 6 && arRank < 3) return { op: 'buy', item: 'diamond_armor' };
    if (obs.inv.emerald >= 4 && obs.inv.pearl < 1) return { op: 'buy', item: 'pearl' };

    if (obs.inv.wool < 24 && obs.inv.iron >= 4) return { op: 'buy', item: 'wool', amount: 2 };
    if (swRank < 2 && obs.inv.gold >= 7) return { op: 'buy', item: 'iron_sword' };
    if (arRank < 2 && obs.inv.gold >= 12) return { op: 'buy', item: 'iron_armor' };
    if (obs.inv.tnt < 1 && obs.inv.gold >= 4) return { op: 'buy', item: 'tnt' };
    if (obs.inv.gapple < 2 && obs.inv.gold >= 3) return { op: 'buy', item: 'gapple' };
    if (swRank < 1 && obs.inv.iron >= 10) return { op: 'buy', item: 'stone_sword' };
    if (!obs.hasPick && obs.inv.iron >= 10) return { op: 'buy', item: 'pickaxe' };
    if (arRank < 1 && obs.inv.iron >= 24) return { op: 'buy', item: 'chain_armor' };

    const minWool = obs.suddenDeath ? 8 : 20;
    if (obs.inv.wool < minWool) {
      if (mdist(obs.x, obs.z, 8, 8) > 2) return { op: 'move', x: 8, z: 8 };
      return { op: 'wait' };
    }
  }

  // Bank emeralds/diamonds if carrying enough for a major spike (before beat 32)
  if (obs.inv.emerald >= 4 && swRank < 3) {
    return moveOrBridge(obs, 8, 8);
  }
  if (obs.beat < 32 && obs.inv.diamond >= 4 && (!obs.upgrades.sharpness || !obs.upgrades.protection)) {
    return moveOrBridge(obs, 8, 8);
  }

  // 7. Target alive enemy beds (prioritize Yellow mid_emerald first, then closest!)
  const prio = { Y: 0, B: 1, G: 2 };
  const aliveEnemyBeds = obs.beds
    .filter((b) => b.code !== 'R' && b.alive && b.active > 0)
    .sort((a, b) => (prio[a.code] ?? 9) - (prio[b.code] ?? 9) || mdist(obs.x, obs.z, a.x, a.z) - mdist(obs.x, obs.z, b.x, b.z));

  if (aliveEnemyBeds.length > 0) {
    const tgt = aliveEnemyBeds[0];
    if (obs.inv.wool < 4 && mdist(obs.x, obs.z, tgt.x, tgt.z) > 6) {
      return moveOrBridge(obs, 8, 8);
    }
    return moveOrBridge(obs, tgt.x, tgt.z);
  }

  // 8. Hunt remaining enemies
  if (near) {
    return moveOrBridge(obs, near.x, near.z);
  }
  if (obs.suddenDeath && mdist(obs.x, obs.z, 20, 20) > 4) {
    return moveOrBridge(obs, 20, 20);
  }
  const survivingTeam = obs.beds.find((b) => b.code !== 'R' && b.active > 0);
  if (survivingTeam) {
    const [gx, gz] = HOME_GENS[survivingTeam.code];
    return moveOrBridge(obs, gx, gz);
  }
  return moveOrBridge(obs, 20, 20);
}

// 1. Initialize MCP session
const init = await rpc('initialize', {
  protocolVersion: '2025-03-26',
  capabilities: {},
  clientInfo: { name: 'bedwars-live-oracle', version: '1.0.0' },
});
if (init.error) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);
await rpc('notifications/initialized', {}, true);

// 2. Observe Beat 0 and play until done: true
let text = await callTool('bw_observe', {});
let obs = parseObs(text);

let guard = 0;
while (!obs.done && guard < 80) {
  guard += 1;
  const action = decide(obs);
  text = await callTool('bw_step', action);
  obs = parseObs(text);
}

console.log(JSON.stringify({ done: obs.done, beat: obs.beat, alive: obs.alive }, null, 2));
NODE
