import { computePerspectiveVisibility, flightPoint, type VisibilityMasks } from './fog-client';
import type {
  ActiveActionVfx,
  ActiveBanner,
  ActiveRoundPlan,
  ForkBeatDelta,
  LoadedReplay,
} from './replay-loader';
import {
  DEPTH,
  DIR_VECTORS,
  KITS,
  WIDTH,
  tileIndex,
  type CameraMode,
  type OverlayState,
  type PerspectiveMode,
  type PlayerState,
  type PowerupState,
  type ReplayFrame,
  type TeamId,
  type Tile,
  type VisualBolaArc,
  type VisualThrowArc,
} from './types';

export interface CameraTransform {
  panX: number;
  panY: number;
  zoom: number;
}

export interface RenderContextState {
  primary: LoadedReplay;
  fork: LoadedReplay | null;
  forkCompare: boolean;
  forkDelta: ForkBeatDelta | null;
  beat: number;
  beatFloat: number;
  subProgress: number; // 0..1 smooth animation progress inside beat
  animTime: number; // wall-clock seconds for subtle water/beacon/flag animation
  cameraMode: CameraMode;
  perspective: PerspectiveMode;
  selectedSeat: number | null;
  overlays: OverlayState;
  camera: CameraTransform;
  drawerOpen: boolean;
}

interface LabelBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ScreenHit {
  seatId: number;
  sx: number;
  sy: number;
  radius: number;
}

interface ViewportRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Projection {
  mode: CameraMode;
  tileSize: number;
  elevPx: number;
  ux: number;
  uy: number;
  vx: number;
  vy: number;
  originX: number;
  originY: number;
  toScreen(wx: number, wz: number, wy?: number): { x: number; y: number };
}

const TEAM_COLORS = {
  0: {
    main: '#DF4A28',
    light: '#F57A56',
    dark: '#A32D12',
    glow: 'rgba(223, 74, 40, 0.34)',
    soft: 'rgba(223, 74, 40, 0.16)',
    text: '#FFFFFF',
    name: 'Ember',
  },
  1: {
    main: '#1C73B8',
    light: '#4FA3E3',
    dark: '#0F4D82',
    glow: 'rgba(28, 115, 184, 0.34)',
    soft: 'rgba(28, 115, 184, 0.16)',
    text: '#FFFFFF',
    name: 'Tide',
  },
} as const;

const KIT_BADGE_BG = {
  runner: '#F59E0B',
  engineer: '#10B981',
  interceptor: '#8B5CF6',
} as const;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Smart Broadcast Auto-Cam target solver:
 * Priority: 1. Active GOAL pedestal (1.30x) -> 2. Airborne Throw / Bola (1.25x) ->
 * 3. Flag Carrier(s) centroid (1.22x, widening if 2 carriers spread apart) ->
 * 4. Recent Bridge Demo / Build battle (1.20x) -> 5. Full-pitch overview (1.00x).
 */
export function computeAutoCamTarget(
  replay: LoadedReplay,
  beatFloat: number,
  viewportW: number,
  viewportH: number,
  mode: CameraMode,
  drawerOpen: boolean
): CameraTransform {
  const singleW = drawerOpen && viewportW > 900 ? viewportW - 384 : viewportW;
  const vp: ViewportRect = { x: 0, y: 0, w: Math.max(240, singleW), h: Math.max(200, viewportH) };
  const beat = Math.max(0, Math.min(replay.frameCount - 1, Math.floor(beatFloat)));
  const frac = beatFloat - beat;
  const sub = frac > 1e-4 ? frac : 1;
  const frame = replay.record.frames[beat]!;
  const prevFrame = beat > 0 ? replay.record.frames[beat - 1]! : frame;

  const vfx = replay.activeVfxAtBeat(beatFloat);
  const throws = replay.throwsAtBeat(beat);
  const bolas = replay.bolasAtBeat(beat);

  let focusX: number | null = null;
  let focusZ: number | null = null;
  let targetZoom = 1.0;

  // 1. Active GOAL pedestal
  const goal = vfx.find((e) => e.kind === 'capture' && e.age <= 2.8);
  if (goal) {
    focusX = goal.x + 0.5;
    focusZ = goal.z + 0.5;
    targetZoom = 1.3;
  }

  // 2. Active airborne throw or bola
  if (focusX === null && throws.length > 0) {
    const th = throws[0]!;
    focusX = (th.fromX + th.toX) / 2 + 0.5;
    focusZ = (th.fromZ + th.toZ) / 2 + 0.5;
    targetZoom = 1.25;
  } else if (focusX === null && bolas.length > 0) {
    const bo = bolas[0]!;
    focusX = (bo.fromX + bo.toX) / 2 + 0.5;
    focusZ = (bo.fromZ + bo.toZ) / 2 + 0.5;
    targetZoom = 1.24;
  }

  // 3. Active flag carrier(s) centroid (smoothly zooming out if two carriers are far apart)
  if (focusX === null) {
    const carriers: Array<{ x: number; z: number }> = [];
    for (let i = 0; i < frame.players.length; i++) {
      const p = frame.players[i]!;
      if (p.carrying === null || p.wait > 0) continue;
      const prev = prevFrame.players[i] ?? p;
      const teleported = Math.abs(p.x - prev.x) > 8 || Math.abs(p.z - prev.z) > 8 || prev.wait > 0;
      const t = teleported ? 1 : sub;
      carriers.push({ x: lerp(prev.x, p.x, t) + 0.5, z: lerp(prev.z, p.z, t) + 0.5 });
    }
    if (carriers.length === 1) {
      focusX = carriers[0]!.x;
      focusZ = carriers[0]!.z;
      targetZoom = 1.22;
    } else if (carriers.length >= 2) {
      focusX = (carriers[0]!.x + carriers[1]!.x) / 2;
      focusZ = (carriers[0]!.z + carriers[1]!.z) / 2;
      const sep = Math.hypot(carriers[0]!.x - carriers[1]!.x, carriers[0]!.z - carriers[1]!.z);
      // Smoothly pull back if both flags are being carried far apart so both remain cleanly in view
      targetZoom = Math.max(1.04, Math.min(1.22, 1.26 - sep * 0.008));
    }
  }

  // 4. Recent bridge demo / place battle
  if (focusX === null) {
    const bridgeEv = vfx.find((e) => (e.kind === 'demo' || e.kind === 'place') && e.age <= 2.3);
    if (bridgeEv) {
      focusX = bridgeEv.x + 0.5;
      focusZ = bridgeEv.z + 0.5;
      targetZoom = 1.2;
    }
  }

  if (focusX === null || focusZ === null) {
    return { panX: 0, panY: 0, zoom: 1.0 };
  }

  const baseProj = buildProjection(vp, mode, { panX: 0, panY: 0, zoom: 1.0 }, false);
  const pt = baseProj.toScreen(focusX, focusZ, 0.35);
  const vpCx = vp.x + vp.w / 2;
  const vpCy = vp.y + vp.h / 2;
  const bias = 0.72;
  const rawPanX = -(pt.x - vpCx) * targetZoom * bias;
  const rawPanY = -(pt.y - vpCy) * targetZoom * bias;
  const maxPanX = vp.w * 0.28;
  const maxPanY = vp.h * 0.24;

  return {
    panX: Math.max(-maxPanX, Math.min(maxPanX, rawPanX)),
    panY: Math.max(-maxPanY, Math.min(maxPanY, rawPanY)),
    zoom: targetZoom,
  };
}

function buildProjection(
  vp: ViewportRect,
  mode: CameraMode,
  camera: CameraTransform,
  tightPad = false
): Projection {
  const padX = vp.w * (tightPad ? 0.025 : 0.055);
  const padY = vp.h * (tightPad ? 0.10 : 0.11);
  const availW = Math.max(120, vp.w - padX * 2);
  const availH = Math.max(120, vp.h - padY * 2);

  if (mode === 'tactical2d') {
    const baseTile = Math.min(availW / WIDTH, availH / DEPTH);
    const tileSize = baseTile * camera.zoom;
    const originX = vp.x + vp.w / 2 - (WIDTH * tileSize) / 2 + camera.panX;
    const originY = vp.y + vp.h / 2 - (DEPTH * tileSize) / 2 + camera.panY;
    return {
      mode,
      tileSize,
      elevPx: 0,
      ux: tileSize,
      uy: 0,
      vx: 0,
      vy: tileSize,
      originX,
      originY,
      toScreen(wx: number, wz: number) {
        return {
          x: originX + wx * tileSize,
          y: originY + wz * tileSize,
        };
      },
    };
  }

  // Broadcast 3/4 Axonometric 3D Voxel Projection (yaw ~13.5 deg, pitch tilt ~0.60)
  const cosA = 0.972;
  const sinA = 0.235;
  const tilt = 0.62;
  const spanW = WIDTH * cosA + DEPTH * sinA;
  const spanH = (WIDTH * sinA + DEPTH * cosA) * tilt + 3.2;
  const baseTile = Math.min(availW / spanW, availH / spanH);
  const tileSize = baseTile * camera.zoom;
  const elevPx = tileSize * 0.44;
  const ux = tileSize * cosA;
  const uy = tileSize * sinA * tilt;
  const vx = -tileSize * sinA;
  const vy = tileSize * cosA * tilt;

  const cx = WIDTH / 2;
  const cz = DEPTH / 2;
  const originX = vp.x + vp.w / 2 - (cx * ux + cz * vx) + camera.panX;
  const originY = vp.y + vp.h / 2 - (cx * uy + cz * vy) + elevPx * 0.5 + camera.panY;

  return {
    mode,
    tileSize,
    elevPx,
    ux,
    uy,
    vx,
    vy,
    originX,
    originY,
    toScreen(wx: number, wz: number, wy = 0) {
      return {
        x: originX + wx * ux + wz * vx,
        y: originY + wx * uy + wz * vy - wy * elevPx,
      };
    },
  };
}

function getTileColors(tile: Tile): { top: string; front: string; side: string; stroke: string } {
  const checker = (tile.x + tile.z) % 2 === 0;
  switch (tile.kind) {
    case 'void':
      return {
        top: checker ? '#1F5B73' : '#1B536A',
        front: '#12384A',
        side: '#0E2D3C',
        stroke: 'rgba(130, 210, 238, 0.08)',
      };
    case 'plank':
      return {
        top: checker ? '#DBA55D' : '#D19950',
        front: '#A67234',
        side: '#8B5D27',
        stroke: 'rgba(92, 56, 18, 0.30)',
      };
    case 'dirt':
      return {
        top: checker ? '#C98F59' : '#BF844E',
        front: '#9B6738',
        side: '#80522A',
        stroke: 'rgba(92, 54, 24, 0.25)',
      };
    case 'rock':
      return {
        top: checker ? '#C4BFB2' : '#B9B3A5',
        front: '#948F82',
        side: '#7A756A',
        stroke: 'rgba(72, 68, 58, 0.28)',
      };
    case 'home':
      return {
        top: '#EFE7D6',
        front: '#CEC3AE',
        side: '#B3A790',
        stroke: 'rgba(110, 96, 72, 0.35)',
      };
    case 'grass':
    default: {
      if (tile.height === 2) {
        return {
          top: checker ? '#B7D88E' : '#ADD084',
          front: '#82A95F',
          side: '#6C904C',
          stroke: 'rgba(65, 92, 42, 0.16)',
        };
      }
      if (tile.height === 1) {
        return {
          top: checker ? '#A3CA7B' : '#9AC372',
          front: '#769D54',
          side: '#628644',
          stroke: 'rgba(62, 88, 38, 0.16)',
        };
      }
      return {
        top: checker ? '#8FB96C' : '#87B164',
        front: '#698F4B',
        side: '#56783C',
        stroke: 'rgba(54, 78, 34, 0.14)',
      };
    }
  }
}

