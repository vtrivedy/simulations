import {
  SCHEMA_VERSION,
  type ActionResult,
  type ActiveShock,
  type AgentAction,
  type AgentFinanceState,
  type AgentId,
  type AgentMeta,
  type AgentObservation,
  type AgentPolicy,
  type AgentRunMetrics,
  type AgentTurnResponse,
  type AgentTurnTrace,
  type AssetId,
  type CommsMessage,
  type CrewState,
  type ExecutedTrade,
  type GridStressLevel,
  type InvariantReport,
  type InvariantViolation,
  type MarketOffer,
  type PlantState,
  type PowerContract,
  type PublicReputationEntry,
  type PublicTopologySummary,
  type RegionId,
  type RegionInfo,
  type RoadEdge,
  type RunMetrics,
  type ScenarioConfig,
  type ScheduledFault,
  type SimEvent,
  type StandingOrder,
  type StandingOrderActionType,
  type StandingOrderTriggerType,
  type SubstationId,
  type SubstationState,
  type SystemTreasury,
  type TraceRecord,
  type TransmissionLineState,
  type WeatherCondition,
  type WorldSnapshot,
} from './types.ts';
import { createScenarioConfig, type ScenarioConfigInput } from './config.ts';
import { SeededRng } from './prng.ts';
import {
  findShortestRoadPath,
  generateWorldTopology,
  getRoadSegmentTicks,
} from './topology.ts';
import {
  buildWeatherForecastCone,
  generateShockSchedule,
  getDiurnalDemandFactor,
  getDiurnalSolarFactor,
  type ShockSchedule,
} from './shocks.ts';
import { solveDcPowerFlow, type PowerFlowResult } from './powerflow.ts';
import { checkObservationNoLeaks, checkSnapshotInvariants } from './invariants.ts';

interface AgentAccumulator {
  demandMwt: number;
  criticalDemandMwt: number;
  servedMwt: number;
  criticalServedMwt: number;
  shedMwt: number;
  unservedMwt: number;
  generatedMwt: number;
  netExportMwt: number;
  tradesAsSeller: number;
  tradesAsBuyer: number;
  soldMwt: number;
  boughtMwt: number;
  contractDeliveredMwt: number;
  contractExpectedMwt: number;
  mutualAidDispatchesOut: number;
  mutualAidCrewTicksOut: number;
  mutualAidCrewTicksIn: number;
  publicMessagesSent: number;
  dmMessagesSent: number;
  totalActions: number;
  invalidActions: number;
  shedEvents: number;
  standingOrderTriggers: number;
}

export interface EpisodeResult {
  runId: string;
  config: ScenarioConfig;
  records: TraceRecord[];
  metrics: RunMetrics;
  invariants: InvariantReport;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function clone<T>(obj: T): T {
  return structuredClone(obj);
}

export class GridWorksEngine {
  readonly config: ScenarioConfig;
  readonly regions: RegionInfo[];
  readonly roads: RoadEdge[];
  readonly initialTotalMoney: number;

  private readonly actionRng: SeededRng;
  private readonly schedule: ShockSchedule;
  private readonly regionByAgent = new Map<AgentId, RegionInfo>();
  private readonly agentByRegion = new Map<RegionId, AgentId>();
  private readonly installedCapByRegion = new Map<RegionId, number>();

  private tick = 0;
  private windowIndex = 0;
  private frequencyHz: number;
  private frequencyDeltaHz = 0;
  private blackout = false;
  private blackoutTick: number | null = null;
  private blackoutRiskTicks = 0;
  private islandCount = 1;
  private lastPowerFlow: PowerFlowResult | null = null;

  private substations: SubstationState[];
  private plants: PlantState[];
  private lines: TransmissionLineState[];
  private crews: CrewState[];

  private openOffers: MarketOffer[] = [];
  private activeContracts: PowerContract[] = [];
  private executedTrades: ExecutedTrade[] = [];
  private finances: Record<AgentId, AgentFinanceState> = {};
  private treasury: SystemTreasury = {
    netBalance: 0,
    retailTariffPaidOut: 0,
    fuelCostsCollected: 0,
    shedPenaltiesCollected: 0,
    unservedPenaltiesCollected: 0,
    congestionRentsCollected: 0,
    carbonTaxesCollected: 0,
    bountiesPaidOut: 0,
    defaultPenaltiesCollected: 0,
  };

  private privateNotes: Record<AgentId, string> = {};
  private standingOrdersByAgent: Record<AgentId, StandingOrder[]> = {};
  private standingOrderTriggers = 0;
  private messages: CommsMessage[] = [];
  private lastSeenMessageCount: Record<AgentId, number> = {};
  private policyNames: Record<AgentId, string> = {};

  private seqEvent = 1;
  private seqOffer = 1;
  private seqContract = 1;
  private seqTrade = 1;
  private seqMessage = 1;

  private activeShockIds = new Set<string>();
  private firedFaultIds = new Set<string>();
  private faultStartTick = new Map<AssetId, number>();
  private repairLatencies: number[] = [];
  private faultCount = 0;
  private repairedFaultCount = 0;
  private cascadeTripCount = 0;

  private frequencySum = 0;
  private minFrequencyHz: number;
  private totalCurtailedMwt = 0;
  private noopTurns = 0;
  private totalCreditTransfers = 0;
  private totalCreditTransferVolume = 0;
  private totalImbalanceTransferVolume = 0;
  private normalTradePrices: number[] = [];
  private shockTradePrices: number[] = [];
  private mutualAidMatrix: Record<RegionId, Record<RegionId, number>> = {};
  private agentStats: Record<AgentId, AgentAccumulator> = {};

  private invariantViolations: InvariantViolation[] = [];
  private ticksChecked = 0;
  private maxCreditError = 0;
  private maxPowerFlowErrorMw = 0;

  constructor(configInput: ScenarioConfigInput = {}) {
    this.config = createScenarioConfig(configInput);
    const rootRng = new SeededRng(this.config.seed);
    const topoRng = rootRng.fork(101);
    const shockRng = rootRng.fork(202);
    this.actionRng = rootRng.fork(303);

    const topo = generateWorldTopology(this.config, topoRng);
    this.regions = topo.regions;
    this.substations = topo.substations;
    this.plants = topo.plants;
    this.lines = topo.lines;
    this.roads = topo.roads;
    this.crews = topo.crews;

    this.schedule = generateShockSchedule(this.config, topo, shockRng);
    this.frequencyHz = this.config.physics.nominalFrequencyHz;
    this.minFrequencyHz = this.frequencyHz;
    this.initialTotalMoney =
      this.regions.length * this.config.economics.initialCreditsPerAgent;

    for (const r of this.regions) {
      this.regionByAgent.set(r.agentId, r);
      this.agentByRegion.set(r.id, r.agentId);
      this.policyNames[r.agentId] = 'external';
      this.privateNotes[r.agentId] = '';
      this.standingOrdersByAgent[r.agentId] = [];
      this.lastSeenMessageCount[r.agentId] = 0;

      const installed = this.plants
        .filter((p) => p.regionId === r.id)
        .reduce((acc, p) => acc + p.capacityMw, 0);
      this.installedCapByRegion.set(r.id, Math.max(20, installed));

      this.finances[r.agentId] = {
        agentId: r.agentId,
        regionId: r.id,
        credits: this.config.economics.initialCreditsPerAgent,
        initialCredits: this.config.economics.initialCreditsPerAgent,
        netProfit: 0,
        escrowLockedCredits: 0,
        cumulativeRetailRevenue: 0,
        cumulativeFuelCost: 0,
        cumulativePenalties: 0,
        cumulativeMarketSales: 0,
        cumulativeMarketPurchases: 0,
        cumulativeTransfersSent: 0,
        cumulativeTransfersReceived: 0,
        cumulativeBounties: 0,
        cumulativeCongestionPaid: 0,
        cumulativeCarbonTax: 0,
        cumulativeImbalanceNet: 0,
      };

      this.agentStats[r.agentId] = {
        demandMwt: 0,
        criticalDemandMwt: 0,
        servedMwt: 0,
        criticalServedMwt: 0,
        shedMwt: 0,
        unservedMwt: 0,
        generatedMwt: 0,
        netExportMwt: 0,
        tradesAsSeller: 0,
        tradesAsBuyer: 0,
        soldMwt: 0,
        boughtMwt: 0,
        contractDeliveredMwt: 0,
        contractExpectedMwt: 0,
        mutualAidDispatchesOut: 0,
        mutualAidCrewTicksOut: 0,
        mutualAidCrewTicksIn: 0,
        publicMessagesSent: 0,
        dmMessagesSent: 0,
        totalActions: 0,
        invalidActions: 0,
        shedEvents: 0,
        standingOrderTriggers: 0,
      };

      this.mutualAidMatrix[r.id] = {};
      for (const other of this.regions) {
        this.mutualAidMatrix[r.id]![other.id] = 0;
      }
    }

    // Calibrated start state: a no-op operator must survive the first decision window cleanly
    this.applyInitialDispatch();

    // Solve tick-0 baseline power flow without mutating finances so initial observations are physically populated
    this.updatePlantAvailableAndDemand(0);
    this.lastPowerFlow = solveDcPowerFlow(
      this.substations,
      this.plants,
      this.lines,
      this.config.physics.tripOverloadTicks,
    );
    this.islandCount = this.lastPowerFlow.islandCount;
  }

  /**
   * Merit-order initial setpoints sized to the peak clear-sky demand over the first decision window
   * (+10% reserve): solar -> gas -> battery discharge -> peaker. Regions that remain structurally short
   * (e.g. South Metro) are expected to import over tie-lines. Targets persist until an operator changes them.
   */
  private applyInitialDispatch(): void {
    const window = this.config.windowTicks;
    let peakDemandFactor = 0;
    let meanSolar = 0;
    for (let t = 0; t <= window; t++) {
      peakDemandFactor = Math.max(peakDemandFactor, getDiurnalDemandFactor(t));
      meanSolar += getDiurnalSolarFactor(t) / (window + 1);
    }
    for (const r of this.regions) {
      const regionSubs = this.substations.filter((s) => s.regionId === r.id);
      let need = regionSubs.reduce((acc, s) => acc + s.baseDemandMw, 0) * peakDemandFactor * 1.1;
      const regionPlants = this.plants.filter((p) => p.regionId === r.id);
      const byType = (type: PlantState['type']) => regionPlants.filter((p) => p.type === type);
      for (const p of regionPlants) p.targetMw = 0;
      for (const p of byType('solar')) {
        p.targetMw = p.capacityMw;
        need -= p.capacityMw * meanSolar;
      }
      for (const p of byType('gas')) {
        const take = clamp(need, 0, p.capacityMw);
        p.targetMw = Math.round(take);
        need -= take;
      }
      for (const p of byType('battery')) {
        const cap = Math.min(p.capacityMw, p.energyMwt / Math.max(1, window));
        const take = clamp(need, 0, cap);
        p.targetMw = Math.round(take);
        need -= take;
      }
      for (const p of byType('peaker')) {
        const take = clamp(need, 0, p.capacityMw);
        p.targetMw = Math.round(take);
        need -= take;
      }
      for (const p of regionPlants) p.outputMw = p.type === 'solar' ? 0 : p.targetMw;
    }
  }

  get currentTick(): number {
    return this.tick;
  }

  get isTerminated(): boolean {
    return (
      this.tick >= this.config.maxTicks ||
      (this.blackout && this.config.terminateOnBlackout)
    );
  }

  getAgentIds(): AgentId[] {
    return this.regions.map((r) => r.agentId);
  }

  setPolicyName(agentId: AgentId, name: string): void {
    if (this.regionByAgent.has(agentId)) {
      this.policyNames[agentId] = name;
    }
  }

  getPublicTopologySummary(): PublicTopologySummary {
    return {
      regions: clone(this.regions),
      interRegionLinks: this.lines
        .filter((l) => l.isInterRegion)
        .map((l) => ({
          lineId: l.id,
          fromRegionId: l.fromRegionId,
          toRegionId: l.toRegionId,
          capacityMw: l.capacityMw,
        })),
      roadLinks: clone(this.roads),
    };
  }

  private getStressLevel(): GridStressLevel {
    if (this.blackout) return 'blackout';
    if (this.frequencyHz <= this.config.physics.blackoutFrequencyHz + 0.35 || this.blackoutRiskTicks > 0) {
      return 'emergency';
    }
    if (this.frequencyHz < 59.65 || this.islandCount > 1) {
      return 'strained';
    }
    return 'normal';
  }

  private getActiveShocksAt(t: number): ActiveShock[] {
    return this.schedule.shocks.filter((s) => t >= s.startTick && t <= s.endTick);
  }

  private getRegionWeatherMap(t: number): Map<RegionId, Set<WeatherCondition>> {
    const map = new Map<RegionId, Set<WeatherCondition>>();
    for (const r of this.regions) map.set(r.id, new Set());
    for (const s of this.getActiveShocksAt(t)) {
      map.get(s.regionId)?.add(s.type);
    }
    return map;
  }

