import type {
  CrewState,
  PlantState,
  PlantType,
  RegionId,
  RegionInfo,
  RoadEdge,
  ScenarioConfig,
  SubstationId,
  SubstationState,
  TransmissionLineState,
  WeatherCondition,
} from './types.ts';
import type { SeededRng } from './prng.ts';

export interface GeneratedTopology {
  regions: RegionInfo[];
  substations: SubstationState[];
  plants: PlantState[];
  lines: TransmissionLineState[];
  roads: RoadEdge[];
  crews: CrewState[];
}

interface RegionBlueprint {
  id: RegionId;
  name: string;
  archetype: string;
  color: string;
  center: { x: number; y: number };
  hubOffset: { x: number; y: number };
  loadOffset: { x: number; y: number };
  hubDemand: number;
  loadDemand: number;
  loadIsCritical: boolean;
  hubCapacity: number;
  loadCapacity: number;
  intraLineCap: number;
  plants: Array<{
    suffix: string;
    name: string;
    substation: 'hub' | 'load';
    type: PlantType;
    capacityMw: number;
    maxChargeMw?: number;
    maxEnergyMwt?: number;
    initialEnergyFrac?: number;
  }>;
}

const REGION_BLUEPRINTS: RegionBlueprint[] = [
  {
    id: 'west',
    name: 'West Coast',
    archetype: 'Coastal Renewables & Gas',
    color: '#38bdf8',
    center: { x: 165, y: 290 },
    hubOffset: { x: 25, y: -35 },
    loadOffset: { x: -35, y: 45 },
    hubDemand: 24,
    loadDemand: 36,
    loadIsCritical: false,
    hubCapacity: 115,
    loadCapacity: 62,
    intraLineCap: 54,
    plants: [
      { suffix: 'solar', name: 'Pacific Solar Array', substation: 'hub', type: 'solar', capacityMw: 54 },
      { suffix: 'gas', name: 'Bay Combined-Cycle', substation: 'hub', type: 'gas', capacityMw: 32 },
      { suffix: 'bat', name: 'Coastal BESS', substation: 'load', type: 'battery', capacityMw: 22, maxChargeMw: 22, maxEnergyMwt: 420, initialEnergyFrac: 0.6 },
    ],
  },
  {
    id: 'north',
    name: 'North Valley',
    archetype: 'Thermal Baseload Exporter',
    color: '#a78bfa',
    center: { x: 470, y: 110 },
    hubOffset: { x: 20, y: 30 },
    loadOffset: { x: -45, y: -25 },
    hubDemand: 20,
    loadDemand: 26,
    loadIsCritical: false,
    hubCapacity: 120,
    loadCapacity: 58,
    intraLineCap: 48,
    plants: [
      { suffix: 'gas', name: 'Valley Turbine GT1', substation: 'hub', type: 'gas', capacityMw: 72 },
      { suffix: 'peaker', name: 'Ridge Peaker Unit', substation: 'hub', type: 'peaker', capacityMw: 32 },
      { suffix: 'solar', name: 'Highland Solar', substation: 'load', type: 'solar', capacityMw: 14 },
    ],
  },
  {
    id: 'central',
    name: 'Central Hub',
    archetype: 'Transmission & Balancing Nexus',
    color: '#f59e0b',
    center: { x: 500, y: 315 },
    hubOffset: { x: 0, y: -20 },
    loadOffset: { x: -20, y: 55 },
    hubDemand: 26,
    loadDemand: 34,
    loadIsCritical: true,
    hubCapacity: 145,
    loadCapacity: 68,
    intraLineCap: 56,
    plants: [
      { suffix: 'gas', name: 'Midland CCGT', substation: 'hub', type: 'gas', capacityMw: 38 },
      { suffix: 'bat', name: 'GridSync MegaPack', substation: 'hub', type: 'battery', capacityMw: 30, maxChargeMw: 30, maxEnergyMwt: 580, initialEnergyFrac: 0.65 },
      { suffix: 'peaker', name: 'Central Fast Peaker', substation: 'load', type: 'peaker', capacityMw: 34 },
    ],
  },
  {
    id: 'east',
    name: 'East Sunbelt',
    archetype: 'Solar & Storage Powerhouse',
    color: '#34d399',
    center: { x: 830, y: 245 },
    hubOffset: { x: -25, y: 15 },
    loadOffset: { x: 40, y: -40 },
    hubDemand: 18,
    loadDemand: 24,
    loadIsCritical: false,
    hubCapacity: 125,
    loadCapacity: 56,
    intraLineCap: 48,
    plants: [
      { suffix: 'solar', name: 'Helios MegaSolar', substation: 'hub', type: 'solar', capacityMw: 92 },
      { suffix: 'bat', name: 'Sunbelt Storage Bank', substation: 'hub', type: 'battery', capacityMw: 34, maxChargeMw: 34, maxEnergyMwt: 680, initialEnergyFrac: 0.55 },
      { suffix: 'gas', name: 'Mesa Gas Aux', substation: 'load', type: 'gas', capacityMw: 16 },
    ],
  },
  {
    id: 'south',
    name: 'South Metro',
    archetype: 'High-Demand Critical Metro',
    color: '#fb7185',
    center: { x: 485, y: 500 },
    hubOffset: { x: 35, y: -25 },
    loadOffset: { x: -45, y: 25 },
    hubDemand: 42,
    loadDemand: 58,
    loadIsCritical: true,
    hubCapacity: 135,
    loadCapacity: 86,
    intraLineCap: 76,
    plants: [
      { suffix: 'gas', name: 'Metro Thermal Plant', substation: 'hub', type: 'gas', capacityMw: 38 },
      { suffix: 'bat', name: 'Hospital Reserve BESS', substation: 'load', type: 'battery', capacityMw: 20, maxChargeMw: 20, maxEnergyMwt: 380, initialEnergyFrac: 0.7 },
      { suffix: 'peaker', name: 'Harbor Peaker', substation: 'hub', type: 'peaker', capacityMw: 32 },
    ],
  },
  {
    id: 'southeast',
    name: 'Port Industrial',
    archetype: 'Heavy Industry & Export Port',
    color: '#2dd4bf',
    center: { x: 815, y: 475 },
    hubOffset: { x: -20, y: -25 },
    loadOffset: { x: 40, y: 30 },
    hubDemand: 32,
    loadDemand: 42,
    loadIsCritical: false,
    hubCapacity: 125,
    loadCapacity: 72,
    intraLineCap: 64,
    plants: [
      { suffix: 'gas', name: 'Port Cogeneration', substation: 'hub', type: 'gas', capacityMw: 48 },
      { suffix: 'solar', name: 'Dockyard PV', substation: 'load', type: 'solar', capacityMw: 26 },
      { suffix: 'peaker', name: 'Terminal Peaker', substation: 'hub', type: 'peaker', capacityMw: 28 },
    ],
  },
];

