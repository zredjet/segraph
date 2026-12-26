// mix.morph — 最大 4 系統の入力を pos / posY（アニメ・CV 変調対応）で等パワー・線形・帯域別時間差・2D X-Y 補間する動的モーフィングミキサー。

import { clamp, createStereoBuffer, dbToGain, type StereoBuffer } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

function shapeCurve(u: number, curve: number): number {
  const c = clamp(u, 0, 1);
  if (Math.abs(curve - 1) < 1e-4) return c;
  return Math.pow(c, curve);
}

function scanWeights(pos: number, count: number, equalPower: boolean, outWeights: Float64Array): void {
  for (let k = 0; k < count; k++) outWeights[k] = 0;
  if (count <= 1) {
    outWeights[0] = 1;
    return;
  }
  const scaled = clamp(pos, 0, 1) * (count - 1);
  const idx = Math.min(count - 2, Math.floor(scaled));
  const frac = scaled - idx;
  if (equalPower) {
    outWeights[idx] = frac >= 1 ? 0 : frac <= 0 ? 1 : Math.cos(frac * Math.PI * 0.5);
    outWeights[idx + 1] = frac <= 0 ? 0 : frac >= 1 ? 1 : Math.sin(frac * Math.PI * 0.5);
  } else {
    outWeights[idx] = 1 - frac;
    outWeights[idx + 1] = frac;
  }
}

