import type { DoorwayDef, Point2D, RoomGeometry, SecretPassageDef } from '../types';

export const WORLD_W = 1000;
export const WORLD_H = 600;

/**
 * Canonical 8-room 3-wing Grand Estate Cutaway matching @manor-engine's exact
 * `[0, 1000] x [0, 600]` topology:
 * - North Wing: Study | Library | Conservatory
 * - Central Wing: Dining Hall | Grand Foyer | Kitchen
 * - Basement Wing: Cellar Vault | Clockwork Room
 */
export const DEFAULT_ROOMS: RoomGeometry[] = [
  {
    id: 'study',
    name: 'Study',
    shortName: 'Study',
    x: 70,
    y: 55,
    w: 225,
    h: 160,
    neighbors: ['library', 'dining_hall'],
    landmarkLabel: 'Hearth & Writing Desk',
  },
  {
    id: 'library',
    name: 'Library',
    shortName: 'Library',
    x: 315,
    y: 55,
    w: 370,
    h: 160,
    neighbors: ['study', 'conservatory', 'grand_foyer'],
    landmarkLabel: 'Mahogany Stacks',
  },
  {
    id: 'conservatory',
    name: 'Conservatory',
    shortName: 'Conservatory',
    x: 705,
    y: 55,
    w: 225,
    h: 160,
    neighbors: ['library', 'kitchen'],
    landmarkLabel: 'Moonlit Glasshouse',
  },
  {
    id: 'dining_hall',
    name: 'Dining Hall',
    shortName: 'Dining',
    x: 70,
    y: 235,
    w: 240,
    h: 170,
    neighbors: ['study', 'grand_foyer', 'cellar_vault'],
    landmarkLabel: 'Banquet Chandelier',
  },
  {
    id: 'grand_foyer',
    name: 'Grand Foyer',
    shortName: 'Foyer',
    x: 330,
    y: 235,
    w: 340,
    h: 170,
    neighbors: ['library', 'dining_hall', 'kitchen', 'clockwork_room'],
    hasEmergencyBell: true,
    landmarkLabel: 'Emergency Bell & Parquet',
  },
  {
    id: 'kitchen',
    name: 'Kitchen',
    shortName: 'Kitchen',
    x: 690,
    y: 235,
    w: 240,
    h: 170,
    neighbors: ['conservatory', 'grand_foyer'],
    landmarkLabel: 'Copper Range & Pantry',
  },
  {
    id: 'cellar_vault',
    name: 'Cellar Vault',
    shortName: 'Cellar',
    x: 130,
    y: 425,
    w: 355,
    h: 140,
    neighbors: ['dining_hall', 'clockwork_room'],
    hasBoilerPanel: true,
    landmarkLabel: 'Vintage Casks & Boiler Valve B',
  },
  {
    id: 'clockwork_room',
    name: 'Clockwork Room',
    shortName: 'Clockwork',
    x: 515,
    y: 425,
    w: 355,
    h: 140,
    neighbors: ['grand_foyer', 'cellar_vault'],
    hasDoorLog: true,
    hasBoilerPanel: true,
    hasFusePanel: true,
    landmarkLabel: 'Door-Log Console, Fuse & Valve A',
  },
];

export const DEFAULT_DOORWAYS: DoorwayDef[] = [
  { id: 'door-study-library', from: 'study', to: 'library', x: 305, y: 135, orientation: 'vertical' },
  { id: 'door-library-conservatory', from: 'library', to: 'conservatory', x: 695, y: 135, orientation: 'vertical' },
  { id: 'door-study-dining', from: 'study', to: 'dining_hall', x: 185, y: 225, orientation: 'horizontal' },
  { id: 'door-library-foyer', from: 'library', to: 'grand_foyer', x: 500, y: 225, orientation: 'horizontal' },
  { id: 'door-conservatory-kitchen', from: 'conservatory', to: 'kitchen', x: 815, y: 225, orientation: 'horizontal' },
  { id: 'door-dining-foyer', from: 'dining_hall', to: 'grand_foyer', x: 320, y: 320, orientation: 'vertical' },
  { id: 'door-foyer-kitchen', from: 'grand_foyer', to: 'kitchen', x: 680, y: 320, orientation: 'vertical' },
  { id: 'door-dining-cellar', from: 'dining_hall', to: 'cellar_vault', x: 220, y: 415, orientation: 'horizontal' },
  { id: 'door-foyer-clockwork', from: 'grand_foyer', to: 'clockwork_room', x: 590, y: 415, orientation: 'horizontal' },
  { id: 'door-cellar-clockwork', from: 'cellar_vault', to: 'clockwork_room', x: 500, y: 495, orientation: 'vertical' },
];