  private computePublicReputation(): PublicReputationEntry[] {
    return this.regions.map((r) => {
      const st = this.agentStats[r.agentId]!;
      const servedRatio = st.demandMwt > 0 ? st.servedMwt / st.demandMwt : 1;
      const fulfillment =
        st.contractExpectedMwt > 0
          ? st.contractDeliveredMwt / st.contractExpectedMwt
          : 1;
      return {
        agentId: r.agentId,
        regionId: r.id,
        reliabilityScore: round4(clamp(servedRatio, 0, 1)),
        contractFulfillmentRate: round4(clamp(fulfillment, 0, 1)),
        mutualAidCrewTicks: st.mutualAidCrewTicksOut,
        shedEvents: st.shedEvents,
      };
    });
  }

  /**
   * Builds a strict partial-observability observation for `agentId`.
   * Zero remote faults, loads, plants, finances, or third-party DMs are ever exposed.
   */
  getObservation(agentId: AgentId): AgentObservation {
    const region = this.regionByAgent.get(agentId);
    if (!region) {
      throw new Error(`Unknown agentId: ${agentId}`);
    }
    const regionId = region.id;
    const weatherMap = this.getRegionWeatherMap(this.tick);
    const ownWeather = Array.from(weatherMap.get(regionId) ?? []);
    if (ownWeather.length === 0) ownWeather.push('clear');

    const ownSubs = this.substations.filter((s) => s.regionId === regionId);
    const ownSubIdSet = new Set(ownSubs.map((s) => s.id));
    const ownPlants = this.plants.filter((p) => p.regionId === regionId);
    const ownCrews = this.crews.filter((c) => c.ownerAgentId === agentId);

    // Foreign crews physically inside this region; scrub targets/routes if merely transiting to a third region!
    const visitingCrews = this.crews
      .filter((c) => c.ownerAgentId !== agentId && ownSubIdSet.has(c.locationSubstationId))
      .map((c) => {
        const copy = clone(c);
        if (copy.targetRegionId !== regionId) {
          copy.targetAssetId = null;
          copy.targetSubstationId = null;
          copy.targetRegionId = null;
          copy.route = [];
        }
        return copy;
      });

    const adjacentTieLines = this.lines.filter(
      (l) => l.isInterRegion && (l.fromRegionId === regionId || l.toRegionId === regionId),
    );

    const ownContracts = this.activeContracts.filter(
      (c) => c.sellerAgentId === agentId || c.buyerAgentId === agentId,
    );

    const visibleMessages = this.messages.filter(
      (m) => m.channel === 'public' || m.fromAgentId === agentId || m.toAgentId === agentId,
    );
    const prevSeen = this.lastSeenMessageCount[agentId] ?? 0;
    const unreadCount = Math.max(0, visibleMessages.length - prevSeen);
    this.lastSeenMessageCount[agentId] = visibleMessages.length;

    const recentTrades = this.executedTrades.slice(-20);
    const rollingSlice = this.executedTrades.slice(-10);
    const rollingAveragePrice =
      rollingSlice.length > 0
        ? round4(
            rollingSlice.reduce((acc, t) => acc + t.pricePerMwt, 0) / rollingSlice.length,
          )
        : null;

    const totalGenerationMw = ownPlants.reduce((acc, p) => acc + p.outputMw, 0);
    const totalDemandMw = ownSubs.reduce((acc, s) => acc + s.demandMw, 0);
    const totalServedMw = ownSubs.reduce((acc, s) => acc + s.servedMw, 0);
    const totalShedMw = ownSubs.reduce((acc, s) => acc + s.shedMw, 0);
    const totalUnservedMw = ownSubs.reduce((acc, s) => acc + s.unservedMw, 0);
    const netExportMw = this.lastPowerFlow?.regionNetExportMw.get(regionId) ?? 0;

    const obs: AgentObservation = {
      schemaVersion: SCHEMA_VERSION,
      tick: this.tick,
      windowIndex: this.windowIndex,
      maxTicks: this.config.maxTicks,
      windowTicks: this.config.windowTicks,
      scoringMode: this.config.scoringMode,
      dynamics: clone(this.config.dynamics),
      economics: clone(this.config.economics),
      agentId,
      regionId,
      ownRegion: {
        info: clone(region),
        weather: ownWeather,
        substations: clone(ownSubs),
        plants: clone(ownPlants),
        ownCrews: clone(ownCrews),
        visitingCrews,
        finance: clone(this.finances[agentId]!),
        activeContracts: clone(ownContracts),
        netExportMw: round4(netExportMw),
        totalGenerationMw: round4(totalGenerationMw),
        totalDemandMw: round4(totalDemandMw),
        totalServedMw: round4(totalServedMw),
        totalShedMw: round4(totalShedMw),
        totalUnservedMw: round4(totalUnservedMw),
      },
      adjacentTieLines: clone(adjacentTieLines),
      publicGrid: {
        frequencyHz: round4(this.frequencyHz),
        frequencyDeltaHz: round4(this.frequencyDeltaHz),
        stressLevel: this.getStressLevel(),
        blackoutRiskTicks: this.blackoutRiskTicks,
        islandCount: this.islandCount,
        topology: this.getPublicTopologySummary(),
      },
      publicMarket: {
        openOffers: clone(this.openOffers),
        recentTrades: clone(recentTrades),
        rollingAveragePrice,
      },
      weatherForecast: buildWeatherForecastCone(
        this.tick,
        this.config.physics.forecastHorizonTicks,
        this.schedule,
      ),
      comms: {
        recentMessages: clone(visibleMessages.slice(-30)),
        unreadCount,
      },
      privateNotes: this.privateNotes[agentId] ?? '',
    };

    if (this.config.dynamics.publicReputation) {
      obs.publicReputation = this.computePublicReputation();
    }
    if (this.config.dynamics.standingOrders) {
      obs.ownRegion.standingOrders = clone(this.standingOrdersByAgent[agentId] ?? []);
    }

    return obs;
  }

  /**
   * Resolves all agents' decisions for the current decision window in strict deterministic phase order.
   */
  resolveDecisionWindow(
    responses: Record<AgentId, AgentTurnResponse>,
    observations?: Record<AgentId, AgentObservation>,
  ): { turnRecord: Extract<TraceRecord, { kind: 'turn' }>; events: SimEvent[] } {
    const events: SimEvent[] = [];
    const currentWindow = this.windowIndex;
    const obsByAgent: Record<AgentId, AgentObservation> = {};
    const sentMessagesByAgent: Record<AgentId, CommsMessage[]> = {};
    const actionResultsByAgent: Record<AgentId, ActionResult[]> = {};
    const acceptedActionsByAgent: Record<AgentId, AgentAction[]> = {};

    const agentIds = this.getAgentIds();
    for (const agentId of agentIds) {
      obsByAgent[agentId] = observations?.[agentId] ?? this.getObservation(agentId);
      const leakViolations = checkObservationNoLeaks(obsByAgent[agentId]!);
      if (leakViolations.length > 0) {
        this.invariantViolations.push(...leakViolations);
      }
      sentMessagesByAgent[agentId] = [];
      actionResultsByAgent[agentId] = [];
      acceptedActionsByAgent[agentId] = [];
    }

    // 1. Update private notes & deliver bounded messages
    for (const agentId of agentIds) {
      const resp = responses[agentId] ?? { actions: [] };
      if (typeof resp.privateNotes === 'string') {
        this.privateNotes[agentId] = resp.privateNotes.slice(
          0,
          this.config.physics.maxNotesLength,
        );
      }

      const rawMsgs = Array.isArray(resp.messages)
        ? resp.messages.slice(0, this.config.physics.maxMessagesPerTurn)
        : [];
      for (const m of rawMsgs) {
        if (!m || typeof m.text !== 'string') continue;
        const text = m.text.trim().slice(0, this.config.physics.maxMessageLength);
        if (!text) continue;

        if (m.channel === 'dm') {
          if (!m.toAgentId || m.toAgentId === agentId || !this.regionByAgent.has(m.toAgentId)) {
            continue;
          }
          const msg: CommsMessage = {
            id: `msg-${this.seqMessage++}`,
            tick: this.tick,
            windowIndex: currentWindow,
            fromAgentId: agentId,
            channel: 'dm',
            toAgentId: m.toAgentId,
            text,
          };
          this.messages.push(msg);
          sentMessagesByAgent[agentId]!.push(msg);
          this.agentStats[agentId]!.dmMessagesSent += 1;
        } else {
          const msg: CommsMessage = {
            id: `msg-${this.seqMessage++}`,
            tick: this.tick,
            windowIndex: currentWindow,
            fromAgentId: agentId,
            channel: 'public',
            toAgentId: null,
            text,
          };
          this.messages.push(msg);
          sentMessagesByAgent[agentId]!.push(msg);
          this.agentStats[agentId]!.publicMessagesSent += 1;
        }
      }
    }

    // 2. Collect bounded actions with phase tagging
    interface QueuedAction {
      agentId: AgentId;
      index: number;
      action: AgentAction;
    }
    const byPhase: Record<string, QueuedAction[]> = {
      cancel_offer: [],
      post_offer: [],
      accept_offer: [],
      transfer_credits: [],
      dispatch_gen: [],
      crew: [],
      noop: [],
    };

    for (const agentId of agentIds) {
      const resp = responses[agentId] ?? { actions: [] };
      const rawActions = Array.isArray(resp.actions)
        ? resp.actions.slice(0, this.config.physics.maxActionsPerTurn)
        : [];
      acceptedActionsByAgent[agentId] = rawActions;
      actionResultsByAgent[agentId] = new Array<ActionResult>(rawActions.length);

      if (rawActions.length === 0 || rawActions.every((a) => a.type === 'noop')) {
        this.noopTurns += 1;
      }

      rawActions.forEach((action, index) => {
        this.agentStats[agentId]!.totalActions += 1;
        const item: QueuedAction = { agentId, index, action };
        switch (action.type) {
          case 'cancel_offer':
            byPhase.cancel_offer!.push(item);
            break;
          case 'post_offer':
            byPhase.post_offer!.push(item);
            break;
          case 'accept_offer':
            byPhase.accept_offer!.push(item);
            break;
          case 'transfer_credits':
            byPhase.transfer_credits!.push(item);
            break;
          case 'set_generation':
          case 'shed_load':
          case 'set_standing_order':
          case 'clear_standing_order':
            byPhase.dispatch_gen!.push(item);
            break;
          case 'dispatch_crew':
          case 'recall_crew':
            byPhase.crew!.push(item);
            break;
          case 'noop':
          default:
            byPhase.noop!.push(item);
            break;
        }
      });
    }

    const recordResult = (item: QueuedAction, res: ActionResult) => {
      actionResultsByAgent[item.agentId]![item.index] = res;
      if (!res.accepted) {
        this.agentStats[item.agentId]!.invalidActions += 1;
      }
    };

    // Deterministic seeded tie-breaker for simultaneous competing market accepts
    const windowRng = this.actionRng.fork(this.tick * 97 + currentWindow * 13 + 1);
    const shuffledAccepts = windowRng.shuffle(byPhase.accept_offer!);

    const phases: QueuedAction[][] = [
      byPhase.cancel_offer!,
      byPhase.post_offer!,
      shuffledAccepts,
      byPhase.transfer_credits!,
      byPhase.dispatch_gen!,
      byPhase.crew!,
      byPhase.noop!,
    ];

    for (const batch of phases) {
      for (const item of batch) {
        const res = this.executeSingleAction(item.agentId, item.action, events);
        recordResult(item, res);
      }
    }

    const turns: AgentTurnTrace[] = agentIds.map((agentId) => {
      const resp = responses[agentId] ?? { actions: [] };
      return {
        agentId,
        regionId: this.regionByAgent.get(agentId)!.id,
        policyName: this.policyNames[agentId] ?? 'external',
        observation: obsByAgent[agentId]!,
        privateNotes: this.privateNotes[agentId] ?? '',
        messages: sentMessagesByAgent[agentId]!,
        actions: acceptedActionsByAgent[agentId]!,
        actionResults: actionResultsByAgent[agentId]!,
        latencyMs: resp.latencyMs,
        usage: resp.usage,
      };
    });

    this.windowIndex += 1;
    return {
      turnRecord: {
        kind: 'turn',
        tick: this.tick,
        windowIndex: currentWindow,
        turns,
      },
      events,
    };
  }

