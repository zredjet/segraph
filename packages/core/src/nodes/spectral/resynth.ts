// spectral.resynth — SMS（正弦波倍音＋確率的残差）分解＆再合成ノード（残差の擦れ・息・砂利質感を位相ボケゼロで保ったまま倍音を自在変形）。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { fftInPlace, hannWindow, ifftInPlace } from "../../dsp/fft";
import { defineNode, p } from "../define";

function medianLocal(mags: Float64Array, k: number, half: number, scratch: Float64Array): number {
  const lo = Math.max(0, k - 4);
  const hi = Math.min(half, k + 4);
  let len = 0;
  for (let j = lo; j <= hi; j++) {
    scratch[len++] = mags[j]!;
  }
  for (let i = 1; i < len; i++) {
    const key = scratch[i]!;
    let j = i - 1;
    while (j >= 0 && scratch[j]! > key) {
      scratch[j + 1] = scratch[j]!;
      j--;
    }
    scratch[j + 1] = key;
  }
  return scratch[len >> 1]!;
}

function resynthChannel(
  input: Float64Array,
  n: number,
  win: Float64Array,
  pitchAt: (idx: number) => number,
  inharmAt: (idx: number) => number,
  tonalGain: number,
  residualGain: number,
  residualTone: number,
  sensitivity: number,
): Float64Array {
  const total = input.length;
  const out = new Float64Array(total);
  const weightSum = new Float64Array(total);
  const half = n >> 1;
  const hop = n >> 2;
  const tau = Math.PI * 2;
  const omegaStep = (tau * hop) / n;

  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const mags = new Float64Array(half + 1);
  const phases = new Float64Array(half + 1);
  const prevPhase = new Float64Array(half + 1);
  const synPhase = new Float64Array(half + 1);
  const sinMask = new Float64Array(half + 1);
  const dstAmp = new Float64Array(half + 1);
  const dstFreqAcc = new Float64Array(half + 1);
  const reOut = new Float64Array(n);
  const imOut = new Float64Array(n);
  const scratch = new Float64Array(16);

  // ピーク検出の閾値倍率（sensitivity が高いほど繊細な倍音も正弦波側へ分離）
  const peakRatio = 3.2 - sensitivity * 2.0;

  for (let start = 0; start < total; start += hop) {
    re.fill(0);
    im.fill(0);
    let energy = 0;
    for (let j = 0; j < n; j++) {
      const idx = start + j;
      if (idx < total) {
        const s = input[idx]! * win[j]!;
        re[j] = s;
        energy += s * s;
      }
    }

    if (energy < 1e-12) {
      for (let j = 0; j < n; j++) {
        const idx = start + j;
        if (idx < total) weightSum[idx] = weightSum[idx]! + win[j]! * win[j]!;
      }
      continue;
    }

    fftInPlace(re, im);

    for (let k = 0; k <= half; k++) {
      mags[k] = Math.hypot(re[k]!, im[k]!);
      phases[k] = Math.atan2(im[k]!, re[k]!);
    }

    // 1) 正弦波倍音ピークマスク（局所メディアン床に対する鋭い突出ピークとその裾）を算出
    sinMask.fill(0);
    for (let k = 2; k < half - 1; k++) {
      const m = mags[k]!;
      if (m > mags[k - 1]! && m >= mags[k + 1]!) {
        const floor = medianLocal(mags, k, half, scratch);
        if (m > floor * peakRatio + 1e-7) {
          const prom = clamp((m / Math.max(1e-8, floor) - peakRatio * 0.7) / Math.max(0.5, peakRatio), 0, 1);
          sinMask[k] = Math.max(sinMask[k]!, prom);
          sinMask[k - 1] = Math.max(sinMask[k - 1]!, prom * 0.75);
          sinMask[k + 1] = Math.max(sinMask[k + 1]!, prom * 0.75);
        }
      }
    }

    const centerIdx = Math.min(total - 1, start + half);
    const pitchSt = clamp(pitchAt(centerIdx), -24, 24);
    const pitchRatio = Math.pow(2, pitchSt / 12);
    const inharm = clamp(inharmAt(centerIdx), -0.5, 1.0);

    reOut.fill(0);
    imOut.fill(0);

    // 2) 確率的残差（擦れ・息・砂利ザラつき）を原位相・原帯域で生々しく保持＋ティルト補正
    if (residualGain > 0.0001) {
      for (let k = 0; k <= half; k++) {
        const resW = 1 - sinMask[k]!;
        if (resW <= 1e-4) continue;
        // residualTone: -1 で暗く、+1 で明るく高域の息・ザラつきを際立たせる
        const freqNorm = k / half;
        const tilt = residualTone === 0 ? 1 : Math.pow(Math.max(0.05, freqNorm * 8), residualTone * 0.35);
        const g = resW * residualGain * clamp(tilt, 0.25, 3.0);
        reOut[k] = re[k]! * g;
        imOut[k] = im[k]! * g;
      }
    }

    // 3) 正弦波倍音成分のみをピッチシフト＆非調和ストレッチ再合成（各出力ビンにつき位相更新は 1 フレーム 1 回のみ）
    if (tonalGain > 0.0001) {
      dstAmp.fill(0);
      dstFreqAcc.fill(0);
      for (let k = 1; k < half; k++) {
        const sw = sinMask[k]!;
        if (sw <= 1e-4) continue;

        // 瞬時周波数（位相進行量）を推定
        let dp = phases[k]! - prevPhase[k]! - omegaStep * k;
        dp -= tau * Math.round(dp / tau);
        const trueFreqBins = k + dp / omegaStep;

        // ピッチシフト＋非調和ストレッチ（倍音番号が高いほど周波数比を広げる／縮める）
        const warp = 1 + inharm * Math.pow(k / half, 1.15) * 0.85;
        const dstBinF = trueFreqBins * pitchRatio * warp;
        const dstK = Math.round(dstBinF);
        if (dstK < 1 || dstK >= half) continue;

        const amp = mags[k]! * sw * tonalGain;
        dstAmp[dstK] = dstAmp[dstK]! + amp;
        dstFreqAcc[dstK] = dstFreqAcc[dstK]! + dstBinF * amp;
      }

      for (let dstK = 1; dstK < half; dstK++) {
        const amp = dstAmp[dstK]!;
        if (amp <= 1e-9) continue;
        const avgBinF = dstFreqAcc[dstK]! / amp;
        const nextPh = synPhase[dstK]! + omegaStep * avgBinF;
        synPhase[dstK] = nextPh - tau * Math.floor(nextPh / tau);
        reOut[dstK] = reOut[dstK]! + amp * Math.cos(synPhase[dstK]!);
        imOut[dstK] = imOut[dstK]! + amp * Math.sin(synPhase[dstK]!);
      }
    }

    for (let k = 0; k <= half; k++) {
      prevPhase[k] = phases[k]!;
    }
    for (let k = 1; k < half; k++) {
      reOut[n - k] = reOut[k]!;
      imOut[n - k] = -imOut[k]!;
    }

    ifftInPlace(reOut, imOut);

    for (let j = 0; j < n; j++) {
      const idx = start + j;
      if (idx < total) {
        const w = win[j]!;
        out[idx] = out[idx]! + reOut[j]! * w;
        weightSum[idx] = weightSum[idx]! + w * w;
      }
    }
  }

  for (let i = 0; i < total; i++) {
    const ws = weightSum[i]!;
    if (ws > 1e-6) out[i] = out[i]! / ws;
  }
  return out;
}

