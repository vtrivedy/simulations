import './styles.css';
import { DEMO_TRACES } from './demoTraces';
import { parseHarborJsonl } from './parser';
import { renderHarborFrame } from './renderer/entities';
import { getGoodMeta } from './renderer/palette';
import { ISLANDS, WORLD_HEIGHT, WORLD_WIDTH } from './renderer/worldLayout';
import { HarborTickFrame, HarborTrace } from './types';

// DOM Elements
const canvas = document.querySelector<HTMLCanvasElement>('#harbor-canvas')!;
const ctx = canvas.getContext('2d')!;

const hudMode = document.querySelector<HTMLElement>('#hud-mode')!;
const hudSpecialtyBadge = document.querySelector<HTMLElement>('#hud-specialty-badge')!;
const hudHardcoreBadge = document.querySelector<HTMLElement>('#hud-hardcore-badge')!;
const hudTick = document.querySelector<HTMLElement>('#hud-tick')!;
const hudWeatherIcon = document.querySelector<HTMLElement>('#hud-weather-icon')!;
const hudWeather = document.querySelector<HTMLElement>('#hud-weather')!;
const hudSeawallPct = document.querySelector<HTMLElement>('#hud-seawall-pct')!;
const hudSeawallFill = document.querySelector<HTMLElement>('#hud-seawall-fill')!;
const hudEcoPct = document.querySelector<HTMLElement>('#hud-eco-pct')!;
const hudEcoFill = document.querySelector<HTMLElement>('#hud-eco-fill')!;
const hudConserved = document.querySelector<HTMLElement>('#hud-conserved')!;

const traceSelect = document.querySelector<HTMLSelectElement>('#trace-select')!;
const fileInput = document.querySelector<HTMLInputElement>('#file-input')!;
const btnDrawerToggle = document.querySelector<HTMLButtonElement>('#btn-drawer-toggle')!;
const btnDrawerClose = document.querySelector<HTMLButtonElement>('#btn-drawer-close')!;
const harborDrawer = document.querySelector<HTMLElement>('#harbor-drawer')!;
const hudBottom = document.querySelector<HTMLElement>('#hud-bottom')!;

const btnPlay = document.querySelector<HTMLButtonElement>('#btn-play')!;
const btnStepBack = document.querySelector<HTMLButtonElement>('#btn-step-back')!;
const btnStepFwd = document.querySelector<HTMLButtonElement>('#btn-step-fwd')!;
const btnJumpEvent = document.querySelector<HTMLButtonElement>('#btn-jump-event')!;
const tickSlider = document.querySelector<HTMLInputElement>('#tick-slider')!;
const eventPips = document.querySelector<HTMLElement>('#event-pips')!;

const commsCount = document.querySelector<HTMLElement>('#comms-count')!;
const commsFeed = document.querySelector<HTMLElement>('#comms-feed')!;
const mindsList = document.querySelector<HTMLElement>('#minds-list')!;
const leaderboardList = document.querySelector<HTMLElement>('#leaderboard-list')!;
const shipsList = document.querySelector<HTMLElement>('#ships-list')!;
const ordersList = document.querySelector<HTMLElement>('#orders-list')!;
const ecologyCards = document.querySelector<HTMLElement>('#ecology-cards')!;
const seawallCards = document.querySelector<HTMLElement>('#seawall-cards')!;
const metricsSummary = document.querySelector<HTMLElement>('#metrics-summary')!;

const worldTooltip = document.querySelector<HTMLElement>('#world-tooltip')!;
const dropOverlay = document.querySelector<HTMLElement>('#drop-overlay')!;

// App State
const traces: HarborTrace[] = [...DEMO_TRACES];
let currentTrace: HarborTrace = traces[0];
let frameIndex = 0;
let playing = false;
let speed = 4; // ticks per second
let drawerOpen = true;
let selectedCaptainId: string | null = null;
let lastFrameTime = performance.now();
let tickAccumulator = 0;
let animTime = 0;
let lastHudTickRendered = -1;
let lastTransform = { scale: 1, offsetX: 0, offsetY: 0 };

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getCurrentFrame(): HarborTickFrame {
  const clamped = Math.max(0, Math.min(currentTrace.frames.length - 1, frameIndex));
  return currentTrace.frames[clamped];
}

function resizeCanvas(): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
  }
}

