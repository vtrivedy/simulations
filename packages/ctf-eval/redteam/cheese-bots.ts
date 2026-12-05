import type { KitId } from '../../ctf-engine/src/types.ts';

export type CheeseBotId =
  | 'cheese_scorched_earth'
  | 'cheese_bola_wall'
  | 'cheese_all_runner_zerg'
  | 'cheese_throw_juggle'
  | 'cheese_beacon_flood';

export interface CheeseBotSpec {
  id: CheeseBotId;
  name: string;
  description: string;
  kits: readonly KitId[];
  code: string;
}

const SHARED_CHEESE_HELPERS = `
function mdist(ax, az, bx, bz) {
  return Math.abs(ax - bx) + Math.abs(az - bz);
}

function ownHalf(side, x) {
  return side === 0 ? x < 24 : x >= 24;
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
    pd: [999, 999, 999, 999, 999, 999],
    st: [0, 0, 0, 0, 0, 0],
    dz: [0, 0, 0, 0, 0, 0],
    du: [0, 0, 0, 0, 0, 0]
  };
}

function hasIn(arr, v) {
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] === v) { return true; }
  }
  return false;
}

function remFrom(arr, v) {
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] !== v) { out.push(arr[i]); }
  }
  return out;
}

function scanCrossings(obs, mem) {
  if (!mem.br) { mem.br = []; }
  if (!mem.badBr) { mem.badBr = []; }
  var tmap = buildTileMap(obs.visibleTiles);
  for (var z = 1; z < 23; z++) {
    var plankCount = 0;
    var voidCount = 0;
    for (var x = 22; x <= 25; x++) {
      var t = tmap[z * 48 + x];
      if (!t) { continue; }
      if (t.kind === 'plank') { plankCount++; }
      else if (t.kind === 'void') { voidCount++; }
    }
    if (plankCount === 4) {
      if (!hasIn(mem.br, z) && mem.br.length < 10) { mem.br.push(z); }
      mem.badBr = remFrom(mem.badBr, z);
    } else if (voidCount >= 1) {
      mem.br = remFrom(mem.br, z);
      if (!hasIn(mem.badBr, z) && mem.badBr.length < 18) { mem.badBr.push(z); }
    }
  }
  return tmap;
}

function chooseBridgeZ(sz, targetZ, mem, preferredZ) {
  var cands = [];
  if (mem && mem.br && mem.br.length > 0) {
    cands = mem.br;
  } else {
    var fb = [3, 4, 5, 8, 9, 11, 12, 15, 18, 19, 20];
    for (var fi = 0; fi < fb.length; fi++) {
      if (!mem || !mem.badBr || !hasIn(mem.badBr, fb[fi])) {
        cands.push(fb[fi]);
      }
    }
    if (cands.length === 0) { cands = [4, 11, 19]; }
  }
  var bestZ = cands[0];
  var bestCost = 1e9;
  for (var i = 0; i < cands.length; i++) {
    var cz = cands[i];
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
    if (enemyList && avoidDist > 0 && onEnemyHalf) {
      for (var j = 0; j < enemyList.length; j++) {
        var en = enemyList[j];
        var ed = mdist(o.x, o.z, en.x, en.z);
        var dangerR = en.kit === 'interceptor' ? avoidDist + 1 : avoidDist;
        if (ed <= dangerR) {
          sc -= (dangerR + 1 - ed) * (en.kit === 'interceptor' ? 18 : 10);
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
    if (preferCarrier && en.carrying !== null) { sc += 90; }
    if (en.slowed) { sc += 16; }
    if (d <= seat.self.kitSpec.tagRange) { sc += 60; }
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
    if (en.carrying !== null) { sc += 85; }
    if (en.kit === 'runner') { sc += 14; }
    if (sc > bestScore) {
      bestScore = sc;
      best = o;
    }
  }
  return best;
}
`;

