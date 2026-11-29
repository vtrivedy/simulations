import { Camera, TILE_SIZE } from './camera';
import { AGENT_IDS, getAmbientLighting, PALETTE, RANGER_IDENTITIES } from './palette';
import type {
  AgentId,
  AgentTickState,
  BeaconDef,
  Coord,
  CrossingDef,
  LoadedTrace,
  SelectedEntity,
  TickFrame,
} from './types';

export interface RenderOptions {
  frameIndex: number;
  /** Fractional interpolation [0, 1) toward next frame during live playback */
  subTickAlpha: number;
  /** Elapsed wall-clock seconds for smooth continuous animations (water, ripples, beads) */
  timeSec: number;
  /** True = Full Valley Peek (V key); False = Default Expedition Fog */
  fullValleyPeek: boolean;
  /** Currently selected entity (for selection halo + hover/select coverage ring) */
  selected: SelectedEntity | null;
  /** Currently hovered entity */
  hovered: SelectedEntity | null;
  /** Optional: show only this specific Ranger's personal knownMap */
  personalFogAgent: AgentId | null;
}

export class WatershedRenderer {
  private trace: LoadedTrace | null = null;
  private terrainCanvas: HTMLCanvasElement;
  private terrainCtx: CanvasRenderingContext2D;

  // Low-res painterly fog offscreen canvas (3px per tile = 144x144 for soft organic mist edges)
  private fogCanvas: HTMLCanvasElement;
  private fogCtx: CanvasRenderingContext2D;
  private fogScale = 4;

  // Cache fog buffer per (frameIndex, fullValleyPeek, personalFogAgent) to keep 60 FPS effortless
  private lastFogKey = '';
  private mergeFlashTick = -1;
  private mergeFlashStartSec = -10;

  // Lookup maps for O(1) rendering
  private crossingById = new Map<string, CrossingDef>();
  private beaconById = new Map<string, BeaconDef>();

  constructor() {
    this.terrainCanvas = document.createElement('canvas');
    this.terrainCtx = this.terrainCanvas.getContext('2d')!;
    this.fogCanvas = document.createElement('canvas');
    this.fogCtx = this.fogCanvas.getContext('2d')!;
  }

  setTrace(trace: LoadedTrace): void {
    this.trace = trace;
    this.lastFogKey = '';
    this.mergeFlashTick = -1;
    this.crossingById.clear();
    this.beaconById.clear();
    for (const c of trace.header.crossings) this.crossingById.set(c.id, c);
    for (const b of trace.header.beacons) this.beaconById.set(b.id, b);
    this.bakeStaticTerrain(trace);
  }

