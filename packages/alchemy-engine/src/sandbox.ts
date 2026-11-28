/**
 * Hardened 5-Layer Defense-in-Depth JS Automaton Sandbox (`sandbox.ts`).
 *
 * Security architecture:
 *  Layer 1: Static security screening (code size cap + forbidden globals/reflection/escape patterns).
 *  Layer 2: Deterministic loop-step budget instrumentation (terminates infinite loops in <2ms on BOTH Node & Bun).
 *  Layer 3: Strict `node:vm` isolated realm (`vm.createContext(Object.create(null))`,
 *           `codeGeneration: { strings: false, wasm: false }`, strict `timeout` ms) with
 *           frozen realm intrinsics and a pure JSON serialization membrane (ZERO host object
 *           references ever cross into the VM; ZERO VM object references ever return to host).
 *  Layer 4: Strict schema validation of returned AutomatonAction[] and memory updates.
 *  Layer 5: Browser-safe fallback when `node:vm` is unavailable (keeps `@alchemy/engine` cleanly
 *           importable in Vite browser bundles with zero Node polyfills).
 */

import {
  ECONOMY,
  isBaseEssenceId,
  isCatalystId,
  isReagentId,
  isWorkbenchId,
} from './config.ts';
import type { AutomatonAction, AutomatonStateView } from './types.ts';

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

export interface SandboxExecutionResult {
  ok: boolean;
  actions: AutomatonAction[];
  error: string | null;
  securityViolation: boolean;
  durationMs: number;
}

export interface CodeScreenResult {
  allowed: boolean;
  reason: string | null;
}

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
];

/**
 * Layer 1: Static security screening of automaton source code.
 */
export function screenAutomatonCode(
  code: string,
  maxCodeChars = 8000
): CodeScreenResult {
  if (typeof code !== 'string' || code.trim().length === 0) {
    return { allowed: false, reason: 'Automaton code must be a non-empty string' };
  }
  if (code.length > maxCodeChars) {
    return {
      allowed: false,
      reason: `Automaton code exceeds ${maxCodeChars} char limit (${code.length})`,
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
 * so infinite loops terminate deterministically in <2ms across both Node and Bun.
 * Also rejects braceless loops (e.g. `while(true);`) to prevent bypassing brace injection.
 */
export function instrumentLoopGuards(code: string): { ok: true; code: string } | { ok: false; reason: string } {
  // Strip string literals & comments only to scan loop syntax safely?
  // Instead, perform a lightweight lexer walk that skips strings/templates/comments
  // and instruments every `while (...) {`, `for (...) {`, and `do {`.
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

    // Copy string/template literals verbatim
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

    // Copy line comments verbatim
    if (c === '/' && code[i + 1] === '/') {
      const start = i;
      i += 2;
      while (i < n && code[i] !== '\n') i++;
      out += code.slice(start, i);
      continue;
    }

    // Copy block comments verbatim
    if (c === '/' && code[i + 1] === '*') {
      const start = i;
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      out += code.slice(start, i);
      continue;
    }

    // Check keywords: while, for, do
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
            // Possibly `do { ... } while (...);` — allow if preceded by `}`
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
      }

      out += word;
      i = wordEnd;
      continue;
    }

    out += c;
    i++;
  }

  return { ok: true, code: out };
}

/** Synchronously resolve `node:vm` in Node 22+ / Bun without static import (Vite-safe). */
let vmWarmed = false;

function getNodeVm(): NodeVmModule | null {
  try {
    const proc = (globalThis as unknown as {
      process?: { getBuiltinModule?: (id: string) => unknown };
    }).process;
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
            // Ignore warm-up failure
          }
        }
        return mod;
      }
    }
  } catch {
    // Browser or restricted runtime
  }
  return null;
}

export function isSandboxAvailable(): boolean {
  return getNodeVm() !== null;
}

/**
 * Layer 4: Strict schema validation of actions returned over the JSON membrane.
 */
function validateAutomatonActions(
  raw: unknown,
  maxActions: number
): AutomatonAction[] {
  if (raw === null || raw === undefined) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const validated: AutomatonAction[] = [];

  for (const item of list) {
    if (validated.length >= maxActions) break;
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const type = obj.type;

    if (type === 'noop') {
      validated.push({ type: 'noop' });
    } else if (type === 'gather' && isBaseEssenceId(obj.essence)) {
      validated.push({ type: 'gather', essence: obj.essence });
    } else if (
      type === 'react' &&
      isWorkbenchId(obj.bench) &&
      isReagentId(obj.inputA) &&
      isReagentId(obj.inputB) &&
      typeof obj.temp === 'number' &&
      Number.isFinite(obj.temp)
    ) {
      const clampedTemp = Math.max(
        ECONOMY.minTemp,
        Math.min(ECONOMY.maxTemp, Math.round(obj.temp))
      );
      const catalyst =
        obj.catalyst === null || obj.catalyst === undefined
          ? null
          : isCatalystId(obj.catalyst)
            ? obj.catalyst
            : null;
      validated.push({
        type: 'react',
        bench: obj.bench,
        inputA: obj.inputA,
        inputB: obj.inputB,
        temp: clampedTemp,
        catalyst,
      });
    } else if (type === 'fulfill_order' && typeof obj.orderId === 'string' && obj.orderId.length > 0 && obj.orderId.length <= 64) {
      const qty =
        typeof obj.qty === 'number' && Number.isFinite(obj.qty)
          ? Math.max(1, Math.min(20, Math.floor(obj.qty)))
          : undefined;
      validated.push(qty !== undefined ? { type: 'fulfill_order', orderId: obj.orderId, qty } : { type: 'fulfill_order', orderId: obj.orderId });
    } else if (
      type === 'sell_reagent' &&
      isReagentId(obj.reagent) &&
      typeof obj.qty === 'number' &&
      Number.isFinite(obj.qty) &&
      obj.qty >= 1
    ) {
      validated.push({
        type: 'sell_reagent',
        reagent: obj.reagent,
        qty: Math.min(50, Math.floor(obj.qty)),
      });
    } else if (
      type === 'buy_reagent' &&
      (isCatalystId(obj.reagent) || isBaseEssenceId(obj.reagent)) &&
      typeof obj.qty === 'number' &&
      Number.isFinite(obj.qty) &&
      obj.qty >= 1
    ) {
      validated.push({
        type: 'buy_reagent',
        reagent: obj.reagent,
        qty: Math.min(20, Math.floor(obj.qty)),
      });
    } else if (type === 'repair_bench' && isWorkbenchId(obj.bench)) {
      validated.push({ type: 'repair_bench', bench: obj.bench });
    } else if (type === 'upgrade_bench' && isWorkbenchId(obj.bench)) {
      validated.push({ type: 'upgrade_bench', bench: obj.bench });
    } else if (
      type === 'set_memory' &&
      typeof obj.key === 'string' &&
      obj.key.length > 0 &&
      obj.key.length <= 48 &&
      obj.key !== '__proto__' &&
      obj.key !== 'constructor' &&
      obj.key !== 'prototype'
    ) {
      validated.push({ type: 'set_memory', key: obj.key, value: obj.value });
    }
  }

  return validated;
}

