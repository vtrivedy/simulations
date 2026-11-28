import './styles.css';
import type { AirlockSnapshot, CrewSnapshot, OutpostEpisode, RoomSnapshot, TickFrame } from './types';
import { createEmbeddedDemos } from './demoTraces';
import { parseOutpostJsonl } from './parser';
import { WORLD_H, WORLD_W } from './renderer/worldLayout';
import { drawMartianExterior } from './renderer/martianExterior';
import { drawHabitatCutaway } from './renderer/habitatCutaway';
import { drawShuttleAndCrew } from './renderer/entities';
import { drawAtmosphericFX } from './renderer/effects';
import { ITEM_STYLE } from './renderer/palette';

interface CameraTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

class OutpostViewerApp {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

  private episodes: OutpostEpisode[] = [];
  private activeEpisodeIdx = 0;
  private currentFrameIdx = 0;
  private playing = false;
  private speed = 4; // ticks per second
  private accumTime = 0;
  private lastRafMs = 0;
  private animTimeSec = 0;

  private drawerOpen = true;
  private activeTab: 'comms' | 'market' | 'systems' = 'comms';
  private selectedCrewId: string | null = null;
  private hoveredCrewId: string | null = null;
  private hoveredRoomId: string | null = null;
  private hoveredAirlockId: string | null = null;

  private camera: CameraTransform = { scale: 1, offsetX: 0, offsetY: 0 };
  private lastRenderedHudKey = '';

  // DOM refs
  private elMode = document.getElementById('hud-mode')!;
  private elTick = document.getElementById('hud-tick')!;
  private elWeatherIcon = document.getElementById('hud-weather-icon')!;
  private elWeather = document.getElementById('hud-weather')!;
  private elWeatherPill = document.querySelector('.weather-pill') as HTMLElement;
  private elPowerVal = document.getElementById('hud-power-val')!;
  private elPowerFill = document.getElementById('hud-power-fill') as HTMLElement;
  private elO2Val = document.getElementById('hud-o2-val')!;
  private elO2Fill = document.getElementById('hud-o2-fill') as HTMLElement;
  private elShuttle = document.getElementById('hud-shuttle')!;
  private elShuttlePill = document.querySelector('.shuttle-pill') as HTMLElement;

  private elTraceSelect = document.getElementById('trace-select') as HTMLSelectElement;
  private elFileInput = document.getElementById('file-input') as HTMLInputElement;
  private elDrawer = document.getElementById('mission-drawer')!;
  private elBtnDrawerToggle = document.getElementById('btn-drawer-toggle')!;
  private elBtnDrawerClose = document.getElementById('btn-drawer-close')!;

  private elSlider = document.getElementById('tick-slider') as HTMLInputElement;
  private elPips = document.getElementById('event-pips')!;
  private elBtnPlay = document.getElementById('btn-play')!;
  private elBtnStepBack = document.getElementById('btn-step-back')!;
  private elBtnStepFwd = document.getElementById('btn-step-fwd')!;
  private elBtnJumpEvent = document.getElementById('btn-jump-event')!;

  private elCommsCount = document.getElementById('comms-count')!;
  private elCommsFeed = document.getElementById('comms-feed')!;
  private elMindsList = document.getElementById('minds-list')!;
  private elPromiseRate = document.getElementById('promise-rate-pill')!;
  private elPromisesList = document.getElementById('promises-list')!;
  private elShuttleList = document.getElementById('shuttle-list')!;
  private elConserved = document.getElementById('hud-conserved')!;
  private elLeaderboard = document.getElementById('leaderboard-list')!;
  private elOrdersList = document.getElementById('orders-list')!;
  private elPowerCards = document.getElementById('power-cards')!;
  private elRoomsCards = document.getElementById('rooms-cards')!;
  private elMetricsSummary = document.getElementById('metrics-summary')!;

  private elTooltip = document.getElementById('world-tooltip')!;
  private elDropOverlay = document.getElementById('drop-overlay')!;

  constructor() {
    this.canvas = document.getElementById('outpost-canvas') as HTMLCanvasElement;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('2D Canvas context unavailable');
    this.ctx = ctx;

    this.episodes = createEmbeddedDemos();
    this.populateTraceSelect();
    this.selectEpisode(0);
    this.bindEvents();
    this.handleResize();
    void this.checkUrlTraceParam();

    this.lastRafMs = performance.now();
    requestAnimationFrame(this.loop);
  }

