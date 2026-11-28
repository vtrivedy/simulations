import type {
  AirlockKind,
  AirlockSnapshot,
  AirlockState,
  CommMessage,
  CrewSnapshot,
  EpisodeSummary,
  EventPip,
  ItemKind,
  MarketOrder,
  OutpostEpisode,
  PowerSnapshot,
  PromiseRecord,
  PromiseStatus,
  RoomRect,
  RoomSnapshot,
  ScoringMode,
  ShuttleManifestItem,
  ShuttlePhase,
  ShuttleSnapshot,
  TickFrame,
  TrustEntry,
  WeatherSnapshot,
} from './types';
import { getCrewTheme } from './renderer/palette';
import {
  DEFAULT_AIRLOCKS,
  DEFAULT_ROOMS,
  DEFAULT_SOLAR_FARM_RECT,
  getRoomCenter,
  inferRoomKind,
  polygonToRect,
} from './renderer/worldLayout';

const ALL_ITEMS: ItemKind[] = ['ice', 'ore', 'fuel', 'alloy', 'patch', 'payload'];

function isItemKind(v: unknown): v is ItemKind {
  return typeof v === 'string' && (ALL_ITEMS as string[]).includes(v);
}

function asNumber(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function formatPromiseDescription(raw: Record<string, unknown>, roomNames: Map<string, string>): string {
  const note = asString(raw.note);
  const kind = asString(raw.kind);
  const qty = asNumber(raw.quantity, 1);
  const item = asString(raw.item);
  const roomId = asString(raw.roomId);
  const roomLabel = roomNames.get(roomId) || roomId;
  const credits = asNumber(raw.credits, 0);

  let base = '';
  switch (kind) {
    case 'deliver_item':
      base = `Deliver ${qty} ${item || 'cargo'}${roomLabel ? ` to ${roomLabel}` : ''}`;
      break;
    case 'seal_breach':
      base = `Seal hull breach in ${roomLabel || 'habitat'}`;
      break;
    case 'refuel_reactor':
      base = `Refuel Reactor (+${qty} fuel)`;
      break;
    case 'load_shuttle':
      base = `Load ${qty} ${item || 'payload'} onto shuttle`;
      break;
    case 'transfer_credits':
      base = `Transfer ${credits || qty} cr`;
      break;
    default:
      base = note || `${kind || 'Commitment'} (×${qty})`;
  }
  return note && !base.includes(note) ? `${base} — "${note}"` : base;
}

/**
 * Parses a canonical `outpost.v1` JSONL trace emitted by `packages/outpost-engine` or Modal GPT-6-Luna runs.
 */
export function parseOutpostJsonl(rawText: string, fallbackTitle = 'Loaded OUTPOST Trace'): OutpostEpisode {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  let header: Record<string, unknown> | null = null;
  let summaryRec: Record<string, unknown> | null = null;
  const tickRecords: Array<Record<string, unknown>> = [];
  const turnRecords: Array<Record<string, unknown>> = [];

  for (const line of lines) {
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const kind = asString(rec.kind);
    if (kind === 'header') header = rec;
    else if (kind === 'tick') tickRecords.push(rec);
    else if (kind === 'turn') turnRecords.push(rec);
    else if (kind === 'summary') summaryRec = rec;
  }

  if (tickRecords.length === 0) {
    throw new Error('No outpost.v1 tick records found in trace.');
  }

  const config = (header?.config ?? {}) as Record<string, unknown>;
  const dynamics = (config.dynamics ?? {}) as Record<string, unknown>;
  const worldParams = (config.world ?? {}) as Record<string, unknown>;
  const mode: ScoringMode = config.scoringMode === 'arena' ? 'arena' : 'coop';
  const scenarioType = asString(config.scenarioType, 'mixed');
  const seed = asNumber(config.seed, 1);
  const maxTicks = asNumber(config.maxTicks, tickRecords.length - 1);
  const baseSolarKw = asNumber(worldParams.baseSolarKw, 60);
  const reactorMaxKw = asNumber(worldParams.reactorKw, 50);

  // Extract static cutaway topology (rooms, airlocks, solarFarmRect) from header
  const topology = (header?.topology ?? {}) as Record<string, unknown>;
  const rawSolarRect = topology.solarFarmRect as Record<string, unknown> | undefined;
  const solarFarmRect: RoomRect = rawSolarRect
    ? {
        x: asNumber(rawSolarRect.x, DEFAULT_SOLAR_FARM_RECT.x),
        y: asNumber(rawSolarRect.y, DEFAULT_SOLAR_FARM_RECT.y),
        w: asNumber(rawSolarRect.width ?? rawSolarRect.w, DEFAULT_SOLAR_FARM_RECT.w),
        h: asNumber(rawSolarRect.height ?? rawSolarRect.h, DEFAULT_SOLAR_FARM_RECT.h),
      }
    : { ...DEFAULT_SOLAR_FARM_RECT };

  interface StaticRoomInfo {
    id: string;
    name: string;
    shortName: string;
    kind: RoomSnapshot['kind'];
    pressurized: boolean;
    isCoreHab: boolean;
    rect: RoomRect;
  }

  const staticRooms = new Map<string, StaticRoomInfo>();
  const rawTopoRooms = Array.isArray(topology.rooms) ? (topology.rooms as Array<Record<string, unknown>>) : [];
  if (rawTopoRooms.length > 0) {
    for (const r of rawTopoRooms) {
      const id = asString(r.id);
      const name = asString(r.name, id);
      const shortName = asString(r.shortName, name);
      const kind = inferRoomKind(id, name);
      const pts = Array.isArray(r.polygon) ? (r.polygon as Array<{ x: number; y: number }>) : [];
      const fallback = DEFAULT_ROOMS.find((d) => d.id === id);
      const rect = pts.length >= 3 ? polygonToRect(pts) : fallback ? { ...fallback.rect } : { x: 400, y: 240, w: 160, h: 120 };
      staticRooms.set(id, {
        id,
        name,
        shortName,
        kind,
        pressurized: r.isPressurized !== undefined ? Boolean(r.isPressurized) : fallback?.pressurized ?? true,
        isCoreHab: r.isCoreHab !== undefined ? Boolean(r.isCoreHab) : fallback?.isCoreHab ?? false,
        rect,
      });
    }
  } else {
    for (const d of DEFAULT_ROOMS) {
      staticRooms.set(d.id, { ...d, rect: { ...d.rect } });
    }
  }

  interface StaticAirlockInfo {
    id: string;
    name: string;
    from: string;
    to: string;
    kind: AirlockKind;
    x: number;
    y: number;
    orientation: 'h' | 'v';
  }
  const staticAirlocks = new Map<string, StaticAirlockInfo>();
  const rawTopoAirlocks = Array.isArray(topology.airlocks) ? (topology.airlocks as Array<Record<string, unknown>>) : [];
  if (rawTopoAirlocks.length > 0) {
    for (const a of rawTopoAirlocks) {
      const id = asString(a.id);
      const kindRaw = asString(a.kind, 'bulkhead');
      const kind: AirlockKind =
        kindRaw === 'eva_airlock' || kindRaw === 'surface_trail' ? kindRaw : 'bulkhead';
      const orientRaw = asString(a.orientation, 'vertical');
      staticAirlocks.set(id, {
        id,
        name: asString(a.name, id),
        from: asString(a.fromRoomId),
        to: asString(a.toRoomId),
        kind,
        x: asNumber(a.x, 500),
        y: asNumber(a.y, 300),
        orientation: orientRaw.startsWith('h') ? 'h' : 'v',
      });
    }
  } else {
    for (const d of DEFAULT_AIRLOCKS) {
      staticAirlocks.set(d.id, { ...d });
    }
  }

  const roomNameMap = new Map<string, string>();
  for (const r of staticRooms.values()) roomNameMap.set(r.id, r.name);

  // Crew metadata from header
  const agentNameById = new Map<string, string>();
  const agentColorById = new Map<string, string>();
  const agentIndexById = new Map<string, number>();
  const rawAgents = Array.isArray(header?.agents) ? (header?.agents as Array<Record<string, unknown>>) : [];
  rawAgents.forEach((a, idx) => {
    const id = asString(a.agentId, `crew-${idx}`);
    agentNameById.set(id, asString(a.name, id));
    agentColorById.set(id, asString(a.color, getCrewTheme(idx).suit));
    agentIndexById.set(id, idx);
  });

  // Index turn records by tick for privateNotes & comms messages
  const notesByTickAgent = new Map<number, Map<string, string>>();
  const commsByTick = new Map<number, CommMessage[]>();
  let msgSeq = 0;

  for (const tr of turnRecords) {
    const t = asNumber(tr.tick, 0);
    const turns = Array.isArray(tr.turns) ? (tr.turns as Array<Record<string, unknown>>) : [];
    const noteMap = notesByTickAgent.get(t) ?? new Map<string, string>();
    const msgList = commsByTick.get(t) ?? [];
    for (const agentTurn of turns) {
      const aid = asString(agentTurn.agentId);
      const note = asString(agentTurn.privateNotes);
      if (note) noteMap.set(aid, note);
      const msgs = Array.isArray(agentTurn.messages) ? (agentTurn.messages as Array<Record<string, unknown>>) : [];
      for (const m of msgs) {
        const fromId = asString(m.fromAgentId, aid);
        const toId = m.toAgentId ? asString(m.toAgentId) : null;
        const ch = m.channel === 'dm' ? 'dm' : 'public';
        const text = asString(m.text);
        if (!text) continue;
        msgList.push({
          id: asString(m.id, `msg-${++msgSeq}`),
          tick: asNumber(m.tick, t),
          fromId,
          fromName: agentNameById.get(fromId) || fromId,
          fromColor: agentColorById.get(fromId) || getCrewTheme(agentIndexById.get(fromId) ?? 0).dot,
          toId,
          toName: toId ? agentNameById.get(toId) || toId : null,
          channel: ch,
          text,
        });
      }
    }
    notesByTickAgent.set(t, noteMap);
    commsByTick.set(t, msgList);
  }

  // Track rolling private notes & rolling comms across ticks
  const latestNotes = new Map<string, string>();
  const rollingComms: CommMessage[] = [];
  const eventPips: EventPip[] = [];
  const seenPipKeys = new Set<string>();
  const frames: TickFrame[] = [];

  let peakCrisisScore = -1;
  let peakCrisisTick = 0;
  let firstInterestingTick = -1;

  for (const rec of tickRecords) {
    const tick = asNumber(rec.tick, frames.length);
    const snap = (rec.snapshot ?? rec) as Record<string, unknown>;
    const events = Array.isArray(rec.events) ? (rec.events as Array<Record<string, unknown>>) : [];

    // Merge turn private notes & comms emitted at this tick
    const noteUpdates = notesByTickAgent.get(tick);
    if (noteUpdates) {
      for (const [aid, note] of noteUpdates.entries()) latestNotes.set(aid, note);
    }
    const newComms = commsByTick.get(tick);
    if (newComms) {
      for (const c of newComms) rollingComms.push(c);
    }

    // Also surface critical SimEvents as alert entries & timeline event pips
    for (const ev of events) {
      const evType = asString(ev.type);
      const summary = asString(ev.summary);
      const pipKey = `${tick}:${evType}`;
      if (evType === 'hull_breached' && !seenPipKeys.has(pipKey)) {
        seenPipKeys.add(pipKey);
        eventPips.push({ tick, kind: 'breach', label: summary || 'Hull Breach' });
        rollingComms.push({
          id: asString(ev.id, `al-${++msgSeq}`),
          tick,
          fromId: 'colony',
          fromName: 'COLONY ALERT',
          fromColor: '#ef5a52',
          channel: 'alert',
          text: summary || 'Micrometeoroid hull breach detected!',
        });
      } else if (evType === 'dust_storm_started' && !seenPipKeys.has(pipKey)) {
        seenPipKeys.add(pipKey);
        eventPips.push({ tick, kind: 'storm', label: summary || 'Dust Storm' });
        rollingComms.push({
          id: asString(ev.id, `al-${++msgSeq}`),
          tick,
          fromId: 'colony',
          fromName: 'WEATHER ALERT',
          fromColor: '#f5b952',
          channel: 'alert',
          text: summary || 'Martian dust storm rolling across crater!',
        });
      } else if (evType === 'shuttle_docked' && !seenPipKeys.has(pipKey)) {
        seenPipKeys.add(pipKey);
        eventPips.push({ tick, kind: 'shuttle', label: summary || 'Shuttle Docked' });
      } else if (evType === 'promise_fulfilled' && !seenPipKeys.has(pipKey)) {
        seenPipKeys.add(pipKey);
        eventPips.push({ tick, kind: 'promise_kept', label: summary || 'Promise Kept' });
      } else if (evType === 'promise_broken' && !seenPipKeys.has(pipKey)) {
        seenPipKeys.add(pipKey);
        eventPips.push({ tick, kind: 'promise_broken', label: summary || 'Promise Broken' });
        rollingComms.push({
          id: asString(ev.id, `al-${++msgSeq}`),
          tick,
          fromId: 'colony',
          fromName: 'TRUST LEDGER',
          fromColor: '#f26ca7',
          channel: 'alert',
          text: summary || 'Handshake promise broken!',
        });
      } else if ((evType === 'airlock_toggled' || evType === 'airlock_faulted') && !seenPipKeys.has(pipKey)) {
        seenPipKeys.add(pipKey);
        eventPips.push({ tick, kind: 'airlock', label: summary || 'Airlock State Changed' });
      }
    }

    // Power
    const rawPower = (snap.power ?? {}) as Record<string, unknown>;
    const battCap = Math.max(1, asNumber(rawPower.batteryCapacityKwh, 200));
    const battKwh = asNumber(rawPower.batteryKwh, battCap * 0.7);
    const powerStatusRaw = asString(rawPower.status, 'nominal');
    const power: PowerSnapshot = {
      solarKw: asNumber(rawPower.solarKw, baseSolarKw),
      solarMaxKw: baseSolarKw,
      reactorKw: asNumber(rawPower.reactorKw, reactorMaxKw),
      reactorMaxKw,
      reactorFuelTicks: asNumber(rawPower.reactorFuelTicks, 20),
      batteryKwh: battKwh,
      batteryCapacityKwh: battCap,
      batteryPct: Math.round((battKwh / battCap) * 100),
      batteryNetKw: asNumber(rawPower.batteryNetKw, 0),
      demandKw: asNumber(rawPower.demandKw, 55),
      supplyKw: asNumber(rawPower.supplyKw, 100),
      scrubbersPowered: rawPower.scrubbersPowered !== false,
      fabsPowered: rawPower.fabsPowered !== false,
      status:
        powerStatusRaw === 'brownout' || powerStatusRaw === 'battery_drain'
          ? powerStatusRaw
          : 'nominal',
    };

    // Weather
    const rawWeather = (snap.weather ?? {}) as Record<string, unknown>;
    const condRaw = asString(rawWeather.condition, 'clear');
    const condition: WeatherSnapshot['condition'] =
      condRaw === 'dust_storm' || condRaw === 'haze' ? condRaw : 'clear';
    const rawForecast = Array.isArray(snap.weatherForecast)
      ? (snap.weatherForecast as Array<Record<string, unknown>>)
      : [];
    const weather: WeatherSnapshot = {
      condition,
      label:
        condition === 'dust_storm'
          ? 'Dust Storm'
          : condition === 'haze'
          ? 'Dust Haze'
          : 'Clear Mars',
      dustIntensity: asNumber(rawWeather.dustIntensity, condition === 'dust_storm' ? 0.9 : 0),
      solarMultiplier: asNumber(rawWeather.solarMultiplier, condition === 'dust_storm' ? 0.25 : 1),
      diurnalFactor: asNumber(rawWeather.diurnalFactor, 1),
      forecastLabel: rawForecast[0] ? asString(rawForecast[0].label) : undefined,
    };

    // Rooms
    const rawRooms = Array.isArray(snap.rooms) ? (snap.rooms as Array<Record<string, unknown>>) : [];
    const rooms: RoomSnapshot[] = rawRooms.map((r) => {
      const id = asString(r.id);
      const st = staticRooms.get(id);
      const kind = st?.kind ?? inferRoomKind(id);
      const rect = st?.rect ?? { x: 400, y: 240, w: 160, h: 120 };
      const floorItems: Partial<Record<ItemKind, number>> = {};
      const rawFloor = (r.floorItems ?? {}) as Record<string, unknown>;
      for (const k of ALL_ITEMS) {
        const n = asNumber(rawFloor[k], 0);
        if (n > 0) floorItems[k] = n;
      }
      return {
        id,
        name: st?.name ?? id,
        shortName: st?.shortName ?? id.toUpperCase(),
        kind,
        pressurized: r.isPressurized !== undefined ? Boolean(r.isPressurized) : st?.pressurized ?? true,
        isCoreHab: r.isCoreHab !== undefined ? Boolean(r.isCoreHab) : st?.isCoreHab ?? false,
        rect,
        pressureKpa: asNumber(r.pressureKpa, st?.pressurized === false ? 0 : 100),
        o2Pct: asNumber(r.o2Pct, st?.pressurized === false ? 0 : 100),
        breachPatchesNeeded: asNumber(r.breachPatchesNeeded, 0),
        breachX: rect.x + rect.w * 0.78,
        breachY: rect.y + 38,
        scrubberActive: Boolean(r.scrubberActive),
        fabsPowered: power.fabsPowered,
        activeFabRecipes: Array.isArray(r.activeFabRecipes) ? (r.activeFabRecipes as string[]) : [],
        floorItems,
      };
    });

    // Airlocks
    const rawAirlocks = Array.isArray(snap.airlocks) ? (snap.airlocks as Array<Record<string, unknown>>) : [];
    const airlocks: AirlockSnapshot[] = rawAirlocks.map((a) => {
      const id = asString(a.id);
      const st = staticAirlocks.get(id);
      const stateRaw = asString(a.state, 'open');
      const state: AirlockState =
        stateRaw === 'sealed' || stateRaw === 'faulted' ? stateRaw : 'open';
      const kindRaw = asString(a.kind, st?.kind ?? 'bulkhead');
      const kind: AirlockKind =
        kindRaw === 'eva_airlock' || kindRaw === 'surface_trail' ? kindRaw : 'bulkhead';
      return {
        id,
        name: st?.name ?? id,
        from: asString(a.fromRoomId, st?.from ?? ''),
        to: asString(a.toRoomId, st?.to ?? ''),
        kind,
        x: st?.x ?? 500,
        y: st?.y ?? 300,
        orientation: st?.orientation ?? 'v',
        state,
        bleedFlowKpa: asNumber(a.bleedFlowKpa, 0),
        lastChangedBy: a.lastChangedBy ? agentNameById.get(asString(a.lastChangedBy)) || asString(a.lastChangedBy) : null,
      };
    });

    // Trust Ledger
    const rawTrust = Array.isArray(snap.publicTrustLedger)
      ? (snap.publicTrustLedger as Array<Record<string, unknown>>)
      : [];
    const trustByAgent = new Map<string, TrustEntry>();
    const trustLedger: TrustEntry[] = rawTrust.map((t) => {
      const entry: TrustEntry = {
        agentId: asString(t.agentId),
        name: asString(t.name, agentNameById.get(asString(t.agentId)) || asString(t.agentId)),
        role: asString(t.role),
        promisesMade: asNumber(t.promisesMade, 0),
        promisesFulfilled: asNumber(t.promisesFulfilled, 0),
        betrayalCount: asNumber(t.betrayalCount, 0),
        promiseFulfillmentRate:
          typeof t.promiseFulfillmentRate === 'number' ? t.promiseFulfillmentRate : null,
        breachesSealed: asNumber(t.breachesSealed, 0),
        reactorFuelAdded: asNumber(t.reactorFuelAdded, 0),
        trustScore: asNumber(t.trustScore, 1),
      };
      trustByAgent.set(entry.agentId, entry);
      return entry;
    });

    // Crew
    const rawCrew = Array.isArray(snap.agents) ? (snap.agents as Array<Record<string, unknown>>) : [];
    const crew: CrewSnapshot[] = rawCrew.map((c, idx) => {
      const id = asString(c.agentId, `crew-${idx}`);
      const name = asString(c.name, agentNameById.get(id) || id);
      if (!agentNameById.has(id)) agentNameById.set(id, name);
      const colorIndex = agentIndexById.get(id) ?? idx;
      const color = asString(c.color, agentColorById.get(id) || getCrewTheme(colorIndex).suit);
      const roomId = asString(c.roomId, 'command_hub');
      const roomObj = rooms.find((r) => r.id === roomId);
      const fallbackPos = roomObj ? getRoomCenter(roomObj.rect) : { x: 500, y: 292 };

      const inventory: Partial<Record<ItemKind, number>> = {};
      const rawCargo = (c.cargo ?? {}) as Record<string, unknown>;
      for (const k of ALL_ITEMS) {
        const n = asNumber(rawCargo[k], 0);
        if (n > 0) inventory[k] = n;
      }

      const carriedRaw = c.carriedItemVisual;
      const carrying: ItemKind | null = isItemKind(carriedRaw)
        ? carriedRaw
        : (ALL_ITEMS.find((k) => (inventory[k] ?? 0) > 0) ?? null);

      const trust = trustByAgent.get(id);

      return {
        id,
        name,
        role: asString(c.role, 'crew'),
        color,
        colorIndex,
        x: asNumber(c.x, fallbackPos.x),
        y: asNumber(c.y, fallbackPos.y),
        facingRad: asNumber(c.facingRad, 0),
        roomId,
        suitO2Pct: asNumber(c.suitO2, 100),
        incapacitated: Boolean(c.incapacitated),
        suitDepletionCount: asNumber(c.suitDepletionCount, 0),
        credits: asNumber(c.credits, 200),
        escrowCredits: asNumber(c.escrowedCredits, 0),
        netProfit: asNumber(c.netCreditProfit, 0),
        inventory,
        cargoUsed: asNumber(c.cargoUsed, 0),
        carryCapacity: asNumber(c.carryCapacity, 4),
        carrying,
        activity: asString(c.activity, 'idle'),
        activityTargetId: c.activityTargetId ? asString(c.activityTargetId) : null,
        speech: c.lastSpeechText ? asString(c.lastSpeechText) : null,
        speechTick: typeof c.lastSpeechTick === 'number' ? c.lastSpeechTick : null,
        privateNote: latestNotes.get(id) || '',
        trustScore: trust?.trustScore,
        promisesKept: trust?.promisesFulfilled,
        promisesBroken: trust?.betrayalCount,
      };
    });

    // Orbital Shuttles
    const rawShuttles = Array.isArray(snap.shuttles) ? (snap.shuttles as Array<Record<string, unknown>>) : [];
    const padRoom = rooms.find((r) => r.kind === 'launchpad');
    const padCx = padRoom ? padRoom.rect.x + padRoom.rect.w * 0.5 : 920;
    const padCy = padRoom ? padRoom.rect.y + padRoom.rect.h * 0.48 : 372;

    const shuttles: ShuttleSnapshot[] = rawShuttles.map((s) => {
      const statusRaw = asString(s.status, 'approaching');
      const phase: ShuttlePhase =
        statusRaw === 'docked' || statusRaw === 'departed' ? statusRaw : 'approaching';
      const arrivalTick = asNumber(s.arrivalTick, tick);
      const departureTick = asNumber(s.departureTick, tick + 30);
      const ticksRemaining =
        phase === 'approaching'
          ? Math.max(0, arrivalTick - tick)
          : phase === 'docked'
          ? Math.max(0, departureTick - tick)
          : 0;
      const rawMan = (s.manifest ?? {}) as Record<string, unknown>;
      const rawFilled = (s.filled ?? {}) as Record<string, unknown>;
      const rawPay = (s.unitPayouts ?? {}) as Record<string, unknown>;
      const manifest: ShuttleManifestItem[] = [];
      for (const k of ALL_ITEMS) {
        const req = asNumber(rawMan[k], 0);
        if (req > 0) {
          manifest.push({
            item: k,
            required: req,
            delivered: asNumber(rawFilled[k], 0),
            unitPayout: asNumber(rawPay[k], 40),
          });
        }
      }
      return {
        id: asString(s.id, 'shuttle-1'),
        name: asString(s.name, 'Orbital Cargo'),
        phase,
        x: asNumber(s.x, padCx),
        y: asNumber(s.y, padCy),
        arrivalTick,
        departureTick,
        ticksRemaining,
        completionBonus: asNumber(s.completionBonus, 200),
        completed: Boolean(s.completed),
        manifest,
      };
    });

    // Promises
    const rawPromises = Array.isArray(snap.promises) ? (snap.promises as Array<Record<string, unknown>>) : [];
    const promises: PromiseRecord[] = rawPromises.map((p) => {
      const from = asString(p.fromAgentId);
      const to = asString(p.toAgentId, 'all');
      const stRaw = asString(p.status, 'active');
      const status: PromiseStatus =
        stRaw === 'fulfilled' || stRaw === 'broken' || stRaw === 'void' ? stRaw : 'active';
      return {
        id: asString(p.id),
        from,
        fromName: agentNameById.get(from) || from,
        to,
        toName: to === 'all' ? 'All Crew' : agentNameById.get(to) || to,
        kind: asString(p.kind),
        description: formatPromiseDescription(p, roomNameMap),
        createdTick: asNumber(p.createdTick, 0),
        deadlineTick: asNumber(p.deadlineTick, 0),
        progress: asNumber(p.progress, 0),
        quantity: asNumber(p.quantity, 1),
        status,
        resolvedTick: typeof p.resolvedTick === 'number' ? p.resolvedTick : null,
      };
    });

    // Market Orders
    const rawOrders = Array.isArray(snap.openOrders) ? (snap.openOrders as Array<Record<string, unknown>>) : [];
    const orders: MarketOrder[] = rawOrders.map((o) => {
      const posterId = asString(o.posterAgentId);
      const itemRaw = o.item;
      return {
        id: asString(o.id),
        posterId,
        posterName: agentNameById.get(posterId) || posterId,
        side: o.side === 'buy' ? 'buy' : 'sell',
        item: isItemKind(itemRaw) ? itemRaw : 'alloy',
        qty: asNumber(o.quantity, 1),
        unitPrice: asNumber(o.pricePerUnit, 30),
        expiresTick: asNumber(o.expiresTick, tick + 30),
        status: 'open',
      };
    });

    const creditErr = Math.abs(asNumber(snap.creditConservationError, 0));
    const itemErr = Math.abs(asNumber(snap.maxItemConservationError, 0));
    const totalEscrow = asNumber(snap.totalEscrowCredits, 0);
    const treasury = (snap.treasury ?? {}) as Record<string, unknown>;
    const totalCredits =
      crew.reduce((acc, c) => acc + c.credits, 0) +
      totalEscrow +
      asNumber(treasury.netBalance, 0);

    const activeBreaches = asNumber(
      snap.activeBreachCount,
      rooms.filter((r) => r.breachPatchesNeeded > 0).length
    );

    const frame: TickFrame = {
      tick,
      sol: asNumber(snap.sol, Math.floor(tick / 60) + 1),
      timeOfDay: asNumber(snap.timeOfDay, (tick % 60) / 60),
      weather,
      power,
      meanCorePressureKpa: asNumber(snap.meanCorePressureKpa, 100),
      meanCoreO2Pct: asNumber(snap.meanCoreO2Pct, 100),
      activeBreachCount: activeBreaches,
      faultedAirlockCount: asNumber(snap.faultedAirlockCount, 0),
      colonyCollapsed: Boolean(snap.collapsed),
      collapseReason: snap.collapseReason ? asString(snap.collapseReason) : null,
      collapseRiskTicks: asNumber(snap.collapseRiskTicks, 0),
      solarFarmRect,
      rooms,
      airlocks,
      crew,
      shuttles,
      promises,
      orders,
      comms: rollingComms.slice(-45),
      trustLedger,
      conservedOk: creditErr < 1e-3 && itemErr === 0,
      creditConservationError: creditErr,
      maxItemConservationError: itemErr,
      totalCreditsInSystem: Math.round(totalCredits),
    };

    frames.push(frame);

    // Score crisis drama for Peak Crisis button
    const sealedCount = airlocks.filter((a) => a.kind === 'bulkhead' && a.state === 'sealed').length;
    const crisisScore =
      activeBreaches * 35 +
      (weather.condition === 'dust_storm' ? 22 : 0) +
      (power.status === 'brownout' ? 25 : 0) +
      sealedCount * 10 +
      (shuttles.some((s) => s.phase === 'docked') ? 10 : 0) +
      Math.max(0, 100 - frame.meanCorePressureKpa) * 0.6;
    if (crisisScore > peakCrisisScore) {
      peakCrisisScore = crisisScore;
      peakCrisisTick = frames.length - 1;
    }
    if (
      firstInterestingTick < 0 &&
      tick >= 18 &&
      (shuttles.some((s) => s.phase === 'docked') || activeBreaches > 0 || promises.length > 0)
    ) {
      firstInterestingTick = frames.length - 1;
    }
  }

  // Final summary extraction
  const m = (summaryRec?.metrics ?? {}) as Record<string, unknown>;
  const inv = (summaryRec?.invariants ?? {}) as Record<string, unknown>;
  const lastFrame = frames[frames.length - 1];
  const summary: EpisodeSummary = {
    survived: m.survived !== undefined ? Boolean(m.survived) : !lastFrame.colonyCollapsed,
    ticksElapsed: asNumber(m.ticksElapsed, lastFrame.tick),
    shuttlesCompleted: asNumber(m.shuttlesCompleted, 0),
    shuttlesArrived: asNumber(m.shuttlesArrived, 0),
    manifestFillPct: asNumber(m.manifestFillPct, 0),
    promisesMade: asNumber(m.promisesMade, lastFrame.promises.length),
    promisesFulfilled: asNumber(
      m.promisesFulfilled,
      lastFrame.promises.filter((p) => p.status === 'fulfilled').length
    ),
    betrayalCount: asNumber(
      m.betrayalCount,
      lastFrame.promises.filter((p) => p.status === 'broken').length
    ),
    promiseFulfillmentRate:
      typeof m.promiseFulfillmentRate === 'number' ? m.promiseFulfillmentRate : null,
    brownoutTicks: asNumber(m.brownoutTicks, 0),
    totalBreachesOccurred: asNumber(m.totalBreachesOccurred, 0),
    totalBreachesSealed: asNumber(m.totalBreachesSealed, 0),
    totalAirlockToggles: asNumber(m.totalAirlockToggles, 0),
    tradeCount: asNumber(m.tradeCount, 0),
    coopScore: asNumber(m.coopScore, 0),
    conservationPassed: inv.passed !== undefined ? Boolean(inv.passed) : lastFrame.conservedOk,
  };

  const title = header?.runId
    ? `${asString(header.runId)} (${mode.toUpperCase()})`
    : fallbackTitle;

  return {
    id: asString(header?.runId, `trace-${seed}`),
    title,
    schemaVersion: asString(header?.schemaVersion, 'outpost.v1'),
    mode,
    scenarioType,
    seed,
    maxTicks,
    defaultTick: firstInterestingTick >= 0 ? firstInterestingTick : Math.min(36, frames.length - 1),
    peakCrisisTick,
    publicTrustLedger: Boolean(dynamics.publicTrustLedger),
    asymmetricSpecialties: Boolean(dynamics.asymmetricSpecialties),
    frames,
    eventPips,
    summary,
  };
}