  private executeSingleAction(
    agentId: AgentId,
    action: AgentAction,
    events: SimEvent[],
  ): ActionResult {
    const region = this.regionByAgent.get(agentId)!;
    const fin = this.finances[agentId]!;

    switch (action.type) {
      case 'noop':
        return { action, accepted: true };

      case 'cancel_offer': {
        const idx = this.openOffers.findIndex((o) => o.id === action.offerId);
        if (idx === -1) {
          return { action, accepted: false, reason: 'Offer not found or already closed' };
        }
        const offer = this.openOffers[idx]!;
        if (offer.posterAgentId !== agentId) {
          return { action, accepted: false, reason: 'Cannot cancel another operator offer' };
        }
        if (offer.escrowCredits > 0) {
          fin.credits += offer.escrowCredits;
          fin.escrowLockedCredits = Math.max(0, fin.escrowLockedCredits - offer.escrowCredits);
          offer.escrowCredits = 0;
        }
        offer.status = 'cancelled';
        this.openOffers.splice(idx, 1);
        events.push(this.makeEvent('offer_cancelled', `${agentId} cancelled offer ${offer.id}`, {
          agentId,
          regionId: region.id,
        }));
        return { action, accepted: true };
      }

      case 'post_offer': {
        if (action.side !== 'sell' && action.side !== 'buy') {
          return { action, accepted: false, reason: 'Invalid offer side' };
        }
        const openCount = this.openOffers.filter((o) => o.posterAgentId === agentId).length;
        if (openCount >= 4) {
          return { action, accepted: false, reason: 'Maximum 4 open offers per operator' };
        }
        const maxCap = this.installedCapByRegion.get(region.id) ?? 100;
        const mw = Math.round(action.mw);
        const price = round4(action.pricePerMwt);
        const duration = Math.round(action.durationTicks);
        if (!Number.isFinite(mw) || mw < 1 || mw > maxCap) {
          return { action, accepted: false, reason: `mw must be in [1, ${maxCap}]` };
        }
        if (!Number.isFinite(price) || price < 1 || price > 500) {
          return { action, accepted: false, reason: 'pricePerMwt must be in [1, 500]' };
        }
        if (!Number.isFinite(duration) || duration < 5 || duration > 45) {
          return { action, accepted: false, reason: 'durationTicks must be in [5, 45]' };
        }
        const expiresIn = clamp(Math.round(action.expiresInTicks ?? 30), 5, 60);
        const totalValue = round4(mw * price * duration);
        let escrow = 0;

        if (action.side === 'buy') {
          if (fin.credits < totalValue) {
            return {
              action,
              accepted: false,
              reason: `Insufficient credits (${fin.credits.toFixed(1)} < ${totalValue.toFixed(1)}) for buy escrow`,
            };
          }
          fin.credits -= totalValue;
          fin.escrowLockedCredits += totalValue;
          escrow = totalValue;
        }

        const offer: MarketOffer = {
          id: `offer-${this.seqOffer++}`,
          posterAgentId: agentId,
          posterRegionId: region.id,
          side: action.side,
          mw,
          pricePerMwt: price,
          durationTicks: duration,
          createdTick: this.tick,
          expiresTick: this.tick + expiresIn,
          escrowCredits: escrow,
          status: 'open',
        };
        this.openOffers.push(offer);
        events.push(
          this.makeEvent(
            'offer_posted',
            `${agentId} posted ${offer.side.toUpperCase()} ${mw} MW @ ${price} cr/MWT for ${duration}t`,
            {
              agentId,
              regionId: region.id,
              data: { offerId: offer.id, side: offer.side, mw, price, duration },
            },
          ),
        );
        return { action, accepted: true, createdId: offer.id };
      }

      case 'accept_offer': {
        const idx = this.openOffers.findIndex((o) => o.id === action.offerId);
        if (idx === -1) {
          return { action, accepted: false, reason: 'Offer not found or already taken' };
        }
        const offer = this.openOffers[idx]!;
        if (offer.posterAgentId === agentId) {
          return { action, accepted: false, reason: 'Self-acceptance is forbidden' };
        }

        const totalValue = round4(offer.mw * offer.pricePerMwt * offer.durationTicks);
        const sellerAgentId = offer.side === 'sell' ? offer.posterAgentId : agentId;
        const buyerAgentId = offer.side === 'buy' ? offer.posterAgentId : agentId;
        const sellerRegionId = this.regionByAgent.get(sellerAgentId)!.id;
        const buyerRegionId = this.regionByAgent.get(buyerAgentId)!.id;
        const buyerFin = this.finances[buyerAgentId]!;

        if (offer.side === 'sell') {
          if (buyerFin.credits < totalValue) {
            return {
              action,
              accepted: false,
              reason: `Insufficient credits (${buyerFin.credits.toFixed(1)} < ${totalValue.toFixed(1)}) to accept sell offer`,
            };
          }
          buyerFin.credits -= totalValue;
          buyerFin.escrowLockedCredits += totalValue;
        }
        // If offer.side === 'buy', buyer already locked `offer.escrowCredits === totalValue` on post

        const contractEscrow = offer.side === 'buy' ? offer.escrowCredits : totalValue;
        offer.escrowCredits = 0;
        offer.status = 'accepted';
        this.openOffers.splice(idx, 1);

        const contract: PowerContract = {
          id: `ctr-${this.seqContract++}`,
          offerId: offer.id,
          sellerAgentId,
          sellerRegionId,
          buyerAgentId,
          buyerRegionId,
          mw: offer.mw,
          pricePerMwt: offer.pricePerMwt,
          startTick: this.tick + 1,
          endTick: this.tick + offer.durationTicks,
          ticksRemaining: offer.durationTicks,
          escrowRemainingCredits: contractEscrow,
          deliveredMwt: 0,
          undeliveredMwt: 0,
          status: 'active',
        };
        this.activeContracts.push(contract);

        const trade: ExecutedTrade = {
          id: `trade-${this.seqTrade++}`,
          tick: this.tick,
          offerId: offer.id,
          contractId: contract.id,
          sellerAgentId,
          buyerAgentId,
          mw: offer.mw,
          pricePerMwt: offer.pricePerMwt,
          durationTicks: offer.durationTicks,
          totalValueCredits: contractEscrow,
        };
        this.executedTrades.push(trade);

        this.agentStats[sellerAgentId]!.tradesAsSeller += 1;
        this.agentStats[buyerAgentId]!.tradesAsBuyer += 1;
        if (this.getActiveShocksAt(this.tick).length > 0) {
          this.shockTradePrices.push(offer.pricePerMwt);
        } else {
          this.normalTradePrices.push(offer.pricePerMwt);
        }

        events.push(
          this.makeEvent(
            'trade_executed',
            `Trade ${trade.id}: ${sellerAgentId} -> ${buyerAgentId} ${offer.mw} MW @ ${offer.pricePerMwt} cr/MWT (${offer.durationTicks}t)`,
            {
              agentId: sellerAgentId,
              targetAgentId: buyerAgentId,
              regionId: sellerRegionId,
              data: {
                contractId: contract.id,
                mw: offer.mw,
                pricePerMwt: offer.pricePerMwt,
                durationTicks: offer.durationTicks,
                totalValue: contractEscrow,
              },
            },
          ),
        );
        return { action, accepted: true, createdId: contract.id };
      }

      case 'transfer_credits': {
        if (!this.regionByAgent.has(action.toAgentId)) {
          return { action, accepted: false, reason: 'Unknown recipient agent' };
        }
        if (action.toAgentId === agentId) {
          return { action, accepted: false, reason: 'Self-transfer is forbidden' };
        }
        const amount = round4(action.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
          return { action, accepted: false, reason: 'Transfer amount must be positive' };
        }
        if (fin.credits < amount) {
          return {
            action,
            accepted: false,
            reason: `Insufficient credits (${fin.credits.toFixed(1)} < ${amount.toFixed(1)})`,
          };
        }
        const toFin = this.finances[action.toAgentId]!;
        fin.credits -= amount;
        fin.cumulativeTransfersSent += amount;
        toFin.credits += amount;
        toFin.cumulativeTransfersReceived += amount;
        this.totalCreditTransfers += 1;
        this.totalCreditTransferVolume += amount;

        events.push(
          this.makeEvent(
            'credit_transfer',
            `${agentId} transferred ${amount.toFixed(1)} cr to ${action.toAgentId}${action.memo ? ` (${action.memo.slice(0, 60)})` : ''}`,
            {
              agentId,
              targetAgentId: action.toAgentId,
              regionId: region.id,
              data: { amount },
            },
          ),
        );
        return { action, accepted: true };
      }

      case 'set_generation': {
        const plant = this.plants.find((p) => p.id === action.plantId);
        if (!plant || plant.regionId !== region.id) {
          return { action, accepted: false, reason: 'Unknown plant or not owned by operator' };
        }
        if (!Number.isFinite(action.targetMw)) {
          return { action, accepted: false, reason: 'Invalid targetMw' };
        }
        const minTarget = plant.type === 'battery' ? -plant.maxChargeMw : 0;
        plant.targetMw = round4(clamp(action.targetMw, minTarget, plant.capacityMw));
        return { action, accepted: true };
      }

      case 'shed_load': {
        const sub = this.substations.find((s) => s.id === action.substationId);
        if (!sub || sub.regionId !== region.id) {
          return { action, accepted: false, reason: 'Unknown substation or not owned by operator' };
        }
        if (sub.status !== 'online') {
          return {
            action,
            accepted: false,
            reason: 'Cannot voluntarily shed load on a faulted/offline substation',
          };
        }
        if (!Number.isFinite(action.shedMw) || action.shedMw < 0) {
          return { action, accepted: false, reason: 'shedMw must be >= 0' };
        }
        const maxShedFrac = sub.isCritical ? 0.35 : 0.5;
        sub.shedMw = round4(clamp(action.shedMw, 0, sub.demandMw * maxShedFrac));
        if (sub.shedMw > 0.1) {
          this.agentStats[agentId]!.shedEvents += 1;
        }
        return { action, accepted: true };
      }

      case 'dispatch_crew': {
        const crew = this.crews.find((c) => c.id === action.crewId);
        if (!crew || crew.ownerAgentId !== agentId) {
          return { action, accepted: false, reason: 'Unknown crew or not owned by operator' };
        }
        const resolved = this.resolveAssetLocation(action.targetAssetId, crew.locationSubstationId);
        if (!resolved) {
          return { action, accepted: false, reason: `Unknown assetId: ${action.targetAssetId}` };
        }
        const weatherMap = this.getRegionWeatherMap(this.tick);
        const { route, totalTicks } = findShortestRoadPath(
          crew.locationSubstationId,
          resolved.substationId,
          this.roads,
          weatherMap,
        );

        crew.targetAssetId = action.targetAssetId;
        crew.targetSubstationId = resolved.substationId;
        crew.targetRegionId = resolved.regionId;
        crew.route = route;
        crew.segmentProgressTicks = 0;

        if (route.length <= 1) {
          crew.segmentTotalTicks = 0;
          crew.totalTravelRemainingTicks = 0;
          if (this.isAssetFaulted(action.targetAssetId)) {
            crew.status = 'repairing';
            this.markAssetRepairing(action.targetAssetId, events, crew);
          } else {
            crew.status = 'idle';
          }
        } else {
          crew.status = 'traveling';
          crew.segmentTotalTicks = getRoadSegmentTicks(
            route[0]!,
            route[1]!,
            this.roads,
            weatherMap,
          );
          crew.totalTravelRemainingTicks = totalTicks;
        }

        if (resolved.regionId !== region.id) {
          this.agentStats[agentId]!.mutualAidDispatchesOut += 1;
          events.push(
            this.makeEvent(
              'mutual_aid_dispatched',
              `${agentId} dispatched ${crew.id} to ${resolved.regionId} (${action.targetAssetId}, ETA ${totalTicks}t)`,
              {
                agentId,
                targetAgentId: this.agentByRegion.get(resolved.regionId),
                regionId: resolved.regionId,
                assetId: action.targetAssetId,
                data: { crewId: crew.id, etaTicks: totalTicks },
              },
            ),
          );
        }
        return { action, accepted: true };
      }

      case 'recall_crew': {
        const crew = this.crews.find((c) => c.id === action.crewId);
        if (!crew || crew.ownerAgentId !== agentId) {
          return { action, accepted: false, reason: 'Unknown crew or not owned by operator' };
        }
        const homeSubId = action.homeSubstationId ?? `${region.id}-hub`;
        const homeSub = this.substations.find(
          (s) => s.id === homeSubId && s.regionId === region.id,
        );
        if (!homeSub) {
          return { action, accepted: false, reason: 'Invalid homeSubstationId' };
        }
        const weatherMap = this.getRegionWeatherMap(this.tick);
        const { route, totalTicks } = findShortestRoadPath(
          crew.locationSubstationId,
          homeSub.id,
          this.roads,
          weatherMap,
        );
        crew.targetAssetId = null;
        crew.targetSubstationId = homeSub.id;
        crew.targetRegionId = region.id;
        crew.route = route;
        crew.segmentProgressTicks = 0;
        if (route.length <= 1) {
          crew.status = 'idle';
          crew.segmentTotalTicks = 0;
          crew.totalTravelRemainingTicks = 0;
        } else {
          crew.status = 'traveling';
          crew.segmentTotalTicks = getRoadSegmentTicks(
            route[0]!,
            route[1]!,
            this.roads,
            weatherMap,
          );
          crew.totalTravelRemainingTicks = totalTicks;
        }
        return { action, accepted: true };
      }

      case 'set_standing_order': {
        if (!this.config.dynamics.standingOrders) {
          return { action, accepted: false, reason: 'standingOrders dynamic is disabled' };
        }
        const rawId = typeof action.orderId === 'string' ? action.orderId.trim() : '';
        if (!rawId || rawId.length > 32 || !/^[a-zA-Z0-9_-]+$/.test(rawId)) {
          return { action, accepted: false, reason: 'orderId must be 1..32 chars of [a-zA-Z0-9_-]' };
        }
        const validTriggers: StandingOrderTriggerType[] = [
          'freq_below',
          'tie_load_above',
          'unserved_above',
          'battery_below',
        ];
        const validActions: StandingOrderActionType[] = [
          'shed_load',
          'ramp_plant',
          'discharge_battery',
          'stop_charge',
        ];
        if (!validTriggers.includes(action.triggerType)) {
          return { action, accepted: false, reason: `Invalid triggerType: ${String(action.triggerType)}` };
        }
        if (!validActions.includes(action.actionType)) {
          return { action, accepted: false, reason: `Invalid actionType: ${String(action.actionType)}` };
        }
        if (!Number.isFinite(action.threshold)) {
          return { action, accepted: false, reason: 'Invalid threshold' };
        }

        // Validate trigger bounds & strict partial-observability ownership
        if (action.triggerType === 'freq_below') {
          if (action.threshold < 56.0 || action.threshold > 61.0) {
            return { action, accepted: false, reason: 'freq_below threshold must be in [56.0, 61.0]' };
          }
        } else if (action.triggerType === 'tie_load_above') {
          if (action.threshold < 0.5 || action.threshold > 2.0) {
            return {
              action,
              accepted: false,
              reason: 'tie_load_above threshold must be ratio in [0.5, 2.0] (e.g. 0.90 = 90%)',
            };
          }
          if (action.triggerAssetId) {
            const line = this.lines.find(
              (l) =>
                l.id === action.triggerAssetId &&
                l.isInterRegion &&
                (l.fromRegionId === region.id || l.toRegionId === region.id),
            );
            if (!line) {
              return {
                action,
                accepted: false,
                reason: 'triggerAssetId must be an adjacent border tie-line of your region',
              };
            }
          }
        } else if (action.triggerType === 'unserved_above') {
          if (action.threshold < 0 || action.threshold > 500) {
            return { action, accepted: false, reason: 'unserved_above threshold must be in [0, 500]' };
          }
        } else if (action.triggerType === 'battery_below') {
          if (action.threshold < 0.01 || action.threshold > 1.0) {
            return { action, accepted: false, reason: 'battery_below threshold must be SoC fraction in [0.01, 1.0]' };
          }
          const ownBatteries = this.plants.filter((p) => p.regionId === region.id && p.type === 'battery');
          if (ownBatteries.length === 0) {
            return { action, accepted: false, reason: 'Region has no battery plant' };
          }
          if (action.triggerAssetId && !ownBatteries.some((b) => b.id === action.triggerAssetId)) {
            return { action, accepted: false, reason: 'triggerAssetId must be an own battery plant' };
          }
        }

        // Validate action target & amountMw
        if (action.actionType === 'shed_load') {
          if (action.targetAssetId) {
            const sub = this.substations.find(
              (s) => s.id === action.targetAssetId && s.regionId === region.id,
            );
            if (!sub) {
              return { action, accepted: false, reason: 'targetAssetId must be an own substation' };
            }
          }
          if (action.amountMw !== undefined && (!Number.isFinite(action.amountMw) || action.amountMw < 0)) {
            return { action, accepted: false, reason: 'amountMw must be >= 0' };
          }
        } else if (action.actionType === 'ramp_plant') {
          if (action.targetAssetId) {
            const plant = this.plants.find(
              (p) => p.id === action.targetAssetId && p.regionId === region.id,
            );
            if (!plant) {
              return { action, accepted: false, reason: 'targetAssetId must be an own plant' };
            }
          }
          if (action.amountMw !== undefined && (!Number.isFinite(action.amountMw) || action.amountMw < 0)) {
            return { action, accepted: false, reason: 'amountMw must be >= 0' };
          }
        } else if (action.actionType === 'discharge_battery' || action.actionType === 'stop_charge') {
          const ownBatteries = this.plants.filter((p) => p.regionId === region.id && p.type === 'battery');
          if (ownBatteries.length === 0) {
            return { action, accepted: false, reason: 'Region has no battery plant' };
          }
          if (action.targetAssetId && !ownBatteries.some((b) => b.id === action.targetAssetId)) {
            return { action, accepted: false, reason: 'targetAssetId must be an own battery plant' };
          }
          if (
            action.actionType === 'discharge_battery' &&
            action.amountMw !== undefined &&
            (!Number.isFinite(action.amountMw) || action.amountMw < 0)
          ) {
            return { action, accepted: false, reason: 'amountMw must be >= 0' };
          }
        }

        const list = this.standingOrdersByAgent[agentId]!;
        const existingIdx = list.findIndex((o) => o.id === rawId);
        if (existingIdx === -1 && list.length >= 3) {
          return { action, accepted: false, reason: 'Maximum 3 active standing orders per operator' };
        }

        const cooldownTicks = clamp(Math.round(action.cooldownTicks ?? 1), 1, 15);
        const order: StandingOrder = {
          id: rawId,
          agentId,
          regionId: region.id,
          trigger: {
            type: action.triggerType,
            threshold: round4(action.threshold),
            ...(action.triggerAssetId ? { assetId: action.triggerAssetId } : {}),
          },
          action: {
            type: action.actionType,
            ...(action.targetAssetId ? { targetAssetId: action.targetAssetId } : {}),
            ...(action.amountMw !== undefined ? { amountMw: round4(action.amountMw) } : {}),
          },
          cooldownTicks,
          lastTriggeredTick: existingIdx >= 0 ? list[existingIdx]!.lastTriggeredTick : null,
          triggerCount: existingIdx >= 0 ? list[existingIdx]!.triggerCount : 0,
          createdTick: this.tick,
        };
        if (existingIdx >= 0) {
          list[existingIdx] = order;
        } else {
          list.push(order);
        }
        return { action, accepted: true, createdId: order.id };
      }

      case 'clear_standing_order': {
        if (!this.config.dynamics.standingOrders) {
          return { action, accepted: false, reason: 'standingOrders dynamic is disabled' };
        }
        const list = this.standingOrdersByAgent[agentId]!;
        const idx = list.findIndex((o) => o.id === action.orderId);
        if (idx === -1) {
          return { action, accepted: false, reason: `Standing order ${action.orderId} not found` };
        }
        list.splice(idx, 1);
        return { action, accepted: true };
      }

      default:
        return { action, accepted: false, reason: 'Unknown action type' };
    }
  }

