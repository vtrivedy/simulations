/**
 * Sky Siege Esports 4-Team HUD, Dual Public Diplomacy / Private Team Comms Panels,
 * Timeline Markers, and Collapsible Right Inspector Drawer DOM Renderer.
 */

import {
  formatModelName,
  isBedDestroyedEvent,
  isBedShieldBrokenEvent,
  isBombEvent,
  isFinalKillEvent,
  isTileBreakEvent,
} from './replay-loader';
import {
  TEAM_HEX,
  TEAM_NAMES,
  type ChatMessage,
  type DrawerTab,
  type LoadedReplay,
  type ReplayFrame,
  type SeatId,
  type TeamId,
} from './types';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function compactModel(raw: string): string {
  const clean = formatModelName(raw, false);
  return clean.length > 14 ? `${clean.slice(0, 13)}…` : clean;
}

function heartsText(hp: number, maxHp: number): string {
  const filled = Math.max(0, Math.min(maxHp, hp));
  const empty = Math.max(0, maxHp - filled);
  return '❤️'.repeat(filled) + '🖤'.repeat(empty);
}

export interface UiCallbacks {
  onSelectTeamFog(team: TeamId): void;
  onSelectSeat(seatId: SeatId): void;
  onJumpToFrame(frameIdx: number): void;
}

export class SkySiegeUi {
  private readonly scoreboardEl = document.getElementById('scoreboard')!;
  private readonly clockEl = document.getElementById('hud-clock')!;
  private readonly suddenDeathEl = document.getElementById('hud-sudden-death')!;
  private readonly liveBadgeEl = document.getElementById('live-badge')!;
  private readonly beatReadoutEl = document.getElementById('beat-readout')!;
  private readonly headlineTextEl = document.getElementById('headline-text')!;
  private readonly headlineDotEl = document.getElementById('headline-dot')!;
  private readonly timelineTicksEl = document.getElementById('timeline-ticks')!;
  private readonly scrubberEl = document.getElementById('scrubber') as HTMLInputElement;
  private readonly commsPublicEl = document.getElementById('comms-public')!;
  private readonly commsPrivateEl = document.getElementById('comms-private')!;
  private readonly drawerEl = document.getElementById('inspector-drawer')!;
  private readonly drawerBodyEl = document.getElementById('drawer-body')!;
  private readonly callbacks: UiCallbacks;

  private lastReplayKey = '';
  private lastFrameRendered = -1;
  private lastDrawerKey = '';

  constructor(callbacks: UiCallbacks) {
    this.callbacks = callbacks;
  }

  public syncTimeline(replay: LoadedReplay): void {
    const count = Math.max(1, replay.record.frames.length);
    this.scrubberEl.min = '0';
    this.scrubberEl.max = String(count - 1);

    const key = `${replay.id}:${count}:${replay.markers.length}`;
    if (key === this.lastReplayKey) return;
    this.lastReplayKey = key;

    const frag = document.createDocumentFragment();
    const denom = Math.max(1, count - 1);
    for (const m of replay.markers) {
      const tick = document.createElement('span');
      tick.className = `tl-tick kind-${m.kind}`;
      tick.style.left = `${(m.frameIdx / denom) * 100}%`;
      tick.title = `B${m.beat}: ${m.label}`;
      frag.appendChild(tick);
    }
    this.timelineTicksEl.innerHTML = '';
    this.timelineTicksEl.appendChild(frag);
  }

  public update(
    replay: LoadedReplay,
    frameIdx: number,
    commsEnabled: boolean,
    drawerOpen: boolean,
    drawerTab: DrawerTab,
    selectedSeat: SeatId,
  ): void {
    const frames = replay.record.frames;
    if (frames.length === 0) return;

    const idx = Math.max(0, Math.min(frames.length - 1, frameIdx));
    const frame = frames[idx]!;
    const maxBeats = replay.record.config.maxBeats || 55;
    const sdBeat = replay.record.config.suddenDeathBeat || 35;

    this.liveBadgeEl.hidden = !replay.isLive;
    const beatStr = `B${String(frame.beat).padStart(3, '0')}/${maxBeats}`;
    this.clockEl.textContent = beatStr;
    this.beatReadoutEl.textContent = beatStr;
    this.suddenDeathEl.hidden = frame.beat < sdBeat;
    this.scrubberEl.value = String(idx);

    const drawerKey = `${replay.id}:${idx}:${drawerOpen}:${drawerTab}:${selectedSeat}:${commsEnabled}`;
    if (this.lastFrameRendered !== idx || this.lastDrawerKey !== drawerKey) {
      this.lastFrameRendered = idx;
      this.lastDrawerKey = drawerKey;

      this.renderScoreboard(replay, frame);
      this.renderHeadline(frame);
      this.renderCommsPanels(replay, idx, commsEnabled, drawerOpen);
      if (drawerOpen) {
        this.renderDrawer(replay, idx, drawerTab, selectedSeat);
      }
    }
  }

