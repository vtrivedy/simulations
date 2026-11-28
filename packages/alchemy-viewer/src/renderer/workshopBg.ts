import { drawRoundedRect, LAYOUT, PALETTE, WORLD_H, WORLD_W } from './theme';

/**
 * Draws the sunlit Renaissance honey-walnut workbench, inlaid aged parchment mat,
 * decorative alchemical compass watermark, riveted brass corners, manifold pipes,
 * and overhead brass automaton track gantry.
 */
export function drawWorkshopBackground(ctx: CanvasRenderingContext2D, timeSec: number): void {
  // 1. Honey-Walnut Tabletop Base
  const woodGrad = ctx.createLinearGradient(0, 0, WORLD_W, WORLD_H);
  woodGrad.addColorStop(0, '#78502f');
  woodGrad.addColorStop(0.45, '#5f3d22');
  woodGrad.addColorStop(1, '#432915');
  ctx.fillStyle = woodGrad;
  ctx.fillRect(0, 0, WORLD_W, WORLD_H);

  // Subtle horizontal walnut plank seams & wood grain fibers
  ctx.save();
  ctx.strokeStyle = 'rgba(32, 16, 6, 0.28)';
  ctx.lineWidth = 1.5;
  for (let y = 78; y < WORLD_H; y += 92) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(WORLD_W, y);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255, 224, 178, 0.05)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 38; i++) {
    const gy = (i * 23) % WORLD_H;
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.bezierCurveTo(WORLD_W * 0.33, gy + Math.sin(i) * 5, WORLD_W * 0.66, gy - Math.cos(i) * 5, WORLD_W, gy);
    ctx.stroke();
  }
  ctx.restore();

  // 2. Main Sunlit Aged Parchment Workmat with Soft Tabletop Drop Shadow
  const p = LAYOUT.parchmentRect;
  ctx.save();
  ctx.shadowColor = 'rgba(26, 13, 4, 0.52)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 8;
  drawRoundedRect(ctx, p.x, p.y, p.w, p.h, 18);
  const parchGrad = ctx.createRadialGradient(p.x + p.w * 0.24, p.y + p.h * 0.16, 60, p.x + p.w * 0.55, p.y + p.h * 0.55, p.w * 0.85);
  parchGrad.addColorStop(0, '#faf1de');
  parchGrad.addColorStop(0.48, '#f0e2c4');
  parchGrad.addColorStop(0.85, '#e3cea9');
  parchGrad.addColorStop(1, '#d5ba8f');
  ctx.fillStyle = parchGrad;
  ctx.fill();
  ctx.restore();

  // Subtle double-ruled Renaissance manuscript border around parchment
  ctx.save();
  drawRoundedRect(ctx, p.x + 6, p.y + 6, p.w - 12, p.h - 12, 14);
  ctx.strokeStyle = 'rgba(138, 96, 48, 0.34)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  drawRoundedRect(ctx, p.x + 11, p.y + 11, p.w - 22, p.h - 22, 11);
  ctx.strokeStyle = 'rgba(181, 134, 68, 0.22)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  // 3. Delicate Geometric Alchemical Astrolabe Watermark on Parchment
  ctx.save();
  const cx = 590;
  const cy = 282;
  ctx.translate(cx, cy);
  ctx.strokeStyle = 'rgba(154, 112, 58, 0.11)';
  ctx.lineWidth = 1.2;
  for (const rad of [118, 198, 268]) {
    ctx.beginPath();
    ctx.arc(0, 0, rad, 0, Math.PI * 2);
    ctx.stroke();
  }
  // Faint 12-spoke celestial lines
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 6;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * 44, Math.sin(a) * 44);
    ctx.lineTo(Math.cos(a) * 268, Math.sin(a) * 268);
    ctx.stroke();
  }
  ctx.restore();

  // 4. Warm Sunbeams streaming across upper-left leaded skylight
  ctx.save();
  const beamGrad = ctx.createLinearGradient(0, 0, 560, 440);
  beamGrad.addColorStop(0, 'rgba(255, 244, 210, 0.22)');
  beamGrad.addColorStop(0.55, 'rgba(255, 236, 185, 0.06)');
  beamGrad.addColorStop(1, 'rgba(255, 236, 185, 0)');
  ctx.fillStyle = beamGrad;
  ctx.beginPath();
  ctx.moveTo(p.x, p.y);
  ctx.lineTo(p.x + 480, p.y);
  ctx.lineTo(p.x + 760, p.y + 440);
  ctx.lineTo(p.x, p.y + 280);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 5. Hammered Brass Corner Rosettes on the Workmat
  const corners = [
    { x: p.x + 14, y: p.y + 14 },
    { x: p.x + p.w - 14, y: p.y + 14 },
    { x: p.x + 14, y: p.y + p.h - 14 },
    { x: p.x + p.w - 14, y: p.y + p.h - 14 },
  ];
  for (const c of corners) {
    drawBrassRivet(ctx, c.x, c.y, 7);
  }

  // 6. Recessed Brass Essence Manifold Pipes connecting left Vats -> central Benches
  drawManifoldPipes(ctx);

  // 7. Overhead Brass Automaton Gantry Track & Spinning End Gears
  drawGantryTrack(ctx, timeSec);
}