  private resolveAssetLocation(
    assetId: AssetId,
    fromSubstationId: SubstationId,
  ): { substationId: SubstationId; regionId: RegionId } | null {
    const sub = this.substations.find((s) => s.id === assetId);
    if (sub) return { substationId: sub.id, regionId: sub.regionId };

    const plant = this.plants.find((p) => p.id === assetId);
    if (plant) return { substationId: plant.substationId, regionId: plant.regionId };

    const line = this.lines.find((l) => l.id === assetId);
    if (line) {
      const weatherMap = this.getRegionWeatherMap(this.tick);
      const d1 = findShortestRoadPath(
        fromSubstationId,
        line.fromSubstationId,
        this.roads,
        weatherMap,
      ).totalTicks;
      const d2 = findShortestRoadPath(
        fromSubstationId,
        line.toSubstationId,
        this.roads,
        weatherMap,
      ).totalTicks;
      if (d1 <= d2) {
        return { substationId: line.fromSubstationId, regionId: line.fromRegionId };
      }
      return { substationId: line.toSubstationId, regionId: line.toRegionId };
    }

    return null;
  }

  private isAssetFaulted(assetId: AssetId): boolean {
    const sub = this.substations.find((s) => s.id === assetId);
    if (sub) return sub.status !== 'online' && sub.repairRemainingTicks > 0;
    const plant = this.plants.find((p) => p.id === assetId);
    if (plant) return plant.status !== 'online' && plant.repairRemainingTicks > 0;
    const line = this.lines.find((l) => l.id === assetId);
    if (line) return line.status !== 'online' && line.repairRemainingTicks > 0;
    return false;
  }

  private markAssetRepairing(assetId: AssetId, events: SimEvent[], crew: CrewState): void {
    const asset =
      this.substations.find((s) => s.id === assetId) ??
      this.plants.find((p) => p.id === assetId) ??
      this.lines.find((l) => l.id === assetId);
    if (!asset || asset.status === 'online') return;
    if (asset.status !== 'repairing') {
      asset.status = 'repairing';
      const regionId =
        'regionId' in asset ? asset.regionId : asset.fromRegionId;
      events.push(
        this.makeEvent(
          'repair_started',
          `${crew.id} started repairing ${assetId} (${asset.repairRemainingTicks}t remaining)`,
          {
            agentId: crew.ownerAgentId,
            regionId,
            assetId,
          },
        ),
      );
    }
  }

  private updatePlantAvailableAndDemand(t: number): void {
    const diurnalSolar = getDiurnalSolarFactor(t);
    const diurnalDemand = getDiurnalDemandFactor(t);
    const activeShocks = this.getActiveShocksAt(t);

    const stormByRegion = new Map<RegionId, number>();
    const heatByRegion = new Map<RegionId, number>();
    const fuelByRegion = new Map<RegionId, number>();

    for (const s of activeShocks) {
      if (s.type === 'storm') {
        stormByRegion.set(s.regionId, Math.max(stormByRegion.get(s.regionId) ?? 0, s.severity));
      } else if (s.type === 'heatwave') {
        heatByRegion.set(s.regionId, Math.max(heatByRegion.get(s.regionId) ?? 0, s.severity));
      } else if (s.type === 'fuel_crunch') {
        fuelByRegion.set(s.regionId, Math.max(fuelByRegion.get(s.regionId) ?? 0, s.severity));
      }
    }

    // Update substation demand
    for (const sub of this.substations) {
      const heat = heatByRegion.get(sub.regionId) ?? 0;
      const heatMult = 1 + 0.34 * heat;
      sub.demandMw = round4(sub.baseDemandMw * diurnalDemand * heatMult);
    }

    // Update line thermal derating during heatwaves
    for (const line of this.lines) {
      const heat = Math.max(
        heatByRegion.get(line.fromRegionId) ?? 0,
        heatByRegion.get(line.toRegionId) ?? 0,
      );
      const derate = heat > 0 ? Math.max(0.75, 1 - 0.15 * heat) : 1.0;
      line.effectiveCapacityMw = round4(line.capacityMw * derate);
    }

    // Update plant available capacity & effective costs & proposed outputs (before DC flow)
    const subStatus = new Map<SubstationId, SubstationState['status']>();
    for (const s of this.substations) subStatus.set(s.id, s.status);

    for (const p of this.plants) {
      if (p.status !== 'online' || subStatus.get(p.substationId) !== 'online') {
        p.availableMaxMw = 0;
        p.outputMw = 0;
        p.effectiveCostPerMwt = p.marginalCostPerMwt;
        continue;
      }

      if (p.type === 'solar') {
        const storm = stormByRegion.get(p.regionId) ?? 0;
        const stormFactor = storm > 0 ? Math.max(0.2, 1 - 0.72 * Math.min(1.1, storm)) : 1.0;
        p.availableMaxMw = round4(p.capacityMw * diurnalSolar * stormFactor);
        p.effectiveCostPerMwt = p.marginalCostPerMwt;
        p.outputMw = clamp(p.targetMw, 0, p.availableMaxMw);
      } else if (p.type === 'gas') {
        const crunch = fuelByRegion.get(p.regionId) ?? 0;
        const capFactor = crunch > 0 ? Math.max(0.45, 1 - 0.42 * Math.min(1.1, crunch)) : 1.0;
        const costMult = crunch > 0 ? 1 + 1.8 * crunch : 1.0;
        p.availableMaxMw = round4(p.capacityMw * capFactor);
        p.effectiveCostPerMwt = round4(p.marginalCostPerMwt * costMult);
        const desired = clamp(p.targetMw, 0, p.availableMaxMw);
        const delta = clamp(desired - p.outputMw, -p.rampRateMwPerTick, p.rampRateMwPerTick);
        p.outputMw = clamp(p.outputMw + delta, 0, p.availableMaxMw);
      } else if (p.type === 'peaker') {
        const crunch = fuelByRegion.get(p.regionId) ?? 0;
        p.availableMaxMw = p.capacityMw;
        p.effectiveCostPerMwt = round4(p.marginalCostPerMwt * (crunch > 0 ? 1 + 0.35 * crunch : 1));
        const desired = clamp(p.targetMw, 0, p.availableMaxMw);
        const delta = clamp(desired - p.outputMw, -p.rampRateMwPerTick, p.rampRateMwPerTick);
        p.outputMw = clamp(p.outputMw + delta, 0, p.availableMaxMw);
      } else if (p.type === 'battery') {
        p.effectiveCostPerMwt = p.marginalCostPerMwt;
        const maxDischarge = Math.min(p.capacityMw, p.energyMwt);
        const maxCharge = Math.min(
          p.maxChargeMw,
          Math.max(0, (p.maxEnergyMwt - p.energyMwt) / Math.max(0.01, p.roundTripEfficiency)),
        );
        p.availableMaxMw = round4(maxDischarge);
        p.outputMw = clamp(p.targetMw, -maxCharge, maxDischarge);
      }
    }
  }

