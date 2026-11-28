import type { ReplaySession } from './types';

export const FREQ_PAD_L = 34;
export const FREQ_PAD_R = 8;

const INK_SOFT = '#7a6b58';
const GRID = 'rgba(120, 100, 70, 0.2)';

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

function freqColor(hz: number, thresh: number): string {
  if (hz <= thresh) return '#d4453c';
  if (hz < 59.45) return '#d98a10';
  return '#1f8f78';
}

/** Regional frequency + collapse-threshold sparkline (lives inside the playback dock). */
export function drawFrequencySparkline(canvas: HTMLCanvasElement, session: ReplaySession, frameIdx: number): void {
  const res = setupCanvas(canvas);
  if (!res) return;
  const { ctx, w, h } = res;
  ctx.clearRect(0, 0, w, h);
  const frames = session.frames;
  if (frames.length === 0) return;

  const padL = FREQ_PAD_L;
  const padR = FREQ_PAD_R;
  const padT = 4;
  const padB = 4;
  const plotW = Math.max(1, w - padL - padR);
  const plotH = Math.max(1, h - padT - padB);

  const threshHz = frames[0]?.collapseThresholdHz ?? 59.0;
  const lowestHz = frames.reduce((m, f) => Math.min(m, f.frequencyHz), 60.0);
  const minHz = Math.min(threshHz - 0.3, lowestHz - 0.12);
  const maxHz = 60.3;
  const xFor = (i: number) => padL + (frames.length > 1 ? (i / (frames.length - 1)) * plotW : 0);
  const yForHz = (hz: number) => padT + (1 - Math.max(0, Math.min(1, (hz - minHz) / (maxHz - minHz)))) * plotH;

  // 60 Hz reference
  const y60 = yForHz(60.0);
  ctx.strokeStyle = GRID;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, y60);
  ctx.lineTo(w - padR, y60);
  ctx.stroke();

  // danger zone below the collapse floor
  const yThresh = yForHz(threshHz);
  ctx.fillStyle = 'rgba(212, 69, 60, 0.1)';
  ctx.fillRect(padL, yThresh, plotW, padT + plotH - yThresh);
  ctx.save();
  ctx.strokeStyle = 'rgba(212, 69, 60, 0.75)';
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(padL, yThresh);
  ctx.lineTo(w - padR, yThresh);
  ctx.stroke();
  ctx.restore();

  ctx.font = '700 9px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = INK_SOFT;
  ctx.fillText('60.0', padL - 5, y60);
  ctx.fillStyle = '#d4453c';
  ctx.fillText(threshHz.toFixed(1), padL - 5, yThresh);

  // load-shed bars along the bottom
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (f.totalShedMw > 1) {
      const ratio = Math.min(1, f.totalShedMw / Math.max(1, f.totalDemandMw));
      ctx.fillStyle = 'rgba(232, 150, 30, 0.38)';
      const bh = Math.max(2, ratio * plotH * 0.6);
      ctx.fillRect(xFor(i), padT + plotH - bh, Math.max(1.5, plotW / frames.length), bh);
    }
  }

  const curFreq = frames[frameIdx]?.frequencyHz ?? 60;
  const col = freqColor(curFreq, threshHz);

  // played-portion area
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
  const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
  grad.addColorStop(0, col + '55');
  grad.addColorStop(1, col + '08');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();

  // full curve (faint) then played portion (bold)
  ctx.lineJoin = 'round';
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = 'rgba(80, 66, 50, 0.3)';
  ctx.beginPath();
  for (let i = 0; i < frames.length; i++) {
    const x = xFor(i);
    const y = yForHz(frames[i].frequencyHz);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.lineWidth = 2.2;
  ctx.strokeStyle = col;
  ctx.beginPath();
  for (let i = 0; i <= frameIdx && i < frames.length; i++) {
    const x = xFor(i);
    const y = yForHz(frames[i].frequencyHz);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // playhead
  const cx = xFor(frameIdx);
  const cy = yForHz(curFreq);
  ctx.strokeStyle = 'rgba(59, 49, 39, 0.5)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, padT);
  ctx.lineTo(cx, padT + plotH);
  ctx.stroke();
  ctx.fillStyle = col;
  ctx.beginPath();
  ctx.arc(cx, cy, 3.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#fffaf0';
  ctx.lineWidth = 1.6;
  ctx.stroke();
}

/** Spot-market clearing price curve (drawer). */
export function drawPriceSparkline(canvas: HTMLCanvasElement, session: ReplaySession, frameIdx: number): void {
  const res = setupCanvas(canvas);
  if (!res) return;
  const { ctx, w, h } = res;
  ctx.clearRect(0, 0, w, h);
  const frames = session.frames;
  if (frames.length === 0) return;

  const padL = 36;
  const padR = 8;
  const padT = 8;
  const padB = 8;
  const plotW = Math.max(1, w - padL - padR);
  const plotH = Math.max(1, h - padT - padB);

  const prices = frames.map((f) => f.clearingPrice);
  const maxP = Math.max(80, Math.ceil(Math.max(...prices) / 25) * 25);
  const xFor = (i: number) => padL + (frames.length > 1 ? (i / (frames.length - 1)) * plotW : 0);
  const yForP = (p: number) => padT + (1 - Math.max(0, Math.min(1, p / Math.max(1, maxP)))) * plotH;

  ctx.strokeStyle = GRID;
  ctx.lineWidth = 1;
  ctx.fillStyle = INK_SOFT;
  ctx.font = '700 9px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const frac of [0, 0.5, 1]) {
    const val = Math.round(maxP * frac);
    const y = yForP(val);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillText(`$${val}`, padL - 5, y);
  }

  ctx.lineJoin = 'round';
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
  ctx.fillStyle = 'rgba(31, 143, 120, 0.16)';
  ctx.fill();

  ctx.beginPath();
  for (let i = 0; i < frames.length; i++) {
    const x = xFor(i);
    const y = yForP(frames[i].clearingPrice);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = 'rgba(80, 66, 50, 0.28)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  ctx.beginPath();
  for (let i = 0; i <= frameIdx && i < frames.length; i++) {
    const x = xFor(i);
    const y = yForP(frames[i].clearingPrice);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#1f8f78';
  ctx.lineWidth = 2.2;
  ctx.stroke();

  for (const tr of session.allTrades) {
    const idx = frames.findIndex((f) => f.tick === tr.tick);
    if (idx < 0 || idx > frameIdx) continue;
    ctx.fillStyle = tr.kind === 'emergency' ? '#d98a10' : '#2f9e6b';
    ctx.strokeStyle = '#fffaf0';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(xFor(idx), yForP(tr.pricePerMwh || frames[idx].clearingPrice), 3.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  const cx = xFor(frameIdx);
  const cy = yForP(frames[frameIdx].clearingPrice);
  ctx.strokeStyle = 'rgba(59, 49, 39, 0.45)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, padT);
  ctx.lineTo(cx, padT + plotH);
  ctx.stroke();
  ctx.fillStyle = '#1f8f78';
  ctx.beginPath();
  ctx.arc(cx, cy, 3.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#fffaf0';
  ctx.lineWidth = 1.6;
  ctx.stroke();
}
