import { DIRS_4, euclid, inBounds, tileIdx } from './pathfinding.ts';
import { SeededRng } from './rng.ts';
import {
  CACHE_INITIAL_STOCK,
  MAP_HEIGHT,
  MAP_WIDTH,
  RADIO_RADIUS_BASE,
  RADIO_RADIUS_RIDGE_RELAY,
} from './types.ts';
import type {
  BeaconDef,
  CacheDef,
  Coord,
  CrossingDef,
  GeneratedMap,
  LandmarkDef,
  OverlookDef,
  StormScheduleDef,
  SurgeScheduleDef,
  TerrainType,
} from './types.ts';

const LANDMARK_POOLS = {
  westBasin: ['Sunken Meadow', 'Alder Marsh', 'Reed Hollow', 'Mist Fen'],
  eastBasin: ['Copper Flats', 'Willow Basin', 'Silt Reach', 'Creek Flats'],
  westFork: ['West Fork', 'Pine Ford', 'Timber Bend', 'Moss Gorge'],
  eastFork: ['East Fork', 'Cedar Gorge', 'Shale Bend', 'Ochre Rapids'],
  centralRidge: ['Redstone Ridge', 'Hawk Spine', 'Sunstone Crest', 'Basalt Terrace'],
  northCrest: ['Glacier Crest', 'Crown Spire', 'Cloud Divide', 'Frost Saddle'],
} as const;

function makeValueNoise2D(rng: SeededRng, gridStep: number): (x: number, y: number) => number {
  const gw = Math.ceil(MAP_WIDTH / gridStep) + 2;
  const gh = Math.ceil(MAP_HEIGHT / gridStep) + 2;
  const vals: number[] = [];
  for (let i = 0; i < gw * gh; i++) vals.push(rng.next());

  const at = (gx: number, gy: number): number => vals[gy * gw + gx]!;
  return (x: number, y: number): number => {
    const fx = x / gridStep;
    const fy = y / gridStep;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const a = at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx;
    const b = at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx;
    return a * (1 - sy) + b * sy;
  };
}

function clampCoord(x: number, y: number, margin = 2): Coord {
  return {
    x: Math.max(margin, Math.min(MAP_WIDTH - 1 - margin, Math.round(x))),
    y: Math.max(margin, Math.min(MAP_HEIGHT - 1 - margin, Math.round(y))),
  };
}

function paintBlob(
  terrain: TerrainType[][],
  center: Coord,
  radius: number,
  target: TerrainType,
  rng: SeededRng,
  allowedMask: (t: TerrainType, x: number, y: number) => boolean,
  basinWave?: (0 | 1 | 2)[][],
  waveValue?: 0 | 1 | 2,
): void {
  const rCeil = Math.ceil(radius) + 1;
  for (let dy = -rCeil; dy <= rCeil; dy++) {
    for (let dx = -rCeil; dx <= rCeil; dx++) {
      const nx = center.x + dx;
      const ny = center.y + dy;
      if (!inBounds(nx, ny)) continue;
      const d = Math.hypot(dx, dy);
      const jitter = (rng.next() - 0.5) * 0.85;
      if (d + jitter <= radius && allowedMask(terrain[ny]![nx]!, nx, ny)) {
        terrain[ny]![nx] = target;
        if (basinWave && waveValue !== undefined) {
          basinWave[ny]![nx] = waveValue;
        }
      }
    }
  }
}

