import type { CoatKey } from '../types';

export const PALETTE = {
  // Midnight-indigo manicured estate gardens
  gardenBgDeep: '#131b2b',
  gardenBgMid: '#1b263b',
  gardenLawn: '#213533',
  gardenLawnLight: '#2c4641',
  hedgeDark: '#162923',
  hedgeMid: '#234237',
  hedgeHighlight: '#365e4c',
  flagstone: '#48525e',
  flagstoneLight: '#636e7a',
  moonlight: 'rgba(186, 214, 245, 0.14)',
  windowSpill: 'rgba(255, 204, 118, 0.24)',
  fountainWater: '#3f768c',
  fountainRipple: '#86c6d8',

  // Architectural exterior walls & mahogany trim
  stoneWallOuter: '#352e2b',
  stoneWallCap: '#594e47',
  stoneWallTrim: '#231c18',
  mahoganyWall: '#3b241c',
  mahoganyTrim: '#633c2a',
  brassGold: '#d8ab5b',
  brassBright: '#f5d286',
  brassDark: '#8b6530',

  // Warm Room Palettes (Candlelit & Moonlit Illustrated Grand Estate)
  foyerParquet: '#d4b483',
  foyerParquetDark: '#be9b68',
  foyerCarpet: '#8f2e32',

  libraryFloor: '#6b422d',
  libraryCarpet: '#8b3a3a',
  libraryCarpetTrim: '#d8ab5b',
  libraryShelf: '#45261a',

  conservatoryTileA: '#d9decb',
  conservatoryTileB: '#4f8a6e',
  conservatoryGlass: 'rgba(130, 198, 174, 0.22)',
  conservatoryMullion: '#2a4d3f',

  kitchenTileA: '#9b8d7e',
  kitchenTileB: '#6a5d52',
  kitchenCopper: '#c96f3b',
  kitchenCopperShine: '#f1a76e',

  diningFloor: '#966c48',
  diningFloorDark: '#7e5737',
  diningCloth: '#f1e7d2',

  studyFloor: '#7c5338',
  studyRug: '#3a5649',
  studyHearthGlow: '#ff9642',

  clockworkFloor: '#5b5349',
  clockworkFloorGrid: '#474038',
  clockworkBrass: '#cfa14e',
  clockworkGearDark: '#7b5c28',

  cellarCobble: '#4e5054',
  cellarCobbleLight: '#65686d',
  cellarMoss: '#3d5846',
  cellarBarrel: '#7d4f2d',

  // Lighting, alerts & forensics
  candleWarm: 'rgba(255, 210, 130, 0.26)',
  lightsOutVeil: 'rgba(9, 13, 26, 0.80)',
  flashlightWarm: 'rgba(255, 224, 152, 0.44)',
  boilerGlow: 'rgba(235, 76, 48, 0.34)',
  secretPassageGold: '#f2c36b',
  secretPassageGlow: 'rgba(242, 195, 107, 0.45)',
  crimsonDanger: '#c83737',
  parchment: '#f5ebd6',
  parchmentDark: '#dfcfa9',
  inkDark: '#231712',
} as const;

export const COAT_STYLES: Record<
  CoatKey,
  { fill: string; shade: string; hat: string; trim: string; text: string; title: string }
> = {
  scarlet: {
    fill: '#c83b3b',
    shade: '#8c2222',
    hat: '#6e1919',
    trim: '#f5d286',
    text: '#ff8f8f',
    title: 'Lady Scarlet',
  },
  cobalt: {
    fill: '#2e63ad',
    shade: '#1d4175',
    hat: '#203657',
    trim: '#a9cdf5',
    text: '#88b9ff',
    title: 'Inspector Cobalt',
  },
  emerald: {
    fill: '#2d825f',
    shade: '#1c573f',
    hat: '#183f30',
    trim: '#b8e8cf',
    text: '#7be0b4',
    title: 'Dr. Emerald',
  },
  amber: {
    fill: '#d98f2b',
    shade: '#9c6014',
    hat: '#78480e',
    trim: '#fce3a8',
    text: '#f8c770',
    title: 'Duchess Amber',
  },
  plum: {
    fill: '#824396',
    shade: '#572866',
    hat: '#3f1c4b',
    trim: '#dfc0eb',
    text: '#d39ce8',
    title: 'Professor Plum',
  },
  ivory: {
    fill: '#e6dcc5',
    shade: '#b5a688',
    hat: '#5a4e3e',
    trim: '#d8ab5b',
    text: '#f5ebd6',
    title: 'Baron Ivory',
  },
  slate: {
    fill: '#5c6b78',
    shade: '#3a4650',
    hat: '#262f37',
    trim: '#c9d4de',
    text: '#b6c6d4',
    title: 'Butler Slate',
  },
};

export function resolveCoatKey(raw: string | undefined, idx = 0): CoatKey {
  const s = (raw ?? '').toLowerCase();
  const keys: CoatKey[] = ['scarlet', 'cobalt', 'emerald', 'amber', 'plum', 'ivory', 'slate'];
  for (const k of keys) {
    if (s.includes(k)) return k;
  }
  return keys[idx % keys.length];
}
