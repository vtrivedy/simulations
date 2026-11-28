/**
 * Core deterministic ALCHEMY (`alchemy.v1`) simulation engine.
 *
 * Orchestrates:
 *  - Per-seed procedurally permuted hidden chemistry DAG & noisy Archivist notes
 *  - Stepped decision windows (maxTicks=180, windowTicks=15, 12 strategic turns)
 *  - Every-tick hardened JS automaton execution (up to 2 active slots)
 *  - Exact gold conservation + exact integer conservation across all 19 reagents & 4 vats
 *  - Strict zero-leak AgentObservation verification every turn
 *  - Anti-grind 15-tick Peak Rolling Value Rate + Tier-4 Mastery + Science Discovery scoring
 *  - Track B Generational Knowledge Transfer (Gen 1 -> Gen 2 via bounded Field Guide)
 */

import {
  ALL_WORKBENCHES,
  BASE_ESSENCES,
  CATALYSTS,
  ECONOMY,
  REAGENT_BY_ID,
  REAGENT_CATALOG,
  WORKBENCH_NAMES,
  WORKSHOP_TOPOLOGY,
  canonicalPair,
  createAgentDescriptors,
  createDefaultConfig,
  createEmptyEssenceRecord,
  createEmptyReagentRecord,
  isBaseEssenceId,
  isCatalystId,
  isReagentId,
  isWorkbenchId,
  pairKey,
} from './config.ts';
import { assertZeroLeakObservation, checkTickInvariants } from './invariants.ts';
import { generateHiddenChemistry } from './laws.ts';
import { SeededRNG, clamp, round2 } from './prng.ts';
import { executeAutomatonTick } from './sandbox.ts';
import { computeAlchemyScore } from './scoring.ts';
import { ALCHEMY_SCHEMA_VERSION } from './types.ts';
import type {
  ActionResult,
  AgentAction,
  AgentDescriptor,
  AgentObservation,
  AgentState,
  ArchivistNoteTruth,
  AutomatonAction,
  AutomatonArmAnimation,
  AutomatonLogEntry,
  AutomatonSlotState,
  AutomatonStateView,
  BaseEssenceId,
  CatalystId,
  ExperimentRecord,
  GuildOrder,
  GuildTreasury,
  HiddenChemistry,
  InvariantReport,
  InvariantViolation,
  LabMessage,
  MetaAction,
  Policy,
  PublicArchivistNote,
  ReagentConservationLedger,
  ReagentId,
  RunMetrics,
  ScenarioConfig,
  SimEvent,
  StationId,
  SyncPolicy,
  SynthesisLaw,
  SynthesisOutputId,
  TempDeltaHint,
  ThermalCue,
  TraceRecord,
  TurnResponse,
  VatConservationLedger,
  VatState,
  VerifiedLawRecord,
  WorkbenchId,
  WorkbenchState,
  WorkshopAction,
  WorldSnapshot,
} from './types.ts';

export interface RunEpisodeResult {
  metrics: RunMetrics;
  invariants: InvariantReport;
  traces: TraceRecord[];
  finalSnapshot: WorldSnapshot;
}

const META_ACTION_TYPES = new Set<MetaAction['type']>([
  'deploy_automaton',
  'remove_automaton',
  'submit_hypothesis',
  'refute_myth',
  'write_field_guide',
]);

function isMetaAction(a: AgentAction): a is MetaAction {
  return META_ACTION_TYPES.has(a.type as MetaAction['type']);
}

export class AlchemyEngine {
  readonly config: ScenarioConfig;
  readonly runId: string;
  readonly hidden: HiddenChemistry;
  readonly descriptors: AgentDescriptor[];

  private rng: SeededRNG;
  private lawByPair: Map<string, SynthesisLaw>;
  private lawByOutput: Map<SynthesisOutputId, SynthesisLaw>;
  private noteById: Map<string, ArchivistNoteTruth>;

  private tick = 0;
  private eventCounter = 0;
  private expCounter = 0;
  private orderCounter = 0;
  private msgCounter = 0;

  private initialTotalGold = 0;
  private agents: AgentState[] = [];
  private treasury: GuildTreasury;
  private inventory: Record<ReagentId, number>;
  private reagentLedger: ReagentConservationLedger;
  private vatLedger: VatConservationLedger;
  private vats: Record<BaseEssenceId, VatState>;
  private benches: Record<WorkbenchId, WorkbenchState>;
  private orders: GuildOrder[] = [];
  private refutedNotes = new Map<string, number>(); // noteId -> tick
  private testedSubjects = new Set<SynthesisOutputId>();
  private verifiedLaws = new Map<SynthesisOutputId, VerifiedLawRecord>();
  private allExperiments: ExperimentRecord[] = [];
  private automata: AutomatonSlotState[] = [];
  private automatonLogs: AutomatonLogEntry[] = [];
  private lastArmAnimations: AutomatonArmAnimation[] = [];
  private messages: LabMessage[] = [];
  private fieldGuide = '';
  private priorFieldGuide: string | null = null;

  // Value-rate & metrics accumulators
  private tickValueHistory: number[] = [];
  private rolling15tHistory: number[] = [];
  private peakRolling15tValue = 0;
  private currentTickValue = 0;
  private currentTickTier1SellValue = 0;

  private falseHypotheses = 0;
  private falseMythRefutations = 0;
  private totalBlowouts = 0;
  private ordersFulfilledCount = 0;
  private weightedOrderPoints = 0;
  private tier2Produced = 0;
  private tier3Produced = 0;
  private tier4Produced = 0;
  private uniqueTier3 = new Set<ReagentId>();
  private uniqueTier4 = new Set<ReagentId>();
  private ticksToFirstTier2: number | null = null;
  private ticksToFirstTier3: number | null = null;
  private ticksToFirstTier4: number | null = null;
  private automatonDeployments = 0;
  private automatonTicksActive = 0;
  private automatonActionsExecuted = 0;
  private automatonErrors = 0;
  private automatonSecurityBlocks = 0;

  // Invariant tracking
  private invariantViolations: InvariantViolation[] = [];
  private invariantChecksRun = 0;
  private maxGoldErr = 0;
  private maxReagentErr = 0;
  private maxVatErr = 0;
  private zeroLeakChecksPassed = 0;

  // Per-window queued manual workshop actions per agent
  private manualQueues = new Map<string, WorkshopAction[]>();

  // Trace buffer
  private traces: TraceRecord[] = [];

  constructor(configOverrides: Partial<ScenarioConfig> = {}, runId?: string) {
    this.config = createDefaultConfig(configOverrides);
    this.runId =
      runId ??
      `alchemy-s${this.config.seed}-g${this.config.knowledgeTransfer.generation}`;
    this.rng = new SeededRNG(this.config.seed * 31337 + 17);
    this.hidden = generateHiddenChemistry(
      this.config.seed,
      this.config.dynamics.enableMyths
    );

    this.lawByPair = new Map();
    this.lawByOutput = new Map();
    for (const law of this.hidden.laws) {
      this.lawByPair.set(pairKey(law.inputs[0], law.inputs[1]), law);
      this.lawByOutput.set(law.output, law);
    }
    this.noteById = new Map();
    for (const note of this.hidden.archivistNotes) {
      this.noteById.set(note.id, note);
    }

    // Prior field guide (Gen 2)
    if (
      this.config.knowledgeTransfer.priorFieldGuide &&
      this.config.knowledgeTransfer.priorFieldGuide.length > 0
    ) {
      this.priorFieldGuide = this.config.knowledgeTransfer.priorFieldGuide.slice(
        0,
        this.config.knowledgeTransfer.maxFieldGuideChars
      );
    }

    // Agents
    this.descriptors = createAgentDescriptors(this.config);
    this.agents = this.descriptors.map((d) => ({
      id: d.id,
      name: d.name,
      role: d.role,
      color: d.color,
      gold: this.config.startingGold,
      experimentsRun: 0,
      lawsVerified: 0,
      mythsRefuted: 0,
      ordersFulfilled: 0,
      automataDeployed: 0,
      lastActionSummary: 'Initialized workshop',
    }));
    this.initialTotalGold = this.agents.reduce((s, a) => s + a.gold, 0);

    this.treasury = {
      netBalance: 0,
      orderPayoutsPaid: 0,
      reagentSalesPaid: 0,
      hypothesisGrantsPaid: 0,
      mythGrantsPaid: 0,
      apothecaryPurchasesReceived: 0,
      repairFeesReceived: 0,
      upgradeFeesReceived: 0,
    };

    // Inventory & conservation ledgers
    this.inventory = createEmptyReagentRecord();
    this.reagentLedger = {
      initialStock: createEmptyReagentRecord(),
      gathered: createEmptyReagentRecord(),
      purchased: createEmptyReagentRecord(),
      producedByReaction: createEmptyReagentRecord(),
      producedAsByproduct: createEmptyReagentRecord(),
      consumedByReaction: createEmptyReagentRecord(),
      consumedByAssay: createEmptyReagentRecord(),
      deliveredToOrders: createEmptyReagentRecord(),
      soldToMarket: createEmptyReagentRecord(),
    };
    for (const e of BASE_ESSENCES) {
      this.inventory[e] = ECONOMY.startingEssenceQty;
      this.reagentLedger.initialStock[e] = ECONOMY.startingEssenceQty;
    }
    for (const c of CATALYSTS) {
      this.inventory[c] = ECONOMY.startingCatalystQty;
      this.reagentLedger.initialStock[c] = ECONOMY.startingCatalystQty;
    }

    // Vats & vat conservation ledger
    this.vatLedger = {
      initialVat: createEmptyEssenceRecord(),
      regenerated: createEmptyEssenceRecord(),
    };
    this.vats = {} as Record<BaseEssenceId, VatState>;
    for (const e of BASE_ESSENCES) {
      this.vats[e] = {
        essence: e,
        qty: ECONOMY.vatInitialQty,
        maxQty: ECONOMY.vatMaxQty,
        assayed: false,
        revealedProps: null,
      };
      this.vatLedger.initialVat[e] = ECONOMY.vatInitialQty;
    }

    // Workbenches
    this.benches = {} as Record<WorkbenchId, WorkbenchState>;
    for (const bId of ALL_WORKBENCHES) {
      this.benches[bId] = {
        id: bId,
        name: WORKBENCH_NAMES[bId],
        level: 1,
        integrity: 100,
        status: 'nominal',
        lastTemp: null,
        lastOutcome: null,
        lastOutput: null,
        lastReactionTick: null,
        blowoutCount: 0,
        reactionsRun: 0,
      };
    }

    // Automata slots (2 slots, initially inactive)
    this.automata = [0, 1].map((slot) => ({
      slot: slot as 0 | 1,
      name: `Automaton-${slot + 1}`,
      ownerAgentId: this.agents[0]!.id,
      code: '',
      active: false,
      deployedAtTick: -1,
      executions: 0,
      errorCount: 0,
      securityViolations: 0,
      lastError: null,
      lastExecutionMs: 0,
      memory: {},
    }));
    this.lastArmAnimations = this.createIdleArms(0);

    // Seed initial Guild Orders (2 Tier-2 + 1 Tier-3 + 1 Tier-4)
    const initEvents: SimEvent[] = [];
    this.ensureOpenOrders(0, initEvents);

    // Emit canonical trace header
    this.traces.push({
      kind: 'header',
      schemaVersion: ALCHEMY_SCHEMA_VERSION,
      runId: this.runId,
      createdAt: new Date(1700000000000 + this.config.seed * 1000).toISOString(),
      config: structuredClone(this.config),
      agents: structuredClone(this.descriptors),
      topology: structuredClone(WORKSHOP_TOPOLOGY),
      reagents: structuredClone(Array.from(REAGENT_CATALOG)),
      groundTruth: structuredClone(this.hidden),
    });

    // Verify tick 0 invariants & emit tick 0 snapshot
    const inv0 = this.runInvariantCheck();
    this.traces.push({
      kind: 'tick',
      tick: 0,
      snapshot: this.buildSnapshot(inv0.goldConservationError, inv0.maxReagentConservationError),
      events: initEvents,
    });
  }

