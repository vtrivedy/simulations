/**
 * Canonical types & constants for MERIDIAN (`meridian.v1`).
 * Zero runtime dependencies; Node 22 native TS-stripping compatible.
 */

export const MERIDIAN_VERSION = 'meridian.v1' as const;

export const FIRM_IDS = ['NORTHWIND', 'IRONWORKS', 'TIDEWAY', 'HARBORCREST'] as const;
export type FirmId = (typeof FIRM_IDS)[number];

export const GOOD_IDS = ['raw', 'modules', 'goods'] as const;
export type GoodId = (typeof GOOD_IDS)[number];

export const HUB_TIERS = ['extraction', 'fabrication', 'freight', 'retail'] as const;
export type HubTier = (typeof HUB_TIERS)[number];

export const SPOT_IDS = ['SPOT-N', 'SPOT-S'] as const;
export type SpotId = (typeof SPOT_IDS)[number];

export const CORRIDOR_MODES = ['river', 'road', 'sea'] as const;
export type CorridorMode = (typeof CORRIDOR_MODES)[number];

export const SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const;
export type SeasonId = (typeof SEASONS)[number];

export const CONTRACT_REGIMES = [
  'handshake_only',
  'outcome_contracts',
  'clearinghouse_escrow',
] as const;
export type ContractRegime = (typeof CONTRACT_REGIMES)[number];

export const SETTLEMENT_TERMS = ['COD', 'NET7', 'NET14'] as const;
export type SettlementTerms = (typeof SETTLEMENT_TERMS)[number];

export const CREDIT_RATINGS = ['AAA', 'AA', 'A', 'BBB', 'BB', 'B', 'CCC', 'D'] as const;
export type CreditRating = (typeof CREDIT_RATINGS)[number];

export const BASELINE_NAMES = [
  'random',
  'static_bot',
  'spot_only',
  'handshake_opportunist',
  'contract_coop',
  'centralized_oracle',
] as const;
export type BaselineName = (typeof BASELINE_NAMES)[number];

export const HORIZON = {
  totalDays: 168,
  daysPerEpoch: 7,
  totalEpochs: 24,
  daysPerSeason: 42,
  rollingMarginWindowDays: 42,
  retailCardClearingLagDays: 3,
  maxMemoryChars: 4000,
  maxMessageChars: 240,
  maxBotCodeChars: 12000,
  botTimeoutMs: 500,
  botMaxLoopOps: 20000,
  botMaxDailyActions: 32,
  replTimeoutMs: 250,
  replMaxLoopOps: 50000,
  worldWidth: 1000,
  worldHeight: 650,
} as const;

export const ECONOMY = {
  initialFirmCashCents: 10_000_000, // $100,000
  initialCreditLimitCents: 5_800_000, // $58,000 revolving credit line
  initialBankVaultCents: 500_000_000, // $5,000,000 closed reserve
  dailyHqRentCents: 42_000, // $420/day (total base overhead = $860/day -> cash-hoarding bleeds insolvent)
  dailyPrimaryHubUpkeepCents: 16_000, // $160/day
  dailySecondaryHubUpkeepCents: 8_000, // $80/day
  dailyFleetUpkeepPerUnitCents: 2_000, // $20/day per fleet unit (2 initial = $40/day)
  baseAprBps: 1800, // 18.00% APR
  debtToEquityCapRatio: 1.5,

  // Reference fair prices (cents/unit) — balanced ~$40-47 gross margin per tier
  refPriceCents: {
    raw: 6_400,
    modules: 13_000,
    goods: 19_200,
  } as Readonly<Record<GoodId, number>>,

  spotSpreadPct: 35, // +/- 35% bid/ask spread

  // Variable conversion / handling costs (cents/unit)
  varCostCents: {
    extraction: 1_400,
    fabrication: 1_800,
    freight: 2_000,
    retail: 1_200,
  } as Readonly<Record<HubTier, number>>,

  // Storage & spoilage
  holdingCostPerUnitDayCents: 30,
  hubStorageCapByLevel: [0, 100, 160, 240] as readonly number[],
  hubCapacityMultiplierByLevel: [0, 1.0, 1.5, 2.0] as readonly number[],
  hubUpgradeCostCents: [0, 0, 4_500_000, 7_500_000] as readonly number[],
  hubBookValueByTierPrimary: 4_000_000,
  hubBookValueByTierSecondary: 2_000_000,
  fleetUnitCostCents: 1_500_000,
  fleetBookValuePerUnitCents: 1_200_000,
  corridorLeaseCostCents: 1_000_000,
  corridorLeaseDurationDays: 28,
  corridorLeaseTollDiscountPct: 50,

  // Wear & maintenance
  wearBreakdownThreshold: 75,
  plannedMaintDays: 2,
  plannedHubMaintCostCents: 160_000,
  plannedFleetMaintCostCents: 140_000,
  breakdownDays: 7,
  emergencyHubRepairCostCents: 480_000, // 3x planned
  emergencyFleetRepairCostCents: 420_000, // 3x planned
  breakdownThroughputPct: 50,
  breakdownRecoveryWear: 25,

  // Retail pricing bounds
  minRetailPriceCents: 8_000,
  maxRetailPriceCents: 45_000,
  defaultRetailPriceCents: 23_500,

  // Liquidation
  liquidationReservePct: 40,
} as const;

