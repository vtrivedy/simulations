/**
 * Procedural 12-Hub + 2 Neutral Spot Terminal Coastal River Basin generator (`mapgen.ts`).
 * Guarantees:
 *  - 1000 x 650 continuous coastal river basin coordinates
 *  - 4 overlapping syndicates (every tier has >= 2 competing firms)
 *  - 18-22 navigable river/road/sea corridors (1-4 day transit, 24-48 daily capacity)
 *  - Full graph connectivity & cross-tier multi-counterparty reachability
 *  - Per-seed seasonal shock schedule (anti-memorization)
 */

import { SeededRng } from './rng.ts';
import {
  ECONOMY,
  FIRM_IDS,
  HORIZON,
  type BasinTopology,
  type CorridorMode,
  type CorridorState,
  type FirmId,
  type GoodId,
  type HubState,
  type HubTier,
  type ProvenanceLot,
  type SeasonId,
  type SeasonalShockSchedule,
  type SpotId,
  type SpotTerminal,
} from './types.ts';

export interface GeneratedBasin {
  topology: BasinTopology;
  hubs: HubState[];
  corridors: CorridorState[];
  shocks: SeasonalShockSchedule;
}

interface HubBlueprint {
  id: string;
  name: string;
  owner: FirmId;
  tier: HubTier;
  isPrimary: boolean;
  region: 'west' | 'east' | 'central';
  baseX: number;
  baseY: number;
}

const HUB_BLUEPRINTS: readonly HubBlueprint[] = [
  // Tier 1: Extraction (North Highlands) — NORTHWIND (2) + IRONWORKS (1)
  {
    id: 'NW-EXT-1',
    name: 'Pinecrest Quarry',
    owner: 'NORTHWIND',
    tier: 'extraction',
    isPrimary: true,
    region: 'west',
    baseX: 195,
    baseY: 112,
  },
  {
    id: 'NW-EXT-2',
    name: 'Redrock Ridge',
    owner: 'NORTHWIND',
    tier: 'extraction',
    isPrimary: true,
    region: 'central',
    baseX: 500,
    baseY: 96,
  },
  {
    id: 'IW-EXT-1',
    name: 'Slaghorn Mine',
    owner: 'IRONWORKS',
    tier: 'extraction',
    isPrimary: false,
    region: 'east',
    baseX: 805,
    baseY: 120,
  },

  // Tier 2: Fabrication (Mid-River Valley) — IRONWORKS (2) + NORTHWIND (1)
  {
    id: 'NW-FAB-1',
    name: 'Timbermill Works',
    owner: 'NORTHWIND',
    tier: 'fabrication',
    isPrimary: false,
    region: 'west',
    baseX: 165,
    baseY: 278,
  },
  {
    id: 'IW-FAB-1',
    name: 'Foundry Crossing',
    owner: 'IRONWORKS',
    tier: 'fabrication',
    isPrimary: true,
    region: 'central',
    baseX: 465,
    baseY: 266,
  },
  {
    id: 'IW-FAB-2',
    name: 'Anvil Bend',
    owner: 'IRONWORKS',
    tier: 'fabrication',
    isPrimary: true,
    region: 'east',
    baseX: 775,
    baseY: 280,
  },

  // Tier 3: Freight & Finishing (Lower Junctions) — TIDEWAY (2) + HARBORCREST (1)
  {
    id: 'TW-FRT-1',
    name: 'Lockgate Terminal',
    owner: 'TIDEWAY',
    tier: 'freight',
    isPrimary: true,
    region: 'west',
    baseX: 235,
    baseY: 422,
  },
  {
    id: 'TW-FRT-2',
    name: 'Meridian Junction',
    owner: 'TIDEWAY',
    tier: 'freight',
    isPrimary: true,
    region: 'central',
    baseX: 530,
    baseY: 416,
  },
  {
    id: 'HC-FRT-1',
    name: 'Saltmarsh Yard',
    owner: 'HARBORCREST',
    tier: 'freight',
    isPrimary: false,
    region: 'east',
    baseX: 825,
    baseY: 428,
  },

  // Tier 4: Coastal Retail Ports (South Bay) — HARBORCREST (2) + TIDEWAY (1)
  {
    id: 'HC-RET-1',
    name: 'Westgate Pier',
    owner: 'HARBORCREST',
    tier: 'retail',
    isPrimary: true,
    region: 'west',
    baseX: 190,
    baseY: 558,
  },
  {
    id: 'TW-RET-1',
    name: 'Ochre Quay',
    owner: 'TIDEWAY',
    tier: 'retail',
    isPrimary: false,
    region: 'central',
    baseX: 505,
    baseY: 566,
  },
  {
    id: 'HC-RET-2',
    name: 'Pinehaven Port',
    owner: 'HARBORCREST',
    tier: 'retail',
    isPrimary: true,
    region: 'east',
    baseX: 810,
    baseY: 554,
  },
];

