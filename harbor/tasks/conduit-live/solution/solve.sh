#!/bin/bash
set -eu
node --input-type=module - <<'NODE'
const url = process.env.CONDUIT_MCP_URL || 'http://episode:8765/mcp';

const GRID_H = 13;
const WEST_MIN_X = 0;
const WEST_MAX_X = 10;
const DIRECTIONS = ['N', 'E', 'S', 'W'];
const DIR_DELTA = {
  N: { dx: 0, dy: -1 },
  E: { dx: 1, dy: 0 },
  S: { dx: 0, dy: 1 },
  W: { dx: -1, dy: 0 },
};
const MACHINE_COST = {
  MINER: 25,
  ASSEMBLER: 35,
  BELT: 4,
  SPLITTER: 12,
  BUFFER: 10,
  GENERATOR: 45,
};
const MACHINE_MW = {
  MINER: 10,
  ASSEMBLER: 15,
  BELT: 0,
  SPLITTER: 2,
  BUFFER: 0,
  GENERATOR: 0,
};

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

function coordKey(x, y) {
  return `${x},${y}`;
}

function stepPoint(p, dir) {
  const d = DIR_DELTA[dir];
  return { x: p.x + d.dx, y: p.y + d.dy };
}

function manhattan(a, b) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function dirBetween(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 1 && dy === 0) return 'E';
  if (dx === -1 && dy === 0) return 'W';
  if (dx === 0 && dy === 1) return 'S';
  if (dx === 0 && dy === -1) return 'N';
  return null;
}

// Reconstruct WEST local grid strictly from legal MCP observation payload
function buildLocalView(obs) {
  const tiles = new Map();
  for (let y = 0; y < GRID_H; y++) {
    for (let x = WEST_MIN_X; x <= WEST_MAX_X; x++) {
      tiles.set(coordKey(x, y), 'FLOOR');
    }
  }
  const landmarks = obs.landmarks || {};
  const oreVeins = [...(landmarks.oreVeins || [])].sort((a, b) => a.y - b.y || a.x - b.x);
  for (const v of oreVeins) tiles.set(coordKey(v.x, v.y), 'ORE_FE');
  const dock = landmarks.dock || { x: 1, y: 6 };
  tiles.set(coordKey(dock.x, dock.y), 'WEST_DOCK');
  for (const p of landmarks.pillars || []) tiles.set(coordKey(p.x, p.y), 'PILLAR');

  const machines = new Map();
  for (const m of obs.machines || []) {
    if (m.x >= WEST_MIN_X && m.x <= WEST_MAX_X) {
      machines.set(coordKey(m.x, m.y), m);
    }
  }

  const portsById = new Map();
  for (const p of obs.ports || []) {
    portsById.set(p.id, p);
  }

  return { minX: WEST_MIN_X, maxX: WEST_MAX_X, tiles, machines, oreVeins, dock, portsById };
}

function isFreeFloor(view, x, y, blocked) {
  if (x < view.minX || x > view.maxX || y < 0 || y >= GRID_H) return false;
  const k = coordKey(x, y);
  if (blocked && blocked.has(k)) return false;
  if (view.tiles.get(k) !== 'FLOOR') return false;
  if (view.machines.has(k)) return false;
  return true;
}

function tryLPath(view, start, goal, via, blocked) {
  const path = [start];
  let cx = start.x;
  let cy = start.y;

  const walkX = () => {
    const dx = Math.sign(goal.x - cx);
    while (cx !== goal.x) {
      cx += dx;
      if (!isFreeFloor(view, cx, cy, blocked)) return false;
      path.push({ x: cx, y: cy });
    }
    return true;
  };
  const walkY = () => {
    const dy = Math.sign(goal.y - cy);
    while (cy !== goal.y) {
      cy += dy;
      if (!isFreeFloor(view, cx, cy, blocked)) return false;
      path.push({ x: cx, y: cy });
    }
    return true;
  };

  if (via === 'hv') {
    if (!walkX() || !walkY()) return null;
  } else {
    if (!walkY() || !walkX()) return null;
  }
  return path;
}