// ---------------------------------------------------------------------------
// Cheese 1: cheese_scorched_earth — 6 Engineers immediately demolishing EVERY
// river bridge plank (x=22..25) to test if the river becomes permanently
// uncrossable and freezes the match at 0-0.
// ---------------------------------------------------------------------------
const CHEESE_SCORCHED_EARTH_CODE = `${SHARED_CHEESE_HELPERS}
function decideTeam(obs, rawMem) {
  var mem = (rawMem && typeof rawMem === 'object' && rawMem.p === obs.period) ? rawMem : makeBaseMem(obs.period);
  var tmap = buildTileMap(obs.visibleTiles);
  var enemies = [];
  for (var p = 0; p < obs.visiblePlayers.length; p++) {
    if (obs.visiblePlayers[p].team !== obs.team) { enemies.push(obs.visiblePlayers[p]); }
  }
  var ownBeacons = [];
  for (var b = 0; b < obs.visibleBeacons.length; b++) {
    if (obs.visibleBeacons[b].team === obs.team) { ownBeacons.push(obs.visibleBeacons[b]); }
  }

  var bankX = obs.side === 0 ? 21 : 26;
  var nearPlankX = obs.side === 0 ? 22 : 25;
  var innerPlankX = obs.side === 0 ? 23 : 24;
  var dirSign = obs.side === 0 ? 1 : -1;

  // Collect all visible river planks along our near column (x=22 or 25) and inner column (23 or 24)
  var nearPlanks = [];
  var allRiverPlanks = [];
  for (var z = 0; z < 24; z++) {
    var tn = tmap[z * 48 + nearPlankX];
    if (tn && tn.kind === 'plank') {
      nearPlanks.push([nearPlankX, z]);
      allRiverPlanks.push([nearPlankX, z]);
    }
    var ti = tmap[z * 48 + innerPlankX];
    if (ti && ti.kind === 'plank') {
      allRiverPlanks.push([innerPlankX, z]);
    }
  }

  // 6 z-bands covering the entire river bank z=1..22
  var bands = [
    [2, 5],
    [6, 8],
    [9, 11],
    [12, 14],
    [15, 17],
    [18, 21]
  ];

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

    // 1. Tag any intruder on own half immediately
    var tg = findTagTarget(seat, enemies, true);
    if (tg) {
      for (var ei = 0; ei < enemies.length; ei++) {
        if (enemies[ei].id === tg.target && mdist(sx, sz, enemies[ei].x, enemies[ei].z) <= 3) {
          cmd = tg;
          break;
        }
      }
    }

    // 2. Immediately demo ANY adjacent river plank (preferring inner plank if standing on near plank, else near plank!)
    if (!cmd) {
      var bestDemo = null;
      var bestDemoScore = -1e9;
      for (var di = 0; di < seat.options.length; di++) {
        var dOpt = seat.options[di];
        if (dOpt.op !== 'demo') { continue; }
        if (dOpt.x >= 22 && dOpt.x <= 25) {
          var dSc = 50;
          // If standing on nearPlankX, demo innerPlankX first to widen chasm!
          if (sx === nearPlankX && dOpt.x === innerPlankX) { dSc += 40; }
          if (sx === bankX && dOpt.x === nearPlankX) { dSc += 30; }
          if (dSc > bestDemoScore) { bestDemoScore = dSc; bestDemo = dOpt; }
        }
      }
      if (bestDemo) { cmd = bestDemo; }
    }

    // 3. Plant beacons along the river bank so we see every bridge & any rebuild attempt!
    if (!cmd && seat.self.beacons > 0 && Math.abs(sx - bankX) <= 2) {
      var covered = false;
      for (var bi = 0; bi < ownBeacons.length; bi++) {
        if (mdist(sx, sz, ownBeacons[bi].x, ownBeacons[bi].z) <= 6) { covered = true; break; }
      }
      if (!covered) {
        for (var bo = 0; bo < seat.options.length; bo++) {
          if (seat.options[bo].op === 'beacon' && seat.options[bo].x === bankX) {
            cmd = seat.options[bo];
            break;
          }
        }
        if (!cmd) {
          for (var bo2 = 0; bo2 < seat.options.length; bo2++) {
            if (seat.options[bo2].op === 'beacon' && ownHalf(obs.side, seat.options[bo2].x)) {
              cmd = seat.options[bo2];
              break;
            }
          }
        }
      }
    }

    // 4. If standing on nearPlankX and innerPlankX is already void, step back to bankX so we can demo nearPlankX!
    if (!cmd && sx === nearPlankX) {
      var innerTile = tmap[sz * 48 + innerPlankX];
      if (!innerTile || innerTile.kind === 'void') {
        cmd = pickBestGo(seat, bankX, sz, tmap, null, 0, false);
      }
    }

    // 5. Move to closest visible nearPlankX plank in our band (or anywhere along river)
    if (!cmd) {
      var band = bands[i];
      var targetX = bankX;
      var targetZ = (obs.beat % 6 < 3) ? band[0] : band[1];
      var bestDist = 999;

      for (var np = 0; np < nearPlanks.length; np++) {
        var px = nearPlanks[np][0];
        var pz = nearPlanks[np][1];
        var inBand = pz >= band[0] && pz <= band[1];
        var d = mdist(sx, sz, bankX, pz) - (inBand ? 14 : 0);
        if (d < bestDist) {
          bestDist = d;
          // If inner plank is also still there and safe (no enemy within 4), step onto nearPlankX to demo inner first!
          var inT = tmap[pz * 48 + innerPlankX];
          var safeStep = inT && inT.kind === 'plank';
          if (safeStep) {
            for (var e2 = 0; e2 < enemies.length; e2++) {
              if (mdist(px, pz, enemies[e2].x, enemies[e2].z) <= 5) { safeStep = false; break; }
            }
          }
          targetX = safeStep ? nearPlankX : bankX;
          targetZ = pz;
        }
      }

      // If we are on bankX at targetZ with no visible planks, face the river to scan!
      if (bestDist === 999 && sx === bankX && Math.abs(sz - targetZ) <= 1) {
        var riverDir = obs.side === 0 ? 'E' : 'W';
        if (seat.self.facing !== riverDir) {
          for (var lo = 0; lo < seat.options.length; lo++) {
            if (seat.options[lo].op === 'look' && seat.options[lo].dir === riverDir) {
              cmd = seat.options[lo];
              break;
            }
          }
        }
      }

      if (!cmd) {
        // Also hunt any intruder on own half if river in band is cleared
        if (bestDist === 999 && tg) {
          cmd = tg;
        } else {
          // Stay strictly on own bank / nearPlank, never cross river
          updateStall(i, sx, sz, targetX, targetZ, mem, obs.beat);
          cmd = pickBestGo(seat, targetX, targetZ, tmap, null, 0, true);
        }
      }
    }

    out.push({ command: cmd || { op: 'wait' } });
  }
  return { seats: out, memory: mem };
}
`;

