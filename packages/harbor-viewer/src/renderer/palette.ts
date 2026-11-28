export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function hexToRgb(color: string): Rgb {
  const trimmed = color.trim();
  if (trimmed.startsWith('rgb')) {
    const nums = trimmed.match(/\d+/g);
    if (nums && nums.length >= 3) {
      return { r: Number(nums[0]), g: Number(nums[1]), b: Number(nums[2]) };
    }
  }
  const clean = trimmed.replace('#', '');
  const n = parseInt(clean, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function lerpColor(aHex: string, bHex: string, t: number): string {
  const k = Math.max(0, Math.min(1, t));
  const a = hexToRgb(aHex);
  const b = hexToRgb(bHex);
  const r = Math.round(a.r + (b.r - a.r) * k);
  const g = Math.round(a.g + (b.g - a.g) * k);
  const bl = Math.round(a.b + (b.b - a.b) * k);
  return `rgb(${r}, ${g}, ${bl})`;
}

export function rgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export const PALETTE = {
  // Ocean & Shallows (Sunlit Coastal Daylight -> Storm Dusk)
  oceanDeepDay: '#185e6e',
  oceanMidDay: '#207587',
  oceanLightDay: '#2c8e9e',
  shallowDay: '#49b0bc',
  lagoonDay: '#37a3b4',

  oceanDeepStorm: '#10313f',
  oceanMidStorm: '#174354',
  oceanLightStorm: '#22586a',
  shallowStorm: '#2e6f7f',
  lagoonStorm: '#246675',

  // Coastlines & Terrain
  foamCream: '#f4e9d3',
  sandWarm: '#ecd6ae',
  sandShade: '#d5ba8a',
  meadowBase: '#6b9e5e',
  meadowMid: '#7ead69',
  meadowLight: '#8ec077',
  meadowDry: '#9a9d63',

  // Quarry & Stone
  stoneLight: '#c1c8ca',
  stoneMid: '#9ea6a8',
  stoneDark: '#757f82',
  stoneCrack: '#3d4548',

  // Architecture & Timber
  timberLight: '#bd8451',
  timberMid: '#a67042',
  timberDark: '#794e2c',
  terracotta: '#c95b42',
  terracottaLight: '#dc745b',
  terracottaDark: '#993e2b',
  creamWall: '#f5ead6',
  slateRoof: '#4d6473',
  awningCream: '#faf0dc',

  // Pines & Nature
  pineShadow: '#2e5938',
  pineMid: '#3f7648',
  pineHighlight: '#5a9458',
  stumpBark: '#735036',
  stumpTop: '#d7b282',

  // Accents
  sunGold: '#f2c15a',
  amberWarn: '#e8983e',
  coralDanger: '#d9534f',
  mintHealthy: '#56b881',
  shadowSoft: 'rgba(18, 36, 44, 0.24)',
  shadowDeep: 'rgba(14, 28, 36, 0.38)'
} as const;

export const CAPTAIN_COLORS: Array<{ coat: string; hat: string; name: string }> = [
  { coat: '#d45a44', hat: '#f5e7cf', name: 'Terracotta' },
  { coat: '#dfa238', hat: '#314452', name: 'Ochre' },
  { coat: '#3b7bb8', hat: '#f7efd9', name: 'Cobalt' },
  { coat: '#3da08b', hat: '#2c3d46', name: 'Seafoam' },
  { coat: '#91579a', hat: '#f4e6d0', name: 'Plum' }
];

export const GOOD_META: Record<string, { label: string; short: string; color: string; bg: string }> = {
  logs: { label: 'Logs', short: 'LOG', color: '#8f5b32', bg: '#f2e0c9' },
  timber: { label: 'Timber', short: 'TMB', color: '#a66832', bg: '#f6e4c8' },
  fish: { label: 'Fish', short: 'FSH', color: '#2b8299', bg: '#d7eff5' },
  stone: { label: 'Stone', short: 'STN', color: '#647075', bg: '#e3e8ea' },
  provisions: { label: 'Provisions', short: 'PRV', color: '#c45b3b', bg: '#fae2d8' },
  rigging: { label: 'Rigging', short: 'RIG', color: '#9a7a36', bg: '#f5ecd2' }
};

export function getGoodMeta(good: string) {
  const key = good.toLowerCase();
  return (
    GOOD_META[key] ?? {
      label: good.charAt(0).toUpperCase() + good.slice(1),
      short: good.slice(0, 3).toUpperCase(),
      color: '#5a6e75',
      bg: '#e6ecee'
    }
  );
}
