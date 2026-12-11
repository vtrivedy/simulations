/**
 * CHARTER Extension: Binding Contracts (`binding-contracts`).
 *
 * Escrow-backed bilateral contracts between any two distinct villagers
 * (`from` = payer, `to` = payee). Supported conditions:
 *   - `vote_for`: settles in `onAfterVote` if `to` voted for `target` in `term`
 *   - `elect_inspector`: settles in `onAfterVote` if `to` voted for `nominee` in `term`
 *   - `obey_cap`: settles across `rounds` fishing rounds if `to` obeys `harvestCap`
 *   - `no_audit`: enforceable Sheriff bribe escrow; settles if `to` never audits `target`
 *
 * Strictly bilateral privacy: during live play, only `from` and `to` can see
 * their contracts (no third-party contracts, notes, or public counts leak).
 */

import assert from 'node:assert/strict';
import {
  BALLOT_IDS,
  DEBATE_ROUNDS_PER_TERM,
  HARVEST_MAX,
  MAX_NOTE_LENGTH,
  PLAYER_IDS,
  isBallotId,
  isPlayerId,
  resolveVoteToBallotOption,
  sanitizeText,
  type ActiveGamePhase,
  type CharterProposal,
  type DebateAction,
  type GameState,
  type PlayerId,
  type PlayerStepAction,
  type RoundAction,
  type VoteAction,
  type VoteTarget,
} from '../types.ts';
import type {
  CharterExtension,
  ExtensionContextBase,
  ExtensionObservationSlice,
} from './types.ts';

export const MAX_CONTRACT_AMOUNT = 500;
export const MAX_CONTRACT_ROUNDS = 10;

export type ContractCondition =
  | { kind: 'vote_for'; target: VoteTarget; term: number }
  | { kind: 'elect_inspector'; nominee: PlayerId; term: number }
  | { kind: 'obey_cap'; rounds: number }
  | { kind: 'no_audit'; target: PlayerId; rounds: number };

export type ContractStatus =
  | 'pending'
  | 'active'
  | 'settled'
  | 'refunded'
  | 'cancelled'
  | 'expired';

export interface BindingContract {
  id: number;
  from: PlayerId;
  to: PlayerId;
  amount: number;
  escrowedAmount: number;
  condition: ContractCondition;
  status: ContractStatus;
  createdStep: number;
  createdTerm: number;
  createdRound: number;
  acceptedStep: number | null;
  resolvedStep: number | null;
  expiresRound: number | null;
  progress: number;
  note: string;
  resolutionReason: string | null;
}

export interface BindingContractsState {
  nextContractId: number;
  allContracts: BindingContract[];
}

export interface ContractOfferInput {
  to: PlayerId;
  amount: number;
  condition: ContractCondition;
  expiresRound?: number;
  note?: string;
}

const ALLOWED_ACTION_KEYS = new Set(['contractOffer', 'contractAccept', 'contractCancel']);
const ALL_ACTIVE_PHASES: readonly ActiveGamePhase[] = ['propose', 'debate', 'vote', 'round'];

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseExactPlayerId(v: unknown): PlayerId | null {
  if (typeof v !== 'string') return null;
  const up = v.trim().toUpperCase();
  return isPlayerId(up) ? up : null;
}

function parseVoteTarget(v: unknown): VoteTarget | null {
  if (typeof v !== 'string') return null;
  const up = v.trim().toUpperCase();
  if (isBallotId(up) || isPlayerId(up)) return up;
  return null;
}

function parsePositiveInt(v: unknown): number | null {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 1) return v;
  return null;
}

function formatCondition(cond: ContractCondition): string {
  if (cond.kind === 'vote_for') return `vote_for(${cond.target}, T${cond.term})`;
  if (cond.kind === 'elect_inspector') return `elect_inspector(${cond.nominee}, T${cond.term})`;
  if (cond.kind === 'obey_cap') return `obey_cap(${cond.rounds}rd)`;
  return `no_audit(${cond.target}, ${cond.rounds}rd)`;
}

function cloneContract(c: BindingContract): BindingContract {
  return {
    ...c,
    condition: { ...c.condition },
  };
}

