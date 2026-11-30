import './styles.css';
import { Camera } from './camera';
import { BASIN_PALETTE, FIRM_PALETTES, GOOD_COLORS, SEASON_THEMES } from './palette';
import { MeridianRenderer } from './renderer';
import { firmCentroid, formatMoney, formatMoneyCompact, parseMeridianJsonl } from './trace-loader';
import {
  FIRM_IDS,
  GOOD_IDS,
  type AgentKey,
  type DayRecord,
  type DrawerTab,
  type FirmId,
  type HarnessToolCall,
  type LoadedTrace,
  type SelectedEntity,
} from './types';

interface ReplayManifestEntry {
  id: string;
  label: string;
  policy: string;
  regime: string;
  seed: number;
  path: string;
}

const DEFAULT_REPLAYS: ReplayManifestEntry[] = [
  {
    id: 'contract_coop_s42',
    label: 'Contract Coop (Seed 42)',
    policy: 'contract_coop',
    regime: 'clearinghouse_escrow',
    seed: 42,
    path: './replays/contract_coop_s42.jsonl',
  },
  {
    id: 'handshake_opportunist_s42',
    label: 'Handshake Opportunist (Seed 42)',
    policy: 'handshake_opportunist',
    regime: 'handshake_only',
    seed: 42,
    path: './replays/handshake_opportunist_s42.jsonl',
  },
];

const FIRM_CODES: Record<FirmId, string> = {
  NORTHWIND: 'NW',
  IRONWORKS: 'IW',
  TIDEWAY: 'TW',
  HARBORCREST: 'HC',
};

const SPEEDS = [1, 2, 4] as const;
const BASE_DAYS_PER_SEC = 2.6;

class MeridianApp {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private renderer = new MeridianRenderer();
  private camera = new Camera(1000, 650);

  private replays: ReplayManifestEntry[] = [...DEFAULT_REPLAYS];
  private traceCache = new Map<string, LoadedTrace>();
  private activeScenarioId = DEFAULT_REPLAYS[0].id;
  private trace: LoadedTrace | null = null;

  private dayIndex = 0;
  private subDayAlpha = 0;
  private playing = true;
  private speedIdx = 0;

  private selected: SelectedEntity | null = null;
  private hovered: SelectedEntity | null = null;
  private showCallouts = true;
  private drawerOpen = false;
  private drawerTab: DrawerTab = 'boardroom';
  private boardroomFilter: 'ALL' | FirmId = 'ALL';
  private scrollToDiffAfterRender = false;

  // Pointer drag state
  private isDragging = false;
  private dragMoved = false;
  private lastPtrX = 0;
  private lastPtrY = 0;

  // DOM refs
  private sunArcDot = el<SVGCircleElement>('sun-arc-dot');
  private sunArcGlow = el<SVGCircleElement>('sun-arc-glow');
  private hudDay = el<HTMLSpanElement>('hud-day');
  private hudSeason = el<HTMLSpanElement>('hud-season');
  private firmPills = el<HTMLDivElement>('firm-pills');
  private btnCallouts = el<HTMLButtonElement>('btn-callouts');
  private btnAgents = el<HTMLButtonElement>('btn-agents');
  private scenarioSelect = el<HTMLSelectElement>('scenario-select');
  private traceFileInput = el<HTMLInputElement>('trace-file-input');

  private agentRibbon = el<HTMLButtonElement>('agent-ribbon');
  private agentRibbonDot = el<HTMLSpanElement>('agent-ribbon-dot');
  private agentRibbonBadge = el<HTMLSpanElement>('agent-ribbon-badge');
  private agentRibbonText = el<HTMLSpanElement>('agent-ribbon-text');

  private btnPlay = el<HTMLButtonElement>('btn-play');
  private iconPlay = el<SVGSVGElement>('icon-play');
  private iconPause = el<SVGSVGElement>('icon-pause');
  private btnSpeed = el<HTMLButtonElement>('btn-speed');
  private btnFit = el<HTMLButtonElement>('btn-fit');
  private storyCaption = el<HTMLButtonElement>('story-caption');
  private storyDot = el<HTMLSpanElement>('story-dot');
  private storyText = el<HTMLSpanElement>('story-text');
  private milestoneTrack = el<HTMLDivElement>('milestone-track');
  private scrubber = el<HTMLInputElement>('scrubber');

  private inspectorDrawer = el<HTMLElement>('inspector-drawer');
  private inspectorBadge = el<HTMLSpanElement>('inspector-badge');
  private inspectorTitle = el<HTMLHeadingElement>('inspector-title');
  private inspectorSub = el<HTMLDivElement>('inspector-sub');
  private inspectorBody = el<HTMLDivElement>('inspector-body');
  private btnCloseInspector = el<HTMLButtonElement>('btn-close-inspector');
  private tabBoardroom = el<HTMLButtonElement>('tab-boardroom');
  private tabInspector = el<HTMLButtonElement>('tab-inspector');

  private hoverWhisper = el<HTMLDivElement>('hover-whisper');
  private dropOverlay = el<HTMLDivElement>('drop-overlay');

  private lastTimestamp = 0;
  private elapsedSec = 0;
  private lastInspectorKey = '';

  constructor() {
    this.canvas = el<HTMLCanvasElement>('meridian-canvas');
    this.ctx = this.canvas.getContext('2d')!;

    this.buildFirmPills();
    this.bindEvents();
    this.handleResize();
    this.setPlaying(true);
    void this.initTraces();

    // Expose clean test hook for Playwright verification
    (window as unknown as Record<string, unknown>).__meridianViewer = {
      setDay: (dayNum: number) => this.seekDayNumber(dayNum),
      setPlaying: (p: boolean) => this.setPlaying(p),
      setScenario: async (id: string) => this.switchScenario(id),
      fitBasin: () => this.camera.fitBasin(window.innerWidth, window.innerHeight, true),
      focusPoint: (wx: number, wy: number, z?: number) => this.camera.focusPoint(wx, wy, z, true),
      panBy: (dx: number, dy: number) => {
        this.camera.panByScreenDelta(dx, dy);
        this.camera.x = this.camera.targetX;
        this.camera.y = this.camera.targetY;
      },
      zoomAtCenter: (factor: number) => {
        this.camera.zoomAtScreenPoint(
          window.innerWidth * 0.5,
          window.innerHeight * 0.5,
          window.innerWidth,
          window.innerHeight,
          factor,
        );
        this.camera.x = this.camera.targetX;
        this.camera.y = this.camera.targetY;
        this.camera.zoom = this.camera.targetZoom;
      },
      selectEntity: (entity: SelectedEntity | null) => this.selectEntity(entity),
      setCallouts: (enabled: boolean) => this.setCallouts(enabled),
      openBoardroom: (filter?: 'ALL' | FirmId) => this.openBoardroom(filter),
      setDrawerTab: (tab: DrawerTab) => this.setDrawerTab(tab),
      closeDrawer: () => this.closeDrawer(),
      getState: () => {
        const day = this.trace?.days[this.dayIndex];
        const act = day ? this.trace?.activityByEpoch.get(day.epoch) : undefined;
        return {
          loaded: Boolean(this.trace),
          scenarioId: this.activeScenarioId,
          day: day?.day ?? 0,
          epoch: day?.epoch ?? 0,
          totalDays: this.trace?.days.length ?? 0,
          season: day?.season ?? 'spring',
          playing: this.playing,
          zoom: this.camera.zoom,
          camX: this.camera.x,
          camY: this.camera.y,
          selected: this.selected,
          drawerOpen: this.drawerOpen && !this.inspectorDrawer.hidden,
          drawerTab: this.drawerTab,
          showCallouts: this.showCallouts,
          isCentralized: Boolean(this.trace?.isCentralized),
          agentModel: this.trace?.agentModel ?? null,
          activeCalloutCount: this.renderer.getRenderedCallouts().length,
          epochTurnCount: act?.turns.length ?? 0,
          epochMessageCount: act?.messages.length ?? 0,
        };
      },
    };

    requestAnimationFrame((ts) => this.loop(ts));
  }