export class ArenaRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private hitTargets: ScreenHit[] = [];
  private placedLabels: LabelBox[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D canvas context');
    }
    this.ctx = ctx;
  }

  private reserveLabelCenter(cx: number, cy: number, w: number, h: number): { cx: number; cy: number } {
    const pad = 2;
    let curY = cy;
    for (let attempt = 0; attempt < 6; attempt++) {
      const box: LabelBox = { x: cx - w / 2 - pad, y: curY - h / 2 - pad, w: w + pad * 2, h: h + pad * 2 };
      const hit = this.placedLabels.find(
        (b) => box.x < b.x + b.w && box.x + box.w > b.x && box.y < b.y + b.h && box.y + box.h > b.y
      );
      if (!hit) {
        this.placedLabels.push(box);
        return { cx, cy: curY };
      }
      curY = hit.y - h / 2 - pad - 1;
    }
    this.placedLabels.push({ x: cx - w / 2 - pad, y: curY - h / 2 - pad, w: w + pad * 2, h: h + pad * 2 });
    return { cx, cy: curY };
  }

  public pickPlayerAt(clientX: number, clientY: number): number | null {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best: ScreenHit | null = null;
    let bestDist = Infinity;
    for (const h of this.hitTargets) {
      const d = Math.hypot(x - h.sx, y - h.sy);
      if (d <= h.radius && d < bestDist) {
        bestDist = d;
        best = h;
      }
    }
    return best ? best.seatId : null;
  }

  public render(state: RenderContextState): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));

    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.hitTargets = [];

    // Sunlit minimalist alabaster-sandstone broadcast studio backdrop
    const bgGrad = ctx.createRadialGradient(w * 0.5, h * 0.42, 40, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
    bgGrad.addColorStop(0, '#FBF8F1');
    bgGrad.addColorStop(0.6, '#F2ECE0');
    bgGrad.addColorStop(1, '#E5DCCB');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle sunlit studio dot grid texture
    ctx.fillStyle = 'rgba(116, 102, 82, 0.06)';
    const spacing = 28;
    for (let gx = spacing / 2; gx < w; gx += spacing) {
      for (let gy = spacing / 2; gy < h; gy += spacing) {
        ctx.fillRect(gx, gy, 1.5, 1.5);
      }
    }

    if (state.forkCompare && state.fork) {
      const gap = 8;
      const halfW = Math.floor((w - gap) / 2);
      const leftVp: ViewportRect = { x: 0, y: 0, w: halfW, h };
      const rightVp: ViewportRect = { x: halfW + gap, y: 0, w: w - halfW - gap, h };

      this.renderPane(state, state.primary, leftVp, {
        isForkPane: false,
        paneTitle: 'PRIMARY TIMELINE',
        divergedSeats: new Set(state.forkDelta?.divergedSeats ?? []),
        recordHits: true,
      });

      this.renderPane(state, state.fork, rightVp, {
        isForkPane: true,
        paneTitle: `FORK @ B${state.fork.record.forkMeta?.forkBeat ?? 0}`,
        divergedSeats: new Set(state.forkDelta?.divergedSeats ?? []),
        recordHits: false,
      });

      // Crisp split-screen divider
      ctx.save();
      ctx.fillStyle = 'rgba(42, 36, 28, 0.14)';
      ctx.fillRect(halfW, 0, gap, h);
      ctx.fillStyle = 'rgba(255, 253, 248, 0.9)';
      ctx.fillRect(halfW + 3, 0, 2, h);

      // Center VS / Divergence pill
      if (state.forkDelta) {
        const pillW = state.forkDelta.diverged ? 174 : 132;
        const pillH = 26;
        const px = w / 2 - pillW / 2;
        const py = 58;
        this.roundRect(px, py, pillW, pillH, 13);
        ctx.fillStyle = state.forkDelta.diverged ? '#7C3AED' : '#475569';
        ctx.fill();
        ctx.strokeStyle = '#FFFDF8';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 11px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const label = state.forkDelta.diverged
          ? `Δ ${state.forkDelta.divergedSeats.length} SEATS · ${state.forkDelta.tileDiffCount} TILES`
          : 'PRE-FORK PARITY';
        ctx.fillText(label, w / 2, py + pillH / 2 + 0.5);
      }
      ctx.restore();
    } else {
      // Recenter arena cleanly inside unobstructed canvas when Telemetry drawer is open!
      const singleW = state.drawerOpen && w > 900 ? w - 384 : w;
      this.renderPane(state, state.primary, { x: 0, y: 0, w: singleW, h }, {
        isForkPane: false,
        paneTitle: null,
        divergedSeats: null,
        recordHits: true,
      });
    }
  }

  private renderPane(
    state: RenderContextState,
    replay: LoadedReplay,
    vp: ViewportRect,
    opts: {
      isForkPane: boolean;
      paneTitle: string | null;
      divergedSeats: Set<number> | null;
      recordHits: boolean;
    }
  ): void {
    const ctx = this.ctx;
    this.placedLabels = [];
    ctx.save();
    ctx.beginPath();
    ctx.rect(vp.x, vp.y, vp.w, vp.h);
    ctx.clip();

    const beat = Math.max(0, Math.min(replay.frameCount - 1, Math.floor(state.beat)));
    const frame = replay.record.frames[beat]!;
    const prevFrame = beat > 0 ? replay.record.frames[beat - 1]! : frame;
    const tiles = replay.tilesAtBeat(beat);
    const proj = buildProjection(vp, state.cameraMode, state.camera, state.forkCompare);
    const vis = computePerspectiveVisibility(tiles, frame, state.perspective, state.selectedSeat);
    const heatmap = state.overlays.carrierHeatmap ? replay.heatmapAtBeat(beat) : null;
    const fogActive = state.perspective !== 'all';

    // Determine which team currently owns Side 0 (left) vs Side 1 (right)
    const side0Team: TeamId = frame.players[0]?.side === 0 ? 0 : 1;
    const side1Team: TeamId = side0Team === 0 ? 1 : 0;

    // 1. Cutaway Diorama Slab Shadow & Pedestal Rim (3D Broadcast Cam)
    if (state.cameraMode === 'broadcast3d') {
      this.drawArenaDioramaBase(proj);
    } else {
      this.drawTacticalFrame(proj, side0Team, side1Team);
    }

    // 2. Terrain Tiles (painter's order back-to-front)
    this.drawTerrain(
      proj,
      tiles,
      replay.initialPlankMask,
      vis,
      fogActive,
      state.overlays,
      heatmap,
      state.animTime,
      side0Team,
      side1Team
    );

    // 3. Midfield Line & Home Pedestal Glows
    this.drawMidfieldAndHomes(proj, frame, side0Team, side1Team, state.animTime);

    // 3b. Crystal-Clear Ground-Only Smoke Zones (drawn UNDERNEATH players, flags, beacons & bridges!)
    this.drawSmokeZones(proj, frame, state.animTime);

    // 3c. Animated Tactical Chalkboard Round Plan Arrows (first 3.0 beats of each round!)
    const activePlans = replay.activeRoundPlansAtBeat(state.beatFloat);
    if (activePlans.length > 0) {
      this.drawRoundPlans(proj, activePlans, state.animTime);
    }

    // 4. Grid Coordinates Overlay
    if (state.overlays.gridCoords) {
      this.drawGridCoordinates(proj);
    }

    // 5. Beacon Radar Rings (ground plane)
    this.drawBeaconRadarRings(proj, frame, vis, fogActive, state.overlays.visionCones, state.animTime);

    // 6. Player Movement Trails (especially crisp in Tactical 2D, subtle in 3D)
    this.drawMovementTrails(proj, replay, beat, vis, fogActive, state.cameraMode);

    // 7. Vision Cone Ray Fan Overlay (translucent directional wedges)
    if (state.overlays.visionCones) {
      this.drawVisionConeFans(proj, frame, state.perspective, state.selectedSeat);
    }

    // 8. Depth-sorted Entities: Beacons, Loose Flags, Players, Smoke Clouds
    this.drawSortedEntities(
      proj,
      frame,
      prevFrame,
      tiles,
      vis,
      fogActive,
      state.subProgress,
      state.animTime,
      state.selectedSeat,
      opts.divergedSeats,
      opts.recordHits,
      state.forkCompare
    );

    // 9. On-Pitch Action VFX (+PLANK, BRIDGE DEMO!, TAG! KO arc, FLAG STOLEN!, GOAL shockwave)
    const activeVfx = replay.activeVfxAtBeat(state.beatFloat);
    this.drawActionVfx(proj, activeVfx, tiles, vis, fogActive, state.animTime);

    // 10. Parabolic Throw Pass Arcs & Bola Projectiles
    if (state.overlays.passBolaArcs) {
      const throws = replay.throwsAtBeat(beat);
      const prevThrows = beat > 0 ? replay.throwsAtBeat(beat - 1) : [];
      const bolas = replay.bolasAtBeat(beat);
      this.drawThrowArcs(proj, throws, prevThrows, state.subProgress, state.animTime);
      this.drawBolaArcs(proj, bolas, state.subProgress, state.animTime);
    }

    // 11. Radio Message Arcs & Speech Bubbles Overlay
    if (state.overlays.radioArcs) {
      this.drawRadioArcs(proj, frame, vis, fogActive, state.animTime);
    }

    // 12. Big Broadcast Event Banner (GOAL! / COACH PATCH! / HALFTIME SWAP) in single-pane view
    if (!opts.paneTitle) {
      const banner = replay.activeBannerAtBeat(state.beatFloat);
      if (banner) {
        this.drawBroadcastBanner(vp, banner);
      }
    }

    // 13. Fork Compare Per-Pane Header Pill
    if (opts.paneTitle) {
      this.drawForkPaneHeader(vp, opts.paneTitle, frame, opts.isForkPane, replay.label);
    }

    ctx.restore();
  }

  private drawArenaDioramaBase(proj: Projection): void {
    const ctx = this.ctx;
    const p00 = proj.toScreen(0, 0, -0.55);
    const p10 = proj.toScreen(WIDTH, 0, -0.55);
    const p11 = proj.toScreen(WIDTH, DEPTH, -0.55);
    const p01 = proj.toScreen(0, DEPTH, -0.55);

    // Soft cast shadow onto studio floor
    ctx.save();
    ctx.fillStyle = 'rgba(68, 56, 42, 0.14)';
    ctx.beginPath();
    ctx.moveTo(p00.x + 12, p00.y + 18);
    ctx.lineTo(p10.x + 16, p10.y + 20);
    ctx.lineTo(p11.x + 14, p11.y + 24);
    ctx.lineTo(p01.x + 8, p01.y + 22);
    ctx.closePath();
    ctx.fill();

    // Base plinth side skirts
    const t01 = proj.toScreen(0, DEPTH, 0);
    const t11 = proj.toScreen(WIDTH, DEPTH, 0);
    const t10 = proj.toScreen(WIDTH, 0, 0);

    // Front plinth skirt
    ctx.fillStyle = '#534A3F';
    ctx.beginPath();
    ctx.moveTo(t01.x, t01.y);
    ctx.lineTo(t11.x, t11.y);
    ctx.lineTo(p11.x, p11.y);
    ctx.lineTo(p01.x, p01.y);
    ctx.closePath();
    ctx.fill();

    // Right plinth skirt
    ctx.fillStyle = '#3E372F';
    ctx.beginPath();
    ctx.moveTo(t10.x, t10.y);
    ctx.lineTo(t11.x, t11.y);
    ctx.lineTo(p11.x, p11.y);
    ctx.lineTo(p10.x, p10.y);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private drawTacticalFrame(proj: Projection, side0Team: TeamId, side1Team: TeamId): void {
    const ctx = this.ctx;
    const tl = proj.toScreen(0, 0);
    const br = proj.toScreen(WIDTH, DEPTH);
    const pw = br.x - tl.x;
    const ph = br.y - tl.y;

    ctx.save();
    ctx.fillStyle = 'rgba(54, 48, 38, 0.10)';
    ctx.fillRect(tl.x + 5, tl.y + 7, pw, ph);

    ctx.strokeStyle = 'rgba(42, 36, 28, 0.35)';
    ctx.lineWidth = 2;
    ctx.strokeRect(tl.x - 1, tl.y - 1, pw + 2, ph + 2);

    // Side banners on top border (guaranteed >=12px clearance above x-axis grid numbers!)
    const bannerY = tl.y - Math.max(28, proj.tileSize * 1.15);
    ctx.font = '700 10px "JetBrains Mono", monospace';
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'left';
    ctx.fillStyle = TEAM_COLORS[side0Team].main;
    ctx.fillText(`◀ ${TEAM_COLORS[side0Team].name.toUpperCase()} HALF (SIDE 0)`, tl.x + 2, bannerY);

    ctx.textAlign = 'right';
    ctx.fillStyle = TEAM_COLORS[side1Team].main;
    ctx.fillText(`${TEAM_COLORS[side1Team].name.toUpperCase()} HALF (SIDE 1) ▶`, br.x - 2, bannerY);
    ctx.restore();
  }

  private drawTerrain(
    proj: Projection,
    tiles: readonly Tile[],
    initialPlankMask: Uint8Array,
    vis: VisibilityMasks,
    fogActive: boolean,
    overlays: OverlayState,
    heatmap: { ember: Float32Array; tide: Float32Array; maxVal: number } | null,
    animTime: number,
    side0Team: TeamId,
    side1Team: TeamId
  ): void {
    const ctx = this.ctx;
    const is3D = proj.mode === 'broadcast3d';

    for (let z = 0; z < DEPTH; z++) {
      for (let x = 0; x < WIDTH; x++) {
        const k = tileIndex(x, z);
        const tile = tiles[k]!;
        const c = getTileColors(tile);
        const h = tile.kind === 'void' ? -0.35 : tile.height;
        const isDemolishedBridge = tile.kind === 'void' && initialPlankMask[k] === 1;
        const fogVeil =
          fogActive && vis.combined[k] === 0
            ? vis.smokeBlocked[k] === 1
              ? 'rgba(54, 62, 78, 0.66)'
              : 'rgba(18, 28, 42, 0.56)'
            : null;

        if (!is3D) {
          const p = proj.toScreen(x, z);
          const s = proj.tileSize;
          ctx.fillStyle = c.top;
          ctx.fillRect(p.x, p.y, s + 0.4, s + 0.4);

          if (tile.kind === 'void') {
            // Subtle water shimmer stripe
            const wave = Math.sin(animTime * 2.2 + x * 0.8 + z * 0.6) * 0.5 + 0.5;
            if (wave > 0.72) {
              ctx.fillStyle = 'rgba(138, 224, 248, 0.16)';
              ctx.fillRect(p.x + s * 0.15, p.y + s * 0.45, s * 0.7, Math.max(1, s * 0.1));
            }
            if (isDemolishedBridge) {
              // Broken wooden bridge piling stubs in water (clearly distinct from open chasm!)
              ctx.fillStyle = '#8B5D27';
              const stub = Math.max(2.5, s * 0.18);
              ctx.fillRect(p.x + s * 0.12, p.y + s * 0.14, stub, stub);
              ctx.fillRect(p.x + s * 0.70, p.y + s * 0.68, stub, stub);
              ctx.strokeStyle = 'rgba(219, 165, 93, 0.55)';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(p.x + s * 0.2, p.y + s * 0.75);
              ctx.lineTo(p.x + s * 0.52, p.y + s * 0.52);
              ctx.stroke();
            }
          } else if (tile.kind === 'plank') {
            ctx.strokeStyle = 'rgba(92, 54, 16, 0.35)';
            ctx.lineWidth = 0.8;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y + s * 0.33);
            ctx.lineTo(p.x + s, p.y + s * 0.33);
            ctx.moveTo(p.x, p.y + s * 0.66);
            ctx.lineTo(p.x + s, p.y + s * 0.66);
            ctx.stroke();
          } else if (tile.height > 0) {
            // Top-down elevation border cue
            ctx.strokeStyle = tile.height === 2 ? 'rgba(54, 48, 38, 0.45)' : 'rgba(62, 88, 38, 0.28)';
            ctx.lineWidth = tile.height === 2 ? 1.3 : 0.8;
            ctx.strokeRect(p.x + 0.6, p.y + 0.6, s - 1.2, s - 1.2);
          }

          if (overlays.gridCoords) {
            ctx.strokeStyle = 'rgba(42, 36, 28, 0.12)';
            ctx.lineWidth = 0.5;
            ctx.strokeRect(p.x, p.y, s, s);
          }

          // Carrier heatmap tint
          if (heatmap) {
            const ev = heatmap.ember[k]! / heatmap.maxVal;
            const tv = heatmap.tide[k]! / heatmap.maxVal;
            if (ev > 0.05) {
              ctx.fillStyle = `rgba(235, 86, 36, ${Math.min(0.68, ev * 0.65)})`;
              ctx.fillRect(p.x, p.y, s + 0.4, s + 0.4);
            }
            if (tv > 0.05) {
              ctx.fillStyle = `rgba(28, 128, 212, ${Math.min(0.68, tv * 0.65)})`;
              ctx.fillRect(p.x, p.y, s + 0.4, s + 0.4);
            }
          }

          // Vision overlay & Fog veil
          if (fogActive) {
            if (vis.combined[k] === 0) {
              ctx.fillStyle = vis.smokeBlocked[k] === 1 ? 'rgba(58, 66, 82, 0.66)' : 'rgba(20, 30, 44, 0.56)';
              ctx.fillRect(p.x, p.y, s + 0.4, s + 0.4);
            } else if (overlays.visionCones) {
              ctx.fillStyle =
                vis.beacon[k] === 1 && vis.direct[k] === 0
                  ? 'rgba(56, 189, 248, 0.18)'
                  : 'rgba(255, 244, 184, 0.20)';
              ctx.fillRect(p.x, p.y, s + 0.4, s + 0.4);
            }
          } else if (overlays.visionCones) {
            if (vis.direct[k] === 1) {
              ctx.fillStyle = 'rgba(255, 244, 178, 0.16)';
              ctx.fillRect(p.x, p.y, s + 0.4, s + 0.4);
            } else if (vis.beacon[k] === 1) {
              ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
              ctx.fillRect(p.x, p.y, s + 0.4, s + 0.4);
            }
          }
          continue;
        }

        // === 3D VOXEL BLOCK RENDER ===
        const baseY = tile.kind === 'void' ? -0.55 : tile.kind === 'plank' ? -0.15 : -0.35;
        const p00 = proj.toScreen(x, z, h);
        const p10 = proj.toScreen(x + 1, z, h);
        const p11 = proj.toScreen(x + 1, z + 1, h);
        const p01 = proj.toScreen(x, z + 1, h);

        // Extrude front & right faces when elevated or next to lower/void/edge
        const southTile = z + 1 < DEPTH ? tiles[tileIndex(x, z + 1)]! : null;
        const eastTile = x + 1 < WIDTH ? tiles[tileIndex(x + 1, z)]! : null;
        const southH = southTile ? (southTile.kind === 'void' ? -0.35 : southTile.height) : -0.55;
        const eastH = eastTile ? (eastTile.kind === 'void' ? -0.35 : eastTile.height) : -0.55;

        if (h > southH || tile.kind === 'plank') {
          const dropY = tile.kind === 'plank' ? -0.16 : Math.max(baseY, southH);
          const b01 = proj.toScreen(x, z + 1, dropY);
          const b11 = proj.toScreen(x + 1, z + 1, dropY);
          ctx.beginPath();
          ctx.moveTo(p01.x, p01.y);
          ctx.lineTo(p11.x, p11.y);
          ctx.lineTo(b11.x, b11.y);
          ctx.lineTo(b01.x, b01.y);
          ctx.closePath();
          ctx.fillStyle = c.front;
          ctx.fill();
          if (fogVeil) {
            ctx.fillStyle = fogVeil;
            ctx.fill();
          }
        }

        if (h > eastH || tile.kind === 'plank') {
          const dropY = tile.kind === 'plank' ? -0.16 : Math.max(baseY, eastH);
          const b10 = proj.toScreen(x + 1, z, dropY);
          const b11 = proj.toScreen(x + 1, z + 1, dropY);
          ctx.beginPath();
          ctx.moveTo(p10.x, p10.y);
          ctx.lineTo(p11.x, p11.y);
          ctx.lineTo(b11.x, b11.y);
          ctx.lineTo(b10.x, b10.y);
          ctx.closePath();
          ctx.fillStyle = c.side;
          ctx.fill();
          if (fogVeil) {
            ctx.fillStyle = fogVeil;
            ctx.fill();
          }
        }

        // Plank wooden bridge support piling down into water
        if (tile.kind === 'plank' && (x === 22 || x === 25)) {
          const pilTop = proj.toScreen(x + 0.5, z + 0.9, -0.14);
          const pilBot = proj.toScreen(x + 0.5, z + 0.9, -0.42);
          ctx.strokeStyle = '#6A4319';
          ctx.lineWidth = Math.max(1.5, proj.tileSize * 0.1);
          ctx.beginPath();
          ctx.moveTo(pilTop.x, pilTop.y);
          ctx.lineTo(pilBot.x, pilBot.y);
          ctx.stroke();
        }

        // Top face polygon
        ctx.beginPath();
        ctx.moveTo(p00.x, p00.y);
        ctx.lineTo(p10.x, p10.y);
        ctx.lineTo(p11.x, p11.y);
        ctx.lineTo(p01.x, p01.y);
        ctx.closePath();
        ctx.fillStyle = c.top;
        ctx.fill();

        // Subtle side tint for Home pedestals
        if (tile.kind === 'home') {
          const homeTeam = x < WIDTH / 2 ? side0Team : side1Team;
          ctx.fillStyle = TEAM_COLORS[homeTeam].soft;
          ctx.fill();
        }

        // Special surface details
        if (tile.kind === 'void') {
          const wave = Math.sin(animTime * 2.0 + x * 0.7 + z * 0.9);
          if (wave > 0.55) {
            const wA = proj.toScreen(x + 0.2, z + 0.5, h);
            const wB = proj.toScreen(x + 0.8, z + 0.5, h);
            ctx.strokeStyle = 'rgba(155, 228, 250, 0.22)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(wA.x, wA.y);
            ctx.lineTo(wB.x, wB.y);
            ctx.stroke();
          }
          if (isDemolishedBridge) {
            // Broken wooden bridge piling stubs & splintered timber floating in the demolished gap!
            const stubs: Array<[number, number, number]> = [
              [0.22, 0.24, -0.04],
              [0.78, 0.74, -0.07],
              [0.74, 0.26, -0.12],
            ];
            for (const [ox, oz, topH] of stubs) {
              const sBot = proj.toScreen(x + ox, z + oz, h);
              const sTop = proj.toScreen(x + ox, z + oz, topH);
              ctx.strokeStyle = '#7C4D1E';
              ctx.lineWidth = Math.max(2, proj.tileSize * 0.11);
              ctx.beginPath();
              ctx.moveTo(sBot.x, sBot.y);
              ctx.lineTo(sTop.x, sTop.y);
              ctx.stroke();
              ctx.fillStyle = '#D9A15A';
              ctx.beginPath();
              ctx.arc(sTop.x, sTop.y, Math.max(1.2, proj.tileSize * 0.06), 0, Math.PI * 2);
              ctx.fill();
            }
          }
        } else if (tile.kind === 'plank') {
          // Timber slat seams
          const m1a = proj.toScreen(x, z + 0.35, h);
          const m1b = proj.toScreen(x + 1, z + 0.35, h);
          const m2a = proj.toScreen(x, z + 0.7, h);
          const m2b = proj.toScreen(x + 1, z + 0.7, h);
          ctx.strokeStyle = 'rgba(92, 54, 16, 0.34)';
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          ctx.moveTo(m1a.x, m1a.y);
          ctx.lineTo(m1b.x, m1b.y);
          ctx.moveTo(m2a.x, m2a.y);
          ctx.lineTo(m2b.x, m2b.y);
          ctx.stroke();
        } else if (tile.kind === 'rock') {
          // Crisp sunlit limestone top bevel highlight
          ctx.strokeStyle = 'rgba(255, 253, 245, 0.38)';
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.moveTo(p01.x, p01.y);
          ctx.lineTo(p00.x, p00.y);
          ctx.lineTo(p10.x, p10.y);
          ctx.stroke();
        }

        // Grid line stroke
        ctx.strokeStyle = overlays.gridCoords ? 'rgba(42, 36, 28, 0.20)' : c.stroke;
        ctx.lineWidth = overlays.gridCoords ? 0.7 : 0.5;
        ctx.beginPath();
        ctx.moveTo(p00.x, p00.y);
        ctx.lineTo(p10.x, p10.y);
        ctx.lineTo(p11.x, p11.y);
        ctx.lineTo(p01.x, p01.y);
        ctx.closePath();
        ctx.stroke();

        // Carrier heatmap overlay on top face
        if (heatmap) {
          const ev = heatmap.ember[k]! / heatmap.maxVal;
          const tv = heatmap.tide[k]! / heatmap.maxVal;
          if (ev > 0.05 || tv > 0.05) {
            ctx.beginPath();
            ctx.moveTo(p00.x, p00.y);
            ctx.lineTo(p10.x, p10.y);
            ctx.lineTo(p11.x, p11.y);
            ctx.lineTo(p01.x, p01.y);
            ctx.closePath();
            if (ev >= tv && ev > 0.05) {
              ctx.fillStyle = `rgba(236, 84, 34, ${Math.min(0.65, ev * 0.62)})`;
              ctx.fill();
            } else if (tv > 0.05) {
              ctx.fillStyle = `rgba(28, 128, 212, ${Math.min(0.65, tv * 0.62)})`;
              ctx.fill();
            }
          }
        }

        // Fog-of-War dim or Vision Cone highlight
        if (fogActive) {
          if (vis.combined[k] === 0) {
            ctx.beginPath();
            ctx.moveTo(p00.x, p00.y);
            ctx.lineTo(p10.x, p10.y);
            ctx.lineTo(p11.x, p11.y);
            ctx.lineTo(p01.x, p01.y);
            ctx.closePath();
            ctx.fillStyle = vis.smokeBlocked[k] === 1 ? 'rgba(54, 62, 78, 0.66)' : 'rgba(18, 28, 42, 0.56)';
            ctx.fill();
          } else if (overlays.visionCones) {
            ctx.beginPath();
            ctx.moveTo(p00.x, p00.y);
            ctx.lineTo(p10.x, p10.y);
            ctx.lineTo(p11.x, p11.y);
            ctx.lineTo(p01.x, p01.y);
            ctx.closePath();
            ctx.fillStyle =
              vis.beacon[k] === 1 && vis.direct[k] === 0
                ? 'rgba(56, 189, 248, 0.22)'
                : 'rgba(255, 242, 168, 0.22)';
            ctx.fill();
          }
        } else if (overlays.visionCones) {
          if (vis.direct[k] === 1 || vis.beacon[k] === 1) {
            ctx.beginPath();
            ctx.moveTo(p00.x, p00.y);
            ctx.lineTo(p10.x, p10.y);
            ctx.lineTo(p11.x, p11.y);
            ctx.lineTo(p01.x, p01.y);
            ctx.closePath();
            ctx.fillStyle =
              vis.direct[k] === 1 ? 'rgba(255, 242, 168, 0.17)' : 'rgba(56, 189, 248, 0.15)';
            ctx.fill();
          }
        }
      }
    }
  }

  private drawMidfieldAndHomes(
    proj: Projection,
    frame: ReplayFrame,
    side0Team: TeamId,
    side1Team: TeamId,
    animTime: number
  ): void {
    const ctx = this.ctx;

    // Crisp dashed midfield line at x = 24
    const mTop = proj.toScreen(WIDTH / 2, 0, 0.04);
    const mBot = proj.toScreen(WIDTH / 2, DEPTH, 0.04);
    ctx.save();
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = 'rgba(255, 253, 245, 0.52)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(mTop.x, mTop.y);
    ctx.lineTo(mBot.x, mBot.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Glowing Home Pedestals (derived dynamically from frame.flags[t].home)
    const homes: Array<{ team: TeamId; x: number; z: number }> = [
      {
        team: 0,
        x: frame.flags[0]?.home?.[0] ?? (side0Team === 0 ? 3 : 44),
        z: frame.flags[0]?.home?.[1] ?? (side0Team === 0 ? 11 : 12),
      },
      {
        team: 1,
        x: frame.flags[1]?.home?.[0] ?? (side1Team === 1 ? 44 : 3),
        z: frame.flags[1]?.home?.[1] ?? (side1Team === 1 ? 12 : 11),
      },
    ];
    for (const h of homes) {
      const center = proj.toScreen(h.x + 0.5, h.z + 0.5, 0.06);
      const col = TEAM_COLORS[h.team];
      const pulse = 0.85 + Math.sin(animTime * 3.0 + h.team * Math.PI) * 0.15;
      const r = proj.tileSize * 0.88 * pulse;
      const ry = proj.mode === 'broadcast3d' ? r * 0.62 : r;

      const grad = ctx.createRadialGradient(center.x, center.y, r * 0.1, center.x, center.y, r * 1.4);
      grad.addColorStop(0, col.glow);
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(center.x, center.y, r * 1.4, ry * 1.4, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = col.main;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(center.x, center.y, r * 0.65, ry * 0.65, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Label HOME badge below pedestal
      const lbl = proj.toScreen(h.x + 0.5, h.z + 1.8, 0.04);
      ctx.font = `700 ${Math.max(8, Math.round(proj.tileSize * 0.42))}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = col.dark;
      ctx.fillText(col.name.toUpperCase(), lbl.x, lbl.y);
    }

    // Halftime indicator badge at center bottom if Period 2
    if (frame.period === 2 && proj.mode === 'broadcast3d') {
      const p = proj.toScreen(WIDTH / 2, DEPTH + 1.5, -0.35);
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(72, 62, 50, 0.72)';
      ctx.fillText('H2 · ENDS SWAPPED', p.x, p.y);
    }

    ctx.restore();
  }

  private drawGridCoordinates(proj: Projection): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(66, 58, 48, 0.72)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let x = 0; x < WIDTH; x += 4) {
      const pt = proj.toScreen(x + 0.5, -0.52, 0);
      ctx.fillText(String(x), pt.x, pt.y);
    }
    for (let z = 0; z < DEPTH; z += 4) {
      const pt = proj.toScreen(-0.8, z + 0.5, 0);
      ctx.fillText(String(z), pt.x, pt.y);
    }
    ctx.restore();
  }

  private drawBeaconRadarRings(
    proj: Projection,
    frame: ReplayFrame,
    vis: VisibilityMasks,
    fogActive: boolean,
    showCones: boolean,
    animTime: number
  ): void {
    const ctx = this.ctx;
    ctx.save();
    for (const b of frame.beacons) {
      if (b.hp <= 0) continue;
      if (fogActive && vis.combined[tileIndex(b.x, b.z)] === 0) continue;
      const col = TEAM_COLORS[b.team];
      const center = proj.toScreen(b.x + 0.5, b.z + 0.5, b.y + 0.05);
      const rx = b.radius * proj.tileSize * (proj.mode === 'broadcast3d' ? 0.96 : 1);
      const ry = b.radius * proj.tileSize * (proj.mode === 'broadcast3d' ? 0.60 : 1);

      // Outer static dashed sensor boundary
      ctx.save();
      ctx.strokeStyle = b.team === 0 ? 'rgba(223, 74, 40, 0.36)' : 'rgba(28, 115, 184, 0.36)';
      ctx.lineWidth = showCones ? 1.5 : 1.1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.ellipse(center.x, center.y, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Soft fill when Vision Cones overlay or Fog active
      if (showCones || fogActive) {
        ctx.fillStyle = b.team === 0 ? 'rgba(223, 74, 40, 0.06)' : 'rgba(28, 115, 184, 0.06)';
        ctx.fill();
      }

      // Expanding animated radar pulse wave
      const phase = (animTime * 0.65 + (b.x * 0.13 + b.z * 0.07)) % 1;
      ctx.strokeStyle = col.light;
      ctx.globalAlpha = (1 - phase) * 0.55;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(center.x, center.y, rx * phase, ry * phase, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  private drawMovementTrails(
    proj: Projection,
    replay: LoadedReplay,
    beat: number,
    vis: VisibilityMasks,
    fogActive: boolean,
    mode: CameraMode
  ): void {
    const ctx = this.ctx;
    if (beat <= 0) return;

    ctx.save();
    const seatCount = replay.record.frames[beat]!.players.length;
    for (let seatIdx = 0; seatIdx < seatCount; seatIdx++) {
      const curP = replay.record.frames[beat]!.players[seatIdx]!;
      if (curP.wait > 0) continue;
      if (fogActive && vis.combined[tileIndex(curP.x, curP.z)] === 0) continue;

      const isCarrier = curP.carrying !== null;
      const isRunner = curP.kit === 'runner';
      // Flag carriers get vivid 7-beat ribbon trails; runners get crisp 3-beat trails in 3D (8-beat in 2D)
      const trailLen = isCarrier ? 7 : mode === 'tactical2d' ? 8 : isRunner ? 3 : 2;
      const startBeat = Math.max(0, beat - trailLen);

      const pts: Array<{ x: number; y: number }> = [];
      for (let b = startBeat; b <= beat; b++) {
        const pl = replay.record.frames[b]!.players[seatIdx];
        if (!pl || pl.wait > 0) {
          pts.length = 0;
          continue;
        }
        // Reset trail across halftime teleport
        if (b > startBeat) {
          const prev = replay.record.frames[b - 1]!.players[seatIdx];
          if (prev && (Math.abs(pl.x - prev.x) > 8 || Math.abs(pl.z - prev.z) > 8)) {
            pts.length = 0;
          }
        }
        pts.push(proj.toScreen(pl.x + 0.5, pl.z + 0.5, pl.y + 0.1));
      }
      if (pts.length < 2) continue;

      const col = TEAM_COLORS[curP.team];
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (isCarrier) {
        // Golden outer spotlight ribbon + bright team core ribbon for instant carrier lock-on!
        for (let i = 1; i < pts.length; i++) {
          const frac = i / (pts.length - 1);
          ctx.globalAlpha = frac * 0.42;
          ctx.strokeStyle = '#F59E0B';
          ctx.lineWidth = Math.max(5, proj.tileSize * 0.36) * (0.35 + 0.65 * frac);
          ctx.beginPath();
          ctx.moveTo(pts[i - 1]!.x, pts[i - 1]!.y);
          ctx.lineTo(pts[i]!.x, pts[i]!.y);
          ctx.stroke();

          ctx.globalAlpha = frac * 0.85;
          ctx.strokeStyle = col.light;
          ctx.lineWidth = Math.max(2.4, proj.tileSize * 0.16) * (0.35 + 0.65 * frac);
          ctx.beginPath();
          ctx.moveTo(pts[i - 1]!.x, pts[i - 1]!.y);
          ctx.lineTo(pts[i]!.x, pts[i]!.y);
          ctx.stroke();
        }
      } else {
        ctx.strokeStyle = col.main;
        for (let i = 1; i < pts.length; i++) {
          const frac = i / pts.length;
          ctx.globalAlpha = frac * (mode === 'tactical2d' ? 0.54 : isRunner ? 0.36 : 0.20);
          ctx.lineWidth = (mode === 'tactical2d' ? 2.4 : isRunner ? 2.0 : 1.4) * (0.4 + 0.6 * frac);
          ctx.beginPath();
          ctx.moveTo(pts[i - 1]!.x, pts[i - 1]!.y);
          ctx.lineTo(pts[i]!.x, pts[i]!.y);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  private drawVisionConeFans(
    proj: Projection,
    frame: ReplayFrame,
    perspective: PerspectiveMode,
    selectedSeat: number | null
  ): void {
    const ctx = this.ctx;
    ctx.save();
    // Clip translucent vision cone wedges cleanly to the 48x24 arena boundary!
    const c00 = proj.toScreen(0, 0, 0.08);
    const c10 = proj.toScreen(WIDTH, 0, 0.08);
    const c11 = proj.toScreen(WIDTH, DEPTH, 0.08);
    const c01 = proj.toScreen(0, DEPTH, 0.08);
    ctx.beginPath();
    ctx.moveTo(c00.x, c00.y);
    ctx.lineTo(c10.x, c10.y);
    ctx.lineTo(c11.x, c11.y);
    ctx.lineTo(c01.x, c01.y);
    ctx.closePath();
    ctx.clip();

    for (const p of frame.players) {
      if (p.wait > 0) continue;
      if (perspective === 'ember' && p.team !== 0) continue;
      if (perspective === 'tide' && p.team !== 1) continue;
      if (perspective === 'seat' && selectedSeat !== null && p.id !== selectedSeat) continue;

      const [fx, fz] = DIR_VECTORS[p.facing];
      const range = KITS[p.kit].vision + (p.y >= 1 ? 2 : 0);
      const baseAngle = Math.atan2(fz, fx);
      const halfSpread = Math.acos(0.25); // ~75.5 degrees matching engine dot >= 0.25

      const origin = proj.toScreen(p.x + 0.5, p.z + 0.5, p.y + 0.12);
      ctx.beginPath();
      ctx.moveTo(origin.x, origin.y);
      const segs = 12;
      for (let i = 0; i <= segs; i++) {
        const a = baseAngle - halfSpread + (2 * halfSpread * i) / segs;
        const wx = p.x + 0.5 + Math.cos(a) * range;
        const wz = p.z + 0.5 + Math.sin(a) * range;
        const pt = proj.toScreen(wx, wz, p.y + 0.08);
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.closePath();
      ctx.fillStyle = p.team === 0 ? 'rgba(223, 74, 40, 0.04)' : 'rgba(28, 115, 184, 0.04)';
      ctx.fill();
      ctx.strokeStyle = p.team === 0 ? 'rgba(223, 74, 40, 0.26)' : 'rgba(28, 115, 184, 0.26)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawSortedEntities(
    proj: Projection,
    frame: ReplayFrame,
    prevFrame: ReplayFrame,
    tiles: readonly Tile[],
    vis: VisibilityMasks,
    fogActive: boolean,
    subProgress: number,
    animTime: number,
    selectedSeat: number | null,
    divergedSeats: Set<number> | null,
    recordHits: boolean,
    isSplitPane: boolean
  ): void {
    type DrawItem = { depth: number; draw: () => void };
    const items: DrawItem[] = [];

    // Beacons
    for (const b of frame.beacons) {
      if (b.hp <= 0) continue;
      if (fogActive && vis.combined[tileIndex(b.x, b.z)] === 0) continue;
      items.push({
        depth: b.x * 0.25 + b.z,
        draw: () => this.drawBeacon(proj, b.team, b.x, b.z, b.y, b.hp, animTime),
      });
    }

    // Loose / Pedestal Flags
    for (const f of frame.flags) {
      if (f.carrier !== null || f.flight !== null) continue;
      const isHome = f.x === f.home[0] && f.z === f.home[1];
      if (fogActive && !isHome && vis.combined[tileIndex(f.x, f.z)] === 0) continue;
      const tile = tiles[tileIndex(f.x, f.z)];
      const fy = tile ? tile.height : 0;
      items.push({
        depth: f.x * 0.25 + f.z + 0.05,
        draw: () => this.drawFlagStanding(proj, f.team, f.x, f.z, fy, isHome, animTime),
      });
    }

    // Overdrive Relics / Powerups
    if (frame.powerups && frame.powerups.length > 0) {
      for (const pu of frame.powerups) {
        if (pu.active === false || pu.claimed === true) continue;
        if (fogActive && vis.combined[tileIndex(pu.x, pu.z)] === 0) continue;
        const tile = tiles[tileIndex(pu.x, pu.z)];
        const py = pu.y ?? (tile && tile.kind !== 'void' ? tile.height : 0);
        items.push({
          depth: pu.x * 0.25 + pu.z + 0.08,
          draw: () => this.drawOverdriveRelic(proj, pu, py, animTime),
        });
      }
    }

    // Players
    for (let i = 0; i < frame.players.length; i++) {
      const p = frame.players[i]!;
      const prev = prevFrame.players[i] ?? p;
      const teleported = Math.abs(p.x - prev.x) > 8 || Math.abs(p.z - prev.z) > 8 || prev.wait > 0 || p.wait > 0;
      const t = teleported ? 1 : subProgress;
      const wx = lerp(prev.x, p.x, t);
      const wz = lerp(prev.z, p.z, t);
      const wy = lerp(prev.y, p.y, t);

      if (fogActive && vis.combined[tileIndex(p.x, p.z)] === 0) continue;

      const isSelected = selectedSeat === p.id;
      const isDiverged = divergedSeats ? divergedSeats.has(p.id) : false;

      items.push({
        depth: wx * 0.25 + wz + 0.15,
        draw: () =>
          this.drawPlayer(proj, p, wx, wz, wy, animTime, isSelected, isDiverged, recordHits, isSplitPane),
      });
    }

    items.sort((a, b) => a.depth - b.depth);
    for (const it of items) {
      it.draw();
    }
  }

  private drawBeacon(
    proj: Projection,
    team: TeamId,
    x: number,
    z: number,
    y: number,
    hp: number,
    animTime: number
  ): void {
    const ctx = this.ctx;
    const col = TEAM_COLORS[team];
    const base = proj.toScreen(x + 0.5, z + 0.5, y);
    const s = proj.tileSize;
    const bob = Math.sin(animTime * 4 + x) * 1.8;

    ctx.save();
    // Base pad shadow
    ctx.fillStyle = 'rgba(20, 24, 32, 0.26)';
    ctx.beginPath();
    ctx.ellipse(base.x, base.y + 1, s * 0.34, s * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();

    if (proj.mode === 'tactical2d') {
      ctx.fillStyle = col.main;
      ctx.beginPath();
      ctx.moveTo(base.x, base.y - s * 0.38);
      ctx.lineTo(base.x + s * 0.32, base.y);
      ctx.lineTo(base.x, base.y + s * 0.38);
      ctx.lineTo(base.x - s * 0.32, base.y);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#FFFDF8';
      ctx.lineWidth = 1.4;
      ctx.stroke();
    } else {
      // 3D Sensor Pylon Tower
      const tipY = base.y - s * 0.92 + bob;
      ctx.fillStyle = '#3B424E';
      ctx.beginPath();
      ctx.moveTo(base.x - s * 0.22, base.y);
      ctx.lineTo(base.x + s * 0.22, base.y);
      ctx.lineTo(base.x + s * 0.08, tipY + s * 0.22);
      ctx.lineTo(base.x - s * 0.08, tipY + s * 0.22);
      ctx.closePath();
      ctx.fill();

      // Glowing team crystal diamond at apex
      ctx.fillStyle = col.light;
      ctx.beginPath();
      ctx.moveTo(base.x, tipY - s * 0.24);
      ctx.lineTo(base.x + s * 0.19, tipY);
      ctx.lineTo(base.x, tipY + s * 0.2);
      ctx.lineTo(base.x - s * 0.19, tipY);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.1;
      ctx.stroke();

      // HP pips
      for (let i = 0; i < 2; i++) {
        ctx.fillStyle = i < hp ? '#FDE047' : 'rgba(255,255,255,0.25)';
        ctx.fillRect(base.x - 5 + i * 6, tipY - s * 0.38, 4, 2.5);
      }
    }
    ctx.restore();
  }

  private drawFlagStanding(
    proj: Projection,
    team: TeamId,
    x: number,
    z: number,
    y: number,
    isHome: boolean,
    animTime: number
  ): void {
    const ctx = this.ctx;
    const col = TEAM_COLORS[team];
    const base = proj.toScreen(x + 0.5, z + 0.5, y);
    const s = proj.tileSize;
    const wave = Math.sin(animTime * 5.2 + team * 2) * 3.2;

    ctx.save();
    // Dropped loose flag ring highlight
    if (!isHome) {
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(base.x, base.y, s * 0.52, s * (proj.mode === 'broadcast3d' ? 0.32 : 0.52), 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    const poleH = proj.mode === 'broadcast3d' ? s * 1.45 : s * 0.9;
    ctx.strokeStyle = '#332C24';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(base.x, base.y);
    ctx.lineTo(base.x, base.y - poleH);
    ctx.stroke();

    // Fluttering banner pennant
    ctx.fillStyle = col.main;
    ctx.beginPath();
    ctx.moveTo(base.x, base.y - poleH);
    ctx.quadraticCurveTo(base.x + s * 0.45, base.y - poleH + wave, base.x + s * 0.85, base.y - poleH + s * 0.22 + wave * 0.7);
    ctx.lineTo(base.x, base.y - poleH + s * 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#FFFDF8';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Gold finial orb
    ctx.fillStyle = '#FBBF24';
    ctx.beginPath();
    ctx.arc(base.x, base.y - poleH, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawPlayer(
    proj: Projection,
    p: PlayerState,
    wx: number,
    wz: number,
    wy: number,
    animTime: number,
    isSelected: boolean,
    isDiverged: boolean,
    recordHits: boolean,
    isSplitPane: boolean
  ): void {
    const ctx = this.ctx;
    const col = TEAM_COLORS[p.team];
    const base = proj.toScreen(wx + 0.5, wz + 0.5, wy);
    const s = proj.tileSize;
    const isRespawning = p.wait > 0;

    ctx.save();
    if (isRespawning) {
      ctx.globalAlpha = 0.42;
    }

    // Divergence halo (in Fork Compare mode!)
    if (isDiverged) {
      const pulse = 1 + Math.sin(animTime * 6 + p.id) * 0.14;
      ctx.strokeStyle = '#A855F7';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.ellipse(
        base.x,
        base.y,
        s * 0.68 * pulse,
        s * (proj.mode === 'broadcast3d' ? 0.44 : 0.68) * pulse,
        0,
        0,
        Math.PI * 2
      );
      ctx.stroke();
    }

    // Selected seat halo
    if (isSelected) {
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.ellipse(base.x, base.y, s * 0.62, s * (proj.mode === 'broadcast3d' ? 0.40 : 0.62), 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Bola-slowed status coiled ring!
    if (p.slowedTicks > 0 && !isRespawning) {
      const spin = animTime * 4.5;
      ctx.save();
      ctx.strokeStyle = '#9333EA';
      ctx.lineWidth = 2.2;
      ctx.setLineDash([4, 3]);
      ctx.lineDashOffset = -spin * 8;
      ctx.beginPath();
      ctx.ellipse(base.x, base.y, s * 0.55, s * (proj.mode === 'broadcast3d' ? 0.34 : 0.55), 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Facing arrow on the pitch
    if (!isRespawning) {
      const [fx, fz] = DIR_VECTORS[p.facing];
      const tip = proj.toScreen(wx + 0.5 + fx * 0.68, wz + 0.5 + fz * 0.68, wy + 0.04);
      const angle = Math.atan2(tip.y - base.y, tip.x - base.x);
      const headLen = Math.max(4, s * 0.22);
      ctx.fillStyle = col.dark;
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(tip.x - headLen * Math.cos(angle - 0.55), tip.y - headLen * Math.sin(angle - 0.55));
      ctx.lineTo(tip.x - headLen * Math.cos(angle + 0.55), tip.y - headLen * Math.sin(angle + 0.55));
      ctx.closePath();
      ctx.fill();
    }

    // Overdrive Speed Aura (bright golden supercharged glow when overdriveTicks > 0!)
    if ((p.overdriveTicks ?? 0) > 0 && !isRespawning) {
      const odPulse = 0.92 + Math.sin(animTime * 8.5 + p.id) * 0.14;
      const ryRatio = proj.mode === 'broadcast3d' ? 0.62 : 1;
      const odR = s * 1.15 * odPulse;
      const odGrad = ctx.createRadialGradient(base.x, base.y, s * 0.15, base.x, base.y, odR);
      odGrad.addColorStop(0, 'rgba(250, 204, 21, 0.56)');
      odGrad.addColorStop(0.6, 'rgba(245, 158, 11, 0.28)');
      odGrad.addColorStop(1, 'rgba(250, 204, 21, 0)');
      ctx.fillStyle = odGrad;
      ctx.beginPath();
      ctx.ellipse(base.x, base.y, odR, odR * ryRatio, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.strokeStyle = '#FACC15';
      ctx.lineWidth = 2.4;
      ctx.setLineDash([6, 3]);
      ctx.lineDashOffset = -animTime * 28;
      ctx.beginPath();
      ctx.ellipse(base.x, base.y, s * 0.72 * odPulse, s * 0.72 * ryRatio * odPulse, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Drop shadow (chunkier ground anchor)
    ctx.fillStyle = 'rgba(18, 22, 30, 0.34)';
    ctx.beginPath();
    ctx.ellipse(base.x, base.y + 1.5, s * 0.44, s * (proj.mode === 'broadcast3d' ? 0.27 : 0.44), 0, 0, Math.PI * 2);
    ctx.fill();

    const bodyH = proj.mode === 'broadcast3d' ? s * 1.02 : 0;
    const centerY = base.y - bodyH * 0.5;
    const hasMultiHp = (p.maxHp ?? 1) >= 2;
    const curHp = p.hp ?? p.maxHp ?? 1;
    const maxHp = p.maxHp ?? 1;

    if (proj.mode === 'tactical2d') {
      // ~25% chunkier high-contrast Tactical 2D pawn
      const r = Math.max(8.5, s * 0.52);
      ctx.fillStyle = col.main;
      ctx.beginPath();
      ctx.arc(base.x, base.y, r, 0, Math.PI * 2);
      ctx.fill();
      // Bold dark outer contour + bright crisp inner rim
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = isSelected ? '#FBBF24' : '#FFFDF8';
      ctx.lineWidth = isSelected ? 2.2 : 1.3;
      ctx.beginPath();
      ctx.arc(base.x, base.y, r - 1.4, 0, Math.PI * 2);
      ctx.stroke();

      // Kit short letter inside circle
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `800 ${Math.max(9, Math.round(r * 1.05))}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(KITS[p.kit].short, base.x, base.y + 0.5);

      // Tiny seat ID corner tag with crisp white stroke outline for clarity over heatmap/water
      ctx.font = '800 8.5px "JetBrains Mono", monospace';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = 'rgba(255, 253, 248, 0.94)';
      ctx.strokeText(String(p.id), base.x + r * 0.95, base.y - r * 0.78);
      ctx.fillStyle = '#0F172A';
      ctx.fillText(String(p.id), base.x + r * 0.95, base.y - r * 0.78);

      // 2-HP shield pips below Tactical 2D circle
      if (hasMultiHp && !isRespawning) {
        this.drawHpPips(base.x, base.y + r + 5, curHp, maxHp);
      }
    } else {
      // === Chunkier (~28% larger), Higher-Contrast 3D Voxel Broadcast Pawn ===
      const bw = Math.max(11.5, s * 0.58);
      const bh = Math.max(14, s * 0.78);
      const bx = base.x - bw / 2;
      const by = base.y - bh;

      // Torso jersey rounded block
      this.roundRect(bx, by, bw, bh, Math.max(3.5, s * 0.16));
      ctx.fillStyle = col.main;
      ctx.fill();
      // Left sunlit highlight strip & right deep shade strip for crisp 3D contrast
      ctx.fillStyle = col.light;
      ctx.fillRect(bx + 1.5, by + 2.5, bw * 0.22, bh - 5);
      ctx.fillStyle = col.dark;
      ctx.fillRect(bx + bw * 0.68, by + 2.5, bw * 0.30, bh - 5);
      // Bold dark outline + crisp white/gold rim
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 2.1;
      this.roundRect(bx, by, bw, bh, Math.max(3.5, s * 0.16));
      ctx.stroke();
      ctx.strokeStyle = isSelected ? '#FBBF24' : 'rgba(255, 253, 248, 0.85)';
      ctx.lineWidth = isSelected ? 2.0 : 1.0;
      this.roundRect(bx + 1, by + 1, bw - 2, bh - 2, Math.max(2.5, s * 0.12));
      ctx.stroke();

      // Head / Helmet cube-orb (chunkier with dark contour)
      const headR = Math.max(5, s * 0.27);
      const headY = by - headR * 0.52;
      ctx.fillStyle = '#FFF9EE';
      ctx.beginPath();
      ctx.arc(base.x, headY, headR, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Crisp Kit Badge Pill (`R`/`E`/`I` + seat ID) with optional 2-HP Shield Pips right underneath!
      const kitSpec = KITS[p.kit];
      const badgeW = isSplitPane ? Math.max(14, s * 0.70) : Math.max(17, s * 0.80);
      const badgeH = isSplitPane ? Math.max(10.5, s * 0.44) : Math.max(12, s * 0.48);
      const extraHpH = hasMultiHp && !isRespawning ? 7 : 0;
      const totalH = badgeH + extraHpH;
      const rawCenterY = headY - headR - totalH / 2 - 3;
      const placed = this.reserveLabelCenter(base.x, rawCenterY, badgeW, totalH);
      const badgeX = placed.cx - badgeW / 2;
      const badgeY = placed.cy - totalH / 2;

      // Subtle leader stem if nudged upward to avoid overlap
      if (rawCenterY - placed.cy > 2) {
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.48)';
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.moveTo(base.x, headY - headR);
        ctx.lineTo(placed.cx, badgeY + totalH);
        ctx.stroke();
      }

      this.roundRect(badgeX, badgeY, badgeW, badgeH, 4);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
      ctx.fill();
      ctx.strokeStyle = KIT_BADGE_BG[p.kit];
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.font = `800 ${Math.max(8, Math.round(badgeH * 0.72))}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = KIT_BADGE_BG[p.kit];
      ctx.fillText(`${kitSpec.short}${p.id}`, placed.cx, badgeY + badgeH / 2 + 0.5);

      // 2-HP Shield Pips right beneath the kit badge!
      if (hasMultiHp && !isRespawning) {
        this.drawHpPips(placed.cx, badgeY + badgeH + 4.5, curHp, maxHp);
      }
    }

    // Carried Enemy Banner waving overhead + unmistakable Carrier Spotlight Halo!
    if (p.carrying !== null && !isRespawning) {
      const fCol = TEAM_COLORS[p.carrying];
      const poleBaseY = proj.mode === 'broadcast3d' ? base.y - s * 1.1 : base.y - s * 0.35;
      const poleTopY = poleBaseY - s * 1.15;
      const wave = Math.sin(animTime * 7.5 + p.id) * 3.5;
      const pulse = 0.92 + Math.sin(animTime * 5.4 + p.id) * 0.14;
      const ryRatio = proj.mode === 'broadcast3d' ? 0.62 : 1;

      // Pulsing golden + team spotlight glow beneath flag carrier
      const spotR = s * 1.48 * pulse;
      const spotGrad = ctx.createRadialGradient(base.x, base.y, s * 0.2, base.x, base.y, spotR);
      spotGrad.addColorStop(0, 'rgba(251, 191, 36, 0.52)');
      spotGrad.addColorStop(0.5, col.glow);
      spotGrad.addColorStop(1, 'rgba(251, 191, 36, 0)');
      ctx.fillStyle = spotGrad;
      ctx.beginPath();
      ctx.ellipse(base.x, base.y, spotR, spotR * ryRatio, 0, 0, Math.PI * 2);
      ctx.fill();

      // Double concentric carrier golden lock-on rings
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.ellipse(base.x, base.y, s * 0.62 * pulse, s * 0.62 * ryRatio * pulse, 0, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(254, 240, 138, 0.85)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.ellipse(base.x, base.y, s * 0.92 * pulse, s * 0.92 * ryRatio * pulse, 0, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = '#29231D';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(base.x, poleBaseY);
      ctx.lineTo(base.x, poleTopY);
      ctx.stroke();

      ctx.fillStyle = fCol.main;
      ctx.beginPath();
      ctx.moveTo(base.x, poleTopY);
      ctx.quadraticCurveTo(
        base.x + s * 0.45,
        poleTopY + wave,
        base.x + s * 0.88,
        poleTopY + s * 0.24 + wave * 0.8
      );
      ctx.lineTo(base.x, poleTopY + s * 0.48);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#FFFDF8';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    if (recordHits) {
      this.hitTargets.push({
        seatId: p.id,
        sx: base.x,
        sy: centerY,
        radius: Math.max(14, s * 0.72),
      });
    }

    ctx.restore();
  }

  private drawHpPips(cx: number, cy: number, hp: number, maxHp: number): void {
    const ctx = this.ctx;
    const count = Math.min(4, Math.max(2, maxHp));
    const r = 2.7;
    const gap = 7.2;
    const startX = cx - ((count - 1) * gap) / 2;
    const full = hp >= count;

    ctx.save();
    for (let i = 0; i < count; i++) {
      const px = startX + i * gap;
      const alive = i < hp;
      ctx.beginPath();
      ctx.arc(px, cy, r, 0, Math.PI * 2);
      if (alive) {
        ctx.fillStyle = full ? '#10B981' : '#F59E0B';
        ctx.fill();
        ctx.strokeStyle = '#FFFDF8';
        ctx.lineWidth = 1.1;
        ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
        ctx.fill();
        ctx.strokeStyle = '#EF4444';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawOverdriveRelic(
    proj: Projection,
    pu: PowerupState,
    y: number,
    animTime: number
  ): void {
    const ctx = this.ctx;
    const s = proj.tileSize;
    const ryRatio = proj.mode === 'broadcast3d' ? 0.62 : 1;
    const base = proj.toScreen(pu.x + 0.5, pu.z + 0.5, y + 0.04);
    const pulse = 0.9 + Math.sin(animTime * 4.5 + pu.x) * 0.14;
    const bob = Math.sin(animTime * 3.8 + pu.z) * 3.2;

    ctx.save();
    // Glowing RELIC ground ring
    const glowR = s * 0.95 * pulse;
    const grad = ctx.createRadialGradient(base.x, base.y, s * 0.1, base.x, base.y, glowR);
    grad.addColorStop(0, 'rgba(250, 204, 21, 0.55)');
    grad.addColorStop(0.6, 'rgba(245, 158, 11, 0.22)');
    grad.addColorStop(1, 'rgba(250, 204, 21, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(base.x, base.y, glowR, glowR * ryRatio, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.ellipse(base.x, base.y, s * 0.52 * pulse, s * 0.52 * ryRatio * pulse, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Floating faceted golden Overdrive crystal diamond
    const cy = proj.mode === 'broadcast3d' ? base.y - s * 0.85 + bob : base.y + bob * 0.25;
    const dw = Math.max(5.5, s * 0.28);
    const dh = Math.max(8, s * 0.44);

    ctx.fillStyle = '#FACC15';
    ctx.beginPath();
    ctx.moveTo(base.x, cy - dh);
    ctx.lineTo(base.x + dw, cy);
    ctx.lineTo(base.x, cy + dh);
    ctx.lineTo(base.x - dw, cy);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#78350F';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Inner white highlight facet
    ctx.fillStyle = '#FEF9C3';
    ctx.beginPath();
    ctx.moveTo(base.x, cy - dh * 0.58);
    ctx.lineTo(base.x + dw * 0.45, cy);
    ctx.lineTo(base.x, cy + dh * 0.35);
    ctx.lineTo(base.x - dw * 0.45, cy);
    ctx.closePath();
    ctx.fill();

    // Crisp compact RELIC tag on floor rim
    ctx.font = '800 8px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#92400E';
    ctx.fillText('RELIC', base.x, base.y + s * 0.34);
    ctx.restore();
  }

  /**
   * Crystal-clear ground-only smoke zones drawn UNDERNEATH players, flags, and bridges!
   * Subtle translucent floor tint + crisp dashed slate/teal perimeter + tiny corner mist ticks.
   */
  private drawSmokeZones(proj: Projection, frame: ReplayFrame, animTime: number): void {
    if (!frame.smokes || frame.smokes.length === 0) return;
    const ctx = this.ctx;
    const s = proj.tileSize;
    const perimY = proj.mode === 'broadcast3d' ? 0.05 : 0;

    ctx.save();
    for (const sm of frame.smokes) {
      if (sm.expiresTick <= frame.tick) continue;
      const minX = Math.max(0, sm.x - sm.radius);
      const maxX = Math.min(WIDTH - 1, sm.x + sm.radius);
      const minZ = Math.max(0, sm.z - sm.radius);
      const maxZ = Math.min(DEPTH - 1, sm.z + sm.radius);

      const p00 = proj.toScreen(minX, minZ, perimY);
      const p10 = proj.toScreen(maxX + 1, minZ, perimY);
      const p11 = proj.toScreen(maxX + 1, maxZ + 1, perimY);
      const p01 = proj.toScreen(minX, maxZ + 1, perimY);

      // Subtle translucent floor tint (players & bridges stay 100% sharp on top!)
      ctx.beginPath();
      ctx.moveTo(p00.x, p00.y);
      ctx.lineTo(p10.x, p10.y);
      ctx.lineTo(p11.x, p11.y);
      ctx.lineTo(p01.x, p01.y);
      ctx.closePath();
      ctx.fillStyle = 'rgba(226, 232, 240, 0.22)';
      ctx.fill();

      // Tiny soft corner mist accents on the floor only
      const drift = Math.sin(animTime * 1.5 + sm.x + sm.z) * 1.6;
      const corners = [p00, p10, p11, p01];
      for (const c of corners) {
        const mr = Math.max(5, s * 0.32);
        const mg = ctx.createRadialGradient(c.x + drift * 0.3, c.y, 1, c.x, c.y, mr);
        mg.addColorStop(0, 'rgba(226, 232, 240, 0.28)');
        mg.addColorStop(1, 'rgba(148, 163, 184, 0)');
        ctx.fillStyle = mg;
        ctx.beginPath();
        ctx.arc(c.x, c.y, mr, 0, Math.PI * 2);
        ctx.fill();
      }

      // Crisp dashed soft-slate/teal perimeter border
      ctx.strokeStyle = sm.team === 0 ? 'rgba(100, 116, 139, 0.72)' : 'rgba(15, 118, 110, 0.72)';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 4]);
      ctx.lineDashOffset = -animTime * 8;
      ctx.beginPath();
      ctx.moveTo(p00.x, p00.y);
      ctx.lineTo(p10.x, p10.y);
      ctx.lineTo(p11.x, p11.y);
      ctx.lineTo(p01.x, p01.y);
      ctx.closePath();
      ctx.stroke();

      // Inner delicate teal shimmer accent
      ctx.strokeStyle = 'rgba(45, 212, 191, 0.32)';
      ctx.lineWidth = 0.9;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  /**
   * Animated Tactical Chalkboard Plan Arrows shown for the first 3.0 beats of a round/plan!
   */
  private drawRoundPlans(
    proj: Projection,
    plans: readonly ActiveRoundPlan[],
    animTime: number
  ): void {
    const ctx = this.ctx;
    ctx.save();
    for (const plan of plans) {
      const t = Math.max(0, Math.min(1, plan.age / Math.max(0.01, plan.duration)));
      const fadeIn = Math.min(1, plan.age / 0.22);
      const fadeOut = t > 0.72 ? Math.max(0, 1 - (t - 0.72) / 0.28) : 1;
      const alpha = fadeIn * fadeOut;
      if (alpha <= 0.02) continue;

      const strokeMain = plan.team === 0 ? '#EA580C' : '#0284C7';
      const strokeGlow = plan.team === 0 ? 'rgba(249, 115, 22, 0.36)' : 'rgba(56, 189, 248, 0.36)';
      const tagBg = plan.team === 0 ? 'rgba(194, 65, 12, 0.90)' : 'rgba(3, 105, 161, 0.90)';

      for (const arrow of plan.arrows) {
        if (!arrow.points || arrow.points.length < 2) continue;
        const pts = arrow.points.map(([wx, wz]) =>
          proj.toScreen(wx + 0.5, wz + 0.5, proj.mode === 'broadcast3d' ? 0.14 : 0)
        );

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // Soft glowing chalkboard under-stroke
        ctx.strokeStyle = strokeGlow;
        ctx.lineWidth = 6.5;
        ctx.beginPath();
        pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.stroke();

        // Crisp marching animated dashed route arrow
        ctx.strokeStyle = strokeMain;
        ctx.lineWidth = 2.8;
        ctx.setLineDash([8, 5]);
        ctx.lineDashOffset = -animTime * 34;
        ctx.beginPath();
        pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.stroke();
        ctx.setLineDash([]);

        // Crisp filled arrowhead at destination
        const prev = pts[pts.length - 2]!;
        const tip = pts[pts.length - 1]!;
        const ang = Math.atan2(tip.y - prev.y, tip.x - prev.x);
        const head = 10;
        ctx.fillStyle = strokeMain;
        ctx.beginPath();
        ctx.moveTo(tip.x, tip.y);
        ctx.lineTo(tip.x - head * Math.cos(ang - 0.45), tip.y - head * Math.sin(ang - 0.45));
        ctx.lineTo(tip.x - head * Math.cos(ang + 0.45), tip.y - head * Math.sin(ang + 0.45));
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = '#FFFDF8';
        ctx.lineWidth = 1.1;
        ctx.stroke();

        // Compact route label pill near destination (e.g. "R0 → NORTH")
        if (arrow.label) {
          this.drawMicroPill(tip.x, tip.y - 14, arrow.label, tagBg);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  }

  private drawThrowArcs(
    proj: Projection,
    throws: readonly VisualThrowArc[],
    prevThrows: readonly VisualThrowArc[],
    subProgress: number,
    animTime: number
  ): void {
    const all = [
      ...prevThrows.map((t) => ({ arc: t, fade: 0.35 })),
      ...throws.map((t) => ({ arc: t, fade: 1.0 })),
    ];
    if (all.length === 0) return;

    const ctx = this.ctx;
    ctx.save();
    for (const { arc, fade } of all) {
      const fCol = TEAM_COLORS[arc.flag];
      const steps = 20;
      ctx.globalAlpha = fade;

      // Ground shadow path
      ctx.strokeStyle = 'rgba(42, 36, 28, 0.20)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      const gStart = proj.toScreen(arc.fromX + 0.5, arc.fromZ + 0.5, arc.fromY);
      const gEnd = proj.toScreen(arc.toX + 0.5, arc.toZ + 0.5, arc.toY);
      ctx.moveTo(gStart.x, gStart.y);
      ctx.lineTo(gEnd.x, gEnd.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Parabolic elevated arc matching engine flightPoint()
      ctx.strokeStyle = arc.outcome === 'catch' ? '#10B981' : arc.outcome === 'intercept' ? '#EF4444' : '#F59E0B';
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const fp = flightPoint(arc.fromX, arc.fromY, arc.fromZ, arc.toX, arc.toY, arc.toZ, u);
        const pt =
          proj.mode === 'broadcast3d'
            ? proj.toScreen(fp.x + 0.5, fp.z + 0.5, fp.y)
            : {
                x: proj.toScreen(fp.x + 0.5, fp.z + 0.5).x,
                y: proj.toScreen(fp.x + 0.5, fp.z + 0.5).y - (fp.y - arc.fromY) * 5,
              };
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();

      // Landing target reticle
      ctx.strokeStyle = arc.outcome === 'catch' ? '#10B981' : '#F59E0B';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(gEnd.x, gEnd.y, Math.max(5, proj.tileSize * 0.34), 0, Math.PI * 2);
      ctx.stroke();

      // Animated flying banner orb along parabola
      const u = fade < 1 ? 1 : (subProgress * 0.75 + ((animTime * 0.9) % 1) * 0.25) % 1;
      const fp = flightPoint(arc.fromX, arc.fromY, arc.fromZ, arc.toX, arc.toY, arc.toZ, u);
      const orb =
        proj.mode === 'broadcast3d'
          ? proj.toScreen(fp.x + 0.5, fp.z + 0.5, fp.y)
          : {
              x: proj.toScreen(fp.x + 0.5, fp.z + 0.5).x,
              y: proj.toScreen(fp.x + 0.5, fp.z + 0.5).y - (fp.y - arc.fromY) * 5,
            };

      ctx.fillStyle = fCol.main;
      ctx.beginPath();
      ctx.arc(orb.x, orb.y, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Label pill at apex
      if (fade === 1) {
        const apex = flightPoint(arc.fromX, arc.fromY, arc.fromZ, arc.toX, arc.toY, arc.toZ, 0.5);
        const ap = proj.toScreen(apex.x + 0.5, apex.z + 0.5, proj.mode === 'broadcast3d' ? apex.y + 0.5 : 0);
        const tag =
          arc.outcome === 'catch'
            ? `CATCH S${arc.catcher ?? ''}`
            : arc.outcome === 'intercept'
              ? 'INTERCEPT!'
              : 'RELAY THROW';
        this.drawMicroPill(ap.x, ap.y - 8, tag, arc.outcome === 'catch' ? '#059669' : '#D97706');
      }
    }
    ctx.restore();
  }

  private drawBolaArcs(
    proj: Projection,
    bolas: readonly VisualBolaArc[],
    subProgress: number,
    animTime: number
  ): void {
    if (bolas.length === 0) return;
    const ctx = this.ctx;
    ctx.save();
    for (const b of bolas) {
      const pA = proj.toScreen(b.fromX + 0.5, b.fromZ + 0.5, b.fromY + 0.7);
      const pB = proj.toScreen(b.toX + 0.5, b.toZ + 0.5, b.toY + 0.6);

      ctx.strokeStyle = '#9333EA';
      ctx.lineWidth = 2.2;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(pA.x, pA.y);
      ctx.lineTo(pB.x, pB.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Spinning dual bola weights
      const u = (subProgress * 0.6 + ((animTime * 1.4) % 1) * 0.4) % 1;
      const bx = lerp(pA.x, pB.x, u);
      const by = lerp(pA.y, pB.y, u);
      const ang = animTime * 14;
      const r = 6;
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(bx - Math.cos(ang) * r, by - Math.sin(ang) * r);
      ctx.lineTo(bx + Math.cos(ang) * r, by + Math.sin(ang) * r);
      ctx.stroke();
      ctx.fillStyle = '#9333EA';
      ctx.beginPath();
      ctx.arc(bx - Math.cos(ang) * r, by - Math.sin(ang) * r, 2.8, 0, Math.PI * 2);
      ctx.arc(bx + Math.cos(ang) * r, by + Math.sin(ang) * r, 2.8, 0, Math.PI * 2);
      ctx.fill();

      // Offset BOLA SNARE cleanly above the midpoint and away from target's kit badge
      const midX = (pA.x + pB.x) / 2 + (pA.x >= pB.x ? 14 : -14);
      const midY = Math.min(pA.y, pB.y) - 24;
      this.drawMicroPill(midX, midY, 'BOLA SNARE', '#7C3AED');
    }
    ctx.restore();
  }

  private drawActionVfx(
    proj: Projection,
    vfxList: readonly ActiveActionVfx[],
    tiles: readonly Tile[],
    vis: VisibilityMasks,
    fogActive: boolean,
    animTime: number
  ): void {
    if (vfxList.length === 0) return;
    const ctx = this.ctx;
    const s = proj.tileSize;
    const ryRatio = proj.mode === 'broadcast3d' ? 0.62 : 1;

    ctx.save();
    for (const ev of vfxList) {
      if (fogActive && ev.kind !== 'capture' && vis.combined[tileIndex(ev.x, ev.z)] === 0) continue;
      const t = Math.max(0, Math.min(1, ev.age / Math.max(0.01, ev.duration)));
      const fade = t < 0.72 ? 1 : Math.max(0, 1 - (t - 0.72) / 0.28);
      const tile = tiles[tileIndex(ev.x, ev.z)];
      const ey = tile && tile.kind !== 'void' ? tile.height : 0;
      const center = proj.toScreen(ev.x + 0.5, ev.z + 0.5, ey + 0.08);

      ctx.save();
      ctx.globalAlpha = fade;

      if (ev.kind === 'place') {
        // Glowing emerald highlight on newly built plank + expanding build ring + "+PLANK" pill
        const p00 = proj.toScreen(ev.x, ev.z, 0.06);
        const p10 = proj.toScreen(ev.x + 1, ev.z, 0.06);
        const p11 = proj.toScreen(ev.x + 1, ev.z + 1, 0.06);
        const p01 = proj.toScreen(ev.x, ev.z + 1, 0.06);
        ctx.strokeStyle = '#10B981';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(p00.x, p00.y);
        ctx.lineTo(p10.x, p10.y);
        ctx.lineTo(p11.x, p11.y);
        ctx.lineTo(p01.x, p01.y);
        ctx.closePath();
        ctx.stroke();

        const ringR = s * (0.45 + Math.min(1, t * 1.4) * 1.15);
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
        ctx.lineWidth = 2.2 * (1 - t * 0.5);
        ctx.beginPath();
        ctx.ellipse(center.x, center.y, ringR, ringR * ryRatio, 0, 0, Math.PI * 2);
        ctx.stroke();

        this.drawMicroPill(center.x, center.y - s * 0.85 - t * 6, '+PLANK', '#059669');
      } else if (ev.kind === 'demo') {
        // Fiery orange-red burst ring + radiating wood-splinter ticks + bold "BRIDGE DEMO!" pill
        const burstR = s * (0.5 + Math.min(1, t * 1.35) * 1.45);
        ctx.fillStyle = `rgba(234, 88, 12, ${(1 - t) * 0.34})`;
        ctx.beginPath();
        ctx.ellipse(center.x, center.y, burstR * 0.85, burstR * 0.85 * ryRatio, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#EA580C';
        ctx.lineWidth = 2.8 * (1 - t * 0.45);
        ctx.beginPath();
        ctx.ellipse(center.x, center.y, burstR, burstR * ryRatio, 0, 0, Math.PI * 2);
        ctx.stroke();

        // 6 radiating wood splinter shards flying outward
        const splinters = 6;
        for (let i = 0; i < splinters; i++) {
          const ang = (i / splinters) * Math.PI * 2 + 0.4 + animTime * 0.6;
          const r0 = s * (0.35 + t * 0.9);
          const r1 = r0 + s * 0.34;
          ctx.strokeStyle = i % 2 === 0 ? '#D97706' : '#F97316';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(center.x + Math.cos(ang) * r0, center.y + Math.sin(ang) * r0 * ryRatio - t * 8);
          ctx.lineTo(center.x + Math.cos(ang) * r1, center.y + Math.sin(ang) * r1 * ryRatio - t * 12);
          ctx.stroke();
        }

        this.drawMicroPill(center.x, center.y - s * 1.05 - t * 6, 'BRIDGE DEMO!', '#DC2626');
      } else if (ev.kind === 'tag') {
        // Crimson/amber KO burst ring + "TAG!" pill + subtle dashed KO arc toward respawn point
        const ringR = s * (0.45 + Math.min(1, t * 1.5) * 1.25);
        ctx.strokeStyle = '#EF4444';
        ctx.lineWidth = 2.6 * (1 - t * 0.4);
        ctx.beginPath();
        ctx.ellipse(center.x, center.y, ringR, ringR * ryRatio, 0, 0, Math.PI * 2);
        ctx.stroke();

        // Dashed KO trajectory arc to respawn slot so viewer sees why tagged unit returned to base
        if (ev.spawnX !== undefined && ev.spawnZ !== undefined) {
          const sp = proj.toScreen(ev.spawnX + 0.5, ev.spawnZ + 0.5, 0.12);
          const midX = (center.x + sp.x) / 2;
          const midY = Math.min(center.y, sp.y) - Math.max(24, s * 1.4);
          ctx.save();
          ctx.strokeStyle = 'rgba(239, 68, 68, 0.52)';
          ctx.lineWidth = 1.6;
          ctx.setLineDash([5, 4]);
          ctx.lineDashOffset = -animTime * 28;
          ctx.beginPath();
          ctx.moveTo(center.x, center.y);
          ctx.quadraticCurveTo(midX, midY, sp.x, sp.y);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.fillStyle = 'rgba(239, 68, 68, 0.72)';
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 3.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        const tagLbl = ev.target !== undefined ? `TAG! S${ev.target}` : 'TAG!';
        this.drawMicroPill(center.x, center.y - s * 1.15 - t * 5, tagLbl, '#DC2626');
      } else if (ev.kind === 'steal') {
        // Pedestal steal burst ring + "FLAG STOLEN!" pill
        const col = TEAM_COLORS[ev.team];
        const ringR = s * (0.6 + Math.min(1, t * 1.3) * 1.55);
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 2.6 * (1 - t * 0.4);
        ctx.beginPath();
        ctx.ellipse(center.x, center.y, ringR, ringR * ryRatio, 0, 0, Math.PI * 2);
        ctx.stroke();

        this.drawMicroPill(center.x, center.y - s * 1.25 - t * 5, 'FLAG STOLEN!', col.main);
      } else if (ev.kind === 'shield_break') {
        // Amber shield shatter ring + 4 shield shard ticks + "SHIELD BREAK!" pill (distinct from red KO!)
        const ringR = s * (0.48 + Math.min(1, t * 1.4) * 1.15);
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 2.8 * (1 - t * 0.4);
        ctx.beginPath();
        ctx.ellipse(center.x, center.y, ringR, ringR * ryRatio, 0, 0, Math.PI * 2);
        ctx.stroke();

        for (let i = 0; i < 4; i++) {
          const ang = (i / 4) * Math.PI * 2 + Math.PI / 4;
          const r0 = s * (0.32 + t * 0.75);
          const r1 = r0 + s * 0.28;
          ctx.strokeStyle = '#FBBF24';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(center.x + Math.cos(ang) * r0, center.y + Math.sin(ang) * r0 * ryRatio - t * 6);
          ctx.lineTo(center.x + Math.cos(ang) * r1, center.y + Math.sin(ang) * r1 * ryRatio - t * 9);
          ctx.stroke();
        }

        this.drawMicroPill(center.x, center.y - s * 1.15 - t * 5, 'SHIELD BREAK!', '#D97706');
      } else if (ev.kind === 'powerup_claim') {
        // Golden Overdrive relic claim burst + "OVERDRIVE!" pill
        const r1 = s * (0.6 + t * 2.4);
        const r2 = s * (0.35 + t * 1.6);
        ctx.strokeStyle = '#FACC15';
        ctx.lineWidth = 3.2 * (1 - t * 0.45);
        ctx.beginPath();
        ctx.ellipse(center.x, center.y, r1, r1 * ryRatio, 0, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 2.2 * (1 - t * 0.4);
        ctx.beginPath();
        ctx.ellipse(center.x, center.y, r2, r2 * ryRatio, 0, 0, Math.PI * 2);
        ctx.stroke();

        this.drawMicroPill(center.x, center.y - s * 1.3 - t * 6, '⚡ OVERDRIVE!', '#B45309');
      } else if (ev.kind === 'capture') {
        // Massive double expanding GOAL shockwave rings on scoring pedestal!
        const col = TEAM_COLORS[ev.team];
        const r1 = s * (0.8 + t * 3.8);
        const r2 = s * (0.4 + t * 2.5);
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 3.6 * (1 - t * 0.55);
        ctx.beginPath();
        ctx.ellipse(center.x, center.y, r1, r1 * ryRatio, 0, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = col.main;
        ctx.lineWidth = 2.8 * (1 - t * 0.4);
        ctx.beginPath();
        ctx.ellipse(center.x, center.y, r2, r2 * ryRatio, 0, 0, Math.PI * 2);
        ctx.stroke();

        this.drawMicroPill(center.x, center.y - s * 1.5 - t * 8, '★ GOAL! ★', col.main);
      }

      ctx.restore();
    }
    ctx.restore();
  }

  private drawBroadcastBanner(vp: ViewportRect, banner: ActiveBanner): void {
    const ctx = this.ctx;
    const t = Math.max(0, Math.min(1, banner.age / Math.max(0.01, banner.duration)));
    const fadeIn = Math.min(1, banner.age / 0.25);
    const fadeOut = t > 0.8 ? Math.max(0, 1 - (t - 0.8) / 0.2) : 1;
    const alpha = fadeIn * fadeOut;
    if (alpha <= 0.02) return;

    const isCelebration = banner.kind === 'goal' || banner.kind === 'round_win';
    const accent =
      banner.kind === 'round_win'
        ? '#F59E0B'
        : banner.kind === 'goal'
          ? banner.team === 0
            ? '#DF4A28'
            : '#1C73B8'
          : banner.kind === 'coach_patch'
            ? '#059669'
            : banner.kind === 'halftime_swap'
              ? '#7C3AED'
              : '#0891B2';

    const bgTint = isCelebration ? 'rgba(20, 24, 34, 0.95)' : 'rgba(255, 253, 248, 0.96)';
    const titleInk = isCelebration ? '#FEF08A' : '#0F172A';
    const subInk = isCelebration ? '#F8FAFC' : '#334155';

    ctx.save();
    ctx.globalAlpha = alpha;
    const maxW = Math.min(580, vp.w - 40);
    ctx.font = '800 14px "Plus Jakarta Sans", sans-serif';
    const titleW = ctx.measureText(banner.title).width;
    ctx.font = '600 11.5px "Plus Jakarta Sans", sans-serif';
    const subText = banner.subtitle.length > 86 ? `${banner.subtitle.slice(0, 85)}…` : banner.subtitle;
    const subW = ctx.measureText(subText).width;
    const bw = Math.min(maxW, Math.max(280, Math.max(titleW, subW) + 46));
    const bh = 52;
    const bx = vp.x + vp.w / 2 - bw / 2;
    const by = vp.y + 56 - (1 - fadeIn) * 10;

    // Drop shadow
    ctx.fillStyle = 'rgba(15, 23, 42, 0.20)';
    this.roundRect(bx + 2, by + 5, bw, bh, 12);
    ctx.fill();

    // Banner body
    this.roundRect(bx, by, bw, bh, 12);
    ctx.fillStyle = bgTint;
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Accent top stripe
    ctx.fillStyle = accent;
    this.roundRect(bx + 12, by, bw - 24, 3.5, 2);
    ctx.fill();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 14px "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = titleInk;
    ctx.fillText(banner.title, bx + bw / 2, by + 19, bw - 24);

    ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = subInk;
    ctx.fillText(subText, bx + bw / 2, by + 38, bw - 24);
    ctx.restore();
  }

  /**
   * Subtle, clean on-pitch radio visualization: pulsing speaker halos + thin dashed team comms arcs.
   * All readable radio text lives in the dedicated bottom-left Broadcast Comms Ticker (zero pitch clutter!).
   */
  private drawRadioArcs(
    proj: Projection,
    frame: ReplayFrame,
    vis: VisibilityMasks,
    fogActive: boolean,
    animTime: number
  ): void {
    const ctx = this.ctx;
    const s = proj.tileSize;
    const ryRatio = proj.mode === 'broadcast3d' ? 0.62 : 1;
    const speakers: Array<{ team: TeamId; sender: PlayerState }> = [];
    const seenSenders = new Set<number>();

    for (let team = 0 as TeamId; team <= 1; team = (team + 1) as TeamId) {
      const msgs = frame.radio[team] ?? [];
      for (let i = msgs.length - 1; i >= 0; i--) {
        const msg = msgs[i]!;
        if (!msg.text || !msg.text.trim()) continue;
        // Draw comms arcs ONLY on the exact beat a message is sent to eliminate background line noise!
        if (msg.tick !== undefined && Math.abs(frame.tick - msg.tick) > 20) continue;
        const sender = frame.players.find((pl) => pl.id === msg.from);
        if (!sender || sender.wait > 0 || seenSenders.has(sender.id)) continue;
        if (fogActive && vis.combined[tileIndex(sender.x, sender.z)] === 0) continue;
        seenSenders.add(sender.id);
        speakers.push({ team, sender });
      }
    }

    if (speakers.length === 0) return;

    ctx.save();
    for (const { team, sender } of speakers.slice(0, 4)) {
      const col = TEAM_COLORS[team];
      const base = proj.toScreen(sender.x + 0.5, sender.z + 0.5, sender.y + 0.04);
      const sPt = proj.toScreen(sender.x + 0.5, sender.z + 0.5, sender.y + 0.85);

      // Subtle pulsing speaker radio wave halo around the speaking player
      const phase = (animTime * 1.4 + sender.id * 0.27) % 1;
      const haloR = s * (0.55 + phase * 0.85);
      ctx.strokeStyle = col.light;
      ctx.globalAlpha = (1 - phase) * 0.45;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.ellipse(base.x, base.y, haloR, haloR * ryRatio, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Very thin dashed team comms arcs (opacity 0.28) to nearest 2-3 active teammates
      const mates = frame.players
        .filter((m) => m.team === team && m.id !== sender.id && m.wait === 0)
        .sort(
          (a, b) =>
            Math.hypot(a.x - sender.x, a.z - sender.z) - Math.hypot(b.x - sender.x, b.z - sender.z)
        );
      for (const mate of mates.slice(0, 3)) {
        const mPt = proj.toScreen(mate.x + 0.5, mate.z + 0.5, mate.y + 0.8);
        const midX = (sPt.x + mPt.x) / 2;
        const midY = Math.min(sPt.y, mPt.y) - 16;

        ctx.strokeStyle = col.light;
        ctx.globalAlpha = 0.28;
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 4]);
        ctx.lineDashOffset = -animTime * 20;
        ctx.beginPath();
        ctx.moveTo(sPt.x, sPt.y);
        ctx.quadraticCurveTo(midX, midY, mPt.x, mPt.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  private drawMicroPill(x: number, y: number, text: string, bg: string): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = '700 9px "JetBrains Mono", monospace';
    const tw = ctx.measureText(text).width;
    const bw = tw + 12;
    const bh = 16;
    const placed = this.reserveLabelCenter(x, y, bw, bh);
    this.roundRect(placed.cx - bw / 2, placed.cy - bh / 2, bw, bh, 8);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = '#FFFDF8';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, placed.cx, placed.cy + 0.5);
    ctx.restore();
  }

  private drawForkPaneHeader(
    vp: ViewportRect,
    title: string,
    frame: ReplayFrame,
    isFork: boolean,
    label: string
  ): void {
    const ctx = this.ctx;
    ctx.save();
    const y = vp.y + 58;
    const h = 28;
    ctx.font = '700 11px "JetBrains Mono", monospace';
    const scoreTxt = `E ${frame.score[0]} – ${frame.score[1]} T`;
    const fullTxt = `${title}  ·  ${scoreTxt}`;
    const w = Math.min(vp.w - 130, ctx.measureText(fullTxt).width + 28);
    const x = isFork ? vp.x + vp.w - w - 14 : vp.x + 14;

    this.roundRect(x, y, w, h, 8);
    ctx.fillStyle = 'rgba(255, 253, 248, 0.94)';
    ctx.fill();
    ctx.strokeStyle = isFork ? '#7C3AED' : 'rgba(60, 52, 42, 0.25)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.fillStyle = isFork ? '#7C3AED' : '#334155';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(fullTxt, x + 12, y + h / 2 + 0.5);

    // Subtle subtitle below aligned with pill
    ctx.font = '500 10px "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = 'rgba(51, 65, 85, 0.78)';
    ctx.textAlign = isFork ? 'right' : 'left';
    ctx.fillText(label, isFork ? x + w - 2 : x + 4, y + h + 13, vp.w - 32);
    ctx.restore();
  }

  private roundRect(x: number, y: number, w: number, h: number, r: number): void {
    const ctx = this.ctx;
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
