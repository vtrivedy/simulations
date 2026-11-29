import './styles.css';
import { createEmbeddedDemos } from './demoTraces';
import { parseAlchemyJsonl } from './parser';
import { AlchemyCanvasRenderer } from './renderer/canvasRenderer';
import type { AlchemyTrace, TickFrame } from './types';

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing DOM element #${id}`);
  return el;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Pretty-prints compact single-line JS scripts (such as real LLM-authored automaton
 * code emitted inside JSON tool calls) while leaving already formatted scripts untouched.
 */
function prettyFormatJs(code: string): string {
  const trimmed = code.trim();
  const lineCount = trimmed.split('\n').length;
  if (lineCount > 3 || trimmed.length <= 85) return trimmed;

  let out = '';
  let indent = 0;
  let inStr: '"' | "'" | null = null;
  let parenDepth = 0;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    const prev = i > 0 ? trimmed[i - 1] : '';

    if (inStr) {
      out += ch;
      if (ch === inStr && prev !== '\\') inStr = null;
      continue;
    }

    if (ch === '"' || ch === "'") {
      inStr = ch;
      out += ch;
      continue;
    }

    if (ch === '(') parenDepth++;
    if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);

    if (ch === '{') {
      out = out.trimEnd() + ' {\n' + '  '.repeat(++indent);
      while (trimmed[i + 1] === ' ') i++;
    } else if (ch === '}') {
      indent = Math.max(0, indent - 1);
      out = out.trimEnd() + '\n' + '  '.repeat(indent) + '}';
      const next = trimmed[i + 1];
      if (next && next !== ';' && next !== ',' && next !== ')' && next !== ']') {
        out += '\n' + '  '.repeat(indent);
        while (trimmed[i + 1] === ' ') i++;
      }
    } else if (ch === ';' && parenDepth === 0) {
      out += ';\n' + '  '.repeat(indent);
      while (trimmed[i + 1] === ' ') i++;
    } else {
      out += ch;
    }
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Lightweight syntax highlighter for the live JS automaton script drawer.
 */