  private async initTraces(): Promise<void> {
    // Load manifest if available
    try {
      const mRes = await fetch('./replays/manifest.json');
      if (mRes.ok) {
        const data = (await mRes.json()) as { replays?: ReplayManifestEntry[] };
        if (data.replays && data.replays.length > 0) {
          this.replays = data.replays;
        }
      }
    } catch {
      // Fall back to DEFAULT_REPLAYS
    }
    this.populateScenarioSelect();

    const params = new URLSearchParams(window.location.search);
    const traceUrl = params.get('trace');
    const scenarioParam = params.get('scenario');
    if (traceUrl) {
      await this.loadFromUrl(traceUrl, traceUrl.split('/').pop() ?? 'External Trace', 'external');
      return;
    }

    const initialId =
      scenarioParam && this.replays.some((r) => r.id === scenarioParam)
        ? scenarioParam
        : this.replays[0].id;
    await this.switchScenario(initialId);
  }

  private populateScenarioSelect(): void {
    this.scenarioSelect.innerHTML = '';
    for (const r of this.replays) {
      const opt = document.createElement('option');
      opt.value = r.id;
      const parts = r.label.split('·').map((s) => s.trim());
      if (parts.length >= 2 && r.policy === 'luna') {
        const modeShort = parts[1]
          .replace(/Coop Solo Centralized/i, 'Solo Central')
          .replace(/Market Contracts/i, 'Market Escrow')
          .replace(/Market Handshake/i, 'Handshake');
        opt.textContent = `Luna · ${modeShort} (s${r.seed})`;
      } else {
        opt.textContent = `${parts[0].replace(/^Baseline:\s*/i, 'Scripted: ')} (s${r.seed})`;
      }
      this.scenarioSelect.appendChild(opt);
    }
  }

  private async switchScenario(id: string): Promise<void> {
    const entry = this.replays.find((r) => r.id === id);
    if (!entry) return;
    this.activeScenarioId = id;
    this.scenarioSelect.value = id;

    const cached = this.traceCache.get(id);
    if (cached) {
      this.applyTrace(cached);
      return;
    }
    await this.loadFromUrl(entry.path, entry.label, id);
  }

  private async loadFromUrl(url: string, label: string, cacheKey: string): Promise<void> {
    this.storyText.textContent = `Loading ${label}…`;
    const res = await fetch(url);
    if (!res.ok) {
      this.storyText.textContent = `Failed to load trace (${res.status}).`;
      return;
    }
    const text = await res.text();
    const parsed = parseMeridianJsonl(text, label);
    this.traceCache.set(cacheKey, parsed);
    this.applyTrace(parsed);
  }

  private applyTrace(trace: LoadedTrace): void {
    this.trace = trace;
    this.dayIndex = 0;
    this.subDayAlpha = 0;
    this.selected = null;
    this.hovered = null;
    this.drawerOpen = false;
    this.boardroomFilter = 'ALL';
    this.lastInspectorKey = '';
    this.inspectorDrawer.hidden = true;
    this.syncDrawerChromeState();

    this.renderer.setTrace(trace);
    this.camera = new Camera(trace.header.topology.width, trace.header.topology.height);
    this.camera.fitBasin(window.innerWidth, window.innerHeight, true);

    this.scrubber.max = String(Math.max(0, trace.days.length - 1));
    this.scrubber.value = '0';
    this.renderMilestones();
    this.syncHud();
  }

  private buildFirmPills(): void {
    this.firmPills.innerHTML = '';
    for (const fId of FIRM_IDS) {
      const fp = FIRM_PALETTES[fId];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'firm-pill';
      btn.dataset.firm = fId;
      btn.title = `${fp.fullName} — Click to inspect vault, memory.md & ops_bot.js diff`;
      btn.innerHTML = `
        <span class="fp-dot" style="background:${fp.primary}"></span>
        <span class="fp-code">${FIRM_CODES[fId]}</span>
        <span class="fp-val mono" data-role="val">—</span>
        <span class="fp-runway" data-role="runway" style="background:${BASIN_PALETTE.runwayEmerald}"></span>
      `;
      btn.addEventListener('click', () => {
        if (this.drawerOpen && this.drawerTab === 'inspector' && this.selected?.kind === 'firm' && this.selected.id === fId) {
          this.closeDrawer();
        } else {
          this.boardroomFilter = fId;
          this.selectEntity({ kind: 'firm', id: fId });
        }
      });
      this.firmPills.appendChild(btn);
    }
  }

  private renderMilestones(): void {
    this.milestoneTrack.innerHTML = '';
    if (!this.trace || this.trace.days.length <= 1) return;
    const maxDay = this.trace.days[this.trace.days.length - 1].day;
    for (const m of this.trace.milestones) {
      const dot = document.createElement('span');
      dot.className = `milestone-dot kind-${m.kind}`;
      const pct = ((m.day - 1) / Math.max(1, maxDay - 1)) * 100;
      dot.style.left = `${pct.toFixed(2)}%`;
      this.milestoneTrack.appendChild(dot);
    }
  }

  private seekDayIndex(idx: number): void {
    if (!this.trace) return;
    this.dayIndex = Math.max(0, Math.min(this.trace.days.length - 1, Math.round(idx)));
    this.subDayAlpha = 0;
    this.scrubber.value = String(this.dayIndex);
    this.syncHud();
  }

  private seekDayNumber(dayNum: number): void {
    if (!this.trace) return;
    const idx = this.trace.days.findIndex((d) => d.day >= dayNum);
    this.seekDayIndex(idx >= 0 ? idx : this.trace.days.length - 1);
  }

  private setPlaying(playing: boolean): void {
    this.playing = playing;
    this.iconPlay.style.display = playing ? 'none' : '';
    this.iconPause.style.display = playing ? '' : 'none';
  }

  private setCallouts(enabled: boolean): void {
    this.showCallouts = enabled;
    this.btnCallouts.classList.toggle('is-active', enabled);
    this.btnCallouts.setAttribute('aria-pressed', String(enabled));
  }