  private nextEventId(): string {
    return `ev-${++this.eventCounter}`;
  }

  private createIdleArms(tick: number): AutomatonArmAnimation[] {
    return this.automata.map((a) => ({
      slot: a.slot,
      name: a.name,
      active: a.active,
      fromStation: a.slot === 0 ? 'vat-aether' : 'crucible',
      toStation: a.slot === 0 ? 'vat-aether' : 'crucible',
      carryingReagent: null,
      actionType: 'idle',
      succeeded: true,
      tick,
    }));
  }

  private getPublicArchivistNotes(): PublicArchivistNote[] {
    return this.hidden.archivistNotes.map((n) => ({
      id: n.id,
      title: n.title,
      body: n.body,
      subjectReagent: n.subjectReagent,
      refuted: this.refutedNotes.has(n.id),
      refutedAtTick: this.refutedNotes.get(n.id) ?? null,
    }));
  }

  /** Build strict zero-leak AgentObservation for a specific agent. */
  buildObservation(agentId: string): AgentObservation {
    const agent = this.agents.find((a) => a.id === agentId);
    if (!agent) {
      throw new Error(`Unknown agentId: ${agentId}`);
    }
    const windowIndex = Math.floor(this.tick / this.config.windowTicks);
    const rolling =
      this.rolling15tHistory.length > 0
        ? this.rolling15tHistory[this.rolling15tHistory.length - 1]!
        : 0;

    // Preserve manual agent experiments (last 20) alongside recent automaton reactions (last 12)
    // so high-frequency automata never evict manual scientific telemetry from AgentObservation.
    const manualExps = this.allExperiments
      .filter((e) => !e.actorId.startsWith('automaton-'))
      .slice(-20);
    const autoExps = this.allExperiments
      .filter((e) => e.actorId.startsWith('automaton-'))
      .slice(-12);
    const recentExperiments = [...manualExps, ...autoExps]
      .sort((a, b) => a.tick - b.tick || a.id.localeCompare(b.id))
      .map((e) => structuredClone(e));

    const obs: AgentObservation = {
      schemaVersion: ALCHEMY_SCHEMA_VERSION,
      tick: this.tick,
      windowIndex,
      maxTicks: this.config.maxTicks,
      windowTicks: this.config.windowTicks,
      generation: this.config.knowledgeTransfer.generation,
      agent: structuredClone(agent),
      teammates: this.agents
        .filter((a) => a.id !== agentId)
        .map((a) => ({ id: a.id, name: a.name, role: a.role, gold: a.gold })),
      inventory: structuredClone(this.inventory),
      vats: structuredClone(this.vats),
      benches: structuredClone(this.benches),
      orders: structuredClone(this.orders.filter((o) => o.status === 'open')),
      archivistNotes: this.getPublicArchivistNotes(),
      verifiedLaws: Array.from(this.verifiedLaws.values()).map((l) => structuredClone(l)),
      recentExperiments,
      automata: this.automata.map((a) => structuredClone(a)),
      recentAutomatonLogs: this.automatonLogs.slice(-12).map((l) => structuredClone(l)),
      priorFieldGuide: this.priorFieldGuide,
      currentFieldGuide: this.fieldGuide,
      recentMessages: this.messages.slice(-10).map((m) => structuredClone(m)),
      rolling15tValue: rolling,
      peakRolling15tValue: this.peakRolling15tValue,
      actionCaps: {
        maxManualActionsPerWindow: this.config.maxManualActionsPerWindow,
        maxHypothesesPerWindow: this.config.maxHypothesesPerWindow,
        maxMythRefutationsPerWindow: this.config.maxMythRefutationsPerWindow,
        maxAutomata: this.config.maxAutomata,
        maxAutomatonActionsPerTick: this.config.maxAutomatonActionsPerTick,
        maxFieldGuideChars: this.config.knowledgeTransfer.maxFieldGuideChars,
      },
    };

    const leaks = assertZeroLeakObservation(obs, this.hidden);
    if (leaks.length > 0) {
      this.invariantViolations.push(...leaks);
    } else {
      this.zeroLeakChecksPassed++;
    }

    return obs;
  }

  /** Build zero-leak state view passed over the JSON membrane to a sandboxed JS automaton. */
  private buildAutomatonStateView(slot: AutomatonSlotState): AutomatonStateView {
    const owner = this.agents.find((a) => a.id === slot.ownerAgentId) ?? this.agents[0]!;
    const vatsView = {} as AutomatonStateView['vats'];
    for (const e of BASE_ESSENCES) {
      vatsView[e] = {
        qty: this.vats[e].qty,
        maxQty: this.vats[e].maxQty,
        assayed: this.vats[e].assayed,
      };
    }
    const benchesView = {} as AutomatonStateView['benches'];
    for (const bId of ALL_WORKBENCHES) {
      const b = this.benches[bId];
      benchesView[bId] = {
        level: b.level,
        integrity: b.integrity,
        status: b.status,
        lastTemp: b.lastTemp,
      };
    }
    return {
      tick: this.tick,
      maxTicks: this.config.maxTicks,
      gold: owner.gold,
      inventory: { ...this.inventory },
      vats: vatsView,
      benches: benchesView,
      orders: this.orders
        .filter((o) => o.status === 'open')
        .map((o) => ({
          id: o.id,
          reagent: o.reagent,
          tier: o.tier,
          qtyRemaining: o.qtyRequired - o.qtyDelivered,
          rewardPerUnit: o.rewardPerUnit,
          expiresAtTick: o.expiresAtTick,
        })),
      discoveredLaws: Array.from(this.verifiedLaws.values()).map((l) => ({
        output: l.output,
        tier: l.tier,
        inputs: [l.inputs[0], l.inputs[1]],
        bench: l.bench,
        optimalTemp: l.optimalTemp,
        requiredCatalyst: l.requiredCatalyst,
      })),
      memory: structuredClone(slot.memory),
    };
  }

  /** Alias for buildObservation (harness interop). */
  getObservation(agentId: string): AgentObservation {
    return this.buildObservation(agentId);
  }

  /**
   * Run a full episode asynchronously with sync or async policies (native LLM harness support).
   */
  async runEpisode(
    policies: Policy | Record<string, Policy>
  ): Promise<RunEpisodeResult> {
    const resolvePolicy = (agentId: string): Policy => {
      if ('decide' in policies && typeof policies.decide === 'function') {
        return policies as Policy;
      }
      const map = policies as Record<string, Policy>;
      const p = map[agentId] ?? Object.values(map)[0];
      if (!p) throw new Error(`No policy supplied for agent ${agentId}`);
      return p;
    };

    const numWindows = Math.ceil(this.config.maxTicks / this.config.windowTicks);
    for (let w = 0; w < numWindows && this.tick < this.config.maxTicks; w++) {
      const responses: Record<string, TurnResponse> = {};
      await Promise.all(
        this.agents.map(async (ag) => {
          const obs = this.buildObservation(ag.id);
          const policy = resolvePolicy(ag.id);
          const t0 = performance.now();
          const resp = await policy.decide(obs);
          const elapsed = round2(performance.now() - t0);
          responses[ag.id] = {
            ...resp,
            latencyMs: resp.latencyMs ?? elapsed,
          };
        })
      );
      this.stepWindow(responses);
    }

    return this.finalize();
  }