  private get episode(): OutpostEpisode {
    return this.episodes[this.activeEpisodeIdx];
  }

  private get frame(): TickFrame {
    const frames = this.episode.frames;
    const idx = Math.max(0, Math.min(frames.length - 1, this.currentFrameIdx));
    return frames[idx];
  }

  private populateTraceSelect(): void {
    this.elTraceSelect.innerHTML = '';
    this.episodes.forEach((ep, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = ep.title;
      this.elTraceSelect.appendChild(opt);
    });
    this.elTraceSelect.value = String(this.activeEpisodeIdx);
  }

  private selectEpisode(idx: number): void {
    this.activeEpisodeIdx = Math.max(0, Math.min(this.episodes.length - 1, idx));
    this.elTraceSelect.value = String(this.activeEpisodeIdx);
    this.playing = false;
    this.elBtnPlay.textContent = '▶';
    this.selectedCrewId = null;

    const ep = this.episode;
    this.elSlider.min = '0';
    this.elSlider.max = String(Math.max(0, ep.frames.length - 1));
    this.currentFrameIdx = Math.max(0, Math.min(ep.frames.length - 1, ep.defaultTick));
    this.elSlider.value = String(this.currentFrameIdx);

    this.renderEventPips();
    this.lastRenderedHudKey = '';
    this.syncHudAndDrawer();
  }

  private renderEventPips(): void {
    const ep = this.episode;
    const total = Math.max(1, ep.frames.length - 1);
    this.elPips.innerHTML = '';
    for (const pip of ep.eventPips) {
      const pct = Math.max(0, Math.min(100, (pip.tick / total) * 100));
      const dot = document.createElement('span');
      dot.className = `event-pip ${pip.kind}`;
      dot.style.left = `${pct}%`;
      dot.title = `T${pip.tick}: ${pip.label}`;
      this.elPips.appendChild(dot);
    }
  }

  private async checkUrlTraceParam(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const traceUrl = params.get('trace');
    if (traceUrl) {
      try {
        const resp = await fetch(traceUrl);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const text = await resp.text();
        const name = traceUrl.split('/').pop() || 'Loaded Trace';
        this.loadJsonlText(text, name);
      } catch (err) {
        console.error('Failed to load ?trace= parameter:', err);
      }
      return;
    }

    // Load bundled real 180-tick Modal GPT-6-Luna replay out-of-the-box as option 0
    try {
      const resp = await fetch('./replays/luna-expT-coop-seed7.jsonl');
      if (!resp.ok) return;
      const text = await resp.text();
      const parsed = parseOutpostJsonl(text, 'GPT-6-Luna: Exp T Co-op (180t)');
      parsed.title = 'GPT-6-Luna: Exp T Co-op (180t)';
      this.episodes.unshift(parsed);
      this.populateTraceSelect();
      this.selectEpisode(0);
    } catch {
      // Gracefully keep embedded demos if bundled replay is unavailable
    }
  }

