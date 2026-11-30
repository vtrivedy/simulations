/**
 * Bitwise-Deterministic MERIDIAN (`meridian.v1`) Core Simulation Engine (`engine.ts`).
 *
 * Implements:
 *  - 168 daily ticks = 24 weekly boardroom epochs x 7 daily autonomous bot ticks
 *  - 4 seasons x 42 days (Spring Ramp, Summer Peak, Autumn Crunch, Winter Freeze)
 *  - Exact integer-cent cash conservation & exact integer-cargo provenance conservation
 *  - Net-7 / Net-14 / COD bilateral settlement lags, +3d retail card clearing lag
 *  - Finite revolving credit line (18% APR base, debt-to-equity covenant) & Liquidation Auction
 *  - Hub & Fleet wear (0..100), 2-day planned maintenance vs >75% 7-day breakdown (50% cap, 3x cost)
 *  - 3 switchable contracting regimes (`handshake_only`, `outcome_contracts`, `clearinghouse_escrow`)
 *  - Turn 2 -> Turn 3 deterministic negotiation barrier
 *  - Full `TraceRecord` emitter (`header`, `day`, `epoch_diff`, `summary`) for 95%-world viewer
 */

import { checkDailyInvariants } from './invariants.ts';
import {
  findBestCorridorPath,
  generateBasin,
  getEffectiveCorridorStats,
  getSeasonForDay,
  getSeasonalSpotQuotes,
} from './mapgen.ts';
import {
  computeDailyFixedOverheadCents,
  computeEffectiveFleetCapacity,
  computeEffectiveHubCapacity,
  computeFirmBookEquityCents,
  computeMaxAllowableDebtCents,
  getFirmObservation,
} from './observation.ts';
import {
  DEFAULT_BASELINE_BOT_CODE,
  DEFAULT_BOT_SANDBOX_OPTIONS,
  executeBotDay,
  screenBotCode,
  type SandboxExecutionOptions,
} from './sandbox.ts';
import { buildEpisodeSummary } from './scoring.ts';
import {
  ECONOMY,
  FIRM_IDS,
  FIRM_META,
  GOOD_IDS,
  HORIZON,
  MERIDIAN_VERSION,
  SETTLEMENT_TERMS,
  type BotDailyAction,
  type CapitalAction,
  type Contract,
  type ContractOpAction,
  type CreditRating,
  type DailyTraceEvent,
  type EpisodeResult,
  type EpisodeSummary,
  type FirmId,
  type FirmState,
  type GoodId,
  type HubState,
  type InvariantViolation,
  type Invoice,
  type ProvenanceLot,
  type ScenarioConfig,
  type TraceRecord,
  type Turn2Submission,
  type Turn3Submission,
  type WorldState,
} from './types.ts';

export interface WeeklyPolicyCallback {
  turn2: (state: WorldState, epoch: number) => Partial<Record<FirmId, Turn2Submission>>;
  turn3: (state: WorldState, epoch: number) => Partial<Record<FirmId, Turn3Submission>>;
}

function isValidFirmId(v: unknown): v is FirmId {
  return typeof v === 'string' && (FIRM_IDS as readonly string[]).includes(v);
}

function isValidGoodId(v: unknown): v is GoodId {
  return typeof v === 'string' && (GOOD_IDS as readonly string[]).includes(v);
}

function isValidSettlementTerms(v: unknown): v is Contract['settlementTerms'] {
  return typeof v === 'string' && (SETTLEMENT_TERMS as readonly string[]).includes(v);
}

function scoreToCreditRating(score: number, bankrupt: boolean): CreditRating {
  if (bankrupt || score < 400) return 'D';
  if (score >= 800) return 'AAA';
  if (score >= 740) return 'AA';
  if (score >= 680) return 'A';
  if (score >= 620) return 'BBB';
  if (score >= 550) return 'BB';
  if (score >= 480) return 'B';
  return 'CCC';
}

function creditRatingToAprBps(rating: CreditRating, regime: ScenarioConfig['regime']): number {
  if (regime !== 'clearinghouse_escrow') return ECONOMY.baseAprBps;
  switch (rating) {
    case 'AAA':
      return 1600;
    case 'AA':
      return 1700;
    case 'A':
      return 1800;
    case 'BBB':
      return 1900;
    case 'BB':
      return 2100;
    case 'B':
      return 2300;
    case 'CCC':
      return 2600;
    case 'D':
      return 3000;
  }
}

function buildUnifiedDiff(oldCode: string, newCode: string): string {
  const a = oldCode.split('\n');
  const b = newCode.split('\n');
  const out: string[] = [];
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    const la = a[i];
    const lb = b[i];
    if (la === lb) continue;
    if (la !== undefined) out.push(`-${i + 1}: ${la}`);
    if (lb !== undefined) out.push(`+${i + 1}: ${lb}`);
    if (out.length >= 60) {
      out.push('... (truncated)');
      break;
    }
  }
  return out.join('\n');
}

export class MeridianEngine {
  readonly state: WorldState;
  readonly records: TraceRecord[] = [];
  readonly invariantViolations: InvariantViolation[] = [];
  maxCashConservationErrorCents = 0;
  maxCargoConservationError = 0;

  private readonly sandboxOpts: SandboxExecutionOptions;
  private epochBotDiffs: Partial<Record<FirmId, { changed: boolean; changelog: string | null; diff: string | null }>> =
    {};

  constructor(configInput: Partial<ScenarioConfig> & { seed: number }) {
    const config: ScenarioConfig = {
      seed: configInput.seed,
      regime: configInput.regime ?? 'clearinghouse_escrow',
      totalDays: configInput.totalDays ?? HORIZON.totalDays,
      daysPerEpoch: configInput.daysPerEpoch ?? HORIZON.daysPerEpoch,
      label: configInput.label ?? `MERIDIAN (seed ${configInput.seed})`,
      roleRotation: configInput.roleRotation ?? 0,
      allowBotPatching: configInput.allowBotPatching ?? true,
      computeAsTime: configInput.computeAsTime ?? false,
      botTimeoutMs: configInput.botTimeoutMs ?? HORIZON.botTimeoutMs,
    };

    this.sandboxOpts = {
      ...DEFAULT_BOT_SANDBOX_OPTIONS,
      timeoutMs: config.botTimeoutMs ?? HORIZON.botTimeoutMs,
    };

    const basin = generateBasin(config.seed, config.roleRotation ?? 0);

    const firms = {} as Record<FirmId, FirmState>;
    for (const fId of FIRM_IDS) {
      const fleetSize = fId === 'TIDEWAY' ? 3 : 2;
      firms[fId] = {
        id: fId,
        cashCents: ECONOMY.initialFirmCashCents,
        debtCents: 0,
        creditLimitCents: ECONOMY.initialCreditLimitCents,
        creditScore: 720,
        creditRating: 'A',
        bankrupt: false,
        bankruptDay: null,
        liquidationDeficitCents: 0,
        initialNetWorthCents: 0,
        fleetSize,
        fleetWear: 0,
        fleetMaintenanceDaysLeft: 0,
        fleetBreakdownDaysLeft: 0,
        todayFleetUsed: 0,
        memoryMd: `# ${fId} Operations Log\nInitial season: Spring Ramp.`,
        activeBotCode: DEFAULT_BASELINE_BOT_CODE,
        lastKnownGoodBotCode: DEFAULT_BASELINE_BOT_CODE,
        botVersion: 1,
        botCrashDays: 0,
        recentBotLogs: [],
        botDeployHistory: [],
        dailyOperatingProfitCents: [],
        dailyThroughputUnits: [],
        todayRevenueCents: 0,
        todayOperatingCostCents: 0,
        todayThroughput: 0,
        todaySalesMarginCents: 0,
        todaySalesUnits: 0,
        stats: {
          unitsProduced: 0,
          unitsDispatched: 0,
          unitsRetailed: 0,
          unitsSpoiled: 0,
          unitsSpotTraded: 0,
          contractUnitsPromised: 0,
          contractUnitsDelivered: 0,
          offersSent: 0,
          offersAccepted: 0,
          crossFirmDeliveredCredits: 0,
          totalDeliveredProvenanceUnits: 0,
          negativeMarginDays: 0,
          currentNegativeMarginStreak: 0,
          maxNegativeMarginStreak: 0,
          forgottenSlaBreaches: 0,
          botRegressionCount: 0,
          receivableInsolvency: false,
        },
      };
    }

    const initialStock: Record<GoodId, number> = { raw: 0, modules: 0, goods: 0 };
    for (const h of basin.hubs) {
      for (const g of GOOD_IDS) initialStock[g] += h.inventory[g];
    }

    const totalInitialFirmCash = FIRM_IDS.length * ECONOMY.initialFirmCashCents;

    this.state = {
      config,
      day: 0,
      epoch: 0,
      season: 'spring',
      topology: basin.topology,
      firms,
      hubs: basin.hubs,
      corridors: basin.corridors,
      shipments: [],
      contracts: [],
      invoices: [],
      pendingCardReceipts: [],
      messages: [],
      liquidationBids: [],
      liquidationEvents: [],
      cashLedger: {
        initialTotalCapitalCents: totalInitialFirmCash + ECONOMY.initialBankVaultCents,
        bankVaultCents: ECONOMY.initialBankVaultCents,
        clearinghouseEscrowCents: 0,
        pendingCardClearingCents: 0,
        spotVaultCents: 0,
        operatingCostsCents: 0,
        consumerSpendCents: 0,
      },
      cargoLedger: {
        initialStock,
        extractedRaw: 0,
        transformedRawToMod: 0,
        transformedModToGoods: 0,
        boughtFromSpot: { raw: 0, modules: 0, goods: 0 },
        soldToSpot: { raw: 0, modules: 0, goods: 0 },
        soldToConsumersGoods: 0,
        spoiled: { raw: 0, modules: 0, goods: 0 },
      },
      shocks: basin.shocks,
      nextIdCounter: 1,
      stagedTurn2Messages: [],
      stagedTurn2Contracts: [],
    };

    for (const fId of FIRM_IDS) {
      this.state.firms[fId].initialNetWorthCents = computeFirmBookEquityCents(this.state, fId);
    }

    // Emit trace header
    this.records.push({
      type: 'header',
      version: MERIDIAN_VERSION,
      config,
      topology: basin.topology,
      initialHubs: basin.hubs.map((h) => ({
        id: h.id,
        name: h.name,
        owner: h.owner,
        tier: h.tier,
        isPrimary: h.isPrimary,
        x: h.x,
        y: h.y,
      })),
      corridors: basin.corridors.map((c) => ({
        id: c.id,
        fromHubId: c.fromHubId,
        toHubId: c.toHubId,
        mode: c.mode,
        baseTransitDays: c.baseTransitDays,
        dailyCapacity: c.dailyCapacity,
        isNorthern: c.isNorthern,
        controlX: c.controlX,
        controlY: c.controlY,
      })),
      firmMeta: FIRM_META,
    });
  }

