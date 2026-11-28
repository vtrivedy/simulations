import { COAT_STYLES, PALETTE } from './palette';
import {
  evalQuadBezier,
  getAgentSlotInRoom,
  getSecretPassageCurve,
  WORLD_W,
} from './worldLayout';
import { roundRect } from './estateGrounds';
import type {
  ActiveSabotage,
  AgentState,
  BodyMarker,
  ForensicEvent,
  RoomGeometry,
  SecretPassageDef,
} from '../types';

export interface RenderEntitiesOptions {
  rooms: RoomGeometry[];
  secretPassages: SecretPassageDef[];
  agents: AgentState[];
  prevAgents: Record<string, AgentState> | null;
  bodies: BodyMarker[];
  events: ForensicEvent[];
  sabotage: ActiveSabotage | null;
  interp: number; // 0..1 smooth step interpolation
  timeSec: number;
  godMode: boolean;
  selectedAgentId: string | null;
}

export interface RenderedAgentHitbox {
  agentId: string;
  x: number;
  y: number;
  r: number;
}

/**
 * Draw all living Guests, Lantern Sightline Halos / Lights-Out Flashlight Cones,
 * Incapacitated Bodies with forensic time-of-death tags, and concise floating roam callouts.
 */
export function drawEntitiesAndLighting(
  ctx: CanvasRenderingContext2D,
  opts: RenderEntitiesOptions
): RenderedAgentHitbox[] {
  const {
    rooms,
    secretPassages,
    agents,
    prevAgents,
    bodies,
    events,
    sabotage,
    interp,
    timeSec,
    godMode,
    selectedAgentId,
  } = opts;

  const byRoom = new Map(rooms.map((r) => [r.id, r]));
  const lightsOut = sabotage?.type === 'lights_out';
  const boilerActive = sabotage?.type === 'boiler_meltdown';

  // Group living agents by current room to assign clean non-overlapping slots
  const living = agents.filter((a) => a.alive && !a.banished);
  const currByRoom = new Map<string, AgentState[]>();
  for (const a of living) {
    const arr = currByRoom.get(a.roomId) ?? [];
    arr.push(a);
    currByRoom.set(a.roomId, arr);
  }
  for (const arr of currByRoom.values()) {
    arr.sort((a, b) => a.id.localeCompare(b.id));
  }

  // Group previous agents by room for smooth origin slots
  const prevByRoom = new Map<string, AgentState[]>();
  if (prevAgents) {
    for (const a of Object.values(prevAgents)) {
      if (!a.alive || a.banished) continue;
      const arr = prevByRoom.get(a.roomId) ?? [];
      arr.push(a);
      prevByRoom.set(a.roomId, arr);
    }
    for (const arr of prevByRoom.values()) {
      arr.sort((a, b) => a.id.localeCompare(b.id));
    }
  }

  // Compute interpolated world position + heading for every living agent
  const positions = new Map<
    string,
    { x: number; y: number; angle: number; moving: boolean; viaSecret: boolean }
  >();

  const ease = easeInOutCubic(Math.max(0, Math.min(1, interp)));

  for (const agent of living) {
    const currRoom = byRoom.get(agent.roomId) ?? rooms[0];
    const roomList = currByRoom.get(agent.roomId) ?? [agent];
    const slotIdx = Math.max(0, roomList.findIndex((x) => x.id === agent.id));
    const target =
      typeof agent.x === 'number' && typeof agent.y === 'number'
        ? { x: agent.x, y: agent.y }
        : getAgentSlotInRoom(currRoom, slotIdx, roomList.length);

    let x = target.x;
    let y = target.y;
    let angle = agent.facingAngle ?? ((hashCode(agent.id) % 628) / 100);
    let moving = false;
    let viaSecret = false;

    const prev = prevAgents?.[agent.id];
    if (prev && prev.alive && !prev.banished) {
      const prevRoom = byRoom.get(prev.roomId) ?? currRoom;
      const prevList = prevByRoom.get(prev.roomId) ?? [prev];
      const prevIdx = Math.max(0, prevList.findIndex((x2) => x2.id === prev.id));
      const origin =
        typeof prev.x === 'number' && typeof prev.y === 'number'
          ? { x: prev.x, y: prev.y }
          : getAgentSlotInRoom(prevRoom, prevIdx, prevList.length);

      const movedRoom = prev.roomId !== agent.roomId;
      if (movedRoom && agent.usedSecretPassage && godMode) {
        // Glide along the golden subterranean curve in God-Mode!
        const spIdx = secretPassages.findIndex(
          (sp) =>
            (sp.from === prev.roomId && sp.to === agent.roomId) ||
            (sp.to === prev.roomId && sp.from === agent.roomId)
        );
        const matchedSp = spIdx >= 0 ? secretPassages[spIdx] : undefined;
        const curve = getSecretPassageCurve(prevRoom, currRoom, Math.max(0, spIdx), matchedSp?.waypoints);
        const pt = evalQuadBezier(curve, ease);
        x = pt.x;
        y = pt.y;
        const ahead = evalQuadBezier(curve, Math.min(1, ease + 0.05));
        angle = Math.atan2(ahead.y - y, ahead.x - x);
        moving = ease > 0.02 && ease < 0.98;
        viaSecret = true;
      } else if (movedRoom && !agent.usedSecretPassage) {
        x = origin.x + (target.x - origin.x) * ease;
        y = origin.y + (target.y - origin.y) * ease;
        angle = Math.atan2(target.y - origin.y, target.x - origin.x);
        moving = ease > 0.02 && ease < 0.98;
      } else if (movedRoom && agent.usedSecretPassage && !godMode) {
        // In Guest-POV, do not spoil the secret passage path — snap cleanly on arrival
        x = target.x;
        y = target.y;
      } else {
        // Slight gentle idle look-around
        angle += Math.sin(timeSec * 0.8 + hashCode(agent.id)) * 0.25;
      }
    } else {
      angle += Math.sin(timeSec * 0.8 + hashCode(agent.id)) * 0.25;
    }

    positions.set(agent.id, { x, y, angle, moving, viaSecret });
  }

  // 1. Normal-light warm lantern sightline halos under characters (before Lights Out darkness veil)
  if (!lightsOut) {
    for (const agent of living) {
      const pos = positions.get(agent.id);
      if (!pos) continue;
      const glow = ctx.createRadialGradient(pos.x, pos.y, 4, pos.x, pos.y, 58);
      glow.addColorStop(0, 'rgba(255, 224, 150, 0.22)');
      glow.addColorStop(1, 'rgba(255, 200, 110, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, 58, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 2. Draw dramatic Lights Out darkness veil + tense narrow golden flashlight cones!
  if (lightsOut) {
    drawLightsOutVeilAndCones(ctx, rooms, living, positions, timeSec);
  }

  // 3. Draw Incapacitated Bodies with chalk outline, crimson X, and forensic time-of-death tag!
  // Rendered above the darkness veil so crime-scene forensics remain crisp and readable!
  for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i];
    const room = byRoom.get(body.roomId);
    if (!room) continue;
    const bx = body.x ?? room.x + room.w * 0.68 - (i % 2) * 24;
    const by = body.y ?? room.y + room.h * 0.64;
    drawBodyMarker(ctx, body, bx, by, timeSec);
  }

  // 4. Draw Expressive Victorian/Art-Deco Top-Down Guest Avatars
  const hitboxes: RenderedAgentHitbox[] = [];
  for (const agent of living) {
    const pos = positions.get(agent.id);
    if (!pos) continue;
    drawGuestAvatar(
      ctx,
      agent,
      pos.x,
      pos.y,
      pos.angle,
      pos.moving,
      pos.viaSecret,
      timeSec,
      godMode,
      selectedAgentId === agent.id
    );
    hitboxes.push({ agentId: agent.id, x: pos.x, y: pos.y, r: 20 });
  }

  // 5. Floating concise forensic event callouts (max 2 to prevent visual clutter)
  drawEventCallouts(ctx, rooms, events, godMode, timeSec);

  // 6. Top-center in-canvas dramatic alert banner during Lights Out or Boiler Meltdown
  if (boilerActive && sabotage) {
    const rem = sabotage.countdown ?? 0;
    drawEstateCrisisBanner(
      ctx,
      `⚠ BOILER MELTDOWN — ${rem}t REMAINING · DISARM IN CLOCKWORK + CELLAR`,
      '#9c241e',
      '#ffb39e',
      timeSec
    );
  } else if (lightsOut) {
    drawEstateCrisisBanner(
      ctx,
      '⚡ LIGHTS OUT — VISION REDUCED TO LANTERN CONES · REPAIR FUSE IN CLOCKWORK',
      '#24304c',
      '#f4d186',
      timeSec
    );
  }

  return hitboxes;
}

function drawLightsOutVeilAndCones(
  ctx: CanvasRenderingContext2D,
  rooms: RoomGeometry[],
  living: AgentState[],
  positions: Map<string, { x: number; y: number; angle: number }>,
  timeSec: number
): void {
  const minX = Math.min(...rooms.map((r) => r.x));
  const minY = Math.min(...rooms.map((r) => r.y));
  const maxX = Math.max(...rooms.map((r) => r.x + r.w));
  const maxY = Math.max(...rooms.map((r) => r.y + r.h));

  // Moody twilight blue-black shadow across the estate interior
  ctx.save();
  ctx.fillStyle = PALETTE.lightsOutVeil;
  ctx.fillRect(minX, minY, maxX - minX, maxY - minY);

  // Additive warm golden flashlight cones sweeping from each Guest's lantern!
  ctx.globalCompositeOperation = 'lighter';
  for (const agent of living) {
    const pos = positions.get(agent.id);
    if (!pos) continue;
    const sweep = pos.angle + Math.sin(timeSec * 1.4 + hashCode(agent.id)) * 0.24;
    const coneLen = 78;
    const halfSpread = 0.42;

    const grad = ctx.createRadialGradient(pos.x, pos.y, 4, pos.x, pos.y, coneLen);
    grad.addColorStop(0, 'rgba(255, 224, 152, 0.56)');
    grad.addColorStop(0.55, 'rgba(255, 200, 114, 0.24)');
    grad.addColorStop(1, 'rgba(255, 180, 90, 0)');

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(pos.x, pos.y);
    ctx.arc(pos.x, pos.y, coneLen, sweep - halfSpread, sweep + halfSpread);
    ctx.closePath();
    ctx.fill();

    // Small personal lantern pool right around the guest
    const localGlow = ctx.createRadialGradient(pos.x, pos.y, 2, pos.x, pos.y, 28);
    localGlow.addColorStop(0, 'rgba(255, 226, 156, 0.34)');
    localGlow.addColorStop(1, 'rgba(255, 210, 130, 0)');
    ctx.fillStyle = localGlow;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, 28, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawGuestAvatar(
  ctx: CanvasRenderingContext2D,
  agent: AgentState,
  x: number,
  y: number,
  angle: number,
  moving: boolean,
  viaSecret: boolean,
  timeSec: number,
  godMode: boolean,
  selected: boolean
): void {
  const style = COAT_STYLES[agent.coat] ?? COAT_STYLES.slate;
  const bob = moving ? Math.sin(timeSec * 14 + hashCode(agent.id)) * 2.2 : Math.sin(timeSec * 2 + hashCode(agent.id)) * 0.6;
  const ay = y + bob;

  ctx.save();

  // Golden secret-passage shimmer trail when a Saboteur is sneaking in God-Mode
  if (viaSecret && godMode) {
    ctx.strokeStyle = 'rgba(255, 214, 116, 0.85)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(x, ay, 21 + Math.sin(timeSec * 12) * 2, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Selection highlight ring
  if (selected) {
    ctx.strokeStyle = '#ffe599';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(x, ay, 22, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Active task progress ring around character
  if (typeof agent.workingTaskProgress === 'number' && agent.workingTaskProgress > 0 && agent.workingTaskProgress < 1) {
    ctx.strokeStyle = 'rgba(24, 17, 13, 0.55)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(x, ay, 19.5, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = '#6fe3a3';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(
      x,
      ay,
      19.5,
      -Math.PI * 0.5,
      -Math.PI * 0.5 + Math.PI * 2 * agent.workingTaskProgress
    );
    ctx.stroke();
  }

  // Soft ground shadow
  ctx.fillStyle = 'rgba(12, 8, 6, 0.45)';
  ctx.beginPath();
  ctx.ellipse(x + 2, y + 10, 13, 7, 0, 0, Math.PI * 2);
  ctx.fill();

  // Character body rotated softly toward walking/facing angle
  ctx.save();
  ctx.translate(x, ay);
  ctx.rotate(angle + Math.PI * 0.5);

  // Tailored Victorian coat / cape shoulders
  ctx.fillStyle = style.shade;
  ctx.beginPath();
  ctx.ellipse(0, 1.5, 13.5, 9.8, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = style.fill;
  ctx.beginPath();
  ctx.ellipse(0, 0, 12.2, 8.6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#1f1410';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // Collar / lapel trim
  ctx.fillStyle = style.trim;
  ctx.beginPath();
  ctx.moveTo(-4, -5);
  ctx.lineTo(0, -1);
  ctx.lineTo(4, -5);
  ctx.closePath();
  ctx.fill();

  // Held glowing brass lantern in right hand
  ctx.fillStyle = '#d8ab5b';
  ctx.beginPath();
  ctx.arc(10.5, -5.5, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff3b8';
  ctx.beginPath();
  ctx.arc(10.5, -5.5, 1.7, 0, Math.PI * 2);
  ctx.fill();

  // Stylized Victorian Hat / Crown viewed top-down
  ctx.fillStyle = style.hat;
  ctx.beginPath();
  ctx.arc(0, -1, 7.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = style.trim;
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Hat band & highlight feather/brim glint
  ctx.fillStyle = style.fill;
  ctx.beginPath();
  ctx.arc(-1.4, -2.2, 3.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

  // God-Mode Saboteur Crimson Dagger Badge (top-right of avatar)
  if (godMode && agent.role === 'saboteur') {
    const bx = x + 11;
    const by = ay - 11;
    ctx.fillStyle = '#a81e24';
    ctx.beginPath();
    ctx.arc(bx, by, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffd9a0';
    ctx.lineWidth = 1.3;
    ctx.stroke();

    ctx.fillStyle = '#fff5e4';
    ctx.font = '700 8.5px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('S', bx, by + 0.5);
  }

  // Crisp Guest Name Pill below avatar
  ctx.font = '600 9.5px system-ui, -apple-system, sans-serif';
  const shortName = agent.name.split(' ').pop() ?? agent.name;
  const nw = ctx.measureText(shortName).width + 10;
  const ny = ay + 14;
  ctx.fillStyle = 'rgba(24, 16, 13, 0.86)';
  roundRect(ctx, x - nw * 0.5, ny, nw, 14, 4);
  ctx.fill();
  ctx.strokeStyle = style.fill;
  ctx.lineWidth = 1.1;
  ctx.stroke();

  ctx.fillStyle = '#f6ecd7';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(shortName, x, ny + 7.4);

  ctx.restore();
}

function drawBodyMarker(
  ctx: CanvasRenderingContext2D,
  body: BodyMarker,
  x: number,
  y: number,
  timeSec: number
): void {
  const style = COAT_STYLES[body.victimCoat] ?? COAT_STYLES.ivory;
  ctx.save();

  // Subtle forensic chalk silhouette halo
  ctx.strokeStyle = 'rgba(244, 236, 218, 0.72)';
  ctx.lineWidth = 1.6;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.ellipse(x, y, 19, 12, -0.25, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Fallen cloak silhouette
  ctx.fillStyle = style.shade;
  ctx.beginPath();
  ctx.ellipse(x, y, 13, 8, -0.25, 0, Math.PI * 2);
  ctx.fill();

  // Crimson pulse ring if not yet reported
  if (!body.reported) {
    const pulse = 15 + ((timeSec * 14) % 14);
    const alpha = Math.max(0, 1 - (pulse - 15) / 14) * 0.6;
    ctx.strokeStyle = `rgba(218, 56, 56, ${alpha.toFixed(2)})`;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(x, y, pulse, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Crisp crimson ✖ incapacitated badge
  ctx.fillStyle = '#9f1d24';
  ctx.beginPath();
  ctx.arc(x, y, 9.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#fbe3c4';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.strokeStyle = '#fff5e6';
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x - 4, y - 4);
  ctx.lineTo(x + 4, y + 4);
  ctx.moveTo(x + 4, y - 4);
  ctx.lineTo(x - 4, y + 4);
  ctx.stroke();

  // Vintage forensic evidence tag (FRESH / RECENT / COLD)
  const ageLabel =
    body.ageBucket === 'fresh'
      ? 'FRESH'
      : body.ageBucket === 'recent'
        ? 'RECENT'
        : 'COLD';
  const shortVictim = body.victimName.split(' ').pop() ?? body.victimName;
  const tagText = `✖ ${shortVictim} · ${ageLabel}`;
  ctx.font = '700 8.8px ui-monospace, SFMono-Regular, monospace';
  const tw = ctx.measureText(tagText).width + 12;
  const tx = x - tw * 0.5;
  const ty = y + 13;

  ctx.fillStyle = '#f3e4c3';
  roundRect(ctx, tx, ty, tw, 15, 3);
  ctx.fill();
  ctx.strokeStyle = '#8b2929';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.fillStyle = '#6f181c';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(tagText, x, ty + 7.8);
  ctx.restore();
}

function drawEventCallouts(
  ctx: CanvasRenderingContext2D,
  rooms: RoomGeometry[],
  events: ForensicEvent[],
  godMode: boolean,
  timeSec: number
): void {
  const byRoom = new Map(rooms.map((r) => [r.id, r]));
  const visible = events
    .filter((e) => !e.secretOnly || godMode)
    .filter((e) => e.roomId && byRoom.has(e.roomId))
    .slice(0, 2);

  for (let i = 0; i < visible.length; i++) {
    const ev = visible[i];
    const room = byRoom.get(ev.roomId!)!;

    const isCrimson = ev.kind === 'kill' || ev.kind === 'sabotage';
    const isGold = ev.kind === 'secret_passage' || ev.kind === 'bell' || ev.kind === 'body_reported';
    const bg = isCrimson
      ? 'rgba(138, 28, 30, 0.94)'
      : isGold
        ? 'rgba(92, 62, 22, 0.94)'
        : 'rgba(30, 68, 52, 0.94)';
    const border = isCrimson ? '#ff9d8f' : isGold ? '#f6d180' : '#85e0b4';

    ctx.save();
    ctx.font = '600 9px system-ui, -apple-system, sans-serif';
    const maxChars = room.w > 280 ? 30 : 20;
    const text = ev.label.length > maxChars ? ev.label.slice(0, maxChars - 1) + '…' : ev.label;
    const tw = ctx.measureText(text).width + 12;
    // Anchor cleanly at top-right of the room (symmetric with top-left room nameplate, zero overlap with avatars/bodies!)
    const px = room.x + room.w - tw - 8;
    const py = room.y + 8 + Math.sin(timeSec * 2.5 + i) * 0.8;

    ctx.fillStyle = bg;
    roundRect(ctx, px, py, tw, 18, 5);
    ctx.fill();
    ctx.strokeStyle = border;
    ctx.lineWidth = 1.1;
    ctx.stroke();

    ctx.fillStyle = '#fff5e2';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, px + 6, py + 9.4);
    ctx.restore();
  }
}

function drawEstateCrisisBanner(
  ctx: CanvasRenderingContext2D,
  text: string,
  bgHex: string,
  borderHex: string,
  timeSec: number
): void {
  const pulse = 0.88 + Math.sin(timeSec * 5) * 0.08;
  ctx.save();
  ctx.font = '700 11px ui-monospace, SFMono-Regular, monospace';
  const tw = ctx.measureText(text).width + 28;
  const bx = (WORLD_W - tw) * 0.5;
  const by = 16;

  ctx.globalAlpha = pulse;
  ctx.fillStyle = bgHex;
  roundRect(ctx, bx, by, tw, 24, 12);
  ctx.fill();
  ctx.strokeStyle = borderHex;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  ctx.fillStyle = '#fff4de';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, WORLD_W * 0.5, by + 12.5);
  ctx.restore();
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function hashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}