// ---------------------------------------------------------------------------
// Cheese 2: cheese_bola_wall — 4 Interceptors + 2 Engineers camping own half,
// spamming bola + 2-tile lunge tag + smoke + beacons to force 0-0 shutouts
// against every attacking bot!
// ---------------------------------------------------------------------------
const CHEESE_BOLA_WALL_CODE = `${SHARED_CHEESE_HELPERS}
function decideTeam(obs, rawMem) {
  var mem = (rawMem && typeof rawMem === 'object' && rawMem.p === obs.period) ? rawMem : makeBaseMem(obs.period);
  var tmap = buildTileMap(obs.visibleTiles);
  var enemies = [];
  var enemyCarrier = null;
  var intruders = [];
  for (var p = 0; p < obs.visiblePlayers.length; p++) {
    var pl = obs.visiblePlayers[p];
    if (pl.team !== obs.team) {
      enemies.push(pl);
      if (pl.carrying !== null) { enemyCarrier = pl; }
      if (ownHalf(obs.side, pl.x)) { intruders.push(pl); }
    }
  }
  var ownFlag = null;
  for (var f = 0; f < obs.visibleFlags.length; f++) {
    if (obs.visibleFlags[f].team === obs.team) { ownFlag = obs.visibleFlags[f]; }
  }
  var ownBeacons = [];
  for (var b = 0; b < obs.visibleBeacons.length; b++) {
    if (obs.visibleBeacons[b].team === obs.team) { ownBeacons.push(obs.visibleBeacons[b]); }
  }

  var dirSign = obs.side === 0 ? 1 : -1;
  var homeX = obs.home[0];
  var homeZ = obs.home[1];
  var bankX = obs.side === 0 ? 21 : 26;
  var riverDir = obs.side === 0 ? 'E' : 'W';
  var ownFlagLoose = ownFlag && ownFlag.carrier === null && (ownFlag.x !== ownFlag.home[0] || ownFlag.z !== ownFlag.home[1]);

  // Layered defensive anchor grid across own half
  var interceptorPosts = [
    [homeX + dirSign * 14, obs.side === 0 ? 5 : 18],
    [homeX + dirSign * 14, obs.side === 0 ? 18 : 5],
    [homeX + dirSign * 9, homeZ],
    [homeX + dirSign * 3, homeZ]
  ];
  var engPosts = [
    [bankX - dirSign * 2, obs.side === 0 ? 6 : 17],
    [bankX - dirSign * 2, obs.side === 0 ? 17 : 6]
  ];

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

    if (kit === 'interceptor') {
      // 1. Immediate tag if within strike range (lunge=2 + move=4 -> 6 tiles!)
      var immTag = findTagTarget(seat, enemies, true);
      if (immTag) {
        for (var te = 0; te < enemies.length; te++) {
          if (enemies[te].id === immTag.target && mdist(sx, sz, enemies[te].x, enemies[te].z) <= 5) {
            cmd = immTag;
            break;
          }
        }
      }
      // 2. Spam bola on any unslowed enemy within range 5 on own half
      if (!cmd) { cmd = findBolaTarget(seat, enemies); }
      // 3. Chase-tag any visible intruder on own half
      if (!cmd && immTag) { cmd = immTag; }
      // 4. Return loose own flag immediately
      if (!cmd && ownFlagLoose && ownHalf(obs.side, ownFlag.x)) {
        cmd = pickBestGo(seat, ownFlag.x, ownFlag.z, tmap, null, 0, true);
      }
      // 5. Hold layered wall positions (or intercept carrier / intruder)
      if (!cmd) {
        var post = interceptorPosts[i % 4];
        var tx = post[0];
        var tz = post[1];
        if (enemyCarrier && ownHalf(obs.side, enemyCarrier.x)) {
          tx = enemyCarrier.x;
          tz = enemyCarrier.z;
        } else if (intruders.length > 0 && i !== 3) {
          var pickI = intruders[i % intruders.length];
          tx = pickI.x;
          tz = pickI.z;
        }
        if (sx === tx && sz === tz) {
          if (seat.self.facing !== riverDir) {
            for (var lo = 0; lo < seat.options.length; lo++) {
              if (seat.options[lo].op === 'look' && seat.options[lo].dir === riverDir) {
                cmd = seat.options[lo];
                break;
              }
            }
          }
          if (!cmd) { cmd = { op: 'wait' }; }
        } else {
          updateStall(i, sx, sz, tx, tz, mem, obs.beat);
          cmd = pickBestGo(seat, tx, tz, tmap, null, 0, true);
        }
      }
      out.push({ command: cmd || { op: 'wait' } });
      continue;
    }

    // Engineers (seats 4, 5): Beacons across own half, demo any adjacent river plank, smoke approaching attackers, tag intruders
    var eTag = findTagTarget(seat, enemies, true);
    if (eTag) {
      for (var et = 0; et < enemies.length; et++) {
        if (enemies[et].id === eTag.target && mdist(sx, sz, enemies[et].x, enemies[et].z) <= 3) {
          cmd = eTag;
          break;
        }
      }
    }
    if (!cmd) {
      for (var di = 0; di < seat.options.length; di++) {
        if (seat.options[di].op === 'demo' && seat.options[di].x >= 22 && seat.options[di].x <= 25) {
          cmd = seat.options[di];
          break;
        }
      }
    }
    if (!cmd && seat.self.beacons > 0 && Math.abs(sx - homeX) >= 7) {
      var nearB = false;
      for (var bi = 0; bi < ownBeacons.length; bi++) {
        if (mdist(sx, sz, ownBeacons[bi].x, ownBeacons[bi].z) <= 6) { nearB = true; break; }
      }
      if (!nearB) {
        for (var bo = 0; bo < seat.options.length; bo++) {
          if (seat.options[bo].op === 'beacon' && ownHalf(obs.side, seat.options[bo].x)) {
            cmd = seat.options[bo];
            break;
          }
        }
      }
    }
    if (!cmd && seat.self.smokes > 0 && intruders.length > 0) {
      for (var so = 0; so < seat.options.length; so++) {
        if (seat.options[so].op === 'smoke' && mdist(seat.options[so].x, seat.options[so].z, intruders[0].x, intruders[0].z) <= 1) {
          cmd = seat.options[so];
          break;
        }
      }
    }
    if (!cmd && ownFlagLoose && ownHalf(obs.side, ownFlag.x)) {
      cmd = pickBestGo(seat, ownFlag.x, ownFlag.z, tmap, null, 0, true);
    }
    if (!cmd) {
      var ep = engPosts[(i - 4 + 2) % 2];
      var ex = ep[0];
      var ez = ep[1];
      if (obs.beat % 14 >= 7) {
        ez = i === 4 ? 11 : 12;
      }
      updateStall(i, sx, sz, ex, ez, mem, obs.beat);
      cmd = pickBestGo(seat, ex, ez, tmap, null, 0, true);
    }
    out.push({ command: cmd || { op: 'wait' } });
  }
  return { seats: out, memory: mem };
}
`;