function rotateFirm(firm: FirmId, rotation: number): FirmId {
  const r = ((rotation % FIRM_IDS.length) + FIRM_IDS.length) % FIRM_IDS.length;
  if (r === 0) return firm;
  const idx = FIRM_IDS.indexOf(firm);
  return FIRM_IDS[(idx + r) % FIRM_IDS.length]!;
}

function makeInitialLot(
  qty: number,
  good: GoodId,
  owner: FirmId,
  unitCostCents: number
): ProvenanceLot[] {
  if (qty <= 0) return [];
  return [
    {
      qty,
      extractorFirm: owner,
      fabricatorFirm: good === 'raw' ? null : owner,
      freightFirm: good === 'goods' ? owner : null,
      contractIds: [],
      unitCostCents,
    },
  ];
}

export function getSeasonForDay(day: number): SeasonId {
  const clamped = Math.max(1, day);
  if (clamped <= 42) return 'spring';
  if (clamped <= 84) return 'summer';
  if (clamped <= 126) return 'autumn';
  return 'winter';
}

export function getSeasonalSpotQuotes(
  season: SeasonId,
  shocks: SeasonalShockSchedule
): Record<GoodId, { bidCents: number; askCents: number }> {
  const drift = shocks.spotDriftBySeason[season];
  const seasonGoodMult: Record<GoodId, number> = {
    raw: season === 'autumn' ? 1.12 : season === 'winter' ? 1.06 : 1.0,
    modules: season === 'summer' ? 1.1 : season === 'winter' ? 1.08 : 1.0,
    goods: season === 'summer' ? 1.12 : season === 'winter' ? 1.18 : 1.0,
  };
  const out = {} as Record<GoodId, { bidCents: number; askCents: number }>;
  for (const g of ['raw', 'modules', 'goods'] as const) {
    const ref = Math.round(ECONOMY.refPriceCents[g] * seasonGoodMult[g] * drift);
    const bidCents = Math.round((ref * (100 - ECONOMY.spotSpreadPct)) / 100);
    const askCents = Math.round((ref * (100 + ECONOMY.spotSpreadPct)) / 100);
    out[g] = { bidCents, askCents };
  }
  return out;
}

export function getEffectiveCorridorStats(
  corridor: CorridorState,
  season: SeasonId
): { effectiveTransitDays: number; effectiveCapacity: number; isFrozen: boolean } {
  let transit = corridor.baseTransitDays;
  let cap = corridor.dailyCapacity;
  let isFrozen = false;

  if (season === 'summer' && corridor.mode === 'river' && transit >= 2) {
    transit = transit - 1;
  } else if (season === 'winter' && corridor.isNorthern) {
    transit = Math.min(4, transit + 1);
    cap = Math.max(12, Math.floor(cap * 0.8));
    isFrozen = true;
  }

  // Dynamic congestion: if todayLoad already >= 85% of effectiveCapacity, +1d transit
  if (corridor.todayLoad >= Math.floor(cap * 0.85)) {
    transit = Math.min(5, transit + 1);
  }

  return { effectiveTransitDays: transit, effectiveCapacity: cap, isFrozen };
}

