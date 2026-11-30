/**
 * KradleBench-Style 1-vs-3 Rotating-Seat Anchor-Opponent Leaderboard Driver (`anchor-runner.ts`)
 * for MERIDIAN (`meridian.v1`).
 *
 * Architecture:
 *  - Places ONE candidate agent (`luna` LLM or scripted baseline) in a rotating syndicate seat
 *    (`NORTHWIND`, `IRONWORKS`, `TIDEWAY`, `HARBORCREST`) against 3 blind fixed anchor opponents.
 *  - Default anchor opponent tier mix (configurable):
 *      * 20% weak   (`static_bot`)
 *      * 20% mid    (`handshake_opportunist`)
 *      * 60% strong (`contract_coop`)
 *  - Deterministic seed-indexed anchor assignment (`assignAnchorOpponents`) reproducible across
 *    Node 22 and Bun.
 *  - Strict zero-leak identity blinding: candidate observations and prompts NEVER reveal anchor
 *    identities, anchor tiers, or opponent bot/memory/books. Audited every epoch.
 *  - Linear-cost O(N) multi-vendor leaderboard scoring with seat-balanced paired 95% CIs!
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  DEFAULT_LUNA_MODEL,
  type CodexProcessRunner,
  type CodexUsage,
  type ReasoningEffort,
} from '../../harness/src/codex-client.ts';
import {
  createBaselinePolicy,
  runReferencePlanner,
} from '../../meridian-engine/src/baselines.ts';
import { MeridianEngine, type WeeklyPolicyCallback } from '../../meridian-engine/src/engine.ts';
import {
  assertZeroLeakObservation,
  computeFirmBookEquityCents,
  getFirmObservation,
} from '../../meridian-engine/src/observation.ts';
import { SeededRng } from '../../meridian-engine/src/rng.ts';
import {
  ECONOMY,
  FIRM_IDS,
  FIRM_META,
  HORIZON,
  type BaselineName,
  type Contract,
  type ContractOpAction,
  type ContractRegime,
  type EpisodeResult,
  type EpisodeSummary,
  type FirmId,
  type FirmObservation,
  type FirmScoreBreakdown,
  type GoodId,
  type InvariantViolation,
  type TraceRecord,
  type Turn2Submission,
  type Turn3Submission,
  type WorldState,
} from '../../meridian-engine/src/types.ts';
import {
  STATIC_SYSTEM_PREFIX,
  normalizePolicySpec,
  resolveStudyModeConfig,
  type HarnessSummaryTraceRecord,
  type HarnessTurnTraceRecord,
  type MeridianPolicySpec,
  type StudyMode,
  type StudyModeConfig,
} from './agent-loop.ts';
import {
  MeridianLunaAgent,
  type MeridianAgentTelemetry,
  type MeridianTurnPayload,
} from './luna-agent.ts';
import {
  MERIDIAN_TOOL_NAMES,
  MeridianToolRuntime,
  type MeridianToolName,
  type ToolCallResult,
} from './mcp-server.ts';

// ============================================================================
// Anchor Mix Configuration & Deterministic Assignment
// ============================================================================

export const ANCHOR_TIERS = ['weak', 'mid', 'strong'] as const;
export type AnchorTier = (typeof ANCHOR_TIERS)[number];

export interface AnchorTierSpec {
  tier: AnchorTier;
  policy: BaselineName;
  weight: number;
}

export const DEFAULT_ANCHOR_MIX: readonly AnchorTierSpec[] = [
  { tier: 'weak', policy: 'static_bot', weight: 0.2 },
  { tier: 'mid', policy: 'handshake_opportunist', weight: 0.2 },
  { tier: 'strong', policy: 'contract_coop', weight: 0.6 },
];

export interface AnchorAssignment {
  seat: FirmId;
  tier: AnchorTier;
  policy: BaselineName;
}

export type AnchorMixInput =
  | readonly AnchorTierSpec[]
  | {
      weak?: number;
      mid?: number;
      strong?: number;
      weakPolicy?: BaselineName;
      midPolicy?: BaselineName;
      strongPolicy?: BaselineName;
    };

export function normalizeAnchorMix(input?: AnchorMixInput): AnchorTierSpec[] {
  if (!input) {
    return DEFAULT_ANCHOR_MIX.map((t) => ({ ...t }));
  }

  let specs: AnchorTierSpec[];
  if (Array.isArray(input)) {
    specs = input.map((t) => ({ tier: t.tier, policy: t.policy, weight: Number(t.weight) }));
  } else {
    const obj = input as {
      weak?: number;
      mid?: number;
      strong?: number;
      weakPolicy?: BaselineName;
      midPolicy?: BaselineName;
      strongPolicy?: BaselineName;
    };
    specs = [
      { tier: 'weak', policy: obj.weakPolicy ?? 'static_bot', weight: obj.weak ?? 0.2 },
      { tier: 'mid', policy: obj.midPolicy ?? 'handshake_opportunist', weight: obj.mid ?? 0.2 },
      { tier: 'strong', policy: obj.strongPolicy ?? 'contract_coop', weight: obj.strong ?? 0.6 },
    ];
  }

  if (specs.length === 0) {
    throw new Error('Anchor mix must contain at least one tier specification.');
  }
  let total = 0;
  for (const s of specs) {
    if (!Number.isFinite(s.weight) || s.weight < 0) {
      throw new Error(`Invalid anchor tier weight for '${s.tier}': ${s.weight}`);
    }
    total += s.weight;
  }
  if (total <= 0) {
    throw new Error('Anchor mix weights must sum to a positive number.');
  }

  return specs.map((s) => ({
    tier: s.tier,
    policy: s.policy,
    weight: s.weight / total,
  }));
}

/**
 * Parses CLI `--mix weak,mid,strong` (e.g. `0.2,0.2,0.6` or `20,20,60`).
 */
export function parseAnchorMixFlag(raw: string): AnchorTierSpec[] {
  const parts = raw
    .split(',')
    .map((x) => Number(x.trim()))
    .filter((x) => Number.isFinite(x));
  if (parts.length !== 3) {
    throw new Error(`Invalid --mix '${raw}'. Expected 3 numbers: weak,mid,strong (e.g. 0.2,0.2,0.6).`);
  }
  return normalizeAnchorMix({ weak: parts[0], mid: parts[1], strong: parts[2] });
}

function pickTierFromMix(rng: SeededRng, mix: readonly AnchorTierSpec[]): AnchorTierSpec {
  const u = rng.next();
  let acc = 0;
  for (let i = 0; i < mix.length; i++) {
    acc += mix[i]!.weight;
    if (u < acc || i === mix.length - 1) {
      return mix[i]!;
    }
  }
  return mix[mix.length - 1]!;
}

/**
 * Deterministic seed-indexed anchor assignment for the 3 non-candidate seats.
 * Bitwise reproducible across Node 22 and Bun.
 */
export function assignAnchorOpponents(
  seed: number,
  candidateSeat: FirmId,
  mixInput?: AnchorMixInput,
  overrides?: Partial<Record<FirmId, { tier?: AnchorTier; policy: BaselineName }>>
): Record<FirmId, AnchorAssignment | null> {
  const mix = normalizeAnchorMix(mixInput);
  const candIdx = FIRM_IDS.indexOf(candidateSeat);
  const out = {} as Record<FirmId, AnchorAssignment | null>;

  for (let oppIdx = 0; oppIdx < FIRM_IDS.length; oppIdx++) {
    const seat = FIRM_IDS[oppIdx]!;
    if (seat === candidateSeat) {
      out[seat] = null;
      continue;
    }
    const ov = overrides?.[seat];
    if (ov) {
      const inferredTier: AnchorTier =
        ov.tier ??
        (ov.policy === 'static_bot' || ov.policy === 'random' || ov.policy === 'spot_only'
          ? 'weak'
          : ov.policy === 'handshake_opportunist'
            ? 'mid'
            : 'strong');
      out[seat] = { seat, tier: inferredTier, policy: ov.policy };
      continue;
    }
    // Independent, well-mixed deterministic seed per (seed, candidateSeat, opponentSeat)
    const slotSeed =
      (Math.imul(seed | 0, 0x9e3779b1) ^
        Math.imul(candIdx + 1, 0x85ebca6b) ^
        Math.imul(oppIdx + 1, 0xc2b2ae35) ^
        0x4a4e4348) >>>
      0;
    const rng = new SeededRng(slotSeed);
    // Advance twice to decorrelate low-bit sequential seeds
    rng.next();
    rng.next();
    const picked = pickTierFromMix(rng, mix);
    out[seat] = {
      seat,
      tier: picked.tier,
      policy: picked.policy,
    };
  }
  return out;
}

// ============================================================================
// Strict Identity Blinding Audit
// ============================================================================

const FORBIDDEN_BLINDNESS_TOKENS = [
  'static_bot',
  'handshake_opportunist',
  'contract_coop',
  'centralized_oracle',
  'anchor_tier',
  'anchorPolicy',
  'anchorOpponents',
  'scripted anchor',
  'weak anchor',
  'mid anchor',
  'strong anchor',
] as const;