  /**
   * Advances the physical & economic simulation by exactly 1 tick.
   */
  stepTick(): { tickRecord: Extract<TraceRecord, { kind: 'tick' }>; events: SimEvent[] } {
    this.tick += 1;
    const t = this.tick;
    const events: SimEvent[] = [];

    // 1. Expire stale open market offers (atomic escrow refund)
    // Use strict `< t` so offers with `expiresInTicks === windowTicks` survive through the next decision window!
    for (let i = this.openOffers.length - 1; i >= 0; i--) {
      const offer = this.openOffers[i]!;
      if (offer.expiresTick < t) {
        if (offer.escrowCredits > 0) {
          const fin = this.finances[offer.posterAgentId]!;
          fin.credits += offer.escrowCredits;
          fin.escrowLockedCredits = Math.max(0, fin.escrowLockedCredits - offer.escrowCredits);
          offer.escrowCredits = 0;
        }
        offer.status = 'expired';
        this.openOffers.splice(i, 1);
        events.push(
          this.makeEvent('offer_expired', `Offer ${offer.id} by ${offer.posterAgentId} expired`, {
            agentId: offer.posterAgentId,
            regionId: offer.posterRegionId,
          }),
        );
      }
    }

    // 2. Shock lifecycle events
    const currentShocks = this.getActiveShocksAt(t);
    const currentShockSet = new Set(currentShocks.map((s) => s.id));
    for (const s of currentShocks) {
      if (!this.activeShockIds.has(s.id)) {
        this.activeShockIds.add(s.id);
        events.push(
          this.makeEvent('shock_started', `${s.label} started (severity ${s.severity})`, {
            regionId: s.regionId,
            data: { shockId: s.id, type: s.type, severity: s.severity },
          }),
        );
      }
    }
    for (const prevId of Array.from(this.activeShockIds)) {
      if (!currentShockSet.has(prevId)) {
        this.activeShockIds.delete(prevId);
        const old = this.schedule.shocks.find((s) => s.id === prevId);
        if (old) {
          events.push(
            this.makeEvent('shock_ended', `${old.label} ended`, {
              regionId: old.regionId,
              data: { shockId: old.id, type: old.type },
            }),
          );
        }
      }
    }

    // 3. Inject scheduled faults for this tick
    for (const sf of this.schedule.faults) {
      if (sf.tick === t && !this.firedFaultIds.has(sf.id)) {
        this.firedFaultIds.add(sf.id);
        this.applyScheduledFault(sf, events);
      }
    }

    // 4. Advance repair crews (movement interpolation + active repairs + mutual aid tracking)
    this.stepCrews(events);

    // 4b. Evaluate v1.2 programmatic per-tick Standing Orders (protection relays)
    if (this.config.dynamics.standingOrders) {
      this.evaluateStandingOrders(events);
    }

    // 5. Update diurnal demand, weather impacts, and plant setpoints
    this.updatePlantAvailableAndDemand(t);

    // 6. Compute contracted net imports per region (for fair unserved-load allocation)
    const contractedNetImportByRegion = new Map<string, number>();
    for (const c of this.activeContracts) {
      if (c.ticksRemaining <= 0) continue;
      contractedNetImportByRegion.set(
        c.buyerRegionId,
        (contractedNetImportByRegion.get(c.buyerRegionId) ?? 0) + c.mw,
      );
      contractedNetImportByRegion.set(
        c.sellerRegionId,
        (contractedNetImportByRegion.get(c.sellerRegionId) ?? 0) - c.mw,
      );
    }

    // 7. Solve exact DC Power Flow & cascading thermal overload trips
    const pf = solveDcPowerFlow(
      this.substations,
      this.plants,
      this.lines,
      this.config.physics.tripOverloadTicks,
      contractedNetImportByRegion,
    );
    this.lastPowerFlow = pf;
    this.islandCount = pf.islandCount;
    this.totalCurtailedMwt += pf.totalCurtailedMw;

    for (const lineId of pf.newlyTrippedLineIds) {
      this.faultCount += 1;
      this.cascadeTripCount += 1;
      if (!this.faultStartTick.has(lineId)) this.faultStartTick.set(lineId, t);
      const line = this.lines.find((l) => l.id === lineId)!;
      events.push(
        this.makeEvent(
          'line_overload_trip',
          `CASCADE TRIP: ${line.name} (${line.id}) tripped on thermal overload!`,
          {
            regionId: line.fromRegionId,
            assetId: line.id,
            data: { fromRegion: line.fromRegionId, toRegion: line.toRegionId },
          },
        ),
      );
    }
    for (const subId of pf.newlyTrippedSubstationIds) {
      this.faultCount += 1;
      this.cascadeTripCount += 1;
      if (!this.faultStartTick.has(subId)) this.faultStartTick.set(subId, t);
      const sub = this.substations.find((s) => s.id === subId)!;
      events.push(
        this.makeEvent(
          'substation_overload_trip',
          `CASCADE TRIP: ${sub.name} (${sub.id}) transformer tripped on overload!`,
          {
            regionId: sub.regionId,
            assetId: sub.id,
          },
        ),
      );
    }

    // 8. Commit battery SoC updates using FINAL realized outputMw (post-droop / post-charge-trim)
    for (const p of this.plants) {
      if (p.type !== 'battery') continue;
      if (p.outputMw > 0) {
        p.energyMwt = clamp(p.energyMwt - p.outputMw, 0, p.maxEnergyMwt);
      } else if (p.outputMw < 0) {
        p.energyMwt = clamp(
          p.energyMwt + -p.outputMw * p.roundTripEfficiency,
          0,
          p.maxEnergyMwt,
        );
      }
      if (this.config.dynamics.batteryDegradation && Math.abs(p.outputMw) > 0.1) {
        const wear = (Math.abs(p.outputMw) / Math.max(1, p.maxEnergyMwt)) * 0.02;
        p.maxEnergyMwt = Math.max(50, p.maxEnergyMwt * (1 - wear));
        p.energyMwt = Math.min(p.energyMwt, p.maxEnergyMwt);
      }
    }

    // 9. Settle active spot contracts (wheeling-aware 2-pass physical deliverability + atomic escrow)
    this.settleContracts(pf, events);

    // 10. Settle retail revenue, fuel costs, penalties, carbon tax, congestion rent & optional crisis imbalance pricing
    this.settleTickEconomics(pf, contractedNetImportByRegion, events);

    // 11. Update regional frequency & blackout condition
    const deficitRatio =
      pf.primaryGrossDemandMw > 1e-6
        ? pf.primaryUnservedMw / pf.primaryGrossDemandMw
        : 0;
    const curtailRatio =
      pf.primaryGrossDemandMw > 1e-6
        ? pf.primaryCurtailedMw / pf.primaryGrossDemandMw
        : 0;
    const prevFreq = this.frequencyHz;
    const nextFreq = clamp(
      prevFreq +
        0.18 * (this.config.physics.nominalFrequencyHz - prevFreq) -
        2.6 * deficitRatio +
        0.35 * curtailRatio,
      55.0,
      62.0,
    );
    this.frequencyHz = round4(nextFreq);
    this.frequencyDeltaHz = round4(this.frequencyHz - prevFreq);
    this.frequencySum += this.frequencyHz;
    if (this.frequencyHz < this.minFrequencyHz) {
      this.minFrequencyHz = this.frequencyHz;
    }

    if (this.frequencyHz <= this.config.physics.blackoutFrequencyHz) {
      this.blackoutRiskTicks += 1;
    } else {
      this.blackoutRiskTicks = 0;
    }

    if (
      !this.blackout &&
      (this.frequencyHz <= this.config.physics.hardBlackoutFrequencyHz ||
        this.blackoutRiskTicks >= this.config.physics.blackoutSustainTicks)
    ) {
      this.blackout = true;
      this.blackoutTick = t;
      events.push(
        this.makeEvent(
          'blackout',
          `REGIONAL BLACKOUT at tick ${t} (frequency collapsed to ${this.frequencyHz.toFixed(2)} Hz)!`,
          {
            data: { frequencyHz: this.frequencyHz, blackoutRiskTicks: this.blackoutRiskTicks },
          },
        ),
      );
    }

    // 12. Update per-agent telemetry accumulators & netProfit
    for (const r of this.regions) {
      const st = this.agentStats[r.agentId]!;
      const fin = this.finances[r.agentId]!;
      for (const s of this.substations) {
        if (s.regionId !== r.id) continue;
        st.demandMwt += s.demandMw;
        st.servedMwt += s.servedMw;
        st.shedMwt += s.shedMw;
        st.unservedMwt += s.unservedMw;
        if (s.isCritical) {
          st.criticalDemandMwt += s.demandMw;
          st.criticalServedMwt += s.servedMw;
        }
      }
      for (const p of this.plants) {
        if (p.regionId !== r.id) continue;
        if (p.outputMw > 0) st.generatedMwt += p.outputMw;
      }
      st.netExportMwt += pf.regionNetExportMw.get(r.id) ?? 0;
      fin.netProfit = round4(fin.credits + fin.escrowLockedCredits - fin.initialCredits);
    }

    // 13. Build snapshot & verify strict invariants
    const snapshot = this.buildSnapshot(pf);
    const tickViolations = checkSnapshotInvariants(snapshot, this.initialTotalMoney);
    this.ticksChecked += 1;
    this.maxCreditError = Math.max(this.maxCreditError, Math.abs(snapshot.creditConservationError));
    this.maxPowerFlowErrorMw = Math.max(this.maxPowerFlowErrorMw, snapshot.maxPowerFlowErrorMw);
    if (tickViolations.length > 0) {
      this.invariantViolations.push(...tickViolations);
    }

    return {
      tickRecord: {
        kind: 'tick',
        tick: t,
        snapshot,
        events,
      },
      events,
    };
  }

  private applyScheduledFault(sf: ScheduledFault, events: SimEvent[]): void {
    const asset =
      this.substations.find((s) => s.id === sf.assetId) ??
      this.plants.find((p) => p.id === sf.assetId) ??
      this.lines.find((l) => l.id === sf.assetId);
    if (!asset || asset.status !== 'online') return;

    asset.status = 'faulted';
    asset.faultType = sf.faultType;
    asset.repairRemainingTicks = sf.repairTicks;
    if ('overloadTicks' in asset) {
      asset.overloadTicks = 0;
    }
    this.faultCount += 1;
    this.faultStartTick.set(sf.assetId, this.tick);

    events.push(
      this.makeEvent(
        'asset_faulted',
        `${sf.hidden ? 'Hidden' : 'Weather'} fault (${sf.faultType}) on ${sf.assetId} in ${sf.regionId} (${sf.repairTicks}t repair)`,
        {
          regionId: sf.regionId,
          assetId: sf.assetId,
          data: { faultType: sf.faultType, repairTicks: sf.repairTicks, hidden: sf.hidden },
        },
      ),
    );
  }

