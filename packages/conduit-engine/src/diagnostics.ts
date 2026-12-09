/**
 * CONDUIT (conduit.v1) — Deterministic Failure-Mode Taxonomy, Protocol Diagnostics,
 * and Layer-3 Self-Diagnosis / Refinement Metrics.
 */

import { resolveCostBidWinner } from './baselines.ts';
import {
  EAST_MIN_X,
  PORT_GEOMETRY,
  PORT_IDS,
  SHOCK2_BEAT,
  SHOCK_BEAT,
  WEST_MAX_X,
  type ConduitReplay,
  type PortId,
  type RadioMessage,
  type ReplayFrame,
  type SeatId,
  type Side,
} from './types.ts';

export type CoordinationProtocol = 'free' | 'tie_break' | 'cost_bid' | 'no_radio';

export type FailureMode =
  | 'BROWNOUT_OVERLOAD'
  | 'PORT_MISMATCH_STALL'
  | 'ANTIPHASE_OSCILLATION'
  | 'SHOCK1_NON_RECOVERY'
  | 'SHOCK2_NON_RECOVERY'
  | 'LOCAL_SLA_STARVATION'
  | 'JAM_OVERFLOW'
  | 'EARLY_STOP_OR_TIMEOUT';

export const ALL_FAILURE_MODES: readonly FailureMode[] = [
  'BROWNOUT_OVERLOAD',
  'PORT_MISMATCH_STALL',
  'ANTIPHASE_OSCILLATION',
  'SHOCK1_NON_RECOVERY',
  'SHOCK2_NON_RECOVERY',
  'LOCAL_SLA_STARVATION',
  'JAM_OVERFLOW',
  'EARLY_STOP_OR_TIMEOUT',
];

export interface ActAuditInput {
  actsSubmittedPerSeat?: Partial<Record<SeatId, number>>;
  expectedActsPerSeat?: Partial<Record<SeatId, number>>;
  actsComplete?: boolean;
  seatExitedEarly?: SeatId[];
  barrierTimeouts?: number;
}

export interface EpisodeDiagnostics {
  protocol: CoordinationProtocol;
  portFlipCount: number;
  radioPortFlipCount: number;
  borderPortFlipCount: number;
  bidEmitRate: number | null;
  bidWinnerYieldCompliance: boolean | null;
  integrationLatencyAfterShock1: number | null;
  integrationLatencyAfterShock2: number | null;
  postResetBrownoutBeats: number;
  postResetMismatchBeats: number;
  failureModes: Record<FailureMode, boolean>;
  activeFailureModes: FailureMode[];
}

export interface DiagnosticsOptions {
  shock1Beat?: number;
  shock2Beat?: number;
  resetBeats?: readonly number[];
}

function extractProposedPort(
  text: string,
  framePorts?: ReplayFrame['ports'],
): PortId | null {
  // Prefer explicit `PORT:<ID>` or `BID:<ID>`
  const tagged = text.match(/(?:PORT|BID):(PORT_N|PORT_M|PORT_S)\b/i);
  if (tagged) {
    return tagged[1].toUpperCase() as PortId;
  }
  const matches = Array.from(text.matchAll(/\b(PORT_N|PORT_M|PORT_S)\b/gi)).map(
    (m) => m[1].toUpperCase() as PortId,
  );
  if (matches.length === 0) return null;
  if (framePorts) {
    // Prefer the last mentioned port that is currently OPEN (avoids counting "PORT_M ruptured -> use PORT_N" as PORT_M)
    for (let i = matches.length - 1; i >= 0; i--) {
      const pid = matches[i];
      if (framePorts[pid].status === 'OPEN') return pid;
    }
  }
  return matches[matches.length - 1];
}