function bfsPath(view, start, goalSet, blocked) {
  if (!isFreeFloor(view, start.x, start.y, blocked)) return null;
  const startKey = coordKey(start.x, start.y);
  if (goalSet.has(startKey)) return [start];

  const goalPoints = [];
  for (const gk of goalSet) {
    const [xs, ys] = gk.split(',');
    goalPoints.push({ x: Number(xs), y: Number(ys) });
  }
  goalPoints.sort((a, b) => manhattan(start, a) - manhattan(start, b) || a.y - b.y || a.x - b.x);

  let bestLPath = null;
  for (const g of goalPoints) {
    if (bestLPath && manhattan(start, g) + 1 >= bestLPath.length) break;
    for (const via of ['hv', 'vh']) {
      const lp = tryLPath(view, start, g, via, blocked);
      if (lp && (!bestLPath || lp.length < bestLPath.length)) {
        bestLPath = lp;
      }
    }
  }

  const parent = new Map();
  parent.set(startKey, null);
  const queue = [start];
  let head = 0;

  while (head < queue.length) {
    const cur = queue[head++];
    for (const dir of DIRECTIONS) {
      const nxt = stepPoint(cur, dir);
      const nk = coordKey(nxt.x, nxt.y);
      if (parent.has(nk)) continue;
      if (!isFreeFloor(view, nxt.x, nxt.y, blocked)) continue;
      parent.set(nk, cur);
      if (goalSet.has(nk)) {
        const rev = [nxt];
        let p = cur;
        while (p) {
          rev.push(p);
          p = parent.get(coordKey(p.x, p.y)) ?? null;
        }
        rev.reverse();
        if (bestLPath && bestLPath.length <= rev.length) return bestLPath;
        return rev;
      }
      queue.push(nxt);
    }
  }
  return bestLPath;
}

function firstLayBeltSegment(path, finalTargetDir) {
  if (path.length === 1) {
    return {
      fromX: path[0].x,
      fromY: path[0].y,
      toX: path[0].x,
      toY: path[0].y,
      via: 'hv',
      endDir: finalTargetDir,
    };
  }
  const firstDir = dirBetween(path[0], path[1]);
  const via = firstDir === 'E' || firstDir === 'W' ? 'hv' : 'vh';

  let turnCount = 0;
  let lastDir = firstDir;
  let endIdx = 1;
  for (let i = 1; i < path.length - 1; i++) {
    const d = dirBetween(path[i], path[i + 1]);
    if (d !== lastDir) {
      turnCount++;
      if (turnCount > 1) break;
      lastDir = d;
    }
    endIdx = i + 1;
  }

  const endDir =
    endIdx < path.length - 1 ? dirBetween(path[endIdx], path[endIdx + 1]) : finalTargetDir;

  return {
    fromX: path[0].x,
    fromY: path[0].y,
    toX: path[endIdx].x,
    toY: path[endIdx].y,
    via,
    endDir,
  };
}

function traceBeltToPort(view, start, portId) {
  const port = view.portsById.get(portId);
  if (!port) return { status: 'blocked', at: start };
  const intake = port.westIntake;

  const startKey = coordKey(start.x, start.y);
  if (!view.machines.has(startKey)) {
    return isFreeFloor(view, start.x, start.y)
      ? { status: 'missing', tip: start }
      : { status: 'blocked', at: start };
  }

  const seen = new Set();
  let cur = start;
  for (let steps = 0; steps < 64; steps++) {
    const k = coordKey(cur.x, cur.y);
    if (seen.has(k)) return { status: 'blocked', at: cur };
    seen.add(k);

    const m = view.machines.get(k);
    if (!m || (m.kind !== 'BELT' && m.kind !== 'BUFFER')) {
      return { status: 'blocked', at: cur };
    }
    const nxt = stepPoint(cur, m.dir);
    if (nxt.x === intake.x && nxt.y === intake.y) {
      return { status: 'connected' };
    }
    if (nxt.x < view.minX || nxt.x > view.maxX || nxt.y < 0 || nxt.y >= GRID_H) {
      return { status: 'blocked', at: cur };
    }
    const nk = coordKey(nxt.x, nxt.y);
    if (view.machines.has(nk)) {
      const nm = view.machines.get(nk);
      if (nm.kind === 'BELT' || nm.kind === 'BUFFER') {
        cur = nxt;
        continue;
      }
      return { status: 'blocked', at: cur };
    }
    if (view.tiles.get(nk) === 'FLOOR') {
      return { status: 'open_tip', tip: nxt };
    }
    return { status: 'blocked', at: cur };
  }
  return { status: 'blocked', at: cur };
}

