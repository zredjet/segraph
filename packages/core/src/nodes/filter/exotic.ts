// filter.exotic — Serum の Misc / Flanges / Multi フィルタ群（Comb± / Flange± / Phaser24 / Reverb Filter / RingMod / French LP / Vowel Morph / Allpass Disperser）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export const EXOTIC_FILTER_MODES = [
  "comb_plus",
  "comb_minus",
  "flange_plus",
  "flange_minus",
  "phaser_24",
  "reverb_filter",
  "ring_mod",
  "french_lp",
  "vowel_morph",
  "allpass_disp",
] as const;

export type ExoticFilterMode = (typeof EXOTIC_FILTER_MODES)[number];

// 5 母音（u -> o -> a -> e -> i）の F1 / F2 / F3 (Hz)
const VOWEL_TABLE: readonly [number, number, number][] = [
  [300, 820, 2250],  // u
  [480, 920, 2450],  // o
  [740, 1220, 2600], // a
  [520, 1900, 2650], // e
  [280, 2350, 3050], // i
];

function readFrac(buf: Float64Array, writeIdx: number, delaySamples: number): number {
  const len = buf.length;
  const d = clamp(delaySamples, 1, len - 2);
  let pos = writeIdx - d;
  if (pos < 0) pos += len;
  const i0 = Math.floor(pos) % len;
  const i1 = (i0 + 1) % len;
  const frac = pos - Math.floor(pos);
  return buf[i0]! + (buf[i1]! - buf[i0]!) * frac;
}

class FirstOrderAllpass {
  private z1 = 0;
  private x1 = 0;
  process(x: number, coeff: number): number {
    const y = coeff * (x - this.z1) + this.x1;
    this.x1 = x;
    this.z1 = y;
    return y;
  }
}

