import type { AlchemyTrace, TickFrame } from '../types';
import { drawBrassAutomata } from './automaton';
import { drawDiscoveryConstellation } from './constellation';
import {
  drawEssenceVats,
  drawGuildOrdersAndPeakMedallion,
  drawWorkbenches,
  type HitRegion,
} from './sprites';
import { drawRoundedRect, WORLD_H, WORLD_W } from './theme';
import { drawWorkshopBackground } from './workshopBg';

export interface RenderOptions {
  drawerOpen: boolean;
  timeSec: number;
  tickProgress: number;
}

export class AlchemyCanvasRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private scale = 1;
  private offsetX = 0;
  private offsetY = 0;
  private hitRegions: HitRegion[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to acquire 2D canvas context');
    this.ctx = ctx;
  }

  render(trace: AlchemyTrace, frame: TickFrame, opts: RenderOptions): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = window.innerWidth;
    const cssH = window.innerHeight;
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);

    // Rich sunlit honey-walnut ambient background behind the fitted tabletop
    const bgGrad = ctx.createRadialGradient(cssW * 0.35, cssH * 0.25, 40, cssW * 0.5, cssH * 0.5, Math.max(cssW, cssH) * 0.8);
    bgGrad.addColorStop(0, '#78502f');
    bgGrad.addColorStop(0.6, '#56371e');
    bgGrad.addColorStop(1, '#3a2211');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, cssW, cssH);

    // Reserve exact safe HUD bands so zero workshop sprites overlap Top HUD, Bottom Scrubber, or Open Drawer!
    const topSafe = 68;
    const bottomSafe = 68;
    const leftSafe = 12;
    const rightSafe = opts.drawerOpen && cssW > 980 ? 372 : 12;
    const availW = Math.max(320, cssW - leftSafe - rightSafe);
    const availH = Math.max(240, cssH - topSafe - bottomSafe);

    const scale = Math.min(availW / WORLD_W, availH / WORLD_H);
    const ox = leftSafe + (availW - WORLD_W * scale) * 0.5;
    const oy = topSafe + (availH - WORLD_H * scale) * 0.5;
    this.scale = scale;
    this.offsetX = ox;
    this.offsetY = oy;

    this.hitRegions = [];

    ctx.translate(ox, oy);
    ctx.scale(scale, scale);

    // 1. Sunlit Renaissance Honey-Walnut Tabletop, Parchment Mat, Pipes & Gantry Rail
    drawWorkshopBackground(ctx, opts.timeSec);

    // 2. Left Column: 4 Animated Essence Supply Vats
    drawEssenceVats(ctx, frame.vats, trace.reagents, opts.timeSec, this.hitRegions);

    // 3. Center Arena: 4 Animated Workbenches (Crucible, Distiller, Condenser, Catalyst Rig)
    drawWorkbenches(ctx, frame.benches, trace.reagents, opts.timeSec, this.hitRegions);

    // 4. Bottom Center: Interactive Hidden-Law Discovery Constellation Map
    drawDiscoveryConstellation(
      ctx,
      frame.recipes,
      frame.notes,
      trace.reagents,
      frame.lawsDiscovered,
      frame.totalLaws,
      opts.timeSec,
      this.hitRegions
    );

    // 5. Right Column: Peak 15t Value Rate Medallion & Floating Guild Order Scrolls
    drawGuildOrdersAndPeakMedallion(
      ctx,
      frame.orders,
      frame.score,
      trace.reagents,
      frame.tick,
      this.hitRegions
    );

    // 6. Articulated Brass Automaton Arm(s) swinging across the gantry rail!
    drawBrassAutomata(ctx, frame.automata, frame.armTasks, trace.reagents, opts.timeSec, opts.tickProgress);

    // 7. Milestone Event Ribbon Banner (non-overlapping centered above gantry when triggered)
    if (frame.bannerText) {
      drawMilestoneBanner(ctx, frame.bannerText, frame.bannerKind ?? 'gold');
    }

    ctx.restore();
  }

  hitTest(clientX: number, clientY: number): HitRegion | null {
    const wx = (clientX - this.offsetX) / this.scale;
    const wy = (clientY - this.offsetY) / this.scale;
    // Check in reverse order so smaller top-most nodes (e.g. constellation) match first
    for (let i = this.hitRegions.length - 1; i >= 0; i--) {
      const h = this.hitRegions[i];
      if (wx >= h.x && wx <= h.x + h.w && wy >= h.y && wy <= h.y + h.h) {
        return h;
      }
    }
    return null;
  }
}

function drawMilestoneBanner(
  ctx: CanvasRenderingContext2D,
  text: string,
  kind: 'gold' | 'crimson' | 'teal' | 'royal'
): void {
  const styles = {
    gold: { bg: 'rgba(66, 42, 16, 0.94)', border: '#f2c96b', fg: '#fce7a9' },
    crimson: { bg: 'rgba(128, 26, 20, 0.95)', border: '#ff968f', fg: '#fff2ef' },
    teal: { bg: 'rgba(20, 68, 66, 0.94)', border: '#6ce2d8', fg: '#d6fffb' },
    royal: { bg: 'rgba(64, 28, 102, 0.95)', border: '#e5b8ff', fg: '#f8e8ff' },
  }[kind];

  ctx.save();
  ctx.font = '800 12px "JetBrains Mono", monospace';
  const tw = ctx.measureText(text).width;
  const bw = tw + 28;
  const bh = 28;
  const cx = WORLD_W * 0.47;
  const cy = 24;

  ctx.shadowColor = 'rgba(22, 10, 4, 0.45)';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = styles.bg;
  drawRoundedRect(ctx, cx - bw / 2, cy - bh / 2, bw, bh, 99);
  ctx.fill();
  ctx.shadowBlur = 0;

  ctx.strokeStyle = styles.border;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  ctx.fillStyle = styles.fg;
  ctx.textAlign = 'center';
  ctx.fillText(text, cx, cy + 4);
  ctx.restore();
}
