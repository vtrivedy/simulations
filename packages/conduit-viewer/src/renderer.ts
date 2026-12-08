import {
  BUFFER_CAPACITY,
  BULKHEAD_EAST_X,
  BULKHEAD_WEST_X,
  GRID_H,
  GRID_W,
  PORT_IDS,
  PORT_Y,
  QUOTA_LOCAL_NORMAL,
  QUOTA_LOCAL_SURGE,
  SHOCK_BEAT,
  WEST_MAX_X,
  type ConduitReplay,
  type Direction,
  type ItemKind,
  type MovingItemSnapshot,
  type PortId,
  type ReplayFrame,
  type ReplayMachine,
} from './types';

export interface RenderContext {
  replay: ConduitReplay;
  frame: ReplayFrame;
  /** Real-time elapsed seconds for continuous animation (belts, drills, turbines, pulses). */
  nowSec: number;
  /** 0..1 progress within the current beat during active playback (or 1 when paused). */
  beatProgress: number;
  isPlaying: boolean;
}

export interface PortMismatchInfo {
  mismatched: boolean;
  westPorts: PortId[];
  eastPorts: PortId[];
}

export function detectPortMismatch(frame: ReplayFrame): PortMismatchInfo {
  const westOnly: PortId[] = [];
  const eastOnly: PortId[] = [];
  for (const pid of PORT_IDS) {
    const p = frame.ports[pid];
    if (!p || p.status !== 'OPEN') continue;
    if (p.westQueue.length > 0 && p.eastQueue.length === 0) westOnly.push(pid);
    if (p.eastQueue.length > 0 && p.westQueue.length === 0) eastOnly.push(pid);
  }
  const mismatched = westOnly.length > 0 && eastOnly.length > 0;
  return { mismatched, westPorts: westOnly, eastPorts: eastOnly };
}

function dirAngle(dir: Direction): number {
  switch (dir) {
    case 'E':
      return 0;
    case 'S':
      return Math.PI / 2;
    case 'W':
      return Math.PI;
    case 'N':
      return -Math.PI / 2;
  }
}

