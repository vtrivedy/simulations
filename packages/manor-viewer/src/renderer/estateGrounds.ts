import { PALETTE } from './palette';
import { WORLD_H, WORLD_W } from './worldLayout';
import type { RoomGeometry } from '../types';

interface TreeDef {
  x: number;
  y: number;
  r: number;
  hue: 'pine' | 'cypress' | 'rose';
}

const GARDEN_TREES: TreeDef[] = [
  { x: 34, y: 54, r: 22, hue: 'cypress' },
  { x: 56, y: 112, r: 17, hue: 'pine' },
  { x: 26, y: 210, r: 24, hue: 'cypress' },
  { x: 44, y: 345, r: 19, hue: 'rose' },
  { x: 30, y: 465, r: 25, hue: 'pine' },
  { x: 54, y: 552, r: 20, hue: 'cypress' },
  { x: 966, y: 58, r: 23, hue: 'cypress' },
  { x: 954, y: 165, r: 18, hue: 'rose' },
  { x: 970, y: 292, r: 25, hue: 'pine' },
  { x: 952, y: 416, r: 20, hue: 'cypress' },
  { x: 966, y: 536, r: 24, hue: 'pine' },
  { x: 165, y: 26, r: 18, hue: 'pine' },
  { x: 830, y: 24, r: 19, hue: 'cypress' },
  { x: 185, y: 572, r: 19, hue: 'rose' },
  { x: 812, y: 570, r: 21, hue: 'rose' },
];

/**
 * Draw lush moonlit midnight-indigo estate gardens surrounding the Grand Manor cutaway.
 */