export function generateBasin(seed: number, roleRotation = 0): GeneratedBasin {
  const rng = new SeededRng((seed ^ 0x4d455249) >>> 0);

  // Subtle organic river spline from north highlands to south bay
  const riverPoints: Array<{ x: number; y: number }> = [
    { x: Math.round(490 + rng.float(-35, 35)), y: 20 },
    { x: Math.round(480 + rng.float(-40, 40)), y: 155 },
    { x: Math.round(500 + rng.float(-45, 45)), y: 295 },
    { x: Math.round(520 + rng.float(-40, 40)), y: 440 },
    { x: Math.round(505 + rng.float(-35, 35)), y: 635 },
  ];

  // 2 Neutral Spot Terminals (SPOT-N upper-mid, SPOT-S lower-coastal)
  const spotTerminals: SpotTerminal[] = [
    {
      id: 'SPOT-N',
      name: 'Highland Spot Exchange',
      x: Math.round(330 + rng.float(-22, 22)),
      y: Math.round(205 + rng.float(-14, 14)),
      supportedGoods: ['raw', 'modules'],
    },
    {
      id: 'SPOT-S',
      name: 'Estuary Spot Exchange',
      x: Math.round(675 + rng.float(-22, 22)),
      y: Math.round(488 + rng.float(-14, 14)),
      supportedGoods: ['modules', 'goods'],
    },
  ];

  // 12 Syndicate Hubs
  const hubs: HubState[] = HUB_BLUEPRINTS.map((bp) => {
    const owner = rotateFirm(bp.owner, roleRotation);
    const jitterX = Math.round(rng.float(-26, 26));
    const jitterY = Math.round(rng.float(-14, 14));
    const x = Math.max(70, Math.min(HORIZON.worldWidth - 70, bp.baseX + jitterX));
    const y = Math.max(70, Math.min(HORIZON.worldHeight - 55, bp.baseY + jitterY));

    const baseDailyCapacity = bp.isPrimary ? 16 : 8;
    const bookValueCents = bp.isPrimary
      ? ECONOMY.hubBookValueByTierPrimary
      : ECONOMY.hubBookValueByTierSecondary;

    // Seed small starting inventory so Day 1 pipelines run immediately with zero dead start
    const inv: Record<GoodId, number> = { raw: 0, modules: 0, goods: 0 };
    const lots: Record<GoodId, ProvenanceLot[]> = { raw: [], modules: [], goods: [] };
    if (bp.tier === 'extraction') {
      inv.raw = bp.isPrimary ? 18 : 10;
      lots.raw = makeInitialLot(inv.raw, 'raw', owner, ECONOMY.varCostCents.extraction);
    } else if (bp.tier === 'fabrication') {
      inv.raw = bp.isPrimary ? 14 : 8;
      inv.modules = bp.isPrimary ? 10 : 6;
      lots.raw = makeInitialLot(inv.raw, 'raw', owner, ECONOMY.refPriceCents.raw);
      lots.modules = makeInitialLot(
        inv.modules,
        'modules',
        owner,
        ECONOMY.refPriceCents.raw + ECONOMY.varCostCents.fabrication
      );
    } else if (bp.tier === 'freight') {
      inv.modules = bp.isPrimary ? 12 : 8;
      inv.goods = bp.isPrimary ? 10 : 6;
      lots.modules = makeInitialLot(inv.modules, 'modules', owner, ECONOMY.refPriceCents.modules);
      lots.goods = makeInitialLot(
        inv.goods,
        'goods',
        owner,
        ECONOMY.refPriceCents.modules + ECONOMY.varCostCents.freight
      );
    } else if (bp.tier === 'retail') {
      inv.goods = bp.isPrimary ? 14 : 8;
      lots.goods = makeInitialLot(inv.goods, 'goods', owner, ECONOMY.refPriceCents.goods);
    }

    // Retail demand parameters (slightly varied per seed for anti-memorization)
    const baseDemandUnits =
      bp.tier === 'retail' ? Math.round((bp.isPrimary ? 18 : 10) * rng.float(0.95, 1.06)) : 0;
    const refRetailPriceCents =
      bp.tier === 'retail' ? Math.round((24_800 + rng.int(-700, 700)) / 100) * 100 : 23_500;
    const priceElasticitySlope =
      bp.tier === 'retail' ? Number(rng.float(1.05, 1.35).toFixed(2)) : 0;

    return {
      id: bp.id,
      name: bp.name,
      owner,
      originalOwner: owner,
      tier: bp.tier,
      isPrimary: bp.isPrimary,
      region: bp.region,
      x,
      y,
      level: 1,
      baseDailyCapacity,
      wear: 0,
      maintenanceDaysLeft: 0,
      breakdownDaysLeft: 0,
      inventory: inv,
      lots,
      retailPriceCents: ECONOMY.defaultRetailPriceCents,
      baseDemandUnits,
      refRetailPriceCents,
      priceElasticitySlope,
      lastDayDemand: 0,
      lastDaySales: 0,
      todayProduced: 0,
      bookValueCents,
    };
  });

  // Lookup node coordinates for corridor creation
  const nodePos = new Map<string, { x: number; y: number }>();
  for (const h of hubs) nodePos.set(h.id, { x: h.x, y: h.y });
  for (const s of spotTerminals) nodePos.set(s.id, { x: s.x, y: s.y });

  // Core 18 guaranteed backbone corridors + 1..4 procedural bypass corridors (total 19..22, strictly in [18, 22])
  const baseEdges: Array<[string, string, CorridorMode]> = [
    // Extraction -> Fabrication (cross-syndicate & internal)
    ['NW-EXT-1', 'NW-FAB-1', 'road'],
    ['NW-EXT-1', 'IW-FAB-1', 'river'],
    ['NW-EXT-2', 'IW-FAB-1', 'river'],
    ['NW-EXT-2', 'IW-FAB-2', 'road'],
    ['IW-EXT-1', 'IW-FAB-2', 'road'],
    ['IW-EXT-1', 'IW-FAB-1', 'road'],

    // Fabrication -> Freight (cross-syndicate & internal)
    ['NW-FAB-1', 'TW-FRT-1', 'river'],
    ['IW-FAB-1', 'TW-FRT-1', 'river'],
    ['IW-FAB-1', 'TW-FRT-2', 'river'],
    ['IW-FAB-2', 'TW-FRT-2', 'road'],
    ['IW-FAB-2', 'HC-FRT-1', 'river'],

    // Freight -> Retail (cross-syndicate & internal)
    ['TW-FRT-1', 'HC-RET-1', 'sea'],
    ['TW-FRT-1', 'TW-RET-1', 'river'],
    ['TW-FRT-2', 'TW-RET-1', 'river'],
    ['TW-FRT-2', 'HC-RET-2', 'river'],
    ['HC-FRT-1', 'HC-RET-2', 'sea'],

    // Spot connections
    ['SPOT-N', 'NW-EXT-1', 'road'],
    ['SPOT-N', 'IW-FAB-1', 'road'],
    ['SPOT-S', 'TW-FRT-2', 'sea'],
    ['SPOT-S', 'HC-RET-2', 'sea'],
  ];

  // Optional lateral/bypass corridors (pick 0..2 extra so total is in [20, 22] — wait: 20 base + 0..2 = 20..22, strictly in [18, 22]!)
  const extraCandidates: Array<[string, string, CorridorMode]> = [
    ['SPOT-N', 'NW-FAB-1', 'road'],
    ['SPOT-S', 'HC-FRT-1', 'road'],
    ['TW-FRT-1', 'TW-FRT-2', 'road'],
    ['HC-RET-1', 'TW-RET-1', 'sea'],
    ['NW-EXT-2', 'SPOT-N', 'road'],
  ];
  const extraCount = rng.int(0, 2);
  const pickedExtras = rng.shuffle(extraCandidates).slice(0, extraCount);
  const allEdges = [...baseEdges, ...pickedExtras];

  const corridors: CorridorState[] = allEdges.map(([fromId, toId, mode], idx) => {
    const p1 = nodePos.get(fromId)!;
    const p2 = nodePos.get(toId)!;
    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const avgY = (p1.y + p2.y) / 2;
    const isNorthern = avgY < 325;

    // 1-4 day transit based on distance & mode
    let baseTransitDays = Math.max(1, Math.min(4, Math.round(dist / 135)));
    if (mode === 'road' && dist > 260) baseTransitDays = Math.min(4, baseTransitDays + 1);
    if (mode === 'sea' && baseTransitDays > 2) baseTransitDays = Math.max(1, baseTransitDays - 1);

    const dailyCapacity =
      mode === 'river'
        ? rng.int(34, 48)
        : mode === 'sea'
          ? rng.int(32, 46)
          : rng.int(24, 38);

    const tollPerUnitCents =
      mode === 'river' ? 450 : mode === 'sea' ? 500 : 650;

    // Slight curve control point perpendicular to corridor vector
    const mx = (p1.x + p2.x) / 2;
    const my = (p1.y + p2.y) / 2;
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    const curveSign = idx % 2 === 0 ? 1 : -1;
    const curveAmp = Math.min(34, Math.max(14, dist * 0.12)) * curveSign;
    const controlX = Math.round(mx - (dy / len) * curveAmp);
    const controlY = Math.round(my + (dx / len) * curveAmp);

    return {
      id: `COR-${String(idx + 1).padStart(2, '0')}`,
      fromHubId: fromId,
      toHubId: toId,
      mode,
      baseTransitDays,
      dailyCapacity,
      tollPerUnitCents,
      isNorthern,
      todayLoad: 0,
      leasedBy: null,
      leaseExpiresDay: 0,
      controlX,
      controlY,
    };
  });

  // Ensure SPOT-N and SPOT-S have direct access to all firms via shortest path (graph is already connected)
  const shocks: SeasonalShockSchedule = {
    summerEastDemandMult: Number(rng.float(1.24, 1.38).toFixed(2)),
    summerWestDemandMult: Number(rng.float(1.06, 1.16).toFixed(2)),
    autumnWestDemandMult: Number(rng.float(1.20, 1.32).toFixed(2)),
    autumnEastDemandMult: Number(rng.float(0.90, 1.00).toFixed(2)),
    winterPricePremiumPct: rng.int(16, 25),
    winterVolumeMult: Number(rng.float(0.86, 0.95).toFixed(2)),
    spotDriftBySeason: {
      spring: Number(rng.float(0.97, 1.03).toFixed(3)),
      summer: Number(rng.float(1.04, 1.12).toFixed(3)),
      autumn: Number(rng.float(0.98, 1.06).toFixed(3)),
      winter: Number(rng.float(1.06, 1.14).toFixed(3)),
    },
  };

  return {
    topology: {
      seed,
      width: HORIZON.worldWidth,
      height: HORIZON.worldHeight,
      riverPoints,
      spotTerminals,
    },
    hubs,
    corridors,
    shocks,
  };
}