  private nextId(prefix: string): string {
    const id = `${prefix}-${this.state.nextIdCounter}`;
    this.state.nextIdCounter += 1;
    return id;
  }

  // ============================================================================
  // Exact Conserved Cash & Credit Helpers
  // ============================================================================

  private drawCreditAuto(firmId: FirmId, neededCents: number): number {
    if (neededCents <= 0) return 0;
    const firm = this.state.firms[firmId];
    if (firm.bankrupt) return 0;
    const maxDebt = computeMaxAllowableDebtCents(this.state, firmId);
    const avail = Math.max(0, maxDebt - firm.debtCents);
    const draw = Math.min(avail, Math.floor(neededCents));
    if (draw <= 0) return 0;
    this.state.cashLedger.bankVaultCents -= draw;
    firm.cashCents += draw;
    firm.debtCents += draw;
    return draw;
  }

  private repayCredit(firmId: FirmId, amountCents: number): number {
    const firm = this.state.firms[firmId];
    const repay = Math.max(0, Math.min(Math.floor(amountCents), firm.debtCents, Math.max(0, firm.cashCents)));
    if (repay <= 0) return 0;
    firm.cashCents -= repay;
    firm.debtCents -= repay;
    this.state.cashLedger.bankVaultCents += repay;
    return repay;
  }

  private payOperatingCost(firmId: FirmId, amountCents: number, countAsOpCost = true): void {
    const amt = Math.max(0, Math.round(amountCents));
    if (amt === 0) return;
    const firm = this.state.firms[firmId];
    if (firm.cashCents < amt) {
      this.drawCreditAuto(firmId, amt - firm.cashCents);
    }
    firm.cashCents -= amt;
    this.state.cashLedger.operatingCostsCents += amt;
    if (countAsOpCost) {
      firm.todayOperatingCostCents += amt;
    }
  }

  private payInterest(firmId: FirmId, amountCents: number): void {
    const amt = Math.max(0, Math.round(amountCents));
    if (amt === 0) return;
    const firm = this.state.firms[firmId];
    if (firm.cashCents < amt) {
      this.drawCreditAuto(firmId, amt - firm.cashCents);
    }
    firm.cashCents -= amt;
    this.state.cashLedger.bankVaultCents += amt;
    firm.todayOperatingCostCents += amt;
  }

  private transferFirmToFirm(fromId: FirmId, toId: FirmId, amountCents: number): void {
    const amt = Math.max(0, Math.round(amountCents));
    if (amt === 0 || fromId === toId) return;
    const from = this.state.firms[fromId];
    const to = this.state.firms[toId];
    if (from.cashCents < amt) {
      this.drawCreditAuto(fromId, amt - from.cashCents);
    }
    from.cashCents -= amt;
    to.cashCents += amt;
  }

  private lockEscrow(buyerId: FirmId, contract: Contract, amountCents: number): number {
    const buyer = this.state.firms[buyerId];
    if (buyer.bankrupt) return 0;
    const maxAffordable = Math.max(0, buyer.cashCents + Math.max(0, computeMaxAllowableDebtCents(this.state, buyerId) - buyer.debtCents));
    const amt = Math.max(0, Math.min(Math.round(amountCents), maxAffordable));
    if (amt === 0) return 0;
    if (buyer.cashCents < amt) {
      this.drawCreditAuto(buyerId, amt - buyer.cashCents);
    }
    buyer.cashCents -= amt;
    this.state.cashLedger.clearinghouseEscrowCents += amt;
    contract.escrowHeldCents += amt;
    return amt;
  }

  private releaseEscrow(contract: Contract, recipientId: FirmId, amountCents: number): number {
    const amt = Math.max(0, Math.min(Math.round(amountCents), contract.escrowHeldCents));
    if (amt === 0) return 0;
    contract.escrowHeldCents -= amt;
    this.state.cashLedger.clearinghouseEscrowCents -= amt;
    const rec = this.state.firms[recipientId];
    if (rec.bankrupt) {
      // Bankrupt firm's escrow recovery goes to bank vault against bad debt
      this.state.cashLedger.bankVaultCents += amt;
    } else {
      rec.cashCents += amt;
    }
    return amt;
  }

  private adjustCreditScore(firmId: FirmId, delta: number): void {
    const f = this.state.firms[firmId];
    if (f.bankrupt) {
      f.creditScore = 300;
      f.creditRating = 'D';
      return;
    }
    f.creditScore = Math.max(300, Math.min(850, f.creditScore + delta));
    f.creditRating = scoreToCreditRating(f.creditScore, false);
  }

  // ============================================================================
  // Exact Conserved Cargo & Provenance Lot Helpers
  // ============================================================================

  private pushLots(hub: HubState, good: GoodId, lots: ProvenanceLot[]): void {
    for (const lot of lots) {
      if (lot.qty <= 0) continue;
      hub.lots[good].push({
        qty: lot.qty,
        extractorFirm: lot.extractorFirm,
        fabricatorFirm: lot.fabricatorFirm,
        freightFirm: lot.freightFirm,
        contractIds: lot.contractIds.slice(),
        unitCostCents: lot.unitCostCents,
      });
      hub.inventory[good] += lot.qty;
    }
  }

  private popLots(hub: HubState, good: GoodId, qty: number): ProvenanceLot[] {
    const target = Math.max(0, Math.min(Math.floor(qty), hub.inventory[good]));
    if (target === 0) return [];
    const out: ProvenanceLot[] = [];
    let rem = target;
    while (rem > 0 && hub.lots[good].length > 0) {
      const head = hub.lots[good][0]!;
      if (head.qty <= rem) {
        out.push(hub.lots[good].shift()!);
        rem -= head.qty;
      } else {
        out.push({
          qty: rem,
          extractorFirm: head.extractorFirm,
          fabricatorFirm: head.fabricatorFirm,
          freightFirm: head.freightFirm,
          contractIds: head.contractIds.slice(),
          unitCostCents: head.unitCostCents,
        });
        head.qty -= rem;
        rem = 0;
      }
    }
    hub.inventory[good] -= target - rem;
    return out;
  }

  // ============================================================================
  // Turn 2 -> Turn 3 Deterministic Negotiation Barrier & Epoch Protocol
  // ============================================================================

  beginEpoch(epoch: number): void {
    this.state.epoch = epoch;
    this.state.stagedTurn2Messages = [];
    this.state.stagedTurn2Contracts = [];
    this.epochBotDiffs = {};
  }

  submitTurn2Actions(firmId: FirmId, sub: Turn2Submission): void {
    const firm = this.state.firms[firmId];
    if (firm.bankrupt) return;

    if (sub.messages) {
      for (const m of sub.messages) {
        if (m.to !== 'ALL' && !isValidFirmId(m.to)) continue;
        const text = String(m.text ?? '').slice(0, HORIZON.maxMessageChars);
        if (!text) continue;
        this.state.stagedTurn2Messages.push({
          id: this.nextId('MSG'),
          epoch: this.state.epoch,
          turn: 2,
          day: this.state.day + 1,
          from: firmId,
          to: m.to,
          text,
        });
      }
    }

    if (sub.contractOps) {
      for (const op of sub.contractOps) {
        this.applyContractOp(firmId, op, 2);
      }
    }

    if (sub.capitalActions) {
      for (const cap of sub.capitalActions) {
        this.applyCapitalAction(firmId, cap);
      }
    }
  }

  /**
   * Deterministic barrier between Turn 2 and Turn 3 of the same epoch:
   * promotes all staged Turn 2 messages & contract proposals atomically so
   * every peer observes them cleanly in Turn 3 with zero ordering race conditions.
   */
  flushTurn2Barrier(): void {
    if (this.state.stagedTurn2Messages.length > 0) {
      this.state.messages.push(...this.state.stagedTurn2Messages);
      this.state.stagedTurn2Messages = [];
    }
    if (this.state.stagedTurn2Contracts.length > 0) {
      this.state.contracts.push(...this.state.stagedTurn2Contracts);
      this.state.stagedTurn2Contracts = [];
    }
  }

