import type {
  AirlockGeometry,
  AirlockId,
  AirlockRuntimeState,
  CrewRole,
  OutpostTopology,
  RoomGeometry,
  RoomId,
} from './types.ts';

function rectPoly(x1: number, y1: number, x2: number, y2: number) {
  return [
    { x: x1, y: y1 },
    { x: x2, y: y1 },
    { x: x2, y: y2 },
    { x: x1, y: y2 },
  ];
}

export function createOutpostTopology(): OutpostTopology {
  const rooms: RoomGeometry[] = [
    {
      id: 'hab_dome',
      name: 'Crew Hab Dome',
      shortName: 'HAB DOME',
      zone: 'core_hab',
      isPressurized: true,
      isCoreHab: true,
      hasScrubber: true,
      hasReactor: false,
      hasBattery: false,
      hasSuitCharger: true,
      hasCommandConsole: false,
      hasElectrolyzer: false,
      hasSmelter: false,
      hasFabricator: false,
      isLaunchpad: false,
      accentColor: '#38bdf8',
      center: { x: 500, y: 132 },
      polygon: [
        { x: 380, y: 195 },
        { x: 380, y: 110 },
        { x: 420, y: 70 },
        { x: 580, y: 70 },
        { x: 620, y: 110 },
        { x: 620, y: 195 },
      ],
    },
    {
      id: 'life_support',
      name: 'Life Support & Power Core',
      shortName: 'LIFE SUPPORT',
      zone: 'core_hab',
      isPressurized: true,
      isCoreHab: true,
      hasScrubber: true,
      hasReactor: true,
      hasBattery: true,
      hasSuitCharger: true,
      hasCommandConsole: false,
      hasElectrolyzer: false,
      hasSmelter: false,
      hasFabricator: false,
      isLaunchpad: false,
      accentColor: '#0ea5e9',
      center: { x: 268, y: 292 },
      polygon: rectPoly(175, 220, 360, 365),
    },
    {
      id: 'command_hub',
      name: 'Command Hub',
      shortName: 'COMMAND HUB',
      zone: 'core_hab',
      isPressurized: true,
      isCoreHab: true,
      hasScrubber: false,
      hasReactor: false,
      hasBattery: false,
      hasSuitCharger: true,
      hasCommandConsole: true,
      hasElectrolyzer: false,
      hasSmelter: false,
      hasFabricator: false,
      isLaunchpad: false,
      accentColor: '#6366f1',
      center: { x: 500, y: 292 },
      polygon: rectPoly(390, 220, 610, 365),
    },
    {
      id: 'fab_bay',
      name: 'Fabrication Bay',
      shortName: 'FAB BAY',
      zone: 'industrial',
      isPressurized: true,
      isCoreHab: false,
      hasScrubber: false,
      hasReactor: false,
      hasBattery: false,
      hasSuitCharger: false,
      hasCommandConsole: false,
      hasElectrolyzer: true,
      hasSmelter: true,
      hasFabricator: true,
      isLaunchpad: false,
      accentColor: '#a855f7',
      center: { x: 732, y: 292 },
      polygon: rectPoly(640, 220, 825, 365),
    },
    {
      id: 'west_airlock',
      name: 'West EVA Staging',
      shortName: 'WEST AIRLOCK',
      zone: 'airlock_bay',
      isPressurized: true,
      isCoreHab: false,
      hasScrubber: false,
      hasReactor: false,
      hasBattery: false,
      hasSuitCharger: true,
      hasCommandConsole: false,
      hasElectrolyzer: false,
      hasSmelter: false,
      hasFabricator: false,
      isLaunchpad: false,
      accentColor: '#f59e0b',
      center: { x: 308, y: 460 },
      polygon: rectPoly(175, 395, 440, 525),
    },
    {
      id: 'east_airlock',
      name: 'East Cargo Staging',
      shortName: 'EAST AIRLOCK',
      zone: 'airlock_bay',
      isPressurized: true,
      isCoreHab: false,
      hasScrubber: false,
      hasReactor: false,
      hasBattery: false,
      hasSuitCharger: true,
      hasCommandConsole: false,
      hasElectrolyzer: false,
      hasSmelter: false,
      hasFabricator: false,
      isLaunchpad: false,
      accentColor: '#22c55e',
      center: { x: 692, y: 460 },
      polygon: rectPoly(560, 395, 825, 525),
    },
    {
      id: 'ice_crater',
      name: 'Subsurface Ice Crater',
      shortName: 'ICE CRATER',
      zone: 'exterior',
      isPressurized: false,
      isCoreHab: false,
      hasScrubber: false,
      hasReactor: false,
      hasBattery: false,
      hasSuitCharger: false,
      hasCommandConsole: false,
      hasElectrolyzer: false,
      hasSmelter: false,
      hasFabricator: false,
      extractableItem: 'ice',
      isLaunchpad: false,
      accentColor: '#67e8f9',
      center: { x: 82, y: 278 },
      polygon: [
        { x: 32, y: 200 },
        { x: 138, y: 192 },
        { x: 142, y: 360 },
        { x: 35, y: 365 },
        { x: 22, y: 280 },
      ],
    },
    {
      id: 'ore_ridge',
      name: 'Basalt Ore Ridge',
      shortName: 'ORE RIDGE',
      zone: 'exterior',
      isPressurized: false,
      isCoreHab: false,
      hasScrubber: false,
      hasReactor: false,
      hasBattery: false,
      hasSuitCharger: false,
      hasCommandConsole: false,
      hasElectrolyzer: false,
      hasSmelter: false,
      hasFabricator: false,
      extractableItem: 'ore',
      isLaunchpad: false,
      accentColor: '#fb923c',
      center: { x: 82, y: 470 },
      polygon: [
        { x: 32, y: 400 },
        { x: 140, y: 396 },
        { x: 142, y: 540 },
        { x: 35, y: 545 },
        { x: 22, y: 470 },
      ],
    },
    {
      id: 'launchpad',
      name: 'Orbital Launchpad',
      shortName: 'LAUNCHPAD',
      zone: 'exterior',
      isPressurized: false,
      isCoreHab: false,
      hasScrubber: false,
      hasReactor: false,
      hasBattery: false,
      hasSuitCharger: false,
      hasCommandConsole: false,
      hasElectrolyzer: false,
      hasSmelter: false,
      hasFabricator: false,
      isLaunchpad: true,
      accentColor: '#94a3b8',
      center: { x: 920, y: 378 },
      polygon: rectPoly(860, 220, 980, 535),
    },
  ];

  const airlocks: AirlockGeometry[] = [
    // Interior Bulkheads (default: open)
    {
      id: 'door-hab-cmd',
      name: 'Hab Dome Bulkhead',
      fromRoomId: 'hab_dome',
      toRoomId: 'command_hub',
      kind: 'bulkhead',
      defaultState: 'open',
      x: 500,
      y: 208,
      orientation: 'horizontal',
      baseTravelTicks: 1,
    },
    {
      id: 'door-life-cmd',
      name: 'Life-Support Bulkhead',
      fromRoomId: 'life_support',
      toRoomId: 'command_hub',
      kind: 'bulkhead',
      defaultState: 'open',
      x: 375,
      y: 292,
      orientation: 'vertical',
      baseTravelTicks: 1,
    },
    {
      id: 'door-cmd-fab',
      name: 'Fab Bay Bulkhead',
      fromRoomId: 'command_hub',
      toRoomId: 'fab_bay',
      kind: 'bulkhead',
      defaultState: 'open',
      x: 625,
      y: 292,
      orientation: 'vertical',
      baseTravelTicks: 1,
    },
    {
      id: 'door-life-west',
      name: 'West Core Bulkhead',
      fromRoomId: 'life_support',
      toRoomId: 'west_airlock',
      kind: 'bulkhead',
      defaultState: 'open',
      x: 268,
      y: 380,
      orientation: 'horizontal',
      baseTravelTicks: 1,
    },
    {
      id: 'door-cmd-west',
      name: 'SW Command Bulkhead',
      fromRoomId: 'command_hub',
      toRoomId: 'west_airlock',
      kind: 'bulkhead',
      defaultState: 'open',
      x: 415,
      y: 380,
      orientation: 'horizontal',
      baseTravelTicks: 1,
    },
    {
      id: 'door-cmd-east',
      name: 'SE Command Bulkhead',
      fromRoomId: 'command_hub',
      toRoomId: 'east_airlock',
      kind: 'bulkhead',
      defaultState: 'open',
      x: 585,
      y: 380,
      orientation: 'horizontal',
      baseTravelTicks: 1,
    },
    {
      id: 'door-fab-east',
      name: 'East Fab Bulkhead',
      fromRoomId: 'fab_bay',
      toRoomId: 'east_airlock',
      kind: 'bulkhead',
      defaultState: 'open',
      x: 732,
      y: 380,
      orientation: 'horizontal',
      baseTravelTicks: 1,
    },
    {
      id: 'door-west-east',
      name: 'Lower Service Tunnel',
      fromRoomId: 'west_airlock',
      toRoomId: 'east_airlock',
      kind: 'bulkhead',
      defaultState: 'open',
      x: 500,
      y: 460,
      orientation: 'vertical',
      baseTravelTicks: 2,
    },
    // Exterior EVA Airlocks (default: sealed = safe pressurized cycle)
    {
      id: 'eva-life-ice',
      name: 'Ice Crater EVA Airlock',
      fromRoomId: 'life_support',
      toRoomId: 'ice_crater',
      kind: 'eva_airlock',
      defaultState: 'sealed',
      x: 158,
      y: 292,
      orientation: 'vertical',
      baseTravelTicks: 2,
    },
    {
      id: 'eva-west-ore',
      name: 'Ore Ridge EVA Airlock',
      fromRoomId: 'west_airlock',
      toRoomId: 'ore_ridge',
      kind: 'eva_airlock',
      defaultState: 'sealed',
      x: 158,
      y: 460,
      orientation: 'vertical',
      baseTravelTicks: 2,
    },
    {
      id: 'eva-east-pad',
      name: 'Launchpad EVA Airlock',
      fromRoomId: 'east_airlock',
      toRoomId: 'launchpad',
      kind: 'eva_airlock',
      defaultState: 'sealed',
      x: 842,
      y: 460,
      orientation: 'vertical',
      baseTravelTicks: 2,
    },
    // Exterior Surface Trail (always open)
    {
      id: 'trail-ice-ore',
      name: 'West Crater Surface Trail',
      fromRoomId: 'ice_crater',
      toRoomId: 'ore_ridge',
      kind: 'surface_trail',
      defaultState: 'open',
      x: 82,
      y: 380,
      orientation: 'horizontal',
      baseTravelTicks: 2,
    },
  ];

  return {
    width: 1000,
    height: 600,
    solarFarmRect: { x: 675, y: 55, width: 295, height: 100 },
    rooms,
    airlocks,
  };
}