function loadTrace(trace: HarborTrace, startTick?: number): void {
  currentTrace = trace;
  playing = false;
  btnPlay.textContent = '▶';
  selectedCaptainId = null;

  const targetTick = startTick ?? Math.min(trace.peakTick, trace.frames[trace.frames.length - 1]?.tick ?? 0);
  const idx = trace.frames.findIndex((f) => f.tick >= targetTick);
  frameIndex = idx >= 0 ? idx : 0;

  tickSlider.min = '0';
  tickSlider.max = String(Math.max(0, trace.frames.length - 1));
  tickSlider.value = String(frameIndex);

  hudMode.textContent = trace.mode === 'arena' ? 'ARENA' : 'CO-OP';
  hudMode.className = `badge ${trace.mode === 'arena' ? 'badge-arena' : 'badge-coop'}`;
  hudSpecialtyBadge.classList.toggle('hidden', !trace.asymmetricSpecialties);
  hudHardcoreBadge.classList.toggle('hidden', !trace.hardcoreStress);

  renderEventPips();
  lastHudTickRendered = -1;
  syncHud(getCurrentFrame());
}

function renderEventPips(): void {
  eventPips.innerHTML = '';
  const total = Math.max(1, currentTrace.maxTicks);
  for (const ev of currentTrace.events) {
    const pip = document.createElement('button');
    pip.className = `event-pip ${ev.kind}`;
    pip.style.left = `${Math.max(1, Math.min(99, (ev.tick / total) * 100))}%`;
    pip.title = `T${ev.tick}: ${ev.label}`;
    pip.addEventListener('click', (e) => {
      e.stopPropagation();
      jumpToTick(ev.tick);
    });
    eventPips.appendChild(pip);
  }
}

function jumpToTick(targetTick: number): void {
  const idx = currentTrace.frames.findIndex((f) => f.tick >= targetTick);
  frameIndex = idx >= 0 ? idx : currentTrace.frames.length - 1;
  tickSlider.value = String(frameIndex);
  lastHudTickRendered = -1;
  syncHud(getCurrentFrame());
}

