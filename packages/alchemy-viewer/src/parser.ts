import { DEFAULT_REAGENTS, getReagentStyle } from './renderer/theme';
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
  ReagentDef,
  ReagentTier,
  RecipeNode,
  ScoreBreakdown,
  TickFrame,
  TimelinePip,
} from './types';

const BASE_ESSENCES: BaseEssenceId[] = ['aether', 'cinder', 'brine', 'verdant'];
const BENCHES: BenchId[] = ['crucible', 'distiller', 'condenser', 'catalyst_rig'];
const BENCH_NAMES: Record<BenchId, string> = {
  crucible: 'Crucible',
  distiller: 'Distiller',
  condenser: 'Condenser',
  catalyst_rig: 'Catalyst Rig',
};

function mapStation(st: string | undefined): BaseEssenceId | BenchId | 'orders' {
  if (!st) return 'crucible';
  if (st === 'vat-aether' || st === 'aether') return 'aether';
  if (st === 'vat-cinder' || st === 'cinder') return 'cinder';
  if (st === 'vat-brine' || st === 'brine') return 'brine';
  if (st === 'vat-verdant' || st === 'verdant') return 'verdant';
  if (st === 'crucible' || st === 'distiller' || st === 'condenser' || st === 'catalyst_rig') return st;
  return 'orders';
}

function prettyHint(tempDeltaHint?: string, thermalCue?: string, benchMismatch?: string, catHint?: string): string {
  if (benchMismatch === 'apparatus_incompatible') return 'Wrong apparatus — incompatible bench';
  if (catHint === 'catalyst_required') return 'Missing required catalyst';
  if (catHint === 'catalyst_rejected') return 'Catalyst rejected by reaction';
  const map: Record<string, string> = {
    optimal_resonance: 'Optimal resonance — peak yield!',
    slightly_cold: 'Slightly cool — raise temp +15..25°',
    too_cold: 'Too cool — raise temp +40..60°',
    far_too_cold: 'Far too cold — endothermic stall',
    slightly_hot: 'Slightly hot — lower temp -15..25°',
    too_hot: 'Too hot — scorched volatile vapor',
    dangerously_hot: 'Dangerously hot — near blowout!',
    critical_overheat_blowout: 'CRITICAL OVERHEAT — EXOTHERMIC BLOWOUT!',
    inert_mixture: 'Inert mixture — no synthesis',
    unreadable_wrong_bench: 'Wrong workbench apparatus',
  };
  if (tempDeltaHint && map[tempDeltaHint]) return map[tempDeltaHint];
  if (thermalCue) return thermalCue.replace(/_/g, ' ');
  return 'Measured reaction telemetry';
}

function makeShortName(name: string): string {
  if (name.length <= 12) return name;
  const parts = name.split(' ');
  if (parts.length >= 2) {
    return `${parts[0].slice(0, 6)} ${parts[1].slice(0, 4)}`;
  }
  return name.slice(0, 11) + '…';
}

/**
 * Parses a canonical `alchemy.v1` JSONL trace string into a normalized AlchemyTrace
 * ready for the 60 FPS Renaissance Alchemist Workshop canvas & Alchemist Journal HUD.
 */
