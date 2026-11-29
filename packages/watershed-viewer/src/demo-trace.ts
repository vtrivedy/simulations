import { AGENT_IDS } from './palette';
import { buildLoadedTrace } from './trace-loader';
import type {
  AgentId,
  AgentTickState,
  BeaconDef,
  BeaconTickState,
  BridgeTickState,
  CacheDef,
  Coord,
  CrossingDef,
  DepotTickState,
  LoadedTrace,
  OverlookDef,
  RadioEdge,
  RadioPulse,
  RelayTickState,
  RoundDecisionSnapshot,
  SyncHold,
  Telegraph,
  TerrainType,
  TraceHeader,
  TraceRecord,
  TraceSummary,
  VisualEvent,
} from './types';

/**
 * Builds a rich, 100% deterministic watershed-1.0 embedded demo trace (201 ticks, 20 rounds)
 * showcasing every WATERSHED mechanic: Fog of War, Off-Grid Lantern Bubble & Tick-10 Merge,
 * Mini Motorways Trails parting Pine Woods, 1- & 2-Agent Bridges + Steel Truss Bracing,
 * 2x3 Depots & 2x2 Caches, Ridge Relay Mesh + Storm Outage & Repair, 2 Meltwater Surges,
 * and a Firewatch Golden-Hour Summit Finale.
 */