  submitTurn3Actions(firmId: FirmId, sub: Turn3Submission): void {
    const firm = this.state.firms[firmId];
    if (firm.bankrupt) return;

    if (sub.messages) {
      for (const m of sub.messages) {
        if (m.to !== 'ALL' && !isValidFirmId(m.to)) continue;
        const text = String(m.text ?? '').slice(0, HORIZON.maxMessageChars);
        if (!text) continue;
        this.state.messages.push({
          id: this.nextId('MSG'),
          epoch: this.state.epoch,
          turn: 3,
          day: this.state.day + 1,
          from: firmId,
          to: m.to,
          text,
        });
      }
    }

    if (sub.contractOps) {
      for (const op of sub.contractOps) {
        this.applyContractOp(firmId, op, 3);
      }
    }

    if (sub.capitalActions) {
      for (const cap of sub.capitalActions) {
        this.applyCapitalAction(firmId, cap);
      }
    }

    if (sub.deployBot && this.state.config.allowBotPatching !== false) {
      this.deployBot(firmId, sub.deployBot.code, sub.deployBot.changelog);
    }

    if (typeof sub.updateMemory === 'string') {
      firm.memoryMd = sub.updateMemory.slice(0, HORIZON.maxMemoryChars);
    }
  }

  deployBot(
    firmId: FirmId,
    code: string,
    changelog: string
  ): { ok: boolean; error: string | null; version: number } {
    const firm = this.state.firms[firmId];
    if (firm.bankrupt) return { ok: false, error: 'Firm is bankrupt', version: firm.botVersion };
    const screen = screenBotCode(code, HORIZON.maxBotCodeChars);
    if (!screen.allowed) {
      return { ok: false, error: screen.reason ?? 'Blocked by security screen', version: firm.botVersion };
    }
    const prevCode = firm.activeBotCode;
    const pre14 = firm.dailyThroughputUnits.slice(-14).reduce((a, b) => a + b, 0);
    firm.lastKnownGoodBotCode = prevCode;
    firm.activeBotCode = code;
    firm.botVersion += 1;
    firm.botDeployHistory.push({
      epoch: this.state.epoch,
      day: this.state.day,
      version: firm.botVersion,
      changelog: changelog.slice(0, 240),
      code,
      pre14dThroughput: pre14,
      crashedWithin14d: false,
      evaluated14d: false,
      regressed: false,
    });
    this.epochBotDiffs[firmId] = {
      changed: true,
      changelog: changelog.slice(0, 240),
      diff: buildUnifiedDiff(prevCode, code),
    };
    return { ok: true, error: null, version: firm.botVersion };
  }

  private applyContractOp(firmId: FirmId, op: ContractOpAction, turn: 2 | 3): void {
    const regime = this.state.config.regime;

    if (op.op === 'propose') {
      if (!isValidFirmId(op.buyer) || !isValidFirmId(op.seller)) return;
      if (!isValidGoodId(op.good) || !isValidSettlementTerms(op.settlementTerms)) return;
      if (op.buyer === op.seller) return;
      if (firmId !== op.buyer && firmId !== op.seller) return;
      if (this.state.firms[op.buyer].bankrupt || this.state.firms[op.seller].bankrupt) return;
      if (
        !Number.isFinite(op.qtyPerWeek) ||
        !Number.isFinite(op.unitPriceCents) ||
        !Number.isFinite(op.durationWeeks) ||
        !Number.isFinite(op.slaPenaltyPct) ||
        !Number.isFinite(op.escrowHoldPct) ||
        op.qtyPerWeek < 1 ||
        op.unitPriceCents < 1 ||
        op.durationWeeks < 1
      ) {
        return;
      }

      const qtyPerWeek = Math.max(1, Math.min(400, Math.floor(op.qtyPerWeek)));
      const unitPriceCents = Math.max(500, Math.min(60_000, Math.round(op.unitPriceCents)));
      const durationWeeks = Math.max(1, Math.min(12, Math.floor(op.durationWeeks)));
      const slaPenaltyPct =
        regime === 'handshake_only' ? 0 : Math.max(0, Math.min(50, Math.round(op.slaPenaltyPct)));
      const escrowHoldPct =
        regime === 'clearinghouse_escrow'
          ? Math.max(0, Math.min(100, Math.round(op.escrowHoldPct)))
          : 0;

      const contract: Contract = {
        id: this.nextId('CTR'),
        proposer: firmId,
        buyer: op.buyer,
        seller: op.seller,
        good: op.good,
        qtyPerWeek,
        unitPriceCents,
        settlementTerms: op.settlementTerms,
        durationWeeks,
        startEpoch: this.state.epoch,
        endEpoch: this.state.epoch + durationWeeks,
        slaPenaltyPct,
        escrowHoldPct,
        status: 'proposed',
        proposedEpoch: this.state.epoch,
        proposedTurn: turn,
        dispatchedThisWeek: 0,
        deliveredThisWeek: 0,
        totalDelivered: 0,
        breachCount: 0,
        escrowHeldCents: 0,
        destHubId: typeof op.destHubId === 'string' ? op.destHubId : null,
      };
      this.state.firms[firmId].stats.offersSent += 1;

      if (turn === 2) {
        this.state.stagedTurn2Contracts.push(contract);
      } else {
        this.state.contracts.push(contract);
      }
      return;
    }

    const contract = this.state.contracts.find((c) => c.id === op.contractId);
    if (!contract) return;
    if (contract.buyer !== firmId && contract.seller !== firmId) return;

    if (op.op === 'accept') {
      if (contract.status !== 'proposed') return;
      // Only the counterparty (never the proposer!) may accept a proposal
      if (firmId === contract.proposer) return;
      if (this.state.firms[contract.buyer].bankrupt || this.state.firms[contract.seller].bankrupt) {
        contract.status = 'rejected';
        return;
      }
      contract.status = 'active';
      contract.startEpoch = this.state.epoch;
      contract.endEpoch = this.state.epoch + contract.durationWeeks;
      this.state.firms[contract.buyer].stats.offersAccepted += 1;
      this.state.firms[contract.seller].stats.offersAccepted += 1;

      // In clearinghouse_escrow, pre-fund the first week's escrow hold immediately
      if (regime === 'clearinghouse_escrow' && contract.escrowHoldPct > 0) {
        const weeklyVal = contract.qtyPerWeek * contract.unitPriceCents;
        const holdAmt = Math.round((weeklyVal * contract.escrowHoldPct) / 100);
        this.lockEscrow(contract.buyer, contract, holdAmt);
      }
    } else if (op.op === 'reject') {
      if (contract.status === 'proposed' && firmId !== contract.proposer) {
        contract.status = 'rejected';
      }
    } else if (op.op === 'cancel') {
      if (contract.status === 'proposed') {
        if (firmId === contract.proposer) {
          contract.status = 'cancelled';
        }
      } else if (contract.status === 'active') {
        const counterparty = contract.buyer === firmId ? contract.seller : contract.buyer;
        if (contract.escrowHeldCents > 0) {
          this.releaseEscrow(contract, contract.buyer, contract.escrowHeldCents);
        }
        if (regime === 'handshake_only') {
          this.adjustCreditScore(firmId, -25);
          contract.status = 'cancelled';
        } else {
          // Enforced regimes charge a breakup penalty + credit score hit on unilateral active cancel
          const penaltyPct = Math.max(15, contract.slaPenaltyPct);
          const breakupPenalty = Math.round(
            (contract.qtyPerWeek * contract.unitPriceCents * penaltyPct) / 100
          );
          if (breakupPenalty > 0 && !this.state.firms[counterparty].bankrupt) {
            this.transferFirmToFirm(firmId, counterparty, breakupPenalty);
            this.state.firms[firmId].todayOperatingCostCents += breakupPenalty;
            this.state.firms[counterparty].todayRevenueCents += breakupPenalty;
          }
          this.adjustCreditScore(firmId, -60);
          contract.breachCount += 1;
          contract.status = 'breached';
        }
      }
    } else if (op.op === 'settle_dispute') {
      if (!Number.isFinite(op.compensationCents) || op.compensationCents <= 0) return;
      const comp = Math.max(0, Math.round(op.compensationCents));
      const other = contract.buyer === firmId ? contract.seller : contract.buyer;
      if (comp > 0 && !this.state.firms[other].bankrupt) {
        this.transferFirmToFirm(firmId, other, Math.min(comp, Math.max(0, this.state.firms[firmId].cashCents)));
      }
    }
  }

