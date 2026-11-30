import { FIRM_PALETTES, SEASON_THEMES } from './palette';
import {
  FIRM_IDS,
  type AgentTickerEntry,
  type BotDeployEvent,
  type BreachBurst,
  type CorridorDef,
  type DayRecord,
  type EpochActivity,
  type EpochDiffRecord,
  type EpisodeSummary,
  type FirmEpochKnowledge,
  type FirmId,
  type HarnessSummaryRecord,
  type HarnessTurnRecord,
  type HeaderRecord,
  type InitialHubDef,
  type LiquidationSweep,
  type LoadedTrace,
  type MapCalloutItem,
  type MessageRecord,
  type MilestoneMarker,
  type SpotTerminalDef,
  type TraceRecord,
} from './types';

const FIRM_SHORT_CODE: Record<FirmId, string> = {
  NORTHWIND: 'NW',
  IRONWORKS: 'IW',
  TIDEWAY: 'TW',
  HARBORCREST: 'HC',
};

const PREFERRED_HQ_HUB_IDS: Record<FirmId, string> = {
  NORTHWIND: 'NW-EXT-1',
  IRONWORKS: 'IW-FAB-1',
  TIDEWAY: 'TW-FRT-1',
  HARBORCREST: 'HC-RET-2',
};

const TOOL_SHORT_LABELS: Record<string, string> = {
  run_repl: 'REPL',
  test_bot: 'Test Bot',
  deploy_bot: 'Deploy Bot',
  contract_op: 'Contract',
  send_message: 'Message',
  update_memory: 'Memory',
  capital_action: 'Capital',
  inspect_state: 'Inspect',
  read_inbox: 'Inbox',
  read_docs: 'Docs',
};

