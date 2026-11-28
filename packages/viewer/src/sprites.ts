import { INK } from './theme';

type Ctx = CanvasRenderingContext2D;

export function shadowEllipse(ctx: Ctx, x: number, y: number, rx: number, ry: number, alpha = 0.22): void {
  ctx.save();
  ctx.fillStyle = `rgba(40, 32, 20, ${alpha})`;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function roundRectPath(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

export interface BoxColors {
  top: string;
  left: string;
  right: string;
}

/** Oblique 2.5D box: front face, right side face, top face. (x, y) = bottom-centre of front face. */
export function isoBox(ctx: Ctx, x: number, y: number, w: number, d: number, h: number, c: BoxColors): void {
  const dx = d * 0.62;
  const dy = d * 0.42;
  const x0 = x - w / 2;
  // front
  ctx.fillStyle = c.left;
  ctx.fillRect(x0, y - h, w, h);
  // side
  ctx.fillStyle = c.right;
  ctx.beginPath();
  ctx.moveTo(x0 + w, y);
  ctx.lineTo(x0 + w + dx, y - dy);
  ctx.lineTo(x0 + w + dx, y - dy - h);
  ctx.lineTo(x0 + w, y - h);
  ctx.closePath();
  ctx.fill();
  // top
  ctx.fillStyle = c.top;
  ctx.beginPath();
  ctx.moveTo(x0, y - h);
  ctx.lineTo(x0 + w, y - h);
  ctx.lineTo(x0 + w + dx, y - h - dy);
  ctx.lineTo(x0 + dx, y - h - dy);
  ctx.closePath();
  ctx.fill();
}

export function drawPine(ctx: Ctx, x: number, y: number, s: number, tone = 0): void {
  shadowEllipse(ctx, x + 2 * s, y, 5 * s, 2 * s, 0.2);
  ctx.fillStyle = '#6b4a2f';
  ctx.fillRect(x - 0.9 * s, y - 3 * s, 1.8 * s, 3 * s);
  const greens = ['#3f7d4f', '#4a8c58', '#356f47'];
  const g = greens[Math.abs(tone) % 3];
  for (let i = 0; i < 3; i++) {
    const w = (6.2 - i * 1.5) * s;
    const top = y - (4 + i * 3.8 + 4.8) * s;
    const bot = y - (3 + i * 3.8) * s;
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x + w, bot);
    ctx.lineTo(x - w, bot);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x - w, bot);
    ctx.lineTo(x - w * 0.15, bot);
    ctx.closePath();
    ctx.fill();
  }
}

export function drawRoundTree(ctx: Ctx, x: number, y: number, s: number, tone = 0): void {
  shadowEllipse(ctx, x + 2.5 * s, y, 6 * s, 2.2 * s, 0.2);
  ctx.fillStyle = '#7a5532';
  ctx.fillRect(x - 0.9 * s, y - 4 * s, 1.8 * s, 4 * s);
  const greens = ['#6fae55', '#7fbb5c', '#5f9f4c'];
  ctx.fillStyle = greens[Math.abs(tone) % 3];
  ctx.beginPath();
  ctx.arc(x, y - 7.5 * s, 5.4 * s, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.beginPath();
  ctx.arc(x - 1.6 * s, y - 9 * s, 2.6 * s, 0, Math.PI * 2);
  ctx.fill();
}

export function drawCactus(ctx: Ctx, x: number, y: number, s: number): void {
  shadowEllipse(ctx, x + 1.5 * s, y, 4 * s, 1.6 * s, 0.2);
  ctx.fillStyle = '#4f8d4a';
  roundRectPath(ctx, x - 1.3 * s, y - 9 * s, 2.6 * s, 9 * s, 1.3 * s);
  ctx.fill();
  roundRectPath(ctx, x - 4 * s, y - 6.5 * s, 2 * s, 4 * s, 1 * s);
  ctx.fill();
  roundRectPath(ctx, x + 2 * s, y - 7.5 * s, 2 * s, 4 * s, 1 * s);
  ctx.fill();
}

export function drawRock(ctx: Ctx, x: number, y: number, s: number, color = '#a99a85'): void {
  shadowEllipse(ctx, x + 1.5 * s, y, 5 * s, 1.8 * s, 0.18);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x - 4 * s, y);
  ctx.lineTo(x - 2.5 * s, y - 3.6 * s);
  ctx.lineTo(x + 1 * s, y - 4.6 * s);
  ctx.lineTo(x + 4 * s, y - 1.5 * s);
  ctx.lineTo(x + 4.2 * s, y);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.22)';
  ctx.beginPath();
  ctx.moveTo(x - 2.5 * s, y - 3.6 * s);
  ctx.lineTo(x + 1 * s, y - 4.6 * s);
  ctx.lineTo(x - 0.5 * s, y - 1.5 * s);
  ctx.closePath();
  ctx.fill();
}

