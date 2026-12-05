// Banner Run v2 — Pure 4v4 Broken River Reference Oracle Controller
// Uniform 4v4 Pure Rules: speed=4, carrySpeed=3, vision=10, throwRange=6, tagRange=1,
// 1-HP universal own-half tagging, regenerating planks & demos, 0 bridges at tick 0.
// Strictly sandbox-safe: braced loops, deterministic integer hash, zero forbidden globals.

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

function makeMem(period) {
  return {
    p: period,
    br: [],
    gaps: [],
    pd: [999, 999, 999, 999],
    st: [0, 0, 0, 0],
    dz: [0, 0, 0, 0],
    du: [0, 0, 0, 0]
  };
}

function hasVal(arr, v) {
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] === v) { return true; }
  }
  return false;
}

function removeVal(arr, v) {
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] !== v) { out.push(arr[i]); }
  }
  return out;
}

function scanRiver(obs, mem) {
  var tmap = buildTileMap(obs.visibleTiles);
  var lanes = [4, 11, 12, 19];
  for (var li = 0; li < lanes.length; li++) {
    var z = lanes[li];
    var planks = 0;
    var voids = 0;
    var vx = -1;
    for (var x = 22; x <= 25; x++) {
      var t = tmap[z * 48 + x];
      if (!t) { continue; }
      if (t.kind === 'plank') { planks++; }
      else if (t.kind === 'void') { voids++; vx = x; }
    }
    if (planks === 4) {
      if (!hasVal(mem.br, z)) { mem.br.push(z); }
      var ng = [];
      for (var gi = 0; gi < mem.gaps.length; gi++) {
        if (mem.gaps[gi][1] !== z) { ng.push(mem.gaps[gi]); }
      }
      mem.gaps = ng;
    } else if (voids >= 1) {
      mem.br = removeVal(mem.br, z);
      if (planks === 3 && voids === 1) {
        var found = false;
        for (var g2 = 0; g2 < mem.gaps.length; g2++) {
          if (mem.gaps[g2][0] === vx && mem.gaps[g2][1] === z) { found = true; break; }
        }
        if (!found) { mem.gaps.push([vx, z]); }
      }
    }
  }
  return tmap;
}

function chooseBridgeZ(sz, tz, mem, preferredZ) {
  var cands = mem.br.length > 0 ? mem.br : [11, 12, 4, 19];
  var bestZ = cands[0];
  var bestCost = 1e9;
  for (var i = 0; i < cands.length; i++) {
    var cz = cands[i];
    var cost = Math.abs(sz - cz) * 1.15 + Math.abs(tz - cz) * 0.65;
    if (preferredZ !== null && preferredZ !== undefined) {
      cost += Math.abs(cz - preferredZ) * 0.45;
    }
    if (cost < bestCost) {
      bestCost = cost;
      bestZ = cz;
    }
  }
  return bestZ;
}

function updateStall(slot, sx, sz, gx, gz, mem, beat) {
  var d = mdist(sx, sz, gx, gz);
  if (d >= mem.pd[slot] - 1 && d > 2) {
    mem.st[slot]++;
  } else {
    mem.st[slot] = 0;
  }
  mem.pd[slot] = d;
  if (mem.st[slot] >= 2) {
    mem.st[slot] = 0;
    var delta = ((slot + beat) % 2 === 0) ? -5 : 5;
    var nz = sz + delta;
    if (nz < 2) { nz = Math.min(21, sz + 6); }
    if (nz > 21) { nz = Math.max(2, sz - 6); }
    mem.dz[slot] = nz;
    mem.du[slot] = beat + 2;
  }
}