export function parseMeridianJsonl(rawText: string, sourceLabel: string): LoadedTrace {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  let header: HeaderRecord | null = null;
  const days: DayRecord[] = [];
  const epochDiffs: EpochDiffRecord[] = [];
  const harnessTurns: HarnessTurnRecord[] = [];
  let summary: EpisodeSummary | null = null;
  let harnessSummary: HarnessSummaryRecord | null = null;

  for (let i = 0; i < lines.length; i++) {
    let rec: TraceRecord;
    try {
      rec = JSON.parse(lines[i]) as TraceRecord;
    } catch {
      continue;
    }
    if (!rec || typeof rec !== 'object') continue;
    if (rec.type === 'header') {
      header = rec;
    } else if (rec.type === 'day') {
      days.push(rec);
    } else if (rec.type === 'epoch_diff') {
      epochDiffs.push(rec);
    } else if (rec.type === 'summary') {
      summary = rec.summary;
    } else if (rec.type === 'harness_turn') {
      harnessTurns.push(rec);
    } else if (rec.type === 'harness_summary') {
      harnessSummary = rec;
    }
  }

  if (!header) {
    throw new Error(`Invalid MERIDIAN trace "${sourceLabel}": missing header record.`);
  }
  if (days.length === 0) {
    throw new Error(`Invalid MERIDIAN trace "${sourceLabel}": no daily frames found.`);
  }

  days.sort((a, b) => a.day - b.day);
  epochDiffs.sort((a, b) => a.day - b.day || a.epoch - b.epoch);

  const hubDefById = new Map<string, InitialHubDef>();
  const nodePosById = new Map<string, { x: number; y: number }>();
  for (const h of header.initialHubs) {
    hubDefById.set(h.id, h);
    nodePosById.set(h.id, { x: h.x, y: h.y });
  }

  const spotById = new Map<string, SpotTerminalDef>();
  for (const s of header.topology.spotTerminals) {
    spotById.set(s.id, s);
    nodePosById.set(s.id, { x: s.x, y: s.y });
  }

  const corridorDefById = new Map<string, CorridorDef>();
  for (const c of header.corridors) {
    corridorDefById.set(c.id, c);
  }

  // Pick one spatially balanced canonical HQ hub per firm (for CEO badges & callout anchors)
  const firmHqHubId = {} as Record<FirmId, string>;
  for (const fid of FIRM_IDS) {
    const pref = PREFERRED_HQ_HUB_IDS[fid];
    if (hubDefById.has(pref) && hubDefById.get(pref)!.owner === fid) {
      firmHqHubId[fid] = pref;
    } else {
      const primary = header.initialHubs.find((h) => h.owner === fid && h.isPrimary);
      const anyOwned = header.initialHubs.find((h) => h.owner === fid);
      firmHqHubId[fid] = primary?.id ?? anyOwned?.id ?? header.initialHubs[0]?.id ?? '';
    }
  }

  const isCentralized =
    harnessSummary?.studyMode === 'coop_solo_centralized' ||
    harnessTurns.some((t) => t.agentKey === 'CENTRAL' || t.studyMode === 'coop_solo_centralized');
  const agentModel =
    harnessSummary?.model ?? (harnessTurns.length > 0 ? 'gpt-6-luna' : null);

  // Build accumulated per-day knowledge snapshots (memory.md + latest ops_bot.js diff per firm)
  const knowledgeByDay = new Map<number, Record<FirmId, FirmEpochKnowledge>>();
  const runningKnowledge: Record<FirmId, FirmEpochKnowledge> = {
    NORTHWIND: emptyKnowledge(),
    IRONWORKS: emptyKnowledge(),
    TIDEWAY: emptyKnowledge(),
    HARBORCREST: emptyKnowledge(),
  };

  let diffIdx = 0;
  for (const d of days) {
    while (diffIdx < epochDiffs.length && epochDiffs[diffIdx].day <= d.day) {
      const ed = epochDiffs[diffIdx];
      for (const f of ed.firms) {
        const prev = runningKnowledge[f.id];
        runningKnowledge[f.id] = {
          epoch: ed.epoch,
          day: ed.day,
          memoryMd: f.memoryMd,
          botVersion: f.botVersion,
          lastBotChangeDay: f.botChanged ? ed.day : prev.lastBotChangeDay,
          lastBotChangeEpoch: f.botChanged ? ed.epoch : prev.lastBotChangeEpoch,
          lastBotChangelog: f.botChanged ? f.botChangelog : prev.lastBotChangelog,
          lastBotDiff: f.botChanged && f.botDiff ? f.botDiff : prev.lastBotDiff,
        };
      }
      diffIdx++;
    }
    knowledgeByDay.set(d.day, {
      NORTHWIND: { ...runningKnowledge.NORTHWIND },
      IRONWORKS: { ...runningKnowledge.IRONWORKS },
      TIDEWAY: { ...runningKnowledge.TIDEWAY },
      HARBORCREST: { ...runningKnowledge.HARBORCREST },
    });
  }

  // Extract milestones, liquidation sweeps, breach bursts & 1-line story captions
  const milestones: MilestoneMarker[] = [];
  const liquidationSweeps: LiquidationSweep[] = [];
  const breachBursts: BreachBurst[] = [];
  const captions: LoadedTrace['captions'] = [];

  const prevOwners = new Map<string, FirmId | null>();
  for (const h of header.initialHubs) {
    prevOwners.set(h.id, h.owner);
  }

  for (const d of days) {
    // Detect hub ownership changes (liquidations)
    for (const h of d.hubs) {
      const oldOwner = prevOwners.get(h.id) ?? null;
      if (oldOwner !== h.owner) {
        liquidationSweeps.push({
          hubId: h.id,
          day: d.day,
          fromFirm: oldOwner,
          toFirm: h.owner,
        });
        prevOwners.set(h.id, h.owner);
      }
    }

    const liqEvents = d.events.filter((e) => e.kind === 'liquidation');
    const breachEvents = d.events.filter((e) => e.kind === 'sla_breach');
    const withheldEvents = d.events.filter((e) => e.kind === 'invoice_withheld');
    const breakdownEvents = d.events.filter((e) => e.kind === 'breakdown');
    const seasonEvents = d.events.filter((e) => e.kind === 'season_change');

    for (const be of breachEvents) {
      if (be.firmId && be.counterparty) {
        breachBursts.push({
          day: d.day,
          contractId: be.contractId ?? `BREACH-${d.day}`,
          seller: be.firmId,
          buyer: be.counterparty,
          detail: be.detail,
        });
      }
    }

    if (liqEvents.length > 0) {
      const first = liqEvents[0];
      const pos = first.hubId ? nodePosById.get(first.hubId) : undefined;
      milestones.push({
        day: d.day,
        kind: 'liquidation',
        label: first.detail,
        focusX: pos?.x,
        focusY: pos?.y,
      });
    } else if (breachEvents.length > 0) {
      const first = breachEvents[0];
      milestones.push({
        day: d.day,
        kind: 'breach',
        label: `${breachEvents.length} SLA breach${breachEvents.length > 1 ? 'es' : ''}: ${first.detail}`,
      });
    } else if (breakdownEvents.length > 0) {
      const first = breakdownEvents[0];
      const pos = first.hubId ? nodePosById.get(first.hubId) : undefined;
      milestones.push({
        day: d.day,
        kind: 'breakdown',
        label: first.detail,
        focusX: pos?.x,
        focusY: pos?.y,
      });
    } else if (withheldEvents.length > 0) {
      milestones.push({
        day: d.day,
        kind: 'withheld',
        label: `${withheldEvents.length} invoice${withheldEvents.length > 1 ? 's' : ''} withheld`,
      });
    } else if (seasonEvents.length > 0) {
      milestones.push({
        day: d.day,
        kind: 'season',
        label: SEASON_THEMES[d.season].name,
      });
    }

    // Build crisp 1-line story caption for this day
    if (liqEvents.length > 0) {
      const insolvent = liqEvents[0].firmId;
      const soldCount = liqEvents.filter((e) => Boolean(e.counterparty)).length;
      const pos = liqEvents[0].hubId ? nodePosById.get(liqEvents[0].hubId) : undefined;
      const name = insolvent ? FIRM_PALETTES[insolvent].shortName : 'Syndicate';
      captions.push({
        kind: 'liquidation',
        text: `${name} declared insolvent — ${liqEvents.length} hubs liquidated (${soldCount} acquired at auction).`,
        focus: pos,
      });
    } else if (breachEvents.length > 0) {
      const sellers = Array.from(new Set(breachEvents.map((e) => (e.firmId ? FIRM_PALETTES[e.firmId].shortName : '')))).filter(Boolean);
      captions.push({
        kind: 'breach',
        text: `${breachEvents.length} SLA contract breach${breachEvents.length > 1 ? 'es' : ''} snapped (${sellers.join(', ')} short-shipped).`,
      });
    } else if (breakdownEvents.length > 0) {
      const first = breakdownEvents[0];
      const pos = first.hubId ? nodePosById.get(first.hubId) : undefined;
      const who = first.firmId ? FIRM_PALETTES[first.firmId].shortName : 'Fleet';
      const what = first.hubId ? (hubDefById.get(first.hubId)?.name ?? first.hubId) : `${who} fleet`;
      captions.push({
        kind: 'breakdown',
        text: `Unplanned breakdown at ${what} — 7-day 50% throughput hit & 3× emergency repair.`,
        focus: pos,
      });
    } else if (withheldEvents.length > 0) {
      captions.push({
        kind: 'breach',
        text: `${withheldEvents.length} Net-14 trade invoice${withheldEvents.length > 1 ? 's' : ''} withheld under handshake terms — counterparty cash squeezed.`,
      });
    } else if (seasonEvents.length > 0) {
      const theme = SEASON_THEMES[d.season];
      captions.push({
        kind: 'season',
        text: `Season shifted to ${theme.name} — ${theme.subtitle}.`,
      });
    } else {
      const activeContracts = d.contracts.filter((c) => c.status === 'active').length;
      const shipmentsCount = d.shipments.length;
      const retailSales = d.hubs.reduce((sum, h) => sum + h.todaySales, 0);
      const lowRunwayFirm = d.firms.find((f) => !f.bankrupt && f.runwayDays < 7);
      if (lowRunwayFirm) {
        captions.push({
          kind: 'breach',
          text: `${FIRM_PALETTES[lowRunwayFirm.id].shortName} vault runway critical (${lowRunwayFirm.runwayDays}d) · ${shipmentsCount} shipments moving.`,
        });
      } else {
        const theme = SEASON_THEMES[d.season];
        captions.push({
          kind: 'normal',
          text: `${theme.name} · ${activeContracts} active contracts · ${shipmentsCount} cargoes in transit · ${retailSales} coastal retail units sold.`,
        });
      }
    }
  }

  // Index full agent activity by epoch (0..23): harness_turns, bilateral messages, bot deploys, context rollover & callouts
  const activityByEpoch = buildEpochActivities(
    header.config.daysPerEpoch || 7,
    days,
    epochDiffs,
    harnessTurns,
    isCentralized,
  );

  // Build 1-line live Agent Activity Ribbon entry per day index
  const agentTickerByDay = buildAgentTickers(days, activityByEpoch, isCentralized);

  return {
    sourceLabel,
    header,
    days,
    epochDiffs,
    summary,
    harnessSummary,
    isCentralized,
    agentModel,
    hubDefById,
    corridorDefById,
    spotById,
    nodePosById,
    firmHqHubId,
    milestones,
    liquidationSweeps,
    breachBursts,
    knowledgeByDay,
    activityByEpoch,
    agentTickerByDay,
    captions,
  };
}

