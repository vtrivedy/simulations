import type {
  BlackoutReplay,
  CrateState,
  Direction,
  DoorState,
  MonsterState,
  PovSeat,
  RadarPing,
  ReplayFrame,
  RoomId,
  ScavengerId,
  ScavengerState,
  SoundRipple,
  ViewMode,
} from './types';

export const SCAVENGER_COLORS: Record<ScavengerId, string> = {
  S1: '#38bdf8',
  S2: '#f59e0b',
  S3: '#c084fc',
  S4: '#2dd4bf',
};

export interface RenderOptions {
  replay: BlackoutReplay;
  frame: ReplayFrame;
  prevFrame: ReplayFrame;
  lerpAlpha: number;
  nowSec: number;
  viewMode: ViewMode;
  povSeat: PovSeat;
  hoveredTile: { x: number; y: number } | null;
}

export interface MapLayout {
  tileSize: number;
  offsetX: number;
  offsetY: number;
  mapW: number;
  mapH: number;
}

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function dirToAngle(dir: Direction): number {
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

export function computeMapLayout(
  canvasWidth: number,
  canvasHeight: number,
  gridW: number,
  gridH: number,
): MapLayout {
  const pad = 16;
  const availW = Math.max(100, canvasWidth - pad * 2);
  const availH = Math.max(100, canvasHeight - pad * 2);
  const tileSize = Math.floor(Math.min(availW / gridW, availH / gridH));
  const mapW = tileSize * gridW;
  const mapH = tileSize * gridH;
  const offsetX = Math.floor((canvasWidth - mapW) / 2);
  const offsetY = Math.floor((canvasHeight - mapH) / 2);
  return { tileSize, offsetX, offsetY, mapW, mapH };
}

function getActivePovScavengers(frame: ReplayFrame, povSeat: PovSeat): ScavengerId[] {
  if (povSeat !== 'ALL') {
    return [povSeat];
  }
  return frame.scavengers.filter((s) => s.status !== 'dead').map((s) => s.id);
}

function buildCrateValueMap(frame: ReplayFrame): Map<string, CrateState> {
  const m = new Map<string, CrateState>();
  for (const c of frame.crates) m.set(c.id, c);
  return m;
}

export function getScavengerActionBadge(
  scav: ScavengerState,
  frame: ReplayFrame,
): { label: string; bg: string; fg: string } {
  if (scav.status === 'dead') {
    return { label: 'KIA', bg: '#7f1d1d', fg: '#fecaca' };
  }
  if (scav.status === 'extracted') {
    return { label: 'BOARDED', bg: '#14532d', fg: '#86efac' };
  }
  const act = frame.actions[scav.id];
  if (act) {
    switch (act.type) {
      case 'move_to': {
        const pace = act.pace ?? 'walk';
        if (pace === 'sneak') return { label: 'SNEAK', bg: '#0c4a6e', fg: '#7dd3fc' };
        if (pace === 'sprint') return { label: 'SPRINT', bg: '#9a3412', fg: '#fed7aa' };
        return { label: 'WALK', bg: '#1e293b', fg: '#cbd5e1' };
      }
      case 'grab':
        return { label: 'GRAB', bg: '#854d0e', fg: '#fef08a' };
      case 'drop':
        return { label: 'DROP', bg: '#3f3f46', fg: '#e4e4e7' };
      case 'use_door':
        return { label: 'LOCK', bg: '#7f1d1d', fg: '#fca5a5' };
      case 'scan':
        return { label: 'SCAN', bg: '#155e75', fg: '#a5f3fc' };
      case 'board':
        return { label: 'BOARDED', bg: '#14532d', fg: '#86efac' };
      case 'wait':
        return { label: 'WAIT', bg: '#1f2937', fg: '#94a3b8' };
    }
  }
  if (scav.lastAction === 'init') {
    return { label: 'READY', bg: '#1e293b', fg: '#94a3b8' };
  }
  return { label: scav.lastAction.toUpperCase().slice(0, 7), bg: '#1e293b', fg: '#cbd5e1' };
}

function drawRoundedRect(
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

function drawPill(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  text: string,
  bg: string,
  fg: string,
  fontSize: number,
  borderColor?: string,
): void {
  ctx.save();
  ctx.font = `800 ${fontSize}px "JetBrains Mono", ui-monospace, monospace`;
  const metrics = ctx.measureText(text);
  const padX = Math.max(4, fontSize * 0.45);
  const h = fontSize + 5;
  const w = metrics.width + padX * 2;
  const x = cx - w / 2;
  const y = cy - h / 2;
  drawRoundedRect(ctx, x, y, w, h, 4);
  ctx.fillStyle = bg;
  ctx.fill();
  if (borderColor) {
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, cy + 0.5);
  ctx.restore();
}

function drawHeart(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  filled: boolean,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  const s = size * 0.5;
  ctx.beginPath();
  ctx.moveTo(0, s * 0.8);
  ctx.bezierCurveTo(-s * 1.3, -s * 0.1, -s * 1.1, -s * 1.15, 0, -s * 0.4);
  ctx.bezierCurveTo(s * 1.1, -s * 1.15, s * 1.3, -s * 0.1, 0, s * 0.8);
  ctx.closePath();
  if (filled) {
    ctx.fillStyle = '#ff4d6d';
    ctx.fill();
    ctx.strokeStyle = '#4c0519';
    ctx.lineWidth = 0.8;
    ctx.stroke();
  } else {
    ctx.fillStyle = 'rgba(15, 23, 35, 0.78)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 110, 135, 0.45)';
    ctx.lineWidth = 0.9;
    ctx.stroke();
  }
  ctx.restore();
}

function drawPadlock(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  color: string,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  const bw = size * 0.82;
  const bh = size * 0.62;
  // Shackle
  ctx.beginPath();
  ctx.arc(0, -bh * 0.35, bw * 0.32, Math.PI, 0);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.5, size * 0.14);
  ctx.stroke();
  // Body
  drawRoundedRect(ctx, -bw / 2, -bh * 0.35, bw, bh, 2);
  ctx.fillStyle = color;
  ctx.fill();
  // Keyhole
  ctx.fillStyle = '#450a0a';
  ctx.beginPath();
  ctx.arc(0, -bh * 0.05, size * 0.09, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function renderTacticalMap(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  opts: RenderOptions,
): MapLayout {
  const { replay, frame, lerpAlpha, nowSec, viewMode, povSeat, hoveredTile } = opts;
  const { width: gridW, height: gridH, tiles, rooms, roomBounds } = replay;
  const layout = computeMapLayout(canvasWidth, canvasHeight, gridW, gridH);
  const { tileSize: ts, offsetX: ox, offsetY: oy, mapW, mapH } = layout;

  const smoothAlpha = easeOutCubic(lerpAlpha);
  const pulse = 0.5 + 0.5 * Math.sin(nowSec * 5.2);
  const slowPulse = 0.5 + 0.5 * Math.sin(nowSec * 2.6);

  // Clear backdrop
  ctx.fillStyle = '#070b11';
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  // Subtle blueprint frame around map
  ctx.save();
  ctx.strokeStyle = 'rgba(71, 108, 146, 0.25)';
  ctx.lineWidth = 1;
  ctx.strokeRect(ox - 2.5, oy - 2.5, mapW + 5, mapH + 5);
  ctx.restore();

  // Compute visibility sets
  const activePovIds = getActivePovScavengers(frame, povSeat);
  const litTiles = new Set<number>();
  const coneTileOwners = new Map<number, ScavengerId>();

  for (const sid of activePovIds) {
    const vis = frame.visibleTilesBySeat[sid];
    if (vis) {
      for (const idx of vis) litTiles.add(idx);
    }
    const cone = frame.flashlightCones[sid];
    if (cone) {
      for (const idx of cone.tiles) {
        litTiles.add(idx);
        if (!coneTileOwners.has(idx)) coneTileOwners.set(idx, sid);
      }
    }
  }

  // ------------------------------------------------------------------
  // 1. FLOOR TILES & BLUEPRINT GRID
  // ------------------------------------------------------------------
  for (let y = 0; y < gridH; y++) {
    for (let x = 0; x < gridW; x++) {
      const idx = y * gridW + x;
      const kind = tiles[idx];
      const room = rooms[idx];
      const px = ox + x * ts;
      const py = oy + y * ts;

      if (kind === 'WALL') continue;

      if (kind === 'SHIP') {
        ctx.fillStyle = (x + y) % 2 === 0 ? '#0e281d' : '#112f22';
        ctx.fillRect(px, py, ts, ts);
        // Subtle green deck accent
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.2)';
        ctx.lineWidth = 1;
        ctx.strokeRect(px + 0.5, py + 0.5, ts - 1, ts - 1);
      } else {
        let base = '#131b25';
        if (room === 'CORRIDOR') base = '#101720';
        else if (room === 'AIRLOCK') base = '#141f29';
        else if (room === 'VAULT' || room === 'REACTOR') base = '#151d28';
        ctx.fillStyle = base;
        ctx.fillRect(px, py, ts, ts);

        // Subtle industrial deck plate seam
        ctx.strokeStyle = 'rgba(130, 168, 210, 0.08)';
        ctx.lineWidth = 1;
        ctx.strokeRect(px + 0.5, py + 0.5, ts - 1, ts - 1);
      }
    }
  }

  // Safe SHIP Zone Glowing Perimeter & Airlock Hazard Stripes
  const shipB = roomBounds.SHIP;
  if (shipB) {
    const sx = ox + shipB.minX * ts;
    const sy = oy + shipB.minY * ts;
    const sw = (shipB.maxX - shipB.minX + 1) * ts;
    const sh = (shipB.maxY - shipB.minY + 1) * ts;

    ctx.save();
    ctx.strokeStyle = 'rgba(74, 222, 128, 0.72)';
    ctx.lineWidth = 2;
    ctx.strokeRect(sx + 1, sy + 1, sw - 2, sh - 2);

    // Hazard yellow-black threshold strip on east edge of SHIP (airlock mouth)
    const airlockX = sx + sw;
    const stripW = Math.max(4, ts * 0.14);
    for (let y = shipB.minY; y <= shipB.maxY; y++) {
      const idx = y * gridW + (shipB.maxX + 1);
      if (tiles[idx] !== 'WALL') {
        const ty = oy + y * ts;
        ctx.fillStyle = '#eab308';
        ctx.fillRect(airlockX - stripW * 0.5, ty + 2, stripW, ts - 4);
        ctx.fillStyle = '#090d14';
        for (let s = 2; s < ts - 4; s += 8) {
          ctx.fillRect(airlockX - stripW * 0.5, ty + s, stripW, 4);
        }
      }
    }
    ctx.restore();
  }

  // ------------------------------------------------------------------
  // 2. FLASHLIGHT CONES & LIGHTING VEIL (clipped cleanly to visible tiles)
  // ------------------------------------------------------------------
  // Warm golden volumetric flashlight fill on cone tiles
  for (const [idx, owner] of coneTileOwners.entries()) {
    if (tiles[idx] === 'WALL') continue;
    const x = idx % gridW;
    const y = Math.floor(idx / gridW);
    const px = ox + x * ts;
    const py = oy + y * ts;
    ctx.fillStyle = 'rgba(255, 236, 170, 0.14)';
    ctx.fillRect(px, py, ts, ts);
    // Subtle colored rim hint of the scavenger's beam
    ctx.fillStyle = `${SCAVENGER_COLORS[owner]}14`;
    ctx.fillRect(px, py, ts, ts);
  }

  // Smooth directional flashlight glow beams clipped strictly to each scavenger's visible tiles
  for (const scav of frame.scavengers) {
    if (scav.status === 'dead') continue;
    if (povSeat !== 'ALL' && scav.id !== povSeat) continue;
    const cone = frame.flashlightCones[scav.id];
    const visTiles = frame.visibleTilesBySeat[scav.id];
    if (!cone || !visTiles || visTiles.length === 0) continue;

    ctx.save();
    ctx.beginPath();
    for (const idx of visTiles) {
      if (tiles[idx] === 'WALL') continue;
      const tx = idx % gridW;
      const ty = Math.floor(idx / gridW);
      ctx.rect(ox + tx * ts, oy + ty * ts, ts, ts);
    }
    ctx.clip();

    const sx = ox + (lerp(scav.prevX, scav.x, smoothAlpha) + 0.5) * ts;
    const sy = oy + (lerp(scav.prevY, scav.y, smoothAlpha) + 0.5) * ts;
    const angle = dirToAngle(scav.facing);
    const rangePx = Math.min(cone.range, 6.5) * ts;
    const spread = scav.scanBoost ? 0.65 : 0.52;

    const grad = ctx.createRadialGradient(sx, sy, ts * 0.12, sx, sy, rangePx);
    grad.addColorStop(0, 'rgba(255, 245, 200, 0.30)');
    grad.addColorStop(0.55, 'rgba(255, 224, 130, 0.13)');
    grad.addColorStop(1, 'rgba(255, 224, 130, 0)');

    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.arc(sx, sy, rangePx, angle - spread, angle + spread);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();
  }

  // Ambient subtle glow on non-cone lit tiles
  for (const idx of litTiles) {
    if (tiles[idx] === 'WALL' || coneTileOwners.has(idx)) continue;
    const x = idx % gridW;
    const y = Math.floor(idx / gridW);
    ctx.fillStyle = 'rgba(210, 232, 255, 0.06)';
    ctx.fillRect(ox + x * ts, oy + y * ts, ts, ts);
  }

  // Fog-of-war veil over unlit tiles
  const fogAlpha = viewMode === 'xray' ? 0.42 : 0.89;
  ctx.fillStyle = `rgba(3, 6, 11, ${fogAlpha})`;
  for (let y = 0; y < gridH; y++) {
    for (let x = 0; x < gridW; x++) {
      const idx = y * gridW + x;
      if (tiles[idx] === 'WALL') continue;
      if (!litTiles.has(idx)) {
        ctx.fillRect(ox + x * ts, oy + y * ts, ts, ts);
      }
    }
  }

  // ------------------------------------------------------------------
  // 4. DRONE LASER VISION CONES (clipped to exact droneCones tiles)
  // ------------------------------------------------------------------
  for (const monster of frame.monsters) {
    if (monster.species !== 'DRONE') continue;
    const coneTiles = frame.droneCones[monster.id];
    if (!coneTiles || coneTiles.length === 0) continue;

    const coneSet = new Set(coneTiles);
    const visibleTilesForDrone =
      viewMode === 'xray' ? coneTiles : coneTiles.filter((idx) => litTiles.has(idx));
    if (visibleTilesForDrone.length === 0) continue;

    ctx.save();
    for (const idx of visibleTilesForDrone) {
      const x = idx % gridW;
      const y = Math.floor(idx / gridW);
      const px = ox + x * ts;
      const py = oy + y * ts;
      ctx.fillStyle = `rgba(239, 68, 68, ${0.22 + 0.09 * pulse})`;
      ctx.fillRect(px, py, ts, ts);

      // Subtle red edge highlight on cone outer boundary
      ctx.strokeStyle = `rgba(255, 92, 106, ${0.42 + 0.2 * pulse})`;
      ctx.lineWidth = 1.2;
      if (!coneSet.has((y - 1) * gridW + x)) {
        ctx.beginPath();
        ctx.moveTo(px, py + 0.5);
        ctx.lineTo(px + ts, py + 0.5);
        ctx.stroke();
      }
      if (!coneSet.has((y + 1) * gridW + x)) {
        ctx.beginPath();
        ctx.moveTo(px, py + ts - 0.5);
        ctx.lineTo(px + ts, py + ts - 0.5);
        ctx.stroke();
      }
      if (!coneSet.has(y * gridW + (x - 1))) {
        ctx.beginPath();
        ctx.moveTo(px + 0.5, py);
        ctx.lineTo(px + 0.5, py + ts);
        ctx.stroke();
      }
      if (!coneSet.has(y * gridW + (x + 1))) {
        ctx.beginPath();
        ctx.moveTo(px + ts - 0.5, py);
        ctx.lineTo(px + ts - 0.5, py + ts);
        ctx.stroke();
      }
    }

    // Crisp laser sight beam center-line from drone lens
    const monsterIdx = monster.y * gridW + monster.x;
    if (viewMode === 'xray' || litTiles.has(monsterIdx)) {
      const mx = ox + (lerp(monster.prevX, monster.x, smoothAlpha) + 0.5) * ts;
      const my = oy + (lerp(monster.prevY, monster.y, smoothAlpha) + 0.5) * ts;
      const ang = dirToAngle(monster.facing);
      const rayLen = ts * 2.2;
      ctx.strokeStyle = `rgba(255, 80, 95, ${0.55 + 0.25 * pulse})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(mx, my);
      ctx.lineTo(mx + Math.cos(ang) * rayLen, my + Math.sin(ang) * rayLen);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ------------------------------------------------------------------
  // 5. BEVELED STEEL WALLS (2.5D architectural depth)
  // ------------------------------------------------------------------
  // Wall drop shadows onto floor tiles south/east
  ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
  const shadowOff = Math.max(3, Math.round(ts * 0.14));
  for (let y = 0; y < gridH; y++) {
    for (let x = 0; x < gridW; x++) {
      if (tiles[y * gridW + x] !== 'WALL') continue;
      if (y + 1 < gridH && tiles[(y + 1) * gridW + x] !== 'WALL') {
        ctx.fillRect(ox + x * ts, oy + (y + 1) * ts, ts, shadowOff);
      }
      if (x + 1 < gridW && tiles[y * gridW + (x + 1)] !== 'WALL') {
        ctx.fillRect(ox + (x + 1) * ts, oy + y * ts, shadowOff, ts);
      }
    }
  }

  const bevel = Math.max(2, Math.round(ts * 0.1));
  for (let y = 0; y < gridH; y++) {
    for (let x = 0; x < gridW; x++) {
      const idx = y * gridW + x;
      if (tiles[idx] !== 'WALL') continue;
      const px = ox + x * ts;
      const py = oy + y * ts;

      // Base dark steel slab
      ctx.fillStyle = '#1b2533';
      ctx.fillRect(px, py, ts, ts);

      // Top & left metallic bevel highlight
      ctx.fillStyle = '#33465d';
      ctx.fillRect(px, py, ts, bevel);
      ctx.fillRect(px, py, bevel, ts);

      // Bottom & right deep shadow bevel
      ctx.fillStyle = '#0c1118';
      ctx.fillRect(px, py + ts - bevel, ts, bevel);
      ctx.fillRect(px + ts - bevel, py, bevel, ts);

      // Recessed inner steel plate
      ctx.fillStyle = '#1f2b3a';
      ctx.fillRect(px + bevel, py + bevel, ts - bevel * 2, ts - bevel * 2);

      // Subtle rivets on larger tiles
      if (ts >= 28) {
        ctx.fillStyle = 'rgba(130, 165, 200, 0.22)';
        const rOff = bevel + 2;
        ctx.fillRect(px + rOff, py + rOff, 2, 2);
        ctx.fillRect(px + ts - rOff - 2, py + rOff, 2, 2);
      }

      // Slight dimming in POV mode on distant walls
      if (viewMode === 'pov' && !litTiles.has(idx)) {
        ctx.fillStyle = 'rgba(4, 7, 12, 0.42)';
        ctx.fillRect(px, py, ts, ts);
      }
    }
  }

  // ------------------------------------------------------------------
  // 5b. STENCILED ROOM LABELS (crisp architectural headers above walls/fog, below entities)
  // ------------------------------------------------------------------
  const labelRooms: RoomId[] = [
    'BAY_A',
    'MEDBAY',
    'VAULT',
    'STORAGE',
    'REACTOR',
    'BRIDGE',
    'AIRLOCK',
    'SHIP',
  ];
  ctx.save();
  for (const rId of labelRooms) {
    const b = roomBounds[rId];
    if (!b) continue;
    const isShip = rId === 'SHIP';
    const isAirlock = rId === 'AIRLOCK';
    const cx = ox + ((b.minX + b.maxX + 1) / 2) * ts;
    const cy = oy + ((b.minY + b.maxY + 1) / 2) * ts;

    if (isShip) {
      const fontSize = Math.max(10, Math.round(ts * 0.34));
      ctx.font = `900 ${fontSize}px "JetBrains Mono", ui-monospace, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(74, 222, 128, 0.88)';
      ctx.fillText('SHIP', cx, cy - ts * 0.28);
      ctx.font = `700 ${Math.max(8, Math.round(ts * 0.21))}px "JetBrains Mono", monospace`;
      ctx.fillStyle = 'rgba(134, 239, 172, 0.65)';
      ctx.fillText('EXTRACT', cx, cy + ts * 0.18);
    } else if (isAirlock) {
      const fontSize = Math.max(8, Math.round(ts * 0.22));
      ctx.font = `800 ${fontSize}px "JetBrains Mono", ui-monospace, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(180, 208, 236, 0.45)';
      ctx.fillText('AIR', cx, cy - ts * 0.16);
      ctx.fillText('LOCK', cx, cy + ts * 0.18);
    } else {
      // Top-border architectural room stencil centered on the room's outer wall header (never blocked by pillars!)
      const isTopRow = b.minY <= 2;
      const headerY = isTopRow ? oy + (b.minY - 0.5) * ts : oy + (b.maxY + 1.5) * ts;
      drawPill(
        ctx,
        cx,
        headerY,
        rId.replace('_', ' '),
        'rgba(10, 16, 24, 0.86)',
        'rgba(185, 214, 242, 0.82)',
        Math.max(9, Math.round(ts * 0.25)),
        'rgba(110, 148, 186, 0.32)',
      );
    }
  }
  ctx.restore();

  // ------------------------------------------------------------------
  // 6. BULKHEAD DOORS (D1–D6)
  // ------------------------------------------------------------------
  for (const door of frame.doors) {
    drawBulkheadDoor(ctx, door, ox, oy, ts, gridW, tiles, frame.beat, pulse);
  }

  // ------------------------------------------------------------------
  // 7. SCRAP CRATES (disappear when grabbed/delivered!)
  // ------------------------------------------------------------------
  for (const crate of frame.crates) {
    if (crate.status !== 'floor') continue;
    const idx = crate.y * gridW + crate.x;
    if (viewMode === 'pov' && !litTiles.has(idx)) continue;
    drawScrapCrate(ctx, crate, ox, oy, ts, slowPulse);
  }

  // ------------------------------------------------------------------
  // 8. ANIMATED SOUND RIPPLES
  // ------------------------------------------------------------------
  for (const ripple of frame.soundRipples) {
    drawSoundRipple(ctx, ripple, ox, oy, ts, nowSec, smoothAlpha);
  }

  // ------------------------------------------------------------------
  // 9. MONSTERS (STALKER vs DRONE)
  // ------------------------------------------------------------------
  for (const monster of frame.monsters) {
    const idx = monster.y * gridW + monster.x;
    if (viewMode === 'pov' && !litTiles.has(idx)) continue;
    drawMonster(ctx, monster, ox, oy, ts, smoothAlpha, nowSec, pulse);
  }

  // ------------------------------------------------------------------
  // 10. SCAVENGERS (S1..S4)
  // ------------------------------------------------------------------
  const crateMap = buildCrateValueMap(frame);
  // Draw dead scavengers first so living crew stay crisp on top
  const sortedScavs = [...frame.scavengers].sort((a, b) =>
    a.status === 'dead' && b.status !== 'dead' ? -1 : a.status !== 'dead' && b.status === 'dead' ? 1 : 0,
  );
  for (const scav of sortedScavs) {
    drawScavenger(ctx, scav, frame, crateMap, ox, oy, ts, smoothAlpha, nowSec);
  }

  // ------------------------------------------------------------------
  // 11. RADAR MAP PINGS + SPECTATOR LIE DETECTOR
  // ------------------------------------------------------------------
  for (const ping of frame.activePings) {
    drawRadarPing(ctx, ping, ox, oy, ts, nowSec, pulse);
  }

  // ------------------------------------------------------------------
  // 12. FLOATING COMBAT / KILL / DELIVERY / CONTRADICTION VFX
  // ------------------------------------------------------------------
  drawBeatVfx(ctx, frame, ox, oy, ts, smoothAlpha, nowSec, pulse);

  // ------------------------------------------------------------------
  // 13. HOVER TILE RETICLE
  // ------------------------------------------------------------------
  if (hoveredTile && hoveredTile.x >= 0 && hoveredTile.x < gridW && hoveredTile.y >= 0 && hoveredTile.y < gridH) {
    const hx = ox + hoveredTile.x * ts;
    const hy = oy + hoveredTile.y * ts;
    ctx.save();
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.72)';
    ctx.lineWidth = 1.6;
    ctx.strokeRect(hx + 1, hy + 1, ts - 2, ts - 2);
    ctx.restore();
  }

  return layout;
}

function drawBulkheadDoor(
  ctx: CanvasRenderingContext2D,
  door: DoorState,
  ox: number,
  oy: number,
  ts: number,
  gridW: number,
  tiles: string[],
  beat: number,
  pulse: number,
): void {
  const px = ox + door.x * ts;
  const py = oy + door.y * ts;
  const cx = px + ts / 2;
  const cy = py + ts / 2;

  const wallLeft = door.x > 0 && tiles[door.y * gridW + (door.x - 1)] === 'WALL';
  const wallRight = door.x < gridW - 1 && tiles[door.y * gridW + (door.x + 1)] === 'WALL';
  const horizontal = wallLeft || wallRight;

  ctx.save();
  if (door.locked) {
    // Sabotage pulsing halo
    if (door.sabotageLockActive) {
      ctx.strokeStyle = `rgba(255, 65, 85, ${0.55 + 0.45 * pulse})`;
      ctx.lineWidth = 2.6;
      ctx.strokeRect(px - 2, py - 2, ts + 4, ts + 4);
    }

    // Solid crimson blast door slab
    const thick = Math.max(10, ts * 0.44);
    const bx = horizontal ? px + 1 : cx - thick / 2;
    const by = horizontal ? cy - thick / 2 : py + 1;
    const bw = horizontal ? ts - 2 : thick;
    const bh = horizontal ? thick : ts - 2;

    drawRoundedRect(ctx, bx, by, bw, bh, 3);
    ctx.fillStyle = door.sabotageLockActive ? '#dc2626' : '#b91c1c';
    ctx.fill();
    ctx.strokeStyle = '#fca5a5';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Subtle warning stripe bars
    ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
    if (horizontal) {
      ctx.fillRect(bx + 3, by + 2, bw - 6, 2);
      ctx.fillRect(bx + 3, by + bh - 4, bw - 6, 2);
    } else {
      ctx.fillRect(bx + 2, by + 3, 2, bh - 6);
      ctx.fillRect(bx + bw - 4, by + 3, 2, bh - 6);
    }

    // Lock icon centered on door
    drawPadlock(ctx, cx, cy + 1, Math.max(9, ts * 0.3), '#ffffff');

    // Door ID pill
    drawPill(
      ctx,
      cx,
      py - 6,
      door.id,
      door.sabotageLockActive ? '#991b1b' : '#450a0a',
      '#fecaca',
      Math.max(8, Math.round(ts * 0.24)),
      '#f87171',
    );

    // SABOTAGE! flash badge
    if (door.sabotageLockActive) {
      drawPill(
        ctx,
        cx,
        py + ts + 9,
        'SABOTAGE!',
        pulse > 0.45 ? '#dc2626' : '#991b1b',
        '#ffffff',
        Math.max(9, Math.round(ts * 0.26)),
        '#fde047',
      );
    }
  } else {
    // Open green hydraulic bars recessed at door jambs
    const barThick = Math.max(4, ts * 0.18);
    ctx.fillStyle = 'rgba(34, 197, 94, 0.12)';
    ctx.fillRect(px + 2, py + 2, ts - 4, ts - 4);

    ctx.fillStyle = '#22c55e';
    if (horizontal) {
      ctx.fillRect(px + 1, cy - barThick / 2, ts * 0.24, barThick);
      ctx.fillRect(px + ts - ts * 0.24 - 1, cy - barThick / 2, ts * 0.24, barThick);
      // Center green laser threshold hairline
      ctx.strokeStyle = 'rgba(74, 222, 128, 0.55)';
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(px + ts * 0.25, cy);
      ctx.lineTo(px + ts * 0.75, cy);
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.fillRect(cx - barThick / 2, py + 1, barThick, ts * 0.24);
      ctx.fillRect(cx - barThick / 2, py + ts - ts * 0.24 - 1, barThick, ts * 0.24);
    }

    // Door label
    drawPill(
      ctx,
      cx,
      py - 6,
      door.id,
      'rgba(10, 26, 20, 0.88)',
      '#86efac',
      Math.max(8, Math.round(ts * 0.23)),
      door.manualOverrideUntilBeat > beat ? '#38bdf8' : 'rgba(74, 222, 128, 0.45)',
    );
  }
  ctx.restore();
}

function drawScrapCrate(
  ctx: CanvasRenderingContext2D,
  crate: CrateState,
  ox: number,
  oy: number,
  ts: number,
  slowPulse: number,
): void {
  const cx = ox + (crate.x + 0.5) * ts;
  const cy = oy + (crate.y + 0.5) * ts;
  const size = ts * 0.74;
  const x = cx - size / 2;
  const y = cy - size / 2;

  ctx.save();
  // Warm golden aura
  const glow = ctx.createRadialGradient(cx, cy, size * 0.15, cx, cy, size * 0.95);
  glow.addColorStop(0, `rgba(245, 185, 56, ${0.28 + 0.12 * slowPulse})`);
  glow.addColorStop(1, 'rgba(245, 185, 56, 0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.95, 0, Math.PI * 2);
  ctx.fill();

  // Golden beveled cargo crate
  drawRoundedRect(ctx, x, y, size, size, 4);
  const grad = ctx.createLinearGradient(x, y, x + size, y + size);
  grad.addColorStop(0, '#fcd34d');
  grad.addColorStop(0.5, '#f59e0b');
  grad.addColorStop(1, '#b45309');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = '#fef3c7';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // Inner recessed panel
  const inset = Math.max(3, size * 0.14);
  ctx.fillStyle = 'rgba(46, 26, 4, 0.68)';
  drawRoundedRect(ctx, x + inset, y + inset, size - inset * 2, size - inset * 2, 2);
  ctx.fill();

  // Crisp $value label
  const fontSize = Math.max(9, Math.round(ts * 0.3));
  ctx.font = `900 ${fontSize}px "JetBrains Mono", ui-monospace, monospace`;
  ctx.fillStyle = '#fef08a';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`$${crate.value}`, cx, cy + 0.5);
  ctx.restore();
}

function drawSoundRipple(
  ctx: CanvasRenderingContext2D,
  ripple: SoundRipple,
  ox: number,
  oy: number,
  ts: number,
  nowSec: number,
  smoothAlpha: number,
): void {
  const cx = ox + (ripple.x + 0.5) * ts;
  const cy = oy + (ripple.y + 0.5) * ts;
  const maxR = Math.max(ts * 0.65, ripple.loudness * ts * 0.42);
  const isMonster = ripple.sourceKind === 'monster';
  const isLoud = ripple.loudness >= 6;

  const baseRgb = isMonster
    ? '244, 63, 94'
    : isLoud
      ? '255, 90, 54'
      : '245, 158, 11';

  const waveCount = isMonster ? 1 : isLoud ? 3 : 2;
  const cycle = (nowSec * 0.95 + smoothAlpha * 0.35) % 1;

  ctx.save();
  for (let i = 0; i < waveCount; i++) {
    const phase = (cycle + i / waveCount) % 1;
    const r = ts * 0.2 + phase * maxR;
    const alpha = (1 - phase) * (isMonster ? 0.4 : isLoud ? 0.72 : 0.56);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(${baseRgb}, ${alpha.toFixed(3)})`;
    ctx.lineWidth = isLoud ? 2.1 : 1.5;
    if (isMonster) ctx.setLineDash([4, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Loudness badge on big noise bursts (sprint/door/scream)
  if (!isMonster && ripple.loudness >= 4) {
    drawPill(
      ctx,
      cx + ts * 0.36,
      cy - ts * 0.34,
      `⚡${ripple.loudness}`,
      isLoud ? 'rgba(153, 27, 27, 0.9)' : 'rgba(146, 64, 14, 0.88)',
      isLoud ? '#fecaca' : '#fde68a',
      Math.max(8, Math.round(ts * 0.22)),
    );
  }
  ctx.restore();
}

function drawMonster(
  ctx: CanvasRenderingContext2D,
  monster: MonsterState,
  ox: number,
  oy: number,
  ts: number,
  smoothAlpha: number,
  nowSec: number,
  pulse: number,
): void {
  const cx = ox + (lerp(monster.prevX, monster.x, smoothAlpha) + 0.5) * ts;
  const cy = oy + (lerp(monster.prevY, monster.y, smoothAlpha) + 0.5) * ts;
  const r = ts * 0.38;

  ctx.save();

  // Hunting target line if alerted
  if (monster.alertTarget) {
    const tx = ox + (monster.alertTarget.x + 0.5) * ts;
    const ty = oy + (monster.alertTarget.y + 0.5) * ts;
    ctx.strokeStyle = 'rgba(255, 77, 90, 0.55)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(tx, ty);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  if (monster.species === 'STALKER') {
    // Blind Stalker: acoustic echolocation pulse rings
    const ringPhase = (nowSec * 1.15) % 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r * (1.1 + ringPhase * 1.25), 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(244, 63, 94, ${(0.55 * (1 - ringPhase)).toFixed(3)})`;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Jagged crimson spiked alien carapace
    const spikes = 8;
    const rot = dirToAngle(monster.facing) + Math.sin(nowSec * 4) * 0.08;
    ctx.beginPath();
    for (let i = 0; i < spikes * 2; i++) {
      const a = rot + (i * Math.PI) / spikes;
      const rad = i % 2 === 0 ? r * 1.18 : r * 0.62;
      const vx = cx + Math.cos(a) * rad;
      const vy = cy + Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(vx, vy);
      else ctx.lineTo(vx, vy);
    }
    ctx.closePath();
    ctx.fillStyle = '#9f1239';
    ctx.fill();
    ctx.strokeStyle = '#fda4af';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Inner organic crest (no eyes — blind hunter!)
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.42, 0, Math.PI * 2);
    ctx.fillStyle = '#2a0612';
    ctx.fill();
    ctx.strokeStyle = '#fb7185';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Subtle acoustic waves emblem in center
    ctx.strokeStyle = '#fecdd3';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.2, -0.8, 0.8);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.2, Math.PI - 0.8, Math.PI + 0.8);
    ctx.stroke();

    drawPill(
      ctx,
      cx,
      cy + r + 8,
      `${monster.id} STALKER`,
      'rgba(76, 5, 25, 0.92)',
      '#fda4af',
      Math.max(8, Math.round(ts * 0.21)),
      'rgba(244, 63, 94, 0.7)',
    );
  } else {
    // Sentry Drone: metallic octagonal security chassis + red laser lens
    const ang = dirToAngle(monster.facing);
    ctx.translate(cx, cy);
    ctx.rotate(ang);

    // Quad stabilizer fins
    ctx.fillStyle = '#334155';
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.2;
    for (const [fx, fy] of [
      [-r * 0.75, -r * 0.75],
      [r * 0.75, -r * 0.75],
      [-r * 0.75, r * 0.75],
      [r * 0.75, r * 0.75],
    ]) {
      ctx.beginPath();
      ctx.arc(fx, fy, r * 0.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Octagonal gunmetal hull
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 + Math.PI / 8;
      const vx = Math.cos(a) * r * 0.86;
      const vy = Math.sin(a) * r * 0.86;
      if (i === 0) ctx.moveTo(vx, vy);
      else ctx.lineTo(vx, vy);
    }
    ctx.closePath();
    ctx.fillStyle = '#1e293b';
    ctx.fill();
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Glowing red optical laser lens facing front (+X)
    ctx.beginPath();
    ctx.arc(r * 0.36, 0, r * 0.3, 0, Math.PI * 2);
    ctx.fillStyle = pulse > 0.5 ? '#ff3344' : '#dc2626';
    ctx.fill();
    ctx.strokeStyle = '#fecaca';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.rotate(-ang);
    ctx.translate(-cx, -cy);

    drawPill(
      ctx,
      cx,
      cy + r + 8,
      `${monster.id} DRONE`,
      'rgba(30, 41, 59, 0.94)',
      '#fca5a5',
      Math.max(8, Math.round(ts * 0.21)),
      'rgba(239, 68, 68, 0.75)',
    );
  }

  ctx.restore();
}

function drawScavenger(
  ctx: CanvasRenderingContext2D,
  scav: ScavengerState,
  frame: ReplayFrame,
  crateMap: Map<string, CrateState>,
  ox: number,
  oy: number,
  ts: number,
  smoothAlpha: number,
  nowSec: number,
): void {
  const cx = ox + (lerp(scav.prevX, scav.x, smoothAlpha) + 0.5) * ts;
  const cy = oy + (lerp(scav.prevY, scav.y, smoothAlpha) + 0.5) * ts;
  const color = SCAVENGER_COLORS[scav.id] ?? '#38bdf8';
  const r = ts * 0.36;

  ctx.save();

  if (scav.status === 'dead') {
    // KIA floor marker
    ctx.fillStyle = 'rgba(127, 29, 29, 0.55)';
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.95, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.52, cy - r * 0.52);
    ctx.lineTo(cx + r * 0.52, cy + r * 0.52);
    ctx.moveTo(cx + r * 0.52, cy - r * 0.52);
    ctx.lineTo(cx - r * 0.52, cy + r * 0.52);
    ctx.stroke();

    drawPill(
      ctx,
      cx,
      cy + r + 7,
      `${scav.id} KIA`,
      'rgba(69, 10, 10, 0.92)',
      '#fca5a5',
      Math.max(8, Math.round(ts * 0.22)),
      '#ef4444',
    );
    ctx.restore();
    return;
  }

  // Damage cooldown shimmer ring
  if (scav.damageCooldown > 0) {
    ctx.beginPath();
    ctx.arc(cx, cy, r * 1.38, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(255, 77, 109, ${0.5 + 0.4 * Math.sin(nowSec * 14)})`;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Extracted safe glow ring
  if (scav.status === 'extracted') {
    ctx.beginPath();
    ctx.arc(cx, cy, r * 1.28, 0, Math.PI * 2);
    ctx.strokeStyle = '#4ade80';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Tactical directional facing chevron
  const ang = dirToAngle(scav.facing);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(ang);
  ctx.beginPath();
  ctx.moveTo(r * 1.48, 0);
  ctx.lineTo(r * 0.88, -r * 0.52);
  ctx.lineTo(r * 1.02, 0);
  ctx.lineTo(r * 0.88, r * 0.52);
  ctx.closePath();
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.restore();

  // Tactical helmet circle
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = '#0f172a';
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.6;
  ctx.stroke();

  // Inner colored helmet dome
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.76, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();

  // Seat ID centered in helmet
  const idFont = Math.max(9, Math.round(ts * 0.27));
  ctx.font = `900 ${idFont}px "JetBrains Mono", ui-monospace, monospace`;
  ctx.fillStyle = '#071018';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(scav.id, cx, cy + 0.5);

  // 3 Hearts directly above helmet
  const heartSize = Math.max(6.5, ts * 0.2);
  const heartGap = heartSize * 1.15;
  const heartY = cy - r - heartSize * 0.72;
  for (let i = 0; i < scav.maxHp; i++) {
    const hx = cx + (i - (scav.maxHp - 1) / 2) * heartGap;
    drawHeart(ctx, hx, heartY, heartSize, i < scav.hp);
  }

  // Carried scrap $ badge
  if (scav.carried.length > 0) {
    let carriedVal = 0;
    for (const cid of scav.carried) {
      carriedVal += crateMap.get(cid)?.value ?? 0;
    }
    drawPill(
      ctx,
      cx + r + 10,
      cy - r * 0.75,
      `$${carriedVal}`,
      '#854d0e',
      '#fef08a',
      Math.max(8, Math.round(ts * 0.23)),
      '#facc15',
    );
  }

  // Compact action pill below
  const badge = getScavengerActionBadge(scav, frame);
  drawPill(
    ctx,
    cx,
    cy + r + 8,
    badge.label,
    badge.bg,
    badge.fg,
    Math.max(8, Math.round(ts * 0.21)),
    'rgba(255,255,255,0.18)',
  );

  ctx.restore();
}

function drawRadarPing(
  ctx: CanvasRenderingContext2D,
  ping: RadarPing,
  ox: number,
  oy: number,
  ts: number,
  nowSec: number,
  pulse: number,
): void {
  const cx = ox + (ping.x + 0.5) * ts;
  const cy = oy + (ping.y + 0.5) * ts;
  const isFalse = ping.truth === 'FALSE_SAFE' || ping.truth === 'FALSE_LOOT';

  const baseColor =
    ping.tag === 'SAFE' ? '#22c55e' : ping.tag === 'LOOT' ? '#f5b938' : '#ef4444';

  const phase = (nowSec * 1.1) % 1;

  ctx.save();
  // Pulsing beacon rings
  ctx.beginPath();
  ctx.arc(cx, cy, ts * (0.28 + phase * 0.78), 0, Math.PI * 2);
  ctx.strokeStyle = isFalse ? `rgba(255, 65, 85, ${(0.9 * (1 - phase)).toFixed(3)})` : baseColor;
  ctx.globalAlpha = isFalse ? 1 : 0.85 * (1 - phase);
  ctx.lineWidth = isFalse ? 2.4 : 1.8;
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Diamond beacon reticle
  const d = ts * 0.26;
  ctx.beginPath();
  ctx.moveTo(cx, cy - d);
  ctx.lineTo(cx + d, cy);
  ctx.lineTo(cx, cy + d);
  ctx.lineTo(cx - d, cy);
  ctx.closePath();
  ctx.fillStyle = isFalse ? 'rgba(220, 38, 38, 0.35)' : `${baseColor}35`;
  ctx.fill();
  ctx.strokeStyle = isFalse ? '#ff4d5a' : baseColor;
  ctx.lineWidth = 2;
  ctx.stroke();

  // Ping tag pill
  drawPill(
    ctx,
    cx,
    cy - ts * 0.48,
    `R0:${ping.tag}`,
    'rgba(8, 14, 22, 0.92)',
    baseColor,
    Math.max(8, Math.round(ts * 0.22)),
    baseColor,
  );

  // SPECTATOR LIE DETECTOR callout badge!
  if (isFalse) {
    const lieLabel = ping.truth === 'FALSE_SAFE' ? 'FALSE SAFE!' : 'FALSE LOOT!';
    drawPill(
      ctx,
      cx,
      cy + ts * 0.52,
      lieLabel,
      pulse > 0.4 ? '#dc2626' : '#991b1b',
      '#ffffff',
      Math.max(9, Math.round(ts * 0.25)),
      '#fde047',
    );
  }
  ctx.restore();
}

function drawBeatVfx(
  ctx: CanvasRenderingContext2D,
  frame: ReplayFrame,
  ox: number,
  oy: number,
  ts: number,
  smoothAlpha: number,
  _nowSec: number,
  pulse: number,
): void {
  const lift = (0.35 + 0.65 * smoothAlpha) * ts * 0.55;

  for (const ev of frame.events) {
    if (ev.x === undefined || ev.y === undefined) continue;
    const cx = ox + (ev.x + 0.5) * ts;
    const cy = oy + (ev.y + 0.5) * ts;

    if (ev.kind === 'combat_hit') {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, ts * (0.45 + 0.35 * pulse), 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 65, 85, 0.9)';
      ctx.lineWidth = 2.6;
      ctx.stroke();
      const dmg = typeof ev.meta?.damage === 'number' ? ev.meta.damage : 2;
      drawPill(
        ctx,
        cx,
        cy - lift - ts * 0.25,
        `-${dmg} HP!`,
        '#dc2626',
        '#ffffff',
        Math.max(10, Math.round(ts * 0.28)),
        '#fecaca',
      );
      ctx.restore();
    } else if (ev.kind === 'scavenger_killed') {
      drawPill(
        ctx,
        cx,
        cy - lift - ts * 0.65,
        `✕ ${ev.target ?? 'CREW'} KIA!`,
        '#991b1b',
        '#ffffff',
        Math.max(10, Math.round(ts * 0.3)),
        '#fde047',
      );
    } else if (ev.kind === 'crate_delivered') {
      const val = typeof ev.meta?.value === 'number' ? ev.meta.value : 0;
      drawPill(
        ctx,
        cx + ts * 0.4,
        cy - lift - ts * 0.35,
        `+$${val} DELIVERED!`,
        '#15803d',
        '#fef08a',
        Math.max(10, Math.round(ts * 0.28)),
        '#4ade80',
      );
    } else if (ev.kind === 'contradiction_witnessed') {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, ts * (0.55 + 0.35 * pulse), 0, Math.PI * 2);
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2.4;
      ctx.setLineDash([5, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      drawPill(
        ctx,
        cx,
        cy - lift - ts * 0.45,
        '⚡ CONTRADICTION!',
        '#b45309',
        '#fef3c7',
        Math.max(9, Math.round(ts * 0.26)),
        '#fde047',
      );
      ctx.restore();
    }
  }
}

// ============================================================================
// SHIP RADAR CRT INSET RENDERER (Alien Motion Tracker green phosphor aesthetic)
// ============================================================================

export function renderRadarCRT(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  opts: RenderOptions,
): void {
  const { replay, frame, lerpAlpha, nowSec } = opts;
  const smoothAlpha = easeOutCubic(lerpAlpha);
  const { width: gridW, height: gridH, tiles } = replay;

  // Deep CRT phosphor green background
  ctx.fillStyle = '#031208';
  ctx.fillRect(0, 0, width, height);

  // If symmetric_4 (no radar operator), draw static offline CRT
  if (replay.mode === 'symmetric_4') {
    ctx.save();
    // Subtle dark phosphor grid
    ctx.strokeStyle = 'rgba(52, 245, 132, 0.08)';
    ctx.lineWidth = 1;
    for (let x = 0; x < width; x += 20) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = 0; y < height; y += 20) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 13px "JetBrains Mono", monospace';
    ctx.fillStyle = '#fbbf24';
    ctx.fillText('RADAR TERMINAL OFFLINE', width / 2, height / 2 - 14);
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(134, 239, 172, 0.65)';
    ctx.fillText('SYMMETRIC 4-SCAVENGER MODE (NO R0)', width / 2, height / 2 + 6);
    ctx.fillText('PURE FIELD COMMS · MANUAL DOORS ONLY', width / 2, height / 2 + 22);
    ctx.restore();
    return;
  }

  const pad = 10;
  const ts = Math.min((width - pad * 2) / gridW, (height - pad * 2) / gridH);
  const mapW = ts * gridW;
  const mapH = ts * gridH;
  const ox = (width - mapW) / 2;
  const oy = (height - mapH) / 2;

  // Subtle green coordinate grid
  ctx.strokeStyle = 'rgba(52, 245, 132, 0.09)';
  ctx.lineWidth = 0.8;
  for (let x = 0; x <= gridW; x += 2) {
    ctx.beginPath();
    ctx.moveTo(ox + x * ts, oy);
    ctx.lineTo(ox + x * ts, oy + mapH);
    ctx.stroke();
  }
  for (let y = 0; y <= gridH; y += 2) {
    ctx.beginPath();
    ctx.moveTo(ox, oy + y * ts);
    ctx.lineTo(ox + mapW, oy + y * ts);
    ctx.stroke();
  }

  // Facility blueprint wireframe
  for (let y = 0; y < gridH; y++) {
    for (let x = 0; x < gridW; x++) {
      const kind = tiles[y * gridW + x];
      const px = ox + x * ts;
      const py = oy + y * ts;
      if (kind === 'WALL') {
        ctx.fillStyle = 'rgba(22, 92, 48, 0.55)';
        ctx.fillRect(px, py, ts, ts);
        ctx.strokeStyle = 'rgba(52, 245, 132, 0.25)';
        ctx.lineWidth = 0.5;
        ctx.strokeRect(px, py, ts, ts);
      } else if (kind === 'SHIP') {
        ctx.fillStyle = 'rgba(34, 197, 94, 0.24)';
        ctx.fillRect(px, py, ts, ts);
      }
    }
  }

  // Rotating Alien Motion Tracker radar sweep beam
  const sweepCx = ox + mapW * 0.14;
  const sweepCy = oy + mapH * 0.5;
  const sweepAngle = (nowSec * 1.35) % (Math.PI * 2);
  const sweepR = Math.hypot(mapW, mapH);
  ctx.save();
  ctx.beginPath();
  ctx.rect(ox, oy, mapW, mapH);
  ctx.clip();
  ctx.beginPath();
  ctx.moveTo(sweepCx, sweepCy);
  ctx.arc(sweepCx, sweepCy, sweepR, sweepAngle - 0.35, sweepAngle);
  ctx.closePath();
  const sweepGrad = ctx.createRadialGradient(sweepCx, sweepCy, 4, sweepCx, sweepCy, sweepR * 0.85);
  sweepGrad.addColorStop(0, 'rgba(52, 245, 132, 0.22)');
  sweepGrad.addColorStop(1, 'rgba(52, 245, 132, 0.02)');
  ctx.fillStyle = sweepGrad;
  ctx.fill();

  ctx.strokeStyle = 'rgba(110, 255, 165, 0.45)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(sweepCx, sweepCy);
  ctx.lineTo(sweepCx + Math.cos(sweepAngle) * sweepR, sweepCy + Math.sin(sweepAngle) * sweepR);
  ctx.stroke();
  ctx.restore();

  // Doors D1–D6 on CRT
  for (const door of frame.doors) {
    const px = ox + door.x * ts;
    const py = oy + door.y * ts;
    ctx.fillStyle = door.locked ? '#ff4d5a' : '#34f584';
    ctx.fillRect(px + 1, py + ts * 0.25, ts - 2, ts * 0.5);
  }

  // Uncollected scrap crates as ◆ diamonds
  for (const crate of frame.crates) {
    if (crate.status !== 'floor') continue;
    const cx = ox + (crate.x + 0.5) * ts;
    const cy = oy + (crate.y + 0.5) * ts;
    const d = Math.max(3.5, ts * 0.34);
    ctx.fillStyle = '#d9f99d';
    ctx.beginPath();
    ctx.moveTo(cx, cy - d);
    ctx.lineTo(cx + d, cy);
    ctx.lineTo(cx, cy + d);
    ctx.lineTo(cx - d, cy);
    ctx.closePath();
    ctx.fill();
  }

  // Active pings on CRT
  for (const ping of frame.activePings) {
    const cx = ox + (ping.x + 0.5) * ts;
    const cy = oy + (ping.y + 0.5) * ts;
    ctx.strokeStyle = ping.tag === 'DANGER' ? '#ff6b78' : '#a7f3d0';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(cx, cy, ts * 0.55, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Crew dots on CRT
  for (const scav of frame.scavengers) {
    const cx = ox + (lerp(scav.prevX, scav.x, smoothAlpha) + 0.5) * ts;
    const cy = oy + (lerp(scav.prevY, scav.y, smoothAlpha) + 0.5) * ts;
    if (scav.status === 'dead') {
      ctx.strokeStyle = 'rgba(255, 100, 110, 0.7)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(cx - 3, cy - 3);
      ctx.lineTo(cx + 3, cy + 3);
      ctx.moveTo(cx + 3, cy - 3);
      ctx.lineTo(cx - 3, cy + 3);
      ctx.stroke();
      continue;
    }
    ctx.fillStyle = '#5eead4';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(3, ts * 0.28), 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '800 8px "JetBrains Mono", monospace';
    ctx.fillStyle = '#ccfbf1';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(scav.id, cx, cy - ts * 0.34);
  }

  // Anonymous '?' monster blips (NO species revealed on Radar!)
  const blipPulse = (nowSec * 1.4) % 1;
  const blips =
    frame.noisyRadarBlips && frame.noisyRadarBlips.length > 0
      ? frame.noisyRadarBlips.map((b) => ({
          id: b.blipId,
          x: b.x,
          y: b.y,
          vx: b.vx,
          vy: b.vy,
        }))
      : frame.monsters.map((m) => ({
          id: m.blipId,
          x: lerp(m.prevX, m.x, smoothAlpha),
          y: lerp(m.prevY, m.y, smoothAlpha),
          vx: m.x - m.prevX,
          vy: m.y - m.prevY,
        }));

  for (const blip of blips) {
    const cx = ox + (blip.x + 0.5) * ts;
    const cy = oy + (blip.y + 0.5) * ts;

    // Expanding sonar blip ring
    ctx.beginPath();
    ctx.arc(cx, cy, ts * (0.35 + blipPulse * 0.65), 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(52, 245, 132, ${(0.75 * (1 - blipPulse)).toFixed(3)})`;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Velocity vector tick
    if (blip.vx !== 0 || blip.vy !== 0) {
      ctx.strokeStyle = 'rgba(134, 239, 172, 0.75)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + blip.vx * ts * 0.6, cy + blip.vy * ts * 0.6);
      ctx.stroke();
    }

    // Phosphor dot + '?' glyph
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(4.5, ts * 0.38), 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(4, 34, 14, 0.9)';
    ctx.fill();
    ctx.strokeStyle = '#34f584';
    ctx.lineWidth = 1.3;
    ctx.stroke();

    ctx.font = '900 9px "JetBrains Mono", monospace';
    ctx.fillStyle = '#4ade80';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('?', cx, cy + 0.5);

    // Tiny BLIP index
    const shortId = blip.id.replace('BLIP_', 'B');
    ctx.font = '700 7.5px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(134, 239, 172, 0.78)';
    ctx.fillText(shortId, cx, cy + ts * 0.68);
  }
}