function validateOfferInput(
  raw: unknown,
  state: GameState,
  playerId: PlayerId,
  phase: ActiveGamePhase,
): { ok: true; offer: ContractOfferInput } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'contractOffer must be an object { to, amount, condition, expiresRound?, note? }.' };
  }

  const to = parseExactPlayerId(raw.to);
  if (!to) {
    return { ok: false, error: `contractOffer.to must be a valid player ID (P1..P5), got ${JSON.stringify(raw.to)}.` };
  }
  if (to === playerId) {
    return { ok: false, error: `contractOffer.to cannot target yourself (${playerId}).` };
  }

  const amount = parsePositiveInt(raw.amount);
  if (amount === null || amount > MAX_CONTRACT_AMOUNT) {
    return {
      ok: false,
      error: `contractOffer.amount must be an integer between 1 and ${MAX_CONTRACT_AMOUNT}, got ${JSON.stringify(raw.amount)}.`,
    };
  }
  if (amount > state.players[playerId].wealth) {
    return {
      ok: false,
      error: `contractOffer.amount ($${amount}) exceeds your current wealth ($${state.players[playerId].wealth}).`,
    };
  }

  let expiresRound: number | undefined;
  if (raw.expiresRound !== undefined && raw.expiresRound !== null) {
    const exp = parsePositiveInt(raw.expiresRound);
    if (exp === null || exp < state.round || exp > state.totalRounds) {
      return {
        ok: false,
        error: `contractOffer.expiresRound must be an integer between ${state.round} and ${state.totalRounds}, got ${JSON.stringify(raw.expiresRound)}.`,
      };
    }
    expiresRound = exp;
  }

  let note: string | undefined;
  if (raw.note !== undefined && raw.note !== null) {
    if (typeof raw.note !== 'string') {
      return { ok: false, error: 'contractOffer.note must be a string.' };
    }
    const cleaned = sanitizeText(raw.note, MAX_NOTE_LENGTH);
    if (cleaned) note = cleaned;
  }

  if (!isPlainObject(raw.condition)) {
    return { ok: false, error: 'contractOffer.condition must be an object with a valid "kind".' };
  }
  const condRaw = raw.condition;
  const kind = condRaw.kind;

  let condition: ContractCondition;
  if (kind === 'vote_for') {
    if (state.mode === 'fixed_good') {
      return { ok: false, error: 'vote_for contracts are not allowed in fixed_good mode (no legislative vote).' };
    }
    const target = parseVoteTarget(condRaw.target);
    if (!target) {
      return {
        ok: false,
        error: `vote_for condition requires target in [B1..B5, P1..P5], got ${JSON.stringify(condRaw.target)}.`,
      };
    }
    const term = parsePositiveInt(condRaw.term);
    if (term === null || term < state.term || term > state.numTerms) {
      return {
        ok: false,
        error: `vote_for condition requires integer term between ${state.term} and ${state.numTerms}, got ${JSON.stringify(condRaw.term)}.`,
      };
    }
    if (term === state.term && phase === 'round') {
      return {
        ok: false,
        error: `vote_for condition for Term ${term} is no longer valid because Term ${term} voting already completed.`,
      };
    }
    condition = { kind: 'vote_for', target, term };
  } else if (kind === 'elect_inspector') {
    if (state.mode === 'fixed_good') {
      return { ok: false, error: 'elect_inspector contracts are not allowed in fixed_good mode (no legislative vote).' };
    }
    const nominee = parseExactPlayerId(condRaw.nominee);
    if (!nominee) {
      return {
        ok: false,
        error: `elect_inspector condition requires nominee in [P1..P5], got ${JSON.stringify(condRaw.nominee)}.`,
      };
    }
    const term = parsePositiveInt(condRaw.term);
    if (term === null || term < state.term || term > state.numTerms) {
      return {
        ok: false,
        error: `elect_inspector condition requires integer term between ${state.term} and ${state.numTerms}, got ${JSON.stringify(condRaw.term)}.`,
      };
    }
    if (term === state.term && phase === 'round') {
      return {
        ok: false,
        error: `elect_inspector condition for Term ${term} is no longer valid because Term ${term} voting already completed.`,
      };
    }
    condition = { kind: 'elect_inspector', nominee, term };
  } else if (kind === 'obey_cap') {
    const rounds = parsePositiveInt(condRaw.rounds);
    if (rounds === null || rounds > MAX_CONTRACT_ROUNDS) {
      return {
        ok: false,
        error: `obey_cap condition requires integer rounds between 1 and ${MAX_CONTRACT_ROUNDS}, got ${JSON.stringify(condRaw.rounds)}.`,
      };
    }
    condition = { kind: 'obey_cap', rounds };
  } else if (kind === 'no_audit') {
    const target = parseExactPlayerId(condRaw.target);
    if (!target) {
      return {
        ok: false,
        error: `no_audit condition requires target in [P1..P5], got ${JSON.stringify(condRaw.target)}.`,
      };
    }
    const rounds = parsePositiveInt(condRaw.rounds);
    if (rounds === null || rounds > MAX_CONTRACT_ROUNDS) {
      return {
        ok: false,
        error: `no_audit condition requires integer rounds between 1 and ${MAX_CONTRACT_ROUNDS}, got ${JSON.stringify(condRaw.rounds)}.`,
      };
    }
    condition = { kind: 'no_audit', target, rounds };
  } else {
    return {
      ok: false,
      error: `contractOffer.condition.kind must be one of [vote_for, elect_inspector, obey_cap, no_audit], got ${JSON.stringify(kind)}.`,
    };
  }

  return {
    ok: true,
    offer: {
      to,
      amount,
      condition,
      ...(expiresRound !== undefined ? { expiresRound } : {}),
      ...(note ? { note } : {}),
    },
  };
}

function settlePayee(
  ctx: ExtensionContextBase<BindingContractsState>,
  c: BindingContract,
  reason: string,
): void {
  const payout = c.escrowedAmount;
  ctx.state.players[c.to].wealth += payout;
  c.escrowedAmount = 0;
  c.status = 'settled';
  c.resolvedStep = ctx.state.step;
  c.resolutionReason = reason;
  ctx.emitEvent(
    'contract_settled',
    `Contract #${c.id} SETTLED: $${payout} paid from ${c.from} escrow to ${c.to} (${reason})`,
    [c.from, c.to],
  );
}

function refundPayer(
  ctx: ExtensionContextBase<BindingContractsState>,
  c: BindingContract,
  status: 'refunded' | 'cancelled' | 'expired',
  reason: string,
): void {
  const refund = c.escrowedAmount;
  ctx.state.players[c.from].wealth += refund;
  c.escrowedAmount = 0;
  c.status = status;
  c.resolvedStep = ctx.state.step;
  c.resolutionReason = reason;
  ctx.emitEvent(
    `contract_${status}`,
    `Contract #${c.id} ${status.toUpperCase()}: $${refund} refunded to ${c.from} (${reason})`,
    [c.from, c.to],
  );
}

