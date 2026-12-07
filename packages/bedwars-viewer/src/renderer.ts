/**
 * Minecraft-style 3D Isometric Voxel & Tactical 2D Broadcast Renderer
 * for 4-Team BedWars (42x42 floating sky arena).
 */

import { isBedBrokenEvent, isFinalKillEvent } from './replay-loader';
import {
  MAP_SIZE,
  TEAM_DARK_HEX,
  TEAM_HEX,
  TEAM_LIGHT_HEX,
  TEAM_NAMES,
  type CameraMode,
  type FogPerspective,
  type LoadedReplay,
  type ReplayBedSnapshot,
  type ReplayFrame,
  type ReplayGeneratorSnapshot,
  type ReplayPlayerSnapshot,
  type SeatId,
  type TeamId,
  type TileKind,
  type ViewerOverlays,
} from './types';

export interface RenderParams {
  replay: LoadedReplay;
  frameFloat: number; // continuous index 0 .. frames.length - 1
  timeSec: number;
  cameraMode: CameraMode;
  autoCam: boolean;
  perspective: FogPerspective;
  selectedSeat: SeatId;
  overlays: ViewerOverlays;
}

interface Cloud {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  w: number;
  h: number;
  speed: number;
  layer: 'far' | 'below';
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

function isIslandInnerCourtyard(x: number, z: number, tile: TileKind): boolean {
  if (tile === 'island_0') return x >= 5 && x <= 9 && z >= 5 && z <= 9;
  if (tile === 'island_1') return x >= 32 && x <= 36 && z >= 5 && z <= 9;
  if (tile === 'island_2') return x >= 32 && x <= 36 && z >= 32 && z <= 36;
  if (tile === 'island_3') return x >= 5 && x <= 9 && z >= 32 && z <= 36;
  return false;
}

function teamForPerspective(p: FogPerspective): TeamId | null {
  if (p === 'red') return 0;
  if (p === 'blue') return 1;
  if (p === 'green') return 2;
  if (p === 'yellow') return 3;
  return null;
}

export class BedwarsRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  private cssW = 1280;
  private cssH = 720;
  private dpr = 1;

  // User camera pan/zoom
  private userZoom = 1;
  private userPanX = 0;
  private userPanY = 0;

  // Auto-cam smoothed state (world coordinates & zoom)
  private autoFocusX = 20.5;
  private autoFocusZ = 20.5;
  private autoZoom = 1.0;

  // Hitboxes from last rendered frame for click-to-select players
  private playerHitboxes: PlayerHitbox[] = [];

  private readonly clouds: Cloud[] = [
    { x: 0.08, y: 0.14, w: 120, h: 24, speed: 0.0045, layer: 'far', alpha: 0.36 },
    { x: 0.34, y: 0.09, w: 150, h: 26, speed: 0.0032, layer: 'far', alpha: 0.28 },
    { x: 0.68, y: 0.16, w: 130, h: 24, speed: 0.0041, layer: 'far', alpha: 0.34 },
    { x: 0.91, y: 0.11, w: 105, h: 20, speed: 0.0052, layer: 'far', alpha: 0.25 },
    { x: 0.14, y: 0.72, w: 170, h: 28, speed: 0.0062, layer: 'below', alpha: 0.22 },
    { x: 0.52, y: 0.84, w: 200, h: 30, speed: 0.0055, layer: 'below', alpha: 0.2 },
    { x: 0.82, y: 0.66, w: 155, h: 26, speed: 0.0068, layer: 'below', alpha: 0.24 },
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
    this.autoFocusX = 20.5;
    this.autoFocusZ = 20.5;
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

    // Frame we are arriving at (or currently displaying)
    const activeIdx = frac > 0.02 ? nextIdx : curIdx;
    const prevFrame = frames[curIdx]!;
    const curFrame = frames[activeIdx]!;
    const tiles = params.replay.tilesByFrame[activeIdx]!;

    const suddenDeath = curFrame.beat >= params.replay.record.config.suddenDeathBeat;
    this.drawSkyBackdrop(ctx, params.timeSec, suddenDeath);

    // Compute visibility set if fog-of-war is active
    const visionSources = this.computeVisionSources(
      curFrame,
      params.perspective,
      params.selectedSeat,
    );
    const visionR = params.replay.record.config.visionRadius || 16;

    // Update Auto-Cam target gently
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

    // Dramatic top-center broadcast alert banner for Bed Breaks / Void Traps / Kills / TNT / Upgrades / Victory
    this.drawBroadcastBanners(ctx, params, curFrame, frac);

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

    // Crisp atmospheric Minecraft sky-void gradient (slightly warmer/dramatic dusk tint during Sudden Death)
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    if (suddenDeath) {
      grad.addColorStop(0, '#1B1A3A');
      grad.addColorStop(0.28, '#3B2C66');
      grad.addColorStop(0.62, '#6A4C88');
      grad.addColorStop(0.86, '#3B325E');
      grad.addColorStop(1, '#1A1833');
    } else {
      grad.addColorStop(0, '#1D5CA8');
      grad.addColorStop(0.26, '#3E8FE0');
      grad.addColorStop(0.58, '#87C8FA');
      grad.addColorStop(0.84, '#5E9EDB');
      grad.addColorStop(1, '#264E86');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle sunlit halo upper-left
    const sunX = w * 0.16;
    const sunY = h * 0.14;
    const sunGlow = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, w * 0.34);
    if (suddenDeath) {
      sunGlow.addColorStop(0, 'rgba(255, 130, 82, 0.36)');
      sunGlow.addColorStop(0.35, 'rgba(245, 95, 70, 0.12)');
      sunGlow.addColorStop(1, 'rgba(245, 95, 70, 0)');
    } else {
      sunGlow.addColorStop(0, 'rgba(255, 252, 224, 0.45)');
      sunGlow.addColorStop(0.32, 'rgba(255, 245, 200, 0.14)');
      sunGlow.addColorStop(1, 'rgba(255, 245, 200, 0)');
    }
    ctx.fillStyle = sunGlow;
    ctx.fillRect(0, 0, w, h);

    // Minecraft blocky sun/moon square
    ctx.save();
    ctx.fillStyle = suddenDeath ? 'rgba(255, 165, 110, 0.72)' : 'rgba(255, 253, 232, 0.85)';
    ctx.fillRect(sunX - 18, sunY - 18, 36, 36);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 2;
    ctx.strokeRect(sunX - 22, sunY - 22, 44, 44);
    ctx.restore();

    // Drifting chunky Minecraft clouds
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

    // Soft atmospheric vignette at bottom edge for void depth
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
    // Always include own home bed island center if team has no alive players (respawning)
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
    let targetX = 20.5;
    let targetZ = 20.5;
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

        if (isBedBrokenEvent(ev)) {
          weight = 14;
          if (ev.targetTeam !== undefined) {
            ex = curFrame.beds[ev.targetTeam]?.x;
            ez = curFrame.beds[ev.targetTeam]?.z;
          }
        } else if (ev.type === 'tnt') {
          weight = 11;
        } else if (isFinalKillEvent(ev, curFrame)) {
          weight = 10;
          if (ev.targetSeatId !== undefined) {
            ex = prevFrame.players[ev.targetSeatId]?.x ?? curFrame.players[ev.targetSeatId]?.x;
            ez = prevFrame.players[ev.targetSeatId]?.z ?? curFrame.players[ev.targetSeatId]?.z;
          }
        } else if (ev.type === 'pearl') {
          weight = 8;
        } else if (ev.type === 'kill' || ev.type === 'void_kill') {
          weight = 7;
          if (ev.targetSeatId !== undefined) {
            ex = prevFrame.players[ev.targetSeatId]?.x ?? curFrame.players[ev.targetSeatId]?.x;
            ez = prevFrame.players[ev.targetSeatId]?.z ?? curFrame.players[ev.targetSeatId]?.z;
          }
        } else if (ev.type === 'bed_damage') {
          weight = 7;
        } else if (ev.type === 'attack') {
          weight = 4;
          if (ev.targetSeatId !== undefined) {
            ex = curFrame.players[ev.targetSeatId]?.x;
            ez = curFrame.players[ev.targetSeatId]?.z;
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
        // Gently bias toward action while keeping the entire 4-island arena legible!
        const actX = wx / totalW;
        const actZ = wz / totalW;
        const pull = peakPriority >= 10 ? 0.34 : 0.22;
        targetX = lerp(20.5, actX, pull);
        targetZ = lerp(20.5, actZ, pull);
        targetZoom = peakPriority >= 10 ? 1.16 : 1.07;
      }
    }

    this.autoFocusX = lerp(this.autoFocusX, targetX, 0.14);
    this.autoFocusZ = lerp(this.autoFocusZ, targetZ, 0.14);
    this.autoZoom = lerp(this.autoZoom, targetZoom, 0.12);
  }