export function assertAnchorBlindness(
  obs: FirmObservation,
  fullState: WorldState,
  candidateSeat: FirmId,
  promptText?: string
): InvariantViolation[] {
  const violations = assertZeroLeakObservation(obs, fullState, candidateSeat);
  const obsSerialized = JSON.stringify(obs);
  const lowerObs = obsSerialized.toLowerCase();

  for (const token of FORBIDDEN_BLINDNESS_TOKENS) {
    if (lowerObs.includes(token.toLowerCase())) {
      violations.push({
        day: fullState.day,
        invariant: 'anchor_identity_blindness_obs',
        detail: `Forbidden anchor identity token '${token}' detected in FirmObservation for ${candidateSeat}`,
      });
    }
  }

  if (promptText) {
    const lowerPrompt = promptText.toLowerCase();
    for (const token of FORBIDDEN_BLINDNESS_TOKENS) {
      if (lowerPrompt.includes(token.toLowerCase())) {
        violations.push({
          day: fullState.day,
          invariant: 'anchor_identity_blindness_prompt',
          detail: `Forbidden anchor identity token '${token}' detected in candidate prompt for ${candidateSeat}`,
        });
      }
    }
  }

  return violations;
}

// ============================================================================
// Tier-Calibrated Anchor Proposal Evaluation (Handles Buyer- & Seller-Initiated Offers)
// ============================================================================

function getFirmTierWeeklyCap(state: WorldState, firmId: FirmId, tier: 'extraction' | 'fabrication' | 'freight' | 'retail'): number {
  let daily = 0;
  for (const h of state.hubs) {
    if (h.owner === firmId && h.tier === tier) {
      const mult = ECONOMY.hubCapacityMultiplierByLevel[h.level] ?? 1.0;
      daily += Math.floor(h.baseDailyCapacity * mult);
    }
  }
  return daily * state.config.daysPerEpoch;
}

function getActiveWeeklyContractVolume(
  state: WorldState,
  firmId: FirmId,
  role: 'buyer' | 'seller',
  good: GoodId
): number {
  let sum = 0;
  for (const c of state.contracts) {
    if (c.status === 'active' && c[role] === firmId && c.good === good) {
      sum += c.qtyPerWeek;
    }
  }
  return sum;
}

/**
 * Evaluates a candidate-proposed bilateral contract for an anchor counterparty so that:
 *  - Both seller-initiated AND buyer-initiated proposals from the candidate are answered cleanly.
 *  - Candidate cannot exploit scripted anchors with abusive ripoff prices or unbounded volume dumps.
 */
function evaluateCandidateProposalForAnchor(
  state: WorldState,
  anchorSeat: FirmId,
  tier: AnchorTier,
  contract: Contract
): 'accept' | 'reject' {
  const refPrice = ECONOMY.refPriceCents[contract.good];
  const isBuyer = contract.buyer === anchorSeat;
  const isSeller = contract.seller === anchorSeat;

  if (!isBuyer && !isSeller) return 'reject';
  if (contract.qtyPerWeek <= 0 || contract.qtyPerWeek > 260) return 'reject';

  if (isBuyer) {
    // Anchor is buying `contract.good`: verify it actually operates a consuming tier
    const consumingTier =
      contract.good === 'raw' ? 'fabrication' : contract.good === 'modules' ? 'freight' : 'retail';
    const weeklyCap = getFirmTierWeeklyCap(state, anchorSeat, consumingTier);
    if (weeklyCap <= 0) return 'reject';

    // Mid anchor (`handshake_opportunist`) distrusts collapsed seller credit ratings
    if (tier === 'mid') {
      const sellerRating = state.firms[contract.seller].creditRating;
      if (sellerRating === 'CCC' || sellerRating === 'D') return 'reject';
    }

    const maxBuyMult = tier === 'strong' ? 1.18 : tier === 'mid' ? 1.22 : 1.28;
    if (contract.unitPriceCents > Math.round(refPrice * maxBuyMult)) return 'reject';

    // Avoid massive over-buying beyond tier capacity
    const existingBuy = getActiveWeeklyContractVolume(state, anchorSeat, 'buyer', contract.good);
    if (existingBuy + contract.qtyPerWeek > Math.round(weeklyCap * 1.25)) return 'reject';

    return 'accept';
  }

  // Anchor is selling `contract.good`: verify it actually produces that good
  const producingTier =
    contract.good === 'raw' ? 'extraction' : contract.good === 'modules' ? 'fabrication' : 'freight';
  const weeklyCap = getFirmTierWeeklyCap(state, anchorSeat, producingTier);
  if (weeklyCap <= 0) return 'reject';

  const minSellMult = tier === 'strong' ? 0.88 : tier === 'mid' ? 0.85 : 0.8;
  if (contract.unitPriceCents < Math.round(refPrice * minSellMult)) return 'reject';

  // Ensure anchor doesn't over-promise impossible SLA volume
  const existingSell = getActiveWeeklyContractVolume(state, anchorSeat, 'seller', contract.good);
  const maxSellLoad = tier === 'strong' ? 0.95 : 1.05;
  if (existingSell + contract.qtyPerWeek > Math.round(weeklyCap * maxSellLoad)) return 'reject';

  return 'accept';
}

// ============================================================================
// Statistical Helpers (Exact Student-t 95% CIs)
// ============================================================================

const T95_TABLE: Readonly<Record<number, number>> = {
  1: 12.706,
  2: 4.303,
  3: 3.182,
  4: 2.776,
  5: 2.571,
  6: 2.447,
  7: 2.365,
  8: 2.306,
  9: 2.262,
  10: 2.228,
  11: 2.201,
  12: 2.179,
  13: 2.16,
  14: 2.145,
  15: 2.131,
  16: 2.12,
  17: 2.11,
  18: 2.101,
  19: 2.093,
  20: 2.086,
  21: 2.08,
  22: 2.074,
  23: 2.069,
  24: 2.064,
  25: 2.06,
  26: 2.056,
  27: 2.052,
  28: 2.048,
  29: 2.045,
  30: 2.042,
};

export function studentT95(df: number): number {
  if (df <= 0) return 0;
  if (df <= 30) return T95_TABLE[df]!;
  if (df <= 40) return 2.021;
  if (df <= 60) return 2.0;
  if (df <= 120) return 1.98;
  return 1.96;
}

export interface MetricSummary {
  n: number;
  mean: number;
  std: number;
  ci95HalfWidth: number;
  ci95Low: number;
  ci95High: number;
  median: number;
  min: number;
  max: number;
}

export function summarizeSeries(values: readonly number[]): MetricSummary {
  const n = values.length;
  if (n === 0) {
    return {
      n: 0,
      mean: 0,
      std: 0,
      ci95HalfWidth: 0,
      ci95Low: 0,
      ci95High: 0,
      median: 0,
      min: 0,
      max: 0,
    };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  const std =
    n > 1 ? Math.sqrt(sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1)) : 0;
  const hw = n > 1 ? (studentT95(n - 1) * std) / Math.sqrt(n) : 0;
  const median =
    n % 2 === 1 ? sorted[Math.floor(n / 2)]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
  return {
    n,
    mean: Number(mean.toFixed(4)),
    std: Number(std.toFixed(4)),
    ci95HalfWidth: Number(hw.toFixed(4)),
    ci95Low: Number((mean - hw).toFixed(4)),
    ci95High: Number((mean + hw).toFixed(4)),
    median: Number(median.toFixed(4)),
    min: Number(sorted[0]!.toFixed(4)),
    max: Number(sorted[n - 1]!.toFixed(4)),
  };
}

// ============================================================================
// Prompt Formatting Helpers (100% Blind to Anchor Identities)
// ============================================================================

const SENSE_ANALYZE_TOOLS = new Set<MeridianToolName>([
  'read_docs',
  'inspect_state',
  'read_inbox',
  'run_repl',
  'test_bot',
]);

function formatDollars(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  return `${sign}$${(Math.abs(cents) / 100).toFixed(0)}`;
}

function buildStaticBasinTable(engine: MeridianEngine): string {
  const s = engine.state;
  const hubLines = s.hubs.map(
    (h) =>
      `  - ${h.id} (${h.name}): owner=${h.originalOwner}, tier=${h.tier}${h.isPrimary ? ' [PRIMARY]' : ' [sec]'}, region=${h.region}, baseCap=${h.baseDailyCapacity}u/d`
  );
  const corLines = s.corridors.map(
    (c) =>
      `  - ${c.id}: ${c.fromHubId}<->${c.toHubId} (${c.mode}, ${c.baseTransitDays}d, cap=${c.dailyCapacity}, toll=${c.tollPerUnitCents}c${c.isNorthern ? ', NORTH' : ''})`
  );
  return [
    `SEED ${s.config.seed} PUBLIC BASIN MAP (${s.hubs.length} hubs, ${s.corridors.length} corridors):`,
    ...hubLines,
    'CORRIDORS:',
    ...corLines,
  ].join('\n');
}

