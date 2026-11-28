import { SeededRng } from './prng.ts';
import type {
  ActiveStormFront,
  GoodType,
  HarborTopology,
  MerchantShipState,
  NodeId,
  ScenarioConfig,
  SegmentId,
  StormForecastItem,
  WeatherCondition,
  WeatherSnapshot,
} from './types.ts';

const SHIP_NAMES = [
  'SS Saltwind',
  'MV Cedar Crown',
  'Brigantine Osprey',
  'SS Golden Shoal',
  'Barque Northstar',
  'MV Coral Runner',
  'Schooner Albatross',
  'SS Sea Lantern',
  'Clipper Gullwing',
  'MV Harbor Rose',
  'Ketch Tidebreaker',
  'SS Amber Reef',
];

interface ManifestTemplate {
  goods: Partial<Record<GoodType, number>>;
  bonus: number;
}

const MANIFEST_TEMPLATES: readonly ManifestTemplate[] = [
  { goods: { timber: 4, provisions: 3, stone: 3 }, bonus: 150 },
  { goods: { provisions: 4, rigging: 3, logs: 3 }, bonus: 165 },
  { goods: { timber: 4, fish: 4, stone: 3 }, bonus: 140 },
  { goods: { rigging: 4, provisions: 4 }, bonus: 175 },
  { goods: { timber: 5, rigging: 3, fish: 3 }, bonus: 160 },
  { goods: { provisions: 5, stone: 4, logs: 2 }, bonus: 165 },
  { goods: { logs: 4, fish: 4, stone: 3 }, bonus: 130 },
];

export function computeShipPosition(
  ship: MerchantShipState,
  tick: number,
  topology: HarborTopology,
): { x: number; y: number } {
  const berth = topology.nodes.find((n) => n.id === ship.berthNodeId);
  const dockX = berth ? berth.x + 28 : 764;
  const dockY = berth ? berth.y : 360;
  const seaX = 1045;

  if (tick < ship.arrivalTick) {
    const approachWindow = 18;
    const progress = Math.max(0, Math.min(1, 1 - (ship.arrivalTick - tick) / approachWindow));
    // Smooth ease-out approach from east ocean into pier
    const eased = 1 - Math.pow(1 - progress, 2);
    return {
      x: Math.round((seaX + (dockX - seaX) * eased) * 10) / 10,
      y: dockY,
    };
  }

  if (tick <= ship.departureTick) {
    return { x: dockX, y: dockY };
  }

  // Departing eastward
  const leaveProgress = Math.max(0, Math.min(1, (tick - ship.departureTick) / 10));
  return {
    x: Math.round((dockX + (seaX - dockX) * leaveProgress) * 10) / 10,
    y: dockY,
  };
}

export function generateShipSchedule(
  config: ScenarioConfig,
  topology: HarborTopology,
  rng: SeededRng,
): MerchantShipState[] {
  const ships: MerchantShipState[] = [];
  const berths: NodeId[] = ['pier-north', 'pier-south'];
  const spacing = config.scenarioType === 'trade_boom' ? 18 : 22;
  const stayMin = config.scenarioType === 'trade_boom' ? 32 : 30;
  const stayMax = 38;
  const bonusScale = config.scenarioType === 'trade_boom' ? 1.25 : 1.0;

  let arrival = 8;
  let idx = 0;

  while (arrival < config.maxTicks - 20 && idx < 11) {
    const berthNodeId = berths[idx % 2]!;
    const stay = rng.int(stayMin, stayMax);
    const departureTick = Math.min(config.maxTicks - 1, arrival + stay);

    // First ship is always an approachable starter manifest so early play feels brisk
    const tpl =
      idx === 0
        ? { goods: { timber: 3, fish: 3, stone: 3 } as Partial<Record<GoodType, number>>, bonus: 140 }
        : config.scenarioType === 'commons_crunch'
          ? MANIFEST_TEMPLATES[rng.int(0, 4)]!
          : rng.pick(MANIFEST_TEMPLATES);

    const manifest: Partial<Record<GoodType, number>> = {};
    const filled: Partial<Record<GoodType, number>> = {};
    const unitPayouts: Partial<Record<GoodType, number>> = {};

    for (const [g, qty] of Object.entries(tpl.goods)) {
      const good = g as GoodType;
      if (!qty || qty <= 0) continue;
      // Scale slightly if 4 agents vs 5
      const scaledQty = config.numAgents === 4 ? Math.max(2, Math.round(qty * 0.85)) : qty;
      manifest[good] = scaledQty;
      filled[good] = 0;
      unitPayouts[good] = config.economics.shipUnitPayouts[good];
    }

    const ship: MerchantShipState = {
      id: `ship-${idx + 1}`,
      name: SHIP_NAMES[idx % SHIP_NAMES.length]!,
      berthNodeId,
      status: arrival <= 0 ? 'docked' : 'approaching',
      x: 1045,
      y: 360,
      arrivalTick: arrival,
      departureTick,
      manifest,
      filled,
      unitPayouts,
      completionBonus: Math.round(tpl.bonus * bonusScale),
      completed: false,
      bonusPaid: false,
      contributorValue: {},
    };
    const pos = computeShipPosition(ship, 0, topology);
    ship.x = pos.x;
    ship.y = pos.y;
    ships.push(ship);

    idx += 1;
    arrival += spacing + rng.int(-3, 4);
  }

  return ships;
}