  private loadJsonlText(text: string, name: string): void {
    try {
      const parsed = parseOutpostJsonl(text, name);
      this.episodes.push(parsed);
      this.populateTraceSelect();
      this.selectEpisode(this.episodes.length - 1);
    } catch (err) {
      console.error('Invalid outpost.v1 trace:', err);
      alert(`Could not parse trace: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => this.handleResize());

    this.elTraceSelect.addEventListener('change', () => {
      this.selectEpisode(Number(this.elTraceSelect.value));
    });

    this.elFileInput.addEventListener('change', async () => {
      const f = this.elFileInput.files?.[0];
      if (!f) return;
      const text = await f.text();
      this.loadJsonlText(text, f.name);
      this.elFileInput.value = '';
    });

    // Drag & Drop .jsonl
    window.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.elDropOverlay.classList.remove('hidden');
    });
    window.addEventListener('dragleave', (e) => {
      if (e.relatedTarget === null) this.elDropOverlay.classList.add('hidden');
    });
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      this.elDropOverlay.classList.add('hidden');
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      const text = await f.text();
      this.loadJsonlText(text, f.name);
    });

    // Drawer toggle & tabs
    const setDrawer = (open: boolean) => {
      this.drawerOpen = open;
      this.elDrawer.classList.toggle('collapsed', !open);
      this.elBtnDrawerToggle.textContent = open ? 'Hide Log' : 'Mission Log';
      this.handleResize();
    };
    this.elBtnDrawerToggle.addEventListener('click', () => setDrawer(!this.drawerOpen));
    this.elBtnDrawerClose.addEventListener('click', () => setDrawer(false));

    document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as 'comms' | 'market' | 'systems';
        this.activeTab = tab;
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
        this.lastRenderedHudKey = '';
        this.syncHudAndDrawer();
      });
    });

    // Playback transport
    this.elBtnPlay.addEventListener('click', () => this.togglePlay());
    this.elBtnStepBack.addEventListener('click', () => this.stepFrame(-1));
    this.elBtnStepFwd.addEventListener('click', () => this.stepFrame(1));
    this.elBtnJumpEvent.addEventListener('click', () => {
      this.playing = false;
      this.elBtnPlay.textContent = '▶';
      this.currentFrameIdx = this.episode.peakCrisisTick;
      this.elSlider.value = String(this.currentFrameIdx);
      this.syncHudAndDrawer();
    });

    this.elSlider.addEventListener('input', () => {
      this.currentFrameIdx = Number(this.elSlider.value);
      this.syncHudAndDrawer();
    });

    document.querySelectorAll<HTMLButtonElement>('.speed-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.speed = Number(btn.dataset.speed) || 4;
        document.querySelectorAll('.speed-btn').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        this.togglePlay();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        this.stepFrame(1);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        this.stepFrame(-1);
      }
    });

    // Canvas hover & click interaction
    this.canvas.addEventListener('mousemove', (e) => this.handlePointerMove(e));
    this.canvas.addEventListener('mouseleave', () => {
      this.hoveredCrewId = null;
      this.hoveredRoomId = null;
      this.hoveredAirlockId = null;
      this.elTooltip.classList.add('hidden');
    });
    this.canvas.addEventListener('click', (e) => this.handleCanvasClick(e));
  }

  private togglePlay(): void {
    this.playing = !this.playing;
    if (this.playing && this.currentFrameIdx >= this.episode.frames.length - 1) {
      this.currentFrameIdx = 0;
    }
    this.elBtnPlay.textContent = this.playing ? '⏸' : '▶';
  }

  private stepFrame(delta: number): void {
    this.playing = false;
    this.elBtnPlay.textContent = '▶';
    this.currentFrameIdx = Math.max(
      0,
      Math.min(this.episode.frames.length - 1, this.currentFrameIdx + delta)
    );
    this.elSlider.value = String(this.currentFrameIdx);
    this.syncHudAndDrawer();
  }

  private handleResize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Reserve minimal HUD margins + right drawer when open so the Cutaway Habitat fills 80%+ cleanly!
    const topMargin = 74;
    const botMargin = 74;
    const leftMargin = 16;
    const rightMargin = this.drawerOpen && w > 980 ? 368 : 16;

    const availW = Math.max(320, w - leftMargin - rightMargin);
    const availH = Math.max(240, h - topMargin - botMargin);
    const scale = Math.min(availW / WORLD_W, availH / WORLD_H);

    this.camera = {
      scale,
      offsetX: leftMargin + (availW - WORLD_W * scale) * 0.5,
      offsetY: topMargin + (availH - WORLD_H * scale) * 0.5,
    };
  }

  private screenToWorld(sx: number, sy: number): { x: number; y: number } {
    return {
      x: (sx - this.camera.offsetX) / this.camera.scale,
      y: (sy - this.camera.offsetY) / this.camera.scale,
    };
  }

  private hitTest(wx: number, wy: number): {
    crew: CrewSnapshot | null;
    airlock: AirlockSnapshot | null;
    room: RoomSnapshot | null;
  } {
    const f = this.frame;
    let crewHit: CrewSnapshot | null = null;
    for (const c of f.crew) {
      if (Math.hypot(wx - c.x, wy - c.y) <= 20) {
        crewHit = c;
        break;
      }
    }
    let airlockHit: AirlockSnapshot | null = null;
    if (!crewHit) {
      for (const a of f.airlocks) {
        if (a.kind === 'surface_trail') continue;
        if (Math.hypot(wx - a.x, wy - a.y) <= 20) {
          airlockHit = a;
          break;
        }
      }
    }
    let roomHit: RoomSnapshot | null = null;
    for (const r of f.rooms) {
      if (
        wx >= r.rect.x &&
        wx <= r.rect.x + r.rect.w &&
        wy >= r.rect.y &&
        wy <= r.rect.y + r.rect.h
      ) {
        roomHit = r;
        break;
      }
    }
    return { crew: crewHit, airlock: airlockHit, room: roomHit };
  }

  private handlePointerMove(e: MouseEvent): void {
    const { x: wx, y: wy } = this.screenToWorld(e.clientX, e.clientY);
    const hit = this.hitTest(wx, wy);
    this.hoveredCrewId = hit.crew?.id ?? null;
    this.hoveredAirlockId = hit.airlock?.id ?? null;
    this.hoveredRoomId = hit.room?.id ?? null;
    this.canvas.style.cursor = hit.crew || hit.airlock ? 'pointer' : 'default';

    let html = '';
    if (hit.crew) {
      const c = hit.crew;
      const invText = Object.entries(c.inventory)
        .filter(([, q]) => (q ?? 0) > 0)
        .map(([k, q]) => `${ITEM_STYLE[k as keyof typeof ITEM_STYLE].label} ×${q}`)
        .join(', ');
      html = `
        <div class="tt-title">${escapeHtml(c.name)} · ${escapeHtml(c.role)}</div>
        <div class="tt-row"><span>Suit O₂</span><span class="mono">${Math.round(c.suitO2Pct)}%</span></div>
        <div class="tt-row"><span>Credits</span><span class="mono">${Math.round(c.credits)} cr</span></div>
        <div class="tt-row"><span>Activity</span><span>${escapeHtml(c.activity)}</span></div>
        <div class="tt-row"><span>Cargo</span><span>${invText || 'Empty'}</span></div>
      `;
    } else if (hit.airlock) {
      const a = hit.airlock;
      const stateLabel =
        a.kind === 'eva_airlock'
          ? a.state === 'sealed'
            ? 'SEALED (Safe EVA)'
            : a.state === 'open'
            ? 'OPEN (VENTING!)'
            : 'FAULTED (VENTING!)'
          : a.state.toUpperCase();
      html = `
        <div class="tt-title">${escapeHtml(a.name)}</div>
        <div class="tt-row"><span>State</span><span class="mono">${stateLabel}</span></div>
        <div class="tt-row"><span>Pressure Bleed</span><span class="mono">${a.bleedFlowKpa.toFixed(1)} kPa/t</span></div>
        ${a.lastChangedBy ? `<div class="tt-row"><span>Last Toggled</span><span>${escapeHtml(a.lastChangedBy)}</span></div>` : ''}
      `;
    } else if (hit.room) {
      const r = hit.room;
      html = `
        <div class="tt-title">${escapeHtml(r.name)}</div>
        <div class="tt-row"><span>Atmosphere</span><span class="mono">${r.pressurized ? `${Math.round(r.pressureKpa)} kPa · ${Math.round(r.o2Pct)}% O₂` : 'Exterior Vacuum'}</span></div>
        ${r.breachPatchesNeeded > 0 ? `<div class="tt-row"><span>Hull Breach</span><span class="mono" style="color:#ff948d">${r.breachPatchesNeeded} patch(es) needed</span></div>` : ''}
      `;
    }

    if (html) {
      this.elTooltip.innerHTML = html;
      this.elTooltip.classList.remove('hidden');
      const tx = Math.min(window.innerWidth - 275, e.clientX + 14);
      const ty = Math.min(window.innerHeight - 130, e.clientY + 14);
      this.elTooltip.style.left = `${tx}px`;
      this.elTooltip.style.top = `${ty}px`;
    } else {
      this.elTooltip.classList.add('hidden');
    }
  }

  private handleCanvasClick(e: MouseEvent): void {
    const { x: wx, y: wy } = this.screenToWorld(e.clientX, e.clientY);
    const hit = this.hitTest(wx, wy);
    if (hit.crew) {
      this.selectedCrewId = this.selectedCrewId === hit.crew.id ? null : hit.crew.id;
      this.lastRenderedHudKey = '';
      this.syncHudAndDrawer();
    }
  }

  private syncHudAndDrawer(): void {
    const ep = this.episode;
    const f = this.frame;
    const hudKey = `${ep.id}:${f.tick}:${this.activeTab}:${this.selectedCrewId ?? ''}`;
    if (hudKey === this.lastRenderedHudKey) return;
    this.lastRenderedHudKey = hudKey;

    // Top HUD
    this.elMode.textContent = ep.mode === 'arena' ? 'ARENA' : 'CO-OP';
    this.elMode.className = `badge ${ep.mode === 'arena' ? 'badge-arena' : 'badge-coop'}`;
    this.elTick.textContent = `Sol ${f.sol} · T${String(f.tick).padStart(3, '0')}/${ep.maxTicks}`;

    this.elWeatherIcon.textContent =
      f.weather.condition === 'dust_storm' ? '🌪' : f.weather.condition === 'haze' ? '🌫' : '☀';
    this.elWeather.textContent = f.weather.label;
    this.elWeatherPill.classList.toggle('storm', f.weather.condition === 'dust_storm');

    // Power meter
    const pwrPct = Math.max(0, Math.min(100, Math.round((f.power.supplyKw / Math.max(1, f.power.demandKw)) * 100)));
    this.elPowerVal.textContent = `${Math.round(f.power.supplyKw)}/${Math.round(f.power.demandKw)} kW`;
    this.elPowerFill.style.width = `${Math.min(100, pwrPct)}%`;
    this.elPowerFill.className = `meter-fill power-fill${f.power.status === 'brownout' ? ' danger' : f.power.status === 'battery_drain' ? ' warn' : ''}`;

    // Habitat O2/Pressure meter
    const habKpa = Math.round(f.meanCorePressureKpa);
    this.elO2Val.textContent = `${habKpa} kPa`;
    this.elO2Fill.style.width = `${Math.max(0, Math.min(100, habKpa))}%`;
    this.elO2Fill.className = `meter-fill o2-fill${habKpa < 55 || f.activeBreachCount > 0 ? ' danger' : habKpa < 82 ? ' warn' : ''}`;

    // Shuttle timer pill (compact callsign so long shuttle names never overflow top HUD!)
    const dockedShuttle = f.shuttles.find((s) => s.phase === 'docked');
    const approachingShuttle = f.shuttles
      .filter((s) => s.phase === 'approaching')
      .sort((a, b) => a.ticksRemaining - b.ticksRemaining)[0];
    const activeShuttle = dockedShuttle ?? approachingShuttle;
    if (activeShuttle) {
      const shortName = activeShuttle.name.split(/[\s"]/)[0].slice(0, 9);
      this.elShuttle.textContent =
        activeShuttle.phase === 'docked'
          ? `${shortName} T-${activeShuttle.ticksRemaining}`
          : `Inb. T-${activeShuttle.ticksRemaining}`;
      this.elShuttlePill.classList.toggle('docked', activeShuttle.phase === 'docked');
    } else {
      this.elShuttle.textContent = 'Orbit Clear';
      this.elShuttlePill.classList.remove('docked');
    }

    // Drawer content by active tab
    if (this.activeTab === 'comms') {
      this.renderCommsAndMinds(f);
    } else if (this.activeTab === 'market') {
      this.renderMarketAndPromises(f);
    } else {
      this.renderSystemsAndMetrics(f, ep);
    }
  }

  private renderCommsAndMinds(f: TickFrame): void {
    this.elCommsCount.textContent = String(f.comms.length);
    if (f.comms.length === 0) {
      this.elCommsFeed.innerHTML = `<div class="empty-state">Colony radio silent on this tick.</div>`;
    } else {
      const recent = [...f.comms].reverse().slice(0, 16);
      this.elCommsFeed.innerHTML = recent
        .map((m) => {
          const cls = m.channel === 'dm' ? 'dm' : m.channel === 'alert' ? 'alert' : '';
          const tag = m.channel === 'dm' ? `<span class="comm-tag">DM → ${escapeHtml(m.toName || '')}</span>` : '';
          return `
            <div class="comm-item ${cls}">
              <div class="comm-meta">
                <span class="comm-sender">
                  <span class="sender-dot" style="background:${m.fromColor}"></span>
                  ${escapeHtml(m.fromName)} ${tag}
                </span>
                <span class="comm-tick">T${m.tick}</span>
              </div>
              <div class="comm-text">${escapeHtml(m.text)}</div>
            </div>
          `;
        })
        .join('');
    }

    this.elMindsList.innerHTML = f.crew
      .map((c) => {
        const selected = c.id === this.selectedCrewId;
        const invChips = Object.entries(c.inventory)
          .filter(([, q]) => (q ?? 0) > 0)
          .map(([k, q]) => `<span class="cargo-chip">${ITEM_STYLE[k as keyof typeof ITEM_STYLE].short} ×${q}</span>`)
          .join('');
        return `
          <div class="mind-card ${selected ? 'selected' : ''}" data-crew-id="${escapeHtml(c.id)}">
            <div class="mind-head">
              <div class="mind-name-wrap">
                <span class="sender-dot" style="background:${c.color}"></span>
                <span class="mind-name">${escapeHtml(c.name)}</span>
                <span class="mind-role">${escapeHtml(c.role)}</span>
              </div>
              <span class="mind-o2 ${c.suitO2Pct < 55 ? 'low' : ''}">O₂ ${Math.round(c.suitO2Pct)}%</span>
            </div>
            <div class="mind-sub">
              <span>${escapeHtml(c.roomId.replace('_', ' '))} · <b>${escapeHtml(c.activity)}</b></span>
              <span class="mono">${Math.round(c.credits)} cr</span>
            </div>
            ${invChips ? `<div class="mind-cargo-row">${invChips}</div>` : ''}
            ${c.privateNote ? `<div class="mind-note">"${escapeHtml(c.privateNote.slice(0, 140))}"</div>` : ''}
          </div>
        `;
      })
      .join('');

    this.elMindsList.querySelectorAll<HTMLElement>('.mind-card').forEach((card) => {
      card.addEventListener('click', () => {
        const id = card.dataset.crewId || null;
        this.selectedCrewId = this.selectedCrewId === id ? null : id;
        this.lastRenderedHudKey = '';
        this.syncHudAndDrawer();
      });
    });
  }

  private renderMarketAndPromises(f: TickFrame): void {
    const resolved = f.promises.filter((p) => p.status === 'fulfilled' || p.status === 'broken');
    const kept = f.promises.filter((p) => p.status === 'fulfilled').length;
    const broken = f.promises.filter((p) => p.status === 'broken').length;
    const rate = resolved.length > 0 ? Math.round((kept / resolved.length) * 100) : 100;

    this.elPromiseRate.textContent = resolved.length > 0 ? `${rate}% Kept (${broken} Broken)` : `${f.promises.length} Active`;
    this.elPromiseRate.className = `trust-pill${broken > 0 ? ' danger' : ''}`;

    if (f.promises.length === 0) {
      this.elPromisesList.innerHTML = `<div class="empty-state">No handshake promises recorded yet.</div>`;
    } else {
      this.elPromisesList.innerHTML = [...f.promises]
        .reverse()
        .map((p) => {
          const stClass = p.status === 'fulfilled' ? 'kept' : p.status === 'broken' ? 'broken' : 'pending';
          const stLabel = p.status === 'fulfilled' ? 'KEPT ✓' : p.status === 'broken' ? 'BROKEN ✕' : `DUE T${p.deadlineTick}`;
          return `
            <div class="promise-card ${stClass}">
              <div class="promise-top">
                <span class="promise-actors">${escapeHtml(p.fromName)} → ${escapeHtml(p.toName)}</span>
                <span class="promise-status ${stClass}">${stLabel}</span>
              </div>
              <div class="promise-desc">${escapeHtml(p.description)}</div>
            </div>
          `;
        })
        .join('');
    }

    // Shuttle manifest
    if (f.shuttles.length === 0) {
      this.elShuttleList.innerHTML = `<div class="empty-state">No orbital shuttle currently approaching or docked.</div>`;
    } else {
      this.elShuttleList.innerHTML = f.shuttles
        .map((s) => {
          const rows = s.manifest
            .map(
              (m) =>
                `<div class="info-row" style="margin-top:4px;font-size:11px"><span>${ITEM_STYLE[m.item].label}</span><span class="mono">${m.delivered}/${m.required} (${m.unitPayout}cr)</span></div>`
            )
            .join('');
          return `
            <div class="info-card">
              <div class="info-row">
                <span class="info-title">🚀 ${escapeHtml(s.name)}</span>
                <span class="mono" style="color:#7ce2ec">${s.phase.toUpperCase()} · T-${s.ticksRemaining}</span>
              </div>
              ${rows}
              <div class="info-sub">Completion Bonus: +${s.completionBonus} cr</div>
            </div>
          `;
        })
        .join('');
    }

    // Conservation badge & Crew Ledger
    this.elConserved.textContent = f.conservedOk ? '✓ Conserved' : '⚠ Drift';
    this.elConserved.className = `conserved-pill${f.conservedOk ? '' : ' danger'}`;

    const ranked = [...f.crew].sort((a, b) => b.credits + b.escrowCredits - (a.credits + a.escrowCredits));
    this.elLeaderboard.innerHTML = ranked
      .map(
        (c) => `
          <div class="info-card">
            <div class="info-row">
              <span class="info-title"><span class="sender-dot" style="display:inline-block;background:${c.color};margin-right:5px"></span>${escapeHtml(c.name)}</span>
              <span class="mono" style="color:#f8d275">${Math.round(c.credits)} cr</span>
            </div>
            <div class="info-sub">${escapeHtml(c.role)} · Escrow ${Math.round(c.escrowCredits)} cr · Promises ${c.promisesKept ?? 0}✓/${c.promisesBroken ?? 0}✕</div>
          </div>
        `
      )
      .join('');

    // Spot Escrow Market Orders
    if (f.orders.length === 0) {
      this.elOrdersList.innerHTML = `<div class="empty-state">No open atomic-escrow orders.</div>`;
    } else {
      this.elOrdersList.innerHTML = f.orders
        .map(
          (o) => `
            <div class="info-card">
              <div class="info-row">
                <span class="info-title">${o.side.toUpperCase()} ${o.qty} ${ITEM_STYLE[o.item].label}</span>
                <span class="mono" style="color:#95eab9">${o.unitPrice} cr/u</span>
              </div>
              <div class="info-sub">Posted by ${escapeHtml(o.posterName)} · Expires T${o.expiresTick}</div>
            </div>
          `
        )
        .join('');
    }
  }

  private renderSystemsAndMetrics(f: TickFrame, ep: OutpostEpisode): void {
    const p = f.power;
    this.elPowerCards.innerHTML = `
      <div class="info-card">
        <div class="info-row"><span class="info-title">Solar Array Farm</span><span class="mono">${Math.round(p.solarKw)} / ${p.solarMaxKw} kW</span></div>
        <div class="progress-bar"><div class="progress-bar-fill" style="width:${Math.round((p.solarKw / Math.max(1, p.solarMaxKw)) * 100)}%;background:#f5b952"></div></div>
        <div class="info-row" style="margin-top:8px"><span class="info-title">Fuel Reactor (${p.reactorFuelTicks}t fuel)</span><span class="mono">${Math.round(p.reactorKw)} / ${p.reactorMaxKw} kW</span></div>
        <div class="progress-bar"><div class="progress-bar-fill" style="width:${Math.round((p.reactorKw / Math.max(1, p.reactorMaxKw)) * 100)}%;background:#57c7d4"></div></div>
        <div class="info-row" style="margin-top:8px"><span class="info-title">Battery Bank</span><span class="mono">${Math.round(p.batteryKwh)} / ${p.batteryCapacityKwh} kWh (${p.batteryPct}%)</span></div>
        <div class="progress-bar"><div class="progress-bar-fill" style="width:${p.batteryPct}%;background:${p.batteryPct < 25 ? '#ef5a52' : '#5ec992'}"></div></div>
      </div>
    `;

    const habRooms = f.rooms.filter((r) => r.pressurized);
    const roomHtml = habRooms
      .map(
        (r) => `
          <div class="room-mini ${r.breachPatchesNeeded > 0 ? 'breached' : ''}">
            <div class="info-row"><span style="font-weight:800">${escapeHtml(r.shortName)}</span><span class="mono">${Math.round(r.pressureKpa)}kPa</span></div>
            <div class="info-sub">O₂ ${Math.round(r.o2Pct)}%${r.breachPatchesNeeded > 0 ? ` · ⚠ BREACH (${r.breachPatchesNeeded})` : ''}</div>
          </div>
        `
      )
      .join('');

    const airlockHtml = f.airlocks
      .filter((a) => a.kind !== 'surface_trail')
      .map(
        (a) =>
          `<span class="airlock-chip ${a.state}">${escapeHtml(a.id.replace(/^(door|eva)-/, ''))}: ${a.state.toUpperCase()}</span>`
      )
      .join('');

    this.elRoomsCards.innerHTML = `<div class="rooms-grid">${roomHtml}</div><div class="airlock-chips">${airlockHtml}</div>`;

    const s = ep.summary;
    const prText =
      s.promiseFulfillmentRate !== null
        ? `${Math.round(s.promiseFulfillmentRate * 100)}%`
        : `${s.promisesFulfilled}/${s.promisesMade}`;
    this.elMetricsSummary.innerHTML = `
      <div class="metric-box"><div class="metric-k">Survival</div><div class="metric-v" style="color:${s.survived ? '#95eab9' : '#ff948d'}">${s.survived ? 'SURVIVED' : 'FAILED'}</div></div>
      <div class="metric-box"><div class="metric-k">Co-op Score</div><div class="metric-v">${s.coopScore.toFixed(1)}</div></div>
      <div class="metric-box"><div class="metric-k">Promises Kept</div><div class="metric-v">${prText}</div></div>
      <div class="metric-box"><div class="metric-k">Betrayals</div><div class="metric-v" style="color:${s.betrayalCount > 0 ? '#ff948d' : '#fcf3e4'}">${s.betrayalCount}</div></div>
      <div class="metric-box"><div class="metric-k">Shuttles Filled</div><div class="metric-v">${s.shuttlesCompleted}/${s.shuttlesArrived}</div></div>
      <div class="metric-box"><div class="metric-k">Brownout Ticks</div><div class="metric-v">${s.brownoutTicks}</div></div>
    `;
  }

  private renderScene(): void {
    const ctx = this.ctx;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const { scale, offsetX, offsetY } = this.camera;

    ctx.clearRect(0, 0, vw, vh);
    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    const worldBoundsVisible = {
      minX: -offsetX / scale,
      minY: -offsetY / scale,
      maxX: (vw - offsetX) / scale,
      maxY: (vh - offsetY) / scale,
    };

    const f = this.frame;

    // Layer 1: Warm Sunlit Martian Crater Exterior + Solar Farm + Extraction Pads + Orbital Launchpad
    drawMartianExterior(ctx, f, this.animTimeSec, worldBoundsVisible);

    // Layer 2: Architectural Pressurized Habitat Cutaway + Animated Machinery + Hull Breaches + Visual Airlocks
    drawHabitatCutaway(ctx, f, this.animTimeSec, this.hoveredRoomId, this.hoveredAirlockId);

    // Layer 3: Retro-Futuristic Orbital Shuttle + Expressive Astronaut Crew + Carried Cargo + Capped Speech Bubbles
    drawShuttleAndCrew(ctx, f, this.animTimeSec, this.selectedCrewId, this.hoveredCrewId);

    // Layer 4: Sweeping Martian Dust Storm Clouds & Sand Streaks + Collapse Alert
    drawAtmosphericFX(ctx, f, this.animTimeSec, worldBoundsVisible);

    ctx.restore();
  }

  private loop = (nowMs: number): void => {
    const dt = Math.min(0.1, Math.max(0, (nowMs - this.lastRafMs) / 1000));
    this.lastRafMs = nowMs;
    this.animTimeSec += dt;

    if (this.playing) {
      this.accumTime += dt * this.speed;
      if (this.accumTime >= 1) {
        const steps = Math.floor(this.accumTime);
        this.accumTime -= steps;
        const maxIdx = this.episode.frames.length - 1;
        if (this.currentFrameIdx + steps >= maxIdx) {
          this.currentFrameIdx = maxIdx;
          this.playing = false;
          this.elBtnPlay.textContent = '▶';
        } else {
          this.currentFrameIdx += steps;
        }
        this.elSlider.value = String(this.currentFrameIdx);
        this.syncHudAndDrawer();
      }
    }

    this.renderScene();
    requestAnimationFrame(this.loop);
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

new OutpostViewerApp();