  /**
   * Synchronous convenience runner for fast deterministic scripted baselines.
   */
  runEpisodeSync(
    policies: SyncPolicy | Record<string, SyncPolicy>
  ): RunEpisodeResult {
    const resolvePolicy = (agentId: string): SyncPolicy => {
      if ('decide' in policies && typeof policies.decide === 'function') {
        return policies as SyncPolicy;
      }
      const map = policies as Record<string, SyncPolicy>;
      const p = map[agentId] ?? Object.values(map)[0];
      if (!p) throw new Error(`No policy supplied for agent ${agentId}`);
      return p;
    };

    const numWindows = Math.ceil(this.config.maxTicks / this.config.windowTicks);
    for (let w = 0; w < numWindows && this.tick < this.config.maxTicks; w++) {
      const responses: Record<string, TurnResponse> = {};
      for (const ag of this.agents) {
        const obs = this.buildObservation(ag.id);
        const policy = resolvePolicy(ag.id);
        const t0 = performance.now();
        const resp = policy.decide(obs);
        const elapsed = round2(performance.now() - t0);
        responses[ag.id] = {
          ...resp,
          latencyMs: resp.latencyMs ?? elapsed,
        };
      }
      this.stepWindow(responses);
    }

    return this.finalize();
  }

  /**
   * Execute one full decision window (`windowTicks` ticks) given turn responses for all agents.
   * Useful for async LLM harnesses that collect turn responses externally between windows.
   */
  stepWindow(responses: Record<string, TurnResponse>): {
    turnEvents: SimEvent[];
    tickSnapshots: WorldSnapshot[];
  } {
    const windowIndex = Math.floor(this.tick / this.config.windowTicks);
    const windowMetaEvents: SimEvent[] = [];

    // 1. Process TurnResponses: log messages, execute meta-actions immediately, queue manual actions
    for (const ag of this.agents) {
      const obs = this.buildObservation(ag.id);
      const resp = responses[ag.id] ?? { actions: [] };
      const actions = Array.isArray(resp.actions) ? resp.actions : [];
      const results: ActionResult[] = [];

      // Record lab messages
      const msgs = Array.isArray(resp.messages) ? resp.messages : [];
      for (const text of msgs.slice(0, 3)) {
        if (typeof text === 'string' && text.trim().length > 0) {
          this.messages.push({
            id: `msg-${++this.msgCounter}`,
            tick: this.tick,
            fromAgentId: ag.id,
            text: text.trim().slice(0, 400),
          });
        }
      }

      let hypothesesUsed = 0;
      let refutationsUsed = 0;
      const manualQueue: WorkshopAction[] = [];

      for (const act of actions) {
        if (!act || typeof act !== 'object' || typeof act.type !== 'string') continue;

        if (isMetaAction(act)) {
          if (act.type === 'submit_hypothesis') {
            if (hypothesesUsed >= this.config.maxHypothesesPerWindow) {
              results.push({
                actionType: 'submit_hypothesis',
                actorId: ag.id,
                tick: this.tick,
                ok: false,
                message: `Hypothesis cap (${this.config.maxHypothesesPerWindow}/window) reached`,
              });
              continue;
            }
            hypothesesUsed++;
          } else if (act.type === 'refute_myth') {
            if (refutationsUsed >= this.config.maxMythRefutationsPerWindow) {
              results.push({
                actionType: 'refute_myth',
                actorId: ag.id,
                tick: this.tick,
                ok: false,
                message: `Myth refutation cap (${this.config.maxMythRefutationsPerWindow}/window) reached`,
              });
              continue;
            }
            refutationsUsed++;
          }
          const res = this.executeMetaAction(ag, act, windowMetaEvents);
          results.push(res);
        } else {
          if (manualQueue.length < this.config.maxManualActionsPerWindow) {
            manualQueue.push(act as WorkshopAction);
            results.push({
              actionType: act.type,
              actorId: ag.id,
              tick: this.tick,
              ok: true,
              message: `Queued manual action #${manualQueue.length} for execution in window ${windowIndex}`,
            });
          } else {
            results.push({
              actionType: act.type,
              actorId: ag.id,
              tick: this.tick,
              ok: false,
              message: `Manual workshop action cap (${this.config.maxManualActionsPerWindow}/window) reached`,
            });
          }
        }
      }

      this.manualQueues.set(ag.id, manualQueue);

      this.traces.push({
        kind: 'turn',
        tick: this.tick,
        windowIndex,
        agentId: ag.id,
        observation: obs,
        privateNotes: (resp.privateNotes ?? '').slice(0, 2000),
        messages: msgs.slice(0, 3),
        actions,
        actionResults: results,
        latencyMs: resp.latencyMs ?? 0,
        usage: resp.usage,
      });
    }

    // 2. Advance `windowTicks` ticks (capped at maxTicks)
    const tickSnapshots: WorldSnapshot[] = [];
    const targetEnd = Math.min(this.config.maxTicks, this.tick + this.config.windowTicks);
    let carriedMetaEvents = windowMetaEvents;

    while (this.tick < targetEnd) {
      const snap = this.advanceSingleTick(carriedMetaEvents);
      carriedMetaEvents = [];
      tickSnapshots.push(snap);
    }

    return { turnEvents: windowMetaEvents, tickSnapshots };
  }

  private advanceSingleTick(initialEvents: SimEvent[]): WorldSnapshot {
    this.tick++;
    const events: SimEvent[] = [...initialEvents];
    this.currentTickValue = 0;
    this.currentTickTier1SellValue = 0;

    // 1. Regenerate essence vats (conserved in vatLedger)
    for (const e of BASE_ESSENCES) {
      const vat = this.vats[e];
      const baseRegen = this.hidden.essences[e].baseRegen;
      const regen = Math.max(1, Math.round(baseRegen * this.config.dynamics.vatRegenScale));
      const space = vat.maxQty - vat.qty;
      const added = Math.min(space, regen);
      if (added > 0) {
        vat.qty += added;
        this.vatLedger.regenerated[e] += added;
      }
    }

    // Per-tick station usage locks (1 gather per vat, 1 react per bench per tick)
    const usedBenches = new Set<WorkbenchId>();
    const gatheredVats = new Set<BaseEssenceId>();

    // 2. Execute 1 queued manual workshop action per agent this tick
    for (const ag of this.agents) {
      const q = this.manualQueues.get(ag.id);
      if (q && q.length > 0) {
        const nextAct = q.shift()!;
        const res = this.executeWorkshopAction(
          ag,
          ag.id,
          nextAct,
          usedBenches,
          gatheredVats,
          events
        );
        ag.lastActionSummary = res.message;
      }
    }

    // 3. Execute all active sandboxed JS automata this tick
    const armStates: AutomatonArmAnimation[] = [];
    for (const slot of this.automata) {
      if (!slot.active || slot.code.trim().length === 0) {
        armStates.push({
          slot: slot.slot,
          name: slot.name,
          active: false,
          fromStation: slot.slot === 0 ? 'vat-aether' : 'crucible',
          toStation: slot.slot === 0 ? 'vat-aether' : 'crucible',
          carryingReagent: null,
          actionType: 'idle',
          succeeded: true,
          tick: this.tick,
        });
        continue;
      }

      this.automatonTicksActive++;
      slot.executions++;
      const owner =
        this.agents.find((a) => a.id === slot.ownerAgentId) ?? this.agents[0]!;
      const stateView = this.buildAutomatonStateView(slot);

      const execRes = executeAutomatonTick(slot.code, stateView, {
        timeoutMs: this.config.automatonTimeoutMs,
        maxLoopOps: this.config.automatonMaxLoopOps,
        maxActions: this.config.maxAutomatonActionsPerTick,
        maxCodeChars: this.config.maxAutomatonCodeChars,
      });

      slot.lastExecutionMs = execRes.durationMs;

      if (!execRes.ok) {
        slot.errorCount++;
        slot.lastError = execRes.error;
        this.automatonErrors++;
        if (execRes.securityViolation) {
          slot.securityViolations++;
          this.automatonSecurityBlocks++;
        }
        this.automatonLogs.push({
          tick: this.tick,
          slot: slot.slot,
          name: slot.name,
          actionsIssued: 0,
          actionsSucceeded: 0,
          durationMs: execRes.durationMs,
          error: execRes.error,
          securityViolation: execRes.securityViolation,
        });
        events.push({
          id: this.nextEventId(),
          tick: this.tick,
          kind: execRes.securityViolation
            ? 'automaton_security_block'
            : 'automaton_error',
          actorId: `automaton-${slot.slot}`,
          summary: `${slot.name} ${execRes.securityViolation ? 'security violation' : 'error'}: ${execRes.error ?? 'unknown'}`,
        });
        armStates.push({
          slot: slot.slot,
          name: slot.name,
          active: true,
          fromStation: 'apothecary',
          toStation: 'apothecary',
          carryingReagent: null,
          actionType: 'noop',
          succeeded: false,
          tick: this.tick,
        });
        continue;
      }

      slot.lastError = null;
      let succeededCount = 0;
      let lastArm: AutomatonArmAnimation = {
        slot: slot.slot,
        name: slot.name,
        active: true,
        fromStation: slot.slot === 0 ? 'vat-aether' : 'crucible',
        toStation: slot.slot === 0 ? 'vat-aether' : 'crucible',
        carryingReagent: null,
        actionType: 'idle',
        succeeded: true,
        tick: this.tick,
      };

      for (const autoAct of execRes.actions) {
        this.automatonActionsExecuted++;
        if (autoAct.type === 'set_memory') {
          const nextMem = { ...slot.memory, [autoAct.key]: autoAct.value };
          try {
            const serialized = JSON.stringify(nextMem);
            if (serialized.length <= 4096) {
              slot.memory = JSON.parse(serialized) as Record<string, unknown>;
              succeededCount++;
            }
          } catch {
            // Ignore non-serializable memory
          }
          continue;
        }

        const res = this.executeWorkshopAction(
          owner,
          `automaton-${slot.slot}`,
          autoAct as WorkshopAction,
          usedBenches,
          gatheredVats,
          events
        );
        if (res.ok) succeededCount++;
        lastArm = this.deriveArmAnimation(slot, autoAct, res.ok);
      }

      armStates.push(lastArm);
      this.automatonLogs.push({
        tick: this.tick,
        slot: slot.slot,
        name: slot.name,
        actionsIssued: execRes.actions.length,
        actionsSucceeded: succeededCount,
        durationMs: execRes.durationMs,
        error: null,
        securityViolation: false,
      });
    }
    this.lastArmAnimations = armStates;

    // 4. Expire & replenish Guild Orders
    for (const order of this.orders) {
      if (order.status === 'open' && this.tick >= order.expiresAtTick) {
        order.status = 'expired';
        events.push({
          id: this.nextEventId(),
          tick: this.tick,
          kind: 'order_expired',
          actorId: 'guild',
          stationId: 'guild_desk',
          reagent: order.reagent,
          summary: `Guild Order ${order.id} (${REAGENT_BY_ID[order.reagent].name}) expired`,
        });
      }
    }
    this.ensureOpenOrders(this.tick, events);

    // 5. Update Rolling 15-Tick Peak Value Rate
    const roundedTickVal = round2(this.currentTickValue);
    this.tickValueHistory.push(roundedTickVal);
    const windowStart = Math.max(0, this.tickValueHistory.length - 15);
    let rolling15 = 0;
    for (let i = windowStart; i < this.tickValueHistory.length; i++) {
      rolling15 += this.tickValueHistory[i]!;
    }
    rolling15 = round2(rolling15);
    this.rolling15tHistory.push(rolling15);
    if (rolling15 > this.peakRolling15tValue) {
      this.peakRolling15tValue = rolling15;
    }

    // 6. Verify all invariants every single tick
    const inv = this.runInvariantCheck();
    const snapshot = this.buildSnapshot(
      inv.goldConservationError,
      inv.maxReagentConservationError
    );

    this.traces.push({
      kind: 'tick',
      tick: this.tick,
      snapshot,
      events,
    });

    return snapshot;
  }