function planBeltToPort(view, credits, start, portId, blocked) {
  const trace = traceBeltToPort(view, start, portId);
  if (trace.status === 'connected' || trace.status === 'blocked') return null;

  const port = view.portsById.get(portId);
  if (!port) return null;
  const entry = port.ownEntry;
  const goals = new Set([coordKey(entry.x, entry.y)]);
  const path = bfsPath(view, trace.tip, goals, blocked);
  if (!path) return null;

  const seg = firstLayBeltSegment(path, 'E');
  const segLen = Math.abs(seg.toX - seg.fromX) + Math.abs(seg.toY - seg.fromY) + 1;
  if (credits < segLen * MACHINE_COST.BELT) return { kind: 'wait' };

  return {
    kind: 'lay_belt',
    fromX: seg.fromX,
    fromY: seg.fromY,
    toX: seg.toX,
    toY: seg.toY,
    via: seg.via,
    endDir: seg.endDir,
  };
}

function findGeneratorSpot(view) {
  const xs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const ys = [0, 12, 1, 11, 6, 5, 7, 2, 10, 3, 9, 4, 8];
  for (const x of xs) {
    for (const y of ys) {
      if (isFreeFloor(view, x, y)) return { x, y };
    }
  }
  return null;
}

// Pure zero-leak client policy state
let agreedPort = null;
let announcedPort = null;
let throttledMinerKey = null;
let portBeltDemolished = false;

function isPortOpen(obs, pid) {
  return (obs.ports || []).some((p) => p.id === pid && p.status === 'OPEN');
}

