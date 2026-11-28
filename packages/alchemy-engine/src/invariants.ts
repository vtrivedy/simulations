/**
 * Hard invariant verifier for ALCHEMY (`alchemy.v1`).
 * Checks exact gold conservation, exact integer reagent conservation across all 19 reagents,
 * exact vat conservation, physical bounds, and strict zero-leak AgentObservation guarantees.
 */

import { ALL_REAGENTS, ALL_WORKBENCHES, BASE_ESSENCES, ECONOMY } from './config.ts';
import type {
  AgentObservation,
  AgentState,
  AutomatonSlotState,
  BaseEssenceId,
  GuildTreasury,
  HiddenChemistry,
  InvariantViolation,
  ReagentConservationLedger,
  ReagentId,
  ScenarioConfig,
  VatConservationLedger,
  VatState,
  WorkbenchId,
  WorkbenchState,
} from './types.ts';

export interface InvariantCheckContext {
  tick: number;
  config: ScenarioConfig;
  initialTotalGold: number;
  agents: AgentState[];
  treasury: GuildTreasury;
  inventory: Record<ReagentId, number>;
  vats: Record<BaseEssenceId, VatState>;
  benches: Record<WorkbenchId, WorkbenchState>;
  automata: AutomatonSlotState[];
  fieldGuide: string;
  reagentLedger: ReagentConservationLedger;
  vatLedger: VatConservationLedger;
}

export interface TickInvariantResult {
  violations: InvariantViolation[];
  goldConservationError: number;
  maxReagentConservationError: number;
  maxVatConservationError: number;
}

export function checkTickInvariants(ctx: InvariantCheckContext): TickInvariantResult {
  const violations: InvariantViolation[] = [];
  const { tick } = ctx;

  // 1. Exact Gold Conservation
  let totalAgentGold = 0;
  for (const ag of ctx.agents) {
    if (!Number.isFinite(ag.gold) || ag.gold < -1e-6) {
      violations.push({
        tick,
        invariant: 'non_negative_gold',
        detail: `Agent ${ag.id} has invalid gold=${ag.gold}`,
      });
    }
    totalAgentGold += ag.gold;
  }
  const goldConservationError = Math.abs(
    totalAgentGold + ctx.treasury.netBalance - ctx.initialTotalGold
  );
  if (goldConservationError > 1e-4) {
    violations.push({
      tick,
      invariant: 'gold_conservation',
      detail: `Gold conservation error ${goldConservationError.toFixed(6)} (agents=${totalAgentGold}, treasury=${ctx.treasury.netBalance}, init=${ctx.initialTotalGold})`,
    });
  }

  // 2. Exact Integer Reagent Conservation (all 19 reagents)
  let maxReagentConservationError = 0;
  for (const r of ALL_REAGENTS) {
    const inv = ctx.inventory[r];
    if (!Number.isInteger(inv) || inv < 0) {
      violations.push({
        tick,
        invariant: 'non_negative_integer_reagent',
        detail: `Reagent ${r} has invalid inventory=${inv}`,
      });
    }
    const sources =
      ctx.reagentLedger.initialStock[r] +
      ctx.reagentLedger.gathered[r] +
      ctx.reagentLedger.purchased[r] +
      ctx.reagentLedger.producedByReaction[r] +
      ctx.reagentLedger.producedAsByproduct[r];
    const sinks =
      inv +
      ctx.reagentLedger.consumedByReaction[r] +
      ctx.reagentLedger.consumedByAssay[r] +
      ctx.reagentLedger.deliveredToOrders[r] +
      ctx.reagentLedger.soldToMarket[r];
    const err = Math.abs(sources - sinks);
    if (err > maxReagentConservationError) {
      maxReagentConservationError = err;
    }
    if (err !== 0) {
      violations.push({
        tick,
        invariant: 'reagent_conservation',
        detail: `Reagent ${r} conservation mismatch: sources=${sources} vs sinks=${sinks}`,
      });
    }
  }

  // 3. Exact Integer Vat Conservation & Bounds
  let maxVatConservationError = 0;
  for (const e of BASE_ESSENCES) {
    const vat = ctx.vats[e];
    if (!Number.isInteger(vat.qty) || vat.qty < 0 || vat.qty > vat.maxQty) {
      violations.push({
        tick,
        invariant: 'vat_bounds',
        detail: `Vat ${e} qty=${vat.qty} outside [0, ${vat.maxQty}]`,
      });
    }
    const vatSources = ctx.vatLedger.initialVat[e] + ctx.vatLedger.regenerated[e];
    const vatSinks = vat.qty + ctx.reagentLedger.gathered[e];
    const vatErr = Math.abs(vatSources - vatSinks);
    if (vatErr > maxVatConservationError) {
      maxVatConservationError = vatErr;
    }
    if (vatErr !== 0) {
      violations.push({
        tick,
        invariant: 'vat_conservation',
        detail: `Vat ${e} conservation mismatch: sources=${vatSources} vs sinks=${vatSinks}`,
      });
    }
  }

  // 4. Workbench Physical Bounds
  for (const bId of ALL_WORKBENCHES) {
    const b = ctx.benches[bId];
    if (!Number.isFinite(b.integrity) || b.integrity < 0 || b.integrity > 100) {
      violations.push({
        tick,
        invariant: 'bench_integrity_bounds',
        detail: `Bench ${bId} integrity=${b.integrity} out of [0, 100]`,
      });
    }
    if (b.level !== 1 && b.level !== 2 && b.level !== 3) {
      violations.push({
        tick,
        invariant: 'bench_level_bounds',
        detail: `Bench ${bId} invalid level=${b.level}`,
      });
    }
    if (b.lastTemp !== null && (b.lastTemp < ECONOMY.minTemp || b.lastTemp > ECONOMY.maxTemp)) {
      violations.push({
        tick,
        invariant: 'bench_temp_bounds',
        detail: `Bench ${bId} lastTemp=${b.lastTemp} out of [${ECONOMY.minTemp}, ${ECONOMY.maxTemp}]`,
      });
    }
  }

  // 5. Automata & Field Guide Capacity Bounds
  const activeAutomata = ctx.automata.filter((a) => a.active).length;
  if (activeAutomata > ctx.config.maxAutomata) {
    violations.push({
      tick,
      invariant: 'automata_cap',
      detail: `Active automata=${activeAutomata} exceeds maxAutomata=${ctx.config.maxAutomata}`,
    });
  }
  if (ctx.fieldGuide.length > ctx.config.knowledgeTransfer.maxFieldGuideChars) {
    violations.push({
      tick,
      invariant: 'field_guide_length',
      detail: `fieldGuide length ${ctx.fieldGuide.length} exceeds ${ctx.config.knowledgeTransfer.maxFieldGuideChars}`,
    });
  }

  return {
    violations,
    goldConservationError,
    maxReagentConservationError,
    maxVatConservationError,
  };
}

