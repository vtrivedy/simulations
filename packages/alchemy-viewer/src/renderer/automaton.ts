import type { AutomatonArmTask, AutomatonScript, ReagentDef } from '../types';
import { drawRoundedRect, getReagentStyle, getStationAnchor, LAYOUT } from './theme';
import { drawCogwheel } from './workshopBg';

/**
 * Draws Opus Magnum-style articulated Brass Automaton Arms sliding smoothly along
 * the central overhead gantry rail, carrying luminous flasks between Vats, Benches,
 * and Guild Order scrolls whenever the agent's deployed JS script executes!
 */
export function drawBrassAutomata(
  ctx: CanvasRenderingContext2D,
  automata: AutomatonScript[],
  armTasks: AutomatonArmTask[],
  reagents: Record<string, ReagentDef>,
  timeSec: number,
  tickProgress: number // 0..1 animation phase within current tick
): void {
  const { x1, x2, y: railY } = LAYOUT.gantry;
  const activeCount = Math.max(automata.length, armTasks.length);
  if (activeCount === 0) {
    // Draw a single parked brass carriage waiting on the gantry so the track feels tactile
    drawParkedCarriage(ctx, (x1 + x2) * 0.5, railY, timeSec);
    return;
  }

  const slots = Math.min(2, activeCount);
  for (let i = 0; i < slots; i++) {
    const script = automata[i];
    const task = armTasks.find((t) => t.armIndex === i) ?? armTasks[i];

    // Default home position along rail
    const homeX = slots === 1 ? (x1 + x2) * 0.5 : i === 0 ? x1 + (x2 - x1) * 0.34 : x1 + (x2 - x1) * 0.66;

    let baseX = homeX;
    let tipX = homeX + (i === 0 ? -42 : 42);
    let tipY = railY + (i === 0 ? -56 : 56);
    let carryingColor: string | null = null;
    let carryingGlow: string | null = null;
    let carryingLabel = '';

    if (task) {
      const fromPt = getStationAnchor(task.from);
      const toPt = getStationAnchor(task.to);
      // Smooth ease-in-out oscillation along transfer arc so both live playback and paused snapshots look dynamic!
      const rawPhase = (tickProgress + timeSec * 0.42 + i * 0.37) % 1;
      const eased = 0.5 - 0.5 * Math.cos(rawPhase * Math.PI);
      const arcLift = Math.sin(eased * Math.PI) * 28;

      tipX = fromPt.x + (toPt.x - fromPt.x) * eased;
      tipY = fromPt.y + (toPt.y - fromPt.y) * eased - arcLift;

      // Slide gantry carriage horizontally toward the active tip while clamped on rail
      const desiredBaseX = Math.max(x1 + 36, Math.min(x2 - 36, tipX * 0.72 + homeX * 0.28));
      baseX = desiredBaseX;

      const rStyle = getReagentStyle(task.reagentId, reagents);
      carryingColor = rStyle.color;
      carryingGlow = rStyle.glow;
      carryingLabel = task.label || rStyle.shortName;

      // Luminous brass-gold transfer motion trail from source to target
      ctx.save();
      ctx.strokeStyle = carryingGlow;
      ctx.globalAlpha = 0.42;
      ctx.lineWidth = 3.2;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(fromPt.x, fromPt.y);
      ctx.quadraticCurveTo((fromPt.x + toPt.x) * 0.5, (fromPt.y + toPt.y) * 0.5 - 38, toPt.x, toPt.y);
      ctx.stroke();
      ctx.restore();
    } else if (script && script.active) {
      // Gentle idle readiness sweep
      const sway = Math.sin(timeSec * 1.3 + i * 2.1);
      baseX = homeX + sway * 34;
      tipX = baseX + Math.cos(timeSec * 1.1 + i) * 52;
      tipY = railY + (i === 0 ? -48 : 48) + sway * 14;
    }

    drawArticulatedArm(
      ctx,
      baseX,
      railY,
      tipX,
      tipY,
      script?.name ?? task?.automatonName ?? `Auto-${i + 1}`,
      script?.status ?? (task?.isError ? 'error' : 'active'),
      carryingColor,
      carryingGlow,
      carryingLabel,
      timeSec * (task ? 2.2 : 0.6) * (i === 0 ? 1 : -1)
    );
  }
}

function drawParkedCarriage(ctx: CanvasRenderingContext2D, x: number, y: number, timeSec: number): void {
  ctx.save();
  ctx.shadowColor = 'rgba(34, 18, 6, 0.3)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 3;
  const g = ctx.createLinearGradient(x - 22, y - 12, x + 22, y + 12);
  g.addColorStop(0, '#ecd084');
  g.addColorStop(0.5, '#b88332');
  g.addColorStop(1, '#7a5018');
  ctx.fillStyle = g;
  drawRoundedRect(ctx, x - 24, y - 12, 48, 24, 7);
  ctx.fill();
  ctx.strokeStyle = '#53350d';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.shadowBlur = 0;

  drawCogwheel(ctx, x, y, 10, 8, timeSec * 0.25);

  // Subtle status plate sitting in the clear upper gantry lane (never covers engraved rail caption)
  ctx.fillStyle = 'rgba(42, 26, 15, 0.88)';
  drawRoundedRect(ctx, x - 56, y - 26, 112, 15, 5);
  ctx.fill();
  ctx.fillStyle = '#e5cfa8';
  ctx.font = '700 8.5px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText('AUTOMATON: STANDBY', x, y - 15.5);
  ctx.restore();
}

