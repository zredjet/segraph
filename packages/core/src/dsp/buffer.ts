// 内部ステレオ信号バッファと共通オーディオユーティリティ（SPEC 5 章）。

/** 単一の衝突・励振イベント（seq.exciter → phys.object / CV 派生で共通参照する不変データ）。 */
export interface ScheduledImpactEvent {
  readonly id: number;
  readonly atSec: number;
  readonly velocity: number;
  readonly hitPos: number;
  readonly contactSec: number;
  readonly hardness: number;
  readonly massScale: number;
  readonly pan: number;
  readonly isHero: boolean;
  readonly depth: number;
}

export interface StereoBuffer {
  readonly left: Float64Array;
  readonly right: Float64Array;
  readonly length: number;
  /** seq.exciter 等が付与する不変イベント列メタデータ（共有共鳴体・派生 CV が参照）。 */
  events?: readonly ScheduledImpactEvent[];
}

export function createStereoBuffer(length: number): StereoBuffer {
  return {
    left: new Float64Array(length),
    right: new Float64Array(length),
    length,
  };
}

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** NaN / Infinity を下限 lo へ安全フォールバックするクランプ。 */
export function clampFinite(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo;
  return x < lo ? lo : x > hi ? hi : x;
}

/** dB → リニア振幅倍率。-96dB 以下は 0 とする。 */
export function dbToGain(db: number): number {
  if (db <= -96) return 0;
  return Math.pow(10, db / 20);
}

/** リニア振幅 → dB（下限 -120dB）。 */
export function gainToDb(gain: number): number {
  const a = Math.abs(gain);
  if (a <= 1e-6) return -120;
  return 20 * Math.log10(a);
}

/**
 * 0dB センター・等パワーバランス則（SPEC 5 章）。
 * pan = 0 で (1, 1) となり、中央で入力を一切変化させず、片側へ振ってもクリップしない。
 */
export function panGains(pan: number): readonly [number, number] {
  const p = clamp(pan, -1, 1);
  if (p >= 0) {
    return [Math.cos(p * (Math.PI * 0.5)), 1];
  }
  return [1, Math.cos(-p * (Math.PI * 0.5))];
}

/** 制御レートで評価されたパラメータをサンプル番号 i で線形補間して読む。 */
export class ParamStream {
  constructor(
    private readonly constValue: number | null,
    private readonly samples: Float64Array | null,
    private readonly blockSize: number,
  ) {}

  static constant(value: number): ParamStream {
    return new ParamStream(value, null, 1);
  }

  static controlRate(values: Float64Array, blockSize: number): ParamStream {
    return new ParamStream(null, values, blockSize);
  }

  get isConstant(): boolean {
    return this.constValue !== null;
  }

  /** サンプル番号 i の値（ブロック間は線形補間）。 */
  at(i: number): number {
    if (this.constValue !== null) return this.constValue;
    const arr = this.samples!;
    const b = i / this.blockSize;
    const idx = b | 0;
    const last = arr.length - 1;
    if (idx >= last) return arr[last]!;
    const frac = b - idx;
    const a = arr[idx]!;
    return a + (arr[idx + 1]! - a) * frac;
  }

  /** 定数または先頭値。 */
  first(): number {
    return this.constValue !== null ? this.constValue : this.samples![0]!;
  }
}
