// Minimal Banner Run v2 Starter Controller (Pure 4v4 Broken River)
// Intentionally minimal baseline (~48 LOC):
//   - Naive Manhattan pathing (stalls at the central river x=22..25 and dirt walls)
//   - Never repairs 1-plank bridge gaps or demolishes enemy bridges
//   - Never coordinates passes/throws, flank lanes, or dedicated defense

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
    var tagCmd = null;
    for (var j = 0; j < seat.options.length; j++) {
      if (seat.options[j].op === 'tag') {
        tagCmd = seat.options[j];
        break;
      }
    }
    if (tagCmd && i >= 2) {
      out.push({ command: tagCmd });
      continue;
    }
    var tx = seat.self.carrying !== null ? obs.home[0] : obs.enemyHome[0];
    var tz = seat.self.carrying !== null ? obs.home[1] : obs.enemyHome[1];
    out.push({ command: greedyMove(seat, tx, tz) });
  }
  return { seats: out, memory: mem || {} };
}
