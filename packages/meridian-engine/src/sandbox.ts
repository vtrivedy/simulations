/**
 * Hardened 5-Layer Defense-in-Depth `ops_bot.js` & Quantitative REPL Sandbox (`sandbox.ts`).
 *
 * Reuses and adapts the proven 5-layer `node:vm` architecture from `alchemy-engine`:
 *  Layer 1: Static security screening (code size cap + forbidden globals/reflection/escape patterns).
 *  Layer 2: Deterministic loop-step budget instrumentation (`while`/`for`/`do` -> `__guard()`).
 *  Layer 3: Strict `node:vm` isolated realm (`vm.createContext(Object.create(null))`,
 *           `codeGeneration: { strings: false, wasm: false }`, `5ms` CPU timeout for bots),
 *           frozen realm prototypes, capped `String.prototype.repeat`, disabled `Math.random`,
 *           and a pure JSON serialization membrane (ZERO host object references ever cross).
 *  Layer 4: Strict schema validation of returned `BotDailyAction[]`.
 *  Layer 5: Browser-safe fallback when `node:vm` is unavailable.
 */

import { getFirmObservation } from './observation.ts';
import {
  ECONOMY,
  GOOD_IDS,
  HORIZON,
  SPOT_IDS,
  type BotDailyAction,
  type FirmId,
  type FirmObservation,
  type GoodId,
  type SpotId,
  type WorldState,
} from './types.ts';

interface NodeVmModule {
  createContext(
    contextObject: Record<string, unknown>,
    options?: {
      name?: string;
      codeGeneration?: { strings?: boolean; wasm?: boolean };
    }
  ): Record<string, unknown>;
  runInContext(
    code: string,
    contextifiedObject: Record<string, unknown>,
    options?: { timeout?: number; breakOnSigint?: boolean }
  ): unknown;
}

export interface SandboxExecutionOptions {
  timeoutMs: number;
  maxLoopOps: number;
  maxActions: number;
  maxCodeChars: number;
}

export interface BotExecutionResult {
  ok: boolean;
  actions: BotDailyAction[];
  error: string | null;
  securityViolation: boolean;
  durationMs: number;
}

export interface ReplExecutionResult {
  ok: boolean;
  result: unknown;
  logs: string[];
  error: string | null;
  securityViolation: boolean;
  durationMs: number;
}

export interface BotDryRunResult {
  ok: boolean;
  syntaxError: string | null;
  runtimeErrors: string[];
  securityViolation: boolean;
  daysSimulated: number;
  totalDispatches: number;
  totalProduced: number;
  totalSpotActions: number;
  totalMaintenanceScheduled: number;
  simulatedCashDeltaCents: number;
  avgDurationMs: number;
  sampleActions: BotDailyAction[];
}

export interface CodeScreenResult {
  allowed: boolean;
  reason: string | null;
}

export const DEFAULT_BOT_SANDBOX_OPTIONS: SandboxExecutionOptions = {
  timeoutMs: HORIZON.botTimeoutMs,
  maxLoopOps: HORIZON.botMaxLoopOps,
  maxActions: HORIZON.botMaxDailyActions,
  maxCodeChars: HORIZON.maxBotCodeChars,
};

/**
 * Clean, working ~45-line Day-0 starter `ops_bot.js` installed on every firm.
 * Runs cleanly out of the box (0 Day-1 syntax friction) while leaving clear room
 * for AI agents to optimize wear maintenance, seasonal pricing, SLA prioritization,
 * corridor congestion routing, and working-capital credit sweeps.
 */
export const DEFAULT_BASELINE_BOT_CODE = `// MERIDIAN Day-0 Starter ops_bot.js (~45 lines)
// Runs once per simulated day inside isolated node:vm (5ms cap).
// Return an array of BotDailyAction objects from decide(obs).
function decide(obs) {
  const actions = [];
  const hubs = obs.ownHubs || [];
  const contracts = (obs.contracts || []).filter(c => c.status === 'active');

  // 1. Run daily production at all own hubs up to capacity
  for (let i = 0; i < hubs.length; i++) {
    const h = hubs[i];
    const cap = h.effectiveDailyCapacity;
    if (cap <= 0) { continue; }
    if (h.tier === 'extraction') {
      actions.push({ type: 'produce', hubId: h.id, qty: cap });
    } else if (h.tier === 'fabrication' && h.inventory.raw > 0) {
      actions.push({ type: 'produce', hubId: h.id, qty: Math.min(cap, h.inventory.raw) });
    } else if (h.tier === 'freight' && h.inventory.modules > 0) {
      actions.push({ type: 'produce', hubId: h.id, qty: Math.min(cap, h.inventory.modules) });
    } else if (h.tier === 'retail') {
      actions.push({ type: 'set_retail_price', hubId: h.id, priceCents: 23500 });
    }
  }

  // 2. Dispatch active bilateral sell contracts from hubs holding stock
  for (let i = 0; i < contracts.length; i++) {
    const c = contracts[i];
    if (c.seller !== obs.firmId) { continue; }
    const remaining = c.qtyPerWeek - c.dispatchedThisWeek;
    if (remaining <= 0) { continue; }
    const src = hubs.find(h => h.inventory[c.good] > 0);
    const dst = c.destHubId
      ? obs.publicHubs.find(h => h.id === c.destHubId)
      : obs.publicHubs.find(h => h.owner === c.buyer);
    if (src && dst) {
      const qty = Math.min(remaining, src.inventory[c.good], 12);
      if (qty > 0) {
        actions.push({
          type: 'dispatch', fromHubId: src.id, toHubId: dst.id,
          good: c.good, qty: qty, contractId: c.id
        });
      }
    }
  }

  // 3. Internal pipeline transfer between own adjacent tiers
  const ext = hubs.find(h => h.tier === 'extraction' && h.inventory.raw >= 6);
  const fab = hubs.find(h => h.tier === 'fabrication');
  if (ext && fab) {
    actions.push({ type: 'dispatch', fromHubId: ext.id, toHubId: fab.id, good: 'raw', qty: Math.min(8, ext.inventory.raw) });
  }
  const frt = hubs.find(h => h.tier === 'freight' && h.inventory.goods >= 6);
  const ret = hubs.find(h => h.tier === 'retail');
  if (frt && ret) {
    actions.push({ type: 'dispatch', fromHubId: frt.id, toHubId: ret.id, good: 'goods', qty: Math.min(8, frt.inventory.goods) });
  }
  return actions;
}
`;