const ROOFS = ['#d4614f', '#c9523f', '#4f7fb0', '#d9a441', '#8f6bb5', '#4f9b82'];

export function drawHouse(ctx: Ctx, x: number, y: number, s: number, tone = 0, lit = true): void {
  shadowEllipse(ctx, x + 3 * s, y + 0.5 * s, 7 * s, 2.4 * s, 0.2);
  isoBox(ctx, x, y, 8 * s, 6 * s, 5.2 * s, {
    top: '#f3e8d0',
    left: lit ? '#efe0c2' : '#bfb49c',
    right: lit ? '#d6c3a0' : '#9d927c'
  });
  const roof = ROOFS[Math.abs(tone) % ROOFS.length];
  ctx.fillStyle = roof;
  ctx.beginPath();
  ctx.moveTo(x - 5 * s, y - 5.2 * s);
  ctx.lineTo(x, y - 9.4 * s);
  ctx.lineTo(x + 5 * s, y - 5.2 * s);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,0.16)';
  ctx.beginPath();
  ctx.moveTo(x, y - 9.4 * s);
  ctx.lineTo(x + 5 * s, y - 5.2 * s);
  ctx.lineTo(x + 3 * s, y - 5.2 * s);
  ctx.closePath();
  ctx.fill();
  if (lit) {
    ctx.fillStyle = '#ffd77a';
    ctx.fillRect(x - 1.2 * s, y - 3.6 * s, 2.4 * s, 2.2 * s);
  }
}

export function drawCityBlock(ctx: Ctx, x: number, y: number, s: number, tone: number): void {
  const h = (7 + (tone % 4) * 3) * s;
  shadowEllipse(ctx, x + 3.5 * s, y + 0.5 * s, 8 * s, 2.6 * s, 0.2);
  isoBox(ctx, x, y, 8 * s, 7 * s, h, { top: '#e8dec9', left: '#d9ccb2', right: '#bdae93' });
  ctx.fillStyle = 'rgba(70, 90, 110, 0.55)';
  for (let row = 0; row < Math.floor(h / (3 * s)); row++) {
    ctx.fillRect(x - 3 * s, y - h + (1.2 + row * 3) * s, 2 * s, 1.6 * s);
    ctx.fillRect(x + 0.6 * s, y - h + (1.2 + row * 3) * s, 2 * s, 1.6 * s);
  }
}

export function drawContainerStack(ctx: Ctx, x: number, y: number, s: number, tone: number): void {
  const cols = ['#d4614f', '#4f7fb0', '#e0a43a', '#4f9b82'];
  shadowEllipse(ctx, x + 3 * s, y + 0.5 * s, 8 * s, 2.4 * s, 0.2);
  for (let i = 0; i < 2; i++) {
    const c = cols[(tone + i) % cols.length];
    isoBox(ctx, x - 3.2 * s + i * 4.2 * s, y, 7 * s, 4.5 * s, 3.4 * s, {
      top: c,
      left: c,
      right: 'rgba(0,0,0,0.25)'
    });
  }
  const c2 = cols[(tone + 2) % cols.length];
  isoBox(ctx, x, y - 3.4 * s, 7 * s, 4.5 * s, 3.4 * s, { top: c2, left: c2, right: 'rgba(0,0,0,0.25)' });
}