function dirVec(dir: Direction): { dx: number; dy: number } {
  switch (dir) {
    case 'N':
      return { dx: 0, dy: -1 };
    case 'E':
      return { dx: 1, dy: 0 };
    case 'S':
      return { dx: 0, dy: 1 };
    case 'W':
      return { dx: -1, dy: 0 };
  }
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export class FactoryRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private cssW = 960;
  private cssH = 580;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D canvas context');
    }
    this.ctx = ctx;
  }

  public resize(width: number, height: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.cssW = Math.max(320, Math.floor(width));
    this.cssH = Math.max(220, Math.floor(height));
    this.canvas.width = Math.floor(this.cssW * dpr);
    this.canvas.height = Math.floor(this.cssH * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  public render(rc: RenderContext): void {
    const { ctx } = this;
    const W = this.cssW;
    const H = this.cssH;
    const { replay, frame, nowSec, beatProgress, isPlaying } = rc;

    // Background industrial slate
    const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, '#0d121a');
    bgGrad.addColorStop(1, '#090d13');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Compute board geometry
    const padTop = 44;
    const padBottom = 38;
    const padX = 28;
    const availW = Math.max(240, W - padX * 2);
    const availH = Math.max(150, H - padTop - padBottom);
    const cell = Math.floor(Math.min(availW / GRID_W, availH / GRID_H));
    const boardW = cell * GRID_W;
    const boardH = cell * GRID_H;
    const ox = Math.floor((W - boardW) / 2);
    const oy = Math.floor(padTop + (availH - boardH) / 2);

    // Subtle outer chassis frame
    ctx.save();
    roundRectPath(ctx, ox - 5, oy - 5, boardW + 10, boardH + 10, 8);
    ctx.fillStyle = '#0e141e';
    ctx.fill();
    ctx.strokeStyle = '#253247';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();

    // 1. Zone Headers above board
    this.drawZoneHeaders(ox, oy, cell, boardW, frame);

    // 2. Coordinate rulers
    this.drawRulers(ox, oy, cell, boardW, boardH);

    // 3. Floor & subtle side tints + grid
    this.drawFloor(ox, oy, cell, boardW, boardH, frame);

    // 4. Static Terrain: Ore Veins, Pillars, Docks
    const localQuota = frame.shockActive ? QUOTA_LOCAL_SURGE : QUOTA_LOCAL_NORMAL;
    this.drawTerrain(ox, oy, cell, replay, frame, localQuota, nowSec);

    // 5. Central Bulkhead & Shared Fusion Lab + 3 Ports
    const mismatch = detectPortMismatch(frame);
    this.drawBulkheadAndPorts(ox, oy, cell, frame, nowSec, mismatch);

    // 6. Conveyor Belts first (below other machines & items)
    const westOffline = frame.power.phase === 2 ? frame.power.brownout : frame.power.westBrownout;
    const eastOffline = frame.power.phase === 2 ? frame.power.brownout : frame.power.eastBrownout;

    const belts = frame.machines.filter((m) => m.kind === 'BELT');
    const nonBelts = frame.machines.filter((m) => m.kind !== 'BELT');
    for (const m of belts) {
      const offline = m.owner === 'WEST' ? westOffline : eastOffline;
      this.drawBelt(ox, oy, cell, m, nowSec, offline);
    }

    // 7. Non-belt machines (Miner, Assembler, Splitter, Buffer, Generator)
    for (const m of nonBelts) {
      const offline = (m.owner === 'WEST' ? westOffline : eastOffline) || !m.enabled;
      this.drawMachine(ox, oy, cell, m, nowSec, offline);
    }

    // 8. Smoothly Lerped Moving Items
    for (const item of frame.movingItems) {
      this.drawMovingItem(ox, oy, cell, item, beatProgress, isPlaying, nowSec);
    }

    // 8b. Crisp Dock Delivery Counter Overlay (always legible above incoming items)
    this.drawDockBadges(ox, oy, cell, replay, frame, localQuota);

    // 9. Dramatic VFX: Module Produced Pulse + Popups, Beat 36 Shockwave, Port Mismatch, Brownout Flicker
    this.drawVfxLayer(ox, oy, cell, boardW, boardH, frame, nowSec, beatProgress, isPlaying, mismatch);
  }

  private drawZoneHeaders(
    ox: number,
    oy: number,
    cell: number,
    boardW: number,
    frame: ReplayFrame,
  ): void {
    const { ctx } = this;
    const y = oy - 24;
    const westW = (WEST_MAX_X + 1) * cell;
    const bhX = ox + BULKHEAD_WEST_X * cell;
    const bhW = 2 * cell;
    const eastX = ox + (BULKHEAD_EAST_X + 1) * cell;
    const eastW = boardW - westW - bhW;

    ctx.save();
    ctx.font = `700 ${Math.max(9.5, Math.min(11.5, cell * 0.27))}px "JetBrains Mono", monospace`;
    ctx.textBaseline = 'middle';

    // West header pill
    roundRectPath(ctx, ox, y - 9, westW - 4, 18, 4);
    ctx.fillStyle = 'rgba(249, 115, 22, 0.12)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(249, 115, 22, 0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#fb923c';
    ctx.textAlign = 'left';
    ctx.fillText('WEST • IRON → GEARS', ox + 8, y);

    // Bulkhead / Lab header pill
    roundRectPath(ctx, bhX - 2, y - 9, bhW + 4, 18, 4);
    if (frame.phase === 1) {
      ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
    } else {
      ctx.fillStyle = 'rgba(168, 85, 247, 0.22)';
      ctx.strokeStyle = 'rgba(192, 132, 252, 0.55)';
    }
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = frame.phase === 1 ? '#fbbf24' : '#e9d5ff';
    ctx.textAlign = 'center';
    ctx.fillText(frame.phase === 1 ? 'SEALED' : 'FUSION LAB', bhX + bhW / 2, y);

    // East header pill
    roundRectPath(ctx, eastX + 4, y - 9, eastW - 4, 18, 4);
    ctx.fillStyle = 'rgba(6, 182, 212, 0.12)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(6, 182, 212, 0.35)';
    ctx.stroke();
    ctx.fillStyle = '#22d3ee';
    ctx.textAlign = 'right';
    ctx.fillText('COPPER → CIRCUITS • EAST', eastX + eastW - 8, y);

    ctx.restore();
  }

  private drawRulers(ox: number, oy: number, cell: number, boardW: number, boardH: number): void {
    const { ctx } = this;
    ctx.save();
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.fillStyle = '#475975';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let x = 0; x < GRID_W; x++) {
      if (x % 2 === 0 || x === 11 || x === 12 || x === 23) {
        ctx.fillText(String(x), ox + x * cell + cell / 2, oy + boardH + 12);
      }
    }
    ctx.textAlign = 'right';
    for (let y = 0; y < GRID_H; y++) {
      ctx.fillText(String(y), ox - 8, oy + y * cell + cell / 2);
    }
    // subtle right side y markers for ports
    ctx.textAlign = 'left';
    for (const pid of PORT_IDS) {
      const py = PORT_Y[pid];
      ctx.fillStyle = '#7c8ea8';
      ctx.fillText(`y${py}`, ox + boardW + 6, oy + py * cell + cell / 2);
    }
    ctx.restore();
  }

  private drawFloor(
    ox: number,
    oy: number,
    cell: number,
    boardW: number,
    boardH: number,
    frame: ReplayFrame,
  ): void {
    const { ctx } = this;
    const westW = (WEST_MAX_X + 1) * cell;
    const eastX = ox + (BULKHEAD_EAST_X + 1) * cell;
    const eastW = boardW - westW - 2 * cell;

    // Base dark industrial concrete
    ctx.fillStyle = '#151b24';
    ctx.fillRect(ox, oy, boardW, boardH);

    // Subtle orange West tint
    const westGrad = ctx.createLinearGradient(ox, oy, ox + westW, oy);
    westGrad.addColorStop(0, 'rgba(249, 115, 22, 0.075)');
    westGrad.addColorStop(1, 'rgba(249, 115, 22, 0.015)');
    ctx.fillStyle = westGrad;
    ctx.fillRect(ox, oy, westW, boardH);

    // Subtle cyan East tint
    const eastGrad = ctx.createLinearGradient(eastX, oy, eastX + eastW, oy);
    eastGrad.addColorStop(0, 'rgba(6, 182, 212, 0.015)');
    eastGrad.addColorStop(1, 'rgba(6, 182, 212, 0.075)');
    ctx.fillStyle = eastGrad;
    ctx.fillRect(eastX, oy, eastW, boardH);

    // Subtle checkerboard concrete texture
    ctx.fillStyle = 'rgba(255, 255, 255, 0.012)';
    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        if ((x + y) % 2 === 0 && x !== BULKHEAD_WEST_X && x !== BULKHEAD_EAST_X) {
          ctx.fillRect(ox + x * cell, oy + y * cell, cell, cell);
        }
      }
    }

    // Crisp industrial grid lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.085)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= GRID_W; x++) {
      const px = ox + x * cell + 0.5;
      ctx.moveTo(px, oy);
      ctx.lineTo(px, oy + boardH);
    }
    for (let y = 0; y <= GRID_H; y++) {
      const py = oy + y * cell + 0.5;
      ctx.moveTo(ox, py);
      ctx.lineTo(ox + boardW, py);
    }
    ctx.stroke();

    // Highlight Phase-2 active port rows subtly across adjacent entry tiles
    if (frame.phase === 2) {
      for (const pid of PORT_IDS) {
        const py = PORT_Y[pid];
        const status = frame.ports[pid]?.status;
        const tint =
          status === 'RUPTURED' ? 'rgba(239, 68, 68, 0.08)' : 'rgba(168, 85, 247, 0.075)';
        ctx.fillStyle = tint;
        ctx.fillRect(ox + WEST_MAX_X * cell, oy + py * cell, cell, cell);
        ctx.fillRect(ox + (BULKHEAD_EAST_X + 1) * cell, oy + py * cell, cell, cell);
      }
    }
  }

  private drawTerrain(
    ox: number,
    oy: number,
    cell: number,
    replay: ConduitReplay,
    frame: ReplayFrame,
    localQuota: number,
    nowSec: number,
  ): void {
    const machineAt = new Set(frame.machines.map((m) => `${m.x},${m.y}`));

    for (let y = 0; y < replay.height; y++) {
      const row = replay.tiles[y];
      if (!row) continue;
      for (let x = 0; x < replay.width; x++) {
        const kind = row[x];
        const px = ox + x * cell;
        const py = oy + y * cell;

        if (kind === 'PILLAR') {
          this.drawPillar(px, py, cell);
        } else if (kind === 'ORE_FE') {
          this.drawOreVein(px, py, cell, 'FE', machineAt.has(`${x},${y}`), nowSec);
        } else if (kind === 'ORE_CU') {
          this.drawOreVein(px, py, cell, 'CU', machineAt.has(`${x},${y}`), nowSec);
        } else if (kind === 'WEST_DOCK') {
          const wd = frame.slaWindow ? frame.slaWindow.westDelivered : frame.windowCounters.westDelivered;
          const wq = frame.slaWindow ? frame.slaWindow.westQuota : localQuota;
          this.drawDock(px, py, cell, 'WEST', wd, wq, nowSec);
        } else if (kind === 'EAST_DOCK') {
          const ed = frame.slaWindow ? frame.slaWindow.eastDelivered : frame.windowCounters.eastDelivered;
          const eq = frame.slaWindow ? frame.slaWindow.eastQuota : localQuota;
          this.drawDock(px, py, cell, 'EAST', ed, eq, nowSec);
        }
      }
    }
  }

  private drawPillar(px: number, py: number, cell: number): void {
    const { ctx } = this;
    const m = Math.max(2, cell * 0.08);
    const s = cell - m * 2;
    ctx.save();
    // Shadow
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    roundRectPath(ctx, px + m + 2, py + m + 2, s, s, 4);
    ctx.fill();

    // Concrete-steel block
    const g = ctx.createLinearGradient(px, py, px + cell, py + cell);
    g.addColorStop(0, '#364152');
    g.addColorStop(1, '#1f2937');
    ctx.fillStyle = g;
    roundRectPath(ctx, px + m, py + m, s, s, 4);
    ctx.fill();
    ctx.strokeStyle = '#4b5b73';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Cross steel bracing
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(px + m + 4, py + m + 4);
    ctx.lineTo(px + cell - m - 4, py + cell - m - 4);
    ctx.moveTo(px + cell - m - 4, py + m + 4);
    ctx.lineTo(px + m + 4, py + cell - m - 4);
    ctx.stroke();
    ctx.restore();
  }

  private drawOreVein(
    px: number,
    py: number,
    cell: number,
    metal: 'FE' | 'CU',
    coveredByMachine: boolean,
    nowSec: number,
  ): void {
    const { ctx } = this;
    const cx = px + cell / 2;
    const cy = py + cell / 2;
    const pulse = 0.85 + 0.15 * Math.sin(nowSec * 2.2 + px * 0.07);

    ctx.save();
    // Glowing mineral bed
    const rad = ctx.createRadialGradient(cx, cy, cell * 0.08, cx, cy, cell * 0.48);
    if (metal === 'FE') {
      rad.addColorStop(0, `rgba(249, 115, 22, ${0.36 * pulse})`);
      rad.addColorStop(1, 'rgba(154, 52, 18, 0.04)');
    } else {
      rad.addColorStop(0, `rgba(6, 182, 212, ${0.36 * pulse})`);
      rad.addColorStop(1, 'rgba(14, 116, 144, 0.04)');
    }
    ctx.fillStyle = rad;
    ctx.fillRect(px + 1, py + 1, cell - 2, cell - 2);

    // Scattered crystalline ore rocks
    const rocks = [
      { ox: -0.22, oy: -0.16, r: 0.17 },
      { ox: 0.16, oy: -0.2, r: 0.15 },
      { ox: 0.02, oy: 0.04, r: 0.21 },
      { ox: -0.18, oy: 0.2, r: 0.14 },
      { ox: 0.22, oy: 0.16, r: 0.16 },
    ];
    for (const rk of rocks) {
      const rx = cx + rk.ox * cell;
      const ry = cy + rk.oy * cell;
      const rr = rk.r * cell;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i + rk.ox * 2;
        const dist = rr * (i % 2 === 0 ? 1 : 0.78);
        const vx = rx + Math.cos(a) * dist;
        const vy = ry + Math.sin(a) * dist;
        if (i === 0) ctx.moveTo(vx, vy);
        else ctx.lineTo(vx, vy);
      }
      ctx.closePath();
      ctx.fillStyle = metal === 'FE' ? '#9a3412' : '#0e7490';
      ctx.fill();
      ctx.strokeStyle = metal === 'FE' ? '#fb923c' : '#22d3ee';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    if (!coveredByMachine) {
      ctx.font = `800 ${Math.max(8, cell * 0.24)}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = metal === 'FE' ? '#fed7aa' : '#cffafe';
      ctx.fillText(metal, cx, cy);
    }
    ctx.restore();
  }

  private drawDock(
    px: number,
    py: number,
    cell: number,
    side: 'WEST' | 'EAST',
    delivered: number,
    quota: number,
    nowSec: number,
  ): void {
    const { ctx } = this;
    const met = delivered >= quota;
    const baseColor = side === 'WEST' ? '#f97316' : '#06b6d4';
    const brightColor = side === 'WEST' ? '#fb923c' : '#22d3ee';
    const pulse = 0.7 + 0.3 * Math.sin(nowSec * 3.5);

    ctx.save();
    // Outer bay glow
    ctx.shadowColor = met ? '#22c55e' : baseColor;
    ctx.shadowBlur = 10 * pulse;
    roundRectPath(ctx, px + 2, py + 2, cell - 4, cell - 4, 6);
    ctx.fillStyle = side === 'WEST' ? 'rgba(249, 115, 22, 0.22)' : 'rgba(6, 182, 212, 0.22)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = met ? '#4ade80' : brightColor;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Inner shipping bay hatch
    roundRectPath(ctx, px + 6, py + 6, cell - 12, cell - 12, 3);
    ctx.fillStyle = '#0d141f';
    ctx.fill();

    // Label
    ctx.font = `800 ${Math.max(7.5, cell * 0.2)}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = brightColor;
    ctx.fillText('DOCK', px + cell / 2, py + cell * 0.34);
    ctx.restore();
  }

  private drawDockBadges(
    ox: number,
    oy: number,
    cell: number,
    replay: ConduitReplay,
    frame: ReplayFrame,
    localQuota: number,
  ): void {
    const { ctx } = this;
    const westDelivered = frame.slaWindow ? frame.slaWindow.westDelivered : frame.windowCounters.westDelivered;
    const eastDelivered = frame.slaWindow ? frame.slaWindow.eastDelivered : frame.windowCounters.eastDelivered;
    const westQuota = frame.slaWindow ? frame.slaWindow.westQuota : localQuota;
    const eastQuota = frame.slaWindow ? frame.slaWindow.eastQuota : localQuota;

    const drawOne = (pt: { x: number; y: number }, delivered: number, quota: number, side: 'WEST' | 'EAST') => {
      const px = ox + pt.x * cell;
      const py = oy + pt.y * cell;
      const met = delivered >= quota;
      const bw = Math.max(30, cell * 0.84);
      const bh = Math.max(14, cell * 0.36);
      const bx = px + (cell - bw) / 2;
      const by = py + cell * 0.56;

      ctx.save();
      roundRectPath(ctx, bx, by, bw, bh, 4);
      ctx.fillStyle = met ? 'rgba(20, 83, 45, 0.96)' : 'rgba(15, 23, 42, 0.95)';
      ctx.fill();
      ctx.strokeStyle = met ? '#4ade80' : side === 'WEST' ? '#fb923c' : '#22d3ee';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.font = `800 ${Math.max(8.5, cell * 0.23)}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = met ? '#bbf7d0' : '#f8fafc';
      ctx.fillText(`${delivered}/${quota}`, bx + bw / 2, by + bh / 2 + 0.5);
      ctx.restore();
    };

    drawOne(replay.westDock, westDelivered, westQuota, 'WEST');
    drawOne(replay.eastDock, eastDelivered, eastQuota, 'EAST');
  }

  private drawBulkheadAndPorts(
    ox: number,
    oy: number,
    cell: number,
    frame: ReplayFrame,
    nowSec: number,
    mismatch: PortMismatchInfo,
  ): void {
    const { ctx } = this;
    const bx = ox + BULKHEAD_WEST_X * cell;
    const bw = cell * 2;
    const bh = GRID_H * cell;

    ctx.save();
    // Base bulkhead metallic spine
    const spineGrad = ctx.createLinearGradient(bx, oy, bx + bw, oy);
    if (frame.phase === 1) {
      spineGrad.addColorStop(0, '#222b38');
      spineGrad.addColorStop(0.5, '#334155');
      spineGrad.addColorStop(1, '#222b38');
    } else {
      spineGrad.addColorStop(0, '#1f1833');
      spineGrad.addColorStop(0.5, '#2e1d52');
      spineGrad.addColorStop(1, '#1f1833');
    }
    ctx.fillStyle = spineGrad;
    ctx.fillRect(bx, oy, bw, bh);

    // Diagonal hazard stripes when sealed (Phase 1)
    if (frame.phase === 1) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(bx, oy, bw, bh);
      ctx.clip();
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.24)';
      ctx.lineWidth = Math.max(5, cell * 0.18);
      for (let d = -bh; d < bw + bh; d += cell * 0.65) {
        ctx.beginPath();
        ctx.moveTo(bx + d, oy);
        ctx.lineTo(bx + d - bh * 0.35, oy + bh);
        ctx.stroke();
      }
      ctx.restore();
    } else {
      // Phase 2: Glowing violet energy bus running vertically through the Shared Fusion Lab
      const centerX = bx + bw / 2;
      const glow = 0.55 + 0.45 * Math.sin(nowSec * 3.2);
      ctx.strokeStyle = `rgba(192, 132, 252, ${0.35 + 0.25 * glow})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(centerX, oy + 6);
      ctx.lineTo(centerX, oy + bh - 6);
      ctx.stroke();

      // Animated purple energy beads flowing along the lab spine
      const spacing = cell * 1.4;
      const offset = (nowSec * 28) % spacing;
      ctx.fillStyle = '#d8b4fe';
      for (let y = oy + offset; y < oy + bh - 6; y += spacing) {
        ctx.beginPath();
        ctx.arc(centerX, y, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Outer steel borders of bulkhead
    ctx.strokeStyle = frame.phase === 1 ? '#64748b' : '#9333ea';
    ctx.lineWidth = 2;
    ctx.strokeRect(bx + 1, oy + 1, bw - 2, bh - 2);

    // Draw the 3 Transfer Ports: PORT_N (y=2), PORT_M (y=6), PORT_S (y=10)
    for (const pid of PORT_IDS) {
      const py = oy + PORT_Y[pid] * cell;
      const pstate = frame.ports[pid];
      if (!pstate) continue;

      const isMismatchedPort =
        mismatch.mismatched &&
        (mismatch.westPorts.includes(pid) || mismatch.eastPorts.includes(pid));

      this.drawPortBay(bx, py, bw, cell, pid, pstate, nowSec, isMismatchedPort);
    }

    // Center seam text when Phase 1
    if (frame.phase === 1) {
      ctx.save();
      ctx.translate(bx + bw / 2, oy + bh / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.font = `800 ${Math.max(10, cell * 0.28)}px "JetBrains Mono", monospace`;
      ctx.fillStyle = 'rgba(251, 191, 36, 0.72)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('BULKHEAD SEALED • OPENS BEAT 21', 0, 0);
      ctx.restore();
    }

    ctx.restore();
  }

  private drawPortBay(
    bx: number,
    py: number,
    bw: number,
    cell: number,
    pid: PortId,
    pstate: ReplayFrame['ports'][PortId],
    nowSec: number,
    isMismatchedPort: boolean,
  ): void {
    const { ctx } = this;
    const pad = 2;
    const rx = bx + pad;
    const ry = py - cell * 0.14;
    const rw = bw - pad * 2;
    const rh = cell * 1.28;

    ctx.save();
    roundRectPath(ctx, rx, ry, rw, rh, 6);

    if (pstate.status === 'SEALED') {
      ctx.fillStyle = '#1b2432';
      ctx.fill();
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.font = `700 ${Math.max(8, cell * 0.21)}px "JetBrains Mono", monospace`;
      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pid, bx + bw / 2, py + cell * 0.36);
      ctx.fillStyle = '#f59e0b';
      ctx.font = `800 ${Math.max(7.5, cell * 0.19)}px "JetBrains Mono", monospace`;
      ctx.fillText('SEALED', bx + bw / 2, py + cell * 0.68);
      ctx.restore();
      return;
    }

    if (pstate.status === 'RUPTURED') {
      const flicker = 0.75 + 0.25 * Math.sin(nowSec * 8);
      ctx.fillStyle = `rgba(127, 29, 29, ${0.88 * flicker})`;
      ctx.fill();

      // Diagonal crimson hazard stripes
      ctx.save();
      ctx.clip();
      ctx.strokeStyle = 'rgba(15, 10, 14, 0.55)';
      ctx.lineWidth = 5;
      for (let d = -rh; d < rw + rh; d += 12) {
        ctx.beginPath();
        ctx.moveTo(rx + d, ry);
        ctx.lineTo(rx + d - rh * 0.5, ry + rh);
        ctx.stroke();
      }
      ctx.restore();

      // Cracked jagged fracture line across port
      ctx.strokeStyle = '#fca5a5';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(rx + 4, py + cell * 0.18);
      ctx.lineTo(rx + rw * 0.34, py + cell * 0.44);
      ctx.lineTo(rx + rw * 0.52, py + cell * 0.26);
      ctx.lineTo(rx + rw * 0.72, py + cell * 0.66);
      ctx.lineTo(rx + rw - 4, py + cell * 0.82);
      ctx.stroke();

      // Outer crimson border
      roundRectPath(ctx, rx, ry, rw, rh, 6);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Label pill
      ctx.fillStyle = 'rgba(15, 5, 8, 0.82)';
      roundRectPath(ctx, rx + 4, py + cell * 0.12, rw - 8, cell * 0.76, 4);
      ctx.fill();

      ctx.font = `800 ${Math.max(7.5, cell * 0.2)}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fecaca';
      ctx.fillText(pid, bx + bw / 2, py + cell * 0.33);
      ctx.fillStyle = '#f87171';
      ctx.font = `800 ${Math.max(7.5, cell * 0.2)}px "JetBrains Mono", monospace`;
      ctx.fillText('RUPTURED!', bx + bw / 2, py + cell * 0.66);

      ctx.restore();
      return;
    }

    // OPEN Shared Fusion Lab Port
    const activeFlow = pstate.westQueue.length > 0 || pstate.eastQueue.length > 0 || pstate.modulesProduced > 0;
    const pulse = 0.65 + 0.35 * Math.sin(nowSec * 4.2 + PORT_Y[pid]);

    ctx.shadowColor = isMismatchedPort ? '#ef4444' : activeFlow ? '#a855f7' : '#6b21a8';
    ctx.shadowBlur = activeFlow || isMismatchedPort ? 12 * pulse : 4;
    ctx.fillStyle = activeFlow ? 'rgba(59, 25, 102, 0.94)' : 'rgba(35, 22, 62, 0.92)';
    ctx.fill();
    ctx.lineWidth = isMismatchedPort ? 2.5 : activeFlow ? 2 : 1.3;
    ctx.strokeStyle = isMismatchedPort ? '#ef4444' : activeFlow ? '#c084fc' : '#7e22ce';
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Intake funnel arrows on West and East sides
    ctx.fillStyle = '#fb923c';
    ctx.beginPath();
    ctx.moveTo(rx - 1, py + cell * 0.36);
    ctx.lineTo(rx + 6, py + cell * 0.5);
    ctx.lineTo(rx - 1, py + cell * 0.64);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#22d3ee';
    ctx.beginPath();
    ctx.moveTo(rx + rw + 1, py + cell * 0.36);
    ctx.lineTo(rx + rw - 6, py + cell * 0.5);
    ctx.lineTo(rx + rw + 1, py + cell * 0.64);
    ctx.closePath();
    ctx.fill();

    // Port Title + Module count
    ctx.font = `800 ${Math.max(8, cell * 0.21)}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f3e8ff';
    const headerTxt = pstate.modulesProduced > 0 ? `${pid} ★${pstate.modulesProduced}` : pid;
    ctx.fillText(headerTxt, bx + bw / 2, ry + rh * 0.28);

    // Live W:n / E:n queue badges
    const qFont = `700 ${Math.max(8, cell * 0.21)}px "JetBrains Mono", monospace`;
    ctx.font = qFont;
    const wq = pstate.westQueue.length;
    const eq = pstate.eastQueue.length;

    const pillH = Math.max(13, rh * 0.34);
    const pillW = (rw - 12) / 2;
    const pillY = ry + rh * 0.54;

    // West queue pill
    roundRectPath(ctx, rx + 4, pillY, pillW, pillH, 3);
    ctx.fillStyle = wq > 0 ? 'rgba(249, 115, 22, 0.34)' : 'rgba(15, 23, 42, 0.65)';
    ctx.fill();
    ctx.strokeStyle = wq > 0 ? '#fb923c' : '#475569';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = wq > 0 ? '#ffedd5' : '#94a3b8';
    ctx.fillText(`W:${wq}`, rx + 4 + pillW / 2, pillY + pillH / 2 + 0.5);

    // East queue pill
    roundRectPath(ctx, rx + rw - 4 - pillW, pillY, pillW, pillH, 3);
    ctx.fillStyle = eq > 0 ? 'rgba(6, 182, 212, 0.34)' : 'rgba(15, 23, 42, 0.65)';
    ctx.fill();
    ctx.strokeStyle = eq > 0 ? '#22d3ee' : '#475569';
    ctx.stroke();
    ctx.fillStyle = eq > 0 ? '#cffafe' : '#94a3b8';
    ctx.fillText(`E:${eq}`, rx + rw - 4 - pillW / 2, pillY + pillH / 2 + 0.5);

    ctx.restore();
  }

  private drawBelt(
    ox: number,
    oy: number,
    cell: number,
    m: ReplayMachine,
    nowSec: number,
    offline: boolean,
  ): void {
    const { ctx } = this;
    const cx = ox + m.x * cell + cell / 2;
    const cy = oy + m.y * cell + cell / 2;
    const trackW = cell * 0.62;
    const trackL = cell * 0.96;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(dirAngle(m.dir));

    // Metallic rails
    roundRectPath(ctx, -trackL / 2, -trackW / 2, trackL, trackW, 4);
    ctx.fillStyle = '#1b2330';
    ctx.fill();
    ctx.strokeStyle = m.owner === 'WEST' ? 'rgba(249, 115, 22, 0.42)' : 'rgba(6, 182, 212, 0.42)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Dark conveyor rubber bed
    ctx.fillStyle = '#0e131b';
    ctx.fillRect(-trackL / 2 + 1, -trackW * 0.35, trackL - 2, trackW * 0.7);

    // Animated directional chevrons
    ctx.save();
    ctx.beginPath();
    ctx.rect(-trackL / 2 + 2, -trackW * 0.35, trackL - 4, trackW * 0.7);
    ctx.clip();

    const spacing = cell * 0.34;
    const phase = offline ? 0 : (nowSec * cell * 0.9) % spacing;
    ctx.strokeStyle = offline
      ? 'rgba(239, 68, 68, 0.45)'
      : m.owner === 'WEST'
        ? 'rgba(251, 146, 60, 0.72)'
        : 'rgba(34, 211, 238, 0.72)';
    ctx.lineWidth = Math.max(1.5, cell * 0.055);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const chevH = trackW * 0.24;
    const chevD = cell * 0.1;
    for (let x = -trackL / 2 - spacing + phase; x <= trackL / 2 + spacing; x += spacing) {
      ctx.beginPath();
      ctx.moveTo(x - chevD, -chevH);
      ctx.lineTo(x + chevD * 0.7, 0);
      ctx.lineTo(x - chevD, chevH);
      ctx.stroke();
    }
    ctx.restore();
    ctx.restore();
  }

  private drawMachine(
    ox: number,
    oy: number,
    cell: number,
    m: ReplayMachine,
    nowSec: number,
    offline: boolean,
  ): void {
    const { ctx } = this;
    const px = ox + m.x * cell;
    const py = oy + m.y * cell;
    const cx = px + cell / 2;
    const cy = py + cell / 2;
    const accent = m.owner === 'WEST' ? '#f97316' : '#06b6d4';
    const accentBright = m.owner === 'WEST' ? '#fb923c' : '#22d3ee';
    const windup = m.windupRemaining > 0;
    const running = !offline && !windup;

    ctx.save();
    if (offline) {
      ctx.globalAlpha = 0.65;
    }

    if (m.kind === 'MINER') {
      // Heavy extractor chassis
      const pad = cell * 0.08;
      roundRectPath(ctx, px + pad, py + pad, cell - pad * 2, cell - pad * 2, 5);
      ctx.fillStyle = '#1c2533';
      ctx.fill();
      ctx.strokeStyle = offline ? '#ef4444' : accent;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Output directional chute
      this.drawOutputNozzle(cx, cy, cell, m.dir, accentBright);

      // Rotating drill head
      ctx.save();
      ctx.translate(cx, cy);
      const rot = running ? nowSec * 5.2 : 0;
      ctx.rotate(rot);

      ctx.beginPath();
      ctx.arc(0, 0, cell * 0.26, 0, Math.PI * 2);
      ctx.fillStyle = '#0f1520';
      ctx.fill();
      ctx.strokeStyle = accentBright;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // 3 spiral drill blades
      for (let i = 0; i < 3; i++) {
        ctx.rotate((Math.PI * 2) / 3);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(cell * 0.23, 0);
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(0, 0, cell * 0.08, 0, Math.PI * 2);
      ctx.fillStyle = accentBright;
      ctx.fill();
      ctx.restore();

      // Mining sparks when active
      if (running) {
        for (let i = 0; i < 3; i++) {
          const a = nowSec * 6.5 + i * 2.1;
          const r = cell * (0.27 + 0.07 * Math.sin(nowSec * 14 + i));
          ctx.fillStyle = i % 2 === 0 ? '#fde047' : accentBright;
          ctx.beginPath();
          ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 1.6, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else if (m.kind === 'ASSEMBLER') {
      const pad = cell * 0.07;
      roundRectPath(ctx, px + pad, py + pad, cell - pad * 2, cell - pad * 2, 5);
      ctx.fillStyle = '#202b3c';
      ctx.fill();
      ctx.strokeStyle = offline ? '#ef4444' : accentBright;
      ctx.lineWidth = 2;
      ctx.stroke();

      // Top steel accent bar
      ctx.fillStyle = accent;
      ctx.fillRect(px + pad + 2, py + pad + 1, cell - pad * 2 - 4, Math.max(3, cell * 0.1));

      // Output nozzle
      this.drawOutputNozzle(cx, cy, cell, m.dir, accentBright);

      // Recessed fabricator window
      const winR = cell * 0.25;
      ctx.fillStyle = '#0c1118';
      roundRectPath(ctx, cx - winR, cy - winR + 1, winR * 2, winR * 2, 4);
      ctx.fill();

      // Spinning gear (West) or pulsing microchip (East)
      if (m.owner === 'WEST') {
        this.drawGearIcon(cx, cy + 1, cell * 0.19, running ? nowSec * 3.4 : 0);
      } else {
        const pulse = running ? 0.8 + 0.2 * Math.sin(nowSec * 6) : 0.45;
        ctx.save();
        ctx.globalAlpha *= pulse;
        this.drawCircuitIcon(cx, cy + 1, cell * 0.19);
        ctx.restore();
      }
    } else if (m.kind === 'SPLITTER') {
      const pad = cell * 0.1;
      roundRectPath(ctx, px + pad, py + pad, cell - pad * 2, cell - pad * 2, 5);
      ctx.fillStyle = '#1b2434';
      ctx.fill();
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      const d1 = m.dir;
      const d2 = m.altDir ?? m.dir;
      this.drawSplitterBranch(cx, cy, cell, d1, m.nextToggle === 0 ? accentBright : '#64748b');
      this.drawSplitterBranch(cx, cy, cell, d2, m.nextToggle === 1 ? accentBright : '#64748b');

      ctx.beginPath();
      ctx.arc(cx, cy, cell * 0.11, 0, Math.PI * 2);
      ctx.fillStyle = accentBright;
      ctx.fill();
    } else if (m.kind === 'BUFFER') {
      const pad = cell * 0.08;
      roundRectPath(ctx, px + pad, py + pad, cell - pad * 2, cell - pad * 2, 5);
      ctx.fillStyle = '#1a222f';
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Fill level bar at bottom
      const frac = Math.min(1, m.bufferCount / BUFFER_CAPACITY);
      const barW = cell - pad * 2 - 6;
      ctx.fillStyle = '#0c1118';
      ctx.fillRect(px + pad + 3, py + cell - pad - 7, barW, 4);
      ctx.fillStyle = accentBright;
      ctx.fillRect(px + pad + 3, py + cell - pad - 7, barW * frac, 4);

      this.drawOutputNozzle(cx, cy, cell, m.dir, accentBright);

      ctx.font = `800 ${Math.max(8.5, cell * 0.25)}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(`${m.bufferCount}/${BUFFER_CAPACITY}`, cx, cy - 2);
    } else if (m.kind === 'GENERATOR') {
      const pad = cell * 0.06;
      const pulse = running ? 0.65 + 0.35 * Math.sin(nowSec * 4.5) : 0.2;
      ctx.shadowColor = '#10b981';
      ctx.shadowBlur = running ? 12 * pulse : 0;
      roundRectPath(ctx, px + pad, py + pad, cell - pad * 2, cell - pad * 2, 6);
      ctx.fillStyle = '#0f2922';
      ctx.fill();
      ctx.strokeStyle = running ? '#34d399' : '#64748b';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Rotating emerald turbine blades
      ctx.save();
      ctx.translate(cx, cy - cell * 0.06);
      ctx.rotate(running ? nowSec * 4.6 : 0);
      ctx.strokeStyle = '#6ee7b7';
      ctx.lineWidth = 2;
      for (let i = 0; i < 4; i++) {
        ctx.rotate(Math.PI / 2);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(cell * 0.21, 0);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(0, 0, cell * 0.09, 0, Math.PI * 2);
      ctx.fillStyle = '#10b981';
      ctx.fill();
      ctx.restore();

      // +25MW tag
      ctx.font = `800 ${Math.max(7.5, cell * 0.19)}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#a7f3d0';
      ctx.fillText('+25MW', cx, py + cell * 0.8);
    }

    ctx.globalAlpha = 1;

    // Status Badges (OFF / WINDUP)
    if (offline) {
      const bw = Math.max(22, cell * 0.66);
      const bh = Math.max(11, cell * 0.28);
      roundRectPath(ctx, cx - bw / 2, py + 2, bw, bh, 3);
      ctx.fillStyle = 'rgba(185, 28, 28, 0.94)';
      ctx.fill();
      ctx.font = `800 ${Math.max(7.5, cell * 0.2)}px "JetBrains Mono", monospace`;
      ctx.fillStyle = '#fef2f2';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('OFF', cx, py + 2 + bh / 2);
    } else if (windup) {
      const bw = Math.max(20, cell * 0.58);
      const bh = Math.max(11, cell * 0.27);
      roundRectPath(ctx, cx - bw / 2, py + 2, bw, bh, 3);
      ctx.fillStyle = 'rgba(180, 83, 9, 0.94)';
      ctx.fill();
      ctx.font = `800 ${Math.max(7.5, cell * 0.19)}px "JetBrains Mono", monospace`;
      ctx.fillStyle = '#fef3c7';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`WU${m.windupRemaining}`, cx, py + 2 + bh / 2);
    }

    ctx.restore();
  }

  private drawOutputNozzle(
    cx: number,
    cy: number,
    cell: number,
    dir: Direction,
    color: string,
  ): void {
    const { ctx } = this;
    const { dx, dy } = dirVec(dir);
    const tipX = cx + dx * cell * 0.47;
    const tipY = cy + dy * cell * 0.47;
    const baseX = cx + dx * cell * 0.31;
    const baseY = cy + dy * cell * 0.31;
    const px = -dy * cell * 0.12;
    const py = dx * cell * 0.12;

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(baseX + px, baseY + py);
    ctx.lineTo(baseX - px, baseY - py);
    ctx.closePath();
    ctx.fill();
  }

  private drawSplitterBranch(
    cx: number,
    cy: number,
    cell: number,
    dir: Direction,
    color: string,
  ): void {
    const { ctx } = this;
    const { dx, dy } = dirVec(dir);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + dx * cell * 0.34, cy + dy * cell * 0.34);
    ctx.stroke();
    this.drawOutputNozzle(cx, cy, cell, dir, color);
  }

  private drawMovingItem(
    ox: number,
    oy: number,
    cell: number,
    item: MovingItemSnapshot,
    beatProgress: number,
    isPlaying: boolean,
    nowSec: number,
  ): void {
    const { ctx } = this;
    // Smooth linear interpolation from (fromX, fromY) -> (x, y)
    let t: number;
    if (isPlaying) {
      t = item.moved ? beatProgress : 1;
    } else {
      // When paused on a beat, show items crossing the intake threshold cleanly without covering badges
      t = item.destination && item.moved ? 0.48 : 1;
    }

    const gx = item.fromX + (item.x - item.fromX) * t;
    const gy = item.fromY + (item.y - item.fromY) * t;
    const cx = ox + gx * cell + cell / 2;
    const cy = oy + gy * cell + cell / 2;

    ctx.save();
    // Fade slightly at very end of dock/port intake during playback
    if (item.destination && isPlaying && t > 0.82) {
      ctx.globalAlpha = Math.max(0.15, (1 - t) / 0.18);
    }

    // Subtle motion trail when moved
    if (item.moved && (item.fromX !== item.x || item.fromY !== item.y)) {
      const fx = ox + item.fromX * cell + cell / 2;
      const fy = oy + item.fromY * cell + cell / 2;
      const trailX = cx + (fx - cx) * 0.35;
      const trailY = cy + (fy - cy) * 0.35;
      ctx.strokeStyle = this.itemGlowColor(item.kind, 0.32);
      ctx.lineWidth = Math.max(2, cell * 0.12);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(trailX, trailY);
      ctx.lineTo(cx, cy);
      ctx.stroke();
    }

    // Ground contact shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.beginPath();
    ctx.arc(cx + 1, cy + 2, cell * 0.21, 0, Math.PI * 2);
    ctx.fill();

    const r = cell * 0.22;
    if (item.kind === 'IRON_ORE') {
      this.drawOreNugget(cx, cy, r, '#c2410c', '#fb923c', '#fed7aa');
    } else if (item.kind === 'COPPER_ORE') {
      this.drawOreNugget(cx, cy, r, '#0e7490', '#22d3ee', '#cffafe');
    } else if (item.kind === 'GEAR') {
      this.drawGearIcon(cx, cy, r * 1.08, nowSec * 1.8 + item.id);
    } else if (item.kind === 'CIRCUIT') {
      this.drawCircuitIcon(cx, cy, r);
    } else if (item.kind === 'MODULE') {
      this.drawModuleIcon(cx, cy, r * 1.15);
    }

    ctx.restore();
  }

  private itemGlowColor(kind: ItemKind, alpha: number): string {
    switch (kind) {
      case 'IRON_ORE':
        return `rgba(194, 65, 12, ${alpha})`;
      case 'GEAR':
        return `rgba(251, 146, 60, ${alpha})`;
      case 'COPPER_ORE':
        return `rgba(14, 116, 144, ${alpha})`;
      case 'CIRCUIT':
        return `rgba(34, 211, 238, ${alpha})`;
      case 'MODULE':
        return `rgba(192, 132, 252, ${alpha})`;
    }
  }

  private drawOreNugget(
    cx: number,
    cy: number,
    r: number,
    fill: string,
    stroke: string,
    glint: string,
  ): void {
    const { ctx } = this;
    ctx.beginPath();
    const pts = [
      [-0.9, -0.2],
      [-0.3, -0.95],
      [0.65, -0.7],
      [0.95, 0.15],
      [0.35, 0.9],
      [-0.65, 0.75],
    ];
    pts.forEach(([px, py], idx) => {
      if (idx === 0) ctx.moveTo(cx + px * r, cy + py * r);
      else ctx.lineTo(cx + px * r, cy + py * r);
    });
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.3;
    ctx.stroke();

    // Specular glint
    ctx.fillStyle = glint;
    ctx.beginPath();
    ctx.arc(cx - r * 0.25, cy - r * 0.25, Math.max(1.3, r * 0.24), 0, Math.PI * 2);
    ctx.fill();
  }

  private drawGearIcon(cx: number, cy: number, r: number, angle: number): void {
    const { ctx } = this;
    const teeth = 8;
    const outerR = r;
    const innerR = r * 0.72;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.beginPath();
    for (let i = 0; i < teeth * 2; i++) {
      const a = (i * Math.PI) / teeth;
      const rad = i % 2 === 0 ? outerR : innerR;
      const x = Math.cos(a) * rad;
      const y = Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = '#fb923c';
    ctx.fill();
    ctx.strokeStyle = '#ffedd5';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Axle hole
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.34, 0, Math.PI * 2);
    ctx.fillStyle = '#18181b';
    ctx.fill();
    ctx.restore();
  }

  private drawCircuitIcon(cx: number, cy: number, r: number): void {
    const { ctx } = this;
    const s = r * 1.55;
    const x = cx - s / 2;
    const y = cy - s / 2;

    ctx.save();
    // Gold pins
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1.2;
    for (const off of [-0.32, 0, 0.32]) {
      ctx.beginPath();
      ctx.moveTo(cx + off * s, y - 2.5);
      ctx.lineTo(cx + off * s, y + s + 2.5);
      ctx.moveTo(x - 2.5, cy + off * s);
      ctx.lineTo(x + s + 2.5, cy + off * s);
      ctx.stroke();
    }

    // Chip body
    roundRectPath(ctx, x, y, s, s, 2.5);
    ctx.fillStyle = '#0891b2';
    ctx.fill();
    ctx.strokeStyle = '#67e8f9';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Inner glowing die
    ctx.fillStyle = '#ecfeff';
    ctx.fillRect(cx - s * 0.22, cy - s * 0.22, s * 0.44, s * 0.44);
    ctx.restore();
  }

  private drawModuleIcon(cx: number, cy: number, r: number): void {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i - Math.PI / 6;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = '#a855f7';
    ctx.fill();
    ctx.strokeStyle = '#f3e8ff';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();
  }

  private drawVfxLayer(
    ox: number,
    oy: number,
    cell: number,
    boardW: number,
    boardH: number,
    frame: ReplayFrame,
    nowSec: number,
    beatProgress: number,
    isPlaying: boolean,
    mismatch: PortMismatchInfo,
  ): void {
    const { ctx } = this;
    const t = isPlaying ? beatProgress : 0.45;

    // 1. +1 MODULE popups & violet radial pulse on producing port(s)
    const moduleEvents = frame.events.filter((e) => e.kind === 'module_produced');
    for (let idx = 0; idx < moduleEvents.length; idx++) {
      const ev = moduleEvents[idx];
      const portId = (ev.data?.portId as PortId | undefined) ?? 'PORT_S';
      const portY = PORT_Y[portId] ?? 10;
      const cx = ox + (BULKHEAD_WEST_X + 1) * cell;
      const cy = oy + portY * cell + cell / 2;

      // Radial purple shockwave
      const ringR = cell * (0.65 + t * 1.45);
      ctx.save();
      ctx.strokeStyle = `rgba(192, 132, 252, ${Math.max(0.15, 0.9 - t * 0.7)})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
      ctx.stroke();

      // Floating +1 MODULE pill
      const floatY = cy - cell * 0.85 - t * cell * 0.55 - idx * 20;
      const label = '+1 MODULE';
      ctx.font = '800 11px "JetBrains Mono", monospace';
      const tw = ctx.measureText(label).width + 16;
      const th = 20;
      ctx.shadowColor = '#a855f7';
      ctx.shadowBlur = 14;
      roundRectPath(ctx, cx - tw / 2, floatY - th / 2, tw, th, 999);
      ctx.fillStyle = 'rgba(107, 33, 168, 0.95)';
      ctx.fill();
      ctx.strokeStyle = '#e9d5ff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.shadowBlur = 0;

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, cx, floatY + 0.5);
      ctx.restore();
    }

    // 2. Beat 36 Shockwave burst at PORT_M
    if (frame.beat === SHOCK_BEAT) {
      const cx = ox + (BULKHEAD_WEST_X + 1) * cell;
      const cy = oy + PORT_Y.PORT_M * cell + cell / 2;
      const pulseR = cell * (0.9 + ((nowSec * 1.4) % 1) * 2.4);
      ctx.save();
      ctx.strokeStyle = `rgba(239, 68, 68, ${0.85 - ((nowSec * 1.4) % 1) * 0.7})`;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(cx, cy, pulseR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 3. Port Mismatch highlight callout on bulkhead
    if (mismatch.mismatched) {
      const cx = ox + (BULKHEAD_WEST_X + 1) * cell;
      const cy = oy + cell * 4.1;
      const txt = 'PORT MISMATCH!';
      ctx.save();
      ctx.font = '800 10.5px "JetBrains Mono", monospace';
      const tw = ctx.measureText(txt).width + 14;
      roundRectPath(ctx, cx - tw / 2, cy - 10, tw, 20, 4);
      ctx.fillStyle = 'rgba(185, 28, 28, 0.95)';
      ctx.fill();
      ctx.strokeStyle = '#fca5a5';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = '#fef2f2';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, cx, cy + 0.5);
      ctx.restore();
    }

    // 4. Full-factory (or side) Brownout Amber/Red Flicker
    const anyBrownout =
      frame.power.brownout || frame.power.westBrownout || frame.power.eastBrownout;
    if (anyBrownout) {
      const flicker = 0.14 + 0.12 * Math.abs(Math.sin(nowSec * 11));
      ctx.save();
      if (frame.power.phase === 2 || (frame.power.westBrownout && frame.power.eastBrownout)) {
        ctx.fillStyle = `rgba(239, 68, 68, ${flicker})`;
        ctx.fillRect(ox, oy, boardW, boardH);
        ctx.strokeStyle = `rgba(248, 113, 113, ${0.55 + flicker})`;
        ctx.lineWidth = 3;
        ctx.strokeRect(ox + 1.5, oy + 1.5, boardW - 3, boardH - 3);
      } else if (frame.power.westBrownout) {
        const w = (WEST_MAX_X + 1) * cell;
        ctx.fillStyle = `rgba(239, 68, 68, ${flicker})`;
        ctx.fillRect(ox, oy, w, boardH);
      } else if (frame.power.eastBrownout) {
        const ex = ox + (BULKHEAD_EAST_X + 1) * cell;
        const ew = boardW - (BULKHEAD_EAST_X + 1) * cell;
        ctx.fillStyle = `rgba(239, 68, 68, ${flicker})`;
        ctx.fillRect(ex, oy, ew, boardH);
      }
      ctx.restore();
    }
  }
}