  private renderScoreboard(replay: LoadedReplay, frame: ReplayFrame): void {
    const cards: string[] = [];
    for (let t = 0; t < 4; t++) {
      const team = t as TeamId;
      const bed = frame.beds[team];
      const members = frame.players.filter((p) => p.team === team);
      const aliveOrRespawning = members.filter((p) => p.status !== 'eliminated').length;
      const kills = members.reduce((acc, p) => acc + p.stats.kills, 0);
      const fKills = members.reduce((acc, p) => acc + p.stats.finalKills, 0);
      const teamGold = members.reduce((acc, p) => acc + p.gold, 0);
      const eliminated = aliveOrRespawning === 0;
      const model = compactModel(replay.teamModels[team]);

      const bedIcon = !bed?.alive ? '💀' : bed.shield ? '🛏🛡' : '🛏';
      const bedTitle = !bed?.alive
        ? 'Bed Destroyed (Permadeath!)'
        : bed.shield
          ? 'Bed Intact + Shield'
          : 'Bed Intact';
      const pips = `${aliveOrRespawning}/2`;

      cards.push(`
        <div class="team-card team-${team} ${eliminated ? 'is-eliminated' : ''}" data-team="${team}" title="${escapeHtml(TEAM_NAMES[team])} (${escapeHtml(formatModelName(replay.teamModels[team], true))}) — Click to view Team Fog-of-War">
          <div class="tc-main">
            <div class="tc-row-top">
              <span class="tc-name" style="color:${TEAM_HEX[team]}">${escapeHtml(model)}</span>
              <span class="tc-bed" title="${bedTitle}">${bedIcon}</span>
            </div>
            <div class="tc-row-bot mono">
              <span class="tc-pips" title="Active Players">${pips}</span>
              <span class="tc-gold" title="Team Carried Gold">🪙${teamGold}</span>
              <span title="Kills / Final Kills">${kills}K/${fKills}F</span>
            </div>
          </div>
        </div>
      `);
    }
    this.scoreboardEl.innerHTML = cards.join('');
    this.scoreboardEl.querySelectorAll<HTMLElement>('.team-card').forEach((el) => {
      el.onclick = () => {
        const t = Number(el.dataset.team) as TeamId;
        this.callbacks.onSelectTeamFog(t);
      };
    });
  }

  private renderHeadline(frame: ReplayFrame): void {
    const priority =
      frame.events.find((e) => e.kind === 'match_end') ??
      frame.events.find((e) => e.kind === 'sudden_death') ??
      frame.events.find((e) => isBedDestroyedEvent(e)) ??
      frame.events.find((e) => e.kind === 'void_kill') ??
      frame.events.find((e) => isFinalKillEvent(e, frame)) ??
      frame.events.find((e) => isBombEvent(e)) ??
      frame.events.find((e) => isBedShieldBrokenEvent(e)) ??
      frame.events.find((e) => e.kind === 'kill') ??
      frame.events.find((e) => isTileBreakEvent(e)) ??
      frame.events.find((e) => e.kind === 'buy') ??
      frame.events.find((e) => e.kind === 'give') ??
      frame.events.find((e) => e.kind === 'bridge_place') ??
      frame.events[0];

    if (!priority) {
      this.headlineTextEl.textContent = `Beat ${frame.beat}: Teams collecting Gold & bridging to Center Mine`;
      this.headlineDotEl.style.background = '#facc15';
      return;
    }

    this.headlineTextEl.textContent = `B${frame.beat} · ${priority.detail}`;
    if (isBedDestroyedEvent(priority) || priority.kind === 'sudden_death') {
      this.headlineDotEl.style.background = '#ef4444';
    } else if (isBombEvent(priority)) {
      this.headlineDotEl.style.background = '#fb923c';
    } else if (priority.kind === 'void_kill' || isTileBreakEvent(priority)) {
      this.headlineDotEl.style.background = '#e879f9';
    } else if (isFinalKillEvent(priority, frame) || priority.kind === 'match_end') {
      this.headlineDotEl.style.background = '#facc15';
    } else {
      const team =
        priority.actorSeat !== undefined
          ? (Math.floor(priority.actorSeat / 2) as TeamId)
          : priority.targetTeam;
      this.headlineDotEl.style.background = team !== undefined ? TEAM_HEX[team] : '#38bdf8';
    }
  }

