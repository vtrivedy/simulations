import type { ItemKind } from '../types';

export const PALETTE = {
  // Warm Sunlit Martian Exterior (Oxygen Not Included x RimWorld x Mars Horizon)
  marsSkyWash: '#cf744c',
  marsBase: '#c96f49',
  marsDeep: '#ad5332',
  marsMid: '#bd623e',
  marsHighlight: '#df9368',
  marsPaleSand: '#e7a97e',
  marsCraterShadow: '#8c3d23',
  marsCraterRim: '#e9ad82',
  marsRockDark: '#6e3220',
  marsRockMid: '#94482e',
  marsRockLight: '#cb7a52',

  // Concrete Launchpad
  padConcrete: '#b7a996',
  padConcreteLight: '#cdc1af',
  padConcreteDark: '#8c7e6d',
  padScorch: 'rgba(54, 34, 24, 0.42)',
  padHazardYellow: '#e8b343',
  padHazardDark: '#3c3029',

  // Habitat Architectural Cutaway (Cream & Warm Steel)
  wallOuter: '#433833',
  wallMid: '#685b53',
  wallBevel: '#dfd2be',
  wallCladding: '#cfc0aa',
  wallShadow: 'rgba(58, 22, 11, 0.34)',
  floorCream: '#f2eadc',
  floorTileLine: 'rgba(138, 121, 102, 0.22)',
  floorSteel: '#d9d3c7',
  floorDome: '#f6f0e4',
  floorHydro: '#e2efe1',
  floorAirlock: '#cfc9be',

  // Atmospheric Pressure / O2 Tints
  atmoNominal: 'rgba(110, 212, 206, 0.08)',
  atmoWarn: 'rgba(242, 166, 56, 0.24)',
  atmoDanger: 'rgba(229, 68, 58, 0.36)',
  atmoVacuum: 'rgba(176, 36, 36, 0.48)',

  // Machinery & Accents
  solarBlue: '#274d75',
  solarBlueLight: '#3c6ea1',
  solarGold: '#e5ba62',
  reactorCyan: '#4cd8e0',
  reactorGold: '#f7c55f',
  electrolyzerBlue: '#48b8dc',
  smelterGlow: '#f27830',
  smelterCore: '#ffd166',
  fabYellow: '#e5a93c',
  hydroGreen: '#4aa66d',
  hydroLeaf: '#72c886',
  airlockOpen: '#48bd82',
  airlockSealed: '#e8a238',
  airlockFault: '#e64d47',

  // Shuttle (Retro-futuristic Mars Horizon Cream & Vermilion)
  shuttleHull: '#f6eee1',
  shuttleShade: '#d5c7b2',
  shuttleStripe: '#d95436',
  shuttleWindow: '#2f4554',
  shuttleFlameOuter: '#f26a2e',
  shuttleFlameInner: '#fff0a8',

  // Text & Ink
  inkDark: '#38251c',
  inkLabel: '#4f3a2e',
  inkCream: '#fcf4e6',
} as const;

export interface CrewColorTheme {
  suit: string;
  suitDark: string;
  trim: string;
  visor: string;
  dot: string;
  label: string;
}

export const CREW_THEMES: CrewColorTheme[] = [
  {
    suit: '#e05c43',
    suitDark: '#a63925',
    trim: '#f7d58b',
    visor: '#8de2f2',
    dot: '#e86f58',
    label: 'Coral',
  },
  {
    suit: '#3c80b8',
    suitDark: '#235682',
    trim: '#d8ebf8',
    visor: '#ffd98a',
    dot: '#5aa0d9',
    label: 'Cobalt',
  },
  {
    suit: '#49a374',
    suitDark: '#2c6e4b',
    trim: '#d7f2df',
    visor: '#9be7f0',
    dot: '#64c290',
    label: 'Emerald',
  },
  {
    suit: '#dfa038',
    suitDark: '#a66d1b',
    trim: '#fff0c8',
    visor: '#8ad8eb',
    dot: '#f0b64f',
    label: 'Amber',
  },
  {
    suit: '#8c66c4',
    suitDark: '#5e3f91',
    trim: '#e9ddfc',
    visor: '#ffe29c',
    dot: '#a882de',
    label: 'Violet',
  },
];

export const ITEM_STYLE: Record<
  ItemKind,
  { color: string; stroke: string; label: string; short: string }
> = {
  ice: { color: '#7be0f5', stroke: '#2c7994', label: 'Ice', short: 'ICE' },
  ore: { color: '#b86843', stroke: '#5e2e1b', label: 'Ore', short: 'ORE' },
  fuel: { color: '#3ea4e8', stroke: '#1c4d7a', label: 'Fuel', short: 'FUEL' },
  alloy: { color: '#bfc7cc', stroke: '#545d63', label: 'Alloy', short: 'ALY' },
  patch: { color: '#e65a4f', stroke: '#7a221b', label: 'Patch', short: 'PTCH' },
  payload: { color: '#f5be48', stroke: '#875a12', label: 'Payload', short: 'PLD' },
};

export function getCrewTheme(index: number): CrewColorTheme {
  return CREW_THEMES[((index % CREW_THEMES.length) + CREW_THEMES.length) % CREW_THEMES.length];
}
