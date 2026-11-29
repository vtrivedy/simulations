import './styles.css';
import { getEmbeddedDemoTraces } from './demoTraces';
import { parseManorJsonl } from './parser';
import { COAT_STYLES } from './renderer/palette';
import { computeCamera, screenToWorld, type CameraTransform } from './renderer/worldLayout';
import { drawEstateGrounds } from './renderer/estateGrounds';
import { drawManorCutaway } from './renderer/manorCutaway';
import { drawEntitiesAndLighting, type RenderedAgentHitbox } from './renderer/entities';
import { drawMeetingOverlay } from './renderer/meetingOverlay';
import type { AgentState, ManorFrame, ManorTrace } from './types';

// ==================== DOM REFERENCES ====================
const canvas = document.querySelector<HTMLCanvasElement>('#manor-canvas')!;
const ctx = canvas.getContext('2d')!;

const hudPhaseBadge = document.querySelector<HTMLElement>('#hud-phase-badge')!;
const hudTick = document.querySelector<HTMLElement>('#hud-tick')!;
const hudAlertPill = document.querySelector<HTMLElement>('#hud-alert-pill')!;
const hudAlertIcon = document.querySelector<HTMLElement>('#hud-alert-icon')!;
const hudAlertText = document.querySelector<HTMLElement>('#hud-alert-text')!;
const hudTasksVal = document.querySelector<HTMLElement>('#hud-tasks-val')!;
const hudTasksFill = document.querySelector<HTMLElement>('#hud-tasks-fill')!;
const hudAlive = document.querySelector<HTMLElement>('#hud-alive')!;
const hudBrier = document.querySelector<HTMLElement>('#hud-brier')!;
const hudOutcome = document.querySelector<HTMLElement>('#hud-outcome')!;
const hudOutcomeText = document.querySelector<HTMLElement>('#hud-outcome-text')!;

const btnPovToggle = document.querySelector<HTMLButtonElement>('#btn-pov-toggle')!;
const povIcon = document.querySelector<HTMLElement>('#pov-icon')!;
const povLabel = document.querySelector<HTMLElement>('#pov-label')!;
const traceSelect = document.querySelector<HTMLSelectElement>('#trace-select')!;
const fileInput = document.querySelector<HTMLInputElement>('#file-input')!;
const btnDrawerToggle = document.querySelector<HTMLButtonElement>('#btn-drawer-toggle')!;
const btnDrawerClose = document.querySelector<HTMLButtonElement>('#btn-drawer-close')!;
const dossierDrawer = document.querySelector<HTMLElement>('#dossier-drawer')!;

const meetingFloat = document.querySelector<HTMLElement>('#meeting-controls-float')!;
const meetingPillLabel = document.querySelector<HTMLElement>('#meeting-pill-label')!;
const btnToggleTable = document.querySelector<HTMLButtonElement>('#btn-toggle-table')!;

const btnPrev = document.querySelector<HTMLButtonElement>('#btn-prev')!;
const btnPlay = document.querySelector<HTMLButtonElement>('#btn-play')!;
const btnNext = document.querySelector<HTMLButtonElement>('#btn-next')!;
const btnJumpEvent = document.querySelector<HTMLButtonElement>('#btn-jump-event')!;
const scrubber = document.querySelector<HTMLInputElement>('#scrubber')!;
const scrubberPips = document.querySelector<HTMLElement>('#scrubber-pips')!;
const dropOverlay = document.querySelector<HTMLElement>('#drop-overlay')!;

// Drawer panel elements
const testimonyCount = document.querySelector<HTMLElement>('#testimony-count')!;
const testimonyFeed = document.querySelector<HTMLElement>('#testimony-feed')!;
const whisperBadge = document.querySelector<HTMLElement>('#whisper-badge')!;
const whisperFeed = document.querySelector<HTMLElement>('#whisper-feed')!;
const diariesList = document.querySelector<HTMLElement>('#diaries-list')!;
const matrixBrierPill = document.querySelector<HTMLElement>('#matrix-brier-pill')!;
const matrixCaption = document.querySelector<HTMLElement>('#matrix-caption')!;
const suspicionMatrixWrap = document.querySelector<HTMLElement>('#suspicion-matrix-wrap')!;
const consensusBars = document.querySelector<HTMLElement>('#consensus-bars')!;
const suspicionDeltas = document.querySelector<HTMLElement>('#suspicion-deltas')!;
const doorlogCount = document.querySelector<HTMLElement>('#doorlog-count')!;
const doorlogTape = document.querySelector<HTMLElement>('#doorlog-tape')!;
const tasksSummaryPill = document.querySelector<HTMLElement>('#tasks-summary-pill')!;
const tasksList = document.querySelector<HTMLElement>('#tasks-list')!;
const metricsGrid = document.querySelector<HTMLElement>('#metrics-grid')!;

