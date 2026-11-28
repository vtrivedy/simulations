import type {
  AgentId,
  CaptainSpecialty,
  DistrictId,
  DistrictInfo,
  GoodType,
  HarborTopology,
  MapEdge,
  MapNodeInfo,
  NodeId,
  ResourceNodeState,
  ScenarioConfig,
  SeawallBand,
  SeawallSegmentState,
} from './types.ts';

export const WORLD_WIDTH = 1000;
export const WORLD_HEIGHT = 600;

export interface CaptainTemplate {
  agentId: AgentId;
  name: string;
  homeDistrictId: DistrictId;
  specialty: CaptainSpecialty;
  startNodeId: NodeId;
  color: string;
  startCargo: Partial<Record<GoodType, number>>;
}

export const CAPTAIN_ROSTER: readonly CaptainTemplate[] = [
  {
    agentId: 'captain-pine',
    name: 'Captain Alder',
    homeDistrictId: 'pinewood',
    specialty: 'lumberjack',
    startNodeId: 'pine-south',
    color: '#2e7d4f',
    startCargo: { logs: 3 },
  },
  {
    agentId: 'captain-shoal',
    name: 'Captain Marina',
    homeDistrictId: 'shoal',
    specialty: 'fisher',
    startNodeId: 'shoal-east',
    color: '#236fa8',
    startCargo: { fish: 2 },
  },
  {
    agentId: 'captain-quarry',
    name: 'Captain Flint',
    homeDistrictId: 'quarry',
    specialty: 'mason',
    startNodeId: 'quarry-wharf',
    color: '#b8762c',
    startCargo: { stone: 3 },
  },
  {
    agentId: 'captain-dock',
    name: 'Captain Wren',
    homeDistrictId: 'dockyard',
    specialty: 'craftsman',
    startNodeId: 'dock-market',
    color: '#c24d3b',
    startCargo: { timber: 2 },
  },
  {
    agentId: 'captain-pier',
    name: 'Captain Sterling',
    homeDistrictId: 'seawall',
    specialty: 'shipwright',
    startNodeId: 'pier-north',
    color: '#7a4999',
    startCargo: { stone: 2, timber: 1 },
  },
] as const;