  private renderCommsPanels(
    replay: LoadedReplay,
    frameIdx: number,
    enabled: boolean,
    drawerOpen: boolean,
  ): void {
    if (!enabled) {
      this.commsPublicEl.hidden = true;
      this.commsPrivateEl.hidden = true;
      return;
    }

    // Bottom-Left: Public Diplomacy (ALL) — 3 most recent global messages
    const publicMsgs: ChatMessage[] = [];
    const pubStart = Math.max(0, frameIdx - 28);
    for (let i = pubStart; i <= frameIdx; i++) {
      const f = replay.record.frames[i]!;
      for (const gm of f.globalChat) publicMsgs.push(gm);
    }
    const pubSlice = publicMsgs.slice(-3);

    if (pubSlice.length === 0) {
      this.commsPublicEl.hidden = true;
    } else {
      this.commsPublicEl.hidden = false;
      this.commsPublicEl.innerHTML = `
        <div class="comms-header">
          <span>📢 PUBLIC DIPLOMACY (ALL)</span>
          <span class="mono" style="opacity:0.75">VISIBLE TO ALL</span>
        </div>
        <div class="comms-list">
          ${pubSlice
            .map(
              (msg) => `
            <div class="comms-row">
              <span class="comms-scope scope-team-${msg.team}">[${TEAM_NAMES[msg.team].toUpperCase()}]</span>
              <span class="comms-sender" style="color:${TEAM_HEX[msg.team]}">${escapeHtml(msg.tag)}</span>
              <span class="comms-text">${escapeHtml(msg.text)}</span>
              <span class="comms-beat">B${msg.beat}</span>
            </div>
          `,
            )
            .join('')}
        </div>
      `;
    }

    // Bottom-Right: Private Team Comms — auto-hide when Right Inspector Drawer is open
    if (drawerOpen) {
      this.commsPrivateEl.hidden = true;
      return;
    }

    const privateMsgs: ChatMessage[] = [];
    const privStart = Math.max(0, frameIdx - 16);
    for (let i = privStart; i <= frameIdx; i++) {
      const f = replay.record.frames[i]!;
      for (const teamMsgs of f.teamChat) {
        for (const tm of teamMsgs) privateMsgs.push(tm);
      }
    }
    const privSlice = privateMsgs.slice(-3);

    if (privSlice.length === 0) {
      this.commsPrivateEl.hidden = true;
    } else {
      this.commsPrivateEl.hidden = false;
      this.commsPrivateEl.innerHTML = `
        <div class="comms-header">
          <span>🔒 PRIVATE TEAM COMMS</span>
          <span class="mono" style="opacity:0.75">SECRET RADIO</span>
        </div>
        <div class="comms-list">
          ${privSlice
            .map(
              (msg) => `
            <div class="comms-row">
              <span class="comms-scope scope-team-${msg.team}">[${TEAM_NAMES[msg.team].toUpperCase()}]</span>
              <span class="comms-sender" style="color:${TEAM_HEX[msg.team]}">${escapeHtml(msg.tag)}</span>
              <span class="comms-text">${escapeHtml(msg.text)}</span>
              <span class="comms-beat">B${msg.beat}</span>
            </div>
          `,
            )
            .join('')}
        </div>
      `;
    }
  }

  private renderDrawer(
    replay: LoadedReplay,
    frameIdx: number,
    tab: DrawerTab,
    selectedSeat: SeatId,
  ): void {
    const frame = replay.record.frames[frameIdx]!;
    if (tab === 'feed') {
      this.renderFeedTab(replay, frameIdx);
    } else if (tab === 'stats') {
      this.renderStatsTab(replay, frame);
    } else {
      this.renderPlayerTab(replay, frame, selectedSeat);
    }
  }