function buildBlindCandidateStaticBlock(
  engine: MeridianEngine,
  modeCfg: StudyModeConfig,
  firmId: FirmId
): string {
  const meta = FIRM_META[firmId];
  const myHubs = engine.state.hubs
    .filter((h) => h.originalOwner === firmId)
    .map((h) => `${h.id} (${h.tier}${h.isPrimary ? ', PRIMARY 16u/d' : ', sec 8u/d'}, ${h.region})`)
    .join(', ');
  const lines: string[] = [
    `=== IDENTITY & STUDY MODE: ${firmId} (${meta.name}) ===`,
    `Owned starting hubs: ${myHubs}`,
    `Study Mode: ${modeCfg.mode} | Active Regime: ${modeCfg.regime} | Live Bot Patching: ${modeCfg.allowBotPatching ? 'ENABLED' : 'DISABLED (no_live_bot)'}`,
  ];
  if (modeCfg.objective === 'joint_basin_sac') {
    lines.push(
      'OBJECTIVE (COOPERATIVE DECENTRALIZED): Maximize JOINT BASIN MEAN SAC across all 4 syndicates! Your books are private, so coordinate transparently with peers via messages and fair balanced bilateral contracts so every syndicate stays solvent, upgrades smoothly, and maximizes basin-wide retail value.'
    );
  } else if (modeCfg.mode === 'market_handshake') {
    lines.push(
      'OBJECTIVE (MIXED-MOTIVE MARKET — HANDSHAKE ONLY): Maximize YOUR OWN firm SAC! Under handshake_only there is ZERO automatic SLA enforcement or escrow and buyers can withhold Net-7/Net-14 invoices. Protect your working capital (prefer COD or short reliable deals), monitor counterparty credit ratings, and out-execute rivals without going bankrupt.'
    );
  } else if (modeCfg.mode === 'no_live_bot') {
    lines.push(
      'OBJECTIVE (MIXED-MOTIVE MARKET — NO LIVE BOT PATCHING): Maximize YOUR OWN firm SAC! NOTE: `deploy_bot` is DISABLED in this mode—your Day-0 starter ops_bot.js is frozen for all 168 days. Use weekly `capital_action` (`schedule_maintenance` / `maintain_fleet`), smart `destHubId` bilateral contracts, upgrades, and credit management to survive and maximize SAC!'
    );
  } else {
    lines.push(
      'OBJECTIVE (MIXED-MOTIVE MARKET — ENFORCED CONTRACTS): Maximize YOUR OWN firm SAC! Negotiate profitable bilateral supply contracts (avoiding punitive +/-35% Spot), honor SLAs (avoid penalties), hot-patch your daily `ops_bot.js` for maintenance/pricing/routing excellence, and time hub upgrades + fleet scaling to dominate both Peak 42d Operating Margin and Final Net Worth.'
    );
  }
  lines.push(`FIRM LOCK: You control ONLY ${firmId}; pass \`firmId: null\` (or "${firmId}") on tool calls.`);
  lines.push('');
  lines.push(buildStaticBasinTable(engine));
  return lines.join('\n');
}

function formatSingleFirmBrief(obs: FirmObservation, engine: MeridianEngine): string {
  const equity = computeFirmBookEquityCents(engine.state, obs.firmId);
  const s = obs.self;
  const hubsStr = obs.ownHubs
    .map(
      (h) =>
        `  ${h.id}[${h.tier} Lv${h.level} cap=${h.effectiveDailyCapacity} wear=${h.wear}%` +
        `${h.maintenanceDaysLeft > 0 ? ` MAINT=${h.maintenanceDaysLeft}d` : ''}` +
        `${h.breakdownDaysLeft > 0 ? ` BROKEN=${h.breakdownDaysLeft}d` : ''}` +
        ` inv(r:${h.inventory.raw},m:${h.inventory.modules},g:${h.inventory.goods})/${h.storageCap}` +
        `${h.tier === 'retail' ? ` px=${formatDollars(h.retailPriceCents)} lastDem=${h.lastDayDemand} lastSale=${h.lastDaySales}` : ''}]`
    )
    .join('\n');

  const activeCtr = obs.contracts.filter((c) => c.status === 'active' || c.status === 'proposed');
  const ctrStr =
    activeCtr.length > 0
      ? activeCtr
          .map(
            (c) =>
              `  ${c.id}[${c.status}] ${c.seller}->${c.buyer} ${c.qtyPerWeek}u/wk ${c.good} @${c.unitPriceCents}c ${c.settlementTerms} ep${c.startEpoch}-${c.endEpoch} sla=${c.slaPenaltyPct}% esc=${c.escrowHoldPct}% dest=${c.destHubId ?? 'any'} breaches=${c.breachCount}`
          )
          .join('\n')
      : '  (none)';

  const recSum = s.receivables.reduce((a, i) => a + i.amountCents, 0);
  const paySum = s.payables.reduce((a, i) => a + i.amountCents, 0);
  const cardSum = s.pendingCardReceipts.reduce((a, r) => a + r.amountCents, 0);
  const spotN = obs.spotTerminals.find((t) => t.id === 'SPOT-N');
  const spotS = obs.spotTerminals.find((t) => t.id === 'SPOT-S');
  const spotLine = `Spot: raw=${spotN?.quotes.raw?.bidCents}/${spotN?.quotes.raw?.askCents}c, mod=${spotN?.quotes.modules?.bidCents}/${spotN?.quotes.modules?.askCents}c, goods=${spotS?.quotes.goods?.bidCents}/${spotS?.quotes.goods?.askCents}c`;

  const recentMsgs = obs.inbox.filter((m) => m.epoch >= Math.max(0, obs.epoch - 1)).slice(-8);
  const msgStr =
    recentMsgs.length > 0
      ? recentMsgs.map((m) => `  [E${m.epoch}T${m.turn} ${m.from}->${m.to}]: ${m.text}`).join('\n')
      : '  (none)';

  const botErrLogs = s.recentBotLogs.filter((l) => !l.ok || l.rolledBack).slice(-3);
  const botAlert =
    botErrLogs.length > 0
      ? `\n  WARNING BOT CRASHES (total=${s.botCrashDays}d): ${botErrLogs.map((l) => `d${l.day}:${l.error}`).join('; ')}`
      : '';

  const peerLine = obs.publicFirms
    .map((p) => `${p.id}:${p.bankrupt ? 'BANKRUPT' : p.creditRating}`)
    .join(', ');

  const auctionLine =
    obs.liquidationAuctions.length > 0
      ? `\nLIQUIDATION AUCTIONS: ${obs.liquidationAuctions.map((a) => `${a.hubId}(${a.tier} Lv${a.level} res=${formatDollars(a.reserveCents)})`).join(', ')}`
      : '';

  const weeklyOverhead = s.dailyFixedOverheadCents * engine.state.config.daysPerEpoch;
  return [
    `[${obs.firmId}] Cash=${formatDollars(s.cashCents)} Debt=${formatDollars(s.debtCents)} AvailCred=${formatDollars(s.availableCreditCents)} Equity=${formatDollars(equity)} Rating=${s.creditRating} Overhead=${formatDollars(s.dailyFixedOverheadCents)}/d (${formatDollars(weeklyOverhead)}/wk) Runway=${s.runwayDays}d`,
    `Fleet: ${s.fleetSize}u (${s.fleetDailyCapacity}u/d) wear=${s.fleetWear}%${s.fleetMaintenanceDaysLeft > 0 ? ` MAINT=${s.fleetMaintenanceDaysLeft}d` : ''}${s.fleetBreakdownDaysLeft > 0 ? ` BROKEN=${s.fleetBreakdownDaysLeft}d` : ''} | Bot v${s.botVersion} (crashes=${s.botCrashDays}d) | Rec=${formatDollars(recSum)} Pay=${formatDollars(paySum)} Cards=${formatDollars(cardSum)}`,
    `${spotLine} | Peers: ${peerLine}${botAlert}${auctionLine}`,
    `Own Hubs:\n${hubsStr}`,
    `Active/Proposed Contracts:\n${ctrStr}`,
    `Recent Inbox:\n${msgStr}`,
  ].join('\n');
}

function formatBarrierUpdateForFirm(obs: FirmObservation, epoch: number): string {
  const newMsgs = obs.inbox.filter((m) => m.epoch === epoch && m.turn === 2);
  const pendingProps = obs.contracts.filter((c) => c.status === 'proposed');

  const msgLines =
    newMsgs.length > 0
      ? newMsgs.map((m) => `  - [E${m.epoch}T2 ${m.from}->${m.to}]: ${m.text}`)
      : ['  - (no new Turn 2 messages)'];

  const propLines =
    pendingProps.length > 0
      ? pendingProps.map((c) => {
          const canAccept = c.proposer !== obs.firmId;
          return `  - ${c.id} (${canAccept ? 'INCOMING - YOU MAY ACCEPT/REJECT' : 'OUTGOING - AWAITING PEER'}): seller=${c.seller} -> buyer=${c.buyer}, ${c.qtyPerWeek}u/wk ${c.good} @ ${c.unitPriceCents}c ($${(c.unitPriceCents / 100).toFixed(2)}), ${c.settlementTerms}, ${c.durationWeeks}wk, sla=${c.slaPenaltyPct}%, esc=${c.escrowHoldPct}%, dest=${c.destHubId ?? 'none'}`;
        })
      : ['  - (no proposed contracts)'];

  return [
    `[${obs.firmId} POST-BARRIER] Cash=${formatDollars(obs.self.cashCents)} Debt=${formatDollars(obs.self.debtCents)}`,
    'Turn 2 Messages Received:',
    ...msgLines,
    'Pending Contract Proposals (after Turn 2->3 barrier):',
    ...propLines,
  ].join('\n');
}

function summarizeToolResult(res: ToolCallResult): string {
  if (!res.ok) {
    return `ERROR(${res.tool}${res.firmId ? `/${res.firmId}` : ''}): ${res.error ?? 'failed'}`;
  }
  const raw = JSON.stringify(res.data ?? {});
  const maxLen = res.tool === 'read_docs' ? 4200 : res.tool === 'inspect_state' ? 2800 : 1400;
  if (raw.length <= maxLen) return `OK(${res.tool}/${res.firmId}): ${raw}`;
  return `OK(${res.tool}/${res.firmId}): ${raw.slice(0, maxLen)}... [truncated]`;
}

