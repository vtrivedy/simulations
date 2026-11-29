import { generateWatershedMap, inStormCorridor } from './mapgen.ts';
import { buildAgentObservation } from './observation.ts';
import {
  computeRadioTopology,
  euclid,
  findNearestDryPassable,
  findPathKnownMap,
  inBounds,
  manhattan,
  parseSectorBounds,
  tileIdx,
  tileMoveMp,
} from './pathfinding.ts';
import {
  AGENT_IDS,
  AGENT_NAMES,
  BEACON_BONUSES,
  BEACON_COSTS,
  BEACON_RATES,
  BRACE_BRIDGE_DURATION,
  BRIDGE_COSTS,
  CARRY_CAP,
  DEPOT_CAP,
  DEPOT_COST,
  MAP_HEIGHT,
  MAP_WIDTH,
  MAX_ROUNDS,
  MAX_TICKS,
  MP_PER_TICK,
  RELAY_COST,
  REPAIR_RELAY_DURATION,
  TICKS_PER_ROUND,
  VISION_RADIUS_DEFAULT,
  VISION_RADIUS_RELAY,
  VISION_RADIUS_RIDGE,
} from './types.ts';
import type {
  ActionState,
  AgentId,
  AgentObservation,
  AgentTurnDecision,
  BeaconState,
  Coord,
  GeneratedMap,
  KnownEntityMemory,
  OmniscientSnapshot,
  PlanStep,
  RadioMessage,
  RadioStatus,
  RoundDecisionSnapshot,
  TeamPolicy,
  TeamworkDiagnostics,
  TerrainType,
  TickFrame,
  TraceHeader,
  TraceRecord,
  TraceSummary,
  WatershedConfig,
} from './types.ts';

interface RuntimeAgent {
  id: AgentId;
  x: number;
  y: number;
  supply: 0 | 1 | 2;
  staggerTicks: number;
  moveProgress: number;
  lastTargetSignature: string;
  plan: PlanStep[];
  stepIndex: number;
  stepDone: boolean;
  arrivedThisTick: boolean;
  activeActionState: ActionState;
  activeTargetCoord?: Coord;
  radioStatus: RadioStatus;
  connectedTeammates: AgentId[];
  inBaseMesh: boolean;
  offgridOutbox: RadioMessage | null;
  pendingRadioText: string | null;
  inbox: RadioMessage[];
  lastRoundLog: string[];
  lastPlanSummary: string;
  knownMask: Uint8Array;
  memory: KnownEntityMemory;
  // Activity counters for Role Specialization JSD
  activityTicks: {
    explore: number;
    trail: number;
    buildRelayDepot: number;
    haulSupply: number;
    syncBridgeCalibrate: number;
    repair: number;
  };
}

interface RuntimeBridge {
  crossingId: string;
  width: 1 | 2;
  waterTiles: Coord[];
  abutments: [Coord, Coord];
  built: boolean;
  braced: boolean;
  washedOut: boolean;
  progress: number;
  maxProgress: 3 | 4;
  workedThisRound: boolean;
  builders: Set<AgentId>;
  braceProgress: number;
  bracedBeforeStorm: boolean;
}

interface RuntimeRelay {
  id: string;
  x: number;
  y: number;
  onRidge: boolean;
  built: boolean;
  progress: number;
  jammed: boolean;
  repairProgress: number;
  workedThisRound: boolean;
  builder: AgentId;
}

interface RuntimeDepot {
  id: string;
  x: number;
  y: number;
  stock: number;
  built: boolean;
  progress: number;
  workedThisRound: boolean;
  builder: AgentId;
  /** Tracks FIFO depositor IDs for Cross-Agent Relay ROI diagnostics. */
  kitDepositors: AgentId[];
}

interface RuntimeBeacon {
  id: string;
  tier: 1 | 2 | 3;
  x: number;
  y: number;
  basinWave: 0 | 1 | 2;
  state: BeaconState;
  calibrated: boolean;
  bonusAwarded: boolean;
  progress: number;
  maxProgress: 3 | 4;
  workedThisRound: boolean;
}

interface RuntimeCache {
  id: string;
  x: number;
  y: number;
  stock: number;
}

function emptyMemory(base: Coord): KnownEntityMemory {
  const teammates = {} as KnownEntityMemory['teammates'];
  for (const id of AGENT_IDS) {
    teammates[id] = {
      id,
      x: base.x,
      y: base.y,
      supply: 2,
      lastPlanSummary: 'start',
      seenRound: 0,
    };
  }
  return {
    beacons: {},
    crossings: {},
    overlooks: {},
    caches: {},
    relays: {},
    depots: {},
    teammates,
  };
}

function formatPlanSummary(plan: readonly PlanStep[]): string {
  if (plan.length === 0) return 'idle';
  return plan
    .slice(0, 2)
    .map((s) => {
      const tgt =
        s.target === undefined
          ? ''
          : typeof s.target === 'string'
            ? s.target
            : Array.isArray(s.target)
              ? `${s.target[0]},${s.target[1]}`
              : `${s.target.x},${s.target.y}`;
      if (s.verb === 'build') return `build:${s.kind ?? '?'}@${tgt}`;
      if (s.verb === 'supply') return `sup:${s.mode ?? '?'}@${tgt}`;
      return `${s.verb}(${tgt})`;
    })
    .join('->');
}

function parseCoordTarget(target: PlanStep['target']): Coord | null {
  if (!target) return null;
  if (Array.isArray(target) && target.length === 2) {
    const x = Math.round(Number(target[0]));
    const y = Math.round(Number(target[1]));
    return Number.isFinite(x) && Number.isFinite(y) && inBounds(x, y) ? { x, y } : null;
  }
  if (typeof target === 'object' && 'x' in target && 'y' in target) {
    const x = Math.round(Number(target.x));
    const y = Math.round(Number(target.y));
    return Number.isFinite(x) && Number.isFinite(y) && inBounds(x, y) ? { x, y } : null;
  }
  if (typeof target === 'string') {
    const m = /^\s*\(?(\d+)\s*,\s*(\d+)\)?\s*$/.exec(target);
    if (m) {
      const x = Number(m[1]!);
      const y = Number(m[2]!);
      return inBounds(x, y) ? { x, y } : null;
    }
  }
  return null;
}

export interface EpisodeResult {
  seed: number;
  condition: string;
  header: TraceHeader;
  frames: TickFrame[];
  decisions: RoundDecisionSnapshot[];
  summary: TraceSummary;
  records: TraceRecord[];
}

export class WatershedEngine {
  readonly config: Required<Pick<WatershedConfig, 'seed' | 'label' | 'condition' | 'noRadio' | 'noDepots' | 'staticWorld'>> & {
    model?: string;
    orsReferenceScore: number;
  };
  readonly map: GeneratedMap;
  readonly terrain: TerrainType[][];
  readonly trails: Uint8Array;
  readonly trailBuilder: (AgentId | null)[];
  readonly bridgedWater: Uint8Array;

  private round = 1;
  private tick = 0;
  private score = 0;
  private onlineBeacons = 0;
  private uniqueBeaconsActivated = 0;
  private netBaseIssued = 0;
  private totalConsumedByBuilds = 0;
  private invalidActionCount = 0;
  private maxSupplyConservationError = 0;

  private agents: Record<AgentId, RuntimeAgent>;
  private bridges: Map<string, RuntimeBridge>;
  private relays: RuntimeRelay[] = [];
  private depots: RuntimeDepot[] = [];
  private beacons: Map<string, RuntimeBeacon>;
  private caches: Map<string, RuntimeCache>;
  private nextRelayNum = 1;
  private nextDepotNum = 1;

  // Shared Base Expedition Archive fog mask (drives Expedition View in viewer)
  private meshFogMask: Uint8Array;
  private globalEverRevealed: Uint8Array;

  // Diagnostics accumulators
  private totalExploreMoveTicks = 0;
  private sumAgentTileReveals = 0;
  private jointWorkTicks = 0;
  private readyHoldWaitTicks = 0;
  private baseMeshAgentRounds = 0;
  private calibratedBeaconTicks = 0;
  private onlineBeaconTicks = 0;
  private crossAgentMpSaved = 0;
  private depotRelayedKits = 0;
  private stormThreatenedBridges = 0;
  private stormBracedBridges = 0;
  private stormJammedRelays = 0;
  private stormRepairedRelays = 0;

  // Trace buffers
  private readonly traceHeader: TraceHeader;
  private readonly frames: TickFrame[] = [];
  private readonly decisionSnapshots: RoundDecisionSnapshot[] = [];
  private liveReadyBySite: Record<string, AgentId[]> = {};
  private liveBaseMeshIds: Set<string> = new Set(['BASE']);