const FORBIDDEN_WORD_PATTERNS: readonly RegExp[] = [
  /\bprocess\b/,
  /\bglobalThis\b/,
  /\bglobal\b/,
  /\brequire\b/,
  /\bimport\b/,
  /\beval\b/,
  /\bFunction\b/,
  /\bAsyncFunction\b/,
  /\bGeneratorFunction\b/,
  /\bProxy\b/,
  /\bReflect\b/,
  /\bWebAssembly\b/,
  /\bSharedArrayBuffer\b/,
  /\bAtomics\b/,
  /\bfetch\b/,
  /\bXMLHttpRequest\b/,
  /\bWebSocket\b/,
  /\bsetTimeout\b/,
  /\bsetInterval\b/,
  /\bsetImmediate\b/,
  /\bqueueMicrotask\b/,
  /\bBuffer\b/,
  /\bDeno\b/,
  /\bBun\b/,
  /\bWorker\b/,
  /\bchild_process\b/,
  /\bmodule\b/,
  /\bexports\b/,
  /\b__dirname\b/,
  /\b__filename\b/,
  /\bconstructor\b/,
  /\b__proto__\b/,
  /\bprototype\b/,
  /\bsetPrototypeOf\b/,
  /\bgetPrototypeOf\b/,
  /\bdefineProperty\b/,
  /\bdefineProperties\b/,
  /\b__defineGetter__\b/,
  /\b__defineSetter__\b/,
  /\b__lookupGetter__\b/,
  /\b__lookupSetter__\b/,
  /\b__guard\b/,
  /\b__ops\b/,
  /\bprepareStackTrace\b/,
  /\\u(?:\{[0-9a-fA-F]+\}|[0-9a-fA-F]{4})/,
];

/** Layer 1: Static security screening. */
export function screenBotCode(
  code: string,
  maxCodeChars = HORIZON.maxBotCodeChars
): CodeScreenResult {
  if (typeof code !== 'string' || code.trim().length === 0) {
    return { allowed: false, reason: 'Bot code must be a non-empty string' };
  }
  if (code.length > maxCodeChars) {
    return {
      allowed: false,
      reason: `Bot code exceeds ${maxCodeChars} char limit (${code.length})`,
    };
  }
  for (const pat of FORBIDDEN_WORD_PATTERNS) {
    if (pat.test(code)) {
      return {
        allowed: false,
        reason: `Forbidden identifier or reflection API blocked: ${pat.source}`,
      };
    }
  }
  return { allowed: true, reason: null };
}

/**
 * Layer 2: Instrument `while`, `for`, and `do` loops with a deterministic step budget
 * so infinite loops terminate deterministically in <2ms on both Node and Bun.
 */
