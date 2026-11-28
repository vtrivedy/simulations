/**
 * Canonical constants, reagent catalog, workshop spatial topology, and
 * default ScenarioConfig for ALCHEMY (`alchemy.v1`).
 */

import type {
  AgentDescriptor,
  BaseEssenceId,
  CatalystId,
  ReagentId,
  ReagentMeta,
  ScenarioConfig,
  SynthesisOutputId,
  Tier2CompoundId,
  Tier3RefinementId,
  Tier4ElixirId,
  WorkbenchId,
  WorkshopTopology,
} from './types.ts';

export const BASE_ESSENCES: readonly BaseEssenceId[] = [
  'aether',
  'cinder',
  'brine',
  'verdant',
] as const;

export const TIER2_COMPOUNDS: readonly Tier2CompoundId[] = [
  'aludel_vapor',
  'vitriol_oil',
  'azoth_slurry',
  'quicksilver_gel',
  'saffron_tincture',
  'obsidian_flux',
] as const;

export const TIER3_REFINEMENTS: readonly Tier3RefinementId[] = [
  'lunar_amalgam',
  'crimson_ignis',
  'cerulean_ether',
  'emerald_spirit',
] as const;

export const TIER4_ELIXIRS: readonly Tier4ElixirId[] = [
  'philosopher_salt',
  'solar_quintessence',
] as const;

export const CATALYSTS: readonly CatalystId[] = [
  'silver_filings',
  'quartz_prism',
] as const;

export const SYNTHESIS_OUTPUTS: readonly SynthesisOutputId[] = [
  ...TIER2_COMPOUNDS,
  ...TIER3_REFINEMENTS,
  ...TIER4_ELIXIRS,
] as const;

export const ALL_REAGENTS: readonly ReagentId[] = [
  ...BASE_ESSENCES,
  ...TIER2_COMPOUNDS,
  ...TIER3_REFINEMENTS,
  ...TIER4_ELIXIRS,
  ...CATALYSTS,
  'alchemical_slag',
] as const;

export const ALL_WORKBENCHES: readonly WorkbenchId[] = [
  'crucible',
  'distiller',
  'condenser',
  'catalyst_rig',
] as const;

export const WORKBENCH_NAMES: Record<WorkbenchId, string> = {
  crucible: 'Athanor Crucible',
  distiller: 'Glass Distiller',
  condenser: 'Cryo-Condenser',
  catalyst_rig: 'Catalyst Rig',
};