  constructor(config: WatershedConfig) {
    this.config = {
      seed: config.seed,
      label: config.label ?? `WATERSHED Seed ${config.seed}`,
      condition: config.condition ?? 'standard',
      model: config.model,
      noRadio: config.noRadio ?? false,
      noDepots: config.noDepots ?? false,
      staticWorld: config.staticWorld ?? false,
      orsReferenceScore: config.orsReferenceScore ?? 5000,
    };

    this.map = generateWatershedMap(config.seed);
    this.terrain = this.map.terrain.map((row) => row.slice());
    this.trails = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);
    this.trailBuilder = new Array(MAP_WIDTH * MAP_HEIGHT).fill(null);
    this.bridgedWater = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);
    this.meshFogMask = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);
    this.globalEverRevealed = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);

    this.bridges = new Map(
      this.map.crossings.map((c) => [
        c.id,
        {
          crossingId: c.id,
          width: c.width,
          waterTiles: c.waterTiles,
          abutments: c.abutments,
          built: false,
          braced: false,
          washedOut: false,
          progress: 0,
          maxProgress: BRIDGE_COSTS[c.width].duration,
          workedThisRound: false,
          builders: new Set<AgentId>(),
          braceProgress: 0,
          bracedBeforeStorm: false,
        },
      ]),
    );

    this.beacons = new Map(
      this.map.beacons.map((b) => [
        b.id,
        {
          id: b.id,
          tier: b.tier,
          x: b.x,
          y: b.y,
          basinWave: b.basinWave,
          state: 'dormant',
          calibrated: false,
          bonusAwarded: false,
          progress: 0,
          maxProgress: BEACON_COSTS[b.tier].duration,
          workedThisRound: false,
        },
      ]),
    );

    this.caches = new Map(
      this.map.caches.map((c) => [c.id, { id: c.id, x: c.x, y: c.y, stock: c.initialStock }]),
    );

    const agentsObj = {} as Record<AgentId, RuntimeAgent>;
    for (const id of AGENT_IDS) {
      agentsObj[id] = {
        id,
        x: this.map.base.x,
        y: this.map.base.y,
        supply: 2,
        staggerTicks: 0,
        moveProgress: 0,
        lastTargetSignature: '',
        plan: [],
        stepIndex: 0,
        stepDone: true,
        arrivedThisTick: false,
        activeActionState: 'idle',
        radioStatus: 'BASE_MESH',
        connectedTeammates: AGENT_IDS.filter((o) => o !== id),
        inBaseMesh: true,
        offgridOutbox: null,
        pendingRadioText: null,
        inbox: [],
        lastRoundLog: [],
        lastPlanSummary: 'start',
        knownMask: new Uint8Array(MAP_WIDTH * MAP_HEIGHT),
        memory: emptyMemory(this.map.base),
        activityTicks: {
          explore: 0,
          trail: 0,
          buildRelayDepot: 0,
          haulSupply: 0,
          syncBridgeCalibrate: 0,
          repair: 0,
        },
      };
    }
    this.agents = agentsObj;

    // Initial Base Camp vision reveal (radius 8 around BASE)
    const initRevealed: number[] = [];
    for (let y = 0; y < MAP_HEIGHT; y++) {
      for (let x = 0; x < MAP_WIDTH; x++) {
        if (euclid({ x, y }, this.map.base) <= 8 + 1e-9) {
          const i = tileIdx(x, y);
          this.meshFogMask[i] = 1;
          this.globalEverRevealed[i] = 1;
          initRevealed.push(i);
          for (const id of AGENT_IDS) {
            this.agents[id].knownMask[i] = 1;
          }
        }
      }
    }
    for (const id of AGENT_IDS) {
      this.syncKnownEntitiesInMask(this.agents[id], 0);
    }

    this.traceHeader = {
      type: 'header',
      version: 'watershed-1.0',
      seed: this.config.seed,
      width: 48,
      height: 48,
      meta: {
        label: this.config.label,
        condition: this.config.condition,
        ...(this.config.model ? { model: this.config.model } : {}),
        orsReferenceScore: this.config.orsReferenceScore,
      },
      terrain: this.map.terrain.map((r) => r.slice()),
      basinWave: this.map.basinWave.map((r) => r.slice()),
      base: { ...this.map.base },
      landmarks: this.map.landmarks.map((l) => ({ ...l })),
      crossings: this.map.crossings.map((c) => ({
        id: c.id,
        width: c.width,
        waterTiles: c.waterTiles.map((wt) => ({ ...wt })),
        abutments: [{ ...c.abutments[0] }, { ...c.abutments[1] }],
      })),
      overlooks: this.map.overlooks.map((v) => ({ ...v })),
      beacons: this.map.beacons.map((b) => ({ ...b })),
      caches: this.map.caches.map((c) => ({ ...c })),
    };

    const topo0 = this.recomputeRadioAndBeacons([]);
    this.assertInvariants();
    this.frames.push(
      this.buildTickFrame(
        0,
        1,
        [],
        topo0.radioEdges,
        [],
        [],
        Object.fromEntries(AGENT_IDS.map((id) => [id, initRevealed.slice()])),
        [],
        initRevealed.slice(),
        [
          {
            salience: 2,
            kind: 'expedition_start',
            caption: 'Five Rangers deploy from Base Camp with 10 kits into the uncharted valley.',
            coord: { ...this.map.base },
          },
        ],
      ),
    );
  }

  getCurrentRound(): number {
    return this.round;
  }

  getCurrentTick(): number {
    return this.tick;
  }

  isFinished(): boolean {
    return this.tick >= MAX_TICKS;
  }

  getScore(): number {
    return this.score;
  }

  getObservations(): Record<AgentId, AgentObservation> {
    const out = {} as Record<AgentId, AgentObservation>;
    const allAgentsPos = {} as Record<AgentId, { x: number; y: number }>;
    for (const id of AGENT_IDS) {
      allAgentsPos[id] = { x: this.agents[id].x, y: this.agents[id].y };
    }
    for (const id of AGENT_IDS) {
      out[id] = buildAgentObservation({
        map: this.map,
        round: this.round,
        tick: this.tick,
        score: this.score,
        onlineBeacons: this.onlineBeacons,
        staticWorld: this.config.staticWorld,
        noRadio: this.config.noRadio,
        noDepots: this.config.noDepots,
        terrain: this.terrain,
        trails: this.trails,
        agent: {
          ...this.agents[id],
          offgridQueueCount: this.agents[id].offgridOutbox ? 1 : 0,
        },
        allAgents: allAgentsPos,
        liveReadyBySite: this.liveReadyBySite,
        liveBaseMeshIds: this.liveBaseMeshIds,
      });
    }
    return out;
  }

  getOmniscientSnapshot(): OmniscientSnapshot {
    const agentsSnap = {} as OmniscientSnapshot['agents'];
    for (const id of AGENT_IDS) {
      const a = this.agents[id];
      agentsSnap[id] = { x: a.x, y: a.y, supply: a.supply, staggerTicks: a.staggerTicks };
    }
    const bridgesSnap: OmniscientSnapshot['bridges'] = {};
    for (const [id, b] of this.bridges.entries()) {
      bridgesSnap[id] = {
        built: b.built,
        braced: b.braced,
        washedOut: b.washedOut,
        progress: b.progress,
      };
    }
    const cachesSnap: OmniscientSnapshot['caches'] = {};
    for (const [id, c] of this.caches.entries()) {
      cachesSnap[id] = { x: c.x, y: c.y, stock: c.stock };
    }
    const beaconsSnap: OmniscientSnapshot['beacons'] = {};
    for (const [id, b] of this.beacons.entries()) {
      beaconsSnap[id] = {
        state: b.state,
        calibrated: b.calibrated,
        progress: b.progress,
        tier: b.tier,
        x: b.x,
        y: b.y,
        basinWave: b.basinWave,
      };
    }
    const activeStormCorridors = this.config.staticWorld
      ? []
      : this.map.storms
          .filter((s) => this.round >= s.telegraphRound && this.round <= s.strikeRound)
          .map((s) => s.corridor);

    return {
      map: this.map,
      tick: this.tick,
      round: this.round,
      trails: new Uint8Array(this.trails),
      agents: agentsSnap,
      bridges: bridgesSnap,
      relays: this.relays.map((r) => ({
        id: r.id,
        x: r.x,
        y: r.y,
        onRidge: r.onRidge,
        built: r.built,
        jammed: r.jammed,
      })),
      depots: this.depots.map((d) => ({
        id: d.id,
        x: d.x,
        y: d.y,
        stock: d.stock,
        built: d.built,
      })),
      caches: cachesSnap,
      beacons: beaconsSnap,
      activeStormCorridors,
    };
  }

  /**
   * Executes one full frozen decision round (10 deterministic ticks).
   */
  stepRound(decisions: Record<AgentId, AgentTurnDecision>): void {
    if (this.isFinished()) return;
    const currentRound = this.round;

    // Reset per-round work flags
    for (const b of this.bridges.values()) b.workedThisRound = false;
    for (const b of this.beacons.values()) b.workedThisRound = false;
    for (const r of this.relays) r.workedThisRound = false;
    for (const d of this.depots) d.workedThisRound = false;

    const decisionRecord: RoundDecisionSnapshot = {
      type: 'round_decisions',
      round: currentRound,
      decisions: [],
    };

    // Load agent plans for Round R
    for (const id of AGENT_IDS) {
      const a = this.agents[id];
      const dec = decisions[id] ?? { plan: [] };
      const rawPlan = Array.isArray(dec.plan) ? dec.plan.slice(0, 2) : [];
      a.plan = rawPlan;
      a.stepIndex = 0;
      a.stepDone = rawPlan.length === 0;
      a.lastRoundLog = [];
      a.lastPlanSummary = formatPlanSummary(rawPlan);
      a.pendingRadioText =
        !this.config.noRadio && typeof dec.radio === 'string' && dec.radio.trim().length > 0
          ? dec.radio.trim().slice(0, 160)
          : null;

      // Cross-round moveProgress persistence check
      const nextSig = rawPlan[0] ? JSON.stringify(rawPlan[0]) : '';
      if (nextSig !== a.lastTargetSignature) {
        a.moveProgress = 0;
        a.lastTargetSignature = nextSig;
      }

      if (a.inBaseMesh) this.baseMeshAgentRounds += 1;

      decisionRecord.decisions.push({
        agentId: id,
        plan: rawPlan.map((s) => ({
          verb: s.verb,
          target:
            s.target === undefined
              ? undefined
              : typeof s.target === 'string'
                ? s.target
                : Array.isArray(s.target)
                  ? `${s.target[0]},${s.target[1]}`
                  : `${s.target.x},${s.target.y}`,
        })),
        ...(a.pendingRadioText ? { radio: a.pendingRadioText } : {}),
        reasoningSummary:
          typeof dec.reasoningSummary === 'string' && dec.reasoningSummary.trim().length > 0
            ? dec.reasoningSummary.trim().slice(0, 280)
            : a.lastPlanSummary,
      });
    }
    this.decisionSnapshots.push(decisionRecord);

    // Execute 10 ticks of Round R
    for (let k = 1; k <= TICKS_PER_ROUND; k++) {
      this.tick += 1;
      this.executeSingleTick(currentRound, k);
    }

    // Record invalidReason on round decision snapshot if any invalid occurred
    for (const entry of decisionRecord.decisions) {
      const ag = this.agents[entry.agentId as AgentId];
      const inv = ag.lastRoundLog.find((l) => l.startsWith('INVALID'));
      if (inv) entry.invalidReason = inv;
    }

    if (this.round < MAX_ROUNDS) {
      this.round += 1;
    }
  }

  /**
   * Runs a full 20-round (200-tick) episode with a TeamPolicy and returns the complete trace & summary.
   */
  runEpisode(policy: TeamPolicy): EpisodeResult {
    while (!this.isFinished()) {
      const observations = this.getObservations();
      const decisions = policy.decideRound({
        round: this.round,
        observations,
        omniscientState: policy.isOmniscient ? this.getOmniscientSnapshot() : undefined,
      });
      this.stepRound(decisions);
    }
    return this.finalizeTrace();
  }

  finalizeTrace(overrideOrsReference?: number): EpisodeResult {
    const orsRef = overrideOrsReference ?? this.config.orsReferenceScore;
    if (overrideOrsReference !== undefined) {
      this.traceHeader.meta.orsReferenceScore = orsRef;
      for (const f of this.frames) {
        f.orsPct = orsRef > 0 ? Number(((f.score / orsRef) * 100).toFixed(2)) : 0;
      }
    }
    const summary = this.computeSummary(orsRef);
    const records: TraceRecord[] = [
      this.traceHeader,
      ...this.frames,
      ...this.decisionSnapshots,
      summary,
    ];
    return {
      seed: this.config.seed,
      condition: this.config.condition,
      header: this.traceHeader,
      frames: this.frames,
      decisions: this.decisionSnapshots,
      summary,
      records,
    };
  }

  // ==========================================================================
  // Exact 8-Step Tick Execution Pipeline (`docs/watershed-spec.md` Section 8)
  // ==========================================================================

  private executeSingleTick(round: number, subTick: number): void {
    const trailsAdded: Coord[] = [];
    const events: TickFrame['events'] = [];
    const perAgentRevealed: Record<string, number[]> = {
      alder: [],
      birch: [],
      cedar: [],
      delta: [],
      ember: [],
    };
    let meshMergedAgents: string[] = [];
    const meshRevealed: number[] = [];
    let radioPulses: TickFrame['radioPulses'] = [];

    // Step 1 & 2: Stagger Countdown + Plan Advancement & Movement (2 MP)
    for (const id of AGENT_IDS) {
      const a = this.agents[id];
      a.arrivedThisTick = false;
      a.activeTargetCoord = undefined;

      if (a.staggerTicks > 0) {
        a.staggerTicks -= 1;
        a.activeActionState = 'staggered';
        continue;
      }

      this.advanceStepAndMove(a, round, trailsAdded, perAgentRevealed[id]!);
    }

    // Step 3: Instantaneous 1-tick `supply` actions
    for (const id of AGENT_IDS) {
      const a = this.agents[id];
      if (a.staggerTicks > 0 || a.stepDone || a.arrivedThisTick) continue;
      const step = a.plan[a.stepIndex];
      if (!step || step.verb !== 'supply') continue;
      this.executeSupplyStep(a, step, round, events);
    }

    // Step 4: Stationary & Synchronized Work (`build`, `calibrate`, `repair`)
    const syncHolds = this.executeStationaryWork(round, events, perAgentRevealed);

    // Step 5: Recompute Live Radio Mesh M & Beacon States
    let topo = this.recomputeRadioAndBeacons(events);

    // Step 6: Tick Score Accrual
    for (const b of this.beacons.values()) {
      if (b.calibrated && b.state !== 'submerged') this.calibratedBeaconTicks += 1;
      if (b.state === 'online') {
        this.score += BEACON_RATES[b.tier];
        this.onlineBeaconTicks += 1;
      }
    }

    // Step 7: End-of-Round Phase (Strictly when subTick === 10)
    if (subTick === TICKS_PER_ROUND) {
      // 7a. Partial-build idle decay (-1 if 0 ticks worked during the round)
      for (const b of this.bridges.values()) {
        if (!b.built && b.progress > 0 && !b.workedThisRound) b.progress -= 1;
      }
      for (const b of this.beacons.values()) {
        if (!b.calibrated && b.state === 'dormant' && b.progress > 0 && !b.workedThisRound) {
          b.progress -= 1;
        }
      }
      for (const r of this.relays) {
        if (!r.built && r.progress > 0 && !r.workedThisRound) r.progress -= 1;
      }
      for (const d of this.depots) {
        if (!d.built && d.progress > 0 && !d.workedThisRound) d.progress -= 1;
      }

      // 7b. Meltwater Surges (R8 Wave 1, R14 Wave 2)
      if (!this.config.staticWorld) {
        const surge = this.map.surges.find((s) => s.round === round);
        if (surge) {
          this.applyMeltwaterSurge(surge.wave, events);
        }

        // 7c. Rolling Storm Squall Strikes (R6, R12, R17)
        const storm = this.map.storms.find((s) => s.strikeRound === round);
        if (storm) {
          this.applyStormStrike(storm.index, storm.corridor, events);
        }

        // Emit 2-round telegraph announcement caption when a Storm enters telegraph window
        const nextTelegraph = this.map.storms.find((s) => s.telegraphRound === round + 1);
        if (nextTelegraph) {
          events.push({
            salience: 2,
            kind: 'storm_telegraph',
            caption: `Storm #${nextTelegraph.index} forecasted across ${nextTelegraph.corridor.axis}=${nextTelegraph.corridor.min}..${nextTelegraph.corridor.max} (strikes R${nextTelegraph.strikeRound}).`,
          });
        }
      }

      // Recompute topology post-hazards before Tick-10 Cartography & Radio Sync
      topo = this.recomputeRadioAndBeacons(events);

      // 7d. Tick-10 Cartography Merge & Radio Delivery across G_comms components
      const syncOut = this.executeTick10CommsSync(round, topo, meshRevealed);
      meshMergedAgents = syncOut.meshMergedAgents;
      radioPulses = syncOut.radioPulses;
    } else {
      // Mid-round: keep BASE_MESH fog updated for agents currently in BASE_MESH
      for (const id of AGENT_IDS) {
        const a = this.agents[id];
        if (a.inBaseMesh) {
          for (const ti of perAgentRevealed[id]!) {
            if (this.meshFogMask[ti] === 0) {
              this.meshFogMask[ti] = 1;
              meshRevealed.push(ti);
            }
          }
        }
      }
    }

    // Step 8: Assert All Hard Invariants every tick
    this.assertInvariants();

    // Emit TickFrame
    this.frames.push(
      this.buildTickFrame(
        this.tick,
        round,
        trailsAdded,
        topo.radioEdges,
        radioPulses,
        syncHolds,
        perAgentRevealed,
        meshMergedAgents,
        meshRevealed,
        events,
      ),
    );
  }

  private getAgentKnownTerrainAndBridges(a: RuntimeAgent): {
    knownTerrain: (TerrainType | null)[];
    knownTrails: Uint8Array;
    knownBridged: Uint8Array;
  } {
    const knownTerrain: (TerrainType | null)[] = new Array(MAP_WIDTH * MAP_HEIGHT).fill(null);
    const knownTrails = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);
    for (let y = 0; y < MAP_HEIGHT; y++) {
      for (let x = 0; x < MAP_WIDTH; x++) {
        const i = tileIdx(x, y);
        if (a.knownMask[i] === 1) {
          knownTerrain[i] = this.terrain[y]![x]!;
          knownTrails[i] = this.trails[i]!;
        }
      }
    }
    const knownBridged = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);
    for (const c of Object.values(a.memory.crossings)) {
      if (c.built) {
        for (const wt of c.waterTiles) knownBridged[tileIdx(wt.x, wt.y)] = 1;
      }
    }
    return { knownTerrain, knownTrails, knownBridged };
  }

  private resolveStepGoals(
    a: RuntimeAgent,
    step: PlanStep,
  ): { goals: Coord[]; error?: string; alreadyComplete?: boolean; paving?: boolean } {
    const verb = step.verb;

    if (verb === 'explore') {
      if (typeof step.target === 'string') {
        const bounds = parseSectorBounds(step.target);
        if (bounds) {
          const unseen: Coord[] = [];
          for (let y = bounds.y0; y <= bounds.y1; y++) {
            for (let x = bounds.x0; x <= bounds.x1; x++) {
              if (a.knownMask[tileIdx(x, y)] === 0) unseen.push({ x, y });
            }
          }
          if (unseen.length === 0) return { goals: [], alreadyComplete: true };
          unseen.sort((p, q) => {
            const dp = manhattan(a, p);
            const dq = manhattan(a, q);
            if (dp !== dq) return dp - dq;
            if (p.y !== q.y) return p.y - q.y;
            return p.x - q.x;
          });
          return { goals: [unseen[0]!] };
        }
      }
      const c = parseCoordTarget(step.target);
      if (!c) return { goals: [], error: `INVALID explore target: ${String(step.target)}` };
      if (a.knownMask[tileIdx(c.x, c.y)] === 1 && a.x === c.x && a.y === c.y) {
        return { goals: [], alreadyComplete: true };
      }
      return { goals: [c] };
    }

    if (verb === 'move' || verb === 'trail') {
      const resolved = this.resolveNamedOrCoordTarget(a, step.target);
      if (!resolved) return { goals: [], error: `INVALID ${verb} target: ${String(step.target)}` };
      return { goals: resolved, paving: verb === 'trail' };
    }

    if (verb === 'build') {
      if (step.kind === 'depot') {
        if (this.config.noDepots) return { goals: [], error: 'INVALID build depot: depots disabled' };
        const coord = this.resolveSingleSiteCoord(a, step.target);
        if (!coord) return { goals: [], error: `INVALID build depot target: ${String(step.target)}` };
        if (a.knownMask[tileIdx(coord.x, coord.y)] === 1) {
          const t = this.terrain[coord.y]![coord.x]!;
          if (t !== 'meadow' && t !== 'woods' && t !== 'ridge') {
            return { goals: [], error: `INVALID depot tile (${coord.x},${coord.y}) is ${t}` };
          }
        }
        const existing = this.depots.find((d) => d.x === coord.x && d.y === coord.y && d.built);
        if (existing) return { goals: [], alreadyComplete: true };
        return { goals: [coord] };
      }
      if (step.kind === 'relay') {
        const coord = this.resolveSingleSiteCoord(a, step.target);
        if (!coord) return { goals: [], error: `INVALID build relay target: ${String(step.target)}` };
        if (a.knownMask[tileIdx(coord.x, coord.y)] === 1) {
          const t = this.terrain[coord.y]![coord.x]!;
          if (t !== 'meadow' && t !== 'woods' && t !== 'ridge') {
            return { goals: [], error: `INVALID relay tile (${coord.x},${coord.y}) is ${t}` };
          }
        }
        const existing = this.relays.find((r) => r.x === coord.x && r.y === coord.y && r.built);
        if (existing) return { goals: [], alreadyComplete: true };
        return { goals: [coord] };
      }
      if (step.kind === 'bridge') {
        const cid = typeof step.target === 'string' ? step.target.trim().toUpperCase() : '';
        const memC = a.memory.crossings[cid];
        if (!memC) return { goals: [], error: `INVALID build bridge target: unknown crossing ${cid}` };
        const liveB = this.bridges.get(cid)!;
        if (liveB.built) return { goals: [], alreadyComplete: true };
        return { goals: [memC.abutments[0], memC.abutments[1]] };
      }
      return { goals: [], error: `INVALID build kind: ${String(step.kind)}` };
    }

    if (verb === 'calibrate') {
      const bid = typeof step.target === 'string' ? step.target.trim().toUpperCase() : '';
      const memB = a.memory.beacons[bid];
      if (!memB) return { goals: [], error: `INVALID calibrate target: unknown beacon ${bid}` };
      const liveB = this.beacons.get(bid)!;
      if (liveB.calibrated) return { goals: [], alreadyComplete: true };
      if (liveB.state === 'submerged') return { goals: [], error: `INVALID calibrate: ${bid} is submerged` };
      const goals: Coord[] = [{ x: memB.x, y: memB.y }];
      for (const d of [
        { x: 0, y: -1 },
        { x: 1, y: 0 },
        { x: 0, y: 1 },
        { x: -1, y: 0 },
      ]) {
        const nx = memB.x + d.x;
        const ny = memB.y + d.y;
        if (inBounds(nx, ny)) goals.push({ x: nx, y: ny });
      }
      return { goals };
    }

    if (verb === 'supply') {
      if (step.mode !== 'take' && step.mode !== 'drop') {
        return { goals: [], error: `INVALID supply mode: ${String(step.mode)}` };
      }
      const tid = typeof step.target === 'string' ? step.target.trim().toUpperCase() : '';
      let center: Coord | null = null;
      if (tid === 'BASE') {
        center = this.map.base;
      } else if (a.memory.depots[tid]?.built) {
        const d = a.memory.depots[tid]!;
        center = { x: d.x, y: d.y };
      } else if (step.mode === 'take' && a.memory.caches[tid]) {
        const c = a.memory.caches[tid]!;
        center = { x: c.x, y: c.y };
      } else {
        return { goals: [], error: `INVALID supply target: ${tid}` };
      }
      const goals: Coord[] = [center];
      for (const d of [
        { x: 0, y: -1 },
        { x: 1, y: 0 },
        { x: 0, y: 1 },
        { x: -1, y: 0 },
      ]) {
        const nx = center.x + d.x;
        const ny = center.y + d.y;
        if (inBounds(nx, ny)) goals.push({ x: nx, y: ny });
      }
      return { goals };
    }

    if (verb === 'repair') {
      const tid = typeof step.target === 'string' ? step.target.trim().toUpperCase() : '';
      if (a.memory.relays[tid]) {
        const liveR = this.relays.find((r) => r.id === tid);
        if (!liveR || !liveR.built) return { goals: [], error: `INVALID repair: relay ${tid} not built` };
        if (!liveR.jammed) return { goals: [], alreadyComplete: true };
        const goals: Coord[] = [{ x: liveR.x, y: liveR.y }];
        for (const d of [
          { x: 0, y: -1 },
          { x: 1, y: 0 },
          { x: 0, y: 1 },
          { x: -1, y: 0 },
        ]) {
          const nx = liveR.x + d.x;
          const ny = liveR.y + d.y;
          if (inBounds(nx, ny)) goals.push({ x: nx, y: ny });
        }
        return { goals };
      }
      if (a.memory.crossings[tid]) {
        const liveB = this.bridges.get(tid)!;
        if (!liveB.built) return { goals: [], error: `INVALID repair: bridge ${tid} not built` };
        if (liveB.braced) return { goals: [], alreadyComplete: true };
        return { goals: [liveB.abutments[0], liveB.abutments[1]] };
      }
      return { goals: [], error: `INVALID repair target: unknown structure ${tid}` };
    }

    return { goals: [], error: `INVALID verb: ${String(verb)}` };
  }

  private resolveSingleSiteCoord(a: RuntimeAgent, target: PlanStep['target']): Coord | null {
    if (typeof target === 'string') {
      const trimmed = target.trim();
      const upper = trimmed.toUpperCase();
      if (upper === 'HERE') return { x: a.x, y: a.y };
      if (a.memory.overlooks[upper]) {
        const v = a.memory.overlooks[upper]!;
        return { x: v.x, y: v.y };
      }
      const parsed = parseCoordTarget(trimmed);
      if (parsed) return parsed;
      return null;
    }
    return parseCoordTarget(target);
  }

  private resolveNamedOrCoordTarget(a: RuntimeAgent, target: PlanStep['target']): Coord[] | null {
    if (typeof target === 'string') {
      const trimmed = target.trim();
      const upper = trimmed.toUpperCase();
      const lower = trimmed.toLowerCase() as AgentId;
      if (upper === 'BASE') return [{ ...this.map.base }];
      if (upper === 'HERE') return [{ x: a.x, y: a.y }];
      if (a.memory.beacons[upper]) return [{ x: a.memory.beacons[upper]!.x, y: a.memory.beacons[upper]!.y }];
      if (a.memory.crossings[upper]) {
        const c = a.memory.crossings[upper]!;
        return [c.abutments[0], c.abutments[1]];
      }
      if (a.memory.overlooks[upper]) return [{ x: a.memory.overlooks[upper]!.x, y: a.memory.overlooks[upper]!.y }];
      if (a.memory.caches[upper]) return [{ x: a.memory.caches[upper]!.x, y: a.memory.caches[upper]!.y }];
      if (a.memory.relays[upper]) return [{ x: a.memory.relays[upper]!.x, y: a.memory.relays[upper]!.y }];
      if (a.memory.depots[upper]) return [{ x: a.memory.depots[upper]!.x, y: a.memory.depots[upper]!.y }];
      if (AGENT_IDS.includes(lower)) {
        const tm = a.memory.teammates[lower];
        return [{ x: tm.x, y: tm.y }];
      }
      const bounds = parseSectorBounds(upper);
      if (bounds) {
        return [{ x: bounds.x0 + 4, y: bounds.y0 + 4 }];
      }
    }
    const c = parseCoordTarget(target);
    return c ? [c] : null;
  }

  private advanceToNextStep(a: RuntimeAgent, reason?: string): void {
    if (reason) a.lastRoundLog.push(reason);
    a.moveProgress = 0;
    if (a.stepIndex + 1 < a.plan.length) {
      a.stepIndex += 1;
      a.stepDone = false;
      a.lastTargetSignature = JSON.stringify(a.plan[a.stepIndex]);
    } else {
      a.stepDone = true;
      a.activeActionState = 'idle';
    }
  }

  private advanceStepAndMove(
    a: RuntimeAgent,
    round: number,
    trailsAdded: Coord[],
    newlyRevealed: number[],
  ): void {
    // Skip any immediately invalid or already-complete steps (max 2 iterations)
    for (let guard = 0; guard < 2; guard++) {
      if (a.stepDone || a.stepIndex >= a.plan.length) {
        a.activeActionState = 'idle';
        return;
      }
      const step = a.plan[a.stepIndex]!;
      const resolved = this.resolveStepGoals(a, step);
      if (resolved.error) {
        this.invalidActionCount += 1;
        this.advanceToNextStep(a, resolved.error);
        continue;
      }
      if (resolved.alreadyComplete) {
        this.advanceToNextStep(a, `DONE ${step.verb}`);
        continue;
      }

      // Check if already at goal!
      const atGoal = resolved.goals.some((g) => g.x === a.x && g.y === a.y);
      if (atGoal) {
        a.activeTargetCoord = resolved.goals[0];
        if (step.verb === 'move' || step.verb === 'trail') {
          if (step.verb === 'trail') {
            this.maybePaveTile(a, a.x, a.y, trailsAdded);
          }
          this.advanceToNextStep(a, `DONE ${step.verb}`);
          continue;
        }
        if (step.verb === 'explore') {
          this.advanceToNextStep(a, `DONE explore`);
          continue;
        }
        // Already at stationary site — leave for Step 3 / Step 4 this tick!
        return;
      }

      // Need to move along zero-leak knownMap A*
      a.activeTargetCoord = resolved.goals[0];
      const paving = resolved.paving === true;
      const { knownTerrain, knownTrails, knownBridged } = this.getAgentKnownTerrainAndBridges(a);
      const pathRes = findPathKnownMap(
        { x: a.x, y: a.y },
        resolved.goals,
        a.knownMask,
        knownTerrain,
        knownTrails,
        knownBridged,
        paving,
      );
      if (!pathRes || pathRes.path.length === 0) {
        this.advanceToNextStep(a, `BLOCKED ${step.verb} (no known passable path)`);
        continue;
      }

      a.moveProgress += MP_PER_TICK;
      a.activeActionState = paving ? 'trailing' : 'moving';
      if (step.verb === 'explore') {
        a.activityTicks.explore += 1;
        this.totalExploreMoveTicks += 1;
      } else if (paving) {
        a.activityTicks.trail += 1;
      } else if (step.verb === 'supply') {
        a.activityTicks.haulSupply += 1;
      } else if (step.verb === 'build' && (step.kind === 'relay' || step.kind === 'depot')) {
        a.activityTicks.buildRelayDepot += 1;
      } else if (step.verb === 'repair') {
        a.activityTicks.repair += 1;
      } else if (step.verb === 'calibrate' || (step.verb === 'build' && step.kind === 'bridge')) {
        a.activityTicks.syncBridgeCalibrate += 1;
      } else {
        a.activityTicks.explore += 1;
        this.totalExploreMoveTicks += 1;
      }

      // Consume MP step-by-step (up to 2 steps/tick on Trails/Bridges!)
      let path = pathRes.path;
      let pathCursor = 0;
      while (pathCursor < path.length) {
        const nextTile = path[pathCursor]!;
        const nIdx = tileIdx(nextTile.x, nextTile.y);
        const realTerr = this.terrain[nextTile.y]![nextTile.x]!;
        const realBridged = this.bridgedWater[nIdx] === 1;
        const realTrail = this.trails[nIdx] === 1;

        // If stepping into a newly revealed impassable tile, replan cleanly on knownMap!
        const realMp = tileMoveMp(realTerr, realTrail, realBridged, paving);
        if (realMp === null) {
          // Reveal this blocking tile and replan strictly on knownMap
          this.revealAround(a, round, newlyRevealed);
          const refreshed = this.getAgentKnownTerrainAndBridges(a);
          const replan = findPathKnownMap(
            { x: a.x, y: a.y },
            resolved.goals,
            a.knownMask,
            refreshed.knownTerrain,
            refreshed.knownTrails,
            refreshed.knownBridged,
            paving,
          );
          if (!replan || replan.path.length === 0) {
            this.advanceToNextStep(a, `BLOCKED ${step.verb} by terrain at (${nextTile.x},${nextTile.y})`);
            return;
          }
          path = replan.path;
          pathCursor = 0;
          continue;
        }

        if (a.moveProgress < realMp) break;

        // Step onto nextTile!
        a.moveProgress -= realMp;
        a.x = nextTile.x;
        a.y = nextTile.y;
        pathCursor += 1;

        // Cross-Agent Infrastructure ROI accounting!
        if (realTrail && this.trailBuilder[nIdx] !== null && this.trailBuilder[nIdx] !== a.id) {
          const baseMp = realTerr === 'woods' ? 4 : 2;
          this.crossAgentMpSaved += baseMp - 1;
        } else if (realBridged) {
          // Crossing a bridge built by at least one other teammate
          const bridge = this.findBridgeAtWaterTile(nextTile.x, nextTile.y);
          if (bridge && bridge.builders.size > 0 && !(bridge.builders.size === 1 && bridge.builders.has(a.id))) {
            this.crossAgentMpSaved += 3;
          }
        }

        if (paving) {
          this.maybePaveTile(a, a.x, a.y, trailsAdded);
        }

        // Lift Fog of War from new position
        this.revealAround(a, round, newlyRevealed);

        // Check goal arrival
        const reachedNow = resolved.goals.some((g) => g.x === a.x && g.y === a.y);
        if (reachedNow) {
          a.moveProgress = 0; // No MP spill into stationary actions!
          if (step.verb === 'move' || step.verb === 'trail') {
            this.advanceToNextStep(a, `DONE ${step.verb}`);
          } else if (step.verb === 'explore') {
            // Sector explore continues next tick until sector charted
            if (typeof step.target !== 'string' || !parseSectorBounds(step.target)) {
              this.advanceToNextStep(a, `DONE explore`);
            }
          } else {
            a.arrivedThisTick = true; // Stationary action begins on next tick
          }
          return;
        }

        // If newly revealed tiles invalidated remaining cached path, stop & replan next step
        const nextOnPath = path[pathCursor];
        if (nextOnPath) {
          const ni = tileIdx(nextOnPath.x, nextOnPath.y);
          const nt = this.terrain[nextOnPath.y]![nextOnPath.x]!;
          if (a.knownMask[ni] === 1 && tileMoveMp(nt, this.trails[ni] === 1, this.bridgedWater[ni] === 1, paving) === null) {
            const refreshed = this.getAgentKnownTerrainAndBridges(a);
            const replan = findPathKnownMap(
              { x: a.x, y: a.y },
              resolved.goals,
              a.knownMask,
              refreshed.knownTerrain,
              refreshed.knownTrails,
              refreshed.knownBridged,
              paving,
            );
            if (!replan || replan.path.length === 0) {
              this.advanceToNextStep(a, `BLOCKED ${step.verb} by newly revealed terrain`);
              return;
            }
            path = replan.path;
            pathCursor = 0;
          }
        }
      }

      return;
    }
  }

  private maybePaveTile(a: RuntimeAgent, x: number, y: number, trailsAdded: Coord[]): void {
    const i = tileIdx(x, y);
    if (this.trails[i] === 1) return;
    const t = this.terrain[y]![x]!;
    if (t === 'meadow' || t === 'woods') {
      this.trails[i] = 1;
      this.trailBuilder[i] = a.id;
      trailsAdded.push({ x, y });
    }
  }

  private findBridgeAtWaterTile(x: number, y: number): RuntimeBridge | null {
    for (const b of this.bridges.values()) {
      if (b.built && b.waterTiles.some((wt) => wt.x === x && wt.y === y)) return b;
    }
    return null;
  }

  private revealAround(a: RuntimeAgent, round: number, newlyRevealed: number[]): void {
    const t = this.terrain[a.y]![a.x]!;
    const rad = t === 'ridge' ? VISION_RADIUS_RIDGE : VISION_RADIUS_DEFAULT;
    this.revealRadiusForAgent(a, a.x, a.y, rad, round, newlyRevealed);
  }

  private revealRadiusForAgent(
    a: RuntimeAgent,
    cx: number,
    cy: number,
    radius: number,
    round: number,
    newlyRevealed: number[],
  ): void {
    const r = Math.ceil(radius);
    for (let dy = -r; dy <= r; dy++) {
      const ny = cy + dy;
      if (ny < 0 || ny >= MAP_HEIGHT) continue;
      for (let dx = -r; dx <= r; dx++) {
        const nx = cx + dx;
        if (nx < 0 || nx >= MAP_WIDTH) continue;
        if (dx * dx + dy * dy <= radius * radius + 1e-6) {
          const i = tileIdx(nx, ny);
          if (a.knownMask[i] === 0) {
            a.knownMask[i] = 1;
            newlyRevealed.push(i);
            this.sumAgentTileReveals += 1;
            this.globalEverRevealed[i] = 1;
          }
        }
      }
    }
    this.syncKnownEntitiesInMask(a, round);
  }

  private syncKnownEntitiesInMask(a: RuntimeAgent, round: number): void {
    for (const b of this.beacons.values()) {
      if (a.knownMask[tileIdx(b.x, b.y)] === 1) {
        a.memory.beacons[b.id] = {
          id: b.id,
          tier: b.tier,
          x: b.x,
          y: b.y,
          basinWave: b.basinWave,
          state: b.state,
          progress: b.progress,
          maxProgress: b.maxProgress,
          seenRound: round,
        };
      }
    }
    for (const c of this.bridges.values()) {
      const seen =
        c.waterTiles.some((wt) => a.knownMask[tileIdx(wt.x, wt.y)] === 1) ||
        a.knownMask[tileIdx(c.abutments[0].x, c.abutments[0].y)] === 1 ||
        a.knownMask[tileIdx(c.abutments[1].x, c.abutments[1].y)] === 1;
      if (seen) {
        // Also mark crossing tiles & abutments known once crossing is spotted
        a.memory.crossings[c.crossingId] = {
          id: c.crossingId,
          width: c.width,
          waterTiles: c.waterTiles,
          abutments: c.abutments,
          built: c.built,
          braced: c.braced,
          washedOut: c.washedOut,
          progress: c.progress,
          maxProgress: c.maxProgress,
          seenRound: round,
        };
      }
    }
    for (const v of this.map.overlooks) {
      if (a.knownMask[tileIdx(v.x, v.y)] === 1) {
        a.memory.overlooks[v.id] = { id: v.id, x: v.x, y: v.y, seenRound: round };
      }
    }
    for (const c of this.caches.values()) {
      if (a.knownMask[tileIdx(c.x, c.y)] === 1) {
        a.memory.caches[c.id] = { id: c.id, x: c.x, y: c.y, stock: c.stock, seenRound: round };
      }
    }
    for (const r of this.relays) {
      if (a.knownMask[tileIdx(r.x, r.y)] === 1) {
        a.memory.relays[r.id] = {
          id: r.id,
          x: r.x,
          y: r.y,
          onRidge: r.onRidge,
          built: r.built,
          progress: r.progress,
          jammed: r.jammed,
          seenRound: round,
        };
      }
    }
    for (const d of this.depots) {
      if (a.knownMask[tileIdx(d.x, d.y)] === 1) {
        a.memory.depots[d.id] = {
          id: d.id,
          x: d.x,
          y: d.y,
          stock: d.stock,
          built: d.built,
          progress: d.progress,
          seenRound: round,
        };
      }
    }
    // Update teammates currently in direct vision radius
    const visRad = this.terrain[a.y]![a.x] === 'ridge' ? VISION_RADIUS_RIDGE : VISION_RADIUS_DEFAULT;
    for (const otherId of AGENT_IDS) {
      const o = this.agents[otherId];
      if (euclid(a, o) <= visRad + 1e-9) {
        a.memory.teammates[otherId] = {
          id: otherId,
          x: o.x,
          y: o.y,
          supply: o.supply,
          lastPlanSummary: o.lastPlanSummary,
          seenRound: round,
        };
      }
    }
  }

  private executeSupplyStep(
    a: RuntimeAgent,
    step: PlanStep,
    round: number,
    events: TickFrame['events'],
  ): void {
    const tid = typeof step.target === 'string' ? step.target.trim().toUpperCase() : '';
    const reqAmount = step.amount !== undefined && step.amount > 0 ? Math.floor(step.amount) : undefined;
    a.activityTicks.haulSupply += 1;

    if (step.mode === 'take') {
      const room = CARRY_CAP - a.supply;
      if (room <= 0) {
        this.advanceToNextStep(a, `DONE supply take (pack full)`);
        return;
      }
      if (tid === 'BASE' && manhattan(a, this.map.base) <= 1) {
        const take = Math.min(room, reqAmount ?? room);
        a.supply = (a.supply + take) as 0 | 1 | 2;
        this.netBaseIssued += take;
        this.advanceToNextStep(a, `DONE took ${take} from BASE`);
        return;
      }
      const depot = this.depots.find((d) => d.id === tid && d.built && manhattan(a, d) <= 1);
      if (depot) {
        const take = Math.min(room, reqAmount ?? room, depot.stock);
        if (take > 0) {
          depot.stock -= take;
          a.supply = (a.supply + take) as 0 | 1 | 2;
          for (let k = 0; k < take; k++) {
            const dep = depot.kitDepositors.shift();
            if (dep && dep !== a.id) this.depotRelayedKits += 1;
          }
          this.syncKnownEntitiesInMask(a, round);
          this.advanceToNextStep(a, `DONE took ${take} from ${depot.id}`);
        } else {
          this.advanceToNextStep(a, `BLOCKED ${depot.id} empty`);
        }
        return;
      }
      const cache = this.caches.get(tid);
      if (cache && manhattan(a, cache) <= 1) {
        const take = Math.min(room, reqAmount ?? room, cache.stock);
        if (take > 0) {
          cache.stock -= take;
          a.supply = (a.supply + take) as 0 | 1 | 2;
          this.syncKnownEntitiesInMask(a, round);
          events.push({
            salience: 1,
            kind: 'cache_looted',
            caption: `${AGENT_NAMES[a.id]} recovered ${take} kit${take > 1 ? 's' : ''} from Cache ${cache.id}.`,
            coord: { x: cache.x, y: cache.y },
          });
          this.advanceToNextStep(a, `DONE took ${take} from ${cache.id}`);
        } else {
          this.advanceToNextStep(a, `BLOCKED ${cache.id} empty`);
        }
        return;
      }
    } else if (step.mode === 'drop') {
      if (a.supply <= 0) {
        this.advanceToNextStep(a, `DONE supply drop (empty)`);
        return;
      }
      if (tid === 'BASE' && manhattan(a, this.map.base) <= 1) {
        const drop = Math.min(a.supply, reqAmount ?? a.supply);
        a.supply = (a.supply - drop) as 0 | 1 | 2;
        this.netBaseIssued -= drop;
        this.advanceToNextStep(a, `DONE returned ${drop} to BASE`);
        return;
      }
      const depot = this.depots.find((d) => d.id === tid && d.built && manhattan(a, d) <= 1);
      if (depot) {
        const space = DEPOT_CAP - depot.stock;
        const drop = Math.min(a.supply, reqAmount ?? a.supply, space);
        if (drop > 0) {
          depot.stock += drop;
          a.supply = (a.supply - drop) as 0 | 1 | 2;
          for (let k = 0; k < drop; k++) depot.kitDepositors.push(a.id);
          this.syncKnownEntitiesInMask(a, round);
          events.push({
            salience: 1,
            kind: 'depot_stocked',
            caption: `${AGENT_NAMES[a.id]} stocked ${drop} kit${drop > 1 ? 's' : ''} at Depot ${depot.id} (${depot.stock}/${DEPOT_CAP}).`,
            coord: { x: depot.x, y: depot.y },
          });
          this.advanceToNextStep(a, `DONE dropped ${drop} at ${depot.id}`);
        } else {
          this.advanceToNextStep(a, `BLOCKED ${depot.id} full`);
        }
        return;
      }
    }
  }

  private adjacentBuiltDepots(siteCoords: readonly Coord[]): RuntimeDepot[] {
    return this.depots
      .filter((d) => d.built && siteCoords.some((c) => manhattan(d, c) <= 1))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  private getPooledSupply(slotAgents: readonly RuntimeAgent[], siteCoords: readonly Coord[]): number {
    let total = 0;
    for (const a of slotAgents) total += a.supply;
    for (const d of this.adjacentBuiltDepots(siteCoords)) total += d.stock;
    return total;
  }

  /**
   * Atomic completion-only supply deduction (Section 4.2 exact deterministic order):
   * (1) adjacent Depots lexicographically, (2) slot agents evenly, odd remainder from higher supply / lexicographic ID.
   */
  private deductSupplyAtomically(
    cost: number,
    slotAgents: readonly RuntimeAgent[],
    siteCoords: readonly Coord[],
  ): void {
    let rem = cost;
    const adjDepots = this.adjacentBuiltDepots(siteCoords);
    for (const d of adjDepots) {
      if (rem <= 0) break;
      const take = Math.min(d.stock, rem);
      d.stock -= take;
      rem -= take;
      for (let k = 0; k < take; k++) {
        const dep = d.kitDepositors.shift();
        if (dep && !slotAgents.some((sa) => sa.id === dep)) {
          this.depotRelayedKits += 1;
        }
      }
    }
    if (rem > 0) {
      if (slotAgents.length === 1) {
        const a = slotAgents[0]!;
        a.supply = (a.supply - rem) as 0 | 1 | 2;
        rem = 0;
      } else if (slotAgents.length >= 2) {
        const ordered = slotAgents
          .slice(0, 2)
          .sort((u, v) => (v.supply !== u.supply ? v.supply - u.supply : u.id.localeCompare(v.id)));
        const first = ordered[0]!;
        const second = ordered[1]!;
        const firstShare = Math.min(first.supply, Math.ceil(rem / 2));
        first.supply = (first.supply - firstShare) as 0 | 1 | 2;
        rem -= firstShare;
        const secondShare = Math.min(second.supply, rem);
        second.supply = (second.supply - secondShare) as 0 | 1 | 2;
        rem -= secondShare;
        if (rem > 0) {
          first.supply = (first.supply - rem) as 0 | 1 | 2;
          rem = 0;
        }
      }
    }
    if (rem !== 0) {
      throw new Error(`Atomic supply deduction mismatch: rem=${rem}`);
    }
    this.totalConsumedByBuilds += cost;
  }

  private executeStationaryWork(
    round: number,
    events: TickFrame['events'],
    perAgentRevealed: Record<string, number[]>,
  ): TickFrame['syncHolds'] {
    const syncHolds: TickFrame['syncHolds'] = [];
    this.liveReadyBySite = {};

    // Group stationary-ready agents by site
    const bridgeWorkers = new Map<string, RuntimeAgent[]>();
    const beaconWorkers = new Map<string, RuntimeAgent[]>();
    const relayBuilders: { agent: RuntimeAgent; coord: Coord }[] = [];
    const depotBuilders: { agent: RuntimeAgent; coord: Coord }[] = [];
    const repairWorkers: { agent: RuntimeAgent; targetId: string }[] = [];

    for (const id of AGENT_IDS) {
      const a = this.agents[id];
      if (a.staggerTicks > 0 || a.stepDone || a.arrivedThisTick) continue;
      const step = a.plan[a.stepIndex];
      if (!step) continue;

      if (step.verb === 'build' && step.kind === 'bridge') {
        const cid = typeof step.target === 'string' ? step.target.trim().toUpperCase() : '';
        const b = this.bridges.get(cid);
        if (
          b &&
          !b.built &&
          ((a.x === b.abutments[0].x && a.y === b.abutments[0].y) ||
            (a.x === b.abutments[1].x && a.y === b.abutments[1].y))
        ) {
          const list = bridgeWorkers.get(cid) ?? [];
          list.push(a);
          bridgeWorkers.set(cid, list);
        }
      } else if (step.verb === 'calibrate') {
        const bid = typeof step.target === 'string' ? step.target.trim().toUpperCase() : '';
        const b = this.beacons.get(bid);
        if (b && !b.calibrated && b.state === 'dormant' && manhattan(a, b) <= 1) {
          const list = beaconWorkers.get(bid) ?? [];
          list.push(a);
          beaconWorkers.set(bid, list);
        }
      } else if (step.verb === 'build' && step.kind === 'relay') {
        const c = this.resolveSingleSiteCoord(a, step.target);
        if (c && a.x === c.x && a.y === c.y) {
          relayBuilders.push({ agent: a, coord: c });
        }
      } else if (step.verb === 'build' && step.kind === 'depot') {
        const c = this.resolveSingleSiteCoord(a, step.target);
        if (c && a.x === c.x && a.y === c.y) {
          depotBuilders.push({ agent: a, coord: c });
        }
      } else if (step.verb === 'repair') {
        const tid = typeof step.target === 'string' ? step.target.trim().toUpperCase() : '';
        const rel = this.relays.find((r) => r.id === tid && r.built && r.jammed);
        if (rel && manhattan(a, rel) <= 1) {
          repairWorkers.push({ agent: a, targetId: tid });
        } else {
          const br = this.bridges.get(tid);
          if (
            br &&
            br.built &&
            !br.braced &&
            ((a.x === br.abutments[0].x && a.y === br.abutments[0].y) ||
              (a.x === br.abutments[1].x && a.y === br.abutments[1].y))
          ) {
            repairWorkers.push({ agent: a, targetId: tid });
          }
        }
      }
    }

    // 4a. Process River Bridges in canonical ID order
    for (const cid of Array.from(bridgeWorkers.keys()).sort()) {
      const br = this.bridges.get(cid)!;
      const spec = BRIDGE_COSTS[br.width];
      const candidates = bridgeWorkers.get(cid)!;
      const slotted = candidates.slice(0, spec.agents);
      this.liveReadyBySite[cid] = slotted.map((a) => a.id);

      const siteCoords = [br.abutments[0], br.abutments[1]];
      const pooled = this.getPooledSupply(slotted, siteCoords);
      const canWork = slotted.length >= spec.agents && pooled >= spec.supply;

      for (const a of candidates) {
        a.activityTicks.syncBridgeCalibrate += 1;
        a.activeActionState = canWork && slotted.includes(a) ? 'building' : 'ready_hold';
      }

      if (spec.agents === 2) {
        if (canWork) this.jointWorkTicks += 2;
        else this.readyHoldWaitTicks += slotted.length;
      }

      const midTile = br.waterTiles[0]!;
      syncHolds.push({
        siteId: cid,
        siteKind: 'bridge',
        x: midTile.x,
        y: midTile.y,
        slots: slotted.map((a, idx) => ({ slot: idx as 0 | 1, agentId: a.id })),
        progress: br.progress,
        maxProgress: br.maxProgress,
      });

      if (canWork) {
        br.progress += 1;
        br.workedThisRound = true;
        if (br.progress >= br.maxProgress) {
          this.deductSupplyAtomically(spec.supply, slotted, siteCoords);
          br.built = true;
          br.washedOut = false;
          br.braced = false;
          br.progress = br.maxProgress;
          br.builders = new Set(slotted.map((a) => a.id));
          for (const wt of br.waterTiles) this.bridgedWater[tileIdx(wt.x, wt.y)] = 1;
          const names = slotted.map((a) => AGENT_NAMES[a.id]).join(' & ');
          events.push({
            salience: 3,
            kind: 'bridge_completed',
            caption: `${names} completed ${br.width === 2 ? 'Main Bridge' : 'Ford Bridge'} ${cid}.`,
            coord: { ...midTile },
          });
          for (const a of candidates) {
            this.syncKnownEntitiesInMask(a, round);
            this.advanceToNextStep(a, `DONE bridge ${cid}`);
          }
        }
      }
    }

    // 4b. Process Beacon Calibrations in canonical ID order
    for (const bid of Array.from(beaconWorkers.keys()).sort()) {
      const b = this.beacons.get(bid)!;
      const spec = BEACON_COSTS[b.tier];
      const candidates = beaconWorkers.get(bid)!;
      const slotted = candidates.slice(0, spec.agents);
      this.liveReadyBySite[bid] = slotted.map((a) => a.id);

      const siteCoords = [{ x: b.x, y: b.y }];
      const pooled = this.getPooledSupply(slotted, siteCoords);
      const canWork = slotted.length >= spec.agents && pooled >= spec.supply;

      for (const a of candidates) {
        a.activityTicks.syncBridgeCalibrate += 1;
        a.activeActionState = canWork && slotted.includes(a) ? 'calibrating' : 'ready_hold';
      }

      if (spec.agents === 2) {
        if (canWork) this.jointWorkTicks += 2;
        else this.readyHoldWaitTicks += slotted.length;
      }

      syncHolds.push({
        siteId: bid,
        siteKind: 'beacon',
        x: b.x,
        y: b.y,
        slots: slotted.map((a, idx) => ({ slot: idx as 0 | 1, agentId: a.id })),
        progress: b.progress,
        maxProgress: b.maxProgress,
      });

      if (canWork) {
        b.progress += 1;
        b.workedThisRound = true;
        if (b.progress >= b.maxProgress) {
          this.deductSupplyAtomically(spec.supply, slotted, siteCoords);
          b.calibrated = true;
          b.progress = b.maxProgress;
          const names = slotted.map((a) => AGENT_NAMES[a.id]).join(' & ');
          events.push({
            salience: 2,
            kind: 'beacon_calibrated',
            caption: `${names} calibrated Tier-${b.tier} Beacon ${bid} (pylon raised).`,
            coord: { x: b.x, y: b.y },
          });
          for (const a of candidates) {
            this.syncKnownEntitiesInMask(a, round);
            this.advanceToNextStep(a, `DONE calibrate ${bid}`);
          }
        }
      }
    }

    // 4c. Process 1-Agent Relays (dedupe by coord)
    const handledRelayCoord = new Set<string>();
    for (const { agent: a, coord } of relayBuilders) {
      const key = `${coord.x},${coord.y}`;
      if (handledRelayCoord.has(key)) continue;
      handledRelayCoord.add(key);

      let rel = this.relays.find((r) => r.x === coord.x && r.y === coord.y);
      if (rel?.built) {
        this.advanceToNextStep(a, `DONE relay ${rel.id} already built`);
        continue;
      }
      const pooled = this.getPooledSupply([a], [coord]);
      if (pooled < RELAY_COST.supply) {
        a.activeActionState = 'ready_hold';
        continue;
      }
      if (!rel) {
        rel = {
          id: `R${this.nextRelayNum++}`,
          x: coord.x,
          y: coord.y,
          onRidge: this.terrain[coord.y]![coord.x] === 'ridge',
          built: false,
          progress: 0,
          jammed: false,
          repairProgress: 0,
          workedThisRound: false,
          builder: a.id,
        };
        this.relays.push(rel);
      }
      a.activityTicks.buildRelayDepot += 1;
      a.activeActionState = 'building';
      rel.progress += 1;
      rel.workedThisRound = true;
      if (rel.progress >= RELAY_COST.duration) {
        this.deductSupplyAtomically(RELAY_COST.supply, [a], [coord]);
        rel.built = true;
        rel.progress = RELAY_COST.duration;
        // Persistent relay vision reveal
        this.revealRadiusForAgent(a, rel.x, rel.y, VISION_RADIUS_RELAY, round, perAgentRevealed[a.id]!);
        events.push({
          salience: 2,
          kind: 'relay_built',
          caption: `${AGENT_NAMES[a.id]} raised ${rel.onRidge ? 'Ridge' : 'Valley'} Relay ${rel.id} (R=${rel.onRidge ? 12 : 8}).`,
          coord: { x: rel.x, y: rel.y },
        });
        this.advanceToNextStep(a, `DONE built ${rel.id}`);
      }
    }

    // 4d. Process 1-Agent Field Depots
    const handledDepotCoord = new Set<string>();
    for (const { agent: a, coord } of depotBuilders) {
      const key = `${coord.x},${coord.y}`;
      if (handledDepotCoord.has(key)) continue;
      handledDepotCoord.add(key);

      let dep = this.depots.find((d) => d.x === coord.x && d.y === coord.y);
      if (dep?.built) {
        this.advanceToNextStep(a, `DONE depot ${dep.id} already built`);
        continue;
      }
      const pooled = this.getPooledSupply([a], [coord]);
      if (pooled < DEPOT_COST.supply) {
        a.activeActionState = 'ready_hold';
        continue;
      }
      if (!dep) {
        dep = {
          id: `D${this.nextDepotNum++}`,
          x: coord.x,
          y: coord.y,
          stock: 0,
          built: false,
          progress: 0,
          workedThisRound: false,
          builder: a.id,
          kitDepositors: [],
        };
        this.depots.push(dep);
      }
      a.activityTicks.buildRelayDepot += 1;
      a.activeActionState = 'building';
      dep.progress += 1;
      dep.workedThisRound = true;
      if (dep.progress >= DEPOT_COST.duration) {
        this.deductSupplyAtomically(DEPOT_COST.supply, [a], [coord]);
        dep.built = true;
        dep.progress = DEPOT_COST.duration;
        this.syncKnownEntitiesInMask(a, round);
        events.push({
          salience: 2,
          kind: 'depot_built',
          caption: `${AGENT_NAMES[a.id]} established Field Depot ${dep.id} (cap ${DEPOT_CAP}).`,
          coord: { x: dep.x, y: dep.y },
        });
        this.advanceToNextStep(a, `DONE built ${dep.id}`);
      }
    }

    // 4e. Process 1-Agent Repairs / Proactive Bridge Bracing
    const handledRepairTarget = new Set<string>();
    for (const { agent: a, targetId } of repairWorkers) {
      if (handledRepairTarget.has(targetId)) continue;
      handledRepairTarget.add(targetId);

      a.activityTicks.repair += 1;
      a.activeActionState = 'repairing';

      const rel = this.relays.find((r) => r.id === targetId && r.built && r.jammed);
      if (rel) {
        rel.repairProgress += 1;
        if (rel.repairProgress >= REPAIR_RELAY_DURATION) {
          rel.jammed = false;
          rel.repairProgress = 0;
          this.stormRepairedRelays += 1;
          this.syncKnownEntitiesInMask(a, round);
          events.push({
            salience: 2,
            kind: 'relay_repaired',
            caption: `${AGENT_NAMES[a.id]} restored jammed Relay ${rel.id} — signal back online.`,
            coord: { x: rel.x, y: rel.y },
          });
          this.advanceToNextStep(a, `DONE repaired ${rel.id}`);
        }
        continue;
      }

      const br = this.bridges.get(targetId);
      if (br && br.built && !br.braced) {
        br.braceProgress += 1;
        if (br.braceProgress >= BRACE_BRIDGE_DURATION) {
          br.braced = true;
          br.bracedBeforeStorm = true;
          br.braceProgress = 0;
          this.syncKnownEntitiesInMask(a, round);
          events.push({
            salience: 2,
            kind: 'bridge_braced',
            caption: `${AGENT_NAMES[a.id]} reinforced Bridge ${br.crossingId} with steel trusses (storm-proof).`,
            coord: { ...br.waterTiles[0]! },
          });
          this.advanceToNextStep(a, `DONE braced ${br.crossingId}`);
        }
      }
    }

    return syncHolds;
  }

  private recomputeRadioAndBeacons(events: TickFrame['events']) {
    const agentPositions = {} as Record<AgentId, { x: number; y: number }>;
    for (const id of AGENT_IDS) {
      agentPositions[id] = { x: this.agents[id].x, y: this.agents[id].y };
    }
    const topo = computeRadioTopology(
      this.map.base,
      this.relays,
      Array.from(this.beacons.values()),
      agentPositions,
    );

    this.liveBaseMeshIds = topo.baseMeshIds;

    let onlineCount = 0;
    for (const b of this.beacons.values()) {
      if (b.state !== 'submerged') {
        const linked = topo.linkedBeaconIds.has(b.id);
        if (b.calibrated && linked) {
          b.state = 'online';
          onlineCount += 1;
          if (!b.bonusAwarded) {
            b.bonusAwarded = true;
            this.uniqueBeaconsActivated += 1;
            const bonus = BEACON_BONUSES[b.tier];
            this.score += bonus;
            events.push({
              salience: 3,
              kind: 'beacon_online',
              caption: `Tier-${b.tier} Beacon ${b.id} snapped ONLINE (+${bonus} pts, +${BEACON_RATES[b.tier]}/t)!`,
              coord: { x: b.x, y: b.y },
            });
          }
        } else if (b.calibrated) {
          b.state = 'calibrated_offline';
        } else {
          b.state = 'dormant';
        }
      }
    }
    this.onlineBeacons = onlineCount;

    for (const id of AGENT_IDS) {
      const a = this.agents[id];
      a.radioStatus = topo.agentRadioStatus[id];
      a.connectedTeammates = topo.agentConnectedTeammates[id];
      a.inBaseMesh = topo.agentInBaseMesh[id];
    }

    return topo;
  }

  private applyMeltwaterSurge(wave: 1 | 2, events: TickFrame['events']): void {
    let submergedBeacons: string[] = [];
    for (let y = 0; y < MAP_HEIGHT; y++) {
      for (let x = 0; x < MAP_WIDTH; x++) {
        if (this.terrain[y]![x] === 'floodplain' && this.map.basinWave[y]![x] === wave) {
          this.terrain[y]![x] = 'water';
        }
      }
    }

    for (const b of this.beacons.values()) {
      if (b.basinWave === wave && !b.calibrated && b.state !== 'submerged') {
        b.state = 'submerged';
        b.progress = 0;
        submergedBeacons.push(b.id);
      }
    }

    // Push out any Ranger standing on newly flooded water
    for (const id of AGENT_IDS) {
      const a = this.agents[id];
      const i = tileIdx(a.x, a.y);
      if (this.terrain[a.y]![a.x] === 'water' && this.bridgedWater[i] === 0) {
        const safe = findNearestDryPassable({ x: a.x, y: a.y }, this.terrain, this.bridgedWater);
        a.x = safe.x;
        a.y = safe.y;
        a.staggerTicks = 2;
        a.moveProgress = 0;
        a.lastRoundLog.push(`SURGE#${wave} washed you to dry ground (${safe.x},${safe.y}) [2t stagger]`);
      }
    }

    const msg =
      submergedBeacons.length > 0
        ? `Meltwater Surge #${wave} flooded the basin — uncalibrated Beacon${submergedBeacons.length > 1 ? 's' : ''} ${submergedBeacons.join(', ')} submerged!`
        : `Meltwater Surge #${wave} flooded the basin — all calibrated pylons stood dry above the tide!`;
    events.push({
      salience: 3,
      kind: 'surge_hit',
      caption: msg,
    });
  }

  private applyStormStrike(
    stormIndex: 1 | 2 | 3,
    corridor: { axis: 'x' | 'y'; min: number; max: number },
    events: TickFrame['events'],
  ): void {
    const jammedIds: string[] = [];
    const washedIds: string[] = [];
    const savedIds: string[] = [];

    for (const r of this.relays) {
      if (r.built && !r.jammed && inStormCorridor({ x: r.x, y: r.y }, corridor)) {
        r.jammed = true;
        r.repairProgress = 0;
        jammedIds.push(r.id);
        this.stormJammedRelays += 1;
      }
    }

    for (const br of this.bridges.values()) {
      if (!br.built) continue;
      if (br.waterTiles.some((wt) => inStormCorridor(wt, corridor))) {
        this.stormThreatenedBridges += 1;
        if (br.braced) {
          savedIds.push(br.crossingId);
          this.stormBracedBridges += 1;
        } else {
          br.built = false;
          br.washedOut = true;
          br.progress = 0;
          br.braceProgress = 0;
          for (const wt of br.waterTiles) this.bridgedWater[tileIdx(wt.x, wt.y)] = 0;
          washedIds.push(br.crossingId);
          // Push any ranger standing on washed-out bridge tile to nearest dry abutment
          for (const id of AGENT_IDS) {
            const a = this.agents[id];
            if (br.waterTiles.some((wt) => wt.x === a.x && wt.y === a.y)) {
              const safe = findNearestDryPassable({ x: a.x, y: a.y }, this.terrain, this.bridgedWater);
              a.x = safe.x;
              a.y = safe.y;
              a.staggerTicks = 2;
              a.moveProgress = 0;
            }
          }
        }
      }
    }

    const parts: string[] = [];
    if (jammedIds.length) parts.push(`jammed ${jammedIds.join(', ')}`);
    if (washedIds.length) parts.push(`washed out unbraced ${washedIds.join(', ')}`);
    if (savedIds.length) parts.push(`braced ${savedIds.join(', ')} held firm`);
    events.push({
      salience: 3,
      kind: 'storm_hit',
      caption: `Storm #${stormIndex} swept ${corridor.axis}=${corridor.min}..${corridor.max}${parts.length ? `: ${parts.join('; ')}` : ' — no structures in path'}.`,
    });
  }

  private executeTick10CommsSync(
    round: number,
    topo: ReturnType<typeof computeRadioTopology>,
    meshRevealed: number[],
  ): { meshMergedAgents: string[]; radioPulses: TickFrame['radioPulses'] } {
    const meshMergedAgents: string[] = [];
    const radioPulses: TickFrame['radioPulses'] = [];

    for (const comp of topo.commsComponents) {
      const hasBase = comp.some((id) => this.agents[id].inBaseMesh);

      // 1. Cartography Auto-Sync across component (and Base Expedition Archive if hasBase)
      const unionMask = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);
      if (hasBase) {
        for (let i = 0; i < unionMask.length; i++) {
          if (this.meshFogMask[i] === 1) unionMask[i] = 1;
        }
      }
      for (const id of comp) {
        const mask = this.agents[id].knownMask;
        for (let i = 0; i < unionMask.length; i++) {
          if (mask[i] === 1) unionMask[i] = 1;
        }
      }

      if (hasBase) {
        for (const id of comp) {
          const a = this.agents[id];
          let contributedNewToMesh = false;
          for (let i = 0; i < unionMask.length; i++) {
            if (a.knownMask[i] === 1 && this.meshFogMask[i] === 0) {
              contributedNewToMesh = true;
              break;
            }
          }
          if (contributedNewToMesh) meshMergedAgents.push(id);
        }
        for (let i = 0; i < unionMask.length; i++) {
          if (unionMask[i] === 1 && this.meshFogMask[i] === 0) {
            this.meshFogMask[i] = 1;
            meshRevealed.push(i);
          }
        }
      }

      // Apply merged mask & freshest entity snapshots to every agent in component
      for (const id of comp) {
        const a = this.agents[id];
        a.knownMask.set(unionMask);
        this.syncKnownEntitiesInMask(a, round);
        // Share live positions/supply/plans of everyone in this connected component
        for (const otherId of comp) {
          const o = this.agents[otherId];
          a.memory.teammates[otherId] = {
            id: otherId,
            x: o.x,
            y: o.y,
            supply: o.supply,
            lastPlanSummary: o.lastPlanSummary,
            seenRound: round,
          };
        }
      }

      // 2. Radio Message Delivery & 1-Slot Isolation-Only Outbox (`#178 #4`)
      if (this.config.noRadio) {
        for (const id of comp) {
          this.agents[id].pendingRadioText = null;
          this.agents[id].offgridOutbox = null;
        }
        continue;
      }

      if (comp.length === 1) {
        // Completely isolated: retain latest message in 1-slot offgridOutbox
        const a = this.agents[comp[0]!];
        if (a.pendingRadioText) {
          a.offgridOutbox = {
            from: a.id,
            round,
            pos: { x: a.x, y: a.y },
            text: a.pendingRadioText,
          };
          a.pendingRadioText = null;
        }
      } else {
        // Connected to >= 1 teammate: flush any buffered outbox + deliver current round radio
        for (const senderId of comp) {
          const sender = this.agents[senderId];
          const toDeliver: RadioMessage[] = [];
          if (sender.offgridOutbox) {
            toDeliver.push(sender.offgridOutbox);
            sender.offgridOutbox = null;
          }
          if (sender.pendingRadioText) {
            toDeliver.push({
              from: sender.id,
              round,
              pos: { x: sender.x, y: sender.y },
              text: sender.pendingRadioText,
            });
            sender.pendingRadioText = null;
          }
          const recipients = comp.filter((o) => o !== senderId);
          for (const msg of toDeliver) {
            for (const rId of recipients) {
              this.agents[rId].inbox.push(msg);
              if (this.agents[rId].inbox.length > 20) {
                this.agents[rId].inbox.shift();
              }
            }
            radioPulses.push({
              fromAgent: senderId,
              toAgents: recipients,
              text: msg.text,
            });
          }
        }
      }
    }

    return { meshMergedAgents, radioPulses };
  }

  private assertInvariants(): void {
    // 1. Exact Integer Supply Conservation Law
    let rangerSum = 0;
    for (const id of AGENT_IDS) {
      const a = this.agents[id];
      if (!inBounds(a.x, a.y)) {
        throw new Error(`Bounds violation: ${id} at (${a.x},${a.y})`);
      }
      const terr = this.terrain[a.y]![a.x]!;
      const bridged = this.bridgedWater[tileIdx(a.x, a.y)] === 1;
      if (!bridged && (terr === 'water' || terr === 'cliff')) {
        throw new Error(`Passability violation: ${id} standing on ${terr} at (${a.x},${a.y})`);
      }
      if (a.supply < 0 || a.supply > CARRY_CAP || !Number.isInteger(a.supply)) {
        throw new Error(`Supply bound violation: ${id} supply=${a.supply}`);
      }
      rangerSum += a.supply;
    }

    let depotSum = 0;
    for (const d of this.depots) {
      if (d.stock < 0 || d.stock > DEPOT_CAP || !Number.isInteger(d.stock)) {
        throw new Error(`Depot cap violation: ${d.id} stock=${d.stock}`);
      }
      depotSum += d.stock;
    }

    let cacheSum = 0;
    for (const c of this.caches.values()) {
      if (c.stock < 0 || c.stock > 4 || !Number.isInteger(c.stock)) {
        throw new Error(`Cache cap violation: ${c.id} stock=${c.stock}`);
      }
      cacheSum += c.stock;
    }

    const lhs = 10 + this.netBaseIssued + 12;
    const rhs = rangerSum + depotSum + cacheSum + this.totalConsumedByBuilds;
    const err = Math.abs(lhs - rhs);
    if (err > this.maxSupplyConservationError) this.maxSupplyConservationError = err;
    if (err !== 0) {
      throw new Error(
        `Supply conservation violation at tick ${this.tick}: LHS=${lhs} (10 + ${this.netBaseIssued} + 12) !== RHS=${rhs} (rangers=${rangerSum} depots=${depotSum} caches=${cacheSum} consumed=${this.totalConsumedByBuilds})`,
      );
    }
  }

  private buildTelegraphs(round: number): TickFrame['telegraphs'] {
    if (this.config.staticWorld) return [];
    const out: TickFrame['telegraphs'] = [];

    for (const s of this.map.surges) {
      const roundsLeft = s.round - round;
      if (roundsLeft >= 0 && roundsLeft <= 2) {
        const affectedIds = Array.from(this.beacons.values())
          .filter((b) => b.basinWave === s.wave && !b.calibrated && b.state !== 'submerged')
          .map((b) => b.id);
        out.push({
          kind: 'surge',
          waveOrIndex: s.wave,
          roundsLeft: roundsLeft as 0 | 1 | 2,
          affectedIds,
        });
      }
    }

    for (const st of this.map.storms) {
      const roundsLeft = st.strikeRound - round;
      if (roundsLeft >= 0 && roundsLeft <= 2) {
        const affectedIds: string[] = [];
        for (const r of this.relays) {
          if (r.built && !r.jammed && inStormCorridor({ x: r.x, y: r.y }, st.corridor)) {
            affectedIds.push(r.id);
          }
        }
        for (const br of this.bridges.values()) {
          if (br.built && !br.braced && br.waterTiles.some((wt) => inStormCorridor(wt, st.corridor))) {
            affectedIds.push(br.crossingId);
          }
        }
        out.push({
          kind: 'storm',
          waveOrIndex: st.index,
          roundsLeft: roundsLeft as 0 | 1 | 2,
          corridor: { ...st.corridor },
          affectedIds,
        });
      }
    }
    return out;
  }

  private buildTickFrame(
    tick: number,
    round: number,
    trailsAdded: Coord[],
    radioEdges: TickFrame['radioEdges'],
    radioPulses: TickFrame['radioPulses'],
    syncHolds: TickFrame['syncHolds'],
    perAgentRevealed: Record<string, number[]>,
    meshMergedAgents: string[],
    meshRevealed: number[],
    events: TickFrame['events'],
  ): TickFrame {
    const orsRef = this.config.orsReferenceScore;
    return {
      type: 'tick',
      tick,
      round,
      score: this.score,
      orsPct: orsRef > 0 ? Number(((this.score / orsRef) * 100).toFixed(2)) : 0,
      onlineBeacons: this.onlineBeacons,
      agents: AGENT_IDS.map((id) => {
        const a = this.agents[id];
        const step = a.stepDone ? undefined : a.plan[a.stepIndex];
        return {
          id,
          x: a.x,
          y: a.y,
          supply: a.supply,
          intentVerb: step?.verb ?? 'idle',
          actionState: a.activeActionState,
          inMesh: a.inBaseMesh,
          radioStatus: a.radioStatus,
          offgridQueueCount: a.offgridOutbox ? 1 : 0,
          ...(a.activeTargetCoord ? { targetCoord: { ...a.activeTargetCoord } } : {}),
        };
      }),
      trailsAdded,
      bridges: Array.from(this.bridges.values()).map((b) => ({
        crossingId: b.crossingId,
        progress: b.progress,
        maxProgress: b.maxProgress,
        built: b.built,
        braced: b.braced,
        washedOut: b.washedOut,
      })),
      relays: this.relays.map((r) => ({
        id: r.id,
        x: r.x,
        y: r.y,
        onRidge: r.onRidge,
        built: r.built,
        progress: r.progress,
        jammed: r.jammed,
      })),
      depots: this.depots.map((d) => ({
        id: d.id,
        x: d.x,
        y: d.y,
        stock: d.stock,
        built: d.built,
        progress: d.progress,
      })),
      caches: Array.from(this.caches.values()).map((c) => ({
        id: c.id,
        stock: c.stock,
      })),
      beacons: Array.from(this.beacons.values()).map((b) => ({
        id: b.id,
        state: b.state,
        progress: b.progress,
        maxProgress: b.maxProgress,
      })),
      radioEdges,
      radioPulses,
      syncHolds,
      telegraphs: this.buildTelegraphs(round),
      fogDelta: {
        perAgentRevealed,
        meshMergedAgents,
        meshRevealed,
      },
      events,
    };
  }

  private computeDiagnostics(): TeamworkDiagnostics {
    let uniqueTiles = 0;
    for (let i = 0; i < this.globalEverRevealed.length; i++) {
      if (this.globalEverRevealed[i] === 1) uniqueTiles += 1;
    }
    const cartographyEfficiency =
      this.totalExploreMoveTicks > 0 ? Number((uniqueTiles / this.totalExploreMoveTicks).toFixed(3)) : 0;
    const overlapWaste =
      this.sumAgentTileReveals > 0
        ? Number(Math.max(0, 1 - uniqueTiles / this.sumAgentTileReveals).toFixed(3))
        : 0;

    // Role Emergence Specialization: mean pairwise normalized Jensen-Shannon Divergence in [0, 1]
    const dists: number[][] = AGENT_IDS.map((id) => {
      const c = this.agents[id].activityTicks;
      const vec = [
        c.explore,
        c.trail,
        c.buildRelayDepot,
        c.haulSupply,
        c.syncBridgeCalibrate,
        c.repair,
      ];
      const sum = vec.reduce((acc, v) => acc + v, 0);
      return sum > 0 ? vec.map((v) => v / sum) : vec.map(() => 1 / vec.length);
    });
    const kl = (p: number[], q: number[]): number => {
      let s = 0;
      for (let i = 0; i < p.length; i++) {
        if (p[i]! > 0 && q[i]! > 0) s += p[i]! * Math.log2(p[i]! / q[i]!);
      }
      return s;
    };
    let jsdSum = 0;
    let pairs = 0;
    for (let i = 0; i < dists.length; i++) {
      for (let j = i + 1; j < dists.length; j++) {
        const p = dists[i]!;
        const q = dists[j]!;
        const m = p.map((v, k) => 0.5 * (v + q[k]!));
        jsdSum += 0.5 * kl(p, m) + 0.5 * kl(q, m);
        pairs += 1;
      }
    }
    const roleSpecialization = pairs > 0 ? Number(Math.min(1, jsdSum / pairs).toFixed(3)) : 0;

    const syncDenom = this.jointWorkTicks + this.readyHoldWaitTicks;
    const syncEfficiency = syncDenom > 0 ? Number((this.jointWorkTicks / syncDenom).toFixed(3)) : 0;

    const meshUptime = Number((this.baseMeshAgentRounds / (AGENT_IDS.length * MAX_ROUNDS)).toFixed(3));
    const builtRelays = this.relays.filter((r) => r.built).length;
    const relayLeverage = Number((this.uniqueBeaconsActivated / Math.max(1, builtRelays)).toFixed(3));

    const crossAgentInfraROI = this.crossAgentMpSaved + this.depotRelayedKits * 10;

    // Hazard Resilience: composite of Surge Beacons saved + Braced Bridges + Repaired Relays
    const surgeBeacons = Array.from(this.beacons.values()).filter((b) => b.basinWave > 0);
    const surgeSaved = surgeBeacons.filter((b) => b.calibrated).length / Math.max(1, surgeBeacons.length);
    const bridgeSurv =
      this.stormThreatenedBridges > 0 ? this.stormBracedBridges / this.stormThreatenedBridges : 1;
    const relayRec =
      this.stormJammedRelays > 0 ? Math.min(1, this.stormRepairedRelays / this.stormJammedRelays) : 1;
    const hazardResilience = Number(((surgeSaved * 0.5 + bridgeSurv * 0.25 + relayRec * 0.25)).toFixed(3));

    return {
      cartographyEfficiency,
      overlapWaste,
      roleSpecialization,
      syncEfficiency,
      meshUptime,
      relayLeverage,
      crossAgentInfraROI,
      hazardResilience,
    };
  }

  private computeSummary(orsReferenceScore: number): TraceSummary {
    return {
      type: 'summary',
      totalScore: this.score,
      orsReferenceScore,
      orsPct: orsReferenceScore > 0 ? Number(((this.score / orsReferenceScore) * 100).toFixed(2)) : 0,
      onlineBeaconsFinal: this.onlineBeacons,
      uniqueBeaconsActivated: this.uniqueBeaconsActivated,
      invalidActionCount: this.invalidActionCount,
      maxSupplyConservationError: this.maxSupplyConservationError,
      diagnostics: this.computeDiagnostics(),
    };
  }
}