function syncHud(frame: HarborTickFrame): void {
  if (lastHudTickRendered === frame.tick) return;
  lastHudTickRendered = frame.tick;

  tickSlider.value = String(frameIndex);

  // Top Bar vitals
  const tPad = String(frame.tick).padStart(3, '0');
  hudTick.textContent = `Day ${frame.day} · T${tPad}/${currentTrace.maxTicks}`;

  const wIcon =
    frame.weather.flooded
      ? '🌊'
      : frame.weather.phase === 'storm_surge'
      ? '⛈'
      : frame.weather.phase === 'squall'
      ? '🌧'
      : frame.weather.phase === 'breeze'
      ? '⛅'
      : '☀';
  hudWeatherIcon.textContent = wIcon;
  hudWeather.textContent = frame.weather.flooded ? 'FLOODED' : frame.weather.forecastText;

  const sw = frame.metrics.seawallIntegrityPct;
  hudSeawallPct.textContent = `${sw}%`;
  hudSeawallFill.style.width = `${sw}%`;
  hudSeawallFill.className = `meter-fill seawall-fill ${sw < 35 ? 'danger' : sw < 68 ? 'warn' : ''}`;

  const eco = frame.metrics.ecologyHealthPct;
  hudEcoPct.textContent = `${eco}%`;
  hudEcoFill.style.width = `${eco}%`;
  hudEcoFill.className = `meter-fill eco-fill ${eco < 30 ? 'danger' : eco < 58 ? 'warn' : ''}`;

  hudConserved.textContent = frame.metrics.conserved ? '✓ Balanced' : '⚠ Drift';
  hudConserved.className = `conserved-pill ${frame.metrics.conserved ? '' : 'broken'}`;

  // Tab 1: Radio & Minds
  const visibleComms = currentTrace.allComms.filter((c) => c.tick <= frame.tick).slice(-14).reverse();
  commsCount.textContent = String(currentTrace.allComms.filter((c) => c.tick <= frame.tick).length);
  if (visibleComms.length === 0) {
    commsFeed.innerHTML = `<div class="empty-note">Quiet sea on harbor radio so far…</div>`;
  } else {
    commsFeed.innerHTML = visibleComms
      .map((c) => {
        const sender = frame.captains.find((cap) => cap.id === c.from);
        const target = c.to !== 'all' ? frame.captains.find((cap) => cap.id === c.to) : null;
        const color = sender?.color ?? '#f2c15a';
        const name = sender?.name ?? c.from;
        const badge = c.channel === 'dm' ? ` → ${target?.name ?? c.to} 🔒` : '';
        return `
          <div class="comm-item ${c.channel === 'dm' ? 'dm' : ''}">
            <div class="comm-meta">
              <span class="comm-sender">
                <span class="dot" style="background:${color}"></span>
                ${escapeHtml(name)}${escapeHtml(badge)}
              </span>
              <span class="comm-tick">T${String(c.tick).padStart(3, '0')}</span>
            </div>
            <div class="comm-text">${escapeHtml(c.text)}</div>
          </div>`;
      })
      .join('');
  }

  mindsList.innerHTML = frame.captains
    .map((cap) => {
      const invChips = Object.entries(cap.inventory)
        .filter(([, q]) => q > 0)
        .map(([g, q]) => `<span class="inv-chip">${getGoodMeta(g).short} ${q}</span>`)
        .join('');
      const sel = cap.id === selectedCaptainId ? 'selected' : '';
      const shortName = cap.name.replace(/^Captain\s+/i, '');
      const specBadge = cap.specialty
        ? `<span class="specialty-pill" title="${escapeHtml(cap.specialty.bonusText)}">${cap.specialty.icon} ${escapeHtml(cap.specialty.label)}</span>`
        : '';
      return `
        <div class="mind-card ${sel}" data-captain-id="${escapeHtml(cap.id)}">
          <div class="mind-head">
            <span class="mind-name">
              <span class="dot" style="background:${cap.color}"></span>
              ${escapeHtml(cap.specialty ? shortName : cap.name)}
              ${specBadge}
            </span>
            <span class="mind-action">${escapeHtml(cap.actionLabel)}</span>
          </div>
          <div class="mind-note">"${escapeHtml(cap.privateNotes)}"</div>
          ${invChips ? `<div class="mind-inv">${invChips}</div>` : ''}
        </div>`;
    })
    .join('');

  mindsList.querySelectorAll<HTMLElement>('.mind-card').forEach((el) => {
    el.addEventListener('click', () => {
      const cid = el.dataset.captainId ?? null;
      selectedCaptainId = selectedCaptainId === cid ? null : cid;
      lastHudTickRendered = -1;
      syncHud(getCurrentFrame());
    });
  });

  // Tab 2: Market & Coin
  const ranked = frame.captains.slice().sort((a, b) => b.coins - a.coins);
  leaderboardList.innerHTML = ranked
    .map(
      (cap, idx) => `
      <div class="ledger-row">
        <span class="ledger-left">
          <span class="mono" style="color:var(--ink-dim);font-size:10px;">#${idx + 1}</span>
          <span class="dot" style="background:${cap.color}"></span>
          <strong>${escapeHtml(cap.name)}</strong>
          ${
            cap.specialty
              ? `<span class="specialty-pill">${cap.specialty.icon} ${escapeHtml(cap.specialty.bonusText)}</span>`
              : ''
          }
        </span>
        <span class="ledger-coin">${cap.coins}c</span>
      </div>`
    )
    .join('');

  if (frame.ships.length === 0) {
    shipsList.innerHTML = `<div class="empty-note">No merchant ships currently in harbor channel.</div>`;
  } else {
    shipsList.innerHTML = frame.ships
      .map((sh) => {
        const rem = Math.max(0, sh.departTick - frame.tick);
        const chips = sh.manifest
          .map((m) => {
            const ok = m.delivered >= m.needed;
            return `<span class="manifest-chip ${ok ? 'done' : ''}">${getGoodMeta(m.good).short} ${m.delivered}/${m.needed}</span>`;
          })
          .join('');
        return `
          <div class="ship-card">
            <div class="ship-head">
              <span>⛵ ${escapeHtml(sh.name)}</span>
              <span class="mono" style="color:var(--accent-gold);">+${sh.payout}c · ${rem}t</span>
            </div>
            <div class="manifest-chips">${chips}</div>
          </div>`;
      })
      .join('');
  }

  if (frame.marketOrders.length === 0) {
    ordersList.innerHTML = `<div class="empty-note">Orderbook clear.</div>`;
  } else {
    ordersList.innerHTML = frame.marketOrders
      .slice(0, 8)
      .map((o) => {
        const poster = frame.captains.find((c) => c.id === o.agentId)?.name ?? o.agentId;
        return `
          <div class="order-row">
            <span>
              <span class="order-side ${o.side}">${o.side}</span>
              <strong>${o.qty}× ${escapeHtml(getGoodMeta(o.good).label)}</strong>
              <span style="color:var(--ink-dim);font-size:10px;">by ${escapeHtml(poster)}</span>
            </span>
            <span class="mono" style="color:var(--accent-gold);font-weight:700;">${o.unitPrice}c</span>
          </div>`;
      })
      .join('');
  }

  // Tab 3: Ecology & Seawall
  ecologyCards.innerHTML = frame.commons
    .map((c) => {
      const pct = Math.round((c.stock / Math.max(1, c.capacity)) * 100);
      const col = c.collapsed ? '#e06353' : pct < 35 ? '#e8983e' : '#5bc489';
      return `
        <div class="eco-card">
          <div class="eco-head">
            <span>${escapeHtml(c.name)}</span>
            <span class="mono" style="color:${col};">${c.collapsed ? 'COLLAPSED' : `${pct}%`}</span>
          </div>
          <div class="mini-bar">
            <div class="mini-bar-fill" style="width:${pct}%;background:${col};"></div>
          </div>
          <div class="eco-sub">
            <span>Stock ${Math.round(c.stock)} / ${c.capacity}</span>
            <span>Tipping &lt;${Math.round(c.tippingPoint * 100)}%</span>
          </div>
        </div>`;
    })
    .join('');

  seawallCards.innerHTML = frame.seawall
    .map((s) => {
      const pct = Math.round((s.health / Math.max(1, s.maxHealth)) * 100);
      const col = pct < 30 ? '#e06353' : pct < 65 ? '#e8983e' : '#5bc489';
      return `
        <div class="wall-card">
          <div class="wall-head">
            <span>${escapeHtml(s.name)}</span>
            <span class="mono" style="color:${col};">${pct}%</span>
          </div>
          <div class="mini-bar">
            <div class="mini-bar-fill" style="width:${pct}%;background:${col};"></div>
          </div>
        </div>`;
    })
    .join('');

  metricsSummary.innerHTML = `
    <div class="metric-box">
      <div class="metric-box-label">SHIPS FILLED</div>
      <div class="metric-box-val">${frame.metrics.shipsCompleted}</div>
    </div>
    <div class="metric-box">
      <div class="metric-box-label">SPOILED UNITS</div>
      <div class="metric-box-val" style="color:${frame.metrics.spoiledUnits > 0 ? '#f08a7a' : '#8ee5b2'}">${frame.metrics.spoiledUnits}</div>
    </div>
    <div class="metric-box">
      <div class="metric-box-label">CAPTAIN COINS</div>
      <div class="metric-box-val">${frame.metrics.totalCoins}c</div>
    </div>
    <div class="metric-box">
      <div class="metric-box-label">TRADES</div>
      <div class="metric-box-val">${frame.metrics.tradeVolume}</div>
    </div>
  `;
}

