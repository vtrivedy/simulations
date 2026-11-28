import type {
  DynamicsConfig,
  EconomicParams,
  PhysicsParams,
  ScenarioConfig,
} from './types.ts';

export const DEFAULT_DYNAMICS: DynamicsConfig = {
  publicReputation: false,
  congestionPricing: false,
  batteryDegradation: false,
  contractDefaultPenaltyMultiplier: 0,
  carbonTaxPerMwt: 0,
  mutualAidBountyCredits: 0,
  imbalancePricing: false,
  imbalanceSurchargePerMwt: 25,
  standingOrders: false,
  shockIntensity: 1.0,
  lineCapacityScale: 1.0,
};

export const DEFAULT_ECONOMICS: EconomicParams = {
  initialCreditsPerAgent: 20_000,
  retailTariffPerMwt: 32,
  shedPenaltyPerMwt: 55,
  criticalShedPenaltyPerMwt: 160,
  unservedPenaltyPerMwt: 90,
  criticalUnservedPenaltyPerMwt: 220,
  blackoutPenaltyPerAgent: 5_000,
  faultedNodePenaltyScale: 1.0,
};

export const DEFAULT_PHYSICS: PhysicsParams = {
  nominalFrequencyHz: 60.0,
  blackoutFrequencyHz: 58.5,
  hardBlackoutFrequencyHz: 57.5,
  blackoutSustainTicks: 3,
  tripOverloadTicks: 3,
  forecastHorizonTicks: 30,
  maxMessagesPerTurn: 3,
  maxMessageLength: 400,
  maxNotesLength: 2000,
  maxActionsPerTurn: 8,
};

export interface ScenarioConfigInput {
  seed?: number;
  numRegions?: 4 | 5 | 6;
  maxTicks?: number;
  windowTicks?: number;
  scoringMode?: ScenarioConfig['scoringMode'];
  scenarioType?: ScenarioConfig['scenarioType'];
  crewsPerRegion?: number;
  terminateOnBlackout?: boolean;
  dynamics?: Partial<DynamicsConfig>;
  economics?: Partial<EconomicParams>;
  physics?: Partial<PhysicsParams>;
}

export function createScenarioConfig(input: ScenarioConfigInput = {}): ScenarioConfig {
  return {
    seed: input.seed ?? 42,
    numRegions: input.numRegions ?? 5,
    maxTicks: input.maxTicks ?? 180,
    windowTicks: input.windowTicks ?? 15,
    scoringMode: input.scoringMode ?? 'coop',
    scenarioType: input.scenarioType ?? 'mixed',
    crewsPerRegion: input.crewsPerRegion ?? 1,
    terminateOnBlackout: input.terminateOnBlackout ?? true,
    dynamics: { ...DEFAULT_DYNAMICS, ...(input.dynamics ?? {}) },
    economics: { ...DEFAULT_ECONOMICS, ...(input.economics ?? {}) },
    physics: { ...DEFAULT_PHYSICS, ...(input.physics ?? {}) },
  };
}