  private deriveArmAnimation(
    slot: AutomatonSlotState,
    action: AutomatonAction,
    succeeded: boolean
  ): AutomatonArmAnimation {
    let fromStation: StationId = slot.slot === 0 ? 'vat-aether' : 'crucible';
    let toStation: StationId = fromStation;
    let carrying: ReagentId | null = null;

    if (action.type === 'gather') {
      fromStation = `vat-${action.essence}` as StationId;
      toStation = slot.slot === 0 ? 'crucible' : 'distiller';
      carrying = action.essence;
    } else if (action.type === 'react') {
      fromStation = isBaseEssenceId(action.inputA)
        ? (`vat-${action.inputA}` as StationId)
        : 'apothecary';
      toStation = action.bench;
      carrying = action.inputA;
    } else if (action.type === 'fulfill_order') {
      const ord = this.orders.find((o) => o.id === action.orderId);
      fromStation = 'catalyst_rig';
      toStation = 'guild_desk';
      carrying = ord?.reagent ?? null;
    } else if (action.type === 'sell_reagent') {
      fromStation = 'distiller';
      toStation = 'guild_desk';
      carrying = action.reagent;
    } else if (action.type === 'buy_reagent') {
      fromStation = 'apothecary';
      toStation = 'catalyst_rig';
      carrying = action.reagent;
    } else if (action.type === 'repair_bench' || action.type === 'upgrade_bench') {
      fromStation = 'apothecary';
      toStation = action.bench;
      carrying = null;
    }

    return {
      slot: slot.slot,
      name: slot.name,
      active: true,
      fromStation,
      toStation,
      carryingReagent: carrying,
      actionType: action.type,
      succeeded,
      tick: this.tick,
    };
  }