export default defineNode({
  type: "mix.morph",
  summary: "最大 4 入力を pos / posY（アニメ・変調対応）で等パワー連続補間・帯域別時間差クロスフェード・2D X-Y モーフィングする動的ミキサー",
  inputs: {
    in1: { doc: "入力 1（pos=0、xy_quad では左上）" },
    in2: { doc: "入力 2（2 入力時は pos=1、xy_quad では右上）" },
    in3: { doc: "入力 3（任意。xy_quad では左下）", optional: true },
    in4: { doc: "入力 4（任意。xy_quad では右下）", optional: true },
  },
  params: {
    mode: p.enum({
      values: ["equal_power", "linear", "spectral_band", "xy_quad"],
      default: "equal_power",
      doc: "補間方式（equal_power=等パワークロスフェード, linear=同相線形補間, spectral_band=低/中/高 3 帯域時間差モーフィング, xy_quad=2D 4 点補間）",
    }),
    pos: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "モーフィング位置（0=in1〜1=末尾入力。アニメーションや mod 接続で RTPC 風に連続遷移）",
    }),
    posY: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "xy_quad モード時の縦軸補間位置（0=上段 in1/in2〜1=下段 in3/in4）",
    }),
    curve: p.number({
      default: 1.0,
      min: 0.25,
      max: 4.0,
      hardMin: 0.1,
      hardMax: 8.0,
      animatable: false,
      doc: "pos の応答カーブ指数（1=線形、<1 で早めに遷移、>1 で後半に急遷移）",
    }),
    bandStagger: p.number({
      default: 0.35,
      min: -0.8,
      max: 0.8,
      hardMin: -1.0,
      hardMax: 1.0,
      animatable: false,
      doc: "spectral_band 時の帯域別先行量（正で高域から先に変化、負で低域から先に変化）",
    }),
    gain: p.number({ default: 0, min: -24, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    in1: "<静かな音>",
    in2: "<激しい音>",
    mode: "spectral_band",
    pos: { from: 0, to: 1, ease: "inOutQuad" },
    bandStagger: 0.35,
  },
  process(ctx) {
    const in1 = ctx.inputs.in1!;
    const in2 = ctx.inputs.in2!;
    const in3 = ctx.inputs.in3 ?? null;
    const in4 = ctx.inputs.in4 ?? null;

    const mode = ctx.enum("mode");
    const curve = clamp(ctx.number("curve").at(0), 0.1, 8.0);
    const stagger = clamp(ctx.number("bandStagger").at(0), -1, 1);

    const posStream = ctx.number("pos");
    const posYStream = ctx.number("posY");
    const gainStream = ctx.number("gain");

    const n = ctx.totalSamples;
    const sr = ctx.sampleRate;
    const out = createStereoBuffer(n);

    if (mode === "xy_quad") {
      const b1 = in1;
      const b2 = in2;
      const b3 = in3 ?? in1;
      const b4 = in4 ?? in2;
      for (let i = 0; i < n; i++) {
        const x = shapeCurve(posStream.at(i), curve);
        const y = shapeCurve(posYStream.at(i), curve);
        const wx0 = x >= 1 ? 0 : x <= 0 ? 1 : Math.cos(x * Math.PI * 0.5);
        const wx1 = x <= 0 ? 0 : x >= 1 ? 1 : Math.sin(x * Math.PI * 0.5);
        const wy0 = y >= 1 ? 0 : y <= 0 ? 1 : Math.cos(y * Math.PI * 0.5);
        const wy1 = y <= 0 ? 0 : y >= 1 ? 1 : Math.sin(y * Math.PI * 0.5);
        const w1 = wx0 * wy0;
        const w2 = wx1 * wy0;
        const w3 = wx0 * wy1;
        const w4 = wx1 * wy1;
        const g = dbToGain(gainStream.at(i));
        out.left[i] = (b1.left[i]! * w1 + b2.left[i]! * w2 + b3.left[i]! * w3 + b4.left[i]! * w4) * g;
        out.right[i] = (b1.right[i]! * w1 + b2.right[i]! * w2 + b3.right[i]! * w3 + b4.right[i]! * w4) * g;
      }
      return out;
    }

    const sources: StereoBuffer[] = [in1, in2];
    if (in3) sources.push(in3);
    if (in4) sources.push(in4);
    const count = sources.length;

    if (mode === "spectral_band") {
      // 3 帯域（低 <260Hz / 中 260〜2400Hz / 高 >2400Hz）のクロスオーバー分割＆時間差等パワー補間
      const loF = 260;
      const hiF = 2400;
      const loL: ZdfSvf[] = [];
      const loR: ZdfSvf[] = [];
      const hiL: ZdfSvf[] = [];
      const hiR: ZdfSvf[] = [];
      for (let k = 0; k < count; k++) {
        const fLoL = new ZdfSvf();
        const fLoR = new ZdfSvf();
        const fHiL = new ZdfSvf();
        const fHiR = new ZdfSvf();
        fLoL.setParams("lowpass", loF, 0.707, 0, sr);
        fLoR.setParams("lowpass", loF, 0.707, 0, sr);
        fHiL.setParams("highpass", hiF, 0.707, 0, sr);
        fHiR.setParams("highpass", hiF, 0.707, 0, sr);
        loL.push(fLoL);
        loR.push(fLoR);
        hiL.push(fHiL);
        hiR.push(fHiR);
      }
      const wLow = new Float64Array(count);
      const wMid = new Float64Array(count);
      const wHigh = new Float64Array(count);

      for (let i = 0; i < n; i++) {
        const basePos = shapeCurve(posStream.at(i), curve);
        const shift = stagger * 0.45;
        // 端点 0 / 1 では全帯域が確実に 0 / 1 へ収束するようスケーリング
        const span = 1 + Math.abs(shift) * 2;
        const pMid = basePos;
        const pHigh = clamp((basePos * span - (shift < 0 ? -shift * 2 : 0)) / (1 + Math.abs(shift)), 0, 1);
        const pLow = clamp((basePos * span - (shift > 0 ? shift * 2 : 0)) / (1 + Math.abs(shift)), 0, 1);
        scanWeights(pLow, count, true, wLow);
        scanWeights(pMid, count, true, wMid);
        scanWeights(pHigh, count, true, wHigh);

        let sumL = 0;
        let sumR = 0;
        for (let k = 0; k < count; k++) {
          const xL = sources[k]!.left[i]!;
          const xR = sources[k]!.right[i]!;
          const bLoL = loL[k]!.processSample(xL);
          const bLoR = loR[k]!.processSample(xR);
          const bHiL = hiL[k]!.processSample(xL);
          const bHiR = hiR[k]!.processSample(xR);
          const bMidL = xL - bLoL - bHiL;
          const bMidR = xR - bLoR - bHiR;
          sumL += bLoL * wLow[k]! + bMidL * wMid[k]! + bHiL * wHigh[k]!;
          sumR += bLoR * wLow[k]! + bMidR * wMid[k]! + bHiR * wHigh[k]!;
        }
        const g = dbToGain(gainStream.at(i));
        out.left[i] = sumL * g;
        out.right[i] = sumR * g;
      }
      return out;
    }

    const eqPow = mode === "equal_power";
    const weights = new Float64Array(count);
    for (let i = 0; i < n; i++) {
      const pVal = shapeCurve(posStream.at(i), curve);
      scanWeights(pVal, count, eqPow, weights);
      let sumL = 0;
      let sumR = 0;
      for (let k = 0; k < count; k++) {
        const w = weights[k]!;
        if (w === 0) continue;
        sumL += sources[k]!.left[i]! * w;
        sumR += sources[k]!.right[i]! * w;
      }
      const g = dbToGain(gainStream.at(i));
      out.left[i] = sumL * g;
      out.right[i] = sumR * g;
    }
    return out;
  },
});