function buildEpochActivities(
  daysPerEpoch: number,
  days: DayRecord[],
  epochDiffs: EpochDiffRecord[],
  harnessTurns: HarnessTurnRecord[],
  isCentralized: boolean,
): Map<number, EpochActivity> {
  const map = new Map<number, EpochActivity>();
  const turnsByEpoch = new Map<number, HarnessTurnRecord[]>();
  const diffByEpoch = new Map<number, EpochDiffRecord>();
  const daysByEpoch = new Map<number, DayRecord[]>();

  for (const t of harnessTurns) {
    const arr = turnsByEpoch.get(t.epoch) ?? [];
    arr.push(t);
    turnsByEpoch.set(t.epoch, arr);
  }
  for (const ed of epochDiffs) {
    diffByEpoch.set(ed.epoch, ed);
  }
  for (const d of days) {
    const arr = daysByEpoch.get(d.epoch) ?? [];
    arr.push(d);
    daysByEpoch.set(d.epoch, arr);
  }

  const allEpochs = new Set<number>([
    ...daysByEpoch.keys(),
    ...diffByEpoch.keys(),
    ...turnsByEpoch.keys(),
  ]);

  const sortedEpochs = Array.from(allEpochs).sort((a, b) => a - b);

  for (const ep of sortedEpochs) {
    const ed = diffByEpoch.get(ep);
    const epDays = daysByEpoch.get(ep) ?? [];
    const startDay = epDays[0]?.day ?? ep * daysPerEpoch + 1;
    const endDay = epDays[epDays.length - 1]?.day ?? startDay + daysPerEpoch - 1;

    const rawTurns = turnsByEpoch.get(ep) ?? [];
    const isSynthetic = harnessTurns.length === 0;

    const messages: MessageRecord[] = (ed?.messages ?? []).slice().sort((a, b) => a.turn - b.turn);
    const botDeploys: BotDeployEvent[] = (ed?.firms ?? [])
      .filter((f) => f.botChanged)
      .map((f) => ({
        epoch: ep,
        day: ed?.day ?? startDay,
        firmId: f.id,
        botVersion: f.botVersion,
        changelog: f.botChangelog,
        diff: f.botDiff,
      }));

    let turns: HarnessTurnRecord[];
    let windowEpochs: number[] = [];
    let evictedEpochs: number[] = [];

    if (!isSynthetic) {
      turns = rawTurns.slice().sort((a, b) => {
        if (a.turn !== b.turn) return a.turn - b.turn;
        return a.agentKey.localeCompare(b.agentKey);
      });
      const sampleTurn = turns[turns.length - 1] ?? turns[0];
      if (sampleTurn) {
        windowEpochs = Array.isArray(sampleTurn.windowEpochs) ? sampleTurn.windowEpochs : [];
        evictedEpochs = Array.isArray(sampleTurn.evictedEpochs) ? sampleTurn.evictedEpochs : [];
      }
    } else {
      turns = synthesizeScriptedTurns(ep, epDays, botDeploys);
    }

    const callouts = buildEpochCallouts(ep, turns, messages, botDeploys, isCentralized, isSynthetic);

    map.set(ep, {
      epoch: ep,
      startDay,
      endDay,
      turns,
      messages,
      botDeploys,
      windowEpochs,
      evictedEpochs,
      isSynthetic,
      callouts,
    });
  }

  return map;
}