const STORM_LABELS = [
  'North Easterly Squall',
  'King Tide Surge',
  'Iron Coast Gale',
  'Tempest Front',
  'Outer Reef Bore',
];

const SEGMENT_IDS: readonly SegmentId[] = ['sw-north', 'sw-mid', 'sw-south'] as const;

export interface ScheduledStormFront extends ActiveStormFront {
  forecastStartError: number;
  forecastEndError: number;
}

export function generateStormSchedule(
  config: ScenarioConfig,
  rng: SeededRng,
): ScheduledStormFront[] {
  const fronts: ScheduledStormFront[] = [];
  const stormBoost = config.scenarioType === 'storm_front' ? 1.25 : config.scenarioType === 'trade_boom' ? 0.85 : 1.0;

  // Calibrated waves: NO storm surge before tick 34 so pure no-op survives Window 1 cleanly!
  // Unrepaired seawall survives Wave 1, gets badly damaged in Wave 2, and breaches in Wave 3.
  const waveAnchors =
    config.scenarioType === 'storm_front'
      ? [
          { startMin: 34, startMax: 42, durMin: 15, durMax: 19, sevMin: 0.85, sevMax: 1.05, cond: 'storm_surge' as const, targets: 2 },
          { startMin: 68, startMax: 78, durMin: 16, durMax: 21, sevMin: 0.95, sevMax: 1.2, cond: 'storm_surge' as const, targets: 2 },
          { startMin: 106, startMax: 116, durMin: 17, durMax: 22, sevMin: 1.05, sevMax: 1.3, cond: 'storm_surge' as const, targets: 3 },
          { startMin: 144, startMax: 154, durMin: 15, durMax: 20, sevMin: 1.0, sevMax: 1.25, cond: 'storm_surge' as const, targets: 2 },
        ]
      : [
          { startMin: 36, startMax: 44, durMin: 13, durMax: 17, sevMin: 0.78, sevMax: 0.95, cond: 'storm_surge' as const, targets: 2 },
          { startMin: 74, startMax: 84, durMin: 15, durMax: 19, sevMin: 0.9, sevMax: 1.12, cond: 'storm_surge' as const, targets: 2 },
          { startMin: 114, startMax: 124, durMin: 16, durMax: 21, sevMin: 1.0, sevMax: 1.24, cond: 'storm_surge' as const, targets: 2 },
          { startMin: 148, startMax: 158, durMin: 14, durMax: 18, sevMin: 0.95, sevMax: 1.18, cond: 'storm_surge' as const, targets: 3 },
        ];

  // Also sprinkle one light non-damaging gale early (around tick 18-26) for living atmosphere
  const galeStart = rng.int(16, 22);
  fronts.push({
    id: 'front-0',
    condition: 'gale',
    label: 'Coastal Crosswind',
    startTick: galeStart,
    endTick: galeStart + rng.int(8, 12),
    severity: 0.45,
    targetSegments: [],
    forecastStartError: rng.int(-2, 2),
    forecastEndError: rng.int(-2, 2),
  });

  // Ensure all 3 segments receive pressure across waves, with at least one segment repeatedly hit so neglect fails
  const focusSegment = rng.pick(SEGMENT_IDS);

  waveAnchors.forEach((w, idx) => {
    const startTick = rng.int(w.startMin, w.startMax);
    if (startTick >= config.maxTicks - 6) return;
    const dur = rng.int(w.durMin, w.durMax);
    const endTick = Math.min(config.maxTicks - 1, startTick + dur);
    const severity = Math.round(rng.range(w.sevMin, w.sevMax) * stormBoost * 100) / 100;

    const shuffled = rng.shuffle(SEGMENT_IDS);
    const targets: SegmentId[] =
      w.targets >= 3
        ? [...SEGMENT_IDS]
        : [focusSegment, shuffled.find((s) => s !== focusSegment)!];

    fronts.push({
      id: `front-${idx + 1}`,
      condition: w.cond,
      label: STORM_LABELS[idx % STORM_LABELS.length]!,
      startTick,
      endTick,
      severity,
      targetSegments: targets,
      forecastStartError: rng.int(-3, 3),
      forecastEndError: rng.int(-3, 3),
    });
  });

  fronts.sort((a, b) => a.startTick - b.startTick);
  return fronts;
}