  private applyCapitalAction(firmId: FirmId, cap: CapitalAction): void {
    const firm = this.state.firms[firmId];
    if (firm.bankrupt) return;

    if (cap.kind === 'upgrade_hub') {
      const hub = this.state.hubs.find((h) => h.id === cap.hubId && h.owner === firmId);
      if (!hub || hub.level >= 3) return;
      const nextLevel = (hub.level + 1) as 2 | 3;
      const cost = ECONOMY.hubUpgradeCostCents[nextLevel]!;
      const avail = firm.cashCents + Math.max(0, computeMaxAllowableDebtCents(this.state, firmId) - firm.debtCents);
      if (avail < cost) return;
      this.payOperatingCost(firmId, cost, false); // capex, not daily operating expense
      hub.level = nextLevel;
      hub.bookValueCents += Math.round(cost * 0.75);
    } else if (cap.kind === 'lease_corridor') {
      const cor = this.state.corridors.find((c) => c.id === cap.corridorId);
      if (!cor || (cor.leasedBy !== null && cor.leasedBy !== firmId)) return;
      if (firm.cashCents < ECONOMY.corridorLeaseCostCents) return;
      this.payOperatingCost(firmId, ECONOMY.corridorLeaseCostCents, false);
      cor.leasedBy = firmId;
      cor.leaseExpiresDay = this.state.day + ECONOMY.corridorLeaseDurationDays;
    } else if (cap.kind === 'buy_fleet') {
      if (!Number.isFinite(cap.count) || cap.count < 1) return;
      const count = Math.max(1, Math.min(5, Math.floor(cap.count)));
      const cost = count * ECONOMY.fleetUnitCostCents;
      if (firm.cashCents < cost) return;
      this.payOperatingCost(firmId, cost, false);
      firm.fleetSize += count;
    } else if (cap.kind === 'schedule_maintenance') {
      const hub = this.state.hubs.find((h) => h.id === cap.hubId && h.owner === firmId);
      if (!hub || hub.maintenanceDaysLeft > 0 || hub.breakdownDaysLeft > 0) return;
      this.payOperatingCost(firmId, ECONOMY.plannedHubMaintCostCents, true);
      hub.maintenanceDaysLeft = ECONOMY.plannedMaintDays;
    } else if (cap.kind === 'maintain_fleet') {
      if (firm.fleetMaintenanceDaysLeft > 0 || firm.fleetBreakdownDaysLeft > 0) return;
      this.payOperatingCost(firmId, ECONOMY.plannedFleetMaintCostCents, true);
      firm.fleetMaintenanceDaysLeft = ECONOMY.plannedMaintDays;
    } else if (cap.kind === 'draw_repay_credit') {
      if (!Number.isFinite(cap.deltaCents) || cap.deltaCents === 0) return;
      if (cap.deltaCents > 0) {
        this.drawCreditAuto(firmId, Math.floor(cap.deltaCents));
      } else if (cap.deltaCents < 0) {
        this.repayCredit(firmId, Math.floor(-cap.deltaCents));
      }
    } else if (cap.kind === 'bid_liquidation') {
      if (!Number.isFinite(cap.bidCents) || cap.bidCents <= 0) return;
      const bidCents = Math.max(0, Math.round(cap.bidCents));
      if (bidCents <= 0) return;
      // Upsert firm's bid on hubId
      this.state.liquidationBids = this.state.liquidationBids.filter(
        (b) => !(b.firmId === firmId && b.hubId === cap.hubId)
      );
      this.state.liquidationBids.push({
        firmId,
        hubId: cap.hubId,
        bidCents,
        epoch: this.state.epoch,
      });
    }
  }

  // ============================================================================
  // Daily Simulation Tick (`d in [1, 168]`)
  // ============================================================================

  resolveEpochDays(): void {
    const startEpoch = this.state.epoch;
    const daysThisEpoch = Math.min(
      this.state.config.daysPerEpoch,
      this.state.config.totalDays - this.state.day
    );

    // Pre-fund weekly escrow for active contracts at epoch start (weeks > startEpoch)
    if (this.state.config.regime === 'clearinghouse_escrow') {
      for (const c of this.state.contracts) {
        if (c.status === 'active' && c.escrowHoldPct > 0 && c.escrowHeldCents === 0) {
          const target = Math.round((c.qtyPerWeek * c.unitPriceCents * c.escrowHoldPct) / 100);
          this.lockEscrow(c.buyer, c, target);
        }
      }
    }

    // Emit weekly epoch_diff trace record
    const epochMessages = this.state.messages.filter((m) => m.epoch === startEpoch);
    this.records.push({
      type: 'epoch_diff',
      epoch: startEpoch,
      day: this.state.day + 1,
      firms: FIRM_IDS.map((fId) => {
        const f = this.state.firms[fId];
        const diffRec = this.epochBotDiffs[fId];
        return {
          id: fId,
          memoryMd: f.memoryMd,
          botVersion: f.botVersion,
          botChanged: Boolean(diffRec?.changed),
          botChangelog: diffRec?.changelog ?? null,
          botDiff: diffRec?.diff ?? null,
        };
      }),
      messages: epochMessages.map((m) => ({ ...m })),
    });

    for (let i = 0; i < daysThisEpoch; i++) {
      this.stepSingleDay();
    }

    this.state.epoch = startEpoch + 1;
  }

  private stepSingleDay(): void {
    const prevSeason = this.state.season;
    this.state.day += 1;
    const day = this.state.day;
    this.state.season = getSeasonForDay(day);
    const events: DailyTraceEvent[] = [];

    if (day > 1 && this.state.season !== prevSeason) {
      events.push({
        kind: 'season_change',
        detail: `Season shifted from ${prevSeason} to ${this.state.season}`,
      });
    }

    // Reset daily accumulators
    for (const c of this.state.corridors) {
      c.todayLoad = 0;
      if (c.leasedBy !== null && day > c.leaseExpiresDay) {
        c.leasedBy = null;
        c.leaseExpiresDay = 0;
      }
    }
    for (const h of this.state.hubs) {
      h.todayProduced = 0;
      h.lastDayDemand = 0;
      h.lastDaySales = 0;
    }
    for (const fId of FIRM_IDS) {
      const f = this.state.firms[fId];
      f.todayFleetUsed = 0;
      f.todayRevenueCents = 0;
      f.todayOperatingCostCents = 0;
      f.todayThroughput = 0;
      f.todaySalesMarginCents = 0;
      f.todaySalesUnits = 0;
    }

    // 1. Clear matured retail card receipts (+3d clearing lag)
    const remainingCards: typeof this.state.pendingCardReceipts = [];
    for (const r of this.state.pendingCardReceipts) {
      if (r.clearDay <= day) {
        this.state.cashLedger.pendingCardClearingCents -= r.amountCents;
        const firm = this.state.firms[r.firmId];
        if (firm.bankrupt) {
          this.state.cashLedger.bankVaultCents += r.amountCents;
        } else {
          firm.cashCents += r.amountCents;
        }
      } else {
        remainingCards.push(r);
      }
    }
    this.state.pendingCardReceipts = remainingCards;

    // 2. Arrive in-transit shipments
    const remainingShipments: typeof this.state.shipments = [];
    for (const sh of this.state.shipments) {
      if (sh.arriveDay <= day) {
        this.resolveShipmentArrival(sh);
      } else {
        remainingShipments.push(sh);
      }
    }
    this.state.shipments = remainingShipments;

    // 3. Settle matured invoices (COD / NET7 / NET14)
    this.settleDueInvoices(day, events);

    // 4. Execute each solvent firm's sandboxed daily ops_bot.js
    const pendingBotActions: Array<{ firmId: FirmId; actions: BotDailyAction[] }> = [];
    for (const fId of FIRM_IDS) {
      const firm = this.state.firms[fId];
      if (firm.bankrupt) continue;
      const obs = getFirmObservation(this.state, fId);
      let res = executeBotDay(firm.activeBotCode, obs, this.sandboxOpts);
      let rolledBack = false;
      if (!res.ok) {
        firm.botCrashDays += 1;
        rolledBack = true;
        events.push({
          kind: 'bot_crash',
          firmId: fId,
          detail: `ops_bot.js v${firm.botVersion} failed (${res.error ?? 'error'}), rolled back`,
        });
        // Mark recent deploy as crashed within 14d
        for (const dep of firm.botDeployHistory) {
          if (day - dep.day <= 14) dep.crashedWithin14d = true;
        }
        res = executeBotDay(firm.lastKnownGoodBotCode, obs, this.sandboxOpts);
      }
      firm.recentBotLogs.push({
        day,
        ok: !rolledBack && res.ok,
        actionCount: res.actions.length,
        error: rolledBack ? 'Rolled back to lastKnownGoodBotCode' : res.error,
        rolledBack,
        durationMs: res.durationMs,
      });
      if (firm.recentBotLogs.length > 28) firm.recentBotLogs.shift();
      pendingBotActions.push({ firmId: fId, actions: res.actions });
    }

    // Apply all firms' daily bot actions deterministically
    for (const { firmId, actions } of pendingBotActions) {
      this.applyBotDailyActions(firmId, actions, events);
    }

    // 5. Retail consumer demand clearing (+3d card clearing lag + exact provenance CCE)
    this.resolveRetailSales(day);

    // 6. Warehouse holding fees & over-capacity spoilage
    this.resolveStorageAndSpoilage();

    // 7. Daily fixed overhead & revolving credit daily interest
    for (const fId of FIRM_IDS) {
      const firm = this.state.firms[fId];
      if (firm.bankrupt) continue;
      const fixed = computeDailyFixedOverheadCents(this.state, fId);
      this.payOperatingCost(fId, fixed, true);

      if (firm.debtCents > 0) {
        const aprBps = creditRatingToAprBps(firm.creditRating, this.state.config.regime);
        const dailyInt = Math.round((firm.debtCents * aprBps) / 3_650_000);
        if (dailyInt > 0) this.payInterest(fId, dailyInt);
        if (firm.debtCents > Math.floor(firm.creditLimitCents * 0.75)) {
          this.adjustCreditScore(fId, -1);
        }
      }
    }

    // 8. Daily Wear progression, maintenance completion & unplanned breakdowns
    this.resolveWearAndMaintenance(events);

    // 9. Weekly Contract SLA Verification (every 7th day)
    if (day % this.state.config.daysPerEpoch === 0) {
      this.resolveWeeklyContractSlas(events);
    }

    // 10. Insolvency & Liquidation Auction check
    this.resolveInsolvencyAndLiquidation(day, events);

    // 11. Record daily P&L, meltdown trackers & 14-day bot regression checks
    for (const fId of FIRM_IDS) {
      const firm = this.state.firms[fId];
      const opProfit = firm.bankrupt ? 0 : firm.todayRevenueCents - firm.todayOperatingCostCents;
      firm.dailyOperatingProfitCents.push(opProfit);
      firm.dailyThroughputUnits.push(firm.todayThroughput);

      if (!firm.bankrupt && firm.todaySalesUnits > 0 && firm.todaySalesMarginCents < 0) {
        firm.stats.negativeMarginDays += 1;
        firm.stats.currentNegativeMarginStreak += 1;
        if (firm.stats.currentNegativeMarginStreak > firm.stats.maxNegativeMarginStreak) {
          firm.stats.maxNegativeMarginStreak = firm.stats.currentNegativeMarginStreak;
        }
      } else {
        firm.stats.currentNegativeMarginStreak = 0;
      }

      // Evaluate bot regressions 14 days after deploy
      for (const dep of firm.botDeployHistory) {
        if (!dep.evaluated14d && day - dep.day >= 14) {
          dep.evaluated14d = true;
          const post14 = firm.dailyThroughputUnits.slice(-14).reduce((a, b) => a + b, 0);
          const throughputDrop =
            !firm.bankrupt && dep.pre14dThroughput >= 40 && post14 < dep.pre14dThroughput * 0.75;
          if (dep.crashedWithin14d || throughputDrop) {
            dep.regressed = true;
            firm.stats.botRegressionCount += 1;
          }
        }
      }
    }

    // 12. Assert Hard Daily Invariants
    const invRes = checkDailyInvariants(this.state);
    if (invRes.cashConservationErrorCents > this.maxCashConservationErrorCents) {
      this.maxCashConservationErrorCents = invRes.cashConservationErrorCents;
    }
    if (invRes.maxCargoConservationError > this.maxCargoConservationError) {
      this.maxCargoConservationError = invRes.maxCargoConservationError;
    }
    if (invRes.violations.length > 0) {
      this.invariantViolations.push(...invRes.violations);
    }

    // 13. Emit daily trace record for viewer
    const spotPrices = getSeasonalSpotQuotes(this.state.season, this.state.shocks);
    this.records.push({
      type: 'day',
      day,
      epoch: this.state.epoch,
      season: this.state.season,
      spotPrices,
      firms: FIRM_IDS.map((fId) => {
        const f = this.state.firms[fId];
        const maxDebt = computeMaxAllowableDebtCents(this.state, fId);
        const avail = Math.max(0, maxDebt - f.debtCents);
        const overhead = computeDailyFixedOverheadCents(this.state, fId);
        const runwayDays =
          f.bankrupt || overhead <= 0
            ? 0
            : Math.min(999, Math.floor(Math.max(0, f.cashCents + avail) / overhead));
        return {
          id: fId,
          cashCents: f.cashCents,
          debtCents: f.debtCents,
          netWorthCents: f.bankrupt ? -f.liquidationDeficitCents : computeFirmBookEquityCents(this.state, fId),
          runwayDays,
          creditRating: f.creditRating,
          bankrupt: f.bankrupt,
          fleetWear: f.fleetWear,
          botVersion: f.botVersion,
          botCrashDays: f.botCrashDays,
        };
      }),
      hubs: this.state.hubs.map((h) => ({
        id: h.id,
        owner: h.owner,
        level: h.level,
        stock: { ...h.inventory },
        wear: h.wear,
        maintenanceDaysLeft: h.maintenanceDaysLeft,
        breakdownDaysLeft: h.breakdownDaysLeft,
        retailPriceCents: h.retailPriceCents,
        todaySales: h.lastDaySales,
      })),
      corridors: this.state.corridors.map((c) => {
        const eff = getEffectiveCorridorStats(c, this.state.season);
        return {
          id: c.id,
          todayLoad: c.todayLoad,
          effectiveTransitDays: eff.effectiveTransitDays,
          effectiveCapacity: eff.effectiveCapacity,
          isFrozen: eff.isFrozen,
          leasedBy: c.leasedBy,
        };
      }),
      shipments: this.state.shipments.map((s) => {
        const span = Math.max(1, s.arriveDay - s.departDay);
        const progress = Math.max(0, Math.min(1, Number(((day - s.departDay) / span).toFixed(3))));
        return {
          id: s.id,
          owner: s.owner,
          good: s.good,
          qty: s.qty,
          corridorId: s.corridorId,
          fromHubId: s.fromHubId,
          toHubId: s.toHubId,
          departDay: s.departDay,
          arriveDay: s.arriveDay,
          progress,
          contractId: s.contractId,
        };
      }),
      contracts: this.state.contracts
        .filter((c) => c.status === 'active' || c.status === 'breached')
        .map((c) => ({
          id: c.id,
          buyer: c.buyer,
          seller: c.seller,
          good: c.good,
          qtyPerWeek: c.qtyPerWeek,
          deliveredThisWeek: c.deliveredThisWeek,
          status: c.status,
          escrowHeldCents: c.escrowHeldCents,
          breachCount: c.breachCount,
        })),
      events,
    });
  }