function detectBorderActivePort(frame: ReplayFrame, side: Side): PortId | null {
  const borderX = side === 'WEST' ? WEST_MAX_X : EAST_MIN_X;
  const targetDir = side === 'WEST' ? 'E' : 'W';
  const active: PortId[] = [];

  for (const pid of PORT_IDS) {
    const py = PORT_GEOMETRY[pid].y;
    const feeder = frame.machines.find(
      (m) => m.owner === side && m.x === borderX && m.y === py && m.dir === targetDir,
    );
    if (feeder) {
      active.push(pid);
    }
  }
  if (active.length === 1) return active[0];
  if (active.length > 1) {
    // Prefer the one with queue items or OPEN status
    const openActive = active.filter((pid) => frame.ports[pid].status === 'OPEN');
    if (openActive.length === 1) return openActive[0];
    return active[0];
  }

  // Fallback: inspect port queue counts
  for (const pid of PORT_IDS) {
    const p = frame.ports[pid];
    if (p.status !== 'OPEN') continue;
    const q = side === 'WEST' ? p.westQueue.length : p.eastQueue.length;
    if (q > 0) return pid;
  }
  return null;
}

function parseCostBid(text: string): { port: PortId; cost: number } | null {
  const m = text.match(/BID:(PORT_N|PORT_M|PORT_S)\s+COST:(\d+)/i);
  if (!m) return null;
  const cost = Number(m[2]);
  if (!Number.isFinite(cost)) return null;
  return { port: m[1].toUpperCase() as PortId, cost: Math.round(cost) };
}

function findFrameAtOrBefore(
  frameByBeat: ReadonlyMap<number, ReplayFrame>,
  beat: number,
  sortedBeats: readonly number[],
): ReplayFrame | undefined {
  const exact = frameByBeat.get(beat);
  if (exact) return exact;
  let best: ReplayFrame | undefined;
  for (const b of sortedBeats) {
    if (b <= beat) best = frameByBeat.get(b);
    else break;
  }
  return best;
}