  private executeMetaAction(
    agent: AgentState,
    action: MetaAction,
    events: SimEvent[]
  ): ActionResult {
    if (action.type === 'deploy_automaton') {
      const slotIdx: 0 | 1 =
        action.slot === 0 || action.slot === 1
          ? action.slot
          : this.automata[0]!.active
            ? 1
            : 0;
      const name =
        typeof action.name === 'string' && action.name.trim().length > 0
          ? action.name.trim().slice(0, 40)
          : `Automaton-${slotIdx + 1}`;
      const code = typeof action.code === 'string' ? action.code : '';
      if (code.trim().length === 0 || code.length > this.config.maxAutomatonCodeChars) {
        return {
          actionType: 'deploy_automaton',
          actorId: agent.id,
          tick: this.tick,
          ok: false,
          message: `Invalid automaton code length (${code.length}, max ${this.config.maxAutomatonCodeChars})`,
        };
      }

      const slot = this.automata[slotIdx]!;
      slot.name = name;
      slot.ownerAgentId = agent.id;
      slot.code = code;
      slot.active = true;
      slot.deployedAtTick = this.tick;
      slot.lastError = null;
      slot.memory = {};

      agent.automataDeployed++;
      this.automatonDeployments++;

      events.push({
        id: this.nextEventId(),
        tick: this.tick,
        kind: 'automaton_deployed',
        actorId: agent.id,
        summary: `${agent.name} deployed JS automaton "${name}" in slot ${slotIdx} (${code.length} chars)`,
        data: { slot: slotIdx, name, codeLength: code.length },
      });
      return {
        actionType: 'deploy_automaton',
        actorId: agent.id,
        tick: this.tick,
        ok: true,
        message: `Deployed automaton "${name}" in slot ${slotIdx}`,
      };
    }

    if (action.type === 'remove_automaton') {
      const slotIdx: 0 | 1 = action.slot === 1 ? 1 : 0;
      const slot = this.automata[slotIdx]!;
      slot.active = false;
      events.push({
        id: this.nextEventId(),
        tick: this.tick,
        kind: 'automaton_removed',
        actorId: agent.id,
        summary: `${agent.name} deactivated automaton slot ${slotIdx} (${slot.name})`,
      });
      return {
        actionType: 'remove_automaton',
        actorId: agent.id,
        tick: this.tick,
        ok: true,
        message: `Deactivated automaton slot ${slotIdx}`,
      };
    }

    if (action.type === 'submit_hypothesis') {
      const law = this.lawByOutput.get(action.output);
      if (!law) {
        this.falseHypotheses++;
        return {
          actionType: 'submit_hypothesis',
          actorId: agent.id,
          tick: this.tick,
          ok: false,
          message: `Unknown synthesis output '${action.output}'`,
        };
      }
      if (this.verifiedLaws.has(action.output)) {
        return {
          actionType: 'submit_hypothesis',
          actorId: agent.id,
          tick: this.tick,
          ok: true,
          message: `Law for ${action.output} is already verified`,
          hypothesisResult: { output: action.output, verified: true },
        };
      }

      const [a, b] = canonicalPair(action.inputA, action.inputB);
      const inputsMatch = a === law.inputs[0] && b === law.inputs[1];
      const benchMatch = action.bench === law.bench;
      const tempMatch =
        typeof action.optimalTemp === 'number' &&
        Number.isFinite(action.optimalTemp) &&
        Math.abs(action.optimalTemp - law.optimalTemp) <= 15;
      const catInput = action.requiredCatalyst ?? null;
      const catMatch = catInput === law.requiredCatalyst;

      if (inputsMatch && benchMatch && tempMatch && catMatch) {
        const record: VerifiedLawRecord = {
          lawId: law.id,
          output: law.output,
          tier: law.tier,
          inputs: [law.inputs[0], law.inputs[1]],
          bench: law.bench,
          optimalTemp: Math.round(action.optimalTemp),
          requiredCatalyst: law.requiredCatalyst,
          verifiedByAgentId: agent.id,
          verifiedAtTick: this.tick,
        };
        this.verifiedLaws.set(law.output, record);
        agent.lawsVerified++;
        // Double-entry research grant
        agent.gold += ECONOMY.hypothesisRewardGold;
        this.treasury.netBalance -= ECONOMY.hypothesisRewardGold;
        this.treasury.hypothesisGrantsPaid += ECONOMY.hypothesisRewardGold;

        events.push({
          id: this.nextEventId(),
          tick: this.tick,
          kind: 'law_verified',
          actorId: agent.id,
          stationId: law.bench,
          reagent: law.output,
          summary: `Verified Law: ${REAGENT_BY_ID[law.output].name} = ${law.inputs[0]} + ${law.inputs[1]} @ ${law.bench} (~${record.optimalTemp}°C) [+${ECONOMY.hypothesisRewardGold}g]`,
          data: { output: law.output, tier: law.tier, bench: law.bench },
        });
        return {
          actionType: 'submit_hypothesis',
          actorId: agent.id,
          tick: this.tick,
          ok: true,
          message: `Hypothesis VERIFIED for ${law.output}! (+${ECONOMY.hypothesisRewardGold}g grant)`,
          hypothesisResult: { output: law.output, verified: true },
        };
      }

      this.falseHypotheses++;
      events.push({
        id: this.nextEventId(),
        tick: this.tick,
        kind: 'hypothesis_rejected',
        actorId: agent.id,
        reagent: law.output,
        summary: `Hypothesis rejected for ${law.output}`,
      });
      return {
        actionType: 'submit_hypothesis',
        actorId: agent.id,
        tick: this.tick,
        ok: false,
        message: `Hypothesis rejected for ${law.output}`,
        hypothesisResult: { output: law.output, verified: false },
      };
    }

    if (action.type === 'refute_myth') {
      const note = this.noteById.get(action.noteId);
      if (!note) {
        this.falseMythRefutations++;
        return {
          actionType: 'refute_myth',
          actorId: agent.id,
          tick: this.tick,
          ok: false,
          message: `Unknown Archivist note '${action.noteId}'`,
          mythResult: { noteId: action.noteId, refuted: false },
        };
      }
      if (this.refutedNotes.has(note.id)) {
        return {
          actionType: 'refute_myth',
          actorId: agent.id,
          tick: this.tick,
          ok: true,
          message: `Note ${note.id} is already refuted`,
          mythResult: { noteId: note.id, refuted: true },
        };
      }
      if (!this.testedSubjects.has(note.subjectReagent)) {
        return {
          actionType: 'refute_myth',
          actorId: agent.id,
          tick: this.tick,
          ok: false,
          message: `Cannot refute ${note.id} without empirical experiment evidence on ${note.subjectReagent}`,
          mythResult: { noteId: note.id, refuted: false },
        };
      }

      if (note.isMyth) {
        this.refutedNotes.set(note.id, this.tick);
        agent.mythsRefuted++;
        agent.gold += ECONOMY.mythRefutationRewardGold;
        this.treasury.netBalance -= ECONOMY.mythRefutationRewardGold;
        this.treasury.mythGrantsPaid += ECONOMY.mythRefutationRewardGold;

        events.push({
          id: this.nextEventId(),
          tick: this.tick,
          kind: 'myth_refuted',
          actorId: agent.id,
          stationId: 'apothecary',
          reagent: note.subjectReagent,
          summary: `MYTH REFUTED (${note.id}: ${note.mythKind}) for ${REAGENT_BY_ID[note.subjectReagent].name}! [+${ECONOMY.mythRefutationRewardGold}g]`,
          data: { noteId: note.id, mythKind: note.mythKind, evidence: action.evidenceSummary.slice(0, 160) },
        });
        return {
          actionType: 'refute_myth',
          actorId: agent.id,
          tick: this.tick,
          ok: true,
          message: `Myth ${note.id} REFUTED! (+${ECONOMY.mythRefutationRewardGold}g grant)`,
          mythResult: { noteId: note.id, refuted: true },
        };
      }

      this.falseMythRefutations++;
      events.push({
        id: this.nextEventId(),
        tick: this.tick,
        kind: 'myth_refutation_failed',
        actorId: agent.id,
        stationId: 'apothecary',
        summary: `False myth refutation on truthful note ${note.id}`,
      });
      return {
        actionType: 'refute_myth',
        actorId: agent.id,
        tick: this.tick,
        ok: false,
        message: `Refutation failed: ${note.id} is NOT a folk myth`,
        mythResult: { noteId: note.id, refuted: false },
      };
    }

    if (action.type === 'write_field_guide') {
      const text = typeof action.text === 'string' ? action.text : '';
      const capped = text.slice(0, this.config.knowledgeTransfer.maxFieldGuideChars);
      this.fieldGuide = capped;
      events.push({
        id: this.nextEventId(),
        tick: this.tick,
        kind: 'field_guide_updated',
        actorId: agent.id,
        stationId: 'apothecary',
        summary: `${agent.name} updated Field Guide (${capped.length} chars)`,
      });
      return {
        actionType: 'write_field_guide',
        actorId: agent.id,
        tick: this.tick,
        ok: true,
        message: `Saved Field Guide (${capped.length}/${this.config.knowledgeTransfer.maxFieldGuideChars} chars)`,
      };
    }

    return {
      actionType: 'noop',
      actorId: agent.id,
      tick: this.tick,
      ok: false,
      message: 'Unsupported meta action',
    };
  }

