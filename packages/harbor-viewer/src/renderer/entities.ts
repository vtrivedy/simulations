import {
  CaptainState,
  HarborTickFrame,
  MerchantShip,
  SeawallSegment,
  TraceTopology,
  WeatherState,
  WorldCallout
} from '../types';
import { drawGoodIcon, drawRepairHammer } from './icons';
import { PALETTE, rgba } from './palette';
import { WORLD_HEIGHT, WORLD_WIDTH } from './worldLayout';

export function drawSeawallSegments(
  ctx: CanvasRenderingContext2D,
  segments: SeawallSegment[],
  weather: WeatherState,
  animTime: number
): void {
  for (const seg of segments) {
    const ratio = Math.max(0, Math.min(1, seg.health / Math.max(1, seg.maxHealth)));
    const repairing = seg.repairingBy.length > 0;

    ctx.save();
    ctx.translate(seg.x, seg.y);
    ctx.rotate(seg.angle);

    const len = 58;
    const thick = 16;

    // Warm golden repair aura when crews reinforce the wall!
    if (repairing) {
      const pulse = 0.55 + 0.35 * Math.sin(animTime * 6);
      ctx.fillStyle = `rgba(245, 198, 86, ${pulse * 0.45})`;
      ctx.beginPath();
      ctx.roundRect(-len * 0.5 - 7, -thick * 0.5 - 7, len + 14, thick + 14, 9);
      ctx.fill();
    }

    // Soft ocean shadow
    ctx.fillStyle = 'rgba(12, 30, 38, 0.36)';
    ctx.beginPath();
    ctx.roundRect(-len * 0.5 + 3, -thick * 0.5 + 4, len, thick, 4);
    ctx.fill();

    // Draw 4 chunky interlocking stone rampart blocks
    const blocks = 4;
    const bw = len / blocks;
    for (let i = 0; i < blocks; i++) {
      // Crumble middle blocks if wall is nearly destroyed
      const blockAlive = ratio > 0.05 && (ratio > 0.25 || i !== 1) && (ratio > 0.12 || i !== 2);
      const bx = -len * 0.5 + i * bw + 1;
      if (!blockAlive) {
        // Rubble stones in water
        ctx.fillStyle = '#757f82';
        ctx.beginPath();
        ctx.arc(bx + bw * 0.4, 2, 3.5, 0, Math.PI * 2);
        ctx.arc(bx + bw * 0.72, -3, 2.8, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }

      // Base stone block
      ctx.fillStyle = ratio < 0.35 ? '#8e9394' : '#adb5b7';
      ctx.strokeStyle = '#4e585c';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(bx, -thick * 0.5, bw - 2, thick, 3);
      ctx.fill();
      ctx.stroke();

      // Sunlit coping highlight along top half
      ctx.fillStyle = ratio < 0.35 ? '#a5acad' : '#cdd4d6';
      ctx.fillRect(bx + 2, -thick * 0.5 + 2, bw - 6, thick * 0.42);

      // Visible jagged fracture cracks when damaged
      if (ratio < 0.75) {
        ctx.strokeStyle = PALETTE.stoneCrack;
        ctx.lineWidth = ratio < 0.4 ? 1.8 : 1.2;
        ctx.beginPath();
        ctx.moveTo(bx + bw * 0.32, -thick * 0.5 + 1);
        ctx.lineTo(bx + bw * 0.52, -1);
        ctx.lineTo(bx + bw * 0.38, thick * 0.5 - 1);
        ctx.stroke();
      }
      if (ratio < 0.42) {
        ctx.beginPath();
        ctx.moveTo(bx + bw * 0.72, -thick * 0.5 + 2);
        ctx.lineTo(bx + bw * 0.55, 2);
        ctx.lineTo(bx + bw * 0.78, thick * 0.5 - 2);
        ctx.stroke();
      }
    }

    // Crashing whitecap storm spray splashing against outer side of rampart!
    if (weather.stormIntensity > 0.32 || seg.underStress) {
      const intensity = Math.max(weather.stormIntensity, seg.underStress ? 0.65 : 0);
      for (let w = 0; w < 3; w++) {
        const phase = (animTime * 2.2 + seg.index * 0.4 + w * 0.33) % 1;
        const sx = -len * 0.35 + w * (len * 0.35);
        const sy = -thick * 0.5 - 4 - phase * 10;
        const sr = (3 + phase * 6) * intensity;
        ctx.fillStyle = `rgba(244, 247, 248, ${(1 - phase) * 0.75 * intensity})`;
        ctx.beginPath();
        ctx.arc(sx, sy, sr, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();

    // Compact health bar pill beside each seawall segment when damaged or repairing
    if (ratio < 0.96 || repairing) {
      const barW = 32;
      const barH = 5;
      const bx = seg.x - barW * 0.5;
      const by = seg.y + 16;
      ctx.save();
      ctx.fillStyle = 'rgba(20, 32, 38, 0.78)';
      ctx.beginPath();
      ctx.roundRect(bx - 2, by - 2, barW + 4, barH + 4, 4);
      ctx.fill();
      ctx.fillStyle =
        repairing
          ? PALETTE.sunGold
          : ratio > 0.6
          ? PALETTE.mintHealthy
          : ratio > 0.3
          ? PALETTE.amberWarn
          : PALETTE.coralDanger;
      ctx.beginPath();
      ctx.roundRect(bx, by, barW * ratio, barH, 2.5);
      ctx.fill();
      ctx.restore();
    }
  }
}

export interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function drawMerchantShips(
  ctx: CanvasRenderingContext2D,
  ships: MerchantShip[],
  tick: number,
  animTime: number
): RectBox[] {
  const cardBoxes: RectBox[] = [];
  for (const ship of ships) {
    const bob = Math.sin(animTime * 2.4 + ship.pierIndex * 1.7) * 1.8;
    const sx = ship.x;
    const sy = ship.y + bob;

    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(ship.heading);

    // Animated V-shaped wake when arriving or departing
    if (ship.state === 'arriving' || ship.state === 'departing') {
      ctx.save();
      for (let i = 0; i < 3; i++) {
        const p = (animTime * 1.5 + i * 0.33) % 1;
        ctx.strokeStyle = `rgba(244, 240, 226, ${(1 - p) * 0.55})`;
        ctx.lineWidth = 2.2 - p * 1.2;
        ctx.beginPath();
        ctx.moveTo(-26 - p * 28, -5 - p * 14);
        ctx.lineTo(-22 - p * 10, 0);
        ctx.lineTo(-26 - p * 28, 5 + p * 14);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Water shadow beneath hull
    ctx.fillStyle = 'rgba(10, 28, 36, 0.38)';
    ctx.beginPath();
    ctx.moveTo(32, 5);
    ctx.quadraticCurveTo(10, -14, -26, -11);
    ctx.lineTo(-30, 5);
    ctx.lineTo(-26, 21);
    ctx.quadraticCurveTo(10, 24, 32, 5);
    ctx.closePath();
    ctx.fill();

    // Wooden hull exterior
    ctx.fillStyle = '#8b562e';
    ctx.strokeStyle = '#4c2c16';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(30, 0);
    ctx.quadraticCurveTo(12, -16, -24, -14);
    ctx.lineTo(-28, 0);
    ctx.lineTo(-24, 14);
    ctx.quadraticCurveTo(12, 16, 30, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Warm timber inner deck
    ctx.fillStyle = '#c8925c';
    ctx.beginPath();
    ctx.moveTo(23, 0);
    ctx.quadraticCurveTo(9, -11.5, -21, -10);
    ctx.lineTo(-23, 0);
    ctx.lineTo(-21, 10);
    ctx.quadraticCurveTo(9, 11.5, 23, 0);
    ctx.closePath();
    ctx.fill();

    // Cargo hold hatch
    ctx.fillStyle = '#6c4223';
    ctx.beginPath();
    ctx.roundRect(-8, -6.5, 16, 13, 2);
    ctx.fill();
    // Little cargo boxes visible inside hold based on delivered items
    const totalDelivered = ship.manifest.reduce((acc, m) => acc + m.delivered, 0);
    for (let c = 0; c < Math.min(4, totalDelivered); c++) {
      ctx.fillStyle = c % 2 === 0 ? '#e3b567' : '#d26a4a';
      ctx.fillRect(-6 + (c % 2) * 7, -4.5 + Math.floor(c / 2) * 5.5, 5.5, 4.2);
    }

    // Mast & cream canvas sail (billowing when sailing, furled neatly when docked)
    ctx.fillStyle = '#faf1dc';
    ctx.strokeStyle = '#b9a684';
    ctx.lineWidth = 1.2;
    if (ship.state === 'docked' || ship.state === 'completed') {
      // Furled boom
      ctx.beginPath();
      ctx.roundRect(6, -13, 5, 26, 2.5);
      ctx.fill();
      ctx.stroke();
    } else {
      // Billowing wind-filled sail
      ctx.beginPath();
      ctx.moveTo(8, -17);
      ctx.quadraticCurveTo(19, 0, 8, 17);
      ctx.quadraticCurveTo(12, 0, 8, -17);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillStyle = '#4e311c';
    ctx.beginPath();
    ctx.arc(8, 0, 2.6, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();

    // Floating Crisp Order Tag with cargo icons + countdown ring on docked/completed ships!
    if (ship.state === 'docked' || ship.state === 'completed') {
      const box = drawShipOrderCard(ctx, ship, tick, cardBoxes);
      cardBoxes.push(box);
    }
  }
  return cardBoxes;
}

function drawShipOrderCard(
  ctx: CanvasRenderingContext2D,
  ship: MerchantShip,
  tick: number,
  placedCards: RectBox[]
): RectBox {
  const items = ship.manifest;
  const itemW = 54;
  ctx.save();
  ctx.font = '800 9.5px "Nunito", sans-serif';
  const nameWidth = ctx.measureText(ship.name).width;
  const payoutText = `+${ship.payout}c`;
  ctx.font = '800 9.5px "JetBrains Mono", monospace';
  const payoutWidth = ctx.measureText(payoutText).width;
  const headerMinW = nameWidth + payoutWidth + 56;
  const cardW = Math.max(128, headerMinW, items.length * itemW + 42);
  const cardH = 44;
  // Position neatly above the ship, clamped inside world bounds, avoiding overlap with other ship cards
  const cx = Math.min(WORLD_WIDTH - cardW * 0.5 - 8, Math.max(cardW * 0.5 + 8, ship.x + 2));
  let cy = Math.max(46, ship.y - 44);
  for (const prev of placedCards) {
    const candidate: RectBox = { x: cx - cardW * 0.5, y: cy - cardH * 0.5, w: cardW, h: cardH + 6 };
    if (rectsOverlap(candidate, prev, 4)) {
      cy = Math.max(36, prev.y - cardH * 0.5 - 8);
    }
  }
  const left = cx - cardW * 0.5;
  const top = cy - cardH * 0.5;

  const totalWindow = Math.max(1, ship.departTick - ship.arrivalTick);
  const remaining = Math.max(0, ship.departTick - tick);
  const timeFrac = Math.max(0, Math.min(1, remaining / totalWindow));
  const done = ship.state === 'completed' || items.every((m) => m.delivered >= m.needed);

  // Drop shadow
  ctx.fillStyle = 'rgba(14, 30, 38, 0.28)';
  ctx.beginPath();
  ctx.roundRect(left + 2, top + 4, cardW, cardH, 10);
  ctx.fill();

  // Warm cream parchment card
  ctx.fillStyle = done ? 'rgba(229, 248, 236, 0.96)' : 'rgba(252, 246, 232, 0.96)';
  ctx.strokeStyle = done ? '#45a872' : timeFrac < 0.28 ? '#d9534f' : '#b89464';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.roundRect(left, top, cardW, cardH, 10);
  ctx.fill();
  ctx.stroke();

  // Pointer triangle toward ship
  ctx.fillStyle = done ? 'rgba(229, 248, 236, 0.96)' : 'rgba(252, 246, 232, 0.96)';
  ctx.beginPath();
  ctx.moveTo(cx - 5, top + cardH);
  ctx.lineTo(cx + 5, top + cardH);
  ctx.lineTo(cx, top + cardH + 6);
  ctx.closePath();
  ctx.fill();

  // Ship name & payout header strip
  ctx.font = '800 9.5px "Nunito", sans-serif';
  ctx.fillStyle = '#2b3d46';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(ship.name, left + 9, top + 11);

  ctx.font = '800 9.5px "JetBrains Mono", monospace';
  ctx.fillStyle = '#a66b14';
  ctx.textAlign = 'right';
  ctx.fillText(payoutText, left + cardW - 32, top + 11);

  // Manifest cargo icons + counts
  items.forEach((m, idx) => {
    const ix = left + 18 + idx * itemW;
    const iy = top + 30;
    drawGoodIcon(ctx, m.good, ix, iy, 7.2);
    const fulfilled = m.delivered >= m.needed;
    ctx.font = '800 10px "JetBrains Mono", monospace';
    ctx.fillStyle = fulfilled ? '#2a8c57' : '#2f3f47';
    ctx.textAlign = 'left';
    ctx.fillText(`${m.delivered}/${m.needed}`, ix + 10, iy + 0.5);
  });

  // Circular countdown progress ring on the right side
  const rx = left + cardW - 16;
  const ry = top + 22;
  const rr = 10.5;
  ctx.strokeStyle = 'rgba(40, 56, 64, 0.14)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(rx, ry, rr, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = done ? '#45a872' : timeFrac > 0.45 ? '#3da08b' : timeFrac > 0.22 ? '#e8983e' : '#d9534f';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(rx, ry, rr, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (done ? 1 : timeFrac));
  ctx.stroke();

  ctx.font = '800 8px "JetBrains Mono", monospace';
  ctx.fillStyle = done ? '#2a8c57' : '#26363e';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(done ? '✓' : `${remaining}`, rx, ry + 0.5);

  ctx.restore();
  return { x: left, y: top, w: cardW, h: cardH + 6 };
}

function shortCaptainName(name: string): string {
  return name.replace(/^Captain\s+/i, '');
}

export function drawCaptains(
  ctx: CanvasRenderingContext2D,
  captains: CaptainState[],
  selectedCaptainId: string | null,
  animTime: number,
  avoidBoxes: RectBox[] = []
): void {
  // Draw DM whisper lines faintly between speaking sender & recipient
  for (const cap of captains) {
    if (cap.speech && cap.speech.channel === 'dm' && cap.speech.to) {
      const target = captains.find((c) => c.id === cap.speech?.to);
      if (target) {
        ctx.save();
        ctx.strokeStyle = 'rgba(242, 193, 90, 0.55)';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 5]);
        ctx.beginPath();
        ctx.moveTo(cap.x, cap.y);
        ctx.lineTo(target.x, target.y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
    }
  }

  // Painter's sort captains by Y so lower characters overlap upper ones naturally
  const sorted = captains.slice().sort((a, b) => a.y - b.y);

  for (const cap of sorted) {
    const isSelected = cap.id === selectedCaptainId;
    const walkBob = cap.moving ? Math.abs(Math.sin(animTime * 11 + cap.x * 0.08)) * 3.2 : Math.sin(animTime * 2.5 + cap.x) * 0.7;
    const y = cap.y - walkBob;

    ctx.save();

    // Selection sunlight halo
    if (isSelected) {
      const pulse = 1 + Math.sin(animTime * 5) * 0.08;
      ctx.strokeStyle = '#f8d375';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(cap.x, cap.y + 1, 18.5 * pulse, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(248, 211, 117, 0.18)';
      ctx.fill();
    }

    // Ground contact shadow
    ctx.fillStyle = 'rgba(15, 30, 36, 0.34)';
    ctx.beginPath();
    ctx.ellipse(cap.x + 2, cap.y + 8, 12.5, 6.5, 0, 0, Math.PI * 2);
    ctx.fill();

    // Action progress ring around captain when working (harvesting, repairing, crafting, loading)
    if (cap.action !== 'idle' && cap.action !== 'move' && cap.actionProgress > 0) {
      ctx.strokeStyle = 'rgba(255, 250, 238, 0.35)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cap.x, cap.y + 1, 16, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = cap.action === 'repair' ? '#f2c15a' : '#74e0a8';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cap.x, cap.y + 1, 16, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * cap.actionProgress);
      ctx.stroke();
    }

    // Stylized Overcooked-style top-down Captain Avatar
    ctx.save();
    ctx.translate(cap.x, y);

    // Coat / shoulders body
    ctx.fillStyle = cap.color;
    ctx.strokeStyle = '#232f35';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.ellipse(0, 1.5, 11.5, 9.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Subtle coat highlight
    ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.beginPath();
    ctx.ellipse(-3, -1.5, 5.5, 3.8, -0.3, 0, Math.PI * 2);
    ctx.fill();

    // Head
    ctx.fillStyle = '#f4d3b2';
    ctx.strokeStyle = '#3a2b20';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.arc(0, -3.5, 6.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Sailor cap / maritime hat (distinct top-down crown + visor)
    ctx.fillStyle = cap.hatColor;
    ctx.strokeStyle = '#232f35';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.ellipse(0, -6.2, 7.6, 5.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // Hat band
    ctx.fillStyle = cap.color;
    ctx.beginPath();
    ctx.arc(0, -6.5, 3.2, 0, Math.PI * 2);
    ctx.fill();

    // Visibly carried cargo OR repair hammer held in front of the captain!
    const holdX = Math.cos(cap.facing) * 12;
    const holdY = Math.sin(cap.facing) * 9 + 1;
    if (cap.action === 'repair') {
      const swing = Math.sin(animTime * 14) * 0.55;
      drawRepairHammer(ctx, holdX, holdY, 8.2, -0.5 + swing);
    } else if (cap.carriedGood) {
      // Soft halo under carried item for crisp readability
      ctx.fillStyle = 'rgba(250, 243, 227, 0.9)';
      ctx.beginPath();
      ctx.arc(holdX, holdY, 8.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(35, 47, 53, 0.45)';
      ctx.lineWidth = 1;
      ctx.stroke();
      drawGoodIcon(ctx, cap.carriedGood, holdX, holdY, 7.2);
    }

    ctx.restore();
    ctx.restore();
  }

  // Separate top pass for captain name pills with collision stagger so names NEVER clip each other
  const placedNameBoxes: RectBox[] = [];
  for (const cap of sorted) {
    const isSelected = cap.id === selectedCaptainId;
    const baseLabel = shortCaptainName(cap.name);
    const label = cap.specialty ? `${cap.specialty.icon} ${baseLabel}` : baseLabel;
    ctx.save();
    ctx.font = '800 9.5px "Nunito", sans-serif';
    const nameW = ctx.measureText(label).width + 12;
    const nameH = 15;
    const nx = Math.max(8, Math.min(WORLD_WIDTH - nameW - 8, cap.x - nameW * 0.5));
    let ny = cap.y + 12;
    for (const prev of placedNameBoxes) {
      const ovX = nx < prev.x + prev.w + 2 && nx + nameW + 2 > prev.x;
      const ovY = ny < prev.y + prev.h + 1 && ny + nameH + 1 > prev.y;
      if (ovX && ovY) {
        ny = prev.y + prev.h + 2;
      }
    }
    placedNameBoxes.push({ x: nx, y: ny, w: nameW, h: nameH });

    ctx.fillStyle = isSelected ? 'rgba(242, 193, 90, 0.96)' : 'rgba(24, 36, 42, 0.88)';
    ctx.beginPath();
    ctx.roundRect(nx, ny, nameW, nameH, 6);
    ctx.fill();
    ctx.fillStyle = isSelected ? '#1d292f' : '#faf3e3';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, nx + nameW * 0.5, ny + nameH * 0.5 + 0.5);
    ctx.restore();
  }

  // Draw floating comic speech bubbles ABOVE all captains (at most 1 per district, max 2 total, avoiding ship cards & names!)
  drawSpeechBubbles(ctx, sorted, selectedCaptainId, [...avoidBoxes, ...placedNameBoxes]);
}

function rectsOverlap(a: RectBox, b: RectBox, pad = 4): boolean {
  return a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y;
}

function drawSpeechBubbles(
  ctx: CanvasRenderingContext2D,
  captains: CaptainState[],
  selectedCaptainId: string | null,
  avoidBoxes: RectBox[]
): void {
  const placedBoxes: RectBox[] = [...avoidBoxes];

  // Cap to at most 1 bubble per district and 2 simultaneous bubbles on map so real traces never clutter!
  const speakers = captains
    .filter((c) => c.speech && c.speech.text)
    .sort((a, b) => {
      if (a.id === selectedCaptainId) return -1;
      if (b.id === selectedCaptainId) return 1;
      return (b.speech?.tick ?? 0) - (a.speech?.tick ?? 0);
    });

  const shown: CaptainState[] = [];
  const usedZones = new Set<string>();
  for (const sp of speakers) {
    if (shown.length >= 2) break;
    if (sp.id !== selectedCaptainId && usedZones.has(sp.zone)) continue;
    if (shown.some((s) => s.speech?.text === sp.speech?.text)) continue;
    shown.push(sp);
    usedZones.add(sp.zone);
  }

  for (const cap of shown) {
    if (!cap.speech || !cap.speech.text) continue;
    const isDm = cap.speech.channel === 'dm';
    const prefix = isDm ? `🔒 ` : '';
    const rawText = `${prefix}${cap.speech.text}`;

    ctx.save();
    ctx.font = '700 10.2px "Nunito", sans-serif';
    const padX = 11;
    const maxBubbleW = 210;
    const maxTextW = maxBubbleW - padX * 2;
    let text = rawText;
    while (text.length > 6 && ctx.measureText(text).width > maxTextW) {
      text = text.slice(0, -2).trimEnd() + '…';
    }
    const textW = ctx.measureText(text).width;
    const bw = Math.min(maxBubbleW, Math.max(76, textW + padX * 2));
    const bh = 24;

    // Try candidate anchor positions (above, shifted left, shifted right, higher above, below) to avoid ship cards & labels!
    const candidates = [
      { bx: cap.x - bw * 0.5, by: cap.y - 46 },
      { bx: cap.x - bw - 14, by: cap.y - 34 },
      { bx: cap.x + 14, by: cap.y - 34 },
      { bx: cap.x - bw * 0.5, by: cap.y - 78 },
      { bx: cap.x - bw * 0.5, by: cap.y + 32 }
    ].map((c) => ({
      bx: Math.max(12, Math.min(WORLD_WIDTH - bw - 12, c.bx)),
      by: Math.max(14, Math.min(WORLD_HEIGHT - bh - 14, c.by))
    }));

    let chosen = candidates[0];
    for (const cand of candidates) {
      const box: RectBox = { x: cand.bx, y: cand.by, w: bw, h: bh };
      if (!placedBoxes.some((prev) => rectsOverlap(box, prev, 4))) {
        chosen = cand;
        break;
      }
    }
    const bx = chosen.bx;
    const by = chosen.by;
    placedBoxes.push({ x: bx, y: by, w: bw, h: bh });

    // Soft comic drop shadow
    ctx.fillStyle = 'rgba(14, 28, 36, 0.28)';
    ctx.beginPath();
    ctx.roundRect(bx + 2, by + 3, bw, bh, 11);
    ctx.fill();

    // Warm ivory comic speech bubble
    ctx.fillStyle = isDm ? '#fff6dd' : '#fffdf7';
    ctx.strokeStyle = isDm ? '#d99a32' : cap.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 11);
    ctx.fill();
    ctx.stroke();

    // Pointer tail toward captain's head
    const tailX = Math.max(bx + 12, Math.min(bx + bw - 12, cap.x));
    ctx.fillStyle = isDm ? '#fff6dd' : '#fffdf7';
    ctx.beginPath();
    ctx.moveTo(tailX - 5, by + bh - 1);
    ctx.lineTo(tailX + 5, by + bh - 1);
    ctx.lineTo(tailX, by + bh + 6.5);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = isDm ? '#d99a32' : cap.color;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(tailX - 5, by + bh);
    ctx.lineTo(tailX, by + bh + 6.5);
    ctx.lineTo(tailX + 5, by + bh);
    ctx.stroke();

    // Crisp espresso text
    ctx.fillStyle = '#1f2d34';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + bw * 0.5, by + bh * 0.5 + 0.5);

    ctx.restore();
  }
}

export function drawCallouts(
  ctx: CanvasRenderingContext2D,
  callouts: WorldCallout[],
  currentTick: number
): void {
  for (const c of callouts) {
    const age = currentTick - c.tick;
    if (age < 0 || age > 5) continue;
    const alpha = Math.max(0, 1 - age / 5.5);
    const lift = age * 6.5;
    const bg =
      c.tone === 'coin'
        ? '#f2c15a'
        : c.tone === 'repair'
        ? '#5bc489'
        : c.tone === 'warn' || c.tone === 'storm'
        ? '#e06353'
        : '#faf0dc';
    const fg = c.tone === 'warn' || c.tone === 'storm' ? '#fff9f2' : '#1e2c34';

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = '800 10px "Nunito", sans-serif';
    const tw = ctx.measureText(c.text).width + 12;
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(c.x - tw * 0.5, c.y - 24 - lift, tw, 18, 8);
    ctx.fill();
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(c.text, c.x, c.y - 15 - lift);
    ctx.restore();
  }
}

export function drawWeatherAndAtmosphere(
  ctx: CanvasRenderingContext2D,
  weather: WeatherState,
  animTime: number,
  viewW: number,
  viewH: number
): void {
  const storm = weather.stormIntensity;

  ctx.save();

  // Gentle gliding coastal seagulls in calm/breezy weather
  if (storm < 0.45) {
    const gullAlpha = (1 - storm / 0.45) * 0.82;
    ctx.strokeStyle = `rgba(252, 248, 238, ${gullAlpha})`;
    ctx.lineWidth = 1.7;
    ctx.lineCap = 'round';
    for (let i = 0; i < 4; i++) {
      const gx = ((animTime * (18 + i * 3) + i * 310) % (viewW + 140)) - 70;
      const gy = 95 + i * (viewH * 0.19) + Math.sin(animTime * 1.4 + i * 2) * 18;
      const flap = Math.sin(animTime * 6.5 + i * 1.9) * 3;
      ctx.beginPath();
      ctx.moveTo(gx - 6, gy + flap);
      ctx.quadraticCurveTo(gx - 2, gy - 3, gx, gy);
      ctx.quadraticCurveTo(gx + 2, gy - 3, gx + 6, gy + flap);
      ctx.stroke();
    }
  }

  // Soft sunlit drifting cloud shadows / moody storm clouds across full viewport
  const cloudCount = storm > 0.35 ? 8 : 3;
  for (let i = 0; i < cloudCount; i++) {
    const speed = 12 + storm * 26 + (i % 3) * 5;
    const cx = ((animTime * speed + i * 240) % (viewW + 320)) - 160;
    const cy = 90 + (i * 117) % Math.max(200, viewH - 160);
    const scale = 0.85 + (i % 3) * 0.34 + storm * 0.3;

    ctx.fillStyle = `rgba(12, 34, 46, ${0.05 + storm * 0.07})`;
    drawCloudPuff(ctx, cx + 18, cy + 24, scale);

    ctx.fillStyle =
      storm > 0.45
        ? `rgba(175, 196, 208, ${0.13 + storm * 0.17})`
        : `rgba(255, 252, 245, 0.16)`;
    drawCloudPuff(ctx, cx, cy, scale);
  }

  // Full-bleed storm-dusk cool tint + slanted silvery rain streaks (zero rectangular seams!)
  if (storm > 0.25) {
    const rainPower = (storm - 0.25) / 0.75;
    ctx.fillStyle = rgba('#0d2433', rainPower * 0.19);
    ctx.fillRect(0, 0, viewW, viewH);

    ctx.strokeStyle = `rgba(214, 236, 246, ${0.18 + rainPower * 0.28})`;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    const drops = Math.round(45 + rainPower * 100);
    for (let i = 0; i < drops; i++) {
      const rx = ((i * 97 + animTime * 320) % (viewW + 140)) - 70;
      const ry = ((i * 71 + animTime * 590) % (viewH + 100)) - 50;
      ctx.moveTo(rx, ry);
      ctx.lineTo(rx - 10 - rainPower * 6, ry + 20 + rainPower * 10);
    }
    ctx.stroke();
  }

  // Harbor Flood tint if seawall failed during storm surge
  if (weather.flooded) {
    ctx.fillStyle = 'rgba(180, 42, 42, 0.16)';
    ctx.fillRect(0, 0, viewW, viewH);
  }

  ctx.restore();
}

function drawCloudPuff(ctx: CanvasRenderingContext2D, x: number, y: number, s: number): void {
  ctx.beginPath();
  ctx.arc(x, y, 28 * s, 0, Math.PI * 2);
  ctx.arc(x + 24 * s, y - 8 * s, 24 * s, 0, Math.PI * 2);
  ctx.arc(x + 48 * s, y + 2 * s, 22 * s, 0, Math.PI * 2);
  ctx.arc(x - 24 * s, y + 4 * s, 20 * s, 0, Math.PI * 2);
  ctx.fill();
}

export function renderHarborFrame(
  ctx: CanvasRenderingContext2D,
  frame: HarborTickFrame,
  canvasWidth: number,
  canvasHeight: number,
  drawerOpen: boolean,
  selectedCaptainId: string | null,
  animTime: number,
  topology?: TraceTopology
): { scale: number; offsetX: number; offsetY: number } {
  // 1. Paint full-bleed ocean across entire viewport (so water peeks behind floating HUD!)
  drawOcean(ctx, canvasWidth, canvasHeight, frame.weather, animTime);

  // 2. Compute clean centered framing inside the unobstructed play area
  const padTop = 72;
  const padBottom = 72;
  const padLeft = 18;
  const padRight = drawerOpen ? 310 : 18;
  const availW = Math.max(320, canvasWidth - padLeft - padRight);
  const availH = Math.max(240, canvasHeight - padTop - padBottom);
  const worldW = topology?.width ?? WORLD_WIDTH;
  const worldH = topology?.height ?? WORLD_HEIGHT;
  const scale = Math.min(availW / worldW, availH / worldH);
  const offsetX = padLeft + (availW - worldW * scale) * 0.5;
  const offsetY = padTop + (availH - worldH * scale) * 0.5;

  ctx.save();
  ctx.translate(offsetX, offsetY);
  ctx.scale(scale, scale);

  // 3. Islands, bridges, piers, pine forests, shoal fish, quarry, village, lighthouse
  drawArchipelagoTerrain(ctx, frame.commons, frame.weather, animTime, topology);

  // 4. Coastal Seawall ramparts (with cracks, whitecap waves & golden repair glow)
  drawSeawallSegments(ctx, frame.seawall, frame.weather, animTime);

  // 5. Merchant ships + wakes + floating manifest cards
  const shipCardBoxes = drawMerchantShips(ctx, frame.ships, frame.tick, animTime);

  // 6. Expressive captain avatars + carried cargo + non-overlapping names & speech bubbles
  drawCaptains(ctx, frame.captains, selectedCaptainId, animTime, shipCardBoxes);

  // 7. Rising game callouts (always rendered above speech bubbles)
  drawCallouts(ctx, frame.callouts.filter((c) => c.tone !== 'storm'), frame.tick);

  ctx.restore();

  // 8. Full-bleed weather & atmosphere (gulls, clouds, storm rain across entire viewport!)
  drawWeatherAndAtmosphere(ctx, frame.weather, animTime, canvasWidth, canvasHeight);

  // 9. Top-layer crisis banner (Storm Surge / Harbor Flooded) — never obscured by bubbles or rain!
  if (frame.weather.flooded || frame.weather.phase === 'storm_surge') {
    const isFlood = frame.weather.flooded;
    const bannerText = isFlood ? '🌊 HARBOR FLOODED — SEAWALL BREACHED' : '⛈ STORM SURGE — DEFEND THE SEAWALL';
    const cx = padLeft + availW * 0.5;
    const cy = padTop + 16;
    ctx.save();
    ctx.font = '800 11.5px "Nunito", sans-serif';
    const tw = ctx.measureText(bannerText).width + 26;
    ctx.fillStyle = isFlood ? 'rgba(176, 38, 38, 0.92)' : 'rgba(32, 60, 78, 0.9)';
    ctx.strokeStyle = isFlood ? 'rgba(255, 178, 168, 0.8)' : 'rgba(242, 193, 90, 0.72)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(cx - tw * 0.5, cy - 13, tw, 26, 999);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff9ef';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(bannerText, cx, cy + 0.5);
    ctx.restore();
  }

  return { scale, offsetX, offsetY };
}

// Re-export so callers only need renderHarborFrame
import { drawArchipelagoTerrain, drawOcean } from './terrain';
