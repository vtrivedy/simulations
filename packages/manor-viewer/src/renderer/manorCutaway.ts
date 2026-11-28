import { PALETTE } from './palette';
import { evalQuadBezier, getSecretPassageCurve } from './worldLayout';
import { roundRect } from './estateGrounds';
import type { ActiveSabotage, DoorwayDef, RoomGeometry, SecretPassageDef } from '../types';

export interface ManorCutawayOptions {
  rooms: RoomGeometry[];
  doorways: DoorwayDef[];
  secretPassages: SecretPassageDef[];
  timeSec: number;
  godMode: boolean;
  sabotage: ActiveSabotage | null;
  activeBellPulse: number; // 0..1
  highlightedRoomId: string | null;
  activeSecretPassageIds: Set<string>;
}

/**
 * Draw the complete 3-wing architectural Grand Manor cutaway matching manor.v1 topology:
 * stone exterior manor silhouette with recessed cellar wing, thick mahogany walls,
 * 8 hand-illustrated rooms with bespoke furniture/lighting, brass-arched doorways,
 * and God-Mode glowing subterranean secret passages!
 */
export function drawManorCutaway(ctx: CanvasRenderingContext2D, opts: ManorCutawayOptions): void {
  const { rooms, doorways, secretPassages, timeSec, godMode, sabotage, activeBellPulse, highlightedRoomId } =
    opts;
  const lightsOut = sabotage?.type === 'lights_out';
  const boilerActive = sabotage?.type === 'boiler_meltdown';

  // 1. Sculpted Stone & Mahogany Architectural Shell behind all rooms (respects stepped basement silhouette!)
  drawArchitecturalShell(ctx, rooms, lightsOut);

  // 2. Render each room's bespoke architectural flooring & illustrated furnishings
  for (const room of rooms) {
    ctx.save();
    roundRect(ctx, room.x, room.y, room.w, room.h, 4);
    ctx.clip();

    drawRoomInterior(ctx, room, timeSec, lightsOut, boilerActive, activeBellPulse);

    // Architectural inset wall-cast shadow for warm 2.5D depth
    const topShadow = ctx.createLinearGradient(room.x, room.y, room.x, room.y + 18);
    topShadow.addColorStop(0, 'rgba(18, 10, 8, 0.36)');
    topShadow.addColorStop(1, 'rgba(18, 10, 8, 0)');
    ctx.fillStyle = topShadow;
    ctx.fillRect(room.x, room.y, room.w, 18);

    const leftShadow = ctx.createLinearGradient(room.x, room.y, room.x + 14, room.y);
    leftShadow.addColorStop(0, 'rgba(18, 10, 8, 0.24)');
    leftShadow.addColorStop(1, 'rgba(18, 10, 8, 0)');
    ctx.fillStyle = leftShadow;
    ctx.fillRect(room.x, room.y, 14, room.h);

    if (highlightedRoomId === room.id) {
      ctx.strokeStyle = 'rgba(245, 210, 134, 0.85)';
      ctx.lineWidth = 4;
      ctx.strokeRect(room.x + 2, room.y + 2, room.w - 4, room.h - 4);
    }
    ctx.restore();

    // Wainscoting & mahogany interior room molding
    ctx.save();
    ctx.strokeStyle = PALETTE.mahoganyWall;
    ctx.lineWidth = 4.5;
    roundRect(ctx, room.x, room.y, room.w, room.h, 4);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(164, 114, 68, 0.55)';
    ctx.lineWidth = 1.2;
    roundRect(ctx, room.x + 1.5, room.y + 1.5, room.w - 3, room.h - 3, 3);
    ctx.stroke();
    ctx.restore();
  }

  // 3. Open Architectural Doorways with Honey-Oak Bridges & Antique Brass Thresholds
  for (const door of doorways) {
    drawDoorway(ctx, door);
  }

  // 4. God-Mode Secret Passages (glowing dashed golden tunnels under floorboards!)
  if (godMode && secretPassages.length > 0) {
    drawSecretPassages(ctx, rooms, secretPassages, timeSec, opts.activeSecretPassageIds);
  }

  // 5. Crisp Antique Brass & Espresso Room Nameplates
  for (const room of rooms) {
    drawRoomNameplate(
      ctx,
      room,
      boilerActive && Boolean(room.hasBoilerPanel),
      lightsOut && Boolean(room.hasFusePanel)
    );
  }
}

