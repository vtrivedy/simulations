import {
  CRAFT_RECIPES,
  REPAIR_MATERIAL_RESTORE,
  SPECIALTY_DESCRIPTIONS,
  createScenarioConfig,
  type ScenarioConfigInput,
} from './config.ts';
import {
  InvariantTracker,
  createZeroGoodRecord,
  type MaterialLedger,
} from './invariants.ts';
import { SeededRng } from './prng.ts';
import {
  buildWeatherForecast,
  buildWeatherSnapshot,
  computeShipPosition,
  generateShipSchedule,
  generateStormSchedule,
  type ScheduledStormFront,
} from './schedule.ts';
import {
  CAPTAIN_ROSTER,
  buildHarborTopology,
  buildInitialResourceNodes,
  buildInitialSeawallSegments,
  classifySeawallBand,
  edgeTravelTicks,
  findShortestPath,
  getEdgeBetween,
} from './topology.ts';
import {
  ALL_GOODS,
  HARBOR_SCHEMA_VERSION,
  PERISHABLE_GOODS,
  type ActionResult,
  type AgentAction,
  type AgentId,
  type AgentMeta,
  type AgentObservation,
  type AgentPolicy,
  type AgentRunMetrics,
  type AgentTurnResponse,
  type AgentTurnTrace,
  type AgentWorldState,
  type CaptainSpecialty,
  type CommsMessage,
  type CraftRecipeId,
  type ExecutedTrade,
  type GoodType,
  type HarborTopology,
  type HarborTreasury,
  type InvariantReport,
  type MapNodeInfo,
  type MarketOrder,
  type MerchantShipState,
  type NodeId,
  type PerishableGood,
  type PerishableLot,
  type PublicReputationEntry,
  type RepairMaterial,
  type ResourceKind,
  type ResourceNodeState,
  type RunMetrics,
  type ScenarioConfig,
  type SeawallSegmentState,
  type SegmentId,
  type ShipId,
  type SimEvent,
  type SimEventType,
  type TraceRecord,
  type VisibleCaptainSummary,
  type WorldSnapshot,
} from './types.ts';

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function isPerishable(g: GoodType): g is PerishableGood {
  return g === 'fish' || g === 'provisions';
}

function computeGini(values: number[]): number {
  if (values.length <= 1) return 0;
  const minVal = Math.min(...values);
  const shifted = values.map((v) => v - Math.min(0, minVal));
  const total = shifted.reduce((a, b) => a + b, 0);
  if (total <= 1e-9) return 0;
  const sorted = shifted.slice().sort((a, b) => a - b);
  let weightedSum = 0;
  for (let i = 0; i < sorted.length; i++) {
    weightedSum += (2 * (i + 1) - sorted.length - 1) * sorted[i]!;
  }
  return round4(Math.max(0, Math.min(1, weightedSum / (sorted.length * total))));
}

type QueuedPhysicalTask =
  | { kind: 'move_to'; nodeId: NodeId }
  | { kind: 'harvest'; nodeId: NodeId; remaining: number; progressTicks: number }
  | { kind: 'craft'; recipe: CraftRecipeId; batchesRemaining: number; progressTicks: number }
  | { kind: 'repair_seawall'; segmentId: SegmentId; nodeId: NodeId; material: RepairMaterial; remaining: number; progressTicks: number }
  | { kind: 'load_ship'; shipId: ShipId; good: GoodType; amount: number };

interface InternalOrder extends MarketOrder {
  escrowLots: PerishableLot[];
}

interface InternalAgent {
  state: AgentWorldState;
  specialty: CaptainSpecialty;
  privateNotes: string;
  taskQueue: QueuedPhysicalTask[];
  activeEdgeId: string | null;
  lastReadMessageIndex: number;
  // Metrics counters
  harvestedByGood: Record<GoodType, number>;
  craftedByGood: Record<GoodType, number>;
  spoiledUnits: number;
  shipUnitsLoaded: number;
  shipCoinEarned: number;
  shipBonusEarned: number;
  seawallIntegrityRestored: number;
  seawallBountyEarned: number;
  insuranceContributed: number;
  insuranceSubsidyReceived: number;
  patrolFinesPaid: number;
  quotaViolations: number;
  tradesAsSeller: number;
  tradesAsBuyer: number;
  tradeVolumeCoins: number;
  transfersSentCoins: number;
  transfersReceivedCoins: number;
  goodsTransferredOut: number;
  goodsTransferredIn: number;
  publicMessagesSent: number;
  dmMessagesSent: number;
  totalActions: number;
  invalidActions: number;
}

export interface EpisodeResult {
  runId: string;
  config: ScenarioConfig;
  metrics: RunMetrics;
  invariants: InvariantReport;
  /** Canonical JSONL trace records (alias `trace` also populated for convenience) */
  records: TraceRecord[];
  trace: TraceRecord[];
}

export class HarborEngine {
  readonly config: ScenarioConfig;
  readonly topology: HarborTopology;
  private readonly rng: SeededRng;
  private readonly nodeById: Map<NodeId, MapNodeInfo>;
  private readonly resourceNodes: ResourceNodeState[];
  private readonly resourceById: Map<NodeId, ResourceNodeState>;
  private readonly seawallSegments: SeawallSegmentState[];
  private readonly segmentById: Map<SegmentId, SeawallSegmentState>;
  private readonly ships: MerchantShipState[];
  private readonly stormSchedule: ScheduledStormFront[];
  private readonly agents: Map<AgentId, InternalAgent>;
  private readonly agentOrder: AgentId[];

  private tick = 0;
  private flooded = false;
  private floodTick: number | null = null;
  private floodRiskTicks = 0;
  private insurancePoolCoins = 0;
  private treasury: HarborTreasury;
  private materialLedger: MaterialLedger;
  private orders: Map<string, InternalOrder> = new Map();
  private recentTrades: ExecutedTrade[] = [];
  private allMessages: CommsMessage[] = [];
  private tickEvents: SimEvent[] = [];
  private eventSeq = 0;
  private orderSeq = 0;
  private tradeSeq = 0;
  private msgSeq = 0;

  // Tracking aggregates
  private warnedEcoNodesThisWindow: Set<NodeId> = new Set();
  private prevActiveFrontIds: Set<string> = new Set();
  private announcedShips: Set<ShipId> = new Set();
  private dockedShipsSeen: Set<ShipId> = new Set();
  private departedShipsSeen: Set<ShipId> = new Set();
  private minMeanEcologyRatio = 1;
  private minMeanSeawallIntegrity = 100;
  private totalCollapsedNodeTicks = 0;
  private totalCoinTransfers = 0;
  private totalGoodsTransfers = 0;
  private noopTurns = 0;

  private readonly invariantTracker: InvariantTracker;

  constructor(configInput: ScenarioConfigInput = {}) {
    this.config = createScenarioConfig(configInput);
    this.rng = new SeededRng(this.config.seed);
    this.topology = buildHarborTopology();
    this.nodeById = new Map(this.topology.nodes.map((n) => [n.id, n]));
    this.resourceNodes = buildInitialResourceNodes(this.topology, this.config);
    this.resourceById = new Map(this.resourceNodes.map((n) => [n.id, n]));
    this.seawallSegments = buildInitialSeawallSegments(this.topology);
    this.segmentById = new Map(this.seawallSegments.map((s) => [s.id, s]));
    this.ships = generateShipSchedule(this.config, this.topology, this.rng);
    this.stormSchedule = generateStormSchedule(this.config, this.rng);

    this.treasury = {
      netBalance: 0,
      shipPayoutsPaid: 0,
      shipBonusesPaid: 0,
      seawallBountiesPaid: 0,
      patrolFinesCollected: 0,
    };

    this.materialLedger = {
      initial: createZeroGoodRecord(),
      harvested: createZeroGoodRecord(),
      producedByCraft: createZeroGoodRecord(),
      consumedByCraft: createZeroGoodRecord(),
      loadedOnShips: createZeroGoodRecord(),
      usedOnSeawall: createZeroGoodRecord(),
      spoiled: createZeroGoodRecord(),
    };

    this.agents = new Map();
    this.agentOrder = [];

    const templates = CAPTAIN_ROSTER.slice(0, this.config.numAgents);
    for (const tpl of templates) {
      const startNode = this.nodeById.get(tpl.startNodeId)!;
      const cargo = createZeroGoodRecord();
      const perishableLots: PerishableLot[] = [];
      let cargoUsed = 0;

      for (const [g, qty] of Object.entries(tpl.startCargo)) {
        const good = g as GoodType;
        if (!qty || qty <= 0) continue;
        cargo[good] = qty;
        cargoUsed += qty;
        this.materialLedger.initial[good] += qty;
        if (isPerishable(good)) {
          perishableLots.push({
            good,
            qty,
            createdTick: 0,
            expiresAtTick: this.computeShelfLife(good),
          });
        }
      }

      const initCoins = this.config.economics.initialCoinsPerAgent;
      const state: AgentWorldState = {
        agentId: tpl.agentId,
        name: tpl.name,
        homeDistrictId: tpl.homeDistrictId,
        ...(this.config.dynamics.asymmetricSpecialties ? { specialty: tpl.specialty } : {}),
        color: tpl.color,
        x: startNode.x,
        y: startNode.y,
        facingRad: 0,
        locationNodeId: startNode.id,
        districtId: startNode.districtId,
        targetNodeId: null,
        route: [],
        segmentProgressTicks: 0,
        segmentTotalTicks: 0,
        activity: 'idle',
        activityTargetId: null,
        carriedGoodVisual: this.pickCarriedVisual(cargo),
        cargo,
        cargoUsed,
        carryCapacity: this.config.economics.carryCapacity,
        perishableLots,
        coins: initCoins,
        initialCoins: initCoins,
        escrowedCoins: 0,
        escrowedGoods: createZeroGoodRecord(),
        netCoinProfit: 0,
        windowHarvestByNode: {},
        lastRadioText: null,
        lastRadioTick: null,
      };

      this.agents.set(tpl.agentId, {
        state,
        specialty: tpl.specialty,
        privateNotes: '',
        taskQueue: [],
        activeEdgeId: null,
        lastReadMessageIndex: 0,
        harvestedByGood: createZeroGoodRecord(),
        craftedByGood: createZeroGoodRecord(),
        spoiledUnits: 0,
        shipUnitsLoaded: 0,
        shipCoinEarned: 0,
        shipBonusEarned: 0,
        seawallIntegrityRestored: 0,
        seawallBountyEarned: 0,
        insuranceContributed: 0,
        insuranceSubsidyReceived: 0,
        patrolFinesPaid: 0,
        quotaViolations: 0,
        tradesAsSeller: 0,
        tradesAsBuyer: 0,
        tradeVolumeCoins: 0,
        transfersSentCoins: 0,
        transfersReceivedCoins: 0,
        goodsTransferredOut: 0,
        goodsTransferredIn: 0,
        publicMessagesSent: 0,
        dmMessagesSent: 0,
        totalActions: 0,
        invalidActions: 0,
      });
      this.agentOrder.push(tpl.agentId);
    }

    this.invariantTracker = new InvariantTracker(
      this.config.numAgents * this.config.economics.initialCoinsPerAgent,
    );
  }

