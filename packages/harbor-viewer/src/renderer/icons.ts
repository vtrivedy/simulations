import { GoodKind } from '../types';

/**
 * Draws crisp miniature indie-game vector cargo illustrations centered at (x, y)
 * with radius/scale `s` (default ~7-10px). Used both in captains' hands and on ship manifest cards!
 */
export function drawGoodIcon(
  ctx: CanvasRenderingContext2D,
  good: GoodKind,
  x: number,
  y: number,
  s = 8
): void {
  const key = good.toLowerCase();
  ctx.save();
  ctx.translate(x, y);

  if (key === 'logs' || key === 'wood') {
    // Bundle of 3 warm cedar logs
    ctx.strokeStyle = '#4e2f19';
    ctx.lineWidth = Math.max(1, s * 0.14);
    const drawLog = (lx: number, ly: number) => {
      ctx.fillStyle = '#996034';
      ctx.beginPath();
      ctx.roundRect(lx - s * 0.65, ly - s * 0.22, s * 1.25, s * 0.44, s * 0.18);
      ctx.fill();
      ctx.stroke();
      // Cut end ring
      ctx.fillStyle = '#e8c493';
      ctx.beginPath();
      ctx.ellipse(lx + s * 0.56, ly, s * 0.18, s * 0.21, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    };
    drawLog(-s * 0.05, s * 0.24);
    drawLog(s * 0.08, -s * 0.02);
    drawLog(-s * 0.04, -s * 0.28);
  } else if (key === 'timber' || key === 'planks' || key === 'lumber') {
    // Stacked milled planks with warm bevel
    ctx.strokeStyle = '#5c391d';
    ctx.lineWidth = Math.max(1, s * 0.13);
    for (let i = 0; i < 3; i++) {
      const yy = (i - 1) * s * 0.34;
      ctx.fillStyle = i % 2 === 0 ? '#cc8e50' : '#b5763a';
      ctx.beginPath();
      ctx.roundRect(-s * 0.72, yy - s * 0.15, s * 1.44, s * 0.3, s * 0.07);
      ctx.fill();
      ctx.stroke();
    }
  } else if (key === 'fish' || key === 'seafood') {
    // Gleaming silver-teal fish with forked tail
    ctx.fillStyle = '#4eaac2';
    ctx.strokeStyle = '#1e4c5c';
    ctx.lineWidth = Math.max(1, s * 0.14);
    ctx.beginPath();
    ctx.moveTo(s * 0.72, 0);
    ctx.quadraticCurveTo(s * 0.15, -s * 0.55, -s * 0.48, -s * 0.08);
    ctx.lineTo(-s * 0.82, -s * 0.36);
    ctx.lineTo(-s * 0.68, 0);
    ctx.lineTo(-s * 0.82, s * 0.36);
    ctx.lineTo(-s * 0.48, s * 0.08);
    ctx.quadraticCurveTo(s * 0.15, s * 0.55, s * 0.72, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // Belly glint & eye
    ctx.fillStyle = '#d8f3fa';
    ctx.beginPath();
    ctx.ellipse(s * 0.08, s * 0.1, s * 0.32, s * 0.12, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#162c36';
    ctx.beginPath();
    ctx.arc(s * 0.38, -s * 0.07, s * 0.09, 0, Math.PI * 2);
    ctx.fill();
  } else if (key === 'stone' || key === 'rock') {
    // Chiseled limestone block
    ctx.strokeStyle = '#465054';
    ctx.lineWidth = Math.max(1, s * 0.14);
    ctx.fillStyle = '#b4bcbf';
    ctx.beginPath();
    ctx.moveTo(-s * 0.62, -s * 0.15);
    ctx.lineTo(-s * 0.28, -s * 0.6);
    ctx.lineTo(s * 0.46, -s * 0.54);
    ctx.lineTo(s * 0.68, 0.05 * s);
    ctx.lineTo(s * 0.34, s * 0.58);
    ctx.lineTo(-s * 0.48, s * 0.52);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // Sunlit facet
    ctx.fillStyle = '#dce2e4';
    ctx.beginPath();
    ctx.moveTo(-s * 0.28, -s * 0.56);
    ctx.lineTo(s * 0.43, -s * 0.5);
    ctx.lineTo(s * 0.16, -s * 0.02);
    ctx.lineTo(-s * 0.52, -s * 0.14);
    ctx.closePath();
    ctx.fill();
  } else if (key === 'provisions' || key === 'food' || key === 'crates') {
    // Strapped wooden provisions crate with warm red wax seal
    ctx.fillStyle = '#d49a5a';
    ctx.strokeStyle = '#5c3a1e';
    ctx.lineWidth = Math.max(1, s * 0.14);
    ctx.beginPath();
    ctx.roundRect(-s * 0.62, -s * 0.58, s * 1.24, s * 1.16, s * 0.16);
    ctx.fill();
    ctx.stroke();
    // Cross straps
    ctx.strokeStyle = '#8b572e';
    ctx.lineWidth = Math.max(1, s * 0.16);
    ctx.beginPath();
    ctx.moveTo(-s * 0.6, 0);
    ctx.lineTo(s * 0.6, 0);
    ctx.moveTo(0, -s * 0.56);
    ctx.lineTo(0, s * 0.56);
    ctx.stroke();
    // Terracotta seal
    ctx.fillStyle = '#d25641';
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.22, 0, Math.PI * 2);
    ctx.fill();
  } else if (key === 'rigging' || key === 'rope') {
    // Coiled golden hemp rope
    ctx.strokeStyle = '#b98f46';
    ctx.lineWidth = Math.max(1.5, s * 0.26);
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.46, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#e7c985';
    ctx.lineWidth = Math.max(1, s * 0.12);
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.46, -0.5, Math.PI);
    ctx.stroke();
  } else {
    // Generic cargo parcel
    ctx.fillStyle = '#d6b47c';
    ctx.strokeStyle = '#5e4626';
    ctx.lineWidth = Math.max(1, s * 0.14);
    ctx.beginPath();
    ctx.roundRect(-s * 0.55, -s * 0.55, s * 1.1, s * 1.1, s * 0.2);
    ctx.fill();
    ctx.stroke();
  }

  ctx.restore();
}

export function drawRepairHammer(ctx: CanvasRenderingContext2D, x: number, y: number, s = 8, angle = -0.5): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  // Handle
  ctx.strokeStyle = '#8a582e';
  ctx.lineWidth = Math.max(1.6, s * 0.26);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, s * 0.65);
  ctx.lineTo(0, -s * 0.45);
  ctx.stroke();
  // Steel head
  ctx.fillStyle = '#60717a';
  ctx.strokeStyle = '#27343b';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(-s * 0.46, -s * 0.68, s * 0.92, s * 0.34, s * 0.08);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}
