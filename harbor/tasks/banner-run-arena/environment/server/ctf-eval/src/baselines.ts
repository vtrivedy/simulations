import type { KitId } from '../../ctf-engine/src/types.ts';

export type BaselineId =
  | 'random_walk'
  | 'rush_runners'
  | 'fortress_turtle'
  | 'engineer_bridge'
  | 'relay_pass'
  | 'adaptive_tactician';

export interface BaselineSpec {
  id: BaselineId;
  name: string;
  tier: number;
  description: string;
  kits: readonly KitId[];
  code: string;
}

// ---------------------------------------------------------------------------
// Shared compact JS navigation & tactical helpers embedded in bot code.
// Strictly avoids all sandbox-forbidden identifiers and uses braced loops.
// ---------------------------------------------------------------------------

const COMMON_HELPERS = `
function mdist(ax, az, bx, bz) {
  return Math.abs(ax - bx) + Math.abs(az - bz);
}

function ownHalf(side, x) {
  return side === 0 ? x < 24 : x >= 24;
}

function detHash(a, b) {
  var h = ((a * 374761393) ^ (b * 668265263)) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function buildTileMap(tiles) {
  var map = Object.create(null);
  for (var i = 0; i < tiles.length; i++) {
    var t = tiles[i];
    map[t.z * 48 + t.x] = t;
  }
  return map;
}

function makeBaseMem(period) {
  return {
    p: period,
    br: [],
    badBr: [],
    gaps: [],
    pd: [999, 999, 999, 999, 999, 999],
    st: [0, 0, 0, 0, 0, 0],
    dz: [0, 0, 0, 0, 0, 0],
    du: [0, 0, 0, 0, 0, 0]
  };
}

function hasInList(arr, v) {
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] === v) { return true; }
  }
  return false;
}

function removeFromList(arr, v) {
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] !== v) { out.push(arr[i]); }
  }
  return out;
}

function scanCrossings(obs, mem) {
  if (!mem.br) { mem.br = []; }
  if (!mem.badBr) { mem.badBr = []; }
  if (!mem.gaps) { mem.gaps = []; }
  var tmap = buildTileMap(obs.visibleTiles);
  for (var z = 1; z < 23; z++) {
    var plankCount = 0;
    var voidCount = 0;
    var voidX = -1;
    for (var x = 22; x <= 25; x++) {
      var t = tmap[z * 48 + x];
      if (!t) { continue; }
      if (t.kind === 'plank') { plankCount++; }
      else if (t.kind === 'void') { voidCount++; voidX = x; }
    }
    if (plankCount === 4) {
      if (!hasInList(mem.br, z) && mem.br.length < 10) { mem.br.push(z); }
      mem.badBr = removeFromList(mem.badBr, z);
      var ng = [];
      for (var gi = 0; gi < mem.gaps.length; gi++) {
        if (mem.gaps[gi][1] !== z) { ng.push(mem.gaps[gi]); }
      }
      mem.gaps = ng;
    } else if (plankCount === 3 && voidCount === 1) {
      mem.br = removeFromList(mem.br, z);
      if (!hasInList(mem.badBr, z) && mem.badBr.length < 12) { mem.badBr.push(z); }
      var hasG = false;
      for (var g2 = 0; g2 < mem.gaps.length; g2++) {
        if (mem.gaps[g2][0] === voidX && mem.gaps[g2][1] === z) { hasG = true; break; }
      }
      if (!hasG && mem.gaps.length < 8) { mem.gaps.push([voidX, z]); }
    } else if (voidCount >= 1) {
      mem.br = removeFromList(mem.br, z);
      if (!hasInList(mem.badBr, z) && mem.badBr.length < 18) { mem.badBr.push(z); }
    }
  }
  return tmap;
}

function chooseBridgeZ(sz, targetZ, mem, preferredZ) {
  var candidates = [];
  if (mem && mem.br && mem.br.length > 0) {
    candidates = mem.br;
  } else {
    var fallback = [4, 5, 8, 9, 11, 12, 15, 18, 19];
    for (var fi = 0; fi < fallback.length; fi++) {
      if (!mem || !mem.badBr || !hasInList(mem.badBr, fallback[fi])) {
        candidates.push(fallback[fi]);
      }
    }
    if (candidates.length === 0) { candidates = [4, 11, 19]; }
  }
  var bestZ = candidates[0];
  var bestCost = 1e9;
  for (var i = 0; i < candidates.length; i++) {
    var cz = candidates[i];
    var cost = Math.abs(sz - cz) * 1.1 + Math.abs(targetZ - cz) * 0.7;
    if (preferredZ !== undefined && preferredZ !== null) {
      cost += Math.abs(cz - preferredZ) * 0.55;
    }
    if (cost < bestCost) {
      bestCost = cost;
      bestZ = cz;
    }
  }
  return bestZ;
}

function routeTarget(sx, sz, tx, tz, side, mem, preferredZ, seatSlot, beat) {
  if (mem.du && beat < mem.du[seatSlot]) {
    var detourZ = mem.dz[seatSlot];
    if (Math.abs(sz - detourZ) <= 1) {
      mem.du[seatSlot] = 0;
    } else {
      return [sx, detourZ];
    }
  }
  if (sx >= 22 && sx <= 25) {
    if (tx >= 26) { return [27, sz]; }
    if (tx <= 21) { return [20, sz]; }
  }
  var goingEast = sx <= 21 && tx >= 26;
  var goingWest = sx >= 26 && tx <= 21;
  if (goingEast || goingWest) {
    var bz = chooseBridgeZ(sz, tz, mem, preferredZ);
    var entryX = goingEast ? 21 : 26;
    var exitX = goingEast ? 27 : 20;
    if (Math.abs(sz - bz) <= 1 && ((goingEast && sx >= 19) || (goingWest && sx <= 28))) {
      return [exitX, bz];
    }
    return [entryX, bz];
  }
  return [tx, tz];
}

function updateStall(seatSlot, sx, sz, goalX, goalZ, mem, beat) {
  var d = mdist(sx, sz, goalX, goalZ);
  if (d >= mem.pd[seatSlot] - 1 && d > 2) {
    mem.st[seatSlot]++;
  } else {
    mem.st[seatSlot] = 0;
  }
  mem.pd[seatSlot] = d;
  if (mem.st[seatSlot] >= 2) {
    mem.st[seatSlot] = 0;
    var stepDir = ((seatSlot + Math.floor(beat / 3)) % 2 === 0) ? -5 : 5;
    var nextZ = sz + stepDir;
    if (nextZ < 2) { nextZ = Math.min(21, sz + 6); }
    if (nextZ > 21) { nextZ = Math.max(2, sz - 6); }
    mem.dz[seatSlot] = nextZ;
    mem.du[seatSlot] = beat + 3;
  }
}

function findBlockingDirtDig(seat, tx, tz, tmap) {
  var sx = seat.self.x;
  var sz = seat.self.z;
  var wantX = tx > sx ? 1 : (tx < sx ? -1 : 0);
  var wantZ = tz > sz ? 1 : (tz < sz ? -1 : 0);
  var opts = seat.options;
  for (var i = 0; i < opts.length; i++) {
    var o = opts[i];
    if (o.op !== 'dig') { continue; }
    var t = tmap[o.z * 48 + o.x];
    if (!t || t.kind !== 'dirt') { continue; }
    if ((wantX !== 0 && o.x === sx + wantX && o.z === sz) || (wantZ !== 0 && o.z === sz + wantZ && o.x === sx)) {
      return o;
    }
  }
  return null;
}

function pickBestGo(seat, tx, tz, tileMap, enemyList, avoidDist, allowDig) {
  var sx = seat.self.x;
  var sz = seat.self.z;
  var opts = seat.options;
  var curD = mdist(sx, sz, tx, tz);
  var best = null;
  var bestScore = -1e9;
  var bestMinDist = 999;
  var onEnemyHalf = !ownHalf(seat.self.side, sx);

  for (var i = 0; i < opts.length; i++) {
    var o = opts[i];
    if (o.op !== 'go') { continue; }
    var d = mdist(o.x, o.z, tx, tz);
    if (d < bestMinDist) { bestMinDist = d; }
    var sc = (curD - d) * 16 - d * 0.5;
    sc += (Math.abs(o.x - sx) + Math.abs(o.z - sz)) * 0.12;
    if (tileMap) {
      var t = tileMap[o.z * 48 + o.x];
      if (t && t.kind === 'plank') { sc += 0.8; }
    }
    if (enemyList && avoidDist > 0 && onEnemyHalf) {
      for (var j = 0; j < enemyList.length; j++) {
        var en = enemyList[j];
        var ed = mdist(o.x, o.z, en.x, en.z);
        var dangerR = en.kit === 'interceptor' ? avoidDist + 1 : avoidDist;
        if (ed <= dangerR) {
          sc -= (dangerR + 1 - ed) * (en.kit === 'interceptor' ? 16 : 10);
        }
      }
    }
    if (sc > bestScore) {
      bestScore = sc;
      best = o;
    }
  }

  if (allowDig && curD >= 2 && bestMinDist >= curD - 1) {
    var digCmd = findBlockingDirtDig(seat, tx, tz, tileMap);
    if (digCmd) { return digCmd; }
  }

  if (best) { return best; }
  var dx = tx - sx;
  var dz = tz - sz;
  var wantDir = Math.abs(dx) >= Math.abs(dz) ? (dx >= 0 ? 'E' : 'W') : (dz >= 0 ? 'S' : 'N');
  for (var k = 0; k < opts.length; k++) {
    if (opts[k].op === 'look' && opts[k].dir === wantDir) { return opts[k]; }
  }
  return { op: 'wait' };
}

function findOp(opts, opName) {
  for (var i = 0; i < opts.length; i++) {
    if (opts[i].op === opName) { return opts[i]; }
  }
  return null;
}

function findTagTarget(seat, enemies, preferCarrier) {
  var opts = seat.options;
  var best = null;
  var bestScore = -1e9;
  for (var i = 0; i < opts.length; i++) {
    var o = opts[i];
    if (o.op !== 'tag') { continue; }
    var en = null;
    for (var j = 0; j < enemies.length; j++) {
      if (enemies[j].id === o.target) { en = enemies[j]; break; }
    }
    if (!en) { continue; }
    var d = mdist(seat.self.x, seat.self.z, en.x, en.z);
    var sc = -d * 3;
    if (preferCarrier && en.carrying !== null) { sc += 85; }
    if (en.slowed) { sc += 16; }
    if (d <= seat.self.kitSpec.tagRange) { sc += 55; }
    if (sc > bestScore) {
      bestScore = sc;
      best = o;
    }
  }
  return best;
}

function findBolaTarget(seat, enemies) {
  var opts = seat.options;
  var best = null;
  var bestScore = -1e9;
  for (var i = 0; i < opts.length; i++) {
    var o = opts[i];
    if (o.op !== 'bola') { continue; }
    var en = null;
    for (var j = 0; j < enemies.length; j++) {
      if (enemies[j].id === o.target) { en = enemies[j]; break; }
    }
    if (!en || en.slowed) { continue; }
    var d = mdist(seat.self.x, seat.self.z, en.x, en.z);
    if (d <= seat.self.kitSpec.tagRange) { continue; }
    var sc = -d * 2;
    if (en.carrying !== null) { sc += 75; }
    if (en.kit === 'runner') { sc += 14; }
    if (sc > bestScore) {
      bestScore = sc;
      best = o;
    }
  }
  return best;
}

// High-value relay throw: only throw if advancing >= 5 tiles (2x carry speed!),
// OR crossing the chasm, OR escaping imminent tag/bola threat / slowed!
function findBestThrow(seat, home, teammates, enemies) {
  var opts = seat.options;
  var sx = seat.self.x;
  var sz = seat.self.z;
  var curD = mdist(sx, sz, home[0], home[1]);
  // If we can literally step onto home this beat, walk it in!
  if (curD <= seat.self.effectiveSpeed) { return null; }

  var threatened = seat.self.slowedTicks > 0;
  if (!threatened) {
    for (var et = 0; et < enemies.length; et++) {
      if (mdist(sx, sz, enemies[et].x, enemies[et].z) <= 5) { threatened = true; break; }
    }
  }

  var best = null;
  var bestScore = -1e9;
  var bestMateId = -1;

  for (var i = 0; i < opts.length; i++) {
    var o = opts[i];
    if (o.op !== 'throw') { continue; }
    var dHome = mdist(o.x, o.z, home[0], home[1]);
    var adv = curD - dHome;
    var crossesChasm = (sx >= 24 && o.x <= 22) || (sx <= 23 && o.x >= 25);
    var minReq = (threatened || crossesChasm) ? 3 : 5;
    if (adv < minReq) { continue; }

    var minEnemyD = 99;
    for (var e = 0; e < enemies.length; e++) {
      var ed = mdist(o.x, o.z, enemies[e].x, enemies[e].z);
      if (ed < minEnemyD) { minEnemyD = ed; }
    }
    if (minEnemyD <= 2) { continue; }

    var mateBonus = -999;
    var chosenMate = -1;
    for (var m = 0; m < teammates.length; m++) {
      var mate = teammates[m];
      if (mate.id === seat.id || mate.carrying !== null) { continue; }
      var md = mdist(o.x, o.z, mate.x, mate.z);
      var catchReach = mate.kit === 'runner' ? 3 : 2;
      if (md <= catchReach || (md === 4 && mate.kit === 'runner' && minEnemyD >= 5)) {
        var b = 70 - md * 12 + (mate.kit === 'runner' ? 18 : 6);
        if (md === 0) { b += 22; }
        if (md <= catchReach) { b += 16; }
        if (b > mateBonus) {
          mateBonus = b;
          chosenMate = mate.id;
        }
      }
    }
    if (chosenMate === -1) { continue; }

    var sc = adv * 9 + mateBonus + (crossesChasm ? 36 : 0) + Math.min(minEnemyD, 8) * 2.0 + (threatened ? 24 : 0);
    if (sc > bestScore) {
      bestScore = sc;
      best = o;
      bestMateId = chosenMate;
    }
  }
  return best ? { cmd: best, mateId: bestMateId } : null;
}

function findBestPass(seat, home, teammates) {
  var opts = seat.options;
  var sx = seat.self.x;
  var sz = seat.self.z;
  var curD = mdist(sx, sz, home[0], home[1]);
  if (curD <= seat.self.effectiveSpeed) { return null; }
  var best = null;
  var bestScore = -1e9;
  for (var i = 0; i < opts.length; i++) {
    var o = opts[i];
    if (o.op !== 'pass') { continue; }
    var mate = null;
    for (var m = 0; m < teammates.length; m++) {
      if (teammates[m].id === o.target) { mate = teammates[m]; break; }
    }
    if (!mate) { continue; }
    var mateD = mdist(mate.x, mate.z, home[0], home[1]);
    var sc = (curD - mateD) * 14 + (mate.kit === 'runner' && seat.self.kit !== 'runner' ? 16 : 2) + (seat.self.slowedTicks > 0 ? 40 : 0);
    if (sc >= 12 && sc > bestScore) {
      bestScore = sc;
      best = o;
    }
  }
  return best;
}
`;

