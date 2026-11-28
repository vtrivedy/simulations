import type { AirlockSnapshot, RoomSnapshot, TickFrame } from '../types';
import { ITEM_STYLE, PALETTE } from './palette';
import { roundRect } from './martianExterior';

/**
 * Draws the architectural Martian Colony Cutaway Interior:
 * - Sculpted multi-wing pressurized armored bulkhead shell matching the exact outpost.v1 room silhouette
 *   (upper Crew Hab Dome crown + main pressurized core + lower armored service tunnel connecting West & East Staging!)
 * - Crisp cream/warm-steel tiled interiors with animated pressure/O2 atmospheric wash
 * - Bespoke stylized animated machinery:
 *   * hab_dome: Lush emerald O2 Hydroponics grow beds, spinning O2 scrubber fan, skylight dome ribs, cozy bunks
 *   * life_support: Spinning glowing cyan-gold Fusion/Fuel Reactor core, vertical Battery Bank LED rack, Core Scrubber
 *   * command_hub: Holographic Mars tactical table, remote bulkhead control consoles, warm brass/cream hub trim
 *   * fab_bay: 3 iconic animated industrial stations — bubbling blue Electrolyzer tank, molten orange Smelter furnace, articulated yellow Robotic Fabricator arm!
 *   * west_airlock / east_airlock: Grated metal airlock decks, safety chevrons, EVA suit lockers
 * - Micrometeoroid hull breach cracks, impact sparks, and rushing vacuum air streaks
 * - Interactive Visual Airlocks:
 *   * Interior bulkheads: OPEN (clear green walkway + airflow bleed streaks) vs SEALED (heavy locked steel blast shutter with diagonal amber hazard stripes!)
 *   * Exterior EVA hatches: SEALED (pressurized steel EVA airlock) vs OPEN/FAULTED (flashing crimson VACUUM VENTING!)
 */
export function drawHabitatCutaway(
  ctx: CanvasRenderingContext2D,
  frame: TickFrame,
  timeSec: number,
  hoveredRoomId: string | null,
  hoveredAirlockId: string | null
): void {
  const pressurized = frame.rooms.filter((r) => r.pressurized);
  if (pressurized.length === 0) return;

  ctx.save();

  // 1. Draw sculpted exterior armored hull shell + pressurized connectors under every room
  drawSculptedBulkheadShell(ctx, pressurized, frame.airlocks);

  // 2. Draw each pressurized cutaway room interior
  for (const room of pressurized) {
    drawRoomInterior(ctx, room, frame, timeSec, hoveredRoomId === room.id);
  }

  // 3. Draw interactive visual airlocks (skip surface_trail which is rendered on Mars terrain)
  for (const al of frame.airlocks) {
    if (al.kind === 'surface_trail') continue;
    drawAirlockDoor(ctx, al, timeSec, hoveredAirlockId === al.id);
  }

  ctx.restore();
}

