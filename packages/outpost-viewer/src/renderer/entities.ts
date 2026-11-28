import type { CrewSnapshot, ItemKind, ShuttleSnapshot, TickFrame } from '../types';
import { getCrewTheme, ITEM_STYLE, PALETTE } from './palette';
import { roundRect } from './martianExterior';

/**
 * Draws the Retro-Futuristic Orbital Cargo Shuttle (landing thrusters, docked fuselage + open cargo bay,
 * and floating Cargo Manifest Card), Expressive Astronaut Crew Avatars with carried cargo & suit-O2 arcs,
 * and Capped Non-Overlapping Floating Comic Speech Bubbles (max 2 on map, zero center overlap!).
 */
export function drawShuttleAndCrew(
  ctx: CanvasRenderingContext2D,
  frame: TickFrame,
  timeSec: number,
  selectedCrewId: string | null,
  hoveredCrewId: string | null
): void {
  const obstacleRects: Array<{ x: number; y: number; w: number; h: number }> = [];

  // 1. Orbital Cargo Shuttle(s) on/above Launchpad
  // Only render shuttles that are docked, departing nearby, or on final approach (<= 16 ticks out).
  // And only render ONE floating Manifest Card (preferring the docked shuttle, else nearest approaching <= 20t).
  const dockedShuttle = frame.shuttles.find((s) => s.phase === 'docked') ?? null;
  const nearApproaching =
    !dockedShuttle
      ? frame.shuttles
          .filter((s) => s.phase === 'approaching' && s.ticksRemaining <= 20)
          .sort((a, b) => a.ticksRemaining - b.ticksRemaining)[0] ?? null
      : null;
  const manifestShuttleId = dockedShuttle?.id ?? nearApproaching?.id ?? null;

  for (const shuttle of frame.shuttles) {
    if (shuttle.phase === 'departed') {
      const sinceDep = frame.tick - shuttle.departureTick;
      if (sinceDep < 0 || sinceDep > 8) continue;
    }
    // Wait until pad is clear before showing an approaching shuttle descending cleanly onto Pad-01
    if (shuttle.phase === 'approaching' && (dockedShuttle || shuttle.ticksRemaining > 14)) continue;

    const renderShuttle: ShuttleSnapshot =
      shuttle.phase === 'approaching'
        ? {
            ...shuttle,
            x: 920,
            y: 192 + (1 - Math.min(14, Math.max(0, shuttle.ticksRemaining)) / 14) * 166,
          }
        : shuttle.phase === 'docked'
        ? { ...shuttle, x: 920, y: 358 }
        : {
            ...shuttle,
            x: 920,
            y: 358 - Math.max(0, frame.tick - shuttle.departureTick) * 48,
          };

    const showCard = shuttle.id === manifestShuttleId;
    const cardRect = drawOrbitalShuttle(ctx, renderShuttle, timeSec, showCard);
    obstacleRects.push({ x: renderShuttle.x - 42, y: renderShuttle.y - 52, w: 84, h: 98 });
    if (cardRect) obstacleRects.push(cardRect);
  }

  // Protect launchpad header & solar farm header from speech bubbles
  obstacleRects.push({ x: 852, y: 214, w: 136, h: 28 });
  obstacleRects.push({ x: 670, y: 48, w: 304, h: 112 });

  // 2. Expressive Top-Down Astronaut Crew Avatars (sorted by y for natural 2.5D overlap)
  const sortedCrew = [...frame.crew].sort((a, b) => a.y - b.y);
  for (const member of sortedCrew) {
    drawAstronautAvatar(
      ctx,
      member,
      timeSec,
      member.id === selectedCrewId,
      member.id === hoveredCrewId
    );
    obstacleRects.push({ x: member.x - 24, y: member.y - 22, w: 48, h: 52 });
  }

  // 3. Capped Non-Overlapping Floating Comic Speech Bubbles (max 2, zero center or manifest overlap)
  drawSpeechBubbles(ctx, frame, obstacleRects);
}

