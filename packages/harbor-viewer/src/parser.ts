import {
  CaptainSpecialty,
  CaptainState,
  CommMessage,
  FrameMetrics,
  GoodKind,
  HarborMode,
  HarborTickFrame,
  HarborTrace,
  ManifestItem,
  MarketOrder,
  MerchantShip,
  ResourceCommons,
  SeawallSegment,
  TimelineEvent,
  TraceTopology,
  WeatherPhase,
  WeatherState,
  WorldCallout
} from './types';
import { CAPTAIN_COLORS } from './renderer/palette';

function resolveSpecialty(rawSpecialty: unknown, homeDistrictId?: string): CaptainSpecialty {
  const key = String(rawSpecialty ?? homeDistrictId ?? '').toLowerCase();
  if (key.includes('lumber') || key.includes('pine') || key.includes('forest')) {
    return { id: 'lumberjack', label: 'Lumberjack', icon: '🌲', bonusText: '2× Logs' };
  }
  if (key.includes('fish') || key.includes('shoal')) {
    return { id: 'fisher', label: 'Fisher', icon: '🐟', bonusText: '2× Fish' };
  }
  if (key.includes('mason') || key.includes('quarry') || key.includes('stone')) {
    return { id: 'mason', label: 'Mason', icon: '⛏', bonusText: '2× Stone' };
  }
  if (key.includes('craft') || key.includes('dock') || key.includes('mill')) {
    return { id: 'craftsman', label: 'Craftsman', icon: '⚒', bonusText: '2× Craft' };
  }
  return { id: 'shipwright', label: 'Shipwright', icon: '⛵', bonusText: '+25% Ship' };
}

function mapWeatherPhase(cond: string): WeatherPhase {
  if (cond === 'storm_surge') return 'storm_surge';
  if (cond === 'gale' || cond === 'squall') return 'squall';
  if (cond === 'breeze') return 'breeze';
  return 'clear';
}

function mapCaptainAction(activity: string): CaptainState['action'] {
  switch (activity) {
    case 'moving':
      return 'move';
    case 'harvesting':
      return 'harvest';
    case 'crafting':
      return 'craft';
    case 'repairing':
      return 'repair';
    case 'loading':
      return 'load';
    default:
      return 'idle';
  }
}

function formatActionLabel(activity: string, carried: string | null): string {
  switch (activity) {
    case 'moving':
      return carried ? `Hauling ${carried}` : 'Walking';
    case 'harvesting':
      return 'Harvesting';
    case 'crafting':
      return 'Crafting';
    case 'repairing':
      return 'Repairing Wall';
    case 'loading':
      return 'Loading Ship';
    default:
      return 'On Deck';
  }
}

function estimateSeawallAngle(x: number, y: number): number {
  // Orient outer eastern ramparts naturally along the harbor breakwater curve
  if (y < 230) return x > 740 ? 0.52 : 0.36;
  if (y < 345) return 1.18;
  if (y > 465) return x > 820 ? 2.12 : 2.65;
  return 1.57;
}

/**
 * Parses a canonical `harbor.v1` JSONL trace emitted by `@harbor-engine` or `@harbor-harness`.
 */