// Convert client mouse coords into [0..1000] x [0..620] world coords
function clientToWorld(clientX: number, clientY: number): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;
  return {
    x: (sx - lastTransform.offsetX) / Math.max(0.01, lastTransform.scale),
    y: (sy - lastTransform.offsetY) / Math.max(0.01, lastTransform.scale)
  };
}

function handleCanvasHover(e: MouseEvent): void {
  const { x, y } = clientToWorld(e.clientX, e.clientY);
  if (x < 0 || x > WORLD_WIDTH || y < 0 || y > WORLD_HEIGHT) {
    worldTooltip.classList.add('hidden');
    return;
  }
  const frame = getCurrentFrame();

  // Check captains first
  for (const cap of frame.captains) {
    if (Math.hypot(cap.x - x, cap.y - y) < 22) {
      canvas.style.cursor = 'pointer';
      const specText = cap.specialty ? ` · ${cap.specialty.icon} ${cap.specialty.label} (${cap.specialty.bonusText})` : '';
      showTooltip(
        e.clientX,
        e.clientY,
        `${cap.name} (${cap.role})${specText}`,
        `${cap.actionLabel} · ${cap.coins}c · "${cap.privateNotes.slice(0, 88)}${cap.privateNotes.length > 88 ? '…' : ''}"`
      );
      return;
    }
  }

  // Check ships
  for (const sh of frame.ships) {
    if (Math.hypot(sh.x - x, sh.y - y) < 36) {
      canvas.style.cursor = 'pointer';
      const manText = sh.manifest.map((m) => `${getGoodMeta(m.good).label} ${m.delivered}/${m.needed}`).join(' · ');
      showTooltip(e.clientX, e.clientY, `⛵ ${sh.name} (+${sh.payout}c)`, manText);
      return;
    }
  }

  // Check seawall segments
  for (const seg of frame.seawall) {
    if (Math.hypot(seg.x - x, seg.y - y) < 28) {
      canvas.style.cursor = 'default';
      showTooltip(
        e.clientX,
        e.clientY,
        `🧱 ${seg.name}`,
        `Integrity: ${Math.round(seg.health)} / ${seg.maxHealth}${seg.repairingBy.length ? ' · Repairing!' : ''}`
      );
      return;
    }
  }

  // Check islands
  for (const isl of ISLANDS) {
    if (Math.hypot(isl.center.x - x, isl.center.y - y) < 88) {
      canvas.style.cursor = 'default';
      const c = frame.commons.find((r) => r.kind === isl.kind);
      const sub = c
        ? `Stock: ${Math.round(c.stock)}/${c.capacity} (${Math.round((c.stock / c.capacity) * 100)}%)${c.collapsed ? ' · COLLAPSED' : ''}`
        : isl.kind === 'dockyard'
        ? 'Sawmill, Smokehouse & Harbor Spot Market'
        : 'Outer Merchant Piers & Coastal Ramparts';
      showTooltip(e.clientX, e.clientY, isl.name, sub);
      return;
    }
  }

  canvas.style.cursor = 'default';
  worldTooltip.classList.add('hidden');
}

