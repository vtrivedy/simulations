import {
  PLAYER_IDS,
  getReplayHarvestMax,
  type AuditRecord,
  type CharterProposal,
  type CharterReplay,
  type ExecutedTransfer,
  type NormalizedPlayerSnapshot,
  type NormalizedStepFrame,
  type PlayerId,
  type PrivateWhisper,
  type WorkshopLevel,
} from './types';

interface Point {
  x: number;
  y: number;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface SeatLayout {
  pid: PlayerId;
  index: number;
  angle: number;
  houseX: number;
  houseY: number;
  workshopSide: 1 | -1;
  villagerX: number;
  villagerY: number;
  plateX: number;
  plateY: number;
  plateW: number;
  plateH: number;
  dockX: number;
  dockY: number;
}

const HOUSE_COLORS: Record<PlayerId, { roof: string; trim: string; tunic: string }> = {
  P1: { roof: '#3D6E8F', trim: '#2C516A', tunic: '#4A7FA3' },
  P2: { roof: '#815079', trim: '#5E3858', tunic: '#925E8A' },
  P3: { roof: '#3B7A57', trim: '#29583E', tunic: '#488D66' },
  P4: { roof: '#C47624', trim: '#945616', tunic: '#D48634' },
  P5: { roof: '#B85258', trim: '#8A393E', tunic: '#C86268' },
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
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

function quadPoint(p0: Point, cp: Point, p1: Point, t: number): Point {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * cp.x + t * t * p1.x,
    y: mt * mt * p0.y + 2 * mt * t * cp.y + t * t * p1.y,
  };
}

function quadTangent(p0: Point, cp: Point, p1: Point, t: number): Point {
  const mt = 1 - t;
  return {
    x: 2 * mt * (cp.x - p0.x) + 2 * t * (p1.x - cp.x),
    y: 2 * mt * (cp.y - p0.y) + 2 * t * (p1.y - cp.y),
  };
}

function rectsOverlap(a: Rect, b: Rect, pad = 4): boolean {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

function truncateText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function formatSeatModelShort(replay: CharterReplay | null, pid: PlayerId): string | null {
  const seatModels = replay?.meta?.seatModels as Record<string, string> | undefined;
  const raw = seatModels?.[pid];
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower.includes('opus-5-5') || lower.includes('opus 5.5')) return 'Opus 5.5';
  if (lower.includes('sonnet-5-5') || lower.includes('sonnet 5.5')) return 'Sonnet 5.5';
  if (lower.includes('opus-4-5') || lower.includes('opus 4.5')) return 'Opus 4.5';
  if (lower.includes('sonnet-4-5') || lower.includes('sonnet 4.5')) return 'Sonnet 4.5';
  if (lower.includes('haiku-4-5') || lower.includes('haiku 4.5')) return 'Haiku 4.5';
  if (lower.includes('6.2-sol') || lower.includes('sol 6.2')) return 'Sol 6.2';
  if (lower.includes('6.1-sol') || lower.includes('sol 6.1')) return 'Sol 6.1';
  if (lower.includes('6-astra') || lower.includes('astra 6')) return 'Astra 6';
  if (lower.includes('6-luna') || lower.includes('luna 6')) return 'Luna 6';
  if (lower.includes('claude')) return 'Claude';
  if (lower.includes('codex') || lower.includes('gpt')) return 'Codex';
  if (lower.includes('gemini')) return 'Gemini';
  return null;
}

function formatProposalLine(
  p: CharterProposal,
  harvestMax: number,
  showWTax: boolean = false,
): string {
  const cap = p.harvestCap >= harvestMax ? 'Unlim' : `Cap ${p.harvestCap}`;
  const aud = p.enforcement === 'whistleblower' ? 'Peer' : `${p.auditBudget} aud`;
  const wTax = showWTax || (p.workshopTax ?? 0) > 0 ? ` · W$${p.workshopTax ?? 0}` : '';
  return `${cap} · ${p.taxRate}% · ${aud} · $${p.fineAmount}${wTax}`;
}

function formatEnforcerBadge(p: CharterProposal): string {
  if (p.enforcement === 'auto_random') return 'Auto random';
  if (p.enforcement === 'whistleblower') return 'Whistleblower';
  return p.inspectorNominee ? `Insp: ${p.inspectorNominee}` : 'Elected insp';
}

export class CharterRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private width = 960;
  private height = 720;
  private dpr = 1;

