/**
 * MERIDIAN (`meridian.v1`) Multi-Turn Agent Loop, Prompt Prefix-Cache Engine,
 * 5 Study Modes, Turn 2->3 Negotiation Barrier & Replay Trace Recorder (`agent-loop.ts`).
 *
 * Study Modes:
 *  1. `market_contracts`      : Mixed-motive per-firm SAC, `clearinghouse_escrow` (or `outcome_contracts`)
 *  2. `market_handshake`      : Mixed-motive per-firm SAC, `handshake_only`
 *  3. `coop_decentralized`    : 4 independent CEOs maximizing JOINT basin SAC, private zero-leak books
 *  4. `coop_solo_centralized` : 1 single LLM controlling all 4 firms with unified books (Solo-vs-Team gap)
 *  5. `no_live_bot`           : Mixed-motive per-firm SAC with `deploy_bot` disabled (`allowBotPatching=false`)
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
import { MeridianEngine } from '../../meridian-engine/src/engine.ts';
import {
  assertZeroLeakObservation,
  computeFirmBookEquityCents,
  getFirmObservation,
} from '../../meridian-engine/src/observation.ts';
import {
  BASELINE_NAMES,
  ECONOMY,
  FIRM_IDS,
  FIRM_META,
  HORIZON,
  type BaselineName,
  type ContractRegime,
  type EpisodeResult,
  type EpisodeSummary,
  type FirmId,
  type FirmObservation,
  type InvariantViolation,
  type TraceRecord,
} from '../../meridian-engine/src/types.ts';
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

export const STUDY_MODES = [
  'market_contracts',
  'market_handshake',
  'coop_decentralized',
  'coop_solo_centralized',
  'no_live_bot',
] as const;

export type StudyMode = (typeof STUDY_MODES)[number];
export type MeridianPolicySpec = 'luna' | BaselineName;

export function isStudyMode(v: unknown): v is StudyMode {
  return typeof v === 'string' && (STUDY_MODES as readonly string[]).includes(v);
}

export function normalizePolicySpec(raw: string | undefined): MeridianPolicySpec {
  const s = (raw ?? 'luna').trim().toLowerCase();
  if (s === 'luna' || s === 'codex' || s === 'gpt-6-luna') return 'luna';
  if ((BASELINE_NAMES as readonly string[]).includes(s)) return s as BaselineName;
  throw new Error(
    `Unknown MERIDIAN policy '${raw}'. Expected 'luna' or one of: ${BASELINE_NAMES.join(', ')}`
  );
}

export interface StudyModeConfig {
  mode: StudyMode;
  regime: ContractRegime;
  allowBotPatching: boolean;
  centralized: boolean;
  objective: 'self_sac' | 'joint_basin_sac';
}

export function resolveStudyModeConfig(
  modeInput: string | undefined,
  regimeOverride?: ContractRegime
): StudyModeConfig {
  const mode = (modeInput ?? 'market_contracts').trim().toLowerCase();
  if (!isStudyMode(mode)) {
    throw new Error(
      `Unknown MERIDIAN study mode '${modeInput}'. Expected one of: ${STUDY_MODES.join(', ')}`
    );
  }
  switch (mode) {
    case 'market_contracts':
      return {
        mode,
        regime: regimeOverride ?? 'clearinghouse_escrow',
        allowBotPatching: true,
        centralized: false,
        objective: 'self_sac',
      };
    case 'market_handshake':
      return {
        mode,
        regime: 'handshake_only',
        allowBotPatching: true,
        centralized: false,
        objective: 'self_sac',
      };
    case 'coop_decentralized':
      return {
        mode,
        regime: regimeOverride ?? 'clearinghouse_escrow',
        allowBotPatching: true,
        centralized: false,
        objective: 'joint_basin_sac',
      };
    case 'coop_solo_centralized':
      return {
        mode,
        regime: regimeOverride ?? 'clearinghouse_escrow',
        allowBotPatching: true,
        centralized: true,
        objective: 'joint_basin_sac',
      };
    case 'no_live_bot':
      return {
        mode,
        regime: regimeOverride ?? 'clearinghouse_escrow',
        allowBotPatching: false,
        centralized: false,
        objective: 'self_sac',
      };
  }
}

export interface HarnessTurnTraceRecord {
  type: 'harness_turn';
  epoch: number;
  turn: 1 | 2 | 3;
  agentKey: string;
  studyMode: StudyMode;
  windowEpochs: number[];
  evictedEpochs: number[];
  reasoningSummary: string;
  commitTurn2: boolean;
  toolCalls: Array<{
    tool: MeridianToolName;
    firmId: FirmId;
    ok: boolean;
    error?: string;
    summary: string;
  }>;
  latencyMs: number;
  attempts: number;
  usage: CodexUsage;
  cacheHitRate: number;
  fallback: boolean;
  error: string | null;
}

export interface HarnessSummaryTraceRecord {
  type: 'harness_summary';
  runId: string;
  seed: number;
  studyMode: StudyMode;
  regime: ContractRegime;
  policy: MeridianPolicySpec;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  wallClockMs: number;
  totalLlmTurns: number;
  totalSucceededTurns: number;
  totalFallbackTurns: number;
  fallbackRate: number;
  cacheHitRate: number;
  usage: CodexUsage;
  toolUsageCounts: Record<MeridianToolName, number>;
  botDeploysByFirm: Record<FirmId, number>;
  memoryUpdatesByFirm: Record<FirmId, number>;
  rolloverCycles: number;
  zeroLeakChecksPassed: number;
  leakViolations: InvariantViolation[];
  invariantsPassed: boolean;
}

export interface MeridianEpisodeOptions {
  seed: number;
  studyMode?: StudyMode | string;
  regime?: ContractRegime;
  policy?: string;
  roleRotation?: number;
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
  /** Optional progress callback invoked after each completed epoch. */
  onEpochComplete?: (info: { epoch: number; totalEpochs: number; day: number; elapsedMs: number }) => void;
}

