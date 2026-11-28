/**
 * MANOR Cutaway Topology ([0, 1000] x [0, 600]), Personas & Task Catalog
 */

import type {
  AgentId,
  DoorwayGeometry,
  ManorTopology,
  Point2D,
  RoomGeometry,
  RoomId,
  SecretPassageGeometry,
} from './types.ts';

export interface PersonaSpec {
  agentId: AgentId;
  name: string;
  coatName: string;
  color: string;
}

export const MANOR_PERSONAS: readonly PersonaSpec[] = [
  { agentId: 'guest-scarlet', name: 'Lady Scarlet', coatName: 'Scarlet', color: '#d9464f' },
  { agentId: 'guest-cobalt', name: 'Inspector Cobalt', coatName: 'Cobalt', color: '#3b82f6' },
  { agentId: 'guest-emerald', name: 'Dr. Emerald', coatName: 'Emerald', color: '#10b981' },
  { agentId: 'guest-amber', name: 'Prof. Amber', coatName: 'Amber', color: '#f59e0b' },
  { agentId: 'guest-plum', name: 'Countess Plum', coatName: 'Plum', color: '#a855f7' },
  { agentId: 'guest-ivory', name: 'Archivist Ivory', coatName: 'Ivory', color: '#f1ece1' },
  { agentId: 'guest-slate', name: 'Butler Slate', coatName: 'Slate', color: '#64748b' },
] as const;

export const MANOR_ROOMS: readonly RoomGeometry[] = [
  {
    id: 'study',
    name: 'Study',
    shortName: 'Study',
    wing: 'north',
    floorColor: '#7c4a3a',
    accentColor: '#c27d52',
    hasEmergencyBell: false,
    hasDoorLogConsole: false,
    hasFusePanel: false,
    hasBoilerValve: false,
    center: { x: 182, y: 135 },
    polygon: [
      { x: 70, y: 55 },
      { x: 295, y: 55 },
      { x: 295, y: 215 },
      { x: 70, y: 215 },
    ],
    landmarkLabel: 'Hearth & Writing Desk',
  },
  {
    id: 'library',
    name: 'Library',
    shortName: 'Library',
    wing: 'north',
    floorColor: '#8b3a3a',
    accentColor: '#d9a45b',
    hasEmergencyBell: false,
    hasDoorLogConsole: false,
    hasFusePanel: false,
    hasBoilerValve: false,
    center: { x: 500, y: 135 },
    polygon: [
      { x: 315, y: 55 },
      { x: 685, y: 55 },
      { x: 685, y: 215 },
      { x: 315, y: 215 },
    ],
    landmarkLabel: 'Mahogany Stacks',
  },
  {
    id: 'conservatory',
    name: 'Conservatory',
    shortName: 'Conservatory',
    wing: 'north',
    floorColor: '#4f8a6e',
    accentColor: '#8bd1a8',
    hasEmergencyBell: false,
    hasDoorLogConsole: false,
    hasFusePanel: false,
    hasBoilerValve: false,
    center: { x: 818, y: 135 },
    polygon: [
      { x: 705, y: 55 },
      { x: 930, y: 55 },
      { x: 930, y: 215 },
      { x: 705, y: 215 },
    ],
    landmarkLabel: 'Moonlit Glasshouse',
  },
  {
    id: 'dining_hall',
    name: 'Dining Hall',
    shortName: 'Dining',
    wing: 'central',
    floorColor: '#9b6b43',
    accentColor: '#e2c08d',
    hasEmergencyBell: false,
    hasDoorLogConsole: false,
    hasFusePanel: false,
    hasBoilerValve: false,
    center: { x: 190, y: 320 },
    polygon: [
      { x: 70, y: 235 },
      { x: 310, y: 235 },
      { x: 310, y: 405 },
      { x: 70, y: 405 },
    ],
    landmarkLabel: 'Banquet Chandelier',
  },
  {
    id: 'grand_foyer',
    name: 'Grand Foyer',
    shortName: 'Foyer',
    wing: 'central',
    floorColor: '#d4b483',
    accentColor: '#f6d365',
    hasEmergencyBell: true,
    hasDoorLogConsole: false,
    hasFusePanel: false,
    hasBoilerValve: false,
    center: { x: 500, y: 320 },
    polygon: [
      { x: 330, y: 235 },
      { x: 670, y: 235 },
      { x: 670, y: 405 },
      { x: 330, y: 405 },
    ],
    landmarkLabel: 'Emergency Bell & Parquet',
  },
  {
    id: 'kitchen',
    name: 'Kitchen',
    shortName: 'Kitchen',
    wing: 'central',
    floorColor: '#5d6b73',
    accentColor: '#d4845a',
    hasEmergencyBell: false,
    hasDoorLogConsole: false,
    hasFusePanel: false,
    hasBoilerValve: false,
    center: { x: 810, y: 320 },
    polygon: [
      { x: 690, y: 235 },
      { x: 930, y: 235 },
      { x: 930, y: 405 },
      { x: 690, y: 405 },
    ],
    landmarkLabel: 'Copper Range & Pantry',
  },
  {
    id: 'cellar_vault',
    name: 'Cellar Vault',
    shortName: 'Cellar',
    wing: 'basement',
    floorColor: '#5a5468',
    accentColor: '#9c8db8',
    hasEmergencyBell: false,
    hasDoorLogConsole: false,
    hasFusePanel: false,
    hasBoilerValve: true,
    center: { x: 308, y: 495 },
    polygon: [
      { x: 130, y: 425 },
      { x: 485, y: 425 },
      { x: 485, y: 565 },
      { x: 130, y: 565 },
    ],
    landmarkLabel: 'Vintage Casks & Boiler Valve B',
  },
  {
    id: 'clockwork_room',
    name: 'Clockwork Room',
    shortName: 'Clockwork',
    wing: 'basement',
    floorColor: '#8c6d3f',
    accentColor: '#e5b95c',
    hasEmergencyBell: false,
    hasDoorLogConsole: true,
    hasFusePanel: true,
    hasBoilerValve: true,
    center: { x: 692, y: 495 },
    polygon: [
      { x: 515, y: 425 },
      { x: 870, y: 425 },
      { x: 870, y: 565 },
      { x: 515, y: 565 },
    ],
    landmarkLabel: 'Door-Log Console, Fuse & Boiler Valve A',
  },
] as const;

