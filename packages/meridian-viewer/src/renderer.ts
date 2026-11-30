import { Camera } from './camera';
import { BASIN_PALETTE, FIRM_PALETTES, GOOD_COLORS, SEASON_THEMES } from './palette';
import {
  FIRM_IDS,
  GOOD_IDS,
  type CorridorDef,
  type DailyContractSnapshot,
  type DailyCorridorSnapshot,
  type DailyFirmSnapshot,
  type DailyHubSnapshot,
  type DayRecord,
  type FirmId,
  type GoodId,
  type InitialHubDef,
  type LoadedTrace,
  type MapCalloutItem,
  type SeasonId,
  type SelectedEntity,
} from './types';

export interface RenderOptions {
  dayIndex: number;
  subDayAlpha: number;
  timeSec: number;
  selected: SelectedEntity | null;
  hovered: SelectedEntity | null;
  showCallouts: boolean;
  drawerOpen: boolean;
}

export interface RenderedCalloutRect {
  callout: MapCalloutItem;
  x: number;
  y: number;
  w: number;
  h: number;
}

const CEO_ROLE_BADGES: Record<FirmId, { code: string; role: string }> = {
  NORTHWIND: { code: 'NW', role: 'Extract' },
  IRONWORKS: { code: 'IW', role: 'Fab' },
  TIDEWAY: { code: 'TW', role: 'Freight' },
  HARBORCREST: { code: 'HC', role: 'Retail' },
};

const CENTRAL_COLOR = '#5C4B99';

interface RibbonGeometry {
  contract: DailyContractSnapshot;
  x1: number;
  y1: number;
  cx: number;
  cy: number;
  x2: number;
  y2: number;
  state: 'gold' | 'amber' | 'crimson';
  breachAge: number | null; // 0 = breached today, 1..2 = recent breach
}

const TERRAIN_PAD_X = 280;
const TERRAIN_PAD_Y = 200;

export class MeridianRenderer {
  private trace: LoadedTrace | null = null;
  private terrainCanvas: HTMLCanvasElement;
  private terrainCtx: CanvasRenderingContext2D;
  private terrainW = 1000 + TERRAIN_PAD_X * 2;
  private terrainH = 650 + TERRAIN_PAD_Y * 2;
  private lastRibbons: RibbonGeometry[] = [];
  private lastCalloutRects: RenderedCalloutRect[] = [];
  private pathCache = new Map<string, Array<{ cor: CorridorDef; forward: boolean }>>();

  constructor() {
    this.terrainCanvas = document.createElement('canvas');
    this.terrainCtx = this.terrainCanvas.getContext('2d')!;
  }

  setTrace(trace: LoadedTrace): void {
    this.trace = trace;
    this.lastRibbons = [];
    this.lastCalloutRects = [];
    this.pathCache.clear();
    this.bakeStaticBasin(trace);
  }

  hitTestCallout(screenX: number, screenY: number): MapCalloutItem | null {
    for (let i = this.lastCalloutRects.length - 1; i >= 0; i--) {
      const r = this.lastCalloutRects[i];
      if (screenX >= r.x && screenX <= r.x + r.w && screenY >= r.y && screenY <= r.y + r.h) {
        return r.callout;
      }
    }
    return null;
  }

  getRenderedCallouts(): RenderedCalloutRect[] {
    return this.lastCalloutRects;
  }

  private getCorridorPath(
    trace: LoadedTrace,
    fromId: string,
    toId: string,
  ): Array<{ cor: CorridorDef; forward: boolean }> {
    const key = `${fromId}->${toId}`;
    const cached = this.pathCache.get(key);
    if (cached) return cached;

    const adj = new Map<string, Array<{ next: string; cor: CorridorDef; forward: boolean }>>();
    for (const c of trace.header.corridors) {
      if (!adj.has(c.fromHubId)) adj.set(c.fromHubId, []);
      if (!adj.has(c.toHubId)) adj.set(c.toHubId, []);
      adj.get(c.fromHubId)!.push({ next: c.toHubId, cor: c, forward: true });
      adj.get(c.toHubId)!.push({ next: c.fromHubId, cor: c, forward: false });
    }

    // BFS shortest hop path across the 14-node basin graph
    const queue: string[] = [fromId];
    const visited = new Set<string>([fromId]);
    const prev = new Map<string, { from: string; cor: CorridorDef; forward: boolean }>();

    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (curr === toId) break;
      for (const edge of adj.get(curr) ?? []) {
        if (!visited.has(edge.next)) {
          visited.add(edge.next);
          prev.set(edge.next, { from: curr, cor: edge.cor, forward: edge.forward });
          queue.push(edge.next);
        }
      }
    }