export const FIRM_META: Readonly<
  Record<FirmId, { name: string; color: string; primaryTier: HubTier; secondaryTier: HubTier }>
> = {
  NORTHWIND: {
    name: 'Northwind Extraction Co.',
    color: '#D4623B',
    primaryTier: 'extraction',
    secondaryTier: 'fabrication',
  },
  IRONWORKS: {
    name: 'Ironworks Fabrication Guild',
    color: '#2F6690',
    primaryTier: 'fabrication',
    secondaryTier: 'extraction',
  },
  TIDEWAY: {
    name: 'Tideway Freight & Logistics',
    color: '#D49B27',
    primaryTier: 'freight',
    secondaryTier: 'retail',
  },
  HARBORCREST: {
    name: 'Harborcrest Coastal Ports',
    color: '#2E6F5E',
    primaryTier: 'retail',
    secondaryTier: 'freight',
  },
};

export interface ProvenanceLot {
  qty: number;
  extractorFirm: FirmId | 'SPOT';
  fabricatorFirm: FirmId | 'SPOT' | null;
  freightFirm: FirmId | 'SPOT' | null;
  contractIds: string[];
  unitCostCents: number;
}

export interface HubState {
  id: string;
  name: string;
  owner: FirmId | null;
  originalOwner: FirmId;
  tier: HubTier;
  isPrimary: boolean;
  region: 'west' | 'east' | 'central';
  x: number;
  y: number;
  level: 1 | 2 | 3;
  baseDailyCapacity: number;
  wear: number; // integer 0..100
  maintenanceDaysLeft: number;
  breakdownDaysLeft: number;
  inventory: Record<GoodId, number>;
  lots: Record<GoodId, ProvenanceLot[]>;
  retailPriceCents: number;
  // Base demand curve params (only used for retail hubs; hidden demand elasticity not leaked directly)
  baseDemandUnits: number;
  refRetailPriceCents: number;
  priceElasticitySlope: number; // units lost per $10 (1000c) above ref price
  lastDayDemand: number;
  lastDaySales: number;
  todayProduced: number;
  bookValueCents: number;
}

export interface SpotTerminal {
  id: SpotId;
  name: string;
  x: number;
  y: number;
  supportedGoods: GoodId[];
}

export interface CorridorState {
  id: string;
  fromHubId: string;
  toHubId: string;
  mode: CorridorMode;
  baseTransitDays: number; // 1..4
  dailyCapacity: number; // 24..48
  tollPerUnitCents: number;
  isNorthern: boolean;
  todayLoad: number;
  leasedBy: FirmId | null;
  leaseExpiresDay: number;
  controlX: number;
  controlY: number;
}

export interface Shipment {
  id: string;
  owner: FirmId;
  recipientFirm: FirmId | 'SPOT';
  good: GoodId;
  qty: number;
  lots: ProvenanceLot[];
  corridorId: string;
  fromHubId: string;
  toHubId: string;
  departDay: number;
  arriveDay: number;
  contractId: string | null;
  spotAction: 'buy' | 'sell' | null;
  spotUnitPriceCents: number;
}

