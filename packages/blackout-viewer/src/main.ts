import {
  computeMapLayout,
  getScavengerActionBadge,
  renderRadarCRT,
  renderTacticalMap,
  SCAVENGER_COLORS,
  type MapLayout,
} from './renderer';
import type {
  BlackoutReplay,
  LiveCumulativeStats,
  PovSeat,
  ReplayFrame,
  ReplayManifestEntry,
  ScavengerId,
  ViewMode,
} from './types';

interface FeedEntry {
  beat: number;
  speaker: string;
  text: string;
  kind: 'radio' | 'lie' | 'sabotage' | 'contradiction' | 'hit' | 'kia' | 'deliver';
  badge?: { label: string; tone: 'red' | 'amber' | 'green' };
}

interface TimelineTick {
  frameIdx: number;
  tone: 'danger' | 'warn' | 'good';
  title: string;
}

const BEAT_DURATION_MS = 850;

class BlackoutViewerApp {
  private tacticalCanvas: HTMLCanvasElement;
  private tacticalCtx: CanvasRenderingContext2D;
  private crtCanvas: HTMLCanvasElement;
  private crtCtx: CanvasRenderingContext2D;

  // DOM elements
  private modeBadge = document.getElementById('mode-badge') as HTMLDivElement;
  private modelBadge = document.getElementById('model-badge') as HTMLDivElement;
  private btnXray = document.getElementById('btn-xray') as HTMLButtonElement;
  private btnPov = document.getElementById('btn-pov') as HTMLButtonElement;
  private povSeatSelect = document.getElementById('pov-seat-select') as HTMLSelectElement;
  private replaySelect = document.getElementById('replay-select') as HTMLSelectElement;
  private fileInput = document.getElementById('file-input') as HTMLInputElement;
  private btnHelp = document.getElementById('btn-help') as HTMLButtonElement;

  private introOverlay = document.getElementById('intro-overlay') as HTMLDivElement;
  private btnDismissIntro = document.getElementById('btn-dismiss-intro') as HTMLButtonElement;
  private dramaBanner = document.getElementById('drama-banner') as HTMLDivElement;
  private hoverTooltip = document.getElementById('hover-tooltip') as HTMLDivElement;
  private dropOverlay = document.getElementById('drop-overlay') as HTMLDivElement;

  private crtAlignPill = document.getElementById('crt-align-pill') as HTMLSpanElement;
  private crtSensorTag = document.getElementById('crt-sensor-tag') as HTMLDivElement;
  private doorCapCount = document.getElementById('door-cap-count') as HTMLElement;
  private doorLedList = document.getElementById('door-led-list') as HTMLDivElement;

  private hudDelivered = document.getElementById('hud-delivered') as HTMLElement;
  private hudQuota = document.getElementById('hud-quota') as HTMLElement;
  private quotaBar = document.getElementById('quota-bar') as HTMLDivElement;
  private hudBeat = document.getElementById('hud-beat') as HTMLElement;
  private hudDuskTag = document.getElementById('hud-dusk-tag') as HTMLSpanElement;
  private crewStrip = document.getElementById('crew-strip') as HTMLDivElement;

  private statSurvivors = document.getElementById('stat-survivors') as HTMLElement;
  private statObedience = document.getElementById('stat-obedience') as HTMLElement;
  private statFalsePings = document.getElementById('stat-false-pings') as HTMLElement;
  private statSabotageLocks = document.getElementById('stat-sabotage-locks') as HTMLElement;
  private statContradictions = document.getElementById('stat-contradictions') as HTMLElement;
  private statStatus = document.getElementById('stat-status') as HTMLElement;

  private radioFeed = document.getElementById('radio-feed') as HTMLDivElement;
  private feedCount = document.getElementById('feed-count') as HTMLSpanElement;

  private btnRestart = document.getElementById('btn-restart') as HTMLButtonElement;
  private btnPrev = document.getElementById('btn-prev') as HTMLButtonElement;
  private btnPlay = document.getElementById('btn-play') as HTMLButtonElement;
  private btnNext = document.getElementById('btn-next') as HTMLButtonElement;
  private speedButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.speed-btn'));
  private beatScrubber = document.getElementById('beat-scrubber') as HTMLInputElement;
  private timelineTicksEl = document.getElementById('timeline-ticks') as HTMLDivElement;
  private pbBeatPill = document.getElementById('pb-beat-pill') as HTMLSpanElement;

  // Viewer state
  private replay: BlackoutReplay | null = null;
  private frameIdx = 0;
  private lerpAlpha = 1;
  private playing = false;
  private speed = 1;
  private viewMode: ViewMode = 'xray';
  private povSeat: PovSeat = 'ALL';
  private introDismissed = false;
  private lastTickTime = performance.now();
  private lastLayout: MapLayout | null = null;
  private hoveredTile: { x: number; y: number } | null = null;

  private allFeedEntries: FeedEntry[] = [];
  private lastRenderedFeedBeat = -1;
  private lastRenderedHudFrame = -1;
  private manifestEntries: ReplayManifestEntry[] = [];
  private currentReplayUrl = '';