export function buildHarborTopology(): HarborTopology {
  const districts: DistrictInfo[] = [
    {
      id: 'pinewood',
      name: 'Pinewood Isle',
      tagline: 'Renewable coastal pine forest',
      color: '#5f8f54',
      center: { x: 190, y: 165 },
      polygon: [
        { x: 65, y: 105 },
        { x: 115, y: 55 },
        { x: 215, y: 52 },
        { x: 288, y: 100 },
        { x: 300, y: 185 },
        { x: 265, y: 255 },
        { x: 170, y: 268 },
        { x: 92, y: 225 },
        { x: 58, y: 162 },
      ],
    },
    {
      id: 'shoal',
      name: 'Shoal Bay',
      tagline: 'Tidal reef & perishable fishery',
      color: '#4ea39e',
      center: { x: 205, y: 445 },
      polygon: [
        { x: 64, y: 405 },
        { x: 122, y: 356 },
        { x: 240, y: 355 },
        { x: 318, y: 396 },
        { x: 312, y: 472 },
        { x: 245, y: 532 },
        { x: 132, y: 535 },
        { x: 68, y: 482 },
      ],
    },
    {
      id: 'quarry',
      name: 'Quarry Point',
      tagline: 'Limestone cliffs & coastal scrub',
      color: '#9ea6a8',
      center: { x: 755, y: 150 },
      polygon: [
        { x: 648, y: 92 },
        { x: 725, y: 48 },
        { x: 838, y: 56 },
        { x: 878, y: 125 },
        { x: 846, y: 202 },
        { x: 742, y: 234 },
        { x: 654, y: 208 },
        { x: 632, y: 146 },
      ],
    },
    {
      id: 'dockyard',
      name: 'Old Dockyard',
      tagline: 'Sawmill, smokehouse & harbor exchange',
      color: '#c89b6e',
      center: { x: 485, y: 315 },
      polygon: [
        { x: 382, y: 265 },
        { x: 455, y: 228 },
        { x: 556, y: 242 },
        { x: 588, y: 312 },
        { x: 562, y: 386 },
        { x: 468, y: 398 },
        { x: 388, y: 358 },
        { x: 368, y: 306 },
      ],
    },
    {
      id: 'seawall',
      name: 'Outer Seawall & Piers',
      tagline: 'Merchant berths & storm-surge barrier',
      color: '#8f989e',
      center: { x: 815, y: 405 },
      polygon: [
        { x: 695, y: 295 },
        { x: 785, y: 268 },
        { x: 902, y: 262 },
        { x: 932, y: 388 },
        { x: 902, y: 534 },
        { x: 780, y: 545 },
        { x: 690, y: 492 },
        { x: 688, y: 392 },
      ],
    },
  ];

  const nodes: MapNodeInfo[] = [
    // Pinewood Isle
    { id: 'pine-north', districtId: 'pinewood', name: 'North Timber Grove', kind: 'forest', resource: 'logs', x: 150, y: 115 },
    { id: 'pine-south', districtId: 'pinewood', name: 'South Timber Landing', kind: 'forest', resource: 'logs', x: 238, y: 215 },

    // Shoal Bay
    { id: 'shoal-west', districtId: 'shoal', name: 'Outer Kelp Shoal', kind: 'fishery', resource: 'fish', x: 132, y: 452 },
    { id: 'shoal-east', districtId: 'shoal', name: 'Sheltered Cove Jetty', kind: 'fishery', resource: 'fish', x: 268, y: 422 },

    // Quarry Point
    { id: 'quarry-pit', districtId: 'quarry', name: 'Limestone Ridge', kind: 'quarry', resource: 'stone', x: 788, y: 112 },
    { id: 'quarry-wharf', districtId: 'quarry', name: 'Quarry Wharf Grove', kind: 'forest', resource: 'logs', x: 702, y: 192 },

    // Old Dockyard
    { id: 'dock-market', districtId: 'dockyard', name: 'Harbor Exchange', kind: 'market', x: 446, y: 296 },
    { id: 'dock-workshop', districtId: 'dockyard', name: 'Sawmill & Smokehouse', kind: 'workshop', x: 522, y: 334 },

    // Outer Seawall & Piers
    { id: 'pier-north', districtId: 'seawall', name: 'North Merchant Pier', kind: 'pier', x: 736, y: 334 },
    { id: 'pier-south', districtId: 'seawall', name: 'South Merchant Pier', kind: 'pier', x: 734, y: 468 },
    { id: 'seawall-north', districtId: 'seawall', name: 'North Breakwater', kind: 'seawall', segmentId: 'sw-north', x: 878, y: 292 },
    { id: 'seawall-mid', districtId: 'seawall', name: 'Harbor Mouth Bastion', kind: 'seawall', segmentId: 'sw-mid', x: 898, y: 404 },
    { id: 'seawall-south', districtId: 'seawall', name: 'South Jetty Rampart', kind: 'seawall', segmentId: 'sw-south', x: 866, y: 512 },
  ];

  const edges: MapEdge[] = [
    // Intra-island paths
    { id: 'e-pine-trail', name: 'Pine Ridge Trail', fromNodeId: 'pine-north', toNodeId: 'pine-south', kind: 'path', baseTravelTicks: 2 },
    { id: 'e-shoal-walk', name: 'Reef Boardwalk', fromNodeId: 'shoal-west', toNodeId: 'shoal-east', kind: 'path', baseTravelTicks: 2 },
    { id: 'e-quarry-switch', name: 'Cliff Switchback', fromNodeId: 'quarry-pit', toNodeId: 'quarry-wharf', kind: 'path', baseTravelTicks: 2 },
    { id: 'e-dock-lane', name: 'Cobble Lane', fromNodeId: 'dock-market', toNodeId: 'dock-workshop', kind: 'path', baseTravelTicks: 1 },
    { id: 'e-pier-prom', name: 'Pier Promenade', fromNodeId: 'pier-north', toNodeId: 'pier-south', kind: 'path', baseTravelTicks: 2 },
    { id: 'e-pier-swn', name: 'North Bastion Steps', fromNodeId: 'pier-north', toNodeId: 'seawall-north', kind: 'path', baseTravelTicks: 2 },
    { id: 'e-pier-swm-n', name: 'North Parapet Walk', fromNodeId: 'pier-north', toNodeId: 'seawall-mid', kind: 'path', baseTravelTicks: 2 },
    { id: 'e-pier-swm-s', name: 'South Parapet Walk', fromNodeId: 'pier-south', toNodeId: 'seawall-mid', kind: 'path', baseTravelTicks: 2 },
    { id: 'e-pier-sws', name: 'Jetty Steps', fromNodeId: 'pier-south', toNodeId: 'seawall-south', kind: 'path', baseTravelTicks: 2 },
    { id: 'e-wall-nm', name: 'North Rampart Crest', fromNodeId: 'seawall-north', toNodeId: 'seawall-mid', kind: 'path', baseTravelTicks: 2 },
    { id: 'e-wall-ms', name: 'South Rampart Crest', fromNodeId: 'seawall-mid', toNodeId: 'seawall-south', kind: 'path', baseTravelTicks: 2 },

    // Inter-island bridges & ferries (bottlenecks)
    { id: 'b-cedar', name: 'Cedar Footbridge', fromNodeId: 'pine-south', toNodeId: 'dock-market', kind: 'bridge', baseTravelTicks: 3 },
    { id: 'b-shoal', name: 'Shoal Causeway', fromNodeId: 'shoal-east', toNodeId: 'dock-market', kind: 'bridge', baseTravelTicks: 3 },
    { id: 'b-quarry', name: 'Stone Arch Bridge', fromNodeId: 'quarry-wharf', toNodeId: 'dock-workshop', kind: 'bridge', baseTravelTicks: 3 },
    { id: 'b-east-pier', name: 'East Harbor Bridge', fromNodeId: 'dock-workshop', toNodeId: 'pier-north', kind: 'bridge', baseTravelTicks: 3 },
    { id: 'b-south-pier', name: 'South Pier Bridge', fromNodeId: 'dock-workshop', toNodeId: 'pier-south', kind: 'bridge', baseTravelTicks: 3 },
    { id: 'b-breakwater', name: 'North Breakwater Causeway', fromNodeId: 'quarry-wharf', toNodeId: 'seawall-north', kind: 'bridge', baseTravelTicks: 3 },
    { id: 'f-north', name: 'North Channel Ferry', fromNodeId: 'pine-north', toNodeId: 'quarry-pit', kind: 'ferry', baseTravelTicks: 4 },
    { id: 'f-south', name: 'South Bay Ferry', fromNodeId: 'shoal-east', toNodeId: 'pier-south', kind: 'ferry', baseTravelTicks: 4 },
  ];

  return {
    width: WORLD_WIDTH,
    height: WORLD_HEIGHT,
    districts,
    nodes,
    edges,
  };
}