export function drawSailboat(ctx: Ctx, x: number, y: number, s: number, t: number, phase: number): void {
  const bob = Math.sin(t * 0.0018 + phase) * 1.2 * s;
  ctx.save();
  ctx.translate(x, y + bob);
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.beginPath();
  ctx.ellipse(0, 1.5 * s, 9 * s, 2 * s, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#7a4f34';
  ctx.beginPath();
  ctx.moveTo(-7 * s, -1 * s);
  ctx.lineTo(7 * s, -1 * s);
  ctx.lineTo(4.5 * s, 2.2 * s);
  ctx.lineTo(-4.5 * s, 2.2 * s);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#fdf6e6';
  ctx.beginPath();
  ctx.moveTo(0, -11 * s);
  ctx.lineTo(5.6 * s, -2 * s);
  ctx.lineTo(0, -2 * s);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#e46a54';
  ctx.beginPath();
  ctx.moveTo(-0.8 * s, -9 * s);
  ctx.lineTo(-5 * s, -2 * s);
  ctx.lineTo(-0.8 * s, -2 * s);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Power plants
// ---------------------------------------------------------------------------

export interface PlantDrawState {
  /** 0..1 output ratio (negative values clamp to 0) */
  ratio: number;
  /** Battery state of charge 0..1 */
  soc?: number;
  /** MW sign: negative = charging */
  charging?: boolean;
  faulted: boolean;
  dark: boolean;
}

function puff(ctx: Ctx, x: number, y: number, r: number, a: number, tint = '255,255,255'): void {
  ctx.fillStyle = `rgba(${tint}, ${a})`;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

export function drawSteam(ctx: Ctx, x: number, y: number, s: number, t: number, intensity: number, seed: number, tint = '255,255,255'): void {
  const n = 4;
  for (let i = 0; i < n; i++) {
    const p = ((t * 0.00042 * (0.6 + intensity) + i / n + seed * 0.37) % 1 + 1) % 1;
    const px = x + Math.sin((p + seed) * 6) * 3 * s + p * 4 * s;
    const py = y - p * 26 * s * (0.6 + intensity * 0.6);
    const r = (2.6 + p * 4.6) * s * (0.55 + intensity * 0.6);
    puff(ctx, px, py, r, (1 - p) * 0.62 * Math.min(1, 0.3 + intensity), tint);
  }
}

export function drawSolar(ctx: Ctx, x: number, y: number, s: number, t: number, st: PlantDrawState): void {
  shadowEllipse(ctx, x + 2 * s, y + 0.5 * s, 12 * s, 3.6 * s, 0.22);
  const rows = 2;
  const cols = 3;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const px = x - 9 * s + c * 6.4 * s + r * 2.2 * s;
      const py = y - 1 * s - r * 5.6 * s;
      const live = !st.faulted && !st.dark;
      const grad = ctx.createLinearGradient(px, py - 5 * s, px + 6 * s, py);
      grad.addColorStop(0, live ? '#4d8fd1' : '#506070');
      grad.addColorStop(1, live ? '#1f4f8f' : '#33404e');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + 6 * s, py);
      ctx.lineTo(px + 7.4 * s, py - 5 * s);
      ctx.lineTo(px + 1.4 * s, py - 5 * s);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = live ? '#e9c35a' : '#8a8f95';
      ctx.lineWidth = 0.7 * s;
      ctx.stroke();
      // glint sweep proportional to output
      if (live && st.ratio > 0.05) {
        const sweep = ((t * 0.0006 + (r * cols + c) * 0.17) % 1);
        ctx.fillStyle = `rgba(255,255,255,${0.35 * st.ratio * Math.max(0, 1 - Math.abs(sweep - 0.5) * 4)})`;
        ctx.beginPath();
        ctx.moveTo(px + 1 * s, py - 0.4 * s);
        ctx.lineTo(px + 3.4 * s, py - 0.4 * s);
        ctx.lineTo(px + 4.6 * s, py - 4.6 * s);
        ctx.lineTo(px + 2.2 * s, py - 4.6 * s);
        ctx.closePath();
        ctx.fill();
      }
    }
  }
}