function drawArticulatedArm(
  ctx: CanvasRenderingContext2D,
  bx: number,
  by: number,
  tx: number,
  ty: number,
  name: string,
  status: 'active' | 'idle' | 'error' | 'blocked',
  flaskColor: string | null,
  flaskGlow: string | null,
  carryLabel: string,
  gearSpin: number
): void {
  ctx.save();

  // Compute 2-bone elbow via smooth analytic IK
  const dx = tx - bx;
  const dy = ty - by;
  const dist = Math.hypot(dx, dy);
  const segLen = Math.max(76, dist * 0.56);
  const clampedDist = Math.min(dist, segLen * 1.96);
  const midX = bx + dx * 0.5;
  const midY = by + dy * 0.5;
  const perpH = Math.sqrt(Math.max(12, segLen * segLen - (clampedDist * 0.5) ** 2));
  const nx = dist > 1 ? -dy / dist : 0;
  const ny = dist > 1 ? dx / dist : -1;
  // Bend elbow slightly outward cleanly
  const bendDir = dy >= 0 ? -1 : 1;
  const ex = midX + nx * perpH * 0.55 * bendDir;
  const ey = midY + ny * perpH * 0.55 * bendDir;

  // Soft shadow cast by brass arm onto parchment
  ctx.save();
  ctx.strokeStyle = 'rgba(38, 20, 7, 0.24)';
  ctx.lineWidth = 11;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(bx, by + 6);
  ctx.lineTo(ex, ey + 6);
  ctx.lineTo(tx, ty + 6);
  ctx.stroke();
  ctx.restore();

  // Sliding Brass Track Carriage
  const carGrad = ctx.createLinearGradient(bx - 22, by - 14, bx + 22, by + 14);
  carGrad.addColorStop(0, '#fae096');
  carGrad.addColorStop(0.5, '#c7923e');
  carGrad.addColorStop(1, '#784e18');
  ctx.fillStyle = carGrad;
  drawRoundedRect(ctx, bx - 24, by - 13, 48, 26, 8);
  ctx.fill();
  ctx.strokeStyle = '#4e300c';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Upper & lower brass beam struts
  drawBrassStrut(ctx, bx, by, ex, ey, 9.5);
  drawBrassStrut(ctx, ex, ey, tx, ty, 7.5);

  // Interlocking spinning brass gears at shoulder & elbow!
  drawCogwheel(ctx, bx, by, 13, 10, gearSpin);
  drawCogwheel(ctx, ex, ey, 10, 8, -gearSpin * 1.4);

  // Brass Pincer Claw at Tip
  const clawAngle = Math.atan2(ty - ey, tx - ex);
  ctx.save();
  ctx.translate(tx, ty);
  ctx.rotate(clawAngle);
  ctx.strokeStyle = '#754b14';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(4, 0, 10, -Math.PI * 0.65, -Math.PI * 0.15);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(4, 0, 10, Math.PI * 0.15, Math.PI * 0.65);
  ctx.stroke();
  ctx.restore();

  // Carried Luminous Potion Flask inside the brass pincer!
  if (flaskColor && flaskGlow) {
    ctx.save();
    ctx.shadowColor = flaskGlow;
    ctx.shadowBlur = 14;
    const fg = ctx.createRadialGradient(tx - 3, ty - 3, 2, tx, ty, 12);
    fg.addColorStop(0, '#ffffff');
    fg.addColorStop(0.35, flaskGlow);
    fg.addColorStop(1, flaskColor);
    ctx.fillStyle = fg;
    ctx.beginPath();
    ctx.arc(tx, ty, 10.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#6e4918';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.shadowBlur = 0;

    if (carryLabel) {
      ctx.font = '800 9px "JetBrains Mono", monospace';
      const lw = ctx.measureText(carryLabel).width + 12;
      ctx.fillStyle = 'rgba(38, 23, 12, 0.88)';
      drawRoundedRect(ctx, tx - lw / 2, ty - 26, lw, 15, 5);
      ctx.fill();
      ctx.fillStyle = '#fae6ba';
      ctx.textAlign = 'center';
      ctx.fillText(carryLabel, tx, ty - 15.5);
    }
    ctx.restore();
  }

  // Compact nameplate tag sitting cleanly in the gantry lane (never clipping bench headers!)
  const tagText =
    status === 'error' || status === 'blocked'
      ? `⚠ ${name.slice(0, 11)}: ERR`
      : `⚙ ${name.slice(0, 14)}: ${status.toUpperCase()}`;
  ctx.font = '800 8.5px "JetBrains Mono", monospace';
  const tw = ctx.measureText(tagText).width + 12;
  const tagY = by - 25;
  ctx.fillStyle = status === 'error' || status === 'blocked' ? '#9e261f' : 'rgba(38, 24, 14, 0.92)';
  drawRoundedRect(ctx, bx - tw / 2, tagY, tw, 15, 5);
  ctx.fill();
  ctx.strokeStyle = status === 'error' || status === 'blocked' ? '#ff938b' : '#d4a24c';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = status === 'error' || status === 'blocked' ? '#fff0ee' : '#9ff3ec';
  ctx.textAlign = 'center';
  ctx.fillText(tagText, bx, tagY + 10.5);

  ctx.restore();
}

function drawBrassStrut(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  width: number
): void {
  ctx.save();
  ctx.strokeStyle = '#53350d';
  ctx.lineWidth = width + 2.4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  const grad = ctx.createLinearGradient(x1, y1, x2, y2);
  grad.addColorStop(0, '#c7923e');
  grad.addColorStop(0.5, '#f6d57f');
  grad.addColorStop(1, '#a97528');
  ctx.strokeStyle = grad;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  // Inner brass spine filigree
  ctx.strokeStyle = 'rgba(72, 43, 12, 0.55)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}
