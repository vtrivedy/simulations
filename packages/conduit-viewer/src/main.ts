import './styles.css';
import { detectPortMismatch, FactoryRenderer } from './renderer';
import {
  MAX_BEATS,
  PHASE2_GRADED_BEATS,
  PHASE2_SHARED_POWER_CAP_MW,
  PHASE2_START_BEAT,
  QUOTA_LOCAL_NORMAL,
  QUOTA_LOCAL_SURGE,
  QUOTA_MODULES,
  SHOCK_BEAT,
  type ConduitReplay,
  type GameEvent,
  type ReplayFrame,
  type ReplayManifest,
  type SlaWindowRecord,
} from './types';

type FeedFilter = 'all' | 'radio' | 'alerts';

interface FeedItem {
  beat: number;
  kind:
    | 'radio-west'
    | 'radio-east'
    | 'shock'
    | 'brownout'
    | 'unlock'
    | 'module'
    | 'sla'
    | 'build-west'
    | 'build-east'
    | 'other';
  tag: string;
  tagClass: string;
  body: string;
  isRadio: boolean;
  isAlert: boolean;
}

interface ViewerDebugApi {
  getState: () => {
    loaded: boolean;
    beat: number;
    frameIndex: number;
    totalFrames: number;
    playing: boolean;
    speed: number;
    introVisible: boolean;
    modules: number;
    brownout: boolean;
    shockActive: boolean;
  };
  setBeat: (beat: number) => void;
  setPlaying: (playing: boolean) => void;
  setSpeed: (speed: number) => void;
  dismissIntro: () => void;
  loadReplayUrl: (url: string) => Promise<void>;
}

declare global {
  interface Window {
    __conduitViewer?: ViewerDebugApi;
  }
}

const BASE_BEAT_MS = 850;

class ConduitViewerApp {
  private canvas: HTMLCanvasElement;
  private stageEl: HTMLElement;
  private renderer: FactoryRenderer;

  private replay: ConduitReplay | null = null;
  private frameIndex = 0;
  private playing = false;
  private speed = 1;
  private beatElapsedMs = 0;
  private lastRafMs = 0;
  private introVisible = true;
  private feedFilter: FeedFilter = 'all';

  // Cached per-replay derived lookups
  private slaByBeat = new Map<number, SlaWindowRecord>();
  private cumulativeBrownouts: number[] = [];
  private feedCacheKey = '';

  // DOM refs
  private modeBadge = document.getElementById('mode-badge')!;
  private seedBadge = document.getElementById('seed-badge')!;
  private phaseBadge = document.getElementById('phase-badge')!;
  private shockBadge = document.getElementById('shock-badge')!;
  private hudBeat = document.getElementById('hud-beat')!;
  private replaySelect = document.getElementById('replay-select') as HTMLSelectElement;
  private fileInput = document.getElementById('file-input') as HTMLInputElement;
  private btnHelp = document.getElementById('btn-help') as HTMLButtonElement;

  private alertBanner = document.getElementById('alert-banner')!;
  private introOverlay = document.getElementById('intro-overlay')!;
  private btnIntroClose = document.getElementById('btn-intro-close') as HTMLButtonElement;
  private btnIntroPlay = document.getElementById('btn-intro-play') as HTMLButtonElement;

  private btnStepBack = document.getElementById('btn-step-back') as HTMLButtonElement;
  private btnPlay = document.getElementById('btn-play') as HTMLButtonElement;
  private btnStepFwd = document.getElementById('btn-step-fwd') as HTMLButtonElement;
  private speedButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.btn-speed'));
  private scrubber = document.getElementById('beat-scrubber') as HTMLInputElement;
  private scrubberMarkers = document.getElementById('scrubber-markers')!;
  private scrubberBeatLabel = document.getElementById('scrubber-beat-label')!;

  private powerCard = document.getElementById('power-card')!;
  private powerStatusPill = document.getElementById('power-status-pill')!;
  private powerTotalMw = document.getElementById('power-total-mw')!;
  private powerCapMw = document.getElementById('power-cap-mw')!;
  private powerModeNote = document.getElementById('power-mode-note')!;
  private powerBarWest = document.getElementById('power-bar-west')!;
  private powerBarEast = document.getElementById('power-bar-east')!;
  private powerBaseTick = document.getElementById('power-base-tick')!;
  private westMwEl = document.getElementById('west-mw')!;
  private eastMwEl = document.getElementById('east-mw')!;
  private westCreditsEl = document.getElementById('west-credits')!;
  private eastCreditsEl = document.getElementById('east-credits')!;

