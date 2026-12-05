/**
 * Deterministic integer PRNG and hashing utilities.
 * Zero Math.random() usage; bitwise identical across Node 22 and Bun 1.2.
 */

export interface DeterministicRng {
  nextUint32(): number;
  nextFloat(): number;
  nextInt(minInclusive: number, maxInclusive: number): number;
  pick<T>(items: readonly T[]): T;
  getState(): number;
}

/**
 * Mulberry32 deterministic 32-bit PRNG.
 */
export function createRng(seed: number): DeterministicRng {
  let state = (seed | 0) >>> 0;

  const nextUint32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };

  const nextFloat = (): number => nextUint32() / 0x100000000;

  const nextInt = (minInclusive: number, maxInclusive: number): number => {
    const lo = Math.floor(minInclusive);
    const hi = Math.floor(maxInclusive);
    if (hi <= lo) return lo;
    const span = (hi - lo + 1) >>> 0;
    return lo + (nextUint32() % span);
  };

  const pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) {
      throw new Error('Cannot pick from empty array');
    }
    return items[nextUint32() % items.length]!;
  };

  return {
    nextUint32,
    nextFloat,
    nextInt,
    pick,
    getState: () => state,
  };
}

/**
 * Xorshift32 single-step mixer.
 */
export function xorshift32(x: number): number {
  let n = (x >>> 0) || 0x9e3779b9;
  n ^= (n << 13) >>> 0;
  n ^= n >>> 17;
  n ^= (n << 5) >>> 0;
  return n >>> 0;
}

/**
 * Deterministic 2-integer hash returning an unsigned 32-bit integer.
 */
export function hash2(a: number, b: number): number {
  let n = Math.imul((a | 0) + 1, 0x45d9f3b) ^ Math.imul((b | 0) + 17, 0x119de1f3);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return (n ^ (n >>> 16)) >>> 0;
}

/**
 * Deterministic 3-integer hash returning an unsigned 32-bit integer.
 */
export function hash3(a: number, b: number, c: number): number {
  return hash2(hash2(a, b), c);
}

/**
 * FNV-1a 32-bit hash returning an 8-character lowercase hex string.
 */
export function fnv1a32(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * Dual-seed FNV-1a 64-bit equivalent hash (16 hex chars) with zero BigInt overhead.
 */
export function fnv1a64Hex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  h1 = (h1 ^ (h1 >>> 16)) >>> 0;
  h2 = (h2 ^ (h2 >>> 13)) >>> 0;
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