function drawArchitecturalShell(
  ctx: CanvasRenderingContext2D,
  rooms: RoomGeometry[],
  lightsOut: boolean
): void {
  if (rooms.length === 0) return;

  // Compute upper/central main wing footprint and basement wing footprint
  const upperRooms = rooms.filter((r) => r.y < 410);
  const baseRooms = rooms.filter((r) => r.y >= 410);

  ctx.save();
  // Soft deep drop shadow under the entire grand estate
  ctx.shadowColor = 'rgba(4, 7, 15, 0.72)';
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 10;

  ctx.fillStyle = PALETTE.stoneWallOuter;
  if (upperRooms.length > 0) {
    const ux1 = Math.min(...upperRooms.map((r) => r.x)) - 14;
    const uy1 = Math.min(...upperRooms.map((r) => r.y)) - 14;
    const ux2 = Math.max(...upperRooms.map((r) => r.x + r.w)) + 14;
    const uy2 = Math.max(...upperRooms.map((r) => r.y + r.h)) + 14;
    roundRect(ctx, ux1, uy1, ux2 - ux1, uy2 - uy1, 10);
    ctx.fill();
  }

  if (baseRooms.length > 0) {
    const bx1 = Math.min(...baseRooms.map((r) => r.x)) - 14;
    const by1 = Math.min(...baseRooms.map((r) => r.y)) - 22;
    const bx2 = Math.max(...baseRooms.map((r) => r.x + r.w)) + 14;
    const by2 = Math.max(...baseRooms.map((r) => r.y + r.h)) + 14;
    roundRect(ctx, bx1, by1, bx2 - bx1, by2 - by1, 10);
    ctx.fill();
  }
  ctx.restore();

  // Warm stonework rim + mullioned exterior windows along top & sides
  if (upperRooms.length > 0) {
    const ux1 = Math.min(...upperRooms.map((r) => r.x)) - 14;
    const uy1 = Math.min(...upperRooms.map((r) => r.y)) - 14;
    const ux2 = Math.max(...upperRooms.map((r) => r.x + r.w)) + 14;
    const uy2 = Math.max(...upperRooms.map((r) => r.y + r.h)) + 14;

    ctx.save();
    ctx.strokeStyle = PALETTE.stoneWallCap;
    ctx.lineWidth = 2.4;
    roundRect(ctx, ux1 + 2, uy1 + 2, ux2 - ux1 - 4, uy2 - uy1 - 4, 9);
    ctx.stroke();

    // Stone corner quoins
    ctx.fillStyle = '#6c5f55';
    for (const [qx, qy] of [
      [ux1 - 2, uy1 - 2],
      [ux2 - 10, uy1 - 2],
      [ux1 - 2, uy2 - 10],
      [ux2 - 10, uy2 - 10],
    ]) {
      roundRect(ctx, qx, qy, 12, 12, 2);
      ctx.fill();
    }

    // Mullioned exterior windows glowing in candlelight
    ctx.fillStyle = lightsOut ? '#495a74' : '#f8d284';
    for (const wx of [130, 215, 420, 545, 765, 845]) {
      ctx.fillRect(wx, uy1 + 2, 34, 6);
    }
    ctx.restore();
  }

  if (baseRooms.length > 0) {
    const bx1 = Math.min(...baseRooms.map((r) => r.x)) - 14;
    const by1 = Math.min(...baseRooms.map((r) => r.y)) - 10;
    const bx2 = Math.max(...baseRooms.map((r) => r.x + r.w)) + 14;
    const by2 = Math.max(...baseRooms.map((r) => r.y + r.h)) + 14;

    ctx.save();
    ctx.strokeStyle = PALETTE.stoneWallCap;
    ctx.lineWidth = 2.2;
    roundRect(ctx, bx1 + 2, by1 + 2, bx2 - bx1 - 4, by2 - by1 - 4, 8);
    ctx.stroke();

    // Wing divider brass plaque ("BASEMENT WING")
    ctx.fillStyle = '#251a15';
    roundRect(ctx, 472, by1 - 8, 56, 14, 4);
    ctx.fill();
    ctx.strokeStyle = PALETTE.brassGold;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = PALETTE.brassBright;
    ctx.font = '700 7.5px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('VAULT', 500, by1 - 1);
    ctx.restore();
  }
}

