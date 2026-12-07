/**
 * Esports 4-Team HUD, Dual Diplomacy/Team Comms Ticker, Timeline Markers,
 * and Right Collapsible Inspector Drawer DOM Renderer.
 */

import { isBedBrokenEvent, isFinalKillEvent } from './replay-loader';
import {
  ARMOR_NAMES,
  INVENTORY_ITEMS,
  SWORD_NAMES,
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

function shortModelName(raw: string): string {
  const clean = raw.replace(/^(anthropic|openai|google|models)\//i, '');
  return clean.length > 14 ? `${clean.slice(0, 13)}…` : clean;
}

export interface UiCallbacks {
  onSelectTeamFog(team: TeamId): void;
  onSelectSeat(seatId: SeatId): void;
  onJumpToFrame(frameIdx: number): void;
}

export class BedwarsUi {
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
    const maxBeats = replay.record.config.maxBeats || 60;
    const sdBeat = replay.record.config.suddenDeathBeat || 45;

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
      const upg = frame.upgrades[team];
      const members = frame.players.filter((p) => p.team === team);
      const aliveOrRespawning = members.filter((p) => p.status !== 'eliminated').length;
      const kills = members.reduce((acc, p) => acc + p.stats.kills, 0);
      const fKills = members.reduce((acc, p) => acc + p.stats.finalKills, 0);
      const eliminated = aliveOrRespawning === 0;
      const model = shortModelName(replay.teamModels[team]);

      const bedIcon = bed?.alive ? '🛏' : '💀';
      const pips = `${aliveOrRespawning}/2`;
      const sharpCls = upg?.sharpness ? 'upg-on' : 'upg-off';
      const protCls = upg?.protection ? 'upg-on' : 'upg-off';
      const forgeCls = upg?.forge ? 'upg-on' : 'upg-off';

      cards.push(`
        <div class="team-card team-${team} ${eliminated ? 'is-eliminated' : ''}" data-team="${team}" title="${escapeHtml(TEAM_NAMES[team])} (${escapeHtml(replay.teamModels[team])}) — Click to view Team Fog-of-War">
          <div class="tc-main">
            <div class="tc-row-top">
              <span class="tc-name" style="color:${TEAM_HEX[team]}">${escapeHtml(model)}</span>
              <span class="tc-bed" title="${bed?.alive ? 'Bed Intact' : 'Bed Destroyed'}">${bedIcon}</span>
            </div>
            <div class="tc-row-bot mono">
              <span class="tc-pips" title="Alive / Active Players">${pips}</span>
              <span title="Kills / Final Kills">${kills}K/${fKills}F</span>
              <span class="tc-upgs" title="Upgrades: Sharpness / Protection / Forge">
                <span class="${sharpCls}">⚔</span><span class="${protCls}">🛡</span><span class="${forgeCls}">⚒</span>
              </span>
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
      frame.events.find((e) => e.type === 'match_end') ??
      frame.events.find((e) => e.type === 'sudden_death') ??
      frame.events.find((e) => isBedBrokenEvent(e)) ??
      frame.events.find((e) => isFinalKillEvent(e, frame)) ??
      frame.events.find((e) => e.type === 'tnt') ??
      frame.events.find((e) => e.type === 'pearl') ??
      frame.events.find((e) => e.type === 'kill' || e.type === 'void_kill') ??
      frame.events.find((e) => e.type === 'bed_damage') ??
      frame.events.find((e) => e.type === 'upgrade') ??
      frame.events.find((e) => e.type === 'fortify') ??
      frame.events.find((e) => e.type === 'bridge') ??
      frame.events[0];

    if (!priority) {
      this.headlineTextEl.textContent = `Beat ${frame.beat}: Teams gathering resources & positioning`;
      this.headlineDotEl.style.background = '#38bdf8';
      return;
    }

    this.headlineTextEl.textContent = `B${frame.beat} · ${priority.detail}`;
    if (isBedBrokenEvent(priority) || priority.type === 'sudden_death') {
      this.headlineDotEl.style.background = '#ef4444';
    } else if (priority.type === 'tnt') {
      this.headlineDotEl.style.background = '#fb923c';
    } else if (priority.type === 'pearl') {
      this.headlineDotEl.style.background = '#c084fc';
    } else if (isFinalKillEvent(priority, frame)) {
      this.headlineDotEl.style.background = '#facc15';
    } else {
      this.headlineDotEl.style.background =
        priority.team !== undefined ? TEAM_HEX[priority.team] : '#38bdf8';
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

    // Gather recent Public Diplomacy [ALL] messages (wider window so truces/bluffs stay readable)
    const publicMsgs: ChatMessage[] = [];
    const pubStart = Math.max(0, frameIdx - 24);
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
          <span class="mono" style="opacity:0.75">VISIBLE TO EVERYONE</span>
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

    // Gather recent Private Team Comms messages (auto-hide if Right Inspector Drawer is open!)
    if (drawerOpen) {
      this.commsPrivateEl.hidden = true;
      return;
    }

    const privateMsgs: ChatMessage[] = [];
    const privStart = Math.max(0, frameIdx - 14);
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
    const start = Math.max(0, frameIdx - 8);
    for (let i = frameIdx; i >= start; i--) {
      const f = replay.record.frames[i]!;
      const interesting = f.events.filter(
        (e) => e.type !== 'move' && e.type !== 'gen_collect' && e.type !== 'action_failed',
      );
      for (let j = interesting.length - 1; j >= 0; j--) {
        const ev = interesting[j]!;
        const fk = isFinalKillEvent(ev, f);
        const evCls = fk ? 'final_kill' : ev.type;
        rows.push(`
          <div class="feed-item ev-${evCls}" data-jump="${i}" style="cursor:pointer">
            <span class="feed-beat">B${f.beat}</span>
            <span>${escapeHtml(ev.detail)}</span>
          </div>
        `);
      }
    }

    if (rows.length === 0) {
      rows.push('<div class="muted">No combat or economy events in recent beats.</div>');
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
      const upg = frame.upgrades[team];
      const members = frame.players.filter((p) => p.team === team);
      const kills = members.reduce((s, p) => s + p.stats.kills, 0);
      const fKills = members.reduce((s, p) => s + p.stats.finalKills, 0);
      const vKills = members.reduce((s, p) => s + p.stats.voidKills, 0);
      const bedsB = members.reduce((s, p) => s + p.stats.bedsBroken, 0);
      const blocks = members.reduce((s, p) => s + p.stats.blocksPlaced, 0);
      const tnt = members.reduce((s, p) => s + p.stats.tntUsed, 0);
      const pearls = members.reduce((s, p) => s + p.stats.pearlsUsed, 0);
      const upgText =
        [
          upg?.sharpness ? '⚔' : '',
          upg?.protection ? '🛡' : '',
          upg?.forge ? '⚒' : '',
        ]
          .filter(Boolean)
          .join('') || '—';

      teamRows.push(`
        <tr>
          <td>
            <strong style="color:${TEAM_HEX[team]}">${TEAM_NAMES[team]}</strong>
            <div class="muted" style="font-size:9.5px">${escapeHtml(shortModelName(replay.teamModels[team]))}</div>
          </td>
          <td class="mono">${bed?.alive ? '🛏' : '💀'}</td>
          <td class="mono">${kills}/${fKills}</td>
          <td class="mono">${vKills}</td>
          <td class="mono">${bedsB}</td>
          <td class="mono">${blocks}</td>
          <td class="mono">${tnt}/${pearls}</td>
          <td>${upgText}</td>
        </tr>
      `);
    }

    const seatRows = frame.players
      .map((p) => {
        const statusIcon =
          p.status === 'alive' ? `${p.hp}HP` : p.status === 'respawning' ? `⏱${p.respawnTimer}` : '☠';
        return `
          <tr data-seat="${p.seatId}" style="cursor:pointer">
            <td><strong style="color:${TEAM_HEX[p.team]}">${p.tag}</strong></td>
            <td class="mono">${statusIcon}</td>
            <td>${SWORD_NAMES[p.swordTier]}</td>
            <td>${ARMOR_NAMES[p.armorTier]}</td>
            <td class="mono">${p.stats.kills}/${p.stats.finalKills}</td>
            <td class="mono">${p.stats.damageDealt}</td>
          </tr>
        `;
      })
      .join('');

    this.drawerBodyEl.innerHTML = `
      <div class="sec-title">4-Team Combat &amp; Economy Standings</div>
      <table class="stats-table">
        <thead>
          <tr>
            <th>Team</th>
            <th>Bed</th>
            <th>K/FK</th>
            <th>Void</th>
            <th>Beds</th>
            <th>Wool</th>
            <th>TNT/P</th>
            <th>Upg</th>
          </tr>
        </thead>
        <tbody>${teamRows.join('')}</tbody>
      </table>

      <div class="sec-title">All 8 Seats (Click to Inspect Gear)</div>
      <table class="stats-table">
        <thead>
          <tr>
            <th>Seat</th>
            <th>HP</th>
            <th>Sword</th>
            <th>Armor</th>
            <th>K/FK</th>
            <th>Dmg</th>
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
    const chest = frame.chests[p.team];
    const bed = frame.beds[p.team];
    const upg = frame.upgrades[p.team];

    const seatButtons = frame.players
      .map(
        (pl) => `
        <button class="seat-pill ${pl.seatId === p.seatId ? 'is-selected' : ''}" data-pick-seat="${pl.seatId}" style="border-top:2px solid ${TEAM_HEX[pl.team]}">
          ${pl.tag} ${pl.status === 'eliminated' ? '☠' : pl.status === 'respawning' ? '⏱' : ''}
        </button>
      `,
      )
      .join('');

    const invChips = INVENTORY_ITEMS.map(
      (item) => `
      <div class="inv-chip mono">
        <span class="muted">${item}</span>
        <strong>${p.inv[item] ?? 0}</strong>
      </div>
    `,
    ).join('');

    const chestNonZero = chest
      ? INVENTORY_ITEMS.filter((k) => (chest.inv[k] ?? 0) > 0)
          .map((k) => `${k}:${chest.inv[k]}`)
          .join(' · ')
      : '';

    this.drawerBodyEl.innerHTML = `
      <div class="sec-title">Select Seat (Click Player on Map or Below)</div>
      <div class="seat-picker">${seatButtons}</div>

      <div class="player-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
          <div>
            <strong style="font-size:14px;color:${TEAM_HEX[p.team]}">${p.tag}</strong>
            <span class="muted" style="margin-left:6px">${TEAM_NAMES[p.team]} · ${escapeHtml(replay.teamModels[p.team])}</span>
          </div>
          <span class="mono" style="font-weight:700">${p.status.toUpperCase()}</span>
        </div>
        <div class="mono" style="display:flex;gap:10px;font-size:11px;margin-bottom:6px">
          <span>HP: <strong>${p.hp}/20</strong></span>
          <span>Pos: <strong>(${p.x},${p.z})</strong></span>
          <span>Bed: <strong>${bed?.alive ? '🛏 ALIVE' : '💀 GONE'}</strong></span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;font-size:11px">
          <span>⚔ Sword: <strong>${SWORD_NAMES[p.swordTier]}</strong></span>
          <span>🛡 Armor: <strong>${ARMOR_NAMES[p.armorTier]}</strong></span>
          <span>⛏ Pick: <strong>${p.hasPickaxe ? 'Yes' : 'No'}</strong></span>
        </div>
        <div style="margin-top:6px;font-size:10.5px" class="muted">
          Team Upgrades: ${upg?.sharpness ? '⚔ Sharpness ' : ''}${upg?.protection ? '🛡 Protection ' : ''}${upg?.forge ? '⚒ Forge' : ''}${!upg?.sharpness && !upg?.protection && !upg?.forge ? 'None' : ''}
        </div>
      </div>

      <div class="sec-title">Inventory</div>
      <div class="inv-grid">${invChips}</div>

      <div class="sec-title" style="margin-top:12px">Combat &amp; Utility Totals</div>
      <div class="inv-grid mono">
        <div class="inv-chip"><span class="muted">Kills / FK</span><strong>${p.stats.kills} / ${p.stats.finalKills}</strong></div>
        <div class="inv-chip"><span class="muted">Void / Beds</span><strong>${p.stats.voidKills} / ${p.stats.bedsBroken}</strong></div>
        <div class="inv-chip"><span class="muted">Damage</span><strong>${p.stats.damageDealt}</strong></div>
        <div class="inv-chip"><span class="muted">Wool Placed</span><strong>${p.stats.blocksPlaced}</strong></div>
        <div class="inv-chip"><span class="muted">TNT / Pearl</span><strong>${p.stats.tntUsed} / ${p.stats.pearlsUsed}</strong></div>
        <div class="inv-chip"><span class="muted">Gapples / Shared</span><strong>${p.stats.gapplesUsed} / ${p.stats.itemsShared}</strong></div>
      </div>

      <div class="sec-title" style="margin-top:12px">${TEAM_NAMES[p.team]} Team Chest</div>
      <div class="mono muted" style="font-size:10.5px">${chestNonZero || 'Empty'}</div>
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
