// 決定的 FFT / STFT・4x トゥルーピーク・K-weighting (LUFS)・ピッチ推定（純粋 TypeScript）。

import { clamp } from "./buffer";

/** 基数 2 Cooley-Tukey インプレース FFT（N は 2 の冪乗）。 */
export function fftInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  // ビット反転並べ替え
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wCos = Math.cos(ang);
    const wSin = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j]!;
        const uIm = im[i + j]!;
        const vRe = re[i + j + half]! * curRe - im[i + j + half]! * curIm;
        const vIm = re[i + j + half]! * curIm + im[i + j + half]! * curRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = curRe * wCos - curIm * wSin;
        curIm = curRe * wSin + curIm * wCos;
        curRe = nextRe;
      }
    }
  }
}

/** 基数 2 インプレース逆 FFT（N は 2 の冪乗）。 */
export function ifftInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 0; i < n; i++) im[i] = -im[i]!;
  fftInPlace(re, im);
  const invN = 1 / n;
  for (let i = 0; i < n; i++) {
    re[i] = re[i]! * invN;
    im[i] = -im[i]! * invN;
  }
}

/** オーバーラップアド FFT 畳み込み（1 チャンネル、出力長は input.length）。 */
export function convolveMonoFft(input: Float64Array, ir: Float64Array): Float64Array {
  const inLen = input.length;
  const irLen = ir.length;
  const out = new Float64Array(inLen);
  if (inLen === 0 || irLen === 0) return out;

  // パーティション幅 B（IR を B サンプルずつ分割して高速畳み込み）
  const blockSize = 1024;
  const fftSize = blockSize * 2;
  const numParts = Math.ceil(irLen / blockSize);

  const partRe: Float64Array[] = [];
  const partIm: Float64Array[] = [];
  for (let p = 0; p < numParts; p++) {
    const hRe = new Float64Array(fftSize);
    const hIm = new Float64Array(fftSize);
    const off = p * blockSize;
    const copyLen = Math.min(blockSize, irLen - off);
    for (let k = 0; k < copyLen; k++) hRe[k] = ir[off + k]!;
    fftInPlace(hRe, hIm);
    partRe.push(hRe);
    partIm.push(hIm);
  }

  const numInBlocks = Math.ceil(inLen / blockSize);
  const fdlRe: Float64Array[] = Array.from({ length: numParts }, () => new Float64Array(fftSize));
  const fdlIm: Float64Array[] = Array.from({ length: numParts }, () => new Float64Array(fftSize));
  const accRe = new Float64Array(fftSize);
  const accIm = new Float64Array(fftSize);
  const overlap = new Float64Array(blockSize);

  let fdlHead = 0;
  for (let b = 0; b < numInBlocks; b++) {
    const xRe = fdlRe[fdlHead]!;
    const xIm = fdlIm[fdlHead]!;
    xRe.fill(0);
    xIm.fill(0);
    const inOff = b * blockSize;
    const copyLen = Math.min(blockSize, inLen - inOff);
    for (let k = 0; k < copyLen; k++) xRe[k] = input[inOff + k]!;
    fftInPlace(xRe, xIm);

    accRe.fill(0);
    accIm.fill(0);
    for (let p = 0; p < numParts; p++) {
      const idx = (fdlHead - p + numParts) % numParts;
      const dRe = fdlRe[idx]!;
      const dIm = fdlIm[idx]!;
      const hRe = partRe[p]!;
      const hIm = partIm[p]!;
      for (let k = 0; k < fftSize; k++) {
        const dr = dRe[k]!;
        const di = dIm[k]!;
        const hr = hRe[k]!;
        const hi = hIm[k]!;
        accRe[k] = accRe[k]! + dr * hr - di * hi;
        accIm[k] = accIm[k]! + dr * hi + di * hr;
      }
    }
    ifftInPlace(accRe, accIm);

    const outCopy = Math.min(blockSize, inLen - inOff);
    for (let k = 0; k < outCopy; k++) {
      out[inOff + k] = accRe[k]! + overlap[k]!;
    }
    for (let k = 0; k < blockSize; k++) {
      overlap[k] = accRe[blockSize + k]!;
    }
    fdlHead = (fdlHead + 1) % numParts;
  }

  return out;
}

export function hannWindow(size: number): Float64Array {
  const w = new Float64Array(size);
  const denom = Math.max(1, size - 1);
  for (let i = 0; i < size; i++) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
  }
  return w;
}

