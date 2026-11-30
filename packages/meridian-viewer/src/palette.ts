import type { FirmId, GoodId, SeasonId } from './types';

export interface FirmPalette {
  id: FirmId;
  shortName: string;
  fullName: string;
  primary: string;
  dark: string;
  light: string;
  tint: string;
  ink: string;
}

export const FIRM_PALETTES: Record<FirmId, FirmPalette> = {
  NORTHWIND: {
    id: 'NORTHWIND',
    shortName: 'Northwind',
    fullName: 'Northwind Extraction Co.',
    primary: '#D4623B',
    dark: '#933D1F',
    light: '#EE9575',
    tint: 'rgba(212, 98, 59, 0.14)',
    ink: '#7D3016',
  },
  IRONWORKS: {
    id: 'IRONWORKS',
    shortName: 'Ironworks',
    fullName: 'Ironworks Fabrication Guild',
    primary: '#2F6690',
    dark: '#1D4260',
    light: '#6A9FC6',
    tint: 'rgba(47, 102, 144, 0.14)',
    ink: '#183A54',
  },
  TIDEWAY: {
    id: 'TIDEWAY',
    shortName: 'Tideway',
    fullName: 'Tideway Freight & Logistics',
    primary: '#D49B27',
    dark: '#966A12',
    light: '#F1C766',
    tint: 'rgba(212, 155, 39, 0.16)',
    ink: '#7A5409',
  },
  HARBORCREST: {
    id: 'HARBORCREST',
    shortName: 'Harborcrest',
    fullName: 'Harborcrest Coastal Ports',
    primary: '#2E6F5E',
    dark: '#1C4B3F',
    light: '#5FA390',
    tint: 'rgba(46, 111, 94, 0.14)',
    ink: '#163D33',
  },
};

export const GOOD_COLORS: Record<GoodId, { fill: string; top: string; stroke: string; label: string }> = {
  raw: {
    fill: '#B66A46',
    top: '#D88D68',
    stroke: '#6E3B23',
    label: 'Raw',
  },
  modules: {
    fill: '#3F7EA6',
    top: '#71AED4',
    stroke: '#234C67',
    label: 'Modules',
  },
  goods: {
    fill: '#E0A32A',
    top: '#F7CE6A',
    stroke: '#7E580C',
    label: 'Goods',
  },
};

export const BASIN_PALETTE = {
  // Sunlit parchment coastal basin (Mini Motorways x Slipways x Dorfromantik)
  parchmentBg: '#EAE2D0',
  highlandBase: '#DFD4BE',
  highlandRidge: '#CDBEA3',
  highlandShadow: '#B9A88C',
  midlandMeadow: '#E8E0CB',
  valleyLush: '#D6DBB5',
  valleyTerrace: '#C5CE9F',
  coastalSand: '#EFE5CC',
  contourInk: 'rgba(94, 83, 66, 0.13)',
  contourBold: 'rgba(94, 83, 66, 0.21)',

  // Braided River & Turquoise Bay
  riverOuter: '#79B1BF',
  riverMain: '#5896A8',
  riverDeep: '#457F92',
  riverSheen: 'rgba(255, 253, 245, 0.48)',
  bayShallows: '#85C4CC',
  bayMid: '#58A2B2',
  bayDeep: '#3F869A',
  bayFoam: 'rgba(255, 252, 244, 0.72)',

  // Corridors (Mini Motorways crisp curves)
  roadCasing: '#FFFFFF',
  roadFill: '#D4C7AF',
  roadCenter: 'rgba(104, 92, 74, 0.34)',
  riverLane: 'rgba(72, 136, 156, 0.56)',
  seaLane: 'rgba(54, 128, 146, 0.62)',
  frozenLane: '#BFE4F5',
  frozenStroke: '#6CAFD4',
  congestedGlow: '#E67E22',

  // Contract Ribbons
  ribbonGold: '#E6A922',
  ribbonGoldBright: '#FFE082',
  ribbonAmber: '#E87C22',
  ribbonAmberBright: '#FFBE76',
  ribbonCrimson: '#D63838',
  ribbonCrimsonBright: '#FF7675',

  // Vault Runway Halos
  runwayEmerald: '#22A378',
  runwayAmber: '#E89B22',
  runwayCrimson: '#DC3535',

  // Bankrupt / Neutral / Spot
  bankruptFill: '#61686F',
  bankruptDark: '#41474D',
  bankruptLight: '#878E96',
  spotBg: '#F6F1E5',
  spotRim: '#756D60',
  spotAccent: '#585247',

  // Ink & shadows
  ink: '#2C2A25',
  inkSoft: '#635D52',
  shadow: 'rgba(44, 40, 32, 0.18)',
  rimWhite: '#FFFDF8',
} as const;

export interface SeasonTheme {
  id: SeasonId;
  name: string;
  subtitle: string;
  sunColor: string;
  washColor: string;
  washAlpha: number;
  northFrostAlpha: number;
  badgeBg: string;
  badgeInk: string;
}

export const SEASON_THEMES: Record<SeasonId, SeasonTheme> = {
  spring: {
    id: 'spring',
    name: 'Spring Ramp',
    subtitle: 'Balanced basin flow',
    sunColor: '#F4C44E',
    washColor: '#F3F8E4',
    washAlpha: 0.05,
    northFrostAlpha: 0,
    badgeBg: 'rgba(46, 111, 94, 0.13)',
    badgeInk: '#21584A',
  },
  summer: {
    id: 'summer',
    name: 'Summer Peak',
    subtitle: 'East surge · Fast river',
    sunColor: '#F59E2D',
    washColor: '#FFF0C4',
    washAlpha: 0.08,
    northFrostAlpha: 0,
    badgeBg: 'rgba(212, 155, 39, 0.17)',
    badgeInk: '#8A5E08',
  },
  autumn: {
    id: 'autumn',
    name: 'Autumn Crunch',
    subtitle: 'West surge · +15% wear',
    sunColor: '#D96B38',
    washColor: '#E59656',
    washAlpha: 0.085,
    northFrostAlpha: 0,
    badgeBg: 'rgba(212, 98, 59, 0.15)',
    badgeInk: '#8F391B',
  },
  winter: {
    id: 'winter',
    name: 'Winter Freeze',
    subtitle: 'Northern lanes iced · +20% WTP',
    sunColor: '#6EB5D9',
    washColor: '#CFE6F5',
    washAlpha: 0.11,
    northFrostAlpha: 0.36,
    badgeBg: 'rgba(47, 102, 144, 0.15)',
    badgeInk: '#1F4B6E',
  },
};