// ---------------------------------------------------------------------------
// Rung 1: random_walk — Deterministic hash wandering (floor anchor)
// ---------------------------------------------------------------------------
const RANDOM_WALK_CODE = `
function detHash(a, b) {
  var h = ((a * 374761393) ^ (b * 668265263)) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function decideTeam(obs, mem) {
  var out = [];
  for (var i = 0; i < obs.seats.length; i++) {
    var seat = obs.seats[i];
    var opts = seat.options;
    if (!opts || opts.length === 0) {
      out.push({ command: { op: 'wait' } });
      continue;
    }
    var h = detHash(obs.beat * 17 + seat.id * 31 + obs.team * 7, opts.length * 13 + seat.self.x * 5 + seat.self.z);
    var moveOpts = [];
    for (var j = 0; j < opts.length; j++) {
      if (opts[j].op === 'go' || opts[j].op === 'look') {
        moveOpts.push(opts[j]);
      }
    }
    var pool = (moveOpts.length > 0 && (h % 5) !== 0) ? moveOpts : opts;
    var pick = pool[h % pool.length];
    out.push({ command: pick });
  }
  return { seats: out };
}
`;

// ---------------------------------------------------------------------------
// Rung 2: rush_runners — [runner x5, interceptor]
// Greedy solo straight-line sprints to enemy flag and home; never passes/throws,
// never uses gadgets, never evades defenders; single interceptor roams midfield.
// ---------------------------------------------------------------------------
const RUSH_RUNNERS_CODE = `${COMMON_HELPERS}
function decideTeam(obs, rawMem) {
  var mem = (rawMem && typeof rawMem === 'object' && rawMem.p === obs.period) ? rawMem : makeBaseMem(obs.period);
  var tmap = scanCrossings(obs, mem);
  var enemies = [];
  for (var p = 0; p < obs.visiblePlayers.length; p++) {
    if (obs.visiblePlayers[p].team !== obs.team) { enemies.push(obs.visiblePlayers[p]); }
  }
  var enemyFlag = null;
  for (var f = 0; f < obs.visibleFlags.length; f++) {
    if (obs.visibleFlags[f].team !== obs.team) { enemyFlag = obs.visibleFlags[f]; }
  }

  var out = [];
  for (var i = 0; i < obs.seats.length; i++) {
    var seat = obs.seats[i];
    if (seat.self.wait > 0) {
      out.push({ command: { op: 'wait' } });
      continue;
    }
    var sx = seat.self.x;
    var sz = seat.self.z;
    var cmd = null;

    // Seat 5: single greedy midfielder (tags visible enemies, no bola, no flag-return priority)
    if (i === 5) {
      cmd = findTagTarget(seat, enemies, false);
      if (!cmd) {
        var gx = obs.side === 0 ? 19 : 28;
        var gz = (obs.beat % 20 < 10) ? 5 : 18;
        updateStall(i, sx, sz, gx, gz, mem, obs.beat);
        var rtD = routeTarget(sx, sz, gx, gz, obs.side, mem, gz, i, obs.beat);
        cmd = pickBestGo(seat, rtD[0], rtD[1], tmap, null, 0, false);
      }
      out.push({ command: cmd });
      continue;
    }

    if (seat.self.carrying !== null) {
      updateStall(i, sx, sz, obs.home[0], obs.home[1], mem, obs.beat);
      var ret = routeTarget(sx, sz, obs.home[0], obs.home[1], obs.side, mem, sz, i, obs.beat);
      cmd = pickBestGo(seat, ret[0], ret[1], tmap, null, 0, true);
      out.push({ command: cmd });
      continue;
    }

    var fx = enemyFlag && enemyFlag.carrier === null ? enemyFlag.x : obs.enemyHome[0];
    var fz = enemyFlag && enemyFlag.carrier === null ? enemyFlag.z : obs.enemyHome[1];
    updateStall(i, sx, sz, fx, fz, mem, obs.beat);
    var lanePref = (i % 2 === 0) ? 5 : 18;
    var att = routeTarget(sx, sz, fx, fz, obs.side, mem, lanePref, i, obs.beat);
    cmd = pickBestGo(seat, att[0], att[1], tmap, null, 0, true);
    out.push({ command: cmd });
  }
  return { seats: out, memory: mem };
}
`;

