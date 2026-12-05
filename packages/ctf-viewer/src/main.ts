import './styles.css';
import { ArenaRenderer, computeAutoCamTarget, type CameraTransform } from './renderer';
import {
  buildLoadedReplay,
  computeForkComparison,
  decodeReplayBuffer,
  fetchReplay,
  type ForkComparison,
  type LoadedReplay,
} from './replay-loader';
import {
  formatClock,
  formatMapFamily,
  type CameraMode,
  type DrawerTab,
  type OverlayState,
  type PerspectiveMode,
} from './types';
import {
  renderCommsTicker,
  renderDrawerContent,
  renderTimelineTicks,
  summarizeBeatHeadline,
} from './ui';

interface BuiltinReplayEntry {
  id: string;
  label: string;
  url: string;
}

const BUILTIN_REPLAYS: BuiltinReplayEntry[] = [
  {
    id: 'pvp-codex-luna-vs-claude-haiku',
    label: '8-Agent Autonomous MCP: 4× Codex (gpt-6-luna) vs 4× Claude Code (haiku-4-5)',
    url: './replays/pvp-codex-luna-vs-claude-haiku.json',
  },
  {
    id: 'live-pure-4v4-ctf',
    label: 'PURE 4v4 CTF: gpt-6-luna vs claude-haiku-4-5',
    url: './replays/live-pure-4v4-ctf.json',
  },
  {
    id: 'live-4v4-bo5-luna-vs-haiku',
    label: 'v3 4v4 Bo5: gpt-6-luna vs claude-haiku-4-5',
    url: './replays/live-4v4-bo5-luna-vs-haiku.json',
  },
  {
    id: 'live-3v3-luna-vs-haiku',
    label: 'REAL 3v3: gpt-6-luna vs claude-haiku-4-5',
    url: './replays/live-3v3-luna-vs-haiku.json',
  },
  {
    id: 'live-12-llm-broken-river',
    label: 'REAL 12-Agent LLM · Broken River (gpt-6-sol)',
    url: './replays/live-12-llm-broken-river.json',
  },
  {
    id: 'llm-vs-llm-twin-bridges',
    label: 'REAL Dual-LLM Coaches · Twin Bridges (gpt-6-luna)',
    url: './replays/llm-vs-llm-twin-bridges.json',
  },
  {
    id: 'coached-starter-vs-rush',
    label: 'Coached vs Rush · Twin Bridges (Mode B)',
    url: './replays/coached-starter-vs-rush-twin-bridges.json',
  },
  {
    id: 'tactician-vs-relay',
    label: 'Tactician vs Relay · Twin Bridges',
    url: './replays/tactician-vs-relay-twin-bridges.json',
  },
  {
    id: 'relay-vs-engineer',
    label: 'Relay vs Engineer · High Ridge',
    url: './replays/relay-vs-engineer-high-ridge.json',
  },
  {
    id: 'tactician-vs-fortress',
    label: 'Tactician vs Fortress · Split Islands',
    url: './replays/tactician-vs-fortress-split-islands.json',
  },
  {
    id: 'engineer-vs-rush',
    label: 'Engineer vs Rush · Twin Bridges',
    url: './replays/engineer-vs-rush-twin-bridges.json',
  },
  {
    id: 'demo-match',
    label: 'Twin Bridges #42 (Fork Demo)',
    url: './replays/demo-match.json',
  },
  {
    id: 'demo-match-gz',
    label: 'Twin Bridges #42 (.json.gz)',
    url: './replays/demo-match.json.gz',
  },
  {
    id: 'demo-fork',
    label: 'Counterfactual Fork @ B40',
    url: './replays/demo-fork.json',
  },
];

const SPEEDS = [0.5, 1, 2, 4, 8] as const;

class CtfViewerApp {
  private renderer: ArenaRenderer;
  private canvas: HTMLCanvasElement;

  private primary: LoadedReplay | null = null;
  private livePollTimer: number | null = null;
  private livePollEntry: BuiltinReplayEntry | null = null;
  private fork: LoadedReplay | null = null;
  private forkComp: ForkComparison | null = null;
  private forkCompare = false;

  private beatFloat = 0;
  private playing = true;
  private speedIdx = 1; // 1x
  private cameraMode: CameraMode = 'broadcast3d';
  private perspective: PerspectiveMode = 'all';
  private selectedSeat: number | null = null;
  private overlays: OverlayState = {
    visionCones: false,
    radioArcs: true,
    passBolaArcs: true,
    carrierHeatmap: false,
    gridCoords: false,
  };
  private autoCam = true;
  private camera: CameraTransform = { panX: 0, panY: 0, zoom: 1 };