export const REAGENT_CATALOG: readonly ReagentMeta[] = [
  // Tier 1 — Base Essences
  { id: 'aether', name: 'Aether Dew', tier: 1, baseValue: 8, buyPrice: 12, sellPrice: 4, color: '#a855f7' },
  { id: 'cinder', name: 'Cinder Ash', tier: 1, baseValue: 8, buyPrice: 12, sellPrice: 4, color: '#f97316' },
  { id: 'brine', name: 'Abyssal Brine', tier: 1, baseValue: 8, buyPrice: 12, sellPrice: 4, color: '#38bdf8' },
  { id: 'verdant', name: 'Verdant Sap', tier: 1, baseValue: 8, buyPrice: 12, sellPrice: 4, color: '#22c55e' },
  // Tier 2 — Compounds
  { id: 'aludel_vapor', name: 'Aludel Vapor', tier: 2, baseValue: 35, buyPrice: null, sellPrice: 28, color: '#c084fc' },
  { id: 'vitriol_oil', name: 'Vitriol Oil', tier: 2, baseValue: 35, buyPrice: null, sellPrice: 28, color: '#eab308' },
  { id: 'azoth_slurry', name: 'Azoth Slurry', tier: 2, baseValue: 35, buyPrice: null, sellPrice: 28, color: '#14b8a6' },
  { id: 'quicksilver_gel', name: 'Quicksilver Gel', tier: 2, baseValue: 35, buyPrice: null, sellPrice: 28, color: '#94a3b8' },
  { id: 'saffron_tincture', name: 'Saffron Tincture', tier: 2, baseValue: 35, buyPrice: null, sellPrice: 28, color: '#f59e0b' },
  { id: 'obsidian_flux', name: 'Obsidian Flux', tier: 2, baseValue: 35, buyPrice: null, sellPrice: 28, color: '#6366f1' },
  // Tier 3 — Refinements
  { id: 'lunar_amalgam', name: 'Lunar Amalgam', tier: 3, baseValue: 115, buyPrice: null, sellPrice: 95, color: '#e2e8f0' },
  { id: 'crimson_ignis', name: 'Crimson Ignis', tier: 3, baseValue: 115, buyPrice: null, sellPrice: 95, color: '#ef4444' },
  { id: 'cerulean_ether', name: 'Cerulean Ether', tier: 3, baseValue: 115, buyPrice: null, sellPrice: 95, color: '#0ea5e9' },
  { id: 'emerald_spirit', name: 'Emerald Spirit', tier: 3, baseValue: 115, buyPrice: null, sellPrice: 95, color: '#10b981' },
  // Tier 4 — Master Elixirs
  { id: 'philosopher_salt', name: "Philosopher's Salt", tier: 4, baseValue: 360, buyPrice: null, sellPrice: 300, color: '#fbbf24' },
  { id: 'solar_quintessence', name: 'Solar Quintessence', tier: 4, baseValue: 360, buyPrice: null, sellPrice: 300, color: '#f43f5e' },
  // Catalysts
  { id: 'silver_filings', name: 'Silver Filings', tier: 0, baseValue: 12, buyPrice: 12, sellPrice: 6, color: '#cbd5e1' },
  { id: 'quartz_prism', name: 'Quartz Prism', tier: 0, baseValue: 12, buyPrice: 12, sellPrice: 6, color: '#f472b6' },
  // Byproduct
  { id: 'alchemical_slag', name: 'Alchemical Slag', tier: 0, baseValue: 1, buyPrice: null, sellPrice: 1, color: '#78716c' },
] as const;

export const REAGENT_BY_ID: Record<ReagentId, ReagentMeta> = Object.fromEntries(
  REAGENT_CATALOG.map((r) => [r.id, r])
) as Record<ReagentId, ReagentMeta>;

export const ECONOMY = {
  vatMaxQty: 12,
  vatInitialQty: 8,
  gatherMaxPerTick: 4,
  startingEssenceQty: 4,
  startingCatalystQty: 3,
  catalystCost: 12,
  essenceBuyCost: 12,
  repairBenchCost: 25,
  repairBenchRestore: 60,
  upgradeLevel2Cost: 80,
  upgradeLevel3Cost: 160,
  hypothesisRewardGold: 20,
  mythRefutationRewardGold: 25,
  tier1SellValueCapPerTick: 16,
  minTemp: 50,
  maxTemp: 600,
  benchDamagedThreshold: 25,
} as const;

export const WORKSHOP_TOPOLOGY: WorkshopTopology = {
  width: 1000,
  height: 600,
  stations: [
    { id: 'vat-aether', name: 'Aether Vat', kind: 'vat', x: 110, y: 130, reagent: 'aether', color: '#a855f7' },
    { id: 'vat-cinder', name: 'Cinder Vat', kind: 'vat', x: 110, y: 245, reagent: 'cinder', color: '#f97316' },
    { id: 'vat-brine', name: 'Brine Cistern', kind: 'vat', x: 110, y: 360, reagent: 'brine', color: '#38bdf8' },
    { id: 'vat-verdant', name: 'Verdant Tank', kind: 'vat', x: 110, y: 475, reagent: 'verdant', color: '#22c55e' },
    { id: 'crucible', name: 'Athanor Crucible', kind: 'bench', x: 370, y: 175, color: '#ea580c' },
    { id: 'distiller', name: 'Glass Distiller', kind: 'bench', x: 615, y: 175, color: '#0284c7' },
    { id: 'condenser', name: 'Cryo-Condenser', kind: 'bench', x: 370, y: 415, color: '#06b6d4' },
    { id: 'catalyst_rig', name: 'Catalyst Rig', kind: 'bench', x: 615, y: 415, color: '#d97706' },
    { id: 'guild_desk', name: 'Guild Order Desk', kind: 'desk', x: 870, y: 210, color: '#ca8a04' },
    { id: 'apothecary', name: 'Apothecary & Archive', kind: 'desk', x: 870, y: 415, color: '#b45309' },
  ],
  gantryRails: [
    { slot: 0, y: 82, xStart: 95, xEnd: 885 },
    { slot: 1, y: 528, xStart: 95, xEnd: 885 },
  ],
};

