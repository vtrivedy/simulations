import type {
  CommMessage,
  CrewStateSnapshot,
  LineMeta,
  NodeMeta,
  NodeState,
  OperatorMeta,
  PlantType,
  ReplaySession,
  SelectedEntity,
  TickFrame,
  WeatherCell
} from './types';
import { CREAM, CREAM_EDGE, INK, INK_SOFT, hashString, hexToRgba, mixHex, thermalColor } from './theme';
import { buildTerrain, type TerrainResult } from './terrain';
import {
  drawBattery,
  drawCloud,
  drawGasPlant,
  drawHospital,
  drawHouse,
  drawHydro,
  drawPeaker,
  drawPylon,
  drawSailboat,
  drawSolar,
  drawSteam,
  drawTruck,
  drawWind,
  drawWrench,
  roundRectPath,
  shadowEllipse,
  type PlantDrawState
} from './sprites';

export interface OverlayOptions {
  showWeather: boolean;
  showRoads: boolean;
  showLabels: boolean;
  showTerritories: boolean;
  showBubbles: boolean;
}

export interface HoverResult {
  entity: SelectedEntity;
  screenX: number;
  screenY: number;
  html: string;
}

export interface InterpFrame {
  next: TickFrame | null;
  alpha: number;
}

interface Pt {
  x: number;
  y: number;
}

interface LineGeom {
  meta: LineMeta;
  a: Pt;
  b: Pt;
  c: Pt;
  len: number;
}

interface Callout {
  text: string;
  x: number;
  y: number;
  born: number;
  color: string;
  bg: string;
}

type Badge = { x: number; y: number; kind: 'fault' | 'shed' | 'repair' | 'relay'; text: string };

const FONT_UI = '"Nunito", "Inter", system-ui, sans-serif';
const FONT_MONO = '"JetBrains Mono", ui-monospace, Menlo, monospace';

