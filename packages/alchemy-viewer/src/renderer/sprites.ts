import type {
  BaseEssenceId,
  BenchState,
  EssenceVatState,
  GuildOrder,
  ReagentDef,
  ScoreBreakdown,
} from '../types';
import { drawRoundedRect, getReagentStyle, LAYOUT, PALETTE, tempToFlameColor } from './theme';

export interface HitRegion {
  id: string;
  kind: 'vat' | 'bench' | 'order' | 'recipe';
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  body: string;
}

/**
 * Draws the 4 hand-blown glass Essence Supply Vats on walnut pedestals along the left.
 */
export function drawEssenceVats(
  ctx: CanvasRenderingContext2D,
  vats: Record<BaseEssenceId, EssenceVatState>,
  reagents: Record<string, ReagentDef>,
  timeSec: number,
  hits: HitRegion[]
): void {
  const order: BaseEssenceId[] = ['aether', 'cinder', 'brine', 'verdant'];

  for (const id of order) {
    const vat = vats[id];
    const r = LAYOUT.vats[id];
    const style = getReagentStyle(id, reagents, 1);

    hits.push({
      id: `vat:${id}`,
      kind: 'vat',
      x: r.x,
      y: r.y,
      w: r.w,
      h: r.h,
      title: `${vat.name} Supply Vat`,
      body: `Stock: ${vat.qty} / ${vat.maxQty} units\nRegen: +${vat.regenPerTick.toFixed(1)}/tick\nBase Tier-1 Essence`,
    });

    ctx.save();

    // Soft tabletop drop shadow under walnut plinth
    ctx.shadowColor = 'rgba(42, 24, 9, 0.25)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 5;
    drawRoundedRect(ctx, r.x, r.y, r.w, r.h, 14);
    const cardGrad = ctx.createLinearGradient(r.x, r.y, r.x, r.y + r.h);
    cardGrad.addColorStop(0, '#f7eedc');
    cardGrad.addColorStop(1, '#e7d5b5');
    ctx.fillStyle = cardGrad;
    ctx.fill();
    ctx.restore();

    ctx.save();
    drawRoundedRect(ctx, r.x, r.y, r.w, r.h, 14);
    ctx.strokeStyle = 'rgba(150, 108, 52, 0.45)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Brass title plate at top
    ctx.fillStyle = PALETTE.inkDark;
    ctx.font = '700 12px "Palatino Linotype", Georgia, serif';
    ctx.textAlign = 'left';
    ctx.fillText(style.shortName.toUpperCase(), r.x + 11, r.y + 19);

    // Regen badge top-right
    ctx.fillStyle = 'rgba(130, 88, 36, 0.14)';
    drawRoundedRect(ctx, r.x + r.w - 48, r.y + 7, 39, 17, 6);
    ctx.fill();
    ctx.fillStyle = PALETTE.inkSepia;
    ctx.font = '700 9.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`+${vat.regenPerTick}/t`, r.x + r.w - 28.5, r.y + 18.5);

    // Glass Cylinder Vat (left side of card)
    const vx = r.x + 16;
    const vy = r.y + 32;
    const vw = 52;
    const vh = 96;

    // Glass cylinder interior
    ctx.save();
    drawRoundedRect(ctx, vx, vy, vw, vh, 12);
    ctx.fillStyle = 'rgba(255, 252, 244, 0.72)';
    ctx.fill();
    ctx.clip();

    // Animated shimmering liquid level
    const fillRatio = Math.max(0.08, Math.min(0.96, vat.levelRatio));
    const liqH = vh * fillRatio;
    const liqY = vy + vh - liqH;
    const waveOffset = Math.sin(timeSec * 2.6 + r.y * 0.03) * 2.5;

    const liqGrad = ctx.createLinearGradient(vx, liqY, vx + vw, vy + vh);
    liqGrad.addColorStop(0, style.glow);
    liqGrad.addColorStop(0.35, style.color);
    liqGrad.addColorStop(1, shadeHex(style.color, -28));
    ctx.fillStyle = liqGrad;

    ctx.beginPath();
    ctx.moveTo(vx, vy + vh);
    ctx.lineTo(vx, liqY + waveOffset);
    ctx.quadraticCurveTo(vx + vw * 0.25, liqY - waveOffset, vx + vw * 0.5, liqY + waveOffset * 0.5);
    ctx.quadraticCurveTo(vx + vw * 0.75, liqY + waveOffset * 1.4, vx + vw, liqY - waveOffset * 0.6);
    ctx.lineTo(vx + vw, vy + vh);
    ctx.closePath();
    ctx.fill();

    // Luminous meniscus highlight
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(vx + 3, liqY + waveOffset);
    ctx.quadraticCurveTo(vx + vw * 0.5, liqY - waveOffset, vx + vw - 3, liqY - waveOffset * 0.4);
    ctx.stroke();

    // Rising alchemical bubbles inside the vat
    for (let b = 0; b < 5; b++) {
      const phase = ((timeSec * (0.45 + b * 0.12) + b * 0.23 + r.y * 0.01) % 1);
      const bx = vx + 10 + ((b * 11) % (vw - 20)) + Math.sin(timeSec * 3 + b) * 2;
      const by = vy + vh - 6 - phase * Math.max(12, liqH - 12);
      const br = 1.6 + (b % 3) * 0.9;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fill();
    }

    // Glass specular reflection streak
    ctx.fillStyle = 'rgba(255, 255, 255, 0.36)';
    drawRoundedRect(ctx, vx + 6, vy + 6, 7, vh - 12, 4);
    ctx.fill();
    ctx.restore();

    // Glass outer rim & brass graduation ticks
    drawRoundedRect(ctx, vx, vy, vw, vh, 12);
    ctx.strokeStyle = '#8b683b';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.strokeStyle = 'rgba(84, 54, 24, 0.5)';
    ctx.lineWidth = 1;
    for (let t = 1; t <= 4; t++) {
      const ty = vy + (vh * t) / 5;
      ctx.beginPath();
      ctx.moveTo(vx + vw - 8, ty);
      ctx.lineTo(vx + vw - 2, ty);
      ctx.stroke();
    }

    // Brass collar top & walnut pedestal bottom
    const brassGrad = ctx.createLinearGradient(vx - 3, 0, vx + vw + 3, 0);
    brassGrad.addColorStop(0, '#84581d');
    brassGrad.addColorStop(0.45, '#f2cc70');
    brassGrad.addColorStop(1, '#784e18');
    ctx.fillStyle = brassGrad;
    drawRoundedRect(ctx, vx - 3, vy - 4, vw + 6, 8, 4);
    ctx.fill();
    drawRoundedRect(ctx, vx - 4, vy + vh - 3, vw + 8, 9, 4);
    ctx.fill();

    // Right side of vat card: large tactile inventory readout & circular gauge
    const rx = r.x + 102;
    ctx.fillStyle = PALETTE.inkDark;
    ctx.font = '800 22px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`×${vat.qty}`, rx, r.y + 72);

    ctx.fillStyle = PALETTE.inkSoft;
    ctx.font = '700 9.5px "Avenir Next", sans-serif';
    ctx.fillText('STOCK', rx, r.y + 86);

    // Circular Brass Fill Ring
    const ringY = r.y + 114;
    ctx.beginPath();
    ctx.arc(rx, ringY, 15, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(130, 88, 36, 0.22)';
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(rx, ringY, 15, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * fillRatio);
    ctx.strokeStyle = style.color;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.fillStyle = PALETTE.inkSepia;
    ctx.font = '700 8.5px "JetBrains Mono", monospace';
    ctx.fillText(`${Math.round(fillRatio * 100)}%`, rx, ringY + 3);

    ctx.restore();
  }
}

/**
 * Draws the 4 Animated Renaissance Workbenches in the central 2x2 arena.
 */
export function drawWorkbenches(
  ctx: CanvasRenderingContext2D,
  benches: Record<string, BenchState>,
  reagents: Record<string, ReagentDef>,
  timeSec: number,
  hits: HitRegion[]
): void {
  const benchIds = ['crucible', 'distiller', 'condenser', 'catalyst_rig'] as const;

  for (const id of benchIds) {
    const b = benches[id];
    const r = LAYOUT.benches[id];

    hits.push({
      id: `bench:${id}`,
      kind: 'bench',
      x: r.x,
      y: r.y,
      w: r.w,
      h: r.h,
      title: `${b.name} (Lv.${b.level})`,
      body:
        `Integrity: ${Math.round(b.hp)}/${b.maxHp}%\n` +
        `Temperature: ${Math.round(b.temp)}°` +
        (b.activeOutput ? `\nLast Output: ${getReagentStyle(b.activeOutput, reagents).name}` : '') +
        (b.lastYieldPct != null ? ` (${Math.round(b.lastYieldPct)}% yield)` : '') +
        (b.lastHint ? `\nTelemetry: ${b.lastHint}` : ''),
    });

    ctx.save();

    // Workbench tabletop plinth & warm shadow
    ctx.shadowColor = b.blowout ? 'rgba(184, 34, 24, 0.48)' : 'rgba(42, 24, 9, 0.28)';
    ctx.shadowBlur = b.blowout ? 22 : 14;
    ctx.shadowOffsetY = 6;
    drawRoundedRect(ctx, r.x, r.y, r.w, r.h, 16);
    const bgGrad = ctx.createLinearGradient(r.x, r.y, r.x, r.y + r.h);
    if (b.blowout) {
      bgGrad.addColorStop(0, '#f5dfd8');
      bgGrad.addColorStop(1, '#e6beb4');
    } else if (b.busy) {
      bgGrad.addColorStop(0, '#fcf4e3');
      bgGrad.addColorStop(1, '#eedab6');
    } else {
      bgGrad.addColorStop(0, '#f7eedb');
      bgGrad.addColorStop(1, '#e8d6b4');
    }
    ctx.fillStyle = bgGrad;
    ctx.fill();
    ctx.restore();

    ctx.save();
    // Brass border (gilded thicker border for Lv.2 upgraded benches!)
    drawRoundedRect(ctx, r.x, r.y, r.w, r.h, 16);
    ctx.strokeStyle = b.blowout
      ? PALETTE.crimson
      : b.level >= 2
      ? '#c78d24'
      : 'rgba(155, 111, 52, 0.55)';
    ctx.lineWidth = b.blowout ? 2.6 : b.level >= 2 ? 2.4 : 1.6;
    ctx.stroke();

    // Header strip: Bench Name + Lv Badge + Integrity HP Bar
    ctx.fillStyle = PALETTE.inkDark;
    ctx.font = '700 14px "Palatino Linotype", Georgia, serif';
    ctx.textAlign = 'left';
    ctx.fillText(b.name, r.x + 14, r.y + 23);

    // Level badge
    const lvX = r.x + 14 + ctx.measureText(b.name).width + 8;
    ctx.fillStyle = b.level >= 2 ? 'rgba(212, 162, 76, 0.34)' : 'rgba(110, 76, 48, 0.14)';
    drawRoundedRect(ctx, lvX, r.y + 10, 34, 16, 6);
    ctx.fill();
    ctx.fillStyle = b.level >= 2 ? '#784c0a' : PALETTE.inkSepia;
    ctx.font = '800 9.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`Lv.${b.level}`, lvX + 17, r.y + 21);

    // Integrity HP bar (top-right)
    const hpW = 86;
    const hpX = r.x + r.w - hpW - 14;
    const hpY = r.y + 13;
    const hpRatio = Math.max(0, Math.min(1, b.hp / b.maxHp));
    ctx.fillStyle = 'rgba(72, 46, 24, 0.18)';
    drawRoundedRect(ctx, hpX, hpY, hpW, 10, 5);
    ctx.fill();
    ctx.fillStyle = hpRatio > 0.6 ? PALETTE.emerald : hpRatio > 0.32 ? '#df8b28' : PALETTE.crimson;
    drawRoundedRect(ctx, hpX, hpY, Math.max(4, hpW * hpRatio), 10, 5);
    ctx.fill();

    ctx.fillStyle = PALETTE.inkSepia;
    ctx.font = '700 9.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.fillText(`HP ${Math.round(b.hp)}%`, hpX - 6, hpY + 8.5);

    // Draw unique hand-crafted alchemical apparatus on the left/center of the bench
    const appCx = r.x + 112;
    const appCy = r.y + 114;
    const outStyle = b.activeOutput ? getReagentStyle(b.activeOutput, reagents) : null;
    const liquidColor = outStyle?.color ?? (b.activeInputs ? getReagentStyle(b.activeInputs[0], reagents).color : '#c4a678');
    const liquidGlow = outStyle?.glow ?? '#fae2aa';

    if (id === 'crucible') {
      drawCrucibleApparatus(ctx, appCx, appCy, b, liquidColor, liquidGlow, timeSec);
    } else if (id === 'distiller') {
      drawDistillerApparatus(ctx, appCx, appCy, b, liquidColor, liquidGlow, timeSec);
    } else if (id === 'condenser') {
      drawCondenserApparatus(ctx, appCx, appCy, b, liquidColor, liquidGlow, timeSec);
    } else {
      drawCatalystRigApparatus(ctx, appCx, appCy, b, liquidColor, liquidGlow, timeSec);
    }

    // Right side of bench: Analog Brass Temperature Dial (100–500°) + Live Reaction Readout
    const dialCx = r.x + r.w - 64;
    const dialCy = r.y + 84;
    drawBrassTempGauge(ctx, dialCx, dialCy, 36, b.temp, b.blowout);

    // Live inputs / output micro-strip below gauge
    const infoX = r.x + 194;
    const infoY = r.y + 132;
    if (b.activeInputs && b.activeInputs.length === 2) {
      const sA = getReagentStyle(b.activeInputs[0], reagents);
      const sB = getReagentStyle(b.activeInputs[1], reagents);
      drawMiniReagentPill(ctx, infoX, infoY, sA.shortName, sA.color);
      drawMiniReagentPill(ctx, infoX, infoY + 22, `+ ${sB.shortName}`, sB.color);
    } else {
      ctx.fillStyle = PALETTE.inkSoft;
      ctx.font = '600 10.5px "Avenir Next", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Standby Apparatus', r.x + r.w - 64, infoY + 18);
    }

    // Active yield / thermal hint / repair / blowout floating parchment banner
    if (b.blowout) {
      drawBlowoutVFX(ctx, appCx, appCy - 6, r, b.blowoutDamage ?? 32, timeSec);
    } else if (b.repaired) {
      drawFloatingBadge(ctx, r.x + r.w * 0.5, r.y + 44, '🔧 BENCH REPAIRED +HP', '#267847', '#f1fff4');
    } else if (b.busy && b.lastYieldPct != null) {
      const outName = outStyle ? outStyle.shortName : 'Product';
      const isHigh = b.lastYieldPct >= 82;
      const isLow = b.lastYieldPct < 45;
      const bg = isHigh ? '#2d7a47' : isLow ? '#b8681f' : '#855c24';
      const qtyTxt = b.lastYieldQty ? ` +${b.lastYieldQty} ${outName}` : '';
      const prefix = b.fromAutomaton ? '⚙ ' : '⚗ ';
      drawFloatingBadge(
        ctx,
        r.x + r.w * 0.5,
        r.y + 44,
        `${prefix}${Math.round(b.lastYieldPct)}% YIELD!${qtyTxt}`,
        bg,
        '#fff9eb'
      );
      if (b.lastHint && !isHigh) {
        ctx.fillStyle = '#7c4516';
        ctx.font = '700 9.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(b.lastHint.slice(0, 34), r.x + r.w * 0.5, r.y + r.h - 10);
      }
    }

    ctx.restore();
  }
}