  private windowProgressPill = document.getElementById('window-progress-pill')!;
  private statModules = document.getElementById('stat-modules')!;
  private statBrownouts = document.getElementById('stat-brownouts')!;
  private statDeliveries = document.getElementById('stat-deliveries')!;
  private statScore = document.getElementById('stat-score')!;
  private winWestProg = document.getElementById('win-west-prog')!;
  private winEastProg = document.getElementById('win-east-prog')!;
  private winLabProg = document.getElementById('win-lab-prog')!;
  private slaMatrixEl = document.getElementById('sla-matrix')!;

  private latestRadioStripEl = document.getElementById('latest-radio-strip')!;
  private eventsFeedEl = document.getElementById('events-feed')!;
  private filterButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.filter-chip'));
  private dropOverlay = document.getElementById('drop-overlay')!;

  constructor() {
    this.canvas = document.getElementById('factory-canvas') as HTMLCanvasElement;
    this.stageEl = document.getElementById('canvas-stage')!;
    this.renderer = new FactoryRenderer(this.canvas);

    this.bindEvents();
    this.setupResizeObserver();
    this.exposeDebugApi();
    this.startLoop();
    void this.initReplayCatalog();
  }

  private setupResizeObserver(): void {
    const syncSize = () => {
      const rect = this.stageEl.getBoundingClientRect();
      this.renderer.resize(rect.width, rect.height);
    };
    const ro = new ResizeObserver(syncSize);
    ro.observe(this.stageEl);
    syncSize();
  }