function tryGenerateMapOnce(seed: number, subSeed: number): GeneratedMap {
  const rng = new SeededRng((seed * 2654435761 + subSeed * 1013904223) >>> 0);
  const terrain: TerrainType[][] = Array.from({ length: MAP_HEIGHT }, () =>
    Array.from({ length: MAP_WIDTH }, () => 'meadow' as TerrainType),
  );
  const basinWave: (0 | 1 | 2)[][] = Array.from({ length: MAP_HEIGHT }, () =>
    Array.from({ length: MAP_WIDTH }, () => 0 as 0 | 1 | 2),
  );

  // 1. Organic pine woods cover via smooth 2D noise (~35% of valley)
  const noiseBig = makeValueNoise2D(rng, 7);
  const noiseFine = makeValueNoise2D(rng, 3);
  for (let y = 0; y < MAP_HEIGHT; y++) {
    for (let x = 0; x < MAP_WIDTH; x++) {
      const v = noiseBig(x, y) * 0.72 + noiseFine(x, y) * 0.28;
      if (v > 0.57) {
        terrain[y]![x] = 'woods';
      }
    }
  }

  const base: Coord = { x: 24, y: 42 };

  // 2. Inverted-Y Glacial River (North Stem + West Fork + East Fork)
  // Guarantees a complete east-west water barrier from x=0 to x=47!
  const confX = 23 + rng.int(0, 2); // 23..25
  const confY = 19 + rng.int(0, 2); // 19..21
  const northTopX = 22 + rng.int(0, 4); // 22..26
  const westEndY = 30 + rng.int(0, 2); // 30..32
  const eastEndY = 30 + rng.int(0, 2); // 30..32

  // Track exact river centerlines so Crossings align cleanly
  const northStemX = new Int32Array(confY + 1);
  let curX = northTopX;
  for (let y = 0; y <= confY; y++) {
    const targetX = northTopX + Math.round(((confX - northTopX) * y) / confY);
    if (y > 2 && y < confY - 1 && rng.next() < 0.28) {
      curX += rng.next() < 0.5 ? -1 : 1;
    }
    if (curX < targetX) curX += 1;
    else if (curX > targetX) curX -= 1;
    curX = Math.max(20, Math.min(27, curX));
    northStemX[y] = curX;
    // 2-tile-wide North Stem (x and x+1)
    terrain[y]![curX] = 'water';
    terrain[y]![curX + 1] = 'water';
    if (y > 0) {
      const prevX = northStemX[y - 1]!;
      if (prevX !== curX) {
        // Fill orthogonal elbow so no diagonal jump crosses the river
        const minE = Math.min(prevX, curX);
        const maxE = Math.max(prevX + 1, curX + 1);
        for (let ex = minE; ex <= maxE; ex++) {
          terrain[y]![ex] = 'water';
        }
      }
    }
  }

  // West Fork: x from confX down to 0
  const westForkY = new Int32Array(MAP_WIDTH);
  const westForkWidth = new Uint8Array(MAP_WIDTH);
  let wy = confY;
  for (let x = confX; x >= 0; x--) {
    const t = (confX - x) / confX;
    const idealY = Math.round(confY + (westEndY - confY) * Math.pow(t, 0.9));
    if (wy < idealY) wy += 1;
    else if (wy > idealY) wy -= 1;
    wy = Math.max(confY, Math.min(33, wy));
    westForkY[x] = wy;
    const thick = x >= 12 ? 2 : 1;
    westForkWidth[x] = thick;
    terrain[wy]![x] = 'water';
    if (thick === 2 && inBounds(x, wy + 1)) terrain[wy + 1]![x] = 'water';
    if (x < confX) {
      const prevY = westForkY[x + 1]!;
      if (prevY !== wy) {
        const minY = Math.min(prevY, wy);
        const maxY = Math.max(prevY + westForkWidth[x + 1]! - 1, wy + thick - 1);
        for (let ey = minY; ey <= maxY; ey++) {
          if (inBounds(x, ey)) terrain[ey]![x] = 'water';
        }
      }
    }
  }

  // East Fork: x from confX+1 up to 47
  const eastForkY = new Int32Array(MAP_WIDTH);
  const eastForkWidth = new Uint8Array(MAP_WIDTH);
  let ey = confY;
  for (let x = confX + 1; x < MAP_WIDTH; x++) {
    const t = (x - (confX + 1)) / (MAP_WIDTH - 1 - (confX + 1));
    const idealY = Math.round(confY + (eastEndY - confY) * Math.pow(t, 0.9));
    if (ey < idealY) ey += 1;
    else if (ey > idealY) ey -= 1;
    ey = Math.max(confY, Math.min(33, ey));
    eastForkY[x] = ey;
    const thick = x <= 35 ? 2 : 1;
    eastForkWidth[x] = thick;
    terrain[ey]![x] = 'water';
    if (thick === 2 && inBounds(x, ey + 1)) terrain[ey + 1]![x] = 'water';
    if (x > confX + 1) {
      const prevY = eastForkY[x - 1]!;
      if (prevY !== ey) {
        const minY = Math.min(prevY, ey);
        const maxY = Math.max(prevY + eastForkWidth[x - 1]! - 1, ey + thick - 1);
        for (let fy = minY; fy <= maxY; fy++) {
          if (inBounds(x, fy)) terrain[fy]![x] = 'water';
        }
      }
    }
  }

  // Upper West & East Mountain Streams (width = 1, high alpine streams north of y=12 gating NW/NE Summits S1 & S3)
  const westStreamEndX = 12 + rng.int(0, 1);
  const westStreamY = new Int32Array(MAP_WIDTH);
  let swy = 12 + rng.int(0, 1);
  const swWestY = 14 + rng.int(0, 1);
  for (let x = westStreamEndX; x >= 0; x--) {
    const t = (westStreamEndX - x) / westStreamEndX;
    const ideal = Math.round(12 + (swWestY - 12) * t);
    if (swy < ideal) swy += 1;
    else if (swy > ideal) swy -= 1;
    westStreamY[x] = swy;
    terrain[swy]![x] = 'water';
    if (x < westStreamEndX && westStreamY[x + 1]! !== swy) {
      terrain[westStreamY[x + 1]!]![x] = 'water';
    }
  }

  const eastStreamStartX = 35 - rng.int(0, 1);
  const eastStreamY = new Int32Array(MAP_WIDTH);
  let sey = 12 + rng.int(0, 1);
  const seEastY = 14 + rng.int(0, 1);
  for (let x = eastStreamStartX; x < MAP_WIDTH; x++) {
    const t = (x - eastStreamStartX) / (MAP_WIDTH - 1 - eastStreamStartX);
    const ideal = Math.round(12 + (seEastY - 12) * t);
    if (sey < ideal) sey += 1;
    else if (sey > ideal) sey -= 1;
    eastStreamY[x] = sey;
    terrain[sey]![x] = 'water';
    if (x > eastStreamStartX && eastStreamY[x - 1]! !== sey) {
      terrain[eastStreamY[x - 1]!]![x] = 'water';
    }
  }

  // 3. Organic Cliff Canyon Spurs (Elev 4) framing upper mountain passes
  const cliffSpurs: { x: number; y: number; r: number }[] = [
    { x: 14 + rng.int(-1, 1), y: 4 + rng.int(0, 1), r: 2.0 },
    { x: 15 + rng.int(-1, 1), y: 10 + rng.int(0, 1), r: 1.8 },
    { x: 33 + rng.int(-1, 1), y: 4 + rng.int(0, 1), r: 2.0 },
    { x: 32 + rng.int(-1, 1), y: 10 + rng.int(0, 1), r: 1.8 },
    { x: 2 + rng.int(0, 1), y: 2 + rng.int(0, 1), r: 2.2 },
    { x: 45 - rng.int(0, 1), y: 2 + rng.int(0, 1), r: 2.2 },
    { x: 18 + rng.int(-1, 1), y: 34 + rng.int(-1, 1), r: 1.5 },
    { x: 30 + rng.int(-1, 1), y: 34 + rng.int(-1, 1), r: 1.5 },
  ];
  for (const sp of cliffSpurs) {
    paintBlob(
      terrain,
      { x: sp.x, y: sp.y },
      sp.r,
      'cliff',
      rng,
      (t) => t !== 'water',
    );
  }

  // 4. Select exact 8 Marked Crossings (X1..X4 width=1 Fords, X5..X8 width=2 Main Crossings)
  // Helper: flatten a clean vertical crossing at column x (river flows E-W)
  const buildHorizontalRiverCrossing = (
    id: string,
    cx: number,
    width: 1 | 2,
    centerY: number,
  ): CrossingDef => {
    const waterTiles: Coord[] = [];
    // Clear 3-wide apron around crossing so abutments are strictly dry meadow & exact width holds
    for (let dy = -2; dy <= width + 1; dy++) {
      const ny = centerY + dy;
      if (!inBounds(cx, ny)) continue;
      if (dy >= 0 && dy < width) {
        terrain[ny]![cx] = 'water';
        waterTiles.push({ x: cx, y: ny });
      } else {
        // Ensure top/bottom abutments (dy = -1 and dy = width) are strictly dry meadow
        if (dy === -1 || dy === width) {
          terrain[ny]![cx] = 'meadow';
          basinWave[ny]![cx] = 0;
        }
      }
    }
    const abut0: Coord = { x: cx, y: centerY - 1 };
    const abut1: Coord = { x: cx, y: centerY + width };
    // Ensure immediate flanking passability on abutments
    for (const ab of [abut0, abut1]) {
      terrain[ab.y]![ab.x] = 'meadow';
      basinWave[ab.y]![ab.x] = 0;
      for (const dir of DIRS_4) {
        const ax = ab.x + dir.x;
        const ay = ab.y + dir.y;
        if (inBounds(ax, ay) && terrain[ay]![ax] === 'cliff') {
          terrain[ay]![ax] = 'meadow';
        }
      }
    }
    return { id, width, waterTiles, abutments: [abut0, abut1] };
  };

  // Helper: flatten a clean horizontal crossing at row y (river flows N-S)
  const buildVerticalRiverCrossing = (
    id: string,
    cy: number,
    width: 1 | 2,
    centerX: number,
  ): CrossingDef => {
    const waterTiles: Coord[] = [];
    for (let dx = -1; dx <= width; dx++) {
      const nx = centerX + dx;
      if (!inBounds(nx, cy)) continue;
      if (dx >= 0 && dx < width) {
        terrain[cy]![nx] = 'water';
        waterTiles.push({ x: nx, y: cy });
      } else {
        terrain[cy]![nx] = 'meadow';
        basinWave[cy]![nx] = 0;
      }
    }
    const abut0: Coord = { x: centerX - 1, y: cy };
    const abut1: Coord = { x: centerX + width, y: cy };
    for (const ab of [abut0, abut1]) {
      terrain[ab.y]![ab.x] = 'meadow';
      basinWave[ab.y]![ab.x] = 0;
      for (const dir of DIRS_4) {
        const ax = ab.x + dir.x;
        const ay = ab.y + dir.y;
        if (inBounds(ax, ay) && terrain[ay]![ax] === 'cliff') {
          terrain[ay]![ax] = 'meadow';
        }
      }
    }
    return { id, width, waterTiles, abutments: [abut0, abut1] };
  };

  const x1Col = 7 + rng.int(0, 2); // 7..9 (outer West Fork, width=1)
  const x2Col = 38 + rng.int(0, 2); // 38..40 (outer East Fork, width=1)
  const x3Col = 5 + rng.int(0, 2); // 5..7 (Upper West Stream, width=1)
  const x4Col = 40 + rng.int(0, 2); // 40..42 (Upper East Stream, width=1)
  const x5Col = 16 + rng.int(0, 2); // 16..18 (Inner West Fork, width=2)
  const x6Col = 29 + rng.int(0, 2); // 29..31 (Inner East Fork, width=2)
  const x7Row = 13 + rng.int(0, 1); // 13..14 (Mid North Stem, width=2)
  const x8Row = 6 + rng.int(0, 1); // 6..7 (Upper North Stem, width=2)

  // Ensure exact 1-tile water thickness at X1..X4 and exact 2-tile thickness at X5..X8
  const crossings: CrossingDef[] = [
    buildHorizontalRiverCrossing('X1', x1Col, 1, westForkY[x1Col]!),
    buildHorizontalRiverCrossing('X2', x2Col, 1, eastForkY[x2Col]!),
    buildHorizontalRiverCrossing('X3', x3Col, 1, westStreamY[x3Col]!),
    buildHorizontalRiverCrossing('X4', x4Col, 1, eastStreamY[x4Col]!),
    buildHorizontalRiverCrossing('X5', x5Col, 2, westForkY[x5Col]!),
    buildHorizontalRiverCrossing('X6', x6Col, 2, eastForkY[x6Col]!),
    buildVerticalRiverCrossing('X7', x7Row, 2, northStemX[x7Row]!),
    buildVerticalRiverCrossing('X8', x8Row, 2, northStemX[x8Row]!),
  ];

  // Collect protected coordinates (crossings + abutments + base apron)
  const protectedCoords = new Set<number>();
  const protect = (x: number, y: number, r = 0): void => {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (inBounds(x + dx, y + dy)) protectedCoords.add(tileIdx(x + dx, y + dy));
      }
    }
  };
  protect(base.x, base.y, 2);
  for (const c of crossings) {
    for (const wt of c.waterTiles) protect(wt.x, wt.y, 0);
    protect(c.abutments[0].x, c.abutments[0].y, 1);
    protect(c.abutments[1].x, c.abutments[1].y, 1);
  }

  // 5. Place 10 Ridge Overlooks (V1..V10) on a verified Base-rooted spanning ring (every hop <= 12)
  const placeOnDry = (idealX: number, idealY: number, jitterX = 1, jitterY = 1): Coord => {
    const cx = idealX + rng.int(-jitterX, jitterX);
    const cy = idealY + rng.int(-jitterY, jitterY);
    const c = clampCoord(cx, cy, 2);
    // Find nearest non-water, non-protected tile within radius 3
    for (let rad = 0; rad <= 3; rad++) {
      for (let dy = -rad; dy <= rad; dy++) {
        for (let dx = -rad; dx <= rad; dx++) {
          const nx = c.x + dx;
          const ny = c.y + dy;
          if (!inBounds(nx, ny)) continue;
          const t = terrain[ny]![nx]!;
          if (t !== 'water' && !protectedCoords.has(tileIdx(nx, ny))) {
            return { x: nx, y: ny };
          }
        }
      }
    }
    return c;
  };

  // V1..V10 anchor positions guarantee every wing & central ring hop <= 11.5 <= R_ridge(12)!
  const vRaw: { id: string; ix: number; iy: number }[] = [
    { id: 'V1', ix: 16, iy: 34 }, // SW Ridge (dist BASE 11.31, dist B3 ~10.3, dist V4 ~10.2..11.2)
    { id: 'V2', ix: 32, iy: 34 }, // SE Ridge (dist BASE 11.31, dist B4 ~10.3, dist V6 ~10.2..11.2)
    { id: 'V3', ix: 24, iy: 32 }, // Central South-Mid Ridge (dist BASE 10.0, dist V4/V6 <= 12)
    { id: 'V4', ix: 14, iy: 24 }, // Mid-West Ridge (dist V1 <= 11.2, dist V3 <= 12, dist V7 <= 10.4)
    { id: 'V5', ix: 24, iy: 23 }, // Central Confluence Shoulder (dist V3 9.0, V4 10.0, V6 10.0)
    { id: 'V6', ix: 34, iy: 24 }, // Mid-East Ridge (dist V2 <= 11.2, dist V3 <= 12, dist V9 <= 10.4)
    { id: 'V7', ix: 12, iy: 14 }, // Upper-West Ridge (dist V4 <= 10.4, reaches S1)
    { id: 'V8', ix: 22, iy: 13 }, // Upper-Center West Shoulder (dist V5 <= 10.5, V7 <= 10.2, V9 <= 11.2)
    { id: 'V9', ix: 33, iy: 14 }, // Upper-East Ridge (dist V6 <= 10.4, V8 <= 11.2, reaches S3)
    { id: 'V10', ix: 25, iy: 6 }, // Far North Crest (dist V8 <= 8.0, reaches S2 & links V7/V9)
  ];

  // Refine V4/V6/V8/V9 exact positions relative to river forks so they never land on water
  const overlooks: OverlookDef[] = vRaw.map((v) => {
    let targetY = v.iy;
    let targetX = v.ix;
    if (v.id === 'V4') {
      const rY = westForkY[targetX]!;
      targetY = Math.min(targetY, rY - 2);
      targetY = Math.max(24, targetY);
    } else if (v.id === 'V6') {
      const rY = eastForkY[targetX]!;
      targetY = Math.min(targetY, rY - 2);
      targetY = Math.max(24, targetY);
    } else if (v.id === 'V5') {
      targetY = Math.max(confY + 3, 23);
    } else if (v.id === 'V8') {
      targetX = northStemX[13]! - 2;
      targetY = 13;
    } else if (v.id === 'V9') {
      targetX = 33;
      targetY = 14;
    } else if (v.id === 'V10') {
      targetX = northStemX[6]! + 3;
      targetY = 6;
    }
    const pos = placeOnDry(targetX, targetY, v.id === 'V1' || v.id === 'V2' || v.id === 'V4' || v.id === 'V6' ? 0 : 1, 0);
    // Paint organic ridge terrace around each Overlook
    paintBlob(
      terrain,
      pos,
      2.1,
      'ridge',
      rng,
      (t, x, y) => t !== 'water' && !protectedCoords.has(tileIdx(x, y)),
    );
    terrain[pos.y]![pos.x] = 'ridge';
    basinWave[pos.y]![pos.x] = 0;
    protect(pos.x, pos.y, 1);
    return { id: v.id, x: pos.x, y: pos.y };
  });

  // 6. Paint Wave-1 & Wave-2 Floodplain Basins + Place 12 Beacons (B1..B9, S1..S3)
  // Helper to place a dry beacon cleanly
  const placeDryBeacon = (
    id: string,
    tier: 1 | 2 | 3,
    ix: number,
    iy: number,
    jx = 1,
    jy = 1,
  ): BeaconDef => {
    const pos = placeOnDry(ix, iy, jx, jy);
    if (terrain[pos.y]![pos.x] === 'cliff' || terrain[pos.y]![pos.x] === 'water') {
      terrain[pos.y]![pos.x] = 'meadow';
    }
    basinWave[pos.y]![pos.x] = 0;
    protect(pos.x, pos.y, 1);
    return { id, tier, x: pos.x, y: pos.y, basinWave: 0 };
  };

  // T1 Foothill Beacons (8 <= dist(BASE) <= 10 -> inside BASE radio range or 1 step away)
  const b1 = placeDryBeacon('B1', 1, 15, 41, 1, 1);
  const b2 = placeDryBeacon('B2', 1, 33, 41, 1, 1);

  // T2 Lower Basin Beacons (Wave 1, Surge #1 at R8; opposite wings dist >= 28, 14..22 from BASE)
  const b3Pos = placeOnDry(7, 39, 1, 1);
  const b4Pos = placeOnDry(41, 39, 1, 1);
  for (const [bp] of [[b3Pos], [b4Pos]] as const) {
    paintBlob(
      terrain,
      bp,
      3.1,
      'floodplain',
      rng,
      (t, x, y) => t !== 'water' && t !== 'ridge' && t !== 'cliff' && !protectedCoords.has(tileIdx(x, y)),
      basinWave,
      1,
    );
    terrain[bp.y]![bp.x] = 'floodplain';
    basinWave[bp.y]![bp.x] = 1;
    protect(bp.x, bp.y, 0);
  }
  const b3: BeaconDef = { id: 'B3', tier: 2, x: b3Pos.x, y: b3Pos.y, basinWave: 1 };
  const b4: BeaconDef = { id: 'B4', tier: 2, x: b4Pos.x, y: b4Pos.y, basinWave: 1 };

  // T2 Upper Basin Beacons (Wave 2, Surge #2 at R14; north of West & East Forks)
  const b5Pos = placeOnDry(16, 18, 1, 1);
  const b6Pos = placeOnDry(32, 18, 1, 1);
  for (const bp of [b5Pos, b6Pos]) {
    paintBlob(
      terrain,
      bp,
      2.6,
      'floodplain',
      rng,
      (t, x, y) => t !== 'water' && t !== 'ridge' && t !== 'cliff' && !protectedCoords.has(tileIdx(x, y)),
      basinWave,
      2,
    );
    terrain[bp.y]![bp.x] = 'floodplain';
    basinWave[bp.y]![bp.x] = 2;
    protect(bp.x, bp.y, 0);
  }
  const b5: BeaconDef = { id: 'B5', tier: 2, x: b5Pos.x, y: b5Pos.y, basinWave: 2 };
  const b6: BeaconDef = { id: 'B6', tier: 2, x: b6Pos.x, y: b6Pos.y, basinWave: 2 };

  // T2 Dry Mid-Valley Beacons (north of West/East Forks & confluence)
  const b7 = placeDryBeacon('B7', 2, 6, 23, 1, 1);
  const b8 = placeDryBeacon('B8', 2, northStemX[16]! + 3, 16, 1, 1);
  const b9 = placeDryBeacon('B9', 2, 42, 23, 1, 1);

  // T3 Summit Beacons (North High Plateau, dist >= 32 from BASE)
  const s1 = placeDryBeacon('S1', 3, 7, 7, 1, 1);
  const s2 = placeDryBeacon('S2', 3, 24, 3, 1, 1);
  const s3 = placeDryBeacon('S3', 3, 41, 7, 1, 1);
  // Give summits dramatic ridge pads
  for (const sb of [s1, s2, s3]) {
    terrain[sb.y]![sb.x] = 'ridge';
    basinWave[sb.y]![sb.x] = 0;
  }

  const beacons: BeaconDef[] = [b1, b2, b3, b4, b5, b6, b7, b8, b9, s1, s2, s3];

  // 7. Place 3 Frontier Supply Caches (C1 West, C2 Central, C3 East; 4 kits each)
  const c1Pos = placeOnDry(9, 25, 1, 1);
  const c2Pos = placeOnDry(24, 28, 1, 1);
  const c3Pos = placeOnDry(39, 25, 1, 1);
  const caches: CacheDef[] = [
    { id: 'C1', x: c1Pos.x, y: c1Pos.y, initialStock: CACHE_INITIAL_STOCK },
    { id: 'C2', x: c2Pos.x, y: c2Pos.y, initialStock: CACHE_INITIAL_STOCK },
    { id: 'C3', x: c3Pos.x, y: c3Pos.y, initialStock: CACHE_INITIAL_STOCK },
  ];
  for (const c of caches) {
    if (terrain[c.y]![c.x] === 'water' || terrain[c.y]![c.x] === 'cliff' || terrain[c.y]![c.x] === 'floodplain') {
      terrain[c.y]![c.x] = 'meadow';
      basinWave[c.y]![c.x] = 0;
    }
  }

  // 8. Re-assert Base Camp 3x3 dry meadow apron
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      terrain[base.y + dy]![base.x + dx] = 'meadow';
      basinWave[base.y + dy]![base.x + dx] = 0;
    }
  }

  // 9. Named Landmarks (6 subtle fading topo watermarks for overview zoom)
  const landmarks: LandmarkDef[] = [
    { id: 'L1', name: rng.pick(LANDMARK_POOLS.westBasin), x: 7, y: 38 },
    { id: 'L2', name: rng.pick(LANDMARK_POOLS.eastBasin), x: 40, y: 38 },
    { id: 'L3', name: rng.pick(LANDMARK_POOLS.westFork), x: 14, y: 27 },
    { id: 'L4', name: rng.pick(LANDMARK_POOLS.eastFork), x: 34, y: 27 },
    { id: 'L5', name: rng.pick(LANDMARK_POOLS.centralRidge), x: 24, y: 17 },
    { id: 'L6', name: rng.pick(LANDMARK_POOLS.northCrest), x: 24, y: 5 },
  ];

  // 10. Deterministic Surge & Storm Schedules
  const surges: SurgeScheduleDef[] = [
    { wave: 1, round: 8, sectorBands: ['A5–B6 (Lower West)', 'E5–F6 (Lower East)'] },
    { wave: 2, round: 14, sectorBands: ['B3–C3 (Upper West)', 'D3–E3 (Upper East)'] },
  ];

  // Storm #1 (R6): South Foothill Ridges (V1/V2/V3 belt — tests early relay resilience & repair!)
  const s1Min = 31 + rng.int(0, 2);
  // Storm #2 (R12): Mid-Valley River & Bridge belt (guaranteed >= 2 crossings & >= 2 overlooks!)
  const s2Min = 20 + rng.int(0, 3);
  // Storm #3 (R17): Upper Plateau & North Gorge (guaranteed >= 2 crossings & >= 2 overlooks!)
  const s3UseVertical = rng.next() < 0.35;
  const s3Corridor = s3UseVertical
    ? { axis: 'x' as const, min: 18 + rng.int(0, 3), max: 27 + rng.int(0, 3) }
    : { axis: 'y' as const, min: 6 + rng.int(0, 3), max: 15 + rng.int(0, 3) };
  // Enforce exact 10-tile width (`max - min + 1 === 10`)
  s3Corridor.max = s3Corridor.min + 9;

  const storms: StormScheduleDef[] = [
    {
      id: 'STORM_1',
      index: 1,
      telegraphRound: 4,
      strikeRound: 6,
      corridor: { axis: 'y', min: s1Min, max: s1Min + 9 },
    },
    {
      id: 'STORM_2',
      index: 2,
      telegraphRound: 10,
      strikeRound: 12,
      corridor: { axis: 'y', min: s2Min, max: s2Min + 9 },
    },
    {
      id: 'STORM_3',
      index: 3,
      telegraphRound: 15,
      strikeRound: 17,
      corridor: s3Corridor,
    },
  ];

  return {
    seed,
    effectiveSubSeed: subSeed,
    width: 48,
    height: 48,
    terrain,
    basinWave,
    base,
    landmarks,
    crossings,
    overlooks,
    beacons,
    caches,
    surges,
    storms,
  };
}

