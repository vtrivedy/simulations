import {
  BIOMES,
  SAND,
  WATER_DEEP,
  WATER_MID,
  WATER_SHALLOW,
  makeRng,
  hashString,
  type Biome,
  type RGB
} from './theme';
import {
  drawCactus,
  drawCityBlock,
  drawContainerStack,
  drawHouse,
  drawPine,
  drawRock,
  drawRoundTree,
  isoBox
} from './sprites';
import type { ReplaySession } from './types';

export interface TerrainSite {
  id: string;
  regionIdx: number;
  x: number;
  y: number;
  weight: number;
}

export interface TerrainInput {
  session: ReplaySession;
  w: number;
  h: number;
  dpr: number;
  /** World-pixel positions of nodes (zoom 1, pan 0) */
  nodePos: Map<string, { x: number; y: number }>;
  /** World-pixel road/line segments for decoration exclusion */
  segments: Array<[number, number, number, number]>;
}

export interface TerrainResult {
  canvas: HTMLCanvasElement;
  key: string;
  w: number;
  h: number;
  /** Low-res land lookup */
  landAt: (x: number, y: number) => number;
  /** Random coastal water points for animated sparkles / boats */
  waterSpots: Array<{ x: number; y: number; phase: number }>;
}

const BIOME_ORDER: Biome[] = ['coast', 'hills', 'plains', 'desert', 'metro', 'port'];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function vnoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}

function fbm(x: number, y: number, seed: number): number {
  return vnoise(x, y, seed) * 0.55 + vnoise(x * 2.1, y * 2.1, seed + 7) * 0.3 + vnoise(x * 4.3, y * 4.3, seed + 13) * 0.15;
}