export default defineNode({
  type: "filter.exotic",
  summary:
    "Serum の Misc / Flanges / Multi 系 10 種クリエイティブフィルタ（Comb± / Flange± / Phaser24 / Reverb Filter / RingMod / French LP / Vowel Morph / Allpass Disperser）",
  inputs: {
    in: { doc: "特殊フィルタを通す入力音声" },
  },
  params: {
    mode: p.enum({
      values: EXOTIC_FILTER_MODES,
      default: "comb_plus",
      doc: "フィルタ方式（comb_plus/minus=金属共振, flange_plus/minus=ジェット, phaser_24=24極フェイザー, reverb_filter=共鳴箱, ring_mod=リング変調, french_lp=過激LP, vowel_morph=母音グロウル, allpass_disp=レーザー位相分散）",
    }),
    freq: p.number({
      default: 420,
      min: 30,
      max: 8000,
      hardMin: 20,
      hardMax: 16000,
      unit: "Hz",
      curve: "exp",
      doc: "基準周波数（カットオフ／共振ピッチ／リング変調周波数／フォルマント基準）",
    }),
    res: p.number({
      default: 0.55,
      min: 0,
      max: 0.96,
      hardMin: 0,
      hardMax: 0.99,
      doc: "レゾナンス／フィードバック強度",
    }),
    drive: p.number({
      default: 0.2,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "入力サチュレーション＆非線形バイト感",
    }),
    fat: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "Serum の Fat ノブ相当（二次ピーク・金属ダンピング・F3 強調・分散深度）",
    }),
    morph: p.number({
      default: 0.4,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "母音モーフィング（vowel_morph: u→o→a→e→i）や倍音キャラクター変化",
    }),
    stereoOffset: p.number({
      default: 0.04,
      min: -0.4,
      max: 0.4,
      hardMin: -0.5,
      hardMax: 0.5,
      animatable: false,
      doc: "左右チャンネル間の周波数オフセット比（立体的なステレオ共振を生む）",
    }),
    wet: p.number({
      default: 0.85,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "エフェクトのウェット比率",
    }),
  },
  example: {
    mode: "reverb_filter",
    freq: { from: 680, to: 180, start: 0, end: 0.45, ease: "outExpo", curve: "exp" },
    res: 0.68,
    drive: 0.28,
    fat: 0.45,
    wet: 0.8,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const mode = ctx.enum("mode") as ExoticFilterMode;
    const freqStream = ctx.number("freq");
    const resStream = ctx.number("res");
    const driveStream = ctx.number("drive");
    const fatStream = ctx.number("fat");
    const morphStream = ctx.number("morph");
    const stereoOffset = clamp(ctx.number("stereoOffset").first(), -0.5, 0.5);
    const wetStream = ctx.number("wet");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const tau = Math.PI * 2;

    // 遅延バッファ（Comb / Flange / Reverb Filter 用）
    const maxDelaySamp = Math.max(128, Math.ceil(sr / 18) + 8);
    const combL = new Float64Array(maxDelaySamp);
    const combR = new Float64Array(maxDelaySamp);
    let combW = 0;
    let dampL = 0;
    let dampR = 0;

    // Reverb Filter 用 4 ライン Hadamard FDN（L/R）
    const fdnLen = Math.max(128, Math.ceil((sr / 20) * 1.8) + 8);
    const fdnL = Array.from({ length: 4 }, () => new Float64Array(fdnLen));
    const fdnR = Array.from({ length: 4 }, () => new Float64Array(fdnLen));
    const fdnDampL = new Float64Array(4);
    const fdnDampR = new Float64Array(4);
    const fdnRatios = [1.0, 1.1892, 1.4142, 1.6818];
    let fdnW = 0;

    // Phaser24 / Allpass Disperser 用 16 段オールパス（L/R）
    const apL = Array.from({ length: 16 }, () => new FirstOrderAllpass());
    const apR = Array.from({ length: 16 }, () => new FirstOrderAllpass());
    let phFbL = 0;
    let phFbR = 0;

    // French LP & RingMod & Vowel Morph 用 ZDF SVF
    const lpL1 = new ZdfSvf();
    const lpL2 = new ZdfSvf();
    const lpR1 = new ZdfSvf();
    const lpR2 = new ZdfSvf();
    const bpL = [new ZdfSvf(), new ZdfSvf(), new ZdfSvf()];
    const bpR = [new ZdfSvf(), new ZdfSvf(), new ZdfSvf()];

    let ringPhaseL = 0;
    let ringPhaseR = 0;

    for (let i = 0; i < total; i++) {
      const dryL = src.left[i]!;
      const dryR = src.right[i]!;
      const drv = clamp(driveStream.at(i), 0, 1);
      const preGain = 1 + drv * 4.5;
      const xL = drv > 0.001 ? Math.tanh(dryL * preGain) / Math.tanh(preGain) : dryL;
      const xR = drv > 0.001 ? Math.tanh(dryR * preGain) / Math.tanh(preGain) : dryR;

      const fCenter = clamp(freqStream.at(i), 20, sr * 0.44);
      const fL = clamp(fCenter * (1 - stereoOffset * 0.5), 20, sr * 0.44);
      const fR = clamp(fCenter * (1 + stereoOffset * 0.5), 20, sr * 0.44);
      const res = clamp(resStream.at(i), 0, 0.99);
      const fat = clamp(fatStream.at(i), 0, 1);
      const morph = clamp(morphStream.at(i), 0, 1);

      let wL = xL;
      let wR = xR;

      switch (mode) {
        case "comb_plus":
        case "comb_minus": {
          const sign = mode === "comb_plus" ? 1 : -1;
          const dL = sr / fL;
          const dR = sr / fR;
          const fb = (0.15 + res * 0.78) * sign;
          const dampCoeff = 0.15 + (1 - fat) * 0.65;
          const delL = readFrac(combL, combW, dL);
          const delR = readFrac(combR, combW, dR);
          dampL += (delL - dampL) * dampCoeff;
          dampR += (delR - dampR) * dampCoeff;
          const writeL = Math.tanh(xL + dampL * fb);
          const writeR = Math.tanh(xR + dampR * fb);
          combL[combW] = writeL;
          combR[combW] = writeR;
          wL = writeL * 0.75;
          wR = writeR * 0.75;
          break;
        }

        case "flange_plus":
        case "flange_minus": {
          const sign = mode === "flange_plus" ? 1 : -1;
          const dL = clamp(sr / Math.max(40, fL * 2), 2, maxDelaySamp - 3);
          const dR = clamp(sr / Math.max(40, fR * 2), 2, maxDelaySamp - 3);
          const fb = res * 0.78 * sign;
          const delL = readFrac(combL, combW, dL);
          const delR = readFrac(combR, combW, dR);
          combL[combW] = Math.tanh(xL + delL * fb);
          combR[combW] = Math.tanh(xR + delR * fb);
          const ffGain = 0.65 + fat * 0.35;
          wL = (xL + delL * sign * ffGain) * 0.65;
          wR = (xR + delR * sign * ffGain) * 0.65;
          break;
        }

        case "phaser_24": {
          const gL = (Math.tan((Math.PI * fL) / sr) - 1) / (Math.tan((Math.PI * fL) / sr) + 1);
          const gR = (Math.tan((Math.PI * fR) / sr) - 1) / (Math.tan((Math.PI * fR) / sr) + 1);
          const fb = res * 0.82;
          let yL = Math.tanh(xL - phFbL * fb);
          let yR = Math.tanh(xR - phFbR * fb);
          const stages = 12;
          for (let s = 0; s < stages; s++) {
            const spreadK = 1 + ((s % 3) - 1) * fat * 0.14;
            yL = apL[s]!.process(yL, clamp(gL * spreadK, -0.98, 0.98));
            yR = apR[s]!.process(yR, clamp(gR * spreadK, -0.98, 0.98));
          }
          phFbL = yL;
          phFbR = yR;
          wL = (xL + yL) * 0.62;
          wR = (xR + yR) * 0.62;
          break;
        }

        case "reverb_filter": {
          const fb = 0.32 + res * 0.58;
          const lpCoeff = 0.12 + fat * 0.72;
          const tapsL = [0, 0, 0, 0];
          const tapsR = [0, 0, 0, 0];
          for (let k = 0; k < 4; k++) {
            const dSampL = clamp((sr / fL) * fdnRatios[k]!, 2, fdnLen - 3);
            const dSampR = clamp((sr / fR) * fdnRatios[k]! * 1.013, 2, fdnLen - 3);
            const rawL = readFrac(fdnL[k]!, fdnW, dSampL);
            const rawR = readFrac(fdnR[k]!, fdnW, dSampR);
            fdnDampL[k] = fdnDampL[k]! + (rawL - fdnDampL[k]!) * lpCoeff;
            fdnDampR[k] = fdnDampR[k]! + (rawR - fdnDampR[k]!) * lpCoeff;
            tapsL[k] = fdnDampL[k]!;
            tapsR[k] = fdnDampR[k]!;
          }
          // 正規化 4x4 Hadamard フィードバック行列
          const h0L = 0.5 * (tapsL[0]! + tapsL[1]! + tapsL[2]! + tapsL[3]!);
          const h1L = 0.5 * (tapsL[0]! - tapsL[1]! + tapsL[2]! - tapsL[3]!);
          const h2L = 0.5 * (tapsL[0]! + tapsL[1]! - tapsL[2]! - tapsL[3]!);
          const h3L = 0.5 * (tapsL[0]! - tapsL[1]! - tapsL[2]! + tapsL[3]!);
          const h0R = 0.5 * (tapsR[0]! + tapsR[1]! + tapsR[2]! + tapsR[3]!);
          const h1R = 0.5 * (tapsR[0]! - tapsR[1]! + tapsR[2]! - tapsR[3]!);
          const h2R = 0.5 * (tapsR[0]! + tapsR[1]! - tapsR[2]! - tapsR[3]!);
          const h3R = 0.5 * (tapsR[0]! - tapsR[1]! - tapsR[2]! + tapsR[3]!);

          const inScale = 0.38;
          fdnL[0]![fdnW] = Math.tanh(xL * inScale + h0L * fb);
          fdnL[1]![fdnW] = Math.tanh(xL * inScale + h1L * fb);
          fdnL[2]![fdnW] = Math.tanh(xL * inScale + h2L * fb);
          fdnL[3]![fdnW] = Math.tanh(xL * inScale + h3L * fb);
          fdnR[0]![fdnW] = Math.tanh(xR * inScale + h0R * fb);
          fdnR[1]![fdnW] = Math.tanh(xR * inScale + h1R * fb);
          fdnR[2]![fdnW] = Math.tanh(xR * inScale + h2R * fb);
          fdnR[3]![fdnW] = Math.tanh(xR * inScale + h3R * fb);

          wL = (tapsL[0]! + tapsL[1]! + tapsL[2]! + tapsL[3]!) * 0.42;
          wR = (tapsR[0]! + tapsR[1]! + tapsR[2]! + tapsR[3]!) * 0.42;
          break;
        }

        case "ring_mod": {
          ringPhaseL += (tau * fL) / sr;
          ringPhaseR += (tau * fR) / sr;
          if (ringPhaseL >= tau) ringPhaseL -= tau;
          if (ringPhaseR >= tau) ringPhaseR -= tau;
          const carrL = Math.sin(ringPhaseL) + fat * 0.45 * Math.sin(ringPhaseL * (2 + morph * 2));
          const carrR = Math.sin(ringPhaseR) + fat * 0.45 * Math.sin(ringPhaseR * (2 + morph * 2));
          let rmL = xL * carrL;
          let rmR = xR * carrR;
          if (res > 0.05) {
            const cut = clamp(fCenter * (2.5 + res * 6), 120, sr * 0.43);
            lpL1.setParams("lowpass", cut, 0.7 + res * 3.5, 0, sr);
            lpR1.setParams("lowpass", cut, 0.7 + res * 3.5, 0, sr);
            rmL = lpL1.processSample(rmL);
            rmR = lpR1.processSample(rmR);
          }
          wL = rmL * 0.9;
          wR = rmR * 0.9;
          break;
        }

        case "french_lp": {
          const q = 0.72 + res * 9.5;
          lpL1.setParams("lowpass", fL, q, 0, sr);
          lpL2.setParams("lowpass", clamp(fL * (1.05 + fat * 0.6), 30, sr * 0.44), 0.75 + res * 2.5, 0, sr);
          lpR1.setParams("lowpass", fR, q, 0, sr);
          lpR2.setParams("lowpass", clamp(fR * (1.05 + fat * 0.6), 30, sr * 0.44), 0.75 + res * 2.5, 0, sr);
          const s1L = Math.tanh(lpL1.processSample(xL) * (1.2 + drv * 2.2));
          const s1R = Math.tanh(lpR1.processSample(xR) * (1.2 + drv * 2.2));
          wL = lpL2.processSample(s1L);
          wR = lpR2.processSample(s1R);
          break;
        }

        case "vowel_morph": {
          const vPos = morph * (VOWEL_TABLE.length - 1);
          const v0 = Math.min(VOWEL_TABLE.length - 1, Math.floor(vPos));
          const v1 = Math.min(VOWEL_TABLE.length - 1, v0 + 1);
          const vf = vPos - v0;
          const shift = clamp(fCenter / 650, 0.35, 3.2);
          const qFormant = 2.5 + res * 11.5;

          let sumVL = 0;
          let sumVR = 0;
          const weights = [1.0, 0.85, 0.25 + fat * 0.75];
          for (let b = 0; b < 3; b++) {
            const fm = (VOWEL_TABLE[v0]![b]! * (1 - vf) + VOWEL_TABLE[v1]![b]! * vf) * shift;
            const fmL = clamp(fm * (1 - stereoOffset * 0.25), 70, sr * 0.43);
            const fmR = clamp(fm * (1 + stereoOffset * 0.25), 70, sr * 0.43);
            bpL[b]!.setParams("bandpass", fmL, qFormant, 0, sr);
            bpR[b]!.setParams("bandpass", fmR, qFormant, 0, sr);
            sumVL += bpL[b]!.processSample(xL) * weights[b]!;
            sumVR += bpR[b]!.processSample(xR) * weights[b]!;
          }
          wL = Math.tanh(sumVL * 1.45);
          wR = Math.tanh(sumVR * 1.45);
          break;
        }

        case "allpass_disp": {
          const gL = (Math.tan((Math.PI * fL) / sr) - 1) / (Math.tan((Math.PI * fL) / sr) + 1);
          const gR = (Math.tan((Math.PI * fR) / sr) - 1) / (Math.tan((Math.PI * fR) / sr) + 1);
          const stages = Math.max(4, Math.min(16, Math.round(4 + fat * 12)));
          let yL = xL;
          let yR = xR;
          for (let s = 0; s < stages; s++) {
            const cL = clamp(gL * (1 - res * 0.12), -0.985, 0.985);
            const cR = clamp(gR * (1 - res * 0.12), -0.985, 0.985);
            yL = apL[s]!.process(yL, cL);
            yR = apR[s]!.process(yR, cR);
          }
          wL = yL;
          wR = yR;
          break;
        }
      }

      const wet = clamp(wetStream.at(i), 0, 1);
      out.left[i] = dryL * (1 - wet) + wL * wet;
      out.right[i] = dryR * (1 - wet) + wR * wet;

      combW = (combW + 1) % maxDelaySamp;
      fdnW = (fdnW + 1) % fdnLen;
    }

    return out;
  },
});