function drawBrassRivet(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.save();
  ctx.shadowColor = 'rgba(42, 24, 9, 0.35)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1.5;
  const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.35, 1, x, y, r);
  g.addColorStop(0, '#fae094');
  g.addColorStop(0.55, '#c7923e');
  g.addColorStop(1, '#7c5218');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#5e3c11';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function drawManifoldPipes(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  // Vertical brass distribution bus between supply vats and benches
  const busX = 216;
  const pipeGrad = ctx.createLinearGradient(busX - 5, 0, busX + 5, 0);
  pipeGrad.addColorStop(0, '#85591f');
  pipeGrad.addColorStop(0.42, '#f0c86d');
  pipeGrad.addColorStop(0.7, '#c28d38');
  pipeGrad.addColorStop(1, '#6f4816');

  ctx.strokeStyle = pipeGrad;
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(busX, 134);
  ctx.lineTo(busX, 642);
  ctx.stroke();

  // Horizontal feeder stubs from each vat to the bus
  const vatYs = [138, 306, 474, 642];
  for (const vy of vatYs) {
    ctx.strokeStyle = '#9e6f2b';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(190, vy);
    ctx.lineTo(busX, vy);
    ctx.stroke();
    drawBrassRivet(ctx, busX, vy, 5.5);
  }

  // Feeders from bus into top & bottom bench rows
  for (const by of [154, 416]) {
    ctx.strokeStyle = '#a97932';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(busX, by);
    ctx.lineTo(252, by);
    ctx.stroke();
    drawBrassRivet(ctx, busX, by, 5.5);
  }

  // Inter-bench brass bridge pipes
  for (const by of [154, 416]) {
    ctx.strokeStyle = '#b48238';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(574, by);
    ctx.lineTo(610, by);
    ctx.stroke();
  }
  ctx.restore();
}

function drawGantryTrack(ctx: CanvasRenderingContext2D, timeSec: number): void {
  const { x1, x2, y } = LAYOUT.gantry;
  ctx.save();

  // Track shadow on parchment
  ctx.fillStyle = 'rgba(58, 34, 14, 0.22)';
  drawRoundedRect(ctx, x1, y - 5, x2 - x1, 16, 8);
  ctx.fill();

  // Main grooved brass rail
  const railGrad = ctx.createLinearGradient(0, y - 9, 0, y + 9);
  railGrad.addColorStop(0, '#f3cd75');
  railGrad.addColorStop(0.35, '#c7923e');
  railGrad.addColorStop(0.65, '#8b5e1d');
  railGrad.addColorStop(1, '#644010');
  ctx.fillStyle = railGrad;
  drawRoundedRect(ctx, x1, y - 8, x2 - x1, 16, 8);
  ctx.fill();
  ctx.strokeStyle = '#53350d';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Dark inner slide channel + engraved rack teeth
  ctx.fillStyle = '#3b240d';
  drawRoundedRect(ctx, x1 + 14, y - 3, x2 - x1 - 28, 6, 3);
  ctx.fill();

  ctx.fillStyle = 'rgba(244, 206, 118, 0.55)';
  for (let tx = x1 + 22; tx < x2 - 22; tx += 14) {
    ctx.fillRect(tx, y - 2, 4, 4);
  }

  // Spinning brass cogwheels at both ends of gantry
  drawCogwheel(ctx, x1 + 2, y, 16, 10, timeSec * 0.45);
  drawCogwheel(ctx, x2 - 2, y, 16, 10, -timeSec * 0.45);

  // Subtle engraved rail caption centered neatly below the rail channel
  ctx.fillStyle = PALETTE.inkSoft;
  ctx.font = '700 8.5px "Avenir Next", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('BRASS AUTOMATON GANTRY', (x1 + x2) / 2, y + 21);

  ctx.restore();
}

export function drawCogwheel(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  teeth: number,
  angle: number
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);

  const outer = radius;
  const inner = radius * 0.76;
  ctx.beginPath();
  for (let i = 0; i < teeth * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i * Math.PI) / teeth;
    const px = Math.cos(a) * r;
    const py = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();

  const grad = ctx.createRadialGradient(-radius * 0.25, -radius * 0.25, 2, 0, 0, radius);
  grad.addColorStop(0, '#fae096');
  grad.addColorStop(0.6, '#c7923e');
  grad.addColorStop(1, '#7a5017');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = '#51330b';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Center axle
  ctx.fillStyle = '#472c10';
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.28, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f2cc72';
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.12, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}
