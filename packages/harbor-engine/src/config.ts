import type {
  CraftRecipeId,
  DynamicsConfig,
  EconomicParams,
  GoodType,
  RepairMaterial,
  ScenarioConfig,
  WorldParams,
} from './types.ts';

export interface CraftRecipeDef {
  id: CraftRecipeId;
  name: string;
  inputs: Partial<Record<GoodType, number>>;
  outputGood: GoodType;
  outputQty: number;
  ticksPerBatch: number;
}

export const CRAFT_RECIPES: Record<CraftRecipeId, CraftRecipeDef> = {
  saw_timber: {
    id: 'saw_timber',
    name: 'Saw Timber',
    inputs: { logs: 2 },
    outputGood: 'timber',
    outputQty: 2,
    ticksPerBatch: 2,
  },
  smoke_provisions: {
    id: 'smoke_provisions',
    name: 'Smoke Provisions',
    inputs: { fish: 2, logs: 1 },
    outputGood: 'provisions',
    outputQty: 2,
    ticksPerBatch: 2,
  },
  build_rigging: {
    id: 'build_rigging',
    name: 'Build Rigging',
    inputs: { logs: 2, stone: 1 },
    outputGood: 'rigging',
    outputQty: 2,
    ticksPerBatch: 2,
  },
};

export const REPAIR_MATERIAL_RESTORE: Record<RepairMaterial, number> = {
  stone: 6,
  timber: 5,
  logs: 2.5,
};

export const DEFAULT_DYNAMICS: DynamicsConfig = {
  harvestQuotas: false,
  quotaLimitPerWindow: 4,
  patrolFinePerUnit: 18,
  publicReputation: false,
  stormInsurancePool: false,
  seawallBountyPerIntegrity: 0,
  spoilageRateScale: 1.0,
  ecologicalTippingPoint: 0.2,
  stormIntensity: 1.0,
};

export const DEFAULT_ECONOMICS: EconomicParams = {
  initialCoinsPerAgent: 250,
  carryCapacity: 18,
  shipUnitPayouts: {
    logs: 10,
    fish: 14,
    stone: 12,
    timber: 22,
    provisions: 34,
    rigging: 28,
  },
  fishShelfLifeTicks: 18,
  provisionsShelfLifeTicks: 36,
  insuranceSubsidyPerIntegrity: 6,
  floodPenaltyPerAgent: 400,
};

export const DEFAULT_WORLD: WorldParams = {
  visionRadius: 250,
  floodSustainTicks: 3,
  forecastHorizonTicks: 30,
  maxMessagesPerTurn: 4,
  maxMessageLength: 420,
  maxNotesLength: 1500,
  maxActionsPerTurn: 6,
  maxOpenOrdersPerAgent: 4,
};

export type ScenarioConfigInput = Partial<Omit<ScenarioConfig, 'dynamics' | 'economics' | 'world'>> & {
  dynamics?: Partial<DynamicsConfig>;
  economics?: Partial<EconomicParams>;
  world?: Partial<WorldParams>;
};

export function createScenarioConfig(input: ScenarioConfigInput = {}): ScenarioConfig {
  const dynamics: DynamicsConfig = {
    ...DEFAULT_DYNAMICS,
    ...(input.dynamics ?? {}),
  };
  const economics: EconomicParams = {
    ...DEFAULT_ECONOMICS,
    ...(input.economics ?? {}),
    shipUnitPayouts: {
      ...DEFAULT_ECONOMICS.shipUnitPayouts,
      ...(input.economics?.shipUnitPayouts ?? {}),
    },
  };
  const world: WorldParams = {
    ...DEFAULT_WORLD,
    ...(input.world ?? {}),
  };

  return {
    seed: input.seed ?? 1,
    numAgents: input.numAgents ?? 5,
    maxTicks: input.maxTicks ?? 180,
    windowTicks: input.windowTicks ?? 15,
    scoringMode: input.scoringMode ?? 'coop',
    scenarioType: input.scenarioType ?? 'mixed',
    terminateOnFlood: input.terminateOnFlood ?? true,
    dynamics,
    economics,
    world,
  };
}
