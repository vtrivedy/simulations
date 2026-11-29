import type { AgentId } from './types';

export const PALETTE = {
  // Backdrop / Mist
  mistUncharted: '#EAE3D5',
  mistEdge: '#DDD4C3',
  chartedWash: '#E5DEC9',
  canvasOuterBg: '#E4DCCB',

  // 6 Terrain Layers ("Sunlit Firewatch Valley")
  water: '#4F7B8E',
  waterShoal: '#6D97A8',
  waterFlow: '#8AB2C2',
  waterDeep: '#436A7B',

  floodplain: '#A9B48B',
  floodplainReed: '#8F9E78',
  floodplainSubmerged: '#5F8FA3',

  meadow: '#C9CCA3',
  meadowStipple: '#BCC194',

  woodsFloor: '#B6BC93',
  woodsCanopy: '#6A8463',
  woodsCanopyLight: '#7A9672',
  woodsShadow: '#536B4E',

  ridge: '#D6B892',
  ridgeLight: '#E1C7A5',
  ridgeShadow: '#B8966E',

  cliff: '#7D7872',
  cliffLight: '#9B958C',
  cliffShadow: '#5D5852',

  // Crafted Infrastructure
  trail: '#E6C994',
  trailEdge: '#CFAF77',
  trailStitch: '#B88E52',

  bridgePlank: '#9E5D35',
  bridgeRail: '#5C341C',
  bridgeTruss: '#43535A',
  bridgeRivet: '#CBD5D8',
  bridgeWashed: '#6E4B32',

  baseRoof: '#7C482B',
  baseRoofLight: '#975A38',
  baseCourtyard: '#F5E9D3',

  relayMast: '#3D4849',
  relayOnline: '#18A999',
  relayGlow: '#5EEAD4',
  relayJammed: '#E89B2D',

  depotDeck: '#8D5B34',
  depotRim: '#5C391E',
  crateBody: '#E5C287',
  crateStrap: '#4A3321',

  cacheSkid: '#6F5A45',
  cacheCrate: '#D8A84E',
  cacheTrim: '#7D5B23',

  overlookStone: '#B9A383',
  overlookRing: '#EDE3D2',

  // Radio & Beacons
  meshOnline: '#18A999',
  meshBead: '#5EEAD4',
  meshCut: '#E89B2D',
  walkiePulse: '#F7C948',
  walkieRing: '#FFF6D6',

  beaconDormant: '#4B555B',
  beaconDormantRim: '#869399',
  beaconOffline: '#F0A53A',
  beaconOnline: '#FFB830',
  beaconHalo: '#FFE799',
  beaconSubmerged: '#3E5663',

  // Hazards (Into the Breach Clarity)
  hazardAmber: '#E88D2A',
  hazardCoral: '#D94E3B',
  stormBand: '#3B4B5E',
  stormStreak: '#C9D8E6',

  // Landmarks & Ink
  watermarkInk: '#4A463E',
  rimWhite: '#FFFFFF',
  shadowInk: '#232624',
} as const;

export interface RangerVisualIdentity {
  id: AgentId;
  name: string;
  color: string;
  dark: string;
  emblem: 'triangle' | 'circle' | 'diamond' | 'bar' | 'star';
}

export const RANGER_IDENTITIES: Record<AgentId, RangerVisualIdentity> = {
  alder: { id: 'alder', name: 'Alder', color: '#D94B38', dark: '#9C2E20', emblem: 'triangle' },
  birch: { id: 'birch', name: 'Birch', color: '#2B6CB0', dark: '#1D4B7D', emblem: 'circle' },
  cedar: { id: 'cedar', name: 'Cedar', color: '#D99B1E', dark: '#9B6D10', emblem: 'diamond' },
  delta: { id: 'delta', name: 'Delta', color: '#1A8A7D', dark: '#105E55', emblem: 'bar' },
  ember: { id: 'ember', name: 'Ember', color: '#8A4B8E', dark: '#5E3061', emblem: 'star' },
};

export const AGENT_IDS: AgentId[] = ['alder', 'birch', 'cedar', 'delta', 'ember'];

/**
 * Subtle Firewatch Morning -> Noon -> Golden-Hour Dusk grading (strictly <=10% alpha).
 */
export function getAmbientLighting(round: number): {
  tintColor: string;
  tintAlpha: number;
  vignetteAlpha: number;
} {
  if (round <= 7) {
    const t = Math.max(0, 1 - (round - 1) / 6);
    return { tintColor: '#FFF6E0', tintAlpha: 0.055 * t, vignetteAlpha: 0.02 };
  }
  if (round <= 14) {
    return { tintColor: '#FFF6E0', tintAlpha: 0, vignetteAlpha: 0.015 };
  }
  const t = Math.min(1, (round - 14) / 6);
  return {
    tintColor: '#D97843',
    tintAlpha: 0.075 * t,
    vignetteAlpha: 0.02 + 0.055 * t,
  };
}