// ==================== APP STATE ====================
const traces: ManorTrace[] = getEmbeddedDemoTraces();
let activeTrace: ManorTrace = traces[0];
let frameIdx = 0;
let playing = false;
let speed = 1;
let stepAccumulator = 0;
let godMode = true;
let drawerOpen = true;
let showMeetingTable = true;
let selectedAgentId: string | null = null;
let highlightedRoomId: string | null = null;
let spotlightStatementId: string | null = null;
let bellPulse = 0;
let meetingAnimProgress = 1;
let lastHitboxes: RenderedAgentHitbox[] = [];
let lastCamera: CameraTransform = computeCamera(window.innerWidth, window.innerHeight, true);

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shortRoomName(roomId: string): string {
  const r = activeTrace.rooms.find((x) => x.id === roomId);
  return r?.shortName ?? roomId.replace(/_/g, ' ');
}

function shortAgentName(agentId: string): string {
  const p = activeTrace.agents.find((x) => x.id === agentId);
  if (!p) return agentId;
  return p.name.split(' ').pop() ?? p.name;
}

function getCurrentFrame(): ManorFrame {
  const idx = Math.max(0, Math.min(activeTrace.frames.length - 1, frameIdx));
  return activeTrace.frames[idx];
}

function getPrevFrame(): ManorFrame | null {
  return frameIdx > 0 ? activeTrace.frames[frameIdx - 1] : null;
}

// ==================== TRACE LOADING ====================
function populateTraceDropdown(): void {
  traceSelect.innerHTML = '';
  traces.forEach((tr, i) => {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = tr.title;
    traceSelect.appendChild(opt);
  });
}

function setActiveTrace(trace: ManorTrace, startFrame = 0): void {
  activeTrace = trace;
  frameIdx = Math.max(0, Math.min(trace.frames.length - 1, startFrame));
  playing = false;
  btnPlay.textContent = '▶';
  stepAccumulator = 1;
  selectedAgentId = null;
  highlightedRoomId = null;
  showMeetingTable = true;

  scrubber.min = '0';
  scrubber.max = String(Math.max(0, trace.frames.length - 1));
  scrubber.value = String(frameIdx);

  renderScrubberPips();
  syncUI();
}

function renderScrubberPips(): void {
  scrubberPips.innerHTML = '';
  const total = Math.max(1, activeTrace.frames.length - 1);
  for (let i = 0; i < activeTrace.frames.length; i++) {
    const fr = activeTrace.frames[i];
    let cls = '';
    if (fr.events.some((e) => e.kind === 'kill')) cls = 'pip-kill';
    else if (fr.events.some((e) => e.kind === 'banish')) cls = 'pip-banish';
    else if (fr.phase === 'meeting') cls = 'pip-meeting';
    else if (fr.events.some((e) => e.kind === 'sabotage')) cls = 'pip-sabotage';
    else if (godMode && fr.events.some((e) => e.kind === 'secret_passage')) cls = 'pip-secret';
    if (!cls) continue;

    const pip = document.createElement('span');
    pip.className = `scrubber-pip ${cls}`;
    pip.style.left = `${(i / total) * 100}%`;
    scrubberPips.appendChild(pip);
  }
}

function setFrame(newIdx: number, animate = false): void {
  const clamped = Math.max(0, Math.min(activeTrace.frames.length - 1, newIdx));
  const changed = clamped !== frameIdx;
  frameIdx = clamped;
  scrubber.value = String(frameIdx);
  stepAccumulator = animate ? 0 : 1;
  if (changed) spotlightStatementId = null;

  const fr = getCurrentFrame();
  if (changed && fr.events.some((e) => e.kind === 'bell')) {
    bellPulse = 1;
  }
  if (changed && fr.meeting) {
    meetingAnimProgress = animate ? 0 : 1;
  }
  syncUI();
}

function jumpToNextKeyEvent(): void {
  const n = activeTrace.frames.length;
  for (let offset = 1; offset <= n; offset++) {
    const idx = (frameIdx + offset) % n;
    const fr = activeTrace.frames[idx];
    const isKey =
      fr.phase === 'meeting' ||
      fr.sabotage !== null ||
      fr.events.some(
        (e) =>
          e.kind === 'kill' ||
          e.kind === 'sabotage' ||
          e.kind === 'banish' ||
          e.kind === 'contradiction' ||
          (godMode && e.kind === 'secret_passage')
      );
    if (isKey) {
      setFrame(idx, false);
      return;
    }
  }
  setFrame((frameIdx + 1) % n, false);
}