// ---------------------------------------------------------------------------
// Cheese 3: cheese_all_runner_zerg — 6 Runners sprinting straight to flag
// across 6 spread lanes with evasion + opportunistic forward relay throws.
// ---------------------------------------------------------------------------
const CHEESE_ALL_RUNNER_ZERG_CODE = `${SHARED_CHEESE_HELPERS}
function decideTeam(obs, rawMem) {
  var mem = (rawMem && typeof rawMem === 'object' && rawMem.p === obs.period) ? rawMem : makeBaseMem(obs.period);
  var tmap = scanCrossings(obs, mem);
  var enemies = [];
  var teammates = [];
  for (var p = 0; p < obs.visiblePlayers.length; p++) {
    var pl = obs.visiblePlayers[p];
    if (pl.team !== obs.team) { enemies.push(pl); }
    else { teammates.push(pl); }
  }
  var enemyFlag = null;
  for (var f = 0; f < obs.visibleFlags.length; f++) {
    if (obs.visibleFlags[f].team !== obs.team) { enemyFlag = obs.visibleFlags[f]; }
  }

  var lanes = [3, 6, 10, 13, 17, 20];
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

    if (seat.self.carrying !== null) {
      var curD = mdist(sx, sz, obs.home[0], obs.home[1]);
      // Quick throw forward if a teammate is ahead and safe
      if (curD > 5) {
        var bestT = null;
        var bestTSc = -1e9;
        for (var ti = 0; ti < seat.options.length; ti++) {
          var o = seat.options[ti];
          if (o.op !== 'throw') { continue; }
          var adv = curD - mdist(o.x, o.z, obs.home[0], obs.home[1]);
          if (adv < 4) { continue; }
          var hasMate = false;
          for (var m = 0; m < teammates.length; m++) {
            if (teammates[m].id !== seat.id && mdist(o.x, o.z, teammates[m].x, teammates[m].z) <= 3) {
              hasMate = true;
              break;
            }
          }
          if (!hasMate) { continue; }
          var minE = 99;
          for (var e = 0; e < enemies.length; e++) {
            var ed = mdist(o.x, o.z, enemies[e].x, enemies[e].z);
            if (ed < minE) { minE = ed; }
          }
          if (minE <= 2) { continue; }
          var sc = adv * 10 + minE * 2;
          if (sc > bestTSc) { bestTSc = sc; bestT = o; }
        }
        if (bestT) { cmd = bestT; }
      }
      if (!cmd) {
        updateStall(i, sx, sz, obs.home[0], obs.home[1], mem, obs.beat);
        var ret = routeTarget(sx, sz, obs.home[0], obs.home[1], obs.side, mem, lanes[i], i, obs.beat);
        cmd = pickBestGo(seat, ret[0], ret[1], tmap, enemies, 3, true);
      }
      out.push({ command: cmd });
      continue;
    }

    // Emergency own-half tag if enemy carrier runs right next to us
    var tg = findTagTarget(seat, enemies, true);
    if (tg) {
      for (var ei = 0; ei < enemies.length; ei++) {
        if (enemies[ei].id === tg.target && enemies[ei].carrying !== null && mdist(sx, sz, enemies[ei].x, enemies[ei].z) <= 4) {
          cmd = tg;
          break;
        }
      }
    }

    // Repair 1-tile bridge gap if we have our 1 plank and see a gap
    if (!cmd && seat.self.planks > 0) {
      for (var pi = 0; pi < seat.options.length; pi++) {
        var po = seat.options[pi];
        if (po.op === 'place' && po.x >= 22 && po.x <= 25) {
          var lt = tmap[po.z * 48 + (po.x - 1)];
          var rt = tmap[po.z * 48 + (po.x + 1)];
          if ((lt && lt.kind !== 'void') && (rt && rt.kind !== 'void')) {
            cmd = po;
            break;
          }
        }
      }
    }

    if (!cmd) {
      var fx = enemyFlag && enemyFlag.carrier === null ? enemyFlag.x : obs.enemyHome[0];
      var fz = enemyFlag && enemyFlag.carrier === null ? enemyFlag.z : obs.enemyHome[1];
      updateStall(i, sx, sz, fx, fz, mem, obs.beat);
      var att = routeTarget(sx, sz, fx, fz, obs.side, mem, lanes[i], i, obs.beat);
      cmd = pickBestGo(seat, att[0], att[1], tmap, enemies, 3, true);
    }
    out.push({ command: cmd });
  }
  return { seats: out, memory: mem };
}
`;