interface InterRegionLinkBlueprint {
  from: RegionId;
  to: RegionId;
  capacityMw: number;
  reactance: number;
  travelTicks: number;
}

const INTER_REGION_LINKS: InterRegionLinkBlueprint[] = [
  { from: 'west', to: 'north', capacityMw: 24, reactance: 0.24, travelTicks: 8 },
  { from: 'west', to: 'central', capacityMw: 28, reactance: 0.18, travelTicks: 7 },
  { from: 'west', to: 'south', capacityMw: 26, reactance: 0.26, travelTicks: 9 },
  { from: 'north', to: 'central', capacityMw: 30, reactance: 0.16, travelTicks: 6 },
  { from: 'north', to: 'east', capacityMw: 24, reactance: 0.22, travelTicks: 8 },
  { from: 'central', to: 'east', capacityMw: 32, reactance: 0.17, travelTicks: 7 },
  { from: 'central', to: 'south', capacityMw: 34, reactance: 0.15, travelTicks: 6 },
  { from: 'east', to: 'south', capacityMw: 28, reactance: 0.23, travelTicks: 8 },
  { from: 'east', to: 'southeast', capacityMw: 28, reactance: 0.19, travelTicks: 7 },
  { from: 'south', to: 'southeast', capacityMw: 28, reactance: 0.2, travelTicks: 7 },
  { from: 'central', to: 'southeast', capacityMw: 24, reactance: 0.25, travelTicks: 8 },
];