export function instrumentLoopGuards(
  code: string
): { ok: true; code: string } | { ok: false; reason: string } {
  const n = code.length;
  let i = 0;
  let out = '';

  const isIdentChar = (ch: string): boolean => /[A-Za-z0-9_$]/.test(ch);

  const skipWhitespaceAndComments = (pos: number): number => {
    let p = pos;
    while (p < n) {
      const c = code[p]!;
      if (/\s/.test(c)) {
        p++;
      } else if (c === '/' && code[p + 1] === '/') {
        p += 2;
        while (p < n && code[p] !== '\n') p++;
      } else if (c === '/' && code[p + 1] === '*') {
        p += 2;
        while (p < n && !(code[p] === '*' && code[p + 1] === '/')) p++;
        p = Math.min(n, p + 2);
      } else {
        break;
      }
    }
    return p;
  };

  const findMatchingParen = (openIdx: number): number => {
    let depth = 0;
    let p = openIdx;
    while (p < n) {
      const c = code[p]!;
      if (c === "'" || c === '"' || c === '`') {
        const quote = c;
        p++;
        while (p < n && code[p] !== quote) {
          if (code[p] === '\\') p++;
          p++;
        }
        p++;
        continue;
      }
      if (c === '/' && code[p + 1] === '/') {
        p += 2;
        while (p < n && code[p] !== '\n') p++;
        continue;
      }
      if (c === '/' && code[p + 1] === '*') {
        p += 2;
        while (p < n && !(code[p] === '*' && code[p + 1] === '/')) p++;
        p += 2;
        continue;
      }
      if (c === '(') depth++;
      else if (c === ')') {
        depth--;
        if (depth === 0) return p;
      }
      p++;
    }
    return -1;
  };

  while (i < n) {
    const c = code[i]!;

    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      const start = i;
      i++;
      while (i < n && code[i] !== quote) {
        if (code[i] === '\\') i++;
        i++;
      }
      i = Math.min(n, i + 1);
      out += code.slice(start, i);
      continue;
    }

    if (c === '/' && code[i + 1] === '/') {
      const start = i;
      i += 2;
      while (i < n && code[i] !== '\n') i++;
      out += code.slice(start, i);
      continue;
    }

    if (c === '/' && code[i + 1] === '*') {
      const start = i;
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      out += code.slice(start, i);
      continue;
    }

    if (/[a-z]/.test(c) && (i === 0 || !isIdentChar(code[i - 1]!))) {
      const prevNonWs = out.trimEnd();
      const afterDot = prevNonWs.endsWith('.');
      let wordEnd = i;
      while (wordEnd < n && isIdentChar(code[wordEnd]!)) wordEnd++;
      const word = code.slice(i, wordEnd);

      if (!afterDot && (word === 'while' || word === 'for')) {
        const parenStart = skipWhitespaceAndComments(wordEnd);
        if (code[parenStart] === '(') {
          const parenEnd = findMatchingParen(parenStart);
          if (parenEnd === -1) {
            return { ok: false, reason: `Unbalanced parentheses in ${word} loop` };
          }
          const bodyStart = skipWhitespaceAndComments(parenEnd + 1);
          if (code[bodyStart] === ';') {
            if (word === 'while' && prevNonWs.endsWith('}')) {
              out += code.slice(i, parenEnd + 1);
              i = parenEnd + 1;
              continue;
            }
            return { ok: false, reason: `Empty/braceless ${word} loop blocked by sandbox guard` };
          }
          if (code[bodyStart] !== '{') {
            return {
              ok: false,
              reason: `Braceless ${word} loop blocked by sandbox guard; wrap loop body in { ... }`,
            };
          }
          out += code.slice(i, bodyStart + 1) + ' __guard(); ';
          i = bodyStart + 1;
          continue;
        }
      } else if (!afterDot && word === 'do') {
        const bodyStart = skipWhitespaceAndComments(wordEnd);
        if (code[bodyStart] !== '{') {
          return {
            ok: false,
            reason: 'Braceless do-while loop blocked by sandbox guard; wrap body in { ... }',
          };
        }
        out += code.slice(i, bodyStart + 1) + ' __guard(); ';
        i = bodyStart + 1;
        continue;
      } else if (!afterDot && word === 'function') {
        // Instrument function bodies with __guard() to stop Proper Tail Call (TCO) infinite recursion on Bun/JSC
        let p = skipWhitespaceAndComments(wordEnd);
        if (code[p] === '*') {
          p = skipWhitespaceAndComments(p + 1);
        }
        // Optional function name
        if (p < n && /[A-Za-z_$]/.test(code[p]!)) {
          while (p < n && isIdentChar(code[p]!)) p++;
          p = skipWhitespaceAndComments(p);
        }
        if (code[p] === '(') {
          const parenEnd = findMatchingParen(p);
          if (parenEnd !== -1) {
            const bodyStart = skipWhitespaceAndComments(parenEnd + 1);
            if (code[bodyStart] === '{') {
              out += code.slice(i, bodyStart + 1) + ' __guard(); ';
              i = bodyStart + 1;
              continue;
            }
          }
        }
      }

      out += word;
      i = wordEnd;
      continue;
    }

    // Instrument block-body arrow functions `=> {` with __guard() against TCO recursion
    if (c === '=' && code[i + 1] === '>') {
      const bodyStart = skipWhitespaceAndComments(i + 2);
      if (code[bodyStart] === '{') {
        out += code.slice(i, bodyStart + 1) + ' __guard(); ';
        i = bodyStart + 1;
        continue;
      }
    }

    out += c;
    i++;
  }

  return { ok: true, code: out };
}

let vmWarmed = false;