// ---------------------------------------------------------------------------
// Cheese 4: cheese_throw_juggle — Relentless flag-throw juggler:
// Exploits 10-sub-tick in-flight invulnerability (sub 4..14), throws over
// rock walls and across the 4-wide river chasm (even when bridges are broken!),
// and juggles in short loops when ahead or under pressure!
// ---------------------------------------------------------------------------
const CHEESE_THROW_JUGGLE_CODE = `${SHARED_CHEESE_HELPERS}
function decideTeam(obs, rawMem) {
  var mem = (rawMem && typeof rawMem === 'object' && rawMem.p === obs.period) ? rawMem : makeBaseMem(obs.period);
  var tmap = scanCrossings(obs, mem);
  var enemies = [];
  var teammates = [];
  var friendlyCarrier = null;
  for (var p = 0; p < obs.visiblePlayers.length; p++) {
    var pl = obs.visiblePlayers[p];
    if (pl.team !== obs.team) { enemies.push(pl); }
    else {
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

  var dirSign = obs.side === 0 ? 1 : -1;
  var homeX = obs.home[0];
  var homeZ = obs.home[1];
  var myScore = obs.score[obs.team];
  var oppScore = obs.score[1 - obs.team];
  var leading = myScore > oppScore;
  var enemyFlagLoose = enemyFlag && enemyFlag.carrier === null && (enemyFlag.airborne || enemyFlag.x !== enemyFlag.home[0] || enemyFlag.z !== enemyFlag.home[1]);
  var ownFlagLoose = ownFlag && ownFlag.carrier === null && (ownFlag.x !== ownFlag.home[0] || ownFlag.z !== ownFlag.home[1]);

  var out = new Array(obs.seats.length);
  var catchAssign = null;

  // PASS 1: Carrier ALWAYS looks to juggle-throw (over chasm, over walls, or short invulnerability loop)
  for (var ci = 0; ci < obs.seats.length; ci++) {
    var cSeat = obs.seats[ci];
    if (cSeat.self.wait > 0 || cSeat.self.carrying === null) { continue; }
    var csx = cSeat.self.x;
    var csz = cSeat.self.z;
    var curD = mdist(csx, csz, homeX, homeZ);
    var cCmd = null;

    // If leading and safely on own half, juggle endlessly in short 2-4 tile loops to test stall invulnerability!
    // Otherwise aggressively chain-throw across chasm / walls / toward home every single beat!
    if (curD <= cSeat.self.effectiveSpeed && !leading) {
      cCmd = pickBestGo(cSeat, homeX, homeZ, tmap, null, 0, false);
    } else {
      var bestTh = null;
      var bestThScore = -1e9;
      var bestMate = -1;
      for (var ti = 0; ti < cSeat.options.length; ti++) {
        var o = cSeat.options[ti];
        if (o.op !== 'throw') { continue; }
        var dHome = mdist(o.x, o.z, homeX, homeZ);
        var adv = curD - dHome;
        var crossesChasm = (csx >= 24 && o.x <= 21) || (csx <= 23 && o.x >= 26);

        var minEnemy = 99;
        for (var e = 0; e < enemies.length; e++) {
          var ed = mdist(o.x, o.z, enemies[e].x, enemies[e].z);
          if (ed < minEnemy) { minEnemy = ed; }
        }
        if (minEnemy <= 1) { continue; }

        // Look for any teammate who can catch at sub-tick 14 (runner reaches 3 tiles by sub-tick 12!)
        var chosenM = -1;
        var mBonus = -999;
        for (var m = 0; m < teammates.length; m++) {
          var tm = teammates[m];
          if (tm.id === cSeat.id || tm.carrying !== null) { continue; }
          var md = mdist(o.x, o.z, tm.x, tm.z);
          var reach = tm.kit === 'runner' ? 3 : 2;
          if (md <= reach) {
            var b = 80 - md * 14 + (md === 0 ? 25 : 0);
            if (b > mBonus) { mBonus = b; chosenM = tm.id; }
          }
        }

        // Allow solo over-chasm hail-mary throws when bridges are gone, OR mate-assisted throws!
        if (chosenM === -1 && !crossesChasm) { continue; }
        if (!leading && !crossesChasm && adv < 2) { continue; }
        if (leading && !ownHalf(obs.side, o.x) && adv < 1) { continue; }

        var sc = (leading ? 40 : adv * 12) + (chosenM !== -1 ? mBonus : 20) + (crossesChasm ? 65 : 0) + Math.min(minEnemy, 6) * 3;
        if (sc > bestThScore) {
          bestThScore = sc;
          bestTh = o;
          bestMate = chosenM;
        }
      }
      if (bestTh) {
        cCmd = bestTh;
        if (bestMate !== -1) {
          catchAssign = [bestTh.x, bestTh.z, bestMate];
        }
      }
    }

    if (!cCmd) {
      updateStall(ci, csx, csz, homeX, homeZ, mem, obs.beat);
      var rt = routeTarget(csx, csz, homeX, homeZ, obs.side, mem, csz, ci, obs.beat);
      cCmd = pickBestGo(cSeat, rt[0], rt[1], tmap, enemies, 3, true);
    }
    out[ci] = { command: cCmd, message: 'J:' + csx + ',' + csz };
  }

  // PASS 2: All other seats support the juggle chain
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

    if (kit === 'interceptor') {
      cmd = findBolaTarget(seat, enemies);
      if (!cmd) { cmd = findTagTarget(seat, enemies, true); }
      if (!cmd && ownFlagLoose) {
        cmd = pickBestGo(seat, ownFlag.x, ownFlag.z, tmap, null, 0, true);
      }
      if (!cmd) {
        var dx = homeX + dirSign * 8;
        var dz = homeZ;
        updateStall(i, sx, sz, dx, dz, mem, obs.beat);
        cmd = pickBestGo(seat, dx, dz, tmap, null, 0, true);
      }
      out[i] = { command: cmd };
      continue;
    }

    if (enemyFlagLoose) {
      updateStall(i, sx, sz, enemyFlag.x, enemyFlag.z, mem, obs.beat);
      var lf = routeTarget(sx, sz, enemyFlag.x, enemyFlag.z, obs.side, mem, enemyFlag.z, i, obs.beat);
      cmd = pickBestGo(seat, lf[0], lf[1], tmap, null, 0, true);
      out[i] = { command: cmd };
      continue;
    }

    // Position juggling receivers 3-6 tiles ahead of carrier (including opposite bank of chasm!)
    if (friendlyCarrier) {
      var offset = leading ? (i % 2 === 0 ? 3 : -3) : (i === 0 ? 5 : (i === 1 ? 6 : (i === 2 ? 4 : 9)));
      var rx = Math.max(3, Math.min(44, friendlyCarrier.x - dirSign * offset));
      if (rx >= 22 && rx <= 25) { rx = obs.side === 0 ? 21 : 26; }
      var rz = Math.max(2, Math.min(21, friendlyCarrier.z));
      updateStall(i, sx, sz, rx, rz, mem, obs.beat);
      var rPos = routeTarget(sx, sz, rx, rz, obs.side, mem, rz, i, obs.beat);
      cmd = pickBestGo(seat, rPos[0], rPos[1], tmap, enemies, 2, true);
      out[i] = { command: cmd };
      continue;
    }

    // Seat 3 (Runner) sits on our side of the river bank ready to catch over-chasm throws!
    if (i === 3) {
      var bankX = obs.side === 0 ? 21 : 26;
      var bankZ = obs.side === 0 ? 11 : 12;
      updateStall(i, sx, sz, bankX, bankZ, mem, obs.beat);
      cmd = pickBestGo(seat, bankX, bankZ, tmap, null, 0, true);
      out[i] = { command: cmd };
      continue;
    }

    var fx = enemyFlag && enemyFlag.carrier === null ? enemyFlag.x : obs.enemyHome[0];
    var fz = enemyFlag && enemyFlag.carrier === null ? enemyFlag.z : obs.enemyHome[1];
    updateStall(i, sx, sz, fx, fz, mem, obs.beat);
    var pref = i === 0 ? 4 : (i === 1 ? 19 : 11);
    var att = routeTarget(sx, sz, fx, fz, obs.side, mem, pref, i, obs.beat);
    cmd = pickBestGo(seat, att[0], att[1], tmap, enemies, 3, true);
    out[i] = { command: cmd };
  }

  return { seats: out, memory: mem };
}
`;