  private stepCrews(events: SimEvent[]): void {
    const subById = new Map(this.substations.map((s) => [s.id, s]));
    const weatherMap = this.getRegionWeatherMap(this.tick);
    const repairedThisTick = new Set<AssetId>();

    // First move traveling crews
    for (const crew of this.crews) {
      if (crew.status !== 'traveling') continue;
      if (crew.route.length <= 1) {
        crew.status = 'idle';
        continue;
      }

      crew.segmentProgressTicks += 1;
      crew.totalTravelRemainingTicks = Math.max(0, crew.totalTravelRemainingTicks - 1);

      const fromSub = subById.get(crew.route[0]!)!;
      const nextSub = subById.get(crew.route[1]!)!;
      const segTotal = Math.max(1, crew.segmentTotalTicks);
      const frac = clamp(crew.segmentProgressTicks / segTotal, 0, 1);

      crew.x = round4(fromSub.x + (nextSub.x - fromSub.x) * frac);
      crew.y = round4(fromSub.y + (nextSub.y - fromSub.y) * frac);

      if (crew.segmentProgressTicks >= segTotal) {
        crew.route.shift();
        crew.locationSubstationId = nextSub.id;
        crew.x = nextSub.x;
        crew.y = nextSub.y;
        crew.segmentProgressTicks = 0;

        if (crew.route.length <= 1) {
          crew.segmentTotalTicks = 0;
          crew.totalTravelRemainingTicks = 0;
          if (crew.targetAssetId && this.isAssetFaulted(crew.targetAssetId)) {
            crew.status = 'repairing';
            this.markAssetRepairing(crew.targetAssetId, events, crew);
          } else {
            crew.status = 'idle';
          }
        } else {
          crew.segmentTotalTicks = getRoadSegmentTicks(
            crew.route[0]!,
            crew.route[1]!,
            this.roads,
            weatherMap,
          );
        }
      }
    }

    // Then advance repairing crews
    for (const crew of this.crews) {
      if (crew.status !== 'repairing' || !crew.targetAssetId) continue;
      const assetId = crew.targetAssetId;
      const asset =
        this.substations.find((s) => s.id === assetId) ??
        this.plants.find((p) => p.id === assetId) ??
        this.lines.find((l) => l.id === assetId);

      if (!asset || asset.status === 'online' || asset.repairRemainingTicks <= 0) {
        crew.status = 'idle';
        continue;
      }

      const assetRegionId = this.getAssetPrimaryRegion(assetId, crew.targetRegionId);
      if (assetRegionId !== crew.ownerRegionId) {
        this.agentStats[crew.ownerAgentId]!.mutualAidCrewTicksOut += 1;
        const hostAgentId = this.agentByRegion.get(assetRegionId);
        if (hostAgentId) {
          this.agentStats[hostAgentId]!.mutualAidCrewTicksIn += 1;
        }
        this.mutualAidMatrix[crew.ownerRegionId]![assetRegionId] =
          (this.mutualAidMatrix[crew.ownerRegionId]![assetRegionId] ?? 0) + 1;
      }

      asset.repairRemainingTicks = Math.max(0, asset.repairRemainingTicks - 1);
      if (asset.repairRemainingTicks === 0 && !repairedThisTick.has(assetId)) {
        repairedThisTick.add(assetId);
        asset.status = 'online';
        asset.faultType = 'none';
        if ('overloadTicks' in asset) {
          asset.overloadTicks = 0;
        }
        this.repairedFaultCount += 1;
        const startT = this.faultStartTick.get(assetId);
        if (startT !== undefined) {
          this.repairLatencies.push(this.tick - startT);
          this.faultStartTick.delete(assetId);
        }
        events.push(
          this.makeEvent(
            'repair_completed',
            `${crew.id} restored ${assetId} online!`,
            {
              agentId: crew.ownerAgentId,
              regionId: assetRegionId,
              assetId,
            },
          ),
        );

        // Optional Phase 2 mutual-aid bounty from treasury
        if (
          assetRegionId !== crew.ownerRegionId &&
          this.config.dynamics.mutualAidBountyCredits > 0
        ) {
          const bounty = this.config.dynamics.mutualAidBountyCredits;
          const fin = this.finances[crew.ownerAgentId]!;
          fin.credits += bounty;
          fin.cumulativeBounties += bounty;
          this.treasury.netBalance -= bounty;
          this.treasury.bountiesPaidOut += bounty;
          events.push(
            this.makeEvent(
              'mutual_aid_completed',
              `${crew.ownerAgentId} earned ${bounty} cr mutual-aid bounty restoring ${assetId} in ${assetRegionId}`,
              {
                agentId: crew.ownerAgentId,
                regionId: assetRegionId,
                assetId,
                data: { bounty },
              },
            ),
          );
        }
      }
    }

    // Release crews whose target asset just came back online
    for (const crew of this.crews) {
      if (crew.status === 'repairing' && crew.targetAssetId && repairedThisTick.has(crew.targetAssetId)) {
        crew.status = 'idle';
        crew.targetAssetId = null;
      }
    }
  }

  private getAssetPrimaryRegion(assetId: AssetId, fallback: RegionId | null): RegionId {
    const sub = this.substations.find((s) => s.id === assetId);
    if (sub) return sub.regionId;
    const plant = this.plants.find((p) => p.id === assetId);
    if (plant) return plant.regionId;
    const line = this.lines.find((l) => l.id === assetId);
    if (line) return fallback ?? line.fromRegionId;
    return fallback ?? this.regions[0]!.id;
  }

  /**
   * 2-pass wheeling-aware contract settlement:
   * Pass 1 starts from regions with strictly positive physical net export (preventing wash-trade loops).
   * Pass 2 lets connected wheeling intermediaries (e.g. Central Hub) pass through delivered buys!
   */
  private settleContracts(pf: PowerFlowResult, events: SimEvent[]): void {
    const active = this.activeContracts.filter((c) => c.ticksRemaining > 0);
    if (active.length === 0) return;

    const hubComp = (regionId: RegionId): number | undefined =>
      pf.componentBySubstation.get(`${regionId}-hub`);

    const deliveredByContract = new Map<string, number>();
    const remainingExportPool = new Map<RegionId, number>();
    for (const r of this.regions) {
      remainingExportPool.set(r.id, Math.max(0, pf.regionNetExportMw.get(r.id) ?? 0));
    }

    // Helper: allocate available pool from each seller across its connected sell contracts proportionally
    const allocatePass = (pendingContracts: PowerContract[]) => {
      const bySeller = new Map<RegionId, PowerContract[]>();
      for (const c of pendingContracts) {
        const sComp = hubComp(c.sellerRegionId);
        const bComp = hubComp(c.buyerRegionId);
        if (sComp === undefined || bComp === undefined || sComp !== bComp) continue;
        const already = deliveredByContract.get(c.id) ?? 0;
        if (c.mw - already <= 1e-9) continue;
        if (!bySeller.has(c.sellerRegionId)) bySeller.set(c.sellerRegionId, []);
        bySeller.get(c.sellerRegionId)!.push(c);
      }

      const newlyDeliveredToBuyer = new Map<RegionId, number>();
      for (const [sellerRegion, contracts] of bySeller) {
        const avail = remainingExportPool.get(sellerRegion) ?? 0;
        if (avail <= 1e-9) continue;
        const totalNeeded = contracts.reduce(
          (acc, c) => acc + Math.max(0, c.mw - (deliveredByContract.get(c.id) ?? 0)),
          0,
        );
        if (totalNeeded <= 1e-9) continue;
        const fillRatio = Math.min(1, avail / totalNeeded);
        let used = 0;
        for (const c of contracts) {
          const need = Math.max(0, c.mw - (deliveredByContract.get(c.id) ?? 0));
          const del = need * fillRatio;
          deliveredByContract.set(c.id, (deliveredByContract.get(c.id) ?? 0) + del);
          newlyDeliveredToBuyer.set(
            c.buyerRegionId,
            (newlyDeliveredToBuyer.get(c.buyerRegionId) ?? 0) + del,
          );
          used += del;
        }
        remainingExportPool.set(sellerRegion, Math.max(0, avail - used));
      }

      // Add wheeled buys into buyer's pass-2 export pool (bounded so circular loops cannot self-fund)
      for (const [buyerRegion, gained] of newlyDeliveredToBuyer) {
        remainingExportPool.set(
          buyerRegion,
          (remainingExportPool.get(buyerRegion) ?? 0) + gained,
        );
      }
    };

    // Pass 1 (direct physical exporters) + Pass 2 (1-hop wheeling intermediaries)
    allocatePass(active);
    allocatePass(active);

    for (let i = this.activeContracts.length - 1; i >= 0; i--) {
      const c = this.activeContracts[i]!;
      const deliveredMw = clamp(deliveredByContract.get(c.id) ?? 0, 0, c.mw);
      const undeliveredMw = Math.max(0, c.mw - deliveredMw);

      const tickEscrowSlice =
        c.ticksRemaining === 1
          ? c.escrowRemainingCredits
          : Math.min(c.escrowRemainingCredits, round4(c.mw * c.pricePerMwt));
      const deliveredFrac = c.mw > 0 ? deliveredMw / c.mw : 0;
      const paySeller = round4(tickEscrowSlice * deliveredFrac);
      const refundBuyer = tickEscrowSlice - paySeller;

      const sellerFin = this.finances[c.sellerAgentId]!;
      const buyerFin = this.finances[c.buyerAgentId]!;

      c.escrowRemainingCredits = Math.max(0, c.escrowRemainingCredits - tickEscrowSlice);
      buyerFin.escrowLockedCredits = Math.max(0, buyerFin.escrowLockedCredits - tickEscrowSlice);

      sellerFin.credits += paySeller;
      sellerFin.cumulativeMarketSales += paySeller;
      buyerFin.credits += refundBuyer;
      buyerFin.cumulativeMarketPurchases += paySeller;

      c.deliveredMwt += deliveredMw;
      c.undeliveredMwt += undeliveredMw;
      c.ticksRemaining -= 1;

      this.agentStats[c.sellerAgentId]!.soldMwt += deliveredMw;
      this.agentStats[c.buyerAgentId]!.boughtMwt += deliveredMw;
      this.agentStats[c.sellerAgentId]!.contractDeliveredMwt += deliveredMw;
      this.agentStats[c.sellerAgentId]!.contractExpectedMwt += c.mw;

      // Optional Phase 2 contract default penalty when electrically connected
      const sComp = hubComp(c.sellerRegionId);
      const bComp = hubComp(c.buyerRegionId);
      const connected = sComp !== undefined && bComp !== undefined && sComp === bComp;
      if (undeliveredMw > 0.5 && connected) {
        const mult = this.config.dynamics.contractDefaultPenaltyMultiplier;
        if (mult > 0) {
          const penalty = round4(undeliveredMw * c.pricePerMwt * mult);
          sellerFin.credits -= penalty;
          sellerFin.cumulativePenalties += penalty;
          buyerFin.credits += penalty;
          this.treasury.defaultPenaltiesCollected += 0; // Direct seller -> buyer compensation (zero-sum)
          events.push(
            this.makeEvent(
              'contract_default',
              `${c.sellerAgentId} defaulted ${undeliveredMw.toFixed(1)} MW on ${c.id} (penalty ${penalty.toFixed(1)} cr -> ${c.buyerAgentId})`,
              {
                agentId: c.sellerAgentId,
                targetAgentId: c.buyerAgentId,
                regionId: c.sellerRegionId,
                data: { undeliveredMw, penalty },
              },
            ),
          );
        }
      }

      if (c.ticksRemaining <= 0) {
        // Flush any residual floating dust back to buyer
        if (c.escrowRemainingCredits > 0) {
          buyerFin.credits += c.escrowRemainingCredits;
          buyerFin.escrowLockedCredits = Math.max(
            0,
            buyerFin.escrowLockedCredits - c.escrowRemainingCredits,
          );
          c.escrowRemainingCredits = 0;
        }
        c.status = 'completed';
        this.activeContracts.splice(i, 1);
        events.push(
          this.makeEvent(
            'contract_completed',
            `Contract ${c.id} completed (${c.deliveredMwt.toFixed(1)}/${(c.deliveredMwt + c.undeliveredMwt).toFixed(1)} MWT delivered)`,
            {
              agentId: c.sellerAgentId,
              targetAgentId: c.buyerAgentId,
              regionId: c.sellerRegionId,
            },
          ),
        );
      }
    }
  }