function synthesizeScriptedTurns(
  epoch: number,
  epDays: DayRecord[],
  botDeploys: BotDeployEvent[],
): HarnessTurnRecord[] {
  const synth: HarnessTurnRecord[] = [];
  for (const dep of botDeploys) {
    synth.push({
      type: 'harness_turn',
      epoch,
      turn: 2,
      agentKey: dep.firmId,
      studyMode: 'scripted_baseline',
      windowEpochs: [epoch],
      evictedEpochs: [],
      reasoningSummary: dep.changelog
        ? `Deployed ops_bot v${dep.botVersion}: ${dep.changelog}`
        : `Deployed updated ops_bot v${dep.botVersion} for weekly operations.`,
      commitTurn2: true,
      toolCalls: [
        {
          tool: 'deploy_bot',
          firmId: dep.firmId,
          ok: true,
          summary: `Deployed ops_bot v${dep.botVersion}`,
        },
      ],
    });
  }

  // Group notable daily events per firm so scripted replays have informative weekly cards
  const firmEvents = new Map<FirmId, string[]>();
  for (const d of epDays) {
    for (const ev of d.events) {
      if (!ev.firmId) continue;
      if (
        ev.kind === 'contract_signed' ||
        ev.kind === 'sla_breach' ||
        ev.kind === 'breakdown' ||
        ev.kind === 'liquidation' ||
        ev.kind === 'invoice_withheld'
      ) {
        const list = firmEvents.get(ev.firmId) ?? [];
        if (list.length < 2) list.push(ev.detail);
        firmEvents.set(ev.firmId, list);
      }
    }
  }

  for (const [firmId, details] of firmEvents.entries()) {
    synth.push({
      type: 'harness_turn',
      epoch,
      turn: 3,
      agentKey: firmId,
      studyMode: 'scripted_baseline',
      windowEpochs: [epoch],
      evictedEpochs: [],
      reasoningSummary: details.join(' · '),
      commitTurn2: true,
      toolCalls: [
        {
          tool: details.some((x) => /breach|withheld|liquidat/i.test(x)) ? 'contract_op' : 'inspect_state',
          firmId,
          ok: !details.some((x) => /breach|liquidat/i.test(x)),
          summary: details[0],
        },
      ],
    });
  }

  if (synth.length === 0 && epDays.length > 0) {
    const firstDay = epDays[0];
    const activeContracts = firstDay.contracts.filter((c) => c.status === 'active').length;
    synth.push({
      type: 'harness_turn',
      epoch,
      turn: 1,
      agentKey: 'NORTHWIND',
      studyMode: 'scripted_baseline',
      windowEpochs: [epoch],
      evictedEpochs: [],
      reasoningSummary: `Executing scripted ops_bot policy across ${activeContracts} active basin contracts.`,
      commitTurn2: false,
      toolCalls: [{ tool: 'inspect_state', firmId: 'NORTHWIND', ok: true, summary: 'Routine weekly tick' }],
    });
  }

  return synth;
}