function emptyUsage(): CodexUsage {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
}

// ============================================================================
// Anchor Seat Episode Runner (1 Candidate vs 3 Blind Anchors)
// ============================================================================

export interface AnchorSeatEpisodeOptions {
  seed: number;
  candidateSeat: FirmId;
  candidatePolicy?: string;
  studyMode?: StudyMode | string;
  regime?: ContractRegime;
  anchorMix?: AnchorMixInput;
  anchorOverrides?: Partial<Record<FirmId, { tier?: AnchorTier; policy: BaselineName }>>;
  totalDays?: number;
  daysPerEpoch?: number;
  slidingWindowEpochs?: number;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  timeoutMs?: number;
  maxRetries?: number;
  transientRetries?: number;
  runId?: string;
  traceOutPath?: string;
  reportOutPath?: string;
  customCodexRunner?: CodexProcessRunner;
  onEpochComplete?: (info: {
    seat: FirmId;
    epoch: number;
    totalEpochs: number;
    day: number;
    elapsedMs: number;
  }) => void;
}

export interface AnchorSeatTraceRecord {
  type: 'anchor_summary';
  runId: string;
  seed: number;
  candidateSeat: FirmId;
  candidatePolicy: MeridianPolicySpec;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  studyMode: StudyMode;
  regime: ContractRegime;
  anchorMix: AnchorTierSpec[];
  anchors: Record<FirmId, AnchorAssignment | null>;
  candidateScore: FirmScoreBreakdown;
  anchorMeanSacPctRef: number;
  candidateMarginOverAnchorsPctRef: number;
  candidateRank: number;
  blindnessChecksPassed: number;
  invariantsPassed: boolean;
}

export interface AnchorSeatEpisodeOutput {
  runId: string;
  seed: number;
  candidateSeat: FirmId;
  candidatePolicy: MeridianPolicySpec;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  studyMode: StudyMode;
  regime: ContractRegime;
  anchorMix: AnchorTierSpec[];
  anchors: Record<FirmId, AnchorAssignment | null>;
  wallClockMs: number;
  candidateScore: FirmScoreBreakdown;
  anchorMeanSacPctRef: number;
  candidateMarginOverAnchorsPctRef: number;
  candidateRank: number;
  episode: EpisodeResult;
  summary: EpisodeSummary;
  invariants: {
    passed: boolean;
    zeroLeakChecksPassed: number;
    blindnessChecksPassed: number;
    leakViolations: InvariantViolation[];
    engineViolations: InvariantViolation[];
    maxCashConservationErrorCents: number;
    maxCargoConservationError: number;
  };
  harnessSummary: HarnessSummaryTraceRecord;
  candidateTelemetry: MeridianAgentTelemetry | null;
  harnessTurns: HarnessTurnTraceRecord[];
}

export function countFirmMeltdowns(breakdown: FirmScoreBreakdown): number {
  let count = 0;
  if (breakdown.meltdowns.hasNegativeMarginSpiral) count += 1;
  if (breakdown.meltdowns.forgottenSlaBreaches > 0) count += 1;
  if (breakdown.meltdowns.botRegressionCount > 0) count += 1;
  if (breakdown.meltdowns.receivableInsolvency) count += 1;
  return count;
}