const PLANT_DEFAULTS: Record<
  PlantType,
  { cost: number; ramp: number; efficiency: number }
> = {
  solar: { cost: 2, ramp: 999, efficiency: 1.0 },
  battery: { cost: 4, ramp: 999, efficiency: 0.9 },
  gas: { cost: 18, ramp: 24, efficiency: 1.0 },
  peaker: { cost: 48, ramp: 60, efficiency: 1.0 },
};

export function generateWorldTopology(
  config: ScenarioConfig,
  rng: SeededRng,
): GeneratedTopology {
  const selectedBlueprints =
    config.numRegions === 4
      ? REGION_BLUEPRINTS.filter((r) => ['west', 'north', 'central', 'south'].includes(r.id))
      : config.numRegions === 5
        ? REGION_BLUEPRINTS.slice(0, 5)
        : REGION_BLUEPRINTS.slice(0, 6);

  const activeRegionIds = new Set(selectedBlueprints.map((r) => r.id));

  const neighborMap = new Map<RegionId, Set<RegionId>>();
  for (const r of selectedBlueprints) {
    neighborMap.set(r.id, new Set());
  }

  const activeLinks = INTER_REGION_LINKS.filter(
    (l) => activeRegionIds.has(l.from) && activeRegionIds.has(l.to),
  );
  for (const l of activeLinks) {
    neighborMap.get(l.from)!.add(l.to);
    neighborMap.get(l.to)!.add(l.from);
  }

  const regions: RegionInfo[] = selectedBlueprints.map((bp) => ({
    id: bp.id,
    agentId: `op-${bp.id}`,
    name: bp.name,
    archetype: bp.archetype,
    color: bp.color,
    center: { ...bp.center },
    neighbors: Array.from(neighborMap.get(bp.id)!).sort(),
  }));

  const substations: SubstationState[] = [];
  const plants: PlantState[] = [];
  const lines: TransmissionLineState[] = [];
  const roads: RoadEdge[] = [];
  const crews: CrewState[] = [];

  for (const bp of selectedBlueprints) {
    // Seeded slight spatial & demand jitter (±8%) for scenario variety while preserving archetype identity
    const jitter = () => rng.range(0.93, 1.07);
    const hubId = `${bp.id}-hub`;
    const loadId = `${bp.id}-load`;

    const hubX = Math.round(bp.center.x + bp.hubOffset.x + rng.range(-10, 10));
    const hubY = Math.round(bp.center.y + bp.hubOffset.y + rng.range(-10, 10));
    const loadX = Math.round(bp.center.x + bp.loadOffset.x + rng.range(-10, 10));
    const loadY = Math.round(bp.center.y + bp.loadOffset.y + rng.range(-10, 10));

    const hubDemand = Math.round(bp.hubDemand * jitter());
    const loadDemand = Math.round(bp.loadDemand * jitter());

    substations.push(
      {
        id: hubId,
        regionId: bp.id,
        name: bp.name.endsWith('Hub') ? bp.name : `${bp.name} Hub`,
        x: hubX,
        y: hubY,
        isHub: true,
        isCritical: false,
        capacityMw: Math.round(bp.hubCapacity * config.dynamics.lineCapacityScale),
        baseDemandMw: hubDemand,
        demandMw: hubDemand,
        shedMw: 0,
        servedMw: hubDemand,
        unservedMw: 0,
        throughputMw: 0,
        loadPct: 0,
        status: 'online',
        faultType: 'none',
        overloadTicks: 0,
        repairRemainingTicks: 0,
      },
      {
        id: loadId,
        regionId: bp.id,
        name: bp.loadIsCritical ? `${bp.name} Hospital District` : `${bp.name} Industrial`,
        x: loadX,
        y: loadY,
        isHub: false,
        isCritical: bp.loadIsCritical,
        capacityMw: Math.round(bp.loadCapacity * config.dynamics.lineCapacityScale),
        baseDemandMw: loadDemand,
        demandMw: loadDemand,
        shedMw: 0,
        servedMw: loadDemand,
        unservedMw: 0,
        throughputMw: 0,
        loadPct: 0,
        status: 'online',
        faultType: 'none',
        overloadTicks: 0,
        repairRemainingTicks: 0,
      },
    );

    // Intra-region line & road
    const intraCap = Math.round(bp.intraLineCap * config.dynamics.lineCapacityScale);
    lines.push({
      id: `line-${bp.id}-intra`,
      name: `${bp.name} Feeder`,
      fromSubstationId: hubId,
      toSubstationId: loadId,
      fromRegionId: bp.id,
      toRegionId: bp.id,
      isInterRegion: false,
      capacityMw: intraCap,
      effectiveCapacityMw: intraCap,
      reactance: 0.1,
      flowMw: 0,
      loadPct: 0,
      status: 'online',
      faultType: 'none',
      overloadTicks: 0,
      repairRemainingTicks: 0,
    });

    roads.push({
      id: `road-${bp.id}-intra`,
      fromSubstationId: hubId,
      toSubstationId: loadId,
      fromRegionId: bp.id,
      toRegionId: bp.id,
      baseTravelTicks: 3,
    });

    // Plants
    for (const p of bp.plants) {
      const defaults = PLANT_DEFAULTS[p.type];
      const cap = Math.round(p.capacityMw * jitter());
      const maxEnergy = p.maxEnergyMwt ? Math.round(p.maxEnergyMwt * jitter()) : 0;
      const initEnergy = maxEnergy > 0 ? Math.round(maxEnergy * (p.initialEnergyFrac ?? 0.6)) : 0;
      const initTarget =
        p.type === 'solar'
          ? cap
          : p.type === 'gas'
            ? Math.round(cap * 0.72)
            : 0;

      plants.push({
        id: `${bp.id}-${p.suffix}`,
        regionId: bp.id,
        substationId: p.substation === 'hub' ? hubId : loadId,
        name: p.name,
        type: p.type,
        capacityMw: cap,
        maxChargeMw: p.maxChargeMw ?? 0,
        targetMw: initTarget,
        outputMw: initTarget,
        availableMaxMw: cap,
        marginalCostPerMwt: defaults.cost,
        effectiveCostPerMwt: defaults.cost,
        rampRateMwPerTick: defaults.ramp,
        status: 'online',
        faultType: 'none',
        repairRemainingTicks: 0,
        energyMwt: initEnergy,
        maxEnergyMwt: maxEnergy,
        roundTripEfficiency: defaults.efficiency,
      });
    }

    // Crews
    for (let c = 0; c < config.crewsPerRegion; c++) {
      crews.push({
        id: `crew-${bp.id}-${c + 1}`,
        ownerRegionId: bp.id,
        ownerAgentId: `op-${bp.id}`,
        status: 'idle',
        locationSubstationId: hubId,
        targetSubstationId: null,
        targetAssetId: null,
        targetRegionId: null,
        route: [],
        segmentProgressTicks: 0,
        segmentTotalTicks: 0,
        totalTravelRemainingTicks: 0,
        x: hubX,
        y: hubY,
      });
    }
  }

  // Inter-region transmission tie-lines & road corridors
  for (const l of activeLinks) {
    const cap = Math.round(l.capacityMw * config.dynamics.lineCapacityScale * rng.range(0.95, 1.05));
    const fromHub = `${l.from}-hub`;
    const toHub = `${l.to}-hub`;
    lines.push({
      id: `tie-${l.from}-${l.to}`,
      name: `${l.from.toUpperCase()}-${l.to.toUpperCase()} Tie`,
      fromSubstationId: fromHub,
      toSubstationId: toHub,
      fromRegionId: l.from,
      toRegionId: l.to,
      isInterRegion: true,
      capacityMw: cap,
      effectiveCapacityMw: cap,
      reactance: Number((l.reactance * rng.range(0.95, 1.05)).toFixed(3)),
      flowMw: 0,
      loadPct: 0,
      status: 'online',
      faultType: 'none',
      overloadTicks: 0,
      repairRemainingTicks: 0,
    });

    roads.push({
      id: `road-${l.from}-${l.to}`,
      fromSubstationId: fromHub,
      toSubstationId: toHub,
      fromRegionId: l.from,
      toRegionId: l.to,
      baseTravelTicks: l.travelTicks,
    });
  }

  return { regions, substations, plants, lines, roads, crews };
}