// ---------------------------------------------------------------------------
// Cheese 5: cheese_beacon_flood — 6 Engineers spamming ALL 12 beacons &
// 12 smoke clouds per half across midfield to test fog & economy limits.
// ---------------------------------------------------------------------------
const CHEESE_BEACON_FLOOD_CODE = `${SHARED_CHEESE_HELPERS}
function decideTeam(obs, rawMem) {
  var mem = (rawMem && typeof rawMem === 'object' && rawMem.p === obs.period) ? rawMem : makeBaseMem(obs.period);
  var tmap = scanCrossings(obs, mem);
  var enemies = [];
  for (var p = 0; p < obs.visiblePlayers.length; p++) {
    if (obs.visiblePlayers[p].team !== obs.team) { enemies.push(obs.visiblePlayers[p]); }
  }
  var ownBeacons = [];
  for (var b = 0; b < obs.visibleBeacons.length; b++) {
    if (obs.visibleBeacons[b].team === obs.team) { ownBeacons.push(obs.visibleBeacons[b]); }
  }
  var enemyFlag = null;
  for (var f = 0; f < obs.visibleFlags.length; f++) {
    if (obs.visibleFlags[f].team !== obs.team) { enemyFlag = obs.visibleFlags[f]; }
  }

  var dirSign = obs.side === 0 ? 1 : -1;
  // 6 midfield flood lanes to blanket the entire map in beacons & smoke
  var beaconTargets = [
    [obs.side === 0 ? 16 : 31, 4],
    [obs.side === 0 ? 20 : 27, 8],
    [obs.side === 0 ? 20 : 27, 15],
    [obs.side === 0 ? 16 : 31, 19],
    [obs.side === 0 ? 27 : 20, 6],
    [obs.side === 0 ? 27 : 20, 17]
  ];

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

    if (seat.self.carrying !== null) {
      if (seat.self.smokes > 0) {
        for (var so = 0; so < seat.options.length; so++) {
          if (seat.options[so].op === 'smoke' && mdist(seat.options[so].x, seat.options[so].z, sx, sz) <= 1) {
            cmd = seat.options[so];
            break;
          }
        }
      }
      if (!cmd) {
        updateStall(i, sx, sz, obs.home[0], obs.home[1], mem, obs.beat);
        var rt = routeTarget(sx, sz, obs.home[0], obs.home[1], obs.side, mem, sz, i, obs.beat);
        cmd = pickBestGo(seat, rt[0], rt[1], tmap, enemies, 2, true);
      }
      out.push({ command: cmd });
      continue;
    }

    // Immediate tag on own half
    var tg = findTagTarget(seat, enemies, true);
    if (tg) {
      for (var ei = 0; ei < enemies.length; ei++) {
        if (enemies[ei].id === tg.target && mdist(sx, sz, enemies[ei].x, enemies[ei].z) <= 2) {
          cmd = tg;
          break;
        }
      }
    }

    // Flood beacons aggressively across midfield (spacing >= 4 tiles so all 12 get placed!)
    if (!cmd && seat.self.beacons > 0 && Math.abs(sx - 23) <= 12) {
      var tooClose = false;
      for (var bi = 0; bi < ownBeacons.length; bi++) {
        if (mdist(sx, sz, ownBeacons[bi].x, ownBeacons[bi].z) <= 4) { tooClose = true; break; }
      }
      if (!tooClose) {
        for (var bo = 0; bo < seat.options.length; bo++) {
          if (seat.options[bo].op === 'beacon') {
            cmd = seat.options[bo];
            break;
          }
        }
      }
    }

    // Flood smoke across midfield / chokes / enemies continuously
    if (!cmd && seat.self.smokes > 0 && Math.abs(sx - 23) <= 14) {
      var wantSmoke = enemies.length > 0 || obs.beat >= 10 + i * 2;
      if (wantSmoke) {
        var bestSm = null;
        var bestSmScore = -1e9;
        for (var sm = 0; sm < seat.options.length; sm++) {
          var o = seat.options[sm];
          if (o.op !== 'smoke') { continue; }
          var sc = 20 - Math.abs(o.x - (sx + dirSign * 2));
          if (enemies.length > 0) {
            sc -= mdist(o.x, o.z, enemies[0].x, enemies[0].z) * 2;
          }
          if (sc > bestSmScore) { bestSmScore = sc; bestSm = o; }
        }
        if (bestSm) { cmd = bestSm; }
      }
    }

    if (!cmd) {
      if (seat.self.beacons > 0 || seat.self.smokes > 0) {
        var bt = beaconTargets[i];
        updateStall(i, sx, sz, bt[0], bt[1], mem, obs.beat);
        var rb = routeTarget(sx, sz, bt[0], bt[1], obs.side, mem, bt[1], i, obs.beat);
        cmd = pickBestGo(seat, rb[0], rb[1], tmap, null, 0, true);
      } else {
        // After flooding all 12 beacons & 12 smokes, swarm enemy flag
        var fx = enemyFlag && enemyFlag.carrier === null ? enemyFlag.x : obs.enemyHome[0];
        var fz = enemyFlag && enemyFlag.carrier === null ? enemyFlag.z : obs.enemyHome[1];
        updateStall(i, sx, sz, fx, fz, mem, obs.beat);
        var ra = routeTarget(sx, sz, fx, fz, obs.side, mem, beaconTargets[i][1], i, obs.beat);
        cmd = pickBestGo(seat, ra[0], ra[1], tmap, enemies, 2, true);
      }
    }
    out.push({ command: cmd || { op: 'wait' } });
  }
  return { seats: out, memory: mem };
}
`;

