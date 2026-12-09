// spectral.split — STFT HPSS（Harmonic-Percussive Source Separation）によるアタック成分／持続倍音成分の分離＆再バランス。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { fftInPlace, hannWindow, ifftInPlace } from "../../dsp/fft";
import { defineNode, p } from "../define";

function medianOf(arr: Float64Array, len: number): number {
  // 窓幅 7〜9 の小配列なので挿入ソートが最速かつアロケーションゼロ
  for (let i = 1; i < len; i++) {
    const key = arr[i]!;
    let j = i - 1;
    while (j >= 0 && arr[j]! > key) {
      arr[j + 1] = arr[j]!;
      j--;
    }
    arr[j + 1] = key;
  }
  return arr[len >> 1]!;
}

export default defineNode({
  type: "spectral.split",
  summary: "STFT 時間/周波数メディアン分離（HPSS）で瞬間アタック成分と持続倍音成分を切り分け、個別加工や再バランスを行う",
  inputs: {
    in: { doc: "アタック／持続成分を分離する入力音声" },
  },
  params: {
    mode: p.enum({
      values: ["transient", "tonal", "balance"],
      default: "transient",
      doc: "抽出モード（transient=瞬間打撃・クリックのみ, tonal=持続・倍音・胴鳴りのみ, balance=両成分を独立ゲインで再合成）",
    }),
    fftSize: p.enum({
      values: ["512", "1024", "2048"],
      default: "1024",
      doc: "分離に使う STFT 窓長（小さいほど鋭いアタック重視、大きいほど音程解像度重視）",
    }),
    separation: p.number({
      default: 2.2,
      min: 0.5,
      max: 6.0,
      hardMin: 0.2,
      hardMax: 10.0,
      animatable: false,
      doc: "Wiener 分離マスクの鋭さ（高いほどくっきり分かれる）",
    }),
    transientGain: p.number({
      default: 0,
      min: -48,
      max: 18,
      hardMin: -96,
      hardMax: 24,
      unit: "dB",
      animatable: false,
      doc: "balance モード時の瞬間アタック成分ゲイン",
    }),
    tonalGain: p.number({
      default: 0,
      min: -48,
      max: 18,
      hardMin: -96,
      hardMax: 24,
      unit: "dB",
      animatable: false,
      doc: "balance モード時の持続・倍音成分ゲイン",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音と処理音の混合比",
    }),
  },
  example: {
    mode: "balance",
    fftSize: "1024",
    separation: 2.4,
    transientGain: 5,
    tonalGain: -4,
    mix: 1,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const mode = ctx.enum("mode");
    const n = Number(ctx.enum("fftSize"));
    const half = n >> 1;
    const hop = n >> 2;
    const sep = clamp(ctx.number("separation").first(), 0.2, 10);
    const tGain = dbToGain(ctx.number("transientGain").first());
    const hGain = dbToGain(ctx.number("tonalGain").first());
    const mixStream = ctx.number("mix");

    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const win = hannWindow(n);

    // 全 STFT フレームを解析
    const frameStarts: number[] = [];
    for (let s = -n + hop; s < total; s += hop) frameStarts.push(s);
    const numFrames = frameStarts.length;
    const bins = half + 1;

    const specReL = new Float64Array(numFrames * bins);
    const specImL = new Float64Array(numFrames * bins);
    const specReR = new Float64Array(numFrames * bins);
    const specImR = new Float64Array(numFrames * bins);
    const magMono = new Float64Array(numFrames * bins);

    const reL = new Float64Array(n);
    const imL = new Float64Array(n);
    const reR = new Float64Array(n);
    const imR = new Float64Array(n);

    for (let f = 0; f < numFrames; f++) {
      const start = frameStarts[f]!;
      reL.fill(0);
      imL.fill(0);
      reR.fill(0);
      imR.fill(0);
      for (let j = 0; j < n; j++) {
        const idx = start + j;
        if (idx >= 0 && idx < total) {
          const w = win[j]!;
          reL[j] = src.left[idx]! * w;
          reR[j] = src.right[idx]! * w;
        }
      }
      fftInPlace(reL, imL);
      fftInPlace(reR, imR);

      const base = f * bins;
      for (let k = 0; k < bins; k++) {
        specReL[base + k] = reL[k]!;
        specImL[base + k] = imL[k]!;
        specReR[base + k] = reR[k]!;
        specImR[base + k] = imR[k]!;
        magMono[base + k] = 0.5 * (Math.hypot(reL[k]!, imL[k]!) + Math.hypot(reR[k]!, imR[k]!));
      }
    }

    // Fitzgerald HPSS: 時間方向 9 フレームメディアン（持続/倍音）vs 周波数方向 9 ビンメディアン（瞬間/打撃）
    const medRad = 4;
    const medScratch = new Float64Array(medRad * 2 + 1);
    const accL = new Float64Array(total);
    const accR = new Float64Array(total);
    const norm = new Float64Array(total);

    for (let f = 0; f < numFrames; f++) {
      const start = frameStarts[f]!;
      const base = f * bins;
      reL.fill(0);
      imL.fill(0);
      reR.fill(0);
      imR.fill(0);

      for (let k = 1; k < half; k++) {
        // 時間メディアン（持続倍音 H）
        let tLen = 0;
        const fLo = Math.max(0, f - medRad);
        const fHi = Math.min(numFrames - 1, f + medRad);
        for (let ff = fLo; ff <= fHi; ff++) {
          medScratch[tLen++] = magMono[ff * bins + k]!;
        }
        const H = medianOf(medScratch, tLen);

        // 周波数メディアン（瞬間打撃 P）
        let kLen = 0;
        const kLo = Math.max(1, k - medRad);
        const kHi = Math.min(half - 1, k + medRad);
        for (let kk = kLo; kk <= kHi; kk++) {
          medScratch[kLen++] = magMono[base + kk]!;
        }
        const P = medianOf(medScratch, kLen);

        const hp = Math.pow(H + 1e-12, sep);
        const pp = Math.pow(P + 1e-12, sep);
        const denom = hp + pp;
        const maskH = hp / denom;
        const maskP = pp / denom;

        const gain =
          mode === "transient"
            ? maskP
            : mode === "tonal"
              ? maskH
              : maskP * tGain + maskH * hGain;

        const rL = specReL[base + k]! * gain;
        const iL = specImL[base + k]! * gain;
        const rR = specReR[base + k]! * gain;
        const iR = specImR[base + k]! * gain;

        reL[k] = rL;
        imL[k] = iL;
        reL[n - k] = rL;
        imL[n - k] = -iL;

        reR[k] = rR;
        imR[k] = iR;
        reR[n - k] = rR;
        imR[n - k] = -iR;
      }

      ifftInPlace(reL, imL);
      ifftInPlace(reR, imR);

      for (let j = 0; j < n; j++) {
        const idx = start + j;
        if (idx >= 0 && idx < total) {
          const w = win[j]!;
          accL[idx] = accL[idx]! + reL[j]! * w;
          accR[idx] = accR[idx]! + reR[j]! * w;
          norm[idx] = norm[idx]! + w * w;
        }
      }
    }

    for (let i = 0; i < total; i++) {
      const denom = Math.max(1e-6, norm[i]!);
      const wetL = accL[i]! / denom;
      const wetR = accR[i]! / denom;
      const m = clamp(mixStream.at(i), 0, 1);
      out.left[i] = src.left[i]! * (1 - m) + wetL * m;
      out.right[i] = src.right[i]! * (1 - m) + wetR * m;
    }

    return out;
  },
});