// ---------------------------------------------------------------------------
// Rung 3: fortress_turtle — [engineer x3, interceptor x3]
// Classic defensive turtle: plants beacons, drops smoke/bola, demos enemy
// bridges, guards home pedestal with 3 Interceptors (2-tile lunge tags),
// sends only 1 engineer counter-raider (seat 0). Shuts down rush_runners,
// but slow single-raider offense gets out-maneuvered by higher tiers.
// ---------------------------------------------------------------------------
const FORTRESS_TURTLE_CODE = `${COMMON_HELPERS}
function decideTeam(obs, rawMem) {
  var mem = (rawMem && typeof rawMem === 'object' && rawMem.p === obs.period) ? rawMem : makeBaseMem(obs.period);
  var tmap = scanCrossings(obs, mem);
  var enemies = [];
  var enemyCarrier = null;
  for (var p = 0; p < obs.visiblePlayers.length; p++) {
    var pl = obs.visiblePlayers[p];
    if (pl.team !== obs.team) {
      enemies.push(pl);
      if (pl.carrying !== null) { enemyCarrier = pl; }
    }
  }
  var ownFlag = null;
  var enemyFlag = null;
  for (var f = 0; f < obs.visibleFlags.length; f++) {
    if (obs.visibleFlags[f].team === obs.team) { ownFlag = obs.visibleFlags[f]; }
    else { enemyFlag = obs.visibleFlags[f]; }
  }
  var ownBeacons = [];
  for (var b = 0; b < obs.visibleBeacons.length; b++) {
    if (obs.visibleBeacons[b].team === obs.team) { ownBeacons.push(obs.visibleBeacons[b]); }
  }

  var dirSign = obs.side === 0 ? 1 : -1;
  var homeX = obs.home[0];
  var homeZ = obs.home[1];
  var ownFlagLoose = ownFlag && ownFlag.carrier === null && (ownFlag.x !== ownFlag.home[0] || ownFlag.z !== ownFlag.home[1]);
  var enemyOnOwn = [];
  for (var ei = 0; ei < enemies.length; ei++) {
    if (ownHalf(obs.side, enemies[ei].x)) { enemyOnOwn.push(enemies[ei]); }
  }

  var out = [];
  for (var i = 0; i < obs.seats.length; i++) {
    var seat = obs.seats[i];
    if (seat.self.wait > 0) {
      out.push({ command: { op: 'wait' } });
      continue;
    }
    var sx = seat.self.x;
    var sz = seat.self.z;
    var cmd = null;
    var kit = seat.self.kit;

    if (seat.self.carrying !== null) {
      if (seat.self.smokes > 0) {
        for (var smi = 0; smi < enemies.length; smi++) {
          if (mdist(sx, sz, enemies[smi].x, enemies[smi].z) <= 6) {
            for (var oi = 0; oi < seat.options.length; oi++) {
              if (seat.options[oi].op === 'smoke' && mdist(seat.options[oi].x, seat.options[oi].z, sx, sz) <= 1) {
                cmd = seat.options[oi];
                break;
              }
            }
            if (cmd) { break; }
          }
        }
      }
      if (!cmd) {
        updateStall(i, sx, sz, homeX, homeZ, mem, obs.beat);
        var rt = routeTarget(sx, sz, homeX, homeZ, obs.side, mem, sz, i, obs.beat);
        cmd = pickBestGo(seat, rt[0], rt[1], tmap, enemies, 2, true);
      }
      out.push({ command: cmd });
      continue;
    }

    // Interceptors (seats 3, 4, 5): Perimeter patrol around midfield/home (leaves minor flank gaps for smart teams!)
    if (kit === 'interceptor') {
      cmd = findBolaTarget(seat, enemies);
      if (!cmd) { cmd = findTagTarget(seat, enemies, true); }
      if (!cmd && ownFlagLoose) {
        updateStall(i, sx, sz, ownFlag.x, ownFlag.z, mem, obs.beat);
        var rf = routeTarget(sx, sz, ownFlag.x, ownFlag.z, obs.side, mem, ownFlag.z, i, obs.beat);
        cmd = pickBestGo(seat, rf[0], rf[1], tmap, null, 0, true);
      }
      if (!cmd) {
        // Patrol mid-depth defensive band (x = home + 11..14) so greedy rushers walk right into them,
        // while smoke/relay/flank teams can slip behind them!
        var posts = [
          [homeX + dirSign * 12, 6],
          [homeX + dirSign * 10, 12],
          [homeX + dirSign * 12, 18]
        ];
        var post = posts[(i - 3 + 3) % 3];
        if (enemyCarrier && ownHalf(obs.side, enemyCarrier.x)) {
          post = [enemyCarrier.x, enemyCarrier.z];
        } else if (enemyOnOwn.length > 0) {
          var pickE = enemyOnOwn[(i - 3) % enemyOnOwn.length];
          post = [pickE.x, pickE.z];
        }
        updateStall(i, sx, sz, post[0], post[1], mem, obs.beat);
        var dp = routeTarget(sx, sz, post[0], post[1], obs.side, mem, post[1], i, obs.beat);
        cmd = pickBestGo(seat, dp[0], dp[1], tmap, null, 0, true);
      }
      out.push({ command: cmd });
      continue;
    }

    // Engineers (seats 0, 1, 2): Beacons, demo flank bridge (seat 1 & 2), smoke, seat 0 counter-raids
    var engTag = findTagTarget(seat, enemies, true);
    if (engTag) {
      out.push({ command: engTag });
      continue;
    }
    if (seat.self.beacons > 0 && Math.abs(sx - homeX) >= 9) {
      var nearB = false;
      for (var bi = 0; bi < ownBeacons.length; bi++) {
        if (mdist(sx, sz, ownBeacons[bi].x, ownBeacons[bi].z) <= 8) { nearB = true; break; }
      }
      if (!nearB) {
        var bOpt = findOp(seat.options, 'beacon');
        if (bOpt) { cmd = bOpt; }
      }
    }
    if (!cmd && (i === 1 || i === 2)) {
      for (var di = 0; di < seat.options.length; di++) {
        var dOpt = seat.options[di];
        if (dOpt.op === 'demo' && dOpt.x >= 22 && dOpt.x <= 25 && dOpt.z !== 11 && dOpt.z !== 12) {
          cmd = dOpt;
          break;
        }
      }
    }
    if (!cmd && seat.self.smokes > 0 && enemies.length > 0) {
      for (var si = 0; si < seat.options.length; si++) {
        var sOpt = seat.options[si];
        if (sOpt.op === 'smoke' && mdist(sOpt.x, sOpt.z, enemies[0].x, enemies[0].z) <= 2) {
          cmd = sOpt;
          break;
        }
      }
    }
    if (!cmd) {
      if (i === 0) {
        var efX = enemyFlag && enemyFlag.carrier === null ? enemyFlag.x : obs.enemyHome[0];
        var efZ = enemyFlag && enemyFlag.carrier === null ? enemyFlag.z : obs.enemyHome[1];
        updateStall(i, sx, sz, efX, efZ, mem, obs.beat);
        var rt0 = routeTarget(sx, sz, efX, efZ, obs.side, mem, 11, i, obs.beat);
        cmd = pickBestGo(seat, rt0[0], rt0[1], tmap, enemies, 2, true);
      } else {
        var tgtX = obs.side === 0 ? 21 : 26;
        var tgtZ = i === 1 ? 5 : 18;
        if (mem.br.length > 0) {
          tgtZ = i === 1 ? mem.br[0] : mem.br[mem.br.length - 1];
        }
        updateStall(i, sx, sz, tgtX, tgtZ, mem, obs.beat);
        var rtB = routeTarget(sx, sz, tgtX, tgtZ, obs.side, mem, tgtZ, i, obs.beat);
        cmd = pickBestGo(seat, rtB[0], rtB[1], tmap, null, 0, true);
      }
    }
    out.push({ command: cmd });
  }
  return { seats: out, memory: mem };
}
`;