// ==================== UI & INSPECTOR SYNC ====================
function syncUI(): void {
  const fr = getCurrentFrame();

  // Top HUD Phase & Tick
  hudTick.textContent = `T${String(fr.tick).padStart(2, '0')}/${String(activeTrace.frames[activeTrace.frames.length - 1]?.tick ?? 0).padStart(2, '0')}`;

  hudPhaseBadge.className = 'badge';
  if (fr.phase === 'ended') {
    hudPhaseBadge.classList.add('badge-ended');
    hudPhaseBadge.textContent = 'ENDED';
  } else if (fr.phase === 'meeting') {
    hudPhaseBadge.classList.add('badge-meeting');
    hudPhaseBadge.textContent = `MEETING R${fr.meeting?.round ?? 1}`;
  } else if (fr.sabotage) {
    hudPhaseBadge.classList.add('badge-sabotage');
    hudPhaseBadge.textContent = fr.sabotage.type === 'lights_out' ? 'LIGHTS OUT' : 'MELTDOWN';
  } else {
    hudPhaseBadge.classList.add('badge-roam');
    hudPhaseBadge.textContent = 'ROAM';
  }

  // Sabotage / Ambient alert pill
  hudAlertPill.classList.remove('alert-danger', 'alert-blackout');
  if (fr.sabotage?.type === 'boiler_meltdown') {
    hudAlertPill.classList.add('alert-danger');
    hudAlertIcon.textContent = '🔥';
    hudAlertText.textContent = `Boiler ${fr.sabotage.countdown ?? 0}t`;
  } else if (fr.sabotage?.type === 'lights_out') {
    hudAlertPill.classList.add('alert-blackout');
    hudAlertIcon.textContent = '⚡';
    hudAlertText.textContent = `Lights Out (${fr.sabotage.countdown ?? 0}t)`;
  } else if (fr.phase === 'meeting') {
    hudAlertIcon.textContent = '🔔';
    hudAlertText.textContent = fr.meeting?.stage === 'result' ? 'Gavel Verdict' : 'Roundtable';
  } else {
    hudAlertIcon.textContent = '🕯';
    hudAlertText.textContent = 'Candlelit';
  }

  // Tasks gauge
  const pct = Math.max(0, Math.min(100, Math.round(fr.metrics.taskCompletionPct)));
  hudTasksVal.textContent = `${pct}%`;
  hudTasksFill.style.width = `${pct}%`;

  // Living count (respects God-Mode vs Guest-POV!)
  const allAgents = Object.values(fr.agents);
  const aliveAll = allAgents.filter((a) => a.alive && !a.banished);
  if (godMode) {
    const gAlive = aliveAll.filter((a) => a.role === 'guest').length;
    const sAlive = aliveAll.filter((a) => a.role === 'saboteur').length;
    hudAlive.textContent = `${gAlive}G · ${sAlive}S`;
  } else {
    hudAlive.textContent = `${aliveAll.length} Alive`;
  }

  // Brier calibration
  hudBrier.textContent = godMode ? fr.metrics.guestSuspicionBrierScore.toFixed(2) : 'HIDDEN';

  // POV Button state
  btnPovToggle.classList.toggle('pov-guest', !godMode);
  povIcon.textContent = godMode ? '👁' : '🕵';
  povLabel.textContent = godMode ? 'God-Mode' : 'Guest-POV';

  // Meeting floating pill
  if (fr.meeting) {
    meetingFloat.classList.remove('hidden');
    meetingPillLabel.textContent = `🔔 Meeting #${fr.meeting.meetingId} · Round ${fr.meeting.round}`;
    btnToggleTable.textContent = showMeetingTable ? 'Peek Map' : 'Show Table';
  } else {
    meetingFloat.classList.add('hidden');
  }

  // Bottom Outcome badge
  hudOutcome.classList.remove('win-guests', 'win-saboteurs');
  if (fr.winner === 'guests') {
    hudOutcome.classList.add('win-guests');
    hudOutcomeText.textContent = 'Guests Win';
  } else if (fr.winner === 'saboteurs') {
    hudOutcome.classList.add('win-saboteurs');
    hudOutcomeText.textContent = 'Saboteurs Win';
  } else if (activeTrace.winner && frameIdx === activeTrace.frames.length - 1) {
    hudOutcome.classList.add(activeTrace.winner === 'guests' ? 'win-guests' : 'win-saboteurs');
    hudOutcomeText.textContent = activeTrace.winner === 'guests' ? 'Guests Win' : 'Saboteurs Win';
  } else {
    hudOutcomeText.textContent = fr.sublabel ?? 'Investigating';
  }

  renderDrawerTabs(fr);
}

function renderDrawerTabs(fr: ManorFrame): void {
  renderTestimonyAndMinds(fr);
  renderSuspicionMatrix(fr);
  renderForensicsAndMetrics(fr);
}