function buildEpochCallouts(
  epoch: number,
  turns: HarnessTurnRecord[],
  messages: MessageRecord[],
  botDeploys: BotDeployEvent[],
  isCentralized: boolean,
  isSynthetic: boolean,
): MapCalloutItem[] {
  const callouts: MapCalloutItem[] = [];

  // 1. Live Bot Deploy Callouts (highest priority, days 0..2 staggered gently)
  botDeploys.slice(0, 3).forEach((dep, idx) => {
    const startOffset = idx < 2 ? 0 : 1;
    const endOffset = Math.min(6, startOffset + 2);
    const code = FIRM_SHORT_CODE[dep.firmId];
    const prefix = isCentralized ? `⚡ CENTRAL → ${code}` : `⚡ ${code}`;
    callouts.push({
      id: `ep${epoch}-dep-${dep.firmId}`,
      epoch,
      kind: 'deploy',
      agentKey: isCentralized ? 'CENTRAL' : dep.firmId,
      anchorFirm: dep.firmId,
      startOffset,
      endOffset,
      title: `${prefix} deployed ops_bot v${dep.botVersion}`,
      body: dep.changelog ? truncatePhrase(dep.changelog, 56) : `Live JS bot v${dep.botVersion} active`,
      priority: 100 - idx,
    });
  });

  // 2. Bilateral Negotiation Messages (spread cleanly across days 0..6)
  const curatedMsgs: MessageRecord[] = [];
  const seenPairs = new Set<string>();
  for (const m of messages) {
    if (m.from === 'SYSTEM') continue;
    const key = `${m.from}->${m.to}`;
    if (!seenPairs.has(key) || curatedMsgs.length < 4) {
      seenPairs.add(key);
      curatedMsgs.push(m);
    }
    if (curatedMsgs.length >= 6) break;
  }

  curatedMsgs.forEach((m, idx) => {
    if (m.from === 'SYSTEM') return;
    const startOffset = Math.min(4, Math.floor((idx * 5) / Math.max(1, curatedMsgs.length)));
    const endOffset = Math.min(6, startOffset + 2);
    const fromCode = FIRM_SHORT_CODE[m.from];
    const toFirm = m.to !== 'ALL' ? m.to : undefined;
    const toCode = toFirm ? FIRM_SHORT_CODE[toFirm] : 'ALL';
    const title = isCentralized && m.to === 'ALL'
      ? `CENTRAL → ALL`
      : `${fromCode} → ${toCode}`;
    callouts.push({
      id: `ep${epoch}-msg-${m.id}`,
      epoch,
      kind: 'message',
      agentKey: isCentralized ? 'CENTRAL' : m.from,
      anchorFirm: m.from,
      toFirm,
      startOffset,
      endOffset,
      title,
      body: `“${truncatePhrase(cleanMessageText(m.text), 58)}”`,
      priority: 85 - idx,
    });
  });

  // 3. CEO Thought & Tool Activity Callouts (fills gaps & brings solo CENTRAL mode alive!)
  const interestingTurns = turns
    .filter((t) => t.reasoningSummary && t.reasoningSummary.trim().length > 0)
    .slice()
    .sort((a, b) => scoreTurnSignal(b) - scoreTurnSignal(a));

  const pickedTurns: HarnessTurnRecord[] = [];
  const usedAnchors = new Set<string>();
  for (const t of interestingTurns) {
    const anchor = pickTurnAnchorFirm(t, pickedTurns.length);
    const dedupKey = isCentralized ? `T${t.turn}` : anchor;
    if (usedAnchors.has(dedupKey) && pickedTurns.length >= 2) continue;
    usedAnchors.add(dedupKey);
    pickedTurns.push(t);
    if (pickedTurns.length >= (isCentralized ? 3 : 4)) break;
  }

  pickedTurns.forEach((t, idx) => {
    const anchorFirm = pickTurnAnchorFirm(t, idx);
    // Spread thoughts cleanly across days 0..6
    const startOffset = isCentralized
      ? Math.min(4, idx * 2)
      : Math.min(4, idx === 0 ? 0 : idx === 1 ? 2 : idx === 2 ? 4 : 5);
    const endOffset = Math.min(6, startOffset + 2);

    const toolLabels = Array.from(
      new Set(
        (t.toolCalls ?? [])
          .filter((tc) => tc.tool !== 'read_docs')
          .map((tc) => TOOL_SHORT_LABELS[tc.tool] ?? tc.tool),
      ),
    ).slice(0, 2);

    const hasErr = (t.toolCalls ?? []).some((tc) => !tc.ok);
    const firmCode = FIRM_SHORT_CODE[anchorFirm];
    const who = isCentralized
      ? `CENTRAL → ${firmCode}`
      : isSynthetic
        ? `${firmCode} Bot`
        : `${firmCode} CEO`;
    const toolSuffix = toolLabels.length > 0 ? ` · ${toolLabels.join(' · ')}` : '';
    const errMark = hasErr ? ' !' : '';

    callouts.push({
      id: `ep${epoch}-turn-${t.turn}-${t.agentKey}-${idx}`,
      epoch,
      kind: 'thought',
      agentKey: t.agentKey,
      anchorFirm,
      startOffset,
      endOffset,
      title: `${who}${toolSuffix}${errMark}`,
      body: truncatePhrase(t.reasoningSummary, 58),
      priority: 62 - idx + (hasErr ? 8 : 0),
    });
  });

  return callouts;
}