// ---------------------------------------------------------------------------
// Rung 4: engineer_bridge — [runner, runner, engineer, engineer, engineer, interceptor]
// Repairs 1-plank shortcut gaps, plants vision beacons on midfield ridges,
// drops smoke on contested flag pickups/escapes, demos bridges behind carriers.
// Strong offense (2 runners + 2 escort engineers), single-Interceptor defense.
// ---------------------------------------------------------------------------
const ENGINEER_BRIDGE_CODE = `${COMMON_HELPERS}
function decideTeam(obs, rawMem) {
  var mem = (rawMem && typeof rawMem === 'object' && rawMem.p === obs.period) ? rawMem : makeBaseMem(obs.period);
  var tmap = scanCrossings(obs, mem);
  var enemies = [];
  var friendlyCarrier = null;
  for (var p = 0; p < obs.visiblePlayers.length; p++) {
    var pl = obs.visiblePlayers[p];
    if (pl.team !== obs.team) { enemies.push(pl); }
    else if (pl.carrying !== null) { friendlyCarrier = pl; }
  }
  var ownFlag = null;
  var enemyFlag = null;
  for (var f = 0; f < obs.visibleFlags.length; f++) {
    if (obs.visibleFlags[f].team === obs.team) { ownFlag = obs.visibleFlags[f]; }
    else { enemyFlag = obs.visibleFlags[f]; }
  }
  var ownBeacons = [];
  for (var b = 0; b < obs.visibleBeacons.length; b++) {
    if (obs.visibleBeacons[b].team === obs.team) { ownBeacons.push(obs.visibleBeacons[b]); }
  }

  var dirSign = obs.side === 0 ? 1 : -1;
  var homeX = obs.home[0];
  var homeZ = obs.home[1];
  var ownFlagLoose = ownFlag && ownFlag.carrier === null && (ownFlag.x !== ownFlag.home[0] || ownFlag.z !== ownFlag.home[1]);
  var defaultGapX = obs.side === 0 ? 24 : 23;
  var defaultGapZ1 = obs.side === 0 ? 11 : 12;
  var defaultGapZ2 = obs.side === 0 ? 7 : 16;

  var out = [];
  for (var i = 0; i < obs.seats.length; i++) {
    var seat = obs.seats[i];
    if (seat.self.wait > 0) {
      out.push({ command: { op: 'wait' } });
      continue;
    }
    var sx = seat.self.x;
    var sz = seat.self.z;
    var cmd = null;
    var kit = seat.self.kit;

    if (seat.self.carrying !== null) {
      if (seat.self.smokes > 0) {
        for (var ce = 0; ce < enemies.length; ce++) {
          if (mdist(sx, sz, enemies[ce].x, enemies[ce].z) <= 6) {
            for (var oi = 0; oi < seat.options.length; oi++) {
              if (seat.options[oi].op === 'smoke' && mdist(seat.options[oi].x, seat.options[oi].z, sx, sz) <= 1) {
                cmd = seat.options[oi];
                break;
              }
            }
            if (cmd) { break; }
          }
        }
      }
      if (!cmd) {
        updateStall(i, sx, sz, homeX, homeZ, mem, obs.beat);
        var rt = routeTarget(sx, sz, homeX, homeZ, obs.side, mem, defaultGapZ1, i, obs.beat);
        cmd = pickBestGo(seat, rt[0], rt[1], tmap, enemies, 3, true);
      }
      out.push({ command: cmd });
      continue;
    }

    // Single Interceptor (seat 5): Bola + lunge tag + own flag return
    if (kit === 'interceptor') {
      cmd = findBolaTarget(seat, enemies);
      if (!cmd) { cmd = findTagTarget(seat, enemies, true); }
      if (!cmd && ownFlagLoose) {
        updateStall(i, sx, sz, ownFlag.x, ownFlag.z, mem, obs.beat);
        var rf = routeTarget(sx, sz, ownFlag.x, ownFlag.z, obs.side, mem, ownFlag.z, i, obs.beat);
        cmd = pickBestGo(seat, rf[0], rf[1], tmap, null, 0, true);
      }
      if (!cmd) {
        var defX = homeX + dirSign * 9;
        var defZ = homeZ;
        for (var ei = 0; ei < enemies.length; ei++) {
          if (ownHalf(obs.side, enemies[ei].x)) {
            defX = enemies[ei].x;
            defZ = enemies[ei].z;
            if (enemies[ei].carrying !== null) { break; }
          }
        }
        updateStall(i, sx, sz, defX, defZ, mem, obs.beat);
        var rd = routeTarget(sx, sz, defX, defZ, obs.side, mem, defZ, i, obs.beat);
        cmd = pickBestGo(seat, rd[0], rd[1], tmap, null, 0, true);
      }
      out.push({ command: cmd });
      continue;
    }

    // Engineers (seats 2, 3, 4): Repair 1-plank shortcuts, beacons, smoke pickups, demo behind carrier
    if (kit === 'engineer') {
      var eTag = findTagTarget(seat, enemies, true);
      if (eTag && mdist(sx, sz, homeX, homeZ) <= 18) {
        out.push({ command: eTag });
        continue;
      }

      if (seat.self.planks > 0) {
        for (var pi = 0; pi < seat.options.length; pi++) {
          var pOpt = seat.options[pi];
          if (pOpt.op === 'place' && pOpt.x >= 22 && pOpt.x <= 25) {
            var leftT = tmap[pOpt.z * 48 + (pOpt.x - 1)];
            var rightT = tmap[pOpt.z * 48 + (pOpt.x + 1)];
            if ((leftT && leftT.kind !== 'void') || (rightT && rightT.kind !== 'void')) {
              cmd = pOpt;
              break;
            }
          }
        }
      }

      if (!cmd) {
        for (var di = 0; di < seat.options.length; di++) {
          var dOpt = seat.options[di];
          if (dOpt.op === 'demo' && dOpt.x >= 22 && dOpt.x <= 25) {
            var shouldDemo = false;
            for (var ej = 0; ej < enemies.length; ej++) {
              if (enemies[ej].x === dOpt.x && enemies[ej].z === dOpt.z) { shouldDemo = true; break; }
              if (friendlyCarrier && ownHalf(obs.side, friendlyCarrier.x) && mdist(enemies[ej].x, enemies[ej].z, dOpt.x, dOpt.z) <= 6) {
                shouldDemo = true;
                break;
              }
            }
            if (shouldDemo) { cmd = dOpt; break; }
          }
        }
      }

      if (!cmd && seat.self.beacons > 0 && Math.abs(sx - 23) <= 9) {
        var nearB = false;
        for (var bi = 0; bi < ownBeacons.length; bi++) {
          if (mdist(sx, sz, ownBeacons[bi].x, ownBeacons[bi].z) <= 7) { nearB = true; break; }
        }
        if (!nearB) {
          var bestB = null;
          var bestBH = -1;
          for (var bo = 0; bo < seat.options.length; bo++) {
            var opt = seat.options[bo];
            if (opt.op === 'beacon') {
              var bt = tmap[opt.z * 48 + opt.x];
              var bh = bt ? bt.height : 0;
              if (bh > bestBH) { bestBH = bh; bestB = opt; }
            }
          }
          if (bestB) { cmd = bestB; }
        }
      }

      if (!cmd && seat.self.smokes > 0) {
        var smokeTarget = null;
        if (friendlyCarrier && mdist(sx, sz, friendlyCarrier.x, friendlyCarrier.z) <= 5) {
          for (var e2 = 0; e2 < enemies.length; e2++) {
            if (mdist(friendlyCarrier.x, friendlyCarrier.z, enemies[e2].x, enemies[e2].z) <= 7) {
              smokeTarget = [friendlyCarrier.x, friendlyCarrier.z];
              break;
            }
          }
        }
        if (!smokeTarget && mdist(sx, sz, obs.enemyHome[0], obs.enemyHome[1]) <= 6 && enemies.length > 0) {
          smokeTarget = [obs.enemyHome[0], obs.enemyHome[1]];
        }
        if (smokeTarget) {
          var bestSm = null;
          var bestSmD = 99;
          for (var so = 0; so < seat.options.length; so++) {
            if (seat.options[so].op === 'smoke') {
              var sd = mdist(seat.options[so].x, seat.options[so].z, smokeTarget[0], smokeTarget[1]);
              if (sd < bestSmD) { bestSmD = sd; bestSm = seat.options[so]; }
            }
          }
          if (bestSm && bestSmD <= 2) { cmd = bestSm; }
        }
      }

      if (!cmd) {
        if (i === 2 && seat.self.planks > 0 && obs.beat < 20) {
          var g1 = mem.gaps.length > 0 ? mem.gaps[0] : [defaultGapX, defaultGapZ1];
          var ax1 = g1[0] - dirSign;
          updateStall(i, sx, sz, ax1, g1[1], mem, obs.beat);
          var r1 = routeTarget(sx, sz, ax1, g1[1], obs.side, mem, g1[1], i, obs.beat);
          cmd = pickBestGo(seat, r1[0], r1[1], tmap, null, 0, true);
        } else if (i === 3 && seat.self.planks > 0 && obs.beat < 16) {
          var g2 = mem.gaps.length > 1 ? mem.gaps[1] : [defaultGapX, defaultGapZ2];
          var ax2 = g2[0] - dirSign;
          updateStall(i, sx, sz, ax2, g2[1], mem, obs.beat);
          var r2 = routeTarget(sx, sz, ax2, g2[1], obs.side, mem, g2[1], i, obs.beat);
          cmd = pickBestGo(seat, r2[0], r2[1], tmap, null, 0, true);
        } else {
          var efX = enemyFlag && enemyFlag.carrier === null ? enemyFlag.x : obs.enemyHome[0];
          var efZ = enemyFlag && enemyFlag.carrier === null ? enemyFlag.z : obs.enemyHome[1];
          updateStall(i, sx, sz, efX, efZ, mem, obs.beat);
          var rt4 = routeTarget(sx, sz, efX, efZ, obs.side, mem, i === 4 ? 11 : 5, i, obs.beat);
          cmd = pickBestGo(seat, rt4[0], rt4[1], tmap, enemies, 2, true);
        }
      }
      out.push({ command: cmd });
      continue;
    }

    // Runners (seats 0, 1): Fast flag raiders
    var rfx = enemyFlag && enemyFlag.carrier === null ? enemyFlag.x : obs.enemyHome[0];
    var rfz = enemyFlag && enemyFlag.carrier === null ? enemyFlag.z : obs.enemyHome[1];
    updateStall(i, sx, sz, rfx, rfz, mem, obs.beat);
    var prefLane = i === 0 ? defaultGapZ1 : (obs.side === 0 ? 5 : 18);
    var rTgt = routeTarget(sx, sz, rfx, rfz, obs.side, mem, prefLane, i, obs.beat);
    cmd = pickBestGo(seat, rTgt[0], rTgt[1], tmap, enemies, 3, true);
    out.push({ command: cmd });
  }
  return { seats: out, memory: mem };
}
`;