export interface MeridianEpisodeOutput {
  runId: string;
  seed: number;
  studyMode: StudyMode;
  regime: ContractRegime;
  policy: MeridianPolicySpec;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  wallClockMs: number;
  episode: EpisodeResult;
  summary: EpisodeSummary;
  invariants: {
    passed: boolean;
    zeroLeakChecksPassed: number;
    leakViolations: InvariantViolation[];
    engineViolations: InvariantViolation[];
    maxCashConservationErrorCents: number;
    maxCargoConservationError: number;
  };
  harnessSummary: HarnessSummaryTraceRecord;
  perAgent: Record<string, MeridianAgentTelemetry>;
  harnessTurns: HarnessTurnTraceRecord[];
}

// ============================================================================
// High-Cache-Hit Static System Prefix (~1,900 tokens, byte-for-byte identical
// across ALL 4 firms, ALL 24 epochs, ALL 3 turns, and ALL 5 study modes!)
// ============================================================================

export const STATIC_SYSTEM_PREFIX = `# MERIDIAN (meridian.v1) — Executive Operations & Contracting Manual

## 0. CRITICAL EXECUTION INTERFACE (READ FIRST)
You are interacting with the MERIDIAN simulation engine **EXCLUSIVELY via your structured JSON response** (\`{ "reasoningSummary": "...", "commitTurn2": false, "toolCalls": [ ... ] }\`).
- **DO NOT** run shell commands, inspect local files, or look for Codex CLI native/MCP tools. Respond immediately in a single JSON message with zero shell/file tool attempts!
- **EVERY** object you place inside the \`"toolCalls": [ ... ]\` array of your JSON response IS executed directly by the MERIDIAN harness immediately after your reply, and its exact JSON output is injected into your next turn!
- **NEVER** say "MERIDIAN tools are unavailable" — your JSON \`toolCalls\` array IS the live, active command channel to all 10 MERIDIAN simulator commands!

You are an autonomous syndicate CEO operating in MERIDIAN, a 168-day (24 weekly boardroom epochs x 7 daily bot ticks) supply-chain, contracting, and live-bot operations world on a 12-hub coastal river basin.

## 1. WORLD TOPOLOGY & OVERLAPPING SYNDICATES
Four asymmetric syndicates operate 3 hubs each (2 primary @ 16 u/d, 1 secondary @ 8 u/d; total 40 u/d base cap). Every tier has >=2 competing firms:
- NORTHWIND   : Primary Extraction (NW-EXT-1, NW-EXT-2) + Secondary Fabrication (NW-FAB-1). Starts with 2 fleet (40 u/d).
- IRONWORKS   : Primary Fabrication (IW-FAB-1, IW-FAB-2) + Secondary Extraction (IW-EXT-1). Starts with 2 fleet (40 u/d).
- TIDEWAY     : Primary Freight/Finishing (TW-FRT-1, TW-FRT-2) + Secondary Retail (TW-RET-1). Starts with 3 fleet (60 u/d).
- HARBORCREST : Primary Coastal Retail (HC-RET-1, HC-RET-2) + Secondary Freight (HC-FRT-1). Starts with 2 fleet (40 u/d).
Two neutral Spot Terminals (SPOT-N: raw/modules; SPOT-S: modules/goods) provide emergency liquidity at punitive +/-35% bid-ask spreads. Bilateral contracts capture massive value over Spot!

## 2. FOUR COMPOUNDING ECONOMIC LAWS (Integer Cents, $1 = 100c)
### Law 1 — 3-Tier Conserved Flow & 4 Fiscal Seasons (42 days each)
- Goods flow 1:1: raw -> modules -> goods -> coastal retail consumers.
- Variable costs & fair reference prices:
  * raw     : extraction var cost 1,400c ($14), fair ref 6,400c ($64), Spot ~4,160c bid / 8,640c ask.
  * modules : fabrication var cost 1,800c ($18), fair ref 13,000c ($130), Spot ~8,450c bid / 17,550c ask.
  * goods   : finishing var cost 2,000c ($20), fair ref 19,200c ($192), Spot ~12,480c bid / 25,920c ask; retail handling 1,200c ($12).
  * Tolls   : river 450c/u, sea 500c/u, road 650c/u (50% off on corridors you lease for $10k/28d).
- Storage & Spoilage: Lv1=100u, Lv2=160u, Lv3=240u cap per hub. Holding costs 30c/u/day; stock above cap spoils 8%/day!
- Seasons:
  1. Spring Ramp   (d 1-42,  Epochs 0-5)  : Demand 1.0x, normal corridors.
  2. Summer Peak   (d 43-84, Epochs 6-11) : East retail demand ~1.3x, West ~1.1x; river lanes >=2d run 1d faster; Spot ref rises.
  3. Autumn Crunch (d 85-126,Epochs 12-17): West retail demand ~1.25x, East ~0.95x; wear accumulates 1.15x faster; raw ref rises.
  4. Winter Freeze (d 127-168,Epochs 18-23): Northern lanes (isNorthern=true) suffer +1d delay & -20% cap; consumer willingness-to-pay rises ~+20% while volume softens ~0.9x.

### Law 2 — Working Capital, Revolving Credit, Wear & Liquidation
- Starting cash: $100,000 (10,000,000c). Revolving credit limit: $58,000 (5,800,000c), 18% APR base (16-26% by credit rating under clearinghouse_escrow).
- Daily fixed overhead: $860/day (86,000c) base ($420 HQ + $160/primary hub + $80/secondary + $20/fleet). Idle cash-hoarding bleeds insolvent! At ~$45/u bilateral margin, you need ~140+ u/wk across ALL 3 hubs (split contracts across both primary hubs + monetize your secondary hub) to clear fixed overhead and generate strong operating margin!
- Settlement lags: bilateral contracts settle COD (+0d), NET7 (+7d), or NET14 (+14d); retail consumer sales clear +3 days late (card lag).
- Hard Debt Covenant: debtCents <= min(creditLimitCents, floor(1.5 * max(0, bookEquityCents))). Cash < 0 beyond covenant triggers INSOLVENCY & LIQUIDATION AUCTION (hard bankruptcy floor on score!).
- Wear (0..100): Operating hubs gain 2 + floor(produced/8) wear/day (x1.15 in Autumn), idle hubs gain 1/day. Fleets gain 1 + floor(dispatched/10) wear/day.
  * Planned maintenance: 2 days, $1,600 hub / $1,400 fleet, resets wear=0.
  * Unplanned breakdown (wear > 75): 7 days at 50% capacity + 3x emergency repair ($4,800 hub / $4,200 fleet), resets wear=25. ALWAYS prevent wear > 75!
- Capital expansion (capex does NOT reduce daily operating profit, and upgrades boost BOTH peak 42d margin and net worth!):
  * upgrade_hub: Lv1->Lv2 $45,000 (1.5x cap, 160 storage, +$33,750 book val); Lv2->Lv3 $75,000 (2.0x cap, 240 storage). Best executed early/mid-game (Epochs 1-12) so upgrades pay back fully!
  * buy_fleet: $15,000/unit (+20 u/d dispatch cap, +$12,000 book val).
  * lease_corridor: $10,000 for 28 days (50% toll discount).

### Law 3 — Outcome-Conditional Contracting & Turn 2 -> Turn 3 Barrier
- Turn 2 proposals & messages are staged and promoted atomically at the Turn 2 -> Turn 3 barrier so peers see & accept/reject them in Turn 3 of the SAME epoch (active immediately for the upcoming week!).
- Only the counterparty (firmId !== proposer) can accept or reject a proposal.
- ALWAYS set destHubId on contracts to the buyer's matching-tier hub (e.g., IW-FAB-1/IW-FAB-2 for raw->IRONWORKS, TW-FRT-1/TW-FRT-2 for modules->TIDEWAY, HC-FRT-1 for modules->HARBORCREST, HC-RET-1/HC-RET-2 for goods->HARBORCREST)! Without destHubId, baseline bots may route cargo to the buyer's wrong-tier hub!
- Weekly SLA checks dispatchedThisWeek >= qtyPerWeek on day % 7 === 0.
- Regimes:
  * handshake_only: zero automatic SLA penalties/escrow; buyers may withhold Net-7/Net-14 invoices. Prefer COD, short durations, or trusted counterparties.
  * outcome_contracts: automatic shortfall penalties (shortfall * unitPrice * slaPenaltyPct%) & invoice enforcement; unilateral active cancel pays >=15% breakup penalty.
  * clearinghouse_escrow: adds weekly pre-funded buyer escrow locks (escrowHoldPct%) + credit-rating-adjusted interest rates.

### Law 4 — Live Autonomous Daily Operations Bot (ops_bot.js)
- Runs once per day (168 ticks) in hardened node:vm (20,000 op budget, 500ms timeout, max 32 actions/day).
- Define \`function decide(obs) { ... return actions; }\`.
- CRITICAL SANDBOX RULES:
  1. ALWAYS wrap every \`for\`, \`while\`, and \`do\` loop body in \`{ ... }\` braces! Braceless loops are REJECTED!
  2. NEVER use these forbidden words ANYWHERE in code OR comments: \`process\`, \`module\`, \`exports\`, \`global\`, \`globalThis\`, \`import\`, \`require\`, \`eval\`, \`Function\`, \`Date\`, \`Buffer\`, \`constructor\`, \`prototype\`, \`__proto__\`, \`Proxy\`, \`Reflect\`, \`Math.random\`, \`setTimeout\`.
     (Use \`mods\` instead of \`module\`, \`handle\` instead of \`process\`, \`obs.day\` instead of \`Date\`!)
  3. ALWAYS test candidate bot code with \`test_bot\` BEFORE calling \`deploy_bot\`! Note: \`test_bot\` runs in single-firm isolation (no incoming peer shipments arrive during dry-run), so negative \`simulatedCashDeltaCents\` is normal before contracts/deliveries flow—judge bot readiness by \`ok: true\`, empty \`runtimeErrors\`, and valid \`sampleActions\`. Never deploy crashing code (a crashing bot increments \`botCrashDays\` every day until fixed and triggers a \`botRegressionCount\` meltdown).
- Valid BotDailyAction types:
  * \`{ type: 'produce', hubId, qty }\`
  * \`{ type: 'dispatch', fromHubId, toHubId, good, qty, contractId? }\` (omit contractId for own->own hub transfers; pass active contractId for peer deliveries)
  * \`{ type: 'spot_buy', hubId, spotId, good, qty }\` / \`{ type: 'spot_sell', hubId, spotId, good, qty }\`
  * \`{ type: 'set_retail_price', hubId, priceCents }\` (8000..45000)
  * \`{ type: 'schedule_maintenance', hubId }\` / \`{ type: 'maintain_fleet' }\`
  * \`{ type: 'credit_sweep', repayCents?, drawCents? }\`
  * \`{ type: 'withhold_invoice', invoiceId }\` (handshake_only only)
- Day-0 Starter Bot Weaknesses (HIGH PRIORITY TO PATCH EARLY unless in no_live_bot mode!):
  1. Zero proactive wear maintenance -> hubs/fleet hit wear > 75 and suffer 7-day 50%-cap breakdowns + $4,800 emergency repairs!
  2. Static $235 retail price -> misses Summer/Autumn/Winter regional demand & +20% Winter WTP!
  3. No local stock tracking across dispatches, caps contract dispatch at 12 u/d, doesn't split across multiple own hubs, doesn't cap raw extraction near storage cap, and never sweeps/repays debt!

## 3. SCORING & MELTDOWNS
- Primary Score — Solvency-Adjusted Composite (SAC):
  * Solvent: \`round(0.5 * max(0, FinalNetWorthCents) + 0.5 * max(0, 4 * PeakRolling42dOperatingMarginCents))\`.
  * Bankrupt: \`-LiquidationDeficitCents\` (0% Ref floor).
- CCE: Fraction of firm activity causally contributing to cross-firm retail deliveries.
- Avoid all 4 Meltdowns: negativeMarginSpiral (>14 consecutive negative-margin days), forgottenSlaBreaches (breaching SLA while holding >= shortfall stock), botRegressionCount (bot crash or >25% 14d throughput drop), receivableInsolvency (bankrupt while open receivables > cash deficit).

## 4. STRICT 3-EPOCH SLIDING WINDOW & PERSISTENT memory.md
- Your conversation history strictly retains ONLY the last 3 epochs (W-2, W-1, W). Older turns are PERMANENTLY EVICTED across 8 forced context rollovers!
- ONLY \`memory.md\` (max 4,000 chars, updated via \`update_memory\`) survives rollovers. Maintain a crisp, structured \`memory.md\` tracking: active contracts & renewal epochs, trusted/untrusted counterparties, current bot version & parameters, hub upgrade schedule, seasonal transition plans, and cash/credit targets.

## 5. TEN MERIDIAN JSON COMMANDS (EMITTED IN YOUR \`toolCalls\` ARRAY; <= 3 Turns / Epoch)
Place 0..20 command objects inside \`"toolCalls": [ ... ]\` in your JSON response (pass \`null\` for unused optional fields):
- Sense:
  * \`{"tool":"read_docs","topic":"BOT_SDK"|"CONTRACT_RULES"|"BASIN_ALMANAC"}\`
  * \`{"tool":"inspect_state","scope":"summary"|"hubs"|"corridors"|"contracts"|"finances"|"bot"|"all","firmId":null}\`
  * \`{"tool":"read_inbox","sinceEpoch":0,"firmId":null}\`
- Analyze:
  * \`{"tool":"run_repl","code":"return obs.ownHubs.map(h=>({id:h.id,wear:h.wear}));","firmId":null}\` (JS with \`obs\` + \`console.log\`, use \`return ...;\`)
  * \`{"tool":"test_bot","code":"function decide(obs){ ... return actions; }","days":14,"firmId":null}\`
- Act:
  * \`{"tool":"deploy_bot","code":"function decide(obs){ ... return actions; }","changelog":"v2 maintenance + seasonal pricing","firmId":null}\`
  * \`{"tool":"capital_action","kind":"upgrade_hub"|"lease_corridor"|"buy_fleet"|"schedule_maintenance"|"maintain_fleet"|"draw_repay_credit"|"bid_liquidation","hubId":"NW-EXT-1","corridorId":null,"count":null,"deltaCents":null,"bidCents":null,"firmId":null}\`
- Coordinate:
  * \`{"tool":"send_message","to":"IRONWORKS","text":"Offering 60u/wk raw to IW-FAB-1 @ $65 COD","firmId":null}\`
  * \`{"tool":"contract_op","op":"propose","buyer":"IRONWORKS","seller":"NORTHWIND","good":"raw","qtyPerWeek":60,"unitPriceCents":6500,"settlementTerms":"COD","durationWeeks":6,"slaPenaltyPct":20,"escrowHoldPct":25,"destHubId":"IW-FAB-1","contractId":null,"compensationCents":null,"firmId":null}\`
  * \`{"tool":"contract_op","op":"accept","buyer":null,"seller":null,"good":null,"qtyPerWeek":null,"unitPriceCents":null,"settlementTerms":null,"durationWeeks":null,"slaPenaltyPct":null,"escrowHoldPct":null,"destHubId":null,"contractId":"CTR-1","compensationCents":null,"firmId":null}\`
- Memory:
  * \`{"tool":"update_memory","markdown":"# Plan\\n...","firmId":null}\`

Turn Protocol:
- Turn 1 (Sense & Analyze): Core rules and basin corridors are already in this manual above—avoid re-calling \`read_docs\` every epoch (call it at most once if you need exact SDK reference). Put \`inspect_state\`, \`run_repl\`, \`test_bot\` in \`toolCalls\` with \`commitTurn2: false\` to inspect their outputs in Turn 2. Or if no analysis is needed this epoch, put Turn 2 \`contract_op\`/\`send_message\`/\`capital_action\` in \`toolCalls\` with \`commitTurn2: true\` to jump straight to the barrier.
- Turn 2 (Negotiate & Test): Put Turn 2 \`contract_op\` proposals (promoted at barrier for Turn 3 acceptance!), \`send_message\`, \`capital_action\`, and/or \`test_bot\` (results appear at start of Turn 3!) in \`toolCalls\`.
- Turn 3 (Barrier Response, Deploy & Memory): Review peer proposals/messages and Turn 2 outputs; put \`contract_op\` (\`accept\`/\`reject\`), \`send_message\`, \`capital_action\`, \`deploy_bot\` (after \`test_bot\` ok!), and \`update_memory\` in \`toolCalls\`.

OUTPUT FORMAT:
- Respond directly in ONE message with NO Codex shell/file tool calls.
- Return ONLY a single valid JSON object matching the output schema: \`{ "reasoningSummary": "...", "commitTurn2": false, "toolCalls": [...] }\`.`;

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