function bez(a: Pt, c: Pt, b: Pt, t: number): Pt {
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function pr(i: number, salt: number): number {
  const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function shortNodeName(node: NodeMeta, op: OperatorMeta | undefined): string {
  let name = node.name;
  if (op && name.startsWith(op.name + ' ') && name.length > op.name.length + 1) {
    name = name.slice(op.name.length + 1);
  }
  return name.length > 22 ? name.slice(0, 21) + '…' : name;
}

export class GridCanvasRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private width = 1;
  private height = 1;
  private dpr = 1;

  public panX = 0;
  public panY = 0;
  public zoom = 1;

  private terrain: TerrainResult | null = null;
  private lastSizeChange = 0;
  private lastW = 0;
  private lastH = 0;

  private nodeWorld = new Map<string, Pt>();
  private lineGeoms: LineGeom[] = [];
  private crewWorldPos = new Map<string, Pt>();
  private unit = 1;

  private lastFrame: TickFrame | null = null;
  private callouts: Callout[] = [];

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
    const nextZoom = clamp(this.zoom * factor, 0.7, 3.2);
    const ratio = nextZoom / this.zoom;
    this.panX = screenX - (screenX - this.panX) * ratio;
    this.panY = screenY - (screenY - this.panY) * ratio;
    this.zoom = nextZoom;
  }

  /** Map-space margins that leave room for the floating HUD (top status pill, bottom dock). */
  private worldPos(nx: number, ny: number): Pt {
    const L = 72;
    const R = 72;
    const T = 124;
    const B = 150;
    const uw = Math.max(160, this.width - L - R);
    const uh = Math.max(160, this.height - T - B);
    return { x: L + nx * uw, y: T + ny * uh };
  }

  private toScreen(p: Pt): Pt {
    return { x: p.x * this.zoom + this.panX, y: p.y * this.zoom + this.panY };
  }

  private toWorldFromScreen(sx: number, sy: number): Pt {
    return { x: (sx - this.panX) / this.zoom, y: (sy - this.panY) / this.zoom };
  }

  // -------------------------------------------------------------------------
  // Geometry cache
  // -------------------------------------------------------------------------

  private buildGeometry(session: ReplaySession): void {
    this.unit = clamp(Math.min(this.width, this.height) / 760, 0.8, 1.3);
    this.nodeWorld.clear();
    for (const n of session.nodes) this.nodeWorld.set(n.id, this.worldPos(n.x, n.y));

    this.lineGeoms = [];
    for (const l of session.lines) {
      const a = this.nodeWorld.get(l.from);
      const b = this.nodeWorld.get(l.to);
      if (!a || !b) continue;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const nx = -(b.y - a.y) / (len || 1);
      const ny = (b.x - a.x) / (len || 1);
      const sign = hashString(l.id) % 2 === 0 ? 1 : -1;
      const bend = l.isIntertie ? len * 0.07 * sign : 0;
      this.lineGeoms.push({
        meta: l,
        a,
        b,
        c: { x: (a.x + b.x) / 2 + nx * bend, y: (a.y + b.y) / 2 + ny * bend },
        len
      });
    }
  }

  private roadOffset(from: string, to: string): Pt {
    const a = this.nodeWorld.get(from);
    const b = this.nodeWorld.get(to);
    if (!a || !b) return { x: 0, y: 0 };
    const flip = from > to;
    const ax = flip ? b.x : a.x;
    const ay = flip ? b.y : a.y;
    const bx = flip ? a.x : b.x;
    const by = flip ? a.y : b.y;
    const len = Math.hypot(bx - ax, by - ay) || 1;
    return { x: (-(by - ay) / len) * 8 * this.unit, y: ((bx - ax) / len) * 8 * this.unit };
  }

  private ensureTerrain(session: ReplaySession, now: number): void {
    const key = `${session.id}|${Math.round(this.width)}x${Math.round(this.height)}`;
    if (this.width !== this.lastW || this.height !== this.lastH) {
      this.lastSizeChange = now;
      this.lastW = this.width;
      this.lastH = this.height;
    }
    if (this.terrain && this.terrain.key === key) return;
    // while the layout is animating (drawer open/close) keep the stale bitmap, rebuild once it settles
    if (this.terrain && this.terrain.key.startsWith(session.id + '|') && now - this.lastSizeChange < 180) return;
    this.buildGeometry(session);
    const segments: Array<[number, number, number, number]> = [];
    for (const g of this.lineGeoms) segments.push([g.a.x, g.a.y, g.b.x, g.b.y]);
    for (const r of session.roads) {
      const a = this.nodeWorld.get(r.from);
      const b = this.nodeWorld.get(r.to);
      if (a && b) segments.push([a.x, a.y, b.x, b.y]);
    }
    this.terrain = buildTerrain({
      session,
      w: Math.round(this.width),
      h: Math.round(this.height),
      dpr: this.dpr,
      nodePos: new Map(this.nodeWorld),
      segments
    });
  }

  // -------------------------------------------------------------------------
  // Main render
  // -------------------------------------------------------------------------

  public render(
    session: ReplaySession,
    frame: TickFrame,
    overlays: OverlayOptions,
    selected: SelectedEntity,
    t: number,
    interp?: InterpFrame
  ): void {
    this.resize();
    this.ensureTerrain(session, t);
    this.buildGeometry(session);
    const ctx = this.ctx;
    const u = this.unit;
    const opMap = new Map<string, OperatorMeta>(session.operators.map((o) => [o.id, o]));
    const next = interp?.next ?? null;
    const alpha = interp?.alpha ?? 0;

    this.detectCallouts(session, frame, t);

    // ---- background + terrain (camera applied) ----
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = '#285f80';
    ctx.fillRect(0, 0, this.width, this.height);

    ctx.setTransform(this.dpr * this.zoom, 0, 0, this.dpr * this.zoom, this.dpr * this.panX, this.dpr * this.panY);
    if (this.terrain) {
      ctx.drawImage(this.terrain.canvas, 0, 0, this.terrain.w, this.terrain.h);
      this.drawWaterLife(ctx, t, u);
    }

    const weather = this.interpWeather(frame, next, alpha);
    if (overlays.showWeather) this.drawWeatherGround(ctx, weather, t);

    if (overlays.showRoads) this.drawRoads(ctx, session, frame);

    this.drawLines(ctx, frame, overlays, selected, t);

    const badges: Badge[] = [];
    const sorted = session.nodes.slice().sort((a, b) => (this.nodeWorld.get(a.id)?.y ?? 0) - (this.nodeWorld.get(b.id)?.y ?? 0));
    for (const node of sorted) {
      const p = this.nodeWorld.get(node.id);
      if (!p) continue;
      this.drawSite(ctx, node, frame.nodes[node.id], opMap.get(node.operatorId), p, selected, frame, overlays, t, badges);
    }

    this.drawCrews(ctx, frame, next, alpha, opMap, selected, t);

    const chipRects = overlays.showTerritories
      ? this.drawRegionChips(ctx, session, frame)
      : new Map<string, { x: number; y: number; w: number; h: number }>();

    if (overlays.showWeather) this.drawWeatherCanopy(ctx, weather, t, u, chipRects);

    // screen-space grading (blackout / emergency) sits under the labels so banners stay readable
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.drawGrading(ctx, frame, t);
    ctx.setTransform(this.dpr * this.zoom, 0, 0, this.dpr * this.zoom, this.dpr * this.panX, this.dpr * this.panY);

    if (overlays.showTerritories) {
      // Redraw region chips crisply above grading & weather clouds
      this.drawRegionChips(ctx, session, frame, chipRects);
    }

    this.drawBadges(ctx, badges, t, u);

    if (overlays.showBubbles) this.drawBubbles(ctx, session, frame, opMap, chipRects, u);

    this.drawCallouts(ctx, t, u);

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  // -------------------------------------------------------------------------
  // Water life
  // -------------------------------------------------------------------------

  private drawWaterLife(ctx: CanvasRenderingContext2D, t: number, u: number): void {
    if (!this.terrain) return;
    const spots = this.terrain.waterSpots;
    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i];
      const a = 0.5 + 0.5 * Math.sin(t * 0.0011 + s.phase * 3);
      if (a < 0.15) continue;
      ctx.strokeStyle = `rgba(255,255,255,${0.32 * a})`;
      ctx.lineWidth = 1.1;
      const x = s.x + Math.sin(t * 0.0004 + s.phase) * 3;
      ctx.beginPath();
      ctx.moveTo(x - 5 * u, s.y);
      ctx.quadraticCurveTo(x - 2.5 * u, s.y - 2 * u, x, s.y);
      ctx.quadraticCurveTo(x + 2.5 * u, s.y + 2 * u, x + 5 * u, s.y);
      ctx.stroke();
    }
    ctx.restore();
    const nb = Math.min(5, Math.floor(spots.length / 12));
    for (let i = 0; i < nb; i++) {
      const s = spots[(i * 11 + 3) % spots.length];
      const drift = ((t * 0.006 * (0.5 + (i % 3) * 0.3) + s.phase * 40) % 80) - 40;
      drawSailboat(ctx, s.x + drift * 0.6, s.y + Math.sin((drift + i) * 0.05) * 4, u * 0.95, t, s.phase);
    }
  }

  // -------------------------------------------------------------------------
  // Roads & lines
  // -------------------------------------------------------------------------

  private activeRoadKeys(frame: TickFrame): Set<string> {
    const set = new Set<string>();
    for (const c of frame.crews) {
      if (c.state === 'en_route' || c.state === 'returning') {
        set.add(`${c.fromNodeId}|${c.toNodeId}`);
        set.add(`${c.toNodeId}|${c.fromNodeId}`);
      }
    }
    return set;
  }

  private drawRoads(ctx: CanvasRenderingContext2D, session: ReplaySession, frame: TickFrame): void {
    const active = this.activeRoadKeys(frame);
    const u = this.unit;
    ctx.save();
    ctx.lineCap = 'round';
    for (const road of session.roads) {
      const a = this.nodeWorld.get(road.from);
      const b = this.nodeWorld.get(road.to);
      if (!a || !b) continue;
      const off = this.roadOffset(road.from, road.to);
      const ax = a.x + off.x;
      const ay = a.y + off.y;
      const bx = b.x + off.x;
      const by = b.y + off.y;
      const isActive = active.has(`${road.from}|${road.to}`);
      ctx.strokeStyle = 'rgba(120, 100, 70, 0.28)';
      ctx.lineWidth = 7.2 * u;
      ctx.beginPath();
      ctx.moveTo(ax, ay + 1.2);
      ctx.lineTo(bx, by + 1.2);
      ctx.stroke();
      ctx.strokeStyle = isActive ? '#f6e7b4' : '#ece2c8';
      ctx.lineWidth = 5.6 * u;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.strokeStyle = isActive ? 'rgba(224, 160, 40, 0.85)' : 'rgba(150, 128, 92, 0.55)';
      ctx.lineWidth = 0.9;
      ctx.setLineDash([3.5, 4]);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  private drawLines(
    ctx: CanvasRenderingContext2D,
    frame: TickFrame,
    overlays: OverlayOptions,
    selected: SelectedEntity,
    t: number
  ): void {
    const u = this.unit;
    const tSec = t * 0.001;
    const labels: Array<{ g: LineGeom; txt: string; crit: boolean; color: string; sel: boolean }> = [];

    for (const g of this.lineGeoms) {
      const st = frame.lines[g.meta.id];
      const flow = st?.flowMw ?? 0;
      const pct = st?.thermalPct ?? 0;
      const tripped = st?.tripped ?? false;
      const sel = selected?.kind === 'line' && selected.id === g.meta.id;
      const color = thermalColor(pct);
      const crit = pct >= 92;
      const width = (g.meta.isIntertie ? 4.4 : 3.2) * u;

      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(40, 30, 20, 0.2)';
      ctx.lineWidth = width + 2;
      ctx.beginPath();
      ctx.moveTo(g.a.x, g.a.y + 3.5);
      ctx.quadraticCurveTo(g.c.x, g.c.y + 3.5, g.b.x, g.b.y + 3.5);
      ctx.stroke();

      if (tripped) {
        ctx.strokeStyle = 'rgba(95, 84, 72, 0.75)';
        ctx.lineWidth = width;
        ctx.setLineDash([5 * u, 6 * u]);
        ctx.beginPath();
        ctx.moveTo(g.a.x, g.a.y);
        ctx.quadraticCurveTo(g.c.x, g.c.y, g.b.x, g.b.y);
        ctx.stroke();
        ctx.setLineDash([]);
        const m = bez(g.a, g.c, g.b, 0.5);
        const k = Math.floor(t / 110);
        ctx.strokeStyle = `rgba(255, 214, 90, ${0.55 + 0.45 * pr(k, 1)})`;
        ctx.lineWidth = 1.5;
        for (let i = 0; i < 3; i++) {
          const ang = pr(k + i, 2) * Math.PI * 2;
          const rr = (4 + pr(k + i, 3) * 6) * u;
          ctx.beginPath();
          ctx.moveTo(m.x, m.y);
          ctx.lineTo(m.x + Math.cos(ang) * rr, m.y + Math.sin(ang) * rr);
          ctx.stroke();
        }
        ctx.restore();
        labels.push({ g, txt: '', crit: true, color: '#ef5448', sel });
        continue;
      }

      ctx.strokeStyle = hexToRgba(color, crit ? 0.34 + 0.2 * Math.sin(t * 0.012) : 0.22);
      ctx.lineWidth = width + 7 * u;
      ctx.beginPath();
      ctx.moveTo(g.a.x, g.a.y);
      ctx.quadraticCurveTo(g.c.x, g.c.y, g.b.x, g.b.y);
      ctx.stroke();
      ctx.strokeStyle = sel ? '#ffffff' : 'rgba(255, 252, 240, 0.9)';
      ctx.lineWidth = width + 2.2;
      ctx.beginPath();
      ctx.moveTo(g.a.x, g.a.y);
      ctx.quadraticCurveTo(g.c.x, g.c.y, g.b.x, g.b.y);
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(g.a.x, g.a.y);
      ctx.quadraticCurveTo(g.c.x, g.c.y, g.b.x, g.b.y);
      ctx.stroke();

      if (g.meta.isIntertie && g.len > 150 * u) {
        for (const tt of [0.3, 0.7]) {
          const p = bez(g.a, g.c, g.b, tt);
          drawPylon(ctx, p.x, p.y + 4 * u, u * 0.62);
        }
      }

      const absFlow = Math.abs(flow);
      if (absFlow > 1) {
        const load = clamp(pct / 100, 0, 1.4);
        const count = clamp(Math.floor(g.len / (34 * u)), 2, 10);
        const speed = 0.1 + Math.min(0.55, (absFlow / Math.max(20, g.meta.capacityMw)) * 0.9);
        const dir = flow >= 0 ? 1 : -1;
        for (let i = 0; i < count; i++) {
          let p = (i / count + tSec * speed * dir) % 1;
          if (p < 0) p += 1;
          const pt = bez(g.a, g.c, g.b, p);
          const rr = (3.2 + load * 3.2) * u;
          const grad = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, rr * 2.2);
          grad.addColorStop(0, 'rgba(255,255,255,0.95)');
          grad.addColorStop(0.32, hexToRgba(color, 0.9));
          grad.addColorStop(1, hexToRgba(color, 0));
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, rr * 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (crit) {
        const k = Math.floor(t / 90);
        ctx.strokeStyle = 'rgba(255, 244, 170, 0.95)';
        ctx.lineWidth = 1.3;
        for (let i = 0; i < 3; i++) {
          const tt = 0.15 + pr(k + i * 7, 4) * 0.7;
          const p = bez(g.a, g.c, g.b, tt);
          ctx.beginPath();
          let x = p.x;
          let y = p.y;
          ctx.moveTo(x, y);
          for (let s = 0; s < 3; s++) {
            x += (pr(k + i + s, 5) - 0.5) * 12 * u;
            y += (pr(k + i + s, 6) - 0.5) * 12 * u;
            ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
      }
      ctx.restore();

      if (overlays.showLabels && (g.meta.isIntertie || pct >= 75 || sel)) {
        labels.push({ g, txt: `${Math.round(absFlow)} MW · ${Math.round(pct)}%`, crit, color, sel });
      }
    }

    for (const lb of labels) {
      const pos = this.pickLineLabelPos(lb.g);
      if (!lb.sel && pos.clearance < 3) continue;
      ctx.save();
      if (lb.txt === '') {
        ctx.font = `800 ${9 * u}px ${FONT_UI}`;
        const tw = ctx.measureText('⚠ TRIPPED').width + 14 * u;
        ctx.fillStyle = '#fff1ee';
        ctx.strokeStyle = '#ef5448';
        ctx.lineWidth = 1.4;
        roundRectPath(ctx, pos.x - tw / 2, pos.y - 8 * u, tw, 16 * u, 8 * u);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#c93a30';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('⚠ TRIPPED', pos.x, pos.y + 0.5);
      } else {
        ctx.font = `700 ${9 * u}px ${FONT_MONO}`;
        const tw = ctx.measureText(lb.txt).width + 12 * u;
        ctx.fillStyle = 'rgba(251, 244, 228, 0.94)';
        ctx.strokeStyle = lb.crit ? '#ef5448' : hexToRgba(lb.color, 0.9);
        ctx.lineWidth = lb.crit ? 1.6 : 1.2;
        roundRectPath(ctx, pos.x - tw / 2, pos.y - 8 * u, tw, 16 * u, 8 * u);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = lb.crit ? '#c93a30' : INK;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lb.txt, pos.x, pos.y + 0.5);
      }
      ctx.restore();
    }
  }

  private pickLineLabelPos(g: LineGeom): Pt & { clearance: number } {
    const u = this.unit;
    const ts = [0.5, 0.42, 0.58, 0.35, 0.65, 0.28, 0.72];
    let best: Pt & { clearance: number } = { ...bez(g.a, g.c, g.b, 0.5), clearance: -Infinity };
    let bestScore = -Infinity;
    for (const tt of ts) {
      const p = bez(g.a, g.c, g.b, tt);
      let clearance = Infinity;
      for (const np of this.nodeWorld.values()) {
        const dBody = Math.hypot(p.x - np.x, (p.y - np.y) * 1.25) - 36 * u;
        const dx = Math.max(0, Math.abs(p.x - np.x) - 52 * u - 28 * u);
        const dy = Math.max(0, Math.max(np.y + 14 * u - p.y, p.y - (np.y + 52 * u)) - 8 * u);
        clearance = Math.min(clearance, dBody, Math.hypot(dx, dy));
      }
      const score = Math.min(clearance, 14) - Math.abs(tt - 0.5) * 6;
      if (score > bestScore) {
        bestScore = score;
        best = { ...p, clearance };
      }
    }
    return best;
  }

  // -------------------------------------------------------------------------
  // Sites (substations / plants / hospitals / towns)
  // -------------------------------------------------------------------------

  private drawSite(
    ctx: CanvasRenderingContext2D,
    node: NodeMeta,
    st: NodeState | undefined,
    op: OperatorMeta | undefined,
    p: Pt,
    selected: SelectedEntity,
    frame: TickFrame,
    overlays: OverlayOptions,
    t: number,
    badges: Badge[]
  ): void {
    const u = this.unit;
    const s = u;
    const color = op?.color ?? '#2f7fc1';
    const blackout = frame.stability === 'blackout';
    const faulted = st?.faulted ?? false;
    const dark = blackout || (st ? !st.online && !faulted : false);
    const isSel = selected?.kind === 'node' && selected.id === node.id;

    type PlantInfo = { type: PlantType; ratio: number; soc?: number; charging: boolean; status: string; idx: number };
    const plants: PlantInfo[] = [];
    const stPlants = st?.plants;
    const socFallback = st?.batterySocPct !== undefined ? st.batterySocPct / 100 : undefined;
    const aggRatio = clamp((st?.generationMw ?? 0) / Math.max(1, node.capacityMw), 0, 1);
    if (stPlants && stPlants.length > 0) {
      stPlants.forEach((pl, i) => {
        plants.push({
          type: pl.type,
          ratio: pl.capacityMw > 0 ? clamp(pl.outputMw / pl.capacityMw, 0, 1) : 0,
          soc: pl.socPct !== undefined ? pl.socPct / 100 : undefined,
          charging: pl.outputMw < -0.5,
          status: pl.status,
          idx: i
        });
      });
    } else if (node.plants && node.plants.length > 0) {
      node.plants.forEach((pl, i) => plants.push({ type: pl.type, ratio: aggRatio, soc: socFallback, charging: false, status: 'online', idx: i }));
    } else if (node.plantType) {
      plants.push({ type: node.plantType, ratio: aggRatio, soc: socFallback, charging: false, status: 'online', idx: 0 });
    }

    const isHospital = node.isCritical === true;
    const items = plants.length + (isHospital ? 1 : 0);
    const padRx = (items >= 3 ? 40 : items === 2 ? 36 : 28) * s;
    const padRy = padRx * 0.56;

    // --- pad ---
    ctx.save();
    shadowEllipse(ctx, p.x + 4 * s, p.y + padRy * 0.35 + 4 * s, padRx + 2, padRy + 1, 0.22);
    ctx.fillStyle = faulted ? '#e8c9c0' : mixHex(color, [255, 252, 240], 0.82);
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, padRx, padRy, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = faulted ? '#c2564a' : mixHex(color, [255, 255, 255], 0.2);
    ctx.lineWidth = 2.4 * s;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, padRx - 3.5 * s, padRy - 2.2 * s, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    if (st?.repairProgressPct !== undefined && st.repairProgressPct > 0) {
      ctx.save();
      ctx.strokeStyle = '#1aa7c4';
      ctx.lineWidth = 3.4 * s;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, padRx + 6 * s, padRy + 4 * s, 0, -Math.PI / 2, -Math.PI / 2 + (st.repairProgressPct / 100) * Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // --- standing order protection relay flash ring ---
    const relayHit = frame.relayTriggersAtTick?.find((rt) => rt.substationId === node.id);
    if (relayHit) {
      const wave = (t * 0.0025) % 1;
      ctx.save();
      ctx.strokeStyle = `rgba(31, 168, 152, ${0.9 - wave * 0.6})`;
      ctx.lineWidth = 3.4 * s;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, padRx + (5 + wave * 18) * s, padRy + (3 + wave * 11) * s, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(244, 194, 66, 0.9)';
      ctx.lineWidth = 2.4 * s;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, padRx + 5 * s, padRy + 3 * s, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (isSel) {
      ctx.save();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, padRx + 9 * s, padRy + 6 * s, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (node.kind === 'hub') drawPylon(ctx, p.x + padRx - 4 * s, p.y - 1 * s, s * 0.95);

    type Slot = { dx: number; dy: number };
    const layouts: Record<number, Slot[]> = {
      1: [{ dx: 0, dy: 5 }],
      2: [
        { dx: -11, dy: 7 },
        { dx: 11, dy: 7 }
      ],
      3: [
        { dx: 0, dy: -7 },
        { dx: -16, dy: 9 },
        { dx: 16, dy: 9 }
      ],
      4: [
        { dx: -9, dy: -7 },
        { dx: 11, dy: -7 },
        { dx: -17, dy: 10 },
        { dx: 17, dy: 10 }
      ]
    };
    const slots = layouts[Math.max(1, Math.min(4, items))] ?? layouts[1];
    const draws: Array<{ y: number; fn: () => void }> = [];
    let slotIdx = 0;

    if (isHospital) {
      const sl = items === 1 ? { dx: 0, dy: 6 } : slots[0];
      const x = p.x + sl.dx * s;
      const y = p.y + sl.dy * s;
      const shed = (st?.shedMw ?? 0) > 0.5;
      draws.push({ y, fn: () => drawHospital(ctx, x, y, s * (items === 1 ? 1.05 : 0.8), t, shed, dark) });
      slotIdx = 1;
    }

    for (const pl of plants) {
      const sl = slots[Math.min(slotIdx, slots.length - 1)];
      slotIdx++;
      const x = p.x + sl.dx * s;
      const y = p.y + sl.dy * s;
      const pf = pl.status === 'faulted' || pl.status === 'repairing';
      const ds: PlantDrawState = { ratio: pl.ratio, soc: pl.soc, charging: pl.charging, faulted: faulted || pf, dark };
      const sc = s * (items >= 3 ? 0.78 : items === 2 ? 0.9 : 1.05);
      const seed = (hashString(node.id) % 100) / 100 + pl.idx * 0.31;
      draws.push({
        y,
        fn: () => {
          switch (pl.type) {
            case 'solar':
              drawSolar(ctx, x, y, sc, t, ds);
              break;
            case 'gas':
              drawGasPlant(ctx, x, y, sc, t, ds, seed);
              break;
            case 'battery':
              drawBattery(ctx, x, y, sc, t, ds);
              break;
            case 'peaker':
              drawPeaker(ctx, x, y, sc, t, ds, seed);
              break;
            case 'wind':
              drawWind(ctx, x, y, sc, t, ds);
              break;
            case 'hydro':
              drawHydro(ctx, x, y, sc, t, ds);
              break;
          }
        }
      });
    }

    if (items === 0) {
      const houseCount = clamp(2 + Math.floor((st?.demandMw ?? node.baseDemandMw) / 30), 2, 4);
      const spots = [
        { dx: -13, dy: 3 },
        { dx: 2, dy: -4 },
        { dx: 14, dy: 4 },
        { dx: -2, dy: 8 }
      ];
      for (let i = 0; i < houseCount; i++) {
        const x = p.x + spots[i].dx * s;
        const y = p.y + spots[i].dy * s;
        const tone = hashString(node.id) + i;
        draws.push({ y, fn: () => drawHouse(ctx, x, y, s * 1.15, tone, !dark) });
      }
    }

    draws.sort((a, b) => a.y - b.y);
    for (const d of draws) d.fn();

    if (faulted) {
      drawSteam(ctx, p.x - 4 * s, p.y - 10 * s, s * 1.2, t, 0.9, (hashString(node.id) % 50) / 50, '60,50,48');
    }

    if (overlays.showLabels && st) {
      const name = shortNodeName(node, op);
      const stat =
        st.batterySocPct !== undefined
          ? `${Math.round(st.generationMw)}↑ ${Math.round(st.demandMw)}↓ · ${Math.round(st.batterySocPct)}%`
          : `${Math.round(st.generationMw)}↑ ${Math.round(st.demandMw)}↓`;
      ctx.save();
      ctx.font = `800 ${10 * u}px ${FONT_UI}`;
      const w1 = ctx.measureText(name).width;
      ctx.font = `600 ${8.6 * u}px ${FONT_MONO}`;
      const w2 = ctx.measureText(stat).width;
      const cw = Math.max(w1, w2) + 14 * u;
      const ch = 25 * u;
      const cx = p.x - cw / 2;
      const cy = p.y + padRy + 7 * u;
      ctx.fillStyle = 'rgba(251, 244, 228, 0.93)';
      ctx.strokeStyle = CREAM_EDGE;
      ctx.lineWidth = 1;
      roundRectPath(ctx, cx, cy, cw, ch, 7 * u);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = INK;
      ctx.font = `800 ${10 * u}px ${FONT_UI}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(name, p.x, cy + 8.2 * u);
      ctx.fillStyle = INK_SOFT;
      ctx.font = `600 ${8.6 * u}px ${FONT_MONO}`;
      ctx.fillText(stat, p.x, cy + 18.2 * u);
      ctx.restore();
    }

    const topY = p.y - padRy - 18 * s;
    const pickBadgeSpot = (): Pt => {
      const candidates: Pt[] = [
        { x: p.x + padRx * 0.45, y: topY },
        { x: p.x - padRx * 0.55, y: topY },
        { x: p.x + padRx + 28 * s, y: p.y - 6 * s },
        { x: p.x - padRx - 28 * s, y: p.y - 6 * s }
      ];
      let best = candidates[0];
      let bestClear = -Infinity;
      for (const cand of candidates) {
        let minD = Infinity;
        for (const [otherId, np] of this.nodeWorld) {
          if (otherId === node.id) continue;
          // Distance to other node body AND other node's caption box (below np)
          const dBody = Math.hypot(cand.x - np.x, (cand.y - np.y) * 1.2) - 34 * s;
          const capDx = Math.max(0, Math.abs(cand.x - np.x) - 56 * s);
          const capDy = Math.max(0, Math.max(np.y + 18 * s - cand.y, cand.y - (np.y + 52 * s)));
          const dCap = Math.hypot(capDx, capDy) - 10 * s;
          minD = Math.min(minD, dBody, dCap);
        }
        if (minD > bestClear) {
          bestClear = minD;
          best = cand;
        }
      }
      return best;
    };
    if (relayHit) {
      const bp = pickBadgeSpot();
      const mwTxt = relayHit.appliedMw > 0 ? ` ${Math.round(relayHit.appliedMw)} MW` : '';
      badges.push({
        x: bp.x,
        y: bp.y,
        kind: 'relay',
        text: `RELAY${mwTxt}`
      });
    } else if (faulted) {
      const bp = pickBadgeSpot();
      const repairing = st?.repairProgressPct !== undefined;
      badges.push({ x: bp.x, y: bp.y, kind: repairing ? 'repair' : 'fault', text: repairing ? `REPAIR ${st?.repairProgressPct}%` : 'FAULT' });
    } else if (st && st.shedMw > 1 && !blackout) {
      const bp = pickBadgeSpot();
      badges.push({ x: bp.x, y: bp.y, kind: 'shed', text: `-${Math.round(st.shedMw)} MW` });
    }
  }

  private drawBadges(ctx: CanvasRenderingContext2D, badges: Badge[], t: number, u: number): void {
    for (const b of badges) {
      const bob = Math.sin(t * 0.006 + b.x) * 1.6;
      ctx.save();
      ctx.font = `800 ${9 * u}px ${FONT_UI}`;
      const tw = ctx.measureText(b.text).width + 24 * u;
      const x = b.x - tw / 2;
      const y = b.y - 8 * u + bob;
      const bg =
        b.kind === 'fault'
          ? '#ef5448'
          : b.kind === 'repair'
            ? '#1aa7c4'
            : b.kind === 'relay'
              ? '#1f8f78'
              : '#f2a63b';
      ctx.fillStyle = 'rgba(40,30,20,0.2)';
      roundRectPath(ctx, x, y + 2.5, tw, 17 * u, 8.5 * u);
      ctx.fill();
      ctx.fillStyle = bg;
      roundRectPath(ctx, x, y, tw, 17 * u, 8.5 * u);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.text, x + 19 * u, y + 8.8 * u);
      const ix = x + 10 * u;
      const iy = y + 8.6 * u;
      if (b.kind === 'repair') {
        drawWrench(ctx, ix, iy, u * 0.75, -0.6);
      } else if (b.kind === 'fault') {
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.moveTo(ix, iy - 5.2 * u);
        ctx.lineTo(ix + 5 * u, iy + 4 * u);
        ctx.lineTo(ix - 5 * u, iy + 4 * u);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = bg;
        ctx.fillRect(ix - 0.6 * u, iy - 2.4 * u, 1.2 * u, 3.4 * u);
        ctx.fillRect(ix - 0.6 * u, iy + 1.8 * u, 1.2 * u, 1.2 * u);
      } else {
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.moveTo(ix + 1.4 * u, iy - 5 * u);
        ctx.lineTo(ix - 3 * u, iy + 0.6 * u);
        ctx.lineTo(ix - 0.2 * u, iy + 0.6 * u);
        ctx.lineTo(ix - 1.4 * u, iy + 5 * u);
        ctx.lineTo(ix + 3 * u, iy - 0.8 * u);
        ctx.lineTo(ix + 0.2 * u, iy - 0.8 * u);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // -------------------------------------------------------------------------
  // Crews
  // -------------------------------------------------------------------------

  private crewWorld(c: CrewStateSnapshot, next: CrewStateSnapshot | undefined, alpha: number): { p: Pt; heading: number; moving: boolean } {
    const u = this.unit;
    let nx = c.x;
    let ny = c.y;
    if (next && next.x !== undefined && next.y !== undefined && nx !== undefined && ny !== undefined && c.state !== 'idle') {
      nx = lerp(nx, next.x, alpha);
      ny = lerp(ny, next.y, alpha);
    }
    const a = this.nodeWorld.get(c.fromNodeId);
    const b = this.nodeWorld.get(c.toNodeId);
    const moving = c.state === 'en_route' || c.state === 'returning';
    let p: Pt;
    if (nx !== undefined && ny !== undefined) p = this.worldPos(nx, ny);
    else if (a && b) p = { x: lerp(a.x, b.x, c.progress), y: lerp(a.y, b.y, c.progress) };
    else p = a ?? { x: this.width / 2, y: this.height / 2 };

    let heading = 0;
    if (moving && a && b && (a.x !== b.x || a.y !== b.y)) {
      heading = Math.atan2(b.y - a.y, b.x - a.x);
      const off = this.roadOffset(c.fromNodeId, c.toNodeId);
      p = { x: p.x + off.x, y: p.y + off.y };
    } else if (c.state === 'repairing') {
      p = { x: p.x - 36 * u, y: p.y + 14 * u };
    } else {
      p = { x: p.x + 34 * u, y: p.y + 13 * u };
    }
    return { p, heading, moving };
  }

  private drawCrews(
    ctx: CanvasRenderingContext2D,
    frame: TickFrame,
    next: TickFrame | null,
    alpha: number,
    opMap: Map<string, OperatorMeta>,
    selected: SelectedEntity,
    t: number
  ): void {
    this.crewWorldPos.clear();
    const u = this.unit;
    for (const c of frame.crews) {
      const nc = next?.crews.find((x) => x.id === c.id);
      const { p, heading, moving } = this.crewWorld(c, nc, alpha);
      this.crewWorldPos.set(c.id, p);
      const op = opMap.get(c.operatorId);
      const color = op?.color ?? '#2f7fc1';
      const active = c.state !== 'idle';
      const isSel = selected?.kind === 'crew' && selected.id === c.id;

      if (moving && c.targetNodeId) {
        const target = this.nodeWorld.get(c.targetNodeId);
        if (target) {
          ctx.save();
          ctx.strokeStyle = c.isMutualAid ? 'rgba(47,158,107,0.7)' : 'rgba(224,150,30,0.65)';
          ctx.lineWidth = 2.2;
          ctx.setLineDash([2, 6]);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(target.x, target.y);
          ctx.stroke();
          ctx.restore();
        }
      }
      if (isSel) {
        ctx.save();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 17 * u, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      drawTruck(ctx, p.x, p.y, heading, u * 0.95, t, color, active, c.isMutualAid && active);

      if (active) {
        const short = c.name.replace(/^CREW-/, '');
        const tag = `${short}${c.etaTicks > 0 ? ` · ${c.etaTicks}t` : ''}`;
        ctx.save();
        ctx.font = `800 ${8.6 * u}px ${FONT_UI}`;
        const tw = ctx.measureText(tag).width + 12 * u;
        ctx.fillStyle = c.isMutualAid ? '#e2f4ea' : 'rgba(251,244,228,0.95)';
        ctx.strokeStyle = c.isMutualAid ? '#2f9e6b' : color;
        ctx.lineWidth = 1.2;
        roundRectPath(ctx, p.x - tw / 2, p.y - 25 * u, tw, 14 * u, 7 * u);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = INK;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, p.x, p.y - 17.8 * u);
        ctx.restore();
      }
    }
  }

  // -------------------------------------------------------------------------
  // Region banners
  // -------------------------------------------------------------------------

  private regionAnchor(session: ReplaySession, op: OperatorMeta): { cx: number; top: number; bottom: number; belowSide: boolean } | null {
    const pts = session.nodes
      .filter((n) => n.operatorId === op.id)
      .map((n) => this.nodeWorld.get(n.id))
      .filter((p): p is Pt => Boolean(p));
    if (pts.length === 0) return null;
    const cx = pts.reduce((a, p) => a + p.x, 0) / pts.length;
    const top = Math.min(...pts.map((p) => p.y));
    const bottom = Math.max(...pts.map((p) => p.y));
    const cy = pts.reduce((a, p) => a + p.y, 0) / pts.length;
    return { cx, top, bottom, belowSide: cy > this.height * 0.62 };
  }

  private drawRegionChips(
    ctx: CanvasRenderingContext2D,
    session: ReplaySession,
    frame: TickFrame,
    precomputed?: Map<string, { x: number; y: number; w: number; h: number }>
  ): Map<string, { x: number; y: number; w: number; h: number }> {
    const rects = precomputed ?? new Map<string, { x: number; y: number; w: number; h: number }>();
    const u = this.unit;
    for (const op of session.operators) {
      const m = frame.operators[op.id];
      const anchor = this.regionAnchor(session, op);
      if (!m || !anchor) continue;
      const w = 156 * u;
      const h = 38 * u;
      let x = anchor.cx - w / 2;
      let y = anchor.belowSide ? anchor.bottom + 54 * u : anchor.top - 78 * u;

      if (precomputed && precomputed.has(op.id)) {
        const r = precomputed.get(op.id)!;
        x = r.x;
        y = r.y;
      } else {
        // Check if default header collides with another region's node body or bottom caption (e.g. Central Hub vs North Valley Hub)
        const opNodeIds = new Set(session.nodes.filter((n) => n.operatorId === op.id).map((n) => n.id));
        const clearanceOf = (cx0: number, cy0: number): number => {
          let minD = Infinity;
          for (const [nid, np] of this.nodeWorld) {
            if (opNodeIds.has(nid)) continue;
            // Caption sits roughly [np.x - 46u .. np.x + 46u, np.y + 18u .. np.y + 52u]
            const dx = Math.max(0, Math.max(np.x - 48 * u - (cx0 + w), cx0 - (np.x + 48 * u)));
            const dy = Math.max(0, Math.max(np.y - 24 * u - (cy0 + h), cy0 - (np.y + 54 * u)));
            minD = Math.min(minD, Math.hypot(dx, dy));
          }
          return minD;
        };
        if (clearanceOf(x, y) < 12 * u) {
          const alts: Array<[number, number]> = [
            [anchor.cx - w - 38 * u, anchor.top - 22 * u],
            [anchor.cx + 38 * u, anchor.top - 22 * u],
            [x, y + 20 * u]
          ];
          let bestX = x;
          let bestY = y;
          let bestC = clearanceOf(x, y);
          for (const [ax, ay] of alts) {
            const c = clearanceOf(ax, ay);
            if (c > bestC) {
              bestC = c;
              bestX = ax;
              bestY = ay;
            }
          }
          x = bestX;
          y = bestY;
        }
      }

      ctx.save();
      ctx.fillStyle = 'rgba(40, 30, 20, 0.2)';
      roundRectPath(ctx, x, y + 3, w, h, 11 * u);
      ctx.fill();
      ctx.fillStyle = CREAM;
      ctx.strokeStyle = op.color;
      ctx.lineWidth = 2;
      roundRectPath(ctx, x, y, w, h, 11 * u);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = op.color;
      roundRectPath(ctx, x + 6 * u, y + 7 * u, 4.5 * u, h - 14 * u, 2.2 * u);
      ctx.fill();

      const rep = frame.reputation?.find((r) => r.operatorId === op.id);
      const opRelays = frame.standingOrders?.filter((so) => so.operatorId === op.id) ?? [];
      const relayFiredNow = Boolean(frame.relayTriggersAtTick?.some((rt) => rt.operatorId === op.id));
      ctx.font = `800 ${11 * u}px ${FONT_UI}`;
      ctx.fillStyle = INK;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const nm = op.name.length > 15 ? op.name.slice(0, 14) + '…' : op.name;
      ctx.fillText(nm, x + 16 * u, y + 12.5 * u);
      if (opRelays.length > 0) {
        const badgeText = `🛡${opRelays.length}`;
        ctx.font = `800 ${8.4 * u}px ${FONT_UI}`;
        const rightOffset = rep ? 34 * u : 48 * u;
        ctx.fillStyle = relayFiredNow ? '#1f8f78' : '#2f7fc1';
        ctx.textAlign = 'right';
        ctx.fillText(badgeText, x + w - rightOffset, y + 12.5 * u);
      }
      if (rep) {
        const pct = Math.round(rep.reliabilityScore * 100);
        ctx.font = `800 ${8.6 * u}px ${FONT_UI}`;
        ctx.fillStyle = pct >= 85 ? '#2f9e6b' : pct >= 60 ? '#c98a10' : '#d4453c';
        ctx.textAlign = 'right';
        ctx.fillText(`★${pct}`, x + w - 9 * u, y + 12.5 * u);
      } else {
        const net = Math.round(m.netExportMw);
        ctx.font = `700 ${8.4 * u}px ${FONT_MONO}`;
        ctx.fillStyle = net >= 0 ? '#2f9e6b' : '#c98a10';
        ctx.textAlign = 'right';
        ctx.fillText(`${net >= 0 ? '+' : ''}${net} MW`, x + w - 9 * u, y + 12.5 * u);
      }
      const bx = x + 16 * u;
      const by = y + 24 * u;
      const bw = w - 26 * u;
      const maxRef = Math.max(m.generationMw, m.demandMw, 40);
      ctx.fillStyle = 'rgba(120, 100, 70, 0.18)';
      roundRectPath(ctx, bx, by, bw, 6 * u, 3 * u);
      ctx.fill();
      ctx.fillStyle = op.color;
      roundRectPath(ctx, bx, by, Math.max(4, (Math.min(m.generationMw, maxRef) / maxRef) * bw), 6 * u, 3 * u);
      ctx.fill();
      const dx = bx + (Math.min(m.demandMw, maxRef) / maxRef) * bw;
      ctx.fillStyle = INK;
      ctx.fillRect(dx - 1, by - 2.5 * u, 2, 11 * u);
      ctx.restore();
      rects.set(op.id, { x, y, w, h });
    }
    return rects;
  }

  // -------------------------------------------------------------------------
  // Speech bubbles
  // -------------------------------------------------------------------------

  private wrapText(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
    const clean = text.replace(/\s+/g, ' ').trim();
    const words = clean.split(' ');
    const lines: string[] = [];
    let cur = '';
    let used = 0;
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const test = cur ? `${cur} ${w}` : w;
      if (ctx.measureText(test).width > maxW && cur) {
        lines.push(cur);
        cur = w;
        if (lines.length === maxLines) {
          used = i;
          break;
        }
      } else cur = test;
      used = i + 1;
    }
    if (lines.length < maxLines && cur) lines.push(cur);
    if (used < words.length && lines.length > 0) {
      let last = lines[lines.length - 1];
      while (last.length > 3 && ctx.measureText(last + '…').width > maxW) last = last.slice(0, -1);
      lines[lines.length - 1] = last.replace(/[ ,.;:]+$/, '') + '…';
    }
    return lines;
  }

  private drawBubbles(
    ctx: CanvasRenderingContext2D,
    session: ReplaySession,
    frame: TickFrame,
    opMap: Map<string, OperatorMeta>,
    chipRects: Map<string, { x: number; y: number; w: number; h: number }>,
    u: number
  ): void {
    const live: Array<{ msg: CommMessage; age: number }> = [];
    for (const m of session.allComms) {
      const age = frame.tick - m.tick;
      if (age >= 0 && age <= 10) live.push({ msg: m, age });
    }
    if (live.length === 0) return;
    const bySender = new Map<string, { msg: CommMessage; age: number }>();
    for (const item of live.slice().reverse()) {
      const cur = bySender.get(item.msg.fromId);
      if (!cur || (cur.msg.channel === 'dm' && item.msg.channel === 'public')) bySender.set(item.msg.fromId, item);
    }
    const placed: Array<{ x: number; y: number; w: number; h: number }> = [];
    const bubbleW = 176 * u;
    const MAX_ON_MAP_BUBBLES = 2;

    // Prioritize outer-rim & most-recent speakers (DMs/alerts first) so center-spine buildings stay clear
    const candidates = Array.from(bySender.entries())
      .map(([fromId, item]) => {
        const op = opMap.get(fromId);
        const anchor = op ? this.regionAnchor(session, op) : null;
        const centerDist = anchor ? Math.abs(anchor.cx - this.width * 0.5) / Math.max(1, this.width) : 0;
        const urgency =
          (item.msg.channel === 'dm' ? 3 : 0) +
          (/fault|trip|blackout|emergency|shed|aid/i.test(item.msg.text) ? 2 : 0) +
          centerDist * 4 -
          item.age * 0.4;
        return { fromId, item, op, anchor, urgency };
      })
      .filter((c) => c.op && c.anchor)
      .sort((a, b) => b.urgency - a.urgency);

    for (const cand of candidates) {
      if (placed.length >= MAX_ON_MAP_BUBBLES) break;
      const { item, op, anchor } = cand;
      if (!op || !anchor) continue;
      const chip = chipRects.get(op.id);
      const fade = item.age <= 7 ? 1 : clamp(1 - (item.age - 7) / 3.2, 0, 1);
      if (fade <= 0) continue;
      const isDm = item.msg.channel === 'dm';

      ctx.save();
      ctx.font = `700 ${10.6 * u}px ${FONT_UI}`;
      const lines = this.wrapText(ctx, item.msg.text, bubbleW - 18 * u, 3);
      const lh = 13 * u;
      const bh = lines.length * lh + 24 * u;
      const toOp = item.msg.toId ? opMap.get(item.msg.toId) : undefined;

      let bx = clamp(anchor.cx - bubbleW / 2, 8, Math.max(8, this.width / this.zoom - bubbleW - 8));
      let by = chip && !anchor.belowSide ? chip.y - bh - 12 * u : anchor.top - bh - 54 * u;
      let tailDir: 'bottom' | 'left' = 'bottom';
      if (by < 108 && chip) {
        bx = clamp(chip.x + chip.w + 12 * u, 8, Math.max(8, this.width / this.zoom - bubbleW - 8));
        by = Math.max(106, chip.y - 4 * u);
        tailDir = 'left';
      }
      // Skip if this bubble would still overlap an already-placed bubble or cover another region's node
      const collides = (rx: number, ry: number): boolean => {
        if (placed.some((r) => rx < r.x + r.w + 8 && rx + bubbleW > r.x - 8 && ry < r.y + r.h + 8 && ry + bh > r.y - 8)) {
          return true;
        }
        for (const n of session.nodes) {
          const np = this.nodeWorld.get(n.id);
          if (!np) continue;
          if (rx < np.x + 30 * u && rx + bubbleW > np.x - 30 * u && ry < np.y + 20 * u && ry + bh > np.y - 24 * u) {
            return true;
          }
        }
        return false;
      };
      if (collides(bx, by)) {
        // Try docking in open water beside the region chip before skipping
        const sideRight = chip ? clamp(chip.x + chip.w + 12 * u, 8, Math.max(8, this.width / this.zoom - bubbleW - 8)) : bx;
        const sideLeft = chip ? clamp(chip.x - bubbleW - 12 * u, 8, Math.max(8, this.width / this.zoom - bubbleW - 8)) : bx;
        const sideY = Math.max(106, (chip?.y ?? by) - 6 * u);
        if (!collides(sideRight, sideY)) {
          bx = sideRight;
          by = sideY;
          tailDir = 'left';
        } else if (!collides(sideLeft, sideY)) {
          bx = sideLeft;
          by = sideY;
          tailDir = 'bottom';
        } else {
          ctx.restore();
          continue;
        }
      }
      by = Math.max(106, by);
      placed.push({ x: bx, y: by, w: bubbleW, h: bh });

      const fillCol = isDm ? '#f1ebfb' : '#fffaf0';
      const strokeCol = isDm ? '#8a5cc7' : op.color;
      ctx.globalAlpha = fade;
      ctx.fillStyle = 'rgba(40,30,20,0.22)';
      roundRectPath(ctx, bx, by + 3, bubbleW, bh, 12 * u);
      ctx.fill();
      ctx.fillStyle = fillCol;
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = 2;
      if (isDm) ctx.setLineDash([5, 3]);
      roundRectPath(ctx, bx, by, bubbleW, bh, 12 * u);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      if (tailDir === 'left') {
        const ty = clamp(chip ? chip.y + chip.h / 2 : by + 18 * u, by + 14 * u, by + bh - 14 * u);
        ctx.fillStyle = fillCol;
        ctx.beginPath();
        ctx.moveTo(bx + 0.5, ty - 6 * u);
        ctx.lineTo(bx - 9 * u, ty);
        ctx.lineTo(bx + 0.5, ty + 6 * u);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(bx, ty - 6 * u);
        ctx.lineTo(bx - 9 * u, ty);
        ctx.lineTo(bx, ty + 6 * u);
        ctx.stroke();
        ctx.fillStyle = fillCol;
        ctx.fillRect(bx - 1, ty - 5 * u, 4, 10 * u);
      } else {
        const tx = clamp(anchor.cx, bx + 16 * u, bx + bubbleW - 16 * u);
        ctx.fillStyle = fillCol;
        ctx.beginPath();
        ctx.moveTo(tx - 7 * u, by + bh - 0.5);
        ctx.lineTo(tx, by + bh + 9 * u);
        ctx.lineTo(tx + 7 * u, by + bh - 0.5);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(tx - 7 * u, by + bh);
        ctx.lineTo(tx, by + bh + 9 * u);
        ctx.lineTo(tx + 7 * u, by + bh);
        ctx.stroke();
        ctx.fillStyle = fillCol;
        ctx.fillRect(tx - 6 * u, by + bh - 2.5, 12 * u, 4);
      }

      ctx.fillStyle = op.color;
      ctx.font = `800 ${8.6 * u}px ${FONT_UI}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const head = isDm ? `🔒 ${op.callsign} → ${toOp?.callsign ?? item.msg.toId ?? ''}` : `📻 ${op.callsign} · radio`;
      ctx.fillText(head, bx + 9 * u, by + 9.5 * u);
      ctx.fillStyle = INK;
      ctx.font = `700 ${10.6 * u}px ${FONT_UI}`;
      lines.forEach((ln, i) => ctx.fillText(ln, bx + 9 * u, by + 21.5 * u + i * lh));
      ctx.restore();
    }
  }

  // -------------------------------------------------------------------------
  // Callouts
  // -------------------------------------------------------------------------

  private detectCallouts(session: ReplaySession, frame: TickFrame, t: number): void {
    const prev = this.lastFrame;
    this.lastFrame = frame;
    if (!prev || prev === frame) return;
    if (frame.tick !== prev.tick + 1) {
      this.callouts = [];
      return;
    }
    let batchIdx = 0;
    const add = (text: string, p: Pt | undefined, color: string, bg: string) => {
      if (!p || this.callouts.length > 16) return;
      this.callouts.push({ text, x: p.x + ((batchIdx % 2) * 18 - 9), y: p.y - 40 - batchIdx * 22, born: t, color, bg });
      batchIdx++;
    };
    for (const rt of frame.relayTriggersAtTick ?? []) {
      const p = rt.substationId ? this.nodeWorld.get(rt.substationId) : undefined;
      const mwTxt = rt.appliedMw > 0 ? ` ${Math.round(rt.appliedMw)} MW` : '';
      add(`🛡 RELAY ${rt.orderId}${mwTxt}`, p, '#146b59', '#d8f5ec');
    }
    for (const tr of frame.tradesAtTick) {
      const sellerNode = session.nodes.find((n) => n.operatorId === tr.sellerId);
      const total = Math.round(tr.totalCredits || tr.mw * tr.pricePerMwh);
      if (total > 0) add(`+${total} CR`, sellerNode ? this.nodeWorld.get(sellerNode.id) : undefined, '#1d7a4d', '#e3f5ea');
    }
    for (const n of session.nodes) {
      const a = frame.nodes[n.id];
      const b = prev.nodes[n.id];
      if (!a || !b) continue;
      const p = this.nodeWorld.get(n.id);
      if (a.shedMw > 1.5 && b.shedMw < 1) add(`⚡ SHED ${Math.round(a.shedMw)} MW`, p, '#a55f08', '#fff0d6');
      if (a.faulted && !b.faulted) add('⚠ FAULT', p, '#b52f26', '#ffe4e0');
      if (!a.faulted && b.faulted) add('✔ REPAIRED', p, '#1d7a4d', '#e3f5ea');
    }
    for (const g of this.lineGeoms) {
      const a = frame.lines[g.meta.id];
      const b = prev.lines[g.meta.id];
      if (a?.tripped && b && !b.tripped) add('⚠ TRIP', bez(g.a, g.c, g.b, 0.5), '#b52f26', '#ffe4e0');
    }
  }

  private drawCallouts(ctx: CanvasRenderingContext2D, t: number, u: number): void {
    const life = 2400;
    this.callouts = this.callouts.filter((c) => t - c.born < life);
    for (const c of this.callouts) {
      const k = (t - c.born) / life;
      const rise = k * 38 * u;
      const a = k < 0.12 ? k / 0.12 : k > 0.7 ? 1 - (k - 0.7) / 0.3 : 1;
      const pop = k < 0.12 ? 0.8 + 0.2 * (k / 0.12) : 1;
      ctx.save();
      ctx.globalAlpha = clamp(a, 0, 1);
      ctx.translate(c.x, c.y - rise);
      ctx.scale(pop, pop);
      ctx.font = `800 ${11 * u}px ${FONT_UI}`;
      const tw = ctx.measureText(c.text).width + 16 * u;
      ctx.fillStyle = 'rgba(40,30,20,0.2)';
      roundRectPath(ctx, -tw / 2, -9 * u + 2.5, tw, 20 * u, 10 * u);
      ctx.fill();
      ctx.fillStyle = c.bg;
      ctx.strokeStyle = c.color;
      ctx.lineWidth = 1.6;
      roundRectPath(ctx, -tw / 2, -9 * u, tw, 20 * u, 10 * u);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = c.color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(c.text, 0, 1.5 * u);
      ctx.restore();
    }
  }

  // -------------------------------------------------------------------------
  // Weather
  // -------------------------------------------------------------------------

  private interpWeather(frame: TickFrame, next: TickFrame | null, alpha: number): WeatherCell[] {
    if (!next || alpha <= 0) return frame.weather;
    return frame.weather.map((w) => {
      const nw = next.weather.find((x) => x.id === w.id);
      if (!nw) return w;
      return {
        ...w,
        x: lerp(w.x, nw.x, alpha),
        y: lerp(w.y, nw.y, alpha),
        radius: lerp(w.radius, nw.radius, alpha),
        intensity: lerp(w.intensity, nw.intensity, alpha)
      };
    });
  }

  private weatherGeom(w: WeatherCell): { c: Pt; rad: number } {
    return { c: this.worldPos(w.x, w.y), rad: w.radius * Math.min(this.width, this.height) * 0.95 };
  }

  private drawWeatherGround(ctx: CanvasRenderingContext2D, cells: WeatherCell[], t: number): void {
    for (const w of cells) {
      const { c, rad } = this.weatherGeom(w);
      const heat = w.kind === 'heatwave';
      const grad = ctx.createRadialGradient(c.x, c.y, rad * 0.1, c.x, c.y, rad * 1.05);
      if (heat) {
        grad.addColorStop(0, `rgba(255, 190, 70, ${0.34 * w.intensity})`);
        grad.addColorStop(0.7, `rgba(255, 160, 60, ${0.16 * w.intensity})`);
        grad.addColorStop(1, 'rgba(255, 160, 60, 0)');
      } else if (w.kind === 'ice') {
        grad.addColorStop(0, `rgba(150, 110, 60, ${0.3 * w.intensity})`);
        grad.addColorStop(1, 'rgba(150, 110, 60, 0)');
      } else {
        grad.addColorStop(0, `rgba(20, 38, 70, ${0.34 * w.intensity})`);
        grad.addColorStop(0.7, `rgba(25, 45, 80, ${0.18 * w.intensity})`);
        grad.addColorStop(1, 'rgba(25, 45, 80, 0)');
      }
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(c.x, c.y, rad * 1.05, 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.strokeStyle = heat ? 'rgba(255,200,90,0.5)' : 'rgba(210,225,245,0.45)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([7, 7]);
      ctx.lineDashOffset = -t * 0.012;
      ctx.beginPath();
      ctx.arc(c.x, c.y, rad * 0.86, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawWeatherCanopy(
    ctx: CanvasRenderingContext2D,
    cells: WeatherCell[],
    t: number,
    u: number,
    chipRects: Map<string, { x: number; y: number; w: number; h: number }>
  ): void {
    for (const w of cells) {
      const { c, rad } = this.weatherGeom(w);
      const heat = w.kind === 'heatwave';
      const fuel = w.kind === 'ice';
      const rdr = Math.min(1, 0.45 + w.intensity * 0.55);

      if (heat) {
        ctx.save();
        ctx.strokeStyle = `rgba(255, 224, 140, ${0.5 * rdr})`;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        for (let i = 0; i < 9; i++) {
          const ang = (i / 9) * Math.PI * 2 + 0.4;
          const rr = rad * (0.25 + pr(i, 8) * 0.55);
          const bx = c.x + Math.cos(ang) * rr;
          const by = c.y + Math.sin(ang) * rr * 0.8;
          const ph = (t * 0.0005 + pr(i, 9)) % 1;
          ctx.beginPath();
          for (let k = 0; k <= 8; k++) {
            const yy = by - k * 4.2 * u - ph * 10;
            const xx = bx + Math.sin(k * 0.9 + t * 0.003 + i) * 3 * u;
            if (k === 0) ctx.moveTo(xx, yy);
            else ctx.lineTo(xx, yy);
          }
          ctx.stroke();
        }
        const sx = c.x + rad * 0.66;
        const sy = c.y - rad * 0.62;
        const pulse = 1 + 0.06 * Math.sin(t * 0.004);
        ctx.fillStyle = `rgba(255, 214, 90, ${0.95 * rdr})`;
        ctx.beginPath();
        ctx.arc(sx, sy, 13 * u * pulse, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(255, 190, 60, ${0.9 * rdr})`;
        ctx.lineWidth = 2.4;
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2 + t * 0.0004;
          const r2 = (23 + 3 * Math.sin(t * 0.005 + i)) * u;
          ctx.beginPath();
          ctx.moveTo(sx + Math.cos(a) * 17 * u, sy + Math.sin(a) * 17 * u);
          ctx.lineTo(sx + Math.cos(a) * r2, sy + Math.sin(a) * r2);
          ctx.stroke();
        }
        ctx.restore();
      } else {
        const tone = fuel ? 'haze' : 'storm';
        const count = 4;
        for (let i = 0; i < count; i++) {
          const ang = i * 1.7 + t * 0.00006;
          const rr = rad * (0.22 + (i % 3) * 0.17);
          const cx = c.x + Math.cos(ang) * rr;
          const cy = c.y - rad * 0.4 + Math.sin(ang) * rr * 0.45;
          drawCloud(ctx, cx, cy, rad * (0.21 + (i % 2) * 0.05), tone, 0.52 * rdr);
        }
        if (!fuel) {
          ctx.save();
          ctx.strokeStyle = `rgba(214, 232, 252, ${0.7 * rdr})`;
          ctx.lineWidth = 1.5;
          ctx.lineCap = 'round';
          const n = Math.floor(30 + 40 * w.intensity);
          for (let i = 0; i < n; i++) {
            const gx = c.x + (pr(i, 11) - 0.5) * rad * 1.5;
            const gy0 = c.y - rad * 0.28 + pr(i, 12) * rad * 0.2;
            const fall = (t * 0.28 + pr(i, 13) * 400) % (rad * 0.95);
            const x = gx - fall * 0.16;
            const y = gy0 + fall;
            if ((x - c.x) ** 2 + (y - c.y) ** 2 > (rad * 0.95) ** 2) continue;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x - 2.6, y + 8 * u);
            ctx.stroke();
          }
          ctx.restore();
          const bucket = Math.floor(t / 1800);
          const ph = t % 1800;
          if (w.intensity > 0.55 && pr(bucket, hashString(w.id) % 50) > 0.45 && ph < 160) {
            const lx = c.x + (pr(bucket, 21) - 0.5) * rad;
            ctx.save();
            ctx.strokeStyle = `rgba(255, 252, 200, ${1 - ph / 160})`;
            ctx.lineWidth = 2.4;
            ctx.shadowColor = 'rgba(255, 245, 160, 0.9)';
            ctx.shadowBlur = 14;
            ctx.beginPath();
            let x = lx;
            let y = c.y - rad * 0.3;
            ctx.moveTo(x, y);
            for (let k = 0; k < 6; k++) {
              x += (pr(bucket + k, 22) - 0.5) * 22 * u;
              y += (rad * 0.62) / 6;
              ctx.lineTo(x, y);
            }
            ctx.stroke();
            ctx.restore();
          }
        }
      }

      ctx.save();
      ctx.font = `800 ${10 * u}px ${FONT_UI}`;
      const label = w.label;
      const tw = ctx.measureText(label).width + 22 * u;
      const th = 20 * u;

      // Pick the weather banner position around the cell perimeter with highest clearance from nodes & region chips
      const isSouthCell = w.y > 0.56 || /south/i.test(label);
      const pillCandidates: Array<[number, number]> = isSouthCell
        ? [
            [c.x - rad * 0.92 - tw * 0.35, c.y + rad * 0.42],
            [c.x + rad * 0.55, c.y + rad * 0.48],
            [c.x - rad * 0.92 - tw * 0.2, c.y - rad * 0.1],
            [c.x - tw / 2, c.y + rad * 0.85]
          ]
        : [
            [c.x - tw / 2, c.y - rad * (heat ? 0.9 : 0.74) - 12 * u],
            [c.x + rad * 0.42, c.y - rad * 0.65],
            [c.x - rad * 0.42 - tw, c.y - rad * 0.65],
            [c.x - tw / 2, c.y + rad * 0.72]
          ];

      const maxW = Math.max(120, this.width / this.zoom - tw - 12);
      const maxH = Math.max(160, this.height / this.zoom - 150);
      let lx = clamp(pillCandidates[0][0], 12, maxW);
      let ly = clamp(pillCandidates[0][1], 106, maxH);
      let bestClear = -Infinity;
      for (const [cx0, cy0] of pillCandidates) {
        const px = clamp(cx0, 12, maxW);
        const py = clamp(cy0, 106, maxH);
        let minD = Infinity;
        for (const np of this.nodeWorld.values()) {
          const dx = Math.max(0, Math.max(np.x - 42 * u - (px + tw), px - (np.x + 42 * u)));
          const dy = Math.max(0, Math.max(np.y - 26 * u - (py + th), py - (np.y + 48 * u)));
          minD = Math.min(minD, Math.hypot(dx, dy));
        }
        for (const cr of chipRects.values()) {
          const dx = Math.max(0, Math.max(cr.x - (px + tw), px - (cr.x + cr.w)));
          const dy = Math.max(0, Math.max(cr.y - (py + th), py - (cr.y + cr.h)));
          minD = Math.min(minD, Math.hypot(dx, dy));
        }
        if (minD > bestClear) {
          bestClear = minD;
          lx = px;
          ly = py;
        }
      }

      ctx.fillStyle = 'rgba(40,30,20,0.2)';
      roundRectPath(ctx, lx, ly + 2.5, tw, th, 10 * u);
      ctx.fill();
      ctx.fillStyle = heat ? '#fff0cf' : fuel ? '#f6e8cf' : '#e9f0fa';
      ctx.strokeStyle = heat ? '#e0961e' : fuel ? '#a5742f' : '#5b7aa6';
      ctx.lineWidth = 1.6;
      roundRectPath(ctx, lx, ly, tw, th, 10 * u);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = heat ? '#8a5200' : fuel ? '#6e4a16' : '#2f4a73';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, lx + tw / 2, ly + th / 2 + 0.5);
      ctx.restore();
    }
  }

  // -------------------------------------------------------------------------
  // Screen-space grading (blackout / emergency)
  // -------------------------------------------------------------------------

  private drawGrading(ctx: CanvasRenderingContext2D, frame: TickFrame, t: number): void {
    const cx = this.width / 2;
    const cy = this.height / 2;
    if (frame.stability === 'blackout') {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = '#6a7794';
      ctx.fillRect(0, 0, this.width, this.height);
      ctx.restore();
      const grad = ctx.createRadialGradient(cx, cy, Math.min(this.width, this.height) * 0.3, cx, cy, Math.max(this.width, this.height) * 0.75);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, 'rgba(120, 20, 20, 0.38)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, this.width, this.height);
    } else if (frame.stability === 'emergency') {
      const pulse = 0.5 + 0.5 * Math.sin(t * 0.005);
      const grad = ctx.createRadialGradient(cx, cy, Math.min(this.width, this.height) * 0.42, cx, cy, Math.max(this.width, this.height) * 0.75);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, `rgba(239, 84, 72, ${0.12 + pulse * 0.14})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, this.width, this.height);
    }
  }

  // -------------------------------------------------------------------------
  // Hit-testing
  // -------------------------------------------------------------------------

  public hitTest(screenX: number, screenY: number, session: ReplaySession, frame: TickFrame): HoverResult | null {
    const z = this.zoom;
    const u = this.unit;
    for (const crew of frame.crews) {
      const wp = this.crewWorldPos.get(crew.id);
      if (!wp) continue;
      const sp = this.toScreen(wp);
      if (Math.hypot(screenX - sp.x, screenY - sp.y) <= 15 * u * z) {
        return {
          entity: { kind: 'crew', id: crew.id },
          screenX,
          screenY,
          html: `<div><strong>${crew.name}</strong> · ${crew.state.replace('_', ' ')}${crew.isMutualAid ? ' · <span style="color:#1d7a4d">mutual aid</span>' : ''}</div>`
        };
      }
    }
    for (const node of session.nodes) {
      const wp = this.nodeWorld.get(node.id);
      if (!wp) continue;
      const sp = this.toScreen({ x: wp.x, y: wp.y - 6 * u });
      if (Math.abs(screenX - sp.x) <= 40 * u * z && Math.abs(screenY - sp.y) <= 28 * u * z) {
        const st = frame.nodes[node.id];
        return {
          entity: { kind: 'node', id: node.id },
          screenX,
          screenY,
          html: `<div><strong>${node.name}</strong><div class="tt-sub">Gen ${st?.generationMw ?? 0} MW · Load ${st?.demandMw ?? 0} MW${st?.faulted ? ' · <span style="color:#b52f26">FAULTED</span>' : ''}</div></div>`
        };
      }
    }
    let best: LineGeom | null = null;
    let bestD = 11;
    const wpt = this.toWorldFromScreen(screenX, screenY);
    for (const g of this.lineGeoms) {
      for (let i = 0; i <= 24; i++) {
        const p = bez(g.a, g.c, g.b, i / 24);
        const d = Math.hypot(wpt.x - p.x, wpt.y - p.y) * z;
        if (d < bestD) {
          bestD = d;
          best = g;
        }
      }
    }
    if (best) {
      const st = frame.lines[best.meta.id];
      return {
        entity: { kind: 'line', id: best.meta.id },
        screenX,
        screenY,
        html: `<div><strong>${best.meta.id}</strong><div class="tt-sub">${st?.tripped ? '<span style="color:#b52f26">TRIPPED</span>' : `Flow ${Math.abs(st?.flowMw ?? 0)} / ${best.meta.capacityMw} MW (${st?.thermalPct ?? 0}%)`}</div></div>`
      };
    }
    return null;
  }
}