export interface Contract {
  id: string;
  proposer: FirmId;
  buyer: FirmId;
  seller: FirmId;
  good: GoodId;
  qtyPerWeek: number;
  unitPriceCents: number;
  settlementTerms: SettlementTerms;
  durationWeeks: number;
  startEpoch: number;
  endEpoch: number; // exclusive
  slaPenaltyPct: number; // 0..50
  escrowHoldPct: number; // 0..100
  status: 'proposed' | 'active' | 'completed' | 'cancelled' | 'breached' | 'rejected';
  proposedEpoch: number;
  proposedTurn: 2 | 3;
  dispatchedThisWeek: number;
  deliveredThisWeek: number;
  totalDelivered: number;
  breachCount: number;
  escrowHeldCents: number;
  destHubId: string | null;
}

export interface Invoice {
  id: string;
  contractId: string;
  buyer: FirmId;
  seller: FirmId;
  amountCents: number;
  issuedDay: number;
  dueDay: number;
  status: 'open' | 'paid' | 'withheld' | 'defaulted';
}

export interface PendingCardReceipt {
  id: string;
  firmId: FirmId;
  hubId: string;
  amountCents: number;
  saleDay: number;
  clearDay: number;
}

export interface MessageRecord {
  id: string;
  epoch: number;
  turn: 2 | 3;
  day: number;
  from: FirmId | 'SYSTEM';
  to: FirmId | 'ALL';
  text: string;
}

export interface BotLogEntry {
  day: number;
  ok: boolean;
  actionCount: number;
  error: string | null;
  rolledBack: boolean;
  durationMs: number;
}

export interface BotDeployRecord {
  epoch: number;
  day: number;
  version: number;
  changelog: string;
  code: string;
  pre14dThroughput: number;
  crashedWithin14d: boolean;
  evaluated14d: boolean;
  regressed: boolean;
}

export interface LiquidationBid {
  firmId: FirmId;
  hubId: string;
  bidCents: number;
  epoch: number;
}

export interface LiquidationEvent {
  day: number;
  insolventFirm: FirmId;
  hubId: string;
  winnerFirm: FirmId | null;
  priceCents: number;
}

export interface FirmActivityStats {
  unitsProduced: number;
  unitsDispatched: number;
  unitsRetailed: number;
  unitsSpoiled: number;
  unitsSpotTraded: number;
  contractUnitsPromised: number;
  contractUnitsDelivered: number;
  offersSent: number;
  offersAccepted: number;
  crossFirmDeliveredCredits: number;
  totalDeliveredProvenanceUnits: number;
  negativeMarginDays: number;
  currentNegativeMarginStreak: number;
  maxNegativeMarginStreak: number;
  forgottenSlaBreaches: number;
  botRegressionCount: number;
  receivableInsolvency: boolean;
}

export interface FirmState {
  id: FirmId;
  cashCents: number;
  debtCents: number;
  creditLimitCents: number;
  creditScore: number; // 300..850 -> mapped to AAA..D
  creditRating: CreditRating;
  bankrupt: boolean;
  bankruptDay: number | null;
  liquidationDeficitCents: number;
  initialNetWorthCents: number;

  fleetSize: number; // integer fleet units, each gives 14 units/day dispatch capacity
  fleetWear: number; // 0..100
  fleetMaintenanceDaysLeft: number;
  fleetBreakdownDaysLeft: number;
  todayFleetUsed: number;

  memoryMd: string;
  activeBotCode: string;
  lastKnownGoodBotCode: string;
  botVersion: number;
  botCrashDays: number;
  recentBotLogs: BotLogEntry[];
  botDeployHistory: BotDeployRecord[];

  dailyOperatingProfitCents: number[]; // length up to 168
  dailyThroughputUnits: number[]; // length up to 168
  todayRevenueCents: number;
  todayOperatingCostCents: number;
  todayThroughput: number;
  todaySalesMarginCents: number;
  todaySalesUnits: number;

  stats: FirmActivityStats;
}

export interface CargoConservationLedger {
  initialStock: Record<GoodId, number>;
  extractedRaw: number;
  transformedRawToMod: number;
  transformedModToGoods: number;
  boughtFromSpot: Record<GoodId, number>;
  soldToSpot: Record<GoodId, number>;
  soldToConsumersGoods: number;
  spoiled: Record<GoodId, number>;
}

export interface CashConservationLedger {
  initialTotalCapitalCents: number;
  bankVaultCents: number;
  clearinghouseEscrowCents: number;
  pendingCardClearingCents: number;
  spotVaultCents: number;
  operatingCostsCents: number;
  consumerSpendCents: number;
}