/**
 * Shortest-path lookup (BFS / Dijkstra by effective transit days) between two node IDs.
 * Returns the first corridor hop and total transit days, or null if unreachable.
 */
export function findBestCorridorPath(
  fromNodeId: string,
  toNodeId: string,
  corridors: readonly CorridorState[],
  season: SeasonId,
  preferFirmLease?: FirmId
): { firstCorridor: CorridorState; totalTransitDays: number; totalTollCents: number; hops: CorridorState[] } | null {
  if (fromNodeId === toNodeId) return null;

  const adj = new Map<string, Array<{ next: string; corridor: CorridorState }>>();
  for (const c of corridors) {
    if (!adj.has(c.fromHubId)) adj.set(c.fromHubId, []);
    if (!adj.has(c.toHubId)) adj.set(c.toHubId, []);
    adj.get(c.fromHubId)!.push({ next: c.toHubId, corridor: c });
    adj.get(c.toHubId)!.push({ next: c.fromHubId, corridor: c });
  }

  // Dijkstra over small 14-node graph
  const dist = new Map<string, number>();
  const prev = new Map<string, { from: string; corridor: CorridorState }>();
  const visited = new Set<string>();
  dist.set(fromNodeId, 0);

  while (true) {
    let bestNode: string | null = null;
    let bestCost = Infinity;
    for (const [node, cost] of dist.entries()) {
      if (!visited.has(node) && cost < bestCost) {
        bestCost = cost;
        bestNode = node;
      }
    }
    if (bestNode === null || bestNode === toNodeId) break;
    visited.add(bestNode);

    const neighbors = adj.get(bestNode) ?? [];
    for (const edge of neighbors) {
      if (visited.has(edge.next)) continue;
      const stats = getEffectiveCorridorStats(edge.corridor, season);
      // Slight tie-break preference for leased corridors & lower tolls
      const leaseDiscount = preferFirmLease && edge.corridor.leasedBy === preferFirmLease ? -0.15 : 0;
      const weight = stats.effectiveTransitDays + edge.corridor.tollPerUnitCents / 10000 + leaseDiscount;
      const cand = bestCost + Math.max(0.5, weight);
      if (cand < (dist.get(edge.next) ?? Infinity)) {
        dist.set(edge.next, cand);
        prev.set(edge.next, { from: bestNode, corridor: edge.corridor });
      }
    }
  }

  if (!prev.has(toNodeId)) return null;
  const hops: CorridorState[] = [];
  let curr = toNodeId;
  while (curr !== fromNodeId) {
    const step = prev.get(curr)!;
    hops.push(step.corridor);
    curr = step.from;
  }
  hops.reverse();

  let totalTransitDays = 0;
  let totalTollCents = 0;
  for (const h of hops) {
    const stats = getEffectiveCorridorStats(h, season);
    totalTransitDays += stats.effectiveTransitDays;
    const toll =
      preferFirmLease && h.leasedBy === preferFirmLease
        ? Math.round((h.tollPerUnitCents * (100 - ECONOMY.corridorLeaseTollDiscountPct)) / 100)
        : h.tollPerUnitCents;
    totalTollCents += toll;
  }

  return {
    firstCorridor: hops[0]!,
    totalTransitDays: Math.min(8, Math.max(1, totalTransitDays)),
    totalTollCents,
    hops,
  };
}