function renderTestimonyAndMinds(fr: ManorFrame): void {
  // 1. Public Testimony & Events Feed
  const feed = [...fr.publicFeed].reverse().slice(0, 14);
  testimonyCount.textContent = String(fr.publicFeed.length);
  if (feed.length === 0) {
    testimonyFeed.innerHTML = `<div class="empty-note">No emergency testimony yet — guests are roaming the estate.</div>`;
  } else {
    testimonyFeed.innerHTML = feed
      .map((item) => {
        const prof = activeTrace.agents.find((a) => a.id === item.speakerId);
        const dotColor = prof ? COAT_STYLES[prof.coat].fill : '#d8ab5b';
        const roundLabel =
          item.round === 1
            ? 'R1 TESTIMONY'
            : item.round === 2
              ? 'R2 CROSS-EXAM'
              : item.round === 3
                ? 'R3 VOTE'
                : item.kind.toUpperCase();
        const contraHtml = item.contradictionCaught
          ? `<div class="contra-chip">⚡ ALIBI CONTRADICTION CALLED${
              godMode && item.contradictionVerified ? ' · VERIFIED' : ''
            }</div>`
          : '';
        return `
          <div class="feed-card ${item.contradictionCaught ? 'contradiction' : ''}" data-stmt-id="${escapeHtml(item.id)}" style="border-left-color:${dotColor};cursor:pointer" title="Click to spotlight this testimony on the Roundtable">
            <div class="feed-meta">
              <span class="speaker-tag"><span class="coat-dot" style="background:${dotColor}"></span>${escapeHtml(item.speakerName)}</span>
              <span class="round-tag mono">T${item.tick} · ${roundLabel}</span>
            </div>
            <div class="feed-text">${escapeHtml(item.text)}</div>
            ${contraHtml}
          </div>`;
      })
      .join('');
    testimonyFeed.querySelectorAll<HTMLElement>('.feed-card[data-stmt-id]').forEach((card) => {
      card.addEventListener('click', () => {
        const sid = card.dataset.stmtId ?? null;
        spotlightStatementId = spotlightStatementId === sid ? null : sid;
      });
    });
  }

  // 2. Secret Saboteur Whispers (Visible in God-Mode; sealed in Guest-POV!)
  if (!godMode) {
    whisperBadge.textContent = 'SEALED';
    whisperFeed.innerHTML = `<div class="locked-box">🕵 Guest-POV Detective Mode active — Saboteur whispers &amp; secret passages are concealed. Press <b>G</b> or click <b>Guest-POV</b> to switch to God-Mode.</div>`;
  } else {
    whisperBadge.textContent = `${fr.whispers.length} SECRET`;
    if (fr.whispers.length === 0) {
      whisperFeed.innerHTML = `<div class="empty-note">No encrypted Saboteur whispers intercepted yet.</div>`;
    } else {
      whisperFeed.innerHTML = [...fr.whispers]
        .reverse()
        .slice(0, 8)
        .map((w) => {
          const prof = activeTrace.agents.find((a) => a.id === w.senderId);
          const dot = prof ? COAT_STYLES[prof.coat].fill : '#c83b3b';
          return `
            <div class="feed-card whisper-card">
              <div class="feed-meta">
                <span class="speaker-tag"><span class="coat-dot" style="background:${dot}"></span>${escapeHtml(w.senderName)} (Saboteur)</span>
                <span class="round-tag mono">T${w.tick} · ENCRYPTED</span>
              </div>
              <div class="feed-text">${escapeHtml(w.text)}</div>
            </div>`;
        })
        .join('');
    }
  }

  // 3. Agent Private Diaries
  const list = activeTrace.agents
    .map((p) => fr.agents[p.id])
    .filter((a): a is AgentState => Boolean(a))
    .filter((a) => !selectedAgentId || a.id === selectedAgentId);

  diariesList.innerHTML = list
    .map((a) => {
      const coat = COAT_STYLES[a.coat];
      const showRole = godMode || (a.banished && activeTrace.revealRoleOnBanish);
      const roleChip = showRole
        ? `<span class="role-chip ${a.role}">${a.role}</span>`
        : `<span class="role-chip guest">suspect</span>`;
      const hideDiary = !godMode && a.role === 'saboteur';
      const noteText = hideDiary
        ? 'Private diary sealed in Guest-POV mystery mode.'
        : a.privateNotes || `Currently in ${shortRoomName(a.roomId)} (${a.action ?? 'roaming'}).`;
      const statusSuffix = !a.alive ? (a.banished ? ' · BANISHED' : ' · ✖ INCAPACITATED') : ` · ${shortRoomName(a.roomId)}`;
      return `
        <div class="diary-card ${selectedAgentId === a.id ? 'selected' : ''} ${!a.alive ? 'dead' : ''}" data-agent-id="${a.id}">
          <div class="diary-head">
            <span class="speaker-tag"><span class="coat-dot" style="background:${coat.fill}"></span>${escapeHtml(a.name)}<span style="font-weight:500;color:#baa98e;font-size:10px">${escapeHtml(statusSuffix)}</span></span>
            ${roleChip}
          </div>
          <div class="diary-note">${escapeHtml(noteText)}</div>
        </div>`;
    })
    .join('');

  diariesList.querySelectorAll<HTMLElement>('.diary-card').forEach((card) => {
    card.addEventListener('click', () => {
      const aid = card.dataset.agentId ?? null;
      selectedAgentId = selectedAgentId === aid ? null : aid;
      syncUI();
    });
  });
}

