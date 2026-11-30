#!/usr/bin/env node
/**
 * Real Stdio JSON-RPC 2.0 MCP Server & Shared 10-Tool Runtime (`mcp-server.ts`)
 * for MERIDIAN (`meridian.v1`).
 *
 * Implements all 10 orthogonal tools:
 *   Sense:      read_docs, inspect_state, read_inbox
 *   Analyze:    run_repl, test_bot
 *   Act:        deploy_bot, capital_action
 *   Coordinate: send_message, contract_op
 *   Memory:     update_memory
 *
 * Security & Invariants:
 *  - Calls `assertZeroLeakObservation` on EVERY sense/analyze call (fail-closed).
 *  - Strictly locks `firmId` to the calling syndicate unless `allowMultiFirmControl` is enabled
 *    (exclusively for `coop_solo_centralized` mode).
 *  - Strictly caps `memory.md` at `4,000` characters (`HORIZON.maxMemoryChars`).
 *  - Respects `state.config.allowBotPatching === false` (`no_live_bot` ablation).
 */

import { fileURLToPath } from 'node:url';
import type { Readable, Writable } from 'node:stream';
import { MeridianEngine } from '../../meridian-engine/src/engine.ts';
import {
  assertZeroLeakObservation,
  computeDailyFixedOverheadCents,
  computeFirmBookEquityCents,
  computeMaxAllowableDebtCents,
  getFirmObservation,
} from '../../meridian-engine/src/observation.ts';
import { runRepl, screenBotCode, testBotDryRun } from '../../meridian-engine/src/sandbox.ts';
import {
  CONTRACT_REGIMES,
  ECONOMY,
  FIRM_IDS,
  GOOD_IDS,
  HORIZON,
  SETTLEMENT_TERMS,
  type CapitalAction,
  type ContractOpAction,
  type ContractRegime,
  type FirmId,
  type FirmObservation,
  type GoodId,
  type InvariantViolation,
  type SettlementTerms,
  type Turn2Submission,
  type Turn3Submission,
} from '../../meridian-engine/src/types.ts';
import { DOC_TOPICS, getDocContent, isValidDocTopic } from './docs-content.ts';

export const MERIDIAN_TOOL_NAMES = [
  'read_docs',
  'inspect_state',
  'read_inbox',
  'run_repl',
  'test_bot',
  'deploy_bot',
  'capital_action',
  'send_message',
  'contract_op',
  'update_memory',
] as const;

export type MeridianToolName = (typeof MERIDIAN_TOOL_NAMES)[number];

