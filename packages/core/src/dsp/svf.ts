// Cytomic ZDF-SVF（Zero-Delay Feedback State Variable Filter）。
// サンプルごとの高速カットオフ変調でも発散しない。

import { clamp } from "./buffer";

export type FilterMode =
  | "lowpass"
  | "highpass"
  | "bandpass"
  | "notch"
  | "peak"
  | "lowshelf"
  | "highshelf"
  | "allpass";

export class ZdfSvf {
  private ic1eq = 0;
  private ic2eq = 0;

  private a1 = 0;
  private a2 = 0;
  private a3 = 0;
  private m0 = 0;
  private m1 = 0;
  private m2 = 1;

  reset(): void {
    this.ic1eq = 0;
    this.ic2eq = 0;
  }

  setParams(mode: FilterMode, freq: number, q: number, gainDb: number, sampleRate: number): void {
    const fc = clamp(freq, 20, sampleRate * 0.45);
    const Q = clamp(q, 0.1, 30);
    const w = Math.tan((Math.PI * fc) / sampleRate);

    switch (mode) {
      case "lowpass": {
        const g = w;
        const k = 1 / Q;
        this.a1 = 1 / (1 + g * (g + k));
        this.a2 = g * this.a1;
        this.a3 = g * this.a2;
        this.m0 = 0;
        this.m1 = 0;
        this.m2 = 1;
        break;
      }
      case "highpass": {
        const g = w;
        const k = 1 / Q;
        this.a1 = 1 / (1 + g * (g + k));
        this.a2 = g * this.a1;
        this.a3 = g * this.a2;
        this.m0 = 1;
        this.m1 = -k;
        this.m2 = -1;
        break;
      }
      case "bandpass": {
        // 0dB 定ピーク（Q を上げても中心周波数の最大ゲインが 1.0 に保たれる）
        const g = w;
        const k = 1 / Q;
        this.a1 = 1 / (1 + g * (g + k));
        this.a2 = g * this.a1;
        this.a3 = g * this.a2;
        this.m0 = 0;
        this.m1 = k;
        this.m2 = 0;
        break;
      }
      case "notch": {
        const g = w;
        const k = 1 / Q;
        this.a1 = 1 / (1 + g * (g + k));
        this.a2 = g * this.a1;
        this.a3 = g * this.a2;
        this.m0 = 1;
        this.m1 = -k;
        this.m2 = 0;
        break;
      }
      case "peak": {
        const A = Math.pow(10, clamp(gainDb, -36, 36) / 40);
        const g = w;
        const k = 1 / (Q * A);
        this.a1 = 1 / (1 + g * (g + k));
        this.a2 = g * this.a1;
        this.a3 = g * this.a2;
        this.m0 = 1;
        this.m1 = k * (A * A - 1);
        this.m2 = 0;
        break;
      }
      case "lowshelf": {
        const A = Math.pow(10, clamp(gainDb, -36, 36) / 40);
        const g = w / Math.sqrt(A);
        const k = 1 / Q;
        this.a1 = 1 / (1 + g * (g + k));
        this.a2 = g * this.a1;
        this.a3 = g * this.a2;
        this.m0 = 1;
        this.m1 = k * (A - 1);
        this.m2 = A * A - 1;
        break;
      }
      case "highshelf": {
        const A = Math.pow(10, clamp(gainDb, -36, 36) / 40);
        const g = w * Math.sqrt(A);
        const k = 1 / Q;
        this.a1 = 1 / (1 + g * (g + k));
        this.a2 = g * this.a1;
        this.a3 = g * this.a2;
        this.m0 = A * A;
        this.m1 = k * (1 - A) * A;
        this.m2 = 1 - A * A;
        break;
      }
      case "allpass": {
        const g = w;
        const k = 1 / Q;
        this.a1 = 1 / (1 + g * (g + k));
        this.a2 = g * this.a1;
        this.a3 = g * this.a2;
        this.m0 = 1;
        this.m1 = -2 * k;
        this.m2 = 0;
        break;
      }
    }
  }

  processSample(v0: number): number {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    return this.m0 * v0 + this.m1 * v1 + this.m2 * v2;
  }
}

/** 簡易 1 次 DC ブロッカー（約 15Hz ハイパス）。 */
export class DcBlocker {
  private prevIn = 0;
  private prevOut = 0;
  private readonly r: number;

  constructor(sampleRate: number, cutoffHz = 15) {
    this.r = Math.exp((-2 * Math.PI * cutoffHz) / sampleRate);
  }

  /** 先頭サンプルの静止 DC バイアスを初期値へプリセットし、t=0 のステップクリックを防ぐ。 */
  prime(x: number): void {
    this.prevIn = x;
    this.prevOut = 0;
  }

  processSample(x: number): number {
    const y = x - this.prevIn + this.r * this.prevOut;
    this.prevIn = x;
    this.prevOut = y;
    return y;
  }
}