/** 1 窓分の振幅スペクトル（0..N/2 ビン、Hann 窓の正規化補正済み）。 */
export function computeMagnitudeSpectrum(
  mono: Float64Array,
  centerSample: number,
  fftSize: number,
  win: Float64Array,
  periodic = false,
): Float64Array {
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const start = centerSample - (fftSize >> 1);
  const len = mono.length;
  for (let k = 0; k < fftSize; k++) {
    let idx = start + k;
    if (periodic && len > 0) {
      idx = ((idx % len) + len) % len;
      re[k] = mono[idx]! * win[k]!;
    } else {
      re[k] = idx >= 0 && idx < len ? mono[idx]! * win[k]! : 0;
    }
  }
  fftInPlace(re, im);
  const bins = (fftSize >> 1) + 1;
  const mag = new Float64Array(bins);
  // Hann 窓のコヒーレントゲイン = 0.5 なので片側スペクトル正規化係数は 4 / fftSize
  const scale = 4 / fftSize;
  for (let b = 0; b < bins; b++) {
    const m = Math.hypot(re[b]!, im[b]!) * (b === 0 || b === bins - 1 ? scale * 0.5 : scale);
    mag[b] = m;
  }
  return mag;
}

const TRUE_PEAK_TAPS = 4;
const TRUE_PEAK_KERNELS: readonly Float64Array[] = (() => {
  const kernels: Float64Array[] = [];
  for (const frac of [0.25, 0.5, 0.75]) {
    const k = new Float64Array(TRUE_PEAK_TAPS * 2);
    let sum = 0;
    for (let m = -TRUE_PEAK_TAPS + 1; m <= TRUE_PEAK_TAPS; m++) {
      const x = m - frac;
      let w = 1;
      if (Math.abs(x) > 1e-9) {
        const px = Math.PI * x;
        const pa = px / TRUE_PEAK_TAPS;
        w = (Math.sin(px) / px) * (Math.sin(pa) / pa);
      }
      k[m + TRUE_PEAK_TAPS - 1] = w;
      sum += w;
    }
    for (let j = 0; j < k.length; j++) k[j] = k[j]! / sum;
    kernels.push(k);
  }
  return kernels;
})();

/** 4x オーバーサンプリング（8 タップ Lanczos(4) カーネル）による True Peak 線形値。 */
export function estimateTruePeak(samples: Float64Array): number {
  const n = samples.length;
  let maxPeak = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(samples[i]!);
    if (a > maxPeak) maxPeak = a;
  }
  if (n < 4) return maxPeak;

  const taps = TRUE_PEAK_TAPS;
  for (let i = 0; i < n - 1; i++) {
    for (let p = 0; p < 3; p++) {
      const ker = TRUE_PEAK_KERNELS[p]!;
      let acc = 0;
      for (let m = -taps + 1; m <= taps; m++) {
        const idx = clamp(i + m, 0, n - 1);
        acc += samples[idx]! * ker[m + taps - 1]!;
      }
      const a = Math.abs(acc);
      if (a > maxPeak) maxPeak = a;
    }
  }
  return maxPeak;
}

/**
 * ステレオバッファ各サンプル位置の 4x オーバーサンプリング True Peak 包絡（線形値）を返す。
 * `dyn.limiter` の `truePeak: true` モードで ISP 超過（W_CLIPPING）を防ぐために共有利用する。
 */
export function computeTruePeakEnvelope(left: Float64Array, right: Float64Array): Float64Array {
  const n = left.length;
  const env = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    env[i] = Math.max(Math.abs(left[i]!), Math.abs(right[i]!));
  }
  if (n < 4) return env;

  const taps = TRUE_PEAK_TAPS;
  for (let i = 0; i < n - 1; i++) {
    let subPeak = 0;
    for (let p = 0; p < 3; p++) {
      const ker = TRUE_PEAK_KERNELS[p]!;
      let accL = 0;
      let accR = 0;
      for (let m = -taps + 1; m <= taps; m++) {
        const idx = clamp(i + m, 0, n - 1);
        const w = ker[m + taps - 1]!;
        accL += left[idx]! * w;
        accR += right[idx]! * w;
      }
      const a = Math.max(Math.abs(accL), Math.abs(accR));
      if (a > subPeak) subPeak = a;
    }
    if (subPeak > env[i]!) env[i] = subPeak;
    if (subPeak > env[i + 1]!) env[i + 1] = subPeak;
  }
  return env;
}

/** ITU-R BS.1770 K-weighting 2 段バイカッドフィルタ（任意サンプルレート対応）。 */
export function applyKWeighting(input: Float64Array, sampleRate: number): Float64Array {
  const n = input.length;
  // Stage 1: +4dB high-shelf at ~1681.97 Hz, Q ≈ 0.707175
  const stage1 = biquadFilter(input, makeHighShelfCoeffs(1681.974450955533, 0.7071752369554196, 3.999843853973347, sampleRate));
  // Stage 2: 2nd-order high-pass at ~38.135 Hz, Q ≈ 0.500327
  const stage2 = biquadFilter(stage1, makeHighPassCoeffs(38.13547087602444, 0.5003270373238773, sampleRate));
  if (stage2.length !== n) return stage2;
  return stage2;
}

