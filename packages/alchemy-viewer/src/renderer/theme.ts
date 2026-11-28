import type { BaseEssenceId, BenchId, ReagentDef } from '../types';

export const WORLD_W = 1260;
export const WORLD_H = 780;

export const PALETTE = {
  // Sunlit Renaissance Workshop
  walnutDark: '#472d19',
  walnutMid: '#6b472a',
  walnutLight: '#875c38',
  walnutHighlight: '#a57449',

  parchmentLight: '#f6ecd7',
  parchmentMid: '#ebd9b8',
  parchmentDeep: '#d8be94',
  parchmentEdge: '#b89562',
  inkDark: '#362113',
  inkSepia: '#5d3e24',
  inkSoft: '#815d3c',

  brassBright: '#f5cf72',
  brassMid: '#c7923e',
  brassDeep: '#8c5f20',
  brassShadow: '#4d310e',

  // Luminous Alchemical Potions
  aether: '#2f9ad6',
  aetherGlow: '#82d7ff',
  cinder: '#e36f24',
  cinderGlow: '#ffbc63',
  brine: '#26a69a',
  brineGlow: '#7ee6dc',
  verdant: '#389e52',
  verdantGlow: '#8de497',

  tier2: '#d98c2b',
  tier3: '#3489b8',
  tier4: '#8b4ed1',
  tier4Gold: '#f2c44e',

  crimson: '#d63e36',
  crimsonGlow: '#ff8a80',
  emerald: '#2e9c53',
  frost: '#7cc6e8',
} as const;

export const DEFAULT_REAGENTS: Record<string, ReagentDef> = {
  // Tier 1: Base Essences
  aether: { id: 'aether', name: 'Aether Dew', shortName: 'Aether', tier: 1, color: '#2f9ad6', glow: '#82d7ff', baseValue: 5 },
  cinder: { id: 'cinder', name: 'Cinder Ash', shortName: 'Cinder', tier: 1, color: '#e36f24', glow: '#ffbc63', baseValue: 5 },
  brine: { id: 'brine', name: 'Abyssal Brine', shortName: 'Brine', tier: 1, color: '#26a69a', glow: '#7ee6dc', baseValue: 5 },
  verdant: { id: 'verdant', name: 'Verdant Sap', shortName: 'Verdant', tier: 1, color: '#389e52', glow: '#8de497', baseValue: 5 },

  // Tier 2: 6 Canonical alchemy.v1 Compounds
  aludel_vapor: { id: 'aludel_vapor', name: 'Aludel Vapor', shortName: 'Aludel Vap', tier: 2, color: '#3a9fd8', glow: '#98dcff', baseValue: 26 },
  vitriol_oil: { id: 'vitriol_oil', name: 'Vitriol Oil', shortName: 'Vitriol Oil', tier: 2, color: '#35a989', glow: '#8be8ce', baseValue: 28 },
  azoth_slurry: { id: 'azoth_slurry', name: 'Azoth Slurry', shortName: 'Azoth Slur', tier: 2, color: '#4794b8', glow: '#9cdcf5', baseValue: 28 },
  quicksilver_gel: { id: 'quicksilver_gel', name: 'Quicksilver Gel', shortName: 'Quicksilver', tier: 2, color: '#7a8ea8', glow: '#cadbf0', baseValue: 30 },
  saffron_tincture: { id: 'saffron_tincture', name: 'Saffron Tincture', shortName: 'Saffron Tin', tier: 2, color: '#dc9326', glow: '#ffe082', baseValue: 28 },
  obsidian_flux: { id: 'obsidian_flux', name: 'Obsidian Flux', shortName: 'Obsidian', tier: 2, color: '#b85a32', glow: '#ffac80', baseValue: 30 },

  // Tier 3: 4 Canonical alchemy.v1 Refinements
  lunar_amalgam: { id: 'lunar_amalgam', name: 'Lunar Amalgam', shortName: 'Lunar Amg', tier: 3, color: '#5b7ed6', glow: '#b0caff', baseValue: 82 },
  crimson_ignis: { id: 'crimson_ignis', name: 'Crimson Ignis', shortName: 'Crim Ignis', tier: 3, color: '#d94834', glow: '#ff9d8a', baseValue: 86 },
  cerulean_ether: { id: 'cerulean_ether', name: 'Cerulean Ether', shortName: 'Cerul Eth', tier: 3, color: '#2b95c4', glow: '#8ce2ff', baseValue: 84 },
  emerald_spirit: { id: 'emerald_spirit', name: 'Emerald Spirit', shortName: 'Em Spirit', tier: 3, color: '#2a9c64', glow: '#82f0ba', baseValue: 88 },

  // Tier 4: 2 Canonical alchemy.v1 Master Elixirs
  philosopher_salt: { id: 'philosopher_salt', name: "Philosopher's Salt", shortName: 'Phil Salt', tier: 4, color: '#8f4cd9', glow: '#e2b5ff', baseValue: 240 },
  solar_quintessence: { id: 'solar_quintessence', name: 'Solar Quintessence', shortName: 'Solar Quin', tier: 4, color: '#d99a1e', glow: '#ffea8a', baseValue: 260 },

  // Catalysts & Byproduct
  silver_filings: { id: 'silver_filings', name: 'Silver Filings', shortName: 'Silver Cat', tier: 1, color: '#9baab8', glow: '#e0edf8', baseValue: 18 },
  quartz_prism: { id: 'quartz_prism', name: 'Quartz Prism', shortName: 'Quartz Cat', tier: 1, color: '#c4a6e8', glow: '#f0e0ff', baseValue: 22 },
  alchemical_slag: { id: 'alchemical_slag', name: 'Alchemical Slag', shortName: 'Slag', tier: 1, color: '#6b5c4e', glow: '#a89684', baseValue: 2 },
};

