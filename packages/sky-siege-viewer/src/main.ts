/**
 * Main controller for Sky Siege 3D Isometric Voxel Broadcast Viewer.
 * Handles playback loop, keyboard/mouse controls, 2s live-stream auto-poll,
 * drag-and-drop replay loading, and window.__skySiegeViewer API.
 */

import './styles.css';
import { SkySiegeRenderer } from './renderer';
import {
  BUILTIN_REPLAYS,
  fetchReplayFromUrl,
  loadReplayFromFile,
  prepareLoadedReplay,
} from './replay-loader';
import {
  type CameraMode,
  type DrawerTab,
  type FogPerspective,
  type LoadedReplay,
  type SeatId,
  type SkySiegeReplayRecord,
  type SkySiegeViewerHandle,
  type TeamId,
  type ViewerOverlays,
  type ViewerRuntimeState,
} from './types';
import { SkySiegeUi } from './ui';

const SPEEDS = [0.5, 1, 1.5, 2, 4] as const;
const BASE_BEATS_PER_SEC = 1.65;
const LIVE_POLL_INTERVAL_MS = 2000;

class SkySiegeViewerApp {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: SkySiegeRenderer;
  private readonly ui: SkySiegeUi;

  private replay: LoadedReplay | null = null;
  private frameFloat = 0;
  private playing = true;
  private speedIdx = 1; // 1x
  private cameraMode: CameraMode = 'broadcast3d';
  private autoCam = true;
  private perspective: FogPerspective = 'all';
  private selectedSeat: SeatId = 0;
  private drawerOpen = false;
  private drawerTab: DrawerTab = 'feed';
  private overlays: ViewerOverlays = {
    comms: true,
    gridCoords: false,
  };

  private lastRafMs = performance.now();
  private startSec = performance.now() / 1000;
  private livePollTimer: number | null = null;
  private livePollInFlight = false;

  // Pointer drag pan state
  private dragging = false;
  private dragMoved = false;
  private dragStartX = 0;
  private dragStartY = 0;

  constructor() {
    this.canvas = document.getElementById('skysiege-canvas') as HTMLCanvasElement;
    this.renderer = new SkySiegeRenderer(this.canvas);
    this.ui = new SkySiegeUi({
      onSelectTeamFog: (team: TeamId) => {
        const names: readonly FogPerspective[] = ['red', 'blue', 'green', 'yellow'];
        const target = names[team]!;
        this.setPerspective(this.perspective === target ? 'all' : target);
      },
      onSelectSeat: (seatId: SeatId) => {
        this.selectedSeat = seatId;
        this.setDrawer(true, 'player');
      },
      onJumpToFrame: (frameIdx: number) => {
        this.setPlaying(false);
        this.setBeat(frameIdx);
      },
    });

    this.bindControls();
    this.populateReplaySelector();
    this.exposeGlobalHandle();
    this.bootInitialReplay();
    this.startAnimationLoop();
  }

  private populateReplaySelector(): void {
    const sel = document.getElementById('replay-select') as HTMLSelectElement;
    sel.innerHTML = BUILTIN_REPLAYS.map(
      (r) => `<option value="${r.id}">${r.label}</option>`,
    ).join('');
    sel.onchange = () => {
      void this.loadBuiltin(sel.value);
    };
  }