  private drawerOpen = false;
  private drawerTab: DrawerTab = 'feed';
  private showFullMatchStats = false;
  private lastUiBeat = -1;
  private lastTs = 0;
  private animTime = 0;

  // Pointer drag state
  private dragging = false;
  private dragMoved = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private camStartX = 0;
  private camStartY = 0;

  // DOM elements
  private emberTeamLblEl = document.getElementById('ember-team-lbl')!;
  private tideTeamLblEl = document.getElementById('tide-team-lbl')!;
  private scoreEmberEl = document.getElementById('score-ember')!;
  private scoreTideEl = document.getElementById('score-tide')!;
  private commsTickerEl = document.getElementById('comms-ticker')!;
  private hudHalfEl = document.getElementById('hud-half')!;
  private hudClockEl = document.getElementById('hud-clock')!;
  private hudMapTagEl = document.getElementById('hud-map-tag')!;
  private beatReadoutEl = document.getElementById('beat-readout')!;
  private headlineDotEl = document.getElementById('headline-dot')!;
  private headlineTextEl = document.getElementById('headline-text')!;
  private scrubberEl = document.getElementById('scrubber') as HTMLInputElement;
  private timelineTicksEl = document.getElementById('timeline-ticks')!;
  private replaySelectEl = document.getElementById('replay-select') as HTMLSelectElement;
  private fileInputEl = document.getElementById('replay-file-input') as HTMLInputElement;
  private dropOverlayEl = document.getElementById('drop-overlay')!;

  private btnCam3d = document.getElementById('btn-cam-3d')!;
  private btnCam2d = document.getElementById('btn-cam-2d')!;
  private btnAutoCam = document.getElementById('btn-autocam')!;
  private btnFogAll = document.getElementById('btn-fog-all')!;
  private btnFogEmber = document.getElementById('btn-fog-ember')!;
  private btnFogTide = document.getElementById('btn-fog-tide')!;
  private btnFogSeat = document.getElementById('btn-fog-seat')!;
  private strategyRibbonEl = document.getElementById('strategy-ribbon')!;
  private stratEmberEl = document.getElementById('strat-ember-text')!;
  private stratTideEl = document.getElementById('strat-tide-text')!;

  private ovCones = document.getElementById('ov-cones')!;
  private ovRadio = document.getElementById('ov-radio')!;
  private ovArcs = document.getElementById('ov-arcs')!;
  private ovHeat = document.getElementById('ov-heat')!;
  private ovGrid = document.getElementById('ov-grid')!;

  private btnFork = document.getElementById('btn-fork')!;
  private btnDrawer = document.getElementById('btn-drawer')!;
  private drawerEl = document.getElementById('telemetry-drawer')!;
  private drawerBodyEl = document.getElementById('drawer-body')!;
  private tabFeed = document.getElementById('tab-feed')!;
  private tabStats = document.getElementById('tab-stats')!;
  private tabCoach = document.getElementById('tab-coach')!;

  private btnPlay = document.getElementById('btn-play')!;
  private iconPlay = document.getElementById('icon-play')!;
  private iconPause = document.getElementById('icon-pause')!;
  private btnSpeed = document.getElementById('btn-speed')!;

  constructor() {
    this.canvas = document.getElementById('ctf-canvas') as HTMLCanvasElement;
    this.renderer = new ArenaRenderer(this.canvas);

    this.populateReplaySelect();
    this.bindEvents();
    this.exposeAutomationHandle();
    void this.bootstrap();
    requestAnimationFrame((ts) => this.loop(ts));
  }

  private populateReplaySelect(): void {
    this.replaySelectEl.innerHTML = BUILTIN_REPLAYS.map(
      (r) => `<option value="${r.id}">${r.label}</option>`
    ).join('');
  }

