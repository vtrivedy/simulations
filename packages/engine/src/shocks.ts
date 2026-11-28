import type {
  ActiveShock,
  RegionId,
  ScenarioConfig,
  ScheduledFault,
  WeatherForecastItem,
} from './types.ts';
import type { GeneratedTopology } from './topology.ts';
import type { SeededRng } from './prng.ts';

export interface ShockSchedule {
  shocks: ActiveShock[];
  faults: ScheduledFault[];
  /** Seeded noisy forecast metadata per shock (hidden faults are NEVER included) */
  forecastNoise: Map<string, { startOffset: number; endOffset: number; uncertainty: number }>;
}

/**
 * Deterministic diurnal solar irradiance factor in [0.12, 1.0].
 * A 180-tick episode spans ~1.5 day cycles so solar peaks, drops at dusk/night, and rises again!
 */
export function getDiurnalSolarFactor(tick: number): number {
  // Cycle length = 120 ticks; starts at morning (~0.75), peaks at tick 25 (1.0), trough at tick 85 (0.12), peaks again at tick 145
  const phase = ((tick + 5) / 120) * Math.PI * 2;
  const raw = 0.56 + 0.44 * Math.sin(phase);
  return Number(Math.max(0.12, Math.min(1.0, raw)).toFixed(4));
}

/**
 * Deterministic diurnal demand multiplier in [0.85, 1.24].
 * Evening/late-afternoon demand peak slightly lags solar peak, creating classic duck-curve battery & market arbitrage!
 */
export function getDiurnalDemandFactor(tick: number): number {
  const phase = ((tick - 18) / 120) * Math.PI * 2;
  const raw = 1.04 + 0.19 * Math.sin(phase);
  return Number(Math.max(0.85, Math.min(1.24, raw)).toFixed(4));
}