export function isAirlockPassable(airlock: AirlockRuntimeState): boolean {
  if (airlock.kind === 'surface_trail') return true;
  if (airlock.kind === 'eva_airlock') {
    // EVA airlocks cycle safely when sealed, and are freely passable when open/faulted
    return true;
  }
  // Interior bulkhead blocks passage when sealed
  return airlock.state !== 'sealed';
}

export function getAirlockTravelTicks(
  geom: AirlockGeometry,
  runtime: AirlockRuntimeState,
  role: CrewRole,
  asymmetricSpecialties: boolean,
): number {
  if (geom.kind === 'eva_airlock') {
    if (runtime.state !== 'sealed') return 1;
    if (asymmetricSpecialties && role === 'launchpad_ops') return 1;
    return geom.baseTravelTicks;
  }
  return geom.baseTravelTicks;
}

export function getRoomById(topology: OutpostTopology, roomId: RoomId): RoomGeometry {
  const found = topology.rooms.find((r) => r.id === roomId);
  if (!found) throw new Error(`Unknown roomId: ${roomId}`);
  return found;
}

export function getAirlockGeomById(topology: OutpostTopology, airlockId: AirlockId): AirlockGeometry {
  const found = topology.airlocks.find((a) => a.id === airlockId);
  if (!found) throw new Error(`Unknown airlockId: ${airlockId}`);
  return found;
}

