/**
 * Hardened 5-Layer Defense-in-Depth Team/Seat Controller Sandbox (`sandbox.ts`).
 *
 * Compatible with BOTH Node 22 and Bun 1.2:
 *  Layer 1: Static security screen (64KB cap, bans forbidden globals, reflection,
 *           constructor/prototype escapes, Unicode `\u` and hex `\x` bypasses).
 *  Layer 2: Deterministic loop & function recursion op-budgeting (`__guard()`,
 *           default 50,000 ops/beat; blocks braceless loops).
 *  Layer 3: Strict `node:vm` isolated realm (`Object.create(null)`,
 *           `codeGeneration: { strings: false, wasm: false }`), hardened
 *           `Error.prepareStackTrace`, frozen prototypes, disabled `Math.random`,
 *           capped `String.repeat`/`padStart`/`padEnd`/`Array.join`/`Array.fill`,
 *           pure JSON membrane (ZERO host object references cross), 25ms timeout backstop.
 *  Layer 4: Persistent compiled sandbox session (`CompiledTeamBot`) reused across
 *           beats of a match with re-entrancy guard and per-beat op reset for
 *           >= 1,000 ticks/sec headless throughput.
 *  Layer 5: Strict validation of returned commands against legal `seatObs.options`,
 *           safely degrading invalid outputs to `wait` with fault telemetry.
 */

import { sameCommand } from './engine.ts';
import { fnv1a64Hex } from './rng.ts';
import {
  MAX_MEMORY_CHARS,
  MAX_RADIO_CHARS,
  type SeatCommand,
  type SeatDecision,
  type SeatObservation,
  type TeamDecision,
  type TeamObservation,
} from './types.ts';

interface NodeVmScript {
  runInContext(
    contextifiedObject: Record<string, unknown>,
    options?: { timeout?: number; breakOnSigint?: boolean }
  ): unknown;
}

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
  Script?: new (code: string) => NodeVmScript;
}

export interface SandboxOptions {
  timeoutMs?: number;
  maxOpsPerBeat?: number;
  maxCodeChars?: number;
  bypassStaticScreenForTesting?: boolean;
}

export interface CodeScreenResult {
  allowed: boolean;
  reason: string | null;
}

export interface BotBeatResult {
  ok: boolean;
  decisions: SeatDecision[];
  memory: unknown;
  hasMemoryUpdate: boolean;
  illegalCommands: number;
  faults: number;
  error: string | null;
  securityViolation: boolean;
  durationMs: number;
}

export interface CompiledTeamBot {
  readonly ok: boolean;
  readonly codeHash: string;
  readonly error: string | null;
  readonly securityViolation: boolean;
  decide(obs: TeamObservation, memory?: unknown): BotBeatResult;
  dispose(): void;
}

export const DEFAULT_MAX_CODE_CHARS = 65_536;
export const DEFAULT_MAX_OPS_PER_BEAT = 50_000;
export const DEFAULT_TIMEOUT_MS = 25;

const FORBIDDEN_PATTERNS: readonly RegExp[] = [
  /\bprocess\b/,
  /\bglobalThis\b/,
  /\bglobal\b/,
  /\brequire\b/,
  /\bimport\b/,
  /\beval\b/,
  /\bFunction\b/,
  /\bAsyncFunction\b/,
  /\bGeneratorFunction\b/,
  /\bAsyncGeneratorFunction\b/,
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
  /\b__ctfInvoke\b/,
  /\b__inObsJson\b/,
  /\b__inMemJson\b/,
  /\bprepareStackTrace\b/,
  /\bcaptureStackTrace\b/,
  /\\u(?:\{[0-9a-fA-F]+\}|[0-9a-fA-F]{4})/,
  /\\x[0-9a-fA-F]{2}/,
];

const SECURITY_ERROR_REGEX =
  /Code generation from strings disallowed|Dynamic code generation is disabled|operation budget exceeded|timed out|Script execution timed out|not extensible|Cannot add property|read\s?only property|Cannot assign to read\s?only|Attempted to assign to readonly|process is not defined|Forbidden|disabled in deterministic|exceeds sandbox|Date is not|undefined is not a constructor|is not a function|Re-entrant invoke|blocked by sandbox/i;