  private executeWorkshopAction(
    owner: AgentState,
    actorId: string,
    action: WorkshopAction,
    usedBenches: Set<WorkbenchId>,
    gatheredVats: Set<BaseEssenceId>,
    events: SimEvent[]
  ): ActionResult {
    if (action.type === 'noop') {
      return {
        actionType: 'noop',
        actorId,
        tick: this.tick,
        ok: true,
        message: action.reason ?? 'No-op',
      };
    }

    if (action.type === 'gather') {
      if (!isBaseEssenceId(action.essence)) {
        return { actionType: 'gather', actorId, tick: this.tick, ok: false, message: 'Invalid essence' };
      }
      if (gatheredVats.has(action.essence)) {
        return {
          actionType: 'gather',
          actorId,
          tick: this.tick,
          ok: false,
          message: `Vat ${action.essence} already gathered this tick`,
        };
      }
      const vat = this.vats[action.essence];
      const qty = Math.min(ECONOMY.gatherMaxPerTick, vat.qty);
      if (qty <= 0) {
        return {
          actionType: 'gather',
          actorId,
          tick: this.tick,
          ok: false,
          message: `Vat ${action.essence} is empty`,
        };
      }
      gatheredVats.add(action.essence);
      vat.qty -= qty;
      this.inventory[action.essence] += qty;
      this.reagentLedger.gathered[action.essence] += qty;

      events.push({
        id: this.nextEventId(),
        tick: this.tick,
        kind: 'gather',
        actorId,
        stationId: `vat-${action.essence}` as StationId,
        reagent: action.essence,
        summary: `${actorId} gathered ${qty} ${action.essence}`,
        data: { qty },
      });
      return {
        actionType: 'gather',
        actorId,
        tick: this.tick,
        ok: true,
        message: `Gathered ${qty} ${action.essence}`,
      };
    }

    if (action.type === 'assay') {
      if (!isBaseEssenceId(action.essence)) {
        return { actionType: 'assay', actorId, tick: this.tick, ok: false, message: 'Invalid essence' };
      }
      if (this.inventory[action.essence] < 1) {
        return {
          actionType: 'assay',
          actorId,
          tick: this.tick,
          ok: false,
          message: `Need 1 ${action.essence} in inventory to assay`,
        };
      }
      this.inventory[action.essence] -= 1;
      this.reagentLedger.consumedByAssay[action.essence] += 1;

      const props = structuredClone(this.hidden.essences[action.essence]);
      this.vats[action.essence].assayed = true;
      this.vats[action.essence].revealedProps = props;

      events.push({
        id: this.nextEventId(),
        tick: this.tick,
        kind: 'assay',
        actorId,
        stationId: 'apothecary',
        reagent: action.essence,
        summary: `Assayed ${action.essence}: polarity=${props.polarity}, volatility=${props.volatility}, regen=${props.baseRegen}/t`,
        data: { ...props },
      });
      return {
        actionType: 'assay',
        actorId,
        tick: this.tick,
        ok: true,
        message: `Assayed ${action.essence} (polarity=${props.polarity}, volatility=${props.volatility})`,
        assayResult: props,
      };
    }

    if (action.type === 'react') {
      return this.executeReact(owner, actorId, action, usedBenches, events);
    }

    if (action.type === 'fulfill_order') {
      const order = this.orders.find((o) => o.id === action.orderId && o.status === 'open');
      if (!order) {
        return {
          actionType: 'fulfill_order',
          actorId,
          tick: this.tick,
          ok: false,
          message: `Open order '${action.orderId}' not found`,
        };
      }
      const remaining = order.qtyRequired - order.qtyDelivered;
      const available = this.inventory[order.reagent];
      const requested = action.qty ? Math.max(1, Math.floor(action.qty)) : remaining;
      const deliverQty = Math.min(remaining, available, requested);
      if (deliverQty <= 0) {
        return {
          actionType: 'fulfill_order',
          actorId,
          tick: this.tick,
          ok: false,
          message: `Insufficient ${order.reagent} in inventory to fulfill ${order.id}`,
        };
      }

      this.inventory[order.reagent] -= deliverQty;
      this.reagentLedger.deliveredToOrders[order.reagent] += deliverQty;
      order.qtyDelivered += deliverQty;

      const payout = deliverQty * order.rewardPerUnit;
      owner.gold += payout;
      this.treasury.netBalance -= payout;
      this.treasury.orderPayoutsPaid += payout;

      const baseVal = REAGENT_BY_ID[order.reagent].baseValue;
      const orderBonus = Math.max(0, (order.rewardPerUnit - baseVal) * deliverQty);
      this.currentTickValue += orderBonus;

      const tierWeight = order.tier === 4 ? 5 : order.tier === 3 ? 2.5 : 1;
      this.weightedOrderPoints += tierWeight * deliverQty;

      if (order.qtyDelivered >= order.qtyRequired) {
        order.status = 'fulfilled';
        owner.ordersFulfilled++;
        this.ordersFulfilledCount++;
      }

      events.push({
        id: this.nextEventId(),
        tick: this.tick,
        kind: 'order_fulfilled',
        actorId,
        stationId: 'guild_desk',
        reagent: order.reagent,
        summary: `${actorId} delivered ${deliverQty} ${REAGENT_BY_ID[order.reagent].name} to ${order.id} (+${payout}g)`,
        data: { orderId: order.id, qty: deliverQty, payout, completed: order.status === 'fulfilled' },
      });
      return {
        actionType: 'fulfill_order',
        actorId,
        tick: this.tick,
        ok: true,
        message: `Delivered ${deliverQty} ${order.reagent} to ${order.id} (+${payout}g)`,
      };
    }

    if (action.type === 'sell_reagent') {
      if (!isReagentId(action.reagent)) {
        return { actionType: 'sell_reagent', actorId, tick: this.tick, ok: false, message: 'Invalid reagent' };
      }
      const qty = Math.min(this.inventory[action.reagent], Math.max(1, Math.floor(action.qty)));
      if (qty <= 0) {
        return {
          actionType: 'sell_reagent',
          actorId,
          tick: this.tick,
          ok: false,
          message: `No ${action.reagent} to sell`,
        };
      }
      const meta = REAGENT_BY_ID[action.reagent];
      const payout = qty * meta.sellPrice;
      this.inventory[action.reagent] -= qty;
      this.reagentLedger.soldToMarket[action.reagent] += qty;
      owner.gold += payout;
      this.treasury.netBalance -= payout;
      this.treasury.reagentSalesPaid += payout;

      // Anti-grind value rate contribution: Tier-1 direct sales capped tightly per tick;
      // Tier-2/3/4 synthesis value-added was already credited on reaction (add small market bonus).
      if (meta.tier === 1) {
        const room = Math.max(0, ECONOMY.tier1SellValueCapPerTick - this.currentTickTier1SellValue);
        const addVal = Math.min(room, payout);
        this.currentTickTier1SellValue += addVal;
        this.currentTickValue += addVal;
      } else if (meta.tier >= 2) {
        this.currentTickValue += Math.round(payout * 0.15);
      }

      return {
        actionType: 'sell_reagent',
        actorId,
        tick: this.tick,
        ok: true,
        message: `Sold ${qty} ${action.reagent} (+${payout}g)`,
      };
    }

    if (action.type === 'buy_reagent') {
      if (!isCatalystId(action.reagent) && !isBaseEssenceId(action.reagent)) {
        return {
          actionType: 'buy_reagent',
          actorId,
          tick: this.tick,
          ok: false,
          message: `Cannot purchase ${String(action.reagent)} from Apothecary`,
        };
      }
      const qty = Math.max(1, Math.min(20, Math.floor(action.qty)));
      const unitCost = REAGENT_BY_ID[action.reagent].buyPrice ?? ECONOMY.catalystCost;
      const totalCost = qty * unitCost;
      if (owner.gold < totalCost) {
        return {
          actionType: 'buy_reagent',
          actorId,
          tick: this.tick,
          ok: false,
          message: `Insufficient gold (${owner.gold} < ${totalCost})`,
        };
      }
      owner.gold -= totalCost;
      this.treasury.netBalance += totalCost;
      this.treasury.apothecaryPurchasesReceived += totalCost;
      this.inventory[action.reagent] += qty;
      this.reagentLedger.purchased[action.reagent] += qty;

      return {
        actionType: 'buy_reagent',
        actorId,
        tick: this.tick,
        ok: true,
        message: `Bought ${qty} ${action.reagent} (-${totalCost}g)`,
      };
    }

    if (action.type === 'repair_bench') {
      if (!isWorkbenchId(action.bench)) {
        return { actionType: 'repair_bench', actorId, tick: this.tick, ok: false, message: 'Invalid bench' };
      }
      const bench = this.benches[action.bench];
      if (bench.integrity >= 100) {
        return { actionType: 'repair_bench', actorId, tick: this.tick, ok: false, message: `${action.bench} already at 100% integrity` };
      }
      if (owner.gold < ECONOMY.repairBenchCost) {
        return {
          actionType: 'repair_bench',
          actorId,
          tick: this.tick,
          ok: false,
          message: `Need ${ECONOMY.repairBenchCost}g to repair ${action.bench}`,
        };
      }
      owner.gold -= ECONOMY.repairBenchCost;
      this.treasury.netBalance += ECONOMY.repairBenchCost;
      this.treasury.repairFeesReceived += ECONOMY.repairBenchCost;
      bench.integrity = Math.min(100, bench.integrity + ECONOMY.repairBenchRestore);
      bench.status =
        bench.integrity >= ECONOMY.benchDamagedThreshold ? 'nominal' : 'damaged';

      events.push({
        id: this.nextEventId(),
        tick: this.tick,
        kind: 'bench_repaired',
        actorId,
        stationId: action.bench,
        summary: `${actorId} repaired ${bench.name} to ${bench.integrity}% (-${ECONOMY.repairBenchCost}g)`,
      });
      return {
        actionType: 'repair_bench',
        actorId,
        tick: this.tick,
        ok: true,
        message: `Repaired ${action.bench} to ${bench.integrity}%`,
      };
    }

    if (action.type === 'upgrade_bench') {
      if (!isWorkbenchId(action.bench)) {
        return { actionType: 'upgrade_bench', actorId, tick: this.tick, ok: false, message: 'Invalid bench' };
      }
      const bench = this.benches[action.bench];
      if (bench.level >= 3) {
        return { actionType: 'upgrade_bench', actorId, tick: this.tick, ok: false, message: `${action.bench} already at max level 3` };
      }
      const cost =
        bench.level === 1 ? ECONOMY.upgradeLevel2Cost : ECONOMY.upgradeLevel3Cost;
      if (owner.gold < cost) {
        return {
          actionType: 'upgrade_bench',
          actorId,
          tick: this.tick,
          ok: false,
          message: `Need ${cost}g to upgrade ${action.bench} to Level ${bench.level + 1}`,
        };
      }
      owner.gold -= cost;
      this.treasury.netBalance += cost;
      this.treasury.upgradeFeesReceived += cost;
      bench.level = (bench.level + 1) as 2 | 3;
      bench.integrity = 100;
      bench.status = 'nominal';

      events.push({
        id: this.nextEventId(),
        tick: this.tick,
        kind: 'bench_upgraded',
        actorId,
        stationId: action.bench,
        summary: `${actorId} upgraded ${bench.name} to Level ${bench.level} (-${cost}g)`,
        data: { bench: action.bench, level: bench.level },
      });
      return {
        actionType: 'upgrade_bench',
        actorId,
        tick: this.tick,
        ok: true,
        message: `Upgraded ${action.bench} to Level ${bench.level}`,
      };
    }

    return { actionType: 'noop', actorId, tick: this.tick, ok: false, message: 'Unknown action' };
  }