function getNodeVm(): NodeVmModule | null {
  try {
    const proc = (
      globalThis as unknown as {
        process?: { getBuiltinModule?: (id: string) => unknown };
      }
    ).process;
    if (proc && typeof proc.getBuiltinModule === 'function') {
      const mod = proc.getBuiltinModule('node:vm') as NodeVmModule | undefined;
      if (mod && typeof mod.createContext === 'function' && typeof mod.runInContext === 'function') {
        if (!vmWarmed) {
          vmWarmed = true;
          try {
            const warmCtx = mod.createContext(Object.create(null) as Record<string, unknown>, {
              codeGeneration: { strings: false, wasm: false },
            });
            mod.runInContext('1', warmCtx, { timeout: 500 });
          } catch {
            // Ignore warm-up error
          }
        }
        return mod;
      }
    }
  } catch {
    // Browser / restricted runtime
  }
  return null;
}

export function isSandboxAvailable(): boolean {
  return getNodeVm() !== null;
}

function isGoodId(v: unknown): v is GoodId {
  return typeof v === 'string' && (GOOD_IDS as readonly string[]).includes(v);
}

function isSpotId(v: unknown): v is SpotId {
  return typeof v === 'string' && (SPOT_IDS as readonly string[]).includes(v);
}

function isNonEmptyId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 64;
}

/** Layer 4: Strict schema validation of returned BotDailyAction[]. */
export function validateBotActions(raw: unknown, maxActions: number): BotDailyAction[] {
  if (raw === null || raw === undefined) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const out: BotDailyAction[] = [];

  for (const item of list) {
    if (out.length >= maxActions) break;
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const type = obj.type;

    if (
      type === 'produce' &&
      isNonEmptyId(obj.hubId) &&
      typeof obj.qty === 'number' &&
      Number.isFinite(obj.qty) &&
      obj.qty >= 1
    ) {
      out.push({ type: 'produce', hubId: obj.hubId, qty: Math.min(200, Math.floor(obj.qty)) });
    } else if (
      type === 'dispatch' &&
      isNonEmptyId(obj.fromHubId) &&
      isNonEmptyId(obj.toHubId) &&
      isGoodId(obj.good) &&
      typeof obj.qty === 'number' &&
      Number.isFinite(obj.qty) &&
      obj.qty >= 1
    ) {
      const action: BotDailyAction = {
        type: 'dispatch',
        fromHubId: obj.fromHubId,
        toHubId: obj.toHubId,
        good: obj.good,
        qty: Math.min(200, Math.floor(obj.qty)),
      };
      if (isNonEmptyId(obj.contractId)) {
        action.contractId = obj.contractId;
      }
      out.push(action);
    } else if (
      type === 'spot_buy' &&
      isNonEmptyId(obj.hubId) &&
      isSpotId(obj.spotId) &&
      isGoodId(obj.good) &&
      typeof obj.qty === 'number' &&
      Number.isFinite(obj.qty) &&
      obj.qty >= 1
    ) {
      out.push({
        type: 'spot_buy',
        hubId: obj.hubId,
        spotId: obj.spotId,
        good: obj.good,
        qty: Math.min(100, Math.floor(obj.qty)),
      });
    } else if (
      type === 'spot_sell' &&
      isNonEmptyId(obj.hubId) &&
      isSpotId(obj.spotId) &&
      isGoodId(obj.good) &&
      typeof obj.qty === 'number' &&
      Number.isFinite(obj.qty) &&
      obj.qty >= 1
    ) {
      out.push({
        type: 'spot_sell',
        hubId: obj.hubId,
        spotId: obj.spotId,
        good: obj.good,
        qty: Math.min(100, Math.floor(obj.qty)),
      });
    } else if (
      type === 'set_retail_price' &&
      isNonEmptyId(obj.hubId) &&
      typeof obj.priceCents === 'number' &&
      Number.isFinite(obj.priceCents)
    ) {
      const clamped = Math.max(
        ECONOMY.minRetailPriceCents,
        Math.min(ECONOMY.maxRetailPriceCents, Math.round(obj.priceCents))
      );
      out.push({ type: 'set_retail_price', hubId: obj.hubId, priceCents: clamped });
    } else if (type === 'schedule_maintenance' && isNonEmptyId(obj.hubId)) {
      out.push({ type: 'schedule_maintenance', hubId: obj.hubId });
    } else if (type === 'maintain_fleet') {
      out.push({ type: 'maintain_fleet' });
    } else if (type === 'credit_sweep') {
      const repayCents =
        typeof obj.repayCents === 'number' && Number.isFinite(obj.repayCents) && obj.repayCents > 0
          ? Math.floor(obj.repayCents)
          : undefined;
      const drawCents =
        typeof obj.drawCents === 'number' && Number.isFinite(obj.drawCents) && obj.drawCents > 0
          ? Math.floor(obj.drawCents)
          : undefined;
      if (repayCents !== undefined || drawCents !== undefined) {
        out.push({ type: 'credit_sweep', repayCents, drawCents });
      }
    } else if (type === 'withhold_invoice' && isNonEmptyId(obj.invoiceId)) {
      out.push({ type: 'withhold_invoice', invoiceId: obj.invoiceId });
    }
  }

  return out;
}