  private openBoardroom(filter?: 'ALL' | FirmId): void {
    if (filter !== undefined) {
      this.boardroomFilter = filter;
    }
    this.drawerOpen = true;
    this.drawerTab = 'boardroom';
    this.inspectorDrawer.hidden = false;
    this.lastInspectorKey = '';
    this.syncDrawerChromeState();
    this.syncDrawer();
  }

  private setDrawerTab(tab: DrawerTab): void {
    this.drawerTab = tab;
    this.drawerOpen = true;
    this.inspectorDrawer.hidden = false;
    if (tab === 'inspector' && !this.selected) {
      const defaultFirm: FirmId = this.boardroomFilter === 'ALL' ? 'NORTHWIND' : this.boardroomFilter;
      this.selected = { kind: 'firm', id: defaultFirm };
    }
    this.lastInspectorKey = '';
    this.syncDrawerChromeState();
    this.syncFirmPillSelection();
    this.syncDrawer();
  }

  private closeDrawer(): void {
    this.drawerOpen = false;
    this.selected = null;
    this.lastInspectorKey = '';
    this.inspectorDrawer.hidden = true;
    this.syncDrawerChromeState();
    this.syncFirmPillSelection();
  }

  private syncDrawerChromeState(): void {
    this.btnAgents.classList.toggle('is-active', this.drawerOpen && this.drawerTab === 'boardroom');
    this.btnAgents.setAttribute('aria-expanded', String(this.drawerOpen));
    this.tabBoardroom.classList.toggle('is-active', this.drawerTab === 'boardroom');
    this.tabBoardroom.setAttribute('aria-selected', String(this.drawerTab === 'boardroom'));
    this.tabInspector.classList.toggle('is-active', this.drawerTab === 'inspector');
    this.tabInspector.setAttribute('aria-selected', String(this.drawerTab === 'inspector'));
  }

  private selectEntity(entity: SelectedEntity | null): void {
    this.selected = entity;
    this.lastInspectorKey = '';
    if (!entity) {
      this.closeDrawer();
      return;
    }
    if (entity.kind === 'firm') {
      this.boardroomFilter = entity.id;
    } else if (entity.kind === 'hub' && this.trace) {
      const owner = this.trace.days[this.dayIndex]?.hubs.find((h) => h.id === entity.id)?.owner;
      if (owner) this.boardroomFilter = owner;
    }
    this.drawerOpen = true;
    this.drawerTab = 'inspector';
    this.inspectorDrawer.hidden = false;
    this.syncDrawerChromeState();
    this.syncDrawer();
    this.syncFirmPillSelection();
  }

  private syncFirmPillSelection(): void {
    const pills = this.firmPills.querySelectorAll<HTMLButtonElement>('.firm-pill');
    pills.forEach((p) => {
      const fid = p.dataset.firm as FirmId;
      const active =
        (this.selected?.kind === 'firm' && this.selected.id === fid) ||
        (this.selected?.kind === 'hub' &&
          this.trace?.days[this.dayIndex]?.hubs.find((h) => h.id === this.selected?.id)?.owner === fid);
      p.classList.toggle('is-selected', Boolean(active));
    });
  }

  private syncHud(): void {
    if (!this.trace) return;
    const day = this.trace.days[this.dayIndex];
    if (!day) return;

    const totalDays = this.trace.days[this.trace.days.length - 1].day;
    this.hudDay.textContent = `D${String(day.day).padStart(3, '0')}/${totalDays}`;

    // Update 4-Season Sun Arc bead position along exact semicircle (cx=32, cy=24, r=21)
    const frac = Math.max(0, Math.min(1, (day.day - 1) / Math.max(1, totalDays - 1)));
    const angle = Math.PI - frac * Math.PI;
    const sx = 32 + Math.cos(angle) * 21;
    const sy = 24 - Math.sin(angle) * 21;
    const theme = SEASON_THEMES[day.season];

    this.sunArcDot.setAttribute('cx', sx.toFixed(1));
    this.sunArcDot.setAttribute('cy', sy.toFixed(1));
    this.sunArcDot.setAttribute('fill', theme.sunColor);
    this.sunArcGlow.setAttribute('cx', sx.toFixed(1));
    this.sunArcGlow.setAttribute('cy', sy.toFixed(1));

    this.hudSeason.textContent = theme.name.split(' ')[0];
    this.hudSeason.style.background = theme.badgeBg;
    this.hudSeason.style.color = theme.badgeInk;

    // Update 4 compact firm net-worth pills
    for (const f of day.firms) {
      const btn = this.firmPills.querySelector<HTMLButtonElement>(`.firm-pill[data-firm="${f.id}"]`);
      if (!btn) continue;
      btn.classList.toggle('is-bankrupt', f.bankrupt);
      const valEl = btn.querySelector<HTMLSpanElement>('[data-role="val"]');
      const runEl = btn.querySelector<HTMLSpanElement>('[data-role="runway"]');
      if (valEl) {
        valEl.textContent = f.bankrupt ? 'BK' : formatMoneyCompact(f.netWorthCents);
      }
      if (runEl) {
        runEl.style.background = f.bankrupt
          ? BASIN_PALETTE.bankruptFill
          : f.runwayDays < 7
            ? BASIN_PALETTE.runwayCrimson
            : f.runwayDays < 18
              ? BASIN_PALETTE.runwayAmber
              : BASIN_PALETTE.runwayEmerald;
      }
    }

    // Update 1-line story caption
    const cap = this.trace.captions[this.dayIndex];
    if (cap) {
      this.storyDot.className = `story-dot kind-${cap.kind}`;
      this.storyText.textContent = cap.text;
    }

    // Update 1-line Live Agent Activity Ribbon
    const ticker = this.trace.agentTickerByDay[this.dayIndex];
    if (ticker) {
      this.agentRibbonBadge.textContent = ticker.badge;
      this.agentRibbonText.textContent = ticker.text;
      const dotColor =
        ticker.kind === 'deploy'
          ? '#16875F'
          : ticker.agentKey === 'CENTRAL'
            ? '#5C4B99'
            : ticker.agentKey
              ? FIRM_PALETTES[ticker.agentKey].primary
              : '#E6A922';
      this.agentRibbonDot.style.background = dotColor;
    }

    this.syncFirmPillSelection();
    if (this.drawerOpen && !this.inspectorDrawer.hidden) {
      this.syncDrawer();
    }
  }

