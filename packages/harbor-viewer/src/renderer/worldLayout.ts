export interface Point {
  x: number;
  y: number;
}

export interface IslandDef {
  id: string;
  name: string;
  labelPos: Point;
  center: Point;
  outerPoly: Point[];
  innerPoly: Point[];
  highPoly?: Point[];
  kind: 'forest' | 'fishery' | 'quarry' | 'dockyard' | 'seawall';
}

export interface BridgeDef {
  from: string;
  to: string;
  p1: Point;
  p2: Point;
  width: number;
}

export interface PierDef {
  index: number;
  baseX: number;
  tipX: number;
  y: number;
  shipDockX: number;
  shipDockY: number;
}

export const WORLD_WIDTH = 1000;
export const WORLD_HEIGHT = 620;

export const ZONE_CENTERS: Record<string, Point> = {
  pinewood: { x: 215, y: 175 },
  shoal: { x: 220, y: 455 },
  quarry: { x: 545, y: 118 },
  dockyard: { x: 485, y: 325 },
  seawall: { x: 735, y: 325 },
  piers: { x: 785, y: 325 }
};

export const ISLANDS: IslandDef[] = [
  {
    id: 'pinewood',
    name: 'Pinewood Isle',
    labelPos: { x: 205, y: 274 },
    center: { x: 215, y: 175 },
    kind: 'forest',
    outerPoly: [
      { x: 105, y: 145 },
      { x: 132, y: 95 },
      { x: 202, y: 74 },
      { x: 278, y: 88 },
      { x: 328, y: 132 },
      { x: 334, y: 196 },
      { x: 298, y: 244 },
      { x: 224, y: 262 },
      { x: 146, y: 246 },
      { x: 104, y: 204 }
    ],
    innerPoly: [
      { x: 122, y: 149 },
      { x: 147, y: 109 },
      { x: 205, y: 92 },
      { x: 268, y: 103 },
      { x: 310, y: 140 },
      { x: 314, y: 191 },
      { x: 282, y: 230 },
      { x: 222, y: 244 },
      { x: 158, y: 231 },
      { x: 120, y: 196 }
    ],
    highPoly: [
      { x: 148, y: 150 },
      { x: 174, y: 122 },
      { x: 234, y: 118 },
      { x: 278, y: 145 },
      { x: 276, y: 190 },
      { x: 228, y: 214 },
      { x: 168, y: 202 }
    ]
  },
  {
    id: 'shoal',
    name: 'Shoal Bay',
    labelPos: { x: 224, y: 556 },
    center: { x: 225, y: 455 },
    kind: 'fishery',
    // C-shaped sandy & grassy crescent wrapping the fishing lagoon
    outerPoly: [
      { x: 102, y: 416 },
      { x: 134, y: 368 },
      { x: 205, y: 356 },
      { x: 262, y: 374 },
      { x: 242, y: 406 },
      { x: 184, y: 402 },
      { x: 158, y: 438 },
      { x: 162, y: 486 },
      { x: 206, y: 506 },
      { x: 274, y: 498 },
      { x: 304, y: 520 },
      { x: 268, y: 546 },
      { x: 178, y: 544 },
      { x: 114, y: 512 },
      { x: 96, y: 462 }
    ],
    innerPoly: [
      { x: 118, y: 418 },
      { x: 144, y: 382 },
      { x: 202, y: 372 },
      { x: 238, y: 382 },
      { x: 226, y: 394 },
      { x: 176, y: 392 },
      { x: 144, y: 432 },
      { x: 148, y: 492 },
      { x: 198, y: 518 },
      { x: 264, y: 514 },
      { x: 276, y: 526 },
      { x: 252, y: 534 },
      { x: 180, y: 531 },
      { x: 128, y: 502 },
      { x: 112, y: 460 }
    ]
  },
  {
    id: 'quarry',
    name: 'Quarry Point',
    labelPos: { x: 545, y: 204 },
    center: { x: 545, y: 118 },
    kind: 'quarry',
    outerPoly: [
      { x: 438, y: 108 },
      { x: 468, y: 66 },
      { x: 548, y: 52 },
      { x: 626, y: 68 },
      { x: 656, y: 112 },
      { x: 642, y: 162 },
      { x: 586, y: 186 },
      { x: 504, y: 188 },
      { x: 446, y: 158 }
    ],
    innerPoly: [
      { x: 454, y: 110 },
      { x: 480, y: 78 },
      { x: 548, y: 66 },
      { x: 612, y: 80 },
      { x: 638, y: 115 },
      { x: 624, y: 152 },
      { x: 576, y: 172 },
      { x: 508, y: 172 },
      { x: 462, y: 148 }
    ],
    highPoly: [
      { x: 484, y: 108 },
      { x: 516, y: 84 },
      { x: 584, y: 86 },
      { x: 612, y: 116 },
      { x: 590, y: 146 },
      { x: 516, y: 148 }
    ]
  },
  {
    id: 'dockyard',
    name: 'Old Dockyard',
    labelPos: { x: 485, y: 432 },
    center: { x: 485, y: 325 },
    kind: 'dockyard',
    outerPoly: [
      { x: 372, y: 298 },
      { x: 404, y: 244 },
      { x: 478, y: 226 },
      { x: 556, y: 242 },
      { x: 598, y: 292 },
      { x: 594, y: 364 },
      { x: 548, y: 408 },
      { x: 472, y: 416 },
      { x: 398, y: 396 },
      { x: 368, y: 350 }
    ],
    innerPoly: [
      { x: 388, y: 300 },
      { x: 416, y: 258 },
      { x: 480, y: 242 },
      { x: 545, y: 256 },
      { x: 580, y: 298 },
      { x: 576, y: 356 },
      { x: 536, y: 394 },
      { x: 474, y: 400 },
      { x: 410, y: 382 },
      { x: 384, y: 344 }
    ]
  },
  {
    id: 'seawall',
    name: 'Outer Seawall & Piers',
    labelPos: { x: 726, y: 562 },
    center: { x: 735, y: 325 },
    kind: 'seawall',
    // Elongated eastern harbor promenade & breakwater spine
    outerPoly: [
      { x: 702, y: 132 },
      { x: 744, y: 120 },
      { x: 774, y: 162 },
      { x: 778, y: 258 },
      { x: 778, y: 392 },
      { x: 768, y: 492 },
      { x: 732, y: 538 },
      { x: 694, y: 518 },
      { x: 696, y: 438 },
      { x: 692, y: 325 },
      { x: 694, y: 210 }
    ],
    innerPoly: [
      { x: 712, y: 144 },
      { x: 740, y: 136 },
      { x: 762, y: 170 },
      { x: 764, y: 260 },
      { x: 764, y: 390 },
      { x: 754, y: 484 },
      { x: 728, y: 522 },
      { x: 706, y: 506 },
      { x: 708, y: 436 },
      { x: 706, y: 325 },
      { x: 706, y: 212 }
    ]
  }
];

