import './styles.css';
import { Camera, TILE_SIZE } from './camera';
import { createEmbeddedDemoTrace } from './demo-trace';
import { RANGER_IDENTITIES } from './palette';
import { WatershedRenderer } from './renderer';
import { parseJsonlTrace } from './trace-loader';
import type { AgentId, LoadedTrace, SelectedEntity } from './types';

interface BundledReplayOption {
  id: string;
  label: string;
  url?: string;
}

const BUNDLED_REPLAYS: BundledReplayOption[] = [
  { id: 'demo', label: 'Embedded Showcase · 5-Ranger Expedition (Seed 42)' },
];

const SPEEDS = [1, 2, 4] as const;
const BASE_TICKS_PER_SEC = 3.5;

class WatershedApp {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private renderer = new WatershedRenderer();
  private camera = new Camera(48, 48);

  private trace: LoadedTrace;
  private frameIndex = 0;
  private subTickAlpha = 0;
  private playing = true;
  private speedIdx = 0;

  private fullValleyPeek = false;
  private selected: SelectedEntity | null = null;
  private hovered: SelectedEntity | null = null;
  private followAgent: AgentId | null = null;
  private personalFogAgent: AgentId | null = null;

  // Pointer drag state
  private isDragging = false;
  private dragMoved = false;
  private lastPtrX = 0;
  private lastPtrY = 0;

  // DOM refs (strictly minimal HUD + hidden drawers)
  private hudClock = el<HTMLDivElement>('hud-clock');
  private hudGoalFill = el<HTMLDivElement>('hud-goal-fill');
  private hudGoalText = el<HTMLSpanElement>('hud-goal-text');
  private btnPlay = el<HTMLButtonElement>('btn-play');
  private iconPlay = el<SVGSVGElement>('icon-play');
  private iconPause = el<SVGSVGElement>('icon-pause');
  private btnSpeed = el<HTMLButtonElement>('btn-speed');
  private btnFog = el<HTMLButtonElement>('btn-fog');
  private btnDetails = el<HTMLButtonElement>('btn-details');

  private storyBtn = el<HTMLButtonElement>('story-caption-btn');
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

  private detailsSheet = el<HTMLElement>('details-sheet');
  private detailsSubtitle = el<HTMLDivElement>('details-subtitle');
  private btnCloseDetails = el<HTMLButtonElement>('btn-close-details');
  private replaySelect = el<HTMLSelectElement>('replay-select');
  private traceFileInput = el<HTMLInputElement>('trace-file-input');
  private btnResetView = el<HTMLButtonElement>('btn-reset-view');
  private diagnosticsList = el<HTMLDivElement>('diagnostics-list');

  private hoverWhisper = el<HTMLDivElement>('hover-whisper');
  private dropOverlay = el<HTMLDivElement>('drop-overlay');

  private lastTimestamp = 0;
  private elapsedSec = 0;
  private lastInspectorRenderKey = '';

  constructor() {
    this.canvas = el<HTMLCanvasElement>('watershed-canvas');
    this.ctx = this.canvas.getContext('2d')!;
    this.trace = createEmbeddedDemoTrace();

    this.populateReplaySelect();
    this.bindEvents();
    this.handleResize();
    this.loadTrace(this.trace, true);
    this.setPlaying(true);
    this.checkInitialUrlTrace();

    // Expose tiny test hook for Playwright camera & state verification
    (window as unknown as Record<string, unknown>).__watershedViewer = {
      setTick: (t: number) => this.seekFrame(t),
      setPlaying: (p: boolean) => this.setPlaying(p),
      setZoom: (z: number) => {
        this.camera.targetZoom = z;
        this.camera.zoom = z;
      },
      focusTile: (tx: number, ty: number, z?: number) => this.camera.focusTile(tx, ty, z, true),
      fitValley: () => this.camera.fitValley(window.innerWidth, window.innerHeight, true),
      toggleFogPeek: (v?: boolean) => this.setFogPeek(v ?? !this.fullValleyPeek),
      selectEntity: (entity: SelectedEntity | null) => this.selectEntity(entity),
      getState: () => {
        const frame = this.trace.frames[this.frameIndex];
        const firstSync = frame?.syncHolds?.[0];
        const mainCrossing = this.trace.header.crossings.find((c) => c.width === 2) ?? this.trace.header.crossings[0];
        const focusHint = firstSync
          ? { x: firstSync.x, y: firstSync.y }
          : mainCrossing
            ? {
                x: (mainCrossing.abutments[0].x + mainCrossing.abutments[1].x) * 0.5,
                y: (mainCrossing.abutments[0].y + mainCrossing.abutments[1].y) * 0.5,
              }
            : this.trace.header.base;
        return {
          tick: frame?.tick ?? 0,
          round: frame?.round ?? 1,
          zoom: this.camera.zoom,
          playing: this.playing,
          fullValleyPeek: this.fullValleyPeek,
          selected: this.selected,
          focusHint,
        };
      },
    };

    requestAnimationFrame((ts) => this.loop(ts));
  }