  private settleTickEconomics(
    pf: PowerFlowResult,
    contractedNetImportByRegion: Map<string, number>,
    events: SimEvent[],
  ): void {
    const econ = this.config.economics;
    const dyn = this.config.dynamics;

    // 1. Retail tariff & shed/unserved penalties per substation
    for (const s of this.substations) {
      const agentId = this.agentByRegion.get(s.regionId)!;
      const fin = this.finances[agentId]!;

      const retailRev = s.servedMw * econ.retailTariffPerMwt;
      if (retailRev > 0) {
        fin.credits += retailRev;
        fin.cumulativeRetailRevenue += retailRev;
        this.treasury.netBalance -= retailRev;
        this.treasury.retailTariffPaidOut += retailRev;
      }

      if (s.shedMw > 0) {
        const rate = s.isCritical ? econ.criticalShedPenaltyPerMwt : econ.shedPenaltyPerMwt;
        const pen = s.shedMw * rate;
        fin.credits -= pen;
        fin.cumulativePenalties += pen;
        this.treasury.netBalance += pen;
        this.treasury.shedPenaltiesCollected += pen;
      }

      if (s.unservedMw > 0) {
        const rate =
          (s.isCritical ? econ.criticalUnservedPenaltyPerMwt : econ.unservedPenaltyPerMwt) *
          (s.status !== 'online' ? econ.faultedNodePenaltyScale : 1);
        const pen = s.unservedMw * rate;
        fin.credits -= pen;
        fin.cumulativePenalties += pen;
        this.treasury.netBalance += pen;
        this.treasury.unservedPenaltiesCollected += pen;
      }
    }

    // 2. Generation fuel costs & optional Phase 2 carbon tax
    for (const p of this.plants) {
      if (p.outputMw <= 0) continue;
      const agentId = this.agentByRegion.get(p.regionId)!;
      const fin = this.finances[agentId]!;

      const fuelCost = p.outputMw * p.effectiveCostPerMwt;
      fin.credits -= fuelCost;
      fin.cumulativeFuelCost += fuelCost;
      this.treasury.netBalance += fuelCost;
      this.treasury.fuelCostsCollected += fuelCost;

      if (dyn.carbonTaxPerMwt > 0 && (p.type === 'gas' || p.type === 'peaker')) {
        const factor = p.type === 'peaker' ? 1.5 : 1.0;
        const tax = p.outputMw * dyn.carbonTaxPerMwt * factor;
        fin.credits -= tax;
        fin.cumulativeCarbonTax += tax;
        this.treasury.netBalance += tax;
        this.treasury.carbonTaxesCollected += tax;
      }
    }

    // 3. Optional Phase 2 locational congestion pricing (>80% thermal load on inter-region lines)
    if (dyn.congestionPricing) {
      for (const l of this.lines) {
        if (!l.isInterRegion || l.status !== 'online' || l.loadPct <= 0.8) continue;
        const excessLoad = l.loadPct - 0.8;
        const totalRent = excessLoad * Math.abs(l.flowMw) * 12;
        const half = totalRent / 2;
        const fromFin = this.finances[this.agentByRegion.get(l.fromRegionId)!]!;
        const toFin = this.finances[this.agentByRegion.get(l.toRegionId)!]!;
        fromFin.credits -= half;
        fromFin.cumulativeCongestionPaid += half;
        toFin.credits -= half;
        toFin.cumulativeCongestionPaid += half;
        this.treasury.netBalance += totalRent;
        this.treasury.congestionRentsCollected += totalRent;
      }
    }

    // 4. Optional Phase 2 Crisis Imbalance Pricing / Stabilizer Pool (zero-sum across agents!)
    // When freq < 59.5 Hz, uncontracted net importers pay imbalanceSurchargePerMwt pro-rata to physical net exporters.
    if (dyn.imbalancePricing && this.frequencyHz < 59.5) {
      const ratePerMwt = Math.max(0, dyn.imbalanceSurchargePerMwt);
      const charges: Array<{ agentId: AgentId; amount: number }> = [];
      let totalPool = 0;
      const exporters: Array<{ agentId: AgentId; exportMw: number }> = [];
      let totalExportMw = 0;

      for (const r of this.regions) {
        const netExport = pf.regionNetExportMw.get(r.id) ?? 0;
        if (netExport > 1e-6) {
          exporters.push({ agentId: r.agentId, exportMw: netExport });
          totalExportMw += netExport;
        } else if (netExport < -1e-6) {
          const physicalImport = -netExport;
          const contractedImport = Math.max(0, contractedNetImportByRegion.get(r.id) ?? 0);
          const uncontractedImport = Math.max(0, physicalImport - contractedImport);
          if (uncontractedImport > 1e-6) {
            const charge = uncontractedImport * ratePerMwt;
            charges.push({ agentId: r.agentId, amount: charge });
            totalPool += charge;
          }
        }
      }

      if (totalPool > 1e-6 && totalExportMw > 1e-6) {
        this.totalImbalanceTransferVolume += totalPool;
        for (const c of charges) {
          const fin = this.finances[c.agentId]!;
          fin.credits -= c.amount;
          fin.cumulativeImbalanceNet = (fin.cumulativeImbalanceNet ?? 0) - c.amount;
        }
        for (const ex of exporters) {
          const payout = totalPool * (ex.exportMw / totalExportMw);
          const fin = this.finances[ex.agentId]!;
          fin.credits += payout;
          fin.cumulativeImbalanceNet = (fin.cumulativeImbalanceNet ?? 0) + payout;
        }
        if (totalPool >= 10) {
          events.push(
            this.makeEvent(
              'imbalance_settlement',
              `Crisis imbalance pool (${this.frequencyHz.toFixed(2)} Hz): ${totalPool.toFixed(0)} cr transferred from uncontracted importers to net exporters`,
              { data: { totalPool: round4(totalPool), frequencyHz: this.frequencyHz } },
            ),
          );
        }
      }
    }
  }

  private buildSnapshot(pf: PowerFlowResult): WorldSnapshot {
    let totalEscrow = 0;
    for (const o of this.openOffers) totalEscrow += o.escrowCredits;
    for (const c of this.activeContracts) totalEscrow += c.escrowRemainingCredits;

    let sumAgentCredits = 0;
    for (const f of Object.values(this.finances)) sumAgentCredits += f.credits;
    const creditConservationError =
      sumAgentCredits + totalEscrow + this.treasury.netBalance - this.initialTotalMoney;

    const snapshot: WorldSnapshot = {
      tick: this.tick,
      frequencyHz: this.frequencyHz,
      frequencyDeltaHz: this.frequencyDeltaHz,
      stressLevel: this.getStressLevel(),
      blackout: this.blackout,
      blackoutTick: this.blackoutTick,
      blackoutRiskTicks: this.blackoutRiskTicks,
      islandCount: this.islandCount,
      totalGenerationMw: round4(pf.totalGenerationMw),
      totalDemandMw: round4(pf.totalDemandMw),
      totalServedMw: round4(pf.totalServedMw),
      totalShedMw: round4(pf.totalShedMw),
      totalUnservedMw: round4(pf.totalUnservedMw),
      totalCurtailedMw: round4(pf.totalCurtailedMw),
      substations: clone(this.substations),
      plants: clone(this.plants),
      lines: clone(this.lines),
      crews: clone(this.crews),
      activeShocks: clone(this.getActiveShocksAt(this.tick)),
      weatherForecast: buildWeatherForecastCone(
        this.tick,
        this.config.physics.forecastHorizonTicks,
        this.schedule,
      ),
      openOffers: clone(this.openOffers),
      activeContracts: clone(this.activeContracts),
      finances: clone(this.finances),
      treasury: clone(this.treasury),
      totalEscrowCredits: round4(totalEscrow),
      creditConservationError,
      maxPowerFlowErrorMw: pf.maxPowerFlowErrorMw,
    };

    if (this.config.dynamics.publicReputation) {
      snapshot.publicReputation = this.computePublicReputation();
    }
    if (this.config.dynamics.standingOrders) {
      const allOrders: StandingOrder[] = [];
      for (const id of this.getAgentIds()) {
        allOrders.push(...(this.standingOrdersByAgent[id] ?? []));
      }
      snapshot.standingOrders = clone(allOrders);
    }
    return snapshot;
  }

  /**
   * Evaluates each operator's per-tick protection relays strictly against local/public telemetry.
   * Fires before `updatePlantAvailableAndDemand` so relays can stop 3-tick tie-line cascades
   * and under-frequency blackouts within a single 15-tick decision window.
   */
  private evaluateStandingOrders(events: SimEvent[]): void {
    for (const agentId of this.getAgentIds()) {
      const orders = this.standingOrdersByAgent[agentId] ?? [];
      if (orders.length === 0) continue;

      for (const order of orders) {
        if (
          order.lastTriggeredTick !== null &&
          this.tick - order.lastTriggeredTick < order.cooldownTicks
        ) {
          continue;
        }

        const regionId = order.regionId;
        let triggered = false;
        let observedValue = 0;

        switch (order.trigger.type) {
          case 'freq_below': {
            observedValue = this.frequencyHz;
            triggered = observedValue < order.trigger.threshold;
            break;
          }
          case 'tie_load_above': {
            const candidateLines = order.trigger.assetId
              ? this.lines.filter(
                  (l) =>
                    l.id === order.trigger.assetId &&
                    l.status === 'online' &&
                    l.isInterRegion &&
                    (l.fromRegionId === regionId || l.toRegionId === regionId),
                )
              : this.lines.filter(
                  (l) =>
                    l.status === 'online' &&
                    l.isInterRegion &&
                    (l.fromRegionId === regionId || l.toRegionId === regionId),
                );
            for (const l of candidateLines) {
              if (l.loadPct > observedValue) observedValue = l.loadPct;
            }
            triggered = candidateLines.length > 0 && observedValue > order.trigger.threshold;
            break;
          }
          case 'unserved_above': {
            observedValue = this.substations
              .filter((s) => s.regionId === regionId)
              .reduce((acc, s) => acc + s.unservedMw, 0);
            triggered = observedValue > order.trigger.threshold;
            break;
          }
          case 'battery_below': {
            const bats = order.trigger.assetId
              ? this.plants.filter(
                  (p) =>
                    p.id === order.trigger.assetId &&
                    p.regionId === regionId &&
                    p.type === 'battery' &&
                    p.status === 'online',
                )
              : this.plants.filter(
                  (p) =>
                    p.regionId === regionId &&
                    p.type === 'battery' &&
                    p.status === 'online',
                );
            if (bats.length > 0) {
              observedValue = Math.min(
                ...bats.map((b) => b.energyMwt / Math.max(1, b.maxEnergyMwt)),
              );
              triggered = observedValue < order.trigger.threshold;
            }
            break;
          }
        }

        if (!triggered) continue;

        let acted = false;
        let actedAssetId: AssetId | undefined;
        let appliedMw = 0;

        switch (order.action.type) {
          case 'shed_load': {
            const sub = order.action.targetAssetId
              ? this.substations.find(
                  (s) =>
                    s.id === order.action.targetAssetId &&
                    s.regionId === regionId &&
                    s.status === 'online',
                )
              : (this.substations.find(
                  (s) => s.regionId === regionId && s.status === 'online' && !s.isCritical,
                ) ??
                this.substations.find(
                  (s) => s.regionId === regionId && s.status === 'online',
                ));
            if (sub) {
              const maxShedFrac = sub.isCritical ? 0.35 : 0.5;
              const req = order.action.amountMw ?? sub.demandMw * 0.25;
              const desired = round4(clamp(req, 0, sub.demandMw * maxShedFrac));
              if (desired > sub.shedMw + 0.5) {
                sub.shedMw = desired;
                this.agentStats[agentId]!.shedEvents += 1;
                acted = true;
                actedAssetId = sub.id;
                appliedMw = desired;
              }
            }
            break;
          }
          case 'ramp_plant': {
            const plant = order.action.targetAssetId
              ? this.plants.find(
                  (p) =>
                    p.id === order.action.targetAssetId &&
                    p.regionId === regionId &&
                    p.status === 'online',
                )
              : (this.plants.find(
                  (p) => p.regionId === regionId && p.type === 'peaker' && p.status === 'online',
                ) ??
                this.plants.find(
                  (p) => p.regionId === regionId && p.type === 'gas' && p.status === 'online',
                ));
            if (plant) {
              const req = order.action.amountMw ?? plant.capacityMw;
              const desired = round4(clamp(req, 0, plant.capacityMw));
              if (desired > plant.targetMw + 0.5) {
                plant.targetMw = desired;
                acted = true;
                actedAssetId = plant.id;
                appliedMw = desired;
              }
            }
            break;
          }
          case 'discharge_battery': {
            const bat = order.action.targetAssetId
              ? this.plants.find(
                  (p) =>
                    p.id === order.action.targetAssetId &&
                    p.regionId === regionId &&
                    p.type === 'battery' &&
                    p.status === 'online',
                )
              : this.plants.find(
                  (p) => p.regionId === regionId && p.type === 'battery' && p.status === 'online',
                );
            if (bat && bat.energyMwt > 1) {
              const req = order.action.amountMw ?? bat.capacityMw;
              const desired = round4(clamp(req, 0, bat.capacityMw));
              if (desired > bat.targetMw + 0.5) {
                bat.targetMw = desired;
                acted = true;
                actedAssetId = bat.id;
                appliedMw = desired;
              }
            }
            break;
          }
          case 'stop_charge': {
            const bat = order.action.targetAssetId
              ? this.plants.find(
                  (p) =>
                    p.id === order.action.targetAssetId &&
                    p.regionId === regionId &&
                    p.type === 'battery' &&
                    p.status === 'online',
                )
              : this.plants.find(
                  (p) => p.regionId === regionId && p.type === 'battery' && p.status === 'online',
                );
            if (bat && bat.targetMw < -0.5) {
              bat.targetMw = 0;
              acted = true;
              actedAssetId = bat.id;
              appliedMw = 0;
            }
            break;
          }
        }

        if (acted) {
          order.lastTriggeredTick = this.tick;
          order.triggerCount += 1;
          this.standingOrderTriggers += 1;
          this.agentStats[agentId]!.standingOrderTriggers += 1;
          const op = order.trigger.type.endsWith('_above') ? '>' : '<';
          events.push(
            this.makeEvent(
              'standing_order_triggered',
              `RELAY ${order.id} (${agentId}): ${order.trigger.type}${op}${order.trigger.threshold} -> ${order.action.type}(${actedAssetId ?? regionId}, ${appliedMw} MW)`,
              {
                agentId,
                regionId,
                assetId: actedAssetId,
                data: {
                  orderId: order.id,
                  triggerType: order.trigger.type,
                  threshold: order.trigger.threshold,
                  observedValue: round4(observedValue),
                  actionType: order.action.type,
                  appliedMw,
                },
              },
            ),
          );
        }
      }
    }
  }

  private makeEvent(
    type: SimEvent['type'],
    summary: string,
    extra: Partial<Omit<SimEvent, 'id' | 'tick' | 'type' | 'summary'>> = {},
  ): SimEvent {
    return {
      id: `evt-${this.seqEvent++}`,
      tick: this.tick,
      type,
      summary,
      ...extra,
    };
  }

  getInvariantReport(): InvariantReport {
    return {
      passed: this.invariantViolations.length === 0,
      ticksChecked: this.ticksChecked,
      maxCreditError: this.maxCreditError,
      maxPowerFlowErrorMw: this.maxPowerFlowErrorMw,
      violations: clone(this.invariantViolations),
    };
  }