export function findConnectingAirlock(
  topology: OutpostTopology,
  a: RoomId,
  b: RoomId,
): AirlockGeometry | undefined {
  return topology.airlocks.find(
    (l) => (l.fromRoomId === a && l.toRoomId === b) || (l.fromRoomId === b && l.toRoomId === a),
  );
}

export function getAdjacentAirlocks(
  topology: OutpostTopology,
  roomId: RoomId,
): AirlockGeometry[] {
  return topology.airlocks.filter((l) => l.fromRoomId === roomId || l.toRoomId === roomId);
}

/**
 * Room-level partial observability:
 * Returns current room plus any adjacent room connected via an open/faulted airlock or surface_trail.
 */
export function getVisibleRoomIds(
  roomId: RoomId,
  airlocks: readonly AirlockRuntimeState[],
): RoomId[] {
  const visible = new Set<RoomId>([roomId]);
  for (const l of airlocks) {
    if (l.fromRoomId !== roomId && l.toRoomId !== roomId) continue;
    if (l.kind === 'surface_trail' || l.state === 'open' || l.state === 'faulted') {
      visible.add(l.fromRoomId === roomId ? l.toRoomId : l.fromRoomId);
    }
  }
  return [...visible];
}

/**
 * Dijkstra shortest path from `start` to `goal` respecting current airlock states.
 * Returns array of RoomIds EXCLUDING `start` and INCLUDING `goal`, or null if unreachable.
 */
