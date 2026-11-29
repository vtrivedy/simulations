import {
  AGENT_IDS,
  MAP_HEIGHT,
  MAP_WIDTH,
  MP_PER_TICK,
  RADIO_RADIUS_BASE,
  RADIO_RADIUS_LOW_RELAY,
  RADIO_RADIUS_RIDGE_RELAY,
  RADIO_RADIUS_WALKIE,
} from './types.ts';
import type { AgentId, Coord, RadioStatus, TerrainType } from './types.ts';

export const DIRS_4: readonly Coord[] = [
  { x: 0, y: -1 }, // N
  { x: 1, y: 0 },  // E
  { x: 0, y: 1 },  // S
  { x: -1, y: 0 }, // W
];

export function inBounds(x: number, y: number): boolean {
  return x >= 0 && x < MAP_WIDTH && y >= 0 && y < MAP_HEIGHT;
}

export function tileIdx(x: number, y: number): number {
  return y * MAP_WIDTH + x;
}

export function idxToCoord(idx: number): Coord {
  return { x: idx % MAP_WIDTH, y: Math.floor(idx / MAP_WIDTH) };
}

export function euclid(a: Coord, b: Coord): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function manhattan(a: Coord, b: Coord): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

const SECTOR_COLS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;

export function sectorOf(x: number, y: number): string {
  const cx = Math.max(0, Math.min(5, Math.floor(x / 8)));
  const cy = Math.max(0, Math.min(5, Math.floor(y / 8)));
  return `${SECTOR_COLS[cx]!}${cy + 1}`;
}

export function parseSectorBounds(
  sector: string,
): { x0: number; y0: number; x1: number; y1: number } | null {
  const m = /^([A-Fa-f])([1-6])$/.exec(sector.trim());
  if (!m) return null;
  const col = m[1]!.toUpperCase().charCodeAt(0) - 65;
  const row = Number(m[2]!) - 1;
  return {
    x0: col * 8,
    y0: row * 8,
    x1: col * 8 + 7,
    y1: row * 8 + 7,
  };
}

export function tileMoveMp(
  terrain: TerrainType,
  hasTrail: boolean,
  hasBridge: boolean,
  pavingTrail: boolean,
): number | null {
  if (hasBridge) return 1;
  if (terrain === 'water' || terrain === 'cliff') return null;
  if (hasTrail) return 1;
  if (terrain === 'meadow') return pavingTrail ? 4 : 2;
  if (terrain === 'woods') return pavingTrail ? 6 : 4;
  return 4; // floodplain or ridge
}

export interface PathResult {
  path: Coord[];
  totalMp: number;
  estTicks: number;
}

interface HeapNode {
  idx: number;
  f: number;
  h: number;
  y: number;
  x: number;
}

function heapLess(a: HeapNode, b: HeapNode): boolean {
  if (a.f !== b.f) return a.f < b.f;
  if (a.h !== b.h) return a.h < b.h;
  if (a.y !== b.y) return a.y < b.y;
  return a.x < b.x;
}

class MinHeap {
  private data: HeapNode[] = [];

  get size(): number {
    return this.data.length;
  }

  push(node: HeapNode): void {
    const d = this.data;
    d.push(node);
    let i = d.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapLess(d[i]!, d[p]!)) {
        const tmp = d[i]!;
        d[i] = d[p]!;
        d[p] = tmp;
        i = p;
      } else {
        break;
      }
    }
  }

  pop(): HeapNode | undefined {
    const d = this.data;
    if (d.length === 0) return undefined;
    const top = d[0]!;
    const last = d.pop()!;
    if (d.length > 0) {
      d[0] = last;
      let i = 0;
      const n = d.length;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let best = i;
        if (l < n && heapLess(d[l]!, d[best]!)) best = l;
        if (r < n && heapLess(d[r]!, d[best]!)) best = r;
        if (best !== i) {
          const tmp = d[i]!;
          d[i] = d[best]!;
          d[best] = tmp;
          i = best;
        } else {
          break;
        }
      }
    }
    return top;
  }
}

/**
 * Deterministic zero-leak A* strictly over an agent's own knownMap.
 * Unseen tiles (`knownMask[i] === 0`) are treated as optimistic passable tiles costing 2 MP.
 */