/**
 * Layer 1: Static security screen.
 */
export function screenBotCode(
  code: string,
  maxCodeChars = DEFAULT_MAX_CODE_CHARS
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
  for (const pat of FORBIDDEN_PATTERNS) {
    if (pat.test(code)) {
      return {
        allowed: false,
        reason: `Forbidden identifier, escape, or reflection API blocked: ${pat.source}`,
      };
    }
  }
  return { allowed: true, reason: null };
}

/**
 * Layer 2: Instrument `while`, `for`, `do`, `function`, block arrow functions (`=> {`),
 * expression-bodied arrow functions (`=> expr`), and template literal `${...}` interpolations
 * with deterministic `__guard()` op-budget checks.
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

  const skipTemplateLiteral = (startIdx: number): number => {
    let p = startIdx + 1;
    while (p < n) {
      const c = code[p]!;
      if (c === '\\') {
        p += 2;
        continue;
      }
      if (c === '`') {
        return p + 1;
      }
      if (c === '$' && code[p + 1] === '{') {
        p += 2;
        let depth = 1;
        while (p < n && depth > 0) {
          const ch = code[p]!;
          if (ch === "'" || ch === '"') {
            const q = ch;
            p++;
            while (p < n && code[p] !== q) {
              if (code[p] === '\\') p++;
              p++;
            }
            p++;
            continue;
          }
          if (ch === '`') {
            p = skipTemplateLiteral(p);
            continue;
          }
          if (ch === '/' && code[p + 1] === '/') {
            p += 2;
            while (p < n && code[p] !== '\n') p++;
            continue;
          }
          if (ch === '/' && code[p + 1] === '*') {
            p += 2;
            while (p < n && !(code[p] === '*' && code[p + 1] === '/')) p++;
            p += 2;
            continue;
          }
          if (ch === '{') depth++;
          else if (ch === '}') depth--;
          p++;
        }
        continue;
      }
      p++;
    }
    return n;
  };

  const findMatchingParen = (openIdx: number): number => {
    let depth = 0;
    let p = openIdx;
    while (p < n) {
      const c = code[p]!;
      if (c === "'" || c === '"') {
        const quote = c;
        p++;
        while (p < n && code[p] !== quote) {
          if (code[p] === '\\') p++;
          p++;
        }
        p++;
        continue;
      }
      if (c === '`') {
        p = skipTemplateLiteral(p);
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

  const findArrowExprEnd = (startIdx: number): number => {
    let p = startIdx;
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    let ternary = 0;
    let lastNonWs = '';

    while (p < n) {
      const c = code[p]!;

      if (c === "'" || c === '"') {
        const q = c;
        p++;
        while (p < n && code[p] !== q) {
          if (code[p] === '\\') p++;
          p++;
        }
        p = Math.min(n, p + 1);
        lastNonWs = q;
        continue;
      }

      if (c === '`') {
        p = skipTemplateLiteral(p);
        lastNonWs = '`';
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
        p = Math.min(n, p + 2);
        continue;
      }

      if (paren === 0 && bracket === 0 && brace === 0) {
        if (c === ',' || c === ';' || c === ')' || c === ']' || c === '}') {
          return p;
        }
        if (c === '?') {
          if (code[p + 1] === '?' || code[p + 1] === '.') {
            lastNonWs = code[p + 1]!;
            p += 2;
            continue;
          }
          ternary++;
          lastNonWs = '?';
          p++;
          continue;
        }
        if (c === ':') {
          if (ternary > 0) {
            ternary--;
            lastNonWs = ':';
            p++;
            continue;
          }
          return p;
        }
        if (c === '\n') {
          const prevContinues =
            lastNonWs === '+' ||
            lastNonWs === '-' ||
            lastNonWs === '*' ||
            lastNonWs === '/' ||
            lastNonWs === '%' ||
            lastNonWs === '&' ||
            lastNonWs === '|' ||
            lastNonWs === '^' ||
            lastNonWs === '=' ||
            lastNonWs === '<' ||
            lastNonWs === '>' ||
            lastNonWs === '?' ||
            lastNonWs === ':' ||
            lastNonWs === '.' ||
            lastNonWs === '!' ||
            lastNonWs === '~';
          if (!prevContinues) {
            const nextPos = skipWhitespaceAndComments(p + 1);
            const nc = code[nextPos] ?? '';
            const nextContinues =
              nc === '.' ||
              nc === '?' ||
              nc === ':' ||
              nc === '&' ||
              nc === '|' ||
              nc === '+' ||
              nc === '-' ||
              nc === '*' ||
              nc === '/' ||
              nc === '%' ||
              nc === '<' ||
              nc === '>' ||
              nc === '=' ||
              nc === '^';
            if (!nextContinues) {
              return p;
            }
          }
          p++;
          continue;
        }
      }

      if (c === '(') paren++;
      else if (c === ')') paren--;
      else if (c === '[') bracket++;
      else if (c === ']') bracket--;
      else if (c === '{') brace++;
      else if (c === '}') brace--;

      if (!/\s/.test(c)) {
        lastNonWs = c;
      }
      p++;
    }

    return n;
  };

  while (i < n) {
    const c = code[i]!;

    if (c === "'" || c === '"') {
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

    if (c === '`') {
      out += '`';
      i++;
      while (i < n && code[i] !== '`') {
        if (code[i] === '\\') {
          out += code.slice(i, Math.min(n, i + 2));
          i = Math.min(n, i + 2);
          continue;
        }
        if (code[i] === '$' && code[i + 1] === '{') {
          out += '${';
          i += 2;
          const exprStart = i;
          let depth = 1;
          while (i < n && depth > 0) {
            const ch = code[i]!;
            if (ch === "'" || ch === '"') {
              const q = ch;
              i++;
              while (i < n && code[i] !== q) {
                if (code[i] === '\\') i++;
                i++;
              }
              i = Math.min(n, i + 1);
              continue;
            }
            if (ch === '`') {
              i = skipTemplateLiteral(i);
              continue;
            }
            if (ch === '/' && code[i + 1] === '/') {
              i += 2;
              while (i < n && code[i] !== '\n') i++;
              continue;
            }
            if (ch === '/' && code[i + 1] === '*') {
              i += 2;
              while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++;
              i = Math.min(n, i + 2);
              continue;
            }
            if (ch === '{') depth++;
            else if (ch === '}') {
              depth--;
              if (depth === 0) break;
            }
            i++;
          }
          const inner = instrumentLoopGuards(code.slice(exprStart, i));
          if (!inner.ok) return inner;
          out += inner.code;
          if (i < n && code[i] === '}') {
            out += '}';
            i++;
          }
          continue;
        }
        out += code[i]!;
        i++;
      }
      if (i < n && code[i] === '`') {
        out += '`';
        i++;
      }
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
        let p = skipWhitespaceAndComments(wordEnd);
        if (code[p] === '*') {
          p = skipWhitespaceAndComments(p + 1);
        }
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

    if (c === '=' && code[i + 1] === '>') {
      const bodyStart = skipWhitespaceAndComments(i + 2);
      if (code[bodyStart] === '{') {
        out += code.slice(i, bodyStart + 1) + ' __guard(); ';
        i = bodyStart + 1;
        continue;
      }
      // Expression-bodied arrow function: `=> expr` -> `=> (__guard(), <instrumented expr>)`
      const exprEnd = findArrowExprEnd(bodyStart);
      const rawExpr = code.slice(bodyStart, exprEnd);
      const trimmedExpr = rawExpr.trim();
      if (trimmedExpr.length > 0) {
        const inner = instrumentLoopGuards(rawExpr);
        if (!inner.ok) return inner;
        out += code.slice(i, bodyStart) + '(__guard(), ' + inner.code + ')';
        i = exprEnd;
        continue;
      }
    }

    out += c;
    i++;
  }

  return { ok: true, code: out };
}

let cachedVm: NodeVmModule | null | undefined;

function getNodeVm(): NodeVmModule | null {
  if (cachedVm !== undefined) return cachedVm;
  try {
    const proc = (
      globalThis as unknown as {
        process?: { getBuiltinModule?: (id: string) => unknown };
      }
    ).process;
    if (proc && typeof proc.getBuiltinModule === 'function') {
      const mod = proc.getBuiltinModule('node:vm') as NodeVmModule | undefined;
      if (mod && typeof mod.createContext === 'function' && typeof mod.runInContext === 'function') {
        try {
          const warmCtx = mod.createContext(Object.create(null) as Record<string, unknown>, {
            codeGeneration: { strings: false, wasm: false },
          });
          mod.runInContext('1', warmCtx, { timeout: 500 });
        } catch {
          // Ignore warm-up error
        }
        cachedVm = mod;
        return mod;
      }
    }
  } catch {
    // Restricted runtime
  }
  cachedVm = null;
  return null;
}

export function isSandboxAvailable(): boolean {
  return getNodeVm() !== null;
}

function buildRealmHardeningPreamble(): string {
  return `
  // Memory DoS caps on String & Array prototypes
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
    const __origFill = Array.prototype.fill;
    Object.defineProperty(Array.prototype, 'fill', {
      value: function(val, start, end) {
        const len = Number(this && this.length) || 0;
        if (len > 16384) {
          throw new RangeError('Array.fill exceeds sandbox 16384 element limit');
        }
        return __origFill.call(this, val, start, end);
      },
      writable: false,
      configurable: false,
    });
  } catch (_) {}

  // Disable Math.random for strict determinism
  try {
    Object.defineProperty(Math, 'random', {
      value: function() {
        throw new Error('Math.random is disabled in deterministic sandbox');
      },
      writable: false,
      configurable: false,
    });
  } catch (_) {}

  // Harden Error.prepareStackTrace and Error.captureStackTrace against CallSite host leaks
  try {
    Object.defineProperty(Error, 'prepareStackTrace', {
      value: undefined,
      writable: false,
      configurable: false,
    });
  } catch (_) {}
  try {
    Object.defineProperty(Error, 'captureStackTrace', {
      value: undefined,
      writable: false,
      configurable: false,
    });
  } catch (_) {}

  // Neutralize Function/AsyncFunction/GeneratorFunction/AsyncGeneratorFunction constructors
  // (defense-in-depth on Bun where vm codeGeneration:{strings:false} is ignored)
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

  // Neutralize dangerous globals on realm globalThis
  const __dangerGlobals = [
    'Function', 'eval', 'Date', 'WebAssembly', 'Proxy', 'Reflect',
    'process', 'Bun', 'Deno', 'fetch', 'setTimeout', 'setInterval',
    'setImmediate', 'queueMicrotask', 'Buffer', 'SharedArrayBuffer', 'Atomics'
  ];
  for (let __i = 0; __i < __dangerGlobals.length; __i++) {
    try {
      Object.defineProperty(globalThis, __dangerGlobals[__i], {
        value: undefined,
        writable: false,
        configurable: false,
      });
    } catch (_) {}
  }

  // Freeze realm built-in prototypes to block prototype pollution
  const __toFreeze = [
    Error, Error.prototype,
    TypeError, TypeError.prototype,
    RangeError, RangeError.prototype,
    SyntaxError, SyntaxError.prototype,
    ReferenceError, ReferenceError.prototype,
    Object.prototype,
    Array.prototype,
    String.prototype,
    Number.prototype,
    Boolean.prototype,
    Math,
    JSON,
    Map.prototype,
    Set.prototype,
    RegExp.prototype,
  ];
  for (let __i = 0; __i < __fnProtos.length; __i++) {
    __toFreeze.push(__fnProtos[__i]);
  }
  for (let __i = 0; __i < __toFreeze.length; __i++) {
    try { Object.freeze(__toFreeze[__i]); } catch (_) {}
  }
`;
}

/**
 * Layer 5: Strict validation of a TeamDecision (raw untrusted object) against
 * the 6 seats' legal options in `obs`. Invalid commands safely degrade to `wait`.
 */