function drawRoomInterior(
  ctx: CanvasRenderingContext2D,
  room: RoomGeometry,
  timeSec: number,
  lightsOut: boolean,
  boilerActive: boolean,
  activeBellPulse: number
): void {
  const { id, x, y, w, h } = room;

  if (id === 'grand_foyer') {
    // Honey-oak herringbone parquet floor (#d4b483)
    ctx.fillStyle = PALETTE.foyerParquet;
    ctx.fillRect(x, y, w, h);

    ctx.strokeStyle = 'rgba(138, 97, 50, 0.25)';
    ctx.lineWidth = 1;
    for (let py = y; py < y + h; py += 14) {
      for (let px = x; px < x + w; px += 20) {
        const flip = ((Math.floor((px - x) / 20) + Math.floor((py - y) / 14)) & 1) === 0;
        ctx.beginPath();
        ctx.moveTo(px, flip ? py : py + 14);
        ctx.lineTo(px + 20, flip ? py + 14 : py);
        ctx.stroke();
      }
    }

    // Sweeping Twin Staircase & Crimson Carpet Cross-Runner
    ctx.fillStyle = PALETTE.foyerCarpet;
    ctx.fillRect(x + w * 0.5 - 28, y + 6, 56, h - 12);
    ctx.fillRect(x + 8, y + h * 0.5 - 20, w - 16, 40);
    ctx.strokeStyle = PALETTE.brassGold;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(x + w * 0.5 - 24, y + 10, 48, h - 20);

    // Grand marble steps at north doorway
    for (let s = 0; s < 3; s++) {
      const sy = y + 12 + s * 8;
      ctx.strokeStyle = 'rgba(42, 22, 16, 0.45)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x + w * 0.5 - 40, sy);
      ctx.lineTo(x + w * 0.5 + 40, sy);
      ctx.stroke();
    }

    // Central Ornate Marble Medallion + Gilded Emergency Bell
    const bx = x + w * 0.5;
    const by = y + h * 0.5;
    ctx.fillStyle = '#ebe1cd';
    ctx.beginPath();
    ctx.arc(bx, by, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = PALETTE.brassDark;
    ctx.lineWidth = 2;
    ctx.stroke();

    if (activeBellPulse > 0.02) {
      const ringR = 26 + (1 - activeBellPulse) * 68;
      ctx.strokeStyle = `rgba(245, 206, 114, ${(activeBellPulse * 0.88).toFixed(2)})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(bx, by, ringR, 0, Math.PI * 2);
      ctx.stroke();
    }

    const bellGrad = ctx.createRadialGradient(bx - 4, by - 4, 2, bx, by, 13);
    bellGrad.addColorStop(0, '#fff2be');
    bellGrad.addColorStop(0.55, '#dfa848');
    bellGrad.addColorStop(1, '#84591b');
    ctx.fillStyle = bellGrad;
    ctx.beginPath();
    ctx.arc(bx, by, 12.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#53350d';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.fillStyle = '#fff5cf';
    ctx.beginPath();
    ctx.arc(bx, by, 3.2, 0, Math.PI * 2);
    ctx.fill();

    if (!lightsOut) {
      drawCandlePool(ctx, bx, by, 130, 0.24 + Math.sin(timeSec * 3.1) * 0.02);
    }
    return;
  }

  if (id === 'library') {
    // Mahogany planks + Deep Crimson Oriental Rug (#8b3a3a)
    ctx.fillStyle = PALETTE.libraryFloor;
    ctx.fillRect(x, y, w, h);
    drawPlanks(ctx, x, y, w, h, 14, 'rgba(35, 17, 10, 0.25)');

    const rx = x + 36;
    const ry = y + 36;
    const rw = w - 72;
    const rh = h - 56;
    ctx.fillStyle = PALETTE.libraryCarpet;
    roundRect(ctx, rx, ry, rw, rh, 4);
    ctx.fill();
    ctx.strokeStyle = PALETTE.libraryCarpetTrim;
    ctx.lineWidth = 2;
    ctx.strokeRect(rx + 6, ry + 6, rw - 12, rh - 12);

    // Floor-to-ceiling Mahogany Bookshelves packed with colorful leather spines
    drawBookshelf(ctx, x + 16, y + 8, w - 32, 20, true);
    drawBookshelf(ctx, x + 10, y + 34, 18, h - 50, false);
    drawBookshelf(ctx, x + w - 28, y + 34, 18, h - 50, false);

    // Long Reading Table with Open Folios & Twin Emerald Banker's Lamps
    const tx = x + w * 0.5;
    const ty = y + h * 0.56;
    ctx.fillStyle = '#47281a';
    roundRect(ctx, tx - 56, ty - 20, 112, 40, 6);
    ctx.fill();
    ctx.strokeStyle = '#75462e';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Open parchment folio
    ctx.fillStyle = '#f2e6cb';
    ctx.fillRect(tx - 12, ty - 9, 24, 16);
    ctx.strokeStyle = '#9c8660';
    ctx.beginPath();
    ctx.moveTo(tx, ty - 9);
    ctx.lineTo(tx, ty + 7);
    ctx.stroke();

    // Twin emerald banker's lamps
    for (const lx of [tx - 38, tx + 26]) {
      ctx.fillStyle = '#2d845c';
      roundRect(ctx, lx, ty - 6, 13, 10, 3);
      ctx.fill();
      if (!lightsOut) {
        drawCandlePool(ctx, lx + 6, ty, 74, 0.22);
      }
    }
    return;
  }

  if (id === 'conservatory') {
    // Moonlit Emerald Glasshouse checkerboard ivory/emerald tiles (#4f8a6e)
    const tile = 20;
    for (let ty = y; ty < y + h; ty += tile) {
      for (let tx = x; tx < x + w; tx += tile) {
        const even = ((Math.floor((tx - x) / tile) + Math.floor((ty - y) / tile)) & 1) === 0;
        ctx.fillStyle = even ? '#cfd9c6' : '#588c72';
        ctx.fillRect(tx, ty, tile, tile);
      }
    }

    // Lush botanical palms & orchids
    drawBotanicalCluster(ctx, x + 32, y + 40, 20);
    drawBotanicalCluster(ctx, x + w - 32, y + 38, 22);
    drawBotanicalCluster(ctx, x + w - 34, y + h - 30, 19);
    drawBotanicalCluster(ctx, x + 34, y + h - 28, 17);

    // Central octagonal glasshouse planter
    const cx = x + w * 0.5;
    const cy = y + h * 0.54;
    ctx.fillStyle = '#315946';
    ctx.beginPath();
    ctx.arc(cx, cy, 26, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#e5eadb';
    ctx.lineWidth = 2.2;
    ctx.stroke();
    drawBotanicalCluster(ctx, cx, cy, 20);

    // Victorian wrought-iron glass skylight mullions
    ctx.save();
    ctx.fillStyle = lightsOut ? 'rgba(26, 48, 64, 0.16)' : 'rgba(176, 234, 214, 0.15)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(30, 62, 48, 0.36)';
    ctx.lineWidth = 1.5;
    for (let gx = x + 44; gx < x + w; gx += 44) {
      ctx.beginPath();
      ctx.moveTo(gx, y);
      ctx.lineTo(gx, y + h);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(x, y + h * 0.5);
    ctx.lineTo(x + w, y + h * 0.5);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (id === 'kitchen') {
    // Warm slate & terracotta-stone checkerboard tiles
    const tile = 20;
    for (let ty = y; ty < y + h; ty += tile) {
      for (let tx = x; tx < x + w; tx += tile) {
        const even = ((Math.floor((tx - x) / tile) + Math.floor((ty - y) / tile)) & 1) === 0;
        ctx.fillStyle = even ? '#a89985' : '#655c54';
        ctx.fillRect(tx, ty, tile, tile);
      }
    }

    // Gleaming Copper Hearth Range along East wall
    ctx.fillStyle = '#3a302a';
    roundRect(ctx, x + w - 42, y + 36, 32, 92, 5);
    ctx.fill();
    ctx.fillStyle = PALETTE.kitchenCopper;
    roundRect(ctx, x + w - 38, y + 42, 24, 80, 4);
    ctx.fill();
    for (let b = 0; b < 3; b++) {
      const by = y + 56 + b * 24;
      ctx.fillStyle = lightsOut ? '#593322' : '#ff9944';
      ctx.beginPath();
      ctx.arc(x + w - 26, by, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#2b1f1a';
      ctx.beginPath();
      ctx.arc(x + w - 26, by, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Butcher-block prep island with copper pot
    const ix = x + w * 0.44;
    const iy = y + h * 0.56;
    ctx.fillStyle = '#cda36e';
    roundRect(ctx, ix - 36, iy - 28, 72, 56, 6);
    ctx.fill();
    ctx.strokeStyle = '#6f4b28';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = PALETTE.kitchenCopper;
    ctx.beginPath();
    ctx.arc(ix + 12, iy - 6, 9.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = PALETTE.kitchenCopperShine;
    ctx.beginPath();
    ctx.arc(ix + 9, iy - 9, 3.2, 0, Math.PI * 2);
    ctx.fill();

    // Animated rising steam wisps
    for (let s = 0; s < 3; s++) {
      const phase = (timeSec * 0.65 + s * 0.33) % 1;
      const sx = x + w - 26 + Math.sin(timeSec * 2 + s) * 4;
      const sy = y + 58 - phase * 18;
      ctx.fillStyle = `rgba(245, 236, 220, ${((1 - phase) * 0.28).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, 3.5 + phase * 5.5, 0, Math.PI * 2);
      ctx.fill();
    }

    if (!lightsOut) {
      drawCandlePool(ctx, x + w - 38, y + 84, 86, 0.24);
    }
    return;
  }

  if (id === 'dining_hall') {
    // Warm walnut floorboards + burgundy banquet rug
    ctx.fillStyle = PALETTE.diningFloor;
    ctx.fillRect(x, y, w, h);
    drawPlanks(ctx, x, y, w, h, 14, 'rgba(54, 33, 18, 0.24)');

    ctx.fillStyle = '#7b2f34';
    roundRect(ctx, x + 22, y + 34, w - 44, h - 54, 5);
    ctx.fill();
    ctx.strokeStyle = '#cfa052';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + 28, y + 40, w - 56, h - 66);

    // Long Mahogany Banquet Table with Ivory Lace & Brass Candelabras
    const tx = x + 46;
    const ty = y + 58;
    const tw = w - 92;
    const th = h - 100;

    ctx.fillStyle = '#532127';
    for (let cx = tx + 16; cx <= tx + tw - 14; cx += 30) {
      roundRect(ctx, cx - 8, ty - 13, 16, 10, 3);
      ctx.fill();
      roundRect(ctx, cx - 8, ty + th + 3, 16, 10, 3);
      ctx.fill();
    }

    ctx.fillStyle = '#4f2c1b';
    roundRect(ctx, tx, ty, tw, th, 7);
    ctx.fill();
    ctx.strokeStyle = '#7e4d30';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.fillStyle = PALETTE.diningCloth;
    roundRect(ctx, tx + 10, ty + 11, tw - 20, th - 22, 4);
    ctx.fill();

    const cy = ty + th * 0.5;
    for (const cx of [tx + tw * 0.3, tx + tw * 0.7]) {
      ctx.fillStyle = PALETTE.brassGold;
      ctx.beginPath();
      ctx.arc(cx, cy, 7.5, 0, Math.PI * 2);
      ctx.fill();
      if (!lightsOut) {
        drawCandlePool(ctx, cx, cy, 82, 0.23 + Math.sin(timeSec * 5 + cx) * 0.03);
        ctx.fillStyle = '#fff0b2';
        ctx.beginPath();
        ctx.arc(cx, cy, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    return;
  }

  if (id === 'study') {
    // Cozy fireplace Study: walnut floor, emerald rug, roaring hearth & antique brass globe
    ctx.fillStyle = PALETTE.studyFloor;
    ctx.fillRect(x, y, w, h);
    drawPlanks(ctx, x, y, w, h, 13, 'rgba(34, 19, 10, 0.24)');

    ctx.fillStyle = PALETTE.studyRug;
    roundRect(ctx, x + 28, y + 36, w - 56, h - 54, 5);
    ctx.fill();
    ctx.strokeStyle = '#c59d52';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(x + 33, y + 41, w - 66, h - 64);

    // Stone Hearth Fireplace on West wall
    const fx = x + 10;
    const fy = y + 46;
    ctx.fillStyle = '#5c534d';
    roundRect(ctx, fx, fy, 22, 54, 3);
    ctx.fill();
    const firePulse = 0.75 + Math.sin(timeSec * 7.5) * 0.25;
    ctx.fillStyle = lightsOut ? '#8e3b18' : `rgba(255, 148, 52, ${firePulse.toFixed(2)})`;
    ctx.beginPath();
    ctx.ellipse(fx + 16, fy + 27, 6, 15, 0, 0, Math.PI * 2);
    ctx.fill();

    // Executive writing desk + antique globe
    ctx.fillStyle = '#47281a';
    roundRect(ctx, x + w - 92, y + h - 54, 68, 32, 4);
    ctx.fill();
    ctx.fillStyle = '#3f7667';
    ctx.beginPath();
    ctx.arc(x + w - 36, y + h - 38, 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = PALETTE.brassGold;
    ctx.lineWidth = 1.3;
    ctx.stroke();

    if (!lightsOut) {
      drawCandlePool(ctx, fx + 24, fy + 27, 94, 0.28 + Math.sin(timeSec * 6.5) * 0.03);
    }
    return;
  }

  if (id === 'clockwork_room') {
    // Brass-gear Clockwork Room: riveted bronze floor, meshed spinning brass gears,
    // Door-Log Console with live parchment ticker, and Fuse + Boiler Valve A Panel!
    ctx.fillStyle = PALETTE.clockworkFloor;
    ctx.fillRect(x, y, w, h);

    ctx.strokeStyle = PALETTE.clockworkFloorGrid;
    ctx.lineWidth = 1.2;
    for (let gx = x + 24; gx < x + w; gx += 24) {
      ctx.beginPath();
      ctx.moveTo(gx, y);
      ctx.lineTo(gx, y + h);
      ctx.stroke();
    }
    for (let gy = y + 24; gy < y + h; gy += 24) {
      ctx.beginPath();
      ctx.moveTo(x, gy);
      ctx.lineTo(x + w, gy);
      ctx.stroke();
    }

    const gearSpeed = boilerActive ? 2.4 : lightsOut ? 0.14 : 0.65;
    drawBrassGear(ctx, x + w * 0.42, y + h * 0.56, 32, 12, timeSec * gearSpeed);
    drawBrassGear(ctx, x + w * 0.25, y + h * 0.46, 21, 9, -timeSec * gearSpeed * 1.33 + 0.3);
    drawBrassGear(ctx, x + w * 0.57, y + h * 0.44, 18, 8, -timeSec * gearSpeed * 1.5);

    // Clockwork Door-Log Console (East side)
    const cx = x + w - 84;
    const cy = y + 30;
    ctx.fillStyle = '#33241b';
    roundRect(ctx, cx, cy, 68, 42, 4);
    ctx.fill();
    ctx.strokeStyle = PALETTE.brassGold;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.fillStyle = lightsOut ? '#3d2a1c' : '#2c6452';
    ctx.fillRect(cx + 6, cy + 7, 28, 28);
    // Ticker tape parchment scroll
    ctx.fillStyle = '#f3e5c5';
    ctx.fillRect(cx + 40, cy + 7, 22, 28);
    ctx.strokeStyle = '#6f5534';
    ctx.lineWidth = 1;
    for (let l = 0; l < 5; l++) {
      ctx.beginPath();
      ctx.moveTo(cx + 43, cy + 12 + l * 4.5);
      ctx.lineTo(cx + 59, cy + 12 + l * 4.5);
      ctx.stroke();
    }

    // Fuse Box + Boiler Valve A Panel (South-East)
    const px = x + w - 84;
    const py = y + h - 52;
    ctx.fillStyle = '#3d2c22';
    roundRect(ctx, px, py, 68, 36, 4);
    ctx.fill();
    ctx.strokeStyle = boilerActive || lightsOut ? '#ff6452' : PALETTE.brassGold;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Brass valve wheel
    ctx.strokeStyle = boilerActive ? '#ff7c61' : PALETTE.brassBright;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(px + 50, py + 18, 10, 0, Math.PI * 2);
    ctx.stroke();

    if (lightsOut) {
      const sparkAlpha = 0.45 + 0.55 * Math.abs(Math.sin(timeSec * 12));
      ctx.strokeStyle = `rgba(255, 224, 118, ${sparkAlpha.toFixed(2)})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px + 14, py + 10);
      ctx.lineTo(px + 26, py + 17);
      ctx.lineTo(px + 18, py + 28);
      ctx.stroke();
    }
    if (boilerActive) {
      drawEmergencyGlow(ctx, px + 40, py + 16, 95, timeSec);
    } else if (!lightsOut) {
      drawCandlePool(ctx, x + w * 0.5, y + h * 0.52, 110, 0.2);
    }
    return;
  }

  if (id === 'cellar_vault') {
    // Mossy Cobble Cellar Vault with Oak Casks & Boiler Valve B Tank
    ctx.fillStyle = PALETTE.cellarCobble;
    ctx.fillRect(x, y, w, h);

    for (let cy = y; cy < y + h; cy += 15) {
      const shift = (Math.floor((cy - y) / 15) % 2) * 11;
      for (let cx = x - shift; cx < x + w; cx += 22) {
        ctx.fillStyle = (cx + cy) % 3 === 0 ? '#5c5f65' : '#4b4e54';
        roundRect(ctx, cx + 1, cy + 1, 19, 12, 3);
        ctx.fill();
      }
    }

    // Subtle stone moss
    ctx.fillStyle = 'rgba(61, 88, 70, 0.36)';
    ctx.beginPath();
    ctx.arc(x + 32, y + h - 22, 18, 0, Math.PI * 2);
    ctx.arc(x + w - 34, y + 32, 15, 0, Math.PI * 2);
    ctx.fill();

    // Row of Oak Wine Casks along West/South wall
    for (let b = 0; b < 4; b++) {
      const bx = x + 32 + b * 36;
      const by = y + h - 26;
      ctx.fillStyle = PALETTE.cellarBarrel;
      ctx.beginPath();
      ctx.arc(bx, by, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#3c2516';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.strokeStyle = '#91949a';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(bx, by, 9, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Heavy Cast-Iron Boiler Tank & Valve B (East side of Cellar)
    const btx = x + w - 58;
    const bty = y + h * 0.56;
    ctx.fillStyle = '#5c3c29';
    ctx.beginPath();
    ctx.arc(btx, bty, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = boilerActive ? '#ff5f40' : PALETTE.brassGold;
    ctx.lineWidth = 2.6;
    ctx.stroke();

    ctx.fillStyle = '#f4ebd4';
    ctx.beginPath();
    ctx.arc(btx, bty, 9.5, 0, Math.PI * 2);
    ctx.fill();
    const needleA = boilerActive ? -0.2 + Math.sin(timeSec * 16) * 0.25 : -1.8;
    ctx.strokeStyle = '#b92b27';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(btx, bty);
    ctx.lineTo(btx + Math.cos(needleA) * 7.5, bty + Math.sin(needleA) * 7.5);
    ctx.stroke();

    if (boilerActive) {
      drawEmergencyGlow(ctx, btx, bty, 96, timeSec);
    } else if (!lightsOut) {
      drawCandlePool(ctx, x + w * 0.5, y + h * 0.52, 92, 0.17);
    }
    return;
  }

  ctx.fillStyle = '#9d7c58';
  ctx.fillRect(x, y, w, h);
  drawPlanks(ctx, x, y, w, h, 16, 'rgba(40, 24, 14, 0.22)');
}

function drawDoorway(ctx: CanvasRenderingContext2D, door: DoorwayDef): void {
  ctx.save();
  if (door.orientation === 'vertical') {
    // Connects left & right rooms across the 20px wall corridor
    ctx.fillStyle = '#c8a675';
    ctx.fillRect(door.x - 13, door.y - 18, 26, 36);
    ctx.strokeStyle = PALETTE.brassGold;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(door.x, door.y - 16);
    ctx.lineTo(door.x, door.y + 16);
    ctx.stroke();
    // Mahogany door jambs
    ctx.fillStyle = '#2d1a13';
    ctx.fillRect(door.x - 13, door.y - 21, 26, 4);
    ctx.fillRect(door.x - 13, door.y + 17, 26, 4);
  } else {
    // Connects north & south rooms across the 20px wall corridor
    ctx.fillStyle = '#c8a675';
    ctx.fillRect(door.x - 20, door.y - 13, 40, 26);
    ctx.strokeStyle = PALETTE.brassGold;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(door.x - 18, door.y);
    ctx.lineTo(door.x + 18, door.y);
    ctx.stroke();
    ctx.fillStyle = '#2d1a13';
    ctx.fillRect(door.x - 23, door.y - 13, 4, 26);
    ctx.fillRect(door.x + 19, door.y - 13, 4, 26);
  }
  ctx.restore();
}

function drawSecretPassages(
  ctx: CanvasRenderingContext2D,
  rooms: RoomGeometry[],
  passages: SecretPassageDef[],
  timeSec: number,
  activeIds: Set<string>
): void {
  const byId = new Map(rooms.map((r) => [r.id, r]));

  ctx.save();
  for (let i = 0; i < passages.length; i++) {
    const sp = passages[i];
    const rA = byId.get(sp.from);
    const rB = byId.get(sp.to);
    if (!rA || !rB) continue;

    const curve = getSecretPassageCurve(rA, rB, i, sp.waypoints);
    const isHot =
      activeIds.has(sp.id) ||
      activeIds.has(`${sp.from}::${sp.to}`) ||
      activeIds.has(`${sp.to}::${sp.from}`);

    ctx.save();
    ctx.strokeStyle = isHot ? 'rgba(255, 208, 102, 0.58)' : 'rgba(242, 195, 107, 0.24)';
    ctx.lineWidth = isHot ? 11 : 6.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(curve.x0, curve.y0);
    ctx.quadraticCurveTo(curve.cx, curve.cy, curve.x1, curve.y1);
    ctx.stroke();

    ctx.strokeStyle = isHot ? '#ffe494' : PALETTE.secretPassageGold;
    ctx.lineWidth = isHot ? 2.8 : 2;
    ctx.setLineDash([7, 6]);
    ctx.lineDashOffset = -timeSec * (isHot ? 38 : 14);
    ctx.beginPath();
    ctx.moveTo(curve.x0, curve.y0);
    ctx.quadraticCurveTo(curve.cx, curve.cy, curve.x1, curve.y1);
    ctx.stroke();
    ctx.setLineDash([]);

    if (isHot) {
      const t = (timeSec * 0.9) % 1;
      const pt = evalQuadBezier(curve, t);
      ctx.fillStyle = '#fff5cc';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Secret trapdoor medallions at both ends
    for (const end of [
      { x: curve.x0, y: curve.y0 },
      { x: curve.x1, y: curve.y1 },
    ]) {
      ctx.fillStyle = isHot ? '#6d241c' : '#2f2017';
      ctx.beginPath();
      ctx.arc(end.x, end.y, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = isHot ? '#ffe494' : PALETTE.secretPassageGold;
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.fillStyle = PALETTE.secretPassageGold;
      ctx.beginPath();
      ctx.arc(end.x, end.y, 2.7, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  ctx.restore();
}

function drawRoomNameplate(
  ctx: CanvasRenderingContext2D,
  room: RoomGeometry,
  boilerWarn: boolean,
  fuseWarn: boolean
): void {
  ctx.save();
  ctx.font = '600 10.5px Georgia, "Times New Roman", serif';
  const label = room.name.toUpperCase();
  const suffix = boilerWarn ? ' ⚠ BOILER' : fuseWarn ? ' ⚡ FUSE' : '';
  const text = label + suffix;
  const metrics = ctx.measureText(text);
  const pw = metrics.width + 16;
  const ph = 18;
  const px = room.x + 10;
  const py = room.y + 8;

  ctx.fillStyle = boilerWarn || fuseWarn ? 'rgba(130, 31, 27, 0.94)' : 'rgba(31, 21, 16, 0.86)';
  roundRect(ctx, px, py, pw, ph, 4);
  ctx.fill();
  ctx.strokeStyle = boilerWarn || fuseWarn ? '#ff8b73' : 'rgba(216, 171, 91, 0.65)';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = boilerWarn || fuseWarn ? '#fff1d6' : '#f3e5c7';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, px + 8, py + ph * 0.5 + 0.5);
  ctx.restore();
}

function drawPlanks(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  step: number,
  color: string
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  for (let py = y + step; py < y + h; py += step) {
    ctx.beginPath();
    ctx.moveTo(x, py);
    ctx.lineTo(x + w, py);
    ctx.stroke();
  }
}

function drawBookshelf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  horizontal: boolean
): void {
  ctx.save();
  ctx.fillStyle = PALETTE.libraryShelf;
  roundRect(ctx, x, y, w, h, 3);
  ctx.fill();
  const spineColors = ['#9c3333', '#2e5d4c', '#33537d', '#c5923e', '#6f3e78', '#b05d33'];
  if (horizontal) {
    for (let bx = x + 4, idx = 0; bx < x + w - 8; bx += 7, idx++) {
      ctx.fillStyle = spineColors[idx % spineColors.length];
      ctx.fillRect(bx, y + 4, 5, h - 8);
    }
  } else {
    for (let by = y + 4, idx = 0; by < y + h - 8; by += 7, idx++) {
      ctx.fillStyle = spineColors[idx % spineColors.length];
      ctx.fillRect(x + 4, by, w - 8, 5);
    }
  }
  ctx.restore();
}

function drawBotanicalCluster(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.save();
  ctx.fillStyle = '#244b3a';
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    ctx.fillStyle = k % 2 === 0 ? '#377358' : '#4a8e6c';
    ctx.beginPath();
    ctx.ellipse(
      x + Math.cos(a) * r * 0.45,
      y + Math.sin(a) * r * 0.45,
      r * 0.44,
      r * 0.22,
      a,
      0,
      Math.PI * 2
    );
    ctx.fill();
  }
  ctx.fillStyle = '#85c49b';
  ctx.beginPath();
  ctx.arc(x, y, r * 0.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawBrassGear(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  teeth: number,
  angle: number
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);

  ctx.fillStyle = 'rgba(207, 161, 78, 0.36)';
  ctx.strokeStyle = PALETTE.clockworkBrass;
  ctx.lineWidth = 1.8;

  ctx.beginPath();
  for (let i = 0; i < teeth * 2; i++) {
    const a = (i / (teeth * 2)) * Math.PI * 2;
    const r = i % 2 === 0 ? radius : radius - 5;
    const px = Math.cos(a) * r;
    const py = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#4f463c';
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.42, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = PALETTE.brassBright;
  ctx.beginPath();
  ctx.arc(0, 0, 4.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawCandlePool(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  alpha: number
): void {
  const g = ctx.createRadialGradient(x, y, 4, x, y, radius);
  g.addColorStop(0, `rgba(255, 220, 146, ${alpha.toFixed(3)})`);
  g.addColorStop(0.6, `rgba(255, 190, 96, ${(alpha * 0.4).toFixed(3)})`);
  g.addColorStop(1, 'rgba(255, 180, 80, 0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

function drawEmergencyGlow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  timeSec: number
): void {
  const pulse = 0.22 + 0.2 * (0.5 + 0.5 * Math.sin(timeSec * 6.5));
  const g = ctx.createRadialGradient(x, y, 6, x, y, radius);
  g.addColorStop(0, `rgba(255, 86, 52, ${pulse.toFixed(3)})`);
  g.addColorStop(1, 'rgba(255, 60, 40, 0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}