export function findPathKnownMap(
  start: Coord,
  goals: readonly Coord[],
  knownMask: Uint8Array,
  knownTerrain: readonly (TerrainType | null)[],
  knownTrails: Uint8Array,
  knownBridgedWater: Uint8Array,
  pavingTrail = false,
): PathResult | null {
  if (goals.length === 0) return null;
  const startIdx = tileIdx(start.x, start.y);
  const goalSet = new Set<number>();
  for (const g of goals) {
    if (inBounds(g.x, g.y)) goalSet.add(tileIdx(g.x, g.y));
  }
  if (goalSet.size === 0) return null;
  if (goalSet.has(startIdx)) {
    return { path: [], totalMp: 0, estTicks: 0 };
  }

  const size = MAP_WIDTH * MAP_HEIGHT;
  const gScore = new Int32Array(size);
  gScore.fill(0x3fffffff);
  const cameFrom = new Int32Array(size);
  cameFrom.fill(-1);
  const closed = new Uint8Array(size);

  const heuristic = (x: number, y: number): number => {
    let best = 0x3fffffff;
    for (const g of goals) {
      const d = Math.abs(x - g.x) + Math.abs(y - g.y);
      if (d < best) best = d;
    }
    return best;
  };

  gScore[startIdx] = 0;
  const open = new MinHeap();
  const h0 = heuristic(start.x, start.y);
  open.push({ idx: startIdx, f: h0, h: h0, y: start.y, x: start.x });

  while (open.size > 0) {
    const cur = open.pop()!;
    if (closed[cur.idx] === 1) continue;
    closed[cur.idx] = 1;

    if (goalSet.has(cur.idx)) {
      const rev: Coord[] = [];
      let p = cur.idx;
      while (p !== startIdx && p !== -1) {
        rev.push(idxToCoord(p));
        p = cameFrom[p]!;
      }
      rev.reverse();
      const totalMp = gScore[cur.idx]!;
      return {
        path: rev,
        totalMp,
        estTicks: Math.ceil(totalMp / MP_PER_TICK),
      };
    }

    const curG = gScore[cur.idx]!;
    for (const dir of DIRS_4) {
      const nx = cur.x + dir.x;
      const ny = cur.y + dir.y;
      if (!inBounds(nx, ny)) continue;
      const nIdx = tileIdx(nx, ny);
      if (closed[nIdx] === 1) continue;

      let stepCost: number | null;
      if (knownMask[nIdx] === 0) {
        stepCost = 2; // optimistic unseen tile (zero leak!)
      } else {
        const terr = knownTerrain[nIdx];
        if (!terr) {
          stepCost = 2;
        } else {
          stepCost = tileMoveMp(
            terr,
            knownTrails[nIdx] === 1,
            knownBridgedWater[nIdx] === 1,
            pavingTrail,
          );
        }
      }
      if (stepCost === null) continue;

      const tentativeG = curG + stepCost;
      if (tentativeG < gScore[nIdx]!) {
        gScore[nIdx] = tentativeG;
        cameFrom[nIdx] = cur.idx;
        const h = heuristic(nx, ny);
        open.push({ idx: nIdx, f: tentativeG + h, h, y: ny, x: nx });
      }
    }
  }

  return null;
}

/**
 * Deterministic BFS to find the nearest dry passable tile when a Floodplain surges under a Ranger.
 * Tie-break order: BFS distance, then N, E, S, W exploration order.
 */
export function findNearestDryPassable(
  start: Coord,
  terrain: readonly (readonly TerrainType[])[],
  bridgedWater: Uint8Array,
): Coord {
  const visited = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);
  const queue: Coord[] = [start];
  visited[tileIdx(start.x, start.y)] = 1;

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const t = terrain[cur.y]![cur.x]!;
    const bridged = bridgedWater[tileIdx(cur.x, cur.y)] === 1;
    if (bridged || (t !== 'water' && t !== 'cliff')) {
      return cur;
    }
    for (const dir of DIRS_4) {
      const nx = cur.x + dir.x;
      const ny = cur.y + dir.y;
      if (!inBounds(nx, ny)) continue;
      const nIdx = tileIdx(nx, ny);
      if (visited[nIdx] === 1) continue;
      visited[nIdx] = 1;
      queue.push({ x: nx, y: ny });
    }
  }
  return start;
}

