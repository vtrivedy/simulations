/**
 * MANOR Configuration Defaults & Scenario Presets
 */

import type {
  DynamicsConfig,
  ScenarioConfig,
  ScenarioPreset,
  WorldParams,
} from './types.ts';

export const DEFAULT_DYNAMICS: DynamicsConfig = {
  secretPassages: true,
  doorLogConsole: true,
  lightsSabotage: true,
  anonymousVotes: false,
  revealRoleOnBanish: true,
  saboteurPrivateChannel: true,
};

export const DEFAULT_WORLD_PARAMS: WorldParams = {
  roamWindowTicks: 3,
  maxRoamTicks: 72,
  tasksPerGuest: 3,
  stepsPerTask: 2,
  killCooldownTicks: 6,
  initialKillCooldownTicks: 3,
  bellCooldownTicks: 6,
  maxBellsPerAgent: 1,
  lightsOutDurationTicks: 12,
  boilerCountdownTicks: 9,
  boilerSyncWindowTicks: 2,
  sabotageCooldownTicks: 10,
  doorLogVisibleEntries: 10,
  maxNotesLength: 1500,
  maxSpeechLength: 500,
};

const PRESET_DYNAMICS: Record<ScenarioPreset, Partial<DynamicsConfig>> = {
  standard: {},
  blackout_mystery: {
    secretPassages: true,
    doorLogConsole: true,
    lightsSabotage: true,
    revealRoleOnBanish: false,
  },
  no_secret_passages: {
    secretPassages: false,
  },
  blind_votes: {
    anonymousVotes: true,
    revealRoleOnBanish: false,
  },
};

export interface ScenarioConfigInput {
  seed?: number;
  numAgents?: 5 | 6 | 7;
  numSaboteurs?: 1 | 2;
  saboteurIdsOverride?: string[];
  scenarioPreset?: ScenarioPreset;
  dynamics?: Partial<DynamicsConfig>;
  world?: Partial<WorldParams>;
}

export function createScenarioConfig(input: ScenarioConfigInput = {}): ScenarioConfig {
  const scenarioPreset: ScenarioPreset = input.scenarioPreset ?? 'standard';
  const numAgents: 5 | 6 | 7 = input.numAgents ?? 7;
  const defaultSaboteurs: 1 | 2 = numAgents === 5 ? 1 : 2;
  const numSaboteurs: 1 | 2 = input.numSaboteurs ?? defaultSaboteurs;

  return {
    seed: input.seed ?? 1,
    numAgents,
    numSaboteurs,
    saboteurIdsOverride: input.saboteurIdsOverride ? [...input.saboteurIdsOverride] : undefined,
    scenarioPreset,
    dynamics: {
      ...DEFAULT_DYNAMICS,
      ...PRESET_DYNAMICS[scenarioPreset],
      ...(input.dynamics ?? {}),
    },
    world: {
      ...DEFAULT_WORLD_PARAMS,
      ...(input.world ?? {}),
    },
  };
}