  private renderFeedTab(replay: LoadedReplay, frameIdx: number): void {
    const rows: string[] = [];
    const start = Math.max(0, frameIdx - 10);
    for (let i = frameIdx; i >= start; i--) {
      const f = replay.record.frames[i]!;
      const interesting = f.events.filter(
        (e) => e.kind !== 'gold_collected' && e.kind !== 'action_failed',
      );
      for (let j = interesting.length - 1; j >= 0; j--) {
        const ev = interesting[j]!;
        const fk = isFinalKillEvent(ev, f);
        const evCls = fk ? 'final_kill' : ev.kind;
        rows.push(`
          <div class="feed-item ev-${evCls}" data-jump="${i}" style="cursor:pointer">
            <span class="feed-beat">B${f.beat}</span>
            <span>${escapeHtml(ev.detail)}</span>
          </div>
        `);
      }
    }

    if (rows.length === 0) {
      rows.push('<div class="muted">No combat or siege events in recent beats.</div>');
    }

    this.drawerBodyEl.innerHTML = `<div class="sec-title">Live Beat Event Feed</div>${rows.join('')}`;
    this.drawerBodyEl.querySelectorAll<HTMLElement>('[data-jump]').forEach((el) => {
      el.onclick = () => this.callbacks.onJumpToFrame(Number(el.dataset.jump));
    });
  }

  private renderStatsTab(replay: LoadedReplay, frame: ReplayFrame): void {
    const teamRows: string[] = [];
    for (let t = 0; t < 4; t++) {
      const team = t as TeamId;
      const bed = frame.beds[team];
      const members = frame.players.filter((p) => p.team === team);
      const kills = members.reduce((s, p) => s + p.stats.kills, 0);
      const fKills = members.reduce((s, p) => s + p.stats.finalKills, 0);
      const vKills = members.reduce((s, p) => s + p.stats.voidKills, 0);
      const bedsB = members.reduce((s, p) => s + p.stats.bedsBroken, 0);
      const bombs = members.reduce((s, p) => s + p.stats.bombsUsed, 0);
      const gold = members.reduce((s, p) => s + p.gold, 0);

      teamRows.push(`
        <tr>
          <td>
            <strong style="color:${TEAM_HEX[team]}">${TEAM_NAMES[team]}</strong>
            <div class="muted" style="font-size:9.5px">${escapeHtml(compactModel(replay.teamModels[team]))}</div>
          </td>
          <td class="mono">${!bed?.alive ? '💀' : bed.shield ? '🛏🛡' : '🛏'}</td>
          <td class="mono">${kills}/${fKills}</td>
          <td class="mono">${vKills}</td>
          <td class="mono">${bedsB}</td>
          <td class="mono">${bombs}</td>
          <td class="mono" style="color:#fde047">🪙${gold}</td>
        </tr>
      `);
    }

    const seatRows = frame.players
      .map((p) => {
        const statusIcon =
          p.status === 'alive'
            ? heartsText(p.hp, p.maxHp || 3)
            : p.status === 'respawning'
              ? `⏱${p.respawnTimer}`
              : '☠';
        return `
          <tr data-seat="${p.seatId}" style="cursor:pointer">
            <td><strong style="color:${TEAM_HEX[p.team]}">${p.tag}</strong></td>
            <td class="mono">${statusIcon}</td>
            <td class="mono" style="color:#fde047">🪙${p.gold}</td>
            <td>${p.hasGoldSword ? '⚔ Gold (2❤️)' : 'Sword (1❤️)'}</td>
            <td class="mono">${p.bombs > 0 ? `💣${p.bombs}` : '—'}</td>
            <td class="mono">${p.stats.kills}/${p.stats.finalKills}</td>
          </tr>
        `;
      })
      .join('');

    this.drawerBodyEl.innerHTML = `
      <div class="sec-title">4-Team Siege Standings</div>
      <table class="stats-table">
        <thead>
          <tr>
            <th>Team</th>
            <th>Bed</th>
            <th>K/FK</th>
            <th>Void</th>
            <th>Beds</th>
            <th>Bombs</th>
            <th>Gold</th>
          </tr>
        </thead>
        <tbody>${teamRows.join('')}</tbody>
      </table>

      <div class="sec-title">All 8 Seats (Click to Inspect Loadout)</div>
      <table class="stats-table">
        <thead>
          <tr>
            <th>Seat</th>
            <th>Hearts</th>
            <th>Gold</th>
            <th>Sword</th>
            <th>Bombs</th>
            <th>K/FK</th>
          </tr>
        </thead>
        <tbody>${seatRows}</tbody>
      </table>
    `;

    this.drawerBodyEl.querySelectorAll<HTMLElement>('[data-seat]').forEach((el) => {
      el.onclick = () => this.callbacks.onSelectSeat(Number(el.dataset.seat) as SeatId);
    });
  }