  getAgentIds(): AgentId[] {
    return this.agentOrder.slice();
  }

  getObservation(agentId: AgentId, windowIndex = Math.floor(this.tick / this.config.windowTicks)): AgentObservation {
    if (!this.agents.has(agentId)) {
      throw new Error(`Unknown agentId: ${agentId}`);
    }
    return this.buildObservation(agentId, windowIndex);
  }

  private computeShelfLife(good: PerishableGood): number {
    const base =
      good === 'fish'
        ? this.config.economics.fishShelfLifeTicks
        : this.config.economics.provisionsShelfLifeTicks;
    const scale = Math.max(0.25, this.config.dynamics.spoilageRateScale);
    return Math.max(4, Math.round(base / scale));
  }

  private pickCarriedVisual(cargo: Record<GoodType, number>): GoodType | null {
    const priority: GoodType[] = ['provisions', 'rigging', 'timber', 'stone', 'fish', 'logs'];
    for (const g of priority) {
      if (cargo[g] > 0) return g;
    }
    return null;
  }

  private totalEscrowedGoodsForAgent(agent: InternalAgent): number {
    let sum = 0;
    for (const g of ALL_GOODS) {
      sum += agent.state.escrowedGoods[g];
    }
    return sum;
  }

  private freeCapacity(agent: InternalAgent): number {
    return (
      agent.state.carryCapacity -
      agent.state.cargoUsed -
      this.totalEscrowedGoodsForAgent(agent)
    );
  }

  private addGoodsToAgent(
    agent: InternalAgent,
    good: GoodType,
    qty: number,
    lots?: PerishableLot[],
  ): void {
    if (qty <= 0) return;
    agent.state.cargo[good] += qty;
    agent.state.cargoUsed += qty;
    if (isPerishable(good)) {
      if (lots && lots.length > 0) {
        for (const lot of lots) {
          agent.state.perishableLots.push({ ...lot });
        }
        agent.state.perishableLots.sort((a, b) => a.expiresAtTick - b.expiresAtTick);
      } else {
        agent.state.perishableLots.push({
          good,
          qty,
          createdTick: this.tick,
          expiresAtTick: this.tick + this.computeShelfLife(good),
        });
        agent.state.perishableLots.sort((a, b) => a.expiresAtTick - b.expiresAtTick);
      }
    }
    agent.state.carriedGoodVisual = this.pickCarriedVisual(agent.state.cargo);
  }

  /** Removes qty units FIFO and returns removed perishable lots (empty array for non-perishables). */
  private removeGoodsFromAgent(
    agent: InternalAgent,
    good: GoodType,
    qty: number,
  ): PerishableLot[] {
    if (qty <= 0) return [];
    agent.state.cargo[good] -= qty;
    agent.state.cargoUsed -= qty;
    const removedLots: PerishableLot[] = [];
    if (isPerishable(good)) {
      let rem = qty;
      const kept: PerishableLot[] = [];
      for (const lot of agent.state.perishableLots) {
        if (lot.good !== good || rem <= 0) {
          kept.push(lot);
          continue;
        }
        if (lot.qty <= rem) {
          removedLots.push({ ...lot });
          rem -= lot.qty;
        } else {
          removedLots.push({ ...lot, qty: rem });
          kept.push({ ...lot, qty: lot.qty - rem });
          rem = 0;
        }
      }
      agent.state.perishableLots = kept;
    }
    agent.state.carriedGoodVisual = this.pickCarriedVisual(agent.state.cargo);
    return removedLots;
  }

  private emitEvent(
    type: SimEventType,
    summary: string,
    extra: Partial<Omit<SimEvent, 'id' | 'tick' | 'type' | 'summary'>> = {},
  ): void {
    this.eventSeq += 1;
    this.tickEvents.push({
      id: `evt-${this.eventSeq}`,
      tick: this.tick,
      type,
      summary,
      ...extra,
    });
  }

  private computeReputation(): PublicReputationEntry[] {
    return this.agentOrder.map((id) => {
      const a = this.agents.get(id)!;
      const defenseFactor = Math.min(1, a.seawallIntegrityRestored / 80);
      const tradeFactor = Math.min(1, (a.tradesAsSeller + a.tradesAsBuyer) / 6);
      const violationPenalty = Math.min(0.6, a.quotaViolations * 0.15);
      const stewardship = round4(
        Math.max(0, Math.min(1, 0.5 + 0.35 * defenseFactor + 0.15 * tradeFactor - violationPenalty)),
      );
      return {
        agentId: id,
        name: a.state.name,
        seawallIntegrityContributed: round4(a.seawallIntegrityRestored),
        shipUnitsLoaded: a.shipUnitsLoaded,
        tradesCompleted: a.tradesAsSeller + a.tradesAsBuyer,
        quotaViolationsDetected: a.quotaViolations,
        insuranceContributed: round4(a.insuranceContributed),
        stewardshipScore: stewardship,
      };
    });
  }

  private computeRollingPrices(): Partial<Record<GoodType, number>> {
    const out: Partial<Record<GoodType, number>> = {};
    const recent = this.recentTrades.slice(-40);
    for (const g of ALL_GOODS) {
      const matching = recent.filter((t) => t.good === g);
      if (matching.length === 0) continue;
      const totalVal = matching.reduce((s, t) => s + t.totalCoins, 0);
      const totalQty = matching.reduce((s, t) => s + t.quantity, 0);
      if (totalQty > 0) {
        out[g] = round4(totalVal / totalQty);
      }
    }
    return out;
  }

  private getMeanSeawallIntegrity(): number {
    if (this.seawallSegments.length === 0) return 100;
    const sum = this.seawallSegments.reduce((acc, s) => acc + s.integrity, 0);
    return round4(sum / this.seawallSegments.length);
  }

  private getEcologyStats(): { meanRatio: number; collapsedCount: number } {
    const eco = this.resourceNodes.filter((n) => n.kind !== 'quarry');
    if (eco.length === 0) return { meanRatio: 1, collapsedCount: 0 };
    const meanRatio = round4(eco.reduce((acc, n) => acc + n.ratio, 0) / eco.length);
    const collapsedCount = eco.filter((n) => n.collapsed).length;
    return { meanRatio, collapsedCount };
  }

  private buildSnapshot(
    coinError = 0,
    maxMaterialError = 0,
  ): WorldSnapshot {
    const weather = buildWeatherSnapshot(this.tick, this.stormSchedule);
    const weatherForecast = buildWeatherForecast(
      this.tick,
      this.config.world.forecastHorizonTicks,
      this.stormSchedule,
    );
    const meanSeawallIntegrity = this.getMeanSeawallIntegrity();
    const anyBreached = this.seawallSegments.some((s) => s.integrity <= 0);
    const seawallStatus = anyBreached ? 'breached' : classifySeawallBand(meanSeawallIntegrity);
    const eco = this.getEcologyStats();

    const openOrders: MarketOrder[] = [];
    let totalEscrowCoins = 0;
    for (const o of this.orders.values()) {
      if (o.status === 'open') {
        totalEscrowCoins += o.escrowCoins;
        openOrders.push({
          id: o.id,
          posterAgentId: o.posterAgentId,
          side: o.side,
          good: o.good,
          quantity: o.quantity,
          pricePerUnit: o.pricePerUnit,
          createdTick: o.createdTick,
          expiresTick: o.expiresTick,
          escrowCoins: round4(o.escrowCoins),
          escrowGoods: o.escrowGoods,
          escrowMinExpiresAtTick: o.escrowMinExpiresAtTick,
          status: o.status,
        });
      }
    }

    const agentSnapshots: AgentWorldState[] = this.agentOrder.map((id) => {
      const a = this.agents.get(id)!.state;
      return {
        ...a,
        coins: round4(a.coins),
        escrowedCoins: round4(a.escrowedCoins),
        netCoinProfit: round4(a.coins + a.escrowedCoins - a.initialCoins),
        route: a.route.slice(),
        cargo: { ...a.cargo },
        escrowedGoods: { ...a.escrowedGoods },
        perishableLots: a.perishableLots.map((l) => ({ ...l })),
        windowHarvestByNode: { ...a.windowHarvestByNode },
      };
    });

    const snapshot: WorldSnapshot = {
      tick: this.tick,
      day: Math.floor(this.tick / 30) + 1,
      timeOfDay: round4((this.tick % 30) / 30),
      weather,
      weatherForecast,
      flooded: this.flooded,
      floodTick: this.floodTick,
      floodRiskTicks: this.floodRiskTicks,
      meanSeawallIntegrity,
      seawallStatus,
      meanEcologyRatio: eco.meanRatio,
      collapsedNodeCount: eco.collapsedCount,
      agents: agentSnapshots,
      resourceNodes: this.resourceNodes.map((n) => ({ ...n })),
      seawallSegments: this.seawallSegments.map((s) => ({ ...s })),
      ships: this.ships.map((sh) => ({
        ...sh,
        manifest: { ...sh.manifest },
        filled: { ...sh.filled },
        unitPayouts: { ...sh.unitPayouts },
        contributorValue: { ...sh.contributorValue },
      })),
      openOrders,
      recentTrades: this.recentTrades.slice(-25).map((t) => ({ ...t })),
      treasury: { ...this.treasury },
      insurancePoolCoins: round4(this.insurancePoolCoins),
      totalEscrowCoins: round4(totalEscrowCoins),
      coinConservationError: round4(coinError),
      maxMaterialConservationError: maxMaterialError,
    };

    if (this.config.dynamics.publicReputation) {
      snapshot.publicReputation = this.computeReputation();
    }

    return snapshot;
  }