  private populateReplaySelect(): void {
    this.replaySelect.innerHTML = '';
    for (const opt of BUNDLED_REPLAYS) {
      const o = document.createElement('option');
      o.value = opt.id;
      o.textContent = opt.label;
      this.replaySelect.appendChild(o);
    }
  }

  private async checkInitialUrlTrace(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const traceUrl = params.get('trace');
    if (traceUrl) {
      await this.fetchTraceUrl(traceUrl, traceUrl.split('/').pop() || 'External Trace');
      return;
    }
    // Check bundled replays manifest (zero 404s when empty; Phase 3 adds real gpt-6-luna traces here)
    try {
      const mRes = await fetch('./replays/manifest.json');
      if (mRes.ok) {
        const manifest = (await mRes.json()) as { replays?: { id: string; label: string; path: string }[] };
        const items = manifest.replays ?? [];
        if (items.length > 0) {
          for (let i = items.length - 1; i >= 0; i--) {
            const item = items[i];
            const opt = document.createElement('option');
            opt.value = `url:${item.path}`;
            opt.textContent = item.label;
            this.replaySelect.prepend(opt);
          }
          const first = items[0];
          this.replaySelect.value = `url:${first.path}`;
          await this.fetchTraceUrl(first.path, first.label, false);
        }
      }
    } catch {
      // Embedded showcase stays default cleanly
    }
  }