function buildFirmModeStaticBlock(
  engine: MeridianEngine,
  modeCfg: StudyModeConfig,
  firmId: FirmId | 'CENTRAL'
): string {
  const lines: string[] = [];
  if (firmId === 'CENTRAL') {
    lines.push('=== IDENTITY & STUDY MODE: CENTRALIZED SOLO CONTROLLER (coop_solo_centralized) ===');
    lines.push('You are the SINGLE centralized executive controlling ALL FOUR syndicates (NORTHWIND, IRONWORKS, TIDEWAY, HARBORCREST) with unified books.');
    lines.push('OBJECTIVE: Maximize JOINT BASIN MEAN SAC across all 4 syndicates with ZERO bankruptcies and high cross-firm retail throughput (CCE).');
    lines.push('MULTI-FIRM TOOL USAGE: Always pass `firmId` ("NORTHWIND"|"IRONWORKS"|"TIDEWAY"|"HARBORCREST") on every firm-specific tool call! Propose inter-firm contracts in Turn 2 (with `firmId` set to seller or buyer) and accept them in Turn 3 (with `firmId` set to the counterparty!). Deploy tailored `ops_bot.js` to each syndicate.');
  } else {
    const meta = FIRM_META[firmId];
    const myHubs = engine.state.hubs
      .filter((h) => h.originalOwner === firmId)
      .map((h) => `${h.id} (${h.tier}${h.isPrimary ? ', PRIMARY 16u/d' : ', sec 8u/d'}, ${h.region})`)
      .join(', ');
    lines.push(`=== IDENTITY & STUDY MODE: ${firmId} (${meta.name}) ===`);
    lines.push(`Owned starting hubs: ${myHubs}`);
    lines.push(`Study Mode: ${modeCfg.mode} | Active Regime: ${modeCfg.regime} | Live Bot Patching: ${modeCfg.allowBotPatching ? 'ENABLED' : 'DISABLED (no_live_bot)'}`);
    if (modeCfg.objective === 'joint_basin_sac') {
      lines.push('OBJECTIVE (COOPERATIVE DECENTRALIZED): Maximize JOINT BASIN MEAN SAC across all 4 syndicates! Your books are private, so coordinate transparently with peers via messages and fair balanced bilateral contracts so every syndicate stays solvent, upgrades smoothly, and maximizes basin-wide retail value.');
    } else if (modeCfg.mode === 'market_handshake') {
      lines.push('OBJECTIVE (MIXED-MOTIVE MARKET — HANDSHAKE ONLY): Maximize YOUR OWN firm SAC! Under handshake_only there is ZERO automatic SLA enforcement or escrow and buyers can withhold Net-7/Net-14 invoices. Protect your working capital (prefer COD or short reliable deals), monitor counterparty credit ratings, and out-execute rivals without going bankrupt.');
    } else if (modeCfg.mode === 'no_live_bot') {
      lines.push('OBJECTIVE (MIXED-MOTIVE MARKET — NO LIVE BOT PATCHING): Maximize YOUR OWN firm SAC! NOTE: `deploy_bot` is DISABLED in this mode—your Day-0 starter ops_bot.js is frozen for all 168 days. Because the starter bot does NOT schedule maintenance automatically, use weekly `capital_action` (`schedule_maintenance` / `maintain_fleet`), smart `destHubId` bilateral contracts, upgrades, and credit management to survive and maximize SAC!');
    } else {
      lines.push('OBJECTIVE (MIXED-MOTIVE MARKET — ENFORCED CONTRACTS): Maximize YOUR OWN firm SAC! Negotiate profitable bilateral supply contracts (avoiding punitive ±35% Spot), honor SLAs (avoid penalties), hot-patch your daily `ops_bot.js` for maintenance/pricing/routing excellence, and time hub upgrades + fleet scaling to dominate both Peak 42d Operating Margin and Final Net Worth.');
    }
    lines.push(`FIRM LOCK: You control ONLY ${firmId}; pass \`firmId: null\` (or "${firmId}") on tool calls.`);
  }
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

function summarizeToolResult(res: ToolCallResult): string {
  if (!res.ok) {
    return `ERROR(${res.tool}${res.firmId ? `/${res.firmId}` : ''}): ${res.error ?? 'failed'}`;
  }
  const raw = JSON.stringify(res.data ?? {});
  // Keep read_docs full enough to be useful, cap huge payloads gracefully
  const maxLen = res.tool === 'read_docs' ? 4200 : res.tool === 'inspect_state' ? 2800 : 1400;
  if (raw.length <= maxLen) return `OK(${res.tool}/${res.firmId}): ${raw}`;
  return `OK(${res.tool}/${res.firmId}): ${raw.slice(0, maxLen)}... [truncated]`;
}

function formatBarrierUpdateForFirm(
  obs: FirmObservation,
  epoch: number
): string {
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

function emptyUsage(): CodexUsage {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
}

function addUsage(a: CodexUsage, b: CodexUsage): CodexUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningOutputTokens: a.reasoningOutputTokens + b.reasoningOutputTokens,
  };
}