function routeTo(sx, sz, tx, tz, mem, preferredZ, slot, beat) {
  if (beat < mem.du[slot]) {
    if (Math.abs(sz - mem.dz[slot]) <= 1) {
      mem.du[slot] = 0;
    } else {
      return [sx, mem.dz[slot]];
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

function pickGo(seat, tx, tz, tmap, enemies, avoidR, allowDig) {
  var sx = seat.self.x;
  var sz = seat.self.z;
  var opts = seat.options;
  var curD = mdist(sx, sz, tx, tz);
  var onEnemyHalf = !ownHalf(seat.self.side, sx);
  var best = null;
  var bestScore = -1e9;
  var bestD = 999;

  for (var i = 0; i < opts.length; i++) {
    var o = opts[i];
    if (o.op !== 'go') { continue; }
    var d = mdist(o.x, o.z, tx, tz);
    if (d < bestD) { bestD = d; }
    var sc = (curD - d) * 18 - d * 0.55 + mdist(sx, sz, o.x, o.z) * 0.15;
    var t = tmap[o.z * 48 + o.x];
    if (t && t.kind === 'plank') { sc += 1.2; }
    if (enemies && avoidR > 0 && onEnemyHalf) {
      for (var j = 0; j < enemies.length; j++) {
        var ed = mdist(o.x, o.z, enemies[j].x, enemies[j].z);
        if (ed <= avoidR) {
          sc -= (avoidR + 1 - ed) * 18;
        }
      }
    }
    if (sc > bestScore) {
      bestScore = sc;
      best = o;
    }
  }

  if (allowDig && curD >= 2 && bestD >= curD - 1) {
    var wantX = tx > sx ? 1 : (tx < sx ? -1 : 0);
    var wantZ = tz > sz ? 1 : (tz < sz ? -1 : 0);
    for (var k = 0; k < opts.length; k++) {
      var dOpt = opts[k];
      if (dOpt.op !== 'dig') { continue; }
      if ((wantX !== 0 && dOpt.x === sx + wantX && dOpt.z === sz) ||
          (wantZ !== 0 && dOpt.z === sz + wantZ && dOpt.x === sx)) {
        return dOpt;
      }
    }
  }

  if (best) { return best; }
  return { op: 'wait' };
}

function findPlaceBridgeOpt(seat, preferZ) {
  var opts = seat.options;
  var best = null;
  var bestScore = -1e9;
  for (var i = 0; i < opts.length; i++) {
    var o = opts[i];
    if (o.op !== 'place') { continue; }
    if (o.x < 22 || o.x > 25) { continue; }
    var sc = 0;
    if (o.z === 4 || o.z === 11 || o.z === 12 || o.z === 19) { sc += 60; }
    if (preferZ !== null && preferZ !== undefined) {
      sc -= Math.abs(o.z - preferZ) * 4;
    }
    if (sc > bestScore) {
      bestScore = sc;
      best = o;
    }
  }
  return best;
}

function findTagOpt(seat, enemies) {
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
    var sc = 40 - d * 5 + (en.carrying !== null ? 100 : 0);
    if (sc > bestScore) {
      bestScore = sc;
      best = o;
    }
  }
  return best;
}

function findBestThrow(seat, home, teammates, enemies) {
  var opts = seat.options;
  var sx = seat.self.x;
  var sz = seat.self.z;
  var curD = mdist(sx, sz, home[0], home[1]);
  if (curD <= seat.self.effectiveSpeed) { return null; }

  var threatened = false;
  for (var e0 = 0; e0 < enemies.length; e0++) {
    if (mdist(sx, sz, enemies[e0].x, enemies[e0].z) <= 5) { threatened = true; break; }
  }

  var best = null;
  var bestMate = -1;
  var bestScore = -1e9;
  for (var i = 0; i < opts.length; i++) {
    var o = opts[i];
    if (o.op !== 'throw') { continue; }
    var dHome = mdist(o.x, o.z, home[0], home[1]);
    var adv = curD - dHome;
    var crosses = (sx >= 24 && o.x <= 22) || (sx <= 23 && o.x >= 25);
    var minAdv = (threatened || crosses) ? 3 : 4;
    if (adv < minAdv) { continue; }

    var minEn = 99;
    for (var e = 0; e < enemies.length; e++) {
      var ed = mdist(o.x, o.z, enemies[e].x, enemies[e].z);
      if (ed < minEn) { minEn = ed; }
    }
    if (minEn <= 2) { continue; }

    var mateBonus = -999;
    var chosenMate = -1;
    for (var m = 0; m < teammates.length; m++) {
      var mt = teammates[m];
      if (mt.id === seat.id || mt.carrying !== null) { continue; }
      var md = mdist(o.x, o.z, mt.x, mt.z);
      if (md <= 3) {
        var b = 80 - md * 18 + (md === 0 ? 25 : 0);
        if (b > mateBonus) {
          mateBonus = b;
          chosenMate = mt.id;
        }
      }
    }
    if (chosenMate === -1) { continue; }

    var sc = adv * 11 + mateBonus + (crosses ? 45 : 0) + Math.min(minEn, 8) * 2 + (threatened ? 28 : 0);
    if (sc > bestScore) {
      bestScore = sc;
      best = o;
      bestMate = chosenMate;
    }
  }
  return best ? { cmd: best, mateId: bestMate } : null;
}

function findBestPass(seat, home, teammates) {
  var opts = seat.options;
  var curD = mdist(seat.self.x, seat.self.z, home[0], home[1]);
  if (curD <= seat.self.effectiveSpeed) { return null; }
  var best = null;
  var bestAdv = 0;
  for (var i = 0; i < opts.length; i++) {
    var o = opts[i];
    if (o.op !== 'pass') { continue; }
    for (var m = 0; m < teammates.length; m++) {
      if (teammates[m].id === o.target) {
        var adv = curD - mdist(teammates[m].x, teammates[m].z, home[0], home[1]);
        if (adv >= 1 && adv > bestAdv) {
          bestAdv = adv;
          best = o;
        }
        break;
      }
    }
  }
  return best;
}

function decideTeam(obs, rawMem) {
  var mem = (rawMem && typeof rawMem === 'object' && rawMem.p === obs.period) ? rawMem : makeMem(obs.period);
  var tmap = scanRiver(obs, mem);

  var enemies = [];
  var teammates = [];
  var friendlyCarrier = null;
  var enemyCarrier = null;
  for (var p = 0; p < obs.visiblePlayers.length; p++) {
    var pl = obs.visiblePlayers[p];
    if (pl.team === obs.team) {
      teammates.push(pl);
      if (pl.carrying !== null) { friendlyCarrier = pl; }
    } else {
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

  var dirSign = obs.side === 0 ? 1 : -1;
  var homeX = obs.home[0];
  var homeZ = obs.home[1];
  var eHomeX = obs.enemyHome[0];
  var eHomeZ = obs.enemyHome[1];

  var ownFlagLoose = ownFlag && ownFlag.carrier === null && (ownFlag.x !== ownFlag.home[0] || ownFlag.z !== ownFlag.home[1]);
  var enemyFlagLoose = enemyFlag && enemyFlag.carrier === null && (enemyFlag.x !== enemyFlag.home[0] || enemyFlag.z !== enemyFlag.home[1]);

  var intruders = [];
  for (var e = 0; e < enemies.length; e++) {
    if (ownHalf(obs.side, enemies[e].x)) { intruders.push(enemies[e]); }
  }

  var primaryLaneZ = obs.side === 0 ? 11 : 12;
  var flankLaneZ = obs.side === 0 ? 4 : 19;
  var altLaneZ = obs.side === 0 ? 19 : 4;

  var out = new Array(obs.seats.length);
  var catchAssign = null;
  var passReceiver = -1;

  // PASS 1: Carrier acts first (throw / pass / repair-if-stuck / sprint home)
  for (var ci = 0; ci < obs.seats.length; ci++) {
    var cSeat = obs.seats[ci];
    if (cSeat.self.wait > 0 || cSeat.self.carrying === null) { continue; }
    var csx = cSeat.self.x;
    var csz = cSeat.self.z;
    var cCmd = null;

    var th = findBestThrow(cSeat, obs.home, teammates, enemies);
    if (th) {
      cCmd = th.cmd;
      catchAssign = [th.cmd.x, th.cmd.z, th.mateId];
    }
    if (!cCmd) {
      var ps = findBestPass(cSeat, obs.home, teammates);
      if (ps) {
        cCmd = ps;
        passReceiver = ps.target;
      }
    }
    if (!cCmd && cSeat.self.planks > 0 && mem.br.length === 0) {
      cCmd = findPlaceBridgeOpt(cSeat, csz);
    }
    if (!cCmd) {
      updateStall(ci, csx, csz, homeX, homeZ, mem, obs.beat);
      var rtC = routeTo(csx, csz, homeX, homeZ, mem, primaryLaneZ, ci, obs.beat);
      cCmd = pickGo(cSeat, rtC[0], rtC[1], tmap, enemies, 2, true);
    }
    out[ci] = { command: cCmd };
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

    if (catchAssign && catchAssign[2] === seat.id) {
      if (sx === catchAssign[0] && sz === catchAssign[1]) {
        cmd = { op: 'wait' };
      } else {
        cmd = pickGo(seat, catchAssign[0], catchAssign[1], tmap, null, 0, false);
      }
      out[i] = { command: cmd };
      continue;
    }

    if (passReceiver === seat.id) {
      var rPass = routeTo(sx, sz, homeX, homeZ, mem, sz, i, obs.beat);
      cmd = pickGo(seat, rPass[0], rPass[1], tmap, enemies, 2, true);
      out[i] = { command: cmd };
      continue;
    }

    // Opportunistic universal tag for any seat on our own half
    var immTag = findTagOpt(seat, enemies);
    if (immTag) {
      for (var te = 0; te < enemies.length; te++) {
        if (enemies[te].id === immTag.target) {
          var td = mdist(sx, sz, enemies[te].x, enemies[te].z);
          if (enemies[te].carrying !== null || i === 3 || td <= 3) {
            cmd = immTag;
          }
          break;
        }
      }
    }

    // Seat 3: Dedicated defender / bridgehead sweeper / flag recoverer
    if (!cmd && i === 3) {
      if (ownFlagLoose) {
        updateStall(i, sx, sz, ownFlag.x, ownFlag.z, mem, obs.beat);
        var rf = routeTo(sx, sz, ownFlag.x, ownFlag.z, mem, ownFlag.z, i, obs.beat);
        cmd = pickGo(seat, rf[0], rf[1], tmap, null, 0, true);
      } else if (enemyCarrier && ownHalf(obs.side, enemyCarrier.x)) {
        updateStall(i, sx, sz, enemyCarrier.x, enemyCarrier.z, mem, obs.beat);
        cmd = pickGo(seat, enemyCarrier.x, enemyCarrier.z, tmap, null, 0, true);
      } else if (intruders.length > 0) {
        var nearIn = intruders[0];
        var bestInD = mdist(homeX, homeZ, nearIn.x, nearIn.z);
        for (var ii = 1; ii < intruders.length; ii++) {
          var id2 = mdist(homeX, homeZ, intruders[ii].x, intruders[ii].z);
          if (id2 < bestInD) { bestInD = id2; nearIn = intruders[ii]; }
        }
        updateStall(i, sx, sz, nearIn.x, nearIn.z, mem, obs.beat);
        cmd = pickGo(seat, nearIn.x, nearIn.z, tmap, null, 0, true);
      } else {
        var gx = obs.side === 0 ? 19 : 28;
        var gz = (obs.beat % 14 < 7) ? 11 : 12;
        if (enemyCarrier) {
          gx = homeX + dirSign * 4;
          gz = enemyCarrier.z;
        }
        updateStall(i, sx, sz, gx, gz, mem, obs.beat);
        cmd = pickGo(seat, gx, gz, tmap, null, 0, true);
      }
      out[i] = { command: cmd };
      continue;
    }

    // Bridge sabotage behind escaping carrier
    if (!cmd && friendlyCarrier && ownHalf(obs.side, friendlyCarrier.x) && seat.self.demos > 0) {
      for (var di = 0; di < seat.options.length; di++) {
        var dOpt = seat.options[di];
        if (dOpt.op === 'demo' && dOpt.x >= 22 && dOpt.x <= 25) {
          for (var ej = 0; ej < enemies.length; ej++) {
            if (mdist(enemies[ej].x, enemies[ej].z, dOpt.x, dOpt.z) <= 4) {
              cmd = dOpt;
              break;
            }
          }
          if (cmd) { break; }
        }
      }
    }

    // Bridge construction: open our near-gap flank + center
    var assignedLaneZ = i === 0 ? flankLaneZ : (i === 1 ? primaryLaneZ : altLaneZ);
    if (!cmd && seat.self.planks > 0) {
      var needBridge = mem.br.length === 0 || (i <= 1 && !hasVal(mem.br, assignedLaneZ));
      if (needBridge) {
        var plOpt = findPlaceBridgeOpt(seat, assignedLaneZ);
        if (plOpt) {
          cmd = plOpt;
        } else if (mem.br.length === 0 || (i === 0 && !hasVal(mem.br, flankLaneZ) && obs.beat < 12) || (i === 1 && !hasVal(mem.br, primaryLaneZ) && obs.beat < 12)) {
          var appX = (assignedLaneZ === 4 || assignedLaneZ === 11) ? 23 : 24;
          if (obs.side === 0 && appX === 24) { appX = 22; }
          if (obs.side === 1 && appX === 23) { appX = 25; }
          updateStall(i, sx, sz, appX, assignedLaneZ, mem, obs.beat);
          cmd = pickGo(seat, appX, assignedLaneZ, tmap, null, 0, true);
        }
      }
    }

    // Recover loose enemy flag immediately
    if (!cmd && enemyFlagLoose) {
      updateStall(i, sx, sz, enemyFlag.x, enemyFlag.z, mem, obs.beat);
      var rLoose = routeTo(sx, sz, enemyFlag.x, enemyFlag.z, mem, enemyFlag.z, i, obs.beat);
      cmd = pickGo(seat, rLoose[0], rLoose[1], tmap, null, 0, true);
    }

    // Relay positioning when teammate carries flag
    if (!cmd && friendlyCarrier && friendlyCarrier.id !== seat.id) {
      var relStep = i === 2 ? 5 : 6;
      var rx = Math.max(10, Math.min(37, friendlyCarrier.x - dirSign * relStep));
      if (rx >= 22 && rx <= 25) { rx = obs.side === 0 ? 21 : 26; }
      var rz = Math.max(3, Math.min(20, friendlyCarrier.z));
      updateStall(i, sx, sz, rx, rz, mem, obs.beat);
      var rRel = routeTo(sx, sz, rx, rz, mem, rz, i, obs.beat);
      cmd = pickGo(seat, rRel[0], rRel[1], tmap, enemies, 2, true);
    }

    // Seat 2 helps intercept enemy carrier on our half
    if (!cmd && i === 2 && enemyCarrier && ownHalf(obs.side, enemyCarrier.x)) {
      updateStall(i, sx, sz, enemyCarrier.x, enemyCarrier.z, mem, obs.beat);
      cmd = pickGo(seat, enemyCarrier.x, enemyCarrier.z, tmap, null, 0, true);
    }

    // Attack enemy flag via distinct lanes
    if (!cmd) {
      var tgtX = enemyFlag && enemyFlag.carrier === null ? enemyFlag.x : eHomeX;
      var tgtZ = enemyFlag && enemyFlag.carrier === null ? enemyFlag.z : eHomeZ;
      updateStall(i, sx, sz, tgtX, tgtZ, mem, obs.beat);
      var rAtt = routeTo(sx, sz, tgtX, tgtZ, mem, assignedLaneZ, i, obs.beat);
      cmd = pickGo(seat, rAtt[0], rAtt[1], tmap, enemies, 2, true);
    }

    out[i] = { command: cmd };
  }

  return { seats: out, memory: mem };
}