function distToSeg(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function buildTerrain(input: TerrainInput): TerrainResult {
  const { session, w, h, dpr, nodePos, segments } = input;
  const seed = hashString(session.id) % 997;
  const unit = Math.max(0.8, Math.min(1.35, Math.min(w, h) / 760));

  const regionIdx = new Map<string, number>();
  session.operators.forEach((op, i) => regionIdx.set(op.id, i));
  const nReg = Math.max(1, session.operators.length);

  const sites: TerrainSite[] = [];
  for (const n of session.nodes) {
    const p = nodePos.get(n.id);
    if (!p) continue;
    sites.push({
      id: n.id,
      regionIdx: regionIdx.get(n.operatorId) ?? 0,
      x: p.x,
      y: p.y,
      weight: n.kind === 'hub' ? 1.18 : 1.0
    });
  }

  const SCALE = 0.7;
  const gw = Math.max(8, Math.ceil(w * SCALE));
  const gh = Math.max(8, Math.ceil(h * SCALE));
  const sigma = 0.088 * Math.min(w, h);
  const inv2s2 = 1 / (2 * sigma * sigma);
  const cutoff2 = (3.4 * sigma) * (3.4 * sigma);
  const thr = 0.35;

  const F = new Float32Array(gw * gh);
  const R = new Float32Array(gw * gh * nReg);
  const arg = new Uint8Array(gw * gh);

  // Pass 1: metaball height field + per-region influence
  for (let gy = 0; gy < gh; gy++) {
    const py = gy / SCALE;
    for (let gx = 0; gx < gw; gx++) {
      const px = gx / SCALE;
      const idx = gy * gw + gx;
      let total = 0;
      const base = idx * nReg;
      for (const s of sites) {
        const dx = px - s.x;
        const dy = py - s.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > cutoff2) continue;
        const f = s.weight * Math.exp(-d2 * inv2s2);
        R[base + s.regionIdx] += f;
        total += f;
      }
      const n = fbm(px * 0.011, py * 0.011, seed);
      total += (n - 0.5) * 0.2;
      F[idx] = total;
      let best = 0;
      let bv = -1;
      for (let r = 0; r < nReg; r++) {
        if (R[base + r] > bv) {
          bv = R[base + r];
          best = r;
        }
      }
      arg[idx] = best;
    }
  }

  // Pass 2: colour
  const small = document.createElement('canvas');
  small.width = gw;
  small.height = gh;
  const sctx = small.getContext('2d')!;
  const img = sctx.createImageData(gw, gh);
  const data = img.data;

  const biomeLow: RGB[] = [];
  const biomeHigh: RGB[] = [];
  for (let r = 0; r < nReg; r++) {
    const b = session.operators[r]?.biome ?? BIOME_ORDER[r % BIOME_ORDER.length];
    biomeLow.push(BIOMES[b].low);
    biomeHigh.push(BIOMES[b].high);
  }

  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const idx = gy * gw + gx;
      const f = F[idx];
      const inland = f - thr;
      const px = gx / SCALE;
      const py = gy / SCALE;

      // --- water ---
      const depth = Math.max(0, Math.min(1, f / thr));
      let wr: number;
      let wg: number;
      let wb: number;
      if (depth < 0.55) {
        const t = depth / 0.55;
        wr = lerp(WATER_DEEP[0], WATER_MID[0], t);
        wg = lerp(WATER_DEEP[1], WATER_MID[1], t);
        wb = lerp(WATER_DEEP[2], WATER_MID[2], t);
      } else {
        const t = smoothstep(0.55, 1.0, depth);
        wr = lerp(WATER_MID[0], WATER_SHALLOW[0], t);
        wg = lerp(WATER_MID[1], WATER_SHALLOW[1], t);
        wb = lerp(WATER_MID[2], WATER_SHALLOW[2], t);
      }
      // soft ocean texture
      const ow = vnoise(px * 0.02 + 40, py * 0.02, seed + 3);
      const oShade = 0.96 + ow * 0.08;
      wr *= oShade;
      wg *= oShade;
      wb *= oShade;
      // foam rings hugging the shoreline
      if (inland < 0 && inland > -0.075) {
        const k = 1 + inland / 0.075;
        const ring = 0.5 + 0.5 * Math.sin(inland * 300);
        const foam = k * (0.16 + 0.26 * ring) * (inland > -0.012 ? 1.9 : 1);
        wr = lerp(wr, 255, Math.min(0.75, foam));
        wg = lerp(wg, 255, Math.min(0.75, foam));
        wb = lerp(wb, 255, Math.min(0.75, foam));
      }

      // --- land ---
      const base = idx * nReg;
      let wsum = 0;
      let lr = 0;
      let lg = 0;
      let lb = 0;
      const hgt = Math.max(0, Math.min(1, Math.pow(Math.max(0, inland) / 0.85, 0.8)));
      for (let r = 0; r < nReg; r++) {
        const wgt = Math.pow(R[base + r] + 1e-4, 3.2);
        wsum += wgt;
        lr += wgt * lerp(biomeLow[r][0], biomeHigh[r][0], hgt);
        lg += wgt * lerp(biomeLow[r][1], biomeHigh[r][1], hgt);
        lb += wgt * lerp(biomeLow[r][2], biomeHigh[r][2], hgt);
      }
      lr /= wsum;
      lg /= wsum;
      lb /= wsum;
      // texture
      const tex = 0.95 + vnoise(px * 0.06, py * 0.06, seed + 21) * 0.1 + (vnoise(px * 0.22, py * 0.22, seed + 5) - 0.5) * 0.04;
      // relief shading (light from north-west)
      const xl = F[idx - (gx > 0 ? 1 : 0)];
      const xr = F[idx + (gx < gw - 1 ? 1 : 0)];
      const yu = F[idx - (gy > 0 ? gw : 0)];
      const yd = F[idx + (gy < gh - 1 ? gw : 0)];
      const gradX = xr - xl;
      const gradY = yd - yu;
      const shade = 1 + Math.max(-0.2, Math.min(0.22, (gradX * 0.55 + gradY * 0.85) * 7.5));
      lr *= tex * shade;
      lg *= tex * shade;
      lb *= tex * shade;
      // contour lines
      if (inland > 0.1) {
        const c = (inland / 0.17) % 1;
        if (c < 0.05) {
          lr *= 0.93;
          lg *= 0.93;
          lb *= 0.93;
        }
      }
      // beach
      if (inland < 0.075) {
        const k = Math.max(0, 1 - inland / 0.075) * 0.9;
        lr = lerp(lr, SAND[0], k);
        lg = lerp(lg, SAND[1], k);
        lb = lerp(lb, SAND[2], k);
      }
      // region borders (thin cream seams)
      if (inland > 0.04) {
        const a = arg[idx];
        const right = gx < gw - 1 ? arg[idx + 1] : a;
        const down = gy < gh - 1 ? arg[idx + gw] : a;
        if (a !== right || a !== down) {
          lr = lerp(lr, 255, 0.4);
          lg = lerp(lg, 250, 0.4);
          lb = lerp(lb, 230, 0.4);
        }
      }

      const cov = smoothstep(-0.009, 0.009, inland);
      const o = idx * 4;
      data[o] = lerp(wr, lr, cov);
      data[o + 1] = lerp(wg, lg, cov);
      data[o + 2] = lerp(wb, lb, cov);
      data[o + 3] = 255;
    }
  }
  sctx.putImageData(img, 0, 0);

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(dpr, dpr);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(small, 0, 0, w, h);

  const landAt = (x: number, y: number): number => {
    const gx = Math.max(0, Math.min(gw - 1, Math.round(x * SCALE)));
    const gy = Math.max(0, Math.min(gh - 1, Math.round(y * SCALE)));
    return F[gy * gw + gx] - thr;
  };
  const biomeAt = (x: number, y: number): Biome => {
    const gx = Math.max(0, Math.min(gw - 1, Math.round(x * SCALE)));
    const gy = Math.max(0, Math.min(gh - 1, Math.round(y * SCALE)));
    const r = arg[gy * gw + gx];
    return session.operators[r]?.biome ?? BIOME_ORDER[r % BIOME_ORDER.length];
  };

  // Decorations ---------------------------------------------------------
  const rng = makeRng(seed * 7919 + 13);
  const nodeList = Array.from(nodePos.values());
  const clearOfStuff = (x: number, y: number, nodeR: number, segR: number): boolean => {
    for (const p of nodeList) {
      if (Math.hypot(x - p.x, (y - p.y) * 1.25) < nodeR) return false;
    }
    for (const sg of segments) {
      if (distToSeg(x, y, sg[0], sg[1], sg[2], sg[3]) < segR) return false;
    }
    return true;
  };

  type Deco = { y: number; draw: () => void };
  const decos: Deco[] = [];
  const step = 17 * unit;

  // patchwork fields (plains / coast) drawn first, flat on the ground
  const fieldCols = ['#c9d86f', '#e1d57a', '#b3cb68', '#d9c76a', '#a9c35f'];
  for (let y = step; y < h - step; y += step * 3.1) {
    for (let x = step; x < w - step; x += step * 3.1) {
      const jx = x + (rng() - 0.5) * step * 1.5;
      const jy = y + (rng() - 0.5) * step * 1.5;
      const inland = landAt(jx, jy);
      const b = biomeAt(jx, jy);
      if (inland < 0.14 || (b !== 'plains' && b !== 'coast')) continue;
      if (fbm(jx * 0.015, jy * 0.015, seed + 31) < 0.46) continue;
      if (!clearOfStuff(jx, jy, 62 * unit, 22 * unit)) continue;
      const fw = (22 + rng() * 16) * unit;
      const fh = (13 + rng() * 9) * unit;
      const col = fieldCols[Math.floor(rng() * fieldCols.length)];
      const rot = (rng() - 0.5) * 0.5;
      ctx.save();
      ctx.translate(jx, jy);
      ctx.rotate(rot);
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.9;
      ctx.fillRect(-fw / 2, -fh / 2, fw, fh);
      ctx.strokeStyle = 'rgba(80, 100, 40, 0.28)';
      ctx.lineWidth = 0.8;
      for (let k = -fw / 2 + 4; k < fw / 2; k += 4.2) {
        ctx.beginPath();
        ctx.moveTo(k, -fh / 2);
        ctx.lineTo(k, fh / 2);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.strokeRect(-fw / 2, -fh / 2, fw, fh);
      ctx.restore();
    }
  }

  for (let y = step; y < h - step; y += step) {
    for (let x = step; x < w - step; x += step) {
      const jx = x + (rng() - 0.5) * step * 1.1;
      const jy = y + (rng() - 0.5) * step * 1.1;
      const inland = landAt(jx, jy);
      if (inland < 0.1) continue;
      const biome = biomeAt(jx, jy);
      const clump = fbm(jx * 0.02, jy * 0.02, seed + 41);
      const sc = unit * (0.85 + rng() * 0.35);
      const tone = Math.floor(rng() * 3);
      if (!clearOfStuff(jx, jy, 46 * unit, 13 * unit)) continue;
      const r = rng();
      if (biome === 'hills') {
        if (clump > 0.42 && r < 0.78) decos.push({ y: jy, draw: () => drawPine(ctx, jx, jy, sc * 1.05, tone) });
        else if (r > 0.96) decos.push({ y: jy, draw: () => drawRock(ctx, jx, jy, sc * 0.9) });
      } else if (biome === 'plains') {
        if (clump > 0.6 && r < 0.45) decos.push({ y: jy, draw: () => drawRoundTree(ctx, jx, jy, sc, tone) });
        else if (r > 0.985) decos.push({ y: jy, draw: () => drawHouse(ctx, jx, jy, sc * 0.9, tone) });
      } else if (biome === 'coast') {
        if (clump > 0.55 && r < 0.4) decos.push({ y: jy, draw: () => drawRoundTree(ctx, jx, jy, sc * 0.95, tone) });
        else if (r > 0.985) decos.push({ y: jy, draw: () => drawHouse(ctx, jx, jy, sc * 0.9, tone + 1) });
      } else if (biome === 'desert') {
        if (r < 0.06) decos.push({ y: jy, draw: () => drawCactus(ctx, jx, jy, sc) });
        else if (r < 0.1) decos.push({ y: jy, draw: () => drawRock(ctx, jx, jy, sc * 0.95, '#b79a74') });
        else if (r < 0.2 && clump > 0.4) {
          decos.push({
            y: jy,
            draw: () => {
              ctx.save();
              ctx.strokeStyle = 'rgba(160, 110, 40, 0.38)';
              ctx.lineWidth = 1.3;
              ctx.beginPath();
              ctx.arc(jx, jy + 6 * sc, 12 * sc, Math.PI * 1.1, Math.PI * 1.9);
              ctx.stroke();
              ctx.strokeStyle = 'rgba(255, 244, 200, 0.45)';
              ctx.beginPath();
              ctx.arc(jx + 1.5, jy + 4.5 * sc, 12 * sc, Math.PI * 1.15, Math.PI * 1.6);
              ctx.stroke();
              ctx.restore();
            }
          });
        }
      } else if (biome === 'metro') {
        if (r < 0.36 && inland > 0.14) decos.push({ y: jy, draw: () => drawCityBlock(ctx, jx, jy, sc * 0.95, Math.floor(rng() * 8)) });
        else if (r < 0.43) decos.push({ y: jy, draw: () => drawHouse(ctx, jx, jy, sc * 0.9, tone + 2) });
      } else if (biome === 'port') {
        if (r < 0.2 && inland > 0.1) decos.push({ y: jy, draw: () => drawContainerStack(ctx, jx, jy, sc, tone) });
        else if (r < 0.28) {
          decos.push({
            y: jy,
            draw: () => {
              shadowWarehouse(ctx, jx, jy, sc);
            }
          });
        }
      }
    }
  }
  decos.sort((a, b) => a.y - b.y);
  for (const d of decos) d.draw();

  // water sparkle / boat spots (shallow water just off the coast)
  const waterSpots: Array<{ x: number; y: number; phase: number }> = [];
  for (let i = 0; i < 700 && waterSpots.length < 70; i++) {
    const x = rng() * w;
    const y = rng() * h;
    const inl = landAt(x, y);
    if (inl < -0.02 && inl > -0.3) waterSpots.push({ x, y, phase: rng() * 10 });
  }

  // gentle vignette baked into the ocean (corners deeper)
  const vg = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.45, w / 2, h / 2, Math.max(w, h) * 0.8);
  vg.addColorStop(0, 'rgba(10, 40, 70, 0)');
  vg.addColorStop(1, 'rgba(10, 40, 70, 0.28)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, w, h);

  return {
    canvas,
    key: `${session.id}|${w}x${h}`,
    w,
    h,
    landAt,
    waterSpots
  };
}

function shadowWarehouse(ctx: CanvasRenderingContext2D, x: number, y: number, s: number): void {
  ctx.fillStyle = 'rgba(40, 32, 20, 0.2)';
  ctx.beginPath();
  ctx.ellipse(x + 4 * s, y + 0.5 * s, 11 * s, 3 * s, 0, 0, Math.PI * 2);
  ctx.fill();
  isoBox(ctx, x, y, 14 * s, 8 * s, 6 * s, { top: '#b8c0c6', left: '#d7dde0', right: '#a2abb2' });
  ctx.fillStyle = '#6e7f8c';
  ctx.fillRect(x - 3 * s, y - 4.4 * s, 6 * s, 4.4 * s);
}
