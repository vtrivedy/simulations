import type {
  CrewStateSnapshot,
  LineMeta,
  NodeMeta,
  OperatorMeta,
  ReplaySession,
  SelectedEntity,
  TickFrame
} from './types';

export interface OverlayOptions {
  showWeather: boolean;
  showRoads: boolean;
  showLabels: boolean;
  showTerritories: boolean;
}

export interface HoverResult {
  entity: SelectedEntity;
  screenX: number;
  screenY: number;
  html: string;
}

function thermalColor(pct: number, tripped: boolean): string {
  if (tripped) return '#ef4444';
  if (pct >= 92) return '#ef4444';
  if (pct >= 72) return '#f59e0b';
  if (pct >= 45) return '#38bdf8';
  return '#10b981';
}

function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function plantShortTag(plantType?: string): string {
  switch (plantType) {
    case 'solar':
      return 'SOL';
    case 'gas':
      return 'GAS';
    case 'battery':
      return 'BAT';
    case 'peaker':
      return 'PKR';
    case 'hydro':
      return 'HYD';
    case 'wind':
      return 'WND';
    default:
      return 'SUB';
  }
}

export class GridCanvasRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private width = 1;
  private height = 1;
  private dpr = 1;

  // Camera transform
  public panX = 0;
  public panY = 0;
  public zoom = 1;

  private nodeScreenPos = new Map<string, { x: number; y: number }>();
  private crewScreenPos = new Map<string, { x: number; y: number }>();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to acquire 2D canvas context');
    this.ctx = ctx;
    this.resize();
  }

  public resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const tw = Math.round(this.width * this.dpr);
    const th = Math.round(this.height * this.dpr);
    if (this.canvas.width !== tw || this.canvas.height !== th) {
      this.canvas.width = tw;
      this.canvas.height = th;
    }
  }

  public resetCamera(): void {
    this.panX = 0;
    this.panY = 0;
    this.zoom = 1;
  }

  public zoomAt(screenX: number, screenY: number, factor: number): void {
    const nextZoom = Math.max(0.65, Math.min(2.8, this.zoom * factor));
    const ratio = nextZoom / this.zoom;
    this.panX = screenX - (screenX - this.panX) * ratio;
    this.panY = screenY - (screenY - this.panY) * ratio;
    this.zoom = nextZoom;
  }

  /** Convert normalized [0..1, 0..1] map coordinates to canvas screen coordinates */
  private toScreen(nx: number, ny: number): { x: number; y: number } {
    const padX = 48;
    const padTop = 44;
    const padBottom = 86;
    const usableW = Math.max(120, this.width - padX * 2);
    const usableH = Math.max(120, this.height - padTop - padBottom);
    const baseX = padX + nx * usableW;
    const baseY = padTop + ny * usableH;
    return {
      x: baseX * this.zoom + this.panX,
      y: baseY * this.zoom + this.panY
    };
  }

  private getCrewScreenPos(
    crew: CrewStateSnapshot,
    nodeMap: Map<string, NodeMeta>
  ): { x: number; y: number } {
    if (typeof crew.x === 'number' && typeof crew.y === 'number') {
      return this.toScreen(crew.x, crew.y);
    }
    const fromN = nodeMap.get(crew.fromNodeId);
    const toN = nodeMap.get(crew.toNodeId);
    if (fromN && toN) {
      const nx = fromN.x + (toN.x - fromN.x) * crew.progress;
      const ny = fromN.y + (toN.y - fromN.y) * crew.progress;
      return this.toScreen(nx, ny);
    }
    if (fromN) return this.toScreen(fromN.x, fromN.y);
    return this.toScreen(0.5, 0.5);
  }

  public render(
    session: ReplaySession,
    frame: TickFrame,
    overlays: OverlayOptions,
    selected: SelectedEntity,
    animTimeMs: number
  ): void {
    this.resize();
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Deep Obsidian Tactical Background + Subtle Engineering Grid
    ctx.fillStyle = '#060a12';
    ctx.fillRect(0, 0, this.width, this.height);
    this.drawTacticalGrid(ctx);

    const opMap = new Map<string, OperatorMeta>(session.operators.map((o) => [o.id, o]));
    const nodeMap = new Map<string, NodeMeta>(session.nodes.map((n) => [n.id, n]));

    this.nodeScreenPos.clear();
    for (const n of session.nodes) {
      this.nodeScreenPos.set(n.id, this.toScreen(n.x, n.y));
    }

    // 2. Territorial Regions with Local Gen/Load Gauges
    if (overlays.showTerritories) {
      this.drawTerritories(ctx, session, frame, selected);
    }

    // 3. Weather Overlays (Storm / Heatwave / Ice)
    if (overlays.showWeather && frame.weather.length > 0) {
      this.drawWeatherCells(ctx, frame, animTimeMs);
    }

    // 4. Road Corridors (under transmission lines)
    if (overlays.showRoads) {
      this.drawRoadLinks(ctx, session, frame);
    }

    // 5. Transmission Tie-Lines (Thermal Glow + Animated Power Flow)
    this.drawTransmissionLines(ctx, session, frame, overlays, selected, animTimeMs);

    // 6. Substations, Generation Plants, Hospitals & Fault Halos
    this.drawNodes(ctx, session, frame, opMap, overlays, selected, animTimeMs);

    // 7. Animated Moving Repair Crews
    this.drawCrews(ctx, frame, opMap, nodeMap, selected, animTimeMs);

    // 7b. Weather Banner Pills (drawn above nodes so never occluded)
    if (overlays.showWeather && frame.weather.length > 0) {
      this.drawWeatherLabels(ctx, frame);
    }

    // 8. Blackout subtle red vignette when collapsed
    if (frame.stability === 'blackout') {
      const grad = ctx.createRadialGradient(
        this.width / 2,
        this.height / 2,
        Math.min(this.width, this.height) * 0.25,
        this.width / 2,
        this.height / 2,
        Math.max(this.width, this.height) * 0.72
      );
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, 'rgba(185, 28, 28, 0.28)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, this.width, this.height);
    }
  }

  private drawTacticalGrid(ctx: CanvasRenderingContext2D): void {
    const spacing = Math.max(24, 44 * this.zoom);
    const ox = ((this.panX % spacing) + spacing) % spacing;
    const oy = ((this.panY % spacing) + spacing) % spacing;

    ctx.strokeStyle = 'rgba(56, 189, 248, 0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = ox; x < this.width; x += spacing) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, this.height);
    }
    for (let y = oy; y < this.height; y += spacing) {
      ctx.moveTo(0, y);
      ctx.lineTo(this.width, y);
    }
    ctx.stroke();

    // Fine crosshair dots at intersections
    ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
    for (let x = ox; x < this.width; x += spacing * 2) {
      for (let y = oy; y < this.height; y += spacing * 2) {
        ctx.fillRect(x - 1, y - 1, 2, 2);
      }
    }
  }

  private drawTerritories(
    ctx: CanvasRenderingContext2D,
    session: ReplaySession,
    frame: TickFrame,
    selected: SelectedEntity
  ): void {
    for (const op of session.operators) {
      if (op.polygon.length < 3) continue;
      const pts = op.polygon.map(([nx, ny]) => this.toScreen(nx, ny));
      const isSel = selected?.kind === 'operator' && selected.id === op.id;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.closePath();

      ctx.fillStyle = op.territoryColor;
      ctx.fill();

      ctx.strokeStyle = isSel ? op.color : `${op.color}55`;
      ctx.lineWidth = isSel ? 2 : 1.1;
      ctx.setLineDash(isSel ? [] : [5, 5]);
      ctx.stroke();
      ctx.restore();

      // Territory header tag + compact Gen/Load mini-gauge
      const lp = this.toScreen(op.labelPos[0], op.labelPos[1]);
      const metrics = frame.operators[op.id];
      if (!metrics) continue;

      const boxW = 148;
      const boxH = 32;
      const bx = lp.x - boxW / 2;
      const by = lp.y - boxH / 2;

      ctx.save();
      ctx.fillStyle = 'rgba(8, 13, 23, 0.84)';
      ctx.strokeStyle = `${op.color}70`;
      ctx.lineWidth = 1;
      this.roundRect(ctx, bx, by, boxW, boxH, 5);
      ctx.fill();
      ctx.stroke();

      // Color bar on left edge
      ctx.fillStyle = op.color;
      this.roundRect(ctx, bx + 1, by + 3, 3, boxH - 6, 1.5);
      ctx.fill();

      // Callsign & Net export
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.fillStyle = '#f1f5f9';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(op.callsign, bx + 9, by + 4);

      const rep = frame.reputation?.find((r) => r.operatorId === op.id);
      if (rep) {
        const csW = ctx.measureText(op.callsign).width;
        const pct = Math.round(rep.reliabilityScore * 100);
        ctx.font = '600 8.5px "JetBrains Mono", monospace';
        ctx.fillStyle = pct >= 85 ? '#34d399' : pct >= 60 ? '#fbbf24' : '#f87171';
        ctx.fillText(`★${pct}`, bx + 9 + csW + 6, by + 5);
        ctx.font = '700 10px "JetBrains Mono", monospace';
      }

      const netSign = metrics.netExportMw >= 0 ? '+' : '';
      ctx.font = '600 9.5px "JetBrains Mono", monospace';
      ctx.fillStyle = metrics.netExportMw >= 0 ? '#34d399' : '#fbbf24';
      ctx.textAlign = 'right';
      ctx.fillText(`${netSign}${Math.round(metrics.netExportMw)} MW`, bx + boxW - 7, by + 4);

      // Gen vs Demand mini dual bar
      const barX = bx + 9;
      const barY = by + 20;
      const barW = boxW - 16;
      const maxRef = Math.max(metrics.generationMw, metrics.demandMw, 60);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.fillRect(barX, barY, barW, 5);

      const genW = Math.min(barW, (metrics.generationMw / maxRef) * barW);
      ctx.fillStyle = op.color;
      ctx.fillRect(barX, barY, genW, 5);

      // Demand target tick marker
      const demX = barX + Math.min(barW, (metrics.demandMw / maxRef) * barW);
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(demX - 1, barY - 2, 2, 9);

      ctx.restore();
    }
  }

  private drawWeatherCells(
    ctx: CanvasRenderingContext2D,
    frame: TickFrame,
    animTimeMs: number
  ): void {
    const t = animTimeMs * 0.001;
    for (const wx of frame.weather) {
      const center = this.toScreen(wx.x, wx.y);
      const rad = wx.radius * Math.min(this.width, this.height) * this.zoom * 0.92;
      const isHeat = wx.kind === 'heatwave';
      const isIce = wx.kind === 'ice';

      const rgb = isHeat ? '249, 115, 22' : isIce ? '245, 158, 11' : '56, 189, 248';
      const coreRgb = isHeat ? '239, 68, 68' : isIce ? '217, 119, 6' : '99, 102, 241';

      ctx.save();
      const grad = ctx.createRadialGradient(center.x, center.y, rad * 0.08, center.x, center.y, rad);
      grad.addColorStop(0, `rgba(${coreRgb}, ${0.22 * wx.intensity})`);
      grad.addColorStop(0.55, `rgba(${rgb}, ${0.13 * wx.intensity})`);
      grad.addColorStop(1, `rgba(${rgb}, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(center.x, center.y, rad, 0, Math.PI * 2);
      ctx.fill();

      // Animated contour rings
      ctx.strokeStyle = `rgba(${rgb}, ${0.32 * wx.intensity})`;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([8, 6]);
      ctx.lineDashOffset = -t * 18;
      ctx.beginPath();
      ctx.arc(center.x, center.y, rad * 0.74, 0, Math.PI * 2);
      ctx.stroke();

      // Subtle animated rain/wind streaks for storms
      if (!isHeat) {
        ctx.setLineDash([]);
        ctx.strokeStyle = `rgba(186, 230, 253, ${0.24 * wx.intensity})`;
        ctx.lineWidth = 1;
        for (let i = 0; i < 10; i++) {
          const ang = (i / 10) * Math.PI * 2 + t * 0.35;
          const rOff = rad * (0.25 + ((i * 0.17 + t * 0.12) % 0.52));
          const sx = center.x + Math.cos(ang) * rOff;
          const sy = center.y + Math.sin(ang) * rOff;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx - 9, sy + 11);
          ctx.stroke();
        }
      }

      ctx.restore();
    }
  }

  private drawWeatherLabels(ctx: CanvasRenderingContext2D, frame: TickFrame): void {
    const nodePositions = Array.from(this.nodeScreenPos.values());
    for (const wx of frame.weather) {
      const center = this.toScreen(wx.x, wx.y);
      const rad = wx.radius * Math.min(this.width, this.height) * this.zoom * 0.92;
      const isHeat = wx.kind === 'heatwave';
      const isIce = wx.kind === 'ice';
      const rgb = isHeat ? '249, 115, 22' : isIce ? '245, 158, 11' : '56, 189, 248';

      ctx.save();
      ctx.font = '700 9.5px "JetBrains Mono", monospace';
      const tw = ctx.measureText(wx.label).width + 14;
      const th = 18;

      // Pick candidate banner position around the storm rim with maximum clearance from nodes
      const candidates: Array<[number, number]> = [
        [center.x - tw / 2, center.y - rad * 0.92],
        [center.x + rad * 0.52, center.y - rad * 0.56],
        [center.x - rad * 0.52 - tw, center.y - rad * 0.56],
        [center.x + rad * 0.45, center.y + rad * 0.52],
        [center.x - tw / 2, center.y + rad * 0.84]
      ];

      let bestX = Math.max(12, Math.min(this.width - tw - 12, candidates[0][0]));
      let bestY = Math.max(54, Math.min(this.height - 96, candidates[0][1]));
      let bestMinDist = -1;

      for (const [cx0, cy0] of candidates) {
        const px = Math.max(12, Math.min(this.width - tw - 12, cx0));
        const py = Math.max(54, Math.min(this.height - 96, cy0));
        const bx = px + tw / 2;
        const by = py + th / 2;
        let minDist = Infinity;
        for (const np of nodePositions) {
          // Account for node caption below node (+24px)
          const d = Math.min(
            Math.hypot(bx - np.x, by - np.y),
            Math.hypot(bx - np.x, by - (np.y + 22))
          );
          if (d < minDist) minDist = d;
        }
        if (minDist > bestMinDist) {
          bestMinDist = minDist;
          bestX = px;
          bestY = py;
        }
      }

      ctx.fillStyle = isHeat ? 'rgba(124, 45, 18, 0.92)' : 'rgba(12, 22, 42, 0.92)';
      ctx.strokeStyle = `rgba(${rgb}, 0.72)`;
      ctx.lineWidth = 1;
      this.roundRect(ctx, bestX, bestY, tw, th, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isHeat ? '#fed7aa' : '#bae6fd';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(wx.label, bestX + tw / 2, bestY + th / 2);
      ctx.restore();
    }
  }

  private drawRoadLinks(
    ctx: CanvasRenderingContext2D,
    session: ReplaySession,
    frame: TickFrame
  ): void {
    const activeEdges = new Set<string>();
    for (const c of frame.crews) {
      if (c.state === 'en_route' || c.state === 'returning') {
        activeEdges.add(`${c.fromNodeId}|${c.toNodeId}`);
        activeEdges.add(`${c.toNodeId}|${c.fromNodeId}`);
      }
    }

    ctx.save();
    for (const road of session.roads) {
      const a = this.nodeScreenPos.get(road.from);
      const b = this.nodeScreenPos.get(road.to);
      if (!a || !b) continue;
      // Offset road slightly perpendicular to transmission line so both remain legible
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const ox = (-dy / len) * 6;
      const oy = (dx / len) * 6;

      const isActive = activeEdges.has(`${road.from}|${road.to}`);
      ctx.beginPath();
      ctx.moveTo(a.x + ox, a.y + oy);
      ctx.lineTo(b.x + ox, b.y + oy);
      ctx.strokeStyle = isActive ? 'rgba(103, 232, 249, 0.45)' : 'rgba(100, 116, 139, 0.22)';
      ctx.lineWidth = isActive ? 2 : 1.1;
      ctx.setLineDash([3, 4]);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawTransmissionLines(
    ctx: CanvasRenderingContext2D,
    session: ReplaySession,
    frame: TickFrame,
    overlays: OverlayOptions,
    selected: SelectedEntity,
    animTimeMs: number
  ): void {
    const pulse = 0.5 + 0.5 * Math.sin(animTimeMs * 0.0085);
    const tSec = animTimeMs * 0.001;

    for (const line of session.lines) {
      const a = this.nodeScreenPos.get(line.from);
      const b = this.nodeScreenPos.get(line.to);
      if (!a || !b) continue;

      const st = frame.lines[line.id];
      const flowMw = st?.flowMw ?? 0;
      const thermalPct = st?.thermalPct ?? 0;
      const tripped = st?.tripped ?? false;
      const isSelected = selected?.kind === 'line' && selected.id === line.id;
      const color = thermalColor(thermalPct, tripped);

      ctx.save();
      if (tripped) {
        // Tripped dashed crimson corridor + X badge
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.65)';
        ctx.lineWidth = isSelected ? 3.5 : 2.2;
        ctx.setLineDash([7, 6]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.setLineDash([]);

        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        ctx.fillStyle = 'rgba(127, 29, 29, 0.94)';
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 1.2;
        this.roundRect(ctx, mx - 24, my - 9, 48, 18, 4);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#fecaca';
        ctx.font = '700 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('✕ TRIP', mx, my + 0.5);
      } else {
        const isCritical = thermalPct >= 92;
        const baseWidth = line.isIntertie ? 3.0 : 2.1;

        // Outer SCADA thermal bloom
        ctx.strokeStyle = color;
        ctx.globalAlpha = isCritical ? 0.25 + pulse * 0.35 : 0.22;
        ctx.lineWidth = baseWidth + (isCritical ? 6.5 : 4.2) + (isSelected ? 2 : 0);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();

        // Crisp inner core
        ctx.globalAlpha = isSelected ? 1 : 0.92;
        ctx.strokeStyle = isSelected ? '#f8fafc' : color;
        ctx.lineWidth = isSelected ? baseWidth + 1.1 : baseWidth;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();

        // Animated directional power-flow particles
        const absFlow = Math.abs(flowMw);
        if (absFlow > 1.5) {
          const sx = flowMw >= 0 ? a.x : b.x;
          const sy = flowMw >= 0 ? a.y : b.y;
          const ex = flowMw >= 0 ? b.x : a.x;
          const ey = flowMw >= 0 ? b.y : a.y;
          const dist = Math.hypot(ex - sx, ey - sy);
          const count = Math.max(2, Math.min(6, Math.floor(dist / 42)));
          const speed = 0.25 + Math.min(1.4, (thermalPct / 100) * 1.1);

          ctx.fillStyle = '#f8fafc';
          ctx.globalAlpha = 0.85;
          for (let i = 0; i < count; i++) {
            const prog = (i / count + tSec * speed) % 1;
            const px = sx + (ex - sx) * prog;
            const py = sy + (ey - sy) * prog;
            ctx.beginPath();
            ctx.arc(px, py, isCritical ? 2.4 : 1.9, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Flow & Thermal % label pill on interties or heavily loaded lines
        const lblPos = overlays.showLabels ? this.pickLineLabelPos(a, b) : null;
        // Short feeders squeezed between node captions would collide; suppress their label unless selected (tooltip still shows values)
        if (lblPos && (isSelected || (lblPos.clearance >= 4 && (line.isIntertie || thermalPct >= 75)))) {
          const lp = lblPos;
          const mx = lp.x;
          const my = lp.y;
          const txt = `${Math.round(absFlow)}MW · ${Math.round(thermalPct)}%`;
          ctx.globalAlpha = 1;
          ctx.font = '600 9px "JetBrains Mono", monospace';
          const tw = ctx.measureText(txt).width + 10;
          ctx.fillStyle = 'rgba(7, 11, 20, 0.88)';
          ctx.strokeStyle = isCritical ? '#ef4444' : `${color}77`;
          ctx.lineWidth = 1;
          this.roundRect(ctx, mx - tw / 2, my - 8, tw, 16, 3);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = isCritical ? '#fca5a5' : '#e2e8f0';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(txt, mx, my + 0.5);
        }
      }
      ctx.restore();
    }
  }

  /** Choose a point along a line (near its midpoint) that stays clear of node bodies and their captions. */
  private pickLineLabelPos(a: { x: number; y: number }, b: { x: number; y: number }): { x: number; y: number; clearance: number } {
    const ts = [0.5, 0.42, 0.58, 0.34, 0.66, 0.28, 0.72];
    let best = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, clearance: -Infinity };
    let bestScore = -Infinity;
    for (const t of ts) {
      const px = a.x + (b.x - a.x) * t;
      const py = a.y + (b.y - a.y) * t;
      let clearance = Infinity;
      for (const np of this.nodeScreenPos.values()) {
        const dBody = Math.hypot(px - np.x, py - np.y) - 22;
        // caption block: ~100px wide, spanning 16..32px below node centre
        const dx = Math.max(0, Math.abs(px - np.x) - 58 - 30);
        const dy = Math.max(0, Math.max(np.y + 14 - py, py - (np.y + 34)) - 8);
        const dCaption = Math.hypot(dx, dy);
        clearance = Math.min(clearance, dBody, dCaption);
      }
      const score = Math.min(clearance, 14) - Math.abs(t - 0.5) * 6;
      if (score > bestScore) {
        bestScore = score;
        best = { x: px, y: py, clearance };
      }
    }
    return best;
  }

  private drawNodes(
    ctx: CanvasRenderingContext2D,
    session: ReplaySession,
    frame: TickFrame,
    opMap: Map<string, OperatorMeta>,
    overlays: OverlayOptions,
    selected: SelectedEntity,
    animTimeMs: number
  ): void {
    const pulse = 0.5 + 0.5 * Math.sin(animTimeMs * 0.009);

    for (const node of session.nodes) {
      const pos = this.nodeScreenPos.get(node.id);
      if (!pos) continue;
      const st = frame.nodes[node.id];
      const op = opMap.get(node.operatorId);
      const opColor = op?.color ?? '#38bdf8';
      const isSelected = selected?.kind === 'node' && selected.id === node.id;
      const radius = node.kind === 'hub' ? 16 : node.isCritical ? 15.5 : 14;

      ctx.save();

      // Pulsing crimson fault halo
      if (st?.faulted) {
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, radius + 7 + pulse * 6, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(239, 68, 68, ${0.45 + pulse * 0.45})`;
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }

      // Selection ring
      if (isSelected) {
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, radius + 6, 0, Math.PI * 2);
        ctx.strokeStyle = '#f8fafc';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Node geometric body
      ctx.beginPath();
      if (node.kind === 'hub') {
        for (let i = 0; i < 6; i++) {
          const ang = (Math.PI / 3) * i - Math.PI / 6;
          const vx = pos.x + Math.cos(ang) * radius;
          const vy = pos.y + Math.sin(ang) * radius;
          if (i === 0) ctx.moveTo(vx, vy);
          else ctx.lineTo(vx, vy);
        }
        ctx.closePath();
      } else {
        ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
      }

      ctx.fillStyle = st?.faulted
        ? '#2b0d13'
        : !st?.online
          ? '#111827'
          : '#0b1322';
      ctx.fill();
      ctx.strokeStyle = st?.faulted ? '#ef4444' : node.isCritical ? '#fb7185' : opColor;
      ctx.lineWidth = isSelected ? 2.6 : 2;
      ctx.stroke();

      // Load / Battery radial progress arc
      const loadRatio =
        st && node.capacityMw > 0 ? Math.min(1, st.generationMw / node.capacityMw) : 0;
      if (loadRatio > 0.02) {
        ctx.beginPath();
        ctx.arc(
          pos.x,
          pos.y,
          radius + 3,
          -Math.PI / 2,
          -Math.PI / 2 + Math.PI * 2 * loadRatio
        );
        ctx.strokeStyle = st?.faulted ? '#ef4444' : opColor;
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }

      // Repair progress cyan ring
      if (st?.repairProgressPct !== undefined && st.repairProgressPct > 0) {
        ctx.beginPath();
        ctx.arc(
          pos.x,
          pos.y,
          radius + 6.5,
          -Math.PI / 2,
          -Math.PI / 2 + Math.PI * 2 * (st.repairProgressPct / 100)
        );
        ctx.strokeStyle = '#67e8f9';
        ctx.lineWidth = 2.4;
        ctx.stroke();
      }

      // Inner glyph: Hospital cross OR Plant tag
      if (node.isCritical) {
        ctx.fillStyle = st?.shedMw && st.shedMw > 0.5 ? '#ef4444' : '#fda4af';
        ctx.fillRect(pos.x - 2, pos.y - 6, 4, 12);
        ctx.fillRect(pos.x - 6, pos.y - 2, 12, 4);
      } else {
        ctx.fillStyle = st?.faulted ? '#fca5a5' : '#e2e8f0';
        ctx.font = '700 8.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(plantShortTag(node.plantType), pos.x, pos.y + 0.5);
      }

      // Node caption + live Gen/Demand below node
      if (overlays.showLabels) {
        ctx.font = '600 9.5px "Inter", sans-serif';
        ctx.fillStyle = '#e2e8f0';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(node.name, pos.x, pos.y + radius + 5);

        if (st) {
          const statsTxt =
            st.batterySocPct !== undefined
              ? `G:${Math.round(st.generationMw)} L:${Math.round(st.demandMw)} · ${Math.round(st.batterySocPct)}%`
              : `G:${Math.round(st.generationMw)} L:${Math.round(st.demandMw)}`;
          ctx.font = '500 8.5px "JetBrains Mono", monospace';
          ctx.fillStyle = '#94a3b8';
          ctx.fillText(statsTxt, pos.x, pos.y + radius + 17);
        }
      }

      // Shed or Fault floating pill above node
      if (st?.faulted) {
        const lbl =
          st.repairProgressPct !== undefined ? `REPAIR ${st.repairProgressPct}%` : 'FAULT';
        ctx.font = '700 8.5px "JetBrains Mono", monospace';
        const tw = ctx.measureText(lbl).width + 8;
        ctx.fillStyle = st.repairProgressPct !== undefined ? 'rgba(8, 51, 68, 0.92)' : 'rgba(127, 29, 29, 0.92)';
        ctx.strokeStyle = st.repairProgressPct !== undefined ? '#38bdf8' : '#ef4444';
        ctx.lineWidth = 1;
        this.roundRect(ctx, pos.x - tw / 2, pos.y - radius - 20, tw, 15, 3);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = st.repairProgressPct !== undefined ? '#bae6fd' : '#fecaca';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl, pos.x, pos.y - radius - 12.5);
      } else if (st && st.shedMw > 1) {
        const lbl = `-${Math.round(st.shedMw)}MW SHED`;
        ctx.font = '700 8.5px "JetBrains Mono", monospace';
        const tw = ctx.measureText(lbl).width + 8;
        ctx.fillStyle = 'rgba(120, 53, 15, 0.92)';
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 1;
        this.roundRect(ctx, pos.x - tw / 2, pos.y - radius - 20, tw, 15, 3);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#fde68a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl, pos.x, pos.y - radius - 12.5);
      }

      ctx.restore();
    }
  }

  private drawCrews(
    ctx: CanvasRenderingContext2D,
    frame: TickFrame,
    opMap: Map<string, OperatorMeta>,
    nodeMap: Map<string, NodeMeta>,
    selected: SelectedEntity,
    animTimeMs: number
  ): void {
    this.crewScreenPos.clear();
    const pulse = 0.5 + 0.5 * Math.sin(animTimeMs * 0.01);

    for (const crew of frame.crews) {
      const pos = this.getCrewScreenPos(crew, nodeMap);
      // Slight offset when idle or repairing at a substation so crew marker never occludes FAULT pills
      const cx =
        crew.state === 'idle'
          ? pos.x + 19
          : crew.state === 'repairing'
            ? pos.x + 24
            : pos.x;
      const cy =
        crew.state === 'idle'
          ? pos.y - 12
          : crew.state === 'repairing'
            ? pos.y + 8
            : pos.y;
      this.crewScreenPos.set(crew.id, { x: cx, y: cy });

      const op = opMap.get(crew.operatorId);
      const color = op?.color ?? '#67e8f9';
      const isActive = crew.state !== 'idle';
      const isSelected = selected?.kind === 'crew' && selected.id === crew.id;

      ctx.save();

      // Active beacon pulse ring
      if (isActive) {
        ctx.beginPath();
        ctx.arc(cx, cy, 10 + pulse * 5, 0, Math.PI * 2);
        ctx.strokeStyle = crew.isMutualAid
          ? `rgba(16, 185, 129, ${0.4 + pulse * 0.5})`
          : `rgba(103, 232, 249, ${0.35 + pulse * 0.5})`;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }

      // Diamond repair-unit marker
      const r = isActive ? 7.5 : 5.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r, cy);
      ctx.lineTo(cx, cy + r);
      ctx.lineTo(cx - r, cy);
      ctx.closePath();

      ctx.fillStyle = isActive ? '#0c4a6e' : '#0f172a';
      ctx.fill();
      ctx.strokeStyle = isSelected
        ? '#f8fafc'
        : crew.isMutualAid
          ? '#34d399'
          : isActive
            ? '#67e8f9'
            : color;
      ctx.lineWidth = isSelected ? 2.4 : 1.7;
      ctx.stroke();

      // Inner owner dot
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(cx, cy, 2.6, 0, Math.PI * 2);
      ctx.fill();

      // Active crew callout tag
      if (isActive || isSelected) {
        const tag = crew.isMutualAid
          ? `${crew.name} [AID${crew.etaTicks > 0 ? ` · ${crew.etaTicks}t` : ''}]`
          : `${crew.name}${crew.etaTicks > 0 ? ` · ${crew.etaTicks}t` : ''}`;
        ctx.font = '700 8.5px "JetBrains Mono", monospace';
        const tw = ctx.measureText(tag).width + 8;
        ctx.fillStyle = crew.isMutualAid ? 'rgba(6, 78, 59, 0.92)' : 'rgba(8, 47, 73, 0.92)';
        ctx.strokeStyle = crew.isMutualAid ? '#34d399' : '#38bdf8';
        ctx.lineWidth = 1;
        this.roundRect(ctx, cx - tw / 2, cy - 22, tw, 14, 3);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#e0f2fe';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, cx, cy - 15);
      }

      ctx.restore();
    }
  }

  public hitTest(
    screenX: number,
    screenY: number,
    session: ReplaySession,
    frame: TickFrame
  ): HoverResult | null {
    // 1. Crews first (smallest targets)
    for (const crew of frame.crews) {
      const p = this.crewScreenPos.get(crew.id);
      if (p && Math.hypot(screenX - p.x, screenY - p.y) <= 13) {
        return {
          entity: { kind: 'crew', id: crew.id },
          screenX,
          screenY,
          html: `<div class="mono"><strong>${crew.name}</strong> · ${crew.state.toUpperCase()}${crew.isMutualAid ? ' · <span style="color:#34d399">MUTUAL AID</span>' : ''}</div>`
        };
      }
    }

    // 2. Nodes
    for (const node of session.nodes) {
      const p = this.nodeScreenPos.get(node.id);
      if (p && Math.hypot(screenX - p.x, screenY - p.y) <= 20) {
        const st = frame.nodes[node.id];
        return {
          entity: { kind: 'node', id: node.id },
          screenX,
          screenY,
          html: `<div class="mono"><strong>${node.name}</strong> (${node.id})<br/>Gen ${st?.generationMw ?? 0} MW · Load ${st?.demandMw ?? 0} MW${st?.faulted ? ' · <span style="color:#f87171">FAULTED</span>' : ''}</div>`
        };
      }
    }

    // 3. Lines
    let bestLine: LineMeta | null = null;
    let bestDist = 11;
    for (const line of session.lines) {
      const a = this.nodeScreenPos.get(line.from);
      const b = this.nodeScreenPos.get(line.to);
      if (!a || !b) continue;
      const d = distToSegment(screenX, screenY, a.x, a.y, b.x, b.y);
      if (d < bestDist) {
        bestDist = d;
        bestLine = line;
      }
    }
    if (bestLine) {
      const st = frame.lines[bestLine.id];
      return {
        entity: { kind: 'line', id: bestLine.id },
        screenX,
        screenY,
        html: `<div class="mono"><strong>${bestLine.id}</strong> (${bestLine.from} ↔ ${bestLine.to})<br/>${st?.tripped ? '<span style="color:#f87171">TRIPPED</span>' : `Flow ${Math.abs(st?.flowMw ?? 0)} / ${bestLine.capacityMw} MW (${st?.thermalPct ?? 0}%)`}</div>`
      };
    }

    return null;
  }

  private roundRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
  ): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }
}
