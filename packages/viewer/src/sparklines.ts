import type { ReplaySession } from './types';

function setupCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.round(rect.width * dpr);
  const targetH = Math.round(rect.height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w: rect.width, h: rect.height };
}

/**
 * Draw Regional Frequency (Hz) + Collapse Threshold + Supply/Demand Balance Sparkline
 */
export function drawFrequencySparkline(
  canvas: HTMLCanvasElement,
  session: ReplaySession,
  frameIdx: number
): void {
  const res = setupCanvas(canvas);
  if (!res) return;
  const { ctx, w, h } = res;
  ctx.clearRect(0, 0, w, h);

  const frames = session.frames;
  if (frames.length === 0) return;

  const padL = 28;
  const padR = 6;
  const padT = 5;
  const padB = 12;
  const plotW = Math.max(1, w - padL - padR);
  const plotH = Math.max(1, h - padT - padB);

  const threshHz = frames[0]?.collapseThresholdHz ?? 59.0;
  const lowestHz = frames.reduce((m, f) => Math.min(m, f.frequencyHz), 60.0);
  const minHz = Math.min(threshHz - 0.35, lowestHz - 0.15);
  const maxHz = 60.35;
  const xFor = (i: number) =>
    padL + (frames.length > 1 ? (i / (frames.length - 1)) * plotW : 0);
  const yForHz = (hz: number) =>
    padT + (1 - Math.max(0, Math.min(1, (hz - minHz) / (maxHz - minHz)))) * plotH;

  // Background horizontal grid lines (60.0 Hz and 59.0 Hz)
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1;
  const y60 = yForHz(60.0);
  ctx.beginPath();
  ctx.moveTo(padL, y60);
  ctx.lineTo(w - padR, y60);
  ctx.stroke();

  // Collapse threshold dashed red line
  const yThresh = yForHz(threshHz);
  ctx.save();
  ctx.strokeStyle = 'rgba(239, 68, 68, 0.72)';
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(padL, yThresh);
  ctx.lineTo(w - padR, yThresh);
  ctx.stroke();
  ctx.restore();

  // Danger zone tint below collapse floor
  ctx.fillStyle = 'rgba(239, 68, 68, 0.08)';
  ctx.fillRect(padL, yThresh, plotW, padT + plotH - yThresh);

  // Y-axis ticks
  ctx.fillStyle = '#64748b';
  ctx.font = '9px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText('60.0', padL - 4, y60);
  ctx.fillStyle = '#f87171';
  ctx.fillText(threshHz.toFixed(1), padL - 4, yThresh);

  // Supply deficit shading along bottom
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (f.totalShedMw > 1) {
      const x = xFor(i);
      const barW = Math.max(1.5, plotW / frames.length);
      const ratio = Math.min(1, f.totalShedMw / Math.max(1, f.totalDemandMw));
      ctx.fillStyle = 'rgba(245, 158, 11, 0.28)';
      ctx.fillRect(x, padT + plotH - ratio * plotH * 0.65, barW, ratio * plotH * 0.65);
    }
  }

  // Frequency curve (gradient stroke by stability)
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  for (let i = 0; i < frames.length; i++) {
    const x = xFor(i);
    const y = yForHz(frames[i].frequencyHz);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  const curFreq = frames[frameIdx]?.frequencyHz ?? 60;
  ctx.strokeStyle =
    curFreq <= threshHz ? '#ef4444' : curFreq < 59.45 ? '#f59e0b' : '#38bdf8';
  ctx.stroke();

  // Subtle area fill under played portion
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i <= frameIdx && i < frames.length; i++) {
    const x = xFor(i);
    const y = yForHz(frames[i].frequencyHz);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.lineTo(xFor(frameIdx), padT + plotH);
  ctx.lineTo(padL, padT + plotH);
  ctx.closePath();
  ctx.fillStyle =
    curFreq <= threshHz
      ? 'rgba(239, 68, 68, 0.16)'
      : curFreq < 59.45
        ? 'rgba(245, 158, 11, 0.14)'
        : 'rgba(56, 189, 248, 0.12)';
  ctx.fill();
  ctx.restore();

  // Current tick playhead vertical cursor + glowing dot
  const cx = xFor(frameIdx);
  const cy = yForHz(curFreq);
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.55)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, padT);
  ctx.lineTo(cx, padT + plotH);
  ctx.stroke();

  ctx.fillStyle = curFreq <= threshHz ? '#ef4444' : curFreq < 59.45 ? '#f59e0b' : '#38bdf8';
  ctx.beginPath();
  ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Bottom caption
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText('T=0', padL, h - 1);
  ctx.textAlign = 'right';
  ctx.fillText(`T=${frames[frames.length - 1].tick}`, w - padR, h - 1);
}

/**
 * Draw Spot Market Clearing Price Curve
 */
export function drawPriceSparkline(
  canvas: HTMLCanvasElement,
  session: ReplaySession,
  frameIdx: number
): void {
  const res = setupCanvas(canvas);
  if (!res) return;
  const { ctx, w, h } = res;
  ctx.clearRect(0, 0, w, h);

  const frames = session.frames;
  if (frames.length === 0) return;

  const padL = 34;
  const padR = 8;
  const padT = 8;
  const padB = 14;
  const plotW = Math.max(1, w - padL - padR);
  const plotH = Math.max(1, h - padT - padB);

  const prices = frames.map((f) => f.clearingPrice);
  const maxP = Math.max(80, Math.ceil(Math.max(...prices) / 25) * 25);
  const minP = 0;

  const xFor = (i: number) =>
    padL + (frames.length > 1 ? (i / (frames.length - 1)) * plotW : 0);
  const yForP = (p: number) =>
    padT + (1 - Math.max(0, Math.min(1, (p - minP) / Math.max(1, maxP - minP)))) * plotH;

  // Grid lines
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#64748b';
  ctx.font = '9px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  for (const frac of [0, 0.5, 1]) {
    const val = Math.round(maxP * frac);
    const y = yForP(val);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillText(`$${val}`, padL - 4, y);
  }

  // Price line
  ctx.beginPath();
  for (let i = 0; i < frames.length; i++) {
    const x = xFor(i);
    const y = yForP(frames[i].clearingPrice);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#10b981';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // Fill under played portion
  ctx.beginPath();
  for (let i = 0; i <= frameIdx && i < frames.length; i++) {
    const x = xFor(i);
    const y = yForP(frames[i].clearingPrice);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.lineTo(xFor(frameIdx), padT + plotH);
  ctx.lineTo(padL, padT + plotH);
  ctx.closePath();
  ctx.fillStyle = 'rgba(16, 185, 129, 0.14)';
  ctx.fill();

  // Trade execution dots
  for (const tr of session.allTrades) {
    const idx = frames.findIndex((f) => f.tick === tr.tick);
    if (idx < 0) continue;
    const tx = xFor(idx);
    const ty = yForP(tr.pricePerMwh || frames[idx].clearingPrice);
    ctx.fillStyle = tr.kind === 'emergency' ? '#f59e0b' : '#34d399';
    ctx.beginPath();
    ctx.arc(tx, ty, tr.kind === 'emergency' ? 3 : 2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Playhead
  const cx = xFor(frameIdx);
  const cy = yForP(frames[frameIdx].clearingPrice);
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.5)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, padT);
  ctx.lineTo(cx, padT + plotH);
  ctx.stroke();

  ctx.fillStyle = '#10b981';
  ctx.beginPath();
  ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#f8fafc';
  ctx.stroke();
}