function highlightJs(code: string): string {
  const escaped = escapeHtml(prettyFormatJs(code));
  const lines = escaped.split('\n');
  return lines
    .map((line) => {
      const commentIdx = line.indexOf('//');
      let head = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
      const tail = commentIdx >= 0 ? `<span class="tok-com">${line.slice(commentIdx)}</span>` : '';

      head = head
        .replace(/('[^']*'|"[^"]*")/g, '<span class="tok-str">$1</span>')
        .replace(/\b(function|const|let|var|if|else|for|of|return|true|false|null)\b/g, '<span class="tok-kw">$1</span>')
        .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="tok-num">$1</span>')
        .replace(/\b(step|tick|push|slice|min|max|Math|Object|Array)\b/g, '<span class="tok-fn">$1</span>');
      return head + tail;
    })
    .join('\n');
}

function renderRateSparklineSvg(series: number[], currentTick: number, peakTick: number): string {
  if (series.length < 2) return '<div class="empty-note">Collecting rolling 15-tick series…</div>';
  const w = 296;
  const h = 76;
  const pad = 6;
  const maxV = Math.max(10, ...series);
  const pts = series.map((v, i) => {
    const x = pad + (i / (series.length - 1)) * (w - pad * 2);
    const y = h - pad - (v / maxV) * (h - pad * 2);
    return { x, y, v };
  });

  const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaD = `${pathD} L${pts[pts.length - 1].x.toFixed(1)},${h - pad} L${pts[0].x.toFixed(1)},${h - pad} Z`;

  const peakStart = Math.max(0, peakTick - 14);
  const px1 = pts[Math.min(pts.length - 1, peakStart)].x;
  const px2 = pts[Math.min(pts.length - 1, peakTick)].x;
  const curPt = pts[Math.min(pts.length - 1, currentTick)];
  const peakPt = pts[Math.min(pts.length - 1, peakTick)];

  return `
    <div class="spark-stats">
      <span>Now: <strong>${(series[Math.min(series.length - 1, currentTick)] ?? 0).toFixed(1)}/t</strong></span>
      <span style="color:#f5cf72">★ Peak 15t: <strong>${(series[Math.min(series.length - 1, peakTick)] ?? 0).toFixed(1)}/t</strong> (T${peakTick})</span>
    </div>
    <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" style="display:block">
      <defs>
        <linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#f2c96b" stop-opacity="0.45"/>
          <stop offset="100%" stop-color="#f2c96b" stop-opacity="0.02"/>
        </linearGradient>
      </defs>
      <rect x="${px1.toFixed(1)}" y="${pad}" width="${Math.max(4, px2 - px1).toFixed(1)}" height="${h - pad * 2}" fill="rgba(242, 201, 107, 0.22)" rx="3"/>
      <path d="${areaD}" fill="url(#sparkFill)"/>
      <path d="${pathD}" fill="none" stroke="#f2c96b" stroke-width="2" stroke-linejoin="round"/>
      <circle cx="${peakPt.x.toFixed(1)}" cy="${peakPt.y.toFixed(1)}" r="3.6" fill="#ffea8a" stroke="#472d19" stroke-width="1.2"/>
      <line x1="${curPt.x.toFixed(1)}" y1="${pad}" x2="${curPt.x.toFixed(1)}" y2="${h - pad}" stroke="#4ecdc4" stroke-width="1.4" stroke-dasharray="3 2"/>
      <circle cx="${curPt.x.toFixed(1)}" cy="${curPt.y.toFixed(1)}" r="3.5" fill="#4ecdc4" stroke="#1e120a" stroke-width="1.2"/>
    </svg>
  `;
}

class AlchemyViewerApp {
  private traces: AlchemyTrace[] = createEmbeddedDemos();
  private activeTraceIdx = 0;
  private currentFrameIdx = 0;
  private playing = false;
  private speed = 4; // ticks per second
  private drawerOpen = true;
  private tickAccumulator = 0;
  private lastRafMs = 0;

  private canvas: HTMLCanvasElement;
  private renderer: AlchemyCanvasRenderer;

  constructor() {
    this.canvas = $('alchemy-canvas') as HTMLCanvasElement;
    this.renderer = new AlchemyCanvasRenderer(this.canvas);

    this.bindUI();
    this.populateTraceSelect();
    this.loadInitialTraceFromUrlOrDefault();
    requestAnimationFrame((ms) => this.loop(ms));
  }

  private get trace(): AlchemyTrace {
    return this.traces[this.activeTraceIdx];
  }

  private get frame(): TickFrame {
    const idx = Math.max(0, Math.min(this.trace.frames.length - 1, this.currentFrameIdx));
    return this.trace.frames[idx];
  }

  private populateTraceSelect(): void {
    const sel = $('trace-select') as HTMLSelectElement;
    sel.innerHTML = '';
    this.traces.forEach((tr, i) => {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = tr.title;
      sel.appendChild(opt);
    });
    sel.value = String(this.activeTraceIdx);
  }

  private async loadInitialTraceFromUrlOrDefault(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const traceUrl = params.get('trace');
    if (traceUrl) {
      try {
        const res = await fetch(traceUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        const fileName = traceUrl.split('/').pop() || 'Remote Trace';
        const parsed = parseAlchemyJsonl(text, fileName.replace(/\.jsonl$/i, ''));
        this.traces.unshift(parsed);
        this.activeTraceIdx = 0;
        this.populateTraceSelect();
        // Start right at an exciting live automaton or peak tick for immediate visual punch!
        this.setFrame(this.findInterestingTick(parsed));
        return;
      } catch (err) {
        console.error('Failed to fetch ?trace= URL:', err);
      }
    }

    // Load the bundled real Modal GPT-6-Luna Gen 2 Transfer replay out of the box!
    try {
      const res = await fetch('./replays/luna-gen2-seed7.jsonl');
      if (res.ok) {
        const text = await res.text();
        const parsed = parseAlchemyJsonl(text, 'GPT-6-Luna: Gen 2 Transfer');
        parsed.title = 'GPT-6-Luna: Gen 2 Transfer & JS Automata (Seed 7)';
        this.traces.unshift(parsed);
        this.activeTraceIdx = 0;
        this.populateTraceSelect();
        this.setFrame(this.findInterestingTick(parsed));
        return;
      }
    } catch {
      // Fall back silently to embedded demos when bundled replay is unavailable
    }

    // Fallback: embedded demo at live brass automaton + Tier-3/4 active showcase tick
    this.setFrame(this.findInterestingTick(this.trace));
  }

  private findInterestingTick(tr: AlchemyTrace): number {
    if (tr.firstAutomatonTick > 0 && tr.firstAutomatonTick < tr.frames.length) {
      return Math.min(tr.frames.length - 1, Math.max(tr.firstAutomatonTick, Math.floor(tr.frames.length * 0.65)));
    }
    return Math.min(tr.frames.length - 1, Math.max(1, tr.peakTick));
  }

  private setFrame(idx: number): void {
    const clamped = Math.max(0, Math.min(this.trace.frames.length - 1, idx));
    this.currentFrameIdx = clamped;
    const slider = $('tick-slider') as HTMLInputElement;
    slider.max = String(Math.max(1, this.trace.frames.length - 1));
    slider.value = String(clamped);
    this.renderEventPips();
    this.syncHudAndDrawer();
  }

  private renderEventPips(): void {
    const wrap = $('event-pips');
    const maxIdx = Math.max(1, this.trace.frames.length - 1);
    const maxTick = Math.max(1, this.trace.frames[maxIdx]?.tick ?? this.trace.maxTicks);
    wrap.innerHTML = this.trace.pips
      .slice(0, 140)
      .map((p) => {
        const pct = Math.max(0, Math.min(100, (p.tick / maxTick) * 100));
        return `<span class="event-pip pip-${p.kind}" style="left:${pct.toFixed(2)}%" title="T${p.tick}: ${escapeHtml(p.label)}"></span>`;
      })
      .join('');
  }

  private syncHudAndDrawer(): void {
    const tr = this.trace;
    const f = this.frame;

    // Top HUD pills
    const modeBadge = $('hud-mode');
    if (tr.mode === 'transfer') {
      modeBadge.textContent = 'GEN 1→2 TRANSFER';
      modeBadge.className = 'badge badge-transfer';
    } else if (tr.mode === 'multi_lab') {
      modeBadge.textContent = 'MULTI-LAB';
      modeBadge.className = 'badge badge-multi';
    } else {
      modeBadge.textContent = 'SOLO';
      modeBadge.className = 'badge badge-solo';
    }

    $('hud-seed').textContent = `#${tr.seed}`;
    $('hud-tick').textContent = `T${String(f.tick).padStart(3, '0')}/${tr.maxTicks}`;
    $('hud-peak-rate').textContent = `${f.peak15tRate.toFixed(1)}/t`;
    $('hud-laws').textContent = `${f.lawsDiscovered}/${f.totalLaws}`;
    $('hud-myths').textContent = `${f.mythsRefuted}/${f.totalMyths}`;
    $('hud-gold').textContent = `${Math.round(f.gold)}g`;

    // Tab 1: Discovery & Experiments
    $('rx-count').textContent = String(f.recentReactions.length);
    const rxFeed = $('reaction-feed');
    if (f.recentReactions.length === 0) {
      rxFeed.innerHTML = '<div class="empty-note">No reactions logged yet. Advance timeline to inspect telemetry.</div>';
    } else {
      rxFeed.innerHTML = f.recentReactions
        .slice(0, 6)
        .map((r) => {
          const cls = r.blowout ? 'rx-card blowout' : r.yieldPct >= 85 ? 'rx-card optimal' : 'rx-card';
          const yieldChip = r.blowout
            ? `<span class="chip chip-danger">💥 BLOWOUT -${Math.round(r.benchDamage)} HP</span>`
            : `<span class="chip ${r.yieldPct >= 82 ? 'chip-ok' : 'chip-warn'}">${Math.round(r.yieldPct)}% YIELD (+${r.yieldQty})</span>`;
          const srcChip =
            r.source === 'automaton'
              ? `<span class="chip chip-auto">⚙ ${escapeHtml(r.automatonName ?? 'Auto')}</span>`
              : '';
          return `
            <div class="${cls}">
              <div class="rx-head">
                <span class="rx-title">${escapeHtml(r.outputName)}</span>
                <span class="rx-tick">T${r.tick} · ${escapeHtml(r.bench.replace('_', ' '))}</span>
              </div>
              <div class="rx-meta">
                <span class="chip">${escapeHtml(r.inputA)} + ${escapeHtml(r.inputB)}</span>
                <span class="chip">${Math.round(r.temp)}°</span>
                ${yieldChip}
                ${srcChip}
              </div>
              <div class="rx-hint">${escapeHtml(r.hint)}</div>
            </div>
          `;
        })
        .join('');
    }

    $('hyp-count').textContent = `${f.lawsDiscovered}/${f.totalLaws}`;
    const hypList = $('hypothesis-list');
    if (f.hypotheses.length === 0) {
      hypList.innerHTML = '<div class="empty-note">No hidden laws verified yet.</div>';
    } else {
      hypList.innerHTML = f.hypotheses
        .slice(0, 6)
        .map(
          (h) => `
          <div class="hyp-card">
            <div class="hyp-head">
              <span>★ T${h.tier} ${escapeHtml(h.compoundName)}</span>
              <span class="rx-tick">T${h.tick}</span>
            </div>
            <div class="hyp-formula">${escapeHtml(h.inputs[0])} + ${escapeHtml(h.inputs[1])} → ${escapeHtml(h.bench.replace('_', ' '))} @ ${Math.round(h.optimalTemp)}°</div>
          </div>
        `
        )
        .join('');
    }

    $('myth-badge').textContent = `${f.mythsRefuted}/${f.totalMyths} refuted`;
    const notesWrap = $('archivist-notes');
    if (f.notes.length === 0) {
      notesWrap.innerHTML = '<div class="empty-note">No Archivist notes in trace.</div>';
    } else {
      notesWrap.innerHTML = f.notes
        .map((n) => {
          const stamp = n.refuted
            ? '<span class="note-stamp stamp-refuted">✕ MYTH REFUTED</span>'
            : n.verifiedClue
            ? '<span class="note-stamp stamp-verified">✓ VERIFIED CLUE</span>'
            : '<span class="note-stamp stamp-unverified">UNVERIFIED</span>';
          return `
            <div class="note-card ${n.refuted ? 'refuted' : ''}">
              <div class="note-head">
                <span class="note-title">${escapeHtml(n.title)}</span>
                ${stamp}
              </div>
              <div class="note-body">${escapeHtml(n.text)}</div>
              ${n.correction ? `<div class="note-correction">→ ${escapeHtml(n.correction)}</div>` : ''}
            </div>
          `;
        })
        .join('');
    }

    // Tab 2: Automaton JS Code & Execution Log
    const activeAutoCount = f.automata.filter((a) => a.active).length;
    $('auto-status-pill').textContent =
      activeAutoCount > 0 ? `${activeAutoCount} Active` : f.automata.length > 0 ? 'Standby' : 'Not Deployed';
    const autoWrap = $('automaton-scripts');
    if (f.automata.length === 0) {
      autoWrap.innerHTML =
        '<div class="empty-note">No JS automaton deployed yet at T' +
        f.tick +
        '. Click <strong>⚙ Automaton</strong> below to jump to live code execution!</div>';
    } else {
      autoWrap.innerHTML = f.automata
        .map(
          (a) => `
          <div class="auto-card">
            <div class="auto-card-head">
              <span class="auto-name">⚙ ${escapeHtml(a.name)}</span>
              <span class="chip ${a.status === 'active' ? 'chip-auto' : a.status === 'error' || a.status === 'blocked' ? 'chip-danger' : ''}">${a.status.toUpperCase()}</span>
            </div>
            <div class="auto-meta-row">
              <span>Deployed T${a.deployedTick}</span>
              <span>·</span>
              <span>${a.lastRuntimeMs.toFixed(2)} ms/t</span>
              <span>·</span>
              <span>${a.totalActions} runs</span>
            </div>
            <pre class="code-block"><code>${highlightJs(a.code)}</code></pre>
          </div>
        `
        )
        .join('');
    }

    $('auto-log-count').textContent = String(f.automatonLogs.length);
    const logWrap = $('automaton-log');
    if (f.automatonLogs.length === 0) {
      logWrap.innerHTML = '<div class="empty-note">Awaiting sandboxed automaton tick logs…</div>';
    } else {
      logWrap.innerHTML = f.automatonLogs
        .slice(0, 12)
        .map(
          (lg) => `
          <div class="auto-log-item ${lg.error ? 'err' : ''}">
            <strong>T${lg.tick} [${escapeHtml(lg.name)}]</strong> (${lg.runtimeMs.toFixed(2)}ms) → ${escapeHtml(lg.actions.join(', '))}
          </div>
        `
        )
        .join('');
    }

    // Tab 3: Knowledge Transfer & Metrics
    const consPill = $('hud-conserved');
    consPill.textContent = f.conserved ? '✓ Conserved' : '⚠ Drift';
    consPill.className = f.conserved ? 'conserved-pill' : 'conserved-pill warn';
    consPill.title = f.conservationNote;

    $('rate-sparkline').innerHTML = renderRateSparklineSvg(tr.rateSeries, this.currentFrameIdx, tr.peakTick);
    $('total-score-pill').textContent = `${f.score.totalScore.toFixed(1)} pts`;

    const sb = f.score;
    $('score-breakdown').innerHTML = `
      <div class="score-row">
        <div class="score-row-head"><span>Peak 15t Value Rate (50%)</span><strong class="mono">${sb.peakRateScore.toFixed(1)} / 50</strong></div>
        <div class="score-bar-track"><div class="score-bar-fill" style="width:${Math.min(100, (sb.peakRateScore / 50) * 100)}%;background:#f2c96b"></div></div>
      </div>
      <div class="score-row">
        <div class="score-row-head"><span>Tier-4 &amp; Guild Orders (25%)</span><strong class="mono">${sb.masteryScore.toFixed(1)} / 25</strong></div>
        <div class="score-bar-track"><div class="score-bar-fill" style="width:${Math.min(100, (sb.masteryScore / 25) * 100)}%;background:#b388eb"></div></div>
      </div>
      <div class="score-row">
        <div class="score-row-head"><span>Laws &amp; Myth Refutation (25%)</span><strong class="mono">${sb.discoveryScore.toFixed(1)} / 25</strong></div>
        <div class="score-bar-track"><div class="score-bar-fill" style="width:${Math.min(100, (sb.discoveryScore / 25) * 100)}%;background:#4ecdc4"></div></div>
      </div>
    `;

    const tf = f.transfer;
    $('transfer-delta-pill').textContent = tf.generation === 2 ? 'GEN 2 GUIDED' : 'GEN 1 SOLO';
    const guidePanel = $('field-guide-panel');
    const deltasHtml =
      tf.peakRateDelta != null
        ? `
        <div class="transfer-deltas">
          <div class="delta-box">
            <div class="delta-val">+${tf.peakRateDelta.toFixed(1)}/t</div>
            <div class="delta-lbl">Peak Rate Δ</div>
          </div>
          <div class="delta-box">
            <div class="delta-val">${tf.ticksToFirstTier3Delta ?? 0}t</div>
            <div class="delta-lbl">First T3 Δ</div>
          </div>
          <div class="delta-box">
            <div class="delta-val">${tf.blowoutsAvoided ?? 0}</div>
            <div class="delta-lbl">Blowouts Saved</div>
          </div>
        </div>
      `
        : '';

    const guideText = tf.priorFieldGuide || tf.writtenFieldGuide;
    guidePanel.innerHTML =
      deltasHtml +
      (guideText
        ? `<div class="guide-parchment">${escapeHtml(guideText)}</div>`
        : '<div class="empty-note">No Gen 1 Field Guide written yet (<= 2,500 chars prose/tables).</div>');
  }

  private bindUI(): void {
    // Trace select
    $('trace-select').addEventListener('change', (e) => {
      const idx = Number((e.target as HTMLSelectElement).value);
      if (Number.isFinite(idx) && this.traces[idx]) {
        this.activeTraceIdx = idx;
        this.playing = false;
        $('btn-play').textContent = '▶';
        this.setFrame(this.findInterestingTick(this.traces[idx]));
      }
    });

    // File upload
    $('file-input').addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      await this.loadJsonlFile(file);
    });

    // Drag & Drop .jsonl
    const dropOverlay = $('drop-overlay');
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth++;
      dropOverlay.classList.remove('hidden');
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dropOverlay.classList.add('hidden');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      dragDepth = 0;
      dropOverlay.classList.add('hidden');
      const file = e.dataTransfer?.files?.[0];
      if (file) await this.loadJsonlFile(file);
    });

    // Drawer toggle & tabs
    const drawer = $('journal-drawer');
    const toggleDrawer = () => {
      this.drawerOpen = !this.drawerOpen;
      drawer.classList.toggle('collapsed', !this.drawerOpen);
    };
    $('btn-drawer-toggle').addEventListener('click', toggleDrawer);
    $('btn-drawer-close').addEventListener('click', toggleDrawer);

    document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        if (tab) $(`tab-${tab}`).classList.add('active');
      });
    });

    // Transport controls
    $('btn-play').addEventListener('click', () => this.togglePlay());
    $('btn-step-back').addEventListener('click', () => {
      this.playing = false;
      $('btn-play').textContent = '▶';
      this.setFrame(this.currentFrameIdx - 1);
    });
    $('btn-step-fwd').addEventListener('click', () => {
      this.playing = false;
      $('btn-play').textContent = '▶';
      this.setFrame(this.currentFrameIdx + 1);
    });

    document.querySelectorAll<HTMLButtonElement>('.speed-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.speed = Number(btn.dataset.speed) || 4;
        document.querySelectorAll('.speed-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
      });
    });

    $('tick-slider').addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      this.setFrame(val);
    });

    // Quick-jump event buttons
    $('btn-jump-blowout').addEventListener('click', () => {
      const idx = this.trace.frames.findIndex((fr) => fr.tick >= this.trace.firstBlowoutTick);
      this.setFrame(idx >= 0 ? idx : this.trace.firstBlowoutTick);
    });
    $('btn-jump-auto').addEventListener('click', () => {
      const target = Math.max(this.trace.firstAutomatonTick, this.trace.peakTick);
      const idx = this.trace.frames.findIndex((fr) => fr.tick >= target);
      this.setFrame(idx >= 0 ? idx : Math.min(this.trace.frames.length - 1, target));
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        this.togglePlay();
      } else if (e.code === 'ArrowRight') {
        this.setFrame(this.currentFrameIdx + 1);
      } else if (e.code === 'ArrowLeft') {
        this.setFrame(this.currentFrameIdx - 1);
      } else if (e.key.toLowerCase() === 'j') {
        toggleDrawer();
      }
    });

    // Interactive world hover tooltips (vats, workbenches, guild scrolls, discovery constellation!)
    const tooltip = $('world-tooltip');
    this.canvas.addEventListener('mousemove', (e) => {
      const hit = this.renderer.hitTest(e.clientX, e.clientY);
      if (!hit) {
        tooltip.classList.add('hidden');
        this.canvas.style.cursor = 'default';
        return;
      }
      this.canvas.style.cursor = 'pointer';
      tooltip.classList.remove('hidden');
      tooltip.innerHTML = `<div class="tt-title">${escapeHtml(hit.title)}</div><div>${escapeHtml(hit.body).replace(/\n/g, '<br/>')}</div>`;
      const tx = Math.min(window.innerWidth - 285, e.clientX + 16);
      const ty = Math.min(window.innerHeight - 130, e.clientY + 14);
      tooltip.style.left = `${tx}px`;
      tooltip.style.top = `${ty}px`;
    });
    this.canvas.addEventListener('mouseleave', () => {
      tooltip.classList.add('hidden');
    });
  }

  private togglePlay(): void {
    this.playing = !this.playing;
    $('btn-play').textContent = this.playing ? '⏸' : '▶';
    if (this.playing && this.currentFrameIdx >= this.trace.frames.length - 1) {
      this.setFrame(0);
    }
  }

  private async loadJsonlFile(file: File): Promise<void> {
    try {
      const text = await file.text();
      const parsed = parseAlchemyJsonl(text, file.name.replace(/\.jsonl$/i, ''));
      this.traces.unshift(parsed);
      this.activeTraceIdx = 0;
      this.populateTraceSelect();
      this.setFrame(this.findInterestingTick(parsed));
    } catch (err) {
      console.error('Failed to parse dropped JSONL trace:', err);
    }
  }

  private loop(nowMs: number): void {
    const dt = this.lastRafMs ? Math.min(0.1, (nowMs - this.lastRafMs) / 1000) : 0.016;
    this.lastRafMs = nowMs;

    if (this.playing) {
      this.tickAccumulator += dt * this.speed;
      if (this.tickAccumulator >= 1) {
        const steps = Math.floor(this.tickAccumulator);
        this.tickAccumulator -= steps;
        if (this.currentFrameIdx + steps >= this.trace.frames.length - 1) {
          this.setFrame(this.trace.frames.length - 1);
          this.playing = false;
          $('btn-play').textContent = '▶';
        } else {
          this.setFrame(this.currentFrameIdx + steps);
        }
      }
    }

    this.renderer.render(this.trace, this.frame, {
      drawerOpen: this.drawerOpen,
      timeSec: nowMs / 1000,
      tickProgress: this.tickAccumulator,
    });

    requestAnimationFrame((ms) => this.loop(ms));
  }
}

new AlchemyViewerApp();