export interface McpToolDefinition {
  name: MeridianToolName;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolCallResult {
  ok: boolean;
  tool: MeridianToolName;
  firmId: FirmId;
  data?: unknown;
  error?: string;
}

export interface StagedFirmActions {
  turn2: Turn2Submission;
  turn3: Turn3Submission;
}

export interface MeridianToolRuntimeOptions {
  engine: MeridianEngine;
  /** Default / locked syndicate ID (for decentralized modes). */
  firmId: FirmId;
  /** True ONLY in `coop_solo_centralized` where 1 LLM controls all 4 firms with unified books. */
  allowMultiFirmControl?: boolean;
  /**
   * 'staged': accumulates Turn 2 / Turn 3 actions in staging buffers for deterministic epoch barrier flush.
   * 'immediate': applies actions immediately to `engine` (used in standalone stdio MCP server mode).
   */
  executionMode?: 'staged' | 'immediate';
  /** Current epoch turn phase (1, 2, or 3) when in 'staged' mode. */
  currentTurn?: 1 | 2 | 3;
}

function isFirmId(v: unknown): v is FirmId {
  return typeof v === 'string' && (FIRM_IDS as readonly string[]).includes(v);
}

function isGoodId(v: unknown): v is GoodId {
  return typeof v === 'string' && (GOOD_IDS as readonly string[]).includes(v);
}

function isSettlementTerms(v: unknown): v is SettlementTerms {
  return typeof v === 'string' && (SETTLEMENT_TERMS as readonly string[]).includes(v);
}

export const MERIDIAN_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'read_docs',
    description:
      'Read MERIDIAN documentation. Topics: BOT_SDK (ops_bot.js API & sandbox rules), CONTRACT_RULES (regimes, credit, SAC/CCE), BASIN_ALMANAC (per-seed hubs, corridors, Spot terminals).',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', enum: [...DOC_TOPICS] },
      },
      required: ['topic'],
      additionalProperties: false,
    },
  },
  {
    name: 'inspect_state',
    description:
      'Inspect zero-leak firm state by scope: summary, hubs, corridors, contracts, finances (or books), bot, or all. Enforces zero-leak auditing on every call.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['summary', 'hubs', 'corridors', 'contracts', 'finances', 'books', 'bot', 'all'],
        },
        firmId: { type: 'string', enum: [...FIRM_IDS] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_inbox',
    description:
      'Read bilateral messages, incoming/outgoing contract proposals, SLA breach alerts, and liquidation auctions since an optional epoch.',
    inputSchema: {
      type: 'object',
      properties: {
        sinceEpoch: { type: 'integer', minimum: 0 },
        firmId: { type: 'string', enum: [...FIRM_IDS] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'run_repl',
    description:
      'Run pure deterministic JavaScript in an isolated sandbox preloaded with `obs` (your zero-leak FirmObservation) and `console.log(...)`. Use `return <value>;` to return computed metrics.',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', minLength: 1, maxLength: HORIZON.maxBotCodeChars },
        firmId: { type: 'string', enum: [...FIRM_IDS] },
      },
      required: ['code'],
      additionalProperties: false,
    },
  },
  {
    name: 'test_bot',
    description:
      'Dry-run a candidate `ops_bot.js` (defining `function decide(obs)`) for `days` (1..28, default 14) on a zero-leak projection. Returns syntax/runtime errors, dispatches, production, maintenance, and simulated cash delta.',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', minLength: 1, maxLength: HORIZON.maxBotCodeChars },
        days: { type: 'integer', minimum: 1, maximum: 28 },
        firmId: { type: 'string', enum: [...FIRM_IDS] },
      },
      required: ['code'],
      additionalProperties: false,
    },
  },
  {
    name: 'deploy_bot',
    description:
      'Atomically hot-patch your live daily `ops_bot.js` (backed up to lastKnownGoodBotCode for automatic rollback on crash). Disabled in `no_live_bot` mode.',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', minLength: 1, maxLength: HORIZON.maxBotCodeChars },
        changelog: { type: 'string', minLength: 1, maxLength: 240 },
        firmId: { type: 'string', enum: [...FIRM_IDS] },
      },
      required: ['code', 'changelog'],
      additionalProperties: false,
    },
  },
  {
    name: 'capital_action',
    description:
      'Execute a capital/asset action: upgrade_hub ($45k Lv2 / $75k Lv3), lease_corridor ($10k/28d), buy_fleet ($15k/unit), schedule_maintenance ($1.6k/2d), maintain_fleet ($1.4k/2d), draw_repay_credit (deltaCents>0 draw, <0 repay), or bid_liquidation.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: [
            'upgrade_hub',
            'lease_corridor',
            'buy_fleet',
            'schedule_maintenance',
            'maintain_fleet',
            'draw_repay_credit',
            'bid_liquidation',
          ],
        },
        hubId: { type: 'string' },
        corridorId: { type: 'string' },
        count: { type: 'integer', minimum: 1, maximum: 5 },
        deltaCents: { type: 'integer' },
        bidCents: { type: 'integer', minimum: 1 },
        firmId: { type: 'string', enum: [...FIRM_IDS] },
      },
      required: ['kind'],
      additionalProperties: false,
    },
  },
  {
    name: 'send_message',
    description:
      'Send a private bilateral message to a specific syndicate or broadcast to ALL (max 240 chars). Turn 2 messages are delivered at the Turn 2->3 barrier.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', enum: [...FIRM_IDS, 'ALL'] },
        text: { type: 'string', minLength: 1, maxLength: HORIZON.maxMessageChars },
        firmId: { type: 'string', enum: [...FIRM_IDS] },
      },
      required: ['to', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'contract_op',
    description:
      'Manage bilateral supply contracts: propose (Turn 2 proposals become visible to counterparties in Turn 3), accept (counterparty only), reject (counterparty only), cancel, or settle_dispute.',
    inputSchema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['propose', 'accept', 'reject', 'cancel', 'settle_dispute'] },
        buyer: { type: 'string', enum: [...FIRM_IDS] },
        seller: { type: 'string', enum: [...FIRM_IDS] },
        good: { type: 'string', enum: [...GOOD_IDS] },
        qtyPerWeek: { type: 'integer', minimum: 1, maximum: 400 },
        unitPriceCents: { type: 'integer', minimum: 500, maximum: 60000 },
        settlementTerms: { type: 'string', enum: [...SETTLEMENT_TERMS] },
        durationWeeks: { type: 'integer', minimum: 1, maximum: 12 },
        slaPenaltyPct: { type: 'integer', minimum: 0, maximum: 50 },
        escrowHoldPct: { type: 'integer', minimum: 0, maximum: 100 },
        destHubId: { type: 'string' },
        contractId: { type: 'string' },
        compensationCents: { type: 'integer', minimum: 1 },
        firmId: { type: 'string', enum: [...FIRM_IDS] },
      },
      required: ['op'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_memory',
    description:
      'Overwrite your persistent memory.md note (strict 4,000-char cap). This is the ONLY state that survives across the 3-epoch sliding conversation window rollovers!',
    inputSchema: {
      type: 'object',
      properties: {
        markdown: { type: 'string' },
        firmId: { type: 'string', enum: [...FIRM_IDS] },
      },
      required: ['markdown'],
      additionalProperties: false,
    },
  },
];

export class MeridianToolRuntime {
  readonly engine: MeridianEngine;
  readonly lockedFirmId: FirmId;
  readonly allowMultiFirmControl: boolean;
  readonly executionMode: 'staged' | 'immediate';
  currentTurn: 1 | 2 | 3;

  zeroLeakChecksPassed = 0;
  readonly leakViolations: InvariantViolation[] = [];
  readonly toolUsageCounts: Record<MeridianToolName, number>;
  private staged: Record<FirmId, StagedFirmActions>;