/** スマホ小型スピーカー模擬（300Hz HPF + 3400Hz LPF）。 */
export function applyPhoneFilter(input: Float64Array, sampleRate: number): Float64Array {
  const hp = biquadFilter(input, makeHighPassCoeffs(300, 0.707, sampleRate));
  return biquadFilter(hp, makeLowPassCoeffs(3400, 0.707, sampleRate));
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function makeHighPassCoeffs(fc: number, q: number, sr: number): BiquadCoeffs {
  const f = clamp(fc, 10, sr * 0.45);
  const w0 = (2 * Math.PI * f) / sr;
  const c = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: ((1 + c) * 0.5) / a0,
    b1: -(1 + c) / a0,
    b2: ((1 + c) * 0.5) / a0,
    a1: (-2 * c) / a0,
    a2: (1 - alpha) / a0,
  };
}

function makeLowPassCoeffs(fc: number, q: number, sr: number): BiquadCoeffs {
  const f = clamp(fc, 10, sr * 0.45);
  const w0 = (2 * Math.PI * f) / sr;
  const c = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: ((1 - c) * 0.5) / a0,
    b1: (1 - c) / a0,
    b2: ((1 - c) * 0.5) / a0,
    a1: (-2 * c) / a0,
    a2: (1 - alpha) / a0,
  };
}

function makeHighShelfCoeffs(fc: number, q: number, gainDb: number, sr: number): BiquadCoeffs {
  const f = clamp(fc, 10, sr * 0.45);
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * f) / sr;
  const c = Math.cos(w0);
  const s = Math.sin(w0);
  const alpha = s / (2 * q);
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
  const a0 = A + 1 - (A - 1) * c + twoSqrtAAlpha;
  return {
    b0: (A * (A + 1 + (A - 1) * c + twoSqrtAAlpha)) / a0,
    b1: (-2 * A * (A - 1 + (A + 1) * c)) / a0,
    b2: (A * (A + 1 + (A - 1) * c - twoSqrtAAlpha)) / a0,
    a1: (2 * (A - 1 - (A + 1) * c)) / a0,
    a2: (A + 1 - (A - 1) * c - twoSqrtAAlpha) / a0,
  };
}

function biquadFilter(input: Float64Array, c: BiquadCoeffs): Float64Array {
  const out = new Float64Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x0 = input[i]!;
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

/**
 * 自己相関（YIN 簡易版）による基本周波数推定（50Hz〜4000Hz）。
 * ノイズ性が高い・無音の場合は null を返す。
 */
export function estimatePitchHz(mono: Float64Array, start: number, length: number, sampleRate: number): number | null {
  const end = Math.min(mono.length, start + length);
  const winLen = Math.min(2048, end - start);
  if (winLen < 128) return null;

  // エネルギー確認
  let energy = 0;
  for (let i = 0; i < winLen; i++) {
    const v = mono[start + i]!;
    energy += v * v;
  }
  const rms = Math.sqrt(energy / winLen);
  if (rms < 0.005) return null;

  const minLag = Math.max(2, Math.floor(sampleRate / 4200));
  const maxLag = Math.min(winLen >> 1, Math.ceil(sampleRate / 50));
  if (maxLag <= minLag) return null;

  const half = winLen >> 1;
  const diff = new Float64Array(maxLag + 1);
  for (let tau = 1; tau <= maxLag; tau++) {
    let sum = 0;
    for (let j = 0; j < half; j++) {
      const d = mono[start + j]! - mono[start + j + tau]!;
      sum += d * d;
    }
    diff[tau] = sum;
  }

  // CMNDF（Cumulative Mean Normalized Difference Function）
  const cmndf = new Float64Array(maxLag + 1);
  cmndf[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    running += diff[tau]!;
    cmndf[tau] = running > 1e-12 ? (diff[tau]! * tau) / running : 1;
  }

  const threshold = 0.22;
  let bestTau = -1;
  for (let tau = minLag; tau < maxLag; tau++) {
    if (cmndf[tau]! < threshold) {
      while (tau + 1 < maxLag && cmndf[tau + 1]! < cmndf[tau]!) tau++;
      bestTau = tau;
      break;
    }
  }
  if (bestTau < 0) return null;

  // 放物線補間でサブサンプル精度の周期を求める
  const s0 = cmndf[bestTau - 1] ?? cmndf[bestTau]!;
  const s1 = cmndf[bestTau]!;
  const s2 = cmndf[bestTau + 1] ?? cmndf[bestTau]!;
  const denom = 2 * (s0 - 2 * s1 + s2);
  const shift = Math.abs(denom) > 1e-12 ? clamp((s0 - s2) / denom, -0.5, 0.5) : 0;
  const refinedTau = bestTau + shift;
  return refinedTau > 0 ? sampleRate / refinedTau : null;
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;

/** 周波数 Hz を音名＋セント（例: "E6 +3c"）に変換する。 */
export function hzToNoteString(hz: number): string {
  const midiFloat = 69 + 12 * Math.log2(hz / 440);
  const nearest = Math.round(midiFloat);
  const cents = Math.round((midiFloat - nearest) * 100);
  const noteName = NOTE_NAMES[((nearest % 12) + 12) % 12]!;
  const octave = Math.floor(nearest / 12) - 1;
  if (cents === 0) return `${noteName}${octave}`;
  return `${noteName}${octave} ${cents > 0 ? "+" : ""}${cents}c`;
}
