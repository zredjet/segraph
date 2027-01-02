// ERB 24 バンド完全再構成フィルタバンク＆聴覚マスキングモデル（Wave 26）。
// spectral.graft（柱 2）・spectral.texture（柱 3）・probe.ts（柱 5）で共用する純粋 TS 決定論モジュール。

import { clampFinite } from "./buffer";
import { fftInPlace, hannWindow, ifftInPlace } from "./fft";

export const ERB_BAND_COUNT = 24;

/** Glasberg & Moore (1990) の ERB スケール変換：Hz → ERB-rate。 */
export function hzToErbRate(hz: number): number {
  const f = Math.max(0, hz);
  return 21.4 * Math.log10(0.00437 * f + 1);
}

/** ERB-rate → Hz。 */
export function erbRateToHz(erb: number): number {
  return (Math.pow(10, Math.max(0, erb) / 21.4) - 1) / 0.00437;
}

export interface ErbFilterBank {
  readonly fftSize: number;
  readonly half: number;
  readonly sampleRate: number;
  readonly bandCount: number;
  /** 各バンドの中心周波数（Hz）。 */
  readonly centerHz: Float64Array;
  /** 各バンドの非負重み W_b[k]（全ビン 0..half で Σ W_b(k)^2 === 1 を厳密保証）。 */
  readonly weights: readonly Float64Array[];
  /** 高速化用：各バンドで重み > 0 となるビンの開始・終了インデックス（[start, end)）。 */
  readonly binStart: Int32Array;
  readonly binEnd: Int32Array;
}

const BANK_CACHE = new Map<string, ErbFilterBank>();

/**
 * DC（k=0）から Nyquist（k=fftSize/2）まで Σ_b W_b(k)^2 = 1 を厳密保証する
 * 24 バンドコサイン・テーパー ERB フィルタバンクを構築する。
 */
export function getErbFilterBank(
  fftSize: number,
  sampleRate: number,
  bandCount = ERB_BAND_COUNT,
): ErbFilterBank {
  if (fftSize < 16 || (fftSize & (fftSize - 1)) !== 0) {
    throw new Error(`getErbFilterBank: fftSize must be power of two >= 16 (got ${fftSize})`);
  }
  const sr = Math.max(4000, Math.round(sampleRate));
  const key = `${fftSize}:${sr}:${bandCount}`;
  const cached = BANK_CACHE.get(key);
  if (cached) return cached;

  const half = fftSize >> 1;
  const nyquist = sr * 0.5;
  const minHz = Math.min(50, nyquist * 0.1);
  const maxHz = Math.min(18000, nyquist * 0.92);
  const erbLo = hzToErbRate(minHz);
  const erbHi = hzToErbRate(Math.max(minHz * 2, maxHz));

  const centerHz = new Float64Array(bandCount);
  const centerErb = new Float64Array(bandCount);
  for (let b = 0; b < bandCount; b++) {
    const u = bandCount === 1 ? 0.5 : b / (bandCount - 1);
    const e = erbLo + (erbHi - erbLo) * u;
    centerErb[b] = e;
    centerHz[b] = erbRateToHz(e);
  }

  const rawWeights: Float64Array[] = [];
  for (let b = 0; b < bandCount; b++) {
    rawWeights.push(new Float64Array(half + 1));
  }

  // 各周波数ビン k（0..half）で隣接する中心間を raised-cosine で重み付けし、
  // Band 0 は DC（k=0）まで、Band B-1 は Nyquist（k=half）までフラット翼で延長する。
  for (let k = 0; k <= half; k++) {
    const fHz = (k * sr) / fftSize;
    const e = hzToErbRate(fHz);
    if (e <= centerErb[0]!) {
      rawWeights[0]![k] = 1;
    } else if (e >= centerErb[bandCount - 1]!) {
      rawWeights[bandCount - 1]![k] = 1;
    } else {
      // 属する区間 [b, b+1] を探索
      let b = 0;
      while (b < bandCount - 2 && e > centerErb[b + 1]!) b++;
      const e0 = centerErb[b]!;
      const e1 = centerErb[b + 1]!;
      const t = e1 > e0 ? (e - e0) / (e1 - e0) : 0;
      // cos^2 + sin^2 === 1 により解析と合成の両方に W_b(k) を掛けても完全再構成となる
      rawWeights[b]![k] = Math.cos(t * Math.PI * 0.5);
      rawWeights[b + 1]![k] = Math.sin(t * Math.PI * 0.5);
    }
  }

  // 数値誤差除去のため各ビンで Σ W_b(k)^2 = 1 へ正規化
  for (let k = 0; k <= half; k++) {
    let sumSq = 0;
    for (let b = 0; b < bandCount; b++) {
      const w = rawWeights[b]![k]!;
      sumSq += w * w;
    }
    if (sumSq > 1e-18) {
      const inv = 1 / Math.sqrt(sumSq);
      for (let b = 0; b < bandCount; b++) {
        rawWeights[b]![k] = rawWeights[b]![k]! * inv;
      }
    } else {
      rawWeights[0]![k] = 1;
    }
  }

  const binStart = new Int32Array(bandCount);
  const binEnd = new Int32Array(bandCount);
  for (let b = 0; b < bandCount; b++) {
    const w = rawWeights[b]!;
    let s = half + 1;
    let e = 0;
    for (let k = 0; k <= half; k++) {
      if (w[k]! > 1e-12) {
        if (k < s) s = k;
        e = k + 1;
      }
    }
    binStart[b] = s > e ? 0 : s;
    binEnd[b] = e;
  }

  const bank: ErbFilterBank = {
    fftSize,
    half,
    sampleRate: sr,
    bandCount,
    centerHz,
    weights: rawWeights,
    binStart,
    binEnd,
  };
  if (BANK_CACHE.size < 32) {
    BANK_CACHE.set(key, bank);
  }
  return bank;
}