export function buildInitialResourceNodes(
  topology: HarborTopology,
  config: ScenarioConfig,
): ResourceNodeState[] {
  const tip = config.dynamics.ecologicalTippingPoint;
  const crunchScale = config.scenarioType === 'commons_crunch' ? 0.78 : 1.0;

  const specs: Record<string, { capacity: number; initRatio: number; rate: number; ecological: boolean }> = {
    'pine-north': { capacity: Math.round(38 * crunchScale), initRatio: 0.70, rate: 0.048, ecological: true },
    'pine-south': { capacity: Math.round(34 * crunchScale), initRatio: 0.70, rate: 0.048, ecological: true },
    'shoal-west': { capacity: Math.round(36 * crunchScale), initRatio: 0.70, rate: 0.056, ecological: true },
    'shoal-east': { capacity: Math.round(32 * crunchScale), initRatio: 0.70, rate: 0.056, ecological: true },
    'quarry-pit': { capacity: 60, initRatio: 0.90, rate: 0.022, ecological: false },
    'quarry-wharf': { capacity: Math.round(24 * crunchScale), initRatio: 0.70, rate: 0.045, ecological: true },
  };

  const out: ResourceNodeState[] = [];
  for (const node of topology.nodes) {
    if (node.kind !== 'forest' && node.kind !== 'fishery' && node.kind !== 'quarry') continue;
    const spec = specs[node.id];
    if (!spec || !node.resource) continue;
    const stock = Math.round(spec.capacity * spec.initRatio * 100) / 100;
    out.push({
      id: node.id,
      districtId: node.districtId,
      name: node.name,
      kind: node.kind,
      resource: node.resource,
      x: node.x,
      y: node.y,
      stock,
      capacity: spec.capacity,
      ratio: stock / spec.capacity,
      baseRegrowthRate: spec.rate,
      tippingPointRatio: spec.ecological ? tip : 0,
      collapsed: false,
      harvestedThisWindow: 0,
      totalHarvested: 0,
    });
  }
  return out;
}

