import type { ForkBeatDelta, ForkComparison, LoadedReplay } from './replay-loader';
import {
  KITS,
  TEAM_NAMES,
  formatClock,
  type DrawerTab,
  type MatchEvent,
  type ReplayFrame,
  type TeamId,
  type TimelineTick,
  type VerbTelemetry,
} from './types';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function teamPill(team?: TeamId): string {
  if (team === 0) return '<span class="t-pill t-ember">EMBER</span>';
  if (team === 1) return '<span class="t-pill t-tide">TIDE</span>';
  return '<span class="t-pill t-neutral">MATCH</span>';
}

export function describeEvent(ev: MatchEvent): { badge: string; cls: string; text: string } {
  const actor = ev.actor !== undefined ? `S${ev.actor}` : '';
  const target = ev.target !== undefined ? `S${ev.target}` : '';
  const coord = ev.x !== undefined && ev.z !== undefined ? `(${ev.x},${ev.z})` : '';
  switch (ev.type) {
    case 'capture':
      return { badge: 'GOAL', cls: 'ev-goal', text: `${actor} captured the banner at ${coord}!` };
    case 'steal':
      return { badge: 'STEAL', cls: 'ev-steal', text: `${actor} stole the ${ev.flag === 0 ? 'Ember' : 'Tide'} banner at ${coord}` };
    case 'throw':
      return { badge: 'THROW', cls: 'ev-throw', text: `${actor} launched relay throw → ${coord}` };
    case 'catch':
      return { badge: 'CATCH', cls: 'ev-catch', text: `${actor} caught relay banner at ${coord}!` };
    case 'intercept':
      return { badge: 'INT', cls: 'ev-int', text: `${actor} intercepted thrown banner at ${coord}!` };
    case 'handoff':
      return { badge: 'PASS', cls: 'ev-catch', text: `${actor} handed off banner to ${target}` };
    case 'tag':
      return { badge: 'TAG', cls: 'ev-tag', text: `${actor} tagged ${target} at ${coord}` };
    case 'bola':
      return { badge: 'BOLA', cls: 'ev-bola', text: `${actor} snared ${target} with slow-bola at ${coord}` };
    case 'place':
      return { badge: 'PLANK', cls: 'ev-bridge', text: `${actor} built bridge plank at ${coord}` };
    case 'demo':
      return { badge: 'DEMO', cls: 'ev-bridge', text: `${actor} demolished bridge plank at ${coord}` };
    case 'dig':
      return { badge: 'DIG', cls: 'ev-bridge', text: `${actor} dug dirt cover at ${coord}` };
    case 'beacon_place':
      return { badge: 'BEACON', cls: 'ev-util', text: `${actor} deployed sensor beacon at ${coord}` };
    case 'beacon_smash':
      return { badge: 'SMASH', cls: 'ev-tag', text: `${actor} smashed enemy beacon at ${coord}` };
    case 'smoke':
      return { badge: 'SMOKE', cls: 'ev-util', text: `${actor} threw 3×3 smoke cloud at ${coord}` };
    case 'return':
      return { badge: 'RETURN', cls: 'ev-catch', text: `${actor} returned dropped banner home` };
    case 'drop':
      return { badge: 'DROP', cls: 'ev-neutral', text: `${actor} dropped banner at ${coord}` };
    case 'void_fall':
      return { badge: 'FALL', cls: 'ev-tag', text: `${target} fell into chasm after ${actor}'s demo!` };
    case 'shield_break':
      return { badge: 'SHIELD', cls: 'ev-throw', text: `${actor} broke ${target}'s shield at ${coord}!` };
    case 'powerup_claim':
      return { badge: 'RELIC', cls: 'ev-goal', text: `${actor} claimed Overdrive Relic at ${coord}!` };
    case 'round_win': {
      const rNum = ev.round ?? 1;
      const winName = ev.winner === 0 ? 'Ember' : ev.winner === 1 ? 'Tide' : ev.team === 0 ? 'Ember' : ev.team === 1 ? 'Tide' : 'Draw';
      const sc = ev.seriesScore ? ` (${ev.seriesScore[0]}–${ev.seriesScore[1]})` : '';
      return { badge: `R${rNum}`, cls: 'ev-goal', text: `Round ${rNum} — ${winName} wins!${sc}` };
    }
    case 'halftime':
      return { badge: 'HALF', cls: 'ev-half', text: 'Halftime End-Swap · Period 2 begins!' };
    default:
      return { badge: ev.type.toUpperCase(), cls: 'ev-neutral', text: `${actor} ${ev.type} ${coord}`.trim() };
  }
}