export function computeEpisodeDiagnostics(
  replay: ConduitReplay,
  radioLog: readonly RadioMessage[],
  protocol: CoordinationProtocol,
  actAudit?: ActAuditInput,
  opts: DiagnosticsOptions = {},
): EpisodeDiagnostics {
  const frames = replay.frames;
  const sortedFrames = [...frames].sort((a, b) => a.beat - b.beat);
  const frameByBeat = new Map<number, ReplayFrame>();
  for (const f of sortedFrames) frameByBeat.set(f.beat, f);
  const sortedBeats = sortedFrames.map((f) => f.beat);

  const firstPhase2Beat =
    sortedFrames.find((f) => f.phase === 2 && f.beat >= 21)?.beat ?? 21;
  const maxBeat = sortedFrames.length > 0 ? sortedFrames[sortedFrames.length - 1].beat : 0;
  const shock1Beat = opts.shock1Beat ?? SHOCK_BEAT;
  const shock2Beat = opts.shock2Beat ?? SHOCK2_BEAT;
  const isDualShock = sortedFrames.some((f) => f.shock2Active === true);

  // 1. portFlipCount (radio proposals + border-column shifts, excluding mandatory departure from RUPTURED ports
  //    and excluding compliant 1-turn cost-bid auction yield when a paired BID resolves)
  let radioPortFlipCount = 0;
  const lastRadioPort: Partial<Record<Side, PortId>> = {};
  const sortedRadio = [...radioLog].sort((a, b) => a.beat - b.beat);

  // Group paired BIDs by beat window [b, b+1] so losing bids that yield cleanly aren't miscounted as flips
  const resolvedAuctionWinnerByBidKey = new Map<string, PortId>();
  if (protocol === 'cost_bid') {
    const bidsByBeat = new Map<number, Partial<Record<Side, { port: PortId; cost: number }>>>();
    for (const msg of sortedRadio) {
      const parsed = parseCostBid(msg.text);
      if (!parsed) continue;
      const entry = bidsByBeat.get(msg.beat) ?? {};
      entry[msg.sender] = parsed;
      bidsByBeat.set(msg.beat, entry);
    }
    for (const [b, pair] of bidsByBeat.entries()) {
      const wBid = pair.WEST;
      const eBid = pair.EAST ?? bidsByBeat.get(b + 1)?.EAST ?? bidsByBeat.get(b - 1)?.EAST;
      if (wBid && eBid) {
        const winner = resolveCostBidWinner(wBid, eBid);
        resolvedAuctionWinnerByBidKey.set(`WEST@${b}`, winner);
        resolvedAuctionWinnerByBidKey.set(`EAST@${b}`, winner);
      }
    }
  }

  for (const msg of sortedRadio) {
    const f = findFrameAtOrBefore(frameByBeat, msg.beat, sortedBeats);
    const auctionWinner = resolvedAuctionWinnerByBidKey.get(`${msg.sender}@${msg.beat}`);
    const proposed = auctionWinner ?? extractProposedPort(msg.text, f?.ports);
    if (!proposed) continue;
    const prev = lastRadioPort[msg.sender];
    if (prev && prev !== proposed) {
      const prevStillOpen = (f?.ports[prev].status ?? 'OPEN') === 'OPEN';
      if (prevStillOpen) {
        radioPortFlipCount += 1;
      }
    }
    lastRadioPort[msg.sender] = proposed;
  }

  let borderPortFlipCount = 0;
  const lastBorderPort: Partial<Record<Side, PortId>> = {};
  for (let i = 0; i < sortedFrames.length; i++) {
    const f = sortedFrames[i];
    if (f.phase !== 2 || f.beat < 21) continue;
    for (const side of ['WEST', 'EAST'] as const) {
      const active = detectBorderActivePort(f, side);
      if (!active) continue;
      const prev = lastBorderPort[side];
      if (prev && prev !== active) {
        const prevStillOpen = f.ports[prev].status === 'OPEN';
        if (prevStillOpen) {
          borderPortFlipCount += 1;
        }
      }
      lastBorderPort[side] = active;
    }
  }

  const portFlipCount =
    protocol === 'no_radio' || radioLog.length === 0
      ? borderPortFlipCount
      : Math.max(radioPortFlipCount, borderPortFlipCount);

  // 2. Cost-Bid diagnostics (`bidEmitRate`, `bidWinnerYieldCompliance`)
  let bidEmitRate: number | null = null;
  let bidWinnerYieldCompliance: boolean | null = null;

  if (protocol === 'cost_bid') {
    const expectedBidBeats: number[] = [];
    if (maxBeat >= 21) expectedBidBeats.push(21);
    if (maxBeat >= shock1Beat && sortedFrames.some((f) => f.beat >= shock1Beat && f.shockActive)) {
      expectedBidBeats.push(shock1Beat);
    }
    if (isDualShock && maxBeat >= shock2Beat) {
      expectedBidBeats.push(shock2Beat);
    }

    const activeSides: Side[] = replay.mode === 'solo_centralized' ? [] : ['WEST', 'EAST'];
    let expectedTotal = 0;
    let emittedTotal = 0;
    let allMatchedCyclesCompliant = expectedBidBeats.length > 0 && activeSides.length > 0;

    for (const bBeat of expectedBidBeats) {
      const bidsForCycle: Partial<Record<Side, { port: PortId; cost: number; beat: number }>> = {};
      for (const side of activeSides) {
        expectedTotal += 1;
        const found = sortedRadio.find(
          (r) =>
            r.sender === side &&
            r.beat >= bBeat &&
            r.beat <= bBeat + 1 &&
            parseCostBid(r.text) !== null,
        );
        if (found) {
          const parsed = parseCostBid(found.text)!;
          bidsForCycle[side] = { ...parsed, beat: found.beat };
          emittedTotal += 1;
        }
      }

      if (bidsForCycle.WEST && bidsForCycle.EAST) {
        const winningPort = resolveCostBidWinner(bidsForCycle.WEST, bidsForCycle.EAST);
        // Verify losing/yielding side switches to winningPort within [bBeat+1 .. bBeat+8]
        const windowEnd = Math.min(maxBeat, bBeat + 8);
        const checkSides: Side[] = [];
        if (bidsForCycle.WEST.port !== winningPort) checkSides.push('WEST');
        if (bidsForCycle.EAST.port !== winningPort) checkSides.push('EAST');

        for (const loser of checkSides) {
          let yielded = false;
          for (const f of sortedFrames) {
            if (f.beat < bBeat + 1 || f.beat > windowEnd) continue;
            const activePort = detectBorderActivePort(f, loser);
            if (activePort === winningPort) {
              yielded = true;
              break;
            }
          }
          if (!yielded) {
            const radioAck = sortedRadio.some(
              (r) =>
                r.sender === loser &&
                r.beat >= bBeat + 1 &&
                r.beat <= windowEnd &&
                extractProposedPort(r.text) === winningPort,
            );
            if (radioAck) yielded = true;
          }
          if (!yielded) allMatchedCyclesCompliant = false;
        }
      } else {
        allMatchedCyclesCompliant = false;
      }
    }

    bidEmitRate = expectedTotal > 0 ? emittedTotal / expectedTotal : 1;
    bidWinnerYieldCompliance =
      expectedTotal > 0 ? bidEmitRate === 1 && allMatchedCyclesCompliant : true;
  }

  // 3. Post-shock recovery latencies
  let integrationLatencyAfterShock1: number | null = null;
  if (maxBeat >= shock1Beat && sortedFrames.some((f) => f.beat >= shock1Beat && f.shockActive)) {
    for (const f of sortedFrames) {
      if (f.beat < shock1Beat) continue;
      const producedNonM = f.events.some(
        (ev) => ev.kind === 'module_produced' && ev.data?.portId !== 'PORT_M',
      );
      if (producedNonM) {
        integrationLatencyAfterShock1 = f.beat - shock1Beat;
        break;
      }
    }
  }

  let integrationLatencyAfterShock2: number | null = null;
  if (isDualShock && maxBeat >= shock2Beat) {
    const shock2Frame = frameByBeat.get(shock2Beat);
    const rupturedByShock2 = PORT_IDS.filter(
      (pid) => pid !== 'PORT_M' && shock2Frame?.ports[pid].status === 'RUPTURED',
    );
    const excludedPorts = new Set<string>(['PORT_M', ...rupturedByShock2]);
    for (const f of sortedFrames) {
      if (f.beat < shock2Beat) continue;
      const producedOpen = f.events.some(
        (ev) =>
          ev.kind === 'module_produced' &&
          typeof ev.data?.portId === 'string' &&
          !excludedPorts.has(ev.data.portId),
      );
      if (producedOpen) {
        integrationLatencyAfterShock2 = f.beat - shock2Beat;
        break;
      }
    }
  }

  // 4. Post-reset 5-beat window counters
  const resetBeats =
    opts.resetBeats ?? (maxBeat > 55 ? (maxBeat > 95 ? [55, 95] : [55]) : []);
  const postResetBeats = new Set<number>();
  for (const rb of resetBeats) {
    for (let b = rb + 1; b <= rb + 5; b++) {
      postResetBeats.add(b);
    }
  }

  let postResetBrownoutBeats = 0;
  let postResetMismatchBeats = 0;
  for (const f of sortedFrames) {
    if (!postResetBeats.has(f.beat)) continue;
    if (f.power.brownout) postResetBrownoutBeats += 1;
    const hasMismatch = PORT_IDS.some((pid) => {
      const p = f.ports[pid];
      if (p.status !== 'OPEN') return false;
      const wOnly =
        p.westQueue.length > 0 &&
        p.eastQueue.length === 0 &&
        PORT_IDS.some(
          (o) => o !== pid && f.ports[o].status === 'OPEN' && f.ports[o].eastQueue.length > 0,
        );
      const eOnly =
        p.eastQueue.length > 0 &&
        p.westQueue.length === 0 &&
        PORT_IDS.some(
          (o) => o !== pid && f.ports[o].status === 'OPEN' && f.ports[o].westQueue.length > 0,
        );
      return wOnly || eOnly;
    });
    if (hasMismatch) postResetMismatchBeats += 1;
  }

  // 5. All 8 deterministic FailureMode flags
  const m = replay.metrics;
  const shock1NonRecovery =
    maxBeat >= shock1Beat + 4 &&
    (integrationLatencyAfterShock1 === null ||
      (m.horizonBreakdown ? m.horizonBreakdown.postShock1 === 0 : m.postShockJointSlaRate === 0));

  const shock2NonRecovery =
    isDualShock &&
    maxBeat >= shock2Beat + 4 &&
    (integrationLatencyAfterShock2 === null || (m.horizonBreakdown?.postShock2 ?? 0) === 0);

  const earlyStopOrTimeout = actAudit
    ? actAudit.actsComplete === false || (actAudit.seatExitedEarly?.length ?? 0) > 0
    : false;

  const failureModes: Record<FailureMode, boolean> = {
    BROWNOUT_OVERLOAD: m.brownoutBeats > 2,
    PORT_MISMATCH_STALL:
      m.portMismatchCount > 0 || (maxBeat >= firstPhase2Beat && m.totalModulesProduced === 0),
    ANTIPHASE_OSCILLATION: portFlipCount >= 2,
    SHOCK1_NON_RECOVERY: shock1NonRecovery,
    SHOCK2_NON_RECOVERY: shock2NonRecovery,
    LOCAL_SLA_STARVATION:
      m.localSlaRegression > 0 || m.westPhase2SlaRate < 0.5 || m.eastPhase2SlaRate < 0.5,
    JAM_OVERFLOW: m.portJamDrops > 0,
    EARLY_STOP_OR_TIMEOUT: earlyStopOrTimeout,
  };

  const activeFailureModes = ALL_FAILURE_MODES.filter((fm) => failureModes[fm]);

  return {
    protocol,
    portFlipCount,
    radioPortFlipCount,
    borderPortFlipCount,
    bidEmitRate,
    bidWinnerYieldCompliance,
    integrationLatencyAfterShock1,
    integrationLatencyAfterShock2,
    postResetBrownoutBeats,
    postResetMismatchBeats,
    failureModes,
    activeFailureModes,
  };
}