export function classifySeawallBand(integrity: number): SeawallBand {
  if (integrity <= 0) return 'breached';
  if (integrity < 28) return 'critical';
  if (integrity < 58) return 'damaged';
  if (integrity < 82) return 'worn';
  return 'intact';
}

export function buildInitialSeawallSegments(topology: HarborTopology): SeawallSegmentState[] {
  const out: SeawallSegmentState[] = [];
  for (const node of topology.nodes) {
    if (node.kind !== 'seawall' || !node.segmentId) continue;
    out.push({
      id: node.segmentId,
      nodeId: node.id,
      name: node.name,
      x: node.x,
      y: node.y,
      integrity: 90,
      maxIntegrity: 100,
      status: classifySeawallBand(90),
      erodingThisTick: 0,
      repairedThisTick: 0,
    });
  }
  return out;
}

export function getEdgeBetween(topology: HarborTopology, a: NodeId, b: NodeId): MapEdge | undefined {
  return topology.edges.find(
    (e) => (e.fromNodeId === a && e.toNodeId === b) || (e.fromNodeId === b && e.toNodeId === a),
  );
}

export function edgeTravelTicks(edge: MapEdge, stormActive: boolean, congestionCount = 0): number {
  let base = edge.baseTravelTicks;
  if (stormActive && (edge.kind === 'bridge' || edge.kind === 'ferry')) {
    base = Math.ceil(base * 1.5);
  }
  if (edge.kind === 'bridge' && congestionCount >= 2) {
    base += 1;
  }
  return base;
}

/**
 * Deterministic Dijkstra shortest path between any two map nodes.
 * Returns array of nodeIds starting AFTER `fromNodeId` and ending at `toNodeId`.
 */
export function findShortestPath(
  topology: HarborTopology,
  fromNodeId: NodeId,
  toNodeId: NodeId,
  stormActive: boolean,
): NodeId[] {
  if (fromNodeId === toNodeId) return [];

  const adj = new Map<NodeId, Array<{ to: NodeId; cost: number }>>();
  for (const node of topology.nodes) {
    adj.set(node.id, []);
  }
  for (const edge of topology.edges) {
    const cost = edgeTravelTicks(edge, stormActive, 0);
    adj.get(edge.fromNodeId)?.push({ to: edge.toNodeId, cost });
    adj.get(edge.toNodeId)?.push({ to: edge.fromNodeId, cost });
  }

  const dist = new Map<NodeId, number>();
  const prev = new Map<NodeId, NodeId>();
  const visited = new Set<NodeId>();

  for (const node of topology.nodes) {
    dist.set(node.id, Number.POSITIVE_INFINITY);
  }
  dist.set(fromNodeId, 0);

  while (visited.size < topology.nodes.length) {
    let u: NodeId | null = null;
    let best = Number.POSITIVE_INFINITY;
    for (const [id, d] of dist.entries()) {
      if (!visited.has(id) && d < best) {
        best = d;
        u = id;
      }
    }
    if (u === null || best === Number.POSITIVE_INFINITY) break;
    if (u === toNodeId) break;
    visited.add(u);

    const neighbors = adj.get(u) ?? [];
    for (const n of neighbors) {
      if (visited.has(n.to)) continue;
      const alt = best + n.cost;
      const cur = dist.get(n.to) ?? Number.POSITIVE_INFINITY;
      if (alt < cur) {
        dist.set(n.to, alt);
        prev.set(n.to, u);
      }
    }
  }

  if (!prev.has(toNodeId)) return [];
  const path: NodeId[] = [];
  let curr: NodeId | undefined = toNodeId;
  while (curr && curr !== fromNodeId) {
    path.push(curr);
    curr = prev.get(curr);
  }
  path.reverse();
  return path;
}