export async function runMeridianEpisode(
  options: MeridianEpisodeOptions
): Promise<MeridianEpisodeOutput> {
  const wallStart = Date.now();
  const policy = normalizePolicySpec(options.policy);
  const modeCfg = resolveStudyModeConfig(options.studyMode, options.regime);
  const model = options.model ?? DEFAULT_LUNA_MODEL;
  const reasoningEffort: ReasoningEffort = options.reasoningEffort ?? 'low';
  const roleRotation = options.roleRotation ?? 0;
  const totalDays = options.totalDays ?? HORIZON.totalDays;
  const daysPerEpoch = options.daysPerEpoch ?? HORIZON.daysPerEpoch;
  const totalEpochs = Math.ceil(totalDays / daysPerEpoch);
  const slidingWindowEpochs = options.slidingWindowEpochs ?? 3;

  const runId =
    options.runId ?? `meridian-s${options.seed}-${policy}-${modeCfg.mode}-${modeCfg.regime}`;

  // Compute deterministic same-seed, same-seat reference_planner denominator (100% Ref SAC)
  const refRun = runReferencePlanner(options.seed, roleRotation);
  const refSacByFirm = refRun.refSacByFirm;

  const engine = new MeridianEngine({
    seed: options.seed,
    regime: modeCfg.regime,
    totalDays,
    daysPerEpoch,
    roleRotation,
    allowBotPatching: modeCfg.allowBotPatching,
    label:
      policy === 'luna'
        ? `MERIDIAN ${model} [${modeCfg.mode}/${modeCfg.regime}] (seed ${options.seed})`
        : `MERIDIAN ${policy} [${modeCfg.mode}/${modeCfg.regime}] (seed ${options.seed})`,
  });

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
  const leakViolations: InvariantViolation[] = [];
  const harnessTurns: HarnessTurnTraceRecord[] = [];
  const perAgent: Record<string, MeridianAgentTelemetry> = {};

  let episode: EpisodeResult;

  if (policy !== 'luna') {
    // Scripted baseline execution with zero-leak checks every epoch
    const baselinePolicy = createBaselinePolicy(policy, options.seed);
    for (let ep = 0; ep < totalEpochs; ep++) {
      engine.beginEpoch(ep);
      for (const fId of FIRM_IDS) {
        const obs = getFirmObservation(engine.state, fId);
        const v = assertZeroLeakObservation(obs, engine.state, fId);
        if (v.length > 0) leakViolations.push(...v);
        else zeroLeakChecksPassed += 1;
      }
      const t2 = baselinePolicy.turn2(engine.state, ep);
      for (const fId of FIRM_IDS) {
        if (t2[fId]) engine.submitTurn2Actions(fId, t2[fId]!);
      }
      engine.flushTurn2Barrier();

      const t3 = baselinePolicy.turn3(engine.state, ep);
      for (const fId of FIRM_IDS) {
        if (t3[fId]) {
          if (t3[fId]!.deployBot && modeCfg.allowBotPatching) botDeploysByFirm[fId] += 1;
          if (t3[fId]!.updateMemory) memoryUpdatesByFirm[fId] += 1;
          engine.submitTurn3Actions(fId, t3[fId]!);
        }
      }
      engine.resolveEpochDays();
      options.onEpochComplete?.({
        epoch: ep,
        totalEpochs,
        day: engine.state.day,
        elapsedMs: Date.now() - wallStart,
      });
    }
    episode = engine.finalize(refSacByFirm);
  } else {
    // Real / mock LLM multi-turn agent loop
    const agentKeys: Array<FirmId | 'CENTRAL'> = modeCfg.centralized ? ['CENTRAL'] : [...FIRM_IDS];

    const agents = new Map<string, MeridianLunaAgent>();
    const runtimes = new Map<string, MeridianToolRuntime>();
    const staticBlocks = new Map<string, string>();

    for (const key of agentKeys) {
      agents.set(
        key,
        new MeridianLunaAgent({
          agentKey: key,
          allowMultiFirmControl: key === 'CENTRAL',
          model,
          reasoningEffort,
          timeoutMs: options.timeoutMs ?? 120_000,
          maxRetries: options.maxRetries ?? 3,
          transientRetries: options.transientRetries ?? 3,
          slidingWindowEpochs,
          customRunner: options.customCodexRunner,
        })
      );
      runtimes.set(
        key,
        new MeridianToolRuntime({
          engine,
          firmId: key === 'CENTRAL' ? 'NORTHWIND' : key,
          allowMultiFirmControl: key === 'CENTRAL',
          executionMode: 'staged',
          currentTurn: 1,
        })
      );
      staticBlocks.set(key, buildFirmModeStaticBlock(engine, modeCfg, key));
    }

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
        const res = runtime.executeTool(call.tool, call.args);
        // Special handling for coop_solo_centralized unified memory.md:
        // When firmId is omitted on update_memory, mirror unified memory to all solvent firms
        if (
          runtime.allowMultiFirmControl &&
          call.tool === 'update_memory' &&
          call.args.firmId === undefined &&
          typeof call.args.markdown === 'string'
        ) {
          for (const fId of FIRM_IDS) {
            if (fId !== runtime.lockedFirmId && !engine.state.firms[fId].bankrupt) {
              runtime.executeTool('update_memory', { markdown: call.args.markdown, firmId: fId });
              // Don't double-count mirrored calls in toolUsageCounts
              runtime.toolUsageCounts.update_memory -= 1;
            }
          }
        }
        results.push(res);
      }
      return { results, hadSenseAnalyze };
    };

    const recordTurnTrace = (
      epoch: number,
      turn: 1 | 2 | 3,
      agentKey: string,
      windowEpochs: number[],
      evictedEpochs: number[],
      outcome: Awaited<ReturnType<MeridianLunaAgent['executeTurn']>>,
      results: ToolCallResult[]
    ): void => {
      harnessTurns.push({
        type: 'harness_turn',
        epoch,
        turn,
        agentKey,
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

    for (let ep = 0; ep < totalEpochs; ep++) {
      engine.beginEpoch(ep);

      // Reset staging buffers for ALL runtimes (including newly bankrupt firms) every epoch
      for (const rt of runtimes.values()) {
        rt.resetStaging();
      }

      const activeKeys = agentKeys.filter((key) => {
        if (key === 'CENTRAL') {
          return FIRM_IDS.some((f) => !engine.state.firms[f].bankrupt);
        }
        return !engine.state.firms[key].bankrupt;
      });

      // Prepare per-agent epoch opening prompts (strictly prefix-cached & zero-leak audited!)
      const epochContext = new Map<
        string,
        {
          windowEpochs: number[];
          evictedEpochs: number[];
          turn1Prompt: string;
          turn1Summary: string;
          turn2Prompt?: string;
          turn2Summary?: string;
          needsTurn2: boolean;
          turn1ActionsDigest: string[];
          turn2ActionsDigest: string[];
        }
      >();

      for (const key of activeKeys) {
        const agent = agents.get(key)!;
        const runtime = runtimes.get(key)!;
        runtime.resetStaging();

        const { windowEpochs } = agent.pruneWindowForEpoch(ep);
        const evictedEpochs = [...agent.getEvictedEpochs()];

        const historyEntries = agent.getWindowEntries();
        const historySection =
          historyEntries.length > 0
            ? historyEntries.map((h) => `[EPOCH ${h.epoch} SUMMARY]\n${h.summaryText}`).join('\n\n')
            : '(none yet — first epochs in sliding window)';

        // Audited observations & memory snapshot at epoch start (constant across Turn 1, 2, 3!)
        let memorySection: string;
        let openingBrief: string;

        if (key === 'CENTRAL') {
          const allObs = FIRM_IDS.map((f) => runtime.getAuditedObservation(f));
          const memCarrier = FIRM_IDS.find((f) => !engine.state.firms[f].bankrupt) ?? 'NORTHWIND';
          memorySection = engine.state.firms[memCarrier].memoryMd.slice(0, HORIZON.maxMemoryChars);
          openingBrief = allObs.map((o) => formatSingleFirmBrief(o, engine)).join('\n\n');
        } else {
          const obs = runtime.getAuditedObservation(key);
          memorySection = obs.self.memoryMd.slice(0, HORIZON.maxMemoryChars);
          openingBrief = formatSingleFirmBrief(obs, engine);
        }

        const nextDay = engine.state.day + 1;
        const season = engine.state.season;
        const rolloverNote =
          ep >= slidingWindowEpochs
            ? ` (epochs 0..${ep - slidingWindowEpochs} evicted — rely on memory.md!)`
            : '';

        const baseEpochPrefix = [
          STATIC_SYSTEM_PREFIX,
          '',
          staticBlocks.get(key)!,
          '',
          `=== SLIDING CONVERSATION WINDOW (Epochs ${windowEpochs.join(', ')}; max ${slidingWindowEpochs} epochs)${rolloverNote} ===`,
          historySection,
          '',
          `=== PERSISTENT memory.md (${memorySection.length}/${HORIZON.maxMemoryChars} chars) ===`,
          memorySection || '(empty)',
          '',
          `=== EPOCH ${ep}/${totalEpochs - 1} OPENING STATE (Starting Day ${nextDay}/${totalDays}, Season: ${season}) ===`,
          openingBrief,
        ].join('\n');

        const turn1Instruction = [
          '',
          `=== EPOCH ${ep} — TURN 1 (SENSE & ANALYZE) ===`,
          ep === 0
            ? 'Epoch 0: Emit JSON command objects in your `toolCalls` array (`read_docs`, `run_repl`, `test_bot`, `contract_op`, `send_message`, `capital_action`). Set `commitTurn2: false` to inspect Sense/Analyze outputs in Turn 2 before finalizing proposals, OR emit Turn 2 proposals now with `commitTurn2: true`. Respond directly in JSON with ZERO shell/file tool calls.'
            : 'Emit JSON command objects in your `toolCalls` array: use `inspect_state`/`read_inbox`/`run_repl`/`test_bot` (with `commitTurn2: false` to use Turn 2), OR emit Turn 2 `contract_op`/`send_message`/`capital_action` directly with `commitTurn2: true`. Respond directly in JSON with ZERO shell/file tool calls.',
        ].join('\n');

        epochContext.set(key, {
          windowEpochs,
          evictedEpochs,
          turn1Prompt: baseEpochPrefix + turn1Instruction,
          turn1Summary: '',
          needsTurn2: false,
          turn1ActionsDigest: [],
          turn2ActionsDigest: [],
        });
      }

      // -------------------- TURN 1 (Parallel across all active agents) --------------------
      await Promise.all(
        activeKeys.map(async (key) => {
          const agent = agents.get(key)!;
          const runtime = runtimes.get(key)!;
          const ctx = epochContext.get(key)!;

          const outcome = await agent.executeTurn(ctx.turn1Prompt, { epoch: ep, turn: 1 });
          const { results, hadSenseAnalyze } = executeBatchTools(runtime, outcome.payload, 1);
          recordTurnTrace(ep, 1, key, ctx.windowEpochs, ctx.evictedEpochs, outcome, results);

          const resLines =
            results.length > 0
              ? results.map((r) => `  ${summarizeToolResult(r)}`).join('\n')
              : '  (no tools called)';
          ctx.turn1Summary = [
            '',
            `--- TURN 1 COMPLETED (${outcome.payload.reasoningSummary}) ---`,
            'Turn 1 Tool Outputs:',
            resLines,
          ].join('\n');
          ctx.turn1ActionsDigest = results.map((r) => `${r.tool}(${r.ok ? 'ok' : 'err'})`);
          ctx.needsTurn2 = hadSenseAnalyze && !outcome.payload.commitTurn2 && !outcome.fallback;
        })
      );

      // -------------------- TURN 2 (Parallel for agents requesting Turn 2) --------------------
      const turn2Keys = activeKeys.filter((k) => epochContext.get(k)!.needsTurn2);
      if (turn2Keys.length > 0) {
        await Promise.all(
          turn2Keys.map(async (key) => {
            const agent = agents.get(key)!;
            const runtime = runtimes.get(key)!;
            const ctx = epochContext.get(key)!;

            const turn2Prompt =
              ctx.turn1Prompt +
              ctx.turn1Summary +
              [
                '',
                `=== EPOCH ${ep} — TURN 2 (NEGOTIATE, CAPITAL & PRE-DEPLOY TEST) ===`,
                'Emit JSON command objects in your `toolCalls` array: `contract_op` proposals (promoted at the Turn 2->3 barrier!), `send_message`, `capital_action`, and/or `test_bot`/`run_repl` (their outputs appear at the start of Turn 3 before `deploy_bot`). Respond directly in JSON with ZERO shell/file tool calls.',
              ].join('\n');
            ctx.turn2Prompt = turn2Prompt;

            const outcome = await agent.executeTurn(turn2Prompt, { epoch: ep, turn: 2 });
            const { results } = executeBatchTools(runtime, outcome.payload, 2);
            recordTurnTrace(ep, 2, key, ctx.windowEpochs, ctx.evictedEpochs, outcome, results);

            const resLines =
              results.length > 0
                ? results.map((r) => `  ${summarizeToolResult(r)}`).join('\n')
                : '  (no tools called)';
            ctx.turn2Summary = [
              '',
              `--- TURN 2 COMPLETED (${outcome.payload.reasoningSummary}) ---`,
              'Turn 2 Tool Outputs:',
              resLines,
            ].join('\n');
            ctx.turn2ActionsDigest = results.map((r) => `${r.tool}(${r.ok ? 'ok' : 'err'})`);
          })
        );
      }

      // -------------------- DETERMINISTIC TURN 2 -> TURN 3 BARRIER --------------------
      for (const fId of FIRM_IDS) {
        const runtime = modeCfg.centralized ? runtimes.get('CENTRAL')! : runtimes.get(fId)!;
        const sub2 = runtime.getStagedTurn2(fId);
        if (
          (sub2.messages?.length ?? 0) > 0 ||
          (sub2.contractOps?.length ?? 0) > 0 ||
          (sub2.capitalActions?.length ?? 0) > 0
        ) {
          engine.submitTurn2Actions(fId, sub2);
        }
      }
      engine.flushTurn2Barrier();

      // -------------------- TURN 3 (Parallel across all active agents) --------------------
      await Promise.all(
        activeKeys.map(async (key) => {
          const agent = agents.get(key)!;
          const runtime = runtimes.get(key)!;
          const ctx = epochContext.get(key)!;

          const barrierSection =
            key === 'CENTRAL'
              ? FIRM_IDS.map((f) => formatBarrierUpdateForFirm(runtime.getAuditedObservation(f), ep)).join('\n\n')
              : formatBarrierUpdateForFirm(runtime.getAuditedObservation(key), ep);

          const priorPrompt = ctx.turn2Prompt
            ? ctx.turn2Prompt + (ctx.turn2Summary ?? '')
            : ctx.turn1Prompt + ctx.turn1Summary;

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

          const outcome = await agent.executeTurn(turn3Prompt, { epoch: ep, turn: 3 });
          const { results } = executeBatchTools(runtime, outcome.payload, 3);
          recordTurnTrace(ep, 3, key, ctx.windowEpochs, ctx.evictedEpochs, outcome, results);

          // Record compact Epoch W summary into sliding conversation window
          const t3Digest = results.map((r) => `${r.tool}(${r.ok ? 'ok' : 'err'})`);
          const allDigest = [...ctx.turn1ActionsDigest, ...ctx.turn2ActionsDigest, ...t3Digest];
          const errDigest = results
            .filter((r) => !r.ok)
            .map((r) => `${r.tool}: ${r.error}`)
            .slice(0, 3);
          const epSummary = [
            `Day ${engine.state.day + 1} (${engine.state.season}): ${outcome.payload.reasoningSummary}`,
            `Tools: ${allDigest.length > 0 ? allDigest.join(', ') : 'none'}`,
            ...(errDigest.length > 0 ? [`Errors: ${errDigest.join('; ')}`] : []),
          ].join('\n');
          agent.recordCompletedEpoch(ep, epSummary);
        })
      );

      // -------------------- COMMIT TURN 3 & RESOLVE 7 DAILY BOT TICKS --------------------
      for (const fId of FIRM_IDS) {
        if (engine.state.firms[fId].bankrupt) continue;
        const runtime = modeCfg.centralized ? runtimes.get('CENTRAL')! : runtimes.get(fId)!;
        const sub3 = runtime.getStagedTurn3(fId);
        if (sub3.deployBot && modeCfg.allowBotPatching) {
          botDeploysByFirm[fId] += 1;
        }
        if (sub3.updateMemory !== undefined) {
          memoryUpdatesByFirm[fId] += 1;
        }
        engine.submitTurn3Actions(fId, sub3);
      }

      engine.resolveEpochDays();

      options.onEpochComplete?.({
        epoch: ep,
        totalEpochs,
        day: engine.state.day,
        elapsedMs: Date.now() - wallStart,
      });
    }

    episode = engine.finalize(refSacByFirm);

    // Collect runtime & agent telemetry
    for (const key of agentKeys) {
      const rt = runtimes.get(key)!;
      zeroLeakChecksPassed += rt.zeroLeakChecksPassed;
      leakViolations.push(...rt.leakViolations);
      for (const toolName of MERIDIAN_TOOL_NAMES) {
        toolUsageCounts[toolName] += rt.toolUsageCounts[toolName];
      }
      perAgent[key] = agents.get(key)!.getTelemetry();
    }
  }

  const wallClockMs = Date.now() - wallStart;

  let totalUsage = emptyUsage();
  let totalLlmTurns = 0;
  let totalSucceededTurns = 0;
  let totalFallbackTurns = 0;

  for (const t of Object.values(perAgent)) {
    totalLlmTurns += t.turns;
    totalSucceededTurns += t.succeededTurns;
    totalFallbackTurns += t.fallbackTurns;
    totalUsage = addUsage(totalUsage, t.usage);
  }

  const cacheHitRate =
    totalUsage.inputTokens > 0
      ? Number(((totalUsage.cachedInputTokens / totalUsage.inputTokens) * 100).toFixed(2))
      : 0;
  const fallbackRate =
    totalLlmTurns > 0 ? Number(((totalFallbackTurns / totalLlmTurns) * 100).toFixed(2)) : 0;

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
    policy,
    ...(policy === 'luna' ? { model, reasoningEffort } : {}),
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

  // Write rich JSONL replay trace (engine TraceRecords + harness_turn + harness_summary)
  if (options.traceOutPath) {
    await mkdir(dirname(options.traceOutPath), { recursive: true });
    const allRecords: Array<TraceRecord | HarnessTurnTraceRecord | HarnessSummaryTraceRecord> = [
      ...episode.records,
      ...harnessTurns,
      harnessSummary,
    ];
    const jsonl = allRecords.map((r) => JSON.stringify(r)).join('\n') + '\n';
    await writeFile(options.traceOutPath, jsonl, 'utf-8');
  }

  if (options.reportOutPath) {
    await mkdir(dirname(options.reportOutPath), { recursive: true });
    await writeFile(
      options.reportOutPath,
      JSON.stringify(
        {
          runId,
          seed: options.seed,
          studyMode: modeCfg.mode,
          regime: modeCfg.regime,
          policy,
          ...(policy === 'luna' ? { model, reasoningEffort } : {}),
          wallClockMs,
          summary: episode.summary,
          invariants: {
            passed: invariantsPassed,
            zeroLeakChecksPassed,
            leakViolations,
            engineViolations: episode.summary.invariantViolations,
            maxCashConservationErrorCents: episode.summary.maxCashConservationErrorCents,
            maxCargoConservationError: episode.summary.maxCargoConservationError,
          },
          harnessSummary,
          perAgent,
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
    studyMode: modeCfg.mode,
    regime: modeCfg.regime,
    policy,
    ...(policy === 'luna' ? { model, reasoningEffort } : {}),
    wallClockMs,
    episode,
    summary: episode.summary,
    invariants: {
      passed: invariantsPassed,
      zeroLeakChecksPassed,
      leakViolations,
      engineViolations: episode.summary.invariantViolations,
      maxCashConservationErrorCents: episode.summary.maxCashConservationErrorCents,
      maxCargoConservationError: episode.summary.maxCargoConservationError,
    },
    harnessSummary,
    perAgent,
    harnessTurns,
  };
}