export function drawEstateGrounds(
  ctx: CanvasRenderingContext2D,
  rooms: RoomGeometry[],
  timeSec: number,
  lightsOut: boolean
): void {
  // 1. Deep midnight-indigo outer sky/lawn gradient
  const bg = ctx.createRadialGradient(WORLD_W * 0.5, WORLD_H * 0.45, 160, WORLD_W * 0.5, WORLD_H * 0.5, 680);
  bg.addColorStop(0, '#223634');
  bg.addColorStop(0.55, '#192930');
  bg.addColorStop(1, '#101827');
  ctx.fillStyle = bg;
  ctx.fillRect(-200, -140, WORLD_W + 400, WORLD_H + 280);

  // Subtle manicured grass mowing stripes outside the estate footprint
  ctx.save();
  ctx.fillStyle = 'rgba(130, 178, 152, 0.032)';
  for (let x = -120; x < WORLD_W + 140; x += 46) {
    ctx.fillRect(x, -100, 22, WORLD_H + 200);
  }
  ctx.restore();

  // Compute bounding box of the estate
  let minX = 82;
  let minY = 62;
  let maxX = 918;
  let maxY = 536;
  if (rooms.length > 0) {
    minX = Math.min(...rooms.map((r) => r.x));
    minY = Math.min(...rooms.map((r) => r.y));
    maxX = Math.max(...rooms.map((r) => r.x + r.w));
    maxY = Math.max(...rooms.map((r) => r.y + r.h));
  }

  // 2. Moonlit flagstone garden paths & front entry courtyard
  const foyer = rooms.find((r) => r.id === 'grand_foyer') ?? rooms[0];
  const entryX = foyer ? foyer.x + foyer.w * 0.5 : 425;

  // Perimeter gravel walk around estate
  ctx.save();
  ctx.fillStyle = '#333b44';
  roundRect(ctx, minX - 24, minY - 22, maxX - minX + 48, maxY - minY + 44, 18);
  ctx.fill();
  ctx.strokeStyle = 'rgba(176, 198, 214, 0.16)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Grand entry carriage walk leading South from the Grand Foyer
  ctx.fillStyle = '#47505a';
  ctx.fillRect(entryX - 54, maxY + 4, 108, 120);
  // Flagstone paving joints
  ctx.strokeStyle = 'rgba(20, 25, 34, 0.45)';
  ctx.lineWidth = 1.1;
  for (let py = maxY + 14; py < maxY + 95; py += 16) {
    ctx.beginPath();
    ctx.moveTo(entryX - 52, py);
    ctx.lineTo(entryX + 52, py);
    ctx.stroke();
  }
  for (let px = entryX - 30; px <= entryX + 30; px += 30) {
    ctx.beginPath();
    ctx.moveTo(px, maxY + 6);
    ctx.lineTo(px, maxY + 98);
    ctx.stroke();
  }
  ctx.restore();

  // 3. Manicured Boxwood Hedges framing the estate grounds
  drawHedgeBar(ctx, minX - 42, minY - 40, (maxX - minX) * 0.36, 13);
  drawHedgeBar(ctx, maxX - (maxX - minX) * 0.36 + 42, minY - 40, (maxX - minX) * 0.36, 13);
  drawHedgeBar(ctx, minX - 42, maxY + 26, entryX - minX - 28, 14);
  drawHedgeBar(ctx, entryX + 68, maxY + 26, maxX - entryX - 26, 14);

  // 4. North Courtyard Moonlit Stone Fountain (above Dining Hall)
  const fx = (minX + maxX) * 0.5;
  const fy = minY - 34;
  ctx.save();
  ctx.fillStyle = '#535e69';
  ctx.beginPath();
  ctx.ellipse(fx, fy, 32, 14, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#8b99a6';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = PALETTE.fountainWater;
  ctx.beginPath();
  ctx.ellipse(fx, fy, 26, 10, 0, 0, Math.PI * 2);
  ctx.fill();

  // Animated water ripples
  const rippleR = 6 + ((timeSec * 8) % 16);
  const rippleAlpha = Math.max(0, 1 - rippleR / 22) * 0.55;
  ctx.strokeStyle = `rgba(166, 224, 240, ${rippleAlpha.toFixed(2)})`;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.ellipse(fx, fy, rippleR, rippleR * 0.42, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Fountain pedestal finial
  ctx.fillStyle = '#7b8792';
  ctx.beginPath();
  ctx.arc(fx, fy - 1, 5.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 5. Warm Candlelight Window Spills onto the Midnight Lawn (dimmed during Lights Out)
  const spillStrength = lightsOut ? 0.06 : 0.24 + Math.sin(timeSec * 2.2) * 0.025;
  const windowAnchors = [
    { x: minX + 70, y: minY, dir: 'N' },
    { x: minX + 170, y: minY, dir: 'N' },
    { x: (minX + maxX) * 0.5 - 60, y: minY, dir: 'N' },
    { x: (minX + maxX) * 0.5 + 60, y: minY, dir: 'N' },
    { x: maxX - 165, y: minY, dir: 'N' },
    { x: maxX - 75, y: minY, dir: 'N' },
    { x: minX, y: minY + 115, dir: 'W' },
    { x: minX, y: maxY - 115, dir: 'W' },
    { x: maxX, y: minY + 110, dir: 'E' },
    { x: maxX, y: maxY - 120, dir: 'E' },
    { x: entryX - 75, y: maxY, dir: 'S' },
    { x: entryX + 75, y: maxY, dir: 'S' },
  ];

  ctx.save();
  for (const w of windowAnchors) {
    let gx = w.x;
    let gy = w.y;
    if (w.dir === 'N') gy -= 26;
    if (w.dir === 'S') gy += 26;
    if (w.dir === 'W') gx -= 26;
    if (w.dir === 'E') gx += 26;
    const grad = ctx.createRadialGradient(w.x, w.y, 4, gx, gy, 42);
    grad.addColorStop(0, `rgba(255, 206, 122, ${(spillStrength * 1.15).toFixed(3)})`);
    grad.addColorStop(1, 'rgba(255, 190, 96, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(gx, gy, 42, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // 6. Entry Gate Brass Lantern Posts
  drawGardenLantern(ctx, entryX - 58, maxY + 34, timeSec, lightsOut);
  drawGardenLantern(ctx, entryX + 58, maxY + 34, timeSec, lightsOut);

  // 7. Swaying Cypress Trees, Pines & Moonlit Rose Trellises
  for (let i = 0; i < GARDEN_TREES.length; i++) {
    const t = GARDEN_TREES[i];
    const sway = Math.sin(timeSec * 0.9 + i * 1.4) * 1.6;
    drawGardenTree(ctx, t.x + sway, t.y, t.r, t.hue);
  }

  // 8. Subtle drifting golden fireflies in the gardens
  ctx.save();
  for (let i = 0; i < 14; i++) {
    const seed = i * 73.1;
    const edge = i % 4;
    let fx2 = 30;
    let fy2 = 80;
    if (edge === 0) {
      fx2 = 24 + ((i * 19) % 44);
      fy2 = 60 + ((i * 97) % 480);
    } else if (edge === 1) {
      fx2 = 936 + ((i * 17) % 46);
      fy2 = 60 + ((i * 89) % 480);
    } else if (edge === 2) {
      fx2 = 90 + ((i * 131) % 820);
      fy2 = 16 + ((i * 13) % 28);
    } else {
      fx2 = 90 + ((i * 149) % 820);
      fy2 = 554 + ((i * 11) % 32);
    }
    fx2 += Math.sin(timeSec * 0.7 + seed) * 10;
    fy2 += Math.cos(timeSec * 0.6 + seed) * 7;
    const pulse = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(timeSec * 2.4 + seed));
    ctx.fillStyle = `rgba(255, 226, 138, ${pulse.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(fx2, fy2, 1.9, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // 9. Soft architectural drop shadow underneath the entire manor footprint
  ctx.save();
  ctx.shadowColor = 'rgba(5, 8, 16, 0.65)';
  ctx.shadowBlur = 28;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 12;
  ctx.fillStyle = '#1f1612';
  roundRect(ctx, minX - 8, minY - 8, maxX - minX + 16, maxY - minY + 16, 8);
  ctx.fill();
  ctx.restore();
}

function drawHedgeBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  if (w < 16) return;
  ctx.save();
  ctx.fillStyle = PALETTE.hedgeDark;
  roundRect(ctx, x, y + 3, w, h, 6);
  ctx.fill();

  ctx.fillStyle = PALETTE.hedgeMid;
  roundRect(ctx, x, y, w, h - 1, 6);
  ctx.fill();

  // Clipped boxwood scalloped highlight puffs
  ctx.fillStyle = PALETTE.hedgeHighlight;
  for (let px = x + 10; px < x + w - 8; px += 18) {
    ctx.beginPath();
    ctx.arc(px, y + h * 0.35, 5.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawGardenLantern(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  timeSec: number,
  lightsOut: boolean
): void {
  ctx.save();
  const glowR = lightsOut ? 14 : 34 + Math.sin(timeSec * 4.5 + x) * 2.5;
  const grad = ctx.createRadialGradient(x, y, 2, x, y, glowR);
  grad.addColorStop(0, lightsOut ? 'rgba(255, 180, 90, 0.25)' : 'rgba(255, 214, 126, 0.52)');
  grad.addColorStop(1, 'rgba(255, 200, 100, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, glowR, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#2b241f';
  ctx.beginPath();
  ctx.arc(x, y, 5.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = lightsOut ? '#8e6b3a' : '#ffe39c';
  ctx.beginPath();
  ctx.arc(x, y, 2.7, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawGardenTree(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  hue: 'pine' | 'cypress' | 'rose'
): void {
  ctx.save();
  // Ground shadow
  ctx.fillStyle = 'rgba(7, 11, 18, 0.42)';
  ctx.beginPath();
  ctx.ellipse(x + 4, y + 6, r * 0.95, r * 0.85, 0, 0, Math.PI * 2);
  ctx.fill();

  const base = hue === 'pine' ? '#1c3832' : hue === 'cypress' ? '#19322c' : '#254336';
  const mid = hue === 'pine' ? '#295146' : hue === 'cypress' ? '#254a40' : '#315946';
  const hi = hue === 'pine' ? '#3d7060' : hue === 'cypress' ? '#3a6b5b' : '#4a7a61';

  ctx.fillStyle = base;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = mid;
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + 0.3;
    ctx.beginPath();
    ctx.arc(x + Math.cos(a) * r * 0.36, y + Math.sin(a) * r * 0.36, r * 0.54, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = hi;
  ctx.beginPath();
  ctx.arc(x - r * 0.22, y - r * 0.24, r * 0.38, 0, Math.PI * 2);
  ctx.fill();

  if (hue === 'rose') {
    ctx.fillStyle = '#c4495c';
    const blooms = [
      [-0.35, 0.15],
      [0.25, -0.25],
      [0.12, 0.32],
      [-0.1, -0.32],
    ];
    for (const [bx, by] of blooms) {
      ctx.beginPath();
      ctx.arc(x + bx * r, y + by * r, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

export function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}
