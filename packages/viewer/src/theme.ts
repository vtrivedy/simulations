import type { ReplaySession } from './types';

export type Biome = 'coast' | 'hills' | 'plains' | 'desert' | 'metro' | 'port';

export type RGB = [number, number, number];

export interface BiomeStyle {
  low: RGB;
  high: RGB;
  /** Operator accent used for banners, bubbles and ownership marks */
  accent: string;
  label: string;
}

/** Warm, hand-painted world palette (Mini Motorways x Dorfromantik x SimCity). */
export const BIOMES: Record<Biome, BiomeStyle> = {
  coast: { low: [186, 210, 146], high: [150, 189, 118], accent: '#2f7fc1', label: 'Coastal meadow' },
  hills: { low: [142, 186, 124], high: [100, 152, 100], accent: '#8a5cc7', label: 'Forest hills' },
  plains: { low: [201, 214, 134], high: [176, 194, 108], accent: '#df7f1b', label: 'Golden plains' },
  desert: { low: [236, 202, 124], high: [217, 169, 86], accent: '#2e9b62', label: 'Sunlit plateau' },
  metro: { low: [214, 199, 174], high: [189, 173, 150], accent: '#d4453c', label: 'Sandstone metro' },
  port: { low: [203, 195, 178], high: [174, 167, 151], accent: '#10a09c', label: 'Harbor district' }
};

export const WATER_DEEP: RGB = [36, 92, 128];
export const WATER_MID: RGB = [60, 140, 170];
export const WATER_SHALLOW: RGB = [126, 204, 205];
export const SAND: RGB = [244, 229, 185];

export const INK = '#3b3127';
export const INK_SOFT = '#7a6b58';
export const CREAM = '#fbf4e4';
export const CREAM_EDGE = '#dfcfa9';

/** Transmission-line load colours: teal -> gold -> amber -> coral. */
export function thermalColor(pct: number): string {
  if (pct >= 92) return '#ef5448';
  if (pct >= 72) return '#f08a36';
  if (pct >= 48) return '#f2c14a';
  return '#38b8a0';
}

export function biomeForRegionId(id: string, index: number): Biome {
  const k = id.toLowerCase();
  if (k.includes('southeast') || k.includes('port')) return 'port';
  if (k.includes('south')) return 'metro';
  if (k.includes('north')) return 'hills';
  if (k.includes('central')) return 'plains';
  if (k.includes('east')) return 'desert';
  if (k.includes('west')) return 'coast';
  const order: Biome[] = ['coast', 'hills', 'plains', 'desert', 'metro', 'port'];
  return order[index % order.length];
}

export function rgbCss(c: RGB, a = 1): string {
  return `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${a})`;
}

export function mixHex(hex: string, withRgb: RGB, t: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgb(${Math.round(r + (withRgb[0] - r) * t)}, ${Math.round(g + (withRgb[1] - g) * t)}, ${Math.round(b + (withRgb[2] - b) * t)})`;
}

export function hexToRgba(hex: string, a: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/** Idempotently recolour a session with the game palette and assign each operator a biome. */
export function applyGamePalette(session: ReplaySession): ReplaySession {
  session.operators.forEach((op, i) => {
    const biome = biomeForRegionId(op.id, i);
    op.biome = biome;
    op.color = BIOMES[biome].accent;
    op.territoryColor = hexToRgba(BIOMES[biome].accent, 0.1);
  });
  return session;
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Small seeded PRNG (mulberry32). */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