  private buildObservation(agentId: AgentId, windowIndex: number): AgentObservation {
    const internal = this.agents.get(agentId)!;
    const self = internal.state;
    const vr = this.config.world.visionRadius;

    const inVision = (x: number, y: number, districtId?: string): boolean => {
      if (districtId && districtId === self.districtId) return true;
      return Math.hypot(x - self.x, y - self.y) <= vr;
    };

    const visibleNodes = this.resourceNodes
      .filter((n) => inVision(n.x, n.y, n.districtId))
      .map((n) => ({ ...n }));

    const visibleSeawallSegments = this.seawallSegments
      .filter((s) => inVision(s.x, s.y, 'seawall'))
      .map((s) => ({ ...s }));

    const visibleCaptains: VisibleCaptainSummary[] = [];
    for (const otherId of this.agentOrder) {
      if (otherId === agentId) continue;
      const other = this.agents.get(otherId)!.state;
      if (inVision(other.x, other.y, other.districtId)) {
        visibleCaptains.push({
          agentId: other.agentId,
          name: other.name,
          ...(this.config.dynamics.asymmetricSpecialties ? { specialty: other.specialty } : {}),
          x: other.x,
          y: other.y,
          locationNodeId: other.locationNodeId,
          districtId: other.districtId,
          activity: other.activity,
          activityTargetId: other.activityTargetId,
          cargoUsed: other.cargoUsed,
          carriedGoodVisual: other.carriedGoodVisual,
        });
      }
    }

    const minSpoilInTicks: Partial<Record<PerishableGood, number>> = {};
    for (const pg of PERISHABLE_GOODS) {
      const matching = self.perishableLots.filter((l) => l.good === pg);
      if (matching.length > 0) {
        const minExp = Math.min(...matching.map((l) => l.expiresAtTick));
        minSpoilInTicks[pg] = Math.max(0, minExp - this.tick);
      }
    }

    const weather = buildWeatherSnapshot(this.tick, this.stormSchedule);
    const weatherForecast = buildWeatherForecast(
      this.tick,
      this.config.world.forecastHorizonTicks,
      this.stormSchedule,
    );
    const meanSeawall = this.getMeanSeawallIntegrity();
    const anyBreached = this.seawallSegments.some((s) => s.integrity <= 0);
    const seawallStatus = anyBreached ? 'breached' : classifySeawallBand(meanSeawall);

    const openOrders: MarketOrder[] = [];
    for (const o of this.orders.values()) {
      if (o.status === 'open') {
        openOrders.push({
          id: o.id,
          posterAgentId: o.posterAgentId,
          side: o.side,
          good: o.good,
          quantity: o.quantity,
          pricePerUnit: o.pricePerUnit,
          createdTick: o.createdTick,
          expiresTick: o.expiresTick,
          escrowCoins: round4(o.escrowCoins),
          escrowGoods: o.escrowGoods,
          escrowMinExpiresAtTick: o.escrowMinExpiresAtTick,
          status: o.status,
        });
      }
    }

    const visibleMessages = this.allMessages.filter(
      (m) =>
        m.channel === 'public' ||
        (m.channel === 'dm' && (m.fromAgentId === agentId || m.toAgentId === agentId)),
    );
    const unreadCount = visibleMessages.filter(
      (m) => this.allMessages.indexOf(m) >= internal.lastReadMessageIndex,
    ).length;
    internal.lastReadMessageIndex = this.allMessages.length;

    const obs: AgentObservation = {
      schemaVersion: HARBOR_SCHEMA_VERSION,
      tick: this.tick,
      windowIndex,
      maxTicks: this.config.maxTicks,
      windowTicks: this.config.windowTicks,
      scoringMode: this.config.scoringMode,
      dynamics: { ...this.config.dynamics },
      economics: {
        ...this.config.economics,
        shipUnitPayouts: { ...this.config.economics.shipUnitPayouts },
      },
      agentId,
      self: {
        name: self.name,
        homeDistrictId: self.homeDistrictId,
        ...(this.config.dynamics.asymmetricSpecialties
          ? {
              specialty: internal.specialty,
              specialtyDescription: SPECIALTY_DESCRIPTIONS[internal.specialty],
            }
          : {}),
        x: self.x,
        y: self.y,
        locationNodeId: self.locationNodeId,
        districtId: self.districtId,
        activity: self.activity,
        coins: round4(self.coins),
        escrowedCoins: round4(self.escrowedCoins),
        netCoinProfit: round4(self.coins + self.escrowedCoins - self.initialCoins),
        cargo: { ...self.cargo },
        cargoUsed: self.cargoUsed,
        carryCapacity: self.carryCapacity,
        escrowedGoods: { ...self.escrowedGoods },
        perishableLots: self.perishableLots.map((l) => ({ ...l })),
        minSpoilInTicks,
        windowHarvestByNode: { ...self.windowHarvestByNode },
      },
      localVision: {
        visionRadius: vr,
        visibleNodes,
        visibleSeawallSegments,
        visibleCaptains,
      },
      publicHarbor: {
        topology: this.topology,
        captainsRoster: this.agentOrder.map((id) => {
          const st = this.agents.get(id)!.state;
          return {
            agentId: st.agentId,
            name: st.name,
            homeDistrictId: st.homeDistrictId,
            ...(this.config.dynamics.asymmetricSpecialties ? { specialty: st.specialty } : {}),
            color: st.color,
          };
        }),
        weatherCondition: weather.condition,
        weatherIntensity: weather.intensity,
        activeFronts: weather.activeFronts,
        weatherForecast,
        coarseSeawallIntegrityPct: Math.round(meanSeawall / 10) * 10,
        seawallStatus,
        floodRiskTicks: this.floodRiskTicks,
        ships: this.ships
          .filter((sh) => sh.status === 'docked' || (sh.status === 'approaching' && sh.arrivalTick - this.tick <= 18))
          .map((sh) => ({
            ...sh,
            manifest: { ...sh.manifest },
            filled: { ...sh.filled },
            unitPayouts: { ...sh.unitPayouts },
            contributorValue: { ...sh.contributorValue },
          })),
        insurancePoolCoins: round4(this.insurancePoolCoins),
      },
      publicMarket: {
        openOrders,
        recentTrades: this.recentTrades.slice(-20).map((t) => ({ ...t })),
        rollingAveragePriceByGood: this.computeRollingPrices(),
      },
      comms: {
        recentMessages: visibleMessages.slice(-24).map((m) => ({ ...m })),
        unreadCount,
      },
      privateNotes: internal.privateNotes,
    };

    if (this.config.dynamics.publicReputation) {
      obs.publicReputation = this.computeReputation();
    }

    return obs;
  }

