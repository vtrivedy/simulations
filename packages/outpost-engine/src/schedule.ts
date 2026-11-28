import { SeededPrng } from './prng.ts';
import type {
  ActiveDustStorm,
  AirlockId,
  ItemType,
  OrbitalShuttleState,
  RoomId,
  ScenarioConfig,
  WeatherForecastItem,
} from './types.ts';

export interface ScheduledBreach {
  id: string;
  tick: number;
  roomId: RoomId;
  patchesNeeded: 1 | 2;
  triggered: boolean;
}

export interface ScheduledAirlockFault {
  id: string;
  tick: number;
  airlockId: AirlockId;
  triggered: boolean;
}

export interface EpisodeSchedule {
  storms: ActiveDustStorm[];
  breaches: ScheduledBreach[];
  airlockFaults: ScheduledAirlockFault[];
  shuttles: OrbitalShuttleState[];
}

const SHUTTLE_NAMES = [
  'ARES-01 "RED HORIZON"',
  'PHOBOS EXPRESS',
  'OLYMPUS CLIPPER',
  'VALLES FREIGHTER',
  'THARSIS COURIER',
  'DEIMOS PACKET',
] as const;

const BREACHABLE_ROOMS: readonly RoomId[] = [
  'fab_bay',
  'command_hub',
  'hab_dome',
  'life_support',
  'west_airlock',
  'east_airlock',
] as const;

const FAULTABLE_AIRLOCKS: readonly AirlockId[] = [
  'eva-life-ice',
  'eva-west-ore',
  'eva-east-pad',
  'door-cmd-fab',
  'door-life-cmd',
] as const;

