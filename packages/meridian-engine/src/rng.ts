/**
 * Deterministic PRNG (Mulberry32) and deterministic FNV-1a 64-bit hash helper
 * for bitwise-reproducible procedural mapgen, shocks, and state verification
 * across Node 22+, Bun, and browsers.
 */

export class SeededRng {
  private state: number;

  constructor(seed: number) {
    this.state = (seed >>> 0) || 0x9e3779b9;
  }

  /** Returns current internal 32-bit state (for cloning / serialization). */
  getState(): number {
    return this.state;
  }

  /** Restores internal 32-bit state. */
  setState(state: number): void {
    this.state = (state >>> 0) || 0x9e3779b9;
  }

  /** Clones this RNG at its exact current position. */
  clone(): SeededRng {
    const copy = new SeededRng(1);
    copy.setState(this.state);
    return copy;
  }

  /** Returns a deterministic float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns an integer in [min, max] inclusive. */
  int(min: number, max: number): number {
    if (max <= min) return min;
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** Returns a float in [min, max). */
  float(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** Picks an element uniformly from a non-empty array. */
  pick<T>(items: readonly T[]): T {
    const idx = Math.floor(this.next() * items.length);
    return items[idx]!;
  }

  /** Returns a new shuffled copy of an array (Fisher-Yates). */
  shuffle<T>(items: readonly T[]): T[] {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      const tmp = out[i]!;
      out[i] = out[j]!;
      out[j] = tmp;
    }
    return out;
  }
}

/**
 * Deterministic 64-bit FNV-1a hex digest over a UTF-8/UTF-16 JS string.
 * Zero Node `crypto` dependency so it runs identically in Node 22, Bun, and browsers.
 */
export function deterministicHash(input: string): string {
  let h1 = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    h1 ^= BigInt(input.charCodeAt(i));
    h1 = (h1 * prime) & mask;
  }
  return h1.toString(16).padStart(16, '0');
}
