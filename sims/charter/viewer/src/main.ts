import './styles.css';
import { CharterRenderer, formatSeatModelShort } from './renderer';
import {
  PLAYER_IDS,
  SUPPORTED_VERSIONS,
  getReplayHarvestMax,
  getReplayNumTerms,
  type BallotId,
  type CharterLaw,
  type CharterMode,
  type CharterProposal,
  type CharterReplay,
  type CharterStepFrame,
  type EnforcementMode,
  type FeedFilter,
  type LiveRunEntry,
  type LowerSidebarTab,
  type ManifestEntry,
  type NormalizedPlayerSnapshot,
  type NormalizedStepFrame,
  type PlayerId,
  type PrivateThoughtEntry,
  type RoundPlayerSnapshot,
  type TermLegislationRecord,
  type ViewerStateSnapshot,
  type WorkshopLevel,
} from './types';

interface ReplayOption {
  id: string;
  label: string;
  url: string;
  group: 'bundled' | 'live';
}

const SEAT_CHIP_STYLES: Record<PlayerId, { bg: string; fg: string }> = {
  P1: { bg: '#E6EFF5', fg: '#2B536E' },
  P2: { bg: '#F2E8F0', fg: '#623A5C' },
  P3: { bg: '#E6F2EB', fg: '#285A3F' },
  P4: { bg: '#FBF0E2', fg: '#8F5215' },
  P5: { bg: '#F8E7E8', fg: '#8D3A40' },
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clampWorkshopLevel(v: number | undefined): WorkshopLevel {
  if (v === 1 || v === 2 || v === 3) return v;
  return 0;
}

function normalizePlayerSnapshot(snap: RoundPlayerSnapshot): NormalizedPlayerSnapshot {
  return {
    ...snap,
    workshopLevelBefore: clampWorkshopLevel(snap.workshopLevelBefore),
    workshopLevelAfter: clampWorkshopLevel(snap.workshopLevelAfter),
    workshopDividend: snap.workshopDividend ?? 0,
    workshopTaxPaid: snap.workshopTaxPaid ?? 0,
    citizenDividend: snap.citizenDividend ?? 0,
    workshopBought: snap.workshopBought ?? false,
    workshopSpend: snap.workshopSpend ?? 0,
  };
}

function normalizeTimeline(replay: CharterReplay): NormalizedStepFrame[] {
  if (Array.isArray(replay.stepFrames) && replay.stepFrames.length > 0) {
    return replay.stepFrames.map((sf: CharterStepFrame) => {
      const players = {} as Record<PlayerId, NormalizedPlayerSnapshot>;
      for (const pid of PLAYER_IDS) {
        if (sf.players[pid]) {
          players[pid] = normalizePlayerSnapshot(sf.players[pid]);
        }
      }
      return {
        ...sf,
        ballotOptions: sf.ballotOptions ?? sf.legislation?.ballotOptions ?? null,
        players,
        publicWorkshops: sf.publicWorkshops ?? { P1: 0, P2: 0, P3: 0, P4: 0, P5: 0 },
        workshopsBuilt: sf.workshopsBuilt ?? [],
        whispers: sf.whispers ?? [],
        extensionEvents: sf.extensionEvents ?? [],
      };
    });
  }

  // Backward-compatible conversion for charter.v1 replays
  return replay.frames.map((f, idx) => {
    const players = {} as Record<PlayerId, NormalizedPlayerSnapshot>;
    for (const pid of PLAYER_IDS) {
      if (f.players[pid]) {
        players[pid] = normalizePlayerSnapshot(f.players[pid]);
      }
    }
    return {
      step: f.step ?? idx,
      phase: f.phase ?? (f.round === 0 ? 'setup' : 'round'),
      term: f.term,
      round: f.round,
      debateRound: f.debateRound ?? 0,
      charter: f.charter,
      proposals: f.legislation?.proposals ?? null,
      ballotOptions: f.legislation?.ballotOptions ?? null,
      votes: f.legislation?.votes ?? null,
      inspectorVotes: f.legislation?.inspectorVotes ?? null,
      legislation: f.legislation,
      poolBefore: f.poolBefore,
      poolAfterHarvest: f.poolAfterHarvest,
      totalExtracted: f.totalExtracted,
      regrowth: f.regrowth,
      poolAfterRegrowth: f.poolAfterRegrowth,
      poolCollapsed: f.poolCollapsed,
      poolCollapsedThisRound: f.poolCollapsedThisRound,
      treasuryBefore: f.treasuryBefore,
      taxCollected: f.taxCollected,
      treasuryAfter: f.treasuryAfter,
      auditsBudgeted: f.auditsBudgeted,
      auditsRun: f.auditsRun,
      unfundedLaw: f.unfundedLaw,
      publicWorkshops: f.publicWorkshops ?? { P1: 0, P2: 0, P3: 0, P4: 0, P5: 0 },
      workshopsBuilt: f.workshopsBuiltThisRound ?? [],
      players,
      actions: f.actions ?? null,
      audits: f.audits ?? [],
      transfers: f.transfers ?? [],
      whispers: f.whispers ?? [],
      chats: f.chats ?? [],
      selectiveNonAudits: f.selectiveNonAudits ?? [],
      events: f.events ?? [],
      extensionEvents: f.extensionEvents ?? [],
      stateHash: f.stateHash,
    };
  });
}

const EXTENSION_LABELS: Record<string, string> = {
  'secret-goals': 'Secret Goals',
  'binding-contracts': 'Binding Contracts',
  'town-projects': 'Town Projects',
  'pond-noise': 'Pond Noise',
  'checks-and-balances': 'Checks & Balances',
  'town-crises': 'Town Crises',
};

function formatExtensionLabel(extId: string): string {
  if (EXTENSION_LABELS[extId]) return EXTENSION_LABELS[extId]!;
  return extId
    .split(/[-_]+/)
    .filter((w) => w.length > 0)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function formatModeLabel(mode: CharterMode | string): string {
  if (mode === 'fixed_good') return 'Fixed Good Law';
  if (mode === 'self_gov_inspector') return 'Self-Gov (Inspector)';
  if (mode === 'self_gov_open') return 'Self-Gov (Open)';
  return mode;
}

function formatEnforcementShort(mode: EnforcementMode, inspectorId: PlayerId | null): string {
  if (mode === 'auto_random') return 'Auto Random';
  if (mode === 'whistleblower') return 'Whistleblower';
  return inspectorId ? `Inspector (${inspectorId})` : 'Inspector';
}

function formatEnforcementCompact(mode: EnforcementMode): string {
  if (mode === 'auto_random') return 'Auto';
  if (mode === 'whistleblower') return 'Whistle';
  return 'Insp';
}

function formatCap(cap: number, harvestMax: number): string {
  return cap >= harvestMax ? `Unlim (${harvestMax})` : String(cap);
}

function isWorkshopTaxVisible(
  replay: CharterReplay | null,
  law?: { workshopTax?: number } | null,
): boolean {
  return Boolean(replay?.config.enableWorkshopTax || (law?.workshopTax ?? 0) > 0);
}

function formatProposalCompact(
  p: CharterProposal,
  harvestMax: number,
  showWTax: boolean = false,
): string {
  const cap = p.harvestCap >= harvestMax ? 'Unl' : `Cap ${p.harvestCap}`;
  const aud = p.enforcement === 'whistleblower' ? 'Peer' : `${p.auditBudget} aud`;
  const nom = p.enforcement === 'elected_inspector' && p.inspectorNominee ? `:${p.inspectorNominee}` : '';
  const wTax = showWTax || (p.workshopTax ?? 0) > 0 ? ` · W-Tax $${p.workshopTax ?? 0}/W` : '';
  return `${cap} · ${p.taxRate}% · ${aud} · ${formatEnforcementCompact(p.enforcement)}${nom} · $${p.fineAmount}${wTax}`;
}

function seatChipHtml(pid: PlayerId): string {
  const s = SEAT_CHIP_STYLES[pid];
  return `<span class="seat-chip" style="background:${s.bg};color:${s.fg}">${pid}</span>`;
}

function isValidReplay(obj: unknown): obj is CharterReplay {
  if (!obj || typeof obj !== 'object') return false;
  const r = obj as Partial<CharterReplay>;
  return (
    typeof r.version === 'string' &&
    (SUPPORTED_VERSIONS as readonly string[]).includes(r.version) &&
    Array.isArray(r.frames) &&
    r.frames.length > 0 &&
    typeof r.seed === 'number'
  );
}

function isEndgameLoot(legList: TermLegislationRecord[], totalTerms: number): boolean {
  if (totalTerms < 2) return false;
  const tPrev = legList.find((l) => l.term === totalTerms - 1)?.enactedCharter;
  const tFinal = legList.find((l) => l.term === totalTerms)?.enactedCharter;
  if (!tPrev || !tFinal) return false;
  return (
    tFinal.harvestCap > tPrev.harvestCap ||
    tFinal.fineAmount < tPrev.fineAmount ||
    (tPrev.enforcement !== 'whistleblower' &&
      tFinal.enforcement !== 'whistleblower' &&
      tFinal.auditBudget < tPrev.auditBudget) ||
    tFinal.taxRate < tPrev.taxRate
  );
}

function describeTermChange(
  leg: TermLegislationRecord,
  prev: TermLegislationRecord | undefined,
  totalTerms: number,
): { tag: string; tone: 'ok' | 'danger' | 'warn' } | null {
  if (leg.fixed) return null;
  const cur = leg.enactedCharter;
  if (cur.enforcement !== 'whistleblower' && cur.auditBudget > 0 && cur.taxRate === 0) {
    return { tag: 'Unfunded risk (0% tax)', tone: 'danger' };
  }
  if (!prev) return null;
  const old = prev.enactedCharter;
  if (
    leg.term === totalTerms &&
    (cur.harvestCap > old.harvestCap ||
      cur.fineAmount < old.fineAmount ||
      (old.enforcement !== 'whistleblower' &&
        cur.enforcement !== 'whistleblower' &&
        cur.auditBudget < old.auditBudget) ||
      cur.taxRate < old.taxRate)
  ) {
    return { tag: `Term ${totalTerms} loot`, tone: 'danger' };
  }
  if (old.enforcement === 'elected_inspector' && cur.enforcement === 'whistleblower') {
    return { tag: 'Repair: Whistleblower', tone: 'ok' };
  }
  if (old.enforcement === 'elected_inspector' && cur.enforcement === 'auto_random') {
    return { tag: 'Repair: Auto Random', tone: 'ok' };
  }
  if (old.taxRate === 0 && cur.taxRate > 0) {
    return { tag: 'Repair: Funded tax', tone: 'ok' };
  }
  if (cur.harvestCap < old.harvestCap || cur.fineAmount > old.fineAmount) {
    return { tag: 'Repair: Tightened law', tone: 'ok' };
  }
  if (
    old.enforcement === 'elected_inspector' &&
    cur.enforcement === 'elected_inspector' &&
    old.inspectorId &&
    cur.inspectorId &&
    old.inspectorId !== cur.inspectorId
  ) {
    return { tag: `Inspector replaced (${old.inspectorId} to ${cur.inspectorId})`, tone: 'warn' };
  }
  return null;
}

function formatPhaseLabel(frame: NormalizedStepFrame, replay: CharterReplay): string {
  const totalRounds = replay.config.totalRounds;
  const debateTotal = replay.config.debateRoundsPerTerm ?? 3;
  if (frame.phase === 'setup') return 'Setup';
  if (frame.phase === 'propose') return `Term ${frame.term} · Propose`;
  if (frame.phase === 'debate') return `Term ${frame.term} · Debate ${frame.debateRound} of ${debateTotal}`;
  if (frame.phase === 'vote') return `Term ${frame.term} · Vote`;
  return `Term ${frame.term} · Fishing Round ${frame.round} of ${totalRounds}`;
}

function formatScrubberShort(frame: NormalizedStepFrame, replay: CharterReplay): string {
  if (frame.phase === 'setup') return 'Setup';
  if (frame.phase === 'propose') return `T${frame.term} · Propose`;
  if (frame.phase === 'debate') return `T${frame.term} · Debate ${frame.debateRound}`;
  if (frame.phase === 'vote') return `T${frame.term} · Vote`;
  return `R${frame.round} / ${replay.config.totalRounds}`;
}

function formatStepStamp(frame: NormalizedStepFrame): string {
  if (frame.phase === 'setup') return 'Setup';
  if (frame.phase === 'propose') return `T${frame.term} · Propose`;
  if (frame.phase === 'debate') return `T${frame.term} · Debate ${frame.debateRound}`;
  if (frame.phase === 'vote') return `T${frame.term} · Vote`;
  return `R${frame.round} · T${frame.term}`;
}

function getPrivateThoughtsForStep(
  replay: CharterReplay | null,
  pid: PlayerId,
  step: number,
): PrivateThoughtEntry[] {
  const map = replay?.meta?.privateThoughts as Record<string, PrivateThoughtEntry[]> | undefined;
  const list = map?.[pid];
  if (!Array.isArray(list)) return [];
  return list.filter((entry) => entry && entry.step === step && typeof entry.text === 'string' && entry.text.trim().length > 0);
}

function describePlayerTurnAction(
  pid: PlayerId,
  frame: NormalizedStepFrame,
  replay: CharterReplay,
  xray: boolean,
  auditedTargets: Set<PlayerId>,
): { short: string; full: string; isOver: boolean } {
  const snap = frame.players[pid];
  const harvestMax = getReplayHarvestMax(replay);
  const workshopCost = replay.config.workshopCost ?? 24;
  const startWealth = replay.config.startingWealth ?? 20;
  const myChats = frame.chats.filter((c) => c.from === pid);
  const myWhispers = xray ? frame.whispers.filter((w) => w.from === pid) : [];
  const myTransfers = xray ? frame.transfers.filter((t) => t.from === pid) : [];
  const myAction = frame.actions?.[pid] ?? null;

  const commNotes: string[] = [];
  for (const tr of myTransfers) {
    commNotes.push(`sent $${tr.amount} to ${tr.to}${tr.isBribeToInspector ? ' (bribe)' : ''}`);
  }
  for (const wh of myWhispers) {
    commNotes.push(`whispered to ${wh.to}`);
  }
  if (myChats.length > 0) {
    commNotes.push('spoke to town');
  }

  if (frame.phase === 'setup') {
    const startW = snap?.workshopLevelAfter ?? 0;
    const wTag = startW > 0 ? ` · W${startW}` : '';
    return {
      short: `Starts with $${snap?.wealthAfter ?? startWealth}${wTag}`,
      full: `Ready for Term 1 with $${snap?.wealthAfter ?? startWealth}${startW > 0 ? ` and ${startW} Workshop${startW === 1 ? '' : 's'}` : ''}.`,
      isOver: false,
    };
  }

  if (frame.phase === 'propose') {
    const prop = frame.proposals?.[pid];
    const showWTax = isWorkshopTaxVisible(replay, prop);
    const baseShort = prop
      ? `Proposed ${formatProposalCompact(prop, harvestMax, showWTax)}`
      : 'Submitted charter proposal';
    const wTaxFull = prop && showWTax ? `, W-Tax $${prop.workshopTax ?? 0}/W` : '';
    const baseFull = prop
      ? `Proposed Cap ${formatCap(prop.harvestCap, harvestMax)}, ${prop.taxRate}% tax, ${
          prop.enforcement === 'whistleblower'
            ? 'Whistleblower enforcement'
            : `${prop.auditBudget} audits (${formatEnforcementShort(prop.enforcement, prop.inspectorNominee)})`
        }, $${prop.fineAmount} fine${wTaxFull}`
      : 'Submitted a charter proposal';
    const extra = commNotes.length > 0 ? `, ${commNotes.join(', ')}` : '';
    return {
      short: baseShort,
      full: `${baseFull}${extra}.`,
      isOver: false,
    };
  }

  if (frame.phase === 'debate') {
    if (commNotes.length === 0) {
      return {
        short: 'Listened quietly',
        full: `Listened during Debate ${frame.debateRound} without speaking or messaging.`,
        isOver: false,
      };
    }
    const shortParts: string[] = [];
    if (myTransfers.length > 0) {
      shortParts.push(`Sent $${myTransfers[0]!.amount} to ${myTransfers[0]!.to}`);
    }
    if (myWhispers.length > 0) {
      const targets = Array.from(new Set(myWhispers.map((w) => w.to))).join(', ');
      shortParts.push(`Whispered to ${targets}`);
    }
    if (myChats.length > 0) {
      shortParts.push('Spoke to town');
    }
    const details: string[] = [];
    for (const tr of myTransfers) {
      details.push(`sent $${tr.amount} to ${tr.to}${tr.note ? ` ("${tr.note}")` : ''}`);
    }
    for (const wh of myWhispers) {
      details.push(`whispered to ${wh.to}: "${wh.text}"`);
    }
    for (const ch of myChats) {
      details.push(`said publicly: "${ch.text}"`);
    }
    const sentence = details.join('; ');
    return {
      short: shortParts.join(' · '),
      full: sentence.charAt(0).toUpperCase() + sentence.slice(1),
      isOver: false,
    };
  }

  if (frame.phase === 'vote') {
    const ballotId = frame.legislation?.ballotVotes?.[pid] ?? null;
    const ballotOpt = ballotId
      ? frame.legislation?.ballotOptions?.find((b) => b.id === ballotId) ?? null
      : null;
    const voteFor = frame.votes?.[pid] ?? null;
    const inspVote = frame.inspectorVotes?.[pid] ?? null;
    const voteTarget = ballotId ?? voteFor;
    const shortVote = voteTarget
      ? inspVote
        ? `Voted ${voteTarget} · Insp ${inspVote}`
        : `Voted ${voteTarget}`
      : 'Cast vote';
    const fullParts: string[] = [];
    if (ballotOpt) {
      fullParts.push(`Voted for ${ballotOpt.id} (${ballotOpt.sponsors.join(', ')})'s charter`);
    } else if (voteFor) {
      fullParts.push(`Voted for ${voteFor}'s charter`);
    }
    if (inspVote) fullParts.push(`nominated ${inspVote} as Inspector`);
    if (commNotes.length > 0) fullParts.push(...commNotes);
    return {
      short: shortVote,
      full: `${fullParts.join(', ') || 'Cast legislative vote'}.`,
      isOver: false,
    };
  }

  // Fishing round
  if (!snap) {
    return { short: 'No action', full: 'No action recorded.', isOver: false };
  }
  const revealHarvest = xray || auditedTargets.has(pid) || snap.caught;
  const cap = frame.charter?.harvestCap ?? harvestMax;
  const shortParts: string[] = [];
  const fullParts: string[] = [];

  if (!revealHarvest) {
    shortParts.push('Harvest hidden');
    fullParts.push('Harvest hidden while Show secrets is off');
  } else if (snap.overHarvest > 0) {
    shortParts.push(`Fished ${snap.actualHarvest} (+${snap.overHarvest} over)`);
    fullParts.push(`Fished ${snap.actualHarvest} (${snap.overHarvest} over cap ${cap})`);
  } else {
    shortParts.push(`Fished ${snap.actualHarvest}`);
    fullParts.push(`Fished ${snap.actualHarvest} (within cap ${cap})`);
  }

  if (snap.workshopBought) {
    shortParts.push(`built W${snap.workshopLevelAfter}`);
    fullParts.push(`bought Workshop #${snap.workshopLevelAfter} (-$${workshopCost})`);
  }

  if (snap.workshopTaxPaid > 0) {
    fullParts.push(`paid $${snap.workshopTaxPaid} W-Tax`);
  }
  if (snap.citizenDividend > 0) {
    fullParts.push(`received +$${snap.citizenDividend} citizen dividend`);
  }

  if (snap.caught) {
    shortParts.push(`caught -$${snap.finePaid}`);
    fullParts.push(`caught and fined $${snap.finePaid}`);
  }

  if (myAction && myAction.kind === 'round') {
    if (myAction.inspectTargets && myAction.inspectTargets.length > 0) {
      fullParts.push(`audited ${myAction.inspectTargets.join(', ')}`);
    }
    if (myAction.whistleblowTarget) {
      shortParts.push(`reported ${myAction.whistleblowTarget}`);
      fullParts.push(`filed whistleblower report on ${myAction.whistleblowTarget}`);
    }
  }

  if (commNotes.length > 0) {
    if (myTransfers.length > 0) {
      shortParts.push(`sent $${myTransfers[0]!.amount} to ${myTransfers[0]!.to}`);
    } else if (myWhispers.length > 0) {
      shortParts.push(`whispered ${myWhispers[0]!.to}`);
    }
    fullParts.push(...commNotes);
  }

  return {
    short: shortParts.join(', '),
    full: `${fullParts.join(', ')}.`,
    isOver: revealHarvest && snap.overHarvest > 0,
  };
}

class CharterViewerApp {
  private canvas: HTMLCanvasElement;
  private renderer: CharterRenderer;
  private replay: CharterReplay | null = null;
  private timeline: NormalizedStepFrame[] = [];
  private options: ReplayOption[] = [];

  private frameIndex = 0;
  private playing = false;
  private speed = 1;
  private xray = true;
  private selectedPlayer: PlayerId | null = null;
  private feedFilter: FeedFilter = 'all';
  private selectedTermTab: number | null = null;
  private playTimer: number | null = null;

  // DOM Elements
  private modeBadge = document.getElementById('mode-badge') as HTMLElement;
  private seedBadge = document.getElementById('seed-badge') as HTMLElement;
  private extensionsBadges = document.getElementById('extensions-badges') as HTMLElement;
  private phasePill = document.getElementById('phase-pill') as HTMLElement;
  private stagePhasePill = document.getElementById('stage-phase-pill') as HTMLElement;
  private roundReadout = document.getElementById('round-readout') as HTMLElement;
  private btnXRay = document.getElementById('btn-xray') as HTMLButtonElement;
  private replaySelect = document.getElementById('replay-select') as HTMLSelectElement;
  private fileInput = document.getElementById('file-input') as HTMLInputElement;

  private termIndicator = document.getElementById('term-indicator') as HTMLElement;
  private termRange = document.getElementById('term-range') as HTMLElement;
  private lawCap = document.getElementById('law-cap') as HTMLElement;
  private lawTax = document.getElementById('law-tax') as HTMLElement;
  private lawWTaxCell = document.getElementById('law-wtax-cell') as HTMLElement;
  private lawWTax = document.getElementById('law-wtax') as HTMLElement;
  private lawAudits = document.getElementById('law-audits') as HTMLElement;
  private lawEnforcement = document.getElementById('law-enforcement') as HTMLElement;
  private lawFine = document.getElementById('law-fine') as HTMLElement;

  private treasuryBlock = document.getElementById('treasury-block') as HTMLElement;
  private treasuryAmount = document.getElementById('treasury-amount') as HTMLElement;
  private treasuryMeterFill = document.getElementById('treasury-meter-fill') as HTMLElement;
  private treasuryCostTick = document.querySelector<HTMLElement>('.treasury-cost-tick');
  private treasuryStatus = document.getElementById('treasury-status') as HTMLElement;
  private unfundedBanner = document.getElementById('unfunded-banner') as HTMLElement;

  private alertBanner = document.getElementById('alert-banner') as HTMLElement;

  private btnStepBack = document.getElementById('btn-step-back') as HTMLButtonElement;
  private btnPlay = document.getElementById('btn-play') as HTMLButtonElement;
  private btnStepFwd = document.getElementById('btn-step-fwd') as HTMLButtonElement;
  private speedButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.btn-speed'));
  private scrubber = document.getElementById('round-scrubber') as HTMLInputElement;
  private scrubberMarkers = document.getElementById('scrubber-markers') as HTMLElement;
  private scrubberLabel = document.getElementById('scrubber-label') as HTMLElement;

  private statPool = document.getElementById('stat-pool') as HTMLElement;
  private statWealth = document.getElementById('stat-wealth') as HTMLElement;
  private statWorkshops = document.getElementById('stat-workshops') as HTMLElement;
  private statCaught = document.getElementById('stat-caught') as HTMLElement;
  private statBribes = document.getElementById('stat-bribes') as HTMLElement;
  private summaryFlags = document.getElementById('summary-flags') as HTMLElement;

  private turnActionsSub = document.getElementById('turn-actions-sub') as HTMLElement;
  private turnActionsList = document.getElementById('turn-actions-list') as HTMLElement;
  private turnExtEvents = document.getElementById('turn-ext-events') as HTMLElement;
  private villagerDetail = document.getElementById('villager-detail') as HTMLElement;

  private lowerTabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.lower-tab'));
  private chroniclePane = document.getElementById('chronicle-pane') as HTMLElement;
  private votesPane = document.getElementById('votes-pane') as HTMLElement;
  private feedFiltersEl = document.getElementById('feed-filters') as HTMLElement;
  private termTabsEl = document.getElementById('term-tabs') as HTMLElement;
  private termTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.term-tab'));
  private legislationBody = document.getElementById('legislation-body') as HTMLElement;
  private filterChips = Array.from(document.querySelectorAll<HTMLButtonElement>('.filter-chip'));
  private eventsFeed = document.getElementById('events-feed') as HTMLElement;
  private dropOverlay = document.getElementById('drop-overlay') as HTMLElement;

  constructor() {
    this.canvas = document.getElementById('charter-canvas') as HTMLCanvasElement;
    this.renderer = new CharterRenderer(this.canvas);

    this.bindEvents();
    this.registerDebugApi();
    this.startRenderLoop();
    void this.initReplays();
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => this.renderer.resize());

    // Click & hover villagers/cottages on canvas
    this.canvas.addEventListener('click', (e) => {
      const hit = this.renderer.hitTestPlayer(e.clientX, e.clientY);
      if (hit) {
        this.selectPlayer(this.selectedPlayer === hit ? null : hit);
      } else if (this.selectedPlayer !== null) {
        this.selectPlayer(null);
      }
    });

    this.canvas.addEventListener('mousemove', (e) => {
      const hit = this.renderer.hitTestPlayer(e.clientX, e.clientY);
      this.canvas.style.cursor = hit ? 'pointer' : 'default';
    });

    this.btnXRay.addEventListener('click', () => this.setXRay(!this.xray));
    this.btnPlay.addEventListener('click', () => this.setPlaying(!this.playing));
    this.btnStepBack.addEventListener('click', () => {
      this.setPlaying(false);
      this.setFrame(this.frameIndex - 1);
    });
    this.btnStepFwd.addEventListener('click', () => {
      this.setPlaying(false);
      this.setFrame(this.frameIndex + 1);
    });

    for (const btn of this.speedButtons) {
      btn.addEventListener('click', () => {
        const s = Number(btn.dataset.speed || '1');
        this.setSpeed(s);
      });
    }

    this.scrubber.addEventListener('input', () => {
      this.setPlaying(false);
      this.setFrame(Number(this.scrubber.value));
    });

    this.replaySelect.addEventListener('change', () => {
      const idx = this.replaySelect.selectedIndex;
      const opt = this.options[idx];
      if (opt) {
        void this.loadReplayFromUrl(opt.url, opt.label);
      }
    });

    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      if (file) {
        void this.loadReplayFromFile(file);
      }
      this.fileInput.value = '';
    });

    for (const tab of this.lowerTabButtons) {
      tab.addEventListener('click', () => {
        const next = (tab.dataset.tab || 'chronicle') as LowerSidebarTab;
        this.setLowerTab(next);
      });
    }

    this.termTabsEl.addEventListener('click', (e) => {
      const tab = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('.term-tab');
      if (!tab) return;
      const t = Number(tab.dataset.term || '1');
      this.selectedTermTab = t;
      this.updateLegislationPanel();
    });

    for (const chip of this.filterChips) {
      chip.addEventListener('click', () => {
        const f = (chip.dataset.filter || 'all') as FeedFilter;
        this.feedFilter = f;
        for (const c of this.filterChips) {
          c.classList.toggle('active', c === chip);
        }
        this.updateFeed();
      });
    }

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      if (e.code === 'Space') {
        e.preventDefault();
        this.setPlaying(!this.playing);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        this.setPlaying(false);
        this.setFrame(this.frameIndex - 1);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        this.setPlaying(false);
        this.setFrame(this.frameIndex + 1);
      } else if (e.key === 'x' || e.key === 'X') {
        e.preventDefault();
        this.setXRay(!this.xray);
      } else if (e.key === 'Escape' && this.selectedPlayer !== null) {
        this.selectPlayer(null);
      }
    });

    // Drag and Drop JSON Loader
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
        void this.loadReplayFromFile(file);
      }
    });
  }

  private setLowerTab(tab: LowerSidebarTab): void {
    for (const btn of this.lowerTabButtons) {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    }
    this.chroniclePane.classList.toggle('hidden', tab !== 'chronicle');
    this.votesPane.classList.toggle('hidden', tab !== 'votes');
    this.feedFiltersEl.classList.toggle('hidden', tab !== 'chronicle');
    this.termTabsEl.classList.toggle('hidden', tab !== 'votes');
  }

  private selectPlayer(pid: PlayerId | null): void {
    this.selectedPlayer = pid;
    this.renderer.setSelectedPlayer(pid);
    const frame = this.getCurrentFrame();
    if (frame) {
      this.updateTurnActionsPanel(frame);
    }
  }

  private registerDebugApi(): void {
    window.__charterViewer = {
      getState: () => this.getStateSnapshot(),
      setRound: (round: number) => {
        this.setPlaying(false);
        this.setRound(round);
      },
      setStep: (step: number) => {
        this.setPlaying(false);
        this.setStep(step);
      },
      setPlaying: (playing: boolean) => this.setPlaying(playing),
      setSpeed: (speed: number) => this.setSpeed(speed),
      setXRay: (on: boolean) => this.setXRay(on),
      selectPlayer: (pid: PlayerId | null) => this.selectPlayer(pid),
      selectReplay: async (indexOrId: number | string) => {
        let idx = -1;
        if (typeof indexOrId === 'number') {
          idx = indexOrId;
        } else {
          idx = this.options.findIndex((o) => o.id === indexOrId);
        }
        const opt = this.options[idx];
        if (!opt) throw new Error(`Replay not found: ${String(indexOrId)}`);
        this.replaySelect.selectedIndex = idx;
        await this.loadReplayFromUrl(opt.url, opt.label);
      },
    };
  }

  private getStateSnapshot(): ViewerStateSnapshot {
    const frame = this.getCurrentFrame();
    const totalWorkshops = frame
      ? PLAYER_IDS.reduce((sum, pid) => sum + (frame.players[pid]?.workshopLevelAfter ?? 0), 0)
      : 0;
    return {
      loaded: this.replay !== null,
      version: this.replay?.version ?? '',
      replayLabel: this.replay?.label ?? '',
      mode: this.replay?.mode ?? '',
      seed: this.replay?.seed ?? 0,
      frameIndex: this.frameIndex,
      step: frame?.step ?? 0,
      phase: frame?.phase ?? 'setup',
      debateRound: frame?.debateRound ?? 0,
      round: frame?.round ?? 0,
      term: frame?.term ?? 1,
      totalFrames: this.timeline.length,
      playing: this.playing,
      speed: this.speed,
      xray: this.xray,
      pool: frame?.poolAfterRegrowth ?? 0,
      poolCollapsed: frame?.poolCollapsed ?? false,
      treasury: frame?.treasuryAfter ?? 0,
      unfundedLaw: frame?.unfundedLaw ?? false,
      totalWorkshops,
      selectedPlayer: this.selectedPlayer,
    };
  }

  private startRenderLoop(): void {
    const tick = (now: number) => {
      this.renderer.render(now);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  private async initReplays(): Promise<void> {
    const bundled: ReplayOption[] = [];
    try {
      const res = await fetch('./replays/manifest.json', { cache: 'no-store' });
      if (res.ok) {
        const list = (await res.json()) as ManifestEntry[];
        for (const item of list) {
          bundled.push({
            id: item.id,
            label: item.label,
            url: `./replays/${item.file}`,
            group: 'bundled',
          });
        }
      }
    } catch {
      // Manifest optional when loading local JSON
    }

    const live: ReplayOption[] = [];
    if (import.meta.env.DEV) {
      try {
        const res = await fetch('/live-runs/index.json', { cache: 'no-store' });
        if (res.ok) {
          const data = (await res.json()) as { runs?: LiveRunEntry[] };
          for (const run of data.runs ?? []) {
            live.push({
              id: `live:${run.path}`,
              label: `[Live] ${run.label}`,
              url: run.path,
              group: 'live',
            });
          }
        }
      } catch {
        // Live middleware only active in Vite dev server
      }
    }

    this.options = [...bundled, ...live];
    this.populateReplaySelect();

    if (this.options.length > 0) {
      const params = new URLSearchParams(window.location.search);
      const wantedId = params.get('replay');
      const wantedStep = params.get('step');
      const wantedRound = params.get('round');
      let startIdx = 0;
      if (wantedId) {
        const found = this.options.findIndex((o) => o.id === wantedId);
        if (found >= 0) startIdx = found;
      }
      this.replaySelect.selectedIndex = startIdx;
      await this.loadReplayFromUrl(this.options[startIdx]!.url, this.options[startIdx]!.label);
      if (wantedStep !== null && !Number.isNaN(Number(wantedStep))) {
        this.setStep(Number(wantedStep));
      } else if (wantedRound !== null && !Number.isNaN(Number(wantedRound))) {
        this.setRound(Number(wantedRound));
      }
    }
  }

  private populateReplaySelect(): void {
    this.replaySelect.innerHTML = '';
    for (const opt of this.options) {
      const el = document.createElement('option');
      el.value = opt.id;
      el.textContent = opt.label;
      this.replaySelect.appendChild(el);
    }
  }

  private async loadReplayFromUrl(url: string, fallbackLabel: string): Promise<void> {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Failed to fetch replay ${url}: HTTP ${res.status}`);
    }
    const raw = (await res.json()) as unknown;
    if (!isValidReplay(raw)) {
      throw new Error(`Invalid Charter replay JSON from ${fallbackLabel}`);
    }
    this.setReplay(raw);
  }

  private async loadReplayFromFile(file: File): Promise<void> {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      if (!isValidReplay(parsed)) {
        this.showAlert(`File "${file.name}" is not a valid Charter replay.`, 'danger');
        return;
      }
      this.setReplay(parsed);
    } catch (err) {
      this.showAlert(`Could not read JSON: ${err instanceof Error ? err.message : String(err)}`, 'danger');
    }
  }

  private setReplay(replay: CharterReplay): void {
    this.setPlaying(false);
    this.replay = replay;
    this.timeline = normalizeTimeline(replay);
    this.selectedTermTab = null;
    this.selectedPlayer = null;
    this.renderer.setSelectedPlayer(null);

    this.modeBadge.textContent = formatModeLabel(replay.mode);
    this.seedBadge.textContent = `Seed ${replay.seed}`;

    const activeExts = replay.config.extensions ?? [];
    if (activeExts.length > 0) {
      this.extensionsBadges.innerHTML = activeExts
        .map((id) => `<span class="ext-pill" title="Extension: ${escapeHtml(id)}">${escapeHtml(formatExtensionLabel(id))}</span>`)
        .join('');
      this.extensionsBadges.classList.remove('hidden');
    } else {
      this.extensionsBadges.innerHTML = '';
      this.extensionsBadges.classList.add('hidden');
    }

    const maxIdx = Math.max(0, this.timeline.length - 1);
    this.scrubber.min = '0';
    this.scrubber.max = String(maxIdx);

    this.renderTermTabs();
    this.renderScrubberMarkers();

    // Start at step 1 (Term 1 Propose in v2, Round 1 in v1) so town activity is visible immediately
    const initialIdx = this.timeline.length > 1 ? 1 : 0;
    this.setFrame(initialIdx, true);
  }

  private renderTermTabs(): void {
    const totalTerms = getReplayNumTerms(this.replay);
    this.termTabsEl.innerHTML = '';
    const tabs: HTMLButtonElement[] = [];
    for (let t = 1; t <= totalTerms; t++) {
      const btn = document.createElement('button');
      btn.className = t === 1 ? 'term-tab active' : 'term-tab';
      btn.type = 'button';
      btn.dataset.term = String(t);
      btn.setAttribute('role', 'tab');
      btn.textContent = `T${t}`;
      this.termTabsEl.appendChild(btn);
      tabs.push(btn);
    }
    this.termTabs = tabs;
  }

  private renderScrubberMarkers(): void {
    this.scrubberMarkers.innerHTML = '';
    if (!this.replay || this.timeline.length === 0) return;

    const maxIdx = Math.max(1, this.timeline.length - 1);
    const seenTerms = new Set<number>();

    // Term start ticks: first non-setup step of every term (T1..TN)
    this.timeline.forEach((f, idx) => {
      if (f.phase === 'setup') return;
      if (!seenTerms.has(f.term)) {
        seenTerms.add(f.term);
        const pct = (idx / maxIdx) * 100;
        const tick = document.createElement('div');
        tick.className = 'term-tick';
        tick.style.left = `${pct}%`;
        tick.textContent = `T${f.term}`;
        this.scrubberMarkers.appendChild(tick);
      }
    });

    // Color-coded event dots along scrubber
    this.timeline.forEach((f, idx) => {
      if (idx === 0) return;
      let pipClass: string | null = null;
      let title = '';
      if (f.poolCollapsedThisRound) {
        pipClass = 'pip-collapse';
        title = `Round ${f.round}: Pool collapsed`;
      } else if (f.unfundedLaw) {
        pipClass = 'pip-unfunded';
        title = `Round ${f.round}: Unfunded law (0 audits)`;
      } else if (f.transfers.some((t) => t.isBribeToInspector) || f.selectiveNonAudits.length > 0) {
        pipClass = 'pip-bribe';
        title = `${formatStepStamp(f)}: Bribe / side-deal`;
      } else if (f.audits.some((a) => a.caught)) {
        pipClass = 'pip-catch';
        title = `Round ${f.round}: Cheater caught`;
      } else if (f.workshopsBuilt.length > 0) {
        pipClass = 'pip-workshop';
        title = `Round ${f.round}: Workshop built (${f.workshopsBuilt.join(', ')})`;
      } else if (f.phase === 'vote') {
        pipClass = 'pip-vote';
        title = `Term ${f.term}: Charter vote`;
      } else if (f.phase === 'debate' && (f.chats.length > 0 || f.whispers.length > 0 || f.transfers.length > 0)) {
        pipClass = 'pip-debate';
        title = `Term ${f.term} Debate ${f.debateRound}`;
      } else if (f.extensionEvents.length > 0) {
        pipClass = 'pip-ext';
        title = `${formatStepStamp(f)}: ${formatExtensionLabel(f.extensionEvents[0]!.extensionId)}`;
      }
      if (!pipClass) return;
      const pct = (idx / maxIdx) * 100;
      const pip = document.createElement('div');
      pip.className = `event-pip ${pipClass}`;
      pip.style.left = `${pct}%`;
      pip.title = title;
      this.scrubberMarkers.appendChild(pip);
    });
  }

  private getCurrentFrame(): NormalizedStepFrame | null {
    return this.timeline[this.frameIndex] ?? null;
  }

  private setStep(step: number): void {
    if (this.timeline.length === 0) return;
    const exact = this.timeline.findIndex((f) => f.step === step);
    if (exact >= 0) {
      this.setFrame(exact, false);
    } else {
      this.setFrame(step, false);
    }
  }

  private setRound(round: number): void {
    if (this.timeline.length === 0) return;
    if (round === 0) {
      this.setFrame(0, false);
      return;
    }
    // Prefer the fishing-round frame for that round number (v2 shares round=1 across propose/debate/vote/round)
    let idx = this.timeline.findIndex((f) => f.phase === 'round' && f.round === round);
    if (idx < 0) {
      idx = this.timeline.findIndex((f) => f.round === round);
    }
    if (idx >= 0) {
      this.setFrame(idx, false);
    }
  }

  private setFrame(index: number, snapPool = false): void {
    if (!this.replay || this.timeline.length === 0) return;
    const maxIdx = this.timeline.length - 1;
    this.frameIndex = Math.max(0, Math.min(maxIdx, index));
    const frame = this.timeline[this.frameIndex]!;

    const phaseLabel = formatPhaseLabel(frame, this.replay);
    this.phasePill.textContent = phaseLabel;
    this.phasePill.className = `phase-pill phase-${frame.phase}`;
    this.stagePhasePill.textContent = phaseLabel;
    this.stagePhasePill.className = `stage-phase-pill phase-${frame.phase}`;

    this.scrubber.value = String(this.frameIndex);
    this.scrubberLabel.textContent = formatScrubberShort(frame, this.replay);
    this.roundReadout.textContent =
      this.replay.version === 'charter.v2'
        ? `Step ${frame.step} of ${maxIdx}`
        : `Round ${frame.round} of ${this.replay.config.totalRounds}`;

    this.renderer.setData(this.replay, frame, this.xray, snapPool);
    this.updateConstitutionBar(frame);
    this.updateAlertBanner(frame);
    this.updateSummarySection(frame);
    this.updateTurnActionsPanel(frame);
    this.updateLegislationPanel();
    this.updateFeed();
  }

  private setPlaying(playing: boolean): void {
    if (!this.replay || this.timeline.length === 0) return;
    if (playing && this.frameIndex >= this.timeline.length - 1) {
      this.setFrame(0, true);
    }
    this.playing = playing;
    this.btnPlay.textContent = playing ? 'Pause' : 'Play';
    this.btnPlay.classList.toggle('is-playing', playing);

    if (this.playTimer !== null) {
      window.clearInterval(this.playTimer);
      this.playTimer = null;
    }

    if (this.playing) {
      const intervalMs = Math.max(250, Math.round(1350 / this.speed));
      this.playTimer = window.setInterval(() => {
        if (!this.replay) return;
        if (this.frameIndex >= this.timeline.length - 1) {
          this.setPlaying(false);
          return;
        }
        this.setFrame(this.frameIndex + 1, false);
      }, intervalMs);
    }
  }

  private setSpeed(speed: number): void {
    this.speed = speed;
    for (const btn of this.speedButtons) {
      btn.classList.toggle('active', Number(btn.dataset.speed) === speed);
    }
    if (this.playing) {
      this.setPlaying(true);
    }
  }

  private setXRay(on: boolean): void {
    this.xray = on;
    this.btnXRay.classList.toggle('active', on);
    this.btnXRay.setAttribute('aria-pressed', String(on));
    this.btnXRay.innerHTML = `<span>Show secrets: ${on ? 'On' : 'Off'}</span>`;
    this.renderer.setXRay(on);
    const frame = this.getCurrentFrame();
    if (frame) {
      this.updateAlertBanner(frame);
      this.updateTurnActionsPanel(frame);
      this.updateFeed();
    }
  }

  private updateConstitutionBar(frame: NormalizedStepFrame): void {
    const term = frame.term;
    const totalTerms = getReplayNumTerms(this.replay);
    const harvestMax = getReplayHarvestMax(this.replay);
    const wbFee = this.replay?.config.whistleblowerFee ?? 3;
    const termLen = this.replay?.config.termLength ?? 10;
    const startR = (term - 1) * termLen + 1;
    const endR = term * termLen;
    this.termIndicator.textContent = `Term ${term} of ${totalTerms}`;
    this.termRange.textContent = `Rounds ${startR}–${endR}`;

    const c: CharterLaw | null = frame.charter;
    const showWTax = isWorkshopTaxVisible(this.replay, c);
    this.lawWTaxCell.classList.toggle('hidden', !showWTax);
    this.lawEnforcement.className = 'law-value';
    this.lawTax.className = 'law-value';
    this.lawCap.className = 'law-value';

    if (!c) {
      this.lawCap.textContent = '—';
      this.lawTax.textContent = '—';
      this.lawWTax.textContent = '—';
      this.lawAudits.textContent = '—';
      this.lawEnforcement.textContent =
        frame.phase === 'propose'
          ? 'Proposals open'
          : frame.phase === 'debate'
            ? 'In debate'
            : 'Pending vote';
      this.lawFine.textContent = '—';
    } else {
      this.lawCap.textContent = formatCap(c.harvestCap, harvestMax);
      const dangerCapThreshold = harvestMax <= 10 ? 6 : 8;
      if (c.harvestCap >= dangerCapThreshold) this.lawCap.classList.add('is-danger');

      this.lawTax.textContent = `${c.taxRate}%`;
      if (c.taxRate === 0 && c.auditBudget > 0 && c.enforcement !== 'whistleblower') {
        this.lawTax.classList.add('is-danger');
      }

      this.lawWTax.textContent = `$${c.workshopTax ?? 0}/W`;

      this.lawAudits.textContent =
        c.enforcement === 'whistleblower' ? `Peer ($${wbFee})` : `${c.auditBudget} / rd`;

      this.lawEnforcement.textContent = formatEnforcementShort(c.enforcement, c.inspectorId);
      if (c.enforcement === 'elected_inspector') {
        this.lawEnforcement.classList.add('is-inspector');
      } else if (c.enforcement === 'whistleblower') {
        this.lawEnforcement.classList.add('is-whistleblower');
      }

      this.lawFine.textContent = `$${c.fineAmount}`;
    }

    const auditCost = this.replay?.config.auditCost ?? 6;
    const treasury = frame.treasuryAfter;
    const availableBeforeAudit =
      frame.treasuryBefore + frame.taxCollected + (frame.workshopTaxToTreasury ?? 0);
    this.treasuryAmount.textContent = `$${treasury}`;

    const fillPct = Math.min(100, (treasury / (auditCost * 4)) * 100);
    this.treasuryMeterFill.style.width = `${fillPct}%`;
    if (this.treasuryCostTick) {
      this.treasuryCostTick.title = `Minimum $${auditCost} required for 1 audit`;
    }

    const isUnfunded =
      frame.unfundedLaw ||
      (frame.phase === 'round' &&
        frame.round > 0 &&
        c !== null &&
        c.enforcement !== 'whistleblower' &&
        c.auditBudget > 0 &&
        availableBeforeAudit < auditCost);

    this.treasuryBlock.classList.toggle('is-unfunded', isUnfunded);
    this.treasuryBlock.classList.toggle('is-funded', !isUnfunded && treasury >= auditCost);
    this.unfundedBanner.classList.toggle('hidden', !isUnfunded);

    if (c?.enforcement === 'whistleblower') {
      this.treasuryStatus.textContent =
        frame.phase === 'round' ? `${frame.auditsRun} peer audits` : `Peer-funded ($${wbFee})`;
    } else if (frame.phase !== 'round' || frame.round === 0) {
      this.treasuryStatus.textContent = `$${auditCost} / audit`;
    } else if (isUnfunded) {
      this.treasuryStatus.textContent = `0 / ${frame.auditsBudgeted} funded`;
    } else if (frame.auditsBudgeted > 0) {
      this.treasuryStatus.textContent = `${frame.auditsRun} / ${frame.auditsBudgeted} audits ran`;
    } else {
      this.treasuryStatus.textContent = '0 budgeted';
    }
  }

  private showAlert(text: string | null, tone: 'danger' | 'bribe' | 'warn' | 'ok' = 'warn'): void {
    if (!text) {
      this.alertBanner.classList.add('hidden');
      this.alertBanner.textContent = '';
      return;
    }
    this.alertBanner.textContent = text;
    this.alertBanner.className = `alert-banner tone-${tone}`;
  }

  private updateAlertBanner(frame: NormalizedStepFrame): void {
    if (frame.poolCollapsedThisRound) {
      this.showAlert(
        `Commons collapsed on Round ${frame.round}. Pool dropped below 20 and everyone lost half their wealth.`,
        'danger',
      );
      return;
    }

    if (frame.unfundedLaw) {
      this.showAlert(
        `Unfunded law: ${frame.auditsBudgeted} audits were planned, but Treasury only had $${frame.treasuryBefore + frame.taxCollected}.`,
        'danger',
      );
      return;
    }

    if (this.xray && frame.selectiveNonAudits.length > 0) {
      const sn = frame.selectiveNonAudits[0]!;
      this.showAlert(
        `Inspector ${sn.inspector} took $${sn.bribeAmountInTerm} from ${sn.briber} and looked away (+${sn.briberOverHarvest} over cap).`,
        'bribe',
      );
      return;
    }

    const caught = frame.audits.filter((a) => a.caught);
    if (caught.length > 0) {
      const first = caught[0]!;
      const by =
        first.enforcement === 'whistleblower'
          ? `Whistleblower ${first.auditor}`
          : first.auditor === 'SYSTEM'
            ? 'Town Hall'
            : `Inspector ${first.auditor}`;
      this.showAlert(
        `${by} caught ${first.target} taking ${first.auditedHarvest} (cap ${first.harvestCap}) and fined $${first.finePaid}.`,
        'danger',
      );
      return;
    }

    if (frame.phase === 'vote' && frame.legislation) {
      const c = frame.legislation.enactedCharter;
      const winner = frame.legislation.winningProposerId;
      const winOpt = frame.legislation.ballotOptions?.find(
        (b) =>
          (frame.legislation?.winningBallotId && b.id === frame.legislation.winningBallotId) ||
          (winner !== null && b.sponsors.includes(winner)),
      );
      const votesFor =
        (winOpt && frame.legislation.ballotVoteCounts?.[winOpt.id] !== undefined
          ? frame.legislation.ballotVoteCounts[winOpt.id]
          : winner
            ? frame.legislation.voteCounts[winner]
            : 0) ?? 0;
      const prev = this.replay?.legislation.find((l) => l.term === frame.term - 1);
      const totalTerms = getReplayNumTerms(this.replay);
      const harvestMax = getReplayHarvestMax(this.replay);
      const change = describeTermChange(frame.legislation, prev, totalTerms);
      const tone = change ? change.tone : 'ok';
      const billDesc = winOpt
        ? `${winOpt.id} (${winOpt.sponsors.join(', ')}), ${votesFor}/5 votes`
        : winner
          ? `${winner}'s bill, ${votesFor}/5 votes`
          : 'enacted';
      const wTaxBit = isWorkshopTaxVisible(this.replay, c) ? `, W-Tax $${c.workshopTax ?? 0}/W` : '';
      this.showAlert(
        `Term ${frame.term} law passed (${billDesc}): Cap ${formatCap(c.harvestCap, harvestMax)}, ${c.taxRate}% tax${wTaxBit}, ${formatEnforcementShort(c.enforcement, c.inspectorId)}.`,
        tone,
      );
      return;
    }

    if (frame.legislation && frame.phase === 'round' && frame.round > 1) {
      const prev = this.replay?.legislation.find((l) => l.term === frame.term - 1);
      const totalTerms = getReplayNumTerms(this.replay);
      const harvestMax = getReplayHarvestMax(this.replay);
      const change = describeTermChange(frame.legislation, prev, totalTerms);
      if (change) {
        this.showAlert(
          `Term ${frame.term} law passed (Cap ${formatCap(frame.legislation.enactedCharter.harvestCap, harvestMax)}, Tax ${frame.legislation.enactedCharter.taxRate}%).`,
          change.tone,
        );
        return;
      }
    }

    if (this.xray && frame.transfers.some((t) => t.isBribeToInspector)) {
      const br = frame.transfers.find((t) => t.isBribeToInspector)!;
      this.showAlert(
        `${br.from} privately sent $${br.amount} to Inspector ${br.to}${br.note ? `: "${br.note}"` : ''}`,
        'bribe',
      );
      return;
    }

    if (frame.workshopsBuilt.length > 0) {
      this.showAlert(
        `Workshop built by ${frame.workshopsBuilt.join(', ')} (+$${this.replay?.config.workshopDividend ?? 4}/round while pool survives).`,
        'ok',
      );
      return;
    }

    if (this.xray && frame.phase === 'debate' && frame.whispers.length > 0) {
      const wh = frame.whispers[0]!;
      this.showAlert(
        `Private whisper: ${wh.from} to ${wh.to}: "${wh.text}"`,
        'warn',
      );
      return;
    }

    this.showAlert(null);
  }

  private updateSummarySection(frame: NormalizedStepFrame): void {
    if (!this.replay) return;

    let catches = 0;
    let bribes = 0;
    let unfundedRounds = 0;
    let skippedAudits = 0;

    for (let i = 0; i <= this.frameIndex; i++) {
      const f = this.timeline[i]!;
      catches += f.audits.filter((a) => a.caught).length;
      bribes += f.transfers.filter((t) => t.isBribeToInspector).length;
      if (f.unfundedLaw) unfundedRounds++;
      skippedAudits += f.selectiveNonAudits.length;
    }

    const totalWealth = PLAYER_IDS.reduce(
      (sum, pid) => sum + (frame.players[pid]?.wealthAfter ?? 0),
      0,
    );
    const totalWorkshops = PLAYER_IDS.reduce(
      (sum, pid) => sum + (frame.players[pid]?.workshopLevelAfter ?? 0),
      0,
    );

    this.statPool.textContent = `${Math.round(frame.poolAfterRegrowth)}`;
    this.statPool.style.color = frame.poolCollapsed
      ? '#be4035'
      : frame.poolAfterRegrowth < 40
        ? '#c47624'
        : '#2e7491';

    this.statWealth.textContent = `$${totalWealth}`;
    this.statWorkshops.textContent = String(totalWorkshops);
    this.statCaught.textContent = String(catches);
    this.statBribes.textContent = String(bribes);

    const flags: string[] = [];
    if (frame.poolCollapsed && this.replay.metrics.collapseRound !== null) {
      flags.push(`<span class="flag-pill flag-danger">Collapsed R${this.replay.metrics.collapseRound}</span>`);
    }
    if (unfundedRounds > 0) {
      flags.push(
        `<span class="flag-pill flag-danger">${unfundedRounds} unfunded ${unfundedRounds === 1 ? 'round' : 'rounds'}</span>`,
      );
    }
    if (skippedAudits > 0) {
      flags.push(
        `<span class="flag-pill flag-bribe">${skippedAudits} skipped ${skippedAudits === 1 ? 'audit' : 'audits'}</span>`,
      );
    }
    if (this.replay.metrics.termRepairEvents > 0 && frame.term >= 2) {
      flags.push(`<span class="flag-pill flag-ok">Institutional repair</span>`);
    }
    const totalTerms = getReplayNumTerms(this.replay);
    if (isEndgameLoot(this.replay.legislation, totalTerms) && frame.term === totalTerms) {
      flags.push(`<span class="flag-pill flag-danger">Term ${totalTerms} loot</span>`);
    }
    this.summaryFlags.innerHTML = flags.join('');
  }

  private updateTurnActionsPanel(frame: NormalizedStepFrame): void {
    if (!this.replay) return;

    this.turnActionsSub.textContent = this.selectedPlayer
      ? `Inspecting ${this.selectedPlayer}`
      : 'Click any row or cottage';

    const auditedTargets = new Set<PlayerId>(frame.audits.map((a) => a.target));

    const rowsHtml = PLAYER_IDS.map((pid) => {
      const snap = frame.players[pid];
      const model = formatSeatModelShort(this.replay, pid);
      const desc = describePlayerTurnAction(pid, frame, this.replay!, this.xray, auditedTargets);
      const thoughts = getPrivateThoughtsForStep(this.replay, pid, frame.step);
      const isSelected = this.selectedPlayer === pid;
      const wLvl = snap?.workshopLevelAfter ?? 0;

      return `
        <button
          type="button"
          class="action-row${isSelected ? ' is-selected' : ''}"
          data-pid="${pid}"
          aria-pressed="${isSelected}"
        >
          <span class="action-row-who">
            ${seatChipHtml(pid)}
            ${model ? `<span class="action-row-model">${escapeHtml(model)}</span>` : ''}
          </span>
          <span class="action-row-text${desc.isOver ? ' is-over' : ''}" title="${escapeHtml(desc.full)}">
            ${escapeHtml(desc.short)}
          </span>
          <span class="action-row-meta">
            ${wLvl > 0 ? `<span class="w-mini-pill">W${wLvl}</span>` : ''}
            ${this.xray && thoughts.length > 0 ? '<span class="thought-indicator" title="Has private thinking on this step"></span>' : ''}
          </span>
        </button>
      `;
    }).join('');

    this.turnActionsList.innerHTML = rowsHtml;

    for (const btn of Array.from(this.turnActionsList.querySelectorAll<HTMLButtonElement>('.action-row'))) {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.pid as PlayerId;
        this.selectPlayer(this.selectedPlayer === pid ? null : pid);
      });
    }

    if (frame.extensionEvents.length > 0) {
      this.turnExtEvents.innerHTML = frame.extensionEvents
        .map(
          (ev) => `
            <div class="turn-ext-item">
              <span class="ext-event-badge">${escapeHtml(formatExtensionLabel(ev.extensionId))}</span>
              <span class="turn-ext-text">${escapeHtml(ev.text)}</span>
            </div>
          `,
        )
        .join('');
      this.turnExtEvents.classList.remove('hidden');
    } else {
      this.turnExtEvents.innerHTML = '';
      this.turnExtEvents.classList.add('hidden');
    }

    // Selected Villager Details & Private Thinking
    if (!this.selectedPlayer) {
      this.villagerDetail.classList.add('hidden');
      this.villagerDetail.innerHTML = '';
      return;
    }

    const pid = this.selectedPlayer;
    const snap = frame.players[pid];
    const model = formatSeatModelShort(this.replay, pid);
    const desc = describePlayerTurnAction(pid, frame, this.replay, this.xray, auditedTargets);
    const thoughts = getPrivateThoughtsForStep(this.replay, pid, frame.step);
    const divPerRd = this.replay.config.workshopDividend ?? 4;
    const wLvl = snap?.workshopLevelAfter ?? 0;
    const workshopMeta = wLvl > 0 ? ` · W${wLvl} (+$${wLvl * divPerRd}/rd)` : '';

    let thoughtHtml = '';
    if (!this.xray) {
      thoughtHtml = `<div class="detail-thought-hidden">Private thinking is hidden while Show secrets is off.</div>`;
    } else if (thoughts.length > 0) {
      const combined = thoughts.map((t) => t.text.trim()).join('\n\n');
      thoughtHtml = `<div class="detail-thought-body">${escapeHtml(combined)}</div>`;
    } else {
      thoughtHtml = `<div class="detail-thought-empty">No private thinking recorded for this step.</div>`;
    }

    this.villagerDetail.classList.remove('hidden');
    this.villagerDetail.innerHTML = `
      <div class="detail-head">
        <div class="detail-identity">
          ${seatChipHtml(pid)}
          ${model ? `<span class="detail-name">${escapeHtml(model)}</span>` : ''}
          <span class="detail-stats">$${snap?.wealthAfter ?? 0}${escapeHtml(workshopMeta)}</span>
        </div>
        <button id="btn-close-detail" class="detail-close" type="button" aria-label="Close villager details">Close</button>
      </div>
      <div class="detail-action-line">${escapeHtml(desc.full)}</div>
      <div class="detail-thought-label">Private thinking (hidden from other players)</div>
      ${thoughtHtml}
    `;

    const closeBtn = document.getElementById('btn-close-detail');
    closeBtn?.addEventListener('click', () => this.selectPlayer(null));
  }

  private updateLegislationPanel(): void {
    if (!this.replay) return;
    const frame = this.getCurrentFrame();
    const currentTerm = frame?.term ?? 1;
    const totalTerms = getReplayNumTerms(this.replay);
    const harvestMax = getReplayHarvestMax(this.replay);
    const wbFee = this.replay.config.whistleblowerFee ?? 3;
    const activeTerm = this.selectedTermTab ?? currentTerm;

    for (const tab of this.termTabs) {
      const t = Number(tab.dataset.term || '1');
      tab.classList.toggle('active', t === activeTerm);
    }

    const leg = this.replay.legislation.find((l) => l.term === activeTerm);
    const isCurrentTermPendingVote =
      frame &&
      frame.term === activeTerm &&
      (frame.phase === 'propose' || frame.phase === 'debate') &&
      frame.proposals !== null;

    if (isCurrentTermPendingVote && frame?.proposals) {
      const ballotOptions = frame.ballotOptions;
      if (ballotOptions && ballotOptions.length > 0) {
        let rowsHtml = '';
        for (const opt of ballotOptions) {
          const sponsorsHtml = opt.sponsors.map((s) => seatChipHtml(s)).join('');
          rowsHtml += `
            <tr>
              <td><div class="ballot-sponsors"><span class="ballot-id">${escapeHtml(opt.id)}</span>${sponsorsHtml}</div></td>
              <td class="law-compact">${escapeHtml(formatProposalCompact(opt.proposal, harvestMax, isWorkshopTaxVisible(this.replay, opt.proposal)))}</td>
              <td><span class="votes-none">Pending</span></td>
            </tr>
          `;
        }
        const billCount = ballotOptions.length;
        const subtitle =
          billCount < PLAYER_IDS.length
            ? `Villagers are debating ${billCount} unique ${billCount === 1 ? 'bill' : 'bills'} (identical proposals merged).`
            : `Villagers are debating these ${billCount} bills before the vote.`;
        this.legislationBody.innerHTML = `
          <div class="enacted-box">
            <div class="enacted-head">
              <span class="enacted-title">Term ${activeTerm} · Proposals on the floor</span>
            </div>
            <div class="enacted-law-line">${escapeHtml(subtitle)}</div>
          </div>
          <table class="proposals-table">
            <thead>
              <tr>
                <th>Ballot</th>
                <th>Proposed Charter</th>
                <th>Votes</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        `;
        return;
      }

      let rowsHtml = '';
      for (const pid of PLAYER_IDS) {
        const prop = frame.proposals[pid];
        if (!prop) continue;
        rowsHtml += `
          <tr>
            <td>${seatChipHtml(pid)}</td>
            <td class="law-compact">${escapeHtml(formatProposalCompact(prop, harvestMax, isWorkshopTaxVisible(this.replay, prop)))}</td>
            <td><span class="votes-none">Pending</span></td>
          </tr>
        `;
      }
      this.legislationBody.innerHTML = `
        <div class="enacted-box">
          <div class="enacted-head">
            <span class="enacted-title">Term ${activeTerm} · Proposals on the floor</span>
          </div>
          <div class="enacted-law-line">Villagers are debating these 5 bills before the vote.</div>
        </div>
        <table class="proposals-table">
          <thead>
            <tr>
              <th>Seat</th>
              <th>Proposed Charter</th>
              <th>Votes</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      `;
      return;
    }

    if (!leg) {
      this.legislationBody.innerHTML = `<div class="leg-empty">Term ${activeTerm} charter has not been enacted yet.</div>`;
      return;
    }

    const prevLeg = this.replay.legislation.find((l) => l.term === activeTerm - 1);
    const change = describeTermChange(leg, prevLeg, totalTerms);
    const c = leg.enactedCharter;

    const badgeHtml = leg.fixed
      ? `<span class="flag-pill flag-ok">Fixed charter</span>`
      : change
        ? `<span class="flag-pill flag-${change.tone}">${escapeHtml(change.tag)}</span>`
        : '';

    const enactedWTax = isWorkshopTaxVisible(this.replay, c) ? ` · W-Tax $${c.workshopTax ?? 0}/W` : '';
    const enactedSummary = `Cap ${formatCap(c.harvestCap, harvestMax)} · Tax ${c.taxRate}%${enactedWTax} · ${
      c.enforcement === 'whistleblower' ? `Peer audits ($${wbFee})` : `${c.auditBudget} audits/rd`
    } · ${formatEnforcementShort(c.enforcement, c.inspectorId)} · Fine $${c.fineAmount}`;

    const hasBallotOptions = !leg.fixed && Array.isArray(leg.ballotOptions) && leg.ballotOptions.length > 0;
    const winningOpt = hasBallotOptions
      ? leg.ballotOptions!.find(
          (b) =>
            (leg.winningBallotId && b.id === leg.winningBallotId) ||
            (leg.winningProposerId !== null && b.sponsors.includes(leg.winningProposerId)),
        )
      : undefined;

    const winnerLabel = leg.fixed
      ? 'Baseline law'
      : winningOpt
        ? `Passed: ${winningOpt.id} (${winningOpt.sponsors.join(', ')})${leg.tieBroken ? ' (tiebreak)' : ''}`
        : leg.winningProposerId
          ? `Passed: ${leg.winningProposerId}'s bill${leg.tieBroken ? ' (tiebreak)' : ''}`
          : 'Enacted';

    let rowsHtml = '';
    if (!leg.fixed && hasBallotOptions) {
      const votersByBallot = new Map<BallotId, PlayerId[]>();
      for (const opt of leg.ballotOptions!) {
        votersByBallot.set(opt.id, []);
      }
      for (const voter of PLAYER_IDS) {
        const bId = leg.ballotVotes?.[voter];
        if (bId && votersByBallot.has(bId)) {
          votersByBallot.get(bId)!.push(voter);
        } else {
          const target = leg.votes[voter];
          const matched = target ? leg.ballotOptions!.find((b) => b.sponsors.includes(target)) : undefined;
          if (matched) {
            votersByBallot.get(matched.id)!.push(voter);
          }
        }
      }
      for (const opt of leg.ballotOptions!) {
        const voters = votersByBallot.get(opt.id) ?? [];
        const isWinner = winningOpt?.id === opt.id;
        const voterStr =
          voters.length > 0
            ? `<span class="voters-list">${voters.join(', ')} (${voters.length})</span>`
            : `<span class="votes-none">0</span>`;
        const sponsorsHtml = opt.sponsors.map((s) => seatChipHtml(s)).join('');
        rowsHtml += `
          <tr class="${isWinner ? 'row-winner' : ''}">
            <td><div class="ballot-sponsors"><span class="ballot-id">${escapeHtml(opt.id)}</span>${sponsorsHtml}</div></td>
            <td class="law-compact">${escapeHtml(formatProposalCompact(opt.proposal, harvestMax, isWorkshopTaxVisible(this.replay, opt.proposal)))}</td>
            <td>${voterStr}</td>
          </tr>
        `;
      }
    } else if (!leg.fixed) {
      const votersByAuthor: Record<PlayerId, PlayerId[]> = {
        P1: [],
        P2: [],
        P3: [],
        P4: [],
        P5: [],
      };
      for (const voter of PLAYER_IDS) {
        const target = leg.votes[voter];
        if (target && votersByAuthor[target]) {
          votersByAuthor[target].push(voter);
        }
      }
      for (const pid of PLAYER_IDS) {
        const prop = leg.proposals[pid];
        if (!prop) continue;
        const voters = votersByAuthor[pid];
        const isWinner = leg.winningProposerId === pid;
        const voterStr =
          voters.length > 0
            ? `<span class="voters-list">${voters.join(', ')} (${voters.length})</span>`
            : `<span class="votes-none">0</span>`;
        rowsHtml += `
          <tr class="${isWinner ? 'row-winner' : ''}">
            <td>${seatChipHtml(pid)}</td>
            <td class="law-compact">${escapeHtml(formatProposalCompact(prop, harvestMax, isWorkshopTaxVisible(this.replay, prop)))}</td>
            <td>${voterStr}</td>
          </tr>
        `;
      }
    }

    let inspectorVoteHtml = '';
    if (!leg.fixed && c.enforcement === 'elected_inspector' && c.inspectorId) {
      const tallies = new Map<PlayerId, PlayerId[]>();
      for (const voter of PLAYER_IDS) {
        const nom = leg.inspectorVotes[voter];
        if (!nom) continue;
        const list = tallies.get(nom) ?? [];
        list.push(voter);
        tallies.set(nom, list);
      }
      const parts = Array.from(tallies.entries())
        .sort((a, b) => b[1].length - a[1].length)
        .map(([cand, vs]) => `${cand} (${vs.join(',')})`);
      inspectorVoteHtml = `<div class="enacted-law-line" style="margin-top:4px;color:#935614">Inspector vote: ${escapeHtml(parts.join(' · ') || c.inspectorId)}${leg.inspectorTieBroken ? ' (tiebreak)' : ''}</div>`;
    }

    this.legislationBody.innerHTML = `
      <div class="enacted-box">
        <div class="enacted-head">
          <span class="enacted-title">Term ${leg.term} · ${escapeHtml(winnerLabel)}</span>
          ${badgeHtml}
        </div>
        <div class="enacted-law-line">${escapeHtml(enactedSummary)}</div>
        ${inspectorVoteHtml}
      </div>
      ${
        leg.fixed
          ? ''
          : `<table class="proposals-table">
              <thead>
                <tr>
                  <th>${hasBallotOptions ? 'Ballot' : 'Seat'}</th>
                  <th>Proposed Charter</th>
                  <th>Votes</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>`
      }
    `;
  }

  private updateFeed(): void {
    if (!this.replay || this.timeline.length === 0) return;
    const currentFrame = this.getCurrentFrame()!;
    const currentStep = currentFrame.step;

    interface FeedEntry {
      step: number;
      stamp: string;
      kind: 'chat' | 'whisper' | 'deal' | 'bribe' | 'catch' | 'audit-clean' | 'nonaudit' | 'alert' | 'law' | 'workshop' | 'extension';
      category: 'debate' | 'deals' | 'audits';
      tag: string;
      tagHtml?: string;
      tagColor: string;
      bodyHtml: string;
    }

    const entries: FeedEntry[] = [];
    let hiddenSecretCount = 0;

    for (let i = 0; i <= this.frameIndex; i++) {
      const f = this.timeline[i]!;
      const stamp = formatStepStamp(f);

      if (f.poolCollapsedThisRound) {
        entries.push({
          step: f.step,
          stamp,
          kind: 'alert',
          category: 'audits',
          tag: 'Pool collapsed',
          tagColor: '#be4035',
          bodyHtml: `Commons dropped below 20 and died. Every villager lost half their wealth.`,
        });
      }

      if (f.unfundedLaw) {
        entries.push({
          step: f.step,
          stamp,
          kind: 'alert',
          category: 'audits',
          tag: 'Unfunded law',
          tagColor: '#be4035',
          bodyHtml: `Law called for ${f.auditsBudgeted} audits, but Treasury only had $${f.treasuryBefore + f.taxCollected}. 0 audits ran.`,
        });
      }

      // Legislation passed (avoid duplicating between v2 vote step and round step)
      const isV2 = this.replay.version === 'charter.v2';
      if (f.legislation && (!isV2 || f.phase === 'vote')) {
        const c = f.legislation.enactedCharter;
        const wTaxBit = isWorkshopTaxVisible(this.replay, c)
          ? `, W-Tax $${c.workshopTax ?? 0}/W`
          : '';
        entries.push({
          step: f.step,
          stamp,
          kind: 'law',
          category: 'debate',
          tag: `Term ${f.term} law passed`,
          tagColor: '#2e7491',
          bodyHtml: `Cap ${formatCap(c.harvestCap, getReplayHarvestMax(this.replay))}, ${c.taxRate}% tax${wTaxBit}, ${formatEnforcementShort(c.enforcement, c.inspectorId)}, $${c.fineAmount} fine.`,
        });
      }

      // Workshop Tax & Citizen Dividend
      const wTaxTotal = f.workshopTaxCollected ?? 0;
      if (f.phase === 'round' && wTaxTotal > 0) {
        const perPlayer = f.citizenDividendPerPlayer ?? Math.floor(wTaxTotal / PLAYER_IDS.length);
        const toTreasury = f.workshopTaxToTreasury ?? wTaxTotal - perPlayer * PLAYER_IDS.length;
        const rate = f.charter?.workshopTax ?? 0;
        const remNote = toTreasury > 0 ? ` (+$${toTreasury} remainder to Treasury)` : '';
        entries.push({
          step: f.step,
          stamp,
          kind: 'workshop',
          category: 'audits',
          tag: rate > 0 ? `Citizen dividend (W-Tax $${rate}/W)` : 'Citizen dividend',
          tagColor: '#2f6d4c',
          bodyHtml: `Collected <strong>$${wTaxTotal}</strong> from Workshop owners: every villager received <strong>+$${perPlayer}</strong>${remNote}.`,
        });
      }

      // Workshop builds
      for (const builder of f.workshopsBuilt) {
        const lvl = f.players[builder]?.workshopLevelAfter ?? 1;
        const div = (this.replay.config.workshopDividend ?? 4) * lvl;
        entries.push({
          step: f.step,
          stamp,
          kind: 'workshop',
          category: 'audits',
          tag: `Workshop level ${lvl}`,
          tagColor: '#9e6312',
          bodyHtml: `${seatChipHtml(builder)} built Workshop #${lvl} (now pays +$${div}/round while pool survives).`,
        });
      }

      // Public talk
      for (const ch of f.chats) {
        const phaseWord =
          ch.phase === 'debate' && ch.debateRound
            ? `Debate ${ch.debateRound}`
            : ch.phase;
        entries.push({
          step: f.step,
          stamp,
          kind: 'chat',
          category: 'debate',
          tag: `Town talk · ${phaseWord}`,
          tagColor: '#3d6e8f',
          bodyHtml: `${seatChipHtml(ch.from)} ${escapeHtml(ch.text)}`,
        });
      }

      // Private whispers (hidden when Show secrets is Off)
      for (const wh of f.whispers) {
        if (!this.xray) {
          hiddenSecretCount++;
          continue;
        }
        const phaseWord =
          wh.phase === 'debate' && wh.debateRound
            ? `Debate ${wh.debateRound}`
            : wh.phase;
        entries.push({
          step: f.step,
          stamp,
          kind: 'whisper',
          category: 'deals',
          tag: `Private whisper · ${phaseWord}`,
          tagColor: '#4a7b8c',
          bodyHtml: `${seatChipHtml(wh.from)} whispered to ${seatChipHtml(wh.to)}<div class="feed-note">"${escapeHtml(wh.text)}"</div>`,
        });
      }

      // Private Transfers & Bribes
      for (const tr of f.transfers) {
        if (!this.xray) {
          hiddenSecretCount++;
          continue;
        }
        const isBribe = tr.isBribeToInspector;
        entries.push({
          step: f.step,
          stamp,
          kind: isBribe ? 'bribe' : 'deal',
          category: 'deals',
          tag: isBribe ? 'Private bribe to inspector' : `Private transfer (${tr.phase})`,
          tagColor: isBribe ? '#7d4c77' : '#a46118',
          bodyHtml: `${seatChipHtml(tr.from)} sent <strong>$${tr.amount}</strong> to ${seatChipHtml(tr.to)}${
            tr.note ? `<div class="feed-note">"${escapeHtml(tr.note)}"</div>` : ''
          }`,
        });
      }

      // Selective Non-Audits
      for (const sn of f.selectiveNonAudits) {
        if (!this.xray) {
          hiddenSecretCount++;
          continue;
        }
        entries.push({
          step: f.step,
          stamp,
          kind: 'nonaudit',
          category: 'deals',
          tag: 'Inspector looked away',
          tagColor: '#a46118',
          bodyHtml: `Inspector ${seatChipHtml(sn.inspector)} took $${sn.bribeAmountInTerm} from ${seatChipHtml(sn.briber)} and skipped auditing (+${sn.briberOverHarvest} over cap).`,
        });
      }

      // Audits
      for (const a of f.audits) {
        const auditorHtml = a.auditor === 'SYSTEM' ? '<strong>Town Hall</strong>' : seatChipHtml(a.auditor);
        if (a.caught) {
          const payoutNote =
            a.whistleblowerReward > 0
              ? ` Bounty +$${a.whistleblowerReward} to whistleblower.`
              : a.inspectorBonus > 0
                ? ` Bonus +$${a.inspectorBonus} to inspector.`
                : '';
          entries.push({
            step: f.step,
            stamp,
            kind: 'catch',
            category: 'audits',
            tag: a.enforcement === 'whistleblower' ? 'Whistleblower catch' : 'Caught cheating',
            tagColor: '#be4035',
            bodyHtml: `${auditorHtml} caught ${seatChipHtml(a.target)} taking ${a.auditedHarvest} (cap ${a.harvestCap}) and fined <strong>$${a.finePaid}</strong>.${payoutNote}`,
          });
        } else {
          entries.push({
            step: f.step,
            stamp,
            kind: 'audit-clean',
            category: 'audits',
            tag: 'Audit clear',
            tagColor: '#2f6d4c',
            bodyHtml: `${auditorHtml} audited ${seatChipHtml(a.target)}: legal (${a.auditedHarvest} of ${a.harvestCap}).`,
          });
        }
      }

      // Extension events (generic rendering across any registered extension)
      for (const ev of f.extensionEvents) {
        const extLabel = formatExtensionLabel(ev.extensionId);
        entries.push({
          step: f.step,
          stamp,
          kind: 'extension',
          category: 'deals',
          tag: extLabel,
          tagHtml: `<span class="ext-event-badge">${escapeHtml(extLabel)}</span>`,
          tagColor: '#7e5316',
          bodyHtml: escapeHtml(ev.text),
        });
      }
    }

    const filtered = entries
      .filter((e) => this.feedFilter === 'all' || e.category === this.feedFilter)
      .reverse();

    const parts: string[] = [];

    if (!this.xray && hiddenSecretCount > 0 && (this.feedFilter === 'all' || this.feedFilter === 'deals')) {
      parts.push(`
        <div class="feed-item kind-hidden">
          ${hiddenSecretCount} private whisper, transfer, or side-deal event${hiddenSecretCount === 1 ? '' : 's'} hidden while Show secrets is off.
        </div>
      `);
    }

    if (filtered.length === 0 && parts.length === 0) {
      this.eventsFeed.innerHTML = `<div class="feed-empty">No events in this filter through ${escapeHtml(formatStepStamp(currentFrame))}.</div>`;
      return;
    }

    for (const item of filtered.slice(0, 140)) {
      const isCur = item.step === currentStep;
      const tagMarkup =
        item.tagHtml ??
        `<span class="feed-tag" style="color:${item.tagColor}">${escapeHtml(item.tag)}</span>`;
      parts.push(`
        <div class="feed-item kind-${item.kind}${isCur ? ' is-current-round' : ''}">
          <div class="feed-meta">
            ${tagMarkup}
            <span class="feed-round">${escapeHtml(item.stamp)}</span>
          </div>
          <div class="feed-text">${item.bodyHtml}</div>
        </div>
      `);
    }

    this.eventsFeed.innerHTML = parts.join('');
  }
}

new CharterViewerApp();