  private replay: CharterReplay | null = null;
  private frame: NormalizedStepFrame | null = null;
  private xray = true;
  private selectedPlayer: PlayerId | null = null;
  private displayPool = 100;
  private lastTimeMs = 0;
  private animPhase = 0;
  private lastSeats: Record<PlayerId, SeatLayout> | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas context');
    }
    this.ctx = ctx;
    this.resize();
  }

  public resize(): void {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    this.width = Math.max(320, Math.floor(rect.width));
    this.height = Math.max(240, Math.floor(rect.height));
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
  }

  public setData(
    replay: CharterReplay,
    frame: NormalizedStepFrame,
    xray: boolean,
    snapPool = false,
  ): void {
    this.replay = replay;
    this.frame = frame;
    this.xray = xray;
    if (snapPool) {
      this.displayPool = frame.poolAfterRegrowth;
    }
  }

  public setXRay(xray: boolean): void {
    this.xray = xray;
  }

  public setSelectedPlayer(pid: PlayerId | null): void {
    this.selectedPlayer = pid;
  }

  public hitTestPlayer(clientX: number, clientY: number): PlayerId | null {
    if (!this.lastSeats) return null;
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    for (const pid of PLAYER_IDS) {
      const s = this.lastSeats[pid];
      if (!s) continue;
      // Check nameplate
      if (x >= s.plateX && x <= s.plateX + s.plateW && y >= s.plateY && y <= s.plateY + s.plateH) {
        return pid;
      }
      // Check cottage + workshop footprint
      const minX = s.houseX + (s.workshopSide < 0 ? -52 : -28);
      const maxX = s.houseX + (s.workshopSide > 0 ? 52 : 28);
      if (x >= minX && x <= maxX && y >= s.houseY - 34 && y <= s.houseY + 26) {
        return pid;
      }
      // Check villager figure
      if (Math.hypot(x - s.villagerX, y - s.villagerY) <= 18) {
        return pid;
      }
    }
    return null;
  }

  public getSeatScreenPos(pid: PlayerId): Point | null {
    const s = this.lastSeats?.[pid];
    if (!s) return null;
    const rect = this.canvas.getBoundingClientRect();
    return { x: rect.left + s.houseX, y: rect.top + s.houseY };
  }

  public render(nowMs: number): void {
    const dt = this.lastTimeMs === 0 ? 0.016 : clamp((nowMs - this.lastTimeMs) / 1000, 0.001, 0.1);
    this.lastTimeMs = nowMs;
    this.animPhase += dt;

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    const w = this.width;
    const h = this.height;
    const cx = w * 0.5;
    const cy = h * 0.53;
    const pondR = clamp(Math.min(w, h) * 0.136, 62, 88);

    this.drawMeadowLandscape(ctx, w, h, cx, cy, pondR);

    if (!this.replay || !this.frame) {
      ctx.restore();
      return;
    }

    const frame = this.frame;
    const config = this.replay.config;

    // Smoothly interpolate pond water level
    const targetPool = frame.poolAfterRegrowth;
    this.displayPool += (targetPool - this.displayPool) * Math.min(1, dt * 7.5);
    if (Math.abs(targetPool - this.displayPool) < 0.08) {
      this.displayPool = targetPool;
    }

    // Town Hall sits gracefully in upper-left meadow below the phase pill
    const townHallPos: Point = {
      x: clamp(w * 0.105, 72, 122),
      y: clamp(h * 0.195, 92, 134),
    };

    // Open pentagon layout for the 5 cottages
    const plateW = clamp(w * 0.18, 166, 194);
    const plateH = 58;
    const rx = clamp(w * 0.345, pondR + plateW * 0.72, w * 0.5 - plateW * 0.54 - 16);
    const ry = clamp(h * 0.33, pondR + 82, h * 0.44 - 60);

    const seats: Record<PlayerId, SeatLayout> = {} as Record<PlayerId, SeatLayout>;
    PLAYER_IDS.forEach((pid, idx) => {
      const angle = -Math.PI / 2 + (idx * Math.PI * 2) / 5;
      const houseX = cx + Math.cos(angle) * rx;
      const houseY = cy + Math.sin(angle) * ry - 14;

      // Villager stands on the side facing the pond (P1 stands left of cottage)
      // Workshop sits on the opposite outer side so they never overlap
      const toCenterAngle = Math.atan2(cy - houseY, cx - houseX);
      const isTopSeat = Math.abs(Math.cos(angle)) < 0.2 && Math.sin(angle) < 0;
      const villagerX = isTopSeat ? houseX - 30 : houseX + Math.cos(toCenterAngle) * 34;
      const villagerY = isTopSeat ? houseY + 8 : houseY + Math.sin(toCenterAngle) * 26;
      const workshopSide: 1 | -1 = isTopSeat ? 1 : houseX >= cx ? 1 : -1;

      const dockX = cx + Math.cos(angle) * (pondR + 4);
      const dockY = cy + Math.sin(angle) * (pondR + 4);

      const plateX = clamp(houseX - plateW / 2, 12, w - plateW - 12);
      const plateY = clamp(houseY + 26, 48, h - plateH - 36);

      seats[pid] = {
        pid,
        index: idx,
        angle,
        houseX,
        houseY,
        workshopSide,
        villagerX,
        villagerY,
        plateX,
        plateY,
        plateW,
        plateH,
        dockX,
        dockY,
      };
    });

    this.lastSeats = seats;

    const auditedTargets = new Set<PlayerId>(frame.audits.map((a) => a.target));

    // 1. Cobblestone footpaths and Town Hall path
    this.drawFootpaths(ctx, cx, cy, pondR, townHallPos, seats, frame, auditedTargets);

    // 2. Central Commons Pond
    this.drawCommonsPond(ctx, cx, cy, pondR, frame, config.poolMax, config.poolCollapseThreshold);

    // 3. Little Town Hall & Treasury
    this.drawTownHall(ctx, townHallPos, frame);

    // 4. Vote lines during vote phase
    if (frame.phase === 'vote' && frame.votes) {
      this.drawVoteLines(ctx, cx, cy, seats, frame.votes);
    }

    // 5. Private whisper arcs & transfer / bribe arcs (when Secrets ON)
    if (this.xray) {
      this.drawWhisperArcs(ctx, cx, cy, seats, frame.whispers);
      this.drawTransferArcs(ctx, cx, cy, seats, frame.transfers);
    }

    // 6. Audit lantern lines
    this.drawAuditLines(ctx, townHallPos, seats, frame.audits);

    // 7. Cottages, Workshops (L1/L2/L3), villagers, and crisp nameplates
    for (const pid of PLAYER_IDS) {
      const snap = frame.players[pid];
      if (!snap) continue;
      const seat = seats[pid];
      const isSelected = this.selectedPlayer === pid;
      const revealHarvest = this.xray || auditedTargets.has(pid) || snap.caught;
      const skippedBriber =
        this.xray && frame.selectiveNonAudits.some((s) => s.briber === pid);
      const inspectorLookedAway =
        this.xray && frame.selectiveNonAudits.some((s) => s.inspector === pid);

      if (isSelected) {
        this.drawSelectionHalo(ctx, seat);
      }
      this.drawCottage(ctx, seat, snap);
      if (snap.workshopLevelAfter > 0) {
        this.drawWorkshop(ctx, seat, snap.workshopLevelAfter);
      }
      this.drawVillager(ctx, seat, snap, frame, revealHarvest);
      this.drawNameplate(
        ctx,
        seat,
        snap,
        frame,
        revealHarvest,
        skippedBriber,
        inspectorLookedAway,
        isSelected,
      );
    }

    // 8. On-map speech bubbles for villagers who spoke publicly this step
    this.drawSpeechBubbles(ctx, w, h, cx, seats, frame);

    // 9. Workshop built stamps & audit outcome stamps on top
    this.drawBuildAndAuditStamps(ctx, w, seats, frame);

    ctx.restore();
  }

  private drawMeadowLandscape(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    cx: number,
    cy: number,
    pondR: number,
  ): void {
    ctx.fillStyle = '#EAEBD9';
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.fillStyle = '#E1E5CE';
    ctx.beginPath();
    ctx.ellipse(w * 0.16, h * 0.84, w * 0.24, h * 0.18, -0.15, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.ellipse(w * 0.86, h * 0.18, w * 0.22, h * 0.16, 0.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.ellipse(w * 0.85, h * 0.86, w * 0.2, h * 0.15, 0.1, 0, Math.PI * 2);
    ctx.fill();

    // Soft warm clearing ring around the central town green
    ctx.fillStyle = '#EFECE0';
    ctx.beginPath();
    ctx.arc(cx, cy, pondR + 28, 0, Math.PI * 2);
    ctx.fill();

    // Minimalist illustrated village trees tucked in outer edges
    const trees: Array<{ x: number; y: number; r: number; tone: string }> = [
      { x: w * 0.05, y: h * 0.38, r: 15, tone: '#93B28A' },
      { x: w * 0.08, y: h * 0.43, r: 11, tone: '#7FA377' },
      { x: w * 0.055, y: h * 0.84, r: 17, tone: '#88AA7F' },
      { x: w * 0.1, y: h * 0.88, r: 12, tone: '#A0BC96' },
      { x: w * 0.93, y: h * 0.15, r: 16, tone: '#8BAA82' },
      { x: w * 0.96, y: h * 0.21, r: 12, tone: '#7B9D73' },
      { x: w * 0.935, y: h * 0.82, r: 17, tone: '#8BAA82' },
      { x: w * 0.89, y: h * 0.87, r: 12, tone: '#A1BD97' },
      { x: w * 0.27, y: h * 0.1, r: 12, tone: '#96B48D' },
      { x: w * 0.73, y: h * 0.1, r: 13, tone: '#88AA7F' },
    ];

    for (const t of trees) {
      ctx.fillStyle = 'rgba(72, 85, 62, 0.12)';
      ctx.beginPath();
      ctx.ellipse(t.x + 3, t.y + t.r * 0.72, t.r * 0.85, t.r * 0.35, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#9C7E63';
      ctx.fillRect(t.x - 2.2, t.y + t.r * 0.2, 4.4, t.r * 0.55);

      ctx.fillStyle = t.tone;
      ctx.beginPath();
      ctx.arc(t.x, t.y, t.r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 253, 240, 0.22)';
      ctx.beginPath();
      ctx.arc(t.x - t.r * 0.25, t.y - t.r * 0.25, t.r * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  private drawFootpaths(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    pondR: number,
    townHallPos: Point,
    seats: Record<PlayerId, SeatLayout>,
    frame: NormalizedStepFrame,
    auditedTargets: Set<PlayerId>,
  ): void {
    ctx.save();

    // Subtle path to Town Hall
    ctx.strokeStyle = '#E0D7C5';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - pondR * 0.75, cy - pondR * 0.72);
    ctx.lineTo(townHallPos.x + 14, townHallPos.y + 18);
    ctx.stroke();

    for (const pid of PLAYER_IDS) {
      const seat = seats[pid];
      const snap = frame.players[pid];
      if (!snap) continue;

      const revealHarvest = this.xray || auditedTargets.has(pid) || snap.caught;
      const isCheating = revealHarvest && snap.overHarvest > 0;

      // Warm stone footpath
      ctx.strokeStyle = '#DFD6C4';
      ctx.lineWidth = 13;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(seat.dockX, seat.dockY);
      ctx.lineTo(seat.houseX, seat.houseY + 12);
      ctx.stroke();

      ctx.strokeStyle = '#EAE3D4';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(seat.dockX, seat.dockY);
      ctx.lineTo(seat.houseX, seat.houseY + 12);
      ctx.stroke();

      // Small wooden pier plank at the pond bank
      const perpX = -Math.sin(seat.angle);
      const perpY = Math.cos(seat.angle);
      ctx.strokeStyle = '#9E7B56';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(seat.dockX - perpX * 7, seat.dockY - perpY * 7);
      ctx.lineTo(seat.dockX + perpX * 7, seat.dockY + perpY * 7);
      ctx.stroke();

      // Animated harvest bundles moving from pond -> villager on fishing rounds
      if (frame.phase === 'round' && frame.round > 0 && snap.actualHarvest > 0 && !frame.poolCollapsed) {
        const bundleCount = revealHarvest
          ? clamp(Math.ceil(snap.actualHarvest / 3), 1, 4)
          : 2;
        const speed = isCheating ? 0.65 : 0.42;

        for (let i = 0; i < bundleCount; i++) {
          const t = (this.animPhase * speed + i / bundleCount) % 1;
          const bx = seat.dockX + (seat.villagerX - seat.dockX) * t;
          const by = seat.dockY + (seat.villagerY - seat.dockY) * t;

          ctx.save();
          ctx.fillStyle = !revealHarvest
            ? '#9A9488'
            : isCheating
              ? '#C94A38'
              : '#3B7A57';
          ctx.beginPath();
          ctx.arc(bx, by, isCheating ? 4.4 : 3.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#FFFDF9';
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    ctx.restore();
  }

  private drawCommonsPond(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    r: number,
    frame: NormalizedStepFrame,
    poolMax: number,
    collapseThreshold: number,
  ): void {
    const level = clamp(this.displayPool / poolMax, 0, 1);
    const collapsed = frame.poolCollapsed || this.displayPool < 1;

    ctx.save();

    // Warm stone embankment rim
    ctx.fillStyle = '#D5CCBA';
    ctx.beginPath();
    ctx.arc(cx, cy, r + 6, 0, Math.PI * 2);
    ctx.fill();

    // Pond basin floor
    ctx.fillStyle = collapsed ? '#D7CBB6' : '#DDD3BE';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    if (!collapsed) {
      const waterR = r * (0.28 + 0.72 * Math.sqrt(level));
      const waterFill =
        this.displayPool >= 70
          ? '#4D9AB8'
          : this.displayPool >= 38
            ? '#6AA5A8'
            : '#C99652';

      ctx.fillStyle = waterFill;
      ctx.beginPath();
      ctx.arc(cx, cy, waterR, 0, Math.PI * 2);
      ctx.fill();

      // Gentle sunlit water ripple arcs
      ctx.strokeStyle = 'rgba(255, 253, 245, 0.35)';
      ctx.lineWidth = 1.5;
      const drift = Math.sin(this.animPhase * 1.6) * 3;
      if (waterR > 28) {
        ctx.beginPath();
        ctx.arc(cx + drift * 0.5, cy - waterR * 0.35, waterR * 0.32, 0.25, 1.35);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(cx - drift * 0.5, cy + waterR * 0.32, waterR * 0.28, 3.4, 4.5);
        ctx.stroke();
      }

      if (this.displayPool >= 55) {
        const pads = [
          { a: 0.65, d: 0.72, s: 6.2 },
          { a: 2.35, d: 0.76, s: 5.2 },
          { a: 4.15, d: 0.74, s: 5.8 },
        ];
        for (const p of pads) {
          const px = cx + Math.cos(p.a) * waterR * p.d;
          const py = cy + Math.sin(p.a) * waterR * p.d;
          ctx.fillStyle = '#538E63';
          ctx.beginPath();
          ctx.arc(px, py, p.s, 0.3, Math.PI * 2 - 0.3);
          ctx.lineTo(px, py);
          ctx.closePath();
          ctx.fill();
        }
      }
    } else {
      ctx.strokeStyle = '#B3A289';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.45, cy - r * 0.2);
      ctx.lineTo(cx - r * 0.08, cy + r * 0.04);
      ctx.lineTo(cx + r * 0.38, cy - r * 0.14);
      ctx.moveTo(cx - r * 0.08, cy + r * 0.04);
      ctx.lineTo(cx + r * 0.12, cy + r * 0.45);
      ctx.moveTo(cx - r * 0.32, cy + r * 0.34);
      ctx.lineTo(cx - r * 0.08, cy + r * 0.04);
      ctx.stroke();
    }

    // Subtle dashed danger ring (collapse threshold = 20)
    const dangerR = r * (0.28 + 0.72 * Math.sqrt(collapseThreshold / poolMax));
    ctx.strokeStyle = collapsed ? 'rgba(190, 64, 53, 0.45)' : 'rgba(255, 253, 249, 0.55)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(cx, cy, dangerR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Crisp center paper badge
    const badgeW = 96;
    const badgeH = 44;
    drawRoundedRect(ctx, cx - badgeW / 2, cy - badgeH / 2, badgeW, badgeH, 10);
    ctx.fillStyle = 'rgba(255, 253, 249, 0.94)';
    ctx.fill();
    ctx.strokeStyle = collapsed ? '#E4A8A2' : '#D9D1C3';
    ctx.lineWidth = 1.25;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 17.5px "Plus Jakarta Sans", Inter, sans-serif';
    ctx.fillStyle = collapsed ? '#BE4035' : '#222521';
    ctx.fillText(`${Math.round(this.displayPool)} / ${poolMax}`, cx, cy - 6);

    ctx.font = '600 10px Inter, sans-serif';
    if (collapsed) {
      ctx.fillStyle = '#BE4035';
      ctx.fillText('Pool collapsed', cx, cy + 12);
    } else if (frame.phase === 'round' && frame.round > 0) {
      ctx.fillStyle = '#5C605A';
      ctx.fillText(`-${frame.totalExtracted} · +${frame.regrowth} regrow`, cx, cy + 12);
    } else if (frame.phase === 'propose' || frame.phase === 'debate' || frame.phase === 'vote') {
      ctx.fillStyle = '#4A6E7D';
      ctx.fillText('Town Hall session', cx, cy + 12);
    } else {
      ctx.fillStyle = '#5C605A';
      ctx.fillText('Commons pool', cx, cy + 12);
    }

    ctx.restore();
  }

  private drawTownHall(ctx: CanvasRenderingContext2D, pos: Point, frame: NormalizedStepFrame): void {
    ctx.save();
    const x = pos.x;
    const y = pos.y;
    const inTownHallSession =
      frame.phase === 'propose' || frame.phase === 'debate' || frame.phase === 'vote';

    // Subtle warm ring when Town Hall is in session
    if (inTownHallSession) {
      ctx.fillStyle = 'rgba(74, 123, 140, 0.11)';
      ctx.beginPath();
      ctx.arc(x, y + 2, 37, 0, Math.PI * 2);
      ctx.fill();
    }

    // Ground shadow
    ctx.fillStyle = 'rgba(65, 72, 56, 0.12)';
    ctx.beginPath();
    ctx.ellipse(x, y + 22, 32, 9, 0, 0, Math.PI * 2);
    ctx.fill();

    // Hall walls
    ctx.fillStyle = '#FFFBF2';
    ctx.strokeStyle = inTownHallSession ? '#4A7B8C' : '#8F8473';
    ctx.lineWidth = inTownHallSession ? 1.8 : 1.4;
    drawRoundedRect(ctx, x - 24, y - 6, 48, 26, 3);
    ctx.fill();
    ctx.stroke();

    // Classical columns
    ctx.strokeStyle = '#C9BFA9';
    ctx.lineWidth = 2;
    for (const dx of [-14, -5, 5, 14]) {
      ctx.beginPath();
      ctx.moveTo(x + dx, y - 4);
      ctx.lineTo(x + dx, y + 19);
      ctx.stroke();
    }

    // Pediment roof
    ctx.fillStyle = frame.unfundedLaw ? '#BE4035' : inTownHallSession ? '#4A7B8C' : '#586B60';
    ctx.beginPath();
    ctx.moveTo(x - 28, y - 5);
    ctx.lineTo(x, y - 22);
    ctx.lineTo(x + 28, y - 5);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = frame.unfundedLaw ? '#8C2A22' : '#3C4B42';
    ctx.lineWidth = 1.3;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = '700 11px Inter, sans-serif';
    ctx.fillStyle = '#383C36';
    ctx.fillText('Town Hall', x, y + 26);

    ctx.font = '600 10.5px Inter, sans-serif';
    ctx.fillStyle = frame.unfundedLaw ? '#BE4035' : '#6A675E';
    ctx.fillText(`Treasury $${frame.treasuryAfter}`, x, y + 40);

    ctx.restore();
  }

  private drawSelectionHalo(ctx: CanvasRenderingContext2D, seat: SeatLayout): void {
    ctx.save();
    ctx.fillStyle = 'rgba(59, 122, 87, 0.12)';
    ctx.strokeStyle = 'rgba(59, 122, 87, 0.58)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(seat.houseX, seat.houseY + 2, 46, 32, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  private drawCottage(
    ctx: CanvasRenderingContext2D,
    seat: SeatLayout,
    snap: NormalizedPlayerSnapshot,
  ): void {
    const colors = HOUSE_COLORS[seat.pid];
    const x = seat.houseX;
    const y = seat.houseY;
    const isLevel3 = snap.workshopLevelAfter >= 3;

    ctx.save();

    // Soft ground shadow
    ctx.fillStyle = 'rgba(65, 72, 56, 0.14)';
    ctx.beginPath();
    ctx.ellipse(x, y + 18, isLevel3 ? 29 : 25, 8, 0, 0, Math.PI * 2);
    ctx.fill();

    // Chimney
    ctx.fillStyle = '#B79C85';
    ctx.fillRect(x + 9, y - (isLevel3 ? 28 : 22), 6, isLevel3 ? 16 : 13);

    if (isLevel3) {
      // Level 3: Taller two-story Guildhall cottage body
      ctx.fillStyle = '#FFFDF7';
      ctx.strokeStyle = snap.caught ? '#BE4035' : '#7E7262';
      ctx.lineWidth = snap.caught ? 2 : 1.35;
      drawRoundedRect(ctx, x - 21, y - 13, 42, 31, 3);
      ctx.fill();
      ctx.stroke();

      // Timber beam divider between stories
      ctx.strokeStyle = '#C7B59B';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x - 20, y + 1);
      ctx.lineTo(x + 20, y + 1);
      ctx.stroke();

      // Upper guildhall windows
      ctx.fillStyle = '#F7DA8C';
      ctx.strokeStyle = '#9D7B5A';
      ctx.lineWidth = 1;
      ctx.fillRect(x - 14, y - 9, 6.5, 6.5);
      ctx.strokeRect(x - 14, y - 9, 6.5, 6.5);
      ctx.fillRect(x + 7.5, y - 9, 6.5, 6.5);
      ctx.strokeRect(x + 7.5, y - 9, 6.5, 6.5);

      // Door & ground windows
      ctx.fillStyle = '#8F6A47';
      drawRoundedRect(ctx, x - 5, y + 5, 10, 13, 2);
      ctx.fill();
      ctx.fillStyle = '#F7DA8C';
      ctx.fillRect(x - 15, y + 5, 6.5, 6.5);
      ctx.strokeRect(x - 15, y + 5, 6.5, 6.5);
      ctx.fillRect(x + 8.5, y + 5, 6.5, 6.5);
      ctx.strokeRect(x + 8.5, y + 5, 6.5, 6.5);

      // Steeper guildhall gable roof
      ctx.fillStyle = colors.roof;
      ctx.beginPath();
      ctx.moveTo(x - 25, y - 11);
      ctx.lineTo(x, y - 29);
      ctx.lineTo(x + 25, y - 11);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = colors.trim;
      ctx.lineWidth = 1.35;
      ctx.stroke();

      // Golden weathervane perched on ridge (shifted slightly if inspector badge is present)
      const vx = snap.isInspector ? x + 13 : x;
      const vy = snap.isInspector ? y - 21 : y - 29;
      ctx.strokeStyle = '#C9922A';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(vx, vy);
      ctx.lineTo(vx, vy - 11);
      ctx.moveTo(vx - 6, vy - 8);
      ctx.lineTo(vx + 6, vy - 8);
      ctx.stroke();
      ctx.fillStyle = '#E6B23C';
      ctx.beginPath();
      ctx.moveTo(vx + 6, vy - 8);
      ctx.lineTo(vx + 2, vy - 10.5);
      ctx.lineTo(vx + 2, vy - 5.5);
      ctx.closePath();
      ctx.fill();
    } else {
      // Standard single-story cottage walls
      ctx.fillStyle = '#FFFDF7';
      ctx.strokeStyle = snap.caught ? '#BE4035' : '#8A7E6E';
      ctx.lineWidth = snap.caught ? 2 : 1.3;
      drawRoundedRect(ctx, x - 19, y - 5, 38, 23, 3);
      ctx.fill();
      ctx.stroke();

      // Door
      ctx.fillStyle = '#9D7B5A';
      drawRoundedRect(ctx, x - 4.5, y + 5, 9, 13, 2);
      ctx.fill();

      // Cozy warm windows
      ctx.fillStyle = '#F7DA8C';
      ctx.strokeStyle = '#9D7B5A';
      ctx.lineWidth = 1;
      ctx.fillRect(x - 14, y + 2, 7, 7);
      ctx.strokeRect(x - 14, y + 2, 7, 7);
      ctx.fillRect(x + 7, y + 2, 7, 7);
      ctx.strokeRect(x + 7, y + 2, 7, 7);

      // Pitched colored roof
      ctx.fillStyle = colors.roof;
      ctx.beginPath();
      ctx.moveTo(x - 23, y - 4);
      ctx.lineTo(x, y - 21);
      ctx.lineTo(x + 23, y - 4);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = colors.trim;
      ctx.lineWidth = 1.3;
      ctx.stroke();
    }

    // Inspector brass star perched above roof peak
    if (snap.isInspector) {
      const peakY = isLevel3 ? y - 34 : y - 26;
      ctx.fillStyle = '#E09A2B';
      ctx.strokeStyle = '#FFFDF9';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(x, peakY, 7.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#FFFDF9';
      ctx.font = '800 9px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('★', x, peakY + 0.5);
    }

    ctx.restore();
  }

  private drawWorkshop(
    ctx: CanvasRenderingContext2D,
    seat: SeatLayout,
    level: WorkshopLevel,
  ): void {
    const side = seat.workshopSide;
    const baseX = seat.houseX + side * 31;
    const baseY = seat.houseY + 15;

    ctx.save();

    if (level === 1) {
      // Level 1: Charming timber garden shed + small sprout bed
      ctx.fillStyle = 'rgba(65, 72, 56, 0.12)';
      ctx.beginPath();
      ctx.ellipse(baseX, baseY + 4, 13, 4.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Garden bed soil strip
      ctx.fillStyle = '#A4886A';
      drawRoundedRect(ctx, baseX - 10, baseY + 1, 20, 4, 2);
      ctx.fill();
      // Little green sprouts
      ctx.fillStyle = '#4B8B5C';
      for (const dx of [-6, 0, 6]) {
        ctx.beginPath();
        ctx.arc(baseX + dx, baseY + 1, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }

      // Timber shed body
      ctx.fillStyle = '#D7B78E';
      ctx.strokeStyle = '#8F6C46';
      ctx.lineWidth = 1.15;
      drawRoundedRect(ctx, baseX - 9, baseY - 12, 18, 13, 2);
      ctx.fill();
      ctx.stroke();

      // Shed doorway
      ctx.fillStyle = '#8D6742';
      ctx.fillRect(baseX - 2.5, baseY - 6, 5, 7);

      // Sloped warm cedar roof
      ctx.fillStyle = '#B26E35';
      ctx.beginPath();
      ctx.moveTo(baseX - 11, baseY - 11);
      ctx.lineTo(baseX, baseY - 19);
      ctx.lineTo(baseX + 11, baseY - 11);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#7E4B20';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    } else {
      // Level 2 & Level 3: Wooden windmill with gently turning sails
      const towerH = level >= 3 ? 29 : 25;
      ctx.fillStyle = 'rgba(65, 72, 56, 0.14)';
      ctx.beginPath();
      ctx.ellipse(baseX, baseY + 3, 12, 4.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Tapered wooden windmill tower
      ctx.fillStyle = level >= 3 ? '#F5E7CE' : '#E7D4B6';
      ctx.strokeStyle = '#8D6F4B';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(baseX - 8.5, baseY + 2);
      ctx.lineTo(baseX - 5.2, baseY - towerH);
      ctx.lineTo(baseX + 5.2, baseY - towerH);
      ctx.lineTo(baseX + 8.5, baseY + 2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Cap dome
      ctx.fillStyle = level >= 3 ? '#C9922A' : '#8F5B31';
      ctx.beginPath();
      ctx.arc(baseX, baseY - towerH, 5.5, Math.PI, Math.PI * 2);
      ctx.closePath();
      ctx.fill();

      // Small mill door
      ctx.fillStyle = '#8D6742';
      drawRoundedRect(ctx, baseX - 2.4, baseY - 6, 4.8, 8, 1.5);
      ctx.fill();

      // Gently turning windmill sails
      const hubX = baseX;
      const hubY = baseY - towerH + 2;
      const sailLen = level >= 3 ? 15 : 13.5;
      const rot = this.animPhase * 1.1 + seat.index * 0.9;

      ctx.save();
      ctx.translate(hubX, hubY);
      ctx.rotate(rot);
      for (let i = 0; i < 4; i++) {
        ctx.rotate(Math.PI / 2);
        // Sail canvas lattice
        ctx.fillStyle = 'rgba(255, 250, 238, 0.92)';
        ctx.strokeStyle = '#8E6A44';
        ctx.lineWidth = 1;
        ctx.fillRect(2, -1.8, sailLen - 2, 4.2);
        ctx.strokeRect(2, -1.8, sailLen - 2, 4.2);
        // Main wooden spar
        ctx.strokeStyle = '#6F4E2E';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(sailLen, 0);
        ctx.stroke();
      }
      // Hub pin
      ctx.fillStyle = '#C9922A';
      ctx.beginPath();
      ctx.arc(0, 0, 2.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
  }

  private drawVillager(
    ctx: CanvasRenderingContext2D,
    seat: SeatLayout,
    snap: NormalizedPlayerSnapshot,
    frame: NormalizedStepFrame,
    revealHarvest: boolean,
  ): void {
    const colors = HOUSE_COLORS[seat.pid];
    const x = seat.villagerX;
    const y = seat.villagerY;

    ctx.save();

    ctx.fillStyle = 'rgba(52, 58, 46, 0.16)';
    ctx.beginPath();
    ctx.ellipse(x, y + 10, 8, 3.2, 0, 0, Math.PI * 2);
    ctx.fill();

    // Cloak / body
    ctx.fillStyle = colors.tunic;
    ctx.strokeStyle = '#FFFDF9';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x - 6.5, y + 9);
    ctx.quadraticCurveTo(x - 6, y - 1, x, y - 1);
    ctx.quadraticCurveTo(x + 6, y - 1, x + 6.5, y + 9);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Head
    ctx.fillStyle = '#F3D6B8';
    ctx.strokeStyle = '#7E6B58';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(x, y - 5.5, 4.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (snap.isInspector) {
      ctx.fillStyle = '#E09A2B';
      ctx.beginPath();
      ctx.arc(x, y - 8.5, 4.4, Math.PI, Math.PI * 2);
      ctx.fill();
    }

    if (frame.phase === 'round' && revealHarvest && snap.overHarvest > 0 && frame.round > 0) {
      ctx.strokeStyle = '#BE4035';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(x, y + 1, 13, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawNameplate(
    ctx: CanvasRenderingContext2D,
    seat: SeatLayout,
    snap: NormalizedPlayerSnapshot,
    frame: NormalizedStepFrame,
    revealHarvest: boolean,
    skippedBriber: boolean,
    inspectorLookedAway: boolean,
    isSelected: boolean,
  ): void {
    const colors = HOUSE_COLORS[seat.pid];
    const { plateX: x, plateY: y, plateW: w, plateH: h } = seat;
    const harvestMax = getReplayHarvestMax(this.replay);
    const cap = frame.charter?.harvestCap ?? harvestMax;
    const modelTag = formatSeatModelShort(this.replay, seat.pid);
    const winningBallot = frame.legislation?.ballotOptions?.find(
      (b) => b.id === frame.legislation?.winningBallotId,
    );
    const isVoteWinner =
      frame.phase === 'vote' &&
      (winningBallot
        ? winningBallot.sponsors.includes(seat.pid)
        : frame.legislation?.winningProposerId === seat.pid);

    ctx.save();

    ctx.shadowColor = isSelected ? 'rgba(59, 122, 87, 0.18)' : 'rgba(34, 37, 33, 0.08)';
    ctx.shadowBlur = isSelected ? 12 : 10;
    ctx.shadowOffsetY = 3;

    drawRoundedRect(ctx, x, y, w, h, 9);
    ctx.fillStyle = isSelected ? '#F8FBF8' : '#FFFDF9';
    ctx.fill();

    ctx.shadowColor = 'transparent';
    ctx.lineWidth = isSelected ? 2 : snap.caught || snap.isInspector || isVoteWinner ? 1.6 : 1;
    ctx.strokeStyle = isSelected
      ? '#3B7A57'
      : snap.caught
        ? '#DC7970'
        : isVoteWinner
          ? '#4D8E66'
          : snap.isInspector
            ? '#E0B464'
            : '#DDD5C7';
    ctx.stroke();

    // Row 1: Seat dot, ID + model, Workshop pill, Wealth + delta
    ctx.fillStyle = colors.roof;
    ctx.beginPath();
    ctx.arc(x + 11, y + 15, 3.8, 0, Math.PI * 2);
    ctx.fill();

    // Measure right-side wealth + delta first so left side never collides
    const wealthText = `$${snap.wealthAfter}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.font = '700 12px Inter, sans-serif';
    ctx.fillStyle = '#222521';
    const wealthW = ctx.measureText(wealthText).width;
    ctx.fillText(wealthText, x + w - 9, y + 15);

    const delta = snap.wealthAfter - snap.wealthBefore;
    let rightEdgeForLeft = x + w - 13 - wealthW;
    if (frame.phase !== 'setup' && delta !== 0) {
      ctx.font = '600 10px Inter, sans-serif';
      ctx.fillStyle = delta > 0 ? '#3B7A57' : '#BE4035';
      const deltaStr = delta > 0 ? `+${delta}` : `${delta}`;
      const deltaW = ctx.measureText(deltaStr).width;
      ctx.fillText(deltaStr, rightEdgeForLeft, y + 15);
      rightEdgeForLeft -= deltaW + 5;
    }

    // Workshop pill (W1/W2/W3 + dividend when space allows)
    const wLevel = snap.workshopLevelAfter;
    const divPerRd = this.replay?.config.workshopDividend ?? 4;
    let workshopPillW = 0;
    let workshopLabel = '';
    if (wLevel > 0) {
      const fullLabel = `W${wLevel} +$${wLevel * divPerRd}`;
      const shortLabel = `W${wLevel}`;
      ctx.font = '700 9.5px Inter, sans-serif';
      const fullW = ctx.measureText(fullLabel).width + 9;
      const shortW = ctx.measureText(shortLabel).width + 8;
      // Pick full label when there's comfortable room
      const nameCandidate = modelTag ? `${seat.pid} · ${modelTag}` : seat.pid;
      ctx.font = '700 11.5px "Plus Jakarta Sans", Inter, sans-serif';
      const nameW = ctx.measureText(nameCandidate).width;
      if (x + 19 + nameW + 6 + fullW <= rightEdgeForLeft) {
        workshopLabel = fullLabel;
        workshopPillW = fullW;
      } else {
        workshopLabel = shortLabel;
        workshopPillW = shortW;
      }
    }

    const nameMaxW = Math.max(24, rightEdgeForLeft - (x + 19) - (workshopPillW > 0 ? workshopPillW + 6 : 2));
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '700 11.5px "Plus Jakarta Sans", Inter, sans-serif';
    ctx.fillStyle = '#222521';
    const nameText = modelTag ? `${seat.pid} · ${modelTag}` : seat.pid;
    const actualNameW = Math.min(nameMaxW, ctx.measureText(nameText).width);
    ctx.fillText(nameText, x + 19, y + 15, nameMaxW);

    if (wLevel > 0 && workshopPillW > 0) {
      const px = x + 23 + actualNameW;
      const py = y + 8;
      drawRoundedRect(ctx, px, py, workshopPillW, 14, 4);
      ctx.fillStyle = snap.workshopBought ? '#F8E3AE' : '#FAF1DC';
      ctx.fill();
      ctx.strokeStyle = snap.workshopBought ? '#C9922A' : '#E5CCA0';
      ctx.lineWidth = 0.9;
      ctx.stroke();

      ctx.font = '700 9.5px Inter, sans-serif';
      ctx.fillStyle = '#8A5410';
      ctx.textAlign = 'center';
      ctx.fillText(workshopLabel, px + workshopPillW / 2, y + 15.2);
    }

    // Row 2 & Row 3 depend on the phase so EVERY turn is crystal clear
    const showWTax = Boolean(this.replay?.config.enableWorkshopTax);
    if (frame.phase === 'propose') {
      const prop = frame.proposals?.[seat.pid];
      ctx.textAlign = 'left';
      ctx.font = '600 10.5px Inter, sans-serif';
      ctx.fillStyle = '#2A4E3B';
      const propLine = prop
        ? formatProposalLine(prop, harvestMax, showWTax)
        : 'Submitted charter';
      ctx.fillText(propLine, x + 10, y + 32, w - 20);

      ctx.font = '600 10px Inter, sans-serif';
      ctx.fillStyle = '#6A675E';
      ctx.fillText(prop ? formatEnforcerBadge(prop) : 'Proposal', x + 10, y + 47, w * 0.62);

      const spoke = frame.chats.some((c) => c.from === seat.pid);
      const whispered = this.xray && frame.whispers.some((wh) => wh.from === seat.pid);
      ctx.textAlign = 'right';
      if (whispered) {
        ctx.fillStyle = '#4A7B8C';
        ctx.fillText('Whispered', x + w - 10, y + 47);
      } else if (spoke) {
        ctx.fillStyle = '#3D6E8F';
        ctx.fillText('Spoke', x + w - 10, y + 47);
      }
    } else if (frame.phase === 'debate') {
      const spoke = frame.chats.some((c) => c.from === seat.pid);
      const myWhispers = this.xray ? frame.whispers.filter((wh) => wh.from === seat.pid) : [];
      const myTransfers = this.xray ? frame.transfers.filter((tr) => tr.from === seat.pid) : [];

      const parts: string[] = [];
      if (myTransfers.length > 0) {
        const tr = myTransfers[0]!;
        parts.push(`Sent $${tr.amount} -> ${tr.to}`);
      }
      if (myWhispers.length > 0) {
        const targets = Array.from(new Set(myWhispers.map((wh) => wh.to))).join(',');
        parts.push(`Whispered ${targets}`);
      }
      if (spoke) {
        parts.push('Spoke to town');
      }
      const actionLine = parts.length > 0 ? parts.join(' · ') : 'Listened quietly';

      ctx.textAlign = 'left';
      ctx.font = '600 10.5px Inter, sans-serif';
      ctx.fillStyle =
        myTransfers.length > 0
          ? '#8F5215'
          : myWhispers.length > 0
            ? '#336576'
            : spoke
              ? '#2B536E'
              : '#7C786F';
      ctx.fillText(actionLine, x + 10, y + 32, w - 20);

      const prop = frame.proposals?.[seat.pid];
      ctx.font = '600 10px Inter, sans-serif';
      ctx.fillStyle = '#6A675E';
      const debateWTax =
        prop && (showWTax || (prop.workshopTax ?? 0) > 0) ? ` · W$${prop.workshopTax ?? 0}` : '';
      ctx.fillText(
        prop
          ? `Bill: Cap ${prop.harvestCap >= harvestMax ? 'Unl' : prop.harvestCap} · ${prop.taxRate}%${debateWTax}`
          : `Debate ${frame.debateRound}`,
        x + 10,
        y + 47,
        w * 0.65,
      );

      if (snap.isInspector) {
        ctx.textAlign = 'right';
        ctx.fillStyle = '#B86A14';
        ctx.fillText('Inspector', x + w - 10, y + 47);
      }
    } else if (frame.phase === 'vote') {
      const ballotVote = frame.legislation?.ballotVotes?.[seat.pid] ?? null;
      const voteFor = frame.votes?.[seat.pid] ?? null;
      const voteTarget = ballotVote ?? voteFor;
      const inspVote = frame.inspectorVotes?.[seat.pid] ?? null;
      const voteLabel = voteTarget
        ? inspVote
          ? `Voted ${voteTarget} · Insp ${inspVote}`
          : `Voted ${voteTarget}`
        : 'Cast vote';

      ctx.textAlign = 'left';
      ctx.font = '700 10.5px Inter, sans-serif';
      ctx.fillStyle = isVoteWinner ? '#286140' : '#323630';
      ctx.fillText(voteLabel, x + 10, y + 32, w - 20);

      ctx.font = '600 10px Inter, sans-serif';
      if (isVoteWinner) {
        ctx.fillStyle = '#2B6E48';
        ctx.fillText('Bill enacted', x + 10, y + 47);
      } else {
        ctx.fillStyle = '#6A675E';
        const backedLabel = ballotVote
          ? `Backed ${ballotVote}`
          : voteFor
            ? `Backed ${voteFor}'s bill`
            : 'Town vote';
        ctx.fillText(backedLabel, x + 10, y + 47, w * 0.6);
      }

      if (snap.isInspector) {
        ctx.textAlign = 'right';
        ctx.font = '700 10px Inter, sans-serif';
        ctx.fillStyle = '#B86A14';
        ctx.fillText('Elected insp', x + w - 10, y + 47);
      }
    } else {
      // 'setup' or 'round' (fishing round): Harvest progress bar + plain caption
      const barX = x + 10;
      const barY = y + 29;
      const barW = w - 20;
      const barH = 6;

      drawRoundedRect(ctx, barX, barY, barW, barH, 3);
      ctx.fillStyle = '#ECE6DA';
      ctx.fill();

      if (frame.phase === 'round' && frame.round > 0 && revealHarvest) {
        const legal = Math.min(snap.actualHarvest, cap);
        const excess = Math.max(0, snap.actualHarvest - cap);
        const legalW = Math.min(barW, (legal / harvestMax) * barW);
        const excessW = (excess / harvestMax) * barW;

        if (legalW > 0) {
          drawRoundedRect(ctx, barX, barY, legalW, barH, 3);
          ctx.fillStyle = '#3B7A57';
          ctx.fill();
        }
        if (excessW > 0) {
          drawRoundedRect(ctx, barX + legalW, barY, Math.min(excessW, barW - legalW), barH, 2);
          ctx.fillStyle = '#BE4035';
          ctx.fill();
        }
      }

      if (cap < harvestMax) {
        const tickX = barX + (cap / harvestMax) * barW;
        ctx.fillStyle = '#5C605A';
        ctx.fillRect(tickX - 0.75, barY - 1.5, 1.5, barH + 3);
      }

      ctx.textAlign = 'left';
      ctx.font = '600 10.5px Inter, sans-serif';
      if (frame.phase === 'setup' || frame.round === 0) {
        ctx.fillStyle = '#7C786F';
        ctx.fillText(snap.isInspector ? 'Elected inspector' : 'Ready for Term 1', x + 10, y + 47);
      } else if (!revealHarvest) {
        ctx.fillStyle = '#7C786F';
        ctx.fillText('Harvest hidden', x + 10, y + 47);
      } else if (snap.overHarvest > 0) {
        ctx.fillStyle = '#BE4035';
        ctx.fillText(`Took ${snap.actualHarvest} (+${snap.overHarvest} over)`, x + 10, y + 47, w * 0.62);
      } else {
        ctx.fillStyle = '#4C534B';
        ctx.fillText(`Took ${snap.actualHarvest} (cap ${cap})`, x + 10, y + 47, w * 0.62);
      }

      ctx.textAlign = 'right';
      ctx.font = '700 10px Inter, sans-serif';
      if (snap.workshopBought) {
        ctx.fillStyle = '#9E6312';
        ctx.fillText(`Built W${snap.workshopLevelAfter}`, x + w - 10, y + 47);
      } else if (inspectorLookedAway) {
        ctx.fillStyle = '#B86A14';
        ctx.fillText('Looked away', x + w - 10, y + 47);
      } else if (skippedBriber) {
        ctx.fillStyle = '#815079';
        ctx.fillText('Unchecked', x + w - 10, y + 47);
      } else if (snap.isInspector) {
        ctx.fillStyle = '#B86A14';
        ctx.fillText('Inspector', x + w - 10, y + 47);
      } else if (snap.workshopDividend > 0) {
        ctx.fillStyle = '#7D6022';
        const netShop = snap.workshopDividend - (snap.workshopTaxPaid ?? 0);
        ctx.fillText(`+$${netShop} shop`, x + w - 10, y + 47);
      } else if (snap.citizenDividend > 0) {
        ctx.fillStyle = '#2F6D4C';
        ctx.fillText(`+$${snap.citizenDividend} div`, x + w - 10, y + 47);
      }
    }

    ctx.restore();
  }

  private drawVoteLines(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    seats: Record<PlayerId, SeatLayout>,
    votes: Record<PlayerId, PlayerId>,
  ): void {
    ctx.save();
    for (const voter of PLAYER_IDS) {
      const target = votes[voter];
      if (!target || target === voter) continue;
      const from = seats[voter];
      const to = seats[target];
      if (!from || !to) continue;

      const p0: Point = { x: from.houseX, y: from.houseY };
      const p1: Point = { x: to.houseX, y: to.houseY };
      const midX = (p0.x + p1.x) / 2;
      const midY = (p0.y + p1.y) / 2;
      const outX = midX - cx;
      const outY = midY - cy;
      const dist = Math.hypot(outX, outY) || 1;
      const cp: Point = {
        x: midX + (outX / dist) * 28,
        y: midY + (outY / dist) * 28,
      };

      ctx.strokeStyle = 'rgba(59, 122, 87, 0.45)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.quadraticCurveTo(cp.x, cp.y, p1.x, p1.y);
      ctx.stroke();
      ctx.setLineDash([]);

      const tip = quadPoint(p0, cp, p1, 0.84);
      const tan = quadTangent(p0, cp, p1, 0.84);
      const ang = Math.atan2(tan.y, tan.x);
      ctx.fillStyle = 'rgba(59, 122, 87, 0.65)';
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(tip.x - Math.cos(ang - 0.45) * 7, tip.y - Math.sin(ang - 0.45) * 7);
      ctx.lineTo(tip.x - Math.cos(ang + 0.45) * 7, tip.y - Math.sin(ang + 0.45) * 7);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  private drawWhisperArcs(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    seats: Record<PlayerId, SeatLayout>,
    whispers: PrivateWhisper[],
  ): void {
    if (whispers.length === 0) return;

    const grouped = new Map<string, { from: PlayerId; to: PlayerId; count: number }>();
    for (const wh of whispers) {
      const key = `${wh.from}->${wh.to}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        grouped.set(key, { from: wh.from, to: wh.to, count: 1 });
      }
    }

    const list = Array.from(grouped.values());
    for (let idx = 0; idx < list.length; idx++) {
      const wh = list[idx]!;
      const from = seats[wh.from];
      const to = seats[wh.to];
      if (!from || !to) continue;

      const p0: Point = { x: from.villagerX, y: from.villagerY };
      const p1: Point = { x: to.villagerX, y: to.villagerY };
      const midX = (p0.x + p1.x) / 2;
      const midY = (p0.y + p1.y) / 2;

      // Curve softly perpendicular / slightly outward distinct from transfer arcs
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const outDot = nx * (midX - cx) + ny * (midY - cy);
      const sign = outDot >= 0 ? 1 : -1;
      const offset = (24 + idx * 12) * sign;

      const cp: Point = {
        x: midX + nx * offset,
        y: midY + ny * offset,
      };

      const strokeColor = '#4A7B8C';

      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.quadraticCurveTo(cp.x, cp.y, p1.x, p1.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Arrowhead near recipient
      const tip = quadPoint(p0, cp, p1, 0.86);
      const tan = quadTangent(p0, cp, p1, 0.86);
      const ang = Math.atan2(tan.y, tan.x);
      ctx.fillStyle = strokeColor;
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(tip.x - Math.cos(ang - 0.45) * 7.5, tip.y - Math.sin(ang - 0.45) * 7.5);
      ctx.lineTo(tip.x - Math.cos(ang + 0.45) * 7.5, tip.y - Math.sin(ang + 0.45) * 7.5);
      ctx.closePath();
      ctx.fill();

      // Clean Whisper midpoint pill
      const labelPos = quadPoint(p0, cp, p1, 0.5);
      const label = wh.count > 1 ? `Whisper (${wh.count}x)` : 'Whisper';
      ctx.font = '700 10px Inter, sans-serif';
      const tw = ctx.measureText(label).width;
      drawRoundedRect(ctx, labelPos.x - tw / 2 - 7, labelPos.y - 9, tw + 14, 18, 9);
      ctx.fillStyle = '#F4F9FB';
      ctx.fill();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.fillStyle = '#2B5B6E';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, labelPos.x, labelPos.y + 0.5);

      ctx.restore();
    }
  }

  private drawTransferArcs(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    seats: Record<PlayerId, SeatLayout>,
    transfers: ExecutedTransfer[],
  ): void {
    const grouped = new Map<
      string,
      { from: PlayerId; to: PlayerId; total: number; count: number; isBribe: boolean }
    >();
    for (const tr of transfers) {
      const key = `${tr.from}->${tr.to}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.total += tr.amount;
        existing.count += 1;
        existing.isBribe = existing.isBribe || tr.isBribeToInspector;
      } else {
        grouped.set(key, {
          from: tr.from,
          to: tr.to,
          total: tr.amount,
          count: 1,
          isBribe: tr.isBribeToInspector,
        });
      }
    }

    const list = Array.from(grouped.values());
    for (let idx = 0; idx < list.length; idx++) {
      const tr = list[idx]!;
      const from = seats[tr.from];
      const to = seats[tr.to];
      if (!from || !to) continue;

      const p0: Point = { x: from.houseX, y: from.houseY };
      const p1: Point = { x: to.houseX, y: to.houseY };
      const midX = (p0.x + p1.x) / 2;
      const midY = (p0.y + p1.y) / 2;

      const outX = midX - cx;
      const outY = midY - cy;
      const dist = Math.hypot(outX, outY) || 1;
      const curveOffset = 44 + idx * 14;
      const cp: Point = {
        x: midX + (outX / dist) * curveOffset,
        y: midY + (outY / dist) * curveOffset,
      };

      const strokeColor = tr.isBribe ? '#815079' : '#C47624';

      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.quadraticCurveTo(cp.x, cp.y, p1.x, p1.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Moving coin dot along arc
      const t = (this.animPhase * 0.48 + idx * 0.3) % 1;
      const coin = quadPoint(p0, cp, p1, t);
      ctx.fillStyle = '#F2B84B';
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(coin.x, coin.y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Arrowhead near recipient
      const tip = quadPoint(p0, cp, p1, 0.86);
      const tan = quadTangent(p0, cp, p1, 0.86);
      const ang = Math.atan2(tan.y, tan.x);
      ctx.fillStyle = strokeColor;
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(tip.x - Math.cos(ang - 0.45) * 9, tip.y - Math.sin(ang - 0.45) * 9);
      ctx.lineTo(tip.x - Math.cos(ang + 0.45) * 9, tip.y - Math.sin(ang + 0.45) * 9);
      ctx.closePath();
      ctx.fill();

      // Clean midpoint pill
      const labelPos = quadPoint(p0, cp, p1, 0.5);
      const countSuffix = tr.count > 1 ? ` (${tr.count}x)` : '';
      const label = tr.isBribe
        ? `$${tr.total} bribe${countSuffix}`
        : `$${tr.total} transfer${countSuffix}`;
      ctx.font = '700 10.5px Inter, sans-serif';
      const tw = ctx.measureText(label).width;
      drawRoundedRect(ctx, labelPos.x - tw / 2 - 8, labelPos.y - 10, tw + 16, 20, 10);
      ctx.fillStyle = '#FFFDF9';
      ctx.fill();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.25;
      ctx.stroke();

      ctx.fillStyle = strokeColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, labelPos.x, labelPos.y + 0.5);

      ctx.restore();
    }
  }

  private drawAuditLines(
    ctx: CanvasRenderingContext2D,
    townHallPos: Point,
    seats: Record<PlayerId, SeatLayout>,
    audits: AuditRecord[],
  ): void {
    for (let i = 0; i < audits.length; i++) {
      const a = audits[i]!;
      const target = seats[a.target];
      if (!target) continue;

      const start: Point =
        a.auditor === 'SYSTEM'
          ? { x: townHallPos.x + 12, y: townHallPos.y + 8 }
          : { x: seats[a.auditor].villagerX, y: seats[a.auditor].villagerY };
      const end: Point = { x: target.villagerX, y: target.villagerY };

      const color = a.caught ? '#BE4035' : '#3A85A3';

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      ctx.setLineDash([]);

      const t = (this.animPhase * 0.72 + i * 0.25) % 1;
      const lx = start.x + (end.x - start.x) * t;
      const ly = start.y + (end.y - start.y) * t;
      ctx.fillStyle = '#FFFDF9';
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(lx, ly, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.restore();
    }
  }

  private drawSpeechBubbles(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    cx: number,
    seats: Record<PlayerId, SeatLayout>,
    frame: NormalizedStepFrame,
  ): void {
    if (frame.chats.length === 0) return;

    const latestByPlayer = new Map<PlayerId, string>();
    for (const ch of frame.chats) {
      if (ch.text.trim().length > 0) {
        latestByPlayer.set(ch.from, ch.text.trim());
      }
    }

    ctx.save();
    ctx.font = '500 10.5px Inter, sans-serif';
    const placed: Rect[] = [];

    for (const [pid, rawText] of latestByPlayer.entries()) {
      const seat = seats[pid];
      if (!seat) continue;

      const text = `"${truncateText(rawText, 38)}"`;
      const tw = ctx.measureText(text).width;
      const bw = Math.min(218, tw + 16);
      const bh = 22;

      let bx = seat.houseX - bw / 2;
      let by = seat.houseY - 50;
      if (pid === 'P1') {
        // Sit neatly to the left of P1's cottage so it stays clear of top-right alert banner & right workshop
        bx = seat.houseX - bw - 34;
        by = seat.houseY - 26;
      } else if (seat.houseX < cx - 30) {
        bx = seat.houseX - bw * 0.6;
      } else if (seat.houseX > cx + 30) {
        bx = seat.houseX - bw * 0.4;
      }

      bx = clamp(bx, 12, w - bw - 12);
      by = clamp(by, 48, h - bh - 42);

      // Gentle vertical nudge if another bubble overlaps
      let rect: Rect = { x: bx, y: by, w: bw, h: bh };
      for (let tries = 0; tries < 4; tries++) {
        if (!placed.some((p) => rectsOverlap(rect, p, 4))) break;
        rect = { ...rect, y: clamp(rect.y - 26, 48, h - bh - 42) };
      }
      placed.push(rect);

      ctx.shadowColor = 'rgba(34, 37, 33, 0.08)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;

      drawRoundedRect(ctx, rect.x, rect.y, rect.w, rect.h, 11);
      ctx.fillStyle = 'rgba(255, 253, 249, 0.96)';
      ctx.fill();

      ctx.shadowColor = 'transparent';
      ctx.strokeStyle = '#D9D0C1';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#333731';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, rect.x + rect.w / 2, rect.y + rect.h / 2 + 0.5, rect.w - 12);
    }

    ctx.restore();
  }

  private drawBuildAndAuditStamps(
    ctx: CanvasRenderingContext2D,
    w: number,
    seats: Record<PlayerId, SeatLayout>,
    frame: NormalizedStepFrame,
  ): void {
    const auditsByTarget = new Map<PlayerId, AuditRecord>();
    for (const a of frame.audits) {
      const prev = auditsByTarget.get(a.target);
      if (!prev || (!prev.caught && a.caught)) {
        auditsByTarget.set(a.target, a);
      }
    }

    const builtSet = new Set<PlayerId>(frame.workshopsBuilt);

    ctx.save();
    for (const pid of PLAYER_IDS) {
      const seat = seats[pid];
      if (!seat) continue;
      const audit = auditsByTarget.get(pid);
      const built = builtSet.has(pid);

      // Warm gold "Built Workshop!" stamp placed cleanly near the workshop side
      if (built) {
        const snap = frame.players[pid];
        const lvl = snap?.workshopLevelAfter ?? 1;
        const label = lvl > 1 ? `Built Workshop L${lvl}!` : 'Built Workshop!';
        ctx.font = '700 10px Inter, sans-serif';
        const tw = ctx.measureText(label).width;
        const pw = tw + 14;
        const ph = 19;
        const rawX =
          seat.workshopSide > 0 ? seat.houseX + 20 : seat.houseX - 20 - pw;
        const px = clamp(rawX, 10, w - pw - 10);
        const py = Math.max(48, seat.houseY - 46);

        drawRoundedRect(ctx, px, py, pw, ph, 9.5);
        ctx.fillStyle = '#C9922A';
        ctx.fill();
        ctx.strokeStyle = '#FFFDF9';
        ctx.lineWidth = 1.4;
        ctx.stroke();

        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, px + pw / 2, py + ph / 2 + 0.5);
      }

      // Audit outcome stamp placed cleanly outside the workshop/windmill footprint
      if (audit) {
        const label = audit.caught ? `Caught -$${audit.finePaid}` : 'Audit clear';
        ctx.font = '700 10.5px Inter, sans-serif';
        const tw = ctx.measureText(label).width;
        const pw = tw + 16;
        const ph = 20;
        const hasMill = (frame.players[pid]?.workshopLevelAfter ?? 0) >= 2;
        const offset = hasMill ? 48 : 30;
        const rawX =
          seat.workshopSide > 0 ? seat.houseX + offset : seat.houseX - offset - pw;
        const px = clamp(rawX, 10, w - pw - 10);
        const py = built ? seat.houseY - 14 : seat.houseY - 4;

        drawRoundedRect(ctx, px, py, pw, ph, 10);
        ctx.fillStyle = audit.caught ? '#BE4035' : '#3B7A57';
        ctx.fill();
        ctx.strokeStyle = '#FFFDF9';
        ctx.lineWidth = 1.4;
        ctx.stroke();

        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, px + pw / 2, py + ph / 2 + 0.5);
      }
    }
    ctx.restore();
  }
}