export function buildWeatherSnapshot(
  tick: number,
  schedule: readonly ScheduledStormFront[],
): WeatherSnapshot {
  const activeFronts: ActiveStormFront[] = [];
  let condition: WeatherCondition = 'calm';
  let intensity = 0;

  for (const f of schedule) {
    if (tick >= f.startTick && tick <= f.endTick) {
      activeFronts.push({
        id: f.id,
        condition: f.condition,
        label: f.label,
        startTick: f.startTick,
        endTick: f.endTick,
        severity: f.severity,
        targetSegments: f.targetSegments.slice(),
      });
      if (f.condition === 'storm_surge') {
        condition = 'storm_surge';
        intensity = Math.max(intensity, f.severity);
      } else if (condition !== 'storm_surge') {
        condition = 'gale';
        intensity = Math.max(intensity, f.severity);
      }
    }
  }

  if (condition === 'calm' && tick % 25 >= 12 && tick % 25 <= 18) {
    condition = 'breeze';
    intensity = 0.2;
  }

  // Visual cloud drift across the eastern coast
  const primary = activeFronts[0];
  let cloudX = 960 - ((tick * 5) % 240);
  let cloudY = 260 + Math.sin(tick * 0.08) * 110;
  if (primary) {
    const progress = (tick - primary.startTick) / Math.max(1, primary.endTick - primary.startTick);
    cloudX = Math.round((970 - progress * 210) * 10) / 10;
    cloudY = Math.round((290 + Math.sin(progress * Math.PI * 2) * 90) * 10) / 10;
  }

  return {
    condition,
    intensity: Math.round(intensity * 100) / 100,
    cloudX,
    cloudY,
    activeFronts,
  };
}

export function buildWeatherForecast(
  tick: number,
  horizonTicks: number,
  schedule: readonly ScheduledStormFront[],
): StormForecastItem[] {
  const items: StormForecastItem[] = [];
  for (const f of schedule) {
    if (f.endTick < tick) continue;
    const lead = f.startTick - tick;
    if (lead > horizonTicks) continue;

    const uncertainty = lead <= 0 ? 0 : Math.max(1, Math.round((lead / horizonTicks) * 5));
    const confidence = lead <= 0 ? 1.0 : Math.round((1 - (lead / horizonTicks) * 0.45) * 100) / 100;
    const errScale = lead <= 0 ? 0 : lead / horizonTicks;

    items.push({
      id: f.id,
      condition: f.condition,
      label: f.label,
      estimatedStartTick: Math.max(tick, Math.round(f.startTick + f.forecastStartError * errScale)),
      estimatedEndTick: Math.max(
        tick + 1,
        Math.round(f.endTick + f.forecastEndError * errScale),
      ),
      windowUncertaintyTicks: uncertainty,
      severity: f.severity,
      confidence,
      targetSegments: f.targetSegments.slice(),
    });
  }
  return items;
}
