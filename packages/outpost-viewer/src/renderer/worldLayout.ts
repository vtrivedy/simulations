import type { AirlockKind, AirlockState, RoomKind, RoomRect } from '../types';

export const WORLD_W = 1000;
export const WORLD_H = 600;

export interface DefaultRoomDef {
  id: string;
  name: string;
  shortName: string;
  kind: RoomKind;
  pressurized: boolean;
  isCoreHab: boolean;
  rect: RoomRect;
}

/**
 * Exact canonical outpost.v1 cutaway geometry from docs/outpost-spec.md ([0, 1000] x [0, 600]).
 * Any loaded trace can override rooms/airlocks/solarFarmRect via header.topology.
 */
export const DEFAULT_SOLAR_FARM_RECT: RoomRect = {
  x: 675,
  y: 55,
  w: 295,
  h: 100,
};

export const DEFAULT_ROOMS: DefaultRoomDef[] = [
  // 6 Pressurized Interior Cutaway Rooms
  {
    id: 'hab_dome',
    name: 'Crew Hab Dome',
    shortName: 'HAB DOME',
    kind: 'hab_dome',
    pressurized: true,
    isCoreHab: true,
    rect: { x: 380, y: 70, w: 240, h: 125 },
  },
  {
    id: 'life_support',
    name: 'Life Support & Reactor',
    shortName: 'REACTOR & O₂',
    kind: 'life_support',
    pressurized: true,
    isCoreHab: true,
    rect: { x: 175, y: 220, w: 185, h: 145 },
  },
  {
    id: 'command_hub',
    name: 'Command Hub',
    shortName: 'COMMAND HUB',
    kind: 'command_hub',
    pressurized: true,
    isCoreHab: true,
    rect: { x: 390, y: 220, w: 220, h: 145 },
  },
  {
    id: 'fab_bay',
    name: 'Fabrication Bay',
    shortName: 'FAB BAY',
    kind: 'fab_bay',
    pressurized: true,
    isCoreHab: false,
    rect: { x: 640, y: 220, w: 185, h: 145 },
  },
  {
    id: 'west_airlock',
    name: 'West EVA Staging',
    shortName: 'AIRLOCK WEST',
    kind: 'west_airlock',
    pressurized: true,
    isCoreHab: false,
    rect: { x: 175, y: 395, w: 265, h: 130 },
  },
  {
    id: 'east_airlock',
    name: 'East Cargo Staging',
    shortName: 'AIRLOCK EAST',
    kind: 'east_airlock',
    pressurized: true,
    isCoreHab: false,
    rect: { x: 560, y: 395, w: 265, h: 130 },
  },

  // 3 Exterior Martian Vacuum Pads
  {
    id: 'ice_crater',
    name: 'Subsurface Ice Crater',
    shortName: 'ICE CRATER',
    kind: 'ice_crater',
    pressurized: false,
    isCoreHab: false,
    rect: { x: 25, y: 190, w: 115, h: 175 },
  },
  {
    id: 'ore_ridge',
    name: 'Basalt Ore Ridge',
    shortName: 'ORE RIDGE',
    kind: 'ore_ridge',
    pressurized: false,
    isCoreHab: false,
    rect: { x: 25, y: 395, w: 115, h: 150 },
  },
  {
    id: 'launchpad',
    name: 'Orbital Launchpad',
    shortName: 'LAUNCHPAD',
    kind: 'launchpad',
    pressurized: false,
    isCoreHab: false,
    rect: { x: 860, y: 220, w: 120, h: 315 },
  },
];

export interface DefaultAirlockDef {
  id: string;
  name: string;
  from: string;
  to: string;
  kind: AirlockKind;
  defaultState: AirlockState;
  x: number;
  y: number;
  orientation: 'h' | 'v';
}