export function parseAlchemyJsonl(rawText: string, fallbackTitle = 'Loaded alchemy.v1 Trace'): AlchemyTrace {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && l.startsWith('{'));

  if (lines.length === 0) {
    throw new Error('Trace file contains no JSONL records.');
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let header: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let summary: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tickRecords: any[] = [];

  for (const line of lines) {
    try {
      const rec = JSON.parse(line);
      if (rec.kind === 'header' || rec.schemaVersion === 'alchemy.v1') {
        if (!header || rec.kind === 'header') header = rec;
      } else if (rec.kind === 'tick' && rec.snapshot) {
        tickRecords.push(rec);
      } else if (rec.kind === 'summary') {
        summary = rec;
      }
    } catch {
      // Skip malformed partial lines safely
    }
  }

  if (tickRecords.length === 0) {
    throw new Error('No `tick` snapshot records found in alchemy.v1 JSONL trace.');
  }

  tickRecords.sort((a, b) => (a.tick ?? 0) - (b.tick ?? 0));

  // Build reagent palette from header.reagents merged with defaults
  const reagents: Record<string, ReagentDef> = { ...DEFAULT_REAGENTS };
  if (Array.isArray(header?.reagents)) {
    for (const r of header.reagents) {
      if (!r?.id) continue;
      const fallback = DEFAULT_REAGENTS[r.id];
      const tier = (r.tier >= 1 && r.tier <= 4 ? r.tier : 1) as ReagentTier;
      reagents[r.id] = {
        id: r.id,
        name: r.name ?? fallback?.name ?? r.id,
        shortName: fallback?.shortName ?? makeShortName(r.name ?? r.id),
        tier,
        color: r.color ?? fallback?.color ?? '#c7923e',
        glow: fallback?.glow ?? '#fae2a0',
        baseValue: r.baseValue ?? fallback?.baseValue ?? 10,
      };
    }
  }

  const config = header?.config ?? {};
  const seed: number = config.seed ?? summary?.metrics?.seed ?? 1;
  const maxTicks: number = config.maxTicks ?? tickRecords[tickRecords.length - 1]?.tick ?? 180;
  const generation: 1 | 2 = config.knowledgeTransfer?.generation === 2 ? 2 : 1;
  const hasPriorGuide = Boolean(config.knowledgeTransfer?.priorFieldGuide);
  const mode: GameMode = config.multiAgentLab
    ? 'multi_lab'
    : generation === 2 || hasPriorGuide
    ? 'transfer'
    : 'solo';
  const peakTarget: number = config.peakValueTarget15t ?? 1600;

  const agentLabel =
    Array.isArray(header?.agents) && header.agents.length > 0
      ? header.agents.map((a: { name?: string; id?: string }) => a.name ?? a.id).join(' + ')
      : 'Master Alchemist';

  // Ground truth laws & archivist notes from trace header (offline viewer overlay only!)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const gtLaws: any[] = header?.groundTruth?.laws ?? [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const gtNotes: any[] = header?.groundTruth?.archivistNotes ?? [];
  const gtEssences = header?.groundTruth?.essences ?? {};
  const totalLaws = gtLaws.length > 0 ? gtLaws.length : 12;
  const totalMyths =
    gtNotes.filter((n) => n.isMyth).length || summary?.metrics?.totalMyths || 2;

  const frames: TickFrame[] = [];
  const pips: TimelinePip[] = [];
  const rateSeries: number[] = [];

  // Track cumulative seen experiments & partial probes
  const allReactions: ReactionEvent[] = [];
  const seenExpIds = new Set<string>();
  const partiallyObservedOutputs = new Set<string>();
  const bestYieldByOutput = new Map<string, number>();
  const allAutoLogs: AutomatonLogEntry[] = [];
  const seenAutoLogKeys = new Set<string>();

  let peakTick = 0;
  let peakRateSeen = -1;
  let firstBlowoutTick = -1;
  let firstAutomatonTick = -1;

  for (const rec of tickRecords) {
    const snap = rec.snapshot;
    const tick: number = rec.tick ?? snap.tick ?? 0;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const events: any[] = Array.isArray(rec.events) ? rec.events : [];

    // 1. Collect newly observed experiments at this tick
    const tickReactions: ReactionEvent[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const snapExps: any[] = Array.isArray(snap.recentExperiments) ? snap.recentExperiments : [];
    for (const exp of snapExps) {
      const expKey = exp.id ?? `${exp.tick}-${exp.bench}-${exp.inputA}-${exp.inputB}-${exp.temp}`;
      if (seenExpIds.has(expKey)) continue;
      seenExpIds.add(expKey);

      const outId = exp.outputReagent ?? 'inert';
      const outStyle = outId !== 'inert' ? getReagentStyle(outId, reagents) : null;
      const yieldPct = Math.round((exp.yieldEfficiency ?? 0) * 100);
      const isAuto = typeof exp.actorId === 'string' && exp.actorId.startsWith('automaton');
      const rx: ReactionEvent = {
        tick: exp.tick ?? tick,
        bench: (exp.bench as BenchId) ?? 'crucible',
        inputA: exp.inputA ?? 'aether',
        inputB: exp.inputB ?? 'cinder',
        temp: exp.temp ?? 250,
        catalyst: exp.catalyst ?? null,
        outputId: outId,
        outputName: outStyle ? outStyle.name : 'Inert Mixture',
        yieldQty: exp.yieldQty ?? 0,
        yieldPct,
        hint: prettyHint(exp.tempDeltaHint, exp.thermalCue, exp.benchMismatchHint, exp.catalystHint),
        byproduct: exp.byproduct ?? undefined,
        benchDamage: exp.benchDamage ?? 0,
        blowout: exp.outcome === 'blowout',
        source: isAuto ? 'automaton' : 'agent',
        automatonName: isAuto ? exp.actorId : undefined,
        actorId: exp.actorId,
      };
      allReactions.push(rx);
      if (rx.tick === tick) tickReactions.push(rx);

      if (outId !== 'inert') {
        partiallyObservedOutputs.add(outId);
        const prevBest = bestYieldByOutput.get(outId) ?? 0;
        if (yieldPct > prevBest) bestYieldByOutput.set(outId, yieldPct);
      }
      // Also mark any matching gtLaw inputs as partially observed
      for (const gl of gtLaws) {
        if (
          Array.isArray(gl.inputs) &&
          ((gl.inputs[0] === rx.inputA && gl.inputs[1] === rx.inputB) ||
            (gl.inputs[0] === rx.inputB && gl.inputs[1] === rx.inputA))
        ) {
          partiallyObservedOutputs.add(gl.output);
        }
      }
    }

    // 2. Vats
    const vats = {} as Record<BaseEssenceId, EssenceVatState>;
    for (const eid of BASE_ESSENCES) {
      const sv = snap.vats?.[eid];
      const maxQty = sv?.maxQty ?? 24;
      const qty = sv?.qty ?? snap.inventory?.[eid] ?? 0;
      const regen = sv?.revealedProps?.baseRegen ?? gtEssences?.[eid]?.baseRegen ?? 2;
      vats[eid] = {
        id: eid,
        name: getReagentStyle(eid, reagents, 1).name,
        qty,
        maxQty,
        regenPerTick: regen,
        levelRatio: maxQty > 0 ? Math.min(1, qty / maxQty) : 0,
      };
    }

    // 3. Workbenches
    const benches = {} as Record<BenchId, BenchState>;
    for (const bid of BENCHES) {
      const sb = snap.benches?.[bid];
      const rxOnBench = tickReactions.filter((r) => r.bench === bid).slice(-1)[0];
      const blowoutEvt = events.find((e) => e.kind === 'blowout' && e.stationId === bid);
      const repairEvt = events.find((e) => e.kind === 'bench_repaired' && e.stationId === bid);
      const recentBenchRx = rxOnBench ?? allReactions.filter((r) => r.bench === bid && tick - r.tick <= 2).slice(-1)[0];

      benches[bid] = {
        id: bid,
        name: sb?.name ?? BENCH_NAMES[bid],
        hp: sb?.integrity ?? 100,
        maxHp: 100,
        level: sb?.level ?? 1,
        temp: rxOnBench?.temp ?? sb?.lastTemp ?? (bid === 'condenser' ? 145 : bid === 'crucible' ? 310 : 240),
        busy: Boolean(recentBenchRx && !recentBenchRx.blowout),
        activeInputs: recentBenchRx ? [recentBenchRx.inputA, recentBenchRx.inputB] : undefined,
        activeOutput: recentBenchRx?.outputId !== 'inert' ? recentBenchRx?.outputId : sb?.lastOutput ?? undefined,
        activeCatalyst: recentBenchRx?.catalyst ?? null,
        lastYieldPct: recentBenchRx?.yieldPct,
        lastYieldQty: recentBenchRx?.yieldQty,
        lastHint: recentBenchRx?.hint,
        blowout: Boolean(blowoutEvt || (rxOnBench && rxOnBench.blowout)),
        blowoutDamage: rxOnBench?.benchDamage ?? (blowoutEvt?.data?.benchDamage as number | undefined) ?? 30,
        repaired: Boolean(repairEvt),
        fromAutomaton: recentBenchRx?.source === 'automaton',
      };
    }

    // 4. Verified Laws & Constellation Recipe DAG
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const verifiedList: any[] = Array.isArray(snap.verifiedLaws) ? snap.verifiedLaws : [];
    const verifiedMap = new Map<string, typeof verifiedList[number]>();
    for (const vl of verifiedList) {
      verifiedMap.set(vl.output, vl);
    }

    const recipes: RecipeNode[] = [];
    for (const eid of BASE_ESSENCES) {
      recipes.push({
        id: eid,
        name: getReagentStyle(eid, reagents, 1).name,
        tier: 1,
        inputs: [],
        discovered: true,
        partiallyObserved: true,
      });
    }

    if (gtLaws.length > 0) {
      for (const gl of gtLaws) {
        const vl = verifiedMap.get(gl.output);
        recipes.push({
          id: gl.output,
          name: getReagentStyle(gl.output, reagents, gl.tier).name,
          tier: gl.tier as ReagentTier,
          inputs: [gl.inputs[0], gl.inputs[1]],
          bench: vl?.bench ?? gl.bench,
          optimalTemp: vl?.optimalTemp ?? gl.optimalTemp,
          tolerance: gl.toleranceBand ?? 25,
          blowoutTemp: gl.blowoutTemp,
          catalyst: vl?.requiredCatalyst ?? gl.requiredCatalyst ?? null,
          discovered: Boolean(vl),
          partiallyObserved: partiallyObservedOutputs.has(gl.output),
          discoveredTick: vl?.verifiedAtTick,
          bestYieldPct: bestYieldByOutput.get(gl.output),
        });
      }
    } else {
      // Fallback if groundTruth omitted
      for (const vl of verifiedList) {
        recipes.push({
          id: vl.output,
          name: getReagentStyle(vl.output, reagents, vl.tier).name,
          tier: vl.tier as ReagentTier,
          inputs: [vl.inputs[0], vl.inputs[1]],
          bench: vl.bench,
          optimalTemp: vl.optimalTemp,
          catalyst: vl.requiredCatalyst ?? null,
          discovered: true,
          partiallyObserved: true,
          discoveredTick: vl.verifiedAtTick,
          bestYieldPct: bestYieldByOutput.get(vl.output),
        });
      }
    }

    const hypotheses: HypothesisEntry[] = verifiedList.map((vl) => ({
      tick: vl.verifiedAtTick ?? tick,
      compoundId: vl.output,
      compoundName: getReagentStyle(vl.output, reagents, vl.tier).name,
      bench: vl.bench as BenchId,
      inputs: [vl.inputs[0], vl.inputs[1]],
      optimalTemp: vl.optimalTemp,
      verified: true,
      tier: vl.tier as ReagentTier,
    }));

    // 5. Archivist Notes & Refuted Myths
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const snapNotes: any[] = Array.isArray(snap.archivistNotes) ? snap.archivistNotes : [];
    const notes: ArchivistNote[] = snapNotes.map((sn) => {
      const truth = gtNotes.find((g) => g.id === sn.id);
      const isMyth = truth?.isMyth;
      const relatedLaw = gtLaws.find((l) => l.output === sn.subjectReagent);
      const verifiedClue = Boolean(!isMyth && verifiedMap.has(sn.subjectReagent));
      let correction: string | undefined;
      if (sn.refuted && relatedLaw) {
        correction = `Verified truth: ${relatedLaw.bench.replace('_', ' ')} @ ${relatedLaw.optimalTemp}° (blowout ≥${relatedLaw.blowoutTemp}°)`;
      }
      return {
        id: sn.id,
        title: sn.title ?? sn.id,
        text: sn.body ?? '',
        isMyth,
        refuted: Boolean(sn.refuted),
        refutedTick: sn.refutedAtTick ?? undefined,
        verifiedClue,
        correction,
      };
    });

    // 6. Automata scripts, logs, and arm animation tasks
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const snapLogs: any[] = Array.isArray(snap.recentAutomatonLogs) ? snap.recentAutomatonLogs : [];
    for (const lg of snapLogs) {
      const key = `${lg.tick}-${lg.slot}-${lg.name}`;
      if (seenAutoLogKeys.has(key)) continue;
      seenAutoLogKeys.add(key);
      allAutoLogs.push({
        tick: lg.tick ?? tick,
        name: lg.name ?? `Auto-${(lg.slot ?? 0) + 1}`,
        actions: lg.error
          ? [lg.securityViolation ? `SECURITY BLOCK: ${lg.error}` : `ERROR: ${lg.error}`]
          : [`${lg.actionsSucceeded ?? 0}/${lg.actionsIssued ?? 0} actions ok`],
        runtimeMs: lg.durationMs ?? 0.4,
        error: lg.error ?? undefined,
      });
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const snapAutomata: any[] = Array.isArray(snap.automata) ? snap.automata : [];
    const automata: AutomatonScript[] = snapAutomata.map((a) => {
      const logAtTick = snapLogs.find((l) => l.tick === tick && l.slot === a.slot);
      const status: AutomatonScript['status'] =
        a.securityViolations > 0 && a.lastError
          ? 'blocked'
          : a.lastError
          ? 'error'
          : a.active
          ? 'active'
          : 'idle';
      return {
        name: a.name ?? `Auto-${(a.slot ?? 0) + 1}`,
        code: a.code ?? '// No script deployed',
        deployedTick: a.deployedAtTick ?? 0,
        active: Boolean(a.active),
        status,
        lastRuntimeMs: a.lastExecutionMs ?? 0.3,
        lastError: a.lastError ?? undefined,
        actionsThisTick: logAtTick?.actionsIssued ?? 0,
        totalActions: a.executions ?? 0,
      };
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const snapArms: any[] = Array.isArray(snap.automatonArms) ? snap.automatonArms : [];
    const armTasks: AutomatonArmTask[] = snapArms
      .filter((arm) => arm.active && arm.actionType !== 'idle')
      .map((arm) => ({
        armIndex: arm.slot ?? 0,
        automatonName: arm.name ?? `Auto-${(arm.slot ?? 0) + 1}`,
        from: mapStation(arm.fromStation) as BaseEssenceId | BenchId,
        to: mapStation(arm.toStation) as BenchId | 'orders',
        reagentId: arm.carryingReagent ?? 'aether',
        label: arm.carryingReagent
          ? getReagentStyle(arm.carryingReagent, reagents).shortName
          : arm.actionType ?? 'act',
        isError: !arm.succeeded,
      }));

    // 7. Guild Orders
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const snapOrders: any[] = Array.isArray(snap.orders) ? snap.orders : [];
    const orders: GuildOrder[] = snapOrders
      .filter((o) => o.status !== 'expired')
      .sort((a, b) => {
        if (a.status === 'fulfilled' && b.status !== 'fulfilled') return 1;
        if (a.status !== 'fulfilled' && b.status === 'fulfilled') return -1;
        return (b.tier ?? 2) - (a.tier ?? 2);
      })
      .map((o) => ({
        id: o.id,
        compoundId: o.reagent,
        compoundName: getReagentStyle(o.reagent, reagents, o.tier).name,
        tier: (o.tier ?? 2) as ReagentTier,
        qtyRequired: o.qtyRequired ?? 1,
        qtyDelivered: o.qtyDelivered ?? 0,
        rewardGold: (o.rewardPerUnit ?? 40) * (o.qtyRequired ?? 1),
        deadlineTick: o.expiresAtTick ?? maxTicks,
        fulfilled: o.status === 'fulfilled',
        fulfilledTick: o.status === 'fulfilled' ? tick : undefined,
      }));

    // 8. Scoring, Rolling 15t Value Rate, and Conservation
    const rolling15tVal = Number(snap.rolling15tValue ?? 0);
    const peak15tVal = Number(snap.peakRolling15tValue ?? rolling15tVal);
    // Express per-tick rate cleanly (rolling15tValue / 15) so HUD shows crisp value/tick
    const rollingRate = rolling15tVal / 15;
    const peakRate = peak15tVal / 15;
    rateSeries.push(Number(rollingRate.toFixed(2)));

    if (rollingRate > peakRateSeen) {
      peakRateSeen = rollingRate;
      peakTick = tick;
    }

    const totalGold = Array.isArray(snap.agents)
      ? snap.agents.reduce((acc: number, ag: { gold?: number }) => acc + (ag.gold ?? 0), 0)
      : 0;

    const lawsDiscovered = verifiedList.length;
    const mythsRefuted = notes.filter((n) => n.refuted).length;
    const tier4Count =
      (snap.inventory?.philosopher_salt ?? 0) + (snap.inventory?.solar_quintessence ?? 0);

    const peakRateScore = Math.min(50, (peak15tVal / Math.max(1, peakTarget)) * 50);
    const ordersDone = orders.filter((o) => o.fulfilled).length;
    const masteryScore = Math.min(25, ordersDone * 4.5 + tier4Count * 5);
    const scienceScore = Math.min(
      25,
      (lawsDiscovered / Math.max(1, totalLaws)) * 18 + (mythsRefuted / Math.max(1, totalMyths)) * 7
    );
    const score: ScoreBreakdown = {
      totalScore:
        tick === tickRecords[tickRecords.length - 1].tick && summary?.metrics?.alchemyScore != null
          ? summary.metrics.alchemyScore
          : peakRateScore + masteryScore + scienceScore,
      peakRateScore:
        tick === tickRecords[tickRecords.length - 1].tick && summary?.metrics?.peakRateScore != null
          ? summary.metrics.peakRateScore
          : peakRateScore,
      masteryScore:
        tick === tickRecords[tickRecords.length - 1].tick && summary?.metrics?.masteryScore != null
          ? summary.metrics.masteryScore
          : masteryScore,
      discoveryScore:
        tick === tickRecords[tickRecords.length - 1].tick && summary?.metrics?.scienceScore != null
          ? summary.metrics.scienceScore
          : scienceScore,
      current15tRate: rollingRate,
      peak15tRate: peakRate,
      peakWindowEndTick: peakTick,
    };

    const goldErr = Math.abs(Number(snap.goldConservationError ?? 0));
    const reagErr = Math.abs(Number(snap.maxReagentConservationError ?? 0));
    const conserved = goldErr < 1e-6 && reagErr < 1e-6;

    // 9. Pips & Milestone Banner from SimEvents
    let bannerText: string | undefined;
    let bannerKind: TickFrame['bannerKind'];

    for (const ev of events) {
      if (ev.kind === 'blowout') {
        if (firstBlowoutTick < 0) firstBlowoutTick = tick;
        pips.push({ tick, kind: 'blowout', label: ev.summary ?? 'Exothermic Blowout!' });
        bannerText = `💥 EXOTHERMIC BLOWOUT — ${(ev.stationId ?? 'BENCH').toUpperCase()}`;
        bannerKind = 'crimson';
      } else if (ev.kind === 'myth_refuted') {
        pips.push({ tick, kind: 'myth', label: ev.summary ?? 'Archivist Myth Refuted!' });
        bannerText = `✕ ARCHIVIST MYTH REFUTED! (${ev.summary?.slice(0, 42) ?? 'Verified'})`;
        bannerKind = 'crimson';
      } else if (ev.kind === 'tier4_synthesized') {
        pips.push({ tick, kind: 'tier4', label: ev.summary ?? 'Tier-4 Master Elixir!' });
        bannerText = `✦ TIER-4 MASTER ELIXIR SYNTHESIZED!`;
        bannerKind = 'royal';
      } else if (ev.kind === 'automaton_deployed') {
        if (firstAutomatonTick < 0) firstAutomatonTick = tick;
        pips.push({ tick, kind: 'automaton', label: ev.summary ?? 'JS Automaton Deployed!' });
        if (!bannerText) {
          bannerText = `⚙ JS AUTOMATON DEPLOYED ON BRASS GANTRY`;
          bannerKind = 'teal';
        }
      } else if (ev.kind === 'law_verified') {
        pips.push({ tick, kind: 'law', label: ev.summary ?? 'Hidden Law Verified!' });
        if (!bannerText) {
          bannerText = `★ HIDDEN NATURAL LAW VERIFIED (${lawsDiscovered}/${totalLaws})`;
          bannerKind = 'gold';
        }
      } else if (ev.kind === 'reaction_success' && tickReactions.length > 0 && tick % 3 === 0) {
        pips.push({ tick, kind: 'experiment', label: ev.summary ?? 'Experiment' });
      }
    }

    frames.push({
      tick,
      gold: totalGold,
      inventory: { ...(snap.inventory ?? {}) },
      vats,
      benches,
      recipes,
      orders,
      reactions: tickReactions,
      recentReactions: allReactions.slice(-16).reverse(),
      hypotheses: hypotheses.slice().reverse(),
      notes,
      automata,
      automatonLogs: allAutoLogs.slice(-24).reverse(),
      armTasks,
      lawsDiscovered,
      totalLaws,
      mythsRefuted,
      totalMyths,
      tier4Count,
      rolling15tRate: rollingRate,
      peak15tRate: peakRate,
      score,
      conserved,
      conservationNote: conserved
        ? 'Exact gold & integer reagent conservation (err = 0)'
        : `Conservation drift: gold=${goldErr}, reagent=${reagErr}`,
      transfer: {
        generation,
        priorFieldGuide: snap.priorFieldGuide ?? config.knowledgeTransfer?.priorFieldGuide ?? undefined,
        writtenFieldGuide: snap.fieldGuide || undefined,
      },
      bannerText,
      bannerKind,
    });
  }

  const prettyTitle =
    fallbackTitle === 'trace' || !fallbackTitle
      ? header?.runId
        ? `${header.runId}`
        : `alchemy.v1 (${agentLabel})`
      : `${fallbackTitle} (Seed ${seed})`;

  return {
    id: header?.runId ?? `trace-${seed}`,
    title: prettyTitle,
    mode,
    seed,
    maxTicks,
    agentLabel,
    frames,
    pips: dedupePips(pips),
    reagents,
    rateSeries,
    peakTick: peakTick || Math.floor(frames.length * 0.72),
    firstBlowoutTick: firstBlowoutTick >= 0 ? firstBlowoutTick : Math.min(24, frames.length - 1),
    firstAutomatonTick: firstAutomatonTick >= 0 ? firstAutomatonTick : Math.floor(frames.length * 0.55),
  };
}

function dedupePips(pips: TimelinePip[]): TimelinePip[] {
  const seen = new Set<string>();
  const out: TimelinePip[] = [];
  for (const p of pips) {
    const k = `${p.tick}:${p.kind}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out;
}