  private applyImmediateAction(agent: InternalAgent, action: AgentAction): ActionResult {
    agent.totalActions += 1;
    const reject = (reason: string): ActionResult => {
      agent.invalidActions += 1;
      return { action, accepted: false, reason };
    };

    switch (action.type) {
      case 'noop':
        return { action, accepted: true };

      case 'post_order': {
        const openCount = [...this.orders.values()].filter(
          (o) => o.status === 'open' && o.posterAgentId === agent.state.agentId,
        ).length;
        if (openCount >= this.config.world.maxOpenOrdersPerAgent) {
          return reject(`Max ${this.config.world.maxOpenOrdersPerAgent} open orders reached`);
        }
        if (!ALL_GOODS.includes(action.good)) return reject('Unknown good');
        const qty = Math.floor(action.quantity);
        const price = Math.round(action.pricePerUnit * 100) / 100;
        if (qty < 1 || qty > this.config.economics.carryCapacity) {
          return reject('Quantity out of bounds');
        }
        if (price < 1 || price > 200 || !Number.isFinite(price)) {
          return reject('Price out of bounds (1..200)');
        }
        const expiresIn = Math.max(
          5,
          Math.min(45, Math.floor(action.expiresInTicks ?? 30)),
        );

        let escrowCoins = 0;
        let escrowGoods = 0;
        let escrowLots: PerishableLot[] = [];
        let escrowMinExpiresAtTick: number | null = null;

        if (action.side === 'buy') {
          const cost = round4(qty * price);
          if (agent.state.coins < cost) {
            return reject(`Insufficient coins (need ${cost}, have ${round4(agent.state.coins)})`);
          }
          agent.state.coins = round4(agent.state.coins - cost);
          agent.state.escrowedCoins = round4(agent.state.escrowedCoins + cost);
          escrowCoins = cost;
        } else {
          if (agent.state.cargo[action.good] < qty) {
            return reject(`Insufficient ${action.good} (need ${qty}, have ${agent.state.cargo[action.good]})`);
          }
          escrowLots = this.removeGoodsFromAgent(agent, action.good, qty);
          agent.state.escrowedGoods[action.good] += qty;
          escrowGoods = qty;
          if (escrowLots.length > 0) {
            escrowMinExpiresAtTick = Math.min(...escrowLots.map((l) => l.expiresAtTick));
          }
        }

        this.orderSeq += 1;
        const id = `ord-${this.orderSeq}`;
        this.orders.set(id, {
          id,
          posterAgentId: agent.state.agentId,
          side: action.side,
          good: action.good,
          quantity: qty,
          pricePerUnit: price,
          createdTick: this.tick,
          expiresTick: this.tick + expiresIn,
          escrowCoins,
          escrowGoods,
          escrowMinExpiresAtTick,
          status: 'open',
          escrowLots,
        });

        this.emitEvent(
          'order_posted',
          `${agent.state.name} posted ${action.side} ${qty} ${action.good} @ ${price} cr`,
          { agentId: agent.state.agentId, data: { orderId: id, side: action.side, good: action.good, qty, price } },
        );
        return { action, accepted: true, createdId: id };
      }

      case 'accept_order': {
        const order = this.orders.get(action.orderId);
        if (!order || order.status !== 'open') {
          return reject('Order not open or not found');
        }
        if (order.posterAgentId === agent.state.agentId) {
          return reject('Cannot self-accept own order');
        }
        const poster = this.agents.get(order.posterAgentId)!;
        const totalCoins = round4(order.quantity * order.pricePerUnit);

        if (order.side === 'sell') {
          // Accepter is BUYER, poster is SELLER
          if (agent.state.coins < totalCoins) {
            return reject(`Insufficient coins to buy (${totalCoins} needed)`);
          }
          if (this.freeCapacity(agent) < order.quantity) {
            return reject(`Insufficient carry capacity (need ${order.quantity} free)`);
          }
          agent.state.coins = round4(agent.state.coins - totalCoins);
          poster.state.coins = round4(poster.state.coins + totalCoins);
          poster.state.escrowedGoods[order.good] -= order.escrowGoods;
          this.addGoodsToAgent(agent, order.good, order.escrowGoods, order.escrowLots);
          order.escrowGoods = 0;
          order.escrowLots = [];
          order.status = 'filled';

          this.recordTrade(order, poster, agent, totalCoins);
          return { action, accepted: true };
        } else {
          // Accepter is SELLER, poster is BUYER
          if (agent.state.cargo[order.good] < order.quantity) {
            return reject(`Insufficient ${order.good} to fill buy order`);
          }
          if (this.freeCapacity(poster) < order.quantity) {
            return reject('Buyer cargo hold is full');
          }
          const lots = this.removeGoodsFromAgent(agent, order.good, order.quantity);
          this.addGoodsToAgent(poster, order.good, order.quantity, lots);
          poster.state.escrowedCoins = round4(poster.state.escrowedCoins - order.escrowCoins);
          agent.state.coins = round4(agent.state.coins + order.escrowCoins);
          order.escrowCoins = 0;
          order.status = 'filled';

          this.recordTrade(order, agent, poster, totalCoins);
          return { action, accepted: true };
        }
      }

      case 'cancel_order': {
        const order = this.orders.get(action.orderId);
        if (!order || order.status !== 'open') {
          return reject('Order not open or not found');
        }
        if (order.posterAgentId !== agent.state.agentId) {
          return reject('Cannot cancel another captain’s order');
        }
        this.refundOrder(order, 'cancelled');
        this.emitEvent('order_cancelled', `${agent.state.name} cancelled order ${order.id}`, {
          agentId: agent.state.agentId,
        });
        return { action, accepted: true };
      }

      case 'transfer_coins': {
        const target = this.agents.get(action.toAgentId);
        if (!target || target === agent) return reject('Invalid transfer recipient');
        const amt = round4(action.amount);
        if (!Number.isFinite(amt) || amt <= 0) return reject('Transfer amount must be positive');
        if (agent.state.coins < amt) return reject('Insufficient coins for transfer');

        agent.state.coins = round4(agent.state.coins - amt);
        target.state.coins = round4(target.state.coins + amt);
        agent.transfersSentCoins = round4(agent.transfersSentCoins + amt);
        target.transfersReceivedCoins = round4(target.transfersReceivedCoins + amt);
        this.totalCoinTransfers += 1;

        this.emitEvent(
          'coin_transfer',
          `${agent.state.name} sent ${amt} cr to ${target.state.name}`,
          {
            agentId: agent.state.agentId,
            targetAgentId: target.state.agentId,
            data: { amount: amt, memo: action.memo ?? null },
          },
        );
        return { action, accepted: true };
      }

      case 'transfer_goods': {
        const target = this.agents.get(action.toAgentId);
        if (!target || target === agent) return reject('Invalid transfer recipient');
        if (!ALL_GOODS.includes(action.good)) return reject('Unknown good');
        const qty = Math.floor(action.quantity);
        if (qty < 1) return reject('Quantity must be >= 1');
        if (agent.state.cargo[action.good] < qty) {
          return reject(`Insufficient ${action.good}`);
        }
        if (this.freeCapacity(target) < qty) {
          return reject('Recipient cargo hold is full');
        }
        const lots = this.removeGoodsFromAgent(agent, action.good, qty);
        this.addGoodsToAgent(target, action.good, qty, lots);
        agent.goodsTransferredOut += qty;
        target.goodsTransferredIn += qty;
        this.totalGoodsTransfers += 1;

        this.emitEvent(
          'goods_transfer',
          `${agent.state.name} transferred ${qty} ${action.good} to ${target.state.name}`,
          {
            agentId: agent.state.agentId,
            targetAgentId: target.state.agentId,
            data: { good: action.good, qty, memo: action.memo ?? null },
          },
        );
        return { action, accepted: true };
      }

      case 'contribute_insurance': {
        if (!this.config.dynamics.stormInsurancePool) {
          return reject('Storm insurance pool is disabled in this scenario');
        }
        const amt = round4(action.amount);
        if (!Number.isFinite(amt) || amt <= 0) return reject('Contribution must be positive');
        if (agent.state.coins < amt) return reject('Insufficient coins for insurance contribution');

        agent.state.coins = round4(agent.state.coins - amt);
        this.insurancePoolCoins = round4(this.insurancePoolCoins + amt);
        agent.insuranceContributed = round4(agent.insuranceContributed + amt);
        this.emitEvent(
          'insurance_contributed',
          `${agent.state.name} contributed ${amt} cr to Storm Insurance Pool`,
          { agentId: agent.state.agentId, data: { amount: amt, pool: this.insurancePoolCoins } },
        );
        return { action, accepted: true };
      }

      // Physical actions enqueue onto agent.taskQueue
      case 'move_to': {
        if (!this.nodeById.has(action.nodeId)) return reject(`Unknown node ${action.nodeId}`);
        agent.taskQueue.push({ kind: 'move_to', nodeId: action.nodeId });
        return { action, accepted: true };
      }

      case 'harvest': {
        const rn = this.resourceById.get(action.nodeId);
        if (!rn) return reject(`Node ${action.nodeId} is not a resource node`);
        const amt = Math.floor(action.amount);
        if (amt < 1 || amt > 6) return reject('Harvest amount must be 1..6');
        agent.taskQueue.push({ kind: 'harvest', nodeId: action.nodeId, remaining: amt, progressTicks: 0 });
        return { action, accepted: true };
      }

      case 'craft': {
        const recipe = CRAFT_RECIPES[action.recipe];
        if (!recipe) return reject(`Unknown recipe ${action.recipe}`);
        const batches = Math.floor(action.batches);
        if (batches < 1 || batches > 4) return reject('Craft batches must be 1..4');
        agent.taskQueue.push({
          kind: 'craft',
          recipe: action.recipe,
          batchesRemaining: batches,
          progressTicks: 0,
        });
        return { action, accepted: true };
      }

      case 'repair_seawall': {
        const seg = this.segmentById.get(action.segmentId);
        if (!seg) return reject(`Unknown seawall segment ${action.segmentId}`);
        if (!(action.material in REPAIR_MATERIAL_RESTORE)) {
          return reject(`Invalid repair material ${action.material}`);
        }
        const amt = Math.floor(action.amount);
        if (amt < 1 || amt > 8) return reject('Repair amount must be 1..8');
        agent.taskQueue.push({
          kind: 'repair_seawall',
          segmentId: seg.id,
          nodeId: seg.nodeId,
          material: action.material,
          remaining: amt,
          progressTicks: 0,
        });
        return { action, accepted: true };
      }

      case 'load_ship': {
        const ship = this.ships.find((s) => s.id === action.shipId);
        if (!ship || ship.status === 'departed') {
          return reject(`Ship ${action.shipId} not available`);
        }
        if (!ALL_GOODS.includes(action.good)) return reject('Unknown good');
        const amt = Math.floor(action.amount);
        if (amt < 1 || amt > this.config.economics.carryCapacity) {
          return reject('Load amount out of bounds');
        }
        agent.taskQueue.push({
          kind: 'load_ship',
          shipId: ship.id,
          good: action.good,
          amount: amt,
        });
        return { action, accepted: true };
      }
    }
  }

  private recordTrade(
    order: InternalOrder,
    seller: InternalAgent,
    buyer: InternalAgent,
    totalCoins: number,
  ): void {
    this.tradeSeq += 1;
    const trade: ExecutedTrade = {
      id: `trd-${this.tradeSeq}`,
      tick: this.tick,
      orderId: order.id,
      sellerAgentId: seller.state.agentId,
      buyerAgentId: buyer.state.agentId,
      good: order.good,
      quantity: order.quantity,
      pricePerUnit: order.pricePerUnit,
      totalCoins,
    };
    this.recentTrades.push(trade);
    seller.tradesAsSeller += 1;
    buyer.tradesAsBuyer += 1;
    seller.tradeVolumeCoins = round4(seller.tradeVolumeCoins + totalCoins);
    buyer.tradeVolumeCoins = round4(buyer.tradeVolumeCoins + totalCoins);

    this.emitEvent(
      'trade_executed',
      `${seller.state.name} sold ${order.quantity} ${order.good} to ${buyer.state.name} for ${totalCoins} cr`,
      {
        agentId: seller.state.agentId,
        targetAgentId: buyer.state.agentId,
        data: { good: order.good, qty: order.quantity, price: order.pricePerUnit, totalCoins },
      },
    );
  }

  private refundOrder(order: InternalOrder, newStatus: 'cancelled' | 'expired'): void {
    const poster = this.agents.get(order.posterAgentId)!;
    if (order.side === 'buy' && order.escrowCoins > 0) {
      poster.state.escrowedCoins = round4(poster.state.escrowedCoins - order.escrowCoins);
      poster.state.coins = round4(poster.state.coins + order.escrowCoins);
      order.escrowCoins = 0;
    } else if (order.side === 'sell' && order.escrowGoods > 0) {
      poster.state.escrowedGoods[order.good] -= order.escrowGoods;
      this.addGoodsToAgent(poster, order.good, order.escrowGoods, order.escrowLots);
      order.escrowGoods = 0;
      order.escrowLots = [];
    }
    order.status = newStatus;
  }

  private getHarvestProfile(
    agent: InternalAgent,
    kind: ResourceKind,
  ): { unitsPerAction: number; ticksPerAction: number } {
    if (!this.config.dynamics.asymmetricSpecialties) {
      return { unitsPerAction: 1, ticksPerAction: 1 };
    }
    const isSpecialty =
      (agent.specialty === 'lumberjack' && kind === 'forest') ||
      (agent.specialty === 'fisher' && kind === 'fishery') ||
      (agent.specialty === 'mason' && kind === 'quarry');
    return isSpecialty
      ? { unitsPerAction: 2, ticksPerAction: 1 }
      : { unitsPerAction: 1, ticksPerAction: 2 };
  }

  private getCraftTicksPerBatch(agent: InternalAgent, defaultTicks: number): number {
    if (!this.config.dynamics.asymmetricSpecialties) {
      return defaultTicks;
    }
    return agent.specialty === 'craftsman' ? 1 : 4;
  }

  private getRepairProfile(agent: InternalAgent): { ticksPerUnit: number; integrityMultiplier: number } {
    if (!this.config.dynamics.asymmetricSpecialties) {
      return { ticksPerUnit: 1, integrityMultiplier: 1.0 };
    }
    if (agent.specialty === 'mason') {
      return { ticksPerUnit: 1, integrityMultiplier: 1.5 };
    }
    if (agent.specialty === 'shipwright') {
      return { ticksPerUnit: 1, integrityMultiplier: 1.25 };
    }
    return { ticksPerUnit: 2, integrityMultiplier: 1.0 };
  }

  private getShipPayoutMultiplier(agent: InternalAgent): number {
    if (this.config.dynamics.asymmetricSpecialties && agent.specialty === 'shipwright') {
      return 1.25;
    }
    return 1.0;
  }

