import type { TickFrame } from '../types';
import { roundRect } from './martianExterior';

interface DustBand {
  y: number;
  h: number;
  speed: number;
  phase: number;
  alpha: number;
}

const DUST_BANDS: DustBand[] = [
  { y: -40, h: 120, speed: 95, phase: 0.2, alpha: 0.22 },
  { y: 90, h: 145, speed: 125, phase: 1.5, alpha: 0.18 },
  { y: 240, h: 155, speed: 110, phase: 2.7, alpha: 0.16 },
  { y: 400, h: 150, speed: 138, phase: 0.9, alpha: 0.2 },
  { y: 520, h: 120, speed: 102, phase: 3.3, alpha: 0.24 },
];

/**
 * Renders sweeping Martian Dust Storm clouds & blowing sand streaks across the exterior,
 * subtle sunlit atmospheric warmth, and a crisp Colony Collapse banner if triggered.
 */
export function drawAtmosphericFX(
  ctx: CanvasRenderingContext2D,
  frame: TickFrame,
  timeSec: number,
  worldBoundsVisible: { minX: number; minY: number; maxX: number; maxY: number }
): void {
  const { minX, minY, maxX, maxY } = worldBoundsVisible;
  const dust = Math.max(0, Math.min(1.25, frame.weather.dustIntensity));

  // 1. Sweeping Martian Dust Storm clouds & wind-blown sand streaks
  if (dust > 0.08) {
    ctx.save();

    // Warm ochre exterior dust haze (subtle over cutaway so rooms stay readable!)
    ctx.fillStyle = `rgba(196, 102, 54, ${Math.min(0.22, dust * 0.17)})`;
    ctx.fillRect(minX - 20, minY - 20, maxX - minX + 40, maxY - minY + 40);

    // Sweeping translucent billowing dust plumes across the exterior
    for (const band of DUST_BANDS) {
      const span = maxX - minX + 520;
      const ox = minX - 260 + ((timeSec * band.speed + band.phase * 170) % span);
      const grad = ctx.createLinearGradient(ox - 160, band.y, ox + 220, band.y + band.h * 0.4);
      grad.addColorStop(0, 'rgba(224, 138, 82, 0)');
      grad.addColorStop(0.5, `rgba(224, 138, 82, ${Math.min(0.32, band.alpha * dust)})`);
      grad.addColorStop(1, 'rgba(182, 92, 48, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(ox + 30, band.y + band.h * 0.5, 220, band.h * 0.5, -0.1, 0, Math.PI * 2);
      ctx.fill();
    }

    // Blowing diagonal sand streaks
    const streakCount = Math.round(28 + dust * 44);
    ctx.strokeStyle = `rgba(252, 212, 162, ${Math.min(0.42, dust * 0.34)})`;
    ctx.lineWidth = 1.4;
    ctx.lineCap = 'round';
    const wSpan = maxX - minX + 160;
    const hSpan = maxY - minY + 80;
    for (let i = 0; i < streakCount; i++) {
      const sx = minX - 80 + (((i * 197 + timeSec * (260 + (i % 5) * 35)) % wSpan) + wSpan) % wSpan;
      const sy = minY - 40 + ((i * 83 + timeSec * 42) % hSpan);
      const len = 24 + (i % 4) * 14;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + len, sy + len * 0.22);
      ctx.stroke();
    }

    ctx.restore();
  }

  // 2. Colony Collapse Status Banner (only if collapsed)
  if (frame.colonyCollapsed) {
    ctx.save();
    const bw = 380;
    const bh = 44;
    const bx = 500 - bw / 2;
    const by = 14;
    ctx.fillStyle = 'rgba(164, 30, 26, 0.94)';
    roundRect(ctx, bx, by, bw, bh, 11);
    ctx.fill();
    ctx.strokeStyle = '#ffccc4';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.fillStyle = '#fff5f2';
    ctx.font = '800 13px "Nunito", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('⚠ COLONY LIFE-SUPPORT FAILURE', 500, by + 16);

    ctx.fillStyle = '#ffd9d2';
    ctx.font = '700 10.5px "JetBrains Mono", monospace';
    ctx.fillText(frame.collapseReason || 'Core Habitat Atmosphere Lost', 500, by + 32);
    ctx.restore();
  }
}