export function findShortestPath(
  topology: OutpostTopology,
  airlockStates: ReadonlyMap<AirlockId, AirlockRuntimeState>,
  start: RoomId,
  goal: RoomId,
  role: CrewRole,
  asymmetricSpecialties: boolean,
): RoomId[] | null {
  if (start === goal) return [];

  const dist = new Map<RoomId, number>();
  const prev = new Map<RoomId, RoomId>();
  const visited = new Set<RoomId>();

  for (const r of topology.rooms) {
    dist.set(r.id, r.id === start ? 0 : Infinity);
  }

  while (visited.size < topology.rooms.length) {
    let curr: RoomId | null = null;
    let best = Infinity;
    for (const [id, d] of dist) {
      if (!visited.has(id) && d < best) {
        best = d;
        curr = id;
      }
    }
    if (!curr || !Number.isFinite(best)) break;
    if (curr === goal) break;
    visited.add(curr);

    for (const geom of topology.airlocks) {
      if (geom.fromRoomId !== curr && geom.toRoomId !== curr) continue;
      const runtime = airlockStates.get(geom.id);
      if (!runtime || !isAirlockPassable(runtime)) continue;
      const next = geom.fromRoomId === curr ? geom.toRoomId : geom.fromRoomId;
      if (visited.has(next)) continue;
      const cost = getAirlockTravelTicks(geom, runtime, role, asymmetricSpecialties);
      const cand = best + cost;
      if (cand < (dist.get(next) ?? Infinity)) {
        dist.set(next, cand);
        prev.set(next, curr);
      }
    }
  }

  if (!Number.isFinite(dist.get(goal) ?? Infinity)) return null;

  const path: RoomId[] = [];
  let node: RoomId | undefined = goal;
  while (node && node !== start) {
    path.push(node);
    node = prev.get(node);
  }
  path.reverse();
  return path;
}