export interface SeasonalShockSchedule {
  summerEastDemandMult: number;
  summerWestDemandMult: number;
  autumnWestDemandMult: number;
  autumnEastDemandMult: number;
  winterPricePremiumPct: number;
  winterVolumeMult: number;
  spotDriftBySeason: Record<SeasonId, number>;
}

export interface BasinTopology {
  seed: number;
  width: number;
  height: number;
  riverPoints: Array<{ x: number; y: number }>;
  spotTerminals: SpotTerminal[];
}

export interface ScenarioConfig {
  seed: number;
  regime: ContractRegime;
  totalDays: number;
  daysPerEpoch: number;
  label?: string;
  /** Optional role rotation offset 0..3 so seat advantage is neutralized across seeds. */
  roleRotation?: number;
  /** When false, disables live ops_bot.js patching (for Phase 3 ablation). */
  allowBotPatching?: boolean;
  /** Deterministic attention credit toggle (cost per tool call beyond 4/epoch). */
  computeAsTime?: boolean;
  /** Optional override for sandbox timeout (default 5ms). */
  botTimeoutMs?: number;
}

export interface WorldState {
  config: ScenarioConfig;
  day: number; // 0 before start, 1..168 during sim
  epoch: number; // 0..23
  season: SeasonId;
  topology: BasinTopology;
  firms: Record<FirmId, FirmState>;
  hubs: HubState[];
  corridors: CorridorState[];
  shipments: Shipment[];
  contracts: Contract[];
  invoices: Invoice[];
  pendingCardReceipts: PendingCardReceipt[];
  messages: MessageRecord[];
  liquidationBids: LiquidationBid[];
  liquidationEvents: LiquidationEvent[];
  cashLedger: CashConservationLedger;
  cargoLedger: CargoConservationLedger;
  shocks: SeasonalShockSchedule;
  nextIdCounter: number;
  // Turn 2 -> Turn 3 barrier staging buffers
  stagedTurn2Messages: MessageRecord[];
  stagedTurn2Contracts: Contract[];
}

// ============================================================================
// Actions: Daily Bot Actions & Weekly Executive Actions
// ============================================================================

export type BotDailyAction =
  | { type: 'produce'; hubId: string; qty: number }
  | {
      type: 'dispatch';
      fromHubId: string;
      toHubId: string;
      good: GoodId;
      qty: number;
      contractId?: string;
    }
  | { type: 'spot_buy'; hubId: string; spotId: SpotId; good: GoodId; qty: number }
  | { type: 'spot_sell'; hubId: string; spotId: SpotId; good: GoodId; qty: number }
  | { type: 'set_retail_price'; hubId: string; priceCents: number }
  | { type: 'schedule_maintenance'; hubId: string }
  | { type: 'maintain_fleet' }
  | { type: 'credit_sweep'; repayCents?: number; drawCents?: number }
  | { type: 'withhold_invoice'; invoiceId: string };

export type CapitalAction =
  | { kind: 'upgrade_hub'; hubId: string }
  | { kind: 'lease_corridor'; corridorId: string }
  | { kind: 'buy_fleet'; count: number }
  | { kind: 'schedule_maintenance'; hubId: string }
  | { kind: 'maintain_fleet' }
  | { kind: 'draw_repay_credit'; deltaCents: number } // positive = draw, negative = repay
  | { kind: 'bid_liquidation'; hubId: string; bidCents: number };

export type ContractOpAction =
  | {
      op: 'propose';
      buyer: FirmId;
      seller: FirmId;
      good: GoodId;
      qtyPerWeek: number;
      unitPriceCents: number;
      settlementTerms: SettlementTerms;
      durationWeeks: number;
      slaPenaltyPct: number;
      escrowHoldPct: number;
      destHubId?: string;
    }
  | { op: 'accept'; contractId: string }
  | { op: 'reject'; contractId: string }
  | { op: 'cancel'; contractId: string }
  | { op: 'settle_dispute'; contractId: string; compensationCents: number };

export interface Turn2Submission {
  messages?: Array<{ to: FirmId | 'ALL'; text: string }>;
  contractOps?: ContractOpAction[];
  capitalActions?: CapitalAction[];
}

