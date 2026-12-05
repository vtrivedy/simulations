// Minimal Banner Run v2 Starter Controller (~45 LOC)
// Known weaknesses: naive Manhattan pathing (stalls at chasm/dirt walls),
// zero gadget usage (no planks/beacons/smoke/bola/demo), zero relay throws/passes,
// and no specialized defensive roles.

function dist(ax, az, bx, bz) {
  return Math.abs(ax - bx) + Math.abs(az - bz);
}

function greedyMove(seat, tx, tz) {
  var opts = seat.options;
  var best = null;
  var bestD = 1e9;
  for (var i = 0; i < opts.length; i++) {
    var o = opts[i];
    if (o.op === 'go') {
      var d = dist(o.x, o.z, tx, tz);
      if (d < bestD) {
        bestD = d;
        best = o;
      }
    }
  }
  return best || { op: 'wait' };
}

function decideTeam(obs, mem) {
  var out = [];
  for (var i = 0; i < obs.seats.length; i++) {
    var seat = obs.seats[i];
    if (seat.self.wait > 0) {
      out.push({ command: { op: 'wait' } });
      continue;
    }
    // Tag if someone happens to be adjacent on our half
    var tagCmd = null;
    for (var j = 0; j < seat.options.length; j++) {
      if (seat.options[j].op === 'tag') {
        tagCmd = seat.options[j];
        break;
      }
    }
    if (tagCmd && i >= 4) {
      out.push({ command: tagCmd });
      continue;
    }
    var tx = seat.self.carrying !== null ? obs.home[0] : obs.enemyHome[0];
    var tz = seat.self.carrying !== null ? obs.home[1] : obs.enemyHome[1];
    out.push({ command: greedyMove(seat, tx, tz) });
  }
  return { seats: out, memory: mem || {} };
}