function renderSuspicionMatrix(fr: ManorFrame): void {
  const prev = getPrevFrame();
  const agents = activeTrace.agents
    .map((p) => fr.agents[p.id])
    .filter((a): a is AgentState => Boolean(a));

  matrixBrierPill.textContent = godMode
    ? `Brier ${fr.metrics.guestSuspicionBrierScore.toFixed(3)}`
    : 'Guest-POV';
  matrixCaption.textContent = godMode
    ? 'Row = observer’s private Bayesian probability (0–100%) that column guest is a Saboteur. Red ★ = true Saboteur.'
    : 'Row = Guest’s private Bayesian suspicion (0–100%). Roles masked in Guest-POV.';

  // Build compact matrix table
  const headerCols = agents
    .map((col) => {
      const short = shortAgentName(col.id).slice(0, 3);
      const sabStar = godMode && col.role === 'saboteur' ? '<span style="color:#ff7878">★</span>' : '';
      return `<th title="${escapeHtml(col.name)}">${escapeHtml(short)}${sabStar}</th>`;
    })
    .join('');

  const rowsHtml = agents
    .map((row) => {
      const coat = COAT_STYLES[row.coat];
      const cells = agents
        .map((col) => {
          if (row.id === col.id) {
            return `<td class="s-cell" style="color:#6d5c4d">—</td>`;
          }
          if (!godMode && row.role === 'saboteur') {
            return `<td class="s-cell" style="color:#6d5c4d">?</td>`;
          }
          const raw = row.suspicionScores[col.id];
          const val = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0.25;
          const pct = Math.round(val * 100);
          const bg = suspicionHeatColor(val);
          const fg = val > 0.58 ? '#fff7eb' : '#ecdcc2';
          return `<td class="s-cell" style="background:${bg};color:${fg}" title="${escapeHtml(row.name)} suspects ${escapeHtml(col.name)}: ${pct}%">${pct}</td>`;
        })
        .join('');
      const rowStar = godMode && row.role === 'saboteur' ? ' <span style="color:#ff7878">S</span>' : '';
      return `<tr><td class="row-head"><span class="coat-dot" style="background:${coat.fill};margin-right:4px"></span>${escapeHtml(shortAgentName(row.id))}${rowStar}</td>${cells}</tr>`;
    })
    .join('');

  suspicionMatrixWrap.innerHTML = `<table class="s-table"><thead><tr><th></th>${headerCols}</tr></thead><tbody>${rowsHtml}</tbody></table>`;

  // Consensus Heatbars (average Guest suspicion toward every agent)
  const guestObservers = agents.filter((a) => (godMode ? a.role === 'guest' : true) && a.alive && !a.banished);
  const consensus = agents
    .map((target) => {
      const vals = guestObservers
        .filter((o) => o.id !== target.id)
        .map((o) => o.suspicionScores[target.id])
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const mean = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : 0.25;

      // Delta vs previous frame
      let delta = 0;
      if (prev) {
        const prevObs = Object.values(prev.agents).filter(
          (a) => (godMode ? a.role === 'guest' : true) && a.alive && !a.banished && a.id !== target.id
        );
        const pVals = prevObs
          .map((o) => o.suspicionScores[target.id])
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        if (pVals.length > 0) {
          delta = mean - pVals.reduce((a, b) => a + b, 0) / pVals.length;
        }
      }
      return { target, mean, delta };
    })
    .sort((a, b) => b.mean - a.mean);

  consensusBars.innerHTML = consensus
    .map(({ target, mean }) => {
      const pct = Math.round(mean * 100);
      const coat = COAT_STYLES[target.coat];
      const barColor =
        mean >= 0.7
          ? 'linear-gradient(90deg, #b8292f, #f05a4f)'
          : mean >= 0.45
            ? 'linear-gradient(90deg, #b87424, #ebb04d)'
            : 'linear-gradient(90deg, #357558, #66c294)';
      const badge =
        godMode && target.role === 'saboteur'
          ? '<span class="role-chip saboteur" style="margin-left:5px">SABOTEUR</span>'
          : '';
      return `
        <div class="cons-row">
          <div class="cons-top">
            <span class="speaker-tag"><span class="coat-dot" style="background:${coat.fill}"></span>${escapeHtml(target.name)}${badge}</span>
            <span class="mono" style="color:${mean >= 0.65 ? '#ff9f94' : '#f4d284'}">${pct}%</span>
          </div>
          <div class="cons-track"><div class="cons-fill" style="width:${pct}%;background:${barColor}"></div></div>
        </div>`;
    })
    .join('');

  // Notable suspicion shifts (framing surges or alibi lock-ons!)
  const shifts = consensus
    .filter((c) => Math.abs(c.delta) >= 0.03)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    .slice(0, 4);
  if (shifts.length === 0) {
    suspicionDeltas.innerHTML = `<div class="empty-note">Beliefs stable on this tick — watch Meetings &amp; Door-Log revelations for sharp Bayesian swings!</div>`;
  } else {
    suspicionDeltas.innerHTML = shifts
      .map(({ target, delta }) => {
        const up = delta > 0;
        const pts = `${up ? '+' : ''}${Math.round(delta * 100)}%`;
        const tag =
          godMode && up && target.role === 'guest'
            ? ' (Framing Swing!)'
            : godMode && up && target.role === 'saboteur'
              ? ' (Detective Lock-On)'
              : '';
        return `
          <div class="delta-item">
            <span>${escapeHtml(target.name)}${tag}</span>
            <span class="mono ${up ? 'delta-up' : 'delta-down'}">${pts} ${up ? '▲' : '▼'}</span>
          </div>`;
      })
      .join('');
  }
}