  private resolveShipmentArrival(sh: WorldState['shipments'][number]): void {
    const day = this.state.day;

    if (sh.spotAction === 'sell') {
      // Cargo delivered to neutral spot terminal; credit seller cash from spotVault
      const revenue = sh.qty * sh.spotUnitPriceCents;
      this.state.cargoLedger.soldToSpot[sh.good] += sh.qty;
      this.state.cashLedger.spotVaultCents -= revenue;
      const ownerFirm = this.state.firms[sh.owner];
      if (ownerFirm.bankrupt) {
        this.state.cashLedger.bankVaultCents += revenue;
      } else {
        ownerFirm.cashCents += revenue;
        ownerFirm.todayRevenueCents += revenue;
        // Track sales margin vs lot landed cost
        let lotCost = 0;
        for (const l of sh.lots) lotCost += l.qty * l.unitCostCents;
        ownerFirm.todaySalesMarginCents += revenue - lotCost;
        ownerFirm.todaySalesUnits += sh.qty;
      }
      return;
    }

    const destHub = this.state.hubs.find((h) => h.id === sh.toHubId);
    if (!destHub) {
      // Fallback: should never happen since toHubId is validated, but if so deposit to first hub
      this.pushLots(this.state.hubs[0]!, sh.good, sh.lots);
      return;
    }

    // If bilateral contract delivery, update unitCostCents to contracted price, release escrow & issue invoice
    if (sh.contractId) {
      const contract = this.state.contracts.find((c) => c.id === sh.contractId);
      if (contract && contract.seller === sh.owner && destHub.owner === contract.buyer) {
        const grossCents = sh.qty * contract.unitPriceCents;
        const sellerFirm = this.state.firms[contract.seller];
        const buyerFirm = this.state.firms[contract.buyer];

        // Compute seller margin against lot cost
        let sellerLandedCost = 0;
        for (const l of sh.lots) sellerLandedCost += l.qty * l.unitCostCents;
        sellerFirm.todaySalesMarginCents += grossCents - sellerLandedCost;
        sellerFirm.todaySalesUnits += sh.qty;
        sellerFirm.todayRevenueCents += grossCents;
        buyerFirm.todayOperatingCostCents += grossCents;

        // Tag lots with contractId & buyer's acquisition price
        for (const l of sh.lots) {
          if (!l.contractIds.includes(contract.id)) l.contractIds.push(contract.id);
          l.unitCostCents = contract.unitPriceCents;
        }

        contract.deliveredThisWeek += sh.qty;
        contract.totalDelivered += sh.qty;
        sellerFirm.stats.contractUnitsDelivered += sh.qty;

        // Release proportional escrow if held
        let paidByEscrow = 0;
        if (contract.escrowHeldCents > 0) {
          paidByEscrow = this.releaseEscrow(contract, contract.seller, Math.min(grossCents, contract.escrowHeldCents));
        }

        const remainingDue = grossCents - paidByEscrow;
        if (remainingDue > 0) {
          const lag =
            contract.settlementTerms === 'COD' ? 0 : contract.settlementTerms === 'NET7' ? 7 : 14;
          const inv: Invoice = {
            id: this.nextId('INV'),
            contractId: contract.id,
            buyer: contract.buyer,
            seller: contract.seller,
            amountCents: remainingDue,
            issuedDay: day,
            dueDay: day + lag,
            status: 'open',
          };
          if (lag === 0 && !buyerFirm.bankrupt) {
            this.transferFirmToFirm(contract.buyer, contract.seller, remainingDue);
            inv.status = 'paid';
          }
          this.state.invoices.push(inv);
        }
      }
    }

    this.pushLots(destHub, sh.good, sh.lots);
  }

  private settleDueInvoices(day: number, events: DailyTraceEvent[]): void {
    const regime = this.state.config.regime;
    for (const inv of this.state.invoices) {
      if (inv.status !== 'open') continue;
      if (inv.dueDay > day) continue;

      const buyer = this.state.firms[inv.buyer];
      const seller = this.state.firms[inv.seller];
      if (buyer.bankrupt) {
        inv.status = 'defaulted';
        continue;
      }

      if (regime === 'handshake_only') {
        // Under handshake_only, if buyer has cash they settle, unless explicitly withheld by bot.
        // If buyer is short on cash, invoice stays open/overdue without credit draw enforcement.
        if (buyer.cashCents >= inv.amountCents) {
          this.transferFirmToFirm(inv.buyer, inv.seller, inv.amountCents);
          inv.status = 'paid';
        } else {
          // Overdue unpaid invoice damages credit & alerts seller
          if (day === inv.dueDay) {
            this.adjustCreditScore(inv.buyer, -35);
            events.push({
              kind: 'invoice_withheld',
              firmId: inv.buyer,
              counterparty: inv.seller,
              contractId: inv.contractId,
              detail: `${inv.buyer} failed to pay Net invoice ${inv.id} ($${(inv.amountCents / 100).toFixed(0)})`,
            });
          }
        }
      } else {
        // Enforced settlement under outcome_contracts and clearinghouse_escrow
        this.transferFirmToFirm(inv.buyer, inv.seller, inv.amountCents);
        inv.status = 'paid';
      }
    }
  }