export interface InfraNodeInput {
  id: string;
  x: number;
  y: number;
  radius: number;
  active: boolean; // false if jammed or unbuilt
}

export interface RadioTopologyResult {
  baseMeshIds: Set<string>;
  linkedBeaconIds: Set<string>;
  beaconMeshGap: Record<string, number>;
  radioEdges: { from: Coord; to: Coord; kind: 'mesh' | 'beacon_link' | 'jammed_cut' }[];
  commsComponents: AgentId[][];
  agentRadioStatus: Record<AgentId, RadioStatus>;
  agentConnectedTeammates: Record<AgentId, AgentId[]>;
  agentInBaseMesh: Record<AgentId, boolean>;
}

export function computeRadioTopology(
  base: Coord,
  relays: readonly { id: string; x: number; y: number; onRidge: boolean; built: boolean; jammed: boolean }[],
  beacons: readonly { id: string; x: number; y: number; calibrated: boolean; state: string }[],
  agents: Record<AgentId, { x: number; y: number }>,
): RadioTopologyResult {
  const infra: InfraNodeInput[] = [
    { id: 'BASE', x: base.x, y: base.y, radius: RADIO_RADIUS_BASE, active: true },
  ];
  for (const r of relays) {
    if (!r.built) continue;
    infra.push({
      id: r.id,
      x: r.x,
      y: r.y,
      radius: r.onRidge ? RADIO_RADIUS_RIDGE_RELAY : RADIO_RADIUS_LOW_RELAY,
      active: !r.jammed,
    });
  }

  // Adjacency among active infrastructure nodes
  const activeNodes = infra.filter((n) => n.active);
  const adj = new Map<string, InfraNodeInput[]>();
  for (const n of activeNodes) adj.set(n.id, []);

  const radioEdges: { from: Coord; to: Coord; kind: 'mesh' | 'beacon_link' | 'jammed_cut' }[] = [];

  for (let i = 0; i < activeNodes.length; i++) {
    for (let j = i + 1; j < activeNodes.length; j++) {
      const a = activeNodes[i]!;
      const b = activeNodes[j]!;
      if (euclid(a, b) <= Math.max(a.radius, b.radius) + 1e-9) {
        adj.get(a.id)!.push(b);
        adj.get(b.id)!.push(a);
      }
    }
  }

  // BFS from BASE to find Live Valley Radio Mesh M
  const baseMeshIds = new Set<string>(['BASE']);
  const q: InfraNodeInput[] = [activeNodes[0]!];
  while (q.length > 0) {
    const cur = q.shift()!;
    for (const nxt of adj.get(cur.id) ?? []) {
      if (!baseMeshIds.has(nxt.id)) {
        baseMeshIds.add(nxt.id);
        q.push(nxt);
      }
    }
  }

  // Emit mesh edges (only between nodes in BASE mesh)
  for (let i = 0; i < activeNodes.length; i++) {
    for (let j = i + 1; j < activeNodes.length; j++) {
      const a = activeNodes[i]!;
      const b = activeNodes[j]!;
      if (
        baseMeshIds.has(a.id) &&
        baseMeshIds.has(b.id) &&
        euclid(a, b) <= Math.max(a.radius, b.radius) + 1e-9
      ) {
        radioEdges.push({ from: { x: a.x, y: a.y }, to: { x: b.x, y: b.y }, kind: 'mesh' });
      }
    }
  }

  // Emit jammed_cut visual edges for jammed relays touching the mesh or other relays
  for (const r of infra) {
    if (r.active) continue;
    for (const other of infra) {
      if (other.id === r.id) continue;
      if (euclid(r, other) <= Math.max(r.radius, other.radius) + 1e-9) {
        if (other.active && baseMeshIds.has(other.id)) {
          radioEdges.push({
            from: { x: other.x, y: other.y },
            to: { x: r.x, y: r.y },
            kind: 'jammed_cut',
          });
        }
      }
    }
  }

  // Beacon linkage & mesh gap
  const meshNodes = activeNodes.filter((n) => baseMeshIds.has(n.id));
  const linkedBeaconIds = new Set<string>();
  const beaconMeshGap: Record<string, number> = {};

  for (const b of beacons) {
    let bestGap = Infinity;
    let bestProvider: InfraNodeInput | null = null;
    for (const node of meshNodes) {
      const d = euclid(b, node);
      const gap = d - node.radius;
      if (gap < bestGap) {
        bestGap = gap;
        bestProvider = node;
      }
    }
    if (bestGap <= 1e-9 && bestProvider) {
      linkedBeaconIds.add(b.id);
      beaconMeshGap[b.id] = 0;
      if (b.calibrated && b.state !== 'submerged') {
        radioEdges.push({
          from: { x: bestProvider.x, y: bestProvider.y },
          to: { x: b.x, y: b.y },
          kind: 'beacon_link',
        });
      }
    } else {
      beaconMeshGap[b.id] = Math.max(1, Math.ceil(bestGap));
    }
  }

  // Comms Graph G_comms: active infrastructure nodes + 5 rangers
  const allVerts: string[] = [...activeNodes.map((n) => n.id), ...AGENT_IDS];
  const gAdj = new Map<string, string[]>();
  for (const v of allVerts) gAdj.set(v, []);

  // Infra-infra edges
  for (const [id, nbrs] of adj.entries()) {
    for (const nbr of nbrs) gAdj.get(id)!.push(nbr.id);
  }
  // Agent-infra edges
  for (const aId of AGENT_IDS) {
    const aPos = agents[aId];
    for (const node of activeNodes) {
      if (euclid(aPos, node) <= node.radius + 1e-9) {
        gAdj.get(aId)!.push(node.id);
        gAdj.get(node.id)!.push(aId);
      }
    }
  }
  // Agent-agent walkie edges
  for (let i = 0; i < AGENT_IDS.length; i++) {
    for (let j = i + 1; j < AGENT_IDS.length; j++) {
      const a1 = AGENT_IDS[i]!;
      const a2 = AGENT_IDS[j]!;
      if (euclid(agents[a1], agents[a2]) <= RADIO_RADIUS_WALKIE + 1e-9) {
        gAdj.get(a1)!.push(a2);
        gAdj.get(a2)!.push(a1);
      }
    }
  }

  // Connected components of G_comms
  const visited = new Set<string>();
  const commsComponents: AgentId[][] = [];
  const agentInBaseMesh: Record<AgentId, boolean> = {
    alder: false,
    birch: false,
    cedar: false,
    delta: false,
    ember: false,
  };
  const agentRadioStatus: Record<AgentId, RadioStatus> = {
    alder: 'OFF_GRID',
    birch: 'OFF_GRID',
    cedar: 'OFF_GRID',
    delta: 'OFF_GRID',
    ember: 'OFF_GRID',
  };
  const agentConnectedTeammates: Record<AgentId, AgentId[]> = {
    alder: [],
    birch: [],
    cedar: [],
    delta: [],
    ember: [],
  };

  for (const v of allVerts) {
    if (visited.has(v)) continue;
    const comp: string[] = [];
    const bfs: string[] = [v];
    visited.add(v);
    while (bfs.length > 0) {
      const cur = bfs.shift()!;
      comp.push(cur);
      for (const nxt of gAdj.get(cur) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          bfs.push(nxt);
        }
      }
    }
    const compAgents = AGENT_IDS.filter((id) => comp.includes(id));
    if (compAgents.length === 0) continue;
    commsComponents.push(compAgents);
    const hasBase = comp.includes('BASE');
    for (const aId of compAgents) {
      agentInBaseMesh[aId] = hasBase;
      const others = compAgents.filter((o) => o !== aId);
      agentConnectedTeammates[aId] = others;
      if (hasBase) {
        agentRadioStatus[aId] = 'BASE_MESH';
      } else if (others.length > 0) {
        agentRadioStatus[aId] = 'LOCAL_WALKIE';
      } else {
        agentRadioStatus[aId] = 'OFF_GRID';
      }
    }
  }

  return {
    baseMeshIds,
    linkedBeaconIds,
    beaconMeshGap,
    radioEdges,
    commsComponents,
    agentRadioStatus,
    agentConnectedTeammates,
    agentInBaseMesh,
  };
}