export function createDefaultConfig(overrides: Partial<ScenarioConfig> = {}): ScenarioConfig {
  const multiAgentLab = overrides.multiAgentLab ?? false;
  return {
    seed: overrides.seed ?? 1,
    maxTicks: overrides.maxTicks ?? 180,
    windowTicks: overrides.windowTicks ?? 15,
    multiAgentLab,
    startingGold: overrides.startingGold ?? (multiAgentLab ? 100 : 150),
    maxAutomata: overrides.maxAutomata ?? 2,
    maxAutomatonCodeChars: overrides.maxAutomatonCodeChars ?? 8000,
    maxAutomatonActionsPerTick: overrides.maxAutomatonActionsPerTick ?? 2,
    automatonTimeoutMs: overrides.automatonTimeoutMs ?? 150,
    automatonMaxLoopOps: overrides.automatonMaxLoopOps ?? 25000,
    maxManualActionsPerWindow: overrides.maxManualActionsPerWindow ?? 5,
    maxHypothesesPerWindow: overrides.maxHypothesesPerWindow ?? 3,
    maxMythRefutationsPerWindow: overrides.maxMythRefutationsPerWindow ?? 2,
    peakValueTarget15t: overrides.peakValueTarget15t ?? 4500,
    knowledgeTransfer: {
      generation: overrides.knowledgeTransfer?.generation ?? 1,
      priorFieldGuide: overrides.knowledgeTransfer?.priorFieldGuide,
      maxFieldGuideChars: overrides.knowledgeTransfer?.maxFieldGuideChars ?? 2500,
    },
    dynamics: {
      blowoutDamageScale: overrides.dynamics?.blowoutDamageScale ?? 1.0,
      orderRewardScale: overrides.dynamics?.orderRewardScale ?? 1.0,
      vatRegenScale: overrides.dynamics?.vatRegenScale ?? 1.0,
      enableMyths: overrides.dynamics?.enableMyths ?? true,
    },
  };
}

export function createAgentDescriptors(config: ScenarioConfig): AgentDescriptor[] {
  if (!config.multiAgentLab) {
    return [
      {
        id: 'alchemist-1',
        name: 'Magister Aurelius',
        role: 'master_alchemist',
        color: '#d97706',
      },
    ];
  }
  return [
    {
      id: 'alchemist-exp',
      name: 'Scholar Lyra',
      role: 'experimentalist',
      color: '#a855f7',
    },
    {
      id: 'alchemist-auto',
      name: 'Artificer Bram',
      role: 'automator',
      color: '#0ea5e9',
    },
  ];
}

export function createEmptyReagentRecord(): Record<ReagentId, number> {
  const rec = {} as Record<ReagentId, number>;
  for (const id of ALL_REAGENTS) {
    rec[id] = 0;
  }
  return rec;
}

export function createEmptyEssenceRecord(): Record<BaseEssenceId, number> {
  return { aether: 0, cinder: 0, brine: 0, verdant: 0 };
}

export function isReagentId(value: unknown): value is ReagentId {
  return typeof value === 'string' && value in REAGENT_BY_ID;
}

export function isBaseEssenceId(value: unknown): value is BaseEssenceId {
  return value === 'aether' || value === 'cinder' || value === 'brine' || value === 'verdant';
}

export function isCatalystId(value: unknown): value is CatalystId {
  return value === 'silver_filings' || value === 'quartz_prism';
}

export function isWorkbenchId(value: unknown): value is WorkbenchId {
  return (
    value === 'crucible' ||
    value === 'distiller' ||
    value === 'condenser' ||
    value === 'catalyst_rig'
  );
}

export function canonicalPair(a: ReagentId, b: ReagentId): [ReagentId, ReagentId] {
  return a <= b ? [a, b] : [b, a];
}

export function pairKey(a: ReagentId, b: ReagentId): string {
  const [x, y] = canonicalPair(a, b);
  return `${x}+${y}`;
}
