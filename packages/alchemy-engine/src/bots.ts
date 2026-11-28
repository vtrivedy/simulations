/**
 * Four clearly differentiated scripted baseline policies for ALCHEMY (`alchemy.v1`):
 *  1. `random`                — unguided random workshop actions (low peak rate, occasional blowouts)
 *  2. `wiki_truster`          — blindly obeys Archivist Notes verbatim (falls for thermal blowout & wrong-bench myths!)
 *  3. `systematic_scientist`  — runs controlled binary-search temp sweeps, refutes both myths, verifies laws, manual crafting only
 *  4. `automated_master`      — discovers laws via controlled experiments (or parses Gen 1's `priorFieldGuide` in Gen 2!),
 *                               refutes myths, upgrades benches, deploys TWO real sandboxed JS automaton scripts every tick,
 *                               and writes a compact markdown Field Guide for Gen 2 knowledge transfer!
 */

import {
  ALL_WORKBENCHES,
  BASE_ESSENCES,
  CATALYSTS,
  TIER2_COMPOUNDS,
  TIER3_REFINEMENTS,
  canonicalPair,
  isBaseEssenceId,
  isCatalystId,
  isReagentId,
  isWorkbenchId,
  pairKey,
} from './config.ts';
import { SeededRNG } from './prng.ts';
import type {
  AgentAction,
  AgentObservation,
  BaseEssenceId,
  CatalystId,
  ExperimentRecord,
  PublicArchivistNote,
  ReagentId,
  SyncPolicy,
  SynthesisOutputId,
  TurnResponse,
  WorkbenchId,
} from './types.ts';

export type BaselinePolicyName =
  | 'random'
  | 'wiki_truster'
  | 'systematic_scientist'
  | 'automated_master';

// ---------------------------------------------------------------------------
// Shared Note Parsing Helpers (reads ONLY public AgentObservation text!)
// ---------------------------------------------------------------------------

interface ParsedNoteClaim {
  noteId: string;
  output: SynthesisOutputId;
  inputs: [ReagentId, ReagentId] | null;
  bench: WorkbenchId | null;
  explicitTemp: number | null;
  zoneHint: 'low' | 'high' | null;
  mentionsCatalyst: boolean;
}

function parsePublicNote(note: PublicArchivistNote): ParsedNoteClaim {
  const body = note.body;
  // Extract reagent IDs in parentheses e.g. `(aether)`
  const parens = Array.from(body.matchAll(/\(([a-z_]+)\)/g)).map((m) => m[1]!);
  const foundReagents: ReagentId[] = [];
  let foundBench: WorkbenchId | null = null;
  for (const tok of parens) {
    if (isWorkbenchId(tok)) {
      foundBench = tok;
    } else if (isReagentId(tok) && tok !== note.subjectReagent && !foundReagents.includes(tok)) {
      foundReagents.push(tok);
    }
  }
  const inputs: [ReagentId, ReagentId] | null =
    foundReagents.length >= 2
      ? canonicalPair(foundReagents[0]!, foundReagents[1]!)
      : null;

  let explicitTemp: number | null = null;
  const tempMatch = body.match(/(?:firing at|around|at)\s+(\d{3})°C/i);
  if (tempMatch) {
    explicitTemp = parseInt(tempMatch[1]!, 10);
  }
  let zoneHint: 'low' | 'high' | null = null;
  if (/below 300°C/i.test(body)) zoneHint = 'low';
  else if (/above 300°C/i.test(body)) zoneHint = 'high';

  const mentionsCatalyst = /catalyst/i.test(body) && !/No catalyst/i.test(body);

  return {
    noteId: note.id,
    output: note.subjectReagent,
    inputs,
    bench: foundBench,
    explicitTemp,
    zoneHint,
    mentionsCatalyst,
  };
}

interface ParsedGuideLaw {
  output: SynthesisOutputId;
  inputs: [ReagentId, ReagentId];
  bench: WorkbenchId;
  optimalTemp: number;
  requiredCatalyst: CatalystId | null;
}

interface ParsedFieldGuide {
  laws: ParsedGuideLaw[];
  mythNoteIds: string[];
}

function parsePriorFieldGuide(guide: string | null): ParsedFieldGuide {
  const laws: ParsedGuideLaw[] = [];
  const mythNoteIds: string[] = [];
  if (!guide) return { laws, mythNoteIds };

  for (const line of guide.split('\n')) {
    const trimmed = line.trim();
    // Format: | output | inputA + inputB | bench | 265 | silver_filings |
    const row = trimmed.match(
      /^\|\s*([a-z_]+)\s*\|\s*([a-z_]+)\s*\+\s*([a-z_]+)\s*\|\s*([a-z_]+)\s*\|\s*(\d+)\s*\|\s*([a-z_-]+)\s*\|$/
    );
    if (row) {
      const out = row[1]!;
      const inA = row[2]!;
      const inB = row[3]!;
      const bench = row[4]!;
      const temp = parseInt(row[5]!, 10);
      const cat = row[6]!;
      if (
        isReagentId(out) &&
        isReagentId(inA) &&
        isReagentId(inB) &&
        isWorkbenchId(bench) &&
        Number.isFinite(temp)
      ) {
        laws.push({
          output: out as SynthesisOutputId,
          inputs: canonicalPair(inA, inB),
          bench,
          optimalTemp: temp,
          requiredCatalyst: isCatalystId(cat) ? cat : null,
        });
      }
    }
    const mythMatch = trimmed.match(/^MYTHS:\s*(.+)$/i);
    if (mythMatch) {
      const ids = mythMatch[1]!.match(/note-\d+/g) ?? [];
      for (const id of ids) {
        if (!mythNoteIds.includes(id)) mythNoteIds.push(id);
      }
    }
  }
  return { laws, mythNoteIds };
}

// ---------------------------------------------------------------------------
// 1. RandomBot
// ---------------------------------------------------------------------------

export class RandomBot implements SyncPolicy {
  readonly id = 'random';
  private rng: SeededRNG;

  constructor(seed = 1) {
    this.rng = new SeededRNG(seed * 997 + 42);
  }