function drawCrucibleApparatus(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  b: BenchState,
  liqColor: string,
  liqGlow: string,
  timeSec: number
): void {
  ctx.save();
  // Warm hearth glow cast onto parchment
  const glowR = b.busy ? 66 : 44;
  const hearth = ctx.createRadialGradient(cx, cy + 28, 6, cx, cy + 26, glowR);
  const fl = tempToFlameColor(b.temp);
  hearth.addColorStop(0, b.busy ? 'rgba(255, 148, 42, 0.45)' : 'rgba(235, 130, 42, 0.18)');
  hearth.addColorStop(1, 'rgba(255, 148, 42, 0)');
  ctx.fillStyle = hearth;
  ctx.beginPath();
  ctx.arc(cx, cy + 24, glowR, 0, Math.PI * 2);
  ctx.fill();

  // Iron & bronze tripod brazier base
  ctx.fillStyle = '#4c3422';
  drawRoundedRect(ctx, cx - 44, cy + 36, 88, 12, 5);
  ctx.fill();
  ctx.strokeStyle = '#8b622c';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(cx - 32, cy + 36);
  ctx.lineTo(cx - 24, cy + 12);
  ctx.moveTo(cx + 32, cy + 36);
  ctx.lineTo(cx + 24, cy + 12);
  ctx.stroke();

  // Animated multi-tongue hearth flame scaled by temperature (100–500°)
  const flameIntensity = Math.max(0.28, (b.temp - 80) / 420);
  const flicker = Math.sin(timeSec * 14) * 3;
  const flameH = 16 + flameIntensity * 22 + flicker * 0.4;
  for (let i = -1; i <= 1; i++) {
    const fx = cx + i * 13;
    const fh = flameH * (i === 0 ? 1.12 : 0.8);
    ctx.fillStyle = fl.outer;
    ctx.beginPath();
    ctx.moveTo(fx - 9, cy + 36);
    ctx.quadraticCurveTo(fx - 7 + flicker * 0.4, cy + 36 - fh * 0.6, fx + flicker * 0.5, cy + 36 - fh);
    ctx.quadraticCurveTo(fx + 7 + flicker * 0.4, cy + 36 - fh * 0.6, fx + 9, cy + 36);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = fl.core;
    ctx.beginPath();
    ctx.moveTo(fx - 4, cy + 36);
    ctx.quadraticCurveTo(fx, cy + 36 - fh * 0.62, fx + flicker * 0.25, cy + 36 - fh * 0.68);
    ctx.quadraticCurveTo(fx + 4, cy + 36 - fh * 0.5, fx + 4, cy + 36);
    ctx.closePath();
    ctx.fill();
  }

  // Hammered bronze Crucible cauldron bowl
  const bowlGrad = ctx.createLinearGradient(cx - 42, cy - 16, cx + 42, cy + 20);
  bowlGrad.addColorStop(0, '#a06a2e');
  bowlGrad.addColorStop(0.35, '#e8bc66');
  bowlGrad.addColorStop(0.75, '#8c5a22');
  bowlGrad.addColorStop(1, '#593511');
  ctx.fillStyle = bowlGrad;
  ctx.beginPath();
  ctx.moveTo(cx - 40, cy - 12);
  ctx.bezierCurveTo(cx - 42, cy + 22, cx + 42, cy + 22, cx + 40, cy - 12);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#523010';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Luminous bubbling molten surface inside crucible rim
  ctx.fillStyle = b.busy ? liqColor : '#7c654a';
  ctx.beginPath();
  ctx.ellipse(cx, cy - 12, 37, 10, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#e5b860';
  ctx.lineWidth = 2.4;
  ctx.stroke();

  if (b.busy) {
    // Glowing bubbles & rising vapor wisps
    for (let i = 0; i < 6; i++) {
      const p = (timeSec * 1.4 + i * 0.19) % 1;
      const bx = cx - 22 + ((i * 11) % 44);
      const by = cy - 14 - p * 34;
      ctx.fillStyle = i % 2 === 0 ? liqGlow : 'rgba(255, 255, 255, 0.7)';
      ctx.globalAlpha = 1 - p;
      ctx.beginPath();
      ctx.arc(bx + Math.sin(timeSec * 4 + i) * 3, by, 2.2 + (1 - p) * 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  ctx.restore();
}

function drawDistillerApparatus(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  b: BenchState,
  liqColor: string,
  liqGlow: string,
  timeSec: number
): void {
  ctx.save();
  // Walnut base stand
  ctx.fillStyle = '#5c3c22';
  drawRoundedRect(ctx, cx - 54, cy + 36, 108, 10, 4);
  ctx.fill();

  // Left round-bottom boiling alembic flask
  const lx = cx - 32;
  const ly = cy + 12;
  drawGlassFlask(ctx, lx, ly, 24, b.busy ? liqColor : '#bfa57c', b.busy ? liqGlow : '#e8d5b3', b.busy, timeSec);

  // Spiraling hand-blown glass Graham condenser tube bridging left -> right
  ctx.strokeStyle = '#9cc9db';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(lx, ly - 32);
  ctx.quadraticCurveTo(lx + 12, cy - 42, cx + 6, cy - 34);
  ctx.stroke();

  // Glass spiral coil
  const sx = cx + 22;
  ctx.strokeStyle = 'rgba(130, 195, 224, 0.85)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  for (let i = 0; i <= 28; i++) {
    const t = i / 28;
    const x = sx + Math.sin(t * Math.PI * 6) * 14;
    const y = cy - 30 + t * 44;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Animated luminous distillate droplet sliding down the spiral!
  if (b.busy) {
    for (let d = 0; d < 3; d++) {
      const t = (timeSec * 0.9 + d * 0.33) % 1;
      const dx = sx + Math.sin(t * Math.PI * 6) * 14;
      const dy = cy - 30 + t * 44;
      ctx.fillStyle = liqGlow;
      ctx.shadowColor = liqColor;
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.arc(dx, dy, 3.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.shadowBlur = 0;
  }

  // Right receiving collector flask
  drawGlassFlask(ctx, sx, cy + 22, 16, b.busy ? liqColor : '#c5ae86', liqGlow, b.busy, timeSec + 1);

  ctx.restore();
}

function drawCondenserApparatus(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  b: BenchState,
  liqColor: string,
  liqGlow: string,
  timeSec: number
): void {
  ctx.save();
  // Copper cooling fins along sides
  ctx.fillStyle = '#b9783e';
  for (let f = -2; f <= 2; f++) {
    drawRoundedRect(ctx, cx - 50, cy + f * 12 - 3, 100, 5, 2.5);
    ctx.fill();
  }

  // Frosted blue-silver glass cooling cylinder
  const frostGrad = ctx.createLinearGradient(cx - 34, cy - 34, cx + 34, cy + 36);
  frostGrad.addColorStop(0, 'rgba(218, 244, 255, 0.92)');
  frostGrad.addColorStop(0.5, 'rgba(150, 212, 236, 0.78)');
  frostGrad.addColorStop(1, 'rgba(110, 178, 210, 0.85)');
  ctx.fillStyle = frostGrad;
  drawRoundedRect(ctx, cx - 32, cy - 34, 64, 70, 14);
  ctx.fill();
  ctx.strokeStyle = '#5a8ea8';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Inner condensing core chamber
  ctx.fillStyle = b.busy ? liqColor : '#7daec2';
  drawRoundedRect(ctx, cx - 18, cy - 18, 36, 42, 9);
  ctx.fill();

  // Animated swirling frost crystals & mist wisps
  for (let i = 0; i < 6; i++) {
    const a = timeSec * 1.4 + (i * Math.PI) / 3;
    const rx = cx + Math.cos(a) * (b.busy ? 22 : 16);
    const ry = cy + Math.sin(a * 1.3) * 18;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.beginPath();
    ctx.arc(rx, ry, b.busy ? 2.5 : 1.6, 0, Math.PI * 2);
    ctx.fill();
  }

  // Brass top & bottom pressure caps
  ctx.fillStyle = '#c7923e';
  drawRoundedRect(ctx, cx - 36, cy - 39, 72, 9, 4);
  ctx.fill();
  drawRoundedRect(ctx, cx - 36, cy + 34, 72, 10, 4);
  ctx.fill();

  if (b.busy) {
    ctx.strokeStyle = liqGlow;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy + 2, 12 + Math.sin(timeSec * 5) * 3, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

function drawCatalystRigApparatus(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  b: BenchState,
  liqColor: string,
  liqGlow: string,
  timeSec: number
): void {
  ctx.save();
  // Gilded astrolabe pedestal
  ctx.fillStyle = '#754e1d';
  drawRoundedRect(ctx, cx - 42, cy + 36, 84, 10, 4);
  ctx.fill();

  // Rotating outer & inner gilded brass gimbal rings
  const spin = b.busy ? timeSec * 1.9 : timeSec * 0.35;
  ctx.save();
  ctx.translate(cx, cy - 2);

  // Outer brass ring
  ctx.strokeStyle = '#c7923e';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.ellipse(0, 0, 42, 34, spin * 0.4, 0, Math.PI * 2);
  ctx.stroke();

  // Inner tilted brass ring
  ctx.strokeStyle = '#f2c96b';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.ellipse(0, 0, 32, 18, -spin * 0.8, 0, Math.PI * 2);
  ctx.stroke();

  // Orbiting gold catalyst beads
  for (let i = 0; i < 3; i++) {
    const a = spin + (i * Math.PI * 2) / 3;
    const px = Math.cos(a) * 38;
    const py = Math.sin(a) * 28;
    ctx.fillStyle = b.activeCatalyst || b.busy ? '#ffea8a' : '#d4a24c';
    ctx.beginPath();
    ctx.arc(px, py, 3.6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Suspended crystal alembic heart at center
  drawGlassFlask(ctx, cx, cy + 4, 21, b.busy ? liqColor : '#9d7cc4', b.busy ? liqGlow : '#dbc8f7', b.busy, timeSec);

  // Catalyst tag if active
  if (b.activeCatalyst) {
    ctx.fillStyle = '#7b4f0f';
    ctx.font = '800 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    const catName = b.activeCatalyst.replace(/_/g, ' ').toUpperCase();
    ctx.fillText(`★ CAT: ${catName}`, cx, cy + 58);
  }
  ctx.restore();
}

function drawGlassFlask(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  color: string,
  glow: string,
  bubbling: boolean,
  timeSec: number
): void {
  ctx.save();
  // Flask neck
  ctx.fillStyle = 'rgba(245, 250, 255, 0.72)';
  ctx.fillRect(cx - r * 0.28, cy - r * 1.48, r * 0.56, r * 0.62);
  ctx.strokeStyle = '#8b6d46';
  ctx.lineWidth = 1.4;
  ctx.strokeRect(cx - r * 0.28, cy - r * 1.48, r * 0.56, r * 0.62);

  // Flask bulb
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 252, 245, 0.76)';
  ctx.fill();

  ctx.save();
  ctx.clip();
  const fillY = cy - r * 0.12 + Math.sin(timeSec * 3) * 1.6;
  const g = ctx.createRadialGradient(cx - r * 0.2, cy + r * 0.1, 2, cx, cy, r);
  g.addColorStop(0, glow);
  g.addColorStop(0.55, color);
  g.addColorStop(1, shadeHex(color, -32));
  ctx.fillStyle = g;
  ctx.fillRect(cx - r, fillY, r * 2, r * 1.4);

  if (bubbling) {
    for (let i = 0; i < 4; i++) {
      const p = (timeSec * 1.6 + i * 0.27) % 1;
      const bx = cx - r * 0.4 + i * r * 0.28;
      const by = cy + r * 0.6 - p * r * 0.9;
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.beginPath();
      ctx.arc(bx, by, 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  // Bulb glass rim & specular curve
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.strokeStyle = '#8b683b';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.76, -Math.PI * 0.85, -Math.PI * 0.45);
  ctx.stroke();

  ctx.restore();
}

function drawBrassTempGauge(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  temp: number,
  danger: boolean
): void {
  ctx.save();
  // Brass bezel
  const bezel = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.3, 4, cx, cy, r + 4);
  bezel.addColorStop(0, '#fae096');
  bezel.addColorStop(0.65, '#c7923e');
  bezel.addColorStop(1, '#6f4814');
  ctx.fillStyle = bezel;
  ctx.beginPath();
  ctx.arc(cx, cy, r + 4, 0, Math.PI * 2);
  ctx.fill();

  // Cream parchment dial face
  ctx.fillStyle = danger ? '#fce3df' : '#fcf5e6';
  ctx.beginPath();
  ctx.arc(cx, cy, r - 1, 0, Math.PI * 2);
  ctx.fill();

  // Colored temperature zone arc (100° -> 500°)
  const startA = Math.PI * 0.78;
  const sweep = Math.PI * 1.44;
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.arc(cx, cy, r - 7, startA, startA + sweep * 0.42);
  ctx.strokeStyle = '#53a8d8';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, r - 7, startA + sweep * 0.42, startA + sweep * 0.78);
  ctx.strokeStyle = '#e59a34';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, r - 7, startA + sweep * 0.78, startA + sweep);
  ctx.strokeStyle = '#d63e36';
  ctx.stroke();

  // Swinging needle
  const norm = Math.max(0, Math.min(1, (temp - 100) / 400));
  const needleA = startA + norm * sweep;
  ctx.strokeStyle = '#9c221b';
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(needleA) * (r - 9), cy + Math.sin(needleA) * (r - 9));
  ctx.stroke();

  // Center pin
  ctx.fillStyle = '#543511';
  ctx.beginPath();
  ctx.arc(cx, cy, 3.6, 0, Math.PI * 2);
  ctx.fill();

  // Digital temperature readout at bottom of gauge
  ctx.fillStyle = danger ? PALETTE.crimson : PALETTE.inkDark;
  ctx.font = '800 11px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`${Math.round(temp)}°`, cx, cy + r - 8);
  ctx.restore();
}

function drawBlowoutVFX(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: { x: number; y: number; w: number; h: number },
  damage: number,
  timeSec: number
): void {
  ctx.save();
  const pulse = (Math.sin(timeSec * 8) + 1) * 0.5;

  // Expanding shockwave ring
  ctx.strokeStyle = `rgba(214, 62, 54, ${0.55 + pulse * 0.3})`;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy, 34 + pulse * 18, 0, Math.PI * 2);
  ctx.stroke();

  // Charcoal soot clouds
  for (let i = 0; i < 7; i++) {
    const a = (i * Math.PI * 2) / 7 + timeSec * 0.5;
    const dist = 16 + (i % 3) * 14;
    const sx = cx + Math.cos(a) * dist;
    const sy = cy - 10 + Math.sin(a) * dist * 0.65;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(54, 42, 36, 0.62)' : 'rgba(92, 68, 52, 0.44)';
    ctx.beginPath();
    ctx.arc(sx, sy, 12 + (i % 2) * 6, 0, Math.PI * 2);
    ctx.fill();
  }

  // Flying molten orange sparks
  for (let s = 0; s < 10; s++) {
    const a = (s * Math.PI * 2) / 10 + timeSec * 1.4;
    const d = 24 + ((timeSec * 55 + s * 11) % 32);
    ctx.fillStyle = s % 2 === 0 ? '#ffcf54' : '#ff5e3a';
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.75, 2.6, 0, Math.PI * 2);
    ctx.fill();
  }

  // Bold crimson blowout banner
  drawFloatingBadge(
    ctx,
    r.x + r.w * 0.5,
    r.y + 44,
    `💥 EXOTHERMIC BLOWOUT! -${Math.round(damage)} HP`,
    '#b82820',
    '#fff6f2'
  );
  ctx.restore();
}

function drawFloatingBadge(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  text: string,
  bg: string,
  fg: string
): void {
  ctx.save();
  ctx.font = '800 10.5px "JetBrains Mono", monospace';
  const tw = ctx.measureText(text).width;
  const bw = tw + 16;
  const bh = 21;
  ctx.shadowColor = 'rgba(32, 16, 6, 0.28)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = bg;
  drawRoundedRect(ctx, cx - bw / 2, cy - bh / 2, bw, bh, 99);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.fillText(text, cx, cy + 3.5);
  ctx.restore();
}

function drawMiniReagentPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  label: string,
  color: string
): void {
  ctx.save();
  ctx.fillStyle = 'rgba(72, 46, 24, 0.1)';
  drawRoundedRect(ctx, x, y, 118, 18, 6);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x + 9, y + 9, 4.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = PALETTE.inkDark;
  ctx.font = '700 10px "Avenir Next", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(label, x + 17, y + 12.5);
  ctx.restore();
}

/**
 * Draws the right-hand column: Ornate Brass Peak 15t Value Rate Medallion
 * + Floating Cream-Parchment Guild Order Scrolls with scarlet wax seals.
 */
export function drawGuildOrdersAndPeakMedallion(
  ctx: CanvasRenderingContext2D,
  orders: GuildOrder[],
  score: ScoreBreakdown,
  reagents: Record<string, ReagentDef>,
  tick: number,
  hits: HitRegion[]
): void {
  // 1. Ornate Brass Peak Value Rate Medallion
  const pm = LAYOUT.peakMedallion;
  ctx.save();
  ctx.shadowColor = 'rgba(42, 24, 9, 0.34)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 5;
  drawRoundedRect(ctx, pm.x, pm.y, pm.w, pm.h, 16);
  const medGrad = ctx.createLinearGradient(pm.x, pm.y, pm.x + pm.w, pm.y + pm.h);
  medGrad.addColorStop(0, '#462c18');
  medGrad.addColorStop(1, '#2c1a0d');
  ctx.fillStyle = medGrad;
  ctx.fill();
  ctx.restore();

  ctx.save();
  drawRoundedRect(ctx, pm.x, pm.y, pm.w, pm.h, 16);
  ctx.strokeStyle = '#d4a24c';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = '#dec69b';
  ctx.font = '800 9.5px "Avenir Next", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('ROLLING 15t VALUE RATE', pm.x + 14, pm.y + 22);

  // Peak badge top-right
  ctx.fillStyle = 'rgba(242, 201, 107, 0.2)';
  drawRoundedRect(ctx, pm.x + pm.w - 66, pm.y + 10, 54, 16, 6);
  ctx.fill();
  ctx.fillStyle = '#f5cf72';
  ctx.font = '800 9px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText('ANTI-GRIND', pm.x + pm.w - 39, pm.y + 21);

  // Big Peak Rate Number
  ctx.fillStyle = '#fae094';
  ctx.font = '800 28px "JetBrains Mono", monospace';
  ctx.textAlign = 'left';
  ctx.fillText(`${score.peak15tRate.toFixed(1)}`, pm.x + 14, pm.y + 62);
  ctx.fillStyle = '#c8aa7a';
  ctx.font = '700 12px "JetBrains Mono", monospace';
  ctx.fillText('val/t PEAK', pm.x + 114, pm.y + 60);

  // Live current 15t rate vs Peak progress bar
  const ratio = score.peak15tRate > 0 ? Math.min(1, score.current15tRate / Math.max(1, score.peak15tRate)) : 0;
  ctx.fillStyle = 'rgba(255, 240, 212, 0.14)';
  drawRoundedRect(ctx, pm.x + 14, pm.y + 76, pm.w - 28, 9, 5);
  ctx.fill();
  ctx.fillStyle = '#4ecdc4';
  drawRoundedRect(ctx, pm.x + 14, pm.y + 76, Math.max(4, (pm.w - 28) * ratio), 9, 5);
  ctx.fill();

  ctx.fillStyle = '#dec9a8';
  ctx.font = '600 10.5px "JetBrains Mono", monospace';
  ctx.fillText(`Current 15t: ${score.current15tRate.toFixed(1)}/t`, pm.x + 14, pm.y + 105);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#f2c96b';
  ctx.fillText(`Score ${score.totalScore.toFixed(0)}`, pm.x + pm.w - 14, pm.y + 105);
  ctx.restore();

  // 2. Floating Guild Order Scrolls
  const col = LAYOUT.ordersColumn;
  ctx.save();
  ctx.fillStyle = PALETTE.inkSepia;
  ctx.font = '800 10.5px "Palatino Linotype", Georgia, serif';
  ctx.textAlign = 'left';
  ctx.fillText('GUILD COMMISSION SCROLLS', col.x + 4, col.y + 12);
  ctx.restore();

  const visibleOrders = orders.slice(0, 4);
  const scrollH = 114;
  const gap = 14;

  visibleOrders.forEach((ord, idx) => {
    const sx = col.x;
    const sy = col.y + 22 + idx * (scrollH + gap);
    const sw = col.w;
    const style = getReagentStyle(ord.compoundId, reagents, ord.tier);
    const remaining = Math.max(0, ord.deadlineTick - tick);

    hits.push({
      id: `order:${ord.id}`,
      kind: 'order',
      x: sx,
      y: sy,
      w: sw,
      h: scrollH,
      title: `Guild Order: ${ord.compoundName}`,
      body:
        `Tier ${ord.tier} Commission\n` +
        `Progress: ${ord.qtyDelivered}/${ord.qtyRequired}\n` +
        `Payout: +${ord.rewardGold} gold\n` +
        (ord.fulfilled ? `Status: FULFILLED at T${ord.fulfilledTick ?? tick}` : `Deadline: T${ord.deadlineTick} (${remaining}t left)`),
    });

    ctx.save();
    // Scroll shadow
    ctx.shadowColor = 'rgba(42, 24, 9, 0.25)';
    ctx.shadowBlur = 11;
    ctx.shadowOffsetY = 4;

    // Cream parchment scroll body
    const sGrad = ctx.createLinearGradient(sx, sy, sx, sy + scrollH);
    sGrad.addColorStop(0, ord.fulfilled ? '#edf5e4' : '#fbf3e0');
    sGrad.addColorStop(1, ord.fulfilled ? '#dcead0' : '#ebd7b4');
    ctx.fillStyle = sGrad;
    drawRoundedRect(ctx, sx + 4, sy + 6, sw - 8, scrollH - 12, 10);
    ctx.fill();
    ctx.restore();

    ctx.save();
    // Rolled parchment dowel edges top & bottom
    const rollGrad = ctx.createLinearGradient(sx, 0, sx + sw, 0);
    rollGrad.addColorStop(0, '#c6a572');
    rollGrad.addColorStop(0.5, '#f4e6c9');
    rollGrad.addColorStop(1, '#ba955f');
    ctx.fillStyle = rollGrad;
    drawRoundedRect(ctx, sx, sy, sw, 10, 5);
    ctx.fill();
    drawRoundedRect(ctx, sx, sy + scrollH - 10, sw, 10, 5);
    ctx.fill();

    ctx.strokeStyle = 'rgba(138, 96, 46, 0.45)';
    ctx.lineWidth = 1.2;
    drawRoundedRect(ctx, sx + 4, sy + 6, sw - 8, scrollH - 12, 10);
    ctx.stroke();

    // Scarlet wax seal on top-right corner
    const sealX = sx + sw - 22;
    const sealY = sy + 24;
    ctx.fillStyle = ord.fulfilled ? '#2d8a4e' : '#b8322a';
    ctx.beginPath();
    ctx.arc(sealX, sealY, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = ord.fulfilled ? '#1c5e33' : '#7d1b16';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = '#fff3dc';
    ctx.font = '800 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`T${ord.tier}`, sealX, sealY + 3.2);

    // Hand-drawn miniature compound potion icon
    drawGlassFlask(ctx, sx + 30, sy + 56, 14, style.color, style.glow, !ord.fulfilled && ord.tier >= 3, tick * 0.25);

    // Order text
    ctx.fillStyle = PALETTE.inkDark;
    ctx.font = '700 12.5px "Palatino Linotype", Georgia, serif';
    ctx.textAlign = 'left';
    ctx.fillText(ord.compoundName.slice(0, 18), sx + 54, sy + 38);

    ctx.fillStyle = '#8b5d16';
    ctx.font = '800 12px "JetBrains Mono", monospace';
    ctx.fillText(`+${ord.rewardGold}g`, sx + 54, sy + 56);

    ctx.fillStyle = remaining <= 12 && !ord.fulfilled ? PALETTE.crimson : PALETTE.inkSoft;
    ctx.font = '700 10px "JetBrains Mono", monospace';
    ctx.fillText(
      ord.fulfilled ? `✓ Done T${ord.fulfilledTick ?? tick}` : `Due T-${remaining}`,
      sx + 114,
      sy + 56
    );

    // Delivery progress bar
    const prog = Math.min(1, ord.qtyDelivered / Math.max(1, ord.qtyRequired));
    const barX = sx + 54;
    const barY = sy + 69;
    const barW = sw - 72;
    ctx.fillStyle = 'rgba(110, 76, 48, 0.18)';
    drawRoundedRect(ctx, barX, barY, barW, 8, 4);
    ctx.fill();
    ctx.fillStyle = ord.fulfilled ? PALETTE.emerald : style.color;
    drawRoundedRect(ctx, barX, barY, Math.max(4, barW * prog), 8, 4);
    ctx.fill();

    ctx.fillStyle = PALETTE.inkSepia;
    ctx.font = '700 10px "JetBrains Mono", monospace';
    ctx.fillText(`Delivered: ${ord.qtyDelivered}/${ord.qtyRequired}`, barX, sy + 92);

    // Crisp FULFILLED wax stamp cleanly aligned to bottom-right beside Delivered text (zero bar overlap!)
    if (ord.fulfilled) {
      ctx.save();
      ctx.translate(sx + sw - 46, sy + 89);
      ctx.rotate(-0.07);
      ctx.strokeStyle = '#257340';
      ctx.lineWidth = 1.6;
      drawRoundedRect(ctx, -31, -8.5, 62, 16, 4);
      ctx.stroke();
      ctx.fillStyle = 'rgba(37, 115, 64, 0.14)';
      ctx.fill();
      ctx.fillStyle = '#1f6336';
      ctx.font = '900 8.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText('FULFILLED', 0, 3);
      ctx.restore();
    }

    ctx.restore();
  });
}

function shadeHex(hex: string, amount: number): string {
  if (!hex.startsWith('#') || hex.length !== 7) return hex;
  const num = parseInt(hex.slice(1), 16);
  const r = Math.max(0, Math.min(255, ((num >> 16) & 255) + amount));
  const g = Math.max(0, Math.min(255, ((num >> 8) & 255) + amount));
  const b = Math.max(0, Math.min(255, (num & 255) + amount));
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}