export default defineNode({
  type: "spectral.resynth",
  summary: "入力音を『正弦波倍音』と『生々しい擦れ・息・ノイズ残差』へ SMS 分離し、残差の質感を保ったまま倍音だけ音程／非調和変形する",
  inputs: {
    in: { doc: "SMS 分離再合成する入力音声" },
  },
  params: {
    pitch: p.number({
      default: 0,
      min: -12,
      max: 12,
      hardMin: -24,
      hardMax: 24,
      unit: "st",
      doc: "正弦波倍音だけのピッチシフト量（残差ノイズの息・ザラつきは原帯域のまま保たれる）",
    }),
    inharmonic: p.number({
      default: 0,
      min: -0.35,
      max: 0.75,
      hardMin: -0.5,
      hardMax: 1.0,
      doc: "倍音列の非調和ストレッチ（上げると声や楽器が異形金属・クリスタル化する）",
    }),
    tonalGain: p.number({
      default: 0,
      min: -36,
      max: 12,
      hardMin: -96,
      hardMax: 24,
      unit: "dB",
      animatable: false,
      doc: "正弦波倍音成分の出力ゲイン",
    }),
    residualGain: p.number({
      default: 0,
      min: -36,
      max: 12,
      hardMin: -96,
      hardMax: 24,
      unit: "dB",
      animatable: false,
      doc: "非調和残差（息・擦れ・アタック粒子）の出力ゲイン",
    }),
    residualTone: p.number({
      default: 0,
      min: -1,
      max: 1,
      hardMin: -1,
      hardMax: 1,
      animatable: false,
      doc: "残差成分の明るさティルト（負で重く、正で空気・ザラつきを強調）",
    }),
    sensitivity: p.number({
      default: 0.55,
      min: 0.1,
      max: 0.95,
      hardMin: 0.05,
      hardMax: 1.0,
      animatable: false,
      doc: "正弦波ピーク検出の感度（高いほど多くの成分を倍音側へ分離）",
    }),
    fftSize: p.enum({
      values: ["512", "1024", "2048"],
      default: "1024",
      doc: "SMS 分離に使う FFT サイズ",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音と再合成出力の混合比",
    }),
  },
  example: {
    pitch: -7,
    inharmonic: 0.18,
    tonalGain: 0,
    residualGain: 2,
    residualTone: 0.2,
    sensitivity: 0.6,
    fftSize: "1024",
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const pitchStream = ctx.number("pitch");
    const inharmStream = ctx.number("inharmonic");
    const tonalGain = dbToGain(ctx.number("tonalGain").first());
    const residualGain = dbToGain(ctx.number("residualGain").first());
    const residualTone = clamp(ctx.number("residualTone").first(), -1, 1);
    const sensitivity = clamp(ctx.number("sensitivity").first(), 0.05, 1.0);
    const fftSize = Number(ctx.enum("fftSize")) || 1024;
    const mixStream = ctx.number("mix");

    const win = hannWindow(fftSize);
    const pitchAt = (i: number) => pitchStream.at(i);
    const inharmAt = (i: number) => inharmStream.at(i);

    const wetL = resynthChannel(src.left, fftSize, win, pitchAt, inharmAt, tonalGain, residualGain, residualTone, sensitivity);
    const wetR = resynthChannel(src.right, fftSize, win, pitchAt, inharmAt, tonalGain, residualGain, residualTone, sensitivity);

    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    for (let i = 0; i < total; i++) {
      const mix = clamp(mixStream.at(i), 0, 1);
      out.left[i] = src.left[i]! * (1 - mix) + wetL[i]! * mix;
      out.right[i] = src.right[i]! * (1 - mix) + wetR[i]! * mix;
    }

    return out;
  },
});