export function summarizeBeatHeadline(replay: LoadedReplay, beat: number): { dot: string; text: string } {
  const frame = replay.record.frames[beat]!;
  // Prioritize exciting events at this beat
  const priority = [
    'round_win',
    'capture',
    'powerup_claim',
    'intercept',
    'catch',
    'throw',
    'halftime',
    'steal',
    'void_fall',
    'demo',
    'shield_break',
    'bola',
    'tag',
    'smoke',
    'beacon_place',
    'place',
  ];
  for (const kind of priority) {
    const ev = frame.events.find((e) => e.type === kind);
    if (ev) {
      const desc = describeEvent(ev);
      const dot =
        ev.team === 0 ? '#DF4A28' : ev.team === 1 ? '#1C73B8' : ev.type === 'halftime' ? '#0891B2' : '#D97706';
      return { dot, text: `[${desc.badge}] ${desc.text}` };
    }
  }
  // Fallback to active radio or carrier status
  const radios = [...frame.radio[0], ...frame.radio[1]];
  if (radios.length > 0) {
    const r = radios[radios.length - 1]!;
    const p = frame.players[r.from];
    return {
      dot: p?.team === 0 ? '#DF4A28' : '#1C73B8',
      text: `Radio S${r.from}: "${r.text}"`,
    };
  }
  const carrier = frame.players.find((p) => p.carrying !== null && p.wait === 0);
  if (carrier) {
    return {
      dot: carrier.team === 0 ? '#DF4A28' : '#1C73B8',
      text: `${TEAM_NAMES[carrier.team]} S${carrier.id} (${KITS[carrier.kit].label}) carrying banner at (${carrier.x},${carrier.z})`,
    };
  }
  return {
    dot: '#64748B',
    text: `Beat ${beat} · ${formatClock(frame.tick)} · Period ${frame.period} · Ember ${frame.score[0]} – ${frame.score[1]} Tide`,
  };
}

export function renderTimelineTicks(
  container: HTMLElement,
  ticks: readonly TimelineTick[],
  frameCount: number,
  forkBeat: number | null,
  onSeek: (beat: number) => void
): void {
  const maxBeat = Math.max(1, frameCount - 1);
  const parts: string[] = [];

  for (const t of ticks) {
    const pct = (t.beat / maxBeat) * 100;
    const teamCls = t.team === 0 ? 'tk-ember' : t.team === 1 ? 'tk-tide' : '';
    parts.push(
      `<button type="button" class="tl-tick tl-${t.kind} ${teamCls}" style="left:${pct.toFixed(2)}%" data-beat="${t.beat}" title="${esc(t.label)}" aria-label="${esc(t.label)}"></button>`
    );
  }

  if (forkBeat !== null && forkBeat >= 0 && forkBeat < frameCount) {
    const pct = (forkBeat / maxBeat) * 100;
    parts.push(
      `<button type="button" class="tl-tick tl-fork" style="left:${pct.toFixed(2)}%" data-beat="${forkBeat}" title="Fork Divergence Beat ${forkBeat}"></button>`
    );
  }

  container.innerHTML = parts.join('');
  container.querySelectorAll<HTMLButtonElement>('.tl-tick').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const b = Number(btn.dataset.beat ?? '0');
      if (Number.isFinite(b)) onSeek(b);
    });
  });
}

