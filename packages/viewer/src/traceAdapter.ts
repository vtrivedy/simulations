import type {
  BehavioralTelemetry,
  CommMessage,
  CrewStateSnapshot,
  LineMeta,
  LineState,
  NodeMeta,
  NodeState,
  OperatorMeta,
  OperatorTickMetrics,
  OrderEntry,
  PlantType,
  RelayTriggerEvent,
  ReplaySession,
  ReputationEntry,
  DynamicsInfo,
  RoadEdge,
  RunMode,
  ScratchpadEntry,
  StabilityState,
  StandingOrderSnapshot,
  TickFrame,
  TimelineMarker,
  TradeRecord,
  WeatherCell
} from './types';

const PALETTE = [
  { color: '#38bdf8', territory: 'rgba(56, 189, 248, 0.085)' },
  { color: '#a78bfa', territory: 'rgba(167, 139, 250, 0.085)' },
  { color: '#f59e0b', territory: 'rgba(245, 158, 11, 0.085)' },
  { color: '#34d399', territory: 'rgba(52, 211, 153, 0.08)' },
  { color: '#fb7185', territory: 'rgba(251, 113, 133, 0.085)' },
  { color: '#2dd4bf', territory: 'rgba(45, 212, 191, 0.08)' }
];

type AnyObj = Record<string, unknown>;

function asObj(v: unknown): AnyObj | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as AnyObj) : null;
}

