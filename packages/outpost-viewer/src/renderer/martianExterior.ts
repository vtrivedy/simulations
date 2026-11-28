import type { PowerSnapshot, RoomRect, RoomSnapshot, TickFrame } from '../types';
import { PALETTE } from './palette';
import { WORLD_H, WORLD_W } from './worldLayout';

interface RockProp {
  x: number;
  y: number;
  rx: number;
  ry: number;
  rot: number;
  shade: number;
}

interface CraterProp {
  x: number;
  y: number;
  rx: number;
  ry: number;
  depth: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CRATERS: CraterProp[] = [
  { x: 96, y: 102, rx: 74, ry: 46, depth: 0.85 },
  { x: 262, y: 112, rx: 56, ry: 34, depth: 0.72 },
  { x: 500, y: 556, rx: 64, ry: 30, depth: 0.65 },
  { x: 916, y: 572, rx: 78, ry: 40, depth: 0.75 },
  { x: -85, y: 270, rx: 95, ry: 68, depth: 0.7 },
  { x: 1095, y: 310, rx: 92, ry: 62, depth: 0.7 },
  { x: 480, y: -32, rx: 140, ry: 46, depth: 0.55 },
  { x: 120, y: 584, rx: 58, ry: 30, depth: 0.6 },
];

const ROCKS: RockProp[] = (() => {
  const rng = mulberry32(4219);
  const out: RockProp[] = [];
  for (let i = 0; i < 120; i++) {
    const x = -200 + rng() * (WORLD_W + 400);
    const y = -120 + rng() * (WORLD_H + 240);
    // Keep core habitat, solar farm, and launchpad clear
    if (x > 160 && x < 842 && y > 205 && y < 540) continue;
    if (x > 365 && x < 635 && y > 56 && y < 210) continue;
    if (x > 662 && x < 982 && y > 44 && y < 168) continue;
    if (x > 848 && x < 992 && y > 212 && y < 545) continue;
    out.push({
      x,
      y,
      rx: 4 + rng() * 10,
      ry: 3 + rng() * 6.5,
      rot: rng() * Math.PI,
      shade: rng(),
    });
  }
  return out;
})();

const PEBBLES: Array<{ x: number; y: number; r: number; light: boolean }> = (() => {
  const rng = mulberry32(9001);
  const out: Array<{ x: number; y: number; r: number; light: boolean }> = [];
  for (let i = 0; i < 200; i++) {
    out.push({
      x: -240 + rng() * (WORLD_W + 480),
      y: -150 + rng() * (WORLD_H + 300),
      r: 1.1 + rng() * 2.1,
      light: rng() > 0.5,
    });
  }
  return out;
})();

/**
 * Draws the warm sunlit Martian crater terrain extending edge-to-edge across the entire viewport,
 * including crater rims, mesa ripples, boulders, solar farm, power conduits, ice/ore extraction rigs,
 * surface EVA trails, and the weathered poured-concrete Orbital Launchpad.
 */
export function drawMartianExterior(
  ctx: CanvasRenderingContext2D,
  frame: TickFrame,
  timeSec: number,
  worldBoundsVisible: { minX: number; minY: number; maxX: number; maxY: number }
): void {
  const { minX, minY, maxX, maxY } = worldBoundsVisible;

  // 1. Sunlit burnt-ochre & terracotta Martian regolith gradient
  const grad = ctx.createLinearGradient(minX, minY, maxX, maxY);
  grad.addColorStop(0, '#dc865a');
  grad.addColorStop(0.32, PALETTE.marsBase);
  grad.addColorStop(0.7, '#bc5f3b');
  grad.addColorStop(1, '#a74e2d');
  ctx.fillStyle = grad;
  ctx.fillRect(minX - 24, minY - 24, maxX - minX + 48, maxY - minY + 48);

  ctx.save();

  // 2. Wind-swept Martian dune strata & crater basin contour arcs
  for (let i = 0; i < 6; i++) {
    const yBase = -75 + i * 136;
    ctx.beginPath();
    ctx.moveTo(minX - 40, yBase);
    for (let x = minX - 40; x <= maxX + 80; x += 90) {
      const wave = Math.sin(x * 0.0052 + i * 1.45) * 24 + Math.cos(x * 0.011 - i) * 9;
      ctx.lineTo(x, yBase + wave);
    }
    ctx.lineTo(maxX + 80, yBase + 92);
    ctx.lineTo(minX - 40, yBase + 92);
    ctx.closePath();
    ctx.fillStyle = i % 2 === 0 ? 'rgba(239, 168, 124, 0.13)' : 'rgba(130, 52, 26, 0.11)';
    ctx.fill();
  }

  // Grand surrounding crater rim highlight & soft inner ridge shadow
  ctx.strokeStyle = 'rgba(245, 190, 144, 0.22)';
  ctx.lineWidth = 20;
  ctx.beginPath();
  ctx.ellipse(500, 310, 575, 355, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(116, 44, 20, 0.17)';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.ellipse(512, 320, 560, 344, 0, 0, Math.PI * 2);
  ctx.stroke();

  // 3. Soft Martian impact craters
  for (const c of CRATERS) {
    ctx.beginPath();
    ctx.ellipse(c.x - 3, c.y - 3, c.rx + 4, c.ry + 3, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(239, 174, 130, ${0.24 * c.depth})`;
    ctx.fill();

    ctx.beginPath();
    ctx.ellipse(c.x, c.y, c.rx, c.ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(148, 66, 36, ${0.34 * c.depth})`;
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.ellipse(c.x, c.y, c.rx, c.ry, 0, 0, Math.PI * 2);
    ctx.clip();
    ctx.beginPath();
    ctx.ellipse(c.x + c.rx * 0.18, c.y + c.ry * 0.22, c.rx * 0.96, c.ry * 0.95, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(198, 106, 67, ${0.52 * c.depth})`;
    ctx.fill();
    ctx.restore();
  }

  // 4. Pebbles & sunlit boulders
  for (const p of PEBBLES) {
    ctx.fillStyle = p.light ? 'rgba(244, 186, 142, 0.34)' : 'rgba(114, 46, 24, 0.3)';
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fill();
  }

  for (const r of ROCKS) {
    ctx.save();
    ctx.translate(r.x, r.y);
    ctx.rotate(r.rot);
    ctx.fillStyle = 'rgba(88, 32, 15, 0.32)';
    ctx.beginPath();
    ctx.ellipse(3, 3.5, r.rx * 1.05, r.ry * 0.9, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = r.shade > 0.52 ? PALETTE.marsRockMid : PALETTE.marsRockDark;
    ctx.beginPath();
    ctx.ellipse(0, 0, r.rx, r.ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = PALETTE.marsRockLight;
    ctx.beginPath();
    ctx.ellipse(-r.rx * 0.24, -r.ry * 0.24, r.rx * 0.56, r.ry * 0.45, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 5. Exterior EVA paths & concrete cargo causeway
  const iceRoom = frame.rooms.find((r) => r.kind === 'ice_crater');
  const oreRoom = frame.rooms.find((r) => r.kind === 'ore_ridge');
  const padRoom = frame.rooms.find((r) => r.kind === 'launchpad');
  const lifeRoom = frame.rooms.find((r) => r.kind === 'life_support');
  const westRoom = frame.rooms.find((r) => r.kind === 'west_airlock');
  const eastRoom = frame.rooms.find((r) => r.kind === 'east_airlock');

  if (iceRoom && lifeRoom) {
    drawEvaFootpath(ctx, iceRoom.rect.x + iceRoom.rect.w - 4, 290, lifeRoom.rect.x, 290);
  }
  if (oreRoom && westRoom) {
    drawEvaFootpath(ctx, oreRoom.rect.x + oreRoom.rect.w - 4, 460, westRoom.rect.x, 460);
  }
  if (iceRoom && oreRoom) {
    // Exterior surface trail connecting Ice Crater <-> Ore Ridge with orange survey stakes
    drawSurfaceTrail(ctx, 82, iceRoom.rect.y + iceRoom.rect.h - 4, 82, oreRoom.rect.y + 4);
  }
  if (eastRoom && padRoom) {
    drawCargoCauseway(ctx, eastRoom.rect.x + eastRoom.rect.w, 460, padRoom.rect.x + 12, 460);
  }

  // 6. Gleaming Angled Solar Array Farm (respects header.topology.solarFarmRect!)
  drawSolarArrayFarm(ctx, frame.solarFarmRect, frame.power, frame.weather.dustIntensity, lifeRoom, timeSec);

  // 7. Exterior Ice Crater Extraction Rig & Basalt Ore Quarry Rig
  if (iceRoom) drawIceExtractionPad(ctx, iceRoom, timeSec);
  if (oreRoom) drawOreExtractionPad(ctx, oreRoom, timeSec);

  // 8. Weathered Concrete Orbital Launchpad
  if (padRoom) {
    drawOrbitalLaunchpad(ctx, padRoom, frame, timeSec);
  }

  ctx.restore();
}

function drawEvaFootpath(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
  ctx.save();
  ctx.strokeStyle = 'rgba(116, 48, 25, 0.34)';
  ctx.lineWidth = 18;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(244, 206, 152, 0.36)';
  ctx.lineWidth = 2;
  ctx.setLineDash([4, 5]);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function drawSurfaceTrail(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
  ctx.save();
  ctx.strokeStyle = 'rgba(118, 48, 24, 0.34)';
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(250, 208, 128, 0.55)';
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Small safety beacon stakes along surface trail
  for (const ty of [y1 + 10, (y1 + y2) * 0.5, y2 - 10]) {
    ctx.fillStyle = '#e89d3c';
    ctx.beginPath();
    ctx.arc(x1 - 10, ty, 2.5, 0, Math.PI * 2);
    ctx.arc(x1 + 10, ty, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawCargoCauseway(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
  ctx.save();
  const h = 34;
  ctx.fillStyle = 'rgba(72, 26, 12, 0.3)';
  ctx.fillRect(x1, y1 - h / 2 + 4, x2 - x1 + 12, h);
  ctx.fillStyle = PALETTE.padConcrete;
  ctx.fillRect(x1, y1 - h / 2, x2 - x1 + 12, h);
  ctx.strokeStyle = PALETTE.padConcreteDark;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x1, y1 - h / 2, x2 - x1 + 12, h);
  ctx.strokeStyle = PALETTE.padHazardYellow;
  ctx.lineWidth = 2;
  ctx.setLineDash([7, 5]);
  ctx.beginPath();
  ctx.moveTo(x1 + 6, y1);
  ctx.lineTo(x2 + 6, y2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function drawSolarArrayFarm(
  ctx: CanvasRenderingContext2D,
  rect: RoomRect,
  power: PowerSnapshot,
  dustIntensity: number,
  lifeRoom: RoomSnapshot | undefined,
  timeSec: number
): void {
  const solarRatio = power.solarMaxKw > 0 ? Math.max(0, Math.min(1, power.solarKw / power.solarMaxKw)) : 0.7;

  ctx.save();

  // Heavy insulated power bus conduit connecting Solar Farm -> Habitat power spine
  const busStartX = rect.x + 12;
  const busStartY = rect.y + rect.h - 14;
  const targetX = lifeRoom ? lifeRoom.rect.x + lifeRoom.rect.w : 640;
  const targetY = 212;
  ctx.strokeStyle = '#4c382c';
  ctx.lineWidth = 6;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(busStartX, busStartY);
  ctx.lineTo(632, busStartY);
  ctx.lineTo(632, targetY);
  ctx.lineTo(Math.min(targetX, 622), targetY);
  ctx.stroke();

  // Animated golden power current pulse along conduit
  ctx.strokeStyle = power.status === 'brownout' ? '#ef5a52' : '#f7c55f';
  ctx.lineWidth = 2.4;
  ctx.setLineDash([8, 10]);
  ctx.lineDashOffset = -timeSec * (14 + solarRatio * 40);
  ctx.beginPath();
  ctx.moveTo(busStartX, busStartY);
  ctx.lineTo(632, busStartY);
  ctx.lineTo(632, targetY);
  ctx.lineTo(Math.min(targetX, 622), targetY);
  ctx.stroke();
  ctx.setLineDash([]);

  // Armored bulkhead power junction coupler on Hab Dome east rim
  ctx.fillStyle = '#53453d';
  roundRect(ctx, 627, busStartY - 7, 10, 14, 3);
  ctx.fill();
  ctx.strokeStyle = '#d6c7b2';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Gravel-cleared solar array compound pad
  ctx.fillStyle = 'rgba(136, 62, 36, 0.36)';
  roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 12);
  ctx.fill();
  ctx.strokeStyle = 'rgba(244, 194, 146, 0.32)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Adapt grid layout to rect aspect ratio (wide top-right canonical rect -> 5 cols x 2 rows)
  const isWide = rect.w >= rect.h;
  const cols = isWide ? 5 : 2;
  const rows = isWide ? 2 : 3;
  const padX = 12;
  const padTop = 24;
  const padBot = 10;
  const gapX = 10;
  const gapY = 9;
  const pw = (rect.w - padX * 2 - gapX * (cols - 1)) / cols;
  const ph = (rect.h - padTop - padBot - gapY * (rows - 1)) / rows;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const px = rect.x + padX + c * (pw + gapX);
      const py = rect.y + padTop + r * (ph + gapY);

      // Cast shadow onto Martian soil
      ctx.fillStyle = 'rgba(72, 26, 12, 0.34)';
      roundRect(ctx, px + 3.5, py + 4.5, pw, ph, 4);
      ctx.fill();

      // Brushed aluminum frame
      ctx.fillStyle = '#d4c9ba';
      roundRect(ctx, px - 1.5, py - 1.5, pw + 3, ph + 3, 4);
      ctx.fill();

      // Deep photovoltaic blue (mutes under dust storm)
      const pvGrad = ctx.createLinearGradient(px, py, px + pw, py + ph);
      pvGrad.addColorStop(0, dustIntensity > 0.45 ? '#54616e' : PALETTE.solarBlueLight);
      pvGrad.addColorStop(1, dustIntensity > 0.45 ? '#39424b' : PALETTE.solarBlue);
      ctx.fillStyle = pvGrad;
      roundRect(ctx, px, py, pw, ph, 3);
      ctx.fill();

      // Fine gold cell gridlines
      ctx.strokeStyle = `rgba(238, 200, 114, ${Math.max(0.14, 0.46 - dustIntensity * 0.25)})`;
      ctx.lineWidth = 0.8;
      for (let gx = 1; gx < 3; gx++) {
        const lx = px + (pw * gx) / 3;
        ctx.beginPath();
        ctx.moveTo(lx, py + 1);
        ctx.lineTo(lx, py + ph - 1);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(px + 1, py + ph * 0.5);
      ctx.lineTo(px + pw - 1, py + ph * 0.5);
      ctx.stroke();

      // Sun glint streak
      if (dustIntensity < 0.7) {
        const shimmer = 0.14 + 0.1 * Math.sin(timeSec * 1.9 + c * 0.7 + r);
        ctx.fillStyle = `rgba(255, 246, 218, ${shimmer * (1 - dustIntensity * 0.7)})`;
        ctx.beginPath();
        ctx.moveTo(px + 4, py);
        ctx.lineTo(px + 16, py);
        ctx.lineTo(px + 7, py + ph);
        ctx.lineTo(px, py + ph);
        ctx.closePath();
        ctx.fill();
      }

      // Dust accumulation tint during dust storms
      if (dustIntensity > 0.15) {
        ctx.fillStyle = `rgba(214, 134, 82, ${Math.min(0.48, dustIntensity * 0.36)})`;
        roundRect(ctx, px, py, pw, ph, 3);
        ctx.fill();
      }
    }
  }

  drawExteriorLabel(
    ctx,
    rect.x + rect.w * 0.5,
    rect.y + 11,
    `SOLAR ARRAY FARM · ${Math.round(power.solarKw)} kW`,
    dustIntensity > 0.45 ? '#fbd585' : '#fcf3e4'
  );

  ctx.restore();
}

function drawIceExtractionPad(ctx: CanvasRenderingContext2D, room: RoomSnapshot, timeSec: number): void {
  const { x, y, w, h } = room.rect;
  const cx = x + w * 0.5;
  const cy = y + h * 0.53;

  ctx.save();
  // Subsurface glacial frost basin
  ctx.fillStyle = 'rgba(130, 58, 34, 0.42)';
  roundRect(ctx, x, y, w, h, 24);
  ctx.fill();

  const iceGrad = ctx.createRadialGradient(cx - 4, cy - 10, 6, cx, cy, Math.max(w, h) * 0.48);
  iceGrad.addColorStop(0, '#e3fbff');
  iceGrad.addColorStop(0.52, '#86d8ec');
  iceGrad.addColorStop(1, 'rgba(84, 158, 184, 0.16)');
  ctx.fillStyle = iceGrad;
  ctx.beginPath();
  ctx.ellipse(cx, cy + 4, w * 0.43, h * 0.36, -0.1, 0, Math.PI * 2);
  ctx.fill();

  // Crystalline frost ridges
  ctx.fillStyle = 'rgba(235, 253, 255, 0.84)';
  const shards = [
    [cx - 24, cy - 26],
    [cx + 18, cy - 34],
    [cx - 26, cy + 28],
    [cx + 22, cy + 36],
  ];
  for (const [sx, sy] of shards) {
    ctx.beginPath();
    ctx.moveTo(sx, sy - 8);
    ctx.lineTo(sx + 6, sy);
    ctx.lineTo(sx, sy + 6);
    ctx.lineTo(sx - 5, sy);
    ctx.closePath();
    ctx.fill();
  }

  // Rotary Cryo-Drill Derrick
  const dx = cx + 4;
  const dy = cy - 2;
  ctx.fillStyle = 'rgba(54, 22, 12, 0.32)';
  ctx.beginPath();
  ctx.ellipse(dx + 4, dy + 16, 22, 11, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#5a5049';
  roundRect(ctx, dx - 18, dy - 16, 36, 32, 6);
  ctx.fill();
  ctx.strokeStyle = '#d8cbb7';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Spinning auger hub
  ctx.save();
  ctx.translate(dx, dy);
  ctx.rotate(timeSec * 2.8);
  ctx.fillStyle = '#73d8f0';
  ctx.beginPath();
  ctx.arc(0, 0, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#2d4b59';
  ctx.lineWidth = 2;
  for (let k = 0; k < 3; k++) {
    const ang = (k * Math.PI * 2) / 3;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(ang) * 10, Math.sin(ang) * 10);
    ctx.stroke();
  }
  ctx.restore();

  // Twin insulated cryo storage canisters
  for (let i = 0; i < 2; i++) {
    ctx.fillStyle = '#eef8fa';
    roundRect(ctx, x + 14 + i * 16, y + h - 34, 12, 20, 4);
    ctx.fill();
    ctx.fillStyle = '#4fc4e2';
    ctx.fillRect(x + 16 + i * 16, y + h - 27, 8, 8);
  }

  drawExteriorLabel(ctx, cx, y + 12, 'ICE CRATER', '#e2fbff');
  ctx.restore();
}

function drawOreExtractionPad(ctx: CanvasRenderingContext2D, room: RoomSnapshot, timeSec: number): void {
  const { x, y, w, h } = room.rect;
  const cx = x + w * 0.5;
  const cy = y + h * 0.54;

  ctx.save();
  ctx.fillStyle = 'rgba(104, 40, 20, 0.45)';
  roundRect(ctx, x, y, w, h, 22);
  ctx.fill();

  // Basalt iron-oxide vein
  ctx.fillStyle = '#753824';
  ctx.beginPath();
  ctx.ellipse(cx - 4, cy + 8, w * 0.42, h * 0.34, 0.14, 0, Math.PI * 2);
  ctx.fill();

  // Metallic copper-iron ore nuggets
  const chunks = [
    [cx - 26, cy - 18],
    [cx + 16, cy - 22],
    [cx - 22, cy + 28],
    [cx + 20, cy + 32],
    [cx - 4, cy + 40],
  ];
  for (let i = 0; i < chunks.length; i++) {
    const [ox, oy] = chunks[i];
    ctx.fillStyle = i % 2 === 0 ? '#da9758' : '#a85a38';
    ctx.beginPath();
    ctx.moveTo(ox, oy - 6);
    ctx.lineTo(ox + 7, oy - 1);
    ctx.lineTo(ox + 4, oy + 6);
    ctx.lineTo(ox - 5, oy + 3);
    ctx.closePath();
    ctx.fill();
  }

  // Yellow-Steel Excavator Rig
  const ex = cx + 6;
  const ey = cy;
  ctx.fillStyle = 'rgba(54, 20, 10, 0.34)';
  roundRect(ctx, ex - 16, ey - 10, 38, 28, 5);
  ctx.fill();

  ctx.fillStyle = '#df9e34';
  roundRect(ctx, ex - 18, ey - 14, 34, 26, 5);
  ctx.fill();
  ctx.strokeStyle = '#4c3424';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  const armSwing = Math.sin(timeSec * 2.1) * 4;
  ctx.strokeStyle = '#4c3e36';
  ctx.lineWidth = 4.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(ex - 14, ey - 2);
  ctx.lineTo(ex - 28, ey - 12 + armSwing);
  ctx.lineTo(ex - 36, ey + 2 + armSwing);
  ctx.stroke();

  ctx.fillStyle = '#3b2b22';
  ctx.fillRect(ex - 10, ey - 8, 12, 7);

  drawExteriorLabel(ctx, cx, y + 12, 'ORE RIDGE', '#ffe0b0');
  ctx.restore();
}

function drawOrbitalLaunchpad(
  ctx: CanvasRenderingContext2D,
  padRoom: RoomSnapshot,
  frame: TickFrame,
  timeSec: number
): void {
  const { x, y, w, h } = padRoom.rect;
  const cx = x + w * 0.5;
  const cy = y + h * 0.48;

  ctx.save();

  // Cast shadow under concrete blast apron
  ctx.fillStyle = 'rgba(68, 24, 11, 0.35)';
  roundRect(ctx, x + 5, y + 7, w, h, 18);
  ctx.fill();

  // Weathered poured-concrete launchpad slab
  const padGrad = ctx.createLinearGradient(x, y, x + w, y + h);
  padGrad.addColorStop(0, PALETTE.padConcreteLight);
  padGrad.addColorStop(0.55, PALETTE.padConcrete);
  padGrad.addColorStop(1, PALETTE.padConcreteDark);
  ctx.fillStyle = padGrad;
  roundRect(ctx, x, y, w, h, 16);
  ctx.fill();

  ctx.strokeStyle = '#5c4f44';
  ctx.lineWidth = 2.4;
  ctx.stroke();

  // Concrete expansion seams
  ctx.strokeStyle = 'rgba(76, 64, 54, 0.28)';
  ctx.lineWidth = 1;
  for (let sy = y + 60; sy < y + h - 30; sy += 64) {
    ctx.beginPath();
    ctx.moveTo(x + 8, sy);
    ctx.lineTo(x + w - 8, sy);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(cx, y + 26);
  ctx.lineTo(cx, y + h - 20);
  ctx.stroke();

  // Hazard yellow-black landing target circle
  const targetR = Math.min(w * 0.41, 48);
  ctx.strokeStyle = PALETTE.padHazardYellow;
  ctx.lineWidth = 4;
  ctx.setLineDash([11, 7]);
  ctx.beginPath();
  ctx.arc(cx, cy, targetR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Scorch blast marks in center
  const scorch = ctx.createRadialGradient(cx, cy, 4, cx, cy, targetR * 0.85);
  scorch.addColorStop(0, 'rgba(46, 30, 22, 0.52)');
  scorch.addColorStop(0.55, 'rgba(72, 46, 34, 0.24)');
  scorch.addColorStop(1, 'rgba(72, 46, 34, 0)');
  ctx.fillStyle = scorch;
  ctx.beginPath();
  ctx.arc(cx, cy, targetR * 0.85, 0, Math.PI * 2);
  ctx.fill();

  // Pad stencil
  ctx.fillStyle = 'rgba(248, 236, 212, 0.62)';
  ctx.font = '800 12px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('PAD-01', cx, cy + targetR + 18);

  // Propellant gantry tower along top-right of pad
  ctx.fillStyle = '#68594f';
  roundRect(ctx, x + w - 26, y + 32, 18, 42, 4);
  ctx.fill();
  ctx.strokeStyle = '#d8cbb8';
  ctx.lineWidth = 1.3;
  ctx.stroke();
  ctx.strokeStyle = '#e5a93c';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(x + w - 26, y + 52);
  ctx.lineTo(cx + 20, y + 72);
  ctx.stroke();

  // 4 Blinking perimeter approach beacons
  const activeShuttle = frame.shuttles.some((s) => s.phase === 'approaching' || s.phase === 'docked');
  const blink = 0.45 + 0.55 * Math.sin(timeSec * (activeShuttle ? 6.5 : 2.1));
  const beacons = [
    [x + 14, y + 26],
    [x + w - 14, y + 26],
    [x + 14, y + h - 16],
    [x + w - 14, y + h - 16],
  ];
  for (const [bx, by] of beacons) {
    ctx.fillStyle = '#3c2e26';
    ctx.beginPath();
    ctx.arc(bx, by, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = activeShuttle
      ? `rgba(87, 214, 224, ${0.4 + blink * 0.6})`
      : `rgba(248, 189, 72, ${0.32 + blink * 0.65})`;
    ctx.beginPath();
    ctx.arc(bx, by, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  drawExteriorLabel(ctx, cx, y + 11, 'ORBITAL LAUNCHPAD', '#fcecd2');
  ctx.restore();
}

export function drawExteriorLabel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  color: string
): void {
  ctx.save();
  ctx.font = '800 9.5px "Nunito", sans-serif';
  const w = ctx.measureText(text).width + 14;
  ctx.fillStyle = 'rgba(46, 25, 18, 0.78)';
  roundRect(ctx, x - w / 2, y - 9, w, 18, 9);
  ctx.fill();
  ctx.strokeStyle = 'rgba(246, 224, 192, 0.28)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y + 0.5);
  ctx.restore();
}

export function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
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