  private async fetchTraceUrl(url: string, fallbackName: string, addOption = true): Promise<void> {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const loaded = parseJsonlTrace(text);
      if (addOption) {
        const opt = document.createElement('option');
        opt.value = `url:${url}`;
        opt.textContent = loaded.header.meta.label || fallbackName;
        this.replaySelect.prepend(opt);
        this.replaySelect.value = opt.value;
      }
      this.loadTrace(loaded, true);
    } catch (err) {
      console.error('Failed to load trace URL:', err);
    }
  }

  private loadTrace(trace: LoadedTrace, resetCamera: boolean): void {
    this.trace = trace;
    this.camera = new Camera(trace.header.width, trace.header.height);
    this.renderer.setTrace(trace);

    this.frameIndex = 0;
    this.subTickAlpha = 0;
    this.selected = null;
    this.followAgent = null;
    this.personalFogAgent = null;
    this.inspectorDrawer.hidden = true;

    this.scrubber.min = '0';
    this.scrubber.max = String(Math.max(0, trace.frames.length - 1));
    this.scrubber.value = '0';

    if (resetCamera) {
      this.camera.fitValley(window.innerWidth, window.innerHeight, true);
    }

    this.renderMilestones();
    this.renderDetailsSheet();
    this.updateHud();
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => this.handleResize());

    this.btnPlay.addEventListener('click', () => this.setPlaying(!this.playing));
    this.btnSpeed.addEventListener('click', () => {
      this.speedIdx = (this.speedIdx + 1) % SPEEDS.length;
      this.btnSpeed.textContent = `${SPEEDS[this.speedIdx]}×`;
    });
    this.btnFog.addEventListener('click', () => this.setFogPeek(!this.fullValleyPeek));

    this.btnDetails.addEventListener('click', () => {
      const open = this.detailsSheet.hidden;
      this.detailsSheet.hidden = !open;
      this.btnDetails.setAttribute('aria-expanded', String(open));
      if (open) {
        this.inspectorDrawer.hidden = true;
      }
    });

    this.btnCloseDetails.addEventListener('click', () => {
      this.detailsSheet.hidden = true;
      this.btnDetails.setAttribute('aria-expanded', 'false');
    });

    this.btnCloseInspector.addEventListener('click', () => this.selectEntity(null));
    this.btnResetView.addEventListener('click', () => {
      this.followAgent = null;
      this.camera.fitValley(window.innerWidth, window.innerHeight);
    });

    this.scrubber.addEventListener('input', () => {
      this.setPlaying(false);
      this.seekFrame(Number(this.scrubber.value));
    });

    // Click the 1-line Story Caption to smoothly pan to that event's location!
    this.storyBtn.addEventListener('click', () => {
      const story = this.trace.storyAtFrame[this.frameIndex];
      if (story?.coord) {
        this.followAgent = null;
        this.camera.focusTile(story.coord.x, story.coord.y, Math.max(this.camera.targetZoom, 1.38));
      }
    });

    this.replaySelect.addEventListener('change', () => {
      const val = this.replaySelect.value;
      if (val === 'demo') {
        this.loadTrace(createEmbeddedDemoTrace(), true);
      } else if (val.startsWith('url:')) {
        const path = val.slice(4);
        const label = this.replaySelect.selectedOptions[0]?.textContent || path;
        void this.fetchTraceUrl(path, label, false);
      }
    });

    this.traceFileInput.addEventListener('change', async () => {
      const file = this.traceFileInput.files?.[0];
      if (!file) return;
      await this.loadTraceFile(file);
      this.traceFileInput.value = '';
    });

    // Drag & Drop .jsonl anywhere on the valley
    let dragCounter = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragCounter++;
      this.dropOverlay.hidden = false;
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', () => {
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) this.dropOverlay.hidden = true;
    });
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      dragCounter = 0;
      this.dropOverlay.hidden = true;
      const file = e.dataTransfer?.files?.[0];
      if (file) await this.loadTraceFile(file);
    });

    // Canvas Pan, Zoom, Click-to-Inspect & Quiet Hover Whisper
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0014);
        this.camera.zoomAtScreenPoint(e.clientX, e.clientY, window.innerWidth, window.innerHeight, factor);
      },
      { passive: false },
    );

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
        if (Math.hypot(dx, dy) > 3) this.dragMoved = true;
        this.lastPtrX = e.clientX;
        this.lastPtrY = e.clientY;
        this.followAgent = null;
        this.camera.panByScreenDelta(dx, dy);
        this.hoverWhisper.hidden = true;
        return;
      }

      const w = this.camera.screenToWorld(e.clientX, e.clientY, window.innerWidth, window.innerHeight);
      const hit = this.renderer.hitTest(w.x, w.y, this.frameIndex, this.camera.zoom);
      this.hovered = hit;
      this.canvas.classList.toggle('is-pointer', hit !== null);

      if (hit) {
        this.hoverWhisper.textContent = this.getWhisperLabel(hit);
        this.hoverWhisper.style.left = `${Math.min(window.innerWidth - 180, e.clientX + 14)}px`;
        this.hoverWhisper.style.top = `${Math.max(12, e.clientY - 30)}px`;
        this.hoverWhisper.hidden = false;
      } else {
        this.hoverWhisper.hidden = true;
      }
    });

    this.canvas.addEventListener('pointerup', (e) => {
      if (!this.isDragging) return;
      this.isDragging = false;
      this.canvas.classList.remove('is-dragging');
      if (!this.dragMoved) {
        const w = this.camera.screenToWorld(e.clientX, e.clientY, window.innerWidth, window.innerHeight);
        const hit = this.renderer.hitTest(w.x, w.y, this.frameIndex, this.camera.zoom);
        this.selectEntity(hit);
      }
    });

    this.canvas.addEventListener('dblclick', (e) => {
      const w = this.camera.screenToWorld(e.clientX, e.clientY, window.innerWidth, window.innerHeight);
      this.followAgent = null;
      this.camera.focusTile(w.x / TILE_SIZE - 0.5, w.y / TILE_SIZE - 0.5, Math.min(2.4, this.camera.targetZoom * 1.45));
    });

    this.canvas.addEventListener('pointerleave', () => {
      this.hovered = null;
      this.hoverWhisper.hidden = true;
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        this.setPlaying(!this.playing);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.setPlaying(false);
        this.seekFrame(this.frameIndex + (e.shiftKey ? 10 : 1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.setPlaying(false);
        this.seekFrame(this.frameIndex - (e.shiftKey ? 10 : 1));
      } else if (e.key === '1' || e.key === '2' || e.key === '3') {
        this.speedIdx = Number(e.key) - 1;
        this.btnSpeed.textContent = `${SPEEDS[this.speedIdx]}×`;
      } else if (e.key === 'r' || e.key === 'R') {
        this.followAgent = null;
        this.camera.fitValley(window.innerWidth, window.innerHeight);
      } else if (e.key === 'v' || e.key === 'V') {
        this.setFogPeek(!this.fullValleyPeek);
      } else if (e.key === 'f' || e.key === 'F') {
        if (this.selected?.kind === 'agent') {
          this.followAgent = this.followAgent === this.selected.id ? null : this.selected.id;
          this.renderInspector(true);
        }
      } else if (e.key === 'Escape') {
        this.selectEntity(null);
        this.detailsSheet.hidden = true;
        this.btnDetails.setAttribute('aria-expanded', 'false');
      }
    });
  }

  private async loadTraceFile(file: File): Promise<void> {
    try {
      const text = await file.text();
      const loaded = parseJsonlTrace(text);
      const opt = document.createElement('option');
      opt.value = `file:${Date.now()}`;
      opt.textContent = loaded.header.meta.label || file.name;
      this.replaySelect.prepend(opt);
      this.replaySelect.value = opt.value;
      this.loadTrace(loaded, true);
    } catch (err) {
      alert(`Could not load WATERSHED trace: ${(err as Error).message}`);
    }
  }

  private handleResize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private setPlaying(playing: boolean): void {
    this.playing = playing;
    this.iconPlay.style.display = playing ? 'none' : 'block';
    this.iconPause.style.display = playing ? 'block' : 'none';
    if (playing && this.frameIndex >= this.trace.frames.length - 1) {
      this.frameIndex = 0;
      this.subTickAlpha = 0;
    }
  }

  private setFogPeek(peek: boolean): void {
    this.fullValleyPeek = peek;
    this.btnFog.setAttribute('aria-pressed', String(peek));
  }

  private seekFrame(idx: number): void {
    const clamped = Math.max(0, Math.min(this.trace.frames.length - 1, Math.round(idx)));
    this.frameIndex = clamped;
    this.subTickAlpha = 0;
    this.scrubber.value = String(clamped);
    this.updateHud();
    if (this.selected) this.renderInspector(false);
  }

  private selectEntity(entity: SelectedEntity | null): void {
    this.selected = entity;
    if (!entity) {
      this.inspectorDrawer.hidden = true;
      this.followAgent = null;
      this.personalFogAgent = null;
      return;
    }
    this.detailsSheet.hidden = true;
    this.btnDetails.setAttribute('aria-expanded', 'false');
    this.inspectorDrawer.hidden = false;
    if (entity.kind !== 'agent') {
      this.followAgent = null;
      this.personalFogAgent = null;
    }
    this.renderInspector(true);
  }

  private getWhisperLabel(entity: SelectedEntity): string {
    const frame = this.trace.frames[this.frameIndex];
    if (entity.kind === 'agent') {
      const a = frame.agents.find((x) => x.id === entity.id);
      const name = RANGER_IDENTITIES[entity.id].name;
      return a ? `${name} · ${a.actionState.replace('_', ' ')}` : name;
    }
    if (entity.kind === 'beacon') {
      const bDef = this.trace.header.beacons.find((x) => x.id === entity.id);
      const bSt = frame.beacons.find((x) => x.id === entity.id);
      return `Beacon ${entity.id} (T${bDef?.tier ?? 2}) · ${bSt?.state.replace('_', ' ') ?? 'dormant'}`;
    }
    if (entity.kind === 'relay') {
      const r = frame.relays.find((x) => x.id === entity.id);
      return r?.jammed ? `Relay ${entity.id} · JAMMED` : `Relay ${entity.id} (${r?.onRidge ? 'Ridge R=12' : 'Lowland R=8'})`;
    }
    if (entity.kind === 'depot') {
      const d = frame.depots.find((x) => x.id === entity.id);
      return `Field Depot ${entity.id} · ${d?.stock ?? 0}/6 Kits`;
    }
    if (entity.kind === 'crossing') {
      const br = frame.bridges.find((x) => x.crossingId === entity.id);
      const cr = this.trace.header.crossings.find((x) => x.id === entity.id);
      const label = cr?.width === 2 ? 'Main Crossing' : 'Ford';
      const st = br?.washedOut ? 'Washed Out' : br?.braced ? 'Braced Bridge' : br?.built ? 'Built' : 'Unbridged';
      return `${label} ${entity.id} · ${st}`;
    }
    if (entity.kind === 'cache') {
      const c = frame.caches.find((x) => x.id === entity.id);
      return `Frontier Cache ${entity.id} · ${c?.stock ?? 0}/4 Kits`;
    }
    if (entity.kind === 'overlook') {
      return `Ridge Overlook ${entity.id} (R=12 site)`;
    }
    return 'Base Camp · Valley Mesh Root (R=10)';
  }

  private renderMilestones(): void {
    this.milestoneTrack.innerHTML = '';
    const maxIdx = Math.max(1, this.trace.frames.length - 1);
    for (const m of this.trace.milestones) {
      const dot = document.createElement('span');
      dot.className = `milestone-dot kind-${m.kind}`;
      dot.style.left = `${(m.tick / maxIdx) * 100}%`;
      this.milestoneTrack.appendChild(dot);
    }
  }

  private updateHud(): void {
    const frame = this.trace.frames[this.frameIndex];
    const maxTick = this.trace.frames[this.trace.frames.length - 1]?.tick ?? 200;
    this.hudClock.textContent = `R${String(frame.round).padStart(2, '0')} · T${String(frame.tick).padStart(3, '0')}/${maxTick}`;

    const totalBeacons = this.trace.header.beacons.length || 12;
    const pct = Math.min(100, Math.round((frame.onlineBeacons / totalBeacons) * 100));
    this.hudGoalFill.style.width = `${pct}%`;
    this.hudGoalText.textContent = `${frame.onlineBeacons}/${totalBeacons} · ${Math.round(frame.orsPct)}%`;

    const story = this.trace.storyAtFrame[this.frameIndex];
    if (story) {
      this.storyText.textContent = story.caption;
      const k = story.kind.toLowerCase();
      this.storyDot.className =
        'story-dot ' +
        (k.includes('storm') || k.includes('surge') || k.includes('washout')
          ? 'kind-hazard'
          : k.includes('relay') || k.includes('merge')
            ? 'kind-relay'
            : k.includes('bridge')
              ? 'kind-bridge'
              : '');
    }
  }

  private renderDetailsSheet(): void {
    const { header, summary } = this.trace;
    this.detailsSubtitle.textContent = `Seed ${header.seed} · ${header.meta.condition}${header.meta.model ? ` · ${header.meta.model}` : ''}`;

    const diag = summary?.diagnostics;
    const rows: [string, number, string][] = diag
      ? [
          [
            'Cartography Efficiency',
            Math.min(1, diag.cartographyEfficiency / 4),
            `${diag.cartographyEfficiency.toFixed(2)} tiles/t`,
          ],
          [
            'Role Specialization (JSD)',
            Math.min(1, diag.roleSpecialization),
            `${Math.round(diag.roleSpecialization * 100)}%`,
          ],
          [
            'Sync-Action Efficiency',
            Math.min(1, diag.syncEfficiency),
            `${Math.round(diag.syncEfficiency * 100)}%`,
          ],
          [
            'Radio Mesh Uptime',
            Math.min(1, diag.meshUptime),
            `${Math.round(diag.meshUptime * 100)}%`,
          ],
          [
            'Relay Leverage',
            Math.min(1, diag.relayLeverage / 2),
            `${diag.relayLeverage.toFixed(2)} bcn/rly`,
          ],
          [
            'Cross-Agent Infra ROI',
            Math.min(1, diag.crossAgentInfraROI / 80),
            `${Math.round(diag.crossAgentInfraROI)} MP`,
          ],
          [
            'Hazard Resilience',
            Math.min(1, diag.hazardResilience),
            `${Math.round(diag.hazardResilience * 100)}%`,
          ],
        ]
      : [];

    if (rows.length === 0) {
      this.diagnosticsList.innerHTML = `<div class="note-box">No summary diagnostics in this trace.</div>`;
      return;
    }

    this.diagnosticsList.innerHTML = rows
      .map(
        ([label, frac, val]) => `
        <div class="diag-item">
          <div class="diag-head">
            <span>${escapeHtml(label)}</span>
            <span class="mono">${escapeHtml(val)}</span>
          </div>
          <div class="diag-bar"><div class="diag-fill" style="width:${Math.round(frac * 100)}%"></div></div>
        </div>`,
      )
      .join('');
  }

  private renderInspector(force: boolean): void {
    if (!this.selected || this.inspectorDrawer.hidden) return;
    const frame = this.trace.frames[this.frameIndex];
    const key = `${this.selected.kind}:${this.selected.id}:${this.frameIndex}:${this.followAgent}:${this.personalFogAgent}`;
    if (!force && key === this.lastInspectorRenderKey) return;
    this.lastInspectorRenderKey = key;

    if (this.selected.kind === 'agent') {
      const a = frame.agents.find((x) => x.id === this.selected!.id);
      if (!a) return;
      const ident = RANGER_IDENTITIES[a.id];
      this.inspectorBadge.style.background = ident.color;
      this.inspectorTitle.textContent = ident.name;
      this.inspectorSub.textContent = `Ranger · Tile (${a.x}, ${a.y}) · Round ${frame.round}`;

      const radioChipClass =
        a.radioStatus === 'BASE_MESH' ? 'teal' : a.radioStatus === 'LOCAL_WALKIE' ? 'gold' : 'amber';

      const roundDecs = this.trace.decisionsByRound.get(frame.round) ?? [];
      const dec = roundDecs.find((d) => d.agentId === a.id);

      const recentRadio = this.trace.radioLog
        .filter((m) => m.tick <= frame.tick && (m.fromAgent === a.id || m.toAgents.includes(a.id)))
        .slice(-4)
        .reverse();

      const supplyPips = [0, 1]
        .map((i) => `<span class="crate-pip ${i < a.supply ? '' : 'empty'}"></span>`)
        .join('');

      this.inspectorBody.innerHTML = `
        <div class="status-row">
          <span class="chip ${radioChipClass}">${escapeHtml(a.radioStatus.replace('_', ' '))}</span>
          <span class="chip">${escapeHtml(a.actionState.replace('_', ' '))}</span>
          <span class="crate-pips" title="Carried Supply Kits">${supplyPips}</span>
        </div>

        <div class="action-row">
          <button id="btn-follow-ranger" class="ghost-btn ${this.followAgent === a.id ? 'active' : ''}" type="button">
            ${this.followAgent === a.id ? 'Following (F)' : 'Follow (F)'}
          </button>
          <button id="btn-personal-fog" class="ghost-btn ${this.personalFogAgent === a.id ? 'active' : ''}" type="button">
            ${this.personalFogAgent === a.id ? 'Personal Map: ON' : 'Personal Map'}
          </button>
        </div>

        <section class="sheet-section">
          <div class="section-label">ROUND ${frame.round} PLAN</div>
          <div class="plan-steps">
            ${
              dec && dec.plan.length > 0
                ? dec.plan
                    .map(
                      (step, idx) =>
                        `<div class="plan-step"><span class="plan-num">${idx + 1}</span><span>${escapeHtml(step.verb)}${step.target !== undefined ? ` → ${escapeHtml(formatTarget(step.target))}` : ''}</span></div>`,
                    )
                    .join('')
                : `<div class="plan-step"><span class="plan-num">1</span><span>${escapeHtml(a.intentVerb)}</span></div>`
            }
          </div>
        </section>

        ${
          dec?.reasoningSummary
            ? `<section class="sheet-section">
                <div class="section-label">RANGER FIELD NOTE</div>
                <div class="note-box">${escapeHtml(dec.reasoningSummary)}</div>
              </section>`
            : ''
        }

        <section class="sheet-section">
          <div class="section-label">RECENT RADIO</div>
          <div class="radio-feed">
            ${
              recentRadio.length > 0
                ? recentRadio
                    .map(
                      (m) => `
                      <div class="radio-msg">
                        <div class="radio-meta">T${String(m.tick).padStart(3, '0')} · ${escapeHtml(capitalize(m.fromAgent))} → ${escapeHtml(m.toAgents.map(capitalize).join(', '))}</div>
                        <div>${escapeHtml(m.text)}</div>
                      </div>`,
                    )
                    .join('')
                : `<div class="note-box">No radio transmissions logged yet.</div>`
            }
          </div>
        </section>
      `;

      document.getElementById('btn-follow-ranger')?.addEventListener('click', () => {
        this.followAgent = this.followAgent === a.id ? null : a.id;
        this.renderInspector(true);
      });
      document.getElementById('btn-personal-fog')?.addEventListener('click', () => {
        this.personalFogAgent = this.personalFogAgent === a.id ? null : a.id;
        this.renderInspector(true);
      });
      return;
    }

    if (this.selected.kind === 'beacon') {
      const bDef = this.trace.header.beacons.find((x) => x.id === this.selected!.id);
      const bSt = frame.beacons.find((x) => x.id === this.selected!.id);
      if (!bDef || !bSt) return;
      const tierLabel = bDef.tier === 3 ? 'Tier-3 Summit Observatory (+4/t · +450)' : bDef.tier === 2 ? 'Tier-2 Valley Beacon (+2/t · +200)' : 'Tier-1 Foothill Cairn (+1/t · +80)';
      this.inspectorBadge.style.background = bSt.state === 'online' ? '#FFB830' : bSt.state === 'calibrated_offline' ? '#F0A53A' : '#4B555B';
      this.inspectorTitle.textContent = `Beacon ${bDef.id}`;
      this.inspectorSub.textContent = `${tierLabel}`;
      this.inspectorBody.innerHTML = `
        <div class="status-row">
          <span class="chip ${bSt.state === 'online' ? 'gold' : bSt.state === 'submerged' ? 'coral' : 'amber'}">${escapeHtml(bSt.state.replace('_', ' ').toUpperCase())}</span>
          <span class="chip">Progress ${bSt.progress}/${bSt.maxProgress}</span>
        </div>
        <div class="note-box">
          ${bDef.tier >= 2 ? 'Requires 2 co-located Rangers on twin anchor pads.' : 'Solo-calibratable Foothill Beacon.'}
          ${bDef.basinWave > 0 ? ` Located in Surge Wave #${bDef.basinWave} Floodplain — raises waterproof pilings once calibrated.` : ''}
        </div>
      `;
      return;
    }

    if (this.selected.kind === 'relay') {
      const r = frame.relays.find((x) => x.id === this.selected!.id);
      if (!r) return;
      this.inspectorBadge.style.background = r.jammed ? '#E89B2D' : '#18A999';
      this.inspectorTitle.textContent = `Relay Tower ${r.id}`;
      this.inspectorSub.textContent = `${r.onRidge ? 'Highland Ridge Relay (Range 12)' : 'Lowland Tripod Relay (Range 8)'}`;
      this.inspectorBody.innerHTML = `
        <div class="status-row">
          <span class="chip ${r.jammed ? 'coral' : 'teal'}">${r.jammed ? 'JAMMED (2t Repair)' : r.built ? 'ONLINE' : `BUILDING ${r.progress}/3`}</span>
          <span class="chip">Tile (${r.x}, ${r.y})</span>
        </div>
        <div class="note-box">
          Extends Base Camp's connected Radio Mesh and grants permanent 5-tile active vision around the mast.
        </div>
      `;
      return;
    }

    if (this.selected.kind === 'depot') {
      const d = frame.depots.find((x) => x.id === this.selected!.id);
      if (!d) return;
      this.inspectorBadge.style.background = '#8D5B34';
      this.inspectorTitle.textContent = `Field Depot ${d.id}`;
      this.inspectorSub.textContent = `Frontier Logistics Buffer · Tile (${d.x}, ${d.y})`;
      const pips = Array.from({ length: 6 }, (_, i) => `<span class="crate-pip ${i < d.stock ? '' : 'empty'}"></span>`).join('');
      this.inspectorBody.innerHTML = `
        <div class="status-row">
          <span class="chip">${d.stock} / 6 Supply Kits</span>
          <span class="crate-pips">${pips}</span>
        </div>
        <div class="note-box">
          Enables asynchronous Base → Depot → Frontier hauler pipelines. Participating Rangers on adjacent tiles draw Supply automatically on completion.
        </div>
      `;
      return;
    }

    if (this.selected.kind === 'crossing') {
      const cr = this.trace.header.crossings.find((x) => x.id === this.selected!.id);
      const br = frame.bridges.find((x) => x.crossingId === this.selected!.id);
      if (!cr || !br) return;
      this.inspectorBadge.style.background = br.braced ? '#43535A' : '#9E5D35';
      this.inspectorTitle.textContent = `${cr.width === 2 ? 'Main River Crossing' : 'River Ford'} ${cr.id}`;
      this.inspectorSub.textContent = cr.width === 2 ? '2-Agent Sync · 3 Supply · 4 Ticks' : '1-Agent Ford · 2 Supply · 3 Ticks';
      this.inspectorBody.innerHTML = `
        <div class="status-row">
          <span class="chip ${br.washedOut ? 'coral' : br.braced ? 'teal' : br.built ? 'gold' : ''}">
            ${br.washedOut ? 'WASHED OUT' : br.braced ? 'BRACED (STORM-PROOF)' : br.built ? 'BUILT (UNBRACED)' : `PROGRESS ${br.progress}/${br.maxProgress}`}
          </span>
        </div>
        <div class="note-box">
          Permanent 1 MP river span surviving Meltwater Surges. Running 3-tick repair bolts dark steel trusses for permanent Storm Squall immunity.
        </div>
      `;
      return;
    }

    if (this.selected.kind === 'cache') {
      const cDef = this.trace.header.caches.find((x) => x.id === this.selected!.id);
      const cSt = frame.caches.find((x) => x.id === this.selected!.id);
      if (!cDef || !cSt) return;
      this.inspectorBadge.style.background = '#D8A84E';
      this.inspectorTitle.textContent = `Frontier Supply Cache ${cDef.id}`;
      this.inspectorSub.textContent = `Finite Field Cache · Tile (${cDef.x}, ${cDef.y})`;
      const pips = Array.from({ length: 4 }, (_, i) => `<span class="crate-pip ${i < cSt.stock ? '' : 'empty'}"></span>`).join('');
      this.inspectorBody.innerHTML = `
        <div class="status-row">
          <span class="chip">${cSt.stock} / 4 Kits Remaining</span>
          <span class="crate-pips">${pips}</span>
        </div>
      `;
      return;
    }

    if (this.selected.kind === 'overlook') {
      const ov = this.trace.header.overlooks.find((x) => x.id === this.selected!.id);
      if (!ov) return;
      this.inspectorBadge.style.background = '#D6B892';
      this.inspectorTitle.textContent = `Ridge Overlook ${ov.id}`;
      this.inspectorSub.textContent = `Highland Survey Cairn · Tile (${ov.x}, ${ov.y})`;
      this.inspectorBody.innerHTML = `<div class="note-box">High-elevation vantage granting +3 Ranger vision (R=8) and +50% Relay Tower reach (R=12).</div>`;
      return;
    }

    // Base Camp
    this.inspectorBadge.style.background = '#7C482B';
    this.inspectorTitle.textContent = 'Base Camp';
    this.inspectorSub.textContent = `Expedition HQ · Tile (${this.trace.header.base.x}, ${this.trace.header.base.y})`;
    this.inspectorBody.innerHTML = `<div class="note-box">Unlimited Supply Kits and Root Node of the Valley Radio Mesh (Range 10). All calibrated Beacons must connect back here to score.</div>`;
  }

  private loop(ts: number): void {
    const dt = this.lastTimestamp === 0 ? 0.016 : Math.min(0.08, (ts - this.lastTimestamp) / 1000);
    this.lastTimestamp = ts;
    this.elapsedSec += dt;

    if (this.playing && this.trace.frames.length > 1) {
      const ticksPerSec = BASE_TICKS_PER_SEC * SPEEDS[this.speedIdx];
      this.subTickAlpha += dt * ticksPerSec;
      while (this.subTickAlpha >= 1) {
        this.subTickAlpha -= 1;
        if (this.frameIndex < this.trace.frames.length - 1) {
          this.frameIndex++;
          this.scrubber.value = String(this.frameIndex);
          this.updateHud();
          if (this.selected) this.renderInspector(false);
        } else {
          this.subTickAlpha = 0;
          this.setPlaying(false);
          break;
        }
      }
    }

    if (this.followAgent) {
      const pos = this.renderer.getEntityWorldPos({ kind: 'agent', id: this.followAgent }, this.frameIndex);
      if (pos) {
        this.camera.targetX = pos.x;
        this.camera.targetY = pos.y;
      }
    }

    this.camera.update(dt);

    this.renderer.render(this.ctx, window.innerWidth, window.innerHeight, this.camera, {
      frameIndex: this.frameIndex,
      subTickAlpha: this.subTickAlpha,
      timeSec: this.elapsedSec,
      fullValleyPeek: this.fullValleyPeek,
      selected: this.selected,
      hovered: this.hovered,
      personalFogAgent: this.personalFogAgent,
    });

    requestAnimationFrame((nextTs) => this.loop(nextTs));
  }
}

function el<T extends HTMLElement | SVGElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing DOM element #${id}`);
  return node as unknown as T;
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

function formatTarget(t: unknown): string {
  if (typeof t === 'string') return t;
  if (Array.isArray(t) && t.length === 2) return `[${t[0]}, ${t[1]}]`;
  if (t && typeof t === 'object' && 'x' in t && 'y' in t) {
    const c = t as { x: number; y: number };
    return `[${c.x}, ${c.y}]`;
  }
  return String(t ?? '');
}

function escapeHtml(raw: unknown): string {
  const s = String(raw ?? '');
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

new WatershedApp();
