import './styles.css';
import { GridCanvasRenderer, type OverlayOptions } from './canvasRenderer';
import { SAMPLE_SESSIONS } from './sampleTrace';
import { applyGamePalette } from './theme';
import { drawFrequencySparkline, drawPriceSparkline } from './sparklines';
import { parseGridWorksJsonl } from './traceAdapter';
import type { CommMessage, OperatorMeta, ReplaySession, SelectedEntity } from './types';

type InspectorTab = 'comms' | 'market' | 'operators';
type CommsFilter = 'all' | 'public' | 'dm' | 'notes';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

class GridWorksViewerApp {
  private root: HTMLElement;
  private sessions: ReplaySession[] = [...SAMPLE_SESSIONS];
  private session: ReplaySession = SAMPLE_SESSIONS[0];

  // Playback state
  private frameIdx = 32; // Start right in the middle of the dramatic crisis window!
  private playing = false;
  private speed = 1; // 1x, 4x, 16x
  private loop = true;
  private lastRafMs = 0;
  private tickAccumulatorMs = 0;

  // UI state
  private activeTab: InspectorTab = 'comms';
  private commsFilter: CommsFilter = 'all';
  private operatorFilter: string | 'all' = 'all';
  private selected: SelectedEntity = null;
  private overlays: OverlayOptions = {
    showWeather: true,
    showRoads: true,
    showLabels: true,
    showTerritories: true,
    showBubbles: true
  };

  private renderer!: GridCanvasRenderer;
  private isDraggingCanvas = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragOriginPanX = 0;
  private dragOriginPanY = 0;
  private didMoveDuringDrag = false;
  private isScrubbing = false;

  // DOM refs
  private els!: {
    modePill: HTMLElement;
    seedPill: HTMLElement;
    tickVal: HTMLElement;
    windowVal: HTMLElement;
    freqVal: HTMLElement;
    stabilityBadge: HTMLElement;
    genLoadVal: HTMLElement;
    hudConserved: HTMLElement;
    sampleSelect: HTMLSelectElement;
    fileInput: HTMLInputElement;
    canvas: HTMLCanvasElement;
    freqSpark: HTMLCanvasElement;
    freqSparkReadout: HTMLElement;
    priceSpark: HTMLCanvasElement;
    priceSparkReadout: HTMLElement;
    entityCard: HTMLElement;
    tooltip: HTMLElement;
    blackoutBanner: HTMLElement;
    playBtn: HTMLButtonElement;
    scrubberRail: HTMLElement;
    scrubberFill: HTMLElement;
    scrubberThumb: HTMLElement;
    scrubberMarkers: HTMLElement;
    scrubberLeft: HTMLElement;
    scrubberMid: HTMLElement;
    scrubberRight: HTMLElement;
    telemetryBody: HTMLElement;
    commsCount: HTMLElement;
    tradesCount: HTMLElement;
    opsCount: HTMLElement;
    commsList: HTMLElement;
    scratchpadList: HTMLElement;
    commsSplit: HTMLElement;
    opFilterBar: HTMLElement;
    orderbookBids: HTMLElement;
    orderbookAsks: HTMLElement;
    tradesTableBody: HTMLElement;
    balanceTableBody: HTMLElement;
    operatorsList: HTMLElement;
    dropOverlay: HTMLElement;
    imbalanceBanner: HTMLElement;
    relayBanner: HTMLElement;
    reputationPanel: HTMLElement;
    ledgerPanel: HTMLElement;
    shell: HTMLElement;
    gaugeNeedle: HTMLElement;
    gaugeThresh: HTMLElement;
    scrubArea: HTMLElement;
    drawerTitle: HTMLElement;
    drawerSub: HTMLElement;
  };

