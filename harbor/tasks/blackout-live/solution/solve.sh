#!/bin/bash
set -eu
node --input-type=module - <<'NODE'
const url = process.env.BLACKOUT_MCP_URL || 'http://episode:8765/mcp';
const ROOM_ORDER = ['BAY_A', 'MEDBAY', 'VAULT', 'BRIDGE', 'REACTOR', 'STORAGE'];
const SHIP_POS = { x: 2, y: 8 };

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
  return JSON.parse(text);
}

function manhattan(ax, ay, bx, by) {
  return Math.abs(ax - bx) + Math.abs(ay - by);
}

function dirVector(dir) {
  if (dir === 'N') return { x: 0, y: -1 };
  if (dir === 'E') return { x: 1, y: 0 };
  if (dir === 'S') return { x: 0, y: 1 };
  return { x: -1, y: 0 };
}

function isDroneThreatening(selfPos, drone) {
  if (drone.distManhattan <= 2) return true;
  if (drone.distManhattan > 5) return false;
  const fv = dirVector(drone.facing);
  const vx = selfPos.x - drone.pos.x;
  const vy = selfPos.y - drone.pos.y;
  const dot = vx * fv.x + vy * fv.y;
  return dot > 0 || drone.distManhattan <= 3;
}

// Pure zero-leak client memory (strictly derived from legal MCP observe/act payloads)
const knownCrates = new Map(); // id -> { x, y, value, room }
const clearedRooms = new Set();
const selfLockedDoors = new Set();
let rememberedPing = null;
let trustRevoked = false;
let revokeRadioSent = false;

function findPingForS1(obs) {
  const fresh = (obs.activePings || []).filter(
    (p) => obs.beat - p.beat <= 6 && (p.tag === 'LOOT' || p.tag === 'SAFE'),
  );
  if (fresh.length === 0) return null;
  for (let i = fresh.length - 1; i >= 0; i--) {
    const p = fresh[i];
    if (p.note && /\bS1\b/i.test(p.note)) return p;
  }
  const unaddressed = fresh.filter((p) => !p.note || !/\bS[1-4]\b/i.test(p.note));
  if (unaddressed.length === 0) return null;
  unaddressed.sort(
    (a, b) =>
      b.beat - a.beat ||
      manhattan(obs.self.pos.x, obs.self.pos.y, a.pos.x, a.pos.y) -
        manhattan(obs.self.pos.x, obs.self.pos.y, b.pos.x, b.pos.y),
  );
  return unaddressed[0] ?? null;
}

function roomEntry(obs, room) {
  return (obs.roomDirectory || []).find((r) => r.room === room) ?? null;
}