export const DEFAULT_AIRLOCKS: DefaultAirlockDef[] = [
  // 8 Interior Bulkheads (default open)
  { id: 'door-hab-cmd', name: 'Hab ↔ Command', from: 'hab_dome', to: 'command_hub', kind: 'bulkhead', defaultState: 'open', x: 500, y: 207, orientation: 'h' },
  { id: 'door-life-cmd', name: 'Reactor ↔ Command', from: 'life_support', to: 'command_hub', kind: 'bulkhead', defaultState: 'open', x: 375, y: 292, orientation: 'v' },
  { id: 'door-cmd-fab', name: 'Command ↔ Fab Bay', from: 'command_hub', to: 'fab_bay', kind: 'bulkhead', defaultState: 'open', x: 625, y: 292, orientation: 'v' },
  { id: 'door-life-west', name: 'Reactor ↔ West EVA', from: 'life_support', to: 'west_airlock', kind: 'bulkhead', defaultState: 'open', x: 268, y: 380, orientation: 'h' },
  { id: 'door-cmd-west', name: 'Command ↔ West EVA', from: 'command_hub', to: 'west_airlock', kind: 'bulkhead', defaultState: 'open', x: 416, y: 380, orientation: 'h' },
  { id: 'door-cmd-east', name: 'Command ↔ East Cargo', from: 'command_hub', to: 'east_airlock', kind: 'bulkhead', defaultState: 'open', x: 584, y: 380, orientation: 'h' },
  { id: 'door-fab-east', name: 'Fab Bay ↔ East Cargo', from: 'fab_bay', to: 'east_airlock', kind: 'bulkhead', defaultState: 'open', x: 732, y: 380, orientation: 'h' },
  { id: 'door-west-east', name: 'Lower Service Tunnel', from: 'west_airlock', to: 'east_airlock', kind: 'bulkhead', defaultState: 'open', x: 500, y: 460, orientation: 'v' },

  // 3 Exterior EVA Airlocks (default sealed = safe EVA cycling)
  { id: 'eva-life-ice', name: 'EVA Hatch: Ice Crater', from: 'life_support', to: 'ice_crater', kind: 'eva_airlock', defaultState: 'sealed', x: 162, y: 290, orientation: 'v' },
  { id: 'eva-west-ore', name: 'EVA Hatch: Ore Ridge', from: 'west_airlock', to: 'ore_ridge', kind: 'eva_airlock', defaultState: 'sealed', x: 162, y: 460, orientation: 'v' },
  { id: 'eva-east-pad', name: 'EVA Hatch: Launchpad', from: 'east_airlock', to: 'launchpad', kind: 'eva_airlock', defaultState: 'sealed', x: 838, y: 460, orientation: 'v' },

  // 1 Exterior Surface Trail
  { id: 'trail-ice-ore', name: 'West Ridge EVA Trail', from: 'ice_crater', to: 'ore_ridge', kind: 'surface_trail', defaultState: 'open', x: 82, y: 380, orientation: 'h' },
];

export function inferRoomKind(id: string, name = ''): RoomKind {
  const s = `${id} ${name}`.toLowerCase();
  if (s.includes('hab_dome') || s.includes('dome') || s.includes('hydro')) return 'hab_dome';
  if (s.includes('life_support') || s.includes('reactor') || s.includes('power')) return 'life_support';
  if (s.includes('command') || s.includes('hub')) return 'command_hub';
  if (s.includes('fab') || s.includes('smelt') || s.includes('electro')) return 'fab_bay';
  if (s.includes('west_airlock') || (s.includes('west') && s.includes('airlock'))) return 'west_airlock';
  if (s.includes('east_airlock') || (s.includes('east') && s.includes('airlock'))) return 'east_airlock';
  if (s.includes('ice')) return 'ice_crater';
  if (s.includes('ore')) return 'ore_ridge';
  if (s.includes('launch') || s.includes('pad')) return 'launchpad';
  return 'generic';
}

export function polygonToRect(points: Array<{ x: number; y: number }>): RoomRect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return {
    x: minX,
    y: minY,
    w: Math.max(20, maxX - minX),
    h: Math.max(20, maxY - minY),
  };
}

export function getRoomCenter(rect: RoomRect): { x: number; y: number } {
  return { x: rect.x + rect.w * 0.5, y: rect.y + rect.h * 0.5 };
}