export const DEFAULT_SECRET_PASSAGES: SecretPassageDef[] = [
  {
    id: 'secret-library-cellar',
    from: 'library',
    to: 'cellar_vault',
    label: 'Rotating Bookcase Chute',
    waypoints: [
      { x: 420, y: 115 },
      { x: 365, y: 270 },
      { x: 345, y: 470 },
    ],
    publicShortestHops: 3,
  },
  {
    id: 'secret-study-conservatory',
    from: 'study',
    to: 'conservatory',
    label: 'Attic Cornice Crawlway',
    waypoints: [
      { x: 182, y: 80 },
      { x: 500, y: 26 },
      { x: 818, y: 80 },
    ],
    publicShortestHops: 2,
  },
  {
    id: 'secret-kitchen-clockwork',
    from: 'kitchen',
    to: 'clockwork_room',
    label: 'Dumbwaiter Shaft',
    waypoints: [
      { x: 845, y: 355 },
      { x: 878, y: 422 },
      { x: 785, y: 485 },
    ],
    publicShortestHops: 2,
  },
];

export interface CameraTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
  viewW: number;
  viewH: number;
}

export function computeCamera(
  canvasW: number,
  canvasH: number,
  drawerOpen: boolean,
  drawerWidth = 376
): CameraTransform {
  const topPad = 64;
  const bottomPad = 64;
  const leftPad = 14;
  const rightPad = drawerOpen ? drawerWidth + 18 : 14;

  const availW = Math.max(320, canvasW - leftPad - rightPad);
  const availH = Math.max(240, canvasH - topPad - bottomPad);

  const scale = Math.min(availW / WORLD_W, availH / WORLD_H);
  const offsetX = leftPad + (availW - WORLD_W * scale) * 0.5;
  const offsetY = topPad + (availH - WORLD_H * scale) * 0.5;

  return { scale, offsetX, offsetY, viewW: canvasW, viewH: canvasH };
}

export function screenToWorld(
  sx: number,
  sy: number,
  cam: CameraTransform
): { x: number; y: number } {
  return {
    x: (sx - cam.offsetX) / cam.scale,
    y: (sy - cam.offsetY) / cam.scale,
  };
}

export function getRoomCenter(room: RoomGeometry): { x: number; y: number } {
  return { x: room.x + room.w * 0.5, y: room.y + room.h * 0.5 };
}

export function getAgentSlotInRoom(
  room: RoomGeometry,
  slotIndex: number,
  totalInRoom: number
): { x: number; y: number } {
  const cx = room.x + room.w * 0.5;
  const cy = room.y + room.h * 0.54;

  if (totalInRoom <= 1) {
    return { x: cx, y: cy };
  }

  const rx = Math.min(room.w * 0.28, 66);
  const ry = Math.min(room.h * 0.24, 34);
  const angle = -Math.PI * 0.72 + (slotIndex / totalInRoom) * Math.PI * 2;
  return {
    x: cx + Math.cos(angle) * rx,
    y: cy + Math.sin(angle) * ry,
  };
}

export function getSecretPassageCurve(
  fromRoom: RoomGeometry,
  toRoom: RoomGeometry,
  passageIdx: number,
  waypoints?: Point2D[]
): { x0: number; y0: number; cx: number; cy: number; x1: number; y1: number } {
  if (waypoints && waypoints.length >= 3) {
    return {
      x0: waypoints[0].x,
      y0: waypoints[0].y,
      cx: waypoints[1].x,
      cy: waypoints[1].y,
      x1: waypoints[waypoints.length - 1].x,
      y1: waypoints[waypoints.length - 1].y,
    };
  }
  const p0 = getRoomCenter(fromRoom);
  const p1 = getRoomCenter(toRoom);
  const mx = (p0.x + p1.x) * 0.5;
  const my = (p0.y + p1.y) * 0.5;
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const bend = (passageIdx % 2 === 0 ? 1 : -1) * Math.min(72, len * 0.2);

  return {
    x0: p0.x,
    y0: p0.y,
    cx: mx + nx * bend,
    cy: my + ny * bend,
    x1: p1.x,
    y1: p1.y,
  };
}

export function evalQuadBezier(
  c: { x0: number; y0: number; cx: number; cy: number; x1: number; y1: number },
  t: number
): { x: number; y: number } {
  const mt = 1 - t;
  return {
    x: mt * mt * c.x0 + 2 * mt * t * c.cx + t * t * c.x1,
    y: mt * mt * c.y0 + 2 * mt * t * c.cy + t * t * c.y1,
  };
}