function drawSculptedBulkheadShell(
  ctx: CanvasRenderingContext2D,
  rooms: RoomSnapshot[],
  airlocks: AirlockSnapshot[]
): void {
  const roomById = new Map(rooms.map((r) => [r.id, r]));

  // Find lower service tunnel (west_airlock <-> east_airlock) or any corridor gap between pressurized rooms
  const tunnels: Array<{ x: number; y: number; w: number; h: number }> = [];
  for (const al of airlocks) {
    if (al.kind !== 'bulkhead') continue;
    const ra = roomById.get(al.from);
    const rb = roomById.get(al.to);
    if (!ra || !rb) continue;
    if (al.orientation === 'v') {
      const left = ra.rect.x < rb.rect.x ? ra.rect : rb.rect;
      const right = ra.rect.x < rb.rect.x ? rb.rect : ra.rect;
      const gap = right.x - (left.x + left.w);
      if (gap > 20) {
        tunnels.push({ x: left.x + left.w - 6, y: al.y - 24, w: gap + 12, h: 48 });
      }
    } else {
      const top = ra.rect.y < rb.rect.y ? ra.rect : rb.rect;
      const bot = ra.rect.y < rb.rect.y ? rb.rect : ra.rect;
      const gap = bot.y - (top.y + top.h);
      if (gap > 20) {
        tunnels.push({ x: al.x - 26, y: top.y + top.h - 6, w: 52, h: gap + 12 });
      }
    }
  }

  // Pass A: Warm ambient drop shadow onto Martian regolith
  ctx.fillStyle = PALETTE.wallShadow;
  for (const r of rooms) {
    roundRect(ctx, r.rect.x - 10, r.rect.y - 8, r.rect.w + 28, r.rect.h + 28, 18);
    ctx.fill();
  }
  for (const t of tunnels) {
    roundRect(ctx, t.x + 4, t.y + 6, t.w, t.h, 8);
    ctx.fill();
  }

  // Pass B: Dark outer steel rim
  ctx.fillStyle = PALETTE.wallOuter;
  for (const r of rooms) {
    roundRect(ctx, r.rect.x - 16, r.rect.y - 16, r.rect.w + 32, r.rect.h + 32, 18);
    ctx.fill();
  }
  for (const t of tunnels) {
    roundRect(ctx, t.x - 4, t.y - 6, t.w + 8, t.h + 12, 8);
    ctx.fill();
  }

  // Pass C: Riveted cream insulated exterior cladding
  ctx.fillStyle = PALETTE.wallCladding;
  for (const r of rooms) {
    roundRect(ctx, r.rect.x - 12, r.rect.y - 12, r.rect.w + 24, r.rect.h + 24, 15);
    ctx.fill();
  }
  for (const t of tunnels) {
    roundRect(ctx, t.x - 2, t.y - 3, t.w + 4, t.h + 6, 6);
    ctx.fill();
  }

  // Pass D: Thick cutaway bulkhead chassis (structural dark warm-steel frame between adjacent rooms)
  ctx.fillStyle = '#4e423b';
  for (const r of rooms) {
    roundRect(ctx, r.rect.x - 6, r.rect.y - 6, r.rect.w + 12, r.rect.h + 12, 11);
    ctx.fill();
  }
  for (const t of tunnels) {
    // Pressurized corridor floor inside the tunnel
    ctx.fillStyle = '#dcd4c6';
    ctx.fillRect(t.x, t.y + 5, t.w, t.h - 10);
    // Ribbed steel floor lines inside service tunnel
    ctx.strokeStyle = 'rgba(86, 74, 65, 0.35)';
    ctx.lineWidth = 1.5;
    for (let tx = t.x + 12; tx < t.x + t.w - 8; tx += 14) {
      ctx.beginPath();
      ctx.moveTo(tx, t.y + 6);
      ctx.lineTo(tx, t.y + t.h - 6);
      ctx.stroke();
    }
  }
}

function drawRoomInterior(
  ctx: CanvasRenderingContext2D,
  room: RoomSnapshot,
  frame: TickFrame,
  timeSec: number,
  isHovered: boolean
): void {
  const { x, y, w, h } = room.rect;
  const lowPower =
    frame.power.status === 'brownout' ||
    (room.kind === 'fab_bay' && !room.fabsPowered) ||
    ((room.kind === 'hab_dome' || room.kind === 'life_support') && !frame.power.scrubbersPowered);

  ctx.save();

  // Floor base color
  ctx.fillStyle = getRoomFloorBase(room.kind);
  roundRect(ctx, x, y, w, h, 8);
  ctx.fill();

  ctx.save();
  roundRect(ctx, x, y, w, h, 8);
  ctx.clip();

  // Crisp architectural tile grid
  ctx.strokeStyle = PALETTE.floorTileLine;
  ctx.lineWidth = 1;
  const tile = 22;
  for (let gx = x + tile; gx < x + w; gx += tile) {
    ctx.beginPath();
    ctx.moveTo(gx, y);
    ctx.lineTo(gx, y + h);
    ctx.stroke();
  }
  for (let gy = y + tile; gy < y + h; gy += tile) {
    ctx.beginPath();
    ctx.moveTo(x, gy);
    ctx.lineTo(x + w, gy);
    ctx.stroke();
  }

  // Subtle recessed top interior wall shadow for 2.5D architectural cutaway feel
  const topShadow = ctx.createLinearGradient(x, y, x, y + 14);
  topShadow.addColorStop(0, 'rgba(60, 44, 34, 0.18)');
  topShadow.addColorStop(1, 'rgba(60, 44, 34, 0)');
  ctx.fillStyle = topShadow;
  ctx.fillRect(x, y, w, 14);

  // Stylized Room Machinery & Cutaway Props
  drawRoomMachinery(ctx, room, frame, timeSec, lowPower);

  // Floor items dropped in room (conserved stockpiles)
  drawRoomFloorItems(ctx, room);

  // Animated Pressure / O2 Atmosphere Wash
  const p = room.pressureKpa;
  const pulse = 0.5 + 0.5 * Math.sin(timeSec * 5.4);
  if (room.breachPatchesNeeded > 0 || p < 50) {
    ctx.fillStyle = `rgba(218, 52, 44, ${0.22 + pulse * 0.18})`;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = `rgba(246, 88, 76, ${0.65 + pulse * 0.35})`;
    ctx.lineWidth = 4;
    ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
  } else if (p < 82 || room.o2Pct < 75) {
    ctx.fillStyle = `rgba(238, 162, 46, ${0.14 + pulse * 0.08})`;
    ctx.fillRect(x, y, w, h);
  } else {
    const atmoGrad = ctx.createRadialGradient(x + w * 0.5, y + h * 0.5, 10, x + w * 0.5, y + h * 0.5, Math.max(w, h) * 0.65);
    atmoGrad.addColorStop(0, 'rgba(126, 224, 218, 0.11)');
    atmoGrad.addColorStop(1, 'rgba(126, 224, 218, 0.02)');
    ctx.fillStyle = atmoGrad;
    ctx.fillRect(x, y, w, h);
  }

  // Brownout dim + warning icon
  if (lowPower && room.kind !== 'west_airlock' && room.kind !== 'east_airlock') {
    ctx.fillStyle = 'rgba(42, 24, 18, 0.24)';
    ctx.fillRect(x, y, w, h);
    drawBrownoutBadge(ctx, x + w - 20, y + 18, timeSec);
  }

  // Micrometeoroid Hull Breach Crack + Rushing Vacuum Air Streaks
  if (room.breachPatchesNeeded > 0) {
    const bx = room.breachX ?? x + w * 0.78;
    const by = room.breachY ?? y + 36;
    drawHullBreachEffect(ctx, bx, by, room, timeSec);
  }

  ctx.restore(); // end clip

  // Crisp inner room frame outline
  ctx.strokeStyle = isHovered ? '#f7c86a' : '#7b6c61';
  ctx.lineWidth = isHovered ? 2.4 : 1.5;
  roundRect(ctx, x, y, w, h, 8);
  ctx.stroke();

  // Compact Architectural Room Header & Pressure Pill
  drawRoomHeaderPill(ctx, room);

  ctx.restore();
}

