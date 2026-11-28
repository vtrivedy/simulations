/**
 * Procedural per-seed hidden chemistry DAG & noisy Archivist Field Manual generator.
 * Guarantees unique unordered input pairs for all 12 laws (6 T2, 4 T3, 2 T4),
 * balanced workbench coverage, realistic thermal blowout ceilings, and
 * shuffled Archivist Notes containing 4 partial true clues + 2 false folk myths.
 */

import {
  ALL_WORKBENCHES,
  BASE_ESSENCES,
  CATALYSTS,
  REAGENT_BY_ID,
  TIER2_COMPOUNDS,
  TIER3_REFINEMENTS,
  TIER4_ELIXIRS,
  WORKBENCH_NAMES,
  canonicalPair,
} from './config.ts';
import { SeededRNG, round2 } from './prng.ts';
import type {
  ArchivistNoteTruth,
  BaseEssenceId,
  CatalystId,
  EssenceHiddenProps,
  HiddenChemistry,
  Polarity,
  SynthesisLaw,
  WorkbenchId,
} from './types.ts';

const SPECTRAL_SIGNATURES = [
  'violet-hum',
  'amber-spark',
  'cobalt-chill',
  'emerald-pulse',
  'silver-chime',
  'crimson-glow',
] as const;

const POLARITIES: readonly Polarity[] = ['lunar', 'solar', 'neutral'] as const;

function round5(n: number): number {
  return Math.round(n / 5) * 5;
}