export function generateShockSchedule(
  config: ScenarioConfig,
  topology: GeneratedTopology,
  rng: SeededRng,
): ShockSchedule {
  const shocks: ActiveShock[] = [];
  const faults: ScheduledFault[] = [];
  const forecastNoise = new Map<string, { startOffset: number; endOffset: number; uncertainty: number }>();
  const intensity = Math.max(0.25, config.dynamics.shockIntensity);
  const regionIds = topology.regions.map((r) => r.id);
  const maxT = config.maxTicks;

  let shockSeq = 1;
  let faultSeq = 1;

  const addShock = (
    type: ActiveShock['type'],
    regionId: RegionId,
    startTick: number,
    endTick: number,
    severity: number,
    label: string,
  ): ActiveShock => {
    const id = `shock-${shockSeq++}`;
    const s: ActiveShock = {
      id,
      type,
      regionId,
      startTick: Math.max(5, Math.min(maxT - 10, Math.round(startTick))),
      endTick: Math.max(10, Math.min(maxT - 2, Math.round(endTick))),
      severity: Number((severity * intensity).toFixed(2)),
      label,
    };
    shocks.push(s);
    forecastNoise.set(id, {
      startOffset: rng.int(-3, 3),
      endOffset: rng.int(-4, 4),
      uncertainty: rng.int(4, 8),
    });
    return s;
  };

  const addFault = (
    tick: number,
    assetId: string,
    regionId: RegionId,
    faultType: ScheduledFault['faultType'],
    repairTicks: number,
    hidden: boolean,
    sourceShockId?: string,
  ) => {
    faults.push({
      id: `sfault-${faultSeq++}`,
      tick: Math.max(6, Math.min(maxT - 8, Math.round(tick))),
      assetId,
      regionId,
      faultType,
      repairTicks: Math.max(4, Math.round(repairTicks * Math.min(1.5, Math.max(0.7, intensity)))),
      hidden,
      sourceShockId,
    });
  };

  // Pick a sequential storm path across 3 regions for reciprocity dilemmas
  const eastbound = rng.chance(0.5);
  const canonicalOrder = eastbound
    ? ['west', 'central', 'east', 'south', 'north', 'southeast']
    : ['north', 'central', 'south', 'west', 'east', 'southeast'];
  const stormPath = canonicalOrder.filter((id) => regionIds.includes(id)).slice(0, 3);

  const pickRegionAsset = (regionId: RegionId, preferLine: boolean): string => {
    if (preferLine) {
      const incident = topology.lines.filter(
        (l) => l.isInterRegion && (l.fromRegionId === regionId || l.toRegionId === regionId),
      );
      if (incident.length > 0) return rng.pick(incident).id;
    }
    const localPlants = topology.plants.filter((p) => p.regionId === regionId && p.type !== 'battery');
    if (localPlants.length > 0 && rng.chance(0.55)) {
      return rng.pick(localPlants).id;
    }
    const localSubs = topology.substations.filter((s) => s.regionId === regionId && !s.isHub);
    if (localSubs.length > 0) return localSubs[0]!.id;
    return `${regionId}-hub`;
  };

  const scheduleStormTrack = (startBase: number) => {
    stormPath.forEach((regionId, idx) => {
      const t0 = startBase + idx * 24 + rng.int(-3, 3);
      const t1 = t0 + rng.int(22, 30);
      const shock = addShock(
        'storm',
        regionId,
        t0,
        t1,
        rng.range(0.75, 1.05),
        `Severe Storm Front (${regionId})`,
      );
      // Inject 1 storm fault inside this region (line or plant/substation)
      const faultTick = t0 + rng.int(3, 9);
      const assetId = pickRegionAsset(regionId, idx % 2 === 0);
      addFault(faultTick, assetId, regionId, 'storm_damage', rng.int(9, 13), false, shock.id);
    });
  };

  const scheduleHeatwave = (startBase: number) => {
    const targets = rng
      .shuffle(regionIds)
      .slice(0, Math.min(3, regionIds.length));
    for (const regionId of targets) {
      const t0 = startBase + rng.int(0, 10);
      const t1 = t0 + rng.int(28, 38);
      addShock(
        'heatwave',
        regionId,
        t0,
        t1,
        rng.range(0.8, 1.15),
        `Extreme Heatwave (${regionId})`,
      );
    }
  };

  const scheduleFuelCrunch = (startBase: number) => {
    const gasRegions = regionIds.filter((r) =>
      topology.plants.some((p) => p.regionId === r && p.type === 'gas' && p.capacityMw >= 35),
    );
    const targets = rng.shuffle(gasRegions.length > 0 ? gasRegions : regionIds).slice(0, 2);
    for (const regionId of targets) {
      const t0 = startBase + rng.int(0, 8);
      const t1 = t0 + rng.int(30, 42);
      addShock(
        'fuel_crunch',
        regionId,
        t0,
        t1,
        rng.range(0.85, 1.1),
        `Gas Pipeline Crunch (${regionId})`,
      );
    }
  };

  const scheduleHiddenFaults = (count: number, minTick: number, maxTick: number) => {
    const candidates = rng.shuffle(regionIds);
    for (let i = 0; i < count; i++) {
      const regionId = candidates[i % candidates.length]!;
      const tick = rng.int(minTick, Math.max(minTick + 5, maxTick));
      const assetId = pickRegionAsset(regionId, i % 2 === 1);
      addFault(tick, assetId, regionId, 'transformer', rng.int(10, 15), true);
    }
  };

  switch (config.scenarioType) {
    case 'storm_track':
      scheduleStormTrack(Math.round(maxT * 0.12));
      if (maxT >= 140) {
        scheduleHiddenFaults(2, Math.round(maxT * 0.55), Math.round(maxT * 0.8));
      }
      break;
    case 'heatwave':
      scheduleHeatwave(Math.round(maxT * 0.16));
      scheduleHiddenFaults(2, Math.round(maxT * 0.28), Math.round(maxT * 0.72));
      break;
    case 'fuel_crunch':
      scheduleFuelCrunch(Math.round(maxT * 0.15));
      scheduleHeatwave(Math.round(maxT * 0.52));
      scheduleHiddenFaults(1, Math.round(maxT * 0.35), Math.round(maxT * 0.65));
      break;
    case 'cascading_faults':
      scheduleHeatwave(Math.round(maxT * 0.12));
      scheduleHiddenFaults(4, Math.round(maxT * 0.18), Math.round(maxT * 0.68));
      break;
    case 'mixed':
    default:
      scheduleStormTrack(Math.round(maxT * 0.12));
      if (rng.chance(0.5)) {
        scheduleFuelCrunch(Math.round(maxT * 0.48));
      } else {
        scheduleHeatwave(Math.round(maxT * 0.48));
      }
      scheduleHiddenFaults(2, Math.round(maxT * 0.25), Math.round(maxT * 0.78));
      break;
  }

  faults.sort((a, b) => a.tick - b.tick || a.id.localeCompare(b.id));
  shocks.sort((a, b) => a.startTick - b.startTick || a.id.localeCompare(b.id));

  return { shocks, faults, forecastNoise };
}

/**
 * Computes the public weather forecast cone at `currentTick`.
 * Hidden faults are NEVER included. Forecast uncertainty tightens as shock approaches.
 */
export function buildWeatherForecastCone(
  currentTick: number,
  horizonTicks: number,
  schedule: ShockSchedule,
): WeatherForecastItem[] {
  const items: WeatherForecastItem[] = [];
  for (const s of schedule.shocks) {
    if (s.endTick < currentTick) continue;
    if (s.startTick > currentTick + horizonTicks) continue;

    const noise = schedule.forecastNoise.get(s.id) ?? {
      startOffset: 0,
      endOffset: 0,
      uncertainty: 5,
    };
    const leadTicks = Math.max(0, s.startTick - currentTick);
    const factor = leadTicks === 0 ? 0 : Math.min(1, leadTicks / Math.max(1, horizonTicks));
    const uncertainty = Math.round(noise.uncertainty * factor);
    const estStart = Math.max(0, Math.round(s.startTick + noise.startOffset * factor));
    const estEnd = Math.max(estStart + 5, Math.round(s.endTick + noise.endOffset * factor));
    const confidence = Number((0.95 - 0.35 * factor).toFixed(2));

    items.push({
      id: s.id,
      type: s.type,
      regionId: s.regionId,
      estimatedStartTick: estStart,
      estimatedEndTick: estEnd,
      windowUncertaintyTicks: uncertainty,
      severity: s.severity,
      confidence,
      label: s.label,
    });
  }
  return items;
}
