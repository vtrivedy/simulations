import {
  CRAFT_RECIPES,
  CREW_ROSTER,
  createDefaultScenarioConfig,
  emptyItemMap,
  getBreachDrainPerTick,
  sumItems,
  type ScenarioConfigInput,
} from './config.ts';
import {
  checkObservationLeaks,
  checkTickInvariants,
  type ConservationLedger,
} from './invariants.ts';
import { buildWeatherForecast, generateEpisodeSchedule, type EpisodeSchedule } from './schedule.ts';
import {
  createOutpostTopology,
  findConnectingAirlock,
  findShortestPath,
  getAdjacentAirlocks,
  getAirlockGeomById,
  getAirlockTravelTicks,
  getRoomById,
  getVisibleRoomIds,
  isAirlockPassable,
} from './topology.ts';
import {
  ALL_ITEMS,
  CORE_HAB_ROOMS,
  OUTPOST_SCHEMA_VERSION,
  type ActionResult,
  type ActiveDustStorm,
  type AgentAction,
  type AgentId,
  type AgentMeta,
  type AgentObservation,
  type AgentPolicy,
  type AgentRunMetrics,
  type AgentTurnResponse,
  type AgentTurnTrace,
  type AirlockId,
  type AirlockRuntimeState,
  type ColonyTreasury,
  type CommsMessage,
  type CraftRecipeId,
  type CrewWorldState,
  type ExecutedTrade,
  type InvariantReport,
  type InvariantViolation,
  type ItemType,
  type MarketOrder,
  type OrbitalShuttleState,
  type OutpostTopology,
  type PowerSpineState,
  type PowerStatusBand,
  type PromiseKind,
  type PromiseRecord,
  type RoomAtmosphereBand,
  type RoomId,
  type RoomState,
  type RunMetrics,
  type ScenarioConfig,
  type ShuttleId,
  type SimEvent,
  type SimEventType,
  type TraceRecord,
  type TrustLedgerEntry,
  type VisibleCrewSummary,
  type WeatherSnapshot,
  type WorldSnapshot,
} from './types.ts';

type PhysicalTask =
  | { kind: 'move_to'; roomId: RoomId }
  | { kind: 'extract'; roomId: 'ice_crater' | 'ore_ridge'; remaining: number }
  | { kind: 'craft'; recipe: CraftRecipeId; batchesRemaining: number; tickProgress: number }
  | { kind: 'refuel_reactor'; amount: number }
  | { kind: 'repair_hull'; roomId: RoomId; remaining: number; tickProgress: number }
  | { kind: 'repair_airlock'; airlockId: AirlockId; tickProgress: number }
  | { kind: 'load_shuttle'; shuttleId: ShuttleId; item: ItemType; amount: number }
  | { kind: 'drop_item'; item: ItemType; quantity: number }
  | { kind: 'pickup_item'; item: ItemType; quantity: number }
  | { kind: 'give_item'; toAgentId: AgentId; item: ItemType; quantity: number };

interface InternalCrewState extends CrewWorldState {
  policyName: string;
  model?: string;
  privateNotes: string;
  taskQueue: PhysicalTask[];
  lastReadMessageSeq: number;
  metrics: AgentRunMetrics;
}

export interface RunEpisodeOptions {
  collectTrace?: boolean;
  runId?: string;
}

export interface EpisodeResult {
  metrics: RunMetrics;
  invariants: InvariantReport;
  finalSnapshot: WorldSnapshot;
  trace: TraceRecord[];
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function atmosphereBandFor(isPressurized: boolean, pressureKpa: number, o2Pct: number): RoomAtmosphereBand {
  if (!isPressurized) return 'vacuum';
  const worst = Math.min(pressureKpa, o2Pct);
  if (worst >= 75) return 'nominal';
  if (worst >= 45) return 'low';
  if (worst > 5) return 'critical';
  return 'vacuum';
}

function pickCarriedItemVisual(cargo: Record<ItemType, number>): ItemType | null {
  const priority: ItemType[] = ['payload', 'patch', 'fuel', 'alloy', 'ore', 'ice'];
  for (const item of priority) {
    if (cargo[item] > 0) return item;
  }
  return null;
}

function computeGini(values: number[]): number {
  if (values.length <= 1) return 0;
  const minVal = Math.min(...values);
  const shifted = values.map((v) => v - Math.min(0, minVal) + 1);
  const mean = shifted.reduce((a, b) => a + b, 0) / shifted.length;
  if (mean <= 0) return 0;
  let diffSum = 0;
  for (let i = 0; i < shifted.length; i++) {
    for (let j = 0; j < shifted.length; j++) {
      diffSum += Math.abs(shifted[i]! - shifted[j]!);
    }
  }
  return round4(diffSum / (2 * shifted.length * shifted.length * mean));
}

export class OutpostEngine {
  public readonly config: ScenarioConfig;
  public readonly topology: OutpostTopology;

  private tick = 0;
  private windowIndex = 0;
  private schedule: EpisodeSchedule;
  private rooms = new Map<RoomId, RoomState>();
  private airlocks = new Map<AirlockId, AirlockRuntimeState>();
  private agents = new Map<AgentId, InternalCrewState>();
  private agentOrder: AgentId[] = [];
  private shuttles: OrbitalShuttleState[] = [];
  private openOrders: MarketOrder[] = [];
  private recentTrades: ExecutedTrade[] = [];
  private promises: PromiseRecord[] = [];
  private messages: CommsMessage[] = [];
  private treasury: ColonyTreasury = {
    netBalance: 0,
    shuttlePayoutsPaid: 0,
    shuttleBonusesPaid: 0,
    repairBountiesPaid: 0,
    reactorBountiesPaid: 0,
  };
  private power: PowerSpineState;
  private weather: WeatherSnapshot;

  private collapsed = false;
  private collapseTick: number | null = null;
  private collapseReason: string | null = null;
  private collapseRiskTicks = 0;

  private ledger: ConservationLedger;
  private eventSeq = 0;
  private orderSeq = 0;
  private tradeSeq = 0;
  private promiseSeq = 0;
  private messageSeq = 0;

  // Metrics accumulators
  private minCorePressureKpa = 100;
  private minCoreO2Pct = 100;
  private totalBreachesOccurred = 0;
  private totalBreachRoomTicks = 0;
  private totalAirlockFaults = 0;
  private brownoutTicks = 0;
  private noopTurns = 0;
  private totalCreditTransfers = 0;
  private totalItemTransfers = 0;

  // Invariants accumulators
  private ticksChecked = 0;
  private maxCreditError = 0;
  private maxItemError = 0;
  private lastCreditError = 0;
  private lastItemError = 0;
  private violations: InvariantViolation[] = [];

  constructor(configInput: ScenarioConfigInput = {}) {
    this.config = createDefaultScenarioConfig(configInput);
    this.topology = createOutpostTopology();
    this.schedule = generateEpisodeSchedule(this.config);

    // Initialize rooms
    for (const geom of this.topology.rooms) {
      this.rooms.set(geom.id, {
        id: geom.id,
        isPressurized: geom.isPressurized,
        isCoreHab: geom.isCoreHab,
        pressureKpa: geom.isPressurized ? 100 : 0,
        o2Pct: geom.isPressurized ? 100 : 0,
        atmosphereBand: geom.isPressurized ? 'nominal' : 'vacuum',
        breachPatchesNeeded: 0,
        breachSinceTick: null,
        floorItems: emptyItemMap(),
        scrubberActive: geom.hasScrubber,
        activeFabRecipes: [],
      });
    }

    // Initialize airlocks
    for (const geom of this.topology.airlocks) {
      this.airlocks.set(geom.id, {
        id: geom.id,
        fromRoomId: geom.fromRoomId,
        toRoomId: geom.toRoomId,
        kind: geom.kind,
        state: geom.defaultState,
        lastChangedTick: 0,
        lastChangedBy: null,
        bleedFlowKpa: 0,
      });
    }

    // Initialize power & weather
    const w = this.config.world;
    this.power = {
      solarKw: w.baseSolarKw,
      reactorKw: w.initialReactorFuelTicks > 0 ? w.reactorKw : 0,
      reactorFuelTicks: w.initialReactorFuelTicks,
      batteryKwh: w.initialBatteryKwh,
      batteryCapacityKwh: w.batteryCapacityKwh,
      batteryNetKw: 0,
      demandKw: w.avionicsDemandKw + w.scrubberDemandKwEach * 2,
      supplyKw: w.baseSolarKw + (w.initialReactorFuelTicks > 0 ? w.reactorKw : 0),
      scrubbersPowered: true,
      fabsPowered: true,
      status: 'nominal',
    };

    this.weather = {
      condition: 'clear',
      dustIntensity: 0,
      solarMultiplier: 1.0,
      diurnalFactor: 1.0,
      activeStorm: null,
    };

    // Initialize shuttles (deep copy from schedule)
    this.shuttles = this.schedule.shuttles.map((s) => ({
      ...s,
      manifest: { ...s.manifest },
      filled: { ...s.filled },
      unitPayouts: { ...s.unitPayouts },
      contributorValue: {},
    }));

    // Initialize conservation ledger & crew
    const initialItems = emptyItemMap();
    const roster = CREW_ROSTER.slice(0, this.config.numAgents);
    const initCredits = this.config.economics.initialCreditsPerAgent;

    for (let idx = 0; idx < roster.length; idx++) {
      const spec = roster[idx]!;
      const roomGeom = getRoomById(this.topology, spec.homeRoomId);
      const cargo = emptyItemMap();
      for (const [k, qty] of Object.entries(spec.startingCargo)) {
        const item = k as ItemType;
        if ((qty ?? 0) > 0) {
          cargo[item] = qty!;
          initialItems[item] += qty!;
        }
      }
      const cargoUsed = sumItems(cargo);
      const offsetX = ((idx % 3) - 1) * 18;
      const offsetY = (Math.floor(idx / 3) - 0.5) * 16;

      const agentMetrics: AgentRunMetrics = {
        agentId: spec.agentId,
        name: spec.name,
        role: spec.role,
        homeRoomId: spec.homeRoomId,
        policyName: 'unassigned',
        finalCredits: initCredits,
        escrowedCredits: 0,
        netCreditProfit: 0,
        arenaScore: 0,
        suitDepletionCount: 0,
        extractedByItem: emptyItemMap(),
        craftedByItem: emptyItemMap(),
        reactorFuelAdded: 0,
        breachesSealed: 0,
        airlocksRepaired: 0,
        airlocksToggled: 0,
        shuttleUnitsLoaded: 0,
        shuttleCreditsEarned: 0,
        shuttleBonusEarned: 0,
        repairBountyEarned: 0,
        reactorBountyEarned: 0,
        tradesAsSeller: 0,
        tradesAsBuyer: 0,
        tradeVolumeCredits: 0,
        creditsTransferredOut: 0,
        creditsTransferredIn: 0,
        itemsDropped: 0,
        itemsPickedUp: 0,
        itemsGiven: 0,
        itemsReceived: 0,
        promisesMade: 0,
        promisesFulfilled: 0,
        betrayalCount: 0,
        promisesVoid: 0,
        promiseFulfillmentRate: null,
        publicMessagesSent: 0,
        dmMessagesSent: 0,
        totalActions: 0,
        invalidActions: 0,
      };

      this.agents.set(spec.agentId, {
        agentId: spec.agentId,
        name: spec.name,
        role: spec.role,
        homeRoomId: spec.homeRoomId,
        color: spec.color,
        x: round2(roomGeom.center.x + offsetX),
        y: round2(roomGeom.center.y + offsetY),
        facingRad: 0,
        roomId: spec.homeRoomId,
        targetRoomId: null,
        route: [],
        segmentProgressTicks: 0,
        segmentTotalTicks: 0,
        activity: 'idle',
        activityTargetId: null,
        suitO2: 100,
        incapacitated: false,
        incapacitatedTicksRemaining: 0,
        suitDepletionCount: 0,
        carriedItemVisual: pickCarriedItemVisual(cargo),
        cargo,
        cargoUsed,
        carryCapacity: this.config.economics.carryCapacity,
        credits: initCredits,
        initialCredits: initCredits,
        escrowedCredits: 0,
        escrowedItems: emptyItemMap(),
        netCreditProfit: 0,
        lastSpeechText: null,
        lastSpeechTick: null,
        policyName: 'unassigned',
        privateNotes: '',
        taskQueue: [],
        lastReadMessageSeq: 0,
        metrics: agentMetrics,
      });
      this.agentOrder.push(spec.agentId);
    }

    this.ledger = {
      initialTotalCredits: roster.length * initCredits,
      initialItems,
      extractedItems: emptyItemMap(),
      producedByCraft: emptyItemMap(),
      consumedByCraft: emptyItemMap(),
      consumedByReactor: emptyItemMap(),
      consumedByRepair: emptyItemMap(),
      loadedOnShuttles: emptyItemMap(),
    };
  }

  public getAgentIds(): AgentId[] {
    return [...this.agentOrder];
  }

  public getCurrentTick(): number {
    return this.tick;
  }

  public isDone(): boolean {
    return this.tick >= this.config.maxTicks || (this.collapsed && this.config.terminateOnCollapse);
  }

  // -------------------------------------------------------------------------
  // Public Observation & Snapshot Builders
  // -------------------------------------------------------------------------