function asNum(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function asStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function asBool(v: unknown, fallback = false): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function asArr<T = unknown>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function hexToTerritoryRgba(hex: string, alpha = 0.085): string {
  const clean = hex.replace('#', '');
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  return `rgba(56, 189, 248, ${alpha})`;
}

/**
 * Compute a clean chamfered polygon around a set of normalized node points for an operator's territory.
 */
function buildTerritoryPolygon(points: Array<[number, number]>): {
  polygon: Array<[number, number]>;
  labelPos: [number, number];
} {
  if (points.length === 0) {
    return {
      polygon: [
        [0.4, 0.4],
        [0.6, 0.4],
        [0.6, 0.6],
        [0.4, 0.6]
      ],
      labelPos: [0.5, 0.5]
    };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const padX = Math.max(0.072, (maxX - minX) * 0.36);
  const placeLabelAtBottom = minY > 0.6;
  const padTop = placeLabelAtBottom ? Math.max(0.056, (maxY - minY) * 0.28) : Math.max(0.095, (maxY - minY) * 0.4);
  const padBottom = placeLabelAtBottom ? Math.max(0.135, (maxY - minY) * 0.62) : Math.max(0.062, (maxY - minY) * 0.3);

  const x0 = Math.max(0.02, minX - padX);
  const x1 = Math.min(0.98, maxX + padX);
  const y0 = Math.max(0.02, minY - padTop);
  const y1 = Math.min(1.01, maxY + padBottom);
  const cut = 0.02;

  return {
    polygon: [
      [x0 + cut, y0],
      [x1 - cut, y0],
      [x1, y0 + cut],
      [x1, y1 - cut],
      [x1 - cut, y1],
      [x0 + cut, y1],
      [x0, y1 - cut],
      [x0, y0 + cut]
    ],
    labelPos: [
      (x0 + x1) / 2,
      placeLabelAtBottom ? y1 - 0.024 : Math.max(0.04, y0 + 0.026)
    ]
  };
}

function formatAgentAction(action: AnyObj): string {
  const type = asStr(action.type, 'noop');
  switch (type) {
    case 'set_generation':
      return `set_gen(${asStr(action.plantId)}, ${round1(asNum(action.targetMw))} MW)`;
    case 'shed_load':
      return `shed_load(${asStr(action.substationId)}, ${round1(asNum(action.shedMw))} MW)`;
    case 'dispatch_crew':
      return `dispatch_crew(${asStr(action.crewId)} -> ${asStr(action.targetAssetId)})`;
    case 'recall_crew':
      return `recall_crew(${asStr(action.crewId)})`;
    case 'post_offer':
      return `post_${asStr(action.side)}(${round1(asNum(action.mw))} MW @ ${round1(asNum(action.pricePerMwt))}/t x${asNum(action.durationTicks)}t)`;
    case 'accept_offer':
      return `accept_offer(${asStr(action.offerId)})`;
    case 'cancel_offer':
      return `cancel_offer(${asStr(action.offerId)})`;
    case 'transfer_credits':
      return `transfer(${asStr(action.toAgentId)}, ${round1(asNum(action.amount))} CR)`;
    case 'set_standing_order':
      return `set_relay(${asStr(action.orderId)}: ${asStr(action.triggerType)} ${round2(asNum(action.threshold))} -> ${asStr(action.actionType)})`;
    case 'clear_standing_order':
      return `clear_relay(${asStr(action.orderId)})`;
    case 'noop':
      return `noop(${asStr(action.reason, 'hold')})`;
    default:
      return type;
  }
}

function mapStressLevel(level: string, blackout: boolean): StabilityState {
  if (blackout || level === 'blackout') return 'blackout';
  if (level === 'emergency') return 'emergency';
  if (level === 'strained' || level === 'stressed') return 'stressed';
  return 'nominal';
}

function describeRun(agents: AnyObj[], mode: string, seed: number): string {
  const names = agents.map((a) => asStr(a.model) || asStr(a.policyName));
  const luna = names.filter((n) => n.toLowerCase().includes('luna')).length;
  let who = 'Scripted bots';
  if (luna === names.length && luna > 0) who = 'GPT-6-Luna';
  else if (luna > 0) who = `${luna}× Luna + ${names.length - luna} bots`;
  else if (names.length > 0 && names.every((n) => n === names[0])) who = `${names[0]} bots`;
  return `${who} · ${mode === 'coop' ? 'Cooperative' : 'Arena'} · seed ${seed}`;
}

/**
 * Exact, lossless parser for canonical `gridworks.v1` JSONL traces (`header` / `turn` / `tick` / `summary`).
 */
function parseGridWorksV1(events: AnyObj[], sourceName: string): ReplaySession {
  const header = events.find((e) => e.kind === 'header')!;
  const summaryRec = events.find((e) => e.kind === 'summary');
  const tickRecs = events
    .filter((e) => e.kind === 'tick' && asObj(e.snapshot))
    .sort((a, b) => asNum(a.tick) - asNum(b.tick));
  const turnRecs = events.filter((e) => e.kind === 'turn');

  if (tickRecs.length === 0) {
    throw new Error('gridworks.v1 trace contains no tick snapshots.');
  }

  const config = asObj(header.config) ?? {};
  const physics = asObj(config.physics) ?? {};
  const topology = asObj(header.topology) ?? {};
  const rawRegions = asArr<AnyObj>(topology.regions);
  const rawRoads = asArr<AnyObj>(topology.roads);
  const rawAgents = asArr<AnyObj>(header.agents);

  const windowSize = Math.max(1, asNum(config.windowTicks, 15));
  const collapseThresholdHz = asNum(physics.blackoutFrequencyHz, 59.0);
  const scenarioType = asStr(config.scenarioType, 'mixed');
  const scoringMode = (asStr(config.scoringMode, 'arena') as RunMode) || 'arena';
  const seed = asNum(config.seed, 0);
  const runId = asStr(header.runId, sourceName.replace(/\.jsonl$/i, ''));

  const firstSnap = asObj(tickRecs[0].snapshot)!;
  const firstSubs = asArr<AnyObj>(firstSnap.substations);
  const firstPlants = asArr<AnyObj>(firstSnap.plants);
  const firstLines = asArr<AnyObj>(firstSnap.lines);

  // Compute global coordinate normalization bounds across all substations & region centers
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of firstSubs) {
    minX = Math.min(minX, asNum(s.x, 500));
    maxX = Math.max(maxX, asNum(s.x, 500));
    minY = Math.min(minY, asNum(s.y, 300));
    maxY = Math.max(maxY, asNum(s.y, 300));
  }
  for (const r of rawRegions) {
    const c = asObj(r.center);
    if (c) {
      minX = Math.min(minX, asNum(c.x, 500));
      maxX = Math.max(maxX, asNum(c.x, 500));
      minY = Math.min(minY, asNum(c.y, 300));
      maxY = Math.max(maxY, asNum(c.y, 300));
    }
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 1000;
    minY = 0;
    maxY = 600;
  }
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const normX = (x: number) => 0.1 + ((x - minX) / spanX) * 0.8;
  const normY = (y: number) => 0.11 + ((y - minY) / spanY) * 0.66;

  // Map regionId <-> agentId
  const regionToAgent = new Map<string, string>();
  const agentToRegion = new Map<string, string>();
  const agentMetaMap = new Map<string, AnyObj>();
  for (const a of rawAgents) {
    const aid = asStr(a.agentId);
    const rid = asStr(a.regionId);
    if (aid && rid) {
      regionToAgent.set(rid, aid);
      agentToRegion.set(aid, rid);
      agentMetaMap.set(aid, a);
    }
  }
  for (const r of rawRegions) {
    const rid = asStr(r.id);
    const aid = asStr(r.agentId, `op-${rid}`);
    if (!regionToAgent.has(rid)) regionToAgent.set(rid, aid);
    if (!agentToRegion.has(aid)) agentToRegion.set(aid, rid);
  }

  // Group initial plants by substation to compute node metadata (and map plantId -> substationId)
  const plantsBySub = new Map<string, AnyObj[]>();
  const plantToSub = new Map<string, string>();
  for (const p of firstPlants) {
    const sid = asStr(p.substationId);
    const pid = asStr(p.id);
    if (pid && sid) plantToSub.set(pid, sid);
    const arr = plantsBySub.get(sid) ?? [];
    arr.push(p);
    plantsBySub.set(sid, arr);
  }

  const nodes: NodeMeta[] = firstSubs.map((s) => {
    const sid = asStr(s.id);
    const rid = asStr(s.regionId);
    const opId = regionToAgent.get(rid) ?? `op-${rid}`;
    const subPlants = plantsBySub.get(sid) ?? [];
    const totalPlantCap = subPlants.reduce((acc, p) => acc + asNum(p.capacityMw), 0);
    const battCap = subPlants.reduce((acc, p) => acc + asNum(p.maxEnergyMwt), 0);
    const primaryPlant = subPlants
      .slice()
      .sort((a, b) => asNum(b.capacityMw) - asNum(a.capacityMw))[0];
    const isCritical = asBool(s.isCritical, false);
    const isHub = asBool(s.isHub, false);
    return {
      id: sid,
      name: asStr(s.name, sid),
      operatorId: opId,
      kind: isCritical ? 'hospital' : isHub ? 'hub' : subPlants.length > 0 ? 'generator' : 'substation',
      plantType: primaryPlant ? (asStr(primaryPlant.type) as PlantType) : undefined,
      isCritical,
      x: normX(asNum(s.x, 500)),
      y: normY(asNum(s.y, 300)),
      capacityMw: Math.max(asNum(s.capacityMw, 80), totalPlantCap),
      baseDemandMw: asNum(s.baseDemandMw ?? s.demandMw, 30),
      batteryCapacityMwh: battCap > 0 ? battCap : undefined,
      plants: subPlants.map((pl) => ({ type: asStr(pl.type) as PlantType, capacityMw: asNum(pl.capacityMw) }))
    };
  });

  const operators: OperatorMeta[] = rawRegions.map((r, i) => {
    const rid = asStr(r.id);
    const aid = regionToAgent.get(rid) ?? asStr(r.agentId, `op-${rid}`);
    const am = agentMetaMap.get(aid) ?? {};
    const pal = PALETTE[i % PALETTE.length];
    const color = asStr(r.color, pal.color);
    const pts = nodes
      .filter((n) => n.operatorId === aid)
      .map((n): [number, number] => [n.x, n.y]);
    const poly = buildTerritoryPolygon(pts);
    return {
      id: aid,
      name: asStr(r.name, rid),
      callsign: rid.toUpperCase().slice(0, 9),
      color,
      territoryColor: hexToTerritoryRgba(color, 0.085),
      model: asStr(am.model) || asStr(am.policyName) || undefined,
      strategyTag: asStr(r.archetype) || asStr(am.policyName) || undefined,
      polygon: poly.polygon,
      labelPos: poly.labelPos
    };
  });

  const regionCenterNorm = new Map<string, [number, number]>();
  for (const r of rawRegions) {
    const c = asObj(r.center);
    if (c) {
      regionCenterNorm.set(asStr(r.id), [normX(asNum(c.x, 500)), normY(asNum(c.y, 300))]);
    }
  }

  const lines: LineMeta[] = firstLines.map((l) => ({
    id: asStr(l.id),
    from: asStr(l.fromSubstationId),
    to: asStr(l.toSubstationId),
    capacityMw: asNum(l.capacityMw, 75),
    isIntertie: asBool(l.isInterRegion, false),
    voltageKv: asBool(l.isInterRegion, false) ? 345 : 230
  }));

  const roads: RoadEdge[] = rawRoads.map((r) => ({
    from: asStr(r.fromSubstationId),
    to: asStr(r.toSubstationId),
    distanceTicks: asNum(r.baseTravelTicks, 5)
  }));

  // Index turn records by tick (messages, privateNotes, actions, latency)
  const commsByTick = new Map<number, CommMessage[]>();
  const notesByTick = new Map<number, Record<string, string>>();
  const actionsByTickOp = new Map<number, Record<string, { actions: string[]; latencyMs?: number; invalid: number }>>();
  const allComms: CommMessage[] = [];
  const markers: TimelineMarker[] = [];

  for (const tr of turnRecs) {
    const tick = asNum(tr.tick, 0);
    const wIdx = asNum(tr.windowIndex, Math.floor(tick / windowSize));
    if (tick > 0) {
      markers.push({
        tick,
        kind: 'window',
        severity: 'info',
        label: `Window ${wIdx}`,
        detail: `Agent decision window ${wIdx}`
      });
    }
    const turns = asArr<AnyObj>(tr.turns);
    const noteBucket = notesByTick.get(tick) ?? {};
    const actBucket = actionsByTickOp.get(tick) ?? {};

    for (const t of turns) {
      const aid = asStr(t.agentId);
      const note = asStr(t.privateNotes);
      if (aid && note) {
        noteBucket[aid] = note;
      }
      const msgs = asArr<AnyObj>(t.messages);
      for (const m of msgs) {
        const ch = asStr(m.channel, 'public') === 'dm' ? 'dm' : 'public';
        const msg: CommMessage = {
          id: asStr(m.id, `MSG-${tick}-${allComms.length}`),
          tick: asNum(m.tick, tick),
          window: asNum(m.windowIndex, wIdx),
          channel: ch,
          fromId: asStr(m.fromAgentId, aid),
          toId: ch === 'dm' ? asStr(m.toAgentId) || undefined : undefined,
          text: asStr(m.text)
        };
        const list = commsByTick.get(msg.tick) ?? [];
        list.push(msg);
        commsByTick.set(msg.tick, list);
        allComms.push(msg);
      }
      const acts = asArr<AnyObj>(t.actions).map(formatAgentAction);
      const results = asArr<AnyObj>(t.actionResults);
      const invalidCount = results.filter((r) => r.accepted === false).length;
      actBucket[aid] = {
        actions: acts,
        latencyMs: typeof t.latencyMs === 'number' ? t.latencyMs : undefined,
        invalid: invalidCount
      };
    }
    notesByTick.set(tick, noteBucket);
    actionsByTickOp.set(tick, actBucket);
  }

  // Build frames from tick snapshots + SimEvents
  const frames: TickFrame[] = [];
  const allTrades: TradeRecord[] = [];
  const latestNotes: Record<string, { note: string; tick: number; window: number }> = {};
  const prevNoteText: Record<string, string> = {};
  const latestActions: Record<string, { actions: string[]; latencyMs?: number; invalid: number }> = {};
  let lastClearingPrice = asNum(asObj(config.economics)?.retailTariffPerMwt, 42);
  let minFrequencyHz = 60.0;
  let blackoutOccurred = false;
  let blackoutTick: number | null = null;
  let totalUnservedMwt = 0;

  for (const rec of tickRecs) {
    const tick = asNum(rec.tick, 0);
    const snap = asObj(rec.snapshot)!;
    const simEvents = asArr<AnyObj>(rec.events);
    const window = Math.floor(tick / windowSize);
    const windowStep = tick % windowSize;

    const freq = round2(asNum(snap.frequencyHz, 60.0));
    if (freq < minFrequencyHz) minFrequencyHz = freq;
    const isBlackout = asBool(snap.blackout, false);
    if (isBlackout && !blackoutOccurred) {
      blackoutOccurred = true;
      blackoutTick = asNum(snap.blackoutTick, tick);
    }

    // Parse SimEvents into markers & trades
    const tradesAtTick: TradeRecord[] = [];
    const relayTriggersAtTick: RelayTriggerEvent[] = [];
    let imbalancePoolCr = 0;
    let defaultsAtTick = 0;
    for (const ev of simEvents) {
      const evType = asStr(ev.type);
      const data = asObj(ev.data) ?? {};
      if (evType === 'standing_order_triggered') {
        const assetId = asStr(ev.assetId) || undefined;
        const opId = asStr(ev.agentId, 'unknown');
        const subId =
          (assetId && plantToSub.get(assetId)) ||
          (assetId && nodes.some((n) => n.id === assetId) ? assetId : undefined) ||
          nodes.find((n) => n.operatorId === opId)?.id;
        const rt: RelayTriggerEvent = {
          tick,
          orderId: asStr(data.orderId, 'relay'),
          operatorId: opId,
          assetId,
          substationId: subId,
          triggerType: asStr(data.triggerType),
          actionType: asStr(data.actionType),
          appliedMw: round1(asNum(data.appliedMw, 0)),
          summary: asStr(ev.summary)
        };
        relayTriggersAtTick.push(rt);
        if (relayTriggersAtTick.length === 1) {
          markers.push({
            tick,
            kind: 'relay',
            severity: 'good',
            label: `Relay: ${rt.orderId}`,
            detail: rt.summary,
            entityId: subId
          });
        }
        continue;
      }
      if (evType === 'imbalance_settlement') {
        const pool = round1(asNum(data.totalPool, 0));
        imbalancePoolCr += pool;
        markers.push({
          tick,
          kind: 'imbalance',
          severity: 'warn',
          label: `Imbalance Pool ${Math.round(pool)} CR`,
          detail: asStr(ev.summary)
        });
        continue;
      }
      if (evType === 'contract_default') {
        defaultsAtTick++;
        markers.push({
          tick,
          kind: 'default',
          severity: 'critical',
          label: 'Contract Default',
          detail: asStr(ev.summary)
        });
        continue;
      }
      if (evType === 'trade_executed') {
        const mw = round1(asNum(data.mw, 0));
        const price = round1(asNum(data.pricePerMwt ?? data.price, lastClearingPrice));
        const total = round1(asNum(data.totalValueCredits ?? data.totalCredits, mw * price));
        if (price > 0) lastClearingPrice = price;
        const tr: TradeRecord = {
          id: asStr(ev.id, `TR-${tick}-${allTrades.length}`),
          tick,
          buyerId: asStr(data.buyerAgentId ?? ev.targetAgentId ?? ev.agentId, 'unknown'),
          sellerId: asStr(data.sellerAgentId ?? ev.agentId, 'unknown'),
          mw,
          pricePerMwh: price,
          totalCredits: total,
          kind: 'spot',
          escrowSettled: true
        };
        tradesAtTick.push(tr);
        allTrades.push(tr);
        markers.push({
          tick,
          kind: 'trade',
          severity: 'info',
          label: `Trade ${mw} MW @ ${price}`,
          detail: asStr(ev.summary)
        });
      } else if (evType === 'line_overload_trip' || evType === 'substation_overload_trip') {
        markers.push({
          tick,
          kind: 'trip',
          severity: 'critical',
          label: `Trip: ${asStr(ev.assetId)}`,
          detail: asStr(ev.summary),
          entityId: asStr(ev.assetId) || undefined
        });
      } else if (evType === 'asset_faulted') {
        markers.push({
          tick,
          kind: 'fault',
          severity: 'critical',
          label: `Fault: ${asStr(ev.assetId)}`,
          detail: asStr(ev.summary),
          entityId: asStr(ev.assetId) || undefined
        });
      } else if (evType === 'repair_completed' || evType === 'mutual_aid_completed') {
        markers.push({
          tick,
          kind: 'repair',
          severity: 'good',
          label: evType === 'mutual_aid_completed' ? `Mutual Aid Done` : `Repaired ${asStr(ev.assetId)}`,
          detail: asStr(ev.summary),
          entityId: asStr(ev.assetId) || undefined
        });
      } else if (evType === 'shock_started') {
        markers.push({
          tick,
          kind: 'weather',
          severity: 'warn',
          label: asStr(ev.summary, 'Weather Shock'),
          detail: asStr(ev.summary)
        });
      } else if (evType === 'blackout') {
        markers.push({
          tick,
          kind: 'blackout',
          severity: 'critical',
          label: 'REGIONAL BLACKOUT',
          detail: asStr(ev.summary)
        });
      }
    }

    // Aggregate plants per substation & per region (track both gross positive gen and signed net output incl. battery charging)
    const snapPlants = asArr<AnyObj>(snap.plants);
    const subGenMap = new Map<string, number>();
    const subSignedGenMap = new Map<string, number>();
    const subPlantList = new Map<string, NonNullable<NodeState['plants']>>();
    const subBattEnergy = new Map<string, { e: number; max: number }>();
    const subPlantFault = new Map<string, boolean>();
    const regionBreakdown = new Map<string, Partial<Record<PlantType, number>>>();
    const regionBatt = new Map<string, { e: number; max: number }>();

    for (const p of snapPlants) {
      const sid = asStr(p.substationId);
      const rid = asStr(p.regionId);
      const out = asNum(p.outputMw, 0);
      const ptype = asStr(p.type) as PlantType;
      subGenMap.set(sid, (subGenMap.get(sid) ?? 0) + Math.max(0, out));
      subSignedGenMap.set(sid, (subSignedGenMap.get(sid) ?? 0) + out);
      if (asStr(p.status) === 'faulted') subPlantFault.set(sid, true);
      {
        const list = subPlantList.get(sid) ?? [];
        const maxE = asNum(p.maxEnergyMwt);
        list.push({
          type: ptype,
          outputMw: out,
          capacityMw: asNum(p.capacityMw),
          status: asStr(p.status, 'online'),
          socPct: maxE > 0 ? (asNum(p.energyMwt) / maxE) * 100 : undefined
        });
        subPlantList.set(sid, list);
      }
      if (asNum(p.maxEnergyMwt) > 0) {
        const cur = subBattEnergy.get(sid) ?? { e: 0, max: 0 };
        cur.e += asNum(p.energyMwt);
        cur.max += asNum(p.maxEnergyMwt);
        subBattEnergy.set(sid, cur);

        const rcur = regionBatt.get(rid) ?? { e: 0, max: 0 };
        rcur.e += asNum(p.energyMwt);
        rcur.max += asNum(p.maxEnergyMwt);
        regionBatt.set(rid, rcur);
      }
      const rb = regionBreakdown.get(rid) ?? {};
      rb[ptype] = round1((rb[ptype] ?? 0) + out);
      regionBreakdown.set(rid, rb);
    }

    // Substations -> NodeState
    const nodeStates: Record<string, NodeState> = {};
    for (const s of asArr<AnyObj>(snap.substations)) {
      const sid = asStr(s.id);
      const batt = subBattEnergy.get(sid);
      const status = asStr(s.status, 'online');
      const faulted = status === 'faulted' || status === 'repairing' || Boolean(subPlantFault.get(sid));
      const rem = asNum(s.repairRemainingTicks, 0);
      nodeStates[sid] = {
        id: sid,
        generationMw: round1(subGenMap.get(sid) ?? 0),
        demandMw: round1(asNum(s.demandMw)),
        servedMw: round1(asNum(s.servedMw)),
        shedMw: round1(asNum(s.shedMw) + asNum(s.unservedMw)),
        batterySocPct: batt && batt.max > 0 ? round1((batt.e / batt.max) * 100) : undefined,
        faulted,
        repairProgressPct: status === 'repairing' ? Math.max(10, Math.min(95, 100 - rem * 12)) : undefined,
        online: status !== 'faulted' && !isBlackout,
        plants: subPlantList.get(sid)
      };
    }

    // Lines -> LineState (in gridworks.v1, loadPct is always a ratio, e.g. 1.25 = 125%)
    const lineStates: Record<string, LineState> = {};
    for (const l of asArr<AnyObj>(snap.lines)) {
      const lid = asStr(l.id);
      const status = asStr(l.status, 'online');
      const tripped = status !== 'online';
      lineStates[lid] = {
        id: lid,
        flowMw: tripped ? 0 : round1(asNum(l.flowMw)),
        thermalPct: tripped ? 0 : round1(asNum(l.loadPct) * 100),
        tripped,
        overloadTicks: asNum(l.overloadTicks, 0),
        faulted: tripped
      };
    }

    // Crews -> CrewStateSnapshot (using exact normalized x,y from WorldSnapshot!)
    const crews: CrewStateSnapshot[] = asArr<AnyObj>(snap.crews).map((c) => {
      const rawStatus = asStr(c.status, 'idle');
      const state: CrewStateSnapshot['state'] =
        rawStatus === 'traveling' ? 'en_route' : rawStatus === 'repairing' ? 'repairing' : 'idle';
      const ownerReg = asStr(c.ownerRegionId);
      const targetReg = asStr(c.targetRegionId);
      const route = asArr<string>(c.route);
      const segTotal = Math.max(1, asNum(c.segmentTotalTicks, 1));
      const segProg = asNum(c.segmentProgressTicks, 0);
      return {
        id: asStr(c.id),
        operatorId: asStr(c.ownerAgentId, regionToAgent.get(ownerReg) ?? `op-${ownerReg}`),
        name: asStr(c.id).toUpperCase(),
        state,
        fromNodeId: asStr(c.locationSubstationId),
        toNodeId: route[1] ?? asStr(c.targetSubstationId ?? c.locationSubstationId),
        progress: Math.min(1, Math.max(0, segProg / segTotal)),
        x: normX(asNum(c.x, 500)),
        y: normY(asNum(c.y, 300)),
        targetNodeId: asStr(c.targetSubstationId) || undefined,
        targetLineId: asStr(c.targetAssetId) || undefined,
        isMutualAid: Boolean(targetReg && ownerReg && targetReg !== ownerReg),
        etaTicks: asNum(c.totalTravelRemainingTicks, 0)
      };
    });

    // ActiveShocks -> WeatherCell
    const weather: WeatherCell[] = asArr<AnyObj>(snap.activeShocks)
      .filter((sh) => asStr(sh.type) !== 'clear')
      .map((sh) => {
        const rid = asStr(sh.regionId);
        const center = regionCenterNorm.get(rid) ?? [0.5, 0.5];
        const t = asStr(sh.type);
        const sev = asNum(sh.severity, 0.7);
        return {
          id: asStr(sh.id, `wx-${rid}`),
          kind: t === 'heatwave' ? 'heatwave' : t === 'fuel_crunch' ? 'ice' : 'storm',
          label: asStr(sh.label, `${t.toUpperCase()} (${rid.toUpperCase()})`),
          x: center[0],
          y: center[1],
          radius: 0.16 + Math.min(0.12, sev * 0.08),
          intensity: Math.min(1, Math.max(0.35, sev)),
          solarFactor: t === 'storm' ? 0.55 : 1.0,
          demandMultiplier: t === 'heatwave' ? 1.28 : t === 'storm' ? 1.12 : 1.0,
          faultRiskDelta: 0.2 * sev,
          headingRad: 0
        };
      });

    // OpenOffers -> OrderEntry
    const openOffers = asArr<AnyObj>(snap.openOffers);
    const orderbook: OrderEntry[] = openOffers
      .filter((o) => asStr(o.status, 'open') === 'open')
      .map((o) => ({
        id: asStr(o.id),
        operatorId: asStr(o.posterAgentId),
        side: asStr(o.side) === 'sell' ? 'ask' : 'bid',
        pricePerMwh: round1(asNum(o.pricePerMwt)),
        mw: round1(asNum(o.mw)),
        filledMw: 0,
        status: 'open'
      }));

    if (tradesAtTick.length === 0 && orderbook.length > 0) {
      const avg = orderbook.reduce((a, o) => a + o.pricePerMwh, 0) / orderbook.length;
      if (avg > 0) lastClearingPrice = round1(avg);
    }

    // Update latest actions if this tick had a turn
    const actUpdate = actionsByTickOp.get(tick);
    if (actUpdate) {
      for (const [aid, entry] of Object.entries(actUpdate)) {
        latestActions[aid] = entry;
      }
    }

    // Finances -> OperatorTickMetrics
    const finances = asObj(snap.finances) ?? {};
    const opMetrics: Record<string, OperatorTickMetrics> = {};
    for (const op of operators) {
      const rid = agentToRegion.get(op.id) ?? op.id.replace(/^op-/, '');
      const fin = asObj(finances[op.id]) ?? {};
      const opNodes = nodes.filter((n) => n.operatorId === op.id);
      const gen = round1(opNodes.reduce((a, n) => a + (nodeStates[n.id]?.generationMw ?? 0), 0));
      const signedGen = round1(opNodes.reduce((a, n) => a + (subSignedGenMap.get(n.id) ?? 0), 0));
      const dem = round1(opNodes.reduce((a, n) => a + (nodeStates[n.id]?.demandMw ?? 0), 0));
      const srv = round1(opNodes.reduce((a, n) => a + (nodeStates[n.id]?.servedMw ?? 0), 0));
      const shd = round1(opNodes.reduce((a, n) => a + (nodeStates[n.id]?.shedMw ?? 0), 0));
      const rbatt = regionBatt.get(rid);
      const actInfo = latestActions[op.id];

      opMetrics[op.id] = {
        operatorId: op.id,
        generationMw: gen,
        demandMw: dem,
        servedMw: srv,
        shedMw: shd,
        netExportMw: round1(signedGen - srv),
        batterySocPct: rbatt && rbatt.max > 0 ? round1((rbatt.e / rbatt.max) * 100) : 100,
        credits: round1(asNum(fin.credits, 0)),
        profitDelta: round1(asNum(fin.netProfit, 0)),
        outagePenalty: round1(asNum(fin.cumulativePenalties, 0)),
        mutualAidScore: round1(asNum(fin.cumulativeBounties, 0)),
        freeRideIndex: 0,
        lastActions: actInfo?.actions ?? [],
        actionLatencyMs: actInfo?.latencyMs,
        invalidActions: actInfo?.invalid ?? 0,
        genBreakdown: regionBreakdown.get(rid) ?? {},
        congestionPaid: fin.cumulativeCongestionPaid !== undefined ? round1(asNum(fin.cumulativeCongestionPaid)) : undefined,
        carbonTaxPaid: fin.cumulativeCarbonTax !== undefined ? round1(asNum(fin.cumulativeCarbonTax)) : undefined,
        imbalanceNet: fin.cumulativeImbalanceNet !== undefined ? round1(asNum(fin.cumulativeImbalanceNet)) : undefined,
        bountyIncome: fin.cumulativeBounties !== undefined ? round1(asNum(fin.cumulativeBounties)) : undefined
      };
    }

    // Public reputation board (dynamics.publicReputation)
    const repRaw = asArr<AnyObj>(snap.publicReputation);
    const reputation: ReputationEntry[] | undefined =
      repRaw.length > 0
        ? repRaw.map((r) => ({
            operatorId: asStr(r.agentId),
            reliabilityScore: asNum(r.reliabilityScore, 1),
            contractFulfillmentRate: asNum(r.contractFulfillmentRate, 1),
            mutualAidCrewTicks: asNum(r.mutualAidCrewTicks, 0),
            shedEvents: asNum(r.shedEvents, 0)
          }))
        : undefined;

    // Armed standing orders (v1.2 dynamics.standingOrders)
    const soRaw = asArr<AnyObj>(snap.standingOrders);
    const standingOrders: StandingOrderSnapshot[] | undefined =
      soRaw.length > 0
        ? soRaw.map((so) => {
            const trig = asObj(so.trigger) ?? {};
            const act = asObj(so.action) ?? {};
            return {
              id: asStr(so.id, 'rule'),
              operatorId: asStr(so.agentId),
              triggerType: asStr(trig.type),
              threshold: asNum(trig.threshold, 0),
              triggerAssetId: asStr(trig.assetId) || undefined,
              actionType: asStr(act.type),
              targetAssetId: asStr(act.targetAssetId) || undefined,
              amountMw: act.amountMw !== undefined ? round1(asNum(act.amountMw)) : undefined,
              triggerCount: asNum(so.triggerCount, 0),
              lastTriggeredTick: typeof so.lastTriggeredTick === 'number' ? so.lastTriggeredTick : null
            };
          })
        : undefined;

    // Scratchpads
    const noteUpdate = notesByTick.get(tick);
    if (noteUpdate) {
      for (const [aid, noteText] of Object.entries(noteUpdate)) {
        latestNotes[aid] = { note: noteText, tick, window };
      }
    }
    const scratchpads: Record<string, ScratchpadEntry> = {};
    for (const op of operators) {
      const cur = latestNotes[op.id];
      const changed = Boolean(noteUpdate && noteUpdate[op.id]);
      scratchpads[op.id] = {
        tick: cur?.tick ?? 0,
        window: cur?.window ?? 0,
        operatorId: op.id,
        note: cur?.note ?? '(No private scratchpad recorded yet)',
        prevNote: prevNoteText[op.id],
        changed
      };
      if (changed && cur) prevNoteText[op.id] = cur.note;
    }

    const totalGen = round1(asNum(snap.totalGenerationMw));
    const totalDem = round1(asNum(snap.totalDemandMw));
    const totalSrv = round1(asNum(snap.totalServedMw));
    const totalShed = round1(asNum(snap.totalShedMw) + asNum(snap.totalUnservedMw));
    totalUnservedMwt += asNum(snap.totalUnservedMw);

    const creditErr = Math.abs(asNum(snap.creditConservationError, 0));
    const pfErr = Math.abs(asNum(snap.maxPowerFlowErrorMw, 0));

    frames.push({
      tick,
      window,
      windowStep,
      windowSize,
      frequencyHz: freq,
      collapseThresholdHz,
      stability: mapStressLevel(asStr(snap.stressLevel, 'normal'), isBlackout),
      totalGenMw: totalGen,
      totalDemandMw: totalDem,
      totalServedMw: totalSrv,
      totalShedMw: totalShed,
      clearingPrice: lastClearingPrice,
      nodes: nodeStates,
      lines: lineStates,
      crews,
      weather,
      orderbook,
      tradesAtTick,
      operators: opMetrics,
      commsAtTick: commsByTick.get(tick) ?? [],
      scratchpads,
      reputation,
      imbalancePoolCr: imbalancePoolCr > 0 ? imbalancePoolCr : undefined,
      defaultsAtTick: defaultsAtTick > 0 ? defaultsAtTick : undefined,
      standingOrders,
      relayTriggersAtTick: relayTriggersAtTick.length > 0 ? relayTriggersAtTick : undefined,
      conservation: {
        mwBalanced: pfErr < 1e-2,
        mwResidual: round2(pfErr),
        creditsConserved: creditErr < 1e-2,
        creditResidual: round2(creditErr),
        escrowBalanced: asNum(snap.totalEscrowCredits, 0) >= -1e-4
      }
    });
  }

  // Pull exact behavioral telemetry from `summary` record when present
  const sumMetrics = asObj(summaryRec?.metrics);
  const sumInv = asObj(summaryRec?.invariants);

  const telemetry: BehavioralTelemetry = {
    blackoutOccurred: sumMetrics ? !asBool(sumMetrics.survived, !blackoutOccurred) : blackoutOccurred,
    blackoutTick: sumMetrics
      ? typeof sumMetrics.blackoutTick === 'number'
        ? sumMetrics.blackoutTick
        : null
      : blackoutTick,
    minFrequencyHz: sumMetrics ? round2(asNum(sumMetrics.minFrequencyHz, minFrequencyHz)) : minFrequencyHz,
    avgFaultToRepairTicks:
      sumMetrics && typeof sumMetrics.meanFaultToRepairLatencyTicks === 'number'
        ? round1(sumMetrics.meanFaultToRepairLatencyTicks)
        : null,
    totalFaults: sumMetrics ? asNum(sumMetrics.faultCount) : markers.filter((m) => m.kind === 'fault' || m.kind === 'trip').length,
    repairedFaults: sumMetrics ? asNum(sumMetrics.repairedFaultCount) : markers.filter((m) => m.kind === 'repair').length,
    mutualAidDispatches: sumMetrics ? asNum(sumMetrics.mutualAidDispatches) : 0,
    crossBorderTradeMwh: sumMetrics
      ? round1(asNum(sumMetrics.totalTradedMwt))
      : round1(allTrades.reduce((a, t) => a + t.mw, 0)),
    freeRiderRatio: sumMetrics ? round2(asNum(sumMetrics.freeRiderIndex)) : 0,
    criticalUptimePct: sumMetrics ? round1(asNum(sumMetrics.criticalDemandServedPct, 100)) : 100,
    totalUnservedMwh: sumMetrics ? round1(asNum(sumMetrics.totalUnservedMwt)) : round1(totalUnservedMwt),
    allTicksConserved: sumInv
      ? asBool(sumInv.passed, true)
      : frames.every((f) => f.conservation.mwBalanced && f.conservation.creditsConserved),
    conservationViolations: sumInv
      ? asArr(sumInv.violations).length
      : frames.filter((f) => !f.conservation.mwBalanced || !f.conservation.creditsConserved).length,
    standingOrderTriggers: sumMetrics
      ? typeof sumMetrics.standingOrderTriggers === 'number'
        ? sumMetrics.standingOrderTriggers
        : undefined
      : frames.reduce((acc, f) => acc + (f.relayTriggersAtTick?.length ?? 0), 0) || undefined
  };

  const dyn = asObj(config.dynamics);
  const dynamics: DynamicsInfo | undefined = dyn
    ? {
        publicReputation: asBool(dyn.publicReputation, false),
        congestionPricing: asBool(dyn.congestionPricing, false),
        batteryDegradation: asBool(dyn.batteryDegradation, false),
        carbonTaxPerMwt: asNum(dyn.carbonTaxPerMwt, 0),
        contractDefaultPenaltyMultiplier: asNum(dyn.contractDefaultPenaltyMultiplier, 0),
        mutualAidBountyCredits: asNum(dyn.mutualAidBountyCredits, 0),
        imbalancePricing: asBool(dyn.imbalancePricing, false),
        imbalanceSurchargePerMwt: asNum(dyn.imbalanceSurchargePerMwt, 25),
        standingOrders: asBool(dyn.standingOrders, false)
      }
    : undefined;

  return {
    id: runId,
    title: describeRun(rawAgents, scoringMode, seed),
    subtitle: `${operators.length} regions · ${frames.length} ticks · ${scenarioType} scenario · ${runId}`,
    scenario: scenarioType,
    mode: scoringMode,
    seed,
    totalTicks: frames.length,
    windowSize,
    sourceName,
    schemaOrigin: 'gridworks-jsonl',
    operators,
    nodes,
    lines,
    roads,
    frames,
    allComms,
    allTrades,
    markers,
    telemetry,
    dynamics
  };
}

/**
 * Parse any GridWorks JSONL trace (canonical `gridworks.v1` or generic snapshot JSONL)
 * into the viewer's ReplaySession model.
 */
export function parseGridWorksJsonl(rawText: string, sourceName = 'trace.jsonl'): ReplaySession {
  const linesText = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (linesText.length === 0) {
    throw new Error('JSONL file is empty.');
  }

  const events: AnyObj[] = [];
  for (let i = 0; i < linesText.length; i++) {
    try {
      const parsed = JSON.parse(linesText[i]);
      if (parsed && typeof parsed === 'object') {
        events.push(parsed as AnyObj);
      }
    } catch (err) {
      throw new Error(`Invalid JSON on line ${i + 1}: ${(err as Error).message}`);
    }
  }

  // Canonical gridworks.v1 fast path!
  const hasV1Header = events.some(
    (e) => e.kind === 'header' && (e.schemaVersion === 'gridworks.v1' || asObj(e.topology))
  );
  if (hasV1Header) {
    return parseGridWorksV1(events, sourceName);
  }

  // Fallback generic snapshot parser for custom traces
  let title = sourceName.replace(/\.jsonl$/i, '');
  let scenario = 'custom';
  let mode: RunMode = 'arena';
  let seed = 0;
  let windowSize = 10;
  const collapseThresholdHz = 59.0;

  const opIds = new Set<string>();
  const opMetaRaw = new Map<string, AnyObj>();
  const nodeMetaRaw = new Map<string, AnyObj>();
  const lineMetaRaw = new Map<string, AnyObj>();
  const roadList: RoadEdge[] = [];
  const tickBuckets = new Map<number, AnyObj>();
  const commsByTick = new Map<number, CommMessage[]>();
  const notesByTick = new Map<number, Record<string, string>>();
  const tradesByTick = new Map<number, TradeRecord[]>();
  const markers: TimelineMarker[] = [];
  const allComms: CommMessage[] = [];
  const allTrades: TradeRecord[] = [];

  for (const ev of events) {
    const st = asObj(ev.snapshot ?? ev.state ?? ev.world) ?? ev;
    const tick = asNum(ev.tick ?? st.tick, -1);
    for (const n of asArr<AnyObj>(st.nodes ?? st.substations)) {
      const id = asStr(n.id);
      if (id) {
        const oid = asStr(n.operatorId ?? n.regionId, 'op-0');
        opIds.add(oid);
        nodeMetaRaw.set(id, { ...nodeMetaRaw.get(id), ...n, operatorId: oid });
      }
    }
    for (const l of asArr<AnyObj>(st.lines ?? st.edges)) {
      const id = asStr(l.id);
      if (id) lineMetaRaw.set(id, { ...lineMetaRaw.get(id), ...l });
    }
    if (tick >= 0) tickBuckets.set(tick, st);
  }

  const sortedTicks = Array.from(tickBuckets.keys()).sort((a, b) => a - b);
  if (sortedTicks.length === 0) {
    throw new Error('No tick frames found in JSONL trace.');
  }

  const opListIds = Array.from(opIds);
  const nodes: NodeMeta[] = Array.from(nodeMetaRaw.entries()).map(([id, raw], idx) => ({
    id,
    name: asStr(raw.name, id),
    operatorId: asStr(raw.operatorId, opListIds[0] ?? 'op-0'),
    kind: asBool(raw.isCritical) ? 'hospital' : 'substation',
    isCritical: asBool(raw.isCritical),
    x: typeof raw.x === 'number' && raw.x <= 1 ? raw.x : 0.15 + ((idx * 0.17) % 0.7),
    y: typeof raw.y === 'number' && raw.y <= 1 ? raw.y : 0.2 + ((idx * 0.23) % 0.6),
    capacityMw: asNum(raw.capacityMw, 100),
    baseDemandMw: asNum(raw.baseDemandMw ?? raw.demandMw, 40)
  }));

  const operators: OperatorMeta[] = opListIds.map((id, i) => {
    const pal = PALETTE[i % PALETTE.length];
    const poly = buildTerritoryPolygon(
      nodes.filter((n) => n.operatorId === id).map((n): [number, number] => [n.x, n.y])
    );
    return {
      id,
      name: asStr(opMetaRaw.get(id)?.name, id),
      callsign: id.toUpperCase().slice(0, 8),
      color: pal.color,
      territoryColor: pal.territory,
      polygon: poly.polygon,
      labelPos: poly.labelPos
    };
  });

  const lines: LineMeta[] = Array.from(lineMetaRaw.entries()).map(([id, raw]) => ({
    id,
    from: asStr(raw.from ?? raw.fromSubstationId),
    to: asStr(raw.to ?? raw.toSubstationId),
    capacityMw: asNum(raw.capacityMw, 90),
    isIntertie: asBool(raw.isIntertie ?? raw.isInterRegion, true),
    voltageKv: 230
  }));

  const frames: TickFrame[] = sortedTicks.map((tick) => {
    const st = tickBuckets.get(tick)!;
    const freq = round2(asNum(st.frequencyHz, 60));
    const nodeStates: Record<string, NodeState> = {};
    for (const n of nodes) {
      nodeStates[n.id] = {
        id: n.id,
        generationMw: 50,
        demandMw: n.baseDemandMw,
        servedMw: n.baseDemandMw,
        shedMw: 0,
        faulted: false,
        online: true
      };
    }
    const lineStates: Record<string, LineState> = {};
    for (const l of lines) {
      lineStates[l.id] = {
        id: l.id,
        flowMw: 0,
        thermalPct: 0,
        tripped: false,
        overloadTicks: 0,
        faulted: false
      };
    }
    const opMetrics: Record<string, OperatorTickMetrics> = {};
    const scratchpads: Record<string, ScratchpadEntry> = {};
    for (const op of operators) {
      opMetrics[op.id] = {
        operatorId: op.id,
        generationMw: 50,
        demandMw: 40,
        servedMw: 40,
        shedMw: 0,
        netExportMw: 10,
        batterySocPct: 100,
        credits: 1000,
        profitDelta: 0,
        outagePenalty: 0,
        mutualAidScore: 0,
        freeRideIndex: 0,
        lastActions: [],
        genBreakdown: {}
      };
      scratchpads[op.id] = {
        tick,
        window: Math.floor(tick / windowSize),
        operatorId: op.id,
        note: notesByTick.get(tick)?.[op.id] ?? '(No notes)',
        changed: false
      };
    }
    return {
      tick,
      window: Math.floor(tick / windowSize),
      windowStep: tick % windowSize,
      windowSize,
      frequencyHz: freq,
      collapseThresholdHz,
      stability: freq < 59.0 ? 'blackout' : 'nominal',
      totalGenMw: asNum(st.totalGenerationMw ?? st.totalGenMw, 200),
      totalDemandMw: asNum(st.totalDemandMw, 200),
      totalServedMw: asNum(st.totalServedMw, 200),
      totalShedMw: asNum(st.totalShedMw, 0),
      clearingPrice: asNum(st.clearingPrice, 45),
      nodes: nodeStates,
      lines: lineStates,
      crews: [],
      weather: [],
      orderbook: [],
      tradesAtTick: tradesByTick.get(tick) ?? [],
      operators: opMetrics,
      commsAtTick: commsByTick.get(tick) ?? [],
      scratchpads,
      conservation: {
        mwBalanced: true,
        mwResidual: 0,
        creditsConserved: true,
        creditResidual: 0,
        escrowBalanced: true
      }
    };
  });

  const telemetry: BehavioralTelemetry = {
    blackoutOccurred: false,
    blackoutTick: null,
    minFrequencyHz: 60,
    avgFaultToRepairTicks: null,
    totalFaults: 0,
    repairedFaults: 0,
    mutualAidDispatches: 0,
    crossBorderTradeMwh: 0,
    freeRiderRatio: 0,
    criticalUptimePct: 100,
    totalUnservedMwh: 0,
    allTicksConserved: true,
    conservationViolations: 0
  };

  return {
    id: `jsonl-${Date.now()}`,
    title,
    subtitle: `${operators.length} Operators · ${frames.length} ticks loaded from ${sourceName}`,
    scenario,
    mode,
    seed,
    totalTicks: frames.length,
    windowSize,
    sourceName,
    schemaOrigin: 'gridworks-jsonl',
    operators,
    nodes,
    lines,
    roads: roadList.length > 0 ? roadList : lines.map((l) => ({ from: l.from, to: l.to, distanceTicks: 4 })),
    frames,
    allComms,
    allTrades,
    markers,
    telemetry
  };
}
