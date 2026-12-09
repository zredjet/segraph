// mod.analyze — 上流音声から音響特徴量（rms / centroid / flatness / onset / flux）を抽出し、{ "mod": "<id>" } 用の制御信号 CV として出力する。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { fftInPlace, hannWindow } from "../../dsp/fft";
import { defineNode, p } from "../define";

export default defineNode({
  type: "mod.analyze",
  summary: "上流音声から音圧(rms)・明るさ(centroid)・ザラつき(flatness)・衝撃(onset)・変化量(flux)を抽出し、mod 変調用 CV 信号として出力する",
  inputs: {
    in: { doc: "特徴量を解析する入力音声" },
  },
  params: {
    feature: p.enum({
      values: ["rms", "centroid", "flatness", "onset", "flux"],
      default: "flux",
      doc: "抽出特徴量（rms=音圧, centroid=高域の明るさ, flatness=ノイズ/ザラつき度, onset=瞬時衝撃パルス, flux=スペクトル変化量）",
    }),
    attack: p.number({
      default: 0.008,
      min: 0.001,
      max: 0.3,
      hardMin: 0.0005,
      hardMax: 2.0,
      unit: "s",
      animatable: false,
      doc: "立ち上がり追従速度",
    }),
    release: p.number({
      default: 0.08,
      min: 0.005,
      max: 1.0,
      hardMin: 0.001,
      hardMax: 5.0,
      unit: "s",
      animatable: false,
      doc: "立下り復帰速度",
    }),
    gain: p.number({
      default: 1.4,
      min: 0.1,
      max: 6.0,
      hardMin: 0.05,
      hardMax: 20.0,
      animatable: false,
      doc: "抽出信号の感度倍率（出力は 0〜1 にクランプ）",
    }),
    floor: p.number({
      default: 0,
      min: 0,
      max: 0.8,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "出力下限フロア値",
    }),
    invert: p.bool({
      default: false,
      doc: "抽出 CV を 1 - v へ上下反転する",
    }),
  },
  example: {
    feature: "flux",
    attack: 0.006,
    release: 0.07,
    gain: 1.6,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const feature = ctx.enum("feature");
    const attack = clamp(ctx.number("attack").first(), 0.0005, 2.0);
    const release = clamp(ctx.number("release").first(), 0.001, 5.0);
    const gain = clamp(ctx.number("gain").first(), 0.05, 20.0);
    const floor = clamp(ctx.number("floor").first(), 0, 1);
    const invert = ctx.bool("invert");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const n = 512;
    const hop = 128;
    const half = n >> 1;
    const win = hannWindow(n);
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    const prevMag = new Float64Array(half + 1);

    const numFrames = Math.max(1, Math.ceil(total / hop) + 1);
    const frameVals = new Float64Array(numFrames);

    const hopSec = hop / sr;
    const atkCoeff = 1 - Math.exp(-hopSec / attack);
    const relCoeff = 1 - Math.exp(-hopSec / release);
    const logLo = Math.log2(100);
    const logSpan = Math.log2(12000) - logLo;

    let envState = 0;
    let prevRms = 0;

    for (let fIdx = 0; fIdx < numFrames; fIdx++) {
      const center = Math.min(total - 1, fIdx * hop);
      const start = center - (n >> 1);
      re.fill(0);
      im.fill(0);
      let sqSum = 0;
      let count = 0;
      for (let j = 0; j < n; j++) {
        const idx = start + j;
        if (idx >= 0 && idx < total) {
          const mono = 0.5 * (src.left[idx]! + src.right[idx]!);
          re[j] = mono * win[j]!;
          sqSum += mono * mono;
          count++;
        }
      }
      const rms = count > 0 ? Math.sqrt(sqSum / count) : 0;

      let raw = 0;
      if (feature === "rms") {
        raw = clamp(rms * 2.2, 0, 2);
      } else if (feature === "onset") {
        // 正方向の急激なエネルギー増加だけを鋭く抽出
        const jump = Math.max(0, rms - prevRms * 1.05);
        raw = clamp(jump * 8.5, 0, 2);
      } else {
        fftInPlace(re, im);
        if (feature === "centroid") {
          let wSum = 0;
          let mSum = 0;
          for (let k = 1; k <= half; k++) {
            const m = Math.hypot(re[k]!, im[k]!);
            const hz = (k * sr) / n;
            wSum += hz * m;
            mSum += m;
          }
          if (mSum > 1e-6 && rms > 1e-4) {
            const cHz = wSum / mSum;
            raw = clamp((Math.log2(Math.max(100, cHz)) - logLo) / logSpan, 0, 1);
          }
        } else if (feature === "flatness") {
          let logSum = 0;
          let linSum = 0;
          for (let k = 1; k <= half; k++) {
            const pwr = re[k]! * re[k]! + im[k]! * im[k]! + 1e-12;
            logSum += Math.log(pwr);
            linSum += pwr;
          }
          if (rms > 1e-4) {
            const geo = Math.exp(logSum / half);
            const ari = linSum / half;
            raw = clamp(geo / Math.max(1e-12, ari), 0, 1);
          }
        } else {
          // flux: フレーム間の正方向スペクトル変化総量
          let diffSum = 0;
          let magSum = 0;
          for (let k = 1; k <= half; k++) {
            const m = Math.hypot(re[k]!, im[k]!);
            const d = m - prevMag[k]!;
            if (d > 0) diffSum += d;
            magSum += m;
            prevMag[k] = m;
          }
          raw = magSum > 1e-5 ? clamp((diffSum / (magSum + 0.15)) * 2.4, 0, 2) : 0;
        }
      }
      prevRms = rms;

      const scaled = clamp(raw * gain, 0, 1);
      const coeff = scaled > envState ? atkCoeff : relCoeff;
      envState = fIdx === 0 ? scaled : envState + coeff * (scaled - envState);
      let finalV = invert ? 1 - envState : envState;
      finalV = floor + (1 - floor) * finalV;
      frameVals[fIdx] = clamp(finalV, 0, 1);
    }

    // フレーム間を滑らかに線形補間してサンプルレート出力
    for (let i = 0; i < total; i++) {
      const fPos = i / hop;
      const i0 = Math.min(numFrames - 1, Math.floor(fPos));
      const i1 = Math.min(numFrames - 1, i0 + 1);
      const frac = fPos - i0;
      const v = frameVals[i0]! + (frameVals[i1]! - frameVals[i0]!) * frac;
      out.left[i] = v;
      out.right[i] = v;
    }

    return out;
  },
});