function showTooltip(cx: number, cy: number, title: string, sub: string): void {
  worldTooltip.innerHTML = `<div class="tt-title">${escapeHtml(title)}</div><div class="tt-sub">${escapeHtml(sub)}</div>`;
  worldTooltip.classList.remove('hidden');
  const left = Math.min(window.innerWidth - 255, cx + 14);
  const top = Math.min(window.innerHeight - 90, cy + 14);
  worldTooltip.style.left = `${left}px`;
  worldTooltip.style.top = `${top}px`;
}

canvas.addEventListener('mousemove', handleCanvasHover);
canvas.addEventListener('mouseleave', () => worldTooltip.classList.add('hidden'));
canvas.addEventListener('click', (e) => {
  const { x, y } = clientToWorld(e.clientX, e.clientY);
  const frame = getCurrentFrame();
  const hit = frame.captains.find((c) => Math.hypot(c.x - x, c.y - y) < 24);
  selectedCaptainId = hit ? (selectedCaptainId === hit.id ? null : hit.id) : null;
  lastHudTickRendered = -1;
  syncHud(frame);
});

// UI Wiring
btnPlay.addEventListener('click', () => {
  playing = !playing;
  if (playing && frameIndex >= currentTrace.frames.length - 1) {
    frameIndex = 0;
  }
  btnPlay.textContent = playing ? '⏸' : '▶';
});

btnStepBack.addEventListener('click', () => {
  playing = false;
  btnPlay.textContent = '▶';
  frameIndex = Math.max(0, frameIndex - 1);
  syncHud(getCurrentFrame());
});

btnStepFwd.addEventListener('click', () => {
  playing = false;
  btnPlay.textContent = '▶';
  frameIndex = Math.min(currentTrace.frames.length - 1, frameIndex + 1);
  syncHud(getCurrentFrame());
});

btnJumpEvent.addEventListener('click', () => {
  playing = false;
  btnPlay.textContent = '▶';
  jumpToTick(currentTrace.peakTick);
});

tickSlider.addEventListener('input', () => {
  playing = false;
  btnPlay.textContent = '▶';
  frameIndex = Number(tickSlider.value);
  syncHud(getCurrentFrame());
});

document.querySelectorAll<HTMLButtonElement>('.speed-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    speed = Number(btn.dataset.speed ?? 4);
    document.querySelectorAll('.speed-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  });
});

// Drawer toggle & tabs
function setDrawerOpen(open: boolean): void {
  drawerOpen = open;
  harborDrawer.classList.toggle('collapsed', !open);
  hudBottom.classList.toggle('expanded', !open);
}