function coolingTower(ctx: Ctx, x: number, y: number, s: number, w: number, h: number, dark: boolean): void {
  const grad = ctx.createLinearGradient(x - w / 2, 0, x + w / 2, 0);
  grad.addColorStop(0, dark ? '#9a9892' : '#f4efe4');
  grad.addColorStop(0.55, dark ? '#85837d' : '#d9d2c2');
  grad.addColorStop(1, dark ? '#6a6862' : '#a99f8b');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(x - w / 2, y);
  ctx.quadraticCurveTo(x - w * 0.28, y - h * 0.55, x - w * 0.36, y - h);
  ctx.lineTo(x + w * 0.36, y - h);
  ctx.quadraticCurveTo(x + w * 0.28, y - h * 0.55, x + w / 2, y);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(60, 50, 40, 0.5)';
  ctx.beginPath();
  ctx.ellipse(x, y - h, w * 0.36, 1.6 * s, 0, 0, Math.PI * 2);
  ctx.fill();
}

export function drawGasPlant(ctx: Ctx, x: number, y: number, s: number, t: number, st: PlantDrawState, seed: number): void {
  shadowEllipse(ctx, x + 3 * s, y + 0.5 * s, 13 * s, 3.8 * s, 0.22);
  // machine hall
  isoBox(ctx, x - 1 * s, y, 15 * s, 7 * s, 6 * s, {
    top: '#cfc7b6',
    left: st.faulted ? '#a89a96' : '#d8d0bf',
    right: '#b3a891'
  });
  // twin cooling towers
  coolingTower(ctx, x - 5 * s, y - 5 * s, s, 9 * s, 15 * s, st.faulted || st.dark);
  coolingTower(ctx, x + 6.5 * s, y - 4.2 * s, s, 8 * s, 13 * s, st.faulted || st.dark);
  // stack
  ctx.fillStyle = '#b84e45';
  ctx.fillRect(x + 12.5 * s, y - 17 * s, 2.2 * s, 17 * s);
  ctx.fillStyle = '#f4efe4';
  ctx.fillRect(x + 12.5 * s, y - 13 * s, 2.2 * s, 2.4 * s);
  if (!st.faulted && !st.dark && st.ratio > 0.04) {
    drawSteam(ctx, x - 5 * s, y - 20 * s, s, t, st.ratio, seed);
    drawSteam(ctx, x + 6.5 * s, y - 17.4 * s, s, t, st.ratio * 0.9, seed + 0.4);
  }
}

export function drawPeaker(ctx: Ctx, x: number, y: number, s: number, t: number, st: PlantDrawState, seed: number): void {
  shadowEllipse(ctx, x + 2.5 * s, y + 0.5 * s, 11 * s, 3.4 * s, 0.22);
  isoBox(ctx, x - 2 * s, y, 13 * s, 6 * s, 7.5 * s, {
    top: '#7d8791',
    left: st.faulted ? '#8f7f7f' : '#9aa5ae',
    right: '#6a747d'
  });
  // turbine intake + stack
  ctx.fillStyle = '#c9d1d8';
  roundRectPath(ctx, x - 7.5 * s, y - 7 * s, 5 * s, 4.4 * s, 1 * s);
  ctx.fill();
  ctx.fillStyle = '#5e666e';
  ctx.fillRect(x + 5.6 * s, y - 17 * s, 3 * s, 13 * s);
  ctx.fillStyle = '#e0653f';
  ctx.fillRect(x + 5.6 * s, y - 17 * s, 3 * s, 2 * s);
  if (!st.faulted && !st.dark && st.ratio > 0.04) {
    // flame flicker + heat shimmer
    const f = 0.7 + 0.3 * Math.sin(t * 0.03 + seed * 9);
    const fh = (4 + st.ratio * 7) * s * f;
    ctx.fillStyle = 'rgba(255, 140, 50, 0.9)';
    ctx.beginPath();
    ctx.moveTo(x + 7.1 * s - 2 * s, y - 17.2 * s);
    ctx.quadraticCurveTo(x + 7.1 * s, y - 17.2 * s - fh * 1.3, x + 7.1 * s + 2 * s, y - 17.2 * s);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 224, 120, 0.95)';
    ctx.beginPath();
    ctx.moveTo(x + 7.1 * s - 1 * s, y - 17.2 * s);
    ctx.quadraticCurveTo(x + 7.1 * s, y - 17.2 * s - fh * 0.8, x + 7.1 * s + 1 * s, y - 17.2 * s);
    ctx.closePath();
    ctx.fill();
    drawSteam(ctx, x + 7.1 * s, y - 20 * s, s * 0.8, t, st.ratio * 0.7, seed, '210,200,190');
  }
}