  private computeIsoMetrics(autoCam: boolean): IsoMetrics {
    const safeTop = 64;
    const safeBottom = 94;
    const availW = this.cssW - 44;
    const availH = this.cssH - safeTop - safeBottom;

    // 42x42 iso diamond spans width = 2 * 42 * tw = 84 * tw, height = 2 * 42 * th = 84 * th
    // Actual non-void tiles live in [4..37] x [4..37] (span = 34 tiles!), so fit 36 tiles comfortably
    const spanTiles = 37.5;
    const baseTw = Math.min(availW / (spanTiles * 2), availH / (spanTiles * 2 * 0.52));
    const zoom = this.userZoom * (autoCam ? this.autoZoom : 1.0);
    const tw = baseTw * zoom;
    const th = tw * 0.52;
    const bh = tw * 0.72;

    const focusX = autoCam ? this.autoFocusX : 20.5;
    const focusZ = autoCam ? this.autoFocusZ : 20.5;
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
    p: ReplayPlayerSnapshot;
    prev: ReplayPlayerSnapshot;
    x: number;
    z: number;
    bob: number;
    moving: boolean;
    pearling: boolean;
  }> {
    const pearlSet = new Set<SeatId>();
    for (const ev of curFrame.events) {
      if (ev.type === 'pearl' && ev.seatId !== undefined) pearlSet.add(ev.seatId);
    }

    const t = easeInOutQuad(frac);
    const out: Array<{
      p: ReplayPlayerSnapshot;
      prev: ReplayPlayerSnapshot;
      x: number;
      z: number;
      bob: number;
      moving: boolean;
      pearling: boolean;
    }> = [];

    for (let s = 0; s < curFrame.players.length; s++) {
      const p = curFrame.players[s]!;
      const prev = prevFrame.players[s] ?? p;
      const isPearl = pearlSet.has(p.seatId);

      // Avoid interpolating across death/respawn teleport
      const canInterp =
        p.status === 'alive' &&
        prev.status === 'alive' &&
        !isPearl &&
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
      } else if (isPearl && frac > 0.001) {
        x = lerp(prev.x, p.x, t);
        z = lerp(prev.z, p.z, t);
        bob = Math.sin(frac * Math.PI) * 3.8;
        moving = true;
      }

      out.push({ p, prev, x, z, bob, moving, pearling: isPearl });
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

    // Index beds & generators by tile for fast painter's-order rendering
    const bedByTile = new Map<number, ReplayBedSnapshot>();
    for (const b of curFrame.beds) {
      bedByTile.set(b.z * MAP_SIZE + b.x, b);
    }
    const genByTile = new Map<number, ReplayGeneratorSnapshot>();
    for (const g of curFrame.generators) {
      genByTile.set(g.z * MAP_SIZE + g.x, g);
    }

    // Subtle floating sky-grid border hint (very faint atmospheric coordinate frame)
    if (params.overlays.gridCoords) {
      this.drawIsoGridGuides(ctx, m);
    }

    // 1. Painter's-algorithm voxel pass (back-to-front by x + z)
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

        // Draw floating underside rock cliff on outer edges of islands/center/diamond pads
        this.drawBlockUndersideIfEdge(ctx, tiles, x, z, tile, m, visible);

        // Draw main terrain block
        this.drawIsoTerrainBlock(ctx, x, z, tile, m, h, visible);

        // Draw props sitting on the block
        const bed = bedByTile.get(idx);
        if (bed) {
          const showDefenses =
            !visionSources ||
            visible ||
            visionSources.some((s) => s.team === bed.team);
          this.drawIsoBedAndDefenses(ctx, bed, m, params.timeSec, showDefenses, visible);
        }

        const gen = genByTile.get(idx);
        if (gen) {
          this.drawIsoGeneratorProp(ctx, gen, m, params.timeSec, visible);
        }

        if (tile === 'chest') {
          this.drawIsoChest(ctx, x, z, m, visible);
        } else if (tile === 'shop') {
          this.drawIsoShop(ctx, x, z, m, visible);
        }
      }
    }

    // Island team nameplates floating cleanly just outside each corner island
    this.drawIslandCornerTags(ctx, curFrame, params.replay.teamModels, m);

    // On-Map Landmark Labels (Center Emerald Citadel + 4 Diamond Mini-Islands)
    this.drawLandmarkLabelsIso(ctx, m);

    // 2. Comms arcs (behind/around players)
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

    // 4. Dynamic Combat / TNT / Pearl / Bed Shatter VFX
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
    // Only solid islands get a tapered rocky sky-island underbelly; wool bridges stay sleek 1-block thick
    if (tile.startsWith('wool_')) return;

    const southVoid = z + 1 >= MAP_SIZE || tiles[(z + 1) * MAP_SIZE + x] === 'void';
    const eastVoid = x + 1 >= MAP_SIZE || tiles[z * MAP_SIZE + (x + 1)] === 'void';
    if (!southVoid && !eastVoid) return;

    const p = this.isoProject(x, z, 0, m);
    const drop = m.bh * 1.15;

    ctx.save();
    if (!visible) ctx.globalAlpha = 0.55;

    if (southVoid) {
      // Left-facing stone cliff underbelly
      ctx.beginPath();
      ctx.moveTo(p.sx - m.tw, p.sy + m.bh);
      ctx.lineTo(p.sx, p.sy + m.th + m.bh);
      ctx.lineTo(p.sx, p.sy + m.th + m.bh + drop * 0.85);
      ctx.lineTo(p.sx - m.tw * 0.72, p.sy + m.bh + drop * 0.52);
      ctx.closePath();
      ctx.fillStyle = tile === 'quartz' ? '#95A5B8' : '#585F6B';
      ctx.fill();
    }
    if (eastVoid) {
      // Right-facing stone cliff underbelly (deeper shade)
      ctx.beginPath();
      ctx.moveTo(p.sx, p.sy + m.th + m.bh);
      ctx.lineTo(p.sx + m.tw, p.sy + m.bh);
      ctx.lineTo(p.sx + m.tw * 0.72, p.sy + m.bh + drop * 0.52);
      ctx.lineTo(p.sx, p.sy + m.th + m.bh + drop * 0.85);
      ctx.closePath();
      ctx.fillStyle = tile === 'quartz' ? '#78889C' : '#404652';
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
    const blockH = isWool ? m.bh * 0.78 : m.bh;

    let top = '#7BC950';
    let left = '#8B5E3C';
    let right = '#6C472B';
    let grassLip = false;
    let accentStroke = 'rgba(0,0,0,0.16)';

    if (tile.startsWith('island_') || tile.startsWith('bed_')) {
      const inner = tile.startsWith('bed_') || isIslandInnerCourtyard(x, z, tile);
      if (inner) {
        // Warm Minecraft Sandstone courtyard
        top = h > 0.5 ? '#E9D6A2' : '#DFC98E';
        left = '#C9AF72';
        right = '#AD9357';
      } else {
        // Vibrant Minecraft Grass top + Dirt sides
        top = h > 0.65 ? '#6AD044' : h > 0.3 ? '#5CC238' : '#52B432';
        left = '#8A5C38';
        right = '#6A4428';
        grassLip = true;
      }
    } else if (tile === 'gen_home') {
      top = '#CBD5E1';
      left = '#7E8A9B';
      right = '#5E6978';
      accentStroke = 'rgba(255,215,90,0.45)';
    } else if (tile === 'chest' || tile === 'shop') {
      top = '#DFC98E';
      left = '#C4A86B';
      right = '#A58B52';
    } else if (tile === 'quartz') {
      top = h > 0.5 ? '#F5F9FD' : '#EBF2F8';
      left = '#D3DFEC';
      right = '#B7C8DC';
      accentStroke = 'rgba(56, 189, 248, 0.25)';
    } else if (tile === 'diamond_pad') {
      top = '#5CE1FA';
      left = '#1EA5C9';
      right = '#137C9B';
      accentStroke = 'rgba(224, 249, 255, 0.7)';
    } else if (tile === 'stone') {
      top = h > 0.66 ? '#A6AEB8' : h > 0.33 ? '#959DA8' : '#8A929D';
      left = '#757D88';
      right = '#5C636E';
    } else if (tile === 'obsidian_trim') {
      top = h > 0.5 ? '#2C1F42' : '#231736';
      left = '#1B112B';
      right = '#120B1F';
      accentStroke = 'rgba(168, 85, 247, 0.35)';
    } else if (tile === 'emerald_pad') {
      top = '#3CE884';
      left = '#16A358';
      right = '#0E7A40';
      accentStroke = 'rgba(209, 250, 229, 0.7)';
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

    // Subtle wool bridge shadow below
    if (isWool) {
      ctx.beginPath();
      ctx.moveTo(p.sx, p.sy - m.th + blockH + 4);
      ctx.lineTo(p.sx + m.tw, p.sy + blockH + 4);
      ctx.lineTo(p.sx, p.sy + m.th + blockH + 4);
      ctx.lineTo(p.sx - m.tw, p.sy + blockH + 4);
      ctx.closePath();
      ctx.fillStyle = 'rgba(10, 22, 48, 0.16)';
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
    ctx.lineWidth = 0.65;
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

    // Overhanging Minecraft grass lip on grass blocks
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

    // Minecraft surface micro-texture flecks (pixel-art charm!)
    if (m.tw >= 7) {
      if (tile === 'obsidian_trim') {
        ctx.fillStyle = 'rgba(192, 132, 252, 0.55)';
        ctx.fillRect(p.sx - m.tw * 0.28, p.sy - m.th * 0.15, 2.2, 2.2);
        ctx.fillRect(p.sx + m.tw * 0.14, p.sy + m.th * 0.1, 1.8, 1.8);
      } else if (isWool) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(p.sx - m.tw * 0.4, p.sy);
        ctx.lineTo(p.sx + m.tw * 0.4, p.sy);
        ctx.moveTo(p.sx, p.sy - m.th * 0.45);
        ctx.lineTo(p.sx, p.sy + m.th * 0.45);
        ctx.stroke();
      } else if (tile === 'stone' && h > 0.55) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
        ctx.fillRect(p.sx - 2, p.sy - 1, 3, 2);
      } else if (tile === 'diamond_pad' || tile === 'emerald_pad') {
        ctx.beginPath();
        ctx.moveTo(p.sx, p.sy - m.th * 0.55);
        ctx.lineTo(p.sx + m.tw * 0.55, p.sy);
        ctx.lineTo(p.sx, p.sy + m.th * 0.55);
        ctx.lineTo(p.sx - m.tw * 0.55, p.sy);
        ctx.closePath();
        ctx.fillStyle =
          tile === 'diamond_pad' ? 'rgba(224, 249, 255, 0.6)' : 'rgba(209, 250, 229, 0.6)';
        ctx.fill();
      } else if (tile === 'gen_home') {
        // Glowing warm iron/gold forge center plate
        ctx.beginPath();
        ctx.moveTo(p.sx, p.sy - m.th * 0.58);
        ctx.lineTo(p.sx + m.tw * 0.58, p.sy);
        ctx.lineTo(p.sx, p.sy + m.th * 0.58);
        ctx.lineTo(p.sx - m.tw * 0.58, p.sy);
        ctx.closePath();
        ctx.fillStyle = '#FDE68A';
        ctx.fill();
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
      ctx.fillStyle = 'rgba(13, 24, 46, 0.54)';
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
    // Top face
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
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
    // Left face
    ctx.beginPath();
    ctx.moveTo(sx - w, sy - heightPx);
    ctx.lineTo(sx, sy - heightPx + hIso);
    ctx.lineTo(sx, sy + hIso);
    ctx.lineTo(sx - w, sy);
    ctx.closePath();
    ctx.fillStyle = leftCol;
    ctx.fill();
    // Right face
    ctx.beginPath();
    ctx.moveTo(sx + w, sy - heightPx);
    ctx.lineTo(sx, sy - heightPx + hIso);
    ctx.lineTo(sx, sy + hIso);
    ctx.lineTo(sx + w, sy);
    ctx.closePath();
    ctx.fillStyle = rightCol;
    ctx.fill();
  }

  private drawIsoBedAndDefenses(
    ctx: CanvasRenderingContext2D,
    bed: ReplayBedSnapshot,
    m: IsoMetrics,
    timeSec: number,
    showDefenses: boolean,
    visible: boolean,
  ): void {
    const p = this.isoProject(bed.x, bed.z, 0, m);
    const tCol = TEAM_HEX[bed.team];
    const tDark = TEAM_DARK_HEX[bed.team];

    ctx.save();
    if (!visible && !showDefenses) ctx.globalAlpha = 0.65;

    if (!bed.alive) {
      // Shattered debris chunks + vivid red X
      ctx.fillStyle = '#5B3A24';
      ctx.fillRect(p.sx - m.tw * 0.45, p.sy - m.th * 0.25, m.tw * 0.28, m.th * 0.25);
      ctx.fillRect(p.sx + m.tw * 0.12, p.sy + m.th * 0.05, m.tw * 0.24, m.th * 0.22);
      ctx.fillStyle = tDark;
      ctx.fillRect(p.sx - m.tw * 0.1, p.sy - m.th * 0.35, m.tw * 0.24, m.th * 0.22);

      // Bold pulsing red X
      const pulse = 0.82 + 0.18 * Math.sin(timeSec * 5);
      const xr = m.tw * 0.56 * pulse;
      const yr = m.th * 0.62 * pulse;
      ctx.strokeStyle = '#EF4444';
      ctx.lineWidth = Math.max(2.2, m.tw * 0.2);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(p.sx - xr, p.sy - yr - m.bh * 0.3);
      ctx.lineTo(p.sx + xr, p.sy + yr - m.bh * 0.3);
      ctx.moveTo(p.sx + xr, p.sy - yr - m.bh * 0.3);
      ctx.lineTo(p.sx - xr, p.sy + yr - m.bh * 0.3);
      ctx.stroke();
      ctx.restore();
      return;
    }

    // Concentric Defense Layer Armor Rings underneath/around the bed
    const layers = showDefenses ? bed.defenseLayers : [];
    for (let li = layers.length - 1; li >= 0; li--) {
      const layer = layers[li]!;
      const scale = 0.92 + li * 0.24;
      const w = m.tw * scale;
      const hIso = m.th * scale;
      const heightPx = m.bh * (0.48 + li * 0.2);

      let cTop = '#EAEAEA';
      let cLeft = '#C7C7C7';
      let cRight = '#A3A3A3';
      let stroke = 'rgba(255,255,255,0.45)';
      if (layer.kind === 'wool') {
        cTop = TEAM_LIGHT_HEX[bed.team];
        cLeft = tCol;
        cRight = tDark;
      } else if (layer.kind === 'endstone') {
        cTop = '#EFE9B2';
        cLeft = '#CFC683';
        cRight = '#A99F5F';
        stroke = 'rgba(255,248,180,0.65)';
      } else if (layer.kind === 'obsidian') {
        cTop = '#372059';
        cLeft = '#24133D';
        cRight = '#160B27';
        stroke = 'rgba(192, 132, 252, 0.85)';
      }

      // Draw translucent armored dome/collar around the bed so the bed stays visible inside
      ctx.save();
      ctx.globalAlpha = li === layers.length - 1 ? 0.82 : 0.6;
      this.drawIsoMiniBox(ctx, p.sx, p.sy + m.th * 0.08, w, hIso, heightPx, cTop, cLeft, cRight, stroke);
      ctx.restore();
    }

    // Crisp 3D Minecraft Bed (raised slightly when armored so team identity pops!)
    const elev = layers.length > 0 ? m.bh * (0.52 + (layers.length - 1) * 0.18) : 0;
    const bedY = p.sy - elev;

    // Wooden bed frame base
    this.drawIsoMiniBox(
      ctx,
      p.sx,
      bedY + m.th * 0.08,
      m.tw * 0.78,
      m.th * 0.74,
      m.bh * 0.32,
      '#9A6B3F',
      '#7A502C',
      '#5D3B1E',
    );
    // Team-colored blanket
    this.drawIsoMiniBox(
      ctx,
      p.sx + m.tw * 0.06,
      bedY - m.bh * 0.24,
      m.tw * 0.72,
      m.th * 0.66,
      m.bh * 0.34,
      tCol,
      tDark,
      tDark,
      'rgba(255,255,255,0.45)',
    );
    // Crisp white pillow on head end
    this.drawIsoMiniBox(
      ctx,
      p.sx - m.tw * 0.22,
      bedY - m.bh * 0.42,
      m.tw * 0.32,
      m.th * 0.32,
      m.bh * 0.2,
      '#FFFFFF',
      '#E2E8F0',
      '#CBD5E1',
    );

    // Defense layer armor pip badge above fortified beds
    if (layers.length > 0 && m.tw >= 7.5) {
      const outer = layers[layers.length - 1]!;
      const matCode = outer.kind === 'obsidian' ? 'OBS' : outer.kind === 'endstone' ? 'END' : 'WOL';
      const badgeTxt = `${layers.length}L ${matCode} ${outer.hp}/${outer.maxHp}`;
      const by = bedY - m.bh * 1.18;
      ctx.font = '700 9px "JetBrains Mono", monospace';
      const twTxt = ctx.measureText(badgeTxt).width + 10;
      ctx.fillStyle =
        outer.kind === 'obsidian'
          ? 'rgba(35, 16, 62, 0.92)'
          : outer.kind === 'endstone'
            ? 'rgba(72, 62, 22, 0.9)'
            : 'rgba(18, 28, 45, 0.88)';
      this.roundRect(ctx, p.sx - twTxt / 2, by - 7, twTxt, 14, 4);
      ctx.fill();
      ctx.strokeStyle =
        outer.kind === 'obsidian'
          ? '#C084FC'
          : outer.kind === 'endstone'
            ? '#FDE047'
            : '#FFFFFF';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeTxt, p.sx, by);
    }

    ctx.restore();
  }

  private drawIsoGeneratorProp(
    ctx: CanvasRenderingContext2D,
    gen: ReplayGeneratorSnapshot,
    m: IsoMetrics,
    timeSec: number,
    visible: boolean,
  ): void {
    const p = this.isoProject(gen.x, gen.z, 0, m);
    const bob = Math.sin(timeSec * 3.4 + gen.x * 0.7 + gen.z * 0.5) * m.bh * 0.22;

    ctx.save();
    if (!visible) ctx.globalAlpha = 0.45;

    if (gen.kind === 'diamond' || gen.kind === 'emerald') {
      const isDia = gen.kind === 'diamond';
      const stock = isDia ? gen.diamond : gen.emerald;
      const cy = p.sy - m.bh * 1.1 + bob;
      const r = Math.max(4.5, m.tw * 0.44);

      if (stock <= 0) {
        // Empty socket: dim dashed outline so picking up gems visibly clears the pad!
        ctx.save();
        ctx.strokeStyle = isDia ? 'rgba(103, 232, 249, 0.32)' : 'rgba(74, 222, 128, 0.32)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.ellipse(p.sx, p.sy, m.tw * 0.48, m.th * 0.48, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      } else {
        // Soft crystal aura
        const glow = ctx.createRadialGradient(p.sx, cy, 1, p.sx, cy, r * 2.4);
        glow.addColorStop(0, isDia ? 'rgba(56, 226, 255, 0.65)' : 'rgba(52, 238, 130, 0.65)');
        glow.addColorStop(1, 'rgba(56, 226, 255, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(p.sx, cy, r * 2.4, 0, Math.PI * 2);
        ctx.fill();

        // Faceted crystal gem
        ctx.beginPath();
        ctx.moveTo(p.sx, cy - r * 1.25);
        ctx.lineTo(p.sx + r * 0.85, cy);
        ctx.lineTo(p.sx, cy + r * 1.15);
        ctx.lineTo(p.sx - r * 0.85, cy);
        ctx.closePath();
        ctx.fillStyle = isDia ? '#67E8F9' : '#4ADE80';
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.1;
        ctx.stroke();

        // Inner bright facet
        ctx.beginPath();
        ctx.moveTo(p.sx, cy - r * 0.8);
        ctx.lineTo(p.sx + r * 0.38, cy);
        ctx.lineTo(p.sx, cy + r * 0.45);
        ctx.lineTo(p.sx - r * 0.38, cy);
        ctx.closePath();
        ctx.fillStyle = isDia ? '#E0F9FF' : '#DCFCE7';
        ctx.fill();

        // Stock count pip when visible & stocked
        if (visible && m.tw >= 7) {
          this.drawMiniPill(
            ctx,
            p.sx,
            cy - r * 1.55,
            `${stock}`,
            isDia ? '#0E7490' : '#047857',
            '#FFFFFF',
          );
        }
      }
    } else if (gen.kind === 'home') {
      // Hovering iron & gold ingot nuggets
      const cy = p.sy - m.bh * 0.72 + bob * 0.6;
      const r = Math.max(3, m.tw * 0.25);
      ctx.fillStyle = '#E2E8F0';
      ctx.fillRect(p.sx - r * 1.2, cy - r * 0.5, r * 1.1, r * 0.75);
      ctx.fillStyle = '#FBBF24';
      ctx.fillRect(p.sx + r * 0.15, cy - r * 0.7, r * 1.1, r * 0.75);
    }

    ctx.restore();
  }

  private drawIsoChest(
    ctx: CanvasRenderingContext2D,
    x: number,
    z: number,
    m: IsoMetrics,
    visible: boolean,
  ): void {
    const p = this.isoProject(x, z, 0, m);
    ctx.save();
    if (!visible) ctx.globalAlpha = 0.5;
    this.drawIsoMiniBox(
      ctx,
      p.sx,
      p.sy,
      m.tw * 0.62,
      m.th * 0.58,
      m.bh * 0.68,
      '#B87B3B',
      '#945F29',
      '#73471D',
      '#4A2D12',
    );
    // Silver/iron chest latch on front-right
    ctx.fillStyle = '#E2E8F0';
    ctx.fillRect(p.sx + m.tw * 0.16, p.sy - m.bh * 0.34, Math.max(2, m.tw * 0.16), Math.max(2.5, m.bh * 0.22));
    ctx.restore();
  }

  private drawIsoShop(
    ctx: CanvasRenderingContext2D,
    x: number,
    z: number,
    m: IsoMetrics,
    visible: boolean,
  ): void {
    const p = this.isoProject(x, z, 0, m);
    ctx.save();
    if (!visible) ctx.globalAlpha = 0.5;
    // Gold-trimmed shop counter
    this.drawIsoMiniBox(
      ctx,
      p.sx,
      p.sy,
      m.tw * 0.66,
      m.th * 0.62,
      m.bh * 0.55,
      '#F59E0B',
      '#B45309',
      '#92400E',
      '#FEF3C7',
    );
    // Floating trader awning / emerald sign
    this.drawIsoMiniBox(
      ctx,
      p.sx,
      p.sy - m.bh * 0.78,
      m.tw * 0.56,
      m.th * 0.52,
      m.bh * 0.22,
      '#FDE68A',
      '#D97706',
      '#B45309',
    );
    ctx.restore();
  }

  private drawIslandCornerTags(
    ctx: CanvasRenderingContext2D,
    frame: ReplayFrame,
    teamModels: readonly [string, string, string, string],
    m: IsoMetrics,
  ): void {
    // Place crisp corner badges beside each 7x7 home island (clear of top-center alert banner)
    const anchors: ReadonlyArray<{ team: TeamId; x: number; z: number }> = [
      { team: 0, x: 2.2, z: 7.4 },
      { team: 1, x: 39.2, z: 7.4 },
      { team: 2, x: 39.2, z: 34.4 },
      { team: 3, x: 2.2, z: 34.4 },
    ];

    for (const a of anchors) {
      const p = this.isoProject(a.x, a.z, 0.6, m);
      const bed = frame.beds[a.team];
      const aliveCount = frame.players.filter(
        (pl) => pl.team === a.team && pl.status !== 'eliminated',
      ).length;
      const shortModel = teamModels[a.team].slice(0, 16);
      const statusIcon = bed?.alive ? '🛏' : aliveCount > 0 ? '💀' : '☠';
      const label = `${TEAM_NAMES[a.team].toUpperCase()} · ${shortModel} ${statusIcon}`;

      ctx.save();
      ctx.font = '700 10px "Plus Jakarta Sans", sans-serif';
      const w = ctx.measureText(label).width + 14;
      const h = 19;
      ctx.fillStyle = aliveCount === 0 ? 'rgba(15, 23, 42, 0.58)' : 'rgba(15, 23, 42, 0.82)';
      this.roundRect(ctx, p.sx - w / 2, p.sy - h / 2, w, h, 6);
      ctx.fill();
      ctx.strokeStyle = bed?.alive ? TEAM_HEX[a.team] : 'rgba(239, 68, 68, 0.65)';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.fillStyle = aliveCount === 0 ? '#94A3B8' : '#F8FAFC';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, p.sx, p.sy + 0.5);
      ctx.restore();
    }
  }

  private drawLandmarkLabelsIso(ctx: CanvasRenderingContext2D, m: IsoMetrics): void {
    // 1. Center Emerald Citadel landmark pill positioned neatly below the obsidian island
    const centerPos = this.isoProject(24.9, 24.9, -0.35, m);
    this.drawLandmarkPill(
      ctx,
      centerPos.sx,
      centerPos.sy + 14,
      '◆ EMERALD CITADEL · TOP GEAR & PEARLS',
      'rgba(6, 36, 26, 0.88)',
      '#34D399',
      '#ECFDF5',
    );

    // 2. Four Diamond Mini-Islands — compact cyan pills placed just outside each pad so bridges stay 100% clear!
    const diaAnchors: ReadonlyArray<{ x: number; z: number; dx: number; dy: number }> = [
      { x: 21, z: 4.1, dx: 0, dy: -8 }, // North
      { x: 36.9, z: 21, dx: 18, dy: 4 }, // East
      { x: 20, z: 36.9, dx: 0, dy: 14 }, // South
      { x: 4.1, z: 20, dx: -18, dy: 4 }, // West
    ];
    for (const a of diaAnchors) {
      const p = this.isoProject(a.x, a.z, 0.1, m);
      this.drawLandmarkPill(
        ctx,
        p.sx + a.dx,
        p.sy + a.dy,
        '♦ UPGRADES',
        'rgba(8, 36, 52, 0.86)',
        '#38BDF8',
        '#E0F2FE',
      );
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
    ctx.font = '800 9.5px "JetBrains Mono", monospace';
    const w = ctx.measureText(text).width + 14;
    const h = 18;
    ctx.fillStyle = bg;
    this.roundRect(ctx, cx - w / 2, cy - h / 2, w, h, 6);
    ctx.fill();
    ctx.strokeStyle = border;
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, cy + 0.5);
    ctx.restore();
  }

  private drawIsoPlayer(
    ctx: CanvasRenderingContext2D,
    p: ReplayPlayerSnapshot,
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
    const scale = clamp(m.tw / 13.5, 0.62, 1.55);
    const tCol = TEAM_HEX[p.team];
    const tDark = TEAM_DARK_HEX[p.team];

    ctx.save();

    if (p.status === 'eliminated') {
      // Ghost / skull permadeath marker
      const floatY = sy - 10 * scale + Math.sin(timeSec * 2.5 + p.seatId) * 2.5;
      ctx.globalAlpha = 0.72;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
      ctx.beginPath();
      ctx.arc(sx, floatY, 9 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = tCol;
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.font = `700 ${Math.round(10 * scale)}px sans-serif`;
      ctx.fillStyle = '#F1F5F9';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('☠', sx, floatY + 0.5);
      this.drawMiniPill(ctx, sx, floatY - 13 * scale, p.tag, 'rgba(30,41,59,0.85)', '#94A3B8');
      ctx.restore();
      this.playerHitboxes.push({ seatId: p.seatId, sx, sy: floatY, r: 16 * scale });
      return;
    }

    if (p.status === 'respawning') {
      // Translucent holographic respawn countdown ring
      const ry = sy - 6 * scale;
      const r = 11 * scale;
      ctx.beginPath();
      ctx.ellipse(sx, ry + 5 * scale, r, r * 0.55, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
      ctx.fill();
      ctx.strokeStyle = TEAM_LIGHT_HEX[p.team];
      ctx.lineWidth = 2;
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
      this.playerHitboxes.push({ seatId: p.seatId, sx, sy: ry, r: 16 * scale });
      return;
    }

    // Selected player golden aura ring
    if (isSelected) {
      ctx.beginPath();
      ctx.ellipse(sx, sy + 2 * scale, 12.5 * scale, 6.8 * scale, 0, 0, Math.PI * 2);
      ctx.strokeStyle = '#FDE047';
      ctx.lineWidth = 2.4;
      ctx.stroke();
    }

    // Ground shadow
    ctx.beginPath();
    ctx.ellipse(sx, sy + 2 * scale, 8 * scale, 4.2 * scale, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(10, 18, 36, 0.34)';
    ctx.fill();

    // Chunky Minecraft Voxel Avatar!
    const legH = 7.5 * scale;
    const torsoH = 9.5 * scale;
    const headS = 9.2 * scale;
    const bodyW = 7.5 * scale;

    // Legs (darkened team pants)
    ctx.fillStyle = tDark;
    ctx.fillRect(sx - bodyW * 0.46, sy - legH, bodyW * 0.42, legH);
    ctx.fillRect(sx + bodyW * 0.04, sy - legH, bodyW * 0.42, legH);

    // Torso (team tunic)
    const torsoTop = sy - legH - torsoH;
    ctx.fillStyle = tCol;
    ctx.fillRect(sx - bodyW * 0.55, torsoTop, bodyW * 1.1, torsoH);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
    ctx.lineWidth = 0.9;
    ctx.strokeRect(sx - bodyW * 0.55, torsoTop, bodyW * 1.1, torsoH);

    // Armor trim visual (Chain / Iron / Diamond!)
    if (p.armorTier >= 1) {
      const armorCol =
        p.armorTier === 3 ? '#38E8FF' : p.armorTier === 2 ? '#E2E8F0' : '#94A3B8';
      ctx.fillStyle = armorCol;
      // Shoulder pauldrons & chestplate breastplate trim
      ctx.fillRect(sx - bodyW * 0.62, torsoTop, bodyW * 1.24, torsoH * 0.34);
      ctx.fillRect(sx - bodyW * 0.32, torsoTop + torsoH * 0.34, bodyW * 0.64, torsoH * 0.48);
      if (p.armorTier === 3) {
        // Diamond glint outline
        ctx.strokeStyle = '#E0F9FF';
        ctx.lineWidth = 1.1;
        ctx.strokeRect(sx - bodyW * 0.62, torsoTop, bodyW * 1.24, torsoH * 0.85);
      }
    }

    // Pickaxe strapped on back-left if owned
    if (p.hasPickaxe) {
      ctx.strokeStyle = '#78350F';
      ctx.lineWidth = 1.8 * scale;
      ctx.beginPath();
      ctx.moveTo(sx - bodyW * 0.5, torsoTop + torsoH * 0.7);
      ctx.lineTo(sx - bodyW * 1.05, torsoTop - 2 * scale);
      ctx.stroke();
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 2.1 * scale;
      ctx.beginPath();
      ctx.moveTo(sx - bodyW * 1.28, torsoTop - 0.5 * scale);
      ctx.lineTo(sx - bodyW * 0.75, torsoTop - 4.2 * scale);
      ctx.stroke();
    }

    // Held Sword in right hand with tier glow!
    const swordCols = ['#A16207', '#94A3B8', '#F1F5F9', '#22D3EE'] as const;
    const swordCol = swordCols[p.swordTier];
    const handX = sx + bodyW * 0.62;
    const handY = torsoTop + torsoH * 0.55;
    const tipX = handX + (5.8 + p.swordTier * 1.4) * scale;
    const tipY = handY - (8.5 + p.swordTier * 1.8) * scale;

    if (p.swordTier >= 2) {
      ctx.save();
      ctx.strokeStyle =
        p.swordTier === 3
          ? `rgba(34, 211, 238, ${0.55 + 0.25 * Math.sin(timeSec * 6)})`
          : 'rgba(241, 245, 249, 0.4)';
      ctx.lineWidth = (p.swordTier === 3 ? 6.5 : 4.2) * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(handX, handY);
      ctx.lineTo(tipX, tipY);
      ctx.stroke();
      ctx.restore();
    }
    ctx.strokeStyle = swordCol;
    ctx.lineWidth = 2.3 * scale;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(handX, handY);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();
    // Sword hilt crossguard
    ctx.strokeStyle = '#713F12';
    ctx.lineWidth = 2 * scale;
    ctx.beginPath();
    ctx.moveTo(handX - 1.8 * scale, handY - 1.5 * scale);
    ctx.lineTo(handX + 2.6 * scale, handY + 1.5 * scale);
    ctx.stroke();

    // Cubic Minecraft Head
    const headTop = torsoTop - headS;
    ctx.fillStyle = '#F3CFA4';
    ctx.fillRect(sx - headS * 0.5, headTop, headS, headS);
    // Team helmet/hair cap
    ctx.fillStyle = p.armorTier === 3 ? '#22D3EE' : tCol;
    ctx.fillRect(sx - headS * 0.5, headTop, headS, headS * 0.34);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.65)';
    ctx.lineWidth = 0.9;
    ctx.strokeRect(sx - headS * 0.5, headTop, headS, headS);
    // Crisp pixel eyes
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(sx - headS * 0.28, headTop + headS * 0.48, headS * 0.16, headS * 0.16);
    ctx.fillRect(sx + headS * 0.12, headTop + headS * 0.48, headS * 0.16, headS * 0.16);

    // HP Bar above head
    const hpW = 24 * scale;
    const hpH = 3.8 * scale;
    const hpY = headTop - 7.5 * scale;
    const hpRatio = clamp(p.hp / 20, 0, 1);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
    ctx.fillRect(sx - hpW / 2 - 1, hpY - 1, hpW + 2, hpH + 2);
    ctx.fillStyle = hpRatio > 0.6 ? '#22C55E' : hpRatio > 0.3 ? '#F59E0B' : '#EF4444';
    ctx.fillRect(sx - hpW / 2, hpY, hpW * hpRatio, hpH);

    // Callsign badge (`R0`, `B2`, etc.) + Carried Diamond/Emerald Loot Indicators
    const hasSpoken =
      frame.globalChat.some((c) => c.seatId === p.seatId) ||
      (frame.teamChat[p.team]?.some((c) => c.seatId === p.seatId) ?? false);
    const tagLabel = hasSpoken ? `${p.tag} 💬` : p.tag;
    const tagY = hpY - 8.5 * scale;
    this.drawPlayerTagAndLoot(ctx, sx, tagY, tagLabel, tDark, p.inv.diamond, p.inv.emerald);

    // Per-Player Live Action Pill above callsign (skip boring move/wait!)
    const actionPill = this.resolvePlayerActionPill(p, frame);
    if (actionPill) {
      this.drawActionPill(
        ctx,
        sx,
        tagY - 15.5 * Math.max(0.85, scale),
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
      r: 18 * scale,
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
      ctx.lineWidth = 2.4;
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

      // Crisp arrowhead near destination
      const ang = Math.atan2(by - ay, bx - ax);
      const headLen = 9;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx - headLen * Math.cos(ang - 0.45), by - headLen * Math.sin(ang - 0.45));
      ctx.lineTo(bx - headLen * Math.cos(ang + 0.45), by - headLen * Math.sin(ang + 0.45));
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    // Track TNT seats so bed_damage caused by TNT doesn't draw a duplicate melee bed beam
    const tntSeats = new Set<SeatId>();
    for (const ev of curFrame.events) {
      if (ev.type === 'tnt' && ev.seatId !== undefined) tntSeats.add(ev.seatId);
    }

    for (const ev of curFrame.events) {
      // 1. Gem pickup popups (+1 ♦ cyan / +1 ◆ green drifting upward above player)
      if (ev.type === 'gen_collect' && ev.seatId !== undefined) {
        const match = ev.detail.match(/\+?(\d+)\s+(diamond|emerald)/i);
        if (match) {
          const amt = Number(match[1]);
          const kind = match[2]!.toLowerCase();
          const sp = seatPos(ev.seatId);
          if (sp) {
            const p = this.isoProject(sp.x, sp.z, 1.9 + animT * 0.7, m);
            const isDia = kind === 'diamond';
            this.drawCalloutBadge(
              ctx,
              p.sx,
              p.sy - 12,
              isDia ? `+${amt} ♦` : `+${amt} ◆`,
              isDia ? '#0891B2' : '#047857',
              isDia ? '#ECFEFF' : '#ECFDF5',
            );
          }
        }
      } else if (ev.type === 'tnt' && ev.x !== undefined && ev.z !== undefined) {
        // 2. TNT throw arc from thrower -> detonation tile + dashed 3-tile blast radius + fiery blast ring
        const pos = this.isoProject(ev.x, ev.z, 0.5, m);
        const expand = easeOutCubic(animT);
        const blastRx = m.tw * 3.1;
        const blastRy = m.th * 3.1;
        const r = m.tw * (1.2 + expand * 2.4);

        const thrower = seatPos(ev.seatId);
        if (thrower && (thrower.x !== ev.x || thrower.z !== ev.z)) {
          const from = this.isoProject(thrower.x, thrower.z, 1.1, m);
          const midX = (from.sx + pos.sx) * 0.5;
          const midY = Math.min(from.sy, pos.sy) - 38;
          ctx.save();
          ctx.strokeStyle = 'rgba(251, 146, 60, 0.95)';
          ctx.lineWidth = 2.8;
          ctx.setLineDash([6, 4]);
          ctx.lineDashOffset = -timeSec * 36;
          ctx.beginPath();
          ctx.moveTo(from.sx, from.sy);
          ctx.quadraticCurveTo(midX, midY, pos.sx, pos.sy);
          ctx.stroke();
          ctx.restore();
        }

        ctx.save();
        // Dashed 3-tile TNT blast radius indicator
        ctx.strokeStyle = 'rgba(251, 146, 60, 0.85)';
        ctx.lineWidth = 2;
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        ctx.ellipse(pos.sx, pos.sy, blastRx, blastRy, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        // Fiery shockwave fill
        const grad = ctx.createRadialGradient(pos.sx, pos.sy, r * 0.1, pos.sx, pos.sy, r);
        grad.addColorStop(0, `rgba(255, 245, 160, ${0.85 * (1 - expand * 0.45)})`);
        grad.addColorStop(0.5, `rgba(251, 146, 60, ${0.65 * (1 - expand * 0.45)})`);
        grad.addColorStop(1, 'rgba(239, 68, 68, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(pos.sx, pos.sy, r, r * 0.58, 0, 0, Math.PI * 2);
        ctx.fill();

        this.drawCalloutBadge(ctx, pos.sx, pos.sy - m.bh * 2.2, '💥 TNT!', '#EA580C', '#FEF08A');
        ctx.restore();
      } else if (ev.type === 'pearl' && ev.seatId !== undefined && ev.x !== undefined && ev.z !== undefined) {
        const prevP = prevFrame.players[ev.seatId];
        if (!prevP) continue;
        const from = this.isoProject(prevP.x, prevP.z, 0.8, m);
        const to = this.isoProject(ev.x, ev.z, 0.8, m);
        const midX = (from.sx + to.sx) * 0.5;
        const arcLift = Math.max(46, Math.hypot(to.sx - from.sx, to.sy - from.sy) * 0.42);
        const midY = Math.min(from.sy, to.sy) - arcLift;

        ctx.save();
        ctx.strokeStyle = 'rgba(192, 132, 252, 0.92)';
        ctx.lineWidth = 3;
        ctx.setLineDash([7, 4]);
        ctx.lineDashOffset = -timeSec * 40;
        ctx.beginPath();
        ctx.moveTo(from.sx, from.sy);
        ctx.quadraticCurveTo(midX, midY, to.sx, to.sy);
        ctx.stroke();
        ctx.setLineDash([]);

        const u = clamp(animT, 0.15, 0.92);
        const orbX = (1 - u) * (1 - u) * from.sx + 2 * (1 - u) * u * midX + u * u * to.sx;
        const orbY = (1 - u) * (1 - u) * from.sy + 2 * (1 - u) * u * midY + u * u * to.sy;
        ctx.fillStyle = '#A855F7';
        ctx.beginPath();
        ctx.arc(orbX, orbY, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#F3E8FF';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        this.drawCalloutBadge(ctx, midX, midY - 10, '🟣 PEARL!', '#7E22CE', '#F3E8FF');
        ctx.restore();
      } else if (ev.type === 'break_block' && ev.x !== undefined && ev.z !== undefined) {
        // 3. Bridge-Break Void Trap: pulsing magenta/red crack box + shattered X + dashed beam from breaker -> tile!
        const tileP = this.isoProject(ev.x, ev.z, 0, m);
        const pulse = 0.85 + 0.15 * Math.sin(timeSec * 9);

        ctx.save();
        // Highlight exact broken wool diamond on the void
        ctx.beginPath();
        ctx.moveTo(tileP.sx, tileP.sy - m.th * 1.12 * pulse);
        ctx.lineTo(tileP.sx + m.tw * 1.12 * pulse, tileP.sy);
        ctx.lineTo(tileP.sx, tileP.sy + m.th * 1.12 * pulse);
        ctx.lineTo(tileP.sx - m.tw * 1.12 * pulse, tileP.sy);
        ctx.closePath();
        ctx.fillStyle = 'rgba(232, 121, 249, 0.34)';
        ctx.fill();
        ctx.strokeStyle = '#F43F5E';
        ctx.lineWidth = 2.4;
        ctx.stroke();

        // Shattered crack X inside tile
        ctx.strokeStyle = '#FDF4FF';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(tileP.sx - m.tw * 0.48, tileP.sy - m.th * 0.45);
        ctx.lineTo(tileP.sx + m.tw * 0.48, tileP.sy + m.th * 0.45);
        ctx.moveTo(tileP.sx + m.tw * 0.48, tileP.sy - m.th * 0.45);
        ctx.lineTo(tileP.sx - m.tw * 0.48, tileP.sy + m.th * 0.45);
        ctx.stroke();

        // Dashed magenta beam from breaker -> broken wool tile!
        const breaker = seatPos(ev.seatId);
        if (breaker) {
          const from = this.isoProject(breaker.x, breaker.z, 1.0, m);
          drawArrowLine(from.sx, from.sy, tileP.sx, tileP.sy, '#E879F9', 2.8, true);
        }

        const breakerTag =
          ev.seatId !== undefined ? curFrame.players[ev.seatId]?.tag ?? '' : '';
        this.drawMiniPill(
          ctx,
          tileP.sx,
          tileP.sy + m.th + 11,
          breakerTag ? `⛏ ${breakerTag} BROKE` : '⛏ BROKEN',
          '#A21CAF',
          '#FDF4FF',
        );
        ctx.restore();
      } else if (ev.type === 'give' || ev.type === 'withdraw') {
        // 4. Resource Handoffs (Player -> Teammate OR Player <-> Team Chest)
        const actor = seatPos(ev.seatId);
        if (!actor || ev.seatId === undefined) continue;
        const team = curFrame.players[ev.seatId]?.team;
        const chest = team !== undefined ? curFrame.chests[team] : undefined;

        let fromWorld: { x: number; z: number } | null = null;
        let toWorld: { x: number; z: number } | null = null;
        if (ev.type === 'withdraw' && chest) {
          fromWorld = { x: chest.x, z: chest.z };
          toWorld = actor;
        } else if (ev.targetSeatId !== undefined) {
          fromWorld = actor;
          toWorld = seatPos(ev.targetSeatId);
        } else if (chest) {
          fromWorld = actor;
          toWorld = { x: chest.x, z: chest.z };
        }

        if (fromWorld && toWorld) {
          const from = this.isoProject(fromWorld.x, fromWorld.z, 1.0, m);
          const to = this.isoProject(toWorld.x, toWorld.z, 1.0, m);
          const midX = (from.sx + to.sx) * 0.5;
          const midY = Math.min(from.sy, to.sy) - 26;

          ctx.save();
          ctx.strokeStyle = '#2DD4BF';
          ctx.lineWidth = 2.6;
          ctx.setLineDash([5, 4]);
          ctx.lineDashOffset = -timeSec * 30;
          ctx.beginPath();
          ctx.moveTo(from.sx, from.sy);
          ctx.quadraticCurveTo(midX, midY, to.sx, to.sy);
          ctx.stroke();
          ctx.setLineDash([]);

          const act = curFrame.actions[ev.seatId];
          let lbl = 'SHARE LOOT';
          const amt = act?.amount;
          const item = act?.item?.toLowerCase() ?? '';
          if (amt && item === 'diamond') lbl = `+${amt} ♦`;
          else if (amt && item === 'emerald') lbl = `+${amt} ◆`;
          else if (amt && item) lbl = `+${amt} ${item.toUpperCase()}`;
          this.drawMiniPill(ctx, midX, midY - 6, lbl, '#0F766E', '#CCFBF1');
          ctx.restore();
        }
      } else if (isBedBrokenEvent(ev) || ev.type === 'bed_damage') {
        // 5. Bed Strike beam from attacker -> enemy Bed + shatter shockwave on break
        const bx = ev.x ?? (ev.targetTeam !== undefined ? curFrame.beds[ev.targetTeam]?.x : undefined);
        const bz = ev.z ?? (ev.targetTeam !== undefined ? curFrame.beds[ev.targetTeam]?.z : undefined);
        if (bx === undefined || bz === undefined) continue;
        const pos = this.isoProject(bx, bz, 0.5, m);

        const att = seatPos(ev.seatId);
        if (att && (ev.seatId === undefined || !tntSeats.has(ev.seatId))) {
          const from = this.isoProject(att.x, att.z, 1.0, m);
          drawArrowLine(from.sx, from.sy, pos.sx, pos.sy, '#F87171', 2.8, false);
        }

        if (isBedBrokenEvent(ev)) {
          const expand = easeOutCubic(animT);
          const r = m.tw * (1.5 + expand * 3.6);
          ctx.save();
          ctx.strokeStyle = `rgba(239, 68, 68, ${1 - expand * 0.55})`;
          ctx.lineWidth = 3.5;
          ctx.beginPath();
          ctx.ellipse(pos.sx, pos.sy, r, r * 0.55, 0, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = `rgba(253, 224, 71, ${0.9 - expand * 0.55})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(pos.sx, pos.sy, r * 0.65, r * 0.36, 0, 0, Math.PI * 2);
          ctx.stroke();

          this.drawCalloutBadge(ctx, pos.sx, pos.sy - m.bh * 2.8, '🛏 BED DESTROYED!', '#DC2626', '#FFFFFF');
          ctx.restore();
        }
      } else if (ev.type === 'kill' || ev.type === 'void_kill' || ev.type === 'final_kill') {
        const vic =
          ev.targetSeatId !== undefined
            ? prevFrame.players[ev.targetSeatId] ?? curFrame.players[ev.targetSeatId]
            : undefined;
        if (!vic) continue;
        const pos = this.isoProject(vic.x, vic.z, 1.0, m);
        const isFinal = isFinalKillEvent(ev, curFrame);
        const isVoid = ev.type === 'void_kill';

        ctx.save();
        const burstR = m.tw * (0.9 + easeOutCubic(animT) * 1.4);
        ctx.strokeStyle = isFinal ? '#FACC15' : isVoid ? '#E879F9' : '#FB7185';
        ctx.lineWidth = 2.6;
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
        this.drawCalloutBadge(ctx, pos.sx, pos.sy - m.bh * 2.3, label, bg, '#FEF08A');
        ctx.restore();
      } else if (ev.type === 'attack' && ev.seatId !== undefined && ev.targetSeatId !== undefined) {
        // 6. Melee Combat: glowing strike line + arrowhead + bold floating red damage popup (-N HP)!
        const att = seatPos(ev.seatId);
        const vic = seatPos(ev.targetSeatId);
        if (!att || !vic) continue;
        const a = this.isoProject(att.x, att.z, 0.95, m);
        const b = this.isoProject(vic.x, vic.z, 0.95, m);

        ctx.save();
        // Outer glow stroke
        ctx.strokeStyle = 'rgba(248, 113, 113, 0.45)';
        ctx.lineWidth = 6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.stroke();
        drawArrowLine(a.sx, a.sy, b.sx, b.sy, '#FEF08A', 2.4, false);

        // Impact spark star at victim
        ctx.fillStyle = '#EF4444';
        ctx.beginPath();
        ctx.arc(b.sx, b.sy, 4.5, 0, Math.PI * 2);
        ctx.fill();

        const dmgMatch = ev.detail.match(/for\s+(\d+)\s+dmg/i);
        if (dmgMatch) {
          const dmg = Number(dmgMatch[1]);
          this.drawCalloutBadge(
            ctx,
            b.sx + 18,
            b.sy - 26 - animT * 8,
            `-${dmg} HP`,
            '#DC2626',
            '#FFFFFF',
          );
        }
        ctx.restore();
      } else if (ev.type === 'heal' && ev.seatId !== undefined) {
        const p = curFrame.players[ev.seatId];
        if (!p || p.status !== 'alive') continue;
        const pos = this.isoProject(p.x, p.z, 1.4, m);
        this.drawMiniPill(ctx, pos.sx, pos.sy - 14, '+8 HP 🍎', '#4D7C0F', '#ECFCCB');
      }
    }
  }

  private drawIsoGridGuides(ctx: CanvasRenderingContext2D, m: IsoMetrics): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 0.8;
    for (let i = 0; i <= MAP_SIZE; i += 6) {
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
    const safeTop = 66;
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

    // Arena frame plate
    ctx.save();
    ctx.fillStyle = 'rgba(13, 27, 56, 0.55)';
    this.roundRect(ctx, g.ox - 8, g.oy - 8, g.cell * MAP_SIZE + 16, g.cell * MAP_SIZE + 16, 12);
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 197, 255, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();

    // Subtle grid lines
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

    // Draw non-void tiles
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
        } else if (tile === 'gen_home') fill = '#FDE68A';
        else if (tile === 'chest') fill = '#B45309';
        else if (tile === 'shop') fill = '#F59E0B';
        else if (tile === 'quartz') fill = '#EEF5FB';
        else if (tile === 'diamond_pad') fill = '#38E2FF';
        else if (tile === 'stone') fill = '#94A3B8';
        else if (tile === 'obsidian_trim') fill = '#2E1C47';
        else if (tile === 'emerald_pad') fill = '#34D399';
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

    // Coordinate labels if Grid toggle ON
    if (params.overlays.gridCoords) {
      ctx.save();
      ctx.font = '600 9px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < MAP_SIZE; i += 5) {
        ctx.fillText(String(i), g.ox + (i + 0.5) * g.cell, g.oy - 14);
        ctx.fillText(String(i), g.ox - 14, g.oy + (i + 0.5) * g.cell);
      }
      ctx.restore();
    }

    // Vision radius circles when Fog-of-War active
    if (visionSources) {
      ctx.save();
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.75)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 4]);
      for (const s of visionSources) {
        ctx.beginPath();
        ctx.arc(g.ox + (s.x + 0.5) * g.cell, g.oy + (s.z + 0.5) * g.cell, visionR * g.cell, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Beds
    for (const bed of curFrame.beds) {
      const bx = g.ox + (bed.x + 0.5) * g.cell;
      const by = g.oy + (bed.z + 0.5) * g.cell;
      if (bed.alive) {
        const showDef =
          !visionSources ||
          this.isTileVisible(bed.x, bed.z, visionSources, visionR) ||
          visionSources.some((s) => s.team === bed.team);
        if (showDef && bed.defenseLayers.length > 0) {
          const outer = bed.defenseLayers[bed.defenseLayers.length - 1]!;
          ctx.strokeStyle =
            outer.kind === 'obsidian' ? '#C084FC' : outer.kind === 'endstone' ? '#FDE047' : '#FFFFFF';
          ctx.lineWidth = 2.6;
          ctx.strokeRect(
            bx - g.cell * 0.62,
            by - g.cell * 0.62,
            g.cell * 1.24,
            g.cell * 1.24,
          );
        }
        ctx.fillStyle = TEAM_HEX[bed.team];
        ctx.fillRect(bx - g.cell * 0.42, by - g.cell * 0.42, g.cell * 0.84, g.cell * 0.84);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(bx - g.cell * 0.42, by - g.cell * 0.42, g.cell * 0.3, g.cell * 0.84);
      } else {
        ctx.strokeStyle = '#EF4444';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(bx - g.cell * 0.4, by - g.cell * 0.4);
        ctx.lineTo(bx + g.cell * 0.4, by + g.cell * 0.4);
        ctx.moveTo(bx + g.cell * 0.4, by - g.cell * 0.4);
        ctx.lineTo(bx - g.cell * 0.4, by + g.cell * 0.4);
        ctx.stroke();
      }
    }

    // Generators stock markers
    for (const gen of curFrame.generators) {
      if (gen.kind === 'home') continue;
      if (!this.isTileVisible(gen.x, gen.z, visionSources, visionR)) continue;
      const gx = g.ox + (gen.x + 0.5) * g.cell;
      const gy = g.oy + (gen.z + 0.5) * g.cell;
      const stock = gen.kind === 'diamond' ? gen.diamond : gen.emerald;
      if (stock > 0) {
        this.drawMiniPill(
          ctx,
          gx,
          gy,
          String(stock),
          gen.kind === 'diamond' ? '#0E7490' : '#047857',
          '#FFFFFF',
        );
      }
    }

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
      const r = Math.max(6.5, g.cell * 0.46);

      if (p.status === 'eliminated') {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.7)';
        ctx.beginPath();
        ctx.arc(px, py, r * 0.85, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = '700 10px sans-serif';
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
            : p.armorTier === 3
              ? '#22D3EE'
              : '#FFFFFF';
        ctx.lineWidth = p.seatId === params.selectedSeat ? 2.8 : 1.8;
        ctx.stroke();

        ctx.font = '800 9px "JetBrains Mono", monospace';
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(p.tag, px, py + 0.5);
        ctx.restore();

        // Carried Diamond/Emerald loot indicators & live action pill in 2D mode
        if (p.status === 'alive') {
          if (p.inv.diamond > 0 || p.inv.emerald > 0) {
            this.drawPlayerLootOnly(ctx, px, py + r + 8, p.inv.diamond, p.inv.emerald);
          }
          const actionPill = this.resolvePlayerActionPill(p, curFrame);
          if (actionPill) {
            this.drawActionPill(
              ctx,
              px,
              py - r - 9,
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

    // 2D On-Map Landmark Labels (Center Emerald Citadel + 4 Diamond Pads)
    this.drawLandmarkPill(
      ctx,
      g.ox + 21 * g.cell,
      g.oy + 26.1 * g.cell,
      '◆ EMERALD CITADEL',
      'rgba(6, 36, 26, 0.88)',
      '#34D399',
      '#ECFDF5',
    );
    const dia2d: readonly [number, number][] = [
      [21.5, 4.4],
      [37.2, 21.5],
      [20.5, 37.6],
      [4.5, 20.5],
    ];
    for (const [dx, dz] of dia2d) {
      this.drawLandmarkPill(
        ctx,
        g.ox + dx * g.cell,
        g.oy + dz * g.cell,
        '♦ UPGRADES',
        'rgba(8, 36, 52, 0.86)',
        '#38BDF8',
        '#E0F2FE',
      );
    }

    // 2D VFX for TNT, Pearl, Break-Block Void Traps, Melee Strikes & Resource Handoffs
    const seat2D = (sid?: SeatId) => {
      if (sid === undefined) return null;
      const cur = curFrame.players[sid];
      const prev = prevFrame.players[sid];
      const pt = cur && cur.status === 'alive' ? cur : prev ?? cur;
      return pt ? { x: g.ox + (pt.x + 0.5) * g.cell, y: g.oy + (pt.z + 0.5) * g.cell } : null;
    };

    for (const ev of curFrame.events) {
      if (ev.type === 'tnt' && ev.x !== undefined && ev.z !== undefined) {
        const tx = g.ox + (ev.x + 0.5) * g.cell;
        const ty = g.oy + (ev.z + 0.5) * g.cell;
        ctx.save();
        ctx.strokeStyle = '#FB923C';
        ctx.lineWidth = 2.6;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.arc(tx, ty, g.cell * 3.0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        const from = seat2D(ev.seatId);
        if (from) {
          ctx.beginPath();
          ctx.moveTo(from.x, from.y);
          ctx.lineTo(tx, ty);
          ctx.stroke();
        }
        this.drawCalloutBadge(ctx, tx, ty - g.cell * 1.6, '💥 TNT!', '#EA580C', '#FEF08A');
        ctx.restore();
      } else if (ev.type === 'pearl' && ev.seatId !== undefined && ev.x !== undefined && ev.z !== undefined) {
        const prevP = prevFrame.players[ev.seatId];
        if (!prevP) continue;
        const fx = g.ox + (prevP.x + 0.5) * g.cell;
        const fy = g.oy + (prevP.z + 0.5) * g.cell;
        const tx = g.ox + (ev.x + 0.5) * g.cell;
        const ty = g.oy + (ev.z + 0.5) * g.cell;
        ctx.strokeStyle = '#C084FC';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(fx, fy);
        ctx.lineTo(tx, ty);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (ev.type === 'break_block' && ev.x !== undefined && ev.z !== undefined) {
        const tx = g.ox + (ev.x + 0.5) * g.cell;
        const ty = g.oy + (ev.z + 0.5) * g.cell;
        ctx.save();
        ctx.fillStyle = 'rgba(232, 121, 249, 0.35)';
        ctx.fillRect(g.ox + ev.x * g.cell, g.oy + ev.z * g.cell, g.cell, g.cell);
        ctx.strokeStyle = '#F43F5E';
        ctx.lineWidth = 2;
        ctx.strokeRect(g.ox + ev.x * g.cell, g.oy + ev.z * g.cell, g.cell, g.cell);
        const from = seat2D(ev.seatId);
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
      } else if (ev.type === 'attack' && ev.seatId !== undefined && ev.targetSeatId !== undefined) {
        const a = seat2D(ev.seatId);
        const b = seat2D(ev.targetSeatId);
        if (a && b) {
          ctx.save();
          ctx.strokeStyle = '#FDE047';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          const dmgMatch = ev.detail.match(/for\s+(\d+)\s+dmg/i);
          if (dmgMatch) {
            this.drawMiniPill(ctx, b.x + 16, b.y - 12, `-${dmgMatch[1]} HP`, '#DC2626', '#FFFFFF');
          }
          ctx.restore();
        }
      }
    }
  }

  private resolvePlayerActionPill(
    p: ReplayPlayerSnapshot,
    frame: ReplayFrame,
  ): { text: string; bg: string; fg: string; border: string } | null {
    if (frame.beat <= 0 || p.status !== 'alive') return null;
    const act = frame.actions[p.seatId];
    const seatEvents = frame.events.filter((e) => e.seatId === p.seatId);

    // Check high-priority executed events first (truthful to engine outcome!)
    if (seatEvents.some((e) => e.type === 'tnt')) {
      return { text: 'TNT!', bg: '#EA580C', fg: '#FEF08A', border: '#FDBA74' };
    }
    if (seatEvents.some((e) => e.type === 'pearl')) {
      return { text: 'PEARL!', bg: '#7E22CE', fg: '#F3E8FF', border: '#D8B4FE' };
    }
    if (seatEvents.some((e) => isBedBrokenEvent(e) || e.type === 'bed_damage')) {
      return { text: 'BREAK BED!', bg: '#EF4444', fg: '#FEF08A', border: '#FFFFFF' };
    }
    const upgEv = seatEvents.find((e) => e.type === 'upgrade');
    if (upgEv) {
      const u = (act?.upgrade ?? upgEv.detail).toLowerCase();
      const label = u.includes('forge')
        ? 'UPGRADE FORGE!'
        : u.includes('sharp')
          ? 'SHARPNESS!'
          : u.includes('prot')
            ? 'PROTECTION!'
            : 'UPGRADE!';
      return { text: label, bg: '#0E7490', fg: '#ECFEFF', border: '#67E8F9' };
    }
    if (seatEvents.some((e) => e.type === 'fortify')) {
      return { text: 'FORTIFY BED', bg: '#D97706', fg: '#FFFBEB', border: '#FDE68A' };
    }
    if (seatEvents.some((e) => e.type === 'heal')) {
      return { text: '+8 HP', bg: '#4D7C0F', fg: '#ECFCCB', border: '#A3E635' };
    }
    if (seatEvents.some((e) => e.type === 'break_block')) {
      return { text: 'VOID TRAP!', bg: '#C026D3', fg: '#FAE8FF', border: '#F0ABFC' };
    }
    if (seatEvents.some((e) => e.type === 'attack' || e.type === 'kill' || e.type === 'void_kill')) {
      return { text: 'FIGHT!', bg: '#DC2626', fg: '#FFFFFF', border: '#FCA5A5' };
    }
    const buyEv = seatEvents.find((e) => e.type === 'buy');
    if (buyEv) {
      const itemStr = (act?.item ?? buyEv.detail).toLowerCase();
      let label = 'BUY ITEM';
      if (itemStr.includes('sword')) label = 'BUY SWORD';
      else if (itemStr.includes('armor')) label = 'BUY ARMOR';
      else if (itemStr.includes('tnt')) label = 'BUY TNT';
      else if (itemStr.includes('pearl')) label = 'BUY PEARL';
      else if (itemStr.includes('wool')) label = 'BUY WOOL';
      else if (itemStr.includes('pick')) label = 'BUY PICK';
      else if (itemStr.includes('gapple')) label = 'BUY GAPPLE';
      else if (itemStr.includes('endstone') || itemStr.includes('obsidian')) label = 'BUY BLOCKS';
      return { text: label, bg: '#B45309', fg: '#FEF08A', border: '#FACC15' };
    }
    if (seatEvents.some((e) => e.type === 'give' || e.type === 'withdraw')) {
      return { text: 'SHARE LOOT', bg: '#0F766E', fg: '#CCFBF1', border: '#5EEAD4' };
    }
    if (seatEvents.some((e) => e.type === 'bridge')) {
      return { text: 'BRIDGING', bg: TEAM_HEX[p.team], fg: '#FFFFFF', border: '#FFFFFF' };
    }

    // Fallback to action intent if it didn't fail (skip boring move/wait!)
    if (!act || seatEvents.some((e) => e.type === 'action_failed')) return null;
    if (act.type === 'wait' || act.type === 'move') return null;

    switch (act.type) {
      case 'bridge':
        return { text: 'BRIDGING', bg: TEAM_HEX[p.team], fg: '#FFFFFF', border: '#FFFFFF' };
      case 'attack':
        return act.target === 'bed'
          ? { text: 'BREAK BED!', bg: '#EF4444', fg: '#FEF08A', border: '#FFFFFF' }
          : { text: 'FIGHT!', bg: '#DC2626', fg: '#FFFFFF', border: '#FCA5A5' };
      case 'break_bed':
        return { text: 'BREAK BED!', bg: '#EF4444', fg: '#FEF08A', border: '#FFFFFF' };
      case 'break':
        return { text: 'VOID TRAP!', bg: '#C026D3', fg: '#FAE8FF', border: '#F0ABFC' };
      case 'tnt':
        return { text: 'TNT!', bg: '#EA580C', fg: '#FEF08A', border: '#FDBA74' };
      case 'pearl':
        return { text: 'PEARL!', bg: '#7E22CE', fg: '#F3E8FF', border: '#D8B4FE' };
      case 'fortify':
        return { text: 'FORTIFY BED', bg: '#D97706', fg: '#FFFBEB', border: '#FDE68A' };
      case 'heal':
        return { text: '+8 HP', bg: '#4D7C0F', fg: '#ECFCCB', border: '#A3E635' };
      case 'give':
      case 'withdraw':
        return { text: 'SHARE LOOT', bg: '#0F766E', fg: '#CCFBF1', border: '#5EEAD4' };
      default:
        return null;
    }
  }

  private drawPlayerTagAndLoot(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    tagLabel: string,
    tagBg: string,
    diamonds: number,
    emeralds: number,
  ): void {
    ctx.save();
    ctx.font = '700 9.5px "JetBrains Mono", monospace';
    const h = 14;
    const gap = 3;

    const tagW = ctx.measureText(tagLabel).width + 8;
    const diaTxt = diamonds > 0 ? `♦${diamonds}` : '';
    const emeTxt = emeralds > 0 ? `◆${emeralds}` : '';
    const diaW = diaTxt ? ctx.measureText(diaTxt).width + 8 : 0;
    const emeW = emeTxt ? ctx.measureText(emeTxt).width + 8 : 0;

    let totalW = tagW;
    if (diaW > 0) totalW += gap + diaW;
    if (emeW > 0) totalW += gap + emeW;

    let cursorX = cx - totalW / 2;

    // Callsign pill
    ctx.fillStyle = tagBg;
    this.roundRect(ctx, cursorX, cy - h / 2, tagW, h, 4);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tagLabel, cursorX + tagW / 2, cy + 0.5);
    cursorX += tagW;

    // Glowing Cyan Diamond loot indicator
    if (diaW > 0) {
      cursorX += gap;
      ctx.fillStyle = '#0891B2';
      this.roundRect(ctx, cursorX, cy - h / 2, diaW, h, 4);
      ctx.fill();
      ctx.strokeStyle = '#67E8F9';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.fillStyle = '#ECFEFF';
      ctx.fillText(diaTxt, cursorX + diaW / 2, cy + 0.5);
      cursorX += diaW;
    }

    // Glowing Green Emerald loot indicator
    if (emeW > 0) {
      cursorX += gap;
      ctx.fillStyle = '#047857';
      this.roundRect(ctx, cursorX, cy - h / 2, emeW, h, 4);
      ctx.fill();
      ctx.strokeStyle = '#4ADE80';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.fillStyle = '#ECFDF5';
      ctx.fillText(emeTxt, cursorX + emeW / 2, cy + 0.5);
    }

    ctx.restore();
  }

  private drawPlayerLootOnly(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    diamonds: number,
    emeralds: number,
  ): void {
    ctx.save();
    ctx.font = '700 9px "JetBrains Mono", monospace';
    const h = 13;
    const gap = 3;
    const diaTxt = diamonds > 0 ? `♦${diamonds}` : '';
    const emeTxt = emeralds > 0 ? `◆${emeralds}` : '';
    const diaW = diaTxt ? ctx.measureText(diaTxt).width + 7 : 0;
    const emeW = emeTxt ? ctx.measureText(emeTxt).width + 7 : 0;
    const totalW = diaW + emeW + (diaW > 0 && emeW > 0 ? gap : 0);
    let cursorX = cx - totalW / 2;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (diaW > 0) {
      ctx.fillStyle = '#0891B2';
      this.roundRect(ctx, cursorX, cy - h / 2, diaW, h, 4);
      ctx.fill();
      ctx.strokeStyle = '#67E8F9';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#ECFEFF';
      ctx.fillText(diaTxt, cursorX + diaW / 2, cy + 0.5);
      cursorX += diaW + gap;
    }
    if (emeW > 0) {
      ctx.fillStyle = '#047857';
      this.roundRect(ctx, cursorX, cy - h / 2, emeW, h, 4);
      ctx.fill();
      ctx.strokeStyle = '#4ADE80';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#ECFDF5';
      ctx.fillText(emeTxt, cursorX + emeW / 2, cy + 0.5);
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
    ctx.font = '800 8.5px "Plus Jakarta Sans", sans-serif';
    const w = ctx.measureText(text).width + 10;
    const h = 14;
    ctx.fillStyle = bg;
    this.roundRect(ctx, cx - w / 2, cy - h / 2, w, h, 4);
    ctx.fill();
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, cy + 0.5);
    ctx.restore();
  }

  private drawBeatZeroIntroCard(
    ctx: CanvasRenderingContext2D,
    params: RenderParams,
    frameFloat: number,
  ): void {
    // Full opacity at Beat 0, smooth fade-out before Beat 1
    const alpha = frameFloat <= 0.15 ? 1 : clamp(1 - (frameFloat - 0.15) / 0.8, 0, 1);
    if (alpha <= 0.01) return;

    const cardW = Math.min(this.cssW - 48, 724);
    const cardH = 228;
    const x = (this.cssW - cardW) * 0.5;
    const y = Math.max(72, (this.cssH - cardH) * 0.48);
    const respawnBeats = params.replay.record.config.respawnBeats || 4;

    ctx.save();
    ctx.globalAlpha = alpha;

    // Soft outer halo shadow
    ctx.shadowColor = 'rgba(6, 12, 28, 0.58)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = 'rgba(11, 19, 38, 0.90)';
    this.roundRect(ctx, x, y, cardW, cardH, 16);
    ctx.fill();

    // Crisp sky-cyan border
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Title
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 24px "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText('4-TEAM MINECRAFT BEDWARS', this.cssW * 0.5, y + 34);

    // One-line objective
    ctx.font = '800 12px "JetBrains Mono", monospace';
    ctx.fillStyle = '#FDE047';
    ctx.fillText(
      'PROTECT YOUR BED · BREAK ENEMY BEDS · LAST TEAM STANDING',
      this.cssW * 0.5,
      y + 62,
    );

    // Subtle divider
    ctx.strokeStyle = 'rgba(148, 197, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 26, y + 81);
    ctx.lineTo(x + cardW - 26, y + 81);
    ctx.stroke();

    // 3 quick visual rule pills
    const rules = [
      { text: `🛏 Bed Alive = Respawn (${respawnBeats}t)`, border: 'rgba(74, 222, 128, 0.55)' },
      { text: '💀 Bed Broken = Permadeath', border: 'rgba(248, 113, 113, 0.6)' },
      { text: '💎 Mid = Upgrades & Emeralds', border: 'rgba(56, 189, 248, 0.6)' },
    ];
    const ruleGap = 10;
    const ruleW = (cardW - 52 - ruleGap * 2) / 3;
    const ruleY = y + 94;
    const ruleH = 30;

    ctx.font = '700 11px "Plus Jakarta Sans", sans-serif';
    for (let i = 0; i < rules.length; i++) {
      const rx = x + 26 + i * (ruleW + ruleGap);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
      this.roundRect(ctx, rx, ruleY, ruleW, ruleH, 8);
      ctx.fill();
      ctx.strokeStyle = rules[i]!.border;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = '#F8FAFC';
      ctx.fillText(rules[i]!.text, rx + ruleW * 0.5, ruleY + ruleH * 0.5 + 0.5);
    }

    // 4 Team Color Legend pills (2x2 grid reading meta.teamModels)
    const gridGapX = 12;
    const gridGapY = 8;
    const pillW = (cardW - 52 - gridGapX) / 2;
    const pillH = 32;
    const gridY = y + 138;

    for (let t = 0; t < 4; t++) {
      const col = t % 2;
      const row = Math.floor(t / 2);
      const px = x + 26 + col * (pillW + gridGapX);
      const py = gridY + row * (pillH + gridGapY);
      const teamName = TEAM_NAMES[t]!.toUpperCase();
      const model = params.replay.teamModels[t as TeamId];

      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      this.roundRect(ctx, px, py, pillW, pillH, 8);
      ctx.fill();
      ctx.strokeStyle = TEAM_HEX[t as TeamId];
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Color swatch bar on left
      ctx.fillStyle = TEAM_HEX[t as TeamId];
      this.roundRect(ctx, px + 8, py + 7, 8, pillH - 14, 3);
      ctx.fill();

      ctx.textAlign = 'left';
      ctx.font = '800 12px "Plus Jakarta Sans", sans-serif';
      ctx.fillStyle = TEAM_LIGHT_HEX[t as TeamId];
      const prefix = `${teamName}: `;
      ctx.fillText(prefix, px + 24, py + pillH * 0.5 + 0.5);
      const prefixW = ctx.measureText(prefix).width;

      ctx.font = '700 12px "JetBrains Mono", monospace';
      ctx.fillStyle = '#FFFFFF';
      const maxModelLen = 24;
      const prefixed = model.startsWith('2×') || model.startsWith('2x') ? model : `2× ${model}`;
      const cleanModel =
        prefixed.length > maxModelLen ? `${prefixed.slice(0, maxModelLen - 1)}…` : prefixed;
      ctx.fillText(cleanModel, px + 24 + prefixW, py + pillH * 0.5 + 0.5);
    }

    ctx.restore();
  }

  private drawBroadcastBanners(
    ctx: CanvasRenderingContext2D,
    params: RenderParams,
    frame: ReplayFrame,
    _frac: number,
  ): void {
    if (frame.beat <= 0) return;

    let headline: { text: string; bg: string; border: string; glow: string } | null = null;

    const matchEnd = frame.events.find((e) => e.type === 'match_end');
    const suddenDeath = frame.events.find((e) => e.type === 'sudden_death');
    const bedBreak = frame.events.find((e) => isBedBrokenEvent(e));
    const voidKills = frame.events.filter((e) => e.type === 'void_kill');
    const voidKill = voidKills[0];
    const finalKill = frame.events.find((e) => isFinalKillEvent(e, frame));
    const tntEv = frame.events.find((e) => e.type === 'tnt');
    const upgradeEv = frame.events.find((e) => e.type === 'upgrade');

    const seatTag = (sid?: SeatId) =>
      sid !== undefined ? frame.players[sid]?.tag ?? `S${sid}` : 'PLAYER';

    if (matchEnd) {
      const winner = params.replay.record.finalResult?.winnerTeam;
      const winText =
        winner !== null && winner !== undefined
          ? `🏆 ${TEAM_NAMES[winner].toUpperCase()} WINS BEDWARS! (${params.replay.teamModels[winner]})`
          : '🏆 MATCH COMPLETE!';
      headline = {
        text: winText,
        bg: 'rgba(13, 21, 42, 0.95)',
        border: winner !== null && winner !== undefined ? TEAM_HEX[winner] : '#FACC15',
        glow: 'rgba(250, 204, 21, 0.45)',
      };
    } else if (suddenDeath) {
      headline = {
        text: '🔥 SUDDEN DEATH — ALL BEDS SHATTERED!',
        bg: 'rgba(127, 29, 29, 0.95)',
        border: '#FB923C',
        glow: 'rgba(239, 68, 68, 0.5)',
      };
    } else if (bedBreak) {
      const actor = seatTag(bedBreak.seatId);
      const targetTeam =
        bedBreak.targetTeam !== undefined
          ? TEAM_NAMES[bedBreak.targetTeam].toUpperCase()
          : 'ENEMY';
      headline = {
        text: `🛏️ ${actor} DESTROYED ${targetTeam}'S BED! (PERMADEATH!)`,
        bg: 'rgba(153, 27, 27, 0.95)',
        border: '#FCA5A5',
        glow: 'rgba(239, 68, 68, 0.55)',
      };
    } else if (voidKill) {
      if (voidKills.length >= 2) {
        const countWord = voidKills.length >= 3 ? 'TRIPLE' : 'DOUBLE';
        const actors = Array.from(new Set(voidKills.map((e) => seatTag(e.seatId)))).join(' & ');
        const victims = voidKills.map((e) => seatTag(e.targetSeatId)).join(', ');
        const anyFinal = voidKills.some((e) => isFinalKillEvent(e, frame));
        headline = {
          text: `🕳️ ${countWord} VOID TRAP! ${actors} DROPPED ${victims}!${anyFinal ? ' (FINAL!)' : ''}`,
          bg: 'rgba(88, 28, 135, 0.95)',
          border: '#E879F9',
          glow: 'rgba(192, 132, 252, 0.55)',
        };
      } else {
        const actor = seatTag(voidKill.seatId);
        const victim = seatTag(voidKill.targetSeatId);
        const suffix = isFinalKillEvent(voidKill, frame) ? ' (FINAL!)' : '';
        headline = {
          text: `🕳️ VOID TRAP! ${actor} DROPPED ${victim}!${suffix}`,
          bg: 'rgba(88, 28, 135, 0.94)',
          border: '#E879F9',
          glow: 'rgba(192, 132, 252, 0.5)',
        };
      }
    } else if (finalKill) {
      const victim = seatTag(finalKill.targetSeatId);
      headline = {
        text: `💀 FINAL KILL! ${victim} ELIMINATED!`,
        bg: 'rgba(30, 27, 75, 0.94)',
        border: '#FACC15',
        glow: 'rgba(250, 204, 21, 0.45)',
      };
    } else if (tntEv) {
      const actor = seatTag(tntEv.seatId);
      headline = {
        text: `💣 TNT BLAST BY ${actor}!`,
        bg: 'rgba(154, 52, 18, 0.94)',
        border: '#FDE047',
        glow: 'rgba(251, 146, 60, 0.5)',
      };
    } else if (upgradeEv) {
      const teamName =
        upgradeEv.team !== undefined ? TEAM_NAMES[upgradeEv.team].toUpperCase() : 'TEAM';
      const rawUpg =
        (upgradeEv.seatId !== undefined ? frame.actions[upgradeEv.seatId]?.upgrade : undefined) ??
        upgradeEv.detail;
      const upgLower = rawUpg.toLowerCase();
      const upgName = upgLower.includes('forge')
        ? 'FORGE (+67% GEN)'
        : upgLower.includes('sharp')
          ? 'SHARPNESS (+2 TEAM DMG)'
          : upgLower.includes('prot')
            ? 'PROTECTION (-2 DMG TAKEN)'
            : 'TEAM UPGRADE';
      headline = {
        text: `💎 ${teamName} UNLOCKED ${upgName}!`,
        bg: 'rgba(14, 116, 144, 0.94)',
        border: '#67E8F9',
        glow: 'rgba(56, 189, 248, 0.45)',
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
  ): void {
    ctx.save();
    ctx.font = '700 9.5px "JetBrains Mono", monospace';
    const w = ctx.measureText(text).width + 8;
    const h = 14;
    ctx.fillStyle = bg;
    this.roundRect(ctx, cx - w / 2, cy - h / 2, w, h, 4);
    ctx.fill();
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, cy + 0.5);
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
    ctx.font = '800 11px "Plus Jakarta Sans", sans-serif';
    const w = ctx.measureText(text).width + 14;
    const h = 21;
    ctx.fillStyle = bg;
    this.roundRect(ctx, cx - w / 2, cy - h / 2, w, h, 6);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, cy + 0.5);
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
