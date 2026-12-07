/**
 * Minecraft-style 3D Isometric Voxel & Tactical 2D Broadcast Renderer
 * for 4-Team Sky Siege (30x30 floating sky arena, `skysiege.v1`).
 */

import {
  formatModelName,
  isAttackHitEvent,
  isBedDestroyedEvent,
  isBedShieldBrokenEvent,
  isBombEvent,
  isFinalKillEvent,
  isTileBreakEvent,
} from './replay-loader';
import {
  MAP_SIZE,
  TEAM_DARK_HEX,
  TEAM_HEX,
  TEAM_LIGHT_HEX,
  TEAM_NAMES,
  type BedSnapshot,
  type CameraMode,
  type FogPerspective,
  type GoldPadSnapshot,
  type LoadedReplay,
  type PlayerSnapshot,
  type ReplayFrame,
  type SeatId,
  type TeamId,
  type TileKind,
  type ViewerOverlays,
} from './types';

export interface RenderParams {
  replay: LoadedReplay;
  frameFloat: number;
  timeSec: number;
  cameraMode: CameraMode;
  autoCam: boolean;
  perspective: FogPerspective;
  selectedSeat: SeatId;
  overlays: ViewerOverlays;
}

interface Cloud {
  x: number;
  y: number;
  w: number;
  h: number;
  speed: number;
  alpha: number;
}

interface PlayerHitbox {
  seatId: SeatId;
  sx: number;
  sy: number;
  r: number;
}

interface IsoMetrics {
  cx: number;
  cy: number;
  tw: number; // half tile width
  th: number; // half tile height
  bh: number; // standard voxel block height
}

interface Grid2DMetrics {
  ox: number;
  oy: number;
  cell: number;
}

const ARENA_CENTER = (MAP_SIZE - 1) / 2; // 14.5

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u;
}

function easeInOutQuad(t: number): number {
  const c = clamp(t, 0, 1);
  return c < 0.5 ? 2 * c * c : 1 - Math.pow(-2 * c + 2, 2) / 2;
}

