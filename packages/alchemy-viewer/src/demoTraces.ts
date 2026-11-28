import { DEFAULT_REAGENTS } from './renderer/theme';
import type {
  AlchemyTrace,
  ArchivistNote,
  AutomatonArmTask,
  AutomatonLogEntry,
  AutomatonScript,
  BaseEssenceId,
  BenchId,
  BenchState,
  EssenceVatState,
  GameMode,
  GuildOrder,
  HypothesisEntry,
  ReactionEvent,
  RecipeNode,
  TickFrame,
  TimelinePip,
} from './types';

interface LawSpec {
  id: string;
  tier: 2 | 3 | 4;
  inputs: [string, string];
  bench: BenchId;
  optimalTemp: number;
  blowoutTemp: number;
  catalyst?: string | null;
  discoverTick: number;
}

const DEMO_LAWS: LawSpec[] = [
  { id: 'aludel_vapor', tier: 2, inputs: ['aether', 'cinder'], bench: 'distiller', optimalTemp: 245, blowoutTemp: 350, discoverTick: 18 },
  { id: 'vitriol_oil', tier: 2, inputs: ['brine', 'verdant'], bench: 'condenser', optimalTemp: 160, blowoutTemp: 280, discoverTick: 28 },
  { id: 'azoth_slurry', tier: 2, inputs: ['aether', 'brine'], bench: 'condenser', optimalTemp: 185, blowoutTemp: 300, discoverTick: 36 },
  { id: 'quicksilver_gel', tier: 2, inputs: ['cinder', 'brine'], bench: 'crucible', optimalTemp: 315, blowoutTemp: 410, discoverTick: 48 },
  { id: 'saffron_tincture', tier: 2, inputs: ['cinder', 'verdant'], bench: 'crucible', optimalTemp: 270, blowoutTemp: 365, discoverTick: 56 },
  { id: 'obsidian_flux', tier: 2, inputs: ['aether', 'verdant'], bench: 'distiller', optimalTemp: 295, blowoutTemp: 390, discoverTick: 66 },
  { id: 'lunar_amalgam', tier: 3, inputs: ['aludel_vapor', 'azoth_slurry'], bench: 'condenser', optimalTemp: 155, blowoutTemp: 270, discoverTick: 78 },
  { id: 'crimson_ignis', tier: 3, inputs: ['quicksilver_gel', 'saffron_tincture'], bench: 'crucible', optimalTemp: 365, blowoutTemp: 445, discoverTick: 88 },
  { id: 'cerulean_ether', tier: 3, inputs: ['aludel_vapor', 'vitriol_oil'], bench: 'distiller', optimalTemp: 230, blowoutTemp: 335, discoverTick: 98 },
  { id: 'emerald_spirit', tier: 3, inputs: ['vitriol_oil', 'obsidian_flux'], bench: 'catalyst_rig', optimalTemp: 260, blowoutTemp: 360, catalyst: 'silver_filings', discoverTick: 108 },
  { id: 'philosopher_salt', tier: 4, inputs: ['lunar_amalgam', 'emerald_spirit'], bench: 'catalyst_rig', optimalTemp: 325, blowoutTemp: 415, catalyst: 'quartz_prism', discoverTick: 122 },
  { id: 'solar_quintessence', tier: 4, inputs: ['crimson_ignis', 'cerulean_ether'], bench: 'catalyst_rig', optimalTemp: 390, blowoutTemp: 465, catalyst: 'quartz_prism', discoverTick: 134 },
];