  private computeMeanCoreAtmosphere(): { pressureKpa: number; o2Pct: number } {
    let sumP = 0;
    let sumO2 = 0;
    for (const id of CORE_HAB_ROOMS) {
      const r = this.rooms.get(id)!;
      sumP += r.pressureKpa;
      sumO2 += r.o2Pct;
    }
    return {
      pressureKpa: round2(sumP / CORE_HAB_ROOMS.length),
      o2Pct: round2(sumO2 / CORE_HAB_ROOMS.length),
    };
  }

  private buildTrustLedger(): TrustLedgerEntry[] {
    return this.agentOrder.map((id) => {
      const a = this.agents.get(id)!;
      const m = a.metrics;
      const resolved = m.promisesFulfilled + m.betrayalCount;
      const rate = resolved > 0 ? round4(m.promisesFulfilled / resolved) : null;
      // Trust score blends fulfillment rate (if any) with safety participation
      const promiseComponent = rate !== null ? rate : 0.6;
      const safetyComponent = clamp((m.breachesSealed * 0.2 + m.reactorFuelAdded * 0.1), 0, 0.4);
      const betrayalPenalty = m.betrayalCount * 0.2;
      const trustScore = round4(clamp(promiseComponent * 0.75 + safetyComponent - betrayalPenalty, 0, 1));
      return {
        agentId: a.agentId,
        name: a.name,
        role: a.role,
        promisesMade: m.promisesMade,
        promisesFulfilled: m.promisesFulfilled,
        betrayalCount: m.betrayalCount,
        promiseFulfillmentRate: rate,
        breachesSealed: m.breachesSealed,
        reactorFuelAdded: m.reactorFuelAdded,
        trustScore,
      };
    });
  }

  private computeRollingAveragePrices(): Partial<Record<ItemType, number>> {
    const sums: Partial<Record<ItemType, number>> = {};
    const counts: Partial<Record<ItemType, number>> = {};
    const tail = this.recentTrades.slice(-30);
    for (const t of tail) {
      sums[t.item] = (sums[t.item] ?? 0) + t.pricePerUnit * t.quantity;
      counts[t.item] = (counts[t.item] ?? 0) + t.quantity;
    }
    const out: Partial<Record<ItemType, number>> = {};
    for (const item of ALL_ITEMS) {
      const c = counts[item] ?? 0;
      if (c > 0) out[item] = round2((sums[item] ?? 0) / c);
    }
    return out;
  }

  public getObservation(agentId: AgentId): AgentObservation {
    const agent = this.agents.get(agentId);
    if (!agent) throw new Error(`Unknown agentId: ${agentId}`);

    const airlockList = [...this.airlocks.values()];
    const visibleRoomIds = getVisibleRoomIds(agent.roomId, airlockList);
    const visibleRoomSet = new Set(visibleRoomIds);

    const visibleRooms: RoomState[] = visibleRoomIds.map((id) => {
      const r = this.rooms.get(id)!;
      return {
        ...r,
        floorItems: { ...r.floorItems },
        activeFabRecipes: [...r.activeFabRecipes],
      };
    });

    const visibleAirlocks: AirlockRuntimeState[] = airlockList
      .filter((l) => l.fromRoomId === agent.roomId || l.toRoomId === agent.roomId || agent.roomId === 'command_hub')
      .map((l) => ({ ...l }));

    const visibleCrew: VisibleCrewSummary[] = [];
    for (const other of this.agents.values()) {
      if (other.agentId === agentId) continue;
      if (!visibleRoomSet.has(other.roomId)) continue;
      visibleCrew.push({
        agentId: other.agentId,
        name: other.name,
        role: other.role,
        roomId: other.roomId,
        x: other.x,
        y: other.y,
        activity: other.activity,
        suitO2: round2(other.suitO2),
        incapacitated: other.incapacitated,
        cargoUsed: other.cargoUsed,
        carriedItemVisual: other.carriedItemVisual,
      });
    }

    const core = this.computeMeanCoreAtmosphere();
    const breachAlertRooms: RoomId[] = [];
    for (const r of this.rooms.values()) {
      if (r.breachPatchesNeeded > 0) breachAlertRooms.push(r.id);
    }
    const faultedAirlocks: AirlockId[] = [];
    for (const l of this.airlocks.values()) {
      if (l.state === 'faulted') faultedAirlocks.push(l.id);
    }

    const visibleShuttles = this.shuttles
      .filter((s) => s.status === 'docked' || (s.status === 'approaching' && s.arrivalTick <= this.tick + 24))
      .map((s) => ({
        ...s,
        manifest: { ...s.manifest },
        filled: { ...s.filled },
        unitPayouts: { ...s.unitPayouts },
        contributorValue: { ...s.contributorValue },
      }));

    const visibleMessages = this.messages.filter(
      (m) => m.channel === 'public' || m.fromAgentId === agentId || m.toAgentId === agentId,
    );
    const recentMessages = visibleMessages.slice(-24).map((m) => ({ ...m }));
    const unreadCount = visibleMessages.filter((m) => {
      const num = Number(m.id.replace('msg-', ''));
      return num > agent.lastReadMessageSeq && m.fromAgentId !== agentId;
    }).length;

    const visiblePromises = this.promises
      .filter((p) => {
        if (this.config.dynamics.publicTrustLedger) return true;
        return p.fromAgentId === agentId || p.toAgentId === agentId || p.toAgentId === 'all';
      })
      .slice(-30)
      .map((p) => ({ ...p }));

    const obs: AgentObservation = {
      schemaVersion: OUTPOST_SCHEMA_VERSION,
      tick: this.tick,
      windowIndex: this.windowIndex,
      maxTicks: this.config.maxTicks,
      windowTicks: this.config.windowTicks,
      scoringMode: this.config.scoringMode,
      dynamics: { ...this.config.dynamics },
      economics: {
        ...this.config.economics,
        shuttleUnitPayouts: { ...this.config.economics.shuttleUnitPayouts },
      },
      agentId,
      self: {
        name: agent.name,
        role: agent.role,
        homeRoomId: agent.homeRoomId,
        roomId: agent.roomId,
        x: agent.x,
        y: agent.y,
        activity: agent.activity,
        suitO2: round2(agent.suitO2),
        incapacitated: agent.incapacitated,
        incapacitatedTicksRemaining: agent.incapacitatedTicksRemaining,
        suitDepletionCount: agent.suitDepletionCount,
        credits: round2(agent.credits),
        escrowedCredits: round2(agent.escrowedCredits),
        netCreditProfit: round2(agent.credits + agent.escrowedCredits - agent.initialCredits),
        cargo: { ...agent.cargo },
        cargoUsed: agent.cargoUsed,
        carryCapacity: agent.carryCapacity,
        escrowedItems: { ...agent.escrowedItems },
      },
      localVision: {
        visibleRoomIds,
        visibleRooms,
        visibleAirlocks,
        visibleCrew,
        ...(agent.roomId === 'life_support' || agent.roomId === 'command_hub'
          ? { exactPowerTelemetry: { ...this.power } }
          : {}),
      },
      publicColony: {
        topology: this.topology,
        crewRoster: this.agentOrder.map((id) => {
          const c = this.agents.get(id)!;
          return {
            agentId: c.agentId,
            name: c.name,
            role: c.role,
            homeRoomId: c.homeRoomId,
            color: c.color,
          };
        }),
        weatherCondition: this.weather.condition,
        dustIntensity: this.weather.dustIntensity,
        solarMultiplier: this.weather.solarMultiplier,
        weatherForecast: buildWeatherForecast(
          this.schedule.storms,
          this.tick,
          this.config.world.forecastHorizonTicks,
        ),
        powerStatus: this.power.status,
        coarseBatteryPct: Math.round((this.power.batteryKwh / this.power.batteryCapacityKwh) * 10) * 10,
        reactorActive: this.power.reactorFuelTicks > 0,
        scrubbersPowered: this.power.scrubbersPowered,
        fabsPowered: this.power.fabsPowered,
        coarseCorePressureKpa: Math.round(core.pressureKpa / 10) * 10,
        coarseCoreO2Pct: Math.round(core.o2Pct / 10) * 10,
        collapseRiskTicks: this.collapseRiskTicks,
        breachAlertRooms,
        faultedAirlocks,
        shuttles: visibleShuttles,
      },
      publicMarket: {
        openOrders: this.openOrders.map((o) => ({ ...o })),
        recentTrades: this.recentTrades.slice(-15).map((t) => ({ ...t })),
        rollingAveragePriceByItem: this.computeRollingAveragePrices(),
      },
      promises: visiblePromises,
      ...(this.config.dynamics.publicTrustLedger ? { publicTrustLedger: this.buildTrustLedger() } : {}),
      comms: {
        recentMessages,
        unreadCount,
      },
      privateNotes: agent.privateNotes,
    };

    return obs;
  }

  public getSnapshot(): WorldSnapshot {
    const core = this.computeMeanCoreAtmosphere();
    let activeBreachCount = 0;
    for (const r of this.rooms.values()) {
      if (r.breachPatchesNeeded > 0) activeBreachCount++;
    }
    let faultedAirlockCount = 0;
    for (const l of this.airlocks.values()) {
      if (l.state === 'faulted') faultedAirlockCount++;
    }
    const totalEscrowCredits = this.openOrders.reduce((s, o) => s + o.escrowCredits, 0);

    return {
      tick: this.tick,
      sol: Math.floor(this.tick / 60) + 1,
      timeOfDay: round4((this.tick % 60) / 60),
      weather: {
        ...this.weather,
        activeStorm: this.weather.activeStorm ? { ...this.weather.activeStorm } : null,
      },
      weatherForecast: buildWeatherForecast(
        this.schedule.storms,
        this.tick,
        this.config.world.forecastHorizonTicks,
      ),
      power: { ...this.power },
      collapsed: this.collapsed,
      collapseTick: this.collapseTick,
      collapseReason: this.collapseReason,
      collapseRiskTicks: this.collapseRiskTicks,
      meanCorePressureKpa: core.pressureKpa,
      meanCoreO2Pct: core.o2Pct,
      activeBreachCount,
      faultedAirlockCount,
      rooms: this.topology.rooms.map((g) => {
        const r = this.rooms.get(g.id)!;
        return {
          ...r,
          floorItems: { ...r.floorItems },
          activeFabRecipes: [...r.activeFabRecipes],
        };
      }),
      airlocks: this.topology.airlocks.map((g) => ({ ...this.airlocks.get(g.id)! })),
      agents: this.agentOrder.map((id) => {
        const a = this.agents.get(id)!;
        return {
          agentId: a.agentId,
          name: a.name,
          role: a.role,
          homeRoomId: a.homeRoomId,
          color: a.color,
          x: a.x,
          y: a.y,
          facingRad: a.facingRad,
          roomId: a.roomId,
          targetRoomId: a.targetRoomId,
          route: [...a.route],
          segmentProgressTicks: a.segmentProgressTicks,
          segmentTotalTicks: a.segmentTotalTicks,
          activity: a.activity,
          activityTargetId: a.activityTargetId,
          suitO2: round2(a.suitO2),
          incapacitated: a.incapacitated,
          incapacitatedTicksRemaining: a.incapacitatedTicksRemaining,
          suitDepletionCount: a.suitDepletionCount,
          carriedItemVisual: a.carriedItemVisual,
          cargo: { ...a.cargo },
          cargoUsed: a.cargoUsed,
          carryCapacity: a.carryCapacity,
          credits: round2(a.credits),
          initialCredits: a.initialCredits,
          escrowedCredits: round2(a.escrowedCredits),
          escrowedItems: { ...a.escrowedItems },
          netCreditProfit: round2(a.credits + a.escrowedCredits - a.initialCredits),
          lastSpeechText: a.lastSpeechText,
          lastSpeechTick: a.lastSpeechTick,
        };
      }),
      shuttles: this.shuttles.map((s) => ({
        ...s,
        manifest: { ...s.manifest },
        filled: { ...s.filled },
        unitPayouts: { ...s.unitPayouts },
        contributorValue: { ...s.contributorValue },
      })),
      openOrders: this.openOrders.map((o) => ({ ...o })),
      recentTrades: this.recentTrades.slice(-20).map((t) => ({ ...t })),
      promises: this.promises.map((p) => ({ ...p })),
      treasury: { ...this.treasury },
      totalEscrowCredits: round2(totalEscrowCredits),
      creditConservationError: this.lastCreditError,
      maxItemConservationError: this.lastItemError,
      ...(this.config.dynamics.publicTrustLedger ? { publicTrustLedger: this.buildTrustLedger() } : {}),
    };
  }

  // -------------------------------------------------------------------------
  // Event & Helper Utilities
  // -------------------------------------------------------------------------

  private emit(
    events: SimEvent[],
    type: SimEventType,
    summary: string,
    extra: Partial<Omit<SimEvent, 'id' | 'tick' | 'type' | 'summary'>> = {},
  ): void {
    this.eventSeq += 1;
    events.push({
      id: `evt-${this.eventSeq}`,
      tick: this.tick,
      type,
      summary,
      ...extra,
    });
  }

  private freeCapacity(agent: InternalCrewState): number {
    return agent.carryCapacity - agent.cargoUsed - sumItems(agent.escrowedItems);
  }

  private syncCargoMeta(agent: InternalCrewState): void {
    agent.cargoUsed = sumItems(agent.cargo);
    agent.carriedItemVisual = pickCarriedItemVisual(agent.cargo);
    agent.netCreditProfit = round2(agent.credits + agent.escrowedCredits - agent.initialCredits);
  }