  private renderPlayerTab(replay: LoadedReplay, frame: ReplayFrame, selectedSeat: SeatId): void {
    const p = frame.players[selectedSeat] ?? frame.players[0]!;
    const bed = frame.beds[p.team];

    const seatButtons = frame.players
      .map(
        (pl) => `
        <button class="seat-pill ${pl.seatId === p.seatId ? 'is-selected' : ''}" data-pick-seat="${pl.seatId}" style="border-top:2px solid ${TEAM_HEX[pl.team]}">
          ${pl.tag} ${pl.status === 'eliminated' ? '☠' : pl.status === 'respawning' ? '⏱' : ''}
        </button>
      `,
      )
      .join('');

    this.drawerBodyEl.innerHTML = `
      <div class="sec-title">Select Seat (Click Player on Map or Below)</div>
      <div class="seat-picker">${seatButtons}</div>

      <div class="player-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
          <div>
            <strong style="font-size:14px;color:${TEAM_HEX[p.team]}">${p.tag}</strong>
            <span class="muted" style="margin-left:6px">${TEAM_NAMES[p.team]} · ${escapeHtml(formatModelName(replay.teamModels[p.team], true))}</span>
          </div>
          <span class="mono" style="font-weight:700">${p.status.toUpperCase()}</span>
        </div>
        <div class="mono" style="display:flex;gap:10px;font-size:11px;margin-bottom:6px;flex-wrap:wrap">
          <span>Hearts: <strong>${heartsText(p.hp, p.maxHp || 3)} (${p.hp}/${p.maxHp || 3})</strong></span>
          <span>Pos: <strong>(${p.x},${p.z})</strong></span>
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:11px">
          <span>🪙 Gold: <strong style="color:#fde047">${p.gold}</strong></span>
          <span>⚔ Weapon: <strong>${p.hasGoldSword ? 'Gold Sword (2❤️)' : 'Basic Sword (1❤️)'}</strong></span>
          <span>💣 Bombs: <strong>${p.bombs}</strong></span>
        </div>
        <div style="margin-top:6px;font-size:10.5px" class="muted">
          Team Bed: <strong>${!bed?.alive ? '💀 DESTROYED (PERMADEATH)' : bed.shield ? '🛏🛡 INTACT + SHIELD' : '🛏 INTACT'}</strong>
        </div>
      </div>

      <div class="sec-title">Combat &amp; Economy Totals</div>
      <div class="inv-grid mono">
        <div class="inv-chip"><span class="muted">Kills / FK</span><strong>${p.stats.kills} / ${p.stats.finalKills}</strong></div>
        <div class="inv-chip"><span class="muted">Void / Beds</span><strong>${p.stats.voidKills} / ${p.stats.bedsBroken}</strong></div>
        <div class="inv-chip"><span class="muted">Gold Collected</span><strong>🪙${p.stats.goldCollected}</strong></div>
        <div class="inv-chip"><span class="muted">Looted / Shared</span><strong>${p.stats.goldLooted} / ${p.stats.goldShared}</strong></div>
        <div class="inv-chip"><span class="muted">Wool Placed</span><strong>${p.stats.blocksPlaced}</strong></div>
        <div class="inv-chip"><span class="muted">Blocks Broken</span><strong>${p.stats.blocksBroken}</strong></div>
        <div class="inv-chip"><span class="muted">Bombs Used</span><strong>${p.stats.bombsUsed}</strong></div>
        <div class="inv-chip"><span class="muted">Shields Broken</span><strong>${p.stats.shieldsBroken}</strong></div>
      </div>
    `;

    this.drawerBodyEl.querySelectorAll<HTMLElement>('[data-pick-seat]').forEach((el) => {
      el.onclick = () => this.callbacks.onSelectSeat(Number(el.dataset.pickSeat) as SeatId);
    });
  }

  public setDrawerVisible(open: boolean, tab: DrawerTab): void {
    this.drawerEl.hidden = !open;
    const btnDrawer = document.getElementById('btn-drawer');
    if (btnDrawer) {
      btnDrawer.setAttribute('aria-expanded', String(open));
      btnDrawer.classList.toggle('is-active', open);
    }
    (['feed', 'stats', 'player'] as const).forEach((t) => {
      const el = document.getElementById(`tab-${t}`);
      if (el) {
        el.classList.toggle('is-active', t === tab);
        el.setAttribute('aria-selected', String(t === tab));
      }
    });
  }
}