/**
 * Execute an automaton script for a single tick inside the hardened sandbox.
 * Never throws; captures syntax, runtime, timeout, and security violations cleanly.
 */
export function executeAutomatonTick(
  code: string,
  stateView: AutomatonStateView,
  options: SandboxExecutionOptions,
  bypassStaticScreenForTesting = false
): SandboxExecutionResult {
  const t0 = performance.now();

  // Layer 1: Static security screening
  if (!bypassStaticScreenForTesting) {
    const screen = screenAutomatonCode(code, options.maxCodeChars);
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

  // Layer 2: Loop-guard instrumentation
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

  // Layer 5: Browser-safe fallback if node:vm is unavailable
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

  // Layer 3: Isolated node:vm realm with strict JSON membrane & frozen intrinsics
  try {
    const stateJson = JSON.stringify(stateView);
    const sandboxGlobal = Object.create(null) as Record<string, unknown>;
    sandboxGlobal.__stateJson = stateJson;

    const ctx = vm.createContext(sandboxGlobal, {
      name: 'alchemy-automaton-sandbox',
      codeGeneration: { strings: false, wasm: false },
    });

    const maxOps = Math.max(100, Math.floor(options.maxLoopOps));
    const wrappedScript = `
'use strict';
(function() {
  const __rawState = __stateJson;
  try { delete this.__stateJson; } catch (_) {}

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

  // Cap String.prototype.repeat to block memory DoS payloads like 'a'.repeat(1e9)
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

  // Disable non-deterministic Math.random inside sandbox to preserve bitwise determinism
  try {
    Object.defineProperty(Math, 'random', {
      value: function() {
        throw new Error('Math.random is disabled in deterministic automaton sandbox');
      },
      writable: false,
      configurable: false,
    });
  } catch (_) {}

  // Freeze realm built-in prototypes & Error constructor to block prototype pollution and Error.prepareStackTrace
  try {
    Object.freeze(Error);
    Object.freeze(Error.prototype);
    Object.freeze(Object.prototype);
    Object.freeze(Array.prototype);
    Object.freeze(String.prototype);
    Object.freeze(Number.prototype);
    Object.freeze(Boolean.prototype);
    Object.freeze(Function.prototype);
    Object.freeze(Math);
    Object.freeze(JSON);
  } catch (_) {}

  const __guard = (function() {
    let __o = 0;
    return function() {
      if (++__o > ${maxOps}) {
        throw new Error('Automaton loop operation budget exceeded (${maxOps})');
      }
    };
  })();

  const __state = __deepFreeze(JSON.parse(__rawState));

  const __runUser = (function(
    process, globalThis, global, require, module, exports,
    fetch, Function, WebAssembly, Proxy, Reflect, Date,
    setTimeout, setInterval, setImmediate, queueMicrotask, Buffer, Bun, Deno
  ) {
    ${instrumented.code}
    if (typeof tick === 'function') {
      return tick(__state);
    }
    if (typeof step === 'function') {
      return step(__state);
    }
    throw new Error('Automaton must define function tick(state) or function step(state)');
  });

  const __out = __runUser(
    undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined
  );
  const __jsonOut = JSON.stringify(__out === undefined ? null : __out);
  if (typeof __jsonOut === 'string' && __jsonOut.length > 32768) {
    throw new Error('Automaton return payload exceeds 32KB limit');
  }
  return __jsonOut;
})();
`;

    const rawJsonOut = vm.runInContext(wrappedScript, ctx, {
      timeout: Math.max(2, options.timeoutMs),
    });

    let parsed: unknown = null;
    if (typeof rawJsonOut === 'string') {
      parsed = JSON.parse(rawJsonOut);
    }

    const actions = validateAutomatonActions(parsed, options.maxActions);
    return {
      ok: true,
      actions,
      error: null,
      securityViolation: false,
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  } catch (err) {
    const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    const isSecurity =
      /Code generation from strings disallowed|operation budget exceeded|timed out|not extensible|Cannot add property|read only property|process is not defined|Forbidden|disabled in deterministic|exceeds sandbox 16KB|Date is not|undefined is not a constructor/i.test(
        msg
      );
    return {
      ok: false,
      actions: [],
      error: msg.slice(0, 240),
      securityViolation: isSecurity,
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  }
}