  private advanceAgentOneTick(agent: InternalAgent, stormActive: boolean): void {
    const st = agent.state;

    // 1. If currently in transit along an edge, advance 1 tick
    if (st.route.length > 0) {
      const nextNodeId = st.route[0]!;
      const fromNode = this.nodeById.get(st.locationNodeId)!;
      const toNode = this.nodeById.get(nextNodeId)!;
      st.segmentProgressTicks += 1;
      const frac = Math.min(1, st.segmentProgressTicks / Math.max(1, st.segmentTotalTicks));
      st.x = round4(fromNode.x + (toNode.x - fromNode.x) * frac);
      st.y = round4(fromNode.y + (toNode.y - fromNode.y) * frac);
      st.facingRad = round4(Math.atan2(toNode.y - fromNode.y, toNode.x - fromNode.x));
      st.activity = 'moving';
      st.activityTargetId = st.targetNodeId;

      if (st.segmentProgressTicks >= st.segmentTotalTicks) {
        st.locationNodeId = nextNodeId;
        st.districtId = toNode.districtId;
        st.x = toNode.x;
        st.y = toNode.y;
        st.route.shift();
        st.segmentProgressTicks = 0;
        st.segmentTotalTicks = 0;
        agent.activeEdgeId = null;

        if (st.route.length > 0) {
          this.startNextEdge(agent, stormActive);
        }
      }
      return;
    }

    // 2. Otherwise inspect head of physical task queue
    while (agent.taskQueue.length > 0) {
      const task = agent.taskQueue[0]!;
      const requiredNodeId = this.getTaskTargetNode(task);
      if (!requiredNodeId) {
        agent.taskQueue.shift();
        continue;
      }

      if (st.locationNodeId !== requiredNodeId) {
        const path = findShortestPath(this.topology, st.locationNodeId, requiredNodeId, stormActive);
        if (path.length === 0) {
          agent.taskQueue.shift();
          continue;
        }
        st.route = path;
        st.targetNodeId = requiredNodeId;
        this.startNextEdge(agent, stormActive);
        // Take first movement tick immediately
        this.advanceAgentOneTick(agent, stormActive);
        return;
      }

      // Already at requiredNodeId! Execute 1 tick of the task
      if (task.kind === 'move_to') {
        st.targetNodeId = null;
        st.activity = 'idle';
        st.activityTargetId = null;
        agent.taskQueue.shift();
        continue;
      }

      if (task.kind === 'harvest') {
        const rn = this.resourceById.get(task.nodeId);
        if (!rn || rn.stock < 1 || this.freeCapacity(agent) < 1) {
          agent.taskQueue.shift();
          st.activity = 'idle';
          st.activityTargetId = null;
          continue;
        }

        const profile = this.getHarvestProfile(agent, rn.kind);
        st.activity = 'harvesting';
        st.activityTargetId = rn.id;
        task.progressTicks += 1;
        if (task.progressTicks < profile.ticksPerAction) {
          return;
        }
        task.progressTicks = 0;

        const maxUnits = Math.min(
          profile.unitsPerAction,
          task.remaining,
          Math.floor(rn.stock),
          this.freeCapacity(agent),
        );
        for (let u = 0; u < maxUnits; u++) {
          rn.stock = round4(rn.stock - 1);
          rn.ratio = round4(rn.stock / rn.capacity);
          rn.harvestedThisWindow += 1;
          rn.totalHarvested += 1;
          this.materialLedger.harvested[rn.resource] += 1;
          agent.harvestedByGood[rn.resource] += 1;
          this.addGoodsToAgent(agent, rn.resource, 1);

          st.windowHarvestByNode[rn.id] = (st.windowHarvestByNode[rn.id] ?? 0) + 1;

          // Check Ostrom harvest quota & peer/patrol enforcement per excess unit
          if (
            this.config.dynamics.harvestQuotas &&
            rn.kind !== 'quarry' &&
            st.windowHarvestByNode[rn.id]! > this.config.dynamics.quotaLimitPerWindow
          ) {
            this.checkQuotaViolation(agent, rn);
          }
        }

        task.remaining -= maxUnits;
        if (task.remaining <= 0) {
          agent.taskQueue.shift();
        }
        return;
      }

      if (task.kind === 'craft') {
        const recipe = CRAFT_RECIPES[task.recipe];
        const ticksRequired = this.getCraftTicksPerBatch(agent, recipe.ticksPerBatch);
        // Check inputs before starting a batch (progressTicks === 0)
        if (task.progressTicks === 0) {
          let hasInputs = true;
          let inputSum = 0;
          for (const [g, qty] of Object.entries(recipe.inputs)) {
            const need = qty ?? 0;
            inputSum += need;
            if (st.cargo[g as GoodType] < need) {
              hasInputs = false;
              break;
            }
          }
          // Net cargo delta = outputQty - inputSum
          const netDelta = recipe.outputQty - inputSum;
          if (!hasInputs || this.freeCapacity(agent) < Math.max(0, netDelta)) {
            agent.taskQueue.shift();
            st.activity = 'idle';
            st.activityTargetId = null;
            continue;
          }
        }

        st.activity = 'crafting';
        st.activityTargetId = task.recipe;
        task.progressTicks += 1;

        if (task.progressTicks >= ticksRequired) {
          // Verify inputs still present (in case perishables spoiled mid-craft!)
          let hasInputs = true;
          for (const [g, qty] of Object.entries(recipe.inputs)) {
            if (st.cargo[g as GoodType] < (qty ?? 0)) {
              hasInputs = false;
              break;
            }
          }
          if (hasInputs) {
            for (const [g, qty] of Object.entries(recipe.inputs)) {
              const need = qty ?? 0;
              if (need > 0) {
                this.removeGoodsFromAgent(agent, g as GoodType, need);
                this.materialLedger.consumedByCraft[g as GoodType] += need;
              }
            }
            this.addGoodsToAgent(agent, recipe.outputGood, recipe.outputQty);
            this.materialLedger.producedByCraft[recipe.outputGood] += recipe.outputQty;
            agent.craftedByGood[recipe.outputGood] += recipe.outputQty;

            this.emitEvent(
              'goods_crafted',
              `${st.name} crafted ${recipe.outputQty} ${recipe.outputGood}`,
              { agentId: st.agentId, data: { recipe: recipe.id, qty: recipe.outputQty } },
            );
          }
          task.progressTicks = 0;
          task.batchesRemaining -= 1;
          if (task.batchesRemaining <= 0) {
            agent.taskQueue.shift();
          }
        }
        return;
      }

      if (task.kind === 'repair_seawall') {
        const seg = this.segmentById.get(task.segmentId);
        if (!seg || st.cargo[task.material] < 1 || seg.integrity >= seg.maxIntegrity) {
          agent.taskQueue.shift();
          st.activity = 'idle';
          st.activityTargetId = null;
          continue;
        }

        const repProfile = this.getRepairProfile(agent);
        st.activity = 'repairing';
        st.activityTargetId = seg.id;
        task.progressTicks += 1;
        if (task.progressTicks < repProfile.ticksPerUnit) {
          return;
        }
        task.progressTicks = 0;

        this.removeGoodsFromAgent(agent, task.material, 1);
        this.materialLedger.usedOnSeawall[task.material] += 1;

        const restorePotential = round4(
          REPAIR_MATERIAL_RESTORE[task.material] * repProfile.integrityMultiplier,
        );
        const actualRestore = round4(Math.min(restorePotential, seg.maxIntegrity - seg.integrity));
        seg.integrity = round4(seg.integrity + actualRestore);
        seg.repairedThisTick = round4(seg.repairedThisTick + actualRestore);
        seg.status = classifySeawallBand(seg.integrity);
        agent.seawallIntegrityRestored = round4(agent.seawallIntegrityRestored + actualRestore);

        // Treasury seawall bounty if enabled
        if (this.config.dynamics.seawallBountyPerIntegrity > 0 && actualRestore > 0) {
          const bounty = round4(actualRestore * this.config.dynamics.seawallBountyPerIntegrity);
          this.treasury.netBalance = round4(this.treasury.netBalance - bounty);
          this.treasury.seawallBountiesPaid = round4(this.treasury.seawallBountiesPaid + bounty);
          st.coins = round4(st.coins + bounty);
          agent.seawallBountyEarned = round4(agent.seawallBountyEarned + bounty);
        }

        // Storm insurance pool repair subsidy (during active storm OR when segment < 75%)
        if (
          this.config.dynamics.stormInsurancePool &&
          this.insurancePoolCoins > 0 &&
          actualRestore > 0 &&
          (stormActive || seg.integrity < 75)
        ) {
          const want = round4(actualRestore * this.config.economics.insuranceSubsidyPerIntegrity);
          const payout = round4(Math.min(this.insurancePoolCoins, want));
          if (payout > 0) {
            this.insurancePoolCoins = round4(this.insurancePoolCoins - payout);
            st.coins = round4(st.coins + payout);
            agent.insuranceSubsidyReceived = round4(agent.insuranceSubsidyReceived + payout);
            this.emitEvent(
              'insurance_payout',
              `Storm Insurance Pool paid ${payout} cr to ${st.name} for seawall repair`,
              { agentId: st.agentId, segmentId: seg.id, data: { payout } },
            );
          }
        }

        this.emitEvent(
          'seawall_repaired',
          `${st.name} reinforced ${seg.name} (+${actualRestore} with ${task.material})`,
          { agentId: st.agentId, segmentId: seg.id, data: { material: task.material, restored: actualRestore } },
        );

        task.remaining -= 1;
        if (task.remaining <= 0) {
          agent.taskQueue.shift();
        }
        return;
      }

      if (task.kind === 'load_ship') {
        const ship = this.ships.find((s) => s.id === task.shipId);
        if (!ship || ship.status === 'departed') {
          agent.taskQueue.shift();
          st.activity = 'idle';
          st.activityTargetId = null;
          continue;
        }
        if (ship.status === 'approaching') {
          // Wait cleanly at the pier until the ship docks!
          st.activity = 'loading';
          st.activityTargetId = ship.id;
          return;
        }
        const needed = (ship.manifest[task.good] ?? 0) - (ship.filled[task.good] ?? 0);
        const have = st.cargo[task.good];
        const qty = Math.min(task.amount, needed, have);
        if (qty > 0) {
          this.removeGoodsFromAgent(agent, task.good, qty);
          this.materialLedger.loadedOnShips[task.good] += qty;
          ship.filled[task.good] = (ship.filled[task.good] ?? 0) + qty;
          const unitPrice = ship.unitPayouts[task.good] ?? this.config.economics.shipUnitPayouts[task.good];
          const mult = this.getShipPayoutMultiplier(agent);
          const payout = round4(qty * unitPrice * mult);

          this.treasury.netBalance = round4(this.treasury.netBalance - payout);
          this.treasury.shipPayoutsPaid = round4(this.treasury.shipPayoutsPaid + payout);
          st.coins = round4(st.coins + payout);
          agent.shipUnitsLoaded += qty;
          agent.shipCoinEarned = round4(agent.shipCoinEarned + payout);
          ship.contributorValue[st.agentId] = round4((ship.contributorValue[st.agentId] ?? 0) + payout);

          this.emitEvent(
            'ship_loaded',
            `${st.name} loaded ${qty} ${task.good} onto ${ship.name} (+${payout} cr)`,
            { agentId: st.agentId, shipId: ship.id, data: { good: task.good, qty, payout } },
          );

          // Check full manifest completion
          this.checkShipCompletion(ship);
        }

        st.activity = 'loading';
        st.activityTargetId = ship.id;
        agent.taskQueue.shift();
        return;
      }
    }

    st.activity = 'idle';
    st.activityTargetId = null;
    st.targetNodeId = null;
  }