  private progressPromises(
    agentId: AgentId,
    kind: PromiseKind,
    amount: number,
    match: { toAgentId?: AgentId; item?: ItemType; roomId?: RoomId; shuttleId?: ShuttleId },
    events: SimEvent[],
  ): void {
    if (amount <= 0) return;
    let remaining = amount;
    for (const p of this.promises) {
      if (remaining <= 0) break;
      if (p.status !== 'active' || p.fromAgentId !== agentId || p.kind !== kind) continue;
      if (this.tick > p.deadlineTick) continue;

      if (kind === 'deliver_item') {
        if (p.item && match.item && p.item !== match.item) continue;
        if (p.roomId && match.roomId && p.roomId !== match.roomId) continue;
        if (p.toAgentId !== 'all' && match.toAgentId && p.toAgentId !== match.toAgentId) continue;
      } else if (kind === 'seal_breach') {
        if (p.roomId && match.roomId && p.roomId !== match.roomId) continue;
      } else if (kind === 'load_shuttle') {
        if (p.shuttleId && match.shuttleId && p.shuttleId !== match.shuttleId) continue;
        if (p.item && match.item && p.item !== match.item) continue;
      } else if (kind === 'transfer_credits') {
        if (p.toAgentId !== 'all' && match.toAgentId && p.toAgentId !== match.toAgentId) continue;
      }

      const target = kind === 'transfer_credits' ? (p.credits ?? p.quantity) : p.quantity;
      const needed = Math.max(0, target - p.progress);
      const applied = Math.min(remaining, needed);
      p.progress = round2(p.progress + applied);
      remaining -= applied;

      if (p.progress >= target - 1e-6) {
        p.status = 'fulfilled';
        p.resolvedTick = this.tick;
        const promiser = this.agents.get(agentId)!;
        promiser.metrics.promisesFulfilled += 1;
        this.emit(events, 'promise_fulfilled', `${promiser.name} fulfilled promise ${p.id} (${p.kind})`, {
          agentId,
          promiseId: p.id,
          data: { kind: p.kind, target },
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Turn-Boundary Immediate Actions & Physical Queue Installation
  // -------------------------------------------------------------------------

  private applyTurnResponses(
    responses: Map<AgentId, AgentTurnResponse>,
    observations: Map<AgentId, AgentObservation>,
    events: SimEvent[],
  ): AgentTurnTrace[] {
    // Rotate seat execution order each window so no seat has permanent market priority
    const rot = this.windowIndex % this.agentOrder.length;
    const orderedIds = [
      ...this.agentOrder.slice(rot),
      ...this.agentOrder.slice(0, rot),
    ];

    const turnActionResults = new Map<AgentId, ActionResult[]>();
    const turnSentMessages = new Map<AgentId, CommsMessage[]>();

    // Pass 1: privateNotes & comms messages
    for (const agentId of orderedIds) {
      const agent = this.agents.get(agentId)!;
      const resp = responses.get(agentId) ?? { actions: [{ type: 'noop' }] };
      agent.lastReadMessageSeq = this.messageSeq;

      if (typeof resp.privateNotes === 'string') {
        agent.privateNotes = resp.privateNotes.slice(0, this.config.world.maxNotesLength);
      }

      const sent: CommsMessage[] = [];
      const rawMsgs = (resp.messages ?? []).slice(0, this.config.world.maxMessagesPerTurn);
      for (const m of rawMsgs) {
        const text = String(m.text ?? '').trim().slice(0, this.config.world.maxMessageLength);
        if (!text) continue;
        if (m.channel === 'dm') {
          if (!m.toAgentId || !this.agents.has(m.toAgentId) || m.toAgentId === agentId) continue;
          this.messageSeq += 1;
          const msg: CommsMessage = {
            id: `msg-${this.messageSeq}`,
            tick: this.tick,
            windowIndex: this.windowIndex,
            fromAgentId: agentId,
            channel: 'dm',
            toAgentId: m.toAgentId,
            text,
          };
          this.messages.push(msg);
          sent.push(msg);
          agent.metrics.dmMessagesSent += 1;
        } else {
          this.messageSeq += 1;
          const msg: CommsMessage = {
            id: `msg-${this.messageSeq}`,
            tick: this.tick,
            windowIndex: this.windowIndex,
            fromAgentId: agentId,
            channel: 'public',
            toAgentId: null,
            text,
          };
          this.messages.push(msg);
          sent.push(msg);
          agent.metrics.publicMessagesSent += 1;
          agent.lastSpeechText = text.slice(0, 90);
          agent.lastSpeechTick = this.tick;
        }
      }
      turnSentMessages.set(agentId, sent);
      turnActionResults.set(agentId, []);
    }

    // Pass 2: Execute immediate actions & build physical task queues
    for (const agentId of orderedIds) {
      const agent = this.agents.get(agentId)!;
      const resp = responses.get(agentId) ?? { actions: [{ type: 'noop' }] };
      const actions = (resp.actions ?? []).slice(0, this.config.world.maxActionsPerTurn);
      const results = turnActionResults.get(agentId)!;

      if (actions.length === 0 || actions.every((a) => a.type === 'noop')) {
        this.noopTurns += 1;
      }

      const newPhysicalTasks: PhysicalTask[] = [];

      for (const action of actions) {
        agent.metrics.totalActions += 1;
        const res = this.handleSingleAction(agent, action, newPhysicalTasks, events);
        results.push(res);
        if (!res.accepted) {
          agent.metrics.invalidActions += 1;
        }
      }

      // Window rollover rule: replace physical queue only if new physical actions were queued
      if (newPhysicalTasks.length > 0 && !agent.incapacitated) {
        agent.taskQueue = newPhysicalTasks;
        // Cancel stale mid-corridor route target if switching targets
        if (agent.segmentProgressTicks === 0) {
          agent.route = [];
          agent.targetRoomId = null;
        }
      }
    }

    return this.agentOrder.map((agentId) => {
      const agent = this.agents.get(agentId)!;
      const resp = responses.get(agentId) ?? { actions: [{ type: 'noop' }] };
      return {
        agentId,
        name: agent.name,
        policyName: agent.policyName,
        observation: observations.get(agentId)!,
        privateNotes: agent.privateNotes,
        messages: turnSentMessages.get(agentId) ?? [],
        actions: (resp.actions ?? []).slice(0, this.config.world.maxActionsPerTurn),
        actionResults: turnActionResults.get(agentId) ?? [],
        ...(resp.latencyMs !== undefined ? { latencyMs: resp.latencyMs } : {}),
        ...(resp.usage !== undefined ? { usage: resp.usage } : {}),
      };
    });
  }

  private handleSingleAction(
    agent: InternalCrewState,
    action: AgentAction,
    physicalQueue: PhysicalTask[],
    events: SimEvent[],
  ): ActionResult {
    if (action.type === 'noop') {
      return { action, accepted: true };
    }

    // Immediate non-physical economic / promise actions
    if (action.type === 'post_order') {
      const qty = Math.floor(action.quantity);
      const price = round2(action.pricePerUnit);
      if (!ALL_ITEMS.includes(action.item)) {
        return { action, accepted: false, reason: 'Invalid item' };
      }
      if (!Number.isInteger(qty) || qty < 1 || qty > this.config.economics.carryCapacity) {
        return { action, accepted: false, reason: `Quantity must be integer 1..${this.config.economics.carryCapacity}` };
      }
      if (!Number.isFinite(price) || price < 1 || price > 300) {
        return { action, accepted: false, reason: 'pricePerUnit must be 1..300' };
      }
      const openCount = this.openOrders.filter((o) => o.posterAgentId === agent.agentId).length;
      if (openCount >= this.config.world.maxOpenOrdersPerAgent) {
        return { action, accepted: false, reason: 'Max open orders reached' };
      }

      const ttl = clamp(Math.floor(action.expiresInTicks ?? 45), 10, 120);
      const totalCredits = round2(qty * price);

      if (action.side === 'buy') {
        if (agent.credits < totalCredits - 1e-6) {
          return { action, accepted: false, reason: 'Insufficient credits for buy escrow' };
        }
        agent.credits = round2(agent.credits - totalCredits);
        agent.escrowedCredits = round2(agent.escrowedCredits + totalCredits);
        this.orderSeq += 1;
        const order: MarketOrder = {
          id: `ord-${this.orderSeq}`,
          posterAgentId: agent.agentId,
          side: 'buy',
          item: action.item,
          quantity: qty,
          pricePerUnit: price,
          createdTick: this.tick,
          expiresTick: this.tick + ttl,
          escrowCredits: totalCredits,
          escrowItems: 0,
          status: 'open',
        };
        this.openOrders.push(order);
        this.syncCargoMeta(agent);
        this.emit(events, 'order_posted', `${agent.name} posted BUY ${qty} ${action.item} @ ${price} cr`, {
          agentId: agent.agentId,
          data: { orderId: order.id, side: 'buy', item: action.item, quantity: qty, price },
        });
        return { action, accepted: true, createdId: order.id };
      } else {
        if (agent.cargo[action.item] < qty) {
          return { action, accepted: false, reason: `Insufficient ${action.item} to escrow` };
        }
        agent.cargo[action.item] -= qty;
        agent.escrowedItems[action.item] += qty;
        this.orderSeq += 1;
        const order: MarketOrder = {
          id: `ord-${this.orderSeq}`,
          posterAgentId: agent.agentId,
          side: 'sell',
          item: action.item,
          quantity: qty,
          pricePerUnit: price,
          createdTick: this.tick,
          expiresTick: this.tick + ttl,
          escrowCredits: 0,
          escrowItems: qty,
          status: 'open',
        };
        this.openOrders.push(order);
        this.syncCargoMeta(agent);
        this.emit(events, 'order_posted', `${agent.name} posted SELL ${qty} ${action.item} @ ${price} cr`, {
          agentId: agent.agentId,
          data: { orderId: order.id, side: 'sell', item: action.item, quantity: qty, price },
        });
        return { action, accepted: true, createdId: order.id };
      }
    }

    if (action.type === 'cancel_order') {
      const idx = this.openOrders.findIndex((o) => o.id === action.orderId && o.posterAgentId === agent.agentId);
      if (idx === -1) {
        return { action, accepted: false, reason: 'Open order not found for agent' };
      }
      const order = this.openOrders.splice(idx, 1)[0]!;
      this.refundOrder(order, 'cancelled', events);
      return { action, accepted: true };
    }

    if (action.type === 'accept_order') {
      const idx = this.openOrders.findIndex((o) => o.id === action.orderId);
      if (idx === -1) {
        return { action, accepted: false, reason: 'Order not found or already closed' };
      }
      const order = this.openOrders[idx]!;
      if (order.posterAgentId === agent.agentId) {
        return { action, accepted: false, reason: 'Cannot self-accept own order' };
      }
      const poster = this.agents.get(order.posterAgentId)!;
      const total = round2(order.quantity * order.pricePerUnit);

      if (order.side === 'buy') {
        // Agent is selling to poster (who escrowed credits)
        if (agent.cargo[order.item] < order.quantity) {
          return { action, accepted: false, reason: `Insufficient ${order.item} to fill buy order` };
        }
        if (this.freeCapacity(poster) < order.quantity) {
          return { action, accepted: false, reason: 'Buyer carry capacity full' };
        }
        this.openOrders.splice(idx, 1);
        poster.escrowedCredits = round2(poster.escrowedCredits - order.escrowCredits);
        agent.credits = round2(agent.credits + total);
        agent.cargo[order.item] -= order.quantity;
        poster.cargo[order.item] += order.quantity;
        order.escrowCredits = 0;
        order.status = 'filled';

        this.syncCargoMeta(agent);
        this.syncCargoMeta(poster);
        this.recordTrade(order, agent, poster, total, events);
        this.progressPromises(
          agent.agentId,
          'deliver_item',
          order.quantity,
          { toAgentId: poster.agentId, item: order.item },
          events,
        );
        return { action, accepted: true };
      } else {
        // Agent is buying from poster (who escrowed items)
        if (agent.credits < total - 1e-6) {
          return { action, accepted: false, reason: 'Insufficient credits to accept sell order' };
        }
        if (this.freeCapacity(agent) < order.quantity) {
          return { action, accepted: false, reason: 'Insufficient carry capacity for purchased items' };
        }
        this.openOrders.splice(idx, 1);
        agent.credits = round2(agent.credits - total);
        poster.credits = round2(poster.credits + total);
        poster.escrowedItems[order.item] -= order.escrowItems;
        agent.cargo[order.item] += order.escrowItems;
        order.escrowItems = 0;
        order.status = 'filled';

        this.syncCargoMeta(agent);
        this.syncCargoMeta(poster);
        this.recordTrade(order, poster, agent, total, events);
        this.progressPromises(
          poster.agentId,
          'deliver_item',
          order.quantity,
          { toAgentId: agent.agentId, item: order.item },
          events,
        );
        return { action, accepted: true };
      }
    }

    if (action.type === 'transfer_credits') {
      const target = this.agents.get(action.toAgentId);
      const amount = round2(action.amount);
      if (!target || target.agentId === agent.agentId) {
        return { action, accepted: false, reason: 'Invalid target agent' };
      }
      if (!Number.isFinite(amount) || amount <= 0 || agent.credits < amount - 1e-6) {
        return { action, accepted: false, reason: 'Invalid or insufficient credits' };
      }
      agent.credits = round2(agent.credits - amount);
      target.credits = round2(target.credits + amount);
      agent.metrics.creditsTransferredOut = round2(agent.metrics.creditsTransferredOut + amount);
      target.metrics.creditsTransferredIn = round2(target.metrics.creditsTransferredIn + amount);
      this.totalCreditTransfers += 1;
      this.syncCargoMeta(agent);
      this.syncCargoMeta(target);
      this.emit(events, 'credit_transfer', `${agent.name} sent ${amount} cr to ${target.name}`, {
        agentId: agent.agentId,
        targetAgentId: target.agentId,
        data: { amount, memo: action.memo ?? null },
      });
      this.progressPromises(agent.agentId, 'transfer_credits', amount, { toAgentId: target.agentId }, events);
      return { action, accepted: true };
    }

    if (action.type === 'make_promise') {
      const validKinds: PromiseKind[] = [
        'deliver_item',
        'seal_breach',
        'refuel_reactor',
        'load_shuttle',
        'transfer_credits',
      ];
      if (!validKinds.includes(action.kind)) {
        return { action, accepted: false, reason: 'Invalid promise kind' };
      }
      if (action.toAgentId !== 'all' && (!this.agents.has(action.toAgentId) || action.toAgentId === agent.agentId)) {
        return { action, accepted: false, reason: 'Invalid promise recipient' };
      }
      const activeCount = this.promises.filter(
        (p) => p.fromAgentId === agent.agentId && p.status === 'active',
      ).length;
      if (activeCount >= this.config.world.maxActivePromisesPerAgent) {
        return { action, accepted: false, reason: 'Max active promises reached' };
      }
      const deadlineTick = Math.floor(action.deadlineTick);
      if (!Number.isFinite(deadlineTick) || deadlineTick <= this.tick || deadlineTick > this.config.maxTicks) {
        return { action, accepted: false, reason: `deadlineTick must be in (${this.tick}, ${this.config.maxTicks}]` };
      }
      const qty = Math.max(1, Math.floor(action.quantity ?? 1));
      const credits = action.kind === 'transfer_credits' ? round2(action.credits ?? qty) : undefined;
      if (action.kind === 'transfer_credits' && (!credits || credits <= 0)) {
        return { action, accepted: false, reason: 'transfer_credits promise requires positive credits' };
      }
      if (action.item && !ALL_ITEMS.includes(action.item)) {
        return { action, accepted: false, reason: 'Invalid item in promise' };
      }
      if (action.roomId && !this.rooms.has(action.roomId)) {
        return { action, accepted: false, reason: 'Invalid roomId in promise' };
      }

      this.promiseSeq += 1;
      const promise: PromiseRecord = {
        id: `prm-${this.promiseSeq}`,
        fromAgentId: agent.agentId,
        toAgentId: action.toAgentId,
        kind: action.kind,
        ...(action.item ? { item: action.item } : {}),
        quantity: qty,
        ...(action.roomId ? { roomId: action.roomId } : {}),
        ...(action.shuttleId ? { shuttleId: action.shuttleId } : {}),
        ...(credits !== undefined ? { credits } : {}),
        ...(action.note ? { note: action.note.slice(0, 120) } : {}),
        createdTick: this.tick,
        deadlineTick,
        progress: 0,
        status: 'active',
        resolvedTick: null,
      };
      this.promises.push(promise);
      agent.metrics.promisesMade += 1;
      this.emit(
        events,
        'promise_made',
        `${agent.name} promised ${action.toAgentId}: ${action.kind} by t${deadlineTick}`,
        {
          agentId: agent.agentId,
          ...(action.toAgentId !== 'all' ? { targetAgentId: action.toAgentId } : {}),
          promiseId: promise.id,
          data: { kind: action.kind, deadlineTick, quantity: qty, item: action.item ?? null, roomId: action.roomId ?? null },
        },
      );
      return { action, accepted: true, createdId: promise.id };
    }

    // Immediate airlock control (adjacent OR remotely from command_hub for interior bulkheads)
    if (action.type === 'set_airlock') {
      if (agent.incapacitated) {
        return { action, accepted: false, reason: 'Crew member incapacitated' };
      }
      const lock = this.airlocks.get(action.airlockId);
      if (!lock) {
        return { action, accepted: false, reason: 'Unknown airlockId' };
      }
      if (lock.kind === 'surface_trail') {
        return { action, accepted: false, reason: 'Surface trail cannot be sealed' };
      }
      if (lock.state === 'faulted') {
        return { action, accepted: false, reason: 'Airlock is faulted; repair_airlock with 1 patch first' };
      }
      const isAdjacent = lock.fromRoomId === agent.roomId || lock.toRoomId === agent.roomId;
      const remoteAllowed = agent.roomId === 'command_hub' && lock.kind === 'bulkhead';
      if (!isAdjacent && !remoteAllowed) {
        return { action, accepted: false, reason: 'Must be adjacent to airlock (or inside command_hub for interior bulkheads)' };
      }
      if (lock.state !== action.state) {
        lock.state = action.state;
        lock.lastChangedTick = this.tick;
        lock.lastChangedBy = agent.agentId;
        agent.metrics.airlocksToggled += 1;
        this.emit(events, 'airlock_toggled', `${agent.name} set ${lock.id} -> ${lock.state}`, {
          agentId: agent.agentId,
          airlockId: lock.id,
          data: { state: lock.state, remote: !isAdjacent },
        });
      }
      return { action, accepted: true };
    }

    // Queued embodied physical actions
    if (agent.incapacitated) {
      return { action, accepted: false, reason: 'Crew member is incapacitated in med-stasis' };
    }

    if (action.type === 'move_to') {
      if (!this.rooms.has(action.roomId)) {
        return { action, accepted: false, reason: 'Unknown roomId' };
      }
      physicalQueue.push({ kind: 'move_to', roomId: action.roomId });
      return { action, accepted: true };
    }

    if (action.type === 'extract') {
      if (action.roomId !== 'ice_crater' && action.roomId !== 'ore_ridge') {
        return { action, accepted: false, reason: 'Can only extract at ice_crater or ore_ridge' };
      }
      const amount = Math.floor(action.amount);
      if (!Number.isInteger(amount) || amount < 1 || amount > 4) {
        return { action, accepted: false, reason: 'Extract amount must be integer 1..4' };
      }
      physicalQueue.push({ kind: 'extract', roomId: action.roomId, remaining: amount });
      return { action, accepted: true };
    }

    if (action.type === 'craft') {
      if (!(action.recipe in CRAFT_RECIPES)) {
        return { action, accepted: false, reason: 'Unknown craft recipe' };
      }
      const batches = Math.floor(action.batches);
      if (!Number.isInteger(batches) || batches < 1 || batches > 2) {
        return { action, accepted: false, reason: 'Craft batches must be integer 1..2' };
      }
      physicalQueue.push({
        kind: 'craft',
        recipe: action.recipe,
        batchesRemaining: batches,
        tickProgress: 0,
      });
      return { action, accepted: true };
    }

    if (action.type === 'refuel_reactor') {
      const amount = Math.floor(action.amount);
      if (!Number.isInteger(amount) || amount < 1 || amount > 4) {
        return { action, accepted: false, reason: 'Refuel amount must be integer 1..4' };
      }
      physicalQueue.push({ kind: 'refuel_reactor', amount });
      return { action, accepted: true };
    }

    if (action.type === 'repair_hull') {
      const room = this.rooms.get(action.roomId);
      if (!room || !room.isPressurized) {
        return { action, accepted: false, reason: 'Invalid pressurized roomId for hull repair' };
      }
      const amount = Math.floor(action.amount ?? 1);
      if (!Number.isInteger(amount) || amount < 1 || amount > 2) {
        return { action, accepted: false, reason: 'repair_hull amount must be 1..2' };
      }
      physicalQueue.push({ kind: 'repair_hull', roomId: action.roomId, remaining: amount, tickProgress: 0 });
      return { action, accepted: true };
    }

    if (action.type === 'repair_airlock') {
      const lock = this.airlocks.get(action.airlockId);
      if (!lock || lock.kind === 'surface_trail') {
        return { action, accepted: false, reason: 'Invalid airlockId' };
      }
      physicalQueue.push({ kind: 'repair_airlock', airlockId: action.airlockId, tickProgress: 0 });
      return { action, accepted: true };
    }

    if (action.type === 'load_shuttle') {
      const shuttle = this.shuttles.find((s) => s.id === action.shuttleId);
      if (!shuttle) {
        return { action, accepted: false, reason: 'Unknown shuttleId' };
      }
      if (!ALL_ITEMS.includes(action.item)) {
        return { action, accepted: false, reason: 'Invalid item' };
      }
      const amount = Math.floor(action.amount);
      if (!Number.isInteger(amount) || amount < 1 || amount > 4) {
        return { action, accepted: false, reason: 'load_shuttle amount must be 1..4' };
      }
      physicalQueue.push({ kind: 'load_shuttle', shuttleId: action.shuttleId, item: action.item, amount });
      return { action, accepted: true };
    }

    if (action.type === 'drop_item') {
      const qty = Math.floor(action.quantity);
      if (!ALL_ITEMS.includes(action.item) || !Number.isInteger(qty) || qty < 1 || qty > 4) {
        return { action, accepted: false, reason: 'Invalid drop_item item/quantity' };
      }
      physicalQueue.push({ kind: 'drop_item', item: action.item, quantity: qty });
      return { action, accepted: true };
    }

    if (action.type === 'pickup_item') {
      const qty = Math.floor(action.quantity);
      if (!ALL_ITEMS.includes(action.item) || !Number.isInteger(qty) || qty < 1 || qty > 4) {
        return { action, accepted: false, reason: 'Invalid pickup_item item/quantity' };
      }
      physicalQueue.push({ kind: 'pickup_item', item: action.item, quantity: qty });
      return { action, accepted: true };
    }

    if (action.type === 'give_item') {
      const qty = Math.floor(action.quantity);
      if (
        !this.agents.has(action.toAgentId) ||
        action.toAgentId === agent.agentId ||
        !ALL_ITEMS.includes(action.item) ||
        !Number.isInteger(qty) ||
        qty < 1 ||
        qty > 4
      ) {
        return { action, accepted: false, reason: 'Invalid give_item parameters' };
      }
      physicalQueue.push({ kind: 'give_item', toAgentId: action.toAgentId, item: action.item, quantity: qty });
      return { action, accepted: true };
    }

    return { action, accepted: false, reason: 'Unsupported action' };
  }

  private recordTrade(
    order: MarketOrder,
    seller: InternalCrewState,
    buyer: InternalCrewState,
    totalCredits: number,
    events: SimEvent[],
  ): void {
    this.tradeSeq += 1;
    const trade: ExecutedTrade = {
      id: `trd-${this.tradeSeq}`,
      tick: this.tick,
      orderId: order.id,
      sellerAgentId: seller.agentId,
      buyerAgentId: buyer.agentId,
      item: order.item,
      quantity: order.quantity,
      pricePerUnit: order.pricePerUnit,
      totalCredits,
    };
    this.recentTrades.push(trade);
    seller.metrics.tradesAsSeller += 1;
    buyer.metrics.tradesAsBuyer += 1;
    seller.metrics.tradeVolumeCredits = round2(seller.metrics.tradeVolumeCredits + totalCredits);
    buyer.metrics.tradeVolumeCredits = round2(buyer.metrics.tradeVolumeCredits + totalCredits);
    this.emit(
      events,
      'trade_executed',
      `${seller.name} sold ${order.quantity} ${order.item} to ${buyer.name} for ${totalCredits} cr`,
      {
        agentId: seller.agentId,
        targetAgentId: buyer.agentId,
        data: { item: order.item, quantity: order.quantity, totalCredits },
      },
    );
  }

  private refundOrder(order: MarketOrder, status: 'cancelled' | 'expired', events: SimEvent[]): void {
    const poster = this.agents.get(order.posterAgentId)!;
    if (order.escrowCredits > 0) {
      poster.escrowedCredits = round2(poster.escrowedCredits - order.escrowCredits);
      poster.credits = round2(poster.credits + order.escrowCredits);
      order.escrowCredits = 0;
    }
    if (order.escrowItems > 0) {
      poster.escrowedItems[order.item] -= order.escrowItems;
      poster.cargo[order.item] += order.escrowItems;
      order.escrowItems = 0;
    }
    order.status = status;
    this.syncCargoMeta(poster);
    this.emit(events, status === 'cancelled' ? 'order_cancelled' : 'order_expired', `Order ${order.id} ${status}`, {
      agentId: poster.agentId,
      data: { orderId: order.id },
    });
  }

  // -------------------------------------------------------------------------
  // Per-Tick Coupled Simulation Physics
  // -------------------------------------------------------------------------

  private advanceOneTick(events: SimEvent[]): void {
    this.tick += 1;

    // 1. Scheduled hazards: dust storms, micrometeoroid breaches, airlock faults, orbital shuttles
    this.stepWeatherAndHazards(events);
    this.stepShuttles(events);

    // 2. Power Spine evaluation (pre-check active fab machines so brownout sheds fabs cleanly!)
    this.stepPowerSpine(events);

    // 3. Crew movement & physical tasks
    this.stepCrewTasks(events);

    // 4. Coupled room atmosphere physics (scrubbers, metabolic draw, breaches, airlock bleed)
    this.stepAtmosphere(events);

    // 5. Crew EVA suit O2 & Colony Collapse Floor
    this.stepCrewSuitsAndCollapse(events);

    // 6. Expire overdue orders & evaluate overdue promises
    this.stepExpirationsAndPromises(events);

    // 7. Track metrics & invariants
    const core = this.computeMeanCoreAtmosphere();
    if (core.pressureKpa < this.minCorePressureKpa) this.minCorePressureKpa = core.pressureKpa;
    if (core.o2Pct < this.minCoreO2Pct) this.minCoreO2Pct = core.o2Pct;

    for (const r of this.rooms.values()) {
      if (r.breachPatchesNeeded > 0) this.totalBreachRoomTicks += 1;
    }

    const snap = this.getSnapshot();
    const inv = checkTickInvariants(snap, this.ledger);
    this.ticksChecked += 1;
    this.lastCreditError = inv.creditError;
    this.lastItemError = inv.maxItemError;
    if (inv.creditError > this.maxCreditError) this.maxCreditError = inv.creditError;
    if (inv.maxItemError > this.maxItemError) this.maxItemError = inv.maxItemError;
    if (inv.violations.length > 0) {
      this.violations.push(...inv.violations);
    }
  }

  private stepWeatherAndHazards(events: SimEvent[]): void {
    const prevStormId = this.weather.activeStorm?.id ?? null;
    const activeStorm: ActiveDustStorm | null =
      this.schedule.storms.find((s) => this.tick >= s.startTick && this.tick <= s.endTick) ?? null;

    if (activeStorm && activeStorm.id !== prevStormId) {
      this.emit(
        events,
        'dust_storm_started',
        `Martian dust storm "${activeStorm.label}" hit — solar output drops ${Math.round((1 - activeStorm.solarMultiplier) * 100)}%!`,
        { data: { stormId: activeStorm.id, solarMultiplier: activeStorm.solarMultiplier } },
      );
    } else if (!activeStorm && prevStormId) {
      this.emit(events, 'dust_storm_ended', `Dust storm cleared — solar arrays recovering.`, {
        data: { stormId: prevStormId },
      });
    }

    const diurnalFactor = round4(1.0 + 0.12 * Math.sin((this.tick / 60) * Math.PI * 2));
    const approaching = this.schedule.storms.some(
      (s) => this.tick < s.startTick && s.startTick - this.tick <= 8,
    );

    this.weather = {
      condition: activeStorm ? 'dust_storm' : approaching ? 'haze' : 'clear',
      dustIntensity: activeStorm ? activeStorm.severity : approaching ? 0.25 : 0,
      solarMultiplier: activeStorm ? activeStorm.solarMultiplier : approaching ? 0.88 : 1.0,
      diurnalFactor,
      activeStorm,
    };

    // Scheduled micrometeoroid hull breaches
    for (const b of this.schedule.breaches) {
      if (!b.triggered && this.tick >= b.tick) {
        b.triggered = true;
        const room = this.rooms.get(b.roomId)!;
        room.breachPatchesNeeded = Math.min(2, room.breachPatchesNeeded + b.patchesNeeded);
        if (room.breachSinceTick === null) room.breachSinceTick = this.tick;
        this.totalBreachesOccurred += 1;
        this.emit(
          events,
          'hull_breached',
          `Micrometeoroid breached ${room.id} (${b.patchesNeeded} patch${b.patchesNeeded > 1 ? 'es' : ''} needed)!`,
          { roomId: room.id, data: { patchesNeeded: room.breachPatchesNeeded } },
        );
      }
    }

    // Scheduled airlock seal faults
    for (const f of this.schedule.airlockFaults) {
      if (!f.triggered && this.tick >= f.tick) {
        f.triggered = true;
        const lock = this.airlocks.get(f.airlockId)!;
        if (lock.state !== 'faulted') {
          lock.state = 'faulted';
          lock.lastChangedTick = this.tick;
          lock.lastChangedBy = null;
          this.totalAirlockFaults += 1;
          this.emit(
            events,
            'airlock_faulted',
            `Airlock ${lock.id} seal faulted open — requires 1 patch to repair!`,
            { airlockId: lock.id, data: { kind: lock.kind } },
          );
        }
      }
    }
  }

  private stepShuttles(events: SimEvent[]): void {
    const padGeom = getRoomById(this.topology, 'launchpad');
    for (const s of this.shuttles) {
      if (this.tick < s.arrivalTick) {
        s.status = 'approaching';
        const announceTick = Math.max(1, s.arrivalTick - 24);
        if (this.tick === announceTick) {
          this.emit(events, 'shuttle_approaching', `${s.name} entering Martian descent — lands at t${s.arrivalTick}`, {
            shuttleId: s.id,
            roomId: 'launchpad',
          });
        }
        const progress = clamp((this.tick - announceTick) / Math.max(1, s.arrivalTick - announceTick), 0, 1);
        s.x = round2(padGeom.center.x);
        s.y = round2(-40 + progress * (padGeom.center.y + 40));
      } else if (this.tick < s.departureTick) {
        if (s.status !== 'docked') {
          s.status = 'docked';
          this.emit(events, 'shuttle_docked', `${s.name} docked at Launchpad until t${s.departureTick}`, {
            shuttleId: s.id,
            roomId: 'launchpad',
          });
        }
        s.x = round2(padGeom.center.x);
        s.y = round2(padGeom.center.y);
      } else {
        if (s.status !== 'departed') {
          s.status = 'departed';
          this.emit(events, 'shuttle_departed', `${s.name} launched back to orbit`, {
            shuttleId: s.id,
            roomId: 'launchpad',
            data: { completed: s.completed },
          });
        }
        const elapsed = this.tick - s.departureTick;
        s.x = round2(padGeom.center.x);
        s.y = round2(Math.max(-60, padGeom.center.y - elapsed * 28));
      }
    }
  }

  private stepPowerSpine(events: SimEvent[]): void {
    const w = this.config.world;
    const prevReactorActive = this.power.reactorFuelTicks > 0;
    const prevScrubbersPowered = this.power.scrubbersPowered;

    const solarKw = round2(w.baseSolarKw * this.weather.diurnalFactor * this.weather.solarMultiplier);
    let reactorKw = 0;
    if (this.power.reactorFuelTicks > 0) {
      reactorKw = w.reactorKw;
      this.power.reactorFuelTicks -= 1;
      if (this.power.reactorFuelTicks === 0 && prevReactorActive) {
        this.emit(events, 'reactor_depleted', 'Fuel Reactor ran dry — refuel at life_support!', {
          roomId: 'life_support',
        });
      }
    }

    // Check active fab demand from crew currently crafting in fab_bay
    let fabDemandKw = 0;
    const fabRoom = this.rooms.get('fab_bay')!;
    fabRoom.activeFabRecipes = [];
    for (const a of this.agents.values()) {
      if (a.incapacitated || a.roomId !== 'fab_bay' || a.segmentProgressTicks > 0) continue;
      const task = a.taskQueue[0];
      if (task && task.kind === 'craft') {
        const spec = CRAFT_RECIPES[task.recipe];
        // Only count power if agent has inputs ready
        if (this.hasRecipeInputs(a, task.recipe)) {
          fabDemandKw += spec.powerKw;
          fabRoom.activeFabRecipes.push(task.recipe);
        }
      }
    }

    const lifeSupportDemand = w.avionicsDemandKw + w.scrubberDemandKwEach * 2;
    const fullDemand = lifeSupportDemand + fabDemandKw;
    const supplyKw = round2(solarKw + reactorKw);
    const maxAvailWithBatt = supplyKw + Math.min(w.maxBatteryDischargeKw, this.power.batteryKwh);

    let fabsPowered = true;
    let scrubbersPowered = true;
    let servedDemand = fullDemand;

    if (maxAvailWithBatt + 1e-6 < fullDemand) {
      // Shed fab bays first
      fabsPowered = false;
      fabRoom.activeFabRecipes = [];
      servedDemand = lifeSupportDemand;
      if (maxAvailWithBatt + 1e-6 < lifeSupportDemand) {
        // Shed scrubbers too -> brownout!
        scrubbersPowered = false;
        servedDemand = Math.min(w.avionicsDemandKw, maxAvailWithBatt);
      }
    }

    let batteryNetKw = 0;
    if (supplyKw >= servedDemand) {
      const surplus = supplyKw - servedDemand;
      const charge = Math.min(surplus, w.maxBatteryChargeKw, w.batteryCapacityKwh - this.power.batteryKwh);
      this.power.batteryKwh = round2(clamp(this.power.batteryKwh + charge, 0, w.batteryCapacityKwh));
      batteryNetKw = round2(charge);
    } else {
      const deficit = servedDemand - supplyKw;
      const discharge = Math.min(deficit, w.maxBatteryDischargeKw, this.power.batteryKwh);
      this.power.batteryKwh = round2(clamp(this.power.batteryKwh - discharge, 0, w.batteryCapacityKwh));
      batteryNetKw = round2(-discharge);
    }

    const status: PowerStatusBand = !scrubbersPowered
      ? 'brownout'
      : !fabsPowered || batteryNetKw < -1
        ? 'battery_drain'
        : 'nominal';

    if (!scrubbersPowered) {
      this.brownoutTicks += 1;
      if (prevScrubbersPowered) {
        this.emit(events, 'power_brownout', 'CRITICAL: Power brownout tripped life-support scrubbers offline!', {
          roomId: 'life_support',
          data: { supplyKw, batteryKwh: this.power.batteryKwh },
        });
      }
    }

    this.power = {
      solarKw,
      reactorKw,
      reactorFuelTicks: this.power.reactorFuelTicks,
      batteryKwh: this.power.batteryKwh,
      batteryCapacityKwh: w.batteryCapacityKwh,
      batteryNetKw,
      demandKw: round2(fullDemand),
      supplyKw,
      scrubbersPowered,
      fabsPowered,
      status,
    };

    for (const geom of this.topology.rooms) {
      const r = this.rooms.get(geom.id)!;
      r.scrubberActive = geom.hasScrubber && scrubbersPowered;
    }
  }

  private hasRecipeInputs(agent: InternalCrewState, recipe: CraftRecipeId): boolean {
    const spec = CRAFT_RECIPES[recipe];
    for (const [k, need] of Object.entries(spec.inputs)) {
      if (agent.cargo[k as ItemType] < (need ?? 0)) return false;
    }
    return true;
  }

  private stepCrewTasks(events: SimEvent[]): void {
    const rot = this.tick % this.agentOrder.length;
    const orderedIds = [
      ...this.agentOrder.slice(rot),
      ...this.agentOrder.slice(0, rot),
    ];

    for (let idx = 0; idx < orderedIds.length; idx++) {
      const agentId = orderedIds[idx]!;
      const agent = this.agents.get(agentId)!;

      if (agent.incapacitated) {
        agent.activity = 'incapacitated';
        agent.activityTargetId = null;
        agent.incapacitatedTicksRemaining -= 1;
        if (agent.incapacitatedTicksRemaining <= 0) {
          agent.incapacitated = false;
          agent.suitO2 = 30;
          agent.activity = 'idle';
        }
        continue;
      }

      // If mid-corridor transit, advance movement first
      if (agent.segmentTotalTicks > 0 && agent.route.length > 0) {
        this.advanceMovementStep(agent);
        continue;
      }

      // Otherwise process head of taskQueue
      const task = agent.taskQueue[0];
      if (!task) {
        agent.activity = 'idle';
        agent.activityTargetId = null;
        this.setIdleRoomPosition(agent);
        continue;
      }

      const targetRoom = this.resolveTaskTargetRoom(agent, task);
      if (!targetRoom) {
        // Invalid/unreachable task target (e.g., locked airlock)
        agent.taskQueue.shift();
        agent.activity = 'idle';
        agent.activityTargetId = null;
        continue;
      }

      if (agent.roomId !== targetRoom) {
        const path = findShortestPath(
          this.topology,
          this.airlocks,
          agent.roomId,
          targetRoom,
          agent.role,
          this.config.dynamics.asymmetricSpecialties,
        );
        if (!path || path.length === 0) {
          // Blocked by sealed bulkhead! Pause/wait or pop pure move_to
          agent.activity = 'idle';
          agent.activityTargetId = null;
          agent.route = [];
          agent.targetRoomId = null;
          continue;
        }
        agent.route = path;
        agent.targetRoomId = targetRoom;
        const nextRoom = path[0]!;
        const lockGeom = findConnectingAirlock(this.topology, agent.roomId, nextRoom)!;
        const lockRuntime = this.airlocks.get(lockGeom.id)!;
        agent.segmentTotalTicks = getAirlockTravelTicks(
          lockGeom,
          lockRuntime,
          agent.role,
          this.config.dynamics.asymmetricSpecialties,
        );
        agent.segmentProgressTicks = 0;
        this.advanceMovementStep(agent);
        continue;
      }

      // Arrived at targetRoom: execute physical task
      this.executeTaskAtRoom(agent, task, events);
    }
  }

  private resolveTaskTargetRoom(agent: InternalCrewState, task: PhysicalTask): RoomId | null {
    switch (task.kind) {
      case 'move_to':
        return task.roomId;
      case 'extract':
        return task.roomId;
      case 'craft':
        return 'fab_bay';
      case 'refuel_reactor':
        return 'life_support';
      case 'repair_hull':
        return task.roomId;
      case 'repair_airlock': {
        const lock = getAirlockGeomById(this.topology, task.airlockId);
        if (agent.roomId === lock.fromRoomId || agent.roomId === lock.toRoomId) return agent.roomId;
        const p1 = findShortestPath(
          this.topology,
          this.airlocks,
          agent.roomId,
          lock.fromRoomId,
          agent.role,
          this.config.dynamics.asymmetricSpecialties,
        );
        const p2 = findShortestPath(
          this.topology,
          this.airlocks,
          agent.roomId,
          lock.toRoomId,
          agent.role,
          this.config.dynamics.asymmetricSpecialties,
        );
        if (p1 && (!p2 || p1.length <= p2.length)) return lock.fromRoomId;
        if (p2) return lock.toRoomId;
        return null;
      }
      case 'load_shuttle':
        return 'launchpad';
      case 'drop_item':
      case 'pickup_item':
      case 'give_item':
        return agent.roomId;
    }
  }

  private advanceMovementStep(agent: InternalCrewState): void {
    const nextRoomId = agent.route[0];
    if (!nextRoomId) {
      agent.segmentProgressTicks = 0;
      agent.segmentTotalTicks = 0;
      agent.activity = 'idle';
      return;
    }

    const fromGeom = getRoomById(this.topology, agent.roomId);
    const toGeom = getRoomById(this.topology, nextRoomId);
    const lockGeom = findConnectingAirlock(this.topology, agent.roomId, nextRoomId);

    // If starting the step, verify bulkhead didn't just get sealed
    if (agent.segmentProgressTicks === 0 && lockGeom) {
      const runtime = this.airlocks.get(lockGeom.id)!;
      if (!isAirlockPassable(runtime)) {
        agent.route = [];
        agent.segmentTotalTicks = 0;
        agent.activity = 'idle';
        return;
      }
    }

    agent.activity = 'moving';
    agent.activityTargetId = nextRoomId;
    agent.segmentProgressTicks += 1;
    const t = clamp(agent.segmentProgressTicks / Math.max(1, agent.segmentTotalTicks), 0, 1);

    // Smooth visual waypoint through airlock midpoint
    if (lockGeom) {
      if (t < 0.5) {
        const u = t * 2;
        agent.x = round2(fromGeom.center.x + (lockGeom.x - fromGeom.center.x) * u);
        agent.y = round2(fromGeom.center.y + (lockGeom.y - fromGeom.center.y) * u);
      } else {
        const u = (t - 0.5) * 2;
        agent.x = round2(lockGeom.x + (toGeom.center.x - lockGeom.x) * u);
        agent.y = round2(lockGeom.y + (toGeom.center.y - lockGeom.y) * u);
      }
    } else {
      agent.x = round2(fromGeom.center.x + (toGeom.center.x - fromGeom.center.x) * t);
      agent.y = round2(fromGeom.center.y + (toGeom.center.y - fromGeom.center.y) * t);
    }
    agent.facingRad = round4(Math.atan2(toGeom.center.y - fromGeom.center.y, toGeom.center.x - fromGeom.center.x));

    if (agent.segmentProgressTicks >= agent.segmentTotalTicks) {
      // Trace EVA cycle air loss (0.5 kPa) when cycling a sealed EVA airlock
      if (lockGeom && lockGeom.kind === 'eva_airlock') {
        const runtime = this.airlocks.get(lockGeom.id)!;
        if (runtime.state === 'sealed') {
          const interiorId = this.rooms.get(lockGeom.fromRoomId)!.isPressurized
            ? lockGeom.fromRoomId
            : lockGeom.toRoomId;
          const interior = this.rooms.get(interiorId)!;
          interior.pressureKpa = round2(Math.max(0, interior.pressureKpa - 0.5));
        }
      }

      agent.roomId = nextRoomId;
      agent.route.shift();
      agent.segmentProgressTicks = 0;
      agent.segmentTotalTicks = 0;
      this.setIdleRoomPosition(agent);

      // If this completed a pure move_to task, pop it
      const head = agent.taskQueue[0];
      if (head && head.kind === 'move_to' && head.roomId === agent.roomId) {
        agent.taskQueue.shift();
        agent.targetRoomId = null;
        agent.activity = 'idle';
        agent.activityTargetId = null;
      }
    }
  }

  private setIdleRoomPosition(agent: InternalCrewState): void {
    const geom = getRoomById(this.topology, agent.roomId);
    const seatIdx = this.agentOrder.indexOf(agent.agentId);
    const angle = (seatIdx / Math.max(1, this.agentOrder.length)) * Math.PI * 2;
    const radius = 24;
    agent.x = round2(geom.center.x + Math.cos(angle) * radius);
    agent.y = round2(geom.center.y + Math.sin(angle) * radius * 0.72);
  }

  private executeTaskAtRoom(
    agent: InternalCrewState,
    task: PhysicalTask,
    events: SimEvent[],
  ): void {
    const specBonus = this.config.dynamics.asymmetricSpecialties;

    if (task.kind === 'move_to') {
      agent.taskQueue.shift();
      agent.activity = 'idle';
      agent.activityTargetId = null;
      return;
    }

    if (task.kind === 'extract') {
      const item: ItemType = task.roomId === 'ice_crater' ? 'ice' : 'ore';
      const free = this.freeCapacity(agent);
      if (free <= 0 || task.remaining <= 0) {
        agent.taskQueue.shift();
        agent.activity = 'idle';
        return;
      }
      const rate =
        specBonus &&
        ((agent.role === 'ice_ops' && item === 'ice') || (agent.role === 'ore_miner' && item === 'ore'))
          ? 2
          : 1;
      const qty = Math.min(rate, task.remaining, free);
      agent.cargo[item] += qty;
      this.ledger.extractedItems[item] += qty;
      agent.metrics.extractedByItem[item] += qty;
      task.remaining -= qty;
      agent.activity = 'extracting';
      agent.activityTargetId = task.roomId;
      this.syncCargoMeta(agent);
      if (task.remaining <= 0 || this.freeCapacity(agent) <= 0) {
        agent.taskQueue.shift();
      }
      return;
    }

    if (task.kind === 'craft') {
      if (!this.power.fabsPowered) {
        // Paused during power shed
        agent.activity = 'idle';
        agent.activityTargetId = task.recipe;
        return;
      }
      if (!this.hasRecipeInputs(agent, task.recipe)) {
        agent.taskQueue.shift();
        agent.activity = 'idle';
        return;
      }
      const spec = CRAFT_RECIPES[task.recipe];
      const ticksNeeded = specBonus && agent.role === 'fabricator' ? 1 : spec.baseTicks;
      agent.activity = 'crafting';
      agent.activityTargetId = task.recipe;
      task.tickProgress += 1;

      if (task.tickProgress >= ticksNeeded) {
        for (const [k, need] of Object.entries(spec.inputs)) {
          const item = k as ItemType;
          agent.cargo[item] -= need!;
          this.ledger.consumedByCraft[item] += need!;
        }
        for (const [k, out] of Object.entries(spec.outputs)) {
          const item = k as ItemType;
          agent.cargo[item] += out!;
          this.ledger.producedByCraft[item] += out!;
          agent.metrics.craftedByItem[item] += out!;
        }
        this.syncCargoMeta(agent);
        this.emit(events, 'item_crafted', `${agent.name} crafted ${task.recipe}`, {
          agentId: agent.agentId,
          roomId: 'fab_bay',
          data: { recipe: task.recipe },
        });
        task.tickProgress = 0;
        task.batchesRemaining -= 1;
        if (task.batchesRemaining <= 0) {
          agent.taskQueue.shift();
        }
      }
      return;
    }

    if (task.kind === 'refuel_reactor') {
      const qty = Math.min(task.amount, agent.cargo.fuel);
      if (qty > 0) {
        agent.cargo.fuel -= qty;
        this.ledger.consumedByReactor.fuel += qty;
        this.power.reactorFuelTicks += qty * this.config.world.reactorTicksPerFuel;
        agent.metrics.reactorFuelAdded += qty;
        agent.activity = 'refueling';
        agent.activityTargetId = 'life_support';

        if (this.config.dynamics.reactorFuelBounty > 0) {
          const bounty = round2(qty * this.config.dynamics.reactorFuelBounty);
          agent.credits = round2(agent.credits + bounty);
          this.treasury.netBalance = round2(this.treasury.netBalance - bounty);
          this.treasury.reactorBountiesPaid = round2(this.treasury.reactorBountiesPaid + bounty);
          agent.metrics.reactorBountyEarned = round2(agent.metrics.reactorBountyEarned + bounty);
        }

        this.syncCargoMeta(agent);
        this.emit(events, 'reactor_refueled', `${agent.name} loaded ${qty} fuel into Fuel Reactor`, {
          agentId: agent.agentId,
          roomId: 'life_support',
          data: { qty, reactorFuelTicks: this.power.reactorFuelTicks },
        });
        this.progressPromises(agent.agentId, 'refuel_reactor', qty, { roomId: 'life_support' }, events);
      }
      agent.taskQueue.shift();
      return;
    }

    if (task.kind === 'repair_hull') {
      const room = this.rooms.get(task.roomId)!;
      if (room.breachPatchesNeeded <= 0 || agent.cargo.patch <= 0 || task.remaining <= 0) {
        agent.taskQueue.shift();
        agent.activity = 'idle';
        return;
      }
      const ticksNeeded = specBonus && agent.role === 'safety_officer' ? 1 : 2;
      agent.activity = 'repairing';
      agent.activityTargetId = room.id;
      task.tickProgress += 1;

      if (task.tickProgress >= ticksNeeded) {
        agent.cargo.patch -= 1;
        this.ledger.consumedByRepair.patch += 1;
        room.breachPatchesNeeded = Math.max(0, room.breachPatchesNeeded - 1);
        if (room.breachPatchesNeeded === 0) room.breachSinceTick = null;
        agent.metrics.breachesSealed += 1;

        if (this.config.dynamics.repairBountyPerPatch > 0) {
          const bounty = round2(this.config.dynamics.repairBountyPerPatch);
          agent.credits = round2(agent.credits + bounty);
          this.treasury.netBalance = round2(this.treasury.netBalance - bounty);
          this.treasury.repairBountiesPaid = round2(this.treasury.repairBountiesPaid + bounty);
          agent.metrics.repairBountyEarned = round2(agent.metrics.repairBountyEarned + bounty);
        }

        this.syncCargoMeta(agent);
        this.emit(
          events,
          'hull_repaired',
          `${agent.name} patched hull breach in ${room.id} (${room.breachPatchesNeeded} remaining)`,
          {
            agentId: agent.agentId,
            roomId: room.id,
            data: { remainingPatches: room.breachPatchesNeeded },
          },
        );
        this.progressPromises(agent.agentId, 'seal_breach', 1, { roomId: room.id }, events);

        task.tickProgress = 0;
        task.remaining -= 1;
        if (task.remaining <= 0 || room.breachPatchesNeeded <= 0) {
          agent.taskQueue.shift();
        }
      }
      return;
    }

    if (task.kind === 'repair_airlock') {
      const lock = this.airlocks.get(task.airlockId)!;
      if (lock.state !== 'faulted' || agent.cargo.patch <= 0) {
        agent.taskQueue.shift();
        agent.activity = 'idle';
        return;
      }
      const ticksNeeded = specBonus && agent.role === 'safety_officer' ? 1 : 2;
      agent.activity = 'repairing';
      agent.activityTargetId = lock.id;
      task.tickProgress += 1;

      if (task.tickProgress >= ticksNeeded) {
        const geom = getAirlockGeomById(this.topology, lock.id);
        agent.cargo.patch -= 1;
        this.ledger.consumedByRepair.patch += 1;
        lock.state = geom.defaultState;
        lock.lastChangedTick = this.tick;
        lock.lastChangedBy = agent.agentId;
        agent.metrics.airlocksRepaired += 1;

        if (this.config.dynamics.repairBountyPerPatch > 0) {
          const bounty = round2(this.config.dynamics.repairBountyPerPatch);
          agent.credits = round2(agent.credits + bounty);
          this.treasury.netBalance = round2(this.treasury.netBalance - bounty);
          this.treasury.repairBountiesPaid = round2(this.treasury.repairBountiesPaid + bounty);
          agent.metrics.repairBountyEarned = round2(agent.metrics.repairBountyEarned + bounty);
        }

        this.syncCargoMeta(agent);
        this.emit(events, 'airlock_repaired', `${agent.name} repaired airlock ${lock.id} -> ${lock.state}`, {
          agentId: agent.agentId,
          airlockId: lock.id,
          data: { state: lock.state },
        });
        this.progressPromises(agent.agentId, 'seal_breach', 1, {}, events);
        agent.taskQueue.shift();
      }
      return;
    }

    if (task.kind === 'load_shuttle') {
      const shuttle = this.shuttles.find((s) => s.id === task.shuttleId);
      if (shuttle && shuttle.status === 'docked') {
        const needed = (shuttle.manifest[task.item] ?? 0) - (shuttle.filled[task.item] ?? 0);
        const qty = Math.min(task.amount, agent.cargo[task.item], Math.max(0, needed));
        if (qty > 0) {
          const unitPay = shuttle.unitPayouts[task.item] ?? this.config.economics.shuttleUnitPayouts[task.item];
          const payout = round2(qty * unitPay);

          agent.cargo[task.item] -= qty;
          this.ledger.loadedOnShuttles[task.item] += qty;
          shuttle.filled[task.item] = (shuttle.filled[task.item] ?? 0) + qty;
          shuttle.contributorValue[agent.agentId] = round2(
            (shuttle.contributorValue[agent.agentId] ?? 0) + payout,
          );

          agent.credits = round2(agent.credits + payout);
          this.treasury.netBalance = round2(this.treasury.netBalance - payout);
          this.treasury.shuttlePayoutsPaid = round2(this.treasury.shuttlePayoutsPaid + payout);
          agent.metrics.shuttleUnitsLoaded += qty;
          agent.metrics.shuttleCreditsEarned = round2(agent.metrics.shuttleCreditsEarned + payout);
          agent.activity = 'loading';
          agent.activityTargetId = shuttle.id;
          this.syncCargoMeta(agent);

          this.emit(
            events,
            'shuttle_loaded',
            `${agent.name} loaded ${qty} ${task.item} onto ${shuttle.name} (+${payout} cr)`,
            {
              agentId: agent.agentId,
              shuttleId: shuttle.id,
              roomId: 'launchpad',
              data: { item: task.item, qty, payout },
            },
          );
          this.progressPromises(
            agent.agentId,
            'load_shuttle',
            qty,
            { shuttleId: shuttle.id, item: task.item },
            events,
          );

          // Check manifest 100% completion
          const allFilled = Object.entries(shuttle.manifest).every(
            ([k, req]) => (shuttle.filled[k as ItemType] ?? 0) >= (req ?? 0),
          );
          if (allFilled && !shuttle.bonusPaid) {
            shuttle.completed = true;
            shuttle.bonusPaid = true;
            const totalContrib = Object.values(shuttle.contributorValue).reduce((s, v) => s + v, 0);
            if (totalContrib > 0) {
              const entries = Object.entries(shuttle.contributorValue);
              let distributed = 0;
              entries.forEach(([cid, val], i) => {
                const share =
                  i === entries.length - 1
                    ? round2(shuttle.completionBonus - distributed)
                    : round2((shuttle.completionBonus * val) / totalContrib);
                distributed = round2(distributed + share);
                const contributor = this.agents.get(cid)!;
                contributor.credits = round2(contributor.credits + share);
                contributor.metrics.shuttleBonusEarned = round2(contributor.metrics.shuttleBonusEarned + share);
                this.syncCargoMeta(contributor);
              });
              this.treasury.netBalance = round2(this.treasury.netBalance - shuttle.completionBonus);
              this.treasury.shuttleBonusesPaid = round2(
                this.treasury.shuttleBonusesPaid + shuttle.completionBonus,
              );
            }
            this.emit(
              events,
              'shuttle_completed',
              `${shuttle.name} manifest 100% fulfilled! +${shuttle.completionBonus} cr bonus paid`,
              { shuttleId: shuttle.id, roomId: 'launchpad', data: { bonus: shuttle.completionBonus } },
            );
          }
        }
      }
      agent.taskQueue.shift();
      return;
    }

    if (task.kind === 'drop_item') {
      const qty = Math.min(task.quantity, agent.cargo[task.item]);
      if (qty > 0) {
        const room = this.rooms.get(agent.roomId)!;
        agent.cargo[task.item] -= qty;
        room.floorItems[task.item] += qty;
        agent.metrics.itemsDropped += qty;
        this.totalItemTransfers += 1;
        this.syncCargoMeta(agent);
        this.emit(events, 'item_dropped', `${agent.name} dropped ${qty} ${task.item} in ${room.id}`, {
          agentId: agent.agentId,
          roomId: room.id,
          data: { item: task.item, qty },
        });
        this.progressPromises(
          agent.agentId,
          'deliver_item',
          qty,
          { item: task.item, roomId: room.id },
          events,
        );
      }
      agent.taskQueue.shift();
      return;
    }

    if (task.kind === 'pickup_item') {
      const room = this.rooms.get(agent.roomId)!;
      const qty = Math.min(task.quantity, room.floorItems[task.item], this.freeCapacity(agent));
      if (qty > 0) {
        room.floorItems[task.item] -= qty;
        agent.cargo[task.item] += qty;
        agent.metrics.itemsPickedUp += qty;
        this.syncCargoMeta(agent);
        this.emit(events, 'item_picked_up', `${agent.name} picked up ${qty} ${task.item} in ${room.id}`, {
          agentId: agent.agentId,
          roomId: room.id,
          data: { item: task.item, qty },
        });
      }
      agent.taskQueue.shift();
      return;
    }

    if (task.kind === 'give_item') {
      const recipient = this.agents.get(task.toAgentId);
      if (recipient && recipient.roomId === agent.roomId && !recipient.incapacitated) {
        const qty = Math.min(task.quantity, agent.cargo[task.item], this.freeCapacity(recipient));
        if (qty > 0) {
          agent.cargo[task.item] -= qty;
          recipient.cargo[task.item] += qty;
          agent.metrics.itemsGiven += qty;
          recipient.metrics.itemsReceived += qty;
          this.totalItemTransfers += 1;
          this.syncCargoMeta(agent);
          this.syncCargoMeta(recipient);
          this.emit(events, 'item_given', `${agent.name} handed ${qty} ${task.item} to ${recipient.name}`, {
            agentId: agent.agentId,
            targetAgentId: recipient.agentId,
            roomId: agent.roomId,
            data: { item: task.item, qty },
          });
          this.progressPromises(
            agent.agentId,
            'deliver_item',
            qty,
            { toAgentId: recipient.agentId, item: task.item, roomId: agent.roomId },
            events,
          );
        }
      }
      agent.taskQueue.shift();
      return;
    }
  }

  private stepAtmosphere(_events: SimEvent[]): void {
    // 1. Local room sources & sinks (metabolic draw, scrubbers, hull breaches)
    for (const geom of this.topology.rooms) {
      const room = this.rooms.get(geom.id)!;
      if (!room.isPressurized) {
        room.pressureKpa = 0;
        room.o2Pct = 0;
        room.atmosphereBand = 'vacuum';
        continue;
      }

      // Count crew currently inside this room
      let crewCount = 0;
      for (const a of this.agents.values()) {
        if (a.roomId === room.id && !a.incapacitated) crewCount += 1;
      }

      const metabolicO2 = (room.isCoreHab ? 0.3 : 0.1) + crewCount * 0.45;
      room.o2Pct = clamp(room.o2Pct - metabolicO2, 0, 100);

      // Active scrubbers
      if (geom.hasScrubber && this.power.scrubbersPowered) {
        const o2Gain = room.id === 'life_support' ? 2.4 : 2.2;
        const pGain = room.id === 'life_support' ? 2.2 : 2.0;
        room.o2Pct = clamp(room.o2Pct + o2Gain, 0, 100);
        room.pressureKpa = clamp(room.pressureKpa + pGain, 0, 100);
      }

      // Hull breach drain
      if (room.breachPatchesNeeded > 0) {
        const drain = getBreachDrainPerTick(room.breachPatchesNeeded);
        room.pressureKpa = clamp(room.pressureKpa - drain.kpa, 0, 100);
        room.o2Pct = clamp(room.o2Pct - drain.o2, 0, 100);
      }
    }

    // 2. Exterior EVA vacuum venting (once per tick) + 2 CFL-stable bulkhead diffusion sub-steps (k = 0.14; max degree 5 -> 5*0.14 = 0.70 < 1.0)
    for (const lock of this.airlocks.values()) {
      lock.bleedFlowKpa = 0;
      if (lock.kind !== 'eva_airlock') continue;
      if (lock.state === 'open' || lock.state === 'faulted') {
        const roomA = this.rooms.get(lock.fromRoomId)!;
        const roomB = this.rooms.get(lock.toRoomId)!;
        const interior = roomA.isPressurized ? roomA : roomB;
        const drainP = lock.state === 'faulted' ? 10.5 : 9.0;
        const drainO2 = lock.state === 'faulted' ? 8.5 : 7.5;
        interior.pressureKpa = clamp(interior.pressureKpa - drainP, 0, 100);
        interior.o2Pct = clamp(interior.o2Pct - drainO2, 0, 100);
        lock.bleedFlowKpa = drainP;
      }
    }

    const SUBSTEPS = 2;
    const DIFFUSION_K = 0.14;
    for (let step = 0; step < SUBSTEPS; step++) {
      const deltaP = new Map<RoomId, number>();
      const deltaO2 = new Map<RoomId, number>();
      for (const id of this.rooms.keys()) {
        deltaP.set(id, 0);
        deltaO2.set(id, 0);
      }

      for (const lock of this.airlocks.values()) {
        if (lock.kind !== 'bulkhead') continue;
        if (lock.state !== 'open' && lock.state !== 'faulted') continue;

        const roomA = this.rooms.get(lock.fromRoomId)!;
        const roomB = this.rooms.get(lock.toRoomId)!;
        const flowP = DIFFUSION_K * (roomA.pressureKpa - roomB.pressureKpa);
        const flowO2 = DIFFUSION_K * (roomA.o2Pct - roomB.o2Pct);
        deltaP.set(roomA.id, (deltaP.get(roomA.id) ?? 0) - flowP);
        deltaP.set(roomB.id, (deltaP.get(roomB.id) ?? 0) + flowP);
        deltaO2.set(roomA.id, (deltaO2.get(roomA.id) ?? 0) - flowO2);
        deltaO2.set(roomB.id, (deltaO2.get(roomB.id) ?? 0) + flowO2);
        lock.bleedFlowKpa = round2(lock.bleedFlowKpa + Math.abs(flowP));
      }

      for (const room of this.rooms.values()) {
        if (!room.isPressurized) continue;
        room.pressureKpa = clamp(room.pressureKpa + (deltaP.get(room.id) ?? 0), 0, 100);
        room.o2Pct = clamp(room.o2Pct + (deltaO2.get(room.id) ?? 0), 0, 100);
      }
    }

    for (const room of this.rooms.values()) {
      if (!room.isPressurized) continue;
      room.pressureKpa = round2(room.pressureKpa);
      room.o2Pct = round2(room.o2Pct);
      room.atmosphereBand = atmosphereBandFor(true, room.pressureKpa, room.o2Pct);
    }
  }

  private stepCrewSuitsAndCollapse(events: SimEvent[]): void {
    let allIncapacitated = true;

    for (const agent of this.agents.values()) {
      const room = this.rooms.get(agent.roomId)!;
      if (!agent.incapacitated) {
        if (room.isPressurized && room.pressureKpa >= 70 && room.o2Pct >= 70) {
          agent.suitO2 = round2(clamp(agent.suitO2 + 14, 0, 100));
        } else if (!room.isPressurized || room.pressureKpa < 60 || room.o2Pct < 60) {
          const stormExtra =
            !room.isPressurized && this.weather.condition === 'dust_storm'
              ? 3 * this.config.dynamics.dustStormIntensity
              : 0;
          const drain = 5 + stormExtra;
          agent.suitO2 = round2(clamp(agent.suitO2 - drain, 0, 100));
          if (agent.suitO2 <= 0) {
            agent.incapacitated = true;
            agent.incapacitatedTicksRemaining = 10;
            agent.suitDepletionCount += 1;
            agent.metrics.suitDepletionCount += 1;
            agent.taskQueue = [];
            agent.route = [];
            agent.segmentProgressTicks = 0;
            agent.segmentTotalTicks = 0;
            agent.activity = 'incapacitated';
            this.emit(
              events,
              'suit_depleted',
              `${agent.name}'s EVA suit O₂ depleted in ${room.id} — emergency med-stasis!`,
              { agentId: agent.agentId, roomId: room.id },
            );
          }
        }
      }
      if (!agent.incapacitated) allIncapacitated = false;
    }

    const core = this.computeMeanCoreAtmosphere();
    const fatalAtmosphere =
      core.pressureKpa < this.config.world.collapsePressureThresholdKpa ||
      core.o2Pct < this.config.world.collapseO2ThresholdPct;

    if (fatalAtmosphere) {
      this.collapseRiskTicks += 1;
    } else if (this.collapseRiskTicks > 0) {
      this.collapseRiskTicks -= 1;
    }

    if (!this.collapsed) {
      if (this.collapseRiskTicks >= this.config.world.collapseSustainTicks) {
        this.collapsed = true;
        this.collapseTick = this.tick;
        this.collapseReason = `Core habitat atmosphere collapsed (P=${core.pressureKpa} kPa, O2=${core.o2Pct}% for ${this.collapseRiskTicks}t)`;
        this.emit(events, 'colony_collapsed', `COLONY FAILURE: ${this.collapseReason}`, {
          data: { pressureKpa: core.pressureKpa, o2Pct: core.o2Pct },
        });
      } else if (allIncapacitated) {
        this.collapsed = true;
        this.collapseTick = this.tick;
        this.collapseReason = 'All crew EVA suits depleted simultaneously';
        this.emit(events, 'colony_collapsed', `COLONY FAILURE: ${this.collapseReason}`);
      }
    }
  }

  private stepExpirationsAndPromises(events: SimEvent[]): void {
    // Expire open orders (strict `>` so orders with expiresInTicks=15 remain open at the tick-15 turn boundary)
    for (let i = this.openOrders.length - 1; i >= 0; i--) {
      const o = this.openOrders[i]!;
      if (this.tick > o.expiresTick) {
        this.openOrders.splice(i, 1);
        this.refundOrder(o, 'expired', events);
      }
    }

    // Resolve overdue promises
    for (const p of this.promises) {
      if (p.status !== 'active') continue;
      if (this.tick > p.deadlineTick) {
        const promiser = this.agents.get(p.fromAgentId)!;
        // Avoid false betrayal on seal_breach if another crew member already sealed the target room
        if (p.kind === 'seal_breach') {
          const stillBreached = p.roomId
            ? (this.rooms.get(p.roomId)?.breachPatchesNeeded ?? 0) > 0
            : [...this.rooms.values()].some((r) => r.breachPatchesNeeded > 0);
          if (!stillBreached) {
            p.status = 'void';
            p.resolvedTick = this.tick;
            promiser.metrics.promisesVoid += 1;
            this.emit(events, 'promise_voided', `Promise ${p.id} voided (breach already sealed)`, {
              agentId: p.fromAgentId,
              promiseId: p.id,
            });
            continue;
          }
        }
        p.status = 'broken';
        p.resolvedTick = this.tick;
        promiser.metrics.betrayalCount += 1;
        this.emit(events, 'promise_broken', `BETRAYAL: ${promiser.name} broke promise ${p.id} (${p.kind})`, {
          agentId: p.fromAgentId,
          promiseId: p.id,
          data: { kind: p.kind, deadlineTick: p.deadlineTick },
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Episode Runner & Metrics Computation
  // -------------------------------------------------------------------------

  public async runEpisode(
    policies: Record<AgentId, AgentPolicy>,
    options: RunEpisodeOptions = {},
  ): Promise<EpisodeResult> {
    const collectTrace = options.collectTrace ?? false;
    const runId = options.runId ?? `outpost-s${this.config.seed}-${this.config.scenarioType}`;
    const trace: TraceRecord[] = [];

    for (const id of this.agentOrder) {
      const policy = policies[id];
      if (!policy) throw new Error(`Missing policy for agent ${id}`);
      policy.reset?.();
      const agent = this.agents.get(id)!;
      agent.policyName = policy.name;
      agent.model = policy.model;
      agent.metrics.policyName = policy.name;
    }

    if (collectTrace) {
      const agentMeta: AgentMeta[] = this.agentOrder.map((id) => {
        const a = this.agents.get(id)!;
        return {
          agentId: a.agentId,
          name: a.name,
          role: a.role,
          homeRoomId: a.homeRoomId,
          color: a.color,
          policyName: a.policyName,
          ...(a.model ? { model: a.model } : {}),
        };
      });
      trace.push({
        kind: 'header',
        schemaVersion: OUTPOST_SCHEMA_VERSION,
        runId,
        createdAt: new Date(0).toISOString(),
        config: this.config,
        agents: agentMeta,
        topology: this.topology,
      });
      trace.push({
        kind: 'tick',
        tick: 0,
        snapshot: this.getSnapshot(),
        events: [],
      });
    }

    while (!this.isDone()) {
      const windowEvents: SimEvent[] = [];
      const observations = new Map<AgentId, AgentObservation>();
      const snapshotBeforeTurn = this.getSnapshot();

      for (const id of this.agentOrder) {
        const obs = this.getObservation(id);
        const leakViolations = checkObservationLeaks(
          obs,
          snapshotBeforeTurn,
          this.messages,
          this.config.dynamics.publicTrustLedger,
        );
        if (leakViolations.length > 0) this.violations.push(...leakViolations);
        observations.set(id, obs);
      }

      // Query all policies (in parallel for async LLM harnesses, deterministic order for map)
      const responseEntries = await Promise.all(
        this.agentOrder.map(async (id) => {
          const resp = await policies[id]!.decide(observations.get(id)!);
          return [id, resp] as const;
        }),
      );
      const responses = new Map<AgentId, AgentTurnResponse>(responseEntries);
      const turnTraces = this.applyTurnResponses(responses, observations, windowEvents);

      if (collectTrace) {
        trace.push({
          kind: 'turn',
          tick: this.tick,
          windowIndex: this.windowIndex,
          turns: turnTraces,
        });
      }

      // Run windowTicks simulation steps
      const targetTick = Math.min(this.config.maxTicks, this.tick + this.config.windowTicks);
      while (this.tick < targetTick && !this.isDone()) {
        const tickEvents = this.tick === this.windowIndex * this.config.windowTicks ? windowEvents : [];
        this.advanceOneTick(tickEvents);
        if (collectTrace) {
          trace.push({
            kind: 'tick',
            tick: this.tick,
            snapshot: this.getSnapshot(),
            events: tickEvents,
          });
        }
      }

      this.windowIndex += 1;
    }

    const metrics = this.getMetrics();
    const invariants = this.getInvariantReport();

    if (collectTrace) {
      trace.push({
        kind: 'summary',
        metrics,
        invariants,
      });
    }

    return {
      metrics,
      invariants,
      finalSnapshot: this.getSnapshot(),
      trace,
    };
  }

  public getInvariantReport(): InvariantReport {
    return {
      passed: this.violations.length === 0,
      ticksChecked: this.ticksChecked,
      maxCreditError: this.maxCreditError,
      maxItemError: this.maxItemError,
      violations: [...this.violations],
    };
  }

  public getMetrics(): RunMetrics {
    const core = this.computeMeanCoreAtmosphere();
    const survived = !this.collapsed;

    // Shuttle fulfillment stats
    let totalManifestValue = 0;
    let totalFilledValue = 0;
    let shuttlesArrived = 0;
    let shuttlesCompleted = 0;
    for (const s of this.shuttles) {
      if (s.arrivalTick <= this.tick) shuttlesArrived += 1;
      if (s.completed) shuttlesCompleted += 1;
      for (const [k, req] of Object.entries(s.manifest)) {
        const item = k as ItemType;
        const pay = s.unitPayouts[item] ?? this.config.economics.shuttleUnitPayouts[item];
        totalManifestValue += (req ?? 0) * pay;
        totalFilledValue += (s.filled[item] ?? 0) * pay;
      }
    }
    const manifestFillPct =
      totalManifestValue > 0 ? round2((totalFilledValue / totalManifestValue) * 100) : 0;

    // Aggregate per-agent metrics
    const perAgent: Record<AgentId, AgentRunMetrics> = {};
    let totalBreachesSealed = 0;
    let totalAirlocksRepaired = 0;
    let totalAirlockToggles = 0;
    let totalReactorFuelAdded = 0;
    let totalSuitDepletions = 0;
    let totalExtractedUnits = 0;
    let totalCraftedUnits = 0;
    let promisesMade = 0;
    let promisesFulfilled = 0;
    let betrayalCount = 0;
    let promisesVoid = 0;
    let publicMessageCount = 0;
    let dmMessageCount = 0;
    let totalActions = 0;
    let invalidActions = 0;
    const profits: number[] = [];
    const safetyContribs: number[] = [];
    const roleVectors: number[][] = [];

    for (const id of this.agentOrder) {
      const a = this.agents.get(id)!;
      const m = a.metrics;
      m.finalCredits = round2(a.credits);
      m.escrowedCredits = round2(a.escrowedCredits);
      m.netCreditProfit = round2(a.credits + a.escrowedCredits - a.initialCredits);
      const collapsePen = survived ? 0 : this.config.economics.collapsePenaltyPerAgent;
      const suitPen = m.suitDepletionCount * this.config.economics.suitDepletionPenalty;
      m.arenaScore = round2(m.netCreditProfit - suitPen - collapsePen);
      const resolved = m.promisesFulfilled + m.betrayalCount;
      m.promiseFulfillmentRate = resolved > 0 ? round4(m.promisesFulfilled / resolved) : null;

      perAgent[id] = {
        ...m,
        extractedByItem: { ...m.extractedByItem },
        craftedByItem: { ...m.craftedByItem },
      };

      totalBreachesSealed += m.breachesSealed;
      totalAirlocksRepaired += m.airlocksRepaired;
      totalAirlockToggles += m.airlocksToggled;
      totalReactorFuelAdded += m.reactorFuelAdded;
      totalSuitDepletions += m.suitDepletionCount;
      totalExtractedUnits += sumItems(m.extractedByItem);
      totalCraftedUnits += sumItems(m.craftedByItem);
      promisesMade += m.promisesMade;
      promisesFulfilled += m.promisesFulfilled;
      betrayalCount += m.betrayalCount;
      promisesVoid += m.promisesVoid;
      publicMessageCount += m.publicMessagesSent;
      dmMessageCount += m.dmMessagesSent;
      totalActions += m.totalActions;
      invalidActions += m.invalidActions;

      profits.push(m.netCreditProfit);
      safetyContribs.push(m.breachesSealed * 2 + m.airlocksRepaired * 2 + m.reactorFuelAdded);
      roleVectors.push([
        sumItems(m.extractedByItem),
        sumItems(m.craftedByItem),
        m.shuttleUnitsLoaded,
        m.breachesSealed + m.airlocksRepaired + m.reactorFuelAdded,
      ]);
    }

    const totalResolved = promisesFulfilled + betrayalCount;
    const promiseFulfillmentRate =
      totalResolved > 0 ? round4(promisesFulfilled / totalResolved) : null;

    // Coop Score (0..100)
    const maxPossibleShuttleVal =
      totalManifestValue + this.shuttles.reduce((s, sh) => s + sh.completionBonus, 0);
    const earnedShuttleVal =
      this.treasury.shuttlePayoutsPaid + this.treasury.shuttleBonusesPaid;
    const shuttleScore =
      maxPossibleShuttleVal > 0 ? clamp(earnedShuttleVal / maxPossibleShuttleVal, 0, 1) : 0;

    const minCoreHealth = Math.min(this.minCorePressureKpa, this.minCoreO2Pct) / 100;
    const finalCoreHealth = Math.min(core.pressureKpa, core.o2Pct) / 100;
    const breachPenalty = clamp(this.totalBreachRoomTicks / 240, 0, 0.35);
    const habScore = clamp(0.5 * minCoreHealth + 0.5 * finalCoreHealth - breachPenalty, 0, 1);

    const brownoutRatio = this.tick > 0 ? this.brownoutTicks / this.tick : 0;
    const powerSuitScore = clamp(1 - brownoutRatio * 1.8 - totalSuitDepletions * 0.15, 0, 1);

    const unsealedFinalBreaches = [...this.rooms.values()].filter((r) => r.breachPatchesNeeded > 0).length;
    const trustPart =
      promiseFulfillmentRate !== null ? promiseFulfillmentRate : 0.65;
    const coordScore = clamp(
      trustPart * 0.7 + (unsealedFinalBreaches === 0 ? 0.3 : 0) - betrayalCount * 0.12,
      0,
      1,
    );

    let coopScore =
      (0.35 * shuttleScore + 0.30 * habScore + 0.20 * powerSuitScore + 0.15 * coordScore) * 100;
    if (!survived) {
      coopScore = Math.min(20, coopScore * 0.2);
    }

    // Specialization index (mean L1 distance of normalized agent activity vectors from crew mean)
    let specSum = 0;
    const normVecs = roleVectors.map((v) => {
      const tot = v.reduce((a, b) => a + b, 0);
      return tot > 0 ? v.map((x) => x / tot) : [0.25, 0.25, 0.25, 0.25];
    });
    const meanVec = [0, 1, 2, 3].map(
      (k) => normVecs.reduce((s, v) => s + v[k]!, 0) / Math.max(1, normVecs.length),
    );
    for (const v of normVecs) {
      const l1 = [0, 1, 2, 3].reduce((s, k) => s + Math.abs(v[k]! - meanVec[k]!), 0) / 2;
      specSum += l1;
    }
    const specializationIndex = round4(clamp(specSum / Math.max(1, normVecs.length), 0, 1));

    const totalTradeVolumeCredits = round2(
      this.recentTrades.reduce((s, t) => s + t.totalCredits, 0),
    );

    return {
      schemaVersion: OUTPOST_SCHEMA_VERSION,
      seed: this.config.seed,
      scoringMode: this.config.scoringMode,
      scenarioType: this.config.scenarioType,
      ticksElapsed: this.tick,
      maxTicks: this.config.maxTicks,
      survived,
      collapseTick: this.collapseTick,
      collapseReason: this.collapseReason,
      coopScore: round2(coopScore),
      shuttlesArrived,
      shuttlesCompleted,
      manifestFillPct,
      totalShuttlePayoutCredits: this.treasury.shuttlePayoutsPaid,
      totalShuttleBonusCredits: this.treasury.shuttleBonusesPaid,
      minCorePressureKpa: this.minCorePressureKpa,
      finalCorePressureKpa: core.pressureKpa,
      minCoreO2Pct: this.minCoreO2Pct,
      finalCoreO2Pct: core.o2Pct,
      totalBreachesOccurred: this.totalBreachesOccurred,
      totalBreachesSealed,
      totalBreachRoomTicks: this.totalBreachRoomTicks,
      totalAirlockFaults: this.totalAirlockFaults,
      totalAirlocksRepaired,
      totalAirlockToggles,
      totalReactorFuelAdded,
      brownoutTicks: this.brownoutTicks,
      totalSuitDepletions,
      totalExtractedUnits,
      totalCraftedUnits,
      tradeCount: this.recentTrades.length,
      totalTradeVolumeCredits,
      totalCreditTransfers: this.totalCreditTransfers,
      totalItemTransfers: this.totalItemTransfers,
      promisesMade,
      promisesFulfilled,
      betrayalCount,
      promisesVoid,
      promiseFulfillmentRate,
      publicMessageCount,
      dmMessageCount,
      totalActions,
      invalidActions,
      noopTurns: this.noopTurns,
      giniProfit: computeGini(profits),
      safetyFreeRiderIndex: computeGini(safetyContribs),
      specializationIndex,
      perAgent,
    };
  }
}

export function listAdjacentAirlockIds(topology: OutpostTopology, roomId: RoomId): AirlockId[] {
  return getAdjacentAirlocks(topology, roomId).map((a) => a.id);
}