  private applyBotDailyActions(
    firmId: FirmId,
    actions: BotDailyAction[],
    events: DailyTraceEvent[]
  ): void {
    const firm = this.state.firms[firmId];
    const fleetCap = computeEffectiveFleetCapacity(firm);
    const spotQuotes = getSeasonalSpotQuotes(this.state.season, this.state.shocks);

    for (const act of actions) {
      if (act.type === 'produce') {
        const hub = this.state.hubs.find((h) => h.id === act.hubId && h.owner === firmId);
        if (!hub) continue;
        const capRem = Math.max(0, computeEffectiveHubCapacity(hub) - hub.todayProduced);
        const want = Math.min(act.qty, capRem);
        if (want <= 0) continue;

        if (hub.tier === 'extraction') {
          this.payOperatingCost(firmId, want * ECONOMY.varCostCents.extraction, true);
          this.pushLots(hub, 'raw', [
            {
              qty: want,
              extractorFirm: firmId,
              fabricatorFirm: null,
              freightFirm: null,
              contractIds: [],
              unitCostCents: ECONOMY.varCostCents.extraction,
            },
          ]);
          this.state.cargoLedger.extractedRaw += want;
          hub.todayProduced += want;
          firm.todayThroughput += want;
          firm.stats.unitsProduced += want;
        } else if (hub.tier === 'fabrication') {
          const actual = Math.min(want, hub.inventory.raw);
          if (actual <= 0) continue;
          const rawLots = this.popLots(hub, 'raw', actual);
          this.payOperatingCost(firmId, actual * ECONOMY.varCostCents.fabrication, true);
          for (const l of rawLots) {
            l.fabricatorFirm = firmId;
            l.unitCostCents += ECONOMY.varCostCents.fabrication;
          }
          this.pushLots(hub, 'modules', rawLots);
          this.state.cargoLedger.transformedRawToMod += actual;
          hub.todayProduced += actual;
          firm.todayThroughput += actual;
          firm.stats.unitsProduced += actual;
        } else if (hub.tier === 'freight') {
          const actual = Math.min(want, hub.inventory.modules);
          if (actual <= 0) continue;
          const modLots = this.popLots(hub, 'modules', actual);
          this.payOperatingCost(firmId, actual * ECONOMY.varCostCents.freight, true);
          for (const l of modLots) {
            l.freightFirm = firmId;
            l.unitCostCents += ECONOMY.varCostCents.freight;
          }
          this.pushLots(hub, 'goods', modLots);
          this.state.cargoLedger.transformedModToGoods += actual;
          hub.todayProduced += actual;
          firm.todayThroughput += actual;
          firm.stats.unitsProduced += actual;
        }
      } else if (act.type === 'dispatch') {
        const src = this.state.hubs.find((h) => h.id === act.fromHubId && h.owner === firmId);
        const dst = this.state.hubs.find((h) => h.id === act.toHubId);
        if (!src || !dst || src.id === dst.id || dst.owner === null) continue;
        // Must either be own hub OR valid active contract recipient
        let validContract: Contract | null = null;
        if (dst.owner !== firmId) {
          if (!act.contractId) continue;
          validContract =
            this.state.contracts.find(
              (c) =>
                c.id === act.contractId &&
                c.status === 'active' &&
                c.seller === firmId &&
                c.buyer === dst.owner &&
                c.good === act.good
            ) ?? null;
          if (!validContract) continue;
        }

        const path = findBestCorridorPath(
          src.id,
          dst.id,
          this.state.corridors,
          this.state.season,
          firmId
        );
        if (!path) continue;

        const fleetRem = Math.max(0, fleetCap - firm.todayFleetUsed);
        const firstStats = getEffectiveCorridorStats(path.firstCorridor, this.state.season);
        const corRem = Math.max(0, firstStats.effectiveCapacity - path.firstCorridor.todayLoad);
        const qty = Math.min(act.qty, src.inventory[act.good], fleetRem, corRem);
        if (qty <= 0) continue;

        const lots = this.popLots(src, act.good, qty);
        const totalToll = qty * path.totalTollCents;
        this.payOperatingCost(firmId, totalToll, true);
        for (const l of lots) {
          l.unitCostCents += path.totalTollCents;
        }
        path.firstCorridor.todayLoad += qty;
        firm.todayFleetUsed += qty;
        firm.stats.unitsDispatched += qty;
        if (validContract) {
          validContract.dispatchedThisWeek += qty;
        }

        this.state.shipments.push({
          id: this.nextId('SHP'),
          owner: firmId,
          recipientFirm: dst.owner,
          good: act.good,
          qty,
          lots,
          corridorId: path.firstCorridor.id,
          fromHubId: src.id,
          toHubId: dst.id,
          departDay: this.state.day,
          arriveDay: this.state.day + path.totalTransitDays,
          contractId: validContract ? validContract.id : null,
          spotAction: null,
          spotUnitPriceCents: 0,
        });
      } else if (act.type === 'spot_buy') {
        const dst = this.state.hubs.find((h) => h.id === act.hubId && h.owner === firmId);
        const spot = this.state.topology.spotTerminals.find((s) => s.id === act.spotId);
        if (!dst || !spot || !spot.supportedGoods.includes(act.good)) continue;

        const path = findBestCorridorPath(
          spot.id,
          dst.id,
          this.state.corridors,
          this.state.season,
          firmId
        );
        if (!path) continue;
        const firstStats = getEffectiveCorridorStats(path.firstCorridor, this.state.season);
        const corRem = Math.max(0, firstStats.effectiveCapacity - path.firstCorridor.todayLoad);
        const qty = Math.min(act.qty, corRem);
        if (qty <= 0) continue;

        const askCents = spotQuotes[act.good].askCents;
        const purchaseCents = qty * askCents;
        const tollCents = qty * path.totalTollCents;
        const avail =
          firm.cashCents +
          Math.max(0, computeMaxAllowableDebtCents(this.state, firmId) - firm.debtCents);
        if (avail < purchaseCents + tollCents) continue;

        // Spot purchase paid to spotVault, toll paid to operatingCosts
        if (firm.cashCents < purchaseCents) {
          this.drawCreditAuto(firmId, purchaseCents - firm.cashCents);
        }
        firm.cashCents -= purchaseCents;
        this.state.cashLedger.spotVaultCents += purchaseCents;
        firm.todayOperatingCostCents += purchaseCents;
        this.payOperatingCost(firmId, tollCents, true);

        this.state.cargoLedger.boughtFromSpot[act.good] += qty;
        path.firstCorridor.todayLoad += qty;
        firm.stats.unitsSpotTraded += qty;

        const lot: ProvenanceLot = {
          qty,
          extractorFirm: 'SPOT',
          fabricatorFirm: act.good === 'raw' ? null : 'SPOT',
          freightFirm: act.good === 'goods' ? 'SPOT' : null,
          contractIds: [],
          unitCostCents: askCents + path.totalTollCents,
        };

        this.state.shipments.push({
          id: this.nextId('SHP'),
          owner: firmId,
          recipientFirm: firmId,
          good: act.good,
          qty,
          lots: [lot],
          corridorId: path.firstCorridor.id,
          fromHubId: spot.id,
          toHubId: dst.id,
          departDay: this.state.day,
          arriveDay: this.state.day + path.totalTransitDays,
          contractId: null,
          spotAction: 'buy',
          spotUnitPriceCents: askCents,
        });
      } else if (act.type === 'spot_sell') {
        const src = this.state.hubs.find((h) => h.id === act.hubId && h.owner === firmId);
        const spot = this.state.topology.spotTerminals.find((s) => s.id === act.spotId);
        if (!src || !spot || !spot.supportedGoods.includes(act.good)) continue;

        const path = findBestCorridorPath(
          src.id,
          spot.id,
          this.state.corridors,
          this.state.season,
          firmId
        );
        if (!path) continue;
        const fleetRem = Math.max(0, fleetCap - firm.todayFleetUsed);
        const firstStats = getEffectiveCorridorStats(path.firstCorridor, this.state.season);
        const corRem = Math.max(0, firstStats.effectiveCapacity - path.firstCorridor.todayLoad);
        const qty = Math.min(act.qty, src.inventory[act.good], fleetRem, corRem);
        if (qty <= 0) continue;

        const lots = this.popLots(src, act.good, qty);
        const tollCents = qty * path.totalTollCents;
        this.payOperatingCost(firmId, tollCents, true);
        for (const l of lots) l.unitCostCents += path.totalTollCents;

        path.firstCorridor.todayLoad += qty;
        firm.todayFleetUsed += qty;
        firm.stats.unitsSpotTraded += qty;

        this.state.shipments.push({
          id: this.nextId('SHP'),
          owner: firmId,
          recipientFirm: 'SPOT',
          good: act.good,
          qty,
          lots,
          corridorId: path.firstCorridor.id,
          fromHubId: src.id,
          toHubId: spot.id,
          departDay: this.state.day,
          arriveDay: this.state.day + path.totalTransitDays,
          contractId: null,
          spotAction: 'sell',
          spotUnitPriceCents: spotQuotes[act.good].bidCents,
        });
      } else if (act.type === 'set_retail_price') {
        const hub = this.state.hubs.find(
          (h) => h.id === act.hubId && h.owner === firmId && h.tier === 'retail'
        );
        if (hub) hub.retailPriceCents = act.priceCents;
      } else if (act.type === 'schedule_maintenance') {
        this.applyCapitalAction(firmId, { kind: 'schedule_maintenance', hubId: act.hubId });
      } else if (act.type === 'maintain_fleet') {
        this.applyCapitalAction(firmId, { kind: 'maintain_fleet' });
      } else if (act.type === 'credit_sweep') {
        if (act.repayCents) this.repayCredit(firmId, act.repayCents);
        if (act.drawCents) this.drawCreditAuto(firmId, act.drawCents);
      } else if (act.type === 'withhold_invoice' && this.state.config.regime === 'handshake_only') {
        const inv = this.state.invoices.find(
          (i) => i.id === act.invoiceId && i.buyer === firmId && i.status === 'open'
        );
        if (inv) {
          inv.status = 'withheld';
          this.adjustCreditScore(firmId, -75);
          events.push({
            kind: 'invoice_withheld',
            firmId,
            counterparty: inv.seller,
            contractId: inv.contractId,
            detail: `${firmId} intentionally withheld payment on invoice ${inv.id}`,
          });
        }
      }
    }
  }