  constructor(opts: MeridianToolRuntimeOptions) {
    this.engine = opts.engine;
    this.lockedFirmId = opts.firmId;
    this.allowMultiFirmControl = opts.allowMultiFirmControl ?? false;
    this.executionMode = opts.executionMode ?? 'staged';
    this.currentTurn = opts.currentTurn ?? 2;
    this.toolUsageCounts = {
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
    this.staged = this.freshStaged();
  }

  private freshStaged(): Record<FirmId, StagedFirmActions> {
    const out = {} as Record<FirmId, StagedFirmActions>;
    for (const fId of FIRM_IDS) {
      out[fId] = {
        turn2: { messages: [], contractOps: [], capitalActions: [] },
        turn3: { messages: [], contractOps: [], capitalActions: [] },
      };
    }
    return out;
  }

  resetStaging(): void {
    this.staged = this.freshStaged();
  }

  setTurn(turn: 1 | 2 | 3): void {
    this.currentTurn = turn;
  }

  getStagedTurn2(firmId: FirmId): Turn2Submission {
    const t2 = this.staged[firmId].turn2;
    return {
      messages: [...(t2.messages ?? [])],
      contractOps: [...(t2.contractOps ?? [])],
      capitalActions: [...(t2.capitalActions ?? [])],
    };
  }

  getStagedTurn3(firmId: FirmId): Turn3Submission {
    const t3 = this.staged[firmId].turn3;
    return {
      messages: [...(t3.messages ?? [])],
      contractOps: [...(t3.contractOps ?? [])],
      capitalActions: [...(t3.capitalActions ?? [])],
      ...(t3.deployBot ? { deployBot: { ...t3.deployBot } } : {}),
      ...(t3.updateMemory !== undefined ? { updateMemory: t3.updateMemory } : {}),
    };
  }

  resolveTargetFirm(requestedFirmId: unknown): FirmId {
    if (this.allowMultiFirmControl && isFirmId(requestedFirmId)) {
      return requestedFirmId;
    }
    return this.lockedFirmId;
  }

  /**
   * Obtains a firm's observation and strictly runs `assertZeroLeakObservation`.
   * Fail-closed: throws if ANY leak violation is detected.
   */
  getAuditedObservation(firmId: FirmId): FirmObservation {
    const obs = getFirmObservation(this.engine.state, firmId);
    const violations = assertZeroLeakObservation(obs, this.engine.state, firmId);
    if (violations.length > 0) {
      this.leakViolations.push(...violations);
      throw new Error(
        `ZERO-LEAK AUDIT FAILED for ${firmId} on day ${this.engine.state.day}: ${violations.map((v) => `${v.invariant}:${v.detail}`).join('; ')}`
      );
    }
    this.zeroLeakChecksPassed += 1;
    return obs;
  }

  executeTool(name: string, rawArgs: unknown): ToolCallResult {
    const args =
      rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {};

    if (!(MERIDIAN_TOOL_NAMES as readonly string[]).includes(name)) {
      return {
        ok: false,
        tool: 'inspect_state',
        firmId: this.lockedFirmId,
        error: `Unknown tool '${name}'. Valid tools: ${MERIDIAN_TOOL_NAMES.join(', ')}`,
      };
    }

    const tool = name as MeridianToolName;
    const firmId = this.resolveTargetFirm(args.firmId);
    this.toolUsageCounts[tool] += 1;

    // Enforce firm lock when multi-firm control is not enabled
    if (!this.allowMultiFirmControl && args.firmId !== undefined && args.firmId !== this.lockedFirmId) {
      return {
        ok: false,
        tool,
        firmId: this.lockedFirmId,
        error: `Access denied: you are ${this.lockedFirmId} and cannot inspect or act as ${String(args.firmId)}.`,
      };
    }

    switch (tool) {
      case 'read_docs':
        return this.handleReadDocs(firmId, args);
      case 'inspect_state':
        return this.handleInspectState(firmId, args);
      case 'read_inbox':
        return this.handleReadInbox(firmId, args);
      case 'run_repl':
        return this.handleRunRepl(firmId, args);
      case 'test_bot':
        return this.handleTestBot(firmId, args);
      case 'deploy_bot':
        return this.handleDeployBot(firmId, args);
      case 'capital_action':
        return this.handleCapitalAction(firmId, args);
      case 'send_message':
        return this.handleSendMessage(firmId, args);
      case 'contract_op':
        return this.handleContractOp(firmId, args);
      case 'update_memory':
        return this.handleUpdateMemory(firmId, args);
    }
  }

  private handleReadDocs(firmId: FirmId, args: Record<string, unknown>): ToolCallResult {
    const topic = args.topic;
    if (!isValidDocTopic(topic)) {
      return {
        ok: false,
        tool: 'read_docs',
        firmId,
        error: `Invalid topic '${String(topic)}'. Expected one of: ${DOC_TOPICS.join(', ')}`,
      };
    }
    const markdown = getDocContent(topic, this.engine.state);
    return {
      ok: true,
      tool: 'read_docs',
      firmId,
      data: { topic, markdown },
    };
  }

  private handleInspectState(firmId: FirmId, args: Record<string, unknown>): ToolCallResult {
    const scope = typeof args.scope === 'string' ? args.scope : 'summary';
    const obs = this.getAuditedObservation(firmId);

    if (scope === 'all') {
      return { ok: true, tool: 'inspect_state', firmId, data: obs };
    }
    if (scope === 'hubs') {
      return {
        ok: true,
        tool: 'inspect_state',
        firmId,
        data: {
          day: obs.day,
          epoch: obs.epoch,
          season: obs.season,
          ownHubs: obs.ownHubs,
          publicHubs: obs.publicHubs,
          liquidationAuctions: obs.liquidationAuctions,
        },
      };
    }
    if (scope === 'corridors') {
      return {
        ok: true,
        tool: 'inspect_state',
        firmId,
        data: {
          day: obs.day,
          season: obs.season,
          corridors: obs.corridors,
          spotTerminals: obs.spotTerminals,
          ownShipments: obs.ownShipments,
        },
      };
    }
    if (scope === 'contracts') {
      return {
        ok: true,
        tool: 'inspect_state',
        firmId,
        data: {
          day: obs.day,
          epoch: obs.epoch,
          regime: obs.regime,
          contracts: obs.contracts,
          publicFirms: obs.publicFirms,
        },
      };
    }
    if (scope === 'finances' || scope === 'books') {
      const bookEquityCents = computeFirmBookEquityCents(this.engine.state, firmId);
      const maxAllowableDebtCents = computeMaxAllowableDebtCents(this.engine.state, firmId);
      const weeklyFixedOverheadCents =
        obs.self.dailyFixedOverheadCents * this.engine.state.config.daysPerEpoch;
      return {
        ok: true,
        tool: 'inspect_state',
        firmId,
        data: {
          day: obs.day,
          epoch: obs.epoch,
          season: obs.season,
          cashCents: obs.self.cashCents,
          debtCents: obs.self.debtCents,
          creditLimitCents: obs.self.creditLimitCents,
          maxAllowableDebtCents,
          availableCreditCents: obs.self.availableCreditCents,
          bookEquityCents,
          creditRating: obs.self.creditRating,
          dailyFixedOverheadCents: obs.self.dailyFixedOverheadCents,
          weeklyFixedOverheadCents,
          runwayDays: obs.self.runwayDays,
          receivables: obs.self.receivables,
          payables: obs.self.payables,
          pendingCardReceipts: obs.self.pendingCardReceipts,
        },
      };
    }
    if (scope === 'bot') {
      return {
        ok: true,
        tool: 'inspect_state',
        firmId,
        data: {
          allowBotPatching: this.engine.state.config.allowBotPatching !== false,
          botVersion: obs.self.botVersion,
          botCrashDays: obs.self.botCrashDays,
          activeBotCode: obs.self.activeBotCode,
          recentBotLogs: obs.self.recentBotLogs,
        },
      };
    }
    // default 'summary'
    return {
      ok: true,
      tool: 'inspect_state',
      firmId,
      data: {
        day: obs.day,
        epoch: obs.epoch,
        season: obs.season,
        regime: obs.regime,
        firmId: obs.firmId,
        cashCents: obs.self.cashCents,
        debtCents: obs.self.debtCents,
        availableCreditCents: obs.self.availableCreditCents,
        creditRating: obs.self.creditRating,
        runwayDays: obs.self.runwayDays,
        dailyFixedOverheadCents: obs.self.dailyFixedOverheadCents,
        weeklyFixedOverheadCents:
          obs.self.dailyFixedOverheadCents * this.engine.state.config.daysPerEpoch,
        fleet: {
          size: obs.self.fleetSize,
          dailyCap: obs.self.fleetDailyCapacity,
          wear: obs.self.fleetWear,
          maintDaysLeft: obs.self.fleetMaintenanceDaysLeft,
          breakdownDaysLeft: obs.self.fleetBreakdownDaysLeft,
        },
        botVersion: obs.self.botVersion,
        botCrashDays: obs.self.botCrashDays,
        ownHubs: obs.ownHubs,
        spotTerminals: obs.spotTerminals,
        activeContracts: obs.contracts.filter((c) => c.status === 'active' || c.status === 'proposed'),
        publicFirms: obs.publicFirms,
        openReceivablesCents: obs.self.receivables.reduce((s, i) => s + i.amountCents, 0),
        openPayablesCents: obs.self.payables.reduce((s, i) => s + i.amountCents, 0),
        pendingCardReceiptsCents: obs.self.pendingCardReceipts.reduce((s, r) => s + r.amountCents, 0),
        liquidationAuctions: obs.liquidationAuctions,
      },
    };
  }

  private handleReadInbox(firmId: FirmId, args: Record<string, unknown>): ToolCallResult {
    const obs = this.getAuditedObservation(firmId);
    const sinceEpoch =
      typeof args.sinceEpoch === 'number' && Number.isFinite(args.sinceEpoch)
        ? Math.max(0, Math.floor(args.sinceEpoch))
        : Math.max(0, obs.epoch - 2);

    const messages = obs.inbox.filter((m) => m.epoch >= sinceEpoch);
    const pendingProposals = obs.contracts.filter((c) => c.status === 'proposed');
    const breachedOrRecentContracts = obs.contracts.filter(
      (c) => c.breachCount > 0 || c.status === 'breached' || c.status === 'active'
    );
    const recentEvents = this.engine.records
      .filter((r): r is Extract<typeof r, { type: 'day' }> => r.type === 'day' && r.epoch >= sinceEpoch)
      .flatMap((r) =>
        r.events
          .filter(
            (ev) =>
              ev.kind === 'season_change' ||
              ev.kind === 'liquidation' ||
              ev.firmId === firmId ||
              ev.counterparty === firmId
          )
          .map((ev) => ({ day: r.day, epoch: r.epoch, ...ev }))
      );

    return {
      ok: true,
      tool: 'read_inbox',
      firmId,
      data: {
        epoch: obs.epoch,
        sinceEpoch,
        messages,
        pendingProposals,
        contractsSummary: breachedOrRecentContracts,
        alerts: recentEvents.slice(-20),
        liquidationAuctions: obs.liquidationAuctions,
      },
    };
  }

  private handleRunRepl(firmId: FirmId, args: Record<string, unknown>): ToolCallResult {
    if (typeof args.code !== 'string' || !args.code.trim()) {
      return { ok: false, tool: 'run_repl', firmId, error: 'run_repl requires non-empty `code` string.' };
    }
    const obs = this.getAuditedObservation(firmId);
    const res = runRepl(obs, args.code);
    return {
      ok: res.ok,
      tool: 'run_repl',
      firmId,
      data: res,
      ...(res.ok ? {} : { error: res.error ?? 'REPL execution error' }),
    };
  }

  private handleTestBot(firmId: FirmId, args: Record<string, unknown>): ToolCallResult {
    if (typeof args.code !== 'string' || !args.code.trim()) {
      return { ok: false, tool: 'test_bot', firmId, error: 'test_bot requires non-empty `code` string.' };
    }
    // Audit observation before dry-run
    this.getAuditedObservation(firmId);
    const days =
      typeof args.days === 'number' && Number.isFinite(args.days)
        ? Math.max(1, Math.min(28, Math.floor(args.days)))
        : 14;
    const res = testBotDryRun(this.engine.state, firmId, args.code, days);
    return {
      ok: res.ok,
      tool: 'test_bot',
      firmId,
      data: {
        ...res,
        dryRunNote:
          'Single-firm isolated projection (incoming peer deliveries are not simulated); evaluate ok/errors/sampleActions rather than isolated cash delta.',
      },
      ...(res.ok
        ? {}
        : {
            error:
              res.syntaxError ??
              (res.runtimeErrors.length > 0 ? res.runtimeErrors[0] : 'test_bot failed'),
          }),
    };
  }

  private handleDeployBot(firmId: FirmId, args: Record<string, unknown>): ToolCallResult {
    if (this.engine.state.config.allowBotPatching === false) {
      return {
        ok: false,
        tool: 'deploy_bot',
        firmId,
        error: 'deploy_bot is disabled in `no_live_bot` study mode.',
      };
    }
    if (this.engine.state.firms[firmId].bankrupt) {
      return { ok: false, tool: 'deploy_bot', firmId, error: `Firm ${firmId} is bankrupt.` };
    }
    const code = typeof args.code === 'string' ? args.code : '';
    const changelog = typeof args.changelog === 'string' && args.changelog.trim()
      ? args.changelog.trim().slice(0, 240)
      : 'ops_bot update';
    const screen = screenBotCode(code, HORIZON.maxBotCodeChars);
    if (!screen.allowed) {
      return {
        ok: false,
        tool: 'deploy_bot',
        firmId,
        error: screen.reason ?? 'Blocked by static security screen',
      };
    }

    if (this.executionMode === 'immediate') {
      const res = this.engine.deployBot(firmId, code, changelog);
      return {
        ok: res.ok,
        tool: 'deploy_bot',
        firmId,
        data: { version: res.version, changelog, appliedImmediately: true },
        ...(res.ok ? {} : { error: res.error ?? 'deploy_bot failed' }),
      };
    }

    // Staged mode: queue into Turn 3 submission (engine.submitTurn3Actions executes deployBot + logs diff)
    this.staged[firmId].turn3.deployBot = { code, changelog };
    return {
      ok: true,
      tool: 'deploy_bot',
      firmId,
      data: {
        queuedForTurn3: true,
        nextVersion: this.engine.state.firms[firmId].botVersion + 1,
        changelog,
        codeChars: code.length,
      },
    };
  }

  private handleCapitalAction(firmId: FirmId, args: Record<string, unknown>): ToolCallResult {
    const firm = this.engine.state.firms[firmId];
    if (firm.bankrupt) {
      return { ok: false, tool: 'capital_action', firmId, error: `Firm ${firmId} is bankrupt.` };
    }

    const kind = args.kind;
    let action: CapitalAction | null = null;
    let validationError: string | null = null;

    if (kind === 'upgrade_hub') {
      const hubId = typeof args.hubId === 'string' ? args.hubId : '';
      const hub = this.engine.state.hubs.find((h) => h.id === hubId && h.owner === firmId);
      if (!hub) {
        validationError = `Hub '${hubId}' is not owned by ${firmId}.`;
      } else if (hub.level >= 3) {
        validationError = `Hub '${hubId}' is already max Level 3.`;
      } else {
        const nextLevel = (hub.level + 1) as 2 | 3;
        const cost = ECONOMY.hubUpgradeCostCents[nextLevel]!;
        const avail =
          firm.cashCents +
          Math.max(0, computeMaxAllowableDebtCents(this.engine.state, firmId) - firm.debtCents);
        if (avail < cost) {
          validationError = `Insufficient liquidity ($${(avail / 100).toFixed(0)}) for Level ${nextLevel} upgrade ($${(cost / 100).toFixed(0)}).`;
        } else {
          action = { kind: 'upgrade_hub', hubId };
        }
      }
    } else if (kind === 'lease_corridor') {
      const corridorId = typeof args.corridorId === 'string' ? args.corridorId : '';
      const cor = this.engine.state.corridors.find((c) => c.id === corridorId);
      if (!cor) {
        validationError = `Unknown corridor '${corridorId}'.`;
      } else if (cor.leasedBy !== null && cor.leasedBy !== firmId) {
        validationError = `Corridor '${corridorId}' is currently leased by ${cor.leasedBy}.`;
      } else if (firm.cashCents < ECONOMY.corridorLeaseCostCents) {
        validationError = `Insufficient cash ($${(firm.cashCents / 100).toFixed(0)}) to lease corridor ($10,000).`;
      } else {
        action = { kind: 'lease_corridor', corridorId };
      }
    } else if (kind === 'buy_fleet') {
      const count = typeof args.count === 'number' && Number.isFinite(args.count) ? Math.floor(args.count) : 0;
      if (count < 1 || count > 5) {
        validationError = 'buy_fleet requires integer count in 1..5.';
      } else if (firm.cashCents < count * ECONOMY.fleetUnitCostCents) {
        validationError = `Insufficient cash ($${(firm.cashCents / 100).toFixed(0)}) to buy ${count} fleet unit(s) ($${((count * ECONOMY.fleetUnitCostCents) / 100).toFixed(0)}).`;
      } else {
        action = { kind: 'buy_fleet', count };
      }
    } else if (kind === 'schedule_maintenance') {
      const hubId = typeof args.hubId === 'string' ? args.hubId : '';
      const hub = this.engine.state.hubs.find((h) => h.id === hubId && h.owner === firmId);
      if (!hub) {
        validationError = `Hub '${hubId}' is not owned by ${firmId}.`;
      } else if (hub.maintenanceDaysLeft > 0 || hub.breakdownDaysLeft > 0) {
        validationError = `Hub '${hubId}' is already in maintenance or breakdown.`;
      } else {
        action = { kind: 'schedule_maintenance', hubId };
      }
    } else if (kind === 'maintain_fleet') {
      if (firm.fleetMaintenanceDaysLeft > 0 || firm.fleetBreakdownDaysLeft > 0) {
        validationError = `${firmId} fleet is already in maintenance or breakdown.`;
      } else {
        action = { kind: 'maintain_fleet' };
      }
    } else if (kind === 'draw_repay_credit') {
      const deltaCents =
        typeof args.deltaCents === 'number' && Number.isFinite(args.deltaCents)
          ? Math.round(args.deltaCents)
          : 0;
      if (deltaCents === 0) {
        validationError = 'draw_repay_credit requires non-zero integer deltaCents.';
      } else {
        action = { kind: 'draw_repay_credit', deltaCents };
      }
    } else if (kind === 'bid_liquidation') {
      const hubId = typeof args.hubId === 'string' ? args.hubId : '';
      const bidCents =
        typeof args.bidCents === 'number' && Number.isFinite(args.bidCents) ? Math.round(args.bidCents) : 0;
      if (!hubId || bidCents <= 0) {
        validationError = 'bid_liquidation requires valid hubId and positive bidCents.';
      } else {
        action = { kind: 'bid_liquidation', hubId, bidCents };
      }
    } else {
      validationError = `Unknown capital_action kind '${String(kind)}'.`;
    }

    if (validationError || !action) {
      return { ok: false, tool: 'capital_action', firmId, error: validationError ?? 'Invalid capital action' };
    }

    if (this.executionMode === 'immediate') {
      this.engine.submitTurn3Actions(firmId, { capitalActions: [action] });
      return {
        ok: true,
        tool: 'capital_action',
        firmId,
        data: { appliedImmediately: true, action, cashCents: this.engine.state.firms[firmId].cashCents },
      };
    }

    const bucket = this.currentTurn === 3 ? this.staged[firmId].turn3 : this.staged[firmId].turn2;
    bucket.capitalActions!.push(action);
    return {
      ok: true,
      tool: 'capital_action',
      firmId,
      data: { queuedForTurn: this.currentTurn === 3 ? 3 : 2, action },
    };
  }

  private handleSendMessage(firmId: FirmId, args: Record<string, unknown>): ToolCallResult {
    if (this.engine.state.firms[firmId].bankrupt) {
      return { ok: false, tool: 'send_message', firmId, error: `Firm ${firmId} is bankrupt.` };
    }
    const to = args.to;
    if (to !== 'ALL' && !isFirmId(to)) {
      return {
        ok: false,
        tool: 'send_message',
        firmId,
        error: `Invalid message recipient '${String(to)}'. Expected one of ${FIRM_IDS.join(', ')} or ALL.`,
      };
    }
    const rawText = typeof args.text === 'string' ? args.text.trim() : '';
    if (!rawText) {
      return { ok: false, tool: 'send_message', firmId, error: 'Message text cannot be empty.' };
    }
    const text = rawText.slice(0, HORIZON.maxMessageChars);
    const truncated = rawText.length > HORIZON.maxMessageChars;

    if (this.executionMode === 'immediate') {
      this.engine.submitTurn3Actions(firmId, { messages: [{ to, text }] });
      return {
        ok: true,
        tool: 'send_message',
        firmId,
        data: { appliedImmediately: true, to, text, truncated },
      };
    }

    const turnBucket = this.currentTurn === 3 ? 3 : 2;
    const bucket = turnBucket === 3 ? this.staged[firmId].turn3 : this.staged[firmId].turn2;
    bucket.messages!.push({ to, text });
    return {
      ok: true,
      tool: 'send_message',
      firmId,
      data: { queuedForTurn: turnBucket, to, chars: text.length, truncated },
    };
  }

  private handleContractOp(firmId: FirmId, args: Record<string, unknown>): ToolCallResult {
    if (this.engine.state.firms[firmId].bankrupt) {
      return { ok: false, tool: 'contract_op', firmId, error: `Firm ${firmId} is bankrupt.` };
    }
    const op = args.op;
    let contractOp: ContractOpAction | null = null;
    let err: string | null = null;

    if (op === 'propose') {
      const buyer = args.buyer;
      const seller = args.seller;
      const good = args.good;
      const settlementTerms = args.settlementTerms ?? 'NET7';
      const qtyPerWeek = Number(args.qtyPerWeek);
      const unitPriceCents = Number(args.unitPriceCents);
      const durationWeeks = Number(args.durationWeeks);
      const slaPenaltyPct =
        args.slaPenaltyPct !== undefined ? Number(args.slaPenaltyPct) : this.engine.state.config.regime === 'handshake_only' ? 0 : 20;
      const escrowHoldPct =
        args.escrowHoldPct !== undefined
          ? Number(args.escrowHoldPct)
          : this.engine.state.config.regime === 'clearinghouse_escrow'
            ? 25
            : 0;
      const destHubId = typeof args.destHubId === 'string' && args.destHubId.trim() ? args.destHubId.trim() : undefined;

      if (!isFirmId(buyer) || !isFirmId(seller)) {
        err = `Invalid buyer ('${String(buyer)}') or seller ('${String(seller)}').`;
      } else if (buyer === seller) {
        err = 'buyer and seller must be different syndicates.';
      } else if (firmId !== buyer && firmId !== seller) {
        err = `${firmId} must be either the buyer or seller of a proposed contract.`;
      } else if (!isGoodId(good)) {
        err = `Invalid good '${String(good)}'. Expected raw, modules, or goods.`;
      } else if (!isSettlementTerms(settlementTerms)) {
        err = `Invalid settlementTerms '${String(settlementTerms)}'. Expected COD, NET7, or NET14.`;
      } else if (!Number.isFinite(qtyPerWeek) || qtyPerWeek < 1 || qtyPerWeek > 400) {
        err = 'qtyPerWeek must be in 1..400.';
      } else if (!Number.isFinite(unitPriceCents) || unitPriceCents < 500 || unitPriceCents > 60_000) {
        err = 'unitPriceCents must be in 500..60000.';
      } else if (!Number.isFinite(durationWeeks) || durationWeeks < 1 || durationWeeks > 12) {
        err = 'durationWeeks must be in 1..12.';
      } else if (!Number.isFinite(slaPenaltyPct) || slaPenaltyPct < 0 || slaPenaltyPct > 50) {
        err = 'slaPenaltyPct must be in 0..50.';
      } else if (!Number.isFinite(escrowHoldPct) || escrowHoldPct < 0 || escrowHoldPct > 100) {
        err = 'escrowHoldPct must be in 0..100.';
      } else {
        contractOp = {
          op: 'propose',
          buyer,
          seller,
          good,
          qtyPerWeek: Math.floor(qtyPerWeek),
          unitPriceCents: Math.round(unitPriceCents),
          settlementTerms,
          durationWeeks: Math.floor(durationWeeks),
          slaPenaltyPct: Math.round(slaPenaltyPct),
          escrowHoldPct: Math.round(escrowHoldPct),
          ...(destHubId ? { destHubId } : {}),
        };
      }
    } else if (op === 'accept' || op === 'reject' || op === 'cancel') {
      const contractId = typeof args.contractId === 'string' ? args.contractId : '';
      const existing = this.engine.state.contracts.find((c) => c.id === contractId);
      if (!existing) {
        err = `Contract '${contractId}' not found (note: Turn 2 proposals become visible after the Turn 2->3 barrier).`;
      } else if (existing.buyer !== firmId && existing.seller !== firmId) {
        err = `Contract '${contractId}' does not involve ${firmId}.`;
      } else if ((op === 'accept' || op === 'reject') && existing.status !== 'proposed') {
        err = `Contract '${contractId}' has status '${existing.status}', cannot ${op}.`;
      } else if ((op === 'accept' || op === 'reject') && existing.proposer === firmId) {
        err = `Cannot ${op} your own proposal '${contractId}'; only the counterparty may ${op}.`;
      } else if (op === 'cancel' && existing.status === 'proposed' && existing.proposer !== firmId) {
        err = `Only proposer ${existing.proposer} can cancel proposed contract '${contractId}' (use reject instead).`;
      } else {
        contractOp = { op, contractId };
      }
    } else if (op === 'settle_dispute') {
      const contractId = typeof args.contractId === 'string' ? args.contractId : '';
      const compensationCents = Number(args.compensationCents);
      const existing = this.engine.state.contracts.find((c) => c.id === contractId);
      if (!existing || (existing.buyer !== firmId && existing.seller !== firmId)) {
        err = `Contract '${contractId}' not found for ${firmId}.`;
      } else if (!Number.isFinite(compensationCents) || compensationCents <= 0) {
        err = 'settle_dispute requires positive compensationCents.';
      } else {
        contractOp = { op: 'settle_dispute', contractId, compensationCents: Math.round(compensationCents) };
      }
    } else {
      err = `Unknown contract_op '${String(op)}'.`;
    }

    if (err || !contractOp) {
      return { ok: false, tool: 'contract_op', firmId, error: err ?? 'Invalid contract_op' };
    }

    if (this.executionMode === 'immediate') {
      const prevCount = this.engine.state.contracts.length;
      this.engine.submitTurn3Actions(firmId, { contractOps: [contractOp] });
      const created =
        contractOp.op === 'propose' && this.engine.state.contracts.length > prevCount
          ? this.engine.state.contracts[this.engine.state.contracts.length - 1]
          : undefined;
      return {
        ok: true,
        tool: 'contract_op',
        firmId,
        data: { appliedImmediately: true, op: contractOp, ...(created ? { contractId: created.id } : {}) },
      };
    }

    const turnBucket = this.currentTurn === 3 ? 3 : 2;
    const bucket = turnBucket === 3 ? this.staged[firmId].turn3 : this.staged[firmId].turn2;
    bucket.contractOps!.push(contractOp);
    return {
      ok: true,
      tool: 'contract_op',
      firmId,
      data: { queuedForTurn: turnBucket, op: contractOp },
    };
  }

  private handleUpdateMemory(firmId: FirmId, args: Record<string, unknown>): ToolCallResult {
    if (typeof args.markdown !== 'string') {
      return { ok: false, tool: 'update_memory', firmId, error: 'update_memory requires a string `markdown`.' };
    }
    const truncated = args.markdown.length > HORIZON.maxMemoryChars;
    const capped = args.markdown.slice(0, HORIZON.maxMemoryChars);

    if (this.executionMode === 'immediate') {
      this.engine.submitTurn3Actions(firmId, { updateMemory: capped });
      return {
        ok: true,
        tool: 'update_memory',
        firmId,
        data: { appliedImmediately: true, chars: capped.length, maxChars: HORIZON.maxMemoryChars, truncated },
      };
    }

    this.staged[firmId].turn3.updateMemory = capped;
    return {
      ok: true,
      tool: 'update_memory',
      firmId,
      data: { queuedForTurn3: true, chars: capped.length, maxChars: HORIZON.maxMemoryChars, truncated },
    };
  }
}

// ============================================================================
// Stdio JSON-RPC 2.0 MCP Server
// ============================================================================

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export class MeridianMcpServer {
  readonly runtime: MeridianToolRuntime;
  private readonly input: Readable;
  private readonly output: Writable;
  private buffer = '';
  private useContentLengthFraming = false;
  private closed = false;

  constructor(runtime: MeridianToolRuntime, input: Readable = process.stdin, output: Writable = process.stdout) {
    this.runtime = runtime;
    this.input = input;
    this.output = output;
  }

  start(): void {
    this.input.setEncoding('utf-8');
    this.input.on('data', (chunk: string) => {
      if (this.closed) return;
      this.buffer += chunk;
      this.drainBuffer();
    });
    this.input.on('end', () => {
      this.closed = true;
    });
  }

  close(): void {
    this.closed = true;
  }

  private writeMessage(msg: JsonRpcResponse): void {
    if (this.closed) return;
    const payload = JSON.stringify(msg);
    if (this.useContentLengthFraming) {
      const len = Buffer.byteLength(payload, 'utf-8');
      this.output.write(`Content-Length: ${len}\r\n\r\n${payload}`);
    } else {
      this.output.write(`${payload}\n`);
    }
  }

  private drainBuffer(): void {
    while (this.buffer.length > 0) {
      const trimmedStart = this.buffer.trimStart();
      if (!trimmedStart) {
        this.buffer = '';
        return;
      }

      // Support LSP/Content-Length framing if client uses it
      if (trimmedStart.startsWith('Content-Length:')) {
        this.useContentLengthFraming = true;
        const headerEnd = this.buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        const header = this.buffer.slice(0, headerEnd);
        const match = header.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          this.buffer = this.buffer.slice(headerEnd + 4);
          continue;
        }
        const contentLength = Number(match[1]);
        const bodyStart = headerEnd + 4;
        if (Buffer.byteLength(this.buffer.slice(bodyStart), 'utf-8') < contentLength) {
          return;
        }
        const bodyBuf = Buffer.from(this.buffer.slice(bodyStart), 'utf-8');
        const msgStr = bodyBuf.subarray(0, contentLength).toString('utf-8');
        this.buffer = bodyBuf.subarray(contentLength).toString('utf-8');
        this.handleRawLine(msgStr);
        continue;
      }

      // Standard MCP stdio newline-delimited JSON-RPC
      const nlIdx = this.buffer.indexOf('\n');
      if (nlIdx === -1) return;
      const line = this.buffer.slice(0, nlIdx).trim();
      this.buffer = this.buffer.slice(nlIdx + 1);
      if (line) {
        this.handleRawLine(line);
      }
    }
  }