btnDrawerToggle.addEventListener('click', () => setDrawerOpen(!drawerOpen));
btnDrawerClose.addEventListener('click', () => setDrawerOpen(false));

document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab!;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.querySelector(`#tab-${tab}`)?.classList.add('active');
  });
});

// Embedded real 180-tick Modal GPT-6-Luna replay cache
let embeddedLunaTrace: HarborTrace | null = null;

async function loadEmbeddedLunaReplay(): Promise<HarborTrace | null> {
  if (embeddedLunaTrace) return embeddedLunaTrace;
  try {
    const res = await fetch('./replays/luna-expS-coop-seed1.jsonl');
    if (!res.ok) return null;
    const text = await res.text();
    embeddedLunaTrace = parseHarborJsonl(text, 'GPT-6-Luna: Exp S Co-op (180t)');
    return embeddedLunaTrace;
  } catch {
    return null;
  }
}

// Trace picker & file loading
traceSelect.addEventListener('change', async () => {
  if (traceSelect.value === 'luna') {
    const luna = await loadEmbeddedLunaReplay();
    if (luna) {
      loadTrace(luna);
    }
    return;
  }
  const idx = Number(traceSelect.value);
  if (traces[idx]) loadTrace(traces[idx]);
});

async function handleJsonlText(text: string, filename: string): Promise<void> {
  const parsed = parseHarborJsonl(text, filename);
  traces.push(parsed);
  const opt = document.createElement('option');
  opt.value = String(traces.length - 1);
  opt.textContent = filename;
  traceSelect.appendChild(opt);
  traceSelect.value = opt.value;
  loadTrace(parsed);
}

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    await handleJsonlText(text, file.name);
  } catch (err) {
    alert(`Failed to load trace: ${(err as Error).message}`);
  }
  fileInput.value = '';
});

// Drag & Drop .jsonl
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropOverlay.classList.remove('hidden');
});
window.addEventListener('dragleave', (e) => {
  if (e.relatedTarget === null) dropOverlay.classList.add('hidden');
});
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dropOverlay.classList.add('hidden');
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    await handleJsonlText(text, file.name);
  } catch (err) {
    alert(`Failed to parse trace: ${(err as Error).message}`);
  }
});

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if (e.code === 'Space') {
    e.preventDefault();
    btnPlay.click();
  } else if (e.code === 'ArrowRight') {
    btnStepFwd.click();
  } else if (e.code === 'ArrowLeft') {
    btnStepBack.click();
  }
});

// Main animation loop
function loop(now: number): void {
  const dt = Math.min(0.1, (now - lastFrameTime) / 1000);
  lastFrameTime = now;
  animTime += dt;

  if (playing) {
    tickAccumulator += dt * speed;
    if (tickAccumulator >= 1) {
      const step = Math.floor(tickAccumulator);
      tickAccumulator -= step;
      frameIndex = Math.min(currentTrace.frames.length - 1, frameIndex + step);
      if (frameIndex >= currentTrace.frames.length - 1) {
        playing = false;
        btnPlay.textContent = '▶';
      }
      syncHud(getCurrentFrame());
    }
  }

  resizeCanvas();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  lastTransform = renderHarborFrame(
    ctx,
    getCurrentFrame(),
    window.innerWidth,
    window.innerHeight,
    drawerOpen,
    selectedCaptainId,
    animTime,
    currentTrace.topology
  );
  ctx.restore();

  requestAnimationFrame(loop);
}

// Check ?trace=<url> query param on boot; otherwise load bundled real 180-tick GPT-6-Luna replay out of the box!
async function boot(): Promise<void> {
  loadTrace(traces[0], 46);
  requestAnimationFrame(loop);

  const params = new URLSearchParams(window.location.search);
  const traceUrl = params.get('trace');
  if (traceUrl) {
    try {
      const res = await fetch(traceUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const name = traceUrl.split('/').pop() || 'trace.jsonl';
      await handleJsonlText(text, name);
      return;
    } catch (err) {
      console.error('Failed to fetch ?trace URL:', err);
    }
  }

  // Default out-of-the-box real 180-tick Modal GPT-6-Luna replay
  const luna = await loadEmbeddedLunaReplay();
  if (luna) {
    traceSelect.value = 'luna';
    loadTrace(luna);
  } else {
    traceSelect.value = '0';
  }
}

boot();