function getRoomFloorBase(kind: RoomSnapshot['kind']): string {
  switch (kind) {
    case 'hab_dome':
      return PALETTE.floorHydro;
    case 'command_hub':
      return PALETTE.floorDome;
    case 'life_support':
      return '#eae4d8';
    case 'fab_bay':
      return '#ebe1d3';
    case 'west_airlock':
    case 'east_airlock':
      return PALETTE.floorAirlock;
    default:
      return PALETTE.floorCream;
  }
}

function drawRoomMachinery(
  ctx: CanvasRenderingContext2D,
  room: RoomSnapshot,
  frame: TickFrame,
  timeSec: number,
  lowPower: boolean
): void {
  const { x, y, w, h } = room.rect;
  const cx = x + w * 0.5;
  const cy = y + h * 0.56;

  switch (room.kind) {
    case 'hab_dome': {
      // Skylight dome ribs + Lush emerald O2 Hydroponics grow beds + Spinning O2 Scrubber fan + cozy crew bunks
      ctx.save();
      ctx.strokeStyle = 'rgba(116, 152, 128, 0.28)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(cx, cy, w * 0.44, h * 0.42, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Twin lush emerald hydroponic planter beds flanking center
      const bedW = 66;
      const bedH = 66;
      const beds = [x + 16, x + w - bedW - 16];
      for (const bx of beds) {
        const by = y + 38;
        ctx.fillStyle = '#6c6158';
        roundRect(ctx, bx, by, bedW, bedH, 6);
        ctx.fill();
        ctx.fillStyle = '#365842';
        roundRect(ctx, bx + 4, by + 4, bedW - 8, bedH - 8, 4);
        ctx.fill();

        const sway = Math.sin(timeSec * 2.1 + bx) * 1.4;
        for (let r = 0; r < 2; r++) {
          const ly = by + 20 + r * 26;
          ctx.fillStyle = PALETTE.hydroGreen;
          ctx.beginPath();
          ctx.arc(bx + 20 + sway, ly, 9, 0, Math.PI * 2);
          ctx.arc(bx + 44 - sway, ly + 1, 8.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = PALETTE.hydroLeaf;
          ctx.beginPath();
          ctx.arc(bx + 24 + sway, ly - 2, 4.5, 0, Math.PI * 2);
          ctx.arc(bx + 42 - sway, ly - 1, 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Central O2 Scrubber Fan Turbine
      ctx.fillStyle = '#536261';
      ctx.beginPath();
      ctx.arc(cx, cy, 20, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = room.scrubberActive && !lowPower ? '#8fe6d2' : '#9c8d80';
      ctx.lineWidth = 2.2;
      ctx.stroke();

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(timeSec * (room.scrubberActive && !lowPower ? 4.4 : 0.25));
      ctx.fillStyle = '#e0f8f0';
      for (let b = 0; b < 3; b++) {
        ctx.rotate((Math.PI * 2) / 3);
        ctx.beginPath();
        ctx.ellipse(7, 0, 8, 3.2, 0.25, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Tiny O2 label beneath turbine
      ctx.fillStyle = '#355c47';
      ctx.font = '800 8.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText('O₂ BIO-SCRUBBER', cx, y + h - 10);
      ctx.restore();
      break;
    }

    case 'life_support': {
      // Spinning Glowing Fuel Reactor Core + Vertical Battery Bank LED Rack + Core Scrubber
      ctx.save();
      const rx = x + w * 0.42;
      const ry = y + h * 0.56;
      const reactorOn = frame.power.reactorKw > 0;

      // Coolant pipes
      ctx.strokeStyle = '#7e7369';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(x + 8, ry);
      ctx.lineTo(rx - 26, ry);
      ctx.moveTo(rx + 26, ry);
      ctx.lineTo(x + w - 40, ry);
      ctx.stroke();

      // Outer reactor containment ring
      ctx.fillStyle = '#574e47';
      ctx.beginPath();
      ctx.arc(rx, ry, 30, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#d4c6b2';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Spinning reactor torus
      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(timeSec * (reactorOn ? 3.0 : 0.35));
      ctx.fillStyle = reactorOn ? PALETTE.reactorCyan : '#788488';
      ctx.beginPath();
      ctx.arc(0, 0, 19, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#34444a';
      ctx.lineWidth = 3;
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * 6, Math.sin(a) * 6);
        ctx.lineTo(Math.cos(a) * 19, Math.sin(a) * 19);
        ctx.stroke();
      }
      ctx.restore();

      const corePulse = 0.72 + 0.28 * Math.sin(timeSec * 4.8);
      ctx.fillStyle = reactorOn ? `rgba(255, 245, 200, ${corePulse})` : '#b8945e';
      ctx.beginPath();
      ctx.arc(rx, ry, 8, 0, Math.PI * 2);
      ctx.fill();

      // Reactor Fuel Reserve micro-tag
      ctx.fillStyle = frame.power.reactorFuelTicks <= 5 ? '#c73c35' : '#4a3d34';
      ctx.font = '800 8.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`FUEL ${frame.power.reactorFuelTicks}t`, rx, y + h - 10);

      // Battery Bank LED Rack on right wall
      const bx = x + w - 34;
      const by = y + 36;
      const bh = h - 50;
      ctx.fillStyle = '#483e38';
      roundRect(ctx, bx, by, 22, bh, 4);
      ctx.fill();
      const battPct = Math.max(0, Math.min(100, frame.power.batteryPct));
      const cells = 5;
      const litCells = Math.round((battPct / 100) * cells);
      const cellH = (bh - 12) / cells;
      for (let i = 0; i < cells; i++) {
        const idxFromBottom = cells - 1 - i;
        const lit = idxFromBottom < litCells;
        ctx.fillStyle = lit
          ? battPct < 25
            ? '#ef5a52'
            : '#f6c453'
          : 'rgba(255,255,255,0.1)';
        ctx.fillRect(bx + 4, by + 6 + i * cellH, 14, cellH - 3.5);
      }
      ctx.restore();
      break;
    }

    case 'command_hub': {
      // Grand octagonal hub skylight ribs + Holographic Mars colony console + Remote Airlock Desk
      ctx.save();
      ctx.strokeStyle = 'rgba(176, 158, 134, 0.34)';
      ctx.lineWidth = 1.6;
      const domeR = Math.min(w, h) * 0.42;
      ctx.beginPath();
      ctx.arc(cx, cy, domeR, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * 20, cy + Math.sin(a) * 20);
        ctx.lineTo(cx + Math.cos(a) * domeR, cy + Math.sin(a) * domeR);
        ctx.stroke();
      }

      // Warm oak-and-steel tactical command table
      ctx.fillStyle = '#c49666';
      ctx.beginPath();
      ctx.arc(cx, cy, 26, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#6c5139';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Holographic rotating orbital ring
      const holoGlow = lowPower ? 0.25 : 0.76 + 0.18 * Math.sin(timeSec * 3.1);
      ctx.fillStyle = `rgba(76, 198, 206, ${holoGlow})`;
      ctx.beginPath();
      ctx.arc(cx, cy, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 248, 232, 0.8)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, 11, 4.5, timeSec * 0.75, 0, Math.PI * 2);
      ctx.stroke();

      // Corner potted Mars ferns
      for (const [px, py] of [
        [x + 20, y + h - 18],
        [x + w - 20, y + h - 18],
      ]) {
        ctx.fillStyle = '#9e6343';
        roundRect(ctx, px - 10, py - 8, 20, 16, 4);
        ctx.fill();
        ctx.fillStyle = PALETTE.hydroGreen;
        ctx.beginPath();
        ctx.arc(px - 3, py, 5, 0, Math.PI * 2);
        ctx.arc(px + 3, py - 1, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      break;
    }

    case 'fab_bay': {
      // Three distinct stylized stations inside Fabrication Bay:
      // 1) Bubbling Blue Electrolyzer Tank (top-left)
      // 2) Molten Orange Smelter Furnace (bottom-left)
      // 3) Articulated Yellow Robotic Fabricator Arm + Golden Payload Bench (right)
      ctx.save();
      const active = room.fabsPowered && !lowPower;

      // 1. Bubbling Blue Electrolyzer Tank
      const ex = x + 36;
      const ey = y + 54;
      ctx.fillStyle = '#5a6369';
      ctx.beginPath();
      ctx.arc(ex, ey, 19, 0, Math.PI * 2);
      ctx.fill();
      const liqGrad = ctx.createRadialGradient(ex - 4, ey - 4, 2, ex, ey, 17);
      liqGrad.addColorStop(0, active ? '#9aefff' : '#6c95a3');
      liqGrad.addColorStop(1, active ? PALETTE.electrolyzerBlue : '#3e5963');
      ctx.fillStyle = liqGrad;
      ctx.beginPath();
      ctx.arc(ex, ey, 16, 0, Math.PI * 2);
      ctx.fill();
      if (active) {
        ctx.fillStyle = 'rgba(240, 253, 255, 0.85)';
        for (let b = 0; b < 3; b++) {
          const ph = (timeSec * 1.5 + b * 0.33) % 1;
          ctx.beginPath();
          ctx.arc(ex + Math.sin(b * 2.2 + timeSec * 2) * 6, ey + 9 - ph * 18, 2.3, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 2. Molten Orange Smelter Furnace
      const sx = x + 36;
      const sy = y + h - 32;
      ctx.fillStyle = '#594b44';
      roundRect(ctx, sx - 22, sy - 18, 44, 34, 7);
      ctx.fill();
      const meltGrad = ctx.createRadialGradient(sx, sy, 2, sx, sy, 15);
      meltGrad.addColorStop(0, active ? PALETTE.smelterCore : '#9c6748');
      meltGrad.addColorStop(0.6, active ? PALETTE.smelterGlow : '#6e4532');
      meltGrad.addColorStop(1, '#4f2c1f');
      ctx.fillStyle = meltGrad;
      ctx.beginPath();
      ctx.arc(sx, sy, 12.5, 0, Math.PI * 2);
      ctx.fill();
      if (active) {
        ctx.fillStyle = `rgba(245, 132, 48, ${0.14 + 0.08 * Math.sin(timeSec * 5)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, 22, 0, Math.PI * 2);
        ctx.fill();
      }

      // 3. Articulated Yellow Robotic Fabricator Arm + Payload Assembly Bench
      const armX = x + w * 0.64;
      const armY = y + h * 0.48;
      ctx.fillStyle = '#5c524a';
      ctx.beginPath();
      ctx.arc(armX, armY, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = PALETTE.fabYellow;
      ctx.beginPath();
      ctx.arc(armX, armY, 8.5, 0, Math.PI * 2);
      ctx.fill();

      const swing = active ? Math.sin(timeSec * 2.3) * 0.55 : 0.15;
      const j1x = armX + Math.cos(swing + 0.3) * 24;
      const j1y = armY + Math.sin(swing + 0.3) * 20;
      const j2x = j1x + Math.cos(swing + 1.1) * 18;
      const j2y = j1y + Math.sin(swing + 1.1) * 16;

      ctx.strokeStyle = PALETTE.fabYellow;
      ctx.lineWidth = 4.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(armX, armY);
      ctx.lineTo(j1x, j1y);
      ctx.lineTo(j2x, j2y);
      ctx.stroke();

      if (active && room.activeFabRecipes.length > 0) {
        ctx.fillStyle = '#fff5b5';
        ctx.beginPath();
        ctx.arc(j2x, j2y, 3 + Math.sin(timeSec * 18) * 1.4, 0, Math.PI * 2);
        ctx.fill();
      }

      // Golden Payload assembly pallet
      ctx.fillStyle = '#7d6e61';
      roundRect(ctx, x + w - 50, y + h - 42, 36, 26, 4);
      ctx.fill();
      ctx.fillStyle = ITEM_STYLE.payload.color;
      roundRect(ctx, x + w - 44, y + h - 37, 24, 16, 3);
      ctx.fill();
      ctx.strokeStyle = ITEM_STYLE.payload.stroke;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
      break;
    }

    case 'west_airlock':
    case 'east_airlock': {
      // Industrial metal grating + safety chevron strip + EVA suit charging lockers
      ctx.save();
      ctx.fillStyle = 'rgba(84, 76, 70, 0.12)';
      ctx.fillRect(x + 14, y + 34, w - 28, h - 50);

      ctx.strokeStyle = 'rgba(92, 82, 74, 0.25)';
      ctx.lineWidth = 2;
      for (let gx = x + 22; gx < x + w - 18; gx += 16) {
        ctx.beginPath();
        ctx.moveTo(gx, y + 38);
        ctx.lineTo(gx, y + h - 20);
        ctx.stroke();
      }

      ctx.strokeStyle = 'rgba(229, 169, 60, 0.65)';
      ctx.lineWidth = 2.4;
      ctx.setLineDash([8, 5]);
      ctx.strokeRect(x + 16, y + 36, w - 32, h - 54);
      ctx.setLineDash([]);

      // EVA Suit Charging Lockers along bottom wall
      for (let i = 0; i < 4; i++) {
        const lx = x + 22 + i * 32;
        ctx.fillStyle = '#756b62';
        roundRect(ctx, lx, y + h - 18, 22, 11, 2.5);
        ctx.fill();
        ctx.fillStyle = '#6fe6d6';
        ctx.fillRect(lx + 4, y + h - 14, 5, 3);
      }
      ctx.restore();
      break;
    }

    default:
      break;
  }
}

function drawRoomFloorItems(ctx: CanvasRenderingContext2D, room: RoomSnapshot): void {
  const entries = Object.entries(room.floorItems || {}).filter(([, v]) => (v ?? 0) > 0) as Array<
    [keyof typeof ITEM_STYLE, number]
  >;
  if (entries.length === 0) return;

  ctx.save();
  let ox = room.rect.x + 10;
  const oy = room.rect.y + room.rect.h - 22;
  for (const [kind, qty] of entries.slice(0, 4)) {
    const st = ITEM_STYLE[kind];
    ctx.fillStyle = 'rgba(42, 26, 20, 0.82)';
    roundRect(ctx, ox, oy, 42, 16, 6);
    ctx.fill();
    ctx.fillStyle = st.color;
    ctx.beginPath();
    ctx.arc(ox + 8, oy + 8, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fcf3e4';
    ctx.font = '800 9.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`×${qty}`, ox + 15, oy + 8.5);
    ox += 46;
  }
  ctx.restore();
}

function drawHullBreachEffect(
  ctx: CanvasRenderingContext2D,
  bx: number,
  by: number,
  room: RoomSnapshot,
  timeSec: number
): void {
  ctx.save();

  // Jagged micrometeoroid breach crack
  ctx.strokeStyle = '#33120e';
  ctx.lineWidth = 4.2;
  ctx.beginPath();
  ctx.moveTo(bx - 14, by - 7);
  ctx.lineTo(bx - 3, by - 2);
  ctx.lineTo(bx + 2, by + 5);
  ctx.lineTo(bx + 15, by + 9);
  ctx.moveTo(bx - 2, by - 2);
  ctx.lineTo(bx + 7, by - 11);
  ctx.stroke();

  ctx.strokeStyle = '#ff725c';
  ctx.lineWidth = 1.7;
  ctx.stroke();

  // Rushing air streaks spiraling toward the breach!
  for (let i = 0; i < 7; i++) {
    const prog = (timeSec * 2.3 + i * 0.143) % 1;
    const angle = i * 0.92 + prog * 1.4;
    const dist = (1 - prog) * 44 + 4;
    const sx = bx + Math.cos(angle) * dist;
    const sy = by + Math.sin(angle) * dist;
    const ex = bx + Math.cos(angle + 0.12) * Math.max(2, dist - 12);
    const ey = by + Math.sin(angle + 0.12) * Math.max(2, dist - 12);
    ctx.strokeStyle = `rgba(255, 245, 232, ${(1 - prog) * 0.82})`;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
  }

  // Sparkling micrometeoroid impact sparks
  for (let s = 0; s < 4; s++) {
    const sp = (timeSec * 3.1 + s * 0.25) % 1;
    const ang = s * 1.7 + 0.4;
    ctx.fillStyle = `rgba(255, 224, 128, ${1 - sp})`;
    ctx.beginPath();
    ctx.arc(bx + Math.cos(ang) * sp * 18, by + Math.sin(ang) * sp * 18, 1.8, 0, Math.PI * 2);
    ctx.fill();
  }

  // Floating BREACH warning pill
  const badgeText = `BREACH (${room.breachPatchesNeeded} PTCH)`;
  ctx.font = '800 9.5px "JetBrains Mono", monospace';
  const tw = ctx.measureText(badgeText).width + 14;
  const tagX = Math.max(room.rect.x + 8, Math.min(room.rect.x + room.rect.w - tw - 8, bx - tw / 2));
  const tagY = Math.min(room.rect.y + room.rect.h - 24, by + 16);
  ctx.fillStyle = 'rgba(186, 36, 30, 0.94)';
  roundRect(ctx, tagX, tagY, tw, 17, 5);
  ctx.fill();
  ctx.strokeStyle = '#ffd0c7';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#fff5f2';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(badgeText, tagX + tw / 2, tagY + 9);

  ctx.restore();
}

function drawBrownoutBadge(ctx: CanvasRenderingContext2D, x: number, y: number, timeSec: number): void {
  const pulse = 0.65 + 0.35 * Math.sin(timeSec * 6);
  ctx.save();
  ctx.fillStyle = `rgba(235, 142, 46, ${pulse})`;
  ctx.beginPath();
  ctx.arc(x, y, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#3c2116';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.fillStyle = '#2d160d';
  ctx.beginPath();
  ctx.moveTo(x + 1, y - 6);
  ctx.lineTo(x - 4, y + 1);
  ctx.lineTo(x, y + 1);
  ctx.lineTo(x - 1, y + 6);
  ctx.lineTo(x + 4, y - 1);
  ctx.lineTo(x, y - 1);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawRoomHeaderPill(ctx: CanvasRenderingContext2D, room: RoomSnapshot): void {
  const { x, y, w } = room.rect;
  ctx.save();
  const p = Math.round(room.pressureKpa);
  const pColor =
    room.breachPatchesNeeded > 0 || p < 50
      ? '#ff8f87'
      : p < 82
      ? '#fbd27c'
      : '#8fe6d8';

  const nameText = room.shortName.toUpperCase();
  const kpaText = `${p}kPa`;
  ctx.font = '800 9.5px "Nunito", sans-serif';
  const nameW = ctx.measureText(nameText).width;
  ctx.font = '700 9.5px "JetBrains Mono", monospace';
  const kpaW = ctx.measureText(kpaText).width;
  const pillW = Math.min(w - 14, nameW + kpaW + 22);

  ctx.fillStyle = 'rgba(54, 38, 30, 0.84)';
  roundRect(ctx, x + 7, y + 6, pillW, 18, 6);
  ctx.fill();

  ctx.fillStyle = '#fbf0de';
  ctx.font = '800 9.5px "Nunito", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(nameText, x + 13, y + 15.5);

  ctx.fillStyle = pColor;
  ctx.font = '700 9.5px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.fillText(kpaText, x + 7 + pillW - 6, y + 15.5);
  ctx.restore();
}

function drawAirlockDoor(
  ctx: CanvasRenderingContext2D,
  al: AirlockSnapshot,
  timeSec: number,
  isHovered: boolean
): void {
  ctx.save();
  ctx.translate(al.x, al.y);
  if (al.orientation === 'v') {
    ctx.rotate(Math.PI / 2);
  }

  const isEva = al.kind === 'eva_airlock';
  const doorW = isEva ? 38 : 34;
  const doorH = isEva ? 16 : 14;

  // Bulkhead frame
  ctx.fillStyle = '#3b302a';
  roundRect(ctx, -doorW / 2 - 4, -doorH / 2 - 2, doorW + 8, doorH + 4, 4);
  ctx.fill();

  if (al.state === 'open') {
    if (isEva) {
      // DANGER: Exterior EVA airlock left OPEN -> venting pressurized air to vacuum!
      const flash = 0.55 + 0.45 * Math.sin(timeSec * 9);
      ctx.fillStyle = `rgba(218, 52, 44, ${flash})`;
      ctx.fillRect(-doorW / 2 + 2, -doorH / 2 + 1, doorW - 4, doorH - 2);
      // Rushing white vacuum vent streaks
      ctx.strokeStyle = 'rgba(255, 245, 232, 0.9)';
      ctx.lineWidth = 1.6;
      const off = (timeSec * 28) % 12;
      for (const sx of [-8, 0, 8]) {
        ctx.beginPath();
        ctx.moveTo(sx, -10 + off * 0.5);
        ctx.lineTo(sx, 10 + off * 0.5);
        ctx.stroke();
      }
    } else {
      // Interior bulkhead OPEN -> clear walkway + emerald LEDs
      ctx.fillStyle = '#ece4d6';
      ctx.fillRect(-doorW / 2 + 4, -doorH / 2 + 1, doorW - 8, doorH - 2);
      ctx.fillStyle = '#8b7f75';
      ctx.fillRect(-doorW / 2 - 2, -doorH / 2 + 1, 7, doorH - 2);
      ctx.fillRect(doorW / 2 - 5, -doorH / 2 + 1, 7, doorH - 2);
      ctx.fillStyle = PALETTE.airlockOpen;
      ctx.beginPath();
      ctx.arc(-doorW / 2 + 1.5, 0, 2.3, 0, Math.PI * 2);
      ctx.arc(doorW / 2 - 1.5, 0, 2.3, 0, Math.PI * 2);
      ctx.fill();

      // Animated pressure bleed airflow streaks across open interior door
      if (Math.abs(al.bleedFlowKpa) > 1.2) {
        const dir = al.bleedFlowKpa > 0 ? 1 : -1;
        const offset = ((timeSec * 24) % 10) * dir;
        ctx.strokeStyle = 'rgba(110, 224, 240, 0.9)';
        ctx.lineWidth = 1.7;
        for (const sx of [-7, 0, 7]) {
          ctx.beginPath();
          ctx.moveTo(sx, -7 * dir + offset * 0.35);
          ctx.lineTo(sx, 7 * dir + offset * 0.35);
          ctx.stroke();
        }
      }
    }
  } else if (al.state === 'sealed') {
    if (isEva) {
      // Exterior EVA Airlock SEALED (nominal safe airtight cycling!) -> cool steel shutter + green-aqua seal light
      ctx.fillStyle = '#736c66';
      roundRect(ctx, -doorW / 2, -doorH / 2, doorW, doorH, 2.5);
      ctx.fill();
      ctx.strokeStyle = '#d6cbb8';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(-doorW / 2 + 3, -doorH / 2 + 2.5, doorW - 6, doorH - 5);
      ctx.fillStyle = '#52c89c';
      ctx.beginPath();
      ctx.arc(0, 0, 3, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Interior bulkhead SEALED -> Heavy locked blast shutter with diagonal amber hazard stripes!
      ctx.fillStyle = '#5e5047';
      roundRect(ctx, -doorW / 2, -doorH / 2, doorW, doorH, 2.5);
      ctx.fill();

      ctx.save();
      roundRect(ctx, -doorW / 2 + 1, -doorH / 2 + 1, doorW - 2, doorH - 2, 2);
      ctx.clip();
      ctx.fillStyle = PALETTE.airlockSealed;
      for (let sx = -doorW; sx < doorW; sx += 9) {
        ctx.beginPath();
        ctx.moveTo(sx, -doorH);
        ctx.lineTo(sx + 4.5, -doorH);
        ctx.lineTo(sx - 2.5, doorH);
        ctx.lineTo(sx - 7, doorH);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      // Center steel lock emblem (always upright even on vertical bulkheads!)
      ctx.save();
      if (al.orientation === 'v') ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = '#2d211b';
      roundRect(ctx, -7, -6, 14, 12, 3);
      ctx.fill();
      ctx.strokeStyle = '#ffd782';
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.fillStyle = '#ffd782';
      ctx.fillRect(-3, -0.8, 6, 4.5);
      ctx.strokeStyle = '#ffd782';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(0, -1, 2.2, Math.PI, 0);
      ctx.stroke();
      ctx.restore();
    }
  } else {
    // FAULTED / JAMMED airlock -> flickering crimson spark warning
    const flicker = 0.5 + 0.5 * Math.sin(timeSec * 14);
    ctx.fillStyle = '#6e433c';
    ctx.fillRect(-doorW / 2, -doorH / 2, doorW * 0.68, doorH);
    ctx.fillStyle = `rgba(239, 90, 82, ${0.55 + flicker * 0.45})`;
    ctx.beginPath();
    ctx.arc(5, 0, 5.2, 0, Math.PI * 2);
    ctx.fill();
  }

  if (isHovered) {
    ctx.strokeStyle = '#fff0b8';
    ctx.lineWidth = 2;
    roundRect(ctx, -doorW / 2 - 5, -doorH / 2 - 3, doorW + 10, doorH + 6, 5);
    ctx.stroke();
  }

  ctx.restore();
}