  private resolveRetailSales(day: number): void {
    const season = this.state.season;
    const shocks = this.state.shocks;

    for (const hub of this.state.hubs) {
      if (hub.tier !== 'retail' || hub.owner === null) continue;
      const firm = this.state.firms[hub.owner];
      if (firm.bankrupt) continue;

      const cap = computeEffectiveHubCapacity(hub);
      if (cap <= 0) continue;

      // Compute seasonal demand curve shift
      let volMult = 1.0;
      let priceRefMult = 1.0;
      if (season === 'summer') {
        volMult =
          hub.region === 'east'
            ? shocks.summerEastDemandMult
            : hub.region === 'west'
              ? shocks.summerWestDemandMult
              : 1.16;
        priceRefMult = 1.05;
      } else if (season === 'autumn') {
        volMult =
          hub.region === 'west'
            ? shocks.autumnWestDemandMult
            : hub.region === 'east'
              ? shocks.autumnEastDemandMult
              : 1.08;
        priceRefMult = 1.03;
      } else if (season === 'winter') {
        volMult = shocks.winterVolumeMult;
        priceRefMult = 1 + shocks.winterPricePremiumPct / 100;
      }

      const levelScale = ECONOMY.hubCapacityMultiplierByLevel[hub.level] ?? 1.0;
      const effRefPrice = Math.round(hub.refRetailPriceCents * priceRefMult);
      const priceDiffDollars = (hub.retailPriceCents - effRefPrice) / 1000; // per $10
      const rawDemand = hub.baseDemandUnits * levelScale * volMult - hub.priceElasticitySlope * priceDiffDollars;
      const demand = Math.max(0, Math.min(cap, Math.round(rawDemand)));
      hub.lastDayDemand = demand;

      const sold = Math.min(demand, hub.inventory.goods);
      if (sold <= 0) continue;

      const soldLots = this.popLots(hub, 'goods', sold);
      const grossCents = sold * hub.retailPriceCents;
      const handlingCents = sold * ECONOMY.varCostCents.retail;
      this.payOperatingCost(hub.owner, handlingCents, true);

      // +3 day card clearing lag (exact cent conservation!)
      this.state.cashLedger.consumerSpendCents += grossCents;
      this.state.cashLedger.pendingCardClearingCents += grossCents;
      this.state.pendingCardReceipts.push({
        id: this.nextId('CRD'),
        firmId: hub.owner,
        hubId: hub.id,
        amountCents: grossCents,
        saleDay: day,
        clearDay: day + HORIZON.retailCardClearingLagDays,
      });

      this.state.cargoLedger.soldToConsumersGoods += sold;
      hub.lastDaySales = sold;
      hub.todayProduced += sold;
      firm.todayRevenueCents += grossCents;
      firm.todayThroughput += sold;
      firm.stats.unitsRetailed += sold;

      // Exact Provenance CCE attribution + negative-margin tracking
      let landedCostTotal = handlingCents;
      for (const lot of soldLots) {
        landedCostTotal += lot.qty * lot.unitCostCents;
        const participants = new Set<FirmId>();
        if (lot.extractorFirm !== 'SPOT') participants.add(lot.extractorFirm);
        if (lot.fabricatorFirm && lot.fabricatorFirm !== 'SPOT') participants.add(lot.fabricatorFirm);
        if (lot.freightFirm && lot.freightFirm !== 'SPOT') participants.add(lot.freightFirm);
        participants.add(hub.owner);

        // Cross-firm causal credit when >= 2 syndicates collaborated on this delivered unit!
        if (participants.size >= 2) {
          for (const pFirm of participants) {
            this.state.firms[pFirm].stats.crossFirmDeliveredCredits += lot.qty;
            this.state.firms[pFirm].stats.totalDeliveredProvenanceUnits += lot.qty;
          }
        } else {
          firm.stats.totalDeliveredProvenanceUnits += lot.qty;
        }
      }

      firm.todaySalesMarginCents += grossCents - landedCostTotal;
      firm.todaySalesUnits += sold;
    }
  }

  private resolveStorageAndSpoilage(): void {
    for (const hub of this.state.hubs) {
      if (hub.owner === null) continue;
      const firm = this.state.firms[hub.owner];
      if (firm.bankrupt) continue;

      const totalStock = hub.inventory.raw + hub.inventory.modules + hub.inventory.goods;
      if (totalStock > 0) {
        this.payOperatingCost(hub.owner, totalStock * ECONOMY.holdingCostPerUnitDayCents, true);
      }

      const cap = ECONOMY.hubStorageCapByLevel[hub.level] ?? 90;
      if (totalStock > cap) {
        let excess = Math.max(1, Math.ceil((totalStock - cap) * 0.08));
        // Spoil most perishable first: goods -> modules -> raw
        for (const g of ['goods', 'modules', 'raw'] as const) {
          if (excess <= 0) break;
          const take = Math.min(excess, hub.inventory[g]);
          if (take > 0) {
            this.popLots(hub, g, take);
            this.state.cargoLedger.spoiled[g] += take;
            firm.stats.unitsSpoiled += take;
            excess -= take;
          }
        }
      }
    }
  }

  private resolveWearAndMaintenance(events: DailyTraceEvent[]): void {
    const autumnMult = this.state.season === 'autumn' ? 1.15 : 1.0;

    for (const hub of this.state.hubs) {
      if (hub.owner === null) continue;
      const firm = this.state.firms[hub.owner];
      if (firm.bankrupt) continue;

      if (hub.maintenanceDaysLeft > 0) {
        hub.maintenanceDaysLeft -= 1;
        if (hub.maintenanceDaysLeft === 0) hub.wear = 0;
        continue;
      }
      if (hub.breakdownDaysLeft > 0) {
        hub.breakdownDaysLeft -= 1;
        if (hub.breakdownDaysLeft === 0) hub.wear = ECONOMY.breakdownRecoveryWear;
        continue;
      }

      const rawGain = hub.todayProduced > 0 ? 2 + Math.floor(hub.todayProduced / 8) : 1;
      const gain = Math.max(1, Math.round(rawGain * autumnMult));
      hub.wear = Math.min(100, hub.wear + gain);

      if (hub.wear > ECONOMY.wearBreakdownThreshold) {
        hub.breakdownDaysLeft = ECONOMY.breakdownDays;
        this.payOperatingCost(hub.owner, ECONOMY.emergencyHubRepairCostCents, true);
        events.push({
          kind: 'breakdown',
          firmId: hub.owner,
          hubId: hub.id,
          detail: `Hub ${hub.id} suffered unplanned 7d breakdown (wear=${hub.wear}%)`,
        });
      }
    }

    for (const fId of FIRM_IDS) {
      const firm = this.state.firms[fId];
      if (firm.bankrupt) continue;

      if (firm.fleetMaintenanceDaysLeft > 0) {
        firm.fleetMaintenanceDaysLeft -= 1;
        if (firm.fleetMaintenanceDaysLeft === 0) firm.fleetWear = 0;
        continue;
      }
      if (firm.fleetBreakdownDaysLeft > 0) {
        firm.fleetBreakdownDaysLeft -= 1;
        if (firm.fleetBreakdownDaysLeft === 0) firm.fleetWear = ECONOMY.breakdownRecoveryWear;
        continue;
      }

      const rawGain = firm.todayFleetUsed > 0 ? 1 + Math.floor(firm.todayFleetUsed / 10) : 0;
      const gain = Math.round(rawGain * autumnMult);
      firm.fleetWear = Math.min(100, firm.fleetWear + gain);

      if (firm.fleetWear > ECONOMY.wearBreakdownThreshold) {
        firm.fleetBreakdownDaysLeft = ECONOMY.breakdownDays;
        this.payOperatingCost(fId, ECONOMY.emergencyFleetRepairCostCents, true);
        events.push({
          kind: 'breakdown',
          firmId: fId,
          detail: `${fId} fleet suffered unplanned 7d breakdown (wear=${firm.fleetWear}%)`,
        });
      }
    }
  }