/**
 * Deterministic Dijkstra shortest path over RoadEdges, accounting for storm slowdown.
 */
export function findShortestRoadPath(
  fromId: SubstationId,
  toId: SubstationId,
  roads: readonly RoadEdge[],
  regionWeather: Map<RegionId, Set<WeatherCondition>>,
): { route: SubstationId[]; totalTicks: number } {
  if (fromId === toId) {
    return { route: [fromId], totalTicks: 0 };
  }

  const adj = new Map<SubstationId, Array<{ next: SubstationId; weight: number }>>();
  for (const r of roads) {
    const storm =
      (regionWeather.get(r.fromRegionId)?.has('storm') ?? false) ||
      (regionWeather.get(r.toRegionId)?.has('storm') ?? false);
    const weight = storm ? Math.ceil(r.baseTravelTicks * 1.5) : r.baseTravelTicks;

    if (!adj.has(r.fromSubstationId)) adj.set(r.fromSubstationId, []);
    if (!adj.has(r.toSubstationId)) adj.set(r.toSubstationId, []);
    adj.get(r.fromSubstationId)!.push({ next: r.toSubstationId, weight });
    adj.get(r.toSubstationId)!.push({ next: r.fromSubstationId, weight });
  }

  const dist = new Map<SubstationId, number>([[fromId, 0]]);
  const prev = new Map<SubstationId, SubstationId>();
  const visited = new Set<SubstationId>();

  while (true) {
    let curr: SubstationId | null = null;
    let best = Infinity;
    for (const [node, d] of dist) {
      if (!visited.has(node) && (d < best || (d === best && curr !== null && node < curr))) {
        best = d;
        curr = node;
      }
    }
    if (curr === null || curr === toId) break;
    visited.add(curr);

    const neighbors = adj.get(curr) ?? [];
    for (const edge of neighbors) {
      if (visited.has(edge.next)) continue;
      const alt = best + edge.weight;
      const prevBest = dist.get(edge.next) ?? Infinity;
      if (alt < prevBest) {
        dist.set(edge.next, alt);
        prev.set(edge.next, curr);
      }
    }
  }

  if (!dist.has(toId)) {
    return { route: [fromId], totalTicks: 0 };
  }

  const path: SubstationId[] = [];
  let step: SubstationId | undefined = toId;
  while (step !== undefined) {
    path.push(step);
    step = prev.get(step);
  }
  path.reverse();
  return { route: path, totalTicks: dist.get(toId)! };
}

export function getRoadSegmentTicks(
  fromId: SubstationId,
  toId: SubstationId,
  roads: readonly RoadEdge[],
  regionWeather: Map<RegionId, Set<WeatherCondition>>,
): number {
  const edge = roads.find(
    (r) =>
      (r.fromSubstationId === fromId && r.toSubstationId === toId) ||
      (r.fromSubstationId === toId && r.toSubstationId === fromId),
  );
  if (!edge) return 4;
  const storm =
    (regionWeather.get(edge.fromRegionId)?.has('storm') ?? false) ||
    (regionWeather.get(edge.toRegionId)?.has('storm') ?? false);
  return storm ? Math.ceil(edge.baseTravelTicks * 1.5) : edge.baseTravelTicks;
}