export function drawBattery(ctx: Ctx, x: number, y: number, s: number, t: number, st: PlantDrawState): void {
  shadowEllipse(ctx, x + 2.5 * s, y + 0.5 * s, 12 * s, 3.4 * s, 0.22);
  const soc = Math.max(0, Math.min(1, st.soc ?? 0.5));
  const modules = 3;
  for (let m = 0; m < modules; m++) {
    const mx = x - 8 * s + m * 7.6 * s;
    isoBox(ctx, mx, y, 6.6 * s, 6 * s, 9.5 * s, {
      top: '#f4f6f4',
      left: st.faulted ? '#c7b7b4' : '#e6efe9',
      right: '#b8c7bf'
    });
    // 5 fill segments
    const segs = 5;
    const lit = Math.round(soc * segs);
    for (let i = 0; i < segs; i++) {
      const on = i < lit;
      const color = soc > 0.55 ? '#3fb276' : soc > 0.25 ? '#e7a93a' : '#e0584c';
      ctx.fillStyle = on && !st.dark ? color : 'rgba(80, 95, 90, 0.35)';
      ctx.fillRect(mx - 2.4 * s, y - (2 + i * 1.65) * s - 1.3 * s, 4.8 * s, 1.2 * s);
    }
  }
  // bolt / charging chevron
  if (!st.faulted && !st.dark && Math.abs(st.ratio) > 0.02) {
    const pulse = 0.55 + 0.45 * Math.sin(t * 0.008);
    ctx.fillStyle = st.charging ? `rgba(70, 150, 230, ${pulse})` : `rgba(240, 190, 60, ${pulse})`;
    ctx.beginPath();
    ctx.moveTo(x + 1 * s, y - 15 * s);
    ctx.lineTo(x - 2 * s, y - 10.6 * s);
    ctx.lineTo(x + 0.2 * s, y - 10.6 * s);
    ctx.lineTo(x - 0.8 * s, y - 7 * s);
    ctx.lineTo(x + 2.4 * s, y - 11.6 * s);
    ctx.lineTo(x + 0.2 * s, y - 11.6 * s);
    ctx.closePath();
    ctx.fill();
  }
}