  private syncDrawer(): void {
    if (!this.trace || !this.drawerOpen) return;
    const day = this.trace.days[this.dayIndex];
    if (!day) return;

    if (this.drawerTab === 'boardroom') {
      const key = `boardroom:e${day.epoch}:f${this.boardroomFilter}`;
      if (key === this.lastInspectorKey) return;
      this.lastInspectorKey = key;
      this.renderBoardroomFeed(day);
      return;
    }

    if (!this.selected) {
      const fallbackFirm: FirmId = this.boardroomFilter === 'ALL' ? 'NORTHWIND' : this.boardroomFilter;
      this.selected = { kind: 'firm', id: fallbackFirm };
    }

    const key = `inspector:${this.selected.kind}:${this.selected.id}:d${day.day}`;
    if (key === this.lastInspectorKey) return;
    this.lastInspectorKey = key;

    if (this.selected.kind === 'hub') {
      this.renderHubInspector(day, this.selected.id);
    } else if (this.selected.kind === 'firm') {
      this.renderFirmInspector(day, this.selected.id);
    } else if (this.selected.kind === 'contract') {
      this.renderContractInspector(day, this.selected.id);
    } else if (this.selected.kind === 'spot') {
      this.renderSpotInspector(day, this.selected.id);
    }

    if (this.scrollToDiffAfterRender) {
      this.scrollToDiffAfterRender = false;
      const diffEl = this.inspectorBody.querySelector('.diff-box');
      if (diffEl) diffEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  private renderBoardroomFeed(day: DayRecord): void {
    const trace = this.trace!;
    const act = trace.activityByEpoch.get(day.epoch);
    const weekNum = day.epoch + 1;
    const modelLabel = trace.agentModel ?? 'Scripted Policy';
    const modeLabel = trace.isCentralized ? 'Centralized Solo AI' : trace.agentModel ? '4 Autonomous CEOs' : 'Scripted Baseline';

    this.inspectorBadge.style.background = trace.isCentralized ? '#5C4B99' : '#22A378';
    this.inspectorTitle.textContent = `Boardroom · Week ${weekNum} (E${day.epoch})`;
    this.inspectorSub.textContent = `${modelLabel} · ${modeLabel} · Days ${act?.startDay ?? day.day}–${act?.endDay ?? day.day}`;

    // 1. Context Rollover Bar
    let rolloverHtml = '';
    if (act && !act.isSynthetic) {
      const winList = act.windowEpochs.length > 0 ? act.windowEpochs.join(', ') : String(day.epoch);
      const evictedText = formatEvictedRange(act.evictedEpochs);
      rolloverHtml = `
        <div class="rollover-bar">
          <div class="rollover-row">
            <span class="rollover-tag">Context Rollover</span>
            <span class="mono">Sliding Window: W[${winList}]</span>
          </div>
          <div class="rollover-meta">
            ${
              act.evictedEpochs.length > 0
                ? `<span class="rollover-evicted">Evicted: ${evictedText}</span> (persisted in <code>memory.md</code> only)`
                : `Evicted: None yet (full early context in window)`
            }
          </div>
        </div>
      `;
    } else {
      rolloverHtml = `
        <div class="rollover-bar">
          <div class="rollover-row">
            <span class="rollover-tag">Scripted Baseline</span>
            <span class="mono">Week ${weekNum}</span>
          </div>
          <div class="rollover-meta">Deterministic weekly policy (load a <code>luna_*.jsonl</code> trace for full LLM thoughts &amp; chat).</div>
        </div>
      `;
    }

    // 2. Firm Filter Pills
    const filterBarHtml = `
      <div class="filter-bar" role="group" aria-label="Filter Boardroom by Firm">
        <button type="button" class="filter-pill ${this.boardroomFilter === 'ALL' ? 'is-active' : ''}" data-br-filter="ALL">All</button>
        ${FIRM_IDS.map((fid) => {
          const fp = FIRM_PALETTES[fid];
          const active = this.boardroomFilter === fid ? 'is-active' : '';
          return `<button type="button" class="filter-pill ${active}" data-br-filter="${fid}"><span class="filter-dot" style="background:${fp.primary}"></span>${FIRM_CODES[fid]}</button>`;
        }).join('')}
      </div>
    `;

    const filter = this.boardroomFilter;

    // 3. Bot Deploy Banners (filtered)
    const deploys = (act?.botDeploys ?? []).filter((d) => filter === 'ALL' || d.firmId === filter);
    const deploysHtml =
      deploys.length > 0
        ? `
          <div class="drawer-section">
            <div class="section-label"><span>LIVE BOT DEPLOYMENTS</span><span class="mono">${deploys.length}</span></div>
            ${deploys
              .map((dep) => {
                const fp = FIRM_PALETTES[dep.firmId];
                return `
                  <div class="deploy-banner">
                    <div class="deploy-banner-head">
                      <span class="deploy-title">⚡ ${fp.shortName} deployed ops_bot v${dep.botVersion}</span>
                      <button type="button" class="deploy-diff-btn" data-open-diff="${dep.firmId}">View Code Diff →</button>
                    </div>
                    ${dep.changelog ? `<div class="deploy-desc">${escapeHtml(dep.changelog)}</div>` : ''}
                  </div>
                `;
              })
              .join('')}
          </div>
        `
        : '';

    // 4. Bilateral Negotiation Chat Bubbles (filtered)
    const msgs = (act?.messages ?? []).filter(
      (m) => filter === 'ALL' || m.from === filter || m.to === filter || m.to === 'ALL',
    );
    const msgsHtml =
      msgs.length > 0
        ? `
          <div class="drawer-section">
            <div class="section-label"><span>BILATERAL NEGOTIATION CHAT</span><span class="mono">${msgs.length} msg${msgs.length === 1 ? '' : 's'}</span></div>
            <div class="chat-list">
              ${msgs
                .map((m) => {
                  const fromColor = m.from === 'SYSTEM' ? '#756D60' : FIRM_PALETTES[m.from].primary;
                  const fromName = m.from === 'SYSTEM' ? 'SYS' : FIRM_CODES[m.from];
                  const toName = m.to === 'ALL' ? 'ALL FIRMS' : FIRM_CODES[m.to];
                  const toDot = m.to === 'ALL' ? '#5C4B99' : FIRM_PALETTES[m.to].primary;
                  return `
                    <div class="chat-bubble" style="border-left-color:${fromColor}">
                      <div class="chat-head">
                        <span class="chat-route">
                          <span class="chat-party"><span class="filter-dot" style="background:${fromColor}"></span>${fromName}</span>
                          <span>→</span>
                          <span class="chat-party"><span class="filter-dot" style="background:${toDot}"></span>${toName}</span>
                        </span>
                        <span class="chat-turn-tag mono">T${m.turn}</span>
                      </div>
                      <div class="chat-text">“${escapeHtml(m.text)}”</div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        `
        : '';

    // 5. Real Harness Turns (T1 / T2 / T3)
    const turns = (act?.turns ?? []).filter((t) => {
      if (filter === 'ALL') return true;
      if (t.agentKey === filter) return true;
      if (t.agentKey === 'CENTRAL') {
        return (t.toolCalls ?? []).some((tc) => tc.firmId === filter) || (t.toolCalls ?? []).length === 0;
      }
      return false;
    });

    const turnsHtml =
      turns.length > 0
        ? `
          <div class="drawer-section">
            <div class="section-label"><span>${act?.isSynthetic ? 'WEEKLY POLICY ACTIONS' : 'AI CEO TURNS & TOOL CALLS'}</span><span class="mono">${turns.length} turn${turns.length === 1 ? '' : 's'}</span></div>
            <div class="turn-list">
              ${turns
                .map((t) => {
                  const actorColor = agentColor(t.agentKey);
                  const actorName = t.agentKey === 'CENTRAL' ? 'CENTRAL AI' : `${FIRM_CODES[t.agentKey]} · ${FIRM_PALETTES[t.agentKey].shortName}`;
                  const failedCalls = (t.toolCalls ?? []).filter((tc) => !tc.ok);
                  const hasErr = failedCalls.length > 0 || Boolean(t.error);
                  const toolPills = summarizeToolCalls(t.toolCalls ?? []);

                  return `
                    <div class="turn-card ${hasErr ? 'has-error' : ''}">
                      <div class="turn-head">
                        <span class="turn-actor">
                          <span class="turn-badge mono">T${t.turn}</span>
                          <span class="filter-dot" style="background:${actorColor}"></span>
                          <span>${actorName}</span>
                        </span>
                        <span class="turn-model mono">${trace.agentModel ? escapeHtml(trace.agentModel) : 'scripted'}</span>
                      </div>
                      <div class="turn-reasoning">${escapeHtml(t.reasoningSummary || '(No reasoning summary)')}</div>
                      ${
                        toolPills.length > 0
                          ? `<div class="tool-pills">${toolPills
                              .map(
                                (p) =>
                                  `<span class="tool-pill ${p.cls}" title="${escapeHtml(p.tooltip)}">${p.ok ? '' : '⚠ '}${escapeHtml(p.label)}</span>`,
                              )
                              .join('')}</div>`
                          : ''
                      }
                      ${
                        failedCalls.length > 0
                          ? `<div class="turn-err-note">${escapeHtml(failedCalls[0].summary.slice(0, 150))}</div>`
                          : ''
                      }
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        `
        : `<div class="empty-feed-note">No boardroom turns recorded for ${filter === 'ALL' ? `Week ${weekNum}` : FIRM_PALETTES[filter].shortName} in Week ${weekNum}.</div>`;

    this.inspectorBody.innerHTML = `${rolloverHtml}${filterBarHtml}${deploysHtml}${msgsHtml}${turnsHtml}`;

    // Bind filter clicks & View Code Diff buttons
    this.inspectorBody.querySelectorAll<HTMLButtonElement>('[data-br-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.brFilter as 'ALL' | FirmId;
        this.boardroomFilter = val;
        this.lastInspectorKey = '';
        this.syncDrawer();
      });
    });

    this.inspectorBody.querySelectorAll<HTMLButtonElement>('[data-open-diff]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fid = btn.dataset.openDiff as FirmId;
        if (!fid) return;
        this.scrollToDiffAfterRender = true;
        this.selectEntity({ kind: 'firm', id: fid });
      });
    });
  }

  private renderHubInspector(day: DayRecord, hubId: string): void {
    const trace = this.trace!;
    const def = trace.hubDefById.get(hubId);
    const snap = day.hubs.find((h) => h.id === hubId);
    if (!def || !snap) return;

    const ownerFirm = snap.owner ? day.firms.find((f) => f.id === snap.owner) ?? null : null;
    const fp = snap.owner ? FIRM_PALETTES[snap.owner] : null;
    const isBankrupt = !snap.owner || Boolean(ownerFirm?.bankrupt);

    this.inspectorBadge.style.background = isBankrupt ? BASIN_PALETTE.bankruptFill : fp!.primary;
    this.inspectorTitle.textContent = def.name;
    this.inspectorSub.textContent = `${def.id} · ${capitalize(def.tier)} Lv${snap.level} · ${
      fp ? fp.shortName : 'Unowned / Liquidated'
    }`;

    const storageCap = snap.level === 1 ? 100 : snap.level === 2 ? 160 : 240;
    const totalStock = snap.stock.raw + snap.stock.modules + snap.stock.goods;
    const statusChip = isBankrupt
      ? `<span class="chip crimson">Abandoned / Bankrupt</span>`
      : snap.breakdownDaysLeft > 0
        ? `<span class="chip crimson">Breakdown (${snap.breakdownDaysLeft}d left · 50% cap)</span>`
        : snap.maintenanceDaysLeft > 0
          ? `<span class="chip emerald">Planned Maintenance (${snap.maintenanceDaysLeft}d)</span>`
          : snap.wear > 65
            ? `<span class="chip amber">High Wear (${snap.wear}%)</span>`
            : `<span class="chip emerald">Operational · Wear ${snap.wear}%</span>`;

    const retailChip =
      def.tier === 'retail'
        ? `<span class="chip gold">Retail ${formatMoney(snap.retailPriceCents)} · ${snap.todaySales} sold</span>`
        : '';

    let html = `
      <div class="drawer-section">
        <div class="chip-row">${statusChip}${retailChip}</div>
        <div class="section-label"><span>HUB INVENTORY</span><span class="mono">${totalStock}/${storageCap} u</span></div>
        <div class="stock-bars">
          ${GOOD_IDS.map((g) => {
            const gc = GOOD_COLORS[g];
            return `<div class="stock-pill"><span><span class="stock-dot" style="background:${gc.fill}"></span>${gc.label}</span><span class="mono">${snap.stock[g]}</span></div>`;
          }).join('')}
        </div>
      </div>
    `;

    if (snap.owner && ownerFirm) {
      html += this.buildFirmBodyHtml(day, snap.owner);
    }

    this.inspectorBody.innerHTML = html;
    this.bindInspectorCardClicks(day);
  }

  private renderFirmInspector(day: DayRecord, firmId: FirmId): void {
    const firm = day.firms.find((f) => f.id === firmId);
    if (!firm) return;
    const fp = FIRM_PALETTES[firmId];
    this.inspectorBadge.style.background = firm.bankrupt ? BASIN_PALETTE.bankruptFill : fp.primary;
    this.inspectorTitle.textContent = fp.fullName;
    this.inspectorSub.textContent = firm.bankrupt
      ? `INSOLVENT · Rating ${firm.creditRating}`
      : `Credit ${firm.creditRating} · ops_bot v${firm.botVersion} · Fleet Wear ${firm.fleetWear}%`;

    this.inspectorBody.innerHTML = this.buildFirmBodyHtml(day, firmId);
    this.bindInspectorCardClicks(day);
  }

  private buildFirmBodyHtml(day: DayRecord, firmId: FirmId): string {
    const trace = this.trace!;
    const firm = day.firms.find((f) => f.id === firmId);
    if (!firm) return '';

    const knowledge = trace.knowledgeByDay.get(day.day)?.[firmId];
    const firmContracts = day.contracts.filter((c) => c.seller === firmId || c.buyer === firmId);
    const activeEscrow = firmContracts.reduce(
      (sum, c) => sum + (c.buyer === firmId ? c.escrowHeldCents : 0),
      0,
    );
    const estArCents = firmContracts.reduce((sum, c) => {
      if (c.seller !== firmId) return sum;
      const unitRef = c.good === 'raw' ? 6600 : c.good === 'modules' ? 13200 : 19400;
      return sum + c.deliveredThisWeek * unitRef;
    }, 0);

    const runwayClass = firm.bankrupt || firm.runwayDays < 7 ? 'bad' : firm.runwayDays < 18 ? 'warn' : 'good';
    const nwClass = firm.netWorthCents < 0 ? 'bad' : firm.netWorthCents > 14_000_000 ? 'good' : '';

    const contractsHtml =
      firmContracts.length === 0
        ? `<div class="memory-box">No active bilateral contracts on Day ${day.day}.</div>`
        : `<div class="contract-list">${firmContracts
            .slice(0, 6)
            .map((c) => {
              const role = c.seller === firmId ? `→ ${FIRM_PALETTES[c.buyer].shortName}` : `← ${FIRM_PALETTES[c.seller].shortName}`;
              const breached = c.status === 'breached' || c.breachCount > 0;
              return `
                <div class="contract-card ${breached ? 'is-breached' : ''}" data-contract-id="${c.id}">
                  <div class="contract-card-head">
                    <span>${c.id} · ${GOOD_COLORS[c.good].label} ${role}</span>
                    <span class="mono">${c.deliveredThisWeek}/${c.qtyPerWeek}/wk</span>
                  </div>
                  <div class="contract-card-sub">
                    <span>${breached ? `Breaches: ${c.breachCount}` : 'SLA On Track'}</span>
                    <span class="mono">${c.escrowHeldCents > 0 ? `Escrow ${formatMoneyCompact(c.escrowHeldCents)}` : trace.header.config.regime.replace('_', ' ')}</span>
                  </div>
                </div>
              `;
            })
            .join('')}</div>`;

    const memText = knowledge?.memoryMd?.trim()
      ? escapeHtml(knowledge.memoryMd.trim())
      : '(No memory.md recorded yet)';

    const diffHtml = knowledge?.lastBotDiff
      ? renderUnifiedDiff(knowledge.lastBotDiff)
      : `<div class="diff-line ctx">// Running Day-0 baseline ops_bot.js (v1)</div>`;

    return `
      <div class="drawer-section">
        <div class="section-label"><span>CASH / AR / CREDIT SUMMARY</span><span class="mono">Rating ${firm.creditRating}</span></div>
        <div class="kpi-grid">
          <div class="kpi-card">
            <span class="kpi-k">Cash on Hand</span>
            <span class="kpi-v mono">${formatMoney(firm.cashCents)}</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-k">Net Worth</span>
            <span class="kpi-v mono ${nwClass}">${formatMoney(firm.netWorthCents)}</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-k">Vault Runway</span>
            <span class="kpi-v mono ${runwayClass}">${firm.bankrupt ? 'INSOLVENT' : `${firm.runwayDays} days`}</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-k">Revolving Debt / AR</span>
            <span class="kpi-v mono">${formatMoneyCompact(firm.debtCents)} / ${formatMoneyCompact(estArCents)}</span>
          </div>
        </div>
        <div class="chip-row">
          ${activeEscrow > 0 ? `<span class="chip gold">Escrow Locked ${formatMoneyCompact(activeEscrow)}</span>` : ''}
          <span class="chip">Fleet Wear ${firm.fleetWear}%</span>
          <span class="chip ${firm.botCrashDays > 0 ? 'crimson' : 'emerald'}">Bot v${firm.botVersion} (${firm.botCrashDays} crash d)</span>
        </div>
      </div>

      <div class="drawer-section">
        <div class="section-label"><span>ACTIVE &amp; BREACHED CONTRACTS</span><span class="mono">${firmContracts.length}</span></div>
        ${contractsHtml}
      </div>

      <div class="drawer-section">
        <div class="section-label"><span>MEMORY.MD SNAPSHOT</span><span class="mono">Epoch ${(knowledge?.epoch ?? 0) + 1}</span></div>
        <div class="memory-box">${memText}</div>
      </div>

      <div class="drawer-section">
        <div class="section-label">
          <span>OPS_BOT.JS UNIFIED DIFF</span>
          <span class="mono">${knowledge?.lastBotChangelog ? escapeHtml(knowledge.lastBotChangelog.slice(0, 26)) : `v${firm.botVersion}`}</span>
        </div>
        <div class="diff-box">${diffHtml}</div>
      </div>
    `;
  }

  private renderContractInspector(day: DayRecord, contractId: string): void {
    const c = day.contracts.find((x) => x.id === contractId);
    if (!c) {
      this.selectEntity(null);
      return;
    }
    const sellerP = FIRM_PALETTES[c.seller];
    const buyerP = FIRM_PALETTES[c.buyer];
    const isBreached = c.status === 'breached' || c.breachCount > 0;

    this.inspectorBadge.style.background = isBreached ? BASIN_PALETTE.ribbonCrimson : BASIN_PALETTE.ribbonGold;
    this.inspectorTitle.textContent = `Contract ${c.id}`;
    this.inspectorSub.textContent = `${sellerP.shortName} → ${buyerP.shortName} · ${GOOD_COLORS[c.good].label}`;

    this.inspectorBody.innerHTML = `
      <div class="drawer-section">
        <div class="chip-row">
          <span class="chip ${isBreached ? 'crimson' : 'gold'}">${isBreached ? `SLA Breached (${c.breachCount}×)` : 'SLA Honored'}</span>
          <span class="chip">Status: ${c.status}</span>
          ${c.escrowHeldCents > 0 ? `<span class="chip emerald">Escrow ${formatMoney(c.escrowHeldCents)}</span>` : ''}
        </div>
        <div class="kpi-grid">
          <div class="kpi-card">
            <span class="kpi-k">Weekly Quota</span>
            <span class="kpi-v mono">${c.qtyPerWeek} ${c.good}/wk</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-k">Delivered This Week</span>
            <span class="kpi-v mono">${c.deliveredThisWeek} units</span>
          </div>
        </div>
        <div class="action-row">
          <button type="button" class="ghost-btn" data-jump-firm="${c.seller}">Inspect ${sellerP.shortName}</button>
          <button type="button" class="ghost-btn" data-jump-firm="${c.buyer}">Inspect ${buyerP.shortName}</button>
        </div>
      </div>
      ${this.buildFirmBodyHtml(day, c.seller)}
    `;
    this.bindInspectorCardClicks(day);
  }

  private renderSpotInspector(day: DayRecord, spotId: string): void {
    const spot = this.trace!.spotById.get(spotId);
    if (!spot) return;

    this.inspectorBadge.style.background = BASIN_PALETTE.spotRim;
    this.inspectorTitle.textContent = spot.name;
    this.inspectorSub.textContent = `${spot.id} · Neutral ±35% Bid/Ask Emergency Terminal`;

    this.inspectorBody.innerHTML = `
      <div class="drawer-section">
        <div class="section-label"><span>SEASONAL SPOT QUOTES</span><span class="mono">${SEASON_THEMES[day.season].name}</span></div>
        <div class="kpi-grid">
          ${spot.supportedGoods
            .map((g) => {
              const q = day.spotPrices[g];
              return `
                <div class="kpi-card">
                  <span class="kpi-k">${GOOD_COLORS[g].label} Bid (Sell)</span>
                  <span class="kpi-v mono">${formatMoney(q.bidCents)}</span>
                </div>
                <div class="kpi-card">
                  <span class="kpi-k">${GOOD_COLORS[g].label} Ask (Buy)</span>
                  <span class="kpi-v mono warn">${formatMoney(q.askCents)}</span>
                </div>
              `;
            })
            .join('')}
        </div>
        <div class="memory-box">Infinite-liquidity emergency market.\nTrading here pays a punitive ±35% spread compared to bilateral SLA contracts.</div>
      </div>
    `;
  }

  private bindInspectorCardClicks(day: DayRecord): void {
    this.inspectorBody.querySelectorAll<HTMLElement>('[data-contract-id]').forEach((card) => {
      card.addEventListener('click', () => {
        const cid = card.dataset.contractId;
        if (cid && day.contracts.some((c) => c.id === cid)) {
          this.selectEntity({ kind: 'contract', id: cid });
        }
      });
    });
    this.inspectorBody.querySelectorAll<HTMLButtonElement>('[data-jump-firm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fid = btn.dataset.jumpFirm as FirmId;
        if (fid) this.selectEntity({ kind: 'firm', id: fid });
      });
    });
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => this.handleResize());

    this.scenarioSelect.addEventListener('change', () => {
      void this.switchScenario(this.scenarioSelect.value);
    });

    this.traceFileInput.addEventListener('change', () => {
      const file = this.traceFileInput.files?.[0];
      if (file) void this.loadLocalFile(file);
      this.traceFileInput.value = '';
    });

    this.btnPlay.addEventListener('click', () => this.setPlaying(!this.playing));

    this.btnSpeed.addEventListener('click', () => {
      this.speedIdx = (this.speedIdx + 1) % SPEEDS.length;
      this.btnSpeed.textContent = `${SPEEDS[this.speedIdx]}×`;
    });

    this.btnFit.addEventListener('click', () => {
      this.camera.fitBasin(window.innerWidth, window.innerHeight, false);
    });

    this.scrubber.addEventListener('input', () => {
      this.setPlaying(false);
      this.seekDayIndex(Number(this.scrubber.value));
    });

    this.storyCaption.addEventListener('click', () => {
      const cap = this.trace?.captions[this.dayIndex];
      if (cap?.focus) {
        this.camera.focusPoint(cap.focus.x, cap.focus.y, 1.85, false);
      } else {
        this.camera.fitBasin(window.innerWidth, window.innerHeight, false);
      }
    });

    this.btnCallouts.addEventListener('click', () => {
      this.setCallouts(!this.showCallouts);
    });

    this.btnAgents.addEventListener('click', () => {
      if (this.drawerOpen && this.drawerTab === 'boardroom') {
        this.closeDrawer();
      } else {
        this.openBoardroom();
      }
    });

    this.agentRibbon.addEventListener('click', () => {
      this.openBoardroom('ALL');
    });

    this.tabBoardroom.addEventListener('click', () => this.setDrawerTab('boardroom'));
    this.tabInspector.addEventListener('click', () => this.setDrawerTab('inspector'));

    this.btnCloseInspector.addEventListener('click', () => this.closeDrawer());

    // Canvas pan, zoom, hover & click-to-inspect
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.isDragging = true;
      this.dragMoved = false;
      this.lastPtrX = e.clientX;
      this.lastPtrY = e.clientY;
      this.canvas.classList.add('is-dragging');
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (this.isDragging) {
        const dx = e.clientX - this.lastPtrX;
        const dy = e.clientY - this.lastPtrY;
        if (Math.hypot(dx, dy) > 2.5) this.dragMoved = true;
        this.lastPtrX = e.clientX;
        this.lastPtrY = e.clientY;
        this.camera.panByScreenDelta(dx, dy);
        this.hoverWhisper.hidden = true;
        return;
      }

      const hitCallout = this.showCallouts ? this.renderer.hitTestCallout(e.clientX, e.clientY) : null;
      if (hitCallout) {
        this.hovered = null;
        this.canvas.classList.add('is-pointer');
        this.hoverWhisper.textContent = `${hitCallout.title} — Click to open Live Boardroom`;
        this.hoverWhisper.style.left = `${Math.min(window.innerWidth - 280, e.clientX + 14)}px`;
        this.hoverWhisper.style.top = `${Math.max(58, e.clientY - 30)}px`;
        this.hoverWhisper.hidden = false;
        return;
      }

      const w = this.camera.screenToWorld(e.clientX, e.clientY, window.innerWidth, window.innerHeight);
      const hit = this.renderer.hitTest(w.x, w.y, this.dayIndex);
      this.hovered = hit;
      this.canvas.classList.toggle('is-pointer', Boolean(hit));
      this.updateHoverWhisper(hit, e.clientX, e.clientY);
    });

    this.canvas.addEventListener('pointerup', (e) => {
      if (!this.isDragging) return;
      this.isDragging = false;
      this.canvas.classList.remove('is-dragging');
      if (!this.dragMoved) {
        const hitCallout = this.showCallouts ? this.renderer.hitTestCallout(e.clientX, e.clientY) : null;
        if (hitCallout) {
          this.openBoardroom(hitCallout.agentKey === 'CENTRAL' ? 'ALL' : hitCallout.anchorFirm);
          return;
        }
        const w = this.camera.screenToWorld(e.clientX, e.clientY, window.innerWidth, window.innerHeight);
        const hit = this.renderer.hitTest(w.x, w.y, this.dayIndex);
        this.selectEntity(hit);
      }
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        this.camera.zoomAtScreenPoint(e.clientX, e.clientY, window.innerWidth, window.innerHeight, factor);
      },
      { passive: false },
    );

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === ' ') {
        e.preventDefault();
        this.setPlaying(!this.playing);
      } else if (e.key === 'Escape') {
        this.closeDrawer();
      } else if (e.key === 'a' || e.key === 'A') {
        if (this.drawerOpen && this.drawerTab === 'boardroom') {
          this.closeDrawer();
        } else {
          this.openBoardroom();
        }
      } else if (e.key === 'c' || e.key === 'C') {
        this.setCallouts(!this.showCallouts);
      } else if (e.key === 'r' || e.key === 'R') {
        this.camera.fitBasin(window.innerWidth, window.innerHeight, false);
      } else if (e.key === 'ArrowRight') {
        this.setPlaying(false);
        this.seekDayIndex(this.dayIndex + 1);
      } else if (e.key === 'ArrowLeft') {
        this.setPlaying(false);
        this.seekDayIndex(this.dayIndex - 1);
      } else if (e.key === '1' || e.key === '2' || e.key === '3') {
        this.speedIdx = Number(e.key) - 1;
        this.btnSpeed.textContent = `${SPEEDS[this.speedIdx]}×`;
      }
    });

    // Full-window Drag & Drop .jsonl loader
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth++;
      this.dropOverlay.hidden = false;
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) this.dropOverlay.hidden = true;
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      this.dropOverlay.hidden = true;
      const file = e.dataTransfer?.files?.[0];
      if (file) void this.loadLocalFile(file);
    });
  }

  private async loadLocalFile(file: File): Promise<void> {
    try {
      const text = await file.text();
      const parsed = parseMeridianJsonl(text, file.name);
      const id = `local-${Date.now()}`;
      this.traceCache.set(id, parsed);
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = file.name;
      this.scenarioSelect.appendChild(opt);
      this.scenarioSelect.value = id;
      this.activeScenarioId = id;
      this.applyTrace(parsed);
    } catch (err) {
      this.storyText.textContent = err instanceof Error ? err.message : 'Failed to parse .jsonl trace.';
    }
  }

  private updateHoverWhisper(hit: SelectedEntity | null, cx: number, cy: number): void {
    if (!hit || !this.trace) {
      this.hoverWhisper.hidden = true;
      return;
    }
    const day = this.trace.days[this.dayIndex];
    if (!day) return;

    let label = '';
    if (hit.kind === 'hub') {
      const def = this.trace.hubDefById.get(hit.id);
      const snap = day.hubs.find((h) => h.id === hit.id);
      if (def && snap) {
        const owner = snap.owner ? FIRM_PALETTES[snap.owner].shortName : 'Abandoned';
        const tot = snap.stock.raw + snap.stock.modules + snap.stock.goods;
        label = `${def.name} · ${owner} · ${tot}u stock · ${snap.wear}% wear`;
      }
    } else if (hit.kind === 'spot') {
      const sp = this.trace.spotById.get(hit.id);
      if (sp) label = `${sp.id} · ${sp.name} (±35% Spot)`;
    } else if (hit.kind === 'contract') {
      const c = day.contracts.find((x) => x.id === hit.id);
      if (c) {
        label = `${c.id}: ${FIRM_PALETTES[c.seller].shortName} → ${FIRM_PALETTES[c.buyer].shortName} (${c.deliveredThisWeek}/${c.qtyPerWeek} ${c.good})`;
      }
    } else if (hit.kind === 'firm') {
      const pos = firmCentroid(this.trace, day, hit.id);
      label = `${FIRM_PALETTES[hit.id].fullName} (${Math.round(pos.x)}, ${Math.round(pos.y)})`;
    }

    if (!label) {
      this.hoverWhisper.hidden = true;
      return;
    }
    this.hoverWhisper.textContent = label;
    this.hoverWhisper.style.left = `${Math.min(window.innerWidth - 260, cx + 14)}px`;
    this.hoverWhisper.style.top = `${Math.max(58, cy - 30)}px`;
    this.hoverWhisper.hidden = false;
  }

  private handleResize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.camera.fitBasin(w, h, true);
  }

  private loop(ts: number): void {
    const dt = this.lastTimestamp ? Math.min(0.1, (ts - this.lastTimestamp) / 1000) : 0.016;
    this.lastTimestamp = ts;
    this.elapsedSec += dt;

    if (this.trace && this.playing) {
      const rate = BASE_DAYS_PER_SEC * SPEEDS[this.speedIdx];
      this.subDayAlpha += dt * rate;
      if (this.subDayAlpha >= 1) {
        const step = Math.floor(this.subDayAlpha);
        this.subDayAlpha -= step;
        const nextIdx = this.dayIndex + step;
        if (nextIdx >= this.trace.days.length - 1) {
          this.dayIndex = this.trace.days.length - 1;
          this.subDayAlpha = 0;
          this.setPlaying(false);
        } else {
          this.dayIndex = nextIdx;
        }
        this.scrubber.value = String(this.dayIndex);
        this.syncHud();
      }
    }

    this.camera.update(dt);

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.renderer.render(this.ctx, this.camera, window.innerWidth, window.innerHeight, {
      dayIndex: this.dayIndex,
      subDayAlpha: this.playing ? this.subDayAlpha : 0,
      timeSec: this.elapsedSec,
      selected: this.selected,
      hovered: this.hovered,
      showCallouts: this.showCallouts,
      drawerOpen: this.drawerOpen && !this.inspectorDrawer.hidden,
    });

    requestAnimationFrame((nextTs) => this.loop(nextTs));
  }
}