  private bakeStaticTerrain(trace: LoadedTrace): void {
    const { width: W, height: H, terrain, crossings, overlooks, seed } = trace.header;
    const dpr = 2; // Crisp 2x static cache
    this.terrainCanvas.width = W * TILE_SIZE * dpr;
    this.terrainCanvas.height = H * TILE_SIZE * dpr;
    const ctx = this.terrainCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Base terrain tile fills
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const t = terrain[y][x];
        const px = x * TILE_SIZE;
        const py = y * TILE_SIZE;
        ctx.fillStyle =
          t === 'water'
            ? PALETTE.water
            : t === 'floodplain'
              ? PALETTE.floodplain
              : t === 'meadow'
                ? PALETTE.meadow
                : t === 'woods'
                  ? PALETTE.woodsFloor
                  : t === 'ridge'
                    ? PALETTE.ridge
                    : PALETTE.cliff;
        ctx.fillRect(px, py, TILE_SIZE + 0.4, TILE_SIZE + 0.4);
      }
    }

    // 2. Soft riverbank shoals where water meets land
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (terrain[y][x] !== 'water') continue;
        const px = x * TILE_SIZE;
        const py = y * TILE_SIZE;
        const nLand = y > 0 && terrain[y - 1][x] !== 'water';
        const sLand = y < H - 1 && terrain[y + 1][x] !== 'water';
        const wLand = x > 0 && terrain[y][x - 1] !== 'water';
        const eLand = x < W - 1 && terrain[y][x + 1] !== 'water';

        ctx.fillStyle = PALETTE.waterShoal;
        if (nLand) ctx.fillRect(px, py, TILE_SIZE, 3.5);
        if (sLand) ctx.fillRect(px, py + TILE_SIZE - 3.5, TILE_SIZE, 3.5);
        if (wLand) ctx.fillRect(px, py, 3.5, TILE_SIZE);
        if (eLand) ctx.fillRect(px + TILE_SIZE - 3.5, py, 3.5, TILE_SIZE);

        // Deep channel center hint
        if (!nLand && !sLand && !wLand && !eLand) {
          ctx.fillStyle = PALETTE.waterDeep;
          ctx.globalAlpha = 0.28;
          ctx.fillRect(px + 4, py + 4, TILE_SIZE - 8, TILE_SIZE - 8);
          ctx.globalAlpha = 1;
        }
      }
    }

    // 3. Organic micro-textures (reeds on floodplain, delicate stipple on meadow)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const t = terrain[y][x];
        const px = x * TILE_SIZE;
        const py = y * TILE_SIZE;
        const h = hash2d(x, y, seed);
        if (t === 'meadow' && h > 0.62) {
          ctx.fillStyle = PALETTE.meadowStipple;
          const ox = 5 + ((h * 71) % 15);
          const oy = 5 + ((h * 37) % 15);
          ctx.beginPath();
          ctx.arc(px + ox, py + oy, 1.4, 0, Math.PI * 2);
          ctx.fill();
        } else if (t === 'floodplain') {
          ctx.strokeStyle = PALETTE.floodplainReed;
          ctx.lineWidth = 1.1;
          ctx.globalAlpha = 0.55;
          const ox = 5 + ((h * 53) % 10);
          const oy = 7 + ((h * 29) % 10);
          ctx.beginPath();
          ctx.moveTo(px + ox, py + oy);
          ctx.lineTo(px + ox + 6, py + oy);
          ctx.moveTo(px + ox + 2, py + oy + 4);
          ctx.lineTo(px + ox + 9, py + oy + 4);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
    }

    // 4. Stepped Dorfromantik Topographic Terrace Shadows (Elev 3 Ridge & Elev 4 Cliff)
    const elev = (x: number, y: number): number => {
      if (x < 0 || y < 0 || x >= W || y >= H) return 2;
      const t = terrain[y][x];
      if (t === 'water') return 0;
      if (t === 'floodplain') return 1;
      if (t === 'meadow' || t === 'woods') return 2;
      if (t === 'ridge') return 3;
      return 4;
    };

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const e = elev(x, y);
        const px = x * TILE_SIZE;
        const py = y * TILE_SIZE;

        if (e >= 3) {
          const shadowCol = e === 4 ? PALETTE.cliffShadow : PALETTE.ridgeShadow;
          const lightCol = e === 4 ? PALETTE.cliffLight : PALETTE.ridgeLight;
          const stepH = e === 4 ? 5.5 : 4.2;

          // Sunlit north/west top edge
          if (elev(x, y - 1) < e) {
            ctx.fillStyle = lightCol;
            ctx.fillRect(px, py, TILE_SIZE, 2.6);
          }
          if (elev(x - 1, y) < e) {
            ctx.fillStyle = lightCol;
            ctx.fillRect(px, py, 2.2, TILE_SIZE);
          }
          // Stepped south/east terrace shadow
          if (elev(x, y + 1) < e) {
            ctx.fillStyle = shadowCol;
            ctx.fillRect(px, py + TILE_SIZE - stepH, TILE_SIZE, stepH);
            // Soft cast shadow onto lower neighbor
            ctx.fillStyle = 'rgba(35, 38, 36, 0.12)';
            ctx.fillRect(px, py + TILE_SIZE, TILE_SIZE, 3);
          }
          if (elev(x + 1, y) < e) {
            ctx.fillStyle = shadowCol;
            ctx.fillRect(px + TILE_SIZE - 3.2, py, 3.2, TILE_SIZE);
          }

          // Subtle faceted peak ridge on cliff tiles
          if (e === 4) {
            const h = hash2d(x, y, seed + 19);
            ctx.fillStyle = PALETTE.cliffLight;
            ctx.globalAlpha = 0.35;
            ctx.beginPath();
            ctx.moveTo(px + 4, py + TILE_SIZE - 6);
            ctx.lineTo(px + 11 + h * 5, py + 5 + h * 3);
            ctx.lineTo(px + TILE_SIZE - 4, py + TILE_SIZE - 6);
            ctx.closePath();
            ctx.fill();
            ctx.globalAlpha = 1;
          }
        }
      }
    }

    // 5. Natural Stone River Crossing Abutments (X1..X8) — zero text!
    for (const cr of crossings) {
      // Subtle gravel shoal stepping hint across water
      ctx.fillStyle = 'rgba(214, 200, 174, 0.24)';
      for (const wt of cr.waterTiles) {
        const cx = (wt.x + 0.5) * TILE_SIZE;
        const cy = (wt.y + 0.5) * TILE_SIZE;
        ctx.beginPath();
        ctx.ellipse(cx, cy, TILE_SIZE * 0.34, TILE_SIZE * 0.24, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      // Carved stone bank abutments
      for (const ab of cr.abutments) {
        const cx = (ab.x + 0.5) * TILE_SIZE;
        const cy = (ab.y + 0.5) * TILE_SIZE;
        ctx.fillStyle = '#B5A894';
        ctx.strokeStyle = '#736858';
        ctx.lineWidth = 1.2;
        const r = cr.width === 2 ? 7.2 : 5.4;
        ctx.beginPath();
        ctx.roundRect(cx - r, cy - r, r * 2, r * 2, 2.5);
        ctx.fill();
        ctx.stroke();

        // Twin subtle socket dots for 2-agent Main Crossing abutments
        if (cr.width === 2) {
          ctx.fillStyle = '#EDE4D3';
          ctx.beginPath();
          ctx.arc(cx - 2.6, cy, 1.5, 0, Math.PI * 2);
          ctx.arc(cx + 2.6, cy, 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 6. Sandstone Ridge Overlook Cairns (V1..V10) — zero text!
    for (const ov of overlooks) {
      const cx = (ov.x + 0.5) * TILE_SIZE;
      const cy = (ov.y + 0.5) * TILE_SIZE;
      ctx.strokeStyle = PALETTE.overlookRing;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 7.2, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = PALETTE.overlookStone;
      ctx.beginPath();
      ctx.arc(cx, cy, 3.6, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#EDE3D2';
      ctx.beginPath();
      ctx.arc(cx - 0.8, cy - 0.8, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  render(
    ctx: CanvasRenderingContext2D,
    viewW: number,
    viewH: number,
    camera: Camera,
    opts: RenderOptions,
  ): void {
    const trace = this.trace;
    if (!trace) return;

    const frame = trace.frames[opts.frameIndex];
    const nextFrame = trace.frames[Math.min(trace.frames.length - 1, opts.frameIndex + 1)];
    const { width: W, height: H } = trace.header;
    const worldW = W * TILE_SIZE;
    const worldH = H * TILE_SIZE;

    // 0. Clear viewport with calm warm parchment backdrop
    ctx.save();
    ctx.fillStyle = PALETTE.canvasOuterBg;
    ctx.fillRect(0, 0, viewW, viewH);

    // Apply camera transform
    ctx.translate(viewW * 0.5, viewH * 0.5);
    ctx.scale(camera.zoom, camera.zoom);
    ctx.translate(-camera.x, -camera.y);

    // Soft architectural board drop-shadow around the 48x48 valley
    ctx.save();
    ctx.shadowColor = 'rgba(44, 42, 38, 0.16)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = PALETTE.mistUncharted;
    ctx.beginPath();
    ctx.roundRect(0, 0, worldW, worldH, 10);
    ctx.fill();
    ctx.restore();

    // Clip valley interior cleanly
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(0, 0, worldW, worldH, 10);
    ctx.clip();

    // 1. Static Baked Terrain
    ctx.drawImage(this.terrainCanvas, 0, 0, worldW, worldH);

    // 2. Dynamic Water Flow, Surge Shoreline Ripples, and Post-Surge Submersion
    this.drawDynamicWaterAndSurges(ctx, trace, frame, opts.timeSec);

    // 3. Organic Mini Motorways Trail Splines + Dynamic Standing Pine Woods
    const trails = trace.trailsAtFrame[opts.frameIndex];
    this.drawTrails(ctx, trace, frame, trails);
    this.drawStandingWoods(ctx, trace, trails);

    // 4. Structures: Base Camp, Bridges, Depots, Caches, Relays, Beacons
    this.drawBaseCamp(ctx, trace.header.base, opts.timeSec, opts.selected?.kind === 'base');
    this.drawBridges(ctx, frame, opts.selected);
    this.drawCaches(ctx, trace, frame, opts.selected);
    this.drawDepots(ctx, frame, opts.selected);
    this.drawRelays(ctx, frame, opts.timeSec, opts.selected, opts.hovered);
    this.drawBeacons(ctx, trace, frame, opts.timeSec, opts.selected);

    // 5. Synchronized Action Pads & 4-Segment Radial Progress Rings
    this.drawSyncHolds(ctx, frame, opts.timeSec);

    // 6. Radio Mesh Arcs, Jammed Static Cuts, Single Hover Range Ring & Walkie Pulses
    this.drawHoverCoverageRing(ctx, trace, frame, opts.selected, opts.hovered);
    this.drawRadioMesh(ctx, frame, opts.timeSec);
    this.drawRadioPulses(ctx, frame, nextFrame, opts.subTickAlpha, opts.timeSec);

    // 7. Telegraphed Hazards (Into the Breach Storm Corridor + Amber/Coral Hazard Diamonds)
    this.drawHazards(ctx, trace, frame, opts.timeSec);

    // 8. Painterly 3-State Fog of War (+ Off-Grid Lantern Bubble & Tick-10 Merge Ripple)
    this.drawPainterlyFog(ctx, trace, frame, opts);

    // 9. Cartographic Topo Landmark Watermarks (fade cleanly out above zoom 1.35x)
    if (camera.zoom < 1.36) {
      this.drawLandmarkWatermarks(ctx, trace, opts.frameIndex, camera.zoom, opts.fullValleyPeek);
    }

    // 10. Five Peer Rangers (Always crisp above mist!)
    this.drawRangers(ctx, frame, nextFrame, opts.subTickAlpha, opts.timeSec, camera.zoom, opts.selected, opts.hovered);

    // 11. Subtle Firewatch Morning -> Noon -> Golden-Hour Dusk Glaze
    const amb = getAmbientLighting(frame.round);
    if (amb.tintAlpha > 0.001) {
      ctx.fillStyle = amb.tintColor;
      ctx.globalAlpha = amb.tintAlpha;
      ctx.fillRect(0, 0, worldW, worldH);
      ctx.globalAlpha = 1;
    }

    ctx.restore(); // end valley clip

    // Subtle crisp frame hairline around the diorama valley
    ctx.strokeStyle = 'rgba(74, 70, 62, 0.22)';
    ctx.lineWidth = 1.5 / camera.zoom;
    ctx.beginPath();
    ctx.roundRect(0, 0, worldW, worldH, 10);
    ctx.stroke();

    ctx.restore(); // end camera transform

    // Soft screen-space dusk vignette (strictly subtle <=7.5%)
    const ambScreen = getAmbientLighting(frame.round);
    if (ambScreen.vignetteAlpha > 0.005) {
      const grad = ctx.createRadialGradient(
        viewW * 0.5,
        viewH * 0.5,
        Math.min(viewW, viewH) * 0.35,
        viewW * 0.5,
        viewH * 0.5,
        Math.max(viewW, viewH) * 0.72,
      );
      grad.addColorStop(0, 'rgba(45, 43, 78, 0)');
      grad.addColorStop(1, `rgba(45, 43, 78, ${ambScreen.vignetteAlpha.toFixed(3)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, viewW, viewH);
    }
  }

  private drawDynamicWaterAndSurges(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    frame: TickFrame,
    timeSec: number,
  ): void {
    const { width: W, height: H, terrain, basinWave, seed } = trace.header;
    const wave1Submerged = trace.surgeWave1Tick !== null && frame.tick >= trace.surgeWave1Tick;
    const wave2Submerged = trace.surgeWave2Tick !== null && frame.tick >= trace.surgeWave2Tick;

    // Identify currently telegraphed surge wave (2 rounds ahead)
    let telegraphedWave = 0;
    let surgeUrgency = 0;
    for (const tg of frame.telegraphs ?? []) {
      if (tg.kind === 'surge' && tg.roundsLeft > 0) {
        telegraphedWave = tg.waveOrIndex;
        surgeUrgency = tg.roundsLeft === 1 ? 1 : 0.65;
      }
    }

    const pulse = 0.5 + 0.5 * Math.sin(timeSec * 3.1);

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const t = terrain[y][x];
        const px = x * TILE_SIZE;
        const py = y * TILE_SIZE;

        if (t === 'water') {
          // Delicate animated sunlit flow streaks
          const h = hash2d(x, y, seed + 7);
          if (h > 0.55) {
            const offset = ((timeSec * 8 + h * 26) % TILE_SIZE);
            ctx.strokeStyle = PALETTE.waterFlow;
            ctx.lineWidth = 1.1;
            ctx.globalAlpha = 0.38;
            ctx.beginPath();
            ctx.moveTo(px + 6 + (h * 11), py + offset * 0.75 + 2);
            ctx.lineTo(px + 6 + (h * 11), py + Math.min(TILE_SIZE - 2, offset * 0.75 + 8));
            ctx.stroke();
            ctx.globalAlpha = 1;
          }
        } else if (t === 'floodplain') {
          const bw = basinWave[y]?.[x] ?? 0;
          const isSub = (bw === 1 && wave1Submerged) || (bw === 2 && wave2Submerged);
          if (isSub) {
            ctx.fillStyle = PALETTE.floodplainSubmerged;
            ctx.fillRect(px, py, TILE_SIZE + 0.4, TILE_SIZE + 0.4);
            // Gentle translucent water ripple
            const h = hash2d(x, y, seed + 31);
            if (h > 0.5) {
              const shift = Math.sin(timeSec * 1.8 + h * 6) * 2.5;
              ctx.strokeStyle = PALETTE.waterFlow;
              ctx.lineWidth = 1;
              ctx.globalAlpha = 0.42;
              ctx.beginPath();
              ctx.moveTo(px + 5 + shift, py + 12);
              ctx.lineTo(px + 16 + shift, py + 12);
              ctx.stroke();
              ctx.globalAlpha = 1;
            }
          } else if (bw > 0 && bw === telegraphedWave) {
            // 2-round pre-surge creeping cerulean shoreline shimmer (NO text!)
            ctx.fillStyle = PALETTE.floodplainSubmerged;
            ctx.globalAlpha = (0.16 + 0.22 * pulse) * surgeUrgency;
            ctx.fillRect(px, py, TILE_SIZE + 0.4, TILE_SIZE + 0.4);

            // Creeping wave highlight stripe
            const waveY = py + ((timeSec * 10 + x * 4) % TILE_SIZE);
            ctx.strokeStyle = '#8CC3D9';
            ctx.lineWidth = 1.3;
            ctx.globalAlpha = (0.28 + 0.25 * pulse) * surgeUrgency;
            ctx.beginPath();
            ctx.moveTo(px + 3, waveY);
            ctx.lineTo(px + TILE_SIZE - 3, waveY);
            ctx.stroke();
            ctx.globalAlpha = 1;
          }
        }
      }
    }
  }

  private drawTrails(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    frame: TickFrame,
    trails: Uint8Array,
  ): void {
    const { width: W, height: H, base } = trace.header;

    // Build quick lookup of structure/anchor tiles that trails snap cleanly into
    const connectors = new Uint8Array(W * H);
    connectors[base.y * W + base.x] = 1;
    for (const d of frame.depots) {
      if (d.built) connectors[d.y * W + d.x] = 1;
    }
    for (const b of trace.header.beacons) {
      connectors[b.y * W + b.x] = 1;
    }
    for (const br of frame.bridges) {
      if (!br.built || br.washedOut) continue;
      const cr = this.crossingById.get(br.crossingId);
      if (cr) {
        for (const wt of cr.waterTiles) connectors[wt.y * W + wt.x] = 1;
        for (const ab of cr.abutments) connectors[ab.y * W + ab.x] = 1;
      }
    }

    const isRoad = (x: number, y: number): boolean => {
      if (x < 0 || y < 0 || x >= W || y >= H) return false;
      return trails[y * W + x] === 1;
    };
    const isSnap = (x: number, y: number): boolean => {
      if (x < 0 || y < 0 || x >= W || y >= H) return false;
      const idx = y * W + x;
      return trails[idx] === 1 || connectors[idx] === 1;
    };

    const drawRibbonPass = (strokeStyle: string, lineWidth: number, dashed = false) => {
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash(dashed ? [4, 5] : []);

      ctx.beginPath();
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (!isRoad(x, y)) continue;
          const cx = (x + 0.5) * TILE_SIZE;
          const cy = (y + 0.5) * TILE_SIZE;

          const n = isSnap(x, y - 1);
          const s = isSnap(x, y + 1);
          const w = isSnap(x - 1, y);
          const e = isSnap(x + 1, y);
          const deg = (n ? 1 : 0) + (s ? 1 : 0) + (w ? 1 : 0) + (e ? 1 : 0);

          if (deg === 0) {
            ctx.moveTo(cx - 0.5, cy);
            ctx.lineTo(cx + 0.5, cy);
          } else if (deg === 2 && ((n && e) || (e && s) || (s && w) || (w && n))) {
            // Smooth Mini Motorways curved corner!
            const p1x = w ? cx - TILE_SIZE * 0.5 : e ? cx + TILE_SIZE * 0.5 : cx;
            const p1y = n ? cy - TILE_SIZE * 0.5 : s ? cy + TILE_SIZE * 0.5 : cy;
            // Pick the two orthogonal edge midpoints
            const mids: [number, number][] = [];
            if (n) mids.push([cx, cy - TILE_SIZE * 0.5]);
            if (e) mids.push([cx + TILE_SIZE * 0.5, cy]);
            if (s) mids.push([cx, cy + TILE_SIZE * 0.5]);
            if (w) mids.push([cx - TILE_SIZE * 0.5, cy]);
            void p1x;
            void p1y;
            ctx.moveTo(mids[0][0], mids[0][1]);
            ctx.quadraticCurveTo(cx, cy, mids[1][0], mids[1][1]);
          } else {
            if (n) {
              ctx.moveTo(cx, cy);
              ctx.lineTo(cx, cy - TILE_SIZE * 0.5);
            }
            if (s) {
              ctx.moveTo(cx, cy);
              ctx.lineTo(cx, cy + TILE_SIZE * 0.5);
            }
            if (w) {
              ctx.moveTo(cx, cy);
              ctx.lineTo(cx - TILE_SIZE * 0.5, cy);
            }
            if (e) {
              ctx.moveTo(cx, cy);
              ctx.lineTo(cx + TILE_SIZE * 0.5, cy);
            }
          }
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };

    // Subtle soft border -> crisp packed ochre ribbon -> delicate stitched footpath line
    drawRibbonPass(PALETTE.trailEdge, TILE_SIZE * 0.44, false);
    drawRibbonPass(PALETTE.trail, TILE_SIZE * 0.34, false);
    drawRibbonPass(PALETTE.trailStitch, 1.25, true);
  }

  private drawStandingWoods(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    trails: Uint8Array,
  ): void {
    const { width: W, height: H, terrain, seed } = trace.header;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (terrain[y][x] !== 'woods') continue;
        // Trees part cleanly when a Trail is carved through Woods!
        if (trails[y * W + x] === 1) continue;

        const px = x * TILE_SIZE;
        const py = y * TILE_SIZE;
        const h1 = hash2d(x, y, seed + 101);
        const h2 = hash2d(x, y, seed + 211);

        // 2-3 clustered painterly Dorfromantik pines
        const trees: [number, number, number][] = [
          [px + 7 + h1 * 4, py + 9 + h2 * 4, 5.2],
          [px + 16 + h2 * 4, py + 12 + h1 * 4, 5.6],
          [px + 11 + h2 * 5, py + 18 + h1 * 2, 4.7],
        ];

        for (const [tx, ty, r] of trees) {
          // Soft cast shadow
          ctx.fillStyle = PALETTE.woodsShadow;
          ctx.globalAlpha = 0.42;
          ctx.beginPath();
          ctx.arc(tx + 1.8, ty + 2.2, r * 0.92, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;

          // Deep pine body
          ctx.fillStyle = PALETTE.woodsCanopy;
          ctx.beginPath();
          ctx.arc(tx, ty, r, 0, Math.PI * 2);
          ctx.fill();

          // Sunlit crown highlight
          ctx.fillStyle = PALETTE.woodsCanopyLight;
          ctx.beginPath();
          ctx.arc(tx - r * 0.25, ty - r * 0.25, r * 0.48, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  private drawBaseCamp(
    ctx: CanvasRenderingContext2D,
    base: Coord,
    timeSec: number,
    isSelected: boolean,
  ): void {
    const cx = (base.x + 0.5) * TILE_SIZE;
    const cy = (base.y + 0.5) * TILE_SIZE;

    // Warm sunlit courtyard pad
    ctx.fillStyle = PALETTE.baseCourtyard;
    ctx.strokeStyle = '#C9BA9E';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, TILE_SIZE * 0.92, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (isSelected) {
      ctx.strokeStyle = PALETTE.meshOnline;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(cx, cy, TILE_SIZE * 1.08, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Timber lodge body + pitched cedar roof
    ctx.save();
    ctx.shadowColor = 'rgba(35, 38, 36, 0.24)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;

    ctx.fillStyle = PALETTE.baseRoof;
    ctx.beginPath();
    ctx.roundRect(cx - 12, cy - 8, 24, 16, 3);
    ctx.fill();

    // Sunlit roof ridge half
    ctx.fillStyle = PALETTE.baseRoofLight;
    ctx.beginPath();
    ctx.roundRect(cx - 12, cy - 8, 24, 8, [3, 3, 0, 0]);
    ctx.fill();
    ctx.restore();

    // Central Base Radio Spire + gentle teal pulse
    const pulse = 0.55 + 0.45 * Math.sin(timeSec * 2.6);
    ctx.fillStyle = PALETTE.relayMast;
    ctx.beginPath();
    ctx.arc(cx, cy, 4.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = PALETTE.relayOnline;
    ctx.beginPath();
    ctx.arc(cx, cy, 2.3, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = PALETTE.relayGlow;
    ctx.globalAlpha = 0.45 * pulse;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, 6.5 + pulse * 4.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  private drawBridges(
    ctx: CanvasRenderingContext2D,
    frame: TickFrame,
    selected: SelectedEntity | null,
  ): void {
    for (const br of frame.bridges) {
      const cr = this.crossingById.get(br.crossingId);
      if (!cr) continue;

      const isSel = selected?.kind === 'crossing' && selected.id === cr.id;
      const p0 = cr.abutments[0];
      const p1 = cr.abutments[1];
      const x0 = (p0.x + 0.5) * TILE_SIZE;
      const y0 = (p0.y + 0.5) * TILE_SIZE;
      const x1 = (p1.x + 0.5) * TILE_SIZE;
      const y1 = (p1.y + 0.5) * TILE_SIZE;
      const angle = Math.atan2(y1 - y0, x1 - x0);
      const len = Math.hypot(x1 - x0, y1 - y0);
      const midX = (x0 + x1) * 0.5;
      const midY = (y0 + y1) * 0.5;

      if (isSel) {
        ctx.save();
        ctx.translate(midX, midY);
        ctx.rotate(angle);
        ctx.strokeStyle = PALETTE.beaconOnline;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.roundRect(-len * 0.52, -10, len * 1.04, 20, 5);
        ctx.stroke();
        ctx.restore();
      }

      if (br.washedOut) {
        // Splintered bank stubs + whitewater foam
        ctx.save();
        ctx.translate(midX, midY);
        ctx.rotate(angle);
        ctx.fillStyle = PALETTE.bridgeWashed;
        ctx.fillRect(-len * 0.46, -5.5, 8, 11);
        ctx.fillRect(len * 0.46 - 8, -5.5, 8, 11);
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(-len * 0.18, -2, 3.2, 0, Math.PI);
        ctx.arc(len * 0.16, 2, 3.6, Math.PI, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      if (!br.built && br.progress <= 0) continue;

      const frac = br.built ? 1 : Math.min(0.92, br.progress / br.maxProgress);
      const deckW = 12;

      ctx.save();
      ctx.translate(midX, midY);
      ctx.rotate(angle);

      // Shadow on water
      ctx.fillStyle = 'rgba(24, 41, 49, 0.25)';
      ctx.fillRect(-len * 0.46, -deckW * 0.5 + 2.5, len * 0.92 * frac, deckW);

      // Cedar stringers & planks progressively extending across the river
      const spanLen = len * 0.92;
      const drawnLen = spanLen * frac;
      const startX = -spanLen * 0.5;

      // Underlying stringer beams
      ctx.fillStyle = PALETTE.bridgeRail;
      ctx.fillRect(startX, -deckW * 0.5, spanLen * Math.min(1, frac + 0.12), 2.2);
      ctx.fillRect(startX, deckW * 0.5 - 2.2, spanLen * Math.min(1, frac + 0.12), 2.2);

      // Cedar planks
      ctx.fillStyle = PALETTE.bridgePlank;
      ctx.fillRect(startX, -deckW * 0.5 + 1.5, drawnLen, deckW - 3);

      // Individual plank seams
      ctx.strokeStyle = PALETTE.bridgeRail;
      ctx.lineWidth = 1;
      for (let px = startX + 4; px < startX + drawnLen - 2; px += 4.5) {
        ctx.beginPath();
        ctx.moveTo(px, -deckW * 0.5 + 1.5);
        ctx.lineTo(px, deckW * 0.5 - 1.5);
        ctx.stroke();
      }

      // BRACED = TRUE: Dark Steel / Stone Triangular Truss Upgrade (Zero Text!)
      if (br.built && br.braced) {
        ctx.strokeStyle = PALETTE.bridgeTruss;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(startX, -deckW * 0.5 - 1.5);
        ctx.lineTo(startX + spanLen, -deckW * 0.5 - 1.5);
        ctx.moveTo(startX, deckW * 0.5 + 1.5);
        ctx.lineTo(startX + spanLen, deckW * 0.5 + 1.5);
        ctx.stroke();

        // Diagonal truss ribs & corner pilings
        ctx.lineWidth = 1.4;
        const segments = Math.max(3, Math.round(spanLen / 10));
        const segW = spanLen / segments;
        for (let i = 0; i <= segments; i++) {
          const sx = startX + i * segW;
          ctx.fillStyle = PALETTE.bridgeTruss;
          ctx.fillRect(sx - 2, -deckW * 0.5 - 3, 4, 3.2);
          ctx.fillRect(sx - 2, deckW * 0.5 - 0.2, 4, 3.2);
          ctx.fillStyle = PALETTE.bridgeRivet;
          ctx.fillRect(sx - 0.8, -deckW * 0.5 - 2, 1.6, 1.4);
          ctx.fillRect(sx - 0.8, deckW * 0.5 + 0.8, 1.6, 1.4);
        }
      }

      ctx.restore();
    }
  }

  private drawCaches(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    frame: TickFrame,
    selected: SelectedEntity | null,
  ): void {
    for (const cDef of trace.header.caches) {
      const st = frame.caches.find((c) => c.id === cDef.id);
      const stock = st ? st.stock : 0;
      const cx = (cDef.x + 0.5) * TILE_SIZE;
      const cy = (cDef.y + 0.5) * TILE_SIZE;
      const isSel = selected?.kind === 'cache' && selected.id === cDef.id;

      ctx.save();
      if (stock === 0) ctx.globalAlpha = 0.42;

      // 2x2 weathered expedition skid
      ctx.fillStyle = PALETTE.cacheSkid;
      ctx.strokeStyle = '#4A3B2D';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(cx - 9.5, cy - 8.5, 19, 17, 2.5);
      ctx.fill();
      ctx.stroke();

      // Exact physical crates (4 -> 3 -> 2 -> 1 -> empty)
      const slots: [number, number][] = [
        [-4.2, -3.8],
        [4.2, -3.8],
        [-4.2, 3.8],
        [4.2, 3.8],
      ];
      for (let i = 0; i < Math.min(4, stock); i++) {
        const [ox, oy] = slots[i];
        ctx.fillStyle = PALETTE.cacheCrate;
        ctx.strokeStyle = PALETTE.cacheTrim;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(cx + ox - 3.3, cy + oy - 2.9, 6.6, 5.8, 1);
        ctx.fill();
        ctx.stroke();
      }

      if (isSel) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = PALETTE.beaconOnline;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(cx, cy, 13.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawDepots(
    ctx: CanvasRenderingContext2D,
    frame: TickFrame,
    selected: SelectedEntity | null,
  ): void {
    for (const d of frame.depots) {
      const cx = (d.x + 0.5) * TILE_SIZE;
      const cy = (d.y + 0.5) * TILE_SIZE;
      const isSel = selected?.kind === 'depot' && selected.id === d.id;

      ctx.save();
      if (!d.built) ctx.globalAlpha = 0.72;

      // Wooden 2x3 pallet deck
      ctx.shadowColor = 'rgba(35, 38, 36, 0.2)';
      ctx.shadowBlur = 4;
      ctx.shadowOffsetY = 1.5;
      ctx.fillStyle = PALETTE.depotDeck;
      ctx.strokeStyle = PALETTE.depotRim;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.roundRect(cx - 11.5, cy - 8.5, 23, 17, 2.8);
      ctx.fill();
      ctx.stroke();
      ctx.shadowColor = 'transparent';

      // 6 physical crate slots (2 rows x 3 cols) — zero numbers!
      const cols = [-6.4, 0, 6.4];
      const rows = [-3.6, 3.6];
      let drawn = 0;
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < 3; c++) {
          const sx = cx + cols[c];
          const sy = cy + rows[r];
          if (drawn < d.stock && d.built) {
            ctx.fillStyle = PALETTE.crateBody;
            ctx.strokeStyle = PALETTE.crateStrap;
            ctx.lineWidth = 0.9;
            ctx.beginPath();
            ctx.roundRect(sx - 2.6, sy - 2.5, 5.2, 5.0, 1);
            ctx.fill();
            ctx.stroke();
            // Cross strap
            ctx.beginPath();
            ctx.moveTo(sx - 2.5, sy);
            ctx.lineTo(sx + 2.5, sy);
            ctx.stroke();
          } else {
            // Empty subtle recessed slot outline
            ctx.strokeStyle = 'rgba(245, 233, 211, 0.25)';
            ctx.lineWidth = 0.8;
            ctx.strokeRect(sx - 2.2, sy - 2.1, 4.4, 4.2);
          }
          drawn++;
        }
      }

      if (!d.built && d.progress > 0) {
        this.drawRadialProgress(ctx, cx, cy, 14, d.progress, 2, PALETTE.crateBody);
      }
      if (isSel) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = PALETTE.beaconOnline;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(cx, cy, 15.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawRelays(
    ctx: CanvasRenderingContext2D,
    frame: TickFrame,
    timeSec: number,
    selected: SelectedEntity | null,
    hovered: SelectedEntity | null,
  ): void {
    const pulse = 0.5 + 0.5 * Math.sin(timeSec * 3.4);

    for (const r of frame.relays) {
      const cx = (r.x + 0.5) * TILE_SIZE;
      const cy = (r.y + 0.5) * TILE_SIZE;
      const isSel = selected?.kind === 'relay' && selected.id === r.id;
      const isHov = hovered?.kind === 'relay' && hovered.id === r.id;

      ctx.save();
      if (!r.built) ctx.globalAlpha = 0.7;

      const mastH = r.onRidge ? 16 : 11;
      const baseW = r.onRidge ? 7.5 : 5.5;

      // Ground pad shadow
      ctx.fillStyle = 'rgba(35, 38, 36, 0.22)';
      ctx.beginPath();
      ctx.ellipse(cx, cy + 3.5, baseW + 1.5, 3.6, 0, 0, Math.PI * 2);
      ctx.fill();

      // Tripod / Guy-wired Alpine Tower silhouette
      ctx.strokeStyle = PALETTE.relayMast;
      ctx.lineWidth = r.onRidge ? 2.0 : 1.7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - baseW, cy + 3);
      ctx.lineTo(cx, cy - mastH);
      ctx.lineTo(cx + baseW, cy + 3);
      // Crossbar
      ctx.moveTo(cx - baseW * 0.55, cy - mastH * 0.3);
      ctx.lineTo(cx + baseW * 0.55, cy - mastH * 0.3);
      if (r.onRidge) {
        // Tall ridge guy-wire & second crossbar
        ctx.moveTo(cx - baseW * 0.35, cy - mastH * 0.65);
        ctx.lineTo(cx + baseW * 0.35, cy - mastH * 0.65);
      }
      ctx.stroke();

      // Parabolic dish on Ridge Relays (visually explains R=12 vs R=8!)
      if (r.onRidge) {
        ctx.strokeStyle = PALETTE.rimWhite;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.arc(cx, cy - mastH + 1, 5.2, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
      }

      // Mast tip status light
      if (r.built) {
        const tipY = cy - mastH;
        if (r.jammed) {
          // Flickering amber static spark!
          const flick = Math.sin(timeSec * 19 + r.x) > -0.2 ? 1 : 0.3;
          ctx.fillStyle = PALETTE.relayJammed;
          ctx.globalAlpha = flick;
          ctx.beginPath();
          ctx.arc(cx, tipY, 4.2, 0, Math.PI * 2);
          ctx.fill();

          // Tiny static jagged sparks
          ctx.strokeStyle = PALETTE.hazardCoral;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(cx - 7, tipY - 3);
          ctx.lineTo(cx - 4, tipY - 1);
          ctx.lineTo(cx - 6, tipY + 2);
          ctx.moveTo(cx + 7, tipY - 2);
          ctx.lineTo(cx + 4, tipY);
          ctx.lineTo(cx + 6, tipY + 3);
          ctx.stroke();
          ctx.globalAlpha = 1;
        } else {
          ctx.fillStyle = PALETTE.relayOnline;
          ctx.beginPath();
          ctx.arc(cx, tipY, 3.4, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = PALETTE.relayGlow;
          ctx.globalAlpha = 0.5 * (1 - pulse * 0.6);
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.arc(cx, tipY, 4.5 + pulse * 5.5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      } else if (r.progress > 0) {
        this.drawRadialProgress(ctx, cx, cy, 13, r.progress, 3, PALETTE.relayOnline);
      }

      if (isSel || isHov) {
        ctx.strokeStyle = isSel ? PALETTE.relayOnline : 'rgba(24, 169, 153, 0.55)';
        ctx.lineWidth = isSel ? 2.2 : 1.5;
        ctx.beginPath();
        ctx.arc(cx, cy - 2, 14.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawBeacons(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    frame: TickFrame,
    timeSec: number,
    selected: SelectedEntity | null,
  ): void {
    const breathe = 0.5 + 0.5 * Math.sin(timeSec * 2.4);

    for (const bDef of trace.header.beacons) {
      const st = frame.beacons.find((b) => b.id === bDef.id);
      const state = st?.state ?? 'dormant';
      const cx = (bDef.x + 0.5) * TILE_SIZE;
      const cy = (bDef.y + 0.5) * TILE_SIZE;
      const isSel = selected?.kind === 'beacon' && selected.id === bDef.id;
      const tier = bDef.tier;

      ctx.save();

      // Radiant warm halo when ONLINE
      if (state === 'online') {
        const haloR = (tier === 3 ? 34 : tier === 2 ? 25 : 19) + breathe * 4.5;
        const grad = ctx.createRadialGradient(cx, cy - 4, 2, cx, cy - 4, haloR);
        grad.addColorStop(0, 'rgba(255, 184, 48, 0.72)');
        grad.addColorStop(0.45, 'rgba(255, 224, 130, 0.34)');
        grad.addColorStop(1, 'rgba(255, 231, 153, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy - 4, haloR, 0, Math.PI * 2);
        ctx.fill();
      } else if (state === 'calibrated_offline') {
        // Hollow slow-pulsing amber halo ("ready, needs radio mesh!")
        ctx.strokeStyle = PALETTE.beaconOffline;
        ctx.lineWidth = 1.8;
        ctx.globalAlpha = 0.35 + 0.45 * breathe;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.arc(cx, cy - 2, 12 + breathe * 3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }

      // Twin anchor pad hint on dormant T2/T3 beacons (signals "needs 2 Rangers!")
      if (tier >= 2 && state === 'dormant') {
        ctx.strokeStyle = 'rgba(75, 85, 91, 0.38)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(cx - 10, cy + 4, 3.2, 0, Math.PI * 2);
        ctx.arc(cx + 10, cy + 4, 3.2, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Submerged water ripple
      if (state === 'submerged') {
        ctx.strokeStyle = PALETTE.waterFlow;
        ctx.lineWidth = 1.3;
        ctx.globalAlpha = 0.65;
        ctx.beginPath();
        ctx.ellipse(cx, cy + 3, 11, 5.5, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 0.72;
      }

      // Telescoping waterproof pylon lift when calibrated/online!
      const isRaised = state === 'online' || state === 'calibrated_offline';
      const liftY = isRaised ? (tier === 3 ? 8 : tier === 2 ? 6 : 4) : 0;

      // Architectural silhouette by Tier (NEVER "T1/T2/T3" text!)
      const bodyCol =
        state === 'submerged'
          ? PALETTE.beaconSubmerged
          : isRaised
            ? '#394349'
            : PALETTE.beaconDormant;

      // Ground base / elevated waterproof pilings
      ctx.fillStyle = bodyCol;
      ctx.strokeStyle = PALETTE.rimWhite;
      ctx.lineWidth = 1.2;

      if (isRaised) {
        // Elevated tripod waterproof legs lifting beacon above floodline
        ctx.strokeStyle = '#394349';
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(cx - 6, cy + 5);
        ctx.lineTo(cx - 2.5, cy - liftY + 2);
        ctx.moveTo(cx + 6, cy + 5);
        ctx.lineTo(cx + 2.5, cy - liftY + 2);
        ctx.stroke();
      }

      const topY = cy - liftY - (tier === 3 ? 9 : tier === 2 ? 6 : 3);

      if (tier === 1) {
        // T1 Foothill: Single-ring stone cairn beacon
        ctx.fillStyle = bodyCol;
        ctx.beginPath();
        ctx.arc(cx, topY + 3, 6.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = PALETTE.rimWhite;
        ctx.lineWidth = 1.3;
        ctx.stroke();
      } else if (tier === 2) {
        // T2 Valley: Twin-pylon frame with opposing alignment brackets
        ctx.fillStyle = bodyCol;
        ctx.beginPath();
        ctx.roundRect(cx - 8, topY + 1, 16, 8, 3);
        ctx.fill();
        ctx.strokeStyle = PALETTE.rimWhite;
        ctx.lineWidth = 1.3;
        ctx.stroke();
        // Twin vertical pylon ears
        ctx.fillStyle = bodyCol;
        ctx.fillRect(cx - 7.5, topY - 4, 3.2, 8);
        ctx.fillRect(cx + 4.3, topY - 4, 3.2, 8);
      } else {
        // T3 Summit: Grand 3-ring Brass Observatory Spire
        ctx.fillStyle = bodyCol;
        ctx.beginPath();
        ctx.moveTo(cx, topY - 10);
        ctx.lineTo(cx + 8.5, topY + 7);
        ctx.lineTo(cx - 8.5, topY + 7);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = isRaised ? '#E8C478' : PALETTE.rimWhite;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        // Concentric brass observatory rings
        ctx.strokeStyle = isRaised ? '#F4D484' : '#8A969C';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.ellipse(cx, topY - 1, 9.5, 3.2, 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Beacon Core Lens
      const lensY = tier === 3 ? topY - 3 : tier === 2 ? topY + 2 : topY + 3;
      const lensR = tier === 3 ? 4.4 : tier === 2 ? 3.8 : 3.2;
      ctx.fillStyle =
        state === 'online'
          ? PALETTE.beaconOnline
          : state === 'calibrated_offline'
            ? PALETTE.beaconOffline
            : state === 'submerged'
              ? '#587482'
              : PALETTE.beaconDormantRim;
      ctx.beginPath();
      ctx.arc(cx, lensY, lensR, 0, Math.PI * 2);
      ctx.fill();

      if (state === 'online') {
        ctx.fillStyle = '#FFF9E2';
        ctx.beginPath();
        ctx.arc(cx, lensY, lensR * 0.48, 0, Math.PI * 2);
        ctx.fill();
      }

      if (isSel) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = PALETTE.beaconOnline;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(cx, cy - 2, 17, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawSyncHolds(ctx: CanvasRenderingContext2D, frame: TickFrame, timeSec: number): void {
    const wave = (timeSec * 0.85) % 1;

    for (const sh of frame.syncHolds ?? []) {
      const cx = (sh.x + 0.5) * TILE_SIZE;
      const cy = (sh.y + 0.5) * TILE_SIZE;

      // Twin anchor pads (slot 0 = left/bank0, slot 1 = right/bank1)
      let padCoords: [Coord, Coord] = [
        { x: cx - 12, y: cy + 4 },
        { x: cx + 12, y: cy + 4 },
      ];
      if (sh.siteKind === 'bridge') {
        const cr = this.crossingById.get(sh.siteId);
        if (cr) {
          padCoords = [
            { x: (cr.abutments[0].x + 0.5) * TILE_SIZE, y: (cr.abutments[0].y + 0.5) * TILE_SIZE },
            { x: (cr.abutments[1].x + 0.5) * TILE_SIZE, y: (cr.abutments[1].y + 0.5) * TILE_SIZE },
          ];
        }
      }

      const waitingForPartner = sh.slots.length === 1;

      for (let sIdx = 0; sIdx < 2; sIdx++) {
        const pad = padCoords[sIdx];
        const occupant = sh.slots.find((s) => s.slot === sIdx);
        if (occupant) {
          const ident = RANGER_IDENTITIES[occupant.agentId as AgentId];
          const col = ident?.color ?? PALETTE.beaconOnline;
          ctx.strokeStyle = col;
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.arc(pad.x, pad.y, 7.5, 0, Math.PI * 2);
          ctx.stroke();

          // Beckoning ripple while waiting for 2nd Ranger!
          if (waitingForPartner) {
            ctx.strokeStyle = col;
            ctx.globalAlpha = (1 - wave) * 0.72;
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.arc(pad.x, pad.y, 8 + wave * 17, 0, Math.PI * 2);
            ctx.stroke();
            ctx.globalAlpha = 1;
          } else {
            // Golden alignment beam to site center while syncing together!
            ctx.strokeStyle = PALETTE.beaconOnline;
            ctx.lineWidth = 1.6;
            ctx.globalAlpha = 0.7;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(pad.x, pad.y);
            ctx.lineTo(cx, cy);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.globalAlpha = 1;
          }
        } else if (waitingForPartner) {
          // Empty partner pad pulses gently inviting a teammate
          ctx.strokeStyle = PALETTE.beaconOnline;
          ctx.globalAlpha = 0.4 + 0.4 * Math.sin(timeSec * 4.5);
          ctx.lineWidth = 1.6;
          ctx.setLineDash([2.5, 2.5]);
          ctx.beginPath();
          ctx.arc(pad.x, pad.y, 6.2, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
        }
      }

      // Clean 3- or 4-segment radial progress ring
      if (sh.progress > 0) {
        this.drawRadialProgress(
          ctx,
          cx,
          cy,
          16.5,
          sh.progress,
          sh.maxProgress,
          sh.siteKind === 'beacon' ? PALETTE.beaconOnline : PALETTE.bridgePlank,
        );
      }
    }
  }

  private drawRadialProgress(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    progress: number,
    maxProgress: number,
    color: string,
  ): void {
    const gap = 0.16;
    const step = (Math.PI * 2) / maxProgress;
    const startOffset = -Math.PI * 0.5;

    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < maxProgress; i++) {
      const a0 = startOffset + i * step + gap * 0.5;
      const a1 = startOffset + (i + 1) * step - gap * 0.5;
      ctx.strokeStyle = i < progress ? color : 'rgba(44, 42, 38, 0.22)';
      ctx.lineWidth = i < progress ? 3.2 : 2.0;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, a0, a1);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawHoverCoverageRing(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    frame: TickFrame,
    selected: SelectedEntity | null,
    hovered: SelectedEntity | null,
  ): void {
    // NEVER draw 10 overlapping circles; show a single soft 6% range ring ONLY on hover/select!
    const target = hovered ?? selected;
    if (!target) return;

    let center: Coord | null = null;
    let radiusTiles = 0;
    let isJammed = false;

    if (target.kind === 'base') {
      center = trace.header.base;
      radiusTiles = 10;
    } else if (target.kind === 'relay') {
      const r = frame.relays.find((x) => x.id === target.id);
      if (r && r.built) {
        center = { x: r.x, y: r.y };
        radiusTiles = r.onRidge ? 12 : 8;
        isJammed = r.jammed;
      }
    } else if (target.kind === 'agent') {
      const a = frame.agents.find((x) => x.id === target.id);
      if (a) {
        center = { x: a.x, y: a.y };
        radiusTiles = 5; // Walkie-talkie radius
      }
    }

    if (!center || radiusTiles <= 0) return;

    const cx = (center.x + 0.5) * TILE_SIZE;
    const cy = (center.y + 0.5) * TILE_SIZE;
    const rPx = radiusTiles * TILE_SIZE;

    ctx.save();
    ctx.fillStyle = isJammed ? 'rgba(232, 155, 45, 0.07)' : 'rgba(24, 169, 153, 0.065)';
    ctx.strokeStyle = isJammed ? 'rgba(232, 155, 45, 0.45)' : 'rgba(24, 169, 153, 0.40)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.arc(cx, cy, rPx, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  private drawRadioMesh(ctx: CanvasRenderingContext2D, frame: TickFrame, timeSec: number): void {
    const beadPhase = (timeSec * 0.48) % 1;

    ctx.save();
    for (const edge of frame.radioEdges ?? []) {
      const x0 = (edge.from.x + 0.5) * TILE_SIZE;
      const y0 = (edge.from.y + 0.5) * TILE_SIZE;
      const x1 = (edge.to.x + 0.5) * TILE_SIZE;
      const y1 = (edge.to.y + 0.5) * TILE_SIZE;

      // Gentle upward arc curvature for visual polish
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dist = Math.hypot(dx, dy);
      const lift = Math.min(26, dist * 0.1);
      const mx = (x0 + x1) * 0.5;
      const my = (y0 + y1) * 0.5 - lift;

      if (edge.kind === 'jammed_cut') {
        const flick = 0.35 + 0.45 * Math.abs(Math.sin(timeSec * 9));
        ctx.strokeStyle = PALETTE.meshCut;
        ctx.globalAlpha = flick;
        ctx.lineWidth = 2.0;
        ctx.setLineDash([4, 7]);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(mx, my, x1, y1);
        ctx.stroke();
      } else {
        const isBeacon = edge.kind === 'beacon_link';
        // Soft luminous signal aura underneath so constellation pops cleanly at 0.65x overview
        ctx.strokeStyle = isBeacon ? 'rgba(255, 184, 48, 0.22)' : 'rgba(24, 169, 153, 0.22)';
        ctx.globalAlpha = 1;
        ctx.lineWidth = isBeacon ? 5.2 : 6.4;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(mx, my, x1, y1);
        ctx.stroke();

        ctx.strokeStyle = isBeacon ? PALETTE.beaconOnline : PALETTE.meshOnline;
        ctx.globalAlpha = isBeacon ? 0.8 : 0.88;
        ctx.lineWidth = isBeacon ? 2.1 : 2.6;
        ctx.setLineDash([6, 5]);
        ctx.lineDashOffset = -timeSec * 15;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(mx, my, x1, y1);
        ctx.stroke();

        // Traveling luminous signal bead
        const t = beadPhase;
        const bx = (1 - t) * (1 - t) * x0 + 2 * (1 - t) * t * mx + t * t * x1;
        const by = (1 - t) * (1 - t) * y0 + 2 * (1 - t) * t * my + t * t * y1;
        ctx.globalAlpha = 0.96;
        ctx.fillStyle = isBeacon ? PALETTE.beaconHalo : PALETTE.meshBead;
        ctx.beginPath();
        ctx.arc(bx, by, isBeacon ? 2.8 : 3.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  private drawRadioPulses(
    ctx: CanvasRenderingContext2D,
    frame: TickFrame,
    nextFrame: TickFrame,
    alpha: number,
    timeSec: number,
  ): void {
    const pulses = frame.radioPulses ?? [];
    if (pulses.length === 0) return;

    const getPos = (id: string): Coord | null => {
      const a = frame.agents.find((x) => x.id === id);
      if (!a) return null;
      const b = nextFrame.agents.find((x) => x.id === id) ?? a;
      const e = easeInOut(alpha);
      return {
        x: (a.x + (b.x - a.x) * e + 0.5) * TILE_SIZE,
        y: (a.y + (b.y - a.y) * e + 0.5) * TILE_SIZE,
      };
    };

    const pulseWave = 0.55 + 0.45 * Math.sin(timeSec * 6);
    ctx.save();
    for (const p of pulses) {
      const from = getPos(p.fromAgent);
      if (!from) continue;

      // Soft warm broadcast ring on sender
      ctx.strokeStyle = PALETTE.walkiePulse;
      ctx.lineWidth = 1.8;
      ctx.globalAlpha = 0.65 * pulseWave;
      ctx.beginPath();
      ctx.arc(from.x, from.y, 12 + (1 - pulseWave) * 14, 0, Math.PI * 2);
      ctx.stroke();

      for (const tid of p.toAgents) {
        const to = getPos(tid);
        if (!to) continue;
        const mx = (from.x + to.x) * 0.5;
        const my = (from.y + to.y) * 0.5 - 24;
        ctx.strokeStyle = PALETTE.walkiePulse;
        ctx.lineWidth = 2.0;
        ctx.globalAlpha = 0.72;
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.quadraticCurveTo(mx, my, to.x, to.y);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  private drawHazards(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    frame: TickFrame,
    timeSec: number,
  ): void {
    const { width: W, height: H } = trace.header;
    const pulse = 0.5 + 0.5 * Math.sin(timeSec * 4.8);

    for (const tg of frame.telegraphs ?? []) {
      // 1. Sweeping Storm Squall Corridor (Into the Breach Clarity)
      if (tg.kind === 'storm' && tg.corridor) {
        const { axis, min, max } = tg.corridor;
        const rx = axis === 'x' ? min * TILE_SIZE : 0;
        const ry = axis === 'y' ? min * TILE_SIZE : 0;
        const rw = axis === 'x' ? (max - min + 1) * TILE_SIZE : W * TILE_SIZE;
        const rh = axis === 'y' ? (max - min + 1) * TILE_SIZE : H * TILE_SIZE;

        ctx.save();
        ctx.beginPath();
        ctx.rect(rx, ry, rw, rh);
        ctx.clip();

        // Slate-indigo storm tint
        const active = tg.roundsLeft === 0;
        ctx.fillStyle = PALETTE.stormBand;
        ctx.globalAlpha = active ? 0.24 : 0.12 + 0.04 * pulse;
        ctx.fillRect(rx, ry, rw, rh);

        // Animated diagonal wind streaks
        ctx.strokeStyle = PALETTE.stormStreak;
        ctx.lineWidth = active ? 2.0 : 1.4;
        ctx.globalAlpha = active ? 0.55 : 0.34;
        const spacing = 34;
        const speed = active ? 130 : 62;
        const shift = (timeSec * speed) % spacing;

        for (let sx = rx - rh; sx < rx + rw + rh; sx += spacing) {
          ctx.beginPath();
          ctx.moveTo(sx + shift, ry);
          ctx.lineTo(sx + shift + rh * 0.45, ry + rh);
          ctx.stroke();
        }
        ctx.restore();

        // Crisp dashed amber/coral corridor edge lines
        ctx.save();
        ctx.strokeStyle = active ? PALETTE.hazardCoral : PALETTE.hazardAmber;
        ctx.lineWidth = 1.6;
        ctx.globalAlpha = 0.65;
        ctx.setLineDash([7, 6]);
        ctx.strokeRect(rx + 1, ry + 1, rw - 2, rh - 2);
        ctx.setLineDash([]);
        ctx.restore();
      }

      // 2. Pulsing Amber -> Coral Hazard Diamond strictly on threatened entities!
      const isImminent = tg.roundsLeft <= 1;
      const diamondCol = isImminent ? PALETTE.hazardCoral : PALETTE.hazardAmber;

      for (const id of tg.affectedIds ?? []) {
        let pos: Coord | null = null;
        const bDef = this.beaconById.get(id);
        if (bDef) {
          pos = { x: (bDef.x + 0.5) * TILE_SIZE, y: (bDef.y + 0.5) * TILE_SIZE - 16 };
        } else {
          const cr = this.crossingById.get(id);
          if (cr) {
            const p0 = cr.abutments[0];
            const p1 = cr.abutments[1];
            pos = {
              x: ((p0.x + p1.x) * 0.5 + 0.5) * TILE_SIZE,
              y: ((p0.y + p1.y) * 0.5 + 0.5) * TILE_SIZE - 14,
            };
          } else {
            const rl = frame.relays.find((r) => r.id === id);
            if (rl) {
              pos = { x: (rl.x + 0.5) * TILE_SIZE, y: (rl.y + 0.5) * TILE_SIZE - 22 };
            }
          }
        }
        if (!pos) continue;

        const r = 6.2 + pulse * 1.4;
        ctx.save();
        ctx.translate(pos.x, pos.y);
        ctx.fillStyle = diamondCol;
        ctx.strokeStyle = PALETTE.rimWhite;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(0, -r);
        ctx.lineTo(r, 0);
        ctx.lineTo(0, r);
        ctx.lineTo(-r, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Exclamation mark inside diamond (pure universal icon, zero text)
        ctx.fillStyle = PALETTE.rimWhite;
        ctx.fillRect(-0.9, -3.2, 1.8, 3.8);
        ctx.fillRect(-0.9, 1.8, 1.8, 1.6);
        ctx.restore();
      }
    }
  }

  private drawPainterlyFog(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    frame: TickFrame,
    opts: RenderOptions,
  ): void {
    const { width: W, height: H } = trace.header;
    const worldW = W * TILE_SIZE;
    const worldH = H * TILE_SIZE;

    // Trigger soft cartography merge flash when an off-grid scout syncs on Tick 10
    if (
      frame.fogDelta?.meshMergedAgents &&
      frame.fogDelta.meshMergedAgents.length > 0 &&
      this.mergeFlashTick !== frame.tick
    ) {
      this.mergeFlashTick = frame.tick;
      this.mergeFlashStartSec = opts.timeSec;
    }

    const fogKey = `${opts.frameIndex}|${opts.fullValleyPeek ? 1 : 0}|${opts.personalFogAgent ?? ''}`;
    if (fogKey !== this.lastFogKey) {
      this.lastFogKey = fogKey;
      this.rebuildFogCanvas(trace, frame, opts);
    }

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.fogCanvas, 0, 0, worldW, worldH);
    ctx.restore();

    // Keep off-grid visual clean (zero giant Venn circles!): only a crisp small amber pulse ring at an off-grid Ranger's feet
    if (!opts.fullValleyPeek) {
      for (const a of frame.agents) {
        if (!a.inMesh) {
          const cx = (a.x + 0.5) * TILE_SIZE;
          const cy = (a.y + 0.5) * TILE_SIZE;
          ctx.save();
          ctx.strokeStyle = 'rgba(232, 155, 45, 0.55)';
          ctx.lineWidth = 1.6;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.arc(cx, cy, 14.5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }
      }
    }

    // Tick-10 Cartography Merge Ripple (golden-teal wave sweeping across merged discoveries!)
    const mergeAge = opts.timeSec - this.mergeFlashStartSec;
    if (mergeAge >= 0 && mergeAge < 1.8 && frame.fogDelta?.meshRevealed?.length) {
      const t = mergeAge / 1.8;
      // Compute centroid of newly merged tiles
      let sx = 0;
      let sy = 0;
      for (const idx of frame.fogDelta.meshRevealed) {
        sx += idx % W;
        sy += Math.floor(idx / W);
      }
      const n = frame.fogDelta.meshRevealed.length;
      const cx = (sx / n + 0.5) * TILE_SIZE;
      const cy = (sy / n + 0.5) * TILE_SIZE;
      ctx.save();
      ctx.strokeStyle = PALETTE.relayOnline;
      ctx.globalAlpha = (1 - t) * 0.72;
      ctx.lineWidth = 3.0;
      ctx.beginPath();
      ctx.arc(cx, cy, 18 + t * 145, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  private rebuildFogCanvas(trace: LoadedTrace, frame: TickFrame, opts: RenderOptions): void {
    const { width: W, height: H, terrain, base } = trace.header;
    const S = this.fogScale;
    if (this.fogCanvas.width !== W * S || this.fogCanvas.height !== H * S) {
      this.fogCanvas.width = W * S;
      this.fogCanvas.height = H * S;
    }

    const fctx = this.fogCtx;
    fctx.clearRect(0, 0, W * S, H * S);

    const fogMesh = trace.fogMeshAtFrame[opts.frameIndex];
    const fogAgents = trace.fogAgentsAtFrame[opts.frameIndex];
    const personal = opts.personalFogAgent ? fogAgents[opts.personalFogAgent] : null;

    // 1. Base uncharted painted mist fill
    const mistAlpha = opts.fullValleyPeek ? 0.17 : 0.96;
    fctx.fillStyle = PALETTE.mistUncharted;
    fctx.globalAlpha = mistAlpha;
    fctx.fillRect(0, 0, W * S, H * S);

    // Subtle silky feathered cloud texture across uncharted mist (zero hard circular seams!)
    if (!opts.fullValleyPeek) {
      fctx.globalAlpha = 1;
      for (let y = 0; y < H; y += 5) {
        for (let x = 0; x < W; x += 5) {
          const h = hash2d(x, y, trace.header.seed + 503);
          if (h > 0.38) {
            const cx = (x + 2.5) * S;
            const cy = (y + 2.5) * S;
            const rad = (4.2 + h * 3.0) * S;
            const g = fctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
            g.addColorStop(0, 'rgba(218, 207, 189, 0.24)');
            g.addColorStop(1, 'rgba(218, 207, 189, 0)');
            fctx.fillStyle = g;
            fctx.beginPath();
            fctx.arc(cx, cy, rad, 0, Math.PI * 2);
            fctx.fill();
          }
        }
      }
    }

    // 2. Carve out Charted Territory softly using destination-out radial discs
    fctx.globalCompositeOperation = 'destination-out';
    // Leave a subtle 18% charted-memory parchment veil outside active sight
    const chartedCutAlpha = opts.fullValleyPeek ? 0.92 : 0.80;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = y * W + x;
        let isCharted = false;
        if (personal) {
          isCharted = personal[idx] === 1;
        } else {
          isCharted = fogMesh[idx] === 1;
          if (!isCharted) {
            // Also show off-grid Scout lantern islands!
            for (const a of frame.agents) {
              if (!a.inMesh && fogAgents[a.id][idx] === 1) {
                isCharted = true;
                break;
              }
            }
          }
        }
        if (!isCharted) continue;

        const cx = (x + 0.5) * S;
        const cy = (y + 0.5) * S;
        const grad = fctx.createRadialGradient(cx, cy, S * 0.25, cx, cy, S * 1.15);
        grad.addColorStop(0, `rgba(0,0,0,${chartedCutAlpha})`);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        fctx.fillStyle = grad;
        fctx.beginPath();
        fctx.arc(cx, cy, S * 1.15, 0, Math.PI * 2);
        fctx.fill();
      }
    }

    // 3. Fully punch out Active Live Sightlines (100% sunlit full color around Rangers, Base, Online Relays)
    const punchLiveCircle = (tx: number, ty: number, radiusTiles: number) => {
      const cx = (tx + 0.5) * S;
      const cy = (ty + 0.5) * S;
      const r = (radiusTiles + 0.7) * S;
      const grad = fctx.createRadialGradient(cx, cy, r * 0.55, cx, cy, r);
      grad.addColorStop(0, 'rgba(0,0,0,1)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      fctx.fillStyle = grad;
      fctx.beginPath();
      fctx.arc(cx, cy, r, 0, Math.PI * 2);
      fctx.fill();
    };

    if (!personal) {
      punchLiveCircle(base.x, base.y, 8);
      for (const r of frame.relays) {
        if (r.built && !r.jammed) punchLiveCircle(r.x, r.y, 5);
      }
    }
    for (const a of frame.agents) {
      if (personal && a.id !== opts.personalFogAgent) continue;
      const vr = terrain[a.y]?.[a.x] === 'ridge' ? 8 : 5;
      punchLiveCircle(a.x, a.y, vr);
    }

    fctx.globalCompositeOperation = 'source-over';
    fctx.globalAlpha = 1;
  }

  private drawLandmarkWatermarks(
    ctx: CanvasRenderingContext2D,
    trace: LoadedTrace,
    frameIndex: number,
    zoom: number,
    fullValleyPeek: boolean,
  ): void {
    const fade = Math.max(0, Math.min(1, (1.35 - zoom) / 0.35));
    if (fade <= 0.02) return;

    const fogMesh = trace.fogMeshAtFrame[frameIndex];
    const W = trace.header.width;

    ctx.save();
    ctx.font = 'italic 600 13px "Instrument Serif", Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = PALETTE.watermarkInk;

    for (const lm of trace.header.landmarks.slice(0, 6)) {
      const idx = lm.y * W + lm.x;
      if (!fullValleyPeek && fogMesh[idx] !== 1) continue;
      ctx.globalAlpha = 0.32 * fade;
      ctx.fillText(lm.name.toUpperCase(), (lm.x + 0.5) * TILE_SIZE, (lm.y + 0.5) * TILE_SIZE);
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  private drawRangers(
    ctx: CanvasRenderingContext2D,
    frame: TickFrame,
    nextFrame: TickFrame,
    alpha: number,
    timeSec: number,
    zoom: number,
    selected: SelectedEntity | null,
    hovered: SelectedEntity | null,
  ): void {
    const e = easeInOut(alpha);
    // Keep pins effortlessly readable at 0.65x overview without bloating at 2.8x close-up
    const pinScale = Math.max(0.86, Math.min(1.42, 1.05 / Math.sqrt(zoom)));

    // Slight radial spread if multiple Rangers stand on the exact same tile (e.g. Base Camp at T0)
    const tileCounts = new Map<string, number>();
    const tileSlot = new Map<AgentId, { idx: number; total: number }>();
    for (const a of frame.agents) {
      const k = `${a.x},${a.y}`;
      tileCounts.set(k, (tileCounts.get(k) ?? 0) + 1);
    }
    const seen = new Map<string, number>();
    for (const a of frame.agents) {
      const k = `${a.x},${a.y}`;
      const i = seen.get(k) ?? 0;
      seen.set(k, i + 1);
      tileSlot.set(a.id, { idx: i, total: tileCounts.get(k) ?? 1 });
    }

    for (const a of frame.agents) {
      const next = nextFrame.agents.find((x) => x.id === a.id) ?? a;
      const ident = RANGER_IDENTITIES[a.id];
      const slot = tileSlot.get(a.id)!;

      let spreadX = 0;
      let spreadY = 0;
      if (slot.total > 1 && a.x === next.x && a.y === next.y) {
        if (slot.total === 2) {
          spreadX = slot.idx === 0 ? -12.0 : 12.0;
          spreadY = 1.5;
        } else {
          const ang = (slot.idx / slot.total) * Math.PI * 2 - Math.PI * 0.5;
          spreadX = Math.cos(ang) * 11.5;
          spreadY = Math.sin(ang) * 11.5;
        }
      }

      const wx = (a.x + (next.x - a.x) * e + 0.5) * TILE_SIZE + spreadX;
      const wy = (a.y + (next.y - a.y) * e + 0.5) * TILE_SIZE + spreadY;
      const r = 8.4 * pinScale;

      const isSel = selected?.kind === 'agent' && selected.id === a.id;
      const isHov = hovered?.kind === 'agent' && hovered.id === a.id;

      ctx.save();
      ctx.translate(wx, wy);

      // Action motion cues (zero text!)
      if (a.actionState === 'trailing') {
        // Subtle warm ochre dust/wood-chip puffs behind boots
        const puff = (timeSec * 3.5 + slot.idx) % 1;
        ctx.fillStyle = PALETTE.trail;
        ctx.globalAlpha = (1 - puff) * 0.7;
        ctx.beginPath();
        ctx.arc(-4 - puff * 6, 4 + puff * 3, 2.2 + puff * 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      } else if (a.actionState === 'repairing') {
        // Rotating crisp repair arc
        ctx.strokeStyle = PALETTE.beaconOnline;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, r + 4.5, timeSec * 5, timeSec * 5 + Math.PI * 1.1);
        ctx.stroke();
      } else if (a.actionState === 'staggered') {
        // Cerulean surge splash ring
        const splash = (timeSec * 2.5) % 1;
        ctx.strokeStyle = PALETTE.waterFlow;
        ctx.globalAlpha = 1 - splash;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(0, 0, r + 2 + splash * 10, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // Selection / Hover halo
      if (isSel || isHov) {
        ctx.strokeStyle = isSel ? ident.color : 'rgba(255, 255, 255, 0.85)';
        ctx.lineWidth = isSel ? 2.6 : 1.8;
        ctx.beginPath();
        ctx.arc(0, 0, r + 4.2, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Crisp drop shadow + high-contrast white rim + personal color pin
      ctx.shadowColor = 'rgba(35, 38, 36, 0.36)';
      ctx.shadowBlur = 5;
      ctx.shadowOffsetY = 2;

      ctx.fillStyle = ident.color;
      ctx.strokeStyle = PALETTE.rimWhite;
      ctx.lineWidth = 2.4 * Math.min(1.15, pinScale);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.shadowColor = 'transparent';

      // Unique colorblind-safe geometric emblem inside pin
      this.drawRangerEmblem(ctx, ident.emblem, r * 0.48);

      // Visible Pack Crates (0, 1, or 2 physical pips docked on pack rim — zero numbers!)
      if (a.supply > 0) {
        const crateSize = 4.6 * Math.min(1.12, pinScale);
        for (let i = 0; i < a.supply; i++) {
          const cx = r * 0.78 + i * (crateSize * 0.82) - (a.supply === 2 ? 1.5 : 0);
          const cy = -r * 0.62 + i * 2.2;
          ctx.fillStyle = PALETTE.crateBody;
          ctx.strokeStyle = PALETTE.crateStrap;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.roundRect(cx - crateSize * 0.5, cy - crateSize * 0.5, crateSize, crateSize, 1);
          ctx.fill();
          ctx.stroke();
        }
      }

      // Off-grid queued message crescent (strictly only when isolated with 1 queued msg)
      if (!a.inMesh && a.offgridQueueCount === 1) {
        ctx.strokeStyle = PALETTE.hazardAmber;
        ctx.lineWidth = 1.6;
        ctx.setLineDash([2.2, 2.2]);
        ctx.beginPath();
        ctx.arc(0, -r - 3.5, 4.2, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.restore();
    }
  }

  private drawRangerEmblem(
    ctx: CanvasRenderingContext2D,
    emblem: 'triangle' | 'circle' | 'diamond' | 'bar' | 'star',
    s: number,
  ): void {
    ctx.fillStyle = PALETTE.rimWhite;
    ctx.beginPath();
    if (emblem === 'triangle') {
      ctx.moveTo(0, -s);
      ctx.lineTo(s * 0.95, s * 0.75);
      ctx.lineTo(-s * 0.95, s * 0.75);
      ctx.closePath();
    } else if (emblem === 'circle') {
      ctx.arc(0, 0, s * 0.72, 0, Math.PI * 2);
    } else if (emblem === 'diamond') {
      ctx.moveTo(0, -s);
      ctx.lineTo(s * 0.85, 0);
      ctx.lineTo(0, s);
      ctx.lineTo(-s * 0.85, 0);
      ctx.closePath();
    } else if (emblem === 'bar') {
      ctx.roundRect(-s * 0.92, -s * 0.36, s * 1.84, s * 0.72, 1.2);
    } else {
      // 4-point star
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4 - Math.PI * 0.5;
        const rad = i % 2 === 0 ? s * 1.05 : s * 0.42;
        if (i === 0) ctx.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
        else ctx.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
      }
      ctx.closePath();
    }
    ctx.fill();
  }

  /**
   * Accurate world-space hit-test for Click-to-Inspect and quiet hover whisper.
   */
  hitTest(worldX: number, worldY: number, frameIndex: number, zoom: number): SelectedEntity | null {
    const trace = this.trace;
    if (!trace) return null;
    const frame = trace.frames[frameIndex];
    const hitRadius = Math.max(14, 16 / Math.sqrt(zoom));

    // 1. Rangers (highest priority)
    let bestAgent: { id: AgentId; d: number } | null = null;
    for (const a of frame.agents) {
      const cx = (a.x + 0.5) * TILE_SIZE;
      const cy = (a.y + 0.5) * TILE_SIZE;
      const d = Math.hypot(worldX - cx, worldY - cy);
      if (d <= hitRadius && (!bestAgent || d < bestAgent.d)) {
        bestAgent = { id: a.id, d };
      }
    }
    if (bestAgent) return { kind: 'agent', id: bestAgent.id };

    // 2. Beacons
    for (const b of trace.header.beacons) {
      const d = Math.hypot(worldX - (b.x + 0.5) * TILE_SIZE, worldY - (b.y + 0.5) * TILE_SIZE);
      if (d <= hitRadius) return { kind: 'beacon', id: b.id };
    }

    // 3. Relays
    for (const r of frame.relays) {
      const d = Math.hypot(worldX - (r.x + 0.5) * TILE_SIZE, worldY - (r.y + 0.5) * TILE_SIZE);
      if (d <= hitRadius) return { kind: 'relay', id: r.id };
    }

    // 4. Depots
    for (const dp of frame.depots) {
      const d = Math.hypot(worldX - (dp.x + 0.5) * TILE_SIZE, worldY - (dp.y + 0.5) * TILE_SIZE);
      if (d <= hitRadius) return { kind: 'depot', id: dp.id };
    }

    // 5. Bridges / Crossings
    for (const cr of trace.header.crossings) {
      const p0 = cr.abutments[0];
      const p1 = cr.abutments[1];
      const mx = ((p0.x + p1.x) * 0.5 + 0.5) * TILE_SIZE;
      const my = ((p0.y + p1.y) * 0.5 + 0.5) * TILE_SIZE;
      if (Math.hypot(worldX - mx, worldY - my) <= hitRadius * 1.25) {
        return { kind: 'crossing', id: cr.id };
      }
    }

    // 6. Caches
    for (const c of trace.header.caches) {
      const d = Math.hypot(worldX - (c.x + 0.5) * TILE_SIZE, worldY - (c.y + 0.5) * TILE_SIZE);
      if (d <= hitRadius) return { kind: 'cache', id: c.id };
    }

    // 7. Base Camp
    const bd = Math.hypot(
      worldX - (trace.header.base.x + 0.5) * TILE_SIZE,
      worldY - (trace.header.base.y + 0.5) * TILE_SIZE,
    );
    if (bd <= TILE_SIZE * 1.05) return { kind: 'base', id: 'BASE' };

    // 8. Overlooks
    for (const ov of trace.header.overlooks) {
      const d = Math.hypot(worldX - (ov.x + 0.5) * TILE_SIZE, worldY - (ov.y + 0.5) * TILE_SIZE);
      if (d <= hitRadius * 0.9) return { kind: 'overlook', id: ov.id };
    }

    return null;
  }

  getEntityWorldPos(entity: SelectedEntity, frameIndex: number): Coord | null {
    const trace = this.trace;
    if (!trace) return null;
    const frame = trace.frames[frameIndex];
    if (entity.kind === 'agent') {
      const a = frame.agents.find((x) => x.id === entity.id);
      return a ? { x: (a.x + 0.5) * TILE_SIZE, y: (a.y + 0.5) * TILE_SIZE } : null;
    }
    if (entity.kind === 'beacon') {
      const b = this.beaconById.get(entity.id);
      return b ? { x: (b.x + 0.5) * TILE_SIZE, y: (b.y + 0.5) * TILE_SIZE } : null;
    }
    if (entity.kind === 'relay') {
      const r = frame.relays.find((x) => x.id === entity.id);
      return r ? { x: (r.x + 0.5) * TILE_SIZE, y: (r.y + 0.5) * TILE_SIZE } : null;
    }
    if (entity.kind === 'depot') {
      const d = frame.depots.find((x) => x.id === entity.id);
      return d ? { x: (d.x + 0.5) * TILE_SIZE, y: (d.y + 0.5) * TILE_SIZE } : null;
    }
    if (entity.kind === 'crossing') {
      const c = this.crossingById.get(entity.id);
      if (!c) return null;
      return {
        x: ((c.abutments[0].x + c.abutments[1].x) * 0.5 + 0.5) * TILE_SIZE,
        y: ((c.abutments[0].y + c.abutments[1].y) * 0.5 + 0.5) * TILE_SIZE,
      };
    }
    if (entity.kind === 'cache') {
      const c = trace.header.caches.find((x) => x.id === entity.id);
      return c ? { x: (c.x + 0.5) * TILE_SIZE, y: (c.y + 0.5) * TILE_SIZE } : null;
    }
    if (entity.kind === 'overlook') {
      const o = trace.header.overlooks.find((x) => x.id === entity.id);
      return o ? { x: (o.x + 0.5) * TILE_SIZE, y: (o.y + 0.5) * TILE_SIZE } : null;
    }
    return { x: (trace.header.base.x + 0.5) * TILE_SIZE, y: (trace.header.base.y + 0.5) * TILE_SIZE };
  }
}

function hash2d(x: number, y: number, seed: number): number {
  let n = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  n = (n ^ (n >>> 13)) * 1274126177;
  n = n ^ (n >>> 16);
  return (n >>> 0) / 4294967295;
}

function easeInOut(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 2 * c * c : 1 - Math.pow(-2 * c + 2, 2) / 2;
}

// Keep unused AGENT_IDS reference clean if needed elsewhere
void (AGENT_IDS as unknown as AgentTickState[]);