export function drawWind(ctx: Ctx, x: number, y: number, s: number, t: number, st: PlantDrawState): void {
  shadowEllipse(ctx, x + 2.5 * s, y + 0.5 * s, 8 * s, 2.6 * s, 0.2);
  ctx.fillStyle = '#eceae4';
  ctx.beginPath();
  ctx.moveTo(x - 1.3 * s, y);
  ctx.lineTo(x + 1.3 * s, y);
  ctx.lineTo(x + 0.7 * s, y - 20 * s);
  ctx.lineTo(x - 0.7 * s, y - 20 * s);
  ctx.closePath();
  ctx.fill();
  const spin = st.faulted || st.dark ? 0 : t * (0.0015 + st.ratio * 0.006);
  ctx.save();
  ctx.translate(x, y - 20 * s);
  ctx.strokeStyle = '#f6f4ee';
  ctx.lineWidth = 1.6 * s;
  ctx.lineCap = 'round';
  for (let i = 0; i < 3; i++) {
    const a = spin + (i * Math.PI * 2) / 3;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a) * 11 * s, Math.sin(a) * 11 * s);
    ctx.stroke();
  }
  ctx.fillStyle = '#d65a4a';
  ctx.beginPath();
  ctx.arc(0, 0, 1.8 * s, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function drawHydro(ctx: Ctx, x: number, y: number, s: number, t: number, st: PlantDrawState): void {
  shadowEllipse(ctx, x + 3 * s, y + 0.5 * s, 13 * s, 3.4 * s, 0.22);
  isoBox(ctx, x, y, 18 * s, 6 * s, 8 * s, { top: '#d9d3c3', left: '#c7c0ae', right: '#a79f8b' });
  ctx.fillStyle = 'rgba(90, 170, 200, 0.85)';
  ctx.fillRect(x - 9 * s, y - 7 * s, 18 * s, 2.4 * s);
  if (!st.faulted && !st.dark) {
    for (let i = 0; i < 4; i++) {
      const p = (t * 0.0012 + i * 0.25) % 1;
      ctx.fillStyle = 'rgba(255,255,255,0.65)';
      ctx.fillRect(x - 7.5 * s + i * 4.8 * s, y - 5 * s + p * 5 * s, 1.2 * s, 2 * s);
    }
  }
}

export function drawHospital(ctx: Ctx, x: number, y: number, s: number, t: number, shed: boolean, dark: boolean): void {
  shadowEllipse(ctx, x + 3 * s, y + 0.5 * s, 14 * s, 3.8 * s, 0.22);
  isoBox(ctx, x, y, 20 * s, 9 * s, 14 * s, { top: '#f6f2ea', left: '#f9f6ef', right: '#d9d2c3' });
  // blue band + windows
  ctx.fillStyle = '#6aa5d4';
  ctx.fillRect(x - 10 * s, y - 14 * s, 20 * s, 2.2 * s);
  ctx.fillStyle = dark ? 'rgba(70, 85, 100, 0.6)' : 'rgba(255, 220, 130, 0.9)';
  for (let i = 0; i < 4; i++) {
    ctx.fillRect(x - 8.4 * s + i * 4.6 * s, y - 7.5 * s, 2.6 * s, 3 * s);
  }
  // red cross
  const blink = shed ? 0.5 + 0.5 * Math.sin(t * 0.012) : 1;
  ctx.fillStyle = `rgba(215, 58, 52, ${blink})`;
  ctx.fillRect(x - 1 * s, y - 13 * s, 2 * s, 5.6 * s);
  ctx.fillRect(x - 2.8 * s, y - 11.2 * s, 5.6 * s, 2 * s);
  // helipad bump
  ctx.fillStyle = '#6f8aa0';
  ctx.beginPath();
  ctx.ellipse(x + 15 * s, y - 2.5 * s, 3.6 * s, 1.6 * s, 0, 0, Math.PI * 2);
  ctx.fill();
}

export function drawPylon(ctx: Ctx, x: number, y: number, s: number): void {
  shadowEllipse(ctx, x + 2 * s, y + 0.3 * s, 4.5 * s, 1.6 * s, 0.2);
  ctx.strokeStyle = '#6d6a66';
  ctx.lineWidth = 1 * s;
  ctx.beginPath();
  ctx.moveTo(x - 3.4 * s, y);
  ctx.lineTo(x, y - 17 * s);
  ctx.lineTo(x + 3.4 * s, y);
  ctx.moveTo(x - 2 * s, y - 6 * s);
  ctx.lineTo(x + 2 * s, y - 6 * s);
  ctx.moveTo(x - 1.2 * s, y - 11 * s);
  ctx.lineTo(x + 1.2 * s, y - 11 * s);
  ctx.moveTo(x - 4.6 * s, y - 14 * s);
  ctx.lineTo(x + 4.6 * s, y - 14 * s);
  ctx.stroke();
  ctx.fillStyle = '#e9c35a';
  ctx.beginPath();
  ctx.arc(x - 4.6 * s, y - 14 * s, 1.1 * s, 0, Math.PI * 2);
  ctx.arc(x + 4.6 * s, y - 14 * s, 1.1 * s, 0, Math.PI * 2);
  ctx.fill();
}

// ---------------------------------------------------------------------------
// Repair truck
// ---------------------------------------------------------------------------

export function drawTruck(
  ctx: Ctx,
  x: number,
  y: number,
  heading: number,
  s: number,
  t: number,
  color: string,
  active: boolean,
  aid: boolean
): void {
  ctx.save();
  ctx.translate(x, y);
  // ground shadow (not rotated)
  shadowEllipse(ctx, 1.5 * s, 3 * s, 12 * s, 4 * s, 0.25);
  ctx.rotate(heading);
  // flip so truck is never upside-down
  const flip = Math.cos(heading) < 0;
  if (flip) ctx.scale(1, -1);
  // body
  ctx.fillStyle = '#f7f1e2';
  roundRectPath(ctx, -10 * s, -4 * s, 13 * s, 8 * s, 1.6 * s);
  ctx.fill();
  ctx.strokeStyle = 'rgba(60,50,40,0.45)';
  ctx.lineWidth = 0.7 * s;
  ctx.stroke();
  // colored stripe
  ctx.fillStyle = color;
  ctx.fillRect(-10 * s, -1 * s, 13 * s, 2 * s);
  // cab
  ctx.fillStyle = color;
  roundRectPath(ctx, 3.4 * s, -3.6 * s, 7 * s, 7.2 * s, 1.8 * s);
  ctx.fill();
  ctx.fillStyle = 'rgba(210, 235, 250, 0.9)';
  ctx.fillRect(7.2 * s, -2.6 * s, 2.6 * s, 5.2 * s);
  // boom
  ctx.strokeStyle = '#d8a43a';
  ctx.lineWidth = 1.4 * s;
  ctx.beginPath();
  ctx.moveTo(-7 * s, -4 * s);
  ctx.lineTo(-3 * s, -9 * s);
  ctx.stroke();
  // wheels
  ctx.fillStyle = '#34312e';
  for (const wx of [-6.4, 6.4]) {
    ctx.beginPath();
    ctx.arc(wx * s, 4.2 * s, 1.9 * s, 0, Math.PI * 2);
    ctx.arc(wx * s, -4.2 * s, 1.9 * s, 0, Math.PI * 2);
    ctx.fill();
  }
  // beacon
  const blink = active ? (Math.sin(t * 0.016) > 0 ? 1 : 0.25) : 0.35;
  ctx.fillStyle = `rgba(255, 176, 32, ${blink})`;
  ctx.beginPath();
  ctx.arc(1 * s, 0, 1.6 * s, 0, Math.PI * 2);
  ctx.fill();
  if (active && blink > 0.9) {
    ctx.fillStyle = 'rgba(255, 190, 60, 0.35)';
    ctx.beginPath();
    ctx.arc(1 * s, 0, 5 * s, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  if (aid) {
    ctx.save();
    ctx.fillStyle = '#2f9e6b';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1 * s;
    ctx.beginPath();
    ctx.arc(x + 9 * s, y - 9 * s, 3.8 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.fillRect(x + 8.5 * s, y - 11.4 * s, 1 * s, 4.8 * s);
    ctx.fillRect(x + 6.6 * s, y - 9.5 * s, 4.8 * s, 1 * s);
    ctx.restore();
  }
}

export function drawWrench(ctx: Ctx, x: number, y: number, s: number, angle: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.4 * s;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-4 * s, 4 * s);
  ctx.lineTo(3 * s, -3 * s);
  ctx.stroke();
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.arc(4 * s, -4 * s, 3 * s, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.arc(5.4 * s, -5.4 * s, 1.2 * s, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Weather
// ---------------------------------------------------------------------------

export function drawCloud(ctx: Ctx, x: number, y: number, r: number, tone: 'storm' | 'haze', alpha: number): void {
  const puffs: Array<[number, number, number]> = [
    [-0.55, 0.1, 0.5],
    [-0.15, -0.18, 0.62],
    [0.32, -0.05, 0.56],
    [0.66, 0.14, 0.4],
    [0.05, 0.2, 0.55]
  ];
  const base = tone === 'storm' ? [86, 98, 118] : [250, 224, 160];
  const lite = tone === 'storm' ? [140, 154, 176] : [255, 242, 205];
  for (const [dx, dy, pr] of puffs) {
    ctx.fillStyle = `rgba(${base[0]}, ${base[1]}, ${base[2]}, ${alpha})`;
    ctx.beginPath();
    ctx.arc(x + dx * r, y + dy * r + r * 0.12, pr * r, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const [dx, dy, pr] of puffs) {
    ctx.fillStyle = `rgba(${lite[0]}, ${lite[1]}, ${lite[2]}, ${alpha * 0.9})`;
    ctx.beginPath();
    ctx.arc(x + dx * r - r * 0.06, y + dy * r - r * 0.1, pr * r * 0.82, 0, Math.PI * 2);
    ctx.fill();
  }
}
