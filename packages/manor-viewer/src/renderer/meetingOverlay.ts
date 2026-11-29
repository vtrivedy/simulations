import { COAT_STYLES, PALETTE } from './palette';
import { WORLD_H, WORLD_W } from './worldLayout';
import { roundRect } from './estateGrounds';
import type { AgentProfile, AgentState, MeetingState } from '../types';

export interface MeetingOverlayOptions {
  meeting: MeetingState;
  agents: Record<string, AgentState>;
  profiles: AgentProfile[];
  timeSec: number;
  godMode: boolean;
  revealRoleOnBanish: boolean;
  animProgress: number; // 0..1 for flying vote tokens / gavel entrance
}

/**
 * Illustrated Roundtable Emergency Meeting Spotlight Overlay:
 * Candlelit mahogany round table, seated Guest portrait medallions,
 * active speaker golden lamp + vintage comic testimony speech bubble,
 * animated flying wax-seal vote tokens, and banish/skip mahogany gavel banner!
 */
export function drawMeetingOverlay(ctx: CanvasRenderingContext2D, opts: MeetingOverlayOptions): void {
  const { meeting, agents, profiles, timeSec, godMode, revealRoleOnBanish, animProgress } = opts;

  // 1. Warm twilight mahogany vignette over the manor (floorplan stays softly recognizable behind!)
  ctx.save();
  const veil = ctx.createRadialGradient(WORLD_W * 0.5, WORLD_H * 0.5, 90, WORLD_W * 0.5, WORLD_H * 0.5, 580);
  veil.addColorStop(0, 'rgba(20, 13, 11, 0.72)');
  veil.addColorStop(1, 'rgba(11, 9, 14, 0.88)');
  ctx.fillStyle = veil;
  ctx.fillRect(-160, -120, WORLD_W + 320, WORLD_H + 240);

  const cx = WORLD_W * 0.5;
  const cy = WORLD_H * 0.53;
  const tableRx = 228;
  const tableRy = 148;

  // 2. Top Meeting Header Banner (Reason + Round Progression Pills)
  const triggerAgent = profiles.find((p) => p.id === meeting.triggeredBy)?.name ?? meeting.triggeredBy;
  const triggerText =
    meeting.triggerReason === 'body_reported'
      ? `BODY REPORTED BY ${triggerAgent.toUpperCase()}`
      : `EMERGENCY BELL RUNG BY ${triggerAgent.toUpperCase()}`;
  const stageLabel =
    meeting.stage === 'testimony'
      ? 'ROUND 1 · TESTIMONY & ALIBIS'
      : meeting.stage === 'cross_exam'
        ? 'ROUND 2 · CROSS-EXAMINATION'
        : meeting.stage === 'vote'
          ? 'ROUND 3 · COALITION VOTE'
          : 'GAVEL VERDICT';

  ctx.fillStyle = 'rgba(38, 24, 18, 0.96)';
  roundRect(ctx, cx - 252, 22, 504, 48, 12);
  ctx.fill();
  ctx.strokeStyle = PALETTE.brassGold;
  ctx.lineWidth = 1.8;
  ctx.stroke();

  ctx.fillStyle = '#f5d286';
  ctx.font = '700 13px Georgia, "Times New Roman", serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`🔔 EMERGENCY MEETING #${meeting.meetingId} — ${stageLabel}`, cx, 39);

  ctx.fillStyle = '#d7c3a3';
  ctx.font = '600 10px ui-monospace, SFMono-Regular, monospace';
  ctx.fillText(triggerText, cx, 57);

  // 3. Illustrated Candlelit Mahogany Roundtable
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 12;

  const woodGrad = ctx.createRadialGradient(cx, cy - 20, 20, cx, cy, tableRx);
  woodGrad.addColorStop(0, '#6a3b27');
  woodGrad.addColorStop(0.65, '#4b271a');
  woodGrad.addColorStop(1, '#2f1710');
  ctx.fillStyle = woodGrad;
  ctx.beginPath();
  ctx.ellipse(cx, cy, tableRx, tableRy, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Inlaid antique brass filigree ring on table surface
  ctx.strokeStyle = PALETTE.brassGold;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.ellipse(cx, cy, tableRx - 5, tableRy - 5, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(216, 171, 91, 0.34)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.ellipse(cx, cy, tableRx - 24, tableRy - 18, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Central green-baize evidence tray / SKIP brass plate
  ctx.fillStyle = '#254236';
  ctx.beginPath();
  ctx.ellipse(cx, cy, 88, 52, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = PALETTE.brassGold;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Center table centerpiece candle glow
  const candleGlow = ctx.createRadialGradient(cx, cy, 2, cx, cy, 78);
  candleGlow.addColorStop(0, 'rgba(255, 224, 148, 0.30)');
  candleGlow.addColorStop(1, 'rgba(255, 190, 90, 0)');
  ctx.fillStyle = candleGlow;
  ctx.beginPath();
  ctx.arc(cx, cy, 78, 0, Math.PI * 2);
  ctx.fill();

  // Compute seat coordinates around the mahogany table for all agents
  const seatMap = new Map<string, { x: number; y: number; angle: number }>();
  const n = Math.max(1, profiles.length);
  for (let i = 0; i < n; i++) {
    const p = profiles[i];
    const angle = -Math.PI * 0.5 + (i / n) * Math.PI * 2;
    const sx = cx + Math.cos(angle) * (tableRx + 52);
    const sy = cy + Math.sin(angle) * (tableRy + 44);
    seatMap.set(p.id, { x: sx, y: sy, angle });
  }

  // Count votes per target
  const voteCounts = new Map<string, number>();
  let skipCount = 0;
  for (const v of meeting.votes) {
    if (v.targetId === 'skip') skipCount++;
    else voteCounts.set(v.targetId, (voteCounts.get(v.targetId) ?? 0) + 1);
  }

  // Draw SKIP plate count inside center baize when votes exist
  ctx.fillStyle = '#e7d7b8';
  ctx.font = '700 10px ui-monospace, SFMono-Regular, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (meeting.votes.length > 0) {
    ctx.fillText(`SKIP VOTES: ${skipCount}`, cx, cy - 8);
    ctx.fillStyle = '#c8b28e';
    ctx.font = '600 9.5px system-ui, sans-serif';
    ctx.fillText(`${meeting.votes.length} ballots cast`, cx, cy + 10);
  } else {
    ctx.fillStyle = '#f4d38a';
    ctx.font = '700 11px Georgia, "Times New Roman", serif';
    ctx.fillText('FORENSIC', cx, cy - 8);
    ctx.fillText('ROUNDTABLE', cx, cy + 8);
  }

  // 4. Draw Seated Guest Portrait Medallions
  for (const profile of profiles) {
    const seat = seatMap.get(profile.id)!;
    const st = agents[profile.id];
    const alive = st ? st.alive && !st.banished : true;
    const banished = st ? st.banished : false;
    const isSpeaker = meeting.activeSpeakerId === profile.id;
    const votesAgainst = voteCounts.get(profile.id) ?? 0;

    drawSeatPortrait(
      ctx,
      profile,
      seat.x,
      seat.y,
      alive,
      banished,
      isSpeaker,
      votesAgainst,
      godMode,
      revealRoleOnBanish,
      timeSec
    );
  }

  // 5. Animated Flying Wax-Seal Vote Tokens (during vote / result stage!)
  if (meeting.votes.length > 0 && (meeting.stage === 'vote' || meeting.stage === 'result')) {
    const t = Math.min(1, 0.25 + animProgress * 0.75);
    const eased = 1 - Math.pow(1 - t, 3);
    const targetSlots = new Map<string, number>();

    for (const v of meeting.votes) {
      const from = seatMap.get(v.voterId);
      const voterProfile = profiles.find((p) => p.id === v.voterId);
      if (!from || !voterProfile) continue;

      const idxOnTarget = targetSlots.get(v.targetId) ?? 0;
      targetSlots.set(v.targetId, idxOnTarget + 1);

      let toX = cx + (idxOnTarget - 1) * 18;
      let toY = cy + 26;
      if (v.targetId !== 'skip') {
        const dest = seatMap.get(v.targetId);
        if (dest) {
          // Land right along the inner rim of the suspect's medallion
          const towardCenter = Math.atan2(cy - dest.y, cx - dest.x);
          const spread = (idxOnTarget - 0.5) * 0.34;
          toX = dest.x + Math.cos(towardCenter + spread) * 44;
          toY = dest.y + Math.sin(towardCenter + spread) * 44;
        }
      }

      const px = from.x + (toX - from.x) * eased;
      const py = from.y + (toY - from.y) * eased - Math.sin(eased * Math.PI) * 18;

      // Dashed trajectory arc
      ctx.strokeStyle = 'rgba(245, 208, 130, 0.28)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(toX, toY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Wax-sealed vote token with voter's coat color
      const coat = COAT_STYLES[voterProfile.coat];
      ctx.fillStyle = coat.fill;
      ctx.beginPath();
      ctx.arc(px, py, 8.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fbe3a4';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.fillStyle = voterProfile.coat === 'ivory' ? '#2c1e15' : '#fff7e6';
      ctx.font = '700 7.5px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(voterProfile.name.split(' ').pop()?.slice(0, 2).toUpperCase() ?? 'V', px, py + 0.5);
    }
  }

  // 6. Active Speaker Comic Testimony Bubble (positioned cleanly inside/above the center table!)
  if (meeting.activeSpeakerId && meeting.activeSpeech) {
    const speaker = profiles.find((p) => p.id === meeting.activeSpeakerId);
    const seat = seatMap.get(meeting.activeSpeakerId);
    if (speaker && seat) {
      drawTestimonyBubble(
        ctx,
        speaker,
        meeting.activeSpeech,
        Boolean(meeting.activeContradiction),
        cx,
        cy,
        seat.x,
        seat.y
      );
    }
  }

  // 7. Banish / Skip Mahogany Gavel Result Banner (bottom center of overlay)
  if (meeting.stage === 'result' && meeting.resultText) {
    const isBanish = Boolean(meeting.banishedId);
    const bw = 470;
    const bh = 46;
    const bx = cx - bw * 0.5;
    const by = WORLD_H - 64;

    ctx.fillStyle = isBanish ? 'rgba(116, 26, 28, 0.97)' : 'rgba(46, 56, 48, 0.96)';
    roundRect(ctx, bx, by, bw, bh, 10);
    ctx.fill();
    ctx.strokeStyle = isBanish ? '#f7b277' : '#b7d4be';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#fff4df';
    ctx.font = '700 13px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`🔨 ${meeting.resultText}`, cx, by + bh * 0.5);
  }

  ctx.restore();
}

function drawSeatPortrait(
  ctx: CanvasRenderingContext2D,
  profile: AgentProfile,
  x: number,
  y: number,
  alive: boolean,
  banished: boolean,
  isSpeaker: boolean,
  votesAgainst: number,
  godMode: boolean,
  revealRoleOnBanish: boolean,
  timeSec: number
): void {
  const style = COAT_STYLES[profile.coat] ?? COAT_STYLES.slate;
  const r = isSpeaker ? 30 : 25;

  ctx.save();

  // Golden speaker lamp aura
  if (isSpeaker) {
    const aura = ctx.createRadialGradient(x, y, 16, x, y, 56);
    aura.addColorStop(0, 'rgba(255, 222, 134, 0.56)');
    aura.addColorStop(1, 'rgba(255, 200, 100, 0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(x, y, 56 + Math.sin(timeSec * 5) * 3, 0, Math.PI * 2);
    ctx.fill();
  }

  // Medallion backdrop
  ctx.fillStyle = alive ? '#2c1e18' : '#1b1514';
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();

  // Stylized Victorian portrait silhouette inside medallion
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r - 3, 0, Math.PI * 2);
  ctx.clip();

  ctx.globalAlpha = alive ? 1 : 0.36;
  // Coat shoulders
  ctx.fillStyle = style.fill;
  ctx.beginPath();
  ctx.ellipse(x, y + r * 0.62, r * 0.78, r * 0.55, 0, 0, Math.PI * 2);
  ctx.fill();
  // Head
  ctx.fillStyle = '#ebd4b4';
  ctx.beginPath();
  ctx.arc(x, y - 3, r * 0.34, 0, Math.PI * 2);
  ctx.fill();
  // Hat
  ctx.fillStyle = style.hat;
  ctx.beginPath();
  ctx.ellipse(x, y - r * 0.42, r * 0.48, r * 0.22, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(x - r * 0.28, y - r * 0.76, r * 0.56, r * 0.35);
  ctx.restore();

  // Brass medallion border
  ctx.strokeStyle = isSpeaker ? '#ffe28f' : alive ? style.fill : '#5e4b45';
  ctx.lineWidth = isSpeaker ? 3.2 : 2.2;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();

  // Eliminated or Banished overlay stamp
  if (!alive) {
    ctx.strokeStyle = banished ? '#e6a856' : '#c83737';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(x - 10, y - 10);
    ctx.lineTo(x + 10, y + 10);
    ctx.moveTo(x + 10, y - 10);
    ctx.lineTo(x - 10, y + 10);
    ctx.stroke();
  }

  // Role badge (only in God-Mode, or if banished & revealRoleOnBanish is on)
  const showRole = godMode || (banished && revealRoleOnBanish);
  if (showRole && profile.role === 'saboteur') {
    ctx.fillStyle = '#a81e24';
    ctx.beginPath();
    ctx.arc(x + r * 0.74, y - r * 0.72, 8.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffd9a0';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = '#fff5e4';
    ctx.font = '700 9px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('S', x + r * 0.74, y - r * 0.72 + 0.5);
  }

  // Vote count crimson tally badge
  if (votesAgainst > 0) {
    const vx = x - r * 0.76;
    const vy = y - r * 0.7;
    ctx.fillStyle = '#b5272d';
    ctx.beginPath();
    ctx.arc(vx, vy, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffe1a1';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#fff7e8';
    ctx.font = '700 10px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(votesAgainst), vx, vy + 0.5);
  }

  // Name ribbon below portrait
  const label = profile.name.split(' ').pop() ?? profile.name;
  ctx.font = '700 10px system-ui, -apple-system, sans-serif';
  const tw = ctx.measureText(label).width + 14;
  ctx.fillStyle = isSpeaker ? '#f5ebd6' : 'rgba(28, 19, 15, 0.92)';
  roundRect(ctx, x - tw * 0.5, y + r + 4, tw, 16, 4);
  ctx.fill();
  ctx.strokeStyle = isSpeaker ? '#d8ab5b' : style.fill;
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.fillStyle = isSpeaker ? '#231712' : '#f3e5c7';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x, y + r + 12.2);

  ctx.restore();
}

function drawTestimonyBubble(
  ctx: CanvasRenderingContext2D,
  speaker: AgentProfile,
  speech: string,
  contradiction: boolean,
  tableCx: number,
  tableCy: number,
  seatX: number,
  seatY: number
): void {
  const style = COAT_STYLES[speaker.coat] ?? COAT_STYLES.slate;
  const bw = 310;
  ctx.save();
  ctx.font = '500 11.5px Georgia, "Times New Roman", serif';
  const lines = wrapText(ctx, `“${speech}”`, bw - 28, 4);
  const bh = 34 + lines.length * 15 + (contradiction ? 14 : 0);

  const bx = tableCx - bw * 0.5;
  const by = tableCy - bh * 0.5;

  // Speech pointer tail pointing from parchment bubble toward the active speaker
  const dx = seatX - tableCx;
  const dy = seatY - tableCy;
  const len = Math.hypot(dx, dy) || 1;
  const tipX = tableCx + (dx / len) * Math.min(len - 36, bw * 0.5 + 24);
  const tipY = tableCy + (dy / len) * Math.min(len - 36, bh * 0.5 + 20);

  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;

  ctx.fillStyle = PALETTE.parchment;
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(tableCx - 12, tableCy);
  ctx.lineTo(tableCx + 12, tableCy);
  ctx.closePath();
  ctx.fill();

  roundRect(ctx, bx, by, bw, bh, 10);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;

  ctx.strokeStyle = contradiction ? '#b5272d' : style.fill;
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // Speaker header bar inside bubble (high contrast on light parchment!)
  ctx.fillStyle = speaker.coat === 'ivory' ? '#6b5332' : style.shade;
  ctx.font = '700 10.5px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(speaker.name.toUpperCase(), bx + 14, by + 10);

  if (contradiction) {
    const tag = '⚡ ALIBI CONTRADICTION';
    ctx.font = '700 9px ui-monospace, SFMono-Regular, monospace';
    const tw = ctx.measureText(tag).width + 10;
    ctx.fillStyle = '#a81e24';
    roundRect(ctx, bx + bw - tw - 12, by + 7, tw, 16, 4);
    ctx.fill();
    ctx.fillStyle = '#fff4e0';
    ctx.fillText(tag, bx + bw - tw - 7, by + 10.5);
  }

  // Wrapped testimony quote
  ctx.fillStyle = PALETTE.inkDark;
  ctx.font = '500 11.5px Georgia, "Times New Roman", serif';
  const startY = by + 28 + (contradiction ? 6 : 0);
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], bx + 14, startY + i * 15);
  }
  ctx.restore();
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  let truncated = false;

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      if (lines.length === maxLines - 1) {
        truncated = true;
        break;
      }
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) {
    if (truncated) {
      while (current.length > 4 && ctx.measureText(current + '…”').width > maxWidth) {
        current = current.slice(0, -1).trimEnd();
      }
      current = current.replace(/[”".,;:—-]+$/, '') + '…”';
    }
    lines.push(current);
  }
  return lines;
}