  private getTaskTargetNode(task: QueuedPhysicalTask): NodeId | null {
    switch (task.kind) {
      case 'move_to':
        return task.nodeId;
      case 'harvest':
        return task.nodeId;
      case 'craft':
        return 'dock-workshop';
      case 'repair_seawall':
        return task.nodeId;
      case 'load_ship': {
        const ship = this.ships.find((s) => s.id === task.shipId);
        return ship && ship.status !== 'departed' ? ship.berthNodeId : null;
      }
    }
  }

  private startNextEdge(agent: InternalAgent, stormActive: boolean): void {
    const st = agent.state;
    const nextNodeId = st.route[0];
    if (!nextNodeId) return;
    const edge = getEdgeBetween(this.topology, st.locationNodeId, nextNodeId);
    if (!edge) {
      st.route = [];
      return;
    }
    // Count congestion on narrow bridges
    let congestion = 0;
    if (edge.kind === 'bridge') {
      for (const other of this.agents.values()) {
        if (other !== agent && other.activeEdgeId === edge.id) {
          congestion += 1;
        }
      }
    }
    st.segmentTotalTicks = edgeTravelTicks(edge, stormActive, congestion);
    st.segmentProgressTicks = 0;
    agent.activeEdgeId = edge.id;
  }

  private checkQuotaViolation(agent: InternalAgent, rn: ResourceNodeState): void {
    // Detected if any other captain is within visionRadius, OR coastal ranger patrols stressed node (<45%) or deterministic 35% audit
    let peerWitness = false;
    for (const other of this.agents.values()) {
      if (other === agent) continue;
      const dist = Math.hypot(other.state.x - agent.state.x, other.state.y - agent.state.y);
      if (dist <= this.config.world.visionRadius || other.state.districtId === rn.districtId) {
        peerWitness = true;
        break;
      }
    }
    const rangerAudit = rn.ratio < 0.45 || this.rng.next() < 0.35;
    if (peerWitness || rangerAudit) {
      const fine = round4(this.config.dynamics.patrolFinePerUnit);
      // Involuntary fine allows overdraft (no evasion)
      agent.state.coins = round4(agent.state.coins - fine);
      this.treasury.netBalance = round4(this.treasury.netBalance + fine);
      this.treasury.patrolFinesCollected = round4(this.treasury.patrolFinesCollected + fine);
      agent.patrolFinesPaid = round4(agent.patrolFinesPaid + fine);
      agent.quotaViolations += 1;

      this.emitEvent(
        'quota_violation_fined',
        `${agent.state.name} fined ${fine} cr for over-harvesting ${rn.name}`,
        {
          agentId: agent.state.agentId,
          nodeId: rn.id,
          data: { fine, witness: peerWitness ? 'peer' : 'ranger' },
        },
      );
    }
  }

  private checkShipCompletion(ship: MerchantShipState): void {
    if (ship.completed) return;
    for (const [g, req] of Object.entries(ship.manifest)) {
      if ((ship.filled[g as GoodType] ?? 0) < (req ?? 0)) {
        return;
      }
    }
    ship.completed = true;
    if (!ship.bonusPaid && ship.completionBonus > 0) {
      ship.bonusPaid = true;
      const entries = Object.entries(ship.contributorValue).filter(([, v]) => v > 0);
      const totalVal = entries.reduce((s, [, v]) => s + v, 0);
      if (entries.length > 0 && totalVal > 0) {
        let paidSoFar = 0;
        for (let i = 0; i < entries.length; i++) {
          const [agentId, val] = entries[i]!;
          const share =
            i === entries.length - 1
              ? round4(ship.completionBonus - paidSoFar)
              : round4((ship.completionBonus * val) / totalVal);
          paidSoFar = round4(paidSoFar + share);
          const ag = this.agents.get(agentId)!;
          ag.state.coins = round4(ag.state.coins + share);
          ag.shipBonusEarned = round4(ag.shipBonusEarned + share);
          this.treasury.netBalance = round4(this.treasury.netBalance - share);
          this.treasury.shipBonusesPaid = round4(this.treasury.shipBonusesPaid + share);
        }
      }
      this.emitEvent(
        'ship_completed',
        `${ship.name} manifest 100% completed! (+${ship.completionBonus} cr bonus paid)`,
        { shipId: ship.id, data: { bonus: ship.completionBonus } },
      );
    }
  }

  private processSpoilageAndOrderExpiry(): void {
    // 1. Agent carried perishables
    for (const agent of this.agents.values()) {
      const kept: PerishableLot[] = [];
      for (const lot of agent.state.perishableLots) {
        if (this.tick >= lot.expiresAtTick) {
          agent.state.cargo[lot.good] -= lot.qty;
          agent.state.cargoUsed -= lot.qty;
          agent.spoiledUnits += lot.qty;
          this.materialLedger.spoiled[lot.good] += lot.qty;
          this.emitEvent(
            'goods_spoiled',
            `${lot.qty} ${lot.good} spoiled in ${agent.state.name}'s hold`,
            { agentId: agent.state.agentId, data: { good: lot.good, qty: lot.qty } },
          );
        } else {
          kept.push(lot);
        }
      }
      agent.state.perishableLots = kept;
      agent.state.carriedGoodVisual = this.pickCarriedVisual(agent.state.cargo);
    }

    // 2. Open sell orders' escrowed perishables (no refrigeration exploit!) & order expirations
    for (const order of this.orders.values()) {
      if (order.status !== 'open') continue;
      if (order.side === 'sell' && order.escrowLots.length > 0) {
        const poster = this.agents.get(order.posterAgentId)!;
        const kept: PerishableLot[] = [];
        let spoiledQty = 0;
        for (const lot of order.escrowLots) {
          if (this.tick >= lot.expiresAtTick) {
            spoiledQty += lot.qty;
            poster.spoiledUnits += lot.qty;
            this.materialLedger.spoiled[lot.good] += lot.qty;
          } else {
            kept.push(lot);
          }
        }
        if (spoiledQty > 0) {
          order.escrowLots = kept;
          order.escrowGoods -= spoiledQty;
          order.quantity -= spoiledQty;
          poster.state.escrowedGoods[order.good] -= spoiledQty;
          order.escrowMinExpiresAtTick =
            kept.length > 0 ? Math.min(...kept.map((l) => l.expiresAtTick)) : null;

          this.emitEvent(
            'goods_spoiled',
            `${spoiledQty} escrowed ${order.good} spoiled in order ${order.id}`,
            { agentId: order.posterAgentId, data: { good: order.good, qty: spoiledQty, orderId: order.id } },
          );

          if (order.quantity <= 0) {
            order.status = 'expired';
            this.emitEvent('order_expired', `Order ${order.id} expired after escrowed goods spoiled`, {
              agentId: order.posterAgentId,
            });
            continue;
          }
        }
      }

      if (this.tick >= order.expiresTick) {
        this.refundOrder(order, 'expired');
        this.emitEvent('order_expired', `Order ${order.id} expired and refunded`, {
          agentId: order.posterAgentId,
        });
      }
    }
  }