function decide(obs) {
  if (obs.done) return { kind: 'wait' };
  const view = buildLocalView(obs);

  // 1. Select an OPEN port (and reroute automatically if active port ever ruptures!)
  let shockReroute = false;
  if (!agreedPort || !isPortOpen(obs, agreedPort)) {
    if (agreedPort && !isPortOpen(obs, agreedPort)) {
      shockReroute = true;
      portBeltDemolished = false;
    }
    agreedPort = isPortOpen(obs, 'PORT_N')
      ? 'PORT_N'
      : isPortOpen(obs, 'PORT_S')
        ? 'PORT_S'
        : (obs.ports || []).find((p) => p.status === 'OPEN')?.id ?? null;
  }

  const needAnnounce = agreedPort !== null && announcedPort !== agreedPort;
  const radioText = needAnnounce
    ? shockReroute
      ? `PORT:${agreedPort} SHOCK_REROUTE`
      : `PORT:${agreedPort} POWER_COORD`
    : undefined;

  const withRadio = (act) => {
    if (radioText) {
      announcedPort = agreedPort;
      return { ...act, radio: radioText };
    }
    return act;
  };

  const northVein = view.oreVeins[0];
  const southVein = view.oreVeins[view.oreVeins.length - 1];
  const portVein = agreedPort === 'PORT_S' ? southVein : northVein;
  const dockVein = portVein === northVein ? southVein : northVein;

  const sharedCap = obs.power?.sharedCapMW ?? 90;
  const sharedDraw = obs.power?.sharedDrawMW ?? obs.power?.ownDrawMW ?? 0;

  // 2. Shared power safety: if grid is still overloaded after Beat 21 opening yield, throttle dock miner
  if (sharedDraw > sharedCap && obs.beat >= 21 && dockVein) {
    const dockMiner = view.machines.get(coordKey(dockVein.x, dockVein.y));
    if (dockMiner && dockMiner.kind === 'MINER' && dockMiner.enabled) {
      throttledMinerKey = coordKey(dockVein.x, dockVein.y);
      return withRadio({
        kind: 'toggle_power',
        x: dockMiner.x,
        y: dockMiner.y,
        enabled: false,
      });
    }
  }

  // 3. Re-enable throttled dock miner immediately once shared grid headroom permits
  if (throttledMinerKey && sharedDraw + MACHINE_MW.MINER <= sharedCap) {
    const m = view.machines.get(throttledMinerKey);
    if (m && !m.enabled) {
      throttledMinerKey = null;
      return withRadio({ kind: 'toggle_power', x: m.x, y: m.y, enabled: true });
    }
    throttledMinerKey = null;
  }

  // 4. Rewire portVein's Assembler cleanly to agreedPort (preserving held belt item via $0 rotate)
  if (agreedPort && portVein) {
    const portMiner = view.machines.get(coordKey(portVein.x, portVein.y));
    if (portMiner && portMiner.kind === 'MINER') {
      if (!portMiner.enabled && sharedDraw + MACHINE_MW.MINER <= sharedCap) {
        return withRadio({
          kind: 'toggle_power',
          x: portMiner.x,
          y: portMiner.y,
          enabled: true,
        });
      }
      const asmPos = stepPoint(portVein, portMiner.dir);
      const asm = view.machines.get(coordKey(asmPos.x, asmPos.y));
      if (asm && asm.kind === 'ASSEMBLER') {
        const outStart = stepPoint(asmPos, asm.dir);
        const trace = traceBeltToPort(view, outStart, agreedPort);
        if (trace.status !== 'connected') {
          const outMachine = view.machines.get(coordKey(outStart.x, outStart.y));
          if (outMachine && outMachine.kind === 'BELT') {
            const portEntry = view.portsById.get(agreedPort).ownEntry;
            const candidateDirs = [...DIRECTIONS].sort((a, b) => {
              const pa = stepPoint(outStart, a);
              const pb = stepPoint(outStart, b);
              return manhattan(pa, portEntry) - manhattan(pb, portEntry);
            });

            // If an adjacent branch already connects to agreedPort, rotate outStart into it for $0!
            for (const d of candidateDirs) {
              const nb = stepPoint(outStart, d);
              if (nb.x === asmPos.x && nb.y === asmPos.y) continue;
              const nbTrace = traceBeltToPort(view, nb, agreedPort);
              if (nbTrace.status === 'connected') {
                return withRadio({
                  kind: 'place',
                  machine: 'BELT',
                  x: outStart.x,
                  y: outStart.y,
                  dir: d,
                });
              }
            }

            // Otherwise lay the belt branch starting from the best free neighbor of outStart
            for (const d of candidateDirs) {
              const nb = stepPoint(outStart, d);
              if (nb.x === asmPos.x && nb.y === asmPos.y) continue;
              const beltAct = planBeltToPort(view, obs.credits, nb, agreedPort);
              if (beltAct) return withRadio(beltAct);
            }
          }

          if (!portBeltDemolished && outMachine) {
            portBeltDemolished = true;
            return withRadio({ kind: 'demolish', x: outStart.x, y: outStart.y });
          }
          const beltAct = planBeltToPort(view, obs.credits, outStart, agreedPort);
          if (beltAct) return withRadio(beltAct);
        }
      }
    }
  }

  // 5. Build GENERATOR (+25 MW) right after belt is laid so shared grid cap rises 90 -> 115 -> 140 MW
  if ((obs.power?.generatorsBuilt ?? 0) < (obs.power?.maxGenerators ?? 1)) {
    const genSpot = findGeneratorSpot(view);
    if (genSpot && obs.credits >= MACHINE_COST.GENERATOR) {
      return withRadio({
        kind: 'place',
        machine: 'GENERATOR',
        x: genSpot.x,
        y: genSpot.y,
        dir: 'N',
      });
    }
  }

  // 6. Re-enable any disabled Miner/Assembler if shared grid has headroom
  for (const m of view.machines.values()) {
    if (
      (m.kind === 'MINER' || m.kind === 'ASSEMBLER') &&
      !m.enabled &&
      sharedDraw + MACHINE_MW[m.kind] <= sharedCap
    ) {
      return withRadio({ kind: 'toggle_power', x: m.x, y: m.y, enabled: true });
    }
  }

  return withRadio({ kind: 'wait' });
}

// 1. Initialize MCP session
const init = await rpc('initialize', {
  protocolVersion: '2025-03-26',
  capabilities: {},
  clientInfo: { name: 'conduit-live-oracle', version: '1.0.0' },
});
if (init.error) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);
await rpc('notifications/initialized', {}, true);

// 2. Observe Beat 20 and play Beats 21..50 until done: true
let obs = await callTool('observe', {});

let guard = 0;
while (!obs.done && guard < 40) {
  guard += 1;
  const action = decide(obs);
  obs = await callTool('act', action);
}

console.log(
  JSON.stringify(
    {
      done: obs.done,
      beat: obs.beat,
      credits: obs.credits,
      agreedPort,
      power: obs.power,
      finalSummary: obs.finalSummary,
    },
    null,
    2,
  ),
);
NODE