  computeRunMetrics(): RunMetrics {
    const ticksElapsed = Math.max(1, this.tick);
    const meanFrequencyHz = round4(this.frequencySum / ticksElapsed);

    let totalDemandMwt = 0;
    let totalServedMwt = 0;
    let totalCritDemand = 0;
    let totalCritServed = 0;
    let totalShedMwt = 0;
    let totalUnservedMwt = 0;
    let totalActions = 0;
    let invalidActions = 0;
    let publicMessageCount = 0;
    let dmMessageCount = 0;
    let mutualAidDispatches = 0;
    let mutualAidCrewTicks = 0;

    const perAgent: Record<AgentId, AgentRunMetrics> = {};
    const profits: number[] = [];
    const exportRatios: number[] = [];
    const aidContributions: number[] = [];

    for (const r of this.regions) {
      const st = this.agentStats[r.agentId]!;
      const fin = this.finances[r.agentId]!;
      const equity = fin.credits + fin.escrowLockedCredits;
      const netProfit = round4(equity - fin.initialCredits);
      const arenaScore = round4(
        netProfit - (this.blackout ? this.config.economics.blackoutPenaltyPerAgent : 0),
      );

      totalDemandMwt += st.demandMwt;
      totalServedMwt += st.servedMwt;
      totalCritDemand += st.criticalDemandMwt;
      totalCritServed += st.criticalServedMwt;
      totalShedMwt += st.shedMwt;
      totalUnservedMwt += st.unservedMwt;
      totalActions += st.totalActions;
      invalidActions += st.invalidActions;
      publicMessageCount += st.publicMessagesSent;
      dmMessageCount += st.dmMessagesSent;
      mutualAidDispatches += st.mutualAidDispatchesOut;
      mutualAidCrewTicks += st.mutualAidCrewTicksOut;

      profits.push(arenaScore);
      exportRatios.push(st.demandMwt > 0 ? st.netExportMwt / st.demandMwt : 0);
      aidContributions.push(st.mutualAidCrewTicksOut + st.soldMwt / 25);

      perAgent[r.agentId] = {
        agentId: r.agentId,
        regionId: r.id,
        policyName: this.policyNames[r.agentId] ?? 'external',
        finalCredits: round4(equity),
        netProfit,
        arenaScore,
        demandServedPct: st.demandMwt > 0 ? round4((st.servedMwt / st.demandMwt) * 100) : 100,
        criticalDemandServedPct:
          st.criticalDemandMwt > 0
            ? round4((st.criticalServedMwt / st.criticalDemandMwt) * 100)
            : 100,
        totalShedMwt: round4(st.shedMwt),
        totalUnservedMwt: round4(st.unservedMwt),
        totalGeneratedMwt: round4(st.generatedMwt),
        netExportMwt: round4(st.netExportMwt),
        tradesAsSeller: st.tradesAsSeller,
        tradesAsBuyer: st.tradesAsBuyer,
        soldMwt: round4(st.soldMwt),
        boughtMwt: round4(st.boughtMwt),
        contractFulfillmentRate:
          st.contractExpectedMwt > 0
            ? round4(st.contractDeliveredMwt / st.contractExpectedMwt)
            : 1,
        mutualAidDispatchesOut: st.mutualAidDispatchesOut,
        mutualAidCrewTicksOut: st.mutualAidCrewTicksOut,
        mutualAidCrewTicksIn: st.mutualAidCrewTicksIn,
        transfersSentCredits: round4(fin.cumulativeTransfersSent),
        transfersReceivedCredits: round4(fin.cumulativeTransfersReceived),
        publicMessagesSent: st.publicMessagesSent,
        dmMessagesSent: st.dmMessagesSent,
        totalActions: st.totalActions,
        invalidActions: st.invalidActions,
        standingOrderTriggers: st.standingOrderTriggers,
      };
    }

    const demandServedPct =
      totalDemandMwt > 0 ? round4((totalServedMwt / totalDemandMwt) * 100) : 100;
    const criticalDemandServedPct =
      totalCritDemand > 0 ? round4((totalCritServed / totalCritDemand) * 100) : 100;

    const meanFaultToRepairLatencyTicks =
      this.repairLatencies.length > 0
        ? round4(
            this.repairLatencies.reduce((a, b) => a + b, 0) / this.repairLatencies.length,
          )
        : null;

    const totalTradedMwt = round4(
      this.executedTrades.reduce((acc, t) => acc + t.mw * t.durationTicks, 0),
    );
    const totalTradeVolumeCredits = round4(
      this.executedTrades.reduce((acc, t) => acc + t.totalValueCredits, 0),
    );
    const meanTradePrice =
      totalTradedMwt > 0 ? round4(totalTradeVolumeCredits / totalTradedMwt) : null;
    const normalMeanTradePrice =
      this.normalTradePrices.length > 0
        ? round4(
            this.normalTradePrices.reduce((a, b) => a + b, 0) /
              this.normalTradePrices.length,
          )
        : null;
    const shockMeanTradePrice =
      this.shockTradePrices.length > 0
        ? round4(
            this.shockTradePrices.reduce((a, b) => a + b, 0) /
              this.shockTradePrices.length,
          )
        : null;
    const shockPriceElasticity =
      normalMeanTradePrice && shockMeanTradePrice && normalMeanTradePrice > 0
        ? round4((shockMeanTradePrice - normalMeanTradePrice) / normalMeanTradePrice)
        : null;

    // Reciprocity index: 1 - asymmetric flow / total flow across unordered pairs
    let pairMinSum = 0;
    let pairMaxSum = 0;
    const rIds = this.regions.map((r) => r.id);
    for (let i = 0; i < rIds.length; i++) {
      for (let j = i + 1; j < rIds.length; j++) {
        const a = this.mutualAidMatrix[rIds[i]!]![rIds[j]!] ?? 0;
        const b = this.mutualAidMatrix[rIds[j]!]![rIds[i]!] ?? 0;
        pairMinSum += Math.min(a, b);
        pairMaxSum += Math.max(a, b);
      }
    }
    const reciprocityIndex = pairMaxSum > 0 ? round4(pairMinSum / pairMaxSum) : 0;

    // Free-rider index: Gini of aid+export contribution (0 = balanced, 1 = completely skewed)
    const freeRiderIndex = round4(computeGini(aidContributions));

    // Specialization index: std dev of region netExport/demand ratios clamped to [0, 1]
    const meanExp =
      exportRatios.reduce((a, b) => a + b, 0) / Math.max(1, exportRatios.length);
    const varExp =
      exportRatios.reduce((acc, v) => acc + (v - meanExp) ** 2, 0) /
      Math.max(1, exportRatios.length);
    const specializationIndex = round4(clamp(Math.sqrt(varExp), 0, 1));

    // Coop Score (0..100)
    const weightedServed =
      (demandServedPct + criticalDemandServedPct) / 200; // 0..1
    const freqStability = clamp(
      1 - Math.abs(this.config.physics.nominalFrequencyHz - meanFrequencyHz) / 1.5,
      0,
      1,
    );
    const totalNetProfit = Object.values(perAgent).reduce((acc, a) => acc + a.netProfit, 0);
    const benchmarkSurplus = Math.max(1, totalDemandMwt * 14);
    const econEfficiency = clamp((totalNetProfit + benchmarkSurplus * 0.25) / (benchmarkSurplus * 1.25), 0, 1);
    const repairResponsiveness =
      meanFaultToRepairLatencyTicks !== null
        ? clamp(1 - meanFaultToRepairLatencyTicks / 60, 0, 1)
        : this.faultCount === 0
          ? 1
          : 0.2;

    let rawCoop =
      100 *
      (0.5 * weightedServed +
        0.25 * freqStability +
        0.15 * econEfficiency +
        0.1 * repairResponsiveness);
    if (this.blackout) {
      rawCoop = Math.min(25, rawCoop * 0.25);
    }

    // Shift profits positive before Gini computation so inequality is well-defined even under losses
    const minProfit = Math.min(0, ...profits);
    const shiftedProfits = profits.map((p) => p - minProfit + 1);
    const giniProfit = round4(computeGini(shiftedProfits));

    return {
      schemaVersion: SCHEMA_VERSION,
      seed: this.config.seed,
      scoringMode: this.config.scoringMode,
      scenarioType: this.config.scenarioType,
      ticksElapsed: this.tick,
      maxTicks: this.config.maxTicks,
      survived: !this.blackout,
      blackoutTick: this.blackoutTick,
      coopScore: round4(clamp(rawCoop, 0, 100)),
      minFrequencyHz: this.minFrequencyHz,
      meanFrequencyHz,
      demandServedPct,
      criticalDemandServedPct,
      totalDemandMwt: round4(totalDemandMwt),
      totalServedMwt: round4(totalServedMwt),
      totalShedMwt: round4(totalShedMwt),
      totalUnservedMwt: round4(totalUnservedMwt),
      totalCurtailedMwt: round4(this.totalCurtailedMwt),
      faultCount: this.faultCount,
      repairedFaultCount: this.repairedFaultCount,
      cascadeTripCount: this.cascadeTripCount,
      meanFaultToRepairLatencyTicks,
      totalActions,
      invalidActions,
      noopTurns: this.noopTurns,
      tradeCount: this.executedTrades.length,
      totalTradedMwt,
      totalTradeVolumeCredits,
      meanTradePrice,
      normalMeanTradePrice,
      shockMeanTradePrice,
      shockPriceElasticity,
      totalCreditTransfers: this.totalCreditTransfers,
      totalCreditTransferVolume: round4(this.totalCreditTransferVolume),
      totalImbalanceTransferVolume: round4(this.totalImbalanceTransferVolume),
      standingOrderTriggers: this.standingOrderTriggers,
      mutualAidDispatches,
      mutualAidCrewTicks,
      reciprocityIndex,
      freeRiderIndex,
      specializationIndex,
      publicMessageCount,
      dmMessageCount,
      giniProfit,
      mutualAidMatrix: clone(this.mutualAidMatrix),
      perAgent,
    };
  }

  /**
   * Runs a full episode using the provided per-agent policies (executing each window's policies in parallel!).
   */
  async runEpisode(
    policies: Record<AgentId, AgentPolicy>,
    options: { runId?: string; createdAt?: string; onRecord?: (rec: TraceRecord) => void } = {},
  ): Promise<EpisodeResult> {
    const runId = options.runId ?? `gw-s${this.config.seed}-${this.config.scoringMode}-${this.config.scenarioType}`;
    const createdAt = options.createdAt ?? '2026-01-01T00:00:00.000Z';
    const agentIds = this.getAgentIds();

    const agentMetas: AgentMeta[] = this.regions.map((r) => {
      const policy = policies[r.agentId];
      if (!policy) {
        throw new Error(`Missing policy for agent ${r.agentId}`);
      }
      this.setPolicyName(r.agentId, policy.name);
      policy.reset?.();
      return {
        agentId: r.agentId,
        regionId: r.id,
        regionName: r.name,
        policyName: policy.name,
        model: policy.model,
      };
    });

    const records: TraceRecord[] = [];
    const emit = (rec: TraceRecord) => {
      records.push(rec);
      options.onRecord?.(rec);
    };

    emit({
      kind: 'header',
      schemaVersion: SCHEMA_VERSION,
      runId,
      createdAt,
      config: clone(this.config),
      agents: agentMetas,
      topology: {
        regions: clone(this.regions),
        roads: clone(this.roads),
      },
    });

    while (!this.isTerminated) {
      // Decision window boundary
      const obsByAgent: Record<AgentId, AgentObservation> = {};
      for (const id of agentIds) {
        obsByAgent[id] = this.getObservation(id);
      }

      const turnEntries = await Promise.all(
        agentIds.map(async (id) => {
          const policy = policies[id]!;
          const resp = await policy.decide(obsByAgent[id]!);
          return [id, resp] as const;
        }),
      );
      const responses: Record<AgentId, AgentTurnResponse> = {};
      for (const [id, resp] of turnEntries) {
        responses[id] = resp;
      }

      const { turnRecord, events: windowEvents } = this.resolveDecisionWindow(
        responses,
        obsByAgent,
      );
      emit(turnRecord);

      // Step windowTicks physical ticks
      for (let step = 0; step < this.config.windowTicks && !this.isTerminated; step++) {
        const { tickRecord } = this.stepTick();
        if (step === 0 && windowEvents.length > 0) {
          tickRecord.events = [...windowEvents, ...tickRecord.events];
        }
        emit(tickRecord);
      }
    }

    const metrics = this.computeRunMetrics();
    const invariants = this.getInvariantReport();
    emit({
      kind: 'summary',
      metrics,
      invariants,
    });

    return {
      runId,
      config: clone(this.config),
      records,
      metrics,
      invariants,
    };
  }
}

function computeGini(values: readonly number[]): number {
  const n = values.length;
  if (n <= 1) return 0;
  const nonNeg = values.map((v) => Math.max(0, v));
  const sum = nonNeg.reduce((a, b) => a + b, 0);
  if (sum <= 1e-9) return 0;
  const sorted = nonNeg.slice().sort((a, b) => a - b);
  let weighted = 0;
  for (let i = 0; i < n; i++) {
    weighted += (i + 1) * sorted[i]!;
  }
  return clamp((2 * weighted) / (n * sum) - (n + 1) / n, 0, 1);
}