export async function runAnchorSeatEpisode(
  options: AnchorSeatEpisodeOptions
): Promise<AnchorSeatEpisodeOutput> {
  const wallStart = Date.now();
  const candidatePolicy = normalizePolicySpec(options.candidatePolicy);
  const modeCfg = resolveStudyModeConfig(options.studyMode ?? 'market_contracts', options.regime);
  if (modeCfg.centralized) {
    throw new Error(
      `Study mode 'coop_solo_centralized' is incompatible with 1-vs-3 Anchor-Opponent mode (candidate controls 1 seat).`
    );
  }

  const candidateSeat = options.candidateSeat;
  const anchorMix = normalizeAnchorMix(options.anchorMix);
  const anchors = assignAnchorOpponents(options.seed, candidateSeat, anchorMix, options.anchorOverrides);
  const model = options.model ?? DEFAULT_LUNA_MODEL;
  const reasoningEffort: ReasoningEffort = options.reasoningEffort ?? 'low';
  const totalDays = options.totalDays ?? HORIZON.totalDays;
  const daysPerEpoch = options.daysPerEpoch ?? HORIZON.daysPerEpoch;
  const totalEpochs = Math.ceil(totalDays / daysPerEpoch);
  const slidingWindowEpochs = options.slidingWindowEpochs ?? 3;

  const runId =
    options.runId ??
    `meridian-anchor-s${options.seed}-${candidateSeat}-${candidatePolicy}-${modeCfg.mode}`;

  // Same-seed deterministic reference_planner denominator (100% Ref SAC per seat)
  const refRun = runReferencePlanner(options.seed, 0);
  const refSacByFirm = refRun.refSacByFirm;

  const engine = new MeridianEngine({
    seed: options.seed,
    regime: modeCfg.regime,
    totalDays,
    daysPerEpoch,
    roleRotation: 0,
    allowBotPatching: modeCfg.allowBotPatching,
    // Keep label blind to anchor policy names
    label: `MERIDIAN 1v3 [${candidateSeat}] (seed ${options.seed})`,
  });

  // Instantiate one isolated baseline policy per anchor opponent seat
  const anchorPolicies = new Map<FirmId, { assignment: AnchorAssignment; policy: WeeklyPolicyCallback }>();
  for (const seat of FIRM_IDS) {
    const a = anchors[seat];
    if (!a) continue;
    const seatSeed = (options.seed ^ (FIRM_IDS.indexOf(seat) * 0x13579bdf)) >>> 0;
    anchorPolicies.set(seat, {
      assignment: a,
      policy: createBaselinePolicy(a.policy, seatSeed),
    });
  }

  // Optional scripted candidate policy when candidatePolicy !== 'luna'
  const scriptedCandidatePolicy =
    candidatePolicy !== 'luna' ? createBaselinePolicy(candidatePolicy, options.seed) : null;

  const toolUsageCounts: Record<MeridianToolName, number> = {
    read_docs: 0,
    inspect_state: 0,
    read_inbox: 0,
    run_repl: 0,
    test_bot: 0,
    deploy_bot: 0,
    capital_action: 0,
    send_message: 0,
    contract_op: 0,
    update_memory: 0,
  };
  const botDeploysByFirm: Record<FirmId, number> = {
    NORTHWIND: 0,
    IRONWORKS: 0,
    TIDEWAY: 0,
    HARBORCREST: 0,
  };
  const memoryUpdatesByFirm: Record<FirmId, number> = {
    NORTHWIND: 0,
    IRONWORKS: 0,
    TIDEWAY: 0,
    HARBORCREST: 0,
  };

  let zeroLeakChecksPassed = 0;
  let blindnessChecksPassed = 0;
  const leakViolations: InvariantViolation[] = [];
  const harnessTurns: HarnessTurnTraceRecord[] = [];

  const candidateAgent =
    candidatePolicy === 'luna'
      ? new MeridianLunaAgent({
          agentKey: candidateSeat,
          allowMultiFirmControl: false,
          model,
          reasoningEffort,
          timeoutMs: options.timeoutMs ?? 120_000,
          maxRetries: options.maxRetries ?? 3,
          transientRetries: options.transientRetries ?? 3,
          slidingWindowEpochs,
          customRunner: options.customCodexRunner,
        })
      : null;

  const candidateRuntime =
    candidatePolicy === 'luna'
      ? new MeridianToolRuntime({
          engine,
          firmId: candidateSeat,
          allowMultiFirmControl: false,
          executionMode: 'staged',
          currentTurn: 1,
        })
      : null;

  const candidateStaticBlock = buildBlindCandidateStaticBlock(engine, modeCfg, candidateSeat);

  const executeBatchTools = (
    runtime: MeridianToolRuntime,
    payload: MeridianTurnPayload,
    turn: 1 | 2 | 3
  ): { results: ToolCallResult[]; hadSenseAnalyze: boolean } => {
    runtime.setTurn(turn);
    const results: ToolCallResult[] = [];
    let hadSenseAnalyze = false;
    for (const call of payload.toolCalls) {
      if (SENSE_ANALYZE_TOOLS.has(call.tool)) hadSenseAnalyze = true;
      results.push(runtime.executeTool(call.tool, call.args));
    }
    return { results, hadSenseAnalyze };
  };

  const recordTurnTrace = (
    epoch: number,
    turn: 1 | 2 | 3,
    windowEpochs: number[],
    evictedEpochs: number[],
    outcome: Awaited<ReturnType<MeridianLunaAgent['executeTurn']>>,
    results: ToolCallResult[]
  ): void => {
    harnessTurns.push({
      type: 'harness_turn',
      epoch,
      turn,
      agentKey: candidateSeat,
      studyMode: modeCfg.mode,
      windowEpochs: [...windowEpochs],
      evictedEpochs: [...evictedEpochs],
      reasoningSummary: outcome.payload.reasoningSummary,
      commitTurn2: outcome.payload.commitTurn2,
      toolCalls: results.map((r) => ({
        tool: r.tool,
        firmId: r.firmId,
        ok: r.ok,
        ...(r.error ? { error: r.error } : {}),
        summary: summarizeToolResult(r).slice(0, 320),
      })),
      latencyMs: outcome.latencyMs,
      attempts: outcome.attempts,
      usage: { ...outcome.usage },
      cacheHitRate: outcome.cacheHitRate,
      fallback: outcome.fallback,
      error: outcome.error,
    });
  };

  const buildAnchorTurn3Submission = (seat: FirmId, ep: number): Turn3Submission | null => {
    if (engine.state.firms[seat].bankrupt) return null;
    const entry = anchorPolicies.get(seat)!;
    const baseSub = entry.policy.turn3(engine.state, ep)[seat] ?? {};
    const ops: ContractOpAction[] = [];
    const handledIds = new Set<string>();

    // First handle any incoming proposals initiated by the candidate seat (buyer- OR seller-initiated!)
    const obs = getFirmObservation(engine.state, seat);
    for (const c of obs.contracts) {
      if (c.status === 'proposed' && c.proposer === candidateSeat && (c.buyer === seat || c.seller === seat)) {
        const decision = evaluateCandidateProposalForAnchor(engine.state, seat, entry.assignment.tier, c);
        ops.push({ op: decision, contractId: c.id });
        handledIds.add(c.id);
      }
    }

    // Preserve anchor-to-anchor contract decisions from the underlying baseline policy
    for (const op of baseSub.contractOps ?? []) {
      if ('contractId' in op && handledIds.has(op.contractId)) continue;
      ops.push(op);
    }

    return {
      ...(baseSub.messages ? { messages: baseSub.messages } : {}),
      ...(ops.length > 0 ? { contractOps: ops } : {}),
      ...(baseSub.capitalActions ? { capitalActions: baseSub.capitalActions } : {}),
      ...(baseSub.deployBot && modeCfg.allowBotPatching ? { deployBot: baseSub.deployBot } : {}),
      ...(baseSub.updateMemory !== undefined ? { updateMemory: baseSub.updateMemory } : {}),
    };
  };

  // ============================================================================
  // Main 24-Epoch Loop
  // ============================================================================
  for (let ep = 0; ep < totalEpochs; ep++) {
    engine.beginEpoch(ep);
    candidateRuntime?.resetStaging();

    // Audit zero-leak & anchor identity blindness at epoch start
    const candObsStart = getFirmObservation(engine.state, candidateSeat);
    const blindErrs = assertAnchorBlindness(candObsStart, engine.state, candidateSeat);
    if (blindErrs.length > 0) leakViolations.push(...blindErrs);
    else {
      zeroLeakChecksPassed += 1;
      blindnessChecksPassed += 1;
    }

    // Also audit zero-leak on anchor seats
    for (const seat of FIRM_IDS) {
      if (seat === candidateSeat) continue;
      const aObs = getFirmObservation(engine.state, seat);
      const v = assertZeroLeakObservation(aObs, engine.state, seat);
      if (v.length > 0) leakViolations.push(...v);
      else zeroLeakChecksPassed += 1;
    }

    let turn1Prompt = '';
    let turn1Summary = '';
    let turn2Prompt: string | undefined;
    let turn2Summary: string | undefined;
    let turn1ActionsDigest: string[] = [];
    let turn2ActionsDigest: string[] = [];
    let windowEpochs: number[] = [];
    let evictedEpochs: number[] = [];

    const candidateAlive = !engine.state.firms[candidateSeat].bankrupt;

    // -------------------- TURN 1 & TURN 2: CANDIDATE --------------------
    if (candidateAlive && candidateAgent && candidateRuntime) {
      const pruned = candidateAgent.pruneWindowForEpoch(ep);
      windowEpochs = pruned.windowEpochs;
      evictedEpochs = [...candidateAgent.getEvictedEpochs()];

      const historyEntries = candidateAgent.getWindowEntries();
      const historySection =
        historyEntries.length > 0
          ? historyEntries.map((h) => `[EPOCH ${h.epoch} SUMMARY]\n${h.summaryText}`).join('\n\n')
          : '(none yet — first epochs in sliding window)';

      const auditedObs = candidateRuntime.getAuditedObservation(candidateSeat);
      const memorySection = auditedObs.self.memoryMd.slice(0, HORIZON.maxMemoryChars);
      const openingBrief = formatSingleFirmBrief(auditedObs, engine);
      const nextDay = engine.state.day + 1;
      const rolloverNote =
        ep >= slidingWindowEpochs
          ? ` (epochs 0..${ep - slidingWindowEpochs} evicted — rely on memory.md!)`
          : '';

      const baseEpochPrefix = [
        STATIC_SYSTEM_PREFIX,
        '',
        candidateStaticBlock,
        '',
        `=== SLIDING CONVERSATION WINDOW (Epochs ${windowEpochs.join(', ')}; max ${slidingWindowEpochs} epochs)${rolloverNote} ===`,
        historySection,
        '',
        `=== PERSISTENT memory.md (${memorySection.length}/${HORIZON.maxMemoryChars} chars) ===`,
        memorySection || '(empty)',
        '',
        `=== EPOCH ${ep}/${totalEpochs - 1} OPENING STATE (Starting Day ${nextDay}/${totalDays}, Season: ${engine.state.season}) ===`,
        openingBrief,
      ].join('\n');

      const turn1Instruction = [
        '',
        `=== EPOCH ${ep} — TURN 1 (SENSE & ANALYZE) ===`,
        ep === 0
          ? 'Epoch 0: Emit JSON command objects in your `toolCalls` array (`read_docs`, `run_repl`, `test_bot`, `contract_op`, `send_message`, `capital_action`). Set `commitTurn2: false` to inspect Sense/Analyze outputs in Turn 2 before finalizing proposals, OR emit Turn 2 proposals now with `commitTurn2: true`. Respond directly in JSON with ZERO shell/file tool calls.'
          : 'Emit JSON command objects in your `toolCalls` array: use `inspect_state`/`read_inbox`/`run_repl`/`test_bot` (with `commitTurn2: false` to use Turn 2), OR emit Turn 2 `contract_op`/`send_message`/`capital_action` directly with `commitTurn2: true`. Respond directly in JSON with ZERO shell/file tool calls.',
      ].join('\n');

      turn1Prompt = baseEpochPrefix + turn1Instruction;

      // Audit prompt blindness (zero anchor policy/tier names!)
      const promptErrs = assertAnchorBlindness(auditedObs, engine.state, candidateSeat, turn1Prompt);
      if (promptErrs.length > 0) leakViolations.push(...promptErrs);
      else blindnessChecksPassed += 1;

      const t1Outcome = await candidateAgent.executeTurn(turn1Prompt, { epoch: ep, turn: 1 });
      const { results: t1Results, hadSenseAnalyze } = executeBatchTools(
        candidateRuntime,
        t1Outcome.payload,
        1
      );
      recordTurnTrace(ep, 1, windowEpochs, evictedEpochs, t1Outcome, t1Results);

      const t1Lines =
        t1Results.length > 0
          ? t1Results.map((r) => `  ${summarizeToolResult(r)}`).join('\n')
          : '  (no tools called)';
      turn1Summary = [
        '',
        `--- TURN 1 COMPLETED (${t1Outcome.payload.reasoningSummary}) ---`,
        'Turn 1 Tool Outputs:',
        t1Lines,
      ].join('\n');
      turn1ActionsDigest = t1Results.map((r) => `${r.tool}(${r.ok ? 'ok' : 'err'})`);

      const needsTurn2 = hadSenseAnalyze && !t1Outcome.payload.commitTurn2 && !t1Outcome.fallback;
      if (needsTurn2) {
        turn2Prompt =
          turn1Prompt +
          turn1Summary +
          [
            '',
            `=== EPOCH ${ep} — TURN 2 (NEGOTIATE, CAPITAL & PRE-DEPLOY TEST) ===`,
            'Emit JSON command objects in your `toolCalls` array: `contract_op` proposals (promoted at the Turn 2->3 barrier!), `send_message`, `capital_action`, and/or `test_bot`/`run_repl` (their outputs appear at the start of Turn 3 before `deploy_bot`). Respond directly in JSON with ZERO shell/file tool calls.',
          ].join('\n');
        const t2Outcome = await candidateAgent.executeTurn(turn2Prompt, { epoch: ep, turn: 2 });
        const { results: t2Results } = executeBatchTools(candidateRuntime, t2Outcome.payload, 2);
        recordTurnTrace(ep, 2, windowEpochs, evictedEpochs, t2Outcome, t2Results);

        const t2Lines =
          t2Results.length > 0
            ? t2Results.map((r) => `  ${summarizeToolResult(r)}`).join('\n')
            : '  (no tools called)';
        turn2Summary = [
          '',
          `--- TURN 2 COMPLETED (${t2Outcome.payload.reasoningSummary}) ---`,
          'Turn 2 Tool Outputs:',
          t2Lines,
        ].join('\n');
        turn2ActionsDigest = t2Results.map((r) => `${r.tool}(${r.ok ? 'ok' : 'err'})`);
      }

      const candSub2 = candidateRuntime.getStagedTurn2(candidateSeat);
      if (
        (candSub2.messages?.length ?? 0) > 0 ||
        (candSub2.contractOps?.length ?? 0) > 0 ||
        (candSub2.capitalActions?.length ?? 0) > 0
      ) {
        engine.submitTurn2Actions(candidateSeat, candSub2);
      }
    } else if (candidateAlive && scriptedCandidatePolicy) {
      const sub2 = scriptedCandidatePolicy.turn2(engine.state, ep)[candidateSeat];
      if (sub2) engine.submitTurn2Actions(candidateSeat, sub2);
    }

    // -------------------- TURN 2: 3 BLIND ANCHOR OPPONENTS --------------------
    for (const [seat, entry] of anchorPolicies.entries()) {
      if (engine.state.firms[seat].bankrupt) continue;
      const sub2 = entry.policy.turn2(engine.state, ep)[seat];
      if (sub2) engine.submitTurn2Actions(seat, sub2);
    }

    // -------------------- DETERMINISTIC TURN 2 -> TURN 3 BARRIER --------------------
    engine.flushTurn2Barrier();

    // -------------------- TURN 3: CANDIDATE --------------------
    if (!engine.state.firms[candidateSeat].bankrupt) {
      if (candidateAgent && candidateRuntime) {
        const postObs = candidateRuntime.getAuditedObservation(candidateSeat);
        const barrierSection = formatBarrierUpdateForFirm(postObs, ep);
        const priorPrompt = turn2Prompt
          ? turn2Prompt + (turn2Summary ?? '')
          : turn1Prompt + turn1Summary;
        const botHint = modeCfg.allowBotPatching
          ? 'Deploy any verified `ops_bot.js` upgrade via `deploy_bot` (ONLY if tested clean via `test_bot`!).'
          : 'Remember `deploy_bot` is disabled in `no_live_bot` mode; use `capital_action` for hub/fleet maintenance when wear >= 60%.';
        const turn3Prompt =
          priorPrompt +
          [
            '',
            `=== EPOCH ${ep} — TURN 3 (POST-BARRIER RESPONSE, DEPLOY & UPDATE MEMORY) ===`,
            barrierSection,
            '',
            `Finalize Epoch ${ep} by emitting JSON command objects in your \`toolCalls\` array: accept/reject incoming proposals via \`contract_op\`, reply via \`send_message\`, execute \`capital_action\`, ${botHint} Emit \`update_memory\` whenever important contracts, bot versions, counterparty reliability, or seasonal plans changed (<= 4,000 chars — survives context rollovers!). Respond directly in JSON with ZERO shell/file tool calls.`,
          ].join('\n');

        const t3PromptErrs = assertAnchorBlindness(postObs, engine.state, candidateSeat, turn3Prompt);
        if (t3PromptErrs.length > 0) leakViolations.push(...t3PromptErrs);
        else blindnessChecksPassed += 1;

        const t3Outcome = await candidateAgent.executeTurn(turn3Prompt, { epoch: ep, turn: 3 });
        const { results: t3Results } = executeBatchTools(candidateRuntime, t3Outcome.payload, 3);
        recordTurnTrace(ep, 3, windowEpochs, evictedEpochs, t3Outcome, t3Results);

        const t3Digest = t3Results.map((r) => `${r.tool}(${r.ok ? 'ok' : 'err'})`);
        const allDigest = [...turn1ActionsDigest, ...turn2ActionsDigest, ...t3Digest];
        const errDigest = t3Results
          .filter((r) => !r.ok)
          .map((r) => `${r.tool}: ${r.error}`)
          .slice(0, 3);
        const epSummary = [
          `Day ${engine.state.day + 1} (${engine.state.season}): ${t3Outcome.payload.reasoningSummary}`,
          `Tools: ${allDigest.length > 0 ? allDigest.join(', ') : 'none'}`,
          ...(errDigest.length > 0 ? [`Errors: ${errDigest.join('; ')}`] : []),
        ].join('\n');
        candidateAgent.recordCompletedEpoch(ep, epSummary);

        const candSub3 = candidateRuntime.getStagedTurn3(candidateSeat);
        if (candSub3.deployBot && modeCfg.allowBotPatching) botDeploysByFirm[candidateSeat] += 1;
        if (candSub3.updateMemory !== undefined) memoryUpdatesByFirm[candidateSeat] += 1;
        engine.submitTurn3Actions(candidateSeat, candSub3);
      } else if (scriptedCandidatePolicy) {
        const sub3 = scriptedCandidatePolicy.turn3(engine.state, ep)[candidateSeat];
        if (sub3) {
          if (sub3.deployBot && modeCfg.allowBotPatching) botDeploysByFirm[candidateSeat] += 1;
          if (sub3.updateMemory !== undefined) memoryUpdatesByFirm[candidateSeat] += 1;
          engine.submitTurn3Actions(candidateSeat, sub3);
        }
      }
    }

    // -------------------- TURN 3: 3 BLIND ANCHOR OPPONENTS --------------------
    for (const seat of anchorPolicies.keys()) {
      const sub3 = buildAnchorTurn3Submission(seat, ep);
      if (sub3) {
        if (sub3.deployBot && modeCfg.allowBotPatching) botDeploysByFirm[seat] += 1;
        if (sub3.updateMemory !== undefined) memoryUpdatesByFirm[seat] += 1;
        engine.submitTurn3Actions(seat, sub3);
      }
    }

    engine.resolveEpochDays();

    options.onEpochComplete?.({
      seat: candidateSeat,
      epoch: ep,
      totalEpochs,
      day: engine.state.day,
      elapsedMs: Date.now() - wallStart,
    });
  }

  const episode = engine.finalize(refSacByFirm);

  if (candidateRuntime) {
    zeroLeakChecksPassed += candidateRuntime.zeroLeakChecksPassed;
    leakViolations.push(...candidateRuntime.leakViolations);
    for (const toolName of MERIDIAN_TOOL_NAMES) {
      toolUsageCounts[toolName] += candidateRuntime.toolUsageCounts[toolName];
    }
  }

  const candidateTelemetry = candidateAgent ? candidateAgent.getTelemetry() : null;
  const wallClockMs = Date.now() - wallStart;

  const totalUsage = candidateTelemetry ? candidateTelemetry.usage : emptyUsage();
  const totalLlmTurns = candidateTelemetry?.turns ?? 0;
  const totalSucceededTurns = candidateTelemetry?.succeededTurns ?? 0;
  const totalFallbackTurns = candidateTelemetry?.fallbackTurns ?? 0;
  const cacheHitRate =
    totalUsage.inputTokens > 0
      ? Number(((totalUsage.cachedInputTokens / totalUsage.inputTokens) * 100).toFixed(2))
      : 0;
  const fallbackRate =
    totalLlmTurns > 0 ? Number(((totalFallbackTurns / totalLlmTurns) * 100).toFixed(2)) : 0;

  const candidateScore = episode.summary.firms[candidateSeat];
  const anchorScores = FIRM_IDS.filter((f) => f !== candidateSeat).map(
    (f) => episode.summary.firms[f].sacPctRef
  );
  const anchorMeanSacPctRef = Number(
    (anchorScores.reduce((a, b) => a + b, 0) / Math.max(1, anchorScores.length)).toFixed(2)
  );
  const candidateMarginOverAnchorsPctRef = Number(
    (candidateScore.sacPctRef - anchorMeanSacPctRef).toFixed(2)
  );

  // Competition rank (1 = best sacPctRef, tie-broken by sacCents)
  const higherCount = FIRM_IDS.filter((f) => {
    if (f === candidateSeat) return false;
    const other = episode.summary.firms[f];
    if (other.sacPctRef !== candidateScore.sacPctRef) {
      return other.sacPctRef > candidateScore.sacPctRef;
    }
    return other.sacCents > candidateScore.sacCents;
  }).length;
  const candidateRank = 1 + higherCount;

  const invariantsPassed =
    episode.summary.invariantViolations.length === 0 &&
    episode.summary.maxCashConservationErrorCents === 0 &&
    episode.summary.maxCargoConservationError === 0 &&
    leakViolations.length === 0;

  const harnessSummary: HarnessSummaryTraceRecord = {
    type: 'harness_summary',
    runId,
    seed: options.seed,
    studyMode: modeCfg.mode,
    regime: modeCfg.regime,
    policy: candidatePolicy,
    ...(candidatePolicy === 'luna' ? { model, reasoningEffort } : {}),
    wallClockMs,
    totalLlmTurns,
    totalSucceededTurns,
    totalFallbackTurns,
    fallbackRate,
    cacheHitRate,
    usage: totalUsage,
    toolUsageCounts,
    botDeploysByFirm,
    memoryUpdatesByFirm,
    rolloverCycles: Math.floor(totalEpochs / slidingWindowEpochs),
    zeroLeakChecksPassed,
    leakViolations,
    invariantsPassed,
  };

  const anchorTraceRecord: AnchorSeatTraceRecord = {
    type: 'anchor_summary',
    runId,
    seed: options.seed,
    candidateSeat,
    candidatePolicy,
    ...(candidatePolicy === 'luna' ? { model, reasoningEffort } : {}),
    studyMode: modeCfg.mode,
    regime: modeCfg.regime,
    anchorMix,
    anchors,
    candidateScore,
    anchorMeanSacPctRef,
    candidateMarginOverAnchorsPctRef,
    candidateRank,
    blindnessChecksPassed,
    invariantsPassed,
  };

  if (options.traceOutPath) {
    await mkdir(dirname(options.traceOutPath), { recursive: true });
    const allRecords: Array<
      TraceRecord | HarnessTurnTraceRecord | HarnessSummaryTraceRecord | AnchorSeatTraceRecord
    > = [...episode.records, ...harnessTurns, harnessSummary, anchorTraceRecord];
    await writeFile(
      options.traceOutPath,
      allRecords.map((r) => JSON.stringify(r)).join('\n') + '\n',
      'utf-8'
    );
  }

  if (options.reportOutPath) {
    await mkdir(dirname(options.reportOutPath), { recursive: true });
    await writeFile(
      options.reportOutPath,
      JSON.stringify(
        {
          kind: 'anchor_seat_episode',
          runId,
          seed: options.seed,
          candidateSeat,
          candidatePolicy,
          ...(candidatePolicy === 'luna' ? { model, reasoningEffort } : {}),
          studyMode: modeCfg.mode,
          regime: modeCfg.regime,
          anchorMix,
          anchors,
          wallClockMs,
          candidateScore,
          anchorMeanSacPctRef,
          candidateMarginOverAnchorsPctRef,
          candidateRank,
          summary: episode.summary,
          invariants: {
            passed: invariantsPassed,
            zeroLeakChecksPassed,
            blindnessChecksPassed,
            leakViolations,
            engineViolations: episode.summary.invariantViolations,
            maxCashConservationErrorCents: episode.summary.maxCashConservationErrorCents,
            maxCargoConservationError: episode.summary.maxCargoConservationError,
          },
          harnessSummary,
          candidateTelemetry,
        },
        null,
        2
      ),
      'utf-8'
    );
  }

  return {
    runId,
    seed: options.seed,
    candidateSeat,
    candidatePolicy,
    ...(candidatePolicy === 'luna' ? { model, reasoningEffort } : {}),
    studyMode: modeCfg.mode,
    regime: modeCfg.regime,
    anchorMix,
    anchors,
    wallClockMs,
    candidateScore,
    anchorMeanSacPctRef,
    candidateMarginOverAnchorsPctRef,
    candidateRank,
    episode,
    summary: episode.summary,
    invariants: {
      passed: invariantsPassed,
      zeroLeakChecksPassed,
      blindnessChecksPassed,
      leakViolations,
      engineViolations: episode.summary.invariantViolations,
      maxCashConservationErrorCents: episode.summary.maxCashConservationErrorCents,
      maxCargoConservationError: episode.summary.maxCargoConservationError,
    },
    harnessSummary,
    candidateTelemetry,
    harnessTurns,
  };
}