// ---------------------------------------------------------------------------
// Rung 5: relay_pass — [runner, runner, runner, engineer, interceptor, interceptor]
// 3-runner pincer raid + 6-7 tile lead throw / pass extraction chain +
// 2 Interceptors shutting down solo carries!
// ---------------------------------------------------------------------------
const RELAY_PASS_CODE = `${COMMON_HELPERS}
function decideTeam(obs, rawMem) {
  var mem = (rawMem && typeof rawMem === 'object' && rawMem.p === obs.period) ? rawMem : makeBaseMem(obs.period);
  var tmap = scanCrossings(obs, mem);
  var enemies = [];
  var teammates = [];
  var friendlyCarrier = null;
  var enemyCarrier = null;
  for (var p = 0; p < obs.visiblePlayers.length; p++) {
    var pl = obs.visiblePlayers[p];
    if (pl.team !== obs.team) {
      enemies.push(pl);
      if (pl.carrying !== null) { enemyCarrier = pl; }
    } else {
      teammates.push(pl);
      if (pl.carrying !== null) { friendlyCarrier = pl; }
    }
  }
  var ownFlag = null;
  var enemyFlag = null;
  for (var f = 0; f < obs.visibleFlags.length; f++) {
    if (obs.visibleFlags[f].team === obs.team) { ownFlag = obs.visibleFlags[f]; }
    else { enemyFlag = obs.visibleFlags[f]; }
  }
  var ownBeacons = [];
  for (var b = 0; b < obs.visibleBeacons.length; b++) {
    if (obs.visibleBeacons[b].team === obs.team) { ownBeacons.push(obs.visibleBeacons[b]); }
  }

  var dirSign = obs.side === 0 ? 1 : -1;
  var homeX = obs.home[0];
  var homeZ = obs.home[1];
  var ownFlagLoose = ownFlag && ownFlag.carrier === null && (ownFlag.x !== ownFlag.home[0] || ownFlag.z !== ownFlag.home[1]);
  var enemyFlagLoose = enemyFlag && enemyFlag.carrier === null && (enemyFlag.airborne || enemyFlag.x !== enemyFlag.home[0] || enemyFlag.z !== enemyFlag.home[1]);

  var out = new Array(obs.seats.length);
  var catchAssign = null;
  var passReceiverId = -1;

  // PASS 1: Carrier acts first — high-value 5-7 tile lead throws or adjacent handoffs!
  for (var ci = 0; ci < obs.seats.length; ci++) {
    var cSeat = obs.seats[ci];
    if (cSeat.self.wait > 0 || cSeat.self.carrying === null) { continue; }
    var csx = cSeat.self.x;
    var csz = cSeat.self.z;
    var cCmd = null;
    var cMsg = '';

    var th = findBestThrow(cSeat, obs.home, teammates, enemies);
    if (th) {
      cCmd = th.cmd;
      cMsg = 'T:' + th.cmd.x + ',' + th.cmd.z;
      catchAssign = [th.cmd.x, th.cmd.z, th.mateId];
    }
    if (!cCmd) {
      var ps = findBestPass(cSeat, obs.home, teammates);
      if (ps) {
        cCmd = ps;
        passReceiverId = ps.target;
        cMsg = 'P:' + ps.target;
      }
    }
    if (!cCmd) {
      updateStall(ci, csx, csz, homeX, homeZ, mem, obs.beat);
      var rt = routeTarget(csx, csz, homeX, homeZ, obs.side, mem, csz, ci, obs.beat);
      cCmd = pickBestGo(cSeat, rt[0], rt[1], tmap, enemies, 3, true);
      cMsg = 'C:' + csx + ',' + csz;
    }
    out[ci] = cMsg ? { command: cCmd, message: cMsg } : { command: cCmd };
  }

  // PASS 2: All remaining seats
  for (var i = 0; i < obs.seats.length; i++) {
    if (out[i]) { continue; }
    var seat = obs.seats[i];
    if (seat.self.wait > 0) {
      out[i] = { command: { op: 'wait' } };
      continue;
    }
    var sx = seat.self.x;
    var sz = seat.self.z;
    var cmd = null;
    var kit = seat.self.kit;

    if (catchAssign && catchAssign[2] === seat.id) {
      if (sx === catchAssign[0] && sz === catchAssign[1]) {
        cmd = { op: 'wait' };
      } else {
        cmd = pickBestGo(seat, catchAssign[0], catchAssign[1], tmap, null, 0, false);
      }
      out[i] = { command: cmd };
      continue;
    }

    if (passReceiverId === seat.id) {
      var rpHome = routeTarget(sx, sz, homeX, homeZ, obs.side, mem, sz, i, obs.beat);
      cmd = pickBestGo(seat, rpHome[0], rpHome[1], tmap, enemies, 3, true);
      out[i] = { command: cmd };
      continue;
    }

    // Interceptors (seats 4, 5): Dual-layer defense (bola + lunge tag + own flag return)
    if (kit === 'interceptor') {
      cmd = findBolaTarget(seat, enemies);
      if (!cmd) { cmd = findTagTarget(seat, enemies, true); }
      if (!cmd && ownFlagLoose) {
        updateStall(i, sx, sz, ownFlag.x, ownFlag.z, mem, obs.beat);
        var rf = routeTarget(sx, sz, ownFlag.x, ownFlag.z, obs.side, mem, ownFlag.z, i, obs.beat);
        cmd = pickBestGo(seat, rf[0], rf[1], tmap, null, 0, true);
      }
      if (!cmd) {
        var intr = null;
        if (enemyCarrier && ownHalf(obs.side, enemyCarrier.x)) { intr = enemyCarrier; }
        if (!intr) {
          var intrD = 99;
          for (var ei = 0; ei < enemies.length; ei++) {
            if (ownHalf(obs.side, enemies[ei].x)) {
              var d2 = mdist(sx, sz, enemies[ei].x, enemies[ei].z) - (enemies[ei].carrying !== null ? 20 : 0);
              if (d2 < intrD) { intrD = d2; intr = enemies[ei]; }
            }
          }
        }
        var dxT = intr ? intr.x : (homeX + dirSign * (i === 4 ? 11 : 4));
        var dzT = intr ? intr.z : (i === 4 ? (obs.beat % 16 < 8 ? 6 : 17) : homeZ);
        updateStall(i, sx, sz, dxT, dzT, mem, obs.beat);
        var rd = routeTarget(sx, sz, dxT, dzT, obs.side, mem, dzT, i, obs.beat);
        cmd = pickBestGo(seat, rd[0], rd[1], tmap, null, 0, true);
      }
      out[i] = { command: cmd };
      continue;
    }

    // Engineer (seat 3): Repairs express bridge, plants beacon, pushes with raiders to smoke grabs & relay!
    if (kit === 'engineer') {
      if (seat.self.planks > 0) {
        for (var pi = 0; pi < seat.options.length; pi++) {
          var pOpt = seat.options[pi];
          if (pOpt.op === 'place' && pOpt.x >= 22 && pOpt.x <= 25) { cmd = pOpt; break; }
        }
      }
      if (!cmd && seat.self.beacons > 0 && Math.abs(sx - 23) <= 10) {
        var nearB = false;
        for (var bi = 0; bi < ownBeacons.length; bi++) {
          if (mdist(sx, sz, ownBeacons[bi].x, ownBeacons[bi].z) <= 7) { nearB = true; break; }
        }
        if (!nearB) {
          var bOpt = findOp(seat.options, 'beacon');
          if (bOpt) { cmd = bOpt; }
        }
      }
      if (!cmd && seat.self.smokes > 0) {
        var smTarget = null;
        if (friendlyCarrier && mdist(sx, sz, friendlyCarrier.x, friendlyCarrier.z) <= 5) {
          smTarget = [friendlyCarrier.x, friendlyCarrier.z];
        } else if (mdist(sx, sz, obs.enemyHome[0], obs.enemyHome[1]) <= 6 && enemies.length > 0) {
          smTarget = [obs.enemyHome[0], obs.enemyHome[1]];
        }
        if (smTarget) {
          for (var so = 0; so < seat.options.length; so++) {
            if (seat.options[so].op === 'smoke' && mdist(seat.options[so].x, seat.options[so].z, smTarget[0], smTarget[1]) <= 2) {
              cmd = seat.options[so];
              break;
            }
          }
        }
      }
      if (!cmd) {
        var ex3 = obs.enemyHome[0];
        var ez3 = obs.enemyHome[1];
        if (mem.gaps.length > 0 && seat.self.planks > 0 && obs.beat < 16) {
          ex3 = mem.gaps[0][0] - dirSign;
          ez3 = mem.gaps[0][1];
        } else if (friendlyCarrier) {
          ex3 = Math.max(4, Math.min(43, friendlyCarrier.x - dirSign * 6));
          if (ex3 >= 22 && ex3 <= 25) { ex3 = obs.side === 0 ? 21 : 26; }
          ez3 = friendlyCarrier.z;
        }
        updateStall(i, sx, sz, ex3, ez3, mem, obs.beat);
        var r3 = routeTarget(sx, sz, ex3, ez3, obs.side, mem, 11, i, obs.beat);
        cmd = pickBestGo(seat, r3[0], r3[1], tmap, enemies, 2, true);
      }
      out[i] = { command: cmd };
      continue;
    }

    // Runners (seats 0, 1, 2): ALL 3 raid in 3-lane pincer; the instant ANYONE grabs the flag,
    // the other 2 runners immediately snap 6 and 12 tiles ahead toward home to catch 7-tile throws!
    if (enemyFlagLoose && mdist(sx, sz, enemyFlag.x, enemyFlag.z) <= 18) {
      updateStall(i, sx, sz, enemyFlag.x, enemyFlag.z, mem, obs.beat);
      var lf = routeTarget(sx, sz, enemyFlag.x, enemyFlag.z, obs.side, mem, enemyFlag.z, i, obs.beat);
      cmd = pickBestGo(seat, lf[0], lf[1], tmap, null, 0, true);
      out[i] = { command: cmd };
      continue;
    }

    if (friendlyCarrier) {
      var stepAhead = (i === 2) ? 6 : (i === 1 ? 11 : 7);
      var rx = Math.max(4, Math.min(43, friendlyCarrier.x - dirSign * stepAhead));
      if (rx >= 22 && rx <= 25) { rx = obs.side === 0 ? 21 : 26; }
      var rz = Math.max(2, Math.min(21, friendlyCarrier.z));
      updateStall(i, sx, sz, rx, rz, mem, obs.beat);
      var rPos = routeTarget(sx, sz, rx, rz, obs.side, mem, rz, i, obs.beat);
      cmd = pickBestGo(seat, rPos[0], rPos[1], tmap, enemies, 2, true);
      out[i] = { command: cmd, message: 'R:' + sx + ',' + sz };
      continue;
    }

    var efx = enemyFlag && enemyFlag.carrier === null ? enemyFlag.x : obs.enemyHome[0];
    var efz = enemyFlag && enemyFlag.carrier === null ? enemyFlag.z : obs.enemyHome[1];
    updateStall(i, sx, sz, efx, efz, mem, obs.beat);
    var lane = i === 0 ? 4 : (i === 1 ? 19 : 11);
    var at = routeTarget(sx, sz, efx, efz, obs.side, mem, lane, i, obs.beat);
    cmd = pickBestGo(seat, at[0], at[1], tmap, enemies, 3, true);
    out[i] = { command: cmd };
  }

  return { seats: out, memory: mem };
}
`;