const FALLBACK_COLORS: Record<number, { color: string; glow: string }> = {
  1: { color: '#4da3c4', glow: '#a2e0f7' },
  2: { color: '#d48b31', glow: '#f8cb7c' },
  3: { color: '#4d7ac9', glow: '#a4c4ff' },
  4: { color: '#9452d6', glow: '#e6beff' },
};

export function getReagentStyle(id: string, reagents?: Record<string, ReagentDef>, tierFallback = 2): { color: string; glow: string; name: string; shortName: string } {
  const fromMap = reagents?.[id] ?? DEFAULT_REAGENTS[id];
  if (fromMap) {
    return {
      color: fromMap.color,
      glow: fromMap.glow,
      name: fromMap.name,
      shortName: fromMap.shortName,
    };
  }
  // Hash-derived warm jewel tone for any dynamic compound name from engine
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  const jewelHues = [28, 165, 205, 272, 345, 130, 44, 232];
  const hue = jewelHues[Math.abs(hash) % jewelHues.length];
  const fb = FALLBACK_COLORS[tierFallback] ?? FALLBACK_COLORS[2];
  const pretty = id
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return {
    color: id ? `hsl(${hue}, 58%, 47%)` : fb.color,
    glow: id ? `hsl(${hue}, 82%, 74%)` : fb.glow,
    name: pretty,
    shortName: pretty.length > 12 ? pretty.slice(0, 11) + '…' : pretty,
  };
}

// ===== WORKSHOP TABLETOP GEOMETRY (1260 x 780) =====
// Clean non-overlapping zones:
// - Left column (x: 42..196): 4 Essence Supply Vats
// - Center arena (x: 236..950, y: 58..508): 2x2 Workbenches + Horizontal Brass Automaton Track (y: 284)
// - Bottom-Center (x: 236..950, y: 534..746): Inlaid Discovery Constellation Parchment Map
// - Right column (x: 980..1218): Peak Rate Medallion + Floating Guild Order Scrolls

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const LAYOUT = {
  tableMargin: 18,
  parchmentRect: { x: 30, y: 30, w: WORLD_W - 60, h: WORLD_H - 60 } as Rect,

  // 4 Supply Vats along the left wall
  vats: {
    aether: { x: 56, y: 66, w: 136, h: 148 },
    cinder: { x: 56, y: 234, w: 136, h: 148 },
    brine: { x: 56, y: 402, w: 136, h: 148 },
    verdant: { x: 56, y: 570, w: 136, h: 148 },
  } as Record<BaseEssenceId, Rect>,

  // Overhead horizontal brass gantry rail bisecting top & bottom workbench rows
  gantry: {
    x1: 218,
    x2: 966,
    y: 282,
  },

  // 4 Spacious Workbenches in 2x2 grid
  benches: {
    crucible: { x: 248, y: 56, w: 326, h: 196 },
    distiller: { x: 608, y: 56, w: 326, h: 196 },
    condenser: { x: 248, y: 318, w: 326, h: 196 },
    catalyst_rig: { x: 608, y: 318, w: 326, h: 196 },
  } as Record<BenchId, Rect>,

  // Inlaid Hidden-Law Discovery Constellation Map (bottom center)
  constellation: { x: 248, y: 534, w: 686, h: 204 } as Rect,

  // Right column: Peak Value Rate medallion + Guild Order Scrolls
  peakMedallion: { x: 978, y: 56, w: 238, h: 120 } as Rect,
  ordersColumn: { x: 978, y: 192, w: 238, h: 546 } as Rect,
};

export function getStationAnchor(target: BaseEssenceId | BenchId | 'orders'): { x: number; y: number } {
  if (target === 'orders') {
    return { x: LAYOUT.ordersColumn.x + 28, y: LAYOUT.ordersColumn.y + 88 };
  }
  if (target in LAYOUT.vats) {
    const r = LAYOUT.vats[target as BaseEssenceId];
    return { x: r.x + r.w - 14, y: r.y + r.h * 0.52 };
  }
  const r = LAYOUT.benches[target as BenchId];
  return { x: r.x + r.w * 0.5, y: r.y + r.h * 0.56 };
}

export function tempToFlameColor(temp: number): { outer: string; mid: string; core: string } {
  if (temp < 180) {
    return { outer: '#d96b27', mid: '#f2a541', core: '#ffe9a6' };
  }
  if (temp < 290) {
    return { outer: '#e85d22', mid: '#f7b93e', core: '#fff5c4' };
  }
  if (temp < 390) {
    return { outer: '#d93d2b', mid: '#ff9636', core: '#d9f4ff' };
  }
  return { outer: '#8c44d4', mid: '#56c4f5', core: '#ffffff' };
}

export function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}