function floodFillPassable(
  map: GeneratedMap,
  start: Coord,
  allowedBridgeWidths: Set<1 | 2>,
  submergedWaves: Set<1 | 2>,
): Uint8Array {
  const bridged = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);
  for (const c of map.crossings) {
    if (allowedBridgeWidths.has(c.width)) {
      for (const wt of c.waterTiles) bridged[tileIdx(wt.x, wt.y)] = 1;
    }
  }
  const vis = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);
  const q: Coord[] = [start];
  vis[tileIdx(start.x, start.y)] = 1;

  while (q.length > 0) {
    const cur = q.shift()!;
    for (const dir of DIRS_4) {
      const nx = cur.x + dir.x;
      const ny = cur.y + dir.y;
      if (!inBounds(nx, ny)) continue;
      const nIdx = tileIdx(nx, ny);
      if (vis[nIdx] === 1) continue;
      const t = map.terrain[ny]![nx]!;
      const wave = map.basinWave[ny]![nx]!;
      const isBridged = bridged[nIdx] === 1;
      const isSubmerged = t === 'floodplain' && wave !== 0 && submergedWaves.has(wave);
      const passable = isBridged || (t !== 'water' && t !== 'cliff' && !isSubmerged);
      if (!passable) continue;
      vis[nIdx] = 1;
      q.push({ x: nx, y: ny });
    }
  }
  return vis;
}