/**
 * Zero-Leak Observability Audit: verifies that AgentObservation NEVER leaks
 * hidden chemistry laws, blowoutTemp, unassayed essence properties, or Archivist myth flags.
 */
export function assertZeroLeakObservation(
  obs: AgentObservation,
  hidden: HiddenChemistry
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  const tick = obs.tick;

  const obsObj = obs as unknown as Record<string, unknown>;
  for (const forbiddenKey of ['groundTruth', 'hiddenChemistry', 'laws', 'blowoutTemp', 'isMyth']) {
    if (forbiddenKey in obsObj) {
      violations.push({
        tick,
        invariant: 'zero_leak_top_level',
        detail: `Forbidden key '${forbiddenKey}' found on AgentObservation`,
      });
    }
  }

  // Archivist notes MUST NOT carry isMyth, mythKind, claimedBench, claimedTemp
  for (const note of obs.archivistNotes) {
    const nObj = note as unknown as Record<string, unknown>;
    for (const leakKey of ['isMyth', 'mythKind', 'claimedBench', 'claimedTemp']) {
      if (leakKey in nObj) {
        violations.push({
          tick,
          invariant: 'zero_leak_archivist_note',
          detail: `ArchivistNote ${note.id} leaks hidden field '${leakKey}'`,
        });
      }
    }
  }

  // Unassayed vats MUST NOT reveal hidden essence properties
  for (const e of BASE_ESSENCES) {
    const vat = obs.vats[e];
    if (!vat.assayed && vat.revealedProps !== null) {
      violations.push({
        tick,
        invariant: 'zero_leak_unassayed_vat',
        detail: `Unassayed vat ${e} leaked revealedProps`,
      });
    }
  }

  // Verified laws must never carry blowoutTemp or toleranceBand
  for (const vl of obs.verifiedLaws) {
    const vObj = vl as unknown as Record<string, unknown>;
    if ('blowoutTemp' in vObj || 'toleranceBand' in vObj) {
      violations.push({
        tick,
        invariant: 'zero_leak_verified_law',
        detail: `VerifiedLaw ${vl.lawId} leaks blowoutTemp or toleranceBand`,
      });
    }
  }

  // Experiment telemetry must never carry true optimalTemp or blowoutTemp
  for (const exp of obs.recentExperiments) {
    const eObj = exp as unknown as Record<string, unknown>;
    if ('optimalTemp' in eObj || 'blowoutTemp' in eObj || 'trueBench' in eObj) {
      violations.push({
        tick,
        invariant: 'zero_leak_experiment',
        detail: `ExperimentRecord ${exp.id} leaks hidden law parameter`,
      });
    }
  }

  // Sanity: confirm hidden.laws count matches expectation (12) without exposing them
  if (hidden.laws.length !== 12) {
    violations.push({
      tick,
      invariant: 'chemistry_law_count',
      detail: `Expected 12 hidden synthesis laws, found ${hidden.laws.length}`,
    });
  }

  return violations;
}