export function formatCommsMessage(raw: string): string {
  const trimmed = raw.trim();
  const codeMatch = trimmed.match(/^([CRTBF]):(\d+),(\d+)$/i);
  if (codeMatch) {
    const prefix = codeMatch[1]!.toUpperCase();
    const x = codeMatch[2]!;
    const z = codeMatch[3]!;
    if (prefix === 'C') return `Carrier spotted at (${x},${z})!`;
    if (prefix === 'R') return `Relay ready at (${x},${z})`;
    if (prefix === 'T') return `Threat spotted at (${x},${z})`;
    if (prefix === 'B') return `Bridge contact at (${x},${z})`;
    if (prefix === 'F') return `Flag spotted at (${x},${z})`;
  }
  return trimmed;
}

export function renderCommsTicker(
  container: HTMLElement,
  replay: LoadedReplay,
  beat: number,
  enabled: boolean
): void {
  if (!enabled) {
    container.hidden = true;
    return;
  }

  interface CommsItem {
    beat: number;
    team: TeamId;
    seatId: number;
    kitShort: string;
    kitId: string;
    text: string;
  }

  const items: CommsItem[] = [];
  const seen = new Set<string>();
  const startB = Math.max(0, beat - 2);

  for (let b = beat; b >= startB && items.length < 4; b--) {
    const frame = replay.record.frames[b];
    if (!frame) continue;
    for (let team = 0 as TeamId; team <= 1; team = (team + 1) as TeamId) {
      const msgs = frame.radio[team] ?? [];
      for (let i = msgs.length - 1; i >= 0 && items.length < 4; i--) {
        const m = msgs[i]!;
        if (!m.text || !m.text.trim()) continue;
        const text = formatCommsMessage(m.text);
        const dedupeKey = `${team}:${m.from}:${text}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        const pl = frame.players.find((p) => p.id === m.from);
        const kitId = pl?.kit ?? 'runner';
        const kitShort = KITS[kitId].short;
        items.push({
          beat: b,
          team,
          seatId: m.from,
          kitShort,
          kitId,
          text,
        });
      }
    }
  }

  if (items.length === 0) {
    container.hidden = true;
    return;
  }

  container.hidden = false;
  container.innerHTML = `
    <div class="comms-head">
      <span>LIVE TEAM COMMS</span>
      <span>B${String(beat).padStart(3, '0')}</span>
    </div>
    ${items
      .map(
        (it) => `
      <div class="comms-row ${it.beat < beat ? 'is-recent' : ''}">
        <span class="comms-dot ${it.team === 0 ? 'dot-ember' : 'dot-tide'}"></span>
        <span class="comms-badge kit-${it.kitId}">${it.kitShort}${it.seatId}</span>
        <span class="comms-msg">${esc(it.text)}</span>
      </div>
    `
      )
      .join('')}
  `;
}

function renderSelectedSeatCard(frame: ReplayFrame, seatId: number | null): string {
  if (seatId === null) return '';
  const p = frame.players.find((pl) => pl.id === seatId) ?? frame.players[seatId];
  if (!p) return '';
  const idx = frame.players.indexOf(p);
  const order = idx >= 0 ? frame.orders[idx] : frame.orders[seatId];
  const kit = KITS[p.kit];
  const teamCls = p.team === 0 ? 't-ember' : 't-tide';
  const cmdStr = order ? formatCommand(order.command) : 'wait';

  return `
    <div class="seat-card">
      <div class="seat-card-head">
        <span class="t-pill ${teamCls}">${TEAM_NAMES[p.team].toUpperCase()} S${p.id}</span>
        <span class="kit-chip kit-${p.kit}">${kit.short} · ${kit.label}</span>
        <span class="mono muted">(${p.x},${p.z}) y=${p.y} ${p.facing}</span>
      </div>
      <div class="seat-card-grid mono">
        <div><span>Order</span><strong>${esc(cmdStr)}</strong></div>
        <div><span>Status</span><strong>${p.wait > 0 ? `Respawn ${p.wait}t` : p.slowedTicks > 0 ? `Slowed ${p.slowedTicks}t` : p.carrying !== null ? 'CARRYING' : p.last || 'Active'}</strong></div>
        <div><span>Planks</span><strong>${p.planks}</strong></div>
        <div><span>Beacons</span><strong>${p.beacons}</strong></div>
        <div><span>Smokes</span><strong>${p.smokes}</strong></div>
        <div><span>Bola CD</span><strong>${p.bolaCooldown > 0 ? `${p.bolaCooldown}t` : 'Ready'}</strong></div>
      </div>
    </div>
  `;
}

function formatCommand(cmd: ReplayFrame['orders'][number]['command']): string {
  if (!cmd) return 'wait';
  switch (cmd.op) {
    case 'wait':
      return 'wait';
    case 'look':
      return `look ${cmd.dir}`;
    case 'go':
    case 'throw':
    case 'place':
    case 'demo':
    case 'dig':
    case 'beacon':
    case 'smoke':
      return `${cmd.op} (${cmd.x},${cmd.z})`;
    case 'tag':
    case 'pass':
    case 'bola':
      return `${cmd.op} → S${cmd.target}`;
  }
}

function renderFeedTab(replay: LoadedReplay, beat: number, selectedSeat: number | null): string {
  const frame = replay.record.frames[beat]!;
  const seatHtml = renderSelectedSeatCard(frame, selectedSeat);

  // Gather recent events (current beat highlighted + last 5 beats)
  const eventRows: string[] = [];
  const startB = Math.max(0, beat - 5);
  for (let b = beat; b >= startB; b--) {
    const f = replay.record.frames[b]!;
    for (let i = f.events.length - 1; i >= 0; i--) {
      const ev = f.events[i]!;
      if (ev.type === 'respawn') continue;
      const desc = describeEvent(ev);
      const isNow = b === beat;
      eventRows.push(`
        <div class="feed-row ${isNow ? 'is-current' : ''}">
          <span class="mono feed-beat">B${String(b).padStart(3, '0')}</span>
          <span class="ev-badge ${desc.cls}">${desc.badge}</span>
          <span class="feed-text">${esc(desc.text)}</span>
        </div>
      `);
    }
  }

  // Radio broadcasts at current beat (or last 2 beats)
  const radioRows: string[] = [];
  for (let b = beat; b >= Math.max(0, beat - 2); b--) {
    const f = replay.record.frames[b]!;
    for (let team = 0 as TeamId; team <= 1; team = (team + 1) as TeamId) {
      for (const m of f.radio[team] ?? []) {
        radioRows.push(`
          <div class="radio-row ${b === beat ? 'is-current' : ''}">
            <div class="radio-meta">
              ${teamPill(team)}
              <span class="mono">S${m.from}</span>
              <span class="mono muted">B${String(b).padStart(3, '0')}</span>
            </div>
            <div class="radio-body">${esc(m.text)}</div>
          </div>
        `);
      }
    }
  }

  return `
    ${seatHtml}
    <section class="drawer-section">
      <div class="section-label">LIVE PLAY-BY-PLAY · BEAT ${beat}</div>
      <div class="feed-list">
        ${eventRows.length > 0 ? eventRows.join('') : '<div class="empty-note">No major tactical events in recent beats.</div>'}
      </div>
    </section>
    <section class="drawer-section">
      <div class="section-label">TEAM RADIO BROADCASTS</div>
      <div class="radio-list">
        ${radioRows.length > 0 ? radioRows.join('') : '<div class="empty-note">Radio channel quiet on this beat.</div>'}
      </div>
    </section>
  `;
}

function renderStatRow(label: string, ember: number, tide: number): string {
  const isZero = ember === 0 && tide === 0;
  const total = Math.max(1, ember + tide);
  const ePct = (ember / total) * 100;
  const tPct = (tide / total) * 100;
  return `
    <div class="stat-row">
      <div class="stat-top">
        <span class="mono stat-val ${isZero ? 'muted' : 'ember-txt'}">${ember}</span>
        <span class="stat-name">${esc(label)}</span>
        <span class="mono stat-val ${isZero ? 'muted' : 'tide-txt'}">${tide}</span>
      </div>
      <div class="stat-bar">
        ${
          isZero
            ? '<div class="stat-fill-neutral"></div>'
            : `<div class="stat-fill-ember" style="width:${ePct.toFixed(1)}%"></div><div class="stat-fill-tide" style="width:${tPct.toFixed(1)}%"></div>`
        }
      </div>
    </div>
  `;
}

function renderStatsTab(replay: LoadedReplay, beat: number, showFullMatch: boolean): string {
  const tel: VerbTelemetry = showFullMatch ? replay.record.telemetry : replay.telemetryAtBeat(beat);
  const frame = replay.record.frames[beat]!;
  const score = showFullMatch ? replay.record.finalScore : frame.score;
  const scopeTag = showFullMatch ? '(Final)' : `(B${beat})`;

  const rows: Array<[string, number, number]> = [
    ['Banner Captures (Goals)', tel.captures[0], tel.captures[1]],
    ['Banner Pickups (Steals)', tel.steals[0], tel.steals[1]],
    ['Banner Returns', tel.returns[0], tel.returns[1]],
    ['Tags Landed', tel.tagsLanded[0], tel.tagsLanded[1]],
    ['Adjacent Handoffs (Pass)', tel.handoffs[0], tel.handoffs[1]],
    ['Throws Attempted', tel.throwsLaunched[0], tel.throwsLaunched[1]],
    ['Throws Caught', tel.throwsCaught[0], tel.throwsCaught[1]],
    ['Throws Intercepted', tel.throwsIntercepted[0], tel.throwsIntercepted[1]],
    ['Planks Placed', tel.planksPlaced[0], tel.planksPlaced[1]],
    ['Bridges Demoed', tel.planksDemoed[0], tel.planksDemoed[1]],
    ['Dirt Cover Dug', tel.dirtDug[0], tel.dirtDug[1]],
    ['Sensor Beacons Placed', tel.beaconsPlaced[0], tel.beaconsPlaced[1]],
    ['Beacons Smashed', tel.beaconsSmashed[0], tel.beaconsSmashed[1]],
    ['Smoke Clouds Thrown', tel.smokesThrown[0], tel.smokesThrown[1]],
    ['Slow-Bolas Landed', tel.bolasLanded[0], tel.bolasLanded[1]],
    ['Radio Callouts Sent', tel.radioSent[0], tel.radioSent[1]],
    ['Faults / Illegal Cmds', tel.faults[0] + tel.illegalCommands[0], tel.faults[1] + tel.illegalCommands[1]],
  ];

  return `
    <div class="stats-scope-bar">
      <div class="score-summary-mini">
        <span class="ember-txt mono">EMBER ${score[0]}</span>
        <span class="muted">vs</span>
        <span class="tide-txt mono">${score[1]} TIDE</span>
        <span class="scope-tag mono">${scopeTag}</span>
      </div>
      <div class="scope-pills">
        <button type="button" class="mini-pill ${!showFullMatch ? 'is-active' : ''}" data-stats-scope="live">Through B${beat}</button>
        <button type="button" class="mini-pill ${showFullMatch ? 'is-active' : ''}" data-stats-scope="full">Full Match</button>
      </div>
    </div>
    <section class="drawer-section">
      <div class="section-label">VERB UTILIZATION SCORECARD · ${showFullMatch ? 'FINAL MATCH' : `THROUGH BEAT ${beat}`}</div>
      <div class="stats-list">
        ${rows.map(([lbl, e, t]) => renderStatRow(lbl, e, t)).join('')}
      </div>
    </section>
  `;
}

function renderDiffCode(diff: string): string {
  const lines = diff.split('\n');
  return `<pre class="diff-block">${lines
    .map((line) => {
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) {
        return `<span class="diff-meta">${esc(line)}</span>`;
      }
      if (line.startsWith('+')) return `<span class="diff-add">${esc(line)}</span>`;
      if (line.startsWith('-')) return `<span class="diff-del">${esc(line)}</span>`;
      return `<span class="diff-ctx">${esc(line)}</span>`;
    })
    .join('\n')}</pre>`;
}

function renderKitRow(kits: readonly string[], seatOffset = 0): string {
  return `<div class="kit-row">${kits
    .map((k, i) => `<span class="kit-chip kit-${k}">S${seatOffset + i}:${k[0]!.toUpperCase()}</span>`)
    .join('')}</div>`;
}

function renderCoachTab(
  replay: LoadedReplay,
  beat: number,
  fork: LoadedReplay | null,
  forkComp: ForkComparison | null,
  forkDelta: ForkBeatDelta | null
): string {
  const rec = replay.record;
  const sections: string[] = [];

  // Fork Forensics Block when fork replay is active
  if (fork && forkComp && forkDelta) {
    const divergedList = forkDelta.seatDeltas
      .filter((d) => d.dist > 0 || d.carryingChanged || d.kitChanged)
      .slice(0, 6);
    sections.push(`
      <section class="drawer-section fork-card">
        <div class="section-label">COUNTERFACTUAL FORK COMPARISON</div>
        <div class="fork-meta-row mono">
          <span>Fork Beat: <strong>B${forkComp.forkBeat}</strong></span>
          <span>First Δ: <strong>B${forkComp.firstDivergenceBeat}</strong></span>
        </div>
        <div class="fork-score-grid mono">
          <div>Primary Final: <strong>${rec.finalScore[0]}–${rec.finalScore[1]}</strong></div>
          <div>Fork Final: <strong>${fork.record.finalScore[0]}–${fork.record.finalScore[1]}</strong></div>
          <div>Now (B${beat}) Primary: <strong>${forkDelta.scorePrimary[0]}–${forkDelta.scorePrimary[1]}</strong></div>
          <div>Now (B${beat}) Fork: <strong>${forkDelta.scoreFork[0]}–${forkDelta.scoreFork[1]}</strong></div>
        </div>
        ${fork.record.forkMeta?.hypothesis ? `<p class="coach-note">${esc(fork.record.forkMeta.hypothesis)}</p>` : ''}
        <div class="fork-deltas">
          ${
            divergedList.length > 0
              ? divergedList
                  .map(
                    (d) =>
                      `<span class="delta-chip ${d.team === 0 ? 't-ember' : 't-tide'}">S${d.seatId} Δ${d.dist}t${d.kitChanged ? ' KIT' : ''}${d.carryingChanged ? ' FLAG' : ''}</span>`
                  )
                  .join('')
              : '<span class="muted">Zero divergence at current beat (pre-fork exact state parity).</span>'
          }
        </div>
      </section>
    `);
  }

  // Kickoff & Halftime Kit Drafts (dynamic team sizes: 3v3 or 6v6!)
  const emberSize = rec.config.kits[0]?.length ?? Math.floor((rec.frames[0]?.players.length ?? 12) / 2);
  sections.push(`
    <section class="drawer-section">
      <div class="section-label">KICKOFF &amp; HALFTIME KIT ROSTER</div>
      <div class="roster-block">
        <div class="roster-title">Ember Kickoff Draft</div>
        ${renderKitRow(rec.config.kits[0], 0)}
        ${rec.halftimeKits ? `<div class="roster-title">Ember Halftime Swap (B60)</div>${renderKitRow(rec.halftimeKits[0], 0)}` : ''}
        <div class="roster-title">Tide Kickoff Draft</div>
        ${renderKitRow(rec.config.kits[1], emberSize)}
        ${rec.halftimeKits ? `<div class="roster-title">Tide Halftime Swap (B60)</div>${renderKitRow(rec.halftimeKits[1], emberSize)}` : ''}
      </div>
    </section>
  `);

  // Mode B Coach Interventions & Hot-Patch Diffs (supports both coach.interventions & ctf-eval coachEvents!)
  const coach = replay.coach;
  const interventions = coach?.interventions ?? [];
  if (coach && (interventions.length > 0 || coach.summary)) {
    const summaryBar = coach.summary
      ? `<div class="coach-summary-bar mono">
           <span>Calls: <strong>${coach.summary.interventions}</strong></span>
           <span>Patches: <strong>${coach.summary.patchesApplied}</strong></span>
           <span>Swaps: <strong>${coach.summary.kitSwaps}</strong></span>
           <span>Rollbacks: <strong>${coach.summary.rollbacks}</strong></span>
         </div>`
      : '';
    sections.push(`
      <section class="drawer-section">
        <div class="section-label">${esc(coach.mode || 'MODE B COACH INTERVENTIONS')}</div>
        ${summaryBar}
        <div class="coach-list">
          ${interventions
            .map((iv) => {
              const activeCls = iv.beat <= beat ? 'is-applied' : 'is-upcoming';
              const statusPill = iv.rolledBack
                ? '<span class="ev-badge ev-int">ROLLED BACK</span>'
                : iv.patchApplied
                  ? '<span class="ev-badge ev-catch">PATCHED</span>'
                  : '';
              const kitSwapHtml =
                iv.kitBefore && iv.kitAfter
                  ? `<div class="kit-swap-mini"><span class="muted">Swap:</span> ${renderKitRow(iv.kitAfter)}</div>`
                  : '';
              return `
                <article class="coach-item ${activeCls}">
                  <div class="coach-item-head">
                    ${teamPill(iv.team)}
                    <button type="button" class="beat-jump-btn mono" data-jump-beat="${iv.beat}">B${String(iv.beat).padStart(3, '0')}</button>
                    ${statusPill}
                    <span class="coach-kind">${esc(iv.kind.replace(/_/g, ' '))}</span>
                  </div>
                  <div class="coach-title">${esc(iv.title)}</div>
                  <p class="coach-note">${esc(iv.summary)}</p>
                  ${kitSwapHtml}
                  ${iv.diff ? renderDiffCode(iv.diff) : ''}
                </article>
              `;
            })
            .join('')}
        </div>
      </section>
    `);
  } else {
    sections.push(`
      <section class="drawer-section">
        <div class="section-label">CONTROLLER HASHES</div>
        <div class="mono hash-list">
          <div>Ember: ${esc(rec.controllerHashes[0])}</div>
          <div>Tide:  ${esc(rec.controllerHashes[1])}</div>
          <div>Final: ${esc(rec.finalHash)}</div>
        </div>
      </section>
    `);
  }

  return sections.join('');
}

export function renderDrawerContent(
  container: HTMLElement,
  opts: {
    tab: DrawerTab;
    replay: LoadedReplay;
    beat: number;
    selectedSeat: number | null;
    showFullMatchStats: boolean;
    fork: LoadedReplay | null;
    forkComp: ForkComparison | null;
    forkDelta: ForkBeatDelta | null;
    onJumpBeat: (beat: number) => void;
    onToggleStatsScope: (full: boolean) => void;
  }
): void {
  let html = '';
  if (opts.tab === 'feed') {
    html = renderFeedTab(opts.replay, opts.beat, opts.selectedSeat);
  } else if (opts.tab === 'stats') {
    html = renderStatsTab(opts.replay, opts.beat, opts.showFullMatchStats);
  } else {
    html = renderCoachTab(opts.replay, opts.beat, opts.fork, opts.forkComp, opts.forkDelta);
  }
  container.innerHTML = html;

  container.querySelectorAll<HTMLButtonElement>('[data-jump-beat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const b = Number(btn.dataset.jumpBeat ?? '0');
      if (Number.isFinite(b)) opts.onJumpBeat(b);
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-stats-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      opts.onToggleStatsScope(btn.dataset.statsScope === 'full');
    });
  });
}