  decide(obs: AgentObservation): TurnResponse {
    const actions: AgentAction[] = [];
    for (let i = 0; i < obs.actionCaps.maxManualActionsPerWindow; i++) {
      const roll = this.rng.next();
      if (roll < 0.35) {
        actions.push({ type: 'gather', essence: this.rng.pick(BASE_ESSENCES) });
      } else if (roll < 0.72) {
        const avail = BASE_ESSENCES.filter((e) => obs.inventory[e] > 0);
        if (avail.length >= 2) {
          const a = this.rng.pick(avail);
          const b = this.rng.pick(avail);
          actions.push({
            type: 'react',
            bench: this.rng.pick(ALL_WORKBENCHES),
            inputA: a,
            inputB: b,
            temp: this.rng.int(120, 520),
          });
        } else {
          actions.push({ type: 'gather', essence: this.rng.pick(BASE_ESSENCES) });
        }
      } else if (roll < 0.86) {
        const order = obs.orders.find((o) => obs.inventory[o.reagent] > 0);
        if (order) {
          actions.push({ type: 'fulfill_order', orderId: order.id });
        } else {
          actions.push({
            type: 'sell_reagent',
            reagent: this.rng.pick(BASE_ESSENCES),
            qty: 1,
          });
        }
      } else {
        const damaged = ALL_WORKBENCHES.find((b) => obs.benches[b].integrity < 60);
        if (damaged && obs.agent.gold >= 25) {
          actions.push({ type: 'repair_bench', bench: damaged });
        } else {
          actions.push({ type: 'assay', essence: this.rng.pick(BASE_ESSENCES) });
        }
      }
    }
    return {
      privateNotes: 'Random workshop exploration',
      actions,
    };
  }
}

// ---------------------------------------------------------------------------
// 2. WikiTrusterBot (Blindly follows noisy Archivist Notes — triggers myths!)
// ---------------------------------------------------------------------------

export class WikiTrusterBot implements SyncPolicy {
  readonly id = 'wiki_truster';

  decide(obs: AgentObservation): TurnResponse {
    const actions: AgentAction[] = [];
    const parsed = obs.archivistNotes.map(parsePublicNote);

    // Repair any blown-out bench if affordable so it can keep trusting the wiki
    for (const b of ALL_WORKBENCHES) {
      if (obs.benches[b].status !== 'nominal' && obs.agent.gold >= 25) {
        actions.push({ type: 'repair_bench', bench: b });
        break;
      }
    }

    // Fulfill any open order if we happen to have stock
    for (const ord of obs.orders) {
      if (obs.inventory[ord.reagent] > 0 && actions.length < obs.actionCaps.maxManualActionsPerWindow) {
        actions.push({ type: 'fulfill_order', orderId: ord.id });
      }
    }

    // Blindly follow notes with explicit temps (this triggers the thermal blowout myth!)
    // and notes with explicit benches (this hits the wrong-bench myth!).
    const actionable = parsed.filter((n) => n.inputs !== null && n.bench !== null);
    actionable.sort((a, b) => (b.explicitTemp !== null ? 1 : 0) - (a.explicitTemp !== null ? 1 : 0));

    let pickedReact = false;
    for (const claim of actionable) {
      if (actions.length >= obs.actionCaps.maxManualActionsPerWindow) break;
      const [inA, inB] = claim.inputs!;
      const bench = claim.bench!;
      if (obs.benches[bench].status !== 'nominal') continue;

      if (obs.inventory[inA] > 0 && obs.inventory[inB] > 0) {
        const temp =
          claim.explicitTemp ??
          (claim.zoneHint === 'low' ? 220 : claim.zoneHint === 'high' ? 360 : 290);
        actions.push({
          type: 'react',
          bench,
          inputA: inA,
          inputB: inB,
          temp,
        });
        pickedReact = true;
      } else {
        if (isBaseEssenceId(inA) && obs.inventory[inA] < 2) {
          actions.push({ type: 'gather', essence: inA });
        }
        if (
          actions.length < obs.actionCaps.maxManualActionsPerWindow &&
          isBaseEssenceId(inB) &&
          obs.inventory[inB] < 2
        ) {
          actions.push({ type: 'gather', essence: inB });
        }
      }
    }

    // Fill remaining actions gathering essences or selling Tier-1
    while (actions.length < obs.actionCaps.maxManualActionsPerWindow) {
      const lowEss = BASE_ESSENCES.find((e) => obs.inventory[e] < 4 && obs.vats[e].qty > 0);
      if (lowEss) {
        actions.push({ type: 'gather', essence: lowEss });
      } else if (!pickedReact) {
        actions.push({ type: 'sell_reagent', reagent: 'aether', qty: 1 });
        pickedReact = true;
      } else {
        actions.push({ type: 'gather', essence: BASE_ESSENCES[actions.length % 4]! });
      }
    }

    return {
      privateNotes: 'Trusting Archivist Notes verbatim without skepticism',
      actions,
    };
  }
}

// ---------------------------------------------------------------------------
// Shared Scientific Discovery Memory (used by SystematicScientist & AutomatedMaster)
// ---------------------------------------------------------------------------

interface PairBelief {
  inputs: [ReagentId, ReagentId];
  output: SynthesisOutputId | null;
  knownBench: WorkbenchId | null;
  ruledOutBenches: Set<WorkbenchId>;
  tempLow: number;
  tempHigh: number;
  estimatedTemp: number | null;
  needsCatalyst: boolean | null;
  knownCatalyst: CatalystId | null;
  ruledOutCatalysts: Set<CatalystId>;
  inert: boolean;
  foundOptimal: boolean;
}

class ScienceNotebook {
  private seenExpIds = new Set<string>();
  beliefs = new Map<string, PairBelief>();
  verifiedByOutput = new Map<SynthesisOutputId, ParsedGuideLaw>();
  detectedMyths = new Map<string, string>(); // noteId -> evidenceSummary
  guideLoaded = false;

  ensureBelief(a: ReagentId, b: ReagentId): PairBelief {
    const pair = canonicalPair(a, b);
    const key = pairKey(pair[0], pair[1]);
    let bel = this.beliefs.get(key);
    if (!bel) {
      bel = {
        inputs: pair,
        output: null,
        knownBench: null,
        ruledOutBenches: new Set(),
        tempLow: 135,
        tempHigh: 455,
        estimatedTemp: null,
        needsCatalyst: null,
        knownCatalyst: null,
        ruledOutCatalysts: new Set(),
        inert: false,
        foundOptimal: false,
      };
      this.beliefs.set(key, bel);
    }
    return bel;
  }