/** 1 フレームの複素 FFT（re, im 長さ fftSize）から各 ERB バンドの平均パワー（線形エネルギー）を算出する。 */
export function computeErbBandEnergies(
  re: Float64Array,
  im: Float64Array,
  bank: ErbFilterBank,
  out: Float64Array,
): void {
  const half = bank.half;
  const invN2 = 1 / (bank.fftSize * bank.fftSize);
  for (let b = 0; b < bank.bandCount; b++) {
    const w = bank.weights[b]!;
    const s = bank.binStart[b]!;
    const e = bank.binEnd[b]!;
    let energy = 0;
    for (let k = s; k < e; k++) {
      const wk = w[k]!;
      const mag2 = re[k]! * re[k]! + im[k]! * im[k]!;
      const mult = k === 0 || k === half ? 1 : 2;
      energy += mag2 * wk * wk * mult;
    }
    out[b] = energy * invN2;
  }
}

/**
 * Schroeder 型の臨界帯域同時マスキング拡散（ERB 距離に応じた上下非対称スロープ）＋
 * 前フレームからの順向マスキング（forwardDecay）でマスキング閾値パワー M(b) を計算する。
 */
export function computeErbMaskingThresholds(
  bandEnergy: Float64Array,
  prevMask: Float64Array | null,
  forwardDecay: number,
  outMask: Float64Array,
): void {
  const B = bandEnergy.length;
  // 上向きスロープ（低域→高域のマスクは強い：-10 dB/ERB 相当）、下向きスロープ（高域→低域：-22 dB/ERB 相当）
  // 24 バンドで約 1.4 ERB/band 相当の拡散係数
  const upSpread = Math.pow(10, -1.2);   // 約 -12 dB / band step
  const downSpread = Math.pow(10, -2.5); // 約 -25 dB / band step
  // 帯域内トーン/ノイズ混合の基準マスキングオフセット（約 -6 dB）
  const selfOffset = 0.25;

  for (let b = 0; b < B; b++) {
    let m = bandEnergy[b]! * selfOffset;
    // 下側バンドからの上向き拡散
    let gUp = selfOffset;
    for (let k = b - 1; k >= Math.max(0, b - 5); k--) {
      gUp *= upSpread;
      m += bandEnergy[k]! * gUp;
    }
    // 上側バンドからの下向き拡散
    let gDn = selfOffset;
    for (let k = b + 1; k <= Math.min(B - 1, b + 3); k++) {
      gDn *= downSpread;
      m += bandEnergy[k]! * gDn;
    }
    if (prevMask && forwardDecay > 0) {
      const fwd = prevMask[b]! * forwardDecay;
      if (fwd > m) m = fwd;
    }
    outMask[b] = m;
  }
}