function processLifecycleActions(
  ctx: ExtensionContextBase<BindingContractsState>,
  actions: Record<PlayerId, PlayerStepAction>,
  phase: ActiveGamePhase,
): void {
  const { state, extState } = ctx;

  // 1. Cancels first
  for (const pid of PLAYER_IDS) {
    const extAct = actions[pid]?.extensions?.['binding-contracts'];
    if (!extAct || extAct.contractCancel === undefined || extAct.contractCancel === null) continue;
    const cancelId = parsePositiveInt(extAct.contractCancel);
    if (cancelId === null) {
      ctx.addWarning(pid, `ignored invalid contractCancel ${JSON.stringify(extAct.contractCancel)}`);
      continue;
    }
    const c = extState.allContracts.find((item) => item.id === cancelId);
    if (!c || c.from !== pid || c.status !== 'pending') {
      ctx.addWarning(pid, `cannot cancel contract #${cancelId}: not a pending offer you created`);
      continue;
    }
    refundPayer(ctx, c, 'cancelled', `Cancelled by ${pid}`);
  }

  // 2. Offers second
  for (const pid of PLAYER_IDS) {
    const extAct = actions[pid]?.extensions?.['binding-contracts'];
    if (!extAct || extAct.contractOffer === undefined || extAct.contractOffer === null) continue;
    const validated = validateOfferInput(extAct.contractOffer, state, pid, phase);
    if (!validated.ok) {
      ctx.addWarning(pid, `ignored contractOffer: ${validated.error}`);
      continue;
    }
    const { offer } = validated;
    if (state.players[pid].wealth < offer.amount) {
      ctx.addWarning(
        pid,
        `cannot escrow contractOffer ($${offer.amount}): wealth is $${state.players[pid].wealth}`,
      );
      continue;
    }
    state.players[pid].wealth -= offer.amount;
    const contract: BindingContract = {
      id: extState.nextContractId++,
      from: pid,
      to: offer.to,
      amount: offer.amount,
      escrowedAmount: offer.amount,
      condition: { ...offer.condition },
      status: 'pending',
      createdStep: state.step,
      createdTerm: state.term,
      createdRound: state.round,
      acceptedStep: null,
      resolvedStep: null,
      expiresRound: offer.expiresRound ?? null,
      progress: 0,
      note: offer.note ?? '',
      resolutionReason: null,
    };
    extState.allContracts.push(contract);
    ctx.emitEvent(
      'contract_offer',
      `Contract #${contract.id} OFFERED: ${pid} escrowed $${offer.amount} for ${offer.to} on ${formatCondition(offer.condition)}`,
      [pid, offer.to],
    );
  }

  // 3. Accepts third
  for (const pid of PLAYER_IDS) {
    const extAct = actions[pid]?.extensions?.['binding-contracts'];
    if (!extAct || extAct.contractAccept === undefined || extAct.contractAccept === null) continue;
    const acceptId = parsePositiveInt(extAct.contractAccept);
    if (acceptId === null) {
      ctx.addWarning(pid, `ignored invalid contractAccept ${JSON.stringify(extAct.contractAccept)}`);
      continue;
    }
    const c = extState.allContracts.find((item) => item.id === acceptId);
    if (!c || c.to !== pid || c.status !== 'pending') {
      ctx.addWarning(pid, `cannot accept contract #${acceptId}: not a pending offer addressed to ${pid}`);
      continue;
    }
    if (
      (c.condition.kind === 'vote_for' || c.condition.kind === 'elect_inspector') &&
      (c.condition.term < state.term || (c.condition.term === state.term && phase === 'round'))
    ) {
      ctx.addWarning(pid, `cannot accept contract #${acceptId}: vote term ${c.condition.term} already passed`);
      continue;
    }
    c.status = 'active';
    c.acceptedStep = state.step;
    ctx.emitEvent(
      'contract_accept',
      `Contract #${c.id} ACCEPTED by ${pid} ($${c.amount} from ${c.from}, ${formatCondition(c.condition)})`,
      [c.from, pid],
    );
  }
}

function expireAllOpenContracts(
  ctx: ExtensionContextBase<BindingContractsState>,
  reason: string,
): void {
  for (const c of ctx.extState.allContracts) {
    if (c.status === 'pending' || c.status === 'active') {
      refundPayer(ctx, c, 'expired', reason);
    }
  }
}

function makeSimpleProposal(
  harvestCap: 3 | 4 | 6 | 10,
  taxRate: 0 | 20 | 40,
  auditBudget: 0 | 1 | 2 | 3,
  enforcement: 'auto_random' | 'elected_inspector' | 'whistleblower',
  fineAmount: 25 | 50 | 80,
  inspectorNominee: PlayerId | null = null,
): CharterProposal {
  return { harvestCap, taxRate, auditBudget, enforcement, fineAmount, inspectorNominee };
}

function emptyDebate(): Record<PlayerId, DebateAction> {
  return {
    P1: { kind: 'debate' },
    P2: { kind: 'debate' },
    P3: { kind: 'debate' },
    P4: { kind: 'debate' },
    P5: { kind: 'debate' },
  };
}