  private async bootInitialReplay(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const customUrl = params.get('replay');
    if (customUrl) {
      try {
        const matchedBuiltin = BUILTIN_REPLAYS.find((b) =>
          customUrl.endsWith(b.url.replace(/^\.\//, '')),
        );
        const loaded = await fetchReplayFromUrl(
          customUrl,
          matchedBuiltin?.id ?? 'custom',
          matchedBuiltin?.label ?? 'Custom Replay',
          true,
        );
        this.applyLoadedReplay(loaded, true);
        return;
      } catch (err) {
        console.warn('Custom replay load failed, falling back:', err);
      }
    }

    // Try live-skysiege.json first if active live match exists, else fall back to demo-skysiege
    try {
      const live = await fetchReplayFromUrl(
        './replays/live-skysiege.json',
        'live-skysiege',
        'LIVE · Sky Siege Arena',
        true,
      );
      this.applyLoadedReplay(live, true);
      if (live.isLive && live.record.frames.length > 0) {
        this.frameFloat = Math.max(0, live.record.frames.length - 1);
      }
      return;
    } catch {
      // Expected when no live match is running; cleanly load built-in demo replay
    }

    await this.loadBuiltin('demo-skysiege');
  }

  public async loadBuiltin(id: string): Promise<void> {
    const entry = BUILTIN_REPLAYS.find((r) => r.id === id) ?? BUILTIN_REPLAYS[2]!;
    try {
      const loaded = await fetchReplayFromUrl(
        entry.url,
        entry.id,
        entry.label,
        Boolean(entry.livePoll),
      );
      this.applyLoadedReplay(loaded, true);
    } catch (err) {
      if (entry.id !== 'demo-skysiege') {
        const fallback = BUILTIN_REPLAYS.find((r) => r.id === 'demo-skysiege')!;
        const loaded = await fetchReplayFromUrl(fallback.url, fallback.id, fallback.label, false);
        this.applyLoadedReplay(loaded, true);
      } else {
        console.error('Failed to load demo replay:', err);
      }
    }
  }

  public loadRecord(record: SkySiegeReplayRecord, label = 'Loaded Replay', id = 'custom'): void {
    const loaded = prepareLoadedReplay(record, id, label);
    this.applyLoadedReplay(loaded, true);
  }

  private applyLoadedReplay(loaded: LoadedReplay, resetPosition: boolean): void {
    this.replay = loaded;
    this.ui.syncTimeline(loaded);

    const sel = document.getElementById('replay-select') as HTMLSelectElement;
    if (Array.from(sel.options).some((o) => o.value === loaded.id)) {
      sel.value = loaded.id;
    }

    if (resetPosition) {
      this.frameFloat = 0;
      this.renderer.resetCamera();
    } else {
      this.frameFloat = Math.min(this.frameFloat, Math.max(0, loaded.record.frames.length - 1));
    }

    this.configureLivePolling();
    this.syncButtons();
  }

  private configureLivePolling(): void {
    if (this.livePollTimer !== null) {
      window.clearInterval(this.livePollTimer);
      this.livePollTimer = null;
    }
    if (!this.replay || this.replay.id !== 'live-skysiege' || !this.replay.isLive) {
      return;
    }

    this.livePollTimer = window.setInterval(() => {
      void this.pollLiveReplay();
    }, LIVE_POLL_INTERVAL_MS);
  }

  private async pollLiveReplay(): Promise<void> {
    if (this.livePollInFlight || !this.replay || this.replay.id !== 'live-skysiege') return;
    this.livePollInFlight = true;
    try {
      const prevLen = this.replay.record.frames.length;
      const wasAtTip = this.frameFloat >= Math.max(0, prevLen - 1.5);
      const updated = await fetchReplayFromUrl(
        './replays/live-skysiege.json',
        'live-skysiege',
        'LIVE · Sky Siege Arena',
        true,
      );
      if (updated.record.frames.length !== prevLen || updated.isLive !== this.replay.isLive) {
        this.replay = updated;
        this.ui.syncTimeline(updated);
        if (wasAtTip && updated.record.frames.length > prevLen) {
          this.playing = true;
        }
        if (!updated.isLive && this.livePollTimer !== null) {
          window.clearInterval(this.livePollTimer);
          this.livePollTimer = null;
        }
        this.syncButtons();
      }
    } catch {
      // Transient live write collision; retry next poll
    } finally {
      this.livePollInFlight = false;
    }
  }

  public setBeat(val: number): void {
    if (!this.replay) return;
    const maxIdx = Math.max(0, this.replay.record.frames.length - 1);
    this.frameFloat = Math.max(0, Math.min(maxIdx, val));
  }

  public setPlaying(playing: boolean): void {
    this.playing = playing;
    this.syncButtons();
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    this.renderer.resetCamera();
    this.syncButtons();
  }

  public setAutoCam(enabled: boolean): void {
    this.autoCam = enabled;
    this.syncButtons();
  }

  public setPerspective(perspective: FogPerspective, seatId?: SeatId | null): void {
    this.perspective = perspective;
    if (seatId !== undefined && seatId !== null) {
      this.selectedSeat = seatId;
    }
    this.syncButtons();
  }

  public setSelectedSeat(seatId: SeatId): void {
    this.selectedSeat = seatId;
    this.syncButtons();
  }

  public setDrawer(open: boolean, tab?: DrawerTab): void {
    this.drawerOpen = open;
    if (tab) this.drawerTab = tab;
    this.ui.setDrawerVisible(this.drawerOpen, this.drawerTab);
  }

  public setOverlay(key: keyof ViewerOverlays, value: boolean): void {
    this.overlays[key] = value;
    this.syncButtons();
  }

  public resetCamera(): void {
    this.renderer.resetCamera();
  }

  public getState(): ViewerRuntimeState {
    const frames = this.replay?.record.frames ?? [];
    const idx = Math.max(0, Math.min(Math.max(0, frames.length - 1), Math.floor(this.frameFloat)));
    const beat = frames[idx]?.beat ?? 0;
    return {
      loaded: this.replay !== null,
      replayId: this.replay?.id ?? '',
      label: this.replay?.label ?? '',
      beat,
      frameIdx: idx,
      frameCount: frames.length,
      maxBeats: this.replay?.record.config.maxBeats ?? 55,
      playing: this.playing,
      speed: SPEEDS[this.speedIdx]!,
      cameraMode: this.cameraMode,
      autoCam: this.autoCam,
      perspective: this.perspective,
      selectedSeat: this.selectedSeat,
      drawerOpen: this.drawerOpen,
      drawerTab: this.drawerTab,
      overlays: { ...this.overlays },
      isLive: this.replay?.isLive ?? false,
      bestActionBeat: this.replay?.bestActionBeat ?? 0,
      slowMoFocusBeats: this.replay?.slowMoFocusBeats ?? [],
    };
  }

  private syncButtons(): void {
    const iconPlay = document.getElementById('icon-play')!;
    const iconPause = document.getElementById('icon-pause')!;
    iconPlay.style.display = this.playing ? 'none' : 'block';
    iconPause.style.display = this.playing ? 'block' : 'none';

    document.getElementById('btn-speed')!.textContent = `${SPEEDS[this.speedIdx]}×`;
    document.getElementById('btn-cam-3d')!.classList.toggle('is-active', this.cameraMode === 'broadcast3d');
    document.getElementById('btn-cam-2d')!.classList.toggle('is-active', this.cameraMode === 'tactical2d');
    document.getElementById('btn-autocam')!.classList.toggle('is-active', this.autoCam);

    const fogMap: Record<FogPerspective, string> = {
      all: 'btn-fog-all',
      red: 'btn-fog-red',
      blue: 'btn-fog-blue',
      green: 'btn-fog-green',
      yellow: 'btn-fog-yellow',
      seat: 'btn-fog-seat',
    };
    (Object.keys(fogMap) as FogPerspective[]).forEach((k) => {
      document.getElementById(fogMap[k])!.classList.toggle('is-active', this.perspective === k);
    });

    document.getElementById('btn-ov-comms')!.classList.toggle('is-active', this.overlays.comms);
    document.getElementById('btn-ov-grid')!.classList.toggle('is-active', this.overlays.gridCoords);
    this.ui.setDrawerVisible(this.drawerOpen, this.drawerTab);
  }

  private bindControls(): void {
    document.getElementById('btn-play')!.onclick = () => {
      if (!this.replay) return;
      const maxIdx = Math.max(0, this.replay.record.frames.length - 1);
      if (!this.playing && this.frameFloat >= maxIdx - 0.01) {
        this.frameFloat = 0;
      }
      this.setPlaying(!this.playing);
    };

    document.getElementById('btn-prev')!.onclick = () => {
      this.setPlaying(false);
      this.setBeat(Math.floor(this.frameFloat) - 1);
    };

    document.getElementById('btn-next')!.onclick = () => {
      this.setPlaying(false);
      this.setBeat(Math.floor(this.frameFloat) + 1);
    };

    document.getElementById('btn-speed')!.onclick = () => {
      this.speedIdx = (this.speedIdx + 1) % SPEEDS.length;
      this.syncButtons();
    };

    document.getElementById('btn-reset-cam')!.onclick = () => this.resetCamera();
    document.getElementById('btn-cam-3d')!.onclick = () => this.setCameraMode('broadcast3d');
    document.getElementById('btn-cam-2d')!.onclick = () => this.setCameraMode('tactical2d');
    document.getElementById('btn-autocam')!.onclick = () => this.setAutoCam(!this.autoCam);

    document.getElementById('btn-fog-all')!.onclick = () => this.setPerspective('all');
    document.getElementById('btn-fog-red')!.onclick = () => this.setPerspective('red');
    document.getElementById('btn-fog-blue')!.onclick = () => this.setPerspective('blue');
    document.getElementById('btn-fog-green')!.onclick = () => this.setPerspective('green');
    document.getElementById('btn-fog-yellow')!.onclick = () => this.setPerspective('yellow');
    document.getElementById('btn-fog-seat')!.onclick = () => this.setPerspective('seat');

    document.getElementById('btn-ov-comms')!.onclick = () =>
      this.setOverlay('comms', !this.overlays.comms);
    document.getElementById('btn-ov-grid')!.onclick = () =>
      this.setOverlay('gridCoords', !this.overlays.gridCoords);

    document.getElementById('btn-drawer')!.onclick = () =>
      this.setDrawer(!this.drawerOpen, this.drawerTab);
    document.getElementById('btn-close-drawer')!.onclick = () => this.setDrawer(false);
    document.getElementById('headline-pill')!.onclick = () => this.setDrawer(true, 'feed');

    document.getElementById('tab-feed')!.onclick = () => this.setDrawer(true, 'feed');
    document.getElementById('tab-stats')!.onclick = () => this.setDrawer(true, 'stats');
    document.getElementById('tab-player')!.onclick = () => this.setDrawer(true, 'player');

    const scrubber = document.getElementById('scrubber') as HTMLInputElement;
    scrubber.oninput = () => {
      this.setPlaying(false);
      this.setBeat(Number(scrubber.value));
    };

    // File upload
    const fileInput = document.getElementById('replay-file-input') as HTMLInputElement;
    fileInput.onchange = async () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      try {
        const loaded = await loadReplayFromFile(f);
        this.applyLoadedReplay(loaded, true);
      } catch (err) {
        console.error('Replay upload failed:', err);
      }
      fileInput.value = '';
    };

    // Drag-and-drop replay file
    const dropOverlay = document.getElementById('drop-overlay')!;
    window.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropOverlay.hidden = false;
    });
    window.addEventListener('dragleave', (e) => {
      if (e.relatedTarget === null) dropOverlay.hidden = true;
    });
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      dropOverlay.hidden = true;
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      try {
        const loaded = await loadReplayFromFile(f);
        this.applyLoadedReplay(loaded, true);
      } catch (err) {
        console.error('Replay drop failed:', err);
      }
    });

    // Canvas pan, zoom, double-click reset, click-to-select player
    this.canvas.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.dragMoved = false;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      if (Math.hypot(dx, dy) > 3) this.dragMoved = true;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.renderer.panBy(dx, dy);
    });
    this.canvas.addEventListener('pointerup', (e) => {
      const wasClick = this.dragging && !this.dragMoved;
      this.dragging = false;
      if (wasClick) {
        const hit = this.renderer.hitTestPlayer(e.clientX, e.clientY);
        if (hit !== null) {
          this.selectedSeat = hit;
          this.setDrawer(true, 'player');
          this.syncButtons();
        }
      }
    });
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.09 : 0.92;
        this.renderer.zoomBy(factor);
      },
      { passive: false },
    );
    this.canvas.addEventListener('dblclick', () => this.resetCamera());

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        this.setPlaying(!this.playing);
      } else if (e.code === 'ArrowLeft') {
        this.setPlaying(false);
        this.setBeat(Math.floor(this.frameFloat) - 1);
      } else if (e.code === 'ArrowRight') {
        this.setPlaying(false);
        this.setBeat(Math.floor(this.frameFloat) + 1);
      } else if (e.key === '1') {
        this.setCameraMode('broadcast3d');
      } else if (e.key === '2') {
        this.setCameraMode('tactical2d');
      } else if (e.key.toLowerCase() === 'c') {
        this.setAutoCam(!this.autoCam);
      } else if (e.key.toLowerCase() === 'd') {
        this.setDrawer(!this.drawerOpen, this.drawerTab);
      } else if (e.key.toLowerCase() === 'r') {
        this.resetCamera();
      } else if (e.key === 'Escape') {
        this.setDrawer(false);
      }
    });
  }

  private exposeGlobalHandle(): void {
    const handle: SkySiegeViewerHandle = {
      getState: () => this.getState(),
      setBeat: (b) => this.setBeat(b),
      setPlaying: (p) => this.setPlaying(p),
      setCameraMode: (m) => this.setCameraMode(m),
      setAutoCam: (a) => this.setAutoCam(a),
      setPerspective: (p, s) => this.setPerspective(p, s),
      setSelectedSeat: (s) => this.setSelectedSeat(s),
      setDrawer: (open, tab) => this.setDrawer(open, tab),
      setOverlay: (k, v) => this.setOverlay(k, v),
      loadBuiltin: (id) => this.loadBuiltin(id),
      loadRecord: (rec, lbl, id) => this.loadRecord(rec, lbl, id),
      resetCamera: () => this.resetCamera(),
    };
    window.__skySiegeViewer = handle;
  }

  private startAnimationLoop(): void {
    const step = (nowMs: number) => {
      const dt = Math.min(0.08, (nowMs - this.lastRafMs) / 1000);
      this.lastRafMs = nowMs;

      if (this.replay && this.replay.record.frames.length > 0) {
        const maxIdx = this.replay.record.frames.length - 1;
        if (this.playing) {
          this.frameFloat += dt * BASE_BEATS_PER_SEC * SPEEDS[this.speedIdx]!;
          if (this.frameFloat >= maxIdx) {
            this.frameFloat = maxIdx;
            if (!this.replay.isLive) {
              this.playing = false;
              this.syncButtons();
            }
          }
        }

        const timeSec = nowMs / 1000 - this.startSec;
        this.renderer.render({
          replay: this.replay,
          frameFloat: this.frameFloat,
          timeSec,
          cameraMode: this.cameraMode,
          autoCam: this.autoCam,
          perspective: this.perspective,
          selectedSeat: this.selectedSeat,
          overlays: this.overlays,
        });

        const activeIdx = Math.min(
          maxIdx,
          this.frameFloat - Math.floor(this.frameFloat) > 0.02
            ? Math.floor(this.frameFloat) + 1
            : Math.floor(this.frameFloat),
        );
        this.ui.update(
          this.replay,
          activeIdx,
          this.overlays.comms,
          this.drawerOpen,
          this.drawerTab,
          this.selectedSeat,
        );
      }

      window.requestAnimationFrame(step);
    };

    window.requestAnimationFrame(step);
  }
}

new SkySiegeViewerApp();