export function validateTeamDecision(
  obs: TeamObservation,
  raw: unknown
): {
  decisions: SeatDecision[];
  memory: unknown;
  hasMemoryUpdate: boolean;
  illegalCommands: number;
} {
  const decisions: SeatDecision[] = [];
  let illegalCommands = 0;
  let memory: unknown = undefined;
  let hasMemoryUpdate = false;

  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;

  if (obj && 'memory' in obj && obj.memory !== undefined) {
    try {
      const s = JSON.stringify(obj.memory);
      if (typeof s === 'string' && s.length <= MAX_MEMORY_CHARS) {
        memory = JSON.parse(s);
        hasMemoryUpdate = true;
      }
    } catch {
      // Ignore invalid memory
    }
  }

  const seatsField = obj ? obj.seats : null;

  for (let i = 0; i < obs.seats.length; i++) {
    const seatObs: SeatObservation = obs.seats[i]!;
    let candidate: unknown = null;

    if (Array.isArray(seatsField)) {
      candidate = seatsField[i] ?? null;
    } else if (seatsField && typeof seatsField === 'object') {
      const map = seatsField as Record<string, unknown>;
      candidate = map[String(seatObs.id)] ?? map[String(i)] ?? null;
    }

    if (!candidate || typeof candidate !== 'object') {
      decisions.push({ command: { op: 'wait' } });
      continue;
    }

    const candObj = candidate as Record<string, unknown>;
    const rawCmd = (candObj.command && typeof candObj.command === 'object'
      ? candObj.command
      : 'op' in candObj
        ? candObj
        : null) as SeatCommand | null;

    let validCmd: SeatCommand | undefined;
    if (rawCmd) {
      validCmd = seatObs.options.find((opt) => sameCommand(opt, rawCmd));
    }

    if (!validCmd) {
      if (rawCmd !== null) {
        illegalCommands++;
      }
      validCmd = { op: 'wait' };
    }

    let message: string | undefined;
    if (typeof candObj.message === 'string') {
      const trimmed = candObj.message.trim();
      if (trimmed.length > 0) {
        message = trimmed.slice(0, MAX_RADIO_CHARS);
      }
    }

    decisions.push(message ? { command: validCmd, message } : { command: validCmd });
  }

  return { decisions, memory, hasMemoryUpdate, illegalCommands };
}