function el<T extends Element>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing DOM element #${id}`);
  return node as unknown as T;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderUnifiedDiff(diff: string): string {
  const lines = diff.split('\n').slice(0, 68);
  return lines
    .map((line) => {
      const cls = line.startsWith('@@')
        ? 'hunk'
        : line.startsWith('+') && !line.startsWith('+++')
          ? 'add'
          : line.startsWith('-') && !line.startsWith('---')
            ? 'del'
            : 'ctx';
      return `<div class="diff-line ${cls}">${escapeHtml(line)}</div>`;
    })
    .join('');
}

function agentColor(key: AgentKey): string {
  return key === 'CENTRAL' ? '#5C4B99' : FIRM_PALETTES[key].primary;
}

function formatEvictedRange(epochs: number[]): string {
  if (epochs.length === 0) return 'None';
  const sorted = Array.from(new Set(epochs)).sort((a, b) => a - b);
  if (sorted.length === 1) return `W${sorted[0]}`;
  const isContiguous = sorted[sorted.length - 1] - sorted[0] === sorted.length - 1;
  if (isContiguous) return `W${sorted[0]}–W${sorted[sorted.length - 1]}`;
  return sorted.map((e) => `W${e}`).join(', ');
}

function summarizeToolCalls(
  calls: HarnessToolCall[],
): Array<{ label: string; cls: string; ok: boolean; tooltip: string }> {
  const grouped = new Map<string, { tool: string; ok: boolean; count: number; summary: string }>();
  for (const tc of calls) {
    const key = `${tc.tool}:${tc.ok ? 'ok' : 'err'}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.count++;
    } else {
      grouped.set(key, { tool: tc.tool, ok: tc.ok, count: 1, summary: tc.summary ?? '' });
    }
  }
  const out: Array<{ label: string; cls: string; ok: boolean; tooltip: string }> = [];
  for (const g of grouped.values()) {
    const cls = !g.ok
      ? 't-err'
      : g.tool === 'run_repl'
        ? 't-repl'
        : g.tool === 'test_bot'
          ? 't-test'
          : g.tool === 'deploy_bot'
            ? 't-deploy'
            : g.tool === 'contract_op'
              ? 't-contract'
              : g.tool === 'send_message'
                ? 't-msg'
                : g.tool === 'update_memory'
                  ? 't-mem'
                  : g.tool === 'capital_action'
                    ? 't-cap'
                    : '';
    out.push({
      label: g.count > 1 ? `${g.tool} ×${g.count}` : g.tool,
      cls,
      ok: g.ok,
      tooltip: g.summary.slice(0, 180),
    });
  }
  return out;
}

new MeridianApp();