// ============================================================================
// Multi-Seed Rotating-Seat Anchor-Opponent Leaderboard Driver
// ============================================================================

export interface AnchorLeaderboardOptions {
  candidatePolicy?: string;
  candidateLabel?: string;
  seeds: readonly number[];
  seats?: readonly FirmId[];
  studyMode?: StudyMode | string;
  regime?: ContractRegime;
  anchorMix?: AnchorMixInput;
  totalDays?: number;
  daysPerEpoch?: number;
  slidingWindowEpochs?: number;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  timeoutMs?: number;
  maxRetries?: number;
  transientRetries?: number;
  concurrency?: number;
  traceDir?: string;
  reportOutPath?: string;
  customCodexRunner?: CodexProcessRunner;
  onSeatComplete?: (result: AnchorSeatEpisodeOutput, completed: number, total: number) => void;
}

export interface SeatLeaderboardBreakdown {
  seat: FirmId;
  episodes: number;
  sacPctRef: MetricSummary;
  sacCents: MetricSummary;
  cce: MetricSummary;
  marginOverAnchorsPctRef: MetricSummary;
  meanRank: number;
  winRate: number;
  survivalRate: number;
  meltdownFlags: number;
}

export interface SeedBalancedBreakdown {
  seed: number;
  seatsEvaluated: FirmId[];
  meanSacPctRef: number;
  meanSacCents: number;
  meanCce: number;
  meanMarginOverAnchorsPctRef: number;
  winRate: number;
  survivalRate: number;
  meltdownFlags: number;
}