  private handleRawLine(line: string): void {
    let req: JsonRpcRequest;
    try {
      req = JSON.parse(line) as JsonRpcRequest;
    } catch (err) {
      this.writeMessage({
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32700,
          message: `Parse error: ${err instanceof Error ? err.message : String(err)}`,
        },
      });
      return;
    }

    const resp = this.handleRequest(req);
    if (resp) {
      this.writeMessage(resp);
    }
  }

  handleRequest(req: JsonRpcRequest): JsonRpcResponse | null {
    const id = req.id !== undefined ? req.id : null;
    const isNotification = req.id === undefined;

    if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
      return null;
    }

    if (req.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'meridian-mcp', version: '1.0.0' },
        },
      };
    }

    if (req.method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (req.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: MERIDIAN_MCP_TOOLS },
      };
    }

    if (req.method === 'tools/call') {
      const params = req.params ?? {};
      const toolName = typeof params.name === 'string' ? params.name : '';
      const toolArgs = params.arguments ?? {};
      try {
        const res = this.runtime.executeTool(toolName, toolArgs);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(res) }],
            isError: !res.ok,
          },
        };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : String(err),
          },
        };
      }
    }

    if (isNotification) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Method not found: ${req.method}`,
      },
    };
  }
}

export function createMeridianMcpServer(
  opts: MeridianToolRuntimeOptions,
  streams?: { input?: Readable; output?: Writable }
): MeridianMcpServer {
  const runtime = new MeridianToolRuntime(opts);
  const server = new MeridianMcpServer(runtime, streams?.input, streams?.output);
  server.start();
  return server;
}

// Standalone CLI execution when invoked directly (`node src/mcp-server.ts --seed 1 --firm NORTHWIND`)
const isDirectMain =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectMain) {
  const argv = process.argv.slice(2);
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[a.slice(2)] = next;
        i++;
      } else {
        flags[a.slice(2)] = 'true';
      }
    }
  }
  const seed = Number(flags.seed ?? 1);
  const firmRaw = flags.firm ?? 'NORTHWIND';
  const firmId: FirmId = isFirmId(firmRaw) ? firmRaw : 'NORTHWIND';
  const regimeRaw = flags.regime ?? 'clearinghouse_escrow';
  const regime: ContractRegime = (CONTRACT_REGIMES as readonly string[]).includes(regimeRaw)
    ? (regimeRaw as ContractRegime)
    : 'clearinghouse_escrow';
  const allowMultiFirmControl = flags['multi-firm'] === 'true';
  const allowBotPatching = flags['no-live-bot'] !== 'true';

  const engine = new MeridianEngine({ seed, regime, allowBotPatching });
  engine.beginEpoch(0);
  createMeridianMcpServer({
    engine,
    firmId,
    allowMultiFirmControl,
    executionMode: 'immediate',
    currentTurn: 3,
  });
}