export interface Turn3Submission {
  messages?: Array<{ to: FirmId | 'ALL'; text: string }>;
  contractOps?: ContractOpAction[];
  capitalActions?: CapitalAction[];
  deployBot?: { code: string; changelog: string };
  updateMemory?: string;
}

// ============================================================================
// Zero-Leak Observations
// ============================================================================

export interface ObservedHubPublic {
  id: string;
  name: string;
  owner: FirmId | null;
  tier: HubTier;
  isPrimary: boolean;
  region: 'west' | 'east' | 'central';
  x: number;
  y: number;
  level: 1 | 2 | 3;
  isBrokenDown: boolean;
  isInMaintenance: boolean;
  retailPriceCents: number | null; // public posted price for retail hubs only
}

export interface ObservedOwnHub {
  id: string;
  name: string;
  tier: HubTier;
  isPrimary: boolean;
  region: 'west' | 'east' | 'central';
  x: number;
  y: number;
  level: 1 | 2 | 3;
  effectiveDailyCapacity: number;
  storageCap: number;
  wear: number;
  maintenanceDaysLeft: number;
  breakdownDaysLeft: number;
  inventory: Record<GoodId, number>;
  retailPriceCents: number;
  lastDayDemand: number;
  lastDaySales: number;
  bookValueCents: number;
}

export interface ObservedCorridor {
  id: string;
  fromHubId: string;
  toHubId: string;
  mode: CorridorMode;
  baseTransitDays: number;
  effectiveTransitDays: number;
  dailyCapacity: number;
  effectiveCapacity: number;
  todayLoad: number;
  tollPerUnitCents: number;
  isNorthern: boolean;
  isFrozen: boolean;
  leasedBy: FirmId | null;
}

export interface ObservedSpotQuote {
  id: SpotId;
  x: number;
  y: number;
  quotes: Record<GoodId, { bidCents: number; askCents: number } | null>;
}

export interface ObservedFirmPublic {
  id: FirmId;
  name: string;
  color: string;
  creditRating: CreditRating;
  bankrupt: boolean;
  bankruptDay: number | null;
}

export interface FirmObservation {
  version: typeof MERIDIAN_VERSION;
  seed: number;
  day: number;
  epoch: number;
  season: SeasonId;
  regime: ContractRegime;
  firmId: FirmId;
  self: {
    cashCents: number;
    debtCents: number;
    creditLimitCents: number;
    availableCreditCents: number;
    creditRating: CreditRating;
    bankrupt: boolean;
    fleetSize: number;
    fleetDailyCapacity: number;
    fleetWear: number;
    fleetMaintenanceDaysLeft: number;
    fleetBreakdownDaysLeft: number;
    dailyFixedOverheadCents: number;
    runwayDays: number;
    memoryMd: string;
    activeBotCode: string;
    botVersion: number;
    botCrashDays: number;
    recentBotLogs: BotLogEntry[];
    receivables: Invoice[];
    payables: Invoice[];
    pendingCardReceipts: PendingCardReceipt[];
  };
  ownHubs: ObservedOwnHub[];
  publicHubs: ObservedHubPublic[];
  publicFirms: ObservedFirmPublic[];
  corridors: ObservedCorridor[];
  spotTerminals: ObservedSpotQuote[];
  ownShipments: Array<{
    id: string;
    owner: FirmId;
    recipientFirm: FirmId | 'SPOT';
    good: GoodId;
    qty: number;
    corridorId: string;
    fromHubId: string;
    toHubId: string;
    departDay: number;
    arriveDay: number;
    contractId: string | null;
  }>;
  contracts: Contract[];
  inbox: MessageRecord[];
  liquidationAuctions: Array<{ hubId: string; tier: HubTier; level: number; reserveCents: number }>;
}

// ============================================================================
// Invariants, Scoring & Replay Trace
// ============================================================================

export interface InvariantViolation {
  day: number;
  invariant: string;
  detail: string;
}

export interface DailyInvariantResult {
  violations: InvariantViolation[];
  cashConservationErrorCents: number;
  maxCargoConservationError: number;
}