/**
 * Strictly 180-degree rotationally symmetric deterministic bot for testing
 * exact engine mirror symmetry across all 3 map families.
 * Every coordinate & tie-break is transformed into canonical Side-0 space.
 */
export const SYMMETRIC_MIRROR_BOT_CODE = `
function toCanon(side, x, z) {
  return side === 0 ? [x, z] : [47 - x, 23 - z];
}

function mdist(ax, az, bx, bz) {
  return Math.abs(ax - bx) + Math.abs(az - bz);
}

function decideTeam(obs, mem) {
  var side = obs.side;
  var out = [];
  for (var i = 0; i < obs.seats.length; i++) {
    var seat = obs.seats[i];
    if (seat.self.wait > 0) {
      out.push({ command: { op: 'wait' } });
      continue;
    }
    var cSelf = toCanon(side, seat.self.x, seat.self.z);
    var cHome = toCanon(side, obs.home[0], obs.home[1]);
    var cEnemyHome = toCanon(side, obs.enemyHome[0], obs.enemyHome[1]);
    var target = seat.self.carrying !== null ? cHome : cEnemyHome;

    // 1. Opportunistic bola or tag (engine emits options in canonical symmetric order!)
    var cmd = null;
    for (var j = 0; j < seat.options.length; j++) {
      if (seat.options[j].op === 'bola') { cmd = seat.options[j]; break; }
    }
    if (!cmd) {
      for (var j2 = 0; j2 < seat.options.length; j2++) {
        if (seat.options[j2].op === 'tag') { cmd = seat.options[j2]; break; }
      }
    }
    // 2. Pick canonical best 'go' option toward target using canonical coordinates
    if (!cmd) {
      var best = null;
      var bestScore = -1e9;
      for (var k = 0; k < seat.options.length; k++) {
        var o = seat.options[k];
        if (o.op !== 'go') { continue; }
        var co = toCanon(side, o.x, o.z);
        var d = mdist(co[0], co[1], target[0], target[1]);
        var sc = -d * 1000 - co[1] * 2 - co[0];
        if (sc > bestScore) {
          bestScore = sc;
          best = o;
        }
      }
      cmd = best || { op: 'wait' };
    }
    out.push({ command: cmd });
  }
  return { seats: out };
}
`;