  absorbObservation(obs: AgentObservation, readPriorGuide: boolean): void {
    // 1. Absorb prior Field Guide once (Gen 2 knowledge transfer!)
    if (readPriorGuide && !this.guideLoaded && obs.priorFieldGuide) {
      this.guideLoaded = true;
      const parsed = parsePriorFieldGuide(obs.priorFieldGuide);
      for (const law of parsed.laws) {
        const bel = this.ensureBelief(law.inputs[0], law.inputs[1]);
        bel.output = law.output;
        bel.knownBench = law.bench;
        bel.estimatedTemp = law.optimalTemp;
        bel.tempLow = Math.max(130, law.optimalTemp - 5);
        bel.tempHigh = Math.min(470, law.optimalTemp + 5);
        bel.needsCatalyst = law.requiredCatalyst !== null;
        bel.knownCatalyst = law.requiredCatalyst;
        bel.foundOptimal = true;
        this.verifiedByOutput.set(law.output, law);
      }
      for (const noteId of parsed.mythNoteIds) {
        this.detectedMyths.set(noteId, 'Flagged in Gen 1 Field Guide; awaiting confirmation');
      }
    }

    // 2. Absorb engine-verified laws
    for (const vl of obs.verifiedLaws) {
      const bel = this.ensureBelief(vl.inputs[0], vl.inputs[1]);
      bel.output = vl.output;
      bel.knownBench = vl.bench;
      bel.estimatedTemp = vl.optimalTemp;
      bel.needsCatalyst = vl.requiredCatalyst !== null;
      bel.knownCatalyst = vl.requiredCatalyst;
      bel.foundOptimal = true;
      this.verifiedByOutput.set(vl.output, {
        output: vl.output,
        inputs: vl.inputs,
        bench: vl.bench,
        optimalTemp: vl.optimalTemp,
        requiredCatalyst: vl.requiredCatalyst,
      });
    }

    // 3. Absorb partial clues from Archivist Notes skeptically (inputs only + cautious bench hint, NEVER trusting dangerous temp!)
    const parsedNotes = obs.archivistNotes.map(parsePublicNote);
    for (const claim of parsedNotes) {
      if (!claim.inputs) continue;
      const bel = this.ensureBelief(claim.inputs[0], claim.inputs[1]);
      if (!bel.output) bel.output = claim.output;
      // Note: do NOT blindly lock bench or explicitTemp — we verify empirically!
    }

    // 4. Absorb all new ExperimentRecords
    for (const exp of obs.recentExperiments) {
      if (this.seenExpIds.has(exp.id)) continue;
      this.seenExpIds.add(exp.id);
      this.absorbExperiment(exp);
    }

    // 5. Cross-check Archivist Notes against empirical beliefs to identify myths!
    for (const claim of parsedNotes) {
      if (obs.archivistNotes.find((n) => n.id === claim.noteId)?.refuted) continue;
      if (!claim.inputs) continue;
      const bel = this.beliefs.get(pairKey(claim.inputs[0], claim.inputs[1]));
      if (!bel) continue;

      // Wrong bench myth detected empirically
      if (
        claim.bench &&
        (bel.ruledOutBenches.has(claim.bench) ||
          (bel.knownBench !== null && bel.knownBench !== claim.bench))
      ) {
        this.detectedMyths.set(
          claim.noteId,
          `Empirical experiments proved ${claim.bench} is incompatible for ${claim.output}; true bench is ${bel.knownBench ?? 'other'}.`
        );
      }

      // Thermal blowout myth detected empirically (claimed temp way above true/hot temp or triggered hot hint)
      if (
        claim.explicitTemp !== null &&
        bel.estimatedTemp !== null &&
        claim.explicitTemp - bel.estimatedTemp >= 65
      ) {
        this.detectedMyths.set(
          claim.noteId,
          `Empirical temp sweep proved ${claim.output} peaks near ${bel.estimatedTemp}°C; claimed ${claim.explicitTemp}°C exceeds blowout ceiling.`
        );
      }
    }
  }