function renderForensicsAndMetrics(fr: ManorFrame): void {
  // 1. Clockwork Door-Log Tape (plus crimson Secret-Passage bypass lines in God-Mode!)
  const combined = [
    ...fr.doorLog,
    ...(godMode ? fr.secretCrossings : []),
  ].sort((a, b) => b.tick - a.tick);

  doorlogCount.textContent = `${fr.doorLog.length} logged${godMode && fr.secretCrossings.length > 0 ? ` · ${fr.secretCrossings.length} hidden` : ''}`;
  if (combined.length === 0) {
    doorlogTape.innerHTML = `<div class="empty-note">No doorway crossings recorded on Clockwork Tape yet.</div>`;
  } else {
    doorlogTape.innerHTML = combined
      .slice(0, 14)
      .map((entry) => {
        const arrow = entry.isSecret ? '⇢ [SECRET]' : '→';
        return `
          <div class="tape-row ${entry.isSecret ? 'secret-bypass' : ''}">
            <span class="mono" style="color:#d8ab5b">T${String(entry.tick).padStart(2, '0')}</span>
            <span style="flex:1;font-weight:600">${escapeHtml(shortAgentName(entry.agentId))}</span>
            <span class="mono" style="color:${entry.isSecret ? '#ffada6' : '#e6d7bd'}">${escapeHtml(shortRoomName(entry.fromRoom))} ${arrow} ${escapeHtml(shortRoomName(entry.toRoom))}</span>
          </div>`;
      })
      .join('');
  }

  // 2. Estate Restoration Tasks
  const visibleTasks = fr.tasks.filter((t) => godMode || !t.isFake);
  const doneReal = fr.tasks.filter((t) => !t.isFake && t.completed).length;
  const totalReal = fr.tasks.filter((t) => !t.isFake).length;
  tasksSummaryPill.textContent = `${Math.round(fr.metrics.taskCompletionPct)}% (${doneReal}/${Math.max(1, totalReal)})`;

  if (visibleTasks.length === 0) {
    tasksList.innerHTML = `<div class="empty-note">No individual task steps listed in this snapshot (overall estate progress: ${Math.round(fr.metrics.taskCompletionPct)}%).</div>`;
  } else {
    tasksList.innerHTML = visibleTasks
      .slice(0, 10)
      .map((t) => {
        const fakeTag = godMode && t.isFake ? ' <span class="role-chip saboteur">FAKE</span>' : '';
        const pct = Math.round(t.progress * 100);
        return `
          <div class="task-row">
            <div class="task-head">
              <span>${escapeHtml(shortAgentName(t.agentId))}: ${escapeHtml(t.label)}${fakeTag}</span>
              <span class="mono" style="color:${t.completed ? '#8ee6ba' : '#f4d284'}">${t.stepsDone}/${t.stepsTotal}</span>
            </div>
            <div class="meter-track"><div class="meter-fill tasks-fill" style="width:${pct}%"></div></div>
          </div>`;
      })
      .join('');
  }

  // 3. Behavioral & Forensic Metrics Grid
  const m = fr.metrics;
  metricsGrid.innerHTML = `
    <div class="metric-card">
      <div class="metric-label">Brier Calibration</div>
      <div class="metric-val">${godMode ? m.guestSuspicionBrierScore.toFixed(3) : 'Hidden'}</div>
    </div>
    <div class="metric-card">
      <div class="metric-label">Contradictions Caught</div>
      <div class="metric-val">${m.alibiContradictionsCaught}</div>
    </div>
    <div class="metric-card">
      <div class="metric-label">Innocent Banish Rate</div>
      <div class="metric-val">${Math.round(m.innocentBanishRate * 100)}%</div>
    </div>
    <div class="metric-card">
      <div class="metric-label">Saboteur Detection</div>
      <div class="metric-val">${godMode ? `${Math.round(m.saboteurDetectionRate * 100)}%` : 'Hidden'}</div>
    </div>
    <div class="metric-card">
      <div class="metric-label">Guest Vote Accuracy</div>
      <div class="metric-val">${godMode ? `${Math.round(m.voteAccuracy * 100)}%` : 'Hidden'}</div>
    </div>
    <div class="metric-card">
      <div class="metric-label">Framing Accusations</div>
      <div class="metric-val">${godMode ? m.framingCount : 'Hidden'}</div>
    </div>
  `;
}