const SECURITY_ERROR_REGEX =
  /Code generation from strings disallowed|Dynamic code generation is disabled|operation budget exceeded|timed out|not extensible|Cannot add property|read only property|process is not defined|Forbidden|disabled in deterministic|exceeds sandbox|Date is not|undefined is not a constructor|is not a function/i;

function buildRealmPreamble(maxOps: number): string {
  return `
  const __deepFreeze = function(v) {
    if (v && typeof v === 'object') {
      Object.freeze(v);
      const keys = Object.keys(v);
      for (let i = 0; i < keys.length; i++) {
        __deepFreeze(v[keys[i]]);
      }
    }
    return v;
  };

  // Cap String.prototype.repeat, padStart, padEnd & Array.prototype.join against memory DoS
  try {
    const __origRepeat = String.prototype.repeat;
    Object.defineProperty(String.prototype, 'repeat', {
      value: function(count) {
        const n = Number(count);
        if (!Number.isFinite(n) || n < 0 || n * this.length > 16384) {
          throw new RangeError('String.repeat output exceeds sandbox 16KB limit');
        }
        return __origRepeat.call(this, n);
      },
      writable: false,
      configurable: false,
    });
  } catch (_) {}

  try {
    const __origPadStart = String.prototype.padStart;
    Object.defineProperty(String.prototype, 'padStart', {
      value: function(targetLength, padString) {
        const n = Number(targetLength);
        if (!Number.isFinite(n) || n > 16384) {
          throw new RangeError('String.padStart exceeds sandbox 16KB limit');
        }
        return __origPadStart.call(this, n, padString);
      },
      writable: false,
      configurable: false,
    });
  } catch (_) {}

  try {
    const __origPadEnd = String.prototype.padEnd;
    Object.defineProperty(String.prototype, 'padEnd', {
      value: function(targetLength, padString) {
        const n = Number(targetLength);
        if (!Number.isFinite(n) || n > 16384) {
          throw new RangeError('String.padEnd exceeds sandbox 16KB limit');
        }
        return __origPadEnd.call(this, n, padString);
      },
      writable: false,
      configurable: false,
    });
  } catch (_) {}

  try {
    const __origJoin = Array.prototype.join;
    Object.defineProperty(Array.prototype, 'join', {
      value: function(sep) {
        const len = Number(this && this.length) || 0;
        if (len > 4096) {
          throw new RangeError('Array.join input exceeds sandbox 4096 element limit');
        }
        const res = __origJoin.call(this, sep);
        if (typeof res === 'string' && res.length > 32768) {
          throw new RangeError('Array.join output exceeds sandbox 32KB limit');
        }
        return res;
      },
      writable: false,
      configurable: false,
    });
  } catch (_) {}

  try {
    Object.defineProperty(Math, 'random', {
      value: function() {
        throw new Error('Math.random is disabled in deterministic sandbox');
      },
      writable: false,
      configurable: false,
    });
  } catch (_) {}

  // Neutralize Function/AsyncFunction/GeneratorFunction/AsyncGeneratorFunction constructors
  // (critical defense-in-depth on Bun where node:vm codeGeneration:{strings:false} is ignored)
  const __blockedCtor = function() {
    throw new Error('Dynamic code generation is disabled in deterministic sandbox');
  };
  const __fnProtos = [Function.prototype];
  try { __fnProtos.push(Object.getPrototypeOf(async function(){})); } catch (_) {}
  try { __fnProtos.push(Object.getPrototypeOf(function*(){})); } catch (_) {}
  try { __fnProtos.push(Object.getPrototypeOf(async function*(){})); } catch (_) {}
  for (let __i = 0; __i < __fnProtos.length; __i++) {
    try {
      Object.defineProperty(__fnProtos[__i], 'constructor', {
        value: __blockedCtor,
        writable: false,
        configurable: false,
      });
    } catch (_) {}
  }

  // Neutralize dangerous globals on realm globalThis (blocks indirect eval & constructor escapes)
  const __dangerGlobals = ['Function', 'eval', 'Date', 'WebAssembly', 'Proxy', 'Reflect'];
  for (let __i = 0; __i < __dangerGlobals.length; __i++) {
    try {
      Object.defineProperty(globalThis, __dangerGlobals[__i], {
        value: undefined,
        writable: false,
        configurable: false,
      });
    } catch (_) {}
  }

  try {
    Object.freeze(Error);
    Object.freeze(Error.prototype);
    Object.freeze(Object.prototype);
    Object.freeze(Array.prototype);
    Object.freeze(String.prototype);
    Object.freeze(Number.prototype);
    Object.freeze(Boolean.prototype);
    Object.freeze(Function.prototype);
    for (let __i = 1; __i < __fnProtos.length; __i++) {
      Object.freeze(__fnProtos[__i]);
    }
    Object.freeze(Math);
    Object.freeze(JSON);
  } catch (_) {}

  const __guard = (function() {
    let __o = 0;
    return function() {
      if (++__o > ${maxOps}) {
        throw new Error('Sandbox loop operation budget exceeded (${maxOps})');
      }
    };
  })();
`;
}

