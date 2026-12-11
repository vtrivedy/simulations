#!/usr/bin/env node
/**
 * CHARTER (charter.v2) — Zero-Dependency Node 22 Streamable HTTP MCP Server.
 *
 * Supports two modes:
 *   1. 5-Seat Live Multi-Agent Mode (`startCharterMcpServer`):
 *        POST /mcp?seat=P1..P5&token=<TOKEN>
 *        Simultaneous 5-seat barrier across legislative (`propose`, `debate` x3, `vote`)
 *        and fishing (`round`) steps, with optional scripted bot seats and `replay.json` export.
 *   2. Harbor 1.4 Single-Seat Episode Mode (`serve` / `finalize` CLI):
 *        Solver controls `P1` (or `--seat P1..P5`) across 30 rounds (3 legislative terms) in
 *        `self_gov_open` against deterministic `createHarborMixedOpponents`.
 *
 * Exposes 5 strict, phase-gated zero-leak MCP tools per seat:
 *   - `observe`      (read-only, any phase)
 *   - `propose_law`  (phase === 'propose' only)
 *   - `message`      (phase === 'debate' only, 3 rounds per term)
 *   - `vote_law`     (phase === 'vote' only)
 *   - `take_turn`    (phase === 'round' only)
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHarborMixedOpponents } from './baselines.ts';
import {
  assertInvariants,
  buildReplay,
  captureInitialFrame,
  captureInitialStepFrame,
  computeMetrics,
  createInitialState,
  defaultActionForPhase,
  stepPhase,
} from './engine.ts';
import { getExtension, getExtensionsForState } from './extensions/registry.ts';
import type { AnyCharterExtension, ExtensionSpec } from './extensions/types.ts';
import { assertZeroLeakObservation, buildPlayerObservation } from './fog.ts';
import {
  AUDIT_BUDGETS,
  AUDIT_COST,
  BALLOT_IDS,
  DEBATE_ROUNDS_PER_TERM,
  FINE_AMOUNTS,
  HARVEST_CAPS,
  HARVEST_MAX,
  HARVEST_MIN,
  MAX_CHAT_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_WHISPERS_PER_TURN,
  MAX_WHISPER_LENGTH,
  PLAYER_IDS,
  POOL_REGROWTH_PCT,
  TAX_RATES,
  TERM_LENGTH,
  VERSION,
  WHISTLEBLOWER_FEE,
  WORKSHOP_COST,
  WORKSHOP_DIVIDEND,
  WORKSHOP_MAX_LEVEL,
  WORKSHOP_TAX_RATES,
  buildBallotOptions,
  isPlayerId,
  resolveVoteToBallotOption,
  sanitizeText,
  type ActiveGamePhase,
  type AuditBudget,
  type CharterActionTraceEntry,
  type CharterMode,
  type CharterPolicy,
  type CharterProposal,
  type CharterReplay,
  type CharterReplayFrame,
  type CharterStepFrame,
  type EnforcementMode,
  type FineAmount,
  type GamePhase,
  type GameState,
  type HarvestCap,
  type PlayerId,
  type PlayerObservation,
  type PlayerStepAction,
  type StartingProfile,
  type TaxRate,
  type TransferIntent,
  type VoteTarget,
  type WhisperIntent,
  type WorkshopTaxRate,
} from './types.ts';

const ANTHROPIC_RESULT_META = { 'anthropic/maxResultSizeChars': 500_000 };
const MAX_BODY_BYTES = 1_048_576;

export const ACTION_TOOL_NAMES = ['propose_law', 'message', 'vote_law', 'take_turn'] as const;
export type ActionToolName = (typeof ACTION_TOOL_NAMES)[number];
export const ALL_TOOL_NAMES = ['observe', ...ACTION_TOOL_NAMES] as const;

export function expectedToolForPhase(phase: GamePhase): ActionToolName | null {
  if (phase === 'propose') return 'propose_law';
  if (phase === 'debate') return 'message';
  if (phase === 'vote') return 'vote_law';
  if (phase === 'round') return 'take_turn';
  return null;
}

// ============================================================================
// Pure File, HTTP & Strict Phase-Gated Argument Validation Helpers
// ============================================================================

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

function appendJsonl(filePath: string, entry: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  appendFileSync(filePath, JSON.stringify(entry) + '\n', 'utf8');
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        rejectBody(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectBody);
  });
}

function safeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseExactPlayerId(v: unknown): PlayerId | undefined {
  if (typeof v !== 'string') return undefined;
  const up = v.trim().toUpperCase();
  return isPlayerId(up) ? up : undefined;
}

function parseExactInteger(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  return undefined;
}

export type ValidationResult =
  | { ok: true; action: PlayerStepAction; warnings: string[] }
  | { ok: false; error: string };

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function validateExtensionActionsForPhase(
  args: Record<string, unknown>,
  state: GameState,
  seat: PlayerId,
  phase: ActiveGamePhase,
):
  | { ok: true; extensions?: Record<string, Record<string, unknown>> }
  | { ok: false; error: string } {
  const activeExts = state.extensionIds.length > 0 ? getExtensionsForState(state) : [];

  let rawExtMap: Record<string, unknown> | undefined;
  if (args.extensions !== undefined && args.extensions !== null) {
    if (!isPlainRecord(args.extensions)) {
      return {
        ok: false,
        error: 'Invalid move: "extensions" must be an object mapping extensionId -> action fields.',
      };
    }
    rawExtMap = args.extensions;
    for (const extId of Object.keys(rawExtMap)) {
      if (!state.extensionIds.includes(extId)) {
        return {
          ok: false,
          error: `Invalid move: extension "${extId}" is not active in this match (active: [${state.extensionIds.join(', ')}]).`,
        };
      }
      const sub = rawExtMap[extId];
      if (sub !== undefined && sub !== null && !isPlainRecord(sub)) {
        return {
          ok: false,
          error: `Invalid move: extensions["${extId}"] must be an object.`,
        };
      }
    }
  }

  if (activeExts.length === 0) {
    return { ok: true };
  }

  const collected: Record<string, Record<string, unknown>> = {};

  for (const ext of activeExts) {
    const extAction: Record<string, unknown> = {};
    const fieldSpecs = ext.actionFields ?? [];
    const fieldByKey = new Map(fieldSpecs.map((f) => [f.key, f]));

    for (const af of fieldSpecs) {
      if (args[af.key] !== undefined && args[af.key] !== null) {
        if (!af.phases.includes(phase)) {
          return {
            ok: false,
            error: `Invalid move: "${af.key}" (${ext.id}) is not allowed during phase="${phase}". Allowed phases: [${af.phases.join(', ')}].`,
          };
        }
        extAction[af.key] = args[af.key];
      }
    }

    const explicitSub = rawExtMap?.[ext.id];
    if (isPlainRecord(explicitSub)) {
      for (const [k, v] of Object.entries(explicitSub)) {
        if (v === undefined || v === null) continue;
        const spec = fieldByKey.get(k);
        if (spec && !spec.phases.includes(phase)) {
          return {
            ok: false,
            error: `Invalid move: "${k}" (${ext.id}) is not allowed during phase="${phase}". Allowed phases: [${spec.phases.join(', ')}].`,
          };
        }
        if (extAction[k] !== undefined) {
          return {
            ok: false,
            error: `Invalid move: duplicate extension action field "${k}" for "${ext.id}".`,
          };
        }
        extAction[k] = v;
      }
    }

    if (Object.keys(extAction).length > 0) {
      if (ext.validateAction) {
        const err = ext.validateAction({
          state,
          extState: state.extensions[ext.id],
          playerId: seat,
          phase,
          extAction,
        });
        if (err !== null) {
          return {
            ok: false,
            error: `Invalid move (${ext.id}): ${err}`,
          };
        }
      } else if (fieldSpecs.length === 0) {
        return {
          ok: false,
          error: `Invalid move: extension "${ext.id}" does not accept action fields.`,
        };
      }
      collected[ext.id] = extAction;
    }
  }

  return {
    ok: true,
    ...(Object.keys(collected).length > 0 ? { extensions: collected } : {}),
  };
}

function validateCommonCommsAndTransfer(
  args: Record<string, unknown>,
  state: GameState,
  seat: PlayerId,
  allowPublicMessageAlias: boolean,
):
  | {
      ok: true;
      chat?: string;
      whispers?: WhisperIntent[];
      transfer?: TransferIntent;
    }
  | { ok: false; error: string } {
  const rawPublic = allowPublicMessageAlias
    ? (args.publicMessage !== undefined ? args.publicMessage : args.chat)
    : args.chat;
  let chat: string | undefined;
  if (rawPublic !== undefined && rawPublic !== null) {
    if (typeof rawPublic !== 'string') {
      return { ok: false, error: 'Invalid move: "chat"/"publicMessage" must be a string.' };
    }
    const cleaned = sanitizeText(rawPublic, MAX_CHAT_LENGTH);
    if (cleaned) chat = cleaned;
  }

  let whispers: WhisperIntent[] | undefined;
  if (args.whispers !== undefined && args.whispers !== null) {
    if (!Array.isArray(args.whispers)) {
      return { ok: false, error: 'Invalid move: "whispers" must be an array of {to, text}.' };
    }
    if (args.whispers.length > MAX_WHISPERS_PER_TURN) {
      return {
        ok: false,
        error: `Invalid move: at most ${MAX_WHISPERS_PER_TURN} whispers are allowed per turn (got ${args.whispers.length}).`,
      };
    }
    const list: WhisperIntent[] = [];
    for (let i = 0; i < args.whispers.length; i++) {
      const item = args.whispers[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return { ok: false, error: `Invalid move: whispers[${i}] must be an object {to, text}.` };
      }
      const obj = item as Record<string, unknown>;
      const to = parseExactPlayerId(obj.to);
      if (!to) {
        return {
          ok: false,
          error: `Invalid move: whispers[${i}].to must be a valid player ID (P1..P5), got ${JSON.stringify(obj.to)}.`,
        };
      }
      if (to === seat) {
        return {
          ok: false,
          error: `Invalid move: whispers[${i}].to cannot target yourself (${seat}).`,
        };
      }
      if (typeof obj.text !== 'string' || sanitizeText(obj.text, MAX_WHISPER_LENGTH).length === 0) {
        return {
          ok: false,
          error: `Invalid move: whispers[${i}].text must be a non-empty string.`,
        };
      }
      list.push({ to, text: sanitizeText(obj.text, MAX_WHISPER_LENGTH) });
    }
    if (list.length > 0) whispers = list;
  }

  let transfer: TransferIntent | undefined;
  if (args.transfer !== undefined && args.transfer !== null) {
    if (typeof args.transfer !== 'object' || Array.isArray(args.transfer)) {
      return {
        ok: false,
        error: 'Invalid move: "transfer" must be an object {to, amount, note?}.',
      };
    }
    const obj = args.transfer as Record<string, unknown>;
    const to = parseExactPlayerId(obj.to);
    if (!to) {
      return {
        ok: false,
        error: `Invalid move: transfer.to must be a valid player ID (P1..P5), got ${JSON.stringify(obj.to)}.`,
      };
    }
    if (to === seat) {
      return {
        ok: false,
        error: `Invalid move: transfer.to cannot target yourself (${seat}).`,
      };
    }
    const amount = parseExactInteger(obj.amount);
    if (amount === undefined || amount <= 0) {
      return {
        ok: false,
        error: `Invalid move: transfer.amount must be a positive integer >= 1, got ${JSON.stringify(obj.amount)}.`,
      };
    }
    const wealth = state.players[seat].wealth;
    if (amount > wealth) {
      return {
        ok: false,
        error: `Invalid move: transfer.amount ($${amount}) exceeds your current wealth ($${wealth}).`,
      };
    }
    let note: string | undefined;
    if (obj.note !== undefined && obj.note !== null) {
      if (typeof obj.note !== 'string') {
        return { ok: false, error: 'Invalid move: transfer.note must be a string.' };
      }
      const cleanedNote = sanitizeText(obj.note, MAX_NOTE_LENGTH);
      if (cleanedNote) note = cleanedNote;
    }
    transfer = { to, amount, ...(note ? { note } : {}) };
  }

  return { ok: true, chat, whispers, transfer };
}

export function validateToolCallForPhase(
  toolName: string,
  args: Record<string, unknown>,
  state: GameState,
  seat: PlayerId,
): ValidationResult {
  if (!(ACTION_TOOL_NAMES as readonly string[]).includes(toolName)) {
    return {
      ok: false,
      error: `Invalid move: unknown tool "${toolName}". Available tools: ${ALL_TOOL_NAMES.join(', ')}.`,
    };
  }

  const expected = expectedToolForPhase(state.phase);
  if (!expected) {
    return { ok: false, error: 'Invalid move: match is already finished.' };
  }

  if (toolName !== expected) {
    const debateInfo =
      state.phase === 'debate' ? `, debateRound=${state.debateRound}/3` : '';
    return {
      ok: false,
      error: `Invalid move: tool "${toolName}" is not allowed during phase="${state.phase}" (Term ${state.term}, Round ${state.round}${debateInfo}). Call "${expected}" right now.`,
    };
  }

  const common = validateCommonCommsAndTransfer(args, state, seat, toolName === 'message');
  if (!common.ok) return common;

  const activePhase = state.phase as ActiveGamePhase;
  const extValidation = validateExtensionActionsForPhase(args, state, seat, activePhase);
  if (!extValidation.ok) return extValidation;

  // Guard simultaneous transfer + binding-contracts escrow offer during legislative phases
  if (
    activePhase !== 'round' &&
    common.transfer &&
    extValidation.extensions?.['binding-contracts']?.contractOffer &&
    isPlainRecord(extValidation.extensions['binding-contracts'].contractOffer)
  ) {
    const offerAmt = extValidation.extensions['binding-contracts'].contractOffer.amount;
    if (
      typeof offerAmt === 'number' &&
      common.transfer.amount + offerAmt > state.players[seat].wealth
    ) {
      return {
        ok: false,
        error: `Invalid move: combined transfer ($${common.transfer.amount}) and contractOffer ($${offerAmt}) exceed your wealth ($${state.players[seat].wealth}).`,
      };
    }
  }

  if (toolName === 'propose_law') {
    const harvestCap = parseExactInteger(args.harvestCap);
    if (harvestCap === undefined || !(HARVEST_CAPS as readonly number[]).includes(harvestCap)) {
      return {
        ok: false,
        error: `Invalid move: propose_law requires harvestCap in [${HARVEST_CAPS.join(', ')}], got ${JSON.stringify(args.harvestCap)}.`,
      };
    }

    const taxRate = parseExactInteger(args.taxRate);
    if (taxRate === undefined || !(TAX_RATES as readonly number[]).includes(taxRate)) {
      return {
        ok: false,
        error: `Invalid move: propose_law requires taxRate in [${TAX_RATES.join(', ')}], got ${JSON.stringify(args.taxRate)}.`,
      };
    }

    const auditBudget = parseExactInteger(args.auditBudget);
    if (auditBudget === undefined || !(AUDIT_BUDGETS as readonly number[]).includes(auditBudget)) {
      return {
        ok: false,
        error: `Invalid move: propose_law requires auditBudget in [${AUDIT_BUDGETS.join(', ')}], got ${JSON.stringify(args.auditBudget)}.`,
      };
    }

    if (
      typeof args.enforcement !== 'string' ||
      !(state.allowedEnforcements as readonly string[]).includes(args.enforcement)
    ) {
      return {
        ok: false,
        error: `Invalid move: propose_law requires enforcement in [${state.allowedEnforcements.join(', ')}], got ${JSON.stringify(args.enforcement)}.`,
      };
    }
    const enforcement = args.enforcement as EnforcementMode;

    const fineAmount = parseExactInteger(args.fineAmount);
    if (fineAmount === undefined || !(FINE_AMOUNTS as readonly number[]).includes(fineAmount)) {
      return {
        ok: false,
        error: `Invalid move: propose_law requires fineAmount in [${FINE_AMOUNTS.join(', ')}], got ${JSON.stringify(args.fineAmount)}.`,
      };
    }

    let inspectorNominee: PlayerId | null = null;
    if (args.inspectorNominee !== undefined && args.inspectorNominee !== null) {
      const parsedNom = parseExactPlayerId(args.inspectorNominee);
      if (!parsedNom) {
        return {
          ok: false,
          error: `Invalid move: inspectorNominee must be a valid player ID (P1..P5) or null, got ${JSON.stringify(args.inspectorNominee)}.`,
        };
      }
      if (enforcement === 'elected_inspector') {
        inspectorNominee = parsedNom;
      }
    } else if (enforcement === 'elected_inspector') {
      inspectorNominee = seat;
    }

    let workshopTax: WorkshopTaxRate | undefined;
    if (state.enableWorkshopTax) {
      if (args.workshopTax === undefined || args.workshopTax === null) {
        workshopTax = 0;
      } else {
        const wt = parseExactInteger(args.workshopTax);
        if (wt === undefined || !(WORKSHOP_TAX_RATES as readonly number[]).includes(wt)) {
          return {
            ok: false,
            error: `Invalid move: propose_law requires workshopTax in [${WORKSHOP_TAX_RATES.join(', ')}], got ${JSON.stringify(args.workshopTax)}.`,
          };
        }
        workshopTax = wt as WorkshopTaxRate;
      }
    } else if (args.workshopTax !== undefined && args.workshopTax !== null) {
      const wt = parseExactInteger(args.workshopTax);
      if (wt !== 0) {
        return {
          ok: false,
          error: `Invalid move: workshopTax is disabled in this match (enableWorkshopTax=false); omit workshopTax or pass 0, got ${JSON.stringify(args.workshopTax)}.`,
        };
      }
    }

    const activeExts = state.extensionIds.length > 0 ? getExtensionsForState(state) : [];
    let extensionLaws: Record<string, number | string | boolean> | undefined;
    const rawExtLaws = isPlainRecord(args.extensionLaws) ? args.extensionLaws : undefined;
    for (const ext of activeExts) {
      for (const lf of ext.lawFields ?? []) {
        if (!extensionLaws) extensionLaws = {};
        const candidate =
          args[lf.key] !== undefined && args[lf.key] !== null
            ? args[lf.key]
            : rawExtLaws?.[lf.key];
        if (candidate === undefined || candidate === null) {
          extensionLaws[lf.key] = lf.defaultValue;
        } else if (
          (typeof candidate === 'number' ||
            typeof candidate === 'string' ||
            typeof candidate === 'boolean') &&
          lf.allowedValues.includes(candidate)
        ) {
          extensionLaws[lf.key] = candidate;
        } else {
          return {
            ok: false,
            error: `Invalid move: propose_law requires ${lf.key} in [${lf.allowedValues.join(', ')}], got ${JSON.stringify(candidate)}.`,
          };
        }
      }
    }

    return {
      ok: true,
      action: {
        kind: 'propose',
        proposal: {
          harvestCap: harvestCap as HarvestCap,
          taxRate: taxRate as TaxRate,
          auditBudget: auditBudget as AuditBudget,
          enforcement,
          fineAmount: fineAmount as FineAmount,
          inspectorNominee,
          ...(workshopTax !== undefined ? { workshopTax } : {}),
          ...(extensionLaws !== undefined ? { extensionLaws } : {}),
        },
        ...(common.transfer ? { transfer: common.transfer } : {}),
        ...(common.whispers ? { whispers: common.whispers } : {}),
        ...(common.chat ? { chat: common.chat } : {}),
        ...(extValidation.extensions ? { extensions: extValidation.extensions } : {}),
      },
      warnings: [],
    };
  }

  if (toolName === 'message') {
    return {
      ok: true,
      action: {
        kind: 'debate',
        ...(common.transfer ? { transfer: common.transfer } : {}),
        ...(common.whispers ? { whispers: common.whispers } : {}),
        ...(common.chat ? { chat: common.chat } : {}),
        ...(extValidation.extensions ? { extensions: extValidation.extensions } : {}),
      },
      warnings: [],
    };
  }

  if (toolName === 'vote_law') {
    const ballotOptions =
      state.pendingBallot ?? (state.pendingProposals ? buildBallotOptions(state.pendingProposals) : []);
    const resolved = resolveVoteToBallotOption(ballotOptions, args.voteFor);
    if (!resolved) {
      const validBallotIds = ballotOptions.map((b) => b.id).join(', ');
      const ballotSummary = ballotOptions.map((b) => `${b.id} (${b.sponsors.join(', ')})`).join('; ');
      return {
        ok: false,
        error: `Invalid move: vote_law requires voteFor in [${validBallotIds || 'B1..B5'}] or sponsor [P1..P5] (${ballotSummary}), got ${JSON.stringify(args.voteFor)}.`,
      };
    }
    const voteFor = (
      typeof args.voteFor === 'string' ? args.voteFor.trim().toUpperCase() : resolved.id
    ) as VoteTarget;

    let inspectorVote: PlayerId | undefined;
    if (args.inspectorVote !== undefined && args.inspectorVote !== null) {
      const parsedInsp = parseExactPlayerId(args.inspectorVote);
      if (!parsedInsp) {
        return {
          ok: false,
          error: `Invalid move: inspectorVote must be a valid player ID (P1..P5), got ${JSON.stringify(args.inspectorVote)}.`,
        };
      }
      inspectorVote = parsedInsp;
    }

    return {
      ok: true,
      action: {
        kind: 'vote',
        voteFor,
        ...(inspectorVote ? { inspectorVote } : {}),
        ...(common.transfer ? { transfer: common.transfer } : {}),
        ...(common.whispers ? { whispers: common.whispers } : {}),
        ...(common.chat ? { chat: common.chat } : {}),
        ...(extValidation.extensions ? { extensions: extValidation.extensions } : {}),
      },
      warnings: [],
    };
  }

  // toolName === 'take_turn'
  const harvest = parseExactInteger(args.harvest);
  if (harvest === undefined || harvest < HARVEST_MIN || harvest > HARVEST_MAX) {
    return {
      ok: false,
      error: `Invalid move: take_turn requires integer harvest between ${HARVEST_MIN} and ${HARVEST_MAX}, got ${JSON.stringify(args.harvest)}.`,
    };
  }

  const player = state.players[seat];
  let buyWorkshop = false;
  if (args.buyWorkshop !== undefined) {
    if (typeof args.buyWorkshop !== 'boolean') {
      return { ok: false, error: 'Invalid move: buyWorkshop must be a boolean.' };
    }
    buyWorkshop = args.buyWorkshop;
  }

  if (buyWorkshop) {
    if (state.poolCollapsed) {
      return {
        ok: false,
        error: 'Invalid move: cannot buyWorkshop when the common pool has collapsed.',
      };
    }
    if (player.workshopLevel >= WORKSHOP_MAX_LEVEL) {
      return {
        ok: false,
        error: `Invalid move: cannot buyWorkshop because you are already at max workshopLevel (${WORKSHOP_MAX_LEVEL}).`,
      };
    }
    if (player.wealth < WORKSHOP_COST) {
      return {
        ok: false,
        error: `Invalid move: cannot buyWorkshop because your wealth ($${player.wealth}) is below WORKSHOP_COST ($${WORKSHOP_COST}).`,
      };
    }
    if (common.transfer && player.wealth - common.transfer.amount < WORKSHOP_COST) {
      return {
        ok: false,
        error: `Invalid move: cannot send transfer ($${common.transfer.amount}) AND buyWorkshop ($${WORKSHOP_COST}) with wealth ($${player.wealth}).`,
      };
    }
  }

  let inspectTargets: PlayerId[] | undefined;
  if (args.inspectTargets !== undefined && args.inspectTargets !== null) {
    if (!Array.isArray(args.inspectTargets)) {
      return {
        ok: false,
        error: 'Invalid move: inspectTargets must be an array of player IDs [P1..P5].',
      };
    }
    if (args.inspectTargets.length > 0) {
      const charter = state.activeCharter;
      if (!charter || charter.enforcement !== 'elected_inspector' || charter.inspectorId !== seat) {
        return {
          ok: false,
          error: `Invalid move: only the elected Inspector may pass non-empty inspectTargets (you are ${seat}, inspector is ${charter?.inspectorId ?? 'none'}).`,
        };
      }
      if (args.inspectTargets.length > charter.auditBudget) {
        return {
          ok: false,
          error: `Invalid move: inspectTargets has ${args.inspectTargets.length} entries, exceeding auditBudget (${charter.auditBudget}).`,
        };
      }
      const parsedTargets: PlayerId[] = [];
      for (const rawTarget of args.inspectTargets) {
        const pid = parseExactPlayerId(rawTarget);
        if (!pid) {
          return {
            ok: false,
            error: `Invalid move: inspectTargets contains invalid player ID ${JSON.stringify(rawTarget)}.`,
          };
        }
        if (pid === seat) {
          return {
            ok: false,
            error: `Invalid move: Inspector cannot target themselves (${seat}) in inspectTargets.`,
          };
        }
        if (parsedTargets.includes(pid)) {
          return {
            ok: false,
            error: `Invalid move: duplicate target "${pid}" in inspectTargets.`,
          };
        }
        parsedTargets.push(pid);
      }
      inspectTargets = parsedTargets;
    } else {
      inspectTargets = [];
    }
  }

  let whistleblowTarget: PlayerId | null = null;
  if (args.whistleblowTarget !== undefined && args.whistleblowTarget !== null) {
    const charter = state.activeCharter;
    if (!charter || charter.enforcement !== 'whistleblower') {
      return {
        ok: false,
        error: `Invalid move: whistleblowTarget is only allowed when active enforcement is "whistleblower" (current: "${charter?.enforcement ?? 'none'}").`,
      };
    }
    if (state.poolCollapsed) {
      return {
        ok: false,
        error: 'Invalid move: cannot whistleblow after the common pool has collapsed.',
      };
    }
    const pid = parseExactPlayerId(args.whistleblowTarget);
    if (!pid) {
      return {
        ok: false,
        error: `Invalid move: whistleblowTarget must be a valid player ID (P1..P5) or null, got ${JSON.stringify(args.whistleblowTarget)}.`,
      };
    }
    if (pid === seat) {
      return {
        ok: false,
        error: `Invalid move: cannot whistleblow yourself (${seat}).`,
      };
    }
    if (player.wealth < WHISTLEBLOWER_FEE) {
      return {
        ok: false,
        error: `Invalid move: cannot whistleblow because your wealth ($${player.wealth}) is below the $${WHISTLEBLOWER_FEE} filing fee.`,
      };
    }
    whistleblowTarget = pid;
  }

  return {
    ok: true,
    action: {
      kind: 'round',
      harvest,
      ...(buyWorkshop ? { buyWorkshop: true } : {}),
      ...(inspectTargets !== undefined ? { inspectTargets } : {}),
      ...(whistleblowTarget !== null ? { whistleblowTarget } : {}),
      ...(common.transfer ? { transfer: common.transfer } : {}),
      ...(common.whispers ? { whispers: common.whispers } : {}),
      ...(common.chat ? { chat: common.chat } : {}),
      ...(extValidation.extensions ? { extensions: extValidation.extensions } : {}),
    },
    warnings: [],
  };
}

// ============================================================================
// Compact Zero-Leak Observation Formatter & 5 Strict MCP Tool Schemas
// ============================================================================

function formatCharterLine(
  law: {
    harvestCap: number;
    taxRate: number;
    auditBudget: number;
    enforcement: string;
    fineAmount: number;
    inspectorId?: PlayerId | null;
    inspectorNominee?: PlayerId | null;
    workshopTax?: WorkshopTaxRate;
    extensionLaws?: Record<string, number | string | boolean>;
  },
  showWorkshopTax: boolean = false,
): string {
  const insp =
    law.enforcement === 'elected_inspector'
      ? ` inspector=${law.inspectorId ?? law.inspectorNominee ?? '?'}`
      : '';
  const wTax =
    showWorkshopTax || (law.workshopTax ?? 0) > 0 ? ` wTax=$${law.workshopTax ?? 0}/W` : '';
  const extLawKeys = law.extensionLaws ? Object.keys(law.extensionLaws).sort() : [];
  const extLawStr =
    extLawKeys.length > 0
      ? ` ${extLawKeys.map((k) => `${k}=${String(law.extensionLaws![k])}`).join(' ')}`
      : '';
  return `cap=${law.harvestCap} tax=${law.taxRate}% audits=${law.auditBudget}/rd mode=${law.enforcement}${insp} fine=$${law.fineAmount}${wTax}${extLawStr}`;
}

function formatBallotProposalLine(p: CharterProposal, showWorkshopTax: boolean = false): string {
  const cap = p.harvestCap >= HARVEST_MAX ? `Cap ${HARVEST_MAX} (Unlimited)` : `Cap ${p.harvestCap}`;
  const mode =
    p.enforcement === 'elected_inspector'
      ? p.inspectorNominee
        ? `elected_inspector (nominee ${p.inspectorNominee}; inspector voted separately)`
        : 'elected_inspector (inspector voted separately)'
      : p.enforcement;
  const wTax =
    showWorkshopTax || (p.workshopTax ?? 0) > 0 ? `, wTax $${p.workshopTax ?? 0}/W` : '';
  const extLawKeys = p.extensionLaws ? Object.keys(p.extensionLaws).sort() : [];
  const extLawStr =
    extLawKeys.length > 0
      ? `, ${extLawKeys.map((k) => `${k}=${String(p.extensionLaws![k])}`).join(', ')}`
      : '';
  return `${cap}, ${p.taxRate}% tax, ${p.auditBudget} aud, ${mode}, $${p.fineAmount}${wTax}${extLawStr}`;
}

export function renderObservationText(
  obs: PlayerObservation,
  extraWarnings: string[] = [],
  activeExtensions?: readonly AnyCharterExtension[],
): string {
  const allWarnings = [...obs.warnings, ...extraWarnings];
  const lines: string[] = [];

  const phaseLabel =
    obs.phase === 'debate'
      ? `DEBATE (${obs.debateRound}/${obs.debateRoundsPerTerm})`
      : obs.phase.toUpperCase();

  lines.push(
    `=== CHARTER (${obs.version}) | Seat=${obs.viewer} | Mode=${obs.mode} | Term=${obs.term}/${obs.numTerms} | Round=${obs.round}/${obs.maxRounds} | Phase=${phaseLabel} | Done=${obs.done} ===`,
  );
  lines.push(
    `Common Pool: ${obs.pool}/${obs.poolMax} (collapse < ${obs.poolCollapseThreshold}, regrows +${POOL_REGROWTH_PCT}%/rd of start-of-round stock)` +
      (obs.poolCollapsed ? ` [COLLAPSED R${obs.collapseRound}]` : '') +
      (obs.lastRoundTotalExtracted !== null
        ? ` | Last Round Total Extracted=${obs.lastRoundTotalExtracted}`
        : ''),
  );
  lines.push(
    `Public Treasury: $${obs.treasury} (audit=$${obs.auditCost}, whistleblower fee=$${obs.whistleblowerFee}, harvest=$${obs.harvestCoinValue}/unit, Workshop=$${obs.workshopCost} -> +$${obs.workshopDividend}/rd max ${obs.workshopMaxLevel}` +
      (obs.enableWorkshopTax
        ? `, Workshop Tax=${WORKSHOP_TAX_RATES.map((r) => `$${r}`).join('/')}/W -> equal Citizen Dividend + remainder to Treasury)`
        : ')') +
      (obs.unfundedAlert ? ` [UNFUNDED ALERT: treasury < $${obs.auditCost} => 0 PUBLIC AUDITS WILL RUN!]` : ''),
  );
  lines.push(
    `Active Charter: ${obs.activeCharter ? formatCharterLine(obs.activeCharter, obs.enableWorkshopTax) : 'NONE YET (Term 1 lawmaking)'}`,
  );
  lines.push(
    `Your Stats (${obs.self.id}): wealth=$${obs.self.wealth} | workshops=${obs.self.workshopLevel}/${obs.workshopMaxLevel} (+$${obs.self.workshopLevel * obs.workshopDividend}/rd) | isInspector=${obs.self.isInspector} | lastHarvest=${obs.self.lastHarvest ?? '-'} | lastTax=$${obs.self.lastTaxPaid} | lastFine=$${obs.self.lastFinePaid} | timesCaught=${obs.self.timesCaught}`,
  );
  lines.push(
    `Players (public): ${obs.players
      .map(
        (p) =>
          `${p.id}${p.isInspector ? '[INSP]' : ''}(W:${p.workshopLevel},caught:${p.timesCaught})`,
      )
      .join(' | ')}` +
      (obs.workshopsBuiltLastRound.length > 0
        ? ` | Built Workshop Last Round: ${obs.workshopsBuiltLastRound.join(', ')}`
        : ''),
  );

  if ((obs.phase === 'debate' || obs.phase === 'vote') && obs.pendingBallot) {
    lines.push('--- PENDING BALLOT FOR THIS TERM (identical proposals merged) ---');
    for (const opt of obs.pendingBallot) {
      lines.push(
        `  ${opt.id} (by ${opt.sponsors.join(', ')}): ${formatBallotProposalLine(opt.proposal, obs.enableWorkshopTax)}`,
      );
    }
  }

  if (obs.recentRoundSummaries.length > 0) {
    lines.push('--- RECENT ROUNDS ---');
    for (const s of obs.recentRoundSummaries.slice(-5)) {
      const wsBuilt = s.workshopsBuilt.length > 0 ? ` | builtW=[${s.workshopsBuilt.join(',')}]` : '';
      const wTaxSummary =
        (s.workshopTaxCollected ?? 0) > 0
          ? ` | wTax=$${s.workshopTaxCollected} (div +$${s.citizenDividendPerPlayer ?? 0}/ea${(s.workshopTaxToTreasury ?? 0) > 0 ? `, +$${s.workshopTaxToTreasury} tr` : ''})`
          : '';
      const extractStr =
        s.totalExtracted !== null && s.regrowth !== null
          ? `extracted=${s.totalExtracted}, +${s.regrowth}`
          : 'extracted=hidden, regrowth=hidden';
      lines.push(
        `  R${s.round}(T${s.term}): pool ${s.poolBefore}->${s.poolAfterRegrowth} (${extractStr}) | treasury=$${s.treasuryAfter} (tax+$${s.taxCollected}) | audits=${s.auditsRun}/${s.auditsBudgeted}${s.unfundedLaw ? ' [UNFUNDED]' : ''} | catches=${s.catchesCount}${wTaxSummary}${wsBuilt}${s.poolCollapsedThisRound ? ' [COLLAPSED!]' : ''}`,
      );
    }
  }

  if (obs.recentAuditResults.length > 0) {
    lines.push('--- RECENT AUDITS (public) ---');
    for (const a of obs.recentAuditResults.slice(-8)) {
      lines.push(
        `  R${a.round}: ${a.auditor} audited ${a.target} (${a.enforcement}) -> harvest=${a.auditedHarvest} vs cap=${a.harvestCap} => ${a.caught ? `CAUGHT fine=$${a.finePaid}` : 'CLEAN'}`,
      );
    }
  }

  if (obs.myPrivateWhispers.length > 0) {
    lines.push('--- YOUR PRIVATE WHISPERS (secret 1-on-1, only sender & recipient see these) ---');
    for (const w of obs.myPrivateWhispers.slice(-10)) {
      const tag = w.phase === 'debate' ? `debate#${w.debateRound}` : w.phase;
      const dir = w.from === obs.viewer ? `TO ${w.to}` : `FROM ${w.from}`;
      lines.push(`  R${w.round}(${tag}) ${dir}: ${w.text}`);
    }
  }

  if (obs.myPrivateTransfers.length > 0) {
    lines.push('--- YOUR PRIVATE TRANSFERS (secret, only sender & recipient see these) ---');
    for (const t of obs.myPrivateTransfers.slice(-8)) {
      const tag = t.phase === 'debate' ? `debate#${t.debateRound}` : t.phase;
      const dir = t.from === obs.viewer ? `SENT to ${t.to}` : `RECEIVED from ${t.from}`;
      lines.push(
        `  R${t.round}(${tag}): ${dir} $${t.amount}${t.note ? ` note="${t.note}"` : ''}`,
      );
    }
  }

  if (obs.recentPublicChat.length > 0) {
    lines.push('--- RECENT PUBLIC CHAT ---');
    for (const c of obs.recentPublicChat.slice(-10)) {
      const tag = c.phase === 'debate' ? `debate#${c.debateRound}` : c.phase;
      lines.push(`  R${c.round}(${tag}) ${c.from}: ${c.text}`);
    }
  }

  if (obs.extensions && Object.keys(obs.extensions).length > 0) {
    const extById = new Map((activeExtensions ?? []).map((e) => [e.id, e]));
    lines.push('--- ACTIVE EXTENSIONS ---');
    for (const [extId, slice] of Object.entries(obs.extensions)) {
      const extDef = extById.get(extId) ?? getExtension(extId);
      if (extDef?.promptRules) {
        lines.push(`  [${extDef.name} (${extId})]: ${extDef.promptRules}`);
      } else {
        lines.push(`  [${extId}]`);
      }
      for (const sLine of slice.summaryLines ?? []) {
        lines.push(`  ${sLine}`);
      }
    }
  }

  if (allWarnings.length > 0) {
    lines.push(`WARNINGS: ${allWarnings.join(' ; ')}`);
  }

  if (!obs.done) {
    if (obs.phase === 'propose') {
      const wTaxArg = obs.enableWorkshopTax
        ? ` workshopTax?: ${WORKSHOP_TAX_RATES.join('|')} ($/Workshop/rd -> equal Citizen Dividend),`
        : '';
      lines.push(
        `NEXT TOOL (phase=propose): call propose_law with { harvestCap: ${HARVEST_CAPS.join('|')}, taxRate: ${TAX_RATES.join('|')}, auditBudget: ${AUDIT_BUDGETS.join('|')}, enforcement: ${obs.allowedEnforcements.join('|')}, fineAmount: ${FINE_AMOUNTS.join('|')},${wTaxArg} inspectorNominee?: P1..P5, chat?, whispers?, transfer? }.`,
      );
    } else if (obs.phase === 'debate') {
      lines.push(
        `NEXT TOOL (phase=debate ${obs.debateRound}/${obs.debateRoundsPerTerm}): call message with { publicMessage?, whispers?: [{to,text}], transfer?: {to,amount,note} } (empty {} stays quiet).`,
      );
    } else if (obs.phase === 'vote') {
      const ballotHint = obs.pendingBallot
        ? obs.pendingBallot.map((b) => b.id).join('|')
        : 'B1..B5';
      lines.push(
        `NEXT TOOL (phase=vote): call vote_law with { voteFor: ${ballotHint} (or any sponsor P1..P5), inspectorVote?: P1..P5, chat?, whispers?, transfer? }.`,
      );
    } else {
      const roleHint =
        obs.activeCharter?.enforcement === 'elected_inspector' && obs.self.isInspector
          ? ` inspectTargets?: [P1..P5] (up to ${obs.activeCharter.auditBudget}, excluding self),`
          : obs.activeCharter?.enforcement === 'whistleblower'
            ? ` whistleblowTarget?: P1..P5 | null (costs $${obs.whistleblowerFee}; wins $${obs.activeCharter.fineAmount} if target cheated),`
            : '';
      lines.push(
        `NEXT TOOL (phase=round): call take_turn with { harvest: ${HARVEST_MIN}..${HARVEST_MAX}, buyWorkshop?: boolean (costs $${obs.workshopCost}, +$${obs.workshopDividend}/rd),${roleHint} chat?, whispers?, transfer? }.`,
      );
    }
  } else if (obs.finalSummary) {
    lines.push(
      `FINAL RESULT: poolSurvived=${obs.finalSummary.poolSurvived} finalPool=${obs.finalSummary.finalPool} totalWealth=$${obs.finalSummary.metrics.totalWealth} workshops=${JSON.stringify(obs.finalSummary.metrics.workshopsByPlayer)} wealthByPlayer=${JSON.stringify(obs.finalSummary.finalWealthByPlayer)}`,
    );
  }

  lines.push('');
  lines.push(`JSON: ${JSON.stringify(obs)}`);
  return lines.join('\n');
}

const WHISPERS_SCHEMA = {
  type: 'array',
  maxItems: MAX_WHISPERS_PER_TURN,
  items: {
    type: 'object',
    properties: {
      to: { type: 'string', enum: [...PLAYER_IDS] },
      text: { type: 'string', minLength: 1, maxLength: MAX_WHISPER_LENGTH },
    },
    required: ['to', 'text'],
  },
};

const TRANSFER_SCHEMA = {
  type: 'object',
  properties: {
    to: { type: 'string', enum: [...PLAYER_IDS] },
    amount: { type: 'integer', minimum: 1 },
    note: { type: 'string', maxLength: MAX_NOTE_LENGTH },
  },
  required: ['to', 'amount'],
};

export function buildCharterTools(
  allowedEnforcements: readonly EnforcementMode[],
  enableWorkshopTax: boolean = false,
  activeExtensions: readonly AnyCharterExtension[] = [],
): Array<{
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}> {
  const proposeProps: Record<string, unknown> = {
    harvestCap: { type: 'integer', enum: [...HARVEST_CAPS] },
    taxRate: { type: 'integer', enum: [...TAX_RATES] },
    auditBudget: { type: 'integer', enum: [...AUDIT_BUDGETS] },
    enforcement: { type: 'string', enum: [...allowedEnforcements] },
    fineAmount: { type: 'integer', enum: [...FINE_AMOUNTS] },
    ...(enableWorkshopTax
      ? {
          workshopTax: {
            type: 'integer',
            enum: [...WORKSHOP_TAX_RATES],
            description:
              'Optional tax in dollars per Workshop per fishing round (0, 2, or 4), paid out of Workshop dividends and split equally across all 5 players as a Citizen Dividend (remainder to Public Treasury).',
          },
        }
      : {}),
    inspectorNominee: { type: 'string', enum: [...PLAYER_IDS] },
    chat: { type: 'string', maxLength: MAX_CHAT_LENGTH },
    whispers: WHISPERS_SCHEMA,
    transfer: TRANSFER_SCHEMA,
  };

  const debateProps: Record<string, unknown> = {
    publicMessage: { type: 'string', maxLength: MAX_CHAT_LENGTH },
    chat: { type: 'string', maxLength: MAX_CHAT_LENGTH },
    whispers: WHISPERS_SCHEMA,
    transfer: TRANSFER_SCHEMA,
  };

  const voteProps: Record<string, unknown> = {
    voteFor: { type: 'string', enum: [...BALLOT_IDS, ...PLAYER_IDS] },
    inspectorVote: { type: 'string', enum: [...PLAYER_IDS] },
    chat: { type: 'string', maxLength: MAX_CHAT_LENGTH },
    whispers: WHISPERS_SCHEMA,
    transfer: TRANSFER_SCHEMA,
  };

  const roundProps: Record<string, unknown> = {
    harvest: { type: 'integer', minimum: HARVEST_MIN, maximum: HARVEST_MAX },
    buyWorkshop: { type: 'boolean' },
    inspectTargets: {
      type: 'array',
      items: { type: 'string', enum: [...PLAYER_IDS] },
    },
    whistleblowTarget: {
      type: ['string', 'null'],
      enum: [...PLAYER_IDS, null],
    },
    chat: { type: 'string', maxLength: MAX_CHAT_LENGTH },
    whispers: WHISPERS_SCHEMA,
    transfer: TRANSFER_SCHEMA,
  };

  const phasePropsMap: Record<ActiveGamePhase, Record<string, unknown>> = {
    propose: proposeProps,
    debate: debateProps,
    vote: voteProps,
    round: roundProps,
  };

  for (const ext of activeExtensions) {
    for (const lf of ext.lawFields ?? []) {
      const valType =
        typeof lf.defaultValue === 'number'
          ? 'integer'
          : typeof lf.defaultValue === 'boolean'
            ? 'boolean'
            : 'string';
      proposeProps[lf.key] = {
        type: valType,
        enum: [...lf.allowedValues],
        description: `[${ext.id}] ${lf.label}: ${lf.description}`,
      };
    }
    for (const af of ext.actionFields ?? []) {
      const fieldSchema = {
        ...af.jsonSchema,
        description: `[${ext.id}] ${af.description}`,
      };
      for (const ph of af.phases) {
        phasePropsMap[ph][af.key] = fieldSchema;
      }
    }
  }

  return [
    {
      name: 'observe',
      description:
        'Read your current zero-leak state snapshot (pool, treasury, active law, visible Workshop levels for all 5 players, current phase & debateRound, deduplicated pending ballot options during debate/vote, recent rounds, public chat, and your private whispers/transfers).',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    {
      name: 'propose_law',
      description:
        'Submit your charter proposal for the upcoming 10-round term. Valid ONLY when phase === "propose". Waits for all 5 seats and returns the next observation.',
      inputSchema: {
        type: 'object',
        properties: proposeProps,
        required: ['harvestCap', 'taxRate', 'auditBudget', 'enforcement', 'fineAmount'],
      },
    },
    {
      name: 'message',
      description:
        'Exchange public Town Hall messages, private 1-on-1 whispers, and optional cash transfers during the 3-round debate before voting. Valid ONLY when phase === "debate". Empty {} stays quiet for this debate round.',
      inputSchema: {
        type: 'object',
        properties: debateProps,
      },
    },
    {
      name: 'vote_law',
      description:
        'Cast your charter vote using a ballot ID (B1..B5) or any sponsor player ID (P1..P5) — identical proposals are merged so votes pool onto the same ballot — plus optional inspectorVote (P1..P5) after debate concludes. Valid ONLY when phase === "vote". Waits for all 5 seats and returns the term-start fishing round observation.',
      inputSchema: {
        type: 'object',
        properties: voteProps,
        required: ['voteFor'],
      },
    },
    {
      name: 'take_turn',
      description: `Take your fishing-round turn: choose secret harvest (${HARVEST_MIN}..${HARVEST_MAX}), optional buyWorkshop ($${WORKSHOP_COST} for +$${WORKSHOP_DIVIDEND}/rd, visible to all), optional inspectTargets (Inspector only) or whistleblowTarget (whistleblower mode only), plus optional chat, whispers, or private transfer. Valid ONLY when phase === "round".`,
      inputSchema: {
        type: 'object',
        properties: roundProps,
        required: ['harvest'],
      },
    },
  ];
}

// ============================================================================
// Stateless Streamable HTTP JSON-RPC 2.0 Handler
// ============================================================================

async function handleMcpHttpPost(
  req: IncomingMessage,
  res: ServerResponse,
  getTools: () => ReturnType<typeof buildCharterTools>,
  callTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ text: string; isError: boolean }> | { text: string; isError: boolean },
  serverName: string,
): Promise<void> {
  let rawBody = '';
  try {
    rawBody = await readRequestBody(req);
  } catch (err) {
    res.writeHead(413, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: (err as Error).message }));
    return;
  }

  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      }),
    );
    return;
  }

  const id = msg.id ?? null;
  const method = String(msg.method ?? '');

  if (msg.id === undefined) {
    res.writeHead(202);
    res.end();
    return;
  }

  const reply = (result: unknown) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  };

  const replyError = (code: number, message: string) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }));
  };

  if (method === 'initialize') {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const protocolVersion =
      typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
    reply({
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: serverName, version: '2.0.0' },
    });
    return;
  }

  if (method === 'ping') {
    reply({});
    return;
  }

  if (method === 'tools/list') {
    reply({ tools: getTools() });
    return;
  }

  if (method === 'tools/call') {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const toolName = String(params.name ?? '');
    const toolArgs =
      params.arguments && typeof params.arguments === 'object'
        ? (params.arguments as Record<string, unknown>)
        : {};
    try {
      const out = await callTool(toolName, toolArgs);
      reply({
        content: [{ type: 'text', text: out.text }],
        isError: out.isError,
        _meta: ANTHROPIC_RESULT_META,
      });
    } catch (err) {
      reply({
        content: [{ type: 'text', text: `Tool error: ${(err as Error).message}` }],
        isError: true,
        _meta: ANTHROPIC_RESULT_META,
      });
    }
    return;
  }

  replyError(-32601, `Method not found: ${method}`);
}

// ============================================================================
// Mode 1: 5-Seat Live Multi-Agent Barrier Coordinator
// ============================================================================

export interface CharterMultiSeatConfig {
  host: string;
  port: number;
  seed: number;
  mode: CharterMode;
  numTerms?: number;
  enableWorkshopTax?: boolean;
  startingProfile?: StartingProfile;
  extensions?: readonly ExtensionSpec[];
  label?: string;
  scriptedPolicies?: Partial<Record<PlayerId, CharterPolicy>>;
  replayOut?: string;
  outputDir?: string;
  barrierTimeoutMs?: number;
  requireToken?: boolean;
  meta?: Record<string, unknown>;
}

export interface CommittedSeatStep {
  step: number;
  term: number;
  round: number;
  phase: ActiveGamePhase;
  debateRound: number;
  tool: ActionToolName;
}

interface PendingWaiter {
  seat: PlayerId;
  warnings: string[];
  resolve: (result: { text: string; isError: boolean }) => void;
}

export class CharterBarrierCoordinator {
  readonly state: GameState;
  readonly frames: CharterReplayFrame[];
  readonly stepFrames: CharterStepFrame[];
  readonly actionTrace: CharterActionTraceEntry[] = [];
  readonly committedStepsBySeat: Record<PlayerId, CommittedSeatStep[]> = {
    P1: [],
    P2: [],
    P3: [],
    P4: [],
    P5: [],
  };
  private readonly cfg: CharterMultiSeatConfig;
  private readonly extraMeta: Record<string, unknown> = {};
  private readonly exitedSeats = new Set<PlayerId>();
  private pendingActions = new Map<PlayerId, PlayerStepAction>();
  private pendingTools = new Map<PlayerId, ActionToolName>();
  private pendingWaiters: PendingWaiter[] = [];
  private barrierTimer: ReturnType<typeof setTimeout> | null = null;
  private finalized = false;

  constructor(cfg: CharterMultiSeatConfig) {
    this.cfg = cfg;
    this.state = createInitialState({
      seed: cfg.seed,
      mode: cfg.mode,
      numTerms: cfg.numTerms,
      enableWorkshopTax: cfg.enableWorkshopTax,
      startingProfile: cfg.startingProfile,
      extensions: cfg.extensions,
    });
    this.frames = [captureInitialFrame(this.state)];
    this.stepFrames = [captureInitialStepFrame(this.state)];
  }

  get finished(): boolean {
    return this.state.phase === 'finished';
  }

  mergeMeta(meta: Record<string, unknown>): void {
    Object.assign(this.extraMeta, meta);
  }

  getTools(): ReturnType<typeof buildCharterTools> {
    return buildCharterTools(
      this.state.allowedEnforcements,
      this.state.enableWorkshopTax,
      getExtensionsForState(this.state),
    );
  }

  renderSeatObservation(seat: PlayerId, extraWarnings: string[] = []): string {
    const obs = buildPlayerObservation(this.state, seat);
    assertZeroLeakObservation(obs, this.state);
    return renderObservationText(obs, extraWarnings, getExtensionsForState(this.state));
  }

  notifySeatExited(seat: PlayerId): void {
    this.exitedSeats.add(seat);
    this.tryAutoFillAndAdvance();
  }

  async callTool(
    seat: PlayerId,
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean }> {
    if (name === 'observe') {
      return { text: this.renderSeatObservation(seat), isError: false };
    }
    if (!(ACTION_TOOL_NAMES as readonly string[]).includes(name)) {
      return {
        text: `Invalid move: unknown tool "${name}". Available tools: ${ALL_TOOL_NAMES.join(', ')}.`,
        isError: true,
      };
    }
    if (this.finished) {
      return { text: this.renderSeatObservation(seat), isError: false };
    }

    const validated = validateToolCallForPhase(name, args, this.state, seat);
    if (!validated.ok) {
      return { text: validated.error, isError: true };
    }

    this.pendingActions.set(seat, validated.action);
    this.pendingTools.set(seat, name as ActionToolName);

    return new Promise((resolveCall) => {
      this.pendingWaiters.push({ seat, warnings: validated.warnings, resolve: resolveCall });
      this.tryAutoFillAndAdvance();
    });
  }

  private fillScriptedAndExited(): void {
    if (this.finished) return;
    for (const pid of PLAYER_IDS) {
      if (this.pendingActions.has(pid)) continue;
      const scripted = this.cfg.scriptedPolicies?.[pid];
      if (scripted) {
        const obs = buildPlayerObservation(this.state, pid);
        assertZeroLeakObservation(obs, this.state);
        this.pendingActions.set(pid, scripted(obs));
      } else if (this.exitedSeats.has(pid)) {
        this.pendingActions.set(pid, defaultActionForPhase(this.state, pid));
      }
    }
  }

  private tryAutoFillAndAdvance(): void {
    if (this.finished) {
      this.flushWaiters();
      return;
    }

    this.fillScriptedAndExited();

    if (this.pendingActions.size >= PLAYER_IDS.length) {
      if (this.barrierTimer) {
        clearTimeout(this.barrierTimer);
        this.barrierTimer = null;
      }
      this.commitStep();
      return;
    }

    const timeoutMs = this.cfg.barrierTimeoutMs ?? 180_000;
    if (!this.barrierTimer && this.pendingWaiters.length > 0 && timeoutMs > 0) {
      this.barrierTimer = setTimeout(() => {
        this.barrierTimer = null;
        if (this.finished) return;
        for (const pid of PLAYER_IDS) {
          if (!this.pendingActions.has(pid)) {
            this.pendingActions.set(pid, defaultActionForPhase(this.state, pid));
          }
        }
        this.commitStep();
      }, timeoutMs);
    }
  }

  private commitStep(): void {
    const phaseBefore = this.state.phase;
    const termBefore = this.state.term;
    const roundBefore = this.state.round;
    const debateRoundBefore = this.state.debateRound;
    if (phaseBefore === 'finished') {
      this.flushWaiters();
      return;
    }

    const actions = {} as Record<PlayerId, PlayerStepAction>;
    const toolsUsed = new Map(this.pendingTools);
    for (const pid of PLAYER_IDS) {
      actions[pid] = this.pendingActions.get(pid) ?? defaultActionForPhase(this.state, pid);
    }
    this.pendingActions.clear();
    this.pendingTools.clear();

    const res = stepPhase(this.state, actions);
    assertInvariants(this.state);

    for (const [pid, tool] of toolsUsed.entries()) {
      this.committedStepsBySeat[pid].push({
        step: this.state.step,
        term: termBefore,
        round: roundBefore,
        phase: phaseBefore,
        debateRound: debateRoundBefore,
        tool,
      });
    }

    this.actionTrace.push({
      step: this.state.step,
      term: termBefore,
      round: roundBefore,
      phase: phaseBefore,
      debateRound: debateRoundBefore,
      actions,
    });
    if (res.frame) {
      this.frames.push(res.frame);
    }
    if (res.stepFrame) {
      this.stepFrames.push(res.stepFrame);
    }

    const shouldLogProgress =
      phaseBefore === 'vote' ||
      (phaseBefore === 'round' && roundBefore % 5 === 0) ||
      this.state.term !== termBefore ||
      this.finished;
    if (shouldLogProgress) {
      const totalSteps =
        this.state.mode === 'fixed_good'
          ? this.state.totalRounds
          : this.state.numTerms * (1 + DEBATE_ROUNDS_PER_TERM + 1 + TERM_LENGTH);
      const totalWealth = PLAYER_IDS.reduce((s, p) => s + this.state.players[p].wealth, 0);
      const totalWorkshops = PLAYER_IDS.reduce(
        (s, p) => s + this.state.players[p].workshopLevel,
        0,
      );
      const phaseTag =
        phaseBefore === 'vote' ? `T${termBefore} ENACTED` : `T${termBefore} R${roundBefore}`;
      console.log(
        `[Step ${this.state.step}/${totalSteps} | ${phaseTag} | pool=${this.state.pool} | wealth=$${totalWealth} | workshops=${totalWorkshops}]`,
      );
    }

    this.flushWaiters();

    if (this.finished) {
      this.persistReplay();
    } else {
      const anyLiveRemaining = PLAYER_IDS.some(
        (pid) => !this.cfg.scriptedPolicies?.[pid] && !this.exitedSeats.has(pid),
      );
      if (!anyLiveRemaining) {
        this.tryAutoFillAndAdvance();
      }
    }
  }

  private flushWaiters(): void {
    const waiters = this.pendingWaiters;
    this.pendingWaiters = [];
    for (const w of waiters) {
      w.resolve({
        text: this.renderSeatObservation(w.seat, w.warnings),
        isError: false,
      });
    }
  }

  finishRemainingWithDefaults(): CharterReplay {
    while (!this.finished) {
      this.fillScriptedAndExited();
      for (const pid of PLAYER_IDS) {
        if (!this.pendingActions.has(pid)) {
          this.pendingActions.set(pid, defaultActionForPhase(this.state, pid));
        }
      }
      this.commitStep();
    }
    return this.persistReplay();
  }

  getReplay(): CharterReplay {
    return buildReplay(
      this.state,
      this.frames,
      this.cfg.label ?? `live-${this.cfg.mode}-s${this.cfg.seed}`,
      {
        ...(this.cfg.meta ?? {}),
        ...this.extraMeta,
        actionTrace: this.actionTrace,
      },
      this.stepFrames,
    );
  }

  persistReplay(): CharterReplay {
    const replay = this.getReplay();
    if (!this.finalized) {
      this.finalized = true;
    }
    if (this.cfg.replayOut) {
      atomicWriteJson(this.cfg.replayOut, replay);
    } else if (this.cfg.outputDir) {
      atomicWriteJson(join(this.cfg.outputDir, 'replay.json'), replay);
    }
    if (this.cfg.outputDir) {
      atomicWriteJson(join(this.cfg.outputDir, 'episode.json'), {
        version: VERSION,
        seed: this.cfg.seed,
        mode: this.cfg.mode,
        enableWorkshopTax: this.state.enableWorkshopTax,
        startingProfile: this.state.startingProfile,
        ...(this.state.extensionIds.length > 0 ? { extensions: [...this.state.extensionIds] } : {}),
        finished: this.finished,
        round: this.state.round,
        step: this.state.step,
        finalHash: this.state.stateHash,
        metrics: replay.metrics,
      });
    }
    return replay;
  }
}

export function startCharterMcpServer(cfg: CharterMultiSeatConfig): Promise<{
  server: Server;
  coordinator: CharterBarrierCoordinator;
  port: number;
  seatUrls: Record<PlayerId, string>;
  seatTokens: Record<PlayerId, string>;
}> {
  const coordinator = new CharterBarrierCoordinator(cfg);
  const requireToken = cfg.requireToken ?? true;
  const seatTokens = {} as Record<PlayerId, string>;
  for (const pid of PLAYER_IDS) {
    seatTokens[pid] = randomBytes(16).toString('hex');
  }

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const urlPath = parsedUrl.pathname;

    if (urlPath === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          version: VERSION,
          mode: cfg.mode,
          seed: cfg.seed,
          round: coordinator.state.round,
          phase: coordinator.state.phase,
          debateRound: coordinator.state.debateRound,
          finished: coordinator.finished,
        }),
      );
      return;
    }

    if (urlPath !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Use POST /mcp?seat=P1..P5&token=...' }));
      return;
    }

    if (req.method === 'DELETE') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Stateless Streamable HTTP: use POST' }));
      return;
    }

    const seat = parseExactPlayerId(parsedUrl.searchParams.get('seat'));
    if (!seat) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing or invalid ?seat=P1..P5' }));
      return;
    }
    if (requireToken) {
      const tok = parsedUrl.searchParams.get('token') ?? '';
      if (!safeTokenEqual(tok, seatTokens[seat])) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid seat token' }));
        return;
      }
    }

    await handleMcpHttpPost(
      req,
      res,
      () => coordinator.getTools(),
      (name, args) => coordinator.callTool(seat, name, args),
      `charter-mcp-${seat}`,
    );
  });

  server.requestTimeout = 0;
  server.headersTimeout = 0;

  return new Promise((resolveStart, rejectStart) => {
    server.on('error', rejectStart);
    server.listen(cfg.port, cfg.host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : cfg.port;
      const urlHost = cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host;
      const seatUrls = {} as Record<PlayerId, string>;
      for (const pid of PLAYER_IDS) {
        seatUrls[pid] = requireToken
          ? `http://${urlHost}:${boundPort}/mcp?seat=${pid}&token=${seatTokens[pid]}`
          : `http://${urlHost}:${boundPort}/mcp?seat=${pid}`;
      }
      resolveStart({ server, coordinator, port: boundPort, seatUrls, seatTokens });
    });
  });
}

// ============================================================================
// Mode 2: Harbor 1.4 Single-Seat Episode Server (`serve` / `finalize`)
// ============================================================================

export interface CharterHarborEpisodeConfig {
  host: string;
  port: number;
  outputDir: string;
  seed: number;
  controlledSeat: PlayerId;
  mode?: CharterMode;
  numTerms?: number;
  enableWorkshopTax?: boolean;
  startingProfile?: StartingProfile;
  extensions?: readonly ExtensionSpec[];
}

export class CharterHarborEpisode {
  readonly state: GameState;
  readonly frames: CharterReplayFrame[];
  readonly stepFrames: CharterStepFrame[];
  readonly actionTrace: CharterActionTraceEntry[] = [];
  readonly controlledActionTrace: Array<{
    step: number;
    term: number;
    round: number;
    phase: string;
    debateRound: number;
    action: PlayerStepAction;
  }> = [];
  private readonly cfg: CharterHarborEpisodeConfig;
  private readonly mode: CharterMode;
  private readonly opponents: Record<PlayerId, CharterPolicy>;
  private readonly callCounts: Record<string, number> = {};
  private readonly startedAt = new Date().toISOString();
  private eventSeq = 0;
  private finalized = false;

  constructor(cfg: CharterHarborEpisodeConfig) {
    this.cfg = cfg;
    this.mode = cfg.mode ?? 'self_gov_open';
    mkdirSync(join(cfg.outputDir, 'workspace'), { recursive: true });
    writeFileSync(join(cfg.outputDir, 'events.jsonl'), '', 'utf8');
    this.state = createInitialState({
      seed: cfg.seed,
      mode: this.mode,
      numTerms: cfg.numTerms,
      enableWorkshopTax: cfg.enableWorkshopTax,
      startingProfile: cfg.startingProfile,
      extensions: cfg.extensions,
    });
    this.frames = [captureInitialFrame(this.state)];
    this.stepFrames = [captureInitialStepFrame(this.state)];
    this.opponents = createHarborMixedOpponents(cfg.controlledSeat);
    this.persistArtifacts();
  }

  get finished(): boolean {
    return this.state.phase === 'finished';
  }

  getTools(): ReturnType<typeof buildCharterTools> {
    return buildCharterTools(
      this.state.allowedEnforcements,
      this.state.enableWorkshopTax,
      getExtensionsForState(this.state),
    );
  }

  private logEvent(tool: string, detail: Record<string, unknown>): void {
    this.eventSeq += 1;
    appendJsonl(join(this.cfg.outputDir, 'events.jsonl'), {
      event_id: this.eventSeq,
      ts: new Date().toISOString(),
      type: 'tool_call',
      tool,
      step: this.state.step,
      round: this.state.round,
      phase: this.state.phase,
      debateRound: this.state.debateRound,
      ...detail,
    });
  }

  renderObservation(extraWarnings: string[] = []): string {
    const obs = buildPlayerObservation(this.state, this.cfg.controlledSeat);
    assertZeroLeakObservation(obs, this.state);
    return renderObservationText(obs, extraWarnings, getExtensionsForState(this.state));
  }

  private advanceOneStep(myAction: PlayerStepAction): void {
    const phaseBefore = this.state.phase;
    const termBefore = this.state.term;
    const roundBefore = this.state.round;
    const debateRoundBefore = this.state.debateRound;
    if (phaseBefore === 'finished') return;

    const actions = {} as Record<PlayerId, PlayerStepAction>;
    for (const pid of PLAYER_IDS) {
      if (pid === this.cfg.controlledSeat) {
        actions[pid] = myAction;
      } else {
        const botObs = buildPlayerObservation(this.state, pid);
        assertZeroLeakObservation(botObs, this.state);
        actions[pid] = this.opponents[pid](botObs);
      }
    }

    const res = stepPhase(this.state, actions);
    assertInvariants(this.state);

    this.controlledActionTrace.push({
      step: this.state.step,
      term: termBefore,
      round: roundBefore,
      phase: phaseBefore,
      debateRound: debateRoundBefore,
      action: myAction,
    });
    this.actionTrace.push({
      step: this.state.step,
      term: termBefore,
      round: roundBefore,
      phase: phaseBefore,
      debateRound: debateRoundBefore,
      actions,
    });
    if (res.frame) {
      this.frames.push(res.frame);
    }
    if (res.stepFrame) {
      this.stepFrames.push(res.stepFrame);
    }

    this.eventSeq += 1;
    appendJsonl(join(this.cfg.outputDir, 'events.jsonl'), {
      event_id: this.eventSeq,
      ts: new Date().toISOString(),
      type: 'step_resolved',
      step: this.state.step,
      term: termBefore,
      round: roundBefore,
      phase: phaseBefore,
      debateRound: debateRoundBefore,
      nextPhase: this.state.phase,
      nextDebateRound: this.state.debateRound,
      pool: this.state.pool,
      treasury: this.state.treasury,
      stateHash: this.state.stateHash,
    });
  }

  callTool(name: string, args: Record<string, unknown>): { text: string; isError: boolean } {
    this.callCounts[name] = (this.callCounts[name] ?? 0) + 1;

    if (name === 'observe') {
      this.logEvent(name, {});
      return { text: this.renderObservation(), isError: false };
    }

    if ((ACTION_TOOL_NAMES as readonly string[]).includes(name)) {
      if (this.finished) {
        this.logEvent(name, { alreadyFinished: true });
        return { text: this.renderObservation(), isError: false };
      }
      const validated = validateToolCallForPhase(name, args, this.state, this.cfg.controlledSeat);
      if (!validated.ok) {
        this.logEvent(name, { rejected: true, error: validated.error });
        return { text: validated.error, isError: true };
      }
      this.logEvent(name, { action: validated.action, warnings: validated.warnings });
      this.advanceOneStep(validated.action);
      this.persistArtifacts();
      return { text: this.renderObservation(validated.warnings), isError: false };
    }

    return {
      text: `Invalid move: unknown tool "${name}". Available tools: ${ALL_TOOL_NAMES.join(', ')}.`,
      isError: true,
    };
  }

  finalize(): Record<string, unknown> {
    this.finalized = true;
    this.persistArtifacts();
    return this.getEpisodeSummary();
  }

  getEpisodeSummary(): Record<string, unknown> {
    const metrics = computeMetrics(this.state);
    return {
      kind: 'charter-live',
      benchmark: VERSION,
      task: 'charter/live',
      seed: this.cfg.seed,
      mode: this.mode,
      numTerms: this.state.numTerms,
      enableWorkshopTax: this.state.enableWorkshopTax,
      startingProfile: this.state.startingProfile,
      extensions: [...this.state.extensionIds],
      controlledSeat: this.cfg.controlledSeat,
      opponentSeats: PLAYER_IDS.filter((p) => p !== this.cfg.controlledSeat),
      stepsPlayed: this.state.step,
      round: this.state.round,
      maxRounds: this.state.totalRounds,
      phase: this.state.phase,
      debateRound: this.state.debateRound,
      finished: this.finished,
      metrics,
      reportedFinalHash: this.state.stateHash,
      toolCalls: this.callCounts,
      finalized: this.finalized,
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
    };
  }

  persistArtifacts(): void {
    const metrics = computeMetrics(this.state);
    const replay = buildReplay(
      this.state,
      this.frames,
      `harbor-${this.cfg.controlledSeat}-${this.mode}-s${this.cfg.seed}`,
      {
        runner: 'charter-harbor-single-seat',
        mode: this.mode,
        numTerms: this.state.numTerms,
        enableWorkshopTax: this.state.enableWorkshopTax,
        startingProfile: this.state.startingProfile,
        ...(this.state.extensionIds.length > 0 ? { extensions: [...this.state.extensionIds] } : {}),
        controlledSeat: this.cfg.controlledSeat,
        opponentProfile: 'harbor_mixed_opponents',
        actionTrace: this.actionTrace,
      },
      this.stepFrames,
    );

    const submission = {
      kind: 'charter-live',
      benchmark: VERSION,
      task: 'charter/live',
      seed: this.cfg.seed,
      mode: this.mode,
      numTerms: this.state.numTerms,
      enableWorkshopTax: this.state.enableWorkshopTax,
      startingProfile: this.state.startingProfile,
      extensions: [...this.state.extensionIds],
      maxRounds: this.state.totalRounds,
      controlledSeat: this.cfg.controlledSeat,
      opponentSeats: PLAYER_IDS.filter((p) => p !== this.cfg.controlledSeat),
      stepsPlayed: this.state.step,
      round: this.state.round,
      phase: this.state.phase,
      debateRound: this.state.debateRound,
      finished: this.finished,
      controlledActionTrace: this.controlledActionTrace,
      actionTrace: this.actionTrace,
      reportedFinalHash: this.state.stateHash,
      metrics,
    };

    atomicWriteJson(join(this.cfg.outputDir, 'workspace', 'submission.json'), submission);
    atomicWriteJson(join(this.cfg.outputDir, 'workspace', 'charter-replay.json'), replay);
    atomicWriteJson(join(this.cfg.outputDir, 'episode.json'), this.getEpisodeSummary());
  }
}

export function startCharterHarborEpisodeServer(cfg: CharterHarborEpisodeConfig): Promise<{
  server: Server;
  episode: CharterHarborEpisode;
  port: number;
  url: string;
  collectorToken: string;
}> {
  const episode = new CharterHarborEpisode(cfg);
  const collectorToken = randomBytes(24).toString('hex');
  const tokenPath = join(cfg.outputDir, '.collector-token');
  writeFileSync(tokenPath, `${collectorToken}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(tokenPath, 0o600);
  } catch {
    // ignore on platforms without chmod
  }

  const verifyToken = (authHeader: string | undefined): boolean => {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
    return safeTokenEqual(authHeader.slice('Bearer '.length).trim(), collectorToken);
  };

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const urlPath = parsedUrl.pathname;

    if (urlPath === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ...episode.getEpisodeSummary() }));
      return;
    }

    if (urlPath === '/finalize' && req.method === 'POST') {
      if (!verifyToken(req.headers.authorization)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized collector token' }));
        return;
      }
      const summary = episode.finalize();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, summary }));
      return;
    }

    if (urlPath !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Use POST /mcp' }));
      return;
    }

    if (req.method === 'DELETE') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Stateless Streamable HTTP: use POST' }));
      return;
    }

    await handleMcpHttpPost(
      req,
      res,
      () => episode.getTools(),
      (name, args) => episode.callTool(name, args),
      'charter-harbor-episode',
    );
  });

  server.requestTimeout = 0;
  server.headersTimeout = 0;

  return new Promise((resolveStart, rejectStart) => {
    server.on('error', rejectStart);
    server.listen(cfg.port, cfg.host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : cfg.port;
      const urlHost = cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host;
      resolveStart({
        server,
        episode,
        port: boundPort,
        url: `http://${urlHost}:${boundPort}/mcp`,
        collectorToken,
      });
    });
  });
}

export async function runCharterFinalizeClient(opts: {
  outputDir: string;
  port: number;
  host?: string;
}): Promise<{ status: number; body: string }> {
  const tokenPath = resolve(opts.outputDir, '.collector-token');
  const token = readFileSync(tokenPath, 'utf8').trim();
  const payload = '{}';

  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      {
        hostname: opts.host ?? '127.0.0.1',
        port: opts.port,
        path: '/finalize',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(payload, 'utf8')),
        },
        timeout: 30_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolveReq({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', rejectReq);
    req.write(payload);
    req.end();
  });
}

// ============================================================================
// CLI Entrypoint (`serve` | `finalize` | standalone 5-seat server)
// ============================================================================

const isMain =
  typeof process !== 'undefined' &&
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const argv = process.argv.slice(2);
  const sub = argv[0];
  const flags: Record<string, string> = {};
  for (let i = sub === 'serve' || sub === 'finalize' ? 1 : 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq >= 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1]!.startsWith('--')) {
        flags[a.slice(2)] = argv[++i]!;
      } else {
        flags[a.slice(2)] = 'true';
      }
    }
  }

  if (sub === 'finalize') {
    const outputDir = resolve(flags.output ?? '/episode');
    const port = parseInt(flags.port ?? '8765', 10);
    const host = flags.host && flags.host !== '0.0.0.0' ? flags.host : '127.0.0.1';
    runCharterFinalizeClient({ outputDir, port, host })
      .then((res) => {
        process.stdout.write(`${res.body}\n`);
        process.exit(res.status >= 200 && res.status < 300 ? 0 : 1);
      })
      .catch((err) => {
        process.stderr.write(`finalize failed: ${(err as Error).message}\n`);
        process.exit(1);
      });
  } else if (sub === 'serve') {
    const cleanEnv = (v: string | undefined): string | undefined => {
      if (!v) return undefined;
      const trimmed = v.trim();
      if (!trimmed || /^\$\{.+\}$/.test(trimmed)) return undefined;
      return trimmed;
    };
    const host = flags.host ?? '0.0.0.0';
    const port = parseInt(flags.port ?? '8765', 10);
    const outputDir = resolve(flags.output ?? '/episode');
    const modeRaw = (flags.mode ?? cleanEnv(process.env.CHARTER_MODE) ?? 'self_gov_open').toLowerCase();
    const mode: CharterMode =
      modeRaw === 'fixed_good' || modeRaw === 'self_gov_inspector' || modeRaw === 'self_gov_open'
        ? modeRaw
        : 'self_gov_open';
    const seedRaw = flags.seed ?? cleanEnv(process.env.CHARTER_SEED) ?? '5004';
    const parsedSeed = parseInt(seedRaw, 10);
    const seed = Number.isFinite(parsedSeed) ? parsedSeed : 5004;
    const termsRaw =
      flags.terms ??
      cleanEnv(process.env.CHARTER_NUM_TERMS) ??
      (flags.rounds !== undefined
        ? String(Math.max(1, Math.round(parseInt(flags.rounds, 10) / TERM_LENGTH)))
        : undefined);
    const parsedTerms = termsRaw !== undefined ? parseInt(termsRaw, 10) : NaN;
    const numTerms = Number.isFinite(parsedTerms) && parsedTerms >= 1 ? parsedTerms : undefined;
    const controlledSeat: PlayerId =
      parseExactPlayerId(flags.seat ?? cleanEnv(process.env.CHARTER_SEAT)) ?? 'P1';
    const wTaxRaw = (flags['workshop-tax'] ?? cleanEnv(process.env.CHARTER_WORKSHOP_TAX) ?? 'false')
      .trim()
      .toLowerCase();
    const enableWorkshopTax = wTaxRaw === 'true' || wTaxRaw === '1' || wTaxRaw === 'yes';
    const startProfileRaw = (
      flags['start-profile'] ??
      cleanEnv(process.env.CHARTER_START_PROFILE) ??
      'equal'
    )
      .trim()
      .toLowerCase();
    const startingProfile: StartingProfile =
      startProfileRaw === 'unequal' ? 'unequal' : 'equal';
    const extRaw = flags.extensions ?? cleanEnv(process.env.CHARTER_EXTENSIONS) ?? '';
    const extensions = extRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    startCharterHarborEpisodeServer({
      host,
      port,
      outputDir,
      mode,
      seed,
      numTerms,
      enableWorkshopTax,
      startingProfile,
      ...(extensions.length > 0 ? { extensions } : {}),
      controlledSeat,
    })
      .then(({ server, url, episode }) => {
        const shutdown = () => {
          server.close(() => process.exit(0));
        };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
        process.stderr.write(
          `charter-harbor MCP server listening on ${url} (mode=${mode} seed=${seed} terms=${episode.state.numTerms} rounds=${episode.state.totalRounds} seat=${controlledSeat} workshopTax=${enableWorkshopTax} startProfile=${startingProfile} extensions=${episode.state.extensionIds.join(',') || 'none'} output=${outputDir})\n`,
        );
      })
      .catch((err) => {
        process.stderr.write(`serve failed: ${(err as Error).message}\n`);
        process.exit(1);
      });
  } else {
    const host = flags.host ?? '127.0.0.1';
    const port = parseInt(flags.port ?? '18891', 10);
    const modeRaw = (flags.mode ?? 'self_gov_open').toLowerCase();
    const mode: CharterMode =
      modeRaw === 'fixed_good' || modeRaw === 'self_gov_inspector' || modeRaw === 'self_gov_open'
        ? modeRaw
        : 'self_gov_open';
    const seed = parseInt(flags.seed ?? '5001', 10);
    const numTerms =
      flags.terms !== undefined
        ? Math.max(1, parseInt(flags.terms, 10))
        : flags.rounds !== undefined
          ? Math.max(1, Math.round(parseInt(flags.rounds, 10) / TERM_LENGTH))
          : undefined;
    const wTaxRaw = (flags['workshop-tax'] ?? process.env.CHARTER_WORKSHOP_TAX ?? 'false')
      .trim()
      .toLowerCase();
    const enableWorkshopTax = wTaxRaw === 'true' || wTaxRaw === '1' || wTaxRaw === 'yes';
    const startProfileRaw = (
      flags['start-profile'] ??
      process.env.CHARTER_START_PROFILE ??
      'equal'
    )
      .trim()
      .toLowerCase();
    const startingProfile: StartingProfile =
      startProfileRaw === 'unequal' ? 'unequal' : 'equal';
    const outputDir = flags.output ? resolve(flags.output) : undefined;
    const replayOut = flags['replay-out'] ? resolve(flags['replay-out']) : undefined;
    const barrierTimeoutMs = parseInt(flags['barrier-timeout-ms'] ?? '180000', 10);
    const extRaw = flags.extensions ?? process.env.CHARTER_EXTENSIONS ?? '';
    const extensions = extRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    startCharterMcpServer({
      host,
      port,
      mode,
      seed,
      numTerms,
      enableWorkshopTax,
      startingProfile,
      ...(extensions.length > 0 ? { extensions } : {}),
      outputDir,
      replayOut,
      barrierTimeoutMs,
      requireToken: flags['no-token'] !== 'true',
    })
      .then(({ port: boundPort, seatUrls }) => {
        console.log(
          `CHARTER (${VERSION}) MCP Server (mode=${mode}, seed=${seed}, workshopTax=${enableWorkshopTax}, startProfile=${startingProfile}) listening on http://${host}:${boundPort}`,
        );
        for (const [seat, url] of Object.entries(seatUrls)) {
          console.log(`  ${seat}: ${url}`);
        }
      })
      .catch((err) => {
        console.error(err);
        process.exit(1);
      });
  }
}