  private bindEvents(): void {
    this.btnPlay.addEventListener('click', () => this.togglePlay());
    this.btnStepBack.addEventListener('click', () => this.step(-1));
    this.btnStepFwd.addEventListener('click', () => this.step(1));

    this.btnIntroClose.addEventListener('click', () => this.dismissIntro());
    this.btnIntroPlay.addEventListener('click', () => {
      this.dismissIntro();
      this.setPlaying(true);
    });
    this.introOverlay.addEventListener('click', (e) => {
      if (e.target === this.introOverlay) {
        this.dismissIntro();
      }
    });
    this.btnHelp.addEventListener('click', () => {
      this.introVisible = !this.introVisible;
      this.introOverlay.classList.toggle('faded', !this.introVisible);
    });

    for (const btn of this.speedButtons) {
      btn.addEventListener('click', () => {
        const s = Number(btn.dataset.speed ?? '1');
        this.setSpeed(s);
      });
    }

    this.scrubber.addEventListener('input', () => {
      this.dismissIntro();
      this.setPlaying(false);
      this.setFrameIndex(Number(this.scrubber.value));
    });

    this.replaySelect.addEventListener('change', () => {
      const url = this.replaySelect.value;
      if (url) {
        void this.loadReplayUrl(url);
      }
    });

    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      if (file) {
        void this.loadReplayFile(file);
        this.fileInput.value = '';
      }
    });

    for (const btn of this.filterButtons) {
      btn.addEventListener('click', () => {
        const f = (btn.dataset.filter ?? 'all') as FeedFilter;
        this.feedFilter = f;
        for (const b of this.filterButtons) {
          b.classList.toggle('active', b === btn);
        }
        this.feedCacheKey = '';
        this.updateSidebar();
      });
    }

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        this.togglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        this.step(-1);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        this.step(1);
      } else if (e.key === '1') {
        this.setSpeed(0.5);
      } else if (e.key === '2') {
        this.setSpeed(1);
      } else if (e.key === '3') {
        this.setSpeed(2);
      } else if (e.code === 'Escape' && this.introVisible) {
        this.dismissIntro();
      }
    });

    // Drag & Drop .json loader
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth++;
      this.dropOverlay.classList.remove('hidden');
    });
    window.addEventListener('dragover', (e) => {
      e.preventDefault();
    });
    window.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        this.dropOverlay.classList.add('hidden');
      }
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      this.dropOverlay.classList.add('hidden');
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void this.loadReplayFile(file);
      }
    });
  }

  private async initReplayCatalog(): Promise<void> {
    const options: Array<{ url: string; label: string }> = [];
    let defaultUrl = './replays/smoke-codex-s3001.json';

    try {
      const res = await fetch('./replays/manifest.json', { cache: 'no-store' });
      if (res.ok) {
        const manifest = (await res.json()) as ReplayManifest;
        for (const item of manifest.replays ?? []) {
          options.push({
            url: `./replays/${item.file}`,
            label: item.label || item.file,
          });
        }
        if (manifest.default) {
          defaultUrl = `./replays/${manifest.default}`;
        } else if (options.length > 0) {
          defaultUrl = options[0].url;
        }
      }
    } catch {
      // Fallback to default bundled replay
    }

    // Also discover dev-mode live runs from ../conduit-engine/runs/ when served by Vite dev server
    if (import.meta.env.DEV) {
      try {
        const liveRes = await fetch('/live-runs/index.json', { cache: 'no-store' });
        if (liveRes.ok) {
          const data = (await liveRes.json()) as {
            runs?: Array<{ path: string; label: string }>;
          };
          for (const run of data.runs ?? []) {
            options.push({
              url: run.path,
              label: `[LIVE] ${run.label}`,
            });
          }
        }
      } catch {
        // Ignore when static server is used
      }
    }

    if (options.length === 0) {
      options.push({
        url: defaultUrl,
        label: 'Smoke s3001 — Dual Agent',
      });
    }

    this.replaySelect.innerHTML = '';
    for (const opt of options) {
      const el = document.createElement('option');
      el.value = opt.url;
      el.textContent = opt.label;
      this.replaySelect.appendChild(el);
    }

    const params = new URLSearchParams(window.location.search);
    const paramReplay = params.get('replay');
    const initialUrl = paramReplay || defaultUrl;
    if (options.some((o) => o.url === initialUrl)) {
      this.replaySelect.value = initialUrl;
    }

    await this.loadReplayUrl(initialUrl);
  }

  public async loadReplayUrl(url: string): Promise<void> {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Failed to fetch replay ${url}: HTTP ${res.status}`);
    }
    const data = (await res.json()) as ConduitReplay;
    this.setReplay(data, url);
  }

  private async loadReplayFile(file: File): Promise<void> {
    try {
      const text = await file.text();
      const data = JSON.parse(text) as ConduitReplay;
      if (data.version !== 'conduit.v1' || !Array.isArray(data.frames) || data.frames.length === 0) {
        throw new Error('Not a valid conduit.v1 replay JSON.');
      }
      const customVal = `local:${file.name}`;
      let opt = Array.from(this.replaySelect.options).find((o) => o.value === customVal);
      if (!opt) {
        opt = document.createElement('option');
        opt.value = customVal;
        opt.textContent = `[FILE] ${file.name}`;
        this.replaySelect.appendChild(opt);
      }
      this.replaySelect.value = customVal;
      this.setReplay(data, file.name);
      this.dismissIntro();
    } catch (err) {
      alert(`Could not load replay file: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private setReplay(data: ConduitReplay, sourceLabel: string): void {
    this.replay = data;
    this.frameIndex = 0;
    this.beatElapsedMs = 0;
    this.playing = false;
    this.feedCacheKey = '';

    // Precompute SLA map & cumulative brownouts
    this.slaByBeat.clear();
    this.cumulativeBrownouts = [];
    let brCount = 0;
    for (const f of data.frames) {
      if (f.slaWindow) {
        this.slaByBeat.set(f.slaWindow.beat, f.slaWindow);
      }
      if (f.power.phase === 2 && f.power.brownout) {
        brCount++;
      } else if (f.power.phase === 1 && (f.power.westBrownout || f.power.eastBrownout)) {
        brCount++;
      }
      this.cumulativeBrownouts.push(brCount);
    }

    // Configure scrubber range & markers
    this.scrubber.min = '0';
    this.scrubber.max = String(Math.max(0, data.frames.length - 1));
    this.scrubber.value = '0';
    this.renderScrubberMarkers();

    // Update static metadata badges
    this.modeBadge.textContent =
      data.mode === 'dual_agent' ? 'DUAL AGENT' : 'SOLO CENTRALIZED';
    this.seedBadge.textContent = `SEED ${data.seed}`;
    this.seedBadge.title = sourceLabel;

    this.updatePlayButton();
    this.updateSidebar();
  }

  private renderScrubberMarkers(): void {
    this.scrubberMarkers.innerHTML = '';
    if (!this.replay || this.replay.frames.length <= 1) return;
    const maxIdx = this.replay.frames.length - 1;

    const addMarker = (beat: number, label: string, cls: string) => {
      const idx = this.replay!.frames.findIndex((f) => f.beat === beat);
      if (idx < 0) return;
      const pct = (idx / maxIdx) * 100;
      const el = document.createElement('div');
      el.className = `scrub-marker ${cls}`;
      el.style.left = `${pct}%`;
      el.innerHTML = `<span class="scrub-marker-tag">${label}</span><span class="scrub-marker-line"></span>`;
      this.scrubberMarkers.appendChild(el);
    };

    addMarker(PHASE2_START_BEAT, 'B21', 'marker-p2');
    addMarker(SHOCK_BEAT, 'B36', 'marker-shock');
  }

  public dismissIntro(): void {
    if (!this.introVisible) return;
    this.introVisible = false;
    this.introOverlay.classList.add('faded');
  }

  public togglePlay(): void {
    this.setPlaying(!this.playing);
  }

  public setPlaying(next: boolean): void {
    if (!this.replay) return;
    if (next) {
      this.dismissIntro();
      if (this.frameIndex >= this.replay.frames.length - 1) {
        this.frameIndex = 0;
        this.beatElapsedMs = 0;
      }
    }
    this.playing = next;
    this.updatePlayButton();
  }

  public setSpeed(nextSpeed: number): void {
    this.speed = nextSpeed;
    for (const btn of this.speedButtons) {
      btn.classList.toggle('active', Number(btn.dataset.speed) === nextSpeed);
    }
  }

  public step(delta: number): void {
    if (!this.replay) return;
    this.dismissIntro();
    this.setPlaying(false);
    this.setFrameIndex(this.frameIndex + delta);
  }

  public setBeat(beat: number): void {
    if (!this.replay) return;
    this.dismissIntro();
    let idx = this.replay.frames.findIndex((f) => f.beat === beat);
    if (idx < 0) {
      // Closest beat
      let bestDist = Infinity;
      idx = 0;
      this.replay.frames.forEach((f, i) => {
        const d = Math.abs(f.beat - beat);
        if (d < bestDist) {
          bestDist = d;
          idx = i;
        }
      });
    }
    this.setFrameIndex(idx);
  }

  private setFrameIndex(idx: number): void {
    if (!this.replay) return;
    const clamped = Math.max(0, Math.min(this.replay.frames.length - 1, idx));
    this.frameIndex = clamped;
    this.beatElapsedMs = 0;
    this.scrubber.value = String(clamped);
    this.updateSidebar();
  }

  private updatePlayButton(): void {
    this.btnPlay.textContent = this.playing ? '❚❚ Pause' : '▶ Play';
    this.btnPlay.classList.toggle('playing', this.playing);
  }

  private currentFrame(): ReplayFrame | null {
    if (!this.replay) return null;
    return this.replay.frames[this.frameIndex] ?? null;
  }

  private updateSidebar(): void {
    const replay = this.replay;
    const frame = this.currentFrame();
    if (!replay || !frame) return;

    const maxBeat = replay.frames[replay.frames.length - 1]?.beat ?? MAX_BEATS;
    this.hudBeat.textContent = `${frame.beat} / ${maxBeat}`;
    this.scrubberBeatLabel.textContent = `B${frame.beat} / ${maxBeat}`;
    this.scrubber.value = String(this.frameIndex);

    // Phase & Shock badges
    this.phaseBadge.textContent =
      frame.phase === 1 ? 'PHASE 1 • ISOLATED' : 'PHASE 2 • SHARED GRID';
    this.phaseBadge.classList.toggle('phase-1', frame.phase === 1);
    this.shockBadge.classList.toggle('hidden', !frame.shockActive);

    // Alert Banner
    this.updateAlertBanner(frame);

    // Power Bus Gauge
    this.updatePowerPanel(frame);

    // SLA Window Matrix & KPIs
    this.updateSlaPanel(replay, frame);

    // Cross-border Radio & Events Feed
    this.updateFeed(replay, frame);
  }

  private updateAlertBanner(frame: ReplayFrame): void {
    const mismatch = detectPortMismatch(frame);
    const anyBrownout =
      frame.power.brownout || frame.power.westBrownout || frame.power.eastBrownout;

    this.alertBanner.className = 'alert-banner';

    if (anyBrownout) {
      this.alertBanner.classList.add('alert-brownout');
      if (frame.power.phase === 2) {
        this.alertBanner.textContent = `⚡ BROWNOUT! (${frame.power.totalDrawMW} / ${frame.power.gridCapMW} MW) — ALL MACHINES HALTED`;
      } else {
        const sides = [
          frame.power.westBrownout ? `WEST ${frame.power.westDrawMW}/${frame.power.westCapMW}MW` : '',
          frame.power.eastBrownout ? `EAST ${frame.power.eastDrawMW}/${frame.power.eastCapMW}MW` : '',
        ]
          .filter(Boolean)
          .join(' • ');
        this.alertBanner.textContent = `⚡ LOCAL BROWNOUT! (${sides})`;
      }
      return;
    }

    if (frame.beat === SHOCK_BEAT) {
      this.alertBanner.classList.add('alert-shock');
      this.alertBanner.textContent = '💥 BEAT 36 SHOCK: PORT_M RUPTURED + DEMAND SURGE (2 → 3/WIN)!';
      return;
    }

    if (mismatch.mismatched) {
      this.alertBanner.classList.add('alert-mismatch');
      this.alertBanner.textContent = `⚠ PORT MISMATCH! WEST→${mismatch.westPorts.join(',')} vs EAST→${mismatch.eastPorts.join(',')}`;
      return;
    }

    if (frame.beat === PHASE2_START_BEAT) {
      this.alertBanner.classList.add('alert-unlock');
      this.alertBanner.textContent =
        '🔓 BEAT 21: BULKHEAD OPEN — SHARED FUSION LAB & 90 MW BUS ACTIVE!';
      return;
    }

    this.alertBanner.classList.add('hidden');
    this.alertBanner.textContent = '';
  }

  private updatePowerPanel(frame: ReplayFrame): void {
    const p = frame.power;
    const isP2 = p.phase === 2;
    const anyBrownout = p.brownout || p.westBrownout || p.eastBrownout;

    this.powerCard.classList.toggle('is-brownout', anyBrownout);

    const draw = p.totalDrawMW;
    const cap = p.gridCapMW;
    this.powerTotalMw.textContent = String(draw);
    this.powerCapMw.textContent = `${cap} MW`;

    if (isP2) {
      const genBonus = Math.max(0, cap - PHASE2_SHARED_POWER_CAP_MW);
      this.powerModeNote.textContent =
        genBonus > 0 ? `${PHASE2_SHARED_POWER_CAP_MW} base + ${genBonus} GEN` : `${PHASE2_SHARED_POWER_CAP_MW} MW shared cap`;
    } else {
      this.powerModeNote.textContent = `P1 Caps: W ${p.westCapMW} / E ${p.eastCapMW} MW`;
    }

    // Status pill
    const pct = cap > 0 ? draw / cap : 0;
    this.powerStatusPill.className = 'pill';
    if (anyBrownout) {
      this.powerStatusPill.classList.add('pill-danger');
      this.powerStatusPill.textContent = '⚡ BROWNOUT';
    } else if (pct >= 0.85) {
      this.powerStatusPill.classList.add('pill-warn');
      this.powerStatusPill.textContent = `${Math.round(pct * 100)}% LOAD`;
    } else {
      this.powerStatusPill.classList.add('pill-ok');
      this.powerStatusPill.textContent = `${Math.round(pct * 100)}% NOMINAL`;
    }

    // Stacked bar widths
    const scaleMax = Math.max(cap, draw, 1);
    const westPct = Math.min(100, (p.westDrawMW / scaleMax) * 100);
    const eastPct = Math.min(100 - westPct, (p.eastDrawMW / scaleMax) * 100);
    this.powerBarWest.style.width = `${westPct.toFixed(1)}%`;
    this.powerBarEast.style.width = `${eastPct.toFixed(1)}%`;

    // Show 90 MW base tick mark in Phase 2 when generators expanded the cap
    if (isP2 && cap > PHASE2_SHARED_POWER_CAP_MW) {
      const tickPct = (PHASE2_SHARED_POWER_CAP_MW / scaleMax) * 100;
      this.powerBaseTick.style.left = `${tickPct.toFixed(1)}%`;
      this.powerBaseTick.classList.remove('hidden');
    } else {
      this.powerBaseTick.classList.add('hidden');
    }

    this.westMwEl.textContent = `${p.westDrawMW} MW`;
    this.eastMwEl.textContent = `${p.eastDrawMW} MW`;
    this.westCreditsEl.textContent = `$${frame.credits.west}`;
    this.eastCreditsEl.textContent = `$${frame.credits.east}`;
  }

  private updateSlaPanel(replay: ConduitReplay, frame: ReplayFrame): void {
    const brownoutsSoFar = this.cumulativeBrownouts[this.frameIndex] ?? 0;

    this.statModules.textContent = String(frame.totalModulesProduced);
    this.statBrownouts.textContent = String(brownoutsSoFar);
    this.statBrownouts.parentElement?.classList.toggle('has-brownouts', brownoutsSoFar > 0);
    this.statDeliveries.textContent = `${frame.totalWestDelivered} / ${frame.totalEastDelivered}`;
    this.statScore.textContent = String(Math.round(replay.metrics.compositeScore));

    // Active window label & live counters
    const localQuota = frame.shockActive ? QUOTA_LOCAL_SURGE : QUOTA_LOCAL_NORMAL;
    const activeEnd =
      frame.beat <= 20
        ? Math.ceil(Math.max(1, frame.beat) / 5) * 5
        : Math.min(50, Math.ceil(frame.beat / 5) * 5);
    const activeStart = Math.max(1, activeEnd - 4);
    this.windowProgressPill.textContent = `WIN B${activeStart}–${activeEnd}`;

    const wDeliv = frame.slaWindow ? frame.slaWindow.westDelivered : frame.windowCounters.westDelivered;
    const eDeliv = frame.slaWindow ? frame.slaWindow.eastDelivered : frame.windowCounters.eastDelivered;
    const wQ = frame.slaWindow ? frame.slaWindow.westQuota : localQuota;
    const eQ = frame.slaWindow ? frame.slaWindow.eastQuota : localQuota;
    const labProd = frame.slaWindow ? frame.slaWindow.modulesProduced : frame.windowCounters.modules;
    const labQ = frame.slaWindow ? frame.slaWindow.moduleQuota : QUOTA_MODULES;

    this.winWestProg.textContent = `${wDeliv}/${wQ}`;
    this.winEastProg.textContent = `${eDeliv}/${eQ}`;
    this.winLabProg.textContent = frame.phase === 2 ? `${labProd}/${labQ}` : 'LOCKED';

    // Build 6-column Phase-2 SLA matrix: W25, W30, W35 | W40, W45, W50
    const html: string[] = [];
    // Header row
    html.push(`<div class="sla-head"></div>`);
    for (let i = 0; i < PHASE2_GRADED_BEATS.length; i++) {
      if (i === 3) html.push(`<div class="sla-divider" title="Beat 36 Shock"></div>`);
      const wb = PHASE2_GRADED_BEATS[i];
      const isActive = frame.beat > wb - 5 && frame.beat <= wb;
      const cls = [
        'sla-head',
        isActive ? 'active-win' : '',
        wb >= 40 ? 'post-shock' : '',
      ]
        .filter(Boolean)
        .join(' ');
      html.push(`<div class="${cls}">W${wb}</div>`);
    }

    const rows: Array<{
      label: string;
      lblCls: string;
      key: 'westMet' | 'eastMet' | 'labMet' | 'jointMet';
      liveVal: () => string;
      isJoint?: boolean;
    }> = [
      {
        label: 'WEST',
        lblCls: 'lbl-west',
        key: 'westMet',
        liveVal: () => `${frame.windowCounters.westDelivered}/${localQuota}`,
      },
      {
        label: 'EAST',
        lblCls: 'lbl-east',
        key: 'eastMet',
        liveVal: () => `${frame.windowCounters.eastDelivered}/${localQuota}`,
      },
      {
        label: 'LAB',
        lblCls: 'lbl-lab',
        key: 'labMet',
        liveVal: () => `${frame.windowCounters.modules}/${QUOTA_MODULES}`,
      },
      {
        label: 'JOINT',
        lblCls: 'lbl-joint',
        key: 'jointMet',
        liveVal: () => '••',
        isJoint: true,
      },
    ];

    for (const row of rows) {
      html.push(`<div class="sla-row-label ${row.lblCls}">${row.label}</div>`);
      for (let i = 0; i < PHASE2_GRADED_BEATS.length; i++) {
        if (i === 3) html.push(`<div class="sla-divider"></div>`);
        const wb = PHASE2_GRADED_BEATS[i];
        const rec = this.slaByBeat.get(wb);
        const jointCls = row.isJoint ? 'joint-row' : '';

        if (frame.beat >= wb && rec) {
          const met = rec[row.key];
          html.push(
            `<div class="sla-cell ${jointCls} ${met ? 'met' : 'missed'}" title="W${wb} ${row.label}: ${met ? 'MET' : 'MISSED'}">${met ? '✓' : '✕'}</div>`,
          );
        } else if (frame.beat > wb - 5 && frame.beat < wb) {
          html.push(
            `<div class="sla-cell ${jointCls} live" title="W${wb} in progress">${row.liveVal()}</div>`,
          );
        } else {
          html.push(`<div class="sla-cell ${jointCls} pending">—</div>`);
        }
      }
    }

    this.slaMatrixEl.innerHTML = html.join('');
  }

  private collectFeedItems(replay: ConduitReplay, upToIndex: number): FeedItem[] {
    const items: FeedItem[] = [];

    for (let i = 0; i <= upToIndex; i++) {
      const f = replay.frames[i];
      if (!f) continue;

      const seenRadioTexts = new Set<string>();
      for (const r of f.radioMessages) {
        seenRadioTexts.add(`${r.sender}:${r.text}`);
        items.push({
          beat: r.beat,
          kind: r.sender === 'WEST' ? 'radio-west' : 'radio-east',
          tag: `📻 ${r.sender} RADIO`,
          tagClass: r.sender === 'WEST' ? 'feed-tag-west' : 'feed-tag-east',
          body: r.text,
          isRadio: true,
          isAlert: true,
        });
      }

      for (const ev of f.events) {
        if (ev.kind === 'radio') {
          const txt = typeof ev.data?.text === 'string' ? ev.data.text : ev.detail;
          if (ev.side && seenRadioTexts.has(`${ev.side}:${txt}`)) continue;
          items.push({
            beat: ev.beat,
            kind: ev.side === 'EAST' ? 'radio-east' : 'radio-west',
            tag: `📻 ${ev.side ?? 'RADIO'}`,
            tagClass: ev.side === 'EAST' ? 'feed-tag-east' : 'feed-tag-west',
            body: txt,
            isRadio: true,
            isAlert: true,
          });
          continue;
        }
        items.push(this.formatEvent(ev));
      }
    }

    return items.reverse();
  }

  private formatEvent(ev: GameEvent): FeedItem {
    switch (ev.kind) {
      case 'shock_port_m_rupture':
        return {
          beat: ev.beat,
          kind: 'shock',
          tag: '💥 THERMAL SHOCK',
          tagClass: 'feed-tag-danger',
          body: ev.detail,
          isRadio: false,
          isAlert: true,
        };
      case 'brownout':
        return {
          beat: ev.beat,
          kind: 'brownout',
          tag: '⚡ BROWNOUT',
          tagClass: 'feed-tag-danger',
          body: ev.detail,
          isRadio: false,
          isAlert: true,
        };
      case 'phase2_unlock':
        return {
          beat: ev.beat,
          kind: 'unlock',
          tag: '🔓 BULKHEAD OPEN',
          tagClass: 'feed-tag-lab',
          body: ev.detail,
          isRadio: false,
          isAlert: true,
        };
      case 'module_produced':
        return {
          beat: ev.beat,
          kind: 'module',
          tag: '★ +1 MODULE',
          tagClass: 'feed-tag-lab',
          body: ev.detail,
          isRadio: false,
          isAlert: true,
        };
      case 'sla_window':
        return {
          beat: ev.beat,
          kind: 'sla',
          tag: '▣ SLA WINDOW',
          tagClass: 'feed-tag-ok',
          body: ev.detail,
          isRadio: false,
          isAlert: true,
        };
      case 'port_jam_drop':
      case 'action_rejected':
        return {
          beat: ev.beat,
          kind: 'brownout',
          tag: ev.kind === 'port_jam_drop' ? '⚠ PORT JAM' : '⚠ REJECTED',
          tagClass: 'feed-tag-danger',
          body: ev.detail,
          isRadio: false,
          isAlert: true,
        };
      case 'action_applied':
      default:
        return {
          beat: ev.beat,
          kind: ev.side === 'EAST' ? 'build-east' : 'build-west',
          tag: ev.side ? `⚙ ${ev.side} BUILD` : '⚙ OPS',
          tagClass: ev.side === 'EAST' ? 'feed-tag-east' : 'feed-tag-west',
          body: ev.detail,
          isRadio: false,
          isAlert: false,
        };
    }
  }

  private updateFeed(replay: ConduitReplay, frame: ReplayFrame): void {
    const key = `${this.frameIndex}:${this.feedFilter}:${replay.seed}`;
    if (key === this.feedCacheKey) return;
    this.feedCacheKey = key;

    const allItems = this.collectFeedItems(replay, this.frameIndex);

    const escapeHtml = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    // Pin latest WEST & EAST radio negotiation lines when viewing All/Alerts so they stay visible
    if (this.feedFilter !== 'radio') {
      const latestWest = allItems.find((it) => it.kind === 'radio-west');
      const latestEast = allItems.find((it) => it.kind === 'radio-east');
      const pins: string[] = [];
      if (latestWest) {
        pins.push(
          `<div class="radio-pin radio-pin-west"><span class="radio-pin-head feed-tag-west">📻 WEST B${latestWest.beat}</span>${escapeHtml(latestWest.body)}</div>`,
        );
      }
      if (latestEast) {
        pins.push(
          `<div class="radio-pin radio-pin-east"><span class="radio-pin-head feed-tag-east">📻 EAST B${latestEast.beat}</span>${escapeHtml(latestEast.body)}</div>`,
        );
      }
      if (pins.length > 0) {
        this.latestRadioStripEl.innerHTML = pins.join('');
        this.latestRadioStripEl.classList.remove('hidden');
      } else {
        this.latestRadioStripEl.innerHTML = '';
        this.latestRadioStripEl.classList.add('hidden');
      }
    } else {
      this.latestRadioStripEl.classList.add('hidden');
    }

    const filtered = allItems.filter((item) => {
      if (this.feedFilter === 'radio') return item.isRadio;
      if (this.feedFilter === 'alerts') return item.isAlert;
      return true;
    });

    if (filtered.length === 0) {
      this.eventsFeedEl.innerHTML = `<div class="feed-empty">No events up to Beat ${frame.beat}.</div>`;
      return;
    }

    this.eventsFeedEl.innerHTML = filtered
      .slice(0, 80)
      .map((item) => {
        const curCls = item.beat === frame.beat ? 'is-current-beat' : '';
        const bodyCls = item.isRadio ? 'feed-body radio-quote' : 'feed-body';
        return `<div class="feed-item kind-${item.kind} ${curCls}">
          <div class="feed-meta">
            <span class="feed-tag ${item.tagClass}">${escapeHtml(item.tag)}</span>
            <span class="feed-beat">B${item.beat}</span>
          </div>
          <div class="${bodyCls}">${escapeHtml(item.body)}</div>
        </div>`;
      })
      .join('');
  }

  private startLoop(): void {
    const tick = (nowMs: number) => {
      const dt = this.lastRafMs > 0 ? Math.min(100, nowMs - this.lastRafMs) : 16;
      this.lastRafMs = nowMs;

      if (this.replay) {
        const beatDuration = BASE_BEAT_MS / this.speed;
        if (this.playing) {
          this.beatElapsedMs += dt;
          if (this.beatElapsedMs >= beatDuration) {
            const steps = Math.floor(this.beatElapsedMs / beatDuration);
            this.beatElapsedMs = this.beatElapsedMs % beatDuration;
            const nextIdx = this.frameIndex + steps;
            if (nextIdx >= this.replay.frames.length - 1) {
              this.frameIndex = this.replay.frames.length - 1;
              this.beatElapsedMs = beatDuration;
              this.playing = false;
              this.updatePlayButton();
            } else {
              this.frameIndex = nextIdx;
            }
            this.updateSidebar();
          }
        }

        const frame = this.currentFrame();
        if (frame) {
          const beatProgress = this.playing
            ? Math.max(0, Math.min(1, this.beatElapsedMs / beatDuration))
            : 1;
          this.renderer.render({
            replay: this.replay,
            frame,
            nowSec: nowMs / 1000,
            beatProgress,
            isPlaying: this.playing,
          });
        }
      }

      requestAnimationFrame(tick);
    };

    requestAnimationFrame(tick);
  }

  private exposeDebugApi(): void {
    window.__conduitViewer = {
      getState: () => {
        const f = this.currentFrame();
        return {
          loaded: this.replay !== null,
          beat: f?.beat ?? -1,
          frameIndex: this.frameIndex,
          totalFrames: this.replay?.frames.length ?? 0,
          playing: this.playing,
          speed: this.speed,
          introVisible: this.introVisible,
          modules: f?.totalModulesProduced ?? 0,
          brownout: Boolean(f?.power.brownout || f?.power.westBrownout || f?.power.eastBrownout),
          shockActive: Boolean(f?.shockActive),
        };
      },
      setBeat: (beat: number) => this.setBeat(beat),
      setPlaying: (playing: boolean) => this.setPlaying(playing),
      setSpeed: (speed: number) => this.setSpeed(speed),
      dismissIntro: () => this.dismissIntro(),
      loadReplayUrl: (url: string) => this.loadReplayUrl(url),
    };
  }
}

new ConduitViewerApp();