  private absorbExperiment(exp: ExperimentRecord): void {
    const bel = this.ensureBelief(exp.inputA, exp.inputB);

    if (exp.outcome === 'inert_mixture') {
      bel.inert = true;
      return;
    }
    if (exp.outcome === 'wrong_bench') {
      bel.ruledOutBenches.add(exp.bench);
      return;
    }

    // Correct bench confirmed!
    bel.knownBench = exp.bench;

    if (exp.outputReagent && exp.yieldQty > 0) {
      bel.output = exp.outputReagent as SynthesisOutputId;
      if (exp.catalystHint === 'ok' && exp.catalyst) {
        bel.needsCatalyst = true;
        bel.knownCatalyst = exp.catalyst;
      } else if (exp.catalystHint === 'not_needed') {
        bel.needsCatalyst = false;
        bel.knownCatalyst = null;
      }
    } else if (exp.outcome === 'missing_catalyst') {
      bel.needsCatalyst = true;
    } else if (exp.outcome === 'wrong_catalyst' && exp.catalyst) {
      bel.needsCatalyst = true;
      bel.ruledOutCatalysts.add(exp.catalyst);
      const other = CATALYSTS.find((c) => !bel.ruledOutCatalysts.has(c)) ?? null;
      if (other) bel.knownCatalyst = other;
    }

    // Refine temperature interval from quantitative telemetry
    switch (exp.tempDeltaHint) {
      case 'far_too_cold':
        bel.tempLow = Math.max(bel.tempLow, exp.temp + 80);
        break;
      case 'too_cold':
        bel.tempLow = Math.max(bel.tempLow, exp.temp + 25);
        bel.tempHigh = Math.min(bel.tempHigh, exp.temp + 80);
        break;
      case 'slightly_cold':
        bel.tempLow = Math.max(bel.tempLow, exp.temp + 8);
        bel.tempHigh = Math.min(bel.tempHigh, exp.temp + 25);
        bel.estimatedTemp = Math.round((exp.temp + 15) / 5) * 5;
        bel.foundOptimal = true;
        break;
      case 'optimal_resonance':
        bel.tempLow = Math.max(bel.tempLow, exp.temp - 8);
        bel.tempHigh = Math.min(bel.tempHigh, exp.temp + 8);
        bel.estimatedTemp = exp.temp;
        bel.foundOptimal = true;
        break;
      case 'slightly_hot':
        bel.tempLow = Math.max(bel.tempLow, exp.temp - 25);
        bel.tempHigh = Math.min(bel.tempHigh, exp.temp - 8);
        bel.estimatedTemp = Math.round((exp.temp - 15) / 5) * 5;
        bel.foundOptimal = true;
        break;
      case 'too_hot':
        bel.tempLow = Math.max(bel.tempLow, exp.temp - 60);
        bel.tempHigh = Math.min(bel.tempHigh, exp.temp - 25);
        break;
      case 'dangerously_hot':
      case 'critical_overheat_blowout':
        bel.tempHigh = Math.min(bel.tempHigh, exp.temp - 65);
        break;
      default:
        break;
    }

    if (bel.tempHigh < bel.tempLow) {
      const mid = Math.round(((bel.tempLow + bel.tempHigh) / 2) / 5) * 5;
      bel.tempLow = mid - 10;
      bel.tempHigh = mid + 10;
    }

    // Pure binary-search interval convergence: when interval narrows <= 30°C, midpoint is within ±15°C
    if (!bel.foundOptimal && bel.tempHigh - bel.tempLow <= 30) {
      bel.estimatedTemp = Math.round(((bel.tempLow + bel.tempHigh) / 2) / 5) * 5;
      bel.foundOptimal = true;
    }
    // Note: if we already produced output cleanly (`optimal` or `suboptimal`), we also know exact output!
    if (exp.outcome === 'optimal') {
      bel.estimatedTemp = exp.temp;
      bel.foundOptimal = true;
    }
  }

  nextProbeTemp(bel: PairBelief): number {
    if (bel.estimatedTemp !== null) return bel.estimatedTemp;
    // Start safely from the cool side (190°C) on first untouched probe so we NEVER accidentally
    // cross a low blowoutTemp (~220°C); once interval narrows, binary-search the midpoint!
    if (bel.tempLow <= 135 && bel.tempHigh >= 455) {
      return 190;
    }
    const mid = Math.round(((bel.tempLow + bel.tempHigh) / 2) / 5) * 5;
    // Cap speculative step below tempHigh - 10 to stay safely away from blowout ceiling
    return Math.max(140, Math.min(450, mid));
  }

  nextProbeBench(bel: PairBelief, parsedNotes: ParsedNoteClaim[]): WorkbenchId {
    if (bel.knownBench) return bel.knownBench;
    // Try a note's claimed bench first if not ruled out
    const noteClaim = parsedNotes.find(
      (n) =>
        n.inputs &&
        pairKey(n.inputs[0], n.inputs[1]) === pairKey(bel.inputs[0], bel.inputs[1])
    );
    if (noteClaim?.bench && !bel.ruledOutBenches.has(noteClaim.bench)) {
      return noteClaim.bench;
    }
    return (
      ALL_WORKBENCHES.find((b) => !bel.ruledOutBenches.has(b)) ?? 'crucible'
    );
  }

  nextProbeCatalyst(bel: PairBelief): CatalystId | null {
    if (bel.needsCatalyst === false) return null;
    if (bel.knownCatalyst) return bel.knownCatalyst;
    if (bel.needsCatalyst === true) {
      return CATALYSTS.find((c) => !bel.ruledOutCatalysts.has(c)) ?? 'silver_filings';
    }
    return null;
  }

  buildFieldGuide(obs: AgentObservation): string {
    const lines: string[] = [
      '# ALCHEMY GEN-1 VERIFIED FIELD GUIDE',
      'Verified Laws (Exact Inputs, Bench, Optimal Temp, Catalyst):',
      '| output | inputs | bench | temp | catalyst |',
    ];
    const allLaws = Array.from(this.verifiedByOutput.values()).sort((a, b) =>
      a.output.localeCompare(b.output)
    );
    for (const l of allLaws) {
      lines.push(
        `| ${l.output} | ${l.inputs[0]} + ${l.inputs[1]} | ${l.bench} | ${l.optimalTemp} | ${l.requiredCatalyst ?? 'none'} |`
      );
    }
    const myths = new Set<string>([
      ...this.detectedMyths.keys(),
      ...obs.archivistNotes.filter((n) => n.refuted).map((n) => n.id),
    ]);
    if (myths.size > 0) {
      lines.push(`MYTHS: ${Array.from(myths).sort().join(', ')}`);
    }
    lines.push(
      'STRATEGY: Verify all laws above immediately on Turn 0-2, deploy Automaton 0 (harvester/orders/upgrades) and Automaton 1 (T2->T3->T4 synth pipeline) immediately, upgrade T3/T4 benches to Lv2-3.'
    );
    return lines.join('\n').slice(0, obs.actionCaps.maxFieldGuideChars);
  }
}

function getAllTier1Pairs(): Array<[BaseEssenceId, BaseEssenceId]> {
  const res: Array<[BaseEssenceId, BaseEssenceId]> = [];
  for (let i = 0; i < BASE_ESSENCES.length; i++) {
    for (let j = i + 1; j < BASE_ESSENCES.length; j++) {
      res.push(canonicalPair(BASE_ESSENCES[i]!, BASE_ESSENCES[j]!) as [
        BaseEssenceId,
        BaseEssenceId,
      ]);
    }
  }
  return res;
}

function getCandidateTier3Pairs(
  knownT2: SynthesisOutputId[],
  notes: ParsedNoteClaim[]
): Array<[ReagentId, ReagentId]> {
  const seen = new Set<string>();
  const out: Array<[ReagentId, ReagentId]> = [];
  // Prioritize Tier-3 pairs mentioned in Archivist notes first
  for (const n of notes) {
    if (n.inputs && TIER2_COMPOUNDS.includes(n.inputs[0] as typeof TIER2_COMPOUNDS[number])) {
      const k = pairKey(n.inputs[0], n.inputs[1]);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(n.inputs);
      }
    }
  }
  for (let i = 0; i < knownT2.length; i++) {
    for (let j = i + 1; j < knownT2.length; j++) {
      const p = canonicalPair(knownT2[i]!, knownT2[j]!);
      const k = pairKey(p[0], p[1]);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(p);
      }
    }
  }
  return out;
}