const MASTER_AUTOMATON_CODE = `// Sandboxed JS Automaton (node:vm, 15ms cap)
function step(state) {
  const acts = [];
  // 1. Repair damaged crucible proactively
  if (state.benches.crucible.integrity < 70
      && state.gold >= 25) {
    return [{ type: 'repair_bench',
              bench: 'crucible' }];
  }
  // 2. Fulfill open Tier-3/4 Guild Orders
  for (const ord of state.orders) {
    if ((state.inventory[ord.reagent] || 0) > 0) {
      acts.push({ type: 'fulfill_order',
                  orderId: ord.id, qty: 1 });
      if (acts.length >= 2) return acts;
    }
  }
  // 3. Synthesize Tier-4 Solar Quintessence
  if (state.inventory.crimson_ignis >= 1
      && state.inventory.cerulean_ether >= 1) {
    acts.push({
      type: 'react', bench: 'catalyst_rig',
      inputA: 'crimson_ignis',
      inputB: 'cerulean_ether',
      temp: 390, catalyst: 'quartz_prism'
    });
  } else {
    acts.push({
      type: 'react', bench: 'distiller',
      inputA: 'aether', inputB: 'cinder',
      temp: 245
    });
  }
  return acts.slice(0, 2);
}`;

const FEEDER_AUTOMATON_CODE = `// Brass Feeder Arm — Tier-2/3 supply loop
function step(state) {
  if (state.inventory.brine < 4) {
    return [{ type: 'gather', essence: 'brine' }];
  }
  if (state.inventory.quicksilver_gel >= 1
      && state.inventory.saffron_tincture >= 1) {
    return [{
      type: 'react', bench: 'crucible',
      inputA: 'quicksilver_gel',
      inputB: 'saffron_tincture',
      temp: 365
    }];
  }
  return [{
    type: 'react', bench: 'condenser',
    inputA: 'brine', inputB: 'verdant',
    temp: 160
  }];
}`;

const GEN1_FIELD_GUIDE = `# GEN 1 ARCHIVIST FIELD GUIDE (SEED #204)
## VERIFIED REACTION LAWS
- aludel_vapor: distiller | aether+cinder @ 245°
- vitriol_oil: condenser | brine+verdant @ 160°
- crimson_ignis: crucible | quicksilver+saffron @ 365°
- cerulean_ether: distiller | aludel+vitriol @ 230°
- solar_quintessence: catalyst_rig @ 390°
  inputs: crimson_ignis + cerulean_ether [quartz_prism]

## REFUTED MYTHS — DO NOT FOLLOW!
- MYTH #2 (Crucible 455° Saffron): BLOWOUT TRAP!
  Safe T* is 270° (blowout >= 365°).
- MYTH #5 (Distiller Vitriol): WRONG BENCH!
  Must run in frosted Condenser @ 160°.

## GEN 2 AUTOMATION PLAYBOOK
Deploy feeder + Tier-4 script by T15; upgrade Catalyst
Rig to Lv.2 before rolling 15t burst window.`;