export interface StftFrames {
  readonly fftSize: number;
  readonly hop: number;
  readonly numFrames: number;
  readonly frameStarts: Int32Array;
  /** 各フレームの複素スペクトル（長さ numFrames * (half + 1)）。 */
  readonly re: Float64Array;
  readonly im: Float64Array;
  readonly win: Float64Array;
  readonly length: number;
  readonly loop: boolean;
}

/**
 * 信号の先頭サンプル（t=0）を損なわず、loop: true 時は任意長 numSamples に対して
 * 周期インデックス参照で完全シームレスな STFT 解析を実行する。
 */
export function analyzeStft(
  signal: Float64Array,
  fftSize: number,
  hop: number,
  loop: boolean,
): StftFrames {
  if (fftSize < 16 || (fftSize & (fftSize - 1)) !== 0) {
    throw new Error(`analyzeStft: fftSize must be power of two >= 16 (got ${fftSize})`);
  }
  if (!Number.isInteger(hop) || hop < 1 || hop > (fftSize >> 1)) {
    throw new Error(`analyzeStft: hop must be an integer in [1, ${fftSize >> 1}] (got ${hop})`);
  }
  const len = signal.length;
  const half = fftSize >> 1;
  const win = hannWindow(fftSize);

  const starts: number[] = [];
  if (loop && len > 0) {
    // 任意長 len でも終端→先頭のラップ間隔が他と同じになるよう円環上に均等配置する
    const count = Math.max(1, Math.round(len / hop));
    for (let f = 0; f < count; f++) {
      starts.push(Math.round((f * len) / count));
    }
  } else {
    // t=0 のアタックが窓端に潰されないよう -fftSize + hop から開始
    for (let s = -fftSize + hop; s < len; s += hop) {
      starts.push(s);
    }
  }
  const numFrames = starts.length;
  const frameStarts = Int32Array.from(starts);
  const stride = half + 1;
  const outRe = new Float64Array(numFrames * stride);
  const outIm = new Float64Array(numFrames * stride);
  const tmpRe = new Float64Array(fftSize);
  const tmpIm = new Float64Array(fftSize);

  for (let f = 0; f < numFrames; f++) {
    const start = frameStarts[f]!;
    tmpRe.fill(0);
    tmpIm.fill(0);
    for (let j = 0; j < fftSize; j++) {
      let idx = start + j;
      if (loop && len > 0) {
        idx = ((idx % len) + len) % len;
        tmpRe[j] = signal[idx]! * win[j]!;
      } else if (idx >= 0 && idx < len) {
        tmpRe[j] = signal[idx]! * win[j]!;
      }
    }
    fftInPlace(tmpRe, tmpIm);
    const base = f * stride;
    for (let k = 0; k <= half; k++) {
      outRe[base + k] = tmpRe[k]!;
      outIm[base + k] = tmpIm[k]!;
    }
  }

  return {
    fftSize,
    hop,
    numFrames,
    frameStarts,
    re: outRe,
    im: outIm,
    win,
    length: len,
    loop,
  };
}

/**
 * analyzeStft の結果を重み二乗和正規化オーバーラップ加算で時間領域へ完全再構成する。
 */