export const MANOR_DOORWAYS: readonly DoorwayGeometry[] = [
  { id: 'door-study-library', fromRoomId: 'study', toRoomId: 'library', x: 305, y: 135, orientation: 'vertical' },
  { id: 'door-library-conservatory', fromRoomId: 'library', toRoomId: 'conservatory', x: 695, y: 135, orientation: 'vertical' },
  { id: 'door-study-dining', fromRoomId: 'study', toRoomId: 'dining_hall', x: 185, y: 225, orientation: 'horizontal' },
  { id: 'door-library-foyer', fromRoomId: 'library', toRoomId: 'grand_foyer', x: 500, y: 225, orientation: 'horizontal' },
  { id: 'door-conservatory-kitchen', fromRoomId: 'conservatory', toRoomId: 'kitchen', x: 815, y: 225, orientation: 'horizontal' },
  { id: 'door-dining-foyer', fromRoomId: 'dining_hall', toRoomId: 'grand_foyer', x: 320, y: 320, orientation: 'vertical' },
  { id: 'door-foyer-kitchen', fromRoomId: 'grand_foyer', toRoomId: 'kitchen', x: 680, y: 320, orientation: 'vertical' },
  { id: 'door-dining-cellar', fromRoomId: 'dining_hall', toRoomId: 'cellar_vault', x: 220, y: 415, orientation: 'horizontal' },
  { id: 'door-foyer-clockwork', fromRoomId: 'grand_foyer', toRoomId: 'clockwork_room', x: 590, y: 415, orientation: 'horizontal' },
  { id: 'door-cellar-clockwork', fromRoomId: 'cellar_vault', toRoomId: 'clockwork_room', x: 500, y: 495, orientation: 'vertical' },
] as const;

export const MANOR_SECRET_PASSAGES: readonly SecretPassageGeometry[] = [
  {
    id: 'secret-library-cellar',
    name: 'Rotating Bookcase Chute',
    fromRoomId: 'library',
    toRoomId: 'cellar_vault',
    waypoints: [
      { x: 420, y: 115 },
      { x: 365, y: 270 },
      { x: 345, y: 470 },
    ],
    publicShortestHops: 3,
  },
  {
    id: 'secret-study-conservatory',
    name: 'Attic Cornice Crawlway',
    fromRoomId: 'study',
    toRoomId: 'conservatory',
    waypoints: [
      { x: 182, y: 80 },
      { x: 500, y: 32 },
      { x: 818, y: 80 },
    ],
    publicShortestHops: 2,
  },
  {
    id: 'secret-kitchen-clockwork',
    name: 'Dumbwaiter Shaft',
    fromRoomId: 'kitchen',
    toRoomId: 'clockwork_room',
    waypoints: [
      { x: 845, y: 355 },
      { x: 865, y: 420 },
      { x: 785, y: 485 },
    ],
    publicShortestHops: 2,
  },
] as const;