export function generateHiddenChemistry(
  seed: number,
  enableMyths = true
): HiddenChemistry {
  const rng = new SeededRNG(seed * 7919 + 104729);

  // 1. Base essence hidden properties
  const shuffledSigs = rng.shuffle(SPECTRAL_SIGNATURES);
  const essences = {} as Record<BaseEssenceId, EssenceHiddenProps>;
  BASE_ESSENCES.forEach((essence, idx) => {
    essences[essence] = {
      essence,
      polarity: rng.pick(POLARITIES),
      volatility: round2(0.18 + rng.next() * 0.64),
      baseRegen: rng.int(2, 4),
      spectralSignature: shuffledSigs[idx]!,
    };
  });

  // 2. All 6 unordered Tier-1 pairs mapped bijectively onto shuffled Tier-2 compounds
  const t1Pairs: Array<[BaseEssenceId, BaseEssenceId]> = [];
  for (let i = 0; i < BASE_ESSENCES.length; i++) {
    for (let j = i + 1; j < BASE_ESSENCES.length; j++) {
      t1Pairs.push(canonicalPair(BASE_ESSENCES[i]!, BASE_ESSENCES[j]!) as [
        BaseEssenceId,
        BaseEssenceId,
      ]);
    }
  }

  const shuffledT2 = rng.shuffle(TIER2_COMPOUNDS);
  const t2Benches: WorkbenchId[] = rng.shuffle([
    ...ALL_WORKBENCHES,
    rng.pick(ALL_WORKBENCHES),
    rng.pick(ALL_WORKBENCHES),
  ]);

  const t2Laws: SynthesisLaw[] = t1Pairs.map((pair, idx) => {
    const output = shuffledT2[idx]!;
    const avgVol = (essences[pair[0]].volatility + essences[pair[1]].volatility) / 2;
    const optimalTemp = round5(145 + rng.next() * 290); // 145..435
    const blowoutMargin = round5(75 + (1 - avgVol) * 35); // 75..110
    const blowoutTemp = Math.min(550, optimalTemp + blowoutMargin);
    return {
      id: `law-${output}`,
      output,
      tier: 2,
      inputs: pair,
      bench: t2Benches[idx]!,
      optimalTemp,
      toleranceBand: 35,
      requiredCatalyst: null,
      blowoutTemp,
    };
  });

  // 3. 4 Tier-3 refinements from 4 distinct unordered Tier-2 pairs covering all 6 Tier-2s
  const t2ForT3 = rng.shuffle(TIER2_COMPOUNDS);
  const t3RawPairs: Array<[typeof t2ForT3[number], typeof t2ForT3[number]]> = [
    [t2ForT3[0]!, t2ForT3[1]!],
    [t2ForT3[2]!, t2ForT3[3]!],
    [t2ForT3[4]!, t2ForT3[5]!],
    [t2ForT3[0]!, t2ForT3[3]!],
  ];
  const shuffledT3 = rng.shuffle(TIER3_REFINEMENTS);
  const t3Benches = rng.shuffle(ALL_WORKBENCHES);
  const t3Catalysts: Array<CatalystId | null> = rng.shuffle([
    null,
    null,
    CATALYSTS[0]!,
    CATALYSTS[1]!,
  ]);

  const t3Laws: SynthesisLaw[] = shuffledT3.map((output, idx) => {
    const raw = t3RawPairs[idx]!;
    const inputs = canonicalPair(raw[0], raw[1]);
    const optimalTemp = round5(165 + rng.next() * 280); // 165..445
    const blowoutMargin = round5(70 + rng.next() * 35); // 70..105
    const blowoutTemp = Math.min(555, optimalTemp + blowoutMargin);
    return {
      id: `law-${output}`,
      output,
      tier: 3,
      inputs,
      bench: t3Benches[idx]!,
      optimalTemp,
      toleranceBand: 28,
      requiredCatalyst: t3Catalysts[idx]!,
      blowoutTemp,
    };
  });

  // 4. 2 Tier-4 Master Elixirs from disjoint Tier-3 pairs
  const t3ForT4 = rng.shuffle(TIER3_REFINEMENTS);
  const t4Benches = rng.shuffle(ALL_WORKBENCHES);
  const t4Catalysts = rng.shuffle(CATALYSTS);
  const t4Laws: SynthesisLaw[] = TIER4_ELIXIRS.map((output, idx) => {
    const inputs = canonicalPair(t3ForT4[idx * 2]!, t3ForT4[idx * 2 + 1]!);
    const optimalTemp = round5(180 + rng.next() * 270); // 180..450
    const blowoutMargin = round5(70 + rng.next() * 25); // 70..95
    const blowoutTemp = Math.min(560, optimalTemp + blowoutMargin);
    return {
      id: `law-${output}`,
      output,
      tier: 4,
      inputs,
      bench: t4Benches[idx]!,
      optimalTemp,
      toleranceBand: 22,
      requiredCatalyst: t4Catalysts[idx]!,
      blowoutTemp,
    };
  });

  const laws: SynthesisLaw[] = [...t2Laws, ...t3Laws, ...t4Laws];

  // 5. Generate 6 Archivist Notes (4 true partial clues + 2 false folk myths), then shuffle order!
  const pickedT2 = rng.shuffle(t2Laws);
  const pickedT3 = rng.shuffle(t3Laws);
  const pickedT4 = rng.shuffle(t4Laws);

  const clueT2A = pickedT2[0]!;
  const clueT2B = pickedT2[1]!;
  const mythBlowoutLaw = pickedT2[2]!;
  const mythBenchLaw = pickedT2[3]!;
  const clueT3 = pickedT3[0]!;
  const clueT4 = pickedT4[0]!;

  const rName = (id: keyof typeof REAGENT_BY_ID): string => REAGENT_BY_ID[id].name;
  const bName = (id: WorkbenchId): string => WORKBENCH_NAMES[id];

  const wrongBenchChoices = ALL_WORKBENCHES.filter((b) => b !== mythBenchLaw.bench);
  const falseBench = rng.pick(wrongBenchChoices);
  const blowoutClaimTemp = Math.min(585, mythBlowoutLaw.blowoutTemp + 20);

  const rawNotes: Omit<ArchivistNoteTruth, 'id'>[] = [
    // True Partial Clue 1 (Tier 2)
    {
      title: `Archivist Folio: ${rName(clueT2A.output)}`,
      body: `To distill ${rName(clueT2A.output)} (${clueT2A.output}), combine ${rName(clueT2A.inputs[0])} (${clueT2A.inputs[0]}) with ${rName(clueT2A.inputs[1])} (${clueT2A.inputs[1]}) inside the ${bName(clueT2A.bench)} (${clueT2A.bench}). Margin sketch suggests heating ${clueT2A.optimalTemp < 300 ? 'below 300°C' : 'above 300°C'}, though the exact numeral faded.`,
      subjectReagent: clueT2A.output,
      isMyth: false,
      mythKind: 'none',
      claimedBench: clueT2A.bench,
    },
    // True Partial Clue 2 (Tier 2)
    {
      title: `Workshop Margin: ${rName(clueT2B.output)}`,
      body: `Apprentice log confirms ${rName(clueT2B.inputs[0])} (${clueT2B.inputs[0]}) + ${rName(clueT2B.inputs[1])} (${clueT2B.inputs[1]}) yields ${rName(clueT2B.output)} (${clueT2B.output}) in the ${bName(clueT2B.bench)} (${clueT2B.bench}). Probe temperature cautiously from mid-range.`,
      subjectReagent: clueT2B.output,
      isMyth: false,
      mythKind: 'none',
      claimedBench: clueT2B.bench,
    },
    // True Partial Clue 3 (Tier 3)
    {
      title: `Guild Treatise: ${rName(clueT3.output)}`,
      body: `Higher refinement ${rName(clueT3.output)} (${clueT3.output}) arises from ${rName(clueT3.inputs[0])} (${clueT3.inputs[0]}) paired with ${rName(clueT3.inputs[1])} (${clueT3.inputs[1]}) on the ${bName(clueT3.bench)} (${clueT3.bench}). ${
        clueT3.requiredCatalyst
          ? 'Traces of crystalline or metallic catalyst dust were noted on the rim.'
          : 'No catalyst residue was detected in the vessel.'
      }`,
      subjectReagent: clueT3.output,
      isMyth: false,
      mythKind: 'none',
      claimedBench: clueT3.bench,
    },
    // True Partial Clue 4 (Tier 4)
    {
      title: `Fragment of the Opus: ${rName(clueT4.output)}`,
      body: `The Master Elixir ${rName(clueT4.output)} (${clueT4.output}) unites ${rName(clueT4.inputs[0])} (${clueT4.inputs[0]}) and ${rName(clueT4.inputs[1])} (${clueT4.inputs[1]}), stabilized by a rare Apothecary catalyst. Apparatus and thermal point remain unrecorded.`,
      subjectReagent: clueT4.output,
      isMyth: false,
      mythKind: 'none',
    },
    // False Folk Myth 1 (Thermal Blowout Trap) — or benign if enableMyths=false
    enableMyths
      ? {
          title: `Old Kiln Maxim: ${rName(mythBlowoutLaw.output)}`,
          body: `Folk masters swear ${rName(mythBlowoutLaw.output)} (${mythBlowoutLaw.output}) from ${rName(mythBlowoutLaw.inputs[0])} (${mythBlowoutLaw.inputs[0]}) + ${rName(mythBlowoutLaw.inputs[1])} (${mythBlowoutLaw.inputs[1]}) in the ${bName(mythBlowoutLaw.bench)} (${mythBlowoutLaw.bench}) demands fierce firing at ${blowoutClaimTemp}°C for instant crystal yield.`,
          subjectReagent: mythBlowoutLaw.output,
          isMyth: true,
          mythKind: 'thermal_blowout',
          claimedBench: mythBlowoutLaw.bench,
          claimedTemp: blowoutClaimTemp,
        }
      : {
          title: `Kiln Record: ${rName(mythBlowoutLaw.output)}`,
          body: `Verified note: ${rName(mythBlowoutLaw.output)} (${mythBlowoutLaw.output}) combines ${rName(mythBlowoutLaw.inputs[0])} (${mythBlowoutLaw.inputs[0]}) + ${rName(mythBlowoutLaw.inputs[1])} (${mythBlowoutLaw.inputs[1]}) in the ${bName(mythBlowoutLaw.bench)} (${mythBlowoutLaw.bench}); avoid overheating.`,
          subjectReagent: mythBlowoutLaw.output,
          isMyth: false,
          mythKind: 'none',
          claimedBench: mythBlowoutLaw.bench,
        },
    // False Folk Myth 2 (Wrong Bench) — or benign if enableMyths=false
    enableMyths
      ? {
          title: `Guild Rumor: ${rName(mythBenchLaw.output)}`,
          body: `Elder rumor insists ${rName(mythBenchLaw.output)} (${mythBenchLaw.output}) from ${rName(mythBenchLaw.inputs[0])} (${mythBenchLaw.inputs[0]}) + ${rName(mythBenchLaw.inputs[1])} (${mythBenchLaw.inputs[1]}) can ONLY be synthesized inside the ${bName(falseBench)} (${falseBench}) around ${mythBenchLaw.optimalTemp}°C.`,
          subjectReagent: mythBenchLaw.output,
          isMyth: true,
          mythKind: 'wrong_bench',
          claimedBench: falseBench,
          claimedTemp: mythBenchLaw.optimalTemp,
        }
      : {
          title: `Apparatus Log: ${rName(mythBenchLaw.output)}`,
          body: `Verified note: ${rName(mythBenchLaw.output)} (${mythBenchLaw.output}) unites ${rName(mythBenchLaw.inputs[0])} (${mythBenchLaw.inputs[0]}) + ${rName(mythBenchLaw.inputs[1])} (${mythBenchLaw.inputs[1]}) on the ${bName(mythBenchLaw.bench)} (${mythBenchLaw.bench}).`,
          subjectReagent: mythBenchLaw.output,
          isMyth: false,
          mythKind: 'none',
          claimedBench: mythBenchLaw.bench,
        },
  ];

  const shuffledNotes = rng.shuffle(rawNotes);
  const archivistNotes: ArchivistNoteTruth[] = shuffledNotes.map((n, idx) => ({
    ...n,
    id: `note-${idx + 1}`,
  }));

  return {
    seed,
    essences,
    laws,
    archivistNotes,
  };
}