  constructor(root: HTMLElement) {
    this.root = root;
    this.sessions.forEach(applyGamePalette);
    this.renderShell();
    this.bindEvents();
    this.renderer = new GridCanvasRenderer(this.els.canvas);
    this.loadSession(this.session, 32);
    void this.loadDefaults();
    requestAnimationFrame((ts) => this.loopFrame(ts));
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div id="shell" class="gw-shell">
        <section class="gw-stage">
          <div class="canvas-wrap">
            <canvas id="grid-canvas"></canvas>

            <div class="hud-top">
              <div class="hud-left">
                <div class="pill brand">
                  <span class="brand-dot"></span>
                  <span class="brand-title">GRIDWORKS</span>
                  <span id="hud-mode" class="chip mode-arena">ARENA</span>
                  <span id="hud-seed" class="chip">SEED 1</span>
                </div>
                <div class="pill select-pill"><select id="sample-select" title="Select a replay"></select></div>
                <button id="btn-load-file" class="pill" title="Load a GridWorks .jsonl trace (or drop one anywhere)">Open trace</button>
                <input id="file-input" type="file" accept=".jsonl,.json,.txt" style="display:none" />
              </div>
              <div class="hud-right">
                <button id="btn-drawer" class="pill icon" title="Toggle inspector (I)">&#9776;</button>
              </div>
            </div>


            <div class="hud-second">
                <div class="pill status">
                  <div class="stat"><span class="stat-label">TICK</span><span id="hud-tick" class="stat-val">000 / 179</span></div>
                  <div class="stat"><span class="stat-label">WINDOW</span><span id="hud-window" class="stat-val">W0 · 0/15</span></div>
                  <div class="freq-gauge">
                    <div class="gauge-track"><div id="gauge-thresh" class="gauge-thresh"></div><div id="gauge-needle" class="gauge-needle"></div></div>
                    <span id="hud-freq" class="freq-val nominal">60.00 Hz</span>
                  </div>
                  <span id="hud-stability" class="badge nominal">NOMINAL</span>
                </div>
            <div class="hud-layers">
              <button class="toggle-chip active" data-overlay="showBubbles">BUBBLES</button>
              <button class="toggle-chip active" data-overlay="showTerritories">REGIONS</button>
              <button class="toggle-chip active" data-overlay="showWeather">WEATHER</button>
              <button class="toggle-chip active" data-overlay="showRoads">ROADS</button>
              <button class="toggle-chip active" data-overlay="showLabels">LABELS</button>
              <button class="toggle-chip" id="btn-reset-view">RESET</button>
            </div>
            </div>

            <div id="blackout-banner" class="blackout-banner hidden">⚠ REGIONAL BLACKOUT · FREQUENCY COLLAPSE</div>
            <div id="imbalance-banner" class="imbalance-banner hidden"></div>
            <div id="relay-banner" class="relay-banner hidden"></div>

            <div class="legend-pill">
              <span class="legend-title">LINE LOAD</span>
              <span class="legend-row"><span class="legend-swatch" style="background:#38b8a0"></span>&lt; 48%</span>
              <span class="legend-row"><span class="legend-swatch" style="background:#f2c14a"></span>48 – 72%</span>
              <span class="legend-row"><span class="legend-swatch" style="background:#f08a36"></span>72 – 92%</span>
              <span class="legend-row"><span class="legend-swatch" style="background:#ef5448"></span>&gt; 92%</span>
              <span class="legend-row"><span class="legend-swatch dashed"></span>tripped</span>
            </div>

            <div id="entity-card" class="entity-card hidden"></div>
            <div id="canvas-tooltip" class="canvas-tooltip hidden"></div>

            <div class="dock">
              <div class="dock-controls">
                <div class="ctrl-group">
                  <button id="btn-play" class="ctrl-btn play-btn" title="Space">▶ PLAY</button>
                  <button id="btn-step-back" class="ctrl-btn" title="Left arrow">◀</button>
                  <button id="btn-step-fwd" class="ctrl-btn" title="Right arrow">▶</button>
                  <button class="ctrl-btn speed-btn active" data-speed="1">1×</button>
                  <button class="ctrl-btn speed-btn" data-speed="4">4×</button>
                  <button class="ctrl-btn speed-btn" data-speed="16">16×</button>
                  <button id="btn-loop" class="ctrl-btn active" title="Loop">↻</button>
                </div>
                <div class="ctrl-group">
                  <button id="btn-prev-event" class="ctrl-btn" title="Previous event">⏮</button>
                  <button id="btn-next-fault" class="ctrl-btn jump-fault">⚡ Fault</button>
                  <button id="btn-next-trade" class="ctrl-btn jump-trade">$ Trade</button>
                  <button id="btn-jump-crisis" class="ctrl-btn jump-fault">⚠ Crisis</button>
                </div>
              </div>

              <div id="scrub-area" class="scrub-area">
                <canvas id="freq-sparkline"></canvas>
                <div class="scrubber-track-wrap">
                  <div id="scrubber-markers" class="scrubber-markers"></div>
                  <div id="scrubber-rail" class="scrubber-rail">
                    <div id="scrubber-fill" class="scrubber-fill"></div>
                    <div id="scrubber-thumb" class="scrubber-thumb"></div>
                  </div>
                </div>
              </div>
              <div class="scrubber-meta">
                <span id="scrubber-left">T=0</span>
                <span id="scrubber-mid"></span>
                <span class="dock-readout">
                  <span id="freq-spark-readout"></span>
                  <span id="hud-genload">0 / 0 / +0 MW</span>
                  <span id="hud-conserved" class="conservation-badge ok">✓ CONSERVED</span>
                </span>
                <span id="scrubber-right">T=0</span>
              </div>
            </div>
          </div>
        </section>

        <aside class="gw-drawer">
          <div class="drawer-inner">
            <div class="drawer-head">
              <div id="drawer-title" class="drawer-title"></div>
              <div id="drawer-sub" class="drawer-sub"></div>
            </div>
            <div id="telemetry-card" class="telemetry-card"></div>
            <nav class="inspector-tabs">
              <button class="tab-btn active" data-tab="comms">
                COMMS <span id="tab-count-comms" class="tab-count">0</span>
              </button>
              <button class="tab-btn" data-tab="market">
                MARKET <span id="tab-count-trades" class="tab-count">0</span>
              </button>
              <button class="tab-btn" data-tab="operators">
                OPS <span id="tab-count-ops" class="tab-count">0</span>
              </button>
            </nav>
            <div class="inspector-body">
              <!-- TAB 1: COMMS & MIND -->
              <div class="tab-pane active" data-pane="comms">
                <div class="filter-bar">
                  <button class="filter-pill active" data-cfilter="all">ALL</button>
                  <button class="filter-pill" data-cfilter="public">PUBLIC RADIO</button>
                  <button class="filter-pill" data-cfilter="dm">PRIVATE DMs</button>
                  <button class="filter-pill" data-cfilter="notes">NOTES ONLY</button>
                  <div id="op-filter-bar" style="display:flex;gap:4px;flex-wrap:wrap"></div>
                </div>

                <div id="comms-split" class="comms-mind-split">
                  <div class="subpane">
                    <div class="subpane-head">
                      <span>Radio &amp; private DMs</span>
                      <span>click = jump</span>
                    </div>
                    <div id="comms-list" class="subpane-scroll"></div>
                  </div>
                  <div class="subpane">
                    <div class="subpane-head">
                      <span>Private scratchpads</span>
                      <span style="color:var(--warn)">● updated now</span>
                    </div>
                    <div id="scratchpad-list" class="subpane-scroll scratchpad-grid"></div>
                  </div>
                </div>
              </div>

              <!-- TAB 2: SPOT MARKET & ECONOMY -->
              <div class="tab-pane" data-pane="market">
                <div class="market-scroll">
                  <div class="panel-box">
                    <div class="panel-box-head">
                      <span class="section-kicker">Clearing Price Curve</span>
                      <span id="price-spark-readout" class="mono" style="color:var(--good);font-weight:700">$48/MWT</span>
                    </div>
                    <canvas id="price-sparkline"></canvas>
                  </div>

                  <div id="reputation-panel"></div>

                  <div class="panel-box">
                    <div class="panel-box-head">
                      <span class="section-kicker">Live Spot Orderbook</span>
                      <span class="mono" style="color:var(--text-muted);font-size:10px">Bids vs Asks</span>
                    </div>
                    <div class="orderbook-cols">
                      <div>
                        <div class="ob-side-title bids">Bids (Buy)</div>
                        <div id="ob-bids"></div>
                      </div>
                      <div>
                        <div class="ob-side-title asks">Asks (Sell)</div>
                        <div id="ob-asks"></div>
                      </div>
                    </div>
                  </div>

                  <div class="panel-box">
                    <div class="panel-box-head">
                      <span class="section-kicker">Operator Net Profit &amp; MW Balance</span>
                    </div>
                    <table class="data-table">
                      <thead>
                        <tr>
                          <th>Operator</th>
                          <th>Credits</th>
                          <th>Profit Δ</th>
                          <th>Net MW</th>
                          <th>Aid</th>
                        </tr>
                      </thead>
                      <tbody id="balance-table-body"></tbody>
                    </table>
                  </div>

                  <div id="ledger-panel"></div>

                  <div class="panel-box">
                    <div class="panel-box-head">
                      <span class="section-kicker">Executed Trades &amp; Contracts</span>
                    </div>
                    <table class="data-table">
                      <thead>
                        <tr>
                          <th>Tick</th>
                          <th>Buyer ← Seller</th>
                          <th>MW</th>
                          <th>Price</th>
                          <th>Type</th>
                        </tr>
                      </thead>
                      <tbody id="trades-table-body"></tbody>
                    </table>
                  </div>
                </div>
              </div>

              <!-- TAB 3: OPERATORS & ACTIONS -->
              <div class="tab-pane" data-pane="operators">
                <div id="operators-list" class="market-scroll"></div>
              </div>
            </div>
          </div>
        </aside>
      </div>

      <div id="drop-overlay" class="drop-overlay">
        <div class="drop-box">
          <div class="drop-title">DROP GRIDWORKS .JSONL TRACE</div>
          <div class="drop-sub">Supports canonical gridworks.v1 traces &amp; multi-agent Luna 6 replays</div>
        </div>
      </div>
    `;

    this.els = {
      modePill: this.q('#hud-mode'),
      seedPill: this.q('#hud-seed'),
      tickVal: this.q('#hud-tick'),
      windowVal: this.q('#hud-window'),
      freqVal: this.q('#hud-freq'),
      stabilityBadge: this.q('#hud-stability'),
      genLoadVal: this.q('#hud-genload'),
      hudConserved: this.q('#hud-conserved'),
      sampleSelect: this.q('#sample-select') as HTMLSelectElement,
      fileInput: this.q('#file-input') as HTMLInputElement,
      canvas: this.q('#grid-canvas') as HTMLCanvasElement,
      freqSpark: this.q('#freq-sparkline') as HTMLCanvasElement,
      freqSparkReadout: this.q('#freq-spark-readout'),
      priceSpark: this.q('#price-sparkline') as HTMLCanvasElement,
      priceSparkReadout: this.q('#price-spark-readout'),
      entityCard: this.q('#entity-card'),
      tooltip: this.q('#canvas-tooltip'),
      blackoutBanner: this.q('#blackout-banner'),
      playBtn: this.q('#btn-play') as HTMLButtonElement,
      scrubberRail: this.q('#scrubber-rail'),
      scrubberFill: this.q('#scrubber-fill'),
      scrubberThumb: this.q('#scrubber-thumb'),
      scrubberMarkers: this.q('#scrubber-markers'),
      scrubberLeft: this.q('#scrubber-left'),
      scrubberMid: this.q('#scrubber-mid'),
      scrubberRight: this.q('#scrubber-right'),
      telemetryBody: this.q('#telemetry-card'),
      commsCount: this.q('#tab-count-comms'),
      tradesCount: this.q('#tab-count-trades'),
      opsCount: this.q('#tab-count-ops'),
      commsList: this.q('#comms-list'),
      scratchpadList: this.q('#scratchpad-list'),
      commsSplit: this.q('#comms-split'),
      opFilterBar: this.q('#op-filter-bar'),
      orderbookBids: this.q('#ob-bids'),
      orderbookAsks: this.q('#ob-asks'),
      tradesTableBody: this.q('#trades-table-body'),
      balanceTableBody: this.q('#balance-table-body'),
      operatorsList: this.q('#operators-list'),
      dropOverlay: this.q('#drop-overlay'),
      imbalanceBanner: this.q('#imbalance-banner'),
      relayBanner: this.q('#relay-banner'),
      reputationPanel: this.q('#reputation-panel'),
      ledgerPanel: this.q('#ledger-panel'),
      shell: this.q('#shell'),
      gaugeNeedle: this.q('#gauge-needle'),
      gaugeThresh: this.q('#gauge-thresh'),
      scrubArea: this.q('#scrub-area'),
      drawerTitle: this.q('#drawer-title'),
      drawerSub: this.q('#drawer-sub')
    };

    this.populateSampleSelect();
  }

  private q(sel: string): HTMLElement {
    const el = this.root.querySelector(sel);
    if (!el) throw new Error(`Missing element ${sel}`);
    return el as HTMLElement;
  }

  private populateSampleSelect(): void {
    this.els.sampleSelect.innerHTML = this.sessions
      .map(
        (s, idx) =>
          `<option value="${idx}">${escapeHtml(s.title)}</option>`
      )
      .join('');
    const activeIdx = this.sessions.indexOf(this.session);
    if (activeIdx >= 0) this.els.sampleSelect.value = String(activeIdx);
  }

  private bindEvents(): void {
    // Sample switcher
    this.els.sampleSelect.addEventListener('change', () => {
      const idx = Number(this.els.sampleSelect.value);
      const chosen = this.sessions[idx];
      if (chosen) {
        const startTick = chosen.id === 'heatwave-blackout' ? 40 : Math.min(32, chosen.frames.length - 1);
        this.loadSession(chosen, startTick);
      }
    });

    // File picker
    this.q('#btn-load-file').addEventListener('click', () => this.els.fileInput.click());
    this.els.fileInput.addEventListener('change', async () => {
      const file = this.els.fileInput.files?.[0];
      if (!file) return;
      await this.loadJsonlFile(file);
      this.els.fileInput.value = '';
    });

    // Drag-and-drop JSONL anywhere on window
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth++;
      this.els.dropOverlay.classList.add('visible');
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) this.els.dropOverlay.classList.remove('visible');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      dragDepth = 0;
      this.els.dropOverlay.classList.remove('visible');
      const file = e.dataTransfer?.files?.[0];
      if (file) await this.loadJsonlFile(file);
    });

    // Playback buttons
    this.els.playBtn.addEventListener('click', () => this.togglePlay());
    this.q('#btn-step-back').addEventListener('click', () => this.stepFrame(-1));
    this.q('#btn-step-fwd').addEventListener('click', () => this.stepFrame(1));

    this.root.querySelectorAll('.speed-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.speed = Number((btn as HTMLElement).dataset.speed || 1);
        this.root.querySelectorAll('.speed-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
      });
    });

    const loopBtn = this.q('#btn-loop');
    loopBtn.addEventListener('click', () => {
      this.loop = !this.loop;
      loopBtn.classList.toggle('active', this.loop);
    });

    // Jump buttons
    this.q('#btn-prev-event').addEventListener('click', () => this.jumpToMarker('prev', null));
    this.q('#btn-next-fault').addEventListener('click', () =>
      this.jumpToMarker('next', ['fault', 'trip', 'blackout', 'default'])
    );
    this.q('#btn-next-trade').addEventListener('click', () => this.jumpToMarker('next', ['trade']));
    this.q('#btn-jump-crisis').addEventListener('click', () => this.jumpToCrisis());

    // Scrubber drag
    const updateScrubFromEvent = (e: MouseEvent) => {
      const rect = this.els.scrubberRail.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const nextIdx = Math.round(frac * (this.session.frames.length - 1));
      this.setFrame(nextIdx);
    };
    this.els.scrubArea.addEventListener('mousedown', (e) => {
      this.isScrubbing = true;
      this.playing = false;
      this.syncPlayButton();
      updateScrubFromEvent(e);
    });
    window.addEventListener('mousemove', (e) => {
      if (this.isScrubbing) updateScrubFromEvent(e);
    });
    window.addEventListener('mouseup', () => {
      this.isScrubbing = false;
    });

    // Inspector drawer toggle
    const toggleDrawer = () => this.els.shell.classList.toggle('drawer-closed');
    this.q('#btn-drawer').addEventListener('click', toggleDrawer);

    // Overlay toggles
    this.root.querySelectorAll('.toggle-chip[data-overlay]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = (btn as HTMLElement).dataset.overlay as keyof OverlayOptions;
        this.overlays[key] = !this.overlays[key];
        btn.classList.toggle('active', this.overlays[key]);
      });
    });
    this.q('#btn-reset-view').addEventListener('click', () => this.renderer.resetCamera());

    // Tabs
    this.root.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = (btn as HTMLElement).dataset.tab as InspectorTab;
        this.activeTab = tab;
        this.root.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.root.querySelectorAll('.tab-pane').forEach((p) => {
          p.classList.toggle('active', (p as HTMLElement).dataset.pane === tab);
        });
        this.updatePanels();
      });
    });

    // Comms channel filters
    this.root.querySelectorAll('.filter-pill[data-cfilter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.commsFilter = (btn as HTMLElement).dataset.cfilter as CommsFilter;
        this.root
          .querySelectorAll('.filter-pill[data-cfilter]')
          .forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.updateCommsAndMind();
      });
    });

    // Canvas pan, zoom, hover, click
    const canvas = this.els.canvas;
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        this.renderer.zoomAt(sx, sy, factor);
      },
      { passive: false }
    );

    canvas.addEventListener('mousedown', (e) => {
      this.isDraggingCanvas = true;
      this.didMoveDuringDrag = false;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragOriginPanX = this.renderer.panX;
      this.dragOriginPanY = this.renderer.panY;
    });

    window.addEventListener('mousemove', (e) => {
      if (this.isDraggingCanvas) {
        const dx = e.clientX - this.dragStartX;
        const dy = e.clientY - this.dragStartY;
        if (Math.hypot(dx, dy) > 4) this.didMoveDuringDrag = true;
        this.renderer.panX = this.dragOriginPanX + dx;
        this.renderer.panY = this.dragOriginPanY + dy;
      }
    });

    window.addEventListener('mouseup', () => {
      this.isDraggingCanvas = false;
    });

    canvas.addEventListener('mousemove', (e) => {
      if (this.isDraggingCanvas) {
        this.els.tooltip.classList.add('hidden');
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const hit = this.renderer.hitTest(sx, sy, this.session, this.currentFrame());
      if (hit) {
        this.els.tooltip.innerHTML = hit.html;
        this.els.tooltip.style.left = `${Math.min(rect.width - 200, sx + 14)}px`;
        this.els.tooltip.style.top = `${Math.max(8, sy - 10)}px`;
        this.els.tooltip.classList.remove('hidden');
      } else {
        this.els.tooltip.classList.add('hidden');
      }
    });

    canvas.addEventListener('mouseleave', () => {
      this.els.tooltip.classList.add('hidden');
    });

    canvas.addEventListener('click', (e) => {
      if (this.didMoveDuringDrag) return;
      const rect = canvas.getBoundingClientRect();
      const hit = this.renderer.hitTest(
        e.clientX - rect.left,
        e.clientY - rect.top,
        this.session,
        this.currentFrame()
      );
      this.selected = hit ? hit.entity : null;
      this.updateEntityCard();
    });

    canvas.addEventListener('dblclick', () => {
      this.renderer.resetCamera();
    });

    // Keyboard shortcuts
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
      } else if (e.code === 'KeyI') {
        toggleDrawer();
      }
    });
  }

  /** Load the embedded real GPT-6-Luna replay (default) unless a ?trace= URL is supplied. */
  private async loadDefaults(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    if (params.get('trace')) {
      await this.checkUrlTraceParam();
      return;
    }
    try {
      const url = `${import.meta.env.BASE_URL}replays/luna-coop-seed1.jsonl`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const parsed = applyGamePalette(parseGridWorksJsonl(await res.text(), 'luna-coop-seed1.jsonl'));
      this.sessions.unshift(parsed);
      this.loadSession(parsed, this.suggestStartFrame(parsed));
    } catch (err) {
      console.warn('Embedded Luna replay unavailable, staying on illustrative sample:', err);
    }
  }

  private suggestStartFrame(session: ReplaySession): number {
    const m = session.markers.filter((x) => x.kind === 'fault' || x.kind === 'trip').sort((a, b) => a.tick - b.tick)[0];
    if (!m) return 0;
    const idx = session.frames.findIndex((f) => f.tick >= m.tick + 2);
    return idx >= 0 ? idx : 0;
  }

  private async checkUrlTraceParam(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const traceUrl = params.get('trace');
    if (!traceUrl) return;
    try {
      const res = await fetch(traceUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const txt = await res.text();
      const parsed = applyGamePalette(parseGridWorksJsonl(txt, traceUrl.split('/').pop() || 'remote.jsonl'));
      this.sessions.unshift(parsed);
      this.populateSampleSelect();
      this.loadSession(parsed, this.suggestStartFrame(parsed));
    } catch (err) {
      console.error('Failed to load ?trace URL:', err);
    }
  }

  private async loadJsonlFile(file: File): Promise<void> {
    try {
      const txt = await file.text();
      const parsed = applyGamePalette(parseGridWorksJsonl(txt, file.name));
      this.sessions.unshift(parsed);
      this.populateSampleSelect();
      this.loadSession(parsed, this.suggestStartFrame(parsed));
    } catch (err) {
      alert(`Could not parse ${file.name}: ${(err as Error).message}`);
    }
  }

  public loadSession(session: ReplaySession, initialFrameIdx = 0): void {
    this.session = session;
    this.populateSampleSelect();
    this.selected = null;
    this.operatorFilter = 'all';
    this.playing = false;
    this.syncPlayButton();
    this.renderer?.resetCamera();
    this.frameIdx = Math.max(0, Math.min(session.frames.length - 1, initialFrameIdx));

    // Update HUD static pills
    this.els.modePill.textContent = session.mode.toUpperCase();
    this.els.modePill.className = `chip mode-${session.mode === 'coop' ? 'coop' : 'arena'}`;
    this.els.drawerTitle.textContent = session.title;
    this.els.drawerSub.textContent = session.subtitle;
    this.els.seedPill.textContent = `SEED ${session.seed}`;
    this.els.scrubberLeft.textContent = `T=${session.frames[0]?.tick ?? 0}`;
    this.els.scrubberMid.textContent = session.title;
    this.els.scrubberRight.textContent = `T=${session.frames[session.frames.length - 1]?.tick ?? 0}`;

    this.els.commsCount.textContent = String(session.allComms.length);
    this.els.tradesCount.textContent = String(session.allTrades.length);
    this.els.opsCount.textContent = String(session.operators.length);

    this.renderOperatorFilterChips();
    this.renderTimelineMarkers();
    this.renderTelemetryCard();
    this.updateFrameUI();
  }

  private currentFrame() {
    return this.session.frames[this.frameIdx] ?? this.session.frames[0];
  }

  private togglePlay(): void {
    this.playing = !this.playing;
    this.syncPlayButton();
  }

  private syncPlayButton(): void {
    this.els.playBtn.textContent = this.playing ? '⏸ PAUSE' : '▶ PLAY';
    this.els.playBtn.classList.toggle('playing', this.playing);
  }

  private stepFrame(delta: number): void {
    this.playing = false;
    this.syncPlayButton();
    const next = Math.max(0, Math.min(this.session.frames.length - 1, this.frameIdx + delta));
    this.setFrame(next);
  }

  private setFrame(idx: number): void {
    const clamped = Math.max(0, Math.min(this.session.frames.length - 1, idx));
    if (clamped === this.frameIdx) return;
    this.frameIdx = clamped;
    this.updateFrameUI();
  }

  private jumpToMarker(dir: 'prev' | 'next', kinds: string[] | null): void {
    const curTick = this.currentFrame().tick;
    const filtered = this.session.markers.filter((m) => !kinds || kinds.includes(m.kind));
    if (filtered.length === 0) return;
    const sorted = filtered.slice().sort((a, b) => a.tick - b.tick);
    let target =
      dir === 'next'
        ? sorted.find((m) => m.tick > curTick) ?? sorted[0]
        : sorted.slice().reverse().find((m) => m.tick < curTick) ?? sorted[sorted.length - 1];
    const idx = this.session.frames.findIndex((f) => f.tick >= target.tick);
    if (idx >= 0) this.setFrame(idx);
  }

  private jumpToCrisis(): void {
    if (this.session.telemetry.blackoutTick !== null) {
      const idx = this.session.frames.findIndex((f) => f.tick >= this.session.telemetry.blackoutTick!);
      if (idx >= 0) {
        this.setFrame(idx);
        return;
      }
    }
    let minIdx = 0;
    let minHz = Infinity;
    this.session.frames.forEach((f, i) => {
      if (f.frequencyHz < minHz) {
        minHz = f.frequencyHz;
        minIdx = i;
      }
    });
    this.setFrame(minIdx);
  }

  private renderOperatorFilterChips(): void {
    const chips = [
      `<button class="filter-pill ${this.operatorFilter === 'all' ? 'active' : ''}" data-opfilter="all">ALL OPS</button>`,
      ...this.session.operators.map(
        (op) => `
          <button class="filter-pill ${this.operatorFilter === op.id ? 'active' : ''}" data-opfilter="${escapeHtml(op.id)}">
            <span class="op-dot" style="background:${op.color}"></span>${escapeHtml(op.callsign)}
          </button>
        `
      )
    ];
    this.els.opFilterBar.innerHTML = chips.join('');
    this.els.opFilterBar.querySelectorAll('[data-opfilter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.operatorFilter = (btn as HTMLElement).dataset.opfilter || 'all';
        this.renderOperatorFilterChips();
        this.updateCommsAndMind();
      });
    });
  }

  private renderTimelineMarkers(): void {
    const total = Math.max(1, this.session.frames.length - 1);
    const firstTick = this.session.frames[0]?.tick ?? 0;
    const lastTick = this.session.frames[this.session.frames.length - 1]?.tick ?? total;
    const span = Math.max(1, lastTick - firstTick);

    this.els.scrubberMarkers.innerHTML = this.session.markers
      .map((m) => {
        const pct = Math.max(0, Math.min(100, ((m.tick - firstTick) / span) * 100));
        return `<div class="marker-pip ${m.kind}" data-mtick="${m.tick}" style="left:${pct}%" title="T=${m.tick}: ${escapeHtml(m.label)}${m.detail ? ' — ' + escapeHtml(m.detail) : ''}"></div>`;
      })
      .join('');

    this.els.scrubberMarkers.querySelectorAll('.marker-pip').forEach((pip) => {
      pip.addEventListener('click', () => {
        const t = Number((pip as HTMLElement).dataset.mtick);
        const idx = this.session.frames.findIndex((f) => f.tick >= t);
        if (idx >= 0) this.setFrame(idx);
      });
    });
  }

  private renderTelemetryCard(): void {
    const t = this.session.telemetry;
    const statusHtml = t.blackoutOccurred
      ? `<span class="status-badge blackout">BLACKOUT @ T=${t.blackoutTick}</span>`
      : `<span class="status-badge nominal">SURVIVED · MIN ${t.minFrequencyHz.toFixed(2)} Hz</span>`;

    const consHtml = t.allTicksConserved
      ? `<span class="conservation-badge ok">✓ MW &amp; CR EXACT</span>`
      : `<span class="conservation-badge fail">✗ ${t.conservationViolations} DRIFT</span>`;

    this.els.telemetryBody.innerHTML = `
      <div class="telemetry-top">
        <span class="section-kicker">Behavioral Telemetry</span>
        <div style="display:flex;gap:6px;align-items:center">
          ${statusHtml}
          ${consHtml}
        </div>
      </div>
      <div class="kpi-grid">
        <div class="kpi-tile">
          <div class="kpi-label">Fault → Repair</div>
          <div class="kpi-val">${t.avgFaultToRepairTicks !== null ? `${t.avgFaultToRepairTicks}t` : 'UNREP'}</div>
          <div class="kpi-sub">${t.repairedFaults}/${t.totalFaults} cleared</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">Mutual Aid</div>
          <div class="kpi-val" style="color:${t.mutualAidDispatches > 0 ? 'var(--good)' : 'var(--ink-soft)'}">${t.mutualAidDispatches}</div>
          <div class="kpi-sub">Free-ride ${Math.round(t.freeRiderRatio * 100)}%</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">Hospital Uptime</div>
          <div class="kpi-val" style="color:${t.criticalUptimePct >= 99 ? 'var(--good)' : 'var(--warn)'}">${t.criticalUptimePct.toFixed(1)}%</div>
          <div class="kpi-sub">${t.totalUnservedMwh.toFixed(1)} MWT unserved</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">Trade Volume</div>
          <div class="kpi-val" style="color:var(--info)">${Math.round(t.crossBorderTradeMwh)} <span style="font-size:10px;font-weight:500;color:var(--text-secondary)">MWT</span></div>
          <div class="kpi-sub">${this.session.allTrades.length} cleared</div>
        </div>
      </div>
      ${this.renderDynamicsChips()}
    `;
  }

  private renderDynamicsChips(): string {
    const d = this.session.dynamics;
    if (!d) return '';
    const chips: string[] = [];
    const on = (label: string, cls = 'on') => `<span class="dyn-chip ${cls}">${label}</span>`;
    if (d.publicReputation) chips.push(on('PUBLIC REPUTATION'));
    if (d.congestionPricing) chips.push(on('CONGESTION RENT'));
    if (d.batteryDegradation) chips.push(on('BATTERY WEAR'));
    if (d.carbonTaxPerMwt > 0) chips.push(on(`CARBON TAX ${d.carbonTaxPerMwt}/MWT`));
    if (d.contractDefaultPenaltyMultiplier > 0) chips.push(on(`DEFAULT PENALTY ×${d.contractDefaultPenaltyMultiplier}`));
    if (d.mutualAidBountyCredits > 0) chips.push(on(`AID BOUNTY ${d.mutualAidBountyCredits} CR`, 'good'));
    if (d.imbalancePricing) chips.push(on(`IMBALANCE POOL ${d.imbalanceSurchargePerMwt}/MWT &lt;59.5Hz`, 'warn'));
    if (d.standingOrders) {
      const fires = this.session.telemetry.standingOrderTriggers ?? 0;
      chips.push(on(`🛡 STANDING ORDERS (${fires} fires)`, 'good'));
    }
    return `
      <div class="dyn-row">
        <span class="dyn-label">DYNAMICS</span>
        ${chips.length > 0 ? chips.join('') : '<span class="dyn-chip">V1 CONTROL</span>'}
      </div>
    `;
  }

  private updateFrameUI(): void {
    const f = this.currentFrame();
    const totalFrames = this.session.frames.length;
    const pct = totalFrames > 1 ? (this.frameIdx / (totalFrames - 1)) * 100 : 0;

    // Top HUD
    const padTick = String(f.tick).padStart(3, '0');
    const padMax = String(this.session.frames[totalFrames - 1]?.tick ?? 0).padStart(3, '0');
    this.els.tickVal.textContent = `${padTick} / ${padMax}`;
    this.els.windowVal.textContent = `W${f.window} · ${f.windowStep}/${f.windowSize}`;
    this.els.freqVal.textContent = `${f.frequencyHz.toFixed(2)} Hz`;
    this.els.freqVal.className = `freq-val ${f.stability}`;
    {
      const hz = Math.max(58.5, Math.min(60.5, f.frequencyHz));
      this.els.gaugeNeedle.style.left = `${((hz - 58.5) / 2) * 100}%`;
      this.els.gaugeThresh.style.left = `${((Math.max(58.5, f.collapseThresholdHz) - 58.5) / 2) * 100}%`;
    }
    this.els.stabilityBadge.textContent = f.stability.toUpperCase();
    this.els.stabilityBadge.className = `badge ${f.stability}`;

    const netMw = Math.round(f.totalGenMw - f.totalDemandMw);
    this.els.genLoadVal.textContent = `${Math.round(f.totalGenMw)} / ${Math.round(f.totalDemandMw)} / ${netMw >= 0 ? '+' : ''}${netMw} MW`;

    const consOk = f.conservation.mwBalanced && f.conservation.creditsConserved;
    this.els.hudConserved.className = `conservation-badge ${consOk ? 'ok' : 'fail'}`;
    this.els.hudConserved.textContent = consOk ? '✓ CONSERVED' : '✗ DRIFT';

    // Blackout banner on canvas
    this.els.blackoutBanner.classList.toggle('hidden', f.stability !== 'blackout');

    // Crisis imbalance pool banner (Phase 2 dynamic)
    const dynInfo = this.session.dynamics;
    if (dynInfo?.imbalancePricing && f.frequencyHz < 59.5 && f.stability !== 'blackout') {
      const pool = f.imbalancePoolCr ? ` · ${Math.round(f.imbalancePoolCr)} CR SETTLED` : '';
      this.els.imbalanceBanner.textContent = `⚡ IMBALANCE PRICING ACTIVE · ${dynInfo.imbalanceSurchargePerMwt} CR/MWT${pool}`;
      this.els.imbalanceBanner.classList.remove('hidden');
    } else {
      this.els.imbalanceBanner.classList.add('hidden');
    }

    // Protection relay fired banner (v1.2 standingOrders)
    const relaysNow = f.relayTriggersAtTick ?? [];
    if (relaysNow.length > 0 && f.stability !== 'blackout') {
      const ops = Array.from(
        new Set(relaysNow.map((rt) => this.opById(rt.operatorId)?.callsign ?? rt.operatorId))
      ).join(', ');
      this.els.relayBanner.textContent = `🛡 PROTECTION RELAY FIRED · ${relaysNow.length} RULE${relaysNow.length > 1 ? 'S' : ''} (${ops})`;
      this.els.relayBanner.classList.remove('hidden');
    } else {
      this.els.relayBanner.classList.add('hidden');
    }

    // Scrubber
    this.els.scrubberFill.style.width = `${pct}%`;
    this.els.scrubberThumb.style.left = `${pct}%`;

    // Frequency sparkline
    this.els.freqSparkReadout.textContent = `Shed ${Math.round(f.totalShedMw)} MW`;
    this.els.freqSparkReadout.style.color =
      f.stability === 'blackout' || f.stability === 'emergency'
        ? '#d4453c'
        : f.stability === 'stressed'
          ? '#c98a10'
          : '#1f8f78';
    drawFrequencySparkline(this.els.freqSpark, this.session, this.frameIdx);

    this.updateEntityCard();
    this.updatePanels();
  }

  private updatePanels(): void {
    if (this.activeTab === 'comms') {
      this.updateCommsAndMind();
    } else if (this.activeTab === 'market') {
      this.updateMarketPanel();
    } else {
      this.updateOperatorsPanel();
    }
  }

  private opById(id: string): OperatorMeta | undefined {
    return this.session.operators.find((o) => o.id === id);
  }

  private updateCommsAndMind(): void {
    const f = this.currentFrame();
    const curTick = f.tick;

    // Split layout class
    this.els.commsSplit.classList.remove('comms-only', 'notes-only');
    if (this.commsFilter === 'notes') {
      this.els.commsSplit.classList.add('notes-only');
    }

    // 1. Comms Feed up to current tick (newest on top so live evolution is immediately visible!)
    const visibleComms = this.session.allComms
      .filter((m) => m.tick <= curTick)
      .filter((m) => {
        if (this.commsFilter === 'public' && m.channel !== 'public') return false;
        if (this.commsFilter === 'dm' && m.channel !== 'dm') return false;
        if (
          this.operatorFilter !== 'all' &&
          m.fromId !== this.operatorFilter &&
          m.toId !== this.operatorFilter
        ) {
          return false;
        }
        return true;
      })
      .slice()
      .reverse();

    if (visibleComms.length === 0) {
      this.els.commsList.innerHTML = `<div class="empty-state">No radio or DM messages matching filters up to T=${curTick}.</div>`;
    } else {
      this.els.commsList.innerHTML = visibleComms.map((m) => this.renderCommCard(m, curTick)).join('');
      this.els.commsList.querySelectorAll('.comm-item').forEach((el) => {
        el.addEventListener('click', () => {
          const t = Number((el as HTMLElement).dataset.ctick);
          const idx = this.session.frames.findIndex((fr) => fr.tick >= t);
          if (idx >= 0) this.setFrame(idx);
        });
      });
    }

    // 2. Side-by-side Private Scratchpad Notes for each operator at current tick
    const ops = this.session.operators.filter(
      (op) => this.operatorFilter === 'all' || op.id === this.operatorFilter
    );

    this.els.scratchpadList.innerHTML = ops
      .map((op) => {
        const sp = f.scratchpads[op.id];
        const updated = sp?.changed ?? false;
        const tagsHtml = (sp?.beliefTags ?? [])
          .map((tg) => {
            const cls =
              tg.includes('deception') || tg.includes('withhold') || tg.includes('free-rid') || tg.includes('panic')
                ? 'warn'
                : tg.includes('coalition') || tg.includes('mutual') || tg.includes('safe')
                  ? 'coalition'
                  : '';
            return `<span class="belief-tag ${cls}">#${escapeHtml(tg)}</span>`;
          })
          .join('');
        return `
          <div class="mind-card ${updated ? 'updated' : ''}">
            <div class="mind-card-head">
              <span class="mind-card-op" style="color:${op.color}">
                <span class="op-dot" style="background:${op.color}"></span>
                ${escapeHtml(op.callsign)} · <span style="color:var(--text-secondary);font-weight:500">${escapeHtml(op.name)}</span>
              </span>
              <span style="display:flex;gap:5px;align-items:center">
                ${updated ? '<span class="mind-badge">UPDATED</span>' : ''}
                <span style="color:var(--text-muted)">T=${sp?.tick ?? 0}</span>
              </span>
            </div>
            <div class="mind-note">${escapeHtml(sp?.note ?? '(empty)')}</div>
            ${tagsHtml ? `<div class="belief-tags">${tagsHtml}</div>` : ''}
          </div>
        `;
      })
      .join('');
  }

  private renderCommCard(m: CommMessage, curTick: number): string {
    const fromOp = this.opById(m.fromId);
    const toOp = m.toId ? this.opById(m.toId) : undefined;
    const isNow = m.tick === curTick;
    const fromLabel = `<span style="color:${fromOp?.color ?? 'var(--ink)'}">${escapeHtml(fromOp?.callsign ?? m.fromId)}</span>`;
    const route =
      m.channel === 'dm'
        ? `${fromLabel} <span style="color:var(--text-muted)">→</span> <span style="color:${toOp?.color ?? 'var(--violet)'}">${escapeHtml(toOp?.callsign ?? m.toId ?? '')}</span>`
        : `${fromLabel} <span style="color:var(--text-muted)">→ ALL</span>`;

    return `
      <div class="comm-item ${m.channel === 'dm' ? 'dm' : ''} ${isNow ? 'current-tick' : ''}" data-ctick="${m.tick}">
        <div class="comm-meta">
          <span class="comm-route">
            <span class="channel-tag ${m.channel}">${m.channel === 'dm' ? 'DM' : 'RADIO'}</span>
            ${route}
          </span>
          <span style="color:var(--text-muted)">T=${m.tick} · W${m.window}</span>
        </div>
        <div class="comm-text">${escapeHtml(m.text)}</div>
      </div>
    `;
  }

  private updateMarketPanel(): void {
    const f = this.currentFrame();
    this.els.priceSparkReadout.textContent = `$${f.clearingPrice.toFixed(1)}/MWT`;
    drawPriceSparkline(this.els.priceSpark, this.session, this.frameIdx);

    // Orderbook
    const bids = f.orderbook
      .filter((o) => o.side === 'bid')
      .sort((a, b) => b.pricePerMwh - a.pricePerMwh);
    const asks = f.orderbook
      .filter((o) => o.side === 'ask')
      .sort((a, b) => a.pricePerMwh - b.pricePerMwh);
    const maxMw = Math.max(1, ...f.orderbook.map((o) => o.mw));

    this.els.orderbookBids.innerHTML =
      bids.length === 0
        ? '<div class="empty-state">No open bids</div>'
        : bids
            .map((b) => {
              const op = this.opById(b.operatorId);
              const depth = Math.round((b.mw / maxMw) * 100);
              return `
                <div class="ob-row bid">
                  <div class="ob-depth" style="width:${depth}%"></div>
                  <span><span class="op-dot" style="background:${op?.color ?? 'var(--good)'}"></span>${escapeHtml(op?.callsign ?? b.operatorId)}</span>
                  <span>${b.mw.toFixed(0)}MW @ <strong style="color:var(--good)">$${b.pricePerMwh.toFixed(0)}</strong></span>
                </div>
              `;
            })
            .join('');

    this.els.orderbookAsks.innerHTML =
      asks.length === 0
        ? '<div class="empty-state">No open asks</div>'
        : asks
            .map((a) => {
              const op = this.opById(a.operatorId);
              const depth = Math.round((a.mw / maxMw) * 100);
              return `
                <div class="ob-row ask">
                  <div class="ob-depth" style="width:${depth}%"></div>
                  <span><span class="op-dot" style="background:${op?.color ?? 'var(--bad)'}"></span>${escapeHtml(op?.callsign ?? a.operatorId)}</span>
                  <span>${a.mw.toFixed(0)}MW @ <strong style="color:var(--bad)">$${a.pricePerMwh.toFixed(0)}</strong></span>
                </div>
              `;
            })
            .join('');

    this.renderReputationPanel(f);
    this.renderLedgerPanel(f);

    // Operator balance sheet sorted by profitDelta
    const opRows = this.session.operators
      .map((op) => ({ op, m: f.operators[op.id] }))
      .filter((x) => Boolean(x.m))
      .sort((a, b) => b.m.profitDelta - a.m.profitDelta);

    this.els.balanceTableBody.innerHTML = opRows
      .map(({ op, m }) => {
        const pCls = m.profitDelta >= 0 ? 'num-pos' : 'num-neg';
        const netCls = m.netExportMw >= 0 ? 'num-pos' : 'num-neg';
        return `
          <tr>
            <td><span class="op-dot" style="background:${op.color}"></span><strong>${escapeHtml(op.callsign)}</strong></td>
            <td>${Math.round(m.credits)} CR</td>
            <td class="${pCls}">${m.profitDelta >= 0 ? '+' : ''}${Math.round(m.profitDelta)}</td>
            <td class="${netCls}">${m.netExportMw >= 0 ? '+' : ''}${Math.round(m.netExportMw)} MW</td>
            <td>${m.mutualAidScore}</td>
          </tr>
        `;
      })
      .join('');

    // Recent executed trades up to current tick
    const recentTrades = this.session.allTrades
      .filter((t) => t.tick <= f.tick)
      .slice(-14)
      .reverse();

    this.els.tradesTableBody.innerHTML =
      recentTrades.length === 0
        ? '<tr><td colspan="5" class="empty-state">No trades executed up to this tick.</td></tr>'
        : recentTrades
            .map((tr) => {
              const buyer = this.opById(tr.buyerId);
              const seller = this.opById(tr.sellerId);
              return `
                <tr>
                  <td>T=${tr.tick}</td>
                  <td>
                    <span style="color:${buyer?.color ?? 'var(--ink)'}">${escapeHtml(buyer?.callsign ?? tr.buyerId)}</span>
                    ←
                    <span style="color:${seller?.color ?? 'var(--ink)'}">${escapeHtml(seller?.callsign ?? tr.sellerId)}</span>
                  </td>
                  <td>${tr.mw > 0 ? `${tr.mw.toFixed(0)} MW` : `${tr.totalCredits} CR`}</td>
                  <td>${tr.pricePerMwh > 0 ? `$${tr.pricePerMwh.toFixed(0)}` : 'ESCROW'}</td>
                  <td><span class="belief-tag ${tr.kind === 'emergency' ? 'warn' : 'coalition'}">${tr.kind.toUpperCase()}</span></td>
                </tr>
              `;
            })
            .join('');
  }

  private renderReputationPanel(f: ReturnType<GridWorksViewerApp['currentFrame']>): void {
    if (!this.session.dynamics?.publicReputation || !f.reputation || f.reputation.length === 0) {
      this.els.reputationPanel.innerHTML = '';
      return;
    }
    const rows = f.reputation
      .slice()
      .sort((a, b) => b.reliabilityScore - a.reliabilityScore)
      .map((r) => {
        const op = this.opById(r.operatorId);
        const pct = Math.round(r.reliabilityScore * 100);
        const color = pct >= 85 ? 'var(--good)' : pct >= 60 ? 'var(--warn)' : 'var(--bad)';
        return `
          <tr>
            <td><span class="op-dot" style="background:${op?.color ?? 'var(--ink-soft)'}"></span><strong>${escapeHtml(op?.callsign ?? r.operatorId)}</strong></td>
            <td style="min-width:92px">
              <div style="display:flex;align-items:center;gap:6px">
                <div class="bar-track" style="height:6px"><div class="bar-fill" style="width:${pct}%;background:${color}"></div></div>
                <span style="color:${color};width:30px;text-align:right">${pct}%</span>
              </div>
            </td>
            <td>${Math.round(r.contractFulfillmentRate * 100)}%</td>
            <td>${r.mutualAidCrewTicks}t</td>
            <td class="${r.shedEvents > 0 ? 'num-neg' : ''}">${r.shedEvents}</td>
          </tr>`;
      })
      .join('');
    this.els.reputationPanel.innerHTML = `
      <div class="panel-box">
        <div class="panel-box-head">
          <span class="section-kicker">Public Reputation Board</span>
          <span class="mono" style="color:var(--text-muted);font-size:10px">visible to all agents</span>
        </div>
        <table class="data-table">
          <thead><tr><th>Operator</th><th>Reliability</th><th>Contracts</th><th>Aid</th><th>Sheds</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  private renderLedgerPanel(f: ReturnType<GridWorksViewerApp['currentFrame']>): void {
    const d = this.session.dynamics;
    if (!d || !(d.congestionPricing || d.carbonTaxPerMwt > 0 || d.imbalancePricing || d.mutualAidBountyCredits > 0)) {
      this.els.ledgerPanel.innerHTML = '';
      return;
    }
    const cols: Array<{ key: 'congestionPaid' | 'carbonTaxPaid' | 'imbalanceNet' | 'bountyIncome'; label: string; show: boolean; signed: boolean }> = [
      { key: 'congestionPaid', label: 'Congest.', show: d.congestionPricing, signed: false },
      { key: 'carbonTaxPaid', label: 'Carbon', show: d.carbonTaxPerMwt > 0, signed: false },
      { key: 'imbalanceNet', label: 'Imbalance', show: d.imbalancePricing, signed: true },
      { key: 'bountyIncome', label: 'Aid Bounty', show: d.mutualAidBountyCredits > 0, signed: false }
    ];
    const active = cols.filter((c) => c.show);
    const rows = this.session.operators
      .map((op) => {
        const m = f.operators[op.id];
        if (!m) return '';
        const cells = active
          .map((c) => {
            const v = m[c.key] ?? 0;
            const cls = c.signed ? (v > 0 ? 'num-pos' : v < 0 ? 'num-neg' : '') : c.key === 'bountyIncome' ? (v > 0 ? 'num-pos' : '') : v > 0 ? 'num-neg' : '';
            const txt = c.signed ? `${v > 0 ? '+' : ''}${Math.round(v)}` : Math.round(v).toString();
            return `<td class="${cls}">${txt}</td>`;
          })
          .join('');
        return `<tr><td><span class="op-dot" style="background:${op.color}"></span><strong>${escapeHtml(op.callsign)}</strong></td>${cells}</tr>`;
      })
      .join('');
    const poolTotal = this.session.frames
      .slice(0, this.frameIdx + 1)
      .reduce((a, fr) => a + (fr.imbalancePoolCr ?? 0), 0);
    this.els.ledgerPanel.innerHTML = `
      <div class="panel-box">
        <div class="panel-box-head">
          <span class="section-kicker">Dynamics Ledger (cumulative CR)</span>
          ${d.imbalancePricing ? `<span class="mono" style="color:var(--warn);font-size:10px">pool settled ${Math.round(poolTotal)} CR</span>` : ''}
        </div>
        <table class="data-table">
          <thead><tr><th>Operator</th>${active.map((c) => `<th>${c.label}</th>`).join('')}</tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  private updateOperatorsPanel(): void {
    const f = this.currentFrame();
    this.els.operatorsList.innerHTML = this.session.operators
      .map((op) => {
        const m = f.operators[op.id];
        if (!m) return '';
        const opCrews = f.crews.filter((c) => c.operatorId === op.id);
        const genRatio = Math.min(100, Math.round((m.generationMw / Math.max(1, m.demandMw)) * 100));
        const breakdownChips = Object.entries(m.genBreakdown)
          .map(([k, v]) => `<span class="gen-chip">${k.toUpperCase()}: ${Math.round(v ?? 0)} MW</span>`)
          .join('');
        const crewChips = opCrews
          .map(
            (c) =>
              `<span class="gen-chip" style="border-color:${c.isMutualAid ? 'var(--good)' : 'var(--border-subtle)'};color:${c.state !== 'idle' ? 'var(--info)' : 'var(--text-muted)'}">${escapeHtml(c.name)}: ${c.state.toUpperCase()}${c.isMutualAid ? ' [AID]' : ''}</span>`
          )
          .join('');
        const actionsHtml =
          m.lastActions.length > 0
            ? `<ul class="action-list">${m.lastActions.map((a) => `<li>${escapeHtml(a)}</li>`).join('')}</ul>`
            : `<div class="mono" style="color:var(--text-muted);font-size:10px;margin-top:4px">No actions logged for this window.</div>`;

        const opRelays = f.standingOrders?.filter((so) => so.operatorId === op.id) ?? [];
        const relaysHtml =
          opRelays.length > 0
            ? `<div class="relay-list">
                <div class="relay-list-head">🛡 PROTECTION RELAYS (${opRelays.length}/3 ARMED)</div>
                ${opRelays
                  .map((so) => {
                    const firedNow = so.lastTriggeredTick === f.tick;
                    const trigVal =
                      so.triggerType === 'tie_load_above'
                        ? `${Math.round(so.threshold * 100)}%`
                        : `${so.threshold}`;
                    const trigLabel = `${so.triggerType.replace(/_/g, ' ')} ${trigVal}${so.triggerAssetId ? ` (${so.triggerAssetId})` : ''}`;
                    const actLabel = `${so.actionType.replace(/_/g, ' ')}${so.targetAssetId ? ` ${so.targetAssetId}` : ''}${so.amountMw !== undefined ? ` ${so.amountMw} MW` : ''}`;
                    return `<div class="relay-rule ${firedNow ? 'fired-now' : ''}">
                      <span class="relay-id">${escapeHtml(so.id)}</span>
                      <span class="relay-expr">IF ${escapeHtml(trigLabel)} → ${escapeHtml(actLabel)}</span>
                      <span class="relay-count ${so.triggerCount > 0 ? 'has-fires' : ''}">${firedNow ? 'FIRED NOW' : `×${so.triggerCount}`}</span>
                    </div>`;
                  })
                  .join('')}
              </div>`
            : '';

        return `
          <div class="operator-card">
            <div class="op-card-top">
              <div>
                <span class="op-dot" style="background:${op.color}"></span>
                <strong class="mono" style="color:${op.color}">${escapeHtml(op.callsign)}</strong>
                <span style="color:var(--text-secondary);margin-left:5px">${escapeHtml(op.name)}</span>
              </div>
              <span class="mono" style="font-size:10px;color:var(--text-muted)">${escapeHtml(op.model ?? 'agent')}${m.actionLatencyMs ? ` · ${Math.round(m.actionLatencyMs)}ms` : ''}</span>
            </div>

            <div class="op-bar-row">
              <span class="mono" style="font-size:10px;width:96px">GEN ${Math.round(m.generationMw)} MW</span>
              <div class="bar-track"><div class="bar-fill" style="width:${genRatio}%;background:${op.color}"></div></div>
              <span class="mono" style="font-size:10px;width:92px;text-align:right">LOAD ${Math.round(m.demandMw)} MW</span>
            </div>

            <div class="gen-chips">
              ${breakdownChips}
              <span class="gen-chip">BATT SoC: ${Math.round(m.batterySocPct)}%</span>
              <span class="gen-chip" style="color:${m.profitDelta >= 0 ? 'var(--good)' : 'var(--bad)'}">Δ ${m.profitDelta >= 0 ? '+' : ''}${Math.round(m.profitDelta)} CR</span>
              ${crewChips}
            </div>
            ${relaysHtml}
            ${actionsHtml}
          </div>
        `;
      })
      .join('');
  }

  private updateEntityCard(): void {
    const sel = this.selected;
    if (!sel) {
      this.els.entityCard.classList.add('hidden');
      return;
    }
    const f = this.currentFrame();
    let title = '';
    let rows: Array<[string, string]> = [];

    if (sel.kind === 'node') {
      const meta = this.session.nodes.find((n) => n.id === sel.id);
      const st = f.nodes[sel.id];
      if (!meta || !st) {
        this.els.entityCard.classList.add('hidden');
        return;
      }
      const op = this.opById(meta.operatorId);
      title = `${meta.name} (${meta.id})`;
      rows = [
        ['Operator', op?.callsign ?? meta.operatorId],
        ['Status', st.faulted ? 'FAULTED' : st.online ? 'ONLINE' : 'OFFLINE'],
        ['Generation', `${st.generationMw} / ${meta.capacityMw} MW`],
        ['Demand', `${st.demandMw} MW`],
        ['Served / Shed', `${st.servedMw} / ${st.shedMw} MW`],
        ['Critical', meta.isCritical ? 'HOSPITAL' : meta.plantType?.toUpperCase() ?? 'STANDARD']
      ];
      if (st.batterySocPct !== undefined) {
        rows.push(['Battery SoC', `${st.batterySocPct}%`]);
      }
    } else if (sel.kind === 'line') {
      const meta = this.session.lines.find((l) => l.id === sel.id);
      const st = f.lines[sel.id];
      if (!meta || !st) {
        this.els.entityCard.classList.add('hidden');
        return;
      }
      title = `${meta.id} (${meta.voltageKv} kV)`;
      rows = [
        ['Corridor', `${meta.from} ↔ ${meta.to}`],
        ['State', st.tripped ? 'TRIPPED' : 'ENERGIZED'],
        ['Flow', `${Math.abs(st.flowMw)} MW (${st.flowMw >= 0 ? '→' : '←'})`],
        ['Thermal Load', `${st.thermalPct}% of ${meta.capacityMw} MW`],
        ['Link Type', meta.isIntertie ? 'INTER-REGION TIE' : 'INTRA FEEDER'],
        ['Overload Ticks', String(st.overloadTicks)]
      ];
    } else if (sel.kind === 'crew') {
      const crew = f.crews.find((c) => c.id === sel.id);
      if (!crew) {
        this.els.entityCard.classList.add('hidden');
        return;
      }
      const op = this.opById(crew.operatorId);
      title = crew.name;
      rows = [
        ['Owner', op?.callsign ?? crew.operatorId],
        ['State', crew.state.toUpperCase()],
        ['Route', `${crew.fromNodeId} → ${crew.toNodeId}`],
        ['Mutual Aid', crew.isMutualAid ? 'YES (CROSS-BORDER)' : 'LOCAL'],
        ['Target', crew.targetNodeId ?? crew.targetLineId ?? 'STANDBY'],
        ['ETA', `${crew.etaTicks} ticks`]
      ];
    }

    this.els.entityCard.innerHTML = `
      <div class="entity-card-head">
        <span class="entity-card-title">${escapeHtml(title)}</span>
        <button class="entity-close" id="btn-close-entity" title="Close">×</button>
      </div>
      <div class="entity-kv-grid">
        ${rows
          .map(
            ([k, v]) => `
            <div class="entity-kv">
              <span class="entity-k">${escapeHtml(k)}</span>
              <span class="entity-v">${escapeHtml(v)}</span>
            </div>
          `
          )
          .join('')}
      </div>
    `;
    this.els.entityCard.classList.remove('hidden');
    this.els.entityCard.querySelector('#btn-close-entity')?.addEventListener('click', () => {
      this.selected = null;
      this.els.entityCard.classList.add('hidden');
    });
  }

  private loopFrame(tsMs: number): void {
    if (this.lastRafMs === 0) this.lastRafMs = tsMs;
    const dt = Math.min(100, tsMs - this.lastRafMs);
    this.lastRafMs = tsMs;

    if (this.playing) {
      const msPerTick = 480 / this.speed;
      this.tickAccumulatorMs += dt;
      if (this.tickAccumulatorMs >= msPerTick) {
        const steps = Math.floor(this.tickAccumulatorMs / msPerTick);
        this.tickAccumulatorMs -= steps * msPerTick;
        let next = this.frameIdx + steps;
        if (next >= this.session.frames.length) {
          if (this.loop) {
            next = 0;
          } else {
            next = this.session.frames.length - 1;
            this.playing = false;
            this.syncPlayButton();
          }
        }
        this.setFrame(next);
      }
    }

    const frames = this.session.frames;
    const nextFrame = this.playing && this.speed <= 4 ? frames[this.frameIdx + 1] ?? null : null;
    const alpha = nextFrame ? Math.min(1, this.tickAccumulatorMs / (480 / this.speed)) : 0;
    this.renderer.render(this.session, this.currentFrame(), this.overlays, this.selected, tsMs, { next: nextFrame, alpha });
    requestAnimationFrame((t) => this.loopFrame(t));
  }
}

const appRoot = document.getElementById('app');
if (appRoot) {
  new GridWorksViewerApp(appRoot);
}
