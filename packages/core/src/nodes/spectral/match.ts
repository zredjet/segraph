// spectral.match — 参照音声（ref）のスペクトル特性・質感カーブを in へ自動転写する STFT トーンマッチング。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { fftInPlace, hannWindow, ifftInPlace } from "../../dsp/fft";
import { defineNode, p } from "../define";

function computeLtas(left: Float64Array, right: Float64Array, n: number, win: Float64Array): Float64Array {
  const half = n >> 1;
  const hop = n >> 1;
  const ltas = new Float64Array(half + 1);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const total = left.length;
  let frames = 0;

  for (let start = 0; start < total; start += hop) {
    re.fill(0);
    im.fill(0);
    let energy = 0;
    for (let j = 0; j < n; j++) {
      const idx = start + j;
      if (idx < total) {
        const s = 0.5 * (left[idx]! + right[idx]!) * win[j]!;
        re[j] = s;
        energy += s * s;
      }
    }
    if (energy < 1e-9) continue;
    fftInPlace(re, im);
    for (let k = 0; k <= half; k++) {
      ltas[k] = ltas[k]! + Math.hypot(re[k]!, im[k]!);
    }
    frames++;
  }

  if (frames > 0) {
    const inv = 1 / frames;
    for (let k = 0; k <= half; k++) ltas[k] = ltas[k]! * inv;
  }
  return ltas;
}

function smoothSpectrum(arr: Float64Array, radius: number): Float64Array {
  const len = arr.length;
  const out = new Float64Array(len);
  const r = Math.max(0, Math.round(radius));
  if (r === 0) {
    out.set(arr);
    return out;
  }
  for (let k = 0; k < len; k++) {
    // 対数周波数感覚に近づけるため高域ほど窓幅を緩やかに広げる
    const localR = Math.max(1, Math.round(r * (0.4 + (k / len) * 2.2)));
    const lo = Math.max(0, k - localR);
    const hi = Math.min(len - 1, k + localR);
    let sum = 0;
    for (let j = lo; j <= hi; j++) sum += arr[j]!;
    out[k] = sum / (hi - lo + 1);
  }
  return out;
}