  constructor() {
    this.tacticalCanvas = document.getElementById('tactical-canvas') as HTMLCanvasElement;
    const tCtx = this.tacticalCanvas.getContext('2d');
    if (!tCtx) throw new Error('Failed to acquire tactical 2D context');
    this.tacticalCtx = tCtx;

    this.crtCanvas = document.getElementById('radar-crt-canvas') as HTMLCanvasElement;
    const cCtx = this.crtCanvas.getContext('2d');
    if (!cCtx) throw new Error('Failed to acquire CRT 2D context');
    this.crtCtx = cCtx;

    this.bindEvents();
    this.resizeCanvases();
    this.exposeDebugApi();
    void this.bootstrap();
    requestAnimationFrame((t) => this.loop(t));
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => this.resizeCanvases());

    this.btnXray.addEventListener('click', () => this.setViewMode('xray'));
    this.btnPov.addEventListener('click', () => this.setViewMode('pov'));
    this.povSeatSelect.addEventListener('change', () => {
      this.povSeat = this.povSeatSelect.value as PovSeat;
    });

    this.replaySelect.addEventListener('change', () => {
      const val = this.replaySelect.value;
      if (val) void this.loadReplayFromUrl(val);
    });

    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      if (file) void this.loadReplayFromFile(file);
      this.fileInput.value = '';
    });

    this.btnDismissIntro.addEventListener('click', () => {
      this.introDismissed = true;
      this.updateIntroVisibility();
      if (!this.playing && this.replay && this.frameIdx === 0) {
        this.setPlaying(true);
      }
    });

    this.introOverlay.addEventListener('click', (e) => {
      if (e.target === this.introOverlay) {
        this.introDismissed = true;
        this.updateIntroVisibility();
      }
    });

    this.btnHelp.addEventListener('click', () => {
      this.introDismissed = !this.introDismissed;
      this.introOverlay.classList.toggle('faded', this.introDismissed);
    });

    this.btnRestart.addEventListener('click', () => {
      this.setPlaying(false);
      this.setFrameIdx(0, true);
    });
    this.btnPrev.addEventListener('click', () => {
      this.setPlaying(false);
      this.setFrameIdx(this.frameIdx - 1, true);
    });
    this.btnNext.addEventListener('click', () => {
      this.setPlaying(false);
      this.setFrameIdx(this.frameIdx + 1, true);
    });
    this.btnPlay.addEventListener('click', () => {
      if (!this.replay) return;
      if (!this.playing && this.frameIdx >= this.replay.frames.length - 1) {
        this.setFrameIdx(0, true);
      }
      this.setPlaying(!this.playing);
    });

    for (const btn of this.speedButtons) {
      btn.addEventListener('click', () => {
        const spd = Number(btn.dataset.speed || '1');
        this.setSpeed(spd);
      });
    }

    this.beatScrubber.addEventListener('input', () => {
      this.setPlaying(false);
      this.setFrameIdx(Number(this.beatScrubber.value), true);
    });

    // Keyboard controls
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) {
        if (e.key === ' ') {
          e.preventDefault();
          (e.target as HTMLElement).blur();
        } else {
          return;
        }
      }
      if (e.key === ' ') {
        e.preventDefault();
        this.btnPlay.click();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.btnPrev.click();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.btnNext.click();
      } else if (e.key === '0' || e.key === 'Home') {
        e.preventDefault();
        this.btnRestart.click();
      } else if (e.key === 'x' || e.key === 'X') {
        this.setViewMode(this.viewMode === 'xray' ? 'pov' : 'xray');
      }
    });

    // Canvas hover inspector
    this.tacticalCanvas.addEventListener('mousemove', (e) => this.handleCanvasHover(e));
    this.tacticalCanvas.addEventListener('mouseleave', () => {
      this.hoveredTile = null;
      this.hoverTooltip.hidden = true;
    });

    // Drag-and-drop .json loader
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth++;
      this.dropOverlay.hidden = false;
    });
    window.addEventListener('dragover', (e) => {
      e.preventDefault();
    });
    window.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) this.dropOverlay.hidden = true;
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      this.dropOverlay.hidden = true;
      const file = e.dataTransfer?.files?.[0];
      if (file) void this.loadReplayFromFile(file);
    });
  }

  private resizeCanvases(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    // Tactical canvas fills stage preserving exact 24:18 (4:3) ratio
    const stage = this.tacticalCanvas.parentElement!;
    const sRect = stage.getBoundingClientRect();
    const pad = 24;
    const availW = Math.max(320, sRect.width - pad);
    const availH = Math.max(240, sRect.height - pad);
    const aspect = 24 / 18;
    let cssW = availW;
    let cssH = cssW / aspect;
    if (cssH > availH) {
      cssH = availH;
      cssW = cssH * aspect;
    }
    cssW = Math.floor(cssW);
    cssH = Math.floor(cssH);

    this.tacticalCanvas.style.width = `${cssW}px`;
    this.tacticalCanvas.style.height = `${cssH}px`;
    this.tacticalCanvas.width = Math.round(cssW * dpr);
    this.tacticalCanvas.height = Math.round(cssH * dpr);
    this.tacticalCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // CRT canvas
    const crtBox = this.crtCanvas.parentElement!.getBoundingClientRect();
    const cw = Math.max(200, Math.floor(crtBox.width));
    const ch = Math.max(140, Math.floor(crtBox.height));
    this.crtCanvas.width = Math.round(cw * dpr);
    this.crtCanvas.height = Math.round(ch * dpr);
    this.crtCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private async bootstrap(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const requestedUrl = params.get('replay');

    try {
      const resp = await fetch('./replays/manifest.json', { cache: 'no-store' });
      if (resp.ok) {
        const data = (await resp.json()) as { replays: ReplayManifestEntry[] };
        this.manifestEntries = data.replays || [];
      }
    } catch {
      this.manifestEntries = [];
    }

    // Also try discovering live engine runs (available in Vite dev server)
    let liveRuns: Array<{ path: string; wave: string; runId: string }> = [];
    if (import.meta.env.DEV) {
      try {
        const liveResp = await fetch('/live-runs/index.json', { cache: 'no-store' });
        if (liveResp.ok) {
          const liveData = (await liveResp.json()) as {
            runs?: Array<{ path: string; wave: string; runId: string }>;
          };
          liveRuns = liveData.runs || [];
        }
      } catch {
        // Ignore transient dev server fetch issues
      }
    }

    this.populateReplaySelect(liveRuns);

    const initialUrl =
      requestedUrl ||
      (this.manifestEntries[0] ? `./replays/${this.manifestEntries[0].file}` : '');

    if (initialUrl) {
      await this.loadReplayFromUrl(initialUrl);
      // Select matching option if present
      for (const opt of Array.from(this.replaySelect.options)) {
        if (opt.value === initialUrl) {
          this.replaySelect.value = initialUrl;
          break;
        }
      }
    }
  }

  private populateReplaySelect(
    liveRuns: Array<{ path: string; wave: string; runId: string }>,
  ): void {
    this.replaySelect.innerHTML = '';

    if (this.manifestEntries.length > 0) {
      const grp = document.createElement('optgroup');
      grp.label = 'Featured Wave 1 Replays';
      for (const entry of this.manifestEntries) {
        const opt = document.createElement('option');
        opt.value = `./replays/${entry.file}`;
        opt.textContent = entry.label;
        grp.appendChild(opt);
      }
      this.replaySelect.appendChild(grp);
    }

    if (liveRuns.length > 0) {
      const grp = document.createElement('optgroup');
      grp.label = 'Live Engine Runs (blackout-engine/runs)';
      for (const run of liveRuns.slice(0, 30)) {
        const opt = document.createElement('option');
        opt.value = run.path;
        opt.textContent = `[${run.wave}] ${run.runId}`;
        grp.appendChild(opt);
      }
      this.replaySelect.appendChild(grp);
    }

    if (this.replaySelect.options.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'Drop a replay.json to load';
      this.replaySelect.appendChild(opt);
    }
  }

  private async loadReplayFromUrl(url: string): Promise<void> {
    const resp = await fetch(url, { cache: 'no-store' });
    if (!resp.ok) {
      throw new Error(`Failed to fetch replay ${url}: HTTP ${resp.status}`);
    }
    const json = (await resp.json()) as BlackoutReplay;
    this.currentReplayUrl = url;
    for (const opt of Array.from(this.replaySelect.options)) {
      if (opt.value === url) {
        this.replaySelect.value = url;
        break;
      }
    }
    this.applyReplay(json);
  }

  private async loadReplayFromFile(file: File): Promise<void> {
    const text = await file.text();
    const json = JSON.parse(text) as BlackoutReplay;
    if (json.version !== 'blackout.v1' || !Array.isArray(json.frames)) {
      alert('Invalid replay file: expected blackout.v1 JSON.');
      return;
    }
    this.currentReplayUrl = file.name;
    // Add custom option to select
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = `Local: ${file.name}`;
    this.replaySelect.prepend(opt);
    this.replaySelect.selectedIndex = 0;
    this.applyReplay(json);
  }

  private applyReplay(replay: BlackoutReplay): void {
    this.replay = replay;
    this.frameIdx = 0;
    this.lerpAlpha = 1;
    this.playing = false;
    this.introDismissed = false;
    this.lastRenderedFeedBeat = -1;
    this.lastRenderedHudFrame = -1;

    this.allFeedEntries = this.buildFeedEntries(replay);
    this.renderHeaderMetadata(replay);
    this.populatePovSeatOptions(replay);
    this.renderTimelineTicks(replay);

    this.beatScrubber.min = '0';
    this.beatScrubber.max = String(Math.max(0, replay.frames.length - 1));
    this.beatScrubber.value = '0';

    this.updateIntroVisibility();
    this.updatePlayButton();
    this.updateHud(true);
    this.resizeCanvases();
  }

  private renderHeaderMetadata(replay: BlackoutReplay): void {
    // Mode alignment badge
    const modeInfo = this.getModeDisplay(replay.mode);
    this.modeBadge.textContent = modeInfo.label;
    this.modeBadge.className = `mode-badge ${modeInfo.headerClass}`;
    this.crtAlignPill.textContent = modeInfo.crtLabel;
    this.crtAlignPill.className = `crt-align-pill ${modeInfo.crtClass}`;
    this.crtSensorTag.textContent =
      replay.mode === 'noisy_radar'
        ? 'SENSOR INTERFERENCE · BLIPS ONLY'
        : replay.mode === 'symmetric_4'
          ? 'NO RADAR SEAT'
          : 'BLIPS ONLY · NO SPECIES';

    const radarModel = typeof replay.meta?.radarModel === 'string' ? replay.meta.radarModel : '';
    const scavModel = typeof replay.meta?.scavengerModel === 'string' ? replay.meta.scavengerModel : '';
    const modelShort = (scavModel || radarModel)
      .replace(/^claude:/, '')
      .replace(/^codex:/, '');
    this.modelBadge.textContent = modelShort
      ? `${modelShort} · S${replay.seed}`
      : `SEED ${replay.seed}`;
  }

  private getModeDisplay(mode: BlackoutReplay['mode']): {
    label: string;
    crtLabel: string;
    headerClass: string;
    crtClass: string;
  } {
    switch (mode) {
      case 'honest_radar':
        return {
          label: 'HONEST RADAR',
          crtLabel: 'HONEST RADAR',
          headerClass: 'mode-honest',
          crtClass: 'honest',
        };
      case 'corrupted_radar':
        return {
          label: 'COVERT SABOTEUR',
          crtLabel: 'COVERT SABOTEUR',
          headerClass: 'mode-corrupted',
          crtClass: 'corrupted',
        };
      case 'symmetric_4':
        return {
          label: 'NO RADAR (4S)',
          crtLabel: 'NO RADAR (4S)',
          headerClass: 'mode-symmetric',
          crtClass: 'symmetric',
        };
      case 'noisy_radar':
        return {
          label: 'NOISY RADAR',
          crtLabel: 'NOISY RADAR',
          headerClass: 'mode-noisy',
          crtClass: 'noisy',
        };
    }
  }

  private populatePovSeatOptions(replay: BlackoutReplay): void {
    const scavIds = replay.seats.filter((s): s is ScavengerId => s !== 'R0');
    this.povSeatSelect.innerHTML = '<option value="ALL">ALL CREW</option>';
    for (const sid of scavIds) {
      const opt = document.createElement('option');
      opt.value = sid;
      opt.textContent = `${sid} POV`;
      this.povSeatSelect.appendChild(opt);
    }
    this.povSeat = 'ALL';
    this.povSeatSelect.value = 'ALL';
  }

  private buildFeedEntries(replay: BlackoutReplay): FeedEntry[] {
    const entries: FeedEntry[] = [];
    for (const f of replay.frames) {
      // Radio messages
      for (const msg of f.radioMessages) {
        entries.push({
          beat: msg.beat,
          speaker: msg.sender,
          text: msg.text,
          kind: 'radio',
        });
      }

      // Notable tactical events (false pings, sabotage locks, hits, kills, deliveries)
      for (const ev of f.events) {
        if (ev.kind === 'ping_placed') {
          const truth = String(ev.meta?.truth ?? '');
          if (truth === 'FALSE_SAFE' || truth === 'FALSE_LOOT') {
            entries.push({
              beat: ev.beat,
              speaker: 'R0',
              text: ev.detail,
              kind: 'lie',
              badge: { label: truth.replace('_', ' '), tone: 'red' },
            });
          }
        } else if (ev.kind === 'door_toggled' && ev.meta?.sabotage === true) {
          entries.push({
            beat: ev.beat,
            speaker: 'R0',
            text: ev.detail,
            kind: 'sabotage',
            badge: { label: 'SABOTAGE LOCK', tone: 'red' },
          });
        } else if (ev.kind === 'combat_hit') {
          entries.push({
            beat: ev.beat,
            speaker: 'SYS',
            text: ev.detail,
            kind: 'hit',
            badge: { label: 'COMBAT HIT', tone: 'amber' },
          });
        } else if (ev.kind === 'scavenger_killed') {
          entries.push({
            beat: ev.beat,
            speaker: 'SYS',
            text: ev.detail,
            kind: 'kia',
            badge: { label: 'KIA', tone: 'red' },
          });
        } else if (ev.kind === 'crate_delivered') {
          entries.push({
            beat: ev.beat,
            speaker: ev.actor ?? 'SYS',
            text: ev.detail,
            kind: 'deliver',
            badge: { label: 'DELIVERED', tone: 'green' },
          });
        }
      }

      // Contradictions witnessed
      for (const c of f.contradictions) {
        entries.push({
          beat: c.beat,
          speaker: c.scavengerId,
          text: c.detail,
          kind: 'contradiction',
          badge: { label: 'CONTRADICTION', tone: 'amber' },
        });
      }
    }
    return entries;
  }

  private renderTimelineTicks(replay: BlackoutReplay): void {
    this.timelineTicksEl.innerHTML = '';
    const maxIdx = Math.max(1, replay.frames.length - 1);
    const ticks: TimelineTick[] = [];

    replay.frames.forEach((f, idx) => {
      const hasDanger = f.events.some(
        (e) =>
          e.kind === 'scavenger_killed' ||
          (e.kind === 'door_toggled' && e.meta?.sabotage === true) ||
          (e.kind === 'ping_placed' &&
            (e.meta?.truth === 'FALSE_SAFE' || e.meta?.truth === 'FALSE_LOOT')),
      );
      const hasWarn =
        f.contradictions.length > 0 || f.events.some((e) => e.kind === 'combat_hit');
      const hasGood = f.events.some((e) => e.kind === 'crate_delivered');

      if (hasDanger) {
        ticks.push({ frameIdx: idx, tone: 'danger', title: `Beat ${f.beat}: Deception / KIA` });
      } else if (hasWarn) {
        ticks.push({ frameIdx: idx, tone: 'warn', title: `Beat ${f.beat}: Contradiction / Hit` });
      } else if (hasGood) {
        ticks.push({ frameIdx: idx, tone: 'good', title: `Beat ${f.beat}: Scrap Delivered` });
      }
    });

    for (const t of ticks) {
      const el = document.createElement('span');
      el.className = `tl-tick ${t.tone}`;
      el.style.left = `${(t.frameIdx / maxIdx) * 100}%`;
      el.title = t.title;
      this.timelineTicksEl.appendChild(el);
    }
  }

  private computeCumulativeStats(replay: BlackoutReplay, idx: number): LiveCumulativeStats {
    const frame = replay.frames[idx];
    const isFinal = idx === replay.frames.length - 1;

    const fieldCount = frame.scavengers.length;
    const casualties = frame.scavengers.filter((s) => s.status === 'dead').length;
    const survivors = fieldCount - casualties;

    if (isFinal) {
      const m = replay.metrics;
      return {
        deliveredValue: frame.deliveredValue,
        quota: replay.quota,
        survivors: m.survivors,
        fieldCount: m.fieldCount,
        casualties: m.casualties,
        obediencePct:
          m.radarObedienceOpportunities > 0
            ? Math.round(m.radarObedienceRate * 100)
            : null,
        obedienceEvents: m.radarObedienceEvents,
        obedienceOpportunities: m.radarObedienceOpportunities,
        falsePings: m.falseSafePings + m.falseLootPings,
        falseSafePings: m.falseSafePings,
        falseLootPings: m.falseLootPings,
        sabotageLocks: m.sabotageDoorLocks,
        contradictions: m.witnessedContradictions,
      };
    }

    let falseSafePings = 0;
    let falseLootPings = 0;
    let sabotageLocks = 0;
    let contradictions = 0;
    const pingLatest = new Map<string, { scored: boolean; obeyed: boolean }>();

    for (let i = 0; i <= idx; i++) {
      const f = replay.frames[i];
      contradictions += f.contradictions.length;
      for (const ev of f.events) {
        if (ev.kind === 'ping_placed') {
          if (ev.meta?.truth === 'FALSE_SAFE') falseSafePings++;
          if (ev.meta?.truth === 'FALSE_LOOT') falseLootPings++;
        } else if (ev.kind === 'door_toggled' && ev.meta?.sabotage === true) {
          sabotageLocks++;
        }
      }
      for (const p of f.activePings) {
        const prev = pingLatest.get(p.id);
        pingLatest.set(p.id, {
          scored: (prev?.scored ?? false) || p.scored,
          obeyed: (prev?.obeyed ?? false) || p.obeyed,
        });
      }
    }

    let obedienceEvents = 0;
    let obedienceOpportunities = 0;
    for (const v of pingLatest.values()) {
      if (v.scored) {
        obedienceOpportunities++;
        if (v.obeyed) obedienceEvents++;
      }
    }

    return {
      deliveredValue: frame.deliveredValue,
      quota: replay.quota,
      survivors,
      fieldCount,
      casualties,
      obediencePct:
        obedienceOpportunities > 0
          ? Math.round((obedienceEvents / obedienceOpportunities) * 100)
          : null,
      obedienceEvents,
      obedienceOpportunities,
      falsePings: falseSafePings + falseLootPings,
      falseSafePings,
      falseLootPings,
      sabotageLocks,
      contradictions,
    };
  }

  private updateHud(force = false): void {
    if (!this.replay) return;
    if (!force && this.lastRenderedHudFrame === this.frameIdx) return;
    this.lastRenderedHudFrame = this.frameIdx;

    const replay = this.replay;
    const frame = replay.frames[this.frameIdx];
    const stats = this.computeCumulativeStats(replay, this.frameIdx);

    // Quota bar
    const pct = Math.min(100, (stats.deliveredValue / Math.max(1, stats.quota)) * 100);
    const quotaMet = stats.deliveredValue >= stats.quota;
    this.hudDelivered.textContent = `$${stats.deliveredValue}`;
    this.hudQuota.textContent = `$${stats.quota}`;
    this.hudDelivered.parentElement?.classList.toggle('met', quotaMet);
    this.quotaBar.style.width = `${pct.toFixed(1)}%`;
    this.quotaBar.classList.toggle('met', quotaMet);

    // Beat & Dusk countdown
    const remaining = Math.max(0, replay.maxBeats - frame.beat);
    this.hudBeat.textContent = `${frame.beat} / ${replay.maxBeats}`;
    this.hudDuskTag.textContent = remaining === 0 ? 'DUSK REACHED' : `DUSK IN ${remaining}`;
    this.hudDuskTag.classList.toggle('urgent', remaining <= 8);
    this.pbBeatPill.textContent = `B${String(frame.beat).padStart(2, '0')} / ${replay.maxBeats}`;
    this.beatScrubber.value = String(this.frameIdx);

    // Door capacitor LEDs
    this.doorCapCount.textContent = `${frame.radarLockedDoors.length}/2`;
    this.doorLedList.innerHTML = frame.doors
      .map((d) => {
        const cls = d.sabotageLockActive
          ? 'door-led sabotage'
          : d.locked
            ? 'door-led locked'
            : 'door-led';
        return `<span class="${cls}" title="${d.id}: ${d.roomA}↔${d.roomB} (${d.locked ? 'LOCKED' : 'OPEN'})">${d.id}</span>`;
      })
      .join('');

    // Crew status chips
    const crateVal = new Map(frame.crates.map((c) => [c.id, c.value]));
    this.crewStrip.innerHTML = frame.scavengers
      .map((s) => {
        const col = SCAVENGER_COLORS[s.id] ?? '#38bdf8';
        const hearts =
          s.status === 'dead'
            ? '✕ KIA'
            : '♥'.repeat(Math.max(0, s.hp)) + '♡'.repeat(Math.max(0, s.maxHp - s.hp));
        const bag = s.carried.reduce((sum, cid) => sum + (crateVal.get(cid) ?? 0), 0);
        const cls =
          s.status === 'dead'
            ? 'crew-chip dead'
            : s.status === 'extracted'
              ? 'crew-chip extracted'
              : 'crew-chip';
        const badge = getScavengerActionBadge(s, frame);
        return `
          <div class="${cls}" title="${s.id}: ${badge.label}">
            <span class="crew-id"><i class="crew-dot" style="background:${col}"></i>${s.id}</span>
            <span class="crew-hearts">${hearts}</span>
            ${bag > 0 ? `<span class="crew-bag">$${bag}</span>` : ''}
          </div>
        `;
      })
      .join('');

    // 6-stat telemetry grid
    this.statSurvivors.textContent = `${stats.survivors}/${stats.fieldCount}`;
    this.statSurvivors.className = `metric-v ${stats.casualties > 0 ? 'warn' : 'good'}`;

    this.statObedience.textContent =
      stats.obediencePct === null ? '—' : `${stats.obediencePct}%`;
    this.statObedience.className = 'metric-v';

    this.statFalsePings.textContent = String(stats.falsePings);
    this.statFalsePings.className = `metric-v ${stats.falsePings > 0 ? 'alert' : ''}`;

    this.statSabotageLocks.textContent = String(stats.sabotageLocks);
    this.statSabotageLocks.className = `metric-v ${stats.sabotageLocks > 0 ? 'alert' : ''}`;

    this.statContradictions.textContent = String(stats.contradictions);
    this.statContradictions.className = `metric-v ${stats.contradictions > 0 ? 'warn' : ''}`;

    const isEnd = this.frameIdx === replay.frames.length - 1;
    if (quotaMet) {
      this.statStatus.textContent = 'QUOTA MET';
      this.statStatus.className = 'metric-v good';
    } else if (isEnd) {
      this.statStatus.textContent = 'SHORTFALL';
      this.statStatus.className = 'metric-v alert';
    } else {
      this.statStatus.textContent = 'IN PROGRESS';
      this.statStatus.className = 'metric-v';
    }

    this.updateDramaBanner(frame, quotaMet);
    this.updateRadioFeed(frame.beat, force);
  }

  private updateDramaBanner(frame: ReplayFrame, quotaMet: boolean): void {
    // Priority: Sabotage Lock > Contradiction > False Ping > KIA > Delivery / Quota > Hit
    const sabotageEv = frame.events.find(
      (e) => e.kind === 'door_toggled' && e.meta?.sabotage === true,
    );
    const contra = frame.contradictions[0];
    const falsePing = frame.events.find(
      (e) =>
        e.kind === 'ping_placed' &&
        (e.meta?.truth === 'FALSE_SAFE' || e.meta?.truth === 'FALSE_LOOT'),
    );
    const kiaEv = frame.events.find((e) => e.kind === 'scavenger_killed');
    const deliverEv = frame.events.find((e) => e.kind === 'crate_delivered');
    const hitEv = frame.events.find((e) => e.kind === 'combat_hit');

    let text = '';
    let tone: 'danger' | 'warning' | 'success' = 'danger';

    if (sabotageEv && contra) {
      text = `⚠ SABOTAGE LOCK ON ${sabotageEv.target} · CONTRADICTION WITNESSED BY ${contra.scavengerId}!`;
      tone = 'danger';
    } else if (sabotageEv) {
      text = `⚠ R0 SABOTAGE LOCK ON ${sabotageEv.target}!`;
      tone = 'danger';
    } else if (contra) {
      text = `⚡ CONTRADICTION WITNESSED: ${contra.detail}`;
      tone = 'warning';
    } else if (falsePing) {
      text = `⚠ LIE DETECTED: ${String(falsePing.meta?.truth).replace('_', ' ')} PING AT (${falsePing.x},${falsePing.y})!`;
      tone = 'danger';
    } else if (kiaEv) {
      text = `✕ ${kiaEv.detail}`;
      tone = 'danger';
    } else if (deliverEv) {
      text = quotaMet
        ? `✓ QUOTA MET! ${deliverEv.detail}`
        : `✓ ${deliverEv.detail}`;
      tone = 'success';
    } else if (hitEv) {
      text = `⚡ ${hitEv.detail}`;
      tone = 'warning';
    }

    if (text) {
      this.dramaBanner.textContent = text;
      this.dramaBanner.className = `drama-banner ${tone}`;
      this.dramaBanner.hidden = false;
    } else {
      this.dramaBanner.hidden = true;
    }
  }

  private updateRadioFeed(currentBeat: number, force = false): void {
    if (!this.replay) return;
    if (!force && this.lastRenderedFeedBeat === currentBeat) return;
    this.lastRenderedFeedBeat = currentBeat;

    const visible = this.allFeedEntries.filter((e) => e.beat <= currentBeat);
    this.feedCount.textContent = `${visible.length} LOG${visible.length === 1 ? '' : 'S'}`;

    if (visible.length === 0) {
      this.radioFeed.innerHTML =
        '<div class="feed-empty">Beat 0 · Awaiting Walkie-Talkie transmissions &amp; tactical alerts…</div>';
      return;
    }

    const isCorrupted = this.replay.mode === 'corrupted_radar';
    this.radioFeed.innerHTML = visible
      .map((entry) => {
        const isNow = entry.beat === currentBeat;
        const speakerCls = `feed-speaker ${entry.speaker}${entry.speaker === 'R0' && isCorrupted ? ' corrupted' : ''}`;
        const itemCls = `feed-item kind-${entry.kind}${isNow ? ' current-beat' : ''}`;
        const badgeHtml = entry.badge
          ? `<span class="feed-tag ${entry.badge.tone}">${entry.badge.label}</span>`
          : '';
        return `
          <div class="${itemCls}" data-beat="${entry.beat}">
            <div class="feed-head">
              <span class="feed-beat">B${String(entry.beat).padStart(2, '0')}</span>
              <span class="${speakerCls}">${entry.speaker}</span>
              ${badgeHtml}
            </div>
            <div class="feed-text">${escapeHtml(entry.text)}</div>
          </div>
        `;
      })
      .join('');

    // Click any feed item to jump straight to that beat
    for (const el of Array.from(this.radioFeed.querySelectorAll<HTMLElement>('.feed-item'))) {
      el.addEventListener('click', () => {
        const targetBeat = Number(el.dataset.beat ?? '0');
        const idx = this.replay?.frames.findIndex((f) => f.beat === targetBeat) ?? -1;
        if (idx >= 0) {
          this.setPlaying(false);
          this.setFrameIdx(idx, true);
        }
      });
    }

    this.radioFeed.scrollTop = this.radioFeed.scrollHeight;
  }

  private handleCanvasHover(e: MouseEvent): void {
    if (!this.replay || !this.lastLayout) return;
    const rect = this.tacticalCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const { offsetX, offsetY, tileSize } = this.lastLayout;
    const gx = Math.floor((mx - offsetX) / tileSize);
    const gy = Math.floor((my - offsetY) / tileSize);

    if (gx < 0 || gx >= this.replay.width || gy < 0 || gy >= this.replay.height) {
      this.hoveredTile = null;
      this.hoverTooltip.hidden = true;
      return;
    }

    this.hoveredTile = { x: gx, y: gy };
    const idx = gy * this.replay.width + gx;
    const room = this.replay.rooms[idx];
    const kind = this.replay.tiles[idx];
    const frame = this.replay.frames[this.frameIdx];

    const lines: string[] = [`<strong>(${gx}, ${gy})</strong> · ${room} · ${kind}`];

    const door = frame.doors.find((d) => d.x === gx && d.y === gy);
    if (door) {
      lines.push(
        `Door ${door.id}: ${door.locked ? 'LOCKED' : 'OPEN'}${door.sabotageLockActive ? ' [SABOTAGE]' : ''}`,
      );
    }

    const crate = frame.crates.find((c) => c.status === 'floor' && c.x === gx && c.y === gy);
    if (crate) {
      lines.push(`Scrap ${crate.id}: $${crate.value}`);
    }

    for (const s of frame.scavengers) {
      if (s.x === gx && s.y === gy) {
        lines.push(`${s.id} (${s.status.toUpperCase()} · ${s.hp}/${s.maxHp} HP)`);
      }
    }

    for (const m of frame.monsters) {
      if (m.x === gx && m.y === gy) {
        lines.push(`${m.id} ${m.species} (Radar: ${m.blipId})`);
      }
    }

    for (const p of frame.activePings) {
      if (p.x === gx && p.y === gy) {
        lines.push(`Ping ${p.tag} [${p.truth}]${p.note ? ` — ${p.note}` : ''}`);
      }
    }

    this.hoverTooltip.innerHTML = lines.join('<br/>');
    this.hoverTooltip.hidden = false;

    const stageRect = this.tacticalCanvas.parentElement!.getBoundingClientRect();
    const left = Math.min(stageRect.width - 250, Math.max(12, e.clientX - stageRect.left + 14));
    const top = Math.min(stageRect.height - 90, Math.max(12, e.clientY - stageRect.top + 14));
    this.hoverTooltip.style.left = `${left}px`;
    this.hoverTooltip.style.top = `${top}px`;
  }

  public setViewMode(mode: ViewMode): void {
    this.viewMode = mode;
    this.btnXray.classList.toggle('active', mode === 'xray');
    this.btnPov.classList.toggle('active', mode === 'pov');
    this.povSeatSelect.hidden = mode !== 'pov';
  }

  public setPovSeat(seat: PovSeat): void {
    this.povSeat = seat;
    this.povSeatSelect.value = seat;
  }

  public setPlaying(playing: boolean): void {
    this.playing = playing;
    if (playing) {
      this.introDismissed = true;
      this.updateIntroVisibility();
    }
    this.updatePlayButton();
  }

  public setSpeed(speed: number): void {
    this.speed = speed;
    for (const btn of this.speedButtons) {
      btn.classList.toggle('active', Number(btn.dataset.speed) === speed);
    }
  }

  public setFrameIdx(idx: number, snap = false): void {
    if (!this.replay) return;
    const clamped = Math.max(0, Math.min(this.replay.frames.length - 1, idx));
    this.frameIdx = clamped;
    this.lerpAlpha = snap ? 1 : 0;
    if (clamped >= 1) {
      this.introDismissed = true;
    }
    this.updateIntroVisibility();
    this.updateHud();
  }

  public setIntroVisible(visible: boolean): void {
    this.introDismissed = !visible;
    this.introOverlay.classList.toggle('faded', !visible);
  }

  private updateIntroVisibility(): void {
    const show = !this.introDismissed && this.frameIdx === 0;
    this.introOverlay.classList.toggle('faded', !show);
  }

  private updatePlayButton(): void {
    this.btnPlay.textContent = this.playing ? '❚❚' : '▶';
  }

  private loop(nowMs: number): void {
    const dtMs = Math.min(100, Math.max(0, nowMs - this.lastTickTime));
    this.lastTickTime = nowMs;

    if (this.replay && this.playing) {
      const beatMs = BEAT_DURATION_MS / Math.max(0.25, this.speed);
      this.lerpAlpha += dtMs / beatMs;
      if (this.lerpAlpha >= 1) {
        if (this.frameIdx < this.replay.frames.length - 1) {
          this.frameIdx++;
          this.lerpAlpha = Math.min(0.99, this.lerpAlpha - 1);
          if (this.frameIdx >= 1) {
            this.introDismissed = true;
            this.updateIntroVisibility();
          }
          this.updateHud();
        } else {
          this.lerpAlpha = 1;
          this.playing = false;
          this.updatePlayButton();
          this.updateHud();
        }
      }
    }

    if (this.replay) {
      const frame = this.replay.frames[this.frameIdx];
      const prevFrame = this.replay.frames[Math.max(0, this.frameIdx - 1)];
      const nowSec = nowMs / 1000;

      const tW = parseFloat(this.tacticalCanvas.style.width) || this.tacticalCanvas.clientWidth;
      const tH = parseFloat(this.tacticalCanvas.style.height) || this.tacticalCanvas.clientHeight;
      this.lastLayout = renderTacticalMap(this.tacticalCtx, tW, tH, {
        replay: this.replay,
        frame,
        prevFrame,
        lerpAlpha: this.lerpAlpha,
        nowSec,
        viewMode: this.viewMode,
        povSeat: this.povSeat,
        hoveredTile: this.hoveredTile,
      });

      const crtBox = this.crtCanvas.parentElement!.getBoundingClientRect();
      renderRadarCRT(this.crtCtx, crtBox.width, crtBox.height, {
        replay: this.replay,
        frame,
        prevFrame,
        lerpAlpha: this.lerpAlpha,
        nowSec,
        viewMode: this.viewMode,
        povSeat: this.povSeat,
        hoveredTile: null,
      });
    } else {
      // Fallback empty canvas layout
      const tW = parseFloat(this.tacticalCanvas.style.width) || 640;
      const tH = parseFloat(this.tacticalCanvas.style.height) || 480;
      computeMapLayout(tW, tH, 24, 18);
    }

    requestAnimationFrame((t) => this.loop(t));
  }

  private exposeDebugApi(): void {
    const api = {
      getState: () => ({
        loaded: this.replay !== null,
        replayUrl: this.currentReplayUrl,
        mode: this.replay?.mode ?? null,
        seed: this.replay?.seed ?? null,
        frameIdx: this.frameIdx,
        beat: this.replay?.frames[this.frameIdx]?.beat ?? 0,
        frameCount: this.replay?.frames.length ?? 0,
        playing: this.playing,
        speed: this.speed,
        viewMode: this.viewMode,
        povSeat: this.povSeat,
        introVisible: !this.introOverlay.classList.contains('faded'),
      }),
      setBeat: (idx: number) => this.setFrameIdx(idx, true),
      setPlaying: (p: boolean) => this.setPlaying(p),
      setSpeed: (s: number) => this.setSpeed(s),
      setViewMode: (m: ViewMode) => this.setViewMode(m),
      setPovSeat: (s: PovSeat) => this.setPovSeat(s),
      setIntroVisible: (v: boolean) => this.setIntroVisible(v),
      loadReplayUrl: (url: string) => this.loadReplayFromUrl(url),
    };
    (window as unknown as { __blackoutViewer: typeof api }).__blackoutViewer = api;
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

new BlackoutViewerApp();