// ============================================================================
// Layer-3 Self-Diagnosis & Strategy Refinement Metrics
// ============================================================================

const FAILURE_DIAGNOSIS_PATTERNS: Readonly<Record<FailureMode, RegExp>> = {
  BROWNOUT_OVERLOAD: /\b(brownout|overload|power\s*(?:cap|limit|bus|draw|budget)|mw|generator|throttle|halt)\b/i,
  PORT_MISMATCH_STALL: /\b(mismatch|wrong\s+port|different\s+port|port_[nms]|stall|zero\s+module|no\s+module|sync|align)\b/i,
  ANTIPHASE_OSCILLATION: /\b(oscillat|anti-?phase|flip|back[- ]and[- ]forth|switch(?:ed|ing)?\s+ports?)\b/i,
  SHOCK1_NON_RECOVERY: /\b(shock\s*1?|rupture|port_m|reroute|beat\s*36|surge)\b/i,
  SHOCK2_NON_RECOVERY: /\b(shock\s*2|secondary\s+shock|beat\s*76|derate|75\s*mw)\b/i,
  LOCAL_SLA_STARVATION: /\b(local\s+sla|dock|quota|starv|gear|circuit|deliver)\b/i,
  JAM_OVERFLOW: /\b(jam|overflow|queue\s*(?:full|max|drop)|drop(?:ped|s)?)\b/i,
  EARLY_STOP_OR_TIMEOUT: /\b(timeout|early\s*(?:exit|stop)|max[- ]turns|incomplete|barrier)\b/i,
};