export function synthesizeStft(frames: StftFrames): Float64Array {
  const { fftSize, numFrames, frameStarts, re, im, win, length, loop } = frames;
  const half = fftSize >> 1;
  const stride = half + 1;
  const out = new Float64Array(length);
  const wSum = new Float64Array(length);
  const tmpRe = new Float64Array(fftSize);
  const tmpIm = new Float64Array(fftSize);

  for (let f = 0; f < numFrames; f++) {
    const base = f * stride;
    tmpRe[0] = re[base]!;
    tmpIm[0] = 0;
    for (let k = 1; k < half; k++) {
      const r = re[base + k]!;
      const m = im[base + k]!;
      tmpRe[k] = r;
      tmpIm[k] = m;
      tmpRe[fftSize - k] = r;
      tmpIm[fftSize - k] = -m;
    }
    tmpRe[half] = re[base + half]!;
    tmpIm[half] = 0;

    ifftInPlace(tmpRe, tmpIm);

    const start = frameStarts[f]!;
    for (let j = 0; j < fftSize; j++) {
      const w = win[j]!;
      let idx = start + j;
      if (loop && length > 0) {
        idx = ((idx % length) + length) % length;
        out[idx] = out[idx]! + tmpRe[j]! * w;
        wSum[idx] = wSum[idx]! + w * w;
      } else if (idx >= 0 && idx < length) {
        out[idx] = out[idx]! + tmpRe[j]! * w;
        wSum[idx] = wSum[idx]! + w * w;
      }
    }
  }

  for (let i = 0; i < length; i++) {
    const ws = wSum[i]!;
    out[i] = ws > 1e-12 ? clampFinite(out[i]! / ws, -64, 64) : 0;
  }
  return out;
}

/** 任意バッファの指定区間 [startSample, endSample) に対する 24 バンド ERB エネルギー平均を高速算出する。 */
export function computeWindowedErbProfile(
  left: Float64Array,
  right: Float64Array,
  startSample: number,
  endSample: number,
  sampleRate: number,
  fftSize = 1024,
): Float64Array {
  const bank = getErbFilterBank(fftSize, sampleRate);
  const accum = new Float64Array(bank.bandCount);
  const s0 = Math.max(0, Math.min(left.length, startSample));
  const s1 = Math.max(s0, Math.min(left.length, endSample));
  const len = s1 - s0;
  if (len === 0) return accum;

  const hop = fftSize >> 1;
  const win = hannWindow(fftSize);
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const frameBandsL = new Float64Array(bank.bandCount);
  const frameBandsR = new Float64Array(bank.bandCount);
  let frames = 0;

  // 窓開始点 s0 の単発インパルスが Hann 端の 0 重みに消されないよう s0 - hop から開始し、
  // L/R 各チャネルのパワーを個別計算してから平均することで反相ステレオ（R = -L）の打ち消しを防ぐ
  for (let pos = s0 - hop; pos < s1; pos += hop) {
    re.fill(0);
    im.fill(0);
    for (let j = 0; j < fftSize; j++) {
      const idx = pos + j;
      if (idx >= s0 && idx < s1) {
        re[j] = left[idx]! * win[j]!;
      }
    }
    fftInPlace(re, im);
    computeErbBandEnergies(re, im, bank, frameBandsL);

    re.fill(0);
    im.fill(0);
    for (let j = 0; j < fftSize; j++) {
      const idx = pos + j;
      if (idx >= s0 && idx < s1) {
        re[j] = right[idx]! * win[j]!;
      }
    }
    fftInPlace(re, im);
    computeErbBandEnergies(re, im, bank, frameBandsR);

    for (let b = 0; b < bank.bandCount; b++) {
      accum[b] = accum[b]! + 0.5 * (frameBandsL[b]! + frameBandsR[b]!);
    }
    frames++;
  }

  if (frames > 0) {
    const inv = 1 / frames;
    for (let b = 0; b < bank.bandCount; b++) {
      accum[b] = accum[b]! * inv;
    }
  }
  return accum;
}