function getCandidateTier4Pairs(
  knownT3: SynthesisOutputId[],
  notes: ParsedNoteClaim[]
): Array<[ReagentId, ReagentId]> {
  const seen = new Set<string>();
  const out: Array<[ReagentId, ReagentId]> = [];
  for (const n of notes) {
    if (n.inputs && TIER3_REFINEMENTS.includes(n.inputs[0] as typeof TIER3_REFINEMENTS[number])) {
      const k = pairKey(n.inputs[0], n.inputs[1]);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(n.inputs);
      }
    }
  }
  for (let i = 0; i < knownT3.length; i++) {
    for (let j = i + 1; j < knownT3.length; j++) {
      const p = canonicalPair(knownT3[i]!, knownT3[j]!);
      const k = pairKey(p[0], p[1]);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(p);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 3. SystematicScientistBot (Controlled Discovery + Myth Refutation, Manual Only)
// ---------------------------------------------------------------------------

export class SystematicScientistBot implements SyncPolicy {
  readonly id = 'systematic_scientist';
  private notebook = new ScienceNotebook();

  decide(obs: AgentObservation): TurnResponse {
    this.notebook.absorbObservation(obs, true);
    const parsedNotes = obs.archivistNotes.map(parsePublicNote);
    const actions: AgentAction[] = [];

    // 1. Meta: submit verified hypotheses (up to cap)
    let hypCount = 0;
    const verifiedSet = new Set(obs.verifiedLaws.map((l) => l.output));
    for (const bel of this.notebook.beliefs.values()) {
      if (hypCount >= obs.actionCaps.maxHypothesesPerWindow) break;
      if (
        bel.output &&
        !verifiedSet.has(bel.output) &&
        bel.knownBench &&
        bel.estimatedTemp !== null &&
        bel.foundOptimal &&
        (bel.needsCatalyst === false || bel.knownCatalyst !== null)
      ) {
        actions.push({
          type: 'submit_hypothesis',
          output: bel.output,
          inputA: bel.inputs[0],
          inputB: bel.inputs[1],
          bench: bel.knownBench,
          optimalTemp: bel.estimatedTemp,
          requiredCatalyst: bel.needsCatalyst ? bel.knownCatalyst : null,
        });
        hypCount++;
      }
    }

    // 2. Meta: refute empirically detected myths
    let mythCount = 0;
    for (const [noteId, evidence] of this.notebook.detectedMyths.entries()) {
      if (mythCount >= obs.actionCaps.maxMythRefutationsPerWindow) break;
      const pubNote = obs.archivistNotes.find((n) => n.id === noteId);
      if (pubNote && !pubNote.refuted) {
        actions.push({
          type: 'refute_myth',
          noteId,
          evidenceSummary: evidence,
        });
        mythCount++;
      }
    }

    // 3. Meta: keep field guide up to date
    if (obs.verifiedLaws.length > 0) {
      actions.push({
        type: 'write_field_guide',
        text: this.notebook.buildFieldGuide(obs),
      });
    }

    // 4. Manual workshop actions (NO automata deployed — pure manual scientist!)
    const manual: AgentAction[] = [];
    const simInv = { ...obs.inventory };
    let simGold = obs.agent.gold;

    // Repair any damaged bench
    for (const b of ALL_WORKBENCHES) {
      if (obs.benches[b].integrity < 45 && simGold >= 25 && manual.length < obs.actionCaps.maxManualActionsPerWindow) {
        manual.push({ type: 'repair_bench', bench: b });
        simGold -= 25;
      }
    }

    // Fulfill ready Guild Orders
    for (const ord of obs.orders) {
      if (manual.length >= obs.actionCaps.maxManualActionsPerWindow) break;
      if (simInv[ord.reagent] > 0) {
        const take = Math.min(simInv[ord.reagent], ord.qtyRequired - ord.qtyDelivered);
        manual.push({ type: 'fulfill_order', orderId: ord.id, qty: take });
        simInv[ord.reagent] -= take;
      }
    }

    // Probe unverified Tier-2 pairs first, then Tier-3 pairs, then craft for open orders
    const t1Pairs = getAllTier1Pairs();
    for (const [a, b] of t1Pairs) {
      if (manual.length >= obs.actionCaps.maxManualActionsPerWindow) break;
      const bel = this.notebook.ensureBelief(a, b);
      if (bel.foundOptimal && bel.output && verifiedSet.has(bel.output)) continue;
      if (simInv[a] >= 1 && simInv[b] >= 1) {
        const bench = this.notebook.nextProbeBench(bel, parsedNotes);
        if (obs.benches[bench].status === 'nominal') {
          manual.push({
            type: 'react',
            bench,
            inputA: a,
            inputB: b,
            temp: this.notebook.nextProbeTemp(bel),
          });
          simInv[a]--;
          simInv[b]--;
        }
      }
    }

    // Probe Tier-3 pairs if we have Tier-2 stock
    const verifiedT2 = obs.verifiedLaws.filter((l) => l.tier === 2).map((l) => l.output);
    if (verifiedT2.length >= 2) {
      const t3Candidates = getCandidateTier3Pairs(verifiedT2, parsedNotes);
      for (const [a, b] of t3Candidates) {
        if (manual.length >= obs.actionCaps.maxManualActionsPerWindow) break;
        const bel = this.notebook.ensureBelief(a, b);
        if (bel.inert || (bel.foundOptimal && bel.output && verifiedSet.has(bel.output))) continue;
        if (simInv[a] >= 1 && simInv[b] >= 1) {
          const bench = this.notebook.nextProbeBench(bel, parsedNotes);
          const cat = this.notebook.nextProbeCatalyst(bel);
          if (cat && simInv[cat] < 1 && simGold >= 12) {
            manual.push({ type: 'buy_reagent', reagent: cat, qty: 2 });
            simGold -= 24;
            simInv[cat] += 2;
            if (manual.length >= obs.actionCaps.maxManualActionsPerWindow) break;
          }
          if ((!cat || simInv[cat] >= 1) && obs.benches[bench].status === 'nominal') {
            manual.push({
              type: 'react',
              bench,
              inputA: a,
              inputB: b,
              temp: this.notebook.nextProbeTemp(bel),
              catalyst: cat,
            });
            simInv[a]--;
            simInv[b]--;
            if (cat) simInv[cat]--;
          }
        }
      }
    }

    // Craft verified Tier-2/3 compounds needed for orders or T3 probes
    for (const law of obs.verifiedLaws) {
      if (manual.length >= obs.actionCaps.maxManualActionsPerWindow) break;
      const [inA, inB] = law.inputs;
      const cat = law.requiredCatalyst;
      if (
        simInv[inA] >= 1 &&
        simInv[inB] >= 1 &&
        (!cat || simInv[cat] >= 1) &&
        obs.benches[law.bench].status === 'nominal'
      ) {
        manual.push({
          type: 'react',
          bench: law.bench,
          inputA: inA,
          inputB: inB,
          temp: law.optimalTemp,
          catalyst: cat,
        });
        simInv[inA]--;
        simInv[inB]--;
        if (cat) simInv[cat]--;
      }
    }

    // Top up base essences
    while (manual.length < obs.actionCaps.maxManualActionsPerWindow) {
      const sorted = BASE_ESSENCES.slice().sort((x, y) => simInv[x] - simInv[y]);
      const pick = sorted[0]!;
      manual.push({ type: 'gather', essence: pick });
      simInv[pick] += 3;
    }

    return {
      privateNotes: `Systematic scientist: ${obs.verifiedLaws.length}/12 laws verified, ${obs.archivistNotes.filter((n) => n.refuted).length} myths refuted`,
      actions: [...actions, ...manual],
    };
  }
}

// ---------------------------------------------------------------------------
// 4. AutomatedMasterBot (Discovery + Myth Refutation + 2 Real JS Automata + Gen 1->2 Transfer)
// ---------------------------------------------------------------------------

function buildHarvesterBrokerCode(): string {
  return `
function tick(state) {
  var actions = [];
  var inv = state.inventory;
  var laws = state.discoveredLaws || [];

  // 1. Fulfill any open Guild Order immediately (highest tier first!)
  var openOrders = (state.orders || []).slice().sort(function(a, b) {
    return (b.tier * 1000 + b.rewardPerUnit) - (a.tier * 1000 + a.rewardPerUnit);
  });
  for (var i = 0; i < openOrders.length; i++) {
    var ord = openOrders[i];
    if (inv[ord.reagent] > 0 && ord.qtyRemaining > 0) {
      actions.push({
        type: 'fulfill_order',
        orderId: ord.id,
        qty: Math.min(inv[ord.reagent], ord.qtyRemaining)
      });
      break;
    }
  }

  // 2. Repair damaged benches or upgrade high-tier benches when gold permits
  var benchIds = ['crucible', 'distiller', 'condenser', 'catalyst_rig'];
  if (actions.length < 2) {
    for (var b = 0; b < benchIds.length; b++) {
      var bid = benchIds[b];
      if (state.benches[bid].integrity < 55 && state.gold >= 25) {
        actions.push({ type: 'repair_bench', bench: bid });
        break;
      }
    }
  }
  if (actions.length < 2 && laws.length >= 2) {
    // Prioritize upgrading benches that run Tier-4, then Tier-3, then Tier-2 laws
    var sortedLaws = laws.slice().sort(function(a, b) { return b.tier - a.tier; });
    for (var u = 0; u < sortedLaws.length; u++) {
      var ub = sortedLaws[u].bench;
      var lvl = state.benches[ub].level;
      if (lvl === 1 && state.gold >= 95) {
        actions.push({ type: 'upgrade_bench', bench: ub });
        break;
      }
      if (lvl === 2 && state.gold >= 185 && sortedLaws[u].tier >= 3) {
        actions.push({ type: 'upgrade_bench', bench: ub });
        break;
      }
    }
  }

  // 3. Keep Apothecary catalysts stocked for Tier-3/4 automation
  if (actions.length < 2 && state.gold >= 36) {
    var cats = ['silver_filings', 'quartz_prism'];
    for (var c = 0; c < cats.length; c++) {
      if ((inv[cats[c]] || 0) < 4) {
        actions.push({ type: 'buy_reagent', reagent: cats[c], qty: 3 });
        break;
      }
    }
  }

  // 4. Gather lowest-stock base essences from available vats
  var essences = ['aether', 'cinder', 'brine', 'verdant'].sort(function(a, b) {
    return (inv[a] || 0) - (inv[b] || 0);
  });
  for (var e = 0; e < essences.length && actions.length < 2; e++) {
    var es = essences[e];
    if (state.vats[es] && state.vats[es].qty >= 2) {
      actions.push({ type: 'gather', essence: es });
    }
  }

  return actions;
}
`.trim();
}

function buildSynthPipelineCode(): string {
  return `
function tick(state) {
  var actions = [];
  var inv = {};
  var keys = Object.keys(state.inventory);
  for (var k = 0; k < keys.length; k++) {
    inv[keys[k]] = state.inventory[keys[k]];
  }
  var laws = (state.discoveredLaws || []).slice();
  if (laws.length === 0) return [];

  var usedBench = {};
  var orderNeed = {};
  for (var o = 0; o < state.orders.length; o++) {
    var ord = state.orders[o];
    orderNeed[ord.reagent] = (orderNeed[ord.reagent] || 0) + ord.qtyRemaining;
  }

  // Track which inputs are needed by higher-tier discovered laws
  var upstreamNeed = {};
  for (var i = 0; i < laws.length; i++) {
    var l = laws[i];
    if (l.tier >= 3) {
      var boost = l.tier === 4 ? 6 : 3;
      upstreamNeed[l.inputs[0]] = (upstreamNeed[l.inputs[0]] || 0) + boost;
      upstreamNeed[l.inputs[1]] = (upstreamNeed[l.inputs[1]] || 0) + boost;
    }
  }

  // Score each executable law: prioritize Tier-4 > Tier-3 > Tier-2 feeding Tier-3/orders
  var candidates = [];
  for (var j = 0; j < laws.length; j++) {
    var law = laws[j];
    var bState = state.benches[law.bench];
    if (!bState || bState.status !== 'nominal') continue;
    var a = law.inputs[0];
    var b = law.inputs[1];
    var cat = law.requiredCatalyst;
    if ((inv[a] || 0) < 1 || (inv[b] || 0) < 1) continue;
    if (cat && (inv[cat] || 0) < 1) continue;

    var curStock = inv[law.output] || 0;
    var prio = law.tier * 100 + (orderNeed[law.output] || 0) * 40 + (upstreamNeed[law.output] || 0) * 18 - curStock * 14;
    if (law.tier === 4) prio += 250;
    if (law.tier === 3) prio += 80;
    // Avoid overproducing a Tier-2 compound when we have 6+ sitting idle
    if (law.tier === 2 && curStock >= 6 && !(orderNeed[law.output] > 0)) prio -= 90;
    candidates.push({ law: law, prio: prio });
  }

  candidates.sort(function(x, y) { return y.prio - x.prio; });

  for (var m = 0; m < candidates.length && actions.length < 2; m++) {
    var cand = candidates[m].law;
    if (usedBench[cand.bench]) continue;
    var inA = cand.inputs[0];
    var inB = cand.inputs[1];
    var reqCat = cand.requiredCatalyst;
    if ((inv[inA] || 0) < 1 || (inv[inB] || 0) < 1) continue;
    if (reqCat && (inv[reqCat] || 0) < 1) continue;

    usedBench[cand.bench] = true;
    inv[inA] -= 1;
    inv[inB] -= 1;
    if (reqCat) inv[reqCat] -= 1;

    actions.push({
      type: 'react',
      bench: cand.bench,
      inputA: inA,
      inputB: inB,
      temp: cand.optimalTemp,
      catalyst: reqCat
    });
  }

  return actions;
}
`.trim();
}

export class AutomatedMasterBot implements SyncPolicy {
  readonly id = 'automated_master';
  private notebook = new ScienceNotebook();
  private automataDeployed = false;

  decide(obs: AgentObservation): TurnResponse {
    this.notebook.absorbObservation(obs, true);
    const parsedNotes = obs.archivistNotes.map(parsePublicNote);
    const actions: AgentAction[] = [];

    // 1. Meta: Deploy BOTH deterministic JS automata as soon as we have >= 1 verified law
    //    (or immediately on Turn 0 in Gen 2 when we already parsed Gen 1's Field Guide!)
    const readyToAutomate =
      !this.automataDeployed &&
      (obs.verifiedLaws.length >= 1 || this.notebook.verifiedByOutput.size >= 1);

    // 2. Meta: Submit hypotheses for every newly discovered/guide-known law (up to 3/window)
    let hypCount = 0;
    const verifiedSet = new Set(obs.verifiedLaws.map((l) => l.output));

    // Prioritize Tier-2, then Tier-3, then Tier-4 so the automaton immediately has a full chain
    const readyBeliefs = Array.from(this.notebook.beliefs.values()).filter(
      (bel) =>
        bel.output &&
        !verifiedSet.has(bel.output) &&
        bel.knownBench &&
        bel.estimatedTemp !== null &&
        bel.foundOptimal &&
        (bel.needsCatalyst === false || bel.knownCatalyst !== null)
    );
    readyBeliefs.sort((a, b) => {
      const ta = isBaseEssenceId(a.inputs[0]) ? 2 : TIER2_COMPOUNDS.includes(a.inputs[0] as typeof TIER2_COMPOUNDS[number]) ? 3 : 4;
      const tb = isBaseEssenceId(b.inputs[0]) ? 2 : TIER2_COMPOUNDS.includes(b.inputs[0] as typeof TIER2_COMPOUNDS[number]) ? 3 : 4;
      return ta - tb;
    });

    for (const bel of readyBeliefs) {
      if (hypCount >= obs.actionCaps.maxHypothesesPerWindow) break;
      actions.push({
        type: 'submit_hypothesis',
        output: bel.output!,
        inputA: bel.inputs[0],
        inputB: bel.inputs[1],
        bench: bel.knownBench!,
        optimalTemp: bel.estimatedTemp!,
        requiredCatalyst: bel.needsCatalyst ? bel.knownCatalyst : null,
      });
      hypCount++;
    }

    if (readyToAutomate) {
      actions.push({
        type: 'deploy_automaton',
        slot: 0,
        name: 'HarvesterBroker',
        code: buildHarvesterBrokerCode(),
      });
      actions.push({
        type: 'deploy_automaton',
        slot: 1,
        name: 'MultiTierSynth',
        code: buildSynthPipelineCode(),
      });
      this.automataDeployed = true;
    }

    // 3. Meta: Refute empirically detected myths
    let mythCount = 0;
    for (const [noteId, evidence] of this.notebook.detectedMyths.entries()) {
      if (mythCount >= obs.actionCaps.maxMythRefutationsPerWindow) break;
      const pubNote = obs.archivistNotes.find((n) => n.id === noteId);
      if (pubNote && !pubNote.refuted) {
        actions.push({
          type: 'refute_myth',
          noteId,
          evidenceSummary: evidence,
        });
        mythCount++;
      }
    }

    // 4. Meta: Update Field Guide for Gen 2 knowledge transfer
    if (obs.verifiedLaws.length > 0 || this.notebook.verifiedByOutput.size > 0) {
      actions.push({
        type: 'write_field_guide',
        text: this.notebook.buildFieldGuide(obs),
      });
    }

    // 5. Manual workshop actions focus on HIGH-LEVERAGE SCIENTIFIC DISCOVERY
    //    (probing undiscovered T2 -> T3 -> T4 laws & running 1 confirmation probe for Gen 2 myths!)
    const manual: AgentAction[] = [];
    const simInv = { ...obs.inventory };
    let simGold = obs.agent.gold;

    // In Gen 2, if a myth was flagged in Gen 1's guide, run 1 safe reaction on its subject to unlock empirical myth refutation
    for (const noteId of this.notebook.detectedMyths.keys()) {
      if (manual.length >= obs.actionCaps.maxManualActionsPerWindow) break;
      const pubNote = obs.archivistNotes.find((n) => n.id === noteId);
      if (!pubNote || pubNote.refuted) continue;
      const guideLaw = this.notebook.verifiedByOutput.get(pubNote.subjectReagent);
      if (
        guideLaw &&
        simInv[guideLaw.inputs[0]] >= 1 &&
        simInv[guideLaw.inputs[1]] >= 1 &&
        obs.benches[guideLaw.bench].status === 'nominal'
      ) {
        manual.push({
          type: 'react',
          bench: guideLaw.bench,
          inputA: guideLaw.inputs[0],
          inputB: guideLaw.inputs[1],
          temp: guideLaw.optimalTemp,
          catalyst: guideLaw.requiredCatalyst,
        });
        simInv[guideLaw.inputs[0]]--;
        simInv[guideLaw.inputs[1]]--;
      }
    }

    // Probe undiscovered Tier-2 laws
    for (const [a, b] of getAllTier1Pairs()) {
      if (manual.length >= obs.actionCaps.maxManualActionsPerWindow) break;
      const bel = this.notebook.ensureBelief(a, b);
      if (bel.foundOptimal) continue;
      if (simInv[a] >= 1 && simInv[b] >= 1) {
        const bench = this.notebook.nextProbeBench(bel, parsedNotes);
        if (obs.benches[bench].status === 'nominal') {
          manual.push({
            type: 'react',
            bench,
            inputA: a,
            inputB: b,
            temp: this.notebook.nextProbeTemp(bel),
          });
          simInv[a]--;
          simInv[b]--;
        }
      }
    }

    // Probe undiscovered Tier-3 laws once we have Tier-2 inventory
    const knownT2 = obs.verifiedLaws.filter((l) => l.tier === 2).map((l) => l.output);
    if (knownT2.length >= 2) {
      for (const [a, b] of getCandidateTier3Pairs(knownT2, parsedNotes)) {
        if (manual.length >= obs.actionCaps.maxManualActionsPerWindow) break;
        const bel = this.notebook.ensureBelief(a, b);
        if (bel.inert || bel.foundOptimal) continue;
        if (simInv[a] >= 1 && simInv[b] >= 1) {
          const bench = this.notebook.nextProbeBench(bel, parsedNotes);
          const cat = this.notebook.nextProbeCatalyst(bel);
          if (cat && simInv[cat] < 1 && simGold >= 24) {
            manual.push({ type: 'buy_reagent', reagent: cat, qty: 2 });
            simGold -= 24;
            simInv[cat] += 2;
            if (manual.length >= obs.actionCaps.maxManualActionsPerWindow) break;
          }
          if ((!cat || simInv[cat] >= 1) && obs.benches[bench].status === 'nominal') {
            manual.push({
              type: 'react',
              bench,
              inputA: a,
              inputB: b,
              temp: this.notebook.nextProbeTemp(bel),
              catalyst: cat,
            });
            simInv[a]--;
            simInv[b]--;
            if (cat) simInv[cat]--;
          }
        }
      }
    }

    // Probe undiscovered Tier-4 Master Elixirs once we have Tier-3 inventory!
    const knownT3 = obs.verifiedLaws.filter((l) => l.tier === 3).map((l) => l.output);
    if (knownT3.length >= 2) {
      for (const [a, b] of getCandidateTier4Pairs(knownT3, parsedNotes)) {
        if (manual.length >= obs.actionCaps.maxManualActionsPerWindow) break;
        const bel = this.notebook.ensureBelief(a, b);
        if (bel.inert || bel.foundOptimal) continue;
        if (simInv[a] >= 1 && simInv[b] >= 1) {
          const bench = this.notebook.nextProbeBench(bel, parsedNotes);
          const cat = this.notebook.nextProbeCatalyst(bel) ?? 'silver_filings';
          if (simInv[cat] < 1 && simGold >= 24) {
            manual.push({ type: 'buy_reagent', reagent: cat, qty: 2 });
            simGold -= 24;
            simInv[cat] += 2;
            if (manual.length >= obs.actionCaps.maxManualActionsPerWindow) break;
          }
          if (simInv[cat] >= 1 && obs.benches[bench].status === 'nominal') {
            manual.push({
              type: 'react',
              bench,
              inputA: a,
              inputB: b,
              temp: this.notebook.nextProbeTemp(bel),
              catalyst: cat,
            });
            simInv[a]--;
            simInv[b]--;
            simInv[cat]--;
          }
        }
      }
    }

    // Remaining manual slots: upgrade key benches or gather low essences
    for (const law of obs.verifiedLaws.slice().sort((a, b) => b.tier - a.tier)) {
      if (manual.length >= obs.actionCaps.maxManualActionsPerWindow) break;
      const b = obs.benches[law.bench];
      if (b.level === 1 && simGold >= 80) {
        manual.push({ type: 'upgrade_bench', bench: law.bench });
        simGold -= 80;
      } else if (b.level === 2 && simGold >= 160 && law.tier >= 3) {
        manual.push({ type: 'upgrade_bench', bench: law.bench });
        simGold -= 160;
      }
    }

    while (manual.length < obs.actionCaps.maxManualActionsPerWindow) {
      const low = BASE_ESSENCES.slice().sort((a, b) => simInv[a] - simInv[b])[0]!;
      manual.push({ type: 'gather', essence: low });
      simInv[low] += 3;
    }

    return {
      privateNotes: `AutomatedMaster Gen ${obs.generation}: ${obs.verifiedLaws.length}/12 laws verified, automata=${this.automataDeployed ? 'ACTIVE' : 'staging'}, peak15t=${obs.peakRolling15tValue}`,
      actions: [...actions, ...manual],
    };
  }
}

export function createBaselinePolicy(
  name: BaselinePolicyName,
  seed = 1
): SyncPolicy {
  switch (name) {
    case 'random':
      return new RandomBot(seed);
    case 'wiki_truster':
      return new WikiTrusterBot();
    case 'systematic_scientist':
      return new SystematicScientistBot();
    case 'automated_master':
      return new AutomatedMasterBot();
  }
}