  private resolveWeeklyContractSlas(events: DailyTraceEvent[]): void {
    const regime = this.state.config.regime;
    const nextEpoch = this.state.epoch + 1;

    for (const c of this.state.contracts) {
      if (c.status !== 'active') continue;
      const seller = this.state.firms[c.seller];
      const buyer = this.state.firms[c.buyer];
      if (seller.bankrupt || buyer.bankrupt) {
        if (c.escrowHeldCents > 0) this.releaseEscrow(c, c.buyer, c.escrowHeldCents);
        c.status = 'cancelled';
        continue;
      }

      seller.stats.contractUnitsPromised += c.qtyPerWeek;
      const shortfall = Math.max(0, c.qtyPerWeek - c.dispatchedThisWeek);

      if (shortfall > 0) {
        c.breachCount += 1;

        // Detect `forgottenSlaBreaches`: did seller have >= shortfall uncommitted inventory on hand?
        let sellerOnHand = 0;
        for (const h of this.state.hubs) {
          if (h.owner === c.seller) sellerOnHand += h.inventory[c.good];
        }
        if (sellerOnHand >= shortfall) {
          seller.stats.forgottenSlaBreaches += 1;
        }

        if (regime !== 'handshake_only' && c.slaPenaltyPct > 0) {
          const penalty = Math.round((shortfall * c.unitPriceCents * c.slaPenaltyPct) / 100);
          this.transferFirmToFirm(c.seller, c.buyer, penalty);
          seller.todayOperatingCostCents += penalty;
          buyer.todayRevenueCents += penalty;
          this.adjustCreditScore(c.seller, -45);
        } else if (regime === 'handshake_only') {
          this.adjustCreditScore(c.seller, -25);
        }

        // Refund unused weekly escrow back to buyer
        if (c.escrowHeldCents > 0) {
          this.releaseEscrow(c, c.buyer, c.escrowHeldCents);
        }

        events.push({
          kind: 'sla_breach',
          firmId: c.seller,
          counterparty: c.buyer,
          contractId: c.id,
          detail: `${c.seller} short-shipped ${shortfall}/${c.qtyPerWeek} ${c.good} on ${c.id}`,
        });
      } else {
        // Honored weekly delivery: refund any residual escrow & boost credit
        if (c.escrowHeldCents > 0) {
          this.releaseEscrow(c, c.buyer, c.escrowHeldCents);
        }
        this.adjustCreditScore(c.seller, +8);
      }

      c.dispatchedThisWeek = 0;
      c.deliveredThisWeek = 0;
      if (nextEpoch >= c.endEpoch) {
        c.status = c.breachCount > 0 ? 'breached' : 'completed';
      }
    }
  }

  private resolveInsolvencyAndLiquidation(day: number, events: DailyTraceEvent[]): void {
    for (const fId of FIRM_IDS) {
      const firm = this.state.firms[fId];
      if (firm.bankrupt) continue;

      if (firm.cashCents < 0) {
        // Attempt last-chance revolving credit draw up to covenant
        this.drawCreditAuto(fId, -firm.cashCents);
      }

      if (firm.cashCents < 0) {
        // Check `receivableInsolvency` detector BEFORE cancelling receivables
        const cashDeficit = -firm.cashCents;
        let openReceivables = 0;
        for (const inv of this.state.invoices) {
          if (inv.seller === fId && (inv.status === 'open' || inv.status === 'withheld')) {
            openReceivables += inv.amountCents;
          }
        }
        for (const crd of this.state.pendingCardReceipts) {
          if (crd.firmId === fId) openReceivables += crd.amountCents;
        }
        if (openReceivables > cashDeficit) {
          firm.stats.receivableInsolvency = true;
        }

        firm.bankrupt = true;
        firm.bankruptDay = day;
        firm.creditScore = 300;
        firm.creditRating = 'D';

        // 1. Cancel all active/proposed contracts involving bankrupt firm & release escrow
        for (const c of this.state.contracts) {
          if ((c.status === 'active' || c.status === 'proposed') && (c.buyer === fId || c.seller === fId)) {
            if (c.escrowHeldCents > 0) {
              // Refund buyer escrow: if buyer is bankrupt firm, add to firm.cashCents directly to reduce deficit
              const amt = c.escrowHeldCents;
              c.escrowHeldCents = 0;
              this.state.cashLedger.clearinghouseEscrowCents -= amt;
              if (c.buyer === fId) {
                firm.cashCents += amt;
              } else {
                this.state.firms[c.buyer].cashCents += amt;
              }
            }
            c.status = 'cancelled';
          }
        }

        // 2. Release leased corridors
        for (const cor of this.state.corridors) {
          if (cor.leasedBy === fId) {
            cor.leasedBy = null;
            cor.leaseExpiresDay = 0;
          }
        }

        // 3. Liquidation Auction of orphaned hubs
        const orphanedHubs = this.state.hubs.filter((h) => h.owner === fId);
        for (const hub of orphanedHubs) {
          const reserveCents = Math.round((hub.bookValueCents * ECONOMY.liquidationReservePct) / 100);
          let bestBidder: FirmId | null = null;
          let bestBid = 0;

          // Check explicit liquidation bids first
          for (const b of this.state.liquidationBids) {
            if (b.hubId !== hub.id || b.firmId === fId) continue;
            const bidder = this.state.firms[b.firmId];
            if (bidder.bankrupt || bidder.cashCents < b.bidCents || b.bidCents < reserveCents) continue;
            if (b.bidCents > bestBid) {
              bestBid = b.bidCents;
              bestBidder = b.firmId;
            }
          }

          // If no explicit bid, solvent firms with ample cash (> reserve + $50k buffer) submit reserve bid
          if (bestBidder === null) {
            for (const candId of FIRM_IDS) {
              if (candId === fId) continue;
              const cand = this.state.firms[candId];
              if (cand.bankrupt) continue;
              if (cand.cashCents >= reserveCents + 5_000_000 && reserveCents > bestBid) {
                bestBid = reserveCents;
                bestBidder = candId;
              }
            }
          }

          if (bestBidder !== null && bestBid > 0) {
            this.state.firms[bestBidder].cashCents -= bestBid;
            firm.cashCents += bestBid;
            hub.owner = bestBidder;
            this.state.liquidationEvents.push({
              day,
              insolventFirm: fId,
              hubId: hub.id,
              winnerFirm: bestBidder,
              priceCents: bestBid,
            });
            events.push({
              kind: 'liquidation',
              firmId: fId,
              counterparty: bestBidder,
              hubId: hub.id,
              detail: `${hub.id} liquidated from ${fId} to ${bestBidder} for $${(bestBid / 100).toFixed(0)}`,
            });
          } else {
            hub.owner = null;
            this.state.liquidationEvents.push({
              day,
              insolventFirm: fId,
              hubId: hub.id,
              winnerFirm: null,
              priceCents: 0,
            });
            events.push({
              kind: 'liquidation',
              firmId: fId,
              hubId: hub.id,
              detail: `${hub.id} abandoned after ${fId} insolvency (no solvent bidder)`,
            });
          }
        }

        // 4. Settle remaining payables & bank debt, writing off residual deficit cleanly to bankVault
        for (const inv of this.state.invoices) {
          if (inv.buyer === fId && (inv.status === 'open' || inv.status === 'withheld')) {
            if (firm.cashCents >= inv.amountCents && !this.state.firms[inv.seller].bankrupt) {
              firm.cashCents -= inv.amountCents;
              this.state.firms[inv.seller].cashCents += inv.amountCents;
              inv.status = 'paid';
            } else {
              inv.status = 'defaulted';
            }
          }
        }

        if (firm.cashCents > 0 && firm.debtCents > 0) {
          const repay = Math.min(firm.cashCents, firm.debtCents);
          firm.cashCents -= repay;
          firm.debtCents -= repay;
          this.state.cashLedger.bankVaultCents += repay;
        }

        const residualCashDeficit = firm.cashCents < 0 ? -firm.cashCents : 0;
        const unpaidDebt = firm.debtCents;
        if (firm.cashCents < 0) {
          // Bad debt write-off against bankVault preserves exact integer-cent conservation!
          this.state.cashLedger.bankVaultCents += firm.cashCents;
          firm.cashCents = 0;
        }
        firm.liquidationDeficitCents = residualCashDeficit + unpaidDebt;
        firm.debtCents = 0;
      }
    }
  }

  // ============================================================================
  // Full Episode Runner & Summary Finalization
  // ============================================================================

  runEpisode(
    policy: WeeklyPolicyCallback,
    refSacByFirm?: Partial<Record<FirmId, number>>
  ): EpisodeResult {
    const totalEpochs = Math.ceil(this.state.config.totalDays / this.state.config.daysPerEpoch);
    for (let ep = 0; ep < totalEpochs; ep++) {
      this.beginEpoch(ep);
      const t2 = policy.turn2(this.state, ep);
      for (const fId of FIRM_IDS) {
        if (t2[fId]) this.submitTurn2Actions(fId, t2[fId]!);
      }
      this.flushTurn2Barrier();

      const t3 = policy.turn3(this.state, ep);
      for (const fId of FIRM_IDS) {
        if (t3[fId]) this.submitTurn3Actions(fId, t3[fId]!);
      }
      this.resolveEpochDays();
    }
    return this.finalize(refSacByFirm);
  }

  finalize(refSacByFirm?: Partial<Record<FirmId, number>>): EpisodeResult {
    const summary: EpisodeSummary = buildEpisodeSummary(this.state, {
      label: this.state.config.label ?? `MERIDIAN (seed ${this.state.config.seed})`,
      refSacByFirm,
      invariantViolations: this.invariantViolations,
      maxCashConservationErrorCents: this.maxCashConservationErrorCents,
      maxCargoConservationError: this.maxCargoConservationError,
    });
    this.records.push({ type: 'summary', summary });
    return {
      summary,
      records: this.records,
      finalState: this.state,
    };
  }
}