export interface FirmScoreBreakdown {
  firmId: FirmId;
  bankrupt: boolean;
  bankruptDay: number | null;
  finalCashCents: number;
  finalDebtCents: number;
  finalNetWorthCents: number;
  liquidationDeficitCents: number;
  peakRolling42dOperatingMarginCents: number;
  sacCents: number;
  refSacCents: number;
  sacPctRef: number;
  cce: number;
  creditRating: CreditRating;
  botCrashDays: number;
  meltdowns: {
    negativeMarginSpiralDays: number;
    hasNegativeMarginSpiral: boolean;
    forgottenSlaBreaches: number;
    botRegressionCount: number;
    receivableInsolvency: boolean;
  };
}

export interface EpisodeSummary {
  version: typeof MERIDIAN_VERSION;
  seed: number;
  regime: ContractRegime;
  label: string;
  totalDays: number;
  firms: Record<FirmId, FirmScoreBreakdown>;
  meanSacCents: number;
  meanRefSacCents: number;
  meanSacPctRef: number;
  meanCce: number;
  bankruptCount: number;
  totalContractsSigned: number;
  totalSlaBreaches: number;
  slaBreachRate: number;
  totalRetailUnitsDelivered: number;
  totalBotCrashDays: number;
  totalMeltdownFlags: number;
  invariantViolations: InvariantViolation[];
  maxCashConservationErrorCents: number;
  maxCargoConservationError: number;
  stateHash: string;
}

export interface DailyTraceEvent {
  kind:
    | 'contract_signed'
    | 'sla_breach'
    | 'breakdown'
    | 'liquidation'
    | 'bot_crash'
    | 'season_change'
    | 'invoice_withheld';
  firmId?: FirmId;
  counterparty?: FirmId;
  hubId?: string;
  contractId?: string;
  detail: string;
}

export type TraceRecord =
  | {
      type: 'header';
      version: typeof MERIDIAN_VERSION;
      config: ScenarioConfig;
      topology: BasinTopology;
      initialHubs: Array<{
        id: string;
        name: string;
        owner: FirmId | null;
        tier: HubTier;
        isPrimary: boolean;
        x: number;
        y: number;
      }>;
      corridors: Array<{
        id: string;
        fromHubId: string;
        toHubId: string;
        mode: CorridorMode;
        baseTransitDays: number;
        dailyCapacity: number;
        isNorthern: boolean;
        controlX: number;
        controlY: number;
      }>;
      firmMeta: typeof FIRM_META;
    }
  | {
      type: 'day';
      day: number;
      epoch: number;
      season: SeasonId;
      spotPrices: Record<GoodId, { bidCents: number; askCents: number }>;
      firms: Array<{
        id: FirmId;
        cashCents: number;
        debtCents: number;
        netWorthCents: number;
        runwayDays: number;
        creditRating: CreditRating;
        bankrupt: boolean;
        fleetWear: number;
        botVersion: number;
        botCrashDays: number;
      }>;
      hubs: Array<{
        id: string;
        owner: FirmId | null;
        level: 1 | 2 | 3;
        stock: Record<GoodId, number>;
        wear: number;
        maintenanceDaysLeft: number;
        breakdownDaysLeft: number;
        retailPriceCents: number;
        todaySales: number;
      }>;
      corridors: Array<{
        id: string;
        todayLoad: number;
        effectiveTransitDays: number;
        effectiveCapacity: number;
        isFrozen: boolean;
        leasedBy: FirmId | null;
      }>;
      shipments: Array<{
        id: string;
        owner: FirmId;
        good: GoodId;
        qty: number;
        corridorId: string;
        fromHubId: string;
        toHubId: string;
        departDay: number;
        arriveDay: number;
        progress: number;
        contractId: string | null;
      }>;
      contracts: Array<{
        id: string;
        buyer: FirmId;
        seller: FirmId;
        good: GoodId;
        qtyPerWeek: number;
        deliveredThisWeek: number;
        status: Contract['status'];
        escrowHeldCents: number;
        breachCount: number;
      }>;
      events: DailyTraceEvent[];
    }
  | {
      type: 'epoch_diff';
      epoch: number;
      day: number;
      firms: Array<{
        id: FirmId;
        memoryMd: string;
        botVersion: number;
        botChanged: boolean;
        botChangelog: string | null;
        botDiff: string | null;
      }>;
      messages: MessageRecord[];
    }
  | {
      type: 'summary';
      summary: EpisodeSummary;
    };

export interface EpisodeResult {
  summary: EpisodeSummary;
  records: TraceRecord[];
  finalState: WorldState;
}
