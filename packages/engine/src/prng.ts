/**
 * Deterministic PRNG (Mulberry32) — zero dependencies, identical across Node, Bun, and Browser.
 */

export class SeededRng {
  private state: number;

  constructor(seed: number) {
    // Mix seed with Murmur3-style avalanche so adjacent integer seeds diverge cleanly
    let s = (seed | 0) ^ 0x9e3779b9;
    s = Math.imul(s ^ (s >>> 16), 0x85ebca6b);
    s = Math.imul(s ^ (s >>> 13), 0xc2b2ae35);
    this.state = (s ^ (s >>> 16)) >>> 0;
    if (this.state === 0) this.state = 0x6d2b79f5;
  }

  /** Returns a float in [0, 1) */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns an integer in [min, max] inclusive */
  int(min: number, max: number): number {
    if (max <= min) return min;
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** Returns a float in [min, max) */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** Returns true with probability p */
  chance(p: number): boolean {
    return this.next() < p;
  }

  /** Picks one element deterministically from a non-empty array */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error('SeededRng.pick called on empty array');
    }
    return items[this.int(0, items.length - 1)]!;
  }

  /** Returns a new shuffled copy of the array (Fisher-Yates) */
  shuffle<T>(items: readonly T[]): T[] {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      const tmp = out[i]!;
      out[i] = out[j]!;
      out[j] = tmp;
    }
    return out;
  }

  /** Creates an independent child PRNG salted with an integer */
  fork(salt: number): SeededRng {
    const derived = ((this.state ^ Math.imul(salt | 0, 0x27d4eb2d)) + 0x165667b1) >>> 0;
    return new SeededRng(derived);
  }
}