// ---------------------------------------------------------------------------
// Rung 6: adaptive_tactician — [runner, runner, engineer, engineer, interceptor, interceptor]
// Full-kit synergy: scouts with beacons, chooses weakest defender lane via
// live defender heat, deploys pedestal & carrier smoke screens, chains 6-7 tile
// relay throws & handoffs, repairs express bridges AND demos crossings under
// enemies/behind carriers, dual-Interceptor bola + lunge lockdown defense,
// clean halftime side-swap adaptation.
// ---------------------------------------------------------------------------
const ADAPTIVE_TACTICIAN_CODE = `${COMMON_HELPERS}
function laneIdx(z) {
  return z < 8 ? 0 : (z <= 15 ? 1 : 2);
}

function laneCenterZ(idx) {
  return idx === 0 ? 4 : (idx === 1 ? 11 : 19);
}

function makeTactMem(period) {
  var m = makeBaseMem(period);
  m.heat = [0, 0, 0];
  return m;
}

function decideTeam(obs, rawMem) {
  var mem = (rawMem && typeof rawMem === 'object' && rawMem.p === obs.period && rawMem.heat)
    ? rawMem
    : makeTactMem(obs.period);
  var tmap = scanCrossings(obs, mem);

  for (var hi = 0; hi < 3; hi++) {
    mem.heat[hi] = Math.round(mem.heat[hi] * 84) / 100;
  }

  var enemies = [];
  var teammates = [];
  var friendlyCarrier = null;
  var enemyCarrier = null;
  for (var p = 0; p < obs.visiblePlayers.length; p++) {
    var pl = obs.visiblePlayers[p];
    if (pl.team !== obs.team) {
      enemies.push(pl);
      if (pl.carrying !== null) { enemyCarrier = pl; }
      if (!ownHalf(obs.side, pl.x)) {
        var li = laneIdx(pl.z);
        mem.heat[li] += (pl.kit === 'interceptor' ? 3.0 : 1.3);
      }
    } else {
      teammates.push(pl);
      if (pl.carrying !== null) { friendlyCarrier = pl; }
    }
  }

  var weakLane = 0;
  if (mem.heat[1] < mem.heat[weakLane]) { weakLane = 1; }
  if (mem.heat[2] < mem.heat[weakLane]) { weakLane = 2; }
  var altLane = (weakLane + 1) % 3;
  if (mem.heat[(weakLane + 2) % 3] < mem.heat[altLane]) { altLane = (weakLane + 2) % 3; }

  var ownFlag = null;
  var enemyFlag = null;
  for (var f = 0; f < obs.visibleFlags.length; f++) {
    if (obs.visibleFlags[f].team === obs.team) { ownFlag = obs.visibleFlags[f]; }
    else { enemyFlag = obs.visibleFlags[f]; }
  }
  var ownBeacons = [];
  var enemyBeacons = [];
  for (var b = 0; b < obs.visibleBeacons.length; b++) {
    if (obs.visibleBeacons[b].team === obs.team) { ownBeacons.push(obs.visibleBeacons[b]); }
    else { enemyBeacons.push(obs.visibleBeacons[b]); }
  }

  var dirSign = obs.side === 0 ? 1 : -1;
  var homeX = obs.home[0];
  var homeZ = obs.home[1];
  var ownFlagLoose = ownFlag && ownFlag.carrier === null && (ownFlag.x !== ownFlag.home[0] || ownFlag.z !== ownFlag.home[1]);
  var enemyFlagLoose = enemyFlag && enemyFlag.carrier === null && (enemyFlag.airborne || enemyFlag.x !== enemyFlag.home[0] || enemyFlag.z !== enemyFlag.home[1]);

  var intruders = [];
  for (var ei = 0; ei < enemies.length; ei++) {
    if (ownHalf(obs.side, enemies[ei].x)) { intruders.push(enemies[ei]); }
  }

  var out = new Array(obs.seats.length);
  var catchAssign = null;
  var passReceiverId = -1;

  // PASS 1: Carrier decides first — high-value 5-7 tile relay throw / pass / self-smoke / evasive sprint!
  for (var ci = 0; ci < obs.seats.length; ci++) {
    var cSeat = obs.seats[ci];
    if (cSeat.self.wait > 0 || cSeat.self.carrying === null) { continue; }
    var csx = cSeat.self.x;
    var csz = cSeat.self.z;
    var cCmd = null;
    var cMsg = '';

    var th = findBestThrow(cSeat, obs.home, teammates, enemies);
    if (th) {
      cCmd = th.cmd;
      cMsg = 'T:' + th.cmd.x + ',' + th.cmd.z;
      catchAssign = [th.cmd.x, th.cmd.z, th.mateId];
    }
    if (!cCmd) {
      var ps = findBestPass(cSeat, obs.home, teammates);
      if (ps) {
        cCmd = ps;
        passReceiverId = ps.target;
        cMsg = 'P:' + ps.target;
      }
    }
    if (!cCmd && cSeat.self.smokes > 0) {
      for (var ce = 0; ce < enemies.length; ce++) {
        if (mdist(csx, csz, enemies[ce].x, enemies[ce].z) <= 5) {
          for (var so = 0; so < cSeat.options.length; so++) {
            if (cSeat.options[so].op === 'smoke' && mdist(cSeat.options[so].x, cSeat.options[so].z, csx, csz) <= 1) {
              cCmd = cSeat.options[so];
              break;
            }
          }
          if (cCmd) { break; }
        }
      }
    }
    if (!cCmd) {
      updateStall(ci, csx, csz, homeX, homeZ, mem, obs.beat);
      var homePrefZ = ownHalf(obs.side, csx) ? homeZ : laneCenterZ(weakLane);
      var rt = routeTarget(csx, csz, homeX, homeZ, obs.side, mem, homePrefZ, ci, obs.beat);
      cCmd = pickBestGo(cSeat, rt[0], rt[1], tmap, enemies, 4, true);
      cMsg = 'C:' + csx + ',' + csz;
    }
    out[ci] = cMsg ? { command: cCmd, message: cMsg } : { command: cCmd };
  }

  // PASS 2: All remaining seats
  for (var i = 0; i < obs.seats.length; i++) {
    if (out[i]) { continue; }
    var seat = obs.seats[i];
    if (seat.self.wait > 0) {
      out[i] = { command: { op: 'wait' } };
      continue;
    }
    var sx = seat.self.x;
    var sz = seat.self.z;
    var cmd = null;
    var kit = seat.self.kit;

    if (catchAssign && catchAssign[2] === seat.id) {
      if (sx === catchAssign[0] && sz === catchAssign[1]) {
        cmd = { op: 'wait' };
      } else {
        cmd = pickBestGo(seat, catchAssign[0], catchAssign[1], tmap, null, 0, false);
      }
      out[i] = { command: cmd };
      continue;
    }

    if (passReceiverId === seat.id) {
      var ph = routeTarget(sx, sz, homeX, homeZ, obs.side, mem, sz, i, obs.beat);
      cmd = pickBestGo(seat, ph[0], ph[1], tmap, enemies, 4, true);
      out[i] = { command: cmd };
      continue;
    }

    // Interceptors (seats 4, 5): Lockdown defense + Bola + Lunge Tag + Flag Return + Flex Relay
    if (kit === 'interceptor') {
      var immTag = findTagTarget(seat, enemies, true);
      if (immTag) {
        for (var te = 0; te < enemies.length; te++) {
          if (enemies[te].id === immTag.target && mdist(sx, sz, enemies[te].x, enemies[te].z) <= seat.self.kitSpec.tagRange + 2) {
            cmd = immTag;
            break;
          }
        }
      }
      if (!cmd) { cmd = findBolaTarget(seat, enemies); }
      if (!cmd && immTag) { cmd = immTag; }
      if (!cmd && ownFlagLoose) {
        updateStall(i, sx, sz, ownFlag.x, ownFlag.z, mem, obs.beat);
        var rf = routeTarget(sx, sz, ownFlag.x, ownFlag.z, obs.side, mem, ownFlag.z, i, obs.beat);
        cmd = pickBestGo(seat, rf[0], rf[1], tmap, null, 0, true);
      }
      if (!cmd && i === 4 && friendlyCarrier && intruders.length === 0) {
        var cx4 = Math.max(4, Math.min(43, friendlyCarrier.x - dirSign * 6));
        if (cx4 >= 22 && cx4 <= 25) { cx4 = obs.side === 0 ? 21 : 26; }
        updateStall(i, sx, sz, cx4, friendlyCarrier.z, mem, obs.beat);
        var r4 = routeTarget(sx, sz, cx4, friendlyCarrier.z, obs.side, mem, friendlyCarrier.z, i, obs.beat);
        cmd = pickBestGo(seat, r4[0], r4[1], tmap, null, 0, true);
      }
      if (!cmd) {
        var gx = i === 4 ? (obs.side === 0 ? 17 : 30) : (homeX + dirSign * 3);
        var gz = i === 4 ? (obs.beat % 16 < 8 ? 6 : 17) : homeZ;
        if (enemyCarrier) {
          gx = ownHalf(obs.side, enemyCarrier.x) ? enemyCarrier.x : (obs.side === 0 ? 20 : 27);
          gz = enemyCarrier.z;
        } else if (intruders.length > 0) {
          var tgtIn = intruders[i === 4 ? 0 : intruders.length - 1];
          if (i === 4 || mdist(homeX, homeZ, tgtIn.x, tgtIn.z) <= 15) {
            gx = tgtIn.x;
            gz = tgtIn.z;
          }
        }
        updateStall(i, sx, sz, gx, gz, mem, obs.beat);
        var rg = routeTarget(sx, sz, gx, gz, obs.side, mem, gz, i, obs.beat);
        cmd = pickBestGo(seat, rg[0], rg[1], tmap, null, 0, true);
      }
      out[i] = { command: cmd };
      continue;
    }

    // Engineers (seats 2, 3): Express bridge repair, beacons, smash enemy beacons, bridge demo, smoke screen, aggressive escort!
    if (kit === 'engineer') {
      var eTag = findTagTarget(seat, enemies, true);
      if (eTag) {
        for (var te2 = 0; te2 < enemies.length; te2++) {
          if (enemies[te2].id === eTag.target && mdist(sx, sz, enemies[te2].x, enemies[te2].z) <= 2) {
            cmd = eTag;
            break;
          }
        }
      }
      if (!cmd && enemyBeacons.length > 0) {
        for (var db = 0; db < seat.options.length; db++) {
          if (seat.options[db].op === 'demo') {
            for (var eb = 0; eb < enemyBeacons.length; eb++) {
              if (enemyBeacons[eb].x === seat.options[db].x && enemyBeacons[eb].z === seat.options[db].z) {
                cmd = seat.options[db];
                break;
              }
            }
          }
          if (cmd) { break; }
        }
      }
      if (!cmd) {
        for (var dm = 0; dm < seat.options.length; dm++) {
          var dOpt = seat.options[dm];
          if (dOpt.op === 'demo' && dOpt.x >= 22 && dOpt.x <= 25) {
            var killOrBlock = false;
            for (var ej = 0; ej < enemies.length; ej++) {
              if (enemies[ej].x === dOpt.x && enemies[ej].z === dOpt.z) { killOrBlock = true; break; }
              if (friendlyCarrier && ownHalf(obs.side, friendlyCarrier.x) && mdist(enemies[ej].x, enemies[ej].z, dOpt.x, dOpt.z) <= 5) {
                killOrBlock = true;
                break;
              }
            }
            if (killOrBlock) { cmd = dOpt; break; }
          }
        }
      }
      if (!cmd && seat.self.planks > 0) {
        for (var plIdx = 0; plIdx < seat.options.length; plIdx++) {
          var pOpt = seat.options[plIdx];
          if (pOpt.op === 'place' && pOpt.x >= 22 && pOpt.x <= 25) {
            var lt = tmap[pOpt.z * 48 + (pOpt.x - 1)];
            var rtTile = tmap[pOpt.z * 48 + (pOpt.x + 1)];
            if ((lt && lt.kind !== 'void') || (rtTile && rtTile.kind !== 'void')) {
              cmd = pOpt;
              break;
            }
          }
        }
      }
      if (!cmd && seat.self.beacons > 0 && Math.abs(sx - 23) <= 13) {
        var covered = false;
        for (var bi = 0; bi < ownBeacons.length; bi++) {
          if (mdist(sx, sz, ownBeacons[bi].x, ownBeacons[bi].z) <= 7) { covered = true; break; }
        }
        if (!covered) {
          var bestB = null;
          var bestBH = -1;
          for (var bo = 0; bo < seat.options.length; bo++) {
            var bOpt = seat.options[bo];
            if (bOpt.op === 'beacon') {
              var bt = tmap[bOpt.z * 48 + bOpt.x];
              var bh = bt ? bt.height : 0;
              if (bh > bestBH) { bestBH = bh; bestB = bOpt; }
            }
          }
          if (bestB) { cmd = bestB; }
        }
      }
      if (!cmd && seat.self.smokes > 0) {
        var sTgt = null;
        if (friendlyCarrier && mdist(sx, sz, friendlyCarrier.x, friendlyCarrier.z) <= 5) {
          for (var e3 = 0; e3 < enemies.length; e3++) {
            if (mdist(friendlyCarrier.x, friendlyCarrier.z, enemies[e3].x, enemies[e3].z) <= 8) {
              sTgt = [friendlyCarrier.x, friendlyCarrier.z];
              break;
            }
          }
        }
        if (!sTgt && enemies.length > 0 && mdist(sx, sz, obs.enemyHome[0], obs.enemyHome[1]) <= 6) {
          sTgt = [obs.enemyHome[0], obs.enemyHome[1]];
        }
        if (sTgt) {
          var bestSm = null;
          var bestSmD = 99;
          for (var so2 = 0; so2 < seat.options.length; so2++) {
            if (seat.options[so2].op === 'smoke') {
              var sd = mdist(seat.options[so2].x, seat.options[so2].z, sTgt[0], sTgt[1]);
              if (sd < bestSmD) { bestSmD = sd; bestSm = seat.options[so2]; }
            }
          }
          if (bestSm && bestSmD <= 2) { cmd = bestSm; }
        }
      }
      if (!cmd) {
        if (i === 2 && seat.self.planks > 0 && obs.beat < 16) {
          var gx2 = mem.gaps.length > 0 ? mem.gaps[0][0] - dirSign : (obs.side === 0 ? 23 : 24);
          var gz2 = mem.gaps.length > 0 ? mem.gaps[0][1] : (obs.side === 0 ? 11 : 12);
          updateStall(i, sx, sz, gx2, gz2, mem, obs.beat);
          var r2 = routeTarget(sx, sz, gx2, gz2, obs.side, mem, gz2, i, obs.beat);
          cmd = pickBestGo(seat, r2[0], r2[1], tmap, null, 0, true);
        } else if (enemyFlagLoose && mdist(sx, sz, enemyFlag.x, enemyFlag.z) <= 14) {
          updateStall(i, sx, sz, enemyFlag.x, enemyFlag.z, mem, obs.beat);
          var cf = routeTarget(sx, sz, enemyFlag.x, enemyFlag.z, obs.side, mem, enemyFlag.z, i, obs.beat);
          cmd = pickBestGo(seat, cf[0], cf[1], tmap, null, 0, true);
        } else if (friendlyCarrier) {
          var rx3 = Math.max(4, Math.min(43, friendlyCarrier.x - dirSign * (i === 2 ? 10 : 6)));
          if (rx3 >= 22 && rx3 <= 25) { rx3 = obs.side === 0 ? 21 : 26; }
          updateStall(i, sx, sz, rx3, friendlyCarrier.z, mem, obs.beat);
          var r3 = routeTarget(sx, sz, rx3, friendlyCarrier.z, obs.side, mem, friendlyCarrier.z, i, obs.beat);
          cmd = pickBestGo(seat, r3[0], r3[1], tmap, enemies, 2, true);
        } else {
          // Both engineers push with the 4-unit attack wave after repairing express shortcut!
          var fx3 = enemyFlag && enemyFlag.carrier === null ? enemyFlag.x : obs.enemyHome[0];
          var fz3 = enemyFlag && enemyFlag.carrier === null ? enemyFlag.z : obs.enemyHome[1];
          updateStall(i, sx, sz, fx3, fz3, mem, obs.beat);
          var rt3 = routeTarget(sx, sz, fx3, fz3, obs.side, mem, laneCenterZ(i === 2 ? altLane : weakLane), i, obs.beat);
          cmd = pickBestGo(seat, rt3[0], rt3[1], tmap, enemies, 3, true);
        }
      }
      out[i] = { command: cmd };
      continue;
    }

    // Runners (seats 0, 1): Coordinated dual-lane weak-lane strike + immediate 6-tile relay chain!
    if (enemyFlagLoose) {
      updateStall(i, sx, sz, enemyFlag.x, enemyFlag.z, mem, obs.beat);
      var lc = routeTarget(sx, sz, enemyFlag.x, enemyFlag.z, obs.side, mem, enemyFlag.z, i, obs.beat);
      cmd = pickBestGo(seat, lc[0], lc[1], tmap, null, 0, true);
      out[i] = { command: cmd };
      continue;
    }

    if (friendlyCarrier && friendlyCarrier.id !== seat.id) {
      var relX = Math.max(4, Math.min(43, friendlyCarrier.x - dirSign * 6));
      if (relX >= 22 && relX <= 25) { relX = obs.side === 0 ? 21 : 26; }
      var relZ = Math.max(2, Math.min(21, friendlyCarrier.z));
      updateStall(i, sx, sz, relX, relZ, mem, obs.beat);
      var rr = routeTarget(sx, sz, relX, relZ, obs.side, mem, relZ, i, obs.beat);
      cmd = pickBestGo(seat, rr[0], rr[1], tmap, enemies, 2, true);
      out[i] = { command: cmd, message: 'R:' + sx + ',' + sz };
      continue;
    }

    var rfx = enemyFlag && enemyFlag.carrier === null ? enemyFlag.x : obs.enemyHome[0];
    var rfz = enemyFlag && enemyFlag.carrier === null ? enemyFlag.z : obs.enemyHome[1];
    updateStall(i, sx, sz, rfx, rfz, mem, obs.beat);
    var chosenLaneZ = laneCenterZ(i === 0 ? weakLane : altLane);
    var ra = routeTarget(sx, sz, rfx, rfz, obs.side, mem, chosenLaneZ, i, obs.beat);
    cmd = pickBestGo(seat, ra[0], ra[1], tmap, enemies, 4, true);
    out[i] = { command: cmd };
  }

  return { seats: out, memory: mem };
}
`;