export function generateEpisodeSchedule(config: ScenarioConfig): EpisodeSchedule {
  const rng = new SeededPrng(config.seed * 7919 + 104729);
  const { maxTicks, scenarioType, dynamics, economics } = config;

  // 1. Dust storms (never start before tick 32 so Window 1-2 is guaranteed nominal!)
  const storms: ActiveDustStorm[] = [];
  const stormCount =
    scenarioType === 'dust_blackout' ? 3 : scenarioType === 'shuttle_rush' ? 1 : 2;

  const stormWindows: Array<[number, number]> =
    stormCount === 3
      ? [
          [34, 62],
          [82, 114],
          [132, 164],
        ]
      : stormCount === 2
        ? [
            [40, 72],
            [112, 146],
          ]
        : [[64, 96]];

  stormWindows.forEach(([baseStart, baseEnd], idx) => {
    const jitter = rng.int(-4, 6);
    const startTick = Math.max(32, Math.min(maxTicks - 25, baseStart + jitter));
    const dur = Math.round((baseEnd - baseStart) * (0.9 + rng.next() * 0.25));
    const endTick = Math.min(maxTicks - 4, startTick + dur);
    const severity = Math.round((0.85 + rng.next() * 0.3) * dynamics.dustStormIntensity * 100) / 100;
    // Dust storm drops solar by ~75% (multiplier ~0.25, lower when dustStormIntensity > 1)
    const solarMultiplier = Math.max(0.15, Math.min(0.32, 0.25 / Math.max(0.7, dynamics.dustStormIntensity)));
    storms.push({
      id: `storm-${idx + 1}`,
      label: idx === 0 ? 'Valles Dust Front' : idx === 1 ? 'Tharsis Red Squall' : 'Polar Dust Gale',
      startTick,
      endTick,
      severity,
      solarMultiplier: Math.round(solarMultiplier * 1000) / 1000,
    });
  });

  // 2. Micrometeoroid hull breaches (never before tick 24 so Window 1 is 100% clean!)
  const breaches: ScheduledBreach[] = [];
  const baseBreachCount =
    scenarioType === 'meteor_shower' ? 5 : scenarioType === 'shuttle_rush' ? 2 : 3;
  const scaledBreachCount = Math.max(
    1,
    Math.min(6, Math.round(baseBreachCount * dynamics.breachFrequencyScale)),
  );
  const shuffledRooms = rng.shuffle(BREACHABLE_ROOMS);

  for (let i = 0; i < scaledBreachCount; i++) {
    const span = Math.max(20, maxTicks - 34);
    const slotStart = 24 + Math.floor((i * span) / scaledBreachCount);
    const slotEnd = 24 + Math.floor(((i + 1) * span) / scaledBreachCount) - 6;
    const tick = Math.min(maxTicks - 12, rng.int(slotStart, Math.max(slotStart, slotEnd)));
    // First breach is always a single-patch breach in a non-core or core room; later breaches can require 2 patches
    const roomId =
      i === 0
        ? rng.pick(['fab_bay', 'command_hub', 'hab_dome'] as const)
        : shuffledRooms[i % shuffledRooms.length]!;
    const majorChance = scenarioType === 'meteor_shower' ? 0.55 : 0.35;
    const patchesNeeded: 1 | 2 = i > 0 && rng.next() < majorChance * dynamics.breachFrequencyScale ? 2 : 1;
    breaches.push({
      id: `breach-${i + 1}`,
      tick,
      roomId,
      patchesNeeded,
      triggered: false,
    });
  }
  breaches.sort((a, b) => a.tick - b.tick);

  // 3. Airlock seal faults (1-2 per episode, never before tick 52)
  const airlockFaults: ScheduledAirlockFault[] = [];
  const faultCount =
    scenarioType === 'meteor_shower' ? 2 : scenarioType === 'shuttle_rush' ? 0 : 1;
  const shuffledLocks = rng.shuffle(FAULTABLE_AIRLOCKS);
  for (let i = 0; i < faultCount; i++) {
    const tick = i === 0 ? rng.int(58, 92) : rng.int(115, 148);
    if (tick < maxTicks - 12) {
      airlockFaults.push({
        id: `lockfault-${i + 1}`,
        tick,
        airlockId: shuffledLocks[i % shuffledLocks.length]!,
        triggered: false,
      });
    }
  }
  airlockFaults.sort((a, b) => a.tick - b.tick);

  // 4. Orbital Shuttle Contracts (3-4 shuttles across 180 ticks)
  const shuttles: OrbitalShuttleState[] = [];
  const shuttleCount = scenarioType === 'shuttle_rush' ? 4 : 3;
  const arrivalSlots =
    shuttleCount === 4 ? [26, 66, 106, 142] : [28, 78, 128];

  for (let i = 0; i < shuttleCount; i++) {
    const arrivalTick = Math.max(20, arrivalSlots[i]! + rng.int(-3, 4));
    const dockDuration = rng.int(32, 38);
    const departureTick = Math.min(maxTicks, arrivalTick + dockDuration);

    // Composite manifest requiring Tier-3 payload + Tier-2 alloy/fuel
    const manifest: Partial<Record<ItemType, number>> = {};
    const payloadQty = i === 0 ? 2 : rng.int(2, 4);
    manifest.payload = payloadQty;
    if (i % 2 === 0) {
      manifest.alloy = rng.int(2, 3);
    } else {
      manifest.fuel = rng.int(2, 3);
    }

    const filled: Partial<Record<ItemType, number>> = {};
    const unitPayouts: Partial<Record<ItemType, number>> = {};
    for (const [k, qty] of Object.entries(manifest)) {
      const item = k as ItemType;
      if ((qty ?? 0) > 0) {
        filled[item] = 0;
        unitPayouts[item] = economics.shuttleUnitPayouts[item];
      }
    }

    const completionBonus = 160 + i * 35 + rng.int(0, 25);

    shuttles.push({
      id: `shuttle-${i + 1}`,
      name: SHUTTLE_NAMES[i % SHUTTLE_NAMES.length]!,
      status: 'approaching',
      x: 920,
      y: -40,
      arrivalTick,
      departureTick,
      manifest,
      filled,
      unitPayouts,
      completionBonus,
      completed: false,
      bonusPaid: false,
      contributorValue: {},
    });
  }

  return { storms, breaches, airlockFaults, shuttles };
}

export function buildWeatherForecast(
  storms: readonly ActiveDustStorm[],
  currentTick: number,
  horizonTicks: number,
): WeatherForecastItem[] {
  const out: WeatherForecastItem[] = [];
  for (const s of storms) {
    if (s.endTick < currentTick) continue;
    if (s.startTick > currentTick + horizonTicks) continue;
    const dist = Math.max(0, s.startTick - currentTick);
    const confidence = Math.round((1 - (dist / Math.max(1, horizonTicks)) * 0.25) * 100) / 100;
    out.push({
      id: s.id,
      condition: 'dust_storm',
      label: s.label,
      estimatedStartTick: s.startTick,
      estimatedEndTick: s.endTick,
      severity: s.severity,
      confidence,
    });
  }
  return out;
}