function makeFailedBot(codeHash: string, error: string, securityViolation: boolean): CompiledTeamBot {
  return {
    ok: false,
    codeHash,
    error,
    securityViolation,
    decide(obs: TeamObservation): BotBeatResult {
      return {
        ok: false,
        decisions: obs.seats.map(() => ({ command: { op: 'wait' as const } })),
        memory: undefined,
        hasMemoryUpdate: false,
        illegalCommands: 0,
        faults: 1,
        error,
        securityViolation,
        durationMs: 0,
      };
    },
    dispose() {},
  };
}

/**
 * Layer 4: Compiles untrusted team controller JS code ONCE into a persistent
 * isolated `node:vm` context for high-speed beat-by-beat execution (>= 1,000 ticks/sec).
 *
 * User code must define either:
 *   - `function decideTeam(obs, mem)` (or `function decide(obs, mem)`), OR
 *   - `function decideSeat(seatObs, mem)`
 */
export function compileTeamBot(code: string, options: SandboxOptions = {}): CompiledTeamBot {
  const maxCodeChars = options.maxCodeChars ?? DEFAULT_MAX_CODE_CHARS;
  const maxOpsPerBeat = Math.max(100, Math.floor(options.maxOpsPerBeat ?? DEFAULT_MAX_OPS_PER_BEAT));
  const timeoutMs = Math.max(5, Math.floor(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const codeHash = fnv1a64Hex(typeof code === 'string' ? code : '');

  // Layer 1: Static screen
  if (!options.bypassStaticScreenForTesting) {
    const screen = screenBotCode(code, maxCodeChars);
    if (!screen.allowed) {
      return makeFailedBot(codeHash, screen.reason ?? 'Blocked by static security screen', true);
    }
  }

  // Layer 2: Loop & recursion guard instrumentation
  const instrumented = instrumentLoopGuards(code);
  if (!instrumented.ok) {
    return makeFailedBot(codeHash, instrumented.reason, true);
  }

  // Layer 3: Isolated node:vm realm
  const vm = getNodeVm();
  if (!vm) {
    return makeFailedBot(codeHash, 'node:vm sandbox unavailable in this runtime', false);
  }

  const sandboxGlobal = Object.create(null) as Record<string, unknown>;
  sandboxGlobal.__inObsJson = 'null';
  sandboxGlobal.__inMemJson = 'null';

  let ctx: Record<string, unknown>;
  try {
    ctx = vm.createContext(sandboxGlobal, {
      name: 'ctf-team-bot-sandbox',
      codeGeneration: { strings: false, wasm: false },
    });
  } catch (err) {
    const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    return makeFailedBot(codeHash, msg.slice(0, 260), SECURITY_ERROR_REGEX.test(msg));
  }

  const initScript = `
'use strict';
(function() {
  ${buildRealmHardeningPreamble()}

  let __ops = 0;
  let __lastCallId = 0;
  const __maxOps = ${maxOpsPerBeat};

  const __guard = function() {
    if (++__ops > __maxOps) {
      throw new Error('Sandbox loop operation budget exceeded (' + __maxOps + ')');
    }
  };

  const __setupUser = (function(
    __guard,
    process, globalThis, global, require, module, exports,
    fetch, Function, WebAssembly, Proxy, Reflect, Date,
    setTimeout, setInterval, setImmediate, queueMicrotask, Buffer, Bun, Deno,
    __ctfInvoke, __inObsJson, __inMemJson
  ) {
    ${instrumented.code}
    if (typeof decideTeam === 'function') { return { mode: 'team', fn: decideTeam }; }
    if (typeof decide === 'function') { return { mode: 'team', fn: decide }; }
    if (typeof decideSeat === 'function') { return { mode: 'seat', fn: decideSeat }; }
    throw new Error('Bot code must define function decideTeam(obs, mem) or decideSeat(obs, mem)');
  });

  const __entry = __setupUser(
    __guard,
    undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined
  );

  const __invoke = function() {
    const callId = globalThis.__inCallId;
    if (typeof callId !== 'number' || callId <= __lastCallId) {
      throw new Error('Re-entrant invoke blocked by sandbox');
    }
    __lastCallId = callId;
    __ops = 0;
    const rawObs = globalThis.__inObsJson;
    const rawMem = globalThis.__inMemJson;
    globalThis.__inObsJson = '';
    globalThis.__inMemJson = '';
    const obs = JSON.parse(rawObs);
    const mem = rawMem ? JSON.parse(rawMem) : obs.memory;

    let out;
    if (__entry.mode === 'team') {
      out = __entry.fn(obs, mem);
    } else {
      const seatsOut = [];
      let nextMem = mem;
      for (let i = 0; i < obs.seats.length; i++) {
        const r = __entry.fn(obs.seats[i], nextMem);
        if (r && typeof r === 'object' && 'memory' in r && r.memory !== undefined) {
          nextMem = r.memory;
        }
        seatsOut.push(r);
      }
      out = { seats: seatsOut, memory: nextMem };
    }

    const jsonOut = JSON.stringify(out === undefined ? null : out);
    if (typeof jsonOut === 'string' && jsonOut.length > 65536) {
      throw new Error('Bot return payload exceeds sandbox 64KB limit');
    }
    return jsonOut;
  };

  Object.defineProperty(globalThis, '__ctfInvoke', {
    value: __invoke,
    writable: false,
    configurable: false,
    enumerable: false,
  });
})();
`;

  try {
    vm.runInContext(initScript, ctx, { timeout: Math.max(100, timeoutMs * 4) });
  } catch (err) {
    const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    return makeFailedBot(codeHash, msg.slice(0, 260), SECURITY_ERROR_REGEX.test(msg));
  }

  let compiledInvoke: NodeVmScript | null = null;
  if (typeof vm.Script === 'function') {
    try {
      compiledInvoke = new vm.Script('__ctfInvoke()');
    } catch {
      compiledInvoke = null;
    }
  }

  let disposed = false;
  let nextCallId = 0;

  return {
    ok: true,
    codeHash,
    error: null,
    securityViolation: false,
    decide(obs: TeamObservation, memory?: unknown): BotBeatResult {
      const t0 = performance.now();
      if (disposed) {
        return {
          ok: false,
          decisions: obs.seats.map(() => ({ command: { op: 'wait' as const } })),
          memory: undefined,
          hasMemoryUpdate: false,
          illegalCommands: 0,
          faults: 1,
          error: 'CompiledTeamBot has been disposed',
          securityViolation: false,
          durationMs: 0,
        };
      }

      try {
        // Pure JSON membrane: only primitive strings cross into the VM
        sandboxGlobal.__inCallId = ++nextCallId;
        sandboxGlobal.__inObsJson = JSON.stringify(obs);
        sandboxGlobal.__inMemJson = JSON.stringify(memory === undefined ? obs.memory ?? null : memory);

        const rawJson = compiledInvoke
          ? compiledInvoke.runInContext(ctx, { timeout: timeoutMs })
          : vm.runInContext('__ctfInvoke()', ctx, { timeout: timeoutMs });

        const parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : null;
        const validated = validateTeamDecision(obs, parsed);

        return {
          ok: true,
          decisions: validated.decisions,
          memory: validated.memory,
          hasMemoryUpdate: validated.hasMemoryUpdate,
          illegalCommands: validated.illegalCommands,
          faults: validated.illegalCommands > 0 ? 1 : 0,
          error: null,
          securityViolation: false,
          durationMs: Math.round((performance.now() - t0) * 1000) / 1000,
        };
      } catch (err) {
        const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        return {
          ok: false,
          decisions: obs.seats.map(() => ({ command: { op: 'wait' as const } })),
          memory: undefined,
          hasMemoryUpdate: false,
          illegalCommands: 0,
          faults: 1,
          error: msg.slice(0, 260),
          securityViolation: SECURITY_ERROR_REGEX.test(msg),
          durationMs: Math.round((performance.now() - t0) * 1000) / 1000,
        };
      }
    },
    dispose() {
      disposed = true;
      sandboxGlobal.__inObsJson = '';
      sandboxGlobal.__inMemJson = '';
    },
  };
}

/**
 * Clean, deterministic baseline team controller exercising all 3 kits & mechanics
 * (runners raiding/throwing/passing, engineers bridging/beacons/smoke/dig,
 * interceptors bola + lunge-tag defense).
 */
export const DEFAULT_TEAM_BOT_CODE = `// Banner Run v2 Baseline Team Controller
function dist(ax, az, bx, bz) {
  return Math.abs(ax - bx) + Math.abs(az - bz);
}

function pickMoveToward(seat, tx, tz) {
  let best = null;
  let bestScore = Infinity;
  for (let i = 0; i < seat.options.length; i++) {
    const o = seat.options[i];
    if (o.op !== 'go') { continue; }
    const d = dist(o.x, o.z, tx, tz);
    if (d < bestScore) {
      bestScore = d;
      best = o;
    }
  }
  return best;
}

function decideTeam(obs, mem) {
  const state = (mem && typeof mem === 'object') ? mem : { lastEnemyFlag: null };
  const seats = {};
  const enemyTeam = 1 - obs.team;

  let enemyFlag = null;
  let ownFlag = null;
  for (let i = 0; i < obs.visibleFlags.length; i++) {
    const f = obs.visibleFlags[i];
    if (f.team === enemyTeam) { enemyFlag = f; }
    if (f.team === obs.team) { ownFlag = f; }
  }

  const attackTargetX = enemyFlag ? enemyFlag.x : obs.enemyHome[0];
  const attackTargetZ = enemyFlag ? enemyFlag.z : obs.enemyHome[1];

  for (let i = 0; i < obs.seats.length; i++) {
    const s = obs.seats[i];
    const me = s.self;
    if (me.wait > 0) {
      seats[s.id] = { command: { op: 'wait' } };
      continue;
    }

    // 1. Carrier logic: score home, pass/throw to closer teammate, or run home
    if (me.carrying !== null) {
      const myHomeDist = dist(me.x, me.z, obs.home[0], obs.home[1]);
      let chosen = null;

      // Immediate pass to teammate closer to home
      for (let j = 0; j < s.options.length; j++) {
        const o = s.options[j];
        if (o.op === 'pass') {
          const mate = s.players.find(function(p) { return p.id === o.target; });
          if (mate && dist(mate.x, mate.z, obs.home[0], obs.home[1]) < myHomeDist) {
            chosen = o;
            break;
          }
        }
      }

      // Throw relay forward toward home if far
      if (!chosen && myHomeDist > 6) {
        let bestThrow = null;
        let bestD = myHomeDist - 3;
        for (let j = 0; j < s.options.length; j++) {
          const o = s.options[j];
          if (o.op !== 'throw') { continue; }
          const d = dist(o.x, o.z, obs.home[0], obs.home[1]);
          if (d < bestD) {
            bestD = d;
            bestThrow = o;
          }
        }
        if (bestThrow) { chosen = bestThrow; }
      }

      if (!chosen) { chosen = pickMoveToward(s, obs.home[0], obs.home[1]); }
      seats[s.id] = {
        command: chosen || { op: 'wait' },
        message: 'Carrying at ' + me.x + ',' + me.z,
      };
      continue;
    }

    // 2. Opportunistic bola or tag on own half
    let bolaOpt = null;
    let tagOpt = null;
    for (let j = 0; j < s.options.length; j++) {
      const o = s.options[j];
      if (o.op === 'bola' && !bolaOpt) { bolaOpt = o; }
      if (o.op === 'tag' && !tagOpt) { tagOpt = o; }
    }
    if (bolaOpt) {
      seats[s.id] = { command: bolaOpt, message: 'Bola on ' + bolaOpt.target };
      continue;
    }
    if (tagOpt) {
      seats[s.id] = { command: tagOpt };
      continue;
    }

    // 3. Engineer utility: place planks on center gaps, drop beacons mid-field, smoke threats
    if (me.kit === 'engineer') {
      let placeOpt = null;
      let beaconOpt = null;
      let digOpt = null;
      for (let j = 0; j < s.options.length; j++) {
        const o = s.options[j];
        if (o.op === 'place' && !placeOpt) { placeOpt = o; }
        if (o.op === 'beacon' && me.beacons > 0 && Math.abs(o.x - 24) <= 10 && !beaconOpt) {
          beaconOpt = o;
        }
        if (o.op === 'dig' && !digOpt) { digOpt = o; }
      }
      if (placeOpt) {
        seats[s.id] = { command: placeOpt, message: 'Bridging ' + placeOpt.x + ',' + placeOpt.z };
        continue;
      }
      if (beaconOpt && obs.visibleBeacons.filter(function(b) { return b.team === obs.team; }).length < 2) {
        seats[s.id] = { command: beaconOpt, message: 'Beacon at ' + beaconOpt.x + ',' + beaconOpt.z };
        continue;
      }
      if (digOpt && obs.beat % 5 === 0) {
        seats[s.id] = { command: digOpt };
        continue;
      }
    }

    // 4. Role-based positioning
    let tx = attackTargetX;
    let tz = attackTargetZ;
    if (me.kit === 'interceptor') {
      // Guard own flag or midfield choke
      const defendX = obs.side === 0 ? 18 : 29;
      const defendZ = (s.id % 2 === 0) ? 7 : 16;
      tx = ownFlag ? ownFlag.x : defendX;
      tz = ownFlag ? ownFlag.z : defendZ;
    } else if (me.kit === 'engineer') {
      tx = obs.side === 0 ? 23 : 24;
      tz = (s.id % 2 === 0) ? 11 : 12;
    }

    const mv = pickMoveToward(s, tx, tz);
    if (mv) {
      seats[s.id] = { command: mv };
    } else {
      const lookOpt = s.options.find(function(o) { return o.op === 'look'; });
      seats[s.id] = { command: lookOpt || { op: 'wait' } };
    }
  }

  return {
    seats: seats,
    memory: { beat: obs.beat, lastScore: obs.score },
  };
}
`;