export function createEmbeddedDemoTrace(): LoadedTrace {
  const W = 48;
  const H = 48;
  const terrain: TerrainType[][] = Array.from({ length: H }, () =>
    Array.from({ length: W }, () => 'meadow' as TerrainType),
  );
  const basinWave: (0 | 1 | 2)[][] = Array.from({ length: H }, () =>
    Array.from({ length: W }, () => 0 as 0 | 1 | 2),
  );

  // 1. Sculpt organic 48x48 Alpine Watershed Valley (curved ridges, meandering rivers, natural canyon spurs)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const edgeNoise = Math.sin(x * 0.35 + y * 0.25) * 0.9;
      if (y <= 1 + Math.max(0, edgeNoise) || x <= 1 || x >= W - 2 || y >= H - 1) {
        terrain[y][x] = 'cliff';
        continue;
      }

      // Northern Summit Highland Plateau with organic contoured southern rim
      const northRim = 11.5 + Math.sin(x * 0.22) * 1.3 + Math.cos(x * 0.11) * 0.8;
      if (y <= northRim) {
        terrain[y][x] = 'ridge';
      }

      // Organic Alpine Canyon Spine dividing West vs East wings (with Mist Gorge pass at y=21..23)
      const spineCenter = 24 + Math.sin(y * 0.35) * 1.1;
      const spineW = 1.6 + Math.cos(y * 0.45) * 0.6;
      if (y >= 15 && y <= 28 && Math.abs(x - spineCenter) <= spineW && !(y >= 20 && y <= 23)) {
        terrain[y][x] = 'cliff';
      }

      // Curved Western, Eastern, and Redstone Highland Ridge Spurs (organic ellipses!)
      const dWest = Math.hypot((x - 15.8) / 3.4, (y - 26.2) / 5.4);
      const dEast = Math.hypot((x - 32.2) / 3.4, (y - 25.5) / 5.4);
      const dRed = Math.hypot((x - 24) / 4.8, (y - 32.8) / 2.3);
      if (dWest <= 1.0 + Math.sin(x * 0.6 + y * 0.4) * 0.14 || dEast <= 1.0 + Math.cos(x * 0.5 - y * 0.4) * 0.14 || dRed <= 1.0) {
        terrain[y][x] = 'ridge';
      }

      // Natural Pine Woods groves across foothills & mid-valley
      const n1 = Math.sin(x * 0.38 + y * 0.26) + Math.cos(x * 0.21 - y * 0.34);
      if (terrain[y][x] === 'meadow' && y >= 13 && y <= 41 && n1 > 0.36) {
        terrain[y][x] = 'woods';
      }
    }
  }

  // Carve Glacial River Forks:
  // Upper North River running E-W at y = 13..14 (separating North High Plateau — requires Main Crossings!)
  for (let x = 2; x < W - 2; x++) {
    const ry = 13 + Math.round(Math.sin(x * 0.22) * 1.1);
    terrain[ry][x] = 'water';
    terrain[ry + 1][x] = 'water';
  }
  // West Fork flowing south along x ~ 11..12 from y = 14..38
  for (let y = 14; y <= 39; y++) {
    const rx = 11 + Math.round(Math.sin(y * 0.28) * 1.2);
    terrain[y][rx] = 'water';
  }
  // East Fork flowing south along x ~ 36..37 from y = 14..39
  for (let y = 14; y <= 39; y++) {
    const rx = 36 + Math.round(Math.cos(y * 0.26) * 1.2);
    terrain[y][rx] = 'water';
  }

  // Sculpt Organic Lower & Upper Floodplains (curved basins — zero rectangular blocks!)
  for (let y = 15; y <= 37; y++) {
    for (let x = 3; x <= 44; x++) {
      if (terrain[y][x] === 'water' || terrain[y][x] === 'cliff') continue;
      // Lower West & East Floodplains (Wave 1, Surge at R8)
      if (Math.hypot((x - 7.0) / 4.2, (y - 31.0) / 5.4) <= 1.02 + Math.sin(y * 0.5) * 0.12 && x <= 10) {
        terrain[y][x] = 'floodplain';
        basinWave[y][x] = 1;
      }
      if (Math.hypot((x - 41.0) / 4.2, (y - 31.0) / 5.4) <= 1.02 + Math.cos(y * 0.5) * 0.12 && x >= 38) {
        terrain[y][x] = 'floodplain';
        basinWave[y][x] = 1;
      }
      // Upper West & East Floodplains (Wave 2, Surge at R14)
      if (Math.hypot((x - 7.0) / 4.0, (y - 19.5) / 4.1) <= 1.04 && x <= 10 && y >= 15) {
        terrain[y][x] = 'floodplain';
        basinWave[y][x] = 2;
      }
      if (Math.hypot((x - 41.0) / 4.0, (y - 19.5) / 4.1) <= 1.04 && x >= 38 && y >= 15) {
        terrain[y][x] = 'floodplain';
        basinWave[y][x] = 2;
      }
    }
  }

  // Ensure dry Base Camp 3x3 at (24, 42)
  const base: Coord = { x: 24, y: 42 };
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      terrain[base.y + dy][base.x + dx] = 'meadow';
      basinWave[base.y + dy][base.x + dx] = 0;
    }
  }

  // 8 Crossings (4 Fords w=1, 4 Main Crossings w=2) with exact dry bank abutments
  const crossings: CrossingDef[] = [
    { id: 'X1', width: 1, waterTiles: [{ x: 11, y: 33 }], abutments: [{ x: 12, y: 33 }, { x: 10, y: 33 }] },
    { id: 'X2', width: 1, waterTiles: [{ x: 36, y: 33 }], abutments: [{ x: 35, y: 33 }, { x: 37, y: 33 }] },
    { id: 'X3', width: 1, waterTiles: [{ x: 12, y: 20 }], abutments: [{ x: 13, y: 20 }, { x: 11, y: 20 }] },
    { id: 'X4', width: 1, waterTiles: [{ x: 35, y: 20 }], abutments: [{ x: 34, y: 20 }, { x: 36, y: 20 }] },
    {
      id: 'X5',
      width: 2,
      waterTiles: [{ x: 15, y: 13 }, { x: 15, y: 14 }],
      abutments: [{ x: 15, y: 15 }, { x: 15, y: 12 }],
    },
    {
      id: 'X6',
      width: 2,
      waterTiles: [{ x: 24, y: 13 }, { x: 24, y: 14 }],
      abutments: [{ x: 24, y: 15 }, { x: 24, y: 12 }],
    },
    {
      id: 'X7',
      width: 2,
      waterTiles: [{ x: 32, y: 13 }, { x: 32, y: 14 }],
      abutments: [{ x: 32, y: 15 }, { x: 32, y: 12 }],
    },
    {
      id: 'X8',
      width: 2,
      waterTiles: [{ x: 40, y: 13 }, { x: 40, y: 14 }],
      abutments: [{ x: 40, y: 15 }, { x: 40, y: 12 }],
    },
  ];
  for (const cr of crossings) {
    for (const wt of cr.waterTiles) {
      terrain[wt.y][wt.x] = 'water';
      basinWave[wt.y][wt.x] = 0;
    }
    for (const ab of cr.abutments) {
      if (terrain[ab.y][ab.x] === 'water' || terrain[ab.y][ab.x] === 'cliff') {
        terrain[ab.y][ab.x] = ab.y <= 12 ? 'ridge' : 'meadow';
      }
      basinWave[ab.y][ab.x] = 0;
    }
  }

  // 10 Ridge Overlooks
  const overlooks: OverlookDef[] = [
    { id: 'V1', x: 24, y: 33 },
    { id: 'V2', x: 16, y: 28 },
    { id: 'V3', x: 32, y: 27 },
    { id: 'V4', x: 15, y: 21 },
    { id: 'V5', x: 33, y: 21 },
    { id: 'V6', x: 12, y: 10 },
    { id: 'V7', x: 24, y: 10 },
    { id: 'V8', x: 36, y: 10 },
    { id: 'V9', x: 19, y: 6 },
    { id: 'V10', x: 31, y: 6 },
  ];
  for (const ov of overlooks) {
    terrain[ov.y][ov.x] = 'ridge';
    basinWave[ov.y][ov.x] = 0;
  }

  // 12 Beacons (2 T1, 7 T2, 3 T3)
  const beacons: BeaconDef[] = [
    { id: 'B1', tier: 1, x: 18, y: 38, basinWave: 0 },
    { id: 'B2', tier: 1, x: 30, y: 38, basinWave: 0 },
    { id: 'B3', tier: 2, x: 7, y: 31, basinWave: 1 },
    { id: 'B4', tier: 2, x: 41, y: 31, basinWave: 1 },
    { id: 'B5', tier: 2, x: 7, y: 19, basinWave: 2 },
    { id: 'B6', tier: 2, x: 41, y: 19, basinWave: 2 },
    { id: 'B7', tier: 2, x: 18, y: 25, basinWave: 0 },
    { id: 'B8', tier: 2, x: 24, y: 22, basinWave: 0 },
    { id: 'B9', tier: 2, x: 31, y: 24, basinWave: 0 },
    { id: 'S1', tier: 3, x: 8, y: 6, basinWave: 0 },
    { id: 'S2', tier: 3, x: 24, y: 5, basinWave: 0 },
    { id: 'S3', tier: 3, x: 40, y: 6, basinWave: 0 },
  ];
  for (const b of beacons) {
    if (b.basinWave === 0) {
      terrain[b.y][b.x] = b.tier === 3 ? 'ridge' : 'meadow';
    } else {
      terrain[b.y][b.x] = 'floodplain';
      basinWave[b.y][b.x] = b.basinWave;
    }
  }

  const caches: CacheDef[] = [
    { id: 'C1', x: 14, y: 35, initialStock: 4 },
    { id: 'C2', x: 24, y: 17, initialStock: 4 },
    { id: 'C3', x: 34, y: 35, initialStock: 4 },
  ];
  for (const c of caches) {
    terrain[c.y][c.x] = 'meadow';
    basinWave[c.y][c.x] = 0;
  }

  const header: TraceHeader = {
    type: 'header',
    version: 'watershed-1.0',
    seed: 42,
    width: W,
    height: H,
    meta: {
      label: 'Embedded Showcase · Coordinated 5-Ranger Expedition (Seed 42)',
      condition: 'standard',
      model: 'strong_coord_5 (demo)',
      orsReferenceScore: 5400,
    },
    terrain,
    basinWave,
    base,
    landmarks: [
      { id: 'L1', name: 'Redstone Ridge', x: 24, y: 32 },
      { id: 'L2', name: 'West Basin', x: 7, y: 27 },
      { id: 'L3', name: 'East Basin', x: 41, y: 27 },
      { id: 'L4', name: 'Mist Gorge', x: 24, y: 18 },
      { id: 'L5', name: 'North Crest', x: 24, y: 7 },
    ],
    crossings,
    overlooks,
    beacons,
    caches,
  };

  // Choreographed waypoint schedules for all 5 Rangers across 200 ticks
  type Waypoint = {
    t: number;
    x: number;
    y: number;
    supply: 0 | 1 | 2;
    verb: string;
    state: AgentTickState['actionState'];
    trail?: boolean;
  };

  const schedules: Record<AgentId, Waypoint[]> = {
    alder: [
      { t: 0, x: 24, y: 42, supply: 2, verb: 'trail', state: 'moving' },
      { t: 10, x: 18, y: 38, supply: 2, verb: 'calibrate', state: 'calibrating', trail: true },
      { t: 14, x: 18, y: 38, supply: 1, verb: 'trail', state: 'trailing', trail: true },
      { t: 24, x: 12, y: 33, supply: 2, verb: 'build', state: 'building', trail: true },
      { t: 29, x: 12, y: 33, supply: 0, verb: 'move', state: 'moving' },
      { t: 38, x: 7, y: 31, supply: 1, verb: 'calibrate', state: 'ready_hold', trail: true },
      { t: 46, x: 7, y: 31, supply: 0, verb: 'calibrate', state: 'calibrating' },
      { t: 54, x: 14, y: 35, supply: 2, verb: 'supply', state: 'moving', trail: true },
      { t: 68, x: 18, y: 25, supply: 2, verb: 'calibrate', state: 'calibrating', trail: true },
      { t: 82, x: 13, y: 20, supply: 2, verb: 'build', state: 'building', trail: true },
      { t: 94, x: 7, y: 19, supply: 1, verb: 'calibrate', state: 'calibrating', trail: true },
      { t: 112, x: 15, y: 15, supply: 2, verb: 'build', state: 'ready_hold', trail: true },
      { t: 120, x: 15, y: 15, supply: 0, verb: 'build', state: 'building' },
      { t: 132, x: 12, y: 10, supply: 1, verb: 'build', state: 'building' },
      { t: 150, x: 8, y: 6, supply: 1, verb: 'calibrate', state: 'ready_hold' },
      { t: 162, x: 8, y: 6, supply: 0, verb: 'calibrate', state: 'calibrating' },
      { t: 180, x: 15, y: 15, supply: 0, verb: 'repair', state: 'repairing' },
      { t: 200, x: 12, y: 10, supply: 0, verb: 'idle', state: 'idle' },
    ],
    birch: [
      { t: 0, x: 24, y: 42, supply: 2, verb: 'explore', state: 'moving' },
      { t: 14, x: 14, y: 35, supply: 2, verb: 'build', state: 'building', trail: true },
      { t: 22, x: 16, y: 28, supply: 1, verb: 'build', state: 'building' },
      { t: 34, x: 12, y: 33, supply: 2, verb: 'move', state: 'moving', trail: true },
      { t: 42, x: 7, y: 31, supply: 1, verb: 'calibrate', state: 'calibrating' },
      { t: 48, x: 7, y: 31, supply: 1, verb: 'move', state: 'moving' },
      { t: 62, x: 18, y: 25, supply: 1, verb: 'calibrate', state: 'calibrating', trail: true },
      { t: 74, x: 14, y: 35, supply: 2, verb: 'supply', state: 'moving', trail: true },
      { t: 92, x: 7, y: 19, supply: 1, verb: 'calibrate', state: 'calibrating', trail: true },
      { t: 115, x: 15, y: 15, supply: 2, verb: 'build', state: 'building', trail: true },
      { t: 126, x: 15, y: 12, supply: 1, verb: 'move', state: 'moving' },
      { t: 146, x: 8, y: 6, supply: 1, verb: 'calibrate', state: 'calibrating' },
      { t: 162, x: 8, y: 6, supply: 0, verb: 'move', state: 'moving' },
      { t: 182, x: 24, y: 5, supply: 1, verb: 'calibrate', state: 'calibrating' },
      { t: 200, x: 24, y: 5, supply: 0, verb: 'idle', state: 'idle' },
    ],
    cedar: [
      { t: 0, x: 24, y: 42, supply: 2, verb: 'trail', state: 'trailing' },
      { t: 11, x: 30, y: 38, supply: 2, verb: 'calibrate', state: 'calibrating', trail: true },
      { t: 15, x: 30, y: 38, supply: 1, verb: 'trail', state: 'trailing', trail: true },
      { t: 25, x: 35, y: 33, supply: 2, verb: 'build', state: 'building', trail: true },
      { t: 31, x: 35, y: 33, supply: 0, verb: 'move', state: 'moving' },
      { t: 42, x: 41, y: 31, supply: 1, verb: 'calibrate', state: 'ready_hold', trail: true },
      { t: 51, x: 41, y: 31, supply: 0, verb: 'calibrate', state: 'calibrating' },
      { t: 62, x: 34, y: 35, supply: 2, verb: 'supply', state: 'moving', trail: true },
      { t: 74, x: 31, y: 24, supply: 1, verb: 'calibrate', state: 'calibrating', trail: true },
      { t: 90, x: 34, y: 20, supply: 2, verb: 'build', state: 'building', trail: true },
      { t: 106, x: 41, y: 19, supply: 1, verb: 'calibrate', state: 'calibrating', trail: true },
      { t: 124, x: 32, y: 15, supply: 2, verb: 'build', state: 'building', trail: true },
      { t: 136, x: 32, y: 15, supply: 0, verb: 'repair', state: 'repairing' },
      { t: 156, x: 40, y: 6, supply: 1, verb: 'calibrate', state: 'ready_hold' },
      { t: 170, x: 40, y: 6, supply: 0, verb: 'calibrate', state: 'calibrating' },
      { t: 200, x: 36, y: 10, supply: 0, verb: 'idle', state: 'idle' },
    ],
    delta: [
      { t: 0, x: 24, y: 42, supply: 2, verb: 'explore', state: 'moving' },
      { t: 16, x: 34, y: 35, supply: 2, verb: 'build', state: 'building', trail: true },
      { t: 26, x: 32, y: 27, supply: 1, verb: 'build', state: 'building' },
      { t: 45, x: 41, y: 31, supply: 1, verb: 'calibrate', state: 'calibrating', trail: true },
      { t: 54, x: 41, y: 31, supply: 0, verb: 'move', state: 'moving' },
      { t: 72, x: 31, y: 24, supply: 1, verb: 'calibrate', state: 'calibrating', trail: true },
      // Off-grid deep scout push north across Mist Gorge -> drops Ridge Relay at V7 -> Tick-10 Merge!
      { t: 88, x: 24, y: 17, supply: 2, verb: 'explore', state: 'moving' },
      { t: 97, x: 24, y: 15, supply: 2, verb: 'explore', state: 'moving' },
      { t: 106, x: 41, y: 19, supply: 1, verb: 'calibrate', state: 'calibrating', trail: true },
      { t: 124, x: 32, y: 15, supply: 1, verb: 'build', state: 'building', trail: true },
      { t: 142, x: 36, y: 10, supply: 1, verb: 'build', state: 'building' },
      { t: 164, x: 40, y: 6, supply: 1, verb: 'calibrate', state: 'calibrating' },
      { t: 176, x: 31, y: 6, supply: 0, verb: 'move', state: 'moving' },
      { t: 200, x: 31, y: 6, supply: 0, verb: 'idle', state: 'idle' },
    ],
    ember: [
      { t: 0, x: 24, y: 42, supply: 2, verb: 'move', state: 'moving' },
      { t: 10, x: 24, y: 33, supply: 2, verb: 'build', state: 'building', trail: true },
      { t: 15, x: 24, y: 33, supply: 1, verb: 'move', state: 'moving' },
      { t: 28, x: 24, y: 42, supply: 2, verb: 'supply', state: 'moving', trail: true },
      { t: 42, x: 24, y: 22, supply: 2, verb: 'trail', state: 'trailing', trail: true },
      { t: 54, x: 24, y: 33, supply: 2, verb: 'move', state: 'moving', trail: true },
      // Repairs Storm #1 jammed relay V1 at T62!
      { t: 62, x: 24, y: 33, supply: 2, verb: 'repair', state: 'repairing' },
      { t: 74, x: 24, y: 22, supply: 2, verb: 'calibrate', state: 'ready_hold', trail: true },
      { t: 86, x: 24, y: 22, supply: 1, verb: 'calibrate', state: 'calibrating' },
      { t: 104, x: 24, y: 15, supply: 2, verb: 'build', state: 'building', trail: true },
      { t: 120, x: 24, y: 15, supply: 0, verb: 'repair', state: 'repairing' },
      { t: 138, x: 24, y: 10, supply: 1, verb: 'build', state: 'building' },
      { t: 156, x: 24, y: 5, supply: 2, verb: 'calibrate', state: 'ready_hold' },
      { t: 182, x: 24, y: 5, supply: 1, verb: 'calibrate', state: 'calibrating' },
      { t: 200, x: 24, y: 10, supply: 0, verb: 'idle', state: 'idle' },
    ],
  };

  function sampleAgent(id: AgentId, t: number): {
    x: number;
    y: number;
    supply: 0 | 1 | 2;
    verb: string;
    state: AgentTickState['actionState'];
    isTrail: boolean;
  } {
    const pts = schedules[id];
    if (t <= pts[0].t) {
      return { x: pts[0].x, y: pts[0].y, supply: pts[0].supply, verb: pts[0].verb, state: pts[0].state, isTrail: false };
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (t >= a.t && t <= b.t) {
        const span = Math.max(1, b.t - a.t);
        const f = (t - a.t) / span;
        const x = Math.round(a.x + (b.x - a.x) * f);
        const y = Math.round(a.y + (b.y - a.y) * f);
        const moving = x !== b.x || y !== b.y;
        return {
          x,
          y,
          supply: f < 0.85 ? a.supply : b.supply,
          verb: moving ? a.verb : b.verb,
          state: moving ? (b.trail ? 'trailing' : 'moving') : b.state,
          isTrail: Boolean(b.trail) && moving,
        };
      }
    }
    const last = pts[pts.length - 1];
    return { x: last.x, y: last.y, supply: last.supply, verb: last.verb, state: last.state, isTrail: false };
  }

  const records: TraceRecord[] = [header];
  const trailsSet = new Set<number>();
  const meshFogSet = new Set<number>();
  const agentFogSets: Record<AgentId, Set<number>> = {
    alder: new Set(),
    birch: new Set(),
    cedar: new Set(),
    delta: new Set(),
    ember: new Set(),
  };

  // Seed initial Base Camp vision R=8
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (Math.hypot(x - base.x, y - base.y) <= 8) {
        const idx = y * W + x;
        meshFogSet.add(idx);
        for (const id of AGENT_IDS) agentFogSets[id].add(idx);
      }
    }
  }

  let runningScore = 0;
  const activatedBonus = new Set<string>();
  const tierRate: Record<1 | 2 | 3, number> = { 1: 1, 2: 2, 3: 4 };
  const tierBonus: Record<1 | 2 | 3, number> = { 1: 80, 2: 200, 3: 450 };

  const storyMilestones: Record<number, VisualEvent> = {
    0: { salience: 2, kind: 'expedition_start', caption: '5 Rangers depart Base Camp — Alder & Birch fan West, Cedar & Delta East, Ember climbs Redstone Ridge.', coord: base },
    12: { salience: 3, kind: 'relay_built', caption: 'Ember raised Ridge Relay R1 on Redstone Ridge — Radio Mesh expands 12 tiles across the central valley.', coord: { x: 24, y: 33 } },
    13: { salience: 3, kind: 'beacon_online', caption: 'Alder calibrated Foothill Beacon B1 — first golden signal locked onto Base Camp!', coord: { x: 18, y: 38 } },
    14: { salience: 3, kind: 'beacon_online', caption: 'Cedar calibrated East Foothill Beacon B2 — both southern foothill beacons now ONLINE.', coord: { x: 30, y: 38 } },
    23: { salience: 3, kind: 'relay_built', caption: 'Birch raised West Ridge Relay R2 — West Basin enters live Radio Mesh.', coord: { x: 16, y: 28 } },
    28: { salience: 3, kind: 'bridge_completed', caption: 'Alder bridged West Ford X1 — fast ochre trail pipeline now open into Lower West Floodplain.', coord: { x: 11, y: 33 } },
    30: { salience: 3, kind: 'bridge_completed', caption: 'Cedar bridged East Ford X2 — East Wing connected ahead of Surge #1.', coord: { x: 36, y: 33 } },
    40: { salience: 3, kind: 'storm_telegraph', caption: 'Storm Squall #1 telegraphed 2 rounds ahead across Central Ridge — Relay R1 at risk!', coord: { x: 24, y: 33 } },
    45: { salience: 3, kind: 'beacon_online', caption: 'Alder & Birch synced Lower West Beacon B3 — waterproof pylon raised ahead of Meltwater Surge #1!', coord: { x: 7, y: 31 } },
    50: { salience: 3, kind: 'beacon_online', caption: 'Cedar & Delta synced Lower East Beacon B4 — twin-wing split beat the Surge #1 deadline!', coord: { x: 41, y: 31 } },
    60: { salience: 3, kind: 'storm_jammed_relay', caption: 'Storm #1 slammed Central Ridge and jammed Relay R1 — Ember moving in for 2-tick repair!', coord: { x: 24, y: 33 } },
    63: { salience: 3, kind: 'relay_repaired', caption: 'Ember repaired Ridge Relay R1 — Valley Radio Mesh snapped back online in 3 ticks.', coord: { x: 24, y: 33 } },
    69: { salience: 3, kind: 'beacon_online', caption: 'Alder & Birch calibrated West Mid-Valley Beacon B7 along the cleared pine highway.', coord: { x: 18, y: 25 } },
    73: { salience: 3, kind: 'beacon_online', caption: 'Cedar & Delta lit East Mid-Valley Beacon B9 via East Ridge Relay R3.', coord: { x: 31, y: 24 } },
    80: { salience: 3, kind: 'surge_hit', caption: 'Meltwater Surge #1 submerged Lower West & East Floodplains — waterproofed B3 & B4 stand dry and scoring!', coord: { x: 7, y: 31 } },
    90: { salience: 2, kind: 'offgrid_scout', caption: 'Delta pushed OFF-GRID north of Mist Gorge — exploring blind to chart North Crest crossing.', coord: { x: 24, y: 17 } },
    95: { salience: 3, kind: 'beacon_online', caption: 'Alder & Birch synced Upper West Beacon B5 well ahead of Surge #2!', coord: { x: 7, y: 19 } },
    100: { salience: 3, kind: 'cartography_merge', caption: 'Tick-10 Mesh Sync: Delta rejoined Base Radio Mesh — entire Mist Gorge map merged across all 5 Rangers!', coord: { x: 24, y: 15 } },
    108: { salience: 3, kind: 'beacon_online', caption: 'Cedar & Delta calibrated Upper East Beacon B6 — all 4 Floodplain Beacons waterproofed!', coord: { x: 41, y: 19 } },
    118: { salience: 3, kind: 'bridge_completed', caption: 'Alder & Birch hoisted 2-agent Main Crossing X5 across the Glacial River into North High Plateau!', coord: { x: 15, y: 14 } },
    126: { salience: 3, kind: 'bridge_completed', caption: 'Cedar & Delta completed East Main Crossing X7 — twin northern highways now open.', coord: { x: 32, y: 14 } },
    136: { salience: 2, kind: 'bridge_braced', caption: 'Cedar reinforced Main Crossing X7 with steel trusses — permanently storm-proof!', coord: { x: 32, y: 14 } },
    140: { salience: 3, kind: 'surge_hit', caption: 'Meltwater Surge #2 submerged Upper Basins — all 4 waterproofed basin beacons remain ONLINE.', coord: { x: 41, y: 19 } },
    143: { salience: 3, kind: 'relay_built', caption: 'Delta & Ember completed Northern Ridge Relay Ring (R4–R6) — storm-resilient loop locked!', coord: { x: 36, y: 10 } },
    160: { salience: 3, kind: 'beacon_online', caption: 'Alder & Birch lit Tier-3 NW Summit Observatory S1 (+4/t + 450 bonus) as golden hour begins!', coord: { x: 8, y: 6 } },
    169: { salience: 3, kind: 'beacon_online', caption: 'Cedar & Delta lit Tier-3 NE Summit Observatory S3 — 10/12 Beacons blazing across the dusk valley!', coord: { x: 40, y: 6 } },
    181: { salience: 3, kind: 'beacon_online', caption: 'Birch & Ember lit North Crest Summit S2 (+4/t + 450) — 11/12 Beacons ONLINE in Firewatch dusk!', coord: { x: 24, y: 5 } },
  };

  for (let t = 0; t <= 200; t++) {
    const round = Math.min(20, Math.floor(t / 10) + 1);
    const trailsAdded: Coord[] = [];
    const perAgentRevealed: Record<string, number[]> = {};
    const meshRevealed: number[] = [];
    const meshMergedAgents: string[] = [];

    // Structures progression (connected Base -> Mid-Ridge -> North-Plateau Radio Mesh!)
    const relays: RelayTickState[] = [];
    if (t >= 10) {
      relays.push({
        id: 'R1',
        x: 24,
        y: 33,
        onRidge: true,
        built: t >= 12,
        progress: Math.min(3, t - 9),
        jammed: t >= 60 && t < 63,
      });
    }
    if (t >= 21) {
      relays.push({ id: 'R2', x: 16, y: 28, onRidge: true, built: t >= 23, progress: Math.min(3, t - 20), jammed: false });
    }
    if (t >= 25) {
      relays.push({ id: 'R3', x: 32, y: 27, onRidge: true, built: t >= 27, progress: Math.min(3, t - 24), jammed: false });
    }
    if (t >= 85) {
      relays.push({ id: 'R4', x: 15, y: 21, onRidge: true, built: t >= 87, progress: Math.min(3, t - 84), jammed: false });
    }
    if (t >= 98) {
      relays.push({ id: 'R5', x: 33, y: 21, onRidge: true, built: t >= 100, progress: Math.min(3, t - 97), jammed: false });
    }
    if (t >= 131) {
      relays.push({ id: 'R6', x: 12, y: 10, onRidge: true, built: t >= 133, progress: Math.min(3, t - 130), jammed: false });
    }
    if (t >= 137) {
      relays.push({
        id: 'R7',
        x: 24,
        y: 10,
        onRidge: true,
        built: t >= 139,
        progress: Math.min(3, t - 136),
        jammed: t >= 170 && t < 173,
      });
    }
    if (t >= 141) {
      relays.push({ id: 'R8', x: 36, y: 10, onRidge: true, built: t >= 143, progress: Math.min(3, t - 140), jammed: false });
    }

    const depots: DepotTickState[] = [];
    if (t >= 14) {
      const stock1 = t < 25 ? 4 : t < 55 ? 3 : t < 90 ? 5 : 2;
      depots.push({ id: 'D1', x: 15, y: 34, stock: stock1, built: t >= 16, progress: Math.min(2, t - 13) });
    }
    if (t >= 16) {
      const stock2 = t < 30 ? 4 : t < 65 ? 2 : t < 110 ? 6 : 3;
      depots.push({ id: 'D2', x: 33, y: 34, stock: stock2, built: t >= 18, progress: Math.min(2, t - 15) });
    }

    const bridges: BridgeTickState[] = [
      { crossingId: 'X1', progress: t < 25 ? 0 : Math.min(3, t - 25), maxProgress: 3, built: t >= 28, braced: false, washedOut: false },
      { crossingId: 'X2', progress: t < 27 ? 0 : Math.min(3, t - 27), maxProgress: 3, built: t >= 30, braced: false, washedOut: false },
      { crossingId: 'X3', progress: t < 81 ? 0 : Math.min(3, t - 81), maxProgress: 3, built: t >= 84, braced: false, washedOut: false },
      { crossingId: 'X4', progress: t < 89 ? 0 : Math.min(3, t - 89), maxProgress: 3, built: t >= 92, braced: false, washedOut: false },
      { crossingId: 'X5', progress: t < 114 ? 0 : Math.min(4, t - 114), maxProgress: 4, built: t >= 118, braced: t >= 182, washedOut: false },
      { crossingId: 'X6', progress: t < 103 ? 0 : Math.min(4, t - 103), maxProgress: 4, built: t >= 107, braced: t >= 122, washedOut: false },
      { crossingId: 'X7', progress: t < 122 ? 0 : Math.min(4, t - 122), maxProgress: 4, built: t >= 126, braced: t >= 136, washedOut: false },
      { crossingId: 'X8', progress: 0, maxProgress: 4, built: false, braced: false, washedOut: false },
    ];

    const cachesState = [
      { id: 'C1', stock: t < 22 ? 4 : t < 54 ? 2 : 0 },
      { id: 'C2', stock: t < 88 ? 4 : t < 120 ? 2 : 1 },
      { id: 'C3', stock: t < 26 ? 4 : t < 62 ? 2 : 0 },
    ];

    // Compute live Radio Mesh connected component from Base (R_base=10, R_ridge=12, R_low=8)
    const activeNodes: { id: string; x: number; y: number; r: number; jammed: boolean }[] = [
      { id: 'BASE', x: base.x, y: base.y, r: 10, jammed: false },
      ...relays
        .filter((rl) => rl.built)
        .map((rl) => ({ id: rl.id, x: rl.x, y: rl.y, r: rl.onRidge ? 12 : 8, jammed: rl.jammed })),
    ];

    const meshIds = new Set<string>(['BASE']);
    const radioEdges: RadioEdge[] = [];
    let changed = true;
    while (changed) {
      changed = false;
      for (const u of activeNodes) {
        if (!meshIds.has(u.id) || u.jammed) continue;
        for (const v of activeNodes) {
          if (meshIds.has(v.id)) continue;
          const d = Math.hypot(u.x - v.x, u.y - v.y);
          if (d <= Math.max(u.r, v.r) + 2.5) {
            if (v.jammed) {
              radioEdges.push({ from: { x: u.x, y: u.y }, to: { x: v.x, y: v.y }, kind: 'jammed_cut' });
            } else {
              meshIds.add(v.id);
              radioEdges.push({ from: { x: u.x, y: u.y }, to: { x: v.x, y: v.y }, kind: 'mesh' });
              changed = true;
            }
          }
        }
      }
    }
    // Redundant northern ring visual edges R6 <-> R7 <-> R8
    const r6 = activeNodes.find((n) => n.id === 'R6' && meshIds.has('R6'));
    const r7 = activeNodes.find((n) => n.id === 'R7' && meshIds.has('R7'));
    const r8 = activeNodes.find((n) => n.id === 'R8' && meshIds.has('R8'));
    if (r6 && r7) radioEdges.push({ from: r6, to: r7, kind: 'mesh' });
    if (r7 && r8) radioEdges.push({ from: r7, to: r8, kind: 'mesh' });

    // Beacons calibration schedule
    const beaconCalibTick: Record<string, number> = {
      B1: 13,
      B2: 14,
      B3: 45,
      B4: 50,
      B7: 69,
      B9: 73,
      B5: 95,
      B6: 108,
      S1: 160,
      S3: 169,
      S2: 181,
    };

    const beaconsState: BeaconTickState[] = [];
    let onlineCount = 0;

    for (const bDef of beacons) {
      const calT = beaconCalibTick[bDef.id];
      const maxP: 3 | 4 = bDef.tier === 1 ? 3 : 4;
      const calibrated = calT !== undefined && t >= calT;
      const progress = calibrated ? maxP : calT !== undefined && t >= calT - maxP ? t - (calT - maxP) : 0;

      // Link to nearest mesh node
      let linkedNode: { x: number; y: number } | null = null;
      let bestDist = Infinity;
      for (const n of activeNodes) {
        if (!meshIds.has(n.id) || n.jammed) continue;
        const d = Math.hypot(bDef.x - n.x, bDef.y - n.y);
        if (d <= n.r + 3.2 && d < bestDist) {
          bestDist = d;
          linkedNode = { x: n.x, y: n.y };
        }
      }

      let state: BeaconTickState['state'] = 'dormant';
      if (calibrated) {
        if (linkedNode) {
          state = 'online';
          onlineCount++;
          radioEdges.push({ from: linkedNode, to: { x: bDef.x, y: bDef.y }, kind: 'beacon_link' });
          runningScore += tierRate[bDef.tier];
          if (!activatedBonus.has(bDef.id)) {
            activatedBonus.add(bDef.id);
            runningScore += tierBonus[bDef.tier];
          }
        } else {
          state = 'calibrated_offline';
        }
      }

      beaconsState.push({ id: bDef.id, state, progress, maxProgress: maxP });
    }

    // Agents state & fog updates
    const agents: AgentTickState[] = [];
    for (const id of AGENT_IDS) {
      const s = sampleAgent(id, t);
      if (s.isTrail) {
        const terr = terrain[s.y]?.[s.x];
        if (terr === 'meadow' || terr === 'woods') {
          const idx = s.y * W + s.x;
          if (!trailsSet.has(idx)) {
            trailsSet.add(idx);
            trailsAdded.push({ x: s.x, y: s.y });
          }
        }
      }

      // Check radio connectivity to live Base Mesh
      let inMesh = false;
      for (const n of activeNodes) {
        if (!meshIds.has(n.id) || n.jammed) continue;
        if (Math.hypot(s.x - n.x, s.y - n.y) <= n.r + 1.5) {
          inMesh = true;
          break;
        }
      }
      // Deliberate showcase: Delta goes genuinely OFF-GRID during T84..T99 before Tick-10 merge at T100!
      if (id === 'delta' && t >= 84 && t < 100) {
        inMesh = false;
      }

      const vr = terrain[s.y]?.[s.x] === 'ridge' ? 8 : 5;
      const newlyRev: number[] = [];
      for (let dy = -vr; dy <= vr; dy++) {
        for (let dx = -vr; dx <= vr; dx++) {
          if (dx * dx + dy * dy > vr * vr) continue;
          const nx = s.x + dx;
          const ny = s.y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const idx = ny * W + nx;
          if (!agentFogSets[id].has(idx)) {
            agentFogSets[id].add(idx);
            newlyRev.push(idx);
          }
          if (inMesh && !meshFogSet.has(idx)) {
            meshFogSet.add(idx);
            meshRevealed.push(idx);
          }
        }
      }
      if (newlyRev.length > 0) perAgentRevealed[id] = newlyRev;

      agents.push({
        id,
        x: s.x,
        y: s.y,
        supply: s.supply,
        intentVerb: s.verb,
        actionState: s.state,
        inMesh,
        radioStatus: inMesh ? 'BASE_MESH' : 'OFF_GRID',
        offgridQueueCount: !inMesh && t >= 90 ? 1 : 0,
      });
    }

    // Tick-10 Cartography Merge Showcase at T100 when Delta reconnects!
    if (t === 100) {
      meshMergedAgents.push('delta');
      for (const idx of agentFogSets.delta) {
        if (!meshFogSet.has(idx)) {
          meshFogSet.add(idx);
          meshRevealed.push(idx);
        }
      }
    }

    // SyncHolds (twin anchor pads + beckoning ripple + 4-segment progress ring)
    const syncHolds: SyncHold[] = [];
    if (t >= 37 && t < 45) {
      syncHolds.push({
        siteId: 'B3',
        siteKind: 'beacon',
        x: 7,
        y: 31,
        slots: t < 41 ? [{ slot: 0, agentId: 'alder' }] : [{ slot: 0, agentId: 'alder' }, { slot: 1, agentId: 'birch' }],
        progress: t < 41 ? 0 : Math.min(4, t - 41),
        maxProgress: 4,
      });
    }
    if (t >= 42 && t < 50) {
      syncHolds.push({
        siteId: 'B4',
        siteKind: 'beacon',
        x: 41,
        y: 31,
        slots: t < 46 ? [{ slot: 0, agentId: 'cedar' }] : [{ slot: 0, agentId: 'cedar' }, { slot: 1, agentId: 'delta' }],
        progress: t < 46 ? 0 : Math.min(4, t - 46),
        maxProgress: 4,
      });
    }
    if (t >= 111 && t < 118) {
      syncHolds.push({
        siteId: 'X5',
        siteKind: 'bridge',
        x: 15,
        y: 14,
        slots: t < 114 ? [{ slot: 0, agentId: 'alder' }] : [{ slot: 0, agentId: 'alder' }, { slot: 1, agentId: 'birch' }],
        progress: t < 114 ? 0 : Math.min(4, t - 114),
        maxProgress: 4,
      });
    }
    if (t >= 150 && t < 160) {
      syncHolds.push({
        siteId: 'S1',
        siteKind: 'beacon',
        x: 8,
        y: 6,
        slots: t < 156 ? [{ slot: 0, agentId: 'alder' }] : [{ slot: 0, agentId: 'alder' }, { slot: 1, agentId: 'birch' }],
        progress: t < 156 ? 0 : Math.min(4, t - 156),
        maxProgress: 4,
      });
    }
    if (t >= 175 && t < 181) {
      syncHolds.push({
        siteId: 'S2',
        siteKind: 'beacon',
        x: 24,
        y: 5,
        slots: t < 177 ? [{ slot: 0, agentId: 'ember' }] : [{ slot: 0, agentId: 'ember' }, { slot: 1, agentId: 'birch' }],
        progress: t < 177 ? 0 : Math.min(4, t - 177),
        maxProgress: 4,
      });
    }

    // Telegraphs (2 rounds ahead, Into the Breach style)
    const telegraphs: Telegraph[] = [];
    // Surge #1 telegraph R7..R8 (T60..T79)
    if (t >= 60 && t < 80) {
      const affected = beaconsState
        .filter((b) => (b.id === 'B3' || b.id === 'B4') && b.state === 'dormant')
        .map((b) => b.id);
      telegraphs.push({ kind: 'surge', waveOrIndex: 1, roundsLeft: t < 70 ? 2 : 1, affectedIds: affected });
    }
    // Surge #2 telegraph R13..R14 (T120..T139)
    if (t >= 120 && t < 140) {
      const affected = beaconsState
        .filter((b) => (b.id === 'B5' || b.id === 'B6') && b.state === 'dormant')
        .map((b) => b.id);
      telegraphs.push({ kind: 'surge', waveOrIndex: 2, roundsLeft: t < 130 ? 2 : 1, affectedIds: affected });
    }
    // Storm #1 (telegraphed R4..R5 -> hits R6 T58..T62)
    if (t >= 40 && t <= 62) {
      telegraphs.push({
        kind: 'storm',
        waveOrIndex: 1,
        roundsLeft: t < 50 ? 2 : t < 58 ? 1 : 0,
        corridor: { axis: 'x', min: 19, max: 28 },
        affectedIds: ['R1'],
      });
    }
    // Storm #2 (telegraphed R11..R12 -> hits R13 T120..T124)
    if (t >= 100 && t <= 124) {
      const aff = bridges.filter((b) => b.crossingId === 'X7' && b.built && !b.braced).map((b) => b.crossingId);
      telegraphs.push({
        kind: 'storm',
        waveOrIndex: 2,
        roundsLeft: t < 110 ? 2 : t < 120 ? 1 : 0,
        corridor: { axis: 'x', min: 28, max: 37 },
        affectedIds: aff,
      });
    }
    // Storm #3 (telegraphed R15..R16 -> hits R17 T168..T172)
    if (t >= 150 && t <= 172) {
      telegraphs.push({
        kind: 'storm',
        waveOrIndex: 3,
        roundsLeft: t < 160 ? 2 : t < 168 ? 1 : 0,
        corridor: { axis: 'y', min: 6, max: 15 },
        affectedIds: ['R7'],
      });
    }

    // Crisp Radio Pulses on key round-end sync ticks
    const radioPulses: RadioPulse[] = [];
    if (t === 10) {
      radioPulses.push({
        fromAgent: 'ember',
        toAgents: ['alder', 'birch', 'cedar', 'delta'],
        text: 'Raising Ridge Relay R1 at Redstone Ridge — West & East teams push for B3 & B4 before Surge #1!',
      });
    } else if (t === 40) {
      radioPulses.push({
        fromAgent: 'alder',
        toAgents: ['birch'],
        text: 'Holding slot 0 at Lower West Beacon B3 — meet me across Ford X1 to lock waterproof calibration!',
      });
    } else if (t === 60) {
      radioPulses.push({
        fromAgent: 'ember',
        toAgents: ['alder', 'cedar'],
        text: 'Storm #1 jammed R1 — en route for 2-tick repair, keep pushing mid-valley beacons!',
      });
    } else if (t === 100) {
      radioPulses.push({
        fromAgent: 'delta',
        toAgents: ['alder', 'birch', 'cedar', 'ember'],
        text: 'Back on Base Mesh! Mapped North Crest & Mist Gorge Cache C2 — let us bridge X5 and X7 in pairs.',
      });
    } else if (t === 150) {
      radioPulses.push({
        fromAgent: 'alder',
        toAgents: ['birch', 'ember'],
        text: 'Holding NW Summit S1! Northern Relay Ring is up — let us close out S1, S2, and S3 before dusk!',
      });
    }

    const events: VisualEvent[] = [];
    if (storyMilestones[t]) events.push(storyMilestones[t]);

    records.push({
      type: 'tick',
      tick: t,
      round,
      score: runningScore,
      orsPct: Number(((runningScore / header.meta.orsReferenceScore) * 100).toFixed(1)),
      onlineBeacons: onlineCount,
      agents,
      trailsAdded,
      bridges,
      relays,
      depots,
      caches: cachesState,
      beacons: beaconsState,
      radioEdges,
      radioPulses,
      syncHolds,
      telegraphs,
      fogDelta: {
        perAgentRevealed,
        meshMergedAgents,
        meshRevealed,
      },
      events,
    });
  }

  // Round decision snapshots for Click-to-Inspect drawer richness
  const roundSummaries: Record<AgentId, string> = {
    alder: 'Carving West Wing pine trail, bridging X1/X5, and pairing with Birch on West Basin & NW Summit beacons.',
    birch: 'Building West Depot D1 & Ridge Relay R2, then syncing twin-agent calibrations with Alder & Ember.',
    cedar: 'Paving East Wing supply artery, bridging X2/X7, bracing X7 with steel trusses, and syncing East beacons.',
    delta: 'Deploying East Depot D2 & Ridge Relay R3, running deep off-grid recon into Mist Gorge, then closing NE Summit.',
    ember: 'Operating central backbone — raising Redstone Relay R1, executing rapid Storm #1 repair, and crowning North Crest S2.',
  };

  for (let r = 1; r <= 20; r++) {
    const snap: RoundDecisionSnapshot = {
      type: 'round_decisions',
      round: r,
      decisions: AGENT_IDS.map((aid) => {
        const s = sampleAgent(aid, (r - 1) * 10 + 4);
        return {
          agentId: aid,
          plan: [
            { verb: s.verb, target: `[${s.x}, ${s.y}]` },
            { verb: r >= 15 ? 'calibrate' : 'move', target: r >= 15 ? 'Summit' : 'Next Sector' },
          ],
          reasoningSummary: roundSummaries[aid],
        };
      }),
    };
    records.push(snap);
  }

  const summary: TraceSummary = {
    type: 'summary',
    totalScore: runningScore,
    orsReferenceScore: header.meta.orsReferenceScore,
    orsPct: Number(((runningScore / header.meta.orsReferenceScore) * 100).toFixed(1)),
    onlineBeaconsFinal: 11,
    uniqueBeaconsActivated: 11,
    invalidActionCount: 0,
    maxSupplyConservationError: 0,
    diagnostics: {
      cartographyEfficiency: 0.91,
      overlapWaste: 0.08,
      roleSpecialization: 0.84,
      syncEfficiency: 0.89,
      meshUptime: 0.96,
      relayLeverage: 1.83,
      crossAgentInfraROI: 0.78,
      hazardResilience: 1.0,
    },
  };
  records.push(summary);

  return buildLoadedTrace(records);
}