export function buildManorTopology(includeSecretPassages: boolean): ManorTopology {
  return {
    width: 1000,
    height: 600,
    rooms: MANOR_ROOMS.map((r) => ({
      ...r,
      center: { ...r.center },
      polygon: r.polygon.map((p) => ({ ...p })),
    })),
    doorways: MANOR_DOORWAYS.map((d) => ({ ...d })),
    secretPassages: includeSecretPassages
      ? MANOR_SECRET_PASSAGES.map((p) => ({
          ...p,
          waypoints: p.waypoints.map((w) => ({ ...w })),
        }))
      : [],
  };
}

const ROOM_BY_ID: Record<RoomId, RoomGeometry> = Object.fromEntries(
  MANOR_ROOMS.map((r) => [r.id, r]),
) as Record<RoomId, RoomGeometry>;

export function getRoomGeometry(roomId: RoomId): RoomGeometry {
  return ROOM_BY_ID[roomId];
}

const PUBLIC_ADJ: Record<RoomId, RoomId[]> = {
  grand_foyer: [],
  library: [],
  conservatory: [],
  kitchen: [],
  dining_hall: [],
  cellar_vault: [],
  clockwork_room: [],
  study: [],
};

for (const d of MANOR_DOORWAYS) {
  PUBLIC_ADJ[d.fromRoomId].push(d.toRoomId);
  PUBLIC_ADJ[d.toRoomId].push(d.fromRoomId);
}

for (const key of Object.keys(PUBLIC_ADJ) as RoomId[]) {
  PUBLIC_ADJ[key].sort();
}

export function getPublicAdjacentRooms(roomId: RoomId): readonly RoomId[] {
  return PUBLIC_ADJ[roomId];
}

export function arePubliclyAdjacent(a: RoomId, b: RoomId): boolean {
  return PUBLIC_ADJ[a].includes(b);
}

export function getSecretPassageBetween(a: RoomId, b: RoomId): SecretPassageGeometry | null {
  for (const p of MANOR_SECRET_PASSAGES) {
    if ((p.fromRoomId === a && p.toRoomId === b) || (p.fromRoomId === b && p.toRoomId === a)) {
      return p;
    }
  }
  return null;
}

export function getSecretNeighbors(roomId: RoomId): SecretPassageGeometry[] {
  return MANOR_SECRET_PASSAGES.filter((p) => p.fromRoomId === roomId || p.toRoomId === roomId);
}

/**
 * Deterministic BFS shortest path using ONLY public doorways.
 * Returns array of rooms starting AFTER `from` and ending at `to` (empty if from === to).
 */
export function publicShortestPath(from: RoomId, to: RoomId): RoomId[] {
  if (from === to) return [];
  const visited = new Set<RoomId>([from]);
  const parent = new Map<RoomId, RoomId>();
  const queue: RoomId[] = [from];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const next of PUBLIC_ADJ[cur]) {
      if (visited.has(next)) continue;
      visited.add(next);
      parent.set(next, cur);
      if (next === to) {
        const path: RoomId[] = [];
        let node: RoomId | undefined = to;
        while (node && node !== from) {
          path.push(node);
          node = parent.get(node);
        }
        path.reverse();
        return path;
      }
      queue.push(next);
    }
  }
  return [];
}

/** Exact minimum public-doorway hops between two rooms */
export function publicDistance(a: RoomId, b: RoomId): number {
  return publicShortestPath(a, b).length;
}

/**
 * Deterministic BFS shortest path allowing Saboteur secret passages.
 */
export function saboteurShortestPath(
  from: RoomId,
  to: RoomId,
  allowSecretPassages: boolean,
): Array<{ roomId: RoomId; viaSecret: boolean }> {
  if (from === to) return [];
  const visited = new Set<RoomId>([from]);
  const parent = new Map<RoomId, { prev: RoomId; viaSecret: boolean }>();
  const queue: RoomId[] = [from];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const neighbors: Array<{ roomId: RoomId; viaSecret: boolean }> = PUBLIC_ADJ[cur].map((r) => ({
      roomId: r,
      viaSecret: false,
    }));
    if (allowSecretPassages) {
      for (const sp of getSecretNeighbors(cur)) {
        const dest = sp.fromRoomId === cur ? sp.toRoomId : sp.fromRoomId;
        neighbors.push({ roomId: dest, viaSecret: true });
      }
    }
    for (const n of neighbors) {
      if (visited.has(n.roomId)) continue;
      visited.add(n.roomId);
      parent.set(n.roomId, { prev: cur, viaSecret: n.viaSecret });
      if (n.roomId === to) {
        const path: Array<{ roomId: RoomId; viaSecret: boolean }> = [];
        let node: RoomId = to;
        while (node !== from) {
          const step = parent.get(node)!;
          path.push({ roomId: node, viaSecret: step.viaSecret });
          node = step.prev;
        }
        path.reverse();
        return path;
      }
      queue.push(n.roomId);
    }
  }
  return [];
}