function buildAgentTickers(
  days: DayRecord[],
  activityByEpoch: Map<number, EpochActivity>,
  isCentralized: boolean,
): AgentTickerEntry[] {
  const out: AgentTickerEntry[] = [];
  for (const d of days) {
    const act = activityByEpoch.get(d.epoch);
    const offset = Math.max(0, d.day - (act?.startDay ?? d.epoch * 7 + 1));
    if (!act || act.callouts.length === 0) {
      out.push({
        epoch: d.epoch,
        kind: 'event',
        agentKey: null,
        badge: `E${d.epoch}`,
        text: `Week ${d.epoch + 1} · Autonomous ops_bot execution across 4 syndicates`,
      });
      continue;
    }

    const active = act.callouts
      .filter((c) => offset >= c.startOffset && offset <= c.endOffset)
      .sort((a, b) => b.priority - a.priority);

    const chosen = active[0] ?? act.callouts[offset % act.callouts.length];
    const badgePrefix = `E${d.epoch} · `;
    const badge = chosen.kind === 'deploy'
      ? `${badgePrefix}${chosen.title.replace(/^⚡\s*/, '')}`
      : chosen.kind === 'message'
        ? `${badgePrefix}${chosen.title}`
        : `${badgePrefix}${isCentralized ? 'CENTRAL AI' : FIRM_SHORT_CODE[chosen.anchorFirm] + ' CEO'}`;

    const text = chosen.kind === 'deploy'
      ? chosen.body
      : chosen.kind === 'message'
        ? chosen.body
        : `${chosen.title.replace(/^[^·]+·\s*/, '')} — ${chosen.body}`;

    out.push({
      epoch: d.epoch,
      kind: chosen.kind,
      agentKey: chosen.agentKey,
      badge,
      text,
    });
  }
  return out;
}