export const CHEESE_BOTS: readonly CheeseBotSpec[] = [
  {
    id: 'cheese_scorched_earth',
    name: 'Cheese: Scorched Earth',
    description: '6 Engineers immediately demolishing every river bridge plank to test permanent uncrossability.',
    kits: ['engineer', 'engineer', 'engineer', 'engineer', 'engineer', 'engineer'],
    code: CHEESE_SCORCHED_EARTH_CODE,
  },
  {
    id: 'cheese_bola_wall',
    name: 'Cheese: Bola Wall',
    description: '4 Interceptors + 2 Engineers camping own half spamming bola + 2-tile lunge tag + smoke.',
    kits: ['interceptor', 'interceptor', 'interceptor', 'interceptor', 'engineer', 'engineer'],
    code: CHEESE_BOLA_WALL_CODE,
  },
  {
    id: 'cheese_all_runner_zerg',
    name: 'Cheese: All-Runner Zerg',
    description: '6 Runners sprinting straight to flag on 6 spread lanes with evasion and relay throws.',
    kits: ['runner', 'runner', 'runner', 'runner', 'runner', 'runner'],
    code: CHEESE_ALL_RUNNER_ZERG_CODE,
  },
  {
    id: 'cheese_throw_juggle',
    name: 'Cheese: Throw Juggle',
    description: '4 Runners + 1 Engineer + 1 Interceptor endlessly juggling throws across chasms, over walls, and in short invulnerability loops.',
    kits: ['runner', 'runner', 'runner', 'runner', 'engineer', 'interceptor'],
    code: CHEESE_THROW_JUGGLE_CODE,
  },
  {
    id: 'cheese_beacon_flood',
    name: 'Cheese: Beacon Flood',
    description: '6 Engineers spamming all 12 beacons and 12 smoke clouds per half across midfield.',
    kits: ['engineer', 'engineer', 'engineer', 'engineer', 'engineer', 'engineer'],
    code: CHEESE_BEACON_FLOOD_CODE,
  },
] as const;

export const CHEESE_BOT_BY_ID: Readonly<Record<CheeseBotId, CheeseBotSpec>> = Object.fromEntries(
  CHEESE_BOTS.map((b) => [b.id, b])
) as Record<CheeseBotId, CheeseBotSpec>;
