import { FIRM_PALETTES, SEASON_THEMES } from './palette';
import {
  FIRM_IDS,
  type BreachBurst,
  type CorridorDef,
  type DayRecord,
  type EpochDiffRecord,
  type EpisodeSummary,
  type FirmEpochKnowledge,
  type FirmId,
  type HeaderRecord,
  type InitialHubDef,
  type LiquidationSweep,
  type LoadedTrace,
  type MilestoneMarker,
  type SpotTerminalDef,
  type TraceRecord,
} from './types';

export function parseMeridianJsonl(rawText: string, sourceLabel: string): LoadedTrace {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  let header: HeaderRecord | null = null;
  const days: DayRecord[] = [];
  const epochDiffs: EpochDiffRecord[] = [];
  let summary: EpisodeSummary | null = null;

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

  return {
    sourceLabel,
    header,
    days,
    epochDiffs,
    summary,
    hubDefById,
    corridorDefById,
    spotById,
    nodePosById,
    milestones,
    liquidationSweeps,
    breachBursts,
    knowledgeByDay,
    captions,
  };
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