function drawOrbitalShuttle(
  ctx: CanvasRenderingContext2D,
  shuttle: ShuttleSnapshot,
  timeSec: number,
  showManifestCard: boolean
): { x: number; y: number; w: number; h: number } | null {
  const sx = shuttle.x;
  const sy = shuttle.y;
  const thrustersOn = shuttle.phase === 'approaching' || shuttle.phase === 'departed';

  ctx.save();
  ctx.translate(sx, sy);

  // Swirling Martian dust kick-up ring & landing shadow when close to pad
  if (thrustersOn) {
    const pulse = 0.65 + 0.35 * Math.sin(timeSec * 14);
    ctx.fillStyle = `rgba(226, 148, 92, ${0.32 * pulse})`;
    ctx.beginPath();
    ctx.ellipse(0, 44, 46 + pulse * 10, 18 + pulse * 4, 0, 0, Math.PI * 2);
    ctx.fill();

    // Animated retro-futuristic rocket thruster plumes (twin bells)
    for (const tx of [-12, 12]) {
      const flameH = 26 + Math.sin(timeSec * 24 + tx) * 7;
      ctx.fillStyle = PALETTE.shuttleFlameOuter;
      ctx.beginPath();
      ctx.moveTo(tx - 7, 26);
      ctx.quadraticCurveTo(tx, 26 + flameH + 8, tx + 7, 26);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = PALETTE.shuttleFlameInner;
      ctx.beginPath();
      ctx.moveTo(tx - 3.8, 26);
      ctx.quadraticCurveTo(tx, 26 + flameH * 0.68, tx + 3.8, 26);
      ctx.closePath();
      ctx.fill();
    }
  } else {
    // Ground drop shadow under docked shuttle
    ctx.fillStyle = 'rgba(46, 22, 12, 0.36)';
    ctx.beginPath();
    ctx.ellipse(6, 12, 34, 40, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Deployable landing struts
  ctx.strokeStyle = '#534740';
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-18, 18);
  ctx.lineTo(-30, 32);
  ctx.moveTo(18, 18);
  ctx.lineTo(30, 32);
  ctx.stroke();
  ctx.fillStyle = '#3f342e';
  ctx.fillRect(-35, 30, 10, 4);
  ctx.fillRect(25, 30, 10, 4);

  // Flared retro delta fins (vermilion Mars Horizon accent!)
  ctx.fillStyle = PALETTE.shuttleStripe;
  ctx.beginPath();
  ctx.moveTo(-18, 0);
  ctx.lineTo(-34, 24);
  ctx.lineTo(-16, 24);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(18, 0);
  ctx.lineTo(34, 24);
  ctx.lineTo(16, 24);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#47251c';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Cream Retro-Futuristic Fuselage Body
  const hullGrad = ctx.createLinearGradient(-22, -40, 22, 26);
  hullGrad.addColorStop(0, '#fff9ef');
  hullGrad.addColorStop(0.55, PALETTE.shuttleHull);
  hullGrad.addColorStop(1, PALETTE.shuttleShade);
  ctx.fillStyle = hullGrad;
  ctx.beginPath();
  ctx.moveTo(0, -44);
  ctx.bezierCurveTo(18, -32, 22, -6, 20, 26);
  ctx.lineTo(-20, 26);
  ctx.bezierCurveTo(-22, -6, -18, -32, 0, -44);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#4a382e';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Vermilion nose cone tip & belly livery stripe
  ctx.fillStyle = PALETTE.shuttleStripe;
  ctx.beginPath();
  ctx.moveTo(0, -44);
  ctx.quadraticCurveTo(9, -36, 11, -28);
  ctx.lineTo(-11, -28);
  ctx.quadraticCurveTo(-9, -36, 0, -44);
  ctx.closePath();
  ctx.fill();

  ctx.fillRect(-19.5, 13, 39, 5);

  // Dark curved cockpit visor glass with sky highlight
  ctx.fillStyle = PALETTE.shuttleWindow;
  ctx.beginPath();
  ctx.arc(0, -14, 9.5, Math.PI, 0);
  ctx.lineTo(9.5, -10);
  ctx.lineTo(-9.5, -10);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#8de0eb';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(-2, -14, 6, Math.PI * 1.15, Math.PI * 1.65);
  ctx.stroke();

  // Open cargo hatch bay on docked shuttle showing loaded golden crates
  ctx.fillStyle = shuttle.phase === 'docked' ? '#433833' : '#d8ccb8';
  roundRect(ctx, -11, -4, 22, 14, 3);
  ctx.fill();
  if (shuttle.phase === 'docked') {
    const totalFilled = shuttle.manifest.reduce((acc, m) => acc + m.delivered, 0);
    for (let i = 0; i < Math.min(3, totalFilled); i++) {
      ctx.fillStyle = ITEM_STYLE.payload.color;
      ctx.fillRect(-8 + i * 6, -1, 4.5, 8);
    }
  }

  // Twin engine nozzles
  ctx.fillStyle = '#4a3d36';
  roundRect(ctx, -16, 24, 10, 5, 2);
  ctx.fill();
  roundRect(ctx, 6, 24, 10, 5, 2);
  ctx.fill();

  ctx.restore();

  // Floating Cargo Manifest Card (only for the primary docked or final-approach shuttle!)
  if (showManifestCard && (shuttle.phase === 'docked' || shuttle.phase === 'approaching')) {
    return drawShuttleManifestCard(ctx, shuttle);
  }
  return null;
}

function drawShuttleManifestCard(
  ctx: CanvasRenderingContext2D,
  shuttle: ShuttleSnapshot
): { x: number; y: number; w: number; h: number } {
  const cardW = 136;
  const rows = Math.max(1, shuttle.manifest.length);
  const cardH = 34 + rows * 16;
  // Position neatly inside the lower half of the concrete Launchpad (below shuttle landing gear)
  const cx = Math.min(986 - cardW, Math.max(852, shuttle.x - cardW / 2));
  const cy = Math.min(526 - cardH, Math.max(418, shuttle.y + 44));

  ctx.save();
  ctx.fillStyle = 'rgba(42, 25, 19, 0.94)';
  roundRect(ctx, cx, cy, cardW, cardH, 9);
  ctx.fill();
  ctx.strokeStyle = shuttle.completed
    ? 'rgba(94, 201, 146, 0.85)'
    : shuttle.phase === 'docked'
    ? 'rgba(87, 199, 212, 0.78)'
    : 'rgba(245, 185, 82, 0.68)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Short crisp callsign (e.g., "ARES-01" or "PHOBOS") + Countdown so they never collide
  const shortCallsign = shuttle.name.split(/[\s"]/)[0].slice(0, 10);
  ctx.fillStyle = '#fcf3e4';
  ctx.font = '800 9.5px "Nunito", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(shortCallsign, cx + 8, cy + 12);

  const timerText =
    shuttle.completed
      ? 'FULL ✓'
      : shuttle.phase === 'approaching'
      ? `IN T-${shuttle.ticksRemaining}`
      : `DEP T-${shuttle.ticksRemaining}`;
  ctx.fillStyle = shuttle.completed ? '#8feab8' : shuttle.phase === 'docked' ? '#7ce2ec' : '#fbd484';
  ctx.font = '800 9px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.fillText(timerText, cx + cardW - 8, cy + 12);

  // Subtle divider
  ctx.strokeStyle = 'rgba(246, 224, 192, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx + 7, cy + 22);
  ctx.lineTo(cx + cardW - 7, cy + 22);
  ctx.stroke();

  // Manifest items
  shuttle.manifest.forEach((m, idx) => {
    const ry = cy + 32 + idx * 16;
    const st = ITEM_STYLE[m.item];
    ctx.fillStyle = st.color;
    ctx.beginPath();
    ctx.arc(cx + 13, ry, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ead8c0';
    ctx.font = '700 9.5px "Nunito", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(st.label, cx + 22, ry + 0.5);

    ctx.fillStyle = m.delivered >= m.required ? '#8feab8' : '#fcf3e4';
    ctx.font = '800 9.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.fillText(`${m.delivered}/${m.required}`, cx + cardW - 44, ry + 0.5);

    ctx.fillStyle = '#f5c362';
    ctx.font = '700 8.5px "JetBrains Mono", monospace';
    ctx.fillText(`${m.unitPayout}cr`, cx + cardW - 8, ry + 0.5);
  });

  ctx.restore();
  return { x: cx, y: cy, w: cardW, h: cardH };
}

function drawAstronautAvatar(
  ctx: CanvasRenderingContext2D,
  crew: CrewSnapshot,
  timeSec: number,
  isSelected: boolean,
  isHovered: boolean
): void {
  const theme = getCrewTheme(crew.colorIndex);
  const suitColor = crew.color || theme.suit;
  const moving = crew.activity === 'moving';
  const working =
    crew.activity === 'extracting' ||
    crew.activity === 'crafting' ||
    crew.activity === 'repairing' ||
    crew.activity === 'refueling' ||
    crew.activity === 'loading';

  const walkCycle = moving ? Math.sin(timeSec * 12 + crew.colorIndex) : 0;
  const bobY = working ? Math.sin(timeSec * 8 + crew.colorIndex) * 1.6 : Math.abs(walkCycle) * -1.4;

  ctx.save();
  ctx.translate(crew.x, crew.y);

  // Selection / Hover halo
  if (isSelected || isHovered) {
    ctx.strokeStyle = isSelected ? '#ffd573' : 'rgba(255, 232, 168, 0.7)';
    ctx.lineWidth = isSelected ? 2.5 : 1.8;
    ctx.beginPath();
    ctx.arc(0, 0, 21, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Incapacitated SOS pulsing alert ring
  if (crew.incapacitated) {
    const pulse = 0.5 + 0.5 * Math.sin(timeSec * 9);
    ctx.fillStyle = `rgba(239, 90, 82, ${0.22 + pulse * 0.25})`;
    ctx.beginPath();
    ctx.arc(0, 0, 22, 0, Math.PI * 2);
    ctx.fill();
  }

  // Soft ground shadow
  ctx.fillStyle = 'rgba(42, 18, 10, 0.34)';
  ctx.beginPath();
  ctx.ellipse(2, 10, 12, 6, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.translate(0, bobY);

  // Subtle Suit-O2 Arc Gauge wrapping left/top of backpack (always legible, glows red when low!)
  const o2Ratio = Math.max(0, Math.min(1, crew.suitO2Pct / 100));
  const o2Color = crew.suitO2Pct < 30 ? '#ff645c' : crew.suitO2Pct < 60 ? '#f6bd52' : '#74e8df';
  ctx.strokeStyle = 'rgba(40, 25, 19, 0.55)';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.arc(0, 0, 17, Math.PI * 0.72, Math.PI * 2.28);
  ctx.stroke();
  if (o2Ratio > 0.01) {
    ctx.strokeStyle = o2Color;
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, 0, 17, Math.PI * 0.72, Math.PI * 0.72 + Math.PI * 1.56 * o2Ratio);
    ctx.stroke();
  }

  // Animated walking boots
  ctx.fillStyle = '#473a34';
  ctx.beginPath();
  ctx.ellipse(-4.5, 9 + walkCycle * 2.4, 3.6, 2.5, 0, 0, Math.PI * 2);
  ctx.ellipse(4.5, 9 - walkCycle * 2.4, 3.6, 2.5, 0, 0, Math.PI * 2);
  ctx.fill();

  // White EVA life-support backpack behind torso
  ctx.fillStyle = '#eee6d8';
  roundRect(ctx, -9.5, -5.5, 19, 13, 4);
  ctx.fill();
  ctx.strokeStyle = '#4c3e36';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // Colored space suit torso & shoulders
  ctx.fillStyle = suitColor;
  ctx.beginPath();
  ctx.ellipse(0, 3, 10.5, 8.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#3c2920';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Cute gloved arms
  ctx.fillStyle = '#f5ede0';
  ctx.beginPath();
  ctx.arc(-10, 3.5 - walkCycle * 1.5, 3.1, 0, Math.PI * 2);
  ctx.arc(10, 3.5 + walkCycle * 1.5, 3.1, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#3c2920';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Glossy Round Astronaut Helmet
  ctx.fillStyle = '#faf4e8';
  ctx.beginPath();
  ctx.arc(0, -4.5, 9.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#3c2920';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Colored helmet crown stripe
  ctx.fillStyle = suitColor;
  ctx.beginPath();
  ctx.arc(0, -10.5, 3.2, 0, Math.PI * 2);
  ctx.fill();

  // Glossy Curved Gold/Sky Visor
  const visorGrad = ctx.createLinearGradient(-6, -9, 6, 1);
  visorGrad.addColorStop(0, '#30495e');
  visorGrad.addColorStop(0.55, theme.visor);
  visorGrad.addColorStop(1, '#263a4a');
  ctx.fillStyle = visorGrad;
  ctx.beginPath();
  ctx.ellipse(0, -3.5, 6.8, 4.8, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#2c2420';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Crisp glossy visor specular glint
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.beginPath();
  ctx.ellipse(-2.6, -5.2, 2.2, 1.1, -0.35, 0, Math.PI * 2);
  ctx.fill();

  // Visibly Carried Cargo Item held right in front of the astronaut!
  if (crew.carrying) {
    drawCarriedCargoIcon(ctx, 11, 5, crew.carrying);
  }

  // Working tool spark when repairing / crafting
  if (working && (crew.activity === 'repairing' || crew.activity === 'crafting')) {
    const sp = 0.5 + 0.5 * Math.sin(timeSec * 16);
    ctx.fillStyle = `rgba(255, 232, 128, ${sp})`;
    ctx.beginPath();
    ctx.arc(12, -2, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();

  // Compact legible name pill below astronaut
  ctx.save();
  const shortName = crew.name.replace(/^(Cmdr\.|Eng\.|Tech\.|Spec\.|Lt\.)\s*/i, '');
  ctx.font = '800 9.5px "Nunito", sans-serif';
  const tw = ctx.measureText(shortName).width + 12;
  const px = crew.x - tw / 2;
  const py = crew.y + 15;
  ctx.fillStyle = isSelected ? 'rgba(186, 86, 42, 0.94)' : 'rgba(42, 24, 18, 0.84)';
  roundRect(ctx, px, py, tw, 15, 7);
  ctx.fill();
  ctx.strokeStyle = isSelected ? '#ffd573' : 'rgba(246, 224, 192, 0.25)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#fcf3e4';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(shortName, crew.x, py + 7.8);
  ctx.restore();
}

function drawCarriedCargoIcon(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  item: ItemKind
): void {
  const st = ITEM_STYLE[item];
  ctx.save();
  ctx.translate(x, y);

  switch (item) {
    case 'ice': {
      // Glowing cyan ice crystal diamond
      ctx.fillStyle = st.color;
      ctx.strokeStyle = st.stroke;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(0, -6.5);
      ctx.lineTo(5.5, 0);
      ctx.lineTo(0, 6.5);
      ctx.lineTo(-5.5, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'ore': {
      // Chunky rust-metallic ore nugget
      ctx.fillStyle = st.color;
      ctx.strokeStyle = st.stroke;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(-5, -3);
      ctx.lineTo(1, -6);
      ctx.lineTo(6, -1);
      ctx.lineTo(4, 5);
      ctx.lineTo(-4, 4);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'fuel': {
      // Glowing blue cryogenic fuel canister
      ctx.fillStyle = st.color;
      ctx.strokeStyle = st.stroke;
      ctx.lineWidth = 1.3;
      roundRect(ctx, -4.5, -6, 9, 12, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#d4f6ff';
      ctx.fillRect(-2.5, -2.5, 5, 5);
      break;
    }
    case 'alloy': {
      // Brushed-steel alloy ingot bar
      ctx.fillStyle = st.color;
      ctx.strokeStyle = st.stroke;
      ctx.lineWidth = 1.3;
      roundRect(ctx, -6, -4, 12, 8, 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#eef4f7';
      ctx.fillRect(-4, -2, 8, 2);
      break;
    }
    case 'patch': {
      // Red-cross hull patch toolkit
      ctx.fillStyle = st.color;
      ctx.strokeStyle = st.stroke;
      ctx.lineWidth = 1.3;
      roundRect(ctx, -6, -5, 12, 10, 2.5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fff5f2';
      ctx.fillRect(-1.3, -3.2, 2.6, 6.4);
      ctx.fillRect(-3.2, -1.3, 6.4, 2.6);
      break;
    }
    case 'payload': {
      // Gleaming golden orbital payload crate
      ctx.fillStyle = st.color;
      ctx.strokeStyle = st.stroke;
      ctx.lineWidth = 1.4;
      roundRect(ctx, -6.5, -5.5, 13, 11, 2.5);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#fff3c4';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-4, 0);
      ctx.lineTo(4, 0);
      ctx.moveTo(0, -3.5);
      ctx.lineTo(0, 3.5);
      ctx.stroke();
      break;
    }
  }

  ctx.restore();
}

/**
 * Capped Non-Overlapping Floating Comic Speech Bubbles:
 * - Strictly MAX 2 bubbles rendered on map simultaneously
 * - Tests 6 candidate anchor positions around each speaker and picks the cleanest spot
 *   with ZERO overlap against the central Command Hub, Shuttle Manifest Card, astronauts, or other bubbles!
 */
function drawSpeechBubbles(
  ctx: CanvasRenderingContext2D,
  frame: TickFrame,
  obstacles: Array<{ x: number; y: number; w: number; h: number }>
): void {
  const rawCandidates = frame.crew
    .filter((c) => c.speech && c.speech.trim().length > 0 && frame.tick - (c.speechTick ?? 0) <= 18)
    .sort((a, b) => (b.speechTick ?? 0) - (a.speechTick ?? 0));

  // Deduplicate identical messages so max-2 bubbles never repeat the same callout
  const seenTexts = new Set<string>();
  const candidates: CrewSnapshot[] = [];
  for (const c of rawCandidates) {
    const key = (c.speech || '').trim().toLowerCase();
    if (seenTexts.has(key)) continue;
    seenTexts.add(key);
    candidates.push(c);
    if (candidates.length >= 2) break;
  }

  if (candidates.length === 0) return;

  const centerKeepout = { x: 385, y: 218, w: 230, h: 152 };
  const placed: Array<{ x: number; y: number; w: number; h: number }> = [];

  const overlaps = (
    a: { x: number; y: number; w: number; h: number },
    b: { x: number; y: number; w: number; h: number },
    pad = 4
  ): boolean =>
    a.x < b.x + b.w + pad &&
    a.x + a.w + pad > b.x &&
    a.y < b.y + b.h + pad &&
    a.y + a.h + pad > b.y;

  for (const crew of candidates) {
    const raw = (crew.speech || '').trim();
    const text = raw.length > 42 ? `${raw.slice(0, 39)}…` : raw;
    ctx.save();
    ctx.font = '700 10.5px "Nunito", sans-serif';
    const textW = ctx.measureText(text).width;
    const bw = Math.min(212, Math.max(94, textW + 20));
    const bh = 24;

    const anchorOptions = [
      { x: crew.x - bw * 0.5, y: crew.y - bh - 24 }, // directly above
      { x: crew.x - bw * 0.5, y: crew.y + 34 }, // directly below
      { x: crew.x - bw - 18, y: crew.y - bh * 0.5 }, // left
      { x: crew.x + 18, y: crew.y - bh * 0.5 }, // right
      { x: crew.x - bw - 14, y: crew.y + 32 }, // bottom-left
      { x: crew.x - bw - 14, y: crew.y - bh - 22 }, // top-left
      { x: Math.min(615, Math.max(16, crew.x - bw * 0.5)), y: 552 }, // lower exterior margin
      { x: Math.min(615, Math.max(16, crew.x - bw * 0.5)), y: 20 }, // upper exterior margin
    ];

    let best = { x: 16, y: 20 };
    let bestPenalty = Infinity;

    for (const opt of anchorOptions) {
      const cx = Math.max(12, Math.min(988 - bw, opt.x));
      const cy = Math.max(16, Math.min(568 - bh, opt.y));
      const box = { x: cx, y: cy, w: bw, h: bh };

      let penalty = Math.hypot(cx + bw * 0.5 - crew.x, cy + bh * 0.5 - crew.y) * 0.04;
      if (overlaps(box, centerKeepout, 2)) penalty += 90;
      for (const p of placed) {
        if (overlaps(box, p, 8)) penalty += 500;
      }
      for (const ob of obstacles) {
        if (overlaps(box, ob, 4)) penalty += 140;
      }
      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        best = { x: cx, y: cy };
      }
    }

    const bx = best.x;
    const by = best.y;
    placed.push({ x: bx, y: by, w: bw, h: bh });

    // Comic speech bubble with crisp warm cream fill & espresso border
    ctx.fillStyle = 'rgba(253, 247, 236, 0.97)';
    ctx.strokeStyle = '#4a3024';
    ctx.lineWidth = 1.6;
    roundRect(ctx, bx, by, bw, bh, 9);
    ctx.fill();
    ctx.stroke();

    // Short pointer tail toward astronaut (only if reasonably close)
    const dist = Math.hypot(bx + bw * 0.5 - crew.x, by + bh * 0.5 - crew.y);
    if (dist < 160) {
      const tailX = Math.max(bx + 14, Math.min(bx + bw - 14, crew.x));
      const tailY = by > crew.y ? by : by + bh;
      const tipY = by > crew.y ? by - 7 : by + bh + 7;
      ctx.beginPath();
      ctx.moveTo(tailX - 5, tailY);
      ctx.lineTo(tailX, tipY);
      ctx.lineTo(tailX + 5, tailY);
      ctx.closePath();
      ctx.fillStyle = 'rgba(253, 247, 236, 0.97)';
      ctx.fill();
      ctx.stroke();
    }

    // Sender accent dot + message text
    ctx.fillStyle = crew.color || getCrewTheme(crew.colorIndex).dot;
    ctx.beginPath();
    ctx.arc(bx + 9, by + bh / 2, 3.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#332018';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + 16, by + bh / 2 + 0.5, bw - 22);
    ctx.restore();
  }
}