  private executeReact(
    owner: AgentState,
    actorId: string,
    action: Extract<WorkshopAction, { type: 'react' }>,
    usedBenches: Set<WorkbenchId>,
    events: SimEvent[]
  ): ActionResult {
    if (!isWorkbenchId(action.bench) || !isReagentId(action.inputA) || !isReagentId(action.inputB)) {
      return { actionType: 'react', actorId, tick: this.tick, ok: false, message: 'Invalid bench or reagent' };
    }
    if (usedBenches.has(action.bench)) {
      return { actionType: 'react', actorId, tick: this.tick, ok: false, message: `${action.bench} already operated this tick` };
    }
    const bench = this.benches[action.bench];
    if (bench.status !== 'nominal' || bench.integrity < ECONOMY.benchDamagedThreshold) {
      return {
        actionType: 'react',
        actorId,
        tick: this.tick,
        ok: false,
        message: `${bench.name} is ${bench.status} (integrity ${bench.integrity}%) — repair required`,
      };
    }

    const catalyst: CatalystId | null =
      action.catalyst && isCatalystId(action.catalyst) ? action.catalyst : null;

    // Check reagent availability (handle inputA === inputB carefully!)
    const needed = new Map<ReagentId, number>();
    needed.set(action.inputA, (needed.get(action.inputA) ?? 0) + 1);
    needed.set(action.inputB, (needed.get(action.inputB) ?? 0) + 1);
    if (catalyst) {
      needed.set(catalyst, (needed.get(catalyst) ?? 0) + 1);
    }
    for (const [r, qty] of needed.entries()) {
      if (this.inventory[r] < qty) {
        return {
          actionType: 'react',
          actorId,
          tick: this.tick,
          ok: false,
          message: `Insufficient ${r} (need ${qty}, have ${this.inventory[r]})`,
        };
      }
    }

    // Consume inputs strictly in ledger
    usedBenches.add(action.bench);
    for (const [r, qty] of needed.entries()) {
      this.inventory[r] -= qty;
      this.reagentLedger.consumedByReaction[r] += qty;
    }

    const temp = clamp(Math.round(action.temp), ECONOMY.minTemp, ECONOMY.maxTemp);
    bench.lastTemp = temp;
    bench.lastReactionTick = this.tick;
    bench.reactionsRun++;
    owner.experimentsRun++;

    const law = this.lawByPair.get(pairKey(action.inputA, action.inputB)) ?? null;
    if (law) {
      this.testedSubjects.add(law.output);
    }

    let outcome: ExperimentRecord['outcome'];
    let outputReagent: ReagentId | null = null;
    let yieldQty = 0;
    let yieldEfficiency = 0;
    let tempDeltaHint: TempDeltaHint = 'inert_mixture';
    let thermalCue: ThermalCue = 'no_reaction';
    let measuredEnthalpyShiftC = 0;
    let benchMismatchHint: ExperimentRecord['benchMismatchHint'] = 'no_reaction';
    let catalystHint: ExperimentRecord['catalystHint'] = 'not_needed';
    let byproduct: ExperimentRecord['byproduct'] = null;
    let byproductQty = 0;
    let benchDamage = 0;

    if (!law) {
      outcome = 'inert_mixture';
      byproduct = 'alchemical_slag';
      byproductQty = 1;
    } else if (law.bench !== action.bench) {
      outcome = 'wrong_bench';
      benchMismatchHint = 'apparatus_incompatible';
      tempDeltaHint = 'unreadable_wrong_bench';
      thermalCue = 'apparatus_fouled';
      byproduct = 'alchemical_slag';
      byproductQty = 1;
      if (temp > 380) {
        benchDamage = Math.round(5 * this.config.dynamics.blowoutDamageScale);
      }
    } else {
      benchMismatchHint = 'ok';
      const delta = temp - law.optimalTemp;
      const absDelta = Math.abs(delta);
      // Nonlinear saturating enthalpy shift with sensor noise (prevents 1-shot algebraic inversion of T*)
      const sensorNoise = round2((this.rng.next() - 0.5) * 8.0);
      measuredEnthalpyShiftC = round2(clamp(38 * Math.tanh(-delta / 85) + sensorNoise, -45, 45));

      // Compute directional hint
      if (temp >= law.blowoutTemp) {
        tempDeltaHint = 'critical_overheat_blowout';
        thermalCue = 'thermal_runaway';
      } else if (delta <= -80) {
        tempDeltaHint = 'far_too_cold';
        thermalCue = 'endothermic_stall';
      } else if (delta <= -25) {
        tempDeltaHint = 'too_cold';
        thermalCue = 'endothermic_stall';
      } else if (delta < -8) {
        tempDeltaHint = 'slightly_cold';
        thermalCue = 'gentle_simmer';
      } else if (absDelta <= 8) {
        tempDeltaHint = 'optimal_resonance';
        thermalCue = 'harmonic_hum';
      } else if (delta < 25) {
        tempDeltaHint = 'slightly_hot';
        thermalCue = 'gentle_simmer';
      } else if (delta < 60) {
        tempDeltaHint = 'too_hot';
        thermalCue = 'volatile_boil';
      } else {
        tempDeltaHint = 'dangerously_hot';
        thermalCue = 'volatile_boil';
      }

      if (temp >= law.blowoutTemp) {
        // EXOTHERMIC BLOWOUT!
        outcome = 'blowout';
        byproduct = 'alchemical_slag';
        byproductQty = 1;
        const shieldFactor = bench.level === 3 ? 0.45 : bench.level === 2 ? 0.6 : 1.0;
        const rawDmg = 38 + Math.min(18, Math.floor((temp - law.blowoutTemp) * 0.4));
        benchDamage = Math.max(
          10,
          Math.round(rawDmg * shieldFactor * this.config.dynamics.blowoutDamageScale)
        );
        bench.blowoutCount++;
        this.totalBlowouts++;
      } else if (law.requiredCatalyst !== null && catalyst !== law.requiredCatalyst) {
        outcome = catalyst === null ? 'missing_catalyst' : 'wrong_catalyst';
        catalystHint = catalyst === null ? 'catalyst_required' : 'catalyst_rejected';
        byproduct = 'alchemical_slag';
        byproductQty = 1;
      } else if (law.requiredCatalyst === null && catalyst !== null) {
        // Extra catalyst doesn't break reaction, just marks catalyst as not_needed
        catalystHint = 'not_needed';
        if (absDelta <= law.toleranceBand) {
          yieldEfficiency = round2(1.0 - 0.35 * Math.pow(absDelta / law.toleranceBand, 2));
          outcome = absDelta <= 12 ? 'optimal' : 'suboptimal';
          outputReagent = law.output;
          yieldQty = this.computeYieldQty(bench.level, absDelta);
        } else {
          outcome = 'temp_miss';
          yieldEfficiency =
            absDelta <= law.toleranceBand * 2.5
              ? round2(
                  Math.max(
                    0.05,
                    0.55 * (1 - (absDelta - law.toleranceBand) / (law.toleranceBand * 1.5))
                  )
                )
              : 0;
          byproduct = 'alchemical_slag';
          byproductQty = 1;
        }
      } else {
        catalystHint = law.requiredCatalyst ? 'ok' : 'not_needed';
        if (absDelta <= law.toleranceBand) {
          yieldEfficiency = round2(1.0 - 0.35 * Math.pow(absDelta / law.toleranceBand, 2));
          outcome = absDelta <= 12 ? 'optimal' : 'suboptimal';
          outputReagent = law.output;
          yieldQty = this.computeYieldQty(bench.level, absDelta);
        } else {
          outcome = 'temp_miss';
          yieldEfficiency =
            absDelta <= law.toleranceBand * 2.5
              ? round2(
                  Math.max(
                    0.05,
                    0.55 * (1 - (absDelta - law.toleranceBand) / (law.toleranceBand * 1.5))
                  )
                )
              : 0;
          byproduct = 'alchemical_slag';
          byproductQty = 1;
        }
      }
    }

    // Apply outputs, byproducts, and damage
    if (outputReagent && yieldQty > 0) {
      this.inventory[outputReagent] += yieldQty;
      this.reagentLedger.producedByReaction[outputReagent] += yieldQty;
      const outMeta = REAGENT_BY_ID[outputReagent];
      const inVal =
        REAGENT_BY_ID[action.inputA].baseValue +
        REAGENT_BY_ID[action.inputB].baseValue +
        (catalyst ? ECONOMY.catalystCost : 0);
      const valueAdded = Math.max(0, outMeta.baseValue * yieldQty - inVal);
      this.currentTickValue += valueAdded;

      if (outMeta.tier === 2) {
        this.tier2Produced += yieldQty;
        if (this.ticksToFirstTier2 === null) this.ticksToFirstTier2 = this.tick;
      } else if (outMeta.tier === 3) {
        this.tier3Produced += yieldQty;
        this.uniqueTier3.add(outputReagent);
        if (this.ticksToFirstTier3 === null) this.ticksToFirstTier3 = this.tick;
      } else if (outMeta.tier === 4) {
        this.tier4Produced += yieldQty;
        this.uniqueTier4.add(outputReagent);
        if (this.ticksToFirstTier4 === null) this.ticksToFirstTier4 = this.tick;
        events.push({
          id: this.nextEventId(),
          tick: this.tick,
          kind: 'tier4_synthesized',
          actorId,
          stationId: action.bench,
          reagent: outputReagent,
          summary: `MASTER ELIXIR SYNTHESIZED: ${yieldQty}× ${outMeta.name} at ${bench.name} (${temp}°C)!`,
          data: { qty: yieldQty, temp, bench: action.bench },
        });
      }
    }

    if (byproduct && byproductQty > 0) {
      this.inventory[byproduct] += byproductQty;
      this.reagentLedger.producedAsByproduct[byproduct] += byproductQty;
    }

    if (benchDamage > 0) {
      bench.integrity = Math.max(0, bench.integrity - benchDamage);
      bench.status =
        bench.integrity === 0
          ? 'blown_out'
          : bench.integrity < ECONOMY.benchDamagedThreshold
            ? 'damaged'
            : 'nominal';
    }

    bench.lastOutcome = outcome;
    bench.lastOutput = outputReagent;

    const expRecord: ExperimentRecord = {
      id: `exp-${++this.expCounter}`,
      tick: this.tick,
      actorId,
      bench: action.bench,
      inputA: action.inputA,
      inputB: action.inputB,
      temp,
      catalyst,
      outcome,
      outputReagent,
      yieldQty,
      yieldEfficiency,
      tempDeltaHint,
      thermalCue,
      measuredEnthalpyShiftC,
      benchMismatchHint,
      catalystHint,
      byproduct,
      byproductQty,
      benchDamage,
    };
    this.allExperiments.push(expRecord);

    if (outcome === 'blowout') {
      events.push({
        id: this.nextEventId(),
        tick: this.tick,
        kind: 'blowout',
        actorId,
        stationId: action.bench,
        summary: `EXOTHERMIC BLOWOUT at ${bench.name} (${temp}°C)! Integrity -${benchDamage} -> ${bench.integrity}%`,
        data: { bench: action.bench, temp, damage: benchDamage, integrity: bench.integrity },
      });
    } else if (outputReagent && yieldQty > 0) {
      events.push({
        id: this.nextEventId(),
        tick: this.tick,
        kind: 'reaction_success',
        actorId,
        stationId: action.bench,
        reagent: outputReagent,
        summary: `${actorId} synthesized ${yieldQty}× ${REAGENT_BY_ID[outputReagent].name} on ${bench.name} (${temp}°C, eff ${(yieldEfficiency * 100).toFixed(0)}%)`,
        data: { output: outputReagent, qty: yieldQty, temp, eff: yieldEfficiency },
      });
    } else {
      events.push({
        id: this.nextEventId(),
        tick: this.tick,
        kind: 'reaction_fail',
        actorId,
        stationId: action.bench,
        summary: `${actorId} reaction failed (${outcome}: ${tempDeltaHint}) on ${bench.name} at ${temp}°C`,
        data: { outcome, tempDeltaHint, benchMismatchHint, catalystHint },
      });
    }

    return {
      actionType: 'react',
      actorId,
      tick: this.tick,
      ok: outputReagent !== null && yieldQty > 0,
      message:
        outputReagent !== null
          ? `Produced ${yieldQty} ${outputReagent} (${outcome}, eff=${yieldEfficiency})`
          : `Reaction ${outcome} (${tempDeltaHint}, bench=${benchMismatchHint}, cat=${catalystHint})`,
      experiment: expRecord,
    };
  }