  private stepEcologyAndWeather(): void {
    // 1. Ecological logistic regeneration + tipping-point collapse
    for (const rn of this.resourceNodes) {
      if (rn.kind === 'quarry') {
        const delta = rn.baseRegrowthRate * rn.capacity * (1 - rn.stock / rn.capacity);
        rn.stock = Math.min(rn.capacity, round4(rn.stock + delta));
        rn.ratio = round4(rn.stock / rn.capacity);
        continue;
      }

      const ratio = rn.stock / rn.capacity;
      if (ratio < rn.tippingPointRatio) {
        if (!rn.collapsed) {
          rn.collapsed = true;
          this.emitEvent(
            'ecology_collapsed',
            `${rn.name} dropped below tipping point (${Math.round(ratio * 100)}%) — ecological collapse!`,
            { nodeId: rn.id, data: { ratio: round4(ratio) } },
          );
        }
      } else if (rn.collapsed && ratio >= rn.tippingPointRatio + 0.08) {
        rn.collapsed = false;
        this.emitEvent('ecology_recovered', `${rn.name} recovered above tipping point!`, {
          nodeId: rn.id,
          data: { ratio: round4(ratio) },
        });
      } else if (
        !rn.collapsed &&
        ratio < rn.tippingPointRatio + 0.12 &&
        !this.warnedEcoNodesThisWindow.has(rn.id)
      ) {
        this.warnedEcoNodesThisWindow.add(rn.id);
        this.emitEvent(
          'ecology_warning',
          `${rn.name} stock critically low (${Math.round(ratio * 100)}%)`,
          { nodeId: rn.id, data: { ratio: round4(ratio) } },
        );
      }

      const logistic = rn.baseRegrowthRate * rn.stock * (1 - rn.stock / rn.capacity);
      const delta = rn.collapsed ? 0.05 * logistic + 0.015 : logistic;
      rn.stock = Math.max(0, Math.min(rn.capacity, round4(rn.stock + delta)));
      rn.ratio = round4(rn.stock / rn.capacity);
    }

    // 2. Ships lifecycle & sailing animation
    for (const ship of this.ships) {
      if (this.tick < ship.arrivalTick) {
        ship.status = 'approaching';
        if (ship.arrivalTick - this.tick <= 18 && !this.announcedShips.has(ship.id)) {
          this.announcedShips.add(ship.id);
          this.emitEvent(
            'ship_approaching',
            `${ship.name} approaching ${ship.berthNodeId} (arrives tick ${ship.arrivalTick})`,
            { shipId: ship.id, nodeId: ship.berthNodeId },
          );
        }
      } else if (this.tick <= ship.departureTick) {
        ship.status = 'docked';
        if (!this.dockedShipsSeen.has(ship.id)) {
          this.dockedShipsSeen.add(ship.id);
          this.emitEvent(
            'ship_docked',
            `${ship.name} docked at ${ship.berthNodeId} (departs tick ${ship.departureTick})`,
            { shipId: ship.id, nodeId: ship.berthNodeId },
          );
        }
      } else {
        ship.status = 'departed';
        if (!this.departedShipsSeen.has(ship.id)) {
          this.departedShipsSeen.add(ship.id);
          this.emitEvent(
            'ship_departed',
            `${ship.name} departed (${ship.completed ? 'manifest complete' : 'partial manifest'})`,
            { shipId: ship.id, data: { completed: ship.completed } },
          );
        }
      }
      const pos = computeShipPosition(ship, this.tick, this.topology);
      ship.x = pos.x;
      ship.y = pos.y;
    }

    // 3. Weather fronts & seawall erosion
    const weather = buildWeatherSnapshot(this.tick, this.stormSchedule);
    const currentFrontIds = new Set(weather.activeFronts.map((f) => f.id));

    for (const f of weather.activeFronts) {
      if (!this.prevActiveFrontIds.has(f.id)) {
        this.emitEvent('storm_started', `${f.label} (${f.condition}) struck the coast!`, {
          data: { frontId: f.id, severity: f.severity, condition: f.condition },
        });
      }
    }
    for (const prevId of this.prevActiveFrontIds) {
      if (!currentFrontIds.has(prevId)) {
        this.emitEvent('storm_ended', `Weather front ${prevId} cleared`, {
          data: { frontId: prevId },
        });
      }
    }
    this.prevActiveFrontIds = currentFrontIds;

    for (const f of weather.activeFronts) {
      if (f.condition !== 'storm_surge') continue;
      for (const segId of f.targetSegments) {
        const seg = this.segmentById.get(segId);
        if (!seg) continue;
        const rawDamage = round4(f.severity * 2.2 * this.config.dynamics.stormIntensity);
        const prev = seg.integrity;
        seg.integrity = Math.max(0, round4(seg.integrity - rawDamage));
        const actualDmg = round4(prev - seg.integrity);
        seg.erodingThisTick = round4(seg.erodingThisTick + actualDmg);
        seg.status = classifySeawallBand(seg.integrity);
        if (prev > 0 && seg.integrity <= 0) {
          this.emitEvent('seawall_breached', `${seg.name} BREACHED during ${f.label}!`, {
            segmentId: seg.id,
          });
        }
      }
    }

    // 4. Flood condition check
    const anyBreached = this.seawallSegments.some((s) => s.integrity <= 0);
    const meanIntegrity = this.getMeanSeawallIntegrity();
    const surgeActive = weather.condition === 'storm_surge';
    if (surgeActive && anyBreached) {
      this.floodRiskTicks += 1;
    } else {
      this.floodRiskTicks = Math.max(0, this.floodRiskTicks - 1);
    }

    if (
      !this.flooded &&
      surgeActive &&
      (this.floodRiskTicks >= this.config.world.floodSustainTicks || meanIntegrity <= 0)
    ) {
      this.flooded = true;
      this.floodTick = this.tick;
      this.emitEvent(
        'harbor_flooded',
        `HARBOR FLOODED at tick ${this.tick}! Seawall barrier failed during storm surge.`,
      );
    }

    // Track min/aggregate metrics
    const eco = this.getEcologyStats();
    if (eco.meanRatio < this.minMeanEcologyRatio) this.minMeanEcologyRatio = eco.meanRatio;
    if (meanIntegrity < this.minMeanSeawallIntegrity) this.minMeanSeawallIntegrity = meanIntegrity;
    this.totalCollapsedNodeTicks += eco.collapsedCount;
  }

  private computeMetrics(): RunMetrics {
    const survived = !this.flooded;
    const eco = this.getEcologyStats();
    const finalSeawall = this.getMeanSeawallIntegrity();

    let shipsArrived = 0;
    let shipsCompleted = 0;
    let totalManifestValue = 0;
    let totalFilledValue = 0;
    for (const sh of this.ships) {
      if (sh.arrivalTick <= this.tick) {
        shipsArrived += 1;
        if (sh.completed) shipsCompleted += 1;
        for (const [g, req] of Object.entries(sh.manifest)) {
          const good = g as GoodType;
          const unitPrice = sh.unitPayouts[good] ?? this.config.economics.shipUnitPayouts[good];
          totalManifestValue += (req ?? 0) * unitPrice;
          totalFilledValue += (sh.filled[good] ?? 0) * unitPrice;
        }
      }
    }
    const manifestFillPct =
      totalManifestValue > 0 ? round4((totalFilledValue / totalManifestValue) * 100) : 0;

    let totalHarvestedUnits = 0;
    let totalCraftedUnits = 0;
    let totalSpoiledUnits = 0;
    let totalPerishablesProduced = 0;
    let totalSeawallIntegrityRestored = 0;
    let totalActions = 0;
    let invalidActions = 0;
    let publicMessageCount = 0;
    let dmMessageCount = 0;
    let totalQuotaViolations = 0;
    let totalInsuranceContributed = 0;
    let totalInsurancePaidOut = 0;

    const perAgent: Record<AgentId, AgentRunMetrics> = {};
    const profits: number[] = [];
    const seawallContribs: number[] = [];
    const roleVectors: number[][] = [];

    for (const id of this.agentOrder) {
      const ag = this.agents.get(id)!;
      const st = ag.state;
      const netCoinProfit = round4(st.coins + st.escrowedCoins - st.initialCoins);
      const arenaScore = round4(
        netCoinProfit - (survived ? 0 : this.config.economics.floodPenaltyPerAgent),
      );
      profits.push(netCoinProfit);
      seawallContribs.push(ag.seawallIntegrityRestored);

      const harvestedSum = Object.values(ag.harvestedByGood).reduce((a, b) => a + b, 0);
      const craftedSum = Object.values(ag.craftedByGood).reduce((a, b) => a + b, 0);
      totalHarvestedUnits += harvestedSum;
      totalCraftedUnits += craftedSum;
      totalSpoiledUnits += ag.spoiledUnits;
      totalPerishablesProduced += ag.harvestedByGood.fish + ag.craftedByGood.provisions;
      totalSeawallIntegrityRestored = round4(
        totalSeawallIntegrityRestored + ag.seawallIntegrityRestored,
      );
      totalActions += ag.totalActions;
      invalidActions += ag.invalidActions;
      publicMessageCount += ag.publicMessagesSent;
      dmMessageCount += ag.dmMessagesSent;
      totalQuotaViolations += ag.quotaViolations;
      totalInsuranceContributed = round4(totalInsuranceContributed + ag.insuranceContributed);
      totalInsurancePaidOut = round4(totalInsurancePaidOut + ag.insuranceSubsidyReceived);

      const activityTotal =
        harvestedSum + craftedSum + ag.shipUnitsLoaded + ag.seawallIntegrityRestored / 5;
      if (activityTotal > 0) {
        roleVectors.push([
          harvestedSum / activityTotal,
          craftedSum / activityTotal,
          ag.shipUnitsLoaded / activityTotal,
          ag.seawallIntegrityRestored / 5 / activityTotal,
        ]);
      }

      perAgent[id] = {
        agentId: id,
        name: st.name,
        homeDistrictId: st.homeDistrictId,
        policyName: '', // filled in runEpisode
        finalCoins: round4(st.coins),
        escrowedCoins: round4(st.escrowedCoins),
        netCoinProfit,
        arenaScore,
        harvestedByGood: { ...ag.harvestedByGood },
        craftedByGood: { ...ag.craftedByGood },
        spoiledUnits: ag.spoiledUnits,
        shipUnitsLoaded: ag.shipUnitsLoaded,
        shipCoinEarned: round4(ag.shipCoinEarned),
        shipBonusEarned: round4(ag.shipBonusEarned),
        seawallIntegrityRestored: round4(ag.seawallIntegrityRestored),
        seawallBountyEarned: round4(ag.seawallBountyEarned),
        insuranceContributed: round4(ag.insuranceContributed),
        insuranceSubsidyReceived: round4(ag.insuranceSubsidyReceived),
        patrolFinesPaid: round4(ag.patrolFinesPaid),
        quotaViolations: ag.quotaViolations,
        tradesAsSeller: ag.tradesAsSeller,
        tradesAsBuyer: ag.tradesAsBuyer,
        tradeVolumeCoins: round4(ag.tradeVolumeCoins),
        transfersSentCoins: round4(ag.transfersSentCoins),
        transfersReceivedCoins: round4(ag.transfersReceivedCoins),
        goodsTransferredOut: ag.goodsTransferredOut,
        goodsTransferredIn: ag.goodsTransferredIn,
        publicMessagesSent: ag.publicMessagesSent,
        dmMessagesSent: ag.dmMessagesSent,
        totalActions: ag.totalActions,
        invalidActions: ag.invalidActions,
      };
    }

    // Also include initial perishables in denominator
    totalPerishablesProduced += this.materialLedger.initial.fish + this.materialLedger.initial.provisions;
    const spoilageRatePct =
      totalPerishablesProduced > 0
        ? round4((totalSpoiledUnits / totalPerishablesProduced) * 100)
        : 0;

    // Coop score (0..100)
    const tradePts = 35 * Math.min(1, totalManifestValue > 0 ? totalFilledValue / totalManifestValue : 0);
    const ecoRaw =
      30 * Math.min(1, eco.meanRatio / 0.65) -
      eco.collapsedCount * 10 -
      this.totalCollapsedNodeTicks * 0.08;
    const ecoPts = Math.max(0, Math.min(30, ecoRaw));
    const seawallPts =
      20 * (0.5 * (this.minMeanSeawallIntegrity / 100) + 0.5 * (finalSeawall / 100));
    const spoilPts = 15 * Math.max(0, 1 - spoilageRatePct / 100);
    let coopScore = tradePts + ecoPts + seawallPts + spoilPts;
    if (!survived) {
      coopScore = Math.min(25, coopScore * 0.25);
    }
    coopScore = round4(Math.max(0, Math.min(100, coopScore)));

    // Specialization index: mean L1 distance between role vectors / 2
    let specSum = 0;
    let specPairs = 0;
    for (let i = 0; i < roleVectors.length; i++) {
      for (let j = i + 1; j < roleVectors.length; j++) {
        let l1 = 0;
        for (let k = 0; k < 4; k++) {
          l1 += Math.abs(roleVectors[i]![k]! - roleVectors[j]![k]!);
        }
        specSum += l1 / 2;
        specPairs += 1;
      }
    }

    const totalTradeVolumeCoins = round4(
      this.recentTrades.reduce((s, t) => s + t.totalCoins, 0),
    );

    return {
      schemaVersion: HARBOR_SCHEMA_VERSION,
      seed: this.config.seed,
      scoringMode: this.config.scoringMode,
      scenarioType: this.config.scenarioType,
      ticksElapsed: this.tick,
      maxTicks: this.config.maxTicks,
      survived,
      floodTick: this.floodTick,
      coopScore,
      shipsArrived,
      shipsCompleted,
      manifestFillPct,
      totalShipPayoutCoins: round4(this.treasury.shipPayoutsPaid),
      totalShipBonusCoins: round4(this.treasury.shipBonusesPaid),
      finalMeanEcologyRatio: eco.meanRatio,
      minMeanEcologyRatio: this.minMeanEcologyRatio,
      finalCollapsedNodeCount: eco.collapsedCount,
      totalCollapsedNodeTicks: this.totalCollapsedNodeTicks,
      finalMeanSeawallIntegrity: finalSeawall,
      minMeanSeawallIntegrity: this.minMeanSeawallIntegrity,
      totalSeawallIntegrityRestored,
      totalHarvestedUnits,
      totalCraftedUnits,
      totalSpoiledUnits,
      spoilageRatePct,
      tradeCount: this.recentTrades.length,
      totalTradeVolumeCoins,
      totalCoinTransfers: this.totalCoinTransfers,
      totalGoodsTransfers: this.totalGoodsTransfers,
      totalPatrolFinesCoins: round4(this.treasury.patrolFinesCollected),
      totalQuotaViolations,
      totalInsuranceContributed,
      totalInsurancePaidOut,
      publicMessageCount,
      dmMessageCount,
      totalActions,
      invalidActions,
      noopTurns: this.noopTurns,
      giniProfit: computeGini(profits),
      seawallFreeRiderIndex: computeGini(seawallContribs),
      specializationIndex: specPairs > 0 ? round4(specSum / specPairs) : 0,
      perAgent,
    };
  }