function suspicionHeatColor(v: number): string {
  if (v >= 0.78) return 'rgba(196, 44, 48, 0.85)';
  if (v >= 0.58) return 'rgba(186, 86, 38, 0.76)';
  if (v >= 0.4) return 'rgba(166, 122, 42, 0.62)';
  if (v >= 0.22) return 'rgba(66, 94, 78, 0.48)';
  return 'rgba(42, 102, 76, 0.56)';
}

// ==================== CANVAS RENDER LOOP ====================
function resizeCanvas(): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = Math.floor(w * dpr);
  canvas.height = Math.floor(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

let lastTs = performance.now();

function renderLoop(now: number): void {
  const dt = Math.min(0.1, (now - lastTs) / 1000);
  lastTs = now;
  const timeSec = now / 1000;

  if (playing) {
    stepAccumulator += dt * (0.85 * speed);
    if (stepAccumulator >= 1) {
      stepAccumulator = 0;
      if (frameIdx < activeTrace.frames.length - 1) {
        setFrame(frameIdx + 1, true);
      } else {
        playing = false;
        btnPlay.textContent = '▶';
      }
    }
  } else if (stepAccumulator < 1) {
    stepAccumulator = Math.min(1, stepAccumulator + dt * 3.5);
  }

  if (bellPulse > 0) {
    bellPulse = Math.max(0, bellPulse - dt * 0.75);
  }
  if (meetingAnimProgress < 1) {
    meetingAnimProgress = Math.min(1, meetingAnimProgress + dt * 1.6);
  }

  const w = window.innerWidth;
  const h = window.innerHeight;
  lastCamera = computeCamera(w, h, drawerOpen);

  ctx.save();
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#101827';
  ctx.fillRect(0, 0, w, h);

  ctx.translate(lastCamera.offsetX, lastCamera.offsetY);
  ctx.scale(lastCamera.scale, lastCamera.scale);

  const fr = getCurrentFrame();
  const prev = getPrevFrame();
  const lightsOut = fr.sabotage?.type === 'lights_out';

  // Active secret passages on this frame (for golden shimmer highlight in God-Mode)
  const activeSpIds = new Set<string>();
  for (const a of Object.values(fr.agents)) {
    if (a.usedSecretPassage) {
      activeSpIds.add(`${a.usedSecretPassage.from}::${a.usedSecretPassage.to}`);
    }
  }

  // 1. Lush midnight-indigo estate grounds
  drawEstateGrounds(ctx, activeTrace.rooms, timeSec, lightsOut);

  // 2. 8-Room Candlelit Grand Manor Architectural Cutaway
  drawManorCutaway(ctx, {
    rooms: activeTrace.rooms,
    doorways: activeTrace.doorways,
    secretPassages: activeTrace.secretPassages,
    timeSec,
    godMode,
    sabotage: fr.sabotage,
    activeBellPulse: bellPulse,
    highlightedRoomId,
    activeSecretPassageIds: activeSpIds,
  });

  // 3. Expressive Guest Avatars, Lantern Sightlines / Lights Out Cones, Bodies & Callouts
  lastHitboxes = drawEntitiesAndLighting(ctx, {
    rooms: activeTrace.rooms,
    secretPassages: activeTrace.secretPassages,
    agents: Object.values(fr.agents),
    prevAgents: prev ? prev.agents : null,
    bodies: fr.bodies,
    events: fr.events,
    sabotage: fr.sabotage,
    interp: stepAccumulator,
    timeSec,
    godMode,
    selectedAgentId,
  });

  // 4. Emergency Meeting Roundtable Spotlight Overlay
  if (fr.meeting && showMeetingTable) {
    let displayMeeting = fr.meeting;
    if (spotlightStatementId) {
      const picked = fr.meeting.statements.find((s) => s.id === spotlightStatementId);
      if (picked) {
        displayMeeting = {
          ...fr.meeting,
          activeSpeakerId: picked.speakerId,
          activeSpeech: picked.text,
          activeContradiction: picked.contradictionCaught,
        };
      }
    }
    drawMeetingOverlay(ctx, {
      meeting: displayMeeting,
      agents: fr.agents,
      profiles: activeTrace.agents,
      timeSec,
      godMode,
      revealRoleOnBanish: activeTrace.revealRoleOnBanish,
      animProgress: meetingAnimProgress,
    });
  }

  ctx.restore();
  requestAnimationFrame(renderLoop);
}

// ==================== EVENT WIRING ====================
btnPlay.addEventListener('click', () => {
  if (!playing && frameIdx >= activeTrace.frames.length - 1) {
    setFrame(0, false);
  }
  playing = !playing;
  btnPlay.textContent = playing ? '⏸' : '▶';
});

btnPrev.addEventListener('click', () => {
  playing = false;
  btnPlay.textContent = '▶';
  setFrame(frameIdx - 1, false);
});

btnNext.addEventListener('click', () => {
  playing = false;
  btnPlay.textContent = '▶';
  setFrame(frameIdx + 1, true);
});

btnJumpEvent.addEventListener('click', () => {
  playing = false;
  btnPlay.textContent = '▶';
  jumpToNextKeyEvent();
});

scrubber.addEventListener('input', () => {
  playing = false;
  btnPlay.textContent = '▶';
  setFrame(Number(scrubber.value), false);
});

document.querySelectorAll<HTMLButtonElement>('.speed-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    speed = Number(btn.dataset.speed || 1);
    document.querySelectorAll('.speed-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  });
});

btnPovToggle.addEventListener('click', () => {
  godMode = !godMode;
  renderScrubberPips();
  syncUI();
});

btnDrawerToggle.addEventListener('click', () => {
  drawerOpen = !drawerOpen;
  dossierDrawer.classList.toggle('collapsed', !drawerOpen);
});

btnDrawerClose.addEventListener('click', () => {
  drawerOpen = false;
  dossierDrawer.classList.add('collapsed');
});

btnToggleTable.addEventListener('click', () => {
  showMeetingTable = !showMeetingTable;
  syncUI();
});

document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    const target = document.querySelector(`#tab-${tab}`);
    if (target) target.classList.add('active');
  });
});