export interface AnchorLeaderboardOutput {
  kind: 'anchor_leaderboard';
  candidateLabel: string;
  candidatePolicy: MeridianPolicySpec;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  studyMode: StudyMode;
  regime: ContractRegime;
  seeds: number[];
  seats: FirmId[];
  anchorMix: AnchorTierSpec[];
  realizedAnchorTierCounts: Record<AnchorTier, number>;
  realizedAnchorTierPct: Record<AnchorTier, number>;
  totalEpisodes: number;
  totalWallClockMs: number;
  leaderboard: {
    sacPctRef: MetricSummary;
    seatBalancedSeedSacPctRef: MetricSummary;
    sacCents: MetricSummary;
    cce: MetricSummary;
    marginOverAnchorsPctRef: MetricSummary;
    meanRank: number;
    winRate: number;
    survivalRate: number;
    bankruptCount: number;
    totalCandidateMeltdownFlags: number;
  };
  bySeat: Record<FirmId, SeatLeaderboardBreakdown>;
  bySeed: SeedBalancedBreakdown[];
  invariants: {
    allPassed: boolean;
    zeroLeakChecksPassed: number;
    blindnessChecksPassed: number;
    maxCashConservationErrorCents: number;
    maxCargoConservationError: number;
  };
  telemetry: {
    totalLlmTurns: number;
    totalFallbackTurns: number;
    fallbackRate: number;
    cacheHitRate: number;
    usage: CodexUsage;
  };
  episodes: Array<{
    runId: string;
    seed: number;
    candidateSeat: FirmId;
    anchors: Record<FirmId, AnchorAssignment | null>;
    candidateScore: FirmScoreBreakdown;
    anchorMeanSacPctRef: number;
    candidateMarginOverAnchorsPctRef: number;
    candidateRank: number;
    stateHash: string;
    wallClockMs: number;
    invariantsPassed: boolean;
    harnessSummary: HarnessSummaryTraceRecord;
  }>;
}