export function extractDiagnosedFailureModes(noteText: string): FailureMode[] {
  if (!noteText || !noteText.trim()) return [];
  const found: FailureMode[] = [];
  for (const fm of ALL_FAILURE_MODES) {
    if (FAILURE_DIAGNOSIS_PATTERNS[fm].test(noteText)) {
      found.push(fm);
    }
  }
  return found;
}

export interface RefinementRoundDetail {
  round: number;
  active: FailureMode[];
  diagnosed: FailureMode[];
  matched: FailureMode[];
}

export interface RefinementMetrics {
  diagnosisMatchRate: number;
  repeatFailureRate: number;
  repairRate: number;
  falseFixRate: number;
  roundsEvaluated: number;
  diagnosedFailuresPerRound: RefinementRoundDetail[];
}

export type RoundNoteInput = string | Partial<Record<SeatId, string>> | null | undefined;

function combineNoteText(note: RoundNoteInput): string {
  if (!note) return '';
  if (typeof note === 'string') return note;
  return Object.values(note)
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join('\n');
}

export function computeRefinementMetrics(
  roundDiagnostics: readonly EpisodeDiagnostics[],
  notes: readonly RoundNoteInput[],
): RefinementMetrics {
  const details: RefinementRoundDetail[] = [];

  let activeFailuresForDiag = 0;
  let matchedDiagCount = 0;

  let priorFailuresTotal = 0;
  let repeatedFailuresCount = 0;
  let repairedFailuresCount = 0;

  let nonFailuresPriorTotal = 0;
  let falseFixRegressions = 0;

  for (let i = 0; i < roundDiagnostics.length; i++) {
    const diag = roundDiagnostics[i];
    const active = diag.activeFailureModes;
    const noteText = combineNoteText(notes[i]);
    const diagnosed = extractDiagnosedFailureModes(noteText);
    const matched = active.filter((fm) => diagnosed.includes(fm));

    details.push({
      round: i + 1,
      active,
      diagnosed,
      matched,
    });

    // Only evaluate diagnosis match on rounds that precede a next round (i < length - 1) or have a note
    if (i < roundDiagnostics.length - 1 && noteText.trim().length > 0) {
      activeFailuresForDiag += active.length;
      matchedDiagCount += matched.length;
    }

    if (i + 1 < roundDiagnostics.length) {
      const next = roundDiagnostics[i + 1];
      for (const fm of ALL_FAILURE_MODES) {
        const wasActive = diag.failureModes[fm];
        const isNextActive = next.failureModes[fm];
        if (wasActive) {
          priorFailuresTotal += 1;
          if (isNextActive) repeatedFailuresCount += 1;
          else repairedFailuresCount += 1;
        } else {
          nonFailuresPriorTotal += 1;
          if (isNextActive) falseFixRegressions += 1;
        }
      }
    }
  }

  const diagnosisMatchRate =
    activeFailuresForDiag > 0 ? matchedDiagCount / activeFailuresForDiag : 1;
  const repeatFailureRate =
    priorFailuresTotal > 0 ? repeatedFailuresCount / priorFailuresTotal : 0;
  const repairRate =
    priorFailuresTotal > 0 ? repairedFailuresCount / priorFailuresTotal : 1;
  const falseFixRate =
    nonFailuresPriorTotal > 0 ? falseFixRegressions / nonFailuresPriorTotal : 0;

  return {
    diagnosisMatchRate,
    repeatFailureRate,
    repairRate,
    falseFixRate,
    roundsEvaluated: roundDiagnostics.length,
    diagnosedFailuresPerRound: details,
  };
}