    const hops: Array<{ cor: CorridorDef; forward: boolean }> = [];
    if (prev.has(toId)) {
      let cur = toId;
      while (cur !== fromId) {
        const step = prev.get(cur)!;
        hops.push({ cor: step.cor, forward: step.forward });
        cur = step.from;
      }
      hops.reverse();
    }
    this.pathCache.set(key, hops);
    return hops;
  }

  hitTest(wx: number, wy: number, dayIndex: number): SelectedEntity | null {
    if (!this.trace) return null;
    const day = this.trace.days[dayIndex];
    if (!day) return null;

    // 1. Check 12 Hubs first (priority hit radius 30 world units)
    let bestHub: { id: string; dist: number } | null = null;
    for (const def of this.trace.header.initialHubs) {
      const d = Math.hypot(wx - def.x, wy - def.y);
      if (d <= 31 && (!bestHub || d < bestHub.dist)) {
        bestHub = { id: def.id, dist: d };
      }
    }
    if (bestHub) return { kind: 'hub', id: bestHub.id };

    // 2. Check 2 Spot Terminals
    for (const s of this.trace.header.topology.spotTerminals) {
      if (Math.hypot(wx - s.x, wy - s.y) <= 24) {
        return { kind: 'spot', id: s.id };
      }
    }

    // 3. Check Overhead Contract Ribbons (sampled distance along quadratic Bezier)
    let bestRibbon: { id: string; dist: number } | null = null;
    for (const r of this.lastRibbons) {
      const dist = distToQuadBezier(wx, wy, r.x1, r.y1, r.cx, r.cy, r.x2, r.y2);
      if (dist <= 11 && (!bestRibbon || dist < bestRibbon.dist)) {
        bestRibbon = { id: r.contract.id, dist };
      }
    }
    if (bestRibbon) return { kind: 'contract', id: bestRibbon.id };

    return null;
  }

  private bakeStaticBasin(trace: LoadedTrace): void {
    const { width: W, height: H, riverPoints, seed } = trace.header.topology;
    this.terrainW = W + TERRAIN_PAD_X * 2;
    this.terrainH = H + TERRAIN_PAD_Y * 2;
    const dpr = 2;
    this.terrainCanvas.width = this.terrainW * dpr;
    this.terrainCanvas.height = this.terrainH * dpr;

    const ctx = this.terrainCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.translate(TERRAIN_PAD_X, TERRAIN_PAD_Y);

    // 1. Warm sunlit coastal parchment base extending across entire overscan
    const bgGrad = ctx.createLinearGradient(0, -TERRAIN_PAD_Y, 0, H + TERRAIN_PAD_Y);
    bgGrad.addColorStop(0, '#D9CEB7');
    bgGrad.addColorStop(0.24, '#E5DBC7');
    bgGrad.addColorStop(0.58, '#ECE4D1');
    bgGrad.addColorStop(0.78, '#EFE6CE');
    bgGrad.addColorStop(1, '#58A2B2');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(-TERRAIN_PAD_X, -TERRAIN_PAD_Y, this.terrainW, this.terrainH);

    // 2. Alpine Northern Highland stepped plateaus (Dorfromantik soft organic terraces)
    this.drawHighlandTerraces(ctx, W, seed);

    // 3. Fertile Mid-River Valley terraces flanking the central river spline
    this.drawRiverValleyTerraces(ctx, riverPoints);

    // 4. Subtle cartographic topographic contour lines
    this.drawTopographicContours(ctx, W, H, seed);

    // 5. Southern Turquoise Port Bay & organic sandy coastline
    this.drawCoastalBay(ctx, W, H, riverPoints, seed);

    // 6. Braided River channel from alpine north to coastal estuary
    this.drawBraidedRiver(ctx, riverPoints);

    // 7. Tiny sculpted Dorfromantik pine groves & coastal meadow tufts (carefully avoiding hubs & corridors)
    this.drawScenicTreesAndDetails(ctx, trace);

    // 8. Subtle vintage cartographic compass watermark in southwest bay
    this.drawCompassWatermark(ctx, 56, H - 36);
  }

  private drawHighlandTerraces(ctx: CanvasRenderingContext2D, W: number, seed: number): void {
    const layers = [
      { baseY: 222, amp: 24, freq: 0.0052, fill: '#E3DAC4', stroke: 'rgba(120,104,80,0.14)' },
      { baseY: 162, amp: 26, freq: 0.0061, fill: '#DCD0B7', stroke: 'rgba(110,95,72,0.16)' },
      { baseY: 105, amp: 22, freq: 0.0073, fill: '#D3C5A9', stroke: 'rgba(100,85,64,0.18)' },
      { baseY: 46, amp: 18, freq: 0.0082, fill: '#C8B899', stroke: 'rgba(92,78,58,0.20)' },
    ];

    for (let li = 0; li < layers.length; li++) {
      const l = layers[li];
      ctx.beginPath();
      ctx.moveTo(-TERRAIN_PAD_X, -TERRAIN_PAD_Y);
      ctx.lineTo(W + TERRAIN_PAD_X, -TERRAIN_PAD_Y);
      for (let x = W + TERRAIN_PAD_X; x >= -TERRAIN_PAD_X; x -= 20) {
        const n =
          Math.sin(x * l.freq + seed * 0.7 + li * 1.9) * l.amp +
          Math.cos(x * l.freq * 2.1 - seed * 0.4 + li) * (l.amp * 0.35);
        // Carve slight valley dip near central river (x ~ 500)
        const riverDip = Math.exp(-Math.pow((x - 500) / 115, 2)) * 28;
        ctx.lineTo(x, l.baseY + n - riverDip * 0.45);
      }
      ctx.closePath();
      ctx.fillStyle = l.fill;
      ctx.fill();
      ctx.strokeStyle = l.stroke;
      ctx.lineWidth = 1.15;
      ctx.stroke();
    }
  }

  private drawRiverValleyTerraces(
    ctx: CanvasRenderingContext2D,
    riverPoints: Array<{ x: number; y: number }>,
  ): void {
    const sampled = sampleSmoothSpline(riverPoints, 44);
    const drawBand = (halfWidth: number, fill: string, alpha: number) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      for (let i = 0; i < sampled.length; i++) {
        const t = i / (sampled.length - 1);
        const w = halfWidth * (0.68 + t * 0.85);
        const p = sampled[i];
        if (i === 0) ctx.moveTo(p.x - w, p.y - 40);
        else ctx.lineTo(p.x - w, p.y);
      }
      for (let i = sampled.length - 1; i >= 0; i--) {
        const t = i / (sampled.length - 1);
        const w = halfWidth * (0.68 + t * 0.85);
        const p = sampled[i];
        ctx.lineTo(p.x + w, p.y);
      }
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.restore();
    };

    drawBand(132, BASIN_PALETTE.valleyLush, 0.48);
    drawBand(84, BASIN_PALETTE.valleyTerrace, 0.45);
  }

  private drawTopographicContours(
    ctx: CanvasRenderingContext2D,
    W: number,
    H: number,
    seed: number,
  ): void {
    ctx.save();
    ctx.lineWidth = 0.85;
    for (let row = 0; row < 12; row++) {
      const yBase = 24 + row * 44;
      if (yBase > H - 115) break;
      ctx.strokeStyle = row % 3 === 0 ? BASIN_PALETTE.contourBold : BASIN_PALETTE.contourInk;
      ctx.beginPath();
      for (let x = -TERRAIN_PAD_X; x <= W + TERRAIN_PAD_X; x += 24) {
        const wave =
          Math.sin(x * 0.006 + row * 0.9 + seed * 0.3) * 11 +
          Math.cos(x * 0.014 - row * 0.6) * 4.5;
        const y = yBase + wave;
        if (x === -TERRAIN_PAD_X) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  private coastYAt(x: number, H: number, riverMouthX: number, seed: number): number {
    // Organic coastline curving gently around the southern retail ports (y ~ 555-566)
    const base = H - 96;
    const bayIndent = Math.exp(-Math.pow((x - riverMouthX) / 145, 2)) * 34;
    const westCove = Math.exp(-Math.pow((x - 190) / 120, 2)) * 12;
    const eastCove = Math.exp(-Math.pow((x - 810) / 125, 2)) * 14;
    const organic =
      Math.sin(x * 0.0085 + seed * 0.5) * 11 + Math.cos(x * 0.019 - seed * 0.2) * 5;
    return base - bayIndent - westCove - eastCove + organic;
  }

  private drawCoastalBay(
    ctx: CanvasRenderingContext2D,
    W: number,
    H: number,
    riverPoints: Array<{ x: number; y: number }>,
    seed: number,
  ): void {
    const mouthX = riverPoints[riverPoints.length - 1]?.x ?? 505;
    const drawCoastPolygon = (offsetY: number, fill: string, stroke?: string) => {
      ctx.beginPath();
      for (let x = -TERRAIN_PAD_X; x <= W + TERRAIN_PAD_X; x += 14) {
        const y = this.coastYAt(x, H, mouthX, seed) + offsetY;
        if (x === -TERRAIN_PAD_X) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.lineTo(W + TERRAIN_PAD_X, H + TERRAIN_PAD_Y);
      ctx.lineTo(-TERRAIN_PAD_X, H + TERRAIN_PAD_Y);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    };

    // Sandy coastal rim -> turquoise shallows -> mid bay -> deep bay
    drawCoastPolygon(-6, BASIN_PALETTE.coastalSand);
    drawCoastPolygon(4, BASIN_PALETTE.bayShallows, 'rgba(255, 250, 238, 0.75)');
    drawCoastPolygon(32, BASIN_PALETTE.bayMid);
    drawCoastPolygon(74, BASIN_PALETTE.bayDeep);
  }

  private drawBraidedRiver(
    ctx: CanvasRenderingContext2D,
    riverPoints: Array<{ x: number; y: number }>,
  ): void {
    const extPts = [
      { x: (riverPoints[0]?.x ?? 490) - 8, y: -TERRAIN_PAD_Y },
      ...riverPoints,
      { x: riverPoints[riverPoints.length - 1]?.x ?? 505, y: 650 + 35 },
    ];
    const sampled = sampleSmoothSpline(extPts, 64);

    const drawRibbon = (
      pts: Array<{ x: number; y: number }>,
      baseWidth: number,
      endWidth: number,
      fill: string,
    ) => {
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const t = i / (pts.length - 1);
        const w = (baseWidth + (endWidth - baseWidth) * t * t) * 0.5;
        const p = pts[i];
        if (i === 0) ctx.moveTo(p.x - w, p.y);
        else ctx.lineTo(p.x - w, p.y);
      }
      for (let i = pts.length - 1; i >= 0; i--) {
        const t = i / (pts.length - 1);
        const w = (baseWidth + (endWidth - baseWidth) * t * t) * 0.5;
        const p = pts[i];
        ctx.lineTo(p.x + w, p.y);
      }
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    };

    // Soft river shoal outer bank + main turquoise river + deep center channel
    drawRibbon(sampled, 20, 82, 'rgba(242, 233, 211, 0.85)');
    drawRibbon(sampled, 15, 68, BASIN_PALETTE.riverOuter);
    drawRibbon(sampled, 11, 52, BASIN_PALETTE.riverMain);
    drawRibbon(sampled, 6, 30, BASIN_PALETTE.riverDeep);

    // Braided river sandbar island in lower-mid estuary for authentic braided character
    const midIdx = Math.floor(sampled.length * 0.67);
    const braidPt = sampled[midIdx];
    if (braidPt) {
      ctx.save();
      ctx.translate(braidPt.x + 2, braidPt.y);
      ctx.rotate(0.08);
      ctx.beginPath();
      ctx.ellipse(0, 0, 5.5, 22, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#E6D9BC';
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(0, 0, 3.2, 14, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#C6D1A1';
      ctx.fill();
      ctx.restore();
    }
  }

  private drawScenicTreesAndDetails(ctx: CanvasRenderingContext2D, trace: LoadedTrace): void {
    const { width: W, height: H, riverPoints, seed } = trace.header.topology;
    const mouthX = riverPoints[riverPoints.length - 1]?.x ?? 505;
    const riverSampled = sampleSmoothSpline(riverPoints, 28);

    const occupied: Array<{ x: number; y: number; r: number }> = [];
    for (const h of trace.header.initialHubs) occupied.push({ x: h.x, y: h.y, r: 54 });
    for (const s of trace.header.topology.spotTerminals) occupied.push({ x: s.x, y: s.y, r: 44 });

    // Deterministic seeded tree clusters in highlands & midlands
    let rng = (seed * 2654435761) >>> 0;
    const nextRand = () => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return rng / 4294967296;
    };

    for (let i = 0; i < 155; i++) {
      const tx = -120 + nextRand() * (W + 240);
      const ty = -40 + nextRand() * (H - 80);
      const coastY = this.coastYAt(tx, H, mouthX, seed);
      if (ty > coastY - 22) continue;

      // Stay clear of hubs & spots
      let blocked = false;
      for (const o of occupied) {
        if (Math.hypot(tx - o.x, ty - o.y) < o.r) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      // Stay clear of river channel
      for (const rp of riverSampled) {
        if (Math.hypot(tx - rp.x, ty - rp.y) < 36) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      // Stay clear of corridors
      for (const cor of trace.header.corridors) {
        const p1 = trace.nodePosById.get(cor.fromHubId);
        const p2 = trace.nodePosById.get(cor.toHubId);
        if (p1 && p2 && distToQuadBezier(tx, ty, p1.x, p1.y, cor.controlX, cor.controlY, p2.x, p2.y) < 20) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      // Draw tiny Dorfromantik pine or meadow tree cluster
      const isHighland = ty < 225;
      const size = 3.2 + nextRand() * 2.8;
      ctx.save();
      ctx.translate(tx, ty);
      // Soft ground shadow
      ctx.fillStyle = 'rgba(65, 62, 48, 0.14)';
      ctx.beginPath();
      ctx.ellipse(2, 2.2, size * 0.9, size * 0.45, 0, 0, Math.PI * 2);
      ctx.fill();

      if (isHighland) {
        // Crisp stylized conifer triangle
        ctx.fillStyle = nextRand() > 0.5 ? '#5E7C60' : '#4E6B53';
        ctx.beginPath();
        ctx.moveTo(0, -size * 1.9);
        ctx.lineTo(-size * 0.85, size * 0.5);
        ctx.lineTo(size * 0.85, size * 0.5);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 252, 240, 0.18)';
        ctx.beginPath();
        ctx.moveTo(0, -size * 1.9);
        ctx.lineTo(0, size * 0.5);
        ctx.lineTo(size * 0.85, size * 0.5);
        ctx.closePath();
        ctx.fill();
      } else {
        // Rounded sunlit deciduous canopy
        ctx.fillStyle = nextRand() > 0.45 ? '#7E9968' : '#94A974';
        ctx.beginPath();
        ctx.arc(0, -size * 0.5, size * 0.92, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 250, 224, 0.24)';
        ctx.beginPath();
        ctx.arc(-size * 0.25, -size * 0.78, size * 0.44, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  private drawCompassWatermark(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.globalAlpha = 0.26;
    ctx.strokeStyle = '#FFFDF6';
    ctx.fillStyle = '#FFFDF6';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(0, 0, 14, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, -18);
    ctx.lineTo(3.5, -3.5);
    ctx.lineTo(0, 18);
    ctx.lineTo(-3.5, -3.5);
    ctx.closePath();
    ctx.fill();
    ctx.font = '700 8px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText('N', 0, -21);
    ctx.restore();
  }

  render(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    viewW: number,
    viewH: number,
    opts: RenderOptions,
  ): void {
    if (!this.trace) return;
    const trace = this.trace;
    const day = trace.days[opts.dayIndex];
    if (!day) return;

    const firmById = new Map<FirmId, DailyFirmSnapshot>();
    for (const f of day.firms) firmById.set(f.id, f);
    const hubSnapById = new Map<string, DailyHubSnapshot>();
    for (const h of day.hubs) hubSnapById.set(h.id, h);
    const corSnapById = new Map<string, DailyCorridorSnapshot>();
    for (const c of day.corridors) corSnapById.set(c.id, c);

    // Fill outer backdrop with coastal parchment matching terrain edge
    ctx.fillStyle = BASIN_PALETTE.parchmentBg;
    ctx.fillRect(0, 0, viewW, viewH);

    ctx.save();
    ctx.translate(viewW * 0.5, viewH * 0.5);
    ctx.scale(camera.zoom, camera.zoom);
    ctx.translate(-camera.x, -camera.y);

    // Layer 1: Pre-baked sunlit coastal river basin
    ctx.drawImage(
      this.terrainCanvas,
      -TERRAIN_PAD_X,
      -TERRAIN_PAD_Y,
      this.terrainW,
      this.terrainH,
    );

    // Layer 2: Live animated water flow sheen & coastal wave crests
    this.drawAnimatedWaterSheen(ctx, trace, day.season, opts.timeSec);

    // Layer 3: Seasonal frost wash over northern highlands in Winter Freeze
    if (day.season === 'winter') {
      this.drawWinterNorthernFrost(ctx, trace);
    }

    // Layer 4: Curved navigable corridors (road / river / sea) + congestion & frost states
    this.drawCorridors(ctx, trace, corSnapById, opts.timeSec);

    // Layer 5: Gliding cargo vehicles (barges / trucks / vessels with visible cargo pips)
    this.drawShipments(ctx, trace, day, opts.subDayAlpha, opts.timeSec);

    // Layer 6: 2 Neutral Spot Terminals (`SPOT-N`, `SPOT-S`)
    this.drawSpotTerminals(ctx, trace, day, opts.selected, opts.hovered);

    // Resolve active map callouts for this day (max 2-3 crisp items)
    const activeCallouts = opts.showCallouts ? this.selectActiveCallouts(trace, day) : [];
    const activeSpeakingFirms = new Set<FirmId>(activeCallouts.map((c) => c.anchorFirm));

    // Layer 7: 12 Architectural Hub Silhouettes + Vault Runway Halos + Stacked Cargo + Smoke/Liquidation
    this.drawHubs(ctx, trace, day, firmById, hubSnapById, opts, activeSpeakingFirms);

    // Layer 8: Overhead Arched Contract Ribbons (Gold -> Amber -> Snapping Crimson Shockwave)
    this.lastRibbons = this.computeRibbons(trace, day, hubSnapById);
    this.drawContractRibbons(ctx, this.lastRibbons, opts);

    // Layer 8.2: Subtle animated dotted message-signal arcs between communicating CEO HQs
    if (opts.showCallouts && activeCallouts.length > 0) {
      this.drawMessageSignalArcs(ctx, trace, day, hubSnapById, activeCallouts, opts.timeSec);
    }

    // Layer 8.5: Crisp Hub, Spot & CEO HQ Badges on topmost world pass so ribbons never overlap text
    this.drawTopLabels(ctx, trace, day, firmById, hubSnapById);

    ctx.restore();

    // Layer 9: Subtle screen-space seasonal light wash (<=10% alpha so colors stay crisp & sunny)
    const theme = SEASON_THEMES[day.season];
    if (theme.washAlpha > 0) {
      ctx.save();
      ctx.fillStyle = theme.washColor;
      ctx.globalAlpha = theme.washAlpha;
      ctx.fillRect(0, 0, viewW, viewH);
      ctx.restore();
    }

    // Layer 10: Screen-space crisp anti-overlap Speech & Action Callout Bubbles
    if (opts.showCallouts && activeCallouts.length > 0) {
      this.drawScreenCalloutBubbles(ctx, camera, viewW, viewH, trace, day, hubSnapById, activeCallouts, opts);
    } else {
      this.lastCalloutRects = [];
    }
  }

  private drawAnimatedWaterSheen(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    season: SeasonId,
    timeSec: number,
  ): void {
    const riverPoints = trace.header.topology.riverPoints;
    const sampled = sampleSmoothSpline(riverPoints, 48);
    const speed = season === 'summer' ? 0.24 : season === 'winter' ? 0.08 : 0.16;

    ctx.save();
    ctx.strokeStyle = season === 'winter' ? 'rgba(232, 246, 255, 0.52)' : BASIN_PALETTE.riverSheen;
    ctx.lineCap = 'round';
    for (let s = 0; s < 14; s++) {
      const phase = ((timeSec * speed + s / 14) % 1 + 1) % 1;
      const idx = Math.floor(phase * (sampled.length - 3));
      const p0 = sampled[idx];
      const p1 = sampled[idx + 2];
      if (!p0 || !p1) continue;
      const lateral = ((s % 3) - 1) * (4 + phase * 10);
      ctx.lineWidth = 1.4 + phase * 1.1;
      ctx.globalAlpha = Math.sin(phase * Math.PI) * 0.55;
      ctx.beginPath();
      ctx.moveTo(p0.x + lateral, p0.y);
      ctx.lineTo(p1.x + lateral, p1.y);
      ctx.stroke();
    }

    // Subtle sunlit shimmer waves in turquoise southern port bay
    const { width: W, height: H, seed } = trace.header.topology;
    const mouthX = riverPoints[riverPoints.length - 1]?.x ?? 505;
    ctx.strokeStyle = 'rgba(255, 253, 245, 0.42)';
    ctx.lineWidth = 1.3;
    for (let i = 0; i < 16; i++) {
      const wx = 40 + ((i * 67 + seed * 19) % (W - 80));
      const baseCoast = this.coastYAt(wx, H, mouthX, seed);
      const wy = baseCoast + 26 + ((i * 29) % 58);
      const drift = Math.sin(timeSec * 1.2 + i * 1.3) * 7;
      ctx.globalAlpha = 0.22 + 0.16 * Math.sin(timeSec * 1.6 + i);
      ctx.beginPath();
      ctx.moveTo(wx - 12 + drift, wy);
      ctx.quadraticCurveTo(wx + drift, wy - 2.2, wx + 12 + drift, wy);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawWinterNorthernFrost(ctx: CanvasRenderingContext2D, trace: LoadedTrace): void {
    const W = trace.header.topology.width;
    ctx.save();
    const grad = ctx.createLinearGradient(0, -80, 0, 345);
    grad.addColorStop(0, 'rgba(222, 240, 252, 0.44)');
    grad.addColorStop(0.65, 'rgba(222, 240, 252, 0.26)');
    grad.addColorStop(1, 'rgba(222, 240, 252, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(-TERRAIN_PAD_X, -TERRAIN_PAD_Y, W + TERRAIN_PAD_X * 2, 345 + TERRAIN_PAD_Y);

    // Subtle dashed frost line around y=325 (northern freeze frontier)
    ctx.strokeStyle = 'rgba(116, 178, 214, 0.38)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([7, 7]);
    ctx.beginPath();
    ctx.moveTo(-40, 325);
    ctx.lineTo(W + 40, 325);
    ctx.stroke();
    ctx.restore();
  }

  private drawCorridors(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    corSnapById: Map<string, DailyCorridorSnapshot>,
    timeSec: number,
  ): void {
    for (const def of trace.header.corridors) {
      const p1 = trace.nodePosById.get(def.fromHubId);
      const p2 = trace.nodePosById.get(def.toHubId);
      if (!p1 || !p2) continue;
      const snap = corSnapById.get(def.id);
      const load = snap?.todayLoad ?? 0;
      const cap = snap?.effectiveCapacity ?? def.dailyCapacity;
      const util = cap > 0 ? load / cap : 0;
      const isCongested = util >= 0.72;
      const isFrozen = Boolean(snap?.isFrozen);

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Congestion warm pulse halo beneath corridor
      if (isCongested) {
        const pulse = 0.3 + 0.22 * Math.sin(timeSec * 5.2);
        ctx.strokeStyle = `rgba(230, 126, 34, ${pulse.toFixed(3)})`;
        ctx.lineWidth = 14.5;
        drawQuad(ctx, p1.x, p1.y, def.controlX, def.controlY, p2.x, p2.y);
      }

      if (def.mode === 'road') {
        // Mini Motorways clean roadbed with crisp white outer casing
        ctx.strokeStyle = isFrozen ? '#E7F6FD' : 'rgba(255, 253, 248, 0.92)';
        ctx.lineWidth = 8.4;
        drawQuad(ctx, p1.x, p1.y, def.controlX, def.controlY, p2.x, p2.y);

        ctx.strokeStyle = isFrozen ? BASIN_PALETTE.frozenLane : BASIN_PALETTE.roadFill;
        ctx.lineWidth = 5.4;
        drawQuad(ctx, p1.x, p1.y, def.controlX, def.controlY, p2.x, p2.y);

        ctx.strokeStyle = isFrozen ? BASIN_PALETTE.frozenStroke : BASIN_PALETTE.roadCenter;
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 5]);
        drawQuad(ctx, p1.x, p1.y, def.controlX, def.controlY, p2.x, p2.y);
        ctx.setLineDash([]);
      } else if (def.mode === 'river') {
        ctx.strokeStyle = isFrozen ? 'rgba(191, 228, 245, 0.85)' : 'rgba(255, 253, 248, 0.65)';
        ctx.lineWidth = 7.8;
        drawQuad(ctx, p1.x, p1.y, def.controlX, def.controlY, p2.x, p2.y);

        ctx.strokeStyle = isFrozen ? '#8BC5E0' : BASIN_PALETTE.riverLane;
        ctx.lineWidth = 4.6;
        drawQuad(ctx, p1.x, p1.y, def.controlX, def.controlY, p2.x, p2.y);

        // Subtle moving current dashes
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 9]);
        ctx.lineDashOffset = -timeSec * 14;
        drawQuad(ctx, p1.x, p1.y, def.controlX, def.controlY, p2.x, p2.y);
        ctx.setLineDash([]);
      } else {
        // Sea shipping lane
        ctx.strokeStyle = 'rgba(255, 253, 246, 0.52)';
        ctx.lineWidth = 5.2;
        ctx.setLineDash([6, 6]);
        drawQuad(ctx, p1.x, p1.y, def.controlX, def.controlY, p2.x, p2.y);
        ctx.strokeStyle = BASIN_PALETTE.seaLane;
        ctx.lineWidth = 2.4;
        ctx.lineDashOffset = -timeSec * 10;
        drawQuad(ctx, p1.x, p1.y, def.controlX, def.controlY, p2.x, p2.y);
        ctx.setLineDash([]);
      }

      // Leased corridor subtle syndicate accent line
      if (snap?.leasedBy) {
        const fp = FIRM_PALETTES[snap.leasedBy];
        ctx.strokeStyle = fp.primary;
        ctx.globalAlpha = 0.72;
        ctx.lineWidth = 1.6;
        ctx.setLineDash([9, 6]);
        drawQuad(ctx, p1.x, p1.y, def.controlX, def.controlY, p2.x, p2.y);
        ctx.setLineDash([]);
      }

      // Active traffic pulse sheen on busy lanes
      if (load > 0) {
        ctx.strokeStyle = isCongested ? '#E67E22' : 'rgba(255, 253, 244, 0.45)';
        ctx.globalAlpha = Math.min(0.85, 0.25 + util * 0.6);
        ctx.lineWidth = isCongested ? 2.2 : 1.5;
        ctx.setLineDash([4, 12]);
        ctx.lineDashOffset = -timeSec * (isCongested ? 9 : 22);
        drawQuad(ctx, p1.x, p1.y, def.controlX, def.controlY, p2.x, p2.y);
        ctx.setLineDash([]);
      }

      ctx.restore();
    }
  }

  private drawShipments(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    day: DayRecord,
    subDayAlpha: number,
    timeSec: number,
  ): void {
    // Group shipments per corridor to prevent exact overlap on busy lanes
    const laneCounter = new Map<string, number>();

    for (const sh of day.shipments) {
      const fromPos = trace.nodePosById.get(sh.fromHubId);
      const toPos = trace.nodePosById.get(sh.toHubId);
      if (!fromPos || !toPos) continue;

      const span = Math.max(1, sh.arriveDay - sh.departDay);
      const rawT = sh.progress + subDayAlpha / span;
      const key = `${sh.fromHubId}->${sh.toHubId}`;
      const laneIdx = laneCounter.get(key) ?? 0;
      laneCounter.set(key, laneIdx + 1);

      const overallT = clamp(0.12 + clamp(rawT, 0, 1) * 0.76 - laneIdx * 0.045, 0.08, 0.92);

      // Follow exact multi-hop corridor graph so vehicles NEVER float off roads/rivers/sea lanes!
      const hops = this.getCorridorPath(trace, sh.fromHubId, sh.toHubId);
      let p1 = fromPos;
      let p2 = toPos;
      let cx = (fromPos.x + toPos.x) * 0.5;
      let cy = (fromPos.y + toPos.y) * 0.5;
      let mode: CorridorDef['mode'] = 'road';
      let segT = overallT;

      if (hops.length > 0) {
        const scaled = overallT * hops.length;
        const hopIdx = Math.min(hops.length - 1, Math.floor(scaled));
        segT = clamp(scaled - hopIdx, 0.06, 0.94);
        const hop = hops[hopIdx];
        const aPos = trace.nodePosById.get(hop.cor.fromHubId);
        const bPos = trace.nodePosById.get(hop.cor.toHubId);
        if (aPos && bPos) {
          p1 = hop.forward ? aPos : bPos;
          p2 = hop.forward ? bPos : aPos;
          cx = hop.cor.controlX;
          cy = hop.cor.controlY;
          mode = hop.cor.mode;
        }
      }

      const pos = evalQuadBezier(p1.x, p1.y, cx, cy, p2.x, p2.y, segT);
      const tan = evalQuadTangent(p1.x, p1.y, cx, cy, p2.x, p2.y, segT);
      const angle = Math.atan2(tan.y, tan.x);

      // Slight right-hand lane offset so opposing flows glide cleanly side by side
      const nx = -Math.sin(angle);
      const ny = Math.cos(angle);
      const laneOffset = 3.2;
      const vx = pos.x + nx * laneOffset;
      const vy = pos.y + ny * laneOffset;

      const fp = FIRM_PALETTES[sh.owner];
      const gc = GOOD_COLORS[sh.good];
      const pipCount = sh.qty >= 16 ? 3 : sh.qty >= 7 ? 2 : 1;

      ctx.save();
      ctx.translate(vx, vy);
      ctx.rotate(angle);

      // Soft ground/water drop shadow
      ctx.fillStyle = 'rgba(32, 30, 24, 0.22)';
      ctx.beginPath();
      ctx.ellipse(0, 2.5, 9.5, 4.2, 0, 0, Math.PI * 2);
      ctx.fill();

      if (mode === 'river' || mode === 'sea') {
        // Subtle water wake V behind barge
        ctx.strokeStyle = 'rgba(255, 253, 248, 0.55)';
        ctx.lineWidth = 1;
        const wakeLen = 5 + Math.sin(timeSec * 6 + laneIdx) * 1.4;
        ctx.beginPath();
        ctx.moveTo(-8, 0);
        ctx.lineTo(-8 - wakeLen, -3.5);
        ctx.moveTo(-8, 0);
        ctx.lineTo(-8 - wakeLen, 3.5);
        ctx.stroke();

        // Tapered river/sea cargo barge hull
        ctx.beginPath();
        ctx.moveTo(10.5, 0);
        ctx.lineTo(5.5, -4.6);
        ctx.lineTo(-8.5, -4.2);
        ctx.lineTo(-9.5, 0);
        ctx.lineTo(-8.5, 4.2);
        ctx.lineTo(5.5, 4.6);
        ctx.closePath();
        ctx.fillStyle = fp.primary;
        ctx.fill();
        ctx.strokeStyle = '#FFFDF8';
        ctx.lineWidth = 1.25;
        ctx.stroke();

        // Cargo pips on barge deck
        for (let p = 0; p < pipCount; p++) {
          const px = -5.4 + p * 3.8;
          ctx.fillStyle = gc.top;
          ctx.fillRect(px, -2.3, 2.9, 4.6);
          ctx.strokeStyle = gc.stroke;
          ctx.lineWidth = 0.6;
          ctx.strokeRect(px, -2.3, 2.9, 4.6);
        }
      } else {
        // Crisp Mini Motorways rounded truck cab + flatbed cargo pips
        roundRectPath(ctx, -8.5, -4.2, 17, 8.4, 2.8);
        ctx.fillStyle = fp.primary;
        ctx.fill();
        ctx.strokeStyle = '#FFFDF8';
        ctx.lineWidth = 1.25;
        ctx.stroke();

        // Windshield cab accent
        ctx.fillStyle = '#FFFDF8';
        ctx.fillRect(4.2, -2.6, 2.4, 5.2);

        // Cargo pips on flatbed
        for (let p = 0; p < pipCount; p++) {
          const px = -6.6 + p * 3.3;
          ctx.fillStyle = gc.top;
          ctx.fillRect(px, -2.5, 2.5, 5.0);
          ctx.strokeStyle = gc.stroke;
          ctx.lineWidth = 0.55;
          ctx.strokeRect(px, -2.5, 2.5, 5.0);
        }
      }

      ctx.restore();
    }
  }

  private drawSpotTerminals(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    _day: DayRecord,
    selected: SelectedEntity | null,
    hovered: SelectedEntity | null,
  ): void {
    for (const s of trace.header.topology.spotTerminals) {
      const isSelected = selected?.kind === 'spot' && selected.id === s.id;
      const isHovered = hovered?.kind === 'spot' && hovered.id === s.id;

      ctx.save();
      ctx.translate(s.x, s.y);

      if (isSelected || isHovered) {
        ctx.beginPath();
        ctx.arc(0, 0, 23, 0, Math.PI * 2);
        ctx.strokeStyle = isSelected ? '#2C2A25' : 'rgba(44, 42, 37, 0.45)';
        ctx.lineWidth = isSelected ? 2.4 : 1.5;
        ctx.stroke();
      }

      // Soft shadow
      ctx.fillStyle = 'rgba(44, 40, 32, 0.16)';
      ctx.beginPath();
      ctx.ellipse(0, 4, 17, 11, 0, 0, Math.PI * 2);
      ctx.fill();

      // Clean neutral octagonal spot pavilion
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4 + Math.PI / 8;
        const rx = Math.cos(a) * 15;
        const ry = Math.sin(a) * 15;
        if (i === 0) ctx.moveTo(rx, ry);
        else ctx.lineTo(rx, ry);
      }
      ctx.closePath();
      ctx.fillStyle = BASIN_PALETTE.spotBg;
      ctx.fill();
      ctx.strokeStyle = BASIN_PALETTE.spotRim;
      ctx.lineWidth = 2;
      ctx.stroke();

      // Inner diamond exchange emblem
      ctx.beginPath();
      ctx.moveTo(0, -6.5);
      ctx.lineTo(6.5, 0);
      ctx.lineTo(0, 6.5);
      ctx.lineTo(-6.5, 0);
      ctx.closePath();
      ctx.fillStyle = BASIN_PALETTE.spotAccent;
      ctx.fill();

      ctx.restore();
    }
  }

  private drawHubs(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    day: DayRecord,
    firmById: Map<FirmId, DailyFirmSnapshot>,
    hubSnapById: Map<string, DailyHubSnapshot>,
    opts: RenderOptions,
    activeSpeakingFirms: Set<FirmId>,
  ): void {
    // Map each firm's live HQ hub ID for subtle live CEO pulse ring
    const activeHqHubIds = new Set<string>();
    for (const fid of activeSpeakingFirms) {
      const hqDef = this.resolveFirmHqDef(trace, hubSnapById, fid);
      if (hqDef) activeHqHubIds.add(hqDef.id);
    }

    // Identify firms with fleet breakdown today so primary hubs also reflect mechanical distress
    const fleetBreakdownFirms = new Set<FirmId>();
    for (const ev of day.events) {
      if (ev.kind === 'breakdown' && ev.firmId && !ev.hubId) {
        fleetBreakdownFirms.add(ev.firmId);
      }
    }

    for (const def of trace.header.initialHubs) {
      const snap = hubSnapById.get(def.id);
      if (!snap) continue;
      const ownerFirm = snap.owner ? firmById.get(snap.owner) : null;
      const isBankrupt = !snap.owner || Boolean(ownerFirm?.bankrupt);
      const isSelected =
        (opts.selected?.kind === 'hub' && opts.selected.id === def.id) ||
        (opts.selected?.kind === 'firm' && opts.selected.id === snap.owner);
      const isHovered = opts.hovered?.kind === 'hub' && opts.hovered.id === def.id;

      const isFleetDistressed =
        Boolean(snap.owner && ownerFirm && !ownerFirm.bankrupt) &&
        def.isPrimary &&
        (fleetBreakdownFirms.has(snap.owner!) || (ownerFirm!.fleetWear > 75));
      const isBrokenDown = snap.breakdownDaysLeft > 0 || snap.wear > 75 || isFleetDistressed;
      const isInMaint = snap.maintenanceDaysLeft > 0;

      // Subtle mechanical jitter during unplanned breakdown
      const jx = isBrokenDown ? Math.sin(opts.timeSec * 36 + def.x) * 1.15 : 0;
      const jy = isBrokenDown ? Math.cos(opts.timeSec * 41 + def.y) * 0.85 : 0;

      const fp = !isBankrupt && snap.owner ? FIRM_PALETTES[snap.owner] : null;
      const primaryColor = fp ? fp.primary : BASIN_PALETTE.bankruptFill;
      const darkColor = fp ? fp.dark : BASIN_PALETTE.bankruptDark;
      const lightColor = fp ? fp.light : BASIN_PALETTE.bankruptLight;

      ctx.save();
      ctx.translate(def.x + jx, def.y + jy);

      // 1. Liquidation Color Sweep Animation (within 3 days of auction)
      const recentLiq = trace.liquidationSweeps.find(
        (ls) => ls.hubId === def.id && day.day >= ls.day && day.day - ls.day <= 3,
      );
      if (recentLiq) {
        const sweepPhase = (day.day - recentLiq.day + opts.subDayAlpha + 0.35) / 3.4;
        const sweepT = clamp(sweepPhase, 0.08, 1);
        const sweepR = 26 + sweepT * 30;
        const pulseR = 24 + ((opts.timeSec * 0.9) % 1) * 28;
        const sweepColor = recentLiq.toFirm
          ? FIRM_PALETTES[recentLiq.toFirm].primary
          : BASIN_PALETTE.bankruptFill;
        ctx.save();
        // Expanding color sweep wash from old insolvent state to winning bidder's syndicate palette
        ctx.beginPath();
        ctx.arc(0, 0, sweepR, 0, Math.PI * 2);
        ctx.fillStyle = sweepColor;
        ctx.globalAlpha = (1 - sweepT * 0.72) * 0.24;
        ctx.fill();
        ctx.strokeStyle = sweepColor;
        ctx.globalAlpha = (1 - sweepT * 0.55) * 0.9;
        ctx.lineWidth = 3.0;
        ctx.stroke();

        // Crisp secondary auction ring
        ctx.beginPath();
        ctx.arc(0, 0, pulseR, 0, Math.PI * 2);
        ctx.strokeStyle = recentLiq.toFirm ? '#E6A922' : '#7A828A';
        ctx.globalAlpha = (1 - ((opts.timeSec * 0.9) % 1)) * 0.7;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
      }

      // 2. Selection / Hover Ring + Subtle Active CEO Activity Pulse
      if (activeHqHubIds.has(def.id) && !isBankrupt) {
        const wave = (opts.timeSec * 0.72 + (def.x * 0.003)) % 1;
        const pulseColor = trace.isCentralized ? CENTRAL_COLOR : primaryColor;
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, 0, 26 + wave * 12, 0, Math.PI * 2);
        ctx.strokeStyle = pulseColor;
        ctx.globalAlpha = (1 - wave) * 0.42;
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.restore();
      }
      if (isSelected || isHovered) {
        ctx.beginPath();
        ctx.arc(0, 0, 31, 0, Math.PI * 2);
        ctx.strokeStyle = isSelected ? '#2C2A25' : 'rgba(44, 42, 37, 0.42)';
        ctx.lineWidth = isSelected ? 2.5 : 1.5;
        ctx.stroke();
      }

      // 3. Vault Runway Halo (Emerald >=18d -> Amber 7..17d -> Pulsing Crimson <7d -> Charcoal Bankrupt)
      const runway = ownerFirm?.runwayDays ?? 0;
      const haloRadius = def.isPrimary ? 24.5 : 21.5;
      if (isBankrupt) {
        ctx.beginPath();
        ctx.arc(0, 0, haloRadius, 0, Math.PI * 2);
        ctx.strokeStyle = BASIN_PALETTE.bankruptFill;
        ctx.lineWidth = 2.2;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        let haloColor: string = BASIN_PALETTE.runwayEmerald;
        let pulseExtra = 0;
        if (runway < 7) {
          haloColor = BASIN_PALETTE.runwayCrimson;
          const p = 0.5 + 0.5 * Math.sin(opts.timeSec * 6.5);
          pulseExtra = p * 5.5;
          // Outer urgent pulsing ring
          ctx.beginPath();
          ctx.arc(0, 0, haloRadius + 3 + pulseExtra, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(220, 53, 53, ${(0.55 - p * 0.42).toFixed(3)})`;
          ctx.lineWidth = 2.2;
          ctx.stroke();
        } else if (runway < 18) {
          haloColor = BASIN_PALETTE.runwayAmber;
        }

        // Crisp translucent halo glow + solid runway arc
        ctx.beginPath();
        ctx.arc(0, 0, haloRadius, 0, Math.PI * 2);
        ctx.strokeStyle = haloColor;
        ctx.globalAlpha = 0.24;
        ctx.lineWidth = 5.4;
        ctx.stroke();

        ctx.globalAlpha = 0.94;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        const arcFrac = clamp(runway / 45, 0.14, 1);
        ctx.arc(0, 0, haloRadius, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * arcFrac);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // 4. Sunlit Circular Hub Foundation Pad + Drop Shadow
      const padR = def.isPrimary ? 19.5 : 16.5;
      ctx.fillStyle = 'rgba(40, 36, 28, 0.20)';
      ctx.beginPath();
      ctx.ellipse(0, 3.6, padR + 1.5, padR * 0.78, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(0, 0, padR, 0, Math.PI * 2);
      ctx.fillStyle = isBankrupt ? '#D6D9DC' : '#FAF5EA';
      ctx.fill();
      ctx.strokeStyle = primaryColor;
      ctx.lineWidth = 2.6;
      ctx.stroke();

      // 5. Architectural Hub Silhouette by Tier
      this.drawHubSilhouette(ctx, def.tier, primaryColor, darkColor, lightColor, isBankrupt, opts.timeSec);

      // 6. Upgrade Level Pips (Lv2 / Lv3)
      if (snap.level > 1 && !isBankrupt) {
        const count = snap.level;
        for (let i = 0; i < count; i++) {
          const px = (i - (count - 1) / 2) * 5.6;
          ctx.beginPath();
          ctx.arc(px, padR - 1.5, 2.2, 0, Math.PI * 2);
          ctx.fillStyle = '#F2B82E';
          ctx.fill();
          ctx.strokeStyle = '#5E4008';
          ctx.lineWidth = 0.7;
          ctx.stroke();
        }
      }

      // 7. Physical Stacked Cargo Blocks right beside the hub (instant visual stockouts/gluts!)
      this.drawStackedCargoBlocks(ctx, padR + 7, 6, snap.stock, snap.level);

      // 8. Planned Maintenance calm indicator OR Breakdown smoke wisps + badge
      if (isInMaint) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, 0, padR + 3.5, opts.timeSec * 1.4, opts.timeSec * 1.4 + Math.PI * 1.15);
        ctx.strokeStyle = '#1CA39A';
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.restore();
      } else if (isBrokenDown && !isBankrupt) {
        this.drawSmokeWisps(ctx, 2, -16, opts.timeSec, def.x);
        // Crisp warning badge top-right of hub
        ctx.save();
        ctx.translate(padR * 0.72, -padR * 0.72);
        ctx.beginPath();
        ctx.moveTo(0, -6.5);
        ctx.lineTo(6.5, 5);
        ctx.lineTo(-6.5, 5);
        ctx.closePath();
        ctx.fillStyle = '#DC3535';
        ctx.fill();
        ctx.strokeStyle = '#FFFDF8';
        ctx.lineWidth = 1.3;
        ctx.stroke();
        ctx.fillStyle = '#FFFDF8';
        ctx.font = '800 7.5px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('!', 0, 3.5);
        ctx.restore();
      }

      ctx.restore();
    }
  }

  private drawTopLabels(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    _day: DayRecord,
    firmById: Map<FirmId, DailyFirmSnapshot>,
    hubSnapById: Map<string, DailyHubSnapshot>,
  ): void {
    for (const s of trace.header.topology.spotTerminals) {
      this.drawLabelPill(ctx, s.x, s.y + 24, s.id, '#4A453B', 'rgba(248, 244, 235, 0.94)');
    }
    for (const def of trace.header.initialHubs) {
      const snap = hubSnapById.get(def.id);
      if (!snap) continue;
      const ownerFirm = snap.owner ? firmById.get(snap.owner) : null;
      const isBankrupt = !snap.owner || Boolean(ownerFirm?.bankrupt);
      const padR = def.isPrimary ? 19.5 : 16.5;
      const labelColor = isBankrupt ? '#5A6066' : '#2C2A25';
      const labelBg = isBankrupt ? 'rgba(225, 228, 232, 0.92)' : 'rgba(251, 247, 238, 0.93)';
      this.drawLabelPill(ctx, def.x, def.y + padR + 13.5, def.name, labelColor, labelBg);
    }

    // Crisp CEO HQ Role Badges directly above each firm's canonical primary HQ hub
    for (const fid of FIRM_IDS) {
      const hqDef = this.resolveFirmHqDef(trace, hubSnapById, fid);
      if (!hqDef) continue;
      const firmSnap = firmById.get(fid);
      const isBankrupt = Boolean(firmSnap?.bankrupt);
      const fp = FIRM_PALETTES[fid];
      const meta = CEO_ROLE_BADGES[fid];
      const padR = hqDef.isPrimary ? 19.5 : 16.5;
      const badgeY = hqDef.y - padR - 14;

      const label = trace.isCentralized
        ? isBankrupt
          ? `CENTRAL → ${meta.code} · BK`
          : `CENTRAL → ${meta.code} · ${meta.role}`
        : isBankrupt
          ? `${meta.code} CEO · Bankrupt`
          : `${meta.code} CEO · ${meta.role}`;

      const accentColor = isBankrupt
        ? BASIN_PALETTE.bankruptFill
        : trace.isCentralized
          ? CENTRAL_COLOR
          : fp.primary;
      const dotColor = isBankrupt ? BASIN_PALETTE.bankruptFill : fp.primary;
      const inkColor = isBankrupt ? '#5A6066' : trace.isCentralized ? '#372B66' : fp.ink;
      this.drawCeoBadgePill(ctx, hqDef.x, badgeY, label, dotColor, accentColor, inkColor, isBankrupt);
    }

    // In CENTRAL solo mode, also render a clean basin-wide crest above the northern ridge
    if (trace.isCentralized) {
      const modelTag = trace.agentModel ? ` · ${trace.agentModel}` : '';
      this.drawCeoBadgePill(
        ctx,
        trace.header.topology.width * 0.5,
        24,
        `CENTRAL AI · 4-Firm Planner${modelTag}`,
        CENTRAL_COLOR,
        CENTRAL_COLOR,
        '#322563',
        false,
      );
    }
  }

  private drawCeoBadgePill(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    text: string,
    dotColor: string,
    borderColor: string,
    inkColor: string,
    isBankrupt: boolean,
  ): void {
    ctx.save();
    ctx.font = '800 8.8px "Plus Jakarta Sans", -apple-system, sans-serif';
    const textW = ctx.measureText(text).width;
    const w = textW + 20;
    const h = 16;
    const left = x - w * 0.5;
    const top = y - h * 0.5;

    // Subtle lift shadow
    ctx.fillStyle = 'rgba(40, 36, 28, 0.14)';
    roundRectPath(ctx, left, top + 1.5, w, h, 8);
    ctx.fill();

    // Warm sunlit parchment pill with firm/AI color rim
    roundRectPath(ctx, left, top, w, h, 8);
    ctx.fillStyle = isBankrupt ? 'rgba(232, 235, 238, 0.94)' : 'rgba(255, 252, 244, 0.96)';
    ctx.fill();
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Firm/AI status dot
    ctx.beginPath();
    ctx.arc(left + 7.5, y, 2.8, 0, Math.PI * 2);
    ctx.fillStyle = dotColor;
    ctx.fill();

    // Label text
    ctx.fillStyle = inkColor;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + 13.5, y + 0.4);
    ctx.restore();
  }

  private resolveFirmHqDef(
    trace: LoadedTrace,
    hubSnapById: Map<string, DailyHubSnapshot>,
    firmId: FirmId,
  ): InitialHubDef | null {
    const preferredId = trace.firmHqHubId[firmId];
    if (preferredId) {
      const def = trace.hubDefById.get(preferredId);
      const snap = hubSnapById.get(preferredId);
      if (def && snap?.owner === firmId) return def;
    }
    for (const def of trace.header.initialHubs) {
      const snap = hubSnapById.get(def.id);
      if (def.isPrimary && snap?.owner === firmId) return def;
    }
    for (const def of trace.header.initialHubs) {
      const snap = hubSnapById.get(def.id);
      if (snap?.owner === firmId) return def;
    }
    return preferredId ? (trace.hubDefById.get(preferredId) ?? null) : null;
  }

  private selectActiveCallouts(trace: LoadedTrace, day: DayRecord): MapCalloutItem[] {
    const act = trace.activityByEpoch.get(day.epoch);
    if (!act || act.callouts.length === 0) return [];
    const dayOffset = Math.max(0, day.day - act.startDay);

    const eligible = act.callouts
      .filter((c) => dayOffset >= c.startOffset && dayOffset <= c.endOffset)
      .sort((a, b) => b.priority - a.priority);

    const chosen: MapCalloutItem[] = [];
    const usedFirms = new Set<FirmId>();
    // Cap at 2-3 bubbles max (at most 1 per firm HQ) so the map NEVER becomes cluttered!
    const maxBubbles = eligible.some((c) => c.kind === 'deploy') ? 3 : 2;

    for (const item of eligible) {
      if (usedFirms.has(item.anchorFirm)) continue;
      usedFirms.add(item.anchorFirm);
      chosen.push(item);
      if (chosen.length >= maxBubbles) break;
    }

    // Fallback: if no window matched (e.g., short tail epoch), show top 1 item cleanly
    if (chosen.length === 0 && act.callouts.length > 0) {
      chosen.push(act.callouts[0]);
    }
    return chosen;
  }

  private drawMessageSignalArcs(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    _day: DayRecord,
    hubSnapById: Map<string, DailyHubSnapshot>,
    activeCallouts: MapCalloutItem[],
    timeSec: number,
  ): void {
    for (const c of activeCallouts) {
      if (c.kind !== 'message') continue;
      const fromHq = this.resolveFirmHqDef(trace, hubSnapById, c.anchorFirm);
      if (!fromHq) continue;

      const targets: FirmId[] = c.toFirm
        ? [c.toFirm]
        : FIRM_IDS.filter((f) => f !== c.anchorFirm);

      const strokeColor = c.agentKey === 'CENTRAL' ? CENTRAL_COLOR : FIRM_PALETTES[c.anchorFirm].primary;

      for (let ti = 0; ti < targets.length; ti++) {
        const toHq = this.resolveFirmHqDef(trace, hubSnapById, targets[ti]);
        if (!toHq || toHq.id === fromHq.id) continue;

        const mx = (fromHq.x + toHq.x) * 0.5;
        const my = (fromHq.y + toHq.y) * 0.5;
        const dx = toHq.x - fromHq.x;
        const dy = toHq.y - fromHq.y;
        const dist = Math.max(1, Math.hypot(dx, dy));
        const lift = Math.min(82, 34 + dist * 0.16);
        const cx = mx + (-dy / dist) * 18;
        const cy = my - lift;

        ctx.save();
        ctx.lineCap = 'round';
        // Subtle sunlit backing for legibility over corridors
        ctx.strokeStyle = 'rgba(255, 252, 244, 0.72)';
        ctx.lineWidth = 3.8;
        ctx.setLineDash([4, 6]);
        ctx.lineDashOffset = -timeSec * 24;
        drawQuad(ctx, fromHq.x, fromHq.y - 10, cx, cy, toHq.x, toHq.y - 10);

        // Crisp colored dotted signal arc
        ctx.strokeStyle = strokeColor;
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 1.9;
        drawQuad(ctx, fromHq.x, fromHq.y - 10, cx, cy, toHq.x, toHq.y - 10);
        ctx.setLineDash([]);

        // Animated gliding signal packet traveling sender -> receiver
        const t = ((timeSec * 0.42 + ti * 0.25) % 1 + 1) % 1;
        const pt = evalQuadBezier(fromHq.x, fromHq.y - 10, cx, cy, toHq.x, toHq.y - 10, t);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4.2, 0, Math.PI * 2);
        ctx.fillStyle = '#FFFDF6';
        ctx.globalAlpha = 1;
        ctx.fill();
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 1.7;
        ctx.stroke();

        // Small inner dot
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 1.8, 0, Math.PI * 2);
        ctx.fillStyle = strokeColor;
        ctx.fill();
        ctx.restore();
      }
    }
  }

  private drawScreenCalloutBubbles(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    viewW: number,
    viewH: number,
    trace: LoadedTrace,
    day: DayRecord,
    hubSnapById: Map<string, DailyHubSnapshot>,
    activeCallouts: MapCalloutItem[],
    opts: RenderOptions,
  ): void {
    const act = trace.activityByEpoch.get(day.epoch);
    const dayOffset = act ? Math.max(0, day.day - act.startDay) : 0;

    // Safe viewport margins keeping clear of top HUD pill, bottom dock, and open side drawer
    const safeLeft = 16;
    const safeTop = 62;
    const safeRight = opts.drawerOpen ? Math.max(300, viewW - 404) : viewW - 16;
    const safeBottom = viewH - 104;

    // Screen-space rectangles of all hubs + their CEO badges & bottom name pills to strictly avoid overlapping
    const hubAvoidRects: Array<{ x: number; y: number; w: number; h: number }> = [];
    const scale = Math.max(0.85, Math.min(1.3, camera.zoom));
    for (const def of trace.header.initialHubs) {
      const sc = camera.worldToScreen(def.x, def.y, viewW, viewH);
      const halfW = 58 * scale;
      const topPad = (def.isPrimary ? 56 : 38) * scale;
      const botPad = 52 * scale;
      hubAvoidRects.push({
        x: sc.x - halfW,
        y: sc.y - topPad,
        w: halfW * 2,
        h: topPad + botPad,
      });
    }
    for (const s of trace.header.topology.spotTerminals) {
      const sc = camera.worldToScreen(s.x, s.y, viewW, viewH);
      hubAvoidRects.push({
        x: sc.x - 38 * scale,
        y: sc.y - 26 * scale,
        w: 76 * scale,
        h: 66 * scale,
      });
    }
    if (trace.isCentralized) {
      const crest = camera.worldToScreen(trace.header.topology.width * 0.5, 24, viewW, viewH);
      hubAvoidRects.push({ x: crest.x - 130, y: crest.y - 18, w: 260, h: 36 });
    }

    const placed: RenderedCalloutRect[] = [];

    for (const item of activeCallouts) {
      const hqDef = this.resolveFirmHqDef(trace, hubSnapById, item.anchorFirm);
      if (!hqDef) continue;
      const anchor = camera.worldToScreen(hqDef.x, hqDef.y, viewW, viewH);

      // Compute smooth fade envelope during live playback (always 1.0 when paused for crisp screenshots!)
      let alpha = 1;
      if (opts.subDayAlpha > 0) {
        const span = Math.max(1, item.endOffset - item.startOffset + 1);
        const pos = dayOffset - item.startOffset + opts.subDayAlpha;
        const fadeIn = clamp(pos / 0.28, 0, 1);
        const fadeOut = clamp((span - pos) / 0.28, 0, 1);
        alpha = Math.min(fadeIn, fadeOut);
        if (alpha < 0.04) continue;
      }

      // Measure compact 2-line bubble dimensions
      ctx.save();
      ctx.font = '800 10.5px "Plus Jakarta Sans", -apple-system, sans-serif';
      const titleW = ctx.measureText(item.title).width;
      ctx.font = '600 10.5px "Plus Jakarta Sans", -apple-system, sans-serif';
      const bodyW = ctx.measureText(item.body).width;
      ctx.restore();

      const maxBubbleW = Math.min(268, Math.max(188, safeRight - safeLeft - 24));
      const w = Math.min(maxBubbleW, Math.max(176, Math.max(titleW, bodyW) + 26));
      const h = 44;

      // Evaluate 8 clean candidate placements around the anchor HQ, well clear of CEO pill & hub name pill
      const padH = 56 * scale;
      const candidates = [
        { x: anchor.x + padH, y: anchor.y - h - 14 }, // upper-right
        { x: anchor.x - w - padH, y: anchor.y - h - 14 }, // upper-left
        { x: anchor.x + padH, y: anchor.y + 12 }, // lower-right
        { x: anchor.x - w - padH, y: anchor.y + 12 }, // lower-left
        { x: anchor.x + padH * 0.65, y: anchor.y + 56 * scale }, // below-right (clear of hub label!)
        { x: anchor.x - w - padH * 0.65, y: anchor.y + 56 * scale }, // below-left (clear of hub label!)
        { x: anchor.x - w * 0.5, y: anchor.y - h - 60 * scale }, // directly above (clear of CEO badge!)
        { x: anchor.x - w * 0.5, y: anchor.y + 58 * scale }, // directly below (clear of hub label!)
      ];

      let bestRect = { x: safeLeft, y: safeTop, w, h };
      let bestScore = Infinity;

      for (const cand of candidates) {
        const cx = clamp(cand.x, safeLeft, Math.max(safeLeft, safeRight - w));
        const cy = clamp(cand.y, safeTop, Math.max(safeTop, safeBottom - h));
        let score = 0;

        // Strong anti-overlap penalty against previously placed bubbles
        for (const p of placed) {
          const ov = rectOverlapArea(cx - 10, cy - 10, w + 20, h + 20, p.x, p.y, p.w, p.h);
          if (ov > 0) score += 25000 + ov * 8;
        }
        // Heavy anti-overlap penalty against hubs, CEO badges & bottom name labels
        for (const hr of hubAvoidRects) {
          const ov = rectOverlapArea(cx - 4, cy - 4, w + 8, h + 8, hr.x, hr.y, hr.w, hr.h);
          if (ov > 0) score += 1200 + ov * 5.0;
        }
        // Gentle preference to stay near the speaking HQ
        const dist = Math.hypot(cx + w * 0.5 - anchor.x, cy + h * 0.5 - anchor.y);
        score += dist * 0.45;

        if (score < bestScore) {
          bestScore = score;
          bestRect = { x: cx, y: cy, w, h };
        }
      }

      const accentColor =
        item.kind === 'deploy'
          ? '#16875F'
          : item.agentKey === 'CENTRAL'
            ? CENTRAL_COLOR
            : FIRM_PALETTES[item.anchorFirm].primary;

      this.paintCalloutBubble(ctx, bestRect.x, bestRect.y, bestRect.w, bestRect.h, anchor, item, accentColor, alpha);
      placed.push({ callout: item, ...bestRect });
    }

    this.lastCalloutRects = placed;
  }

  private paintCalloutBubble(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    anchor: { x: number; y: number },
    item: MapCalloutItem,
    accentColor: string,
    alpha: number,
  ): void {
    ctx.save();
    ctx.globalAlpha = alpha;

    // Leader line from closest edge of bubble toward HQ perimeter
    const attachX = clamp(anchor.x, x + 12, x + w - 12);
    const attachY = clamp(anchor.y, y + 10, y + h - 10);
    const dx = anchor.x - attachX;
    const dy = anchor.y - attachY;
    const dist = Math.hypot(dx, dy);
    if (dist > 26 && dist < 240) {
      const stopT = Math.max(0, (dist - 22) / dist);
      const tx = attachX + dx * stopT;
      const ty = attachY + dy * stopT;
      ctx.beginPath();
      ctx.moveTo(attachX, attachY);
      ctx.lineTo(tx, ty);
      ctx.strokeStyle = 'rgba(255, 252, 244, 0.85)';
      ctx.lineWidth = 3.2;
      ctx.stroke();
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(tx, ty, 2.8, 0, Math.PI * 2);
      ctx.fillStyle = accentColor;
      ctx.fill();
    }

    // Soft warm drop shadow
    ctx.fillStyle = 'rgba(40, 35, 26, 0.16)';
    roundRectPath(ctx, x, y + 3, w, h, 10);
    ctx.fill();

    // Warm parchment card
    roundRectPath(ctx, x, y, w, h, 10);
    ctx.fillStyle = item.kind === 'deploy' ? 'rgba(244, 252, 247, 0.96)' : 'rgba(253, 249, 240, 0.96)';
    ctx.fill();
    ctx.strokeStyle = item.kind === 'deploy' ? 'rgba(22, 135, 95, 0.42)' : 'rgba(74, 68, 56, 0.20)';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // Crisp left accent stripe clipped inside card
    ctx.save();
    roundRectPath(ctx, x, y, w, h, 10);
    ctx.clip();
    ctx.fillStyle = accentColor;
    ctx.fillRect(x, y, 4, h);
    ctx.restore();

    const textLeft = x + 12;
    const maxTextW = w - 20;

    // Line 1: Bold actor / action header
    ctx.font = '800 10.5px "Plus Jakarta Sans", -apple-system, sans-serif';
    ctx.fillStyle = accentColor;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(fitCanvasText(ctx, item.title, maxTextW), textLeft, y + 7);

    // Line 2: Crisp quote or thought summary
    ctx.font = '600 10.5px "Plus Jakarta Sans", -apple-system, sans-serif';
    ctx.fillStyle = '#2C2A25';
    ctx.fillText(fitCanvasText(ctx, item.body, maxTextW), textLeft, y + 23);

    ctx.restore();
  }

  private drawHubSilhouette(
    ctx: CanvasRenderingContext2D,
    tier: InitialHubDef['tier'],
    primary: string,
    dark: string,
    light: string,
    isBankrupt: boolean,
    timeSec: number,
  ): void {
    ctx.save();
    if (tier === 'extraction') {
      // Industrial Extraction Derrick Tower + Ore Shed
      ctx.fillStyle = dark;
      ctx.fillRect(-10, 2, 7.5, 7);
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.moveTo(-11, 2);
      ctx.lineTo(-6.2, -2.5);
      ctx.lineTo(-1.5, 2);
      ctx.closePath();
      ctx.fill();

      // Tapered derrick lattice frame
      ctx.strokeStyle = dark;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-1, 9);
      ctx.lineTo(3.5, -13);
      ctx.lineTo(8, 9);
      ctx.stroke();

      // Cross-bracing
      ctx.strokeStyle = primary;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(0.4, 3);
      ctx.lineTo(6.6, 3);
      ctx.moveTo(1.5, -3);
      ctx.lineTo(5.5, -3);
      ctx.moveTo(0.4, 3);
      ctx.lineTo(5.5, -3);
      ctx.moveTo(6.6, 3);
      ctx.lineTo(1.5, -3);
      ctx.stroke();

      // Headframe pulley wheel
      ctx.beginPath();
      ctx.arc(3.5, -13, 3.1, 0, Math.PI * 2);
      ctx.fillStyle = light;
      ctx.fill();
      ctx.strokeStyle = dark;
      ctx.lineWidth = 1.1;
      ctx.stroke();
    } else if (tier === 'fabrication') {
      // Sawtooth-roof Fabrication Workshop + Twin Skylights + Smokestack
      ctx.fillStyle = dark;
      ctx.fillRect(6, -13, 3.6, 14);
      ctx.fillStyle = light;
      ctx.fillRect(5.6, -13.5, 4.4, 2);

      // Sawtooth roofline
      ctx.beginPath();
      ctx.moveTo(-11, 9);
      ctx.lineTo(-11, -2);
      ctx.lineTo(-5, -8);
      ctx.lineTo(-5, -2);
      ctx.lineTo(1, -8);
      ctx.lineTo(1, -2);
      ctx.lineTo(7, -8);
      ctx.lineTo(7, 9);
      ctx.closePath();
      ctx.fillStyle = primary;
      ctx.fill();
      ctx.strokeStyle = dark;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Sunlit factory windows
      ctx.fillStyle = isBankrupt ? '#A7AEB5' : '#FFF6DC';
      ctx.fillRect(-8.5, 1.5, 3.5, 4.2);
      ctx.fillRect(-2.5, 1.5, 3.5, 4.2);
      ctx.fillRect(3.2, 1.5, 2.6, 4.2);
    } else if (tier === 'freight') {
      // Freight & Finishing Gantry Crane Depot
      // Wide transfer warehouse
      ctx.fillStyle = primary;
      ctx.fillRect(-10.5, 0, 14, 9);
      ctx.fillStyle = dark;
      ctx.fillRect(-11.5, -2, 16, 2.5);
      // Bay doors
      ctx.fillStyle = '#FFF7E4';
      ctx.fillRect(-8.5, 3.2, 4, 5.8);
      ctx.fillRect(-2.8, 3.2, 4, 5.8);

      // Iconic Gantry Crane Mast & Angled Jib Boom
      ctx.strokeStyle = dark;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(6.5, 9);
      ctx.lineTo(6.5, -10.5);
      ctx.moveTo(6.5, -9.5);
      ctx.lineTo(-6.5, -12.5);
      ctx.lineTo(11.5, -7.5);
      ctx.stroke();

      // Hanging cable & cargo hook
      ctx.strokeStyle = light;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(-4, -11.5);
      ctx.lineTo(-4, -4.5);
      ctx.stroke();
      ctx.fillStyle = dark;
      ctx.fillRect(-5.6, -5, 3.2, 2.5);
    } else {
      // Coastal Retail Port Lighthouse + Timber Pier
      // Timber pier apron
      ctx.fillStyle = '#8C6239';
      ctx.fillRect(-12, 6, 24, 3.2);

      // Lighthouse tapered tower
      ctx.beginPath();
      ctx.moveTo(-5.5, 6);
      ctx.lineTo(-3.4, -10);
      ctx.lineTo(3.4, -10);
      ctx.lineTo(5.5, 6);
      ctx.closePath();
      ctx.fillStyle = '#FFFDF8';
      ctx.fill();
      ctx.strokeStyle = dark;
      ctx.lineWidth = 1.25;
      ctx.stroke();

      // Syndicate color horizontal stripes
      ctx.fillStyle = primary;
      ctx.fillRect(-4.5, -4, 9, 3.6);
      ctx.fillRect(-5, 2, 10, 3.2);

      // Lantern room cupola & warm beacon glow
      ctx.fillStyle = isBankrupt ? '#8B9299' : '#FFD45E';
      ctx.fillRect(-2.8, -13.5, 5.6, 3.5);
      ctx.beginPath();
      ctx.moveTo(-3.8, -13.5);
      ctx.lineTo(0, -17.2);
      ctx.lineTo(3.8, -13.5);
      ctx.closePath();
      ctx.fillStyle = dark;
      ctx.fill();

      if (!isBankrupt) {
        const beamPulse = 0.25 + 0.16 * Math.sin(timeSec * 3.1);
        ctx.beginPath();
        ctx.arc(0, -12, 7.5, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 219, 102, ${beamPulse.toFixed(3)})`;
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private drawStackedCargoBlocks(
    ctx: CanvasRenderingContext2D,
    ox: number,
    oy: number,
    stock: Record<GoodId, number>,
    level: 1 | 2 | 3,
  ): void {
    const cap = level === 1 ? 100 : level === 2 ? 160 : 240;
    const total = stock.raw + stock.modules + stock.goods;
    const isGlut = total > cap * 0.82;

    ctx.save();
    ctx.translate(ox, oy);

    // Subtle loading dock base plate
    if (total === 0) {
      // Stockout: clean empty dashed loading pad (instantly readable!)
      ctx.strokeStyle = 'rgba(130, 118, 98, 0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([2.2, 2.2]);
      ctx.strokeRect(-1, -4, 15, 7);
      ctx.setLineDash([]);
      ctx.restore();
      return;
    }

    if (isGlut) {
      ctx.fillStyle = 'rgba(232, 155, 34, 0.26)';
      ctx.beginPath();
      ctx.ellipse(7, 2, 12, 5.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Draw up to 3 columns (raw, modules, goods) of crisp 2.5D stacked cargo blocks (each block ~8 units)
    let col = 0;
    for (const g of GOOD_IDS) {
      const qty = stock[g];
      if (qty <= 0) continue;
      const blocks = Math.min(7, Math.max(1, Math.ceil(qty / 9)));
      const gc = GOOD_COLORS[g];
      const bx = col * 6.4;
      for (let b = 0; b < blocks; b++) {
        const by = -b * 3.5;
        // Front face
        ctx.fillStyle = gc.fill;
        ctx.fillRect(bx, by - 3, 5.2, 3.2);
        // Sunlit top bevel
        ctx.fillStyle = gc.top;
        ctx.fillRect(bx, by - 4.2, 5.2, 1.4);
        ctx.strokeStyle = gc.stroke;
        ctx.lineWidth = 0.55;
        ctx.strokeRect(bx, by - 4.2, 5.2, 4.4);
      }
      col++;
    }

    ctx.restore();
  }

  private drawSmokeWisps(
    ctx: CanvasRenderingContext2D,
    ox: number,
    oy: number,
    timeSec: number,
    seed: number,
  ): void {
    ctx.save();
    for (let i = 0; i < 4; i++) {
      const p = ((timeSec * 0.65 + i * 0.25 + seed * 0.01) % 1 + 1) % 1;
      const x = ox + Math.sin(p * 5 + i) * 4.5 + p * 6;
      const y = oy - p * 24;
      const r = 2.6 + p * 5.2;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(92, 96, 102, ${((1 - p) * 0.45).toFixed(3)})`;
      ctx.fill();
    }
    ctx.restore();
  }

  private computeRibbons(
    trace: LoadedTrace,
    day: DayRecord,
    hubSnapById: Map<string, DailyHubSnapshot>,
  ): RibbonGeometry[] {
    // Check withheld invoices on this day or recent 6 days
    const recentWithheldPairs = new Set<string>();
    const startIdx = Math.max(0, day.day - 7);
    for (let dIdx = startIdx; dIdx < trace.days.length && trace.days[dIdx].day <= day.day; dIdx++) {
      const rec = trace.days[dIdx];
      for (const ev of rec.events) {
        if (ev.kind === 'invoice_withheld' && ev.firmId && ev.counterparty) {
          recentWithheldPairs.add(`${ev.counterparty}->${ev.firmId}`);
          recentWithheldPairs.add(`${ev.firmId}->${ev.counterparty}`);
        }
      }
    }

    // Check recent SLA breaches (day-2 .. day)
    const breachAgeByContract = new Map<string, number>();
    for (const bb of trace.breachBursts) {
      const age = day.day - bb.day;
      if (age >= 0 && age <= 2) {
        const prev = breachAgeByContract.get(bb.contractId);
        if (prev === undefined || age < prev) {
          breachAgeByContract.set(bb.contractId, age);
        }
      }
    }

    // Pick clean representative hub anchor for (firm, good, role)
    const anchorFor = (firmId: FirmId, good: GoodId, role: 'seller' | 'buyer'): { x: number; y: number } => {
      const desiredTier =
        role === 'seller'
          ? good === 'raw'
            ? 'extraction'
            : good === 'modules'
              ? 'fabrication'
              : 'freight'
          : good === 'raw'
            ? 'fabrication'
            : good === 'modules'
              ? 'freight'
              : 'retail';

      const ownedMatching: InitialHubDef[] = [];
      const ownedAny: InitialHubDef[] = [];
      for (const def of trace.header.initialHubs) {
        const snap = hubSnapById.get(def.id);
        if (snap?.owner === firmId) {
          ownedAny.push(def);
          if (def.tier === desiredTier) ownedMatching.push(def);
        }
      }
      const pool = ownedMatching.length > 0 ? ownedMatching : ownedAny;
      if (pool.length > 0) {
        // Prefer primary hub or average of matching hubs
        const primary = pool.find((h) => h.isPrimary);
        if (primary) return { x: primary.x, y: primary.y };
        return { x: pool[0].x, y: pool[0].y };
      }
      // Fallback to original hub of that firm
      const orig = trace.header.initialHubs.find((h) => h.owner === firmId && h.tier === desiredTier)
        ?? trace.header.initialHubs.find((h) => h.owner === firmId);
      return orig ? { x: orig.x, y: orig.y } : { x: 500, y: 325 };
    };

    // Deduplicate visual clutter: keep up to 1 ribbon per (seller, buyer, good) edge.
    // Only show active contracts OR contracts that actually breached within the last 3 days (never stale dead contracts!).
    const bestByEdge = new Map<string, DailyContractSnapshot>();
    for (const c of day.contracts) {
      const hasRecentBreach = breachAgeByContract.has(c.id);
      if (c.status !== 'active' && !(c.status === 'breached' && hasRecentBreach)) continue;
      const edgeKey = `${c.seller}->${c.buyer}:${c.good}`;
      const existing = bestByEdge.get(edgeKey);
      if (!existing) {
        bestByEdge.set(edgeKey, c);
      } else {
        const cBreach = hasRecentBreach || c.breachCount > existing.breachCount;
        if (cBreach || c.qtyPerWeek > existing.qtyPerWeek) {
          bestByEdge.set(edgeKey, c);
        }
      }
    }

    const ribbons: RibbonGeometry[] = [];
    const pairCount = new Map<string, number>();

    for (const c of bestByEdge.values()) {
      const a = anchorFor(c.seller, c.good, 'seller');
      const b = anchorFor(c.buyer, c.good, 'buyer');
      const pairKey = `${c.seller}->${c.buyer}`;
      const idx = pairCount.get(pairKey) ?? 0;
      pairCount.set(pairKey, idx + 1);

      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      // Graceful overhead arch lifting upward + fanning sideways for multiple ribbons
      const sideSign = idx % 2 === 0 ? 1 : -1;
      const sideAmp = 24 + idx * 18;
      const archLift = Math.min(62, 26 + dist * 0.14);
      const cx = mx + (-dy / dist) * sideAmp * sideSign;
      const cy = my + (dx / dist) * sideAmp * sideSign * 0.35 - archLift;

      const breachAge = breachAgeByContract.get(c.id) ?? null;
      const dayOfWeek = ((day.day - 1) % 7) + 1;
      const expectedRatio = Math.max(0, (dayOfWeek - 2) / 7);
      const deliveredRatio = c.qtyPerWeek > 0 ? c.deliveredThisWeek / c.qtyPerWeek : 1;
      const isLagging =
        recentWithheldPairs.has(pairKey) ||
        (dayOfWeek >= 5 && deliveredRatio < expectedRatio * 0.55) ||
        (c.breachCount > 0 && breachAge === null && c.status === 'active');

      const state: RibbonGeometry['state'] =
        breachAge !== null
          ? 'crimson'
          : isLagging
            ? 'amber'
            : 'gold';

      // Anchor ribbon cleanly at hub perimeter rim so it doesn't obscure hub center architecture
      const startOff = 18;
      const sx1 = a.x + (dx / dist) * startOff;
      const sy1 = a.y + (dy / dist) * startOff - 6;
      const sx2 = b.x - (dx / dist) * startOff;
      const sy2 = b.y - (dy / dist) * startOff - 6;

      ribbons.push({
        contract: c,
        x1: sx1,
        y1: sy1,
        cx,
        cy,
        x2: sx2,
        y2: sy2,
        state,
        breachAge,
      });
    }

    return ribbons;
  }

  private drawContractRibbons(
    ctx: CanvasRenderingContext2D,
    ribbons: RibbonGeometry[],
    opts: RenderOptions,
  ): void {
    for (const r of ribbons) {
      const isSelected = opts.selected?.kind === 'contract' && opts.selected.id === r.contract.id;
      const isHovered = opts.hovered?.kind === 'contract' && opts.hovered.id === r.contract.id;
      const baseWidth = isSelected ? 4.2 : isHovered ? 3.5 : 2.6;

      ctx.save();
      ctx.lineCap = 'round';

      // Soft ground-projected shadow under arched overhead ribbon
      ctx.strokeStyle = 'rgba(44, 38, 28, 0.10)';
      ctx.lineWidth = baseWidth + 1.5;
      drawQuad(ctx, r.x1, r.y1 + 14, r.cx, r.cy + 26, r.x2, r.y2 + 14);

      if (r.state === 'crimson') {
        // SNAPPING CRIMSON RIBBON + CRISP SHOCKWAVE BURST
        const mid = evalQuadBezier(r.x1, r.y1, r.cx, r.cy, r.x2, r.y2, 0.5);
        const snapPulse = (opts.timeSec * 1.4) % 1;

        // Left half of snapped ribbon (0 -> 0.43)
        ctx.strokeStyle = BASIN_PALETTE.ribbonCrimson;
        ctx.lineWidth = baseWidth + 0.8;
        drawQuadSegment(ctx, r.x1, r.y1, r.cx, r.cy, r.x2, r.y2, 0.04, 0.43);

        // Right half of snapped ribbon (0.57 -> 0.96)
        drawQuadSegment(ctx, r.x1, r.y1, r.cx, r.cy, r.x2, r.y2, 0.57, 0.96);

        // Crisp jagged snap spark at center
        ctx.strokeStyle = BASIN_PALETTE.ribbonCrimsonBright;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(mid.x - 8, mid.y - 5);
        ctx.lineTo(mid.x - 2, mid.y + 3);
        ctx.lineTo(mid.x + 2, mid.y - 4);
        ctx.lineTo(mid.x + 8, mid.y + 4);
        ctx.stroke();

        // Concentric crisp shockwave burst rings at snap midpoint
        const ring1R = 8 + snapPulse * 26;
        const ring2R = 4 + ((snapPulse + 0.45) % 1) * 26;
        ctx.beginPath();
        ctx.arc(mid.x, mid.y, ring1R, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(214, 56, 56, ${((1 - snapPulse) * 0.82).toFixed(3)})`;
        ctx.lineWidth = 2.2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(mid.x, mid.y, ring2R, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 118, 117, ${((1 - ((snapPulse + 0.45) % 1)) * 0.65).toFixed(3)})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Tiny crisp crimson breach dot
        ctx.beginPath();
        ctx.arc(mid.x, mid.y, 4.2, 0, Math.PI * 2);
        ctx.fillStyle = '#D63838';
        ctx.fill();
        ctx.strokeStyle = '#FFFDF8';
        ctx.lineWidth = 1.3;
        ctx.stroke();
      } else if (r.state === 'amber') {
        // PULSING AMBER (Net-14 settlement lag / withheld invoice / trailing SLA)
        const pulse = 0.65 + 0.35 * Math.sin(opts.timeSec * 4.4);
        ctx.strokeStyle = `rgba(232, 124, 34, ${(0.28 * pulse).toFixed(3)})`;
        ctx.lineWidth = baseWidth + 4.5;
        drawQuad(ctx, r.x1, r.y1, r.cx, r.cy, r.x2, r.y2);

        ctx.strokeStyle = BASIN_PALETTE.ribbonAmber;
        ctx.lineWidth = baseWidth;
        ctx.setLineDash([8, 5]);
        ctx.lineDashOffset = -opts.timeSec * 18;
        drawQuad(ctx, r.x1, r.y1, r.cx, r.cy, r.x2, r.y2);
        ctx.setLineDash([]);

        // Midpoint amber lag diamond
        const mid = evalQuadBezier(r.x1, r.y1, r.cx, r.cy, r.x2, r.y2, 0.5);
        ctx.fillStyle = BASIN_PALETTE.ribbonAmber;
        ctx.strokeStyle = '#FFFDF8';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(mid.x, mid.y - 4.5);
        ctx.lineTo(mid.x + 4.5, mid.y);
        ctx.lineTo(mid.x, mid.y + 4.5);
        ctx.lineTo(mid.x - 4.5, mid.y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        // SOLID LUMINOUS GOLD (Actively honored SLA contract!)
        ctx.strokeStyle = 'rgba(255, 224, 130, 0.42)';
        ctx.lineWidth = baseWidth + 3.6;
        drawQuad(ctx, r.x1, r.y1, r.cx, r.cy, r.x2, r.y2);

        ctx.strokeStyle = BASIN_PALETTE.ribbonGold;
        ctx.lineWidth = baseWidth;
        drawQuad(ctx, r.x1, r.y1, r.cx, r.cy, r.x2, r.y2);

        // Animated luminous gold delivery bead traveling seller -> buyer
        const beadT = ((opts.timeSec * 0.34 + (r.x1 + r.y1) * 0.001) % 1 + 1) % 1;
        const bead = evalQuadBezier(r.x1, r.y1, r.cx, r.cy, r.x2, r.y2, beadT);
        ctx.beginPath();
        ctx.arc(bead.x, bead.y, 3.1, 0, Math.PI * 2);
        ctx.fillStyle = '#FFF8DC';
        ctx.fill();
        ctx.strokeStyle = '#C98A12';
        ctx.lineWidth = 1;
        ctx.stroke();

        // Tiny gold escrow seal at midpoint if escrow held
        if (r.contract.escrowHeldCents > 0) {
          const mid = evalQuadBezier(r.x1, r.y1, r.cx, r.cy, r.x2, r.y2, 0.5);
          ctx.beginPath();
          ctx.arc(mid.x, mid.y, 3.6, 0, Math.PI * 2);
          ctx.fillStyle = '#E6A922';
          ctx.fill();
          ctx.strokeStyle = '#FFFDF8';
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }
      }

      ctx.restore();
    }
  }

  private drawLabelPill(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    text: string,
    ink: string,
    bg: string,
  ): void {
    ctx.save();
    ctx.font = '700 9.5px "Plus Jakarta Sans", -apple-system, sans-serif';
    const w = ctx.measureText(text).width + 11;
    const h = 15;
    roundRectPath(ctx, x - w * 0.5, y - h * 0.5, w, h, 7.5);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = 'rgba(74, 68, 56, 0.14)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }
}

// ============================================================================
// Pure Geometry Helpers
// ============================================================================

function drawQuad(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.quadraticCurveTo(cx, cy, x2, y2);
  ctx.stroke();
}

function drawQuadSegment(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
  tStart: number,
  tEnd: number,
): void {
  const steps = 14;
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const t = tStart + ((tEnd - tStart) * i) / steps;
    const p = evalQuadBezier(x1, y1, cx, cy, x2, y2, t);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();
}

function evalQuadBezier(
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
  t: number,
): { x: number; y: number } {
  const mt = 1 - t;
  return {
    x: mt * mt * x1 + 2 * mt * t * cx + t * t * x2,
    y: mt * mt * y1 + 2 * mt * t * cy + t * t * y2,
  };
}

function evalQuadTangent(
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
  t: number,
): { x: number; y: number } {
  const mt = 1 - t;
  return {
    x: 2 * mt * (cx - x1) + 2 * t * (x2 - cx),
    y: 2 * mt * (cy - y1) + 2 * t * (y2 - cy),
  };
}

function distToQuadBezier(
  px: number,
  py: number,
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
): number {
  let best = Infinity;
  const steps = 20;
  for (let i = 0; i <= steps; i++) {
    const p = evalQuadBezier(x1, y1, cx, cy, x2, y2, i / steps);
    const d = Math.hypot(px - p.x, py - p.y);
    if (d < best) best = d;
  }
  return best;
}

function sampleSmoothSpline(
  points: Array<{ x: number; y: number }>,
  steps: number,
): Array<{ x: number; y: number }> {
  if (points.length < 2) return points;
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i <= steps; i++) {
    const u = (i / steps) * (points.length - 1);
    const seg = Math.min(points.length - 2, Math.floor(u));
    const t = u - seg;
    const p0 = points[Math.max(0, seg - 1)];
    const p1 = points[seg];
    const p2 = points[seg + 1];
    const p3 = points[Math.min(points.length - 1, seg + 2)];
    out.push({
      x: catmullRom(p0.x, p1.x, p2.x, p3.x, t),
      y: catmullRom(p0.y, p1.y, p2.y, p3.y, t),
    });
  }
  return out;
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function rectOverlapArea(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): number {
  const ox = Math.max(0, Math.min(ax + aw, bx + bw) - Math.max(ax, bx));
  const oy = Math.max(0, Math.min(ay + ah, by + bh) - Math.max(ay, by));
  return ox * oy;
}

function fitCanvasText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, Math.max(1, lo)).trimEnd() + '…';
}