/** Deterministic circular/grid seat slot inside a room for crisp non-overlapping rendering */
const SEAT_OFFSETS: readonly Point2D[] = [
  { x: 0, y: 0 },
  { x: -52, y: -22 },
  { x: 52, y: -22 },
  { x: -52, y: 26 },
  { x: 52, y: 26 },
  { x: 0, y: -38 },
  { x: 0, y: 38 },
];

export function getAgentRoomPosition(roomId: RoomId, seatIndex: number): Point2D {
  const room = ROOM_BY_ID[roomId];
  const offset = SEAT_OFFSETS[seatIndex % SEAT_OFFSETS.length]!;
  return {
    x: Math.round(room.center.x + offset.x),
    y: Math.round(room.center.y + offset.y),
  };
}

// ---------------------------------------------------------------------------
// Multi-Step Estate Restoration Task Pool
// ---------------------------------------------------------------------------

export interface TaskTemplate {
  code: string;
  title: string;
  steps: Array<{ roomId: RoomId; label: string }>;
}

export const TASK_CATALOG: readonly TaskTemplate[] = [
  {
    code: 'astral_orrery',
    title: 'Wind the Astral Orrery',
    steps: [
      { roomId: 'study', label: 'Retrieve brass star chart in Study' },
      { roomId: 'clockwork_room', label: 'Calibrate orrery gears in Clockwork Room' },
    ],
  },
  {
    code: 'crimson_folios',
    title: 'Catalog Crimson Folios',
    steps: [
      { roomId: 'library', label: 'Sort gilded volumes in Library' },
      { roomId: 'study', label: 'Log folio index at Study desk' },
    ],
  },
  {
    code: 'moonlit_orchids',
    title: 'Prune Moonlit Orchids',
    steps: [
      { roomId: 'conservatory', label: 'Trim rare orchids in Conservatory' },
      { roomId: 'kitchen', label: 'Steep botanical tonic in Kitchen' },
    ],
  },
  {
    code: 'silver_service',
    title: 'Polish Silver Service',
    steps: [
      { roomId: 'dining_hall', label: 'Collect tarnished candelabra in Dining Hall' },
      { roomId: 'kitchen', label: 'Buff silver at Kitchen pantry' },
    ],
  },
  {
    code: 'vintage_casks',
    title: 'Seal Vintage Casks',
    steps: [
      { roomId: 'cellar_vault', label: 'Wax-seal reserve casks in Cellar Vault' },
      { roomId: 'dining_hall', label: 'Deliver tasting decanter to Dining Hall' },
    ],
  },
  {
    code: 'pendulum_escapement',
    title: 'Calibrate Pendulum Escapement',
    steps: [
      { roomId: 'clockwork_room', label: 'Oil master pendulum in Clockwork Room' },
      { roomId: 'library', label: 'Synchronize mantel chime in Library' },
    ],
  },
  {
    code: 'botanical_specimens',
    title: 'Press Botanical Specimens',
    steps: [
      { roomId: 'conservatory', label: 'Gather pressed ferns in Conservatory' },
      { roomId: 'library', label: 'Bind specimen plates in Library' },
    ],
  },
  {
    code: 'vault_ledger',
    title: 'Audit Estate Vault Ledger',
    steps: [
      { roomId: 'cellar_vault', label: 'Inspect estate deeds in Cellar Vault' },
      { roomId: 'study', label: 'Countersign vault ledger in Study' },
    ],
  },
  {
    code: 'hearth_kettle',
    title: 'Stoke Hearth & Tea Service',
    steps: [
      { roomId: 'kitchen', label: 'Brew midnight tea on Kitchen copper stove' },
      { roomId: 'dining_hall', label: 'Set porcelain service in Dining Hall' },
    ],
  },
  {
    code: 'foyer_chandelier',
    title: 'Inspect Foyer Chandelier',
    steps: [
      { roomId: 'grand_foyer', label: 'Check winch chain in Grand Foyer' },
      { roomId: 'clockwork_room', label: 'Tighten counterweight in Clockwork Room' },
    ],
  },
  {
    code: 'greenhouse_louvers',
    title: 'Balance Glasshouse Louvers',
    steps: [
      { roomId: 'conservatory', label: 'Unstick roof vents in Conservatory' },
      { roomId: 'cellar_vault', label: 'Adjust steam damper in Cellar Vault' },
    ],
  },
  {
    code: 'banquet_inventory',
    title: 'Verify Banquet Inventory',
    steps: [
      { roomId: 'dining_hall', label: 'Count crystal goblets in Dining Hall' },
      { roomId: 'library', label: 'File inventory slip in Library' },
    ],
  },
] as const;