export default defineNode({
  type: "spectral.match",
  summary: "参照音声（ref）の平均スペクトル重心・EQ カーブを in へゼロ位相で自動転写するトーンマッチング（実録質感クローン用）",
  inputs: {
    in: { doc: "音質を近づける対象音声" },
    ref: { doc: "スペクトル特性の参照元音声（audio.load や別シンセ等）" },
  },
  params: {
    fftSize: p.enum({
      values: ["512", "1024", "2048"],
      default: "1024",
      doc: "スペクトル分析・適用に使う FFT サイズ",
    }),
    amount: p.number({
      default: 0.75,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      animatable: false,
      doc: "参照スペクトルへの寄せる強さ（0=変化なし, 1=完全一致カーブ）",
    }),
    smooth: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "転写カーブの滑らかさ（大きいほど広いトーン傾向、小さいほど鋭い共振ピークまでコピー）",
    }),
    maxBoostDb: p.number({
      default: 14,
      min: 3,
      max: 24,
      hardMin: 1,
      hardMax: 30,
      unit: "dB",
      animatable: false,
      doc: "1 ビンあたりの最大ブースト／カット制限（ノイズ持ち上げ暴走を防ぐ）",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とマッチ後音声の混合比",
    }),
  },
  example: {
    fftSize: "1024",
    amount: 0.8,
    smooth: 0.35,
    maxBoostDb: 14,
    mix: 1,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const ref = ctx.inputs.ref!;
    const n = Number(ctx.enum("fftSize"));
    const half = n >> 1;
    const hop = n >> 2;
    const amount = clamp(ctx.number("amount").first(), 0, 1.5);
    const smooth = clamp(ctx.number("smooth").first(), 0, 1);
    const maxBoostDb = clamp(ctx.number("maxBoostDb").first(), 1, 30);
    const mixStream = ctx.number("mix");

    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const win = hannWindow(n);

    const smoothRadius = Math.round(1 + smooth * (half * 0.06));
    const srcLtas = smoothSpectrum(computeLtas(src.left, src.right, n, win), smoothRadius);
    const refLtas = smoothSpectrum(computeLtas(ref.left, ref.right, n, win), smoothRadius);

    // 全体レベル差を相殺してから相対スペクトル比を算出
    let srcMean = 0;
    let refMean = 0;
    for (let k = 1; k < half; k++) {
      srcMean += srcLtas[k]!;
      refMean += refLtas[k]!;
    }
    const normSrc = Math.max(1e-9, srcMean / Math.max(1, half - 1));
    const normRef = Math.max(1e-9, refMean / Math.max(1, half - 1));
    const maxLin = Math.pow(10, maxBoostDb / 20);
    const minLin = 1 / maxLin;

    const gainCurve = new Float64Array(half + 1);
    gainCurve[0] = 0;
    for (let k = 1; k <= half; k++) {
      const sVal = srcLtas[k]! / normSrc + 0.03;
      const rVal = refLtas[k]! / normRef + 0.03;
      const ratio = clamp(rVal / sVal, minLin, maxLin);
      gainCurve[k] = Math.pow(ratio, amount);
    }

    const accL = new Float64Array(total);
    const accR = new Float64Array(total);
    const norm = new Float64Array(total);
    const reL = new Float64Array(n);
    const imL = new Float64Array(n);
    const reR = new Float64Array(n);
    const imR = new Float64Array(n);

    for (let frameStart = -n + hop; frameStart < total; frameStart += hop) {
      reL.fill(0);
      imL.fill(0);
      reR.fill(0);
      imR.fill(0);
      for (let j = 0; j < n; j++) {
        const idx = frameStart + j;
        if (idx >= 0 && idx < total) {
          const w = win[j]!;
          reL[j] = src.left[idx]! * w;
          reR[j] = src.right[idx]! * w;
        }
      }

      fftInPlace(reL, imL);
      fftInPlace(reR, imR);

      reL[0] = 0;
      imL[0] = 0;
      reR[0] = 0;
      imR[0] = 0;
      for (let k = 1; k < half; k++) {
        const g = gainCurve[k]!;
        reL[k] = reL[k]! * g;
        imL[k] = imL[k]! * g;
        reL[n - k] = reL[n - k]! * g;
        imL[n - k] = imL[n - k]! * g;

        reR[k] = reR[k]! * g;
        imR[k] = imR[k]! * g;
        reR[n - k] = reR[n - k]! * g;
        imR[n - k] = imR[n - k]! * g;
      }
      const gHalf = gainCurve[half]!;
      reL[half] = reL[half]! * gHalf;
      imL[half] = imL[half]! * gHalf;
      reR[half] = reR[half]! * gHalf;
      imR[half] = imR[half]! * gHalf;

      ifftInPlace(reL, imL);
      ifftInPlace(reR, imR);

      for (let j = 0; j < n; j++) {
        const idx = frameStart + j;
        if (idx >= 0 && idx < total) {
          const w = win[j]!;
          accL[idx] = accL[idx]! + reL[j]! * w;
          accR[idx] = accR[idx]! + reR[j]! * w;
          norm[idx] = norm[idx]! + w * w;
        }
      }
    }

    // 入力 RMS に自動レベル合わせしてクリップや過度な音量変化を防止
    let inSq = 0;
    let wetSq = 0;
    for (let i = 0; i < total; i++) {
      const denom = Math.max(1e-6, norm[i]!);
      const wL = accL[i]! / denom;
      const wR = accR[i]! / denom;
      accL[i] = wL;
      accR[i] = wR;
      inSq += src.left[i]! * src.left[i]! + src.right[i]! * src.right[i]!;
      wetSq += wL * wL + wR * wR;
    }
    const rmsMatch = wetSq > 1e-12 ? clamp(Math.sqrt(inSq / wetSq), 0.25, 4.0) : 1;

    for (let i = 0; i < total; i++) {
      const m = clamp(mixStream.at(i), 0, 1);
      out.left[i] = src.left[i]! * (1 - m) + accL[i]! * rmsMatch * m;
      out.right[i] = src.right[i]! * (1 - m) + accR[i]! * rmsMatch * m;
    }

    return out;
  },
});