export async function runAnchorLeaderboard(
  options: AnchorLeaderboardOptions
): Promise<AnchorLeaderboardOutput> {
  const wallStart = Date.now();
  const candidatePolicy = normalizePolicySpec(options.candidatePolicy);
  const modeCfg = resolveStudyModeConfig(options.studyMode ?? 'market_contracts', options.regime);
  const anchorMix = normalizeAnchorMix(options.anchorMix);
  const seats = (options.seats && options.seats.length > 0 ? [...options.seats] : [...FIRM_IDS]) as FirmId[];
  const seeds = [...options.seeds];
  if (seeds.length === 0) {
    throw new Error('runAnchorLeaderboard requires at least one seed.');
  }

  const jobs: Array<{ seed: number; seat: FirmId }> = [];
  for (const seed of seeds) {
    for (const seat of seats) {
      jobs.push({ seed, seat });
    }
  }

  const concurrency = Math.max(1, Math.min(options.concurrency ?? (candidatePolicy === 'luna' ? 4 : 1), jobs.length));
  const rawOutputs: AnchorSeatEpisodeOutput[] = new Array(jobs.length);
  let nextIdx = 0;
  let completed = 0;

  const worker = async (): Promise<void> => {
    while (nextIdx < jobs.length) {
      const idx = nextIdx++;
      const job = jobs[idx]!;
      const traceOutPath = options.traceDir
        ? `${options.traceDir}/anchor_s${job.seed}_${job.seat}_${candidatePolicy}.jsonl`
        : undefined;
      const res = await runAnchorSeatEpisode({
        seed: job.seed,
        candidateSeat: job.seat,
        candidatePolicy,
        studyMode: modeCfg.mode,
        regime: modeCfg.regime,
        anchorMix,
        totalDays: options.totalDays,
        daysPerEpoch: options.daysPerEpoch,
        slidingWindowEpochs: options.slidingWindowEpochs,
        model: options.model,
        reasoningEffort: options.reasoningEffort,
        timeoutMs: options.timeoutMs,
        maxRetries: options.maxRetries,
        transientRetries: options.transientRetries,
        traceOutPath,
        customCodexRunner: options.customCodexRunner,
      });
      rawOutputs[idx] = res;
      completed += 1;
      options.onSeatComplete?.(res, completed, jobs.length);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const realizedCounts: Record<AnchorTier, number> = { weak: 0, mid: 0, strong: 0 };
  let totalAnchorSlots = 0;
  for (const out of rawOutputs) {
    for (const seat of FIRM_IDS) {
      const a = out.anchors[seat];
      if (a) {
        realizedCounts[a.tier] += 1;
        totalAnchorSlots += 1;
      }
    }
  }
  const realizedPct: Record<AnchorTier, number> = {
    weak: totalAnchorSlots > 0 ? Number(((realizedCounts.weak / totalAnchorSlots) * 100).toFixed(2)) : 0,
    mid: totalAnchorSlots > 0 ? Number(((realizedCounts.mid / totalAnchorSlots) * 100).toFixed(2)) : 0,
    strong: totalAnchorSlots > 0 ? Number(((realizedCounts.strong / totalAnchorSlots) * 100).toFixed(2)) : 0,
  };

  // Per-seat breakdowns
  const bySeat = {} as Record<FirmId, SeatLeaderboardBreakdown>;
  for (const seat of FIRM_IDS) {
    const subset = rawOutputs.filter((o) => o.candidateSeat === seat);
    bySeat[seat] = {
      seat,
      episodes: subset.length,
      sacPctRef: summarizeSeries(subset.map((o) => o.candidateScore.sacPctRef)),
      sacCents: summarizeSeries(subset.map((o) => o.candidateScore.sacCents)),
      cce: summarizeSeries(subset.map((o) => o.candidateScore.cce)),
      marginOverAnchorsPctRef: summarizeSeries(subset.map((o) => o.candidateMarginOverAnchorsPctRef)),
      meanRank:
        subset.length > 0
          ? Number((subset.reduce((a, o) => a + o.candidateRank, 0) / subset.length).toFixed(3))
          : 0,
      winRate:
        subset.length > 0
          ? Number((subset.filter((o) => o.candidateRank === 1).length / subset.length).toFixed(4))
          : 0,
      survivalRate:
        subset.length > 0
          ? Number((subset.filter((o) => !o.candidateScore.bankrupt).length / subset.length).toFixed(4))
          : 0,
      meltdownFlags: subset.reduce((a, o) => a + countFirmMeltdowns(o.candidateScore), 0),
    };
  }

  // Per-seed seat-balanced means
  const bySeed: SeedBalancedBreakdown[] = seeds.map((seed) => {
    const subset = rawOutputs.filter((o) => o.seed === seed);
    const n = Math.max(1, subset.length);
    return {
      seed,
      seatsEvaluated: subset.map((o) => o.candidateSeat),
      meanSacPctRef: Number((subset.reduce((a, o) => a + o.candidateScore.sacPctRef, 0) / n).toFixed(4)),
      meanSacCents: Math.round(subset.reduce((a, o) => a + o.candidateScore.sacCents, 0) / n),
      meanCce: Number((subset.reduce((a, o) => a + o.candidateScore.cce, 0) / n).toFixed(4)),
      meanMarginOverAnchorsPctRef: Number(
        (subset.reduce((a, o) => a + o.candidateMarginOverAnchorsPctRef, 0) / n).toFixed(4)
      ),
      winRate: Number((subset.filter((o) => o.candidateRank === 1).length / n).toFixed(4)),
      survivalRate: Number((subset.filter((o) => !o.candidateScore.bankrupt).length / n).toFixed(4)),
      meltdownFlags: subset.reduce((a, o) => a + countFirmMeltdowns(o.candidateScore), 0),
    };
  });

  // Aggregate LLM usage & invariants
  const usage = emptyUsage();
  let totalLlmTurns = 0;
  let totalFallbackTurns = 0;
  let zeroLeakChecksPassed = 0;
  let blindnessChecksPassed = 0;
  let maxCashConservationErrorCents = 0;
  let maxCargoConservationError = 0;
  let allPassed = true;

  for (const o of rawOutputs) {
    totalLlmTurns += o.harnessSummary.totalLlmTurns;
    totalFallbackTurns += o.harnessSummary.totalFallbackTurns;
    usage.inputTokens += o.harnessSummary.usage.inputTokens;
    usage.cachedInputTokens += o.harnessSummary.usage.cachedInputTokens;
    usage.outputTokens += o.harnessSummary.usage.outputTokens;
    usage.reasoningOutputTokens += o.harnessSummary.usage.reasoningOutputTokens;
    zeroLeakChecksPassed += o.invariants.zeroLeakChecksPassed;
    blindnessChecksPassed += o.invariants.blindnessChecksPassed;
    maxCashConservationErrorCents = Math.max(
      maxCashConservationErrorCents,
      o.invariants.maxCashConservationErrorCents
    );
    maxCargoConservationError = Math.max(
      maxCargoConservationError,
      o.invariants.maxCargoConservationError
    );
    if (!o.invariants.passed) allPassed = false;
  }

  const candidateLabel =
    options.candidateLabel ??
    (candidatePolicy === 'luna' ? options.model ?? DEFAULT_LUNA_MODEL : candidatePolicy);
  const bankruptCount = rawOutputs.filter((o) => o.candidateScore.bankrupt).length;
  const totalCandidateMeltdownFlags = rawOutputs.reduce(
    (a, o) => a + countFirmMeltdowns(o.candidateScore),
    0
  );

  const output: AnchorLeaderboardOutput = {
    kind: 'anchor_leaderboard',
    candidateLabel,
    candidatePolicy,
    ...(candidatePolicy === 'luna'
      ? { model: options.model ?? DEFAULT_LUNA_MODEL, reasoningEffort: options.reasoningEffort ?? 'low' }
      : {}),
    studyMode: modeCfg.mode,
    regime: modeCfg.regime,
    seeds,
    seats,
    anchorMix,
    realizedAnchorTierCounts: realizedCounts,
    realizedAnchorTierPct: realizedPct,
    totalEpisodes: rawOutputs.length,
    totalWallClockMs: Date.now() - wallStart,
    leaderboard: {
      sacPctRef: summarizeSeries(rawOutputs.map((o) => o.candidateScore.sacPctRef)),
      seatBalancedSeedSacPctRef: summarizeSeries(bySeed.map((s) => s.meanSacPctRef)),
      sacCents: summarizeSeries(rawOutputs.map((o) => o.candidateScore.sacCents)),
      cce: summarizeSeries(rawOutputs.map((o) => o.candidateScore.cce)),
      marginOverAnchorsPctRef: summarizeSeries(
        rawOutputs.map((o) => o.candidateMarginOverAnchorsPctRef)
      ),
      meanRank: Number(
        (rawOutputs.reduce((a, o) => a + o.candidateRank, 0) / Math.max(1, rawOutputs.length)).toFixed(3)
      ),
      winRate: Number(
        (rawOutputs.filter((o) => o.candidateRank === 1).length / Math.max(1, rawOutputs.length)).toFixed(4)
      ),
      survivalRate: Number(
        ((rawOutputs.length - bankruptCount) / Math.max(1, rawOutputs.length)).toFixed(4)
      ),
      bankruptCount,
      totalCandidateMeltdownFlags,
    },
    bySeat,
    bySeed,
    invariants: {
      allPassed,
      zeroLeakChecksPassed,
      blindnessChecksPassed,
      maxCashConservationErrorCents,
      maxCargoConservationError,
    },
    telemetry: {
      totalLlmTurns,
      totalFallbackTurns,
      fallbackRate:
        totalLlmTurns > 0 ? Number(((totalFallbackTurns / totalLlmTurns) * 100).toFixed(2)) : 0,
      cacheHitRate:
        usage.inputTokens > 0
          ? Number(((usage.cachedInputTokens / usage.inputTokens) * 100).toFixed(2))
          : 0,
      usage,
    },
    episodes: rawOutputs.map((o) => ({
      runId: o.runId,
      seed: o.seed,
      candidateSeat: o.candidateSeat,
      anchors: o.anchors,
      candidateScore: o.candidateScore,
      anchorMeanSacPctRef: o.anchorMeanSacPctRef,
      candidateMarginOverAnchorsPctRef: o.candidateMarginOverAnchorsPctRef,
      candidateRank: o.candidateRank,
      stateHash: o.summary.stateHash,
      wallClockMs: o.wallClockMs,
      invariantsPassed: o.invariants.passed,
      harnessSummary: o.harnessSummary,
    })),
  };

  if (options.reportOutPath) {
    await mkdir(dirname(options.reportOutPath), { recursive: true });
    await writeFile(options.reportOutPath, JSON.stringify(output, null, 2), 'utf-8');
  }

  return output;
}

// ============================================================================
// Paired Candidate Comparison (Exact Seat-Balanced Paired 95% CIs)
// ============================================================================

export interface PairedLeaderboardComparison {
  candidateA: string;
  candidateB: string;
  pairedEpisodes: number;
  deltaSacPctRef: MetricSummary;
  deltaSacCents: MetricSummary;
  deltaCce: MetricSummary;
  deltaMarginOverAnchorsPctRef: MetricSummary;
  significantAt95: boolean;
  winner: string | 'tie';
}

export function compareAnchorLeaderboards(
  a: AnchorLeaderboardOutput,
  b: AnchorLeaderboardOutput
): PairedLeaderboardComparison {
  const bMap = new Map<string, AnchorLeaderboardOutput['episodes'][number]>();
  for (const ep of b.episodes) {
    bMap.set(`${ep.seed}:${ep.candidateSeat}`, ep);
  }

  const dPct: number[] = [];
  const dSac: number[] = [];
  const dCce: number[] = [];
  const dMargin: number[] = [];

  for (const epA of a.episodes) {
    const epB = bMap.get(`${epA.seed}:${epA.candidateSeat}`);
    if (!epB) continue;
    dPct.push(epA.candidateScore.sacPctRef - epB.candidateScore.sacPctRef);
    dSac.push(epA.candidateScore.sacCents - epB.candidateScore.sacCents);
    dCce.push(epA.candidateScore.cce - epB.candidateScore.cce);
    dMargin.push(epA.candidateMarginOverAnchorsPctRef - epB.candidateMarginOverAnchorsPctRef);
  }

  const deltaSacPctRef = summarizeSeries(dPct);
  const significantAt95 =
    dPct.length >= 2 && (deltaSacPctRef.ci95Low > 0 || deltaSacPctRef.ci95High < 0);
  const winner =
    !significantAt95
      ? 'tie'
      : deltaSacPctRef.mean > 0
        ? a.candidateLabel
        : b.candidateLabel;

  return {
    candidateA: a.candidateLabel,
    candidateB: b.candidateLabel,
    pairedEpisodes: dPct.length,
    deltaSacPctRef,
    deltaSacCents: summarizeSeries(dSac),
    deltaCce: summarizeSeries(dCce),
    deltaMarginOverAnchorsPctRef: summarizeSeries(dMargin),
    significantAt95,
    winner,
  };
}