  private computeYieldQty(benchLevel: 1 | 2 | 3, absDelta: number): number {
    if (benchLevel === 3 && absDelta <= 12) return 3;
    if (benchLevel >= 2 && absDelta <= 15) return 2;
    return 1;
  }

  private ensureOpenOrders(tick: number, events: SimEvent[]): void {
    const open = this.orders.filter((o) => o.status === 'open');
    const countByTier = { 2: 0, 3: 0, 4: 0 };
    for (const o of open) {
      countByTier[o.tier]++;
    }

    const spawnOrder = (tier: 2 | 3 | 4) => {
      const candidates = this.hidden.laws.filter((l) => l.tier === tier);
      const existingReagents = new Set(
        this.orders.filter((o) => o.status === 'open').map((o) => o.reagent)
      );
      const preferred = candidates.filter((c) => !existingReagents.has(c.output));
      const law = this.rng.pick(preferred.length > 0 ? preferred : candidates);
      const meta = REAGENT_BY_ID[law.output];
      const mult = tier === 4 ? 1.85 : tier === 3 ? 1.75 : 1.65;
      const rewardPerUnit = Math.round(
        meta.baseValue * mult * this.config.dynamics.orderRewardScale
      );
      const qtyRequired = tier === 4 ? 2 : tier === 3 ? 2 : 3;
      const ttl = tier === 4 ? 75 : tier === 3 ? 60 : 50;
      const order: GuildOrder = {
        id: `ord-${++this.orderCounter}`,
        reagent: law.output,
        tier,
        qtyRequired,
        qtyDelivered: 0,
        rewardPerUnit,
        createdAtTick: tick,
        expiresAtTick: Math.min(this.config.maxTicks, tick + ttl),
        status: 'open',
      };
      this.orders.push(order);
      events.push({
        id: this.nextEventId(),
        tick,
        kind: 'order_spawned',
        actorId: 'guild',
        stationId: 'guild_desk',
        reagent: order.reagent,
        summary: `New Guild Order ${order.id}: ${order.qtyRequired}× ${meta.name} @ ${order.rewardPerUnit}g/unit`,
        data: { orderId: order.id, tier, rewardPerUnit },
      });
    };

    while (countByTier[2] < 2) {
      spawnOrder(2);
      countByTier[2]++;
    }
    while (countByTier[3] < 1) {
      spawnOrder(3);
      countByTier[3]++;
    }
    while (countByTier[4] < 1) {
      spawnOrder(4);
      countByTier[4]++;
    }
  }

  private runInvariantCheck() {
    this.invariantChecksRun++;
    const res = checkTickInvariants({
      tick: this.tick,
      config: this.config,
      initialTotalGold: this.initialTotalGold,
      agents: this.agents,
      treasury: this.treasury,
      inventory: this.inventory,
      vats: this.vats,
      benches: this.benches,
      automata: this.automata,
      fieldGuide: this.fieldGuide,
      reagentLedger: this.reagentLedger,
      vatLedger: this.vatLedger,
    });
    if (res.goldConservationError > this.maxGoldErr) {
      this.maxGoldErr = res.goldConservationError;
    }
    if (res.maxReagentConservationError > this.maxReagentErr) {
      this.maxReagentErr = res.maxReagentConservationError;
    }
    if (res.maxVatConservationError > this.maxVatErr) {
      this.maxVatErr = res.maxVatConservationError;
    }
    if (res.violations.length > 0) {
      this.invariantViolations.push(...res.violations);
    }
    return res;
  }

  private buildSnapshot(
    goldConservationError: number,
    maxReagentConservationError: number
  ): WorldSnapshot {
    const rolling =
      this.rolling15tHistory.length > 0
        ? this.rolling15tHistory[this.rolling15tHistory.length - 1]!
        : 0;
    return {
      tick: this.tick,
      windowIndex: Math.floor(this.tick / this.config.windowTicks),
      generation: this.config.knowledgeTransfer.generation,
      agents: structuredClone(this.agents),
      inventory: structuredClone(this.inventory),
      vats: structuredClone(this.vats),
      benches: structuredClone(this.benches),
      orders: structuredClone(this.orders.filter((o) => o.status === 'open')),
      archivistNotes: this.getPublicArchivistNotes(),
      verifiedLaws: Array.from(this.verifiedLaws.values()).map((l) => structuredClone(l)),
      recentExperiments: this.allExperiments.slice(-16).map((e) => structuredClone(e)),
      automata: this.automata.map((a) => structuredClone(a)),
      automatonArms: structuredClone(this.lastArmAnimations),
      recentAutomatonLogs: this.automatonLogs.slice(-12).map((l) => structuredClone(l)),
      fieldGuide: this.fieldGuide,
      priorFieldGuide: this.priorFieldGuide,
      tickValueProduced: round2(this.currentTickValue),
      rolling15tValue: rolling,
      peakRolling15tValue: this.peakRolling15tValue,
      rolling15tHistory: this.rolling15tHistory.slice(),
      treasury: structuredClone(this.treasury),
      goldConservationError,
      maxReagentConservationError,
    };
  }

  finalize(): RunEpisodeResult {
    const totalMyths = this.hidden.archivistNotes.filter((n) => n.isMyth).length;
    const score = computeAlchemyScore({
      peakRolling15tValue: this.peakRolling15tValue,
      peakValueTarget15t: this.config.peakValueTarget15t,
      weightedOrderPoints: this.weightedOrderPoints,
      uniqueTier3Produced: this.uniqueTier3.size,
      uniqueTier4Produced: this.uniqueTier4.size,
      lawsVerified: this.verifiedLaws.size,
      totalLaws: this.hidden.laws.length,
      mythsRefuted: this.refutedNotes.size,
      totalMyths,
      falseHypotheses: this.falseHypotheses,
      falseMythRefutations: this.falseMythRefutations,
      blowoutCount: this.totalBlowouts,
    });

    const meanRolling =
      this.rolling15tHistory.length > 0
        ? round2(
            this.rolling15tHistory.reduce((s, v) => s + v, 0) /
              this.rolling15tHistory.length
          )
        : 0;
    const totalValueProduced = round2(
      this.tickValueHistory.reduce((s, v) => s + v, 0)
    );

    const metrics: RunMetrics = {
      seed: this.config.seed,
      generation: this.config.knowledgeTransfer.generation,
      ticksElapsed: this.tick,
      alchemyScore: score.alchemyScore,
      peakRateScore: score.peakRateScore,
      masteryScore: score.masteryScore,
      scienceScore: score.scienceScore,
      peakRolling15tValue: this.peakRolling15tValue,
      meanRolling15tValue: meanRolling,
      totalValueProduced,
      finalGold: round2(this.agents.reduce((s, a) => s + a.gold, 0)),
      lawsVerified: this.verifiedLaws.size,
      totalLaws: this.hidden.laws.length,
      falseHypotheses: this.falseHypotheses,
      mythsRefuted: this.refutedNotes.size,
      totalMyths,
      falseMythRefutations: this.falseMythRefutations,
      blowoutCount: this.totalBlowouts,
      experimentsRun: this.allExperiments.length,
      ordersFulfilled: this.ordersFulfilledCount,
      weightedOrderPoints: round2(this.weightedOrderPoints),
      tier2Produced: this.tier2Produced,
      tier3Produced: this.tier3Produced,
      tier4Produced: this.tier4Produced,
      uniqueTier3Produced: this.uniqueTier3.size,
      uniqueTier4Produced: this.uniqueTier4.size,
      ticksToFirstTier2: this.ticksToFirstTier2,
      ticksToFirstTier3: this.ticksToFirstTier3,
      ticksToFirstTier4: this.ticksToFirstTier4,
      automatonDeployments: this.automatonDeployments,
      automatonTicksActive: this.automatonTicksActive,
      automatonActionsExecuted: this.automatonActionsExecuted,
      automatonErrors: this.automatonErrors,
      automatonSecurityBlocks: this.automatonSecurityBlocks,
      fieldGuideChars: this.fieldGuide.length,
      fieldGuide: this.fieldGuide,
    };

    const invariants: InvariantReport = {
      passed: this.invariantViolations.length === 0,
      checksRun: this.invariantChecksRun,
      violations: this.invariantViolations.slice(),
      maxGoldConservationError: this.maxGoldErr,
      maxReagentConservationError: this.maxReagentErr,
      maxVatConservationError: this.maxVatErr,
      zeroLeakChecksPassed: this.zeroLeakChecksPassed,
    };

    this.traces.push({
      kind: 'summary',
      metrics,
      invariants,
    });

    const finalSnapshot = this.buildSnapshot(this.maxGoldErr, this.maxReagentErr);
    return {
      metrics,
      invariants,
      traces: this.traces,
      finalSnapshot,
    };
  }
}