  private async bootstrap(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const customReplay = params.get('replay');
    const customFork = params.get('fork');
    const initCam = params.get('cam');
    const initBeat = params.get('beat');

    if (initCam === '2d' || initCam === 'tactical2d') {
      this.setCameraMode('tactical2d');
    }

    try {
      if (customReplay) {
        const loaded = await fetchReplay(customReplay, 'custom', customReplay);
        this.setPrimaryReplay(loaded);
      } else {
        await this.loadBuiltinReplay(BUILTIN_REPLAYS[0]!.id);
      }

      if (customFork) {
        const fLoaded = await fetchReplay(customFork, 'custom-fork', customFork);
        this.setForkReplay(fLoaded, true);
      }

      if (initBeat !== null && Number.isFinite(Number(initBeat))) {
        this.setBeat(Number(initBeat));
        this.setPlaying(false);
      }
    } catch (err) {
      this.headlineTextEl.textContent = `Load error: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private async loadBuiltinReplay(id: string): Promise<void> {
    const entry = BUILTIN_REPLAYS.find((r) => r.id === id) ?? BUILTIN_REPLAYS[0]!;
    if (this.livePollTimer !== null) {
      window.clearInterval(this.livePollTimer);
      this.livePollTimer = null;
    }
    this.livePollEntry = entry;
    const loaded = await fetchReplay(`${entry.url}?t=${Date.now()}`, entry.id, entry.label);
    this.replaySelectEl.value = entry.id;
    this.setPrimaryReplay(loaded);

    // Auto-follow live match if it is still in progress!
    const maxBeats = Math.round((loaded.record.config?.limit ?? 800) / 20);
    if (loaded.frameCount - 1 < maxBeats) {
      this.beatFloat = Math.max(0, loaded.frameCount - 1);
      this.syncHud(true);
      this.livePollTimer = window.setInterval(async () => {
        if (!this.primary || this.livePollEntry?.id !== entry.id) return;
        try {
          const fresh = await fetchReplay(`${entry.url}?t=${Date.now()}`, entry.id, entry.label);
          if (fresh.frameCount > this.primary.frameCount) {
            const wasAtTail = this.beatFloat >= this.primary.frameCount - 1.5;
            const prevBeat = this.beatFloat;
            this.primary = fresh;
            this.scrubberEl.max = String(Math.max(0, fresh.frameCount - 1));
            this.beatFloat = wasAtTail ? fresh.frameCount - 1 : prevBeat;
            const isStillLive = fresh.frameCount - 1 < maxBeats;
            this.hudMapTagEl.textContent = `${isStillLive ? '🔴 LIVE · ' : ''}${formatMapFamily(fresh.record.family).toUpperCase()} · #${fresh.record.seed}`;
            this.rebuildTimelineTicks();
            this.syncHud(true);
            if (!isStillLive && this.livePollTimer !== null) {
              window.clearInterval(this.livePollTimer);
              this.livePollTimer = null;
            }
          }
        } catch {
          // Ignore transient partial write
        }
      }, 2000);
    }
  }

  private setPrimaryReplay(loaded: LoadedReplay): void {
    this.primary = loaded;
    this.beatFloat = 0;
    this.lastUiBeat = -1;
    this.scrubberEl.max = String(Math.max(0, loaded.frameCount - 1));
    this.scrubberEl.value = '0';
    const maxBeatsLive = Math.round((loaded.record.config?.limit ?? 800) / 20);
    const livePrefix = loaded.frameCount - 1 < maxBeatsLive ? '🔴 LIVE · ' : '';
    this.hudMapTagEl.textContent = `${livePrefix}${formatMapFamily(loaded.record.family).toUpperCase()} · #${loaded.record.seed}`;

    // Support optional teamModels (e.g. ["gpt-6-luna", "claude-haiku-4-5"]) cleanly in top scoreboard!
    const teamModels = loaded.record.meta?.teamModels ?? loaded.record.teamModels;
    if (teamModels && teamModels[0]) {
      this.emberTeamLblEl.textContent = `EMBER · ${teamModels[0]}`;
      this.emberTeamLblEl.title = `Ember (${teamModels[0]})`;
    } else {
      this.emberTeamLblEl.textContent = 'EMB';
      this.emberTeamLblEl.title = 'Ember';
    }
    if (teamModels && teamModels[1]) {
      this.tideTeamLblEl.textContent = `TIDE · ${teamModels[1]}`;
      this.tideTeamLblEl.title = `Tide (${teamModels[1]})`;
    } else {
      this.tideTeamLblEl.textContent = 'TID';
      this.tideTeamLblEl.title = 'Tide';
    }

    // Clamp selectedSeat dynamically if switching from 6v6 -> 3v3
    const validIds = loaded.record.frames[0]?.players.map((p) => p.id) ?? [];
    if (this.selectedSeat !== null && !validIds.includes(this.selectedSeat)) {
      this.selectedSeat = validIds[0] ?? null;
    }

    if (this.fork) {
      this.forkComp = computeForkComparison(loaded, this.fork);
    }
    this.rebuildTimelineTicks();
    this.syncHud(true);
  }

  private setForkReplay(loaded: LoadedReplay, activate: boolean): void {
    this.fork = loaded;
    if (this.primary) {
      this.forkComp = computeForkComparison(this.primary, loaded);
    }
    this.forkCompare = activate;
    this.btnFork.classList.toggle('is-active', this.forkCompare);
    this.rebuildTimelineTicks();
    this.syncHud(true);
  }

  private async toggleForkCompare(forceState?: boolean): Promise<void> {
    const next = forceState !== undefined ? forceState : !this.forkCompare;
    if (next && !this.fork) {
      if (this.primary?.id !== 'demo-match' && this.primary?.id !== 'demo-match-gz') {
        await this.loadBuiltinReplay('demo-match');
      }
      const fLoaded = await fetchReplay('./replays/demo-fork.json', 'demo-fork', 'Counterfactual Fork @ B40');
      this.setForkReplay(fLoaded, true);
      return;
    }
    this.forkCompare = next && this.fork !== null;
    this.btnFork.classList.toggle('is-active', this.forkCompare);
    this.rebuildTimelineTicks();
    this.syncHud(true);
  }

  private rebuildTimelineTicks(): void {
    if (!this.primary) return;
    const forkBeat = this.forkCompare && this.forkComp ? this.forkComp.forkBeat : null;
    renderTimelineTicks(this.timelineTicksEl, this.primary.timelineTicks, this.primary.frameCount, forkBeat, (b) => {
      this.setBeat(b);
      this.setPlaying(false);
    });
  }

  private setBeat(beat: number): void {
    if (!this.primary) return;
    const prevBeat = this.beatFloat;
    const clamped = Math.max(0, Math.min(this.primary.frameCount - 1, beat));
    this.beatFloat = clamped;

    // Advance animation clock & damp Auto-Cam smoothly during scrubbed/recorded playback
    const deltaBeat = Math.abs(clamped - prevBeat);
    if (!this.playing && deltaBeat > 1e-5) {
      this.animTime += Math.min(0.6, deltaBeat * 0.28);
      if (this.autoCam && !this.forkCompare) {
        const rect = this.canvas.getBoundingClientRect();
        const target = computeAutoCamTarget(
          this.primary,
          clamped,
          rect.width || window.innerWidth,
          rect.height || window.innerHeight,
          this.cameraMode,
          this.drawerOpen
        );
        const alpha = deltaBeat > 1.5 ? 0.92 : Math.min(0.35, 0.14 + deltaBeat * 0.35);
        this.camera.panX += (target.panX - this.camera.panX) * alpha;
        this.camera.panY += (target.panY - this.camera.panY) * alpha;
        this.camera.zoom += (target.zoom - this.camera.zoom) * alpha;
      }
    }
    this.syncHud(true);
  }

  private setAutoCam(enabled: boolean): void {
    this.autoCam = enabled;
    this.btnAutoCam.classList.toggle('is-active', enabled);
    if (!enabled) {
      // Leave camera wherever user dragged or gently reset if desired
    } else if (this.primary && !this.forkCompare) {
      const rect = this.canvas.getBoundingClientRect();
      const target = computeAutoCamTarget(
        this.primary,
        this.beatFloat,
        rect.width || window.innerWidth,
        rect.height || window.innerHeight,
        this.cameraMode,
        this.drawerOpen
      );
      this.camera.panX += (target.panX - this.camera.panX) * 0.35;
      this.camera.panY += (target.panY - this.camera.panY) * 0.35;
      this.camera.zoom += (target.zoom - this.camera.zoom) * 0.35;
    }
  }

  private setPlaying(playing: boolean): void {
    this.playing = playing;
    this.iconPlay.style.display = playing ? 'none' : '';
    this.iconPause.style.display = playing ? '' : 'none';
  }

  private setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    this.btnCam3d.classList.toggle('is-active', mode === 'broadcast3d');
    this.btnCam2d.classList.toggle('is-active', mode === 'tactical2d');
    if (mode === 'tactical2d') {
      this.setAutoCam(false);
      this.resetCamera();
    }
  }

  private setPerspective(mode: PerspectiveMode, seatId?: number | null): void {
    if (seatId !== undefined) {
      this.selectedSeat = seatId;
    }
    if (mode === 'seat' && this.selectedSeat === null) {
      this.selectedSeat = this.primary?.record.frames[0]?.players[0]?.id ?? 0;
    }
    this.perspective = mode;
    this.btnFogAll.classList.toggle('is-active', mode === 'all');
    this.btnFogEmber.classList.toggle('is-active', mode === 'ember');
    this.btnFogTide.classList.toggle('is-active', mode === 'tide');
    this.btnFogSeat.classList.toggle('is-active', mode === 'seat');
    this.btnFogSeat.textContent =
      mode === 'seat' && this.selectedSeat !== null ? `S${this.selectedSeat}` : 'Seat';
    this.syncHud(true);
  }

  private setOverlay(key: keyof OverlayState | string, value: boolean): void {
    const aliasMap: Record<string, keyof OverlayState> = {
      cones: 'visionCones',
      visionCones: 'visionCones',
      radio: 'radioArcs',
      radioArcs: 'radioArcs',
      arcs: 'passBolaArcs',
      passBolaArcs: 'passBolaArcs',
      heat: 'carrierHeatmap',
      carrierHeatmap: 'carrierHeatmap',
      grid: 'gridCoords',
      gridCoords: 'gridCoords',
    };
    const resolved = aliasMap[key];
    if (!resolved) return;
    this.overlays[resolved] = value;
    this.ovCones.classList.toggle('is-active', this.overlays.visionCones);
    this.ovRadio.classList.toggle('is-active', this.overlays.radioArcs);
    this.ovArcs.classList.toggle('is-active', this.overlays.passBolaArcs);
    this.ovHeat.classList.toggle('is-active', this.overlays.carrierHeatmap);
    this.ovGrid.classList.toggle('is-active', this.overlays.gridCoords);
    if (resolved === 'radioArcs' && this.primary) {
      const beat = Math.max(0, Math.min(this.primary.frameCount - 1, Math.floor(this.beatFloat)));
      renderCommsTicker(this.commsTickerEl, this.primary, beat, this.overlays.radioArcs);
    }
  }

  private setDrawerOpen(open: boolean, tab?: DrawerTab): void {
    this.drawerOpen = open;
    if (tab) this.setDrawerTab(tab);
    this.drawerEl.hidden = !open;
    this.btnDrawer.classList.toggle('is-active', open);
    this.btnDrawer.setAttribute('aria-expanded', String(open));
    if (open) this.refreshDrawer();
  }

  private setDrawerTab(tab: DrawerTab): void {
    this.drawerTab = tab;
    this.tabFeed.classList.toggle('is-active', tab === 'feed');
    this.tabStats.classList.toggle('is-active', tab === 'stats');
    this.tabCoach.classList.toggle('is-active', tab === 'coach');
    this.tabFeed.setAttribute('aria-selected', String(tab === 'feed'));
    this.tabStats.setAttribute('aria-selected', String(tab === 'stats'));
    this.tabCoach.setAttribute('aria-selected', String(tab === 'coach'));
    if (this.drawerOpen) this.refreshDrawer();
  }

  private resetCamera(): void {
    this.camera = { panX: 0, panY: 0, zoom: 1 };
  }

  private syncHud(forceDrawer = false): void {
    if (!this.primary) return;
    const beat = Math.max(0, Math.min(this.primary.frameCount - 1, Math.floor(this.beatFloat)));
    if (!forceDrawer && beat === this.lastUiBeat) return;
    this.lastUiBeat = beat;

    const frame = this.primary.record.frames[beat]!;
    const displayScore = frame.seriesScore ?? frame.score;
    this.scoreEmberEl.textContent = String(displayScore[0]);
    this.scoreTideEl.textContent = String(displayScore[1]);
    if (this.primary.isBestOfSeries) {
      this.hudHalfEl.textContent = `R${frame.round ?? 1} / Bo${this.primary.bestOf}`;
    } else {
      this.hudHalfEl.textContent = `H${frame.period}`;
    }
    this.hudClockEl.textContent = formatClock(frame.tick);
    this.beatReadoutEl.textContent = `B${String(beat).padStart(3, '0')}/${this.primary.frameCount - 1}`;
    this.scrubberEl.value = String(beat);

    const headline = summarizeBeatHeadline(this.primary, beat);
    this.headlineDotEl.style.background = headline.dot;
    this.headlineTextEl.textContent = headline.text;

    // Live Broadcast Comms Ticker (bottom-left; toggled cleanly by Radio button!)
    renderCommsTicker(this.commsTickerEl, this.primary, beat, this.overlays.radioArcs);

    // Live Coach Strategy Ribbon (only shown when replay carries Mode B coach directives)
    const dirs = this.primary.activeDirectivesAtBeat(beat);
    this.strategyRibbonEl.hidden = !dirs.hasCoach;
    if (dirs.hasCoach) {
      this.stratEmberEl.textContent = dirs.emberPatched ? `⚡ ${dirs.ember}` : dirs.ember;
      this.stratTideEl.textContent = dirs.tidePatched ? `⚡ ${dirs.tide}` : dirs.tide;
    }

    if (this.drawerOpen) {
      this.refreshDrawer();
    }
  }

  private refreshDrawer(): void {
    if (!this.primary) return;
    const beat = Math.max(0, Math.min(this.primary.frameCount - 1, Math.floor(this.beatFloat)));
    const forkDelta = this.forkCompare && this.forkComp ? this.forkComp.deltaAtBeat(beat) : null;
    renderDrawerContent(this.drawerBodyEl, {
      tab: this.drawerTab,
      replay: this.primary,
      beat,
      selectedSeat: this.selectedSeat,
      showFullMatchStats: this.showFullMatchStats,
      fork: this.forkCompare ? this.fork : null,
      forkComp: this.forkCompare ? this.forkComp : null,
      forkDelta,
      onJumpBeat: (b) => {
        this.setBeat(b);
        this.setPlaying(false);
      },
      onToggleStatsScope: (full) => {
        this.showFullMatchStats = full;
        this.refreshDrawer();
      },
    });
  }

  private async loadLocalFile(file: File, asFork = false): Promise<void> {
    const buf = await file.arrayBuffer();
    const record = await decodeReplayBuffer(buf, file.name);
    const loaded = buildLoadedReplay(record, `local-${Date.now()}`, file.name);
    if (asFork) {
      this.setForkReplay(loaded, true);
    } else {
      const opt = document.createElement('option');
      opt.value = loaded.id;
      opt.textContent = file.name;
      this.replaySelectEl.appendChild(opt);
      this.replaySelectEl.value = loaded.id;
      this.setPrimaryReplay(loaded);
    }
  }

  private bindEvents(): void {
    // Camera mode + Auto-Cam
    this.btnCam3d.addEventListener('click', () => this.setCameraMode('broadcast3d'));
    this.btnCam2d.addEventListener('click', () => this.setCameraMode('tactical2d'));
    this.btnAutoCam.addEventListener('click', () => this.setAutoCam(!this.autoCam));

    // Fog / seat perspective
    this.btnFogAll.addEventListener('click', () => this.setPerspective('all'));
    this.btnFogEmber.addEventListener('click', () => this.setPerspective('ember'));
    this.btnFogTide.addEventListener('click', () => this.setPerspective('tide'));
    this.btnFogSeat.addEventListener('click', () => this.setPerspective('seat'));

    // Overlays
    this.ovCones.addEventListener('click', () => this.setOverlay('visionCones', !this.overlays.visionCones));
    this.ovRadio.addEventListener('click', () => this.setOverlay('radioArcs', !this.overlays.radioArcs));
    this.ovArcs.addEventListener('click', () => this.setOverlay('passBolaArcs', !this.overlays.passBolaArcs));
    this.ovHeat.addEventListener('click', () => this.setOverlay('carrierHeatmap', !this.overlays.carrierHeatmap));
    this.ovGrid.addEventListener('click', () => this.setOverlay('gridCoords', !this.overlays.gridCoords));

    // Fork & Drawer
    this.btnFork.addEventListener('click', () => void this.toggleForkCompare());
    this.btnDrawer.addEventListener('click', () => this.setDrawerOpen(!this.drawerOpen));
    document.getElementById('btn-close-drawer')!.addEventListener('click', () => this.setDrawerOpen(false));
    document.getElementById('headline-pill')!.addEventListener('click', () => this.setDrawerOpen(true, 'feed'));

    this.tabFeed.addEventListener('click', () => this.setDrawerTab('feed'));
    this.tabStats.addEventListener('click', () => this.setDrawerTab('stats'));
    this.tabCoach.addEventListener('click', () => this.setDrawerTab('coach'));

    // Playback dock
    this.btnPlay.addEventListener('click', () => {
      if (this.primary && Math.floor(this.beatFloat) >= this.primary.frameCount - 1) {
        this.beatFloat = 0;
      }
      this.setPlaying(!this.playing);
    });
    document.getElementById('btn-prev')!.addEventListener('click', () => {
      this.setPlaying(false);
      this.setBeat(Math.floor(this.beatFloat) - 1);
    });
    document.getElementById('btn-next')!.addEventListener('click', () => {
      this.setPlaying(false);
      this.setBeat(Math.floor(this.beatFloat) + 1);
    });
    this.btnSpeed.addEventListener('click', () => {
      this.speedIdx = (this.speedIdx + 1) % SPEEDS.length;
      this.btnSpeed.textContent = `${SPEEDS[this.speedIdx]}×`;
    });
    document.getElementById('btn-reset-cam')!.addEventListener('click', () => this.resetCamera());

    this.scrubberEl.addEventListener('input', () => {
      this.setPlaying(false);
      this.setBeat(Number(this.scrubberEl.value));
    });

    // Replay selector & file upload
    this.replaySelectEl.addEventListener('change', () => {
      const id = this.replaySelectEl.value;
      if (BUILTIN_REPLAYS.some((r) => r.id === id)) {
        void this.loadBuiltinReplay(id);
      }
    });
    this.fileInputEl.addEventListener('change', () => {
      const file = this.fileInputEl.files?.[0];
      if (file) void this.loadLocalFile(file, false);
      this.fileInputEl.value = '';
    });

    // Drag & Drop .json / .json.gz anywhere on window
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth++;
      this.dropOverlayEl.hidden = false;
    });
    window.addEventListener('dragover', (e) => {
      e.preventDefault();
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) this.dropOverlayEl.hidden = true;
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      this.dropOverlayEl.hidden = true;
      const file = e.dataTransfer?.files?.[0];
      if (file) void this.loadLocalFile(file, e.shiftKey);
    });

    // Canvas pan, zoom, and player click selection
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.dragging = true;
      this.dragMoved = false;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.camStartX = this.camera.panX;
      this.camStartY = this.camera.panY;
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      if (Math.hypot(dx, dy) > 4) {
        this.dragMoved = true;
        if (this.autoCam) this.setAutoCam(false);
      }
      this.camera.panX = this.camStartX + dx;
      this.camera.panY = this.camStartY + dy;
    });
    this.canvas.addEventListener('pointerup', (e) => {
      if (!this.dragging) return;
      this.dragging = false;
      if (!this.dragMoved) {
        const hit = this.renderer.pickPlayerAt(e.clientX, e.clientY);
        if (hit !== null) {
          this.selectedSeat = hit;
          this.setPerspective('seat', hit);
        }
      }
    });
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (this.autoCam) this.setAutoCam(false);
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        this.camera.zoom = Math.max(0.55, Math.min(3.2, this.camera.zoom * factor));
      },
      { passive: false }
    );

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        this.setPlaying(!this.playing);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.setPlaying(false);
        this.setBeat(Math.floor(this.beatFloat) - 1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.setPlaying(false);
        this.setBeat(Math.floor(this.beatFloat) + 1);
      } else if (e.key === 'd' || e.key === 'D') {
        this.setDrawerOpen(!this.drawerOpen);
      } else if (e.key === 'c' || e.key === 'C') {
        this.setAutoCam(!this.autoCam);
      } else if (e.key === '1') {
        this.setCameraMode('broadcast3d');
      } else if (e.key === '2') {
        this.setCameraMode('tactical2d');
      } else if (e.key === 'f' || e.key === 'F') {
        void this.toggleForkCompare();
      } else if (e.key === 'r' || e.key === 'R') {
        this.setAutoCam(false);
        this.resetCamera();
      } else if (e.key === 'Escape') {
        if (this.drawerOpen) {
          this.setDrawerOpen(false);
        } else if (this.perspective === 'seat') {
          this.setPerspective('all');
        }
      }
    });
  }

  private loop(ts: number): void {
    const dt = this.lastTs ? Math.min(0.1, (ts - this.lastTs) / 1000) : 0;
    this.lastTs = ts;
    this.animTime += dt;

    if (this.primary) {
      if (this.playing) {
        const beatsPerSec = 2.0 * SPEEDS[this.speedIdx]!;
        this.beatFloat += dt * beatsPerSec;
        if (this.beatFloat >= this.primary.frameCount - 1) {
          this.beatFloat = this.primary.frameCount - 1;
          this.setPlaying(false);
        }
        this.syncHud(false);
      }

      // Smooth damped broadcast Auto-Cam tracking during live playback (and idle spring settling)
      if (this.autoCam && !this.forkCompare && !this.dragging) {
        const rect = this.canvas.getBoundingClientRect();
        const target = computeAutoCamTarget(
          this.primary,
          this.beatFloat,
          rect.width || window.innerWidth,
          rect.height || window.innerHeight,
          this.cameraMode,
          this.drawerOpen
        );
        const alpha = 1 - Math.exp(-dt * 4.2);
        this.camera.panX += (target.panX - this.camera.panX) * alpha;
        this.camera.panY += (target.panY - this.camera.panY) * alpha;
        this.camera.zoom += (target.zoom - this.camera.zoom) * alpha;
      }

      const beat = Math.floor(this.beatFloat);
      const frac = this.beatFloat - beat;
      const subProgress = this.playing || frac > 1e-4 ? frac : 1;
      const forkDelta = this.forkCompare && this.forkComp ? this.forkComp.deltaAtBeat(beat) : null;

      this.renderer.render({
        primary: this.primary,
        fork: this.fork,
        forkCompare: this.forkCompare,
        forkDelta,
        beat,
        beatFloat: this.beatFloat,
        subProgress,
        animTime: this.animTime,
        cameraMode: this.cameraMode,
        perspective: this.perspective,
        selectedSeat: this.selectedSeat,
        overlays: this.overlays,
        camera: this.camera,
        drawerOpen: this.drawerOpen,
      });
    }

    requestAnimationFrame((nextTs) => this.loop(nextTs));
  }

  private exposeAutomationHandle(): void {
    (window as unknown as Record<string, unknown>).__ctfViewer = {
      getState: () => ({
        loaded: this.primary !== null,
        replayId: this.primary?.id ?? null,
        frameCount: this.primary?.frameCount ?? 0,
        bestActionBeat: this.primary?.bestActionBeat ?? 0,
        beat: Math.floor(this.beatFloat),
        playing: this.playing,
        speed: SPEEDS[this.speedIdx],
        cameraMode: this.cameraMode,
        autoCam: this.autoCam,
        perspective: this.perspective,
        selectedSeat: this.selectedSeat,
        overlays: { ...this.overlays },
        drawerOpen: this.drawerOpen,
        drawerTab: this.drawerTab,
        forkCompare: this.forkCompare,
        forkLoaded: this.fork !== null,
        firstDivergenceBeat: this.forkComp?.firstDivergenceBeat ?? null,
        camera: { ...this.camera },
        slowMoFocusBeats: this.primary?.slowMoFocusBeats ?? [],
      }),
      setBeat: (b: number) => this.setBeat(b),
      setPlaying: (p: boolean) => this.setPlaying(p),
      setCameraMode: (m: CameraMode) => this.setCameraMode(m),
      setAutoCam: (enabled: boolean) => this.setAutoCam(enabled),
      setPerspective: (m: PerspectiveMode, seatId?: number | null) => this.setPerspective(m, seatId),
      setOverlay: (k: keyof OverlayState | string, v: boolean) => this.setOverlay(k, v),
      setDrawer: (open: boolean, tab?: DrawerTab) => this.setDrawerOpen(open, tab),
      setStatsScope: (full: boolean) => {
        this.showFullMatchStats = full;
        if (this.drawerOpen) this.refreshDrawer();
      },
      setForkCompare: (active: boolean) => this.toggleForkCompare(active),
      loadBuiltin: (id: string) => this.loadBuiltinReplay(id),
      loadRecord: (record: import('./types').ReplayRecord, label?: string) => {
        const loaded = buildLoadedReplay(record, `injected-${Date.now()}`, label);
        this.setPrimaryReplay(loaded);
      },
      resetCamera: () => this.resetCamera(),
      panBy: (dx: number, dy: number) => {
        this.setAutoCam(false);
        this.camera.panX += dx;
        this.camera.panY += dy;
      },
      zoomBy: (factor: number) => {
        this.setAutoCam(false);
        this.camera.zoom = Math.max(0.55, Math.min(3.2, this.camera.zoom * factor));
      },
    };
  }
}

new CtfViewerApp();
