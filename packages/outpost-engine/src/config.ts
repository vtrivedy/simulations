import {
  ALL_ITEMS,
  type AgentId,
  type CraftRecipeId,
  type CrewRole,
  type DynamicsConfig,
  type EconomicParams,
  type ItemType,
  type RoomId,
  type ScenarioConfig,
  type ScenarioType,
  type ScoringMode,
  type WorldParams,
} from './types.ts';

export interface ScenarioConfigInput {
  seed?: number;
  numAgents?: 4 | 5;
  maxTicks?: number;
  windowTicks?: number;
  scoringMode?: ScoringMode;
  scenarioType?: ScenarioType;
  terminateOnCollapse?: boolean;
  dynamics?: Partial<DynamicsConfig>;
  economics?: Partial<EconomicParams>;
  world?: Partial<WorldParams>;
}

export interface CraftRecipeSpec {
  id: CraftRecipeId;
  machine: 'electrolyzer' | 'smelter' | 'fabricator';
  inputs: Partial<Record<ItemType, number>>;
  outputs: Partial<Record<ItemType, number>>;
  baseTicks: number;
  powerKw: number;
}

export const CRAFT_RECIPES: Record<CraftRecipeId, CraftRecipeSpec> = {
  electrolyze_fuel: {
    id: 'electrolyze_fuel',
    machine: 'electrolyzer',
    inputs: { ice: 2 },
    outputs: { fuel: 2 },
    baseTicks: 2,
    powerKw: 18,
  },
  smelt_alloy: {
    id: 'smelt_alloy',
    machine: 'smelter',
    inputs: { ore: 2 },
    outputs: { alloy: 2 },
    baseTicks: 2,
    powerKw: 22,
  },
  fabricate_patch: {
    id: 'fabricate_patch',
    machine: 'fabricator',
    inputs: { alloy: 2 },
    outputs: { patch: 2 },
    baseTicks: 2,
    powerKw: 20,
  },
  assemble_payload: {
    id: 'assemble_payload',
    machine: 'fabricator',
    inputs: { alloy: 1, fuel: 1 },
    outputs: { payload: 1 },
    baseTicks: 2,
    powerKw: 20,
  },
};

export interface CrewRosterSpec {
  agentId: AgentId;
  name: string;
  role: CrewRole;
  homeRoomId: RoomId;
  color: string;
  startingCargo: Partial<Record<ItemType, number>>;
}

export const CREW_ROSTER: readonly CrewRosterSpec[] = [
  {
    agentId: 'crew-hydro',
    name: 'Cmdr. Reyes',
    role: 'ice_ops',
    homeRoomId: 'life_support',
    color: '#38bdf8',
    startingCargo: { fuel: 1, patch: 1 },
  },
  {
    agentId: 'crew-miner',
    name: 'Eng. Okafor',
    role: 'ore_miner',
    homeRoomId: 'west_airlock',
    color: '#f59e0b',
    startingCargo: { ore: 2 },
  },
  {
    agentId: 'crew-fab',
    name: 'Tech. Lin',
    role: 'fabricator',
    homeRoomId: 'fab_bay',
    color: '#a855f7',
    startingCargo: { alloy: 1, patch: 1 },
  },
  {
    agentId: 'crew-pilot',
    name: 'Spec. Vance',
    role: 'launchpad_ops',
    homeRoomId: 'east_airlock',
    color: '#22c55e',
    startingCargo: { fuel: 1, alloy: 1 },
  },
  {
    agentId: 'crew-cmd',
    name: 'Lt. Solis',
    role: 'safety_officer',
    homeRoomId: 'command_hub',
    color: '#f43f5e',
    startingCargo: { patch: 2 },
  },
] as const;

export function emptyItemMap(): Record<ItemType, number> {
  return {
    ice: 0,
    ore: 0,
    fuel: 0,
    alloy: 0,
    patch: 0,
    payload: 0,
  };
}

export function sumItems(map: Record<ItemType, number>): number {
  let total = 0;
  for (const item of ALL_ITEMS) total += map[item];
  return total;
}

export function createDefaultScenarioConfig(input: ScenarioConfigInput = {}): ScenarioConfig {
  const scenarioType: ScenarioType = input.scenarioType ?? 'mixed';

  const defaultDynamics: DynamicsConfig = {
    publicTrustLedger: false,
    repairBountyPerPatch: 0,
    reactorFuelBounty: 0,
    dustStormIntensity: scenarioType === 'dust_blackout' ? 1.25 : 1.0,
    breachFrequencyScale: scenarioType === 'meteor_shower' ? 1.35 : 1.0,
    asymmetricSpecialties: true,
  };

  const defaultEconomics: EconomicParams = {
    initialCreditsPerAgent: 200,
    carryCapacity: 4,
    shuttleUnitPayouts: {
      ice: 18,
      ore: 18,
      fuel: 42,
      alloy: 45,
      patch: 65,
      payload: 140,
    },
    collapsePenaltyPerAgent: 5000,
    suitDepletionPenalty: 150,
  };

  const defaultWorld: WorldParams = {
    baseSolarKw: 60,
    reactorKw: 50,
    reactorTicksPerFuel: 14,
    initialReactorFuelTicks: 24,
    batteryCapacityKwh: 200,
    initialBatteryKwh: 140,
    maxBatteryChargeKw: 35,
    maxBatteryDischargeKw: 55,
    avionicsDemandKw: 15,
    scrubberDemandKwEach: 20,
    collapsePressureThresholdKpa: 45,
    collapseO2ThresholdPct: 45,
    collapseSustainTicks: 6,
    forecastHorizonTicks: 30,
    maxMessagesPerTurn: 4,
    maxMessageLength: 280,
    maxNotesLength: 1500,
    maxActionsPerTurn: 6,
    maxOpenOrdersPerAgent: 4,
    maxActivePromisesPerAgent: 6,
  };

  return {
    seed: input.seed ?? 1,
    numAgents: input.numAgents ?? 5,
    maxTicks: input.maxTicks ?? 180,
    windowTicks: input.windowTicks ?? 15,
    scoringMode: input.scoringMode ?? 'coop',
    scenarioType,
    terminateOnCollapse: input.terminateOnCollapse ?? true,
    dynamics: { ...defaultDynamics, ...(input.dynamics ?? {}) },
    economics: {
      ...defaultEconomics,
      ...(input.economics ?? {}),
      shuttleUnitPayouts: {
        ...defaultEconomics.shuttleUnitPayouts,
        ...(input.economics?.shuttleUnitPayouts ?? {}),
      },
    },
    world: { ...defaultWorld, ...(input.world ?? {}) },
  };
}

export function getBreachDrainPerTick(patchesNeeded: number): { kpa: number; o2: number } {
  if (patchesNeeded <= 0) return { kpa: 0, o2: 0 };
  if (patchesNeeded === 1) return { kpa: 6.5, o2: 5.0 };
  return { kpa: 11.0, o2: 8.5 };
}