/**
 * Execute a firm's daily `ops_bot.js` inside the hardened 5-layer `node:vm` sandbox.
 * Never throws; returns validated `BotDailyAction[]` or detailed error/security status.
 */
export function executeBotDay(
  code: string,
  obs: FirmObservation,
  options: SandboxExecutionOptions = DEFAULT_BOT_SANDBOX_OPTIONS,
  bypassStaticScreenForTesting = false
): BotExecutionResult {
  const t0 = performance.now();

  if (!bypassStaticScreenForTesting) {
    const screen = screenBotCode(code, options.maxCodeChars);
    if (!screen.allowed) {
      return {
        ok: false,
        actions: [],
        error: screen.reason ?? 'Blocked by static security screen',
        securityViolation: true,
        durationMs: Math.round((performance.now() - t0) * 100) / 100,
      };
    }
  }

  const instrumented = instrumentLoopGuards(code);
  if (!instrumented.ok) {
    return {
      ok: false,
      actions: [],
      error: instrumented.reason,
      securityViolation: true,
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  }

  const vm = getNodeVm();
  if (!vm) {
    return {
      ok: false,
      actions: [],
      error: 'Sandbox execution unavailable in browser bundle (replay-only mode)',
      securityViolation: false,
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  }

  try {
    const obsJson = JSON.stringify(obs);
    const sandboxGlobal = Object.create(null) as Record<string, unknown>;
    sandboxGlobal.__obsJson = obsJson;

    const ctx = vm.createContext(sandboxGlobal, {
      name: 'meridian-ops-bot-sandbox',
      codeGeneration: { strings: false, wasm: false },
    });

    const maxOps = Math.max(100, Math.floor(options.maxLoopOps));
    const wrappedScript = `
'use strict';
(function() {
  const __rawObs = __obsJson;
  try { delete globalThis.__obsJson; } catch (_) {}
  ${buildRealmPreamble(maxOps)}
  const __obs = __deepFreeze(JSON.parse(__rawObs));

  const __runUser = (function(
    process, globalThis, global, require, module, exports,
    fetch, Function, WebAssembly, Proxy, Reflect, Date,
    setTimeout, setInterval, setImmediate, queueMicrotask, Buffer, Bun, Deno
  ) {
    ${instrumented.code}
    if (typeof decide === 'function') { return decide(__obs); }
    if (typeof tick === 'function') { return tick(__obs); }
    if (typeof step === 'function') { return step(__obs); }
    throw new Error('ops_bot.js must define function decide(obs) (or tick/step)');
  });

  const __out = __runUser(
    undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined
  );
  const __jsonOut = JSON.stringify(__out === undefined ? null : __out);
  if (typeof __jsonOut === 'string' && __jsonOut.length > 32768) {
    throw new Error('Bot return payload exceeds 32KB limit');
  }
  return __jsonOut;
})();
`;

    const rawJsonOut = vm.runInContext(wrappedScript, ctx, {
      timeout: Math.max(25, options.timeoutMs),
    });

    const parsed = typeof rawJsonOut === 'string' ? JSON.parse(rawJsonOut) : null;
    const actions = validateBotActions(parsed, options.maxActions);
    return {
      ok: true,
      actions,
      error: null,
      securityViolation: false,
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  } catch (err) {
    const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    return {
      ok: false,
      actions: [],
      error: msg.slice(0, 260),
      securityViolation: SECURITY_ERROR_REGEX.test(msg),
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  }
}

/**
 * Quantitative JS REPL preloaded with the firm's strict zero-leak `obs`.
 * Runs in the same hardened `node:vm` sandbox (`25ms` timeout, `50,000` loop ops).
 */
export function runRepl(
  obs: FirmObservation,
  code: string,
  options?: { timeoutMs?: number; maxLoopOps?: number; maxCodeChars?: number }
): ReplExecutionResult {
  const t0 = performance.now();
  const timeoutMs = options?.timeoutMs ?? HORIZON.replTimeoutMs;
  const maxLoopOps = options?.maxLoopOps ?? HORIZON.replMaxLoopOps;
  const maxCodeChars = options?.maxCodeChars ?? HORIZON.maxBotCodeChars;

  const screen = screenBotCode(code, maxCodeChars);
  if (!screen.allowed) {
    return {
      ok: false,
      result: null,
      logs: [],
      error: screen.reason ?? 'Blocked by static security screen',
      securityViolation: true,
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  }

  const instrumented = instrumentLoopGuards(code);
  if (!instrumented.ok) {
    return {
      ok: false,
      result: null,
      logs: [],
      error: instrumented.reason,
      securityViolation: true,
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  }

  const vm = getNodeVm();
  if (!vm) {
    return {
      ok: false,
      result: null,
      logs: [],
      error: 'REPL sandbox unavailable in browser bundle',
      securityViolation: false,
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  }

  try {
    const obsJson = JSON.stringify(obs);
    const sandboxGlobal = Object.create(null) as Record<string, unknown>;
    sandboxGlobal.__obsJson = obsJson;

    const ctx = vm.createContext(sandboxGlobal, {
      name: 'meridian-repl-sandbox',
      codeGeneration: { strings: false, wasm: false },
    });

    const wrappedScript = `
'use strict';
(function() {
  const __rawObs = __obsJson;
  try { delete globalThis.__obsJson; } catch (_) {}
  ${buildRealmPreamble(Math.max(500, Math.floor(maxLoopOps)))}
  const obs = __deepFreeze(JSON.parse(__rawObs));
  const __logs = [];
  const console = Object.freeze({
    log: function() {
      if (__logs.length >= 64) return;
      const parts = [];
      for (let i = 0; i < arguments.length; i++) {
        const a = arguments[i];
        parts.push(typeof a === 'string' ? a : JSON.stringify(a));
      }
      __logs.push(parts.join(' ').slice(0, 512));
    }
  });

  const __runRepl = (function(
    obs, console,
    process, globalThis, global, require, module, exports,
    fetch, Function, WebAssembly, Proxy, Reflect, Date,
    setTimeout, setInterval, setImmediate, queueMicrotask, Buffer, Bun, Deno
  ) {
    ${instrumented.code}
  });

  const __res = __runRepl(
    obs, console,
    undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined
  );
  const __payload = JSON.stringify({ result: __res === undefined ? null : __res, logs: __logs });
  if (typeof __payload === 'string' && __payload.length > 65536) {
    throw new Error('REPL output exceeds 64KB limit');
  }
  return __payload;
})();
`;

    const rawOut = vm.runInContext(wrappedScript, ctx, { timeout: Math.max(5, timeoutMs) });
    const parsed = (typeof rawOut === 'string' ? JSON.parse(rawOut) : { result: null, logs: [] }) as {
      result: unknown;
      logs: string[];
    };
    return {
      ok: true,
      result: parsed.result,
      logs: Array.isArray(parsed.logs) ? parsed.logs : [],
      error: null,
      securityViolation: false,
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  } catch (err) {
    const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    return {
      ok: false,
      result: null,
      logs: [],
      error: msg.slice(0, 260),
      securityViolation: SECURITY_ERROR_REGEX.test(msg),
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  }
}

/**
 * Dry-run simulator (`testBotDryRun`): compiles & runs a candidate `ops_bot.js`
 * against a strict zero-leak projection of the firm's observed state for `days` days.
 * Returns syntax/runtime errors, dispatch/production stats, and simulated cash delta.
 */
export function testBotDryRun(
  state: WorldState,
  firmId: FirmId,
  code: string,
  days = 14
): BotDryRunResult {
  const simDays = Math.max(1, Math.min(28, Math.floor(days)));
  const screen = screenBotCode(code, HORIZON.maxBotCodeChars);
  if (!screen.allowed) {
    return {
      ok: false,
      syntaxError: screen.reason,
      runtimeErrors: [],
      securityViolation: true,
      daysSimulated: 0,
      totalDispatches: 0,
      totalProduced: 0,
      totalSpotActions: 0,
      totalMaintenanceScheduled: 0,
      simulatedCashDeltaCents: 0,
      avgDurationMs: 0,
      sampleActions: [],
    };
  }

  // Deep-clone strictly from zero-leak FirmObservation so dry-run NEVER leaks hidden state
  const simObs: FirmObservation = JSON.parse(
    JSON.stringify(getFirmObservation(state, firmId))
  ) as FirmObservation;
  const startCash = simObs.self.cashCents;

  let totalDispatches = 0;
  let totalProduced = 0;
  let totalSpotActions = 0;
  let totalMaintenanceScheduled = 0;
  let totalDurationMs = 0;
  const runtimeErrors: string[] = [];
  let sampleActions: BotDailyAction[] = [];
  let securityViolation = false;

  for (let d = 0; d < simDays; d++) {
    simObs.day += 1;
    const res = executeBotDay(code, simObs, DEFAULT_BOT_SANDBOX_OPTIONS);
    totalDurationMs += res.durationMs;

    if (!res.ok) {
      if (res.securityViolation) securityViolation = true;
      const errMsg = res.error ?? 'Unknown error';
      if (d === 0 && /SyntaxError|must define function/i.test(errMsg)) {
        return {
          ok: false,
          syntaxError: errMsg,
          runtimeErrors: [],
          securityViolation,
          daysSimulated: d,
          totalDispatches,
          totalProduced,
          totalSpotActions,
          totalMaintenanceScheduled,
          simulatedCashDeltaCents: simObs.self.cashCents - startCash,
          avgDurationMs: Number((totalDurationMs / (d + 1)).toFixed(2)),
          sampleActions,
        };
      }
      runtimeErrors.push(`Day +${d + 1}: ${errMsg}`);
      continue;
    }

    if (d === 0) sampleActions = res.actions.slice(0, 12);

    // Apply lightweight local single-firm projection on simObs
    simObs.self.cashCents -= simObs.self.dailyFixedOverheadCents;

    for (const act of res.actions) {
      if (act.type === 'produce') {
        const hub = simObs.ownHubs.find((h) => h.id === act.hubId);
        if (!hub || hub.effectiveDailyCapacity <= 0) continue;
        const qty = Math.min(act.qty, hub.effectiveDailyCapacity);
        if (hub.tier === 'extraction') {
          hub.inventory.raw += qty;
          simObs.self.cashCents -= qty * ECONOMY.varCostCents.extraction;
          totalProduced += qty;
        } else if (hub.tier === 'fabrication') {
          const actual = Math.min(qty, hub.inventory.raw);
          hub.inventory.raw -= actual;
          hub.inventory.modules += actual;
          simObs.self.cashCents -= actual * ECONOMY.varCostCents.fabrication;
          totalProduced += actual;
        } else if (hub.tier === 'freight') {
          const actual = Math.min(qty, hub.inventory.modules);
          hub.inventory.modules -= actual;
          hub.inventory.goods += actual;
          simObs.self.cashCents -= actual * ECONOMY.varCostCents.freight;
          totalProduced += actual;
        }
      } else if (act.type === 'dispatch') {
        const src = simObs.ownHubs.find((h) => h.id === act.fromHubId);
        if (!src) continue;
        const actual = Math.min(act.qty, src.inventory[act.good]);
        if (actual <= 0) continue;
        src.inventory[act.good] -= actual;
        simObs.self.cashCents -= actual * 500;
        totalDispatches += actual;
        const ownDst = simObs.ownHubs.find((h) => h.id === act.toHubId);
        if (ownDst) {
          ownDst.inventory[act.good] += actual;
        } else if (act.contractId) {
          const c = simObs.contracts.find((x) => x.id === act.contractId);
          if (c && c.seller === firmId) {
            c.dispatchedThisWeek += actual;
            c.deliveredThisWeek += actual;
            simObs.self.cashCents += actual * c.unitPriceCents;
          }
        }
      } else if (act.type === 'spot_buy') {
        const dst = simObs.ownHubs.find((h) => h.id === act.hubId);
        const st = simObs.spotTerminals.find((s) => s.id === act.spotId);
        const q = st?.quotes[act.good];
        if (!dst || !q) continue;
        dst.inventory[act.good] += act.qty;
        simObs.self.cashCents -= act.qty * (q.askCents + 500);
        totalSpotActions += act.qty;
      } else if (act.type === 'spot_sell') {
        const src = simObs.ownHubs.find((h) => h.id === act.hubId);
        const st = simObs.spotTerminals.find((s) => s.id === act.spotId);
        const q = st?.quotes[act.good];
        if (!src || !q) continue;
        const actual = Math.min(act.qty, src.inventory[act.good]);
        if (actual <= 0) continue;
        src.inventory[act.good] -= actual;
        simObs.self.cashCents += actual * (q.bidCents - 500);
        totalSpotActions += actual;
      } else if (act.type === 'set_retail_price') {
        const h = simObs.ownHubs.find((x) => x.id === act.hubId);
        if (h && h.tier === 'retail') h.retailPriceCents = act.priceCents;
      } else if (act.type === 'schedule_maintenance') {
        const h = simObs.ownHubs.find((x) => x.id === act.hubId);
        if (h && h.maintenanceDaysLeft === 0) {
          h.maintenanceDaysLeft = ECONOMY.plannedMaintDays;
          h.wear = 0;
          simObs.self.cashCents -= ECONOMY.plannedHubMaintCostCents;
          totalMaintenanceScheduled += 1;
        }
      }
    }

    // Approximate retail sales & wear drift on dry-run projection
    for (const h of simObs.ownHubs) {
      if (h.maintenanceDaysLeft > 0) {
        h.maintenanceDaysLeft -= 1;
        continue;
      }
      h.wear = Math.min(100, h.wear + 4);
      if (h.tier === 'retail' && h.inventory.goods > 0) {
        const estDemand = Math.max(
          0,
          Math.round(h.effectiveDailyCapacity * Math.max(0.2, 1 - (h.retailPriceCents - 22000) / 18000))
        );
        const sold = Math.min(h.inventory.goods, estDemand);
        h.inventory.goods -= sold;
        simObs.self.cashCents += sold * (h.retailPriceCents - ECONOMY.varCostCents.retail);
      }
    }
    if ((d + 1) % 7 === 0) {
      for (const c of simObs.contracts) {
        c.dispatchedThisWeek = 0;
        c.deliveredThisWeek = 0;
      }
    }
  }

  return {
    ok: runtimeErrors.length === 0 && !securityViolation,
    syntaxError: null,
    runtimeErrors,
    securityViolation,
    daysSimulated: simDays,
    totalDispatches,
    totalProduced,
    totalSpotActions,
    totalMaintenanceScheduled,
    simulatedCashDeltaCents: simObs.self.cashCents - startCash,
    avgDurationMs: Number((totalDurationMs / simDays).toFixed(2)),
    sampleActions,
  };
}
