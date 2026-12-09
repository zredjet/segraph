// 決定的な整数ハッシュ・擬似乱数生成器（SPEC 6 章）。
// Math.random は一切使わない。

/** 32-bit 符号なし整数ハッシュ（Murmur3 finalizer 相当）。 */
export function hashU32(x: number): number {
  let h = (x | 0) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

export function seedMix(seed: number, salt: number): number {
  return hashU32(((seed | 0) >>> 0) ^ Math.imul((salt | 0) >>> 0, 0x9e3779b1));
}

/** 状態を持つ決定的な PRNG（SplitMix32）。 */
export class Prng {
  private state: number;

  constructor(seed: number, salt = 0) {
    this.state = seedMix(seed, salt);
  }

  /** [0, 2^32 - 1] の符号なし 32-bit 整数。 */
  nextU32(): number {
    this.state = (this.state + 0x9e3779b9) >>> 0;
    let z = this.state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  }

  /** [0, 1) の一様乱数。 */
  nextFloat(): number {
    return this.nextU32() / 4294967296;
  }

  /** [-1, 1) の一様乱数。 */
  nextBipolar(): number {
    return this.nextFloat() * 2 - 1;
  }
}