export function inStormCorridor(coord: Coord, corridor: { axis: 'x' | 'y'; min: number; max: number }): boolean {
  const v = corridor.axis === 'x' ? coord.x : coord.y;
  return v >= corridor.min && v <= corridor.max;
}

export interface MapInvariantReport {
  valid: boolean;
  errors: string[];
}

/**
 * Verifies all 8 structural mapgen invariants from `docs/watershed-spec.md` Section 2.4.
 */
export function verifyMapInvariants(map: GeneratedMap): MapInvariantReport {
  const errors: string[] = [];

  // 1. Base 3x3 dry meadow apron
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (map.terrain[map.base.y + dy]?.[map.base.x + dx] !== 'meadow') {
        errors.push(`Base apron (${map.base.x + dx},${map.base.y + dy}) is not meadow`);
      }
    }
  }

  // 2. Entity counts
  if (map.crossings.length !== 8) errors.push(`Expected 8 crossings, got ${map.crossings.length}`);
  if (map.overlooks.length !== 10) errors.push(`Expected 10 overlooks, got ${map.overlooks.length}`);
  if (map.beacons.length !== 12) errors.push(`Expected 12 beacons, got ${map.beacons.length}`);
  if (map.caches.length !== 3) errors.push(`Expected 3 caches, got ${map.caches.length}`);

  // 3. Crossing integrity
  for (const c of map.crossings) {
    if (c.waterTiles.length !== c.width) {
      errors.push(`Crossing ${c.id} waterTiles length ${c.waterTiles.length} != width ${c.width}`);
    }
    for (const wt of c.waterTiles) {
      if (map.terrain[wt.y]![wt.x] !== 'water') {
        errors.push(`Crossing ${c.id} waterTile (${wt.x},${wt.y}) is ${map.terrain[wt.y]![wt.x]}`);
      }
    }
    for (const ab of c.abutments) {
      const t = map.terrain[ab.y]![ab.x]!;
      if (t === 'water' || t === 'cliff' || t === 'floodplain') {
        errors.push(`Crossing ${c.id} abutment (${ab.x},${ab.y}) is ${t}`);
      }
    }
  }

  // 4. B1/B2 Foothills & B3/B4 Surge-1 fairness
  const byId = new Map(map.beacons.map((b) => [b.id, b]));
  const b1 = byId.get('B1');
  const b2 = byId.get('B2');
  const b3 = byId.get('B3');
  const b4 = byId.get('B4');
  if (!b1 || !b2 || !b3 || !b4) {
    errors.push('Missing B1..B4');
  } else {
    for (const fb of [b1, b2]) {
      const d = euclid(map.base, fb);
      if (d < 8 || d > 12) errors.push(`${fb.id} dist ${d.toFixed(1)} outside [8, 12]`);
    }
    for (const lb of [b3, b4]) {
      const d = euclid(map.base, lb);
      if (d < 14 || d > 22) errors.push(`${lb.id} dist ${d.toFixed(1)} outside [14, 22]`);
      if (map.terrain[lb.y]![lb.x] !== 'floodplain' || map.basinWave[lb.y]![lb.x] !== 1) {
        errors.push(`${lb.id} not on Wave-1 floodplain`);
      }
    }
    const d34 = euclid(b3, b4);
    if (d34 < 28) errors.push(`dist(B3,B4)=${d34.toFixed(1)} < 28`);
  }

  // 5. Reachability invariants
  const reachNoBridge = floodFillPassable(map, map.base, new Set(), new Set());
  const reachFordOnly = floodFillPassable(map, map.base, new Set([1]), new Set());
  const reachAllBridges = floodFillPassable(map, map.base, new Set([1, 2]), new Set());
  const reachPostSurges = floodFillPassable(map, map.base, new Set([1, 2]), new Set([1, 2]));

  if (b1 && reachNoBridge[tileIdx(b1.x, b1.y)] === 0) errors.push('B1 unreachable without bridges');
  if (b2 && reachNoBridge[tileIdx(b2.x, b2.y)] === 0) errors.push('B2 unreachable without bridges');
  if (b3 && reachFordOnly[tileIdx(b3.x, b3.y)] === 0) errors.push('B3 unreachable with <= w=1 ford');
  if (b4 && reachFordOnly[tileIdx(b4.x, b4.y)] === 0) errors.push('B4 unreachable with <= w=1 ford');

  // Removing all crossings MUST disconnect S1, S2, S3 and >= 4 T2 beacons!
  let disconnectedT2 = 0;
  for (const b of map.beacons) {
    if (b.tier === 3 && reachNoBridge[tileIdx(b.x, b.y)] === 1) {
      errors.push(`Summit ${b.id} reachable without any bridges!`);
    }
    if (b.tier === 2 && reachNoBridge[tileIdx(b.x, b.y)] === 0) disconnectedT2 += 1;
    if (reachAllBridges[tileIdx(b.x, b.y)] === 0) {
      errors.push(`Beacon ${b.id} unreachable even with all bridges`);
    }
    if (b.basinWave === 0 && reachPostSurges[tileIdx(b.x, b.y)] === 0) {
      errors.push(`Dry beacon ${b.id} unreachable after surges`);
    }
  }
  if (disconnectedT2 < 4) errors.push(`Only ${disconnectedT2} T2 beacons gated behind rivers (<4)`);

  for (const v of map.overlooks) {
    if (map.terrain[v.y]![v.x] !== 'ridge') errors.push(`Overlook ${v.id} not on ridge`);
    if (reachPostSurges[tileIdx(v.x, v.y)] === 0) errors.push(`Overlook ${v.id} unreachable post-surge`);
  }
  for (const c of map.caches) {
    if (reachPostSurges[tileIdx(c.x, c.y)] === 0) errors.push(`Cache ${c.id} unreachable post-surge`);
  }

  // 6. Verified Radio-Mesh Solvability via {BASE} U {V1..V10}
  const nodes = [
    { id: 'BASE', x: map.base.x, y: map.base.y, r: RADIO_RADIUS_BASE },
    ...map.overlooks.map((v) => ({ id: v.id, x: v.x, y: v.y, r: RADIO_RADIUS_RIDGE_RELAY })),
  ];
  const meshVis = new Set<string>(['BASE']);
  const mq = [nodes[0]!];
  while (mq.length > 0) {
    const cur = mq.shift()!;
    for (const nxt of nodes) {
      if (meshVis.has(nxt.id)) continue;
      if (euclid(cur, nxt) <= Math.max(cur.r, nxt.r) + 1e-9) {
        meshVis.add(nxt.id);
        mq.push(nxt);
      }
    }
  }
  if (meshVis.size !== nodes.length) {
    errors.push(`Overlook radio mesh disconnected: reached ${meshVis.size}/${nodes.length}`);
  }
  // Guarantee independent West (BASE->V1->V4->V7), East (BASE->V2->V6->V9), and Central (BASE->V3->V5->V8->V10) backbones!
  const ovMap = new Map(nodes.map((n) => [n.id, n]));
  const requiredHops: [string, string][] = [
    ['BASE', 'V1'], ['V1', 'V4'], ['V4', 'V7'],
    ['BASE', 'V2'], ['V2', 'V6'], ['V6', 'V9'],
    ['BASE', 'V3'], ['V3', 'V5'], ['V5', 'V8'], ['V8', 'V10'],
  ];
  for (const [uId, vId] of requiredHops) {
    const u = ovMap.get(uId);
    const v = ovMap.get(vId);
    if (!u || !v || euclid(u, v) > Math.max(u.r, v.r) + 1e-9) {
      errors.push(`Backbone hop ${uId}-${vId} exceeds radio range`);
    }
  }
  for (const b of map.beacons) {
    const covered = nodes.some((n) => meshVis.has(n.id) && euclid(b, n) <= n.r + 1e-9);
    if (!covered) errors.push(`Beacon ${b.id} not covered by Base+Overlook mesh`);
  }

  // 7. Summit separation
  const summits = map.beacons.filter((b) => b.tier === 3);
  for (const s of summits) {
    const d = euclid(map.base, s);
    if (d < 32) errors.push(`Summit ${s.id} dist from Base ${d.toFixed(1)} < 32`);
  }
  for (let i = 0; i < summits.length; i++) {
    for (let j = i + 1; j < summits.length; j++) {
      const d = euclid(summits[i]!, summits[j]!);
      if (d < 14) errors.push(`Summits ${summits[i]!.id}/${summits[j]!.id} dist ${d.toFixed(1)} < 14`);
    }
  }

  // 8. Storm #2 & #3 corridor intersection guarantees
  for (const st of map.storms) {
    if (st.corridor.max - st.corridor.min + 1 !== 10) {
      errors.push(`${st.id} corridor width != 10`);
    }
    if (st.index === 2 || st.index === 3) {
      const hitCrossings = map.crossings.filter((c) =>
        c.waterTiles.some((wt) => inStormCorridor(wt, st.corridor)),
      ).length;
      const hitOverlooks = map.overlooks.filter((v) => inStormCorridor(v, st.corridor)).length;
      if (hitCrossings < 2) errors.push(`${st.id} hits only ${hitCrossings} crossings (<2)`);
      if (hitOverlooks < 2) errors.push(`${st.id} hits only ${hitOverlooks} overlooks (<2)`);
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Generates a verified procedural 48x48 WATERSHED valley for the given seed.
 * Deterministically retries sub-seeds if any structural invariant ever fails.
 */
export function generateWatershedMap(seed: number): GeneratedMap {
  let lastErrors: string[] = [];
  for (let sub = 0; sub < 64; sub++) {
    const map = tryGenerateMapOnce(seed, sub);
    const report = verifyMapInvariants(map);
    if (report.valid) return map;
    lastErrors = report.errors;
  }
  throw new Error(
    `Failed to generate valid WATERSHED map for seed=${seed} after 64 sub-seeds: ${lastErrors.join('; ')}`,
  );
}