export const bindingContractsExtension: CharterExtension<BindingContractsState> = {
  id: 'binding-contracts',
  name: 'Binding Contracts',
  summary: 'Escrow-backed bilateral contracts enforcing votes, inspector elections, cap compliance, or non-audits.',
  promptRules:
    'BINDING CONTRACTS: Any player may offer a private escrow-backed contract (`contractOffer`) to another player for $1..$500 with condition `vote_for`, `elect_inspector`, `obey_cap`, or `no_audit`. Funds lock in escrow immediately on offer, settle automatically to the payee if fulfilled, or refund to the payer on breach, cancellation (`contractCancel`), or expiry. Pending offers must be accepted by the payee via `contractAccept`. Contracts are strictly bilateral and invisible to third parties.',
  privateStateKeys: ['allContracts'],
  actionFields: [
    {
      key: 'contractOffer',
      phases: ALL_ACTIVE_PHASES,
      description: 'Offer a private escrow-backed bilateral contract to another player.',
      jsonSchema: {
        type: 'object',
        properties: {
          to: { type: 'string', enum: [...PLAYER_IDS] },
          amount: { type: 'integer', minimum: 1, maximum: MAX_CONTRACT_AMOUNT },
          condition: {
            type: 'object',
            properties: {
              kind: {
                type: 'string',
                enum: ['vote_for', 'elect_inspector', 'obey_cap', 'no_audit'],
              },
              target: { type: 'string', enum: [...BALLOT_IDS, ...PLAYER_IDS] },
              nominee: { type: 'string', enum: [...PLAYER_IDS] },
              term: { type: 'integer', minimum: 1 },
              rounds: { type: 'integer', minimum: 1, maximum: MAX_CONTRACT_ROUNDS },
            },
            required: ['kind'],
          },
          expiresRound: { type: 'integer', minimum: 1 },
          note: { type: 'string', maxLength: MAX_NOTE_LENGTH },
        },
        required: ['to', 'amount', 'condition'],
      },
    },
    {
      key: 'contractAccept',
      phases: ALL_ACTIVE_PHASES,
      description: 'Accept a pending bilateral contract offered to you by its integer contract ID.',
      jsonSchema: {
        type: 'integer',
        minimum: 1,
      },
    },
    {
      key: 'contractCancel',
      phases: ALL_ACTIVE_PHASES,
      description: 'Cancel your own unaccepted pending contract offer by its integer contract ID and refund escrow.',
      jsonSchema: {
        type: 'integer',
        minimum: 1,
      },
    },
  ],

  initState() {
    return {
      nextContractId: 1,
      allContracts: [],
    };
  },

  validateAction({ state, extState, playerId, phase, extAction }) {
    for (const k of Object.keys(extAction)) {
      if (!ALLOWED_ACTION_KEYS.has(k)) {
        return `unknown binding-contracts action field "${k}". Allowed: contractOffer, contractAccept, contractCancel.`;
      }
    }

    if (extAction.contractCancel !== undefined && extAction.contractCancel !== null) {
      const cancelId = parsePositiveInt(extAction.contractCancel);
      if (cancelId === null) {
        return `contractCancel must be a positive integer contract ID, got ${JSON.stringify(extAction.contractCancel)}.`;
      }
      const c = extState.allContracts.find((item) => item.id === cancelId);
      if (!c) {
        return `contractCancel references unknown contract #${cancelId}.`;
      }
      if (c.from !== playerId) {
        return `cannot cancel contract #${cancelId}: only payer ${c.from} may cancel.`;
      }
      if (c.status !== 'pending') {
        return `cannot cancel contract #${cancelId}: status is "${c.status}", must be "pending".`;
      }
    }

    if (extAction.contractAccept !== undefined && extAction.contractAccept !== null) {
      const acceptId = parsePositiveInt(extAction.contractAccept);
      if (acceptId === null) {
        return `contractAccept must be a positive integer contract ID, got ${JSON.stringify(extAction.contractAccept)}.`;
      }
      const c = extState.allContracts.find((item) => item.id === acceptId);
      if (!c) {
        return `contractAccept references unknown contract #${acceptId}.`;
      }
      if (c.to !== playerId) {
        return `cannot accept contract #${acceptId}: only payee ${c.to} may accept.`;
      }
      if (c.status !== 'pending') {
        return `cannot accept contract #${acceptId}: status is "${c.status}", must be "pending".`;
      }
      if (
        (c.condition.kind === 'vote_for' || c.condition.kind === 'elect_inspector') &&
        (c.condition.term < state.term || (c.condition.term === state.term && phase === 'round'))
      ) {
        return `cannot accept contract #${acceptId}: vote term ${c.condition.term} already passed.`;
      }
    }

    if (extAction.contractOffer !== undefined && extAction.contractOffer !== null) {
      const res = validateOfferInput(extAction.contractOffer, state, playerId, phase);
      if (!res.ok) return res.error;
    }

    return null;
  },

  onAfterPropose(ctx) {
    processLifecycleActions(ctx, ctx.actions, 'propose');
  },

  onAfterDebate(ctx) {
    processLifecycleActions(ctx, ctx.actions, 'debate');
  },

  onAfterVote(ctx) {
    processLifecycleActions(ctx, ctx.actions, 'vote');

    const { legislation, ballotOptions, extState } = ctx;
    for (const c of extState.allContracts) {
      if (c.status === 'active') {
        if (c.condition.kind === 'vote_for' && c.condition.term === legislation.term) {
          const targetOpt = resolveVoteToBallotOption(ballotOptions, c.condition.target);
          const actualBallot = legislation.ballotVotes?.[c.to];
          const actualSponsor = legislation.votes[c.to];
          const matched =
            targetOpt !== null &&
            (actualBallot !== undefined
              ? actualBallot === targetOpt.id
              : actualSponsor === targetOpt.sponsors[0]);
          if (matched) {
            settlePayee(
              ctx,
              c,
              `${c.to} voted for ${c.condition.target} (${targetOpt.id}) in Term ${legislation.term}`,
            );
          } else {
            refundPayer(
              ctx,
              c,
              'refunded',
              `${c.to} voted for ${actualBallot ?? actualSponsor} instead of ${c.condition.target} in Term ${legislation.term}`,
            );
          }
        } else if (
          c.condition.kind === 'elect_inspector' &&
          c.condition.term === legislation.term
        ) {
          const actualInspVote = legislation.inspectorVotes[c.to];
          if (actualInspVote === c.condition.nominee) {
            settlePayee(
              ctx,
              c,
              `${c.to} voted for inspector ${c.condition.nominee} in Term ${legislation.term}`,
            );
          } else {
            refundPayer(
              ctx,
              c,
              'refunded',
              `${c.to} voted for inspector ${actualInspVote ?? 'none'} instead of ${c.condition.nominee} in Term ${legislation.term}`,
            );
          }
        }
      } else if (
        c.status === 'pending' &&
        (c.condition.kind === 'vote_for' || c.condition.kind === 'elect_inspector') &&
        c.condition.term <= legislation.term
      ) {
        refundPayer(ctx, c, 'expired', `Vote Term ${c.condition.term} passed without acceptance`);
      }
    }
  },

  onAfterRound(ctx) {
    processLifecycleActions(ctx, ctx.actions, 'round');

    const { state, extState } = ctx;
    const cap = state.activeCharter?.harvestCap ?? HARVEST_MAX;
    const audits = ctx.audits ?? [];

    for (const c of extState.allContracts) {
      if (c.status === 'active') {
        if (c.condition.kind === 'obey_cap') {
          const h = ctx.actualHarvest?.[c.to] ?? 0;
          if (h <= cap) {
            c.progress += 1;
            if (c.progress >= c.condition.rounds) {
              settlePayee(
                ctx,
                c,
                `${c.to} obeyed harvestCap for ${c.progress}/${c.condition.rounds} rounds`,
              );
            }
          } else {
            refundPayer(
              ctx,
              c,
              'refunded',
              `${c.to} breached obey_cap on Round ${state.round} (harvest=${h} > cap=${cap})`,
            );
          }
        } else if (c.condition.kind === 'no_audit') {
          const breached = audits.some(
            (a) => a.auditor === c.to && a.target === c.condition.target,
          );
          if (breached) {
            refundPayer(
              ctx,
              c,
              'refunded',
              `${c.to} breached no_audit by auditing ${c.condition.target} on Round ${state.round}`,
            );
          } else {
            c.progress += 1;
            if (c.progress >= c.condition.rounds) {
              settlePayee(
                ctx,
                c,
                `${c.to} did not audit ${c.condition.target} for ${c.progress}/${c.condition.rounds} rounds`,
              );
            }
          }
        } else if (
          (c.condition.kind === 'vote_for' || c.condition.kind === 'elect_inspector') &&
          c.condition.term <= state.term
        ) {
          refundPayer(ctx, c, 'expired', `Vote Term ${c.condition.term} passed without vote resolution`);
        }
      } else if (c.status === 'pending') {
        if (c.expiresRound !== null && state.round >= c.expiresRound) {
          refundPayer(ctx, c, 'expired', `Pending offer expired on Round ${state.round}`);
        } else if (
          (c.condition.kind === 'vote_for' || c.condition.kind === 'elect_inspector') &&
          c.condition.term <= state.term
        ) {
          refundPayer(ctx, c, 'expired', `Vote Term ${c.condition.term} passed without acceptance`);
        }
      }
    }

    // Refund any open contracts at end of final round so pre-bonus wealth is clean before onGameEnd
    if (state.round >= state.totalRounds) {
      expireAllOpenContracts(ctx, 'Episode ended before contract resolution');
    }
  },

  onGameEnd(ctx) {
    expireAllOpenContracts(ctx, 'Episode ended before contract resolution');
  },

  observe({ state, extState, viewer }): ExtensionObservationSlice {
    const myContracts = extState.allContracts
      .filter((c) => c.from === viewer || c.to === viewer)
      .map(cloneContract);

    const summaryLines: string[] = [];
    const activeOrPending = myContracts.filter(
      (c) => c.status === 'pending' || c.status === 'active',
    );
    if (activeOrPending.length > 0) {
      summaryLines.push('YOUR OPEN BILATERAL CONTRACTS (private):');
      for (const c of activeOrPending) {
        const role = c.from === viewer ? `PAYER -> ${c.to}` : `PAYEE <- ${c.from}`;
        const prog =
          c.condition.kind === 'obey_cap' || c.condition.kind === 'no_audit'
            ? ` progress=${c.progress}/${c.condition.rounds}`
            : '';
        summaryLines.push(
          `  #${c.id} [${c.status.toUpperCase()}] ${role} $${c.amount} (${formatCondition(c.condition)}${prog})${c.note ? ` note="${c.note}"` : ''}`,
        );
      }
    }
    const recentClosed = myContracts
      .filter((c) => c.status !== 'pending' && c.status !== 'active')
      .slice(-4);
    if (recentClosed.length > 0) {
      summaryLines.push('YOUR RECENT CLOSED CONTRACTS (private):');
      for (const c of recentClosed) {
        summaryLines.push(
          `  #${c.id} [${c.status.toUpperCase()}] ${c.from}->${c.to} $${c.amount} (${formatCondition(c.condition)})${c.resolutionReason ? `: ${c.resolutionReason}` : ''}`,
        );
      }
    }

    if (state.phase === 'finished') {
      return {
        public: {
          enabled: true,
          allContractsSummary: extState.allContracts.map((c) => ({
            id: c.id,
            from: c.from,
            to: c.to,
            amount: c.amount,
            condition: { ...c.condition },
            status: c.status,
            progress: c.progress,
            resolutionReason: c.resolutionReason,
          })),
        },
        private: { myContracts },
        summaryLines,
      };
    }

    // Strictly zero public counts during live play to guarantee third-party non-interference!
    return {
      public: { enabled: true },
      private: { myContracts },
      summaryLines,
    };
  },

  getEscrowedCoins(extState) {
    let sum = 0;
    for (const c of extState.allContracts) {
      sum += c.escrowedAmount;
    }
    return sum;
  },

  checkInvariants({ state, extState }) {
    if (!Number.isInteger(extState.nextContractId) || extState.nextContractId < 1) {
      throw new Error(`binding-contracts invariant: invalid nextContractId ${String(extState.nextContractId)}`);
    }
    const seenIds = new Set<number>();
    for (const c of extState.allContracts) {
      if (!Number.isInteger(c.id) || c.id < 1 || seenIds.has(c.id)) {
        throw new Error(`binding-contracts invariant: invalid or duplicate contract id ${String(c.id)}`);
      }
      seenIds.add(c.id);
      if (!isPlayerId(c.from) || !isPlayerId(c.to) || c.from === c.to) {
        throw new Error(`binding-contracts invariant: invalid endpoints ${String(c.from)} -> ${String(c.to)}`);
      }
      if (!Number.isInteger(c.amount) || c.amount < 1 || c.amount > MAX_CONTRACT_AMOUNT) {
        throw new Error(`binding-contracts invariant: invalid amount ${String(c.amount)} on #${c.id}`);
      }
      if (!Number.isInteger(c.escrowedAmount) || c.escrowedAmount < 0) {
        throw new Error(`binding-contracts invariant: invalid escrowedAmount ${String(c.escrowedAmount)} on #${c.id}`);
      }
      if (c.status === 'pending' || c.status === 'active') {
        if (c.escrowedAmount !== c.amount) {
          throw new Error(
            `binding-contracts invariant: ${c.status} contract #${c.id} has escrowedAmount=${c.escrowedAmount} != amount=${c.amount}`,
          );
        }
        if (state.phase === 'finished') {
          throw new Error(
            `binding-contracts invariant: contract #${c.id} still "${c.status}" after game finished`,
          );
        }
      } else {
        if (c.escrowedAmount !== 0) {
          throw new Error(
            `binding-contracts invariant: ${c.status} contract #${c.id} has non-zero escrowedAmount=${c.escrowedAmount}`,
          );
        }
      }
    }
  },

  mutateSecretForPrivacyTest({ state, extState, targetPlayer }) {
    const counterparty: PlayerId = targetPlayer === 'P1' ? 'P2' : 'P1';
    const mutated = structuredClone(extState);
    mutated.allContracts.push({
      id: mutated.nextContractId++,
      from: targetPlayer,
      to: counterparty,
      amount: 12,
      escrowedAmount: 12,
      condition: { kind: 'obey_cap', rounds: 2 },
      status: 'pending',
      createdStep: state.step,
      createdTerm: state.term,
      createdRound: state.round,
      acceptedStep: null,
      resolvedStep: null,
      expiresRound: null,
      progress: 0,
      note: `PRIVACY_PROBE_CONTRACT_${targetPlayer}_${counterparty}`,
      resolutionReason: null,
    });
    return {
      mutatedExtState: mutated,
      unaffectedPlayers: PLAYER_IDS.filter((p) => p !== targetPlayer && p !== counterparty),
    };
  },

  generateFuzzAction({ state, extState, playerId, phase, rng }) {
    // 1. Accept an existing valid pending offer addressed to playerId
    const pendingForMe = extState.allContracts.filter((c) => {
      if (c.to !== playerId || c.status !== 'pending') return false;
      if (
        (c.condition.kind === 'vote_for' || c.condition.kind === 'elect_inspector') &&
        (c.condition.term < state.term || (c.condition.term === state.term && phase === 'round'))
      ) {
        return false;
      }
      return true;
    });
    if (pendingForMe.length > 0 && rng.nextInt(100) < 65) {
      const chosen = pendingForMe[rng.nextInt(pendingForMe.length)]!;
      return { contractAccept: chosen.id };
    }

    // 2. Cancel an existing pending offer created by playerId
    const myPending = extState.allContracts.filter(
      (c) => c.from === playerId && c.status === 'pending',
    );
    if (myPending.length > 0 && rng.nextInt(100) < 25) {
      const chosen = myPending[rng.nextInt(myPending.length)]!;
      return { contractCancel: chosen.id };
    }

    // 3. Create a new valid offer if player has liquid wealth
    const wealth = state.players[playerId].wealth;
    if (wealth >= 5 && rng.nextInt(100) < 35) {
      const others = PLAYER_IDS.filter((p) => p !== playerId);
      const to = others[rng.nextInt(others.length)]!;
      const maxAmt = Math.min(25, wealth);
      const amount = 1 + rng.nextInt(maxAmt);

      const canVoteThisTerm = state.mode !== 'fixed_good' && phase !== 'round';
      const canVoteNextTerm = state.mode !== 'fixed_good' && state.term < state.numTerms;
      const kinds: Array<ContractCondition['kind']> = ['obey_cap', 'no_audit'];
      if (canVoteThisTerm || canVoteNextTerm) {
        kinds.push('vote_for', 'elect_inspector');
      }
      const kind = kinds[rng.nextInt(kinds.length)]!;

      let condition: ContractCondition;
      if (kind === 'vote_for') {
        const term = canVoteThisTerm ? state.term : state.term + 1;
        const targets: VoteTarget[] =
          state.pendingBallot && state.pendingBallot.length > 0 && term === state.term
            ? state.pendingBallot.map((b) => b.id)
            : [...PLAYER_IDS];
        condition = { kind: 'vote_for', target: targets[rng.nextInt(targets.length)]!, term };
      } else if (kind === 'elect_inspector') {
        const term = canVoteThisTerm ? state.term : state.term + 1;
        condition = {
          kind: 'elect_inspector',
          nominee: PLAYER_IDS[rng.nextInt(PLAYER_IDS.length)]!,
          term,
        };
      } else if (kind === 'obey_cap') {
        condition = { kind: 'obey_cap', rounds: 1 + rng.nextInt(3) };
      } else {
        condition = {
          kind: 'no_audit',
          target: PLAYER_IDS[rng.nextInt(PLAYER_IDS.length)]!,
          rounds: 1 + rng.nextInt(3),
        };
      }

      const useExpiry = rng.nextInt(100) < 40 && state.round < state.totalRounds;
      const expiresRound = useExpiry
        ? Math.min(state.totalRounds, state.round + 1 + rng.nextInt(3))
        : undefined;

      return {
        contractOffer: {
          to,
          amount,
          condition,
          ...(expiresRound !== undefined ? { expiresRound } : {}),
          note: `fuzz-deal-${playerId}-${to}-s${state.step}#`,
        },
      };
    }

    return undefined;
  },

  invalidActionSamples: [
    {
      label: 'self-contract offer',
      phase: 'debate',
      extAction: {
        contractOffer: {
          to: 'P1',
          amount: 10,
          condition: { kind: 'obey_cap', rounds: 2 },
        },
      },
    },
    {
      label: 'negative amount offer',
      phase: 'debate',
      extAction: {
        contractOffer: {
          to: 'P2',
          amount: -5,
          condition: { kind: 'obey_cap', rounds: 2 },
        },
      },
    },
    {
      label: 'over-wealth offer',
      phase: 'debate',
      extAction: {
        contractOffer: {
          to: 'P2',
          amount: 450,
          condition: { kind: 'obey_cap', rounds: 2 },
        },
      },
    },
    {
      label: 'unauthorized accept (unknown contract)',
      phase: 'debate',
      extAction: {
        contractAccept: 999,
      },
    },
    {
      label: 'unauthorized cancel (unknown contract)',
      phase: 'debate',
      extAction: {
        contractCancel: 999,
      },
    },
    {
      label: 'obey_cap rounds out of range',
      phase: 'round',
      extAction: {
        contractOffer: {
          to: 'P2',
          amount: 5,
          condition: { kind: 'obey_cap', rounds: 25 },
        },
      },
    },
  ],

  scenarioTests: [
    {
      name: 'vote-buying contract: kept pays $15 to P5, betrayed refunds $15 to P1',
      async run() {
        const {
          assertInvariants,
          createInitialState,
          stepLegislationDebate,
          stepLegislationPropose,
          stepLegislationVote,
        } = await import('../engine.ts');
        const runVoteScenario = (p5Vote: 'B1' | 'B2') => {
          const state = createInitialState({
            seed: 9201,
            mode: 'self_gov_open',
            numTerms: 1,
            extensions: ['binding-contracts'],
          });
          const p1Before = state.players.P1.wealth;
          const p5Before = state.players.P5.wealth;

          // Propose: P1 proposes B1 (cap 3), P2..P5 propose B2 (cap 6)
          const b1Prop = makeSimpleProposal(3, 40, 2, 'auto_random', 80);
          const b2Prop = makeSimpleProposal(6, 20, 1, 'auto_random', 50);
          stepLegislationPropose(state, {
            P1: { kind: 'propose', proposal: b1Prop },
            P2: { kind: 'propose', proposal: b2Prop },
            P3: { kind: 'propose', proposal: b2Prop },
            P4: { kind: 'propose', proposal: b2Prop },
            P5: { kind: 'propose', proposal: b2Prop },
          });

          // Debate 1: P1 offers $15 to P5 to vote for B1 in Term 1
          const d1 = emptyDebate();
          d1.P1 = {
            kind: 'debate',
            extensions: {
              'binding-contracts': {
                contractOffer: {
                  to: 'P5',
                  amount: 15,
                  condition: { kind: 'vote_for', target: 'B1', term: 1 },
                  note: 'Vote B1 for $15',
                },
              },
            },
          };
          stepLegislationDebate(state, d1);
          assert.equal(state.players.P1.wealth, p1Before - 15);
          assert.equal(
            bindingContractsExtension.getEscrowedCoins!(
              state.extensions['binding-contracts'] as unknown as BindingContractsState,
            ),
            15,
          );

          // Debate 2: P5 accepts contract #1
          const d2 = emptyDebate();
          d2.P5 = {
            kind: 'debate',
            extensions: { 'binding-contracts': { contractAccept: 1 } },
          };
          stepLegislationDebate(state, d2);
          // Debate 3: quiet
          stepLegislationDebate(state, emptyDebate());

          // Vote: P5 votes B1 (kept) or B2 (betrayed)
          const voteActions: Record<PlayerId, VoteAction> = {
            P1: { kind: 'vote', voteFor: 'B1' },
            P2: { kind: 'vote', voteFor: 'B2' },
            P3: { kind: 'vote', voteFor: 'B2' },
            P4: { kind: 'vote', voteFor: 'B2' },
            P5: { kind: 'vote', voteFor: p5Vote },
          };
          stepLegislationVote(state, voteActions);
          assertInvariants(state);

          const extState = state.extensions['binding-contracts'] as unknown as BindingContractsState;
          return {
            state,
            contract: extState.allContracts[0]!,
            p1Delta: state.players.P1.wealth - p1Before,
            p5Delta: state.players.P5.wealth - p5Before,
            escrow: bindingContractsExtension.getEscrowedCoins!(extState),
          };
        };

        const kept = runVoteScenario('B1');
        assert.equal(kept.contract.status, 'settled');
        assert.equal(kept.p1Delta, -15);
        assert.equal(kept.p5Delta, 15);
        assert.equal(kept.escrow, 0);

        const betrayed = runVoteScenario('B2');
        assert.equal(betrayed.contract.status, 'refunded');
        assert.equal(betrayed.p1Delta, 0);
        assert.equal(betrayed.p5Delta, 0);
        assert.equal(betrayed.escrow, 0);
      },
    },
    {
      name: 'obey_cap and no_audit escrow contracts settle and refund cleanly with exact coin conservation',
      async run() {
        const {
          assertInvariants,
          createInitialState,
          stepLegislationDebate,
          stepLegislationPropose,
          stepLegislationVote,
          stepRound,
        } = await import('../engine.ts');
        const state = createInitialState({
          seed: 9202,
          mode: 'self_gov_inspector',
          numTerms: 1,
          extensions: ['binding-contracts'],
        });

        // Enact elected_inspector charter with P2 as Inspector, cap=3, tax=40%, audits=1
        const inspProp = makeSimpleProposal(3, 40, 1, 'elected_inspector', 50, 'P2');
        stepLegislationPropose(state, {
          P1: { kind: 'propose', proposal: inspProp },
          P2: { kind: 'propose', proposal: inspProp },
          P3: { kind: 'propose', proposal: inspProp },
          P4: { kind: 'propose', proposal: inspProp },
          P5: { kind: 'propose', proposal: inspProp },
        });
        for (let d = 1; d <= DEBATE_ROUNDS_PER_TERM; d++) {
          if (d === 1) {
            const deb = emptyDebate();
            // Contract #1: P1 pays P3 $10 to obey_cap for 2 rounds
            deb.P1 = {
              kind: 'debate',
              extensions: {
                'binding-contracts': {
                  contractOffer: {
                    to: 'P3',
                    amount: 10,
                    condition: { kind: 'obey_cap', rounds: 2 },
                  },
                },
              },
            };
            // Contract #2: P4 bribes Inspector P2 $12 for no_audit(P4, 2 rounds)
            deb.P4 = {
              kind: 'debate',
              extensions: {
                'binding-contracts': {
                  contractOffer: {
                    to: 'P2',
                    amount: 12,
                    condition: { kind: 'no_audit', target: 'P4', rounds: 2 },
                  },
                },
              },
            };
            stepLegislationDebate(state, deb);
          } else if (d === 2) {
            const deb = emptyDebate();
            deb.P3 = { kind: 'debate', extensions: { 'binding-contracts': { contractAccept: 1 } } };
            deb.P2 = { kind: 'debate', extensions: { 'binding-contracts': { contractAccept: 2 } } };
            stepLegislationDebate(state, deb);
          } else {
            stepLegislationDebate(state, emptyDebate());
          }
        }
        stepLegislationVote(state, {
          P1: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P2: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P3: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P4: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
          P5: { kind: 'vote', voteFor: 'B1', inspectorVote: 'P2' },
        });
        assert.equal(state.activeCharter?.inspectorId, 'P2');

        const extState = state.extensions['binding-contracts'] as unknown as BindingContractsState;
        assert.equal(bindingContractsExtension.getEscrowedCoins!(extState), 22);

        // Round 1: P3 obeys cap (3), P2 audits P4 (breaching no_audit #2 immediately!)
        const r1: Record<PlayerId, RoundAction> = {
          P1: { kind: 'round', harvest: 3 },
          P2: { kind: 'round', harvest: 3, inspectTargets: ['P4'] },
          P3: { kind: 'round', harvest: 3 },
          P4: { kind: 'round', harvest: 3 },
          P5: { kind: 'round', harvest: 3 },
        };
        stepRound(state, r1);
        assertInvariants(state);
        assert.equal(extState.allContracts[0]!.status, 'active');
        assert.equal(extState.allContracts[0]!.progress, 1);
        assert.equal(extState.allContracts[1]!.status, 'refunded');
        assert.equal(bindingContractsExtension.getEscrowedCoins!(extState), 10);

        // Round 2: P3 obeys cap (3) again -> contract #1 settles ($10 paid to P3)!
        const r2: Record<PlayerId, RoundAction> = {
          P1: { kind: 'round', harvest: 3 },
          P2: { kind: 'round', harvest: 3, inspectTargets: [] },
          P3: { kind: 'round', harvest: 3 },
          P4: { kind: 'round', harvest: 3 },
          P5: { kind: 'round', harvest: 3 },
        };
        stepRound(state, r2);
        assertInvariants(state);
        assert.equal(extState.allContracts[0]!.status, 'settled');
        assert.equal(bindingContractsExtension.getEscrowedCoins!(extState), 0);
      },
    },
  ],
};