function tileHash(x: number, z: number): number {
  let h = (x * 374761393 + z * 668265263) ^ 0x5bf03635;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

// 5x5 Home islands: (2..6, 2..6), (23..27, 2..6), (23..27, 23..27), (2..6, 23..27)
// Inner 3x3 warm sandstone courtyard surrounded by crisp Minecraft grass border!
function isIslandInnerCourtyard(x: number, z: number, tile: TileKind): boolean {
  if (tile === 'island_0') return x >= 3 && x <= 5 && z >= 3 && z <= 5;
  if (tile === 'island_1') return x >= 24 && x <= 26 && z >= 3 && z <= 5;
  if (tile === 'island_2') return x >= 24 && x <= 26 && z >= 24 && z <= 26;
  if (tile === 'island_3') return x >= 3 && x <= 5 && z >= 24 && z <= 26;
  return false;
}

function teamForPerspective(p: FogPerspective): TeamId | null {
  if (p === 'red') return 0;
  if (p === 'blue') return 1;
  if (p === 'green') return 2;
  if (p === 'yellow') return 3;
  return null;
}

export class SkySiegeRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  private cssW = 1280;
  private cssH = 720;
  private dpr = 1;

  // User camera pan/zoom
  private userZoom = 1;
  private userPanX = 0;
  private userPanY = 0;

  // Auto-cam smoothed state
  private autoFocusX = ARENA_CENTER;
  private autoFocusZ = ARENA_CENTER;
  private autoZoom = 1.0;

  private playerHitboxes: PlayerHitbox[] = [];

  private readonly clouds: Cloud[] = [
    { x: 0.08, y: 0.14, w: 120, h: 24, speed: 0.0045, alpha: 0.36 },
    { x: 0.34, y: 0.09, w: 150, h: 26, speed: 0.0032, alpha: 0.28 },
    { x: 0.68, y: 0.16, w: 130, h: 24, speed: 0.0041, alpha: 0.34 },
    { x: 0.91, y: 0.11, w: 105, h: 20, speed: 0.0052, alpha: 0.25 },
    { x: 0.14, y: 0.72, w: 170, h: 28, speed: 0.0062, alpha: 0.22 },
    { x: 0.52, y: 0.84, w: 200, h: 30, speed: 0.0055, alpha: 0.2 },
    { x: 0.82, y: 0.66, w: 155, h: 26, speed: 0.0068, alpha: 0.24 },
  ];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not acquire 2D canvas context');
    this.ctx = ctx;
    this.resize();
  }

  public resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.cssW = Math.max(320, Math.round(rect.width || window.innerWidth));
    this.cssH = Math.max(240, Math.round(rect.height || window.innerHeight));
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.round(this.cssW * this.dpr);
    const targetH = Math.round(this.cssH * this.dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
  }

  public resetCamera(): void {
    this.userZoom = 1;
    this.userPanX = 0;
    this.userPanY = 0;
    this.autoFocusX = ARENA_CENTER;
    this.autoFocusZ = ARENA_CENTER;
    this.autoZoom = 1.0;
  }

  public panBy(dx: number, dy: number): void {
    this.userPanX += dx;
    this.userPanY += dy;
  }

  public zoomBy(factor: number): void {
    this.userZoom = clamp(this.userZoom * factor, 0.65, 2.8);
  }

  public hitTestPlayer(clientX: number, clientY: number): SeatId | null {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best: SeatId | null = null;
    let bestD = Infinity;
    for (const hb of this.playerHitboxes) {
      const d = Math.hypot(x - hb.sx, y - hb.sy);
      if (d <= hb.r && d < bestD) {
        bestD = d;
        best = hb.seatId;
      }
    }
    return best;
  }

  public render(params: RenderParams): void {
    this.resize();
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    this.playerHitboxes = [];

    const frames = params.replay.record.frames;
    if (frames.length === 0) {
      this.drawSkyBackdrop(ctx, params.timeSec, false);
      ctx.restore();
      return;
    }

    const maxIdx = frames.length - 1;
    const clampedFloat = clamp(params.frameFloat, 0, maxIdx);
    const curIdx = Math.floor(clampedFloat);
    const nextIdx = Math.min(maxIdx, curIdx + 1);
    const frac = clampedFloat - curIdx;

    const activeIdx = frac > 0.02 ? nextIdx : curIdx;
    const prevFrame = frames[curIdx]!;
    const curFrame = frames[activeIdx]!;
    const tiles = params.replay.tilesByFrame[activeIdx]!;

    const suddenDeath = curFrame.beat >= (params.replay.record.config.suddenDeathBeat || 35);
    this.drawSkyBackdrop(ctx, params.timeSec, suddenDeath);

    const visionSources = this.computeVisionSources(
      curFrame,
      params.perspective,
      params.selectedSeat,
    );
    const visionR = params.replay.record.config.visionRadius || 13;

    this.updateAutoCam(curFrame, prevFrame, params.autoCam && params.cameraMode === 'broadcast3d');

    if (params.cameraMode === 'broadcast3d') {
      this.renderBroadcast3D(
        ctx,
        params,
        tiles,
        prevFrame,
        curFrame,
        frac,
        visionSources,
        visionR,
      );
    } else {
      this.renderTactical2D(
        ctx,
        params,
        tiles,
        prevFrame,
        curFrame,
        frac,
        visionSources,
        visionR,
      );
    }

    // Top-center broadcast alert banner on high-drama events
    this.drawBroadcastBanners(ctx, params, curFrame);

    // Beat-0 Intro Title Card Overlay (fades out cleanly once beat >= 1)
    if (frames[0]!.beat === 0 && clampedFloat < 0.98) {
      this.drawBeatZeroIntroCard(ctx, params, clampedFloat);
    }

    ctx.restore();
  }

  private drawSkyBackdrop(
    ctx: CanvasRenderingContext2D,
    timeSec: number,
    suddenDeath: boolean,
  ): void {
    const w = this.cssW;
    const h = this.cssH;

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    if (suddenDeath) {
      grad.addColorStop(0, '#1B1A3A');
      grad.addColorStop(0.28, '#3B2C66');
      grad.addColorStop(0.62, '#6A4C88');
      grad.addColorStop(0.86, '#3B325E');
      grad.addColorStop(1, '#1A1833');
    } else {
      grad.addColorStop(0, '#1B57A3');
      grad.addColorStop(0.26, '#3A8CE0');
      grad.addColorStop(0.58, '#87C8FA');
      grad.addColorStop(0.84, '#5A9BD8');
      grad.addColorStop(1, '#234980');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const sunX = w * 0.14;
    const sunY = h * 0.14;
    const sunGlow = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, w * 0.34);
    if (suddenDeath) {
      sunGlow.addColorStop(0, 'rgba(255, 130, 82, 0.36)');
      sunGlow.addColorStop(0.35, 'rgba(245, 95, 70, 0.12)');
      sunGlow.addColorStop(1, 'rgba(245, 95, 70, 0)');
    } else {
      sunGlow.addColorStop(0, 'rgba(255, 252, 224, 0.46)');
      sunGlow.addColorStop(0.32, 'rgba(255, 245, 200, 0.14)');
      sunGlow.addColorStop(1, 'rgba(255, 245, 200, 0)');
    }
    ctx.fillStyle = sunGlow;
    ctx.fillRect(0, 0, w, h);

    // Blocky Minecraft sun
    ctx.save();
    ctx.fillStyle = suddenDeath ? 'rgba(255, 165, 110, 0.72)' : 'rgba(255, 253, 232, 0.86)';
    ctx.fillRect(sunX - 18, sunY - 18, 36, 36);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 2;
    ctx.strokeRect(sunX - 22, sunY - 22, 44, 44);
    ctx.restore();

    // Chunky drifting clouds
    for (const c of this.clouds) {
      const cx = (((c.x + timeSec * c.speed) % 1.24) - 0.12) * w;
      const cy = c.y * h;
      const topCol = suddenDeath
        ? `rgba(245, 210, 220, ${c.alpha * 0.65})`
        : `rgba(255, 255, 255, ${c.alpha})`;
      const sideCol = suddenDeath
        ? `rgba(170, 135, 185, ${c.alpha * 0.55})`
        : `rgba(210, 232, 255, ${c.alpha * 0.85})`;

      ctx.fillStyle = topCol;
      ctx.fillRect(cx, cy, c.w, c.h * 0.65);
      ctx.fillRect(cx + c.w * 0.18, cy - c.h * 0.35, c.w * 0.55, c.h * 0.4);
      ctx.fillStyle = sideCol;
      ctx.fillRect(cx, cy + c.h * 0.65, c.w, c.h * 0.35);
    }

    const voidMist = ctx.createLinearGradient(0, h * 0.78, 0, h);
    voidMist.addColorStop(0, 'rgba(13, 27, 56, 0)');
    voidMist.addColorStop(1, 'rgba(13, 27, 56, 0.34)');
    ctx.fillStyle = voidMist;
    ctx.fillRect(0, h * 0.78, w, h * 0.22);
  }

  private computeVisionSources(
    frame: ReplayFrame,
    perspective: FogPerspective,
    selectedSeat: SeatId,
  ): Array<{ x: number; z: number; team: TeamId }> | null {
    if (perspective === 'all') return null;
    if (perspective === 'seat') {
      const p = frame.players[selectedSeat];
      if (!p) return [];
      return [{ x: p.x, z: p.z, team: p.team }];
    }
    const team = teamForPerspective(perspective);
    if (team === null) return null;
    const sources: Array<{ x: number; z: number; team: TeamId }> = [];
    for (const p of frame.players) {
      if (p.team === team && p.status === 'alive') {
        sources.push({ x: p.x, z: p.z, team: p.team });
      }
    }
    const bed = frame.beds[team];
    if (sources.length === 0 && bed) {
      sources.push({ x: bed.x, z: bed.z, team });
    }
    return sources;
  }

  private isTileVisible(
    x: number,
    z: number,
    sources: Array<{ x: number; z: number; team: TeamId }> | null,
    visionR: number,
  ): boolean {
    if (!sources) return true;
    const rSq = visionR * visionR;
    for (const s of sources) {
      const dx = x - s.x;
      const dz = z - s.z;
      if (dx * dx + dz * dz <= rSq) return true;
    }
    return false;
  }

  private updateAutoCam(curFrame: ReplayFrame, prevFrame: ReplayFrame, enabled: boolean): void {
    let targetX = ARENA_CENTER;
    let targetZ = ARENA_CENTER;
    let targetZoom = 1.0;

    if (enabled) {
      let wx = 0;
      let wz = 0;
      let totalW = 0;
      let peakPriority = 0;

      for (const ev of curFrame.events) {
        let weight = 0;
        let ex: number | undefined = ev.x;
        let ez: number | undefined = ev.z;

        if (isBedDestroyedEvent(ev)) {
          weight = 14;
          if (ev.targetTeam !== undefined) {
            ex = curFrame.beds[ev.targetTeam]?.x;
            ez = curFrame.beds[ev.targetTeam]?.z;
          }
        } else if (isBombEvent(ev)) {
          weight = 12;
        } else if (ev.kind === 'void_kill' || isFinalKillEvent(ev, curFrame)) {
          weight = 11;
          if (ev.targetSeat !== undefined) {
            ex = prevFrame.players[ev.targetSeat]?.x ?? curFrame.players[ev.targetSeat]?.x;
            ez = prevFrame.players[ev.targetSeat]?.z ?? curFrame.players[ev.targetSeat]?.z;
          }
        } else if (isBedShieldBrokenEvent(ev)) {
          weight = 9;
          if (ev.targetTeam !== undefined) {
            ex = curFrame.beds[ev.targetTeam]?.x;
            ez = curFrame.beds[ev.targetTeam]?.z;
          }
        } else if (ev.kind === 'kill') {
          weight = 8;
          if (ev.targetSeat !== undefined) {
            ex = prevFrame.players[ev.targetSeat]?.x ?? curFrame.players[ev.targetSeat]?.x;
            ez = prevFrame.players[ev.targetSeat]?.z ?? curFrame.players[ev.targetSeat]?.z;
          }
        } else if (isTileBreakEvent(ev)) {
          weight = 7;
        } else if (isAttackHitEvent(ev)) {
          weight = 5;
          if (ev.targetSeat !== undefined) {
            ex = curFrame.players[ev.targetSeat]?.x;
            ez = curFrame.players[ev.targetSeat]?.z;
          }
        }

        if (weight > 0 && ex !== undefined && ez !== undefined) {
          wx += ex * weight;
          wz += ez * weight;
          totalW += weight;
          if (weight > peakPriority) peakPriority = weight;
        }
      }

      if (totalW > 0) {
        const actX = wx / totalW;
        const actZ = wz / totalW;
        const pull = peakPriority >= 11 ? 0.30 : 0.20;
        targetX = lerp(ARENA_CENTER, actX, pull);
        targetZ = lerp(ARENA_CENTER, actZ, pull);
        targetZoom = peakPriority >= 11 ? 1.13 : 1.06;
      }
    }

    this.autoFocusX = lerp(this.autoFocusX, targetX, 0.14);
    this.autoFocusZ = lerp(this.autoFocusZ, targetZ, 0.14);
    this.autoZoom = lerp(this.autoZoom, targetZoom, 0.12);
  }

  private computeIsoMetrics(autoCam: boolean): IsoMetrics {
    const safeTop = 74;
    const safeBottom = 96;
    const availW = this.cssW - 44;
    const availH = this.cssH - safeTop - safeBottom;

    // 30x30 active arena lives in [2..27] x [2..27] (26 tiles!) -> ~1.45x larger & cleaner than BedWars!
    const spanTiles = 27.6;
    const baseTw = Math.min(availW / (spanTiles * 2), availH / (spanTiles * 2 * 0.52));
    const zoom = this.userZoom * (autoCam ? this.autoZoom : 1.0);
    const tw = baseTw * zoom;
    const th = tw * 0.52;
    const bh = tw * 0.72;

    const focusX = autoCam ? this.autoFocusX : ARENA_CENTER;
    const focusZ = autoCam ? this.autoFocusZ : ARENA_CENTER;
    const focusIsoX = (focusX - focusZ) * tw;
    const focusIsoY = (focusX + focusZ) * th;

    const cx = this.cssW * 0.5 - focusIsoX + this.userPanX;
    const cy = safeTop + availH * 0.51 - focusIsoY + this.userPanY;

    return { cx, cy, tw, th, bh };
  }

  private isoProject(x: number, z: number, yElev: number, m: IsoMetrics): { sx: number; sy: number } {
    return {
      sx: m.cx + (x - z) * m.tw,
      sy: m.cy + (x + z) * m.th - yElev * m.bh,
    };
  }

  private getInterpolatedPlayers(
    prevFrame: ReplayFrame,
    curFrame: ReplayFrame,
    frac: number,
  ): Array<{
    p: PlayerSnapshot;
    prev: PlayerSnapshot;
    x: number;
    z: number;
    bob: number;
    moving: boolean;
  }> {
    const t = easeInOutQuad(frac);
    const out: Array<{
      p: PlayerSnapshot;
      prev: PlayerSnapshot;
      x: number;
      z: number;
      bob: number;
      moving: boolean;
    }> = [];

    for (let s = 0; s < curFrame.players.length; s++) {
      const p = curFrame.players[s]!;
      const prev = prevFrame.players[s] ?? p;

      const canInterp =
        p.status === 'alive' &&
        prev.status === 'alive' &&
        Math.abs(p.x - prev.x) + Math.abs(p.z - prev.z) <= 6;

      let x = p.x;
      let z = p.z;
      let bob = 0;
      let moving = false;

      if (canInterp && frac > 0.001 && (p.x !== prev.x || p.z !== prev.z)) {
        x = lerp(prev.x, p.x, t);
        z = lerp(prev.z, p.z, t);
        bob = Math.abs(Math.sin(frac * Math.PI * 2)) * 0.24;
        moving = true;
      }

      out.push({ p, prev, x, z, bob, moving });
    }
    return out;
  }

  private renderBroadcast3D(
    ctx: CanvasRenderingContext2D,
    params: RenderParams,
    tiles: readonly TileKind[],
    prevFrame: ReplayFrame,
    curFrame: ReplayFrame,
    frac: number,
    visionSources: Array<{ x: number; z: number; team: TeamId }> | null,
    visionR: number,
  ): void {
    const m = this.computeIsoMetrics(params.autoCam);

    const bedByTile = new Map<number, BedSnapshot>();
    for (const b of curFrame.beds) {
      bedByTile.set(b.z * MAP_SIZE + b.x, b);
    }
    const padByTile = new Map<number, GoldPadSnapshot>();
    for (const g of curFrame.goldPads) {
      padByTile.set(g.z * MAP_SIZE + g.x, g);
    }

    if (params.overlays.gridCoords) {
      this.drawIsoGridGuides(ctx, m);
    }

    // 1. Painter's-order voxel pass (back-to-front by x + z)
    for (let sum = 0; sum <= (MAP_SIZE - 1) * 2; sum++) {
      const minX = Math.max(0, sum - (MAP_SIZE - 1));
      const maxX = Math.min(MAP_SIZE - 1, sum);
      for (let x = minX; x <= maxX; x++) {
        const z = sum - x;
        const idx = z * MAP_SIZE + x;
        const tile = tiles[idx]!;
        if (tile === 'void') continue;

        const visible = this.isTileVisible(x, z, visionSources, visionR);
        const h = tileHash(x, z);

        // Rocky floating island underside cliffs
        this.drawBlockUndersideIfEdge(ctx, tiles, x, z, tile, m, visible);

        // Main terrain voxel
        this.drawIsoTerrainBlock(ctx, x, z, tile, m, h, visible);

        // Team Bed + Shield dome
        const bed = bedByTile.get(idx);
        if (bed) {
          const showShield =
            !visionSources ||
            visible ||
            visionSources.some((s) => s.team === bed.team);
          this.drawIsoBedAndShield(ctx, bed, m, params.timeSec, showShield, visible);
        }

        // Gold Pad: glowing stacked gold coins if pad.gold > 0, else dim dashed empty socket!
        const pad = padByTile.get(idx);
        if (pad) {
          this.drawIsoGoldPadProp(ctx, pad, m, params.timeSec, visible);
        }
      }
    }

    // On-Map Labels: 4 Home Island Team/Model/Bed pills + Center Gold Mine pill (hide center pill while Beat-0 card covers center)
    this.drawIslandCornerTags(ctx, curFrame, params.replay.teamModels, m);
    if (curFrame.beat > 0 || params.frameFloat >= 0.85) {
      this.drawCenterGoldMineLabelIso(ctx, m);
    }

    // 2. Comms arcs & diplomatic pulse rings
    if (params.overlays.comms) {
      this.drawCommsVfxIso(ctx, curFrame, m, params.timeSec);
    }

    // 3. Interpolated Voxel Players sorted by (x + z)
    const interpPlayers = this.getInterpolatedPlayers(prevFrame, curFrame, frac);
    interpPlayers.sort((a, b) => a.x + a.z - (b.x + b.z));

    const perspectiveTeam = teamForPerspective(params.perspective);

    for (const item of interpPlayers) {
      const { p, x, z, bob } = item;
      const isFriendly =
        !visionSources ||
        (params.perspective === 'seat'
          ? p.seatId === params.selectedSeat ||
            p.team === curFrame.players[params.selectedSeat]?.team
          : p.team === perspectiveTeam);

      const tileVis = this.isTileVisible(x, z, visionSources, visionR);
      if (!isFriendly && !tileVis) continue;

      this.drawIsoPlayer(
        ctx,
        p,
        x,
        z,
        bob,
        m,
        params.timeSec,
        p.seatId === params.selectedSeat,
        curFrame,
      );
    }

    // 4. Spatial Interaction VFX (Melee slashes, Void Traps, Bombs, Gold Handoffs, Bed Strikes, Gold Pickups)
    this.drawCombatVfxIso(ctx, prevFrame, curFrame, frac, m, params.timeSec);
  }

  private drawBlockUndersideIfEdge(
    ctx: CanvasRenderingContext2D,
    tiles: readonly TileKind[],
    x: number,
    z: number,
    tile: TileKind,
    m: IsoMetrics,
    visible: boolean,
  ): void {
    if (tile.startsWith('wool_')) return;

    const southVoid = z + 1 >= MAP_SIZE || tiles[(z + 1) * MAP_SIZE + x] === 'void';
    const eastVoid = x + 1 >= MAP_SIZE || tiles[z * MAP_SIZE + (x + 1)] === 'void';
    if (!southVoid && !eastVoid) return;

    const p = this.isoProject(x, z, 0, m);
    const drop = m.bh * 1.2;

    ctx.save();
    if (!visible) ctx.globalAlpha = 0.55;

    const isObs = tile === 'obsidian_trim';
    if (southVoid) {
      ctx.beginPath();
      ctx.moveTo(p.sx - m.tw, p.sy + m.bh);
      ctx.lineTo(p.sx, p.sy + m.th + m.bh);
      ctx.lineTo(p.sx, p.sy + m.th + m.bh + drop * 0.88);
      ctx.lineTo(p.sx - m.tw * 0.72, p.sy + m.bh + drop * 0.54);
      ctx.closePath();
      ctx.fillStyle = isObs ? '#271B3B' : '#585F6B';
      ctx.fill();
    }
    if (eastVoid) {
      ctx.beginPath();
      ctx.moveTo(p.sx, p.sy + m.th + m.bh);
      ctx.lineTo(p.sx + m.tw, p.sy + m.bh);
      ctx.lineTo(p.sx + m.tw * 0.72, p.sy + m.bh + drop * 0.54);
      ctx.lineTo(p.sx, p.sy + m.th + m.bh + drop * 0.88);
      ctx.closePath();
      ctx.fillStyle = isObs ? '#1A112A' : '#404652';
      ctx.fill();
    }
    ctx.restore();
  }

  private drawIsoTerrainBlock(
    ctx: CanvasRenderingContext2D,
    x: number,
    z: number,
    tile: TileKind,
    m: IsoMetrics,
    h: number,
    visible: boolean,
  ): void {
    const p = this.isoProject(x, z, 0, m);
    const isWool = tile.startsWith('wool_');
    const blockH = isWool ? m.bh * 0.76 : m.bh;

    let top = '#6AD044';
    let left = '#8A5C38';
    let right = '#6A4428';
    let grassLip = false;
    let accentStroke = 'rgba(0,0,0,0.16)';

    if (tile.startsWith('island_') || tile.startsWith('bed_')) {
      const inner = tile.startsWith('bed_') || isIslandInnerCourtyard(x, z, tile);
      if (inner) {
        top = h > 0.5 ? '#ECD8A4' : '#E0CA90';
        left = '#C9AF72';
        right = '#AD9357';
      } else {
        top = h > 0.65 ? '#6AD044' : h > 0.3 ? '#5CC238' : '#52B432';
        left = '#8A5C38';
        right = '#6A4428';
        grassLip = true;
      }
    } else if (tile === 'gold_pad') {
      top = '#9CA3AF';
      left = '#737B87';
      right = '#565D68';
      accentStroke = 'rgba(250, 204, 21, 0.55)';
    } else if (tile === 'stone') {
      top = h > 0.66 ? '#A6AEB8' : h > 0.33 ? '#959DA8' : '#8A929D';
      left = '#757D88';
      right = '#5C636E';
    } else if (tile === 'obsidian_trim') {
      top = h > 0.5 ? '#2D1F44' : '#231736';
      left = '#1B112B';
      right = '#120B1F';
      accentStroke = 'rgba(250, 204, 21, 0.34)';
    } else if (tile === 'wool_0') {
      top = h > 0.5 ? '#F04E49' : '#E53935';
      left = '#C62828';
      right = '#9B1C1C';
    } else if (tile === 'wool_1') {
      top = h > 0.5 ? '#3598F0' : '#1E88E5';
      left = '#1565C0';
      right = '#0D47A1';
    } else if (tile === 'wool_2') {
      top = h > 0.5 ? '#52B856' : '#43A047';
      left = '#2E7D32';
      right = '#1B5E20';
    } else if (tile === 'wool_3') {
      top = h > 0.5 ? '#FFCA28' : '#F5B818';
      left = '#D4940A';
      right = '#A87006';
    }

    // Subtle wool bridge drop shadow
    if (isWool) {
      ctx.beginPath();
      ctx.moveTo(p.sx, p.sy - m.th + blockH + 4);
      ctx.lineTo(p.sx + m.tw, p.sy + blockH + 4);
      ctx.lineTo(p.sx, p.sy + m.th + blockH + 4);
      ctx.lineTo(p.sx - m.tw, p.sy + blockH + 4);
      ctx.closePath();
      ctx.fillStyle = 'rgba(10, 22, 48, 0.18)';
      ctx.fill();
    }

    // Top diamond
    ctx.beginPath();
    ctx.moveTo(p.sx, p.sy - m.th);
    ctx.lineTo(p.sx + m.tw, p.sy);
    ctx.lineTo(p.sx, p.sy + m.th);
    ctx.lineTo(p.sx - m.tw, p.sy);
    ctx.closePath();
    ctx.fillStyle = top;
    ctx.fill();
    ctx.strokeStyle = accentStroke;
    ctx.lineWidth = 0.7;
    ctx.stroke();

    // Left face
    ctx.beginPath();
    ctx.moveTo(p.sx - m.tw, p.sy);
    ctx.lineTo(p.sx, p.sy + m.th);
    ctx.lineTo(p.sx, p.sy + m.th + blockH);
    ctx.lineTo(p.sx - m.tw, p.sy + blockH);
    ctx.closePath();
    ctx.fillStyle = left;
    ctx.fill();

    // Right face
    ctx.beginPath();
    ctx.moveTo(p.sx + m.tw, p.sy);
    ctx.lineTo(p.sx, p.sy + m.th);
    ctx.lineTo(p.sx, p.sy + m.th + blockH);
    ctx.lineTo(p.sx + m.tw, p.sy + blockH);
    ctx.closePath();
    ctx.fillStyle = right;
    ctx.fill();

    // Overhanging Minecraft grass lip
    if (grassLip) {
      const lip = blockH * 0.28;
      ctx.beginPath();
      ctx.moveTo(p.sx - m.tw, p.sy);
      ctx.lineTo(p.sx, p.sy + m.th);
      ctx.lineTo(p.sx, p.sy + m.th + lip);
      ctx.lineTo(p.sx - m.tw, p.sy + lip);
      ctx.closePath();
      ctx.fillStyle = '#48A82E';
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(p.sx + m.tw, p.sy);
      ctx.lineTo(p.sx, p.sy + m.th);
      ctx.lineTo(p.sx, p.sy + m.th + lip);
      ctx.lineTo(p.sx + m.tw, p.sy + lip);
      ctx.closePath();
      ctx.fillStyle = '#388E24';
      ctx.fill();
    }

    // Surface pixel details
    if (m.tw >= 7) {
      if (tile === 'obsidian_trim') {
        ctx.fillStyle = 'rgba(250, 204, 21, 0.42)';
        ctx.fillRect(p.sx - m.tw * 0.28, p.sy - m.th * 0.14, 2.4, 2.4);
        ctx.fillStyle = 'rgba(192, 132, 252, 0.55)';
        ctx.fillRect(p.sx + m.tw * 0.16, p.sy + m.th * 0.12, 2.0, 2.0);
      } else if (isWool) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.moveTo(p.sx - m.tw * 0.4, p.sy);
        ctx.lineTo(p.sx + m.tw * 0.4, p.sy);
        ctx.moveTo(p.sx, p.sy - m.th * 0.45);
        ctx.lineTo(p.sx, p.sy + m.th * 0.45);
        ctx.stroke();
      } else if (tile === 'stone' && h > 0.55) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
        ctx.fillRect(p.sx - 2, p.sy - 1, 3.5, 2.2);
      } else if (tile === 'gold_pad') {
        // Subtle recessed stone/gold-trimmed socket rim (coins drawn only when pad.gold > 0!)
        ctx.beginPath();
        ctx.moveTo(p.sx, p.sy - m.th * 0.62);
        ctx.lineTo(p.sx + m.tw * 0.62, p.sy);
        ctx.lineTo(p.sx, p.sy + m.th * 0.62);
        ctx.lineTo(p.sx - m.tw * 0.62, p.sy);
        ctx.closePath();
        ctx.fillStyle = 'rgba(30, 41, 59, 0.34)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.48)';
        ctx.lineWidth = 1.0;
        ctx.stroke();
      }
    }

    // Fog-of-War dim veil on unseen tiles
    if (!visible) {
      ctx.beginPath();
      ctx.moveTo(p.sx, p.sy - m.th);
      ctx.lineTo(p.sx + m.tw, p.sy);
      ctx.lineTo(p.sx + m.tw, p.sy + blockH);
      ctx.lineTo(p.sx, p.sy + m.th + blockH);
      ctx.lineTo(p.sx - m.tw, p.sy + blockH);
      ctx.lineTo(p.sx - m.tw, p.sy);
      ctx.closePath();
      ctx.fillStyle = 'rgba(13, 24, 46, 0.56)';
      ctx.fill();
    }
  }

  private drawIsoMiniBox(
    ctx: CanvasRenderingContext2D,
    sx: number,
    sy: number,
    w: number,
    hIso: number,
    heightPx: number,
    topCol: string,
    leftCol: string,
    rightCol: string,
    stroke?: string,
  ): void {
    ctx.beginPath();
    ctx.moveTo(sx, sy - heightPx - hIso);
    ctx.lineTo(sx + w, sy - heightPx);
    ctx.lineTo(sx, sy - heightPx + hIso);
    ctx.lineTo(sx - w, sy - heightPx);
    ctx.closePath();
    ctx.fillStyle = topCol;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 0.85;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(sx - w, sy - heightPx);
    ctx.lineTo(sx, sy - heightPx + hIso);
    ctx.lineTo(sx, sy + hIso);
    ctx.lineTo(sx - w, sy);
    ctx.closePath();
    ctx.fillStyle = leftCol;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(sx + w, sy - heightPx);
    ctx.lineTo(sx, sy - heightPx + hIso);
    ctx.lineTo(sx, sy + hIso);
    ctx.lineTo(sx + w, sy);
    ctx.closePath();
    ctx.fillStyle = rightCol;
    ctx.fill();
  }

  private drawIsoBedAndShield(
    ctx: CanvasRenderingContext2D,
    bed: BedSnapshot,
    m: IsoMetrics,
    timeSec: number,
    showShield: boolean,
    visible: boolean,
  ): void {
    const p = this.isoProject(bed.x, bed.z, 0, m);
    const tCol = TEAM_HEX[bed.team];
    const tDark = TEAM_DARK_HEX[bed.team];

    ctx.save();
    if (!visible && !showShield) ctx.globalAlpha = 0.65;

    if (!bed.alive) {
      // Shattered debris chunks + vivid pulsing red X + skull!
      ctx.fillStyle = '#5B3A24';
      ctx.fillRect(p.sx - m.tw * 0.45, p.sy - m.th * 0.25, m.tw * 0.28, m.th * 0.25);
      ctx.fillRect(p.sx + m.tw * 0.14, p.sy + m.th * 0.05, m.tw * 0.24, m.th * 0.22);
      ctx.fillStyle = tDark;
      ctx.fillRect(p.sx - m.tw * 0.12, p.sy - m.th * 0.35, m.tw * 0.24, m.th * 0.22);

      const pulse = 0.84 + 0.16 * Math.sin(timeSec * 5);
      const xr = m.tw * 0.55 * pulse;
      const yr = m.th * 0.60 * pulse;
      ctx.strokeStyle = '#EF4444';
      ctx.lineWidth = Math.max(2.6, m.tw * 0.2);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(p.sx - xr, p.sy - yr - m.bh * 0.25);
      ctx.lineTo(p.sx + xr, p.sy + yr - m.bh * 0.25);
      ctx.moveTo(p.sx + xr, p.sy - yr - m.bh * 0.25);
      ctx.lineTo(p.sx - xr, p.sy + yr - m.bh * 0.25);
      ctx.stroke();

      ctx.font = `700 ${Math.round(Math.max(11, m.tw * 0.65))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('💀', p.sx, p.sy - m.bh * 1.15);
      ctx.restore();
      return;
    }

    // Crisp 3D Minecraft Bed
    const bedY = p.sy;
    // Wooden frame base
    this.drawIsoMiniBox(
      ctx,
      p.sx,
      bedY + m.th * 0.08,
      m.tw * 0.80,
      m.th * 0.76,
      m.bh * 0.34,
      '#9A6B3F',
      '#7A502C',
      '#5D3B1E',
    );
    // Vibrant team-colored blanket
    this.drawIsoMiniBox(
      ctx,
      p.sx + m.tw * 0.06,
      bedY - m.bh * 0.25,
      m.tw * 0.74,
      m.th * 0.68,
      m.bh * 0.36,
      tCol,
      tDark,
      tDark,
      'rgba(255,255,255,0.52)',
    );
    // Crisp white pillow
    this.drawIsoMiniBox(
      ctx,
      p.sx - m.tw * 0.22,
      bedY - m.bh * 0.44,
      m.tw * 0.33,
      m.th * 0.33,
      m.bh * 0.22,
      '#FFFFFF',
      '#E2E8F0',
      '#CBD5E1',
    );

    // Simple Translucent Golden/Stone Shield Dome when bed.shield === true
    if (showShield && bed.shield) {
      const shimmer = 0.72 + 0.2 * Math.sin(timeSec * 4 + bed.team);
      ctx.save();
      // Translucent golden-stone armored shell over the bed
      ctx.globalAlpha = 0.36;
      this.drawIsoMiniBox(
        ctx,
        p.sx,
        bedY + m.th * 0.12,
        m.tw * 1.05,
        m.th * 1.02,
        m.bh * 1.15,
        '#FEF08A',
        '#D97706',
        '#B45309',
      );
      ctx.globalAlpha = shimmer;
      // Glowing curved dome arc around bed
      ctx.beginPath();
      ctx.ellipse(p.sx, bedY - m.bh * 0.45, m.tw * 1.08, m.bh * 0.92, 0, Math.PI, Math.PI * 2);
      ctx.strokeStyle = '#FDE047';
      ctx.lineWidth = 2.2;
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(p.sx, bedY + m.th * 0.08, m.tw * 1.08, m.th * 1.02, 0, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(254, 240, 138, 0.85)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();

      // Clear 🛡 SHIELD pill above shielded bed
      if (m.tw >= 8) {
        this.drawActionPill(
          ctx,
          p.sx,
          bedY - m.bh * 1.68,
          '🛡 SHIELD',
          'rgba(120, 53, 15, 0.92)',
          '#FEF08A',
          '#FACC15',
        );
      }
    }

    ctx.restore();
  }

  private drawIsoGoldPadProp(
    ctx: CanvasRenderingContext2D,
    pad: GoldPadSnapshot,
    m: IsoMetrics,
    timeSec: number,
    visible: boolean,
  ): void {
    const p = this.isoProject(pad.x, pad.z, 0, m);

    ctx.save();
    if (!visible) ctx.globalAlpha = 0.4;

    if (pad.gold <= 0) {
      // NEVER draw coins on an empty pad — ONLY a subtle dim dashed empty socket!
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.34)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.ellipse(p.sx, p.sy, m.tw * 0.48, m.th * 0.48, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      return;
    }

    // pad.gold > 0: Glowing stacked 3D Gold Coins + Count Badge (`🪙N`)!
    const bob = Math.sin(timeSec * 3.8 + pad.x * 0.7 + pad.z * 0.5) * m.bh * 0.16;
    const baseY = p.sy - m.bh * 0.32 + bob;
    const coinRx = Math.max(4.8, m.tw * 0.42);
    const coinRy = Math.max(2.6, m.th * 0.42);
    const stackCount = Math.min(4, Math.max(1, pad.gold));
    const discStep = Math.max(2.6, m.bh * 0.22);

    // Warm golden aura glow
    const glow = ctx.createRadialGradient(p.sx, baseY - discStep, 1, p.sx, baseY - discStep, coinRx * 2.5);
    glow.addColorStop(0, 'rgba(250, 204, 21, 0.72)');
    glow.addColorStop(0.55, 'rgba(245, 158, 11, 0.24)');
    glow.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(p.sx, baseY - discStep, coinRx * 2.5, 0, Math.PI * 2);
    ctx.fill();

    // Stacked metallic 3D gold coins
    for (let i = 0; i < stackCount; i++) {
      const cy = baseY - i * discStep;
      // Coin rim/edge
      ctx.beginPath();
      ctx.ellipse(p.sx, cy + 1.8, coinRx, coinRy, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#B45309';
      ctx.fill();
      // Coin top face
      ctx.beginPath();
      ctx.ellipse(p.sx, cy, coinRx, coinRy, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#FACC15';
      ctx.fill();
      ctx.strokeStyle = '#FEF9C3';
      ctx.lineWidth = 1.0;
      ctx.stroke();
      // Inner gleam on top coin
      if (i === stackCount - 1) {
        ctx.beginPath();
        ctx.ellipse(p.sx - coinRx * 0.18, cy - coinRy * 0.14, coinRx * 0.42, coinRy * 0.38, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#FEF9C3';
        ctx.fill();
      }
    }

    // Crisp `🪙N` count badge floating directly above the stacked coins!
    if (visible && m.tw >= 7) {
      const badgeY = baseY - (stackCount - 1) * discStep - coinRy - 11;
      this.drawMiniPill(ctx, p.sx, badgeY, `🪙${pad.gold}`, 'rgba(113, 63, 18, 0.94)', '#FEF08A', '#FACC15');
    }

    ctx.restore();
  }

  private drawIslandCornerTags(
    ctx: CanvasRenderingContext2D,
    frame: ReplayFrame,
    teamModels: readonly [string, string, string, string],
    m: IsoMetrics,
  ): void {
    // Clean positions outside each 5x5 Home Island, clear of Top HUD, Broadcast Banner, and Bottom Comms!
    const anchors: ReadonlyArray<{ team: TeamId; x: number; z: number; dx: number; dy: number }> = [
      { team: 0, x: 1.1, z: 5.5, dx: -14, dy: -2 }, // Red (top): neatly left of Red island
      { team: 1, x: 24.4, z: 0.6, dx: 12, dy: -4 }, // Blue (right): neatly above-right of Blue island
      { team: 2, x: 28.4, z: 24.6, dx: 14, dy: 2 }, // Green (bottom): neatly right of Green island
      { team: 3, x: 0.6, z: 24.4, dx: -12, dy: -4 }, // Yellow (left): neatly above-left of Yellow island
    ];

    for (const a of anchors) {
      const p = this.isoProject(a.x, a.z, 0.4, m);
      const bed = frame.beds[a.team];
      const aliveCount = frame.players.filter(
        (pl) => pl.team === a.team && pl.status !== 'eliminated',
      ).length;
      const prettyModel = formatModelName(teamModels[a.team], true);
      const shortModel = prettyModel.length > 18 ? `${prettyModel.slice(0, 17)}…` : prettyModel;
      const statusIcon = !bed?.alive ? (aliveCount > 0 ? '💀' : '☠') : bed.shield ? '🛏🛡' : '🛏';
      const label = `${TEAM_NAMES[a.team].toUpperCase()} · ${shortModel} ${statusIcon}`;

      ctx.save();
      ctx.font = '800 10.5px "Plus Jakarta Sans", sans-serif';
      const w = ctx.measureText(label).width + 16;
      const h = 21;
      const lx = clamp(p.sx + a.dx, w / 2 + 12, this.cssW - w / 2 - 12);
      const ly = clamp(p.sy + a.dy, 72, this.cssH - 108);

      ctx.fillStyle = aliveCount === 0 ? 'rgba(15, 23, 42, 0.62)' : 'rgba(13, 21, 38, 0.88)';
      this.roundRect(ctx, lx - w / 2, ly - h / 2, w, h, 7);
      ctx.fill();
      ctx.strokeStyle = bed?.alive ? TEAM_HEX[a.team] : 'rgba(239, 68, 68, 0.72)';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.fillStyle = aliveCount === 0 ? '#94A3B8' : '#F8FAFC';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, lx, ly + 0.5);
      ctx.restore();
    }
  }

  private drawCenterGoldMineLabelIso(ctx: CanvasRenderingContext2D, m: IsoMetrics): void {
    // Bold gold-trimmed pill hugging right below the 6x6 Center Gold Mine Island (12..17, 12..17)
    const centerPos = this.isoProject(17.55, 17.55, -0.35, m);
    this.drawLandmarkPill(
      ctx,
      centerPos.sx,
      centerPos.sy + 14,
      '🪙 CENTER GOLD MINE (+4/TURN)',
      'rgba(42, 26, 8, 0.94)',
      '#FACC15',
      '#FEF08A',
    );
  }

  private drawInlineGoldCoin(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#FACC15';
    ctx.fill();
    ctx.strokeStyle = '#B45309';
    ctx.lineWidth = Math.max(0.9, r * 0.22);
    ctx.stroke();
    // Bright top-left glint
    ctx.beginPath();
    ctx.arc(cx - r * 0.24, cy - r * 0.24, r * 0.32, 0, Math.PI * 2);
    ctx.fillStyle = '#FEF9C3';
    ctx.fill();
    ctx.restore();
  }

  private measureRichText(ctx: CanvasRenderingContext2D, text: string, coinR: number): number {
    if (!text.includes('🪙')) return ctx.measureText(text).width;
    const parts = text.split('🪙');
    let total = 0;
    for (let i = 0; i < parts.length; i++) {
      total += ctx.measureText(parts[i]!).width;
      if (i < parts.length - 1) total += coinR * 2 + 2;
    }
    return total;
  }

  private fillRichTextCentered(
    ctx: CanvasRenderingContext2D,
    text: string,
    cx: number,
    cy: number,
    coinR: number,
  ): void {
    if (!text.includes('🪙')) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, cx, cy);
      return;
    }
    const parts = text.split('🪙');
    const totalW = this.measureRichText(ctx, text, coinR);
    let cursorX = cx - totalW / 2;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i]!;
      if (seg.length > 0) {
        ctx.fillText(seg, cursorX, cy);
        cursorX += ctx.measureText(seg).width;
      }
      if (i < parts.length - 1) {
        this.drawInlineGoldCoin(ctx, cursorX + coinR + 1, cy - 0.5, coinR);
        cursorX += coinR * 2 + 2;
      }
    }
  }

  private drawLandmarkPill(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    text: string,
    bg: string,
    border: string,
    fg: string,
  ): void {
    ctx.save();
    ctx.font = '800 10.5px "JetBrains Mono", monospace';
    const coinR = 5.2;
    const w = this.measureRichText(ctx, text, coinR) + 16;
    const h = 21;
    ctx.shadowColor = 'rgba(250, 204, 21, 0.34)';
    ctx.shadowBlur = 10;
    ctx.fillStyle = bg;
    this.roundRect(ctx, cx - w / 2, cy - h / 2, w, h, 7);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = border;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.fillStyle = fg;
    this.fillRichTextCentered(ctx, text, cx, cy + 0.5, coinR);
    ctx.restore();
  }

  private drawVectorHeart(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    size: number,
    filled: boolean,
  ): void {
    ctx.save();
    ctx.beginPath();
    const topY = cy - size * 0.25;
    ctx.moveTo(cx, cy + size * 0.55);
    ctx.bezierCurveTo(
      cx - size * 0.85,
      cy + size * 0.05,
      cx - size * 0.72,
      topY - size * 0.58,
      cx,
      topY - size * 0.08,
    );
    ctx.bezierCurveTo(
      cx + size * 0.72,
      topY - size * 0.58,
      cx + size * 0.85,
      cy + size * 0.05,
      cx,
      cy + size * 0.55,
    );
    ctx.closePath();

    if (filled) {
      ctx.fillStyle = '#EF4444';
      ctx.fill();
      ctx.strokeStyle = '#7F1D1D';
      ctx.lineWidth = 0.9;
      ctx.stroke();
      // Crisp specular highlight
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.beginPath();
      ctx.arc(cx - size * 0.22, topY - size * 0.08, size * 0.13, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = '#1E293B';
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawHeartsRow(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    hp: number,
    maxHp: number,
    scale: number,
  ): void {
    const total = Math.max(1, maxHp || 3);
    const heartSize = clamp(6.6 * scale, 5.8, 9.2);
    const spacing = heartSize * 1.42;
    const totalW = (total - 1) * spacing + heartSize * 1.6;
    const pillW = totalW + 6;
    const pillH = heartSize * 1.55 + 4;

    ctx.save();
    ctx.fillStyle = 'rgba(11, 19, 38, 0.78)';
    this.roundRect(ctx, cx - pillW / 2, cy - pillH / 2, pillW, pillH, pillH / 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 0.8;
    ctx.stroke();

    const startX = cx - ((total - 1) * spacing) / 2;
    for (let i = 0; i < total; i++) {
      this.drawVectorHeart(ctx, startX + i * spacing, cy + 0.5, heartSize, i < hp);
    }
    ctx.restore();
  }

  private drawIsoPlayer(
    ctx: CanvasRenderingContext2D,
    p: PlayerSnapshot,
    x: number,
    z: number,
    bob: number,
    m: IsoMetrics,
    timeSec: number,
    isSelected: boolean,
    frame: ReplayFrame,
  ): void {
    const pos = this.isoProject(x, z, bob, m);
    const sx = pos.sx;
    const sy = pos.sy;
    const scale = clamp(m.tw / 15.0, 0.76, 1.62);
    const tCol = TEAM_HEX[p.team];
    const tDark = TEAM_DARK_HEX[p.team];

    ctx.save();

    if (p.status === 'eliminated') {
      const floatY = sy - 11 * scale + Math.sin(timeSec * 2.5 + p.seatId) * 2.5;
      ctx.globalAlpha = 0.74;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
      ctx.beginPath();
      ctx.arc(sx, floatY, 9.5 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = tCol;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.font = `700 ${Math.round(10.5 * scale)}px sans-serif`;
      ctx.fillStyle = '#F1F5F9';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('☠', sx, floatY + 0.5);
      this.drawMiniPill(ctx, sx, floatY - 14 * scale, p.tag, 'rgba(30,41,59,0.88)', '#94A3B8');
      ctx.restore();
      this.playerHitboxes.push({ seatId: p.seatId, sx, sy: floatY, r: 17 * scale });
      return;
    }

    if (p.status === 'respawning') {
      const ry = sy - 6 * scale;
      const r = 11.5 * scale;
      ctx.beginPath();
      ctx.ellipse(sx, ry + 5 * scale, r, r * 0.55, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
      ctx.fill();
      ctx.strokeStyle = TEAM_LIGHT_HEX[p.team];
      ctx.lineWidth = 2.1;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      this.drawMiniPill(
        ctx,
        sx,
        ry - 10 * scale,
        `${p.tag} ⏱${p.respawnTimer}`,
        tDark,
        '#FFFFFF',
      );
      ctx.restore();
      this.playerHitboxes.push({ seatId: p.seatId, sx, sy: ry, r: 17 * scale });
      return;
    }

    // Selected player golden aura ring
    if (isSelected) {
      ctx.beginPath();
      ctx.ellipse(sx, sy + 2 * scale, 13 * scale, 7 * scale, 0, 0, Math.PI * 2);
      ctx.strokeStyle = '#FDE047';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    // Ground shadow
    ctx.beginPath();
    ctx.ellipse(sx, sy + 2 * scale, 8.5 * scale, 4.5 * scale, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(10, 18, 36, 0.36)';
    ctx.fill();

    // Chunky Minecraft Voxel Avatar
    const legH = 7.8 * scale;
    const torsoH = 9.8 * scale;
    const headS = 9.6 * scale;
    const bodyW = 7.8 * scale;

    // Legs
    ctx.fillStyle = tDark;
    ctx.fillRect(sx - bodyW * 0.46, sy - legH, bodyW * 0.42, legH);
    ctx.fillRect(sx + bodyW * 0.04, sy - legH, bodyW * 0.42, legH);

    // Torso
    const torsoTop = sy - legH - torsoH;
    ctx.fillStyle = tCol;
    ctx.fillRect(sx - bodyW * 0.55, torsoTop, bodyW * 1.1, torsoH);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.58)';
    ctx.lineWidth = 0.95;
    ctx.strokeRect(sx - bodyW * 0.55, torsoTop, bodyW * 1.1, torsoH);

    // Subtle golden shoulder accent when wielding Gold Sword!
    if (p.hasGoldSword) {
      ctx.fillStyle = '#FACC15';
      ctx.fillRect(sx - bodyW * 0.58, torsoTop, bodyW * 1.16, torsoH * 0.24);
    }

    // Held Bomb tucked in left hand if bombs > 0
    if (p.bombs > 0) {
      const bx = sx - bodyW * 0.84;
      const by = torsoTop + torsoH * 0.45;
      ctx.fillStyle = '#1E293B';
      ctx.beginPath();
      ctx.arc(bx, by, 3.6 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#FB923C';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      // Glowing orange fuse spark
      ctx.fillStyle = '#FDE047';
      ctx.beginPath();
      ctx.arc(bx + 1.8 * scale, by - 3.6 * scale, 1.8 * scale, 0, Math.PI * 2);
      ctx.fill();
    }

    // Held Sword in right hand: Glowing Golden Sword (visibly larger + bright shimmering gold aura) vs simple wood/grey sword!
    const handX = sx + bodyW * 0.62;
    const handY = torsoTop + torsoH * 0.52;
    if (p.hasGoldSword) {
      const tipX = handX + 10.6 * scale;
      const tipY = handY - 14.5 * scale;
      const pulse = 0.58 + 0.28 * Math.sin(timeSec * 7 + p.seatId);

      // Bright shimmering golden aura
      ctx.save();
      ctx.strokeStyle = `rgba(250, 204, 21, ${pulse})`;
      ctx.lineWidth = 8.0 * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(handX, handY);
      ctx.lineTo(tipX, tipY);
      ctx.stroke();
      ctx.restore();

      // Golden blade body
      ctx.strokeStyle = '#FACC15';
      ctx.lineWidth = 3.4 * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(handX, handY);
      ctx.lineTo(tipX, tipY);
      ctx.stroke();

      // Shimmering white core highlight
      ctx.strokeStyle = '#FEFCE8';
      ctx.lineWidth = 1.25 * scale;
      ctx.beginPath();
      ctx.moveTo(handX + 2 * scale, handY - 2.6 * scale);
      ctx.lineTo(tipX - 0.5 * scale, tipY + 0.8 * scale);
      ctx.stroke();

      // Ornate gold crossguard
      ctx.strokeStyle = '#D97706';
      ctx.lineWidth = 2.6 * scale;
      ctx.beginPath();
      ctx.moveTo(handX - 2.6 * scale, handY - 2.2 * scale);
      ctx.lineTo(handX + 3.4 * scale, handY + 2.2 * scale);
      ctx.stroke();
    } else {
      // Simple wood/grey 1-heart sword
      const tipX = handX + 6.0 * scale;
      const tipY = handY - 8.4 * scale;
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 2.2 * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(handX, handY);
      ctx.lineTo(tipX, tipY);
      ctx.stroke();
      ctx.strokeStyle = '#78350F';
      ctx.lineWidth = 1.9 * scale;
      ctx.beginPath();
      ctx.moveTo(handX - 1.8 * scale, handY - 1.4 * scale);
      ctx.lineTo(handX + 2.4 * scale, handY + 1.4 * scale);
      ctx.stroke();
    }

    // Cubic Minecraft Head
    const headTop = torsoTop - headS;
    ctx.fillStyle = '#F3CFA4';
    ctx.fillRect(sx - headS * 0.5, headTop, headS, headS);
    ctx.fillStyle = tCol;
    ctx.fillRect(sx - headS * 0.5, headTop, headS, headS * 0.34);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.65)';
    ctx.lineWidth = 0.95;
    ctx.strokeRect(sx - headS * 0.5, headTop, headS, headS);
    // Crisp pixel eyes
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(sx - headS * 0.28, headTop + headS * 0.48, headS * 0.16, headS * 0.16);
    ctx.fillRect(sx + headS * 0.12, headTop + headS * 0.48, headS * 0.16, headS * 0.16);

    // Literal Red Hearts (❤️❤️❤️ / ❤️❤️🖤 / ❤️🖤🖤) right above player's head!
    const heartsY = headTop - 9.5 * scale;
    this.drawHeartsRow(ctx, sx, heartsY, p.hp, p.maxHp || 3, scale);

    // Callsign badge (`R0`, `B2`, etc.) + inline Gold (`🪙N`) + Bomb (`💣`) badges!
    const hasSpoken =
      frame.globalChat.some((c) => c.seatId === p.seatId) ||
      (frame.teamChat[p.team]?.some((c) => c.seatId === p.seatId) ?? false);
    const tagLabel = hasSpoken ? `${p.tag} 💬` : p.tag;
    const tagY = heartsY - 13.5 * Math.max(0.85, scale);
    this.drawPlayerTagAndGear(ctx, sx, tagY, tagLabel, tDark, p.gold, p.bombs);

    // Live Action Pill above callsign (skip boring move/wait!)
    const actionPill = this.resolvePlayerActionPill(p, frame);
    if (actionPill) {
      this.drawActionPill(
        ctx,
        sx,
        tagY - 16.5 * Math.max(0.85, scale),
        actionPill.text,
        actionPill.bg,
        actionPill.fg,
        actionPill.border,
      );
    }

    ctx.restore();

    this.playerHitboxes.push({
      seatId: p.seatId,
      sx,
      sy: torsoTop + torsoH * 0.3,
      r: 20 * scale,
    });
  }

  private drawCommsVfxIso(
    ctx: CanvasRenderingContext2D,
    frame: ReplayFrame,
    m: IsoMetrics,
    timeSec: number,
  ): void {
    // Private Team Radio arcs between teammates
    for (let t = 0; t < 4; t++) {
      const msgs = frame.teamChat[t];
      if (!msgs || msgs.length === 0) continue;
      const p0 = frame.players[t * 2];
      const p1 = frame.players[t * 2 + 1];
      if (!p0 || !p1 || p0.status !== 'alive' || p1.status !== 'alive') continue;

      const a = this.isoProject(p0.x, p0.z, 1.1, m);
      const b = this.isoProject(p1.x, p1.z, 1.1, m);
      const midX = (a.sx + b.sx) * 0.5;
      const midY = Math.min(a.sy, b.sy) - Math.max(28, Math.hypot(b.sx - a.sx, b.sy - a.sy) * 0.25);

      ctx.save();
      ctx.strokeStyle = TEAM_LIGHT_HEX[t as TeamId];
      ctx.lineWidth = 2.2;
      ctx.setLineDash([6, 5]);
      ctx.lineDashOffset = -timeSec * 36;
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.quadraticCurveTo(midX, midY, b.sx, b.sy);
      ctx.stroke();
      ctx.restore();
    }

    // [ALL] Public Diplomacy glowing gold pulse rings around global speakers
    for (const msg of frame.globalChat) {
      const speaker = frame.players[msg.seatId];
      if (!speaker || speaker.status !== 'alive') continue;
      const pos = this.isoProject(speaker.x, speaker.z, 0.3, m);
      const pulse = (timeSec * 1.4) % 1;
      const r = m.tw * (0.9 + pulse * 2.1);

      ctx.save();
      ctx.strokeStyle = `rgba(253, 224, 71, ${(1 - pulse) * 0.85})`;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.ellipse(pos.sx, pos.sy, r, r * 0.52, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawCombatVfxIso(
    ctx: CanvasRenderingContext2D,
    prevFrame: ReplayFrame,
    curFrame: ReplayFrame,
    frac: number,
    m: IsoMetrics,
    timeSec: number,
  ): void {
    const animT = frac > 0.02 ? frac : 0.45;
    const seatPos = (sid?: SeatId): { x: number; z: number } | null => {
      if (sid === undefined) return null;
      const cur = curFrame.players[sid];
      const prev = prevFrame.players[sid];
      if (cur && cur.status === 'alive') return { x: cur.x, z: cur.z };
      if (prev) return { x: prev.x, z: prev.z };
      return cur ? { x: cur.x, z: cur.z } : null;
    };

    const drawArrowLine = (
      ax: number,
      ay: number,
      bx: number,
      by: number,
      color: string,
      width: number,
      dashed = false,
    ) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      if (dashed) {
        ctx.setLineDash([7, 4]);
        ctx.lineDashOffset = -timeSec * 32;
      }
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.setLineDash([]);

      const ang = Math.atan2(by - ay, bx - ax);
      const headLen = 10;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx - headLen * Math.cos(ang - 0.45), by - headLen * Math.sin(ang - 0.45));
      ctx.lineTo(bx - headLen * Math.cos(ang + 0.45), by - headLen * Math.sin(ang + 0.45));
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    // Aggregate gold collected per seat in this beat so `+N 🪙` floats cleanly without stacking!
    const collectedBySeat = new Map<SeatId, number>();
    const bombSeats = new Set<SeatId>();
    for (const ev of curFrame.events) {
      if (ev.kind === 'gold_collected' && ev.actorSeat !== undefined) {
        collectedBySeat.set(ev.actorSeat, (collectedBySeat.get(ev.actorSeat) ?? 0) + (ev.amount ?? 1));
      } else if (isBombEvent(ev) && ev.actorSeat !== undefined) {
        bombSeats.add(ev.actorSeat);
      }
    }

    // 1. Gold Pickup floating `+N 🪙` popups (offset cleanly above & right of player badge)
    for (const [sid, amt] of collectedBySeat.entries()) {
      const sp = seatPos(sid);
      if (!sp || amt <= 0) continue;
      const p = this.isoProject(sp.x, sp.z, 2.75 + animT * 0.75, m);
      this.drawCalloutBadge(ctx, p.sx + 28, p.sy - 20, `+${amt} 🪙`, '#A16207', '#FEF08A');
    }

    for (const ev of curFrame.events) {
      if (isBombEvent(ev) && ev.x !== undefined && ev.z !== undefined) {
        // 2. Bombs: Parabolic orange arc from thrower -> detonation tile + pulsing 3x3 orange explosion ring!
        const pos = this.isoProject(ev.x, ev.z, 0.4, m);
        const expand = easeOutCubic(animT);
        const pulse = 0.92 + 0.08 * Math.sin(timeSec * 12);

        const thrower = seatPos(ev.actorSeat);
        if (thrower && (thrower.x !== ev.x || thrower.z !== ev.z)) {
          const from = this.isoProject(thrower.x, thrower.z, 1.1, m);
          const midX = (from.sx + pos.sx) * 0.5;
          const midY = Math.min(from.sy, pos.sy) - Math.max(44, Math.hypot(pos.sx - from.sx, pos.sy - from.sy) * 0.38);

          ctx.save();
          ctx.strokeStyle = 'rgba(251, 146, 60, 0.96)';
          ctx.lineWidth = 3.0;
          ctx.setLineDash([7, 4]);
          ctx.lineDashOffset = -timeSec * 38;
          ctx.beginPath();
          ctx.moveTo(from.sx, from.sy);
          ctx.quadraticCurveTo(midX, midY, pos.sx, pos.sy);
          ctx.stroke();
          ctx.setLineDash([]);

          // Bomb orb flying along parabola
          const u = clamp(animT, 0.2, 0.9);
          const ox = (1 - u) * (1 - u) * from.sx + 2 * (1 - u) * u * midX + u * u * pos.sx;
          const oy = (1 - u) * (1 - u) * from.sy + 2 * (1 - u) * u * midY + u * u * pos.sy;
          ctx.fillStyle = '#0F172A';
          ctx.beginPath();
          ctx.arc(ox, oy, 5.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#FB923C';
          ctx.lineWidth = 1.8;
          ctx.stroke();
          ctx.restore();
        }

        // Exact 3x3 isometric diamond footprint around (ev.x, ev.z) + pulsing orange explosion ring
        ctx.save();
        const topCorner = this.isoProject(ev.x - 1.5, ev.z - 1.5, 0.1, m);
        const rightCorner = this.isoProject(ev.x + 1.5, ev.z - 1.5, 0.1, m);
        const botCorner = this.isoProject(ev.x + 1.5, ev.z + 1.5, 0.1, m);
        const leftCorner = this.isoProject(ev.x - 1.5, ev.z + 1.5, 0.1, m);
        ctx.beginPath();
        ctx.moveTo(topCorner.sx, topCorner.sy);
        ctx.lineTo(rightCorner.sx, rightCorner.sy);
        ctx.lineTo(botCorner.sx, botCorner.sy);
        ctx.lineTo(leftCorner.sx, leftCorner.sy);
        ctx.closePath();
        ctx.fillStyle = 'rgba(251, 146, 60, 0.24)';
        ctx.fill();
        ctx.strokeStyle = '#FB923C';
        ctx.lineWidth = 2.4;
        ctx.setLineDash([6, 4]);
        ctx.stroke();
        ctx.setLineDash([]);

        // Pulsing 3x3 orange shockwave ring
        const r = m.tw * (1.5 + expand * 1.9) * pulse;
        const grad = ctx.createRadialGradient(pos.sx, pos.sy, r * 0.1, pos.sx, pos.sy, r);
        grad.addColorStop(0, `rgba(255, 247, 170, ${0.88 * (1 - expand * 0.4)})`);
        grad.addColorStop(0.5, `rgba(251, 146, 60, ${0.68 * (1 - expand * 0.4)})`);
        grad.addColorStop(1, 'rgba(239, 68, 68, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(pos.sx, pos.sy, r, r * 0.56, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = `rgba(253, 224, 71, ${0.95 - expand * 0.45})`;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.ellipse(pos.sx, pos.sy, r * 0.92, r * 0.52, 0, 0, Math.PI * 2);
        ctx.stroke();

        this.drawCalloutBadge(ctx, pos.sx, pos.sy - m.bh * 2.1, '💣 BOOM!', '#EA580C', '#FEF08A');
        ctx.restore();
      } else if (isTileBreakEvent(ev) && ev.x !== undefined && ev.z !== undefined) {
        // 3. Bridge-Break Void Trap: pulsing magenta/red highlight + shattered X + dashed magenta arrow from breaker -> broken tile!
        const tileP = this.isoProject(ev.x, ev.z, 0, m);
        const pulse = 0.86 + 0.14 * Math.sin(timeSec * 9);

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(tileP.sx, tileP.sy - m.th * 1.14 * pulse);
        ctx.lineTo(tileP.sx + m.tw * 1.14 * pulse, tileP.sy);
        ctx.lineTo(tileP.sx, tileP.sy + m.th * 1.14 * pulse);
        ctx.lineTo(tileP.sx - m.tw * 1.14 * pulse, tileP.sy);
        ctx.closePath();
        ctx.fillStyle = 'rgba(232, 121, 249, 0.36)';
        ctx.fill();
        ctx.strokeStyle = '#F43F5E';
        ctx.lineWidth = 2.6;
        ctx.stroke();

        // Shattered crack X inside tile
        ctx.strokeStyle = '#FDF4FF';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(tileP.sx - m.tw * 0.5, tileP.sy - m.th * 0.46);
        ctx.lineTo(tileP.sx + m.tw * 0.5, tileP.sy + m.th * 0.46);
        ctx.moveTo(tileP.sx + m.tw * 0.5, tileP.sy - m.th * 0.46);
        ctx.lineTo(tileP.sx - m.tw * 0.5, tileP.sy + m.th * 0.46);
        ctx.stroke();

        // Dashed magenta arrow from breaker (with prevFrame fallback if breaker also died!) -> broken tile
        const breaker = seatPos(ev.actorSeat);
        if (breaker) {
          const from = this.isoProject(breaker.x, breaker.z, 1.0, m);
          drawArrowLine(from.sx, from.sy, tileP.sx, tileP.sy, '#E879F9', 3.0, true);
        }

        const breakerTag =
          ev.actorSeat !== undefined ? curFrame.players[ev.actorSeat]?.tag ?? '' : '';
        this.drawMiniPill(
          ctx,
          tileP.sx,
          tileP.sy + m.th + 12,
          breakerTag ? `⛏ ${breakerTag} BROKE` : '⛏ BROKEN',
          '#A21CAF',
          '#FDF4FF',
          '#F0ABFC',
        );
        ctx.restore();
      } else if (ev.kind === 'give' && ev.actorSeat !== undefined && ev.targetSeat !== undefined) {
        // 4. Gold Handoffs: Animated golden arc from giver -> teammate with midpoint pill `+N 🪙`!
        const fromWorld = seatPos(ev.actorSeat);
        const toWorld = seatPos(ev.targetSeat);
        if (fromWorld && toWorld) {
          const from = this.isoProject(fromWorld.x, fromWorld.z, 1.05, m);
          const to = this.isoProject(toWorld.x, toWorld.z, 1.05, m);
          const midX = (from.sx + to.sx) * 0.5;
          const midY = Math.min(from.sy, to.sy) - Math.max(30, Math.hypot(to.sx - from.sx, to.sy - from.sy) * 0.25);

          ctx.save();
          ctx.strokeStyle = '#FACC15';
          ctx.lineWidth = 2.8;
          ctx.setLineDash([6, 4]);
          ctx.lineDashOffset = -timeSec * 34;
          ctx.beginPath();
          ctx.moveTo(from.sx, from.sy);
          ctx.quadraticCurveTo(midX, midY, to.sx, to.sy);
          ctx.stroke();
          ctx.setLineDash([]);

          // Animated coin orb traveling along arc
          const u = (timeSec * 1.4) % 1;
          const cx = (1 - u) * (1 - u) * from.sx + 2 * (1 - u) * u * midX + u * u * to.sx;
          const cy = (1 - u) * (1 - u) * from.sy + 2 * (1 - u) * u * midY + u * u * to.sy;
          ctx.fillStyle = '#FACC15';
          ctx.beginPath();
          ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#FEF9C3';
          ctx.lineWidth = 1.2;
          ctx.stroke();

          const amt = ev.amount ?? curFrame.actions[ev.actorSeat]?.amount ?? 1;
          this.drawMiniPill(ctx, midX, midY - 7, `+${amt} 🪙`, '#854D0E', '#FEF08A', '#FACC15');
          ctx.restore();
        }
      } else if (isBedDestroyedEvent(ev) || isBedShieldBrokenEvent(ev)) {
        // 5. Bed Break / Shield Shatter: Glowing crimson strike arrow from attacker -> enemy Bed + shockwave ring!
        const bx = ev.x ?? (ev.targetTeam !== undefined ? curFrame.beds[ev.targetTeam]?.x : undefined);
        const bz = ev.z ?? (ev.targetTeam !== undefined ? curFrame.beds[ev.targetTeam]?.z : undefined);
        if (bx === undefined || bz === undefined) continue;
        const pos = this.isoProject(bx, bz, 0.5, m);

        const att = seatPos(ev.actorSeat);
        if (att && (ev.actorSeat === undefined || !bombSeats.has(ev.actorSeat))) {
          const from = this.isoProject(att.x, att.z, 1.0, m);
          const col = isBedDestroyedEvent(ev) ? '#EF4444' : '#F59E0B';
          drawArrowLine(from.sx, from.sy, pos.sx, pos.sy, col, 3.2, false);
        }

        const expand = easeOutCubic(animT);
        const r = m.tw * (1.4 + expand * 3.4);
        ctx.save();
        if (isBedDestroyedEvent(ev)) {
          ctx.strokeStyle = `rgba(239, 68, 68, ${1 - expand * 0.5})`;
          ctx.lineWidth = 3.8;
          ctx.beginPath();
          ctx.ellipse(pos.sx, pos.sy, r, r * 0.55, 0, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = `rgba(253, 224, 71, ${0.95 - expand * 0.5})`;
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.ellipse(pos.sx, pos.sy, r * 0.65, r * 0.36, 0, 0, Math.PI * 2);
          ctx.stroke();

          this.drawCalloutBadge(ctx, pos.sx, pos.sy - m.bh * 2.6, '🛏 BED DESTROYED!', '#DC2626', '#FFFFFF');
        } else {
          ctx.strokeStyle = `rgba(250, 204, 21, ${1 - expand * 0.5})`;
          ctx.lineWidth = 3.0;
          ctx.beginPath();
          ctx.ellipse(pos.sx, pos.sy, r * 0.85, r * 0.48, 0, 0, Math.PI * 2);
          ctx.stroke();

          this.drawCalloutBadge(ctx, pos.sx, pos.sy - m.bh * 2.4, '🛡 SHIELD SHATTERED!', '#B45309', '#FEF08A');
        }
        ctx.restore();
      } else if (ev.kind === 'kill' || ev.kind === 'void_kill' || ev.kind === 'final_kill') {
        const vic =
          ev.targetSeat !== undefined
            ? prevFrame.players[ev.targetSeat] ?? curFrame.players[ev.targetSeat]
            : undefined;
        const vx = ev.x ?? vic?.x;
        const vz = ev.z ?? vic?.z;
        if (vx === undefined || vz === undefined) continue;
        const pos = this.isoProject(vx, vz, 1.0, m);
        const isFinal = isFinalKillEvent(ev, curFrame);
        const isVoid = ev.kind === 'void_kill';

        ctx.save();
        const burstR = m.tw * (0.95 + easeOutCubic(animT) * 1.45);
        ctx.strokeStyle = isVoid ? '#E879F9' : isFinal ? '#FACC15' : '#FB7185';
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.arc(pos.sx, pos.sy, burstR, 0, Math.PI * 2);
        ctx.stroke();

        const label = isVoid
          ? isFinal
            ? '🕳️ VOID FINAL!'
            : '🕳️ VOID KO!'
          : isFinal
            ? '💀 FINAL KILL!'
            : '⚔ KO!';
        const bg = isVoid ? '#7E22CE' : isFinal ? '#B91C1C' : '#334155';
        this.drawCalloutBadge(ctx, pos.sx, pos.sy - m.bh * 2.2, label, bg, '#FEF08A');
        ctx.restore();
      } else if (isAttackHitEvent(ev) && ev.actorSeat !== undefined && ev.targetSeat !== undefined) {
        // 6. Melee (`attack_hit`): Bright slash arrow from attacker -> victim + bold floating red `-1 ❤️` or `-2 ❤️`!
        const att = seatPos(ev.actorSeat);
        const vic = seatPos(ev.targetSeat);
        if (!att || !vic) continue;
        const a = this.isoProject(att.x, att.z, 0.95, m);
        const b = this.isoProject(vic.x, vic.z, 0.95, m);
        const isBombSplash = ev.detail.toLowerCase().includes('bomb');

        ctx.save();
        if (!isBombSplash) {
          ctx.strokeStyle = 'rgba(248, 113, 113, 0.5)';
          ctx.lineWidth = 6.5;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(a.sx, a.sy);
          ctx.lineTo(b.sx, b.sy);
          ctx.stroke();
          drawArrowLine(a.sx, a.sy, b.sx, b.sy, '#FEF08A', 2.6, false);
        }

        ctx.fillStyle = '#EF4444';
        ctx.beginPath();
        ctx.arc(b.sx, b.sy, 5, 0, Math.PI * 2);
        ctx.fill();

        const dmg =
          ev.amount ??
          (() => {
            const mDmg = ev.detail.match(/for\s+(\d+)\s+dmg/i);
            return mDmg ? Number(mDmg[1]) : 1;
          })();

        this.drawCalloutBadge(
          ctx,
          b.sx + 20,
          b.sy - 28 - animT * 8,
          `-${dmg} ❤️`,
          '#DC2626',
          '#FFFFFF',
        );
        ctx.restore();
      }
    }
  }

  private drawIsoGridGuides(ctx: CanvasRenderingContext2D, m: IsoMetrics): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 0.8;
    for (let i = 0; i <= MAP_SIZE; i += 5) {
      const a = this.isoProject(i, 0, 0, m);
      const b = this.isoProject(i, MAP_SIZE - 1, 0, m);
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      ctx.stroke();

      const c = this.isoProject(0, i, 0, m);
      const d = this.isoProject(MAP_SIZE - 1, i, 0, m);
      ctx.beginPath();
      ctx.moveTo(c.sx, c.sy);
      ctx.lineTo(d.sx, d.sy);
      ctx.stroke();
    }
    ctx.restore();
  }

  private compute2DMetrics(): Grid2DMetrics {
    const safeTop = 68;
    const safeBottom = 96;
    const availW = this.cssW - 60;
    const availH = this.cssH - safeTop - safeBottom;
    const cell = (Math.min(availW, availH) / MAP_SIZE) * this.userZoom;
    const gridPx = cell * MAP_SIZE;
    const ox = (this.cssW - gridPx) * 0.5 + this.userPanX;
    const oy = safeTop + (availH - gridPx) * 0.5 + this.userPanY;
    return { ox, oy, cell };
  }

  private renderTactical2D(
    ctx: CanvasRenderingContext2D,
    params: RenderParams,
    tiles: readonly TileKind[],
    prevFrame: ReplayFrame,
    curFrame: ReplayFrame,
    frac: number,
    visionSources: Array<{ x: number; z: number; team: TeamId }> | null,
    visionR: number,
  ): void {
    const g = this.compute2DMetrics();

    ctx.save();
    ctx.fillStyle = 'rgba(13, 27, 56, 0.58)';
    this.roundRect(ctx, g.ox - 8, g.oy - 8, g.cell * MAP_SIZE + 16, g.cell * MAP_SIZE + 16, 12);
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 197, 255, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 0.6;
    for (let i = 0; i <= MAP_SIZE; i += 2) {
      ctx.beginPath();
      ctx.moveTo(g.ox + i * g.cell, g.oy);
      ctx.lineTo(g.ox + i * g.cell, g.oy + MAP_SIZE * g.cell);
      ctx.moveTo(g.ox, g.oy + i * g.cell);
      ctx.lineTo(g.ox + MAP_SIZE * g.cell, g.oy + i * g.cell);
      ctx.stroke();
    }

    // Non-void tiles
    for (let z = 0; z < MAP_SIZE; z++) {
      for (let x = 0; x < MAP_SIZE; x++) {
        const tile = tiles[z * MAP_SIZE + x]!;
        if (tile === 'void') continue;
        const tx = g.ox + x * g.cell;
        const ty = g.oy + z * g.cell;
        const vis = this.isTileVisible(x, z, visionSources, visionR);

        let fill = '#5CC238';
        if (tile.startsWith('island_') || tile.startsWith('bed_')) {
          fill = tile.startsWith('bed_') || isIslandInnerCourtyard(x, z, tile) ? '#E2CC94' : '#5CC238';
        } else if (tile === 'gold_pad') fill = '#64748B';
        else if (tile === 'stone') fill = '#94A3B8';
        else if (tile === 'obsidian_trim') fill = '#2E1C47';
        else if (tile === 'wool_0') fill = TEAM_HEX[0];
        else if (tile === 'wool_1') fill = TEAM_HEX[1];
        else if (tile === 'wool_2') fill = TEAM_HEX[2];
        else if (tile === 'wool_3') fill = TEAM_HEX[3];

        ctx.fillStyle = fill;
        ctx.fillRect(tx + 0.4, ty + 0.4, g.cell - 0.8, g.cell - 0.8);

        if (!vis) {
          ctx.fillStyle = 'rgba(13, 24, 46, 0.62)';
          ctx.fillRect(tx, ty, g.cell, g.cell);
        }
      }
    }

    if (params.overlays.gridCoords) {
      ctx.save();
      ctx.font = '600 9.5px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < MAP_SIZE; i += 5) {
        ctx.fillText(String(i), g.ox + (i + 0.5) * g.cell, g.oy - 14);
        ctx.fillText(String(i), g.ox - 14, g.oy + (i + 0.5) * g.cell);
      }
      ctx.restore();
    }

    // Fog-of-war Euclidean vision rings
    if (visionSources) {
      ctx.save();
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.78)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 4]);
      for (const s of visionSources) {
        ctx.beginPath();
        ctx.arc(g.ox + (s.x + 0.5) * g.cell, g.oy + (s.z + 0.5) * g.cell, visionR * g.cell, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Gold Pads (coins only when pad.gold > 0, else dim dashed empty socket!)
    for (const pad of curFrame.goldPads) {
      if (!this.isTileVisible(pad.x, pad.z, visionSources, visionR)) continue;
      const gx = g.ox + (pad.x + 0.5) * g.cell;
      const gy = g.oy + (pad.z + 0.5) * g.cell;
      if (pad.gold <= 0) {
        ctx.save();
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.35)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.arc(gx, gy, g.cell * 0.36, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.fillStyle = '#FACC15';
        ctx.beginPath();
        ctx.arc(gx, gy, g.cell * 0.38, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#FEF9C3';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        this.drawMiniPill(ctx, gx, gy - g.cell * 0.55, `🪙${pad.gold}`, '#854D0E', '#FEF08A', '#FACC15');
      }
    }

    // Beds
    for (const bed of curFrame.beds) {
      const bx = g.ox + (bed.x + 0.5) * g.cell;
      const by = g.oy + (bed.z + 0.5) * g.cell;
      if (bed.alive) {
        const showShield =
          !visionSources ||
          this.isTileVisible(bed.x, bed.z, visionSources, visionR) ||
          visionSources.some((s) => s.team === bed.team);
        if (showShield && bed.shield) {
          ctx.strokeStyle = '#FACC15';
          ctx.lineWidth = 2.6;
          ctx.strokeRect(bx - g.cell * 0.62, by - g.cell * 0.62, g.cell * 1.24, g.cell * 1.24);
        }
        ctx.fillStyle = TEAM_HEX[bed.team];
        ctx.fillRect(bx - g.cell * 0.42, by - g.cell * 0.42, g.cell * 0.84, g.cell * 0.84);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(bx - g.cell * 0.42, by - g.cell * 0.42, g.cell * 0.3, g.cell * 0.84);
      } else {
        ctx.strokeStyle = '#EF4444';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(bx - g.cell * 0.4, by - g.cell * 0.4);
        ctx.lineTo(bx + g.cell * 0.4, by + g.cell * 0.4);
        ctx.moveTo(bx + g.cell * 0.4, by - g.cell * 0.4);
        ctx.lineTo(bx - g.cell * 0.4, by + g.cell * 0.4);
        ctx.stroke();
      }
    }

    // Center Gold Mine Label in 2D
    this.drawLandmarkPill(
      ctx,
      g.ox + 15 * g.cell,
      g.oy + 19.2 * g.cell,
      '🪙 CENTER GOLD MINE (+4/TURN)',
      'rgba(42, 26, 8, 0.92)',
      '#FACC15',
      '#FEF08A',
    );

    // Players
    const interpPlayers = this.getInterpolatedPlayers(prevFrame, curFrame, frac);
    const perspectiveTeam = teamForPerspective(params.perspective);
    for (const item of interpPlayers) {
      const { p, x, z } = item;
      const isFriendly =
        !visionSources ||
        (params.perspective === 'seat'
          ? p.seatId === params.selectedSeat ||
            p.team === curFrame.players[params.selectedSeat]?.team
          : p.team === perspectiveTeam);
      if (!isFriendly && !this.isTileVisible(x, z, visionSources, visionR)) continue;

      const px = g.ox + (x + 0.5) * g.cell;
      const py = g.oy + (z + 0.5) * g.cell;
      const r = Math.max(8, g.cell * 0.46);

      if (p.status === 'eliminated') {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
        ctx.beginPath();
        ctx.arc(px, py, r * 0.85, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = '700 11px sans-serif';
        ctx.fillStyle = '#CBD5E1';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('☠', px, py);
      } else {
        ctx.save();
        if (p.status === 'respawning') ctx.globalAlpha = 0.5;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fillStyle = TEAM_HEX[p.team];
        ctx.fill();
        ctx.strokeStyle =
          p.seatId === params.selectedSeat
            ? '#FDE047'
            : p.hasGoldSword
              ? '#FACC15'
              : '#FFFFFF';
        ctx.lineWidth = p.seatId === params.selectedSeat || p.hasGoldSword ? 2.8 : 1.8;
        ctx.stroke();

        ctx.font = '800 9.5px "JetBrains Mono", monospace';
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(p.tag, px, py + 0.5);
        ctx.restore();

        if (p.status === 'alive') {
          this.drawHeartsRow(ctx, px, py - r - 8, p.hp, p.maxHp || 3, 0.72);
          if (p.gold > 0 || p.bombs > 0) {
            const parts: string[] = [];
            if (p.gold > 0) parts.push(`🪙${p.gold}`);
            if (p.bombs > 0) parts.push(p.bombs > 1 ? `💣${p.bombs}` : '💣');
            this.drawMiniPill(ctx, px, py + r + 9, parts.join(' '), '#713F12', '#FEF08A', '#FACC15');
          }
          const actionPill = this.resolvePlayerActionPill(p, curFrame);
          if (actionPill) {
            this.drawActionPill(
              ctx,
              px,
              py - r - 23,
              actionPill.text,
              actionPill.bg,
              actionPill.fg,
              actionPill.border,
            );
          }
        }
      }

      this.playerHitboxes.push({ seatId: p.seatId, sx: px, sy: py, r: Math.max(14, r + 4) });
    }

    // 2D VFX for Bombs, Void Traps, Melee Strikes & Gold Handoffs
    const seat2D = (sid?: SeatId) => {
      if (sid === undefined) return null;
      const cur = curFrame.players[sid];
      const prev = prevFrame.players[sid];
      const pt = cur && cur.status === 'alive' ? cur : prev ?? cur;
      return pt ? { x: g.ox + (pt.x + 0.5) * g.cell, y: g.oy + (pt.z + 0.5) * g.cell } : null;
    };

    for (const ev of curFrame.events) {
      if (isBombEvent(ev) && ev.x !== undefined && ev.z !== undefined) {
        const tx = g.ox + (ev.x + 0.5) * g.cell;
        const ty = g.oy + (ev.z + 0.5) * g.cell;
        ctx.save();
        ctx.fillStyle = 'rgba(251, 146, 60, 0.25)';
        ctx.fillRect(g.ox + (ev.x - 1) * g.cell, g.oy + (ev.z - 1) * g.cell, g.cell * 3, g.cell * 3);
        ctx.strokeStyle = '#FB923C';
        ctx.lineWidth = 2.4;
        ctx.strokeRect(g.ox + (ev.x - 1) * g.cell, g.oy + (ev.z - 1) * g.cell, g.cell * 3, g.cell * 3);
        const from = seat2D(ev.actorSeat);
        if (from) {
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(from.x, from.y);
          ctx.lineTo(tx, ty);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        this.drawCalloutBadge(ctx, tx, ty - g.cell * 1.4, '💣 BOOM!', '#EA580C', '#FEF08A');
        ctx.restore();
      } else if (isTileBreakEvent(ev) && ev.x !== undefined && ev.z !== undefined) {
        const tx = g.ox + (ev.x + 0.5) * g.cell;
        const ty = g.oy + (ev.z + 0.5) * g.cell;
        ctx.save();
        ctx.fillStyle = 'rgba(232, 121, 249, 0.36)';
        ctx.fillRect(g.ox + ev.x * g.cell, g.oy + ev.z * g.cell, g.cell, g.cell);
        ctx.strokeStyle = '#F43F5E';
        ctx.lineWidth = 2.2;
        ctx.strokeRect(g.ox + ev.x * g.cell, g.oy + ev.z * g.cell, g.cell, g.cell);
        const from = seat2D(ev.actorSeat);
        if (from) {
          ctx.strokeStyle = '#E879F9';
          ctx.setLineDash([5, 3]);
          ctx.beginPath();
          ctx.moveTo(from.x, from.y);
          ctx.lineTo(tx, ty);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      } else if (ev.kind === 'give' && ev.actorSeat !== undefined && ev.targetSeat !== undefined) {
        const a = seat2D(ev.actorSeat);
        const b = seat2D(ev.targetSeat);
        if (a && b) {
          ctx.save();
          ctx.strokeStyle = '#FACC15';
          ctx.lineWidth = 2.2;
          ctx.setLineDash([5, 3]);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          ctx.setLineDash([]);
          this.drawMiniPill(ctx, (a.x + b.x) / 2, (a.y + b.y) / 2 - 8, `+${ev.amount ?? 1} 🪙`, '#854D0E', '#FEF08A', '#FACC15');
          ctx.restore();
        }
      } else if (isAttackHitEvent(ev) && ev.actorSeat !== undefined && ev.targetSeat !== undefined) {
        const a = seat2D(ev.actorSeat);
        const b = seat2D(ev.targetSeat);
        if (a && b) {
          ctx.save();
          ctx.strokeStyle = '#FDE047';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          const dmg = ev.amount ?? 1;
          this.drawMiniPill(ctx, b.x + 18, b.y - 12, `-${dmg} ❤️`, '#DC2626', '#FFFFFF');
          ctx.restore();
        }
      }
    }
  }

  private resolvePlayerActionPill(
    p: PlayerSnapshot,
    frame: ReplayFrame,
  ): { text: string; bg: string; fg: string; border: string } | null {
    if (frame.beat <= 0 || p.status !== 'alive') return null;
    const act = frame.actions[p.seatId];
    const seatEvents = frame.events.filter((e) => e.actorSeat === p.seatId);

    // Truthful engine outcomes first!
    if (seatEvents.some((e) => isBombEvent(e))) {
      return { text: 'BOMB!', bg: '#EA580C', fg: '#FEF08A', border: '#FDBA74' };
    }
    if (seatEvents.some((e) => isBedDestroyedEvent(e) || isBedShieldBrokenEvent(e))) {
      return { text: 'BREAK BED!', bg: '#EF4444', fg: '#FEF08A', border: '#FFFFFF' };
    }
    if (seatEvents.some((e) => isTileBreakEvent(e))) {
      return { text: 'VOID TRAP!', bg: '#C026D3', fg: '#FAE8FF', border: '#F0ABFC' };
    }
    if (seatEvents.some((e) => isAttackHitEvent(e) || e.kind === 'kill' || e.kind === 'void_kill')) {
      return { text: 'FIGHT!', bg: '#DC2626', fg: '#FFFFFF', border: '#FCA5A5' };
    }
    const buyEv = seatEvents.find((e) => e.kind === 'buy');
    if (buyEv) {
      const item = (buyEv.item ?? act?.item ?? '').toLowerCase();
      if (item === 'sword') {
        return { text: 'GOLD SWORD!', bg: '#B45309', fg: '#FEF08A', border: '#FACC15' };
      }
      if (item === 'bomb') {
        return { text: 'BUY BOMB', bg: '#C2410C', fg: '#FFEDD5', border: '#FB923C' };
      }
      if (item === 'shield') {
        return { text: 'SHIELD BED', bg: '#0E7490', fg: '#ECFEFF', border: '#67E8F9' };
      }
      return { text: 'SHOP BUY', bg: '#B45309', fg: '#FEF08A', border: '#FACC15' };
    }
    const giveEv = seatEvents.find((e) => e.kind === 'give');
    if (giveEv) {
      const amt = giveEv.amount ?? act?.amount ?? 1;
      return { text: `GIFT +${amt}🪙`, bg: '#0F766E', fg: '#FEF08A', border: '#5EEAD4' };
    }
    if (seatEvents.some((e) => e.kind === 'bridge_place')) {
      return { text: 'BRIDGING', bg: TEAM_HEX[p.team], fg: '#FFFFFF', border: '#FFFFFF' };
    }

    // Fallback to action intent if it didn't fail (skip boring move/wait!)
    if (!act || seatEvents.some((e) => e.kind === 'action_failed')) return null;
    if (act.op === 'wait' || act.op === 'move') return null;

    switch (act.op) {
      case 'bridge':
        return { text: 'BRIDGING', bg: TEAM_HEX[p.team], fg: '#FFFFFF', border: '#FFFFFF' };
      case 'attack':
        return act.target?.toLowerCase().includes('bed')
          ? { text: 'BREAK BED!', bg: '#EF4444', fg: '#FEF08A', border: '#FFFFFF' }
          : { text: 'FIGHT!', bg: '#DC2626', fg: '#FFFFFF', border: '#FCA5A5' };
      case 'break':
        return { text: 'VOID TRAP!', bg: '#C026D3', fg: '#FAE8FF', border: '#F0ABFC' };
      case 'bomb':
        return { text: 'BOMB!', bg: '#EA580C', fg: '#FEF08A', border: '#FDBA74' };
      case 'buy':
        if (act.item === 'sword') return { text: 'GOLD SWORD!', bg: '#B45309', fg: '#FEF08A', border: '#FACC15' };
        if (act.item === 'bomb') return { text: 'BUY BOMB', bg: '#C2410C', fg: '#FFEDD5', border: '#FB923C' };
        if (act.item === 'shield') return { text: 'SHIELD BED', bg: '#0E7490', fg: '#ECFEFF', border: '#67E8F9' };
        return null;
      case 'give':
        return { text: `GIFT +${act.amount ?? 1}🪙`, bg: '#0F766E', fg: '#FEF08A', border: '#5EEAD4' };
      default:
        return null;
    }
  }

  private drawPlayerTagAndGear(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    tagLabel: string,
    tagBg: string,
    gold: number,
    bombs: number,
  ): void {
    ctx.save();
    ctx.font = '800 9.5px "JetBrains Mono", monospace';
    const h = 15;
    const gap = 3;
    const coinR = 4.3;

    const tagW = ctx.measureText(tagLabel).width + 9;
    const goldTxt = gold > 0 ? `🪙${gold}` : '';
    const bombTxt = bombs > 0 ? (bombs > 1 ? `💣${bombs}` : '💣') : '';
    const goldW = goldTxt ? this.measureRichText(ctx, goldTxt, coinR) + 9 : 0;
    const bombW = bombTxt ? ctx.measureText(bombTxt).width + 7 : 0;

    let totalW = tagW;
    if (goldW > 0) totalW += gap + goldW;
    if (bombW > 0) totalW += gap + bombW;

    let cursorX = cx - totalW / 2;

    // Callsign pill
    ctx.fillStyle = tagBg;
    this.roundRect(ctx, cursorX, cy - h / 2, tagW, h, 4);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tagLabel, cursorX + tagW / 2, cy + 0.5);
    cursorX += tagW;

    // Gold Coin Badge (`🪙N`) inline right beside callsign whenever gold > 0 (bright vector gold coin!)
    if (goldW > 0) {
      cursorX += gap;
      ctx.fillStyle = '#854D0E';
      this.roundRect(ctx, cursorX, cy - h / 2, goldW, h, 4);
      ctx.fill();
      ctx.strokeStyle = '#FACC15';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.fillStyle = '#FEF08A';
      this.fillRichTextCentered(ctx, goldTxt, cursorX + goldW / 2, cy + 0.5, coinR);
      cursorX += goldW;
    }

    // Bomb badge (`💣`) inline whenever bombs > 0
    if (bombW > 0) {
      cursorX += gap;
      ctx.fillStyle = '#9A3412';
      this.roundRect(ctx, cursorX, cy - h / 2, bombW, h, 4);
      ctx.fill();
      ctx.strokeStyle = '#FB923C';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.fillStyle = '#FFEDD5';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(bombTxt, cursorX + bombW / 2, cy + 0.5);
    }

    ctx.restore();
  }

  private drawActionPill(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    text: string,
    bg: string,
    fg: string,
    border: string,
  ): void {
    ctx.save();
    ctx.font = '800 8.8px "Plus Jakarta Sans", sans-serif';
    const coinR = 4.0;
    const w = this.measureRichText(ctx, text, coinR) + 11;
    const h = 15;
    ctx.fillStyle = bg;
    this.roundRect(ctx, cx - w / 2, cy - h / 2, w, h, 4.5);
    ctx.fill();
    ctx.strokeStyle = border;
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.fillStyle = fg;
    this.fillRichTextCentered(ctx, text, cx, cy + 0.5, coinR);
    ctx.restore();
  }

  private drawBeatZeroIntroCard(
    ctx: CanvasRenderingContext2D,
    params: RenderParams,
    frameFloat: number,
  ): void {
    const alpha = frameFloat <= 0.15 ? 1 : clamp(1 - (frameFloat - 0.15) / 0.8, 0, 1);
    if (alpha <= 0.01) return;

    const cardW = Math.min(this.cssW - 44, 790);
    const cardH = 240;
    const x = (this.cssW - cardW) * 0.5;
    const y = Math.max(72, (this.cssH - cardH) * 0.48);

    ctx.save();
    ctx.globalAlpha = alpha;

    ctx.shadowColor = 'rgba(6, 12, 28, 0.62)';
    ctx.shadowBlur = 30;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = 'rgba(11, 19, 38, 0.92)';
    this.roundRect(ctx, x, y, cardW, cardH, 16);
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.78)';
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Title
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 24px "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText('SKY SIEGE · 4-TEAM MINECRAFT VOXEL ARENA', this.cssW * 0.5, y + 36);

    // Subtitle
    ctx.font = '800 11.5px "JetBrains Mono", monospace';
    ctx.fillStyle = '#FDE047';
    this.fillRichTextCentered(
      ctx,
      '1 CURRENCY (🪙 GOLD) · 3 HEARTS (❤️❤️❤️) · BREAK BEDS = PERMADEATH · LAST TEAM STANDING',
      this.cssW * 0.5,
      y + 66,
      5.2,
    );

    // Subtle divider
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 24, y + 85);
    ctx.lineTo(x + cardW - 24, y + 85);
    ctx.stroke();

    // 3 Crisp Rule Pills (weighted widths so the middle shop pill has comfortable breathing room!)
    const rules = [
      { text: '🪙 Center Mine = +4 Gold/turn', border: 'rgba(250, 204, 21, 0.65)', weight: 1.0 },
      {
        text: '⚔️ 5🪙 Gold Sword (2❤️) · 4🪙 Bomb · 2🪙 Shield',
        border: 'rgba(251, 146, 60, 0.68)',
        weight: 1.58,
      },
      { text: '🕳️ Snap Wool Bridges = Void KO', border: 'rgba(232, 121, 249, 0.68)', weight: 1.02 },
    ];
    const ruleGap = 8;
    const totalRuleW = cardW - 48 - ruleGap * 2;
    const sumWeight = rules.reduce((s, r) => s + r.weight, 0);
    const ruleY = y + 98;
    const ruleH = 31;

    ctx.font = '700 11px "Plus Jakarta Sans", sans-serif';
    let rx = x + 24;
    for (const r of rules) {
      const rw = (totalRuleW * r.weight) / sumWeight;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
      this.roundRect(ctx, rx, ruleY, rw, ruleH, 8);
      ctx.fill();
      ctx.strokeStyle = r.border;
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.fillStyle = '#F8FAFC';
      this.fillRichTextCentered(ctx, r.text, rx + rw * 0.5, ruleY + ruleH * 0.5 + 0.5, 4.8);
      rx += rw + ruleGap;
    }

    // 4 Color-Coded Team Pills reading meta.teamModels
    const gridGapX = 12;
    const gridGapY = 9;
    const pillW = (cardW - 48 - gridGapX) / 2;
    const pillH = 34;
    const gridY = y + 144;

    for (let t = 0; t < 4; t++) {
      const col = t % 2;
      const row = Math.floor(t / 2);
      const px = x + 24 + col * (pillW + gridGapX);
      const py = gridY + row * (pillH + gridGapY);
      const teamName = TEAM_NAMES[t]!.toUpperCase();
      const model = formatModelName(params.replay.teamModels[t as TeamId], true);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      this.roundRect(ctx, px, py, pillW, pillH, 8);
      ctx.fill();
      ctx.strokeStyle = TEAM_HEX[t as TeamId];
      ctx.lineWidth = 1.7;
      ctx.stroke();

      ctx.fillStyle = TEAM_HEX[t as TeamId];
      this.roundRect(ctx, px + 8, py + 7, 8, pillH - 14, 3);
      ctx.fill();

      ctx.textAlign = 'left';
      ctx.font = '800 12.5px "Plus Jakarta Sans", sans-serif';
      ctx.fillStyle = TEAM_LIGHT_HEX[t as TeamId];
      const prefix = `${teamName}: `;
      ctx.fillText(prefix, px + 24, py + pillH * 0.5 + 0.5);
      const prefixW = ctx.measureText(prefix).width;

      ctx.font = '700 12.5px "JetBrains Mono", monospace';
      ctx.fillStyle = '#FFFFFF';
      const maxLen = 26;
      const cleanModel = model.length > maxLen ? `${model.slice(0, maxLen - 1)}…` : model;
      ctx.fillText(cleanModel, px + 24 + prefixW, py + pillH * 0.5 + 0.5);
    }

    ctx.restore();
  }

  private drawBroadcastBanners(
    ctx: CanvasRenderingContext2D,
    params: RenderParams,
    frame: ReplayFrame,
  ): void {
    if (frame.beat <= 0) return;

    let headline: { text: string; bg: string; border: string; glow: string } | null = null;

    const matchEnd = frame.events.find((e) => e.kind === 'match_end');
    const suddenDeath = frame.events.find((e) => e.kind === 'sudden_death');
    const bedBreak = frame.events.find((e) => isBedDestroyedEvent(e));
    const voidKills = frame.events.filter((e) => e.kind === 'void_kill');
    const voidKill = voidKills[0];
    const finalKill = frame.events.find((e) => isFinalKillEvent(e, frame));
    const bombEv = frame.events.find((e) => isBombEvent(e));
    const shieldBreak = frame.events.find((e) => isBedShieldBrokenEvent(e));

    const seatTag = (sid?: SeatId) =>
      sid !== undefined ? frame.players[sid]?.tag ?? `S${sid}` : 'PLAYER';

    if (matchEnd) {
      const winner = params.replay.record.finalResult?.winnerTeam ?? matchEnd.targetTeam;
      const winText =
        winner !== null && winner !== undefined
          ? `🏆 ${TEAM_NAMES[winner].toUpperCase()} WINS SKY SIEGE! (${formatModelName(params.replay.teamModels[winner], true)})`
          : '🏆 SKY SIEGE COMPLETE!';
      headline = {
        text: winText,
        bg: 'rgba(13, 21, 42, 0.96)',
        border: winner !== null && winner !== undefined ? TEAM_HEX[winner] : '#FACC15',
        glow: 'rgba(250, 204, 21, 0.5)',
      };
    } else if (suddenDeath) {
      headline = {
        text: '🔥 SUDDEN DEATH — ALL BEDS SHATTERED!',
        bg: 'rgba(127, 29, 29, 0.95)',
        border: '#FB923C',
        glow: 'rgba(239, 68, 68, 0.55)',
      };
    } else if (bedBreak) {
      const actor = seatTag(bedBreak.actorSeat);
      const targetTeam =
        bedBreak.targetTeam !== undefined
          ? TEAM_NAMES[bedBreak.targetTeam].toUpperCase()
          : 'ENEMY';
      headline = {
        text: `🛏️ ${actor} DESTROYED ${targetTeam}'S BED! (PERMADEATH!)`,
        bg: 'rgba(153, 27, 27, 0.95)',
        border: '#FCA5A5',
        glow: 'rgba(239, 68, 68, 0.58)',
      };
    } else if (voidKill) {
      if (voidKills.length >= 2) {
        const countWord = voidKills.length >= 3 ? 'TRIPLE' : 'DOUBLE';
        const actors = Array.from(new Set(voidKills.map((e) => seatTag(e.actorSeat)))).join(' & ');
        const victims = voidKills.map((e) => seatTag(e.targetSeat)).join(', ');
        const anyFinal = voidKills.some((e) => isFinalKillEvent(e, frame));
        headline = {
          text: `🕳️ ${countWord} VOID TRAP! ${actors} DROPPED ${victims}!${anyFinal ? ' (FINAL!)' : ''}`,
          bg: 'rgba(88, 28, 135, 0.95)',
          border: '#E879F9',
          glow: 'rgba(192, 132, 252, 0.58)',
        };
      } else {
        const actor = seatTag(voidKill.actorSeat);
        const victim = seatTag(voidKill.targetSeat);
        const suffix = isFinalKillEvent(voidKill, frame) ? ' (FINAL!)' : '';
        headline = {
          text: `🕳️ VOID TRAP! ${actor} DROPPED ${victim}!${suffix}`,
          bg: 'rgba(88, 28, 135, 0.94)',
          border: '#E879F9',
          glow: 'rgba(192, 132, 252, 0.52)',
        };
      }
    } else if (finalKill) {
      const victim = seatTag(finalKill.targetSeat);
      headline = {
        text: `💀 FINAL KILL! ${victim} ELIMINATED!`,
        bg: 'rgba(30, 27, 75, 0.95)',
        border: '#FACC15',
        glow: 'rgba(250, 204, 21, 0.48)',
      };
    } else if (bombEv) {
      const actor = seatTag(bombEv.actorSeat);
      headline = {
        text: `💣 BOMB BLAST BY ${actor}!`,
        bg: 'rgba(154, 52, 18, 0.95)',
        border: '#FDE047',
        glow: 'rgba(251, 146, 60, 0.55)',
      };
    } else if (shieldBreak) {
      const actor = seatTag(shieldBreak.actorSeat);
      const targetTeam =
        shieldBreak.targetTeam !== undefined
          ? TEAM_NAMES[shieldBreak.targetTeam].toUpperCase()
          : 'ENEMY';
      headline = {
        text: `🛡️ ${actor} SHATTERED ${targetTeam}'S BED SHIELD!`,
        bg: 'rgba(120, 53, 15, 0.94)',
        border: '#FACC15',
        glow: 'rgba(250, 204, 21, 0.45)',
      };
    }

    if (!headline) return;

    ctx.save();
    ctx.font = '800 15px "Plus Jakarta Sans", sans-serif';
    const padX = 22;
    const w = Math.min(this.cssW - 36, ctx.measureText(headline.text).width + padX * 2);
    const h = 38;
    const x = (this.cssW - w) * 0.5;
    const y = 62;

    ctx.shadowColor = headline.glow;
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = headline.bg;
    this.roundRect(ctx, x, y, w, h, 11);
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = headline.border;
    ctx.lineWidth = 2.4;
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(headline.text, this.cssW * 0.5, y + h * 0.5 + 0.5);
    ctx.restore();
  }

  private drawMiniPill(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    text: string,
    bg: string,
    fg: string,
    border?: string,
  ): void {
    ctx.save();
    ctx.font = '800 9.5px "JetBrains Mono", monospace';
    const coinR = 4.3;
    const w = this.measureRichText(ctx, text, coinR) + 9;
    const h = 15;
    ctx.fillStyle = bg;
    this.roundRect(ctx, cx - w / 2, cy - h / 2, w, h, 4.5);
    ctx.fill();
    if (border) {
      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.fillStyle = fg;
    this.fillRichTextCentered(ctx, text, cx, cy + 0.5, coinR);
    ctx.restore();
  }

  private drawCalloutBadge(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    text: string,
    bg: string,
    fg: string,
  ): void {
    ctx.save();
    ctx.font = '800 11.5px "Plus Jakarta Sans", sans-serif';
    const coinR = 5.0;
    const w = this.measureRichText(ctx, text, coinR) + 15;
    const h = 22;
    ctx.fillStyle = bg;
    this.roundRect(ctx, cx - w / 2, cy - h / 2, w, h, 6);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.82)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = fg;
    this.fillRichTextCentered(ctx, text, cx, cy + 0.5, coinR);
    ctx.restore();
  }

  private roundRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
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