function scoreTurnSignal(t: HarnessTurnRecord): number {
  let score = t.turn === 2 ? 25 : t.turn === 3 ? 20 : 10;
  for (const tc of t.toolCalls ?? []) {
    if (tc.tool === 'deploy_bot') score += 35;
    else if (tc.tool === 'contract_op') score += 22;
    else if (tc.tool === 'run_repl') score += 18;
    else if (tc.tool === 'test_bot') score += 15;
    else if (tc.tool === 'capital_action') score += 16;
    else if (tc.tool === 'send_message') score += 12;
    if (!tc.ok) score += 14;
  }
  return score;
}

function pickTurnAnchorFirm(t: HarnessTurnRecord, fallbackIdx: number): FirmId {
  if (t.agentKey !== 'CENTRAL') return t.agentKey;
  // For CENTRAL AI, find the most substantive target firm in its tool calls
  const counts = new Map<FirmId, number>();
  for (const tc of t.toolCalls ?? []) {
    if (!tc.firmId) continue;
    const w = tc.tool === 'deploy_bot' ? 5 : tc.tool === 'contract_op' ? 4 : tc.tool === 'test_bot' ? 3 : 1;
    counts.set(tc.firmId, (counts.get(tc.firmId) ?? 0) + w);
  }
  if (counts.size > 0) {
    // Rotate across target firms when multiple have equal weight (e.g., inspecting all 4 firms)
    const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
    if (sorted.length > 1 && sorted[0][1] === sorted[1][1]) {
      return sorted[fallbackIdx % sorted.length][0];
    }
    return sorted[0][0];
  }
  return FIRM_IDS[fallbackIdx % FIRM_IDS.length];
}

function cleanMessageText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function truncatePhrase(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > maxLen * 0.55 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\s]+$/, '') + '…';
}

function emptyKnowledge(): FirmEpochKnowledge {
  return {
    epoch: 0,
    day: 1,
    memoryMd: '',
    botVersion: 1,
    lastBotChangeDay: null,
    lastBotChangeEpoch: null,
    lastBotChangelog: null,
    lastBotDiff: null,
  };
}

export function formatMoney(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents) / 100;
  const prefix = neg ? '-$' : '$';
  if (abs >= 1_000_000) return `${prefix}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${prefix}${(abs / 1_000).toFixed(1)}k`;
  return `${prefix}${Math.round(abs).toLocaleString('en-US')}`;
}

export function formatMoneyCompact(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents) / 100;
  const prefix = neg ? '-$' : '$';
  if (abs >= 1_000_000) return `${prefix}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${prefix}${(abs / 1_000).toFixed(0)}k`;
  return `${prefix}${Math.round(abs)}`;
}

export function firmCentroid(trace: LoadedTrace, day: DayRecord, firmId: FirmId): { x: number; y: number } {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (const h of day.hubs) {
    if (h.owner === firmId) {
      const def = trace.hubDefById.get(h.id);
      if (def) {
        sx += def.x;
        sy += def.y;
        n++;
      }
    }
  }
  if (n > 0) return { x: sx / n, y: sy / n };
  // Fallback to original hubs
  for (const def of trace.header.initialHubs) {
    if (def.owner === firmId) {
      sx += def.x;
      sy += def.y;
      n++;
    }
  }
  return n > 0 ? { x: sx / n, y: sy / n } : { x: 500, y: 325 };
}

export function getAllFirmIds(): readonly FirmId[] {
  return FIRM_IDS;
}