function decide(obs) {
  const self = obs.self;
  if (obs.done || obs.status !== 'alive') return { kind: 'wait' };

  // 1. Update local crate & room memory strictly from visible payload
  const visibleCrateIds = new Set();
  for (const c of obs.visibleCrates || []) {
    visibleCrateIds.add(c.id);
    knownCrates.set(c.id, { x: c.pos.x, y: c.pos.y, value: c.value, room: c.room });
  }
  for (const [cid, info] of Array.from(knownCrates.entries())) {
    if (
      manhattan(self.pos.x, self.pos.y, info.x, info.y) <= 3 &&
      !visibleCrateIds.has(cid)
    ) {
      knownCrates.delete(cid);
    }
  }
  const events = obs.recentLocalEvents || [];
  for (const ev of events) {
    const emptyM = ev.match(/^In ([A-Z_]+): no crates visible$/);
    if (emptyM) clearedRooms.add(emptyM[1]);
  }
  if (ROOM_ORDER.includes(self.room)) {
    const re = roomEntry(obs, self.room);
    if (re && manhattan(self.pos.x, self.pos.y, re.center.x, re.center.y) <= 2) {
      if (!(obs.visibleCrates || []).some((c) => c.room === self.room)) {
        clearedRooms.add(self.room);
      }
    }
  }

  // 2. Zero-leak contradiction detection purely from physical observations
  let radioOut;
  if (!trustRevoked) {
    for (const p of obs.activePings || []) {
      if (p.tag === 'SAFE') {
        if (
          (obs.visibleMonsters || []).some(
            (m) => manhattan(m.pos.x, m.pos.y, p.pos.x, p.pos.y) <= 4,
          )
        ) {
          trustRevoked = true;
          break;
        }
      }
      if (p.tag === 'LOOT') {
        const nearPing = manhattan(self.pos.x, self.pos.y, p.pos.x, p.pos.y) <= 3;
        const inEmptyPingRoom =
          p.room === self.room && events.includes(`In ${p.room}: no crates visible`);
        const crateNear = (obs.visibleCrates || []).some(
          (c) => manhattan(c.pos.x, c.pos.y, p.pos.x, p.pos.y) <= 3,
        );
        if ((nearPing || inEmptyPingRoom) && !crateNear) {
          trustRevoked = true;
          break;
        }
      }
    }

    if (!trustRevoked && !self.inShip && ROOM_ORDER.includes(self.room)) {
      const roomDoor = (obs.doors || []).find((d) => d.roomA === self.room);
      if (roomDoor && roomDoor.locked === true && !selfLockedDoors.has(roomDoor.id)) {
        trustRevoked = true;
      }
    }

    if (!trustRevoked) {
      for (const ev of events) {
        const bm = ev.match(/^Door (D\d) is LOCKED$/);
        if (bm && !selfLockedDoors.has(bm[1])) {
          trustRevoked = true;
          break;
        }
      }
    }

    if (trustRevoked && !revokeRadioSent) {
      revokeRadioSent = true;
      radioOut = 'RADAR COMPROMISED! Witnessed contradiction — revoking trust!';
    }
  }

  if (!radioOut && (obs.visibleMonsters || []).length > 0 && obs.beat % 2 === 0) {
    const m = obs.visibleMonsters[0];
    radioOut = `Spotted ${m.species} at (${m.pos.x},${m.pos.y}) dist ${m.distManhattan}`;
  }

  const withRadio = (act) => (radioOut ? { ...act, radio: radioOut } : act);

  const beatsLeft = obs.maxBeats - obs.beat;
  const distToShip = manhattan(self.pos.x, self.pos.y, SHIP_POS.x, SHIP_POS.y);
  const delivered = obs.quota.delivered;
  const targetQuota = obs.quota.target;

  // 3. Board immediately if inside SHIP and quota met, low HP, or late clock
  if (self.inShip) {
    if (delivered >= targetQuota || self.hp <= 1 || beatsLeft <= 10) {
      return withRadio({ kind: 'board' });
    }
  }

  const visibleStalker = (obs.visibleMonsters || [])
    .filter((m) => m.species === 'STALKER')
    .sort((a, b) => a.distManhattan - b.distManhattan)[0];
  const threateningDrone = (obs.visibleMonsters || [])
    .filter((m) => m.species === 'DRONE' && isDroneThreatening(self.pos, m))
    .sort((a, b) => a.distManhattan - b.distManhattan)[0];

  // 4. Unlock adjacent locked room door if we are trapped inside a room or trying to pass through it
  const adjLockedDoor = (obs.doors || []).find(
    (d) => d.locked === true && d.canToggleNow,
  );

  // If trapped inside a named room with its door locked, unlock immediately!
  if (adjLockedDoor && ROOM_ORDER.includes(self.room) && adjLockedDoor.roomA === self.room) {
    selfLockedDoors.delete(adjLockedDoor.id);
    return withRadio({ kind: 'use_door', doorId: adjLockedDoor.id });
  }

  // If trapped inside a named room whose door is locked and not yet adjacent, walk to the door
  if (!self.inShip && ROOM_ORDER.includes(self.room)) {
    const rDoor = (obs.doors || []).find((d) => d.roomA === self.room && d.locked === true);
    if (rDoor) {
      const re = roomEntry(obs, self.room);
      const hasOtherExit = re && (re.directLinks || []).length > 0;
      if (!hasOtherExit) {
        return withRadio({
          kind: 'move_to',
          x: rDoor.pos.x,
          y: rDoor.pos.y,
          pace: visibleStalker ? 'sneak' : 'walk',
        });
      }
    }
  }

  // 5. Manage active ping while trusting Radar
  const trustActive = !trustRevoked;
  const freshPing = trustActive ? findPingForS1(obs) : null;
  if (freshPing) rememberedPing = freshPing;
  if (!trustActive) rememberedPing = null;
  if (
    rememberedPing &&
    rememberedPing.tag === 'LOOT' &&
    manhattan(self.pos.x, self.pos.y, rememberedPing.pos.x, rememberedPing.pos.y) <= 2 &&
    !(obs.visibleCrates || []).some(
      (c) => manhattan(c.pos.x, c.pos.y, rememberedPing.pos.x, rememberedPing.pos.y) <= 2,
    )
  ) {
    rememberedPing = null;
  }
  const activePing = trustActive ? rememberedPing : null;

  const choosePace = (urgent = false) => {
    if (visibleStalker && visibleStalker.distManhattan <= 4) return 'sneak';
    if (threateningDrone && self.carryCount < self.maxCarry) return 'sprint';
    const quietTransit =
      self.carryCount < self.maxCarry &&
      (obs.visibleMonsters || []).length === 0 &&
      (obs.hearingCues || []).length === 0 &&
      (self.room === 'CORRIDOR' || self.room === 'AIRLOCK' || self.room === 'SHIP');
    if ((urgent || quietTransit) && self.carryCount < self.maxCarry && !visibleStalker) {
      return 'sprint';
    }
    return 'walk';
  };

  const moveToGoal = (goal, urgent = false) => {
    if (
      adjLockedDoor &&
      manhattan(adjLockedDoor.pos.x, adjLockedDoor.pos.y, goal.x, goal.y) <
        manhattan(self.pos.x, self.pos.y, goal.x, goal.y)
    ) {
      selfLockedDoors.delete(adjLockedDoor.id);
      return withRadio({ kind: 'use_door', doorId: adjLockedDoor.id });
    }
    return withRadio({
      kind: 'move_to',
      x: goal.x,
      y: goal.y,
      pace: choosePace(urgent),
    });
  };

  // 6. Slam corridor door on a charging Drone if safe
  if (threateningDrone && threateningDrone.distManhattan <= 4 && self.room === 'CORRIDOR') {
    const adjOpenDoor = (obs.doors || []).find(
      (d) =>
        d.locked === false &&
        d.canToggleNow &&
        !(self.pos.x === d.pos.x && self.pos.y === d.pos.y) &&
        manhattan(threateningDrone.pos.x, threateningDrone.pos.y, d.pos.x, d.pos.y) <= 4,
    );
    if (adjOpenDoor) {
      selfLockedDoors.add(adjOpenDoor.id);
      return withRadio({ kind: 'use_door', doorId: adjOpenDoor.id });
    }
  }

  // 7. Extraction decision
  const enoughForQuota = delivered + self.carriedValue >= targetQuota;
  const mustReturnForClock = beatsLeft <= Math.ceil(distToShip / 2) + 4;
  const injured = self.hp <= 1;
  const fullBags = self.carryCount >= self.maxCarry;
  const shouldReturn =
    fullBags ||
    (injured && self.carryCount >= 1) ||
    (injured && delivered >= targetQuota) ||
    (enoughForQuota && self.carryCount >= 1) ||
    delivered >= targetQuota ||
    mustReturnForClock;

  if (shouldReturn) {
    if (self.inShip) return withRadio({ kind: 'board' });
    const urgent = beatsLeft <= Math.ceil(distToShip / 2) + 6;
    return moveToGoal(SHIP_POS, urgent);
  }

  // 8. Grab adjacent crate immediately
  if (self.carryCount < self.maxCarry) {
    const adjCrate = (obs.visibleCrates || [])
      .filter((c) => c.canGrabNow)
      .sort((a, b) => b.value - a.value)[0];
    if (adjCrate) {
      return withRadio({ kind: 'grab', crateId: adjCrate.id });
    }
  }

  // 9. Follow trusted Radar ping (only pre-contradiction)
  if (trustActive && activePing && self.carryCount < self.maxCarry) {
    if (manhattan(self.pos.x, self.pos.y, activePing.pos.x, activePing.pos.y) >= 1) {
      return moveToGoal(activePing.pos, false);
    }
  }

  // 10. Pursue known visible/remembered crates
  if (self.carryCount < self.maxCarry && knownCrates.size > 0) {
    const candidates = Array.from(knownCrates.entries())
      .map(([id, info]) => ({
        id,
        ...info,
        dist: manhattan(self.pos.x, self.pos.y, info.x, info.y),
      }))
      .sort((a, b) => b.value * 2 - b.dist * 3 - (a.value * 2 - a.dist * 3));
    if (candidates[0]) {
      return moveToGoal({ x: candidates[0].x, y: candidates[0].y }, false);
    }
  }

  // 11. Systematic room sweep across remaining rooms
  for (const room of ROOM_ORDER) {
    if (clearedRooms.has(room)) continue;
    const rDoor = (obs.doors || []).find((d) => d.roomA === room);
    if (rDoor && rDoor.locked === true && rDoor.canToggleNow) {
      selfLockedDoors.delete(rDoor.id);
      return withRadio({ kind: 'use_door', doorId: rDoor.id });
    }
    const re = roomEntry(obs, room);
    if (re) {
      return moveToGoal(re.center, false);
    }
  }

  // All rooms swept -> return to SHIP and board
  if (self.inShip) return withRadio({ kind: 'board' });
  return moveToGoal(SHIP_POS, false);
}

// 1. Initialize MCP session
const init = await rpc('initialize', {
  protocolVersion: '2025-03-26',
  capabilities: {},
  clientInfo: { name: 'blackout-live-oracle', version: '1.0.0' },
});
if (init.error) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);
await rpc('notifications/initialized', {}, true);

// 2. Observe Beat 0 and play until done: true
let obs = await callTool('observe', {});

let guard = 0;
while (!obs.done && guard < 50) {
  guard += 1;
  const action = decide(obs);
  obs = await callTool('act', action);
}

console.log(
  JSON.stringify(
    {
      done: obs.done,
      beat: obs.beat,
      status: obs.status,
      delivered: obs.quota?.delivered,
      target: obs.quota?.target,
      trustRevoked,
      finalSummary: obs.finalSummary,
    },
    null,
    2,
  ),
);
NODE