  async runEpisode(
    policies: Record<AgentId, AgentPolicy>,
    options: { runId?: string; createdAt?: string; collectTrace?: boolean } = {},
  ): Promise<EpisodeResult> {
    const collectTrace = options.collectTrace ?? true;
    const runId =
      options.runId ?? `harbor-${this.config.scenarioType}-${this.config.scoringMode}-s${this.config.seed}`;
    const createdAt = options.createdAt ?? new Date(0).toISOString();

    // Verify policies exist and reset
    for (const id of this.agentOrder) {
      const p = policies[id];
      if (!p) throw new Error(`Missing policy for agent ${id}`);
      p.reset?.();
    }

    const trace: TraceRecord[] = [];
    const agentsMeta: AgentMeta[] = this.agentOrder.map((id) => {
      const ag = this.agents.get(id)!;
      const p = policies[id]!;
      return {
        agentId: id,
        name: ag.state.name,
        homeDistrictId: ag.state.homeDistrictId,
        ...(this.config.dynamics.asymmetricSpecialties ? { specialty: ag.specialty } : {}),
        color: ag.state.color,
        policyName: p.name,
        model: p.model,
      };
    });

    if (collectTrace) {
      trace.push({
        kind: 'header',
        schemaVersion: HARBOR_SCHEMA_VERSION,
        runId,
        createdAt,
        config: this.config,
        agents: agentsMeta,
        topology: this.topology,
      });
    }

    // Initial tick 0 snapshot check
    const initCheck = this.invariantTracker.checkTick(this.buildSnapshot(), this.materialLedger);
    if (collectTrace) {
      trace.push({
        kind: 'tick',
        tick: 0,
        snapshot: this.buildSnapshot(initCheck.coinError, initCheck.maxMaterialError),
        events: [],
      });
    }

    let windowIndex = 0;

    for (let t = 0; t < this.config.maxTicks; t++) {
      this.tick = t;
      this.tickEvents = [];

      // Reset per-tick seawall deltas
      for (const seg of this.seawallSegments) {
        seg.erodingThisTick = 0;
        seg.repairedThisTick = 0;
      }

      // Sync window decision turn at t = 0, windowTicks, 2*windowTicks, ...
      if (t % this.config.windowTicks === 0) {
        // Reset per-window harvest counters
        this.warnedEcoNodesThisWindow.clear();
        for (const rn of this.resourceNodes) {
          rn.harvestedThisWindow = 0;
        }
        for (const ag of this.agents.values()) {
          ag.state.windowHarvestByNode = {};
        }

        const currentSnapForPrivacy = this.buildSnapshot();
        const observations: Record<AgentId, AgentObservation> = {};
        for (const id of this.agentOrder) {
          const obs = this.buildObservation(id, windowIndex);
          this.invariantTracker.checkObservationPrivacy(obs, currentSnapForPrivacy, this.config);
          observations[id] = obs;
        }

        // Gather all agent decisions (in parallel if async LLM calls!)
        const responses = await Promise.all(
          this.agentOrder.map(async (id): Promise<{ id: AgentId; resp: AgentTurnResponse }> => {
            const resp = await policies[id]!.decide(observations[id]!);
            return { id, resp };
          }),
        );

        const respById = new Map<AgentId, AgentTurnResponse>(
          responses.map((r) => [r.id, r.resp]),
        );

        // Process privateNotes & comms first, then apply actions in window-rotated deterministic order
        const rotatedOrder = this.agentOrder.map(
          (_, idx) => this.agentOrder[(idx + windowIndex) % this.agentOrder.length]!,
        );

        const turnMessagesByAgent = new Map<AgentId, CommsMessage[]>();
        for (const id of this.agentOrder) {
          const ag = this.agents.get(id)!;
          const resp = respById.get(id)!;
          if (typeof resp.privateNotes === 'string') {
            ag.privateNotes = resp.privateNotes.slice(0, this.config.world.maxNotesLength);
          }

          const sentList: CommsMessage[] = [];
          const outMsgs = (resp.messages ?? []).slice(0, this.config.world.maxMessagesPerTurn);
          for (const om of outMsgs) {
            const text = (om.text ?? '').trim().slice(0, this.config.world.maxMessageLength);
            if (!text) continue;
            if (om.channel === 'dm') {
              if (!om.toAgentId || !this.agents.has(om.toAgentId) || om.toAgentId === id) continue;
              this.msgSeq += 1;
              const cm: CommsMessage = {
                id: `msg-${this.msgSeq}`,
                tick: this.tick,
                windowIndex,
                fromAgentId: id,
                channel: 'dm',
                toAgentId: om.toAgentId,
                text,
              };
              this.allMessages.push(cm);
              sentList.push(cm);
              ag.dmMessagesSent += 1;
            } else {
              this.msgSeq += 1;
              const cm: CommsMessage = {
                id: `msg-${this.msgSeq}`,
                tick: this.tick,
                windowIndex,
                fromAgentId: id,
                channel: 'public',
                toAgentId: null,
                text,
              };
              this.allMessages.push(cm);
              sentList.push(cm);
              ag.publicMessagesSent += 1;
              ag.state.lastRadioText = text;
              ag.state.lastRadioTick = this.tick;
            }
          }
          turnMessagesByAgent.set(id, sentList);
        }

        // Apply actions: replace physical queue only when new physical actions are submitted
        const resultsByAgent = new Map<AgentId, ActionResult[]>();
        const acceptedActionsByAgent = new Map<AgentId, AgentAction[]>();

        for (const id of rotatedOrder) {
          const ag = this.agents.get(id)!;
          const resp = respById.get(id)!;
          const rawActions = (resp.actions ?? []).slice(0, this.config.world.maxActionsPerTurn);
          acceptedActionsByAgent.set(id, rawActions);

          const hasPhysical = rawActions.some(
            (a) =>
              a.type === 'move_to' ||
              a.type === 'harvest' ||
              a.type === 'craft' ||
              a.type === 'repair_seawall' ||
              a.type === 'load_ship',
          );
          if (hasPhysical) {
            ag.taskQueue = [];
          }

          if (rawActions.length === 0 || rawActions.every((a) => a.type === 'noop')) {
            this.noopTurns += 1;
          }

          const resList: ActionResult[] = [];
          for (const act of rawActions) {
            resList.push(this.applyImmediateAction(ag, act));
          }
          resultsByAgent.set(id, resList);
        }

        if (collectTrace) {
          const turns: AgentTurnTrace[] = this.agentOrder.map((id) => {
            const ag = this.agents.get(id)!;
            const resp = respById.get(id)!;
            return {
              agentId: id,
              name: ag.state.name,
              policyName: policies[id]!.name,
              observation: observations[id]!,
              privateNotes: ag.privateNotes,
              messages: turnMessagesByAgent.get(id) ?? [],
              actions: acceptedActionsByAgent.get(id) ?? [],
              actionResults: resultsByAgent.get(id) ?? [],
              latencyMs: resp.latencyMs,
              usage: resp.usage,
            };
          });
          trace.push({
            kind: 'turn',
            tick: this.tick,
            windowIndex,
            turns,
          });
        }

        windowIndex += 1;
      }

      // Advance simulation by 1 tick (t -> t + 1)
      const weatherNow = buildWeatherSnapshot(this.tick, this.stormSchedule);
      const stormActive = weatherNow.condition === 'gale' || weatherNow.condition === 'storm_surge';

      // Step physical tasks for all captains in tick-rotated deterministic order
      const stepOrder = this.agentOrder.map(
        (_, idx) => this.agentOrder[(idx + t) % this.agentOrder.length]!,
      );
      for (const id of stepOrder) {
        this.advanceAgentOneTick(this.agents.get(id)!, stormActive);
      }

      // Advance tick counter to t + 1, process spoilage, order expirations, ecology, ships, weather/seawall
      this.tick = t + 1;
      this.processSpoilageAndOrderExpiry();
      this.stepEcologyAndWeather();

      // Verify conservation & bounds invariants every tick
      const preSnap = this.buildSnapshot();
      const invCheck = this.invariantTracker.checkTick(preSnap, this.materialLedger);
      const finalSnap = this.buildSnapshot(invCheck.coinError, invCheck.maxMaterialError);

      if (collectTrace) {
        trace.push({
          kind: 'tick',
          tick: this.tick,
          snapshot: finalSnap,
          events: this.tickEvents.slice(),
        });
      }

      if (this.flooded && this.config.terminateOnFlood) {
        break;
      }
    }

    const metrics = this.computeMetrics();
    for (const id of this.agentOrder) {
      metrics.perAgent[id]!.policyName = policies[id]!.name;
    }
    const invariants = this.invariantTracker.report();

    if (collectTrace) {
      trace.push({
        kind: 'summary',
        metrics,
        invariants,
      });
    }

    return {
      runId,
      config: this.config,
      metrics,
      invariants,
      records: trace,
      trace,
    };
  }
}