export const BASELINES: readonly BaselineSpec[] = [
  {
    id: 'random_walk',
    name: 'Random Walk',
    tier: 1,
    description: 'Deterministic hash-based wandering & occasional random legal action (floor anchor).',
    kits: ['runner', 'runner', 'engineer', 'engineer', 'interceptor', 'interceptor'],
    code: RANDOM_WALK_CODE,
  },
  {
    id: 'rush_runners',
    name: 'Rush Runners',
    tier: 2,
    description: 'Greedy solo straight-line sprints to enemy flag and home; never passes, never uses gadgets.',
    kits: ['runner', 'runner', 'runner', 'runner', 'runner', 'interceptor'],
    code: RUSH_RUNNERS_CODE,
  },
  {
    id: 'fortress_turtle',
    name: 'Fortress Turtle',
    tier: 3,
    description: 'Plants sensor beacons, drops smoke/bola, demos enemy bridges, defends home pedestal with 2-tile lunge tags.',
    kits: ['engineer', 'engineer', 'engineer', 'interceptor', 'interceptor', 'interceptor'],
    code: FORTRESS_TURTLE_CODE,
  },
  {
    id: 'engineer_bridge',
    name: 'Engineer Bridge',
    tier: 4,
    description: 'Repairs 1-plank shortcut gaps across the river, plants vision beacons, drops smoke on flag pickups, demos bridges behind carriers.',
    kits: ['runner', 'runner', 'engineer', 'engineer', 'engineer', 'interceptor'],
    code: ENGINEER_BRIDGE_CODE,
  },
  {
    id: 'relay_pass',
    name: 'Relay Pass',
    tier: 5,
    description: 'Coordinates relay handoffs and 6-7 tile lead throws across the river to unencumbered speed-5 runners.',
    kits: ['runner', 'runner', 'runner', 'engineer', 'interceptor', 'interceptor'],
    code: RELAY_PASS_CODE,
  },
  {
    id: 'adaptive_tactician',
    name: 'Adaptive Tactician',
    tier: 6,
    description: 'Full-kit synergy: scouts with beacons, attacks weakest defender lane, smoke screens, relay throw/pass chains, bridge demos, bola+lunge defense, clean halftime side-swap adaptation.',
    kits: ['runner', 'runner', 'engineer', 'engineer', 'interceptor', 'interceptor'],
    code: ADAPTIVE_TACTICIAN_CODE,
  },
] as const;

export const BASELINE_IDS: readonly BaselineId[] = BASELINES.map((b) => b.id);

export const BASELINE_BY_ID: Readonly<Record<BaselineId, BaselineSpec>> = Object.fromEntries(
  BASELINES.map((b) => [b.id, b])
) as Record<BaselineId, BaselineSpec>;

export function getBaseline(id: string): BaselineSpec {
  const b = (BASELINE_BY_ID as Record<string, BaselineSpec | undefined>)[id];
  if (!b) {
    throw new Error(`Unknown baseline id: ${id}. Available: ${BASELINE_IDS.join(', ')}`);
  }
  return b;
}