export const LAGOON_CENTER: Point = { x: 248, y: 446 };

export const BRIDGES: BridgeDef[] = [
  {
    from: 'pinewood',
    to: 'dockyard',
    p1: { x: 300, y: 222 },
    p2: { x: 402, y: 274 },
    width: 18
  },
  {
    from: 'shoal',
    to: 'dockyard',
    p1: { x: 278, y: 418 },
    p2: { x: 396, y: 368 },
    width: 18
  },
  {
    from: 'quarry',
    to: 'dockyard',
    p1: { x: 528, y: 174 },
    p2: { x: 504, y: 242 },
    width: 18
  },
  {
    from: 'dockyard',
    to: 'seawall',
    p1: { x: 582, y: 324 },
    p2: { x: 704, y: 324 },
    width: 22
  }
];

export const PIERS: PierDef[] = [
  { index: 0, baseX: 760, tipX: 842, y: 196, shipDockX: 868, shipDockY: 196 },
  { index: 1, baseX: 760, tipX: 842, y: 324, shipDockX: 868, shipDockY: 324 },
  { index: 2, baseX: 760, tipX: 842, y: 448, shipDockX: 868, shipDockY: 448 }
];

// Default positions for 5 curved coastal seawall rampart segments guarding the outer flank
export const DEFAULT_SEAWALL_ANCHORS: Array<{ id: string; name: string; x: number; y: number; angle: number }> = [
  { id: 'sw-north', name: 'North Bastion', x: 746, y: 132, angle: 0.42 },
  { id: 'sw-upper', name: 'Upper Rampart', x: 774, y: 256, angle: 1.54 },
  { id: 'sw-gate', name: 'Harbor Gate Wall', x: 774, y: 386, angle: 1.59 },
  { id: 'sw-south', name: 'South Bulwark', x: 756, y: 492, angle: 2.02 },
  { id: 'sw-shoal', name: 'Breakwater Point', x: 678, y: 524, angle: 2.86 }
];

// 32 deterministic stylized pine tree slots on Pinewood Isle (sorted top-to-bottom for crisp painter's layering)
export const PINE_SLOTS: Array<{ x: number; y: number; scale: number; seed: number }> = [
  { x: 186, y: 102, scale: 0.92, seed: 1 },
  { x: 224, y: 100, scale: 1.04, seed: 2 },
  { x: 256, y: 108, scale: 0.96, seed: 3 },
  { x: 152, y: 118, scale: 0.95, seed: 4 },
  { x: 204, y: 118, scale: 1.12, seed: 5 },
  { x: 242, y: 124, scale: 1.02, seed: 6 },
  { x: 284, y: 126, scale: 0.9, seed: 7 },
  { x: 134, y: 142, scale: 0.88, seed: 8 },
  { x: 170, y: 138, scale: 1.08, seed: 9 },
  { x: 222, y: 139, scale: 1.15, seed: 10 },
  { x: 264, y: 144, scale: 1.04, seed: 11 },
  { x: 300, y: 148, scale: 0.86, seed: 12 },
  { x: 150, y: 162, scale: 1.0, seed: 13 },
  { x: 192, y: 158, scale: 1.14, seed: 14 },
  { x: 242, y: 162, scale: 1.1, seed: 15 },
  { x: 282, y: 166, scale: 0.96, seed: 16 },
  { x: 128, y: 178, scale: 0.9, seed: 17 },
  { x: 168, y: 180, scale: 1.06, seed: 18 },
  { x: 214, y: 178, scale: 1.12, seed: 19 },
  { x: 256, y: 182, scale: 1.02, seed: 20 },
  { x: 304, y: 180, scale: 0.85, seed: 21 },
  { x: 146, y: 200, scale: 0.96, seed: 22 },
  { x: 188, y: 198, scale: 1.08, seed: 23 },
  { x: 234, y: 200, scale: 1.05, seed: 24 },
  { x: 274, y: 202, scale: 0.94, seed: 25 },
  { x: 166, y: 218, scale: 0.92, seed: 26 },
  { x: 206, y: 218, scale: 1.0, seed: 27 },
  { x: 248, y: 218, scale: 0.92, seed: 28 },
  { x: 192, y: 234, scale: 0.86, seed: 29 },
  { x: 228, y: 234, scale: 0.88, seed: 30 }
];