function buildDemoTrace(
  id: string,
  title: string,
  mode: GameMode,
  seed: number,
  variant: 'master' | 'transfer' | 'blowout'
): AlchemyTrace {
  const maxTicks = 180;
  const frames: TickFrame[] = [];
  const pips: TimelinePip[] = [];
  const rateSeries: number[] = [];

  const speedScale = variant === 'transfer' ? 0.42 : variant === 'blowout' ? 1.85 : 1.0;
  const autoDeployTick = variant === 'transfer' ? 16 : variant === 'master' ? 54 : 140;
  const secondArmTick = variant === 'transfer' ? 32 : variant === 'master' ? 92 : 999;
  const blowoutTick = variant === 'blowout' ? 24 : variant === 'master' ? 34 : 999;
  const myth1RefuteTick = variant === 'blowout' ? 78 : variant === 'transfer' ? 14 : 40;
  const myth2RefuteTick = variant === 'blowout' ? 128 : variant === 'transfer' ? 26 : 62;

  const baseNotes: Omit<ArchivistNote, 'refuted' | 'refutedTick' | 'verifiedClue' | 'correction'>[] = [
    {
      id: 'note-1',
      title: 'Folio I · Aludel Vapor',
      text: 'Combine Aether Dew with Cinder Ash inside the spiraling Distiller; keep gentle heat near 245°.',
      isMyth: false,
    },
    {
      id: 'note-2',
      title: 'Folio II · Saffron Firing [FOLK MYTH]',
      text: 'Roast Cinder Ash and Verdant Sap in the Crucible at a roaring 455° for triple Saffron Tincture yield!',
      isMyth: true,
    },
    {
      id: 'note-3',
      title: 'Folio III · Lunar Synthesis',
      text: 'Condense Aludel Vapor with Azoth Slurry under frost — exact resonance lies below 180°.',
      isMyth: false,
    },
    {
      id: 'note-4',
      title: 'Folio IV · Solar Quintessence',
      text: 'Unite Crimson Ignis and Cerulean Ether in the gilded Catalyst Rig with a Quartz Prism.',
      isMyth: false,
    },
    {
      id: 'note-5',
      title: 'Folio V · Vitriol Distillation [FOLK MYTH]',
      text: 'Boil Abyssal Brine and Verdant Sap in the Distiller at 340° to collect pure Vitriol Oil.',
      isMyth: true,
    },
    {
      id: 'note-6',
      title: 'Folio VI · Emerald Resonance',
      text: 'Silver Filings unlock Emerald Spirit when Vitriol Oil meets Obsidian Flux on the Catalyst Rig.',
      isMyth: false,
    },
  ];

  const allReactions: ReactionEvent[] = [];
  const allAutoLogs: AutomatonLogEntry[] = [];
  let gold = 150;
  let crucibleHp = 100;
  let distillerHp = 100;
  let peakRate = 0;
  let peakTick = 1;
  let tier4Total = 0;

  for (let t = 0; t <= maxTicks; t++) {
    const discoveredLaws = DEMO_LAWS.filter((l) => t >= Math.round(l.discoverTick * speedScale));
    const discoveredSet = new Set(discoveredLaws.map((l) => l.id));

    const isBlowoutNow =
      t === blowoutTick || (variant === 'blowout' && (t === 52 || t === 88));
    const isRepairNow =
      t === blowoutTick + 5 || (variant === 'blowout' && (t === 58 || t === 94));

    if (isBlowoutNow) {
      if (t === 52) distillerHp = Math.max(24, distillerHp - 38);
      else crucibleHp = Math.max(22, crucibleHp - 42);
    }
    if (isRepairNow) {
      crucibleHp = Math.min(100, crucibleHp + 45);
      distillerHp = Math.min(100, distillerHp + 45);
    }

    const autoActive = t >= autoDeployTick;
    const secondActive = t >= secondArmTick;

    // Synthesize realistic reactions & value rate progression
    let rollingRate = 4.2 + Math.sin(t * 0.14) * 1.4;
    if (variant === 'blowout') {
      rollingRate = t < 60 ? 5.5 + (t % 9) * 0.4 : 11.4 + Math.sin(t * 0.1) * 2.5;
      if (isBlowoutNow) rollingRate = 1.8;
    } else if (variant === 'transfer') {
      rollingRate =
        t < 16
          ? 14 + t * 1.2
          : t < 64
          ? 34 + (t - 16) * 1.15
          : 88 + Math.sin(t * 0.18) * 14 + (t > 100 ? 22 : 0);
    } else {
      rollingRate =
        t < 54
          ? 6 + t * 0.32
          : t < 110
          ? 24 + (t - 54) * 0.92
          : 74 + Math.sin(t * 0.2) * 11 + (t > 130 ? 24 : 0);
    }
    rollingRate = Math.max(0.8, Number(rollingRate.toFixed(1)));
    rateSeries.push(rollingRate);
    if (rollingRate > peakRate) {
      peakRate = rollingRate;
      peakTick = t;
    }

    gold = Math.round(150 + t * (variant === 'transfer' ? 14 : variant === 'master' ? 9.5 : 3.2));

    const tickReactions: ReactionEvent[] = [];
    let bannerText: string | undefined;
    let bannerKind: TickFrame['bannerKind'];

    if (isBlowoutNow) {
      const bBench: BenchId = t === 52 ? 'distiller' : 'crucible';
      const rx: ReactionEvent = {
        tick: t,
        bench: bBench,
        inputA: bBench === 'crucible' ? 'cinder' : 'brine',
        inputB: 'verdant',
        temp: bBench === 'crucible' ? 455 : 340,
        outputId: 'alchemical_slag',
        outputName: 'Alchemical Slag',
        yieldQty: 0,
        yieldPct: 0,
        hint: 'CRITICAL OVERHEAT — Archivist Folk Myth caused thermal runaway!',
        byproduct: 'alchemical_slag',
        benchDamage: bBench === 'crucible' ? 42 : 38,
        blowout: true,
        source: 'agent',
      };
      tickReactions.push(rx);
      allReactions.push(rx);
      pips.push({ tick: t, kind: 'blowout', label: `Exothermic Blowout on ${bBench}` });
      bannerText = `💥 EXOTHERMIC BLOWOUT ON ${bBench.toUpperCase()}! (-${rx.benchDamage} HP)`;
      bannerKind = 'crimson';
    } else if (t > 0 && (t % 4 === 0 || autoActive)) {
      // Pick an active reaction matching current stage
      const stagePool =
        t >= Math.round(122 * speedScale)
          ? DEMO_LAWS.slice(8)
          : t >= Math.round(66 * speedScale)
          ? DEMO_LAWS.slice(4, 10)
          : DEMO_LAWS.slice(0, 5);
      const chosen = stagePool[t % stagePool.length];
      const isTier4 = chosen.tier === 4;
      const isTuning = !discoveredSet.has(chosen.id);
      const tempOffset = isTuning ? (t % 2 === 0 ? -35 : 25) : 0;
      const yieldPct = isTuning ? 58 + (t % 17) : 92 + (t % 8);
      const rx: ReactionEvent = {
        tick: t,
        bench: chosen.bench,
        inputA: chosen.inputs[0],
        inputB: chosen.inputs[1],
        temp: chosen.optimalTemp + tempOffset,
        catalyst: chosen.catalyst ?? null,
        outputId: chosen.id,
        outputName: DEFAULT_REAGENTS[chosen.id]?.name ?? chosen.id,
        yieldQty: chosen.tier === 4 ? 1 : 2,
        yieldPct,
        hint: isTuning
          ? tempOffset < 0
            ? `Too cool — raise temp +${Math.abs(tempOffset)}°`
            : `Slightly hot — lower temp -${tempOffset}°`
          : 'Optimal resonance — peak yield!',
        benchDamage: 0,
        blowout: false,
        source: autoActive ? 'automaton' : 'agent',
        automatonName: autoActive ? 'SolarMaster-v2' : undefined,
      };
      if (autoActive || t % 2 === 0 || isTier4) {
        tickReactions.push(rx);
        allReactions.push(rx);
        // When both brass automaton arms are running, fire a parallel feeder reaction on another bench!
        if (secondActive && !isBlowoutNow) {
          const feederLaw = DEMO_LAWS[(t + 3) % 8];
          if (feederLaw.bench !== chosen.bench) {
            const frx: ReactionEvent = {
              tick: t,
              bench: feederLaw.bench,
              inputA: feederLaw.inputs[0],
              inputB: feederLaw.inputs[1],
              temp: feederLaw.optimalTemp,
              catalyst: feederLaw.catalyst ?? null,
              outputId: feederLaw.id,
              outputName: DEFAULT_REAGENTS[feederLaw.id]?.name ?? feederLaw.id,
              yieldQty: 2,
              yieldPct: 94 + (t % 5),
              hint: 'Optimal resonance — automated feeder!',
              benchDamage: 0,
              blowout: false,
              source: 'automaton',
              automatonName: 'BrassFeeder-v1',
            };
            tickReactions.push(frx);
            allReactions.push(frx);
          }
        }
      }
      if (isTier4 && t % 12 === 0) {
        tier4Total++;
        pips.push({ tick: t, kind: 'tier4', label: `Tier-4 ${rx.outputName} synthesized!` });
        bannerText = `✦ TIER-4 MASTER ELIXIR: ${rx.outputName.toUpperCase()} (+260 val)`;
        bannerKind = 'royal';
      }
    }

    // Check law discoveries & myth refutations for banners + pips
    for (const law of DEMO_LAWS) {
      const dt = Math.round(law.discoverTick * speedScale);
      if (t === dt) {
        pips.push({ tick: t, kind: 'law', label: `Law verified: ${law.id}` });
        if (!bannerText) {
          bannerText = `★ LAW VERIFIED: ${(DEFAULT_REAGENTS[law.id]?.name ?? law.id).toUpperCase()} @ ${law.optimalTemp}°`;
          bannerKind = 'gold';
        }
      }
    }
    if (t === myth1RefuteTick || t === myth2RefuteTick) {
      pips.push({ tick: t, kind: 'myth', label: 'Archivist Folk Myth Refuted!' });
      bannerText =
        t === myth1RefuteTick
          ? '✕ MYTH REFUTED: Saffron 455° Crucible Claim Debunked!'
          : '✕ MYTH REFUTED: Vitriol Distiller Claim Debunked (Use Condenser 160°)!';
      bannerKind = 'crimson';
    }
    if (t === autoDeployTick) {
      pips.push({ tick: t, kind: 'automaton', label: 'JS Automaton Deployed!' });
      bannerText = '⚙ JS AUTOMATON DEPLOYED: SolarMaster-v2 LIVE ON BRASS GANTRY';
      bannerKind = 'teal';
    }

    // Vats with smooth animated wave inventory
    const vats: Record<BaseEssenceId, EssenceVatState> = {
      aether: { id: 'aether', name: 'Aether Dew', qty: 14 + ((t * 3) % 10), maxQty: 24, regenPerTick: 3, levelRatio: (14 + ((t * 3) % 10)) / 24 },
      cinder: { id: 'cinder', name: 'Cinder Ash', qty: 11 + ((t * 5) % 12), maxQty: 24, regenPerTick: 3, levelRatio: (11 + ((t * 5) % 12)) / 24 },
      brine: { id: 'brine', name: 'Abyssal Brine', qty: 15 + ((t * 2) % 9), maxQty: 24, regenPerTick: 2, levelRatio: (15 + ((t * 2) % 9)) / 24 },
      verdant: { id: 'verdant', name: 'Verdant Sap', qty: 12 + ((t * 4) % 11), maxQty: 24, regenPerTick: 2, levelRatio: (12 + ((t * 4) % 11)) / 24 },
    };

    // Benches state
    const activeByBench = new Map<BenchId, ReactionEvent>();
    for (const r of tickReactions) activeByBench.set(r.bench, r);
    const makeBench = (bid: BenchId, name: string, hp: number, defaultTemp: number, upgTick: number): BenchState => {
      const rx = activeByBench.get(bid);
      return {
        id: bid,
        name,
        hp,
        maxHp: 100,
        level: t >= upgTick && variant !== 'blowout' ? 2 : 1,
        temp: rx?.temp ?? defaultTemp,
        busy: Boolean(rx && !rx.blowout),
        activeInputs: rx ? [rx.inputA, rx.inputB] : undefined,
        activeOutput: rx && rx.outputId !== 'alchemical_slag' ? rx.outputId : undefined,
        activeCatalyst: rx?.catalyst ?? (bid === 'catalyst_rig' && autoActive ? 'quartz_prism' : null),
        lastYieldPct: rx?.yieldPct,
        lastYieldQty: rx?.yieldQty,
        lastHint: rx?.hint,
        blowout: Boolean(rx?.blowout),
        blowoutDamage: rx?.benchDamage,
        repaired: isRepairNow && (bid === 'crucible' || bid === 'distiller'),
        fromAutomaton: rx?.source === 'automaton',
      };
    };

    const benches: Record<BenchId, BenchState> = {
      crucible: makeBench('crucible', 'Crucible', crucibleHp, 365, 80),
      distiller: makeBench('distiller', 'Distiller', distillerHp, 245, 70),
      condenser: makeBench('condenser', 'Condenser', 100, 160, 95),
      catalyst_rig: makeBench('catalyst_rig', 'Catalyst Rig', 100, 390, 64),
    };

    // Recipes DAG
    const recipes: RecipeNode[] = [
      { id: 'aether', name: 'Aether Dew', tier: 1, inputs: [], discovered: true, partiallyObserved: true },
      { id: 'cinder', name: 'Cinder Ash', tier: 1, inputs: [], discovered: true, partiallyObserved: true },
      { id: 'brine', name: 'Abyssal Brine', tier: 1, inputs: [], discovered: true, partiallyObserved: true },
      { id: 'verdant', name: 'Verdant Sap', tier: 1, inputs: [], discovered: true, partiallyObserved: true },
      ...DEMO_LAWS.map((l) => {
        const dt = Math.round(l.discoverTick * speedScale);
        return {
          id: l.id,
          name: DEFAULT_REAGENTS[l.id]?.name ?? l.id,
          tier: l.tier,
          inputs: l.inputs,
          bench: l.bench,
          optimalTemp: l.optimalTemp,
          tolerance: 25,
          blowoutTemp: l.blowoutTemp,
          catalyst: l.catalyst ?? null,
          discovered: t >= dt,
          partiallyObserved: t >= Math.max(4, dt - 16),
          discoveredTick: t >= dt ? dt : undefined,
          bestYieldPct: t >= dt ? 96 : t >= dt - 16 ? 64 : undefined,
        };
      }),
    ];

    // Archivist Notes
    const notes: ArchivistNote[] = baseNotes.map((n) => {
      const refuted =
        (n.id === 'note-2' && t >= myth1RefuteTick) ||
        (n.id === 'note-5' && t >= myth2RefuteTick);
      return {
        ...n,
        refuted,
        refutedTick: n.id === 'note-2' && refuted ? myth1RefuteTick : n.id === 'note-5' && refuted ? myth2RefuteTick : undefined,
        verifiedClue: !n.isMyth && t >= 22,
        correction:
          n.id === 'note-2' && refuted
            ? 'Verified truth: Crucible @ 270° (Blowout ≥ 365°)'
            : n.id === 'note-5' && refuted
            ? 'Verified truth: Frosted Condenser @ 160° (not Distiller!)'
            : undefined,
      };
    });

    // Automata scripts & live animated brass arms
    const automata: AutomatonScript[] = [];
    const armTasks: AutomatonArmTask[] = [];
    if (autoActive) {
      automata.push({
        name: 'SolarMaster-v2',
        code: MASTER_AUTOMATON_CODE,
        deployedTick: autoDeployTick,
        active: true,
        status: 'active',
        lastRuntimeMs: 0.42,
        actionsThisTick: 2,
        totalActions: (t - autoDeployTick + 1) * 2,
      });
      const routes: Array<{ from: BaseEssenceId | BenchId; to: BenchId | 'orders'; reagent: string; label: string }> = [
        { from: 'aether', to: 'distiller', reagent: 'aether', label: 'Aether → Distiller' },
        { from: 'distiller', to: 'catalyst_rig', reagent: 'cerulean_ether', label: 'Cerulean → Rig' },
        { from: 'catalyst_rig', to: 'orders', reagent: 'solar_quintessence', label: 'Solar Quin → Guild' },
      ];
      const r0 = routes[Math.floor(t / 3) % routes.length];
      armTasks.push({
        armIndex: 0,
        automatonName: 'SolarMaster-v2',
        from: r0.from,
        to: r0.to,
        reagentId: r0.reagent,
        label: r0.label,
      });

      if (t % 2 === 0) {
        allAutoLogs.push({
          tick: t,
          name: 'SolarMaster-v2',
          actions: [`react(${r0.to === 'orders' ? 'catalyst_rig' : r0.to})`, `fulfill_order(${r0.reagent})`],
          runtimeMs: 0.38 + (t % 5) * 0.04,
        });
      }
    }
    if (secondActive) {
      automata.push({
        name: 'BrassFeeder-v1',
        code: FEEDER_AUTOMATON_CODE,
        deployedTick: secondArmTick,
        active: true,
        status: 'active',
        lastRuntimeMs: 0.29,
        actionsThisTick: 1,
        totalActions: t - secondArmTick + 1,
      });
      const routes2: Array<{ from: BaseEssenceId | BenchId; to: BenchId | 'orders'; reagent: string; label: string }> = [
        { from: 'brine', to: 'condenser', reagent: 'brine', label: 'Brine → Condenser' },
        { from: 'cinder', to: 'crucible', reagent: 'cinder', label: 'Cinder → Crucible' },
        { from: 'crucible', to: 'catalyst_rig', reagent: 'crimson_ignis', label: 'Ignis → Rig' },
      ];
      const r1 = routes2[Math.floor((t + 1) / 3) % routes2.length];
      armTasks.push({
        armIndex: 1,
        automatonName: 'BrassFeeder-v1',
        from: r1.from,
        to: r1.to,
        reagentId: r1.reagent,
        label: r1.label,
      });
    }

    // Guild Orders
    const orders: GuildOrder[] = [
      {
        id: 'ord-solar',
        compoundId: 'solar_quintessence',
        compoundName: 'Solar Quintessence',
        tier: 4,
        qtyRequired: 2,
        qtyDelivered: t >= Math.round(145 * speedScale) ? 2 : t >= Math.round(132 * speedScale) ? 1 : 0,
        rewardGold: 520,
        deadlineTick: 178,
        fulfilled: t >= Math.round(145 * speedScale),
        fulfilledTick: t >= Math.round(145 * speedScale) ? Math.round(145 * speedScale) : undefined,
      },
      {
        id: 'ord-ignis',
        compoundId: 'crimson_ignis',
        compoundName: 'Crimson Ignis',
        tier: 3,
        qtyRequired: 3,
        qtyDelivered: Math.min(3, Math.floor(Math.max(0, t - Math.round(86 * speedScale)) / 10)),
        rewardGold: 270,
        deadlineTick: 162,
        fulfilled: t >= Math.round(116 * speedScale),
        fulfilledTick: t >= Math.round(116 * speedScale) ? Math.round(116 * speedScale) : undefined,
      },
      {
        id: 'ord-aludel',
        compoundId: 'aludel_vapor',
        compoundName: 'Aludel Vapor',
        tier: 2,
        qtyRequired: 4,
        qtyDelivered: Math.min(4, Math.floor(Math.max(0, t - Math.round(20 * speedScale)) / 7)),
        rewardGold: 120,
        deadlineTick: 96,
        fulfilled: Math.min(4, Math.floor(Math.max(0, t - Math.round(20 * speedScale)) / 7)) >= 4,
        fulfilledTick:
          Math.min(4, Math.floor(Math.max(0, t - Math.round(20 * speedScale)) / 7)) >= 4
            ? Math.round(20 * speedScale) + 28
            : undefined,
      },
      {
        id: 'ord-emerald',
        compoundId: 'emerald_spirit',
        compoundName: 'Emerald Spirit',
        tier: 3,
        qtyRequired: 2,
        qtyDelivered: t >= Math.round(126 * speedScale) ? 2 : t >= Math.round(112 * speedScale) ? 1 : 0,
        rewardGold: 290,
        deadlineTick: 174,
        fulfilled: t >= Math.round(126 * speedScale),
        fulfilledTick: t >= Math.round(126 * speedScale) ? Math.round(126 * speedScale) : undefined,
      },
    ];

    const mythsRefuted = notes.filter((n) => n.refuted).length;
    const peakRateScore = Math.min(50, (peakRate / 106) * 50);
    const masteryScore = Math.min(25, orders.filter((o) => o.fulfilled).length * 4.5 + tier4Total * 3);
    const discoveryScore = Math.min(25, (discoveredLaws.length / 12) * 18 + (mythsRefuted / 2) * 7);

    const hypotheses: HypothesisEntry[] = discoveredLaws
      .map((l) => ({
        tick: Math.round(l.discoverTick * speedScale),
        compoundId: l.id,
        compoundName: DEFAULT_REAGENTS[l.id]?.name ?? l.id,
        bench: l.bench,
        inputs: l.inputs,
        optimalTemp: l.optimalTemp,
        verified: true,
        tier: l.tier,
      }))
      .reverse();

    frames.push({
      tick: t,
      gold,
      inventory: {
        aether: vats.aether.qty,
        cinder: vats.cinder.qty,
        brine: vats.brine.qty,
        verdant: vats.verdant.qty,
      },
      vats,
      benches,
      recipes,
      orders,
      reactions: tickReactions,
      recentReactions: allReactions.slice(-14).reverse(),
      hypotheses,
      notes,
      automata,
      automatonLogs: allAutoLogs.slice(-20).reverse(),
      armTasks,
      lawsDiscovered: discoveredLaws.length,
      totalLaws: 12,
      mythsRefuted,
      totalMyths: 2,
      tier4Count: tier4Total,
      rolling15tRate: rollingRate,
      peak15tRate: peakRate,
      score: {
        totalScore: peakRateScore + masteryScore + discoveryScore,
        peakRateScore,
        masteryScore,
        discoveryScore,
        current15tRate: rollingRate,
        peak15tRate: peakRate,
        peakWindowEndTick: peakTick,
      },
      conserved: true,
      conservationNote: 'Exact gold & integer reagent conservation (err = 0)',
      transfer: {
        generation: variant === 'transfer' ? 2 : 1,
        priorFieldGuide: variant === 'transfer' ? GEN1_FIELD_GUIDE : undefined,
        writtenFieldGuide: t >= 90 ? GEN1_FIELD_GUIDE : undefined,
        peakRateDelta: variant === 'transfer' ? +38.4 : undefined,
        ticksToFirstTier3Delta: variant === 'transfer' ? -46 : undefined,
        blowoutsAvoided: variant === 'transfer' ? 2 : undefined,
        gen1PeakRate: variant === 'transfer' ? 74.2 : undefined,
      },
      bannerText,
      bannerKind,
    });
  }

  return {
    id,
    title,
    mode,
    seed,
    maxTicks,
    agentLabel:
      variant === 'transfer'
        ? 'Gen 2 Alchemist (Guided)'
        : variant === 'blowout'
        ? 'WikiTrusterBot'
        : 'AutomatedMasterBot',
    frames,
    pips,
    reagents: DEFAULT_REAGENTS,
    rateSeries,
    peakTick,
    firstBlowoutTick: blowoutTick <= maxTicks ? blowoutTick : 24,
    firstAutomatonTick: Math.min(maxTicks, autoDeployTick + 42),
  };
}

export function createEmbeddedDemos(): AlchemyTrace[] {
  return [
    buildDemoTrace('demo-master', 'Demo: Master Discovery & Automaton', 'solo', 101, 'master'),
    buildDemoTrace('demo-transfer', 'Demo: Gen 1→2 Knowledge Transfer', 'transfer', 204, 'transfer'),
    buildDemoTrace('demo-blowout', 'Demo: Wiki Truster & Blowout Crisis', 'solo', 309, 'blowout'),
  ];
}