export function parseHarborJsonl(rawText: string, sourceName = 'Uploaded Trace'): HarborTrace {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    throw new Error('Trace file is empty.');
  }

  let header: any = null;
  let summary: any = null;
  const turnRecords: any[] = [];
  const tickRecords: any[] = [];

  for (let i = 0; i < lines.length; i++) {
    let rec: any;
    try {
      rec = JSON.parse(lines[i]);
    } catch (err) {
      throw new Error(`Invalid JSON on line ${i + 1}: ${(err as Error).message}`);
    }
    if (rec.kind === 'header') header = rec;
    else if (rec.kind === 'turn') turnRecords.push(rec);
    else if (rec.kind === 'tick') tickRecords.push(rec);
    else if (rec.kind === 'summary') summary = rec;
  }

  if (tickRecords.length === 0) {
    throw new Error('No `tick` snapshot records found in JSONL trace.');
  }

  const schemaVersion = header?.schemaVersion ?? 'harbor.v1';
  const mode: HarborMode = header?.config?.scoringMode === 'arena' ? 'arena' : 'coop';
  const seed: number = header?.config?.seed ?? 0;
  const maxTicks: number =
    header?.config?.maxTicks ?? tickRecords[tickRecords.length - 1]?.tick ?? 180;
  const windowTicks: number = header?.config?.windowTicks ?? 15;
  const dynamics = header?.config?.dynamics ?? {};
  const asymmetricSpecialties = Boolean(dynamics.asymmetricSpecialties);
  const hardcoreStress =
    Number(dynamics.stormIntensity ?? 1) >= 1.25 ||
    Number(dynamics.spoilageRateScale ?? 1) >= 1.25 ||
    header?.config?.scenarioType === 'hardcore';

  const topology: TraceTopology | undefined = header?.topology
    ? {
        width: header.topology.width ?? 1000,
        height: header.topology.height ?? 600,
        districts: (header.topology.districts ?? []).map((d: any) => ({
          id: d.id,
          name: d.name,
          center: d.center ?? { x: 500, y: 300 },
          polygon: Array.isArray(d.polygon) ? d.polygon : []
        })),
        nodes: (header.topology.nodes ?? []).map((n: any) => ({
          id: n.id,
          districtId: n.districtId,
          name: n.name,
          kind: n.kind,
          x: n.x,
          y: n.y
        })),
        edges: (header.topology.edges ?? []).map((e: any) => ({
          id: e.id,
          fromNodeId: e.fromNodeId,
          toNodeId: e.toNodeId,
          kind: e.kind ?? 'path'
        }))
      }
    : undefined;

  // Build captain metadata lookup
  const agentMetaMap = new Map<
    string,
    { name: string; color: string; hatColor: string; role: string; specialty: CaptainSpecialty | null }
  >();
  (header?.agents ?? []).forEach((a: any, idx: number) => {
    const fallback = CAPTAIN_COLORS[idx % CAPTAIN_COLORS.length];
    const spec =
      asymmetricSpecialties || a.specialty
        ? resolveSpecialty(a.specialty, a.homeDistrictId)
        : null;
    agentMetaMap.set(a.agentId, {
      name: a.name ?? a.agentId,
      color: a.color ?? fallback.coat,
      hatColor: fallback.hat,
      role: a.policyName ?? a.homeDistrictId ?? 'Captain',
      specialty: spec
    });
  });

  // Collect comms and privateNotes evolution across turns
  const allComms: CommMessage[] = [];
  const notesByTick = new Map<number, Map<string, string>>();
  const dmSpeechByAgentTick = new Map<string, { tick: number; text: string; to: string }>();

  turnRecords.sort((a, b) => (a.tick ?? 0) - (b.tick ?? 0));
  for (const tr of turnRecords) {
    const tTick: number = tr.tick ?? 0;
    const noteMap = new Map<string, string>();
    for (const agentTurn of tr.turns ?? []) {
      if (typeof agentTurn.privateNotes === 'string' && agentTurn.privateNotes.trim().length > 0) {
        noteMap.set(agentTurn.agentId, agentTurn.privateNotes.trim());
      }
      for (const msg of agentTurn.messages ?? []) {
        const comm: CommMessage = {
          tick: msg.tick ?? tTick,
          from: msg.fromAgentId ?? agentTurn.agentId,
          to: msg.channel === 'dm' && msg.toAgentId ? msg.toAgentId : 'all',
          channel: msg.channel === 'dm' ? 'dm' : 'radio',
          text: msg.text ?? ''
        };
        allComms.push(comm);
        if (comm.channel === 'dm') {
          dmSpeechByAgentTick.set(comm.from, { tick: comm.tick, text: comm.text, to: comm.to });
        }
      }
    }
    notesByTick.set(tTick, noteMap);
  }
  allComms.sort((a, b) => a.tick - b.tick);

  // Build tick frames
  tickRecords.sort((a, b) => (a.tick ?? 0) - (b.tick ?? 0));
  const frames: HarborTickFrame[] = [];
  const events: TimelineEvent[] = [];
  const rollingCallouts: WorldCallout[] = [];
  const latestNotes = new Map<string, string>();
  let cumulativeSpoiled = 0;
  let cumulativeTrades = 0;
  let cumulativeShipsCompleted = 0;
  const completedShipIds = new Set<string>();

  const pierNodes = (topology?.nodes ?? []).filter((n) => n.kind === 'pier');

  let bestPeakScore = -1;
  let peakTick = Math.min(45, tickRecords[tickRecords.length - 1]?.tick ?? 0);

  for (const rec of tickRecords) {
    const tick: number = rec.tick ?? rec.snapshot?.tick ?? 0;
    const snap = rec.snapshot ?? {};
    const simEvents: any[] = Array.isArray(rec.events) ? rec.events : [];

    // Apply latest turn private notes at/before this tick
    const turnNoteMap = notesByTick.get(tick);
    if (turnNoteMap) {
      for (const [aid, note] of turnNoteMap.entries()) {
        latestNotes.set(aid, note);
      }
    }

    // Weather
    const wSnap = snap.weather ?? {};
    const phase = mapWeatherPhase(wSnap.condition ?? 'calm');
    const rawIntensity = typeof wSnap.intensity === 'number' ? wSnap.intensity : 0;
    const stormIntensity = Math.max(
      0,
      Math.min(
        1,
        phase === 'storm_surge'
          ? Math.max(0.75, rawIntensity / 1.2)
          : phase === 'squall'
          ? Math.max(0.42, rawIntensity / 1.3)
          : phase === 'breeze'
          ? 0.16
          : 0.02
      )
    );
    const forecastItem = (snap.weatherForecast ?? [])[0];
    const forecastText =
      phase === 'storm_surge'
        ? 'Storm Surge!'
        : phase === 'squall'
        ? 'Coastal Gale'
        : forecastItem
        ? `Surge ~T${forecastItem.estimatedStartTick}`
        : phase === 'breeze'
        ? 'Fresh Breeze'
        : 'Calm Tide';

    const weather: WeatherState = {
      phase,
      stormIntensity,
      windSpeed: Math.round(6 + stormIntensity * 38),
      windAngle: 2.8,
      forecastText,
      flooded: Boolean(snap.flooded)
    };

    // Resource commons
    const commons: ResourceCommons[] = (snap.resourceNodes ?? []).map((rn: any) => ({
      id: rn.id,
      name: rn.name ?? rn.id,
      kind: rn.kind === 'fishery' ? 'fishery' : rn.kind === 'quarry' ? 'quarry' : 'forest',
      x: rn.x ?? 220,
      y: rn.y ?? 200,
      stock: Number(rn.stock ?? 0),
      capacity: Math.max(1, Number(rn.capacity ?? 48)),
      tippingPoint: Number(rn.tippingPointRatio ?? 0.2),
      collapsed: Boolean(rn.collapsed),
      regrowthPerTick: Number(rn.baseRegrowthRate ?? 0.05)
    }));

    // Seawall segments
    const seawall: SeawallSegment[] = (snap.seawallSegments ?? []).map((seg: any, idx: number) => ({
      id: seg.id,
      name: seg.name ?? `Seawall ${idx + 1}`,
      index: idx,
      x: seg.x ?? 760,
      y: seg.y ?? 220 + idx * 110,
      angle: estimateSeawallAngle(seg.x ?? 760, seg.y ?? 300),
      health: Number(seg.integrity ?? 100),
      maxHealth: Math.max(1, Number(seg.maxIntegrity ?? 100)),
      repairingBy:
        Number(seg.repairedThisTick ?? 0) > 0
          ? ['crew']
          : (snap.agents ?? [])
              .filter((a: any) => a.activity === 'repairing' && a.activityTargetId === seg.id)
              .map((a: any) => a.agentId),
      underStress: Number(seg.erodingThisTick ?? 0) > 0
    }));

    // Merchant ships
    const ships: MerchantShip[] = (snap.ships ?? [])
      .filter((sh: any) => sh.status !== 'departed' || tick - (sh.departureTick ?? 0) <= 6)
      .map((sh: any, idx: number) => {
        const manifestObj = sh.manifest ?? {};
        const filledObj = sh.filled ?? {};
        const manifest: ManifestItem[] = Object.keys(manifestObj)
          .filter((k) => Number(manifestObj[k]) > 0)
          .map((g) => ({
            good: g as GoodKind,
            needed: Number(manifestObj[g] ?? 0),
            delivered: Number(filledObj[g] ?? 0)
          }));
        const pierIdx = Math.max(
          0,
          pierNodes.findIndex((p) => p.id === sh.berthNodeId)
        );
        const state: MerchantShip['state'] = sh.completed
          ? 'completed'
          : sh.status === 'approaching'
          ? 'arriving'
          : sh.status === 'departed'
          ? 'departing'
          : 'docked';
        if (sh.completed && !completedShipIds.has(sh.id)) {
          completedShipIds.add(sh.id);
          cumulativeShipsCompleted++;
        }
        return {
          id: sh.id,
          name: sh.name ?? sh.id,
          pierIndex: pierIdx >= 0 ? pierIdx : idx % 3,
          x: Number(sh.x ?? 870),
          y: Number(sh.y ?? 220 + idx * 140),
          heading: state === 'departing' ? 0 : Math.PI,
          state,
          arrivalTick: Number(sh.arrivalTick ?? tick),
          departTick: Number(sh.departureTick ?? tick + 30),
          payout: Number(sh.completionBonus ?? 140),
          manifest
        };
      });

    // Captains
    const captains: CaptainState[] = (snap.agents ?? []).map((a: any, idx: number) => {
      const meta = agentMetaMap.get(a.agentId) ?? {
        name: a.name ?? a.agentId,
        color: a.color ?? CAPTAIN_COLORS[idx % CAPTAIN_COLORS.length].coat,
        hatColor: CAPTAIN_COLORS[idx % CAPTAIN_COLORS.length].hat,
        role: a.homeDistrictId ?? 'Captain',
        specialty:
          asymmetricSpecialties || a.specialty
            ? resolveSpecialty(a.specialty, a.homeDistrictId)
            : null
      };

      let speech: CaptainState['speech'] = null;
      if (a.lastRadioText && typeof a.lastRadioTick === 'number' && tick - a.lastRadioTick <= 10) {
        speech = {
          text: a.lastRadioText,
          channel: 'radio',
          tick: a.lastRadioTick
        };
      } else {
        const recentDm = allComms
          .filter((c) => c.from === a.agentId && c.tick <= tick && tick - c.tick <= 8)
          .slice(-1)[0];
        if (recentDm) {
          speech = {
            text: recentDm.text,
            channel: recentDm.channel,
            to: recentDm.to === 'all' ? undefined : recentDm.to,
            tick: recentDm.tick
          };
        }
      }

      const segTot = Math.max(1, Number(a.segmentTotalTicks ?? 1));
      const segProg = Number(a.segmentProgressTicks ?? 0);
      const actionProgress =
        a.activity === 'idle' || a.activity === 'moving'
          ? 0
          : Math.max(0.15, Math.min(1, ((tick % 4) + 1) / 4 || segProg / segTot));

      return {
        id: a.agentId,
        name: meta.name,
        role: meta.role,
        specialty: a.specialty
          ? resolveSpecialty(a.specialty, a.homeDistrictId)
          : meta.specialty,
        color: a.color ?? meta.color,
        hatColor: meta.hatColor,
        x: Number(a.x ?? 485),
        y: Number(a.y ?? 320),
        facing: Number(a.facingRad ?? 0),
        moving: a.activity === 'moving',
        zone: a.districtId ?? 'dockyard',
        action: mapCaptainAction(a.activity ?? 'idle'),
        actionLabel: formatActionLabel(a.activity ?? 'idle', a.carriedGoodVisual ?? null),
        actionProgress,
        carriedGood: (a.carriedGoodVisual ?? null) as GoodKind | null,
        inventory: { ...(a.cargo ?? {}) },
        coins: Math.round(Number(a.coins ?? 0)),
        escrowCoins: Math.round(Number(a.escrowedCoins ?? 0)),
        score: Math.round(Number(a.netCoinProfit ?? 0)),
        reputation: 0.75,
        privateNotes: latestNotes.get(a.agentId) ?? 'Monitoring harbor operations and tide forecasts.',
        speech
      };
    });

    // Attach public reputation scores if present
    if (Array.isArray(snap.publicReputation)) {
      for (const rep of snap.publicReputation) {
        const cap = captains.find((c) => c.id === rep.agentId);
        if (cap && typeof rep.stewardshipScore === 'number') {
          cap.reputation = rep.stewardshipScore;
        }
      }
    }

    // Market orders
    const marketOrders: MarketOrder[] = (snap.openOrders ?? []).map((o: any) => ({
      id: o.id,
      agentId: o.posterAgentId,
      side: o.side === 'buy' ? 'buy' : 'sell',
      good: o.good,
      qty: Number(o.quantity ?? 1),
      unitPrice: Number(o.pricePerUnit ?? 10),
      status: o.status ?? 'open'
    }));

    // Process SimEvents into timeline pips & rising world callouts
    for (const ev of simEvents) {
      const cap = ev.agentId ? captains.find((c) => c.id === ev.agentId) : undefined;
      const ship = ev.shipId ? ships.find((s) => s.id === ev.shipId) : undefined;
      const seg = ev.segmentId ? seawall.find((s) => s.id === ev.segmentId) : undefined;
      const cx = cap?.x ?? ship?.x ?? seg?.x ?? 500;
      const cy = cap?.y ?? ship?.y ?? seg?.y ?? 300;

      if (ev.type === 'storm_started') {
        events.push({ tick, kind: 'storm', label: ev.summary || 'Storm surge arrived' });
        rollingCallouts.push({ tick, x: 740, y: 180, text: '⛈ STORM SURGE!', tone: 'storm' });
      } else if (ev.type === 'harbor_flooded') {
        events.push({ tick, kind: 'flood', label: ev.summary || 'Harbor flooded!' });
        rollingCallouts.push({ tick, x: 720, y: 310, text: '🌊 HARBOR FLOODED!', tone: 'storm' });
      } else if (ev.type === 'ecology_collapsed' || ev.type === 'ecology_warning') {
        events.push({ tick, kind: 'ecology', label: ev.summary || 'Ecology collapse warning' });
        rollingCallouts.push({ tick, x: cx, y: cy, text: '⚠ ECOLOGY COLLAPSE', tone: 'warn' });
      } else if (ev.type === 'ship_docked') {
        events.push({ tick, kind: 'ship', label: ev.summary || 'Merchant ship docked' });
      } else if (ev.type === 'ship_completed') {
        events.push({ tick, kind: 'ship', label: ev.summary || 'Ship manifest completed!' });
        rollingCallouts.push({ tick, x: cx, y: cy, text: '★ SHIP COMPLETE!', tone: 'coin' });
      } else if (ev.type === 'trade_executed') {
        cumulativeTrades++;
        if (cumulativeTrades <= 20) {
          events.push({ tick, kind: 'trade', label: ev.summary || 'Market trade executed' });
        }
        rollingCallouts.push({ tick, x: 495, y: 318, text: '🤝 TRADE', tone: 'coin' });
      } else if (ev.type === 'seawall_repaired') {
        const recentSame = rollingCallouts.some(
          (rc) => rc.text === '🧱 WALL REPAIRED' && tick - rc.tick <= 3 && Math.hypot(rc.x - cx, rc.y - cy) < 55
        );
        if (!recentSame) {
          rollingCallouts.push({ tick, x: cx, y: cy, text: '🧱 WALL REPAIRED', tone: 'repair' });
        }
      } else if (ev.type === 'goods_spoiled') {
        const qty = Number(ev.data?.quantity ?? 1);
        cumulativeSpoiled += qty;
        rollingCallouts.push({ tick, x: cx, y: cy, text: `🐟 ${qty} SPOILED`, tone: 'warn' });
      }
    }

    // Compute clean summary metrics for HUD
    const forests = commons.filter((c) => c.kind === 'forest');
    const fisheries = commons.filter((c) => c.kind === 'fishery');
    const forestPct =
      forests.length > 0
        ? Math.round(
            (forests.reduce((s, f) => s + f.stock / f.capacity, 0) / forests.length) * 100
          )
        : 100;
    const fisheryPct =
      fisheries.length > 0
        ? Math.round(
            (fisheries.reduce((s, f) => s + f.stock / f.capacity, 0) / fisheries.length) * 100
          )
        : 100;
    const seawallIntegrityPct = Math.round(
      typeof snap.meanSeawallIntegrity === 'number'
        ? snap.meanSeawallIntegrity
        : seawall.length > 0
        ? (seawall.reduce((s, w) => s + w.health / w.maxHealth, 0) / seawall.length) * 100
        : 100
    );
    const ecologyHealthPct = Math.round(
      typeof snap.meanEcologyRatio === 'number'
        ? snap.meanEcologyRatio * 100
        : (forestPct + fisheryPct) * 0.5
    );
    const totalCoins = captains.reduce((s, c) => s + c.coins + c.escrowCoins, 0);
    const treasuryCoins = Math.round(Number(snap.treasury?.netBalance ?? 0));
    const conserved =
      Math.abs(Number(snap.coinConservationError ?? 0)) < 0.01 &&
      Math.abs(Number(snap.maxMaterialConservationError ?? 0)) < 0.01;

    const metrics: FrameMetrics = {
      seawallIntegrityPct,
      ecologyHealthPct,
      forestPct,
      fisheryPct,
      totalCoins,
      treasuryCoins,
      conserved,
      shipsCompleted: cumulativeShipsCompleted,
      spoiledUnits: cumulativeSpoiled,
      tradeVolume: cumulativeTrades,
      flooded: Boolean(snap.flooded)
    };

    // Score visual drama to pick the most exciting peakTick
    const activeSpeechCount = captains.filter((c) => c.speech).length;
    const dramaScore =
      stormIntensity * 40 +
      (snap.flooded ? 35 : 0) +
      (100 - seawallIntegrityPct) * 0.35 +
      ships.filter((s) => s.state === 'docked').length * 10 +
      activeSpeechCount * 6 +
      commons.filter((c) => c.collapsed).length * 18;
    if (tick >= 12 && dramaScore > bestPeakScore) {
      bestPeakScore = dramaScore;
      peakTick = tick;
    }

    frames.push({
      tick,
      day: Number(snap.day ?? Math.floor(tick / 60) + 1),
      weather,
      commons,
      seawall,
      ships,
      captains,
      marketOrders,
      callouts: rollingCallouts.filter((c) => tick - c.tick >= 0 && tick - c.tick <= 5),
      metrics
    });
  }

  // Deduplicate dense timeline pips
  const dedupedEvents: TimelineEvent[] = [];
  for (const ev of events) {
    if (!dedupedEvents.some((e) => e.kind === ev.kind && Math.abs(e.tick - ev.tick) <= 2)) {
      dedupedEvents.push(ev);
    }
  }

  const scenLabel = header?.config?.scenarioType
    ? String(header.config.scenarioType).replace(/_/g, ' ')
    : 'Custom Run';

  return {
    id: header?.runId ?? `trace-${Date.now()}`,
    title: `${sourceName}`,
    subtitle: `${schemaVersion} · ${scenLabel} · seed ${seed}`,
    schemaVersion,
    mode,
    seed,
    maxTicks,
    windowTicks,
    asymmetricSpecialties,
    hardcoreStress,
    topology,
    frames,
    allComms,
    events: dedupedEvents,
    peakTick,
    sourceName: summary?.metrics?.survived === false ? `${sourceName} (Flooded)` : sourceName
  };
}