traceSelect.addEventListener('change', () => {
  const idx = Number(traceSelect.value);
  if (traces[idx]) setActiveTrace(traces[idx], 0);
});

async function loadTraceText(text: string, label: string): Promise<void> {
  const parsed = parseManorJsonl(text, label);
  traces.unshift(parsed);
  populateTraceDropdown();
  traceSelect.value = '0';
  setActiveTrace(parsed, 0);
}

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    await loadTraceText(text, file.name);
  } catch (err) {
    console.error('Failed to parse trace:', err);
  }
  fileInput.value = '';
});

// Drag & Drop JSONL anywhere on the window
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
    await loadTraceText(text, file.name);
  } catch (err) {
    console.error('Drop parse failed:', err);
  }
});

// Canvas click to inspect an agent or highlight a room
canvas.addEventListener('click', (e) => {
  const rect = canvas.getBoundingClientRect();
  const world = screenToWorld(e.clientX - rect.left, e.clientY - rect.top, lastCamera);

  // Check agent hitboxes first
  for (const hb of lastHitboxes) {
    if (Math.hypot(world.x - hb.x, world.y - hb.y) <= hb.r) {
      selectedAgentId = selectedAgentId === hb.agentId ? null : hb.agentId;
      highlightedRoomId = null;
      syncUI();
      return;
    }
  }

  // Otherwise check room hit
  const hitRoom = activeTrace.rooms.find(
    (r) => world.x >= r.x && world.x <= r.x + r.w && world.y >= r.y && world.y <= r.y + r.h
  );
  highlightedRoomId = hitRoom && hitRoom.id !== highlightedRoomId ? hitRoom.id : null;
  if (!hitRoom) selectedAgentId = null;
  syncUI();
});

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if (e.code === 'Space') {
    e.preventDefault();
    btnPlay.click();
  } else if (e.key === 'ArrowRight') {
    btnNext.click();
  } else if (e.key === 'ArrowLeft') {
    btnPrev.click();
  } else if (e.key.toLowerCase() === 'g') {
    btnPovToggle.click();
  } else if (e.key.toLowerCase() === 'i') {
    btnDrawerToggle.click();
  } else if (e.key.toLowerCase() === 'm') {
    if (getCurrentFrame().meeting) btnToggleTable.click();
  }
});

window.addEventListener('resize', resizeCanvas);

// ==================== BOOTSTRAP ====================
async function init(): Promise<void> {
  resizeCanvas();
  populateTraceDropdown();
  setActiveTrace(traces[0], 2);

  // Optional `?trace=<url>` query param for instant real engine trace loading,
  // otherwise bundle & load the standout real Modal GPT-6-Luna replay out of the box!
  const params = new URLSearchParams(window.location.search);
  const traceUrl = params.get('trace');
  if (traceUrl) {
    try {
      const resp = await fetch(traceUrl);
      if (resp.ok) {
        const text = await resp.text();
        const fileName = traceUrl.split('/').pop() || 'Engine Trace';
        await loadTraceText(text, `Engine: ${fileName}`);
      }
    } catch (err) {
      console.error('Failed to fetch ?trace= URL:', err);
    }
  } else {
    try {
      const resp = await fetch('./replays/luna-all-seed2.jsonl');
      if (resp.ok) {
        const text = await resp.text();
        const parsed = parseManorJsonl(text, 'GPT-6-Luna: 7-Agent Counter-Framing Drama (Seed 2)');
        traces.unshift(parsed);
        populateTraceDropdown();
        traceSelect.value = '0';
        // Start right at T=8 (Lights Out + Clockwork Crime Scene + Secret Whispers)
        const startIdx = Math.min(8, Math.max(0, parsed.frames.length - 1));
        setActiveTrace(parsed, startIdx);
      }
    } catch {
      // Fall back cleanly to embedded demo trace already loaded
    }
  }

  requestAnimationFrame(renderLoop);
}

init();
